"use strict";
// Sync hub: conflict rules, deletions, files, the single copy in Orthanc, and the encrypted port for the PCs.
const assert = require("assert"), fs = require("fs"), os = require("os"), path = require("path"), https = require("https"), crypto = require("crypto"), { Readable } = require("stream");
const fakeOrthanc = require("./fake-orthanc"), makeOrthanc = require("./orthanc"), makeSync = require("./sync"), wrap = require("./dicomwrap");
const id = () => crypto.randomBytes(16).toString("hex"), sha = b => crypto.createHash("sha256").update(b).digest("hex");
// smallest useful stand-in for a picture: real JPEG markers, odd length on purpose
const jpeg = n => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 40, 0, 60, 1, 1, 0x11, 0, 0xff, 0xda, 0, 2]), crypto.createHash("sha512").update("p" + n).digest(), Buffer.from([0xff, 0xd9])]);
let passed = 0; const ok = (c, m) => { assert.ok(c, m); passed++; }, eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); passed++; };
(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dsvsync-")), fo = fakeOrthanc(), port = await fo.listen(), orthanc = makeOrthanc({ url: "http://127.0.0.1:" + port });
  let clock = Date.now(); const mk = () => makeSync({ dataDir: tmp, orthanc, now: () => clock }); let s = mk();
  const A = s.addDevice("Surgery 1"), B = s.addDevice("Surgery 2"), seen = { [A.id]: 0, [B.id]: 0 };
  const ch = (d, kind, uid, fields, at) => ({ id: id(), kind, uid, fields, seen: seen[d.id], at: at || clock });
  const push = (d, ...c) => s.push(d.id, { now: clock, changes: c }), pull = d => { const r = s.pull(d.id, seen[d.id]); seen[d.id] = r.last; return r.records; }, both = () => { pull(A); pull(B); };
  const open = () => s.overview().conflicts, clear = () => open().forEach(c => s.settle(c.n, "keep")), F = u => s.load(u).fields;

  // plain travel from one PC to the other
  const p = id(), st = id(); push(A, ch(A, "patient", p, { FirstName: "Ann", LastName: "O'Neil", PatientNo: "A1", Deleted: 0 }), ch(A, "study", st, { PatientUid: p, StudyDate: "2026-12-15 10:00:00", Deleted: 0 }));
  eq(pull(B).map(r => r.kind), ["patient", "study"], "B hears about A's records in order"); pull(A); eq(pull(B), [], "nothing twice");
  const c1 = ch(A, "patient", p, { PComments: "x" }); push(A, c1); const last = s.pull(A.id, 0).last; push(A, c1); eq(s.pull(A.id, 0).last, last, "a repeated push changes nothing"); both();

  // different fields: both kept, no conflict; same field: newest wins and the other is listed
  push(A, ch(A, "patient", p, { FirstName: "Anna" })); push(B, ch(B, "patient", p, { LastName: "Neil" })); eq([F(p).FirstName, F(p).LastName, open().length], ["Anna", "Neil", 0]); both();
  const ca = ch(A, "patient", p, { PatientNo: "late" }, clock + 5000), cb = ch(B, "patient", p, { PatientNo: "early" }, clock); clock += 6000; push(A, ca); push(B, cb);
  eq([F(p).PatientNo, open().length, open()[0].kept, open()[0].other], ["late", 1, "late", "early"], "newest wins whatever the order of arrival"); ok(pull(B).some(r => r.uid === p && r.fields.PatientNo === "late"), "the loser is told");
  s.settle(open()[0].n, "other"); eq([F(p).PatientNo, open().length], ["early", 0], "the owner can pick the other value"); both();
  push(A, ch(A, "patient", p, { PatientNo: "1" })); push(A, ch(A, "patient", p, { PatientNo: "2" })); eq(open().length, 0, "a PC never conflicts with itself"); both();
  // a PC whose clock runs a year ahead does not win by that
  const wrong = { id: id(), kind: "patient", uid: p, fields: { PatientNo: "wrongclock" }, seen: seen[B.id], at: clock + 365 * 864e5 - 60000 }; push(A, ch(A, "patient", p, { PatientNo: "right" })); s.push(B.id, { now: clock + 365 * 864e5, changes: [wrong] }); eq(F(p).PatientNo, "right", "clock error is corrected"); clear(); both();

  // deletions
  push(A, ch(A, "patient", p, { PComments: "new note" })); push(B, ch(B, "patient", p, { Deleted: 1 })); eq([F(p).Deleted, open()[0].type], [0, "delete"], "not deleted when changed elsewhere"); ok(pull(B).some(r => r.uid === p && r.fields.Deleted === 0), "the deleting PC gets it back"); clear(); both();
  push(B, ch(B, "patient", p, { Deleted: 1 })); const st2 = id(); push(A, ch(A, "study", st2, { PatientUid: p, StudyDate: "2026-12-15 11:00:00", Deleted: 0 })); eq([F(p).Deleted, open()[0].type], [0, "restored"], "new work on a deleted patient brings the patient back"); clear(); both();
  push(B, ch(B, "patient", p, { Deleted: 1 })); eq(F(p).Deleted, 1, "a normal deletion works"); both(); eq(s.bin()[0].uid, p); s.restore(p); eq(F(p).Deleted, 0, "and can be undone"); both();
  push(A, ch(A, "study", st2, { SComments: "busy" })); push(B, ch(B, "patient", p, { Deleted: 1 })); eq(F(p).Deleted, 0, "patient stays when a study was changed elsewhere"); clear(); both();

  // pictures: one copy, in Orthanc, byte for byte
  const pic = jpeg(1), name = sha(pic) + ".jpg", im = id(); ok(pic.length % 2 === 1, "odd length");
  push(A, ch(A, "image", im, { PatientUid: p, StudyUid: st, File: name, ImageDate: "2026-12-15 10:01:00", AcquireMode: 1, TLocation: "0001001" + "0".repeat(26), Deleted: 0 })); eq(s.needed(), [name], "the hub asks for the file");
  await assert.rejects(s.putFile(name, Readable.from([Buffer.from("damaged")])), /damaged/); eq(s.needed().length, 1, "a damaged upload is refused");
  await s.putFile(name, Readable.from([pic.subarray(0, 9), pic.subarray(9)])); await s.feedSoon(); await s.feedSoon();
  eq(s.fileRow(name).local, 0, "the hub's own copy is gone"); eq(fs.existsSync(path.join(tmp, "sync/files", name.slice(0, 2), name)), false); ok(Buffer.compare((await s.readFile(name)).body, pic) === 0, "identical picture out of Orthanc");
  const inst = () => [...fo.instances.values()].map(x => x.body.toString("latin1")); eq(inst().length, 1); ok(/IS..1 /.test(inst()[0]) && inst()[0].includes("Neil^Anna") && inst()[0].includes("Teeth 3, 6"), "patient and teeth are in the DICOM file");
  both(); push(A, ch(A, "patient", p, { FirstName: "Zoë" })); await s.feedSoon(); await s.feedSoon(); ok(inst().length === 1 && Buffer.from(inst()[0], "latin1").includes("Neil^Zoë"), "renaming updates Orthanc, still one copy"); ok(Buffer.compare((await s.readFile(name)).body, pic) === 0);
  both(); push(A, ch(A, "image", im, { Deleted: 1 })); await s.feedSoon(); await s.feedSoon(); eq([fo.instances.size, s.fileRow(name).local], [0, 1], "deleted images leave Orthanc but stay in the bin");
  s.restore(im); await s.feedSoon(); await s.feedSoon(); eq([fo.instances.size, s.fileRow(name).local], [1, 0], "and come back"); both();
  ok(s.managesStudy(wrap.studyUid(st)) && !s.managesStudy("1.2.3") && !s.managesStudy("2.25.5"));
  // removed by hand in Orthanc: the PCs are asked for the file again
  fo.instances.clear(); await s.audit(); eq(s.needed(), [name]); await s.putFile(name, Readable.from([pic])); await s.feedSoon(); await s.feedSoon(); eq(fo.instances.size, 1, "put back");
  // Orthanc altering a file: the hub keeps its own copy
  const real = orthanc.request; const pic2 = jpeg(2), n2 = sha(pic2) + ".jpg", im2 = id(); orthanc.request = async (m, u, o) => { const r = await real(m, u, o); if (/\/file$/.test(u)) r.body = Buffer.alloc(r.body.length); return r; };
  push(A, ch(A, "image", im2, { PatientUid: p, StudyUid: st, File: n2, Deleted: 0 })); await s.putFile(n2, Readable.from([pic2])); await s.feedSoon(); await s.feedSoon(); eq(s.fileRow(n2).local, 1, "kept because the check failed"); orthanc.request = real;
  // Orthanc down, then back
  const pic3 = jpeg(3), n3 = sha(pic3) + ".jpg"; orthanc.request = async () => { throw new Error("ECONNREFUSED"); }; push(A, ch(A, "image", id(), { PatientUid: p, StudyUid: st, File: n3, Deleted: 0 })); await s.putFile(n3, Readable.from([pic3])); await s.feedSoon(); await s.feedSoon(); eq([s.fileRow(n3).local, s.overview().waiting], [1, 1]); orthanc.request = real; await s.feedSoon(); eq([s.fileRow(n3).local, s.overview().waiting], [0, 0], "caught up after Orthanc returned");
  // a type the viewers cannot show is kept as a file
  const avi = Buffer.from("RIFFxxxxAVI video"), n4 = sha(avi) + ".avi"; push(A, ch(A, "image", id(), { PatientUid: p, StudyUid: st, File: n4, Deleted: 0 })); await s.putFile(n4, Readable.from([avi])); await s.feedSoon(); await s.feedSoon(); ok((await s.readFile(n4)).path && s.overview().missing === 0);

  // the same person entered twice
  const d1 = id(); push(B, ch(B, "patient", d1, { FirstName: "ZOE", LastName: "neil", PatientNo: "B7", Deleted: 0 })); eq(s.overview().duplicates.length, 1, "possible duplicate listed"); const st3 = id(); push(B, ch(B, "study", st3, { PatientUid: d1, Deleted: 0 }));
  s.merge(d1, p); eq([F(st3).PatientUid, F(d1).Deleted, s.overview().duplicates.length], [p, 1, 0], "merged"); both();
  const d2 = id(); push(B, ch(B, "patient", d2, { FirstName: "Zoe", LastName: "Neil", PatientNo: "B8", Deleted: 0 })); s.notDuplicate(s.overview().duplicates[0].key); eq(s.overview().duplicates.length, 0, "two people with one name can be kept apart");

  // a merge can be looked at first and undone afterwards
  const m1 = id(), m2 = id(), ms1 = id(), ms2 = id(), mi = id(); push(A, ch(A, "patient", m1, { FirstName: "Mo", LastName: "Merge", PatientNo: "M1", PComments: "allergy", Deleted: 0 }), ch(A, "patient", m2, { FirstName: "M", LastName: "Merge", PatientNo: "M1", Deleted: 0 }), ch(A, "study", ms1, { PatientUid: m1, StudyDate: "2026-01-01", Deleted: 0 }), ch(A, "study", ms2, { PatientUid: m2, StudyDate: "2026-02-01", Deleted: 0 }), ch(A, "image", mi, { PatientUid: m2, StudyUid: ms2, File: name, TLocation: "0010", IComments: "c", Deleted: 0 }));
  const lk = s.look(m2); eq([lk.studies.length, lk.studies[0].images[0].teeth, lk.studies[0].images[0].picture, s.look(m1).comment], [1, [2], true, "allergy"], "both records can be compared"); assert.throws(() => s.look(ms1), /no such/);
  const mg = s.merge(m2, m1); both(); const after1 = id(); push(B, ch(B, "study", after1, { PatientUid: m1, StudyDate: "2026-03-01", Deleted: 0 })); eq([F(mi).PatientUid, F(m2).Deleted, s.bin().some(x => x.uid === m2), s.overview().merges[0].n], [m1, 1, false, mg.n], "merged, and not offered in the bin");
  s.unmerge(mg.n); eq([F(ms1).PatientUid, F(ms2).PatientUid, F(mi).PatientUid, F(m2).Deleted, F(after1).PatientUid], [m1, m2, m2, 0, m1], "undo gives each record its own work back"); eq(F(mi).StudyUid, ms2); assert.throws(() => s.unmerge(mg.n), /already/); eq(s.overview().duplicates.length, 1, "and the pair is listed again"); s.notDuplicate(s.overview().duplicates[0].key); both();
  const m3 = id(); push(A, ch(A, "patient", m3, { FirstName: "Mo3", LastName: "X", Deleted: 0 })); const g1 = s.merge(m2, m1), g2 = s.merge(m1, m3); assert.throws(() => s.unmerge(g1.n), /newer/); s.unmerge(g2.n); s.unmerge(g1.n); eq([F(ms2).PatientUid, F(ms1).PatientUid], [m2, m1], "chained merges come apart in order"); both();

  // archive: only after ten quiet years, never by a guess, and new work brings the patient back
  const ago = (y, d = 0) => { const t = new Date(clock); t.setFullYear(t.getFullYear() - y); t.setDate(t.getDate() - d); return t.toISOString().slice(0, 10) + " 09:00:00"; };
  const mkp = (no, created, study) => { const u = id(), t = id(); push(A, ch(A, "patient", u, { FirstName: no, LastName: "Arch", PatientNo: no, PCreatedOn: created, Deleted: 0 }), ...(study ? [ch(A, "study", t, { PatientUid: u, StudyDate: study, Deleted: 0 })] : [])); return [u, t]; };
  const [o1, o1s] = mkp("R1", ago(20), ago(12)), [o2] = mkp("R2", ago(20), ago(9)), [o3] = mkp("R3", "", ""), [o4] = mkp("R4", ago(20), "unknown"), [o5] = mkp("R5", ago(15), ""), [o6] = mkp("R6", ago(20), ago(11)); both(); const q10 = () => s.quiet(10).map(x => x.uid);
  for (const y of [9, 0, "", "abc", 10.5, null]) assert.throws(() => s.quiet(y), /10 years or more/); eq([o1, o2, o3, o4, o5, o6].map(u => q10().includes(u)), [true, false, false, false, true, true], "recent, undated and unreadable ones are never offered");
  push(A, ch(A, "patient", o6, { PComments: "phoned" })); push(A, ch(A, "patient", o6, { PComments: "phoned again" })); ok(!q10().includes(o6), "a later change counts as work"); assert.throws(() => s.archive(10, [o1, o2]), /changed/); eq(F(o1).Archived, undefined, "a wrong list archives nobody");
  const np = s.overview().patients; s.archive(10, [o1, o5], true); eq([s.overview().patients, s.overview().archived, F(o1).Archived, F(o1).Deleted, s.archived("r1").length], [np - 2, 2, 2, 0, 1], "archived, not deleted"); ok(!q10().includes(o1)); both(); ok(!s.bin().some(x => x.uid === o1));
  push(B, ch(B, "study", id(), { PatientUid: o1, StudyDate: "2026-12-15 08:00:00", Deleted: 0 })); eq([F(o1).Archived, s.overview().archived], [0, 1], "new work brings the patient back"); s.unarchive(o5); eq([F(o5).Archived, s.overview().archived], [0, 0], "and the owner can"); assert.throws(() => s.unarchive(o5), /not in/); clear(); both();

  // archive file: nothing leaves the server unless a PC confirmed every image, and only after the waiting time
  const o7 = id(), t7 = id(), i7 = id(), pic7 = jpeg(7), n7 = sha(pic7) + ".jpg", zip = "DS Viewer Archive 2026-12-15 101112.zip"; push(A, ch(A, "patient", o7, { FirstName: "Usb", LastName: "Arch", PatientNo: "R7", PCreatedOn: ago(20), Deleted: 0 }), ch(A, "study", t7, { PatientUid: o7, StudyDate: ago(14), Deleted: 0 }), ch(A, "image", i7, { PatientUid: o7, StudyUid: t7, File: n7, ImageDate: ago(14), AcquireMode: 1, Deleted: 0 })); await s.putFile(n7, Readable.from([pic7])); await s.feedSoon(); await s.feedSoon(); both(); const inst0 = fo.instances.size;
  eq(s.stored({ years: 10, archive: zip, patients: [o7, o2], files: [] }), { archived: 0, skipped: [o7, o2] }, "refused while an image is not in the file"); assert.throws(() => s.stored({ years: 5, archive: zip, patients: [o7], files: [n7] }), /10 years/); assert.throws(() => s.stored({ years: 10, archive: "../x.zip", patients: [o7], files: [n7] }), /bad/);
  eq(s.stored({ years: 10, archive: zip, patients: [o7], files: [n7] }), { archived: 1, skipped: [] }); eq([F(o7).Archived, F(o7).ArchivedIn, s.archived("r7")[0].file], [3, zip, zip], "archived, with the name of the file"); await s.feedSoon(); await s.feedSoon(); ok(!!(await s.readFile(n7)), "still here at first"); s.unarchive(o7); eq([F(o7).Archived, F(o7).ArchivedIn], [0, null], "until then no file is needed to bring it back");
  clock += 31 * 864e5; await s.feedSoon(); await s.feedSoon(); ok(!!(await s.readFile(n7)), "a patient who was brought back keeps the images"); both(); s.stored({ years: 10, archive: zip, patients: [o7], files: [n7] }); clock += 31 * 864e5; await s.feedSoon(); await s.feedSoon();
  eq([fo.instances.size, s.fileRow(n7), s.needed(), s.overview().waiting, s.health().waiting], [inst0 - 1, undefined, [], 0, 0], "then the images leave the server and Orthanc, without alarms"); assert.throws(() => s.unarchive(o7), /only in DS Viewer Archive/); both();
  push(B, ch(B, "study", id(), { PatientUid: o7, StudyDate: "2026-12-15 08:00:00", Deleted: 0 })); eq([F(o7).Archived, s.overview().recall.length, s.needed()], [0, 1, [n7]], "new work: the page says which file is needed"); await s.putFile(n7, Readable.from([pic7])); await s.feedSoon(); await s.feedSoon(); eq([fo.instances.size, s.overview().recall.length, Buffer.compare((await s.readFile(n7)).body, pic7)], [inst0, 0, 0], "and the image is back in Orthanc"); clear(); both();

  // the DS Viewer page: every image in the frame it has on the PCs
  { const fp = id(), fs1 = id(), im = [id(), id(), id(), id(), id()].sort(), fl = im.map((u, n) => [jpeg("f" + n), n === 3 ? ".avi" : ".jpg"]).map(([b, e]) => [b, sha(b) + e]), add = (n, pos, t) => ch(A, "image", im[n], { PatientUid: fp, StudyUid: fs1, File: fl[n][1], IArrayPos: pos, AcquireMode: 1, ImageDate: "2026-12-16 08:0" + t + ":00", TLocation: n ? "" : "0011" + "0".repeat(29), Deleted: 0 });
    push(A, ch(A, "patient", fp, { FirstName: "Fay", LastName: "Frame-Test", PatientNo: "F1", PCreatedOn: "2026-12-16 08:00:00", Deleted: 0 }), ch(A, "study", fs1, { PatientUid: fp, StudyDate: "2026-12-16 08:00:00", SAlignment: 6, SDescription: "1 rows, 4 columns", Deleted: 0 }), add(0, 2, 1), add(1, 2, 3), add(2, 0, 2), add(3, 9, 4), add(4, 3, 5)); for (const n of [0, 1, 2, 3]) await s.putFile(fl[n][1], Readable.from([fl[n][0]]));
    const v = s.frames(fs1), at = u => v.images.find(i => i.uid === u); eq([v.count, v.layout, v.patient.last], [4, 6, "Frame-Test"], "layout code 6 has four frames"); eq(im.map(u => at(u).pos), [2, 1, 0, -1, 3], "the earliest keeps its frame, a later one takes the next empty one, the rest is counted"); eq([at(im[0]).teeth, at(im[0]).kind, at(im[3]).kind, at(im[4]).here], [[2, 3], "picture", "video", false]);
    eq(s.patients("frametest fay").items.map(x => x.uid), [fp], "found by name in either order"); eq([s.patients("F1").items[0].studies[0].images, s.patients("nobody here").total], [5, 0]); ok(s.patients("", 1).items[0].uid === fp && s.patients("", 1).items.length === 1 && s.patients("").total > 1, "newest first"); eq(s.studyOf(wrap.studyUid(fs1)), fs1);
    ok(!s.patients("").items.some(x => x.archived) && s.patients("").items.every(x => !F(x.uid).Deleted), "archived and deleted patients are not listed"); push(A, ch(A, "study", fs1, { Deleted: 1 })); assert.throws(() => s.frames(fs1), /no such/); assert.throws(() => s.frames(fp), /no such/); push(A, ch(A, "patient", fp, { Deleted: 1 })); await s.putFile(fl[4][1], Readable.from([fl[4][0]])); await s.feedSoon(); await s.feedSoon(); clear(); both(); }

  // damage: found, never handed out, never overwrites, repaired by a PC
  await s.feedSoon(); await s.feedSoon(); const stored = path.join(tmp, "sync/files", n4.slice(0, 2), n4), rot = Buffer.from(avi); rot[9] ^= 1; fs.writeFileSync(stored, rot); eq(await s.readFile(n4), null, "a file that changed on the disk is not handed out"); ok(fs.existsSync(path.join(tmp, "sync/damaged", n4)), "it is set aside"); eq([s.needed(), s.health().waiting], [[n4], 1], "the PCs are asked for a good one");
  await assert.rejects(s.putFile(n4, Readable.from([rot])), /damaged/); await s.putFile(n4, Readable.from([avi])); eq([s.needed().length, s.health().waiting, s.health().repaired >= 1], [0, 0, true], "repaired"); ok(Buffer.compare(fs.readFileSync(stored), avi) === 0);
  const dam = [...fo.instances.values()].find(x => x.body.includes(pic3)), at = dam.body.indexOf(pic3) + 30; dam.body = Buffer.from(dam.body); dam.body[at] ^= 1; clock += 1000; eq(await s.check(1e9, 0), 1, "the regular check finds a picture that changed inside Orthanc"); eq(s.needed(), [n3]); await s.putFile(n3, Readable.from([pic3])); await s.feedSoon(); await s.feedSoon(); ok(Buffer.compare((await s.readFile(n3)).body, pic3) === 0 && s.fileRow(n3).local === 0, "and it is good again, in Orthanc"); eq([await s.check(1e9, 0), s.health().waiting], [0, 0], "all other files are fine");

  // bad input
  for (const c of [{ id: id(), kind: "patient", uid: "x", fields: {} }, { id: id(), kind: "patient", uid: id(), fields: { Nope: 1 } }, { id: id(), kind: "image", uid: id(), fields: { File: "../../etc/passwd" } }]) assert.throws(() => s.push(A.id, { changes: [c] }));
  const n0 = s.overview().patients; assert.throws(() => s.push(A.id, { changes: [ch(A, "patient", id(), { FirstName: "half" }), { id: "bad" }] })); eq(s.overview().patients, n0, "a bad batch is refused whole"); assert.throws(() => s.pull(A.id, 1e9), /older/);

  // a PC offers its whole copy again (hub restored from a backup): the newest value wins, whoever sends it
  both(); const pb = id(); push(A, ch(A, "patient", pb, { FirstName: "Old", LastName: "Q", Deleted: 0 })); both(); const tOld = clock; clock += 9000; push(A, ch(A, "patient", pb, { LastName: "New" })); both();
  const whole = (f, ats) => s.push(B.id, { now: clock, changes: [{ id: id(), kind: "patient", uid: pb, fields: f, seen: 0, at: 1, ats }] }); whole({ LastName: "Q" }, { LastName: tOld }); eq(F(pb).LastName, "New", "an old copy does not overwrite"); clear();
  whole({ FirstName: "Newer" }, { FirstName: clock }); eq(F(pb).FirstName, "Newer", "a newer copy does"); clear(); const C = s.addDevice("Surgery 3"); assert.throws(() => s.pull(C.id, 5), /older/); eq(s.pull(C.id, 0).records.length > 0, true); both();

  // the encrypted port
  const srv = s.server(); await new Promise(r => srv.listen(0, "127.0.0.1", r)); const [key, fp] = A.code.split(".");
  const call = (m, u, o = {}) => new Promise((res, rej) => { const r = https.request({ port: srv.address().port, host: "127.0.0.1", method: m, path: u, rejectUnauthorized: false, headers: Object.assign({ authorization: "Bearer " + (o.key || key) }, o.body ? { "content-length": o.body.length } : {}) }, x => { const c = [], cert = x.socket.getPeerCertificate(); x.on("data", d => c.push(d)); x.on("end", () => res({ status: x.statusCode, body: Buffer.concat(c), fp: (cert.fingerprint256 || "").replace(/:/g, "").toLowerCase() })); }); r.on("error", rej); r.end(o.body); });
  const hello = await call("GET", "/sync/hello"); eq([hello.status, hello.fp], [200, fp], "the pairing code carries the right fingerprint"); eq((await call("GET", "/sync/hello", { key: "0".repeat(48) })).status, 401);
  const t0 = Date.now(), l = JSON.parse(hello.body).last, w = call("GET", "/sync/wait?since=" + l); setTimeout(() => push(B, ch(B, "patient", d2, { FirstName: "Zora" })), 300); ok(JSON.parse((await w).body).last > l && Date.now() - t0 >= 250 && Date.now() - t0 < 3000, "news arrives at once, not before");
  const big = crypto.randomBytes(3e6), bn = sha(big) + ".bin"; eq((await call("PUT", "/sync/files/" + bn, { body: big })).status, 200); ok(Buffer.compare((await call("GET", "/sync/files/" + bn)).body, big) === 0); eq((await call("GET", "/sync/files/" + "0".repeat(64) + ".jpg")).status, 404); eq((await call("GET", "/sync/files/..%2f..%2fsync.db")).status, 404);
  const sb = Buffer.from(JSON.stringify({ used: 5, free: 7e9, total: 1e12, damaged: 1, backup: "2026-12-15 10:00", junk: "x" })); eq((await call("POST", "/sync/status", { body: sb })).status, 200); const ds = s.overview().devices.find(d => d.id === A.id).status; eq([ds.free, ds.damaged, ds.junk], [7e9, 1, undefined], "a PC reports its space and health");
  s.removeDevice(A.id); eq((await call("GET", "/sync/hello")).status, 401, "a removed PC is locked out"); srv.close(); srv.closeAllConnections();

  // restart
  const before = s.overview(); await s.feedSoon(); s.close(); s = mk(); const after = s.overview(); eq([after.patients, after.images, after.conflicts.length], [before.patients, before.images, before.conflicts.length], "everything is there after a restart"); eq(s.addDevice("x").code.split(".")[1], fp, "same certificate");
  // the database file is damaged: the backup takes over and the PCs, which are ahead of it, are asked for everything
  s.backup(true); const nb = s.overview().patients; eq(s.health().backup.length, 8, "backup made"); pull(B); const late = id(); push(B, ch(B, "patient", late, { FirstName: "After", LastName: "Backup", Deleted: 0 })); pull(B); s.close(); const dbf = path.join(tmp, "sync/sync.db"), raw = fs.readFileSync(dbf); raw.fill(0x5a, 0, Math.min(raw.length, 8192)); fs.writeFileSync(dbf, raw);
  s = mk(); eq([s.overview().patients, s.load(late)], [nb, null], "started from the backup"); assert.throws(() => s.pull(B.id, seen[B.id]), /older/); ok(fs.readdirSync(path.join(tmp, "sync/damaged")).some(n => n.startsWith("database-")), "the damaged database is kept"); s.close();
  console.log("sync tests passed (" + passed + " checks)"); process.exit(0);
})().catch(e => { console.error("FAIL", e); process.exit(1); });
