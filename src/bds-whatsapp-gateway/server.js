"use strict";
// BDS WhatsApp Gateway. Two ports: the status page (behind Umbrel's own sign-in) and the private API that only BDS calls, on the Umbrel's internal
// network and never published. BDS finds it through a key file the Gateway writes into BDS's data folder (BDS_DIR).
const http = require("http"), fs = require("fs"), path = require("path"), crypto = require("crypto");
const wire = require("./wire");

module.exports = function makeGateway({ dataDir, bdsDir, lib, logger, apiUrl, retryMs, settleMs, waitMs = 25000 }) {
  const link = require("./link")({ dataDir, bdsDir, lib, logger, retryMs, settleMs });
  const version = require("./package.json").version;
  const baileys = () => { try { return JSON.parse(fs.readFileSync(path.join(__dirname, "node_modules", "@whiskeysockets", "baileys", "package.json"), "utf8")).version; } catch { return ""; } };
  const keyFile = path.join(dataDir, "api-key");
  let key = ""; try { key = fs.readFileSync(keyFile, "utf8").trim(); } catch {}
  if (key.length < 40) { key = crypto.randomBytes(32).toString("hex"); fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(keyFile, key, { mode: 0o600 }); }
  /* tell BDS where we are, once BDS's data folder is there */
  function announce() {
    const f = path.join(bdsDir, "whatsapp-gateway.json"), body = JSON.stringify({ url: apiUrl, key });
    try { if (!fs.existsSync(bdsDir)) return false; let old = ""; try { old = fs.readFileSync(f, "utf8"); } catch {} if (old !== body) { fs.writeFileSync(f + ".tmp", body, { mode: 0o600 }); fs.renameSync(f + ".tmp", f); } return true; } catch (e) { console.error("gateway announce", e.message); return false; }
  }

  const send = (res, code, body) => { res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" }); res.end(body); };
  const same = a => { const x = Buffer.from(String(a || "")), y = Buffer.from("Bearer " + key); return x.length === y.length && crypto.timingSafeEqual(x, y); };
  const body = req => new Promise((ok, bad) => { const c = []; let n = 0; req.on("data", d => { n += d.length; if (n > 40e6) { bad(Object.assign(new Error("Too large."), { status: 413 })); req.destroy(); } else c.push(d); }); req.on("end", () => ok(Buffer.concat(c).toString() || "{}")); req.on("error", bad); });

  const api = http.createServer(async (req, res) => {
    try {
      if (!same(req.headers.authorization)) return send(res, 401, '{"message":"No."}');
      const u = new URL(req.url, "http://x"), p = u.pathname;
      if (p === "/poll" && req.method === "GET") return send(res, 200, JSON.stringify({ ...(await link.poll(Number(u.searchParams.get("after")) || 0, Number(u.searchParams.get("rev") ?? -1), waitMs)), version, baileys: link.snapshot().lib.version || baileys() }));
      if (req.method !== "POST") return send(res, 404, '{"message":"Not found."}');
      const b = wire.unpack(await body(req));
      if (p === "/start") await link.start();
      else if (p === "/stop") await link.halt(false);
      else if (p === "/logout") await link.halt(true);
      else if (p === "/adopt") await link.adopt();
      else if (p === "/release") await link.release();
      else if (p === "/call") return send(res, 200, wire.pack({ result: await link.rpc(String(b.method || ""), b.args) }));
      else return send(res, 404, '{"message":"Not found."}');
      return send(res, 200, JSON.stringify({ ok: true, state: link.snapshot() }));
    } catch (e) { send(res, e.status || 502, JSON.stringify({ message: String(e.message || e).slice(0, 160) })); }
  });

  const PUB = path.join(__dirname, "public"), TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".webmanifest": "application/manifest+json" };
  const versionInfo = require("./version")({ dataDir, version, id: "joolay-bds-whatsapp-gateway" });
  const web = http.createServer((req, res) => {
    const p = new URL(req.url, "http://x").pathname;
    if (p === "/healthz") return send(res, 200, '{"ok":true}');
    if (p === "/api/version") return send(res, 200, JSON.stringify(versionInfo.info()));
    if (p === "/api/status") { const s = link.snapshot(); return send(res, 200, JSON.stringify({ state: s.state, adopted: s.adopted, linked: s.linked, declined: s.declined, version, baileys: s.lib.version || baileys(), lib: s.lib })); }
    const f = path.join(PUB, p === "/" ? "index.html" : path.basename(p));
    fs.readFile(f, (e, data) => { if (e) return send(res, 404, '{"message":"Not found."}'); res.writeHead(200, { "content-type": TYPES[path.extname(f)] || "application/octet-stream", "cache-control": "no-cache" }); res.end(data); });
  });
  let t = null;
  const boot = () => { announce(); t = setInterval(announce, 15000); if (t.unref) t.unref(); link.boot(); };
  const close = () => { clearInterval(t); link.stop(); api.close(); web.close(); api.closeAllConnections(); web.closeAllConnections(); };
  return { api, web, link, key, announce, boot, close };
};

if (require.main === module) {
  const g = module.exports({ dataDir: process.env.DATA_DIR || "/data", bdsDir: process.env.BDS_DIR || "/bds", apiUrl: process.env.API_URL || "http://joolay-bds-whatsapp-gateway_web_1:3950" });
  g.api.listen(Number(process.env.API_PORT || 3950)); g.web.listen(Number(process.env.PORT || 3949), () => { console.log("BDS WhatsApp Gateway running"); g.boot(); });
  for (const sg of ["SIGTERM", "SIGINT"]) process.on(sg, () => { g.close(); process.exit(0); });
}
