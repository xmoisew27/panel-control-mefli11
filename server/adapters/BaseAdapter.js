import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';

/**
 * BaseAdapter — interfaz común para todos los conectores de chat
 * (Twitch, YouTube Horizontal, YouTube Vertical, Kick, futuro TikTok).
 */
export class BaseAdapter extends EventEmitter {
  constructor({ id, platform, label }) {
    super();
    this.id = id;
    this.platform = platform;
    this.label = label;
    this.status = 'disconnected'; // disconnected | connecting | connected | error
    this.error = null;
    this.viewers = null;
    this.meta = {};
    this.config = {};
    this.canSend = false;
  }

  setStatus(status, error = null, extra = {}) {
    this.status = status;
    this.error = error;
    if (extra.viewers !== undefined) this.viewers = extra.viewers;
    if (extra.meta) this.meta = { ...this.meta, ...extra.meta };
    this.emit('status', this.getStatus());
  }

  getStatus() {
    return {
      id: this.id,
      platform: this.platform,
      label: this.label,
      status: this.status,
      error: this.error,
      viewers: this.viewers,
      meta: this.meta,
      canSend: this.canSend,
    };
  }

  emitMessage(msg) {
    const normalized = {
      id: msg.id || `${this.id}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
      sourceId: this.id,
      platform: this.platform,
      sourceLabel: this.label,
      author: msg.author || 'Anónimo',
      authorColor: msg.authorColor || null,
      avatar: msg.avatar || null,
      badges: Array.isArray(msg.badges) ? msg.badges : [],
      text: msg.text || '',
      parts: Array.isArray(msg.parts) && msg.parts.length > 0
        ? msg.parts
        : [{ type: 'text', value: msg.text || '' }],
      timestamp: msg.timestamp || Date.now(),
      isBroadcaster: Boolean(msg.isBroadcaster),
      isMod: Boolean(msg.isMod),
      isVip: Boolean(msg.isVip),
      isSubscriber: Boolean(msg.isSubscriber),
      highlightType: msg.highlightType || null, // superchat | sub | bits | gift | raid | null
      highlightAmount: msg.highlightAmount || null,
      highlightColor: msg.highlightColor || null,
    };
    this.emit('message', normalized);
  }

  emitActivity(evt) {
    this.emit('activity', {
      id: evt.id || `act-${this.id}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
      sourceId: this.id,
      platform: this.platform,
      sourceLabel: this.label,
      type: evt.type || 'info', // sub | superchat | bits | gift | raid | follow | info
      author: evt.author || 'Sistema',
      message: evt.message || '',
      amount: evt.amount || null,
      timestamp: evt.timestamp || Date.now(),
    });
  }

  async connect(_config) {
    throw new Error('connect() must be implemented by subclass');
  }

  async disconnect() {
    this.setStatus('disconnected', null, { viewers: null });
  }

  async sendMessage(_text) {
    throw new Error(`Enviar mensajes no está disponible en ${this.label}`);
  }
}
