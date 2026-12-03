// "Add a street": fetch a street's properties, house outlines and road line from eThekwini Municipality's public map service.
"use strict";
const R = require("./rules");
const BASE = "https://gis.durban.gov.za/server/rest/services/WebViewers/";
const CADASTRE = "EXT_Cadastral_Services/MapServer/", BUILDINGS = "Open_Spaces/MapServer/3";
const TYPES = { RD: "Road", ST: "Street", AVE: "Avenue", AV: "Avenue", LN: "Lane", DR: "Drive", PL: "Place", CRES: "Crescent", CR: "Crescent", CL: "Close", GRV: "Grove", GR: "Grove", WAY: "Way", TCE: "Terrace" };
const title = s => String(s || "").toLowerCase().replace(/\b[a-z]/g, c => c.toUpperCase());
const fail = (message, status) => Object.assign(new Error(message), { status: status || 400 });

// "Vernon Road" -> "VERNON": only letters, digits and spaces ever reach the query.
function baseName(input) {
  const words = String(input || "").toUpperCase().replace(/[^A-Z0-9 ]/g, " ").split(/\s+/).filter(Boolean);
  if (words.length > 1 && /^(ROAD|RD|STREET|ST|AVENUE|AVE|AV|LANE|LN|DRIVE|DR|PLACE|PL|CRESCENT|CRES|CR|CLOSE|CL|GROVE|GRV|GR|WAY|TERRACE|TCE)$/.test(words[words.length - 1])) words.pop();
  return words.join(" ").slice(0, 40);
}
async function query(get, layer, params) {
  const url = BASE + layer + "/query?" + new URLSearchParams({ inSR: "4326", outSR: "4326", geometryType: "esriGeometryEnvelope", spatialRel: "esriSpatialRelIntersects", geometryPrecision: "6", returnGeometry: "true", f: "json", ...params });
  let j;
  try { const r = await get(url, { signal: AbortSignal.timeout(30000) }); if (!r.ok) throw new Error("status " + r.status); j = await r.json(); }
  catch (e) { throw fail("The municipal map service did not answer. Try again later. (" + e.message + ")", 502); }
  if (j.error) throw fail("The municipal map service refused the request: " + j.error.message, 502);
  return j;
}
const box = (points, pad) => { const x = points.map(p => p[0]), y = points.map(p => p[1]); return [Math.min(...x) - pad, Math.min(...y) - pad, Math.max(...x) + pad, Math.max(...y) + pad].map(n => n.toFixed(6)).join(","); };
const ringId = r => { let x = 0, y = 0; for (const p of r) { x += p[0]; y += p[1]; } return "p" + Math.round((x / r.length + 180) * 1e5).toString(36) + "-" + Math.round((y / r.length + 90) * 1e5).toString(36); };

async function findStreet(input, have, get = fetch) {
  const name = baseName(input);
  if (name.length < 3) throw fail("Type the street's name, for example Vernon Road.");
  const area = box(have.parcels.flatMap(p => p.ring), 0.006);   // only streets within about 600 m of the existing map
  const roads = await query(get, CADASTRE + "3", { where: `UPPER(ROAD_NAME) = '${name}'`, geometry: area, outFields: "ROAD_NAME,ROAD_TYPE" });
  const lines = (roads.features || []).flatMap(f => (f.geometry && f.geometry.paths) || []).map(l => l.map(p => [p[0], p[1]]));
  if (!lines.length) throw fail("No street called " + title(name) + " was found near the current map.", 404);
  const a = roads.features[0].attributes, road = (title(a.ROAD_NAME) + " " + (TYPES[a.ROAD_TYPE] || title(a.ROAD_TYPE))).trim();
  const around = box(lines.flat(), 0.0006);
  const [lots, houses] = await Promise.all([
    query(get, CADASTRE + "17", { where: "1=1", geometry: around, outFields: "STRNUM,STRNAME" }),
    query(get, BUILDINGS, { where: "1=1", geometry: around, outFields: "OBJECTID" })
  ]);
  if (lots.exceededTransferLimit || houses.exceededTransferLimit) throw fail("That street is too long to add in one go.");
  const known = new Set(have.parcels.map(p => p.id));
  const parcels = [], buildings = [];
  for (const f of lots.features || []) {
    const ring = f.geometry && f.geometry.rings && f.geometry.rings[0]; if (!ring || ring.length < 3) continue;
    const at = f.attributes || {}, mine = String(at.STRNAME || "").toUpperCase() === name;
    if (!mine && !lines.some(l => l.length > 1 && R.lineGap(ring, l) <= 12)) continue;
    const id = ringId(ring); if (known.has(id)) continue;
    if (have.parcels.some(p => Math.abs(p.ring[0][0] - ring[0][0]) < 0.00002 && Math.abs(p.ring[0][1] - ring[0][1]) < 0.00002 && ringId(p.ring).slice(0, 5) === id.slice(0, 5))) continue;
    const num = String(at.STRNUM || "").trim();
    known.add(id); parcels.push({ id, ring, address: num && at.STRNAME ? num + " " + (mine ? road : (have.roads.find(r => r.name.startsWith(title(at.STRNAME) + " ")) || { name: title(at.STRNAME) }).name) : "" });
  }
  for (const f of houses.features || []) {
    const ring = f.geometry && f.geometry.rings && f.geometry.rings[0]; if (!ring || ring.length < 3) continue;
    const c = [ring.reduce((s, p) => s + p[0], 0) / ring.length, ring.reduce((s, p) => s + p[1], 0) / ring.length];
    if (parcels.some(p => inside(c, p.ring))) buildings.push(ring);
  }
  return { name: road, parcels, buildings, lines };
}
const inside = (p, r) => { let c = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) if ((r[i][1] > p[1]) !== (r[j][1] > p[1]) && p[0] < (r[j][0] - r[i][0]) * (p[1] - r[i][1]) / (r[j][1] - r[i][1]) + r[i][0]) c = !c; return c; };
module.exports = { findStreet, baseName };
