const STORAGE_PIN_KEY = 'mefli11_pin';
const STORAGE_CFG_KEY = 'mefli11_saved_config';
const STORAGE_FONT_KEY = 'mefli11_font_size';
const STORAGE_CHK_KEY = 'mefli11_checklist';
const STORAGE_TTS_MODE_KEY = 'mefli11_tts_mode';
const STORAGE_TTS_VOL_KEY = 'mefli11_tts_vol';

const PLATFORM_LABELS = {
  twitch: 'TWITCH',
  youtube_h: 'YT H',
  youtube_v: 'YT V',
  kick: 'KICK',
  tiktok: 'TIKTOK',
};

const PLATFORM_SVGS = {
  twitch: '<svg class="plat-svg" viewBox="0 0 24 24" fill="#9146ff"><path d="M4.3 3L3 6.3v13.5h4.7V22l2.6-2.2h3.8L21 13V3H4.3zm14.8 9.2l-3.1 3.1h-4.7l-2.6 2.2v-2.2H6.1V4.9h13v7.3zm-3.1-4.8v4.3h-1.8V7.4h1.8zm-4.7 0v4.3H9.5V7.4h1.8z"/></svg>',
  youtube_h: '<svg class="plat-svg" viewBox="0 0 24 24" fill="#ff2e2e"><rect x="2" y="5" width="20" height="14" rx="4"/><polygon points="10,9 16,12 10,15" fill="#fff"/></svg>',
  youtube_v: '<svg class="plat-svg" viewBox="0 0 24 24" fill="#ff7a29"><rect x="6" y="2" width="12" height="20" rx="3.5"/><polygon points="10.5,9 15.5,12 10.5,15" fill="#fff"/></svg>',
  kick: '<svg class="plat-svg" viewBox="0 0 24 24" fill="#53fc18"><path d="M4 3h6v6h2V6h2V3h6v6h-3v2h-2v2h2v2h3v6h-6v-3h-2v-3h-2v6H4V3z"/></svg>',
  tiktok: '<svg class="plat-svg" viewBox="0 0 24 24" fill="#00f2ea"><path d="M16.6 5.8A4.8 4.8 0 0 1 15.5 3h-3.2v12.4a2.6 2.6 0 1 1-1.9-2.5V9.6a5.8 5.8 0 1 0 5.1 5.8V9.2a7.9 7.9 0 0 0 4.5 1.4V7.4a4.8 4.8 0 0 1-3.4-1.6z"/></svg>',
};

const BADGE_ICONS = {
  broadcaster: '👑',
  moderator: '🛡️',
  vip: '💎',
  subscriber: '⭐',
  member: '⭐',
  verified: '✔️',
  superchat: '💸',
};

const state = {
  pin: localStorage.getItem(STORAGE_PIN_KEY) || '',
  ws: null,
  config: null,
  statuses: {},
  messages: [],
  activity: [],
  poll: null,
  session: { startedAt: null, peakViewers: 0, markersCount: 0 },
  markers: [],
  lastSummary: null,
  metrics: { totalViewers: null, messagesPerMinute: 0, messageCounts: {} },
  activeFilter: 'all',
  searchQuery: '',
  autoScroll: true,
  ttsEnabled: false,
  ttsMode: localStorage.getItem(STORAGE_TTS_MODE_KEY) || 'smart',
  ttsVolume: Number(localStorage.getItem(STORAGE_TTS_VOL_KEY) ?? 85),
  ttsQueue: [],
  ttsPlaying: false,
  ttsAudio: null,
  fontSize: Number(localStorage.getItem(STORAGE_FONT_KEY) || 14),
};

function formatDuration(totalSec) {
  const s = Math.max(0, Math.floor(totalSec || 0));
  const h = String(Math.floor(s / 3600)).padStart(2, '0');
  const m = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const sec = String(s % 60).padStart(2, '0');
  return `${h}:${m}:${sec}`;
}

function shouldEnriqueRead(msg) {
  const txt = String(msg.text || '').trim();
  if (!txt) return false;
  // Always read SuperChats / Subs / Bits
  if (msg.highlightType) return true;
  if (state.ttsMode === 'all') return true;
  if (state.ttsMode === 'questions') return txt.includes('?');
  // 'smart': ignore commands (!1, !redes, etc.) and ultra-short spam (F, gg, ja)
  if (/^[!/]/.test(txt)) return false;
  if (/^[1-4]$/.test(txt)) return false;
  if (txt.length < 4) return false;
  return true;
}

function applyChannelAvatar(url) {
  if (!url) return;
  for (const [imgId, fbId] of [
    ['brandAvatarImg', 'brandAvatarFallback'],
    ['pinAvatarImg', 'pinAvatarFallback'],
  ]) {
    const img = $(imgId);
    const fb = $(fbId);
    if (!img) continue;
    img.onload = () => {
      img.classList.remove('hidden');
      fb?.classList.add('hidden');
    };
    img.onerror = () => {
      img.classList.add('hidden');
      fb?.classList.remove('hidden');
    };
    img.src = url;
  }
}

// Cola de audio TTS con voz "Enrique" de Twitch (StreamElements / Amazon Polly)
function enqueueEnriqueTts(text) {
  const clean = String(text || '').replace(/https?:\/\/\S+/g, 'enlace').trim();
  if (!clean) return;
  if (state.ttsQueue.length > 8) state.ttsQueue.shift();
  state.ttsQueue.push(clean.slice(0, 220));
  if (!state.ttsPlaying) processTtsQueue();
}

