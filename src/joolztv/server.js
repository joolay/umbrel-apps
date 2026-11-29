// JoolzTV: a TV-style front end for the Stremio streaming server that follows your JoolzApp accounts.
// Zero-dependency Node server.
//  - The household (up to 12 profiles) is stored here; every profile is one JoolzApp (PocketBase) account.
//  - Each profile's My List and watch progress live in <data>/users/<accountId>.json.
//  - The streaming server is never published: video goes through /s/<stream-token>/..., which only a signed-in profile can obtain.
//  - Serves the UI: a modern build for browsers and a compat build (Chromium 53 / LG webOS 4) picked from the User-Agent.
"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const test = process.env.NODE_ENV === "test";
const pb = test && process.env.JTV_PB ? require(path.resolve(process.env.JTV_PB)) : require("./pocketbase");
const guardians = test && process.env.JTV_PB ? { ageOf: u => (u.age == null ? null : u.age), isMinor: u => u.age != null && u.age < 18, statusOf: async u => ({ minor: u.age != null && u.age < 18, approved: true, parents: u.hasParent ? [{ name: "P", status: "approved" }] : [] }), inbox: async u => ({ pending: [], kids: (u.kids || []).map(id => ({ childId: id })) }) } : require("./guardians");
const activity = test && process.env.JTV_PB ? { touch() {} } : require("./activity");

const PORT = +process.env.PORT || 3900;
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, "data"));
const UI_DIR = path.resolve(process.env.UI_DIR || path.join(__dirname, "ui"));
const DIST_DIR = path.resolve(process.env.UI_DIST || path.join(__dirname, "dist"));
const DEVTEST_DIR = path.resolve(process.env.DEVTEST_DIR || path.join(__dirname, "devtest"));   // the first-run device check clips (made by make-clips.js)
const UPSTREAM = new URL(process.env.STREAM_UPSTREAM || "http://server:11470");
const INTERNAL = process.env.STREAM_INTERNAL || "http://127.0.0.1:11470";   // how the streaming server reaches itself (for transcoding)
const REQUIRE_ACCOUNTS = !/^(0|false|no)$/i.test(process.env.REQUIRE_ACCOUNTS || "1");
const subsync = require("./subsync");
const audiotracks = require("./audiotracks"), dlorder = require("./dlorder");
const streamcfg = require("./streamcfg"), thumbs = require("./thumbs"), marks = require("./marks"), community = require("./community"), tmdb = require("./tmdb"), avail = require("./avail").make({ tmdb }), tvupdate = require("./tvupdate");
const qrsignin = require("./qrsignin")({ portalCall: (fn, args) => pb.portalCall(fn, args), portalUrl: () => (pb.portalUrl ? pb.portalUrl() : "") });
const FFMPEG = process.env.FFMPEG || "ffmpeg", FFPROBE = process.env.FFPROBE || "ffprobe";
const APP_NAME = process.env.POCKETBASE_APP_NAME || "JoolzTV";
const MAX_PROFILES = 12, MAX_BODY = 2 * 1024 * 1024, MAX_RESUME = 200, MAX_LIST = 500, STREAM_TTL = 12 * 3600e3;
const USERS_DIR = path.join(DATA_DIR, "users");
tmdb.configure(path.join(DATA_DIR, "tmdb.key"), async name => (pb.portalOn && pb.portalOn() && pb.portalCall ? pb.portalCall("appSecret", [name]) : ""), path.join(DATA_DIR, "tmdb-cache.json"));
tmdb.refreshKey(true).catch(() => {});
fs.mkdirSync(USERS_DIR, { recursive: true });

/* ---------- small helpers ---------- */
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json", ".webmanifest": "application/manifest+json", ".ico": "image/x-icon", ".woff2": "font/woff2", ".mp4": "video/mp4", ".mkv": "video/x-matroska", ".ts": "video/mp2t", ".avi": "video/x-msvideo" };
const send = (res, code, obj, extra) => { res.writeHead(code, Object.assign({ "content-type": "application/json", "cache-control": "no-store" }, extra || {})); res.end(JSON.stringify(obj)); };
function readBody(req, max = MAX_BODY) {
  return new Promise((ok, bad) => {
    const chunks = []; let size = 0;
    req.on("data", c => { size += c.length; if (size > max) { bad(new Error("too large")); req.destroy(); } else chunks.push(c); });
    req.on("end", () => ok(Buffer.concat(chunks))); req.on("error", bad);
  });
}
async function jsonBody(req) { const t = (await readBody(req)).toString(); if (!t) return {}; try { return JSON.parse(t); } catch { throw Object.assign(new Error("bad json"), { status: 400 }); } }
const attempts = new Map();
function throttled(req, key, max, windowMs) {
  const ip = String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").split(",")[0].trim();
  const k = key + ":" + ip, now = Date.now();
  const a = (attempts.get(k) || []).filter(t => now - t < windowMs); a.push(now); attempts.set(k, a);
  if (attempts.size > 2000) attempts.clear();
  return a.length > max;
}
const validEmail = e => typeof e === "string" && e.length <= 200 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
function writeJson(file, obj) { const tmp = file + "." + process.pid + ".tmp"; fs.writeFileSync(tmp, JSON.stringify(obj)); fs.renameSync(tmp, file); }
function readJson(file, dflt) { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return dflt; } }

/* ---------- who may open the app (same rules as every JoolzApp app) ---------- */
function gateOf(u) {
  if (u.isAdmin) return { ok: true };
  if (u.guard && u.guard.minor && !u.guard.approved) return { ok: false, reason: "guardian_pending", message: "Waiting for approval of your account. Ask a parent or guardian to approve you on the JoolzApp dashboard." };
  if (!u.portal) return u.access ? { ok: true } : { ok: false, reason: "no_access", message: "The admin hasn't opened " + APP_NAME + " to you yet. Ask them to give you access, then try again." };
  const a = u.portal.app;
  if (a && a.enabled === false) return { ok: false, reason: "disabled", message: APP_NAME + " is switched off right now." };
  if (a && a.maintenance) return { ok: false, reason: "maintenance", message: a.message || APP_NAME + " is under maintenance. Try again soon." };
  if (!u.portal.access) return { ok: false, reason: "no_access", message: "You need approval to use " + APP_NAME + ". Open the JoolzApp dashboard, request access, then try again." };
  return { ok: true };
}
const publicUser = u => ({ id: u.id, email: u.email || "", name: u.name || "", isAdmin: !!u.isAdmin });
async function withGuard(u) { if (u) u.guard = await guardians.statusOf(u).catch(() => ({ minor: guardians.isMinor(u), approved: !guardians.isMinor(u) })); return u; }

/* ---------- sessions: header token; a sign-in lasts until the person or an admin signs them out ---------- */
const tokenCache = new Map(), checking = new Map();
const CACHE_FRESH = test && process.env.JTV_CACHE_MS !== undefined ? +process.env.JTV_CACHE_MS : 15000, CACHE_STALE = CACHE_FRESH ? 600000 : 0;   // a signed-in profile is re-checked at most every 15 s
const tokenOf = req => String(req.headers["x-jtv-token"] || "").trim();
/* The server's own sign-in token: s.<user>.<issued>.<mac>. It carries no expiry. How long it lives is decided here, from the last time the HOUSEHOLD was used. */
const TOUCH_MS = 600e3;
const mintSession = userId => { const body = "s." + b64u(userId) + "." + Date.now().toString(36); return body + "." + mac("sess:" + body); };
function parseSession(t) {
  const m = /^s\.([\w-]+)\.([0-9a-z]+)\.([\w-]{27})$/.exec(t); if (!m) return null;
  const want = Buffer.from(mac("sess:s." + m[1] + "." + m[2])), got = Buffer.from(m[3]);
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return null;
  return { userId: Buffer.from(m[1], "base64url").toString(), iat: parseInt(m[2], 36) };
}
/* Any signed-in request by any profile counts as use of the household, so one person using the app keeps everybody signed in. */
function touchHousehold(h, userId, force) {
  const now = Date.now(), me = profileOf(h, userId); if (!me) return;
  if (force || now - (h.lastActive || 0) > TOUCH_MS) { h.lastActive = now; writeJson(HH_FILE, h); }
}
// A sign-in lasts until the person (or an admin, in Portal Admin) signs them out: no idle expiry any more.
const householdIdle = () => false;
async function sessionUser(t) {
  const s = parseSession(t); if (!s) return null;
  const h = hh(), me = profileOf(h, s.userId);
  let u; try { u = await pb.getUser(s.userId); } catch (e) { if (e instanceof pb.PBError && [400, 401, 403, 404].includes(e.status)) return null; throw e; }
  if (!u) return null;
  if (u.portal && u.portal.signedOutAt && s.iat < u.portal.signedOutAt) return null;       // an admin signed this person out after this sign-in began
  await withGuard(u);                                      // minor or not (the kid rules need it)
  touchHousehold(h, s.userId); rememberPhoto(h, u);
  return u;
}
function verifyFresh(t, prev) {
  if (checking.has(t)) return checking.get(t);
  const p = (async () => {
    try {
      let u, fresh = null;
      if (t.startsWith("s.")) u = await sessionUser(t);
      else {                                                  // an older PocketBase token: accept it once, then swap it for a session token
        const j = await pb.verifyToken(t); u = j.record;
        const h = hh(); if (u && !householdIdle(h, u.id)) { touchHousehold(h, u.id); fresh = mintSession(u.id); } else u = null;
      }
      if (!u) { const n = { user: null, at: Date.now() }; tokenCache.set(t, n); return n; }
      await withGuard(u);
      activity.touch(u.id);
      const e = { user: u, at: Date.now(), fresh, renewedAt: prev && prev.renewedAt || 0 };
      tokenCache.set(t, e); if (tokenCache.size > 300) tokenCache.delete(tokenCache.keys().next().value);
      return e;
    } catch (e) {
      if (e instanceof pb.PBError && [400, 401, 403, 404].includes(e.status)) { const n = { user: null, at: Date.now() }; tokenCache.set(t, n); return n; }
      throw e;
    } finally { checking.delete(t); }
  })();
  checking.set(t, p); return p;
}
async function currentUser(req) {
  const t = tokenOf(req); if (!t) return null;
  let c = tokenCache.get(t); const age = c ? Date.now() - c.at : Infinity;
  if (c && age < CACHE_FRESH) { if (c.user) req._renew = c; return c.user; }
  if (c && c.user && age < CACHE_STALE) { verifyFresh(t, c).catch(() => {}); req._renew = c; return c.user; }
  c = await verifyFresh(t, c); if (c.user) req._renew = c; return c.user;
}
/* returns the signed-in user, or answers 401/403/503 itself and returns null */
async function requireUser(req, res) {
  if (!pb.enabled) { send(res, 503, { code: "accounts_unavailable", message: "Accounts aren't set up yet." }); return null; }
  let u; try { u = await currentUser(req); } catch (e) { send(res, e instanceof pb.PBError && e.status === 0 ? 503 : 502, { code: "accounts_unavailable", message: e.message }); return null; }
  if (!u) { send(res, 401, { code: "signin_required", message: "Sign in to continue." }); return null; }
  const g = gateOf(u); if (!g.ok) { send(res, 403, { code: g.reason, message: g.message }); return null; }
  return u;
}

