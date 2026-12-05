"use strict";
const $ = s => document.querySelector(s), NS = "http://www.w3.org/2000/svg";
let mapMode = "council", M = new DOMMatrix(), angle = 0, world;
let S = { me: null, map: null, neighbours: [], pending: [] }, view = null, full = null, tab = "map", street = null;

const token = () => { try { return localStorage.getItem("gd.token") || ""; } catch { return ""; } };
const store = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { return null; } };
// While signed in as the demo neighbour, the master's own session is kept to go back to.
const backToMe = () => { const t = store("nw.master"); if (!t) return false; store("nw.master", null); store("gd.token", t); location.replace("./"); return true; };
const toGate = () => { store("gd.token", null); store("nw.master", null); location.replace("gate.html"); };
async function api(method, url, body) {
  const r = await fetch(url, { method, headers: { "content-type": "application/json", "x-gd-token": token() }, body: body ? JSON.stringify(body) : undefined, cache: "no-store" });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && j.code === "signin_required") { if (!backToMe()) toGate(); }
  if (!r.ok) throw Object.assign(new Error(j.message || "Something went wrong."), { status: r.status });
  return j;
}
let toastT; function toast(m) { const t = $("#toast"); t.textContent = m; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => (t.hidden = true), 3500); }
const make = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text) n.textContent = text; return n; };
const btn = (text, cls, fn) => { const b = make("button", "btn small " + (cls || ""), text); b.type = "button"; b.onclick = fn; return b; };
const za = d => (d ? d.split("-").reverse().join("/") : "");
const KIND_NAMES = { house: "House", business: "Business", apartment: "Apartment", outhouse: "Outhouse" }, TENURE_NAMES = { owner: "Owner", tenant: "Tenant", employee: "Employee" };
const USE_NAMES = { rented: "Rented out", nonres: "Not residential" };
const dwelling = p => [p.unit ? "Unit " + p.unit : "", TENURE_NAMES[p.tenure], KIND_NAMES[p.kind], USE_NAMES[p.use]].filter(Boolean).join(" · ");
const lived = p => !p.since ? "" : p.until ? (p.use ? "Owned it " : "Lived here ") + za(p.since) + " to " + za(p.until) : (p.use ? "Owner since " : "Resident since ") + za(p.since);

const myAddress = AddressBox("Address", api);
$("#maddr").appendChild(myAddress.node);
const homeAddress = AddressBox("Address", api);
$("#haddr").appendChild(homeAddress.node);
// No home or phone number registered yet: nothing else opens until there is one.
const needsHome = () => S.me.agreed && !(S.me.pid && S.me.phone) && S.me.status !== "suspended";
const addressName = id => { const p = S.map && S.map.parcels.find(x => x.id === id); return p && p.address || "Property without a number"; };

/* ---------- tabs: opening one always closes the pane and dialogs that were open ---------- */
function show(name) {
  showReach(false); showLayers(false);
  if (name !== "map") stopMe();
  if ($("#dlg").open) $("#dlg").close();
  if (street && name !== "map") endStreet();
  if (area && name !== "map") areaMode(false);
  const locked = !S.me.agreed || needsHome();
  tab = !S.me.agreed ? "consent" : needsHome() ? "home" : name === "home" || name === "consent" ? "map" : name;
  for (const v of ["consent", "home", "map", "list", "admin", "set"]) $("#v-" + v).hidden = v !== tab;
  $("#tabs").hidden = locked;
  document.querySelectorAll("[data-tab]").forEach(b => { b.setAttribute("aria-selected", b.dataset.tab === tab); });
  $("[data-settings]").setAttribute("aria-pressed", tab === "set");
  document.documentElement.classList.toggle("mapmode", tab === "map");
  if (tab === "map") { scrollTo(0, 0); areaMoved(); }
}

// My details lives at the top of the Settings pane.
function openDetails() { show("set"); scrollTo(0, 0); }

/* ---------- map ---------- */
const K = Math.cos(29.85 * Math.PI / 180) * 111320, xy = p => [p[0] * K, -p[1] * 110850];
const poly = (ring, cls) => { const e = document.createElementNS(NS, "polygon"); e.setAttribute("points", ring.map(p => { const q = xy(p); return (q[0] - view.ox).toFixed(1) + "," + (q[1] - view.oy).toFixed(1); }).join(" ")); e.setAttribute("class", cls); return e; };
const setBox = () => { $("#map").setAttribute("viewBox", `${view.x} ${view.y} ${view.w} ${view.h}`); scaleKey(); fitNumbers(); };
const AERIAL = year => `https://gis.durban.gov.za/server/rest/services/AerialPhotography/AerialPhotography${year}/ImageServer/exportImage`;
const el = (name, attrs) => { const e = document.createElementNS(NS, name); for (const k in attrs) e.setAttribute(k, attrs[k]); return e; };
const local = pt => { const q = xy(pt); return [q[0] - view.ox, q[1] - view.oy]; };
// The 2026 photos have gaps painted solid white, so each 2026 picture is checked on this device and its gaps are filled from the 2022 set.
const SIZE = 768, BLOCK = 8, ACROSS = SIZE / BLOCK, GAP = 40;   // a gap is a patch of GAP or more pure-white blocks (4 at a picture's edge), so white roofs stay
function gaps(p) {   // p: the picture's pixels. Returns the pixel numbers to fill, or null if it has no gap
  const least = k => Math.min(p[k * 4], p[k * 4 + 1], p[k * 4 + 2]), first = n => Math.floor(n / ACROSS) * BLOCK * SIZE + (n % ACROSS) * BLOCK;
  const every = (n, ok) => { const at = first(n); for (let y = 0; y < BLOCK; y++) for (let x = 0; x < BLOCK; x++) if (!ok(at + y * SIZE + x)) return false; return true; };
  const around = (n, diagonal) => {
    const x = n % ACROSS, y = Math.floor(n / ACROSS), out = [];
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++)
      if ((dx || dy) && (diagonal || !dx || !dy) && x + dx >= 0 && x + dx < ACROSS && y + dy >= 0 && y + dy < ACROSS) out.push(n + dy * ACROSS + dx);
    return out;
  };
  const white = Array.from({ length: ACROSS * ACROSS }, (_, n) => every(n, k => least(k) >= 254)), seen = new Set(), gap = new Set();
  white.forEach((w, n) => {
    if (!w || seen.has(n)) return;
    const patch = [n]; let edge = false; seen.add(n);
    for (let i = 0; i < patch.length; i++) {
      const m = patch[i], x = m % ACROSS, y = Math.floor(m / ACROSS);
      edge = edge || !x || !y || x === ACROSS - 1 || y === ACROSS - 1;
      for (const o of around(m)) if (white[o] && !seen.has(o)) { seen.add(o); patch.push(o); }
    }
    if (patch.length >= (edge ? 4 : GAP)) patch.forEach(m => gap.add(m));
  });
  if (!gap.size) return null;
  const fill = [], rim = new Set();
  for (const n of gap) { every(n, k => fill.push(k)); for (const o of around(n, true)) if (!gap.has(o)) rim.add(o); }
  for (let ring = 0; ring < 2; ring++) for (const n of [...rim]) for (const o of around(n, true)) if (!gap.has(o)) rim.add(o);
  for (const n of rim) every(n, k => { if (least(k) >= 236) fill.push(k); return true; });   // the gap's slanting edge and its pale fringe
  return fill;
}
const picture = async url => { const r = await fetch(url); if (!r.ok || !(r.headers.get("content-type") || "").startsWith("image/")) throw new Error("no picture"); return r.blob(); };
const asText = blob => new Promise((ok, bad) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = bad; r.readAsDataURL(blob); });
let board = null;   // one drawing board for all the pictures: an iPhone allows little canvas memory
async function stitched(query) {
  const blob = await picture(AERIAL(2026) + query), now = await createImageBitmap(blob);
  board = board || Object.assign(document.createElement("canvas"), { width: SIZE, height: SIZE });
  const g = board.getContext("2d", { willReadFrequently: true });
  g.drawImage(now, 0, 0, SIZE, SIZE);
  if (!gaps(g.getImageData(0, 0, SIZE, SIZE).data)) return asText(blob);
  const old = await createImageBitmap(await picture(AERIAL(2022) + query));
  // other pictures used the board while we waited: from here to the end nothing waits
  g.drawImage(now, 0, 0, SIZE, SIZE);
  const mine = g.getImageData(0, 0, SIZE, SIZE), fill = gaps(mine.data);
  g.drawImage(old, 0, 0, SIZE, SIZE);
  const under = g.getImageData(0, 0, SIZE, SIZE).data;
  for (const k of fill) mine.data.set(under.subarray(k * 4, k * 4 + 4), k * 4);
  g.putImageData(mine, 0, 0);
  return board.toDataURL("image/jpeg", .85);
}
function aerial(b, to) {   // the municipality's aerial photos, loaded by the browser in square tiles
  let T = 0.002;
  const lo = v => Math.floor(v / T), hi = v => Math.floor(v / T);
  while ((hi(b.east) - lo(b.west) + 1) * (hi(b.north) - lo(b.south) + 1) > 80) T *= 2;   // bigger tiles as the map grows
  for (let i = lo(b.west); i <= hi(b.east); i++) for (let j = lo(b.south); j <= hi(b.north); j++) {
    const a = local([i * T, (j + 1) * T]), c = local([(i + 1) * T, j * T]);
    const bbox = [i * T, j * T, (i + 1) * T, (j + 1) * T].map(n => n.toFixed(6)).join(",");
    const query = `?bbox=${bbox}&bboxSR=4326&imageSR=4326&size=${SIZE},${SIZE}&format=jpg&f=image`;
    const tile = el("image", { "data-key": AERIAL(2026) + query, x: a[0], y: a[1], width: c[0] - a[0] + .3, height: c[1] - a[1] + .3, preserveAspectRatio: "none", class: "aerial" });
    // loaded only once the tile is put on the map; if the check cannot run, the 2022 picture, which is complete, is shown
    tile.load = () => stitched(query).catch(() => AERIAL(2022) + query).then(href => tile.setAttribute("href", href));
    to.appendChild(tile);
  }
}
// eThekwini's own street map: roads, parcels and street numbers, drawn by the municipality's server for the tiles in view.
const COUNCIL = "https://gis.durban.gov.za/server/rest/services/WebViewers/";
const pixelsPerMetre = () => { const c = $("#map").getScreenCTM(); return c ? Math.hypot(c.a, c.b) : 0; };
// Layer 18 is the municipality's boundary lines with their lengths: drawn only if ticked under Layers.
const councilMap = (b, to) => municipal(b, to, "EXT_Cadastral_Services", shown.has("measure") && readable("measure") ? "3,18" : "3", "aerial");
// The base map keeps the municipality's road names but not its solid black road lines: layer 3 is asked to draw its line as nothing.
function noRoadLines(service, layers) {
  if (service !== "EXT_Cadastral_Services" || !/^3(,|$)/.test(layers)) return "";
  const none = { showLabels: true, renderer: { type: "simple", symbol: { type: "esriSLS", style: "esriSLSNull", color: [0, 0, 0, 0], width: 0 } } };
  return "&dynamicLayers=" + encodeURIComponent(JSON.stringify(layers.split(",").map(Number).map(id => ({ id, source: { type: "mapLayer", mapLayerId: id }, ...(id === 3 ? { drawingInfo: none } : {}) }))));
}
const tileUrl = (service, layers, T, i, j) => `${COUNCIL}${service}/MapServer/export?bbox=${[i * T, j * T, (i + 1) * T, (j + 1) * T].map(n => n.toFixed(6)).join(",")}&bboxSR=4326&imageSR=3857&size=768,885&dpi=192&layers=show:${layers}${noRoadLines(service, layers)}&format=png32&transparent=true&f=image`;
function municipal(b, to, service, layers, cls) {   // square-ish pictures drawn by the municipality's server for what is in view
  const ppm = pixelsPerMetre(); if (!ppm) return;
  let T = 0.0005;
  while (T < 0.008 && T * K * ppm < 256) T *= 2;   // wider tiles than this and the server leaves the roads off   // about 256 to 512 screen pixels a tile, so its lettering stays readable
  const lo = v => Math.floor(v / T);
  while ((lo(b.east) - lo(b.west) + 1) * (lo(b.north) - lo(b.south) + 1) > 48) T *= 2;
  for (let i = lo(b.west); i <= lo(b.east); i++) for (let j = lo(b.south); j <= lo(b.north); j++) {
    const a = local([i * T, (j + 1) * T]), c = local([(i + 1) * T, j * T]);
    to.appendChild(el("image", { href: tileUrl(service, layers, T, i, j), x: a[0], y: a[1], width: c[0] - a[0] + .3, height: c[1] - a[1] + .3, preserveAspectRatio: "none", class: cls }));
  }
}
const BASES = { council: councilMap, satellite: aerial };
const MAP_NAMES = { council: "eThekwini map", satellite: "Satellite" };
const FAR_KEY = 100;   // metres on the distance key
// The distance key: the longest round length that fits in about a hundred pixels.
function scaleKey() {
  const ppm = pixelsPerMetre(), key = $("#scalekey");
  key.hidden = !ppm; if (!ppm) return;
  const m = [50000, 20000, 10000, 5000, 2000, 1000, 500, 200, 100, 50, 20, 10, 5].find(n => n * ppm <= 110) || 5;
  $("#map").parentNode.classList.toggle("far", m >= FAR_KEY);   // from here up, buildings and street numbers are left off
  key.style.width = Math.round(m * ppm) + "px"; key.textContent = m < 1000 ? m + " m" : m / 1000 + " km";
}
// Municipal overlays: all off until ticked. key: name, what it shows, map service, its layers.
const CAD = "EXT_Cadastral_Services", MOB = "Mobile_Services", OPEN = "Open_Spaces", ELEC = "Electrical_Services";
const OVERLAYS = {
  zoning: ["Zoning", "What each property may be used for under the town planning scheme.", CAD, "28"],
  erf: ["Erf numbers", "Registered property (erf and portion) numbers. Zoom in.", CAD, "17"],
  wards: ["Wards", "2026 municipal ward boundaries and numbers.", CAD, "36"],
  suburbs: ["Suburbs", "Suburb boundaries and names.", CAD, "19"],
  leases: ["Leases", "Municipal land that is leased out.", CAD, "16"],
  muni: ["Municipal land", "Land the municipality owns.", OPEN, "2"],
  open: ["Open spaces", "Parks and public open space.", OPEN, "5"],
  moss: ["Nature areas", "The Metropolitan Open Space System: protected natural land.", MOB, "40"],
  water: ["Water mains", "Municipal water pipes. Zoom in.", MOB, "44"],
  lines: ["Power lines", "Overhead lines and underground cables.", ELEC, "3,4,5,6,7,8"],
  lights: ["Streetlights", "Streetlight positions. Zoom right in.", ELEC, "0"],
  subs: ["Substations", "Substations and switch pillars. Zoom right in.", ELEC, "11,12"],
  beacons: ["Boundary beacons", "Surveyed corner pegs of properties. Zoom right in.", CAD, "13"],
  student: ["Student accommodation", "Areas recorded for student housing.", CAD, "23"],
  billboards: ["Billboards", "Approved advertising billboards.", CAD, "24"]
};
let shown = new Set(), above = null;
function overlayTiles(b) {   // one picture set per municipal service, whatever is ticked on it
  if (!above) return;
  if (!liveOverlays()) { tiles(b, above, savedOverlays); credit(); return; }
  const by = overlayGroups(readable);
  tiles(b, above, (box, to) => { for (const [service, layers] of by) municipal(box, to, service, layers.join(","), "aerial"); });
}
function overlayGroups(wanted = () => true) {
  const by = new Map();
  for (const k of shown) { const o = wanted(k) && OVERLAYS[k]; if (o) by.set(o[2], [...(by.get(o[2]) || []), o[3]]); }
  return by;
}
const bounds = (points, pad) => ({ west: Math.min(...points.map(p => p[0])) - pad, east: Math.max(...points.map(p => p[0])) + pad, south: Math.min(...points.map(p => p[1])) - pad, north: Math.max(...points.map(p => p[1])) + pad });
/* ---------- saved overlays: the master administrator fetches an area once, everyone else sees overlays from that copy only ---------- */
let kept = { areas: [], have: {} }, keptAsked = false;
const liveOverlays = () => !!(S && S.me && S.me.master);
const keptHas = key => (kept.sets[key] = kept.sets[key] || new Set(kept.have[key] || [])).size;
function setKept(next) { kept = { areas: next.areas || [], have: next.have || {}, sets: {} }; savedList(); savedNote(); if (view) refreshTiles(); }
async function loadKept() { try { setKept(await api("GET", "api/overlays")); } catch { keptAsked = false; /* try again with the next update */ } }
const levelsFor = k => ((UPTO[k] || OVERLAY_FAR) <= 300 ? [0.002] : (UPTO[k] || OVERLAY_FAR) <= 600 ? [0.002, 0.004] : [0.002, 0.004, 0.008]);
function savedOverlays(b, to) {
  const ppm = pixelsPerMetre(); if (!ppm || !kept.sets) return;
  let want = 0.002; while (want < 0.008 && want * K * ppm < 256) want *= 2;
  for (const k of Object.keys(OVERLAYS)) {   // in this order, so filled areas lie under lines and points
    if (!shown.has(k) || !readable(k)) continue;
    const T = levelsFor(k).filter(t => t <= want).pop(), key = k + "/" + T.toFixed(3);
    if (!keptHas(key)) continue;
    const lo = v => Math.floor(v / T);
    for (let i = lo(b.west); i <= lo(b.east); i++) for (let j = lo(b.south); j <= lo(b.north); j++) {
      if (!kept.sets[key].has(i + "_" + j)) continue;
      const a = local([i * T, (j + 1) * T]), c = local([(i + 1) * T, j * T]);
      to.appendChild(el("image", { href: `overlays/${key}/${i}_${j}.png`, x: a[0], y: a[1], width: c[0] - a[0] + .3, height: c[1] - a[1] + .3, preserveAspectRatio: "none", class: "aerial" }));
    }
  }
}
function savedNote() {
  const note = $("#ovnote"); if (!note) return;
  note.textContent = liveOverlays() ? "" : kept.areas.length ? "Saved for: " + kept.areas.map(a => a.name).join(", ") + "." : "None saved yet. The master administrator saves them by area.";
}
const tiles = (b, to, make_ = BASES[mapMode]) => {   // pictures already on the map stay put, so panning does not flash
  const next = el("g", {}); make_(b, next);
  const key = i => i.getAttribute("data-key") || i.getAttribute("href");
  const want = new Map([...next.children].map(i => [key(i), i]));
  // A picture that stays is never taken out and put back: the iPhone then stops drawing it.
  for (const old of [...to.children]) if (!want.delete(key(old))) old.remove();
  to.append(...want.values());
  for (const i of want.values()) if (i.load) i.load();
};
/* ---------- outlines beyond the saved map: fetched by this device as the map moves, kept on it for 30 days, for looking only ---------- */
const OUTLINES = "https://gis.durban.gov.za/server/rest/services/WebViewers/";
const CELL = 0.004, KEEP = 30 * 86400000;   // a cell is roughly 390 m by 440 m
const cells = new Map(), asked = new Map(), queue = []; let extra = null, drawn = new Set(), busy = 0, idb = null;
const cellStore = mode => {
  idb = idb || new Promise((ok, bad) => { const r = indexedDB.open("nw-outlines", 1); r.onupgradeneeded = () => r.result.createObjectStore("cells"); r.onsuccess = () => ok(r.result); r.onerror = () => bad(r.error); });
  return idb.then(db => db.transaction("cells", mode).objectStore("cells"));
};
const saved = key => cellStore("readonly").then(s => new Promise(ok => { const r = s.get(key); r.onsuccess = () => ok(r.result); r.onerror = () => ok(); })).catch(() => {});
const save = (key, v) => cellStore("readwrite").then(s => s.put(v, key)).catch(() => {});
async function rings(layer, box, field) {
  const r = await fetch(OUTLINES + layer + "/query?" + new URLSearchParams({ where: "1=1", geometry: box, geometryType: "esriGeometryEnvelope", spatialRel: "esriSpatialRelIntersects", inSR: "4326", outSR: "4326", outFields: field || "OBJECTID", geometryPrecision: "6", maxAllowableOffset: "0.000004", f: "json" }), { signal: AbortSignal.timeout(30000) });
  const j = await r.json(); if (!r.ok || j.error) throw new Error("refused");
  // Road reserves and the like run for kilometres: only property-sized shapes are kept.
  const kept = (j.features || []).map(f => [f.geometry && f.geometry.rings && f.geometry.rings[0], field ? String((f.attributes || {})[field] || "").trim() : ""]).filter(([g]) => { if (!g || g.length < 3) return false; const x = g.map(p => p[0]), y = g.map(p => p[1]); return (Math.max(...x) - Math.min(...x)) * K < 500 && (Math.max(...y) - Math.min(...y)) * 110850 < 500; });
  return field ? { rings: kept.map(k => k[0]), nums: kept.map(k => k[1]) } : kept.map(k => k[0]);
}
async function loadCell(key) {
  asked.set(key, Date.now());
  const v = await cellData(key); if (!v) return;
  cells.set(key, v); paintCell(v);
}
async function cellData(key) {   // from the device if it is fresh, otherwise from the municipality
  let v = await saved(key);
  if (!v || !v.nums || Date.now() - v.at > KEEP) {
    const [i, j] = key.split(",").map(Number), box = [i * CELL, j * CELL, (i + 1) * CELL, (j + 1) * CELL].map(n => n.toFixed(6)).join(",");
    try {
      const [lots, houses] = await Promise.all([rings("EXT_Cadastral_Services/MapServer/17", box, "STRNUM"), rings("Open_Spaces/MapServer/3", box)]);
      v = { at: Date.now(), lots: lots.rings, nums: lots.nums, houses }; save(key, v);
    } catch { /* an older copy beats nothing; otherwise ask again later */ }
  }
  return v;
}
function nextCells() { while (busy < 2 && queue.length) { busy++; loadCell(queue.shift()).finally(() => { busy--; nextCells(); }); } }
function outlines(b) {
  if (!extra || (b.east - b.west) * K > 1200 || (b.north - b.south) * 110850 > 1800) return;   // zoomed too far out to ask
  const want = [], mid = [(b.west + b.east) / 2 / CELL - .5, (b.south + b.north) / 2 / CELL - .5];
  for (let i = Math.floor(b.west / CELL); i <= Math.floor(b.east / CELL); i++) for (let j = Math.floor(b.south / CELL); j <= Math.floor(b.north / CELL); j++) want.push([i, j]);
  want.sort((p, q) => Math.hypot(p[0] - mid[0], p[1] - mid[1]) - Math.hypot(q[0] - mid[0], q[1] - mid[1]));
  queue.length = 0;   // only what is in view now still matters
  for (const [i, j] of want.slice(0, 48)) { const key = i + "," + j; if (!cells.has(key) && !(Date.now() - asked.get(key) < 60000)) queue.push(key); }
  nextCells();
}
const within = (p, r) => { let c = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) if ((r[i][1] > p[1]) !== (r[j][1] > p[1]) && p[0] < (r[j][0] - r[i][0]) * (p[1] - r[i][1]) / (r[j][1] - r[i][1]) + r[i][0]) c = !c; return c; };
function paintCell(v) {   // anything already on the saved map is left to it
  if (!extra) return;
  const known = S.map ? S.map.parcels.concat(street ? street.parcels : []) : [];
  for (const [list, cls] of [[v.lots, "lot"], [v.houses, "roof"]]) for (const [at, g] of list.entries()) {
    const key = cls + g[0] + ":" + g.length; if (drawn.has(key)) continue;
    drawn.add(key);
    const c = Geo.centre(g); if (known.some(p => within(c, p.ring))) continue;
    extra.appendChild(poly(g, cls));
    if (cls === "lot" && v.nums && v.nums[at]) numberLabel(g, v.nums[at], extra);
  }
}

