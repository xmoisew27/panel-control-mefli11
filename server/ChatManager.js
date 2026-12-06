import { EventEmitter } from 'node:events';
import { TwitchAdapter } from './adapters/TwitchAdapter.js';
import { YouTubeAdapter, discoverYouTubeLives, normalizeYouTubeChannel } from './adapters/YouTubeAdapter.js';
import { KickAdapter } from './adapters/KickAdapter.js';
import { TikTokAdapter } from './adapters/TikTokAdapter.js';
import { EmoteService } from './EmoteService.js';
import { loadConfig, saveConfig, sanitizeConfigForClient } from './configStore.js';

const MAX_MESSAGES = 300;
const MAX_ACTIVITY = 100;

export class ChatManager extends EventEmitter {
  constructor() {
    super();
    this.config = loadConfig();
    this.messages = [];
    this.seenMessageIds = new Set();
    this.recentFingerprints = new Map(); // fingerprint -> timestamp
    this.activity = [];
    this.spotlight = null;
    this.channelAvatar = null;
    this.seenAuthors = new Set();
    this.emoteService = new EmoteService();
    this.poll = null;
    this.pollVoters = new Map(); // voterKey -> optionIndex
    this.sessionStartedAt = null;
    this.peakViewers = 0;
    this.chatterCounts = new Map(); // key -> { author, sourceId, count }
    this.markers = []; // { id, timestamp, uptimeSec, note }
    this.messageTimestamps = [];
    this.messageCounts = {
      twitch: 0,
      youtube_h: 0,
      youtube_v: 0,
      kick: 0,
      tiktok: 0,
    };

    this.adapters = {
      twitch: new TwitchAdapter(),
      youtube_h: new YouTubeAdapter('horizontal'),
      youtube_v: new YouTubeAdapter('vertical'),
      kick: new KickAdapter(),
      tiktok: new TikTokAdapter(),
    };
    this.ytAutoTimer = null;
    this.ytSyncInFlight = false;

    for (const adapter of Object.values(this.adapters)) {
      adapter.on('message', (msg) => this._onMessage(msg));
      adapter.on('activity', (act) => this._onActivity(act));
      adapter.on('status', (st) => this._onStatus(st));
    }
  }

  async initFromConfig() {
    const tasks = [];
    if (this.config.twitch?.channel) {
      tasks.push(this.adapters.twitch.connect(this.config.twitch));
    }
    // Only connect manual YouTube URLs on boot if autoDetect is disabled
    if (this.config.youtube?.autoDetect === false) {
      if (this.config.youtube?.horizontalUrl) {
        tasks.push(this.adapters.youtube_h.connect({ url: this.config.youtube.horizontalUrl }));
      }
      if (this.config.youtube?.verticalUrl) {
        tasks.push(this.adapters.youtube_v.connect({ url: this.config.youtube.verticalUrl }));
      }
    }
    if (this.config.kick?.channel || this.config.kick?.chatroomId) {
      tasks.push(this.adapters.kick.connect(this.config.kick));
    }
    await Promise.allSettled(tasks);
    this._setupYouTubeAutoWatcher();
    this.refreshChannelAvatar().catch(() => {});
    this.emoteService.loadForChannel(this.config.twitch?.channel).catch(() => {});
  }

  async refreshChannelAvatar() {
    // 1. Try Twitch profile image first (fast & reliable)
    const twChannel = this.adapters.twitch.cleanChannel(this.config.twitch?.channel);
    if (twChannel) {
      try {
        const res = await fetch('https://gql.twitch.tv/gql', {
          method: 'POST',
          headers: {
            'Client-ID': 'kimne78kx3ncx6brgo4mv6wki5h1ko',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            query: `query { user(login: "${twChannel.replace(/"/g, '')}") { profileImageURL(width: 150) } }`,
          }),
          signal: AbortSignal.timeout(8000),
        });
        if (res.ok) {
          const json = await res.json();
          const url = json?.data?.user?.profileImageURL;
          if (url) {
            this.channelAvatar = url;
            this.emit('broadcast', { type: 'channel_avatar', data: url });
            return url;
          }
        }
      } catch {
        // fallback to YouTube
      }
    }

