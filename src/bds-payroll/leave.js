// Leave rules: BCEA minimums by default (Basic Conditions of Employment Act, sections 20 to 27), adjustable by the admin with a warning when set below them.
// Days are working days: the person's own work days, minus South African public holidays. Half days count 0.5.
"use strict";

// The law's minimums for a five-day week (scaled to the person's own week, as the BCEA does: 21 consecutive days = one day for each day worked a week x 3).
const BCEA = { annual: 15, sick: 30, family: 3, maternityMonths: 4, parental: 10 };
const TYPES = {
  annual: "Annual leave", sick: "Sick leave", family: "Family responsibility", maternity: "Maternity leave",
  parental: "Parental leave", unpaid: "Unpaid leave", other: "Other paid leave"
};
const PAID = { annual: 1, sick: 1, family: 1, other: 1 };   // maternity and parental are unpaid by the employer by law (claimed from UIF) unless the practice decides otherwise

function defaultPolicy() { return { annual: 15, sick: 30, family: 3, maternityMonths: 4, parental: 10, maternityPaidPct: 0, lapse: false, lapseMonths: 6 }; }
function cleanPolicy(p) {
  const d = defaultPolicy(), o = {};
  p = p && typeof p === "object" ? p : {};
  const num = (v, lo, hi, def) => { v = +v; return Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v * 2) / 2)) : def; };
  o.annual = num(p.annual, 0, 60, d.annual); o.sick = num(p.sick, 0, 120, d.sick); o.family = num(p.family, 0, 30, d.family);
  o.maternityMonths = num(p.maternityMonths, 0, 12, d.maternityMonths); o.parental = num(p.parental, 0, 60, d.parental);
  o.maternityPaidPct = num(p.maternityPaidPct, 0, 100, 0);
  // Optional: unused annual leave lapses this many months after its leave year ends (off by default; BCEA s20(4) gives up to 6 months to take it).
  o.lapse = !!p.lapse; o.lapseMonths = Math.round(num(p.lapseMonths, 1, 24, 6));
  // Only leave years ending on or after the day it was switched on can lapse: switching it on never wipes older days by surprise.
  o.lapseSince = o.lapse && isDate(p.lapseSince) ? p.lapseSince : "";
  return o;
}
// Plain-language warnings for anything below the law's minimum (saving is still allowed: the admin decides).
function policyWarnings(p) {
  const w = [];
  if (p.annual < BCEA.annual) w.push(`Annual leave of ${p.annual} days is below the BCEA minimum of ${BCEA.annual} working days a year (5-day week).`);
  if (p.sick < BCEA.sick) w.push(`Sick leave of ${p.sick} days is below the BCEA minimum of ${BCEA.sick} days in each 3-year cycle (5-day week).`);
  if (p.family < BCEA.family) w.push(`Family responsibility leave of ${p.family} days is below the BCEA minimum of ${BCEA.family} days a year.`);
  if (p.maternityMonths < BCEA.maternityMonths) w.push(`Maternity leave of ${p.maternityMonths} months is below the BCEA minimum of ${BCEA.maternityMonths} consecutive months.`);
  if (p.lapse && p.lapseMonths < 6) w.push(`Unused leave lapsing ${p.lapseMonths} month(s) after the leave year is sooner than the 6 months the BCEA allows for taking it.`);
  if (p.parental < BCEA.parental) w.push(`Parental leave of ${p.parental} days is below the BCEA minimum of ${BCEA.parental} consecutive days.`);
  return w;
}

