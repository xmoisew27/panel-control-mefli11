/**
 * EmoteService — carga emotes globales y del canal desde 7TV, BTTV y FFZ
 * sin necesidad de tokens ni API keys.
 */
export class EmoteService {
  constructor() {
    this.emotes = new Map(); // code -> url
    this.loadedChannel = '';
  }

  async loadForChannel(twitchChannel = '') {
    const clean = String(twitchChannel || '').trim().toLowerCase();
    const tasks = [
      this._load7tvGlobal(),
      this._loadBttvGlobal(),
      this._loadFfzGlobal(),
    ];

    if (clean && clean !== this.loadedChannel) {
      this.loadedChannel = clean;
      tasks.push(this._loadChannelEmotes(clean));
    }

    await Promise.allSettled(tasks);
  }

  async _resolveTwitchUserId(login) {
    try {
      const res = await fetch('https://gql.twitch.tv/gql', {
        method: 'POST',
        headers: {
          'Client-ID': 'kimne78kx3ncx6brgo4mv6wki5h1ko',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          query: `query { user(login: "${login.replace(/"/g, '')}") { id } }`,
        }),
        signal: AbortSignal.timeout(7000),
      });
      if (!res.ok) return null;
      const json = await res.json();
      return json?.data?.user?.id || null;
    } catch {
      return null;
    }
  }

  async _loadChannelEmotes(login) {
    const twitchId = await this._resolveTwitchUserId(login);
    if (!twitchId) return;
    await Promise.allSettled([
      this._load7tvChannel(twitchId),
      this._loadBttvChannel(twitchId),
      this._loadFfzChannel(twitchId),
    ]);
  }

  async _load7tvGlobal() {
    const res = await fetch('https://7tv.io/v3/emote-sets/global', { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return;
    const data = await res.json();
    for (const e of data?.emotes || []) {
      const url = this._pick7tvUrl(e);
      if (e.name && url) this.emotes.set(e.name, url);
    }
  }

  async _load7tvChannel(twitchId) {
    const res = await fetch(`https://7tv.io/v3/users/twitch/${twitchId}`, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return;
    const data = await res.json();
    for (const e of data?.emote_set?.emotes || []) {
      const url = this._pick7tvUrl(e);
      if (e.name && url) this.emotes.set(e.name, url);
    }
  }

  _pick7tvUrl(emote) {
    const host = emote?.data?.host;
    if (!host?.url) return null;
    const base = host.url.startsWith('//') ? `https:${host.url}` : host.url;
    const files = host.files || [];
    const preferred =
      files.find((f) => f.name === '2x.webp') ||
      files.find((f) => f.name === '1x.webp') ||
      files[0];
    return preferred ? `${base}/${preferred.name}` : null;
  }

  async _loadBttvGlobal() {
    const res = await fetch('https://api.betterttv.net/3/cached/emotes/global', { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return;
    const list = await res.json();
    for (const e of list || []) {
      if (e.code && e.id) {
        this.emotes.set(e.code, `https://cdn.betterttv.net/emote/${e.id}/2x`);
      }
    }
  }

  async _loadBttvChannel(twitchId) {
    const res = await fetch(`https://api.betterttv.net/3/cached/users/twitch/${twitchId}`, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return;
    const data = await res.json();
    for (const e of [...(data?.channelEmotes || []), ...(data?.sharedEmotes || [])]) {
      if (e.code && e.id) {
        this.emotes.set(e.code, `https://cdn.betterttv.net/emote/${e.id}/2x`);
      }
    }
  }

  async _loadFfzGlobal() {
    const res = await fetch('https://api.frankerfacez.com/v1/set/global', { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return;
    const data = await res.json();
    for (const setId of data?.default_sets || []) {
      const set = data?.sets?.[setId];
      for (const e of set?.emoticons || []) {
        const url = e.urls?.['2'] || e.urls?.['1'];
        if (e.name && url) {
          this.emotes.set(e.name, url.startsWith('//') ? `https:${url}` : url);
        }
      }
    }
  }

  async _loadFfzChannel(twitchId) {
    const res = await fetch(`https://api.frankerfacez.com/v1/room/id/${twitchId}`, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return;
    const data = await res.json();
    for (const set of Object.values(data?.sets || {})) {
      for (const e of set?.emoticons || []) {
        const url = e.urls?.['2'] || e.urls?.['1'];
        if (e.name && url) {
          this.emotes.set(e.name, url.startsWith('//') ? `https:${url}` : url);
        }
      }
    }
  }

  /**
   * Reemplaza códigos de emotes 7TV/BTTV/FFZ dentro de los fragmentos de texto del mensaje.
   */
  enrichParts(parts = []) {
    if (this.emotes.size === 0 || !Array.isArray(parts)) return parts;
    const out = [];
    for (const part of parts) {
      if (part.type !== 'text' || !part.value) {
        out.push(part);
        continue;
      }
      const tokens = part.value.split(/(\s+)/);
      let buffer = '';
      for (const tok of tokens) {
        const emoteUrl = tok && !/^\s+$/.test(tok) ? this.emotes.get(tok) : null;
        if (emoteUrl) {
          if (buffer) {
            out.push({ type: 'text', value: buffer });
            buffer = '';
          }
          out.push({ type: 'emote', name: tok, url: emoteUrl });
        } else {
          buffer += tok;
        }
      }
      if (buffer) out.push({ type: 'text', value: buffer });
    }
    return out;
  }
}
