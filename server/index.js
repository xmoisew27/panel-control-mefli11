import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { WebSocketServer } from 'ws';
import { ChatManager } from './ChatManager.js';
import { discoverYouTubeLives } from './adapters/YouTubeAdapter.js';
import { loadCalendar, saveCalendar } from './calendarStore.js';
import { loadWorkspace, saveWorkspace, VALID_COLUMNS } from './workspaceStore.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '../public');
const PORT = Number(process.env.PORT || 7860);
const ACCESS_PIN = (process.env.ACCESS_PIN ?? '110400').trim();
const EDITOR_PIN = (process.env.EDITOR_PIN ?? '2727').trim();

function resolvePinRole(rawPin) {
  const pin = String(rawPin || '').trim();
  if (!ACCESS_PIN && !EDITOR_PIN) return 'Mefli';
  if (ACCESS_PIN && pin === ACCESS_PIN) return 'Mefli';
  if (EDITOR_PIN && pin === EDITOR_PIN) return 'Editor';
  return null;
}

const app = express();
app.use(express.json({ limit: '1mb' }));

const chatManager = new ChatManager();
let calendarItems = loadCalendar();
let workspace = loadWorkspace();

// Auth middleware for dashboard APIs (accepts Mefli PIN or Editor PIN)
function requireAuth(req, res, next) {
  if (!ACCESS_PIN && !EDITOR_PIN) return next();
  const provided = req.headers['x-access-pin'] || req.query.pin || '';
  const role = resolvePinRole(provided);
  if (role) {
    req.userRole = role;
    return next();
  }
  return res.status(401).json({ error: 'PIN de acceso incorrecto o requerido.' });
}

// Health check (Hugging Face Spaces / Render / Docker)
app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    name: 'Panel de control Mefli11',
    uptime: Math.floor(process.uptime()),
    authRequired: Boolean(ACCESS_PIN),
    channelAvatar: chatManager.channelAvatar,
  });
});

// TTS Proxy — Voz "Enrique" de Twitch (StreamElements / Amazon Polly)
const ALLOWED_VOICES = new Set(['Enrique', 'Conchita', 'Lucia', 'Miguel', 'Mia', 'Sergio']);
app.get('/api/tts', requireAuth, async (req, res) => {
  const voice = ALLOWED_VOICES.has(req.query.voice) ? req.query.voice : 'Enrique';
  const rawText = String(req.query.text || '').replace(/\s+/g, ' ').trim().slice(0, 240);
  if (!rawText) {
    return res.status(400).json({ error: 'Texto vacío para TTS' });
  }
  try {
    const ttsUrl = `https://api.streamelements.com/kappa/v2/speech?voice=${encodeURIComponent(voice)}&text=${encodeURIComponent(rawText)}`;
    const upstream = await fetch(ttsUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        Accept: 'audio/mpeg, audio/*;q=0.9',
      },
      signal: AbortSignal.timeout(10_000),
    });
    if (!upstream.ok) {
      return res.status(502).json({ error: `TTS upstream HTTP ${upstream.status}` });
    }
    const buf = Buffer.from(await upstream.arrayBuffer());
    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('Cache-Control', 'no-store');
    res.send(buf);
  } catch (err) {
    res.status(502).json({ error: `Error TTS: ${err.message}` });
  }
});

// Verify PIN
app.post('/api/auth/verify', (req, res) => {
  if (!ACCESS_PIN && !EDITOR_PIN) {
    return res.json({ ok: true, authRequired: false, role: 'Mefli' });
  }
  const role = resolvePinRole(req.body?.pin);
  if (role) {
    return res.json({ ok: true, authRequired: true, role });
  }
  return res.status(401).json({ ok: false, error: 'PIN incorrecto' });
});

// Public read-only snapshot for OBS Overlays (no secrets included)
app.get('/api/overlay/state', (_req, res) => {
  const snap = chatManager.getSnapshot();
  res.json({
    messages: snap.messages.slice(-50),
    spotlight: snap.spotlight,
    overlay: snap.config.overlay,
  });
});

// Protected dashboard routes
app.get('/api/state', requireAuth, (_req, res) => {
  res.json(chatManager.getSnapshot());
});

