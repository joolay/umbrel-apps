"use strict";
const tidy = require("./tidyname");
// What BDS Database keeps on the Umbrel: ONLY the clinical notes and imaging saved through this app, keyed to the eMD record (UNID),
// plus a small label (name, ID number, plan) so the list is readable. Nothing is ever hard-deleted: notes and images are hidden into a bin an admin can restore from.
// <data>/patients/<UNID>/{patient.json, notes.json, imaging.json, images/<id>}
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const fail = (status, message) => Object.assign(new Error(message), { status });
const UNID = /^[0-9A-F]{32}$/, ID = /^[A-Za-z0-9_-]{12,24}$/;
const clean = (s, n) => String(s == null ? "" : s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, " ").trim().slice(0, n);
const MIME = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif", "image/heic": "heic", "image/heif": "heif", "application/pdf": "pdf" };
const IMG_TYPES = ["X-ray (bitewing)", "X-ray (periapical)", "Panoramic (OPG)", "CBCT", "Intra-oral photo", "Extra-oral photo", "Scan", "Document", "ID document", "Medical aid card", "Headshot", "Other"];

module.exports = function makeStore(dataDir) {
  const ROOT = path.join(dataDir, "patients"); fs.mkdirSync(ROOT, { recursive: true });
  const dir = u => { if (!UNID.test(u)) throw fail(400, "That is not a valid eMD record ID."); return path.join(ROOT, u); };
  const rj = (f, d) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return d; } };
  let gen = 0, lpc = null;   // gen: bumped by every write so the patient list is only rebuilt when something changed (it used to read 4 files per patient folder on every call)
  const wj = (f, o) => { gen++; fs.mkdirSync(path.dirname(f), { recursive: true }); const t = f + "." + process.pid + ".tmp"; fs.writeFileSync(t, JSON.stringify(o)); fs.renameSync(t, f); };
  const nid = () => crypto.randomBytes(10).toString("base64url");
  const now = () => new Date().toISOString();
  const who = u => ({ by: u.id, byName: u.name || u.email });

  function upsertPatient(row) {                    // row comes from a live eMD search done by the server, never from the browser
    const d = dir(row.unid), f = path.join(d, "patient.json"), cur = rj(f, null);
    const p = { unid: row.unid, label: { name: tidy(clean(row.name, 120)), id: clean(row.id, 40), plan: clean(row.plan, 80) }, acc: clean(row.acc, 30), file: clean(row.file, 30), createdAt: cur ? cur.createdAt : now(), updatedAt: now() }; if (cur && cur.address) p.address = cur.address;      // kept when the patient is opened again
    wj(f, p); return p;
  }
  function setAddress(unid, a) {      // the address typed in New patient; eMD's quick form has no address, so it is kept here with the notes
    const f = path.join(dir(unid), "patient.json"), cur = rj(f, null); if (!cur) return null;
    const o = { street: clean(a && a.street, 120), suburb: clean(a && a.suburb, 80), city: clean(a && a.city, 80), code: clean(a && a.code, 10) };
    if (o.street || o.suburb || o.city || o.code) { cur.address = o; wj(f, cur); } return cur;
  }
  const patient = unid => rj(path.join(dir(unid), "patient.json"), null);
  function listPatients(all) {
    const ck = (all ? "a" : "n") + gen; if (lpc && lpc.k === ck && Date.now() - lpc.t < 60e3) return lpc.v;
    const out = [];
    for (const u of fs.readdirSync(ROOT)) if (UNID.test(u)) {
      const p = rj(path.join(ROOT, u, "patient.json"), null); if (!p) continue;
      const n = rj(path.join(ROOT, u, "notes.json"), { notes: [] }).notes.filter(x => !x.deleted).length, i = rj(path.join(ROOT, u, "imaging.json"), { items: [] }).items.filter(x => !x.deleted).length, c = rj(path.join(ROOT, u, "chart.json"), { items: [] }).items.filter(x => !x.deleted).length;
      if (!all && !n && !i && !c) continue;      // opened only: it belongs in the person's recent list, not here
      out.push({ ...p, notes: n, images: i, chart: c });
    }
    out.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))); lpc = { k: ck, t: Date.now(), v: out }; return out;
  }

  /* ---- practice-wide recently opened list (everyone sees the same one) ---- */
  const RECENT = path.join(dataDir, "recent.json");
  const recentList = () => { const l = rj(RECENT, []); return Array.isArray(l) ? l.filter(x => x && UNID.test(String(x.unid || ""))) : []; };
  function touchRecent(pt, user) { const l = recentList().filter(x => x.unid !== pt.unid); l.unshift({ unid: pt.unid, name: pt.label.name, id: pt.label.id, plan: pt.label.plan, at: Date.now(), by: user.name || user.email || "" }); wj(RECENT, l.slice(0, 30)); }
  const clearRecent = () => wj(RECENT, []);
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

  /* ---- odontogram: findings (what is in the mouth) and treatments (planned / done) per tooth (FDI) and surfaces. Own chart, saved here only, never written to eMD. ---- */
  const chartFile = u => path.join(dir(u), "chart.json");
  const chartOf = u => rj(chartFile(u), { items: [] });
  const TEETH = new Set([].concat(...[[11,18],[21,28],[31,38],[41,48],[51,55],[61,65],[71,75],[81,85]].map(([a,b]) => Array.from({ length: b - a + 1 }, (_, i) => String(a + i)))));
  const CONDITIONS = ["Caries", "Composite filling", "Amalgam filling", "Temporary filling", "Gold inlay / onlay", "Filling", "Porcelain crown", "PFM crown", "Gold crown", "Zirconia crown", "Temporary crown", "Crown", "Bridge", "Root canal", "Implant", "Missing", "Extracted", "Fracture", "Sealant", "Veneer", "Wear / erosion", "Mobility", "Impacted", "Other"];
  const STATUS = ["existing", "planned", "done"];
  const SURF = /^[MDOIBL]{0,5}$/;
  function chartFields(o, base) {
    const tooth = o.tooth == null ? base && base.tooth : String(o.tooth); if (!TEETH.has(tooth)) throw fail(400, "Pick a tooth.");
    const kind = (o.kind || (base && base.kind)) === "treatment" ? "treatment" : "finding";
    let surfaces = o.surfaces == null ? (base ? base.surfaces : "") : String(o.surfaces).toUpperCase(); if (!SURF.test(surfaces)) throw fail(400, "Surfaces can only be M, D, O, I, B and L.");
    surfaces = [...new Set(surfaces.split(""))].join("");
    const label = clean(o.label == null ? base && base.label : o.label, 120); if (!label) throw fail(400, kind === "treatment" ? "Say what the treatment is." : "Pick what was found.");
    let status = o.status == null ? base && base.status : o.status; if (!STATUS.includes(status)) status = kind === "treatment" ? "planned" : "existing";
    if (kind === "finding") status = "existing"; else if (status === "existing") status = "planned";
    const noteId = o.noteId == null ? base && base.noteId || "" : clean(o.noteId, 24);
    return { tooth, kind, surfaces, label, status, note: clean(o.note == null ? base && base.note : o.note, 500), noteId: ID.test(noteId) ? noteId : "" };
  }
  function addChart(unid, user, o) {
    if (!patient(unid)) throw fail(404, "Open the patient from a search first.");
    const d = chartOf(unid), e = { id: nid(), ...chartFields(o), at: now(), ...who(user), edits: [], deleted: null }; d.items.push(e); wj(chartFile(unid), d); return e;
  }
  const findChart = (d, id) => { const e = ID.test(id) && d.items.find(x => x.id === id); if (!e) throw fail(404, "That chart entry was not found."); return e; };
  function editChart(unid, user, id, o) {
    const d = chartOf(unid), e = findChart(d, id); if (e.deleted) throw fail(409, "That entry is in the bin.");
    const n = chartFields(o, e), keys = ["tooth", "kind", "surfaces", "label", "status", "note", "noteId"];
    if (keys.some(k => n[k] !== e[k])) { e.edits.push({ at: e.editedAt || e.at, was: Object.fromEntries(keys.map(k => [k, e[k]])), ...(e.editedBy || who({ id: e.by, name: e.byName })) }); Object.assign(e, n); e.editedAt = now(); e.editedBy = who(user); wj(chartFile(unid), d); }
    return e;
  }
  function binChart(unid, user, id, on) {
    const d = chartOf(unid), e = findChart(d, id);
    if (on) { if (user.role !== "admin" && e.by !== user.id) throw fail(403, "You can only delete entries you made."); e.deleted = { at: now(), ...who(user) }; } else e.deleted = null;
    wj(chartFile(unid), d); return e;
  }
  // Surface corrections for treatments that come from eMD visits: key "date|code|tooth" -> the surfaces chosen here. The code and treatment are never touched; nothing is written to eMD.
  const FIXKEY = /^\d{4}-\d{2}-\d{2}\|[\w.\-]{1,20}\|\d{2}$/;
  const fixesOf = u => chartOf(u).fixes || {};
  function setSurfaceFix(unid, user, key, surfaces, limit) {
    if (!patient(unid)) throw fail(404, "Open the patient from a search first."); if (!FIXKEY.test(key)) throw fail(400, "That treatment is not valid.");
    let sf = String(surfaces == null ? "" : surfaces).toUpperCase(); if (!SURF.test(sf)) throw fail(400, "Surfaces can only be M, D, O, I, B and L."); sf = [...new Set(sf.split(""))].join("");
    const d = chartOf(unid); d.fixes = d.fixes || {}; const was = d.fixes[key];
    if (!sf) { delete d.fixes[key]; wj(chartFile(unid), d); return { surfaces: "" }; }
    if (!limit) throw fail(409, "That treatment does not say how many surfaces it covers, so its surfaces cannot be corrected."); if (sf.length !== limit) throw fail(400, "This treatment covers exactly " + limit + " surface" + (limit > 1 ? "s" : "") + ". Choose " + limit + ".");
    d.fixes[key] = { surfaces: sf, at: now(), ...who(user), edits: [...(was ? was.edits || [] : []), ...(was ? [{ at: was.at, was: was.surfaces, by: was.by, byName: was.byName }] : [])].slice(-20) }; wj(chartFile(unid), d); return { surfaces: sf };
  }
  const bin = () => { const out = []; for (const p of listPatients(true)) { for (const n of notesOf(p.unid).notes) if (n.deleted) out.push({ kind: "note", unid: p.unid, patient: p.label.name, id: n.id, text: n.text.slice(0, 80), deleted: n.deleted }); for (const i of imgOf(p.unid).items) if (i.deleted) out.push({ kind: "image", unid: p.unid, patient: p.label.name, id: i.id, text: i.name, deleted: i.deleted }); for (const c of chartOf(p.unid).items) if (c.deleted) out.push({ kind: "chart", unid: p.unid, patient: p.label.name, id: c.id, text: "Tooth " + c.tooth + " · " + c.label, deleted: c.deleted }); } return out; };

  // the small name labels kept here are only copies of eMD's: write them the practice's way once (owner, 18/12/2026); eMD itself is never changed from here
  function tidyLabels() {
    let n = 0; try { for (const u of fs.readdirSync(ROOT)) { if (!UNID.test(u)) continue; const f = path.join(ROOT, u, "patient.json"), p = rj(f, null); if (p && p.label && p.label.name && tidy(p.label.name) !== p.label.name) { p.label.name = tidy(p.label.name); wj(f, p); n++; } } } catch { /* next start */ }
    const l = recentList(); if (l.some(x => x.name && tidy(x.name) !== x.name)) { for (const x of l) if (x.name) x.name = tidy(x.name); wj(RECENT, l); n++; }
    return n;
  }
  return { tidyLabels, upsertPatient, setAddress, patient, listPatients, recentList, touchRecent, clearRecent, notesOf, addNote, editNote, binNote, imgOf, addImage, editImage, binImage, imageFile, bin, chartOf, addChart, editChart, binChart, fixesOf, setSurfaceFix, CONDITIONS, IMG_TYPES, MIME, UNID };
};
