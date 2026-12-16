"use strict";
// DS Viewer sync hub. Every practice PC keeps a full copy of the DS Viewer records; this is where they meet.
//  - A PC sends its changes (push), asks what is new (pull), and keeps one request open to hear about news at once (wait).
//  - Each change says how much of the hub's history the PC had seen when it was made. A field that another PC changed after that point is a conflict:
//    the newest value is used, the other one is kept in the history and listed for the owner. Nothing is ever thrown away.
//  - Files are named by their SHA-256. JPEG images are wrapped as DICOM and live in Orthanc only; they are read back and checked before the hub drops its own copy.
const fs = require("fs"), path = require("path"), crypto = require("crypto"), https = require("https");
const { DatabaseSync } = require("node:sqlite");
const wrap = require("./dicomwrap"), selfCert = require("./selfcert"), makeEdit = require("./edit"), names = require("./namematch");
const FIELDS = {
  patient: { PatientNo: "s", FirstName: "s", LastName: "s", PComments: "s", PinYin: "s", PCreatedOn: "s", Deleted: "n", Archived: "n", ArchivedIn: "s" },
  study: { PatientUid: "u", StudyDate: "s", SAlignment: "n", SDescription: "s", SComments: "s", Deleted: "n" },
  image: { PatientUid: "u", StudyUid: "u", IArrayPos: "n", AcquireMode: "n", ImageType: "n", bRecording: "n", TLocation: "s", ImageDate: "s", IComments: "s", File: "f", Wav: "f", Deleted: "n" },
};
const UID = /^[0-9a-f]{32}$/, FILE = /^[0-9a-f]{64}\.[a-z0-9]{2,4}$/;
const bad = (msg, status = 400) => Object.assign(new Error(msg), { status, expose: true });
const sha = b => crypto.createHash("sha256").update(b).digest("hex");