async function processTtsQueue() {
  if (!state.ttsEnabled || state.ttsQueue.length === 0) {
    state.ttsPlaying = false;
    $('btnTtsSkip')?.classList.add('hidden');
    return;
  }
  state.ttsPlaying = true;
  $('btnTtsSkip')?.classList.remove('hidden');
  const nextText = state.ttsQueue.shift();

  try {
    const url = `/api/tts?voice=Enrique&text=${encodeURIComponent(nextText)}&pin=${encodeURIComponent(state.pin)}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const blob = await res.blob();
    const audioUrl = URL.createObjectURL(blob);
    const audio = new Audio(audioUrl);
    audio.volume = Math.max(0, Math.min(1, state.ttsVolume / 100));
    state.ttsAudio = audio;
    audio.onended = () => {
      URL.revokeObjectURL(audioUrl);
      state.ttsAudio = null;
      processTtsQueue();
    };
    audio.onerror = () => {
      URL.revokeObjectURL(audioUrl);
      state.ttsAudio = null;
      speakBrowserFallback(nextText);
    };
    await audio.play();
  } catch {
    speakBrowserFallback(nextText);
  }
}

function speakBrowserFallback(text) {
  if (!state.ttsEnabled || !('speechSynthesis' in window)) {
    processTtsQueue();
    return;
  }
  try {
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = 'es-ES';
    utter.rate = 1.08;
    utter.volume = Math.max(0, Math.min(1, state.ttsVolume / 100));
    utter.onend = () => processTtsQueue();
    utter.onerror = () => processTtsQueue();
    window.speechSynthesis.speak(utter);
  } catch {
    processTtsQueue();
  }
}

function stopCurrentTts(clearQueue = false) {
  if (clearQueue) state.ttsQueue = [];
  if (state.ttsAudio) {
    try {
      state.ttsAudio.pause();
      state.ttsAudio.currentTime = 0;
    } catch {
      // ignore
    }
    state.ttsAudio = null;
  }
  if ('speechSynthesis' in window) window.speechSynthesis.cancel();
  if (clearQueue) {
    state.ttsPlaying = false;
    $('btnTtsSkip')?.classList.add('hidden');
  } else {
    processTtsQueue();
  }
}

// DOM elements
const $ = (id) => document.getElementById(id);
const chatFeed = $('chatFeed');
const chatEmpty = $('chatEmpty');
const activityFeed = $('activityFeed');
const platformCards = $('platformCards');
const btnScrollBottom = $('btnScrollBottom');

document.documentElement.style.setProperty('--chat-font-size', `${state.fontSize}px`);

function showToast(text, duration = 2800) {
  const el = $('toast');
  el.textContent = text;
  el.classList.remove('hidden');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.add('hidden'), duration);
}

async function api(path, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  if (state.pin) headers['x-access-pin'] = state.pin;
  const res = await fetch(path, { ...options, headers });
  if (res.status === 401) {
    openPinPrompt();
    throw new Error('PIN requerido');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Error HTTP ${res.status}`);
  return data;
}

function openPinPrompt() {
  $('pinOverlay').classList.remove('hidden');
  $('pinInput').focus();
}

