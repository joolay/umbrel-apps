"use strict";
// Visit history, read-only, from eMD's clinical timeline service (the same one eMD's own patient screen uses):
//   GET https://node.e-md.co.za:3031/api/auth/token/<patientUNID>                                  -> a short-lived read token
//   GET https://node.e-md.co.za:3031/api/patients/timeline/<dbpath>/<patientUNID>/mem  (x-access-token)  -> [{date, entries:[...]}]
// The token stays on the server and is never sent to the browser. Only called for a patient someone opened from a search; never writes.
// The timeline folds a whole visit into ONE entry (enttype "Visit", unid = the visit's id) with all its lines run together, so it is only used to list the visits.
// The real lines (code, description, tooth, quantity, amount, diagnosis vs treatment, claim sent) come from eMD's own visit screen through `detail(patientUNID, visitUNID)` (emd.visit). If that fails the old timeline text is shown with a warning.
const HOST = "https://node.e-md.co.za:3031", DBPATH = "emd/dr76/emdd7680a.nsf";
const fail = (status, message) => Object.assign(new Error(message), { status });
const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const z = n => (n < 10 ? "0" : "") + n;
const strip = s => String(s == null ? "" : s).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
module.exports = function makeVisits({ fetchImpl, detail, firstFile }) {
  const doFetch = fetchImpl || ((...a) => fetch(...a)); let last = 0, chain = Promise.resolve(); const cache = new Map();
  async function get(url, headers) {
    const gap = 800 - (Date.now() - last); if (gap > 0) await new Promise(r => setTimeout(r, gap)); last = Date.now();
    let r; try { r = await doFetch(url, { signal: AbortSignal.timeout(20000), headers: { "user-agent": "BDS-Database/1", origin: "https://emdmix001.e-md.co.za", referer: "https://emdmix001.e-md.co.za/", ...(headers || {}) } }); } catch { throw fail(502, "Could not reach eMD's visit history from the Umbrel."); }
    if (!r.ok) throw fail(502, "eMD's visit history answered " + r.status + ".");
    try { return await r.json(); } catch { throw fail(502, "eMD's visit history sent something unexpected."); }
  }
  const isoOf = s => { const m = /^(\d{4})-([A-Za-z]{3})-(\d{1,2})$/.exec(String(s || "")); return m && MON[m[2].toLowerCase()] ? m[1] + "-" + z(MON[m[2].toLowerCase()]) + "-" + z(+m[3]) : ""; };
  const FDI = new Set([].concat(...[[11, 18], [21, 28], [31, 38], [41, 48], [51, 55], [61, 65], [71, 75], [81, 85]].map(([a, b]) => Array.from({ length: b - a + 1 }, (_, i) => String(a + i)))));
  const pick = (o, re) => { for (const src of [o, o && o.cdata]) { if (src && typeof src === "object") for (const k of Object.keys(src)) if (re.test(k) && src[k] != null && typeof src[k] !== "object" && String(src[k]).trim() !== "") return src[k]; } return null; };
  const num = v => { if (v == null) return null; const n = parseFloat(String(v).replace(/[^0-9.,-]/g, "").replace(",", ".")); return Number.isFinite(n) ? Math.round(n * 100) / 100 : null; };
  function teethOf(e, text) {
    const out = new Set(), add = str => { for (const m of String(str || "").match(/\d{2}/g) || []) if (FDI.has(m)) out.add(m); };
    add(pick(e, /^(teeth|tooth|tooth_?(no|num|number)s?|tth)$/i));
    for (const m of String(text).matchAll(/(?:\b(?:tooth|teeth|tth)\b|#)\s*((?:\d{2}\s*(?:,|and|&|\/|-)?\s*)+)/gi)) add(m[1]);
    return [...out].sort((a, b) => +a - +b);
  }
  // "Composite filling - 2 surfaces" / "one surface" / "single surface": how many surfaces the CODE covers (null when the description does not say). Only the surfaces may be corrected, never the code.
  const NUMW = { one: 1, single: 1, two: 2, three: 3, four: 4, five: 5 };
  function surfaceLimit(text) { const m = /\b(\d|one|single|two|three|four|five)\s*[- ]?\s*surfaces?\b/i.exec(String(text || "")); if (!m) return null; const n = /^\d$/.test(m[1]) ? +m[1] : NUMW[m[1].toLowerCase()]; return n >= 1 && n <= 5 ? n : null; }
  const BILL = /claim|invoice|payment|statement|receipt|account|quote|estimate/i;
  function entry(e) {
    const cd = String(e && e.cdata && e.cdata.description || "").split(/\r?\n/).map(strip).filter(Boolean), two = cd.length > 1;
    const code = (two ? cd[0] : "").slice(0, 20), text = (two ? cd.slice(1).join(" ") : cd[0] || strip(e.entbody)).replace(/\s+/g, " ").trim().slice(0, 200), type = strip(e.enttype).slice(0, 30), icd = strip(e.icd).slice(0, 20);
    const tariff = /^\d{3,5}[A-Za-z]?$/.test(code), plan = /quote|estimate/i.test(type);
    const kind = tariff ? "treatment" : icd && !BILL.test(type) ? "diagnosis" : BILL.test(type) ? "billing" : "other";
    return { type, code, text: text.length > 3 && text === text.toUpperCase() ? text.charAt(0) + text.slice(1).toLowerCase() : text, icd, doctor: strip(e.patDr).slice(0, 80), kind, plan, maxSurf: tariff ? surfaceLimit(text) : null, teeth: teethOf(e, text), qty: num(pick(e, /^(qty|quantity|units)$/i)), amount: num(pick(e, /^(amount|amt|total|price|fee|value|cost|charge)$/i)) };
  }
  function shape(tl) {
    const out = [];
    for (const g of Array.isArray(tl) ? tl : []) {
      const iso = isoOf(g.date); if (!iso || !Array.isArray(g.entries)) continue;
      const seen = new Map(), entries = [];
      for (const raw of g.entries) {
        const e = entry(raw), key = [e.kind, e.code, e.text, e.type, e.teeth.join(","), e.icd].join("|"), hit = seen.get(key);
        if (hit) { hit.qty = (hit.qty || 1) + (e.qty || 1); if (e.amount != null) hit.amount = Math.round(((hit.amount || 0) + e.amount) * 100) / 100; } else { if (e.qty == null) e.qty = null; seen.set(key, e); entries.push(e); }
      }
      const doctors = [...new Set(entries.map(e => e.doctor).filter(Boolean))], pay = entries.filter(e => e.kind === "treatment" && !e.plan && e.amount != null);
      out.push({ date: iso, doctors, total: pay.length ? Math.round(pay.reduce((a, e) => a + e.amount, 0) * 100) / 100 : null, entries });
    }
    return out.sort((a, b) => b.date.localeCompare(a.date));
  }
  const HEX = /^[0-9A-F]{32}$/i, MAXDETAIL = 30, dcache = new Map();
  const teethFrom = v => [...new Set((String(v || "").match(/\d{2}/g) || []).filter(m => FDI.has(m)))].sort((a, b) => +a - +b);
  const r2 = n => Math.round(n * 100) / 100;
  function fromDetail(d, doctor) {
    const out = [];
    for (const l of d.lines) {
      const dx = /icd/i.test(l.type), code = String(l.code || l.icd || "").slice(0, 20), teeth = teethFrom(l.tooth);
      out.push(dx ? { type: "ICD-10", code, text: l.desc, icd: code, doctor, kind: "diagnosis", plan: false, teeth, qty: null, amount: null }
        : { type: l.type.slice(0, 30), code, text: l.desc, icd: /^all\b/i.test(l.icd) ? "" : l.icd.slice(0, 20), doctor, kind: "treatment", plan: false, maxSurf: surfaceLimit(l.desc), teeth, surfaces: l.surfaces || "", qty: num(l.qty), amount: num(l.price) });
    }
    const c = d.claim; if (c && c.sent) out.push({ type: "Claim", code: "", text: "Sent to " + c.target + " · batch " + c.batch + " · " + c.at, icd: "", doctor, kind: "billing", plan: false, teeth: [], qty: null, amount: null });
    return out;
  }
  async function detailOf(pat, vunid) {
    const hit = dcache.get(vunid); if (hit && Date.now() - hit.t < 10 * 60e3) return hit.v;
    const v = await detail(pat, vunid); dcache.set(vunid, { t: Date.now(), v }); if (dcache.size > 400) dcache.clear(); return v;
  }
  async function build(pat, tl) {
    if (!detail) return shape(tl);
    const out = []; let budget = MAXDETAIL, warn = "";
    for (const g of Array.isArray(tl) ? tl : []) {
      const iso = isoOf(g.date); if (!iso || !Array.isArray(g.entries)) continue;
      const vis = g.entries.filter(e => /^visit$/i.test(strip(e.enttype)) && HEX.test(String(e.unid || "")));
      if (!vis.length) { out.push(...shape([g])); continue; }
      if (vis.length > budget) { out.push(...shape([g]).map(v => ({ ...v, detail: false }))); warn = warn || "Only the most recent visits show their full lines; older ones show eMD's summary."; continue; }
      try {
        const ds = []; for (const e of vis) { budget--; ds.push([await detailOf(pat, String(e.unid).toUpperCase()), strip(e.patDr).slice(0, 80)]); }
        const rest = shape([{ date: g.date, entries: g.entries.filter(e => !vis.includes(e)) }]), entries = ds.flatMap(([d, dr]) => fromDetail(d, dr)).concat(rest.length ? rest[0].entries : []);
        const pay = entries.filter(e => e.kind === "treatment" && e.amount != null);
        out.push({ date: iso, doctors: [...new Set(ds.map(x => x[1]).filter(Boolean))], total: pay.length ? r2(pay.reduce((a, e) => a + e.amount, 0)) : null, notes: ds.map(x => x[0].notes).filter(Boolean).join(" · ").slice(0, 600), entries, detail: true });
      } catch (e) { warn = warn || "Some visits could not be read line by line from eMD (" + (e && e.message ? e.message : "no answer") + "); they show eMD's summary instead."; out.push(...shape([g]).map(v => ({ ...v, detail: false }))); }
    }
    out.sort((a, b) => b.date.localeCompare(a.date)); return warn ? { list: out, warn } : { list: out };
  }
  function visits(unid) {
    if (!/^[0-9A-F]{32}$/.test(unid)) throw fail(400, "That is not a valid eMD record ID.");
    const hit = cache.get(unid); if (hit && Date.now() - hit.t < 60e3) return Promise.resolve(hit.v);
    const p = chain.then(async () => {
      const t = await get(HOST + "/api/auth/token/" + unid); if (!t || !t.token) throw fail(502, "eMD did not give a read token for that patient.");
      const tl = await get(HOST + "/api/patients/timeline/" + encodeURIComponent(DBPATH) + "/" + unid + "/mem", { "x-access-token": String(t.token) });
      const b = await build(unid, tl), v = { visits: Array.isArray(b) ? b : b.list }; if (b.warn) v.warn = b.warn; cache.set(unid, { t: Date.now(), v }); if (cache.size > 100) cache.clear(); return v;
    });
    chain = p.catch(() => {}); return p;
  }
  // For the calendar's "New" and "Recent" bubbles: the date of a patient's earliest entry in eMD's timeline ("" = no history at all) and the dates of their visits.
  // Its own queue, so it never holds up an opened patient. Kept (in firstFile) for 6 hours; "no history yet" for 1 hour.
  let known = {}; try { known = JSON.parse(require("fs").readFileSync(firstFile, "utf8")) || {}; } catch { /* nothing kept yet */ }
  let fchain = Promise.resolve();
  function first(unid) {
    if (!/^[0-9A-F]{32}$/.test(unid)) throw fail(400, "That is not a valid eMD record ID.");
    const have = () => { const k = known[unid]; return k && Date.now() - k.t < (k.first ? 6 : 1) * 3600e3 ? { first: k.first, visits: k.visits } : null; };
    if (have()) return Promise.resolve(have());
    const p = fchain.then(async () => {
      if (have()) return have();
      const t = await get(HOST + "/api/auth/token/" + unid); if (!t || !t.token) throw fail(502, "eMD did not give a read token for that patient.");
      const tl = await get(HOST + "/api/patients/timeline/" + encodeURIComponent(DBPATH) + "/" + unid + "/mem", { "x-access-token": String(t.token) });
      if (!Array.isArray(tl)) throw fail(502, "eMD's visit history sent something unexpected.");
      const dates = tl.map(g => isoOf(g && g.date)).filter(Boolean).sort();
      if (tl.length && !dates.length) throw fail(502, "eMD's visit history has dates that could not be read.");   // unknown is not "new"
      const seen = tl.filter(g => g && Array.isArray(g.entries) && g.entries.some(e => /^visit$/i.test(strip(e && e.enttype)))).map(g => isoOf(g.date)).filter(Boolean);
      known[unid] = { t: Date.now(), first: dates[0] || "", visits: [...new Set(seen)].sort() };
      try { if (firstFile) require("fs").writeFileSync(firstFile, JSON.stringify(known)); } catch { /* kept in memory only */ }
      return have();
    });
    fchain = p.catch(() => {}); return p;
  }
  // the treatment line a correction is about (so the server, not the browser, decides how many surfaces the code allows)
  async function line(unid, date, code, tooth) { const r = await visits(unid); for (const v of r.visits) if (v.date === date) for (const e of v.entries) if (e.kind === "treatment" && e.code === code && e.teeth.includes(tooth)) return e; return null; }
  return { visits, first, shape, line, surfaceLimit };
};