// Where a point on the screen is, as [longitude, latitude].
function geoAt(cx, cy) { const p = M.inverse().transformPoint(toMap(cx, cy)); return [(p.x + view.ox) / K, -(p.y + view.oy) / 110850]; }

/* ---------- the area around the person, saved ahead on this device: their GPS spot while that is on, otherwise their home ---------- */
const AROUND = 1200;   // metres
let cacheTimer = 0, caching = "";
function cacheSoon() { clearTimeout(cacheTimer); cacheTimer = setTimeout(cacheAround, 4000); }
function around(T, c, radius) {   // the picture squares of one size that come within the radius
  const out = [], dx = radius / K, dy = radius / 110850, lo = v => Math.floor(v / T);
  for (let i = lo(c[0] - dx); i <= lo(c[0] + dx); i++) for (let j = lo(c[1] - dy); j <= lo(c[1] + dy); j++) {
    const x = Math.max(i * T, Math.min(c[0], (i + 1) * T)), y = Math.max(j * T, Math.min(c[1], (j + 1) * T));
    if (Math.hypot((x - c[0]) * K, (y - c[1]) * 110850) <= radius) out.push([i, j]);
  }
  return out;
}
async function cacheAround() {
  try { if (!navigator.serviceWorker.controller) return; } catch { return; }
  if (document.hidden || (navigator.connection && navigator.connection.saveData)) return;
  const home = S.map && S.me && S.map.parcels.find(p => p.id === S.me.pid), c = (gps && gps.at) || (home && Geo.centre(home.ring));
  if (!c) return;
  const base = shown.has("measure") ? "3,18" : "3";
  // only what the map would ask for at each picture size: `at` is a typical view width, in metres, for that size
  const over = !liveOverlays() ? [] : [[0.004, 400], [0.002, 220]].map(([T, at]) => [T, [...overlayGroups(k => (UPTO[k] || OVERLAY_FAR) >= at)].map(([service, layers]) => [service, layers.join(",")])]);
  const key = [Math.round(c[0] * K / 300), Math.round(c[1] * 110850 / 300), base, over.join(";")].join("|");
  let done = {}; try { done = JSON.parse(localStorage.getItem("nw.cached")) || {}; } catch { /* start again */ }
  if (caching === key || Date.now() - done[key] < KEEP / 2) return;
  caching = key;
  const jobs = [], add = (service, layers, T, radius) => { for (const [i, j] of around(T, c, radius)) jobs.push(tileUrl(service, layers, T, i, j)); };
  for (const T of [0.008, 0.004, 0.002, 0.001]) add("EXT_Cadastral_Services", T > 0.002 ? "3" : base, T, AROUND);
  for (const [T, groups] of over) for (const [service, layers] of groups) add(service, layers, T, AROUND);
  add("EXT_Cadastral_Services", base, 0.0005, 300);   // the closest zoom only near by: there are very many of these
  const cellsNear = around(CELL, c, AROUND).map(([i, j]) => i + "," + j);
  let failed = 0;
  const worker = async () => {   // two at a time, and it stops if the app is put away or the area changes
    while (caching === key && !document.hidden && failed < 10) {
      if (jobs.length) { try { const r = await fetch(jobs.shift(), { mode: "cors", credentials: "omit" }); await r.blob(); if (!r.ok) failed++; } catch { failed++; } }
      else if (cellsNear.length) { if (!await cellData(cellsNear.shift())) failed++; }
      else return;
    }
  };
  await Promise.all([worker(), worker()]);
  if (caching !== key) return;
  caching = "";
  if (!jobs.length && !cellsNear.length && !failed) { done[key] = Date.now(); try { localStorage.setItem("nw.cached", JSON.stringify(done)); } catch { /* it will simply check again */ } }
}
try {   // only on https; a sandboxed frame refuses even to be asked
  if (navigator.serviceWorker) {
    navigator.serviceWorker.register("sw.js").catch(() => {});
    navigator.serviceWorker.addEventListener("controllerchange", cacheSoon);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) cacheSoon(); });
  }
} catch { /* the map still loads as before */ }

/* ---------- phone GPS and compass: asked for on a tap, used on this device only, never sent anywhere ---------- */
let gps = null;   // { watch, follow, at, accuracy, heading }
const touch = () => matchMedia("(pointer:coarse)").matches;
function drawMe() {
  document.querySelectorAll(".me").forEach(e => e.remove());
  if (!gps || !gps.at || !world) return;
  const [x, y] = local(gps.at), g = world.appendChild(el("g", { class: "me" }));
  if (gps.accuracy) g.appendChild(el("circle", { class: "me-ring", cx: x, cy: y, r: Math.min(gps.accuracy, 200) }));
  g.appendChild(el("circle", { class: "me-dot", cx: x, cy: y, r: 4 }));
}
function followMe() {   // turn the way the phone points, and keep the person in the middle
  if (!gps || !gps.follow || !view || area) return;
  if (gps.heading !== undefined) { const d = ((((-gps.heading - angle) % 360) + 540) % 360) - 180; if (Math.abs(d) > 2) rotate(d); }
  if (!gps.at) return;
  const [x, y] = local(gps.at), p = M.transformPoint(new DOMPoint(x, y));
  view.x = p.x - view.w / 2; view.y = p.y - view.h / 2; setBox(); areaMoved();
}
function heading(e) {
  const h = typeof e.webkitCompassHeading === "number" ? e.webkitCompassHeading : e.absolute && typeof e.alpha === "number" ? 360 - e.alpha : null;
  if (h === null || !gps) return;
  gps.heading = (h + ((screen.orientation && screen.orientation.angle) || window.orientation || 0) + 360) % 360; followMe();
}
function stopMe() {
  if (!gps) return;
  navigator.geolocation.clearWatch(gps.watch); removeEventListener("deviceorientation", heading); removeEventListener("deviceorientationabsolute", heading);
  gps = null; $("#nbtn").setAttribute("aria-pressed", "false"); drawMe();
}
async function startMe() {
  if (!window.isSecureContext || !navigator.geolocation) return toast("GPS and compass work only on the https address.");
  // The iPhone asks for the compass only in answer to a tap, so this comes first.
  let compass = true;
  if (window.DeviceOrientationEvent && DeviceOrientationEvent.requestPermission) compass = await DeviceOrientationEvent.requestPermission().then(r => r === "granted").catch(() => false);
  if (gps) return;
  gps = { follow: true }; $("#nbtn").setAttribute("aria-pressed", "true");
  if (compass) { addEventListener("ondeviceorientationabsolute" in window ? "deviceorientationabsolute" : "deviceorientation", heading); }
  else toast("Compass not allowed. Showing your position only.");
  let first = true;
  gps.watch = navigator.geolocation.watchPosition(pos => {
    if (!gps) return;
    gps.at = [pos.coords.longitude, pos.coords.latitude]; gps.accuracy = pos.coords.accuracy;
    if (first && gps.follow && view) { first = false; zoom(Math.min(1, 250 / view.w)); }
    drawMe(); followMe(); if (!caching) cacheSoon();
  }, err => { toast(err.code === 1 ? "Location not allowed. Allow it in your browser's settings." : "Your position could not be found."); if (err.code === 1) stopMe(); }, { enableHighAccuracy: true, maximumAge: 2000, timeout: 20000 });
}
function compassTap() {
  if (!touch()) return rotate(-angle);
  if (gps && gps.follow) { stopMe(); return rotate(-angle); }
  if (gps) { gps.follow = true; $("#nbtn").setAttribute("aria-pressed", "true"); return followMe(); }
  rotate(-angle); startMe();
}

