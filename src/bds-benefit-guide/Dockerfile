# BDS Benefit Guide: the guide data for BDS Database, in its own app so it updates on its own. Source: src/bds-benefit-guide. No dependencies.
FROM node:22-alpine
LABEL org.opencontainers.image.source=https://github.com/joolay/umbrel-apps
WORKDIR /app
COPY package.json ./
COPY server.js guide.js version.js ./
COPY public ./public
ENV PORT=3952 API_PORT=3953 DATA_DIR=/data BDS_DIR=/bds NODE_ENV=production
EXPOSE 3952 3953
VOLUME /data
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD wget -qO- http://127.0.0.1:${PORT}/healthz >/dev/null 2>&1 || exit 1
CMD ["node", "server.js"]