/* ---------- dates (all as "YYYY-MM-DD", worked in UTC so time zones never shift a day) ---------- */
const D = s => { const [y, m, d] = s.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d)); };
const S = d => d.toISOString().slice(0, 10);
const addDays = (s, n) => { const d = D(s); d.setUTCDate(d.getUTCDate() + n); return S(d); };
const isDate = s => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && S(D(s)) === s;
function easter(y) {   // Gregorian computus
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3),
    h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451),
    mo = Math.floor((h + l - 7 * m + 114) / 31), da = ((h + l - 7 * m + 114) % 31) + 1;
  return `${y}-${String(mo).padStart(2, "0")}-${String(da).padStart(2, "0")}`;
}
// South African public holidays (Public Holidays Act): a holiday on a Sunday moves to the Monday.
const HCACHE = new Map();
function holidays(y) {
  if (HCACHE.has(y)) return HCACHE.get(y);
  const fixed = [["01-01", "New Year's Day"], ["03-21", "Human Rights Day"], ["04-27", "Freedom Day"], ["05-01", "Workers' Day"], ["06-16", "Youth Day"],
    ["08-09", "National Women's Day"], ["09-24", "Heritage Day"], ["12-16", "Day of Reconciliation"], ["12-25", "Christmas Day"], ["12-26", "Day of Goodwill"]];
  const out = new Map();
  for (const [md, n] of fixed) { let s = `${y}-${md}`; if (D(s).getUTCDay() === 0) { out.set(s, n); s = addDays(s, 1); out.set(s, n + " (observed)"); } else out.set(s, n); }
  const e = easter(y); out.set(addDays(e, -2), "Good Friday"); out.set(addDays(e, 1), "Family Day");
  HCACHE.set(y, out); return out;
}
const holidayName = s => holidays(+s.slice(0, 4)).get(s) || "";
// Working days in [from, to] for someone who works on the given weekdays (0 = Sunday). Public holidays never count.
function workDaysBetween(from, to, workDays) {
  const wd = new Set(workDays && workDays.length ? workDays : [1, 2, 3, 4, 5]);
  let n = 0;
  for (let s = from; s <= to; s = addDays(s, 1)) if (wd.has(D(s).getUTCDay()) && !holidayName(s)) n++;
  return n;
}
function leaveDays(l, workDays) { if (l.half) return workDaysBetween(l.from, l.from, workDays) ? 0.5 : 0; return workDaysBetween(l.from, l.to, workDays); }
function monthsBetween(a, b) {   // whole months from a to b
  const x = D(a), y = D(b);
  let m = (y.getUTCFullYear() - x.getUTCFullYear()) * 12 + (y.getUTCMonth() - x.getUTCMonth());
  if (y.getUTCDate() < x.getUTCDate()) m--;
  return Math.max(0, m);
}
const addMonths = (s, n) => { const d = D(s); d.setUTCMonth(d.getUTCMonth() + n); return S(d); };
// The start of the current cycle of `len` months that began on `start`.
function cycleStart(start, today, len) { const n = Math.floor(monthsBetween(start, today) / len); return addMonths(start, n * len); }

/* ---------- unused annual leave lapsing ---------- */
// Each leave year (12 months from the start date) is its own bucket of days. Leave taken uses the oldest bucket first. Whatever is left in a bucket
// `months` after its leave year ends lapses. Returns what has lapsed, what is left, and the next bucket due to lapse (so people can be warned in time).
function lapseAnnual(start, asOf, opening, perMonth, taken, months, today, since) {
  const r1 = x => Math.round(x * 100) / 100, buckets = [];
  for (let k = 0; ; k++) {
    const cs = addMonths(start, 12 * k), ce = addDays(addMonths(start, 12 * (k + 1)), -1);
    if (cs > today) break;
    if (ce < asOf) continue;
    const from = cs > asOf ? cs : asOf, to = ce < today ? addDays(ce, 1) : today;
    buckets.push({ from: cs, end: ce, lapseOn: since && ce < since ? "9999-12-31" : addDays(addMonths(addDays(ce, 1), months), -1), left: perMonth * monthsBetween(from, to) + (buckets.length ? 0 : opening) });
  }
  let lapsed = 0, debt = 0;
  const expire = d => { for (const b of buckets) if (b.left > 0 && b.lapseOn < d) { lapsed += b.left; b.left = 0; } };
  for (const t of taken.slice().sort((a, b) => a.from.localeCompare(b.from))) {
    expire(t.from);
    let need = t.days;
    for (const b of buckets) { if (need <= 0) break; if (b.from > t.from || b.left <= 0) continue; const use = Math.min(b.left, need); b.left -= use; need -= use; }
    debt += need;   // taken in advance: comes off the next days earned
  }
  for (const b of buckets) { if (debt <= 0) break; const use = Math.min(Math.max(0, b.left), debt); b.left -= use; debt -= use; }
  expire(addDays(today, 1));
  const next = buckets.find(b => b.left > 0.001 && b.lapseOn >= today && b.lapseOn < "9999");
  return { lapsed: r1(lapsed), left: r1(buckets.reduce((a, b) => a + Math.max(0, b.left), 0) - debt),
    lapsing: next ? { days: r1(next.left), on: next.lapseOn, yearEnded: next.end < today ? next.end : "" } : null };
}

