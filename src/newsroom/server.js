// Newsroom: clean, readable news from many publishers, on the Umbrel. Articles are fetched server-side and
// rebuilt as text and photos, so there are no ads, overlays or sign-in walls. Zero-dependency Node server.
// Sign-in is the shared JoolzApp account; reading lists and saved articles follow the person.
"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const { pb, gateOf, currentUser, accountRoutes, readBody, send } = require("./auth");
const { publicUrl, fetchPublic } = require("./safe");

const PORT = +process.env.PORT || 3941;
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, "data"));
const PUBLIC_DIR = path.join(__dirname, "public");
const ARTICLES_DIR = path.join(DATA_DIR, "articles");
fs.mkdirSync(DATA_DIR, { recursive: true });
try { fs.mkdirSync(ARTICLES_DIR, { recursive: true }); } catch { /* read-only data folder */ }

const PREVIEW = process.env.NEWSROOM_PREVIEW === "1";   // never set in the image: for local screenshots only
let previewSt = null;
const previewState = () => { if (!previewSt) { const st = feeds.state({}); previewSt = { sources: st.sources.map(s => ({ id: s.id, name: s.name, kind: s.kind, group: s.group || "za", custom: !!s.custom, count: (st.bySource[s.id] || []).length })), items: st.items.map(it => ({ id: it.id, title: it.title, url: it.url, published: it.published, image: it.image ? "/api/img?u=" + encodeURIComponent(it.image) + "&r=" + encodeURIComponent(it.site || "") : "", source: it.source, sourceName: it.sourceName, summary: it.summary, kind: it.kind, group: it.group || "za" })), prefs: { sources: [], custom: [] }, saved: [], user: { name: "Preview", prefs: {} } }; } return previewSt; };
const feeds = require("./feeds")({ dataDir: DATA_DIR, log: m => console.log(m) });
const reader = require("./reader")({ resolveUrl: feeds.resolveUrl, log: m => console.log(m) });
const thumbs = require("./thumbs")({ dataDir: DATA_DIR, pageImage: reader.pageImage, log: m => console.log(m) });
const version = require("./version")({ dataDir: DATA_DIR, version: require("./package.json").version, id: "joolay-newsroom" });
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".webmanifest": "application/manifest+json" };
// Pages and data need a sign-in; the sign-in page and its own files do not.
const OPEN = new Set(["/gate.html", "/sso.html", "/gate.css", "/gate.js", "/pwtoggle.js", "/quick-ui.js", "/glass.css", "/sw.js", "/theme-global.js", "/jz.js", "/manifest.webmanifest", "/icon.svg", "/icon-180.png", "/icon-512.png", "/icon-maskable-512.png"]);
const SETUP = '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="5"><title>Newsroom</title><body style="font:16px system-ui;text-align:center;padding:15vh 20px"><h2>Almost there</h2><p>Newsroom is waiting to be linked to your JoolzApp account. In Portal Admin &gt; Changes, check "Limited login for each app". This page refreshes by itself.</p>';

function file(res, name, extra) {
  const f = path.join(PUBLIC_DIR, path.normalize(name));
  if (!f.startsWith(PUBLIC_DIR + path.sep) || !fs.existsSync(f) || !fs.statSync(f).isFile()) { res.writeHead(404); return res.end("Not found"); }
  res.writeHead(200, { "content-type": TYPES[path.extname(f)] || "application/octet-stream", "cache-control": "no-cache", ...extra });
  fs.createReadStream(f).pipe(res);
}
const body = async req => JSON.parse((await readBody(req)).toString() || "{}");
const sha1 = s => require("crypto").createHash("sha1").update(String(s)).digest("hex");

