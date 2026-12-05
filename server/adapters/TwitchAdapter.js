import WebSocket from 'ws';
import { BaseAdapter } from './BaseAdapter.js';

const TWITCH_IRC_WS = 'wss://irc-ws.chat.twitch.tv:443';
const DEFAULT_COLORS = [
  '#9146FF', '#FF4F8B', '#00D4AA', '#FFB800',
  '#38BDF8', '#FB7185', '#A78BFA', '#34D399',
];

function pickColor(name) {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = ((hash << 5) - hash) + name.charCodeAt(i);
    hash |= 0;
  }
  return DEFAULT_COLORS[Math.abs(hash) % DEFAULT_COLORS.length];
}

function unescapeTagValue(val) {
  return val
    .replace(/\\s/g, ' ')
    .replace(/\\:/g, ';')
    .replace(/\\r/g, '\r')
    .replace(/\\n/g, '\n')
    .replace(/\\\\/g, '\\');
}

function parseTags(rawTags) {
  const tags = {};
  if (!rawTags) return tags;
  for (const part of rawTags.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    tags[part.slice(0, eq)] = unescapeTagValue(part.slice(eq + 1));
  }
  return tags;
}

function parseTwitchEmotes(text, emotesTag) {
  if (!emotesTag) return [{ type: 'text', value: text }];
  const ranges = [];
  for (const entry of emotesTag.split('/')) {
    const [emoteId, positions] = entry.split(':');
    if (!emoteId || !positions) continue;
    for (const pos of positions.split(',')) {
      const [startStr, endStr] = pos.split('-');
      const start = Number(startStr);
      const end = Number(endStr);
      if (Number.isFinite(start) && Number.isFinite(end)) {
        ranges.push({ emoteId, start, end });
      }
    }
  }
  if (ranges.length === 0) return [{ type: 'text', value: text }];
  ranges.sort((a, b) => a.start - b.start);

  const chars = Array.from(text);
  const parts = [];
  let cursor = 0;
  for (const r of ranges) {
    if (r.start > cursor) {
      parts.push({ type: 'text', value: chars.slice(cursor, r.start).join('') });
    }
    const name = chars.slice(r.start, r.end + 1).join('');
    parts.push({
      type: 'emote',
      name,
      url: `https://static-cdn.jtvnw.net/emoticons/v2/${r.emoteId}/default/dark/1.0`,
    });
    cursor = r.end + 1;
  }
  if (cursor < chars.length) {
    parts.push({ type: 'text', value: chars.slice(cursor).join('') });
  }
  return parts;
}

export class TwitchAdapter extends BaseAdapter {
  constructor() {
    super({
      id: 'twitch',
      platform: 'twitch',
      label: 'Twitch',
    });
    this.ws = null;
    this.reconnectTimer = null;
    this.viewerTimer = null;
    this.pingTimer = null;
    this.manualClose = false;
    this.channel = '';
  }

