// Address search. As you type: the addresses on the map (municipal data, nothing leaves the server).
// On request: OpenStreetMap's Nominatim, within its usage policy (no type-ahead, one search a second, cached, named client).
// Only the map's own property id is ever kept.
"use strict";
const R = require("./rules");
// NOMINATIM_URL="" switches the OpenStreetMap search off without a new release.
const OSM = process.env.NOMINATIM_URL === undefined ? "https://nominatim.openstreetmap.org/search" : process.env.NOMINATIM_URL;
const AGENT = "NeighbourhoodWatch/1.0 (+https://github.com/joolay/umbrel-apps)";
const NEAR = 25;     // metres from a property that a found point may fall and still mean it
const REACH = 60;    // a phone's position is rougher: offer what is this close
const GAP = 1100;    // milliseconds between OpenStreetMap requests
const cache = new Map();
let next = 0;
const fail = (status, message, code) => Object.assign(new Error(message), { status, code: code || "not_allowed" });

function onMap(q, parcels) {
  const words = q.toLowerCase().split(/[\s,]+/).filter(Boolean);
  return [...parcels.values()].filter(p => p.address && words.every(w => (" " + p.address.toLowerCase()).includes(" " + w)))
    .filter((p, i, all) => all.findIndex(x => x.address === p.address) === i)   // one address can cover two plots
    .sort((a, b) => a.address.localeCompare(b.address, undefined, { numeric: true })).slice(0, 8).map(p => ({ pid: p.id, text: p.address }));
}
const inside = (p, r) => { let c = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) if ((r[i][1] > p[1]) !== (r[j][1] > p[1]) && p[0] < (r[j][0] - r[i][0]) * (p[1] - r[i][1]) / (r[j][1] - r[i][1]) + r[i][0]) c = !c; return c; };
function propertyAt(at, parcels) {
  const point = [at, at, at];
  let best = null, d = Infinity;
  for (const p of parcels.values()) {
    const g = inside(at, p.ring) ? 0 : R.gap(point, p.ring);
    if (g < d) { d = g; best = p; }
  }
  return d <= NEAR ? best : null;
}
async function ask(q, parcels, get) {
  const known = cache.get(q.toLowerCase());
  if (known) return known;
  const wait = Math.max(0, next - Date.now());
  if (wait > 5000) throw fail(429, "Address search is busy. Try again in a moment.", "slow_down");
  next = Date.now() + wait + GAP;
  if (wait) await new Promise(ok => setTimeout(ok, wait));
  const all = [...parcels.values()].flatMap(p => p.ring), x = all.map(p => p[0]), y = all.map(p => p[1]), pad = 0.005;
  const url = OSM + "?" + new URLSearchParams({ format: "jsonv2", addressdetails: "1", countrycodes: "za", limit: "10", bounded: "1", viewbox: [Math.min(...x) - pad, Math.max(...y) + pad, Math.max(...x) + pad, Math.min(...y) - pad].join(","), q });
  const r = await get(url, { headers: { "user-agent": AGENT, "accept-language": "en" }, signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error("OpenStreetMap answered " + r.status);
  const found = await r.json();
  if (cache.size > 200) cache.clear();
  cache.set(q.toLowerCase(), found);
  return found;
}
async function search(q, osm, parcels, get = fetch) {
  q = R.str(q, 100);
  if (q.length < 3) return { osm: false, results: [] };
  const results = onMap(q, parcels);
  if (!osm || !OSM) return { osm: false, canOsm: !!OSM, results };
  let found;
  try { found = await ask(q, parcels, get); }
  catch (e) { if (e.status) throw e; console.error("Address search: " + e.message); throw fail(502, "OpenStreetMap did not answer. Try again later.", "osm"); }
  const seen = new Set(), out = [];
  for (const f of found) {
    if (f.category === "highway") continue;   // a street on its own is not a property
    const p = propertyAt([+f.lon, +f.lat], parcels);
    if (!p || seen.has(p.id)) continue;
    seen.add(p.id);
    out.push({ pid: p.id, text: p.address || [f.name, [f.address && f.address.house_number, f.address && f.address.road].filter(Boolean).join(" ")].filter(Boolean).join(", ") || "Property without a number" });
  }
  return { osm: true, results: out };
}
// "Detect my location": the properties nearest a phone's position, closest first. The position is not kept.
function locate(lat, lon, parcels) {
  if (typeof lat !== "number" || typeof lon !== "number" || !(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) throw fail(400, "Your location did not come through. Try again.", "location");
  const at = [lon, lat], point = [at, at, at], seen = new Set();
  const results = [...parcels.values()].map(p => ({ p, d: inside(at, p.ring) ? 0 : R.gap(point, p.ring) })).filter(x => x.d <= REACH).sort((a, b) => a.d - b.d)
    .filter(x => !x.p.address || !seen.has(x.p.address) && seen.add(x.p.address)).slice(0, 4)
    .map(x => ({ pid: x.p.id, text: x.p.address || "Property without a number (" + Math.round(x.d) + " m away)" }));
  return { results };
}
module.exports = { search, locate };
