"use strict";
/* Web push notifications for BDS (owner, 08/12/2026): a notification and the count on the app icon when something happens while BDS is not on screen.
   Standard web push, done with Node's own crypto (no extra package): a VAPID key pair made once and kept in <data>/push.json, and every message
   encrypted for the device it goes to (RFC 8291, aes128gcm). Each device that switches notifications on (Settings > Notifications) is kept here with
   its owner's account id and the kinds it wants. Devices the push service no longer knows (404/410) are dropped.
   Kinds are listed in KINDS; a new kind is one more entry there and one notify() call where it happens.
   Content-free by design (POPIA): a notification says what happened and how many, never a patient's name or message text. */
const fs = require("fs"), path = require("path"), crypto = require("crypto");

const KINDS = { whatsapp: "New WhatsApp messages", present: "Patient marked present", update: "WhatsApp library updates (admins only)" };
const b64u = b => Buffer.from(b).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = s => Buffer.from(String(s || "").replace(/-/g, "+").replace(/_/g, "/"), "base64");

module.exports = function push({ dataDir, fetchImpl, subject } = {}) {
  const FILE = path.join(dataDir, "push.json"), doFetch = fetchImpl || ((...a) => fetch(...a));
  let db = null;
  const load = () => {
    if (db) return db;
    try { db = JSON.parse(fs.readFileSync(FILE, "utf8")); } catch { db = {}; }
    if (!db.pub || !db.priv) {
      const k = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
      const j = k.publicKey.export({ format: "jwk" }); db.pub = b64u(Buffer.concat([Buffer.from([4]), unb64u(j.x), unb64u(j.y)]));      // raw uncompressed point, as browsers want it
      db.priv = k.privateKey.export({ format: "pem", type: "pkcs8" }); db.subs = db.subs || []; save();
    }
    db.subs = Array.isArray(db.subs) ? db.subs : []; return db;
  };
  const save = () => { try { fs.writeFileSync(FILE, JSON.stringify(db), { mode: 0o600 }); } catch (e) { console.error("push save", e.message); } };

  function vapid(endpoint) {      // the push service checks this signed note that the message comes from this server's key
    const aud = new URL(endpoint).origin, now = Math.floor(Date.now() / 1000);
    const head = b64u(JSON.stringify({ typ: "JWT", alg: "ES256" })), body = b64u(JSON.stringify({ aud, exp: now + 12 * 3600, sub: subject || "mailto:bds@localhost" }));
    const sig = crypto.sign("sha256", Buffer.from(head + "." + body), { key: load().priv, dsaEncoding: "ieee-p1363" });
    return "vapid t=" + head + "." + body + "." + b64u(sig) + ", k=" + load().pub;
  }
  function encrypt(sub, text) {      // RFC 8291 / 8188: one aes128gcm record for the device's public key and auth secret
    const ua = unb64u(sub.keys.p256dh), auth = unb64u(sub.keys.auth);
    if (ua.length !== 65 || auth.length < 16) throw new Error("bad subscription keys");
    const e = crypto.createECDH("prime256v1"); e.generateKeys(); const as = e.getPublicKey(), shared = e.computeSecret(ua), salt = crypto.randomBytes(16);
    const ikm = Buffer.from(crypto.hkdfSync("sha256", shared, auth, Buffer.concat([Buffer.from("WebPush: info\0"), ua, as]), 32));
    const cek = Buffer.from(crypto.hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16)), nonce = Buffer.from(crypto.hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
    const c = crypto.createCipheriv("aes-128-gcm", cek, nonce), ct = Buffer.concat([c.update(Buffer.concat([Buffer.from(text), Buffer.from([2])])), c.final(), c.getAuthTag()]);
    const rs = Buffer.alloc(4); rs.writeUInt32BE(4096); return Buffer.concat([salt, rs, Buffer.from([as.length]), as, ct]);
  }
  async function sendOne(sub, payload, o = {}) {
    let r; try {
      r = await doFetch(sub.endpoint, { method: "POST", signal: AbortSignal.timeout(15000), body: encrypt(sub, JSON.stringify(payload)),
        headers: { authorization: vapid(sub.endpoint), ttl: String(o.ttl || 6 * 3600), "content-encoding": "aes128gcm", "content-type": "application/octet-stream", urgency: o.urgency || "normal", ...(o.topic ? { topic: o.topic } : {}) } });
    } catch (e) { return { ok: false, gone: false, error: String(e.message || e).slice(0, 120) }; }
    return { ok: r.status >= 200 && r.status < 300, gone: r.status === 404 || r.status === 410, status: r.status };
  }
  const okEndpoint = u => { try { const x = new URL(u); return x.protocol === "https:" && u.length < 1200; } catch { return false; } };

  function subscribe(user, b) {
    const d = load(), ep = String(b && b.endpoint || ""), keys = b && b.keys || {};
    if (!user || !user.id) throw Object.assign(new Error("Sign in first."), { status: 401 });
    if (!okEndpoint(ep) || typeof keys.p256dh !== "string" || typeof keys.auth !== "string" || unb64u(keys.p256dh).length !== 65 || unb64u(keys.auth).length < 16) throw Object.assign(new Error("This device's notification details look wrong."), { status: 400 });
    const kinds = {}; for (const k of Object.keys(KINDS)) kinds[k] = !(b.kinds && b.kinds[k] === false);
    d.subs = d.subs.filter(s => s.endpoint !== ep);
    d.subs.push({ id: crypto.randomBytes(8).toString("hex"), user: user.id, endpoint: ep, keys: { p256dh: keys.p256dh, auth: keys.auth }, kinds, device: String(b.device || "").slice(0, 80), at: Date.now() });
    if (d.subs.length > 200) d.subs.splice(0, d.subs.length - 200); save(); return { ok: true };
  }
  function unsubscribe(user, ep) { const d = load(), n = d.subs.length; d.subs = d.subs.filter(s => !(s.endpoint === ep && (!user || s.user === user.id))); if (d.subs.length !== n) save(); return { ok: true }; }
  function mine(user, ep) { const s = load().subs.find(x => x.endpoint === ep && user && x.user === user.id); return s ? { on: true, kinds: s.kinds, device: s.device } : { on: false }; }
  function setKinds(user, ep, kinds) { const s = load().subs.find(x => x.endpoint === ep && user && x.user === user.id); if (!s) return { on: false }; for (const k of Object.keys(KINDS)) if (kinds && typeof kinds[k] === "boolean") s.kinds[k] = kinds[k]; save(); return { on: true, kinds: s.kinds }; }
  const forget = userId => { const d = load(), n = d.subs.length; d.subs = d.subs.filter(s => s.user !== userId); if (d.subs.length !== n) save(); };

  /* send one kind of notification to every device that wants it whose owner passes who(userId); payload: { title, body, count, tag, view } */
  async function notify(kind, payload, who, o = {}) {
    const d = load(), list = d.subs.filter(s => s.kinds && s.kinds[kind] !== false && (!who || who(s.user))); let sent = 0, gone = 0;
    for (const s of list) { const r = await sendOne(s, Object.assign({ kind }, payload), Object.assign({ topic: kind }, o)); if (r.ok) sent++; if (r.gone) { gone++; d.subs = d.subs.filter(x => x !== s); } }
    if (gone) save(); return { sent, gone, devices: list.length };
  }
  async function test(user) { const d = load(), list = d.subs.filter(s => user && s.user === user.id); let sent = 0; for (const s of list) { const r = await sendOne(s, { kind: "test", title: "BDS Database", body: "Notifications work on this device.", tag: "bds-test" }, { ttl: 600 }); if (r.ok) sent++; else if (r.gone) d.subs = d.subs.filter(x => x !== s); } save(); return { sent, devices: list.length }; }

  return { key: () => load().pub, kinds: () => Object.assign({}, KINDS), subscribe, unsubscribe, mine, setKinds, forget, notify, test, _encrypt: encrypt, _vapid: vapid };
};
module.exports.KINDS = KINDS;