// ---- the person's Newsroom preferences, saved on the JoolzApp account (pref.newsroom) ----
const PREF = "newsroom";
const emptyPrefs = () => ({ sources: [], custom: [] });
// What this server last wrote for each person: the signed-in user record is cached for a while, so it can lag behind.
const latest = new Map(), writing = new Map();
function writePrefs(userId, next) {
  latest.set(userId, next);
  const p = (writing.get(userId) || Promise.resolve()).catch(() => {}).then(() => pb.setAppPref(userId, JSON.stringify(next)));
  writing.set(userId, p);
  return p.catch(e => { latest.delete(userId); throw e; });
}
function prefsOf(user) {
  const p = latest.get(user.id) || (user.portal && user.portal.prefs && user.portal.prefs[PREF]);
  return (p && typeof p === "object") ? feeds.withNewSources({ ...emptyPrefs(), ...p }) : emptyPrefs();
}
// The view chosen, the stories opened and the last visit (for the New mark), cleaned before they are kept.
function readerPrefs(b) {
  const out = {};
  if (["thumbs", "list", "tiles", "tall"].includes(b.view)) out.view = b.view;
  if (Array.isArray(b.read)) out.read = b.read.filter(x => typeof x === "string" && x.length <= 12).slice(-600);
  for (const k of ["visit", "since"]) if (Number.isFinite(b[k]) && b[k] > 0) out[k] = b[k];
  return out;
}
function savedList(user) { const p = prefsOf(user); return Array.isArray(p.saved) ? p.saved : []; }

// Article reads are cached for a while: memory first, then the data folder, so opening an article again is instant
// and a saved article survives the publisher deleting it.
const reads = new Map();   // url -> { at, art }
const READ_TTL = 20 * 60000;
function diskArt(id) { try { return JSON.parse(fs.readFileSync(path.join(ARTICLES_DIR, id + ".json"), "utf8")); } catch { return null; } }
async function readArticle(url, feedItem) {
  const key = String(url || "");
  const mem = reads.get(key);
  if (mem && Date.now() - mem.at < READ_TTL && mem.art.textLen) return mem.art;
  const disk = diskArt(sha1(key));
  if (disk && disk.v === 2 && disk.textLen && Date.now() - disk.at < 12 * 3600e3) { reads.set(key, { at: Date.now(), art: disk }); return disk; }
  const art = await reader.read(key, feedItem || null);
  if (art.textLen > 400) {
    reads.set(key, { at: Date.now(), art });
    if (reads.size > 300) { const k = reads.keys().next().value; reads.delete(k); }
    try { fs.writeFileSync(path.join(ARTICLES_DIR, art.id + ".json"), JSON.stringify({ ...art, at: Date.now() })); } catch { /* read-only */ }
  }
  return art;
}

