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
  history = history.slice(-50);
  try { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(file, JSON.stringify({ version, since, history })); } catch { /* read-only data folder: the history just lives until restart */ }
  const field = (yml, k) => { const m = new RegExp("^" + k + ":\\s*(.+?)\\s*$", "m").exec(String(yml || "")); return m ? m[1].replace(/^(["'])(.*)\1$/, "$2").trim() : null; };
  const parse = yml => { const v = field(yml, "version"); return v && /^\d+(\.\d+){0,3}$/.test(v) ? v : null; };
  const parseNotes = yml => { const m = /^releaseNotes:\s*"((?:[^"\\]|\\.)*)"/m.exec(String(yml || "")); if (!m) return ""; try { return JSON.parse('"' + m[1] + '"').slice(0, 6000); } catch { return m[1].slice(0, 6000); } };
  async function refresh() {
    if (running) return running;
    running = (async () => { try { const r = await doFetch("https://raw.githubusercontent.com/" + repo + "/" + branch + "/" + id + "/umbrel-app.yml", { signal: AbortSignal.timeout(8000) }); if (r.ok) { const y = await r.text(); latest = parse(y) || latest; notes = parseNotes(y) || notes; } } catch { /* offline */ } checked = now(); running = null; })();
    return running;
  }
  function info() { if (!checked || now() - checked > everyMs) refresh(); return { version, since, latest, history, notes }; }
  return { info, refresh, parse, parseNotes };
};
