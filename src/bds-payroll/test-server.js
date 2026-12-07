// BDS Payroll tests: SARS figures, BCEA leave, the dentist's leave carrying his staff with him, payroll runs and who may see what. Run: node test-server.js
"use strict";
const assert = require("assert"), fs = require("fs"), os = require("os"), path = require("path");
const T = require("./tax"), L = require("./leave");
let groups = 0;
const group = (name, fn) => { fn(); groups++; };

group("SARS 2027 tables", () => {
  const t = T.YEARS[2027];
  assert.strictEqual(T.annualTax(t, 250000), 45392);                              // Momentum's worked example, 2026/27
  assert.strictEqual(T.annualTax(t, 383100), 79998);                              // each bracket's base follows from the one before
  assert.strictEqual(T.r2(T.annualTax(t, 530200)), 125599);
  assert.strictEqual(T.r2(T.annualTax(t, 695800)), 185215);
  assert.strictEqual(T.r2(T.annualTax(t, 887000)), 259783);
  assert.strictEqual(T.r2(T.annualTax(t, 1878600)), 666339);
  assert.strictEqual(T.annualTax(t, 99000) - t.rebates.primary, 0);               // the R99 000 threshold: no tax below it
  assert.strictEqual(T.r2(T.annualTax(T.YEARS[2026], 95750) - T.YEARS[2026].rebates.primary), 0);
  assert.strictEqual(T.taxYearOf("2026-02"), 2026); assert.strictEqual(T.taxYearOf("2026-03"), 2027);
});
group("PAYE, UIF and medical credits", () => {
  // R20 000 a month, under 65, no medical aid: (tax on 240 000 - 17 820) / 12
  assert.strictEqual(T.monthlyPaye({ period: "2026-12", regularTaxable: 20000, dob: "1990-05-01" }), T.r2((240000 * 0.18 - 17820) / 12));
  // same with medical aid for her and one dependant: R752 less
  assert.strictEqual(T.monthlyPaye({ period: "2026-12", regularTaxable: 20000, dob: "1990-05-01", members: 2 }), T.r2((240000 * 0.18 - 17820) / 12 - 752));
  assert.strictEqual(T.monthlyPaye({ period: "2026-12", regularTaxable: 7000, dob: "1990-05-01" }), 0);
  // a bonus is taxed at the margin it reaches
  const bonus = T.monthlyPaye({ period: "2026-12", regularTaxable: 20000, onceOffTaxable: 20000, dob: "1990-05-01" }) - T.monthlyPaye({ period: "2026-12", regularTaxable: 20000, dob: "1990-05-01" });
  assert.strictEqual(T.r2(bonus), T.r2(5100 * 0.18 + 14900 * 0.26));
  assert.strictEqual(T.ageAtYearEnd("1961-03-01", 2027), 65); assert.strictEqual(T.ageAtYearEnd("1962-03-01", 2027), 64);
  assert.strictEqual(T.uif(10000), 100); assert.strictEqual(T.uif(40000), 177.12);
  assert.strictEqual(T.medicalCredit(T.YEARS[2027], 4), 376 + 376 + 254 * 2);
});
group("public holidays and working days", () => {
  const h = L.holidays(2026);
  assert.ok(h.get("2026-04-03") === "Good Friday" && h.get("2026-04-06") === "Family Day");
  assert.ok(L.holidays(2027).get("2027-03-22"));                                  // Human Rights Day on a Sunday moves to Monday
  assert.strictEqual(L.workDaysBetween("2026-12-14", "2026-12-18", [1, 2, 3, 4, 5]), 4);   // 16 December is a holiday
  assert.strictEqual(L.workDaysBetween("2026-12-21", "2027-01-01", [1, 2, 3, 4, 5]), 8);   // 25 (Fri), 26 (Sat), 1 Jan are holidays
  assert.strictEqual(L.workDaysBetween("2026-12-19", "2026-12-20", [1, 2, 3, 4, 5]), 0);
});
group("unused annual leave lapsing (optional)", () => {
  const pol = { ...L.defaultPolicy(), lapse: true, lapseMonths: 6, lapseSince: "2024-01-01" }, st = { start: "2024-03-01", workDays: [1, 2, 3, 4, 5] };
  let a = L.balances(st, [], pol, "2026-12-07").annual;
  assert.strictEqual(a.lapsed, 30); assert.strictEqual(a.left, 11.25); assert.strictEqual(a.lapsing.on, "2027-08-31");   // two full years lapsed, this year's 11.25 left
  a = L.balances(st, [{ type: "annual", status: "approved", from: "2025-06-02", to: "2025-06-13", days: 10 }], pol, "2026-12-07").annual;
  assert.strictEqual(a.lapsed, 20);   // leave taken in time comes off the oldest year first
  a = L.balances(st, [], { ...pol, lapseSince: "2026-12-01" }, "2026-12-07").annual;
  assert.strictEqual(a.lapsed, 0); assert.strictEqual(a.left, 41.25);   // switched on today: older years never lapse
  a = L.balances(st, [], { ...pol, lapse: false }, "2026-12-07").annual;
  assert.strictEqual(a.left, 41.25); assert.strictEqual(a.lapsed, undefined);   // off by default: everything carries over
  assert.ok(L.policyWarnings(L.cleanPolicy({ ...pol, lapseMonths: 3 })).some(w => /6 months/.test(w)));
});
group("BCEA policy warnings", () => {
  assert.deepStrictEqual(L.policyWarnings(L.defaultPolicy()), []);
  const w = L.policyWarnings(L.cleanPolicy({ annual: 10, sick: 30, family: 2, maternityMonths: 4, parental: 10 }));
  assert.strictEqual(w.length, 2); assert.ok(/below the BCEA minimum of 15/.test(w[0]));
});
group("leave balances", () => {
  const st = { start: "2025-01-01", workDays: [1, 2, 3, 4, 5] }, pol = L.defaultPolicy();
  let b = L.balances(st, [], pol, "2026-12-07");
  assert.strictEqual(b.annual.earned, 1.25 * 23); assert.strictEqual(b.sick.allowed, 30); assert.strictEqual(b.family.left, 3);
  b = L.balances(st, [{ type: "annual", status: "approved", from: "2026-06-01", to: "2026-06-05", days: 5 }, { type: "annual", status: "pending", from: "2026-07-01", to: "2026-07-01", days: 1 }], pol, "2026-12-07");
  assert.strictEqual(b.annual.left, 1.25 * 23 - 5);
  b = L.balances({ start: "2026-10-01", workDays: [1, 2, 3, 4, 5] }, [], pol, "2026-12-07");   // first six months: a day per 26 worked, no family leave yet
  assert.strictEqual(b.sick.allowed, Math.floor(L.workDaysBetween("2026-10-01", "2026-12-07", [1, 2, 3, 4, 5]) / 26)); assert.strictEqual(b.family.eligible, false);
  b = L.balances({ start: "2025-01-01", workDays: [1, 2, 3, 4, 5, 6] }, [], pol, "2026-12-07");   // a six-day week scales the minimums
  assert.strictEqual(b.annual.perYear, 18); assert.strictEqual(b.sick.allowed, 36);
});

