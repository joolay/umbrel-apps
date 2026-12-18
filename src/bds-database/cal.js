"use strict";
const tidy = require("./tidyname");
// eMD calendar, read-only. eMD's calendar service (node.e-md.co.za:3011) answers by database path and needs no sign-in:
//   GET /api/doctors/doctorcal/<dbpath>                 -> the doctors
//   GET /api/doctors/calevents/<doctorId>?start=&end=   -> that doctor's appointments (start/end are JavaScript toDateString() values)
// Times come as ISO strings whose clock reads the practice's wall time; a shift in hours can be set in Settings if they ever look off.
const fs = require("fs"), path = require("path");
const HOST = "https://node.e-md.co.za:3011", DBPATH = "emd/dr76/emdd7680a.nsf";
const fail = (status, message) => Object.assign(new Error(message), { status });
module.exports = function makeCal({ dataDir, fetchImpl, notify }) {
  const doFetch = fetchImpl || ((...a) => fetch(...a)), FILE = path.join(dataDir, "emd.json");
  let docs = null, docsAt = 0, last = 0; const cache = new Map(), raw = new Map();   // raw: the last eMD copy of each appointment, kept only so an online booking can be accepted or declined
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
    docs = (Array.isArray(j) ? j : []).filter(d => d && /^[0-9A-Fa-f]{20,40}$/.test(String(d.refunid))).map(d => ({ id: String(d.refunid), name: String(d.dr_namefull || ((d.dr_title || "") + " " + (d.dr_surname || ""))).replace(/\s+/g, " ").trim(), title: String(d.dr_title || "").slice(0, 20), full: String(d.dr_namefull || "").slice(0, 80), slot: Number(d.prefs && d.prefs.dr_time_slot) || 30, remind: String((d.prefs && d.prefs.sms_reminder_val) || ""), noCancelSms: !!(d.prefs && String(d.prefs.disable_cancellation_sms) === "1"), surname: String(d.dr_surname || "").slice(0, 60) })); docsAt = Date.now(); return docs;
  }
  const pad = n => (n < 10 ? "0" : "") + n;
  const wall = (iso, shiftH) => { const d = new Date(new Date(iso).getTime() + shiftH * 3600e3); return isNaN(d) ? "" : d.getUTCFullYear() + "-" + pad(d.getUTCMonth() + 1) + "-" + pad(d.getUTCDate()) + "T" + pad(d.getUTCHours()) + ":" + pad(d.getUTCMinutes()); };
  const flying = new Map();
  async function events(from, to, force) {      // force: skip the 1-minute cache (patients waiting needs it fresh)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) throw fail(400, "Pick a valid date.");
    const a = Date.parse(from + "T00:00:00Z"), b = Date.parse(to + "T00:00:00Z");
    if (!(b >= a) || b - a > 62 * 86400e3) throw fail(400, "Pick a range of up to two months.");
    const key = from + "/" + to, hit = cache.get(key); if (hit && !force && Date.now() - hit.t < 60e3) return hit.v;
    if (flying.has(key)) return flying.get(key);   // the same range asked for twice at once goes to eMD once
    const job = fetchEvents(from, to, a, b, key).finally(() => flying.delete(key)); flying.set(key, job); return job;
  }
  async function fetchEvents(from, to, a, b, key) {
    const c = cfg(), shift = shiftOf(c), out = [];
    for (const d of await doctors()) {
      const s = new Date(a).toDateString(), e = new Date(b + 86400e3).toDateString();      // toDateString() of the UTC dates is how eMD's own calendar asks
      const j = await get(hostOf(c) + "/api/doctors/calevents/" + d.id + "?start=" + encodeURIComponent(s) + "&end=" + encodeURIComponent(e) + "&show_cancelled=false&ts=" + Date.now(), c);
      for (const x of Array.isArray(j) ? j : []) { if (x && x.id != null) raw.set(String(x.id), { x, doc: d.id }); const st = wall(x.start, shift), en = wall(x.end, shift); if (!st) continue;
        const t = (v, n) => String(v == null || typeof v === "object" ? "" : v).replace(/[\u0000-\u001f]/g, " ").trim().slice(0, n), unid = /^[0-9A-Fa-f]{32}$/.test(String(x.pat_refunid || "")) ? String(x.pat_refunid).toUpperCase() : "", ma = x.medical_aid && typeof x.medical_aid === "object" ? x.medical_aid : {};
        out.push({ id: t(x.id, 40), start: st, end: en, title: unid ? tidy(t(x.patient_name || x.title, 120)) : t(x.patient_name || x.title, 120), status: t(x.appointment_status, 40), kind: unid ? "patient" : "booking", unid, doctor: d.name, doctorId: d.id,
          phone: t(x.sms_cell_num, 20), notes: t(x.notes, 500), plan: [t(ma.scheme, 60), t(ma.option, 60)].filter(Boolean).join(" · "), acc: t(x.acc_num, 30), verified: x.MVResponseValid === "1", notified: !!x.sms_unid, online: x.online_booking_ind === "1" || /^pending$/i.test(t(x.appointment_status, 40)), complaint: t(x.complaint, 200), virtual: t(x.type, 4) === "3", dep: t(x.dep_num, 4) !== "00" ? t(x.dep_num, 4) : "", id13: /^\d{13}$/.test(t(x.pat_idnumber, 20)) ? t(x.pat_idnumber, 20) : "" }); }
    }
    out.sort((p, q) => p.start.localeCompare(q.start)); const v = { doctors: docs, events: out.filter(x => x.start.slice(0, 10) >= from && x.start.slice(0, 10) <= to) };
    cache.set(key, { t: Date.now(), v }); if (cache.size > 50) cache.clear(); if (raw.size > 3000) raw.clear(); return v;
  }
  /* counts for the calendar's summary (owner, 07/12/2026): booked patient appointments in a range and how many were Present, Not kept and Cancelled.
     Cancelled ones are asked for too (the calendar itself leaves them out). Online requests still pending or declined are not counted as booked.
     Only numbers leave here: no names or other patient details. */
  const KIND = st => /cancel/i.test(st) ? "cancelled" : /not\s*kept|no.?show|\bdna\b/i.test(st) ? "notKept" : /present|arrived|attend|\bmet\b/i.test(st) ? "present" : "";
  async function counts(from, to) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) throw fail(400, "Pick a valid date.");
    const a = Date.parse(from + "T00:00:00Z"), b = Date.parse(to + "T00:00:00Z");
    if (!(b >= a) || b - a > 62 * 86400e3) throw fail(400, "Pick a range of up to two months.");
    const key = "n:" + from + "/" + to, hit = cache.get(key); if (hit && Date.now() - hit.t < 120e3) return hit.v;
    const c = cfg(), shift = shiftOf(c), n = { from, to, booked: 0, present: 0, notKept: 0, cancelled: 0, pending: 0 }, seen = new Set();
    for (const d of await doctors()) {
      const s = new Date(a).toDateString(), e = new Date(b + 86400e3).toDateString();
      const j = await get(hostOf(c) + "/api/doctors/calevents/" + d.id + "?start=" + encodeURIComponent(s) + "&end=" + encodeURIComponent(e) + "&show_cancelled=true&ts=" + Date.now(), c);
      for (const x of Array.isArray(j) ? j : []) {
        if (!x || x.id == null || seen.has(String(x.id)) || !/^[0-9A-Fa-f]{32}$/.test(String(x.pat_refunid || ""))) continue;   // patients only: not Lunch, Jumuah or blocked time
        const day = wall(x.start, shift).slice(0, 10); if (!day || day < from || day > to) continue; seen.add(String(x.id));
        const st = String(x.appointment_status == null ? "" : x.appointment_status);
        if (/declin/i.test(st)) continue; if (/^pending$/i.test(st)) { n.pending++; continue; }
        n.booked++; const k = KIND(st); if (k) n[k]++;
      }
    }
    cache.set(key, { t: Date.now(), v: n }); if (cache.size > 50) cache.clear(); return n;
  }
  /* the names under which the medical aid verified each patient, from the last year of appointments (MVResponseValid, as on the calendar). Only asked when a name was changed in DS Viewer; kept an hour. */
  const AIDN = { t: 0, v: null, job: null };
  async function aidNames(unid) {
    if (!AIDN.v || Date.now() - AIDN.t > 3600e3) { if (!AIDN.job) AIDN.job = aidRead().then(v => { AIDN.v = v; AIDN.t = Date.now(); }).finally(() => { AIDN.job = null; }); await AIDN.job; } return AIDN.v.get(unid) || [];
  }
  async function aidRead() {
    const c = cfg(), out = new Map(), day = 86400e3, end = Date.now() + 30 * day;
    for (const d of await doctors()) for (let a = Date.now() - 365 * day; a < end; a += 60 * day) {
      const j = await get(hostOf(c) + "/api/doctors/calevents/" + d.id + "?start=" + encodeURIComponent(new Date(a).toDateString()) + "&end=" + encodeURIComponent(new Date(Math.min(end, a + 61 * day)).toDateString()) + "&show_cancelled=true&ts=" + Date.now(), c);
      for (const x of Array.isArray(j) ? j : []) { const u = String(x && x.pat_refunid || "").toUpperCase(), n = String(x && x.patient_name || "").trim().slice(0, 120); if (!n || x.MVResponseValid !== "1" || !/^[0-9A-F]{32}$/.test(u)) continue; const l = out.get(u) || []; if (!l.includes(n)) l.push(n); out.set(u, l); }
    }
    return out;
  }
  /* every patient whose bookings carry this cell number, 10 years back (owner, 08/12/2026: WhatsApp names for patients not booked recently).
     The same search as the calendar's own Appointment Search; it answers per patient with the record ID, name, cell number, ID number (often only its
     date-of-birth part) and every appointment. Kept 6 hours. */
  const MON3 = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"], dmy = d => String(d.getDate()).padStart(2, "0") + " " + MON3[d.getMonth()] + " " + d.getFullYear();
  async function byNumber(num) {
    const local = "0" + String(num || "").replace(/^27/, ""); if (!/^0\d{9}$/.test(local)) return [];
    const key = "p:" + local, hit = cache.get(key); if (hit && Date.now() - hit.t < 6 * 3600e3) return hit.v;
    const c = cfg(), dr = (await doctors())[0]; if (!dr) return [];
    const now = new Date(), from = new Date(now.getFullYear() - 10, now.getMonth(), now.getDate()), to = new Date(now.getFullYear() + 1, now.getMonth(), now.getDate());
    const gap = 500 - (Date.now() - last); if (gap > 0) await new Promise(r => setTimeout(r, gap)); last = Date.now();
    let r; try { r = await doFetch(hostOf(c) + "/api/calendar/patientSearch", { method: "POST", signal: AbortSignal.timeout(20000), headers: { "content-type": "application/json", accept: "application/json", "user-agent": "BDS-Database/1", origin: originOf(c), referer: originOf(c) + "/" }, body: JSON.stringify({ drunid: dr.id, drdb: dbOf(c), searchText: local, startDate: dmy(from), endDate: dmy(to) }) }); }
    catch { throw fail(502, "Could not reach the eMD calendar from the Umbrel."); }
    if (!r.ok) throw fail(502, "The eMD calendar answered " + r.status + ".");
    let j; try { j = await r.json(); } catch { throw fail(502, "The eMD calendar sent something unexpected."); }
    const t = (v, n) => String(v == null || typeof v === "object" ? "" : v).replace(/[\u0000-\u001f]/g, " ").trim().slice(0, n), out = [];
    for (const x of Array.isArray(j) ? j : []) {
      const p = x && x._id && typeof x._id === "object" ? x._id : null, unid = p && String(p.vispatrefunid || "").toUpperCase(); if (!p || !/^[0-9A-F]{32}$/.test(unid)) continue;
      const apps = Array.isArray(x.appcalendardatetime) ? x.appcalendardatetime : []; let lastAt = ""; for (const a of apps) { const d = t(a && a.appcalendardatetime, 20); if (d > lastAt) lastAt = d; }
      out.push({ unid, name: tidy(t(p.vispatname, 120)), cell: t(p.vispatcell, 20), id: t(p.vispatidnum, 20), last: lastAt });
    }
    cache.set(key, { t: Date.now(), v: out }); if (cache.size > 300) cache.clear(); return out;
  }
  // eMD's own calendar calls this after every save: it pushes the calendar service's copy into the practice database. Without it an entry is saved but never reaches eMD.
  async function sync(c) {
    try { await doFetch(hostOf(c) + "/api/posts/sync/" + encodeURIComponent(dbOf(c)), { signal: AbortSignal.timeout(30000), headers: { "user-agent": "BDS-Database/1", origin: originOf(c), referer: originOf(c) + "/" } }); return true; } catch { return false; }
  }
  // Accept or decline an online booking exactly as eMD's own calendar does: the appointment is posted back to eMD's calendar service with the new status and the same SMS to the patient.
  const ord = n => n + (n % 100 >= 11 && n % 100 <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" }[n % 10] || "th")), MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  async function respond(id, action) {
    id = String(id || ""); if (!/^[\w\-]{1,60}$/.test(id)) throw fail(400, "That booking is not valid.");
    if (action !== "accept" && action !== "decline") throw fail(400, "Choose accept or decline.");
    if (!raw.get(id)) {   // BDS has not read this booking from eMD since it started: read the bell's range once
      const day = t => new Date(t).toISOString().slice(0, 10); cache.clear(); await events(day(Date.now() - 86400e3), day(Date.now() + 54 * 86400e3));
    }
    const hit = raw.get(id); if (!hit) throw fail(409, "Reload the calendar first, then try again.");
    const c = cfg(), d = (await doctors()).find(z => z.id === hit.doc) || {};
    // read the appointment fresh from eMD: it must still be a pending online booking (someone may have answered it in eMD already)
    const s = new Date(Date.parse(hit.x.start) - 86400e3), e = new Date(Date.parse(hit.x.start) + 2 * 86400e3);
    const j = await get(hostOf(c) + "/api/doctors/calevents/" + hit.doc + "?start=" + encodeURIComponent(s.toDateString()) + "&end=" + encodeURIComponent(e.toDateString()) + "&show_cancelled=true&ts=" + Date.now(), c);
    const cur = (Array.isArray(j) ? j : []).find(z => z && String(z.id) === id);
    if (!cur || !(cur.online_booking_ind === "1" || /^pending$/i.test(String(cur.appointment_status || ""))) || !/^pending$/i.test(String(cur.appointment_status || ""))) throw fail(409, "This booking was already answered. Reload the calendar.");
    if (String(cur.type) === "3") throw fail(409, "Virtual consult bookings need a conference link: answer them in eMD.");
    if (!/^[\w]{3,40}$/.test(String(cur.form || ""))) throw fail(502, "eMD sent a booking in an unexpected shape.");
    const w = wall(cur.start, shiftOf(c)), when = parseInt(w.slice(8, 10), 10) ? ord(parseInt(w.slice(8, 10), 10)) + " " + MON[parseInt(w.slice(5, 7), 10) - 1] + " " + w.slice(0, 4) + " @ " + w.slice(11, 16) : "",
      who = ((d.title || "") + " " + (d.surname || "")).trim(), word = action === "accept" ? "Accepted" : "Declined",
      sms = action === "accept" ? "Your booking request with " + who + " on " + when + " has been Accepted" : "Your booking request with " + who + " on " + when + " could not be confirmed, please select a different time slot or contact the practice";
    const out = { ...cur, appointment_status: word, onlinebookingind: "1", sms_msg: sms, sms_send_now: true };
    if (action === "accept") out.type = "0"; else out.deleted = new Date().toISOString();
    let r; try { r = await doFetch(hostOf(c) + "/api/posts/calevents/" + encodeURIComponent(dbOf(c)) + "/" + encodeURIComponent(cur.form) + "/" + encodeURIComponent(id), { method: "POST", signal: AbortSignal.timeout(20000), headers: { "content-type": "application/json", "user-agent": "BDS-Database/1", origin: originOf(c), referer: originOf(c) + "/" }, body: JSON.stringify(out) }); } catch { throw fail(502, "Could not reach the eMD calendar from the Umbrel."); }
    if (!r.ok) throw fail(502, "eMD did not accept the answer (" + r.status + "). Nothing was changed here.");
    raw.delete(id); cache.clear(); await sync(c); return { ok: true, status: word };
  }
  // Cancel or move an existing appointment the way eMD's own calendar does: the same entry is posted back (same form and id), cancelled ones marked Cancelled + deleted, moved ones with the new start/end.
  async function fresh(id) {
    id = String(id || ""); if (!/^[\w\-]{1,60}$/.test(id)) throw fail(400, "That appointment is not valid.");
    const hit = raw.get(id); if (!hit) throw fail(409, "Reload the calendar first, then try again.");
    const c = cfg(), d = (await doctors()).find(z => z.id === hit.doc) || {};
    const s = new Date(Date.parse(hit.x.start) - 86400e3), e = new Date(Date.parse(hit.x.start) + 2 * 86400e3);
    const j = await get(hostOf(c) + "/api/doctors/calevents/" + hit.doc + "?start=" + encodeURIComponent(s.toDateString()) + "&end=" + encodeURIComponent(e.toDateString()) + "&show_cancelled=true&ts=" + Date.now(), c);
    const cur = (Array.isArray(j) ? j : []).find(z => z && String(z.id) === id);
    if (!cur) throw fail(409, "This appointment is no longer in eMD. Reload the calendar.");
    if (/^(cancelled|declined)$/i.test(String(cur.appointment_status || "")) || cur.deleted) throw fail(409, "This appointment was already cancelled. Reload the calendar.");
    if (/^pending$/i.test(String(cur.appointment_status || ""))) throw fail(409, "This is an online booking request: accept or decline it instead.");
    if (!/^[\w]{3,40}$/.test(String(cur.form || ""))) throw fail(502, "eMD sent an appointment in an unexpected shape.");
    return { id, cur, c, d };
  }
  async function send(c, cur, id, out) {
    let r; try { r = await doFetch(hostOf(c) + "/api/posts/calevents/" + encodeURIComponent(dbOf(c)) + "/" + encodeURIComponent(cur.form) + "/" + encodeURIComponent(id), { method: "POST", signal: AbortSignal.timeout(20000), headers: { "content-type": "application/json", "user-agent": "BDS-Database/1", origin: originOf(c), referer: originOf(c) + "/" }, body: JSON.stringify(out) }); } catch { throw fail(502, "Could not reach the eMD calendar from the Umbrel."); }
    if (!r.ok) throw fail(502, "eMD did not accept the change (" + r.status + "). Nothing was changed here.");
    raw.delete(id); cache.clear(); await sync(c);
  }
  async function cancel(id, b) {
    const { cur, c, d } = await fresh(id); b = b || {}; id = String(id);
    const w = wall(cur.start, shiftOf(c)), canSms = !!cur.sms_cell_num && !d.noCancelSms && !!b.sms;
    const out = { ...cur, appointment_status: "Cancelled", deleted: new Date().toISOString(), sms_send_now: canSms, sms_msg: canSms ? "Your appointment with doctor " + (d.full || d.name) + " on " + w.slice(0, 10) + " " + w.slice(11, 16) + " was cancelled." : null };
    await send(c, cur, id, out); return { ok: true, texted: canSms };
  }
  // Mark an appointment "Appointment Not Kept" exactly as eMD's own calendar does: the appointment is posted back with that status,
  // the calendar sync runs, and eMD's practice database is told (calendarActions / appointmentNotKept) so its Visit Queue follows.
  async function markMissed(b) {
    b = b || {}; const unid = String(b.unid || "").toUpperCase(), date = String(b.date || ""), time = String(b.time || "");
    if (!/^[0-9A-F]{32}$/.test(unid) || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) throw fail(400, "That appointment could not be identified.");
    const list = (await events(date, date)).events.filter(e => e.unid === unid && e.start.slice(0, 16) === date + "T" + time);
    if (!list.length) throw fail(409, "That appointment was not found in eMD's calendar. Reload the queue.");
    const ev = list.find(e => !/not kept/i.test(e.status)) || list[0]; if (/not kept/i.test(ev.status)) return { ok: true, already: true };
    const { cur, c, d } = await fresh(ev.id), id = String(ev.id);
    if (/^(submitted|cancelled|declined)$/i.test(String(cur.appointment_status || ""))) throw fail(409, "This appointment is already " + String(cur.appointment_status).toLowerCase() + " in eMD.");
    await send(c, cur, id, { ...cur, appointment_status: "Appointment Not Kept" });
    let told = false; if (notify) { try { await notify({ patUnid: unid, drUnid: d.id || ev.doctorId, userName: c.username }); told = true; } catch { told = false; } }
    return { ok: true, told };
  }
  // eMD's own calendar (shown inside BDS) cancelled, deleted or marked missed an appointment itself: tell eMD's practice database the way eMD's page does (calendarActions)
  async function relay(b) {
    b = b || {}; const action = String(b.cmd || ""), pat = String(b.patrefunid || "").toUpperCase(), dr = String(b.doctorrefunid || "").toUpperCase();
    if (!/^(bookingCancelled|bookingDeleted|appointmentNotKept)$/.test(action)) throw fail(400, "That calendar action is not known.");
    if (!/^[0-9A-F]{32}$/.test(pat) || !/^[0-9A-F]{20,40}$/.test(dr)) throw fail(400, "That appointment could not be identified.");
    cache.clear(); if (!notify) return { ok: true, told: false };
    await notify({ patUnid: pat, drUnid: dr, userName: cfg().username, action }); return { ok: true, told: true };
  }
  async function move(id, b) {
    const { cur, c, d } = await fresh(id); b = b || {}; id = String(id);
    const date = String(b.date || ""), time = String(b.time || ""); let mins = Math.round(Number(b.minutes));
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) throw fail(400, "Pick a valid date and time.");
    if (!Number.isFinite(mins)) mins = Math.round((Date.parse(cur.end) - Date.parse(cur.start)) / 60e3);
    if (!Number.isFinite(mins) || mins < 5 || mins > 480) throw fail(400, "The length must be between 5 minutes and 8 hours.");
    const [Y, M, D] = date.split("-").map(Number), [h, mi] = time.split(":").map(Number), a = new Date(Date.UTC(Y, M - 1, D, h, mi) - shiftOf(c) * 3600e3);
    if (isNaN(a) || h > 23 || mi > 59) throw fail(400, "Pick a valid date and time.");
    const z = new Date(a.getTime() + mins * 60e3), h12 = h % 12 || 12, when = ord(D) + " " + MONF[M - 1] + " " + Y + " @ " + h12 + ":" + pad(mi) + ":00 " + (h < 12 ? "AM" : "PM"), canSms = !!cur.sms_cell_num && !!b.sms, why = String(b.reason || "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 60);
    let msg = "Appointment rescheduled with: " + (d.full || d.name) + " on " + when; if (why) msg += ". Reason: " + why; if (msg.length >= 160) msg = msg.slice(0, 160);
    const out = { ...cur, start: a.toISOString(), end: z.toISOString(), sms_send_now: canSms, sms_msg: msg };
    await send(c, cur, id, out); return { ok: true, texted: canSms };
  }
  // A new appointment, saved the way eMD's own calendar saves one: a "VisitNew" entry with id 0, posted to eMD's calendar service. The patient's contact details are read from eMD, never typed here.
  const MONF = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  async function create(b) {
    b = b || {}; const unid = String(b.unid || "").toUpperCase(), date = String(b.date || ""), time = String(b.time || ""), mins = Math.round(Number(b.minutes));
    if (!/^[0-9A-F]{32}$/.test(unid)) throw fail(400, "Pick a patient first.");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) throw fail(400, "Pick a valid date and time.");
    if (!Number.isFinite(mins) || mins < 5 || mins > 480) throw fail(400, "The length must be between 5 minutes and 8 hours.");
    const c = cfg(), shift = shiftOf(c), d = (await doctors()).find(z => z.id === String(b.doctorId || ""));
    if (!d) throw fail(400, "Pick a doctor.");
    const pat = await get(hostOf(c) + "/api/doctors/patcall/" + encodeURIComponent(dbOf(c)) + "/" + unid, c);
    if (!pat || String(pat.patunid || "").toUpperCase() !== unid) throw fail(404, "eMD could not find that patient.");
    const [Y, M, D] = date.split("-").map(Number), [h, mi] = time.split(":").map(Number), a = new Date(Date.UTC(Y, M - 1, D, h, mi) - shift * 3600e3);
    if (isNaN(a) || h > 23 || mi > 59) throw fail(400, "Pick a valid date and time.");
    const z = new Date(a.getTime() + mins * 60e3), t = (v, n) => String(v == null || typeof v === "object" ? "" : v).replace(/[\u0000-\u001f]/g, " ").trim().slice(0, n);
    const h12 = h % 12 || 12, when = ord(D) + " " + MONF[M - 1] + " " + Y + " @ " + h12 + ":" + pad(mi) + ":00 " + (h < 12 ? "AM" : "PM"), first = t(pat.firstname, 60), last = t(pat.lastname, 60), complaint = t(b.complaint, 200);
    const out = { id: 0, form: "VisitNew", type: "0", title: "Appointment", calendarentry: "1", cal_online_ind: "1", deleted: "", appointment_status: "Accepted", entry_type: 0, start: a.toISOString(), end: z.toISOString(),
      dr_name: d.full || d.name, doctor_refunid: d.id, dr_id: "", pat_refunid: unid, patient_name: (first + " " + last).trim(), patient_firstname: first, patient_lastname: last, patient_lastfirst: last + ", " + first, patient_email: t(pat.patemail, 120), sms_cell_num: t(pat.cell_num, 20), dep_num: t(pat.patdepnum, 4),
      complaint, notes: complaint, location: "Consultation Room", sms: false, sms_schedule: "days", sms_reminder_val: d.remind || "", sms_send_now: !!b.sms, sms_msg: "Reminder for your appointment with Dr. " + (d.full || d.name) + " on " + when, email_send_now_calendar: false, recurring: false, onlinebookingind: "", onlinebooking_virtual_ind: "" };
    let r; try { r = await doFetch(hostOf(c) + "/api/posts/calevents/" + encodeURIComponent(dbOf(c)) + "/VisitNew/0", { method: "POST", signal: AbortSignal.timeout(20000), headers: { "content-type": "application/json", "user-agent": "BDS-Database/1", origin: originOf(c), referer: originOf(c) + "/" }, body: JSON.stringify(out) }); } catch { throw fail(502, "Could not reach the eMD calendar from the Umbrel."); }
    if (!r.ok) throw fail(502, "eMD did not accept the appointment (" + r.status + "). Nothing was saved.");
    cache.clear(); await sync(c); return { ok: true, name: out.patient_name };
  }
  // first name and surname as eMD keeps them (the calendar itself only gives the whole name); used once for a patient who is added to DS Viewer
  async function person(unid) {
    const c = cfg(); if (!/^[0-9A-F]{32}$/.test(unid)) return null; const p = await get(hostOf(c) + "/api/doctors/patcall/" + encodeURIComponent(dbOf(c)) + "/" + unid, c), t = v => String(v == null || typeof v === "object" ? "" : v).replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 60);
    return p && String(p.patunid || "").toUpperCase() === unid ? { first: t(p.firstname), last: t(p.lastname), dep: t(p.patdepnum).slice(0, 4) } : null;
  }
  const doctorLabel = id => { for (const v of raw.values()) if (v.doc === id && v.x.dr_name && v.x.visdrtype) return String(v.x.dr_name) + " : " + String(v.x.visdrtype); return ""; };
  const config = () => { const c = cfg(); return { host: hostOf(c), db: dbOf(c), origin: originOf(c) }; };
  async function ping() { const c = cfg(); await get(hostOf(c) + "/api/doctors/doctorcal/" + encodeURIComponent(dbOf(c)), c); return true; }   // is eMD's calendar service answering? (the green dot)
  const wallOf = iso => wall(iso, shiftOf(cfg()));      // eMD's UTC time as the practice's clock time ("YYYY-MM-DDTHH:MM")
  return { aidNames, person, wallOf, ping, events, counts, byNumber, doctors, respond, create, cancel, move, markMissed, relay, config, doctorLabel };
};
