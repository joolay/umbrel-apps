"use strict";
// What BDS Database needs to link image patients to their eMD record: who has images here, one person's studies, and one picture. Look-ups only.
// Keys: "v" + a DS Viewer patient uid, or "d" + the DICOM engine's patient id for studies that did not come from DS Viewer.
const KEY = /^(v[0-9a-f]{32}|d[0-9a-f]{8}(-[0-9a-f]{8}){4})$/, HEX = /^[0-9a-f]{32}$/, OID = /^[0-9a-f]{8}(-[0-9a-f]{8}){4}$/, SHOWN = 12;
const bad = (m, status) => Object.assign(new Error(m), { status: status || 400 });
const date = s => { const m = /^(\d{4})-?(\d\d)-?(\d\d)/.exec(String(s || "")); return m ? m[1] + "-" + m[2] + "-" + m[3] : ""; };

module.exports = function makeLink({ sync, orthanc }) {      // orthanc is null on a server without the DICOM engine
  let engine = { t: 0, list: [] };
  // studies that DS Viewer made are left out: those people are already listed from DS Viewer itself
  async function studiesOfEngine() {
    if (!orthanc) return []; if (Date.now() - engine.t < 5 * 60e3) return engine.list;
    const all = await orthanc.get("/studies?expand"), list = (Array.isArray(all) ? all : []).filter(s => s && s.ParentPatient && !sync.managesStudy((s.MainDicomTags || {}).StudyInstanceUID)); engine = { t: Date.now(), list }; return list;
  }
  function nameOf(pn) {      // DICOM: Family^Given^Middle^Prefix^Suffix; without ^ the order is unknown, the last word is taken as the surname
    const raw = String(pn || "").split("=")[0].trim(), p = raw.split("^").map(x => x.trim()); if (raw.includes("^")) return { first: [p[1], p[2]].filter(Boolean).join(" "), last: p[0] || "" };
    if (raw.includes(",")) { const i = raw.indexOf(","); return { first: raw.slice(i + 1).trim(), last: raw.slice(0, i).trim() }; } const w = raw.split(/\s+/); return { first: w.slice(0, -1).join(" "), last: w[w.length - 1] || "" };
  }
  async function people() {
    const out = sync.linkPeople().map(p => Object.assign(p, { key: "v" + p.key, from: "DS Viewer" })); let warning = "";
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
  async function api(res, u, send) {
    const q = u.searchParams;
    try {
      if (u.pathname === "/api/link/people") return send(res, 200, await people());
      if (u.pathname === "/api/link/person") return send(res, 200, await person(q.get("key") || ""));
      if (u.pathname === "/api/link/image") return await image(q.get("key") || "", q.get("id") || "", res);
    } catch (e) { if (res.headersSent) return res.destroy(); return send(res, e.status === 404 || e.status === 400 ? e.status : 502, { error: String(e.message).slice(0, 200) }); }
    return send(res, 404, { error: "not found" });
  }
  return { api, people, person, nameOf };
};