app.post('/api/config', requireAuth, async (req, res) => {
  try {
    const snap = await chatManager.updateConfig(req.body || {});
    res.json(snap);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/adapters/:id/connect', requireAuth, async (req, res) => {
  try {
    const status = await chatManager.connectAdapter(req.params.id, req.body || null);
    res.json(status);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/adapters/:id/disconnect', requireAuth, async (req, res) => {
  try {
    const status = await chatManager.disconnectAdapter(req.params.id);
    res.json(status);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/youtube/discover', requireAuth, async (req, res) => {
  try {
    const channel = (req.body?.channel || chatManager.config.youtube?.channelHandle || '').trim();
    if (!channel) {
      return res.status(400).json({ error: 'Indica la URL o @canal de YouTube para buscar directos activos.' });
    }
    if (req.body?.saveChannel && channel !== chatManager.config.youtube?.channelHandle) {
      await chatManager.updateConfig({ youtube: { channelHandle: channel, autoDetect: true } });
    }
    const result = await chatManager.syncYouTubeAutoDetect(channel);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message || 'No se pudieron detectar directos de YouTube.' });
  }
});

app.post('/api/chat/send', requireAuth, async (req, res) => {
  try {
    const { target = 'twitch', text = '' } = req.body || {};
    const result = await chatManager.sendChatMessage(target, text);
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/spotlight', requireAuth, (req, res) => {
  const { messageId, message } = req.body || {};
  const result = chatManager.setSpotlight(message || messageId || null);
  res.json({ spotlight: result });
});

app.post('/api/poll/start', requireAuth, (req, res) => {
  try {
    const poll = chatManager.startPoll(req.body || {});
    res.json({ poll });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/poll/end', requireAuth, (_req, res) => {
  res.json({ poll: chatManager.endPoll() });
});

app.post('/api/poll/clear', requireAuth, (_req, res) => {
  res.json({ poll: chatManager.clearPoll() });
});

app.post('/api/session/start', requireAuth, (req, res) => {
  res.json({ session: chatManager.startOrResetSession(Boolean(req.body?.reset)) });
});

app.get('/api/session/summary', requireAuth, (_req, res) => {
  res.json(chatManager.getSessionSummary());
});

app.post('/api/markers', requireAuth, (req, res) => {
  const marker = chatManager.addMarker(req.body?.note || '');
  res.json({ marker, markers: chatManager.markers });
});

app.delete('/api/markers/:id', requireAuth, (req, res) => {
  const markers = chatManager.deleteMarker(req.params.id);
  res.json({ markers });
});

app.post('/api/chat/clear', requireAuth, (_req, res) => {
  chatManager.clearMessages();
  res.json({ ok: true });
});

app.post('/api/demo/simulate', requireAuth, (_req, res) => {
  chatManager.simulateDemo();
  res.json({ ok: true });
});

// Content Calendar API (scheduled & upcoming Shorts/Videos with Drive preview links)
app.get('/api/calendar', requireAuth, (_req, res) => {
  res.json({ items: calendarItems });
});

app.post('/api/calendar', requireAuth, (req, res) => {
  const body = req.body || {};
  const title = String(body.title || '').trim();
  const date = String(body.date || '').trim();
  const time = String(body.time || '17:30').trim();
  if (!title || !date) {
    return res.status(400).json({ error: 'Indica al menos título y fecha (YYYY-MM-DD).' });
  }
  const id = String(body.id || `cal-${Date.now()}`).trim();
  const item = {
    id,
    date,
    time,
    title,
    status: String(body.status || 'programado').trim().toLowerCase(),
    youtube: String(body.youtube || 'Pendiente').trim(),
    tiktok: String(body.tiktok || 'Pendiente').trim(),
    previewUrl: String(body.previewUrl || '').trim(),
    youtubeUrl: String(body.youtubeUrl || '').trim(),
    notes: String(body.notes || '').trim(),
  };
  const idx = calendarItems.findIndex((x) => x.id === id);
  if (idx >= 0) {
    calendarItems[idx] = item;
  } else {
    calendarItems.push(item);
  }
  calendarItems = saveCalendar(calendarItems);
  chatManager.emit('broadcast', { type: 'calendar_update', data: calendarItems });
  res.json({ item, items: calendarItems });
});

app.delete('/api/calendar/:id', requireAuth, (req, res) => {
  calendarItems = saveCalendar(calendarItems.filter((x) => x.id !== req.params.id));
  chatManager.emit('broadcast', { type: 'calendar_update', data: calendarItems });
  res.json({ items: calendarItems });
});

// Trello-style Channel Board + Internal Team Chat API
app.get('/api/workspace', requireAuth, (_req, res) => {
  res.json(workspace);
});

app.post('/api/workspace/tasks', requireAuth, (req, res) => {
  const body = req.body || {};
  const title = String(body.title || '').trim();
  if (!title) return res.status(400).json({ error: 'Escribe un título para la tarea.' });
  const column = VALID_COLUMNS.includes(body.column) ? body.column : 'todo';
  const id = String(body.id || `task-${Date.now()}`).trim();
  const task = {
    id,
    column,
    title,
    tag: String(body.tag || 'Short').trim(),
    assignee: String(body.assignee || 'Editor').trim(),
    link: String(body.link || '').trim(),
    createdAt: body.createdAt || Date.now(),
  };
  const idx = workspace.tasks.findIndex((t) => t.id === id);
  if (idx >= 0) {
    workspace.tasks[idx] = { ...workspace.tasks[idx], ...task };
  } else {
    workspace.tasks.unshift(task);
  }
  workspace = saveWorkspace(workspace);
  chatManager.emit('broadcast', { type: 'workspace_update', data: workspace });
  res.json({ task, workspace });
});

app.patch('/api/workspace/tasks/:id', requireAuth, (req, res) => {
  const idx = workspace.tasks.findIndex((t) => t.id === req.params.id);
  if (idx < 0) return res.status(404).json({ error: 'Tarea no encontrada.' });
  const body = req.body || {};
  const current = workspace.tasks[idx];
  workspace.tasks[idx] = {
    ...current,
    column: VALID_COLUMNS.includes(body.column) ? body.column : current.column,
    title: body.title !== undefined ? String(body.title).trim() || current.title : current.title,
    tag: body.tag !== undefined ? String(body.tag).trim() : current.tag,
    assignee: body.assignee !== undefined ? String(body.assignee).trim() : current.assignee,
    link: body.link !== undefined ? String(body.link).trim() : current.link,
  };
  workspace = saveWorkspace(workspace);
  chatManager.emit('broadcast', { type: 'workspace_update', data: workspace });
  res.json({ task: workspace.tasks[idx], workspace });
});

app.delete('/api/workspace/tasks/:id', requireAuth, (req, res) => {
  workspace.tasks = workspace.tasks.filter((t) => t.id !== req.params.id);
  workspace = saveWorkspace(workspace);
  chatManager.emit('broadcast', { type: 'workspace_update', data: workspace });
  res.json({ workspace });
});

app.post('/api/workspace/chat', requireAuth, (req, res) => {
  const body = req.body || {};
  const text = String(body.text || '').trim().slice(0, 600);
  const author = String(body.author || 'Mefli').trim().slice(0, 30);
  if (!text) return res.status(400).json({ error: 'El mensaje está vacío.' });
  const msg = {
    id: `tmsg-${Date.now()}`,
    author,
    text,
    timestamp: Date.now(),
  };
  workspace.chat.push(msg);
  workspace = saveWorkspace(workspace);
  chatManager.emit('broadcast', { type: 'workspace_update', data: workspace });
  res.json({ message: msg, workspace });
});

// Clean overlay routes
app.get('/overlay', (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'overlay.html'));
});

app.get('/spotlight', (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'spotlight.html'));
});

