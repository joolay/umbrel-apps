"use strict";
// When eMD is down BDS keeps working from a saved copy and remembers the appointment changes made meanwhile.
//  - health: a light check of eMD's calendar service every 60 s (the green dot on the eMD icon in the top bar)
//  - saved copy (<data>/offline/cache.json), refreshed every 5 minutes (30 overnight) while eMD is up: the calendar (7 days back, 55 days ahead), the next 10 booked
//    patients, and eMD's own "Top 10 last created / modified" patients list
//  - queue (<data>/offline/queue.json): cancel, move, "not kept", answering an online booking, and booking an appointment for a patient eMD already has.
//    Each change is shown on the saved copy as "waiting to sync" and is sent when eMD is back. If the appointment was changed in eMD in the meantime
//    (its time or status is not what it was when the change was made) nothing is overwritten: the change waits in a "needs a look" list for a person to decide.
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const pad = n => (n < 10 ? "0" : "") + n;
const wallNow = () => { const d = new Date(Date.now() + 2 * 3600e3); return d.getUTCFullYear() + "-" + pad(d.getUTCMonth() + 1) + "-" + pad(d.getUTCDate()) + "T" + pad(d.getUTCHours()) + ":" + pad(d.getUTCMinutes()); };
const isoDay = ms => { const d = new Date(ms + 2 * 3600e3); return d.getUTCFullYear() + "-" + pad(d.getUTCMonth() + 1) + "-" + pad(d.getUTCDate()); };
const addMin = (w, m) => { const t = Date.parse(w.slice(0, 16) + ":00Z") + m * 60e3, d = new Date(t); return d.getUTCFullYear() + "-" + pad(d.getUTCMonth() + 1) + "-" + pad(d.getUTCDate()) + "T" + pad(d.getUTCHours()) + ":" + pad(d.getUTCMinutes()) + ":00"; };
const minsBetween = (a, b) => Math.round((Date.parse(String(b).slice(0, 16) + ":00Z") - Date.parse(String(a).slice(0, 16) + ":00Z")) / 60e3);

