import { BaseAdapter } from './BaseAdapter.js';

const KICK_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'application/json',
  Origin: 'https://kick.com',
  Referer: 'https://kick.com/',
};

const KICK_COLORS = [
  '#53FC18', '#00E701', '#38BDF8', '#F472B6',
  '#FBBF24', '#A78BFA', '#34D399', '#FB923C',
];

function pickColor(name) {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = ((hash << 5) - hash) + name.charCodeAt(i);
    hash |= 0;
  }
  return KICK_COLORS[Math.abs(hash) % KICK_COLORS.length];
}

function parseKickEmotes(content = '') {
  // Kick emotes format: [emote:12345:emoteName]
  const regex = /\[emote:(\d+):([^\]]+)\]/g;
  const parts = [];
  let lastIndex = 0;
  let match;
  while ((match = regex.exec(content)) !== null) {
    if (match.index > lastIndex) {
      parts.push({ type: 'text', value: content.slice(lastIndex, match.index) });
    }
    parts.push({
      type: 'emote',
      name: match[2],
      url: `https://files.kick.com/emotes/${match[1]}/fullsize`,
    });
    lastIndex = regex.lastIndex;
  }
  if (lastIndex < content.length) {
    parts.push({ type: 'text', value: content.slice(lastIndex) });
  }
  return parts.length > 0 ? parts : [{ type: 'text', value: content }];
}

/**
 * KickAdapter — usa los endpoints actuales de Kick (`web.kick.com/api/v1/chat/{channelId}/history`
 * con respaldo `kick.com/api/v2/channels/{channelId}/messages`), ya que Kick retiró
 * los antiguos WebSockets públicos de Pusher.
 */
export class KickAdapter extends BaseAdapter {
  constructor() {
    super({
      id: 'kick',
      platform: 'kick',
      label: 'Kick',
    });
    this.pollTimer = null;
    this.viewerTimer = null;
    this.stopped = true;
    this.slug = '';
    this.chatroomId = null;
    this.channelId = null;
    this.seenIds = new Set();
    this.initialized = false;
  }

  cleanSlug(input) {
    if (!input) return '';
    return String(input)
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\/(www\.)?kick\.com\//, '')
      .split('/')[0]
      .split('?')[0]
      .trim();
  }

