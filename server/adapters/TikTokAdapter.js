import { BaseAdapter } from './BaseAdapter.js';

/**
 * TikTokAdapter — conector modular preparado para cuando Mefli11 obtenga
 * permiso de TikTok Live / API oficial.
 *
 * Para activarlo en el futuro:
 *   1. Instalar `tiktok-live-connector` o configurar la API oficial de TikTok Live.
 *   2. Implementar connect() y disconnect() emitiendo this.emitMessage() y this.emitActivity().
 *   3. No hace falta tocar ni la UI ni el Overlay de OBS: todo ya soporta `platform: 'tiktok'`.
 */
export class TikTokAdapter extends BaseAdapter {
  constructor() {
    super({
      id: 'tiktok',
      platform: 'tiktok',
      label: 'TikTok Live',
    });
    this.meta = {
      upcoming: true,
      note: 'Pendiente de permiso de TikTok Live. Arquitectura lista para activar.',
    };
  }

  async connect(config = {}) {
    this.config = config;
    this.setStatus('disconnected', null, {
      viewers: null,
      meta: {
        upcoming: true,
        username: config.username || '',
        note: 'TikTok está preparado pero desactivado hasta tener permiso oficial.',
      },
    });
  }

  async disconnect() {
    this.setStatus('disconnected', null, {
      viewers: null,
      meta: {
        upcoming: true,
        note: 'Pendiente de permiso de TikTok Live.',
      },
    });
  }
}