// ---- the image proxy: articles' pictures come from the app itself, with the publisher as referer ----
const imgCache = new Map();   // url -> { at, type, buf }
let imgBytes = 0;
async function getImage(url, ref) {
  const hit = imgCache.get(url);
  if (hit && Date.now() - hit.at < 6 * 3600e3) return hit;
  const r = await fetchPublic(url, { headers: { "user-agent": UA, accept: "image/*,*/*;q=0.8", ...(ref ? { referer: ref } : {}) }, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error("HTTP " + r.status);
  const type = String(r.headers.get("content-type") || "").startsWith("image/") ? r.headers.get("content-type") : "image/jpeg";
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > 12 * 1024 * 1024 || buf.length < 100) throw new Error("bad size");
  // 250 pictures or 120 MB, oldest out first
  while (imgCache.size && (imgCache.size > 250 || imgBytes > 120e6)) { const k = imgCache.keys().next().value; imgBytes -= imgCache.get(k).buf.length; imgCache.delete(k); }
  const entry = { at: Date.now(), type, buf };
  if (!imgCache.has(url)) imgBytes += buf.length;
  imgCache.set(url, entry);
  return entry;
}
function sendImage(res, img) {
  res.writeHead(200, { "content-type": img.type, "cache-control": "public, max-age=86400", "content-length": img.buf.length });
  res.end(img.buf);
}
async function serveImage(res, url, ref) {
  if (!/^https?:\/\//.test(url)) { res.writeHead(400); return res.end("Bad image"); }
  try { sendImage(res, await getImage(url, ref)); }
  catch (e) {
    if (e.blocked) { res.writeHead(400); return res.end("Bad image"); }
    res.writeHead(302, { location: url, "cache-control": "public, max-age=600" });   // fall back to the publisher's own copy
    res.end();
  }
}
// A tile's picture: the feed's own, else the publisher page's, else a name card. Only for stories the app lists.
async function serveThumb(res, item) {
  if (item) {
    const own = item.image || item.hero || "";
    if (/^https?:\/\//.test(own)) { try { return sendImage(res, await getImage(own, item.site || "")); } catch { /* try the page */ } }
    const found = await thumbs.find(item.url);
    if (found) { try { return sendImage(res, await getImage(found, item.url)); } catch { /* name card */ } }
  }
  const svg = thumbs.placeholder(item && (item.sourceName || item.source));
  res.writeHead(200, { "content-type": "image/svg+xml", "cache-control": "private, max-age=600" });
  res.end(svg);
}
// What the browser gets for a headline.
const listed = it => ({ id: it.id, title: it.title, url: it.url, published: it.published, image: it.image ? "/api/img?u=" + encodeURIComponent(it.image) + "&r=" + encodeURIComponent(it.site || "") : "", source: it.source, sourceName: it.sourceName, summary: it.summary, kind: it.kind, group: it.group || "za" });

http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://x"), p = url.pathname;
    if (p === "/api/version") return send(res, 200, version.info());
    pb.reload();
    if (OPEN.has(p)) return file(res, p);
    if (await accountRoutes(req, res, p)) return;
    if (p === "/api/app-config") return send(res, 200, { accounts: pb.enabled, ...(pb.enabled ? { signups: false, portalUrl: await pb.portalUrl().catch(() => "") } : {}) });

    const isPage = p === "/" || p === "/index.html";
    if (PREVIEW) {   // NEWSROOM_PREVIEW=1: the app runs signed-out for a quick look (tests and screenshots only)
      if (p === "/api/state") return send(res, 200, previewState());
      if (p === "/api/article") { let fi = null; for (const it of feeds.state({}).items) if (it.url === url.searchParams.get("url")) fi = it; const art = await readArticle(String(url.searchParams.get("url") || ""), fi); return art.textLen ? send(res, 200, art) : send(res, 404, { code: "unreadable", message: "Could not read that page." }); }
      if (isPage) return file(res, "/index.html", { "x-newsroom": "app" });
      if (fs.existsSync(path.join(PUBLIC_DIR, path.normalize(p)))) return file(res, p);
    }
    if (!pb.enabled) {   // fail closed
      if (isPage) { res.writeHead(503, { "content-type": TYPES[".html"] }); return res.end(SETUP); }
      return send(res, 503, { code: "accounts_unavailable", message: "Accounts aren't set up yet." });
    }
    const user = await currentUser(req);
    if (!user || !gateOf(user).ok) {
      if (isPage) return file(res, "/gate.html");
      return user ? send(res, 403, { code: "no_access", message: gateOf(user).message }) : send(res, 401, { code: "signin_required", message: "Sign in to continue." });
    }
    if (req.method !== "GET" && !/application\/json/.test(req.headers["content-type"] || "")) return send(res, 415, { message: "JSON only." });
    if (isPage) { feeds.state(prefsOf(user)); return file(res, "/index.html", { "x-newsroom": "app" }); }   // sw.js keeps only this page for offline use, never the sign-in page   // warm the cache while the page loads

    if (p === "/api/img") return serveImage(res, url.searchParams.get("u") || "", url.searchParams.get("r") || "");
    const prefs = prefsOf(user);
    if (p === "/api/state") {
      if (url.searchParams.get("refresh") === "1") await feeds.refreshNow(prefs);
      const st = feeds.state(prefs);
      return send(res, 200, {
        sources: st.sources.map(s => ({ id: s.id, name: s.name, kind: s.kind, group: s.group || "za", custom: !!s.custom, count: (st.bySource[s.id] || []).length })),
        items: st.items.map(listed),
        topics: feeds.TOPICS.map(t => ({ id: t.id, name: t.name })),
        prefs, saved: savedList(user),
        user: { name: user.name || user.email || "", prefs: user.portal && user.portal.prefs || {} }
      });
    }
    if (p === "/api/topic") {
      const list = await feeds.topic(String(url.searchParams.get("g") || ""), String(url.searchParams.get("t") || ""), url.searchParams.get("refresh") === "1");
      return list ? send(res, 200, { items: list.slice(0, 60).map(listed) }) : send(res, 404, { message: "No such subject." });
    }
    if (p === "/api/thumb") {
      const u = String(url.searchParams.get("u") || "");
      return serveThumb(res, feeds.find(u, prefs) || savedList(user).find(s => s.url === u) || null);
    }
    if (p === "/api/article") {
      const u = String(url.searchParams.get("url") || "");
      if (!(await publicUrl(u))) return send(res, 400, { message: "Which article?" });
      const feedItem = feeds.find(u, prefs);
      const art = await readArticle(u, feedItem);
      return send(res, 200, art);
    }
    if (req.method === "POST") {
      const b = await body(req);
      if (p === "/api/prefs") {
        const cur = prefsOf(user);   // read again: another change may have landed while the body arrived
        const next = { ...cur, ...readerPrefs(b), sources: Array.isArray(b.sources) ? b.sources.filter(s => typeof s === "string").slice(0, 60) : cur.sources, custom: Array.isArray(b.custom) ? b.custom.filter(c => c && typeof c.name === "string" && /^https?:\/\//.test(c.url || "")).slice(0, 20).map(c => ({ name: c.name.slice(0, 40), url: c.url.slice(0, 500) })) : cur.custom, saved: cur.saved, theme: b.theme !== undefined ? String(b.theme).slice(0, 10) : cur.theme, known: Array.isArray(b.sources) ? feeds.ADDED : cur.known };
        await writePrefs(user.id, next);
        feeds.state(next);   // any new custom feed is fetched at once
        return send(res, 200, { ok: true, prefs: next });
      }
      if (p === "/api/save") {
        const u = String(b.url || "");
        if (!(await publicUrl(u))) return send(res, 400, { message: "Which article?" });
        const feedItem = feeds.find(u, prefs);
        const art = await readArticle(u, feedItem);
        // always keep a copy, however short, so it opens from Saved
        try { fs.writeFileSync(path.join(ARTICLES_DIR, art.id + ".json"), JSON.stringify({ ...art, at: Date.now() })); }
        catch { return send(res, 500, { message: "Could not keep a copy of that article." }); }
        const saved = savedList(user).filter(s => s.url !== u);
        saved.unshift({ id: art.id, url: u, title: art.title, source: art.source, hero: art.hero, published: art.published, savedAt: Date.now(), words: art.textLen });
        const next = { ...prefsOf(user), saved: saved.slice(0, 500) };   // read again: another save may have landed meanwhile
        await writePrefs(user.id, next);
        return send(res, 200, { ok: true, saved: next.saved });
      }
      if (p === "/api/unsave") {
        const u = String(b.url || "");
        const saved = savedList(user).filter(s => s.url !== u);
        const next = { ...prefs, saved };
        await writePrefs(user.id, next);
        return send(res, 200, { ok: true, saved });
      }
    }
    if (p === "/api/saved/article") {
      const u = String(url.searchParams.get("url") || "");
      const saved = savedList(user).find(s => s.url === u);
      const art = saved ? diskArt(saved.id) : null;
      if (!art) return send(res, 404, { message: "This article isn't saved any more." });
      return send(res, 200, art);
    }
    // The app's own pages (app.js, app.css...) after sign-in - same as Spotify Sync.
    if (req.method === "GET" && !p.startsWith("/api/")) return file(res, p);
    res.writeHead(404); res.end("Not found");
  } catch (e) {
    console.error("request:", e);
    if (!res.headersSent) send(res, 500, { message: "Something went wrong. Try again." });
    else res.end();
  }
}).listen(PORT, () => console.log("Newsroom on " + PORT));
feeds.start({});   // the built-in sources refresh at once, then every 15 minutes; custom feeds join as they are used
