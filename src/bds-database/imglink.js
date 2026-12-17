"use strict";
// Links the people who have images on the DICOM Server app to their eMD patient. <data>/image-links.json keeps, per image patient, the link or the options to check.
// A link is made without asking when the name is at least 98% sure and one eMD patient fits best. It waits only for a contradiction (HOLD): equally good eMD patients, somebody
// else's number, other dates of birth or ID numbers. Two image records of one person are both linked. Everything else waits on a list for the admin. Nothing is written to eMD; it is only asked through BDS's own patient search, slowly.
// eMD's spelling counts: when the admin links somebody whose name is written differently, the DICOM Server gets eMD's spelling. Taking the link away puts the old name back.
// New patients: whoever is booked today and not in DS Viewer yet is added there, already linked (by: "new"). If somebody there has nearly the same name, that person goes on the list instead.
// One person can have more than one account in eMD: u is the first, more: [{ u, l, at, by }] the others, ask: [{ u, l }] accounts with the same name of which nobody knows yet whether it is the same person.
// Whoever is opened in BDS or booked is compared with the linked patients (relate), so a second account is found as it is used.
// nm on a record: { was, now, want, s: "wait" | "ok" | "no", e }.
const fs = require("fs"), path = require("path"), { compare, name, keyOf, spell, split } = require("./namematch"), idInfo = require("./idinfo"), crypto = require("crypto");
const fail = (status, message) => Object.assign(new Error(message), { status });
const KEY = /^(v[0-9a-f]{32}|d[0-9a-f]{8}(-[0-9a-f]{8}){4})$/, IMG = /^[0-9a-f-]{32,44}$/, UNID = /^[0-9A-F]{32}$/;
const FULL = 50, OPTIONS = 6, NEAR = 0.72, AGAIN = 7 * 86400e3, YOUNG = 4 * 86400e3, HOUR = 3600e3, SAME = 0.85, SURE = 98, RULE = 3;      // SURE: per cent, as shown on the page. RULE: raised when the rule for linking changes, so that everyone on the list is looked at again      // eMD's search gives at most 50 rows
const OWN = /^\s*(19|20)\d{6}_\d{6}\s*$/;      // the number DS Viewer makes itself, from the date and time: eMD does not know it
const HOLD = { two: "More than one eMD patient fits equally well", number: "The number belongs to another eMD patient", differ: "Two image records with a different date of birth or ID number", names: "Two image records with different first names fit the same eMD patient", many: "Too many eMD patients with this name to be certain", apart: "Taken apart by hand before" };
const code = s => String(s || "").toUpperCase().replace(/[^0-9A-Z]/g, "");
const iso = dmy => { const m = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(dmy || ""); return m ? m[3] + "-" + m[2] + "-" + m[1] : ""; };