app.get('/poll', (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'poll.html'));
});

// Static assets
app.use(express.static(PUBLIC_DIR));

// Fallback to index.html
app.get('*', (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', (ws, req) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const role = url.searchParams.get('role') || 'dashboard';
  const pin = (url.searchParams.get('pin') || '').trim();

  if (role === 'dashboard' && (ACCESS_PIN || EDITOR_PIN) && !resolvePinRole(pin)) {
    ws.send(JSON.stringify({ type: 'auth_required' }));
    ws.close(4001, 'Unauthorized');
    return;
  }

  ws.role = role;
  ws.isAlive = true;

  ws.on('pong', () => {
    ws.isAlive = true;
  });

  // Send initial snapshot
  const snap = chatManager.getSnapshot();
  if (role === 'overlay' || role === 'spotlight' || role === 'poll') {
    ws.send(JSON.stringify({
      type: 'init',
      data: {
        messages: snap.messages.slice(-40),
        spotlight: snap.spotlight,
        poll: snap.poll,
        overlay: snap.config.overlay,
      },
    }));
  } else {
    ws.send(JSON.stringify({ type: 'init', data: snap }));
  }
});

// Broadcast events from ChatManager to all connected WS clients
chatManager.on('broadcast', (event) => {
  const payload = JSON.stringify(event);
  for (const client of wss.clients) {
    if (client.readyState !== 1) continue;
    if ((client.role === 'overlay' || client.role === 'spotlight' || client.role === 'poll') &&
        !['chat_message', 'spotlight', 'poll_update', 'chat_cleared', 'config_updated'].includes(event.type)) {
      continue;
    }
    client.send(payload);
  }
});

// Periodic metrics broadcast (every 10s) + WebSocket heartbeat (keeps HF Spaces / Render awake during stream!)
setInterval(() => {
  const metricsPayload = JSON.stringify({
    type: 'metrics',
    data: chatManager.getMetrics(),
  });
  for (const client of wss.clients) {
    if (!client.isAlive) {
      client.terminate();
      continue;
    }
    client.isAlive = false;
    client.ping();
    if (client.readyState === 1 && client.role === 'dashboard') {
      client.send(metricsPayload);
    }
  }
}, 15_000);

server.listen(PORT, '0.0.0.0', async () => {
  console.log(`\n🚀 Panel de control Mefli11 escuchando en http://0.0.0.0:${PORT}`);
  console.log(`   - Dashboard:      http://localhost:${PORT}/`);
  console.log(`   - OBS Chat:       http://localhost:${PORT}/overlay`);
  console.log(`   - OBS Destacado:  http://localhost:${PORT}/spotlight`);
  console.log(`   - Protección PIN: ${ACCESS_PIN ? 'ACTIVADA' : 'Desactivada (pública)'}\n`);
  await chatManager.initFromConfig();
});
