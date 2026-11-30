"use strict";
// eMD calendar, read-only. eMD's calendar service (node.e-md.co.za:3011) answers by database path and needs no sign-in:
//   GET /api/doctors/doctorcal/<dbpath>                 -> the doctors
//   GET /api/doctors/calevents/<doctorId>?start=&end=   -> that doctor's appointments (start/end are JavaScript toDateString() values)
// Times come as ISO strings whose clock reads the practice's wall time; a shift in hours can be set in Settings if they ever look off.
const fs = require("fs"), path = require("path");
const HOST = "https://node.e-md.co.za:3011", DBPATH = "emd/dr76/emdd7680a.nsf";
const fail = (status, message) => Object.assign(new Error(message), { status });
module.exports = function makeCal({ dataDir, fetchImpl }) {
  const doFetch = fetchImpl || ((...a) => fetch(...a)), FILE = path.join(dataDir, "emd.json");
  let docs = null, docsAt = 0, last = 0; const cache = new Map();
  const cfg = () => { try { return JSON.parse(fs.readFileSync(FILE, "utf8")); } catch { return {}; } };
  const hostOf = c => (/^https:\/\/node\.e-md\.co\.za(:\d+)?$/.test(c.calHost || "") ? c.calHost : HOST), dbOf = c => (/^[\w\/.\-]{3,80}$/.test(c.calDb || "") ? c.calDb : DBPATH);
  const shiftOf = c => { const n = c.calShift === undefined || c.calShift === "" ? 2 : Number(c.calShift); return Number.isFinite(n) && Math.abs(n) <= 12 ? n : 2; };   // eMD sends UTC clock times; South Africa is UTC+2 all year
  const originOf = c => { try { const u = new URL(c.base || ""); return u.protocol === "https:" || u.protocol === "http:" ? u.origin : "https://emdmix001.e-md.co.za"; } catch { return "https://emdmix001.e-md.co.za"; } };
  async function get(url, c) {
    const gap = 500 - (Date.now() - last); if (gap > 0) await new Promise(r => setTimeout(r, gap)); last = Date.now();
    let r; try { r = await doFetch(url, { signal: AbortSignal.timeout(20000), headers: { "user-agent": "BDS-Database/1", origin: originOf(c || {}), referer: originOf(c || {}) + "/" } }); } catch { throw fail(502, "Could not reach the eMD calendar from the Umbrel."); }
    if (!r.ok) throw fail(502, "The eMD calendar answered " + r.status + ".");
    try { return await r.json(); } catch { throw fail(502, "The eMD calendar sent something unexpected."); }
  }
  async function doctors() {
    if (docs && Date.now() - docsAt < 600e3) return docs; const c = cfg();
    const j = await get(hostOf(c) + "/api/doctors/doctorcal/" + encodeURIComponent(dbOf(c)), c);
    docs = (Array.isArray(j) ? j : []).filter(d => d && /^[0-9A-Fa-f]{20,40}$/.test(String(d.refunid))).map(d => ({ id: String(d.refunid), name: String(d.dr_namefull || ((d.dr_title || "") + " " + (d.dr_surname || ""))).replace(/\s+/g, " ").trim() })); docsAt = Date.now(); return docs;
  }
  const pad = n => (n < 10 ? "0" : "") + n;
  const wall = (iso, shiftH) => { const d = new Date(new Date(iso).getTime() + shiftH * 3600e3); return isNaN(d) ? "" : d.getUTCFullYear() + "-" + pad(d.getUTCMonth() + 1) + "-" + pad(d.getUTCDate()) + "T" + pad(d.getUTCHours()) + ":" + pad(d.getUTCMinutes()); };
  async function events(from, to) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) throw fail(400, "Pick a valid date.");
    const a = Date.parse(from + "T00:00:00Z"), b = Date.parse(to + "T00:00:00Z");
    if (!(b >= a) || b - a > 62 * 86400e3) throw fail(400, "Pick a range of up to two months.");
    const key = from + "/" + to, hit = cache.get(key); if (hit && Date.now() - hit.t < 30e3) return hit.v;
    const c = cfg(), shift = shiftOf(c), out = [];
    for (const d of await doctors()) {
      const s = new Date(a).toDateString(), e = new Date(b + 86400e3).toDateString();      // toDateString() of the UTC dates is how eMD's own calendar asks
      const j = await get(hostOf(c) + "/api/doctors/calevents/" + d.id + "?start=" + encodeURIComponent(s) + "&end=" + encodeURIComponent(e) + "&show_cancelled=false&ts=" + Date.now(), c);
      for (const x of Array.isArray(j) ? j : []) { const st = wall(x.start, shift), en = wall(x.end, shift); if (!st) continue;
        const t = (v, n) => String(v == null || typeof v === "object" ? "" : v).replace(/[\u0000-\u001f]/g, " ").trim().slice(0, n), unid = /^[0-9A-Fa-f]{32}$/.test(String(x.pat_refunid || "")) ? String(x.pat_refunid).toUpperCase() : "", ma = x.medical_aid && typeof x.medical_aid === "object" ? x.medical_aid : {};
        out.push({ id: t(x.id, 40), start: st, end: en, title: t(x.patient_name || x.title, 120), status: t(x.appointment_status, 40), kind: unid ? "patient" : "booking", unid, doctor: d.name, doctorId: d.id,
          phone: t(x.sms_cell_num, 20), notes: t(x.notes, 500), plan: [t(ma.scheme, 60), t(ma.option, 60)].filter(Boolean).join(" · "), acc: t(x.acc_num, 30), verified: x.MVResponseValid === "1", visit: x.form === "VisitNew" ? "New visit" : x.form === "VisitRecon" ? "Recon visit" : "", dep: t(x.dep_num, 4) !== "00" ? t(x.dep_num, 4) : "", id13: /^\d{13}$/.test(t(x.pat_idnumber, 20)) ? t(x.pat_idnumber, 20) : "" }); }
    }
    out.sort((p, q) => p.start.localeCompare(q.start)); const v = { doctors: docs, events: out.filter(x => x.start.slice(0, 10) >= from && x.start.slice(0, 10) <= to) };
    cache.set(key, { t: Date.now(), v }); if (cache.size > 50) cache.clear(); return v;
  }
  return { events, doctors };
};
