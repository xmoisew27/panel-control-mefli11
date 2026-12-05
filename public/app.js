const STORAGE_PIN_KEY = 'mefli11_pin';
const STORAGE_CFG_KEY = 'mefli11_saved_config';
const STORAGE_FONT_KEY = 'mefli11_font_size';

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
  spotlight: null,
  metrics: { totalViewers: null, messagesPerMinute: 0, messageCounts: {} },
  activeFilter: 'all',
  searchQuery: '',
  autoScroll: true,
  ttsEnabled: false,
  ttsQueue: [],
  ttsPlaying: false,
  ttsAudio: null,
  fontSize: Number(localStorage.getItem(STORAGE_FONT_KEY) || 14),
};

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
const spotlightPreview = $('spotlightPreview');
const btnClearSpotlight = $('btnClearSpotlight');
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

  const platLabel = PLATFORM_LABELS[msg.sourceId] || msg.sourceLabel || msg.platform;
  const authorColor = msg.authorColor || '#e2e8f0';

  div.innerHTML = `
    <span class="msg-time">${formatTime(msg.timestamp)}</span>
    <span class="plat-tag plat-${escapeHtml(msg.sourceId)}">${escapeHtml(platLabel)}</span>
    ${badgesHtml}
    <span class="msg-author" style="color:${escapeHtml(authorColor)}">${escapeHtml(msg.author)}:</span>
    ${amountHtml}
    <span class="msg-text">${renderMessageParts(msg.parts, msg.text)}</span>
    <div class="msg-actions">
      <button class="msg-action-btn" data-spotlight="${escapeHtml(msg.id)}" title="Destacar este mensaje en OBS">⭐ OBS</button>
    </div>
  `;

  div.querySelector('[data-spotlight]')?.addEventListener('click', () => {
    setSpotlight(msg.id);
  });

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

  if (state.ttsEnabled) {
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
  let activeCount = 0;

  for (const id of order) {
    const st = state.statuses[id];
    if (!st) continue;
    if (st.status === 'connected') activeCount++;

    const dotClass =
      st.status === 'connected' ? 'dot-ok' :
      st.status === 'connecting' ? 'dot-warn' :
      st.status === 'error' ? 'dot-err' : 'dot-off';

    const statusText =
      st.status === 'connected' ? 'Conectado' :
      st.status === 'connecting' ? 'Conectando...' :
      st.status === 'error' ? 'Error' :
      st.meta?.upcoming ? 'Próximamente' : 'Desconectado';

    const detail = st.meta?.channel
      ? `@${st.meta.channel}`
      : st.meta?.title
      ? st.meta.title
      : st.meta?.videoId
      ? `ID: ${st.meta.videoId}`
      : st.meta?.note || 'Sin configurar';

    const viewersText = typeof st.viewers === 'number' ? `👁️ ${st.viewers}` : '';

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
        <span class="platform-viewers">${escapeHtml(viewersText || statusText)}</span>
      </div>
      <div class="platform-meta" title="${escapeHtml(detail)}">${escapeHtml(detail)}</div>
      ${st.error ? `<div class="platform-err">${escapeHtml(st.error)}</div>` : ''}
      ${id !== 'tiktok' ? `
        <div class="platform-card-actions">
          ${st.status === 'connected' || st.status === 'connecting'
            ? `<button class="btn btn-sm btn-ghost" data-disc="${id}">Desconectar</button>`
            : `<button class="btn btn-sm btn-ghost" data-conn="${id}">Conectar</button>`}
        </div>
      ` : ''}
    `;

    card.querySelector('[data-conn]')?.addEventListener('click', () => reconnectAdapter(id));
    card.querySelector('[data-disc]')?.addEventListener('click', () => disconnectAdapter(id));
    platformCards.appendChild(card);
  }

  $('activeCount').textContent = `${activeCount}/4`;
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

function renderSpotlight() {
  const s = state.spotlight;
  if (!s) {
    spotlightPreview.classList.remove('active');
    btnClearSpotlight.classList.add('hidden');
    spotlightPreview.innerHTML = '<p class="helper-text">Haz clic en la ⭐ de cualquier mensaje del chat para mostrarlo en grande en OBS.</p>';
    return;
  }
  spotlightPreview.classList.add('active');
  btnClearSpotlight.classList.remove('hidden');
  spotlightPreview.innerHTML = `
    <div style="margin-bottom:6px;">
      <span class="plat-tag plat-${escapeHtml(s.sourceId)}">${escapeHtml(PLATFORM_LABELS[s.sourceId] || s.sourceLabel)}</span>
      <strong style="color:${escapeHtml(s.authorColor || '#fff')}">${escapeHtml(s.author)}</strong>
    </div>
    <div style="font-size:13.5px; line-height:1.4;">${renderMessageParts(s.parts, s.text)}</div>
  `;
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
  if (!state.config) return;
  if ($('quickYtChannel')) $('quickYtChannel').value = state.config.youtube?.channelHandle || '';
  $('quickYtH').value = state.config.youtube?.horizontalUrl || '';
  $('quickYtV').value = state.config.youtube?.verticalUrl || '';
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
      state.spotlight = d.spotlight || null;
      state.metrics = d.metrics || state.metrics;
      if (d.channelAvatar) applyChannelAvatar(d.channelAvatar);

      renderPlatforms();
      renderAllMessages();
      renderActivity();
      renderSpotlight();
      syncQuickInputsFromConfig();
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

    if (packet.type === 'spotlight') {
      state.spotlight = packet.data;
      renderSpotlight();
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
    state.pin = pin;
    localStorage.setItem(STORAGE_PIN_KEY, pin);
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

$('btnClearSpotlight').addEventListener('click', () => setSpotlight(null));

// Quick YouTube Dual connect
$('btnConnectYtH').addEventListener('click', async () => {
  const url = $('quickYtH').value.trim();
  try {
    await api('/api/adapters/youtube_h/connect', { method: 'POST', body: JSON.stringify({ url }) });
    showToast('Conectando YouTube Horizontal...');
  } catch (err) {
    showToast(err.message);
  }
});

$('btnConnectYtV').addEventListener('click', async () => {
  const url = $('quickYtV').value.trim();
  try {
    await api('/api/adapters/youtube_v/connect', { method: 'POST', body: JSON.stringify({ url }) });
    showToast('Conectando YouTube Vertical...');
  } catch (err) {
    showToast(err.message);
  }
});

// Auto-discover both YouTube lives from channel URL
$('btnAutoDiscoverYt').addEventListener('click', async () => {
  const fb = $('discoverFeedback');
  const handle = ($('quickYtChannel')?.value || state.config?.youtube?.channelHandle || '').trim();
  if (!handle) {
    showToast('Pega primero la URL del canal de YouTube (ej: https://youtube.com/@Mefli11)');
    $('quickYtChannel')?.focus();
    return;
  }
  fb.textContent = `Buscando directos activos en ${handle}...`;
  fb.classList.remove('hidden');

  try {
    const { lives } = await api('/api/youtube/discover', {
      method: 'POST',
      body: JSON.stringify({ channel: handle, saveChannel: true }),
    });
    if (!lives || lives.length === 0) {
      fb.textContent = 'Canal guardado. No hay directos activos ahora mismo — seguirá comprobando cada 45 s automáticamente.';
      return;
    }

    const summary = lives
      .map((l) => `${l.orientation === 'vertical' ? 'Vertical (9:16)' : 'Horizontal (16:9)'}`)
      .join(' + ');
    fb.textContent = `✅ Conectado automáticamente: ${summary}.`;
    showToast(`YouTube conectado: ${summary}`);
  } catch (err) {
    fb.textContent = `Error: ${err.message}`;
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

$('btnCopySpotlight').addEventListener('click', async () => {
  const url = `${location.origin}/spotlight`;
  await navigator.clipboard.writeText(url);
  showToast('URL del Mensaje Destacado para OBS copiada');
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
