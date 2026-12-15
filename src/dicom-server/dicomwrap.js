"use strict";
// Wraps a DS Viewer JPEG in a DICOM file without touching the picture itself, so the exact original can be taken out again.
// UIDs are made from the record's own id: the same image always gets the same UIDs.
const crypto = require("crypto");
const uid = hex => "2.25." + BigInt("0x" + hex).toString();
const derived = (...p) => uid(crypto.createHash("sha256").update(p.join("|")).digest("hex").slice(0, 32));
const LONG = new Set(["OB", "OW", "SQ", "UN", "UT"]);
function el(g, e, vr, v) {
  let b = Buffer.isBuffer(v) ? v : vr === "US" ? (() => { const x = Buffer.alloc(2); x.writeUInt16LE(v); return x; })() : Buffer.from(String(v == null ? "" : v), "utf8");
  if (b.length % 2) b = Buffer.concat([b, Buffer.from([vr === "UI" || vr === "OB" ? 0 : 32])]);
  const h = Buffer.alloc(LONG.has(vr) ? 12 : 8); h.writeUInt16LE(g, 0); h.writeUInt16LE(e, 2); h.write(vr, 4, "latin1");
  if (LONG.has(vr)) h.writeUInt32LE(b.length, 8); else h.writeUInt16LE(b.length, 6);
  return Buffer.concat([h, b]);
}
// size, components and kind of JPEG; null when it is not a JPEG
function jpegInfo(b) {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  for (let i = 2; i + 9 < b.length;) {
    if (b[i] !== 0xff) return null; const m = b[i + 1]; if (m === 0xff) { i++; continue; } if (m === 1 || (m >= 0xd0 && m <= 0xd8)) { i += 2; continue; }
    const n = b.readUInt16BE(i + 2);
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) { const c = b[i + 9]; return { sof: m, bits: b[i + 4], rows: b.readUInt16BE(i + 5), cols: b.readUInt16BE(i + 7), comps: c, sub: c === 3 && b[i + 11] !== 0x11 }; }
    i += 2 + n;
  }
  return null;
}
// cut to a number of characters and drop what DICOM text may not hold
const txt = (s, n) => [...String(s == null ? "" : s).replace(/[\\\x00-\x1f\x7f]/g, " ").trim()].slice(0, n).join("");
const namePart = s => txt(s, 60).replace(/[\^=]/g, " ");
const dt = s => { const m = /^(\d{4})-(\d\d)-(\d\d)[ T](\d\d):(\d\d):(\d\d)/.exec(s || ""); return m ? { d: m[1] + m[2] + m[3], t: m[4] + m[5] + m[6] } : { d: "", t: "" }; };
const teeth = s => /^0[01]{32}$/.test(s || "") ? [...s].map((c, i) => c === "1" ? i : 0).filter(Boolean) : [];
const MODALITY = { 1: "IO", 2: "XC" };

