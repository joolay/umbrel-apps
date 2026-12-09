FROM node:22-alpine
LABEL org.opencontainers.image.source="https://github.com/joolay/umbrel-apps"
WORKDIR /app
# Exact versions from package-lock.json; no install scripts run (Baileys' core is WebAssembly, nothing is compiled).
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY server.js auth.js pocketbase.js activity.js portal-client.js quick-server.js version.js rules.js draft.js store.js settings.js ai.js notify.js engine.js bot.js wa.js ./
COPY public ./public
ENV PORT=3943 DATA_DIR=/data NODE_ENV=production
EXPOSE 3943
VOLUME /data
CMD ["node", "server.js"]
