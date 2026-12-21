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
  g.close(); fs.rmSync(d, { recursive: true, force: true }); console.log("benefit guide app tests passed");
})().catch(e => { console.error(e); process.exit(1); });
