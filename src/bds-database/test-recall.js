"use strict";
// node test-recall.js: the recall list (who is due for a cleaning), with a stand-in calendar and visit history
const assert = require("assert"), fs = require("fs"), os = require("os"), path = require("path"), makeRecall = require("./recall");
const A = "A".repeat(32), B = "B".repeat(32), C = "C".repeat(32), D = "D".repeat(32), E = "E".repeat(32);
assert.strictEqual(makeRecall.addMonths("2026-08-31", 6), "2027-02-28", "month ends are kept inside the month");
assert.strictEqual(makeRecall.addMonths("2026-12-18", 12), "2027-12-18");
(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "recall-")), asked = [];
  const ev = (unid, date, plan, status) => ({ unid, title: unid === A ? "Ann Aid" : unid === B ? "Pat Private" : unid === C ? "Kay Keycare" : unid === D ? "Sam Savings" : "Una Unlisted", start: date + "T09:00", plan, status: status || "Present", phone: "0821110000" });
  const cal = { wallOf: iso => iso, events: async (from, to) => { asked.push([from, to]); return { events: from <= "2026-11-30" && to >= "2026-11-30" ? [ev(A, "2026-11-30", "Bestmed · Beat 3"), ev(B, "2026-11-30", ""), ev(C, "2026-11-30", "Discovery Health · KeyCare Smart"), ev(D, "2026-11-30", "Discovery Health · Classic Comprehensive"), ev(E, "2026-11-30", "Zorro Medical · Gold", "Cancelled"), ev("", "2026-11-30", "")] : [] }; } };
  const visitsOf = { [A]: ["2026-04-10", "8159"], [B]: ["2025-01-05", "8155"], [C]: ["2026-06-20", "8159"], [D]: [null, null] };
  const visits = { visits: async u => ({ visits: [{ date: "2026-11-30", entries: [{ kind: "treatment", code: "8101" }] }].concat(visitsOf[u][0] ? [{ date: visitsOf[u][0], entries: [{ kind: "treatment", code: visitsOf[u][1] }, { kind: "treatment", code: "8201" }] }] : []) }) };
  const r = makeRecall({ dataDir: dir, cal, visits, today: () => "2026-12-18", gap: 1 });
  // the rules
  assert.strictEqual(r.ruleFor("").kind, "private"); assert.strictEqual(r.ruleFor("").months, 6);
  assert.strictEqual(r.ruleFor("Discovery Health · KeyCare Smart").rule, "discovery-keycare"); assert.strictEqual(r.ruleFor("Discovery Health · Classic Comprehensive").basis, "savings");
  assert.strictEqual(r.ruleFor("Zorro Medical").kind, "unlisted"); assert.strictEqual(r.ruleFor("Bonitas · BonClassic").basis, "unknown", "listed but not checked yet");
  assert.ok(r.rules().rules.length >= 30, "every scheme shows in the table so it can be edited");
  // the people (cancelled and unknown ones are left out) and their last cleaning
  assert.strictEqual(await r.refreshPool(), 4); assert.ok(asked.length >= 12 && asked.every(([f, t]) => (Date.parse(t) - Date.parse(f)) / 86400e3 <= 62), "asked the calendar in ranges of up to two months");
  let l = r.list(); assert.strictEqual(l.total, 4); assert.strictEqual(l.pending, 4);
  for (let i = 0; i < 4; i++) assert.ok(await r.scanOnce()); assert.strictEqual(await r.scanOnce(), false, "nobody left to check");
  l = r.list(); const by = u => l.rows.find(x => x.unid === u);
  assert.strictEqual(by(A).lastClean, "2026-04-10"); assert.strictEqual(by(A).due, "2026-10-10"); assert.strictEqual(by(A).state, "overdue");
  assert.strictEqual(by(B).state, "overdue"); assert.strictEqual(by(B).months, 6, "private: every 6 months");
  assert.strictEqual(by(C).due, "2026-12-20"); assert.strictEqual(by(C).state, "soon");
  assert.strictEqual(by(D).state, "never", "visits but no cleaning on record"); assert.strictEqual(by(D).basis, "savings");
  assert.deepStrictEqual(l.rows.map(x => x.state), ["overdue", "overdue", "never", "soon"], "worst first");
  // edits
  assert.strictEqual(r.setPatient(A, { months: 12 }).due, "2027-04-10"); assert.strictEqual(r.setPatient(A, { months: "" }).due, "2026-10-10");
  assert.strictEqual(r.setPatient(C, { snoozeUntil: "2027-01-31" }).state, "snoozed"); assert.strictEqual(r.setPatient(C, { contacted: "2026-12-18", note: "Phoned, will call back" }).note, "Phoned, will call back");
  assert.throws(() => r.setPatient(A, { months: 9 }), /6 or 12/); assert.throws(() => r.setPatient("nope", {}), /valid/); assert.throws(() => r.setPatient(E, {}), /not on the recall list/);
  r.setPatient(B, { removed: true }); assert.ok(!r.list().rows.some(x => x.unid === B)); assert.strictEqual(r.add({ unid: B, name: "Pat Private" }).unid, B); assert.ok(r.list().rows.some(x => x.unid === B), "added back by hand");
  // the table is editable and the edit is kept
  const t = r.rules(); const k = t.rules.find(x => x.id === "bestmed"); k.months = 12; k.basis = "fixed"; t.rules.push({ id: "", scheme: "Zorro Medical", option: "Gold", months: 12, basis: "benefit", note: "once a year", source: "" });
  r.setRules({ rules: t.rules, codes: ["8159", "8155", "8156"], defaultMonths: 12, soonDays: 10 });
  assert.strictEqual(r.ruleFor("Zorro Medical · Gold").months, 12); assert.strictEqual(r.ruleFor("Bestmed · Beat 3").months, 12); assert.strictEqual(r.ruleFor("").months, 12);
  assert.throws(() => r.setRules({ codes: ["abc"] }), /four-digit/); assert.throws(() => r.setRules({ months: 7 }), /12, 18/);
  const again = makeRecall({ dataDir: dir, cal, visits, today: () => "2026-12-18" }); assert.strictEqual(again.ruleFor("Zorro Medical · Gold").months, 12, "kept after a restart"); assert.deepStrictEqual(again.rules().codes, ["8159", "8155", "8156"]);
  assert.ok(again.rules().rules.filter(x => x.scheme === "Bestmed").length === 1, "seed rules are not added twice");
  // a failing eMD is retried later and never loses the list
  const flaky = makeRecall({ dataDir: dir, cal, visits: { visits: async () => { throw new Error("eMD down"); } }, today: () => "2026-12-18", log() {} }); await flaky.refreshPool(); assert.ok(flaky.list().total >= 4); assert.ok(await flaky.scanOnce()); assert.strictEqual(await flaky.scanOnce(), true, "next patient, not the same one again");
  console.log("recall tests passed"); fs.rmSync(dir, { recursive: true, force: true });
})().catch(e => { console.error(e); process.exit(1); });
