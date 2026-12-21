"use strict";
// node test-guideclient.js: the Benefit Guide comes from its app, falls back to the last copy, then to the one built into BDS
const assert = require("assert"), fs = require("fs"), os = require("os"), path = require("path"), make = require("./guideclient"), bundled = require("./guide");
(async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "gc-")); let t = 0, calls = 0, mode = "ok";
  const remote = { ...bundled, NOTE: "from the app", appVersion: "1.0.1", tables: [{ scheme: "Polmed", option: "Aquarium", year: 2026, practice: "054", rows: [{ code: "8101", desc: "", status: "covered", amount: 300, rule: "" }] }] };
  const f = async (url, o) => { calls++; assert.ok(/\/guide$/.test(url) && o.headers.authorization === "Bearer k1"); if (mode === "down") throw new Error("down"); if (mode === "bad") return { ok: true, json: async () => ({ GUIDE: [] }) }; return { ok: true, json: async () => remote }; };
  const c = make({ dataDir: d, bundled, fetchImpl: f, everyMs: 1000, now: () => t });
  let g = await c.get(); assert.strictEqual(g.source, "bundled", "app not installed yet"); assert.strictEqual(calls, 0);
  fs.writeFileSync(path.join(d, "benefit-guide.json"), JSON.stringify({ url: "http://app:3953/", key: "k1" })); t += 20000;
  g = await c.get(); assert.strictEqual(g.source, "app"); assert.strictEqual(g.NOTE, "from the app"); assert.strictEqual(g.appVersion, "1.0.1"); assert.strictEqual(g.tables[0].rows[0].amount, 300, "tables reach BDS"); assert.ok(fs.existsSync(path.join(d, "benefit-guide-cache.json")));
  await c.get(); assert.strictEqual(calls, 1, "asked once a minute at most");
  t += 70000; mode = "down"; g = await c.get(); assert.strictEqual(g.source, "cache"); assert.strictEqual(g.NOTE, "from the app", "last good copy");
  t += 70000; mode = "bad"; g = await c.get(); assert.strictEqual(g.source, "cache", "a broken answer is never used");
  fs.unlinkSync(path.join(d, "benefit-guide-cache.json")); t += 70000; g = await c.get(); assert.strictEqual(g.source, "bundled");
  t += 70000; mode = "ok"; g = await c.get(); assert.strictEqual(g.source, "app", "recovers by itself");
  fs.rmSync(d, { recursive: true, force: true }); console.log("guide client tests passed");
})().catch(e => { console.error(e); process.exit(1); });