/* ---------- household: up to 12 profiles, one JoolzApp account each ---------- */
const HH_FILE = path.join(DATA_DIR, "household.json");
const hh = () => { const h = readJson(HH_FILE, { profiles: {} }); if (!h.profiles) h.profiles = {}; return h; };
const live = h => Object.keys(h.profiles).map(k => h.profiles[k]).filter(p => !p.deleted).sort((a, b) => (a.created || 0) - (b.created || 0));
const profileOf = (h, userId) => live(h).filter(p => p.userId === userId)[0] || null;
const COLORS = ["#0a84ff", "#30d158", "#ff9f0a", "#bf5af2", "#ff375f", "#64d2ff", "#ffd60a", "#ac8e68", "#5e5ce6", "#32ade6", "#ff6482", "#63e6be"];
const AV_RE = /^a(0[1-9]|1\d|2[0-4])$/;                                    // the 24 built-in pictures (a01..a24, drawn in the app)
const nextAvatar = list => { const used = list.map(x => x.avatar); for (let i = 1; i <= 24; i++) { const id = "a" + String(i).padStart(2, "0"); if (!used.includes(id)) return id; } return "a" + String(1 + list.length % 24).padStart(2, "0"); };
const pubProfile = (p, selfId) => ({ id: p.id, name: p.name, color: p.color, owner: !!p.owner, self: p.userId === selfId, avatar: p.avatar || "", hasPhoto: !!p.photo, maxAge: p.maxAge == null ? null : p.maxAge, kid: isKid(p), kidFlag: !!p.kid, mode: p.mode || "off", titleCount: Object.keys(p.titles || {}).length });
const kidrules = require("./kidrules");
const HOUSE_TZ = () => { const h = hh(); return h.tz || process.env.TZ || "Africa/Johannesburg"; };
const AGE_LIMITS = [7, 10, 13, 16];
/* ---------- parents: who may change a kid's limits ---------- */
const isKid = p => !!(p.kid || p.minor);
const isMinorUser = u => !!(u && u.guard && u.guard.minor);
const kidsCache = new Map(), guardCache = new Map();
async function kidsOf(u) {                                 // the JoolzApp accounts this person looks after as a guardian
  const c = kidsCache.get(u.id); if (c && Date.now() - c.at < 60000) return c.v;
  let v = new Set(); try { const r = await guardians.inbox(u); v = new Set(((r && r.kids) || []).map(k => k.childId)); } catch {}
  kidsCache.set(u.id, { at: Date.now(), v }); return v;
}
async function hasGuardian(target) {                       // does the kid's JoolzApp account have a guardian linked?
  const c = guardCache.get(target.userId); if (c && Date.now() - c.at < 300000) return c.v;
  let v = false; try { const ku = await pb.getUser(target.userId); const st = await guardians.statusOf(ku); v = !!(st && st.parents && st.parents.length); } catch {}
  guardCache.set(target.userId, { at: Date.now(), v }); return v;
}
/* parent accounts only: an adult household member who is the kid's JoolzApp guardian, a JoolzApp admin, or the household owner when the kid has no guardian linked.
   Never the kid, never another kid, never any other adult. */
async function canManage(h, u, target) {
  if (!target || target.deleted || isMinorUser(u)) return false;
  if (u.isAdmin) return true;
  const me = profileOf(h, u.id); if (!me || target.userId === u.id) return false;
  if ((await kidsOf(u)).has(target.userId)) return true;
  return !!me.owner && !(await hasGuardian(target));
}
/* the photo on the person's JoolzApp account, as a small picture the app can show before anyone has signed in on a device */
const photoCache = new Map();
const photoFile = u => { const f = String(u && (u.avatar || u.photo) || ""); return /^[\w.\-]{1,200}$/.test(f) ? f : ""; };
async function photoOf(userId, file) {
  if (!file || !pb.superFetch || !pb.collection) return "";
  const key = userId + "/" + file; if (photoCache.has(key)) return photoCache.get(key);
  let out = "";
  try {
    const r = await pb.superFetch("/api/files/" + encodeURIComponent(pb.collection) + "/" + encodeURIComponent(userId) + "/" + encodeURIComponent(file) + "?thumb=160x160", {}, 15000);
    const type = String(r.headers.get("content-type") || "").split(";")[0];
    if (r.ok && /^image\/(png|jpe?g|webp|gif)$/.test(type)) { const b = Buffer.from(await r.arrayBuffer()); if (b.length <= 400e3) out = "data:" + type + ";base64," + b.toString("base64"); }
  } catch {}
  if (photoCache.size > 100) photoCache.clear(); photoCache.set(key, out); return out;
}
function rememberPhoto(h, u) {                  // keeps note of which profiles have a JoolzApp photo and whether the account is a minor (checked whenever that person signs in or is seen)
  const me = profileOf(h, u.id), f = photoFile(u), minor = !!(u.guard && u.guard.minor); if (!me || ((me.photo || "") === f && !!me.minor === minor)) return;
  me.photo = f; me.minor = minor; writeJson(HH_FILE, h);
}
const withPhotos = async (list, selfId) => Promise.all(list.map(async x => Object.assign(pubProfile(x, selfId), { photo: x.photo ? await photoOf(x.userId, x.photo) : "" })));

