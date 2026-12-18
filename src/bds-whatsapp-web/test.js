"use strict";
// node test.js: the supervisor with stand-in programs (nothing real is started).
const assert = require("assert"), fs = require("fs"), os = require("os"), path = require("path"), net = require("net"), http = require("http"), EE = require("events");
const sleep = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bwa-")), bds = path.join(dir, "bds"), data = path.join(dir, "data"); fs.mkdirSync(bds);
  const ports = { vnc: 25900 + Math.floor(Math.random() * 500), ws: 26500 + Math.floor(Math.random() * 500) }, started = [], stopped = [], servers = {}, made = [];
  const listen = (name, port, onConn) => { const s = net.createServer(onConn || (c => c.on("data", () => {}))); s.listen(port, "127.0.0.1"); servers[name] = s; };
  const fake = (cmd, args) => { const c = new EE(); c.exitCode = null; c._cmd = cmd; made.push(c); started.push([cmd, args]);
    if (cmd === "x11vnc") listen("vnc", ports.vnc); if (cmd === "websockify") listen("ws", ports.ws, s => { s.on("data", d => { s.write("HTTP/1.1 101 Switching Protocols\r\n\r\nGOT:" + d.toString().split("\r\n")[0]); }); });
    c.kill = sig => { if (c.exitCode !== null) return; c.exitCode = 0; stopped.push([cmd, sig]); if (servers[cmd === "x11vnc" ? "vnc" : "ws"] && (cmd === "x11vnc" || cmd === "websockify")) { servers[cmd === "x11vnc" ? "vnc" : "ws"].close(); } setTimeout(() => c.emit("exit"), 5); }; return c; };
  const g = require("./server")({ dataDir: data, bdsDir: bds, apiUrl: "http://joolay-bds-whatsapp-web_web_1:3951", spawnImpl: fake, graceMs: 300, tickMs: 50, ports, screenReady: () => true, readyMs: 3000, novncDir: path.join(dir, "novnc") });
  fs.mkdirSync(path.join(dir, "novnc")); fs.writeFileSync(path.join(dir, "novnc", "vnc.html"), "<html>novnc</html>"); fs.writeFileSync(path.join(dir, "secret.txt"), "no");
  await new Promise(r => g.server.listen(0, r)); const port = g.server.address().port; g.boot();
  const call = (m, p, key) => new Promise(ok => { const r = http.request({ port, path: p, method: m, headers: key === false ? {} : { "x-key": g.key } }, res => { let t = ""; res.on("data", d => t += d); res.on("end", () => ok({ s: res.statusCode, t })); }); r.end(); });

  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(bds, "whatsapp-browser.json"), "utf8")), { url: "http://joolay-bds-whatsapp-web_web_1:3951", key: g.key }, "BDS is told where the browser is");
  assert.strictEqual((await call("GET", "/api/status", false)).s, 200); assert.strictEqual(JSON.parse((await call("GET", "/api/status", false)).t).state, "off", "nothing runs until opened");
  for (const [m, p] of [["POST", "/open"], ["POST", "/ping"], ["POST", "/close"], ["GET", "/view"], ["GET", "/state"], ["GET", "/novnc/vnc.html"]]) assert.strictEqual((await call(m, p, false)).s, 401, p + " needs the key");
  assert.strictEqual((await call("GET", "/viewer.html", false)).s, 404, "the viewer is not public");
  assert.ok(!fs.existsSync("/nonexistent") && started.length === 0);

  assert.strictEqual((await call("POST", "/open")).s, 200); for (let i = 0; i < 60 && JSON.parse((await call("GET", "/state")).t).state !== "running"; i++) await sleep(50);
  assert.strictEqual(JSON.parse((await call("GET", "/state")).t).state, "running");
  const cmds = started.map(x => x[0]); assert.deepStrictEqual(cmds, ["Xvfb", "chromium", "x11vnc", "websockify"], "the stack starts in order");
  const ch = started.find(x => x[0] === "chromium")[1]; assert.ok(ch.includes("--app=https://web.whatsapp.com/") && ch.some(a => a.startsWith("--user-data-dir=" + path.join(data, "profile"))), "WhatsApp Web only, login kept in the profile");
  assert.ok((await call("GET", "/view")).t.includes("WhatsApp Web"), "the viewer page"); assert.strictEqual((await call("GET", "/novnc/vnc.html")).t, "<html>novnc</html>"); assert.strictEqual((await call("GET", "/novnc/..%2fsecret.txt")).s, 404);
  assert.strictEqual((await call("GET", "/novnc/../secret.txt")).s, 404);

  // the screen's WebSocket is passed on to websockify, with the key and without it refused
  const ws = key => new Promise(ok => { const s = net.connect(port, "127.0.0.1"); let t = ""; s.on("data", d => t += d); s.on("close", () => ok(t)); s.write("GET /websockify HTTP/1.1\r\nhost: x\r\nupgrade: websocket\r\nconnection: Upgrade\r\n" + (key ? "x-key: " + g.key + "\r\n" : "") + "\r\n"); setTimeout(() => s.destroy(), 400); });
  assert.ok((await ws(false)).startsWith("HTTP/1.1 403"), "no key, no screen"); const w = await ws(true); assert.ok(w.includes("GOT:GET / HTTP/1.1") && !w.includes(g.key), "passed through to websockify");

  // somebody keeps it open with pings; when they stop it shuts down, Chromium first
  for (let i = 0; i < 6; i++) { await call("POST", "/ping"); await sleep(100); } assert.strictEqual(JSON.parse((await call("GET", "/state")).t).state, "running", "kept open while pinged");
  for (let i = 0; i < 60 && JSON.parse((await call("GET", "/state")).t).state !== "off"; i++) await sleep(50);
  assert.strictEqual(JSON.parse((await call("GET", "/state")).t).state, "off", "stops after the last viewer has gone"); await sleep(150);
  assert.strictEqual(stopped[0][0], "websockify"); assert.ok(stopped.some(x => x[0] === "chromium" && x[1] === "SIGTERM"), "Chromium is asked to quit so it saves the login"); assert.strictEqual(stopped.filter(x => x[1] === "SIGKILL").length, 0);

  // open again, then close on request
  started.length = 0; await call("POST", "/open"); for (let i = 0; i < 60 && JSON.parse((await call("GET", "/state")).t).state !== "running"; i++) await sleep(50);
  assert.strictEqual(started.length, 4, "starts again"); await call("POST", "/close"); assert.strictEqual(JSON.parse((await call("GET", "/state")).t).state, "off");

  // a program that dies by itself takes the stack down, and the next open starts it again
  started.length = 0; await call("POST", "/open"); for (let i = 0; i < 60 && JSON.parse((await call("GET", "/state")).t).state !== "running"; i++) await sleep(50);
  const chromium = made.filter(c => c._cmd === "chromium").pop(); chromium.exitCode = 1; chromium.emit("exit"); await sleep(300);
  const dead = JSON.parse((await call("GET", "/state")).t); assert.strictEqual(dead.state, "off"); assert.ok(/chromium|Chromium/.test(dead.error), "says what stopped");
  started.length = 0; await call("POST", "/open"); for (let i = 0; i < 60 && JSON.parse((await call("GET", "/state")).t).state !== "running"; i++) await sleep(50);
  assert.strictEqual(started.length, 4, "the next open starts everything again");
  await g.close(); fs.rmSync(dir, { recursive: true, force: true }); console.log("whatsapp web tests passed"); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
