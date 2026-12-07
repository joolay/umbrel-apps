// South African payroll figures (SARS), one entry per tax year. A tax year is named by the year it ends: 2027 = 1 March 2026 to 28 February 2027.
// Sources: SARS "Rates of tax for individuals", "Medical tax credit rates" and the PAYE-GEN-01-G01 guide (2027 tables published 25 February 2026);
// UIF ceiling: SARS notice, R17 712 a month from 1 June 2021. Add next year's entry here when SARS publishes it (each February); nothing else changes.
"use strict";

const YEARS = {
  2026: {
    brackets: [[0, 0, 0.18], [237100, 42678, 0.26], [370500, 77362, 0.31], [512800, 121475, 0.36], [673000, 179147, 0.39], [857900, 251258, 0.41], [1817000, 644489, 0.45]],
    rebates: { primary: 17235, secondary: 9444, tertiary: 3145 },
    medical: { first: 364, second: 364, more: 246 }
  },
  2027: {
    brackets: [[0, 0, 0.18], [245100, 44118, 0.26], [383100, 79998, 0.31], [530200, 125599, 0.36], [695800, 185215, 0.39], [887000, 259783, 0.41], [1878600, 666339, 0.45]],
    rebates: { primary: 17820, secondary: 9765, tertiary: 3249 },
    medical: { first: 376, second: 376, more: 254 }
  }
};
const UIF_CEILING = 17712, UIF_RATE = 0.01, SDL_RATE = 0.01, SDL_THRESHOLD = 500000;
const RETIREMENT_CAP = { pct: 0.275, year: 430000 };   // retirement fund contributions: 27.5% of remuneration, at most R430 000 a year (2027)

// SARS "official rate of interest" (repo rate + 1%) for interest-free or low-interest loans to staff: SARS Interest Rates Table 3. Newest last; add a line when the repo rate moves.
const OFFICIAL_RATE = [["2025-06-01", 7.75], ["2026-06-01", 8.0], ["2026-10-01", 8.25]];
const officialRate = period => { let r = OFFICIAL_RATE[0][1]; for (const [from, v] of OFFICIAL_RATE) if (period + "-01" >= from) r = v; return r; };
const SMALL_LOAN = 3000;   // casual loans totalling R3 000 or less carry no fringe benefit (Seventh Schedule par 11(4)(a))

const r2 = x => Math.round((x + Number.EPSILON) * 100) / 100;
// "2026-12" -> 2027 (March starts a new tax year)
function taxYearOf(period) { const [y, m] = period.split("-").map(Number); return m >= 3 ? y + 1 : y; }
function tableFor(period) {
  const y = taxYearOf(period);
  if (YEARS[y]) return { year: y, t: YEARS[y], exact: true };
  const known = Object.keys(YEARS).map(Number).sort((a, b) => a - b), use = y > known[known.length - 1] ? known[known.length - 1] : known[0];
  return { year: use, t: YEARS[use], exact: false };   // the page warns: this year's tables are not in the app yet
}
// Tax on a year's taxable income, before rebates.
function annualTax(t, income) {
  if (income <= 0) return 0;
  let b = t.brackets[0];
  for (const x of t.brackets) if (income > x[0]) b = x;
  return b[1] + (income - b[0]) * b[2];
}
// Age on the last day of the tax year decides the rebates (SARS rule).
function ageAtYearEnd(dob, taxYear) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dob || "")) return 0;
  const [y, m, d] = dob.split("-").map(Number), end = [taxYear, 2, 28];
  return end[0] - y - ((end[1] < m || (end[1] === m && end[2] < d)) ? 1 : 0);
}
function rebate(t, age) { return t.rebates.primary + (age >= 65 ? t.rebates.secondary : 0) + (age >= 75 ? t.rebates.tertiary : 0); }
function medicalCredit(t, members) {   // members = the employee plus dependants on the medical scheme (0 = not on a scheme)
  members = Math.max(0, Math.floor(+members || 0));
  if (!members) return 0;
  return t.medical.first + (members > 1 ? t.medical.second : 0) + Math.max(0, members - 2) * t.medical.more;
}
// PAYE for one month, SARS averaging method: regular pay is annualised; once-off pay (bonus) is taxed as the extra tax it causes on top of the annual figure.
function monthlyPaye({ period, regularTaxable, onceOffTaxable = 0, dob, members = 0 }) {
  const { t, year } = tableFor(period), age = ageAtYearEnd(dob, year), reb = rebate(t, age);
  const annual = Math.max(0, regularTaxable) * 12;
  const yearTax = Math.max(0, annualTax(t, annual) - reb);
  let tax = yearTax / 12;
  if (onceOffTaxable > 0) tax += Math.max(0, annualTax(t, annual + onceOffTaxable) - reb) - yearTax;
  tax -= medicalCredit(t, members);
  return r2(Math.max(0, tax));
}
const uif = remuneration => r2(Math.min(Math.max(0, remuneration), UIF_CEILING) * UIF_RATE);

module.exports = { OFFICIAL_RATE, officialRate, SMALL_LOAN, YEARS, UIF_CEILING, UIF_RATE, SDL_RATE, SDL_THRESHOLD, RETIREMENT_CAP, taxYearOf, tableFor, annualTax, ageAtYearEnd, rebate, medicalCredit, monthlyPaye, uif, r2 };
