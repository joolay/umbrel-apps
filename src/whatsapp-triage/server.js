// Comms Triage: reads your own WhatsApp (read-only, as a linked device) and tells you through Telegram and/or ntfy when something you asked to watch for is spoken about.
// Sign-in is the shared JoolzApp account (admins only). Data (settings, watches, recent message text) stays in this app's data folder on the Umbrel.
"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { pb, gateOf, currentUser, accountRoutes, readBody, send } = require("./auth");

const PORT = +process.env.PORT || 3943;
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, "data"));
const PUBLIC_DIR = path.join(__dirname, "public");
fs.mkdirSync(DATA_DIR, { recursive: true });

const log = m => console.log("[triage] " + m);
const store = require("./store")({ dataDir: DATA_DIR });
const settings = require("./settings")({ dataDir: DATA_DIR });
const ai = require("./ai")({ settings });
const notify = require("./notify")({ settings });
const engine = require("./engine")({ store, settings, ai, notify, log });
const wa = require("./wa")({
  dataDir: DATA_DIR, log,
  onMessage: m => engine.ingest(m),
  onName: (jid, name) => { if (/@g\.us$/.test(jid)) store.chat(jid, { name, group: true, ts: 0 }); else if (/@s\.whatsapp\.net$/.test(jid)) store.chat(jid, { name, group: false, ts: 0 }); }
});
const bot = require("./bot")({ settings, notify, engine, store, ai, wa, log });
const { draft } = require("./draft");
const { cleanRule, problem, PRESETS } = require("./rules");
const version = require("./version")({ dataDir: DATA_DIR, version: require("./package.json").version, id: "joolay-whatsapp-triage" });

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".webmanifest": "application/manifest+json" };
// Pages and data need a sign-in; the sign-in page and its own files do not.
const OPEN = new Set(["/gate.html", "/sso.html", "/gate.css", "/gate.js", "/pwtoggle.js", "/quick-ui.js", "/glass.css", "/theme-global.js", "/jz.js", "/manifest.webmanifest", "/icon.svg", "/icon-180.png", "/icon-512.png", "/icon-maskable-512.png"]);
const SETUP = '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="5"><title>Comms Triage</title><body style="font:16px system-ui;text-align:center;padding:3rem 1rem"><h1>Comms Triage</h1><p>Waiting for the JoolzApp account to be set up. This page refreshes by itself.</p></body>';

function file(res, name) {
  const f = path.join(PUBLIC_DIR, path.normalize(name));
  if (!f.startsWith(PUBLIC_DIR + path.sep) || !fs.existsSync(f) || !fs.statSync(f).isFile()) { res.writeHead(404); return res.end("Not found"); }
  res.writeHead(200, { "content-type": TYPES[path.extname(f)] || "application/octet-stream", "cache-control": "no-cache" });
  fs.createReadStream(f).pipe(res);
}
const body = async req => JSON.parse((await readBody(req)).toString() || "{}");
const bad = (res, message) => send(res, 400, { message });

async function state(user) {
  const w = wa.state();
  let qr = "";
  if (w.qr) { try { qr = await require("qrcode").toDataURL(w.qr, { margin: 1, width: 280 }); } catch { /* the code can still be typed in */ } }
  const e = engine.status();
  return {
    version: version.info().version,
    wa: { state: w.state, linked: w.linked, qr, pairingCode: w.pairingCode, me: (w.me || "").replace(/[:@].*$/, ""), since: w.since, error: w.error },
    chats: store.chats(600), rules: settings.rules(), alerts: store.alerts(60),
    settings: settings.view(), presets: Object.fromEntries(Object.entries(PRESETS).map(([k, v]) => [k, v.label])),
    ai: { backend: ai.backend(), available: ai.available(), lastError: ai.lastError(), skipped: e.aiSkipped },
    channels: notify.channels(), notifyErrors: e.notifyErrors,
    stats: { ...store.stats(), lastMessageAt: e.lastMessageAt, lastAlertAt: e.lastAlertAt },
    user: { name: user.name || user.email || "", prefs: (user.portal && user.portal.prefs) || {} }
  };
}

