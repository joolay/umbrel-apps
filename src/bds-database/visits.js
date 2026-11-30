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
  function shape(tl) {
    const out = [];
    for (const g of Array.isArray(tl) ? tl : []) {
      const iso = isoOf(g.date); if (!iso || !Array.isArray(g.entries)) continue;
      const entries = g.entries.map(e => { const cd = String(e && e.cdata && e.cdata.description || "").split(/\r?\n/).map(strip).filter(Boolean);
        return { type: strip(e.enttype).slice(0, 30), code: cd.length > 1 ? cd[0].slice(0, 20) : "", text: (cd.length > 1 ? cd.slice(1).join(" ") : cd[0] || strip(e.entbody)).slice(0, 200), icd: strip(e.icd).slice(0, 20), doctor: strip(e.patDr).slice(0, 80) }; });
      out.push({ date: iso, entries });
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
