"use strict";
// What version is running, since when, the history of versions this install has run, and the newest one in the store repo (joolay/umbrel-apps, main) with its release notes.
// Read-only and best effort: a failed look-up just leaves `latest` empty. Shown by the shared version banner (templates/glass/appversion.js) and the app's Settings > Version history.
const fs = require("fs"), path = require("path");
module.exports = function makeVersion({ dataDir, version, id, fetchImpl, now = Date.now, repo = "joolay/umbrel-apps", branch = "main", everyMs = 600000 }) {
  const file = path.join(dataDir, "version.json"), doFetch = fetchImpl || ((...a) => fetch(...a));
  let since = now(), history = [], latest = null, notes = "", checked = 0, running = null;
  try {
    const j = JSON.parse(fs.readFileSync(file, "utf8")); history = Array.isArray(j.history) ? j.history.filter(h => h && h.version && Number(h.since) > 0) : [];
    if (j && j.version === version && Number(j.since) > 0) since = Number(j.since); else throw 0;
  } catch { /* first start of this version */ }
  if (!history.some(h => h.version === version)) history.push({ version, since });
  const KEEP = 10;      // the history holds the last 10 versions that ran here, each with its update description
  history = history.slice(-KEEP);
  const save = () => { try { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(file, JSON.stringify({ version, since, history })); } catch { /* read-only data folder: the history just lives until restart */ } };
  save();
  const field = (yml, k) => { const m = new RegExp("^" + k + ":\\s*(.+?)\\s*$", "m").exec(String(yml || "")); return m ? m[1].replace(/^(["'])(.*)\1$/, "$2").trim() : null; };
  const parse = yml => { const v = field(yml, "version"); return v && /^\d+(\.\d+){0,3}$/.test(v) ? v : null; };
  const parseNotes = yml => { const m = /^releaseNotes:\s*"((?:[^"\\]|\\.)*)"/m.exec(String(yml || "")); if (!m) return ""; try { return JSON.parse('"' + m[1] + '"').slice(0, 6000); } catch { return m[1].slice(0, 6000); } };
  async function refresh() {
    if (running) return running;
    running = (async () => { try { const r = await doFetch("https://raw.githubusercontent.com/" + repo + "/" + branch + "/" + id + "/umbrel-app.yml", { signal: AbortSignal.timeout(8000) }); if (r.ok) { const y = await r.text(); latest = parse(y) || latest; notes = parseNotes(y) || notes; const e = history.find(h => h.version === latest); if (e && !e.notes && notes) { e.notes = notes.slice(0, 1500); save(); } } } catch { /* offline */ } checked = now(); running = null; })();
    return running;
  }
  // descriptions of earlier versions: the store repo's commits on this app's umbrel-app.yml, each read once (at most every 6 hours, only while some entry has no description)
  let backAt = 0;
  async function backfill() {
    if (!history.some(h => !h.notes) || now() - backAt < 6 * 3600e3) return; backAt = now();
    try {
      const r = await doFetch("https://api.github.com/repos/" + repo + "/commits?sha=" + branch + "&path=" + encodeURIComponent(id + "/umbrel-app.yml") + "&per_page=25", { signal: AbortSignal.timeout(8000), headers: { accept: "application/vnd.github+json", "user-agent": "BDS-WhatsApp-Gateway" } });
      if (!r.ok) return; const list = await r.json(); const have = new Set(history.filter(h => h.notes).map(h => h.version));
      for (const c of (Array.isArray(list) ? list : [])) {
        if (!history.some(h => !h.notes)) break; if (!c || !/^[0-9a-f]{40}$/.test(c.sha || "")) continue;
        const y = await doFetch("https://raw.githubusercontent.com/" + repo + "/" + c.sha + "/" + id + "/umbrel-app.yml", { signal: AbortSignal.timeout(8000) }).then(x => x.ok ? x.text() : "").catch(() => "");
        const v = parse(y), n = parseNotes(y), e = v && history.find(h => h.version === v && !h.notes); if (e && n && !have.has(v)) { e.notes = n.slice(0, 1500); have.add(v); }
      }
      save();
    } catch { /* offline: try again later */ }
  }
  function info() { if (!checked || now() - checked > everyMs) refresh(); backfill(); return { version, since, latest, history, notes }; }
  return { info, refresh, parse, parseNotes };
};
