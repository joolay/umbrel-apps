"use strict";
// node test-whatsapp-lid.js: WhatsApp's hidden ids (@lid) and re-sends, against a fake Baileys (nothing is sent to WhatsApp).
const assert = require("assert"), fs = require("fs"), os = require("os"), path = require("path"), EE = require("events");
(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "walid-"));
  fs.writeFileSync(path.join(dir, "whatsapp.json"), JSON.stringify({ enabled: true, allowed: [] }));
  let sk, cfg;
  const wa = require("./whatsapp")({ dataDir: dir });
  wa._inject({ qr: async () => "", logger: { level: "silent", child() { return this; }, trace() {}, debug() {}, info() {}, warn() {}, error() {}, fatal() {} }, lib: {
    useMultiFileAuthState: async d => { fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, "creds.json"), "{}"); return { state: { creds: {}, keys: {} }, saveCreds() {} }; },
    makeCacheableSignalKeyStore: k => ({ cached: k }),
    DisconnectReason: { loggedOut: 401, connectionReplaced: 440 },
    makeWASocket: c => { cfg = c; sk = { ev: new EE(), user: { id: "27821110000:5@s.whatsapp.net" }, signalRepository: { lidMapping: { getPNForLID: async l => l === "111222333444555@lid" ? "27824445555@s.whatsapp.net" : null } },
      sendMessage: async () => ({ key: { id: "OUT1" } }), onWhatsApp: async n => [{ exists: true, jid: n + "@s.whatsapp.net" }], end() {} }; return sk; } } });
  await wa.start(); sk.ev.emit("connection.update", { connection: "open" });
  assert.ok(cfg.auth.keys.cached, "signal keys go through Baileys' cache");
  const tick = () => new Promise(r => setTimeout(r, 20));

  // a message from a hidden id with no number attached lands under the number Baileys knows for it
  sk.ev.emit("messages.upsert", { type: "notify", messages: [{ key: { remoteJid: "111222333444555@lid", id: "L1" }, message: { conversation: "Hi from lid" }, pushName: "Pat" }] });
  await tick();
  assert.strictEqual(wa.thread("27824445555").messages[0].t, "Hi from lid");
  assert.ok(!wa.inbox().some(c => c.phone === "111222333444555"), "no chat under the hidden id's digits");

  // one Baileys cannot place yet is kept under the hidden id, then moved once WhatsApp sends the pair
  sk.ev.emit("messages.upsert", { type: "notify", messages: [{ key: { remoteJid: "999888777666555@lid", id: "L2" }, message: { conversation: "Unknown yet" } }] });
  await tick();
  assert.ok(wa.inbox().some(c => c.phone === "999888777666555"));
  sk.ev.emit("lid-mapping.update", { lid: "999888777666555@lid", pn: "27831234567@s.whatsapp.net" });
  assert.ok(!wa.inbox().some(c => c.phone === "999888777666555"), "moved off the hidden id");
  assert.strictEqual(wa.thread("27831234567").messages[0].t, "Unknown yet");
  assert.strictEqual(wa._merge("27831234567", "27000000000", "x"), false, "a chat under a real number is never moved");

  // WhatsApp asks for a sent message again: getMessage gives it back
  const r = await wa.sendText("0821234567", "Your appointment is at 10:00", { id: "u1", name: "Rec" });
  assert.deepStrictEqual(await cfg.getMessage({ id: r.message.id }), { conversation: "Your appointment is at 10:00" });
  assert.strictEqual(await cfg.getMessage({ id: "nope" }), undefined);

  wa.flush(); fs.rmSync(dir, { recursive: true, force: true });
  console.log("whatsapp lid tests passed");
})().catch(e => { console.error(e); process.exit(1); });
