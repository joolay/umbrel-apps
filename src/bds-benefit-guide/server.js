"use strict";
// BDS Benefit Guide. Two ports, like the WhatsApp Gateway: a status page (behind Umbrel's own sign-in) and a private API that only BDS calls, on the Umbrel's
// internal network and never published. BDS finds it through `benefit-guide.json` (address + key), which this app writes into BDS's data folder (BDS_DIR).
// The guide itself is `guide.js` (plain text rows with the source of each). Releasing a new version of THIS app updates the guide; BDS Database is not touched.
const http = require("http"), fs = require("fs"), path = require("path"), crypto = require("crypto");

module.exports = function makeGuideApp({ dataDir, bdsDir, apiUrl, guide }) {
  const g = guide || require("./guide"), version = require("./package.json").version;
  const keyFile = path.join(dataDir, "api-key"); let key = ""; try { key = fs.readFileSync(keyFile, "utf8").trim(); } catch {}
  if (key.length < 40) { key = crypto.randomBytes(32).toString("hex"); fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(keyFile, key, { mode: 0o600 }); }
  const payload = () => ({ appVersion: version, VERSION: g.VERSION, CODES: g.CODES, GUIDE: g.GUIDE, NOT_RESEARCHED: g.NOT_RESEARCHED, NOTE: g.NOTE });
  function announce() {
    const f = path.join(bdsDir, "benefit-guide.json"), body = JSON.stringify({ url: apiUrl, key });
    try { if (!fs.existsSync(bdsDir)) return false; let old = ""; try { old = fs.readFileSync(f, "utf8"); } catch {} if (old !== body) { fs.writeFileSync(f + ".tmp", body, { mode: 0o600 }); fs.renameSync(f + ".tmp", f); } return true; } catch (e) { console.error("announce: " + e.message); return false; }
  }
  const send = (res, code, body) => { res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" }); res.end(body); };
  const same = a => { const x = Buffer.from(String(a || "")), y = Buffer.from("Bearer " + key); return x.length === y.length && crypto.timingSafeEqual(x, y); };
  const api = http.createServer((req, res) => {
    if (!same(req.headers.authorization)) return send(res, 401, '{"message":"No."}');
    const p = new URL(req.url, "http://x").pathname;
    if (p === "/guide" && req.method === "GET") return send(res, 200, JSON.stringify(payload()));
    send(res, 404, '{"message":"Not found."}');
  });
  const PUB = path.join(__dirname, "public"), TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".webmanifest": "application/manifest+json" };
  const versionInfo = require("./version")({ dataDir, version, id: "joolay-bds-benefit-guide" });
  const web = http.createServer((req, res) => {
    const p = new URL(req.url, "http://x").pathname;
    if (p === "/healthz") return send(res, 200, '{"ok":true}');
    if (p === "/api/version") return send(res, 200, JSON.stringify(versionInfo.info()));
    if (p === "/api/status") return send(res, 200, JSON.stringify({ version, guide: g.VERSION, linked: fs.existsSync(path.join(bdsDir, "benefit-guide.json")), aids: g.GUIDE.map(m => ({ name: m.name, year: m.year, source: m.source })), notResearched: g.NOT_RESEARCHED }));
    const f = path.join(PUB, p === "/" ? "index.html" : path.basename(p));
    fs.readFile(f, (e, data) => { if (e) return send(res, 404, '{"message":"Not found."}'); res.writeHead(200, { "content-type": TYPES[path.extname(f)] || "application/octet-stream", "cache-control": "no-cache" }); res.end(data); });
  });
  let t = null;
  const boot = () => { announce(); t = setInterval(announce, 15000); if (t.unref) t.unref(); };
  const close = () => { clearInterval(t); api.close(); web.close(); api.closeAllConnections(); web.closeAllConnections(); };
  return { api, web, key, announce, boot, close, payload };
};

if (require.main === module) {
  const g = module.exports({ dataDir: process.env.DATA_DIR || "/data", bdsDir: process.env.BDS_DIR || "/bds", apiUrl: process.env.API_URL || "http://joolay-bds-benefit-guide_web_1:3953" });
  g.api.listen(Number(process.env.API_PORT || 3953)); g.web.listen(Number(process.env.PORT || 3952), () => { console.log("BDS Benefit Guide running"); g.boot(); });
  for (const sg of ["SIGTERM", "SIGINT"]) process.on(sg, () => { g.close(); process.exit(0); });
}