/* ---------- choosing an area to add ---------- */
let area = false, base = null, areaTimer = 0;
// The circle's box on the ground. A circle covers the same ground however the map is turned.
function areaBox() {
  const r = $("#areabox").getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2, c = geoAt(x, y), edge = geoAt(x + r.width / 2, y);
  const m = Math.hypot((edge[0] - c[0]) * K, (edge[1] - c[1]) * 110850), dx = m / K, dy = m / 110850;
  return { west: c[0] - dx, east: c[0] + dx, south: c[1] - dy, north: c[1] + dy };
}
function sizeArea() {   // as large a circle as fits clear of the buttons
  const m = $(".mapbox").getBoundingClientRect(), d = Math.max(80, Math.min(m.width - 140, m.height - 24)) + "px", c = $("#areabox");
  c.style.width = d; c.style.height = d;
}
// The pictures for whatever is on the screen now: all four corners, because the map can be turned.
function refreshTiles() {
  const r = $("#map").getBoundingClientRect(); if (!base || !r.width || !r.height) return;
  const seen = bounds([geoAt(r.left, r.top), geoAt(r.right, r.top), geoAt(r.left, r.bottom), geoAt(r.right, r.bottom)], 0);
  scaleKey(); fitNumbers(); credit(); tiles(seen, base, BASES[baseMode()]); overlayTiles(seen); if (tab === "map") outlines(seen);
}
function areaMoved() {   // after every pan, zoom or turn
  if (!areaTimer) areaTimer = setTimeout(() => { areaTimer = 0; refreshTiles(); }, 250);
  if (!area) return;
  sizeArea();
  const b = areaBox(), w = Math.round((b.east - b.west) * K / 10) * 10, h = Math.round((b.north - b.south) * 110850 / 10) * 10, big = w > 1000 || h > 1000;
  $("#areatext").textContent = "Frame the area: circle " + Math.max(w, h) + " m across" + (big ? ". Zoom in (1 km at most)." : "");
  $("#areafind").disabled = big;
}
function areaMode(on) {
  area = on; if (on) stopMe();
  $("#areabar").hidden = !on; $("#areabox").hidden = !on; $(".mapbox").classList.toggle("picking", on);
  if (on) {   // start with a patch about 700 m across
    draw(true); sizeArea();
    const b = areaBox(); zoom(700 / Math.max((b.east - b.west) * K, (b.north - b.south) * 110850));
  }
}
function credit() {
  const c = $("#credit"), mode = baseMode(), ticked = [...shown].filter(k => k !== "measure" || mode === "council");
  const off = view ? ticked.filter(k => !readable(k)).length : 0;
  let hint = off ? (off < ticked.length ? " · Zoom in for more overlays" : " · Zoom in for overlays") : "";
  if (!hint && !liveOverlays() && ticked.some(k => k !== "measure") && above && !above.firstChild) hint = " · No saved overlays here";
  c.textContent = "";
  if (mode === "satellite") { c.textContent = "Aerial photos and outlines: eThekwini Municipality" + hint; return; }
  c.textContent = "Map: eThekwini Municipality" + hint;
}
function label(text, x, y, cls, along) {
  const t = el("text", { class: cls }); t.textContent = text; t.dataset.x = x; t.dataset.y = y; t.dataset.along = along || 0; t.dataset.road = along === undefined ? "" : "1";
  world.appendChild(t);
}
// Street numbers are written inside their own boundary: at the point furthest from every edge, sized so they fit there whichever
// way the map is turned (map units are metres), and left off when that is too small to read.
const SMALLEST_NUMBER = 7;   // screen pixels
function roomiest(pts) {
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]), x0 = Math.min(...xs), y0 = Math.min(...ys), w = Math.max(...xs) - x0, h = Math.max(...ys) - y0;
  let best = null;
  for (let i = 1; i < 12; i++) for (let j = 1; j < 12; j++) {
    const p = [x0 + w * i / 12, y0 + h * j / 12]; if (!within(p, pts)) continue;
    let d = Infinity;
    for (let k = 0; k < pts.length; k++) {
      const a = pts[k], b = pts[(k + 1) % pts.length], dx = b[0] - a[0], dy = b[1] - a[1], t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
      d = Math.min(d, Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy));
    }
    if (!best || d > best[2]) best = [p[0], p[1], d];
  }
  return best;
}
const fitNumber = (t, ppm) => { t.style.display = t.dataset.size * ppm < SMALLEST_NUMBER ? "none" : ""; };
let numberScale = 0;
function fitNumbers() {
  const ppm = pixelsPerMetre(); if (!ppm || Math.abs(ppm - numberScale) < numberScale / 50) return;
  numberScale = ppm; for (const t of document.querySelectorAll("#map text.num")) fitNumber(t, ppm);
}
function numberLabel(ring, text, to) {
  const spot = roomiest(ring.map(local)); if (!spot) return;
  const size = Math.min(5, spot[2] * .9 / Math.sqrt(.09 * text.length * text.length + .15));
  const t = el("text", { class: "num", transform: `translate(${spot[0]} ${spot[1]}) rotate(${-angle})` }); t.textContent = text;
  Object.assign(t.dataset, { x: spot[0], y: spot[1], along: 0, road: "", size });
  t.style.fontSize = size + "px"; t.style.strokeWidth = size * .25 + "px";
  const ppm = pixelsPerMetre(); if (ppm) fitNumber(t, ppm);
  to.appendChild(t);
}
function turn() {   // apply the rotation; names stay the right way up
  if (!world) return;
  world.setAttribute("transform", `matrix(${M.a} ${M.b} ${M.c} ${M.d} ${M.e} ${M.f})`);
  for (const t of world.querySelectorAll("text")) {
    let a = -angle;
    if (t.dataset.road) { const seen = (((+t.dataset.along + angle) % 360) + 540) % 360 - 180; a = +t.dataset.along + (Math.abs(seen) > 90 ? 180 : 0); }
    t.setAttribute("transform", `translate(${t.dataset.x} ${t.dataset.y}) rotate(${a})`);
  }
  $("#north").style.transform = `rotate(${angle}deg)`;
}
function rotate(deg, cx, cy) {
  if (!view) return;
  const r = $("#map").getBoundingClientRect(), p = toMap(cx ?? r.left + r.width / 2, cy ?? r.top + r.height / 2);
  M = new DOMMatrix().translate(p.x, p.y).rotate(deg).translate(-p.x, -p.y).multiply(M); angle += deg; turn(); areaMoved();
}
// The first sight of the map: my home in the middle, 1 km across the shorter side of the screen.
const START_PPM = 4; let atStart = true;   // pixels per metre: the map opens with the distance key at 20 m, with room for the layout to settle
// The outlines of the buildings standing on a property, and the one a person has said is theirs.
const buildingsOn = pid => (S.map ? Geo.buildingsOn(S.map.parcels.find(p => p.id === pid), S.map.buildings) : []);
const buildingOf = (pid, key) => (key ? buildingsOn(pid).find(r => Geo.buildingKey(r) === key) : undefined);
// The building under a tap, where the property has more than one (with one, the property is the building).
function buildingAt(pid, e) {
  const lot = buildingsOn(pid); if (lot.length < 2 || !world) return "";
  const q = toMap(e.clientX, e.clientY), at = M.inverse().transformPoint(new DOMPoint(q.x, q.y)), hit = lot.find(r => Geo.inside([at.x, at.y], r.map(local)));
  return hit ? Geo.buildingKey(hit) : "";
}
const outlineOf = (pid, key) => document.querySelector(key ? '#map polygon[data-bld="' + CSS.escape(key) + '"]' : '#map polygon[data-id="' + CSS.escape(pid) + '"]');
function startAtHome(m) {
  zoom(pixelsPerMetre() / START_PPM);
  const home = m.parcels.find(p => p.id === S.me.pid); if (!home) return;
  const own = buildingOf(S.me.pid, S.me.bld), c = M.transformPoint(new DOMPoint(...local(Geo.centre(own || home.ring))));
  view.x = c.x - view.w / 2; view.y = c.y - view.h / 2; setBox();
}
// The line every point of which is r metres from my property (map units are metres): its corners rounded, its sides pushed out by r.
let reachOf = null;
function ringRound(points, r) {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const side = list => list.reduce((h, p) => { while (h.length > 1 && (h[h.length - 1][0] - h[h.length - 2][0]) * (p[1] - h[h.length - 2][1]) - (h[h.length - 1][1] - h[h.length - 2][1]) * (p[0] - h[h.length - 2][0]) <= 0) h.pop(); h.push(p); return h; }, []).slice(0, -1);
  const hull = side(sorted).concat(side([...sorted].reverse()));
  const edges = hull.map((a, i) => { const b = hull[(i + 1) % hull.length], len = Math.hypot(b[0] - a[0], b[1] - a[1]), n = [(b[1] - a[1]) / len * r, (a[0] - b[0]) / len * r]; return [[a[0] + n[0], a[1] + n[1]], [b[0] + n[0], b[1] + n[1]]]; });
  const at = p => p[0].toFixed(1) + " " + p[1].toFixed(1);
  return "M" + at(edges[0][0]) + edges.map((e, i) => "L" + at(e[1]) + `A${r} ${r} 0 0 1 ` + at(edges[(i + 1) % edges.length][0])).join("") + "Z";
}
function draw(refit) {
  const m = !S.map ? null : street ? { parcels: S.map.parcels.concat(street.parcels), buildings: S.map.buildings.concat(street.buildings), roads: S.map.roads.concat(street.roads || { name: street.name, lines: street.lines }) } : S.map, svg = $("#map");
  svg.textContent = ""; world = null; extra = null; drawn = new Set(); for (const [cls, mode] of [["sat", "satellite"], ["council", "council"]]) svg.parentNode.classList.toggle(cls, mapMode === mode);
  credit(); mapIcon();
  if (!m || !m.parcels.length) return;
  if (refit || !view) {
    let a = 1e12, b = 1e12, c = -1e12, d = -1e12;
    for (const p of m.parcels) for (const pt of p.ring) { const q = xy(pt); a = Math.min(a, q[0]); b = Math.min(b, q[1]); c = Math.max(c, q[0]); d = Math.max(d, q[1]); }
    view = { ox: a, oy: b, x: -10, y: -10, w: c - a + 20, h: d - b + 20 }; full = { ...view }; M = new DOMMatrix(); angle = 0;
  }
  world = svg.appendChild(el("g", {}));
  base = world.appendChild(el("g", {}));
  above = world.appendChild(el("g", { class: "overlays" }));
  extra = world.appendChild(el("g", { class: "extra" })); for (const v of cells.values()) paintCell(v);
  const reach = el("g", { class: "reachshape" });
  if (mapMode !== "council") tiles(bounds(m.parcels.flatMap(p => p.ring), 0.0006), base);   // the eThekwini tiles depend on the zoom: loaded for the view below
  const lived = new Set(S.neighbours.filter(n => !n.until && !n.bld).map(n => n.pid)),   /* the rest are coloured on their building */ fresh = new Set(street ? street.parcels.map(p => p.id) : []), noted = new Set((S.prefills || []).map(n => n.pid));
  for (const p of m.parcels) {
    const e = poly(p.ring, "parcel" + (fresh.has(p.id) ? " picked" : p.id === S.me.pid ? " mine" + (S.me.bld ? " inbld" : "") : lived.has(p.id) ? " has" : noted.has(p.id) ? " noted" : ""));
    e.dataset.id = p.id;
    const t = el("title", {}); t.textContent = p.address || "Property"; e.appendChild(t);
    world.appendChild(e);
  }
  const taken = new Set(S.neighbours.filter(n => !n.until && n.bld).map(n => n.bld));
  for (const r of m.buildings) {
    const key = Geo.buildingKey(r), e = poly(r, "house" + (key === S.me.bld ? " mine" : taken.has(key) ? " has" : ""));
    e.dataset.bld = key; world.appendChild(e);
  }
  const home = m.parcels.find(p => p.id === S.me.pid);
  if (home) {   // the area within my chosen distance: the outline thickened by that many metres (map units are metres)
    reachOf = home.ring.map(local); reach.appendChild(el("path", { d: ringRound(reachOf, +$("#radius").value) })); world.appendChild(reach);
  }
  for (const p of m.parcels) if ((S.alerts || []).includes(p.id)) world.appendChild(poly(p.ring, "halo"));
  const out = outagesBy();
  for (const p of m.parcels) for (const type of out.get(p.id) || []) world.appendChild(poly(p.ring, "outage " + type));
  for (const p of m.parcels) {   // street numbers
    const n = (p.address || "").match(/^\d+[A-Za-z]?/); if (!n) continue;
    numberLabel(p.ring, n[0], world);
  }
  for (const p of m.parcels) {   // how many units you can see are lived in, on a building that has them
    const units = new Set(S.neighbours.filter(n => n.pid === p.id && n.unit && !n.until).map(n => n.unit.toUpperCase()));
    if (p.id === S.me.pid && S.me.unit) units.add(S.me.unit.toUpperCase());
    if (units.size) { const c = local(Geo.centre(p.ring)); label(units.size + (units.size === 1 ? " unit" : " units"), c[0], c[1] - 7, "units"); }
  }
  const recent = new Set((S.incidents || []).filter(i => Date.parse(i.at) > Date.now() - 86400e3).map(i => i.pid));
  for (const p of m.parcels) if (recent.has(p.id)) { world.appendChild(poly(p.ring, "incident")); const c = local(Geo.centre(p.ring)); label("\u26A0", c[0], c[1] - 1, "incicon"); }
  for (const p of m.parcels) if (out.has(p.id)) { const c = local(Geo.centre(p.ring)); label(out.get(p.id).map(t => OUTAGE_ICON[t]).join(""), c[0], c[1] + 7, "outicon"); }
  for (const road of m.roads) {   // street name on the road's longest straight stretch
    let best = null;
    for (const line of road.lines) for (let i = 1; i < line.length; i++) { const a = local(line[i - 1]), b = local(line[i]), len = Math.hypot(b[0] - a[0], b[1] - a[1]); if (!best || len > best.len) best = { a, b, len }; }
    if (best) label(road.name, (best.a[0] + best.b[0]) / 2, (best.a[1] + best.b[1]) / 2, "street", Math.atan2(best.b[1] - best.a[1], best.b[0] - best.a[0]) * 180 / Math.PI);
  }
  drawMe(); turn(); setBox();
  if (refit) { const wide = shortSide(); if (wide > OVERLAY_FAR) zoom(OVERLAY_FAR / wide); }
  if (atStart && shortSide()) { atStart = false; startAtHome(m); }
  areaMoved();
}
// Zooming out is not limited in practice. Municipal overlays and measurements are drawn only close enough to be read (metres across the
// shorter side of the screen), and beyond COUNCIL_FAR the eThekwini map comes out blank, so its aerial photos stand in. MOST only keeps the sums sane.
const OVERLAY_FAR = 1200, COUNCIL_FAR = 3000, MOST = 100000;
const overlaysFit = () => shortSide() <= OVERLAY_FAR + 1;
// Some become unreadable much sooner. Metres across a phone-wide (390 pixel) view up to which each is drawn; a bigger screen shows more
// ground before they go. Anything not listed (areas, boundaries, pipes) stays readable up to OVERLAY_FAR.
const UPTO = { beacons: 200, erf: 250, measure: 250, lights: 300, lines: 600, subs: 600 };
const across = () => { const ppm = pixelsPerMetre(); return ppm ? 390 / ppm : 0; };
const readable = k => overlaysFit() && across() <= (UPTO[k] || Infinity) + 1;
const baseMode = () => mapMode === "council" && shortSide() > COUNCIL_FAR ? "satellite" : mapMode;
const shortSide = () => { const r = $("#map").getBoundingClientRect(), ppm = pixelsPerMetre(); return ppm ? Math.min(r.width, r.height) / ppm : 0; };
function zoom(f, cx, cy) {
  if (!view) return;
  if (f > 1) { const wide = shortSide(); if (wide) f = Math.max(1, Math.min(f, MOST / wide)); }
  const r = $("#map").getBoundingClientRect(), pt = toMap(cx ?? r.left + r.width / 2, cy ?? r.top + r.height / 2);
  const w = Math.max(30, view.w * f), k = w / view.w;
  view.x = pt.x - (pt.x - view.x) * k; view.y = pt.y - (pt.y - view.y) * k; view.w = w; view.h *= k; setBox(); areaMoved();
}
function toMap(cx, cy) { const s = $("#map"), p = s.createSVGPoint(); p.x = cx; p.y = cy; return p.matrixTransform(s.getScreenCTM().inverse()); }
const pointers = new Map(); let moved = 0, downOn = null;
const TWIST = 15; let twist = 0, turning = false;   // two fingers turn the map only after a deliberate twist
$("#map").addEventListener("pointerdown", e => { if (e.isPrimary) pointers.clear();   // a first finger: anything still listed was never seen to lift
  twist = 0; turning = false;
  if (!pointers.size) { moved = 0; downOn = e.target.dataset.id || null; } else downOn = null; pointers.set(e.pointerId, [e.clientX, e.clientY]); $("#map").setPointerCapture(e.pointerId); });
