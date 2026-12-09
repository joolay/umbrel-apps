FROM node:22-alpine
LABEL org.opencontainers.image.source="https://github.com/joolay/umbrel-apps"
# ffmpeg and yt-dlp turn a song's public audio match into the chosen format and bitrate; zip packs a save for the device.
RUN apk add --no-cache ffmpeg yt-dlp zip
WORKDIR /app
COPY server.js auth.js library.js manage.js version.js pocketbase.js activity.js portal-client.js quick-server.js package.json ./
COPY public ./public
ENV PORT=3945 DATA_DIR=/data DOWNLOAD_DIR=/data/spotify-library MUSIC_DIR=/umbrel/home/Music NODE_ENV=production
EXPOSE 3945
VOLUME /data
CMD ["node", "server.js"]
