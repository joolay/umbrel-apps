FROM node:22-alpine
LABEL org.opencontainers.image.source="https://github.com/joolay/umbrel-apps"
WORKDIR /app
COPY server.js auth.js library.js version.js pocketbase.js activity.js portal-client.js quick-server.js package.json ./
COPY public ./public
ENV PORT=3939 DATA_DIR=/data DOWNLOAD_DIR=/data/spotify-library NODE_ENV=production
EXPOSE 3939
VOLUME /data
CMD ["node", "server.js"]