function closePinPrompt() {
  $('pinOverlay').classList.add('hidden');
  $('pinError').classList.add('hidden');
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatTime(ts) {
  const d = new Date(ts || Date.now());
  return d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
}

function renderMessageParts(parts, fallbackText) {
  if (!Array.isArray(parts) || parts.length === 0) {
    return escapeHtml(fallbackText || '');
  }
  return parts
    .map((p) => {
      if (p.type === 'emote' && p.url) {
        return `<img class="msg-emote" src="${escapeHtml(p.url)}" alt="${escapeHtml(p.name || '')}" title="${escapeHtml(p.name || '')}" loading="lazy" />`;
      }
      return escapeHtml(p.value || '');
    })
    .join('');
}

function createMessageElement(msg) {
  const div = document.createElement('div');
  div.className = 'chat-msg';
  if (msg.highlightType) {
    div.classList.add(`highlight-${msg.highlightType}`);
  }
  div.dataset.id = msg.id;
  div.dataset.source = msg.sourceId;

  const badgesHtml = (msg.badges || [])
    .slice(0, 3)
    .map((b) => (BADGE_ICONS[b] ? `<span class="msg-badge" title="${escapeHtml(b)}">${BADGE_ICONS[b]}</span>` : ''))
    .join('');

  const amountHtml = msg.highlightAmount
    ? `<span class="msg-amount">${escapeHtml(msg.highlightAmount)}</span>`
    : '';

  const firstHtml = msg.isFirstMessage
    ? '<span class="msg-first-badge" title="Primer mensaje en esta sesión">1er msg</span>'
    : '';

  const platLabel = PLATFORM_LABELS[msg.sourceId] || msg.sourceLabel || msg.platform;
  const authorColor = msg.authorColor || '#e2e8f0';

  div.innerHTML = `
    <span class="msg-time">${formatTime(msg.timestamp)}</span>
    <span class="plat-tag plat-${escapeHtml(msg.sourceId)}">${escapeHtml(platLabel)}</span>
    ${firstHtml}
    ${badgesHtml}
    <span class="msg-author" style="color:${escapeHtml(authorColor)}">${escapeHtml(msg.author)}:</span>
    ${amountHtml}
    <span class="msg-text">${renderMessageParts(msg.parts, msg.text)}</span>
  `;

  return div;
}

function messageMatchesFilter(msg) {
  if (state.activeFilter !== 'all' && msg.sourceId !== state.activeFilter) return false;
  if (state.searchQuery) {
    const q = state.searchQuery.toLowerCase();
    const hay = `${msg.author} ${msg.text}`.toLowerCase();
    if (!hay.includes(q)) return false;
  }
  return true;
}

function renderAllMessages() {
  chatFeed.innerHTML = '';
  const visible = state.messages.filter(messageMatchesFilter);
  if (visible.length === 0) {
    chatFeed.appendChild(chatEmpty);
    chatEmpty.classList.remove('hidden');
    return;
  }
  chatEmpty.classList.add('hidden');
  const frag = document.createDocumentFragment();
  for (const msg of visible) {
    frag.appendChild(createMessageElement(msg));
  }
  chatFeed.appendChild(frag);
  if (state.autoScroll) scrollToBottom();
}

function appendMessage(msg) {
  if (msg.id && state.messages.some((m) => m.id === msg.id)) return;
  state.messages.push(msg);
  if (state.messages.length > 350) state.messages.shift();

  // Increment local count badge
  state.metrics.messageCounts[msg.sourceId] = (state.metrics.messageCounts[msg.sourceId] || 0) + 1;
  updateChipCounts();

  if (messageMatchesFilter(msg)) {
    chatEmpty.classList.add('hidden');
    if (chatEmpty.parentNode === chatFeed) chatEmpty.remove();
    chatFeed.appendChild(createMessageElement(msg));
    while (chatFeed.children.length > 260) {
      chatFeed.removeChild(chatFeed.firstChild);
    }
    if (state.autoScroll) {
      scrollToBottom();
    } else {
      btnScrollBottom.classList.remove('hidden');
    }
  }

  if (state.ttsEnabled && shouldEnriqueRead(msg)) {
    enqueueEnriqueTts(`${msg.author} dice: ${msg.text}`);
  }
}

function scrollToBottom() {
  chatFeed.scrollTop = chatFeed.scrollHeight;
  btnScrollBottom.classList.add('hidden');
}

function renderPlatforms() {
  const order = ['twitch', 'youtube_h', 'youtube_v', 'kick', 'tiktok'];
  platformCards.innerHTML = '';
  let liveCount = 0;

  for (const id of order) {
    const st = state.statuses[id];
    if (!st) continue;

    // Determine real LIVE vs Offline state (no error spam when streamer is simply offline!)
    const isYt = id === 'youtube_h' || id === 'youtube_v';
    const isLive =
      (isYt && st.status === 'connected') ||
      (!isYt && st.status === 'connected' && st.meta?.live === true);

    if (isLive) liveCount++;

    let dotClass = 'dot-off';
    let badgeText = 'No está en live';

    if (st.meta?.upcoming) {
      dotClass = 'dot-off';
      badgeText = 'Próximamente';
    } else if (isLive) {
      dotClass = 'dot-ok';
      badgeText = typeof st.viewers === 'number' ? `EN LIVE · 👁️ ${st.viewers}` : 'EN LIVE';
    } else if (st.status === 'connecting') {
      dotClass = 'dot-warn';
      badgeText = 'Comprobando...';
    } else if (st.status === 'error') {
      dotClass = 'dot-err';
      badgeText = 'Error';
    } else {
      dotClass = 'dot-off';
      badgeText = 'No está en live';
    }

    const detail = st.meta?.title
      ? st.meta.title
      : st.meta?.channel
      ? `@${st.meta.channel}`
      : isYt
      ? (isLive ? `ID: ${st.meta?.videoId || ''}` : 'Esperando directo...')
      : st.meta?.note || 'En espera';

    const card = document.createElement('div');
    card.className = 'platform-card';
    card.dataset.platform = id;
    card.innerHTML = `
      <div class="platform-card-top">
        <div class="platform-name">
          ${PLATFORM_SVGS[id] || ''}
          <span class="dot ${dotClass}"></span>
          <span>${escapeHtml(st.label)}</span>
        </div>
        <span class="platform-viewers">${escapeHtml(badgeText)}</span>
      </div>
      <div class="platform-meta" title="${escapeHtml(detail)}">${escapeHtml(detail)}</div>
      ${st.error && st.status === 'error' ? `<div class="platform-err">${escapeHtml(st.error)}</div>` : ''}
    `;

    platformCards.appendChild(card);
  }

  $('activeCount').textContent = `${liveCount}/4`;
  updateMetricsUI();
}

function renderActivity() {
  if (!state.activity.length) {
    activityFeed.innerHTML = '<p class="helper-text center">Sin eventos recientes todavía.</p>';
    return;
  }
  activityFeed.innerHTML = state.activity
    .slice(0, 30)
    .map((a) => `
      <div class="activity-item">
        <div class="activity-top">
          <div>
            <span class="plat-tag plat-${escapeHtml(a.sourceId)}">${escapeHtml(PLATFORM_LABELS[a.sourceId] || a.sourceLabel)}</span>
            <strong>${escapeHtml(a.author)}</strong>
          </div>
          <span class="activity-amount">${escapeHtml(a.amount || a.type)}</span>
        </div>
        <div class="helper-text">${escapeHtml(a.message)}</div>
      </div>
    `)
    .join('');
}

function renderPoll() {
  const form = $('pollForm');
  const liveView = $('pollLiveView');
  if (!form || !liveView) return;
  const p = state.poll;

  if (!p) {
    form.classList.remove('hidden');
    liveView.classList.add('hidden');
    return;
  }

  form.classList.add('hidden');
  liveView.classList.remove('hidden');
  const total = p.totalVotes || 0;

  const barsHtml = (p.options || []).map((o) => {
    const pct = total > 0 ? Math.round((o.votes / total) * 100) : 0;
    return `
      <div class="poll-bar-wrap">
        <div class="poll-bar-fill" style="width:${pct}%"></div>
        <div class="poll-bar-row">
          <span><strong>!${o.index}</strong> ${escapeHtml(o.label)}</span>
          <span>${pct}% (${o.votes})</span>
        </div>
      </div>
    `;
  }).join('');

  liveView.innerHTML = `
    <div style="display:flex; justify-content:space-between; align-items:center;">
      <span class="badge-pill">${p.active ? '🟢 Activa · !1 !2 !3 !4' : '🏁 Finalizada'}</span>
      <span class="helper-text"><strong>${total}</strong> votos</span>
    </div>
    <div class="poll-live-q">${escapeHtml(p.question)}</div>
    ${barsHtml}
    <div class="poll-live-actions">
      ${p.active ? '<button id="btnEndPoll" class="btn btn-sm btn-ghost full">Finalizar</button>' : ''}
      <button id="btnClearPoll" class="btn btn-sm btn-primary full">Nueva encuesta</button>
    </div>
  `;

  $('btnEndPoll')?.addEventListener('click', async () => {
    await api('/api/poll/end', { method: 'POST' });
  });
  $('btnClearPoll')?.addEventListener('click', async () => {
    await api('/api/poll/clear', { method: 'POST' });
    $('pollForm').reset();
  });
}

function updateChipCounts() {
  for (const id of ['twitch', 'youtube_h', 'youtube_v', 'kick']) {
    const el = document.querySelector(`[data-count="${id}"]`);
    if (el) el.textContent = state.metrics.messageCounts[id] || 0;
  }
}

function updateMetricsUI() {
  let total = 0;
  let hasAny = false;
  for (const st of Object.values(state.statuses)) {
    if (typeof st.viewers === 'number') {
      total += st.viewers;
      hasAny = true;
    }
  }
  $('totalViewers').textContent = hasAny ? total.toLocaleString('es-ES') : '—';
  $('msgPerMin').textContent = state.metrics.messagesPerMinute ?? 0;
  updateChipCounts();
}

function syncQuickInputsFromConfig() {
  // Channel settings live inside Settings modal now
}

function populateSettingsForm() {
  const c = state.config || {};
  $('cfgTwitchChannel').value = c.twitch?.channel || '';
  $('cfgTwitchBot').value = c.twitch?.botUsername || '';
  $('cfgTwitchOauth').value = '';
  $('oauthStatus').textContent = c.twitch?.hasOauthToken
    ? '✅ Token OAuth guardado en el servidor (déjalo vacío para mantenerlo).'
    : 'Sin token OAuth (lectura de chat activa sin necesidad de token).';

  $('cfgYtHandle').value = c.youtube?.channelHandle || '';
  if ($('cfgYtAutoDetect')) $('cfgYtAutoDetect').checked = c.youtube?.autoDetect !== false;
  $('cfgYtH').value = c.youtube?.horizontalUrl || '';
  $('cfgYtV').value = c.youtube?.verticalUrl || '';

  $('cfgKickChannel').value = c.kick?.channel || '';
  $('cfgKickChatroom').value = c.kick?.chatroomId || '';

  $('cfgTiktokUser').value = c.tiktok?.username || '';
}

async function reconnectAdapter(id) {
  try {
    await api(`/api/adapters/${id}/connect`, { method: 'POST', body: '{}' });
    showToast(`Conectando ${PLATFORM_LABELS[id] || id}...`);
  } catch (err) {
    showToast(err.message);
  }
}

async function disconnectAdapter(id) {
  try {
    await api(`/api/adapters/${id}/disconnect`, { method: 'POST', body: '{}' });
    showToast(`${PLATFORM_LABELS[id] || id} desconectado`);
  } catch (err) {
    showToast(err.message);
  }
}

async function setSpotlight(messageId) {
  try {
    await api('/api/spotlight', {
      method: 'POST',
      body: JSON.stringify({ messageId }),
    });
    showToast(messageId ? '⭐ Mensaje destacado en OBS' : 'Mensaje quitado de OBS');
  } catch (err) {
    showToast(err.message);
  }
}

// Auto-restore config from localStorage if the free cloud host restarted fresh
async function maybeRestoreLocalConfig(serverConfig) {
  const isEmptyServer =
    !serverConfig.twitch?.channel &&
    !serverConfig.youtube?.channelHandle &&
    !serverConfig.youtube?.horizontalUrl &&
    !serverConfig.youtube?.verticalUrl &&
    !serverConfig.kick?.channel &&
    !serverConfig.kick?.chatroomId;

  if (!isEmptyServer) return;
  const raw = localStorage.getItem(STORAGE_CFG_KEY);
  if (!raw) return;

  try {
    const saved = JSON.parse(raw);
    if (saved && (saved.twitch?.channel || saved.kick?.channel || saved.youtube?.channelHandle || saved.youtube?.horizontalUrl || saved.youtube?.verticalUrl)) {
      await api('/api/config', { method: 'POST', body: JSON.stringify(saved) });
      showToast('Canales restaurados automáticamente desde tu navegador');
    }
  } catch {
    // ignore
  }
}

// WebSocket Connection
function connectWS() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const url = `${proto}//${location.host}/ws?role=dashboard&pin=${encodeURIComponent(state.pin)}`;
  const ws = new WebSocket(url);
  state.ws = ws;

  $('wsDot').className = 'dot dot-warn';
  $('wsLabel').textContent = 'Conectando...';

  ws.addEventListener('open', () => {
    $('wsDot').className = 'dot dot-ok';
    $('wsLabel').textContent = 'En línea · Tiempo real';
  });

  ws.addEventListener('message', (evt) => {
    let packet;
    try {
      packet = JSON.parse(evt.data);
    } catch {
      return;
    }

    if (packet.type === 'auth_required') {
      openPinPrompt();
      return;
    }

    if (packet.type === 'init') {
      const d = packet.data;
      state.config = d.config;
      state.statuses = d.statuses || {};
      state.messages = d.messages || [];
      state.activity = d.activity || [];
      state.poll = d.poll || null;
      state.session = d.session || state.session;
      state.markers = d.markers || [];
      state.metrics = d.metrics || state.metrics;
      if (d.channelAvatar) applyChannelAvatar(d.channelAvatar);

      renderPlatforms();
      renderAllMessages();
      renderActivity();
      renderPoll();
      updateUptimeUI();
      updateMarkerBadge();
      maybeRestoreLocalConfig(d.config);
      return;
    }

    if (packet.type === 'chat_message') {
      appendMessage(packet.data);
      return;
    }

    if (packet.type === 'activity') {
      state.activity.unshift(packet.data);
      if (state.activity.length > 80) state.activity.pop();
      renderActivity();
      return;
    }

    if (packet.type === 'adapter_status') {
      state.statuses[packet.data.id] = packet.data;
      renderPlatforms();
      return;
    }

    if (packet.type === 'poll_update') {
      state.poll = packet.data;
      renderPoll();
      return;
    }

    if (packet.type === 'session_update') {
      state.session = packet.data;
      updateUptimeUI();
      return;
    }

    if (packet.type === 'markers_update') {
      state.markers = packet.data || [];
      updateMarkerBadge();
      if (!$('summaryModal').classList.contains('hidden')) openSummaryModal();
      return;
    }

    if (packet.type === 'metrics') {
      state.metrics = packet.data;
      updateMetricsUI();
      return;
    }

    if (packet.type === 'config_updated') {
      state.config = packet.data;
      syncQuickInputsFromConfig();
      return;
    }

    if (packet.type === 'channel_avatar') {
      applyChannelAvatar(packet.data);
      return;
    }

    if (packet.type === 'chat_cleared') {
      state.messages = [];
      renderAllMessages();
      return;
    }

    if (packet.type === 'calendar_update') {
      if (!$('calendarModal')?.classList.contains('hidden')) {
        renderCalendar(packet.data || []);
      }
      return;
    }

    if (packet.type === 'workspace_update') {
      state.workspace = packet.data;
      if (!$('workspaceModal')?.classList.contains('hidden')) {
        renderWorkspace(packet.data);
      }
    }
  });

  ws.addEventListener('close', (ev) => {
    $('wsDot').className = 'dot dot-err';
    $('wsLabel').textContent = 'Reconectando...';
    if (ev.code !== 4001) {
      setTimeout(connectWS, 3000);
    }
  });
}

