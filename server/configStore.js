import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.DATA_DIR || path.resolve(__dirname, '../data');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');

export function getDefaultConfig() {
  return {
    twitch: {
      channel: process.env.TWITCH_CHANNEL || 'mefli11',
      botUsername: process.env.TWITCH_BOT_USERNAME || '',
      oauthToken: process.env.TWITCH_OAUTH_TOKEN || '',
    },
    youtube: {
      channelHandle: process.env.YT_CHANNEL_HANDLE || 'https://www.youtube.com/@mefli11',
      autoDetect: process.env.YT_AUTO_DETECT !== 'false',
      horizontalUrl: process.env.YT_HORIZONTAL_URL || '',
      verticalUrl: process.env.YT_VERTICAL_URL || '',
    },
    kick: {
      channel: process.env.KICK_CHANNEL || 'mefli11',
      chatroomId: process.env.KICK_CHATROOM_ID || '65192585',
      channelId: process.env.KICK_CHANNEL_ID || '65480996',
    },
    tiktok: {
      username: process.env.TIKTOK_USERNAME || 'mefli11',
    },
    overlay: {
      theme: 'modern',
      fontSize: 16,
      maxMessages: 12,
      fadeSeconds: 0,
      showBadges: true,
      showPlatform: true,
    },
  };
}

export function loadConfig() {
  const defaults = getDefaultConfig();
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const saved = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
      return {
        twitch: { ...defaults.twitch, ...(saved.twitch || {}) },
        youtube: { ...defaults.youtube, ...(saved.youtube || {}) },
        kick: { ...defaults.kick, ...(saved.kick || {}) },
        tiktok: { ...defaults.tiktok, ...(saved.tiktok || {}) },
        overlay: { ...defaults.overlay, ...(saved.overlay || {}) },
      };
    }
  } catch (err) {
    console.warn('[ConfigStore] No se pudo leer config.json, usando valores por defecto:', err.message);
  }
  return defaults;
}

export function saveConfig(config) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2), 'utf8');
  } catch (err) {
    console.warn('[ConfigStore] No se pudo guardar config.json:', err.message);
  }
}

export function sanitizeConfigForClient(config) {
  return {
    twitch: {
      channel: config.twitch?.channel || '',
      botUsername: config.twitch?.botUsername || '',
      hasOauthToken: Boolean(config.twitch?.oauthToken),
    },
    youtube: {
      channelHandle: config.youtube?.channelHandle || '',
      autoDetect: config.youtube?.autoDetect !== false,
      horizontalUrl: config.youtube?.horizontalUrl || '',
      verticalUrl: config.youtube?.verticalUrl || '',
    },
    kick: {
      channel: config.kick?.channel || '',
      chatroomId: config.kick?.chatroomId || '',
    },
    tiktok: {
      username: config.tiktok?.username || '',
    },
    overlay: { ...(config.overlay || {}) },
  };
}