    // 2. Fallback to YouTube channel og:image
    const ytHandle = normalizeYouTubeChannel(this.config.youtube?.channelHandle);
    if (ytHandle) {
      try {
        const res = await fetch(`https://www.youtube.com/${ytHandle}`, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
            Cookie: 'SOCS=CAESEwgDEgk0ODE3Nzk3MjQaAmVuIAEaBgiA_LyaBg',
          },
          signal: AbortSignal.timeout(8000),
        });
        if (res.ok) {
          const html = await res.text();
          const m = html.match(/<meta property="og:image" content="([^"]+)"/i);
          if (m && m[1]) {
            this.channelAvatar = m[1];
            this.emit('broadcast', { type: 'channel_avatar', data: m[1] });
            return m[1];
          }
        }
      } catch {
        // ignore
      }
    }

    return this.channelAvatar;
  }

  _setupYouTubeAutoWatcher() {
    if (this.ytAutoTimer) {
      clearInterval(this.ytAutoTimer);
      this.ytAutoTimer = null;
    }
    if (this.config.youtube?.channelHandle && this.config.youtube?.autoDetect !== false) {
      this.syncYouTubeAutoDetect().catch(() => {});
      this.ytAutoTimer = setInterval(() => {
        this.syncYouTubeAutoDetect().catch(() => {});
      }, 45_000);
    }
  }

  async syncYouTubeAutoDetect(overrideChannel = null) {
    const channel = (overrideChannel || this.config.youtube?.channelHandle || '').trim();
    if (!channel || this.ytSyncInFlight) return { channel, lives: [], connected: {} };

    this.ytSyncInFlight = true;
    try {
      const lives = await discoverYouTubeLives(channel);
      let horiz = lives.find((l) => l.orientation === 'horizontal') || null;
      let vert = lives.find((l) => l.orientation === 'vertical') || null;
      // Guarantee BOTH simultaneous streams connect even if both have ambiguous orientation
      if (lives.length >= 2) {
        if (!horiz) horiz = lives.find((l) => l !== vert) || null;
        if (!vert) vert = lives.find((l) => l !== horiz) || null;
      }
      const connected = {};

      if (horiz) {
        if (this.adapters.youtube_h.videoId !== horiz.videoId || this.adapters.youtube_h.status !== 'connected') {
          this.config.youtube.horizontalUrl = horiz.url;
          await this.adapters.youtube_h.connect({ url: horiz.url });
          connected.horizontal = horiz;
        }
      } else {
        // Stream ended or offline -> cleanly stop old videoId so it shows "No está en live"
        if (this.adapters.youtube_h.videoId) {
          await this.adapters.youtube_h.disconnect();
          this.config.youtube.horizontalUrl = '';
        }
        this.adapters.youtube_h.setStatus('offline', null, { viewers: null, meta: { live: false, note: 'No está en live' } });
      }

      if (vert) {
        if (this.adapters.youtube_v.videoId !== vert.videoId || this.adapters.youtube_v.status !== 'connected') {
          this.config.youtube.verticalUrl = vert.url;
          await this.adapters.youtube_v.connect({ url: vert.url });
          connected.vertical = vert;
        }
      } else {
        // Stream ended or offline -> cleanly stop old videoId so it shows "No está en live"
        if (this.adapters.youtube_v.videoId) {
          await this.adapters.youtube_v.disconnect();
          this.config.youtube.verticalUrl = '';
        }
        this.adapters.youtube_v.setStatus('offline', null, { viewers: null, meta: { live: false, note: 'No está en live' } });
      }

      if (connected.horizontal || connected.vertical) {
        saveConfig(this.config);
        this.emit('broadcast', { type: 'config_updated', data: sanitizeConfigForClient(this.config) });
      }

      return { channel, lives, connected };
    } finally {
      this.ytSyncInFlight = false;
    }
  }

  _onMessage(msg) {
    // 0. Strict deduplication (prevents duplicates on YouTube continuation reload / reconnect)
    if (msg.id) {
      if (this.seenMessageIds.has(msg.id)) return;
      this.seenMessageIds.add(msg.id);
      if (this.seenMessageIds.size > 2000) {
        const first = this.seenMessageIds.values().next().value;
        this.seenMessageIds.delete(first);
      }
    }
    const fpNow = Date.now();
    const fp = `${msg.sourceId}|${msg.author}|${msg.text}`;
    const lastFpTs = this.recentFingerprints.get(fp);
    if (lastFpTs && fpNow - lastFpTs < 12_000) return;
    this.recentFingerprints.set(fp, fpNow);
    if (this.recentFingerprints.size > 500) {
      const oldestKey = this.recentFingerprints.keys().next().value;
      this.recentFingerprints.delete(oldestKey);
    }

    // 1. Enrich with 7TV / BTTV / FFZ emotes
    msg.parts = this.emoteService.enrichParts(msg.parts);

    // 2. Mark "1er mensaje" for first-time chatters in this session
    const authorKey = `${msg.sourceId}:${String(msg.author || '').toLowerCase()}`;
    if (authorKey && !this.seenAuthors.has(authorKey)) {
      this.seenAuthors.add(authorKey);
      msg.isFirstMessage = true;
      if (this.seenAuthors.size > 5000) this.seenAuthors.clear();
    } else {
      msg.isFirstMessage = false;
    }

    // 3. Process multiplatform poll votes (!1, !2, !3, !4 or 1, 2, 3, 4)
    if (this.poll && this.poll.active && msg.text) {
      this._tryRegisterPollVote(authorKey, msg.text);
    }

    // Track Top Chatters for session summary
    if (msg.author) {
      const prev = this.chatterCounts.get(authorKey);
      if (prev) {
        prev.count++;
      } else {
        this.chatterCounts.set(authorKey, { author: msg.author, sourceId: msg.sourceId, count: 1 });
      }
    }

    this.messages.push(msg);
    if (this.messages.length > MAX_MESSAGES) {
      this.messages.shift();
    }
    if (this.messageCounts[msg.sourceId] !== undefined) {
      this.messageCounts[msg.sourceId]++;
    }
    const now = Date.now();
    this.messageTimestamps.push(now);
    const cutoff = now - 60_000;
    while (this.messageTimestamps.length > 0 && this.messageTimestamps[0] < cutoff) {
      this.messageTimestamps.shift();
    }
    this.emit('broadcast', { type: 'chat_message', data: msg });
  }

  _onActivity(act) {
    this.activity.unshift(act);
    if (this.activity.length > MAX_ACTIVITY) {
      this.activity.pop();
    }
    this.emit('broadcast', { type: 'activity', data: act });
  }

  _onStatus(st) {
    // Auto-start session uptime when any platform goes LIVE
    const isYt = st.id === 'youtube_h' || st.id === 'youtube_v';
    const isLive = (isYt && st.status === 'connected') || (!isYt && st.status === 'connected' && st.meta?.live === true);
    if (isLive && !this.sessionStartedAt) {
      this.sessionStartedAt = Date.now();
      this.emit('broadcast', { type: 'session_update', data: this.getSessionMeta() });
    }
    this._updatePeakViewers();
    this.emit('broadcast', { type: 'adapter_status', data: st });
  }

  _updatePeakViewers() {
    let total = 0;
    for (const adapter of Object.values(this.adapters)) {
      if (typeof adapter.viewers === 'number' && adapter.viewers > 0) {
        total += adapter.viewers;
      }
    }
    if (total > this.peakViewers) {
      this.peakViewers = total;
    }
  }

  getSessionMeta() {
    return {
      startedAt: this.sessionStartedAt,
      peakViewers: this.peakViewers,
      markersCount: this.markers.length,
    };
  }

  startOrResetSession(reset = false) {
    if (reset) {
      this.sessionStartedAt = Date.now();
      this.peakViewers = 0;
      this.chatterCounts.clear();
      this.markers = [];
      this.seenAuthors.clear();
      for (const k of Object.keys(this.messageCounts)) this.messageCounts[k] = 0;
    } else if (!this.sessionStartedAt) {
      this.sessionStartedAt = Date.now();
    }
    const meta = this.getSessionMeta();
    this.emit('broadcast', { type: 'session_update', data: meta });
    this.emit('broadcast', { type: 'markers_update', data: this.markers });
    return meta;
  }

  addMarker(note = '') {
    if (!this.sessionStartedAt) {
      this.sessionStartedAt = Date.now();
      this.emit('broadcast', { type: 'session_update', data: this.getSessionMeta() });
    }
    const now = Date.now();
    const uptimeSec = Math.max(0, Math.floor((now - this.sessionStartedAt) / 1000));
    const marker = {
      id: `mk-${now}`,
      timestamp: now,
      uptimeSec,
      note: String(note || '').trim() || 'Momentazo',
    };
    this.markers.push(marker);
    this.emit('broadcast', { type: 'markers_update', data: this.markers });
    return marker;
  }

  deleteMarker(id) {
    this.markers = this.markers.filter((m) => m.id !== id);
    this.emit('broadcast', { type: 'markers_update', data: this.markers });
    return this.markers;
  }

  getSessionSummary() {
    this._updatePeakViewers();
    const durationSec = this.sessionStartedAt
      ? Math.max(0, Math.floor((Date.now() - this.sessionStartedAt) / 1000))
      : 0;
    const totalMessages = Object.values(this.messageCounts).reduce((a, b) => a + b, 0);
    const topChatters = Array.from(this.chatterCounts.values())
      .sort((a, b) => b.count - a.count)
      .slice(0, 5);
    return {
      startedAt: this.sessionStartedAt,
      durationSec,
      peakViewers: this.peakViewers,
      totalMessages,
      messageCounts: { ...this.messageCounts },
      topChatters,
      markers: [...this.markers],
    };
  }

  getMetrics() {
    const now = Date.now();
    const cutoff = now - 60_000;
    while (this.messageTimestamps.length > 0 && this.messageTimestamps[0] < cutoff) {
      this.messageTimestamps.shift();
    }
    let totalViewers = 0;
    let hasViewerData = false;
    for (const adapter of Object.values(this.adapters)) {
      if (typeof adapter.viewers === 'number') {
        totalViewers += adapter.viewers;
        hasViewerData = true;
      }
    }
    return {
      totalViewers: hasViewerData ? totalViewers : null,
      messagesPerMinute: this.messageTimestamps.length,
      messageCounts: { ...this.messageCounts },
    };
  }

  getStatuses() {
    const out = {};
    for (const [id, adapter] of Object.entries(this.adapters)) {
      out[id] = adapter.getStatus();
    }
    return out;
  }

  getPollState() {
    if (!this.poll) return null;
    return {
      id: this.poll.id,
      question: this.poll.question,
      active: this.poll.active,
      options: this.poll.options.map((o) => ({ ...o })),
      totalVotes: this.poll.totalVotes,
      createdAt: this.poll.createdAt,
    };
  }

  startPoll({ question, options }) {
    const q = String(question || '').trim();
    const cleanOpts = (Array.isArray(options) ? options : [])
      .map((o) => String(o || '').trim())
      .filter(Boolean)
      .slice(0, 4);
    if (!q) throw new Error('Escribe una pregunta para la encuesta.');
    if (cleanOpts.length < 2) throw new Error('Añade al menos 2 opciones.');

    this.pollVoters.clear();
    this.poll = {
      id: `poll-${Date.now()}`,
      question: q,
      active: true,
      options: cleanOpts.map((label, idx) => ({ index: idx + 1, label, votes: 0 })),
      totalVotes: 0,
      createdAt: Date.now(),
    };
    const state = this.getPollState();
    this.emit('broadcast', { type: 'poll_update', data: state });
    return state;
  }

  endPoll() {
    if (!this.poll) return null;
    this.poll.active = false;
    const state = this.getPollState();
    this.emit('broadcast', { type: 'poll_update', data: state });
    return state;
  }

  clearPoll() {
    this.poll = null;
    this.pollVoters.clear();
    this.emit('broadcast', { type: 'poll_update', data: null });
    return null;
  }

  _tryRegisterPollVote(voterKey, text) {
    const m = String(text).trim().match(/^!?([1-4])(?:\s|$)/);
    if (!m) return;
    const optIndex = Number(m[1]);
    const option = this.poll.options.find((o) => o.index === optIndex);
    if (!option) return;

    const prevIndex = this.pollVoters.get(voterKey);
    if (prevIndex === optIndex) return;
    if (prevIndex) {
      const prevOpt = this.poll.options.find((o) => o.index === prevIndex);
      if (prevOpt && prevOpt.votes > 0) prevOpt.votes--;
    } else {
      this.poll.totalVotes++;
    }
    this.pollVoters.set(voterKey, optIndex);
    option.votes++;
    this.emit('broadcast', { type: 'poll_update', data: this.getPollState() });
  }

  getSnapshot() {
    return {
      config: sanitizeConfigForClient(this.config),
      statuses: this.getStatuses(),
      messages: this.messages.slice(-120),
      activity: this.activity.slice(0, 40),
      spotlight: this.spotlight,
      poll: this.getPollState(),
      session: this.getSessionMeta(),
      markers: this.markers,
      channelAvatar: this.channelAvatar,
      metrics: this.getMetrics(),
    };
  }

  async updateConfig(partial = {}) {
    const prev = JSON.parse(JSON.stringify(this.config));

    if (partial.twitch) {
      this.config.twitch = {
        ...this.config.twitch,
        channel: partial.twitch.channel !== undefined ? partial.twitch.channel.trim() : this.config.twitch.channel,
        botUsername: partial.twitch.botUsername !== undefined ? partial.twitch.botUsername.trim() : this.config.twitch.botUsername,
        oauthToken: partial.twitch.oauthToken !== undefined && partial.twitch.oauthToken !== ''
          ? partial.twitch.oauthToken.trim()
          : (partial.twitch.clearOauthToken ? '' : this.config.twitch.oauthToken),
      };
    }

    if (partial.youtube) {
      this.config.youtube = {
        ...this.config.youtube,
        channelHandle: partial.youtube.channelHandle !== undefined ? partial.youtube.channelHandle.trim() : this.config.youtube.channelHandle,
        autoDetect: partial.youtube.autoDetect !== undefined ? Boolean(partial.youtube.autoDetect) : this.config.youtube.autoDetect,
        horizontalUrl: partial.youtube.horizontalUrl !== undefined ? partial.youtube.horizontalUrl.trim() : this.config.youtube.horizontalUrl,
        verticalUrl: partial.youtube.verticalUrl !== undefined ? partial.youtube.verticalUrl.trim() : this.config.youtube.verticalUrl,
      };
    }

    if (partial.kick) {
      this.config.kick = {
        ...this.config.kick,
        channel: partial.kick.channel !== undefined ? partial.kick.channel.trim() : this.config.kick.channel,
        chatroomId: partial.kick.chatroomId !== undefined ? String(partial.kick.chatroomId).trim() : this.config.kick.chatroomId,
      };
    }

    if (partial.tiktok) {
      this.config.tiktok = {
        ...this.config.tiktok,
        username: partial.tiktok.username !== undefined ? partial.tiktok.username.trim() : this.config.tiktok.username,
      };
    }

    if (partial.overlay) {
      this.config.overlay = { ...this.config.overlay, ...partial.overlay };
    }

    saveConfig(this.config);

    // Reconnect any changed platforms
    const reconnects = [];
    if (
      this.config.twitch.channel !== prev.twitch.channel ||
      this.config.twitch.botUsername !== prev.twitch.botUsername ||
      this.config.twitch.oauthToken !== prev.twitch.oauthToken
    ) {
      reconnects.push(this.adapters.twitch.connect(this.config.twitch));
    }

    if (this.config.youtube.horizontalUrl !== prev.youtube.horizontalUrl) {
      reconnects.push(this.adapters.youtube_h.connect({ url: this.config.youtube.horizontalUrl }));
    }

    if (this.config.youtube.verticalUrl !== prev.youtube.verticalUrl) {
      reconnects.push(this.adapters.youtube_v.connect({ url: this.config.youtube.verticalUrl }));
    }

    if (
      this.config.kick.channel !== prev.kick.channel ||
      this.config.kick.chatroomId !== prev.kick.chatroomId
    ) {
      reconnects.push(this.adapters.kick.connect(this.config.kick));
    }

    await Promise.allSettled(reconnects);
    if (
      this.config.youtube.channelHandle !== prev.youtube.channelHandle ||
      this.config.youtube.autoDetect !== prev.youtube.autoDetect
    ) {
      this._setupYouTubeAutoWatcher();
    }
    if (
      this.config.twitch.channel !== prev.twitch.channel ||
      this.config.youtube.channelHandle !== prev.youtube.channelHandle
    ) {
      this.refreshChannelAvatar().catch(() => {});
      this.emoteService.loadForChannel(this.config.twitch?.channel).catch(() => {});
    }
    this.emit('broadcast', { type: 'config_updated', data: sanitizeConfigForClient(this.config) });
    return this.getSnapshot();
  }

  async connectAdapter(id, overrideConfig = null) {
    const adapter = this.adapters[id];
    if (!adapter) throw new Error(`Plataforma desconocida: ${id}`);

    if (id === 'twitch') {
      if (overrideConfig) Object.assign(this.config.twitch, overrideConfig);
      saveConfig(this.config);
      await adapter.connect(this.config.twitch);
    } else if (id === 'youtube_h') {
      if (overrideConfig?.url !== undefined) this.config.youtube.horizontalUrl = overrideConfig.url.trim();
      saveConfig(this.config);
      await adapter.connect({ url: this.config.youtube.horizontalUrl });
    } else if (id === 'youtube_v') {
      if (overrideConfig?.url !== undefined) this.config.youtube.verticalUrl = overrideConfig.url.trim();
      saveConfig(this.config);
      await adapter.connect({ url: this.config.youtube.verticalUrl });
    } else if (id === 'kick') {
      if (overrideConfig) Object.assign(this.config.kick, overrideConfig);
      saveConfig(this.config);
      await adapter.connect(this.config.kick);
    } else if (id === 'tiktok') {
      await adapter.connect(this.config.tiktok);
    }
    return adapter.getStatus();
  }

  async disconnectAdapter(id) {
    const adapter = this.adapters[id];
    if (!adapter) throw new Error(`Plataforma desconocida: ${id}`);
    await adapter.disconnect();
    return adapter.getStatus();
  }

  async sendChatMessage(target, text) {
    const clean = String(text || '').trim();
    if (!clean) throw new Error('El mensaje está vacío.');

    if (target === 'all') {
      const sendable = Object.values(this.adapters).filter((a) => a.canSend && a.status === 'connected');
      if (sendable.length === 0) {
        throw new Error('No hay ninguna plataforma conectada con permisos de envío (configura el OAuth Token de Twitch en Ajustes).');
      }
      await Promise.all(sendable.map((a) => a.sendMessage(clean)));
      return { sentTo: sendable.map((a) => a.id) };
    }

    const adapter = this.adapters[target];
    if (!adapter) throw new Error(`Plataforma desconocida: ${target}`);
    await adapter.sendMessage(clean);
    return { sentTo: [adapter.id] };
  }

  setSpotlight(messageIdOrObj) {
    if (!messageIdOrObj) {
      this.spotlight = null;
    } else if (typeof messageIdOrObj === 'string') {
      const found = this.messages.find((m) => m.id === messageIdOrObj);
      this.spotlight = found || null;
    } else {
      this.spotlight = messageIdOrObj;
    }
    this.emit('broadcast', { type: 'spotlight', data: this.spotlight });
    return this.spotlight;
  }

  clearMessages() {
    this.messages = [];
    this.emit('broadcast', { type: 'chat_cleared', data: null });
  }

  simulateDemo() {
    const demoEvents = [
      {
        delay: 100,
        fn: () => this.adapters.twitch.emitMessage({
          author: 'CarlosGG',
          authorColor: '#9146FF',
          badges: ['subscriber'],
          isSubscriber: true,
          text: '¡Buenas Mefli!! Qué calidad se ve hoy el stream desde Alemania 🔥',
        }),
      },
      {
        delay: 650,
        fn: () => this.adapters.youtube_h.emitMessage({
          author: 'LauraPlay',
          authorColor: '#FF4E45',
          badges: ['member'],
          isSubscriber: true,
          text: 'Aquí desde YouTube Horizontal en la tele 📺 ¡dale caña!',
        }),
      },
      {
        delay: 1200,
        fn: () => this.adapters.youtube_v.emitMessage({
          author: 'DaniShorts',
          authorColor: '#FB923C',
          badges: [],
          text: 'Te acabo de encontrar en el directo vertical de YouTube Shorts, me suscribo ya!',
        }),
      },
      {
        delay: 1850,
        fn: () => this.adapters.kick.emitMessage({
          author: 'KickerPro',
          authorColor: '#53FC18',
          badges: ['moderator'],
          isMod: true,
          text: 'Presente desde Kick 💚 el chat unificado va como un tiro!',
        }),
      },
      {
        delay: 2500,
        fn: () => {
          this.adapters.youtube_v.emitMessage({
            author: 'AlexDE',
            authorColor: '#FFFFFF',
            badges: ['superchat'],
            text: '¡Un café para el directo desde Berlín! Grande Mefli11',
            highlightType: 'superchat',
            highlightAmount: '5,00 €',
            highlightColor: '#D97706',
          });
          this.adapters.youtube_v.emitActivity({
            type: 'superchat',
            author: 'AlexDE',
            amount: '5,00 €',
            message: '¡Un café para el directo desde Berlín! Grande Mefli11',
          });
        },
      },
      {
        delay: 3200,
        fn: () => {
          this.adapters.twitch.emitMessage({
            author: 'Marta_Streams',
            authorColor: '#EC4899',
            badges: ['subscriber'],
            isSubscriber: true,
            text: '¡6 meses ya por aquí! A tope hoy',
            highlightType: 'sub',
            highlightAmount: '6 meses',
          });
          this.adapters.twitch.emitActivity({
            type: 'sub',
            author: 'Marta_Streams',
            amount: '6 meses',
            message: '¡6 meses ya por aquí! A tope hoy',
          });
        },
      },
    ];

    for (const item of demoEvents) {
      setTimeout(item.fn, item.delay);
    }
  }
}