// Event Listeners
$('pinForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const pin = $('pinInput').value.trim();
  try {
    const res = await fetch('/api/auth/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin }),
    });
    if (!res.ok) {
      $('pinError').textContent = 'PIN incorrecto. Inténtalo de nuevo.';
      $('pinError').classList.remove('hidden');
      return;
    }
    const data = await res.json();
    state.pin = pin;
    localStorage.setItem(STORAGE_PIN_KEY, pin);
    if (data.role) {
      localStorage.setItem(STORAGE_TEAM_AUTHOR, data.role);
      if ($('teamChatAuthor')) $('teamChatAuthor').value = data.role;
    }
    closePinPrompt();
    connectWS();
  } catch {
    $('pinError').textContent = 'Error de conexión con el servidor.';
    $('pinError').classList.remove('hidden');
  }
});

// Filter chips
$('filterChips').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-filter]');
  if (!btn) return;
  document.querySelectorAll('#filterChips .chip').forEach((c) => c.classList.remove('active'));
  btn.classList.add('active');
  state.activeFilter = btn.dataset.filter;
  renderAllMessages();
});

$('chatSearch').addEventListener('input', (e) => {
  state.searchQuery = e.target.value.trim();
  renderAllMessages();
});

// Scroll detection
chatFeed.addEventListener('scroll', () => {
  const distFromBottom = chatFeed.scrollHeight - chatFeed.scrollTop - chatFeed.clientHeight;
  state.autoScroll = distFromBottom < 60;
  if (state.autoScroll) {
    btnScrollBottom.classList.add('hidden');
  }
});

