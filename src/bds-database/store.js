"use strict";
// What BDS Database keeps on the Umbrel: ONLY the clinical notes and imaging saved through this app, keyed to the eMD record (UNID),
// plus a small label (name, ID number, plan) so the list is readable. Nothing is ever hard-deleted: notes and images are hidden into a bin an admin can restore from.
// <data>/patients/<UNID>/{patient.json, notes.json, imaging.json, images/<id>}
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const fail = (status, message) => Object.assign(new Error(message), { status });
const UNID = /^[0-9A-F]{32}$/, ID = /^[A-Za-z0-9_-]{12,24}$/;
const clean = (s, n) => String(s == null ? "" : s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, " ").trim().slice(0, n);
const MIME = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif", "image/heic": "heic", "image/heif": "heif", "application/pdf": "pdf" };
const IMG_TYPES = ["X-ray (bitewing)", "X-ray (periapical)", "Panoramic (OPG)", "CBCT", "Intra-oral photo", "Extra-oral photo", "Scan", "Document", "Other"];

module.exports = function makeStore(dataDir) {
  const ROOT = path.join(dataDir, "patients"); fs.mkdirSync(ROOT, { recursive: true });
  const dir = u => { if (!UNID.test(u)) throw fail(400, "That is not a valid eMD record ID."); return path.join(ROOT, u); };
  const rj = (f, d) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return d; } };
  const wj = (f, o) => { fs.mkdirSync(path.dirname(f), { recursive: true }); const t = f + "." + process.pid + ".tmp"; fs.writeFileSync(t, JSON.stringify(o)); fs.renameSync(t, f); };
  const nid = () => crypto.randomBytes(10).toString("base64url");
  const now = () => new Date().toISOString();
  const who = u => ({ by: u.id, byName: u.name || u.email });

  function upsertPatient(row) {                    // row comes from a live eMD search done by the server, never from the browser
    const d = dir(row.unid), f = path.join(d, "patient.json"), cur = rj(f, null);
    const p = { unid: row.unid, label: { name: clean(row.name, 120), id: clean(row.id, 40), plan: clean(row.plan, 80) }, acc: clean(row.acc, 30), file: clean(row.file, 30), createdAt: cur ? cur.createdAt : now(), updatedAt: now() };
    wj(f, p); return p;
  }
  const patient = unid => rj(path.join(dir(unid), "patient.json"), null);
  function listPatients() {
    const out = [];
    for (const u of fs.readdirSync(ROOT)) if (UNID.test(u)) {
      const p = rj(path.join(ROOT, u, "patient.json"), null); if (!p) continue;
      const n = rj(path.join(ROOT, u, "notes.json"), { notes: [] }).notes.filter(x => !x.deleted).length, i = rj(path.join(ROOT, u, "imaging.json"), { items: [] }).items.filter(x => !x.deleted).length;
      out.push({ ...p, notes: n, images: i });
    }
    return out.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  }

  /* ---- notes: each edit keeps the old text; delete only hides ---- */
  const notesFile = u => path.join(dir(u), "notes.json");
  const notesOf = u => rj(notesFile(u), { notes: [] });
  function addNote(unid, user, text) {
    text = clean(text, 20000); if (!text) throw fail(400, "Write something first.");
    if (!patient(unid)) throw fail(404, "Open the patient from a search first.");
    const d = notesOf(unid), n = { id: nid(), text, at: now(), ...who(user), edits: [], deleted: null }; d.notes.push(n); wj(notesFile(unid), d); return n;
  }
  function findNote(d, id) { const n = ID.test(id) && d.notes.find(x => x.id === id); if (!n) throw fail(404, "That note was not found."); return n; }
  function editNote(unid, user, id, text) {
    text = clean(text, 20000); if (!text) throw fail(400, "A note cannot be empty. Delete it instead.");
    const d = notesOf(unid), n = findNote(d, id); if (n.deleted) throw fail(409, "That note is in the bin.");
    if (n.text !== text) { n.edits.push({ at: n.editedAt || n.at, text: n.text, ...(n.editedBy || who({ id: n.by, name: n.byName })) }); n.text = text; n.editedAt = now(); n.editedBy = who(user); wj(notesFile(unid), d); }
    return n;
  }
  function binNote(unid, user, id, on) {
    const d = notesOf(unid), n = findNote(d, id);
    if (on) { if (user.role !== "admin" && n.by !== user.id) throw fail(403, "You can only delete notes you wrote."); n.deleted = { at: now(), ...who(user) }; } else n.deleted = null;
    wj(notesFile(unid), d); return n;
  }

  /* ---- imaging ---- */
  const imgFile = u => path.join(dir(u), "imaging.json");
  const imgOf = u => rj(imgFile(u), { items: [] });
  function addImage(unid, user, meta, buf) {
    if (!patient(unid)) throw fail(404, "Open the patient from a search first.");
    const ext = MIME[meta.mime]; if (!ext) throw fail(415, "Only photos, X-ray images and PDFs can be saved (JPG, PNG, WebP, GIF, HEIC, PDF).");
    if (!buf || !buf.length) throw fail(400, "That file is empty.");
    const date = /^\d{4}-\d{2}-\d{2}$/.test(meta.date || "") ? meta.date : now().slice(0, 10);
    const type = IMG_TYPES.includes(meta.type) ? meta.type : "Other";
    const id = nid(), it = { id, name: clean(meta.name, 120) || "image." + ext, mime: meta.mime, size: buf.length, ext, date, type, tags: clean(meta.tags, 120), note: clean(meta.note, 500), at: now(), ...who(user), deleted: null };
    const d = imgOf(unid); fs.mkdirSync(path.join(dir(unid), "images"), { recursive: true }); fs.writeFileSync(path.join(dir(unid), "images", id + "." + ext), buf);
    d.items.push(it); wj(imgFile(unid), d); return it;
  }
  const findImg = (d, id) => { const i = ID.test(id) && d.items.find(x => x.id === id); if (!i) throw fail(404, "That image was not found."); return i; };
  function editImage(unid, id, o) { const d = imgOf(unid), i = findImg(d, id); if ("type" in o && IMG_TYPES.includes(o.type)) i.type = o.type; if ("tags" in o) i.tags = clean(o.tags, 120); if ("note" in o) i.note = clean(o.note, 500); if (/^\d{4}-\d{2}-\d{2}$/.test(o.date || "")) i.date = o.date; wj(imgFile(unid), d); return i; }
  function binImage(unid, user, id, on) {
    const d = imgOf(unid), i = findImg(d, id);
    if (on) { if (user.role !== "admin" && i.by !== user.id) throw fail(403, "You can only delete images you added."); i.deleted = { at: now(), ...who(user) }; } else i.deleted = null;
    wj(imgFile(unid), d); return i;
  }
  function imageFile(unid, id) { const i = findImg(imgOf(unid), id); return { item: i, path: path.join(dir(unid), "images", i.id + "." + i.ext) }; }
  const bin = () => { const out = []; for (const p of listPatients()) { for (const n of notesOf(p.unid).notes) if (n.deleted) out.push({ kind: "note", unid: p.unid, patient: p.label.name, id: n.id, text: n.text.slice(0, 80), deleted: n.deleted }); for (const i of imgOf(p.unid).items) if (i.deleted) out.push({ kind: "image", unid: p.unid, patient: p.label.name, id: i.id, text: i.name, deleted: i.deleted }); } return out; };

  return { upsertPatient, patient, listPatients, notesOf, addNote, editNote, binNote, imgOf, addImage, editImage, binImage, imageFile, bin, IMG_TYPES, MIME, UNID };
};