/* ---------- balances ---------- */
// staff: { start, workDays, opening: { asOf, annual, sickUsed, familyUsed } }; leaves: this person's leave records.
function balances(staff, leaves, policy, today) {
  const wd = staff.workDays && staff.workDays.length ? staff.workDays : [1, 2, 3, 4, 5], scale = wd.length / 5;
  const start = isDate(staff.start) ? staff.start : today, op = staff.opening || {}, asOf = isDate(op.asOf) && op.asOf > start ? op.asOf : start;
  const ok = leaves.filter(l => l.status === "approved"), days = l => l.days != null ? l.days : leaveDays(l, wd);
  const sum = (type, from, to) => ok.filter(l => l.type === type && l.from >= (from || "0000") && l.from <= (to || "9999")).reduce((a, l) => a + days(l), 0);
  const r1 = x => Math.round(x * 100) / 100;

  // Annual: earned month by month (1/12 of the year's days for each completed month), plus the balance brought in on the opening date.
  const annualYear = policy.annual * scale, earned = annualYear / 12 * monthsBetween(asOf, today) + (+op.annual || 0);
  const annualTaken = sum("annual", asOf), annualBooked = sum("annual", addDays(today, 1));
  const annual = { perYear: r1(annualYear), earned: r1(earned), taken: r1(annualTaken - annualBooked), booked: r1(annualBooked), left: r1(earned - annualTaken) };
  if (policy.lapse) Object.assign(annual, lapseAnnual(start, asOf, +op.annual || 0, annualYear / 12, ok.filter(l => l.type === "annual").map(l => ({ from: l.from, days: days(l) })), policy.lapseMonths, today, policy.lapseSince));

  // Sick: 36-month cycles from the start date. In the first six months: one day for every 26 days worked (BCEA s22(3)).
  const sickCycle = cycleStart(start, today, 36), inFirst6 = monthsBetween(start, today) < 6;
  const sickAllow = inFirst6 ? Math.floor(workDaysBetween(start, today, wd) / 26) : policy.sick * scale;
  const sickUsed = sum("sick", sickCycle) + (asOf > sickCycle ? (+op.sickUsed || 0) : 0);
  const sick = { cycleFrom: sickCycle, cycleTo: addDays(addMonths(sickCycle, 36), -1), allowed: r1(sickAllow), taken: r1(sickUsed), left: r1(sickAllow - sickUsed), firstSixMonths: inFirst6 };

  // Family responsibility: per 12-month cycle, only after four months' employment and for someone working four or more days a week (BCEA s27(1)).
  const famCycle = cycleStart(start, today, 12), famOk = monthsBetween(start, today) >= 4 && wd.length >= 4;
  const famUsed = sum("family", famCycle) + (asOf > famCycle ? (+op.familyUsed || 0) : 0);
  const family = { eligible: famOk, cycleFrom: famCycle, allowed: famOk ? policy.family : 0, taken: r1(famUsed), left: r1((famOk ? policy.family : 0) - famUsed) };

  return { annual, sick, family, unpaid: r1(sum("unpaid", asOf)) };
}

module.exports = { lapseAnnual, BCEA, TYPES, PAID, defaultPolicy, cleanPolicy, policyWarnings, holidays, holidayName, workDaysBetween, leaveDays, balances, isDate, addDays, monthsBetween, easter, D, S };
