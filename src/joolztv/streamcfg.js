// The streaming server's own settings (its cache size), through its HTTP API: GET /settings and POST /settings. The image documents neither,
// so everything is verified by reading the value back.
"use strict";
const GIB = 1073741824, DEFAULT = 50 * GIB;
async function values(base) {
  const r = await fetch(base + "/settings", { signal: AbortSignal.timeout(6000) });
  if (!r.ok) throw Object.assign(new Error("HTTP " + r.status), { code: "upstream" });
  const j = await r.json(); return j && j.values ? j.values : j;
}
/* asks for a cache of `bytes`, then reads the setting back: {requested, reported, ok} */
async function setCache(base, bytes) {
  const cur = await values(base);
  const next = Object.assign({}, cur, { cacheSize: bytes });
  const r = await fetch(base + "/settings", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(next), signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw Object.assign(new Error("HTTP " + r.status), { code: "refused" });
  const now = await values(base), rep = now.cacheSize;
  return { requested: bytes, reported: rep === undefined ? null : rep, ok: Number(rep) === bytes };
}
/* Torrent tuning. The streaming server ships with cautious limits (few connections, a download speed cap of a few MB/s). Only settings the server itself lists are touched,
   each is read back, and anything it does not list or does not accept is reported, never assumed. */
const TUNE = { btMaxConnections: 200, btDownloadSpeedSoftLimit: 100 * 1048576, btDownloadSpeedHardLimit: 200 * 1048576 };
async function tune(base) {
  const cur = await values(base), want = {}, skipped = [];
  Object.keys(TUNE).forEach(k => { if (!(k in cur)) skipped.push(k); else if (Number(cur[k]) < TUNE[k]) want[k] = TUNE[k]; });      // never lower a limit the owner already raised
  if (!Object.keys(want).length) return { applied: {}, skipped, before: pick(cur), changed: false };
  const r = await fetch(base + "/settings", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(Object.assign({}, cur, want)), signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw Object.assign(new Error("HTTP " + r.status), { code: "refused" });
  const now = await values(base), applied = {};
  Object.keys(want).forEach(k => { applied[k] = { wanted: want[k], reported: now[k] === undefined ? null : now[k], ok: Number(now[k]) === want[k] }; });
  return { applied, skipped, before: pick(cur), changed: true };
}
function pick(v) { const o = {}; Object.keys(TUNE).forEach(k => { if (k in v) o[k] = v[k]; }); return o; }
module.exports = { values, setCache, tune, TUNE, GIB, DEFAULT };
