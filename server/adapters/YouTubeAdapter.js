import { BaseAdapter } from './BaseAdapter.js';

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const YT_HEADERS = {
  'User-Agent': USER_AGENT,
  'Accept-Language': 'es-ES,es;q=0.9,en;q=0.8',
  Cookie: 'SOCS=CAESEwgDEgk0ODE3Nzk3MjQaAmVuIAEaBgiA_LyaBg; CONSENT=YES+cb.20210328-17-p0.en+FX+417',
};

const YT_COLORS = [
  '#FF4E45', '#FF8A65', '#F87171', '#FB923C',
  '#FBBF24', '#38BDF8', '#A78BFA', '#34D399',
];

function pickColor(name) {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = ((hash << 5) - hash) + name.charCodeAt(i);
    hash |= 0;
  }
  return YT_COLORS[Math.abs(hash) % YT_COLORS.length];
}

/**
 * Extrae el Video ID (11 caracteres) desde cualquier URL de YouTube:
 * - https://www.youtube.com/watch?v=VIDEO_ID
 * - https://www.youtube.com/live/VIDEO_ID
 * - https://youtube.com/shorts/VIDEO_ID
 * - https://youtu.be/VIDEO_ID
 * - https://studio.youtube.com/video/VIDEO_ID/livestreaming
 * - o directamente el VIDEO_ID de 11 caracteres
 */
export function extractYouTubeVideoId(input) {
  if (!input) return null;
  const s = String(input).trim();
  if (/^[a-zA-Z0-9_-]{11}$/.test(s)) return s;

  const patterns = [
    /[?&]v=([a-zA-Z0-9_-]{11})/,
    /\/live\/([a-zA-Z0-9_-]{11})/,
    /\/shorts\/([a-zA-Z0-9_-]{11})/,
    /youtu\.be\/([a-zA-Z0-9_-]{11})/,
    /\/embed\/([a-zA-Z0-9_-]{11})/,
    /\/video\/([a-zA-Z0-9_-]{11})/,
  ];
  for (const re of patterns) {
    const m = s.match(re);
    if (m) return m[1];
  }
  return null;
}

/**
 * Normaliza cualquier URL o handle de canal de YouTube a su ruta base:
 * - https://www.youtube.com/@Mefli11/streams -> @Mefli11
 * - https://www.youtube.com/channel/UCxxxx   -> channel/UCxxxx
 * - @Mefli11 o Mefli11                       -> @Mefli11
 */
