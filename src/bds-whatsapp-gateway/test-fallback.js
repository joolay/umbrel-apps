"use strict";
// node test-fallback.js: the newest Baileys that cannot connect is replaced by the previous one, and only after five (here: very few) minutes with WhatsApp reachable.
const assert = require("assert"), fs = require("fs"), os = require("os"), path = require("path"), EE = require("events");
const sleep = ms => new Promise(r => setTimeout(r, ms));
const mkLib = (version, works) => ({ version, made: 0, load: async function () { const me = this; return {
  useMultiFileAuthState: async d => { fs.mkdirSync(d, { recursive: true }); if (!fs.existsSync(path.join(d, "creds.json"))) fs.writeFileSync(path.join(d, "creds.json"), "{}"); return { state: { creds: {}, keys: {} }, saveCreds() {} }; },
  DisconnectReason: { loggedOut: 401, connectionReplaced: 440 },
  makeWASocket: () => { me.made++; const ev = new EE(); if (works) setTimeout(() => ev.emit("connection.update", { connection: "open" }), 20); return { ev, user: { id: "1@s.whatsapp.net" }, end() {} }; } }; } });
(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gwfb-")), mk = (cur, prev, reach) => require("./link")({ dataDir: dir, bdsDir: dir, libs: { current: cur, previous: prev }, logger: { level: "silent", child() { return this; }, trace() {}, debug() {}, info() {}, warn() {}, error() {}, fatal() {} }, retryMs: 30, watchdogMs: 150, canReach: async () => reach.v });
  const reach = { v: false };
  let cur = mkLib("7.3.0", false), prev = mkLib("7.2.0", true), l = mk(cur, prev, reach); fs.mkdirSync(path.join(dir, "whatsapp-auth"), { recursive: true }); fs.writeFileSync(path.join(dir, "whatsapp-auth", "creds.json"), "{}");
  await l.start(); await sleep(400);
  assert.strictEqual(l.snapshot().lib.using, "current", "no internet is not Baileys' fault: it stays on the new one"); assert.notStrictEqual(l.snapshot().state, "connected");
  reach.v = true; await sleep(600);
  let s = l.snapshot(); assert.strictEqual(s.state, "connected", "the previous build connected"); assert.deepStrictEqual([s.lib.using, s.lib.version, s.lib.failed], ["previous", "7.2.0", "7.3.0"]); assert.ok(s.lib.at > 0);
  l.stop();
  // after a restart of the same image the build that failed is not tried again; a newer one is
  cur = mkLib("7.3.0", false); prev = mkLib("7.2.0", true); l = mk(cur, prev, reach); await l.start(); await sleep(150);
  assert.strictEqual(cur.made, 0, "the failed build is skipped"); assert.strictEqual(prev.made, 1); l.stop();
  cur = mkLib("7.3.1", true); prev = mkLib("7.3.0", true); l = mk(cur, prev, reach); await l.start(); await sleep(150);
  assert.strictEqual(l.snapshot().lib.using, "current", "a newer build is tried"); assert.strictEqual(l.snapshot().state, "connected"); l.stop();
  // a healthy new build is never switched away from
  fs.rmSync(path.join(dir, "gateway.json"), { force: true }); cur = mkLib("7.4.0", true); prev = mkLib("7.3.1", true); l = mk(cur, prev, reach); await l.start(); await sleep(400);
  assert.deepStrictEqual([l.snapshot().lib.using, l.snapshot().state], ["current", "connected"]); l.stop();
  fs.rmSync(dir, { recursive: true, force: true }); console.log("gateway fallback tests passed"); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
