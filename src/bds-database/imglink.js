"use strict";
// Links the people who have images on the DICOM Server app to their eMD patient. <data>/image-links.json keeps, per image patient, the link or the options to check.
// A link is made without asking only when the name is written the same, exactly one eMD patient and one image patient have that name, and nothing else disagrees.
// Everything else waits on a list for the admin. Nothing is written to eMD or to the DICOM Server; eMD is only asked through BDS's own patient search, slowly.
const fs = require("fs"), path = require("path"), { compare, name, keyOf } = require("./namematch"), idInfo = require("./idinfo");
const fail = (status, message) => Object.assign(new Error(message), { status });
const KEY = /^(v[0-9a-f]{32}|d[0-9a-f]{8}(-[0-9a-f]{8}){4})$/, IMG = /^[0-9a-f-]{32,44}$/, UNID = /^[0-9A-F]{32}$/;
const FULL = 50, OPTIONS = 6, NEAR = 0.72, AGAIN = 7 * 86400e3;      // eMD's search gives at most 50 rows
const code = s => String(s || "").toUpperCase().replace(/[^0-9A-Z]/g, "");
const iso = dmy => { const m = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(dmy || ""); return m ? m[3] + "-" + m[2] + "-" + m[1] : ""; };

module.exports = function makeImgLink({ dataDir, search, isDown = () => false, url = process.env.DICOM_URL || "http://joolay-dicom-server_web_1:3947", pause = 2500, retry = 10 * 60e3, fetchImpl }) {
  const FILE = path.join(dataDir, "image-links.json"), get = fetchImpl || ((...a) => fetch(...a));
  let db = null, people = [], peopleAt = 0, job = null, stop = false, timer = null; const state = { done: 0, total: 0, error: "", warning: "" };
  const load = () => { if (!db) { try { db = JSON.parse(fs.readFileSync(FILE, "utf8")); } catch (e) { if (e.code !== "ENOENT") { try { fs.copyFileSync(FILE, FILE + ".damaged"); } catch { /* keep going */ } } db = { v: 1, on: false, people: {} }; } } return db; };
  const save = () => { fs.mkdirSync(dataDir, { recursive: true }); const t = FILE + ".tmp"; fs.writeFileSync(t, JSON.stringify(db), { mode: 0o600 }); fs.renameSync(t, FILE); };

  async function ask(p, timeout = 30000) {
    let r; try { r = await get(url + p, { signal: AbortSignal.timeout(timeout) }); } catch { throw fail(502, "The DICOM Server app did not answer. Check that it is installed and running."); }
    if (r.status === 404 && p === "/api/link/people") throw fail(502, "Update the DICOM Server app first: this needs version 1.5.0 or newer."); if (r.status === 404) throw fail(404, "That is not on the DICOM Server any more."); if (!r.ok) throw fail(502, "The DICOM Server app gave an error (" + r.status + ")."); return r;
  }
  async function refresh(force) { if (!force && people.length && Date.now() - peopleAt < 60e3) return; const j = await (await ask("/api/link/people", 120000)).json(); people = (j.people || []).filter(p => p && KEY.test(p.key) && (p.studies || 0) > 0); peopleAt = Date.now(); state.warning = j.warning || ""; }

  const label = r => ({ unid: r.unid, name: r.name, id: r.id, plan: r.plan, acc: r.acc, file: r.file }), full = p => [p.first, p.last].filter(Boolean).join(" ").trim(), sign = p => [p.first, p.last, p.number, p.birth].map(x => x || "").join("|"), nameKey = p => keyOf([...name(p.first), ...name(p.last)]);
  function weigh(p, row) {
    const c = compare(p, row.name), why = [], num = code(p.number), dob = iso((idInfo(row.id) || {}).dob), six = /^(\d{6}|\d{13})$/.test(code(row.id)) ? code(row.id).slice(0, 6) : ""; let score = c.score, against = false;
    const same = num.length >= 4 && /\d/.test(num) && [row.id, row.acc, row.file, row.member].some(x => code(x) === num); if (c.exact) why.push("same name"); if (same) { why.push("same number"); score = Math.max(score, score >= 0.5 ? 0.95 : 0.75); }
    if (/^\d{13}$/.test(num) && /^\d{13}$/.test(code(row.id)) && num !== code(row.id)) { against = true; why.push("other ID number"); score -= 0.2; }
    if (p.birth && (dob || six)) { if (dob ? p.birth === dob : p.birth.replace(/-/g, "").slice(2) === six) {      // an ID number with a typing mistake still starts with the date of birth
      why.push("same date of birth"); if (score) score = Math.min(1, score + 0.06); } else { against = true; why.push("other date of birth"); score -= 0.2; } }
    return { row, exact: c.exact, same, against, score, why };
  }
  const options = list => list.filter(x => x.score >= NEAR).sort((a, b) => b.score - a.score || a.row.name.localeCompare(b.row.name)).slice(0, OPTIONS).map(x => ({ ...label(x.row), score: Math.round(x.score * 100), why: x.why }));

  async function run() {
    const pool = new Map(), asked = new Map(), wait = ms => new Promise(r => { const t = setTimeout(r, ms); if (t.unref) t.unref(); });
    const find = async q => { q = q.trim().slice(0, 60); if (q.length < 3) return []; const k = q.toLowerCase(); if (asked.has(k)) return asked.get(k); if (stop) throw fail(0, ""); if (isDown()) throw fail(502, "eMD is offline right now."); const rows = (await search(q)).filter(r => UNID.test(r.unid)); rows.forEach(r => pool.set(r.unid, r)); asked.set(k, rows); await wait(pause); return rows; };
    await refresh(true); load(); const twins = new Map(); for (const p of people) twins.set(nameKey(p), (twins.get(nameKey(p)) || 0) + 1);
    const due = p => { const r = db.people[p.key]; if (!r) return true; if (r.s === "linked") return r.by === "auto" && r.n !== sign(p); if (r.s === "skip") return false; return r.n !== sign(p) || Date.now() - r.t > AGAIN; }, todo = people.filter(due); state.done = 0; state.total = todo.length; const open = [];
    for (const p of todo) {
      const last = name(p.last).join(" "), first = name(p.first), old = db.people[p.key] || {}, mine = new Map(), judge = () => [...mine.values()].map(r => weigh(p, r)), written = s => String(s || "").replace(/[^\p{L}'\u2019 -]/gu, " ").replace(/\s+/g, " ").trim(); let cut = false;
      const see = async q => { const rows = await find(q); rows.forEach(r => mine.set(r.unid, r)); return rows.length; };
      if (last) cut = await see(written(p.last)) >= FULL; if (cut && first.length) { const n = await see(written(p.first) + " " + written(p.last)); cut = !n || n >= FULL; }      // a cut-off answer cannot prove that the name is the only one
      if (code(p.number).length >= 4 && /\d/.test(p.number)) await see(p.number.replace(/[^\w\/ -]/g, ""));
      let all = judge(), hit = all.filter(x => x.exact);
      if (!hit.length) { if (last.length >= 6) await see(last.slice(0, 4)); if (first.length) await see(first[0]); if (last.length >= 4 && !judge().some(x => x.score >= 0.85)) await see(last.slice(0, 3)); all = judge(); hit = all.filter(x => x.exact); }
      const now = db.people[p.key] || {}; if (now.s === "skip" || now.s === "linked" && now.by !== "auto") { state.done++; continue; }      // decided by hand while eMD was answering
      const sure = hit.length === 1 && !cut && twins.get(nameKey(p)) === 1 && !hit[0].against && !all.some(x => x.same && !x.exact) && !(old.no || []).includes(hit[0].row.unid);
      if (sure) db.people[p.key] = { s: "linked", u: hit[0].row.unid, l: label(hit[0].row), by: "auto", at: Date.now(), n: sign(p), t: Date.now() };
      else { db.people[p.key] = { s: "check", c: options(all), n: sign(p), t: Date.now(), ...(old.no ? { no: old.no } : {}), ...(twins.get(nameKey(p)) > 1 ? { twin: true } : {}) }; open.push(p); }
      state.done++; save();
    }
    const rows = [...pool.values()];      // a name found later for someone else may fit too; compared in small steps so that BDS keeps answering
    for (const p of open) { const near = []; for (let i = 0; i < rows.length; i += 200) { for (const x of rows.slice(i, i + 200)) { const w = weigh(p, x); if (w.score >= NEAR) near.push(w); } await new Promise(r => setImmediate(r)); } if (stop) throw fail(0, ""); const r = db.people[p.key], c = options(near); if (r && r.s === "check" && c.length) r.c = c; }
    save();
  }
  const later = ms => { clearTimeout(timer); timer = setTimeout(go, ms); if (timer.unref) timer.unref(); };
  function go() {
    if (job || !load().on) return job; stop = false; state.error = "";
    return job = run().then(() => later(6 * 3600e3), e => { if (stop) return; state.error = e.status ? e.message : "Something went wrong."; if (!e.status) console.error("image links", e); if (e.status === 401 || e.status === 409) { load().on = false; save(); } else later(retry); }).finally(() => { job = null; if (stop && load().on) go(); });      // a refused login is never tried again by itself
  }
  const start = () => { load().on = true; save(); go(); }, halt = () => { load().on = false; save(); stop = true; clearTimeout(timer); };

  const rec = key => { if (!KEY.test(key || "")) throw fail(400, "That image patient is not valid."); const r = load().people[key], p = people.find(x => x.key === key); if (!r && !p) throw fail(404, "That image patient is not on the list any more."); return { r: r || { s: "check", c: [], n: "", t: 0 }, p }; };
  function link(key, row, user) { const { r, p } = rec(key); if (!row || !UNID.test(row.unid || "")) throw fail(409, "Search for the patient again, then link them."); db.people[key] = { s: "linked", u: row.unid, l: label(row), by: user.id, byName: user.name || user.email || "", at: Date.now(), n: p ? sign(p) : r.n, t: Date.now(), ...(r.no ? { no: r.no } : {}) }; save(); }
  // taken apart by hand: back on the list, and never put together again by itself
  function unlink(key) { const { r } = rec(key); if (r.s === "check") return; const c = r.s === "linked" ? [{ ...r.l, score: 0, why: ["was linked before"] }] : r.c || []; db.people[key] = { s: "check", c, n: r.n, t: Date.now(), no: [...new Set([...(r.no || []), ...(r.u ? [r.u] : [])])] }; save(); }
  function skip(key) { const { r, p } = rec(key); if (r.s === "linked") throw fail(409, "Take the link away first."); db.people[key] = { ...r, s: "skip", n: p ? sign(p) : r.n, at: Date.now() }; save(); }
  const option = (key, unid) => (rec(key).r.c || []).find(x => x.unid === unid) || null;

  const more = r => { const i = idInfo(r.id) || {}; return { ...r, dob: i.dob, age: i.age, gender: i.gender }; };
  async function list({ kind = "check", q = "", from = 0 }) {
    load(); let error = ""; try { await refresh(); } catch (e) { error = e.message; } const n = { check: 0, linked: 0, auto: 0, skip: 0, waiting: 0 }, out = [], w = name(q);
    for (const p of people) { const r = db.people[p.key]; if (!r) { n.waiting++; continue; } n[r.s]++; if (r.s === "linked" && r.by === "auto") n.auto++; if (r.s !== kind) continue; const text = name(full(p) + " " + (r.l ? r.l.name : "")).join(" ") + " " + String(p.number || "").toLowerCase(); if (w.length && !w.every(x => text.includes(x)) && !(q.trim() && text.includes(q.trim().toLowerCase()))) continue;
      out.push({ key: p.key, name: full(p) || "(no name)", number: p.number || "", birth: p.birth || "", from: p.from, studies: p.studies, images: p.images, at: p.at, twin: !!r.twin, options: (r.s === "check" ? r.c || [] : []).map(more), link: r.l ? { ...more(r.l), by: r.by === "auto" ? "" : r.byName || "someone", auto: r.by === "auto", at: r.at } : null }); }
    const best = x => x.options.length ? x.options[0].score : -1; out.sort((a, b) => (kind === "check" ? best(b) - best(a) : 0) || a.name.localeCompare(b.name) || a.key.localeCompare(b.key)); from = Math.max(0, Math.floor(+from) || 0);
    return { on: !!db.on, running: !!job, done: state.done, total: state.total, error: error || state.error, warning: state.warning, counts: n, found: out.length, from, items: out.slice(from, from + 30) };
  }
  const person = async key => { rec(key); return (await ask("/api/link/person?key=" + key)).json(); };
  async function image(key, id) {
    if (!KEY.test(key || "") || !IMG.test(id || "")) throw fail(400, "That image is not valid."); const r = await ask("/api/link/image?key=" + key + "&id=" + id), type = String(r.headers.get("content-type") || "").split(";")[0]; if (!/^image\/(jpeg|png|bmp)$/.test(type)) throw fail(415, "That image cannot be shown as a picture."); return { type, body: Buffer.from(await r.arrayBuffer()) };
  }
  const keysOf = unid => Object.entries(load().people).filter(([, r]) => r.s === "linked" && r.u === unid).map(([k]) => k), belongs = (unid, key) => { const r = load().people[key]; return !!r && r.s === "linked" && r.u === unid; };
  async function ofPatient(unid) {
    const out = [], gone = []; for (const key of keysOf(unid)) { try { const p = await person(key); out.push({ key, name: full(p), studies: p.studies }); } catch (e) { if (e.status !== 404) throw e; gone.push(key); } }
    return { people: out, gone: gone.length };
  }
  return { boot: () => { if (load().on) later(2 * 60e3); }, start, halt, list, link, unlink, skip, option, person, image, ofPatient, belongs, idle: () => job || Promise.resolve(), running: () => !!job };
};