$("#map").addEventListener("pointermove", e => {
  const old = pointers.get(e.pointerId); if (!old || !view) return;
  const other = [...pointers].find(([i]) => i !== e.pointerId);
  const a = toMap(...old), b = toMap(e.clientX, e.clientY);
  if (other) { const d0 = Math.hypot(old[0] - other[1][0], old[1] - other[1][1]), d1 = Math.hypot(e.clientX - other[1][0], e.clientY - other[1][1]); if (d0 && d1) { const mx = (e.clientX + other[1][0]) / 2, my = (e.clientY + other[1][1]) / 2;
    const was = toMap((old[0] + other[1][0]) / 2, (old[1] + other[1][1]) / 2), now = toMap(mx, my);   // two fingers drag the map too
    view.x -= now.x - was.x; view.y -= now.y - was.y; setBox(); zoom(d0 / d1, mx, my);
    let da = (Math.atan2(e.clientY - other[1][1], e.clientX - other[1][0]) - Math.atan2(old[1] - other[1][1], old[0] - other[1][0])) * 180 / Math.PI;
    da = ((da + 540) % 360) - 180;
    if (turning) rotate(da, mx, my); else { twist += da; turning = Math.abs(twist) > TWIST; } } }
  else { view.x -= b.x - a.x; view.y -= b.y - a.y; setBox(); areaMoved(); }
  moved += Math.hypot(e.clientX - old[0], e.clientY - old[1]);
  if (gps && gps.follow && moved > 8) { gps.follow = false; $("#nbtn").setAttribute("aria-pressed", "false"); } pointers.set(e.pointerId, [e.clientX, e.clientY]);
});
$("#map").addEventListener("pointerup", e => { pointers.delete(e.pointerId); if (!pointers.size && downOn && moved < 8) tap(downOn, buildingAt(downOn, e)); });
$("#map").addEventListener("pointercancel", e => pointers.delete(e.pointerId));
$("#map").addEventListener("lostpointercapture", e => { if (e.target === $("#map")) pointers.delete(e.pointerId); });
addEventListener("resize", areaMoved);
// Gestures on the map move only the map: never the page, never the browser's own zoom (iPhone ignores CSS for that).
for (const type of ["gesturestart", "gesturechange", "touchmove", "wheel"]) $(".mapbox").addEventListener(type, e => { if (e.target.type !== "range" && !e.target.closest("#layers")) e.preventDefault(); }, { passive: false });
$("#map").addEventListener("wheel", e => { e.preventDefault(); zoom(e.deltaY > 0 ? 1.15 : 0.87, e.clientX, e.clientY); }, { passive: false });
$("#zfit").onclick = () => draw(true);
/* ---------- my home and search: bring a property to the middle of the map ---------- */
// Turn and zoom so a property sits square in the middle of the free part of the map, with about a quarter of each neighbour round it.
// "free" is that part in screen pixels (the whole map unless a window covers some of it).
const NEIGHBOURS = 1.5;   // the property plus a quarter of the same size on every side
function frame(p, free) {
  const r = $("#map").getBoundingClientRect(); if (!view || !r.width || !r.height) return;
  free = free && free.right - free.left > 120 && free.bottom - free.top > 120 ? free : r;
  const pts = p.ring.map(local), spin = (q, a) => [q[0] * Math.cos(a) - q[1] * Math.sin(a), q[0] * Math.sin(a) + q[1] * Math.cos(a)];
  let box = null;   // the tightest rectangle round the property, lined up with one of its sides
  for (let i = 1; i < pts.length; i++) {
    const dx = pts[i][0] - pts[i - 1][0], dy = pts[i][1] - pts[i - 1][1]; if (Math.hypot(dx, dy) < 1) continue;
    const a = Math.atan2(dy, dx), q = pts.map(v => spin(v, -a)), xs = q.map(v => v[0]), ys = q.map(v => v[1]);
    const w = Math.max(...xs) - Math.min(...xs), h = Math.max(...ys) - Math.min(...ys);
    if (!box || w * h < box.w * box.h * .98) box = { a, w, h, mid: spin([(Math.max(...xs) + Math.min(...xs)) / 2, (Math.max(...ys) + Math.min(...ys)) / 2], a) };
  }
  if (!box) return;
  const fw = free.right - free.left, fh = free.bottom - free.top;
  const ways = [[0, box.w, box.h], [90, box.h, box.w]].map(([at, w, h]) => {
    const turnBy = ((((at - box.a * 180 / Math.PI - angle) % 180) + 270) % 180) - 90;
    return { turnBy, ppm: Math.min(fw / (w * NEIGHBOURS), fh / (h * NEIGHBOURS)) };
  }).sort((a, b) => b.ppm - a.ppm);
  const way = ways[1].ppm > ways[0].ppm * .9 && Math.abs(ways[1].turnBy) < Math.abs(ways[0].turnBy) ? ways[1] : ways[0];   // nearly as big: turn less
  const c = M.transformPoint(new DOMPoint(...box.mid)), ppm = Math.min(way.ppm, r.width / 30);
  M = new DOMMatrix().translate(c.x, c.y).rotate(way.turnBy).translate(-c.x, -c.y).multiply(M); angle += way.turnBy;
  view.w = r.width / ppm; view.h = r.height / ppm;
  view.x = c.x - (free.left + fw / 2 - r.left) / ppm; view.y = c.y - (free.top + fh / 2 - r.top) / ppm;
  setBox(); turn(); areaMoved();
  if (gps) { gps.follow = false; $("#nbtn").setAttribute("aria-pressed", "false"); }
}
// The property window sits along the bottom (upright) or the right (sideways), and the property is framed in what is left.
function frameBeside(p) {
  if (tab !== "map") return;
  $("#dlg").classList.add("prop"); $("#dlg").scrollTop = 0;
  const r = $("#map").getBoundingClientRect(), d = $("#dlg").getBoundingClientRect(), side = matchMedia("(orientation: landscape)").matches;
  frame(p, { left: r.left, top: r.top, right: side ? Math.min(r.right, d.left) : r.right, bottom: side ? r.bottom : Math.min(r.bottom, d.top) });
}
function goTo(pid, bld) {
  const p = view && S.map && S.map.parcels.find(x => x.id === pid); if (!p) return toast("That property is not on the map.");
  const own = buildingOf(pid, bld); frame(own ? { ring: own } : p);
  const e = outlineOf(pid, own ? bld : "");
  if (e) { e.classList.add("found"); setTimeout(() => e.classList.remove("found"), 4000); }
}
function search() {
  showReach(false); showLayers(false);
  const b = dialog("Search"), q = make("input"), list = make("div", "addr-list");
  q.type = "search"; q.placeholder = "Address or neighbour's name"; q.autocomplete = "off";
  q.setAttribute("aria-label", q.placeholder);
  q.oninput = () => {
    const t = q.value.trim().toLowerCase(); list.textContent = "";
    if (t.length < 2) return;
    // only what this person can already see: the map's addresses and their neighbours
    const found = new Map();
    for (const n of S.neighbours || []) if (n.name.toLowerCase().includes(t)) found.set(n.pid + n.name, [n.pid, n.name + ", " + addressName(n.pid), n.bld]);
    for (const p of S.map.parcels) if ((p.address || "").toLowerCase().includes(t)) found.set(p.address, [p.id, p.address]);   // several lots can share one street number
    for (const [pid, text, bld] of [...found.values()].slice(0, 8)) { const r = btn(text, "", () => { $("#dlg").close(); goTo(pid, bld); }); r.classList.add("addr-item"); list.appendChild(r); }
    if (!found.size) list.appendChild(make("p", "muted", "Nothing on the map matches."));
  };
  b.append(q, list, closeRow()); q.focus();
}
$("#homebtn").onclick = () => S.me.pid ? goTo(S.me.pid, S.me.bld) : toast("Add your address in My details first.");
$("#findbtn").onclick = search;
$("#rl").onclick = () => rotate(-15); $("#rr").onclick = () => rotate(15); $("#nbtn").onclick = compassTap;
// What is drawn on the map. Security alerts are not on the list: they always show.
const LAYERS = { parcels: "Property outlines", houses: "Buildings", around: "Surrounding outlines", labels: "Street names and numbers", people: "Resident colours", reach: "Who can see me ring", outages: "Water, power and internet outages", incidents: "Incident reports", scale: "Distance key" };
let hidden = new Set();
const ALWAYS_ON = ["parcels", "houses", "labels"];   // ticked every time the app opens, even if switched off last time
function applyLayers() { for (const k in LAYERS) $(".mapbox").classList.toggle("hide-" + k, hidden.has(k)); }
function showLayers(on) {
  $("#layers").hidden = !on; $("#layerbtn").setAttribute("aria-expanded", on); $("#layerbtn").setAttribute("aria-pressed", on);
  if (on) showReach(false);
}
for (const [key, name] of Object.entries(LAYERS)) {
  const row = make("label", "layer"), box = make("input", ""); box.type = "checkbox"; box.dataset.layer = key;
  box.onchange = () => { box.checked ? hidden.delete(key) : hidden.add(key); applyLayers(); api("PUT", "api/prefs", { hide: [...hidden] }).catch(() => {}); };
  row.append(box, " " + name); $("#layers").appendChild(row);
}
// A legend beside each overlay, from the municipality's own key for those layers (symbols only: nothing about the area or the person).
const legends = new Map(), legendRows = [];
function legendOf(service) {
  if (!legends.has(service)) legends.set(service, fetch(COUNCIL + service + "/MapServer/legend?f=json").then(r => r.json()).then(j => { if (!j.layers) throw new Error("no key"); return j.layers; }).catch(() => { legends.delete(service); return []; }));
  return legends.get(service);
}
const symbol = e => { const i = make("img"); i.alt = ""; i.src = "data:" + e.type + ";base64," + e.data; return i; };
function addLegend(row, service, ids) {
  const mark = make("span", "swatch"), key = make("details", "key"), title = make("summary"), list = make("div"), entry = { mark, key, title, list, service, ids, done: false };
  row.insertBefore(mark, row.lastChild); key.append(title, list); key.hidden = true; row.after(key); legendRows.push(entry);
}
function drawLegends() {
  for (const r of legendRows) if (!r.done) legendOf(r.service).then(layers => {
    const all = layers.filter(l => r.ids.includes(String(l.layerId))).flatMap(l => l.legend.map(e => ({ type: e.contentType, data: e.imageData, text: (e.label || "").trim() || l.layerName })));
    if (r.done || !all.length) return;
    r.done = true;
    const named = all.filter((e, i) => all.findIndex(x => x.data === e.data && x.text === e.text) === i);
    r.mark.replaceChildren(...named.filter((e, i) => named.findIndex(x => x.data === e.data) === i).slice(0, 3).map(symbol));
    if (named.length < 2) return;
    r.key.hidden = false; r.title.textContent = "Legend (" + named.length + ")";
    r.key.ontoggle = () => { if (r.key.open && !r.list.childElementCount) for (const e of named) { const line = make("div"); line.append(symbol(e), make("span", "", e.text)); r.list.appendChild(line); } };
  });
}
{   // off unless ticked, so it is saved with the overlays
  const row = make("label", "layer over"), box = make("input", ""), text = make("span", "", "Boundary measurements"); box.type = "checkbox"; box.dataset.over = "measure";
  text.appendChild(make("small", "muted", "Municipal boundary lines with their lengths (eThekwini map)."));
  box.onchange = () => { box.checked ? shown.add("measure") : shown.delete("measure"); refreshTiles(); cacheSoon(); api("PUT", "api/prefs", { over: [...shown] }).catch(() => {}); };
  row.append(box, text); $("#layers").appendChild(row); addLegend(row, CAD, ["18"]);
}
$("#layers").appendChild(make("small", "muted", "Security alerts always show."));
$("#layers").appendChild(make("strong", "overhead", "Municipal overlays"));
$("#layers").appendChild(Object.assign(make("small", "muted"), { id: "ovnote" }));
for (const [key, [name, about, service, ids]] of Object.entries(OVERLAYS)) {
  const row = make("label", "layer over"), box = make("input", ""), text = make("span", "", name); box.type = "checkbox"; box.dataset.over = key;
  text.appendChild(make("small", "muted", about));
  box.onchange = () => { box.checked ? shown.add(key) : shown.delete(key); refreshTiles(); cacheSoon(); api("PUT", "api/prefs", { over: [...shown] }).catch(() => {}); };
  row.append(box, text); $("#layers").appendChild(row); addLegend(row, service, ids.split(","));
}
$("#layerbtn").onclick = () => { drawLegends(); for (const box of $("#layers").querySelectorAll("input")) box.checked = box.dataset.over ? shown.has(box.dataset.over) : !hidden.has(box.dataset.layer); showLayers($("#layers").hidden); };
function showReach(on) {
  if (on) showLayers(false);
  $("#reach").hidden = !on; $("#reachbtn").setAttribute("aria-expanded", on); $("#reachbtn").setAttribute("aria-pressed", on);
}
$("#reachbtn").onclick = () => showReach($("#reach").hidden);
$("#map").addEventListener("pointerdown", () => { showReach(false); showLayers(false); });
$("#radius").oninput = () => { $("#rval").textContent = $("#radius").value; const z = document.querySelector(".reachshape path"); if (z) z.setAttribute("d", ringRound(reachOf, +$("#radius").value)); };
$("#radius").onchange = () => act("PUT", "api/sharing", { radius: +$("#radius").value }, "Distance saved.");
$("#shareadmin").onchange = () => act("PUT", "api/sharing", { shareAdmin: $("#shareadmin").checked }, "Saved.");
// The button's picture is of the view on screen: a folded map, or a satellite over the aerial photos.
const MAP_ICONS = { council: "M9 4 3 6v14l6-2 6 2 6-2V4l-6 2-6-2ZM9 4v14M15 6v14", satellite: $("#satbtn path").getAttribute("d") };
const MAP_HINTS = { council: "Street map shown. Tap for satellite photos", satellite: "Satellite photos shown. Tap for the street map" };
function mapIcon() { const b = $("#satbtn"); $("#satbtn path").setAttribute("d", MAP_ICONS[mapMode]); b.dataset.label = mapMode === "satellite" ? "Satellite" : "Street map"; b.setAttribute("aria-label", MAP_HINTS[mapMode]); }
$("#satbtn").onclick = () => {   // one button, between the two maps
  const all = Object.keys(BASES); mapMode = all[(all.indexOf(mapMode) + 1) % all.length];
  draw(); toast(MAP_NAMES[mapMode]); api("PUT", "api/prefs", { map: mapMode }).catch(() => {});
};
function tap(id, bld) { if (!street && !area) property(id, bld); }

