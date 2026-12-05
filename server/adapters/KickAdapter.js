import WebSocket from 'ws';
import { BaseAdapter } from './BaseAdapter.js';

const KICK_PUSHER_URLS = [
  'wss://ws-us2.pusher.com/app/32cbd69e4b950bf97679?protocol=7&client=js&version=8.4.0-rc2&flash=false',
  'wss://ws-us2.pusher.com/app/eb1d5f283081a78b932c?protocol=7&client=js&version=8.4.0-rc2&flash=false',
];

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

export class KickAdapter extends BaseAdapter {
  constructor() {
    super({
      id: 'kick',
      platform: 'kick',
      label: 'Kick',
    });
    this.ws = null;
    this.pingTimer = null;
    this.reconnectTimer = null;
    this.viewerTimer = null;
    this.manualClose = false;
    this.slug = '';
    this.chatroomId = null;
    this.channelId = null;
    this.pusherIndex = 0;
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
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Accept: 'application/json',
        Referer: `https://kick.com/${slug}`,
      },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const data = await res.json();
    return {
      channelId: data?.id || null,
      chatroomId: data?.chatroom?.id || null,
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

    if (!slug && !manualChatroomId) {
      this.setStatus('disconnected', null, { viewers: null, meta: {} });
      return;
    }

    this.config = { ...config, channel: slug, chatroomId: manualChatroomId, channelId: manualChannelId };
    this.slug = slug;
    this.manualClose = false;
    this.chatroomId = manualChatroomId || null;
    this.channelId = manualChannelId || null;
    this.pusherIndex = 0;

    this.setStatus('connecting', null, { meta: { channel: slug, chatroomId: manualChatroomId } });

    // Try resolving via Kick API (to get viewer count / live status, or chatroomId if not provided)
    if (slug) {
      try {
        const info = await this.resolveChannel(slug);
        if (info.chatroomId && !this.chatroomId) {
          this.chatroomId = String(info.chatroomId);
        }
        if (info.channelId && !this.channelId) {
          this.channelId = String(info.channelId);
        }
        this.setStatus('connecting', null, {
          viewers: info.viewers,
          meta: { channel: slug, chatroomId: this.chatroomId, live: info.live, title: info.title },
        });
      } catch {
        if (!this.chatroomId) {
          this.setStatus('offline', null, {
            viewers: null,
            meta: { channel: slug, live: false, note: 'No está en live' },
          });
          this._scheduleResolveRetry();
          return;
        }
      }
    }

    if (!this.chatroomId) {
      this.setStatus('error', 'No se encontró el Chatroom ID de Kick.');
      return;
    }

    this._openSocket();
    if (slug) this._startViewerPolling();
  }