module.exports = function makeImgLink({ dataDir, search, isDown = () => false, url = process.env.DICOM_URL || "http://joolay-dicom-server_web_1:3947", pause = 2500, retry = 10 * 60e3, every = 5 * 60e3, fetchImpl, booked = null, personOf = async () => null, recent = null, aidNames = null, clock = () => new Date().toISOString().slice(0, 16) }) {
  const FILE = path.join(dataDir, "image-links.json"), get = fetchImpl || ((...a) => fetch(...a));
  let db = null, people = [], peopleAt = 0, job = null, stop = false, timer = null, fixing = null, fixTimer = null, preparedAt = 0; const state = { done: 0, total: 0, error: "", warning: "", fresh: "" };
  const load = () => { if (!db) { try { db = JSON.parse(fs.readFileSync(FILE, "utf8")); } catch (e) { if (e.code !== "ENOENT") { try { fs.copyFileSync(FILE, FILE + ".damaged"); } catch { /* keep going */ } } db = { v: 1, on: false, people: {} }; } } return db; };
  const save = () => { fs.mkdirSync(dataDir, { recursive: true }); const t = FILE + ".tmp"; fs.writeFileSync(t, JSON.stringify(db), { mode: 0o600 }); fs.renameSync(t, FILE); };

  async function ask(p, timeout = 30000) {
    let r; try { r = await get(url + p, { signal: AbortSignal.timeout(timeout) }); } catch { throw fail(502, "The DICOM Server app did not answer. Check that it is installed and running."); }
    if (r.status === 404 && p.startsWith("/api/link/people")) throw fail(502, "Update the DICOM Server app first: this needs version 1.5.0 or newer."); if (r.status === 404) throw fail(404, "That is not on the DICOM Server any more."); if (!r.ok) throw fail(502, "The DICOM Server app gave an error (" + r.status + ")."); return r;
  }
  async function refresh(force) { if (!force && people.length && Date.now() - peopleAt < 60e3) return; const j = await (await ask("/api/link/people?all=1", 120000)).json(); people = (j.people || []).filter(p => p && KEY.test(p.key)); peopleAt = Date.now(); state.warning = j.warning || ""; }

  const days = d => { const t = Date.parse(d || ""); return t ? Date.now() - t : Infinity; }, young = p => days(p.created || p.at) < YOUNG, hasImages = p => p.images !== 0, matters = p => hasImages(p) || !!db.people[p.key] || young(p);      // patients without images only matter when they are new or somebody is booked under nearly the same name
  const label = r => ({ unid: r.unid, name: r.name, id: r.id, plan: r.plan, acc: r.acc, file: r.file }), full = p => [p.first, p.last].filter(Boolean).join(" ").trim(), sign = p => [p.first, p.last, p.number, p.birth].map(x => x || "").join("|"), nameKey = p => keyOf([...name(p.first), ...name(p.last)]);
  function weigh(p, row) {
    const c = compare(p, row.name), why = [], num = code(p.number), dob = iso((idInfo(row.id) || {}).dob), six = /^(\d{6}|\d{13})$/.test(code(row.id)) ? code(row.id).slice(0, 6) : ""; let score = c.score, against = false;
    const same = num.length >= 4 && /\d/.test(num) && [row.id, row.acc, row.file, row.member].some(x => code(x) === num); if (c.exact) why.push("same name"); if (same) { why.push("same number"); score = Math.max(score, score >= 0.5 ? 0.95 : 0.75); }
    if (/^\d{13}$/.test(num) && /^\d{13}$/.test(code(row.id)) && num !== code(row.id)) { against = true; why.push("other ID number"); score -= 0.2; }
    if (p.birth && (dob || six)) { if (dob ? p.birth === dob : p.birth.replace(/-/g, "").slice(2) === six) {      // an ID number with a typing mistake still starts with the date of birth
      why.push("same date of birth"); if (score) score = Math.min(1, score + 0.06); } else { against = true; why.push("other date of birth"); score -= 0.2; } }
    const person = same && /^\d{13}$/.test(num) && num === code(row.id); if (person && c.score >= SAME && !against) score = Math.max(score, 0.99);      // an ID number is one person; an account number is a family
    return { row, exact: c.exact, same, person, against, score, why };
  }
  // two eMD accounts: "sure" the same person, "ask" when only the name says so, "" when they are not
  function twins2(a, b) {
    const A = code(a.id), B = code(b.id), full13 = x => /^\d{13}$/.test(x), six = x => /^(\d{6}|\d{13})$/.test(x) ? x.slice(0, 6) : "", alike = Math.round(Math.max(compare(split(a.name), b.name).score, compare(split(b.name), a.name).score) * 100);
    if (full13(A) && A === B) return alike >= 85 ? "sure" : "ask"; if (full13(A) && full13(B) && idInfo(A) && idInfo(B) || alike < SURE || six(A) && six(B) && six(A) !== six(B)) return "";
    return six(A) && six(B) && !(full13(A) && full13(B)) ? "sure" : "ask";      // two long numbers that differ, one of them mistyped: somebody has to look
  }
  const unids = r => [r.u, ...(r.more || []).map(x => x.u)], has = (r, u) => r.s === "linked" && unids(r).includes(u);
  // adds this eMD account to a linked person when it is theirs. Returns "sure", "ask" or ""
  function also(r, row, p) {
    if (has(r, row.unid)) return "sure"; if ((r.no || []).includes(row.unid) || p && weigh(p, row).against) return ""; const v = [r.l, ...(r.more || []).map(x => x.l)].map(l => twins2(l, row)); const w = v.includes("sure") ? "sure" : v.includes("ask") ? "ask" : "";
    const rest = (r.ask || []).filter(x => x.u !== row.unid); if (w === "sure") (r.more = r.more || []).push({ u: row.unid, l: label(row), at: Date.now(), by: "auto" }); if (w === "ask") rest.push({ u: row.unid, l: label(row) }); if (w) { if (rest.length) r.ask = rest; else delete r.ask; } return w;
  }
  async function relate(row) {
    let found = ""; if (!row || !UNID.test(row.unid || "") || !name(row.name).length) return found; const list = Object.entries(load().people).filter(([, r]) => r.s === "linked"), by = new Map(people.map(p => [p.key, p])); let changed = false;
    for (let i = 0; i < list.length; i += 200) { for (const [k] of list.slice(i, i + 200)) { const r = db.people[k]; if (!r || r.s !== "linked" || peopleAt && !by.has(k)) continue; const had = has(r, row.unid), asked = (r.ask || []).some(x => x.u === row.unid), v = also(r, row, by.get(k)); if (v === "sure" && !had || v === "ask" && !asked) changed = true; if (v === "sure" || v && !found) found = v; } await new Promise(r => setImmediate(r)); }
    if (changed) save(); return found;
  }
  const options = list => list.filter(x => x.score >= NEAR).sort((a, b) => b.score - a.score || a.row.name.localeCompare(b.row.name)).slice(0, OPTIONS).map(x => ({ ...label(x.row), score: Math.round(x.score * 100), why: x.why }));

  const pct = x => Math.round(x.score * 100);
  const id13 = p => { const c = code(p.number); return /^\d{13}$/.test(c) ? c : ""; }, clash = (p, q) => !!(p.birth && q.birth && p.birth !== q.birth || id13(p) && id13(q) && id13(p) !== id13(q));
  // the one eMD patient this must be: { x }, or { x, hold } when somebody has to look, or {} when nobody is sure enough
  async function decide(p, all, seen, no) {
    const good = all.filter(y => !y.against && pct(y) >= SURE); if (!good.length) return {}; const exact = good.filter(y => y.exact), top = Math.max(...good.map(pct));
    let best = exact.length ? exact : good.filter(y => pct(y) >= top - 1); if (best.length > 1) { const more = best.filter(y => y.same || y.why.includes("same date of birth")); if (more.length === 1) best = more; }      // equally good names: the number or the date of birth may tell them apart
    const x = best[0]; if (best.some(y => no.includes(y.row.unid))) return { x, hold: "apart" }; if (best.length > 1 && !best.every(y => y === x || twins2(x.row, y.row) === "sure")) return { x, hold: "two" }; if (!x.same && all.some(y => y.same && twins2(x.row, y.row) !== "sure")) return { x, hold: "number" }; if (!x.person && !seen(x)) return { x, hold: "many" };
    for (let i = 0; i < people.length; i += 200) { for (const q of people.slice(i, i + 200)) { if (q.key === p.key) continue; const c = clash(p, q), r = db.people[q.key] || {}; if (!c && (x.exact || x.person)) continue; const w = weigh(q, x.row); if (c && (r.s === "linked" ? has(r, x.row.unid) : w.score >= SAME)) return { x, hold: "differ" }; if (!c && r.s !== "skip" && (r.s === "linked" ? has(r, x.row.unid) : pct(w) >= SURE) && Math.round(compare(p, full(q)).score * 100) < SURE) return { x, hold: "names" }; } await new Promise(r => setImmediate(r)); }
    return { x };
  }
  async function run() {
    const pool = new Map(), asked = new Map(), wait = ms => new Promise(r => { const t = setTimeout(r, ms); if (t.unref) t.unref(); });
    const find = async q => { q = q.trim().slice(0, 60); if (q.length < 3) return []; const k = q.toLowerCase(); if (asked.has(k)) return asked.get(k); if (stop) throw fail(0, ""); if (isDown()) throw fail(502, "eMD is offline right now."); const rows = (await search(q)).filter(r => UNID.test(r.unid)); seen(rows); rows.forEach(r => pool.set(r.unid, r)); asked.set(k, rows); await wait(pause); return rows; };
    await refresh(true); load(); const written = s => String(s || "").replace(/[^\p{L}'\u2019 -]/gu, " ").replace(/\s+/g, " ").trim(), twins = new Map(); for (const p of people) if (hasImages(p)) twins.set(nameKey(p), (twins.get(nameKey(p)) || 0) + 1);
    const due = p => { const r = db.people[p.key]; if (!r) return true; if (r.s === "linked") return r.by === "auto" && r.n !== sign(p) && !late.has(p.key); if (r.s === "skip") return false; return db.rule !== RULE || r.n !== sign(p) || Date.now() - r.t > (young(p) ? HOUR : AGAIN); }, alone = p => (twins.get(nameKey(p)) || 0) + (hasImages(p) ? 0 : 1) === 1, todo = people.filter(p => matters(p) && due(p)); state.done = 0; state.total = todo.length; const open = []; let wishes = false;
    // writes down what was found; true: it waits for somebody to look
    const put = (p, all, { x, hold }) => {
      const now = db.people[p.key] || {}; if (now.s === "skip" || now.s === "linked" && now.by !== "auto") return false;      // decided by hand while eMD was answering
      if (x && (now.no || []).includes(x.row.unid)) hold = "apart"; const base = { n: sign(p), t: Date.now(), ...(now.no ? { no: now.no } : {}) };
      if (x && !hold) { const nm = x.exact || now.back && now.u === x.row.unid ? now.nm : wish(p, now.nm, x.row); db.people[p.key] = { s: "linked", u: x.row.unid, l: label(x.row), by: "auto", ...(x.exact ? {} : { sure: pct(x) }), at: Date.now(), ...base, ...(nm ? { nm } : {}), ...(now.s === "linked" && now.u === x.row.unid ? { ...(now.more ? { more: now.more } : {}), ...(now.ask ? { ask: now.ask } : {}), ...(now.back ? { back: now.back } : {}), ...(now.nw ? { nw: now.nw } : {}) } : {}) }; for (const y of all) also(db.people[p.key], y.row, p); if (nm && !x.exact) wishes = true; return false; }
      db.people[p.key] = { s: "check", c: options(all), ...base, ...(now.nm ? { nm: now.nm } : {}), ...(now.b ? { b: now.b } : {}), ...(hold ? { hold } : {}), ...(alone(p) ? {} : { twin: true }) }; return true;
    };
    for (const p of todo) {
      if (Date.now() - preparedAt > every) await prepareSafe();
      const last = name(p.last).join(" "), first = name(p.first), old = db.people[p.key] || {}, mine = new Map(), judge = () => [...mine.values()].map(r => weigh(p, r)); for (const o of old.c || []) if ((o.why || []).includes("booked today")) mine.set(o.unid, o);
      const whole = new Set(), named = new Set(), see = async (q, full) => { const rows = await find(q); rows.forEach(r => mine.set(r.unid, r)); if (rows.length < FULL) rows.forEach(r => (full ? named : whole).add(r.unid)); return rows.length; };      // whole: everybody with this first name or surname was seen. named: everybody with the whole name. A cut-off answer proves nothing
      if (last && await see(written(p.last)) >= FULL && first.length) await see(written(p.first) + " " + written(p.last), true);
      if (code(p.number).length >= 4 && /\d/.test(p.number) && !OWN.test(p.number)) for (const r of await find(p.number.replace(/[^\w\/ -]/g, ""))) mine.set(r.unid, r);
      if (!judge().some(x => x.exact)) { if (last.length >= 6) await see(last.slice(0, 4)); if (first.length) await see(first[0]); if (last.length >= 4 && !judge().some(x => x.score >= 0.85)) await see(last.slice(0, 3)); }
      const settle = async () => {      // when it is not certain that everybody was seen, eMD is asked in its own spelling
        const seen = x => whole.has(x.row.unid) || x.exact && named.has(x.row.unid), ask = () => decide(p, judge(), seen, old.no || []); let d = await ask(); const tried = new Set();
        while (d.hold === "many" && !tried.has(d.x.row.unid)) { tried.add(d.x.row.unid); const e = split(d.x.row.name), f = written(e.first), s = written(e.last); for (const [q, full] of [[s], [f.split(" ")[0]], [f + " " + s, true]]) { if (!seen(d.x)) await see(q, full); } d = await ask(); }
        return d;
      };
      if (put(p, judge(), await settle())) open.push({ p, mine, settle, judge }); state.done++; save();
    }
    const rows = [...pool.values()];      // a name found later for someone else may fit too; compared in small steps so that BDS keeps answering
    for (const { p, mine, settle, judge } of open) {
      const near = []; for (let i = 0; i < rows.length; i += 200) { for (const x of rows.slice(i, i + 200)) { const w = weigh(p, x); if (w.score >= NEAR) near.push(w); } await new Promise(r => setImmediate(r)); } if (stop) throw fail(0, ""); const more = near.some(w => pct(w) >= SURE && !mine.has(w.row.unid));
      if (more) { near.forEach(w => mine.set(w.row.unid, w.row)); const d = await settle(); if (!put(p, judge(), d)) continue; } const r = db.people[p.key], c = options(near); if (r && r.s === "check" && c.length && !more) r.c = c;
    }
    db.rule = RULE; save(); if (wishes) fix();
  }
  // a number as DS Viewer makes it: the date and time, one second later when somebody has it already
  function ownNumber(now) { const used = new Set(people.map(p => p.number)); for (const m of Object.values(db.made || {})) if (m.no) used.add(m.no); let t = Date.parse(now + ":" + String(new Date().getSeconds()).padStart(2, "0") + "Z"), n; do { n = new Date(t).toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "_"); t += 1000; } while (used.has(n)); return n; }
  // patients of today who are not in DS Viewer yet
  async function prepare(here) {      // here: somebody was marked Present just now, so the calendar is read again and the hour does not matter
    if (!here) preparedAt = Date.now(); const now = clock(), day = now.slice(0, 10), hour = +now.slice(11, 13); if (!booked || load().fresh === false || isDown() || !here && (hour < 5 || hour > 21)) return; const rows = new Map(); for (const r of await booked(!!here)) { if (r.verified) verified(r.unid, r.name); if (UNID.test(r.unid || "") && name(r.name).length && !rows.has(r.unid)) rows.set(r.unid, r); }
    await refresh(true); const made = db.made || (db.made = {}), have = new Set(people.map(p => p.key));
    for (const row of rows.values()) {
      if (stop || db.fresh === false) return; const m = made[row.unid]; if (keysOf(row.unid).some(k => have.has(k)) || m && (have.has(m.key) || m.ok && m.day === day)) continue;      // there already, taken apart by hand, or cleared today
      if (await relate(row)) continue;      // another account of somebody who is there already, or perhaps: then it is asked first
      const near = []; for (let i = 0; i < people.length; i += 200) { for (const p of people.slice(i, i + 200)) { const r = db.people[p.key] || {}; if (r.s === "linked" || r.s === "skip" || (r.no || []).includes(row.unid)) continue; const w = weigh(p, row); if (w.exact || w.score >= SAME) near.push({ p, w }); } await new Promise(r => setImmediate(r)); }
      if (near.length) { for (const { p, w } of near) { const o = { ...label(row), score: Math.round(w.score * 100), why: [...w.why, "booked today"] }, r = db.people[p.key]; if (!r) db.people[p.key] = { s: "check", c: [o], n: "", t: 0 }; else if (!(r.c || []).some(x => x.unid === row.unid)) { r.c = [o, ...(r.c || [])].slice(0, OPTIONS); if (o.score >= SURE && r.b !== day + row.unid) { r.b = day + row.unid; r.t = 0; } } } save(); continue; }
      const id = m && !m.ok ? m.id : crypto.randomBytes(16).toString("hex"), key = "v" + id; made[row.unid] = { id, key, day, ok: false, ...(m && !m.ok && m.no ? { no: m.no } : {}) }; save(); let n = null; try { n = await personOf(row.unid); } catch { /* the whole name is divided here */ } if (!n || !n.first && !n.last) n = split(row.name);
      const mine = made[row.unid]; if (!mine.no) { mine.no = ownNumber(now); save(); } const number = mine.no;
      let r; try { r = await get(url + "/api/link/new", { method: "POST", headers: { "content-type": "application/json", "x-requested-with": "jz" }, body: JSON.stringify({ id, first: n.first, last: n.last, number, at: number.replace(/^(\d{4})(\d\d)(\d\d)_(\d\d)(\d\d)(\d\d)$/, "$1-$2-$3 $4:$5:$6") }), signal: AbortSignal.timeout(30000) }); } catch { throw fail(502, "The DICOM Server app did not answer. Check that it is installed and running."); }
      if (r.status === 405 || r.status === 404) throw fail(502, "Update the DICOM Server app first: this needs version 1.6.0 or newer."); if (!r.ok && r.status !== 409) throw fail(502, "The DICOM Server app could not add a patient (" + r.status + ")."); made[row.unid].ok = true; if (r.status === 409) { save(); continue; }
      const p = { key, first: n.first, last: n.last, number, birth: "", created: day, studies: 0, images: 0, at: "", from: "DS Viewer" }; people.push(p); have.add(key); db.people[key] = { s: "linked", u: row.unid, l: label(row), by: "new", at: Date.now(), n: sign(p), t: Date.now() }; save();
    }
  }
  let turn = Promise.resolve();      // one at a time: two at once could add a patient twice
  const prepareSafe = here => turn = turn.catch(() => {}).then(() => prepareNow(here));
  const arrived = () => load().on && db.fresh !== false ? prepareSafe(true).catch(() => {}) : Promise.resolve();      // a refused login is dealt with by the next round
  const prepareNow = async here => { try { await prepare(here); state.fresh = ""; } catch (e) { if (e.status === 401 || e.status === 409) throw e; state.fresh = e.status ? e.message : "Something went wrong."; if (!e.status) console.error("new patients", e); } };
  const later = ms => { clearTimeout(timer); timer = setTimeout(go, ms); if (timer.unref) timer.unref(); };
  function go() {
    if (job || !load().on) return job; stop = false; state.error = ""; state.done = state.total = 0;
    return job = prepareSafe().then(names).then(run).then(() => later(every), e => { if (stop) return; state.error = e.status ? e.message : "Something went wrong."; if (!e.status) console.error("image links", e); if (e.status === 401 || e.status === 409) { load().on = false; save(); } else later(retry); }).finally(() => { job = null; if (stop && load().on) go(); });      // a refused login is never tried again by itself
  }
  const start = () => { load().on = true; save(); go(); }, halt = () => { load().on = false; save(); stop = true; clearTimeout(timer); };

  const fresh = on => { load().fresh = !!on; save(); if (on) go(); };
  const rec = key => { if (!KEY.test(key || "")) throw fail(400, "That image patient is not valid."); const r = load().people[key], p = people.find(x => x.key === key); if (!r && !p) throw fail(404, "That image patient is not on the list any more."); return { r: r || { s: "check", c: [], n: "", t: 0 }, p }; };
  const eq = (a, b) => a.first === b.first && a.last === b.last, who = p => ({ first: p.first || "", last: p.last || "" });
  // ---------- names that change after the link was made ----------
  // Changed in eMD: DS Viewer follows. Changed in DS Viewer: when the name in eMD was verified by the medical aid, DS Viewer gets it back; otherwise it waits under "Name changes"
  // (back: { old, at }) until somebody types it in eMD, because BDS never writes to a patient's eMD record. Changed on both sides: eMD counts.
  // r.n holds DS Viewer's name as BDS last knew it, r.l eMD's, r.nw eMD's older name while the change is still to be passed on. db.ver: the names a medical aid verified, per eMD account.
  const nk = s => keyOf(name(s));
  function verified(unid, nm) { if (!UNID.test(unid || "") || !name(nm).length) return; load(); const v = db.ver || (db.ver = {}), k = nk(nm), l = v[unid] || []; if (l.includes(k)) return; v[unid] = [...l, k].slice(-4); save(); }
  const checked = r => [r, ...(r.more || [])].find(x => ((db.ver || {})[x.u] || []).includes(nk(x.l.name)));
  // rows straight from eMD's patient lists, never from the calendar: an appointment keeps the name it was booked under
  function seen(rows) {
    load(); const at = new Map(), list = (rows || []).filter(r => r && UNID.test(r.unid || "") && name(r.name).length); if (!list.length) return false; let changed = false;
    for (const r of Object.values(db.people)) if (r.s === "linked") for (const u of unids(r)) at.set(u, [...(at.get(u) || []), r]);
    for (const row of list) for (const r of at.get(row.unid) || []) { const x = r.u === row.unid ? r : r.more.find(y => y.u === row.unid); if (nk(x.l.name) === nk(row.name)) continue; if (x === r && !r.nw) r.nw = x.l.name; x.l = label(row); changed = true; }
    if (changed) save(); return changed;
  }
  async function fromEmd(r) {
    if (isDown()) throw fail(502, "eMD is offline right now."); const id = code(r.l.id), q = /^\d{13}$/.test(id) ? id : /\d/.test(r.l.acc || "") && r.l.acc.length >= 3 ? r.l.acc : String(r.l.name || "").replace(/[^\p{L}' -]/gu, " ").replace(/\s+/g, " ").trim(); if (q.length < 3) return; seen(await search(q.slice(0, 60)));
  }
  // DS Viewer's name after a change in eMD. Extra first names that only DS Viewer had are kept
  async function follow(r, cur) {
    const l = r.l.name; let to = spell(cur, l); if (!compare(cur, r.nw).exact) return to;
    if (!to || !compare(to, l).exact) { let n = null; try { n = await personOf(r.u); } catch { /* divided here */ } to = n && n.first && n.last && compare(n, l).exact ? { first: n.first, last: n.last } : split(l); }
    if (!to.first || !to.last || to.first.length > 60 || to.last.length > 60) return null; return { first: nk(to.first) === nk(cur.first) ? cur.first : to.first, last: nk(to.last) === nk(cur.last) ? cur.last : to.last };
  }
  let late = new Set(), nameTurn = Promise.resolve();      // late: could not be decided now, so run() leaves them alone
  const names = () => nameTurn = nameTurn.catch(() => {}).then(namesNow);
  async function namesNow() {
    load(); if (recent && !isDown()) { try { seen(await recent()); } catch (e) { if (e.status === 401 || e.status === 409) throw e; } } await refresh(true); const by = new Map(people.map(p => [p.key, p])), wait = new Set(); let write = false, changed = false;
    for (const [k, r] of Object.entries(db.people)) {
      const p = by.get(k); if (!p || r.s !== "linked" || !r.n) continue; const b = r.n.split("|"), old = { first: b[0] || "", last: b[1] || "" }, cur = who(p); if (eq(old, cur) && !r.nw) continue; if (r.nm && r.nm.s === "wait") { wait.add(k); continue; }
      const still = () => db.people[k] === r && r.s === "linked" && !(r.nm && r.nm.s === "wait"), know = () => { r.n = [cur.first, cur.last, ...b.slice(2)].join("|"); changed = true; }, put = (want, was) => { r.nm = { was: r.nm && r.nm.s !== "no" ? r.nm.was : was, now: cur, want, s: "wait", e: "" }; write = true; }; let moved = keyOf([...name(old.first), ...name(old.last)]) !== nameKey(p);
      const other = moved && compare(old, full(p)).score < NEAR && !name(full(p)).some(w => name(full(old)).includes(w)); if (other && r.by === "auto" && !r.nw) continue;      // somebody else's name: run() looks at the link again
      try {
        if (moved) { await fromEmd(r); if (!still()) continue; }
        if (compare(cur, r.l.name).exact || r.back && eq(cur, r.back.old) && !r.nw) { if (moved) delete r.nm; delete r.back; delete r.nw; know(); continue; }
        if (r.nw) { const was = r.l.name, want = await follow(r, cur); if (!still() || r.l.name !== was) { wait.add(k); continue; } delete r.nw; delete r.back; delete r.kept; know(); if (want && !eq(want, cur)) put(want, cur); continue; }
        if (!moved) { know(); continue; }
        let v = checked(r); if (!v && aidNames) { for (const x of [r, ...(r.more || [])]) for (const nm of await aidNames(x.u)) verified(x.u, nm); if (!still()) continue; v = checked(r); }
        const start = r.back ? r.back.old : old, exact = compare(start, r.l.name).exact;
        if (v && !other) { const want = compare(start, v.l.name).exact ? start : spell(cur, v.l.name); know(); delete r.back; if (want && !eq(want, cur)) { r.kept = { at: Date.now(), tried: full(cur) }; put(want, start); } continue; }
        know(); delete r.nm; delete r.kept; if (exact || spell(cur, r.l.name)) r.back = { old: start, at: r.back ? r.back.at : Date.now(), ...(other ? { other: true } : {}) };
      } catch (e) { if (e.status === 401 || e.status === 409) throw e; wait.add(k); if (!e.status) console.error("changed names", e); }
    }
    late = wait; if (changed || write) save(); if (write) fix();
  }
  const recheck = () => load().on ? names().catch(() => {}) : Promise.resolve();      // somebody saved something in eMD's own screen  // one name at a time; what could not be done now is tried again later, also after a restart
  function fix() {
    clearTimeout(fixTimer); if (fixing) return fixing; const tried = new Set();
    return fixing = (async () => {
      for (;;) {
        const hit = Object.entries(load().people).find(([k, r]) => r.nm && r.nm.s === "wait" && !tried.has(k + JSON.stringify(r.nm.want))); if (!hit) break; const key = hit[0], want = hit[1].nm.want, now = hit[1].nm.now; let s = "wait", e = "", r;
        try { r = await get(url + "/api/link/name", { method: "POST", headers: { "content-type": "application/json", "x-requested-with": "jz" }, body: JSON.stringify({ key, old: now, ...want }), signal: AbortSignal.timeout(30 * 60e3) }); if (r.ok) s = "ok"; else if (r.status === 405) e = "Update the DICOM Server app first: this needs version 1.6.0 or newer."; else { e = String(((await r.json().catch(() => ({}))) || {}).error || "The DICOM Server app gave an error (" + r.status + ").").slice(0, 200); if ([400, 404, 409].includes(r.status)) s = "no"; } } catch { e = "The DICOM Server app did not answer."; } if (s !== "ok") tried.add(key + JSON.stringify(want));
        const c = db.people[key], m = c && c.nm; if (!m) continue; if (s === "ok") { m.now = want; peopleAt = Date.now(); const p = people.find(x => x.key === key); if (p) { Object.assign(p, want); c.n = sign(p); } }
        if (eq(m.want, want)) { m.s = s; m.e = e; if (s === "ok" && eq(m.now, m.was)) delete c.nm; } save();      // decided differently while the DICOM Server was busy: the newer wish is done next
      }
    })().catch(e => console.error("image names", e)).finally(() => { fixing = null; if (Object.values(load().people).some(r => r.nm && r.nm.s === "wait")) { clearTimeout(fixTimer); fixTimer = setTimeout(fix, retry); if (fixTimer.unref) fixTimer.unref(); } });
  }
  // the name to write for this link, starting from how the name was before any correction
  function wish(p, old, row) { if (old && old.s === "no") old = null; const base = old ? old.was : p && who(p), want = base && spell(base, row.name); if (want) return { was: base, now: old ? old.now : base, want, s: "wait", e: "" }; return undo(old); }
  const undo = old => !old || old.s === "no" || eq(old.now, old.was) && old.s !== "wait" ? null : { ...old, want: old.was, s: "wait", e: "" };
  function correct(key) { const { r, p } = rec(key); if (r.s !== "linked") throw fail(409, "Link this person first."); const nm = r.back && p ? { was: r.back.old, now: who(p), want: r.back.old, s: "wait", e: "" } : wish(p, r.nm, r.l); if (!nm) throw fail(409, "The name is already written as in eMD."); delete r.back; r.nm = nm; save(); return fix(); }
  function link(key, row, user) { const { r, p } = rec(key); if (!row || !UNID.test(row.unid || "")) throw fail(409, "Search for the patient again, then link them."); db.people[key] = { s: "linked", u: row.unid, l: label(row), by: user.id, byName: user.name || user.email || "", at: Date.now(), n: p ? sign(p) : r.n, t: Date.now() }; for (const o of r.c || []) if (o.unid !== row.unid) also(db.people[key], o, p); const nm = wish(p, r.nm, row); if (nm) db.people[key].nm = nm; save(); if (nm) fix(); }
  // taken apart by hand: back on the list, and never put together again by itself
  function unlink(key) { const { r } = rec(key); if (r.s === "check") return; const c = r.s === "linked" ? [{ ...r.l, score: 0, why: ["was linked before"] }] : r.c || []; db.people[key] = { s: "check", c, n: r.n, t: Date.now(), no: [...new Set([...(r.no || []), ...(r.u ? unids(r) : [])])] }; const nm = undo(r.nm); if (nm) db.people[key].nm = nm; save(); if (nm) fix(); }
  // one eMD account of a person with several. yes: the same person; otherwise taken off, and not added again by itself
  function account(key, unid, yes, user) {
    const { r } = rec(key); if (r.s !== "linked") throw fail(409, "Link this person first."); const asked = (r.ask || []).find(x => x.u === unid); if (!asked && !has(r, unid)) throw fail(404, "That eMD account is not on this person any more."); if (yes && !asked) return;
    const left = (r.ask || []).filter(x => x.u !== unid); if (left.length) r.ask = left; else delete r.ask;
    if (yes) (r.more = r.more || []).push({ ...asked, at: Date.now(), by: user.id, byName: user.name || user.email || "" });
    else { if (!asked && unids(r).length === 1) return unlink(key); r.no = [...new Set([...(r.no || []), unid])]; if (r.u === unid) { const n = r.more.shift(); delete r.nw; delete r.back; delete r.kept; Object.assign(r, { u: n.u, l: n.l, at: n.at, by: n.by, byName: n.byName }); delete r.sure; } else if (r.more) r.more = r.more.filter(x => x.u !== unid); if (r.more && !r.more.length) delete r.more; } save();
  }
  function skip(key) { const { r, p } = rec(key); if (r.s === "linked") throw fail(409, "Take the link away first."); db.people[key] = { ...r, s: "skip", n: p ? sign(p) : r.n, at: Date.now() }; save(); }
  const option = (key, unid) => (rec(key).r.c || []).find(x => x.unid === unid) || null;

  const more = r => { const i = idInfo(r.id) || {}; return { ...r, dob: i.dob, age: i.age, gender: i.gender }; };
  async function list({ kind = "check", q = "", from = 0 }) {
    load(); let error = ""; try { await refresh(); } catch (e) { error = e.message; } const n = { check: 0, linked: 0, auto: 0, skip: 0, waiting: 0, double: 0, names: 0 }, out = [], w = name(q);
    for (const p of people) { const r = db.people[p.key]; if (!r) { if (matters(p)) n.waiting++; continue; } n[r.s]++; if (r.s === "linked" && r.by === "auto") n.auto++; if (r.ask) n.check++; if (r.more) n.double++; if (r.back) n.names++; if (kind === "names" ? !r.back : kind === "double" ? !r.more : kind === "check" ? r.s !== "check" && !r.ask : r.s !== kind) continue; const ls = r.l ? [r, ...(r.more || []), ...(r.ask || [])].map(x => x.l) : [], text = name(full(p) + " " + ls.map(x => x.name).join(" ")).join(" ") + " " + [p.number, ...ls.map(x => x.acc)].map(x => String(x || "").toLowerCase()).join(" "); if (w.length && !w.every(x => text.includes(x)) && !(q.trim() && text.includes(q.trim().toLowerCase()))) continue;
      out.push({ key: p.key, name: full(p) || "(no name)", number: p.number || "", birth: p.birth || "", from: p.from, studies: p.studies, images: p.images, at: p.at, twin: !!r.twin, hold: r.s === "check" && HOLD[r.hold] || "", options: (r.s === "check" ? r.c || [] : []).map(o => { const to = spell(r.nm ? r.nm.was : who(p), o.name); return { ...more(o), to: to ? full(to) : "" }; }), link: r.l ? { ...more(r.l), by: r.by === "auto" ? "" : r.byName || "someone", auto: r.by === "auto", sure: r.sure || 0, made: r.by === "new", at: r.at, unid: r.u, more: (r.more || []).map(x => ({ ...more(x.l), auto: x.by === "auto", by: x.by === "auto" ? "" : x.byName || "someone", at: x.at })), ask: (r.ask || []).map(x => more(x.l)), can: !r.back && (!r.nm || r.nm.s === "no") && !!spell(who(p), r.l.name) } : null, fix: r.nm ? { s: r.nm.s, e: r.nm.e || "", was: full(r.nm.was), want: full(r.nm.want) } : null, back: r.back ? { to: full(p), old: full(r.back.old), other: !!r.back.other, at: r.back.at } : null, kept: r.kept ? r.kept.tried : "" }); }
    const best = x => x.link ? 101 : x.options.length ? x.options[0].score : -1; out.sort((a, b) => (kind === "check" ? best(b) - best(a) : 0) || a.name.localeCompare(b.name) || a.key.localeCompare(b.key)); from = Math.max(0, Math.floor(+from) || 0);
    return { on: !!db.on, fresh: db.fresh !== false, freshError: state.fresh, running: !!job, done: state.done, total: state.total, error: error || state.error, warning: state.warning, counts: n, found: out.length, from, items: out.slice(from, from + 30) };
  }
  const person = async key => { rec(key); return (await ask("/api/link/person?key=" + key)).json(); };
  async function image(key, id) {
    if (!KEY.test(key || "") || !IMG.test(id || "")) throw fail(400, "That image is not valid."); const r = await ask("/api/link/image?key=" + key + "&id=" + id), type = String(r.headers.get("content-type") || "").split(";")[0]; if (!/^image\/(jpeg|png|bmp)$/.test(type)) throw fail(415, "That image cannot be shown as a picture."); return { type, body: Buffer.from(await r.arrayBuffer()) };
  }
  const keysOf = unid => Object.entries(load().people).filter(([, r]) => has(r, unid)).map(([k]) => k), belongs = (unid, key) => { const r = load().people[key]; return !!r && has(r, unid); };
  async function ofPatient(unid) {
    const out = [], gone = []; for (const key of keysOf(unid)) { try { const p = await person(key); if (p.studies.length) out.push({ key, name: full(p), studies: p.studies, others: [db.people[key], ...(db.people[key].more || [])].filter(x => x.u !== unid).map(x => ({ name: x.l.name, acc: x.l.acc })) }); } catch (e) { if (e.status !== 404) throw e; gone.push(key); } }
    const ask = Object.entries(db.people).filter(([, r]) => r.s === "linked" && (r.ask || []).some(x => x.u === unid)).map(([key, r]) => ({ key, unid, name: r.l.name, acc: r.l.acc, id: r.l.id })), by = new Map(people.map(p => [p.key, p])), names = Object.entries(db.people).filter(([k, r]) => r.s === "linked" && r.back && r.u === unid && by.has(k)).map(([key, r]) => ({ key, unid, name: r.l.name, to: full(by.get(key)) })); return { people: out, gone: gone.length, ask, names };
  }
  const row = unid => { for (const r of Object.values(load().people)) if (has(r, unid)) return r.u === unid ? r.l : r.more.find(x => x.u === unid).l; return null; };
  return { seen, verified, recheck, row, boot: () => { if (load().on) later(2 * 60e3); fixTimer = setTimeout(fix, 60e3); if (fixTimer.unref) fixTimer.unref(); }, correct, fresh, arrived, opened: relate, account, named: () => fixing || Promise.resolve(), start, halt, list, link, unlink, skip, option, person, image, ofPatient, belongs, idle: () => job || Promise.resolve(), running: () => !!job };
};
