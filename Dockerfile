FROM node:22-slim

# Hugging Face Spaces ejecuta los contenedores con UID 1000 (no root)
RUN useradd -m -u 1000 user

WORKDIR /app

# Instalar dependencias primero para aprovechar la caché de Docker
COPY --chown=user:user package.json package-lock.json* ./
RUN npm install --omit=dev

# Copiar el código de la aplicación y crear carpeta de datos con permisos
COPY --chown=user:user server ./server
COPY --chown=user:user public ./public
RUN mkdir -p /app/data && chown -R user:user /app

USER user

ENV NODE_ENV=production
ENV PORT=7860
ENV DATA_DIR=/app/data

EXPOSE 7860

CMD ["node", "server/index.js"]
