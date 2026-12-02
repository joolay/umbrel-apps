// JAB tests: accounts, config cleaning and the HTTP flows of the dashboard and its Admin panel (temp data folder, no network).
"use strict";
const assert = require("assert"), fs = require("fs"), os = require("os"), path = require("path");
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "jab-"));
const dash = require("./server"), { accounts, store } = dash, cfg = require("./config");

const listen = (s) => new Promise((r) => s.listen(0, "127.0.0.1", () => r(s.address().port)));
const call = (port) => async (m, p, body, tok) => {
  const r = await fetch(`http://127.0.0.1:${port}/${p}`, { method: m, headers: { "content-type": "application/json", ...(tok ? { "x-gd-token": tok } : {}) }, body: body ? JSON.stringify(body) : undefined, redirect: "manual" });
  let j = {}; try { j = await r.clone().json(); } catch {} return { s: r.status, j, r };
};
const nap = () => new Promise((r) => setTimeout(r, 750));
let n = 0; const ok = (name, f) => f().then(() => { n++; }, (e) => { console.error("FAIL:", name, "\n", e.message); process.exit(1); });

(async () => {
  const dport = await listen(dash.server), D = call(dport); D.port = dport;
  let ADM = "";   // the admin session token; A() is the Admin panel API (/api/admin/...) called as that admin
  const A = (m, p, body) => D(m, p.replace(/^api\//, "api/admin/"), body, ADM);
  await ok("config cleaning", async () => {
    assert.strictEqual(cfg.cleanUrl("javascript:alert(1)"), "");
    assert.strictEqual(cfg.cleanUrl("https://a.b/c"), "https://a.b/c");
    const c = cfg.cleanConfig({ practice: { name: "<b>X</b>" }, apps: [{ id: "a", name: "A", url: "javascript:x", glyph: "nope" }] });
    assert.ok(!/[<>]/.test(c.practice.name)); assert.strictEqual(c.apps[0].url, "");
    assert.ok(cfg.GLYPHS.includes(c.apps[0].glyph));
  });
  await ok("first-run setup: page, one-time setup route, then closed", async () => {
    assert.strictEqual((await D("GET", "api/app-config")).j.setup, true);
    assert.ok((await (await fetch(`http://127.0.0.1:${D.port}/`)).text()).includes("Create the first admin"), "setup page while nobody exists");
    assert.strictEqual((await D("POST", "api/setup", { email: "bad", name: "x", password: "longenough1" })).s, 400);
    assert.strictEqual((await D("POST", "api/setup", { email: "a@x.co", name: "Dr A", password: "short" })).s, 400);
    const r = await D("POST", "api/setup", { email: "a@x.co", name: "Dr A", password: "longenough1" }); assert.strictEqual(r.s, 201); assert.ok(/jab_token=/.test(r.r.headers.get("set-cookie") || ""), "signs the new admin in");
    assert.strictEqual((await D("GET", "api/app-config")).j.setup, false);
    assert.strictEqual((await D("POST", "api/setup", { email: "z@x.co", name: "Z", password: "longenough1" })).s, 409, "setup closes once someone exists");
    assert.ok(!(await (await fetch(`http://127.0.0.1:${D.port}/`)).text()).includes("Create the first admin"), "gate afterwards");
    ADM = (await D("POST", "api/account/login", { email: "a@x.co", password: "longenough1" })).j.token; assert.ok(ADM);
  });
  await ok("Admin panel API needs an admin session", async () => {
    assert.strictEqual((await D("GET", "api/admin/overview")).s, 401);
    const ov = await A("GET", "api/overview"); assert.strictEqual(ov.s, 200); assert.strictEqual(ov.j.users.length, 1); assert.ok(!JSON.stringify(ov.j).includes("hash"), "no hashes leak");
    const c = await A("POST", "api/users", { email: "m@x.co", name: "Mem", role: "receptionist", password: "memberpass1" }); assert.strictEqual(c.s, 201);
    const mt = (await D("POST", "api/account/login", { email: "m@x.co", password: "memberpass1" })).j.token;
    for (const [m, p, b] of [["GET", "api/admin/overview"], ["POST", "api/admin/users", { email: "q@x.co", name: "Q", role: "admin", password: "longenough1" }], ["PUT", "api/admin/practice", { name: "Hacked" }]]) assert.strictEqual((await D(m, p, b, mt)).s, 403, p + " refused for a receptionist");
    assert.notStrictEqual((await A("GET", "api/overview")).j.practice.name, "Hacked");
  });
  await ok("practice name saves", async () => { const r = await A("PUT", "api/practice", { name: "Berea Dental", tagline: "Hi" }); assert.strictEqual(r.s, 200); assert.strictEqual(r.j.practice.name, "Berea Dental"); });
  await ok("sign-in, wrong password, no self-registration", async () => {
    assert.ok([400, 401, 403].includes((await D("POST", "api/account/login", { email: "a@x.co", password: "nope" })).s));
    assert.strictEqual((await D("POST", "api/account/register", {})).s, 410);
  });
  let tok, ed;
  await ok("login + me + dashboard config", async () => {
    const l = await D("POST", "api/account/login", { email: "a@x.co", password: "longenough1" }); assert.strictEqual(l.s, 200); tok = l.j.token; assert.ok(tok);
    const me = await D("GET", "api/account/me", null, tok); assert.strictEqual(me.s, 200);
    assert.strictEqual((await D("GET", "api/jab")).s, 401);
    const j = await D("GET", "api/jab", null, tok); assert.strictEqual(j.s, 200); assert.ok(j.j.config.apps.length >= 1);
  });
  await ok("roles: receptionist sees no adminOnly apps and cannot edit", async () => {
    const c = (await D("GET", "api/jab", null, tok)).j.config || (await D("GET", "api/jab", null, tok)).j;
    const body = { ...c, apps: [...c.apps, { id: "secret", name: "Secret", url: "/s", adminOnly: true }] };
    assert.strictEqual((await D("PUT", "api/jab", body, tok)).s, 200);
    ed = (await D("POST", "api/account/login", { email: "m@x.co", password: "memberpass1" })).j.token;
    const mj = (await D("GET", "api/jab", null, ed)).j, apps = (mj.config || mj).apps;
    assert.ok(!apps.some((a) => a.id === "secret"), "adminOnly hidden from members");
    assert.ok([401, 403].includes((await D("PUT", "api/jab", body, ed)).s), "receptionist cannot save");
  });
  await ok("last admin cannot be removed, disabled or demoted", async () => {
    const id = (await A("GET", "api/overview")).j.users.find((u) => u.email === "a@x.co").id;
    assert.ok((await A("DELETE", "api/users/" + id)).s >= 400);
    assert.ok((await A("PATCH", "api/users/" + id, { disabled: true })).s >= 400);
    assert.ok((await A("PATCH", "api/users/" + id, { role: "receptionist" })).s >= 400);
  });
  await ok("sign out everywhere kills old tokens; reset password works", async () => {
    const id = (await A("GET", "api/overview")).j.users.find((u) => u.email === "m@x.co").id;
    assert.strictEqual((await D("GET", "api/account/me", null, ed)).s, 200);
    await A("POST", `api/users/${id}/signout`);
    assert.strictEqual((await D("GET", "api/account/me", null, ed)).s, 401);
    assert.strictEqual((await A("POST", `api/users/${id}/password`, { password: "brandnew123" })).s, 200);
    assert.strictEqual((await D("POST", "api/account/login", { email: "m@x.co", password: "brandnew123" })).s, 200);
  });
  await ok("change own password", async () => {
    assert.ok((await D("POST", "api/account/password", { current: "wrong", password: "another123" }, tok)).s >= 400);
    assert.strictEqual((await D("POST", "api/account/password", { current: "longenough1", password: "another123" }, tok)).s, 200);
    assert.strictEqual((await D("POST", "api/account/login", { email: "a@x.co", password: "another123" })).s, 200);
  });
  await ok("quick access: set up, sign in, 5 wrong tries removes device", async () => {
    const t = (await D("POST", "api/account/login", { email: "a@x.co", password: "another123" })).j.token;
    const s = await D("POST", "api/account/quick", { kind: "pin4", code: "4821", label: "test" }, t); assert.strictEqual(s.s, 201, JSON.stringify(s.j));
    const dev = { id: s.j.deviceId, secret: s.j.deviceSecret }; assert.ok(dev.id && dev.secret, "device id+secret returned");
    await nap(); const q = await D("POST", "api/account/login", { quick: { deviceId: dev.id, deviceSecret: dev.secret, code: "4821" } }); assert.strictEqual(q.s, 200, JSON.stringify(q.j));
    let last; for (let i = 0; i < 5; i++) { await nap(); last = await D("POST", "api/account/login", { quick: { deviceId: dev.id, deviceSecret: dev.secret, code: "0000" } }); }
    assert.ok(last.s >= 400);
    await nap(); assert.ok((await D("POST", "api/account/login", { quick: { deviceId: dev.id, deviceSecret: dev.secret, code: "4821" } })).s >= 400, "device removed after 5 fails");
  });
  await ok("static pages and healthz", async () => {
    assert.strictEqual((await D("GET", "healthz")).s, 200); assert.strictEqual((await D("GET", "jz.js")).s, 200); assert.strictEqual((await D("GET", "admin.js")).s, 404);
    assert.strictEqual((await D("GET", "../../etc/passwd")).s === 200, false);
  });
  console.log(`jab tests passed (${n} groups)`); process.exit(0);
})();
