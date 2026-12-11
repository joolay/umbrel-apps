"use strict";
// Baileys update check (owner, 11/12/2026): twice a day, ask npm which Baileys is the newest and compare it with the one built into this BDS.
// When a newer one is out, admins see it in Settings > WhatsApp and get one push notification per new version. Read-only: nothing is installed here,
// an update still comes as a new BDS release. Best effort: offline or an npm error just leaves the last answer.
const fs = require("fs"), path = require("path");
const PKG = "@whiskeysockets/baileys";

/* a > b for versions like 7.2.0, 7.0.0-rc14, 7.0.0-rc.6 (a release beats its own release candidates) */
function newer(a, b) {
  const p = v => { const m = /^(\d+)\.(\d+)\.(\d+)(?:-(.+))?$/.exec(String(v || "").trim()); if (!m) return null; const pre = m[4] ? m[4].replace(/^[a-z.]*/i, "") : null; return [+m[1], +m[2], +m[3], m[4] ? 0 : 1, pre == null ? 0 : parseInt(pre, 10) || 0]; };
  const x = p(a), y = p(b); if (!x || !y) return false;
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

module.exports = function baileysUpdate({ dataDir, fetchImpl, notify, now = Date.now, everyMs = 12 * 3600e3, installed }) {
  const file = path.join(dataDir, "baileys-update.json"), doFetch = fetchImpl || ((...a) => fetch(...a));
  const have = installed || (() => { try { return JSON.parse(fs.readFileSync(path.join(__dirname, "node_modules", PKG, "package.json"), "utf8")).version; } catch { return ""; } })();
  let st = { latest: "", checked: 0, notified: "" }; try { st = Object.assign(st, JSON.parse(fs.readFileSync(file, "utf8"))); } catch { /* first run */ }
  const save = () => { try { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(file, JSON.stringify(st)); } catch { /* read-only: kept until restart */ } };
  const info = () => ({ installed: have, latest: st.latest || "", checked: st.checked || 0, update: !!(have && st.latest && newer(st.latest, have)) });
  async function check() {
    try {
      const r = await doFetch("https://registry.npmjs.org/" + PKG.replace("/", "%2f") + "/latest", { signal: AbortSignal.timeout(10000), headers: { accept: "application/json" } });
      if (!r.ok) return info(); const v = String((await r.json()).version || "");
      if (/^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/.test(v)) { st.latest = v; st.checked = now(); save(); }
    } catch { return info(); }
    const i = info();
    if (i.update && st.notified !== i.latest) { st.notified = i.latest; save(); try { await notify(i); } catch { /* push is best effort */ } }
    return i;
  }
  function start(firstMs = 60e3) { const a = setTimeout(() => check(), firstMs), b = setInterval(() => check(), everyMs); if (a.unref) a.unref(); if (b.unref) b.unref(); }
  return { info, check, start, _newer: newer };
};
