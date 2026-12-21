"use strict";
// Reads a medical aid's tariff / benefit table from a CSV or Excel file without AI, for files that have columns like code, description, discipline, amount, cover, rule.
// Anything it cannot map (no code column, PDFs, odd layouts) goes to ai.js instead. Only dentists (practice number 054) are kept: dental therapists, maxillo-facial
// surgeons and other disciplines are dropped, whether the file marks them by a discipline column or by a heading row.
const STATUS = ["covered", "not", "custom"];
const clean = (s, n) => String(s == null ? "" : s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);

function csvRows(text) {      // RFC 4180 style, with the delimiter (, ; or tab) guessed from the first lines
  text = String(text || "").replace(/^\uFEFF/, ""); const first = text.split(/\r?\n/).slice(0, 5).join("\n");
  const count = c => (first.match(new RegExp(c === "\t" ? "\t" : "\\" + c, "g")) || []).length, d = [",", ";", "\t"].sort((a, b) => count(b) - count(a))[0];
  const out = []; let row = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true; else if (c === d) { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(cell); cell = ""; if (row.some(x => String(x).trim())) out.push(row); row = []; }
    else cell += c;
  }
  row.push(cell); if (row.some(x => String(x).trim())) out.push(row);
  return out;
}
async function xlsxRows(buf) {
  const read = require("read-excel-file/node"), sheets = await read(buf), all = [];
  for (const s of sheets) { all.push([["#sheet", s.sheet]]); for (const r of s.data) all.push(r.map(v => (v instanceof Date ? v.toISOString().slice(0, 10) : v == null ? "" : v))); }
  return all;
}

const COLS = {
  code: /^(item\s*)?(tariff\s*)?(procedure\s*)?(code|codes|item|nappi|tariff\s*code)$/i,
  desc: /desc|procedure|service|treatment|name|narrative/i,
  disc: /disc|practice|provider|speciality|specialty|type/i,
  amount: /amount|rate|price|tariff|pays|paid|benefit\s*(amount|value)|rand|\br\b|limit\s*amount|cost|fee/i,
  status: /cover|status|benefit|payable|funded|paid\s*\?|allowed/i,
  rule: /rule|limit|note|condition|restriction|comment|remark|motivation|pre.?auth|frequency/i,
};
function findHeader(rows) {
  for (let i = 0; i < Math.min(rows.length, 40); i++) {
    const r = rows[i].map(x => clean(x, 60)), code = r.findIndex(x => COLS.code.test(x)); if (code < 0) continue;
    const pick = (re, skip) => r.findIndex((x, j) => x && !skip.includes(j) && re.test(x)), used = [code];
    const desc = pick(COLS.desc, used); if (desc >= 0) used.push(desc);
    const disc = pick(/^(disc|discipline|practice|practice\s*type|provider\s*type|dis)/i, used); if (disc >= 0) used.push(disc);
    const status = pick(/cover|status|payable|funded|allowed|^benefit$|benefit\s*(status|covered)/i, used); if (status >= 0) used.push(status);
    const rule = pick(/rule|limit(ation)?s?$|note|condition|restriction|comment|remark|frequency|pre.?auth/i, used); if (rule >= 0) used.push(rule);
    const amount = pick(COLS.amount, used);
    return { at: i, code, desc, disc, status, rule, amount };
  }
  return null;
}
const rand = v => {      // rand only: "R 1 234,50", 412.5, "R412.50"; a percentage or a multiple of a tariff is not a rand amount
  if (typeof v === "number") return v >= 0 && v < 1e7 ? Math.round(v * 100) / 100 : null;
  const t = String(v == null ? "" : v).trim(); if (!t || /%|x\s*tariff|times|\bnhrpl\b|of\s+(the\s+)?(tariff|scheme)/i.test(t)) return null;
  const m = /^(?:r|zar)?\s*([0-9][0-9\s.,]*)$/i.exec(t.replace(/\u00a0/g, " ")); if (!m) return null;
  let n = m[1].replace(/\s/g, ""); if (/,\d{1,2}$/.test(n) && !/\.\d{1,2}$/.test(n)) n = n.replace(/\./g, "").replace(",", "."); else n = n.replace(/,/g, "");
  const x = Number(n); return Number.isFinite(x) && x >= 0 && x < 1e7 ? Math.round(x * 100) / 100 : null;
};
function statusOf(text, amount) {
  const t = String(text || "").toLowerCase().trim();
  if (/not\s*(covered|payable|paid|funded|allowed)|exclu|no\s*cover|^n(o)?$|declin|\bx\b|\u2717/.test(t)) return "not";
  if (/custom|quote|per\s*quote|manual|by\s*arrangement|case.by.case|clinical|motivat|pre.?auth|on\s*request|assess|individual|special\s*report|unlisted|subject\s*to|^\?/.test(t)) return "custom";
  if (/cover|payable|paid|funded|allowed|^y(es)?$|\u2713|\bin\s*full\b|100\s*%/.test(t)) return "covered";
  if (!t && amount != null && amount > 0) return "covered";
  return "custom";      // nothing said about it: amber, so someone looks at it
}
const OTHER = /therap|maxill|orthodon|prostho|periodon|specialist|hygien|technician|oral\s*(surg|path)|\b0?5[0-35-9]\b/i;      // 054 is the dentist; the other practice types are not wanted
const isDentist = v => { const t = clean(v, 80); return !t || !OTHER.test(t); };
const yearOf = (rows, name) => { const c = {}; for (const s of [name || "", ...rows.slice(0, 12).flat().map(x => String(x))]) for (const m of s.matchAll(/\b(20[12]\d)\b/g)) c[m[1]] = (c[m[1]] || 0) + 1; const k = Object.keys(c).sort((a, b) => c[b] - c[a] || b - a)[0]; return k ? Number(k) : 0; };

