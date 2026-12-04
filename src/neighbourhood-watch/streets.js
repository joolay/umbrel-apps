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
    if (isOnMap(ring, id, have)) continue;
    const num = String(at.STRNUM || "").trim();
    known.add(id); parcels.push({ id, ring, address: num && at.STRNAME ? num + " " + (mine ? road : (have.roads.find(r => r.name.startsWith(title(at.STRNAME) + " ")) || { name: title(at.STRNAME) }).name) : "" });
  }
  for (const f of houses.features || []) {
    const ring = f.geometry && f.geometry.rings && f.geometry.rings[0]; if (!ring || ring.length < 3) continue;
    const c = centre(ring);
    if (parcels.some(p => inside(c, p.ring))) buildings.push(ring);
  }
  return { name: road, parcels, buildings, lines };
}
// "Add an area": every street's properties inside the circle chosen on the map, given as its box [west, south, east, north].
const MAX_SIDE = 1000, M_LON = Math.cos(29.85 * Math.PI / 180) * 111320, M_LAT = 110850;
async function findArea(input, have, get = fetch) {
  const [w, s, e, n] = Array.isArray(input) ? input.map(Number) : [];
  if (![w, s, e, n].every(Number.isFinite) || e <= w || n <= s) throw fail("Choose an area on the map.");
  if ((e - w) * M_LON > MAX_SIDE || (n - s) * M_LAT > MAX_SIDE) throw fail("That area is too big. Zoom in until it is at most 1 km across.");
  const pts = have.parcels.flatMap(p => p.ring), lon = pts.map(p => p[0]), lat = pts.map(p => p[1]), reach = 3000;
  if (w * M_LON > Math.max(...lon) * M_LON + reach || e * M_LON < Math.min(...lon) * M_LON - reach || s * M_LAT > Math.max(...lat) * M_LAT + reach || n * M_LAT < Math.min(...lat) * M_LAT - reach) throw fail("Choose an area within 3 km of the current map.");
  const geometry = [w, s, e, n].map(x => x.toFixed(6)).join(",");
  const radius = Math.min((e - w) * M_LON, (n - s) * M_LAT) / 2, round = c => Math.hypot((c[0] - (w + e) / 2) * M_LON, (c[1] - (s + n) / 2) * M_LAT) <= radius;
  const [roads, lots, houses] = await Promise.all([
    query(get, CADASTRE + "3", { where: "1=1", geometry, outFields: "ROAD_NAME,ROAD_TYPE" }),
    query(get, CADASTRE + "17", { where: "1=1", geometry, outFields: "STRNUM,STRNAME" }),
    query(get, BUILDINGS, { where: "1=1", geometry, outFields: "OBJECTID" })
  ]);
  if (roads.exceededTransferLimit || lots.exceededTransferLimit || houses.exceededTransferLimit) throw fail("That area is too big to add in one go. Zoom in a little.");
  const streets = new Map();   // road name as written by the municipality -> its entry
  for (const f of roads.features || []) {
    const a = f.attributes || {}, key = String(a.ROAD_NAME || "").toUpperCase().trim(); if (!key) continue;
    if (!streets.has(key)) streets.set(key, { name: (title(key) + " " + (TYPES[a.ROAD_TYPE] || title(a.ROAD_TYPE))).trim(), parcels: [], buildings: [], lines: [] });
    for (const l of (f.geometry && f.geometry.paths) || []) streets.get(key).lines.push(l.map(p => [p[0], p[1]]));
  }
  if (!streets.size) throw fail("No streets were found in that area.", 404);
  const known = new Set(have.parcels.map(p => p.id));
  for (const f of lots.features || []) {
    const ring = f.geometry && f.geometry.rings && f.geometry.rings[0]; if (!ring || ring.length < 3) continue;
    const c = centre(ring); if (!round(c)) continue;
    const id = ringId(ring); if (known.has(id) || isOnMap(ring, id, have)) continue;
    const at = f.attributes || {};
    let street = streets.get(String(at.STRNAME || "").toUpperCase().trim()), near = Infinity;
    const named = !!street;
    if (!named) for (const x of streets.values()) for (const l of x.lines) { const g = l.length > 1 ? R.lineGap(ring, l) : Infinity; if (g < near) { near = g; street = x; } }
    if (!street) continue;
    const num = String(at.STRNUM || "").trim(), own = named || !at.STRNAME ? street.name : (have.roads.find(r => r.name.startsWith(title(at.STRNAME) + " ")) || { name: title(at.STRNAME) }).name;
    known.add(id); street.parcels.push({ id, ring, address: num && at.STRNAME ? num + " " + own : "" });
  }
  for (const f of houses.features || []) {
    const ring = f.geometry && f.geometry.rings && f.geometry.rings[0]; if (!ring || ring.length < 3) continue;
    const c = centre(ring), street = [...streets.values()].find(x => x.parcels.some(p => inside(c, p.ring)));
    if (street) street.buildings.push(ring);
  }
  const parts = [...streets.values()].filter(x => x.parcels.length);
  return { name: "this area", parts, parcels: parts.flatMap(x => x.parcels), buildings: parts.flatMap(x => x.buildings), roads: parts.map(x => ({ name: x.name, lines: x.lines })) };
}
const centre = r => [r.reduce((t, p) => t + p[0], 0) / r.length, r.reduce((t, p) => t + p[1], 0) / r.length];
// The same property drawn slightly differently by the municipality.
const isOnMap = (ring, id, have) => have.parcels.some(p => Math.abs(p.ring[0][0] - ring[0][0]) < 0.00002 && Math.abs(p.ring[0][1] - ring[0][1]) < 0.00002 && ringId(p.ring).slice(0, 5) === id.slice(0, 5));
const inside = (p, r) => { let c = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) if ((r[i][1] > p[1]) !== (r[j][1] > p[1]) && p[0] < (r[j][0] - r[i][0]) * (p[1] - r[i][1]) / (r[j][1] - r[i][1]) + r[i][0]) c = !c; return c; };
module.exports = { findStreet, findArea, baseName };
