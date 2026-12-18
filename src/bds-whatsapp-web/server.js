"use strict";
// BDS WhatsApp Web (stage 3 of the BDS WhatsApp Gateway plan): real WhatsApp Web in a locked-down Chromium on a virtual screen, shown through noVNC.
// Nothing runs until someone opens it: Xvfb, Chromium, x11vnc and websockify start on /open and stop about a minute after the last viewer has gone.
// The login lives in Chromium's profile (DATA_DIR/profile). Only BDS Database talks to this (with a key it finds in BDS's data folder) and shows it to people with WhatsApp access.
const http = require("http"), net = require("net"), fs = require("fs"), path = require("path"), crypto = require("crypto"), { spawn } = require("child_process");

module.exports = function makeBrowser({ dataDir, bdsDir, apiUrl, spawnImpl = spawn, graceMs = 60000, tickMs = 5000, novncDir = "/usr/share/novnc", readyMs = 30000, screenReady = () => fs.existsSync("/tmp/.X11-unix/X99"), ports = { vnc: 5900, ws: 6080 }, display = ":99", size = "1280x800" }) {
  const version = require("./package.json").version, versionInfo = require("./version")({ dataDir, version, id: "joolay-bds-whatsapp-web" });
  const keyFile = path.join(dataDir, "api-key"); let key = ""; try { key = fs.readFileSync(keyFile, "utf8").trim(); } catch {}
  if (key.length < 40) { key = crypto.randomBytes(32).toString("hex"); fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(keyFile, key, { mode: 0o600 }); }
  function announce() {
    const f = path.join(bdsDir, "whatsapp-browser.json"), body = JSON.stringify({ url: apiUrl, key });
    try { if (!fs.existsSync(bdsDir)) return false; let old = ""; try { old = fs.readFileSync(f, "utf8"); } catch {} if (old !== body) { fs.writeFileSync(f + ".tmp", body, { mode: 0o600 }); fs.renameSync(f + ".tmp", f); } return true; } catch (e) { console.error("browser announce", e.message); return false; }
  }

  /* ---------- the browser stack ---------- */
  const PROFILE = path.join(dataDir, "profile"), [W, H] = size.split("x");
  let st = { state: "off", since: 0, error: "" }, procs = [], lastSeen = 0, conns = 0, starting = null, stopping = null;
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const run = (name, cmd, args, env) => { const c = spawnImpl(cmd, args, { env: { ...process.env, DISPLAY: display, ...env }, stdio: "ignore" }); c._name = name; c.on("error", e => { console.error(name, e.message); gone(c); }); c.on("exit", () => { c._exited = true; gone(c); }); procs.push(c); return c; };
  function gone(c) { if (!procs.includes(c) || stopping) return; console.error("browser: " + c._name + " stopped by itself"); st = { state: "off", since: Date.now(), error: c._name + " stopped" }; teardown(); }      // anything dying takes the whole stack down: the viewer asks again
  const portOpen = port => new Promise(ok => { const s = net.connect(port, "127.0.0.1"); s.once("connect", () => { s.destroy(); ok(true); }); s.once("error", () => ok(false)); s.setTimeout(1000, () => { s.destroy(); ok(false); }); });
  async function waitFor(fn, ms) { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await sleep(150); } return false; }

  async function start() {
    if (st.state === "running" || starting) return starting || st;
    return starting = (async () => {
      try {
        st = { state: "starting", since: Date.now(), error: "" };
        for (const f of ["SingletonLock", "SingletonCookie", "SingletonSocket"]) { try { fs.rmSync(path.join(PROFILE, f), { force: true }); } catch {} }
        fs.mkdirSync(PROFILE, { recursive: true });
        run("Xvfb", "Xvfb", [display, "-screen", "0", size + "x24", "-nolisten", "tcp", "-ac"]);
        if (!(await waitFor(async () => screenReady(), 8000))) throw new Error("the virtual screen did not start");
        run("Chromium", process.env.CHROMIUM || "chromium", ["--app=https://web.whatsapp.com/", "--user-data-dir=" + PROFILE, "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--no-first-run", "--no-default-browser-check", "--window-position=0,0", "--window-size=" + W + "," + H, "--force-device-scale-factor=1", "--lang=en-ZA", "--password-store=basic", "--disable-background-networking", "--disable-sync", "--disable-features=Translate,MediaRouter,InfobarDetection", "--disable-infobars", "--noerrdialogs"]);
        run("x11vnc", "x11vnc", ["-display", display, "-rfbport", String(ports.vnc), "-localhost", "-nopw", "-forever", "-shared", "-noxdamage", "-quiet"]);
        run("websockify", "websockify", ["127.0.0.1:" + ports.ws, "127.0.0.1:" + ports.vnc]);
        if (!(await waitFor(() => portOpen(ports.ws), readyMs))) throw new Error("the screen sharing did not start");
        if (!(await waitFor(() => portOpen(ports.vnc), 5000))) throw new Error("the screen sharing did not start");
        st = { state: "running", since: Date.now(), error: "" }; lastSeen = Date.now();
      } catch (e) { console.error("browser start", e.message); st = { state: "off", since: Date.now(), error: String(e.message || e).slice(0, 120) }; await teardown(); }
      finally { starting = null; }
      return st;
    })();
  }
  async function teardown() {
    if (stopping) return stopping;
    return stopping = (async () => {
      const list = procs.slice().reverse(); procs = [];
      for (const c of list) { try { c.kill("SIGTERM"); } catch {} if (c._name === "Chromium") { await waitFor(async () => c._exited, 5000); } }      // Chromium gets time to save the login
      await sleep(50); for (const c of list) { try { if (!c._exited) c.kill("SIGKILL"); } catch {} }
      stopping = null;
    })();
  }
  async function stop() { if (starting) await starting; if (st.state !== "off") st = { state: "off", since: Date.now(), error: "" }; await teardown(); }
  const watch = () => { if (st.state === "running" && !conns && Date.now() - lastSeen > graceMs) stop(); };
  const status = () => ({ state: st.state, since: st.since, error: st.error, viewers: conns, version });

  /* ---------- HTTP ---------- */
  const send = (res, code, body, type = "application/json") => { res.writeHead(code, { "content-type": type, "cache-control": "no-store" }); res.end(typeof body === "string" ? body : JSON.stringify(body)); };
  const same = req => { const x = Buffer.from(String(req.headers["x-key"] || "")), y = Buffer.from(key); return x.length === y.length && crypto.timingSafeEqual(x, y); };
  const PUB = path.join(__dirname, "public"), TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".webmanifest": "application/manifest+json", ".json": "application/json", ".ico": "image/x-icon" };
  const file = (res, f) => fs.readFile(f, (e, d) => { if (e) return send(res, 404, { message: "Not found." }); res.writeHead(200, { "content-type": TYPES[path.extname(f)] || "application/octet-stream", "cache-control": "no-cache" }); res.end(d); });
  const server = http.createServer(async (req, res) => {
    try {
      const p = new URL(req.url, "http://x").pathname;
      /* people reach these through Umbrel's own sign-in: no secrets in them */
      if (p === "/healthz") return send(res, 200, '{"ok":true}');
      if (p === "/api/version") return send(res, 200, versionInfo.info());
      if (p === "/api/status") return send(res, 200, status());
      /* BDS only, with the key */
      if (p === "/view" || p === "/open" || p === "/ping" || p === "/close" || p === "/state" || p.startsWith("/novnc/")) {
        if (!same(req)) return send(res, 401, { message: "No." });
        if (p === "/view") return file(res, path.join(PUB, "viewer.html"));
        if (p.startsWith("/novnc/")) { const f = path.normalize(path.join(novncDir, p.slice(6))); return f.startsWith(novncDir + path.sep) ? file(res, f) : send(res, 404, { message: "Not found." }); }
        if (p === "/state") return send(res, 200, status());
        lastSeen = Date.now();
        if (p === "/open") { if (st.state !== "running") start().catch(() => {}); return send(res, 200, status()); }
        if (p === "/close") { await stop(); return send(res, 200, status()); }
        return send(res, 200, status());      // /ping
      }
      const f = path.join(PUB, p === "/" ? "index.html" : path.basename(p));
      if (req.method !== "GET" || path.basename(p) === "viewer.html") return send(res, 404, { message: "Not found." });
      return file(res, f);
    } catch (e) { send(res, 500, { message: String(e.message || e).slice(0, 120) }); }
  });
  /* the screen's own WebSocket: bytes are passed straight through to websockify */
  server.on("upgrade", (req, socket) => {
    const p = new URL(req.url, "http://x").pathname;
    if (p !== "/websockify" || !same(req) || st.state !== "running") { socket.end("HTTP/1.1 403 Forbidden\r\n\r\n"); return; }
    const up = net.connect(ports.ws, "127.0.0.1"); conns++; lastSeen = Date.now(); let done = false;
    const end = () => { if (done) return; done = true; conns--; lastSeen = Date.now(); socket.destroy(); up.destroy(); };
    up.on("connect", () => { up.write(req.method + " /" + " HTTP/1.1\r\n" + Object.entries(req.headers).filter(([k]) => k !== "x-key").map(([k, v]) => k + ": " + v).join("\r\n") + "\r\n\r\n"); socket.pipe(up); up.pipe(socket); });
    up.on("error", end); up.on("close", end); socket.on("error", end); socket.on("close", end);
  });
  let t1 = null, t2 = null;
  const boot = () => { announce(); t1 = setInterval(announce, 15000); t2 = setInterval(watch, tickMs); for (const t of [t1, t2]) if (t.unref) t.unref(); };
  const close = async () => { clearInterval(t1); clearInterval(t2); await stop(); server.close(); server.closeAllConnections(); };
  return { server, key, announce, boot, close, status, start, stop, _watch: watch };
};

if (require.main === module) {
  const g = module.exports({ dataDir: process.env.DATA_DIR || "/data", bdsDir: process.env.BDS_DIR || "/bds", apiUrl: process.env.API_URL || "http://joolay-bds-whatsapp-web_web_1:" + (process.env.PORT || 3951) });
  g.server.listen(Number(process.env.PORT || 3951), () => { console.log("BDS WhatsApp Web running (the browser starts only when someone opens it)"); g.boot(); });
  for (const sg of ["SIGTERM", "SIGINT"]) process.on(sg, async () => { await g.close(); process.exit(0); });
}
