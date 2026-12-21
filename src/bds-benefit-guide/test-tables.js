"use strict";
// node test-tables.js: reading files into draft tables (columns and AI), saving, and what BDS is given
const assert = require("assert"), fs = require("fs"), os = require("os"), path = require("path"), parse = require("./parse"), makeTables = require("./tables");
(async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "bgt-")), calls = [];
  const aiAnswer = { scheme: "Polmed", option: "Aquarium", year: 2026, notes: "", rows: [
    { code: "8101", desc: "Consultation", status: "covered", amount: 310, rule: "2 a year" }, { code: "8101", desc: "dup", status: "covered", amount: 1 }, { code: "81", status: "covered" },
    { code: "8937", desc: "Surgical removal", status: "custom", amount: null, rule: "Pre-authorisation" }, { code: "8201", status: "not", amount: 55, rule: "" }] };
  const fetchImpl = async (url, o) => { const b = JSON.parse(o.body); calls.push({ url, key: o.headers["x-api-key"], content: b.messages[0].content, model: b.model }); return { ok: true, json: async () => ({ stop_reason: "tool_use", content: [{ type: "tool_use", name: "record_tariffs", input: aiAnswer }] }) }; };
  const t = makeTables({ dataDir: d, fetchImpl });
  const b64 = s => Buffer.from(s).toString("base64");
  // a file with recognisable columns needs no AI, and only dentists (054) are kept
  const csv = "Discovery KeyCare 2026 tariffs\nCode;Description;Discipline;Amount;Cover;Rule\n8101;Consultation;054;R 250,50;Covered;2 per year\n8101;Consultation;056;R 100;Covered;\n8201;Extraction;054;;Not covered;\n8937;Surgical removal;054;quote;Pre-auth;motivation\n8159;Scale and polish;054;R 412.5;;Twice a year\n8999;Maxillo thing;Maxillo-facial;R 9;Covered;\n";
  let dr = await t.importFile({ name: "kc.csv", type: "text/csv", data: b64(csv) });
  assert.strictEqual(dr.via, "columns"); assert.strictEqual(dr.year, 2026); assert.deepStrictEqual(dr.rows.map(r => r.code), ["8101", "8159", "8201", "8937"]); assert.strictEqual(calls.length, 0, "no AI used");
  const by = c => dr.rows.find(r => r.code === c); assert.strictEqual(by("8101").amount, 250.5); assert.strictEqual(by("8201").status, "not"); assert.strictEqual(by("8937").status, "custom"); assert.strictEqual(by("8159").status, "covered"); assert.strictEqual(dr.skipped, 2);
  // heading rows switch sections: dental therapists are dropped
  const sec = parse.tableFromRows(parse.csvRows("Code,Description,Amount\nDentists\n8101,Consult,100\n8102,Other,50\n8103,More,60\nDental Therapists\n8104,Therapist item,40\n"), "x.csv"); assert.deepStrictEqual(sec.rows.map(r => r.code), ["8101", "8102", "8103"]);
  // save with the details the file did not give
  assert.throws(() => t.put({ ...dr, scheme: "", year: 2026 }), /which medical aid/); assert.throws(() => t.put({ ...dr, scheme: "Discovery", year: 1999 }), /which year/);
  assert.throws(() => t.put({ scheme: "A", year: 2026, rows: [{ code: "12" }] }), /four-digit/); assert.throws(() => t.put({ scheme: "A", year: 2026, rows: [{ code: "8101" }, { code: "8101" }] }), /twice/);
  const saved = t.put({ scheme: "Discovery Health", option: "KeyCare", year: 2026, rows: dr.rows, draftId: dr.draftId }); assert.strictEqual(saved.file.name, "kc.csv"); assert.ok(fs.existsSync(path.join(d, "files", saved.file.stored)), "the original is kept");
  assert.strictEqual(t.list().length, 1); assert.strictEqual(t.get(saved.id).rows.length, 4);
  const again = t.put({ id: saved.id, scheme: "Discovery Health", option: "KeyCare", year: 2026, rows: [...saved.rows, { code: "8102", desc: "New", status: "covered", amount: "R 99,90", rule: "" }] }); assert.strictEqual(again.id, saved.id); assert.strictEqual(again.rows.find(r => r.code === "8102").amount, 99.9); assert.strictEqual(again.file.name, "kc.csv");
  assert.strictEqual(t.put({ id: saved.id, scheme: "Discovery Health", option: "KeyCare", year: 2026, rows: [{ code: "8201", status: "not", amount: 55 }] }).rows[0].amount, null, "not covered pays nothing");
  // PDFs and unrecognised layouts go to the AI, which needs the owner's key
  await assert.rejects(() => t.importFile({ name: "p.pdf", data: b64("%PDF-1.4 x") }), /Add your Anthropic key/);
  t.setSettings({ apiKey: "sk-ant-api03-" + "x".repeat(40), model: "claude-sonnet-5-5" }); const sv = t.settings(); assert.deepStrictEqual(Object.keys(sv).sort(), ["hasKey", "last4", "model"], "the key is never sent back"); assert.strictEqual(sv.last4, "xxxx");
  dr = await t.importFile({ name: "polmed.pdf", type: "application/pdf", data: b64("%PDF-1.4 fake") });
  assert.strictEqual(dr.via, "ai"); assert.strictEqual(calls.length, 1); assert.strictEqual(calls[0].content[0].type, "document"); assert.ok(/054/.test(calls[0].content[1].text)); assert.ok(calls[0].key.startsWith("sk-ant-"));
  assert.deepStrictEqual(dr.rows.map(r => r.code), ["8101", "8201", "8937"], "bad and repeated codes are dropped"); assert.strictEqual(dr.rows.find(r => r.code === "8201").amount, null); assert.strictEqual(dr.scheme, "Polmed"); assert.strictEqual(dr.year, 2026);
  dr = await t.importFile({ name: "odd.csv", data: b64("what,is,this\nfoo,bar,baz\n") }); assert.strictEqual(dr.via, "ai"); assert.strictEqual(typeof calls[1].content[0].text, "string");
  await assert.rejects(() => t.importFile({ name: "a.exe", data: b64("x") }), /PDF, Excel/); await assert.rejects(() => t.importFile({ name: "a.csv", data: "" }), /No file/);
  // what BDS is given
  assert.ok(t.forGuide().every(x => x.scheme && x.year && Array.isArray(x.rows) && !x.file));
  t.setSettings({ clearKey: true }); assert.strictEqual(t.settings().hasKey, false);
  t.remove(saved.id); assert.ok(!fs.existsSync(path.join(d, "files", saved.file.stored)), "the original goes with the table"); assert.throws(() => t.get(saved.id), /No such/);
  // an Excel file
  const xl = require("child_process").spawnSync("python3", ["-c", "import openpyxl;wb=openpyxl.Workbook();ws=wb.active;ws.append(['Item code','Description','Practice','Rate','Benefit','Limitations']);ws.append(['8101','Consult','054',300,'Covered','1 a year']);ws.append(['8102','Other','054',150,'Covered','']);ws.append(['8103','X','054','','Excluded','']);wb.save('" + path.join(d, "t.xlsx") + "')"]);
  if (xl.status === 0) { const x = await t.importFile({ name: "t.xlsx", data: fs.readFileSync(path.join(d, "t.xlsx")).toString("base64") }); assert.strictEqual(x.via, "columns"); assert.strictEqual(x.rows.length, 3); assert.strictEqual(x.rows[0].amount, 300); assert.strictEqual(x.rows[2].status, "not"); } else console.log("(no openpyxl here: Excel check skipped)");
  console.log("tables tests passed"); fs.rmSync(d, { recursive: true, force: true });
})().catch(e => { console.error(e); process.exit(1); });
