"use strict";
// Date of birth, age and gender worked out from a South African ID number (YYMMDD SSSS C A Z): no extra eMD request, nothing stored.
// Returns null when the ID is not a valid 13-digit SA ID (passports, foreign IDs, blanks).
module.exports = function idInfo(id, today = new Date()) {
  const s = String(id || "").replace(/\s+/g, "");
  if (/^\d{6}$/.test(s)) {                                      // only the birthday part of the ID was captured: age and date of birth, no gender
    const yy = +s.slice(0, 2), mm = +s.slice(2, 4), dd = +s.slice(4, 6), cur = today.getFullYear() % 100, year = (yy > cur ? 1900 : 2000) + yy, d = new Date(Date.UTC(year, mm - 1, dd));
    if (d.getUTCFullYear() !== year || d.getUTCMonth() !== mm - 1 || d.getUTCDate() !== dd) return null;
    let age = today.getFullYear() - year; if (today.getMonth() + 1 < mm || (today.getMonth() + 1 === mm && today.getDate() < dd)) age--;
    const z = n => (n < 10 ? "0" : "") + n; return age < 0 || age > 120 ? null : { dob: z(dd) + "/" + z(mm) + "/" + year, age };
  }
  if (!/^\d{13}$/.test(s)) return null;
  let sum = 0; for (let i = 0; i < 13; i++) { let d = +s[12 - i]; if (i % 2) { d *= 2; if (d > 9) d -= 9; } sum += d; }
  if (sum % 10) return null;                                   // Luhn check digit
  const yy = +s.slice(0, 2), mm = +s.slice(2, 4), dd = +s.slice(4, 6), cur = today.getFullYear() % 100;
  const year = (yy > cur ? 1900 : 2000) + yy, d = new Date(Date.UTC(year, mm - 1, dd));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== mm - 1 || d.getUTCDate() !== dd) return null;
  let age = today.getFullYear() - year; if (today.getMonth() + 1 < mm || (today.getMonth() + 1 === mm && today.getDate() < dd)) age--;
  const z = n => (n < 10 ? "0" : "") + n;
  return { dob: z(dd) + "/" + z(mm) + "/" + year, age, gender: +s.slice(6, 10) >= 5000 ? "Male" : "Female" };
};