/* ---------- the store, with fake JoolzApp Biz people ---------- */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pay-"));
const people = [{ id: "doc", name: "Dr Joolay", role: "admin", email: "d@x.co" }, { id: "asst", name: "Ayesha", role: "assistant", email: "a@x.co" }, { id: "rec", name: "Rene", role: "receptionist", email: "r@x.co" }];
const store = require("./store")({ dataDir: dir, people: () => people });
const doc = people[0], asst = people[1], rec = people[2];
store.setStaff("asst", { include: true, start: "2024-03-01", dob: "1995-04-10", salary: 15000, taxNumber: "0123456789", opening: { asOf: "2026-11-01", annual: 3 } });
store.setStaff("rec", { include: true, start: "2025-06-01", dob: "1999-01-01", salary: 9000 });
store.setSettings({ follow: { leader: "doc", staff: ["asst"], shortfall: "unpaid" } });

group("staff ask, admin approves", () => {
  const r = store.addLeave(rec, { type: "annual", from: "2027-01-11", to: "2027-01-12" });
  assert.strictEqual(r.leave.status, "pending"); assert.strictEqual(r.leave.days, 2);
  assert.throws(() => store.addLeave(rec, { type: "annual", from: "2026-12-19", to: "2026-12-20" }), /weekends or public holidays/);
  const other = store.addLeave(rec, { userId: "asst", type: "sick", from: "2026-12-09" }).leave;   // staff cannot book for others: it is booked for themselves
  assert.strictEqual(other.userId, "rec"); store.cancel(rec, other.id);
  store.decide(doc, r.leave.id, true);
  assert.strictEqual(store.leavesOf("rec")[0].status, "approved");
  assert.throws(() => store.decide(doc, r.leave.id, true), /already approved/);
});
group("the dentist's leave closes the practice: his assistant goes too, from her annual leave", () => {
  const before = store.balancesOf("asst").annual.left;
  const r = store.addLeave(doc, { type: "annual", from: "2026-12-21", to: "2026-12-31" });
  const days = L.workDaysBetween("2026-12-21", "2026-12-31", [1, 2, 3, 4, 5]);
  const linked = store.leavesOf("asst").filter(l => l.linkedTo === r.leave.id);
  const annual = linked.filter(l => l.type === "annual").reduce((a, l) => a + l.days, 0), unpaid = linked.filter(l => l.type === "unpaid").reduce((a, l) => a + l.days, 0);
  assert.strictEqual(annual + unpaid, days);
  assert.strictEqual(annual, Math.floor(before * 2) / 2);   // only what she has; the rest unpaid (shortfall = unpaid)
  assert.ok(r.warnings.some(w => /unpaid/.test(w)));
  assert.strictEqual(store.leavesOf("rec").filter(l => l.linkedTo).length, 0);   // only the people chosen follow him
  store.cancel(doc, r.leave.id);
  assert.ok(store.leavesOf("asst").filter(l => l.linkedTo === r.leave.id).every(l => l.status === "cancelled"));
  assert.throws(() => store.cancel(asst, store.addLeave(doc, { type: "annual", from: "2027-02-01" }).leave.id), /only cancel your own/);
});
group("payroll run, finalise, payslips", () => {
  const run = store.run("2026-12");
  assert.strictEqual(run.slips.length, 2);   // the dentist is not on the payroll (admins are left out by default)
  const a = run.slips.find(s => s.userId === "asst");
  assert.strictEqual(a.uif, 150); assert.strictEqual(a.gross, 15000);
  assert.strictEqual(a.paye, T.monthlyPaye({ period: "2026-12", regularTaxable: 15000, dob: "1995-04-10" }));
  assert.strictEqual(a.net, T.r2(15000 - a.paye - 150));
  const r2 = store.setInputs("2026-12", "asst", { ot15: 4, bonus: 2000 });
  const a2 = r2.slips.find(s => s.userId === "asst"), hourly = 15000 * 12 / (52 * 45);
  assert.strictEqual(a2.gross, T.r2(15000 + T.r2(4 * hourly * 1.5) + 2000));
  assert.ok(a2.paye > a.paye);
  assert.strictEqual(run.totals.emp201, T.r2(run.totals.paye + run.totals.uif + run.totals.sdl));
  assert.deepStrictEqual(store.payslips("asst"), []);   // not visible until finalised
  store.finalise(doc, "2026-12");
  assert.strictEqual(store.payslips("asst").length, 1); assert.strictEqual(store.payslip("2026-12", "asst").gross, a2.gross);
  assert.throws(() => store.setInputs("2026-12", "asst", {}), /finalised/);
  store.setStaff("asst", { salary: 99999 });   // a finalised payslip never changes afterwards
  assert.strictEqual(store.payslip("2026-12", "asst").gross, a2.gross);
  store.reopen("2026-12"); assert.strictEqual(store.payslips("asst").length, 0);
});
group("unpaid leave comes off pay", () => {
  store.setStaff("rec", { salary: 9000 });
  store.addLeave(doc, { userId: "rec", type: "unpaid", from: "2027-01-04", to: "2027-01-05" });
  const s = store.run("2027-01").slips.find(x => x.userId === "rec");
  assert.ok(s.earnings.some(e => e.name === "Unpaid leave" && e.amount === -T.r2(9000 * 12 / 260 * 2)));
});
group("staff loan: repaid from pay, balance carried, reopened months undo, cheap-loan benefit", () => {
  const l = store.addLoan(doc, { userId: "asst", amount: 6000, instalment: 1000, date: "2027-02-10", startPeriod: "2027-02" });
  let s = store.run("2027-02").slips.find(x => x.userId === "asst");
  const d = s.deductions.find(x => x.name === "Loan repayment");
  assert.strictEqual(d.amount, 1000); assert.strictEqual(s.loans[0].after, 5000);
  const benefit = T.r2(6000 * T.officialRate("2027-02") / 1200);   // interest-free and over R3 000: taxable benefit at the official rate
  assert.strictEqual(s.loanBenefit, benefit); assert.ok(s.fringe >= benefit);
  store.finalise(doc, "2027-02");
  assert.strictEqual(store.loansOf("asst")[0].balance, 5000);
  s = store.setInputs("2027-03", "asst", { loans: { [l.id]: 0 } }).slips.find(x => x.userId === "asst");   // skip a month
  assert.ok(!s.deductions.some(x => x.name === "Loan repayment"));
  store.loanAction(doc, l.id, { action: "payment", amount: 500, method: "cash", date: "2027-02-20" });
  assert.strictEqual(store.loansOf("asst")[0].balance, 4500);
  store.reopen("2027-02");
  assert.strictEqual(store.loansOf("asst")[0].balance, 5500);   // the payroll repayment is undone, the cash payment stays
  store.finalise(doc, "2027-02");
  assert.throws(() => store.loanAction(doc, l.id, { action: "delete" }), /Write the rest off/);
  store.reopen("2027-02");
  const small = store.addLoan(doc, { userId: "rec", amount: 2000, instalment: 500, startPeriod: "2027-02" });
  assert.strictEqual(store.run("2027-02").slips.find(x => x.userId === "rec").loanBenefit, 0);   // R3 000 or less: no benefit
  store.loanAction(doc, small.id, { action: "delete" });
  assert.throws(() => store.addLoan(doc, { userId: "asst", amount: 100 }), /each month/);
});
group("13th cheque calculator", () => {
  store.setStaff("rec", { start: "2027-07-01" });   // started in July: pro rata half a year by December
  const c = store.thirteenth("2027-12", { pct: 100, prorata: true });
  const a = c.rows.find(x => x.userId === "asst"), r = c.rows.find(x => x.userId === "rec");
  assert.strictEqual(a.amount, 99999); assert.strictEqual(r.months, 6); assert.strictEqual(r.amount, 4500);
  assert.ok(a.paye > 0 && a.net < a.amount);
  const run = store.setThirteenth("2027-12", [{ userId: "rec", amount: r.amount }]);
  assert.ok(run.slips.find(x => x.userId === "rec").earnings.some(e => e.name === "13th cheque" && e.amount === 4500));
  assert.strictEqual(store.thirteenth("2027-12", { pct: 50, prorata: false }).rows.find(x => x.userId === "rec").amount, 4500);
});
group("paid by EFT, cash or both", () => {
  store.setStaff("rec", { payMethod: "both", cashPart: 1000 });
  let s = store.run("2027-11").slips.find(x => x.userId === "rec");
  assert.strictEqual(s.payment.cash, 1000); assert.strictEqual(s.payment.eft, T.r2(s.net - 1000));
  s = store.setInputs("2027-11", "rec", { pay: { method: "cash" } }).slips.find(x => x.userId === "rec");
  assert.strictEqual(s.payment.cash, s.net); assert.strictEqual(s.payment.eft, 0);
  const t = store.run("2027-11").totals; assert.strictEqual(T.r2(t.eft + t.cash), t.net);
});
group("SARS: due dates, paid records, reminders", () => {
  assert.strictEqual(store.dueDate("2026-12"), "2027-01-07");
  assert.strictEqual(store.dueDate("2027-02"), "2027-03-05");   // 7 March 2027 is a Sunday: the Friday before
  assert.throws(() => store.setSarsPaid(doc, "2026-11", { prn: "123" }), /Finalise/);
  store.finalise(doc, "2026-11");
  const r = store.run("2026-11");
  assert.strictEqual(r.sars.uif, T.r2(r.sars.uifEmployee + r.sars.uifEmployer)); assert.strictEqual(r.sars.total, r.totals.emp201);
  assert.ok(store.reminders().some(x => x.period === "2026-11"));
  assert.throws(() => store.setSarsPaid(doc, "2026-11", { prn: "12345" }), /19 characters/);
  store.setSarsPaid(doc, "2026-11", { prn: "7123456789LC1234567", amount: r.sars.total, paidOn: "2026-12-05" });
  assert.ok(!store.reminders().some(x => x.period === "2026-11"));
});
group("casual workers: paid for hours or days, no UIF under 24 hours, leave from days worked", () => {
  const c = store.addCasual({ name: "Thandi (casual)", rate: 250, rateUnit: "day", hoursPerDay: 8 });
  assert.ok(c.noLogin && c.kind === "casual" && c.payMethod === "cash");
  let s = store.setInputs("2026-10", c.id, { days: 2 }).slips.find(x => x.userId === c.id);
  assert.strictEqual(s.gross, 500); assert.strictEqual(s.uif, 0); assert.ok(s.notes.some(n => /24 hours/.test(n)));   // 16 hours
  s = store.setInputs("2026-10", c.id, { days: 17 }).slips.find(x => x.userId === c.id);
  assert.strictEqual(s.gross, 4250); assert.strictEqual(s.uif, 42.5); assert.strictEqual(s.payment.cash, s.net);
  store.finalise(doc, "2026-10");
  const b = store.balancesOf(c.id); assert.strictEqual(b.annual.earned, 1); assert.strictEqual(b.casual.daysWorked, 17);
  assert.ok(!store.run("2026-09").slips.find(x => x.userId === c.id).gross);   // no days entered: nothing, and no payslip on finalising
  store.renameOrRemoveCasual(c.id, { remove: true });
  assert.ok(!store.allStaff().some(x => x.id === c.id)); assert.ok(store.payslip("2026-10", c.id));   // gone from the list, payslips kept
});
group("shared staff: a monthly contribution to the other practice, cash with proof, never on payroll", () => {
  const sh = require("./shared")({ dataDir: dir, db: store.load, save: store.persist, today: () => "2026-12-07" });
  sh.setPractice({ name: "Dr Patel's practice", staffName: "Nomsa", monthly: 1500, from: "2026-10" });
  const pr = sh.summary().practices[0];
  assert.strictEqual(pr.due, 4500); assert.strictEqual(pr.owed, 4500); assert.strictEqual(pr.months.length, 3);   // October, November, December
  sh.addPayment({ practiceId: pr.id, month: "2026-10", amount: 1500, method: "cash", receiptNo: "R-101", date: "2026-10-31" }, doc);
  sh.addPayment({ practiceId: pr.id, month: "2026-11", amount: 1500, method: "cash", date: "2026-11-30" }, doc);
  let x = sh.summary().practices[0];
  assert.strictEqual(x.owed, 1500); assert.strictEqual(x.unpaidMonths, 1); assert.strictEqual(x.cashNoProof, 1);
  assert.strictEqual(x.months[0].month, "2026-12"); assert.strictEqual(x.months[0].left, 1500);
  const pay = sh.summary().payments.find(p => !p.receiptNo);
  sh.addReceipt(pay.id, { receiptNo: "R-118", receivedBy: "Reception" });
  assert.strictEqual(sh.summary().practices[0].cashNoProof, 0); assert.strictEqual(sh.summary().totals["2026-11"].cash, 1500);
  sh.setPractice({ id: pr.id, name: "Dr Patel's practice", monthly: 1500, from: "2026-10", until: "2026-11" });   // arrangement ended in November
  assert.strictEqual(sh.summary().practices[0].owed, 0);
  assert.ok(!store.allStaff().some(s => s.name.startsWith("Nomsa")));   // not staff, not on payroll
  assert.throws(() => sh.saveFile("data:image/png;base64,AAAA"), /JPEG/);
});
fs.rmSync(dir, { recursive: true, force: true });
console.log(`bds-payroll tests passed (${groups} groups)`);
