"use strict";
// node test-tidynames.js: the Tidy names list and correction (no network, stand-in link)
const assert = require("assert"), makeTidy = require("./tidynames"), tidy = require("./tidyname");
const people = [{ key: "v1", from: "DS Viewer", first: "JOHN", last: "SMITH" }, { key: "dA", from: "DICOM", first: "Anna-Marie", last: "O'BRIEN" }, { key: "v2", from: "DS Viewer", first: "Sam", last: "Patel" }], renamed = [];
const link = { people: async () => ({ people }), rename: async o => { if (o.key === "dA") throw new Error("engine busy"); renamed.push(o); return { ok: true }; } };
(async () => {
  const t = makeTidy({ link }), items = await t.list(); assert.deepStrictEqual(items.map(i => i.key).sort(), ["dA", "v1"]);
  assert.deepStrictEqual(items.find(i => i.key === "dA").to, { first: "Anna-Marie", last: "O'Brien" });
  assert.strictEqual((await t.apply(["v1", "dA", "v2"])).total, 2);   // v2 is already tidy, so it is never touched
  await new Promise(r => setTimeout(r, 50)); const s = t.state(); assert.ok(!s.running && s.done === 2 && s.fixed === 1 && s.failed.length === 1);
  assert.deepStrictEqual(renamed, [{ key: "v1", old: { first: "JOHN", last: "SMITH" }, first: "John", last: "Smith" }]);
  assert.strictEqual(tidy("MARY-ANN o'neil"), "Mary-Ann O'Neil");
  console.log("tidy names tests passed");
})().catch(e => { console.error(e); process.exit(1); });