function tableFromRows(rows, name) {
  const h = findHeader(rows); if (!h) return null;
  const out = [], seen = new Set(); let skipped = 0, section = true;
  for (let i = h.at + 1; i < rows.length; i++) {
    const r = rows[i], c = clean(r[h.code], 12), cell = x => (x >= 0 ? r[x] : "");
    if (r[0] === "#sheet") { section = true; continue; }
    if (!/^\d{4}$/.test(c)) {      // a heading row such as "Dental Therapists" switches the section on or off
      const t = clean(r.find(x => String(x).trim()) || "", 80); if (t && r.filter(x => String(x).trim()).length <= 2 && !/^\d/.test(t)) section = !OTHER.test(t);
      continue;
    }
    if (!section) { skipped++; continue; }
    if (h.disc >= 0 && !isDentist(cell(h.disc))) { skipped++; continue; }
    const amt = rand(cell(h.amount)), st = statusOf(cell(h.status), amt), key = c; if (seen.has(key)) continue; seen.add(key);
    const rule = clean(cell(h.rule), 400), amtText = h.amount >= 0 && amt == null ? clean(cell(h.amount), 60) : "";
    out.push({ code: c, desc: clean(cell(h.desc), 200), status: st, amount: st === "not" ? null : amt, rule: [rule, amtText && !/^[-–]$/.test(amtText) ? amtText : ""].filter(Boolean).join(" · ").slice(0, 400) });
  }
  if (!out.length) return null;
  return { rows: out.sort((a, b) => a.code.localeCompare(b.code)), year: yearOf(rows, name), skipped };
}

async function fromFile({ name, type, buf }) {      // -> { rows, year, skipped } or null when the layout is not recognised (then the AI reads it)
  const ext = String(name || "").toLowerCase().replace(/^.*\./, ""), kind = ext === "csv" || ext === "tsv" || ext === "txt" || /csv|text\/plain/.test(type || "") ? "csv" : ext === "xlsx" || /spreadsheetml/.test(type || "") ? "xlsx" : ext === "pdf" ? "pdf" : "";
  if (kind === "pdf" || !kind) return null;
  const rows = kind === "csv" ? csvRows(buf.toString("utf8")) : await xlsxRows(buf);
  const t = tableFromRows(rows, name); return t && t.rows.length >= 3 ? t : null;
}
function asText(buf, name) {      // the sheet as plain text, for the AI when the columns are not recognised
  const ext = String(name || "").toLowerCase().replace(/^.*\./, "");
  return ext === "csv" || ext === "tsv" || ext === "txt" ? Promise.resolve(buf.toString("utf8").slice(0, 400000)) : xlsxRows(buf).then(rows => rows.map(r => r.join("\t")).join("\n").slice(0, 400000));
}
module.exports = { csvRows, xlsxRows, tableFromRows, fromFile, asText, rand, statusOf, isDentist, STATUS, clean };
