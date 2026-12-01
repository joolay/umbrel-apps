"use strict";
// Visit history, read-only, from eMD's clinical timeline service (the same one eMD's own patient screen uses):
//   GET https://node.e-md.co.za:3031/api/auth/token/<patientUNID>                                  -> a short-lived read token
//   GET https://node.e-md.co.za:3031/api/patients/timeline/<dbpath>/<patientUNID>/mem  (x-access-token)  -> [{date, entries:[...]}]
// The token stays on the server and is never sent to the browser. Only called for a patient someone opened from a search; never writes.
const HOST = "https://node.e-md.co.za:3031", DBPATH = "emd/dr76/emdd7680a.nsf";
const fail = (status, message) => Object.assign(new Error(message), { status });
const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const z = n => (n < 10 ? "0" : "") + n;
const strip = s => String(s == null ? "" : s).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
module.exports = function makeVisits({ fetchImpl }) {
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
  const BILL = /claim|invoice|payment|statement|receipt|account|quote|estimate/i;
  function entry(e) {
    const cd = String(e && e.cdata && e.cdata.description || "").split(/\r?\n/).map(strip).filter(Boolean), two = cd.length > 1;
    const code = (two ? cd[0] : "").slice(0, 20), text = (two ? cd.slice(1).join(" ") : cd[0] || strip(e.entbody)).replace(/\s+/g, " ").trim().slice(0, 200), type = strip(e.enttype).slice(0, 30), icd = strip(e.icd).slice(0, 20);
    const tariff = /^\d{3,5}[A-Za-z]?$/.test(code), plan = /quote|estimate/i.test(type);
    const kind = tariff ? "treatment" : icd && !BILL.test(type) ? "diagnosis" : BILL.test(type) ? "billing" : "other";
    return { type, code, text: text.length > 3 && text === text.toUpperCase() ? text.charAt(0) + text.slice(1).toLowerCase() : text, icd, doctor: strip(e.patDr).slice(0, 80), kind, plan, teeth: teethOf(e, text), qty: num(pick(e, /^(qty|quantity|units)$/i)), amount: num(pick(e, /^(amount|amt|total|price|fee|value|cost|charge)$/i)) };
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
  function visits(unid) {
    if (!/^[0-9A-F]{32}$/.test(unid)) throw fail(400, "That is not a valid eMD record ID.");
    const hit = cache.get(unid); if (hit && Date.now() - hit.t < 60e3) return Promise.resolve(hit.v);
    const p = chain.then(async () => {
      const t = await get(HOST + "/api/auth/token/" + unid); if (!t || !t.token) throw fail(502, "eMD did not give a read token for that patient.");
      const tl = await get(HOST + "/api/patients/timeline/" + encodeURIComponent(DBPATH) + "/" + unid + "/mem", { "x-access-token": String(t.token) });
      const v = { visits: shape(tl) }; cache.set(unid, { t: Date.now(), v }); if (cache.size > 100) cache.clear(); return v;
    });
    chain = p.catch(() => {}); return p;
  }
  return { visits, shape };
};
