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
const bad = (m, status) => Object.assign(new Error(m), { status: status || 400 });
const clean = (s, n) => String(s == null ? "" : s).replace(/[\u0000-\u001f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
const addMonths = (d, n) => { const [y, m, dd] = d.split("-").map(Number), t = new Date(Date.UTC(y, m - 1 + n, 1)), last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate(); return new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), Math.min(dd, last))).toISOString().slice(0, 10); };
const daysBetween = (a, b) => Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86400e3);
const PRIVATE = /^$|private|cash|self.?pay|no medical|none/i;

module.exports = function makeRecall({ dataDir, cal, visits, wa, today, now, gap, log }) {
  const FILE = path.join(dataDir || ".", "recall.json"), nowMs = now || Date.now, GAP = gap == null ? 3000 : gap, say = log || (() => {});
  const todayIso = today || (() => (cal && cal.wallOf ? cal.wallOf(new Date(nowMs()).toISOString()) : new Date(nowMs()).toISOString()).slice(0, 10));
  let st = null, timer = null, scanning = false, dirty = false;

  function load() {
    if (st) return st;
    let j = {}; try { j = JSON.parse(fs.readFileSync(FILE, "utf8")) || {}; } catch { /* first run */ }
    st = { codes: Array.isArray(j.codes) && j.codes.length ? j.codes.map(c => clean(c, 8)).filter(Boolean) : ["8159", "8155"], months: [12, 18, 24, 36].includes(+j.months) ? +j.months : 24, defaultMonths: [6, 12].includes(+j.defaultMonths) ? +j.defaultMonths : 6, soonDays: Number.isFinite(+j.soonDays) ? Math.min(120, Math.max(0, +j.soonDays)) : 30,
      rules: Array.isArray(j.rules) ? j.rules.map(cleanRule).filter(Boolean) : [], seeded: Array.isArray(j.seeded) ? j.seeded : [], patients: j.patients && typeof j.patients === "object" ? j.patients : {}, msg: cleanMsg(j.msg), book: cleanBook(j.book), poolAt: +j.poolAt || 0, scanAt: +j.scanAt || 0 };
    for (const r of SEED) if (!st.seeded.includes(r.id)) { st.seeded.push(r.id); if (!st.rules.some(x => x.id === r.id)) st.rules.push({ ...r }); }
    for (const n of NAMES) { const id = "n-" + n.toLowerCase().replace(/[^a-z0-9]+/g, "-"); if (!st.seeded.includes(id)) { st.seeded.push(id); if (!st.rules.some(x => x.scheme.toLowerCase() === n.toLowerCase())) st.rules.push({ id, scheme: n, option: "", months: 6, basis: "unknown", note: "Not checked yet: 6 months until someone sets this scheme.", source: "" }); } }
    return st;
  }
  const DEFAULT_INTRO = "Hi {first}, this is {practice}. {since} Would you like to book your check-up and clean?";
  function cleanMsg(m) { m = m && typeof m === "object" ? m : {}; return { practice: clean(m.practice, 80) || "Berea Dental Studio", intro: String(m.intro || "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").slice(0, 600) || DEFAULT_INTRO }; }
  const hhmm = v => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(v || "")) ? String(v) : "";
  function cleanBook(b) {
    b = b && typeof b === "object" ? b : {}; const days = Array.isArray(b.days) ? [...new Set(b.days.map(Number).filter(d => d >= 0 && d <= 6))] : [1, 2, 3, 4, 5];
    return { doctorId: clean(b.doctorId, 60), days: days.length ? days : [1, 2, 3, 4, 5], from: hhmm(b.from) || "08:00", to: hhmm(b.to) || "17:00", lunchFrom: hhmm(b.lunchFrom) || "13:00", lunchTo: hhmm(b.lunchTo) || "14:00", length: [30, 45, 60, 90].includes(+b.length) ? +b.length : 60, horizon: Math.min(42, Math.max(7, Math.round(+b.horizon) || 21)), options: Math.min(5, Math.max(1, Math.round(+b.options) || 3)), lead: Math.min(14, Math.max(0, Number.isFinite(+b.lead) && b.lead !== undefined && b.lead !== "" ? Math.round(+b.lead) : 2)) };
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
    out.next = p.next || ""; if (p.sent) out.sent = sentView(p);
    if (!p.checkedAt) { out.state = "pending"; return out; }
    out.due = p.lastClean ? addMonths(p.lastClean, months) : (p.lastVisit || t);
    const d = daysBetween(t, out.due); out.state = !p.lastClean ? "never" : d < 0 ? "overdue" : d <= s.soonDays ? "soon" : "ok"; out.days = d;
    if (out.snoozeUntil && out.snoozeUntil > t) out.state = "snoozed";
    return out;
  }
  function sentView(p) {
    const x = p.sent, i = wa && wa.msgInfo ? wa.msgInfo(x.phone, x.id) : null, v = { at: x.at, phone: x.phone, read: !!(i && i.ra) || !!x.read, readAt: (i && i.ra) || x.read || 0, delivered: !!(i && i.da), failed: !!(i && i.st === 0), replied: !!x.replied, reply: x.reply || "", optOut: !!x.optOut };
    if (x.choice) v.choice = x.choice; if (x.booked) v.booked = x.booked; if (x.slots && x.slots.length && !x.choice) v.offered = x.slots.length; return v;
  }
  function list() {
    const s = load(), t = todayIso(), rows = []; let pending = 0; syncReplies();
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
    for (const p of Object.values(s.patients)) delete p.next;      // who already has a future booking (so "made a booking" is true however it was made)
    try { const fut = await cal.events(t, addDays(t, 60), false); for (const e of (fut && fut.events) || []) { if (!e.unid || SKIP.test(e.status || "") || e.start.slice(0, 10) < t) continue; const p = s.patients[e.unid]; if (p && (!p.next || e.start.slice(0, 10) < p.next)) p.next = e.start.slice(0, 10); } } catch (e) { say("recall future: " + e.message); }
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
    try { const s = load(); syncReplies(); if (nowMs() - s.poolAt > 6 * 3600e3) await refreshPool(); await scanOnce(); s.scanAt = nowMs(); if (dirty) save(); } catch (e) { say("recall: " + e.message); } finally { scanning = false; }
  }
  function start(ok) { if (timer) return; timer = setInterval(() => { if (!ok || ok()) tick(); }, GAP); if (timer.unref) timer.unref(); }
  function stop() { if (timer) clearInterval(timer); timer = null; }


  // ---- the reminder (owner, 18/12/2026): a personal WhatsApp with the free one-hour times in the diary, previewed and edited before it is sent.
  // The patient answers with a number (a plain reply, which works on every phone and is read back reliably); a person then confirms the booking with one tap.
  const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const label = (d, t) => { const [y, m, dd] = d.split("-").map(Number); return DAYS[new Date(Date.UTC(y, m - 1, dd)).getUTCDay()] + " " + dd + " " + MON[m - 1] + " at " + t; };
  const mins = t => +t.slice(0, 2) * 60 + +t.slice(3, 5), hm = n => ("0" + Math.floor(n / 60)).slice(-2) + ":" + ("0" + (n % 60)).slice(-2);
  const GONE = /cancel|declin|not\s*kept|no.?show|\bdna\b/i;
  async function busyOf(doctorId, from, to) {
    const out = []; for (let a = from; a <= to; a = addDays(a, 60)) { const b = addDays(a, 59) < to ? addDays(a, 59) : to; const ev = await cal.events(a, b, true); for (const e of (ev && ev.events) || []) if (e.doctorId === doctorId && !GONE.test(e.status || "")) out.push([e.start, e.end || e.start]); }
    return out;
  }
  const overlaps = (busy, date, a, b) => busy.some(([x, y]) => { const d0 = x.slice(0, 10); if (d0 > date || (y.slice(0, 10) < date)) return false; const xs = d0 < date ? 0 : mins(x.slice(11, 16)), ys = y.slice(0, 10) > date ? 1440 : mins(y.slice(11, 16)) || xs + 1; return xs < b && ys > a; });
  function heldBy(except) { const h = new Set(), t = nowMs(); for (const [u, p] of Object.entries(load().patients)) if (u !== except && p.sent && !p.sent.booked && t - p.sent.at < 4 * 86400e3) for (const x of p.sent.slots || []) h.add(x.date + " " + x.time); return h; }
  async function freeSlots(unid, want) {
    const b = load().book; if (!b.doctorId) throw bad("Choose the doctor for recall bookings first (Recall > Medical aid rules > Booking).");
    const t = todayIso(), from = addDays(t, b.lead), to = addDays(t, b.horizon), busy = await busyOf(b.doctorId, from, to), held = heldBy(unid), out = [], len = b.length, lf = mins(b.lunchFrom), lt = mins(b.lunchTo);
    for (let d = from; d <= to; d = addDays(d, 1)) { const dow = new Date(d + "T00:00:00Z").getUTCDay(); if (!b.days.includes(dow)) continue;
      for (let a = mins(b.from); a + len <= mins(b.to); a += len) { if (a < lt && a + len > lf) continue; const time = hm(a); if (held.has(d + " " + time) || overlaps(busy, d, a, a + len)) continue; out.push({ date: d, time, label: label(d, time) }); } }
    const days = [...new Set(out.map(x => x.date))], pick = [];      // spread over different days first, so the patient is not offered five times on one afternoon
    for (let round = 0; pick.length < want && round < 6; round++) for (const d of days) { const x = out.filter(y => y.date === d)[round]; if (x && pick.length < want) pick.push(x); }
    return pick.sort((p, q) => (p.date + p.time).localeCompare(q.date + q.time));
  }
  function firstName(n) { const w = String(n || "").trim().split(/\s+/); return w[0] ? w[0].charAt(0).toUpperCase() + w[0].slice(1) : "there"; }
  function buildText(p, intro, slots) {
    const s = load(), t = todayIso(), months = p.lastClean ? Math.max(1, Math.round(daysBetween(p.lastClean, t) / 30.4)) : 0, due = [6, 12].includes(+(p.over || {}).months) ? +p.over.months : ruleFor(p.plan).months;
    const since = p.lastClean ? "It has been " + months + " months since your last teeth cleaning (" + rcDate(p.lastClean) + "), so you are due for your " + due + "-month check-up and clean." : "We do not have a recent teeth cleaning on record for you, so you are due for a check-up and clean.";
    let text = String(intro || s.msg.intro).replace(/\{first\}/g, firstName(p.name)).replace(/\{practice\}/g, s.msg.practice).replace(/\{since\}/g, since).replace(/\{last\}/g, p.lastClean ? rcDate(p.lastClean) : "").replace(/\{months\}/g, String(months)).trim();
    text += slots.length ? "\n\nThese times are free:\n" + slots.map((x, i) => (i + 1) + ") " + label(x.date, x.time)).join("\n") + "\n\nReply with the number that suits you (for example 1), or tell us another time that works." : "\n\nReply to this message and we will find a time that suits you.";
    return text + " Reply NO if you would rather not get reminders.";
  }
  const rcDate = i => i.slice(8, 10) + "/" + i.slice(5, 7) + "/" + i.slice(0, 4);
  function phoneFor(unid, p) { const raw = p.phone || (wa && wa.phoneOf ? wa.phoneOf(unid) : ""); if (!raw) throw bad("There is no cell number for this patient yet. Add it in eMD or open their WhatsApp tab first."); try { return wa.normalise(raw); } catch (e) { throw bad("The cell number on file does not look right: " + raw); } }
  async function prepare(unid, b) {
    const u = String(unid || "").toUpperCase(), p = load().patients[u]; if (!p) throw bad("That patient is not on the recall list.", 404);
    const phone = phoneFor(u, p), cfg = load(), free = await freeSlots(u, 12);
    let chosen; if (Array.isArray(b && b.slots)) { chosen = b.slots.slice(0, 5).map(x => free.find(f => f.date === String(x.date) && f.time === String(x.time))); if (chosen.some(x => !x)) throw bad("One of those times is no longer free. Look at the preview again."); } else { const pick = await freeSlots(u, cfg.book.options); chosen = pick.map(x => free.find(f => f.date === x.date && f.time === x.time) || x); }
    const intro = b && typeof b.intro === "string" && b.intro.trim() ? b.intro.slice(0, 600) : cfg.msg.intro;
    return { unid: u, p, phone, free, chosen, intro, text: buildText(p, intro, chosen) };
  }
  async function preview(unid, b) { const r = await prepare(unid, b); return { unid: r.unid, name: r.p.name, phone: r.phone, intro: r.intro, text: r.text, free: r.free, chosen: r.chosen.map(x => ({ date: x.date, time: x.time })) }; }
  async function sendReminder(unid, b, user) {
    if (!wa) throw bad("WhatsApp is not available here."); if (!(b && b.confirm === true)) throw bad("Look at the preview and confirm it first.");
    const r = await prepare(unid, b); if (b && typeof b.text === "string" && b.text.trim()) r.text = b.text.replace(/\r\n/g, "\n").trim().slice(0, 1500); const res = await wa.sendText(r.phone, r.text, user, r.unid, false), id = res && res.message && res.message.id;
    r.p.sent = { at: nowMs(), id: String(id || ""), phone: res.phone || r.phone, slots: r.chosen.map(x => ({ date: x.date, time: x.time })), doctorId: load().book.doctorId, text: r.text, by: user && user.id || "" };
    const o = r.p.over = r.p.over || {}; o.contacted = todayIso(); save(); return row(r.unid, r.p, todayIso());
  }
  // what a patient wrote back: a number chooses one of the offered times, NO takes them off the list
  function syncReplies(only) {
    if (!wa || !wa.repliesAfter) return; let ch = false;
    for (const p of Object.values(load().patients)) { const x = p.sent; if (!x || x.booked || x.optOut || (only && x.phone !== only)) continue;
      const rs = wa.repliesAfter(x.phone, x.at); if (!rs.length) continue; const last = rs[rs.length - 1];
      if (x.replyId === last.id) continue; x.replyId = last.id; x.replied = true; x.reply = last.t; x.read = x.read || last.at; ch = true;
      if (/^\s*(no|stop|unsubscribe)\b/i.test(last.t)) { x.optOut = true; p.over = p.over || {}; p.over.removed = true; p.over.note = "Asked not to get reminders (" + rcDate(todayIso()) + ")"; continue; }
      const nums = [...new Set([...String(last.t).matchAll(/(?<![\d:.\/-])([1-9])(?![\d:.\/-]|\s*(?:am|pm|h\b|st\b|nd\b|rd\b|th\b|o.?clock))/gi)].map(q => +q[1]))], m = nums.length === 1 ? [0, nums[0]] : null; if (m && m[1] <= (x.slots || []).length) { const sl = x.slots[+m[1] - 1]; x.choice = { n: +m[1], date: sl.date, time: sl.time, at: last.at }; }
    }
    if (ch) save();
  }
  async function bookChoice(unid, user) {
    const u = String(unid || "").toUpperCase(), p = load().patients[u], x = p && p.sent; if (!x || !x.choice) throw bad("The patient has not chosen a time yet.", 409); if (x.booked) return row(u, p, todayIso());
    const b = load().book, c = x.choice, busy = await busyOf(x.doctorId || b.doctorId, c.date, c.date);
    if (overlaps(busy, c.date, mins(c.time), mins(c.time) + b.length)) throw bad("That time has since been taken in the diary. Send the patient new times.", 409);
    await cal.create({ unid: u, date: c.date, time: c.time, minutes: b.length, doctorId: x.doctorId || b.doctorId, complaint: "Teeth cleaning" });
    x.booked = { date: c.date, time: c.time, at: nowMs() }; save();
    try { await wa.sendText(x.phone, "Confirmed: your check-up and clean at " + load().msg.practice + " is booked for " + label(c.date, c.time) + ". Reply here if you need to change it.", user, u, false); } catch (e) { x.booked.noText = true; save(); say("recall confirm text: " + e.message); }
    return row(u, p, todayIso());
  }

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
  function rules() { const s = load(); return { msg: s.msg, book: s.book, doctors: [], rules: s.rules, codes: s.codes, months: s.months, defaultMonths: s.defaultMonths, soonDays: s.soonDays, bases: BASES }; }
  function setRules(b) {
    const s = load();
    if (Array.isArray(b.rules)) { const out = [], seen = new Set(); for (const r of b.rules.slice(0, 400)) { const c = cleanRule(r); if (c && !seen.has(c.id)) { seen.add(c.id); out.push(c); } } s.rules = out; }
    if (Array.isArray(b.codes)) { const c = [...new Set(b.codes.map(x => clean(x, 8)).filter(x => /^\d{4}$/.test(x)))]; if (!c.length) throw bad("Give at least one four-digit cleaning code."); s.codes = c; for (const p of Object.values(s.patients)) p.checkedAt = 0; }
    if ("months" in b) { if (![12, 18, 24, 36].includes(+b.months)) throw bad("Pick 12, 18, 24 or 36 months."); s.months = +b.months; s.poolAt = 0; }
    if ("defaultMonths" in b) { if (![6, 12].includes(+b.defaultMonths)) throw bad("Pick 6 or 12 months."); s.defaultMonths = +b.defaultMonths; }
    if ("soonDays" in b) { const v = +b.soonDays; if (!Number.isFinite(v) || v < 0 || v > 120) throw bad("Pick 0 to 120 days."); s.soonDays = Math.round(v); }
    if (b.msg && typeof b.msg === "object") s.msg = cleanMsg({ ...s.msg, ...b.msg });
    if (b.book && typeof b.book === "object") { const nb = cleanBook({ ...s.book, ...b.book }); if (nb.from >= nb.to) throw bad("Opening time must be before closing time."); s.book = nb; }
    save(); return rules();
  }
  function bad(m, status) { const e = new Error(m); e.status = status || 400; e.code = "bad_request"; return e; }
  return { list, rules, setRules, setPatient, add, ruleFor, preview, sendReminder, bookChoice, syncReplies, freeSlots, tick, scanOnce, refreshPool, start, stop, addMonths, SEED };
};
module.exports.addMonths = addMonths;
