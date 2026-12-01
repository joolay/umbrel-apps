"use strict";
// What version is running, since when, and what is the newest one in the store repo (joolay/umbrel-apps, main). Read-only and best effort:
// a failed look-up just leaves `latest` empty. Shown by the shared top bar (templates/glass/appversion.js) as "v0.8.6" plus an Updated / Please update tag.
const fs = require("fs"), path = require("path");
module.exports = function makeVersion({ dataDir, version, id, fetchImpl, now = Date.now, repo = "joolay/umbrel-apps", branch = "main", everyMs = 600000 }) {
  const file = path.join(dataDir, "version.json"), doFetch = fetchImpl || ((...a) => fetch(...a));
  let since = now(), latest = null, checked = 0, running = null;
  try { const j = JSON.parse(fs.readFileSync(file, "utf8")); if (j && j.version === version && Number(j.since) > 0) since = Number(j.since); else throw 0; }
  catch { try { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(file, JSON.stringify({ version, since })); } catch { /* read-only data folder: the tag just uses start-up time */ } }
  const parse = yml => { const m = /^version:\s*(.+?)\s*$/m.exec(String(yml || "")); const v = m && m[1].replace(/^(["'])(.*)\1$/, "$2").trim(); return v && /^\d+(\.\d+){0,3}$/.test(v) ? v : null; };
  async function refresh() {
    if (running) return running;
    running = (async () => { try { const r = await doFetch("https://raw.githubusercontent.com/" + repo + "/" + branch + "/" + id + "/umbrel-app.yml", { signal: AbortSignal.timeout(8000) }); if (r.ok) latest = parse(await r.text()) || latest; } catch { /* offline */ } checked = now(); running = null; })();
    return running;
  }
  function info() { if (!checked || now() - checked > everyMs) refresh(); return { version, since, latest }; }
  return { info, refresh, parse };
};
