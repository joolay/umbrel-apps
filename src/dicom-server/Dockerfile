# dependencies are plain JavaScript, so they are installed on the build machine itself (see BDS Database)
FROM --platform=$BUILDPLATFORM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

FROM node:22-alpine
LABEL org.opencontainers.image.source=https://github.com/joolay/umbrel-apps
# python + pydicom repair files that Orthanc refuses (missing header, UIDs or patient data), common with dental imaging software exports
RUN apk add --no-cache python3 py3-pip && pip install --no-cache-dir --break-system-packages pydicom==3.0.1
WORKDIR /app
COPY package.json package-lock.json ./
COPY --from=deps /app/node_modules ./node_modules
COPY server.js orthanc.js importer.js exporter.js settings.js version.js sync.js edit.js claude-read.js link.js tidyname.js tidynames.js namematch.js dicomwrap.js selfcert.js repair.py ./
COPY public ./public
ENV PORT=3947 SYNC_PORT=7785 DATA_DIR=/data NODE_ENV=production NODE_OPTIONS=--disable-warning=ExperimentalWarning
EXPOSE 3947 7785
VOLUME /data
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s CMD wget -qO- http://127.0.0.1:${PORT}/healthz >/dev/null 2>&1 || exit 1
CMD ["node", "server.js"]
