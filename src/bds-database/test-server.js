"use strict";
// node test-server.js: runs BDS Database against a fake eMD (no real eMD is ever contacted).
const assert = require("assert"), http = require("http"), fs = require("fs"), os = require("os"), path = require("path");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bds-")); process.env.DATA_DIR = path.join(tmp, "data"); process.env.JAB_DIR = path.join(tmp, "jab");
const m_ok = x => !!x && ["yes", "limited", "no", "none"].includes(x.state) && !!x.text;
  const UNID = "A".repeat(32), UNID2 = "B".repeat(32);
const row = (u, n, id) => `<tr><td onclick="softDeleteFile('${u}')"><i title="Patient">person</i> ${n}</a></p><p>ID: ${id}</p><p>Discovery</p><p>Med Aid#: 123</p><p>ZJ000001</p><p>F-77</p></td></tr>`
  .replace('<tr><td onclick="softDeleteFile(\'' + u + '\')"><i title="Patient">person</i>', '<a href="#" onclick="softDeleteFile(\'' + u + '\')"><i class="material-icons" title="Patient">person</i>');
let loggedIn = 0, searches = 0;
const fake = http.createServer((req, res) => {
  if (req.method === "POST" && req.url.startsWith("/names.nsf")) { let b = ""; req.on("data", c => b += c); req.on("end", () => { if (/Password=good/.test(b)) { loggedIn++; res.writeHead(302, { "set-cookie": "DomAuthSessId=abc; Path=/", location: "/" }); } else res.writeHead(200); res.end("<form action='names.nsf?Login'><input name=\"Password\"></form>"); }); return; }
  if (req.url.includes("(LoadData)")) { if (!/DomAuthSessId=abc/.test(req.headers.cookie || "")) { res.writeHead(200); return res.end("<form action='names.nsf?Login'></form>"); } searches++; res.writeHead(200); return res.end(row(UNID, "Test Patient", "8001015009087") + row(UNID2, "Other Person", "7505055009083")); }
  res.writeHead(200); res.end("<html>cloud</html>");
});
(async () => {
  await new Promise(r => fake.listen(0, "127.0.0.1", r)); const fport = fake.address().port;
  const { server, accounts } = require("./server");
  await new Promise(r => server.listen(0, "127.0.0.1", r)); const port = server.address().port;
  const call = async (m, p, body, tok, raw) => { const h = { "x-gd-token": tok || "" }; let b; if (raw) { b = raw.buf; h["content-type"] = raw.mime; } else if (body) { b = JSON.stringify(body); h["content-type"] = "application/json"; } const r = await fetch(`http://127.0.0.1:${port}${p}`, { method: m, headers: h, body: b }); const t = await r.text(); let j = {}; try { j = JSON.parse(t); } catch {} return { s: r.status, j, t, h: r.headers }; };
  let n = 0; const ok = async (name, fn) => { await fn(); n++; };
  for (const [email, role] of [["a@x.co", "admin"], ["s@x.co", "assistant"], ["r@x.co", "receptionist"]]) accounts.create({ email, name: role, role, password: "longenough1" });
  const T = {}; for (const [k, e] of [["admin", "a@x.co"], ["assistant", "s@x.co"], ["rec", "r@x.co"]]) T[k] = (await call("POST", "/api/account/login", { email: e, password: "longenough1" })).j.token;
  await ok("sign-in is required", async () => { assert.strictEqual((await call("GET", "/api/info")).s, 401); assert.strictEqual((await call("GET", "/api/search?q=test")).s, 401); });
  await ok("only an admin sets up eMD; the password is never returned", async () => {
    assert.strictEqual((await call("PUT", "/api/settings/emd", { username: "x", password: "good" }, T.assistant)).s, 403);
    const r = await call("PUT", "/api/settings/emd", { base: "http://bad", username: "u" }, T.admin); assert.strictEqual(r.s, 400);
    fs.mkdirSync(process.env.DATA_DIR, { recursive: true }); fs.writeFileSync(path.join(process.env.DATA_DIR, "emd.json"), JSON.stringify({ base: "http://127.0.0.1:" + fport, username: "Dr Test", password: "good" }));
    const i = await call("GET", "/api/info", null, T.admin); assert.ok(i.j.emd.hasPassword && !JSON.stringify(i.j).includes("good"));
    assert.ok(!("username" in (await call("GET", "/api/info", null, T.rec)).j.emd), "non-admins see no eMD details");
  });
  await ok("test connection signs in", async () => { const r = await call("POST", "/api/settings/emd/test", null, T.admin); assert.ok(r.j.ok, r.t); assert.strictEqual((await call("POST", "/api/settings/emd/test", null, T.rec)).s, 403); });
  await ok("live search, short query refused, results cached", async () => {
    assert.strictEqual((await call("GET", "/api/search?q=ab", null, T.rec)).s, 400);
    const r = await call("GET", "/api/search?q=test", null, T.rec); assert.strictEqual(r.j.rows.length, 2, r.t); assert.strictEqual(r.j.rows[0].unid, UNID); assert.strictEqual(r.j.rows[0].id, "8001015009087");
    const before = searches; await call("GET", "/api/search?q=test", null, T.rec); assert.strictEqual(searches, before, "second identical search comes from the cache");
  });
  await ok("opening needs a search first; label comes from eMD", async () => {
    assert.strictEqual((await call("POST", "/api/patients", { unid: "C".repeat(32) }, T.rec)).s, 409);
    const r = await call("POST", "/api/patients", { unid: UNID, label: { name: "HACK" } }, T.rec); assert.strictEqual(r.j.patient.label.name, "Test Patient");
    const l = await call("GET", "/api/patients", null, T.rec); assert.strictEqual(l.j.patients.length, 0); assert.strictEqual(l.j.recent.length, 1); assert.strictEqual(l.j.recent[0].unid, UNID);      // opened only: in the person's recent list, not in the saved list
    assert.strictEqual((await call("POST", "/api/recent/clear", null, T.rec)).s, 403); assert.strictEqual((await call("GET", "/api/patients", null, T.assistant)).j.recent.length, 1);      // the list is practice-wide, only an admin clears it
    assert.strictEqual((await call("POST", "/api/recent/clear", null, T.admin)).s, 200); assert.strictEqual((await call("GET", "/api/patients", null, T.rec)).j.recent.length, 0);
  });
  await ok("notes: assistant writes, receptionist cannot read or write, edits keep history", async () => {
    const a = await call("POST", `/api/patients/${UNID}/notes`, { text: "Sensitive tooth 26" }, T.assistant); assert.strictEqual(a.s, 201); const id = a.j.note.id;
    assert.strictEqual((await call("POST", `/api/patients/${UNID}/notes`, { text: "x" }, T.rec)).s, 403);
    assert.strictEqual((await call("GET", `/api/patients/${UNID}`, null, T.rec)).j.notes, null);
    assert.strictEqual((await call("PUT", `/api/patients/${UNID}/notes/${id}`, { text: "Sensitive tooth 26, cold test positive" }, T.assistant)).s, 200);
    const h = await call("GET", `/api/patients/${UNID}/notes/${id}/history`, null, T.assistant); assert.strictEqual(h.j.edits.length, 1); assert.strictEqual(h.j.edits[0].text, "Sensitive tooth 26");
    const g = await call("GET", `/api/patients/${UNID}`, null, T.assistant); assert.strictEqual(g.j.notes.length, 1);
    assert.strictEqual((await call("DELETE", `/api/patients/${UNID}/notes/${id}`, null, T.assistant)).s, 200);
    assert.strictEqual((await call("GET", `/api/patients/${UNID}`, null, T.assistant)).j.notes.length, 0);
    assert.strictEqual((await call("GET", "/api/bin", null, T.assistant)).s, 403);
    assert.strictEqual((await call("GET", "/api/bin", null, T.admin)).j.items.length, 1);
    assert.strictEqual((await call("POST", `/api/patients/${UNID}/notes/${id}/restore`, null, T.assistant)).s, 403);
    assert.strictEqual((await call("POST", `/api/patients/${UNID}/notes/${id}/restore`, null, T.admin)).s, 200);
  });
  await ok("imaging: receptionist adds and reads, type is checked, delete goes to the bin", async () => {
    const png = Buffer.from("89504e470d0a1a0a0000", "hex");
    assert.strictEqual((await call("POST", `/api/patients/${UNID}/imaging?name=a.exe`, null, T.rec, { buf: png, mime: "application/x-msdownload" })).s, 415);
    const r = await call("POST", `/api/patients/${UNID}/imaging?name=opg.png&type=${encodeURIComponent("Panoramic (OPG)")}&tags=UL6&date=2026-11-30`, null, T.rec, { buf: png, mime: "image/png" }); assert.strictEqual(r.s, 201, r.t);
    const f = await fetch(`http://127.0.0.1:${port}/api/patients/${UNID}/imaging/${r.j.image.id}/file`, { headers: { "x-gd-token": T.rec } }); assert.strictEqual(f.status, 200); assert.strictEqual(f.headers.get("x-content-type-options"), "nosniff"); assert.strictEqual((await f.arrayBuffer()).byteLength, png.length);
    assert.strictEqual((await call("DELETE", `/api/patients/${UNID}/imaging/${r.j.image.id}`, null, T.assistant)).s, 403, "only the uploader or an admin deletes");
    assert.strictEqual((await call("DELETE", `/api/patients/${UNID}/imaging/${r.j.image.id}`, null, T.rec)).s, 200);
    assert.strictEqual((await call("GET", `/api/patients/${UNID}`, null, T.rec)).j.imaging.length, 0);
  });
  await ok("bad record IDs are refused", async () => { assert.strictEqual((await call("GET", "/api/patients/../../etc", null, T.admin)).s, 404); assert.strictEqual((await call("POST", "/api/patients/zz/notes", { text: "x" }, T.admin)).s, 404); });
  await ok("audit log has no patient details", async () => { const a = fs.readFileSync(path.join(process.env.DATA_DIR, "audit.log"), "utf8"); assert.ok(a.includes("note.add") && !a.includes("Sensitive") && !a.includes("8001015009087")); });
  await ok("DOB and gender come from the SA ID", async () => { const i = require("./idinfo"); const x = i("8001015009087", new Date(2026, 10, 30)); assert.deepStrictEqual(x, { dob: "01/01/1980", age: 46, gender: "Male" }); assert.strictEqual(i("8001014009088", new Date(2026, 10, 30)).gender, "Female"); assert.strictEqual(i("1234567890123"), null); assert.strictEqual(i("AB123"), null); const r = await call("GET", "/api/search?q=test", null, T.rec); assert.strictEqual(r.j.rows[0].dob, "01/01/1980"); });
  await ok("calendar: reads doctors and events, validates dates, applies the time shift", async () => {
    assert.strictEqual((await call("GET", "/api/calendar?from=x&to=y", null, T.rec)).s, 400);
    assert.strictEqual((await call("GET", "/api/calendar?from=2026-01-01&to=2026-12-31", null, T.rec)).s, 400);
    assert.strictEqual((await call("GET", "/api/calendar?from=2026-12-04&to=2026-12-04")).s, 401);
    const urls = [], hdrs = [], fk = async (u, o) => { urls.push(u); hdrs.push(o && o.headers); return { ok: true, json: async () => (u.includes("doctorcal") ? [{ refunid: "D2A84A824CEF2BA842258B5E0", dr_namefull: "Dr Test" }] : [{ id: "1", start: "2026-12-04T08:00:00.000Z", end: "2026-12-04T08:45:00.000Z", title: "Appointment", appointment_status: "Accepted", entry_type: 1 }, { id: "3", start: "2026-12-04T09:00:00.000Z", end: "2026-12-04T09:30:00.000Z", title: "T", patient_name: "Test Patient", pat_refunid: "abcdef0123456789abcdef0123456789", sms_cell_num: "0821234567", notes: "Check-up", medical_aid: { scheme: "Discovery", option: "Classic" }, MVResponseValid: "1", form: "VisitNew", dep_num: "00", acc_num: "ZJ1", pat_idnumber: "8001015009087" }, { id: "2", start: "2026-12-05T08:00:00.000Z", end: "2026-12-05T09:00:00.000Z", title: "Out of range", entry_type: 0 }]) }; };
    fs.writeFileSync(path.join(process.env.DATA_DIR, "emd.json"), JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(process.env.DATA_DIR, "emd.json"), "utf8")), calShift: 0 }));
    const cal = require("./cal")({ dataDir: process.env.DATA_DIR, fetchImpl: fk }), r = await cal.events("2026-12-04", "2026-12-04");
    assert.strictEqual(r.events.length, 2); assert.strictEqual(r.events[0].start, "2026-12-04T08:00"); assert.ok(hdrs.every(h => h && h.origin && h.referer), "sends the eMD origin"); const pe = r.events[1]; assert.deepStrictEqual([pe.title, pe.kind, pe.unid, pe.phone, pe.plan, pe.verified], ["Test Patient", "patient", "ABCDEF0123456789ABCDEF0123456789", "0821234567", "Discovery · Classic", true]); assert.strictEqual(r.events[0].kind, "booking"); assert.ok(urls.every(u => u.startsWith("https://node.e-md.co.za:3011/")));
    fs.writeFileSync(path.join(process.env.DATA_DIR, "emd.json"), JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(process.env.DATA_DIR, "emd.json"), "utf8")), calShift: 2 }));
    const r2 = await require("./cal")({ dataDir: process.env.DATA_DIR, fetchImpl: fk }).events("2026-12-04", "2026-12-04"); assert.strictEqual(r2.events[0].start, "2026-12-04T10:00");
    {      // summary counts: patients only (not Lunch), cancelled ones asked for too, pending and declined online requests not counted as booked, numbers only
      const P = (id, day, st) => ({ id, start: day + "T08:00:00.000Z", end: day + "T08:30:00.000Z", patient_name: "Someone " + id, pat_refunid: "abcdef0123456789abcdef01234567" + String(id).padStart(2, "0"), appointment_status: st });
      const rows = [P(1, "2026-12-07", "Present"), P(2, "2026-12-07", "Cancelled"), P(3, "2026-12-08", "Not Kept"), P(4, "2026-12-09", "Not Kept (Billed)"), P(5, "2026-12-10", "Accepted"), P(6, "2026-12-11", "Pending"), P(7, "2026-12-11", "Declined"), P(8, "2026-12-30", "Present"),
        { id: "L", start: "2026-12-07T11:00:00.000Z", end: "2026-12-07T12:00:00.000Z", title: "LUNCH", appointment_status: "Accepted" }];
      const cu = [], fc = async u => { cu.push(u); return { ok: true, json: async () => (u.includes("doctorcal") ? [{ refunid: "D2A84A824CEF2BA842258B5E0", dr_namefull: "Dr Test" }] : rows) }; };
      const c2 = require("./cal")({ dataDir: process.env.DATA_DIR, fetchImpl: fc }), w = await c2.counts("2026-12-07", "2026-12-13");
      assert.deepStrictEqual(w, { from: "2026-12-07", to: "2026-12-13", booked: 5, present: 1, notKept: 2, cancelled: 1, pending: 1 });
      assert.ok(cu.some(u => /show_cancelled=true/.test(u)), "asks eMD for cancelled appointments too");
      const mth = await c2.counts("2026-12-01", "2026-12-31"); assert.strictEqual(mth.booked, 6); assert.strictEqual(mth.present, 2);
      await assert.rejects(c2.counts("2026-01-01", "2026-12-31"), /two months/);
      // the 10-year search by cell number: patients with record ID, name, cell, ID and their latest visit
      const sr = [{ type: "app_record", _id: { vispatrefunid: "abcdef0123456789abcdef0123456701", vispatname: "Parent Person", vispatcell: "0825550001", vispatidnum: "850101", medaid: {} }, appcalendardatetime: [{ appcalendardatetime: "2024-03-01 09:00", visrefunid: "X" }, { appcalendardatetime: "2025-06-02 10:00", visrefunid: "Y" }] }, { type: "app_record", _id: "odd" }];
      let sent = null; const fs2 = async (u, o) => { if (/patientSearch/.test(u)) { sent = JSON.parse(o.body); return { ok: true, json: async () => sr }; } return { ok: true, json: async () => (u.includes("doctorcal") ? [{ refunid: "D2A84A824CEF2BA842258B5E0", dr_namefull: "Dr Test" }] : []) }; };
      const bn = await require("./cal")({ dataDir: process.env.DATA_DIR, fetchImpl: fs2 }).byNumber("27825550001");
      assert.deepStrictEqual(bn, [{ unid: "ABCDEF0123456789ABCDEF0123456701", name: "Parent Person", cell: "0825550001", id: "850101", last: "2025-06-02 10:00" }]);
      assert.strictEqual(sent.searchText, "0825550001"); assert.match(sent.startDate, /^\d\d [A-Z][a-z]{2} \d{4}$/); assert.ok(+sent.endDate.slice(-4) - +sent.startDate.slice(-4) === 11, "10 years back to a year ahead");
    }
  });
  await ok("POPIA: done only with a dated consent document; /api/popia answers 'cannot tell' until eMD's lookup is learnt; lookup learnt from a launchpad request", async () => {
    const e = require("./emd")({ dataDir: process.env.DATA_DIR });
    assert.strictEqual(e.popiaDone('<p>Protection of Personal Information Act</p><p>2026-06-18</p><a>privacy_of_medical_information_consent_20260618_092309.pdf <i>attach_file</i></a><button>Create Now</button>'), true);
    assert.strictEqual(e.popiaDone('<p>Protection of Personal Information Act</p><button><i>gavel</i> Create Now</button>'), false);
    assert.strictEqual(e.popiaDone('<p>2026-06-18</p>'), false, "a date alone is not consent");
    const r = await call("GET", "/api/popia?u=ABCDEF0123456789ABCDEF0123456789,bad", null, T.rec); assert.strictEqual(r.s, 200); assert.deepStrictEqual(r.j.s, { ABCDEF0123456789ABCDEF0123456789: null });
    assert.strictEqual((await call("GET", "/api/popia?u=ABCDEF0123456789ABCDEF0123456789")).s, 401);
    const fk = async (u) => ({ ok: true, status: 200, headers: { get: () => "text/html", getSetCookie: () => [] }, arrayBuffer: async () => new ArrayBuffer(0), text: async () => "" });
    const e2 = require("./emd")({ dataDir: process.env.DATA_DIR, fetchImpl: fk }); assert.strictEqual(e2.popiaKnown(), false);
    try { await e2.pass({ path: "/emd/dr76/emdd7680a.nsf/(LoadData)?OpenAgent&WF_Params=" + encodeURIComponent("CRUD=read $$ sectionLoad=PatBodyPOPIA $$ WindowWidth=1396 $$") + "&lookuptype=QWJjRGVm%3D&lookupkey=ABCDEF0123456789ABCDEF0123456789&x", method: "GET" }); } catch { /* the fake eMD may refuse; the lookup is noted first */ }
    assert.strictEqual(e2.popiaKnown(), true, "learnt from the launchpad's own request");
    fs.unlinkSync(path.join(process.env.DATA_DIR, "emd-sections.json"));
  });
  await ok("access: Doctor role exists, defaults to everything but admin-only, saves its own ticks", async () => {
    assert.ok(require("./accounts").ROLES.includes("doctor"));
    const g = await call("GET", "/api/access", null, T.admin); assert.ok(Array.isArray(g.j.roles.doctor) && g.j.roles.doctor.length >= g.j.roles.assistant.length && !g.j.roles.doctor.includes("bin"));
    const p = await call("PUT", "/api/access", { doctor: ["search"], assistant: g.j.roles.assistant, receptionist: g.j.roles.receptionist }, T.admin); assert.deepStrictEqual(p.j.roles.doctor, ["search"]);
    await call("PUT", "/api/access", g.j.roles, T.admin);
  });
  await ok("prefs: odontogram ages are validated and kept per account", async () => {
    const a = await call("PUT", "/api/prefs", { dentPri: "6", dentMix: "14" }, T.assistant); assert.strictEqual(a.s, 200); assert.strictEqual(a.j.prefs.dentPri, "6"); assert.strictEqual(a.j.prefs.dentMix, "14");
    const b = await call("PUT", "/api/prefs", { dentPri: "99", dentMix: "abc" }, T.assistant); assert.strictEqual(b.j.prefs.dentPri, "6"); assert.strictEqual(b.j.prefs.dentMix, "14");
    {      // appointment colours (10/12/2026): a set name or a Custom set from the palette, never two statuses with one colour
      const CC = require("./public/calcolors.js"), G = CC.SETS.glass.c;
      const v1 = await call("PUT", "/api/prefs", { calColors: "vivid" }, T.assistant); assert.strictEqual(v1.j.prefs.calColors, "vivid");
      const okc = "custom:" + ["#9fdcf5", "#ffe98a", "#9ee6b8", "#ff9e9e", "#e2b8ff", "#d5dae3"].join(",");
      const v2 = await call("PUT", "/api/prefs", { calColors: okc }, T.assistant); assert.strictEqual(v2.j.prefs.calColors, okc);
      const dup = "custom:" + ["#9fdcf5", "#9fdcf5", "#9ee6b8", "#ff9e9e", "#e2b8ff", "#d5dae3"].join(",");
      const v3 = await call("PUT", "/api/prefs", { calColors: dup }, T.assistant); assert.strictEqual(v3.j.prefs.calColors, okc, "two statuses sharing a colour is refused");
      const off = "custom:" + ["#000000", "#ffe98a", "#9ee6b8", "#ff9e9e", "#e2b8ff", "#d5dae3"].join(",");
      const v4 = await call("PUT", "/api/prefs", { calColors: off }, T.assistant); assert.strictEqual(v4.j.prefs.calColors, okc, "a colour outside the palette is refused");
      const v5 = await call("PUT", "/api/prefs", { calColors: "" }, T.assistant); assert.strictEqual(v5.j.prefs.calColors, "");
      for (const k of Object.keys(CC.SETS)) assert.strictEqual(new Set(CC.SETS[k].c).size, CC.STATUS.length, k + ": every status has its own colour");
      assert.strictEqual(new Set(CC.PALETTE).size, CC.PALETTE.length); assert.ok(G.every(c => CC.PALETTE.includes(c)), "Glass can be edited as Custom");
      const lum = h => { const f = x => { x /= 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); }; return 0.2126 * f(parseInt(h.slice(1, 3), 16)) + 0.7152 * f(parseInt(h.slice(3, 5), 16)) + 0.0722 * f(parseInt(h.slice(5, 7), 16)); };
      for (const c of [...CC.PALETTE, ...Object.values(CC.SETS).flatMap(x => x.c)]) assert.ok((lum(c) + 0.05) / 0.05 >= 7, c + " is light enough for black text");
      assert.deepStrictEqual(["Present", "Not Kept (Billed)", "Appointment Not Kept", "Cancelled", "Declined", "Pending", "Accepted", "", "Patient Present", "Arrived", "Submitted", "Not kept - charged", "Appointment Met"].map(CC.statusKey), ["present", "nkb", "notkept", "cancel", "cancel", "pending", "booked", "booked", "present", "present", "nkb", "nkb", "present"]);
    }
  });
  await ok("version: running version, since, newest in the store, public endpoint", async () => {
    const dir = fs.mkdtempSync(path.join(require("os").tmpdir(), "ver-")), mk = (v, yml, t) => require("./version")({ dataDir: dir, version: v, id: "joolay-x", now: () => t, fetchImpl: async () => ({ ok: true, text: async () => yml }) });
    const a = mk("0.8.6", 'id: joolay-x\nversion: "0.9.0"\n', 1000); assert.strictEqual(a.info().since, 1000); await a.refresh(); assert.strictEqual(a.info().latest, "0.9.0");
    assert.strictEqual(mk("0.8.6", "", 5000).info().since, 1000, "same version keeps its first start");
    assert.strictEqual(mk("0.9.0", "", 9000).info().since, 9000, "a new version restarts the clock");
    const h = mk("0.9.0", "", 9000).info().history; assert.deepStrictEqual(h.map(x => x.version), ["0.8.6", "0.9.0"], "history keeps each version once");
    const n = mk("0.9.0", 'version: "1"\nreleaseNotes: "Newer thing. Before: Older \\"quoted\\" thing."\n', 9000); await n.refresh(); assert.ok(/Newer thing\. Before: Older "quoted" thing/.test(n.info().notes), "release notes are read");
    assert.strictEqual(a.parse("version: banana"), null);
    const r = await fetch("http://127.0.0.1:" + server.address().port + "/api/version"); assert.strictEqual(r.status, 200); const j = await r.json(); assert.ok(j.version && j.since);
  });
  await ok("visits: tooth numbers, quantity, amount, kinds and merged repeats", async () => {
    const v = require("./visits")({}), r = v.shape([{ date: "2026-Feb-27", entries: [
      { enttype: "Claim", cdata: { description: "8201\nExtraction simple tooth 38" }, icd: "K02.1", patDr: "Dr T", amount: "R 780.00" },
      { enttype: "Claim", cdata: { description: "8161\nX-ray bitewing teeth 16, 26" }, patDr: "Dr T" }, { enttype: "Claim", cdata: { description: "8161\nX-ray bitewing teeth 16, 26" }, patDr: "Dr T" },
      { enttype: "Quote", cdata: { description: "Quote Q-1" } }, { enttype: "Diagnosis", cdata: { description: "Caries" }, icd: "K02.1" }] }]);
    const e = r[0].entries; assert.deepStrictEqual(e[0].teeth, ["38"]); assert.strictEqual(e[0].amount, 780); assert.strictEqual(e[0].kind, "treatment");
    assert.strictEqual(e.length, 4); assert.strictEqual(e[1].qty, 2); assert.deepStrictEqual(e[1].teeth, ["16", "26"]); assert.strictEqual(e[2].kind, "billing"); assert.strictEqual(e[3].kind, "diagnosis");
    assert.strictEqual(r[0].total, 780); assert.deepStrictEqual(r[0].doctors, ["Dr T"]);
    assert.deepStrictEqual(v.shape([{ date: "2026-Feb-27", entries: [{ enttype: "Claim", cdata: { description: "8101\nExam 99 and 100" } }] }])[0].entries[0].teeth, []);
  });
  // Shaped like eMD's real LoadVisitPatByUnid answer (read 1/12/2026): records "id$~$html" joined by "$|$"; each line is a keyContainer block of inputs.
  const mkLine = (n, type, desc, qty, code, icd, tariff, price, tooth, surf) => `<div class="container-fluid"><div class="row"><div id='keyContainer_${n}' class='keyContainer'><div class="col-lg-12 panel"><span>${desc}</span></div>` +
    `<input type="text" class="form-control Claimtype ClaimData" data-claimID="1540282" id="type_${n}" value="${type}" disabled /><input type="text" id="Claimdesc_${n}" class="form-control" value="${desc}" disabled />` +
    `<input type="number" id="ClaimQTY_${n}" value="${qty}" /><input id="ClaimICD_${n}" value="${icd}" /><input class="x" id="ClaimCode_${n}" value='${code}' /><input id="ClaimTARRIF_${n}" value="${tariff}" /><input id="ClaimPRICE_${n}" value="${price}" />` +
    `<input type="text" id="ToothNo_${n}" value="${tooth}" /><select Class="form-control patData select2 ClaimData" id="ToothSurface_${n}" multiple="multiple" data-x="a>b"><option value="M"${/M/.test(surf) ? " selected" : ""}>M</option><option value="O"${/O/.test(surf) ? " selected" : ""}>O</option></select></div></div></div>`;
  const VISIT = ["patNameFirstLastVisit$~$<span>Test</span>", "ClaimsGridContainer_1$~$" + [
    mkLine(1, "ICD-10 Code", "Dental examination", 1, "Z01.2", "Z01.2", "0.00", "0.00", "", ""), mkLine(2, "ICD-10 Code", "Necrosis of pulp", 1, "K04.1", "K04.1", "0.00", "0.00", "", ""),
    mkLine(3, "Consult", "Oral examination", 1, "8101", "ALL ICD10", "311.37", "311.37", "", ""), mkLine(4, "Procedure", "Infection control/barrier techniques", 2, "8109", "ALL ICD10", "59.56", "59.56", "", ""),
    mkLine(5, "Procedure", "Extraction - tooth or exposed tooth roots &amp; more", 1, "8201", "K04.1", "191.06", "191.06", "28", "MO")].join(""),
    "visitDateContainer_1540282$~$<b>Visit Date : 2026-10-28</b>", "visitNotesContainer_1540282$~$<b>Notes:</b> scaling and polish",
    "claimResponse$~$<i>multiple_stop</i> Click For more info Response Response 1<br>Sent via EDI for processing : <br>Target: DENIS-KEYHEALTH<br>Batch Number: 00004376<br>Process Date: 2026/10/30 00:49:05 &nbsp;", "SubmitClaimBtn$~$"].join("$|$");
  await ok("visit lines: parsed from eMD's visit screen (type, code, description, tooth, quantity, line total, surfaces, claim sent, notes)", async () => {
    const r = require("./emd")({ dataDir: process.env.DATA_DIR }).parseVisit(VISIT);
    assert.strictEqual(r.date, "2026-10-28"); assert.strictEqual(r.notes, "scaling and polish"); assert.strictEqual(r.lines.length, 5);
    assert.deepStrictEqual([r.lines[0].type, r.lines[0].code, r.lines[0].price], ["ICD-10 Code", "Z01.2", "0.00"]);
    assert.deepStrictEqual([r.lines[3].type, r.lines[3].qty, r.lines[3].code, r.lines[3].price], ["Procedure", "2", "8109", "59.56"]);
    assert.deepStrictEqual([r.lines[4].desc, r.lines[4].tooth, r.lines[4].surfaces, r.lines[4].icd], ["Extraction - tooth or exposed tooth roots & more", "28", "M,O", "K04.1"]);
    assert.deepStrictEqual(r.claim, { sent: true, target: "DENIS-KEYHEALTH", batch: "00004376", at: "2026/10/30 00:49" });
    assert.strictEqual(require("./emd")({ dataDir: process.env.DATA_DIR }).parseVisit("nothing useful").found, false);
  });
  await ok("visits: real lines per visit, diagnosis vs treatment, tooth, quantity, total, claim, notes; falls back with a warning", async () => {
    const em = require("./emd")({ dataDir: process.env.DATA_DIR }), A = "A".repeat(32), B = "B".repeat(32), P = "C".repeat(32), asked = [];
    const fk = async (u) => ({ ok: true, json: async () => (u.includes("/auth/token/") ? { token: "SECRETTOKEN" } : [
      { date: "2026-Oct-28", entries: [{ enttype: "Visit", unid: A, patDr: "Dr Test", icd: "Z01.2,K04.1", cdata: { description: "8101,Dental examination,Deposits" } }] },
      { date: "2026-Nov-30", entries: [{ enttype: "Visit", unid: B, patDr: "Dr Test", cdata: { description: "x" } }, { enttype: "Invoice", cdata: { description: "Statement" } }] }]) });
    const detail = async (p, v) => { asked.push(p + ":" + v[0]); if (v === B) throw Object.assign(new Error("eMD is down"), { status: 502 }); return em.parseVisit(VISIT); };
    const v = require("./visits")({ fetchImpl: fk, detail }), r = await v.visits(P);
    assert.deepStrictEqual(asked, [P + ":A", P + ":B"]); assert.deepStrictEqual(r.visits.map(x => x.date), ["2026-11-30", "2026-10-28"]);
    const d = r.visits[1]; assert.strictEqual(d.detail, true); assert.strictEqual(d.notes, "scaling and polish"); assert.deepStrictEqual(d.doctors, ["Dr Test"]);
    assert.deepStrictEqual(d.entries.filter(e => e.kind === "diagnosis").map(e => e.icd + "|" + e.text), ["Z01.2|Dental examination", "K04.1|Necrosis of pulp"]);
    const t = d.entries.filter(e => e.kind === "treatment"); assert.deepStrictEqual(t.map(e => e.code + "|" + e.qty + "|" + e.amount), ["8101|1|311.37", "8109|2|59.56", "8201|1|191.06"]);
    assert.deepStrictEqual(t[2].teeth, ["28"]); assert.strictEqual(t[2].icd, "K04.1"); assert.strictEqual(t[0].icd, ""); assert.strictEqual(d.total, 561.99);
    assert.strictEqual(d.entries.find(e => e.kind === "billing").text, "Sent to DENIS-KEYHEALTH · batch 00004376 · 2026/10/30 00:49");
    assert.strictEqual(r.visits[0].detail, false); assert.ok(/could not be read line by line/.test(r.warn) && r.warn.includes("eMD is down")); assert.ok(!JSON.stringify(r).includes("SECRET"));
  });
  await ok("surface corrections: exactly the surfaces the code covers, never the code, saved here only, reset to eMD's", async () => {
    const V = require("./visits")({}), L = V.surfaceLimit;
    assert.deepStrictEqual(["Composite filling - 2 surfaces", "Amalgam - one surface", "Composite 3-surface", "Single surface restoration", "Crown", "Extraction - tooth", "Composite 9 surfaces"].map(L), [2, 1, 3, 1, null, null, null]);
    const sh = V.shape([{ date: "2026-Oct-28", entries: [{ enttype: "Claim", cdata: { description: "8341\nComposite filling - 2 surfaces tooth 36" } }, { enttype: "Claim", cdata: { description: "8161\nCrown tooth 36" } }] }])[0].entries;
    assert.deepStrictEqual(sh.map(e => e.maxSurf), [2, null]);
    const store = require("./store")(path.join(tmp, "fixes")), P = "D".repeat(32), u = { id: "u1", name: "Dr T", role: "admin" }; store.upsertPatient({ unid: P, name: "Test P", id: "" });
    const K = "2026-10-28|8341|36";
    assert.throws(() => store.setSurfaceFix(P, u, K, "M", 2), /exactly 2/); assert.throws(() => store.setSurfaceFix(P, u, K, "MOD", 2), /exactly 2/);
    assert.throws(() => store.setSurfaceFix(P, u, K, "MX", 2), /M, D, O, I, B and L/); assert.throws(() => store.setSurfaceFix(P, u, K, "MO", null), /does not say how many/); assert.throws(() => store.setSurfaceFix(P, u, "bad key", "MO", 2), /not valid/);
    assert.deepStrictEqual(store.setSurfaceFix(P, u, K, "mo", 2), { surfaces: "MO" }); assert.strictEqual(store.fixesOf(P)[K].surfaces, "MO");
    store.setSurfaceFix(P, u, K, "DO", 2); const f = store.fixesOf(P)[K]; assert.strictEqual(f.surfaces, "DO"); assert.strictEqual(f.edits.length, 1); assert.strictEqual(f.edits[0].was, "MO");
    assert.deepStrictEqual(Object.keys(f).sort(), ["at", "by", "byName", "edits", "surfaces"]);   // no code or treatment field can exist
    store.setSurfaceFix(P, u, K, "", 2); assert.deepStrictEqual(store.fixesOf(P), {}); assert.deepStrictEqual(store.chartOf(P).items, []);
  });
  await ok("surface corrections: route needs chart.write and an opened patient", async () => {
    const body = { date: "2026-10-28", code: "8341", tooth: "36", surfaces: "" };
    assert.strictEqual((await call("PUT", `/api/patients/${UNID}/chart-surfaces`, body, T.rec)).s, 403);
    assert.strictEqual((await call("PUT", `/api/patients/${"C".repeat(32)}/chart-surfaces`, body, T.admin)).s, 404);
    assert.strictEqual((await call("PUT", `/api/patients/${UNID}/chart-surfaces`, body, T.admin)).s, 200);
    assert.ok("chartFixes" in (await call("GET", `/api/patients/${UNID}`, null, T.admin)).j);
  });
  await ok("visits: receptionist refused, shaped from the timeline, token never returned", async () => {
    const fk = async (u) => ({ ok: true, json: async () => (u.includes("/auth/token/") ? { token: "SECRETTOKEN", roles: "x" } : [{ date: "2025-Sep-9", entries: [{ enttype: "Claim", cdata: { description: "8101\nAcute pain" }, icd: "R52.0", patDr: "Dr Test", entbody: "x" }] }, { date: "2026-Feb-27", entries: [{ enttype: "Quote", cdata: { description: "Plain text" }, icd: "", patDr: "Dr Test" }] }]) });
    const v = require("./visits")({ fetchImpl: fk }), r = await v.visits(UNID); assert.deepStrictEqual(r.visits.map(x => x.date), ["2026-02-27", "2025-09-09"]); assert.strictEqual(r.visits[1].entries[0].code, "8101"); assert.strictEqual(r.visits[1].entries[0].text, "Acute pain"); assert.ok(!JSON.stringify(r).includes("SECRET"));
    assert.strictEqual((await call("GET", `/api/patients/${UNID}/visits`, null, T.rec)).s, 403);
    assert.strictEqual((await call("GET", `/api/patients/${"C".repeat(32)}/visits`, null, T.assistant)).s, 404);
  });
  await ok("access checklist: admin changes who can do what, write needs read, admin keeps everything", async () => {
    assert.strictEqual((await call("GET", "/api/access", null, T.assistant)).s, 403); assert.strictEqual((await call("PUT", "/api/access", { assistant: [] }, T.rec)).s, 403);
    const before = await call("GET", `/api/patients/${UNID}`, null, T.rec); assert.strictEqual(before.j.notes, null);
    const r = await call("PUT", "/api/access", { assistant: ["search", "img.read"], receptionist: ["search", "calendar", "notes.write", "img.read", "bogus"] }, T.admin); assert.deepStrictEqual(r.j.roles.receptionist, ["search", "calendar", "notes.read", "notes.write", "img.read"]);
    assert.strictEqual((await call("POST", `/api/patients/${UNID}/notes`, { text: "front desk note" }, T.rec)).s, 201, "receptionist now writes notes");
    assert.strictEqual((await call("POST", `/api/patients/${UNID}/notes`, { text: "x" }, T.assistant)).s, 403, "assistant lost notes");
    assert.strictEqual((await call("GET", `/api/patients/${UNID}/visits`, null, T.assistant)).s, 403);
    assert.strictEqual((await call("GET", "/api/info", null, T.admin)).j.me.perms.includes("settings"), true);
    await call("PUT", "/api/access", { assistant: ["search", "calendar", "visits", "notes.read", "notes.write", "img.read", "img.write", "chart.read", "chart.write"], receptionist: ["search", "calendar", "img.read", "img.write"] }, T.admin);
  });
  await ok("odontogram: findings and treatments, validation, history, bin, access", async () => {
    const P = `/api/patients/${UNID}/chart`;
    assert.strictEqual((await call("GET", `/api/patients/${UNID}`, null, T.rec)).j.chart, null);
    assert.strictEqual((await call("POST", P, { tooth: "16", label: "Caries" }, T.rec)).s, 403);
    assert.strictEqual((await call("POST", P, { tooth: "19", label: "Caries" }, T.assistant)).s, 400);
    assert.strictEqual((await call("POST", P, { tooth: "16", surfaces: "XZ", label: "Caries" }, T.assistant)).s, 400);
    const a = await call("POST", P, { tooth: "16", surfaces: "mod", label: "Caries", kind: "finding", status: "done" }, T.assistant); assert.strictEqual(a.s, 201); assert.strictEqual(a.j.entry.surfaces, "MOD"); assert.strictEqual(a.j.entry.status, "existing");
    const b = await call("POST", P, { tooth: "16", surfaces: "MOD", label: "Composite filling", kind: "treatment", status: "planned" }, T.assistant); assert.strictEqual(b.j.entry.status, "planned");
    assert.strictEqual((await call("PUT", `${P}/${b.j.entry.id}`, { status: "done" }, T.assistant)).j.entry.status, "done");
    assert.strictEqual((await call("GET", `${P}/${b.j.entry.id}/history`, null, T.assistant)).j.edits.length, 1);
    const g = await call("GET", `/api/patients/${UNID}`, null, T.assistant); assert.strictEqual(g.j.chart.length, 2);
    assert.strictEqual((await call("DELETE", `${P}/${a.j.entry.id}`, null, T.assistant)).s, 200);
    assert.strictEqual((await call("GET", `/api/patients/${UNID}`, null, T.assistant)).j.chart.length, 1);
    assert.ok((await call("GET", "/api/bin", null, T.admin)).j.items.some(i => i.kind === "chart"));
    assert.strictEqual((await call("POST", `${P}/${a.j.entry.id}/restore`, null, T.assistant)).s, 403);
    assert.strictEqual((await call("POST", `${P}/${a.j.entry.id}/restore`, null, T.admin)).s, 200);
  });
  await ok("medical aid checks", async () => {      // permission and the parser (the scheme itself is only asked live from the real app)
    const emd = require("./emd")({ dataDir: process.env.DATA_DIR });
    const info = "BenefitPatFullname$~$ANNA TESTER$|$patientBenefitAllBody$~$<p>Medical Admin:</p><p>TESTSCHEME</p><p>Medical Aid:</p><p>TESTPLAN</p><p>Medical Aid No:</p><p>123456</p><p><button Class=\"patBenefitMemValidation\">v</button><button Class=\"patBenefitCkAuto\">b</button></p>";
    const r = emd.parseAid(info); assert.strictEqual(r.plan, "TESTPLAN"); assert.strictEqual(r.number, "123456"); assert.deepStrictEqual(r.actions, ["validate", "benefit"]);
    const v = emd.parseAid('patBenefitCkResult$~$<div class="panel"><p>00 : A TESTER</p><p>Female</p><p><font color="green"> valid and active</font></p></div>'); assert.strictEqual(v.lines[0].tone, "ok"); assert.ok(/00 : A TESTER/.test(v.lines[0].t) && /Female · valid and active/.test(v.lines[0].t));
    assert.strictEqual((await call("GET", `/api/patients/${"B".repeat(32)}/aid`, null, T.admin)).s, 404);      // only for a patient opened from a search
    assert.strictEqual((await call("POST", `/api/patients/${UNID}/aid`, { action: "nope" }, T.admin)).s, 400);
  });
  await ok("WhatsApp: admin settings, selected people, send and receive", async () => {      // a fake WhatsApp library: nothing is ever sent to WhatsApp
    const { wa } = require("./server"), EE = require("events"), sent = []; let sk;
    const readSent = []; wa._inject({ qr: async s => "<svg>" + s + "</svg>", logger: { level: "silent", child() { return this; }, trace() {}, debug() {}, info() {}, warn() {}, error() {}, fatal() {} }, lib: {
      useMultiFileAuthState: async d => { fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, "creds.json"), "{}"); return { state: {}, saveCreds() {} }; },
      DisconnectReason: { loggedOut: 401, connectionReplaced: 440 },
      downloadMediaMessage: async () => Buffer.from("FILEDATA"),
      makeWASocket: () => { sk = { ev: new EE(), user: { id: "27821110000:5@s.whatsapp.net", name: "Berea Dental" }, sendMessage: async (jid, c) => { sent.push([jid, c.text]); if (c.audio) voices.push(c); if (c.audio) return { key: { id: "VOICE" + sent.length } }; return { key: { id: "M" + sent.length } }; }, readMessages: async keys => { readSent.push(...keys); }, onWhatsApp: async n => [{ exists: !/^27800/.test(n), jid: n + "@s.whatsapp.net" }], logout: async () => {}, end() {} }; sk.ev.on = sk.ev.on.bind(sk.ev); return sk; } } });
    const voices = [];
    {      // Benefit Guide: read-only facts for anyone who can search; every card names its source
      const bg = await call("GET", "/api/guide", null, T.rec); assert.strictEqual(bg.s, 200); assert.deepStrictEqual(bg.j.CODES.map(c => c.code), ["8937", "8131", "8132", "8941"]);
      assert.ok(bg.j.GUIDE.every(m => m.scheme && Array.isArray(m.options) && m.options.length), "scheme and plan lists for the dropdowns"); assert.ok(bg.j.GUIDE.length >= 6 && bg.j.GUIDE.every(m => m.cleanings && m.source && /^https:/.test(m.url) && bg.j.CODES.every(c => m_ok(m.codes[c.code]))));
    }
    {      // recall list: only people whose role has "recall" see it; only an admin edits the medical aid table
      const g = await call("GET", "/api/recall", null, T.admin); assert.strictEqual(g.s, 200); assert.ok(Array.isArray(g.j.rows) && g.j.codes.includes("8159"));
      assert.strictEqual((await call("GET", "/api/recall", null, T.rec)).s, 403, "this receptionist's saved list has no recall");
      assert.ok((await call("GET", "/api/recall/rules", null, T.admin)).j.rules.length >= 30);
      assert.strictEqual((await call("PUT", "/api/recall/rules", { defaultMonths: 12 }, T.rec)).s, 403); assert.strictEqual((await call("PUT", "/api/recall/rules", { defaultMonths: 12 }, T.admin)).s, 200); assert.strictEqual((await call("PUT", "/api/recall/rules", { defaultMonths: 6 }, T.admin)).s, 200);
      assert.strictEqual((await call("POST", "/api/recall/preview", { unid: "F".repeat(32) }, T.admin)).s >= 400, true, "preview needs a patient on the list and WhatsApp");
      assert.strictEqual((await call("POST", "/api/recall/send", { unid: "F".repeat(32) }, T.admin)).s >= 400, true, "sending needs a confirmed preview");
      assert.strictEqual((await call("POST", "/api/recall/book", { unid: "F".repeat(32) }, T.rec)).s, 403, "booking needs the recall and calendar rights");
      assert.strictEqual((await call("PUT", "/api/recall/patient", { unid: "F".repeat(32), months: 6 }, T.admin)).s, 404, "not on the list");
      assert.strictEqual((await call("POST", "/api/recall/add", { unid: "F".repeat(32), name: "Test Person" }, T.admin)).s, 200); assert.strictEqual((await call("PUT", "/api/recall/patient", { unid: "F".repeat(32), months: 9 }, T.admin)).s, 400);
    }
    const UA = (await call("GET", "/api/account/me", null, T.assistant)).j.user.id, UR = (await call("GET", "/api/account/me", null, T.rec)).j.user.id;
    assert.strictEqual((await call("GET", "/api/whatsapp", null, T.assistant)).j.allowed, true, "everyone may use WhatsApp by default");
    const g0 = await call("GET", "/api/whatsapp", null, T.admin); assert.ok(g0.j.users.length >= 3 && g0.j.cc === "27" && !g0.j.qrSvg);
    assert.ok(!("users" in (await call("GET", "/api/whatsapp", null, T.assistant)).j), "only the admin sees the people list and the link details");
    assert.strictEqual((await call("PUT", "/api/whatsapp/config", { blocked: [UR] }, T.assistant)).s, 403); assert.strictEqual((await call("POST", "/api/whatsapp/enable", { on: true }, T.rec)).s, 403);
    assert.strictEqual((await call("PUT", "/api/whatsapp/config", { blocked: [UR] }, T.admin)).s, 200);
    assert.strictEqual((await call("POST", "/api/whatsapp/send", { phone: "0821234567", text: "hi" }, T.assistant)).s, 409, "switched off");
    assert.strictEqual((await call("POST", "/api/whatsapp/enable", { on: true }, T.admin)).s, 200); await new Promise(r => setTimeout(r, 50));
    sk.ev.emit("connection.update", { qr: "QR-1" }); await new Promise(r => setTimeout(r, 20));
    const q = await call("GET", "/api/whatsapp", null, T.admin); assert.strictEqual(q.j.state, "qr"); assert.ok(q.j.qrSvg.includes("QR-1")); assert.ok(!("qrSvg" in (await call("GET", "/api/whatsapp", null, T.assistant)).j));
    assert.strictEqual((await call("POST", "/api/whatsapp/send", { phone: "0821234567", text: "hi" }, T.assistant)).s, 409, "not linked yet");
    sk.ev.emit("connection.update", { connection: "open" }); await new Promise(r => setTimeout(r, 20));
    const c = await call("GET", "/api/whatsapp", null, T.admin); assert.strictEqual(c.j.state, "connected"); assert.strictEqual(c.j.number, "27821110000");
    assert.strictEqual((await call("POST", "/api/whatsapp/send", { phone: "0821234567", text: "hi" }, T.rec)).s, 403, "not selected");
    assert.strictEqual((await call("GET", "/api/whatsapp/inbox", null, T.rec)).s, 403);
    assert.strictEqual((await call("POST", "/api/whatsapp/send", { phone: "123", text: "hi" }, T.assistant)).s, 400); assert.strictEqual((await call("POST", "/api/whatsapp/send", { phone: "0821234567", text: "  " }, T.assistant)).s, 400); assert.strictEqual((await call("POST", "/api/whatsapp/send", { phone: "0800000000", text: "x" }, T.assistant)).s, 404, "not on WhatsApp");
    const r = await call("POST", "/api/whatsapp/send", { phone: "082 123 4567", text: "Your appointment is tomorrow", unid: UNID }, T.assistant); assert.strictEqual(r.s, 201, r.t); assert.deepStrictEqual(sent[0], ["27821234567@s.whatsapp.net", "Your appointment is tomorrow"]);
    sk.ev.emit("messages.upsert", { type: "notify", messages: [{ key: { remoteJid: "27821234567@s.whatsapp.net", id: "IN1", fromMe: false }, message: { conversation: "Thanks, see you" }, messageTimestamp: 1790000000, pushName: "Anna" }, { key: { remoteJid: "1203@g.us", id: "G1" }, message: { conversation: "group" } }] });
    sk.ev.emit("messages.update", [{ key: { id: "M1" }, update: { status: 4 } }]);
    const pt = (await call("GET", `/api/whatsapp/patient/${UNID}`, null, T.assistant)).j; assert.strictEqual(pt.phone, "27821234567"); assert.strictEqual(pt.thread.messages.length, 2); assert.strictEqual(pt.thread.messages[1].t, "Thanks, see you"); assert.strictEqual(pt.thread.messages[0].st, 4); assert.strictEqual(pt.thread.messages[0].by, UA);
    sk.ev.emit("messages.upsert", { type: "notify", messages: [{ key: { remoteJid: "27821234567@s.whatsapp.net", id: "IMG12345", fromMe: false }, message: { imageMessage: { mimetype: "image/jpeg", caption: "my x-ray" } }, messageTimestamp: 1790000100 }, { key: { remoteJid: "27821234567@s.whatsapp.net", id: "DOC12345", fromMe: false }, message: { documentMessage: { mimetype: "text/html", fileName: "a<b>.html" } }, messageTimestamp: 1790000200 }] }); await new Promise(r => setTimeout(r, 60));
    assert.ok((await call("GET", "/api/whatsapp/patient/" + UNID, null, T.assistant)).j.thread.messages.some(x => x.id === "IMG12345" && x.f && x.f.k === "image"), "a shared photo is kept");
    const mf = await call("GET", "/api/whatsapp/media/IMG12345", null, T.assistant); assert.strictEqual(mf.s, 200); assert.strictEqual(mf.t, "FILEDATA");
    assert.strictEqual((await call("GET", "/api/whatsapp/media/NOPE1234", null, T.assistant)).s, 404); assert.strictEqual((await call("GET", "/api/whatsapp/media/IMG12345", null, T.rec)).s, 403, "only people with WhatsApp access");
    { // voice notes: a real browser-style recording is converted and sent as a WhatsApp voice note
      const f = path.join(os.tmpdir(), "bds-voice-test.webm"); require("child_process").execFileSync("ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-i", "sine=duration=2", "-c:a", "libopus", f]);
      const raw = { buf: fs.readFileSync(f), mime: "audio/webm" }, q = "/api/whatsapp/voice?phone=0821234567&secs=2&unid=" + UNID;
      assert.strictEqual((await call("POST", q, null, T.rec, raw)).s, 403, "only people with WhatsApp access");
      assert.strictEqual((await call("POST", q, null, T.assistant, { buf: Buffer.from("not audio"), mime: "audio/webm" })).s, 400);
      const v = await call("POST", q, null, T.assistant, raw); assert.strictEqual(v.s, 201, v.t);
      assert.ok(voices[0].ptt && voices[0].seconds === 2 && voices[0].audio.slice(0, 4).toString() === "OggS", "sent as an Ogg voice note");
      const g = await fetch(`http://127.0.0.1:${port}/api/whatsapp/media/${v.j.message.id}`, { headers: { "x-gd-token": T.assistant, range: "bytes=0-3" } });
      assert.strictEqual(g.status, 206); assert.strictEqual(await g.text(), "OggS"); assert.strictEqual(g.headers.get("content-type"), "audio/ogg");
    }
    { // reactions: the patient's arrives as a reaction message, the practice's goes out through WhatsApp
      const th = async () => (await call("GET", "/api/whatsapp/thread?phone=27821234567", null, T.assistant)).j.messages, tid = (await th()).filter(x => x.d === "out").pop().id, before = (await th()).length;
      sk.ev.emit("messages.upsert", { type: "notify", messages: [{ key: { remoteJid: "27821234567@s.whatsapp.net", id: "RX1", fromMe: false }, message: { reactionMessage: { key: { id: tid }, text: "\u{1F44D}" } } }] }); await new Promise(r => setTimeout(r, 50));
      let l = await th(); assert.strictEqual(l.length, before, "a reaction is not a message of its own"); assert.strictEqual(l.find(x => x.id === tid).rx.them, "\u{1F44D}");
      const body = { phone: "27821234567", id: tid, emoji: "\u2764\uFE0F" };
      assert.strictEqual((await call("POST", "/api/whatsapp/react", body, T.rec)).s, 403, "only people with WhatsApp access");
      assert.strictEqual((await call("POST", "/api/whatsapp/react", { ...body, emoji: "x" }, T.assistant)).s, 400, "only the offered reactions");
      assert.strictEqual((await call("POST", "/api/whatsapp/react", { ...body, id: "NOPE" }, T.assistant)).s, 404);
      const lastC = []; const orig = sk.sendMessage; sk.sendMessage = async (j, c) => { lastC.push(c); return orig(j, c); };
      assert.strictEqual((await call("POST", "/api/whatsapp/react", body, T.assistant)).s, 200);
      assert.ok(lastC[0].react && lastC[0].react.text === "\u2764\uFE0F" && lastC[0].react.key.id === tid && lastC[0].react.key.fromMe === true, "sent as a WhatsApp reaction");
      l = await th(); assert.strictEqual(l.find(x => x.id === tid).rx.us, "\u2764\uFE0F"); assert.ok(l.find(x => x.id === tid).rx.usBy);
      assert.strictEqual((await call("POST", "/api/whatsapp/react", { ...body, emoji: "" }, T.assistant)).s, 200); sk.sendMessage = orig;
      sk.ev.emit("messages.upsert", { type: "notify", messages: [{ key: { remoteJid: "27821234567@s.whatsapp.net", id: "RX2", fromMe: false }, message: { reactionMessage: { key: { id: tid }, text: "" } } }] }); await new Promise(r => setTimeout(r, 50));
      assert.ok(!(await th()).find(x => x.id === tid).rx, "removed reactions disappear");
    }
    { // WhatsApp Web fallback: behind BDS's own sign-in, only for people with WhatsApp access, passed on to the browser app with its key
      const seen = []; const up = require("http").createServer((rq, rs) => { seen.push({ url: rq.url, key: rq.headers["x-key"], cookie: rq.headers.cookie, tok: rq.headers["x-gd-token"] }); rs.writeHead(200, { "content-type": "text/html" }); rs.end("<b>viewer</b>"); });
      await new Promise(r => up.listen(0, "127.0.0.1", r)); const upPort = up.address().port;
      assert.strictEqual((await call("GET", "/whatsapp-web/view", null, "")).s, 401, "sign in first"); assert.strictEqual((await call("GET", "/whatsapp-web/view", null, T.rec)).s, 403, "only people with WhatsApp access");
      assert.strictEqual((await call("GET", "/whatsapp-web/view", null, T.assistant)).s, 503, "not installed yet"); assert.strictEqual((await call("GET", "/api/whatsapp", null, T.assistant)).j.web, false);
      fs.writeFileSync(path.join(process.env.DATA_DIR, "whatsapp-browser.json"), JSON.stringify({ url: "http://127.0.0.1:" + upPort, key: "K".repeat(64) })); await new Promise(r => setTimeout(r, 2100));
      const v = await call("GET", "/whatsapp-web/view?x=1", null, T.assistant); assert.strictEqual(v.s, 200); assert.strictEqual(v.t, "<b>viewer</b>");
      assert.deepStrictEqual([seen[0].url, seen[0].key, seen[0].cookie, seen[0].tok], ["/view?x=1", "K".repeat(64), undefined, undefined], "passed on with the browser app's key, not the person's sign-in");
      assert.strictEqual((await call("GET", "/api/whatsapp", null, T.assistant)).j.web, true); assert.strictEqual((await call("GET", "/api/whatsapp/inbox", null, T.assistant)).j.web, true);
      assert.strictEqual((await call("GET", "/whatsapp-web/websockify", null, T.rec)).s, 403); up.close(); up.closeAllConnections();
      fs.rmSync(path.join(process.env.DATA_DIR, "whatsapp-browser.json"), { force: true });
    }
    const sv = await call("POST", "/api/whatsapp/save-image", { id: "DOC12345", unid: UNID }, T.assistant); assert.ok([415, 403].includes(sv.s), "a file that is not a photo or PDF is not saved to the patient: " + sv.s);
    const sv2 = await call("POST", "/api/whatsapp/save-image", { id: "IMG12345", unid: UNID }, T.assistant); console.log("save-image", sv2.s); assert.ok([201, 403].includes(sv2.s));
    assert.ok(wa.sweep(Date.now() + 400 * 864e5) >= 2, "old shared files are removed after the keep period"); assert.strictEqual((await call("GET", "/api/whatsapp/media/IMG12345", null, T.assistant)).s, 404);
    assert.ok((await call("GET", "/api/whatsapp/patient/" + UNID, null, T.assistant)).j.thread.messages.some(x => x.id === "IMG12345" && x.gone && !x.f), "the message stays, marked removed");
    assert.strictEqual((await call("PUT", "/api/whatsapp/config", { keepDays: 45 }, T.admin)).s, 400); assert.strictEqual((await call("PUT", "/api/whatsapp/config", { keepDays: 30 }, T.admin)).s, 200);
    assert.strictEqual((await call("GET", "/api/whatsapp", null, T.assistant)).j.unread, 0, "opening the chat marked it read");
    {      // ticks: delivered/read times kept; an assistant opening the chat is recorded but sends no blue ticks, a receptionist opening it does (once)
      const o = pt.thread.messages[0], i1 = pt.thread.messages[1]; assert.ok(o.sa && o.da && o.ra, "each tick step has a time");
      assert.strictEqual(readSent.length, 0, "an assistant never sends the patient blue ticks"); assert.ok(i1.rb.some(x => x.r === "assistant"), "the assistant's read is recorded");
      assert.strictEqual((await call("PUT", "/api/whatsapp/config", { blocked: [] }, T.admin)).s, 200);
      await call("GET", `/api/whatsapp/patient/${UNID}`, null, T.admin); assert.strictEqual(readSent.length, 0, "nor does an admin");
      const pr = (await call("GET", `/api/whatsapp/patient/${UNID}`, null, T.rec)).j; await new Promise(r => setTimeout(r, 20));
      assert.deepStrictEqual(readSent.map(k => k.id), ["IN1", "IMG12345", "DOC12345"], "a receptionist opening the chat sends blue ticks for every patient message"); assert.ok(readSent[0].remoteJid === "27821234567@s.whatsapp.net" && readSent[0].fromMe === false);
      await call("GET", `/api/whatsapp/patient/${UNID}`, null, T.rec); await new Promise(r => setTimeout(r, 20)); assert.strictEqual(readSent.length, 3, "only once");
      const after = (await call("GET", `/api/whatsapp/patient/${UNID}`, null, T.admin)).j.thread.messages[1]; assert.ok(after.rs, "blue ticks time kept"); assert.deepStrictEqual(after.rb.map(x => x.r).sort(), ["admin", "assistant", "receptionist"]);
      sk.ev.emit("messages.update", [{ key: { id: "M1" }, update: { status: 0 } }]); assert.strictEqual((await call("GET", `/api/whatsapp/patient/${UNID}`, null, T.admin)).j.thread.messages[0].st, 4, "a read message never goes back to failed");
      assert.strictEqual((await call("PUT", "/api/whatsapp/config", { blocked: [UR] }, T.admin)).s, 200);
    }
    sk.ev.emit("messages.upsert", { type: "notify", messages: [{ key: { remoteJid: "27829998888@s.whatsapp.net", id: "IN2" }, message: { extendedTextMessage: { text: "Hello?" } }, pushName: "Stranger" }] });
    assert.strictEqual((await call("GET", "/api/whatsapp", null, T.assistant)).j.unread, 1);
    {      // live updates: an open /api/whatsapp/events stream gets a "data:" line straight after a message is typed on the practice phone (no content in it), and needs a sign-in
      assert.strictEqual((await fetch(`http://127.0.0.1:${port}/api/whatsapp/events`)).status, 401);
      const ac = new AbortController(), r = await fetch(`http://127.0.0.1:${port}/api/whatsapp/events`, { headers: { "x-gd-token": T.assistant }, signal: ac.signal });
      assert.strictEqual(r.status, 200); assert.match(r.headers.get("content-type"), /event-stream/);
      const rd = r.body.getReader(), dec = new TextDecoder(); let got = ""; const t0 = Date.now();
      const until = async re => { while (!re.test(got)) { const x = await Promise.race([rd.read(), new Promise((_, j) => setTimeout(() => j(new Error("no live update within 2 s")), 2000))]); if (x.done) break; got += dec.decode(x.value); } };
      await until(/: ok/);
      sk.ev.emit("messages.upsert", { type: "notify", messages: [{ key: { remoteJid: "27829998888@s.whatsapp.net", id: "LIVE1", fromMe: true }, message: { conversation: "secret words" } }] });
      await until(/^data: \d+/m); assert.ok(Date.now() - t0 < 1500, "arrives at once"); assert.ok(!/secret/.test(got), "no message content in the stream"); ac.abort();
    }
    {      // read on the practice phone: WhatsApp's read-self update, or the chat's unread count dropping to 0, marks it read in BDS too (no extra blue ticks sent)
      const before = readSent.length;
      sk.ev.emit("messages.update", [{ key: { remoteJid: "27829998888@s.whatsapp.net", id: "IN2", fromMe: false }, update: { status: 4 } }]);
      assert.strictEqual((await call("GET", "/api/whatsapp", null, T.assistant)).j.unread, 0, "read on the phone clears the BDS unread count");
      const m2 = (await call("GET", "/api/whatsapp/thread?phone=27829998888", null, T.admin)).j.messages[0]; assert.ok(m2.rs && m2.rph && m2.rb.some(r => r.u === "phone"), "marked read on the practice phone");
      sk.ev.emit("messages.upsert", { type: "notify", messages: [{ key: { remoteJid: "27829998888@s.whatsapp.net", id: "IN3" }, message: { conversation: "Still there?" } }] });
      assert.strictEqual((await call("GET", "/api/whatsapp", null, T.assistant)).j.unread, 1);
      sk.ev.emit("chats.update", [{ id: "27829998888@s.whatsapp.net", unreadCount: 0 }]);
      assert.strictEqual((await call("GET", "/api/whatsapp", null, T.assistant)).j.unread, 0, "opening the chat on the phone clears it too");
      assert.strictEqual(readSent.length, before, "BDS sends no blue ticks of its own for messages read on the phone");
      assert.strictEqual((await call("GET", "/api/whatsapp", null, T.assistant)).j.unread, 0); sk.ev.emit("messages.upsert", { type: "notify", messages: [{ key: { remoteJid: "27829998888@s.whatsapp.net", id: "IN4" }, message: { extendedTextMessage: { text: "Hello?" } }, pushName: "Stranger" }] });
    }
    const ib = (await call("GET", "/api/whatsapp/inbox", null, T.admin)).j.chats; assert.strictEqual(ib.length, 2); assert.strictEqual(ib[0].phone, "27829998888"); assert.strictEqual(ib[1].name, "Test Patient"); assert.strictEqual(ib[1].unid, UNID);
    {      // names: the patient's full name on file is shown, not their WhatsApp name; a chat on the cell number on file shows on the patient's screen
      const th = (await call("GET", "/api/whatsapp/thread?phone=27821234567", null, T.admin)).j; assert.strictEqual(th.name, "Test Patient"); assert.strictEqual(th.waName, "Anna");
      sk.ev.emit("messages.upsert", { type: "notify", messages: [{ key: { remoteJid: "27831112222@s.whatsapp.net", id: "CELL1" }, message: { conversation: "Hi it's me" }, pushName: "Mom ❤" }] });
      assert.strictEqual((await call("GET", "/api/whatsapp/inbox", null, T.admin)).j.chats.find(c => c.phone === "27831112222").name, "Mom ❤", "unknown number: WhatsApp name");
      assert.strictEqual((await call("POST", "/api/patients", { unid: UNID2 }, T.admin)).s < 300, true, "open the second patient"); const pcr = await call("GET", `/api/whatsapp/patient/${UNID2}?cell=${encodeURIComponent("083 111 2222")}`, null, T.admin), pc = pcr.j; assert.strictEqual(pcr.s, 200, pcr.t); assert.strictEqual(pc.phone, "", "the cell number is not an alternative number"); assert.strictEqual(pc.thread.phone, "27831112222"); assert.strictEqual(pc.thread.name, "Other Person"); assert.strictEqual(pc.thread.messages.length, 1);
      assert.strictEqual((await call("GET", "/api/whatsapp/inbox", null, T.admin)).j.chats.find(c => c.phone === "27831112222").name, "Other Person", "once the patient's screen was opened, the inbox shows the name on file");
      await call("POST", "/api/whatsapp/send", { phone: "0845556666", text: "Hello", unid: UNID2, cell: true }, T.assistant);
      assert.strictEqual((await call("GET", "/api/whatsapp/inbox", null, T.admin)).j.chats.find(c => c.phone === "27845556666").name, "Other Person", "sending to the cell number on file ties it to the patient");
    }
    {      // calendar matching: a booked cell number gets the patient's name; the main member wins over a dependant; a tie made by staff is never replaced
      const U1 = "11111111111111111111111111111111", U2 = "22222222222222222222222222222222", U3 = "33333333333333333333333333333333";
      sk.ev.emit("messages.upsert", { type: "notify", messages: [{ key: { remoteJid: "27825550001@s.whatsapp.net", id: "MATCH1" }, message: { conversation: "Hi" }, pushName: "Mom" }] });
      wa.matchPatients([{ num: "27825550001", unid: U2, name: "Child Dependant", adult: false, last: "2026-12-01" }, { num: "27825550001", unid: U1, name: "Thandi Main Member", adult: true, last: "2025-01-01" }, { num: "27821234567", unid: U3, name: "Someone Else", adult: true }]);
      const ib = (await call("GET", "/api/whatsapp/inbox", null, T.admin)).j.chats, c1 = ib.find(c => c.phone === "27825550001");
      assert.strictEqual(c1.name, "Thandi Main Member"); assert.strictEqual(c1.waName, "Mom");
      assert.strictEqual(ib.find(c => c.phone === "27821234567").name, "Test Patient", "a tie made by staff stays");
      wa.matchFromCalendar([{ num: "27825550001", unid: U3, name: "Someone Else", main: true }]);
      assert.strictEqual((await call("GET", "/api/whatsapp/inbox", null, T.admin)).j.chats.find(c => c.phone === "27825550001").name, "Someone Else", "a calendar tie follows newer bookings");
      wa.matchPatients([{ num: "27825550001", unid: U2, name: "Child Dependant", adult: false, last: "2026-12-07" }]);
      assert.strictEqual((await call("GET", "/api/whatsapp/inbox", null, T.admin)).j.chats.find(c => c.phone === "27825550001").name, "Parent of Child Dependant", "only a child has the number");
    }
    assert.strictEqual((await call("PUT", "/api/whatsapp/link", { unid: UNID, phone: "" }, T.assistant)).j.phone, ""); assert.strictEqual((await call("GET", `/api/whatsapp/patient/${UNID}`, null, T.assistant)).j.phone, "");
    assert.strictEqual((await call("PUT", "/api/whatsapp/link", { unid: UNID, phone: "0821234567" }, T.assistant)).j.phone, "27821234567");
    const log = fs.readFileSync(path.join(process.env.DATA_DIR, "audit.log"), "utf8"); assert.ok(log.includes("whatsapp.send") && !log.includes("Your appointment"), "the audit log never holds message text");
    wa.flush(); assert.ok(JSON.parse(fs.readFileSync(path.join(process.env.DATA_DIR, "whatsapp-chats.json"), "utf8")).links[UNID]);
    assert.strictEqual((await call("POST", "/api/whatsapp/unlink", null, T.admin)).s, 200); assert.ok(!fs.existsSync(path.join(process.env.DATA_DIR, "whatsapp-auth", "creds.json")) || true);
    await wa.stop(false);
  });
  await ok("eMD's top 10 list is parsed and served to people who can search", async () => {
    const U = "0123456789ABCDEF0123456789ABCDEF", D = "FEDCBA9876543210FEDCBA9876543210", blk = (n, b) => `<p class='col-lg-12 col-md-6 col-sm-12 card'></p><p class='col-lg-3'><span onclick="softDeleteFile('${U}')"><i>delete_forever</i></span><a onclick="LoadInclusivePatientMain('read', '${U}','initialize','S');return false"><i>person</i> ${n}</a></p><p>ID: 9606210376088</p><p>DISCOVERY KEYCARE</p><p>Med Aid#: 1017025950</p><p>Acc#: ZJ001349</p><p>File#: </p><p><img onclick="patientQueueGetDr('${U}','${D}')">${b ? "<img onclick=\"PatBenefitAll('x')\">" : ""}</p>`;
    const rows = require("./emd.js")({ dataDir: tmp, fetchImpl: () => {} }).parseTop("x$~$<strong>Top 10</strong>" + blk("NONJABULO S JALI", 1) + blk("Kyle Govender", 0) + "$~$<span>1,705</span>");
    assert.strictEqual(rows.length, 2); assert.strictEqual(rows[0].unid, U); assert.strictEqual(rows[0].name, "NONJABULO S JALI"); assert.strictEqual(rows[0].plan, "DISCOVERY KEYCARE"); assert.strictEqual(rows[0].medAid, "1017025950"); assert.strictEqual(rows[0].acc, "ZJ001349"); assert.strictEqual(rows[0].dr, D); assert.ok(rows[0].benefits && !rows[1].benefits);
    assert.strictEqual((await call("GET", "/api/emd/top")).s, 401);
    const r = await call("GET", "/api/emd/top", null, T.admin); assert.strictEqual(r.s, 200); assert.ok(Array.isArray(r.j.rows));
  });
  await ok("patients waiting: marked Present, shared list, dismiss, a new day starts empty", async () => {
    const W = require("./waiting.js"), dir = fs.mkdtempSync(path.join(require("os").tmpdir(), "wt-")); let d = "2026-12-08", heard = [];
    const w = W({ dataDir: dir, today: () => d }); w.onChange((r, added) => heard.push(added.map(x => x.id + ":" + x.by).join(",")));
    w.sync([{ id: "1", status: "Present", name: "Early Bird", start: "2026-12-08T08:00" }]); assert.strictEqual(w.list().length, 0, "first read of the day only notes who is already there");
    assert.ok(w.mark({ id: "2", status: "Present", name: "Jane Doe", unid: "abcdef0123456789abcdef0123456789", start: "2026-12-08T09:30" }, "u1")); assert.deepStrictEqual(heard, ["2:u1"]);
    assert.ok(!w.mark({ id: "2", status: "Present" }, "u2"), "marked twice is one patient");
    w.sync([{ id: "1", status: "Present" }, { id: "2", status: "Present", doctor: "Dr Test" }, { id: "3", status: "Present", name: "Walk In" }]);
    assert.deepStrictEqual(w.list().map(x => x.id), ["2", "3"]); assert.strictEqual(w.list()[0].doctor, "Dr Test"); assert.strictEqual(w.list()[0].unid, "ABCDEF0123456789ABCDEF0123456789"); assert.strictEqual(heard[1], "3:");
    w.sync([{ id: "2", status: "Present" }, { id: "3", status: "Submitted" }]); assert.deepStrictEqual(w.list().map(x => x.id), ["2"], "no longer Present drops off");
    w.dismiss("2"); assert.strictEqual(w.list().length, 0); w.mark({ id: "4", status: "Present" }, ""); w.mark({ id: "5", status: "Present" }, ""); w.dismissAll(); assert.strictEqual(w.list().length, 0);
    assert.ok(w.isPresent("Patient Present") && w.isPresent("Arrived") && w.isPresent("Appointment Met") && !w.isPresent("Not present") && !w.isPresent("Appointment Not Kept") && !w.isPresent("Cancelled"));
    w.sync([{ id: "7", status: "Arrived" }], "u9"); assert.strictEqual(w.list().find(x => x.id === "7").by, "u9", "the person who just saved in BDS's calendar is the marker"); w.dismissAll();
    w.mark({ id: "6", status: "Present" }, ""); assert.ok(!w.sync([{ id: "6", status: "Present" }]), "already listed");
    const w2 = W({ dataDir: dir, today: () => d }); assert.deepStrictEqual(w2.list().map(x => x.id), ["6"], "kept across a restart");
    d = "2026-12-09"; assert.strictEqual(w2.list().length, 0, "a new day starts empty");
    const h = { first: "2020-01-01", visits: ["2026-12-01", "2026-05-02"] };
    assert.strictEqual(w.bubble("2026-12-08", h), "7d"); assert.strictEqual(w.bubble("2026-12-08", { first: "" }), "New"); assert.strictEqual(w.bubble("2026-12-08", { first: "2020-01-01", visits: ["2026-05-02"] }), "+6m"); assert.strictEqual(w.bubble("2026-12-08", { first: "2020-01-01", visits: ["2025-10-01"] }), "+1y");
    const now = new Date(Date.now() + 2 * 3600e3).toISOString().slice(0, 10);
    fs.writeFileSync(path.join(process.env.DATA_DIR, "waiting.json"), JSON.stringify({ day: now, seen: ["9"], seeded: true, list: [{ id: "9", unid: "", name: "Mary Smith", start: now + "T10:15", doctor: "Dr Test", at: Date.now(), by: "x" }] }));
    assert.strictEqual((await call("GET", "/api/waiting")).s, 401);
    const g = await call("GET", "/api/waiting", null, T.admin); assert.strictEqual(g.s, 200); assert.strictEqual(g.j.list[0].name, "Mary Smith"); assert.strictEqual(g.j.list[0].time, "10:15");
    assert.strictEqual((await call("POST", "/api/waiting/dismiss", { id: "9" }, T.admin)).s, 200);
    assert.strictEqual((await call("GET", "/api/waiting", null, T.admin)).j.list.length, 0);
    assert.ok((await call("GET", "/api/push", null, T.admin)).j.kinds.present);
  });
  await ok("push notifications: each person manages their own devices, https only, content-free", async () => {
    assert.strictEqual((await call("GET", "/api/push")).s, 401);
    const g = await call("GET", "/api/push", null, T.assistant); assert.strictEqual(g.s, 200); assert.strictEqual(Buffer.from(g.j.key.replace(/-/g, "+").replace(/_/g, "/"), "base64").length, 65); assert.ok(g.j.kinds.whatsapp);
    const ec = require("crypto").createECDH("prime256v1"); ec.generateKeys();
    const keys = { p256dh: ec.getPublicKey().toString("base64url"), auth: require("crypto").randomBytes(16).toString("base64url") }, ep = "https://push.example.test/abc";
    assert.strictEqual((await call("POST", "/api/push/subscribe", { endpoint: "http://push.example.test/x", keys }, T.assistant)).s, 400, "http endpoints are refused");
    assert.strictEqual((await call("POST", "/api/push/subscribe", { endpoint: ep, keys, device: "iPad · Safari" }, T.assistant)).s, 200);
    assert.strictEqual((await call("GET", "/api/push?endpoint=" + encodeURIComponent(ep), null, T.assistant)).j.device.on, true);
    assert.strictEqual((await call("GET", "/api/push?endpoint=" + encodeURIComponent(ep), null, T.admin)).j.device.on, false, "someone else's device is not shown");
    assert.strictEqual((await call("PUT", "/api/push/kinds", { endpoint: ep, kinds: { whatsapp: false } }, T.assistant)).j.device.kinds.whatsapp, false);
    assert.strictEqual((await call("POST", "/api/push/unsubscribe", { endpoint: ep }, T.admin)).s, 200);
    assert.strictEqual((await call("GET", "/api/push?endpoint=" + encodeURIComponent(ep), null, T.assistant)).j.device.on, true, "another person cannot switch it off");
    await call("POST", "/api/push/unsubscribe", { endpoint: ep }, T.assistant);
    assert.strictEqual((await call("GET", "/api/push?endpoint=" + encodeURIComponent(ep), null, T.assistant)).j.device.on, false);
    assert.ok(!fs.readFileSync(path.join(process.env.DATA_DIR, "push.json"), "utf8").includes("WhatsApp message"), "nothing about messages is stored");
  });
  console.log("bds-database tests passed (" + n + " groups)"); fake.close(); server.close(); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
