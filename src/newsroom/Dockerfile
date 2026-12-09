FROM node:22-alpine
LABEL org.opencontainers.image.source="https://github.com/joolay/umbrel-apps"
# curl reads article pages: IOL (and a few others) block Node's TLS fingerprint but serve curl.
RUN apk add --no-cache curl
WORKDIR /app
# Mozilla Readability and a small DOM pick the article out of the page.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY server.js auth.js feeds.js reader.js safe.js thumbs.js version.js pocketbase.js activity.js portal-client.js quick-server.js package.json ./
COPY public ./public
ENV PORT=3941 DATA_DIR=/data NODE_ENV=production
EXPOSE 3941
VOLUME /data
CMD ["node", "server.js"]