# JoolzApp Biz: one app. People, roles and the practice name are managed in the Admin panel under Settings (the old JAB Admin app was merged into it).
# No dependencies, nothing from the family JoolzApp network.
FROM node:22-alpine
LABEL org.opencontainers.image.source="https://github.com/joolay/umbrel-apps"
WORKDIR /app
COPY server.js accounts.js config.js package.json ./
COPY public ./public
ENV PORT=3927 DATA_DIR=/data NODE_ENV=production
EXPOSE 3927
VOLUME /data
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:${PORT}/healthz >/dev/null || exit 1
CMD ["node", "server.js"]
