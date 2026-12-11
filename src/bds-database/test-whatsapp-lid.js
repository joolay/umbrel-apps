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

  // one number shared by a family (owner, 11/12/2026): the list offers everyone, the automatic choice prefers a main member with that number, a staff pick stays
  const U = c => c.repeat(32), NUM = "27821112222";
  sk.ev.emit("messages.upsert", { type: "notify", messages: [{ key: { remoteJid: NUM + "@s.whatsapp.net", id: "F1" }, message: { conversation: "Test" }, pushName: "Dad" }] });
  wa.matchPatients([{ num: NUM, unid: U("A"), name: "Child Sample", adult: false, last: "2026-12-01" }]);
  assert.strictEqual(wa.patientOf(NUM), U("A")); assert.ok(wa.minorChat(NUM));
  wa.addCands(NUM, [{ unid: U("B"), name: "Main Sample", adult: true, main: true, own: false }, { unid: U("C"), name: "Sibling Sample", adult: false, own: false }]);
  assert.strictEqual(wa.patientOf(NUM), U("A"), "family without this number on file is offered, not chosen");
  let th = wa.thread(NUM); assert.deepStrictEqual(th.cands.map(x => x.unid), [U("A"), U("B"), U("C")]); assert.strictEqual(th.picked, false);
  wa.addCands(NUM, [{ unid: U("B"), name: "Main Sample", adult: true, main: true, own: true }]);
  assert.strictEqual(wa.patientOf(NUM), U("B"), "the main member with this number now wins the automatic choice"); assert.ok(!wa.minorChat(NUM));
  wa.choose(NUM, U("C")); th = wa.thread(NUM); assert.strictEqual(th.unid, U("C")); assert.strictEqual(th.picked, true);
  wa.matchPatients([{ num: NUM, unid: U("B"), name: "Main Sample", adult: true, main: true }]); assert.strictEqual(wa.patientOf(NUM), U("C"), "a staff pick is never replaced");
  assert.throws(() => wa.choose(NUM, U("D")), /not linked/);
  // a number linked to nobody: staff search for the patient; a child's number marked as the mother's, father's or guardian's
  const NB = "27825550000"; sk.ev.emit("messages.upsert", { type: "notify", messages: [{ key: { remoteJid: NB + "@s.whatsapp.net", id: "S1" }, message: { conversation: "Hello" }, pushName: "Mum" }] });
  assert.ok(!wa.thread(NB).unid); assert.throws(() => wa.choose(NB, U("F"), "", null), /not linked/, "only a patient the server found");
  wa.choose(NB, U("F"), "mother", { name: "Kid Sample", adult: false });
  let tb = wa.thread(NB, null, x => (x === U("F") ? "Kid Sample" : "")); assert.strictEqual(tb.name, "Mother of Kid Sample"); assert.strictEqual(tb.rel, "mother"); assert.ok(tb.picked);
  assert.strictEqual(wa.inbox(x => (x === U("F") ? "Kid Sample" : "")).find(c => c.phone === NB).name, "Mother of Kid Sample");
  wa.choose(NB, U("F"), "bogus"); assert.strictEqual(wa.thread(NB, null, x => (x === U("F") ? "Kid Sample" : "")).name, "Kid Sample", "an unknown relation is dropped");
  wa.choose(NB, U("F"), "guardian"); assert.strictEqual(wa.thread(NB, null, x => (x === U("F") ? "Kid Sample" : "")).name, "Guardian of Kid Sample");
  wa.matchPatients([{ num: "27829990000", unid: U("E"), name: "No chat" }]); assert.deepStrictEqual(wa.candidates("27829990000"), [], "lists only kept for numbers with a chat");

  wa.flush(); fs.rmSync(dir, { recursive: true, force: true });
  console.log("whatsapp lid tests passed");
})().catch(e => { console.error(e); process.exit(1); });