  cleanChannel(input) {
    if (!input) return '';
    let s = String(input).trim().toLowerCase();
    s = s.replace(/^https?:\/\/(www\.)?twitch\.tv\//, '');
    s = s.replace(/^#/, '').split('/')[0].split('?')[0];
    return s.trim();
  }

  async connect(config = {}) {
    await this.disconnect();
    const channel = this.cleanChannel(config.channel);
    if (!channel) {
      this.setStatus('disconnected', null, { viewers: null, meta: {} });
      return;
    }

    this.config = { ...config, channel };
    this.channel = channel;
    this.manualClose = false;
    this.canSend = Boolean(config.oauthToken && config.botUsername);
    this.setStatus('connecting', null, { meta: { channel } });
    this._openSocket();
    this._startViewerPolling();
  }

  _openSocket() {
    if (this.manualClose) return;
    try {
      this.ws = new WebSocket(TWITCH_IRC_WS);
    } catch (err) {
      this.setStatus('error', `No se pudo abrir WebSocket: ${err.message}`);
      this._scheduleReconnect();
      return;
    }

    this.ws.on('open', () => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
      this.ws.send('CAP REQ :twitch.tv/tags twitch.tv/commands');

      const hasAuth = Boolean(this.config.oauthToken && this.config.botUsername);
      if (hasAuth) {
        const token = this.config.oauthToken.startsWith('oauth:')
          ? this.config.oauthToken
          : `oauth:${this.config.oauthToken}`;
        this.ws.send(`PASS ${token}`);
        this.ws.send(`NICK ${this.config.botUsername.trim().toLowerCase()}`);
      } else {
        const anon = `justinfan${Math.floor(10000 + Math.random() * 89999)}`;
        this.ws.send(`NICK ${anon}`);
      }
      this.ws.send(`JOIN #${this.channel}`);

      this.pingTimer = setInterval(() => {
        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
          this.ws.send('PING :mefli11');
        }
      }, 240_000);
    });

    this.ws.on('message', (data) => {
      const raw = data.toString('utf8');
      for (const line of raw.split('\r\n')) {
        if (!line) continue;
        this._handleLine(line);
      }
    });

    this.ws.on('close', () => {
      this._clearPing();
      if (!this.manualClose) {
        this.setStatus('connecting', 'Reconectando con Twitch...');
        this._scheduleReconnect();
      }
    });

    this.ws.on('error', (err) => {
      if (!this.manualClose) {
        this.setStatus('error', `Error Twitch IRC: ${err.message}`);
      }
    });
  }

  _handleLine(line) {
    if (line.startsWith('PING')) {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(line.replace('PING', 'PONG'));
      }
      return;
    }

    let rest = line;
    let tags = {};
    if (rest.startsWith('@')) {
      const spaceIdx = rest.indexOf(' ');
      tags = parseTags(rest.slice(1, spaceIdx));
      rest = rest.slice(spaceIdx + 1);
    }

    // Connected confirmation (JOIN or 001/366)
    if (rest.includes(`JOIN #${this.channel}`) || rest.includes(` 366 `)) {
      if (this.status !== 'connected') {
        this.setStatus('connected', null, { meta: { channel: this.channel } });
      }
      return;
    }

    if (rest.includes('NOTICE * :Login authentication failed')) {
      this.canSend = false;
      this.setStatus('error', 'Token OAuth de Twitch inválido. Reconectando en modo solo lectura...');
      this.config.oauthToken = '';
      this.config.botUsername = '';
      this.ws?.close();
      return;
    }

