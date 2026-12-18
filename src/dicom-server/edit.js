"use strict";
// Editing on the DS Viewer page: names, comments, frames, new records, pictures, and the recycle bin.
//  - Every change goes through the hub like a change from a PC, so all PCs get it and the history keeps the old value.
//  - An adjusted picture is a new file made from the original. The original is never changed or removed, and can always be put back.
//  - Nothing is destroyed: a deleted record waits in the recycle bin, whether it was deleted here or in DS Viewer on a PC.
const tidy = require("./tidyname"), crypto = require("crypto"), fs = require("fs"), { Readable } = require("stream"), wrap = require("./dicomwrap");
const NEUTRAL = { rot: 0, flip: false, inv: false, b: 100, c: 100, s: 0, g: 100 };
const LAYOUTS = { 1: "1 picture", 2: "1 x 2", 4: "2 x 2", 5: "4 + 1", 6: "4-BWW", 7: "Edo-FMX", 15: "15 pictures", 18: "18 pictures", 20: "4 x 5" };

// what may be done to a picture; null when nothing is left to do
function cleanOps(o) {
  const n = (v, lo, hi, d) => { v = Math.round(Number(v)); return Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : d; }, r = { rot: ((n(o.rot, -400, 400, 0) % 4) + 4) % 4, flip: !!o.flip, inv: !!o.inv, b: n(o.b, 40, 220, 100), c: n(o.c, 40, 260, 100), s: n(o.s, 0, 100, 0), g: n(o.g, 40, 250, 100) };
  return Object.keys(NEUTRAL).every(k => r[k] === NEUTRAL[k]) ? null : r;
}
// the JFIF part right after the start (it holds the dots per inch), or nothing
const app0 = b => b[2] === 0xff && b[3] === 0xe0 ? b.subarray(2, 4 + b.readUInt16BE(4)) : Buffer.alloc(0);
// Puts the original's JFIF part and a note about the original into the new picture. DS Viewer fetches a picture again only when its size differs
// from the copy it has, so the size is made different from every earlier version of this picture.
function stamp(jpeg, original, note, sizes) {
  const head = app0(original).length ? app0(original) : app0(jpeg), rest = jpeg.subarray(2 + app0(jpeg).length);
  for (let pad = 0; ; pad++) { const t = Buffer.from(note + " ".repeat(pad)), l = Buffer.alloc(2); l.writeUInt16BE(t.length + 2); const out = Buffer.concat([Buffer.from([0xff, 0xd8]), head, Buffer.from([0xff, 0xfe]), l, t, rest]); if (!sizes.includes(out.length)) return out; }
}