btnScrollBottom.addEventListener('click', () => {
  state.autoScroll = true;
  scrollToBottom();
});

// Font size controls
$('btnFontUp').addEventListener('click', () => {
  state.fontSize = Math.min(24, state.fontSize + 1);
  localStorage.setItem(STORAGE_FONT_KEY, state.fontSize);
  document.documentElement.style.setProperty('--chat-font-size', `${state.fontSize}px`);
});

$('btnFontDown').addEventListener('click', () => {
  state.fontSize = Math.max(11, state.fontSize - 1);
  localStorage.setItem(STORAGE_FONT_KEY, state.fontSize);
  document.documentElement.style.setProperty('--chat-font-size', `${state.fontSize}px`);
});

$('btnClearChat').addEventListener('click', async () => {
  await api('/api/chat/clear', { method: 'POST' });
  showToast('Chat limpiado');
});

// Multiplatform Poll form
$('pollForm')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const question = $('pollQuestion').value.trim();
  const options = [
    $('pollOpt1').value.trim(),
    $('pollOpt2').value.trim(),
    $('pollOpt3').value.trim(),
    $('pollOpt4').value.trim(),
  ].filter(Boolean);
  try {
    await api('/api/poll/start', {
      method: 'POST',
      body: JSON.stringify({ question, options }),
    });
    showToast('📊 Encuesta iniciada — ¡a votar con !1, !2...!');
  } catch (err) {
    showToast(err.message);
  }
});

// Reply form
$('replyForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = $('replyInput').value.trim();
  const target = $('replyTarget').value;
  if (!text) return;
  try {
    await api('/api/chat/send', {
      method: 'POST',
      body: JSON.stringify({ target, text }),
    });
    $('replyInput').value = '';
  } catch (err) {
    showToast(err.message, 4000);
  }
});

// OBS Copy URL buttons
$('btnCopyOverlay').addEventListener('click', async () => {
  const url = `${location.origin}/overlay`;
  await navigator.clipboard.writeText(url);
  showToast('URL del Chat para OBS copiada');
});

$('btnCopyPoll')?.addEventListener('click', async () => {
  const url = `${location.origin}/poll`;
  await navigator.clipboard.writeText(url);
  showToast('URL de Encuesta para OBS copiada');
});

// Topbar toggles
$('btnDemo').addEventListener('click', async () => {
  try {
    await api('/api/demo/simulate', { method: 'POST' });
    showToast('Enviando mensajes de prueba...');
  } catch (err) {
    showToast(err.message);
  }
});

$('btnTts').addEventListener('click', () => {
  state.ttsEnabled = !state.ttsEnabled;
  const btn = $('btnTts');
  btn.textContent = state.ttsEnabled ? '🔊 Enrique: ON' : '🔇 Enrique: OFF';
  btn.classList.toggle('active-toggle', state.ttsEnabled);
  if (state.ttsEnabled) {
    enqueueEnriqueTts('Voz de Enrique activada para el panel de Mefli once.');
  } else {
    stopCurrentTts(true);
  }
});

$('btnTtsSkip')?.addEventListener('click', () => {
  stopCurrentTts(false);
});

// Enrique filter & volume
if ($('ttsMode')) {
  $('ttsMode').value = state.ttsMode;
  $('ttsMode').addEventListener('change', (e) => {
    state.ttsMode = e.target.value;
    localStorage.setItem(STORAGE_TTS_MODE_KEY, state.ttsMode);
    const labels = { smart: 'Modo Smart (sin spam ni comandos)', all: 'Leer todos los mensajes', questions: 'Solo preguntas (?)' };
    showToast(`🔊 Enrique: ${labels[state.ttsMode]}`);
  });
}

if ($('ttsVolume')) {
  $('ttsVolume').value = String(state.ttsVolume);
  $('ttsVolume').addEventListener('input', (e) => {
    state.ttsVolume = Number(e.target.value);
    localStorage.setItem(STORAGE_TTS_VOL_KEY, state.ttsVolume);
    if (state.ttsAudio) state.ttsAudio.volume = Math.max(0, Math.min(1, state.ttsVolume / 100));
  });
}

// Uptime clock & Momentazos
function updateUptimeUI() {
  const el = $('uptimeValue');
  if (!el) return;
  if (!state.session?.startedAt) {
    el.textContent = '00:00:00';
    return;
  }
  const sec = Math.max(0, Math.floor((Date.now() - state.session.startedAt) / 1000));
  el.textContent = formatDuration(sec);
}
setInterval(updateUptimeUI, 1000);

function updateMarkerBadge() {
  const badge = $('markerCountBadge');
  if (!badge) return;
  const count = state.markers.length;
  badge.textContent = count;
  badge.classList.toggle('hidden', count === 0);
}

$('btnUptime')?.addEventListener('click', async () => {
  const reset = Boolean(state.session?.startedAt) && confirm('¿Reiniciar el cronómetro y las estadísticas de esta sesión?');
  if (state.session?.startedAt && !reset) return;
  await api('/api/session/start', { method: 'POST', body: JSON.stringify({ reset }) });
  showToast(reset ? '⏱️ Sesión reiniciada' : '⏱️ Cronómetro de directo iniciado');
});

$('btnMarker')?.addEventListener('click', async () => {
  const note = prompt('Nota rápida para el clip (déjalo vacío para "Momentazo"):');
  if (note === null) return;
  try {
    const { marker } = await api('/api/markers', {
      method: 'POST',
      body: JSON.stringify({ note: note.trim() || 'Momentazo' }),
    });
    showToast(`🎬 Guardado en ${formatDuration(marker.uptimeSec)} — ${marker.note}`);
  } catch (err) {
    showToast(err.message);
  }
});