// the facts that end up in the DICOM file: when this text changes, the file in Orthanc has to be made again
function facts(patient, study, image) {
  return { name: namePart(patient.LastName) + "^" + namePart(patient.FirstName), pid: txt(patient.PatientNo, 64), studyDate: study.StudyDate || "", studyDesc: txt(study.SDescription, 64), imageDate: image.ImageDate || "", mode: Number(image.AcquireMode) || 0, pos: Number(image.IArrayPos) || 0, teeth: teeth(image.TLocation), comment: txt(image.IComments, 1000), file: image.File };
}
function build(f, ids, jpeg) {
  const j = jpegInfo(jpeg); if (!j || j.bits !== 8 || (j.sof !== 0xc0 && j.sof !== 0xc1) || (j.comps !== 1 && j.comps !== 3)) return null;
  const ts = j.sof === 0xc0 ? "1.2.840.10008.1.2.4.50" : "1.2.840.10008.1.2.4.51", cls = "1.2.840.10008.5.1.4.1.1.7", sop = uid(ids.image), study = uid(ids.study), mod = MODALITY[f.mode] || "OT";
  const s = dt(f.studyDate), i = dt(f.imageDate), taken = f.mode === 1 || f.mode === 2 ? i : { d: "", t: "" }; // imported files: the moment the picture was taken is not known
  const comment = [f.teeth.length ? "Teeth " + f.teeth.join(", ") + " (Universal numbering)" : "", f.comment].filter(Boolean).join(". ");
  const meta = Buffer.concat([el(2, 1, "OB", Buffer.from([0, 1])), el(2, 2, "UI", cls), el(2, 3, "UI", sop), el(2, 0x10, "UI", ts), el(2, 0x12, "UI", "2.25.283694912773190348215509163577821940117"), el(2, 0x13, "SH", "DSVSYNC1")]);
  const ml = Buffer.alloc(4); ml.writeUInt32LE(meta.length); const gl = Buffer.concat([Buffer.from([2, 0, 0, 0]), Buffer.from("UL"), Buffer.from([4, 0]), ml]);
  const ds = [el(8, 5, "CS", "ISO_IR 192"), el(8, 8, "CS", "DERIVED\\SECONDARY"), el(8, 0x16, "UI", cls), el(8, 0x18, "UI", sop), el(8, 0x20, "DA", s.d)];
  if (taken.d) ds.push(el(8, 0x22, "DA", taken.d));
  ds.push(el(8, 0x23, "DA", i.d), el(8, 0x30, "TM", s.t)); if (taken.t) ds.push(el(8, 0x32, "TM", taken.t));
  ds.push(el(8, 0x33, "TM", i.t), el(8, 0x50, "SH", ""), el(8, 0x60, "CS", mod), el(8, 0x64, "CS", "WSD"), el(8, 0x90, "PN", ""), el(8, 0x1030, "LO", f.studyDesc));
  ds.push(el(0x10, 0x10, "PN", f.name), el(0x10, 0x20, "LO", f.pid || "DSV-" + ids.patient.slice(0, 12)), el(0x10, 0x30, "DA", ""), el(0x10, 0x40, "CS", ""));
  ds.push(el(0x20, 0xd, "UI", study), el(0x20, 0xe, "UI", derived("series", ids.study, mod)), el(0x20, 0x10, "SH", ""), el(0x20, 0x11, "IS", mod === "IO" ? 1 : mod === "XC" ? 2 : 3), el(0x20, 0x13, "IS", f.pos + 1), el(0x20, 0x20, "CS", ""));
  if (comment) ds.push(el(0x20, 0x4000, "LT", comment));
  ds.push(el(0x28, 2, "US", j.comps), el(0x28, 4, "CS", j.comps === 1 ? "MONOCHROME2" : j.sub ? "YBR_FULL_422" : "YBR_FULL")); if (j.comps === 3) ds.push(el(0x28, 6, "US", 0));
  ds.push(el(0x28, 0x10, "US", j.rows), el(0x28, 0x11, "US", j.cols), el(0x28, 0x100, "US", 8), el(0x28, 0x101, "US", 8), el(0x28, 0x102, "US", 7), el(0x28, 0x103, "US", 0), el(0x28, 0x2110, "CS", "01"));
  const pad = jpeg.length % 2, fl = Buffer.alloc(4); fl.writeUInt32LE(jpeg.length + pad);
  ds.push(Buffer.concat([Buffer.from([0xe0, 0x7f, 0x10, 0]), Buffer.from("OB"), Buffer.from([0, 0, 0xff, 0xff, 0xff, 0xff]), Buffer.from([0xfe, 0xff, 0, 0xe0, 0, 0, 0, 0]), Buffer.from([0xfe, 0xff, 0, 0xe0]), fl]));
  const head = Buffer.concat([Buffer.alloc(128), Buffer.from("DICM"), gl, meta, ...ds]);
  return { dicom: Buffer.concat([head, jpeg, Buffer.alloc(pad), Buffer.from([0xfe, 0xff, 0xdd, 0xe0, 0, 0, 0, 0])]), offset: head.length };
}
module.exports = { build, facts, jpegInfo, studyUid: uid };
