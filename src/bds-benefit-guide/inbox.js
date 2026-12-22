"use strict";
// Feed inbox: Claude drops one small JSON file per table into benefit-guide/ of the feed repo (joolay/tracking-data) and this app imports it by itself.
// File: { "scheme": "Polmed", "option": "Aquarium", "year": 2026, "rows": [{ code, desc, status, amount, rule }] }  (same rules as a typed table: dentist 054 codes only, rand only).
// Data only: nothing is executed. A file goes live straight away, replacing the table for the same medical aid, plan and year; a file that has not changed since
// it was last imported is never applied again, so tables the owner edits in the app are not undone. Files that fail the checks are listed as problems, never half-applied.
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const REPO = process.env.FEED_REPO || "joolay/tracking-data", DIR = process.env.FEED_DIR || "benefit-guide", BRANCH = process.env.FEED_BRANCH || "main";
const API = process.env.FEED_API || "https://api.github.com", RAW = process.env.FEED_RAW || "https://raw.githubusercontent.com";
const MAX_FILES = 60, MAX_BYTES = 600000;

module.exports = function makeInbox({ dataDir, tables, fetchImpl, now = () => new Date().toISOString(), log = () => {} }) {
  const f = fetchImpl || fetch, stateFile = path.join(dataDir, "inbox.json");
  let st = { seen: {}, last: null, imported: [], problems: [], ok: null };
  try { st = { ...st, ...JSON.parse(fs.readFileSync(stateFile, "utf8")) }; } catch {}
  const save = () => { try { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(stateFile + ".tmp", JSON.stringify(st)); fs.renameSync(stateFile + ".tmp", stateFile); } catch {} };
  async function get(url, json) {
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 10000);
    try {
      const r = await f(url, { signal: ctl.signal, headers: { "user-agent": "bds-benefit-guide", accept: json ? "application/vnd.github+json" : "text/plain" } });
      if (!r.ok) throw new Error("HTTP " + r.status);
      const txt = await r.text(); if (txt.length > MAX_BYTES) throw new Error("too large"); return txt;
    } finally { clearTimeout(t); }
  }
  const same = (a, b) => String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();
  async function check() {
    const imported = [], problems = [];
    try {
      let names = [];
      try { names = (JSON.parse(await get(`${API}/repos/${REPO}/contents/${DIR}?ref=${BRANCH}`, true)) || []).filter(x => x && x.type === "file" && /^[\w.-]{1,100}\.json$/.test(x.name) && x.size <= MAX_BYTES).map(x => x.name).sort().slice(-MAX_FILES); }
      catch (e) { if (!/HTTP 404/.test(e.message)) throw e; }
      for (const n of names) {
        try {
          const txt = await get(`${RAW}/${REPO}/${BRANCH}/${DIR}/${n}`, false), h = crypto.createHash("sha256").update(txt).digest("hex").slice(0, 16);
          if (st.seen[n] === h) continue;
          const b = JSON.parse(txt); if (!b || typeof b !== "object" || Array.isArray(b)) throw new Error("not a table file");
          const old = tables.list().find(t => same(t.scheme, b.scheme) && same(t.option, b.option) && t.year === Math.round(Number(b.year)));
          const t = tables.put({ scheme: b.scheme, option: b.option, year: b.year, rows: b.rows, id: old && old.id });
          st.seen[n] = h; imported.push({ file: n, scheme: t.scheme, option: t.option, year: t.year, rows: t.rows.length, at: now() });
        } catch (e) { problems.push({ file: n, error: String(e.message || e).slice(0, 160) }); }
      }
      st.ok = true;
    } catch (e) { st.ok = false; problems.push({ file: "", error: "Feed not reachable: " + String(e.message || e).slice(0, 100) }); log("Inbox: " + e.message); }
    st.last = now(); st.problems = problems; st.imported = imported.concat(st.imported || []).slice(0, 30); save();
    return { imported, problems };
  }
  const status = () => ({ ok: st.ok, last: st.last, problems: st.problems, imported: st.imported.slice(0, 10), repo: REPO, dir: DIR });
  let t = null;
  const start = (everyMs = 5 * 60e3) => { const first = setTimeout(check, 15e3); if (first.unref) first.unref(); t = setInterval(check, everyMs); if (t.unref) t.unref(); };
  return { check, status, start, stop() { clearInterval(t); } };
};