module.exports = function makeEdit({ P, load, own, putFile, readFile, fileRow, bad, label, devName, norm, places, FRAMES, log }) {
  const id = () => crypto.randomBytes(16).toString("hex"), sha = b => crypto.createHash("sha256").update(b).digest("hex");
  const live = (uid, kind) => { const r = load(uid); if (!r || kind && r.kind !== kind) throw bad("no such record", 404); if (r.fields.Deleted) throw bad("this was deleted meanwhile", 409); return r; };
  const when = s => { if (!/^(19|20)\d\d-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01]) ([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(s || "")) throw bad("the date is not valid"); return s; };
  const text = (s, n, what) => { s = String(s == null ? "" : s).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "").trim(); if (s.length > n) throw bad(what + " is too long"); return s; };
  const line = (s, n, what) => text(s, n, what).replace(/\s+/g, " ");
  const bytesOf = async name => { const g = await readFile(name); return g && (g.body || fs.readFileSync(g.path)); };
  const picture = b => { const j = wrap.jpegInfo(b); if (!j || j.sof !== 0xc0 || j.bits !== 8 || ![1, 3].includes(j.comps) || !j.rows || !j.cols) throw bad("this is not a picture that DS Viewer can open"); return j; };
  const row = uid => P("SELECT * FROM edit WHERE image=?").get(uid);
  // what the page shows about an adjusted picture
  function about(i) { const e = row(i.uid); return e && e.ops && e.current === i.fields.File ? JSON.parse(e.ops) : null; }

  const FIELDS = { patient: { FirstName: v => tidy(line(v, 60, "the first name")), LastName: v => tidy(line(v, 60, "the last name")), PatientNo: v => line(v, 60, "the number"), PComments: v => text(v, 2000, "the comment") }, study: { StudyDate: when, SComments: v => text(v, 2000, "the comment") }, image: { IComments: v => text(v, 2000, "the comment"), TLocation: v => { if (!/^0[01]{32}$/.test(v)) throw bad("bad teeth"); return v; } } };
  const named = f => { if (!f.FirstName && !f.LastName && !f.PatientNo) throw bad("give a name or a number"); };
  // old: what the owner saw when the window opened; a value that a PC changed since is never overwritten unseen
  function change(uid, fields, old) {
    const r = live(uid), can = FIELDS[r.kind], f = {}; for (const [k, v] of Object.entries(fields || {})) { if (!can[k]) throw bad("cannot change " + k); const now = r.fields[k] == null ? "" : String(r.fields[k]); if (old && k in old && String(old[k] == null ? "" : old[k]) !== now) throw bad("this was changed on another PC meanwhile. Open it again.", 409); const n = can[k](v); if (n !== now) f[k] = n; }
    if (r.kind === "patient") named(Object.assign({}, r.fields, f)); if (Object.keys(f).length) own([{ kind: r.kind, uid, fields: f }]); return { ok: true };
  }
  function addPatient(b, given) { const c = FIELDS.patient, f = { PatientNo: c.PatientNo(b.number), FirstName: c.FirstName(b.first), LastName: c.LastName(b.last), PComments: c.PComments(b.comment), PinYin: "", PCreatedOn: when(b.at), Deleted: 0 }; named(f); const uid = given || id(); own([{ kind: "patient", uid, fields: f }]); log("edit", given ? "A patient was added from BDS Database" : "A patient was added"); return { uid }; }
  function addStudy(b) { const p = live(b.patient, "patient"), n = Number(b.layout); if (!LAYOUTS[n]) throw bad("choose a layout"); if (p.fields.Archived) throw bad("bring this patient back from the archive first", 409); const uid = id(); own([{ kind: "study", uid, fields: { PatientUid: p.uid, StudyDate: when(b.at), SAlignment: n, SDescription: LAYOUTS[n], SComments: FIELDS.study.SComments(b.comment), Deleted: 0 } }]); log("edit", "A study was added"); return { uid }; }
  const frame = (uid, pos) => { const s = live(uid, "study"); live(s.fields.PatientUid, "patient"); pos = Number(pos); if (!Number.isInteger(pos) || pos < 0 || pos >= (FRAMES[s.fields.SAlignment] || 1)) throw bad("no such frame"); return { s, pos, at: places(uid) }; };
  async function addImage({ study, pos, at, mode }, body) {
    picture(body); let f = frame(study, pos); if ([...f.at.values()].includes(f.pos)) throw bad("this frame is not empty any more", 409); const name = sha(body) + ".jpg"; if (!fileRow(name)) await putFile(name, Readable.from([body]));
    f = frame(study, pos); if ([...f.at.values()].includes(f.pos)) throw bad("this frame is not empty any more", 409); const uid = id();   // a PC may have filled it while the picture arrived
    own([{ kind: "image", uid, fields: { PatientUid: f.s.fields.PatientUid, StudyUid: study, IArrayPos: f.pos, AcquireMode: mode === "2" ? 2 : 4, ImageType: 2, bRecording: 0, TLocation: "0".repeat(33), ImageDate: when(at), IComments: "", File: name, Deleted: 0 } }]); log("edit", "A picture was added"); return { uid };
  }
  // to another frame of the same study; what is there changes places with it
  function move(uid, to) {
    const i = live(uid, "image"), f = frame(i.fields.StudyUid, to), from = f.at.get(uid); if (from === undefined) throw bad("this image has no frame"); if (from === f.pos) return { ok: true }; const other = [...f.at].find(x => x[1] === f.pos), list = [{ kind: "image", uid, fields: { IArrayPos: f.pos } }]; if (other) list.push({ kind: "image", uid: other[0], fields: { IArrayPos: from } }); own(list); return { ok: true };
  }

  // ---- pictures
  const source = i => { const e = row(i.uid); return e && e.current === i.fields.File ? e : { image: i.uid, original: i.fields.File, current: i.fields.File, ops: null, sizes: null }; };
  const same = (i, from) => { if (!from || i.fields.File.slice(0, 16) !== from) throw bad("this image was changed meanwhile. Look at it again.", 409); };
  const set = (uid, e) => P("INSERT INTO edit(image,original,current,ops,sizes) VALUES(?,?,?,?,?) ON CONFLICT(image) DO UPDATE SET original=excluded.original,current=excluded.current,ops=excluded.ops,sizes=excluded.sizes").run(uid, e.original, e.current, e.ops, e.sizes);
  const original = async uid => { const i = load(uid); if (!i || i.kind !== "image" || !i.fields.File) throw bad("no picture", 404); return source(i).original; };
  async function adjust(uid, ops, from, body) {
    ops = cleanOps(ops); if (!ops) return revert(uid, from); let i = live(uid, "image"); same(i, from); const e = source(i); if (!e.original.endsWith(".jpg")) throw bad("this kind of picture cannot be adjusted"); const src = await bytesOf(e.original); if (!src) throw bad("the original is not on this server yet", 409);
    const a = wrap.jpegInfo(src), b = picture(body); if (!a) throw bad("this kind of picture cannot be adjusted"); const w = ops.rot % 2 ? a.rows : a.cols, h = ops.rot % 2 ? a.cols : a.rows; if (b.cols !== w || b.rows !== h) throw bad("the adjusted picture does not have the size of the original");
    const sizes = e.sizes ? JSON.parse(e.sizes) : [src.length], out = stamp(body, src, "DS Viewer Server; original=" + e.original + "; " + JSON.stringify(ops), sizes), name = sha(out) + ".jpg"; await putFile(name, Readable.from([out]));
    i = live(uid, "image"); same(i, from); own([{ kind: "image", uid, fields: { File: name } }], () => set(uid, { original: e.original, current: name, ops: JSON.stringify(ops), sizes: JSON.stringify([...sizes, out.length]) })); return { ok: true, file: name.slice(0, 16) };
  }
  async function revert(uid, from) {
    let i = live(uid, "image"); same(i, from); const e = source(i); if (e.original === i.fields.File) return { ok: true, file: from }; if (!(await readFile(e.original))) throw bad("the original is not on this server yet", 409);
    i = live(uid, "image"); same(i, from); own([{ kind: "image", uid, fields: { File: e.original } }], () => set(uid, Object.assign({}, e, { current: e.original, ops: null }))); return { ok: true, file: e.original.slice(0, 16) };
  }

  // ---- deleting, and the recycle bin
  function remove(uids) { const list = [...new Set(Array.isArray(uids) ? uids : [])]; if (!list.length || list.length > 500) throw bad("nothing chosen"); const l = list.map(u => live(u)); own(l.map(r => ({ kind: r.kind, uid: r.uid, fields: { Deleted: 1 } }))); log("edit", l.length + " item(s) moved to the recycle bin"); return { deleted: l.length }; }
  function bin(q, kind, offset) {
    const k = norm(q), all = []; for (const r of P("SELECT uid FROM rec WHERE deleted=1 AND uid NOT IN (SELECT src FROM merged WHERE undone=0)").all()) { const x = load(r.uid); if (kind && x.kind !== kind) continue; const t = label(x); if (k && !norm(t).includes(k)) continue; const v = x.vers.Deleted || [0, "", 0]; all.push({ x, t, at: v[2], by: v[1] }); }
    all.sort((a, b) => b.at - a.at || a.x.uid.localeCompare(b.x.uid)); const n = (col, k2, u) => P("SELECT COUNT(*) c FROM rec WHERE " + col + "=? AND kind=? AND deleted=0").get(u, k2).c; offset = Math.max(0, Math.floor(Number(offset)) || 0);
    return { total: all.length, items: all.slice(offset, offset + 60).map(({ x, t, at, by }) => ({ uid: x.uid, kind: x.kind, label: t, at, device: devName(by), studies: x.kind === "patient" ? n("patientUid", "study", x.uid) : 0, images: x.kind === "patient" ? n("patientUid", "image", x.uid) : x.kind === "study" ? n("studyUid", "image", x.uid) : 0, picture: x.kind === "image" && /\.jpg$/.test(x.fields.File || "") && !!fileRow(x.fields.File) })) };
  }

  const raw = (req, max = 60e6) => new Promise((ok, no) => { let n = 0; const c = []; req.on("data", d => { n += d.length; if (n > max) { no(bad("the picture is too large", 413)); req.destroy(); } else c.push(d); }); req.on("end", () => ok(Buffer.concat(c))); req.on("error", no); req.on("aborted", () => no(bad("the upload was cut off"))); });
  // returns undefined when the address is not one of these
  async function api(req, p, m, q, readJson) {
    let r; const json = () => readJson(req);
    if ((r = /^\/api\/sync\/record\/([0-9a-f]{32})$/.exec(p)) && m === "PUT") { const b = await json(); return change(r[1], b.fields, b.old); }
    if (p === "/api/sync/patients" && m === "POST") return addPatient(await json()); if (p === "/api/sync/studies" && m === "POST") return addStudy(await json());
    if (p === "/api/sync/images" && m === "POST") return addImage({ study: q.get("study"), pos: q.get("pos"), at: q.get("at"), mode: q.get("mode") }, await raw(req));
    if ((r = /^\/api\/sync\/image\/([0-9a-f]{32})\/(move|adjust|original)$/.exec(p)) && m === "POST") { if (r[2] === "move") return move(r[1], (await json()).to); if (r[2] === "original") return revert(r[1], q.get("from")); let o; try { o = JSON.parse(q.get("ops")); } catch { throw bad("bad request"); } return adjust(r[1], o || {}, q.get("from"), await raw(req)); }
    if (p === "/api/sync/delete" && m === "POST") return remove((await json()).uids);
    if (p === "/api/sync/bin" && m === "GET") return bin(String(q.get("q") || "").slice(0, 80), { patient: "patient", study: "study", image: "image" }[q.get("kind")], q.get("offset"));
  }
  return { api, about, original, change, addPatient, addStudy, addImage, move, adjust, revert, remove, bin };
};
module.exports.cleanOps = cleanOps; module.exports.stamp = stamp;
