// Patients waiting (owner, 08/12/2026): when a patient is marked Present on the calendar, a chair with a count shows in every BDS top bar and the other
// screens chime. The list is shared: dismissing a patient clears them for everyone. It starts empty every day.
// Two ways in: (1) someone marks Present in eMD's calendar shown inside BDS (seen as it is saved, so the person who did it is known and gets no chime);
// (2) today's calendar is read every minute while BDS is open, which also catches Present set in eMD itself (then nobody is "the marker").
"use strict";
const tidy = require("./tidyname");
const fs = require("fs"), path = require("path");
// eMD's word for it is not certain ("Present", "Patient Present", "Arrived"...): anything saying present, arrived or attended, but not "not ..." or "cancelled"
const isPresent = st => { st = String(st || ""); return /present|arrived|attend|\bmet\b/i.test(st) && !/\bnot\b|cancel|declin/i.test(st); };

module.exports = function waiting({ dataDir, today, now } = {}) {
  const FILE = path.join(dataDir, "waiting.json"), clock = now || Date.now;
  const day = today || (() => { const d = new Date(clock()); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); });
  let db = null, rev = 0; const listeners = new Set();
  function load() {
    if (!db) { try { db = JSON.parse(fs.readFileSync(FILE, "utf8")); } catch { db = null; } }
    if (!db || db.day !== day()) db = { day: day(), seen: [], list: [], seeded: false };      // a new day starts empty
    return db;
  }
  function save() { try { fs.writeFileSync(FILE + ".tmp", JSON.stringify(load())); fs.renameSync(FILE + ".tmp", FILE); } catch (e) { console.error("waiting save", e.message); } }
  function changed(added) { rev++; save(); for (const f of listeners) { try { f(rev, added || []); } catch {} } }      // added: the patients just marked Present
  const clean = (v, n) => String(v == null || typeof v === "object" ? "" : v).replace(/[\u0000-\u001f]/g, " ").trim().slice(0, n);
  const entry = (e, by) => ({ id: clean(e.id, 40), unid: /^[0-9A-Fa-f]{32}$/.test(String(e.unid || "")) ? String(e.unid).toUpperCase() : "", name: tidy(clean(e.name, 120)), start: clean(e.start, 30), doctor: clean(e.doctor, 80), at: clock(), by: by || "" });

  /* someone marked an appointment Present (or took it off again) */
  function mark(e, by) {
    const d = load(), id = clean(e && e.id, 40); if (!id) return false;
    const has = d.list.find(x => x.id === id);
    if (!isPresent(e.status)) { if (!has) return false; d.list = d.list.filter(x => x.id !== id); changed(); return true; }
    if (!d.seen.includes(id)) d.seen.push(id); if (d.seen.length > 2000) d.seen.splice(0, d.seen.length - 2000);
    if (has) return false;
    const x = entry({ ...e, id }, by); d.list.push(x); if (d.list.length > 100) d.list.splice(0, d.list.length - 100); changed([x]); return true;
  }
  /* today's calendar as read now: new Presents are added (by nobody); patients no longer Present drop off. The first read of a day only notes who is
     already Present, so opening BDS mid-morning does not chime for everyone who arrived earlier. */
  function sync(events, who) {
    const d = load(), first = !d.seeded, added = [];
    const now = new Map((events || []).filter(e => e && e.id != null).map(e => [String(e.id), e]));
    for (const [id, e] of now) {
      if (!isPresent(e.status)) continue;
      if (d.seen.includes(id)) continue; d.seen.push(id);
      if (!first) { const x = entry({ ...e, id }, who || ""); d.list.push(x); added.push(x); }
    }
    for (const x of d.list) { const e = now.get(x.id); if (!e) continue; if (!x.doctor && e.doctor) x.doctor = clean(e.doctor, 80); if (!x.unid && e.unid) x.unid = String(e.unid).toUpperCase(); if (e.start) x.start = clean(e.start, 30); if (e.name) x.name = clean(e.name, 120); }
    const before = d.list.length; d.list = d.list.filter(x => { const e = now.get(x.id); return !e || isPresent(e.status); });
    d.seeded = true;
    if (added.length || before !== d.list.length) changed(added); else if (first) save();
    return added.length;
  }
  function dismiss(id) { const d = load(), n = d.list.length; d.list = d.list.filter(x => x.id !== String(id)); if (d.list.length !== n) changed(); return { ok: true }; }
  function dismissAll() { const d = load(); if (d.list.length) { d.list = []; changed(); } return { ok: true }; }
  const list = () => load().list.slice();
  function onChange(f) { listeners.add(f); return () => listeners.delete(f); }
  /* the calendar's bubble (New, 1d ... 14d, +2w ..., +2m ... +5m, +6m, +1y, +1.5y ...), the same rule as emdcal/bds-cal.js mark(); h = visits.first() */
  function bubble(day, h) {
    if (!h || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return "";
    if (!h.first || h.first >= day) return "New";
    let last = ""; for (const v of h.visits || []) if (v < day && v > last) last = v; if (!last) return "";
    const [Y, M, D] = day.split("-").map(Number), iso = d => d.getUTCFullYear() + "-" + String(d.getUTCMonth() + 1).padStart(2, "0") + "-" + String(d.getUTCDate()).padStart(2, "0");
    const back = n => { const f = new Date(Date.UTC(Y, M - 1 - n, 1)); f.setUTCDate(Math.min(D, new Date(Date.UTC(f.getUTCFullYear(), f.getUTCMonth() + 1, 0)).getUTCDate())); return iso(f); };
    if (last >= back(2)) { const p = x => { x = x.split("-"); return Date.UTC(+x[0], +x[1] - 1, +x[2]); }, days = Math.round((p(day) - p(last)) / 864e5); return days <= 14 ? days + "d" : "+" + Math.floor(days / 7) + "w"; }
    for (let mo = 3; mo <= 6; mo++) if (last >= back(mo)) return "+" + (mo - 1) + "m";
    if (last >= back(12)) return "+6m";
    for (let n = 18; n <= 600; n += 6) if (last >= back(n)) return "+" + (n - 6) / 12 + "y";
    return "+50y";
  }
  return { bubble, mark, sync, dismiss, dismissAll, list, onChange, rev: () => rev, isPresent };
};
