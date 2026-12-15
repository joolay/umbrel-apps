"use strict";
// HTTP-level checks: the guard header, status, the upload -> import flow, folder rules and the Orthanc pass-through.
const assert = require("assert"), fs = require("fs"), os = require("os"), path = require("path"), http = require("http"), { execFileSync } = require("child_process");
const fakeOrthanc = require("./fake-orthanc");
(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dcmsrv-")), fo = fakeOrthanc(), op = await fo.listen();
  Object.assign(process.env, { DATA_DIR: path.join(tmp, "data"), IMPORT_DIR: path.join(tmp, "in"), EXPORT_DIR: path.join(tmp, "out"), UMBREL_HOME: path.join(tmp, "home"), ORTHANC_URL: "http://127.0.0.1:" + op, ORTHANC_PASSWORD: "x", NO_WATCH: "1", PORT: "0" });
  fs.mkdirSync(path.join(tmp, "home", "Scans"), { recursive: true });
  const app = require("./server"), srv = app.server; await new Promise(r => srv.listen(0, "127.0.0.1", r)); const port = srv.address().port;
  const call = (method, p, body, headers = {}) => new Promise((resolve, reject) => { const r = http.request({ port, method, path: p, headers: Object.assign(method === "GET" ? {} : { "x-requested-with": "jz" }, body && !Buffer.isBuffer(body) ? { "content-type": "application/json" } : {}, headers) }, res => { const c = []; res.on("data", d => c.push(d)); res.on("end", () => { const t = Buffer.concat(c).toString(); let j = null; try { j = JSON.parse(t); } catch { /* not json */ } resolve({ status: res.statusCode, json: j, text: t, headers: res.headers }); }); }); r.on("error", reject); if (body) r.write(Buffer.isBuffer(body) ? body : JSON.stringify(body)); r.end(); });

  assert.strictEqual((await call("GET", "/healthz")).status, 200);
  let r = await call("GET", "/api/status"); assert.strictEqual(r.status, 200); assert.ok(r.json.orthanc.up, "Orthanc seen as up"); assert.strictEqual(r.json.aet, "UMBRELPACS"); assert.strictEqual(r.json.dicomPort, 4242);
  r = await call("POST", "/api/settings", { watch: false }, { "x-requested-with": "" }); assert.strictEqual(r.status, 403, "writes need the guard header");
  r = await call("PUT", "/api/settings", { keepDays: 9999, afterImport: "weird" }); assert.strictEqual(r.json.keepDays, 3650); assert.strictEqual(r.json.afterImport, "move", "settings are clamped");
  r = await call("GET", "/api/studies/not-an-id"); assert.strictEqual(r.status, 400);
  r = await call("GET", "/api/version"); assert.strictEqual(r.json.version, require("./package.json").version);
  r = await call("GET", "/api/modalities"); assert.strictEqual(r.json.modalities[0].name, "handy");
  r = await call("PUT", "/api/modalities/bad", { aet: "WAY_TOO_LONG_AE_TITLE", host: "1.2.3.4", port: 104 }); assert.strictEqual(r.status, 400, "AE title longer than 16 refused");
  r = await call("GET", "/api/folders?path=/etc"); assert.strictEqual(r.status, 400, "only shared folders can be browsed");
  r = await call("GET", "/api/folders?path=" + encodeURIComponent(path.join(tmp, "home"))); assert.deepStrictEqual(r.json.folders, ["Scans"]);
  r = await call("POST", "/api/import/folder", { path: "/etc" }); assert.strictEqual(r.status, 400, "importing from outside the shared folders refused");

  // upload flow: job -> PUT file -> finish -> report
  let job = (await call("POST", "/api/import/jobs", { patientMode: "auto" })).json; assert.ok(job.id);
  const py = 'import pydicom,sys\nfrom pydicom.dataset import Dataset,FileMetaDataset\nfrom pydicom.uid import ExplicitVRLittleEndian\nds=Dataset();ds.SOPClassUID="1.2.840.10008.5.1.4.1.1.7";ds.SOPInstanceUID="1.2.9.9";ds.PatientID="1";ds.PatientName="A^B";ds.StudyInstanceUID="1.2.9";ds.SeriesInstanceUID="1.2.9.1";ds.Modality="IO"\nds.file_meta=FileMetaDataset();ds.file_meta.TransferSyntaxUID=ExplicitVRLittleEndian;ds.file_meta.MediaStorageSOPClassUID=ds.SOPClassUID;ds.file_meta.MediaStorageSOPInstanceUID=ds.SOPInstanceUID\nds.is_little_endian=True;ds.is_implicit_VR=False\nds.save_as(sys.argv[1],enforce_file_format=True)';
  const f = path.join(tmp, "a.dcm"); execFileSync("python3", ["-c", py, f]);
  r = await call("PUT", "/api/import/jobs/" + job.id + "/file?name=" + encodeURIComponent("Patient/a.dcm"), fs.readFileSync(f), { "content-type": "application/octet-stream" }); assert.strictEqual(r.status, 200);
  r = await call("POST", "/api/import/jobs/" + job.id + "/finish", {}); 
  for (let i = 0; i < 100 && (await call("GET", "/api/import/jobs/" + job.id)).json.state !== "done"; i++) await new Promise(x => setTimeout(x, 50));
  r = await call("GET", "/api/import/jobs/" + job.id); assert.strictEqual(r.json.state, "done"); assert.strictEqual(r.json.counts.stored, 1); assert.strictEqual(r.json.studies.length, 1);
  r = await call("PUT", "/api/import/jobs/" + job.id + "/file?name=late.dcm", Buffer.from("x")); assert.strictEqual(r.status, 409, "no files after finish");
  r = await call("GET", "/api/import/jobs/" + job.id + "/report.csv"); assert.ok(r.text.includes("Patient/a.dcm"));

  // unknown paths go to Orthanc (its viewers live there), static files are ours
  r = await call("GET", "/stone-webviewer/index.html"); assert.strictEqual(r.status, 404); assert.ok(fo.calls.includes("GET /stone-webviewer/index.html"), "unknown paths are passed to Orthanc");
  if (fs.existsSync(path.join(__dirname, "public", "index.html"))) { r = await call("GET", "/"); assert.strictEqual(r.status, 200); assert.ok(/<title>DICOM Server/.test(r.text)); }
  console.log("server tests passed"); process.exit(0);
})().catch(e => { console.error("FAIL", e); process.exit(1); });