/* ---------- dialogs ---------- */
function dialog(title) {
  const b = $("#dbody"); b.textContent = ""; $("#dlg").classList.remove("prop"); b.appendChild(make("h2", "", title));
  if (!$("#dlg").open) $("#dlg").showModal();
  return b;
}
const closeRow = (...more) => { const r = make("div", "row"); r.append(...more, btn("Close", "", () => $("#dlg").close())); return r; };
function person(n) {
  const d = make("div", "person"); d.appendChild(make("strong", "", n.name));
  d.appendChild(make("div", "muted", [dwelling(n), lived(n)].filter(Boolean).join(" · ")));
  if (n.phone) { const a = make("a", "", n.phone); a.href = "tel:" + n.phone.replace(/[^+\d]/g, ""); d.appendChild(a); }
  if (n.email) { const a = make("a", "", n.email); a.href = "mailto:" + n.email; d.appendChild(a); }
  return d;
}
const verified = () => S.me.status === "verified";
// Action tiles: a large icon over a short label.
const ICONS = {
  note: '<path d="M5 3h10l4 4v14H5zM14 3v5h5M12 11v6M9 14h6"/>',
  invite: '<circle cx="9" cy="8" r="4"/><path d="M2 21c0-4 3-6 7-6s7 2 7 6M19 8v6M16 11h6"/>',
  report: '<path d="M5 21V4M5 4h12l-2 4 2 4H5"/>',
  alarm: '<path d="M12 3 2 20h20zM12 10v4M12 17.5v.5"/>',
  check: '<path d="m4 12 5 5L20 6"/>',
  home: '<path d="M3 11 12 3l9 8M5 9.5V21h14V9.5"/>',
  street: '<circle cx="12" cy="5" r="2.5"/><path d="M8 14v-3a4 4 0 0 1 8 0v3M10 14v7h4v-7M4 17c-1 .5-1.500 1-1.500 1.500C2.500 20 6.700 21 8 21M20 17c1 .5 1.500 1 1.500 1.500 0 1.500-4.200 2.500-5.500 2.500"/>',
  water: '<path d="M12 3s-6 7-6 11.5a6 6 0 0 0 12 0C18 10 12 3 12 3z"/>',
  power: '<path d="M13 2 4 14h7l-1 8 9-12h-7z"/>',
  internet: '<path d="M3 9a14 14 0 0 1 18 0M6.5 12.5a9 9 0 0 1 11 0M10 16a4 4 0 0 1 4 0M12 19.5v.1"/>'
};
function tile(icon, label, fn, cls) {
  const b = btn("", "tile-btn " + (cls || ""), fn);
  b.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + ICONS[icon] + "</svg>";
  b.appendChild(make("span", "", label));
  return b;
}
// Google's own address for opening Street View: no key, no cost. Nothing goes to Google until it is tapped.
const streetView = ([lon, lat]) => "https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=" + lat.toFixed(6) + "," + lon.toFixed(6);
const tiles3 = list => { const d = make("div", "tilegrid"); d.append(...list); return d; };
// The property being looked at stays lit on the map while its window is open.
const unpick = () => document.querySelectorAll("#map polygon.picked-now").forEach(e => e.classList.remove("found", "picked-now"));
$("#dlg").addEventListener("close", unpick);
function property(id, bld) {
  const p = S.map.parcels.find(x => x.id === id); if (!p) return;
  const ring = buildingsOn(id).length > 1 ? buildingOf(id, bld) : undefined; if (!ring) bld = "";
  const title = p.address || "Property without a number", b = dialog(title), here = S.neighbours.filter(n => n.pid === id), mine = id === S.me.pid;
  const head = make("div", "phead"), names = make("div"), x = btn("\u2715", "pclose", () => $("#dlg").close());
  x.setAttribute("aria-label", "Close"); x.title = "Close";
  names.appendChild(b.querySelector("h2"));
  if (mine) names.appendChild(make("span", "chip", bld && bld === S.me.bld ? "Your building" : "Your property"));
  else if (here.length) names.appendChild(make("span", "chip", here.length === 1 ? "1 neighbour" : here.length + " neighbours"));
  head.append(names, x); b.appendChild(head);
  if ((S.alerts || []).includes(id)) {
    const box = make("div", "pnote alarm"); box.appendChild(make("strong", "", "Suspicious activity was reported here."));
    for (const r of (S.alertBy || []).filter(r => r.pid === id)) box.appendChild(make("div", "muted", "Reported by " + byWhom(r) + " at " + clock(r.at)));
    b.appendChild(box);
  }
  for (const o of (S.outages || []).filter(o => o.pid === id)) b.appendChild(make("div", "pnote", outageText(o)));
  for (const i of (S.incidents || []).filter(i => i.pid === id)) b.appendChild(incidentCard(i));
  if ((S.armedAt || []).includes(id) && !mine) b.appendChild(btn("Report suspicious activity", "primary wide", () => suspicious(id)));
  const people = list => {
    let unit = null;
    for (const n of [...list].sort((a, b) => (a.unit || "").localeCompare(b.unit || "", undefined, { numeric: true }))) {
      if (n.unit && n.unit.toUpperCase() !== unit) { unit = n.unit.toUpperCase(); b.appendChild(make("h3", "unithead", "Unit " + n.unit)); }
      const d = person(n); d.appendChild(btn("Report these details", "", () => report(id, n))); b.appendChild(d);
    }
  };
  if (bld) {   // the tapped building first, then everyone else on the property
    const inside = here.filter(n => n.bld === bld), others = here.filter(n => n.bld !== bld);
    b.appendChild(make("h3", "unithead", "In this building"));
    if (inside.length) people(inside); else b.appendChild(make("p", "muted", mine && S.me.bld === bld ? "You are in this building." : "No neighbour you can see has chosen this building."));
    if (others.length) { b.appendChild(make("h3", "unithead", "Elsewhere on this property")); people(others); }
    if (mine) b.appendChild(btn(S.me.bld === bld ? "Not my building" : "This is my building", "wide" + (S.me.bld === bld ? "" : " primary"), async () => {
      const now = S.me.bld === bld ? "" : bld;
      if (await chooseBuilding(now)) property(id, bld);
    }));
  } else people(here);
  if (!mine && !here.length && !(S.prefills || []).some(n => n.pid === id)) b.appendChild(make("p", "muted", "Nothing to show. Details appear only for nearby neighbours who have an account, agreed to the privacy notice and been verified."));
  for (const n of (S.prefills || []).filter(n => n.pid === id)) b.appendChild(noteCard(n));
  if (mine && (S.me.master || verified())) outageButtons(b);
  const more = [];
  if (mine && S.me.alertUntil) more.push(tile("check", "Clear alert", clearAlert, "primary"));
  if (S.prefills) more.push(tile("note", "Add a note", () => note({ pid: id })));
  if ((S.invitable || []).some(x => x.pid === id)) more.push(tile("invite", "Invite", () => invite(id)));
  more.push(tile("report", "Report a concern", () => report(id)));
  if (S.me.master || verified()) more.push(tile("alarm", "Incident here", () => incident(id)));
  if (!mine) more.push(tile("home", "I live here", () => { $("#dlg").close(); openDetails(); myAddress.set(id, addressName(id)); }));
  more.push(tile("street", "Street View", () => window.open(streetView(Geo.centre(ring || p.ring)), "_blank", "noopener,noreferrer")));
  const grid = tiles3(more); if (more.length === 4 || more.length === 2) grid.classList.add("two"); b.appendChild(grid);
  unpick();
  const e = outlineOf(id, bld);
  if (e) e.classList.add("found", "picked-now");
  frameBeside(ring ? { ring } : p);
  $("#dlg").focus();   // no button starts out ringed
}
async function chooseBuilding(bld) {
  try {
    const next = await api("PUT", "api/building", { bld });
    S.me.bld = next.me.bld; buildingPick(); if (S.map) draw(); toast(S.me.bld ? "Saved: your building." : "Building cleared.");
    return true;
  } catch (e) { toast(e.message); return false; }
}
// My details: a small plan of my property to tap my building on. Shown only where there is more than one.
function buildingPick() {
  const box = $("#mbld"), lot = S.me.pid ? buildingsOn(S.me.pid) : [], parcel = S.map && S.map.parcels.find(p => p.id === S.me.pid);
  box.hidden = lot.length < 2 || !parcel; if (box.hidden) return;
  const all = parcel.ring.map(xy), xs = all.map(q => q[0]), ys = all.map(q => q[1]), ox = Math.min(...xs), oy = Math.min(...ys), w = Math.max(...xs) - ox, h = Math.max(...ys) - oy;
  const svg = el("svg", { viewBox: `-1 -1 ${w + 2} ${h + 2}`, role: "group", "aria-label": "Buildings on my property" });
  const shape = (ring, cls) => el("polygon", { points: ring.map(p => { const q = xy(p); return (q[0] - ox).toFixed(1) + "," + (q[1] - oy).toFixed(1); }).join(" "), class: cls });
  svg.appendChild(shape(parcel.ring, "lot"));
  lot.forEach((r, i) => {
    const key = Geo.buildingKey(r), on = key === S.me.bld, e = shape(r, "bldg");
    for (const [k, v] of Object.entries({ tabindex: 0, role: "button", "aria-pressed": on, "aria-label": "Building " + (i + 1) })) e.setAttribute(k, v);
    e.onclick = () => chooseBuilding(on ? "" : key); e.onkeydown = k => { if (k.key === "Enter" || k.key === " ") { k.preventDefault(); e.onclick(); } };
    svg.appendChild(e);
  });
  $("#mbldplan").textContent = ""; $("#mbldplan").appendChild(svg);
}
function appeal() {
  const b = dialog("Report abuse"), t = make("textarea"), err = make("p", "err"), who = make("select");
  who.add(new Option("Not about a particular person", ""));
  for (const a of (S.admins || []).filter(a => !a.master)) who.add(new Option(a.name, a.id));
  const field = (text, control) => { const l = make("label", "", text); l.appendChild(control); return l; };
  t.rows = 4; t.maxLength = 1000;
  b.append(make("p", "muted", "Goes to the master administrator only, with your name. Contact: " + (S.contact || "see the privacy notice") + "."), field("About", who), field("What happened", t), err,
    closeRow(btn("Send", "primary", async () => { try { await api("POST", "api/report", { kind: "abuse", target: who.value, text: t.value }); $("#dlg").close(); toast("Report sent."); } catch (e) { err.textContent = e.message; } })));
}
function report(pid, about, kind) {
  if (S.me.status === "suspended") return appeal();
  const b = dialog("Report a concern"), t = make("textarea"), err = make("p", "err"), type = make("select"), to = make("select"), who = make("select");
  const field = (text, control) => { const l = make("label", "", text); l.appendChild(control); return l; };
  if (verified() && (pid || about)) type.add(new Option("Wrong details", "data"));
  type.add(new Option("Suspicious information", "suspicious")); type.add(new Option("Abuse of power", "abuse"));
  if (kind) type.value = kind;
  const others = (S.admins || []).filter(a => a.id !== S.me.id);
  for (const a of others) { who.add(new Option(a.name + (a.master ? " (master)" : ""), a.id)); to.add(new Option(a.name + (a.master ? " (master)" : " (Street Admin)"), a.id)); }
  const master = (S.admins || []).find(a => a.master); to.add(new Option("All Street Admins and the master", "all")); if (master) to.value = master.id;
  const whoL = field("About which administrator", who), sync = () => { whoL.hidden = type.value !== "abuse"; };
  type.onchange = sync; sync(); t.rows = 4; t.maxLength = 1000;
  b.append(...(about ? [make("p", "muted", "About " + about.name + ".")] : []), field("Type", type), whoL, field("Send to", to), field("What happened", t),
    make("p", "muted", "Your name goes with the report. The master administrator always receives it."), err,
    closeRow(btn("Send", "primary", async () => {
      const abuse = type.value === "abuse";
      try { await api("POST", "api/report", { kind: type.value, to: to.value, pid: abuse ? "" : pid, target: abuse ? who.value : about && about.id, text: t.value }); $("#dlg").close(); toast("Report sent."); } catch (e) { err.textContent = e.message; }
    })));
}
// A second tap confirms anything that cannot be undone.
function sure(button, label, fn) { button.onclick = () => { if (button.dataset.sure) return fn(); button.dataset.sure = "1"; button.textContent = "Tap again: " + label; }; return button; }

/* ---------- water and power outages ---------- */
const OUTAGE_ICON = { water: "\u{1F4A7}", power: "\u26A1", internet: "\u{1F310}" }, OUTAGE_NAME = { water: "Water", power: "Power", internet: "Internet" };
const clock = at => new Date(at).toLocaleTimeString("en-GB", { timeZone: "Africa/Johannesburg", hour: "2-digit", minute: "2-digit" });
function outagesBy() {
  const by = new Map();
  for (const o of S.outages || []) by.set(o.pid, [...(by.get(o.pid) || []), o.type]);
  return by;
}
const byWhom = x => x.name ? x.name + (x.address ? ", " + x.address : "") : "";
const outageText = o => OUTAGE_ICON[o.type] + " " + OUTAGE_NAME[o.type] + " outage since " + clock(o.since) + (o.name ? ". Marked by " + byWhom(o) : "");
// The buttons for my own property: mark, or say it is back.
function outageButtons(box) {
  const row = make("div", "tilegrid");
  for (const type of ["water", "power", "internet"]) {
    const on = (S.outages || []).some(o => o.pid === S.me.pid && o.type === type);
    row.appendChild(tile(type, on ? OUTAGE_NAME[type] + " is back" : OUTAGE_NAME[type] + " outage", async () => {
      try { apply(await api("POST", "api/outage", { type, on: !on })); draw(); toast(on ? "Reset." : "Marked for 6 hours."); } catch (e) { toast(e.message); }
    }, on ? "primary" : ""));
  }
  box.appendChild(row);
}
function outagePanel() {
  const b = dialog("Water, power and internet");
  if (S.me.pid && (S.me.master || verified())) {
    b.appendChild(make("p", "muted", "Mark " + addressName(S.me.pid) + ". It clears after 6 hours, or when you reset it. Everyone sees your name and address with it."));
    outageButtons(b);
  } else b.appendChild(make("p", "muted", "You can mark an outage once you have been verified."));
  const list = S.outages || [];
  b.appendChild(make("h2", "", list.length ? "Outages now" : "No outages marked"));
  for (const o of list) { const r = make("div", "person"); r.append(make("strong", "", addressName(o.pid)), make("div", "muted", outageText(o))); b.appendChild(r); }
  b.appendChild(closeRow());
}
$("#outbtn").onclick = outagePanel;

/* ---------- emergency panel: numbers, my armed response, quick incident reports, load shedding and outages ---------- */
// National and eThekwini numbers; Berea SAPS from saps.gov.za. Checked 4/12/2026.
const EMERGENCY = [
  ["Police", "10111"], ["Berea police station", "031 277 1060"], ["Berea police station (second line)", "031 277 1063"],
  ["Metro Police, fire and disaster", "031 361 0000"], ["Ambulance", "10177"], ["Any emergency from a cellphone", "112"],
  ["Municipal electricity and water faults", "080 311 1111"], ["Crime Stop (tip-offs)", "08600 10111"]];
const INCIDENT_NAMES = { breakin: "Break-in", theft: "Theft", suspicious: "Suspicious person or vehicle", fire: "Fire", medical: "Medical", crash: "Road crash", hazard: "Hazard", other: "Other" };
const STATE_NAMES = { OK: "No problems reported" };
const callRow = (name, number, cls) => { const a = make("a", "call " + (cls || "")); a.href = "tel:" + number.replace(/[^+\d]/g, ""); a.append(make("span", "", name), make("strong", "", number)); return a; };
function incidentCard(i) {
  const d = make("div", "pnote");
  d.append(make("strong", "", INCIDENT_NAMES[i.type] + " · " + when(i.at)), make("div", "muted", (i.where || "A mapped property") + (i.note ? ". " + i.note : "")), make("div", "muted", "Reported by " + byWhom({ name: i.name, address: i.from })));
  if (i.mine) d.appendChild(sure(btn("Remove", "small"), "remove", async () => { try { apply(await api("POST", "api/incident/remove", { id: i.id })); draw(); $("#dlg").close(); toast("Removed."); } catch (e) { toast(e.message); } }));
  return d;
}
function incident(pid) {
  const b = dialog("Report an incident"), err = make("p", "err"), type = make("select"), at = make("input"), what = make("textarea"), where = AddressBox("Where", api, true);
  const field = (text, control) => { const l = make("label", "", text); l.appendChild(control); return l; };
  type.add(new Option("Choose", "")); for (const k in INCIDENT_NAMES) type.add(new Option(INCIDENT_NAMES[k], k));
  const place = pid || S.me.pid; if (place) where.set(place, addressName(place));
  at.type = "datetime-local"; at.value = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  what.rows = 2; what.maxLength = 200;
  b.append(make("p", "muted", "In danger? Call first. Every verified neighbour sees this with your name and address."), field("What happened", type), where.node, field("When", at), field("Short note (optional, no names)", what), err,
    closeRow(btn("Post", "primary", async () => {
      try { apply(await api("POST", "api/incident", { type: type.value, pid: where.pid, at: at.value ? new Date(at.value).toISOString() : "", note: what.value })); draw(); emergency(); toast("Posted."); } catch (e) { err.textContent = e.message; }
    })));
}
function emergency() {
  const b = dialog("Emergency"), m = S.me, list = make("div", "calls");
  if (m.armed) list.appendChild(callRow("My armed response" + (company(m.armed) ? ": " + company(m.armed) : ""), m.armed, "mine"));
  else list.appendChild(btn("Add my armed response", "wide", () => { $("#dlg").close(); openDetails(); $("#armed").scrollIntoView(); }));
  for (const [name, n] of EMERGENCY) list.appendChild(callRow(name, n));
  for (const c of S.contacts || []) list.appendChild(callRow(c.name, c.number));
  b.appendChild(list);
  if (m.master) b.appendChild(btn("Add our own numbers (CPF, watch)", "small", ownNumbers));
  if (m.master || verified()) {
    b.appendChild(btn("Report an incident", "primary wide", () => incident()));
    b.appendChild(make("h2", "", (S.incidents || []).length ? "Incidents, last 7 days" : "No incidents in the last 7 days"));
    for (const i of S.incidents || []) b.appendChild(incidentCard(i));
    const feed = make("div", "feed"); b.appendChild(feed); services(feed);
  }
  b.appendChild(closeRow());
  $("#dlg").focus();
}
async function services(box) {
  const master = S.me.master;
  const setup = () => { if (master) box.appendChild(btn("Set up load shedding (EskomSePush)", "small", espSetup)); };
  let j;
  try { j = await api("GET", "api/services"); } catch (e) { box.append(make("h2", "", "Load shedding and outages"), make("p", "muted", e.message)); return setup(); }
  if (!j.configured) return setup();
  box.append(make("h2", "", "Load shedding and outages"), make("p", "muted", j.place));
  if (j.schedule) {
    if (!j.schedule.length) box.appendChild(make("p", "", "No load shedding or load reduction scheduled."));
    for (const e of j.schedule) box.appendChild(make("p", "", when(e.start) + " to " + clock(e.end) + (e.note ? " · " + e.note : "")));
  }
  for (const r of j.reports) box.appendChild(make("p", "", ({ electricity: "Electricity", water: "Water", internet: "Internet" })[r.category] + ": " + (STATE_NAMES[r.state] || r.state.toLowerCase().replace(/_/g, " ")) + (r.reports ? " (" + r.reports + " reports)" : "")));
  if (j.error) box.appendChild(make("p", "err", j.error));
  box.appendChild(make("small", "muted", "Source: EskomSePush" + (j.at ? ", fetched " + clock(j.at) : "")));
  setup();
}
function ownNumbers() {
  const b = dialog("Our own numbers"), rows = make("div"), err = make("p", "err");
  const add = c => { const r = make("div", "row"), name = make("input"), number = make("input"); name.placeholder = "Name"; name.maxLength = 60; name.value = c.name || ""; number.type = "tel"; number.placeholder = "Number"; number.value = c.number || ""; r.append(name, number); rows.appendChild(r); };
  (S.contacts || []).forEach(add); add({});
  b.append(make("p", "muted", "Everyone sees these. Clear a row to remove it."), rows, btn("Another row", "small", () => add({})), err,
    closeRow(btn("Save", "primary", async () => {
      try { apply(await api("PUT", "api/contacts", { contacts: [...rows.children].map(r => ({ name: r.children[0].value, number: r.children[1].value })) })); emergency(); toast("Saved."); } catch (e) { err.textContent = e.message; }
    })));
}
function espSetup() {
  const b = dialog("EskomSePush"), err = make("p", "err"), token = make("input"), words = make("input"), found = make("div"), e = S.esp || {};
  const field = (text, control) => { const l = make("label", "", text); l.appendChild(control); return l; };
  token.type = "password"; token.autocomplete = "off"; token.placeholder = e.token ? "Saved. Type to replace." : "Paste your API token";
  words.placeholder = "Your suburb, e.g. Musgrave";
  const save = async (body, done) => { try { apply(await api("PUT", "api/services", body)); toast(done); espSetup(); } catch (x) { err.textContent = x.message; } };
  const pick = (text, key, list) => { if (!list.length) return; const s = make("select"); s.add(new Option("Choose", "")); for (const a of list) s.add(new Option(a.name, a.id)); s.onchange = () => { const a = list.find(x => x.id === s.value); if (a) save({ [key]: a }, "Area saved."); }; found.appendChild(field(text, s)); };
  b.append(make("p", "muted", "Get a token from EskomSePush. The free one is for personal, non-commercial use and has a small daily allowance."), field("API token", token), btn("Save token", "small", () => token.value.trim() ? save({ token: token.value }, "Token saved.") : (err.textContent = "Paste the token first.")),
    make("p", "muted", "Load shedding area: " + (e.schedule ? e.schedule.name : "not chosen") + ". Outage reports area: " + (e.area ? e.area.name : "not chosen") + "."),
    field("Find your area", words), btn("Find", "small", async () => {
      err.textContent = ""; found.textContent = "";
      try { const j = await api("GET", "api/services/find?text=" + encodeURIComponent(words.value)); pick("Load shedding area", "schedule", j.schedule); pick("Outage reports area", "area", j.area); if (!j.schedule.length && !j.area.length) err.textContent = "No area found."; } catch (x) { err.textContent = x.message; }
    }), found, err, closeRow(btn("Back", "", emergency)));
}
$("#sosbtn").onclick = emergency;