  _openSocket() {
    if (this.manualClose || !this.chatroomId) return;

    const url = KICK_PUSHER_URLS[this.pusherIndex % KICK_PUSHER_URLS.length];
    try {
      this.ws = new WebSocket(url);
    } catch (err) {
      this.setStatus('error', `Error abriendo WebSocket de Kick: ${err.message}`);
      this._scheduleReconnect();
      return;
    }

    this.ws.on('open', () => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
      this.ws.send(JSON.stringify({
        event: 'pusher:subscribe',
        data: { auth: '', channel: `chatrooms.${this.chatroomId}.v2` },
      }));
      if (this.channelId) {
        this.ws.send(JSON.stringify({
          event: 'pusher:subscribe',
          data: { auth: '', channel: `channel.${this.channelId}` },
        }));
      }

      this.pingTimer = setInterval(() => {
        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
          this.ws.send(JSON.stringify({ event: 'pusher:ping', data: {} }));
        }
      }, 60_000);
    });

    this.ws.on('message', (raw) => {
      let frame;
      try {
        frame = JSON.parse(raw.toString('utf8'));
      } catch {
        return;
      }

      if (frame.event === 'pusher_internal:subscription_succeeded') {
        this.setStatus('connected', null, {
          meta: { channel: this.slug, chatroomId: this.chatroomId, chatReady: true },
        });
        return;
      }

      if (frame.event === 'pusher:error') {
        // Rotate to fallback Pusher app key on error (e.g. 4001)
        this.pusherIndex = (this.pusherIndex + 1) % KICK_PUSHER_URLS.length;
        return;
      }

      if (frame.event === 'pusher:ping') {
        this.ws?.send(JSON.stringify({ event: 'pusher:pong', data: {} }));
        return;
      }

      let payload = frame.data;
      if (typeof payload === 'string') {
        try {
          payload = JSON.parse(payload);
        } catch {
          return;
        }
      }
      if (!payload) return;

      if (frame.event === 'App\\Events\\ChatMessageEvent') {
        const sender = payload.sender || {};
        const username = sender.username || 'Usuario Kick';
        const color = sender.identity?.color || pickColor(username);
        const rawBadges = sender.identity?.badges || [];
        const badges = rawBadges.map((b) => String(b.type || '').toLowerCase()).filter(Boolean);
        const content = String(payload.content || '');

        if (!this.meta?.live) {
          this.setStatus('connected', null, { meta: { live: true } });
        }

        this.emitMessage({
          id: payload.id || undefined,
          author: username,
          authorColor: color,
          badges,
          text: content.replace(/\[emote:\d+:([^\]]+)\]/g, '$1'),
          parts: parseKickEmotes(content),
          timestamp: payload.created_at ? Date.parse(payload.created_at) || Date.now() : Date.now(),
          isBroadcaster: badges.includes('broadcaster'),
          isMod: badges.includes('moderator'),
          isVip: badges.includes('vip') || badges.includes('og'),
          isSubscriber: badges.includes('subscriber') || badges.includes('founder'),
        });
        return;
      }

      if (frame.event === 'App\\Events\\SubscriptionEvent') {
        const author = payload.username || 'Alguien';
        const months = payload.months || 1;
        if (!this.meta?.live) {
          this.setStatus('connected', null, { meta: { live: true } });
        }

        this.emitMessage({
          author,
          authorColor: '#53FC18',
          badges: ['subscriber'],
          text: `Se ha suscrito en Kick (${months} ${months === 1 ? 'mes' : 'meses'})`,
          isSubscriber: true,
          highlightType: 'sub',
          highlightAmount: `Sub Kick (${months}m)`,
        });
        this.emitActivity({
          type: 'sub',
          author,
          amount: `${months}m`,
          message: `Suscripción en Kick`,
        });
        return;
      }

      if (frame.event === 'App\\Events\\GiftedSubscriptionsEvent') {
        const gifter = payload.gifter_username || 'Anónimo';
        const count = Array.isArray(payload.gifted_usernames) ? payload.gifted_usernames.length : 1;
        if (!this.meta?.live) {
          this.setStatus('connected', null, { meta: { live: true } });
        }

        this.emitMessage({
          author: gifter,
          authorColor: '#53FC18',
          badges: ['subscriber'],
          text: `Regaló ${count} suscripciones en Kick`,
          highlightType: 'gift',
          highlightAmount: `${count} subs regaladas`,
        });
        this.emitActivity({
          type: 'gift',
          author: gifter,
          amount: `${count} subs`,
          message: `Regaló ${count} suscripciones en Kick`,
        });
        return;
      }

      if (frame.event === 'App\\Events\\StreamHostEvent') {
        const host = payload.host_username || 'Alguien';
        const viewers = payload.number_viewers || 0;
        this.emitActivity({
          type: 'raid',
          author: host,
          amount: `${viewers} viewers`,
          message: `Host en Kick con ${viewers} espectadores`,
        });
      }
    });

    this.ws.on('close', (code) => {
      this._clearPing();
      if (!this.manualClose) {
        if (code === 4001 || code === 4004) {
          this.pusherIndex = (this.pusherIndex + 1) % KICK_PUSHER_URLS.length;
        }
        this.setStatus('offline', null, { meta: { channel: this.slug, live: false, note: 'No está en live' } });
        this._scheduleReconnect();
      }
    });

    this.ws.on('error', () => {
      // Handled quietly on close/reconnect so offline channels don't spam errors
    });
  }

  _startViewerPolling() {
    this._clearViewerPolling();
    this.viewerTimer = setInterval(async () => {
      if (this.manualClose || !this.slug) return;
      try {
        const info = await this.resolveChannel(this.slug);
        this.setStatus(this.status, this.error, {
          viewers: info.viewers,
          meta: { channel: this.slug, chatroomId: this.chatroomId, live: info.live, title: info.title },
        });
      } catch {
        // Optional viewer polling; ignore if Cloudflare blocks datacenter IP
      }
    }, 60_000);
  }

  _scheduleResolveRetry() {
    if (this.reconnectTimer || this.manualClose) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.manualClose && this.slug) {
        this.connect(this.config).catch(() => {});
      }
    }, 60_000);
  }

  _scheduleReconnect() {
    if (this.reconnectTimer || this.manualClose) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this._openSocket();
    }, 15_000);
  }

  _clearPing() {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  _clearViewerPolling() {
    if (this.viewerTimer) {
      clearInterval(this.viewerTimer);
      this.viewerTimer = null;
    }
  }

  async disconnect() {
    this.manualClose = true;
    this._clearPing();
    this._clearViewerPolling();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.removeAllListeners();
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
    this.setStatus('disconnected', null, { viewers: null, meta: {} });
  }
}
