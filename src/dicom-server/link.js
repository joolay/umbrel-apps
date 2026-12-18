"use strict";
const tidy = require("./tidyname");
// What BDS Database needs to link image patients to their eMD record: who has images here, one person's studies, and one picture.
// It can change two things: correct a person's name to the spelling in eMD (and put it back), and add a patient who is booked in eMD to DS Viewer.
// Keys: "v" + a DS Viewer patient uid, or "d" + the DICOM engine's patient id for studies that did not come from DS Viewer.
const KEY = /^(v[0-9a-f]{32}|d[0-9a-f]{8}(-[0-9a-f]{8}){4})$/, HEX = /^[0-9a-f]{32}$/, OID = /^[0-9a-f]{8}(-[0-9a-f]{8}){4}$/, SHOWN = 12;
const bad = (m, status) => Object.assign(new Error(m), { status: status || 400 });
const date = s => { const m = /^(\d{4})-?(\d\d)-?(\d\d)/.exec(String(s || "")); return m ? m[1] + "-" + m[2] + "-" + m[3] : ""; };

module.exports = function makeLink({ sync, orthanc, changed = () => {} }) {      // orthanc is null on a server without the DICOM engine
  let engine = { t: 0, list: [] };
  // studies that DS Viewer made are left out: those people are already listed from DS Viewer itself
  async function studiesOfEngine() {
    if (!orthanc) return []; if (Date.now() - engine.t < 15 * 60e3) return engine.list;
    const all = await orthanc.get("/studies?expand"), list = (Array.isArray(all) ? all : []).filter(s => s && s.ParentPatient && !sync.managesStudy((s.MainDicomTags || {}).StudyInstanceUID)); engine = { t: Date.now(), list }; return list;
  }
  function nameOf(pn) {      // DICOM: Family^Given^Middle^Prefix^Suffix; without ^ the order is unknown, the last word is taken as the surname
    const raw = String(pn || "").split("=")[0].trim(), p = raw.split("^").map(x => x.trim()); if (raw.includes("^")) return { first: [p[1], p[2]].filter(Boolean).join(" "), last: p[0] || "" };
    if (raw.includes(",")) { const i = raw.indexOf(","); return { first: raw.slice(i + 1).trim(), last: raw.slice(0, i).trim() }; } const w = raw.split(/\s+/); return { first: w.slice(0, -1).join(" "), last: w[w.length - 1] || "" };
  }
  async function people(all) {      // all: also DS Viewer patients without images
    const out = sync.linkPeople(all).map(p => Object.assign(p, { key: "v" + p.key, from: "DS Viewer" })); let warning = "";
    try {
      const by = new Map(); for (const s of await studiesOfEngine()) {
        const t = s.PatientMainDicomTags || {}, d = date((s.MainDicomTags || {}).StudyDate); let p = by.get(s.ParentPatient);
        if (!p) by.set(s.ParentPatient, p = { key: "d" + s.ParentPatient, from: "DICOM", ...nameOf(t.PatientName), number: t.PatientID || "", birth: date(t.PatientBirthDate), studies: 0, images: null, at: "" }); p.studies++; if (d > p.at) p.at = d;
      } out.push(...by.values());
    } catch (e) { warning = "The DICOM engine did not answer: " + String(e.message).slice(0, 120); }
    return { people: out, warning };
  }
  async function person(key) {
    if (!KEY.test(key)) throw bad("bad key"); const id = key.slice(1);
    if (key[0] === "v") { const r = sync.load(id); if (!r || r.kind !== "patient" || r.fields.Deleted) throw bad("no such patient", 404); const p = sync.look(id); return { key, first: p.first, last: p.last, number: p.number, studies: p.studies.map(s => ({ date: date(s.date), description: s.description, comment: s.comment, total: s.images.length, images: s.images.map(i => ({ id: i.uid, date: date(i.date), comment: i.comment, teeth: i.teeth, picture: i.picture })) })).filter(s => s.total) }; }
    const list = (await studiesOfEngine()).filter(s => s.ParentPatient === id); if (!list.length) throw bad("no such patient", 404); const t = list[0].PatientMainDicomTags || {}, studies = [];
    for (const s of list.sort((a, b) => String((b.MainDicomTags || {}).StudyDate || "").localeCompare(String((a.MainDicomTags || {}).StudyDate || "")))) {
      const m = s.MainDicomTags || {}, all = (await orthanc.get("/studies/" + s.ID + "/series?expand")).flatMap(x => x.Instances || []);      // a CBCT has hundreds of slices: only the first few are shown
      studies.push({ date: date(m.StudyDate), description: m.StudyDescription || "", comment: "", total: all.length, images: all.slice(0, SHOWN).map(i => ({ id: i, date: date(m.StudyDate), comment: "", teeth: [], picture: true })) });
    }
    return { key, ...nameOf(t.PatientName), number: t.PatientID || "", studies };
  }
  // a picture is only given together with the person it belongs to
  async function image(key, id, res) {
    if (!KEY.test(key)) throw bad("bad key"); const who = key.slice(1);
    if (key[0] === "v") { const i = HEX.test(id) && sync.load(id), p = sync.load(who); if (!i || i.kind !== "image" || i.fields.Deleted || i.fields.PatientUid !== who || !p || p.fields.Deleted) throw bad("no such image", 404); return sync.picture(id, res); }
    if (!orthanc || !OID.test(id)) throw bad("no such image", 404); const p = await orthanc.get("/instances/" + id + "/patient"); if (!p || p.ID !== who) throw bad("no such image", 404);
    return orthanc.pipeTo("GET", "/instances/" + id + "/preview?returnUnsupportedImage", res);
  }
  const text = (s, n) => String(s == null ? "" : s).replace(/[\x00-\x1f\x7f^=\\]/g, " ").replace(/\s+/g, " ").trim().slice(0, n), same = (a, b) => a.first === b.first && a.last === b.last;
  // studies that did not come from DS Viewer: the engine makes corrected copies first; the old ones only go when every image is there again
  async function renameStudies(id, old, to) {
    const studies = async () => (await orthanc.get("/patients/" + id + "/studies")) || [], size = async l => { let n = 0; for (const s of l) n += +((await orthanc.get("/studies/" + s.ID + "/statistics")) || {}).CountInstances || 0; return n; }, drop = async l => { for (const s of l) try { await orthanc.del("/studies/" + s.ID); } catch (e) { if (e.status !== 404) throw e; } };
    let list; try { list = await studies(); } catch (e) { throw e.status === 404 ? bad("no such patient", 404) : e; } if (!list.length) throw bad("no such patient", 404); const tags = list[0].PatientMainDicomTags || {};
    if (!String(tags.PatientID || "").trim()) throw bad("these studies have no patient number, so they may belong to several people. Correct the name on the Studies page of DICOM Server.", 409);
    if (list.some(s => sync.managesStudy((s.MainDicomTags || {}).StudyInstanceUID))) throw bad("DS Viewer has studies under the same patient number. Correct the name on the Studies page of DICOM Server.", 409);
    const ids = new Set(list.map(s => s.ID)), half = []; for (const s of list) { const r = await orthanc.request("GET", "/studies/" + s.ID + "/metadata/ModifiedFrom"); if (r.status === 200 && ids.has(r.body.toString("utf8").trim())) half.push(s); }      // copies of an earlier try that was interrupted
    if (half.length) { await drop(half); list = await studies(); }
    let done = 0; for (const s of list) { const t = await orthanc.get("/studies/" + s.ID + "/shared-tags?simplify"), n = t && typeof t.PatientName === "string" ? nameOf(t.PatientName) : null; if (n && same(n, to)) done++; else if (!n || !same(n, old)) throw bad("the studies under this patient number do not all have the same name. Correct them on the Studies page of DICOM Server.", 409); }
    if (done < list.length) {
      const before = new Set(list.map(s => s.ID)), n = await size(list), fresh = async () => (await studies()).filter(s => !before.has(s.ID)); let copy = [];
      try { await orthanc.post("/patients/" + id + "/modify", { Replace: { PatientName: to.last + "^" + to.first, PatientID: tags.PatientID }, Force: true, KeepSource: true, Asynchronous: false }, { timeout: 20 * 60000 }); copy = await fresh(); if (!n || copy.length !== list.length || await size(copy) !== n) throw new Error("The DICOM engine did not copy every image; the name was left as it was."); }
      catch (e) { try { await drop(await fresh()); } catch { /* cleaned up at the next try */ } throw e; }
      await drop(list);
    }
    await orthanc.post("/patients/" + id + "/reconstruct", {}, { timeout: 20 * 60000 });      // the engine keeps the name of the first study it ever saw until it is told to look again
  }
  // old: the name BDS saw; a name that somebody changed meanwhile is never overwritten
  const busy = new Map();
  async function rename(b) {
    const key = String(b.key || ""), old = { first: String((b.old || {}).first || ""), last: String((b.old || {}).last || "") }, to = { first: tidy(text(b.first, 60)), last: tidy(text(b.last, 60)) }; if (!KEY.test(key)) throw bad("bad key"); if (!to.first && !to.last) throw bad("give a name"); if (busy.has(key)) throw bad("this name is being corrected already", 503); const id = key.slice(1); busy.set(key, 1);
    try {
      if (key[0] === "v") {
        const r = sync.load(id); if (!r || r.kind !== "patient" || r.fields.Deleted) throw bad("no such patient", 404); const now = { first: r.fields.FirstName || "", last: r.fields.LastName || "" }; if (same(now, to)) return { ok: true, ...to };
        if (!same(now, old)) throw bad("the name was changed on a PC meanwhile", 409); sync.editing.change(id, { FirstName: to.first, LastName: to.last });
      } else { if (!orthanc) throw bad("no such patient", 404); await renameStudies(id, old, to); engine = { t: 0, list: [] }; }
      changed(); return { ok: true, ...to };
    } finally { busy.delete(key); }
  }
  // id: chosen by BDS before it asks, so that asking again after a lost answer never makes the same patient twice
  function add(b) {
    const id = String(b.id || ""), first = tidy(text(b.first, 60)), last = tidy(text(b.last, 60)); if (!HEX.test(id)) throw bad("bad id"); if (!first && !last) throw bad("give a name"); const r = sync.load(id); if (r) { if (r.kind !== "patient" || r.fields.Deleted) throw bad("this patient was deleted", 409); return { key: "v" + id }; }
    sync.editing.addPatient({ first, last, number: text(b.number, 60), comment: "", at: b.at }, id); return { key: "v" + id };
  }
  async function api(res, u, send, body) {
    const q = u.searchParams;
    try {
      if (body) return u.pathname === "/api/link/name" ? send(res, 200, await rename(body)) : u.pathname === "/api/link/new" ? send(res, 200, add(body)) : send(res, 405, { error: "look-ups only" });
      if (u.pathname === "/api/link/people") return send(res, 200, await people(q.get("all") === "1"));
      if (u.pathname === "/api/link/person") return send(res, 200, await person(q.get("key") || ""));
      if (u.pathname === "/api/link/image") return await image(q.get("key") || "", q.get("id") || "", res);
    } catch (e) { if (res.headersSent) return res.destroy(); return send(res, [400, 404, 409, 503].includes(e.status) ? e.status : 502, { error: String(e.message).slice(0, 200) }); }
    return send(res, 404, { error: "not found" });
  }
  return { api, people, person, rename, nameOf };
};
