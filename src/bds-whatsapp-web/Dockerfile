# Debian, not Alpine: Chromium, Xvfb, x11vnc, noVNC and websockify are all plain packages here, for both amd64 and arm64.
FROM debian:bookworm-slim
LABEL org.opencontainers.image.source=https://github.com/joolay/umbrel-apps
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      nodejs chromium xvfb x11vnc novnc websockify fonts-noto-color-emoji fonts-liberation ca-certificates \
    && rm -rf /var/lib/apt/lists/*
# Only WhatsApp Web may be opened. No address bar (app mode), no extensions, no developer tools, no sign-in or sync.
RUN mkdir -p /etc/chromium/policies/managed
COPY policy.json /etc/chromium/policies/managed/whatsapp.json
WORKDIR /app
COPY package.json server.js version.js ./
COPY public ./public
ENV PORT=3951 DATA_DIR=/data BDS_DIR=/bds NODE_ENV=production
EXPOSE 3951
VOLUME /data
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "server.js"]
