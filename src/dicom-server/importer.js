"use strict";
// Batch import: uploaded files, zips, whole folders and a watched folder all go through the same tolerant pipeline.
//  1. zip -> unpacked (guarded against zip bombs and path tricks) and every file inside is imported
//  2. DICOM (also files with no .dcm name, no preamble, odd names like IM000001) -> straight to Orthanc
//  3. Orthanc refuses it -> repaired with pydicom (missing header, UIDs, patient data) and tried again
//  4. JPEG/PNG/BMP/TIFF pictures (intraoral camera, photos) -> turned into DICOM "XC" pictures, grouped per folder
//  5. anything else (viewers, text, DICOMDIR) is skipped and counted, never an error
const fs = require("fs"), path = require("path"), crypto = require("crypto"), { execFile } = require("child_process");
const yauzl = require("yauzl");

const SKIP_EXT = new Set(["exe", "dll", "ini", "db", "txt", "xml", "html", "htm", "js", "css", "json", "csv", "pdf", "log", "lnk", "url", "inf", "msi", "bat", "sys", "ico", "gif", "md", "docx", "xlsx", "ds_store", "tmp", "bak", "zone", "identifier"]);
const IMG = { jpeg: "image/jpeg", png: "image/png", bmp: "image/bmp", tiff: "image/tiff" };
const safeRel = r => String(r || "").replace(/\\/g, "/").split("/").filter(s => s && s !== "." && s !== ".." && !/^[a-z]:$/i.test(s)).join("/");
const sniff = h => {
  if (h.length >= 4 && h[0] === 0x50 && h[1] === 0x4b && (h[2] === 3 || h[2] === 5)) return "zip";
  if (h.length >= 132 && h.slice(128, 132).toString("latin1") === "DICM") return "dicom";
  if (h[0] === 0xff && h[1] === 0xd8 && h[2] === 0xff) return "jpeg";
  if (h.slice(0, 4).toString("latin1") === "\x89PNG") return "png";
  if (h[0] === 0x42 && h[1] === 0x4d) return "bmp";
  if ((h[0] === 0x49 && h[1] === 0x49 && h[2] === 0x2a) || (h[0] === 0x4d && h[1] === 0x4d && h[3] === 0x2a)) return "tiff";
  return "unknown";
};
const isTextual = h => { let bad = 0; for (let i = 0; i < Math.min(h.length, 200); i++) { const c = h[i]; if (c === 0 || (c < 9) || (c > 13 && c < 32 && c !== 27)) bad++; } return bad === 0 && h.length > 0; };
const nameFromFolder = f => { const s = String(f || "").split("/").pop().replace(/[_]+/g, " ").replace(/\s+/g, " ").trim(); return s; };
const idFromFolder = f => { const m = /(?:^|[^\d])(\d{3,12})(?!\d)/.exec(String(f || "")); return m ? m[1] : ""; };
const tidy = require("./tidyname"), dicomName = n => tidy(dicomNameRaw(n)), dicomNameRaw = n => { n = String(n || "").replace(/\d{3,12}/g, "").replace(/[()\[\]]/g, " ").replace(/\s+/g, " ").trim(); if (!n) return ""; if (n.includes(",")) { const [a, b] = n.split(",", 2); return (a.trim() + "^" + b.trim()).replace(/\s+/g, " "); } const p = n.split(" "); return p.length > 1 ? p[0] + "^" + p.slice(1).join(" ") : n; };

