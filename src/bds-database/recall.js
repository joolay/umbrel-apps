"use strict";
// Recall list (owner, 18/12/2026): patients due for a cleaning.
// Who: patients seen in the last 24 months (read from the calendar). When: the date of their last cleaning (item codes 8159 / 8155, editable) plus the interval
// their medical aid allows (an editable table: 6 months for "twice a year", 12 for "once a year"; private patients and aids not in the table use 6 months).
// How: in the background, one patient at a time, gently, because every look is a request to eMD. Nothing here writes to eMD.
// Rules in the table are a starting point taken from the schemes' published benefit guides (source shown on each row), NOT a guarantee: schemes change them each year.
const fs = require("fs"), path = require("path");

const SEED = [
  // fixed = a set interval; benefit = depends on the benefit fund (a limit in rand); savings = paid from the member's own savings / available funds
  { id: "discovery-keycare", scheme: "Discovery", option: "KeyCare", months: 6, basis: "fixed", note: "Twice a year, any mix of 8155 and 8159, not within 180 days of the last one.", source: "Discovery KeyCare dentistry benefit 2026" },
  { id: "discovery", scheme: "Discovery", option: "", months: 6, basis: "savings", note: "Paid from the Medical Savings Account or Above Threshold Benefit, so it depends on available funds. 6 months is an assumption: check the plan.", source: "discovery.co.za, Dental treatment" },
  { id: "bestmed", scheme: "Bestmed", option: "", months: 6, basis: "fixed", note: "Scaling and/or polishing twice a year (every 6 months from the date of service) on Beat 2, Beat 3, Beat 3 Plus and Beat 4. Other Bestmed options: check.", source: "Bestmed preventative care summary 2026" },
  { id: "polmed", scheme: "Polmed", option: "", months: 6, basis: "fixed", note: "Two scale and polishes per beneficiary per year (once every 6 months) on Aquarium and Marine.", source: "Polmed 2026 DENIS Dental Guide" },
  { id: "gems", scheme: "GEMS", option: "", months: 6, basis: "fixed", note: "Preventative dental events twice a year (Sapphire and Beryl: one dental event, cleaning included, every 6 months). Check the option.", source: "GEMS provider notices (provider.momentum.co.za)" },
  { id: "resolution", scheme: "Resolution", option: "", months: 6, basis: "fixed", note: "2 annual scale and polish treatments per beneficiary (Progressive Flex). Other Resolution options: check.", source: "Resolution Health Progressive Flex benefit schedule" },
  { id: "momentum-ingwe", scheme: "Momentum", option: "Ingwe", months: 6, basis: "benefit", note: "Preventative dental care is paid up to a rand limit per beneficiary, so it depends on the benefit left. 6 months is an assumption.", source: "Momentum Medical Scheme, focus on the dental benefit" },
];
// schemes with no rule filled in yet: they show in the table (so each can be edited) and use 6 months until someone sets them
const NAMES = ["Bonitas", "Medihelp", "Fedhealth", "Medshield", "Bankmed", "KeyHealth", "Sizwe Hosmed", "Profmed", "LA Health", "Genesis", "Medimed", "Topmed", "Sisonke", "Compcare", "Selfmed", "Umvuzo", "Thebemed", "Transmed", "Bonitas BonCap", "Medicall", "Remedi", "Old Mutual Health Solutions", "Prime Cure", "Netcare Medical Scheme", "SAMWUMED", "TFG Health", "Anglo Medical", "Engen Medical", "Medscheme", "Libcare", "Hosmed", "Oxygen", "CAMAF", "Rhodes Health"];

const BASES = ["fixed", "benefit", "savings", "unknown"];
const iso = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || "")) ? String(s) : "";
const clean = (s, n) => String(s == null ? "" : s).replace(/[\u0000-\u001f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
const addMonths = (d, n) => { const [y, m, dd] = d.split("-").map(Number), t = new Date(Date.UTC(y, m - 1 + n, 1)), last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate(); return new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), Math.min(dd, last))).toISOString().slice(0, 10); };
const daysBetween = (a, b) => Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86400e3);
const PRIVATE = /^$|private|cash|self.?pay|no medical|none/i;