// Session Summary Modal
async function openSummaryModal() {
  $('summaryModal').classList.remove('hidden');
  try {
    const s = await api('/api/session/summary');
    state.lastSummary = s;
    const total = s.totalMessages || 0;
    const platRows = [
      ['twitch', 'Twitch', '#9146ff'],
      ['youtube_h', 'YT Horizontal', '#ff2e2e'],
      ['youtube_v', 'YT Vertical', '#ff7a29'],
      ['kick', 'Kick', '#53fc18'],
    ].map(([id, label, color]) => {
      const cnt = s.messageCounts?.[id] || 0;
      const pct = total > 0 ? Math.round((cnt / total) * 100) : 0;
      return `
        <div class="poll-bar-wrap">
          <div class="poll-bar-fill" style="width:${pct}%; background:${color}44;"></div>
          <div class="poll-bar-row">
            <span>${label}</span>
            <span>${cnt} msgs (${pct}%)</span>
          </div>
        </div>
      `;
    }).join('');

    const topHtml = (s.topChatters || []).length
      ? s.topChatters.map((c, i) => `
          <div class="marker-item">
            <span><strong>#${i + 1}</strong> <span class="plat-tag plat-${escapeHtml(c.sourceId)}">${escapeHtml(PLATFORM_LABELS[c.sourceId] || c.sourceId)}</span> ${escapeHtml(c.author)}</span>
            <strong>${c.count} msgs</strong>
          </div>
        `).join('')
      : '<p class="helper-text">Aún no hay mensajes en esta sesión.</p>';

    const markersHtml = (s.markers || []).length
      ? s.markers.map((m) => `
          <div class="marker-item">
            <div><span class="marker-time">${formatDuration(m.uptimeSec)}</span><span>${escapeHtml(m.note)}</span></div>
            <button class="icon-btn" data-del-marker="${escapeHtml(m.id)}" title="Borrar marca">🗑️</button>
          </div>
        `).join('')
      : '<p class="helper-text">Sin momentazos marcados todavía. Pulsa 🎬 Momentazo durante el directo.</p>';

    $('summaryBody').innerHTML = `
      <div class="summary-kpis">
        <div class="summary-kpi">
          <div class="helper-text">Duración</div>
          <div class="summary-kpi-val">${formatDuration(s.durationSec)}</div>
        </div>
        <div class="summary-kpi">
          <div class="helper-text">Pico Viewers</div>
          <div class="summary-kpi-val">${s.peakViewers || 0}</div>
        </div>
        <div class="summary-kpi">
          <div class="helper-text">Total Mensajes</div>
          <div class="summary-kpi-val">${total}</div>
        </div>
      </div>

      <div class="settings-group">
        <div class="settings-group-title">📡 Actividad por plataforma</div>
        ${platRows}
      </div>

      <div class="settings-group">
        <div class="settings-group-title">🎬 Momentazos para clips / TikToks (${(s.markers || []).length})</div>
        ${markersHtml}
      </div>

      <div class="settings-group">
        <div class="settings-group-title">🏆 Top 5 Chatters</div>
        ${topHtml}
      </div>
    `;

    $('summaryBody').querySelectorAll('[data-del-marker]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await api(`/api/markers/${btn.dataset.delMarker}`, { method: 'DELETE' });
      });
    });
  } catch (err) {
    $('summaryBody').innerHTML = `<p class="error-text">${escapeHtml(err.message)}</p>`;
  }
}

$('btnSummary')?.addEventListener('click', openSummaryModal);
$('btnCloseSummary')?.addEventListener('click', () => $('summaryModal').classList.add('hidden'));
$('btnResetSession')?.addEventListener('click', async () => {
  if (!confirm('¿Reiniciar cronómetro, momentazos y estadísticas de la sesión actual?')) return;
  await api('/api/session/start', { method: 'POST', body: JSON.stringify({ reset: true }) });
  openSummaryModal();
  showToast('🔄 Sesión reiniciada');
});

$('btnCopySummary')?.addEventListener('click', async () => {
  const s = state.lastSummary;
  if (!s) return;
  const lines = [
    `📊 RESUMEN DEL DIRECTO — MEFLI11`,
    `⏱️ Duración: ${formatDuration(s.durationSec)} | 👁️ Pico Viewers: ${s.peakViewers || 0} | 💬 Mensajes: ${s.totalMessages || 0}`,
    `• Twitch: ${s.messageCounts?.twitch || 0} | YT H: ${s.messageCounts?.youtube_h || 0} | YT V: ${s.messageCounts?.youtube_v || 0} | Kick: ${s.messageCounts?.kick || 0}`,
    ``,
    `🎬 MOMENTAZOS PARA CLIPS:`,
    ...((s.markers || []).length
      ? s.markers.map((m) => `  ${formatDuration(m.uptimeSec)} - ${m.note}`)
      : ['  (Ninguno marcado)']),
  ];
  await navigator.clipboard.writeText(lines.join('\n'));
  showToast('📋 Resumen y momentazos copiados al portapapeles');
});

// Pre-stream Checklist (persisted in localStorage)
function initChecklist() {
  const box = $('checklistItems');
  if (!box) return;
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(STORAGE_CHK_KEY) || '{}'); } catch { saved = {}; }
  const inputs = [...box.querySelectorAll('input[data-chk]')];

  const updateProgress = () => {
    const done = inputs.filter((i) => i.checked).length;
    if ($('checklistProgress')) $('checklistProgress').textContent = `${done}/${inputs.length}`;
  };

  inputs.forEach((inp) => {
    inp.checked = Boolean(saved[inp.dataset.chk]);
    inp.addEventListener('change', () => {
      saved[inp.dataset.chk] = inp.checked;
      localStorage.setItem(STORAGE_CHK_KEY, JSON.stringify(saved));
      updateProgress();
    });
  });

  $('btnResetChecklist')?.addEventListener('click', () => {
    saved = {};
    localStorage.setItem(STORAGE_CHK_KEY, '{}');
    inputs.forEach((i) => { i.checked = false; });
    updateProgress();
  });

  updateProgress();
}
initChecklist();

$('btnDockMode').addEventListener('click', () => {
  const grid = $('studioGrid');
  const active = grid.classList.toggle('dock-mode');
  $('btnDockMode').classList.toggle('active-toggle', active);
});

// Settings Modal
function openSettings() {
  populateSettingsForm();
  $('settingsModal').classList.remove('hidden');
}

function closeSettings() {
  $('settingsModal').classList.add('hidden');
}