const QUALITIES = ["4K", "1080p", "720p"];
const bool = v => v === true;
function cleanSources(x) {                       // the household's source filters; only known fields, short values
  x = x && typeof x === "object" ? x : {}; const hide = x.hide && typeof x.hide === "object" ? x.hide : {};
  const providers = Array.isArray(x.providers) ? x.providers.filter(n => typeof n === "string" && /^[a-z0-9]{2,24}$/.test(n)).slice(0, 40) : [];
  const custom = typeof x.custom === "string" && /^https:\/\/[^\s"'<>]{4,300}$/.test(x.custom.trim()) ? x.custom.trim().replace(/\/manifest\.json.*$/, "").replace(/\/+$/, "") : "";
  return { hide: { dv: bool(hide.dv), hdr: bool(hide.hdr), remux: bool(hide.remux), threed: bool(hide.threed), unknown: bool(hide.unknown) },
    maxGb: [0, 4, 8, 15, 30].includes(x.maxGb) ? x.maxGb : 0, language: typeof x.language === "string" && /^[a-z]{0,20}$/.test(x.language) ? x.language : "", providers, custom };
}
async function householdRoutes(req, res, p) {
  const h = hh(), list = live(h);
  if (p === "/api/household" && req.method === "GET") {
    if (!list.length) return send(res, 200, { empty: true, max: MAX_PROFILES, profiles: [] });
    const u = await requireUser(req, res); if (!u) return;
    if (!profileOf(h, u.id) && !u.isAdmin) return send(res, 403, { code: "not_in_household", message: "This account isn't part of this household. Ask a household member to add you." });
    rememberPhoto(h, u);
    const manageable = []; for (const x of live(h)) if (await canManage(h, u, x)) manageable.push(x.id);
    return send(res, 200, { empty: false, max: MAX_PROFILES, profiles: await withPhotos(live(h), u.id), prefs: h.prefs || {}, manageable });
  }
  if (p === "/api/household/prefs" && req.method === "PUT") {
    const u = await requireUser(req, res); if (!u) return;
    if (!profileOf(h, u.id) && !u.isAdmin) return send(res, 403, { code: "not_in_household", message: "Only household members can change this." });
    if (u.portal && u.portal.readonly && !u.isAdmin) return send(res, 403, { code: "view_only", message: "Your account is view-only, so it cannot change the household's settings." });
    const body = await jsonBody(req), cur = h.prefs || {}, next = Object.assign({}, cur);
    if (body.quality !== undefined) { if (!QUALITIES.includes(body.quality)) return send(res, 400, { code: "bad_request", message: "Pick 4K, 1080p or 720p." }); next.quality = body.quality; }
    if (body.sources !== undefined) next.sources = cleanSources(body.sources);
    if (body.region !== undefined) { if (body.region !== "" && !/^[A-Z]{2}$/.test(body.region)) return send(res, 400, { code: "bad_request", message: "Pick a country." }); next.region = body.region; }
    if (body.locale !== undefined) { if (body.locale !== "" && !/^[a-z]{2}(-[A-Z]{2})?$/.test(body.locale)) return send(res, 400, { code: "bad_request", message: "Pick a language." }); next.locale = body.locale; }
    for (const [bk, nk] of [["genresMovie", "genresMovie"], ["genresSeries", "genresSeries"]]) {          // which genre rows Movies / TV Shows show (null = back to the common ones)
      if (body[bk] === undefined) continue;
      if (body[bk] === null) { delete next[nk]; continue; }
      if (!Array.isArray(body[bk]) || body[bk].length > 40) return send(res, 400, { code: "bad_request", message: "Pick up to 40 genres." });
      next[nk] = body[bk].filter(g => g && /^\d{1,6}$/.test(String(g.id))).map(g => ({ id: +g.id, name: String(g.name || "").replace(/[<>]/g, "").slice(0, 40) })).filter((g, i, a) => g.name && a.findIndex(x => x.id === g.id) === i);
    }
    next.ts = Date.now(); h.prefs = next; writeJson(HH_FILE, h);
    return send(res, 200, { prefs: next });
  }
  if (p === "/api/household/profiles" && req.method === "POST") {
    if (throttled(req, "addprofile", 20, 600e3)) return send(res, 429, { code: "slow_down", message: "Too many attempts. Try again in a few minutes." });
    const body = await jsonBody(req);
    let caller = null;
    if (list.length) { caller = await requireUser(req, res); if (!caller) return; if (!profileOf(h, caller.id) && !caller.isAdmin) return send(res, 403, { code: "not_in_household", message: "Only household members can add profiles." }); }
    if (list.length >= MAX_PROFILES) return send(res, 409, { code: "household_full", message: "A household can have up to " + MAX_PROFILES + " profiles." });
    const email = String(body.email || "").trim().toLowerCase(), byQr = !!(body.qr && typeof body.qr === "object");
    if (!byQr && (!validEmail(email) || !body.password)) return send(res, 400, { code: "bad_login", message: "Enter that person's JoolzApp email and password." });
    let j;
    try { j = await loginWith(byQr ? { qr: body.qr } : { email, password: body.password }); await withGuard(j.record); }
    catch (e) { if (e.code === "bad_login") return send(res, e.status, { code: e.code, message: e.message }); if (e instanceof pb.PBError && e.status === 400) return send(res, 400, { code: "bad_login", message: "That email and password don't match a JoolzApp account." }); throw e; }
    const g = gateOf(j.record); if (!g.ok) return send(res, 403, { code: g.reason, message: g.message });
    if (profileOf(h, j.record.id)) return send(res, 409, { code: "already_member", message: "That account already has a profile in this household." });
    const now = Date.now(), id = crypto.randomBytes(5).toString("hex");
    const name = String(body.name || j.record.name || email.split("@")[0]).trim().slice(0, 16) || "Profile";
    const used = list.map(x => x.color), color = /^#[0-9a-f]{6}$/i.test(body.color || "") ? body.color : (COLORS.filter(c => used.indexOf(c) < 0)[0] || COLORS[list.length % COLORS.length]);
    h.profiles[id] = { id, userId: j.record.id, name, color, owner: !list.length, created: now, ts: now, avatar: nextAvatar(list), photo: photoFile(j.record), minor: isMinorUser(j.record) };
    writeJson(HH_FILE, h);
    touchHousehold(h, j.record.id);
    return send(res, 201, { profile: pubProfile(h.profiles[id], j.record.id), token: mintSession(j.record.id), user: publicUser(j.record), profiles: await withPhotos(live(h), j.record.id) });
  }
  const tm = /^\/api\/household\/profiles\/([a-f0-9]{4,20})\/titles$/.exec(p);
  if (tm && (req.method === "GET" || req.method === "PUT")) {                       // a kid's list of blocked or allowed titles: parent accounts only
    const u = await requireUser(req, res); if (!u) return;
    const target = h.profiles[tm[1]]; if (!target || target.deleted) return send(res, 404, { code: "not_found", message: "No such profile." });
    if (!(await canManage(h, u, target))) return send(res, 403, { code: "forbidden", message: "Only a parent or guardian of this profile can see or change its list." });
    target.titles = target.titles || {};
    if (req.method === "PUT") {
      const body = await jsonBody(req);
      for (const id of Array.isArray(body.remove) ? body.remove.slice(0, 200) : []) delete target.titles[String(id)];
      for (const t of Array.isArray(body.add) ? body.add.slice(0, 50) : []) {
        const imdb = String(t && t.imdb || ""); if (!/^tt\d{5,12}$/.test(imdb)) return send(res, 400, { code: "bad_request", message: "Unknown title." });
        if (!target.titles[imdb] && Object.keys(target.titles).length >= 400) return send(res, 409, { code: "list_full", message: "The list can hold 400 titles." });
        target.titles[imdb] = { name: String(t.name || "").slice(0, 120), type: t.type === "series" ? "series" : "movie", poster: /^https:\/\/[^\s"'<>]{4,300}$/.test(t.poster || "") ? t.poster : "", ts: Date.now() };
      }
      target.ts = Date.now(); writeJson(HH_FILE, h);
    }
    return send(res, 200, { mode: target.mode || "off", titles: Object.keys(target.titles).map(k => Object.assign({ imdb: k }, target.titles[k])).sort((a, b) => b.ts - a.ts) });
  }
  const m = /^\/api\/household\/profiles\/([a-f0-9]{4,20})$/.exec(p);
  if (m && (req.method === "PATCH" || req.method === "DELETE")) {
    const u = await requireUser(req, res); if (!u) return;
    const target = h.profiles[m[1]]; if (!target || target.deleted) return send(res, 404, { code: "not_found", message: "No such profile." });
    const me = profileOf(h, u.id);
    if (!(u.isAdmin || target.userId === u.id || (me && me.owner))) return send(res, 403, { code: "forbidden", message: "Only that person or the household owner can change this profile." });
    if (req.method === "PATCH") {
      const body = await jsonBody(req);
      if (typeof body.name === "string" && body.name.trim()) target.name = body.name.trim().slice(0, 16);
      if (/^#[0-9a-f]{6}$/i.test(body.color || "")) target.color = body.color;
      if (body.maxAge !== undefined || body.mode !== undefined || body.kid !== undefined) {         // a kid's limits: parent accounts only (never the kid, never other adults)
        if (!(await canManage(h, u, target))) return send(res, 403, { code: "forbidden", message: "Only a parent or guardian of this profile can change its limits." });
        if (body.kid !== undefined) { if (typeof body.kid !== "boolean") return send(res, 400, { code: "bad_request", message: "Kid profile: on or off." }); if (body.kid) target.kid = true; else delete target.kid; }
        if (body.maxAge !== undefined) {
          if (body.maxAge !== null && !AGE_LIMITS.includes(body.maxAge)) return send(res, 400, { code: "bad_request", message: "Pick one of the age limits." });
          if (body.maxAge === null) delete target.maxAge; else target.maxAge = body.maxAge;
        }
        if (body.mode !== undefined) {
          if (!["off", "block", "allow"].includes(body.mode)) return send(res, 400, { code: "bad_request", message: "Pick off, block or allow." });
          if (body.mode === "off") delete target.mode; else target.mode = body.mode;
        }
      }
      if (body.avatar !== undefined) {
        if (body.avatar === "photo" ? !target.photo : !(body.avatar === "" || AV_RE.test(body.avatar))) return send(res, 400, { code: "bad_request", message: body.avatar === "photo" ? "That account has no JoolzApp photo." : "Pick one of the built-in pictures." });
        target.avatar = body.avatar;
      }
      target.ts = Date.now(); writeJson(HH_FILE, h);
      return send(res, 200, { profile: Object.assign(pubProfile(target, u.id), { photo: target.photo ? await photoOf(target.userId, target.photo) : "" }) });
    }
    target.deleted = true; target.ts = Date.now();
    const rest = live(h); if (target.owner && rest.length) { rest[0].owner = true; } target.owner = false;
    writeJson(HH_FILE, h);
    try { fs.unlinkSync(path.join(USERS_DIR, target.userId.replace(/[^a-zA-Z0-9_-]/g, "") + ".json")); } catch {}
    return send(res, 200, { ok: true, profiles: await withPhotos(rest, u.id) });
  }
  return send(res, 404, { code: "not_found" });
}

/* ---------- per-account data: My List + watch progress (newest entry wins) ---------- */
const userFile = id => path.join(USERS_DIR, String(id).replace(/[^a-zA-Z0-9_-]/g, "") + ".json");
const validEntry = e => e && typeof e === "object" && !Array.isArray(e) && typeof e.ts === "number" && isFinite(e.ts);
function mergeMap(cur, src, cap) {
  Object.keys(src || {}).forEach(id => { if (id.length <= 64 && validEntry(src[id]) && (!cur[id] || src[id].ts > (cur[id].ts || 0))) cur[id] = src[id]; });
  const ids = Object.keys(cur);
  if (ids.length > cap) ids.sort((a, b) => (cur[b].ts || 0) - (cur[a].ts || 0)).slice(cap).forEach(id => { delete cur[id]; });
  return cur;
}
/* recent searches: only {q, ts, del} survives, so nothing else can be stored through this */
function cleanSearches(m) { const out = {}; Object.keys(m && typeof m === "object" ? m : {}).slice(0, 60).forEach(k => { const e = m[k]; if (validEntry(e) && typeof e.q === "string") out[String(k).slice(0, 64)] = { q: e.q.slice(0, 80), ts: e.ts, del: e.del === true }; }); return out; }
function userData(id) { const d = readJson(userFile(id), {}); return { resume: d.resume || {}, list: d.list || {}, searches: d.searches || {}, theme: d.theme }; }
/* dark / light / auto (sunrise to sunset) belongs to the person's account, not the device */
async function themeRoute(req, res, u) {
  const d = readJson(userFile(u.id), {});
  if (req.method === "GET") return send(res, 200, { mode: ["dark", "light", "auto"].includes(d.theme) ? d.theme : "dark" });
  const m = (await jsonBody(req)).mode;
  if (!["dark", "light", "auto"].includes(m)) return send(res, 400, { code: "bad_request", message: "Pick Dark, Light or Auto." });
  d.theme = m; writeJson(userFile(u.id), d); return send(res, 200, { mode: m });
}
function syncRoutes(req, res, p, u) {
  if (p === "/api/state" && req.method === "GET") return send(res, 200, { state: userData(u.id) });
  return (async () => {
    const body = await jsonBody(req), st = body.state || {}, d = userData(u.id);
    mergeMap(d.resume, st.resume, MAX_RESUME); mergeMap(d.list, st.list, MAX_LIST); mergeMap(d.searches, cleanSearches(st.searches), 40);
    writeJson(userFile(u.id), d);
    send(res, 200, { state: d });
  })();
}

/* ---------- subtitle auto-sync: listens to the file's audio (read from the streaming server) and lines the subtitle up with the speech ---------- */
const syncing = new Set(); let syncActive = 0;
async function subsSync(req, res, u) {
  const body = await jsonBody(req), hash = String(body.infoHash || ""), idx = Number.isInteger(body.fileIdx) ? body.fileIdx : parseInt(body.fileIdx, 10), text = typeof body.subtitle === "string" ? body.subtitle : "";
  if (!/^[0-9a-fA-F]{40}$/.test(hash) || !(idx >= -1 && idx < 10000)) return send(res, 400, { code: "bad_request", message: "Auto-sync needs a torrent source." });
  if (text.length < 500 || text.length > 600000) return send(res, 400, { code: "bad_request", message: "That subtitle can't be used for auto-sync." });
  if (syncing.has(u.id)) return send(res, 429, { code: "busy", message: "Already lining up subtitles for you. Wait for it to finish." });
  if (syncActive >= 2) return send(res, 429, { code: "busy", message: "The server is busy lining up other subtitles. Try again in a minute." });
  syncing.add(u.id); syncActive++;
  try {
    const r = await subsync.sync({ url: UPSTREAM.origin + "/" + hash + "/" + idx, text, ffmpeg: FFMPEG, ffprobe: FFPROBE });
    return send(res, 200, r);
  } catch (e) {
    if (e.code === "no_ffmpeg") return send(res, 503, { code: "sync_unavailable", message: "Auto-sync isn't available on this server (ffmpeg is missing)." });
    if (["low_confidence", "few_cues", "inconsistent", "no_audio"].indexOf(e.code) >= 0) return send(res, 422, { code: e.code, message: e.message });
    if (e.code === "timeout") return send(res, 504, { code: "timeout", message: "Reading the audio took too long (the file may still be downloading). Try again in a moment." });
    console.error("subsync:", e.message); return send(res, 500, { code: "error", message: "Auto-sync failed." });
  } finally { syncing.delete(u.id); syncActive--; }
}

/* ---------- skip intro / credit scenes: the community databases, else the file's chapters ---------- */
const marksCache = new Map(); let marksActive = 0;
const cacheGet = k => { const e = marksCache.get(k); return e && Date.now() - e.at < 6 * 3600e3 ? e.v : null; };
const cacheSet = (k, v) => { if (marksCache.size > 300) marksCache.delete(marksCache.keys().next().value); marksCache.set(k, { at: Date.now(), v }); };
function fileOf(body) {
  const hash = String(body.infoHash || ""), idx = Number.isInteger(body.fileIdx) ? body.fileIdx : parseInt(body.fileIdx, 10);
  if (!/^[0-9a-fA-F]{40}$/.test(hash) || !(idx >= -1 && idx < 10000)) return null;
  return { key: hash.toLowerCase() + ":" + idx, url: UPSTREAM.origin + "/" + hash + "/" + idx };
}
const markErr = (res, e) => {
  if (e.code === "no_ffmpeg") return send(res, 503, { code: "marks_unavailable", message: "Skip buttons need ffmpeg, which is missing on this server." });
  if (e.code === "unreadable" || e.code === "timeout") return send(res, 422, { code: "unreadable", message: "The file could not be read right now." });
  console.error("marks:", e.message); return send(res, 500, { code: "error", message: "Could not check the file." });
};
async function marksRoutes(req, res, p, u) {
  if (p === "/api/marks/scan" && req.method === "POST") {                      // chapters: cheap, reads the start of the file
    const f = fileOf(await jsonBody(req)); if (!f) return send(res, 400, { code: "bad_request", message: "Needs a torrent source." });
    const hit = cacheGet("c:" + f.key); if (hit) return send(res, 200, hit);
    if (marksActive >= 4) return send(res, 429, { code: "busy", message: "Busy. Try again shortly." });
    marksActive++;
    try { const r = await marks.chapters(f.url, { ffprobe: FFPROBE }); cacheSet("c:" + f.key, r); return send(res, 200, r); } catch (e) { return markErr(res, e); } finally { marksActive--; }
  }
  if (p === "/api/audio" && req.method === "POST") {                          // the audio tracks inside the file, so English can be the default and the others can be chosen
    const f = fileOf(await jsonBody(req)); if (!f) return send(res, 400, { code: "bad_request", message: "Needs a torrent source." });
    const hit = cacheGet("a:" + f.key); if (hit) return send(res, 200, hit);
    if (marksActive >= 4) return send(res, 429, { code: "busy", message: "Busy. Try again shortly." });
    marksActive++;
    try { const r = { tracks: await audiotracks.probe(f.url, { ffprobe: FFPROBE }) }; cacheSet("a:" + f.key, r); return send(res, 200, r); } catch (e) { return markErr(res, e); } finally { marksActive--; }
  }
  if (p === "/api/marks/lookup" && req.method === "POST") {                    // what the community skip databases know about this film / episode
    const body = await jsonBody(req), imdb = String(body.imdb || ""), duration = +body.duration || 0;
    const season = body.season == null ? null : parseInt(body.season, 10), episode = body.episode == null ? null : parseInt(body.episode, 10);
    if (!/^tt\d{5,12}$/.test(imdb) || (season !== null && !(season >= 0 && season < 10000)) || (episode !== null && !(episode >= 0 && episode < 10000)) || (season === null) !== (episode === null)) return send(res, 400, { code: "bad_request", message: "Unknown title." });
    const key = "l:" + imdb + ":" + season + ":" + episode + ":" + Math.round(duration / 60), hit = cacheGet(key); if (hit) return send(res, 200, hit);
    try { const r = await community.lookup({ imdb, season, episode, duration }); cacheSet(key, r); return send(res, 200, r); }
    catch (e) { if (e.code === "unreachable") return send(res, 502, { code: "unreachable", message: "The skip databases could not be reached." }); return markErr(res, e); }
  }
  return send(res, 404, { code: "not_found" });
}

/* ---------- TMDB: details, artwork, lists, people (needs a key; without one everything quietly stays with Cinemeta) ---------- */
function ageLimitOf(h, u) {                       // the youngest age rating this person may watch: the owner's limit for the profile, and the account's own age when JoolzApp says it is a minor
  const me = profileOf(h, u.id), a = [];
  if (me && me.maxAge != null) a.push(me.maxAge);
  if (u.guard && u.guard.minor) { let age = null; try { age = guardians.ageOf(u); } catch {} if (age != null) a.push(age); }
  return a.length ? Math.min.apply(null, a) : null;
}
const loc = url => { const l = url.searchParams.get("locale") || "", r = url.searchParams.get("region") || ""; return { locale: /^[a-z]{2}(-[A-Z]{2})?$/.test(l) ? l : "en-US", region: /^[A-Z]{2}$/.test(r) ? r : "" }; };
const tmdbErr = (res, e) => {
  if (e.code === "off") return send(res, 503, { code: "tmdb_off", message: "TMDB is not set up." });
  if (e.code === "bad_key") return send(res, 503, { code: "tmdb_key", message: "TMDB refused the key. An admin can enter it again in Settings." });
  if (e.code === "not_found") return send(res, 404, { code: "not_found", message: "TMDB does not know that title." });
  if (e.code === "bad_request") return send(res, 400, { code: "bad_request", message: "Bad request." });
  if (e.code === "busy") return send(res, 429, { code: "busy", message: "TMDB is busy. Try again shortly." });
  console.error("tmdb:", e.message); return send(res, 502, { code: "upstream", message: "TMDB could not be reached." });
};
const idOk = v => /^\d{1,9}$/.test(String(v || ""));
/* lists only show titles with at least one source (a title the sources add-on says has nothing is dropped; if it cannot be asked the title stays) */
function sourcesBase(h) { return String(process.env.SOURCES_URL || Sources.url(Sources.normalize((h.prefs || {}).sources)) || "").replace(/\/+$/, ""); }
async function withSources(h, r) { const base = sourcesBase(h); if (!base || !r) return r; if (Array.isArray(r.items)) r.items = await avail.filter(r.items, { base }); if (Array.isArray(r.titles)) { const sp = await avail.split(r.titles, { base }); r.titles = sp.keep; r.unavailable = sp.other; } return r; }
async function tmdbRoutes(req, res, p, u) {
  const url = new URL(req.url, "http://x"), q = url.searchParams, l = loc(url);
  if (p === "/api/tmdb/status") { await tmdb.refreshKey(!!u.isAdmin); return send(res, 200, { enabled: tmdb.enabled(), source: tmdb.keySource(), canSetKey: !!u.isAdmin && tmdb.keySource() !== "portal", limit: tmdb.enabled() ? ageLimitOf(hh(), u) : null }); }
  if (p === "/api/tmdb/key" && req.method === "PUT") {
    if (!u.isAdmin) return send(res, 403, { code: "forbidden", message: "Only a JoolzApp admin can set the TMDB key." });
    await tmdb.refreshKey(true);
    try { tmdb.setKey((await jsonBody(req)).key); } catch (e) { if (e.code === "bad_key") return send(res, 400, { code: "bad_request", message: e.message }); throw e; }
    return send(res, 200, { enabled: tmdb.enabled() });
  }
  if (p === "/api/tmdb/backfill" && req.method === "POST") {                       // admin: fill in cached titles that are missing details right now (it also runs by itself every few hours)
    if (!u.isAdmin) return send(res, 403, { code: "forbidden", message: "Only a JoolzApp admin can do that." });
    if (!tmdb.enabled()) return send(res, 503, { code: "tmdb_off", message: "TMDB is not set up." });
    tmdb.backfill(+(await jsonBody(req).catch(() => ({}))).max || 40).catch(() => {}); return send(res, 202, { started: true, stats: tmdb.cacheStats() });
  }
  if (!tmdb.enabled()) return send(res, 503, { code: "tmdb_off", message: "TMDB is not set up." });
  const h = hh(), limit = ageLimitOf(h, u), me0 = profileOf(h, u.id), hid = me0 && isKid(me0) ? h.hidden || {} : null;
  /* a title a parent hid is gone from every row, search and collection of a kids profile (matched by TMDB id, and by IMDb id when a card has one) */
  const hidT = new Set(hid ? Object.keys(hid).map(k => String(hid[k].tmdb || "")).filter(Boolean) : []);
  const gone = x => x && typeof x === "object" && (x.tmdb != null && hidT.has(String(x.tmdb)) || (x.imdb && hid && hid[x.imdb]));
  const snd = (rs, body) => { if (hid && body && typeof body === "object") for (const k of Object.keys(body)) if (Array.isArray(body[k]) && body[k].some(x => x && (x.tmdb != null || x.imdb))) body[k] = body[k].filter(x => !gone(x)); return send(rs, 200, body); };
  try {
    if (p === "/api/tmdb/title") {
      const imdb = q.get("imdb") || "", t = q.get("tmdb") || "";
      if (!/^tt\d{5,12}$/.test(imdb) && !idOk(t)) return send(res, 400, { code: "bad_request", message: "Unknown title." });
      return snd(res, await tmdb.title({ imdb: /^tt/.test(imdb) ? imdb : "", tmdb: idOk(t) ? t : "", type: q.get("type") || "movie", locale: l.locale, region: l.region }));
    }
    if (p === "/api/tmdb/season") { if (!idOk(q.get("tmdb")) || !idOk(q.get("season"))) return send(res, 400, { code: "bad_request", message: "Unknown season." }); return snd(res, await tmdb.season({ tmdb: q.get("tmdb"), season: q.get("season"), locale: l.locale })); }
    if (p === "/api/tmdb/list") { const kind = q.get("kind") || "popular"; return snd(res, await withSources(h, await tmdb.list({ kind, type: q.get("type") || "movie", locale: l.locale, region: l.region, page: Math.min(+q.get("page") || 1, 20), released: kind !== "soon" && kind !== "now", noPoster: !!sourcesBase(h) }))); }
    if (p === "/api/tmdb/genres") return snd(res, { genres: await tmdb.genres({ type: q.get("type") || "movie", locale: l.locale }) });
    if (p === "/api/tmdb/discover") return snd(res, await tmdb.discover({ type: q.get("type") || "movie", genre: q.get("genre"), year: q.get("year"), sort: q.get("sort"), locale: l.locale, region: l.region, page: Math.min(+q.get("page") || 1, 50), maxAge: limit, released: true, noPoster: !!sourcesBase(h) }).then(r => withSources(h, r)));
    if (p === "/api/tmdb/person") { if (!idOk(q.get("id"))) return send(res, 400, { code: "bad_request", message: "Unknown person." }); return snd(res, await tmdb.person({ id: q.get("id"), locale: l.locale })); }
    if (p === "/api/tmdb/collections") return snd(res, { collections: await tmdb.collections({ q: q.get("q"), locale: l.locale }) });
    if (p === "/api/tmdb/collection") { if (!idOk(q.get("id"))) return send(res, 400, { code: "bad_request", message: "Unknown collection." }); return snd(res, await tmdb.collection({ id: q.get("id"), locale: l.locale })); }
    if (p === "/api/tmdb/search") { const s = String(q.get("q") || "").trim(); if (s.length < 2) return snd(res, { people: [], titles: [] }); return snd(res, await withSources(h, await tmdb.search({ q: s, locale: l.locale, noPoster: !!sourcesBase(h) }))); }
    if (p === "/api/tmdb/resolve") { if (!idOk(q.get("tmdb"))) return send(res, 400, { code: "bad_request", message: "Unknown title." }); return snd(res, await tmdb.resolve({ tmdb: q.get("tmdb"), type: q.get("type") || "movie" })); }
    return send(res, 404, { code: "not_found" });
  } catch (e) { return tmdbErr(res, e); }
}
/* ---------- kids: screen time, hide / recommend, what they are watching ---------- */
const kidProfiles = h => live(h).filter(isKid);
async function managedKids(h, u) { const out = []; for (const k of kidProfiles(h)) if (await canManage(h, u, k)) out.push(k); return out; }
const titleOf = b => ({ imdb: String(b && b.imdb || ""), name: b && b.name, type: b && b.type, poster: b && b.poster });
async function kidsRoutes(req, res, p, u) {
  const h = hh(), now = Date.now(), me = profileOf(h, u.id), tz = HOUSE_TZ();
  if (p === "/api/kids/tick" && req.method === "POST") {                          // the player reports every 30 s while a kid is actually playing
    const b = await jsonBody(req); if (!me || !isKid(me)) return send(res, 200, { allowed: true, remaining: null });
    const secs = Math.min(90, Math.max(0, Number(b.seconds) || 0));
    if (secs > 0) kidrules.addPlay(h, me.id, secs, now, tz);
    kidrules.noteWatch(h, me.id, b, now); writeJson(HH_FILE, h);
    return send(res, 200, kidrules.status(h, me, now, tz));
  }
  if (me && isKid(me) && (p === "/api/kids/parents" || p === "/api/kids/ask-time")) {       // a kid asks for more time: a parent picks their name and types their own Quick Access code
    const parents = [];
    for (const x of live(h)) { if (isKid(x)) continue; let pu; try { pu = await withGuard(await pb.getUser(x.userId)); } catch { continue; } if (await canManage(h, pu, me)) parents.push({ x, pu }); }
    if (p === "/api/kids/parents" && req.method === "GET") {
      const out = []; for (const o of parents) { let kind = null; try { if (pb.portalOn && pb.portalOn()) { const q = await pb.portalCall("qa.status", [o.x.userId]); kind = (q && q.kind) || null; } } catch {} out.push({ id: o.x.id, name: o.x.name, color: o.x.color, avatar: o.x.avatar || "", kind }); }
      return send(res, 200, { parents: out });
    }
    if (p === "/api/kids/ask-time" && req.method === "POST") {
      const b = await jsonBody(req), par = parents.find(o => o.x.id === b.parent), mins = Number(b.minutes);
      if (!par || !kidrules.EXTEND_CHOICES.includes(mins)) return send(res, 400, { code: "bad_request", message: "Pick a parent and a time." });
      if (!(pb.portalOn && pb.portalOn())) return send(res, 503, { code: "quick_unavailable", message: "Extending time needs JoolzTV to be linked to Portal Admin." });
      try { await pb.portalCall("qa.check", [par.x.userId, String(b.code || "")]); }
      catch (e) { const st = Number(e.status) || 500; return send(res, st === 401 || st === 429 || st === 404 ? st : 502, { code: st === 404 ? "no_code" : "wrong_code", message: st === 404 ? par.x.name + " has not set up a Quick Access code." : String(e.message || "Wrong code.") }); }
      kidrules.extend(h.profiles[me.id], mins, now); writeJson(HH_FILE, h); return send(res, 200, { ok: true, minutes: mins });
    }
    return send(res, 404, { code: "not_found" });
  }
  const kids = await managedKids(h, u);
  if (p === "/api/kids/watching" && req.method === "GET") {
    if (!kids.length) return send(res, 403, { code: "forbidden", message: "Only a parent or guardian sees this." });
    return send(res, 200, { kids: kids.map(k => { const w = (h.watch && h.watch[k.id]) || {}, e = kidrules.effective(h, k), st = kidrules.status(h, k, now, tz);
      return { id: k.id, name: k.name, color: k.color, avatar: k.avatar || "", usedMin: Math.round(st.usedMin), dailyMin: e.dailyMin, dailyCustom: e.dailyCustom, windDown: e.windDown, windCustom: e.windCustom, extendedUntil: k.ext && k.ext.until > now ? k.ext.until : 0,
        recent: Object.keys(w).map(i => Object.assign({ imdb: i }, w[i])).sort((a, b) => b.at - a.at).slice(0, 20), recommended: Object.keys(k.recommended || {}).length }; }),
      all: { dailyMin: (h.kidsAll || {}).dailyMin == null ? null : h.kidsAll.dailyMin, windDown: (h.kidsAll || {}).windDown || null }, hiddenCount: Object.keys(h.hidden || {}).length });
  }
  if (!kids.length) return send(res, 403, { code: "forbidden", message: "Only a parent or guardian can do this." });
  if (p === "/api/kids/hidden" && req.method === "GET") return send(res, 200, { titles: Object.keys(h.hidden || {}).map(i => Object.assign({ imdb: i }, h.hidden[i])).sort((a, b) => b.ts - a.ts) });
  if (req.method !== "POST") return send(res, 404, { code: "not_found" });
  const b = await jsonBody(req);
  if (p === "/api/kids/hide") { if (!kidrules.hide(h, titleOf(b), now)) return send(res, 400, { code: "bad_request", message: "Unknown title, or the hidden list is full." });
    try { const f = await tmdb.find(String(b.imdb)); if (f && h.hidden[b.imdb]) h.hidden[b.imdb].tmdb = String(f.tmdb); } catch {}                 /* so TMDB rows (which carry no IMDb id) can drop it too */
    writeJson(HH_FILE, h); return send(res, 200, { ok: true }); }
  if (p === "/api/kids/unhide") { kidrules.unhide(h, String(b.imdb || "")); writeJson(HH_FILE, h); return send(res, 200, { ok: true }); }
  if (p === "/api/kids/recommend") {
    const ids = b.profiles === "all" ? kids.map(k => k.id) : (Array.isArray(b.profiles) ? b.profiles : []).filter(i => kids.some(k => k.id === i));
    if (!ids.length) return send(res, 400, { code: "bad_request", message: "Pick one or both kids." });
    let n = 0; for (const k of kids) if (ids.includes(k.id) && kidrules.recommend(h.profiles[k.id], titleOf(b), now, me ? me.name : "")) n++;
    writeJson(HH_FILE, h); return send(res, 200, { ok: true, sent: n });
  }
  if (p === "/api/kids/limits") {                                                    // profile: a kid's id, or "all"
    const patch = {}; if ("dailyMin" in b) patch.dailyMin = b.dailyMin; if ("windDown" in b) patch.windDown = b.windDown;
    let target = null; if (b.profile !== "all") { target = kids.find(k => k.id === b.profile); if (!target) return send(res, 404, { code: "not_found", message: "No such profile." }); }
    const bad = kidrules.setLimits(h, target ? h.profiles[target.id] : null, patch); if (bad) return send(res, 400, { code: "bad_request", message: bad });
    if (!target && b.resetAll === true) for (const k of kids) { const pk = h.profiles[k.id]; if (pk.limits) { for (const f of Object.keys(patch)) delete pk.limits[f]; if (!Object.keys(pk.limits).length) delete pk.limits; } }
    writeJson(HH_FILE, h); return send(res, 200, { ok: true });
  }
  if (p === "/api/kids/extend") {                                                    // more time for one kid or all: the parent's Quick Access code is asked each time
    if (!(pb.portalOn && pb.portalOn())) return send(res, 503, { code: "quick_unavailable", message: "Extending time needs JoolzTV to be linked to Portal Admin." });
    try { await pb.portalCall("qa.check", [u.id, String(b.code || "")]); }
    catch (e) { const st = Number(e.status) || 500; return send(res, st === 401 || st === 429 || st === 404 ? st : 502, { code: st === 404 ? "no_code" : "wrong_code", message: st === 404 ? "Set up a Quick Access code first (Settings)." : String(e.message || "Wrong code.") }); }
    const mins = Number(b.minutes), list = b.profile === "all" ? kids : kids.filter(k => k.id === b.profile);
    if (!list.length || !kidrules.EXTEND_CHOICES.includes(mins)) return send(res, 400, { code: "bad_request", message: "Pick a kid and a time." });
    for (const k of list) kidrules.extend(h.profiles[k.id], mins, now);
    writeJson(HH_FILE, h); return send(res, 200, { ok: true, minutes: mins });
  }
  return send(res, 404, { code: "not_found" });
}

/* ---------- what this profile may watch: the global adult block (everyone), then the kid rules ---------- */
const adultCache = new Map();
const CINEMETA = process.env.CINEMETA_URL || "https://v3-cinemeta.strem.io";
async function cinemetaAdult(imdb, type) {                // without TMDB: Cinemeta's own genres
  try {
    const r = await fetch(CINEMETA + "/meta/" + (type === "series" ? "series" : "movie") + "/" + imdb + ".json", { headers: { "user-agent": "JoolzTV" }, signal: AbortSignal.timeout(6000) });
    if (!r.ok) return null; const j = await r.json(), g = (j.meta && j.meta.genres) || [];
    return { adult: g.some(x => /^adult$/i.test(String(x))), why: "Adult genre", cert: null };
  } catch { return null; }
}
/* {adult, why, cert} for everyone, or null when nothing can say */
async function adultDecision(imdb, type) {
  const hit = adultCache.get(imdb); if (hit && Date.now() - hit.at < 7 * 864e5) return hit.v;
  let v = null;
  if (tmdb.enabled()) { try { v = await tmdb.adultOf({ imdb, type }); } catch (e) { if (e.code !== "not_found") v = null; } }
  if (!v || !v.adult) { const c = await cinemetaAdult(imdb, type); if (c && c.adult) v = c; else if (!v) v = c; }
  if (adultCache.size > 3000) adultCache.delete(adultCache.keys().next().value); adultCache.set(imdb, { at: Date.now(), v }); return v;
}
const NOT_ADULT_OK = { ok: true };
async function titleDecision(u, imdb, type, region) {
  const adult = await adultDecision(imdb, type);
  if (adult && adult.adult) return { ok: false, reason: "adult", message: "This title is blocked on JoolzTV for everyone (adult content)." };
  const h = hh(), me = profileOf(h, u.id), limit = ageLimitOf(h, u), mode = me && isKid(me) ? (me.mode || "off") : "off", listed = !!(me && me.titles && me.titles[imdb]);
  if (me && isKid(me)) {
    if (h.hidden && h.hidden[imdb]) return { ok: false, reason: "hidden", message: "This title is hidden from kids by a parent." };
    const st = kidrules.status(h, me, Date.now(), HOUSE_TZ()); if (!st.allowed) return { ok: false, reason: "time", message: st.reason === "winddown" ? "It is past winding-down time. Ask a parent for more time." : "Today's screen time is used up. Ask a parent for more time." };
  }
  if (mode === "allow") { if (listed) return { ok: true, limit, rating: adult && adult.cert ? adult.cert.rating : undefined }; return { ok: false, reason: "not_allowed", message: "Only titles chosen by your parents are available on this profile." }; }
  if (mode === "block" && listed) return { ok: false, reason: "blocked", message: "Your parents have blocked this title." };
  if (limit === null || !tmdb.enabled()) return { ok: true, limit };
  try {
    const c = await tmdb.ageOf({ imdb, type, region });
    if (!c || c.age === null) return { ok: false, reason: "unrated", limit, message: "This title has no age rating, so it is not available on a profile with an age limit." };
    if (c.age > limit) return { ok: false, reason: "age", limit, rating: c.rating, message: "Rated " + c.rating + ". This profile is limited to ages " + limit + " and under." };
    return { ok: true, limit, rating: c.rating };
  } catch (e) { if (e.code === "not_found") return { ok: false, reason: "unrated", limit, message: "This title could not be age-checked, so it is not available on a profile with an age limit." }; throw e; }
}
async function playCheck(req, res, u) {                 // POST /api/title-check and /api/play-check
  const body = await jsonBody(req), imdb = String(body.imdb || ""), region = /^[A-Z]{2}$/.test(body.region || "") ? body.region : "";
  if (!/^tt\d{5,12}$/.test(imdb)) return send(res, 200, { ok: true });
  try { return send(res, 200, await titleDecision(u, imdb, body.type === "series" ? "series" : "movie", region)); } catch (e) { return tmdbErr(res, e); }
}
function policyRoute(res, u) {                           // what this profile's home and search must respect
  const h = hh(), me = profileOf(h, u.id), kid = !!(me && isKid(me)), mode = kid ? (me.mode || "off") : "off";
  const out = { hidden: kid ? Object.keys(h.hidden || {}) : [], recommended: kid ? Object.keys(me.recommended || {}).map(k => Object.assign({ imdb: k }, me.recommended[k])).sort((a, b) => b.ts - a.ts).slice(0, 30) : [], screen: kid ? kidrules.status(h, me, Date.now(), HOUSE_TZ()) : null };
  send(res, 200, { ...out, kid, mode, limit: ageLimitOf(h, u), allowed: mode === "allow" ? Object.keys(me.titles || {}).map(k => Object.assign({ imdb: k }, me.titles[k])) : [] });
}

/* ---------- seek preview pictures: one small picture at a time, only for parts of the file the player has already loaded ---------- */
const thumbCache = new Map(); let thumbActive = 0; const thumbBusy = new Map();
async function thumbRoute(req, res, u) {
  const q = new URL(req.url, "http://x").searchParams, f = fileOf({ infoHash: q.get("hash"), fileIdx: q.get("idx") }), t = parseInt(q.get("t"), 10);
  if (!f || !(t >= 0 && t < 86400)) return send(res, 400, { code: "bad_request", message: "Needs a torrent source and a time." });
  const hit = thumbCache.get(f.key + ":" + t);
  const out = b => { res.writeHead(200, { "content-type": "image/jpeg", "cache-control": "private, max-age=86400", "content-length": b.length }); res.end(b); };
  if (hit) return out(hit);
  if ((thumbBusy.get(u.id) || 0) >= 2 || thumbActive >= 3) return send(res, 429, { code: "busy", message: "Busy." });
  thumbBusy.set(u.id, (thumbBusy.get(u.id) || 0) + 1); thumbActive++;
  try { const b = await thumbs.frame(f.url, t, { ffmpeg: FFMPEG }); if (thumbCache.size > 2500) thumbCache.delete(thumbCache.keys().next().value); thumbCache.set(f.key + ":" + t, b); return out(b); }
  catch (e) {
    if (e.code === "no_ffmpeg") return send(res, 503, { code: "thumbs_unavailable", message: "Previews need ffmpeg." });
    if (e.code === "no_frame" || e.code === "timeout") return send(res, 422, { code: "no_frame", message: "No picture there." });
    console.error("thumb:", e.message); return send(res, 500, { code: "error", message: "Could not make a preview." });
  } finally { const n = (thumbBusy.get(u.id) || 1) - 1; if (n > 0) thumbBusy.set(u.id, n); else thumbBusy.delete(u.id); thumbActive--; }
}

/* ---------- prefetch: read part of the file on the server (not sent anywhere) so the streaming server downloads it ahead of playback ---------- */
const preBusy = new Set(); let preActive = 0; const PRE_MAX = 80e6;
async function prefetchRoute(req, res, u) {
  const body = await jsonBody(req), f = fileOf(body), a = Number(body.from), b = Number(body.to);
  if (!f || !(Number.isInteger(a) && Number.isInteger(b) && a >= 0 && b > a && b - a <= PRE_MAX)) return send(res, 400, { code: "bad_request", message: "Needs a torrent source and a byte range." });
  if (preBusy.has(u.id) || preActive >= 2) return send(res, 429, { code: "busy", message: "Busy." });
  preBusy.add(u.id); preActive++;
  const ac = new AbortController(); req.on("close", () => { if (!res.writableEnded) ac.abort(); });
  const timer = setTimeout(() => ac.abort(), 150000);
  try {
    const r = await fetch(f.url, { headers: { range: "bytes=" + a + "-" + b }, signal: ac.signal });
    if (r.status !== 206 && r.status !== 200) return send(res, 502, { code: "upstream", message: "The streaming server could not read that part." });
    let n = 0; for await (const c of r.body) n += c.length;                    // read it all, keep nothing
    return send(res, 200, { ok: true, bytes: n });
  } catch (e) { if (ac.signal.aborted) { if (!res.writableEnded && !res.destroyed) send(res, 504, { code: "timeout", message: "That part did not arrive in time." }); return; } console.error("prefetch:", e.message); return send(res, 502, { code: "upstream", message: "The streaming server could not read that part." }); }
  finally { clearTimeout(timer); preBusy.delete(u.id); preActive--; }
}

/* ---------- the streaming server's cache (50 GB by default) ---------- */
const STREAMCFG_FILE = path.join(DATA_DIR, "stream-settings.json");
const CACHE_CHOICES_GB = [2, 5, 10, 25, 50, 100, 200];
function freeBytes() { try { const st = fs.statfsSync(DATA_DIR); return st.bavail * st.bsize; } catch { return null; } }
async function applyCacheAtStart() {                         // once: ask for 50 GB, read it back, remember what the server said
  const done = readJson(STREAMCFG_FILE, null); if (done && done.done) return;
  for (let i = 0; i < 40; i++) {
    try {
      const r = await streamcfg.setCache(UPSTREAM.origin, streamcfg.DEFAULT);
      writeJson(STREAMCFG_FILE, Object.assign(r, { done: true, at: Date.now() })); console.log("streaming cache:", r.ok ? "50 GB set" : "the server reports " + r.reported); return;
    } catch (e) { if (e.code === "refused") { writeJson(STREAMCFG_FILE, { requested: streamcfg.DEFAULT, reported: null, ok: false, refused: true, done: true, at: Date.now() }); return; } }
    await new Promise(r => setTimeout(r, 15000));
  }
}
if (!test || process.env.JTV_CACHE_APPLY) setTimeout(() => applyCacheAtStart().catch(() => {}), test ? 100 : 1500);
/* Torrent tuning: every start (a rebuilt streaming server forgets nothing, but a reset one would), after the server answers; the outcome is kept for the owner to read in stream-torrent.json */
const TORRENT_FILE = path.join(DATA_DIR, "stream-torrent.json");
async function applyTorrentTuning() {
  for (let i = 0; i < 40; i++) {
    try { const r = await streamcfg.tune(UPSTREAM.origin); writeJson(TORRENT_FILE, Object.assign(r, { at: Date.now() })); console.log("torrent tuning:", JSON.stringify(r.applied), r.skipped.length ? "not offered by the server: " + r.skipped.join(", ") : ""); return; }
    catch (e) { if (e.code === "refused") { writeJson(TORRENT_FILE, { refused: true, at: Date.now() }); return; } }
    await new Promise(r => setTimeout(r, 15000));
  }
}
if (!test || process.env.JTV_TORRENT_APPLY) setTimeout(() => applyTorrentTuning().catch(() => {}), test ? 150 : 4000);
async function cacheRoute(req, res, u) {
  const saved = readJson(STREAMCFG_FILE, {});
  if (req.method === "GET") {
    let live = null; try { const v = await streamcfg.values(UPSTREAM.origin); live = v.cacheSize === undefined ? null : v.cacheSize; } catch {}
    return send(res, 200, { requested: saved.requested || null, reported: live !== null ? live : (saved.reported === undefined ? null : saved.reported), ok: saved.ok === true, tried: !!saved.done, canSet: !!u.isAdmin, freeBytes: freeBytes(), choices: CACHE_CHOICES_GB });
  }
  if (!u.isAdmin) return send(res, 403, { code: "forbidden", message: "Only a JoolzApp admin can change the streaming cache." });
  const body = await jsonBody(req), gb = Number(body.gb);
  if (!CACHE_CHOICES_GB.includes(gb)) return send(res, 400, { code: "bad_request", message: "Pick one of the sizes." });
  try {
    const r = await streamcfg.setCache(UPSTREAM.origin, gb * streamcfg.GIB); writeJson(STREAMCFG_FILE, Object.assign(r, { done: true, at: Date.now() }));
    if (!r.ok) return send(res, 409, { code: "not_accepted", message: "The streaming server did not accept " + gb + " GB. It reports " + (r.reported === null ? "nothing" : (Number(r.reported) / streamcfg.GIB).toFixed(1) + " GB") + ".", reported: r.reported });
    return send(res, 200, { ok: true, reported: r.reported, freeBytes: freeBytes() });
  } catch (e) { return send(res, 502, { code: "upstream", message: "The streaming server could not be reached." }); }
}

/* ---------- download ahead: the server reads a whole file from the streaming server and throws it away, so it is downloaded into the cache before anyone watches ---------- */
const DL_FILE = path.join(DATA_DIR, "downloads.json");
let dl = readJson(DL_FILE, { jobs: {} }); if (!dl.jobs) dl.jobs = {};
const dlActive = new Map(); let dlSaveT = null;
const dlSave = (now) => { clearTimeout(dlSaveT); const w = () => { try { writeJson(DL_FILE, dl); } catch {} }; if (now) w(); else dlSaveT = setTimeout(w, 3000); };
Object.values(dl.jobs).forEach(j => { if (j.status === "downloading" || j.status === "queued" || j.status === "paused") { j.status = "queued"; j.offset = j.offset || 0; } });
const DL_ACTIVE_MAX = 2, DL_PER_USER = 3, DL_STORED = 40, DL_LIVE = ["queued", "downloading", "paused"];
const dlPub = j => ({ id: j.id, imdb: j.imdb, type: j.type, videoId: j.videoId, name: j.name, sub: j.sub, poster: j.poster, infoHash: j.infoHash, fileIdx: j.fileIdx, status: j.status, bytes: j.offset || j.bytes || 0, size: j.size || 0, speed: j.speed || 0, error: j.error || "", created: j.created, done: j.done || 0, notified: !!j.notified });
/* Playback comes first. Every open player reports how much it has buffered ahead; while any of them is running short (under 15 s, or waiting) all downloads
   pause, and they carry on (from where they stopped) once every player is comfortable again (40 s or more) or has stopped. */
const playing = new Map();                                    // user id -> {at, ahead, hold, hash, idx}
function dlShouldYield(j) {
  const now = Date.now(); let starving = false, comfy = true;
  for (const [uid, pl] of playing) {
    if (now - pl.at > 20000) { playing.delete(uid); continue; }
    if (pl.hold || pl.ahead < 15) starving = true;
    // comfortable: 40 s ahead, or as full as that player lets its buffer get (25 s or more, not growing for 15 s): some TVs never buffer 40 s
    if (pl.hold || !(pl.ahead >= 40 || (pl.ahead >= 25 && pl.ahead >= pl.max - 3 && now - pl.grewAt > 15000))) comfy = false;
  }
  return j.status === "paused" ? !comfy : starving;
}
const dlIsPlaying = j => { const now = Date.now(); for (const pl of playing.values()) if (now - pl.at <= 20000 && pl.hash === String(j.infoHash || "").toLowerCase() && String(pl.idx) === String(j.fileIdx)) return true; return false; };
function dlPump() {                                          // the title being watched goes first and may start even when both lanes are busy
  dlorder.startable(Object.values(dl.jobs), dlIsPlaying, dlActive.size, DL_ACTIVE_MAX).forEach(j => { if (j.status === "queued" && !dlActive.has(j.id)) dlRun(j); });
}
async function dlRun(j) {
  dlActive.set(j.id, true); j.error = ""; j.startedAt = j.startedAt || Date.now(); j.offset = j.offset || 0; dlSave(true);
  try {
    for (;;) {
      if (j.cancelled) { j.status = "cancelled"; return; }
      if (dlShouldYield(j)) { j.status = "paused"; j.speed = 0; dlSave(); await new Promise(r => setTimeout(r, 2000)); continue; }      // playback needs the bandwidth: wait
      j.status = "downloading"; dlSave(true);
      const r = await dlSegment(j);
      if (r === "yield") continue;
      return;
    }
  } finally { j.speed = 0; dlActive.delete(j.id); if (j.status === "cancelled") delete dl.jobs[j.id]; dlSave(true); dlPump(); }
}
/* reads from j.offset to the end (or until playback needs the bandwidth) */
async function dlSegment(j) {
  const ac = new AbortController(); dlActive.set(j.id, ac);
  let last = Date.now(), tick = Date.now(), tickBytes = j.offset, saved = 0, yielded = false;
  const stall = setInterval(() => { if (Date.now() - last > 180000) { j.error = "stalled"; ac.abort(); } }, 10000);
  try {
    const r = await fetch(UPSTREAM.origin + "/" + j.infoHash + "/" + j.fileIdx, { headers: j.offset > 0 ? { range: "bytes=" + j.offset + "-" } : {}, signal: ac.signal });
    if (!r.ok) throw Object.assign(new Error("The streaming server answered " + r.status), { code: "upstream" });
    if (j.offset > 0 && r.status === 200) j.offset = 0;                       // it ignored the range: start again from the beginning
    const cr = /\/(\d+)$/.exec(r.headers.get("content-range") || ""); j.size = cr ? +cr[1] : (j.offset === 0 ? Number(r.headers.get("content-length")) || j.size || 0 : j.size || 0);
    for await (const c of r.body) {
      j.offset += c.length; j.bytes = j.offset; last = Date.now();
      if (last - tick >= 2000) { j.speed = Math.round((j.offset - tickBytes) / ((last - tick) / 1000)); tick = last; tickBytes = j.offset; }
      if (last - saved > 5000) { saved = last; dlSave(); }
      if (j.cancelled) { ac.abort(); break; }
      if (dlShouldYield(j)) { yielded = true; ac.abort(); break; }
    }
    if (yielded) return "yield";
    if (j.cancelled) { j.status = "cancelled"; return "done"; }
    if (j.size && j.offset < j.size * 0.98) { j.status = "failed"; j.error = "ended early"; } else { j.status = "ready"; j.done = Date.now(); j.size = j.size || j.offset; }
    return "done";
  } catch (e) {
    if (yielded) return "yield";
    if (j.cancelled) { j.status = "cancelled"; return "done"; }
    j.status = "failed"; j.error = j.error || (ac.signal.aborted ? "stalled" : String(e.message || "failed").slice(0, 120)); return "done";
  } finally { clearInterval(stall); dlActive.set(j.id, true); }
}
if (!test || process.env.JTV_DL_RESUME) setTimeout(dlPump, 4000);
async function downloadsRoutes(req, res, p, u) {
  const mine = () => Object.values(dl.jobs).filter(j => j.userId === u.id);
  if (p === "/api/downloads/playing" && req.method === "POST") {                 // a player reports its buffer, so downloads can step aside when it is running short
    const b = await jsonBody(req), f = fileOf(b);
    if (b.stopped) playing.delete(u.id);
    else if (f && isFinite(+b.ahead)) {
      const prev = playing.get(u.id), now = Date.now(), ahead = Math.max(0, +b.ahead), hash = f.key.split(":")[0], idx = f.key.split(":")[1], same = prev && prev.hash === hash && prev.idx === idx;
      playing.set(u.id, { at: now, ahead, hold: !!b.hold, hash, idx, max: same ? Math.max(prev.max, ahead) : ahead, grewAt: !same || ahead > prev.max + 1 ? now : prev.grewAt });
    }
    if (f && !b.stopped) dlPump();
    const same = f && Object.values(dl.jobs).filter(j => j.userId === u.id && DL_LIVE.concat(["ready"]).includes(j.status) && j.infoHash === f.key.split(":")[0] && String(j.fileIdx) === f.key.split(":")[1])[0];
    return send(res, 200, { ok: true, job: same ? dlPub(same) : null });
  }
  if (p === "/api/downloads/queue" && req.method === "GET") {                      // everything running or waiting, in running order; other profiles' titles stay private
    const q = dlorder.order(Object.values(dl.jobs), dlIsPlaying).map(j => ({ id: j.id, mine: j.userId === u.id, name: j.userId === u.id ? j.name : "Another profile", sub: j.userId === u.id ? j.sub : "", status: j.status, bytes: j.offset || j.bytes || 0, size: j.size || 0, speed: j.speed || 0, playing: dlIsPlaying(j) }));
    return send(res, 200, { queue: q, lanes: DL_ACTIVE_MAX });
  }
  if (p === "/api/downloads" && req.method === "GET") return send(res, 200, { jobs: mine().sort((a, b) => b.created - a.created).map(dlPub) });
  if (p === "/api/downloads" && req.method === "POST") {
    const body = await jsonBody(req), f = fileOf(body), imdb = String(body.imdb || "");
    if (!f || !/^tt\d{5,12}$/.test(imdb)) return send(res, 400, { code: "bad_request", message: "Needs a title and a torrent source." });
    let dec; try { dec = await titleDecision(u, imdb, body.type === "series" ? "series" : "movie", /^[A-Z]{2}$/.test(body.region || "") ? body.region : ""); } catch { dec = { ok: false, message: "This title could not be checked right now." }; }
    if (!dec.ok) return send(res, 403, { code: dec.reason || "not_allowed", message: dec.message });
    const same = mine().filter(j => j.infoHash === f.key.split(":")[0] && String(j.fileIdx) === f.key.split(":")[1] && j.status !== "failed" && j.status !== "cancelled")[0];
    if (same) return send(res, 200, { job: dlPub(same), existing: true });
    const pl = playing.get(u.id), watching = !!(body.playing && pl && pl.hash === f.key.split(":")[0] && String(pl.idx) === f.key.split(":")[1]);       // the film being watched is always allowed
    if (!watching && mine().filter(j => DL_LIVE.includes(j.status)).length >= DL_PER_USER) return send(res, 429, { code: "too_many", message: "You can download " + DL_PER_USER + " things ahead at a time. Wait for one to finish or cancel one." });
    const old = mine().filter(j => !DL_LIVE.includes(j.status)).sort((a, b) => a.created - b.created); while (mine().length >= DL_STORED && old.length) delete dl.jobs[old.shift().id];
    const id = crypto.randomBytes(6).toString("hex"), [hash, idx] = f.key.split(":");
    dl.jobs[id] = { id, userId: u.id, imdb, type: body.type === "series" ? "series" : "movie", videoId: String(body.videoId || imdb).slice(0, 40), name: String(body.name || "").slice(0, 120), sub: String(body.sub || "").slice(0, 40), poster: /^https?:\/\/[^\s"'<>]{4,300}$/.test(body.poster || "") ? body.poster : "", infoHash: hash, fileIdx: +idx, status: "queued", bytes: 0, size: 0, created: Date.now() };
    dlSave(true); dlPump(); return send(res, 201, { job: dlPub(dl.jobs[id]) });
  }
  const m = /^\/api\/downloads\/([a-f0-9]{12})(\/notified)?$/.exec(p), j = m && dl.jobs[m[1]];
  if (m) {
    if (!j || j.userId !== u.id) return send(res, 404, { code: "not_found", message: "No such download." });
    if (m[2] && req.method === "POST") { j.notified = true; dlSave(); return send(res, 200, { ok: true }); }
    if (req.method === "DELETE") { if (dlActive.has(j.id)) { j.cancelled = true; const c = dlActive.get(j.id); if (c && c.abort) c.abort(); } else delete dl.jobs[j.id]; dlSave(true); return send(res, 200, { ok: true }); }
  }
  return send(res, 404, { code: "not_found" });
}


/* ---------- notify me: an episode that is not out yet. After its release time the server looks for a source every 3 hours, then reads the first minute into the cache (or the whole file when "download ahead" was chosen) and tells the person ---------- */
const WATCH_FILE = path.join(DATA_DIR, "notify.json"), Sources = require("./ui/js/sources.js");
let watch = readJson(WATCH_FILE, { items: {} }); if (!watch.items) watch.items = {};
const WATCH_EVERY = +process.env.JTV_NOTIFY_EVERY_MS || 3 * 3600e3, WATCH_TICK = +process.env.JTV_NOTIFY_TICK_MS || 10 * 60e3, WATCH_FIRST = +process.env.JTV_NOTIFY_BYTES || 60e6, WATCH_GIVEUP = 30 * 86400e3, WATCH_PER_USER = 30;
const watchSave = () => { try { writeJson(WATCH_FILE, watch); } catch {} };
const watchPub = w => ({ id: w.id, imdb: w.imdb, videoId: w.videoId, name: w.name, sub: w.sub, poster: w.poster, releaseAt: w.releaseAt, ahead: !!w.ahead, status: w.status, notified: !!w.notified, lastCheck: w.lastCheck || 0 });
function pickStream(streams, pref) {                      // the preferred definition first, then the nearest; most seeds wins
  const ORDER = { "4K": ["4K", "1080p", "720p", "Other"], "1080p": ["1080p", "720p", "4K", "Other"], "720p": ["720p", "1080p", "4K", "Other"] }[pref] || ["1080p", "720p", "4K", "Other"];
  const cat = s => { const tok = String(s.name || "").split("\n")[1] || ""; const t = tok.split(/[\s|]/)[0].toLowerCase(); return t === "4k" || t === "2160p" ? "4K" : t === "1080p" ? "1080p" : t === "720p" ? "720p" : "Other"; };
  const seeds = s => parseInt((/(?:👤|seeders?:?)\s*(\d+)/i.exec((s.title || "") + " " + (s.name || "")) || [])[1] || "0", 10);
  const ok = (streams || []).filter(s => s && /^[0-9a-fA-F]{40}$/.test(s.infoHash || "") && !/\bcam\b|camrip|hdcam|telesync|hdts|telecine|\b(xxx|porn|nsfw|hentai)\b/i.test((s.title || "") + " " + (s.name || "")));
  for (const c of ORDER) { const g = ok.filter(s => cat(s) === c).sort((a, b) => seeds(b) - seeds(a)); if (g.length) return g[0]; }
  return null;
}
async function readSome(url, bytes) { const r = await fetch(url, { headers: { range: "bytes=0-" + (bytes - 1) }, signal: AbortSignal.timeout(150000) }); if (r.status !== 206 && r.status !== 200) throw new Error("status " + r.status); let n = 0; for await (const c of r.body) n += c.length; return n; }
async function watchCheck(w) {
  w.lastCheck = Date.now(); w.checks = (w.checks || 0) + 1;
  const h = hh(), base = (process.env.SOURCES_URL || Sources.url(Sources.normalize((h.prefs || {}).sources))).replace(/\/+$/, "");
  let pick = null;
  try { const r = await fetch(base + "/stream/series/" + encodeURIComponent(w.videoId) + ".json", { signal: AbortSignal.timeout(20000), headers: { accept: "application/json" } }); if (r.ok) pick = pickStream((await r.json()).streams, (h.prefs || {}).quality || "1080p"); } catch {}
  if (!pick) { if (Date.now() - w.releaseAt > WATCH_GIVEUP) w.status = "expired"; return; }
  const idx = Number.isInteger(pick.fileIdx) ? pick.fileIdx : 0, hash = pick.infoHash.toLowerCase();
  w.found = { infoHash: hash, fileIdx: idx }; w.status = "ready"; w.readyAt = Date.now();
  if (w.ahead && Object.values(dl.jobs).filter(j => j.userId === w.userId && DL_LIVE.includes(j.status)).length < DL_PER_USER) {
    const id = crypto.randomBytes(6).toString("hex");
    dl.jobs[id] = { id, userId: w.userId, imdb: w.imdb, type: "series", videoId: w.videoId, name: w.name, sub: w.sub, poster: w.poster, infoHash: hash, fileIdx: idx, status: "queued", bytes: 0, size: 0, created: Date.now() };
    dlSave(true); dlPump(); w.mode = "download";
  } else { try { await readSome(UPSTREAM.origin + "/" + hash + "/" + idx, WATCH_FIRST); w.mode = "minute"; } catch (e) { w.mode = "none"; } }
}
let watchBusy = false;
async function watchTick() {
  if (watchBusy) return; watchBusy = true;
  try {
    for (const w of Object.values(watch.items)) {
      if (w.status !== "waiting" || Date.now() < w.releaseAt || Date.now() - (w.lastCheck || 0) < WATCH_EVERY) continue;
      await watchCheck(w); watchSave();
    }
  } catch (e) { console.error("notify:", e.message); } finally { watchBusy = false; }
}
if (WATCH_TICK > 0) setInterval(watchTick, WATCH_TICK).unref();
async function notifyRoutes(req, res, p, u) {
  const mine = () => Object.values(watch.items).filter(w => w.userId === u.id);
  if (p === "/api/notify" && req.method === "GET") { setImmediate(watchTick); return send(res, 200, { items: mine().filter(w => w.status !== "expired").map(watchPub) }); }
  if (p === "/api/notify" && req.method === "POST") {
    const b = await jsonBody(req), imdb = String(b.imdb || ""), vid = String(b.videoId || ""), rel = Number(b.releaseAt);
    if (!/^tt\d{5,12}$/.test(imdb) || !/^tt\d{5,12}:\d{1,4}:\d{1,4}$/.test(vid) || !(rel > Date.now() - 86400e3 && rel < Date.now() + 2 * 365 * 86400e3)) return send(res, 400, { code: "bad_request", message: "Needs an episode that is not out yet." });
    let dec; try { dec = await titleDecision(u, imdb, "series", /^[A-Z]{2}$/.test(b.region || "") ? b.region : ""); } catch { dec = { ok: false, message: "This title could not be checked right now." }; }
    if (!dec.ok) return send(res, 403, { code: dec.reason || "not_allowed", message: dec.message });
    let w = mine().filter(x => x.videoId === vid)[0];
    if (!w) { if (mine().length >= WATCH_PER_USER) return send(res, 429, { code: "too_many", message: "You can follow " + WATCH_PER_USER + " episodes at a time." }); const id = crypto.randomBytes(6).toString("hex"); w = watch.items[id] = { id, userId: u.id, imdb, videoId: vid, created: Date.now() }; }
    Object.assign(w, { name: String(b.name || "").slice(0, 120), sub: String(b.sub || "").slice(0, 40), poster: /^https?:\/\/[^\s"'<>]{4,300}$/.test(b.poster || "") ? b.poster : "", releaseAt: rel, ahead: !!b.ahead, status: "waiting", notified: false });
    watchSave(); return send(res, 200, { item: watchPub(w) });
  }
  const m = /^\/api\/notify\/([a-f0-9]{12})(\/seen)?$/.exec(p), w = m && watch.items[m[1]];
  if (m) {
    if (!w || w.userId !== u.id) return send(res, 404, { code: "not_found", message: "No such reminder." });
    if (m[2] && req.method === "POST") { w.notified = true; watchSave(); return send(res, 200, { ok: true }); }
    if (req.method === "DELETE") { delete watch.items[w.id]; watchSave(); return send(res, 200, { ok: true }); }
  }
  return send(res, 404, { code: "not_found" });
}

/* ---------- Quick Access on this TV: PIN or pattern, checked by Portal Admin and tied to this device ---------- */
async function quickRoute(req, res, p, u) {
  if (!(pb.portalOn && pb.portalOn())) return send(res, 503, { code: "quick_unavailable", message: "Quick Access needs JoolzTV to be linked to Portal Admin." });
  // Portal Admin has 15 s to answer; a hung call is cut off with a clear message (and a line in this app's log) instead of leaving the TV on "Saving…".
  const call = async (fn, args) => {
    const t0 = Date.now(); let timer;
    try { return await Promise.race([pb.portalCall(fn, args), new Promise((_, rej) => { timer = setTimeout(() => rej(new pb.PBError(504, "Portal Admin did not answer in 15 seconds. Check that Portal Admin is running and up to date, then try again.")), 15000); })]); }
    catch (e) {
      console.error("Quick Access " + fn + " failed after " + (Date.now() - t0) + " ms: " + (e && e.message));
      if (e instanceof pb.PBError && ((e.status >= 400 && e.status < 500) || e.status === 504)) { send(res, e.status, { code: e.status === 504 ? "portal_timeout" : "bad_request", message: e.message }); return undefined; }
      throw e;
    } finally { clearTimeout(timer); if (Date.now() - t0 > 3000) console.log("Quick Access " + fn + " took " + (Date.now() - t0) + " ms"); }
  };
  if (p === "/api/quick" && req.method === "GET") { const r = await call("qa.list", [u.id]); return r === undefined ? undefined : send(res, 200, { devices: r }); }
  if (p === "/api/quick/status" && req.method === "GET") { const r = await call("qa.status", [u.id]); return r === undefined ? undefined : send(res, 200, { kind: (r && r.kind) || null }); }   // the person's one code: which kind, or null
  if (p === "/api/quick" && req.method === "POST") {
    const b = await jsonBody(req); const r = await call("qa.setup", [u.id, { kind: String(b.kind || ""), code: String(b.code || ""), label: String(b.label || "JoolzTV on a TV").slice(0, 40) }]);
    return r === undefined ? undefined : send(res, 201, r);
  }
  const m = /^\/api\/quick\/([\w-]{22})$/.exec(p);
  if (m && req.method === "DELETE") { const r = await call("qa.remove", [u.id, m[1]]); return r === undefined ? undefined : send(res, 200, { ok: true }); }
  return send(res, 404, { code: "not_found" });
}

/* ---------- streaming server behind the sign-in ---------- */
const SECRET_FILE = path.join(DATA_DIR, "secret.key");
let SECRET = (() => { try { const s = fs.readFileSync(SECRET_FILE, "utf8").trim(); if (s.length >= 32) return s; } catch {} const s = crypto.randomBytes(32).toString("hex"); fs.writeFileSync(SECRET_FILE, s, { mode: 0o600 }); return s; })();
const b64u = b => Buffer.from(b).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
const mac = s => b64u(crypto.createHmac("sha256", SECRET).update(s).digest()).slice(0, 27);
function mintStream(userId) { const exp = Date.now() + STREAM_TTL, body = b64u(userId) + "." + exp.toString(36); return { st: body + "." + mac(body), exp }; }
function checkStream(st) {
  const parts = String(st || "").split(".");
  if (parts.length !== 3) return false;
  const body = parts[0] + "." + parts[1], good = mac(body);
  if (parts[2].length !== good.length || !crypto.timingSafeEqual(Buffer.from(parts[2]), Buffer.from(good))) return false;
  return parseInt(parts[1], 36) > Date.now();
}
const ALLOWED_UPSTREAM = /^\/(?:[0-9a-fA-F]{40}\/|hlsv2\/|settings$|stats\.json$)/;
const HOP = new Set(["connection", "keep-alive", "transfer-encoding", "upgrade", "proxy-authenticate", "proxy-authorization", "te", "trailer"]);
function proxyStream(req, res, st, rest) {
  if (!checkStream(st)) return send(res, 401, { code: "stream_token", message: "Stream session expired. Reload the title." });
  const pathOnly = rest.split("?")[0];
  if (pathOnly === "/opensubHash") {   // subtitle fingerprint of a torrent file the streaming server already serves; never an arbitrary URL
    const vu = new URLSearchParams(rest.split("?")[1] || "").get("videoUrl") || "";
    if (vu.indexOf(INTERNAL + "/") !== 0 || !/^[0-9a-fA-F]{40}\/-?\d+(\?|$)/.test(vu.slice(INTERNAL.length + 1))) return send(res, 400, { code: "bad_request", message: "Not a file this server streams." });
  } else if (!ALLOWED_UPSTREAM.test(pathOnly)) return send(res, 404, { code: "not_found" });
  if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, { code: "method" });
  let upPath = rest, wantAudio = null;                          // a playlist for a chosen audio track: the choice is ours, the streaming server never sees it
  if (/^\/hlsv2\/[^/]+\/master\.m3u8/.test(pathOnly)) {
    const qs = new URLSearchParams(rest.split("?")[1] || ""), ord = qs.get("audioOrd"), lg = qs.get("audioLang");
    if (ord !== null || lg !== null) { wantAudio = { n: /^\d{1,2}$/.test(ord || "") ? +ord : -1, lang: /^[a-z]{2,3}$/.test(lg || "") ? lg : "" }; qs.delete("audioOrd"); qs.delete("audioLang"); upPath = pathOnly + "?" + qs.toString(); }
  }
  const headers = {};
  ["range", "accept", "accept-encoding", "user-agent", "if-range", "if-none-match", "if-modified-since"].forEach(k => { if (req.headers[k]) headers[k] = req.headers[k]; });
  const wantsText = /\.m3u8(\?|$)/.test(rest); if (wantsText) delete headers["accept-encoding"];
  const up = http.request({ hostname: UPSTREAM.hostname, port: UPSTREAM.port || 80, path: upPath, method: req.method, headers }, ur => {
    const ct = String(ur.headers["content-type"] || "");
    if (/mpegurl|m3u8/i.test(ct) || wantsText) {      // playlists: keep every URL inside the signed-in prefix
      const chunks = []; ur.on("data", c => chunks.push(c));
      ur.on("end", () => {
        const base = "/s/" + st;
        const text0 = Buffer.concat(chunks).toString("utf8").split(/\r?\n/).map(l => {
          if (!l || l[0] === "#") return l.replace(/URI="(\/[^"]*)"/g, (m, u) => 'URI="' + base + u + '"');
          return l[0] === "/" ? base + l : l.replace(/^https?:\/\/(?:127\.0\.0\.1|localhost|server)(?::\d+)?/, base);
        }).join("\n");
        const text = wantAudio ? audiotracks.rewriteMaster(text0, wantAudio.n, wantAudio.lang) : text0;
        const h2 = {}; Object.keys(ur.headers).forEach(k => { if (!HOP.has(k) && k !== "content-length" && k !== "content-encoding") h2[k] = ur.headers[k]; });
        h2["content-length"] = Buffer.byteLength(text); h2["cache-control"] = "no-store";
        res.writeHead(ur.statusCode, h2); res.end(text);
      });
      return;
    }
    const h2 = {}; Object.keys(ur.headers).forEach(k => { if (!HOP.has(k)) h2[k] = ur.headers[k]; });
    res.writeHead(ur.statusCode, h2); ur.pipe(res);
    res.on("close", () => ur.destroy());
  });
  up.on("error", e => { if (!res.headersSent) send(res, 502, { code: "stream_server_down", message: "The streaming server isn't reachable (" + (e.code || e.message) + ")." }); else res.destroy(); });
  req.on("close", () => up.destroy());
  up.end();
}

/* ---------- the UI: compat build for old TVs, modern build for everything else ---------- */
function wantsCompat(req, url) {
  const q = url.searchParams;
  if (q.get("modern") === "1") return false;
  if (q.get("compat") === "1" || q.get("tv") === "1") return true;
  const ua = String(req.headers["user-agent"] || "");
  if (/Web0S|webOS|SMART-TV|SmartTV|NetCast|HbbTV/i.test(ua)) return true;
  const m = /(?:Chrome|Chromium)\/(\d+)/.exec(ua);
  return !!m && +m[1] < 70;
}
function uiRoot(compat) {
  const d = path.join(DIST_DIR, compat ? "compat" : "modern");
  return fs.existsSync(d) ? d : UI_DIR;       // no build (local dev): serve the source, which is written to run on old browsers
}
function serveStatic(req, res, pathname, root) {
  if (pathname === "/") pathname = "/index.html";
  const file = path.normalize(path.join(root, pathname));
  if (file !== root && file.indexOf(root + path.sep) !== 0) { res.writeHead(403); return res.end("Forbidden"); }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, { "content-type": "text/plain" }); return res.end("Not found"); }
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, { "content-type": TYPES[ext] || "application/octet-stream", "cache-control": ext === ".png" || ext === ".svg" ? "public, max-age=3600" : "no-cache", "content-length": st.size, "vary": "User-Agent" });
    if (req.method === "HEAD") return res.end();
    fs.createReadStream(file).pipe(res);
  });
}
function serveDevtest(req, res, name) {
  const file = path.normalize(path.join(DEVTEST_DIR, name));
  if (file.indexOf(DEVTEST_DIR + path.sep) !== 0 || !/^[a-z0-9]+\.(mp4|mkv|ts|avi|json)$/.test(name)) { res.writeHead(404); return res.end(); }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, { "content-type": "application/json", "cache-control": "no-store" }); return res.end("{}"); }
    const type = TYPES[path.extname(file)] || "application/octet-stream", rg = /bytes=(\d*)-(\d*)/.exec(req.headers.range || "");
    if (rg && (rg[1] || rg[2])) {
      const a = rg[1] === "" ? Math.max(0, st.size - +rg[2]) : +rg[1], b = rg[1] === "" || rg[2] === "" ? st.size - 1 : Math.min(+rg[2], st.size - 1);
      if (a > b || a >= st.size) { res.writeHead(416, { "content-range": "bytes */" + st.size }); return res.end(); }
      res.writeHead(206, { "content-type": type, "content-range": "bytes " + a + "-" + b + "/" + st.size, "content-length": b - a + 1, "accept-ranges": "bytes", "cache-control": "no-store" });
      return fs.createReadStream(file, { start: a, end: b }).pipe(res);
    }
    res.writeHead(200, { "content-type": type, "content-length": st.size, "accept-ranges": "bytes", "cache-control": name === "index.json" ? "no-store" : "public, max-age=86400" });
    if (req.method === "HEAD") return res.end(); fs.createReadStream(file).pipe(res);
  });
}
const configJs = () => "window.FLIX_CONFIG = " + JSON.stringify({ internalServerUrl: INTERNAL, appName: APP_NAME, accounts: REQUIRE_ACCOUNTS }) + ";\nwindow.JTV = { backend: true, maxProfiles: " + MAX_PROFILES + " };\n";

