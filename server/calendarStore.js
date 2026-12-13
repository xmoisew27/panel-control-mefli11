import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.DATA_DIR || path.resolve(__dirname, '../data');
const CALENDAR_FILE = path.join(DATA_DIR, 'calendar.json');

export function getDefaultCalendar() {
  return [
    {
      id: '2026-12-14-1730-sinfrontera',
      date: '2026-12-14',
      time: '17:30',
      title: 'Así robamos el Banco Sinfrontera en GTA VI (y acabamos en la piscina) 🔥',
      status: 'programado',
      youtube: 'Programado 17:30',
      tiktok: 'Programado 17:30',
      previewUrl: 'https://drive.google.com/file/d/1M0KaZbp5NCDLTb-K79RysauFIduML1Fh/view',
      youtubeUrl: 'https://youtube.com/shorts/Q-62Xjic-A8',
      notes: 'Música: Bang Bang (K\'NAAN) · Enlazado al directo GTA VI 65%',
    },
    {
      id: '2026-12-13-2300-pelicula',
      date: '2026-12-13',
      time: '23:00',
      title: 'GTA VI es una película de acción 🔥',
      status: 'programado',
      youtube: 'Programado 23:00',
      tiktok: 'Publicado',
      previewUrl: 'https://drive.google.com/file/d/1vmRPLk55WfZeioGCtverAjpP87xgF9on/view',
      youtubeUrl: 'https://youtube.com/shorts/Gz7yKsPZTYg',
      notes: 'Música: Till I Collapse (Eminem) · Final caballito moto',
    },
    {
      id: '2026-12-13-2030-atracos',
      date: '2026-12-13',
      time: '20:30',
      title: 'El MEJOR coche para ATRACOS en GTA VI (ubicación + tuning) 🔥',
      status: 'programado',
      youtube: 'Programado 20:30',
      tiktok: 'Programado 18:30',
      previewUrl: 'https://drive.google.com/file/d/1hE3rfsZTWcRzF6tEqG33DfZmeP0jp0Tx/view',
      youtubeUrl: 'https://youtube.com/shorts/YrwNZQ54070',
      notes: 'Loop perfecto + Still D.R.E. instrumental',
    },
    {
      id: '2026-12-13-1730-eclipse',
      date: '2026-12-13',
      time: '17:30',
      title: 'Cómo conseguir GRATIS el Mitsubishi Eclipse con NITRO en GTA VI 🔥',
      status: 'programado',
      youtube: 'Programado 17:30',
      tiktok: 'Programado 14:30',
      previewUrl: 'https://drive.google.com/file/d/1yvHljRW9dJAv2LkqTKjMjWTTGpgduMyZ/view',
      youtubeUrl: 'https://youtube.com/shorts/ec-vSwjgtd8',
      notes: 'Guía rápida + Tokyo Drift de fondo',
    },
    {
      id: '2026-12-12-2130-socialista',
      date: '2026-12-12',
      time: '21:30',
      title: 'Cuando te enteras de que tu hermano es socialista 😭',
      status: 'publicado',
      youtube: 'Publicado',
      tiktok: 'Publicado',
      previewUrl: 'https://youtube.com/shorts/SvosZXLAG54',
      youtubeUrl: 'https://youtube.com/shorts/SvosZXLAG54',
      notes: 'Clip corto 8s · 36,8% retención completa en TikTok',
    },
    {
      id: '2026-12-12-1830-limpiacristales',
      date: '2026-12-12',
      time: '18:30',
      title: 'POV: Acabas de lavar el coche y el del semáforo insiste en limpiarte el cristal 😂',
      status: 'publicado',
      youtube: 'Publicado',
      tiktok: 'Publicado',
      previewUrl: 'https://youtube.com/shorts/VPSO1u3LW3g',
      youtubeUrl: 'https://youtube.com/shorts/VPSO1u3LW3g',
      notes: '',
    },
    {
      id: '2026-12-12-1430-novia',
      date: '2026-12-12',
      time: '14:30',
      title: 'Cuando sales de fiesta y tu novia te espera despierta 💀',
      status: 'publicado',
      youtube: 'Publicado',
      tiktok: 'Publicado',
      previewUrl: 'https://youtube.com/shorts/hrGSQiI3rac',
      youtubeUrl: 'https://youtube.com/shorts/hrGSQiI3rac',
      notes: 'Top retención YT: 50,7% (+1.200 vistas)',
    },
    {
      id: '2026-12-11-2130-camuflaje',
      date: '2026-12-11',
      time: '21:30',
      title: 'Cómo conseguir el CAMUFLAJE DORADO en GTA VI 🔥',
      status: 'publicado',
      youtube: 'Publicado',
      tiktok: 'Publicado',
      previewUrl: 'https://youtube.com/shorts/2ftQXez0opM',
      youtubeUrl: 'https://youtube.com/shorts/2ftQXez0opM',
      notes: '+1.117 vistas YT · 45 likes y 15 guardados en TikTok',
    },
  ];
}

function sortItems(items) {
  return [...items].sort((a, b) => {
    const ka = `${a.date || ''} ${a.time || ''}`;
    const kb = `${b.date || ''} ${b.time || ''}`;
    return kb.localeCompare(ka);
  });
}

export function loadCalendar() {
  try {
    if (fs.existsSync(CALENDAR_FILE)) {
      const saved = JSON.parse(fs.readFileSync(CALENDAR_FILE, 'utf8'));
      if (Array.isArray(saved) && saved.length > 0) {
        return sortItems(saved);
      }
    }
  } catch (err) {
    console.warn('[CalendarStore] No se pudo leer calendar.json, usando valores por defecto:', err.message);
  }
  const defaults = sortItems(getDefaultCalendar());
  saveCalendar(defaults);
  return defaults;
}

export function saveCalendar(items) {
  const sorted = sortItems(items);
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(CALENDAR_FILE, JSON.stringify(sorted, null, 2), 'utf8');
  } catch (err) {
    console.warn('[CalendarStore] No se pudo guardar calendar.json:', err.message);
  }
  return sorted;
}