http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://x"), p = url.pathname;
    if (p === "/api/version") return send(res, 200, version.info());
    pb.reload();
    if (OPEN.has(p)) return file(res, p);
    if (await accountRoutes(req, res, p)) return;
    if (p === "/api/app-config") return send(res, 200, { accounts: pb.enabled, ...(pb.enabled ? { signups: false, portalUrl: await pb.portalUrl().catch(() => "") } : {}) });

    const isPage = p === "/" || p === "/index.html";
    if (!pb.enabled) {   // fail closed: private chats are never shown without a sign-in
      if (isPage) { res.writeHead(503, { "content-type": TYPES[".html"] }); return res.end(SETUP); }
      return send(res, 503, { code: "accounts_unavailable", message: "Accounts aren't set up yet." });
    }
    const user = await currentUser(req);
    if (!user || !gateOf(user).ok) {
      if (isPage) return file(res, "/gate.html");
      return user ? send(res, 403, { code: "no_access", message: gateOf(user).message }) : send(res, 401, { code: "signin_required", message: "Sign in to continue." });
    }
    // Changes must come from this app's own pages.
    if (req.method !== "GET" && !/application\/json/.test(req.headers["content-type"] || "")) return send(res, 415, { message: "JSON only." });
    if (isPage) return file(res, "/index.html");

    const prefs = (user.portal && user.portal.prefs) || {};
    if (p === "/api/state") return send(res, 200, await state(user));
    if (req.method === "POST") {
      const b = await body(req);
      if (p === "/api/wa/connect") { wa.start({ phone: String(b.phone || "") }); return send(res, 202, { ok: true }); }
      if (p === "/api/wa/logout") { await wa.logout(); return send(res, 200, { ok: true }); }
      if (p === "/api/draft") {
        const d = draft(String(b.text || ""), store.chats(600).filter(c => !c.never && c.source === "whatsapp"));
        d.rule.mode = ai.available() ? "both" : "keywords"; d.rule.detail = settings.get().defaultDetail;
        return send(res, 200, { rule: cleanRule(d.rule), notes: d.notes, needs: d.needs });
      }
      if (p === "/api/rule") { const r = settings.saveRule(b.rule); return r.error ? bad(res, r.error) : send(res, 200, { rule: r.rule }); }
      if (p === "/api/rule/test") { const r = cleanRule(b.rule), why = problem(r); return why ? bad(res, why) : send(res, 200, engine.dryRun(r, Math.max(1, Math.min(30, +b.days || 7)))); }
      if (p === "/api/rule/patch") {
        const patch = { enabled: typeof b.enabled === "boolean" ? b.enabled : undefined, muteUntil: Number.isFinite(+b.muteHours) ? Date.now() + Math.max(0, Math.min(720, +b.muteHours)) * 3600000 : undefined };
        if (b.muteHours === 0) patch.muteUntil = 0;
        const r = settings.patchRule(String(b.id || ""), Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)));
        return r ? send(res, 200, { rule: r }) : send(res, 404, { message: "That watch no longer exists." });
      }
      if (p === "/api/rule/delete") return settings.deleteRule(String(b.id || "")) ? send(res, 200, { ok: true }) : send(res, 404, { message: "That watch no longer exists." });
      if (p === "/api/settings") { if (b.quiet || b.retentionDays !== undefined) b.tz = b.tz || (prefs.timezone || undefined); settings.update(b); store.purge(settings.get().retentionDays); return send(res, 200, { ok: true }); }
      if (p === "/api/telegram/pair") { const code = crypto.randomBytes(4).toString("hex"); settings.update({ telegram: { pairCode: code } }); return send(res, 200, { code }); }
      if (p === "/api/notify/test") return send(res, 200, { results: await notify.test(), channels: notify.channels() });
      if (p === "/api/chat/never") { const jid = String(b.jid || ""); if (!store.getChat(jid)) return send(res, 404, { message: "Unknown chat." }); store.setNever(jid, !!b.never); return send(res, 200, { ok: true }); }
      if (p === "/api/prefs") {
        const next = { ...(prefs["whatsapp-triage"] || {}) };
        if (["light", "dark", ""].includes(b.theme)) next.theme = b.theme;
        if (["watches", "alerts", "chats"].includes(b.tab)) next.tab = b.tab;
        await pb.setAppPref(user.id, next); return send(res, 200, { ok: true });
      }
    }
    if (req.method === "GET" && !p.startsWith("/api/")) return file(res, p);
    send(res, 404, { message: "Not found" });
  } catch (e) {
    console.error(e.message);
    if (!res.headersSent) send(res, e.status >= 400 && e.status < 600 ? e.status : 500, { message: e.status ? e.message : "Something went wrong." });
  }
}).listen(PORT, () => log("Comms Triage on " + PORT));

// Start what was running before: the WhatsApp link (when it has been linked), the Telegram bot, and the nightly tidy of old message text.
setTimeout(() => { if (wa.hasAuth()) wa.start(); }, 2000).unref();
bot.start();
store.purge(settings.get().retentionDays);
setInterval(() => store.purge(settings.get().retentionDays), 3600000).unref();
for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, () => { wa.stop(); bot.stop(); store.close(); process.exit(0); });