/* ---------- sign-in by password, or by an approved QR code ---------- */
// Returns what pb.login returns ({ record }). A QR approval was made by a signed-in person in the JoolzApp Store; from here on it is the same as a password sign-in.
async function loginWith(body) {
  if (body && body.quick && typeof body.quick === "object") {                  // PIN or pattern on a device that already signed in once
    const q = body.quick; let r;
    try { r = await pb.portalCall("qa.login", [String(q.deviceId || ""), String(q.deviceSecret || ""), String(q.code || "")]); }
    catch (e) { if (e instanceof pb.PBError && [401, 423, 429].includes(e.status)) throw Object.assign(new Error(e.message), { code: "bad_login", status: e.status }); throw e; }
    return { record: await pb.getUser(r.userId) };
  }
  if (body && body.qr && typeof body.qr === "object") { const id = qrsignin.claim(body.qr.id, String(body.qr.secret || "")); return { record: await pb.getUser(id) }; }
  return pb.login(String(body.email || "").trim().toLowerCase(), String(body.password || ""));
}
const qrLabel = req => /Web0S|webOS/i.test(String(req.headers["user-agent"] || "")) ? "JoolzTV on an LG TV" : "JoolzTV on a browser";

/* ---------- account routes (public, throttled) ---------- */
async function accountRoutes(req, res, p) {
  if (!pb.enabled) return send(res, 503, { code: "accounts_unavailable", message: "Accounts aren't set up yet. Ask the admin to connect PocketBase in Portal Admin." });
  try {
    if (p === "/api/account/login" && req.method === "POST") {
      const body = await jsonBody(req);
      if (throttled(req, body && body.quick ? "quick" : "login", body && body.quick ? 40 : 10, 600e3)) return send(res, 429, { code: "slow_down", message: "Too many attempts. Try again in a few minutes." });
      try {
        const j = await loginWith(body);
        await withGuard(j.record);
        const g = gateOf(j.record); if (!g.ok) return send(res, 403, { code: g.reason, message: g.message });
        touchHousehold(hh(), j.record.id, true);                 // signing in with a password is use: it restarts the household's 90 days
        return send(res, 200, { token: mintSession(j.record.id), user: publicUser(j.record) });
      } catch (e) { if (e.code === "bad_login") return send(res, e.status, { code: e.code, message: e.message }); if (e instanceof pb.PBError && e.status === 400) return send(res, 400, { code: "bad_login", message: "That email and password don't match." }); throw e; }
    }
    if (p === "/api/account/qr/start" && req.method === "POST") {
      if (throttled(req, "qrstart", 10, 600e3)) return send(res, 429, { code: "slow_down", message: "Too many QR codes. Try again in a few minutes." });
      try { return send(res, 200, await qrsignin.start(qrLabel(req))); } catch (e) { if (e.code) return send(res, e.status, { code: e.code, message: e.message }); throw e; }
    }
    if (p === "/api/account/qr/poll" && req.method === "POST") {
      if (throttled(req, "qrpoll", 400, 600e3)) return send(res, 429, { code: "slow_down", message: "Too many checks. Try again in a few minutes." });
      const b = await jsonBody(req); return send(res, 200, await qrsignin.poll(b.id, String(b.secret || "")));
    }
    if (p === "/api/account/forgot" && req.method === "POST") {
      if (throttled(req, "forgot", 5, 3600e3)) return send(res, 429, { code: "slow_down", message: "Too many attempts. Try again later." });
      const email = String((await jsonBody(req)).email || "").trim().toLowerCase();
      if (validEmail(email)) { try { await pb.requestPasswordReset(email); } catch {} }
      return send(res, 200, { ok: true, message: "If that account exists, a password reset email has been sent." });
    }
    if (p === "/api/account/me" && req.method === "GET") {
      const u = await requireUser(req, res); if (!u) return;
      return send(res, 200, { user: publicUser(u) });
    }
    return send(res, 404, { code: "not_found" });
  } catch (e) {
    if (e instanceof pb.PBError) { console.error("PocketBase:", e.message); return send(res, e.status === 0 ? 503 : 502, { code: "accounts_unavailable", message: e.message }); }
    throw e;
  }
}