export function normalizeYouTubeChannel(channelInput) {
  if (!channelInput) return '';
  let handle = String(channelInput).trim();
  handle = handle
    .replace(/^https?:\/\/(www\.|m\.)?youtube\.com\//i, '')
    .replace(/\/(streams|live|featured|videos|shorts|about|playlists).*$/i, '')
    .replace(/\/+$/, '');
  if (!handle) return '';
  if (!handle.startsWith('@') && !handle.startsWith('channel/') && !handle.startsWith('c/') && !handle.startsWith('user/')) {
    handle = `@${handle}`;
  }
  return handle;
}

/**
 * Comprueba si un vídeo de YouTube está REALMENTE EN DIRECTO AHORA MISMO
 * y devuelve su orientación real (vertical 9:16 vs horizontal 16:9).
 */
export async function inspectYouTubeVideo(videoId, fallbackTitle = '') {
  try {
    const res = await fetch(`https://www.youtube.com/watch?v=${videoId}`, {
      headers: YT_HEADERS,
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const html = await res.text();

    // Verify strictly that THIS videoId is currently LIVE (not an ended VOD or scheduled stream)
    const liveDetailsMatch = html.match(/"liveBroadcastDetails":\{([^}]+)\}/);
    const isLiveNowFlag = liveDetailsMatch ? /"isLiveNow":true/.test(liveDetailsMatch[1]) : false;
    const hasEndTimestamp = liveDetailsMatch ? /"endTimestamp"/.test(liveDetailsMatch[1]) : false;
    const videoDetailsMatch = html.match(new RegExp(`"videoId":"${videoId}"[\\s\\S]{0,600}"isLive":true`));
    const isActuallyLive = (isLiveNowFlag && !hasEndTimestamp) || Boolean(videoDetailsMatch && !hasEndTimestamp);

    if (!isActuallyLive) {
      return { isLive: false, orientation: 'horizontal', method: 'offline' };
    }

    // 1. Check real video stream dimensions from ytInitialPlayerResponse (streamingData / adaptiveFormats)
    const fmtMatch = html.match(/"width":(\d+),"height":(\d+)/);
    if (fmtMatch) {
      const w = Number(fmtMatch[1]);
      const h = Number(fmtMatch[2]);
      if (w > 0 && h > 0 && w !== h) {
        return {
          isLive: true,
          orientation: h > w ? 'vertical' : 'horizontal',
          method: 'stream_dimensions',
          width: w,
          height: h,
        };
      }
    }

    // 2. Check OpenGraph video dimensions
    const ogW = html.match(/property="og:video:width"\s+content="(\d+)"/i);
    const ogH = html.match(/property="og:video:height"\s+content="(\d+)"/i);
    if (ogW && ogH) {
      const w = Number(ogW[1]);
      const h = Number(ogH[1]);
      if (w > 0 && h > 0 && w !== h) {
        return {
          isLive: true,
          orientation: h > w ? 'vertical' : 'horizontal',
          method: 'og_video',
          width: w,
          height: h,
        };
      }
    }

    // 3. Check YouTube Shorts / vertical live player flags
    if (
      /"isShortsEligible":true/.test(html) ||
      /"isVertical":true/.test(html) ||
      /youtube\.com\/shorts\//.test(html)
    ) {
      return { isLive: true, orientation: 'vertical', method: 'shorts_flag' };
    }

    const isVerticalHint = /shorts|vertical|movil|móvil|9:16/i.test(fallbackTitle);
    return {
      isLive: true,
      orientation: isVerticalHint ? 'vertical' : 'horizontal',
      method: 'title_fallback',
    };
  } catch {
    return { isLive: false, orientation: 'horizontal', method: 'error' };
  }
}

/**
 * Detecta automáticamente TODOS los directos activos de un canal de YouTube
 * (solo con la URL del canal o @usuario) e identifica cuál es Horizontal (16:9)
 * y cuál es Vertical (9:16 / Shorts) usando las dimensiones reales del vídeo.
 */
export async function discoverYouTubeLives(channelInput) {
  const handle = normalizeYouTubeChannel(channelInput);
  if (!handle) return [];

  const foundMap = new Map();

  // 1. Scan /streams tab (lists ALL simultaneous active live broadcasts)
  try {
    const res = await fetch(`https://www.youtube.com/${handle}/streams`, {
      headers: YT_HEADERS,
      signal: AbortSignal.timeout(12_000),
    });
    if (res.ok) {
      const html = await res.text();
      const dataMatch = html.match(/var ytInitialData\s*=\s*(\{.+?\});\s*<\/script>/s)
        || html.match(/window\["ytInitialData"\]\s*=\s*(\{.+?\});/s);
      if (dataMatch) {
        try {
          const initialData = JSON.parse(dataMatch[1]);
          const walk = (node) => {
            if (!node || typeof node !== 'object') return;
            if (Array.isArray(node)) {
              for (const item of node) walk(item);
              return;
            }
            const vr = node.videoRenderer;
            if (vr && vr.videoId && !foundMap.has(vr.videoId)) {
              const badges = vr.badges || [];
              const overlays = vr.thumbnailOverlays || [];
              const isLiveBadge = badges.some((b) =>
                b?.metadataBadgeRenderer?.style === 'BADGE_STYLE_TYPE_LIVE_NOW'
                || /live|directo|en vivo/i.test(b?.metadataBadgeRenderer?.label || '')
              );
              const isLiveOverlay = overlays.some((o) =>
                o?.thumbnailOverlayTimeStatusRenderer?.style === 'LIVE'
              );
              if (isLiveBadge || isLiveOverlay) {
                const title = vr.title?.runs?.map((r) => r.text).join('') || vr.title?.simpleText || 'Directo YouTube';
                foundMap.set(vr.videoId, {
                  videoId: vr.videoId,
                  url: `https://www.youtube.com/watch?v=${vr.videoId}`,
                  title,
                });
              }
            }
            for (const key of Object.keys(node)) {
              walk(node[key]);
            }
          };
          walk(initialData);
        } catch {
          // ignore JSON parse issues
        }
      }
    }
  } catch {
    // continue to /live fallback
  }

  // 2. Also check /live endpoint (strictly verify canonical videoId + isLiveNow)
  try {
    const liveRes = await fetch(`https://www.youtube.com/${handle}/live`, {
      headers: YT_HEADERS,
      signal: AbortSignal.timeout(10_000),
    });
    if (liveRes.ok) {
      const liveHtml = await liveRes.text();
      const canonicalMatch = liveHtml.match(/<link rel="canonical" href="https:\/\/www\.youtube\.com\/watch\?v=([a-zA-Z0-9_-]{11})"/);
      const liveDetails = liveHtml.match(/"liveBroadcastDetails":\{([^}]+)\}/);
      const isLiveNow = liveDetails && /"isLiveNow":true/.test(liveDetails[1]) && !/"endTimestamp"/.test(liveDetails[1]);
      if (isLiveNow && canonicalMatch && !foundMap.has(canonicalMatch[1])) {
        const titleMatch = liveHtml.match(/<title>(.+?) - YouTube<\/title>/);
        foundMap.set(canonicalMatch[1], {
          videoId: canonicalMatch[1],
          url: `https://www.youtube.com/watch?v=${canonicalMatch[1]}`,
          title: titleMatch ? titleMatch[1] : 'Directo YouTube',
        });
      }
    }
  } catch {
    // ignore
  }

  // 3. Verify each candidate is ACTUALLY LIVE right now & detect exact orientation (vertical vs horizontal)
  const entries = Array.from(foundMap.values());
  const inspected = await Promise.all(
    entries.map(async (item) => {
      const info = await inspectYouTubeVideo(item.videoId, item.title);
      if (!info.isLive) return null;
      return {
        ...item,
        orientation: info.orientation,
        orientationHint: info.orientation,
        orientationMethod: info.method,
        width: info.width || null,
        height: info.height || null,
      };
    })
  );

  return inspected.filter(Boolean);
}

function parseMessageRuns(runs = []) {
  const parts = [];
  const textChunks = [];
  for (const run of runs) {
    if (run.text) {
      parts.push({ type: 'text', value: run.text });
      textChunks.push(run.text);
    } else if (run.emoji) {
      const shortcuts = run.emoji.shortcuts || [];
      const label = shortcuts[0] || run.emoji.emojiId || '';
      const thumbs = run.emoji.image?.thumbnails || [];
      const imgUrl = thumbs[thumbs.length - 1]?.url;
      if (imgUrl && run.emoji.isCustomEmoji) {
        parts.push({ type: 'emote', name: label, url: imgUrl });
      } else {
        parts.push({ type: 'text', value: run.emoji.emojiId || label });
      }
      textChunks.push(label);
    }
  }
  return {
    text: textChunks.join(''),
    parts: parts.length > 0 ? parts : [{ type: 'text', value: '' }],
  };
}

function extractBadges(authorBadges = []) {
  const badges = [];
  let isBroadcaster = false;
  let isMod = false;
  let isSubscriber = false;

  for (const b of authorBadges) {
    const r = b?.liveChatAuthorBadgeRenderer;
    if (!r) continue;
    const iconType = r.icon?.iconType || '';
    const tooltip = (r.tooltip || '').toLowerCase();
    if (iconType === 'OWNER' || tooltip.includes('owner') || tooltip.includes('propietario')) {
      badges.push('broadcaster');
      isBroadcaster = true;
    } else if (iconType === 'MODERATOR' || tooltip.includes('moderator') || tooltip.includes('moderador')) {
      badges.push('moderator');
      isMod = true;
    } else if (iconType === 'VERIFIED') {
      badges.push('verified');
    } else if (r.customThumbnail || tooltip.includes('member') || tooltip.includes('miembro')) {
      badges.push('member');
      isSubscriber = true;
    }
  }

  return { badges, isBroadcaster, isMod, isSubscriber };
}

function argbToHex(argb) {
  if (typeof argb !== 'number') return null;
  const hex = (argb >>> 0).toString(16).padStart(8, '0');
  return `#${hex.slice(2)}`;
}

export class YouTubeAdapter extends BaseAdapter {
  /**
   * @param {'horizontal' | 'vertical'} variant
   */
  constructor(variant = 'horizontal') {
    const isVert = variant === 'vertical';
    super({
      id: isVert ? 'youtube_v' : 'youtube_h',
      platform: isVert ? 'youtube_v' : 'youtube_h',
      label: isVert ? 'YT Vertical' : 'YT Horizontal',
    });
    this.variant = variant;
    this.videoId = null;
    this.apiKey = null;
    this.clientVersion = '2.20250101.00.00';
    this.continuation = null;
    this.pollTimer = null;
    this.viewerTimer = null;
    this.stopped = true;
    this.seenIds = new Set();
    this.consecutiveErrors = 0;
  }

  async connect(config = {}) {
    await this.disconnect();
    const rawUrl = (config.url || config.videoId || '').trim();
    if (!rawUrl) {
      this.setStatus('disconnected', null, { viewers: null, meta: {} });
      return;
    }

    const videoId = extractYouTubeVideoId(rawUrl);
    if (!videoId) {
      this.setStatus('error', 'URL o ID de YouTube no válido. Pega el enlace del directo.');
      return;
    }

    this.config = { ...config, url: rawUrl, videoId };
    this.videoId = videoId;
    this.stopped = false;
    this.seenIds.clear();
    this.consecutiveErrors = 0;
    this.setStatus('connecting', null, { meta: { videoId, url: `https://www.youtube.com/watch?v=${videoId}` } });

    try {
      await this._bootstrap();
      if (this.stopped) return;
      this.setStatus('connected', null, {
        meta: {
          videoId: this.videoId,
          url: `https://www.youtube.com/watch?v=${this.videoId}`,
          title: this.meta.title || '',
        },
      });
      this._schedulePoll(500);
      this._startViewerPolling();
    } catch (err) {
      if (this.stopped) return;
      this.setStatus('error', err.message || 'No se pudo conectar al chat de YouTube');
      // Retry bootstrap after 12 seconds in case the stream is just starting
      this.pollTimer = setTimeout(() => {
        if (!this.stopped) this.connect(this.config);
      }, 12_000);
    }
  }

  async _bootstrap() {
    // 1. Fetch popout live chat page directly (works identically for horizontal AND vertical/Shorts lives!)
    const popoutUrl = `https://www.youtube.com/live_chat?is_popout=1&v=${this.videoId}`;
    const res = await fetch(popoutUrl, {
      headers: YT_HEADERS,
      signal: AbortSignal.timeout(12_000),
    });

    if (!res.ok) {
      throw new Error(`YouTube devolvió HTTP ${res.status}`);
    }
    const html = await res.text();

    const apiKeyMatch = html.match(/"INNERTUBE_API_KEY":"([^"]+)"/);
    const clientVerMatch = html.match(/"INNERTUBE_CLIENT_VERSION":"([^"]+)"/);
    if (!apiKeyMatch) {
      throw new Error('No se encontró el chat activo en este vídeo de YouTube.');
    }
    this.apiKey = apiKeyMatch[1];
    if (clientVerMatch) this.clientVersion = clientVerMatch[1];

    // Extract initial continuation token (prefer live chat, not top chat, if available)
    const contMatches = [...html.matchAll(/"continuation":"([^"]{20,})"/g)].map((m) => m[1]);
    if (contMatches.length === 0) {
      throw new Error('Este vídeo no tiene chat en directo activo o ya terminó.');
    }
    // Usually index 1 is "Live Chat" (all messages) and index 0 is "Top Chat"; pick 1 if present
    this.continuation = contMatches[1] || contMatches[0];
  }

  _schedulePoll(delayMs) {
    if (this.stopped) return;
    if (this.pollTimer) clearTimeout(this.pollTimer);
    this.pollTimer = setTimeout(() => this._pollOnce(), Math.max(1200, Math.min(delayMs, 10_000)));
  }

  async _pollOnce() {
    if (this.stopped || !this.apiKey || !this.continuation) return;

    try {
      const endpoint = `https://www.youtube.com/youtubei/v1/live_chat/get_live_chat?key=${encodeURIComponent(this.apiKey)}`;
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          ...YT_HEADERS,
          'Content-Type': 'application/json',
          Origin: 'https://www.youtube.com',
          Referer: `https://www.youtube.com/live_chat?is_popout=1&v=${this.videoId}`,
        },
        body: JSON.stringify({
          context: {
            client: {
              clientName: 'WEB',
              clientVersion: this.clientVersion,
              hl: 'es',
              gl: 'DE',
            },
          },
          continuation: this.continuation,
        }),
        signal: AbortSignal.timeout(12_000),
      });

      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }

      const data = await res.json();
      const chatCont = data?.continuationContents?.liveChatContinuation;
      if (!chatCont) {
        // Stream might have ended or continuation expired -> re-bootstrap
        this.consecutiveErrors++;
        if (this.consecutiveErrors >= 3) {
          await this._bootstrap();
          this.consecutiveErrors = 0;
        }
        this._schedulePoll(5000);
        return;
      }

      this.consecutiveErrors = 0;
      if (this.status !== 'connected') {
        this.setStatus('connected', null);
      }

      const actions = chatCont.actions || [];
      for (const action of actions) {
        this._processAction(action);
      }

      // Extract next continuation & timeout
      let nextCont = null;
      let timeoutMs = 3000;
      const continuations = chatCont.continuations || [];
      for (const c of continuations) {
        const inv = c.invalidationContinuationData || c.timedContinuationData || c.reloadContinuationData;
        if (inv?.continuation) {
          nextCont = inv.continuation;
          if (inv.timeoutMs) timeoutMs = Number(inv.timeoutMs);
          break;
        }
      }

      if (nextCont) {
        this.continuation = nextCont;
        this._schedulePoll(timeoutMs);
      } else {
        // Re-bootstrap if no continuation returned
        await this._bootstrap();
        this._schedulePoll(4000);
      }
    } catch (err) {
      if (this.stopped) return;
      this.consecutiveErrors++;
      if (this.consecutiveErrors >= 4) {
        try {
          await this._bootstrap();
          this.consecutiveErrors = 0;
        } catch {
          // Stream has ended -> stop polling this dead videoId cleanly
          await this.disconnect();
          this.setStatus('offline', null, { viewers: null, meta: { live: false, note: 'No está en live' } });
          return;
        }
      }
      this._schedulePoll(5000);
    }
  }

  _processAction(action) {
    const item = action?.addChatItemAction?.item;
    if (!item) return;

    // 1. Regular chat message
    if (item.liveChatTextMessageRenderer) {
      const r = item.liveChatTextMessageRenderer;
      if (!r.id || this.seenIds.has(r.id)) return;
      this._rememberId(r.id);

      const author = r.authorName?.simpleText || 'Usuario YouTube';
      const avatar = r.authorPhoto?.thumbnails?.slice(-1)[0]?.url || null;
      const { text, parts } = parseMessageRuns(r.message?.runs || []);
      const { badges, isBroadcaster, isMod, isSubscriber } = extractBadges(r.authorBadges);

      this.emitMessage({
        id: r.id,
        author,
        authorColor: isBroadcaster ? '#FFD600' : isMod ? '#38BDF8' : pickColor(author),
        avatar,
        badges,
        text,
        parts,
        timestamp: r.timestampUsec ? Math.floor(Number(r.timestampUsec) / 1000) : Date.now(),
        isBroadcaster,
        isMod,
        isSubscriber,
      });
      return;
    }

    // 2. SuperChat
    if (item.liveChatPaidMessageRenderer) {
      const r = item.liveChatPaidMessageRenderer;
      if (!r.id || this.seenIds.has(r.id)) return;
      this._rememberId(r.id);

      const author = r.authorName?.simpleText || 'Usuario YouTube';
      const avatar = r.authorPhoto?.thumbnails?.slice(-1)[0]?.url || null;
      const amount = r.purchaseAmountText?.simpleText || 'SuperChat';
      const { text, parts } = parseMessageRuns(r.message?.runs || []);
      const color = argbToHex(r.bodyBackgroundColor) || '#F59E0B';

      this.emitMessage({
        id: r.id,
        author,
        authorColor: '#FFFFFF',
        avatar,
        badges: ['superchat'],
        text: text || `SuperChat de ${amount}`,
        parts: text ? parts : [{ type: 'text', value: `SuperChat de ${amount}` }],
        timestamp: r.timestampUsec ? Math.floor(Number(r.timestampUsec) / 1000) : Date.now(),
        highlightType: 'superchat',
        highlightAmount: amount,
        highlightColor: color,
      });

      this.emitActivity({
        id: `act-${r.id}`,
        type: 'superchat',
        author,
        amount,
        message: text || `Envió un SuperChat (${amount})`,
      });
      return;
    }

    // 3. Super Sticker
    if (item.liveChatPaidStickerRenderer) {
      const r = item.liveChatPaidStickerRenderer;
      if (!r.id || this.seenIds.has(r.id)) return;
      this._rememberId(r.id);

      const author = r.authorName?.simpleText || 'Usuario YouTube';
      const avatar = r.authorPhoto?.thumbnails?.slice(-1)[0]?.url || null;
      const amount = r.purchaseAmountText?.simpleText || 'Super Sticker';
      const stickerUrl = r.sticker?.thumbnails?.slice(-1)[0]?.url;

      this.emitMessage({
        id: r.id,
        author,
        authorColor: '#FFFFFF',
        avatar,
        badges: ['superchat'],
        text: `Super Sticker (${amount})`,
        parts: stickerUrl
          ? [{ type: 'emote', name: 'Super Sticker', url: stickerUrl }]
          : [{ type: 'text', value: `Super Sticker (${amount})` }],
        highlightType: 'superchat',
        highlightAmount: amount,
        highlightColor: argbToHex(r.backgroundColor) || '#EC4899',
      });

      this.emitActivity({
        id: `act-${r.id}`,
        type: 'superchat',
        author,
        amount,
        message: `Envió un Super Sticker (${amount})`,
      });
      return;
    }

    // 4. Membership / Sponsor
    if (item.liveChatMembershipItemRenderer) {
      const r = item.liveChatMembershipItemRenderer;
      if (!r.id || this.seenIds.has(r.id)) return;
      this._rememberId(r.id);

      const author = r.authorName?.simpleText || 'Miembro';
      const avatar = r.authorPhoto?.thumbnails?.slice(-1)[0]?.url || null;
      const headerText = r.headerSubtext?.runs?.map((x) => x.text).join('') || 'Nuevo miembro del canal';
      const { text } = parseMessageRuns(r.message?.runs || []);

      this.emitMessage({
        id: r.id,
        author,
        authorColor: '#10B981',
        avatar,
        badges: ['member'],
        text: text || headerText,
        isSubscriber: true,
        highlightType: 'sub',
        highlightAmount: 'Miembro YT',
      });

      this.emitActivity({
        id: `act-${r.id}`,
        type: 'sub',
        author,
        amount: 'Miembro YT',
        message: text || headerText,
      });
    }
  }

  _rememberId(id) {
    this.seenIds.add(id);
    if (this.seenIds.size > 1500) {
      const first = this.seenIds.values().next().value;
      this.seenIds.delete(first);
    }
  }

  _startViewerPolling() {
    if (this.viewerTimer) clearInterval(this.viewerTimer);
    const poll = async () => {
      if (this.stopped || !this.videoId) return;
      try {
        const res = await fetch(`https://www.youtube.com/watch?v=${this.videoId}`, {
          headers: YT_HEADERS,
          signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) return;
        const html = await res.text();
        const titleMatch = html.match(/<title>(.+?) - YouTube<\/title>/);
        const viewersMatch = html.match(/"viewCount":\{"videoViewCountRenderer":\{"viewCount":\{"runs":\[\{"text":"([\d.,\s]+)"\}/)
          || html.match(/"concurrentViewers":"(\d+)"/)
          || html.match(/"originalViewCount":"(\d+)"/);

        const updates = {};
        if (viewersMatch) {
          const num = Number(viewersMatch[1].replace(/[^\d]/g, ''));
          if (Number.isFinite(num)) updates.viewers = num;
        }
        if (titleMatch) {
          updates.meta = { title: titleMatch[1] };
        }
        if (updates.viewers !== undefined || updates.meta) {
          this.setStatus(this.status, this.error, updates);
        }
      } catch {
        // Optional viewer count; ignore transient errors
      }
    };
    poll();
    this.viewerTimer = setInterval(poll, 60_000);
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
    this.videoId = null;
    this.continuation = null;
    this.setStatus('disconnected', null, { viewers: null, meta: {} });
  }
}
