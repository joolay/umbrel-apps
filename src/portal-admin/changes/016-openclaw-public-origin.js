'use strict';
// The Umbrel store's OpenClaw can't make a setup code for the iPad/iPhone/Android apps ("Gateway is only bound to loopback. Set gateway.publicOrigin ...")
// because it does not know its secure address. This writes it into OpenClaw's own settings file (gateway.publicOrigin = the Tailscale name that change 014 publishes)
// and allows that address in the Control UI. Only those two keys are touched; the file is backed up first and never rewritten if it is not plain JSON.
const fs = require('fs'), path = require('path');
const ORIGIN = String(process.env.OPENCLAW_PUBLIC_ORIGIN || 'https://openclaw.macaw-chroma.ts.net').replace(/\/+$/, '');
const APP = 'openclaw';

// openclaw.json inside the app's data folder (a few levels deep at most; the Homebrew folder is skipped).
function findConfig(root, depth = 0) {
  let list; try { list = fs.readdirSync(root, { withFileTypes: true }); } catch { return null; }
  const hit = list.find((e) => e.isFile() && e.name === 'openclaw.json'); if (hit) return path.join(root, hit.name);
  if (depth >= 3) return null;
  for (const e of list) { if (e.isDirectory() && !/^(linuxbrew|node_modules|workspace|\.git)$/.test(e.name)) { const f = findConfig(path.join(root, e.name), depth + 1); if (f) return f; } }
  return null;
}
const wanted = (cfg) => {
  const next = structuredClone(cfg && typeof cfg === 'object' ? cfg : {});
  const g = (next.gateway = next.gateway && typeof next.gateway === 'object' ? next.gateway : {});
  const ui = (g.controlUi = g.controlUi && typeof g.controlUi === 'object' ? g.controlUi : {});
  g.publicOrigin = ORIGIN;
  ui.allowedOrigins = [...new Set([...(Array.isArray(ui.allowedOrigins) ? ui.allowedOrigins : []), ORIGIN])];
  return next;
};
const load = (c) => {
  const app = c.installedApps().apps.find((a) => a.id === APP); if (!app) return null;
  const root = path.join(c.appsDir || '/umbrel-app-data', APP, 'data'), file = findConfig(root);
  if (!file) return { app, root, file: null };
  const txt = fs.readFileSync(file, 'utf8'); let cfg; try { cfg = JSON.parse(txt); } catch { return { app, root, file, bad: true }; }
  return { app, root, file, cfg, txt };
};

module.exports = {
  id: '016-openclaw-public-origin',
  title: 'OpenClaw: secure address for setup codes',
  summary: `Lets OpenClaw (Umbrel store) make setup codes for the OpenClaw apps on iPad, iPhone and Android by telling it its secure address, ${ORIGIN} (the one "Tailnet address for OpenClaw" publishes). Only gateway.publicOrigin and the Control UI's allowed addresses are set; a backup of its settings file is kept. Services Manager then restarts OpenClaw by itself (about 30 seconds).`,
  async plan(c) {
    const s = load(c); if (!s) return [];
    if (!s.file) return ["Can't find OpenClaw's settings file yet: open OpenClaw once, then reopen this page"];
    if (s.bad) return ["OpenClaw's settings file is not plain JSON, so it will NOT be changed (nothing to apply)"];
    const g = (s.cfg.gateway || {});
    return g.publicOrigin === ORIGIN && ((g.controlUi || {}).allowedOrigins || []).includes(ORIGIN) ? [] : [`Set OpenClaw's secure address to ${ORIGIN} so it can create setup codes`];
  },
  async apply(c) {
    const s = load(c); if (!s) return ['OpenClaw is not installed, so nothing was changed.'];
    if (!s.file) throw new Error("OpenClaw's settings file was not found in its data folder.");
    if (s.bad) throw new Error("OpenClaw's settings file is not plain JSON, so it was left alone.");
    const out = JSON.stringify(wanted(s.cfg), null, 2) + '\n';
    if (out === s.txt) return [];
    try { fs.writeFileSync(s.file + '.joolz.bak', s.txt, { mode: 0o600 }); } catch {}
    fs.writeFileSync(s.file, out);   // written in place so the file keeps OpenClaw's owner
    // Portal Admin has no Docker access: Services Manager sees this marker and restarts OpenClaw (only) about 30 seconds later.
    try { fs.writeFileSync(path.join(c.tsdDir, 'restart-openclaw'), new Date().toISOString() + '\n'); return ['Services Manager restarts OpenClaw by itself in about 30 seconds. Then create the setup code again.']; }
    catch { return ['Restart OpenClaw once (Services Manager > OpenClaw > Restart), then create the setup code again.']; }
  },
  wanted, findConfig, ORIGIN,
};
