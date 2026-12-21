"use strict";
// node test.js: the Benefit Guide app serves the guide only with its key and tells BDS where it is.
const assert = require("assert"), fs = require("fs"), os = require("os"), path = require("path"), http = require("http");
const make = require("./server");
const get = (port, p, auth) => new Promise((ok, bad) => http.get({ port, path: p, headers: auth ? { authorization: auth } : {} }, r => { let b = ""; r.on("data", d => b += d); r.on("end", () => ok({ s: r.statusCode, b })); }).on("error", bad));
(async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "bg-")), data = path.join(d, "data"), bds = path.join(d, "bds"); fs.mkdirSync(bds);
  const g = make({ dataDir: data, bdsDir: bds, apiUrl: "http://x:3953" });
  await new Promise(r => g.api.listen(0, r)); await new Promise(r => g.web.listen(0, r));
  const ap = g.api.address().port, wp = g.web.address().port;
  assert.strictEqual((await get(ap, "/guide")).s, 401, "no key, no guide"); assert.strictEqual((await get(ap, "/guide", "Bearer nope")).s, 401);
  const r = await get(ap, "/guide", "Bearer " + g.key); assert.strictEqual(r.s, 200); const j = JSON.parse(r.b);
  assert.ok(j.GUIDE.every(m => m.scheme && m.options.length), "every entry has its scheme and plan list"); assert.ok(j.GUIDE.length >= 6 && j.CODES.map(c => c.code).join() === "8937,8131,8132,8941" && j.appVersion && j.NOTE);
  assert.ok(g.announce()); const a = JSON.parse(fs.readFileSync(path.join(bds, "benefit-guide.json"), "utf8")); assert.deepStrictEqual(a, { url: "http://x:3953", key: g.key });
  assert.strictEqual(fs.readFileSync(path.join(data, "api-key"), "utf8").trim(), g.key, "the key is kept");
  const st = JSON.parse((await get(wp, "/api/status")).b); assert.strictEqual(st.linked, true); assert.ok(st.aids.length >= 6);
  assert.strictEqual((await get(wp, "/healthz")).s, 200); assert.strictEqual((await get(wp, "/")).s, 200);
  assert.ok(!JSON.stringify(st).includes(g.key), "the key never shows on the status page");
  // tables: saved through the page's own routes and handed to BDS with the guide
  const put = (port, p, m, b) => new Promise((ok, bad) => { const q = http.request({ port, path: p, method: m, headers: { "content-type": "application/json" } }, r => { let x = ""; r.on("data", c => x += c); r.on("end", () => ok({ s: r.statusCode, j: x ? JSON.parse(x) : {} })); }); q.on("error", bad); q.end(b ? JSON.stringify(b) : undefined); });
  assert.strictEqual((await put(wp, "/api/tables", "PUT", { scheme: "Polmed", option: "Aquarium", year: 2026, rows: [{ code: "8101", desc: "Consult", status: "covered", amount: 300, rule: "2 a year" }] })).s, 200);
  assert.strictEqual((await put(wp, "/api/tables", "PUT", { scheme: "", year: 2026, rows: [] })).s, 400);
  assert.strictEqual((await put(wp, "/api/tables", "GET")).j.tables.length, 1);
  const g2 = JSON.parse((await get(ap, "/guide", "Bearer " + g.key)).b); assert.strictEqual(g2.tables.length, 1); assert.strictEqual(g2.tables[0].rows[0].amount, 300); assert.strictEqual(g2.tables[0].practice, "054");
  assert.strictEqual((await put(wp, "/api/settings", "PUT", { apiKey: "sk-ant-" + "y".repeat(30) })).j.hasKey, true); assert.ok(!JSON.stringify((await put(wp, "/api/settings", "GET")).j).includes("yyyyy"));
  g.close(); fs.rmSync(d, { recursive: true, force: true }); console.log("benefit guide app tests passed");
})().catch(e => { console.error(e); process.exit(1); });