module.exports = function makeSync({ dataDir, orthanc, log = () => {}, now = () => Date.now(), maxFile = 4 * 2 ** 30, keepDays = +(process.env.ARCHIVE_KEEP_DAYS || 30) }) {
  const dir = path.join(dataDir, "sync"), filesDir = path.join(dir, "files"), tmpDir = path.join(dir, "tmp");
  fs.mkdirSync(filesDir, { recursive: true }); fs.rmSync(tmpDir, { recursive: true, force: true }); fs.mkdirSync(tmpDir, { recursive: true });
  // the database is checked at every start; a damaged one is set aside and the newest good backup takes over (the PCs then send what is newer)
  const dbFile = path.join(dir, "sync.db"), backDir = path.join(dir, "backups"), badDir = path.join(dir, "damaged");
  const backups = () => fs.existsSync(backDir) ? fs.readdirSync(backDir).filter(n => /^sync-\d{8}\.db$/.test(n)).sort().reverse() : [];
  const sound = d => Object.values(d.prepare("PRAGMA quick_check").get())[0] === "ok";
  const soundFile = f => { let d; try { d = new DatabaseSync(f, { readOnly: true }); return sound(d) && !!d.prepare("SELECT 1 FROM sqlite_master WHERE name='rec'").get(); } catch { return false; } finally { if (d) d.close(); } };
  function openSafe() {
    const d = new DatabaseSync(dbFile); try { if (sound(d)) return d; } catch (e) { if (!/malformed|not a database/.test(e.message)) { d.close(); throw e; } } d.close();
    const good = backups().find(n => soundFile(path.join(backDir, n))), aside = path.join(badDir, "database-" + now()); fs.mkdirSync(aside, { recursive: true });
    for (const x of ["", "-wal", "-shm"]) if (fs.existsSync(dbFile + x)) fs.renameSync(dbFile + x, path.join(aside, "sync.db" + x));
    if (!good) throw new Error("The sync database is damaged and has no good backup. It was set aside in " + aside + "; after a restart the PCs must be linked again, and they fill it.");
    fs.copyFileSync(path.join(backDir, good), dbFile); log("sync", "The sync database was damaged; the backup " + good + " took over"); return new DatabaseSync(dbFile);
  }
  const db = openSafe();
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS device(id TEXT PRIMARY KEY, name TEXT, keyhash TEXT UNIQUE, created INTEGER, lastSeen INTEGER, pulled INTEGER DEFAULT 0, given INTEGER DEFAULT 0, revoked INTEGER DEFAULT 0, status TEXT);
    CREATE TABLE IF NOT EXISTS rec(uid TEXT PRIMARY KEY, kind TEXT NOT NULL, seq INTEGER NOT NULL, patientUid TEXT, studyUid TEXT, deleted INTEGER DEFAULT 0, fields TEXT NOT NULL, vers TEXT NOT NULL);
    CREATE UNIQUE INDEX IF NOT EXISTS recSeq ON rec(seq); CREATE INDEX IF NOT EXISTS recPatient ON rec(patientUid); CREATE INDEX IF NOT EXISTS recStudy ON rec(studyUid);
    CREATE TABLE IF NOT EXISTS applied(id TEXT PRIMARY KEY, at INTEGER);
    CREATE TABLE IF NOT EXISTS history(n INTEGER PRIMARY KEY AUTOINCREMENT, uid TEXT, field TEXT, value TEXT, device TEXT, at INTEGER, seq INTEGER, used INTEGER);
    CREATE INDEX IF NOT EXISTS historyUid ON history(uid);
    CREATE TABLE IF NOT EXISTS conflict(n INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT, kind TEXT, uid TEXT, field TEXT, kept TEXT, other TEXT, device TEXT, otherDevice TEXT, at INTEGER, done INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS file(name TEXT PRIMARY KEY, size INTEGER, local INTEGER DEFAULT 1, instance TEXT, offset INTEGER, checked INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS damage(name TEXT PRIMARY KEY, at INTEGER, fixed INTEGER);
    CREATE TABLE IF NOT EXISTS merged(n INTEGER PRIMARY KEY AUTOINCREMENT, src TEXT, dst TEXT, moved TEXT, at INTEGER, undone INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS stored(name TEXT PRIMARY KEY, archive TEXT, at INTEGER, done INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS dicom(image TEXT PRIMARY KEY, instance TEXT, sig TEXT, note TEXT);
    CREATE TABLE IF NOT EXISTS knew(uid TEXT, device TEXT, PRIMARY KEY(uid,device)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS edit(image TEXT PRIMARY KEY, original TEXT NOT NULL, current TEXT NOT NULL, ops TEXT, sizes TEXT);
    CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT);`);
  const q = {}; const P = sql => q[sql] || (q[sql] = db.prepare(sql));
  let seq = P("SELECT COALESCE(MAX(seq),0) s FROM rec").get().s;
  const tx = fn => { const s0 = seq; db.exec("BEGIN IMMEDIATE"); try { const r = fn(); db.exec("COMMIT"); return r; } catch (e) { db.exec("ROLLBACK"); seq = s0; throw e; } };
  const load = uid => { const r = P("SELECT * FROM rec WHERE uid=?").get(uid); return r ? { uid, kind: r.kind, seq: r.seq, fields: JSON.parse(r.fields), vers: JSON.parse(r.vers) } : null; };
  const save = r => { r.seq = ++seq; P("INSERT INTO rec(uid,kind,seq,patientUid,studyUid,deleted,fields,vers) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(uid) DO UPDATE SET seq=excluded.seq,patientUid=excluded.patientUid,studyUid=excluded.studyUid,deleted=excluded.deleted,fields=excluded.fields,vers=excluded.vers").run(r.uid, r.kind, r.seq, r.fields.PatientUid || null, r.fields.StudyUid || null, r.fields.Deleted ? 1 : 0, JSON.stringify(r.fields), JSON.stringify(r.vers)); if (!r.fields.Deleted) P("DELETE FROM knew WHERE uid=?").run(r.uid); };
  const flag = (type, r, field, kept, other, device, otherDevice) => P("INSERT INTO conflict(type,kind,uid,field,kept,other,device,otherDevice,at) VALUES(?,?,?,?,?,?,?,?,?)").run(type, r.kind, r.uid, field, kept == null ? null : String(kept), other == null ? null : String(other), device, otherDevice || null, now());

  function clean(c) {
    if (!c || !FIELDS[c.kind] || !UID.test(c.uid || "") || !UID.test(c.id || "") || typeof c.fields !== "object" || !c.fields) throw bad("bad change");
    const f = {};
    for (const [k, v] of Object.entries(c.fields)) {
      const t = FIELDS[c.kind][k]; if (!t) throw bad("unknown field " + k);
      if (v == null) f[k] = null; else if (t === "n") { if (!Number.isSafeInteger(+v)) throw bad("bad number in " + k); f[k] = +v; }
      else { const s = String(v); if (t === "u" && !UID.test(s)) throw bad("bad id in " + k); if (t === "f" && !FILE.test(s)) throw bad("bad file name"); if (s.length > 20000) throw bad(k + " is too long"); f[k] = s; }
    }
    return { id: c.id, kind: c.kind, uid: c.uid, fields: f, seen: Math.max(0, Math.min(seq, +c.seen || 0)), at: +c.at || 0, ats: c.ats && typeof c.ats === "object" ? c.ats : {} };
  }
  const changedByOthers = (r, device, seen) => Object.entries(r.vers).some(([k, v]) => k !== "Deleted" && v[0] > seen && v[1] !== device);
  const children = r => r.kind === "patient" ? P("SELECT uid FROM rec WHERE patientUid=? AND deleted=0").all(r.uid) : r.kind === "study" ? P("SELECT uid FROM rec WHERE studyUid=? AND deleted=0").all(r.uid) : [];
  function undelete(uid, device, why) { // somebody worked on it without knowing it had been deleted elsewhere: keep it and tell the owner
    const r = load(uid); if (!r || !r.fields.Deleted) return; const v = r.vers.Deleted || [0, "", 0]; r.fields.Deleted = 0; r.vers.Deleted = [seq + 1, "hub", now()]; save(r); flag("restored", r, "Deleted", 0, why, device, v[1]);
  }
  function applyOne(device, c) {
    if (P("SELECT 1 FROM applied WHERE id=?").get(c.id)) return; P("INSERT INTO applied(id,at) VALUES(?,?)").run(c.id, now());
    let r = load(c.uid); if (r && r.kind !== c.kind) throw bad("record type does not match"); if (!r) r = { uid: c.uid, kind: c.kind, fields: {}, vers: {} };
    const next = seq + 1, f = Object.assign({}, c.fields), when = k => Math.min(now(), +c.ats[k] || c.at); let touched = false;   // ats: when a PC offers its whole copy again, the real time of each value
    if (f.Deleted === 1 && !r.fields.Deleted && r.seq) {
      const why = changedByOthers(r, device, c.seen) || children(r).some(x => changedByOthers(load(x.uid), device, c.seen));
      if (why) { flag("delete", r, "Deleted", 0, 1, device, null); P("INSERT INTO history(uid,field,value,device,at,seq,used) VALUES(?,?,?,?,?,?,0)").run(r.uid, "Deleted", "1", device, c.at, next); delete f.Deleted; }
    }
    for (const [k, v] of Object.entries(f)) {
      const ver = r.vers[k], cur = r.fields[k]; let use = true;
      if (ver && ver[0] > c.seen && ver[1] !== device && cur !== v && !(k === "Deleted")) { use = when(k) >= ver[2]; flag("edit", r, k, use ? v : cur, use ? cur : v, use ? device : ver[1], use ? ver[1] : device); }
      P("INSERT INTO history(uid,field,value,device,at,seq,used) VALUES(?,?,?,?,?,?,?)").run(r.uid, k, v == null ? null : String(v), device, when(k), next, use ? 1 : 0);
      if (use) { r.fields[k] = v; r.vers[k] = [next, device, when(k)]; } if (k !== "Deleted") touched = true;
    }
    if (!("Deleted" in r.fields)) r.fields.Deleted = 0;
    const lateFor = x => x && x.fields.Deleted && x.vers.Deleted && x.vers.Deleted[1] !== device && x.vers.Deleted[0] > c.seen && !P("SELECT 1 FROM knew WHERE uid=? AND device=?").get(x.uid, device);
    save(r); if (c.fields.Deleted === 1 && r.fields.Deleted) P("INSERT OR IGNORE INTO knew(uid,device) VALUES(?,?)").run(r.uid, device);   // this PC knows about the deletion: what it offers for this record later is not new work
    // always a new number, so the sender gets the outcome back
    if (touched) {
      // new work on an archived patient brings the patient back (not when a PC merely offers its whole copy again)
      if (device !== "hub" && !Object.keys(c.ats).length) { const pu = r.kind === "patient" ? r.uid : r.fields.PatientUid, pa = pu && load(pu); if (pa && pa.fields.Archived) { pa.fields.Archived = 0; pa.vers.Archived = [seq + 1, "hub", now()]; save(pa); if (pa.uid === r.uid) r = pa; log("sync", "An archived patient came back because of new work"); } }
      if (lateFor(r)) undelete(r.uid, device, "changed on another PC");
      if (!r.fields.Deleted) for (const u of [r.fields.StudyUid, r.fields.PatientUid]) if (u && lateFor(load(u))) undelete(u, device, "new work was added on another PC");
    }
  }
  const waiters = new Set(); let feeding = null;
  const news = () => { for (const w of [...waiters]) w(); feedSoon(); };
  function push(device, body) {
    const list = (body.changes || []); if (!Array.isArray(list) || list.length > 500) throw bad("too many changes"); const shift = now() - (+body.now || now());
    tx(() => { for (const raw of list) { const c = clean(raw); c.at = Math.min(now(), (c.at || now()) + shift); applyOne(device, c); } }); // a PC with a wrong clock must not win every conflict
    if (list.length) news(); return { ok: true, last: seq };
  }
  function pull(device, since, limit = 500) {
    since = Math.max(0, +since || 0); const given = (P("SELECT given FROM device WHERE id=?").get(device) || { given: 0 }).given;
    if (since > seq || since > given) throw bad("this hub is older than the PC's copy", 409); // restored from a backup, or the PC was linked anew: it must offer everything again
    const rows = P("SELECT uid,kind,seq,fields,vers FROM rec WHERE seq>? ORDER BY seq LIMIT ?").all(since, Math.min(1000, limit));
    const last = rows.length ? rows[rows.length - 1].seq : since; P("UPDATE device SET lastSeen=?,pulled=?,given=? WHERE id=?").run(now(), since, last, device);
    return { records: rows.map(r => ({ uid: r.uid, kind: r.kind, seq: r.seq, fields: JSON.parse(r.fields), at: Object.fromEntries(Object.entries(JSON.parse(r.vers)).map(([k, v]) => [k, v[2]])) })), last, more: rows.length === Math.min(1000, limit) };
  }
  function wait(since, ms, res) {
    return new Promise(resolve => {
      if (seq > since) return resolve({ last: seq }); let t; const done = () => { clearTimeout(t); waiters.delete(done); resolve({ last: seq }); };
      t = setTimeout(done, ms); waiters.add(done); if (res) res.on("close", done);
    });
  }

  // ---- files ----
  const local = n => path.join(filesDir, n.slice(0, 2), n);
  const fileRow = n => P("SELECT * FROM file WHERE name=?").get(n);
  async function putFile(name, stream) {
    const tmp = path.join(tmpDir, crypto.randomBytes(8).toString("hex")), h = crypto.createHash("sha256"), out = fs.createWriteStream(tmp); let size = 0;
    try {
      for await (const d of stream) { size += d.length; if (size > maxFile) throw bad("file is too large", 413); h.update(d); if (!out.write(d)) await new Promise((r, j) => { out.once("drain", r); out.once("error", j); }); }
      await new Promise((r, j) => { out.on("error", j); out.end(r); }); if (h.digest("hex") !== name.slice(0, 64)) throw bad("file arrived damaged", 422);
      const fd = fs.openSync(tmp, "r+"); fs.fsyncSync(fd); fs.closeSync(fd);
      const row = fileRow(name); if (row && (row.local || row.instance)) return; // another upload finished first
      fs.mkdirSync(path.dirname(local(name)), { recursive: true }); fs.renameSync(tmp, local(name)); P("INSERT INTO file(name,size,local) VALUES(?,?,1) ON CONFLICT(name) DO UPDATE SET local=1,size=excluded.size").run(name, size);
    } finally { out.destroy(); fs.rmSync(tmp, { force: true }); }
    P("UPDATE stored SET done=0 WHERE name=?").run(name); P("UPDATE file SET checked=? WHERE name=?").run(now(), name); if (P("UPDATE damage SET fixed=? WHERE name=? AND fixed IS NULL").run(now(), name).changes) log("sync", "A damaged or missing file was replaced by a good copy from a PC"); news();
  }
  // bytes of an image kept in Orthanc; a copy that is gone or different is never handed out
  async function fromOrthanc(row) {
    const r = await orthanc.request("GET", "/instances/" + row.instance + "/file"); if (r.status === 404) return null; if (r.status !== 200) throw new Error("Orthanc answered " + r.status);
    const b = r.body.subarray(row.offset, row.offset + row.size); return sha(b) === row.name.slice(0, 64) ? b : null;
  }
  const hashFile = f => new Promise((ok, no) => { const h = crypto.createHash("sha256"); fs.createReadStream(f).on("error", no).on("data", d => h.update(d)).on("end", () => ok(h.digest("hex"))); });
  const hurt = name => P("INSERT INTO damage(name,at) VALUES(?,?) ON CONFLICT(name) DO UPDATE SET at=excluded.at,fixed=NULL").run(name, now());
  async function readFile(name) { // -> { path } or { body } or null. Every read is checked against the name, so a damaged file never leaves the hub.
    const row = fileRow(name); if (!row) return null;
    if (row.local) {
      if (fs.existsSync(local(name))) {
        let good; try { good = await hashFile(local(name)) === name.slice(0, 64); } catch (e) { if (e.code === "ENOENT") good = null; else if (e.code === "EIO") good = false; else throw e; }
        if (good) return { path: local(name), size: row.size };
        if (good === false) { fs.mkdirSync(badDir, { recursive: true }); if (fs.existsSync(local(name))) fs.renameSync(local(name), path.join(badDir, name)); hurt(name); log("sync", "A stored file was damaged and was set aside; asking the PCs for a good copy"); }
      }
      P("UPDATE file SET local=0 WHERE name=?").run(name); }
    if (row.instance) { const b = await fromOrthanc(row); if (b) return { body: b, size: b.length }; hurt(name); log("sync", "An image is missing or damaged in Orthanc; asking the PCs for it again"); const im = P("SELECT image FROM dicom WHERE instance=?").get(row.instance); if (im) P("UPDATE dicom SET sig=NULL WHERE image=?").run(im.image); }
    P("DELETE FROM file WHERE name=?").run(name); return null;
  }
  async function keepLocal(name) {
    const got = await readFile(name); if (!got) return false; if (got.path) return true;
    const tmp = path.join(tmpDir, crypto.randomBytes(8).toString("hex")); fs.writeFileSync(tmp, got.body, { flush: true }); fs.mkdirSync(path.dirname(local(name)), { recursive: true }); fs.renameSync(tmp, local(name)); P("UPDATE file SET local=1 WHERE name=?").run(name); return true;
  }
  // files the records speak of that the hub does not hold
  const IN3 = "SELECT uid FROM rec WHERE kind='patient' AND json_extract(fields,'$.Archived')=3"; // their images live in an archive file
  const needed = () => P("SELECT DISTINCT n FROM (SELECT json_extract(fields,'$.File') n FROM rec WHERE kind='image' AND COALESCE(patientUid,'') NOT IN (" + IN3 + ") UNION SELECT json_extract(fields,'$.Wav') FROM rec WHERE kind='image' AND COALESCE(patientUid,'') NOT IN (" + IN3 + ") UNION SELECT original FROM edit) WHERE n IS NOT NULL AND n NOT IN (SELECT name FROM file) LIMIT 2000").all().map(r => r.n);

  // ---- Orthanc follows the records: one DICOM file per live JPEG image ----
  async function feedOne(uid) {
    const im = load(uid), st = im && im.fields.StudyUid && load(im.fields.StudyUid), pa = im && im.fields.PatientUid && load(im.fields.PatientUid), name = im && im.fields.File; if (!im || !name) return;
    const cur = P("SELECT * FROM dicom WHERE image=?").get(uid), live = st && pa && !im.fields.Deleted && !st.fields.Deleted && !pa.fields.Deleted;
    const f = live ? wrap.facts(pa.fields, st.fields, im.fields) : null, sig = f ? sha(JSON.stringify(f)) : "none"; if (cur && cur.sig === sig) return;
    const set = (instance, s, note) => P("INSERT INTO dicom(image,instance,sig,note) VALUES(?,?,?,?) ON CONFLICT(image) DO UPDATE SET instance=excluded.instance,sig=excluded.sig,note=excluded.note").run(uid, instance, s, note);
    if (!cur && !live) return set(null, "none", null);
    if (!(await keepLocal(name))) return; // not here yet
    if (cur && cur.instance) { const was = P("SELECT name FROM file WHERE instance=?").get(cur.instance); if (was && was.name !== name) await keepLocal(was.name);   // the original of an adjusted picture stays here
      try { await orthanc.del("/instances/" + cur.instance); } catch (e) { if (e.status !== 404) throw e; } tx(() => { set(null, null, null); P("UPDATE file SET instance=NULL WHERE instance=?").run(cur.instance); }); }
    if (!live) return set(null, "none", null);
    const bytes = fs.readFileSync(local(name)), w = name.endsWith(".jpg") ? wrap.build(f, { image: uid, study: im.fields.StudyUid, patient: im.fields.PatientUid }, bytes) : null;
    if (!w) return set(null, sig, "kept as a file: the DICOM viewers cannot show this type");
    const r = await orthanc.request("POST", "/instances", { body: w.dicom, headers: { "content-type": "application/dicom" } }); let o = null; try { o = JSON.parse(r.body.toString("utf8")); } catch { /* not JSON */ }
    if (r.status !== 200 || !o || !o.ID) { if (r.status >= 500 || !r.status) throw new Error("Orthanc answered " + r.status); return set(null, sig, "refused by Orthanc, kept as a file"); }
    if (!(await fromOrthanc({ name, size: bytes.length, offset: w.offset, instance: o.ID }))) { log("sync", "Orthanc returned a different file; the hub keeps its own copy"); return set(o.ID, sig, "could not be checked, kept as a file too"); }
    tx(() => { set(o.ID, sig, null); P("UPDATE file SET instance=?,offset=?,local=0 WHERE name=?").run(o.ID, w.offset, name); }); fs.rmSync(local(name), { force: true });
  }
  // Images that a PC wrote to an archive file and read back leave this server some weeks later, unless the patient was brought back or somebody else uses the same file.
  async function dropStored() {
    const list = P("SELECT name FROM stored WHERE done=0 AND at<?").all(now() - keepDays * 864e5); if (!list.length) return; const gone = new Set(P(IN3).all().map(r => r.uid)), use = new Map(); let n = 0;
    for (const r of P("SELECT uid,patientUid,json_extract(fields,'$.File') f,json_extract(fields,'$.Wav') w FROM rec WHERE kind='image'").all()) for (const k of [r.f, r.w]) if (k) { if (!use.has(k)) use.set(k, []); use.get(k).push(r); }
    for (const { name } of list) {
      if (closed) return; const im = use.get(name) || []; if (im.some(i => !gone.has(i.patientUid) || (load(i.patientUid) || { fields: {} }).fields.Archived !== 3)) { P("DELETE FROM stored WHERE name=?").run(name); continue; }
      for (const i of im) { const d = i.f === name && P("SELECT instance FROM dicom WHERE image=?").get(i.uid); if (d && d.instance) try { await orthanc.del("/instances/" + d.instance); } catch (e) { if (e.status !== 404) throw e; } if (i.f === name) P("DELETE FROM dicom WHERE image=?").run(i.uid); }
      tx(() => { P("DELETE FROM file WHERE name=?").run(name); P("DELETE FROM damage WHERE name=?").run(name); P("UPDATE stored SET done=1 WHERE name=?").run(name); }); fs.rmSync(local(name), { force: true }); n++;
    }
    if (n) log("sync", n + " archived image file(s) left this server; they are in the archive file");
  }
  const stale = () => { const fed = +((P("SELECT v FROM meta WHERE k='fed'").get() || {}).v || 0); return { fed, rows: P("SELECT uid,kind,seq FROM rec WHERE seq>? ORDER BY seq LIMIT 200").all(fed) }; };
  async function feed() {
    await dropStored(); if (!orthanc) return;   // without the DICOM engine the hub's own files are the copy
    for (const r of P("SELECT uid FROM rec WHERE kind='image' AND json_extract(fields,'$.File') IN (SELECT name FROM file) AND uid NOT IN (SELECT image FROM dicom WHERE sig IS NOT NULL) LIMIT 5000").all()) await feedOne(r.uid);
    for (let s = stale(); s.rows.length; s = stale()) {
      for (const r of s.rows) { if (r.kind === "image") await feedOne(r.uid); else for (const i of P(r.kind === "patient" ? "SELECT uid FROM rec WHERE kind='image' AND patientUid=?" : "SELECT uid FROM rec WHERE kind='image' AND studyUid=?").all(r.uid)) await feedOne(i.uid); }
      P("INSERT INTO meta(k,v) VALUES('fed',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").run(String(s.rows[s.rows.length - 1].seq));
    }
  }
  let again = false, feedError = "", closed = false;
  function feedSoon() { if (closed) return Promise.resolve(); if (feeding) { again = true; return feeding; } return (feeding = (async () => { try { do { again = false; await feed(); } while (again); feedError = ""; } catch (e) { if (feedError !== e.message) log("sync", "Waiting for Orthanc: " + e.message); feedError = e.message; } finally { feeding = null; } })()); }
  async function audit() { // images removed from Orthanc by hand are put back
    if (!orthanc) return; const have = new Set(await orthanc.get("/instances")); for (const r of P("SELECT image,instance FROM dicom WHERE instance IS NOT NULL").all()) if (!have.has(r.instance)) { const n = load(r.image).fields.File; await readFile(n); P("UPDATE dicom SET sig=NULL,instance=NULL WHERE image=?").run(r.image); } await feedSoon(); }
  // ---- looking after the data ----
  // rereads the files that were checked longest ago; all of them within about a month
  async function check(limit, days = 30) {
    const total = P("SELECT COUNT(*) c FROM file").get().c; let bad = 0;
    for (const r of P("SELECT name FROM file WHERE checked<=? ORDER BY checked LIMIT ?").all(now() - days * 864e5, limit || Math.max(50, Math.ceil(total / 300)))) { if (closed) break; if (await readFile(r.name)) P("UPDATE file SET checked=? WHERE name=?").run(now(), r.name); else bad++; }
    if (bad) news(); return bad;
  }
  let backupError = "";
  function backup(again) { // one checked copy per day, seven days
    const d = new Date(now()), f = path.join(backDir, "sync-" + d.getFullYear() + String(d.getMonth() + 1).padStart(2, "0") + String(d.getDate()).padStart(2, "0") + ".db"); if (fs.existsSync(f) && !again) return;
    try {
      if (!sound(db)) throw new Error("the sync database has an error; restart the app and it goes back to the last good backup"); fs.mkdirSync(backDir, { recursive: true }); fs.rmSync(f + ".part", { force: true }); P("VACUUM INTO ?").run(f + ".part");
      if (!soundFile(f + ".part")) throw new Error("the backup could not be read back"); const fd = fs.openSync(f + ".part", "r+"); fs.fsyncSync(fd); fs.closeSync(fd); fs.renameSync(f + ".part", f); for (const n of backups().slice(7)) fs.rmSync(path.join(backDir, n), { force: true }); backupError = "";
    } catch (e) { if (backupError !== e.message) log("sync", "Backup failed: " + e.message); backupError = e.message; }
  }
  const disk = () => { try { const s = fs.statfsSync(dir); return { free: s.bavail * s.bsize, total: s.blocks * s.bsize }; } catch { return null; } };
  const health = () => ({ files: P("SELECT COUNT(*) c FROM file").get().c, checked: P("SELECT COUNT(*) c FROM file WHERE checked>?").get(now() - 32 * 864e5).c, waiting: P("SELECT COUNT(*) c FROM damage WHERE fixed IS NULL").get().c, repaired: P("SELECT COUNT(*) c FROM damage WHERE fixed IS NOT NULL").get().c, size: P("SELECT COALESCE(SUM(size),0) s FROM file").get().s, backup: (b => b ? b.slice(5, 13) : "")(backups()[0]), backupError });
  const timers = [setInterval(() => { backup(); check().catch(e => log("sync", "Checking files: " + e.message)); }, 3600e3), setTimeout(() => { if (!closed) backup(); }, 20000), setInterval(feedSoon, 30000), setInterval(() => audit().catch(() => {}), 3600e3)]; timers.forEach(t => t.unref()); setTimeout(feedSoon, 2000).unref();

  // ---- what the owner sees (behind Umbrel's login) ----
  const label = r => { if (!r) return ""; const p = r.kind === "patient" ? r : load(r.fields.PatientUid || ""); const n = p ? [p.fields.FirstName, p.fields.LastName].filter(Boolean).join(" ") + (p.fields.PatientNo ? " (" + p.fields.PatientNo + ")" : "") : "unknown patient"; return n + (r.kind === "study" ? ", study of " + (r.fields.StudyDate || "") : r.kind === "image" ? ", image of " + (r.fields.ImageDate || "") : ""); };
  const devName = id => id === "hub" ? "Server" : ((P("SELECT name FROM device WHERE id=?").get(id || "") || {}).name || "a PC");
  const norm = s => String(s || "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  const age = p => day(p.created) ? String(p.created) : "9999";   // without a readable date a record never counts as the oldest
  const card = p => ({ uid: p.uid, label: label(p), created: p.fields.PCreatedOn || "", archived: !!p.fields.Archived, studies: P("SELECT COUNT(*) c FROM rec WHERE kind='study' AND patientUid=? AND deleted=0").get(p.uid).c }), older = (a, b) => age(a).localeCompare(age(b)) || a.uid.localeCompare(b.uid);
  function duplicates() {
    const g = new Map(), dismissed = new Set(P("SELECT k FROM meta WHERE k LIKE 'notdup:%'").all().map(r => r.k.slice(7))), out = [];
    for (const r of P("SELECT uid,fields FROM rec WHERE kind='patient' AND deleted=0").all()) { const f = JSON.parse(r.fields); const key = [norm(f.FirstName), norm(f.LastName)].sort().join("|"); for (const k of new Set([key.length > 1 ? "n" + key : "", f.PatientNo ? "i" + norm(f.PatientNo) : ""])) if (k) { if (!g.has(k)) g.set(k, []); g.get(k).push(r.uid); } }
    const seen = new Set(); for (const [k, u] of g) if (u.length > 1) { const key = [...u].sort().join(","); if (seen.has(key) || dismissed.has(sha(key))) continue; seen.add(key); out.push({ key: sha(key), reason: k[0] === "i" ? "same patient number" : "same name", patients: u.map(x => card(load(x))).sort(older) }); }
    return out.slice(0, 100);
  }
  // ---- records whose names differ by a few letters. Compared in small steps beside the other work, and again only for names that changed.
  const LIKE = 0.9, known = new Map(), byKey = new Map(), pairs = new Map(); let comparing = null, nextRound = null;      // known: uid -> name; byKey: start or sound of a word -> uids; pairs: "a,b" -> score
  const starts = w => [...new Set(w.flatMap(x => x.length < 2 ? [] : ["s" + x.slice(0, 2), "e" + x.slice(-3), "l" + x.slice(1, 4)]))];
  const forget = uid => { const o = known.get(uid); if (!o) return; for (const k of o.keys) { const s = byKey.get(k); if (s) { s.delete(uid); if (!s.size) byKey.delete(k); } } for (const k of o.pairs) { pairs.delete(k); const q = known.get(k.startsWith(uid) ? k.slice(33) : k.slice(0, 32)); if (q) q.pairs.delete(k); } known.delete(uid); };
  // two numbers that say these are two people: different ID numbers, or two members of one family account (ZJ70 and ZJ70-02)
  const apart = (a, b) => { a = String(a || "").trim(); b = String(b || "").trim(); if (a === b) return false; const x = /^(.*\w)-(\d{1,2})$/.exec(a), y = /^(.*\w)-(\d{1,2})$/.exec(b); const main = (m, d) => !!d && norm(m) === norm(d[1]); return main(a, y) || main(b, x) || /^\d{13}$/.test(a) && /^\d{13}$/.test(b) || !!x && !!y && norm(x[1]) === norm(y[1]) && +x[2] !== +y[2]; };
  // a quick look first: the full comparison costs far more, and most names that start alike are nothing alike
  const part = s => { const n = new Uint8Array(26); for (const c of s) { const i = c.charCodeAt(0) - 97; if (i >= 0 && i < 26) n[i]++; } return { s, n, v: names.sounds(s) }; };
  const close = (x, y, min) => { const m = Math.max(x.s.length, y.s.length), most = m * (1 - min) + 1e-9; if (!m || !x.s || !y.s) return false; if (x.s === y.s || x.v === y.v) return true; if (Math.abs(x.s.length - y.s.length) > most) return false; let d = 0; for (let i = 0; i < 26; i++) d += Math.abs(x.n[i] - y.n[i]); return d <= 2 * most && names.distance(x.s, y.s) <= most; };
  const maybe = (a, b) => close(a.l, b.l, 0.8) || close(a.l, b.f, 0.8) || close(a.f, b.l, 0.8) || close(a.w, b.w, 0.85);
  function compareNames() {
    if (comparing) return nextRound || (nextRound = comparing.then(() => { nextRound = null; return closed ? undefined : compareNames(); }));      // what changed meanwhile must be seen too
    return comparing = (async () => {
      const alive = new Set(), todo = []; for (const r of P("SELECT uid,fields FROM rec WHERE kind='patient' AND deleted=0").all()) { const f = JSON.parse(r.fields), o = { first: f.FirstName || "", last: f.LastName || "", number: f.PatientNo || "" }; alive.add(r.uid); o.sig = JSON.stringify(o); const was = known.get(r.uid); if (!was || was.sig !== o.sig) todo.push([r.uid, o]); }
      for (const uid of [...known.keys()]) if (!alive.has(uid)) forget(uid); let t = Date.now();
      for (const [uid, o] of todo) {
        forget(uid); const w = [...names.name(o.first), ...names.name(o.last)], near = new Set(); o.pairs = new Set(); const fj = names.name(o.first).join(""), lj = names.name(o.last).join(""); o.f = part(fj); o.l = part(lj); o.w = part(fj + lj); o.keys = w.length < 2 ? [] : starts(w); known.set(uid, o);      // one word alone says too little
        for (const k of o.keys) { let s = byKey.get(k); if (!s) byKey.set(k, s = new Set()); for (const q of s) near.add(q); s.add(uid); }
        for (const q of near) { const b = known.get(q); if (!b || q === uid) continue; if (maybe(o, b) && !apart(o.number, b.number)) { const c = names.compare(o, b.first + " " + b.last); if (c.score >= LIKE) { const k = [uid, q].sort().join(","); pairs.set(k, c.score); o.pairs.add(k); b.pairs.add(k); } } if (Date.now() - t > 15) { await new Promise(r => setImmediate(r)); if (closed) return; t = Date.now(); if (!known.has(uid)) break; } }
      }
    })().catch(e => log("sync", "Comparing names: " + e.message)).finally(() => { comparing = null; });
  }
  function similar() {
    compareNames(); const dismissed = new Set(P("SELECT k FROM meta WHERE k LIKE 'notdup:%'").all().map(r => r.k.slice(7))), out = [], whole = f => [norm(f.FirstName), norm(f.LastName)].sort().join("|");
    for (const [k, score] of [...pairs].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) {
      if (out.length >= 200) break; if (dismissed.has(sha(k))) continue; const l = k.split(",").map(load); if (l.some(p => !p || p.fields.Deleted)) continue; const [a, b] = l.map(p => p.fields); if (whole(a) === whole(b) || a.PatientNo && norm(a.PatientNo) === norm(b.PatientNo)) continue;      // those are on the other list
      out.push({ key: sha(k), reason: "nearly the same name", score: Math.round(score * 100), patients: l.map(card).sort(older) });
    }
    return out;
  }
  // both lists for DS Viewer Sync, with what helps to tell people apart
  async function doubles() {
    await compareNames(); return [...duplicates(), ...similar()].slice(0, 300).map(d => ({ ...d, patients: d.patients.map(c => { const f = load(c.uid).fields, r = P("SELECT json_extract(fields,'$.File') f, json_extract(fields,'$.ImageDate') d FROM rec WHERE kind='image' AND patientUid=? AND deleted=0").all(c.uid).filter(x => x.f), when = s => day(s) ? String(s) : ""; r.sort((x, y) => when(y.d).localeCompare(when(x.d)));
      return { ...c, first: f.FirstName || "", last: f.LastName || "", number: f.PatientNo || "", comment: f.PComments || "", images: r.length, latest: r.length ? when(r[0].d).slice(0, 10) : "", pictures: r.filter(x => /\.(jpg|bmp)$/.test(x.f)).slice(0, 4).map(x => x.f) }; }) }));
  }
  const count = kind => P("SELECT COUNT(*) c FROM rec WHERE kind=? AND deleted=0").get(kind).c, archivedCount = () => P("SELECT COUNT(*) c FROM rec WHERE kind='patient' AND deleted=0 AND json_extract(fields,'$.Archived')>0").get().c;
  // ---- archive: patients without any new work for at least ten years. Hidden in DS Viewer, never deleted; everything stays here.
  const MINYEARS = 10, day = s => { const m = /^(\d{4})-(\d\d)-(\d\d)/.exec(String(s || "")); return m && +m[1] >= 1970 && +m[2] >= 1 && +m[2] <= 12 && +m[3] >= 1 && +m[3] <= 31 ? m[0] : ""; };
  // all: also the patients that were hidden before and whose images are still here (for the archive file)
  function quiet(years, all3) {
    years = Number(years); if (!Number.isInteger(years) || years < MINYEARS || years > 100) throw bad("choose " + MINYEARS + " years or more"); const c = new Date(now()); c.setFullYear(c.getFullYear() - years); const cut = c.getFullYear() + "-" + String(c.getMonth() + 1).padStart(2, "0") + "-" + String(c.getDate()).padStart(2, "0");
    const all = new Map(); for (const r of P("SELECT uid,fields FROM rec WHERE kind='patient' AND deleted=0").all()) { const f = JSON.parse(r.fields); if (!f.Archived || all3 && f.Archived < 3) all.set(r.uid, { hidden: !!f.Archived, uid: r.uid, label: label({ kind: "patient", fields: f }), last: day(f.PCreatedOn), odd: false, studies: 0, images: 0, size: 0 }); }
    const size = new Map(P("SELECT name,size FROM file").all().map(x => [x.name, x.size])), see = (o, d, raw) => { if (!d && raw) o.odd = true; if (d > o.last) o.last = d; };
    const owner = new Map(); for (const r of P("SELECT uid,kind,patientUid,fields FROM rec WHERE kind IN ('study','image') AND deleted=0").all()) { const o = all.get(r.patientUid); if (!o) continue; const f = JSON.parse(r.fields), raw = r.kind === "study" ? f.StudyDate : f.ImageDate; owner.set(r.uid, o); see(o, day(raw), raw); if (r.kind === "study") o.studies++; else { o.images++; o.size += size.get(f.File) || 0; } }
    // a value that was changed later also counts as work; the first value (the import) does not
    for (const h of P("SELECT h.uid u, MAX(h.at) a FROM history h WHERE h.device<>'hub' AND h.field NOT IN ('Archived','Deleted','PatientUid','StudyUid') AND EXISTS(SELECT 1 FROM history g WHERE g.uid=h.uid AND g.field=h.field AND g.n<h.n AND g.value IS NOT h.value) GROUP BY h.uid").all()) { const o = all.get(h.u) || owner.get(h.u); if (o) see(o, new Date(h.a).toISOString().slice(0, 10)); }
    return [...all.values()].filter(o => o.hidden || o.last && !o.odd && o.last < cut).sort((a, b) => a.last.localeCompare(b.last)); // unknown or unreadable dates: never offered
  }
  function archive(years, uids, free) {
    const can = new Set(quiet(years).map(x => x.uid)), list = [...new Set(Array.isArray(uids) ? uids : [])]; if (!list.length) throw bad("no patients chosen"); if (list.some(u => !can.has(u))) throw bad("the list has changed; look again", 409);
    own(list.map(uid => ({ kind: "patient", uid, fields: { Archived: free ? 2 : 1 } }))); log("sync", list.length + " patient(s) archived"); return { archived: list.length };
  }
  // A PC has written these patients to an archive file and read it back. Each is checked again here: nothing new since, and every image in that file.
  function stored({ years, archive: name, patients, files }) {
    if (!/^DS Viewer Archive [\w .-]{1,60}\.zip$/.test(name || "") || !Array.isArray(patients) || !Array.isArray(files) || files.some(f => !FILE.test(f))) throw bad("bad archive"); const can = new Set(quiet(years, true).map(x => x.uid)), has = new Set(files), done = [], skipped = [], mine = new Set();
    for (const uid of new Set(patients)) { const r = can.has(uid) ? P("SELECT fields,deleted FROM rec WHERE kind='image' AND patientUid=?").all(uid).map(x => ({ d: x.deleted, f: JSON.parse(x.fields) })) : null, names = r && r.flatMap(x => [x.f.File, x.f.Wav].filter(Boolean).map(n => ({ n, d: x.d }))); if (!r || names.some(x => !x.d && !has.has(x.n))) { skipped.push(uid); continue; } done.push(uid); names.forEach(x => has.has(x.n) && mine.add(x.n)); }
    tx(() => { for (const n of mine) P("INSERT INTO stored(name,archive,at,done) VALUES(?,?,?,0) ON CONFLICT(name) DO UPDATE SET archive=excluded.archive,at=excluded.at,done=0").run(n, name, now()); });
    if (done.length) { own(done.map(uid => ({ kind: "patient", uid, fields: { Archived: 3, ArchivedIn: name } }))); log("sync", done.length + " patient(s) moved to " + name); } return { archived: done.length, skipped };
  }
  // ---- patients without a single image. Cleared ones go to the recycle bin. fresh: added in the last 14 days, so probably still waiting for a first X-ray; binned: images that are in the recycle bin
  function blank() {
    const c = new Date(now() - 14 * 864e5).toISOString().slice(0, 10), gone = new Set(P("SELECT uid FROM rec WHERE kind='study' AND deleted=1").all().map(r => r.uid)), live = new Set(), binned = new Map(), studies = new Map(P("SELECT patientUid u, COUNT(*) n FROM rec WHERE kind='study' AND deleted=0 GROUP BY patientUid").all().map(r => [r.u, r.n]));
    for (const r of P("SELECT patientUid u, studyUid s, deleted d FROM rec WHERE kind='image'").all()) if (r.d || gone.has(r.s)) binned.set(r.u, (binned.get(r.u) || 0) + 1); else live.add(r.u);
    return P("SELECT uid,fields FROM rec WHERE kind='patient' AND deleted=0").all().filter(r => !live.has(r.uid)).map(r => { const f = JSON.parse(r.fields), created = day(f.PCreatedOn); return { uid: r.uid, label: label({ kind: "patient", fields: f }), created, fresh: created >= c, note: String(f.PComments || "").trim().slice(0, 200), studies: studies.get(r.uid) || 0, binned: binned.get(r.uid) || 0 }; }).sort((a, b) => a.created.localeCompare(b.created) || a.label.localeCompare(b.label));
  }
  function clearBlank(uids) {      // whoever got an image since the list was made stays
    const can = new Set(blank().map(x => x.uid)), list = [...new Set(Array.isArray(uids) ? uids : [])]; if (!list.length || list.length > 5000) throw bad("no patients chosen"); const go = list.filter(u => can.has(u)); if (go.length) { own(go.map(uid => ({ kind: "patient", uid, fields: { Deleted: 1 } }))); log("sync", go.length + " patient(s) without images moved to the recycle bin"); } return { cleared: go.length, kept: list.length - go.length };
  }
  // are images of this patient only in the archive file?
  const away = uid => P("SELECT fields FROM rec WHERE kind='image' AND patientUid=? AND deleted=0").all(uid).some(r => { const f = JSON.parse(r.fields); return [f.File, f.Wav].some(n => n && !fileRow(n)); });
  const recall = () => P("SELECT uid,fields FROM rec WHERE kind='patient' AND deleted=0 AND json_extract(fields,'$.ArchivedIn') IS NOT NULL AND COALESCE(json_extract(fields,'$.Archived'),0)=0").all().filter(r => away(r.uid)).map(r => { const f = JSON.parse(r.fields); return { label: label({ kind: "patient", fields: f }), file: f.ArchivedIn }; });
  const archived = q => P("SELECT uid,fields,vers FROM rec WHERE kind='patient' AND deleted=0 AND json_extract(fields,'$.Archived')>0").all().map(r => { const f = JSON.parse(r.fields); return { uid: r.uid, label: label({ kind: "patient", fields: f }), freed: f.Archived >= 2, file: f.Archived === 3 ? f.ArchivedIn || "an archive file" : "", until: f.Archived === 3 ? JSON.parse(r.vers).Archived[2] + keepDays * 864e5 : 0 }; }).filter(x => !q || norm(x.label).includes(norm(q))).sort((a, b) => a.label.localeCompare(b.label));
  function unarchive(uid) { const r = load(uid); if (!r || r.kind !== "patient" || !r.fields.Archived) throw bad("not in the archive", 404); if (r.fields.Archived === 3 && away(uid)) throw bad("the images are only in " + r.fields.ArchivedIn + ". Open that file in DS Viewer Sync, with the button Archive...", 409); own([{ kind: "patient", uid, fields: { Archived: 0, ArchivedIn: null } }]); }
  // what is in the recycle bin together with its patient or study is not counted
  const shown = kind => P("SELECT COUNT(*) c FROM rec WHERE deleted=0 AND kind=? AND COALESCE(patientUid,'') NOT IN (SELECT uid FROM rec WHERE deleted=1) AND COALESCE(studyUid,'') NOT IN (SELECT uid FROM rec WHERE deleted=1)").get(kind).c;
  const overview = () => ({ port: +process.env.SYNC_PORT || 7785, patients: count("patient") - archivedCount(), archived: archivedCount(), studies: shown("study"), images: shown("image"), missing: needed().length, waiting: !orthanc ? 0 : P("SELECT COUNT(*) c FROM rec WHERE kind='image' AND deleted=0 AND COALESCE(patientUid,'') NOT IN (" + IN3 + ") AND uid NOT IN (SELECT image FROM dicom WHERE sig IS NOT NULL)").get().c, recall: recall(), asFiles: P("SELECT COUNT(*) c FROM dicom WHERE note IS NOT NULL").get().c, error: feedError,
    devices: P("SELECT id,name,created,lastSeen,pulled,status FROM device WHERE revoked=0 ORDER BY created").all().map(d => Object.assign({}, d, { behind: P("SELECT COUNT(*) c FROM rec WHERE seq>?").get(d.pulled).c, status: d.status ? JSON.parse(d.status) : null })),
    conflicts: P("SELECT * FROM conflict WHERE done=0 ORDER BY n DESC LIMIT 200").all().map(c => Object.assign({}, c, { label: label(load(c.uid)), device: devName(c.device), otherDevice: c.otherDevice ? devName(c.otherDevice) : "" })), duplicates: duplicates(), similar: similar(), merges: merges(), disk: disk(), health: health() });
  // a change made by the owner on this page
  const own = (list, also) => { tx(() => { for (const c of list) applyOne("hub", clean({ id: crypto.randomBytes(16).toString("hex"), kind: c.kind, uid: c.uid, fields: c.fields, seen: seq, at: now() })); if (also) also(); }); news(); };
  function addDevice(name) {
    name = String(name || "").trim().slice(0, 60); if (!name) throw bad("give the PC a name"); const id = crypto.randomBytes(16).toString("hex"), key = crypto.randomBytes(24).toString("hex");
    P("INSERT INTO device(id,name,keyhash,created) VALUES(?,?,?,?)").run(id, name, sha(key), now()); log("sync", "PC " + name + " added"); return { id, name, code: key + "." + tls().fingerprint };
  }
  function removeDevice(id) { P("UPDATE device SET revoked=1 WHERE id=?").run(id); log("sync", "PC removed"); news(); }
  function settle(n, action) {
    const c = P("SELECT * FROM conflict WHERE n=? AND done=0").get(+n); if (!c) throw bad("already settled", 404);
    if (action === "other") { const t = FIELDS[c.kind][c.field]; const r = load(c.uid); if (r) own([{ kind: c.kind, uid: c.uid, fields: { [c.field]: c.type === "restored" ? 1 : c.other == null ? null : t === "n" ? +c.other : c.other } }]); }
    else if (action !== "keep") throw bad("unknown choice"); P("UPDATE conflict SET done=1 WHERE n=?").run(+n);
  }
  function merge(from, to) {
    const a = load(from), b = load(to); if (!a || !b || a.kind !== "patient" || b.kind !== "patient" || from === to || a.fields.Deleted || b.fields.Deleted) throw bad("choose two patients");
    if ([a, b].some(x => x.fields.Archived === 3 && away(x.uid))) throw bad("bring this patient back from the archive file first", 409);
    if (a.fields.Archived || b.fields.Archived) { own([from, to].filter(u => load(u).fields.Archived).map(uid => ({ kind: "patient", uid, fields: { Archived: 0, ArchivedIn: null } }))); }
    const list = P("SELECT uid,kind FROM rec WHERE patientUid=?").all(from).map(r => ({ kind: r.kind, uid: r.uid, fields: { PatientUid: to } })); list.push({ kind: "patient", uid: from, fields: { Deleted: 1 } }); own(list);
    const n = Number(P("INSERT INTO merged(src,dst,moved,at) VALUES(?,?,?,?)").run(from, to, JSON.stringify(list.slice(0, -1).map(x => x.uid)), now()).lastInsertRowid); log("sync", "Two patient records were merged"); return { moved: list.length - 1, n };
  }
  // Puts everything back that came from the other record and has not been moved elsewhere since. Work added after the merge stays where it is.
  function unmerge(n) {
    const m = P("SELECT * FROM merged WHERE n=? AND undone=0").get(+n); if (!m) throw bad("this merge was already undone", 404); const later = P("SELECT 1 FROM merged WHERE undone=0 AND n>? AND (src=? OR dst=?)").get(m.n, m.dst, m.src); if (later) throw bad("undo the newer merge of this patient first");
    const list = [{ kind: "patient", uid: m.src, fields: { Deleted: 0 } }]; for (const u of JSON.parse(m.moved)) { const r = load(u); if (r && r.fields.PatientUid === m.dst) list.push({ kind: r.kind, uid: u, fields: { PatientUid: m.src } }); }
    own(list); P("UPDATE merged SET undone=1 WHERE n=?").run(m.n); log("sync", "A merge was undone"); return { moved: list.length - 1 };
  }
  const merges = () => P("SELECT * FROM merged WHERE undone=0 ORDER BY n DESC LIMIT 20").all().map(m => ({ n: m.n, at: m.at, from: label(load(m.src)), to: label(load(m.dst)), moved: JSON.parse(m.moved).length }));
  // what the owner compares before merging
  function look(uid) {
    const p = load(uid); if (!p || p.kind !== "patient") throw bad("no such patient", 404); const f = p.fields, list = (k, u) => P("SELECT uid FROM rec WHERE " + (k === "study" ? "patientUid" : "studyUid") + "=? AND kind=? AND deleted=0").all(u, k).map(r => load(r.uid));
    const studies = list("study", uid).sort((a, b) => String(b.fields.StudyDate || "").localeCompare(String(a.fields.StudyDate || ""))).map(s => ({ date: s.fields.StudyDate || "", description: s.fields.SDescription || "", comment: s.fields.SComments || "", images: list("image", s.uid).filter(i => i.fields.File).sort((a, b) => (a.fields.IArrayPos || 0) - (b.fields.IArrayPos || 0)).map(i => ({ uid: i.uid, date: i.fields.ImageDate || "", comment: i.fields.IComments || "", teeth: [...String(i.fields.TLocation || "")].map((c, n) => n && c === "1" ? n : 0).filter(Boolean), picture: i.fields.File.endsWith(".jpg") })) }));
    return { uid, first: f.FirstName || "", last: f.LastName || "", number: f.PatientNo || "", comment: f.PComments || "", created: f.PCreatedOn || "", studies };
  }
  // ---- the DS Viewer page: patients, their studies, and each image in its own frame ----
  const FRAMES = { 2: 2, 4: 4, 5: 5, 6: 4, 7: 6, 15: 15, 18: 18, 20: 20 }, hex32 = n => BigInt(n).toString(16).padStart(32, "0");
  function patients(q, limit = 30) {
    const last = new Map(), k = norm(q), list = [], when = s => day(s) ? String(s) : "";   // a date that cannot be read does not count as new
    for (const r of P("SELECT patientUid u, json_extract(fields,'$.StudyDate') d FROM rec WHERE kind='study' AND deleted=0").all()) { const d = when(r.d); if (d > (last.get(r.u) || "")) last.set(r.u, d); }
    for (const r of P("SELECT uid,fields FROM rec WHERE kind='patient' AND deleted=0").all()) {
      const f = JSON.parse(r.fields); if (f.Archived && !k) continue;   // hidden in DS Viewer too; a search still finds them
      if (k && ![f.FirstName + "" + f.LastName, f.LastName + "" + f.FirstName, f.PatientNo].some(x => norm(x).includes(k))) continue;
      list.push({ uid: r.uid, first: f.FirstName || "", last: f.LastName || "", number: f.PatientNo || "", archived: !!f.Archived, at: last.get(r.uid) || when(f.PCreatedOn) });
    }
    list.sort((a, b) => b.at.localeCompare(a.at) || a.uid.localeCompare(b.uid));
    return { total: list.length, items: list.slice(0, Math.max(1, Math.min(200, limit))).map(p => Object.assign(p, { studies: P("SELECT uid,fields,(SELECT COUNT(*) FROM rec i WHERE i.kind='image' AND i.deleted=0 AND i.studyUid=rec.uid) n FROM rec WHERE kind='study' AND deleted=0 AND patientUid=?").all(p.uid).map(s => { const f = JSON.parse(s.fields); return { uid: s.uid, date: f.StudyDate || "", layout: f.SAlignment || 0, description: f.SDescription || "", images: s.n }; }).sort((a, b) => b.date.localeCompare(a.date)) })) };
  }
  // everyone with images, also the archived ones, for the link with eMD in BDS Database (link.js)
  function linkPeople(all) {
    const n = new Map(), add = (u, k, d) => { let o = n.get(u); if (!o) n.set(u, o = { studies: 0, images: 0, at: "" }); o[k]++; if (d > o.at) o.at = d; };
    for (const r of P("SELECT patientUid u, kind k, json_extract(fields,'$.StudyDate') d FROM rec WHERE kind IN ('study','image') AND deleted=0 AND COALESCE(studyUid,'') NOT IN (SELECT uid FROM rec WHERE deleted=1)").all()) add(r.u, r.k === "study" ? "studies" : "images", day(r.d));
    return P("SELECT uid,fields FROM rec WHERE kind='patient' AND deleted=0").all().filter(r => all || n.has(r.uid) && n.get(r.uid).images).map(r => { const f = JSON.parse(r.fields); return { key: r.uid, first: f.FirstName || "", last: f.LastName || "", number: f.PatientNo || "", birth: "", created: day(f.PCreatedOn), studies: 0, images: 0, at: "", ...n.get(r.uid) }; });
  }
  function placed(uid, count) {
    const cmp = (a, b) => a < b ? -1 : a > b ? 1 : 0, list = P("SELECT uid FROM rec WHERE studyUid=? AND kind='image' AND deleted=0").all(uid).map(r => load(r.uid)).filter(i => i.fields.File).sort((a, b) => cmp(a.fields.ImageDate || "", b.fields.ImageDate || "") || cmp(a.uid, b.uid));
    // the same rule as on the PCs (Store.Place): the earliest picture keeps its frame, a later one in the same frame takes the next empty one
    const used = new Set(), late = [], at = new Map(); for (const i of list) { const n = i.fields.IArrayPos || 0; if (n < 0 || n >= count || used.has(n)) late.push(i); else { used.add(n); at.set(i.uid, n); } }
    for (const i of late) { let n = 0; while (n < count && used.has(n)) n++; if (n < count) { used.add(n); at.set(i.uid, n); } } return { list, at };
  }
  const editing = makeEdit({ P, load, own: (...a) => own(...a), putFile, readFile, fileRow, bad, label, devName, norm, FRAMES, log, places: uid => placed(uid, FRAMES[load(uid).fields.SAlignment] || 1).at });
  function frames(uid) {
    const s = load(uid); if (!s || s.kind !== "study" || s.fields.Deleted) throw bad("no such study", 404); const p = load(s.fields.PatientUid || ""), pf = p ? p.fields : {}, count = FRAMES[s.fields.SAlignment] || 1;
    const { list, at } = placed(uid, count);
    const show = i => { const f = i.fields, ext = f.File.split(".").pop(); return { uid: i.uid, pos: at.has(i.uid) ? at.get(i.uid) : -1, kind: ext === "jpg" || ext === "bmp" ? "picture" : ext === "avi" || ext === "mp4" ? "video" : "file", here: !!fileRow(f.File), file: f.File.slice(0, 16), ext, date: f.ImageDate || "", mode: f.AcquireMode || 0, comment: f.IComments || "", voice: !!f.Wav, ops: editing.about(i), teeth: [...String(f.TLocation || "")].map((c, n) => n && c === "1" ? n : 0).filter(Boolean) }; };
    return { uid, layout: s.fields.SAlignment || 0, count, date: s.fields.StudyDate || "", description: s.fields.SDescription || "", comment: s.fields.SComments || "", patient: { uid: p ? p.uid : "", first: pf.FirstName || "", last: pf.LastName || "", number: pf.PatientNo || "", comment: pf.PComments || "", archived: pf.Archived || 0, archivedIn: pf.ArchivedIn || "" }, images: list.map(show).sort((a, b) => (a.pos < 0) - (b.pos < 0) || a.pos - b.pos) };
  }
  async function picture(uid, res, original) {
    const i = load(uid); if (!i || i.kind !== "image" || !i.fields.File || !/\.(jpg|bmp)$/.test(i.fields.File)) throw bad("no picture", 404); const g = await readFile(original ? await editing.original(uid) : i.fields.File); if (!g) throw bad("not here yet", 404);
    res.writeHead(200, { "content-type": i.fields.File.endsWith(".bmp") ? "image/bmp" : "image/jpeg", "content-length": g.size, "cache-control": "private, max-age=600", "x-content-type-options": "nosniff" }); if (g.body) return res.end(g.body); return fs.createReadStream(g.path).on("error", () => res.destroy()).pipe(res);
  }
  const notDuplicate = key => { if (!/^[0-9a-f]{64}$/.test(key || "")) throw bad("bad key"); P("INSERT OR IGNORE INTO meta(k,v) VALUES(?,'1')").run("notdup:" + key); };
  const bin = () => editing.bin().items;
  const restore = uid => { const r = load(uid); if (!r || !r.fields.Deleted) throw bad("not in the bin", 404); const list = [{ kind: r.kind, uid, fields: { Deleted: 0 } }]; for (const u of [r.fields.StudyUid, r.fields.PatientUid]) { const p = u && load(u); if (p && p.fields.Deleted) list.push({ kind: p.kind, uid: u, fields: { Deleted: 0 } }); } own(list); };
  // the Studies page must not delete or re-assign what DS Viewer manages: the PCs would put it back
  const studyOf = studyUid => { const m = /^2\.25\.(\d{1,39})$/.exec(studyUid || ""), r = m && P("SELECT uid FROM rec WHERE uid=? AND kind='study'").get(hex32(m[1])); return r ? r.uid : ""; }, managesStudy = studyUid => !!studyOf(studyUid);

  // ---- the door for the PCs: its own encrypted port, one key per PC ----
  let cert; const tls = () => cert || (cert = selfCert(dir));
  const json = (res, code, o) => { const b = JSON.stringify(o); res.writeHead(code, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(b) }); res.end(b); };
  const body = (req, max) => new Promise((ok, no) => { let n = 0; const c = []; req.on("data", d => { n += d.length; if (n > max) { no(bad("too large", 413)); req.destroy(); } else c.push(d); }); req.on("end", () => { try { ok(JSON.parse(Buffer.concat(c).toString("utf8"))); } catch { no(bad("bad JSON")); } }); req.on("error", no); });
  async function handle(req, res) {
    const u = new URL(req.url, "http://x"), m = req.method, key = /^Bearer ([0-9a-f]{48})$/.exec(req.headers.authorization || ""), d = key && P("SELECT * FROM device WHERE keyhash=? AND revoked=0").get(sha(key[1]));
    if (!d) { await new Promise(r => setTimeout(r, 400)); return json(res, 401, { error: "this PC is not linked (or was removed)" }); }
    if (u.pathname === "/sync/hello" && m === "GET") { P("UPDATE device SET lastSeen=? WHERE id=?").run(now(), d.id); return json(res, 200, { name: d.name, last: seq, now: now(), pc: process.env.SERVER_PC === "1" }); }
    if (u.pathname === "/sync/push" && m === "POST") return json(res, 200, push(d.id, await body(req, 32e6)));
    if (u.pathname === "/sync/pull" && m === "GET") return json(res, 200, pull(d.id, u.searchParams.get("since")));
    if (u.pathname === "/sync/wait" && m === "GET") return json(res, 200, await wait(+u.searchParams.get("since") || 0, 25000, res));
    if (u.pathname === "/sync/status" && m === "POST") { const b = await body(req, 10000), n = v => Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.floor(+v) || 0)); P("UPDATE device SET status=? WHERE id=?").run(JSON.stringify({ used: n(b.used), free: n(b.free), total: n(b.total), damaged: n(b.damaged), backup: String(b.backup || "").slice(0, 20), at: now() }), d.id); return json(res, 200, { ok: true, decisions: P("SELECT COUNT(*) c FROM conflict WHERE done=0").get().c + duplicates().length }); }
    if (u.pathname === "/sync/need" && m === "GET") return json(res, 200, { files: needed() });
    const v = /^\/sync\/verify\/([0-9a-f]{64}\.[a-z0-9]{2,4})$/.exec(u.pathname); if (v && m === "GET") return json(res, 200, { good: !!P("SELECT 1 FROM stored WHERE name=? AND done=1").get(v[1]) || !!(await readFile(v[1])) });
    if (u.pathname === "/sync/quiet" && m === "GET") return json(res, 200, { items: quiet(u.searchParams.get("years"), true) });
    if (u.pathname === "/sync/doubles" && m === "GET") return json(res, 200, { items: await doubles() });
    if (u.pathname === "/sync/merge" && m === "POST") { const b = await body(req, 10000); return json(res, 200, b.undo ? unmerge(b.undo) : merge(String(b.from || ""), String(b.to || ""))); }
    if (u.pathname === "/sync/notduplicate" && m === "POST") { notDuplicate((await body(req, 10000)).key); return json(res, 200, { ok: true }); }
    if (u.pathname === "/sync/stored" && m === "POST") return json(res, 200, stored(await body(req, 32e6)));
    const f = /^\/sync\/files\/([0-9a-f]{64}\.[a-z0-9]{2,4})$/.exec(u.pathname);
    if (f && m === "PUT") { await putFile(f[1], req); return json(res, 200, { ok: true }); }
    if (f && m === "GET") { const g = await readFile(f[1]); if (!g) return json(res, 404, { error: "not here yet" }); res.writeHead(200, { "content-type": "application/octet-stream", "content-length": g.size }); if (g.body) return res.end(g.body); return fs.createReadStream(g.path).on("error", () => res.destroy()).pipe(res); }
    return json(res, 404, { error: "not found" });
  }
  const server = () => { const t = tls(), s = https.createServer({ key: t.key, cert: t.cert, minVersion: "TLSv1.2" }, (req, res) => handle(req, res).catch(e => { if (!e.expose) log("sync", "Error: " + e.message); if (!res.headersSent) json(res, e.status || 500, { error: e.expose ? e.message : "server error" }); else res.destroy(); })); s.requestTimeout = 0; s.keepAliveTimeout = 65000; return s; };

  async function api(req, res, u, { send, readJson }) {
    const p = u.pathname, m = req.method; let r;
    try {
      if (p === "/api/sync" && m === "GET") return send(res, 200, overview());
      const done = await editing.api(req, p, m, u.searchParams, readJson); if (done !== undefined) return send(res, 200, done);
      if (p === "/api/sync/devices" && m === "POST") return send(res, 200, addDevice((await readJson(req)).name));
      if ((r = /^\/api\/sync\/devices\/([0-9a-f]{32})$/.exec(p)) && m === "DELETE") { removeDevice(r[1]); return send(res, 200, { ok: true }); }
      if ((r = /^\/api\/sync\/conflicts\/(\d+)$/.exec(p)) && m === "POST") { settle(r[1], (await readJson(req)).action); return send(res, 200, { ok: true }); }
      if (p === "/api/sync/merge" && m === "POST") { const b = await readJson(req); return send(res, 200, merge(b.from, b.to)); }
      if ((r = /^\/api\/sync\/merge\/(\d+)$/.exec(p)) && m === "DELETE") return send(res, 200, unmerge(r[1]));
      if ((r = /^\/api\/sync\/patient\/([0-9a-f]{32})$/.exec(p)) && m === "GET") return send(res, 200, look(r[1]));
      if (p === "/api/sync/patients" && m === "GET") return send(res, 200, patients(String(u.searchParams.get("q") || "").slice(0, 80), +u.searchParams.get("limit") || 30));
      if ((r = /^\/api\/sync\/frames\/([0-9a-f]{32})$/.exec(p)) && m === "GET") return send(res, 200, frames(r[1]));
      if ((r = /^\/api\/sync\/image\/([0-9a-f]{32})$/.exec(p)) && m === "GET") return await picture(r[1], res, u.searchParams.get("original") === "1");
      if (p === "/api/sync/quiet" && m === "GET") { const l = quiet(u.searchParams.get("years")); return send(res, 200, { total: l.length, images: l.reduce((n, x) => n + x.images, 0), size: l.reduce((n, x) => n + x.size, 0), items: l }); }
      if (p === "/api/sync/blank" && m === "GET") { const l = blank(); return send(res, 200, { total: l.length, items: l.slice(0, 1000) }); }
      if (p === "/api/sync/blank" && m === "POST") return send(res, 200, clearBlank((await readJson(req)).uids));
      if (p === "/api/sync/archive" && m === "POST") { const b = await readJson(req); return send(res, 200, archive(b.years, b.uids, b.free === true)); }
      if (p === "/api/sync/archived" && m === "GET") { const l = archived(u.searchParams.get("q")); return send(res, 200, { total: l.length, items: l.slice(0, 200) }); }
      if (p === "/api/sync/unarchive" && m === "POST") { unarchive((await readJson(req)).uid); return send(res, 200, { ok: true }); }
      if (p === "/api/sync/check" && m === "POST") { const n = await check(1e9, 0); return send(res, 200, { damaged: n, files: health().files }); }
      if (p === "/api/sync/notduplicate" && m === "POST") { notDuplicate((await readJson(req)).key); return send(res, 200, { ok: true }); }
      if (p === "/api/sync/restore" && m === "POST") { const b = await readJson(req); for (const x of Array.isArray(b.uids) ? b.uids.slice(0, 500) : [b.uid]) { const d = load(x); if (d && !d.fields.Deleted && Array.isArray(b.uids)) continue; restore(x); } return send(res, 200, { ok: true }); }
      return send(res, 404, { error: "not found" });
    } catch (e) { if (e.expose) return send(res, e.status, { error: e.message }); throw e; }
  }
  return { similar, doubles, compareNames, blank, clearBlank, editing, push, pull, wait, putFile, readFile, needed, feedSoon, audit, overview, addDevice, removeDevice, settle, merge, unmerge, look, quiet, archive, stored, archived, unarchive, check, backup, health, bin, restore, notDuplicate, managesStudy, studyOf, patients, linkPeople, picture, frames, server, api, load, fileRow, close: () => { closed = true; timers.forEach(clearInterval); db.close(); } };
};
