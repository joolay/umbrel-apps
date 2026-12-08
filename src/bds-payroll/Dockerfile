# BDS Payroll: payroll and leave for the practice. No dependencies; people sign in with JoolzApp Biz accounts (JAB's data folder mounted at /jab).
FROM node:22-alpine
LABEL org.opencontainers.image.source="https://github.com/joolay/umbrel-apps"
WORKDIR /app
COPY server.js accounts.js store.js leave.js tax.js shared.js version.js package.json README.md ./
COPY public ./public
ENV PORT=3937 DATA_DIR=/data JAB_DIR=/jab NODE_ENV=production
EXPOSE 3937
VOLUME /data
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:${PORT}/healthz >/dev/null || exit 1
CMD ["node", "server.js"]
