// JoolzJamz: keeps a copy of your Spotify playlists, saved albums, track details and artwork on the Umbrel. No audio (Spotify does not allow it).
// Zero-dependency Node server. Sign-in is the shared JoolzApp account (admins only); Spotify is connected separately in Settings (PKCE, no client secret).
"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const { pb, gateOf, currentUser, accountRoutes, readBody, send } = require("./auth");

const PORT = +process.env.PORT || 3945;
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, "data"));
const LIBRARY_DIR = process.env.DOWNLOAD_DIR || path.join(DATA_DIR, "spotify-library");
const PUBLIC_DIR = path.join(__dirname, "public");
fs.mkdirSync(DATA_DIR, { recursive: true });
const lib = require("./library")({ dataDir: DATA_DIR, libraryDir: LIBRARY_DIR, musicDir: process.env.MUSIC_DIR && fs.existsSync(path.dirname(process.env.MUSIC_DIR)) ? process.env.MUSIC_DIR : "" });
const version = require("./version")({ dataDir: DATA_DIR, version: require("./package.json").version, id: "joolay-joolzjamz" });

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".webmanifest": "application/manifest+json" };
// Pages and data need a sign-in; the sign-in page and its own files do not.
const OPEN = new Set(["/gate.html", "/sso.html", "/gate.css", "/gate.js", "/pwtoggle.js", "/quick-ui.js", "/glass.css", "/theme-global.js", "/jz.js", "/manifest.webmanifest", "/icon.svg", "/icon-180.png", "/icon-512.png", "/icon-maskable-512.png"]);
const SETUP = '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="5"><title>JoolzJamz</title><body style="font:16px system-ui;text-align:center;padding:15vh 20px"><h2>Almost there</h2><p>JoolzJamz is waiting to be linked to your JoolzApp account. In Portal Admin &gt; Changes, check "Limited login for each app". This page refreshes by itself.</p>';

function file(res, name) {
  const f = path.join(PUBLIC_DIR, path.normalize(name));
  if (!f.startsWith(PUBLIC_DIR + path.sep) || !fs.existsSync(f) || !fs.statSync(f).isFile()) { res.writeHead(404); return res.end("Not found"); }
  res.writeHead(200, { "content-type": TYPES[path.extname(f)] || "application/octet-stream", "cache-control": "no-cache" });
  fs.createReadStream(f).pipe(res);
}
// Spotify only accepts https redirect addresses, so connecting works from the app's https (Tailscale) name.
function redirectUri(req) {
  const host = String(req.headers["x-forwarded-host"] || req.headers.host || "").split(",")[0].trim();
  const https = String(req.headers["x-forwarded-proto"] || "").includes("https") || /\.ts\.net$/i.test(host);
  return (https ? "https://" : "http://") + host + "/auth/spotify/callback";
}
const FS_ROOTS = ["/umbrel/home", "/umbrel/external", "/umbrel/network", "/data"];
const body = async req => JSON.parse((await readBody(req)).toString() || "{}");
// A new cover picture arrives inside the JSON, so this one route takes a bigger body.
const bigBody = req => new Promise((ok, bad) => {
  const chunks = []; let size = 0;
  req.on("data", c => { size += c.length; if (size > 8 << 20) { bad(Object.assign(new Error("That picture is too big (5 MB at most)."), { status: 413 })); req.destroy(); } else chunks.push(c); });
  req.on("end", () => { try { ok(JSON.parse(Buffer.concat(chunks).toString() || "{}")); } catch { bad(Object.assign(new Error("Bad request."), { status: 400 })); } }); req.on("error", bad);
});
const MIME = { ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".opus": "audio/ogg", ".flac": "audio/flac", ".wav": "audio/wav" };
// One saved file, to play in the page (seeking needs byte ranges) or to keep on this device.
function sendAudio(req, res, file, download) {
  const size = fs.statSync(file).size, name = path.basename(file);
  const head = { "content-type": MIME[path.extname(file).toLowerCase()] || "application/octet-stream", "accept-ranges": "bytes", "cache-control": "no-store" };
  if (download) head["content-disposition"] = `attachment; filename="${name.replace(/[^\x20-\x7e]|"/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}`;
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || "");
  let start = 0, end = size - 1;
  if (m && (m[1] || m[2])) {
    if (m[1]) { start = +m[1]; if (m[2]) end = Math.min(+m[2], size - 1); } else start = Math.max(0, size - +m[2]);
    if (start > end) { res.writeHead(416, { "content-range": "bytes */" + size }); return res.end(); }
    head["content-range"] = `bytes ${start}-${end}/${size}`;
  }
  head["content-length"] = Math.max(0, end - start + 1);
  res.writeHead(head["content-range"] ? 206 : 200, head);
  if (!size) return res.end();
  fs.createReadStream(file, { start, end }).on("error", () => res.destroy()).pipe(res);
}

