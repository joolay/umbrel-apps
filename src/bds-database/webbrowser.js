"use strict";
// WhatsApp Web fallback (stage 3, 18/12/2026): BDS shows the BDS WhatsApp Web app's browser to the people who may use WhatsApp, behind BDS's own sign-in.
// The app leaves its address and a key in whatsapp-browser.json (in this data folder); every request below is passed on with that key, the person's own cookie is not.
const fs = require("fs"), path = require("path"), http = require("http"), net = require("net");

module.exports = function makeWebBrowser({ dataDir }) {
  const file = path.join(dataDir, "whatsapp-browser.json"); let cache = null, at = 0;
  const conf = () => { if (Date.now() - at > 2000) { at = Date.now(); try { const j = JSON.parse(fs.readFileSync(file, "utf8")); cache = j && j.url && j.key ? { url: new URL(j.url), key: String(j.key) } : null; } catch { cache = null; } } return cache; };
  const available = () => !!conf();
  /* /whatsapp-web/<rest>?query -> <app>/<rest>?query */
  const target = u => String(u).replace(/^\/whatsapp-web/, "") || "/";
  function pass(req, res) {
    const c = conf(); if (!c) { res.writeHead(503, { "content-type": "text/plain" }); return res.end("BDS WhatsApp Web is not installed."); }
    const headers = { "x-key": c.key, accept: req.headers.accept || "*/*", "accept-encoding": "identity" };
    const up = http.request({ host: c.url.hostname, port: c.url.port || 80, path: target(req.url), method: req.method === "POST" ? "POST" : "GET", headers, timeout: 20000 }, r => {
      const h = { "content-type": r.headers["content-type"] || "application/octet-stream", "cache-control": "no-store" }; res.writeHead(r.statusCode || 502, h); r.pipe(res);
    });
    up.on("timeout", () => up.destroy()); up.on("error", () => { if (!res.headersSent) { res.writeHead(502, { "content-type": "text/plain" }); res.end("WhatsApp Web is not reachable."); } else res.end(); });
    req.method === "POST" ? req.pipe(up) : up.end();
  }
  function upgrade(req, socket, head) {
    const c = conf(); if (!c) return socket.end("HTTP/1.1 503 Service Unavailable\r\n\r\n");
    const up = net.connect(Number(c.url.port || 80), c.url.hostname); let done = false;
    const end = () => { if (done) return; done = true; socket.destroy(); up.destroy(); };
    up.on("connect", () => {
      const hd = Object.entries(req.headers).filter(([k]) => !/^(cookie|x-gd-token|x-key|host)$/i.test(k)).map(([k, v]) => k + ": " + v);
      up.write(req.method + " " + target(req.url) + " HTTP/1.1\r\nhost: " + c.url.host + "\r\nx-key: " + c.key + "\r\n" + hd.join("\r\n") + "\r\n\r\n"); if (head && head.length) up.write(head);
      socket.pipe(up); up.pipe(socket);
    });
    up.on("error", end); up.on("close", end); socket.on("error", end); socket.on("close", end);
  }
  return { available, pass, upgrade };
};
