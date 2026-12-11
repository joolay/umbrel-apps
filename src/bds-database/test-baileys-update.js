"use strict";
// node test-baileys-update.js: the Baileys update check, against a fake npm (nothing is fetched).
const assert = require("assert"), fs = require("fs"), os = require("os"), path = require("path");
(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bupd-")), told = []; let latest = "7.2.0", up = true;
  const mk = () => require("./baileys-update")({ dataDir: dir, installed: "7.2.0", notify: async i => told.push(i.latest), fetchImpl: async () => up ? { ok: true, json: async () => ({ version: latest }) } : { ok: false } });
  const N = mk()._newer;
  assert.ok(N("7.2.1", "7.2.0") && N("7.10.0", "7.9.9") && N("7.0.0", "7.0.0-rc14") && N("7.0.0-rc14", "7.0.0-rc.6") && !N("7.2.0", "7.2.0") && !N("7.1.9", "7.2.0") && !N("x", "7.2.0"));
  const b = mk(); assert.strictEqual((await b.check()).update, false); assert.deepStrictEqual(told, []);
  latest = "7.3.0"; let i = await b.check(); assert.ok(i.update && i.latest === "7.3.0" && i.installed === "7.2.0"); assert.deepStrictEqual(told, ["7.3.0"]);
  await b.check(); assert.deepStrictEqual(told, ["7.3.0"], "told once per version");
  assert.deepStrictEqual(told.length, 1); await mk().check(); assert.strictEqual(told.length, 1, "remembered across restarts");
  latest = "7.3.1"; await b.check(); assert.deepStrictEqual(told, ["7.3.0", "7.3.1"]);
  up = false; i = await b.check(); assert.strictEqual(i.latest, "7.3.1", "npm down: last answer kept");
  fs.rmSync(dir, { recursive: true, force: true }); console.log("baileys update tests passed");
})().catch(e => { console.error(e); process.exit(1); });