    // PRIVMSG (chat messages)
    const privMatch = rest.match(/^:([^!]+)![^ ]+ PRIVMSG #[^ ]+ :(.*)$/);
    if (privMatch) {
      const login = privMatch[1];
      let text = privMatch[2];
      // Handle /me ACTION
      if (text.startsWith('\u0001ACTION ') && text.endsWith('\u0001')) {
        text = text.slice(8, -1);
      }
      const displayName = tags['display-name'] || login;
      const color = tags.color || pickColor(displayName);
      const rawBadges = tags.badges ? tags.badges.split(',').filter(Boolean) : [];
      const badges = rawBadges.map((b) => b.split('/')[0]);
      const bits = tags.bits ? Number(tags.bits) : 0;

      const msgPayload = {
        id: tags.id || undefined,
        author: displayName,
        authorColor: color,
        badges,
        text,
        parts: parseTwitchEmotes(text, tags.emotes),
        timestamp: tags['tmi-sent-ts'] ? Number(tags['tmi-sent-ts']) : Date.now(),
        isBroadcaster: badges.includes('broadcaster'),
        isMod: badges.includes('moderator') || tags.mod === '1',
        isVip: badges.includes('vip'),
        isSubscriber: badges.includes('subscriber') || tags.subscriber === '1',
        highlightType: bits > 0 ? 'bits' : null,
        highlightAmount: bits > 0 ? `${bits} Bits` : null,
      };
      this.emitMessage(msgPayload);

      if (bits > 0) {
        this.emitActivity({
          type: 'bits',
          author: displayName,
          amount: `${bits} Bits`,
          message: text,
        });
      }
      return;
    }

    // USERNOTICE (subs, resubs, gifts, raids)
    const noticeMatch = rest.match(/^:tmi\.twitch\.tv USERNOTICE #[^ ]+(?: :(.*))?$/);
    if (noticeMatch) {
      const msgId = tags['msg-id'] || '';
      const displayName = tags['display-name'] || tags.login || 'Alguien';
      const userMsg = noticeMatch[1] || '';
      const sysMsg = tags['system-msg'] || '';

      if (['sub', 'resub', 'subgift', 'submysterygift', 'raid'].includes(msgId)) {
        const typeMap = {
          sub: 'sub',
          resub: 'sub',
          subgift: 'gift',
          submysterygift: 'gift',
          raid: 'raid',
        };
        const type = typeMap[msgId] || 'sub';
        let amount = null;
        if (msgId === 'raid') {
          amount = `${tags['msg-param-viewerCount'] || '?'} viewers`;
        } else if (msgId === 'submysterygift') {
          amount = `${tags['msg-param-mass-gift-count'] || 1} subs regaladas`;
        } else if (msgId === 'resub') {
          amount = `${tags['msg-param-cumulative-months'] || 1} meses`;
        } else if (msgId === 'sub') {
          amount = 'Nueva Sub';
        } else if (msgId === 'subgift') {
          amount = `Regalo a ${tags['msg-param-recipient-display-name'] || 'alguien'}`;
        }

        this.emitMessage({
          id: tags.id,
          author: displayName,
          authorColor: tags.color || '#9146FF',
          badges: ['subscriber'],
          text: userMsg || sysMsg,
          highlightType: type,
          highlightAmount: amount,
          isSubscriber: true,
        });

        this.emitActivity({
          type,
          author: displayName,
          amount,
          message: userMsg || sysMsg,
        });
      }
    }
  }

  _startViewerPolling() {
    this._clearViewerPolling();
    const poll = async () => {
      if (!this.channel || this.manualClose) return;
      try {
        const res = await fetch('https://gql.twitch.tv/gql', {
          method: 'POST',
          headers: {
            'Client-ID': 'kimne78kx3ncx6brgo4mv6wki5h1ko',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            query: `query { user(login: "${this.channel.replace(/"/g, '')}") { stream { viewersCount title game { name } } } }`,
          }),
          signal: AbortSignal.timeout(8000),
        });
        if (res.ok) {
          const json = await res.json();
          const stream = json?.data?.user?.stream;
          if (stream) {
            this.setStatus(this.status, this.error, {
              viewers: stream.viewersCount ?? 0,
              meta: {
                channel: this.channel,
                live: true,
                title: stream.title || '',
                category: stream.game?.name || '',
              },
            });
          } else {
            this.setStatus(this.status, this.error, {
              viewers: 0,
              meta: { channel: this.channel, live: false },
            });
          }
        }
      } catch {
        // Viewer count is optional; ignore transient GQL errors
      }
    };
    poll();
    this.viewerTimer = setInterval(poll, 45_000);
  }

  _scheduleReconnect() {
    if (this.reconnectTimer || this.manualClose) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this._openSocket();
    }, 4000);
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

  async sendMessage(text) {
    if (!this.canSend || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error('Configura tu usuario y OAuth Token de Twitch en Ajustes para responder en Twitch.');
    }
    const clean = String(text).replace(/[\r\n]+/g, ' ').trim();
    if (!clean) return;
    this.ws.send(`PRIVMSG #${this.channel} :${clean}`);
    this.emitMessage({
      author: this.config.botUsername || this.channel,
      authorColor: '#9146FF',
      badges: ['broadcaster'],
      text: clean,
      isBroadcaster: true,
    });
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
    this.canSend = false;
    this.setStatus('disconnected', null, { viewers: null, meta: {} });
  }
}
