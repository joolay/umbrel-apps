FROM node:22-alpine
LABEL org.opencontainers.image.source="https://github.com/joolay/umbrel-apps"
WORKDIR /app
COPY server.js store.js notice.js rules.js streets.js address.js version.js services.js overlays.js seed.json package.json ./
COPY public ./public
ENV PORT=3935 DATA_DIR=/data NODE_ENV=production
EXPOSE 3935
VOLUME /data
CMD ["node", "server.js"]
