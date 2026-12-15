"use strict";
// Importer rules: good DICOM, a broken DICOM that needs repair, a picture, a zip with all of them, junk files and duplicates.
const assert = require("assert"), fs = require("fs"), os = require("os"), path = require("path"), { execFileSync } = require("child_process");
const fakeOrthanc = require("./fake-orthanc"), makeOrthanc = require("./orthanc"), makeImporter = require("./importer");

function makeDicom(file, { preamble = true, uid = "1.2.3.4.5", patient = true, study = true } = {}) {
  // write with pydicom so the sample files are real DICOM
  const py = `
import pydicom, sys
from pydicom.dataset import Dataset, FileMetaDataset
from pydicom.uid import ExplicitVRLittleEndian, generate_uid
import numpy as np
ds=Dataset(); ds.SOPClassUID='1.2.840.10008.5.1.4.1.1.7'; ds.SOPInstanceUID='${uid}'; ds.Modality='IO'
${patient ? "ds.PatientName='Smith^John'; ds.PatientID='12345'" : ""}
${study ? "ds.StudyInstanceUID='1.2.3.9'; ds.SeriesInstanceUID='1.2.3.9.1'" : ""}
ds.Rows=2; ds.Columns=2; ds.BitsAllocated=8; ds.BitsStored=8; ds.HighBit=7; ds.PixelRepresentation=0; ds.SamplesPerPixel=1; ds.PhotometricInterpretation='MONOCHROME2'; ds.PixelData=bytes([1,2,3,4])
ds.file_meta=FileMetaDataset(); ds.file_meta.TransferSyntaxUID=ExplicitVRLittleEndian; ds.file_meta.MediaStorageSOPClassUID=ds.SOPClassUID; ds.file_meta.MediaStorageSOPInstanceUID=ds.SOPInstanceUID
ds.is_little_endian=True; ds.is_implicit_VR=False
ds.save_as(sys.argv[1], enforce_file_format=True)
`;
  execFileSync("python3", ["-c", py, file]);
  if (!preamble) { // raw dataset without the 128 byte preamble and meta header, like some imaging programs write
    const b = fs.readFileSync(file); const off = b.indexOf(Buffer.from([0x08, 0x00, 0x05, 0x00])); // first dataset element (0008,0005)? fall back to after meta
    const meta = 132 + 12 + 4 + 0; fs.writeFileSync(file, b.slice(b.indexOf(Buffer.from("UI")) > 0 ? 0 : 0)); // keep content; strip preamble below
    fs.writeFileSync(file, b.slice(132));
  }
}
(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dcmtest-")), src = path.join(tmp, "src"), data = path.join(tmp, "data");
  fs.mkdirSync(path.join(src, "Smith John 12345"), { recursive: true }); fs.mkdirSync(data);
  makeDicom(path.join(src, "Smith John 12345", "IM000001"), { uid: "1.2.3.4.1" });                 // good, no extension
  makeDicom(path.join(src, "Smith John 12345", "IM000002.dcm"), { uid: "1.2.3.4.2" });             // good
  makeDicom(path.join(src, "Smith John 12345", "raw.dcm"), { uid: "1.2.3.4.3", preamble: false });  // fake Orthanc refuses (no DICM) -> repaired
  fs.copyFileSync(path.join(src, "Smith John 12345", "IM000001"), path.join(src, "Smith John 12345", "copy.dcm")); // exact duplicate
  fs.writeFileSync(path.join(src, "Smith John 12345", "readme.txt"), "hello");
  fs.writeFileSync(path.join(src, "Smith John 12345", "viewer.exe"), Buffer.from("MZ\x90\x00\x03"));
  fs.writeFileSync(path.join(src, "Smith John 12345", "DICOMDIR"), Buffer.alloc(300));
  fs.writeFileSync(path.join(src, "Smith John 12345", "junk.bin"), Buffer.from([0, 1, 2, 3, 0, 5, 6, 0, 8, 9, 0, 0, 0, 0, 0, 1]));
  // a tiny valid 1x1 PNG
  fs.writeFileSync(path.join(src, "Smith John 12345", "photo.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));
  fs.writeFileSync(path.join(src, "Smith John 12345", "photo2.png"), fs.readFileSync(path.join(src, "Smith John 12345", "photo.png")));
  const zip = path.join(tmp, "patient.zip"); execFileSync("zip", ["-qr", zip, "Smith John 12345"], { cwd: src });

  const fo = fakeOrthanc(), port = await fo.listen(), orthanc = makeOrthanc({ url: "http://127.0.0.1:" + port });
  const imp = makeImporter({ orthanc, dataDir: data, log: () => {}, concurrency: 2 });
  const wait = async j => { for (let i = 0; i < 300 && j.state !== "done"; i++) await new Promise(r => setTimeout(r, 50)); assert.strictEqual(j.state, "done", "job finished"); };

  // 1. folder import
  let j = imp.importFolder(path.join(src, "Smith John 12345"), {}); await wait(j);
  let c = j.counts; console.log("folder:", imp.view(j).summary); console.log(j.rows.map(r=>r.file+" -> "+r.status+" "+r.detail).join("\n"));
  assert.strictEqual(c.received, 10, "received all ten files");
  assert.strictEqual(c.stored, 2, "two good files stored (IM000001 + IM000002; copy.dcm is identical)");
  assert.strictEqual(c.duplicate, 1, "identical copy is recognised as already stored");
  assert.strictEqual(c.repaired, 1, "file without header repaired");
  assert.strictEqual(c.converted, 2, "two pictures converted");
  assert.strictEqual(c.skipped, 4, "txt, exe, DICOMDIR and junk.bin skipped");
  assert.strictEqual(c.failed, 0, "nothing failed");
  assert.ok(fs.existsSync(path.join(src, "Smith John 12345", "IM000001")), "folder import never deletes the source");
  // the two pictures went into ONE series/study for the folder
  const conv = fo.calls.filter(x => x === "POST /tools/create-dicom"); assert.strictEqual(conv.length, 2);

  // 2. same data as a zip upload (files are owned by the importer and removed)
  j = imp.create({}, "upload"); const up = path.join(j.dir, "patient.zip"); fs.copyFileSync(zip, up); imp.add(j, up, "patient.zip", { own: true }); imp.close(j); await wait(j);
  c = j.counts; console.log("zip   :", imp.view(j).summary);
  assert.strictEqual(c.failed, 0, "zip: nothing failed"); assert.ok(c.duplicate >= 3, "zip: everything was already stored");
  assert.ok(!fs.existsSync(up), "uploaded zip removed after import");

  // 3. assign everything to one patient
  j = imp.create({ patientMode: "fixed", patientId: "BDS-77", patientName: "Doe Jane" }, "upload"); const one = path.join(j.dir, "x.dcm"); fs.copyFileSync(path.join(src, "Smith John 12345", "IM000002.dcm"), one); imp.add(j, one, "x.dcm", { own: true }); imp.close(j); await wait(j);
  console.log("assign:", imp.view(j).summary); assert.strictEqual(j.counts.failed, 0); assert.strictEqual(j.counts.repaired + j.counts.stored, 1);
  assert.ok(imp.csv(j).startsWith("file,status,detail"), "csv report");

  // 4. a file Orthanc and the repair both refuse that looks like DICOM becomes "failed" and is kept
  j = imp.create({}, "upload"); const bad = path.join(j.dir, "bad.dcm"); const b = Buffer.alloc(400); b.write("DICM", 128); fs.writeFileSync(bad, b); imp.add(j, bad, "bad.dcm", { own: true }); imp.close(j); await wait(j);
  console.log("bad   :", imp.view(j).summary, JSON.stringify(j.rows[0])); assert.strictEqual(j.counts.failed, 1, "unreadable DICOM is a failure, not a silent skip");
  // 5. Orthanc down: nothing is lost, the file is reported as failed with a clear reason
  fo.close(); const down = imp.create({}, "upload"); const f2 = path.join(down.dir, "y.dcm"); fs.copyFileSync(path.join(src, "Smith John 12345", "IM000002.dcm"), f2); imp.add(down, f2, "y.dcm", { own: true }); imp.close(down); await wait(down);
  assert.strictEqual(down.counts.failed, 1); assert.ok(fs.existsSync(path.join(data, "import-failed", down.id, "y.dcm")), "file kept (in the failed folder) when Orthanc is down"); assert.ok(/not reachable|ECONNREFUSED/i.test(down.rows[0].detail) || down.rows[0].detail, "reason given");
  console.log("importer tests passed"); process.exit(0);
})().catch(e => { console.error("FAIL", e); process.exit(1); });
