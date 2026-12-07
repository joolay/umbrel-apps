// BDS Payroll's data: <data>/payroll.json (staff payroll details, leave, monthly pay runs, settings). People themselves are JoolzApp Biz accounts.
// One process writes it; every save is atomic (temp file + rename) and readable by the owner only.
"use strict";
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const L = require("./leave"), T = require("./tax");

const str = (s, n) => String(s == null ? "" : s).replace(/[\u0000-\u001f<>]/g, " ").trim().slice(0, n);
const money = (v, max = 1e7) => { v = +v; return Number.isFinite(v) ? T.r2(Math.min(max, Math.max(0, v))) : 0; };
const fail = (status, message) => Object.assign(new Error(message), { status });
const PAY = ["eft", "cash", "both"];
const isPeriod = p => typeof p === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(p);
const monthEnd = p => { const [y, m] = p.split("-").map(Number); return L.S(new Date(Date.UTC(y, m, 0))); };
const today = () => { const d = new Date(Date.now() + 2 * 3600e3); return d.toISOString().slice(0, 10); };   // South African date (UTC+2, no daylight saving)

function cleanDays(a) { a = Array.isArray(a) ? [...new Set(a.map(Number).filter(n => Number.isInteger(n) && n >= 0 && n <= 6))].sort() : []; return a.length ? a : [1, 2, 3, 4, 5]; }
function cleanLines(a, kinds) {
  return (Array.isArray(a) ? a : []).slice(0, 20).map(x => x && str(x.name, 40) ? { name: str(x.name, 40), amount: money(x.amount), ...(kinds ? { kind: x.kind === "deduction" ? "deduction" : "earning", taxable: x.taxable !== false, onceOff: !!x.onceOff } : { taxable: x.taxable !== false }) } : null).filter(Boolean);
}
function cleanStaff(o, cur) {
  o = o && typeof o === "object" ? o : {}; cur = cur || {};
  const pick = (k, f) => (k in o ? f(o[k]) : cur[k]);
  const date = v => (L.isDate(v) ? v : "");
  return {
    include: pick("include", v => !!v), employeeNo: pick("employeeNo", v => str(v, 20)), jobTitle: pick("jobTitle", v => str(v, 40)),
    idNumber: pick("idNumber", v => str(v, 20).replace(/\s/g, "")), taxNumber: pick("taxNumber", v => str(v, 12).replace(/\s/g, "")),
    dob: pick("dob", date), start: pick("start", date), end: pick("end", date), workDays: pick("workDays", cleanDays), hoursPerWeek: pick("hoursPerWeek", v => Math.min(60, Math.max(1, +v || 45))),
    salary: pick("salary", v => money(v)), allowances: pick("allowances", v => cleanLines(v)),
    pensionEmployee: pick("pensionEmployee", v => money(v)), pensionEmployer: pick("pensionEmployer", v => money(v)),
    medicalEmployee: pick("medicalEmployee", v => money(v)), medicalEmployer: pick("medicalEmployer", v => money(v)), medicalMembers: pick("medicalMembers", v => Math.min(20, Math.max(0, Math.floor(+v || 0)))),
    kind: pick("kind", v => (v === "casual" ? "casual" : "permanent")), rate: pick("rate", v => money(v, 1e5)), rateUnit: pick("rateUnit", v => (v === "day" ? "day" : "hour")), hoursPerDay: pick("hoursPerDay", v => Math.min(24, Math.max(1, +v || 8))),
    payMethod: pick("payMethod", v => (PAY.includes(v) ? v : "eft")), cashPart: pick("cashPart", v => money(v)),
    deductions: pick("deductions", v => cleanLines(v).map(({ name, amount }) => ({ name, amount }))),
    opening: pick("opening", v => v && typeof v === "object" ? { asOf: date(v.asOf), annual: T.r2(Math.max(-60, Math.min(200, +v.annual || 0))), sickUsed: Math.max(0, +v.sickUsed || 0), familyUsed: Math.max(0, +v.familyUsed || 0) } : { asOf: "", annual: 0, sickUsed: 0, familyUsed: 0 })
  };
}
const blankStaff = role => ({ include: role !== "admin", employeeNo: "", jobTitle: "", idNumber: "", taxNumber: "", dob: "", start: "", end: "", workDays: [1, 2, 3, 4, 5], hoursPerWeek: 45,
  salary: 0, allowances: [], pensionEmployee: 0, pensionEmployer: 0, medicalEmployee: 0, medicalEmployer: 0, medicalMembers: 0, kind: role === "casual" ? "casual" : "permanent", rate: 0, rateUnit: "hour", hoursPerDay: 8, payMethod: role === "casual" ? "cash" : "eft", cashPart: 0, deductions: [], opening: { asOf: "", annual: 0, sickUsed: 0, familyUsed: 0 } });