/* ---------- armed response and alerts ---------- */
const when = at => new Date(at).toLocaleString("en-GB", { timeZone: "Africa/Johannesburg", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
// Looked up on each company's own website, 3/12/2026. Not a ranking. Anything else can be typed in.
const ARMED = [
  ["Blue Security", "031 717 5000"], ["Fidelity ADT (coastal emergency)", "086 121 2300"], ["Marshall Security", "086 162 7732"],
  ["Homeland Security SA", "087 238 2900"], ["PT Alarms", "086 999 0557"], ["Mi7 National (check Durban cover)", "0800 647 911"],
  ["Excellerate, was Enforce (office line)", "031 573 7600"], ["Tactical Security (Bluff only)", "0861 911 877"],
  ["Mobi Response 911 (Westville)", "087 071 0911"], ["Bolwa Security", "086 111 2231"]];
const company = n => (ARMED.find(a => a[1].replace(/\D/g, "") === String(n).replace(/\D/g, "")) || [""])[0];
for (const [name, n] of ARMED) { const o = make("option", "", name); o.value = n; $("#aco").appendChild(o); }
$("#aco").onchange = () => { $("#anum").value = $("#aco").value; if (!$("#aco").value) $("#anum").focus(); };
$("#anum").oninput = () => { const n = $("#anum").value; $("#aco").value = company(n) ? ARMED.find(a => a[0] === company(n))[1] : ""; };
const clearAlert = () => act("POST", "api/alert/clear", {}, "Alert cleared.");
function alertsView() {
  const m = S.me, box = $("#alog");
  $("#alertbar").hidden = !m.alertUntil || !m.agreed;
  $("#outbtn").setAttribute("aria-pressed", (S.outages || []).some(o => o.pid === m.pid));
  box.textContent = "";
  if ((m.armedLog || []).length) box.appendChild(make("h2", "", "Who asked for it"));
  for (const x of m.armedLog || []) { const r = make("div", "row"); r.append(make("span", "", x.name + (x.address ? ", " + x.address : "")), make("span", "muted", when(x.at))); box.appendChild(r); }
}
function suspicious(pid) {
  const b = dialog("Report suspicious activity"), err = make("p", "err");
  b.append(make("p", "", "This shows you the armed response number for " + addressName(pid) + " and flashes an amber alert on the house for everyone, for one hour. Everyone who sees the alert sees your name, your address and the time."), err,
    closeRow(btn("Report and show number", "primary", async () => {
      try {
        const next = await api("POST", "api/alert", { pid }), numbers = next.numbers;
        apply(next); draw();   // apply() closes the open dialog
        const d = dialog("Armed response");
        for (const n of numbers) { const a = make("a", "btn primary call", "Call " + (company(n) ? company(n) + " " : "") + n); a.href = "tel:" + n.replace(/[^+\d]/g, ""); d.appendChild(a); }
        d.append(make("p", "muted", "Phone them now and say what you saw. In an emergency also call the police on 10111."), closeRow());
      } catch (e) { err.textContent = e.message; }
    })));
}
// Others' alerts appear while the app is open, without disturbing what is being typed.
async function pollAlerts() {
  if (!ready || document.hidden || !S.me || !S.me.agreed) return;
  try {
    const a = await api("GET", "api/alerts"), now = JSON.stringify([a.alerts, a.armedAt, a.mine, a.outages, a.alertBy, a.incidents]);
    if (now === JSON.stringify([S.alerts, S.armedAt, { armed: S.me.armed, alertUntil: S.me.alertUntil, armedLog: S.me.armedLog }, S.outages, S.alertBy, S.incidents])) return;
    const redraw = String(S.alerts) !== String(a.alerts) || JSON.stringify(S.outages) !== JSON.stringify(a.outages) || JSON.stringify(S.incidents) !== JSON.stringify(a.incidents);
    S.incidents = a.incidents; S.outages = a.outages; S.alertBy = a.alertBy; S.alerts = a.alerts; S.armedAt = a.armedAt; Object.assign(S.me, a.mine); alertsView();
    if (redraw && S.map) draw();
  } catch { /* the next round tries again */ }
}
setInterval(pollAlerts, 15000);
document.addEventListener("visibilitychange", pollAlerts);
$("#alertclear").onclick = clearAlert;
$("#alertwho").onclick = () => { openDetails(); $("#alog").scrollIntoView({ block: "center" }); };
$("#armed").onsubmit = async e => {
  e.preventDefault(); $("#aerr").textContent = "";
  try { apply(await api("PUT", "api/armed", { number: $("#anum").value })); draw(); toast("Saved."); }
  catch (x) { $("#aerr").textContent = x.message; }
};

/* ---------- invitations ---------- */
function invite(pid) {
  const b = dialog("Invite a neighbour"), sel = make("select"), err = make("p", "err");
  for (const x of S.invitable) sel.add(new Option(x.address, x.pid));
  if (pid) sel.value = pid;
  const l = make("label", "", "Their address"); l.appendChild(sel);
  b.append(make("p", "muted", "Whoever opens the link is verified straight away, so send it only to someone you know lives there. It works once, for 7 days."), l, err,
    closeRow(btn("Create link", "primary", async () => {
      try {
        const next = await api("POST", "api/invite", { pid: sel.value }), url = new URL("gate.html#invite=" + next.code, location.href).href;
        apply(next);   // apply() closes any open dialog
        const d = dialog("Invitation link"), box = make("textarea"); box.readOnly = true; box.rows = 3; box.value = url; box.setAttribute("aria-label", "Invitation link");
        const buttons = [btn("Copy", "primary", async () => { try { await navigator.clipboard.writeText(url); toast("Copied."); } catch { box.select(); } })];
        if (navigator.share) buttons.push(btn("Share", "", () => navigator.share({ title: "Neighbourly", url }).catch(() => {})));
        d.append(...(S.me.demo || S.demo && S.demo.on || S.demoUser ? [make("p", "muted", "Demo link: it creates a demo account that real neighbours never see.")] : []), box, closeRow(...buttons));
      } catch (e) { err.textContent = e.message; }
    })));
}
/* ---------- private notes: only their writer sees them ---------- */
function note(n) {
  const b = dialog(n.id ? "Edit note" : "Private note"), err = make("p", "err"), where = AddressBox("Address", api, true), area = make("textarea");
  if (n.pid) where.set(n.pid, addressName(n.pid));
  const field = (text, control) => { const l = make("label", "", text); l.appendChild(control); return l; };
  const input = (type, value) => { const i = make("input"); i.type = type; i.value = value || ""; return i; };
  const choose = (names, value) => { const s = make("select"); s.add(new Option("Choose", "")); for (const k in names) s.add(new Option(names[k], k)); s.value = value || ""; return s; };
  const name = input("text", n.name), mail = input("email", n.email), phone = input("tel", n.phone), since = input("date", n.since), kind = choose(KIND_NAMES, n.kind), tenure = choose(TENURE_NAMES, n.tenure);
  area.rows = 3; area.maxLength = 500; area.value = n.note || "";
  b.append(make("p", "muted", "Only you can see this. Add their email or phone so it can be matched when they join."), where.node, field("Dwelling type", kind), field("Name", name), field("Resident type (optional)", tenure), field("Email", mail), field("Phone", phone), field("Resident since", since), field("Note", area), err,
    closeRow(btn("Save", "primary", async () => {
      try { apply(await api("POST", "api/prefill", { id: n.id, pid: where.pid, kind: kind.value, tenure: tenure.value, name: name.value, email: mail.value, phone: phone.value, since: since.value, note: area.value })); toast("Saved."); } catch (e) { err.textContent = e.message; }
    })));
}
function noteCard(n) {
  const d = make("div", "person"); d.appendChild(make("div", "muted", "Private note · " + n.address + (n.updated ? " · includes their own details" : "")));
  d.appendChild(make("strong", "", n.name));
  const line = [dwelling(n), n.phone, n.email, n.since ? "since " + za(n.since) : ""].filter(Boolean).join(" · ");
  if (line) d.appendChild(make("div", "muted", line));
  if (n.note) d.appendChild(make("div", "", n.note));
  if (n.request) {
    const r = n.request, q = make("div", "askbox");
    q.append(make("strong", "", r.name + " asks you to update this note"), make("div", "muted", [r.address, dwelling(r), r.phone, r.email, r.since ? "since " + za(r.since) : ""].filter(Boolean).join(" · ")));
    const row = make("div", "row"); row.append(btn("Update", "primary", () => act("POST", "api/prefill/answer", { id: n.id, accept: true }, "Updated.")), btn("Ignore", "", () => act("POST", "api/prefill/answer", { id: n.id }))); q.appendChild(row); d.appendChild(q);
  }
  const row = make("div", "row"); row.append(btn("Edit", "", () => note(n)), sure(btn("Delete", "danger"), "delete note", () => act("POST", "api/prefill/remove", { id: n.id }))); d.appendChild(row);
  return d;
}
function extras() {
  $("#invitebtn").hidden = !(S.invitable || []).length; $("#notebtn").hidden = !S.prefills || !S.map; $("#reportbtn").hidden = false;
  const box = $("#invites"); box.textContent = "";
  for (const i of S.invites || []) { const d = make("div", "row invrow"); d.append(make("span", "muted", "Unused invitation: " + i.address + ", until " + za(i.expires)), btn("Cancel", "", () => act("POST", "api/invite/cancel", { id: i.id }))); box.appendChild(d); }
  const notes = [...(S.prefills || [])].sort((a, b) => !!b.request - !!a.request); $("#notesbox").hidden = !notes.length;
  $("#noteshelp").textContent = "Only you can see these. " + (S.me.master ? "When that neighbour is verified, what they fill in updates your note; the rest stays." : "They change only if you edit them, or accept a neighbour's request to update.");
  const waiting = notes.filter(n => n.request).length;
  document.querySelector('[data-tab="list"]').textContent = "Neighbours" + (waiting ? " (" + waiting + ")" : "");
  const nb = $("#notes"); nb.textContent = "";
  for (const n of notes) { const c = make("div", "card"); c.appendChild(noteCard(n)); nb.appendChild(c); }
  const list = S.blocklist; $("#blockcard").hidden = !list;
  const bl = $("#blocklist"); bl.textContent = list && list.length ? "" : "Nobody is blocked.";
  for (const x of list || []) {
    const d = make("div", "person"); d.append(make("strong", "", x.name), make("div", "muted", [x.email, x.phone, x.address, "blocked by " + x.by + ", " + za(x.at.slice(0, 10))].filter(Boolean).join(" · ")), sure(btn("Lift block"), "lift block", () => act("POST", "api/blocklist/lift", { id: x.id })));
    bl.appendChild(d);
  }
}
/* ---------- demo ---------- */
async function enterDemo() {
  try { const t = (await api("POST", "api/demo/enter")).token; store("nw.master", token()); store("gd.token", t); location.replace("./"); } catch (e) { toast(e.message); }
}
async function setDemo(on) {
  try { apply(await api("PUT", "api/demo", { on }), true); toast(on ? "Demo mode on." : "Demo mode off. This is the real neighbourhood."); } catch (e) { toast(e.message); apply(S); }
}
// The Demo button in the top bar: only for the master, and while the master is signed in as the demo neighbour.
function demoMenu() {
  const d = S.demo, b = dialog("Demo");
  if (S.demoUser) { b.append(make("p", "muted", "Demo account. Real neighbours never see it."), closeRow(...(store("nw.master") ? [btn("Back to my account", "primary", backToMe)] : []))); return; }
  if (!d.on) { b.append(make("p", "muted", "Demo is off: you are in the real neighbourhood."), closeRow(btn("Switch on", "primary", () => setDemo(true)))); return; }
  const real = [d.waiting ? d.waiting + " real waiting to be verified" : "", d.reports ? d.reports + " real open report" + (d.reports > 1 ? "s" : "") : ""].filter(Boolean).join(", ");
  b.append(make("p", "muted", "Demo is on: real neighbours see nothing you do here." + (real ? " Switch off to deal with " + real + "." : "")), closeRow(btn("Be the demo neighbour", "", enterDemo), btn("Switch off", "primary", () => setDemo(false))));
}
function demo() {
  const d = S.demo, top = $("#demobtn");
  $("#democard").hidden = !d;
  top.hidden = !(d && S.me.agreed || S.demoUser && store("nw.master"));
  const on = S.demoUser || !!(d && d.on), say = on ? "Demo is on" : "Demo is off";
  top.classList.toggle("on", on); top.setAttribute("aria-label", say); top.title = say;
  if (!d) return;
  $("#demoswitch").checked = d.on;
  $("#demohelp").textContent = d.on ? "You are in a practice copy with a demo neighbour. Real neighbours see nothing you do. Private notes are shared with the real app." : "Off: you are in the real neighbourhood, and the demo neighbour cannot sign in.";
  const info = $("#demoinfo"); info.textContent = "";
  if (d.neighbour) info.append(make("p", "", "Demo neighbour, " + d.neighbour.address), make("p", "muted", "To sign in on another device:"), make("p", "temp", d.neighbour.email), make("p", "temp", d.neighbour.password));
  if (d.on) { const row = make("div", "row"); row.append(btn("Be the demo neighbour", "", enterDemo), sure(btn("Reset demo", "danger"), "reset demo", () => act("POST", "api/demo/reset", {}, "Demo reset."))); info.appendChild(row); }
}

/* ---------- neighbours and verification ---------- */
function list() {
  const q = $("#q").value.toLowerCase(), box = $("#rows"), pend = $("#pending");
  box.textContent = ""; pend.textContent = "";
  for (const p of S.pending || []) {
    const c = make("div", "card"); c.appendChild(make("strong", "", p.name));
    c.appendChild(make("div", "muted", "Says they " + (p.use ? "own " : "live at ") + (p.unit ? "unit " + p.unit + ", " : "") + p.address + " since " + za(p.since) + (dwelling(p) ? " (" + dwelling(p) + ")" : "")));
    if (p.hold) c.appendChild(make("div", "err", "Matches a blocked person by " + p.hold.join(" and ") + ". Only you can verify them."));
    c.appendChild(sure(btn("Verify", "primary"), "I know this is true", () => act("POST", "api/verify", { id: p.id }, "Verified.")));
    pend.appendChild(c);
  }
  if (pend.children.length) pend.prepend(make("h2", "", "Waiting for you to verify"));
  for (const n of [...S.neighbours].sort((a, b) => a.address.localeCompare(b.address, undefined, { numeric: true }))) {
    if (q && !(n.name + " " + n.address).toLowerCase().includes(q)) continue;
    const c = make("div", "card"); c.tabIndex = 0; c.appendChild(make("div", "muted", n.address)); c.appendChild(person(n));
    c.onclick = e => { if (e.target.tagName !== "A") property(n.pid, n.bld); }; c.onkeydown = e => { if (e.key === "Enter") property(n.pid, n.bld); };
    box.appendChild(c);
  }
  if (!box.children.length) box.textContent = verified() ? "No neighbours to show yet." : "Neighbours appear after you have been verified.";
}

/* ---------- my details ---------- */
function mine() {
  const m = S.me;
  myAddress.set(m.pid, addressName(m.pid)); buildingPick();
  $("#mname").value = m.name; $("#mphone").value = m.phone; $("#msince").value = m.since; $("#muntil").value = m.until; $("#mkind").value = m.kind; $("#munit").value = m.unit || ""; $("#mtenure").value = m.tenure; $("#muse").value = m.use || "live"; useFields("m");
  $("#askcard").hidden = !(verified() && m.since);
  $("#mnow").value = m.until ? "date" : ""; $("#muntil").hidden = !m.until; $("#memail").textContent = m.email;
  $("#msince").max = $("#muntil").max = new Date().toLocaleDateString("en-CA");
}

/* ---------- fetch overlays for a street, suburb or ward (master administrator only) ---------- */
const CADASTRAL = COUNCIL + "EXT_Cadastral_Services/MapServer/", MOST_PICTURES = 900;   // 900 of the closest size is about 38 km2
let fetching = null;
const words = text => String(text).toUpperCase().replace(/[^A-Z0-9 ]/g, " ").replace(/\s+/g, " ").trim().slice(0, 40);
async function council(url, params) {
  const r = await fetch(url + "/query?" + new URLSearchParams({ f: "json", ...params }), { signal: AbortSignal.timeout(30000) });
  const j = await r.json(); if (!r.ok || j.error) throw new Error("The municipal map service did not answer. Try again later.");
  return j;
}
const shape = (layer, where, outFields) => council(CADASTRAL + layer, { where, outFields, returnGeometry: "true", outSR: "4326", geometryPrecision: "6", maxAllowableOffset: "0.00002" });
// -> [{ name, rings, lines }]
async function findAreas(kind, text) {
  if (kind === "ward") {
    const n = parseInt(String(text).replace(/\D/g, ""), 10); if (!n) throw new Error("Type the ward number, for example 27.");
    const j = await shape("36", "WardNo = " + n, "WardNo");
    return (j.features || []).slice(0, 1).map(f => ({ name: "Ward " + n, rings: f.geometry.rings, lines: [] }));
  }
  const want = words(kind === "street" ? String(text).replace(/\s+(road|rd|street|st|avenue|ave|av|lane|ln|drive|dr|place|pl|crescent|cres|cr|close|cl|grove|grv|gr|way|terrace|tce)\.?\s*$/i, "") : text);
  if (want.length < 3) throw new Error("Type at least three letters of the name.");
  const by = new Map(), j = kind === "suburb" ? await shape("19", `UPPER(SUBURB) LIKE '${want}%'`, "SUBURB") : await shape("3", `UPPER(ROAD_NAME) = '${want}'`, "ROAD_LABEL,SUBURB");
  for (const f of j.features || []) {
    const a = f.attributes, title = s => String(s || "").toLowerCase().replace(/\b[a-z]/g, c => c.toUpperCase());
    const name = kind === "suburb" ? title(a.SUBURB) : title(a.ROAD_LABEL) + ", " + title(a.SUBURB);
    const m = by.get(name) || { name, rings: [], lines: [] }; by.set(name, m);
    m.rings.push(...(f.geometry.rings || [])); m.lines.push(...(f.geometry.paths || []));
  }
  return [...by.values()].slice(0, 12);
}
// The picture squares of size T an area touches: its inside, its edge, and 60 m each side of a street.
function squares(area, T) {
  const out = new Set(), add = (x, y) => out.add(Math.floor(x / T) + "_" + Math.floor(y / T)), pad = area.lines.length ? 60 : 0, dx = pad / K, dy = pad / 110850;
  for (const line of [...area.rings, ...area.lines]) for (let n = 1; n < line.length; n++) {
    const [a, b] = [line[n - 1], line[n]], steps = Math.max(1, Math.ceil(Math.max(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1])) / (T / 8)));
    for (let s = 0; s <= steps; s++) { const x = a[0] + (b[0] - a[0]) * s / steps, y = a[1] + (b[1] - a[1]) * s / steps; for (const i of [-dx, 0, dx]) for (const j of [-dy, 0, dy]) add(x + i, y + j); }
  }
  if (area.rings.length) {
    const all = area.rings.flat(), xs = all.map(p => p[0]), ys = all.map(p => p[1]);
    const within = (x, y) => area.rings.reduce((inside, r) => { for (let i = 0, j = r.length - 1; i < r.length; j = i++) if ((r[i][1] > y) !== (r[j][1] > y) && x < (r[j][0] - r[i][0]) * (y - r[i][1]) / (r[j][1] - r[i][1]) + r[i][0]) inside = !inside; return inside; }, false);
    const lox = Math.floor(Math.min(...xs) / T), hix = Math.floor(Math.max(...xs) / T), loy = Math.floor(Math.min(...ys) / T), hiy = Math.floor(Math.max(...ys) / T);
    if ((hix - lox + 1) * (hiy - loy + 1) > 20000) return null;
    for (let i = lox; i <= hix; i++) for (let j = loy; j <= hiy; j++) if (!out.has(i + "_" + j) && within((i + .5) * T, (j + .5) * T)) out.add(i + "_" + j);
  }
  return [...out];
}
const areaBounds = area => { const all = [...area.rings, ...area.lines].flat(), xs = all.map(p => p[0]), ys = all.map(p => p[1]); return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)].map(n => n.toFixed(6)).join(","); };
// false when the municipality has nothing of this kind anywhere in the area, so nothing is asked for
async function anyThere(key, box) {
  const [, , service, layers] = OVERLAYS[key];
  for (const id of layers.split(",")) {
    try { if ((await council(`${COUNCIL}${service}/MapServer/${id}`, { geometry: box, geometryType: "esriGeometryEnvelope", inSR: "4326", spatialRel: "esriSpatialRelIntersects", returnCountOnly: "true" })).count !== 0) return true; }
    catch { return true; }
  }
  return false;
}
let scanner = null;
async function blank(blob) {   // a fully see-through picture is not worth keeping
  const bmp = await createImageBitmap(blob);
  scanner = scanner || Object.assign(document.createElement("canvas"), { width: 768, height: 885 });
  const g = scanner.getContext("2d", { willReadFrequently: true });
  g.clearRect(0, 0, 768, 885); g.drawImage(bmp, 0, 0);
  const d = g.getImageData(0, 0, 768, 885).data;
  for (let k = 3; k < d.length; k += 4) if (d[k]) return false;
  return true;
}
async function fetchArea(area, kind, keys) {
  const job = fetching = { stop: false }, say = text => { $("#ovprogress").textContent = text; };
  $("#ovstop").hidden = false; $("#ovstop").onclick = () => { job.stop = true; };
  try {
    say("Working out what to fetch\u2026");
    const grid = {}; for (const T of [0.002, 0.004, 0.008]) grid[T] = squares(area, T);
    if (!grid[0.002] || grid[0.002].length > MOST_PICTURES) throw new Error("That area is too big to save in one go. Choose a ward or suburb in town, or a street.");
    const box = areaBounds(area), jobs = [], present = [];
    for (const k of keys) if (await anyThere(k, box)) present.push(k);
    if (!present.length) throw new Error("The municipality has none of those overlays in " + area.name + ".");
    for (const k of present) for (const T of levelsFor(k)) for (const ij of grid[T]) jobs.push([k, T, ij]);
    const { id } = await api("POST", "api/overlays/start", { name: area.name, kind, overlays: present });
    let done = 0, stored = 0, failed = 0, batch = {}, size = 0, sending = Promise.resolve();
    const send = () => { const pictures = batch; batch = {}; size = 0; if (Object.keys(pictures).length) sending = sending.then(() => api("POST", "api/overlays/pictures", { id, pictures })); return sending; };
    const worker = async () => {
      while (jobs.length && !job.stop) {
        const [k, T, ij] = jobs.shift(), [i, j] = ij.split("_").map(Number);
        try {
          let blob = null;
          for (let tries = 0; !blob && tries < 2; tries++) try { blob = await picture(tileUrl(OVERLAYS[k][2], OVERLAYS[k][3], T, i, j)); } catch (e) { if (tries) throw e; }
          if (!(await blank(blob))) {
            const data = (await asText(blob)).split(",")[1];
            batch[`${k}/${T.toFixed(3)}/${ij}`] = data; size += data.length; stored++;
            if (size > 2e6 || Object.keys(batch).length >= 40) await send();
          }
        } catch (e) { if (e.status) throw e; failed++; if (failed > 30) throw new Error("The municipal map service stopped answering. Try again later."); }
        say(`Fetching ${area.name}: ${++done} of ${done + jobs.length}. Keep this page open.`);
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    await send();
    if (job.stop) say("Stopped. What was fetched is kept; fetch again to finish.");
    else if (failed) say(`Saved ${area.name}, but ${failed} pictures did not come. Fetch again to fill them.`);
    else { await api("POST", "api/overlays/finish", { id }); say(`Saved ${area.name}: ${stored} pictures.`); }
  } catch (e) { job.stop = true; say(""); $("#overr").textContent = e.message; }
  $("#ovstop").hidden = true; fetching = null; loadKept();
}
function savedList() {
  const box = $("#ovsaved"); if (!box) return; box.textContent = "";
  for (const a of liveOverlays() ? kept.areas : []) {
    const d = make("div", "person"); d.appendChild(make("strong", "", a.name));
    d.appendChild(make("div", "muted", [a.overlays.filter(k => OVERLAYS[k]).map(k => OVERLAYS[k][0]).join(", "), (a.bytes / 1e6).toFixed(1) + " MB", za(a.at.slice(0, 10)), a.done ? "" : "not finished"].filter(Boolean).join(" · ")));
    d.appendChild(sure(btn("Remove", "danger"), "remove", async () => { try { setKept(await api("POST", "api/overlays/remove", { id: a.id })); toast("Removed."); } catch (e) { toast(e.message); } }));
    box.appendChild(d);
  }
}
for (const [key, [name]] of Object.entries(OVERLAYS)) {
  const row = make("label", "layer"), box = make("input", ""); box.type = "checkbox"; box.checked = true; box.value = key;
  box.onchange = () => { const all = [...$("#ovpick").querySelectorAll("input")], on = all.filter(x => x.checked).length; $("#ovpickbox").querySelector("summary").textContent = "Which overlays (" + (on === all.length ? "all" : on) + ")"; };
  row.append(box, " " + name); $("#ovpick").appendChild(row);
}
$("#ovkind").onchange = () => { $("#ovname").placeholder = { street: "e.g. Vernon Road", suburb: "e.g. Musgrave", ward: "Ward number" }[$("#ovkind").value]; $("#ovname").value = ""; $("#ovmatches").textContent = ""; $("#overr").textContent = ""; };
$("#ovform").onsubmit = async e => {
  e.preventDefault();
  const kind = $("#ovkind").value, out = $("#ovmatches"); out.textContent = ""; $("#overr").textContent = ""; $("#ovfind").disabled = true;
  try {
    const found = await findAreas(kind, $("#ovname").value);
    if (!found.length) throw new Error("Nothing by that name was found.");
    for (const area of found) {
      const d = make("div", "person"); d.appendChild(make("strong", "", area.name));
      d.appendChild(btn("Fetch", "primary", () => {
        const keys = [...$("#ovpick").querySelectorAll("input:checked")].map(x => x.value);
        if (fetching) return toast("Wait for the current fetch, or stop it.");
        if (!keys.length) return toast("Tick at least one overlay.");
        out.textContent = ""; $("#overr").textContent = ""; fetchArea(area, kind, keys);
      }));
      out.appendChild(d);
    }
  } catch (x) { $("#overr").textContent = x.message; }
  $("#ovfind").disabled = false;
};

/* ---------- Street Admin ---------- */
function admin() {
  const a = S.admin; $("#admintab").hidden = !a; if (!a) return;
  const open = a.reports.filter(r => r.state === "open").length;
  $("#admintab").textContent = "Street Admin" + (open ? " (" + open + ")" : "");
  $("#ovcard").hidden = !S.me.master; savedList(); savedNote();
  const rb = $("#reports"); rb.textContent = a.reports.length ? "" : "No reports.";
  const KIND = { data: "Wrong details", suspicious: "Suspicious information", abuse: "Abuse of power" };
  for (const r of [...a.reports].reverse()) {
    const d = make("div", "person"); d.appendChild(make("strong", "", KIND[r.kind] + (r.about ? ": " + r.about : "") + (r.address ? " · " + r.address : "")));
    d.appendChild(make("div", "", r.text)); d.appendChild(make("div", "muted", "From " + r.from + ", " + za(r.at.slice(0, 10)) + (r.state === "resolved" ? " (resolved)" : "")));
    if (r.state === "open") d.appendChild(btn("Mark resolved", "", () => act("POST", "api/admin/report", { id: r.id })));
    if (S.me.master) d.appendChild(sure(btn("Delete", "danger"), "delete report", () => act("POST", "api/admin/report", { id: r.id, action: "delete" })));
    rb.appendChild(d);
  }
  const ub = $("#users"); ub.textContent = "";
  $("#scope").textContent = S.me.master ? "You can demote, block or remove any account." : "You can block or remove users on " + (S.me.street || "your street") + ", but not other Street Admins.";
  for (const u of a.users) {
    const d = make("div", "person"); d.appendChild(make("strong", "", u.name + (u.master ? " · Master" : u.admin ? " · Street Admin" : "")));
    d.appendChild(make("div", "muted", [u.address || "no property yet", (u.status === "suspended" ? "blocked" : u.status) + (u.verifiedBy ? " by " + u.verifiedBy : ""), u.agreed ? "" : "notice not accepted", u.matches && u.matches.length ? "matches a blocked person by " + u.matches.join(" and ") : u.held ? "held for the master" : ""].filter(Boolean).join(" · ")));
    if (u.email) d.appendChild(make("div", "muted", [u.email, u.phone, dwelling(u), u.since ? lived(u) : "", u.radius ? "visible within " + u.radius + " m" : "", u.shareAdmin ? "shares with Street Admins" : ""].filter(Boolean).join(" · ")));
    else d.appendChild(make("div", "muted", "Contact details not shared with you."));
    const row = make("div", "row"), go = action => act("POST", "api/admin/user", { id: u.id, action }), can = u.can;
    if (u.status === "pending" && (S.pending || []).some(p => p.id === u.id)) row.appendChild(sure(btn("Verify", "primary"), "verify", () => act("POST", "api/verify", { id: u.id }, "Verified.")));
    if (can["make-admin"]) row.appendChild(sure(btn("Make Street Admin"), "make admin", () => go("make-admin")));
    if (can["remove-admin"]) row.appendChild(sure(btn(u.id === S.me.id ? "Step down as Street Admin" : "Demote"), u.id === S.me.id ? "step down" : "demote", () => go("remove-admin")));
    if (can.block) row.appendChild(sure(btn("Block"), "block", () => go("block")));
    if (can.unblock) row.appendChild(btn("Unblock", "", () => go("unblock")));
    if (can["reset-password"]) row.appendChild(sure(btn("Temporary password"), "reset password", () => go("reset-password")));
    if (can["confirm-unit"]) row.appendChild(sure(btn("Confirm unit " + u.unit, "primary"), "they own this unit", () => go("confirm-unit")));
    if (can.remove) row.appendChild(sure(btn("Remove", "danger"), "remove account", () => go("remove")));
    d.appendChild(row); ub.appendChild(d);
  }
  const sb = $("#streets"); sb.textContent = "";
  a.settings.streets.forEach((s, index) => { const d = make("div", "row"); d.append(make("span", "", s.name + " (" + s.count + " properties)"), sure(btn("Remove", "danger"), "remove street", () => act("POST", "api/admin/street/remove", { index, name: s.name }))); sb.appendChild(d); });
  $("#party").hidden = !a.settings.party;
  if (a.settings.party) { $("#pname").value = a.settings.party.name; $("#pcontact").value = a.settings.party.contact; }
}
function endStreet() { street = null; $("#previewbar").hidden = true; draw(true); }
// The server asks for what it could not reach; only the municipality's map service is ever fetched.
async function findOnMap(what, ask) {
  const got = {}, path = "api/admin/" + what + "/find";
  let j = await api("POST", path, ask);
  for (let round = 0; j.need && round < 4; round++) {
    for (const url of j.need) {
      if (!url.startsWith("https://gis.durban.gov.za/server/rest/services/")) throw new Error("Unexpected map address.");
      try { const r = await fetch(url, { signal: AbortSignal.timeout(30000) }); if (!r.ok) throw new Error(); got[url] = await r.json(); }
      catch { throw new Error("Neither the server nor this device could reach the municipal map service. Try again later."); }
    }
    j = await api("POST", path, { ...ask, got });
  }
  if (!j.street) throw new Error("The map data could not be fetched. Try again later.");
  return j.street;
}
$("#streetform").onsubmit = async e => {
  e.preventDefault(); $("#serr").textContent = ""; $("#streetfind").disabled = true;
  try {
    preview(await findOnMap("street", { name: $("#streetname").value }));
  } catch (x) { $("#serr").textContent = x.message; }
  $("#streetfind").disabled = false;
};
function preview(s) {
  show("map"); areaMode(false); street = s;
  $("#previewtext").textContent = (s.parts ? s.parts.length + (s.parts.length === 1 ? " street" : " streets") : s.name) + ": " + s.parcels.length + " new properties (blue)";
  $("#previewbar").hidden = false; draw(true);
}
$("#areapick").onclick = () => { $("#serr").textContent = ""; show("map"); areaMode(true); };
$("#areacancel").onclick = () => { areaMode(false); draw(true); show("admin"); };
$("#areafind").onclick = async () => {
  $("#areafind").disabled = true; $("#areatext").textContent = "Fetching the properties…";
  try { const s = await findOnMap("area", { bbox: (b => [b.west, b.south, b.east, b.north])(areaBox()) }); if (area) preview(s); }
  catch (x) { toast(x.message); areaMoved(); }
};
$("#streetcancel").onclick = () => { endStreet(); show("admin"); };
$("#streetadd").onclick = async () => { const name = street.name; try { const next = await api("POST", "api/admin/street/add", { name }); street = null; $("#previewbar").hidden = true; apply(next, true); toast(name === "this area" ? "Area added." : name + " added."); } catch (e) { toast(e.message); } };
$("#party").onsubmit = async e => {
  e.preventDefault(); $("#perr").textContent = "";
  try { apply(await api("PUT", "api/admin/settings", { name: $("#pname").value, contact: $("#pcontact").value })); show("admin"); toast("Saved."); } catch (x) { $("#perr").textContent = x.message; }
};

/* ---------- an owner's household ---------- */
async function houseAct(url, body, done) { try { apply(await api("POST", url, body)); draw(); toast(done); } catch (e) { toast(e.message); } }
function houseView() {
  const list = S.household, bars = S.houseBars || [], members = $("#members"), held = $("#bars");
  const own = S.ownership;
  $("#house").hidden = !list && !bars.length && !own; $("#househelp").hidden = !list; ownerView(own); members.textContent = ""; held.textContent = "";
  if (list && !list.length) members.append(make("p", "muted", "No tenants or employees are registered at your address or unit."));
  for (const m of list || []) {
    const row = make("div", "person"), acts = make("div", "row");
    row.append(make("strong", "", m.name), make("div", "muted", TENURE_NAMES[m.tenure] + (m.status === "verified" ? "" : " · not verified yet")));
    acts.append(sure(btn("Remove", ""), "remove", () => houseAct("api/household", { id: m.id, action: "remove" }, m.name + " removed.")),
      sure(btn("Block", "danger"), "block", () => houseAct("api/household", { id: m.id, action: "block" }, m.name + " blocked.")));
    row.append(acts); members.append(row);
  }
  for (const b of bars) {
    const row = make("div", "person"), acts = make("div", "row");
    row.append(make("strong", "", b.name), make("div", "muted", "Blocked from " + (b.address || "this address") + " on " + za(b.at.slice(0, 10))));
    acts.append(btn("Unblock", "", () => houseAct("api/household/unblock", { id: b.id }, b.name + " unblocked.")));
    row.append(acts); held.append(row);
  }
  $("#movedout").hidden = !S.me.movedOut;
}

/* ---------- ownership: a spouse as joint owner, or handing it over ---------- */
const OFFER_TEXT = { spouse: "a spouse link as joint owner", transfer: "the ownership" };
function ownerView(own) {
  const box = $("#owner"); box.textContent = ""; if (!own) return;
  const act = (body, done) => houseAct("api/ownership", body, done);
  const line = (title, text, ...buttons) => { const d = make("div", "person"), r = make("div", "row"); d.append(make("strong", "", title), make("div", "muted", text)); r.append(...buttons); d.append(r); box.append(d); };
  if (own.needsUnit) line("Unit not confirmed yet", "The master administrator must confirm your unit before you get an owner's powers.");
  for (const o of own.received) line(o.name + " offers you " + OFFER_TEXT[o.type], "For " + (o.address || "your address") + ".",
    sure(btn("Accept", "primary"), "accept", () => act({ action: "accept", id: o.id }, "Accepted.")), btn("Decline", "", () => act({ action: "decline", id: o.id }, "Declined.")));
  for (const o of own.sent) line("Waiting for " + o.name, "You offered " + OFFER_TEXT[o.type] + ". It lapses after 14 days.", btn("Cancel offer", "", () => act({ action: "cancel", id: o.id }, "Cancelled.")));
  if (own.spouse) line("Spouse: " + own.spouse.name, "Linked as joint owner. Unlinking undoes the ownership that came with the link.", sure(btn("Unlink", ""), "unlink", () => act({ action: "unlink" }, "Unlinked.")));
  if (!own.owner) return;
  if (!own.candidates.length) { if (!own.spouse) box.append(make("p", "muted", "To link a spouse or transfer ownership, the other person first creates an account at your address or unit.")); return; }
  const pick = (text, people, extra, label, body) => {
    if (!people.length) return;
    const f = make("div", "person"), who = make("select"), l = make("label", "", text), r = make("div", "row");
    who.add(new Option("Choose a person", "")); for (const c of people) who.add(new Option(c.name, c.id)); l.appendChild(who); f.append(l, ...extra);
    r.append(sure(btn(label, ""), label.toLowerCase(), () => who.value ? act({ ...body(), action: "offer", to: who.value }, "Offer sent.") : toast("Choose a person.")));
    f.append(r); box.append(f);
  };
  pick("Link a spouse as joint owner", own.candidates.filter(c => c.spouse), [], "Send link", () => ({ type: "spouse" }));
  const after = make("select"), al = make("label", "", "After the transfer I am");
  after.add(new Option("Choose", "")); after.add(new Option("Moving out", "leave")); after.add(new Option("Staying as a tenant", "tenant")); al.appendChild(after);
  pick("Transfer ownership to", own.candidates, [al], "Offer ownership", () => ({ type: "transfer", after: after.value }));
}
function offerBanner() {
  const o = S.ownership && S.ownership.received[0]; if (!o) return;
  $("#bannertext").textContent = o.name + " offers you " + OFFER_TEXT[o.type] + ". Answer under Settings."; $("#banner").hidden = false; $("#godetails").hidden = false;
}

/* ---------- state, settings and start ---------- */
function noticeInto(box) { box.textContent = ""; for (const [h, t] of S.notice.sections) box.append(make("h3", "", h), make("p", "", t)); }
function apply(next, refit) {
  if ($("#dlg").open) $("#dlg").close();
  S = { map: null, neighbours: [], pending: [], admins: [], ...next };
  $("#radius").value = S.me.radius; $("#rval").textContent = S.me.radius; $("#shareadmin").checked = S.me.shareAdmin; $("#reachbtn").hidden = !S.me.pid; if (!S.me.pid) showReach(false);
  noticeInto($("#ctext"));
  const m = S.me, b = $("#bannertext"), blocked = m.status === "suspended";
  b.textContent = m.mustChange ? "You signed in with a temporary password. Change it in Settings." : blocked ? "Your account is blocked. You can report abuse to the master administrator" + (S.contact ? " (" + S.contact + ")" : "") + " or delete your account." : m.status === "verified" ? (m.pid && !m.since && !m.master ? "You are verified. Add the date you moved in to see your neighbours." : "") : !m.pid ? "Start by filling in My details. A neighbour then verifies you." : "Waiting for a nearby neighbour or the Street Admin to verify you.";
  $("#banner").hidden = !b.textContent || !m.agreed; $("#appeal").hidden = !blocked;
  $("#godetails").hidden = blocked || !(!m.pid || m.status === "verified" && !m.since && !m.master);
  if (S.me.agreed && !keptAsked) { keptAsked = true; loadKept(); }
  admin(); mine(); list(); extras(); demo(); alertsView(); houseView(); offerBanner(); $("#sosbtn").hidden = !S.me.agreed; $("#anum").value = S.me.armed || ""; $("#anum").oninput();
  if (needsHome()) { $("#banner").hidden = true; $("#hkind").value ||= S.me.kind; $("#hunit").value ||= S.me.unit || ""; $("#htenure").value ||= S.me.tenure; if (S.me.tenure === "owner") $("#huse").value ||= S.me.use || "live"; useFields("h"); $("#hsince").value ||= S.me.since; $("#hphone").value ||= S.me.phone; if (S.me.pid && !homeAddress.pid) homeAddress.set(S.me.pid, addressName(S.me.pid)); $("#hsince").max = new Date().toLocaleDateString("en-CA"); }
  show(tab); if (S.map) draw(refit);
}
async function act(method, url, body, done) {
  try { const j = await api(method, url, body); apply(j); if (j.temporary) dialog("Temporary password").append(make("p", "muted", "Give this to the person privately. It is shown once."), make("p", "temp", j.temporary), closeRow()); else if (done) toast(done); }
  catch (e) { toast(e.message); }
}
$("#q").oninput = list;
$("#invitebtn").onclick = () => invite();
$("#notebtn").onclick = () => note({});
$("#appeal").onclick = appeal;
$("#godetails").onclick = openDetails;
sure($("#asknotes"), "send my details", async () => { delete $("#asknotes").dataset.sure; $("#asknotes").textContent = "Ask neighbours to update my details"; try { await api("POST", "api/notes/request", {}); toast("Request sent."); } catch (e) { toast(e.message); } });
$("#demobtn").onclick = demoMenu;
$("#demoswitch").onchange = () => setDemo($("#demoswitch").checked);
$("#reportbtn").onclick = () => report("", null, "suspicious");
// Only an owner is asked whether they live there; the wording of the dates follows the answer.
function useFields(x) {
  const owner = $("#" + x + "tenure").value === "owner", away = owner && ["rented", "nonres"].includes($("#" + x + "use").value);
  const flat = $("#" + x + "kind").value === "apartment";
  $("#" + x + "unitbox").hidden = !flat; $("#" + x + "unit").required = flat;
  $("#" + x + "usebox").hidden = !owner; $("#" + x + "use").required = owner;
  $("#" + x + "sincetext").textContent = away ? "Owner since" : "Resident since";
  if (x === "m") { $("#mnow").options[0].textContent = away ? "I still own it" : "I still live here"; $("#mnow").options[1].textContent = away ? "A date I stopped owning it" : "A date I left"; }
}
for (const x of ["m", "h"]) for (const f of ["kind", "tenure", "use"]) $("#" + x + f).addEventListener("change", () => useFields(x));
$("#mnow").onchange = () => { $("#muntil").hidden = !$("#mnow").value; $("#muntil").required = !!$("#mnow").value; };
$("#profile").onsubmit = async e => {
  e.preventDefault(); $("#merr").textContent = "";
  try { apply(await api("PUT", "api/profile", { name: $("#mname").value, pid: myAddress.pid, kind: $("#mkind").value, unit: $("#munit").value, tenure: $("#mtenure").value, use: $("#muse").value, since: $("#msince").value, until: $("#mnow").value ? $("#muntil").value : "", phone: $("#mphone").value })); toast("Saved."); }
  catch (x) { $("#merr").textContent = x.message; }
};
$("#homeform").onsubmit = async e => {
  e.preventDefault(); $("#herr").textContent = "";
  try { const next = await api("PUT", "api/profile", { name: S.me.name, pid: homeAddress.pid, kind: $("#hkind").value, unit: $("#hunit").value, tenure: $("#htenure").value, use: $("#huse").value, since: $("#hsince").value, until: S.me.until, phone: $("#hphone").value }); tab = "map"; apply(next, true); toast("Saved."); }
  catch (x) { $("#herr").textContent = x.message; }
};
$("#cgo").onclick = async () => {
  if (!$("#cagree").checked) return ($("#cerr").textContent = "Tick the box to agree.");
  try { const next = await api("POST", "api/consent", { agree: true, noticeVersion: S.notice.version }); tab = "map"; apply(next, true); } catch (e) { $("#cerr").textContent = e.message; }
};
async function download() {
  try { const a = make("a"); a.href = URL.createObjectURL(new Blob([JSON.stringify(await api("GET", "api/export"), null, 2)], { type: "application/json" })); a.download = "my-neighbourhood-watch-data.json"; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); }
  catch (e) { toast(e.message); }
}
$("#export").onclick = $("#cexport").onclick = download;
$("#readnotice").onclick = () => { const b = dialog("Privacy notice"), n = make("div", "notice"); noticeInto(n); b.append(n, closeRow()); };
document.querySelectorAll("[data-delete]").forEach(x => (x.onclick = () => {
  const b = dialog("Delete my account"), pw = make("input"), err = make("p", "err"); pw.type = "password"; pw.placeholder = "Your password"; pw.setAttribute("aria-label", "Your password"); pw.autocomplete = "current-password";
  const wipe = make("input"), wl = make("label", "agree"); wipe.type = "checkbox"; wl.append(wipe, make("span", "", "Also erase private notes neighbours saved about me"));
  b.append(make("p", "", "This erases your account and your reports, and withdraws your agreement. It cannot be undone."), wl, pw, err,
    closeRow(btn("Delete my account", "danger", async () => { try { await api("DELETE", "api/account", { password: pw.value, eraseNotes: wipe.checked }); try { localStorage.removeItem("jz.quick.neighbourhood-watch"); localStorage.removeItem("nw.known"); } catch {} toGate(); } catch (e) { err.textContent = e.message; } })));
}));
$("#pwform").onsubmit = async e => {
  e.preventDefault(); $("#pwerr").textContent = "";
  try { localStorage.setItem("gd.token", (await api("PUT", "api/account/password", { current: $("#pwold").value, password: $("#pwnew").value })).token); $("#pwform").reset(); apply(await api("GET", "api/state")); toast("Password changed."); }
  catch (x) { $("#pwerr").textContent = x.message; }
};
document.querySelectorAll("[data-tab]").forEach(b => (b.onclick = () => { show(b.dataset.tab); if (tab === "map") draw(); }));
$("[data-settings]").onclick = () => show(tab === "set" ? "map" : "set");
const QA = window.JZQuick ? JZQuick({ app: "neighbourhood-watch", name: "Neighbourly", request: (m, p, b) => api(m, p, b) }) : null;
$("#quick").onclick = () => QA && QA.manage();
$("#signout").onclick = $("[data-logout]").onclick = toGate;
fetch("api/version", { cache: "no-store" }).then(r => r.json()).then(j => { if (j && j.version) $("#appv").textContent = "v" + j.version; }).catch(() => {});   // the version, next to the title
let ready = false;
addEventListener("jz-theme", () => { if (ready) setTimeout(() => api("PUT", "api/prefs", { theme: document.documentElement.dataset.theme || "" }).catch(() => {}), 0); });
(async () => {
  if (!token()) return toGate();
  try {
    const first = await api("GET", "api/state"), prefs = first.me.prefs || {};
    mapMode = "council";   // every open starts on the eThekwini map; satellite is for while the app is open
    hidden = new Set((prefs.hide || []).filter(k => LAYERS[k] && !ALWAYS_ON.includes(k))); applyLayers(); shown = new Set((prefs.over || []).filter(k => k === "measure" || OVERLAYS[k]));
    if (window.JZBar) JZBar.setUser({ name: first.me.name });
    if (prefs.theme && window.JZTheme) JZTheme.set(prefs.theme, true);
    store("nw.known", "1");
    apply(first, true); ready = true; cacheSoon();
    if (QA && first.me.agreed && !first.demoUser) QA.offer();
  } catch (e) { toast(e.message); }
})();
