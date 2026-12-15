"use strict";
// Export studies to the Umbrel's Home folder so the practice PC (Handy Dentist, another viewer, a USB stick) can pick them up.
//  flat    = every image as its own .dcm file in one folder (what most "import from folder" buttons want)
//  dicomdir= DICOMDIR + DICOM/ folders like a patient CD
//  zip     = one zip per study
//  png     = pictures only
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const clean = s => String(s || "").replace(/\^+/g, " ").replace(/[^\p{L}\p{N} ._-]+/gu, "").replace(/\s+/g, " ").trim().slice(0, 60) || "unknown";
module.exports = function makeExporter({ orthanc, unzip, exportDir, tmpDir, log = () => {}, owner = null }) {
  const jobs = new Map(), order = [];
  const own = p => { if (owner) try { fs.chownSync(p, owner.uid, owner.gid); } catch { /* not root or unsupported */ } };
  const mk = d => { fs.mkdirSync(d, { recursive: true }); own(d); };
  function start(studyIds, layout = "flat") {
    layout = ["flat", "dicomdir", "zip", "png"].includes(layout) ? layout : "flat";
    const j = { id: crypto.randomBytes(4).toString("hex"), layout, state: "running", total: studyIds.length, done: 0, files: 0, folders: [], error: null, started: Date.now() };
    jobs.set(j.id, j); order.push(j.id); while (order.length > 30) jobs.delete(order.shift());
    (async () => {
      try {
        mk(exportDir);
        for (const id of studyIds) { await one(j, id); j.done++; }
        j.state = "done"; j.finished = Date.now(); log("export", "Exported " + j.done + " studies (" + layout + ") to " + exportDir);
      } catch (e) { j.state = "failed"; j.error = String(e.message || e).slice(0, 300); }
    })();
    return j;
  }
  async function one(j, id) {
    const st = await orthanc.get("/studies/" + id), p = st.PatientMainDicomTags || {}, m = st.MainDicomTags || {};
    const folderName = [clean(p.PatientName), clean(p.PatientID), clean(m.StudyDate), id.slice(0, 6)].join("_");
    const dir = path.join(exportDir, j.layout === "zip" ? "" : folderName); if (dir) mk(dir);
    if (j.layout === "zip") { const to = path.join(exportDir, folderName + ".zip"); await orthanc.download("/studies/" + id + "/archive", to); own(to); j.files++; j.folders.push(path.basename(to)); return; }
    if (j.layout === "dicomdir") {
      const tmp = path.join(tmpDir, "exp-" + crypto.randomBytes(4).toString("hex") + ".zip"); await orthanc.download("/studies/" + id + "/media", tmp);
      const files = await unzip(tmp, dir, 40e9, 200000); fs.rmSync(tmp, { force: true }); for (const f of files) own(f.path); j.files += files.length; j.folders.push(folderName); return;
    }
    const series = await orthanc.get("/studies/" + id + "/series?expand"); let n = 0;
    for (const s of series) {
      const sn = String((s.MainDicomTags || {}).SeriesNumber || "0").padStart(2, "0"), mod = (s.MainDicomTags || {}).Modality || "OT";
      const ins = await orthanc.get("/series/" + s.ID + "/instances");
      for (const i of ins.sort((a, b) => (+((a.MainDicomTags || {}).InstanceNumber) || 0) - (+((b.MainDicomTags || {}).InstanceNumber) || 0))) {
        n++; const name = mod + "_" + sn + "_" + String(n).padStart(4, "0") + (j.layout === "png" ? ".png" : ".dcm"), to = path.join(dir, name);
        await orthanc.download("/instances/" + i.ID + (j.layout === "png" ? "/preview" : "/file"), to).catch(e => { if (j.layout !== "png") throw e; }); own(to); j.files++;
      }
    }
    j.folders.push(folderName);
  }
  return { start, get: id => jobs.get(id), list: () => order.slice().reverse().map(id => jobs.get(id)) };
};
