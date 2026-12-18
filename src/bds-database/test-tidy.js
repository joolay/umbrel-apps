"use strict";
// node test-tidy.js: the practice's way of writing names, and that BDS's stored labels are written that way
const assert = require("assert"), fs = require("fs"), os = require("os"), path = require("path"), tidy = require("./tidyname");
for (const [a, b] of [["JOHN SMITH", "John Smith"], ["hanaa joolay", "Hanaa Joolay"], ["smith-JONES", "Smith-Jones"], ["O'BRIEN", "O'Brien"], ["O\u2019BRIEN", "O\u2019Brien"], ["mcdonald", "Mcdonald"], ["j.p. van der merwe", "J.P. Van Der Merwe"], ["SMITH^JOHN^pETER", "Smith^John^Peter"], ["\u00c9LO\u00cfSE \u00d6ZDEM\u0130R", "\u00c9lo\u00efse \u00d6zdemir"], ["Henry III", "Henry III"], ["", ""], [null, ""], ["Naidoo", "Naidoo"]]) assert.strictEqual(tidy(a), b, String(a));
assert.ok(tidy.isTidy("Anna-Marie") && !tidy.isTidy("ANNA-MARIE"));
const same = fs.readFileSync(path.join(__dirname, "tidyname.js"), "utf8"), dicom = path.join(__dirname, "..", "dicom-server", "tidyname.js"); if (fs.existsSync(dicom)) assert.strictEqual(fs.readFileSync(dicom, "utf8"), same, "the two copies are the same file");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tidy-")), unid = "A".repeat(32); fs.mkdirSync(path.join(dir, "patients", unid), { recursive: true });
fs.writeFileSync(path.join(dir, "patients", unid, "patient.json"), JSON.stringify({ unid, label: { name: "HANAA JOOLAY", id: "1", plan: "" } })); fs.writeFileSync(path.join(dir, "recent.json"), JSON.stringify([{ unid, name: "HANAA JOOLAY" }]));
const store = require("./store")(dir); assert.ok(store.tidyLabels() >= 1); assert.strictEqual(store.patient(unid).label.name, "Hanaa Joolay"); assert.strictEqual(store.tidyLabels(), 0, "nothing left to do the second time");
const p = store.upsertPatient({ unid, name: "SAM PATEL", id: "x", plan: "", acc: "", file: "" }); assert.strictEqual(p.label.name, "Sam Patel");
console.log("tidy name tests passed"); fs.rmSync(dir, { recursive: true, force: true });
