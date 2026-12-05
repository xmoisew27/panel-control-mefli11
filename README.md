---
title: Panel de control Mefli11
emoji: 🎮
colorFrom: indigo
colorTo: purple
sdk: docker
app_port: 7860
pinned: false
---

# Panel de control Mefli11

Dashboard de streaming y chat unificado multiplataforma diseñado para **Mefli11**, con soporte simultáneo para:

- **Twitch** (chat en vivo con emotes, badges, subs, bits, raids y envío de mensajes opcional)
- **YouTube Horizontal (16:9)** y **YouTube Vertical (9:16 / Shorts)** **a la vez**, sin límite de cuota de API
- **Kick** (chat en tiempo real por WebSocket con emotes, subs, regalos y respaldo por Chatroom ID)
- **TikTok Live** (arquitectura modular preparada para activarlo en cuanto haya permiso oficial)
- **Overlays transparentes para OBS**:
  - `/overlay` — Chat unificado en pantalla
  - `/spotlight` — Mensaje destacado en grande al hacer clic en ⭐

---

## Cómo alojarlo 100% GRATIS en Hugging Face Spaces (sin tarjeta)

1. Crea una cuenta gratuita en [huggingface.co](https://huggingface.co).
2. Ve a **Spaces → Create new Space**:
   - **Space name**: `panel-mefli11`
   - **SDK**: selecciona **Docker** (plantilla *Blank*)
   - **Hardware**: **CPU basic · 2 vCPU · 16 GB · FREE**
   - **Visibility**: *Public* o *Private* (si lo pones *Public*, tu hermano y OBS podrán abrir `/overlay` sin iniciar sesión en Hugging Face, y proteges la dashboard con tu `ACCESS_PIN`!).
3. Sube todos los archivos de esta carpeta al Space (desde la web de Hugging Face → *Files → Add file → Upload files*, o haciendo `git push` al repositorio del Space).
4. En **Settings → Variables and secrets** del Space, añade (opcional pero muy recomendado):
   - **Secret** `ACCESS_PIN`: el PIN para proteger el panel (por ejemplo `1111` o el que elijáis).
   - **Variables** (para que siempre arranque con sus canales guardados):
     - `TWITCH_CHANNEL`: su usuario de Twitch
     - `KICK_CHANNEL`: su usuario de Kick
     - `KICK_CHATROOM_ID`: (opcional) su Chatroom ID de Kick
     - `YT_CHANNEL_HANDLE`: su `@canal` de YouTube
5. Espera ~1 minuto a que Hugging Face construya el contenedor.
6. Abre la URL directa del Space (`https://TU_USUARIO-panel-mefli11.hf.space`) y pásasela a tu hermano en Alemania.

---

## Uso en OBS Studio (para Mefli11)

- **Como panel integrado en OBS (Dock)**:
  - `Paneles → Paneles de navegador personalizados` → añade la URL `https://TU_USUARIO-panel-mefli11.hf.space` y pulsa **🗔 Modo Dock** dentro del panel.
- **Chat en pantalla**:
  - Añade una **Fuente de Navegador** con `https://TU_USUARIO-panel-mefli11.hf.space/overlay` (420×650).
  - Parámetros opcionales: `?size=16&max=12&fade=0&platform=1`
- **Mensaje destacado en pantalla**:
  - Añade una **Fuente de Navegador** con `https://TU_USUARIO-panel-mefli11.hf.space/spotlight` (800×240).
  - Haz clic en **⭐ OBS** sobre cualquier mensaje del chat para sacarlo en directo.

---

## Ejecutar en local (para probar)

```bash
npm install
npm start
```

Abre `http://localhost:7860` en tu navegador.