  async resolveChannel(slug) {
    const res = await fetch(`https://kick.com/api/v2/channels/${encodeURIComponent(slug)}`, {
      headers: KICK_HEADERS,
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    return {
      channelId: data?.id ? String(data.id) : null,
      chatroomId: data?.chatroom?.id ? String(data.chatroom.id) : null,
      viewers: data?.livestream?.viewer_count ?? (data?.livestream ? 0 : null),
      live: Boolean(data?.livestream),
      title: data?.livestream?.session_title || '',
    };
  }

  async connect(config = {}) {
    await this.disconnect();
    const slug = this.cleanSlug(config.channel);
    const manualChatroomId = config.chatroomId ? String(config.chatroomId).trim() : '';
    const manualChannelId = config.channelId ? String(config.channelId).trim() : '';

    if (!slug && !manualChannelId && !manualChatroomId) {
      this.setStatus('disconnected', null, { viewers: null, meta: {} });
      return;
    }

    this.config = { ...config, channel: slug, chatroomId: manualChatroomId, channelId: manualChannelId };
    this.slug = slug;
    this.channelId = manualChannelId || null;
    this.chatroomId = manualChatroomId || null;
    this.stopped = false;
    this.seenIds.clear();
    this.initialized = false;

    this.setStatus('connecting', null, {
      meta: { channel: slug, channelId: this.channelId, chatroomId: this.chatroomId },
    });

    // Try resolving via Kick API (gets channelId, live status, viewers)
    if (slug) {
      try {
        const info = await this.resolveChannel(slug);
        if (info.channelId) this.channelId = info.channelId;
        if (info.chatroomId) this.chatroomId = info.chatroomId;
        this.setStatus(info.live ? 'connected' : 'offline', null, {
          viewers: info.viewers,
          meta: {
            channel: slug,
            channelId: this.channelId,
            chatroomId: this.chatroomId,
            live: info.live,
            title: info.title,
          },
        });
      } catch {
        // Cloudflare may block /api/v2/channels from datacenter IPs; proceed directly if we have channelId
        if (!this.channelId) {
          this.setStatus('offline', null, {
            viewers: null,
            meta: { channel: slug, live: false, note: 'No está en live' },
          });
          this._scheduleRetryConnect();
          return;
        }
        this.setStatus('offline', null, {
          meta: { channel: slug, channelId: this.channelId, chatroomId: this.chatroomId, live: false },
        });
      }
    }

    if (!this.channelId) {
      this.setStatus('offline', null, { meta: { channel: slug, live: false, note: 'No está en live' } });
      return;
    }

    // Start polling Kick's chat history API (every 2.5s)
    this._schedulePoll(200);
    if (slug) this._startViewerPolling();
  }

  _schedulePoll(delayMs) {
    if (this.stopped) return;
    if (this.pollTimer) clearTimeout(this.pollTimer);
    this.pollTimer = setTimeout(() => this._pollChat(), delayMs);
  }

  async _fetchMessages() {
    const endpoints = [
      `https://web.kick.com/api/v1/chat/${encodeURIComponent(this.channelId)}/history`,
      `https://kick.com/api/v2/channels/${encodeURIComponent(this.channelId)}/messages`,
    ];

    for (const url of endpoints) {
      try {
        const res = await fetch(url, {
          headers: KICK_HEADERS,
          signal: AbortSignal.timeout(8000),
        });
        if (!res.ok) continue;
        const json = await res.json();
        const messages = json?.data?.messages;
        if (Array.isArray(messages)) {
          return messages;
        }
      } catch {
        // try next endpoint
      }
    }
    return null;
  }

  async _pollChat() {
    if (this.stopped || !this.channelId) return;

    const messages = await this._fetchMessages();
    if (this.stopped) return;

    if (messages) {
      // Messages arrive newest-first; sort oldest-first so chat order is natural
      const ordered = [...messages].sort((a, b) => {
        const ta = Date.parse(a.created_at || 0) || 0;
        const tb = Date.parse(b.created_at || 0) || 0;
        return ta - tb;
      });

      if (!this.initialized) {
        // Seed existing old messages so we don't replay history on server restart
        for (const m of ordered) {
          if (m.id) this._rememberId(m.id);
        }
        this.initialized = true;
      } else {
        for (const m of ordered) {
          if (!m.id || this.seenIds.has(m.id)) continue;
          this._rememberId(m.id);
          this._emitKickMessage(m);
        }
      }
    }

    this._schedulePoll(2500);
  }

  _emitKickMessage(m) {
    const sender = m.sender || {};
    const username = sender.username || 'Usuario Kick';
    const color = sender.identity?.color || pickColor(username);
    const rawBadges = sender.identity?.badges || [];
    const badges = rawBadges.map((b) => String(b.type || '').toLowerCase()).filter(Boolean);
    const content = String(m.content || '');
    if (!content) return;

    this.emitMessage({
      id: m.id,
      author: username,
      authorColor: color,
      badges,
      text: content.replace(/\[emote:\d+:([^\]]+)\]/g, '$1'),
      parts: parseKickEmotes(content),
      timestamp: m.created_at ? Date.parse(m.created_at) || Date.now() : Date.now(),
      isBroadcaster: badges.includes('broadcaster'),
      isMod: badges.includes('moderator'),
      isVip: badges.includes('vip') || badges.includes('og'),
      isSubscriber: badges.includes('subscriber') || badges.includes('founder'),
    });
  }

  _rememberId(id) {
    this.seenIds.add(id);
    if (this.seenIds.size > 1000) {
      const first = this.seenIds.values().next().value;
      this.seenIds.delete(first);
    }
  }

  _startViewerPolling() {
    if (this.viewerTimer) clearInterval(this.viewerTimer);
    this.viewerTimer = setInterval(async () => {
      if (this.stopped || !this.slug) return;
      try {
        const info = await this.resolveChannel(this.slug);
        this.setStatus(info.live ? 'connected' : 'offline', null, {
          viewers: info.viewers,
          meta: {
            channel: this.slug,
            channelId: this.channelId,
            chatroomId: this.chatroomId,
            live: info.live,
            title: info.title,
          },
        });
      } catch {
        // Ignore transient Cloudflare blocks on viewer polling; chat history keeps working
      }
    }, 60_000);
  }

  _scheduleRetryConnect() {
    if (this.pollTimer || this.stopped) return;
    this.pollTimer = setTimeout(() => {
      this.pollTimer = null;
      if (!this.stopped && this.slug) {
        this.connect(this.config).catch(() => {});
      }
    }, 60_000);
  }

  async disconnect() {
    this.stopped = true;
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.viewerTimer) {
      clearInterval(this.viewerTimer);
      this.viewerTimer = null;
    }
    this.setStatus('disconnected', null, { viewers: null, meta: {} });
  }
}
