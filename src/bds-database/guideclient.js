"use strict";
// Benefit Guide source (owner, 18/12/2026): the guide lives in its own app, BDS Benefit Guide, so it can be updated without a BDS release.
// That app leaves `benefit-guide.json` (address + key) in BDS's data folder. The last good copy is kept in `benefit-guide-cache.json`; if the app is not
// installed or not answering, the cache is shown, and failing that the copy bundled in `guide.js` (so the tab never goes empty).
const fs = require("fs"), path = require("path");
module.exports = function makeGuideClient({ dataDir, bundled, fetchImpl, timeoutMs = 4000, everyMs = 60000, now = Date.now }) {
  const link = path.join(dataDir, "benefit-guide.json"), cacheFile = path.join(dataDir, "benefit-guide-cache.json"), doFetch = fetchImpl || ((...a) => fetch(...a));
  let hit = null, at = 0;
  const valid = j => j && Array.isArray(j.GUIDE) && j.GUIDE.length && Array.isArray(j.CODES) && j.GUIDE.every(m => m && typeof m.name === "string" && m.codes && typeof m.codes === "object") && typeof j.NOTE === "string";
  const shape = (j, source) => ({ ...j, source, appVersion: j.appVersion || "" });
  async function get() {
    if (hit && now() - at < everyMs) return hit;
    let cfg = null; try { cfg = JSON.parse(fs.readFileSync(link, "utf8")); } catch {}
    if (cfg && typeof cfg.url === "string" && cfg.key) {
      try {
        const r = await doFetch(cfg.url.replace(/\/$/, "") + "/guide", { headers: { authorization: "Bearer " + cfg.key }, signal: AbortSignal.timeout(timeoutMs) });
        if (r.ok) { const j = await r.json(); if (valid(j)) { try { fs.writeFileSync(cacheFile + ".tmp", JSON.stringify(j)); fs.renameSync(cacheFile + ".tmp", cacheFile); } catch {} hit = shape(j, "app"); at = now(); return hit; } }
      } catch {}
    }
    try { const j = JSON.parse(fs.readFileSync(cacheFile, "utf8")); if (valid(j)) { at = now() - everyMs + 10000; hit = shape(j, "cache"); return hit; } } catch {}      // try the app again in 10 s
    at = now() - everyMs + 10000; hit = shape(bundled, "bundled"); return hit;
  }
  return { get };
};
