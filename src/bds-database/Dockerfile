# dependencies are plain JavaScript, so they are installed on the build machine itself (running npm under the arm64 emulator crashed with "Illegal instruction")
FROM --platform=$BUILDPLATFORM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
ARG TARGETARCH
RUN CPU=$([ "$TARGETARCH" = "arm64" ] && echo arm64 || echo x64) && npm ci --omit=dev --no-audit --no-fund --os=linux --libc=musl --cpu=$CPU && npm cache clean --force

FROM node:22-alpine
LABEL org.opencontainers.image.source=https://github.com/joolay/umbrel-apps
# ffmpeg turns recorded voice notes into the form WhatsApp plays
RUN apk add --no-cache ffmpeg
WORKDIR /app
COPY package.json package-lock.json ./
COPY --from=deps /app/node_modules ./node_modules
COPY server.js accounts.js emd.js store.js idinfo.js cal.js offline.js calproxy.js lpproxy.js visits.js version.js whatsapp.js gateway-lib.js webbrowser.js tidyname.js recall.js guide.js guideclient.js wire.js baileys-update.js push.js waiting.js claude-read.js imglink.js namematch.js ./
COPY emdcal ./emdcal
COPY emdlp ./emdlp
COPY public ./public
ENV PORT=3931 DATA_DIR=/data JAB_DIR=/jab NODE_ENV=production
EXPOSE 3931
VOLUME /data
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD wget -qO- http://127.0.0.1:${PORT}/healthz >/dev/null 2>&1 || exit 1
CMD ["node", "server.js"]
