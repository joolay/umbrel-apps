FROM node:22-alpine
LABEL org.opencontainers.image.source=https://github.com/joolay/umbrel-apps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY server.js accounts.js emd.js store.js idinfo.js cal.js offline.js calproxy.js lpproxy.js visits.js version.js whatsapp.js ./
COPY emdcal ./emdcal
COPY emdlp ./emdlp
COPY public ./public
ENV PORT=3931 DATA_DIR=/data JAB_DIR=/jab NODE_ENV=production
EXPOSE 3931
VOLUME /data
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD wget -qO- http://127.0.0.1:${PORT}/healthz >/dev/null 2>&1 || exit 1
CMD ["node", "server.js"]
