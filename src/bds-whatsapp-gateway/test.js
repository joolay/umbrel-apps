"use strict";
// node test.js: the Gateway against a stand-in Baileys, driven by BDS's own WhatsApp code (src/bds-database). Nothing is sent to WhatsApp.
const assert = require("assert"), fs = require("fs"), os = require("os"), path = require("path"), EE = require("events");
const wire = require("./wire"), makeGateway = require("./server");
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (f, what, ms = 6000) => { const t = Date.now(); while (!await f()) { if (Date.now() - t > ms) throw new Error("timed out: " + what); await sleep(25); } };

function fakeBaileys(log) {
  const L = {
    socks: [], sent: [], rejected: [],
    useMultiFileAuthState: async d => { fs.mkdirSync(d, { recursive: true }); const f = path.join(d, "creds.json"); if (!fs.existsSync(f)) fs.writeFileSync(f, "new"); return { state: { creds: {}, keys: {} }, saveCreds() {} }; },
    makeCacheableSignalKeyStore: k => k,
    DisconnectReason: { loggedOut: 401, connectionReplaced: 440 },
    downloadMediaMessage: async m => { assert.ok(Buffer.isBuffer(m.message.imageMessage.mediaKey), "media key arrives as bytes"); return Buffer.from("PICTURE"); },
    makeWASocket: () => {
      const s = { ev: new EE(), user: { id: "27821110000:5@s.whatsapp.net", name: "Berea Dental" }, ended: false,
        sendMessage: async (jid, c) => { L.sent.push([jid, c]); const id = "GW" + String(L.sent.length).padStart(4, "0"), r = { key: { id, remoteJid: jid, fromMe: true }, message: c.text ? { conversation: c.text } : {} }; s.ev.emit("messages.upsert", { type: "append", messages: [{ ...r, messageTimestamp: { low: Math.floor(Date.now() / 1000), high: 0, unsigned: true } }] }); await sleep(600); return r; },
        rejectCall: async (id, from) => { L.rejected.push([id, from]); }, onWhatsApp: async n => [{ exists: true, jid: n + "@s.whatsapp.net" }], readMessages: async () => {}, profilePictureUrl: async () => null, end() { s.ended = true; log.push("gateway link ended"); }, logout: async () => { s.ended = true; } };
      L.socks.push(s); log.push("gateway link made"); setTimeout(() => s.ev.emit("connection.update", { connection: "open" }), 30); return s;
    },
  };
  return L;
}