module.exports = function makeImporter({ orthanc, dataDir, log = () => {}, getSettings = () => ({}), python = "python3", repairPy = path.join(__dirname, "repair.py"), concurrency = 3, maxZipBytes = 40e9, maxZipFiles = 200000 }) {
  const jobs = new Map(), order = [];
  const failedDir = path.join(dataDir, "import-failed"), tmpRoot = path.join(dataDir, "import-tmp"), jobsFile = path.join(dataDir, "jobs.json");
  fs.mkdirSync(failedDir, { recursive: true }); fs.mkdirSync(tmpRoot, { recursive: true });
  try { for (const j of JSON.parse(fs.readFileSync(jobsFile, "utf8"))) { j.state = "done"; jobs.set(j.id, j); order.push(j.id); } } catch { /* none yet */ }
  const saveJobs = () => { try { fs.writeFileSync(jobsFile, JSON.stringify(order.slice(-30).map(id => { const j = jobs.get(id); return Object.assign({}, j, { queue: undefined, locks: undefined, studies: undefined, _sess: undefined, rows: j.rows.slice(0, 2000) }); }))); } catch { /* ignore */ } };
  let active = 0; const waiting = [];
  const slot = () => new Promise(r => { if (active < concurrency) { active++; r(); } else waiting.push(r); });
  const release = () => { const n = waiting.shift(); if (n) n(); else active--; };
  const locks = new Map();
  const withLock = (key, fn) => { const prev = locks.get(key) || Promise.resolve(); const next = prev.then(fn, fn); locks.set(key, next.catch(() => {})); return next; };

  function create(opts = {}, source = "upload") {
    const id = crypto.randomBytes(5).toString("hex");
    const s = getSettings();
    const j = { id, source, created: Date.now(), state: "receiving", opts: { patientMode: ["auto", "fixed", "folder"].includes(opts.patientMode) ? opts.patientMode : "auto", patientId: String(opts.patientId || "").slice(0, 64), patientName: String(opts.patientName || "").slice(0, 128), studyDesc: String(opts.studyDesc || "").slice(0, 128), convertImages: opts.convertImages !== undefined ? opts.convertImages !== false : s.convertImages !== false },
      counts: { received: 0, stored: 0, duplicate: 0, repaired: 0, converted: 0, skipped: 0, failed: 0 }, rows: [], moreRows: 0, closed: false, pending: 0, queue: [], studies: new Set(), series: {}, dir: path.join(tmpRoot, id) };
    if (j.opts.patientMode === "fixed" && !j.opts.patientId && !j.opts.patientName) j.opts.patientMode = "auto";
    fs.mkdirSync(j.dir, { recursive: true }); jobs.set(id, j); order.push(id);
    while (order.length > 60) jobs.delete(order.shift());
    return j;
  }
  const row = (j, rel, status, detail, study) => {
    j.counts[status === "stored" ? "stored" : status] = (j.counts[status] || 0) + 1;
    if (j.rows.length < 5000) j.rows.push({ file: rel, status, detail: detail || "", study: study || undefined }); else j.moreRows++;
  };
  const tick = j => { if (j.closed && j.pending === 0 && j.state !== "done") { j.state = "done"; j.finished = Date.now(); try { fs.rmSync(j.dir, { recursive: true, force: true }); } catch { /* ignore */ } saveJobs(); log("import", "Import " + j.id + " finished: " + summary(j)); } };
  const summary = j => { const c = j.counts; return c.stored + " new, " + c.duplicate + " already stored, " + c.repaired + " repaired, " + c.converted + " pictures converted, " + c.skipped + " skipped, " + c.failed + " failed"; };

  // add a file (already on disk) to a job. `own` = the importer may delete it afterwards. `done(status, detail)` is told the outcome (used by the watcher).
  function add(j, file, rel, { own = false, done, depth = 0 } = {}) {
    j.counts.received++; j.pending++;
    (async () => {
      await slot();
      let res = { status: "failed", detail: "unknown error" };
      try { res = await processFile(j, file, safeRel(rel) || path.basename(file), depth); } catch (e) { res = { status: "failed", detail: String(e && e.message || e).slice(0, 200), retry: /ECONNREFUSED|ENOTFOUND|EAI_AGAIN|did not answer|socket hang up/i.test(String(e && (e.code || e.message))) }; }
      finally { release(); }
      if (res.status !== "expanded") row(j, safeRel(rel), res.status, res.detail, res.study); else j.counts.received--; // the zip itself is not a file of its own
      if (res.study) j.studies.add(res.study);
      if (res.status === "failed" && own) { try { const to = path.join(failedDir, j.id, safeRel(rel)); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.renameSync(file, to); } catch { /* ignore */ } }
      else if (own) { try { fs.rmSync(file, { force: true }); } catch { /* ignore */ } }
      if (done) { try { done(res.status, res.detail, res.retry); } catch { /* ignore */ } }
      j.pending--; tick(j);
    })();
  }
  const close = j => { j.closed = true; tick(j); };

  function run(cmd, args, timeout = 120000) { return new Promise(resolve => execFile(cmd, args, { timeout, maxBuffer: 1 << 20 }, (err, out, errout) => resolve({ err, out: String(out || ""), errout: String(errout || "") }))); }
  async function repair(j, file, rel, force) {
    const out = path.join(j.dir, "fix-" + crypto.randomBytes(4).toString("hex") + ".dcm"), folder = path.posix.dirname(rel) === "." ? "" : path.posix.dirname(rel), o = j.opts;
    const args = [repairPy, file, out, "--study-key", (folder || j.id), "--study-desc", o.studyDesc || ""];
    let pid = o.patientId, pname = o.patientName;
    if (!force) { if (o.patientMode === "folder" || !pid) { pid = o.patientMode === "folder" ? (idFromFolder(folder) || pid) : pid; } if (!pname || o.patientMode === "folder") pname = o.patientMode === "folder" ? dicomName(nameFromFolder(folder)) : pname; }
    if (pid) args.push("--patient-id", pid); if (pname) args.push("--patient-name", pname); if (force) args.push("--force-patient");
    const r = await run(python, args); let info = null; try { info = JSON.parse(r.out.trim().split("\n").pop()); } catch { /* not JSON */ }
    if (!info || !info.ok) { try { fs.rmSync(out, { force: true }); } catch { /* ignore */ } return { ok: false, error: (info && info.error) || (r.err && r.err.code === "ENOENT" ? "python is not installed" : "could not read it as DICOM") }; }
    return { ok: true, file: out, fixed: info.fixed || [] };
  }
  async function post(file) {
    const r = await orthanc.postFile("/instances", file);
    if (r.status === 200 && r.data && r.data.ID) return { ok: true, status: r.data.Status === "AlreadyStored" ? "duplicate" : "stored", study: r.data.ParentStudy };
    return { ok: false, error: (r.data && (r.data.Message || r.data.Details)) || ("Orthanc answered " + r.status), http: r.status };
  }
  async function convertPicture(j, file, rel, kind) {
    const folder = path.posix.dirname(rel) === "." ? "" : path.posix.dirname(rel), o = j.opts;
    let name = o.patientMode === "fixed" ? o.patientName : (o.patientName && !folder ? o.patientName : dicomName(nameFromFolder(folder))), pid = o.patientMode === "fixed" ? o.patientId : (idFromFolder(folder) || o.patientId);
    if (!name) name = pid ? "Patient^" + pid : "Unassigned^Import"; if (!pid) pid = o.patientId || ("IMP-" + (folder ? crypto.createHash("sha1").update(folder).digest("hex").slice(0, 8) : j.id));
    const key = pid + "|" + folder, stat = fs.statSync(file); if (stat.size > 60e6) return { status: "failed", detail: "picture is larger than 60 MB" };
    const body = { Tags: { PatientName: name, PatientID: pid, Modality: "XC", StudyDescription: o.studyDesc || (folder ? nameFromFolder(folder) : "Imported pictures"), SeriesDescription: "Pictures", StudyDate: new Date(stat.mtimeMs).toISOString().slice(0, 10).replace(/-/g, "") }, Content: "data:" + IMG[kind] + ";base64," + fs.readFileSync(file).toString("base64") };
    return withLock(key, async () => {
      if (j.series[key]) body.Parent = j.series[key];
      const r = await orthanc.post("/tools/create-dicom", body, { timeout: 120000 });
      const inst = await orthanc.get("/instances/" + r.ID);
      if (!j.series[key]) j.series[key] = inst.ParentSeries;
      return { status: "converted", detail: "picture saved as DICOM for " + name.replace("^", " "), study: inst.ParentStudy };
    });
  }
  async function processFile(j, file, rel, depth) {
    const base = path.basename(rel).toLowerCase(), ext = base.includes(".") ? base.split(".").pop() : "";
    if (/(^|\/)__macosx(\/|$)/i.test(rel) || base === "dicomdir" || base === ".ds_store" || base === "thumbs.db" || base.startsWith("._")) return { status: "skipped", detail: base === "dicomdir" ? "DICOMDIR index (not an image)" : "system file" };
    const st = fs.statSync(file); if (!st.isFile() || st.size === 0) return { status: "skipped", detail: "empty file" };
    const fd = fs.openSync(file, "r"), head = Buffer.alloc(Math.min(st.size, 262)); fs.readSync(fd, head, 0, head.length, 0); fs.closeSync(fd);
    const kind = sniff(head);
    if (kind === "zip") {
      if (depth >= 3) return { status: "skipped", detail: "zip inside zip inside zip: not opened" };
      const dir = path.join(j.dir, "zip-" + crypto.randomBytes(4).toString("hex")); const files = await unzip(file, dir, maxZipBytes, maxZipFiles);
      const prefix = ext === "zip" ? rel.replace(/\.zip$/i, "") : rel;
      for (const f of files) add(j, f.path, prefix + "/" + f.rel, { own: true, depth: depth + 1 });
      j.counts.received += 0; row(j, rel, "skipped", "zip opened: " + files.length + " files inside"); j.counts.skipped--; return { status: "expanded" };
    }
    if (IMG[kind]) { if (!j.opts.convertImages) return { status: "skipped", detail: "picture (conversion is off)" }; return convertPicture(j, file, rel, kind); }
    if (kind !== "dicom" && SKIP_EXT.has(ext)) return { status: "skipped", detail: "not a DICOM file" };
    if (kind !== "dicom" && isTextual(head)) return { status: "skipped", detail: "text file" };
    let send = file, fixed = [], tmp = null;
    try {
      if (j.opts.patientMode === "fixed") {
        const r = await repair(j, file, rel, true); if (!r.ok) return kind === "dicom" ? { status: "failed", detail: "could not assign patient: " + r.error } : { status: "skipped", detail: "not a DICOM file" };
        send = tmp = r.file; fixed = ["patient"];
      }
      const first = await post(send);
      if (first.ok) return { status: fixed.length ? "repaired" : first.status, detail: fixed.length ? "assigned to " + (j.opts.patientName || j.opts.patientId) + (first.status === "duplicate" ? " (already stored)" : "") : (first.status === "duplicate" ? "already stored" : ""), study: first.study };
      if (first.http && first.http >= 500) throw Object.assign(new Error(first.error), { code: "ORTHANC" });
      if (tmp) return { status: "failed", detail: first.error };
      const r = await repair(j, file, rel, false);
      if (!r.ok) return kind === "dicom" ? { status: "failed", detail: "Orthanc: " + first.error + "; repair: " + r.error } : { status: "skipped", detail: "not a DICOM file" };
      tmp = r.file; const second = await post(tmp);
      if (second.ok) return { status: "repaired", detail: "repaired (" + (r.fixed.join(", ") || "re-written") + ")" + (second.status === "duplicate" ? ", already stored" : ""), study: second.study };
      return { status: "failed", detail: second.error };
    } finally { if (tmp) try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ } }
  }

  function unzip(zipPath, outDir, maxBytes, maxFiles) {
    return new Promise((resolve, reject) => {
      const out = []; let total = 0;
      yauzl.open(zipPath, { lazyEntries: true, autoClose: true }, (err, zf) => {
        if (err) return reject(new Error("zip cannot be opened: " + err.message));
        if (zf.entryCount > maxFiles) { zf.close(); return reject(new Error("zip has too many files")); }
        zf.on("error", reject); zf.on("end", () => resolve(out));
        zf.on("entry", entry => {
          const rel = safeRel(entry.fileName);
          if (/\/$/.test(entry.fileName) || !rel) return zf.readEntry();
          total += entry.uncompressedSize; if (total > maxBytes) { zf.close(); return reject(new Error("zip is too large when unpacked")); }
          const to = path.join(outDir, rel); if (!to.startsWith(outDir + path.sep)) return zf.readEntry();
          fs.mkdirSync(path.dirname(to), { recursive: true });
          zf.openReadStream(entry, (e2, rs) => { if (e2) return zf.readEntry(); const ws = fs.createWriteStream(to); rs.pipe(ws); ws.on("finish", () => { out.push({ path: to, rel }); zf.readEntry(); }); ws.on("error", reject); rs.on("error", reject); });
        });
        zf.readEntry();
      });
    });
  }
  // every file under a folder, depth-first, skipping the watcher's own folders
  function walk(dir, skip = () => false, rel = "", out = []) {
    let list = []; try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
    for (const d of list) { const p = path.join(dir, d.name), r = rel ? rel + "/" + d.name : d.name; if (skip(r, d)) continue; if (d.isDirectory()) walk(p, skip, r, out); else if (d.isFile()) out.push({ path: p, rel: r }); }
    return out;
  }
  function importFolder(dir, opts) {
    const files = walk(dir), j = create(opts, "folder"); j.opts.source = dir;
    const top = path.basename(dir);   // the folder's own name carries the patient ("Smith John 12345") for pictures and files without patient data
    for (const f of files) add(j, f.path, top + "/" + f.rel, { own: false }); close(j); return j;
  }

  // ---- watched folder: files dropped here (from the Windows PC, a USB stick, a scanner) are imported once they stop changing ----
  let seen = new Map(), timer = null, watching = false;
  function watch(dir, { intervalMs = 15000, settleMs = 8000 } = {}) {
    const doneDir = n => path.join(dir, n);
    fs.mkdirSync(dir, { recursive: true });
    const scan = async () => {
      const s = getSettings(); if (s.watch === false || watching) return; watching = true;
      try {
        try { await orthanc.get("/system"); } catch { return; }
        const skip = (r) => /^(_imported|_failed|_skipped)(\/|$)/.test(r) || r.startsWith(".");
        const now = Date.now(), batch = [], keep = new Map();
        for (const f of walk(dir, skip)) {
          let st; try { st = fs.statSync(f.path); } catch { continue; }
          const sig = st.size + ":" + st.mtimeMs, prev = seen.get(f.path); keep.set(f.path, sig);
          if (prev === sig && now - st.mtimeMs > settleMs) batch.push(f);
        }
        seen = keep;
        if (!batch.length) { prune(dir, skip); return; }
        const j = create({ patientMode: "auto" }, "watch"); j.opts.source = dir;
        const stamp = new Date().toISOString().slice(0, 10);
        for (const f of batch) {
          seen.delete(f.path);
          add(j, f.path, f.rel, { own: false, done: (status, detail, retry) => {
            if (retry) return;
            try {
              const dest = status === "failed" ? "_failed" : status === "skipped" ? "_skipped" : "_imported/" + stamp;
              if (status !== "failed" && status !== "skipped" && s.afterImport === "delete") fs.rmSync(f.path, { force: true });
              else { const to = path.join(doneDir(dest.split("/")[0]), ...dest.split("/").slice(1), f.rel); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.renameSync(f.path, to); if (status === "failed") fs.writeFileSync(to + ".reason.txt", detail || ""); }
            } catch { /* ignore */ }
          } });
        }
        close(j); log("import", "Watched folder: " + batch.length + " new files found");
      } finally { watching = false; }
    };
    timer = setInterval(() => scan().catch(() => {}), intervalMs); setTimeout(() => scan().catch(() => {}), 3000);
    return { scan, stop: () => clearInterval(timer) };
  }
  function prune(dir, skip) { // remove folders that were emptied by an import
    const rec = (d, rel) => { let list = []; try { list = fs.readdirSync(d, { withFileTypes: true }); } catch { return; } for (const e of list) if (e.isDirectory()) { const r = rel ? rel + "/" + e.name : e.name; if (skip(r)) continue; rec(path.join(d, e.name), r); try { fs.rmdirSync(path.join(d, e.name)); } catch { /* not empty */ } } };
    rec(dir, "");
  }
  // old leftovers: the moved/failed copies are kept `keepDays`, failed uploads 14 days
  function housekeeping(watchDir) {
    const days = Number(getSettings().keepDays) || 30, cut = Date.now() - days * 864e5;
    const sweep = (d, ms) => { let list = []; try { list = fs.readdirSync(d, { withFileTypes: true }); } catch { return; } for (const e of list) { const p = path.join(d, e.name); try { const st = fs.statSync(p); if (e.isDirectory()) { sweep(p, ms); try { fs.rmdirSync(p); } catch { /* not empty */ } } else if (st.mtimeMs < ms) fs.rmSync(p, { force: true }); } catch { /* ignore */ } } };
    sweep(failedDir, Date.now() - 14 * 864e5); sweep(tmpRoot, Date.now() - 864e5);
    if (watchDir) for (const n of ["_imported", "_failed", "_skipped"]) sweep(path.join(watchDir, n), cut);
  }
  const view = j => ({ id: j.id, source: j.source, created: j.created, finished: j.finished || null, state: j.state, opts: j.opts, counts: j.counts, pending: j.pending, summary: summary(j), studies: j.studies instanceof Set ? [...j.studies].slice(0, 50) : (j.studies || []), problems: j.rows.filter(r => r.status === "failed").slice(0, 100), rowCount: j.rows.length + (j.moreRows || 0) });
  const csv = j => ["file,status,detail"].concat(j.rows.map(r => [r.file, r.status, r.detail].map(x => '"' + String(x || "").replace(/"/g, '""') + '"').join(","))).join("\r\n");
  return { create, add, close, importFolder, watch, housekeeping, get: id => jobs.get(id), view, csv, list: () => order.slice().reverse().map(id => view(jobs.get(id))).filter(Boolean), unzip, sniff, walk };
};
module.exports.helpers = { sniff, dicomName, idFromFolder, nameFromFolder, safeRel };
