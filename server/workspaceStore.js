import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.DATA_DIR || path.resolve(__dirname, '../data');
const WORKSPACE_FILE = path.join(DATA_DIR, 'workspace.json');

export const VALID_COLUMNS = ['todo', 'doing', 'review', 'done'];

export function getDefaultWorkspace() {
  return {
    tasks: [
      {
        id: 'task-tiktok-1000',
        column: 'todo',
        title: 'Llegar a 1.000 seguidores en TikTok para desbloquear TikTok Live (faltan 41)',
        tag: 'Objetivo',
        assignee: 'Ambos',
        link: 'https://www.tiktok.com/@mefli11',
        createdAt: Date.now() - 3600_000 * 4,
      },
      {
        id: 'task-2millones',
        column: 'todo',
        title: 'Sacar Short: "Cómo ganar 2 MILLONES en GTA VI" (min 04:20 del directo)',
        tag: 'Short',
        assignee: 'Editor',
        link: '',
        createdAt: Date.now() - 3600_000 * 3,
      },
      {
        id: 'task-horario',
        column: 'done',
        title: 'Nuevo horario pico LATAM + España aplicado: 17:30 · 20:30 · 23:00',
        tag: 'Canal',
        assignee: 'Editor',
        link: '',
        createdAt: Date.now() - 3600_000 * 2,
      },
      {
        id: 'task-sinfrontera',
        column: 'done',
        title: 'Robo al Banco Sinfrontera programado (Lun 14 dic · 17:30 YT + TikTok)',
        tag: 'Short',
        assignee: 'Editor',
        link: 'https://drive.google.com/file/d/1M0KaZbp5NCDLTb-K79RysauFIduML1Fh/view',
        createdAt: Date.now() - 3600_000,
      },
    ],
    chat: [
      {
        id: 'tmsg-welcome',
        author: 'Editor',
        text: '¡Bienvenido al tablero del canal! Aquí podemos apuntar ideas de Shorts/vídeos, pasar enlaces para revisar y dejar recados rápidos.',
        timestamp: Date.now() - 1800_000,
      },
    ],
  };
}

export function loadWorkspace() {
  try {
    if (fs.existsSync(WORKSPACE_FILE)) {
      const saved = JSON.parse(fs.readFileSync(WORKSPACE_FILE, 'utf8'));
      if (saved && Array.isArray(saved.tasks) && Array.isArray(saved.chat)) {
        return saved;
      }
    }
  } catch (err) {
    console.warn('[WorkspaceStore] No se pudo leer workspace.json, usando valores por defecto:', err.message);
  }
  const defaults = getDefaultWorkspace();
  saveWorkspace(defaults);
  return defaults;
}

export function saveWorkspace(ws) {
  const clean = {
    tasks: Array.isArray(ws.tasks) ? ws.tasks.slice(0, 200) : [],
    chat: Array.isArray(ws.chat) ? ws.chat.slice(-200) : [],
  };
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(WORKSPACE_FILE, JSON.stringify(clean, null, 2), 'utf8');
  } catch (err) {
    console.warn('[WorkspaceStore] No se pudo guardar workspace.json:', err.message);
  }
  return clean;
}