const server = http.createServer(async (req, res) => {
  { // hand back a renewed token when this request proved who the person is (keeps "90 days since you last used it" going)
    const wh = res.writeHead;
    res.writeHead = function (...a) {
      const e = req._renew;
      if (e && e.fresh && e.fresh !== tokenOf(req) && !res.headersSent && Date.now() - e.renewedAt > 3600e3) { e.renewedAt = Date.now(); res.setHeader("x-jtv-renew", e.fresh); res.setHeader("access-control-expose-headers", "x-jtv-renew"); }
      return wh.apply(this, a);
    };
  }
  try {
    const url = new URL(req.url, "http://x"), p = decodeURIComponent(url.pathname);
    if (p === "/healthz") { res.writeHead(200, { "content-type": "application/json", "access-control-allow-origin": "*", "cache-control": "no-store" }); return res.end(JSON.stringify({ ok: true, app: "joolztv" })); }
    if (p === "/tv/update") { const l = await tvupdate.latest(); res.writeHead(200, { "content-type": "application/json", "access-control-allow-origin": "*", "cache-control": "no-store" }); return res.end(JSON.stringify({ launcher: l })); }
    if (p === "/config.js") { res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" }); return res.end(configJs()); }
    const dm = /^\/devtest\/([^/]+)$/.exec(url.pathname);
    if (dm && (req.method === "GET" || req.method === "HEAD")) return serveDevtest(req, res, dm[1]);
    const sm = /^\/s\/([^/]+)(\/.*)$/.exec(url.pathname);
    if (sm) return proxyStream(req, res, sm[1], sm[2] + url.search);
    if (p.startsWith("/api/")) {
      if (p.startsWith("/api/account/")) return await accountRoutes(req, res, p);
      if (p.startsWith("/api/household")) return await householdRoutes(req, res, p);
      const u = await requireUser(req, res); if (!u) return;
      if (!profileOf(hh(), u.id) && !u.isAdmin) return send(res, 403, { code: "not_in_household", message: "This account isn't part of this household." });
      if ((p === "/api/state" && req.method === "GET") || (p === "/api/sync" && req.method === "POST")) return await syncRoutes(req, res, p, u);
      if (p === "/api/subs/sync" && req.method === "POST") return await subsSync(req, res, u);
      if (p === "/api/thumb" && req.method === "GET") return await thumbRoute(req, res, u);
      if (p === "/api/server/cache" && (req.method === "GET" || req.method === "PUT")) return await cacheRoute(req, res, u);
      if (p.startsWith("/api/downloads")) return await downloadsRoutes(req, res, p, u);
      if (p === "/api/quick" || p.startsWith("/api/quick/")) return await quickRoute(req, res, p, u);
      if (p === "/api/theme" && (req.method === "GET" || req.method === "PUT")) return await themeRoute(req, res, u);
      if (p.startsWith("/api/notify")) return await notifyRoutes(req, res, p, u);
      if (p === "/api/prefetch" && req.method === "POST") return await prefetchRoute(req, res, u);
      if (p.startsWith("/api/marks/") || p === "/api/audio") return await marksRoutes(req, res, p, u);
      if (p.startsWith("/api/tmdb/")) return await tmdbRoutes(req, res, p, u);
      if ((p === "/api/play-check" || p === "/api/title-check") && req.method === "POST") return await playCheck(req, res, u);
      if (p.startsWith("/api/kids/")) return await kidsRoutes(req, res, p, u);
      if (p === "/api/policy" && req.method === "GET") return policyRoute(res, u);
      if (p === "/api/stream-token" && req.method === "POST") { const m = mintStream(u.id); return send(res, 200, { st: m.st, exp: m.exp }); }
      return send(res, 404, { code: "not_found" });
    }
    if (req.method !== "GET" && req.method !== "HEAD") { res.writeHead(405); return res.end(); }
    return serveStatic(req, res, p, uiRoot(wantsCompat(req, url)));
  } catch (e) {
    console.error(e);
    if (!res.headersSent) send(res, e.status || 500, { code: "error", message: e.status === 400 ? "Bad request." : "Something went wrong." }); else res.destroy();
  }
});
server.listen(PORT, "0.0.0.0", () => console.log(APP_NAME + " listening on :" + PORT + ", UI " + UI_DIR + ", data " + DATA_DIR + ", streaming upstream " + UPSTREAM.origin));
process.on("SIGTERM", () => process.exit(0));
