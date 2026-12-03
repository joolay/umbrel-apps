// The app's own data: one JSON file in the data folder, written atomically. Personal fields are sealed with AES-256-GCM.
"use strict";
const crypto = require("crypto"), fs = require("fs"), path = require("path");

module.exports = function openStore(dir, seed) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "watch.json"), keyFile = path.join(dir, "secret.key");
  // Prefer Umbrel's per-app seed: then a copy of the data folder on its own cannot be read.
  let secret = seed || "";
  if (!secret) {
    try { secret = fs.readFileSync(keyFile, "utf8").trim(); } catch { /* first start */ }
    if (!secret) { secret = crypto.randomBytes(32).toString("hex"); fs.writeFileSync(keyFile, secret, { mode: 0o600 }); }
  }
  const sub = name => crypto.createHmac("sha256", secret).update("nw:" + name).digest();
  const encKey = sub("data"), macKey = sub("mac");
  const mac = s => crypto.createHmac("sha256", macKey).update(String(s)).digest("base64url");
  function seal(value) {
    const iv = crypto.randomBytes(12), c = crypto.createCipheriv("aes-256-gcm", encKey, iv);
    const out = Buffer.concat([c.update(JSON.stringify(value), "utf8"), c.final()]);
    return Buffer.concat([iv, c.getAuthTag(), out]).toString("base64");
  }
  function unseal(s) {
    const b = Buffer.from(String(s), "base64"), d = crypto.createDecipheriv("aes-256-gcm", encKey, b.subarray(0, 12));
    d.setAuthTag(b.subarray(12, 28));
    return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString("utf8"));
  }
  let db = null;
  try { db = JSON.parse(fs.readFileSync(file, "utf8")); } catch (e) { if (e.code !== "ENOENT") throw e; }
  if (db && db.check && db.check !== mac("check")) throw new Error("The data was sealed with a different key. Nothing was changed.");
  db = db || { check: mac("check"), settings: { party: { name: "", contact: "", address: "" }, streets: [] }, users: [], reports: [] };
  const save = () => { const tmp = file + ".tmp"; fs.writeFileSync(tmp, JSON.stringify(db), { mode: 0o600 }); fs.renameSync(tmp, file); };
  db.prefills = db.prefills || []; db.invites = db.invites || []; db.blocklist = db.blocklist || [];
  db.demo = db.demo || { users: [], reports: [], invites: [], streets: [] };
  db.demo.blocklist = db.demo.blocklist || []; db.demo.prefills = db.demo.prefills || [];
  save();
  return { db, save, seal, unseal, mac };
};