$('btnSettings').addEventListener('click', openSettings);
$('btnQuickSettings').addEventListener('click', openSettings);
$('btnCloseSettings').addEventListener('click', closeSettings);
$('btnCancelSettings').addEventListener('click', closeSettings);

$('settingsForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const payload = {
    twitch: {
      channel: $('cfgTwitchChannel').value.trim(),
      botUsername: $('cfgTwitchBot').value.trim(),
      oauthToken: $('cfgTwitchOauth').value.trim(),
    },
    youtube: {
      channelHandle: $('cfgYtHandle').value.trim(),
      autoDetect: $('cfgYtAutoDetect') ? $('cfgYtAutoDetect').checked : true,
      horizontalUrl: $('cfgYtH').value.trim(),
      verticalUrl: $('cfgYtV').value.trim(),
    },
    kick: {
      channel: $('cfgKickChannel').value.trim(),
      chatroomId: $('cfgKickChatroom').value.trim(),
    },
    tiktok: {
      username: $('cfgTiktokUser').value.trim(),
    },
  };

  try {
    await api('/api/config', { method: 'POST', body: JSON.stringify(payload) });
    // Save non-secret config in browser localStorage as backup for cloud restarts
    const backup = {
      twitch: { channel: payload.twitch.channel, botUsername: payload.twitch.botUsername },
      youtube: payload.youtube,
      kick: payload.kick,
      tiktok: payload.tiktok,
    };
    localStorage.setItem(STORAGE_CFG_KEY, JSON.stringify(backup));
    closeSettings();
    showToast('✅ Configuración guardada y conectando...');
  } catch (err) {
    showToast(err.message, 4000);
  }
});

// Upload Calendar Modal
function formatCalendarDay(isoDate) {
  if (!isoDate) return 'Sin fecha';
  try {
    const [y, m, d] = isoDate.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const diffDays = Math.round((dt - today) / 86400000);
    const label = dt.toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'short' });
    if (diffDays === 0) return `🔥 HOY — ${label}`;
    if (diffDays === 1) return `⏭️ MAÑANA — ${label}`;
    if (diffDays === -1) return `Ayer — ${label}`;
    return label;
  } catch {
    return isoDate;
  }
}

function renderCalendar(items = []) {
  const list = $('calendarList');
  if (!list) return;
  if (!items.length) {
    list.innerHTML = '<p class="helper-text center">No hay vídeos en el calendario todavía.</p>';
    return;
  }
  const byDay = new Map();
  for (const item of items) {
    const key = item.date || 'Sin fecha';
    if (!byDay.has(key)) byDay.set(key, []);
    byDay.get(key).push(item);
  }
  let html = '';
  for (const [day, dayItems] of byDay.entries()) {
    const cards = dayItems.map((it) => {
      const st = escapeHtml(it.status || 'programado');
      const stLabel = st === 'publicado' ? 'Publicado' : st === 'pendiente' ? 'Sin subir' : 'Programado';
      const watchBtn = it.previewUrl
        ? `<a class="cal-watch-link" href="${escapeHtml(it.previewUrl)}" target="_blank" rel="noopener noreferrer" title="Abrir vídeo (funciona incluso antes de publicarse)">▶ Ver vídeo</a>`
        : '';
      const ytBtn = it.youtubeUrl && it.youtubeUrl !== it.previewUrl
        ? `<a class="cal-yt-link" href="${escapeHtml(it.youtubeUrl)}" target="_blank" rel="noopener noreferrer">YT</a>`
        : '';
      return `
        <div class="cal-card">
          <div class="cal-card-main">
            <div class="cal-card-top">
              <span class="cal-time">🕒 ${escapeHtml(it.time || '--:--')}</span>
              <span class="cal-status cal-status-${st}">${stLabel}</span>
            </div>
            <div class="cal-title">${escapeHtml(it.title)}</div>
            <div class="cal-meta">
              <span>📺 YT: <strong>${escapeHtml(it.youtube || '—')}</strong></span>
              <span>🎵 TikTok: <strong>${escapeHtml(it.tiktok || '—')}</strong></span>
              ${it.notes ? `<span>📝 ${escapeHtml(it.notes)}</span>` : ''}
            </div>
          </div>
          <div class="cal-card-actions">
            ${watchBtn}
            ${ytBtn}
            <button class="icon-btn" data-del-cal="${escapeHtml(it.id)}" title="Quitar del calendario">🗑️</button>
          </div>
        </div>
      `;
    }).join('');
    html += `
      <div class="cal-day-group">
        <div class="cal-day-title">${escapeHtml(formatCalendarDay(day))}</div>
        ${cards}
      </div>
    `;
  }
  list.innerHTML = html;
  list.querySelectorAll('[data-del-cal]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-del-cal');
      if (!confirm('¿Quitar este vídeo del calendario?')) return;
      try {
        const res = await api(`/api/calendar/${encodeURIComponent(id)}`, { method: 'DELETE' });
        renderCalendar(res.items || []);
        showToast('🗑️ Eliminado del calendario');
      } catch (err) {
        showToast(err.message);
      }
    });
  });
}

async function openCalendarModal() {
  $('calendarModal').classList.remove('hidden');
  try {
    const res = await api('/api/calendar');
    renderCalendar(res.items || []);
  } catch (err) {
    $('calendarList').innerHTML = `<p class="error-text">${escapeHtml(err.message)}</p>`;
  }
}

$('btnCalendar')?.addEventListener('click', openCalendarModal);
$('btnCloseCalendar')?.addEventListener('click', () => $('calendarModal').classList.add('hidden'));
$('calendarModal')?.addEventListener('click', (e) => {
  if (e.target === $('calendarModal')) $('calendarModal').classList.add('hidden');
});

$('calendarForm')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const payload = {
    date: $('calDate').value,
    time: $('calTime').value || '17:30',
    title: $('calTitle').value.trim(),
    previewUrl: $('calPreviewUrl').value.trim(),
    status: $('calStatus').value,
    youtube: $('calYt').value.trim() || 'Programado',
    tiktok: $('calTt').value.trim() || 'Programado',
    notes: $('calNotes').value.trim(),
  };
  try {
    const res = await api('/api/calendar', { method: 'POST', body: JSON.stringify(payload) });
    renderCalendar(res.items || []);
    $('calendarForm').reset();
    $('calTime').value = '17:30';
    $('calAddDetails').open = false;
    showToast('✅ Vídeo añadido al calendario');
  } catch (err) {
    showToast(err.message);
  }
});

// Trello-style Channel Board + Internal Team Chat
const COL_ORDER = ['todo', 'doing', 'review', 'done'];
const STORAGE_TEAM_AUTHOR = 'mefli_team_author';