module.exports = function makeStore({ dataDir, people: jabPeople }) {
  // Everyone the app pays: JoolzApp Biz people, plus casual workers added here who have no login (they never sign in; the admin keeps their record).
  const people = () => [...jabPeople(), ...(load().extra || []).filter(x => !x.removed).map(x => ({ id: x.id, name: x.name, email: "", role: "casual", disabled: false, noLogin: true }))];
  const FILE = path.join(dataDir, "payroll.json");
  fs.mkdirSync(dataDir, { recursive: true });
  let db = null;
  function load() {
    if (db) return db;
    try { db = JSON.parse(fs.readFileSync(FILE, "utf8")); } catch { db = {}; }
    db.settings = db.settings || {}; db.staff = db.staff || {}; db.leave = Array.isArray(db.leave) ? db.leave : []; db.runs = db.runs || {}; db.loans = Array.isArray(db.loans) ? db.loans : []; db.extra = Array.isArray(db.extra) ? db.extra : [];
    db.settings.policy = L.cleanPolicy(db.settings.policy);
    return db;
  }
  function save() { const t = FILE + "." + process.pid + ".tmp"; fs.writeFileSync(t, JSON.stringify(db), { mode: 0o600 }); fs.renameSync(t, FILE); }

  /* ---------- people: JoolzApp Biz accounts, each with this app's payroll details ---------- */
  const person = id => people().find(u => u.id === id && !u.disabled);
  function staffOf(id) { const u = person(id); if (!u) return null; return { ...(load().staff[id] || blankStaff(u.role)), id, noLogin: !!u.noLogin, name: u.name || u.email, email: u.email, role: u.role }; }
  const allStaff = () => people().filter(u => !u.disabled).map(u => staffOf(u.id));
  function setStaff(id, o) { const u = person(id); if (!u) throw fail(404, "That person is not in JoolzApp Biz (or is switched off)."); load().staff[id] = cleanStaff(o, db.staff[id] || blankStaff(u.role)); save(); return staffOf(id); }

  function addCasual(o) {
    const name = str(o && o.name, 60); if (!name) throw fail(400, "Enter the person's name.");
    const id = "x" + crypto.randomBytes(8).toString("hex");
    load().extra.push({ id, name, at: new Date().toISOString() });
    db.staff[id] = cleanStaff({ ...(o || {}), include: true, kind: "casual" }, blankStaff("casual")); save(); return staffOf(id);
  }
  function renameOrRemoveCasual(id, o) {
    const x = load().extra.find(e => e.id === id && !e.removed); if (!x) throw fail(404, "That person is gone.");
    if (o.remove) x.removed = new Date().toISOString(); else if (o.name) x.name = str(o.name, 60);
    save(); return true;   // their finalised payslips stay, as they must
  }

  /* ---------- settings ---------- */
  function settings() {
    const s = load().settings, users = people().filter(u => !u.disabled);
    const leader = s.follow && person(s.follow.leader) ? s.follow.leader : ((users.find(u => u.role === "doctor") || users.find(u => u.role === "admin") || {}).id || "");
    return {
      employer: { name: "", tradingName: "", payeRef: "", uifRef: "", sdlRef: "", address: "", ...(s.employer || {}) },
      policy: s.policy, warnings: L.policyWarnings(s.policy), sdl: s.sdl || "auto", payday: s.payday || 25,
      officialRate: +s.officialRate || 0,
      thirteenth: { enabled: false, pct: 100, prorata: true, month: 12, ...(s.thirteenth || {}) },
      follow: { leader, staff: ((s.follow && s.follow.staff) || []).filter(id => id !== leader && person(id)), shortfall: (s.follow && s.follow.shortfall) === "unpaid" ? "unpaid" : "advance" }
    };
  }
  function setSettings(o) {
    const s = load().settings; o = o || {};
    if (o.employer) { const e = o.employer; s.employer = { name: str(e.name, 80), tradingName: str(e.tradingName, 80), payeRef: str(e.payeRef, 20), uifRef: str(e.uifRef, 20), sdlRef: str(e.sdlRef, 20), address: str(e.address, 200) }; }
    if (o.policy) {
      const was = s.policy || {}, next = L.cleanPolicy({ ...o.policy, lapseSince: was.lapse ? was.lapseSince : "" });
      if (next.lapse && !next.lapseSince) next.lapseSince = today();   // the day it is switched on
      s.policy = next;
    }
    if (o.sdl) s.sdl = ["auto", "yes", "no"].includes(o.sdl) ? o.sdl : "auto";
    if (o.thirteenth) { const t = o.thirteenth; s.thirteenth = { enabled: !!t.enabled, pct: Math.min(200, Math.max(1, Math.round(+t.pct) || 100)), prorata: t.prorata !== false, month: Math.min(12, Math.max(1, Math.floor(+t.month) || 12)) }; }
    if ("officialRate" in o) s.officialRate = Math.min(30, Math.max(0, +o.officialRate || 0));   // 0 = use the SARS table in tax.js
    if (o.payday) s.payday = Math.min(31, Math.max(1, Math.floor(+o.payday) || 25));
    if (o.follow) s.follow = { leader: person(o.follow.leader) ? o.follow.leader : "", staff: (Array.isArray(o.follow.staff) ? o.follow.staff : []).filter(id => typeof id === "string" && person(id)).slice(0, 50), shortfall: o.follow.shortfall === "unpaid" ? "unpaid" : "advance" };
    save(); return settings();
  }

  /* ---------- leave ---------- */
  const leavesOf = id => load().leave.filter(l => l.userId === id);
  // Casual workers earn leave from days actually worked (finalised months): BCEA s20(2)(b) one day's annual leave per 17 days worked, s22(3)-style one sick day per 26.
  function daysWorked(id) { let n = 0; for (const r of Object.values(load().runs)) if (r.status === "final" && r.slips && r.slips[id] && r.slips[id].casual) n += r.slips[id].casual.days; return n; }
  function balancesOf(id, at) {
    const st = staffOf(id); if (!st) return null;
    const b = L.balances(st, leavesOf(id), settings().policy, at || today());
    if (st.kind !== "casual") return b;
    const worked = daysWorked(id), r1 = x => Math.round(x * 100) / 100, taken = t => leavesOf(id).filter(l => l.status === "approved" && l.type === t).reduce((a, l) => a + (l.days || 0), 0);
    const earned = worked / 17 + (+((st.opening || {}).annual) || 0), sick = Math.floor(worked / 26);
    return { ...b, casual: { daysWorked: r1(worked) }, annual: { ...b.annual, perYear: 0, earned: r1(earned), left: r1(earned - taken("annual")), booked: 0 },
      sick: { ...b.sick, allowed: sick, left: r1(sick - taken("sick")), firstSixMonths: false }, family: { ...b.family, eligible: false, allowed: 0, left: 0 } };
  }
  // Working days a person is NOT already on approved leave in [from, to].
  function freeDays(st, from, to, skipId) {
    const taken = new Set();
    for (const l of leavesOf(st.id)) if (l.status === "approved" && l.id !== skipId) for (let s = l.from; s <= l.to; s = L.addDays(s, 1)) taken.add(s);
    let n = 0; for (let s = from; s <= to; s = L.addDays(s, 1)) if (!taken.has(s) && L.workDaysBetween(s, s, st.workDays)) n++;
    return n;
  }
  function addLeave(by, o) {
    const isAdmin = by.role === "admin", userId = isAdmin && o.userId ? o.userId : by.id, st = staffOf(userId);
    if (!st) throw fail(404, "That person is not in JoolzApp Biz.");
    const type = L.TYPES[o.type] ? o.type : ""; if (!type) throw fail(400, "Pick a type of leave.");
    const from = o.from, to = o.half ? o.from : o.to || o.from;
    if (!L.isDate(from) || !L.isDate(to) || to < from) throw fail(400, "Pick the first and last day.");
    if (L.monthsBetween(from, to) > 12) throw fail(400, "One request can cover at most a year.");
    const l = { id: crypto.randomBytes(8).toString("hex"), userId, type, from, to, half: !!o.half, note: str(o.note, 200), status: isAdmin ? "approved" : "pending",
      at: new Date().toISOString(), by: by.id, ...(isAdmin ? { decidedBy: by.id, decidedAt: new Date().toISOString() } : {}) };
    l.days = l.half ? L.leaveDays(l, st.workDays) : L.workDaysBetween(from, to, st.workDays);
    if (!l.days) throw fail(400, "Those days are all weekends or public holidays: no leave is needed.");
    const warn = [];
    if (st.include && (type === "annual" || type === "family" || type === "sick")) {
      const b = balancesOf(userId)[type]; if (b && l.days > b.left) warn.push(`${userId === by.id ? "You have" : st.name + " has"} ${Math.max(0, b.left)} ${L.TYPES[type].toLowerCase()} day(s) left; this takes ${l.days}.`);
    }
    load().leave.push(l);
    if (l.status === "approved") warn.push(...follow(l));
    save(); return { leave: l, warnings: warn };
  }
  // The dentist's leave closes the practice: the people who follow him get the same days, from their annual leave (or unpaid where they are short, if so set).
  function follow(lead) {
    const f = settings().follow, warn = [];
    if (!f.leader || lead.userId !== f.leader || lead.linkedTo) return warn;
    for (const id of f.staff) {
      const st = staffOf(id); if (!st) continue;
      const days = lead.half ? (L.workDaysBetween(lead.from, lead.from, st.workDays) && freeDays(st, lead.from, lead.from) ? 0.5 : 0) : freeDays(st, lead.from, lead.to);
      if (!days) continue;
      const left = Math.max(0, balancesOf(id).annual.left), base = { userId: id, from: lead.from, to: lead.to, half: lead.half, status: "approved", at: new Date().toISOString(), by: lead.by, decidedBy: lead.decidedBy, decidedAt: lead.decidedAt, linkedTo: lead.id, note: "Practice closed: " + (staffOf(lead.userId) || {}).name + " away" };
      let annual = days, unpaid = 0;
      if (days > left) {
        if (f.shortfall === "unpaid") { annual = Math.floor(left * 2) / 2; unpaid = T.r2(days - annual); warn.push(`${st.name}: ${annual} day(s) from annual leave and ${unpaid} unpaid (not enough annual leave).`); }
        else warn.push(`${st.name}: annual leave goes ${T.r2(days - left)} day(s) below zero (taken in advance).`);
      }
      if (annual > 0) db.leave.push({ ...base, id: crypto.randomBytes(8).toString("hex"), type: "annual", days: annual });
      if (unpaid > 0) db.leave.push({ ...base, id: crypto.randomBytes(8).toString("hex"), type: "unpaid", days: unpaid });
    }
    return warn;
  }
  function decide(by, id, approve, note) {
    const l = load().leave.find(x => x.id === id); if (!l) throw fail(404, "That leave is gone.");
    if (l.status !== "pending") throw fail(409, "That leave was already " + l.status + ".");
    Object.assign(l, { status: approve ? "approved" : "declined", decidedBy: by.id, decidedAt: new Date().toISOString(), reply: str(note, 200) });
    const warn = approve ? follow(l) : []; save(); return { leave: l, warnings: warn };
  }
  function cancel(by, id) {
    const l = load().leave.find(x => x.id === id); if (!l) throw fail(404, "That leave is gone.");
    const admin = by.role === "admin";
    if (!admin && l.userId !== by.id) throw fail(403, "You can only cancel your own leave.");
    if (!admin && l.linkedTo) throw fail(403, "This leave follows the practice closing; ask the admin.");
    if (!admin && l.status === "approved" && l.from <= today()) throw fail(403, "Leave that has started can only be changed by the admin.");
    if (lockedBy(l)) throw fail(409, "That month's payroll is finalised. Reopen it first.");
    if (!["pending", "approved"].includes(l.status)) throw fail(409, "That leave is already " + l.status + ".");
    l.status = "cancelled"; l.cancelledBy = by.id; l.cancelledAt = new Date().toISOString();
    for (const x of db.leave) if (x.linkedTo === l.id && x.status === "approved") Object.assign(x, { status: "cancelled", cancelledBy: by.id, cancelledAt: l.cancelledAt });
    save(); return l;
  }
  const lockedBy = l => ["unpaid", "maternity", "parental"].includes(l.type) && l.status === "approved" && Object.entries(load().runs).some(([p, r]) => r.status === "final" && l.from <= monthEnd(p) && l.to >= p + "-01");

  /* ---------- payroll ---------- */
  const sdlLiable = () => {
    const s = settings().sdl; if (s !== "auto") return s === "yes";
    const yearPay = allStaff().filter(x => x.include).reduce((a, x) => a + x.salary * 12 + x.allowances.reduce((b, y) => b + y.amount, 0) * 12, 0);
    return yearPay > T.SDL_THRESHOLD;
  };
  function cleanInputs(o) {
    o = o || {};
    const hrs = v => Math.min(200, Math.max(0, Math.round((+v || 0) * 4) / 4));
    const loans = {}; if (o.loans && typeof o.loans === "object") for (const [k, v] of Object.entries(o.loans).slice(0, 20)) if (/^[a-f0-9]{16}$/.test(k) && v !== "" && v != null) loans[k] = money(v);
    const pay = o.pay && PAY.includes(o.pay.method) ? { method: o.pay.method, cash: money(o.pay.cash) } : null;
    return { hours: Math.min(400, Math.max(0, Math.round((+o.hours || 0) * 4) / 4)), days: Math.min(31, Math.max(0, Math.round((+o.days || 0) * 2) / 2)), ot15: hrs(o.ot15), ot2: hrs(o.ot2), bonus: money(o.bonus), thirteenth: money(o.thirteenth), extras: cleanLines(o.extras, true), loans, pay, note: str(o.note, 200) };
  }
  function slip(st, period, inp, sdl) {
    inp = cleanInputs(inp);
    const first = period + "-01", last = monthEnd(period), wd = st.workDays, policy = settings().policy;
    const from = st.start && st.start > first ? st.start : first, to = st.end && st.end < last ? st.end : last;
    const monthDays = L.workDaysBetween(first, last, wd), workedDays = to >= from ? L.workDaysBetween(from, to, wd) : 0;
    const casual = st.kind === "casual";
    const daily = casual ? (st.rateUnit === "day" ? st.rate : st.rate * st.hoursPerDay) : st.salary * 12 / (52 * wd.length), hourly = casual ? (st.rateUnit === "hour" ? st.rate : st.rate / st.hoursPerDay) : st.salary * 12 / (52 * st.hoursPerWeek);
    const earn = [], ded = [], notes = [];
    // Casual: paid for the hours or days worked this month (entered on the payslip); hours are what decide UIF (none under 24 hours a month).
    const cHours = casual ? (st.rateUnit === "hour" ? inp.hours : inp.days * st.hoursPerDay) : 0, cDays = casual ? (st.rateUnit === "day" ? inp.days : T.r2(inp.hours / st.hoursPerDay)) : 0;
    if (casual) earn.push({ name: st.rateUnit === "hour" ? "Hours worked" : "Days worked", amount: T.r2(st.rate * (st.rateUnit === "hour" ? inp.hours : inp.days)), detail: st.rateUnit === "hour" ? `${inp.hours} h at R${st.rate.toFixed(2)}` : `${inp.days} day(s) at R${st.rate.toFixed(2)}` });
    else {
      const basic = monthDays ? T.r2(st.salary * workedDays / monthDays) : 0;
      earn.push({ name: "Basic salary", amount: basic, detail: workedDays < monthDays ? `${workedDays} of ${monthDays} working days` : "" });
    }
    if (casual && !cHours) notes.push("Enter the hours or days worked this month.");
    // Unpaid days this month (unpaid, and maternity/parental unless the practice pays them).
    let unpaidDays = 0;
    for (const l of leavesOf(st.id)) {
      if (l.status !== "approved" || !["unpaid", "maternity", "parental"].includes(l.type) || l.to < from || l.from > to) continue;
      const a = l.from < from ? from : l.from, b = l.to > to ? to : l.to, part = l.days != null && l.from >= from && l.to <= to ? l.days : L.workDaysBetween(a, b, wd);
      unpaidDays += l.type === "maternity" ? part * (1 - policy.maternityPaidPct / 100) : part;
    }
    unpaidDays = casual ? 0 : Math.min(unpaidDays, workedDays);   // a casual is simply not paid for days not worked
    if (unpaidDays) earn.push({ name: "Unpaid leave", amount: -T.r2(daily * unpaidDays), detail: `${T.r2(unpaidDays)} day(s)` });
    for (const a of st.allowances) earn.push({ name: a.name, amount: a.amount, taxable: a.taxable });
    if (inp.ot15) earn.push({ name: "Overtime (1.5x)", amount: T.r2(inp.ot15 * hourly * 1.5), detail: `${inp.ot15} h` });
    if (inp.ot2) earn.push({ name: "Sunday / public holiday (2x)", amount: T.r2(inp.ot2 * hourly * 2), detail: `${inp.ot2} h` });
    if (inp.bonus) earn.push({ name: "Bonus", amount: inp.bonus, onceOff: true });
    if (inp.thirteenth) earn.push({ name: "13th cheque", amount: inp.thirteenth, onceOff: true });
    for (const x of inp.extras) (x.kind === "deduction" ? ded : earn).push({ name: x.name, amount: x.amount, taxable: x.taxable, onceOff: x.onceOff });
    const gross = T.r2(earn.reduce((s, x) => s + x.amount, 0));
    // Staff loans: this month's interest (if any is charged) and repayment; a loan below SARS's official rate is a taxable benefit unless all loans together are R3 000 or less.
    const loanRows = [], official = settings().officialRate || T.officialRate(period);
    let loanBenefit = 0; const open = loansOf(st.id).filter(l => l.status !== "closed" && l.startPeriod <= period && l.date <= last);
    const owedAll = open.reduce((a, l) => a + Math.max(0, balanceBefore(l, period)), 0);
    for (const l of open) {
      const bal = Math.max(0, balanceBefore(l, period)); if (!bal) continue;
      const interest = l.rate ? T.r2(bal * l.rate / 1200) : 0, owed = T.r2(bal + interest);
      const want = inp.loans[l.id] != null ? inp.loans[l.id] : l.instalment, repay = T.r2(Math.min(want, owed));
      if (owedAll > T.SMALL_LOAN && l.rate < official) loanBenefit += bal * (official - l.rate) / 1200;
      loanRows.push({ id: l.id, interest, repay, after: T.r2(owed - repay), note: l.note });
      if (repay) ded.push({ name: "Loan repayment", amount: repay, detail: `still owed ${"R" + T.r2(owed - repay).toFixed(2)}`, loanId: l.id });
      if (interest) notes.push(`Loan interest of R${interest.toFixed(2)} added this month.`);
    }
    loanBenefit = T.r2(loanBenefit);
    const fringe = T.r2(st.medicalEmployer + st.pensionEmployer + loanBenefit);   // employer contributions and cheap loans are taxable fringe benefits
    const nonTaxable = earn.filter(x => x.taxable === false).reduce((s, x) => s + x.amount, 0), onceOff = earn.filter(x => x.onceOff && x.taxable !== false).reduce((s, x) => s + x.amount, 0);
    const remuneration = T.r2(gross - nonTaxable + fringe);
    const retirement = Math.min(st.pensionEmployee + st.pensionEmployer, (remuneration - onceOff) * T.RETIREMENT_CAP.pct, T.RETIREMENT_CAP.year / 12);
    const regularTaxable = T.r2(remuneration - onceOff - Math.max(0, retirement));
    const tab = T.tableFor(period);
    if (!tab.exact) notes.push(`The ${tab.year} SARS tables were used: this tax year's tables are not in the app yet.`);
    if (!st.dob) notes.push("No date of birth: rebates for 65 and older are not applied.");
    if (!st.taxNumber) notes.push("No income tax number on file.");
    const paye = workedDays ? T.monthlyPaye({ period, regularTaxable, onceOffTaxable: onceOff, dob: st.dob, members: st.medicalMembers }) : 0;
    const noUif = casual && cHours < 24;   // UIF Act: employees working under 24 hours a month are not covered
    if (noUif && cHours) notes.push("Under 24 hours this month: no UIF.");
    const uifE = noUif ? 0 : T.uif(gross - nonTaxable), uifR = uifE, sdlAmt = sdl ? T.r2(remuneration * T.SDL_RATE) : 0;
    ded.unshift({ name: "PAYE (income tax)", amount: paye }, { name: "UIF (1%)", amount: uifE });
    if (st.pensionEmployee) ded.push({ name: "Pension / provident fund", amount: st.pensionEmployee });
    if (st.medicalEmployee) ded.push({ name: "Medical aid", amount: st.medicalEmployee });
    for (const d of st.deductions) ded.push({ name: d.name, amount: d.amount });
    const loanDed = loanRows.reduce((a, x) => a + x.repay, 0);
    const totalDed = T.r2(ded.reduce((s, x) => s + x.amount, 0)), net = T.r2(gross - totalDed);
    if (net < 0) notes.push("Deductions are more than the pay: check this payslip.");
    if (loanDed && loanDed > (gross - nonTaxable) * 0.25) notes.push("Loan repayments are more than a quarter of the pay this month.");
    // How the net pay is paid: EFT, cash or both (this month's choice, else the person's usual one).
    const pm = inp.pay || { method: st.payMethod || "eft", cash: st.cashPart || 0 }, netPos = Math.max(0, net);
    const cash = pm.method === "cash" ? netPos : pm.method === "both" ? T.r2(Math.min(netPos, pm.cash)) : 0;
    const payment = { method: pm.method, cash, eft: T.r2(netPos - cash) };
    const bal = balancesOf(st.id, last);
    return {
      userId: st.id, name: st.name, employeeNo: st.employeeNo, jobTitle: st.jobTitle, idNumber: st.idNumber, taxNumber: st.taxNumber, period, start: st.start,
      earnings: earn, deductions: ded, gross, net, paye, uif: uifE, uifEmployer: uifR, sdl: sdlAmt, taxable: T.r2(regularTaxable + onceOff), fringe,
      employer: [{ name: "UIF (employer 1%)", amount: uifR }, ...(sdlAmt ? [{ name: "SDL (1%)", amount: sdlAmt }] : []), ...(st.medicalEmployer ? [{ name: "Medical aid", amount: st.medicalEmployer }] : []), ...(st.pensionEmployer ? [{ name: "Pension / provident fund", amount: st.pensionEmployer }] : [])],
      leave: { annual: bal.annual.left, sick: bal.sick.left, family: bal.family.left },
      casual: casual ? { hours: T.r2(cHours), days: cDays, rate: st.rate, unit: st.rateUnit } : undefined, kind: st.kind,
      loans: loanRows, loanBenefit, officialRate: loanBenefit ? official : undefined, payment, inputs: inp, notes
    };
  }
  // SARS: the EMP201 (PAYE + UIF + SDL) and its payment are due by the 7th of the next month, or the last business day before it.
  function dueDate(period) {
    let d = L.addDays(monthEnd(period), 7);
    while ([0, 6].includes(L.D(d).getUTCDay()) || L.holidayName(d)) d = L.addDays(d, -1);
    return d;
  }
  function sarsInfo(period, t, r) {
    const e = settings().employer;
    return { due: dueDate(period), paye: t.paye, uifEmployee: t.uifEmployee, uifEmployer: t.uifEmployer, uif: t.uif, sdl: t.sdl, total: t.emp201,
      refs: { paye: e.payeRef, uif: e.uifRef, sdl: e.sdlRef }, beneficiary: "SARS-PAYE", paid: (r && r.sars) || null };
  }
  function run(period) {
    if (!isPeriod(period)) throw fail(400, "Pick a month.");
    const r = load().runs[period];
    if (r && r.status === "final") { const sl = Object.values(r.slips), t = totals(sl); return { period, status: "final", finalisedAt: r.finalisedAt, slips: sl, totals: t, employer: r.employer, sars: sarsInfo(period, t, r) }; }
    const sdl = sdlLiable(), inputs = (r && r.inputs) || {};
    const slips = allStaff().filter(x => x.include && (!x.start || x.start <= monthEnd(period)) && (!x.end || x.end >= period + "-01")).map(st => slip(st, period, inputs[st.id], sdl));
    const t = totals(slips);
    return { period, status: "draft", slips, totals: t, sdl, employer: settings().employer, sars: sarsInfo(period, t, r) };
  }
  // Record that the month's EMP201 was paid: the 19-digit PRN from the EMP201 on eFiling, the date and the amount.
  function setSarsPaid(by, period, o) {
    const r = load().runs[period];
    if (!r || r.status !== "final") throw fail(409, "Finalise the month first.");
    if (o && o.undo) { delete r.sars; save(); return run(period); }
    const prn = str(o && o.prn, 30).replace(/\s/g, "").toUpperCase();
    if (prn && !/^[0-9A-Z]{19}$/.test(prn)) throw fail(400, "The payment reference number (PRN) from the EMP201 has 19 characters.");
    r.sars = { prn, paidOn: L.isDate(o && o.paidOn) ? o.paidOn : today(), amount: money(o && o.amount), by: by.id, at: new Date().toISOString() };
    save(); return run(period);
  }
  // What is due to SARS and not marked paid: shown at the top of the app for admins (from the 1st of the month it is due).
  function reminders() {
    const t = today(), out = [], last = addMonths1(t.slice(0, 7), -1);
    const periods = new Set(Object.keys(load().runs).filter(p => db.runs[p].status === "final" && !db.runs[p].sars));
    // Last month counts even before it is finalised, once the payroll is in use here (a month was finalised before it).
    const firstFinal = Object.keys(db.runs).filter(p => db.runs[p].status === "final").sort()[0];
    if (firstFinal && firstFinal < last && allStaff().some(x => x.include)) periods.add(last);
    for (const p of [...periods].sort()) {
      if (p > last || (db.runs[p] && db.runs[p].sars)) continue;
      const due = dueDate(p), fin = db.runs[p] && db.runs[p].status === "final", amt = fin ? totals(Object.values(db.runs[p].slips)).emp201 : null;
      out.push({ period: p, due, amount: amt, finalised: !!fin, overdue: t > due, daysLeft: Math.round((L.D(due) - L.D(t)) / 864e5) });
    }
    return out;
  }
  function totals(slips) {
    const t = { gross: 0, net: 0, paye: 0, uif: 0, sdl: 0, eft: 0, cash: 0, people: slips.length };
    for (const s of slips) { t.gross += s.gross; t.net += s.net; t.paye += s.paye; t.uif += s.uif + s.uifEmployer; t.sdl += s.sdl; if (s.payment) { t.eft += s.payment.eft; t.cash += s.payment.cash; } }
    for (const k of ["gross", "net", "paye", "uif", "sdl", "eft", "cash"]) t[k] = T.r2(t[k]);
    t.uifEmployee = T.r2(slips.reduce((a, s) => a + s.uif, 0)); t.uifEmployer = T.r2(slips.reduce((a, s) => a + s.uifEmployer, 0));
    t.emp201 = T.r2(t.paye + t.uif + t.sdl);
    return t;
  }
  function setInputs(period, userId, o) {
    if (!isPeriod(period)) throw fail(400, "Pick a month.");
    const r = load().runs[period] = db.runs[period] || { status: "draft", inputs: {} };
    if (r.status === "final") throw fail(409, "This month is finalised. Reopen it to make changes.");
    if (!staffOf(userId)) throw fail(404, "That person is not in JoolzApp Biz.");
    r.inputs = r.inputs || {}; r.inputs[userId] = cleanInputs(o); save(); return run(period);
  }
  function finalise(by, period) {
    const cur = run(period); if (cur.status === "final") throw fail(409, "Already finalised.");
    cur.slips = cur.slips.filter(s => !s.casual || s.gross > 0);   // casual workers with no hours this month get no payslip
    if (!cur.slips.length) throw fail(400, "Nobody is on the payroll this month (Staff: switch on Include in payroll).");
    for (const s of cur.slips) for (const x of s.loans || []) {
      const l = db.loans.find(y => y.id === x.id); if (!l) continue;
      if (x.interest) l.ledger.push({ period, kind: "interest", amount: x.interest, at: new Date().toISOString() });
      if (x.repay) l.ledger.push({ period, kind: "repay", amount: x.repay, at: new Date().toISOString() });
    }
    db.runs[period] = { ...(db.runs[period] || {}), status: "final", finalisedAt: new Date().toISOString(), by: by.id, employer: settings().employer, slips: Object.fromEntries(cur.slips.map(s => [s.userId, s])) };
    save(); return run(period);
  }
  function reopen(period) {
    const r = load().runs[period]; if (!r || r.status !== "final") throw fail(409, "That month is not finalised.");
    for (const l of db.loans) l.ledger = l.ledger.filter(e => e.period !== period);   // that month's repayments come off the loans again
    r.status = "draft"; delete r.slips; delete r.finalisedAt; save(); return run(period);
  }
  // Finalised payslips only: that is what staff see.
  function payslips(userId) { return Object.entries(load().runs).filter(([, r]) => r.status === "final" && r.slips && r.slips[userId]).map(([p, r]) => ({ period: p, net: r.slips[userId].net, gross: r.slips[userId].gross })).sort((a, b) => b.period.localeCompare(a.period)); }
  function payslip(period, userId) { const r = load().runs[period]; if (!r || r.status !== "final" || !r.slips || !r.slips[userId]) return null; return { ...r.slips[userId], employerInfo: r.employer || settings().employer }; }

  /* ---------- staff loans ---------- */
  // A loan: amount lent on a date, repaid from pay from a month on (instalment a month), optional interest. Its ledger holds payroll repayments and
  // interest (tagged with the month, removed again if that month is reopened), payments made outside payroll, and a write-off.
  const loansOf = id => load().loans.filter(l => l.userId === id);
  function balanceBefore(l, period) {
    let b = l.amount;
    for (const e of l.ledger) { if (e.period ? e.period >= period : e.date >= period + "-01") continue; b += e.kind === "interest" ? e.amount : -e.amount; }
    return T.r2(b);
  }
  const balanceNow = l => { let b = l.amount; for (const e of l.ledger) b += e.kind === "interest" ? e.amount : -e.amount; return T.r2(b); };
  const loanView = l => ({ ...l, balance: balanceNow(l), repaid: T.r2(l.ledger.filter(e => e.kind === "repay" || e.kind === "payment").reduce((a, e) => a + e.amount, 0)), settled: balanceNow(l) <= 0 });
  function addLoan(by, o) {
    const st = staffOf(o.userId); if (!st) throw fail(404, "That person is not in JoolzApp Biz.");
    const amount = money(o.amount, 1e6), instalment = money(o.instalment, 1e6);
    if (!amount) throw fail(400, "Enter the amount lent.");
    if (!instalment) throw fail(400, "Enter how much comes off the pay each month.");
    const date = L.isDate(o.date) ? o.date : today(), startPeriod = isPeriod(o.startPeriod) ? o.startPeriod : date.slice(0, 7);
    if (load().runs[startPeriod] && db.runs[startPeriod].status === "final") throw fail(409, "That month's payroll is finalised. Start repayments a later month.");
    const l = { id: crypto.randomBytes(8).toString("hex"), userId: st.id, amount, instalment, date, startPeriod, rate: Math.min(30, Math.max(0, +o.rate || 0)),
      paidBy: PAY.includes(o.paidBy) ? o.paidBy : "eft", note: str(o.note, 120), status: "open", by: by.id, at: new Date().toISOString(), ledger: [] };
    db.loans.push(l); save(); return loanView(l);
  }
  function loanAction(by, id, o) {
    const l = load().loans.find(x => x.id === id); if (!l) throw fail(404, "That loan is gone.");
    if (o.action === "payment") {   // money paid back outside payroll (cash or EFT to the practice)
      const amt = money(o.amount, 1e6); if (!amt) throw fail(400, "Enter the amount paid back.");
      l.ledger.push({ kind: "payment", amount: Math.min(amt, Math.max(0, balanceNow(l))), date: L.isDate(o.date) ? o.date : today(), method: PAY.includes(o.method) ? o.method : "cash", by: by.id, at: new Date().toISOString() });
    } else if (o.action === "instalment") { const v = money(o.instalment, 1e6); if (!v) throw fail(400, "Enter the monthly amount."); l.instalment = v; }
    else if (o.action === "writeoff") { const b = balanceNow(l); if (b > 0) l.ledger.push({ kind: "writeoff", amount: b, date: today(), by: by.id, at: new Date().toISOString() }); l.status = "closed"; }
    else if (o.action === "delete") {
      if (l.ledger.some(e => e.kind === "repay")) throw fail(409, "Repayments have already come off the pay. Write the rest off instead.");
      db.loans = db.loans.filter(x => x !== l);
    } else throw fail(400, "Unknown action.");
    save(); return true;
  }

  /* ---------- 13th cheque: what each person would get, and what it costs in tax ---------- */
  function thirteenth(period, o) {
    if (!isPeriod(period)) throw fail(400, "Pick a month.");
    const set = settings().thirteenth, pct = Math.min(200, Math.max(1, Math.round(+(o && o.pct) || set.pct))), prorata = o && "prorata" in o ? !!o.prorata : set.prorata;
    const r = load().runs[period]; if (r && r.status === "final") throw fail(409, "This month is finalised. Reopen it to add 13th cheques.");
    const inputs = (r && r.inputs) || {}, sdl = sdlLiable(), yearStart = period.slice(0, 4) + "-01-01", end = monthEnd(period);
    const rows = allStaff().filter(x => x.include && (!x.start || x.start <= end) && (!x.end || x.end >= period + "-01")).map(st => {
      const from = st.start && st.start > yearStart ? st.start : yearStart, months = Math.min(12, L.monthsBetween(from, L.addDays(end, 1)));
      const amount = T.r2(st.salary * pct / 100 * (prorata ? months / 12 : 1));
      const base = { ...(inputs[st.id] || {}), thirteenth: 0 }, a = slip(st, period, base, sdl), b = slip(st, period, { ...base, thirteenth: amount }, sdl);
      return { userId: st.id, name: st.name, salary: st.salary, months, amount, paye: T.r2(b.paye - a.paye), uif: T.r2(b.uif - a.uif), net: T.r2(b.net - a.net), current: (inputs[st.id] || {}).thirteenth || 0 };
    });
    return { period, pct, prorata, rows, total: T.r2(rows.reduce((a, x) => a + x.amount, 0)) };
  }
  function setThirteenth(period, list) {
    const r = load().runs[period] = db.runs[period] || { status: "draft", inputs: {} };
    if (r.status === "final") throw fail(409, "This month is finalised. Reopen it first.");
    r.inputs = r.inputs || {};
    for (const x of (Array.isArray(list) ? list : []).slice(0, 80)) if (staffOf(x.userId)) r.inputs[x.userId] = cleanInputs({ ...(r.inputs[x.userId] || {}), thirteenth: x.amount });
    save(); return run(period);
  }

  function addMonths1(p, n) { const [y, m] = p.split("-").map(Number), d = new Date(Date.UTC(y, m - 1 + n, 1)); return d.toISOString().slice(0, 7); }
  // Annual leave about to lapse (only when the lapse rule is on): admins are warned 60 days ahead so the person can still take it.
  function lapseAlerts() {
    if (!settings().policy.lapse) return [];
    const t = today(), soon = L.addDays(t, 60);
    return allStaff().filter(x => x.include).map(x => ({ x, a: balancesOf(x.id).annual })).filter(o => o.a.lapsing && o.a.lapsing.on <= soon && o.a.lapsing.days > 0)
      .map(o => ({ userId: o.x.id, name: o.x.name, days: o.a.lapsing.days, on: o.a.lapsing.on }));
  }
  return { lapseAlerts, persist: () => save(), addCasual, renameOrRemoveCasual, daysWorked, dueDate, setSarsPaid, reminders, loansOf: id => loansOf(id).map(loanView), allLoans: () => load().loans.map(loanView), addLoan, loanAction, thirteenth, setThirteenth, load, staffOf, allStaff, setStaff, settings, setSettings, leavesOf, balancesOf, addLeave, decide, cancel, run, setInputs, finalise, reopen, payslips, payslip, today, all: () => load().leave };
};
Object.assign(module.exports, { cleanStaff, isPeriod, monthEnd });
