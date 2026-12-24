"use strict";
const assert = require("assert"), fs = require("fs"), os = require("os"), path = require("path");
(async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "inbox-")), tables = require("./tables")({ dataDir: d });
  let files = { "polmed-aquarium-2026.json": { scheme: "Polmed", option: "Aquarium", year: 2026, rows: [{ code: "8101", desc: "Consult", status: "covered", amount: "R 312,50", rule: "2 a year" }, { code: "8937", status: "custom" }] }, "bad.json": { scheme: "", year: 2026, rows: [] }, "notes.txt": "x" };
  const fake = async url => {
    if (/contents\/benefit-guide/.test(url)) return { ok: true, status: 200, text: async () => JSON.stringify(Object.keys(files).map(name => ({ name, type: "file", size: 500 }))) };
    const n = decodeURIComponent(url.split("/").pop()); return files[n] ? { ok: true, status: 200, text: async () => JSON.stringify(files[n]) } : { ok: false, status: 404, text: async () => "" };
  };
  const inbox = require("./inbox")({ dataDir: d, tables, fetchImpl: fake });
  let r = await inbox.check();
  assert.strictEqual(r.imported.length, 1); assert.strictEqual(r.problems.length, 1); assert.match(r.problems[0].error, /medical aid/);
  assert.strictEqual(tables.list().length, 1); assert.strictEqual(tables.get(tables.list()[0].id).rows[0].amount, 312.5, "live straight away");
  // an unchanged file is not applied again, so a manual edit in the app survives
  const id = tables.list()[0].id, t0 = tables.get(id); tables.put({ id, scheme: "Polmed", option: "Aquarium", year: 2026, rows: [...t0.rows, { code: "8102", status: "covered", amount: 1 }] });
  r = await inbox.check(); assert.strictEqual(r.imported.length, 0); assert.strictEqual(tables.get(id).rows.length, 3, "manual edit kept");
  // a changed file replaces the same aid / plan / year instead of adding a second table
  files["polmed-aquarium-2026.json"].rows[0].amount = 400; r = await inbox.check();
  assert.strictEqual(r.imported.length, 1); assert.strictEqual(tables.list().length, 1); assert.strictEqual(tables.get(id).rows.length, 2); assert.strictEqual(tables.get(id).rows[0].amount, 400);
  // a feed that cannot be reached or has no folder yet does no harm
  const down = require("./inbox")({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "inbox-")), tables, fetchImpl: async () => { throw new Error("offline"); } });
  r = await down.check(); assert.strictEqual(down.status().ok, false); assert.strictEqual(tables.list().length, 1);
  const none = require("./inbox")({ dataDir: d, tables, fetchImpl: async () => ({ ok: false, status: 404, text: async () => "" }) }); await none.check(); assert.strictEqual(none.status().ok, true);
  console.log("inbox tests passed");
})().catch(e => { console.error(e); process.exit(1); });