http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://x"), p = url.pathname;
    if (p === "/api/version") return send(res, 200, version.info());
    pb.reload();
    // Spotify sends the browser back here. The one-time state (made for a signed-in admin) and the PKCE verifier protect it.
    if (p === "/auth/spotify/callback") {
      let result = "ok";
      try { await lib.finishAuth(url.searchParams.get("code"), url.searchParams.get("state") || ""); lib.start("all").catch(() => {}); }
      catch (e) { console.error("connect:", e.message); result = "failed"; }
      res.writeHead(302, { location: "../../?spotify=" + result }); return res.end();
    }
    if (OPEN.has(p)) return file(res, p);
    if (await accountRoutes(req, res, p)) return;
    if (p === "/api/app-config") return send(res, 200, { accounts: pb.enabled, ...(pb.enabled ? { signups: false, portalUrl: await pb.portalUrl().catch(() => "") } : {}) });

    const isPage = p === "/" || p === "/index.html";
    if (!pb.enabled) {   // fail closed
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
    if (p === "/api/state") return send(res, 200, { ...lib.state(), redirectUri: redirectUri(req), user: { name: user.name || user.email || "", prefs } });
    if (p === "/api/tracks") {
      const pl = url.searchParams.get("playlist") || "", al = url.searchParams.get("album") || "";
      const tracks = lib.validId(pl) ? lib.tracksOf(pl) : lib.validId(al) ? lib.albumTracks(al) : [];
      return send(res, 200, { tracks: tracks.map(t => ({ ...t, saved: lib.isSaved(t.id) })) });
    }
    if (p === "/api/album") { const j = await lib.albumPage(String(url.searchParams.get("id") || "")); return send(res, 200, { album: j.album, tracks: j.tracks.map(t => ({ ...t, saved: lib.isSaved(t.id) })) }); }
    if (p === "/api/artist") return send(res, 200, await lib.artistPage(String(url.searchParams.get("id") || "")));
    if (p === "/api/songs") {
      const songs = lib.songs();
      return send(res, 200, { songs: songs.map(s => ({ ...s, saved: lib.isSaved(s.id) })) });
    }
    if (p === "/api/saved") return send(res, 200, { saved: lib.savedList() });
    if (p === "/api/library/details") return send(res, 200, await lib.manage.details(url.searchParams.get("path")));
    if (p === "/api/library/file") return sendAudio(req, res, lib.manage.resolve(url.searchParams.get("path")).file, url.searchParams.get("dl") === "1");
    if (p === "/api/library/cover") { const pic = await lib.manage.coverOf(url.searchParams.get("path")); res.writeHead(200, { "content-type": "image/jpeg", "cache-control": "no-store" }); return res.end(pic); }
    // Library browsing endpoints
    if (p === "/api/library/artists") return send(res, 200, { artists: lib.libraryArtists() });
    if (p === "/api/library/albums") {
      const artist = url.searchParams.get("artist") || "";
      return send(res, 200, { albums: lib.libraryAlbums(artist) });
    }
    if (p === "/api/library/songs") {
      const artist = url.searchParams.get("artist") || "";
      const album = url.searchParams.get("album") || "";
      return send(res, 200, { songs: lib.librarySongs(artist, album) });
    }
    // Folder picker: only folders, only inside the roots the app can reach (its own data and anything granted in Umbrel).
    if (p === "/api/fs") {
      const ROOTS = FS_ROOTS.filter(r => fs.existsSync(r));
      let dir = path.resolve(String(url.searchParams.get("dir") || ""));
      if (!ROOTS.some(r => dir === r || dir.startsWith(r + path.sep))) dir = ROOTS[0] || "/data";
      let dirs = [];
      try { dirs = fs.readdirSync(dir, { withFileTypes: true }).filter(e => e.isDirectory() && !e.name.startsWith(".")).map(e => e.name).sort((a, b) => a.localeCompare(b)); } catch { /* not readable: show it empty */ }
      return send(res, 200, { dir, dirs, roots: ROOTS, parent: path.dirname(dir) !== dir && ROOTS.some(r => path.dirname(dir) === r || path.dirname(dir).startsWith(r + path.sep)) ? path.dirname(dir) : "" });
    }
    if (p === "/api/home") return send(res, 200, await lib.home(url.searchParams.get("range")));
    if (p === "/api/suggest") return send(res, 200, await lib.suggestions());
    if (p === "/api/liked") return send(res, 200, { liked: lib.isLiked(String(url.searchParams.get("id") || "")) });
    if (p === "/api/followed") return send(res, 200, { artists: lib.followedArtists() });
    if (p === "/api/followed/find") return send(res, 200, { artists: await lib.findArtists(url.searchParams.get("q")) });
    if (p === "/api/search") return send(res, 200, await lib.search(url.searchParams.get("q")));
    if (p === "/api/lyrics") return send(res, 200, { lyrics: await lib.fetchLyrics({ id: String(url.searchParams.get("track") || "") }) });
    // The zipped songs from a finished save job ("to this device"): the key belongs to that one job.
    if (p === "/api/save/zip") {
      const f = lib.savedZip(String(url.searchParams.get("key") || ""));
      const one = f.endsWith(".zip") ? "" : path.basename(f).replace(/[^\x20-\x7e]/g, "_");
      res.writeHead(200, { "content-type": one ? ({ ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".opus": "audio/opus", ".flac": "audio/flac", ".wav": "audio/wav" }[path.extname(f)] || "application/octet-stream") : "application/zip", "content-disposition": "attachment; filename=\"" + (one || "saved-songs.zip") + "\"" });
      return fs.createReadStream(f).pipe(res);
    }
    // Downloads: a song's details as a text file, or its saved cover picture. Never audio.
    if (p === "/api/download") {
      const id = url.searchParams.get("track") || "", t = lib.validId(id) && lib.song(id);
      if (!t) return send(res, 404, { message: "That song isn't in your library." });
      const cover = url.searchParams.get("what") === "cover";
      if (cover && !fs.existsSync(lib.coverFile(t))) return send(res, 404, { message: "No saved cover yet. Sync first." });
      const name = `${t.artist} - ${t.title}`.replace(/[\u0000-\u001f<>:"/\\|?*]/g, "_").slice(0, 120) + (cover ? ".jpg" : ".txt");
      res.writeHead(200, { "content-type": cover ? "image/jpeg" : "text/plain; charset=utf-8", "content-disposition": `attachment; filename="${name.replace(/[^\x20-\x7e]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}` });
      if (cover) return fs.createReadStream(lib.coverFile(t)).pipe(res);
      const secs = Math.round(t.duration_ms / 1000);
      return res.end(`Title: ${t.title}\nArtist: ${t.artist}\nAlbum: ${t.album}\nTrack: ${t.track_no || ""}\nLength: ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}\nSpotify: https://open.spotify.com/track/${t.id}\n`);
    }
    // The player in the page needs a short-lived Spotify token. Admins only (checked above).
    if (p === "/api/spotify/token") return send(res, 200, { token: await lib.freshToken() });
    if (req.method === "POST") {
      if (p === "/api/play") { await lib.play(await body(req)); return send(res, 200, { ok: true }); }
      if (p === "/api/save") { const b = await body(req); if (b.kind === "album") await lib.albumPage(String(b.id || "")).catch(() => {}); lib.startSave(String(b.kind || ""), String(b.id || ""), String(b.format || ""), +b.rate || 0, String(b.dest || "")); return send(res, 202, { ok: true }); }
      if (p === "/api/save/cancel") { lib.cancelSave(); return send(res, 200, { ok: true }); }
      if (p === "/api/save-root") {
        const dir = path.resolve(String((await body(req)).path || "."));
        if (!FS_ROOTS.some(r => dir === r || dir.startsWith(r + path.sep))) return send(res, 400, { message: "Pick a folder with the folder picker." });
        lib.setSaveRoot(dir); return send(res, 200, { ok: true });
      }
      if (p === "/api/library/edit") {
        const b = await bigBody(req);
        const cover = typeof b.cover === "string" && b.cover ? Buffer.from(b.cover, "base64") : null;
        return send(res, 200, await lib.manage.edit(String(b.path || ""), b.tags || {}, { move: b.move === true, cover }));
      }
      if (p === "/api/saved/delete") { lib.deleteSaved(String((await body(req)).path || "")); return send(res, 200, { ok: true }); }
      if (p === "/api/like") { const b = await body(req); await lib.setLiked(String(b.type || ""), String(b.id || ""), !!b.on); return send(res, 200, { ok: true }); }
      if (p === "/api/playlist/create") { const b = await body(req); return send(res, 200, { id: await lib.createPlaylist(String(b.name || "")) }); }
      if (p === "/api/playlist/add") { const b = await body(req); await lib.addToPlaylist(String(b.playlist || ""), String(b.track || "")); return send(res, 200, { ok: true }); }
      if (p === "/api/playlist/remove") { const b = await body(req); await lib.removeFromPlaylist(String(b.playlist || ""), String(b.track || "")); return send(res, 200, { ok: true }); }
      if (p === "/api/playlist/delete") { const b = await body(req); await lib.deletePlaylist(String(b.playlist || "")); return send(res, 200, { ok: true }); }
      if (p === "/api/playlist/edit") { const b = await body(req); await lib.editPlaylist(String(b.playlist || ""), String(b.name || ""), String(b.description || "")); return send(res, 200, { ok: true }); }
      if (p === "/api/spotify/client") { lib.setClientId((await body(req)).clientId); return send(res, 200, { ok: true }); }
      if (p === "/api/spotify/connect") return send(res, 200, { url: lib.authUrl(redirectUri(req)) });
      if (p === "/api/spotify/disconnect") { lib.disconnect(); return send(res, 200, { ok: true }); }
      if (p === "/api/sync") {
        const what = String((await body(req)).what || "");
        if (what !== "all" && what !== "lists" && !lib.validId(what)) return send(res, 400, { message: "Nothing to sync." });
        lib.start(what).catch(() => {}); return send(res, 202, { ok: true });
      }
      if (p === "/api/prefs") {
        const b = await body(req), next = { ...(prefs["joolzjamz"] || {}) };
        delete next.crossfade;   // feature removed in 1.1.0
        if (["light", "dark", ""].includes(b.theme)) next.theme = b.theme;
        if (["home", "playlists", "albums", "songs", "artists"].includes(b.tab)) next.tab = b.tab;
        if (["mp3", "m4a"].includes(b.saveFormat)) next.saveFormat = b.saveFormat;
        if ([128, 192, 256, 320].includes(+b.saveRate)) next.saveRate = +b.saveRate;
        if (["umbrel", "device"].includes(b.saveDest)) next.saveDest = b.saveDest;
        if (typeof b.hideEx === "boolean") next.hideEx = b.hideEx;
        if (typeof b.hideArt === "boolean") next.hideArt = b.hideArt;
        await pb.setAppPref(user.id, next); return send(res, 200, { ok: true });
      }
    }
    if (req.method === "GET" && !p.startsWith("/api/")) return file(res, p);
    send(res, 404, { message: "Not found" });
  } catch (e) {
    console.error(e.message);
    if (!res.headersSent) send(res, e.status >= 400 && e.status < 600 ? e.status : 500, { message: e.status ? e.message : "Something went wrong." });
  }
}).listen(PORT, () => console.log("JoolzJamz on " + PORT + ", library in " + LIBRARY_DIR));
// The library keeps itself fresh: a full sync shortly after start and every 6 hours after that (no button needed).
const autoSync = () => { try { if (lib.state().connected) lib.start("all").catch(() => {}); } catch (e) { /* a sync is already running */ } };
setTimeout(autoSync, 30000).unref(); setInterval(autoSync, 6 * 3600000).unref();