if ($('teamChatAuthor')) {
  const savedAuthor = localStorage.getItem(STORAGE_TEAM_AUTHOR);
  if (savedAuthor) $('teamChatAuthor').value = savedAuthor;
  $('teamChatAuthor').addEventListener('change', (e) => {
    localStorage.setItem(STORAGE_TEAM_AUTHOR, e.target.value);
  });
}

function renderWorkspace(ws) {
  if (!ws) return;
  const tasks = ws.tasks || [];
  for (const col of COL_ORDER) {
    const listEl = document.querySelector(`[data-col-list="${col}"]`);
    const countEl = document.querySelector(`[data-col-count="${col}"]`);
    const colTasks = tasks.filter((t) => t.column === col);
    if (countEl) countEl.textContent = String(colTasks.length);
    if (!listEl) continue;

    const colIdx = COL_ORDER.indexOf(col);
    listEl.innerHTML = colTasks.map((t) => {
      const prevBtn = colIdx > 0
        ? `<button class="k-mini-btn" data-move-task="${escapeHtml(t.id)}" data-move-to="${COL_ORDER[colIdx - 1]}" title="Mover atrás">←</button>`
        : '';
      const nextBtn = colIdx < COL_ORDER.length - 1
        ? `<button class="k-mini-btn" data-move-task="${escapeHtml(t.id)}" data-move-to="${COL_ORDER[colIdx + 1]}" title="Mover adelante">→</button>`
        : '';
      const linkBtn = t.link
        ? `<a class="k-mini-btn" href="${escapeHtml(t.link)}" target="_blank" rel="noopener noreferrer">▶ Ver</a>`
        : '';
      return `
        <div class="k-card" draggable="true" data-task-id="${escapeHtml(t.id)}">
          <div class="k-card-top">
            <span class="k-tag k-tag-${escapeHtml(t.tag || 'Short')}">${escapeHtml(t.tag || 'Short')}</span>
            <span class="k-assignee">${escapeHtml(t.assignee || 'Editor')}</span>
          </div>
          <div class="k-title">${escapeHtml(t.title)}</div>
          <div class="k-actions">
            <div class="k-move-btns">${prevBtn}${nextBtn}${linkBtn}</div>
            <button class="k-mini-btn" data-del-task="${escapeHtml(t.id)}" title="Borrar tarea">🗑️</button>
          </div>
        </div>
      `;
    }).join('');
  }

  // Wire buttons & drag-and-drop
  document.querySelectorAll('[data-move-task]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-move-task');
      const column = btn.getAttribute('data-move-to');
      const res = await api(`/api/workspace/tasks/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ column }),
      });
      renderWorkspace(res.workspace);
    });
  });

  document.querySelectorAll('[data-del-task]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-del-task');
      if (!confirm('¿Borrar esta tarjeta?')) return;
      const res = await api(`/api/workspace/tasks/${encodeURIComponent(id)}`, { method: 'DELETE' });
      renderWorkspace(res.workspace);
    });
  });

  document.querySelectorAll('.k-card[draggable="true"]').forEach((card) => {
    card.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData('text/plain', card.getAttribute('data-task-id'));
    });
  });

  // Render Team Chat
  const feed = $('teamChatFeed');
  if (feed) {
    const msgs = ws.chat || [];
    feed.innerHTML = msgs.map((m) => {
      const tStr = new Date(m.timestamp || Date.now()).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
      const auth = escapeHtml(m.author || 'Equipo');
      return `
        <div class="t-msg">
          <div class="t-msg-meta">
            <span class="t-msg-author-${auth}">${auth}</span>
            <span>${tStr}</span>
          </div>
          <div>${escapeHtml(m.text)}</div>
        </div>
      `;
    }).join('');
    feed.scrollTop = feed.scrollHeight;
  }
}

document.querySelectorAll('.kanban-col').forEach((colEl) => {
  colEl.addEventListener('dragover', (e) => {
    e.preventDefault();
    colEl.classList.add('drag-over');
  });
  colEl.addEventListener('dragleave', () => colEl.classList.remove('drag-over'));
  colEl.addEventListener('drop', async (e) => {
    e.preventDefault();
    colEl.classList.remove('drag-over');
    const id = e.dataTransfer.getData('text/plain');
    const column = colEl.getAttribute('data-col');
    if (!id || !column) return;
    try {
      const res = await api(`/api/workspace/tasks/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ column }),
      });
      renderWorkspace(res.workspace);
    } catch (err) {
      showToast(err.message);
    }
  });
});

async function openWorkspaceModal() {
  $('workspaceModal').classList.remove('hidden');
  try {
    const ws = await api('/api/workspace');
    state.workspace = ws;
    renderWorkspace(ws);
  } catch (err) {
    showToast(err.message);
  }
}

$('btnWorkspace')?.addEventListener('click', openWorkspaceModal);
$('btnCloseWorkspace')?.addEventListener('click', () => $('workspaceModal').classList.add('hidden'));
$('workspaceModal')?.addEventListener('click', (e) => {
  if (e.target === $('workspaceModal')) $('workspaceModal').classList.add('hidden');
});

$('taskForm')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const res = await api('/api/workspace/tasks', {
      method: 'POST',
      body: JSON.stringify({
        title: $('taskTitle').value.trim(),
        column: $('taskCol').value,
        tag: $('taskTag').value,
        assignee: $('taskAssignee').value,
        link: $('taskLink').value.trim(),
      }),
    });
    renderWorkspace(res.workspace);
    $('taskTitle').value = '';
    $('taskLink').value = '';
    showToast('✅ Tarea añadida al tablero');
  } catch (err) {
    showToast(err.message);
  }
});

$('teamChatForm')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = $('teamChatInput').value.trim();
  if (!text) return;
  try {
    const res = await api('/api/workspace/chat', {
      method: 'POST',
      body: JSON.stringify({
        author: $('teamChatAuthor')?.value || 'Mefli',
        text,
      }),
    });
    renderWorkspace(res.workspace);
    $('teamChatInput').value = '';
  } catch (err) {
    showToast(err.message);
  }
});

// Boot
async function boot() {
  try {
    const health = await fetch('/api/health').then((r) => r.json());
    if (health.channelAvatar) applyChannelAvatar(health.channelAvatar);
    if (health.authRequired && !state.pin) {
      openPinPrompt();
      return;
    }
    connectWS();
  } catch {
    connectWS();
  }
}

boot();