module.exports = function makeRecall({ dataDir, cal, visits, today, now, gap, log }) {
  const FILE = path.join(dataDir || ".", "recall.json"), nowMs = now || Date.now, GAP = gap == null ? 3000 : gap, say = log || (() => {});
  const todayIso = today || (() => (cal && cal.wallOf ? cal.wallOf(new Date(nowMs()).toISOString()) : new Date(nowMs()).toISOString()).slice(0, 10));
  let st = null, timer = null, scanning = false, dirty = false;

  function load() {
    if (st) return st;
    let j = {}; try { j = JSON.parse(fs.readFileSync(FILE, "utf8")) || {}; } catch { /* first run */ }
    st = { codes: Array.isArray(j.codes) && j.codes.length ? j.codes.map(c => clean(c, 8)).filter(Boolean) : ["8159", "8155"], months: [12, 18, 24, 36].includes(+j.months) ? +j.months : 24, defaultMonths: [6, 12].includes(+j.defaultMonths) ? +j.defaultMonths : 6, soonDays: Number.isFinite(+j.soonDays) ? Math.min(120, Math.max(0, +j.soonDays)) : 30,
      rules: Array.isArray(j.rules) ? j.rules.map(cleanRule).filter(Boolean) : [], seeded: Array.isArray(j.seeded) ? j.seeded : [], patients: j.patients && typeof j.patients === "object" ? j.patients : {}, poolAt: +j.poolAt || 0, scanAt: +j.scanAt || 0 };
    for (const r of SEED) if (!st.seeded.includes(r.id)) { st.seeded.push(r.id); if (!st.rules.some(x => x.id === r.id)) st.rules.push({ ...r }); }
    for (const n of NAMES) { const id = "n-" + n.toLowerCase().replace(/[^a-z0-9]+/g, "-"); if (!st.seeded.includes(id)) { st.seeded.push(id); if (!st.rules.some(x => x.scheme.toLowerCase() === n.toLowerCase())) st.rules.push({ id, scheme: n, option: "", months: 6, basis: "unknown", note: "Not checked yet: 6 months until someone sets this scheme.", source: "" }); } }
    return st;
  }
  function cleanRule(r) {
    if (!r || typeof r !== "object") return null; const scheme = clean(r.scheme, 60); if (!scheme) return null;
    return { id: clean(r.id, 60) || "r-" + Math.random().toString(36).slice(2, 10), scheme, option: clean(r.option, 60), months: +r.months === 12 ? 12 : 6, basis: BASES.includes(r.basis) ? r.basis : "unknown", note: clean(r.note, 300), source: clean(r.source, 160) };
  }
  function save() { dirty = false; try { fs.mkdirSync(path.dirname(FILE), { recursive: true }); const t = FILE + ".tmp"; fs.writeFileSync(t, JSON.stringify(load())); fs.renameSync(t, FILE); } catch (e) { say("recall save: " + e.message); } }
  const later = () => { dirty = true; };

  // which rule applies to a plan label such as "Discovery Health · KeyCare Smart": the most specific match (scheme and option) wins
  function ruleFor(plan) {
    const s = load(), p = String(plan || "").toLowerCase();
    if (PRIVATE.test(p.trim())) return { kind: "private", months: s.defaultMonths, basis: "fixed", note: "Private patient: every " + s.defaultMonths + " months." };
    let best = null, score = 0;
    for (const r of s.rules) { const a = r.scheme.toLowerCase(), o = r.option.toLowerCase(); if (!p.includes(a)) continue; if (o && !p.includes(o)) continue; const sc = (o ? 2 : 1); if (sc > score) { best = r; score = sc; } }
    return best ? { kind: "aid", rule: best.id, months: best.months, basis: best.basis, note: best.note } : { kind: "unlisted", months: s.defaultMonths, basis: "unknown", note: "This medical aid is not in the table: " + s.defaultMonths + " months assumed." };
  }
  function row(unid, p, t) {
    const s = load(), o = p.over || {}, r = ruleFor(p.plan), months = [6, 12].includes(+o.months) ? +o.months : r.months;
    const out = { unid, name: p.name || "", plan: p.plan || "", phone: p.phone || "", months, basis: r.basis, rule: r.rule || "", ruleNote: r.note, lastClean: p.lastClean || "", lastVisit: p.lastVisit || "", checked: !!p.checkedAt, contacted: o.contacted || "", snoozeUntil: o.snoozeUntil || "", note: o.note || "", manual: !!p.manual, overridden: [6, 12].includes(+o.months) };
    if (!p.checkedAt) { out.state = "pending"; return out; }
    out.due = p.lastClean ? addMonths(p.lastClean, months) : (p.lastVisit || t);
    const d = daysBetween(t, out.due); out.state = !p.lastClean ? "never" : d < 0 ? "overdue" : d <= s.soonDays ? "soon" : "ok"; out.days = d;
    if (out.snoozeUntil && out.snoozeUntil > t) out.state = "snoozed";
    return out;
  }
  function list() {
    const s = load(), t = todayIso(), rows = []; let pending = 0;
    for (const [u, p] of Object.entries(s.patients)) { if (p.over && p.over.removed) continue; const r = row(u, p, t); if (r.state === "pending") pending++; rows.push(r); }
    const order = { overdue: 0, never: 1, soon: 2, snoozed: 3, ok: 4, pending: 5 };
    rows.sort((a, b) => order[a.state] - order[b.state] || String(a.due || "").localeCompare(String(b.due || "")) || a.name.localeCompare(b.name));
    return { today: t, rows, pending, total: rows.length, poolAt: s.poolAt, scanAt: s.scanAt, scanning, codes: s.codes, months: s.months, defaultMonths: s.defaultMonths, soonDays: s.soonDays };
  }

  // ---- the people: everyone with a kept appointment in the last N months, found from the calendar (two months at a time)
  const SKIP = /cancel|declin|pending|not\s*kept|no.?show|\bdna\b/i;
  async function refreshPool() {
    const s = load(), t = todayIso(); let found = 0;
    for (let i = 0, n = Math.ceil(s.months * 30.5 / 60); i < n; i++) {
      const to = addDays(t, -60 * i), from = addDays(to, -59); let ev; try { ev = await cal.events(from, to, false); } catch (e) { say("recall pool: " + e.message); throw e; }
      for (const e of (ev && ev.events) || []) { if (!e.unid || SKIP.test(e.status || "") || e.start.slice(0, 10) > t) continue; const p = s.patients[e.unid] || (s.patients[e.unid] = { name: "", plan: "", phone: "", lastClean: "", lastVisit: "", checkedAt: 0 }); if (!p.name) found++; p.name = e.title || p.name; if (e.plan !== undefined) p.plan = e.plan || p.plan; p.phone = e.phone || p.phone; p.seen = e.start.slice(0, 10) > (p.seen || "") ? e.start.slice(0, 10) : p.seen; }
    }
    // forget people who fell out of the window (never ones added by hand or with a note)
    const cut = addMonths(t, -s.months); for (const [u, p] of Object.entries(s.patients)) if (!p.manual && !(p.over && Object.keys(p.over).length) && (p.seen || "") < cut && !(p.lastVisit && p.lastVisit >= cut)) delete s.patients[u];
    s.poolAt = nowMs(); save(); return found;
  }
  const addDays = (d, n) => new Date(Date.parse(d + "T00:00:00Z") + n * 86400e3).toISOString().slice(0, 10);

  async function check(unid) {
    const s = load(), p = s.patients[unid]; if (!p) return;
    const r = await visits.visits(unid), codes = new Set(s.codes); let clean_ = "", last = "";
    for (const v of (r && r.visits) || []) { if (!iso(v.date)) continue; if (v.date > last) last = v.date; for (const e of v.entries || []) if (e.kind === "treatment" && codes.has(e.code) && v.date > clean_) clean_ = v.date; }
    p.lastClean = clean_; p.lastVisit = last || p.seen || ""; p.checkedAt = nowMs(); later();
  }
  const STALE = 7 * 86400e3;
  async function scanOnce() {      // one patient; the one waiting longest first
    const s = load(); let pick = null, at = Infinity;
    for (const [u, p] of Object.entries(s.patients)) if (!(p.over && p.over.removed) && (p.checkedAt || 0) < nowMs() - STALE && (p.checkedAt || 0) < at) { pick = u; at = p.checkedAt || 0; }
    if (!pick) return false; try { await check(pick); } catch (e) { s.patients[pick].checkedAt = nowMs() - STALE + 3600e3; later(); say("recall check: " + e.message); } return true;
  }
  async function tick() {
    if (scanning) return; scanning = true;
    try { const s = load(); if (nowMs() - s.poolAt > 6 * 3600e3) await refreshPool(); await scanOnce(); s.scanAt = nowMs(); if (dirty) save(); } catch (e) { say("recall: " + e.message); } finally { scanning = false; }
  }
  function start(ok) { if (timer) return; timer = setInterval(() => { if (!ok || ok()) tick(); }, GAP); if (timer.unref) timer.unref(); }
  function stop() { if (timer) clearInterval(timer); timer = null; }

  // ---- edits (all by people, all validated)
  function setPatient(unid, b) {
    const s = load(); if (!/^[0-9A-Fa-f]{32}$/.test(String(unid))) throw bad("That is not a valid patient.");
    const u = String(unid).toUpperCase(), p = s.patients[u]; if (!p) throw bad("That patient is not on the recall list.", 404);
    const o = p.over = p.over || {};
    if ("months" in b) { if (b.months === "" || b.months === null) delete o.months; else if ([6, 12].includes(+b.months)) o.months = +b.months; else throw bad("Pick 6 or 12 months."); }
    if ("snoozeUntil" in b) { if (!b.snoozeUntil) delete o.snoozeUntil; else if (iso(b.snoozeUntil)) o.snoozeUntil = b.snoozeUntil; else throw bad("Pick a valid date."); }
    if ("contacted" in b) { if (!b.contacted) delete o.contacted; else if (iso(b.contacted)) o.contacted = b.contacted; else throw bad("Pick a valid date."); }
    if ("note" in b) { const n = clean(b.note, 300); if (n) o.note = n; else delete o.note; }
    if ("removed" in b) { if (b.removed) o.removed = true; else delete o.removed; }
    if (!Object.keys(o).length) delete p.over; save(); return row(u, p, todayIso());
  }
  function add(b) {
    const s = load(), u = String(b && b.unid || "").toUpperCase(); if (!/^[0-9A-F]{32}$/.test(u)) throw bad("That is not a valid patient.");
    const p = s.patients[u] || (s.patients[u] = { name: "", plan: "", phone: "", lastClean: "", lastVisit: "", checkedAt: 0 }); p.name = clean(b.name, 120) || p.name; p.plan = clean(b.plan, 120) || p.plan; p.manual = true; if (p.over) delete p.over.removed; save(); return row(u, p, todayIso());
  }
  function rules() { const s = load(); return { rules: s.rules, codes: s.codes, months: s.months, defaultMonths: s.defaultMonths, soonDays: s.soonDays, bases: BASES }; }
  function setRules(b) {
    const s = load();
    if (Array.isArray(b.rules)) { const out = [], seen = new Set(); for (const r of b.rules.slice(0, 400)) { const c = cleanRule(r); if (c && !seen.has(c.id)) { seen.add(c.id); out.push(c); } } s.rules = out; }
    if (Array.isArray(b.codes)) { const c = [...new Set(b.codes.map(x => clean(x, 8)).filter(x => /^\d{4}$/.test(x)))]; if (!c.length) throw bad("Give at least one four-digit cleaning code."); s.codes = c; for (const p of Object.values(s.patients)) p.checkedAt = 0; }
    if ("months" in b) { if (![12, 18, 24, 36].includes(+b.months)) throw bad("Pick 12, 18, 24 or 36 months."); s.months = +b.months; s.poolAt = 0; }
    if ("defaultMonths" in b) { if (![6, 12].includes(+b.defaultMonths)) throw bad("Pick 6 or 12 months."); s.defaultMonths = +b.defaultMonths; }
    if ("soonDays" in b) { const v = +b.soonDays; if (!Number.isFinite(v) || v < 0 || v > 120) throw bad("Pick 0 to 120 days."); s.soonDays = Math.round(v); }
    save(); return rules();
  }
  function bad(m, status) { const e = new Error(m); e.status = status || 400; e.code = "bad_request"; return e; }
  return { list, rules, setRules, setPatient, add, ruleFor, tick, scanOnce, refreshPool, start, stop, addMonths, SEED };
};
module.exports.addMonths = addMonths;