module.exports = function makeOffline({ dataDir, cal, emd, every }) {
  const DIR = path.join(dataDir, "offline"), CACHE = path.join(DIR, "cache.json"), QUEUE = path.join(DIR, "queue.json");
  const rj = (f, d) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return d; } };
  const wj = (f, v) => { fs.mkdirSync(DIR, { recursive: true }); const t = f + ".tmp"; fs.writeFileSync(t, JSON.stringify(v)); fs.renameSync(t, f); };
  let st = { up: null, since: Date.now(), lastOk: 0, lastErr: "" }, cache = rj(CACHE, { at: 0, doctors: [], events: [], from: "", to: "", upcoming: [], top: [], topAt: 0 }), queue = rj(QUEUE, []), busy = false, timer = null;
  if (!Array.isArray(queue)) queue = [];
  const saveQ = () => wj(QUEUE, queue);

  function mark(ok, err) {
    if (ok) { st.lastOk = Date.now(); st.lastErr = ""; if (st.up !== true) { st.up = true; st.since = Date.now(); } }
    else { st.lastErr = String(err || "eMD did not answer."); if (st.up !== false) { st.up = false; st.since = Date.now(); } }
  }
  const isDown = () => st.up === false;
  const count = s => queue.filter(q => q.state === s).length;
  const state = () => ({ up: st.up, since: st.since, lastOk: st.lastOk, lastErr: st.lastErr, cachedAt: cache.at, queued: count("queued"), review: count("review"), failed: count("failed") });

  // how old the saved copy may get: 5 minutes in working hours (06:00 to 19:00 here), 30 minutes overnight
  const refreshEvery = () => { const h = +wallNow().slice(11, 13); return h >= 6 && h < 19 ? 300e3 : 1800e3; };
  async function refresh() {
    const from = isoDay(Date.now() - 7 * 86400e3), to = isoDay(Date.now() + 55 * 86400e3), j = await cal.events(from, to);
    const now = wallNow(), up = j.events.filter(e => e.kind === "patient" && e.start >= now && !/cancel|declin|not kept/i.test(e.status || "")).slice(0, 10)
      .map(e => ({ id: e.id, start: e.start, end: e.end, name: e.title, unid: e.unid, plan: e.plan, acc: e.acc, phone: e.phone, notes: e.notes, doctor: e.doctor }));
    dirty = false; cache = { ...cache, at: Date.now(), doctors: j.doctors || [], events: j.events, from, to, upcoming: up };
    try { if (Date.now() - (cache.topAt || 0) > 1800e3) { const t = await emd.top(); if (t && t.length) { cache.top = t; cache.topAt = Date.now(); } } } catch { /* eMD's patient list is not essential */ }
    wj(CACHE, cache);
  }

  // the saved calendar with the waiting changes shown on it
  function overlay(events) {
    const out = events.map(e => ({ ...e }));
    for (const q of queue) {
      if (q.state !== "queued" && q.state !== "review") continue; const b = q.body || {}, e = out.find(x => String(x.id) === String(b.id));
      if (q.kind === "cancel" && e) { e.status = "Cancelled"; e.pending = true; }
      else if (q.kind === "booking" && e) { e.status = b.action === "accept" ? "Accepted" : "Declined"; e.pending = true; }
      else if (q.kind === "notkept") { const x = out.find(z => z.unid === String(b.unid || "").toUpperCase() && z.start.slice(0, 16) === b.date + "T" + b.time); if (x) { x.status = "Appointment Not Kept"; x.pending = true; } }
      else if (q.kind === "move" && e) { const dur = Math.round(Number(b.minutes)) || minsBetween(e.start, e.end) || 30; e.start = b.date + "T" + b.time + ":00"; e.end = addMin(e.start, dur); e.pending = true; }
      else if (q.kind === "create") { const mins = Math.round(Number(b.minutes)) || 30, d = (cache.doctors || []).find(z => z.id === String(b.doctorId || "")) || {}; out.push({ id: "q-" + q.id, start: b.date + "T" + b.time + ":00", end: addMin(b.date + "T" + b.time, mins), title: q.label || "New appointment", status: "Accepted", kind: "patient", unid: String(b.unid || "").toUpperCase(), doctor: d.name || "", doctorId: String(b.doctorId || ""), phone: "", notes: "", plan: "", acc: "", pending: true }); }
    }
    return out.sort((p, q) => p.start.localeCompare(q.start));
  }
  function cached(from, to) {
    const ev = overlay(cache.events).filter(x => x.start.slice(0, 10) >= from && x.start.slice(0, 10) <= to);
    return { doctors: cache.doctors, events: ev, stale: true, at: cache.at, from: cache.from, to: cache.to };
  }
  // the saved copy when it is recent enough to answer from, instead of asking eMD again; stale() after BDS changes something
  let dirty = false;
  const recent = (from, to, maxAge) => !dirty && st.up === true && Date.now() - cache.at < maxAge && from >= cache.from && to <= cache.to ? cached(from, to) : null;
  const stale = () => { dirty = true; };
  const upcoming = () => ({ rows: cache.upcoming || [], at: cache.at });
  const top = () => ({ rows: cache.top || [], at: cache.topAt });

  const KINDS = { cancel: "Cancel", move: "Move", notkept: "Not kept", booking: "Online booking", create: "New appointment" };
  const labelOf = (kind, b, ev) => KINDS[kind] + (kind === "booking" ? " (" + (b.action === "accept" ? "accept" : "decline") + ")" : "") + ": " + ((ev && ev.title) || b.label || "") + (kind === "move" ? " to " + b.date + " " + b.time : kind === "create" ? " " + b.date + " " + b.time : ev ? " " + ev.start.slice(0, 10) + " " + ev.start.slice(11, 16) : "");

  // run `go` now when eMD answers; when eMD is down (or does not answer) keep the change and send it later
  async function guard(kind, user, body, go) {
    const b = body || {}, id = String(b.id || ""), ev = id ? cache.events.find(x => String(x.id) === id) : (kind === "notkept" ? cache.events.find(x => x.unid === String(b.unid || "").toUpperCase() && x.start.slice(0, 16) === b.date + "T" + b.time) : null);
    if (!isDown()) { try { const r = await go(); mark(true); return r; } catch (e) { if (e.status !== 502) throw e; mark(false, e.message); } }
    if (kind === "create" && (b.newPatient || b.auto)) { const e = new Error("eMD is offline. A new patient cannot be created until it is back; book someone who is already in eMD, or try again later."); e.status = 503; throw e; }
    const item = { id: crypto.randomBytes(6).toString("hex"), at: Date.now(), by: String((user && (user.name || user.email)) || "").slice(0, 60), kind, body: b, state: "queued", base: ev ? { start: ev.start, status: ev.status || "" } : null, label: labelOf(kind, b, ev), msg: "" };
    queue.push(item); saveQ();
    return { ok: true, queued: true, id: item.id, message: "eMD is offline. Saved here, and sent to eMD when it is back." };
  }
  const EXEC = { cancel: b => cal.cancel(b.id, b), move: b => cal.move(b.id, b), notkept: b => cal.markMissed(b), booking: b => cal.respond(b.id, b.action), create: b => cal.create(b) };
  const list = () => queue.map(q => ({ id: q.id, at: q.at, by: q.by, kind: q.kind, label: q.label, state: q.state, msg: q.msg || "", theirs: q.theirs || null }));

  async function runOne(q, force) {
    if (!force && q.base) {      // was the appointment changed in eMD while BDS was offline? then never overwrite it
      const b = q.body, e = b.id ? cache.events.find(x => String(x.id) === String(b.id)) : cache.events.find(x => x.unid === String(b.unid || "").toUpperCase() && x.start.slice(0, 16) === b.date + "T" + b.time);
      if (!e) { q.state = "review"; q.msg = "This appointment is no longer in eMD (it was cancelled, moved or deleted there)."; q.theirs = { start: "", status: "gone" }; return "review"; }
      if (e.start.slice(0, 16) !== q.base.start.slice(0, 16) || String(e.status || "") !== q.base.status) { q.state = "review"; q.msg = "This appointment was changed in eMD while BDS was offline. Nothing was overwritten."; q.theirs = { start: e.start, status: e.status || "" }; return "review"; }
    }
    try { await EXEC[q.kind](q.body); q.state = "sent"; q.sentAt = Date.now(); q.msg = ""; return "sent"; }
    catch (e) { if (e.status === 502) { mark(false, e.message); return "down"; } q.state = "failed"; q.msg = String(e.message || "eMD did not accept it.").slice(0, 200); return "failed"; }
  }
  async function drain() {
    for (const q of queue) { if (q.state !== "queued") continue; const r = await runOne(q, false); saveQ(); if (r === "down") break; }
    const keep = Date.now() - 86400e3; queue = queue.filter(q => q.state !== "sent" || q.sentAt > keep); saveQ();
  }
  // a person decides about a change that waited for review: send mine anyway, or drop it
  async function resolve(id, action) {
    const q = queue.find(x => x.id === id); if (!q) { const e = new Error("That change is not in the list any more."); e.status = 404; throw e; }
    if (action === "drop") { queue = queue.filter(x => x.id !== id); saveQ(); return { ok: true }; }
    if (action !== "send") { const e = new Error("Choose send or drop."); e.status = 400; throw e; }
    if (isDown()) { const e = new Error("eMD is still offline. Try again when the dot is green."); e.status = 503; throw e; }
    q.state = "queued"; const r = await runOne(q, true); saveQ(); return { ok: r === "sent", state: q.state, message: q.msg };
  }

  async function tick() {
    if (busy) return; busy = true;
    try {
      let ok = true; try { await cal.ping(); } catch (e) { ok = false; mark(false, e.message); }
      if (ok) { const was = st.up; mark(true); if (was !== true || Date.now() - cache.at > refreshEvery() || dirty || count("queued")) { try { await refresh(); } catch { /* try again next time */ } } if (count("queued")) await drain(); }
    } finally { busy = false; }
  }
  function start() { if (timer) return; timer = setInterval(tick, every || 60000); if (timer.unref) timer.unref(); const t = setTimeout(tick, 2000); if (t.unref) t.unref(); }
  return { state, isDown, mark, recent, stale, cached, upcoming, top, guard, list, resolve, refresh, drain, tick, start, _q: () => queue, _cache: () => cache, _set: c => { cache = { ...cache, ...c }; } };
};
