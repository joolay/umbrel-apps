"use strict";
const assert = require("assert"), fs = require("fs"), os = require("os"), path = require("path");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nw-"));
Object.assign(process.env, { DATA_DIR: dir, APP_SEED: "test-seed", SETUP_CODE: "open-sesame" });
const { server } = require("./server"), streets = require("./streets"), R = require("./rules"), SEED = require("./seed.json");

(async () => {
  await new Promise(ok => server.listen(0, ok));
  const base = "http://127.0.0.1:" + server.address().port;
  const call = async (t, method, url, body, ip) => {
    const r = await fetch(base + url, { method, headers: { "x-gd-token": t || "", "x-forwarded-for": ip || "1" }, body: body && JSON.stringify(body) });
    const text = await r.text(); let json = {}; try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: r.status, text, ...{ j: json } };
  };
  // three properties: two neighbouring, one far away
  const at = SEED.parcels[0], close = SEED.parcels.find(p => p !== at && R.gap(p.ring, at.ring) < 5), far = SEED.parcels.find(p => R.gap(p.ring, at.ring) > 200);
  assert(close && far);

  const party = { name: "Admin Person", contact: "admin@example.test" };
  assert.equal((await call("", "POST", "/api/register", { setupCode: "wrong", party })).status, 400);
  const notice = (await call("", "POST", "/api/register", { setupCode: "open-sesame", party })).j.review;
  const person = n => ({ name: n, email: n.toLowerCase() + "@example.test", password: "password-" + n, noticeVersion: notice.version, agree: true, adult: true, kind: "house", tenure: "owner", since: "2020-01-15", pid: at.id, phone: "083 " + String([...n].reduce((t, c) => (t * 131 + c.charCodeAt(0)) % 10000000, 7)).padStart(7, "0") });
  assert.equal((await call("", "POST", "/api/register", { ...person("Adam"), setupCode: "open-sesame", party, agree: false })).status, 400);
  const admin = (await call("", "POST", "/api/register", { ...person("Adam"), setupCode: "open-sesame", party })).j.token;
  // demo mode is on at first; the older checks below run against the real neighbourhood
  assert.equal((await call(admin, "GET", "/api/state")).j.demo.on, true);
  assert.equal((await call(admin, "PUT", "/api/demo", { on: false })).j.demo.on, false);
  // sign-up asks where the person lives
  const bare = { name: "No Home", email: "nohome@example.test", password: "password-x", agree: true, adult: true, noticeVersion: notice.version };
  assert.equal((await call("", "POST", "/api/register", bare, "z1")).status, 400);
  assert.equal((await call("", "POST", "/api/register", { ...bare, kind: "house", tenure: "owner", since: "2020-01-01", noAddress: true }, "z2")).status, 400);
  assert((await call("", "POST", "/api/address/search", { q: at.address }, "z3")).j.results.some(r => r.pid === at.id));
  const tokens = {};
  for (const n of ["Ben", "Cara", "Dan"]) tokens[n] = (await call("", "POST", "/api/register", person(n), n)).j.token;
  const profile = (t, name, pid, extra) => call(t, "PUT", "/api/profile", { name, pid, kind: "house", tenure: "owner", since: "2020-01-15", phone: "082 000 000" + name.length, ...extra });
  await profile(admin, "Adam", at.id); await profile(tokens.Ben, "Ben", close.id); await profile(tokens.Cara, "Cara", at.id); await profile(tokens.Dan, "Dan", far.id);
  const state = async t => (await call(t, "GET", "/api/state")).j;
  const id = async t => (await state(t)).me.id;

  // pending people see nobody, and cannot verify, report or administer
  assert.deepEqual((await state(tokens.Ben)).neighbours, []);
  assert.equal((await call(tokens.Ben, "POST", "/api/verify", { id: await id(tokens.Cara) })).status, 403);
  assert.equal((await call(tokens.Ben, "POST", "/api/report", { pid: at.id, text: "x" })).status, 403);
  assert.equal((await call(tokens.Ben, "POST", "/api/admin/street/find", { name: "Vernon" })).status, 403);
  assert.equal((await call(tokens.Ben, "POST", "/api/verify", { id: await id(tokens.Ben) })).status, 403);

  {
  // phone numbers are compulsory; the notice carries no street address or phone
  assert.equal((await call("", "POST", "/api/register", { ...person("Nophone"), phone: "123" }, "z4")).status, 400);
  assert(!/Address:/.test(JSON.stringify(notice)));
  // the server cannot reach the municipality: the master's browser fetches what is asked for
  const real = global.fetch;
  global.fetch = (u, o) => String(u).startsWith("https://gis.durban.gov.za/") ? Promise.reject(Object.assign(new TypeError("fetch failed"), { cause: { code: "UNABLE_TO_VERIFY_LEAF_SIGNATURE" } })) : real(u, o);
  const quiet = console.error; console.error = (...a) => { if (!String(a[0]).startsWith("Municipal")) quiet(...a); };
  const find = got => call(admin, "POST", "/api/admin/street/find", { name: "Testing", got });
  const line = at.ring.map(p => [p[0] + 0.0004, p[1]]), lot = at.ring.map(p => [p[0] + 0.0005, p[1]]);
  let step = (await find()).j;
  assert.equal(step.need.length, 1);
  assert(step.need[0].startsWith("https://gis.durban.gov.za/server/rest/services/"));
  const got = { [step.need[0]]: { features: [{ attributes: { ROAD_NAME: "TESTING", ROAD_TYPE: "RD" }, geometry: { paths: [line] } }] } };
  step = (await find(got)).j;
  assert.equal(step.need.length, 2);
  got[step.need[0]] = { features: [{ attributes: { STRNUM: "5", STRNAME: "TESTING" }, geometry: { rings: [lot] } }] };
  got[step.need[1]] = { features: [] };
  step = (await find(got)).j;
  assert.equal(step.street.name, "Testing Road");
  assert.equal(step.street.parcels.length, 1);
  // a whole area picked on the map: every street in it
  const midOf = ring => [ring.reduce((t, p) => t + p[0], 0) / ring.length, ring.reduce((t, p) => t + p[1], 0) / ring.length];
  const c = midOf(at.ring), bbox = [c[0] - 0.002, c[1] - 0.002, c[0] + 0.002, c[1] + 0.002];
  const area = (box, got) => call(admin, "POST", "/api/admin/area/find", { bbox: box, got });
  assert.equal((await area([c[0] - 0.02, c[1] - 0.02, c[0] + 0.02, c[1] + 0.02])).status, 400);   // too big
  assert.equal((await area([c[0] + 1, c[1], c[0] + 1.002, c[1] + 0.002])).status, 400);   // too far away
  assert.equal((await call(tokens.Ben, "POST", "/api/admin/area/find", { bbox })).status, 403);
  const asked = (await area(bbox)).j.need;
  assert.equal(asked.length, 3);
  const lots = [0.0007, 0.0012].map(d => at.ring.map(p => [p[0] + d, p[1]]));
  const inArea = (await area(bbox, {
    [asked[0]]: { features: ["ALPHA", "BETA"].map((n, i) => ({ attributes: { ROAD_NAME: n, ROAD_TYPE: "ST" }, geometry: { paths: [lots[i]] } })) },
    [asked[1]]: { features: lots.map((ring, i) => ({ attributes: { STRNUM: "9", STRNAME: i ? "BETA" : "ALPHA" }, geometry: { rings: [ring] } })) },
    [asked[2]]: { features: [] }
  })).j.street;
  assert.deepEqual(inArea.parts.map(x => x.name), ["Alpha Street", "Beta Street"]);
  assert.equal(inArea.parcels.length, 2);
  const after = (await call(admin, "POST", "/api/admin/street/add", { name: inArea.name })).j;
  assert(["Alpha Street", "Beta Street"].every(n => after.admin.settings.streets.some(x => x.name === n && x.count === 1)));
  for (const n of ["Beta Street", "Alpha Street"]) {
    const list = (await state(admin)).admin.settings.streets;
    assert.equal((await call(admin, "POST", "/api/admin/street/remove", { name: n, index: list.findIndex(x => x.name === n) })).status, 200);
  }
  global.fetch = real; console.error = quiet;
  }

  // the admin verifies Ben; Ben (nearby) verifies Cara but not Dan (far away)
  await call(admin, "POST", "/api/verify", { id: await id(tokens.Ben) });
  const b = await state(tokens.Ben);
  assert.deepEqual(b.pending.map(p => p.name), ["Cara"]);
  assert(!("phone" in b.pending[0]) && !("email" in b.pending[0]));
  assert.equal((await call(tokens.Ben, "POST", "/api/verify", { id: await id(tokens.Dan) })).status, 403);
  await call(tokens.Ben, "POST", "/api/verify", { id: await id(tokens.Cara) });
  await call(admin, "POST", "/api/verify", { id: await id(tokens.Dan) });

  const names = async t => (await state(t)).neighbours.map(n => n.name).sort();
  assert.deepEqual(await names(tokens.Cara), ["Adam", "Ben"]);
  assert.deepEqual(await names(tokens.Dan), []);
  assert((await state(tokens.Cara)).neighbours.every(n => n.phone && n.email));
  // the master's list carries everything
  assert((await state(admin)).admin.users.every(u => "phone" in u && "email" in u));

  // nothing personal is readable in the stored file
  const stored = fs.readFileSync(path.join(dir, "watch.json"), "utf8");
  for (const s of ["\"Ben\"", "ben@example.test", "082 000", "password-Ben", "2020-01-15"]) assert(!stored.includes(s), "stored in clear: " + s);

  // reports
  assert.equal((await call(tokens.Cara, "POST", "/api/report", { target: await id(tokens.Dan), text: "x" })).status, 403);
  assert.equal((await call(tokens.Cara, "POST", "/api/report", { target: await id(tokens.Ben), text: "Ben's number is wrong" })).status, 200);
  assert.equal((await state(admin)).admin.reports[0].about, "Ben");

  // moved away: still listed for neighbours without contact details, and can no longer see theirs
  await profile(tokens.Ben, "Ben", close.id, { until: "2024-06-30" });
  const past = (await state(tokens.Cara)).neighbours.find(n => n.name === "Ben");
  assert(past && past.until === "2024-06-30" && !("phone" in past) && !("email" in past));
  assert.deepEqual(await names(tokens.Ben), []);
  assert.equal((await profile(tokens.Ben, "Ben", close.id, { until: "2019-01-01" })).status, 400);

  // moving to another property needs verification again
  await profile(tokens.Dan, "Dan", at.id);
  assert.equal((await state(tokens.Dan)).me.status, "pending");
  assert.deepEqual(await names(tokens.Dan), []);

  // distance: each person decides how far others may see them from
  const mid = SEED.parcels.find(p => { const g = R.gap(p.ring, at.ring); return g > 100 && g < 200; });
  const far2 = mid || far;
  const eve = (await call("", "POST", "/api/register", person("Eve"), "Eve")).j.token;
  await profile(eve, "Eve", far2.id); await call(admin, "POST", "/api/verify", { id: await id(eve) });
  assert.equal((await state(eve)).me.radius, 100);
  assert(!(await names(eve)).includes("Cara"));
  await call(tokens.Cara, "PUT", "/api/sharing", { radius: 500 });
  assert((await names(eve)).includes("Cara") && !(await names(tokens.Cara)).includes("Eve"));
  assert.equal((await call(tokens.Cara, "PUT", "/api/sharing", { radius: 5000 })).status, 400);

  // the master sees everyone; a Street Admin only with permission or within the person's distance
  assert((await names(admin)).includes("Eve"));
  assert((await state(admin)).admin.users.every(u => u.email));
  const eveId = await id(eve), benId = await id(tokens.Ben), caraId = await id(tokens.Cara), adminId = await id(admin);
  assert.equal((await call(tokens.Cara, "POST", "/api/admin/user", { id: eveId, action: "make-admin" })).status, 403);
  await call(admin, "POST", "/api/admin/user", { id: eveId, action: "make-admin" });
  const row = async () => (await state(eve)).admin.users.find(u => u.id === benId);
  await call(tokens.Ben, "PUT", "/api/sharing", { radius: 10 });
  assert(!("email" in await row()) && !("phone" in await row()));
  await call(tokens.Ben, "PUT", "/api/sharing", { shareAdmin: true });
  assert((await row()).email);

  // a Street Admin cannot touch the master or other admins, hand out passwords or edit the notice
  for (const action of ["suspend", "remove", "remove-admin", "reset-password"]) assert.equal((await call(eve, "POST", "/api/admin/user", { id: adminId, action })).status, 403);
  assert.equal((await call(eve, "POST", "/api/admin/user", { id: caraId, action: "reset-password" })).status, 403);
  assert.equal((await call(eve, "PUT", "/api/admin/settings", party)).status, 403);

  // abuse reports reach the master and the chosen admin, never the person reported
  assert.equal((await call(tokens.Cara, "POST", "/api/report", { kind: "abuse", target: eveId, to: eveId, text: "x" })).status, 400);
  assert.equal((await call(tokens.Cara, "POST", "/api/report", { kind: "abuse", target: eveId, to: "all", text: "misused access" })).status, 200);
  assert(!(await state(eve)).admin.reports.some(r => r.kind === "abuse"));
  const abuse = (await state(admin)).admin.reports.find(r => r.kind === "abuse"); assert(abuse);
  assert.equal((await call(eve, "POST", "/api/admin/report", { id: abuse.id, action: "delete" })).status, 404);
  await call(tokens.Cara, "POST", "/api/report", { kind: "suspicious", to: adminId, text: "odd account" });
  assert(!(await state(eve)).admin.reports.some(r => r.text === "odd account"));
  await call(admin, "POST", "/api/admin/user", { id: eveId, action: "remove" });
  assert((await state(admin)).admin.reports.some(r => r.kind === "abuse" && r.about === "Eve"));

  // water and power outages
  {
    const mark = (t, type, on) => call(t, "POST", "/api/outage", { type, on });
    assert.equal((await mark(tokens.Cara, "gas", true)).status, 400);
    const r = await mark(tokens.Cara, "water", true);
    assert.equal(r.j.outages.length, 1);
    await mark(tokens.Cara, "water", true);   // marking again does not double it
    await mark(tokens.Cara, "power", true);
    let seen = (await call(tokens.Ben, "GET", "/api/alerts")).j.outages;
    assert.deepEqual(seen.map(o => o.type).sort(), ["power", "water"]);
    assert(seen[0].until - Date.now() > 5.9 * 3600e3 && seen[0].name === "Cara" && !("by" in seen[0]) && !("sealed" in seen[0]));
    await mark(tokens.Ben, "water", false);   // someone elsewhere cannot reset hers
    assert.equal((await call(tokens.Ben, "GET", "/api/alerts")).j.outages.length, 2);
    await mark(tokens.Cara, "water", false);
    assert.deepEqual((await call(tokens.Ben, "GET", "/api/alerts")).j.outages.map(o => o.type), ["power"]);
    const clock = Date.now; Date.now = () => clock() + 6 * 3600e3 + 1000;
    try { assert.deepEqual((await call(tokens.Cara, "GET", "/api/alerts")).j.outages, []); } finally { Date.now = clock; }
    await mark(tokens.Cara, "power", false);
  }

  // armed response: private until asked for; asking is logged, raises an alert, and the owner can clear it
  {
    assert.equal((await call(tokens.Cara, "PUT", "/api/armed", { number: "12" })).status, 400);
    assert.equal((await call(tokens.Cara, "PUT", "/api/armed", { number: "031 999 8888" })).j.me.armed, "031 999 8888");
    assert(!fs.readFileSync(path.join(dir, "watch.json"), "utf8").includes("031 999 8888"));
    for (const t of [admin, tokens.Ben]) assert(!JSON.stringify(await state(t)).includes("031 999 8888"));
    const pid = (await state(tokens.Cara)).me.pid;
    assert((await state(tokens.Ben)).armedAt.includes(pid));
    assert.equal((await call(tokens.Cara, "POST", "/api/alert", { pid })).status, 400);   // her own
    const r = await call(tokens.Ben, "POST", "/api/alert", { pid });
    assert.deepEqual(r.j.numbers, ["031 999 8888"]);
    assert(r.j.alertBy.length === 1 && r.j.alertBy[0].name === "Ben" && r.j.alertBy[0].pid === pid);   // everyone sees who raised it
    assert((await state(admin)).alerts.includes(pid));
    const mine = (await state(tokens.Cara)).me;
    assert(mine.alertUntil > Date.now() + 3500e3 && mine.alertUntil <= Date.now() + 3600e3);
    assert.equal(mine.armedLog[0].name, "Ben"); assert(mine.armedLog[0].at && mine.armedLog[0].address);
    assert.equal((await call(tokens.Ben, "POST", "/api/alert/clear", { pid })).status, 403);
    const later = Date.now, jump = 3601e3; Date.now = () => later() + jump;
    assert.deepEqual((await call(tokens.Cara, "GET", "/api/alerts")).j.alerts, []);   // gone after an hour
    Date.now = later;
    assert.equal((await call(tokens.Cara, "POST", "/api/alert/clear")).j.me.alertUntil, 0);
    assert.deepEqual((await call(admin, "GET", "/api/alerts")).j.alerts, []);
    assert.equal((await state(tokens.Cara)).me.armedLog.length, 1);   // the record stays
    await call(tokens.Cara, "PUT", "/api/armed", { number: "" });
    assert.equal((await call(tokens.Ben, "POST", "/api/alert", { pid })).status, 404);
  }

  // changing the notice hides everyone until they agree again
  await call(admin, "PUT", "/api/admin/settings", { ...party, contact: "new@example.test" });
  const stale = await state(tokens.Cara);
  assert(!stale.me.agreed && !stale.neighbours && !stale.map);
  assert.equal((await call(tokens.Cara, "PUT", "/api/profile", {})).status, 403);
  await call(tokens.Cara, "POST", "/api/consent", { agree: true, noticeVersion: stale.notice.version });
  // buildings: only one on my own property can be chosen
  const Geo = require("./public/geo"), seedMap = require("./seed.json");
  {
    const mine = (await call(tokens.Cara, "GET", "/api/state")).j.me, lot = seedMap.parcels.find(p => p.id === mine.pid), here = Geo.buildingsOn(lot, seedMap.buildings).map(Geo.buildingKey);
    const elsewhere = seedMap.buildings.map(Geo.buildingKey).find(k => !here.includes(k));
    assert.equal((await call(tokens.Cara, "PUT", "/api/building", { bld: elsewhere })).status, 400);
    if (here.length) assert.equal((await call(tokens.Cara, "PUT", "/api/building", { bld: here[0] })).j.me.bld, here[0]);
    assert.equal((await call(tokens.Cara, "PUT", "/api/building", { bld: "" })).j.me.bld, "");
  }
  // saved overlays: anyone signed in may look, only the master may fetch or remove
  assert.equal((await call(tokens.Cara, "GET", "/api/overlays")).status, 200);
  for (const what of ["start", "pictures", "finish", "remove"]) assert.equal((await call(tokens.Cara, "POST", "/api/overlays/" + what, { name: "Ward 27", kind: "ward", overlays: ["erf"] })).status, 403);
  assert.equal((await call("", "GET", "/api/overlays")).status, 401);
  assert.deepEqual(await names(tokens.Cara), []);   // the others have not agreed again yet

  // streets: a Street Admin acts only on ordinary users of their own street
  {
    const v = stale.notice.version;
    for (const t of [admin, tokens.Ben, tokens.Dan]) await call(t, "POST", "/api/consent", { agree: true, noticeVersion: (await state(t)).notice.version });
    const road = p => R.streetName(p, SEED.roads);
    const home = SEED.parcels.filter(p => road(p) === "Windmill Road"), away = SEED.parcels.find(p => road(p) && road(p) !== "Windmill Road");
    assert(home.length > 4 && away);
    const join = async (n, p) => { const t = (await call("", "POST", "/api/register", { ...person(n), noticeVersion: (await state(admin)).notice.version }, n)).j.token; await profile(t, n, p.id); await call(admin, "POST", "/api/verify", { id: await id(t) }); return { t, id: await id(t) }; };
    const sam = await join("Sam", home[1]), tia = await join("Tia", home[2]), uma = await join("Uma", home[3]), vic = await join("Vic", away);
    const act = (t, target, action) => call(t, "POST", "/api/admin/user", { id: target, action }).then(r => r.status);
    assert.equal(await act(admin, sam.id, "make-admin"), 200);
    assert.equal(await act(sam.t, vic.id, "make-admin"), 403);
    assert.equal(await act(sam.t, tia.id, "make-admin"), 200);
    for (const a of ["block", "remove", "remove-admin", "reset-password"]) assert.equal(await act(sam.t, tia.id, a), 403, a + " another admin");
    for (const a of ["block", "remove"]) assert.equal(await act(sam.t, vic.id, a), 403, a + " other street");
    assert.equal(await act(sam.t, uma.id, "block"), 200);
    assert.equal((await state(uma.t)).me, undefined);   // blocking ends their session
    assert.equal(await act(sam.t, uma.id, "unblock"), 200);
    assert.equal(await act(admin, uma.id, "block"), 200);
    assert.equal(await act(sam.t, uma.id, "unblock"), 403);   // the master's block stays
    assert.equal(await act(sam.t, sam.id, "remove-admin"), 200);   // stepping down
    assert.equal((await call(sam.t, "POST", "/api/admin/user", { id: uma.id, action: "remove" })).status, 403);
    assert.equal(await act(admin, tia.id, "block"), 200);   // the master may block an admin, which also demotes them
    assert.equal((await state(admin)).admin.users.find(x => x.id === tia.id).admin, false);
    for (const x of [uma.id, tia.id]) assert.equal(await act(admin, x, "remove"), 200);

    // deleting your own account erases your reports too; a blocked person can still do it
    await call(vic.t, "POST", "/api/report", { kind: "suspicious", to: await id(admin), text: "vic was here" });
    await act(admin, vic.id, "block");
    const again = (await call("", "POST", "/api/account/login", { email: "vic@example.test", password: "password-Vic" }, "vic2")).j.token;
    assert.equal((await call(again, "DELETE", "/api/account", { password: "password-Vic" })).status, 200);
    assert(!(await state(admin)).admin.reports.some(r => r.text === "vic was here"));
    assert(v);
  }

  // blocklist: outlives the account; blocked people can still reach the master
  {
    for (const t of [admin, tokens.Ben, tokens.Cara, tokens.Dan]) await call(t, "POST", "/api/consent", { agree: true, noticeVersion: (await state(t)).notice.version });
    const v = (await state(admin)).notice.version, join = who => call("", "POST", "/api/register", { ...person("Bart"), noticeVersion: v }, who);
    const bart = (await join("b1")).j.token, bartId = await id(bart);
    await call(admin, "POST", "/api/admin/user", { id: bartId, action: "block" });
    assert((await state(admin)).blocklist.some(b => b.name === "Bart"));
    assert.equal((await state(tokens.Cara)).blocklist, undefined);
    assert.equal((await call(tokens.Cara, "POST", "/api/blocklist/lift", { id: (await state(admin)).blocklist[0].id })).status, 403);
    const again = (await call("", "POST", "/api/account/login", { email: "bart@example.test", password: "password-Bart" }, "b2")).j.token;
    assert((await state(again)).contact);
    assert.equal((await call(again, "POST", "/api/report", { to: "all", text: "I was blocked unfairly" })).status, 200);
    const r = (await state(admin)).admin.reports.find(x => x.text === "I was blocked unfairly");
    assert(r && r.kind === "abuse" && r.from === "Bart");
    await call(again, "DELETE", "/api/account", { password: "password-Bart" });
    const refused = await join("b3");
    assert(refused.status === 400 && refused.j.message.includes("report abuse"));
    const entry = async () => (await state(admin)).blocklist.find(b => b.name === "Bart");
    assert(await entry());
    await call(admin, "POST", "/api/blocklist/lift", { id: (await entry()).id });
    const back = (await join("b4")).j.token; assert(back);
    await call(admin, "POST", "/api/admin/user", { id: await id(back), action: "remove" });
  }

  // blocklist cross-check, everyone's private notes, tenure and dwelling type
  {
    const v = (await state(admin)).notice.version, adminPid = (await state(admin)).me.pid, join = (n, extra) => call("", "POST", "/api/register", { ...person(n), noticeVersion: v, ...extra }, "x" + Math.random());
    const verify = async t => call(admin, "POST", "/api/verify", { id: await id(t) });
    const gus = (await join("Gus")).j.token; await profile(gus, "Gus Grant", adminPid, { phone: "082 555 6666" });
    await call(admin, "POST", "/api/admin/user", { id: await id(gus), action: "block" });
    // same name in another order: waits for the master, even by invitation
    const code = (await call(admin, "POST", "/api/invite", { pid: adminPid })).j.code;
    const twin = (await join("Hal", { name: "grant, GUS", invite: code })).j.token;
    assert.equal((await state(twin)).me.status, "pending");
    assert.deepEqual((await state(admin)).admin.users.find(u => u.name === "grant, GUS").matches, ["name"]);
    // same phone number under another name, written with the dialling code
    const ivy = (await join("Ivy")).j.token; await profile(ivy, "Ivy", adminPid); await verify(ivy);
    await profile(ivy, "Ivy", adminPid, { phone: "+27 82 555 6666" });
    assert.equal((await state(ivy)).me.status, "pending");
    await verify(ivy);   // the master clears it, and saving again does not bring it back
    await profile(ivy, "Ivy", adminPid, { phone: "+27 82 555 6666" });
    assert.equal((await state(ivy)).me.status, "verified");
    for (const bad of [{ kind: "castle" }, { tenure: "" }]) assert.equal((await profile(ivy, "Ivy", adminPid, bad)).status, 400);
    assert.equal((await profile(ivy, "Ivy", adminPid, { kind: "outhouse", tenure: "tenant" })).status, 200);

    // several neighbours at one address
    const jon = (await join("Jon")).j.token; await profile(jon, "Jon", adminPid); await verify(jon);
    const seen = (await state(jon)).neighbours.filter(n => n.pid === adminPid).map(n => n.name);
    assert(seen.includes("Ivy") && seen.includes("Adam"));

    // a private note belongs to its writer, and changes only when the neighbour asks and the writer accepts
    const mine = { name: "Kim", email: "kim@example.test", pid: adminPid, kind: "house", phone: "082 100 0000", note: "garden gate" };
    assert.equal((await call(ivy, "POST", "/api/prefill", mine)).status, 200);
    assert(!(await state(admin)).prefills.some(n => n.name === "Kim"));
    assert(!JSON.stringify(await state(jon)).includes("garden gate"));
    const noteId = (await state(ivy)).prefills[0].id;
    assert.equal((await call(jon, "POST", "/api/prefill/remove", { id: noteId })).status, 404);
    const kim = (await join("Kim")).j.token; await profile(kim, "Kim", adminPid, { phone: "082 200 0000" }); await verify(kim);
    let n = (await state(ivy)).prefills[0];
    assert(n.phone === "082 100 0000" && !n.request && !n.updated);
    assert.equal((await call(kim, "POST", "/api/notes/request", {})).status, 200);
    n = (await state(ivy)).prefills[0];
    assert.equal(n.request.phone, "082 200 0000");
    assert.equal(n.phone, "082 100 0000");
    await call(ivy, "POST", "/api/prefill/answer", { id: noteId, accept: true });
    n = (await state(ivy)).prefills[0];
    assert(n.phone === "082 200 0000" && n.note === "garden gate" && !n.request);
    // editing the remark keeps their number; leaving removes what they entered, not the note
    await call(ivy, "POST", "/api/prefill", { ...mine, id: noteId, phone: n.phone, note: "blue gate" });
    await call(kim, "DELETE", "/api/account", { password: "password-Kim" });
    n = (await state(ivy)).prefills[0];
    assert(n.phone === "082 100 0000" && n.note === "blue gate");
    const kim2 = (await join("Kim")).j.token;
    await call(kim2, "DELETE", "/api/account", { password: "password-Kim", eraseNotes: true });
    for (const u of (await state(admin)).admin.users) if (["Ivy", "Jon", "Gus Grant", "grant, GUS"].includes(u.name)) await call(admin, "POST", "/api/admin/user", { id: u.id, action: "remove" });
    for (const b of (await state(admin)).blocklist) await call(admin, "POST", "/api/blocklist/lift", { id: b.id });
  }

  // an owner removes or blocks the tenants and employees of their own house, nobody else's
  {
    for (const t of [admin, tokens.Ben, tokens.Cara, tokens.Dan]) await call(t, "POST", "/api/consent", { agree: true, noticeVersion: (await state(t)).notice.version });
    const v = (await state(admin)).notice.version, home = SEED.parcels.find(p => p.address && p !== at && p !== close && p !== far);
    const join = async (n, extra) => { const r = await call("", "POST", "/api/register", { ...person(n), noticeVersion: v, pid: home.id, ...extra }, "h" + n); return r; };
    const owner = (await join("Olive", {})).j.token, ten = (await join("Theo", { tenure: "tenant" })).j.token, emp = (await join("Elsie", { tenure: "employee" })).j.token;
    const act = (t, target, action) => call(t, "POST", "/api/household", { id: target, action });
    const theo = await id(ten), elsie = await id(emp);
    assert.equal((await act(owner, theo, "remove")).status, 403);   // not before the owner is verified
    for (const t of [owner, ten, emp]) await call(admin, "POST", "/api/verify", { id: await id(t) });
    assert.deepEqual((await state(owner)).household.map(m => m.name).sort(), ["Elsie", "Theo"]);
    assert(!(await state(ten)).household);
    assert.equal((await act(ten, elsie, "remove")).status, 403);
    assert.equal((await act(emp, await id(owner), "remove")).status, 403);
    assert.equal((await act(tokens.Ben, theo, "block")).status, 403);
    assert.equal((await act(owner, theo, "remove")).status, 200);
    let me = (await state(ten)).me;
    assert(me.pid === "" && me.status === "pending" && me.movedOut);
    assert.equal((await profile(ten, "Theo", home.id, { tenure: "tenant" })).status, 200);   // removed is not blocked
    // becoming the owner needs a neighbour's confirmation again
    await call(admin, "POST", "/api/verify", { id: theo });
    await profile(ten, "Theo", home.id, { tenure: "owner" });
    assert.equal((await state(ten)).me.status, "pending");
    const barredState = (await act(owner, elsie, "block")).j;
    assert.equal(barredState.houseBars.length, 1);
    assert.equal((await profile(emp, "Elsie", home.id, { tenure: "employee" })).status, 400);
    await call(emp, "DELETE", "/api/account", { password: "password-Elsie" });
    assert.equal((await join("Elsie", { tenure: "employee" })).status, 400);   // the block outlives the account
    const bar = barredState.houseBars[0].id;
    assert.equal((await call(tokens.Ben, "POST", "/api/household/unblock", { id: bar })).status, 403);
    assert.equal((await call(owner, "POST", "/api/household/unblock", { id: bar })).status, 200);
    const back = await join("Elsie", { tenure: "employee" });
    assert.equal(back.status, 200);
    // an owner who lives elsewhere says so; nobody but an owner can
    assert.equal((await profile(owner, "Olive", home.id, { use: "rented" })).j.me.use, "rented");
    assert.equal((await state(owner)).me.status, "verified");
    await call(admin, "POST", "/api/verify", { id: await id(back.j.token) });
    assert((await state(owner)).household.some(m => m.name === "Elsie"));
    assert.equal((await act(owner, await id(back.j.token), "remove")).status, 200);   // same powers while living elsewhere
    assert.equal((await profile(back.j.token, "Elsie", home.id, { tenure: "employee", use: "rented" })).j.me.use, "");
    for (const t of [owner, ten, back.j.token]) await call(admin, "POST", "/api/admin/user", { id: await id(t), action: "remove" });
    // apartments: each unit is its own household, and a unit owner has no powers until the master confirms the unit
    const flat = async (n, unit, tenure) => { const r = await join(n, { kind: "apartment", unit, tenure }); assert.equal(r.status, 200, n + " " + JSON.stringify(r.j)); return r; };
    assert.equal((await join("Nounit", { kind: "apartment" })).status, 400);
    const ann = (await flat("Aunita", "5", "owner")).j.token, tia = (await flat("Tiasha", "5", "tenant")).j.token, rex = (await flat("Rexford", "6", "tenant")).j.token;
    for (const t of [tia, rex]) await call(admin, "POST", "/api/verify", { id: await id(t) });
    await call(admin, "POST", "/api/verify", { id: await id(ann) });
    assert.deepEqual((await state(ann)).household.map(m => m.name), ["Tiasha"]);
    assert.equal((await act(ann, await id(rex), "remove")).status, 403);
    // spouse: only to someone in the same unit, only once accepted
    const sam = (await flat("Samira", "5", "tenant")).j.token, offer = (t, o) => call(t, "POST", "/api/ownership", o);
    assert.equal((await offer(ann, { action: "offer", type: "spouse", to: await id(rex) })).status, 403);
    assert.equal((await offer(tia, { action: "offer", type: "spouse", to: await id(sam) })).status, 403);
    await offer(ann, { action: "offer", type: "spouse", to: await id(sam) });
    assert.equal((await state(sam)).me.tenure, "tenant");
    const asked = (await state(sam)).ownership.received[0];
    assert.equal((await offer(tia, { action: "accept", id: asked.id })).status, 404);
    assert.equal((await offer(sam, { action: "accept", id: asked.id })).status, 200);
    let s5 = await state(sam);
    assert(s5.me.tenure === "owner" && s5.me.status === "verified" && s5.ownership.spouse.name === "Aunita" && s5.household.some(m => m.name === "Tiasha"));
    assert.equal((await act(ann, await id(sam), "block")).status, 403);
    // unlinking puts them back, and still does not let either remove the other
    await offer(ann, { action: "unlink" });
    assert.equal((await state(sam)).me.tenure, "tenant");
    assert.equal((await act(ann, await id(sam), "block")).status, 403);
    // transfer: takes effect only when accepted; the old owner stays as a tenant
    assert.equal((await offer(ann, { action: "offer", type: "transfer", to: await id(tia) })).status, 400);
    await offer(ann, { action: "offer", type: "transfer", to: await id(tia), after: "tenant" });
    await offer(tia, { action: "accept", id: (await state(tia)).ownership.received[0].id });
    assert.equal((await state(tia)).me.tenure, "owner");
    assert.equal((await state(ann)).me.tenure, "tenant");
    assert((await state(tia)).household.some(m => m.name === "Aunita"));
    // incidents: verified people only, reporter named, removable by the reporter or the master; only the master adds numbers
    const place = (await state(ann)).me.pid, post = (t, o) => call(t, "POST", "/api/incident", { type: "theft", pid: place, note: "Bin taken", ...o });
    const unverified = (await join("Newbie", {})).j.token;
    assert.equal((await post(unverified)).status, 403);
    assert.equal((await post(ann, { type: "nope" })).status, 400);
    assert.equal((await post(ann, { at: "2020-01-01T00:00:00Z" })).status, 400);
    assert.equal((await post(ann)).status, 200);
    const seen = (await state(tia)).incidents[0];
    assert(seen.name && seen.note === "Bin taken" && !seen.mine);
    assert.deepEqual((await state(unverified)).incidents || [], []);
    assert.equal((await call(tia, "POST", "/api/incident/remove", { id: seen.id })).status, 404);
    assert.equal((await call(admin, "POST", "/api/incident/remove", { id: seen.id })).status, 200);
    assert.equal((await call(ann, "PUT", "/api/contacts", { contacts: [] })).status, 403);
    assert.equal((await call(ann, "PUT", "/api/services", { token: "x" })).status, 403);
    const set = await call(admin, "PUT", "/api/contacts", { contacts: [{ name: "CPF", number: "031 000 0000" }, { name: "", number: "" }] });
    assert.equal(set.j.contacts.length, 1);
    assert.equal((await call(ann, "GET", "/api/services")).j.configured, false);
    const keyed = await call(admin, "PUT", "/api/services", { token: "secret-token" });
    assert(keyed.j.esp.token === true && !JSON.stringify(keyed.j).includes("secret-token"));
    await call(admin, "POST", "/api/admin/user", { id: await id(unverified), action: "remove" });
    for (const t of [ann, tia, rex, sam]) await call(admin, "POST", "/api/admin/user", { id: await id(t), action: "remove" });
  }

  // demo, notes and invitations
  {
    for (const t of [admin, tokens.Ben, tokens.Cara, tokens.Dan]) await call(t, "POST", "/api/consent", { agree: true, noticeVersion: (await state(t)).notice.version });
    const v = (await state(admin)).notice.version, join = (n, extra, who) => call("", "POST", "/api/register", { ...person(n), noticeVersion: v, ...extra }, who || n);
    const adminPid = (await state(admin)).me.pid, nextTo = SEED.parcels.find(p => p.address && p.id !== adminPid && R.gap(p.ring, SEED.parcels.find(x => x.id === adminPid).ring) < 40);
    const real = fs.readFileSync(path.join(dir, "watch.json"), "utf8"), realUsers = JSON.parse(real).users.length;

    // the master's private notes: nobody else sees them
    const note = { name: "Wendy", email: "wendy@example.test", pid: nextTo.id, kind: "house", phone: "082 111 2222", note: "has a big dog" };
    assert.equal((await call(admin, "POST", "/api/prefill", note)).j.prefills.length, 1);
    assert(!(await state(tokens.Cara)).prefills || !(await state(tokens.Cara)).prefills.length);
    assert(!JSON.stringify(await state(tokens.Cara)).includes("big dog"));
    for (const x of ["wendy@example.test", "082 111 2222", "big dog"]) assert(!fs.readFileSync(path.join(dir, "watch.json"), "utf8").includes(x));
    const wendy = (await join("Wendy")).j.token;
    assert(!JSON.stringify(await state(wendy)).includes("big dog"));
    await profile(wendy, "Wendy", nextTo.id);
    assert.equal((await state(admin)).prefills[0].updated, false);   // not before she is confirmed
    await call(admin, "POST", "/api/verify", { id: await id(wendy) });
    // kept after joining; only what she filled in replaces what was typed
    let n = (await state(admin)).prefills[0];
    assert(n.updated && n.note === "has a big dog" && n.phone === "082 000 0005" && n.email === "wendy@example.test" && n.tenure === "owner");
    assert.equal((await profile(wendy, "Wendy", nextTo.id, { phone: "" })).status, 400);   // a phone number is compulsory
    await profile(wendy, "Wendy", nextTo.id, { tenure: "tenant" });
    n = (await state(admin)).prefills[0];
    assert(n.phone === "082 000 0005" && n.tenure === "tenant");

    // invitations: only for a property close by, once only, verified straight away
    const away = SEED.parcels.find(p => p.address && R.gap(p.ring, nextTo.ring) > 300);
    await call(admin, "POST", "/api/prefill", { name: "Xavier", email: "xavier@example.test", pid: nextTo.id, kind: "apartment", phone: "082 333 4444" });
    assert.equal((await call(wendy, "POST", "/api/invite", { pid: away.id })).status, 403);
    const code = (await call(wendy, "POST", "/api/invite", { pid: nextTo.id })).j.code;
    assert.equal((await call("", "POST", "/api/invite/check", { code }, "inv")).j.from, "Wendy");
    assert.equal((await join("Xavier", { invite: "nonsense" })).status, 400);
    const xavier = (await join("Xavier", { invite: code }, "x2")).j.token, x = await state(xavier);
    assert(x.me.status === "verified" && x.me.pid === nextTo.id);
    assert.equal((await join("Yan", { invite: code })).status, 400);
    assert.equal((await state(admin)).prefills.length, 2);
    await profile(xavier, "Xavier", nextTo.id);
    assert.equal((await state(xavier)).me.status, "verified");
    // a blocked inviter's unused invitations die
    const code2 = (await call(wendy, "POST", "/api/invite", { pid: nextTo.id })).j.code;
    await call(admin, "POST", "/api/admin/user", { id: await id(wendy), action: "block" });
    assert.equal((await join("Yan", { invite: code2 }, "y2")).status, 400);

    // the demo world never touches the real one
    const before = JSON.parse(fs.readFileSync(path.join(dir, "watch.json"), "utf8"));
    const d = (await call(admin, "PUT", "/api/demo", { on: true })).j;
    assert(d.demo.on && d.demo.neighbour.password && d.admin.users.length === 2);
    assert.deepEqual(d.neighbours.map(n => n.name), ["Demo Neighbour"]);
    const bot = (await call("", "POST", "/api/account/login", { email: d.demo.neighbour.email, password: d.demo.neighbour.password }, "bot")).j.token;
    assert((await call(admin, "POST", "/api/demo/enter")).j.token);
    assert.deepEqual((await state(bot)).neighbours.map(n => n.name), ["Adam"]);
    assert.equal((await state(bot)).demoUser, true);
    assert.equal((await call(bot, "POST", "/api/demo/enter")).status, 403);
    const dcode = (await call(bot, "POST", "/api/invite", { pid: (await state(bot)).me.pid })).j.code;
    const zed = (await join("Zed", { invite: dcode })).j.token;
    assert.equal((await state(zed)).me.status, "verified");
    await call(admin, "POST", "/api/admin/user", { id: d.admin.users.find(u => !u.master && u.name === "Demo Neighbour").id, action: "make-admin" });
    await call(bot, "POST", "/api/report", { kind: "suspicious", to: await id(admin), text: "demo only" });
    assert.equal((await call(admin, "PUT", "/api/admin/settings", party)).status, 400);
    assert(!(await state(tokens.Cara)).neighbours.some(n => n.name === "Demo Neighbour" || n.name === "Zed"));
    const after = JSON.parse(fs.readFileSync(path.join(dir, "watch.json"), "utf8"));
    assert.deepEqual(after.users, before.users); assert.deepEqual(after.reports, before.reports);
    // the demo neighbour stays next door when you move
    await profile(admin, "Adam", away.id);
    const moved = (await state(admin)).neighbours.map(n => n.name);
    assert(moved.includes("Demo Neighbour"));
    // switching off signs demo accounts out and shows the real neighbourhood again
    const off = (await call(admin, "PUT", "/api/demo", { on: false })).j;
    assert.equal(off.me.pid, adminPid); assert(!off.admin.users.some(u => u.name === "Zed"));
    assert.equal((await call(bot, "GET", "/api/state")).status, 401);
    assert.equal((await call("", "POST", "/api/account/login", { email: d.demo.neighbour.email, password: d.demo.neighbour.password }, "bot2")).status, 400);
    assert(realUsers);
  }

  // PIN sign-in, and five wrong tries switch it off
  const dev = (await call(tokens.Cara, "POST", "/api/account/quick", { kind: "pin4", code: "4821" })).j;
  const quick = code => call("", "POST", "/api/account/login", { quick: { deviceId: dev.deviceId, deviceSecret: dev.deviceSecret, code } }, "q");
  assert((await quick("4821")).j.token);
  let last; for (let i = 0; i < 5; i++) last = await quick("0000");
  assert.equal(last.status, 423); assert.equal((await quick("4821")).status, 401);

  // deleting removes the account; the master cannot leave others without one
  assert.equal((await call(admin, "DELETE", "/api/account", { password: "password-Adam" })).status, 400);
  assert.equal((await call(tokens.Cara, "DELETE", "/api/account", { password: "password-Cara" })).status, 200);
  assert.equal((await call(tokens.Cara, "GET", "/api/state")).status, 401);
  for (const u of (await state(admin)).admin.users) if (!u.master) await call(admin, "POST", "/api/admin/user", { id: u.id, action: "remove" });
  assert.equal((await call(admin, "DELETE", "/api/account", { password: "password-Adam" })).status, 200);
  assert.equal((await call("", "GET", "/api/public")).j.first, true);
  assert.equal((await call("forged.1.zzz.sig", "GET", "/api/state")).status, 401);
  assert.equal((await call("", "GET", "/../server.js")).status, 404);
  assert.equal((await call("", "GET", "/%2e%2e/server.js")).status, 404);

  // street lookup, against a stand-in for the municipal service
  assert.equal(streets.baseName("Vernon Road"), "VERNON");
  assert.equal(streets.baseName("x' OR 1=1 --"), "X OR 1 1");
  const ring = [[31.0001, -29.8461], [31.0003, -29.8461], [31.0003, -29.8463], [31.0001, -29.8463]];
  const fake = async url => {
    const features = url.includes("MapServer/17") ? [{ attributes: { STRNUM: "7", STRNAME: "TEST" }, geometry: { rings: [ring] } }]
      : url.includes("Open_Spaces") ? [] : [{ attributes: { ROAD_NAME: "TEST", ROAD_TYPE: "RD" }, geometry: { paths: [[[31.0001, -29.846], [31.0004, -29.846]]] } }];
    return { ok: true, json: async () => ({ features }) };
  };
  const found = await streets.findStreet("test road", SEED, fake);
  assert.equal(found.name, "Test Road"); assert.equal(found.parcels[0].address, "7 Test Road");
  await assert.rejects(streets.findStreet("ab", SEED, fake));

  // EskomSePush: one call per answer until it goes stale; a refusal keeps the last good answer and says why
  const services = require("./services"), realFetch = global.fetch;
  let calls = 0;
  global.fetch = async (url, o) => {
    calls++; assert.equal(o.headers.token, "t0ken");
    return { ok: true, json: async () => url.includes("/schedule") ? { events: [{ start: "2026-12-04T18:00:00+02:00", end: "2026-12-04T20:00:00+02:00", note: "Stage 2" }] } : { health: { state: "OK" }, reports: [1, 2] } };
  };
  const first = await services.status("t0ken", "sched", "area_1");
  assert(first.schedule.length === 1 && first.reports.map(r => r.category).join() === "electricity,water,internet" && first.reports[2].reports === 2);
  await services.status("t0ken", "sched", "area_1"); assert.equal(calls, 4);
  services.forget(); global.fetch = async () => ({ ok: false, status: 429 });
  assert.match((await services.status("t0ken", "sched", "")).error, /allowance/);
  global.fetch = realFetch;
  console.log("ok");
  // address search: the map's own addresses while typing; OpenStreetMap only on request, matched to a property
  const address = require("./address"), parcels = new Map(SEED.parcels.map(p => [p.id, p])), home = SEED.parcels.find(p => p.address);
  const never = async () => { throw new Error("nothing should leave the server while typing"); };
  const local = await address.search(home.address, false, parcels, never);
  assert(!local.osm && local.results.some(r => r.pid === home.id));
  const centreOf = [0, 1].map(i => home.ring.reduce((s, p) => s + p[i], 0) / home.ring.length);
  let asked = 0;
  const reply = list => async (url, opts) => { asked++; assert(url.startsWith("https://nominatim.openstreetmap.org/search?") && /NeighbourhoodWatch/.test(opts.headers["user-agent"])); return { ok: true, json: async () => list }; };
  const near = { lon: String(centreOf[0]), lat: String(centreOf[1]), category: "building" };
  const osm = await address.search("Some Place", true, parcels, reply([near, { ...near, category: "highway" }, { lon: "18.4", lat: "-33.9", category: "building" }]));
  assert(osm.osm && osm.results.length === 1 && osm.results[0].pid === home.id);
  await address.search("some place", true, parcels, never);   // cached
  assert.equal(asked, 1);
  await assert.rejects(address.search("Other Place", true, parcels, async () => ({ ok: false, status: 403 })), /did not answer/);
  // detect my location: nearest properties first, nothing for somewhere far away
  assert.equal(address.locate(centreOf[1], centreOf[0], parcels).results[0].pid, home.id);
  assert.deepEqual(address.locate(-33.9, 18.4, parcels).results, []);
  assert.throws(() => address.locate("x", 1, parcels), /did not come through/);
  // saved overlays: names and pictures are checked, areas share pictures, removing keeps what another area uses
  const odir = fs.mkdtempSync(path.join(require("os").tmpdir(), "ov-")), open = require("./overlays"), ov = open(odir);
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(8)]).toString("base64");
  const one = ov.start({ name: "Ward 27", kind: "ward", overlays: ["erf", "nonsense"] }), two = ov.start({ name: "Musgrave", kind: "suburb", overlays: ["erf"] });
  ov.add(one, { "erf/0.002/15500_-14925": png }); ov.add(two, { "erf/0.002/15500_-14925": png });
  for (const bad of ["../x/0.002/1_1", "erf/0.002/../../x", "zoning/0.002/1_1", "erf/0.003/1_1", "erf/0.002/1_1/x"]) assert.throws(() => ov.add(one, { [bad]: png }), /name/);
  assert.throws(() => ov.add(one, { "erf/0.002/1_1": Buffer.from("<svg/>").toString("base64") }), /not a map picture/);
  assert.deepEqual(ov.index().have, { "erf/0.002": ["15500_-14925"] });
  assert(ov.picture("/overlays/erf/0.002/15500_-14925.png") && !ov.picture("/overlays/erf/0.002/..%2f.png") && !ov.picture("/overlays/index.json"));
  ov.remove(one); assert(ov.picture("/overlays/erf/0.002/15500_-14925.png"));
  assert.equal(open(odir).index().areas.length, 1);
  ov.remove(two); assert(!ov.picture("/overlays/erf/0.002/15500_-14925.png"));
  fs.rmSync(odir, { recursive: true, force: true });
  server.close(); fs.rmSync(dir, { recursive: true, force: true });
})().catch(e => { console.error(e); process.exit(1); });