(async () => {
  const same = f => fs.readFileSync(path.join(__dirname, f), "utf8").split("\n").filter(l => !l.startsWith("//")).join("\n");
  assert.strictEqual(same("wire.js"), same("../bds-database/wire.js"), "wire.js is the same in both apps");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gw-")), gwDir = path.join(root, "gw"), bdsDir = path.join(root, "bds"), log = [];
  fs.mkdirSync(bdsDir, { recursive: true });
  // BDS already linked by itself
  fs.writeFileSync(path.join(bdsDir, "whatsapp.json"), JSON.stringify({ enabled: true, allowed: [] }));
  fs.mkdirSync(path.join(bdsDir, "whatsapp-auth")); fs.writeFileSync(path.join(bdsDir, "whatsapp-auth", "creds.json"), "bds-session");
  const own = fakeBaileys([]); own.makeWASocket = () => { const s = { ev: new EE(), user: { id: "27821110000@s.whatsapp.net" }, end() { log.push("own link ended"); }, logout: async () => {} }; log.push("own link made"); setTimeout(() => s.ev.emit("connection.update", { connection: "open" }), 30); return s; };
  const wa = require("../bds-database/whatsapp")({ dataDir: bdsDir });
  wa._inject({ qr: async () => "", logger: {}, lib: own, settleMs: 20, gateway: { gapMs: 30, errorMs: 50 } });
  wa.boot(); await until(() => wa.status().state === "connected", "own link");

  const port = 39500 + Math.floor(Math.random() * 400), lib = fakeBaileys(log);
  const opts = { dataDir: gwDir, bdsDir, lib, logger: {}, apiUrl: "http://127.0.0.1:" + port, retryMs: 100, settleMs: 20, waitMs: 500 };
  let g = makeGateway(opts); await new Promise(r => g.api.listen(port, r)); g.boot();
  assert.strictEqual((await fetch(`http://127.0.0.1:${port}/poll`)).status, 401, "no key, no access");

  // the move: own link stops first, the session is copied, BDS connects through the Gateway
  assert.strictEqual(await wa.moveToGateway(), true);
  await until(() => wa.status().state === "connected" && wa.status().gateway.using, "gateway link");
  assert.ok(log.indexOf("own link ended") >= 0 && log.indexOf("own link ended") < log.indexOf("gateway link made"), "never two links: " + log);
  assert.strictEqual(fs.readFileSync(path.join(gwDir, "whatsapp-auth", "creds.json"), "utf8"), "bds-session", "no new QR code");
  assert.ok(!fs.existsSync(path.join(bdsDir, "whatsapp-auth", "creds.json")) || fs.readFileSync(path.join(bdsDir, "whatsapp-auth", "creds.json"), "utf8") !== "bds-session");
  assert.strictEqual(wa.status().number, "27821110000");

  // messages both ways, a picture, and voice
  let s = lib.socks[lib.socks.length - 1];
  s.ev.emit("messages.upsert", { type: "notify", messages: [{ key: { remoteJid: "27821234567@s.whatsapp.net", id: "IN000001" }, message: { conversation: "Hello" }, messageTimestamp: 1790000000 }, { key: { remoteJid: "27821234567@s.whatsapp.net", id: "IMG00001" }, message: { imageMessage: { mimetype: "image/jpeg", mediaKey: Buffer.from("k") } }, messageTimestamp: 1790000001 }] });
  await until(() => wa.thread("0821234567").messages.some(m => m.id === "IMG00001" && m.f), "incoming message and picture");
  const r = await wa.sendText("0821234567", "Your appointment is at 10", { id: "u1", name: "Rec" });
  await sleep(200); const mine = wa.thread("0821234567").messages.filter(m => m.id === r.message.id); assert.strictEqual(mine.length, 1, "not doubled"); assert.strictEqual(mine[0].byName, "Rec", "who sent it is kept");
  assert.ok(wire.unpack(wire.pack({ audio: Buffer.from("abc") })).audio.equals(Buffer.from("abc")));

  // calls: declined, one reply an hour, and the reply shows in BDS
  const before = lib.sent.length;
  s.ev.emit("call", [{ id: "C1", from: "27821234567@s.whatsapp.net", status: "offer" }]); await until(() => lib.sent.length === before + 1, "reply");
  s.ev.emit("call", [{ id: "C2", from: "27821234567@s.whatsapp.net", status: "offer" }, { id: "C2", from: "27821234567@s.whatsapp.net", status: "terminate" }]); await sleep(100);
  s.ev.emit("call", [{ id: "C3", from: "27829999999@s.whatsapp.net", status: "offer", isGroup: true }, { id: "C4", from: "27828888888@s.whatsapp.net", status: "offer", offline: true }]); await sleep(100);
  assert.deepStrictEqual(lib.rejected.map(x => x[0]), ["C1", "C2", "C3", "C4"]); assert.strictEqual(lib.sent.length, before + 1, "one reply only"); assert.strictEqual(lib.sent[before][1].text, g.link.REPLY);
  await until(() => wa.thread("0821234567").messages.some(m => m.t === g.link.REPLY), "reply in BDS");

  // a message that arrives while BDS is away is kept, also across a Gateway restart
  g.close(); await sleep(100);
  g = makeGateway(opts); await new Promise(rs => g.api.listen(port, rs)); g.boot();
  await until(() => lib.socks.length >= 2 && wa.status().state === "connected", "back after a Gateway restart", 10000);
  s = lib.socks[lib.socks.length - 1];
  s.ev.emit("messages.upsert", { type: "notify", messages: [{ key: { remoteJid: "27821234567@s.whatsapp.net", id: "IN000002" }, message: { conversation: "After restart" }, messageTimestamp: 1790000100 }] });
  await until(() => wa.thread("0821234567").messages.some(m => m.id === "IN000002"), "events still arrive");

  // and the way back
  const n = log.length; await wa.useGateway(false); await until(() => wa.status().state === "connected" && !wa.status().gateway.using, "own link again");
  assert.ok(log.slice(n).indexOf("gateway link ended") < log.slice(n).indexOf("own link made"), "never two links on the way back: " + log.slice(n));
  assert.strictEqual(fs.readFileSync(path.join(bdsDir, "whatsapp-auth", "creds.json"), "utf8"), "bds-session");
  assert.strictEqual(await wa.moveToGateway(), false, "stays on the built-in link until asked");

  wa.flush(); g.close(); fs.rmSync(root, { recursive: true, force: true });
  console.log("gateway tests passed"); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
