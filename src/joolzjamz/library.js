// Spotify connection and library sync: metadata, artwork and playlist contents only. Spotify's Web API has no way to download audio.
// Written for the February 2026 Development Mode API (/playlists/{id}/items, entries under `item`, contents only for playlists you own or help edit).
"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawn } = require("child_process");
const { DatabaseSync } = require("node:sqlite");
const makeManage = require("./manage");

const API = "https://api.spotify.com/v1", AUTH = "https://accounts.spotify.com";
const SCOPES = "playlist-read-private playlist-read-collaborative playlist-modify-public playlist-modify-private user-library-read streaming user-read-email user-read-private user-read-playback-state user-modify-playback-state user-library-modify user-follow-read user-follow-modify user-top-read user-read-recently-played";
const ART_HOSTS = /(^|\.)(scdn\.co|spotifycdn\.com)$/;
const safeName = s => String(s || "").replace(/[\u0000-\u001f<>:"/\\|?*]/g, "_").replace(/^\.+/, "_").trim().slice(0, 80) || "Unknown";
const validId = s => typeof s === "string" && /^[A-Za-z0-9]{1,40}$/.test(s);

module.exports = function makeLibrary({ dataDir, libraryDir, musicDir, fetchImpl = fetch, saveAudio, zipFiles, mbGap = 1100 }) {
  fs.mkdirSync(libraryDir, { recursive: true });
  saveAudio = saveAudio || defaultSaveAudio; zipFiles = zipFiles || defaultZipFiles;   // the real savers (below) are only reachable from the body's scope
  const db = new DatabaseSync(path.join(dataDir, "joolzjamz.db"));
  db.exec(`
    CREATE TABLE IF NOT EXISTS playlists(id TEXT PRIMARY KEY, name TEXT, description TEXT, owner TEXT, total INTEGER, art TEXT, readable INTEGER, synced_at TEXT, pos INTEGER);
    CREATE TABLE IF NOT EXISTS albums(id TEXT PRIMARY KEY, name TEXT, artist TEXT, released TEXT, total INTEGER, art TEXT, pos INTEGER);
    CREATE TABLE IF NOT EXISTS tracks(id TEXT PRIMARY KEY, title TEXT, artist TEXT, album TEXT, album_id TEXT, track_no INTEGER, duration_ms INTEGER, art TEXT);
    CREATE TABLE IF NOT EXISTS album_tracks(album_id TEXT, pos INTEGER, track_id TEXT, PRIMARY KEY(album_id, pos));
    CREATE TABLE IF NOT EXISTS browsed(album_id TEXT, pos INTEGER, track_id TEXT, PRIMARY KEY(album_id, pos));
    CREATE TABLE IF NOT EXISTS browsed_albums(id TEXT PRIMARY KEY, name TEXT, artist TEXT, released TEXT, total INTEGER, art TEXT);
    CREATE TABLE IF NOT EXISTS followed(id TEXT PRIMARY KEY, name TEXT, art TEXT, pos INTEGER);
    CREATE TABLE IF NOT EXISTS playlist_tracks(playlist_id TEXT, pos INTEGER, track_id TEXT, PRIMARY KEY(playlist_id, pos));
    CREATE TABLE IF NOT EXISTS saved(path TEXT PRIMARY KEY, track_id TEXT, title TEXT, artist TEXT, album TEXT, format TEXT, size INTEGER, at TEXT);`);

  for (const c of ["explicit INTEGER DEFAULT 0", "released TEXT DEFAULT ''"]) try { db.exec("ALTER TABLE tracks ADD COLUMN " + c); } catch {}   // older libraries
  const confFile = path.join(dataDir, "spotify.json");
  let conf = {}; try { conf = JSON.parse(fs.readFileSync(confFile, "utf8")); } catch {}
  const saveConf = () => { fs.writeFileSync(confFile + ".tmp", JSON.stringify(conf), { mode: 0o600 }); fs.renameSync(confFile + ".tmp", confFile); };

  // The Music folder: where saved songs go. By default the app's own Saved folder; Settings can point it at any folder
  // the app can reach (a folder granted to the app in Umbrel, mounted under /umbrel).
  const saveRoot = () => conf.saveRoot || musicDir || path.join(libraryDir, "Saved");
  const manage = makeManage({ db, saveRoot });
  function setSaveRoot(dir) {
    if (!path.isAbsolute(String(dir || ""))) throw fail(400, "Pick a folder with the folder picker.");   // resolve() would make anything absolute
    dir = path.resolve(String(dir));
    try { fs.mkdirSync(dir, { recursive: true }); } catch { throw fail(400, "The app cannot write to that folder. Grant it to the app in Umbrel first."); }
    if (conf.saveRoot !== dir) { conf.saveRoot = dir; saveConf(); if (scanned) scanSaved(); }
    return { ok: true };
  }

  const fail = (status, message) => Object.assign(new Error(message), { status });
  const pending = new Map();   // state -> { verifier, redirect, at }
  const job = { running: false, label: "", pct: 0, done: 0, total: 0, errors: 0, finishedAt: "", message: "" };
  // Saving songs as music files: one save job at a time, into the library's Saved folder; for a device the folder is zipped once.
  const FORMATS = ["mp3", "m4a"], RATES = [128, 192, 256, 320];
  const dl = { running: false, label: "", done: 0, total: 0, errors: 0, finishedAt: "", message: "", key: "", ready: false, dest: "", files: 0, cancel: false, items: [], singleFile: "" };

  // yt-dlp fetches the song's audio from a public match and ffmpeg turns it into the wanted format and bitrate.
  let activeProc = null;   // the yt-dlp at work right now, so Cancel can stop it
  // Lyrics, best effort, from Spotify itself: the color-lyrics API the Spotify app shows, by track id, synced line times.
  async function fetchLyrics(t) {
    if (!validId(t && t.id)) return "";
    const r = await fetchImpl(`https://spclient.wg.spotify.com/color-lyrics/v2/track/${t.id}?format=json&vocalfx=false&market=from_token`, { headers: { authorization: "Bearer " + await freshToken(), "app-platform": "WebPlayer" }, signal: AbortSignal.timeout(10000) });
    if (!r.ok) return "";
    const j = await r.json().catch(() => null);
    const lines = j && j.lyrics && Array.isArray(j.lyrics.lines) ? j.lyrics.lines : [];
    if (!lines.length) return "";
    return lines.map(l => {   // synced .lrc: [mm:ss.xx] per line
      const s = +l.startTimeMs / 1000 || 0, m = Math.floor(s / 60), sec = (s % 60).toFixed(2).padStart(5, "0");
      return "[" + String(m).padStart(2, "0") + ":" + sec + "]" + String(l.words || "");
    }).join("\n").slice(0, 20000);
  }
  async function defaultSaveAudio(t, format, rate, outFile, onPct) {
    // Lyrics ride along: saved as .lrf/.lrc-style side file and written into the file's tags (ffmpeg uslt for mp3, ©lyr for m4a).
    const lyrics = await fetchLyrics(t).catch(() => "");
    const args = ["-f", "bestaudio/best", "-x", "--audio-format", format, "--audio-quality", (format === "flac" || format === "wav" ? "" : rate + "K"),
      "--embed-thumbnail", "--add-metadata", "--no-playlist", "--quiet", "--no-warnings",
      // --quiet hides the percentage too: --progress brings it back, one marked line at a time.
      "--progress", "--newline", "--progress-template", "download:JJ-DL %(progress._percent_str)s", "--progress-template", "postprocess:JJ-PP %(progress.status)s", "-o", outFile + ".%(ext)s",
      "ytsearch1:" + `${t.artist} ${t.title} audio`.slice(0, 120)];
    await new Promise((ok, err) => {
      const p = spawn("yt-dlp", args, { stdio: ["ignore", "pipe", "pipe"] });
      activeProc = p;
      let why = "";
      const kill = setTimeout(() => { p.kill("SIGKILL"); }, 180000);
      // A song's bar: the download fills 5 to 85, converting holds at 90 until the file is ready.
      let top = 0, converting = false;
      const seen = d => {
        for (const line of String(d).split(/[\r\n]+/)) {
          const m = /^JJ-DL\s+(\d+(?:\.\d+)?)%/.exec(line);
          if (m && onPct && !converting) { top = Math.max(top, 5 + +m[1] * 0.8); onPct(Math.round(top), "downloading"); }
          else if (/^JJ-PP /.test(line)) { converting = true; if (onPct) onPct(90, "converting"); }
          else if (line && !m) why = (why + line + "\n").slice(-400);
        }
      };
      p.stdout.on("data", seen); p.stderr.on("data", seen);
      p.on("error", e => { clearTimeout(kill); err(Object.assign(new Error(e.code === "ENOENT" ? "yt-dlp is missing from the app image." : e.message), { status: 500 })); });
      p.on("close", async c => {
        clearTimeout(kill); activeProc = null;
        if (c) return err(Object.assign(new Error("no audio found (" + c + ") " + why), { status: 502 }));
        try {   // embed the lyrics tag + a side file; a tagging failure still keeps the song
          if (lyrics) {
            fs.writeFileSync(outFile + ".lrc", "[" + String(t.artist || "") + " - " + String(t.title || "") + "]\n\n" + lyrics + "\n");
            const f = findAudio(outFile);
            if (f) await new Promise((ok2, err2) => {
              const q = spawn("ffmpeg", ["-y", "-i", f, "-c", "copy", "-metadata:s:a:0", (format === "m4a" ? "lyrics=" : "lyrics=") + lyrics, f + ".tmp"], { stdio: "ignore" });
              const k2 = setTimeout(() => { q.kill("SIGKILL"); }, 30000);
              q.on("error", () => { clearTimeout(k2); ok2(); });   // no ffmpeg tag: the side file still has the words
              q.on("close", () => { clearTimeout(k2); try { fs.renameSync(f + ".tmp", f); } catch { try { fs.unlinkSync(f + ".tmp"); } catch {} } ok2(); });
            });
          }
        } catch { /* lyrics stay in the side file */ }
        ok();
      });
    });
  }
  function findAudio(outFile) {
    for (const e of [".mp3", ".m4a"]) if (fs.existsSync(outFile + e)) return outFile + e;
    try { return fs.readdirSync(path.dirname(outFile)).map(n => path.join(path.dirname(outFile), n)).find(f => f.startsWith(outFile + ".")); } catch { return null; }
  }
  async function defaultZipFiles(files, zipFile) {
    fs.mkdirSync(path.dirname(zipFile), { recursive: true });
    const root = saveRoot();
    await new Promise((ok, err) => {
      const p = spawn("zip", ["-q", "-X", zipFile, ...files.map(f => path.relative(root, f))], { cwd: root, stdio: ["ignore", "ignore", "pipe"] });
      const kill = setTimeout(() => { p.kill("SIGKILL"); }, 60000);
      p.on("error", e => { clearTimeout(kill); err(Object.assign(new Error(e.code === "ENOENT" ? "zip is missing from the app image." : e.message), { status: 500 })); });
      p.on("close", c => { clearTimeout(kill); c ? err(new Error("zip failed (" + c + ")")) : ok(); });
    });
  }

  function setClientId(id) {
    id = String(id || "").trim();
    if (!/^[0-9a-f]{32}$/i.test(id)) throw fail(400, "A Spotify Client ID is 32 letters and numbers.");
    if (id !== conf.clientId) conf = { clientId: id };
    saveConf();
  }
  function authUrl(redirect) {
    if (!conf.clientId) throw fail(400, "Save your Spotify Client ID first.");
    const state = crypto.randomBytes(16).toString("hex"), verifier = crypto.randomBytes(48).toString("base64url");
    for (const [k, v] of pending) if (Date.now() - v.at > 600e3) pending.delete(k);
    pending.set(state, { verifier, redirect, at: Date.now() });
    return AUTH + "/authorize?" + new URLSearchParams({ client_id: conf.clientId, response_type: "code", redirect_uri: redirect, scope: SCOPES, state, code_challenge_method: "S256", code_challenge: crypto.createHash("sha256").update(verifier).digest("base64url") });
  }
  async function tokenCall(body) {
    const r = await fetchImpl(AUTH + "/api/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ client_id: conf.clientId, ...body }), signal: AbortSignal.timeout(20000) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw fail(502, "Spotify refused the sign-in: " + (j.error_description || j.error || r.status));
    conf.access = j.access_token; conf.until = Date.now() + (j.expires_in - 60) * 1000; if (j.refresh_token) conf.refresh = j.refresh_token; if (j.scope) conf.scope = j.scope;
    saveConf();
  }
  async function finishAuth(code, state) {
    const p = pending.get(state);
    if (!p || !code || Date.now() - p.at > 600e3) throw fail(400, "That Spotify sign-in expired. Start it again from Settings.");
    pending.delete(state);
    await tokenCall({ grant_type: "authorization_code", code, redirect_uri: p.redirect, code_verifier: p.verifier });
    conf.name = (await api("/me")).display_name || ""; saveConf();
  }
  function disconnect() { conf = { clientId: conf.clientId }; saveConf(); }

  async function freshToken() {
    if (!conf.refresh) throw fail(409, "Spotify isn't connected.");
    if (Date.now() > conf.until) await tokenCall({ grant_type: "refresh_token", refresh_token: conf.refresh });
    return conf.access;
  }
  // Start something on a player (the one inside this app's page): a playlist or album, optionally from one song.
  async function play({ device, type, id, track }) {
    const one = type === "track";
    if (!/^[A-Za-z0-9]{1,80}$/.test(device || "") || !["playlist", "album", "track"].includes(type) || !validId(id) || (track && !validId(track))) throw fail(400, "Nothing to play.");
    // Liked Songs has no playlist address to play, so its songs are sent themselves, from the chosen one on (Spotify takes a limited list).
    let uris = one ? ["spotify:track:" + id] : null;
    if (type === "playlist" && id === LIKED) {
      const all = tracksOf(LIKED), from = Math.max(0, all.findIndex(t => t.id === track));
      uris = all.slice(from, from + 100).map(t => "spotify:track:" + t.id);
      if (!uris.length) throw fail(404, "No liked songs listed yet.");
    }
    const r = await fetchImpl(API + "/me/player/play?device_id=" + device, { method: "PUT", headers: { authorization: "Bearer " + await freshToken(), "content-type": "application/json" }, body: JSON.stringify(uris ? { uris } : { context_uri: `spotify:${type}:${id}`, ...(track ? { offset: { uri: "spotify:track:" + track } } : {}) }), signal: AbortSignal.timeout(20000) });
    if (!r.ok) { const j = await r.json().catch(() => ({})); throw fail(r.status === 403 ? 403 : 502, "Spotify: " + ((j.error && j.error.message) || r.status)); }
  }

  async function api(url, tries = 0) {
    if (!conf.refresh && !conf.access) throw fail(409, "Spotify isn't connected.");
    if (Date.now() > conf.until) await tokenCall({ grant_type: "refresh_token", refresh_token: conf.refresh });
    const r = await fetchImpl(url.startsWith("http") ? url : API + url, { headers: { authorization: "Bearer " + conf.access }, signal: AbortSignal.timeout(20000) });
    if (r.status === 429 && tries < 4) { const wait = Math.min(60, +r.headers.get("retry-after") || 5); await new Promise(ok => setTimeout(ok, wait * 1000)); return api(url, tries + 1); }
    if (r.status === 401 && !tries) { conf.until = 0; return api(url, 1); }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw fail(r.status === 403 ? 403 : 502, "Spotify: " + ((j.error && j.error.message) || r.status));
    return j;
  }
  async function pages(url, onPage) {
    const out = [];
    while (url) {
      if (url.startsWith("http") && !url.startsWith(API + "/")) break;   // the token only ever goes to Spotify
      const j = await api(url); out.push(...(j.items || [])); url = j.next; if (onPage) onPage(out.length);
    }
    return out;
  }

  const allowed = scope => String(conf.scope || "").split(" ").includes(scope);
  const art = images => (images && images[0] && images[0].url) || "";
  async function saveArt(url, file) {
    if (!url || fs.existsSync(file)) return;
    const u = new URL(url); if (u.protocol !== "https:" || !ART_HOSTS.test(u.hostname)) return;
    const r = await fetchImpl(url, { signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error("artwork " + r.status);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));
  }
  const albumFile = (artist, name) => path.join(libraryDir, "Music", safeName(artist), safeName(name), "cover.jpg");
  const tx = fn => { db.exec("BEGIN"); try { fn(); db.exec("COMMIT"); } catch (e) { db.exec("ROLLBACK"); throw e; } };

  // "Liked Songs" is not a playlist on Spotify. It is kept as one here, under an id no real playlist can have (theirs are 22 characters).
  const LIKED = "liked";
  const notLiked = id => { if (id === LIKED) throw fail(400, "Liked Songs can't be changed here. Like or unlike songs in Spotify."); };

  // The lists of playlists and saved albums (no playlist contents).
  async function refreshLists() {
    const me = await api("/me");
    const lists = (await pages("/me/playlists?limit=50")).filter(p => p && validId(p.id));
    const albums = (await pages("/me/albums?limit=50")).map(x => x && x.album).filter(a => a && validId(a.id));
    const seen = new Map(db.prepare("SELECT id, synced_at FROM playlists").all().map(r => [r.id, r.synced_at]));
    // Only the count here; its songs come with the sync. If Spotify won't say, keep what we had rather than lose the whole refresh.
    let liked = null;
    try { liked = (await api("/me/tracks?limit=1")).total || 0; }
    catch (e) { job.errors++; job.message = e.message; const had = db.prepare("SELECT total FROM playlists WHERE id=?").get(LIKED); liked = had ? had.total : null; }
    // Followed artists (needs a reconnect on older connections: until then the sync carries on without them).
    let artists = null;
    if (allowed("user-follow-read")) try {
      artists = [];
      for (let url = "/me/following?type=artist&limit=50"; url && (!url.startsWith("http") || url.startsWith(API + "/"));) {
        const page = (await api(url)).artists || {}; artists.push(...(page.items || []).filter(a => a && validId(a.id))); url = page.next;
      }
    } catch (e) { artists = null; job.errors++; job.message = e.message; }
    tx(() => {
      if (artists) { db.exec("DELETE FROM followed"); const f = db.prepare("INSERT OR REPLACE INTO followed VALUES(?,?,?,?)"); artists.forEach((x, i) => f.run(x.id, x.name || "", art(x.images), i)); }
      db.exec("DELETE FROM playlists; DELETE FROM albums;");
      const p = db.prepare("INSERT OR REPLACE INTO playlists VALUES(?,?,?,?,?,?,?,?,?)");
      lists.forEach((l, i) => p.run(l.id, l.name || "", l.description || "", (l.owner && l.owner.display_name) || "", (l.items || l.tracks || {}).total || 0, art(l.images), (l.owner && l.owner.id === me.id) || l.collaborative ? 1 : 0, seen.get(l.id) || null, i));
      if (liked !== null) p.run(LIKED, "Liked Songs", "", me.display_name || "", liked, "", 1, seen.get(LIKED) || null, -1);
      const a = db.prepare("INSERT OR REPLACE INTO albums VALUES(?,?,?,?,?,?,?)");
      albums.forEach((x, i) => a.run(x.id, x.name || "", (x.artists && x.artists[0] && x.artists[0].name) || "Unknown", x.release_date || "", x.total_tracks || (x.tracks && x.tracks.total) || 0, art(x.images), i));
      db.exec("DELETE FROM album_tracks");
      const t = db.prepare("INSERT OR REPLACE INTO tracks(id,title,artist,album,album_id,track_no,duration_ms,art,explicit,released) VALUES(?,?,?,?,?,?,?,?,?,?)"), l = db.prepare("INSERT INTO album_tracks VALUES(?,?,?)");
      albums.forEach(x => ((x.tracks && x.tracks.items) || []).filter(s => s && validId(s.id)).forEach((s, i) => {
        t.run(s.id, s.name || "", (s.artists || []).map(n => n.name).join(", "), x.name || "", x.id, s.track_number || 0, s.duration_ms || 0, art(x.images), s.explicit ? 1 : 0, x.release_date || "");
        l.run(x.id, i, s.id);
      }));
    });
    for (const x of albums) await saveArt(art(x.images), albumFile(x.artists && x.artists[0] && x.artists[0].name, x.name)).catch(() => job.errors++);
  }

  async function syncPlaylist(id, onRead) {
    const pl = db.prepare("SELECT * FROM playlists WHERE id=?").get(id);
    if (!pl || !pl.readable) return;
    const items = (await pages(id === LIKED ? "/me/tracks?limit=50" : `/playlists/${id}/items?limit=50`, onRead)).map(x => x && (x.item || x.track)).filter(t => t && validId(t.id) && t.album);
    tx(() => {
      db.prepare("DELETE FROM playlist_tracks WHERE playlist_id=?").run(id);
      const t = db.prepare("INSERT OR REPLACE INTO tracks(id,title,artist,album,album_id,track_no,duration_ms,art,explicit,released) VALUES(?,?,?,?,?,?,?,?,?,?)"), l = db.prepare("INSERT INTO playlist_tracks VALUES(?,?,?)");
      items.forEach((x, i) => {
        t.run(x.id, x.name || "", (x.artists || []).map(a => a.name).join(", "), x.album.name || "", x.album.id || "", x.track_number || 0, x.duration_ms || 0, art(x.album.images), x.explicit ? 1 : 0, x.album.release_date || "");
        l.run(id, i, x.id);
      });
      db.prepare("UPDATE playlists SET synced_at=?, total=? WHERE id=?").run(new Date().toISOString(), items.length, id);
    });
    for (const x of items) await saveArt(art(x.album.images), albumFile(x.artists && x.artists[0] && x.artists[0].name, x.album.name)).catch(() => job.errors++);
    const dir = path.join(libraryDir, "Playlists"); fs.mkdirSync(dir, { recursive: true });
    await saveArt(pl.art, path.join(dir, id + ".jpg")).catch(() => job.errors++);
    fs.writeFileSync(path.join(dir, `${safeName(pl.name)} (${id}).json`), JSON.stringify({ name: pl.name, owner: pl.owner, syncedAt: new Date().toISOString(), tracks: tracksOf(id) }, null, 2));
  }

  // One background job at a time: "lists" refreshes the lists and reads any playlist never read yet, "all" reads every readable playlist, an id reads that one.
  function start(what) {
    if (job.running) throw fail(409, "A sync is already running.");
    if (!conf.refresh) throw fail(409, "Spotify isn't connected.");
    Object.assign(job, { running: true, label: "Reading your library", pct: 0, done: 0, total: 0, errors: 0, message: "" });
    return (async () => {
      try {
        if (what === "lists" || what === "all") await refreshLists();
        const ids = what === "all" ? db.prepare("SELECT id FROM playlists WHERE readable=1 ORDER BY pos").all().map(r => r.id) : what === "lists" ? db.prepare("SELECT id FROM playlists WHERE readable=1 AND synced_at IS NULL ORDER BY pos").all().map(r => r.id) : [what];
        job.total = ids.length;
        const size = id => Math.max(1, (db.prepare("SELECT total FROM playlists WHERE id=?").get(id) || {}).total || 0);
        const all = ids.reduce((n, id) => n + size(id), 0);
        let before = 0;
        for (const id of ids) {
          const mine = size(id);
          job.label = (db.prepare("SELECT name FROM playlists WHERE id=?").get(id) || {}).name || "Playlist";
          try { await syncPlaylist(id, n => { job.pct = Math.min(99, Math.round((before + Math.min(n, mine)) / all * 100)); }); } catch (e) { job.errors++; job.message = e.message; console.error("sync", id, e.message); }
          job.done++; before += mine; job.pct = Math.min(99, Math.round(before / all * 100));
        }
      } catch (e) { job.errors++; job.message = e.message; console.error("sync:", e.message); }
      job.pct = 100; job.running = false; job.finishedAt = new Date().toISOString();
    })();
  }

  const LIKEDCOL = "EXISTS(SELECT 1 FROM playlist_tracks k WHERE k.playlist_id='liked' AND k.track_id=t.id) liked";
  const tracksOf = id => db.prepare("SELECT " + LIKEDCOL + ", t.album_id, t.id, t.title, t.artist, t.album, t.duration_ms, t.art, t.explicit, t.released FROM playlist_tracks l JOIN tracks t ON t.id=l.track_id WHERE l.playlist_id=? ORDER BY l.pos").all(id);
  const albumTracks = id => db.prepare("SELECT " + LIKEDCOL + ", t.album_id, t.id, t.title, t.artist, t.album, t.duration_ms, t.art, t.explicit, t.released FROM album_tracks l JOIN tracks t ON t.id=l.track_id WHERE l.album_id=? ORDER BY l.pos").all(id);
  // Every song seen in a synced playlist or a saved album (not ones since removed from both).
  const songs = () => db.prepare("SELECT " + LIKEDCOL + ", t.album_id, id, title, artist, album, duration_ms, art, explicit, released FROM tracks t WHERE id IN (SELECT track_id FROM playlist_tracks UNION SELECT track_id FROM album_tracks) ORDER BY title COLLATE NOCASE").all();
  const song = id => db.prepare("SELECT * FROM tracks WHERE id=?").get(id);
  const coverFile = t => albumFile(String(t.artist).split(", ")[0], t.album);

  // Saving: one song, or every song of a playlist or album, as music files. "umbrel" keeps them in the library's Saved folder;
  // "device" also zips that folder for the browser to take. One job at a time, resumable: songs already saved are skipped.
  async function saveSong(t, format, rate, onPct) {
    const dir = path.join(saveRoot(), safeName(String(t.artist).split(", ")[0]), safeName(t.album));
    const name = `${String(t.track_no || 0).padStart(2, "0")} - ${safeName(t.title)}.${format}`;
    let out = path.join(dir, name);
    // A song renamed or moved from the Library tab is still saved: do not fetch it a second time.
    const had = db.prepare("SELECT path FROM saved WHERE track_id=? AND format=? AND artist=?").all(t.id, format, String(t.artist).split(", ")[0]).map(r => path.join(saveRoot(), r.path)).find(f => fs.existsSync(f));
    if (had) out = had;
    if (!fs.existsSync(out)) { fs.mkdirSync(dir, { recursive: true }); await saveAudio(t, format, rate, path.join(dir, `${String(t.track_no || 0).padStart(2, "0")} - ${safeName(t.title)}`), onPct); }
    else if (onPct) onPct(100);
    makeManage.share(out, path.resolve(saveRoot()));
    recordSaved(out, t);
    return out;
  }
  function startSave(kind, id, format, rate, dest) {
    if (!saveArgsOk(format, rate, dest)) throw fail(400, "Pick a format, a bitrate and a place to save.");
    if (dl.running) throw fail(409, "A save is already running.");
    let list = [], label = "";
    if (kind === "track") { const t = song(id); if (!t) throw fail(404, "That song isn't in your library. Sync first."); list = [t]; label = t.title; }
    else if (kind === "playlist") { list = tracksOf(id); label = (db.prepare("SELECT name FROM playlists WHERE id=?").get(id) || {}).name || "Playlist"; }
    else if (kind === "album") { list = albumTracks(id); if (!list.length) list = browsedTracks(id); label = (db.prepare("SELECT name FROM albums WHERE id=? UNION ALL SELECT name FROM browsed_albums WHERE id=?").get(id, id) || {}).name || "Album"; }
    else throw fail(400, "Save a song, a playlist or an album.");
    if (!list.length) throw fail(404, "No songs saved yet. Sync the " + (kind === "album" ? "lists" : kind) + " first.");
    Object.assign(dl, { running: true, label: `${label} (${list.length} songs)`, done: 0, total: list.length, errors: 0, finishedAt: "", message: "", key: crypto.randomBytes(8).toString("hex"), ready: false, dest, files: 0, cancel: false, items: list.map(x => ({ title: x.title, artist: x.artist || "", pct: 0, state: "waiting" })), singleFile: "" });
    (async () => {
      const saved = [];
      try {
        for (let i = 0; i < list.length; i++) {
          if (dl.cancel) break;
          const it = dl.items[i]; it.state = "saving";
          try { saved.push(await saveSong(list[i], format, rate, (p, stage) => { it.pct = p; if (stage) it.stage = stage; })); it.pct = 100; it.state = "done"; }
          catch (e) { dl.errors++; dl.message = e.message; console.error("save", list[i].id, e.message); it.state = dl.cancel ? "skipped" : "failed"; }
          dl.done++;
        }
        if (dest === "device" && saved.length && !dl.cancel) {
          if (kind === "track") dl.singleFile = saved[0];
          else await zipFiles(saved, path.join(dataDir, "saved-songs.zip"));
        }
      } catch (e) { dl.errors++; dl.message = e.message; console.error("save:", e.message); }
      if (dl.cancel) dl.message = "Cancelled";
      dl.files = saved.length; dl.ready = dest === "device" && saved.length > 0 && !dl.cancel;
      dl.running = false; dl.finishedAt = new Date().toISOString();
    })();
    return { ok: true };
  }
  function cancelSave() {
    if (!dl.running) throw fail(409, "No save is running.");
    dl.cancel = true;
    if (activeProc) { try { activeProc.kill("SIGKILL"); } catch { /* already gone */ } }
    return { ok: true };
  }
  const saveArgsOk = (format, rate, dest) => FORMATS.includes(format) && RATES.includes(rate) && ["umbrel", "device"].includes(dest);
  function savedZip(key) {
    if (dl.ready && key && key === dl.key) {
      if (dl.singleFile && fs.existsSync(dl.singleFile)) return dl.singleFile;
      if (fs.existsSync(path.join(dataDir, "saved-songs.zip"))) return path.join(dataDir, "saved-songs.zip");
    }
    throw fail(dl.running ? 409 : 404, dl.running ? "Still saving." : "Nothing to save to your device yet.");
  }

  // The Saved folder is watched by rescanning it: other apps may add, change or remove files there too.
  // One row per music file; files that vanished are forgotten, files that appeared are adopted (best-effort match to a track).
  const AUDIO = new Set([".mp3", ".m4a", ".opus", ".flac", ".wav"]);
  let savedScanAt = "", scanned = false;
  function walk(dir, out) {
    let list = []; try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }   // a folder this app may not read
    for (const e of list.sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.name.startsWith(".")) continue;
      const f = path.join(dir, e.name);
      if (e.isDirectory()) walk(f, out);
      else if (AUDIO.has(path.extname(e.name).toLowerCase())) out.push(f);
    }
    return out;
  }
  function recordSaved(file, t) {
    const base = path.basename(file, path.extname(file)).replace(/^\d+ - /, "");
    db.prepare("INSERT OR REPLACE INTO saved VALUES(?,?,?,?,?,?,?,?)").run(path.relative(saveRoot(), file), (t && t.id) || "", (t && t.title) || base, (t && String(t.artist).split(", ")[0]) || path.basename(path.dirname(path.dirname(file))), (t && t.album) || path.basename(path.dirname(file)), path.extname(file).slice(1).toLowerCase(), fs.statSync(file).size, new Date().toISOString());
  }
  function scanSaved() {
    const root = saveRoot();
    if (!fs.existsSync(root)) { savedScanAt = new Date().toISOString(); return; }
    const onDisk = new Set(walk(root, []).map(f => path.relative(root, f)));
    const gone = db.prepare("SELECT path FROM saved").all().filter(r => !onDisk.has(r.path));
    if (gone.length) { const d = db.prepare("DELETE FROM saved WHERE path=?"); gone.forEach(r => d.run(r.path)); }
    const known = new Set(db.prepare("SELECT path FROM saved").all().map(r => r.path));
    for (const f of onDisk) if (!known.has(f)) { try { recordSaved(path.join(root, f), null); } catch { /* a file another app is still writing: the next scan picks it up */ } }
    matchFiles();
    savedScanAt = new Date().toISOString();
    manage.readNew().then(matchFiles).catch(() => {});
  }
  // Files this app did not fetch are tied to a song by title and artist, so the downloaded mark shows on the right one.
  function matchFiles() {
    db.exec("UPDATE saved SET track_id=COALESCE((SELECT t.id FROM tracks t WHERE t.title=saved.title COLLATE NOCASE AND (t.artist=saved.artist COLLATE NOCASE OR instr(lower(t.artist), lower(saved.artist)||', ')=1) LIMIT 1),'') WHERE track_id=''");
  }
  const ensureScan = () => { if (!scanned) { scanned = true; scanSaved(); setInterval(scanSaved, 60000).unref(); } };
  const savedList = () => { ensureScan(); return db.prepare("SELECT s.path, s.track_id, s.title, s.artist, s.album, s.format, s.size, COALESCE(t.explicit, 0) explicit, t.released FROM saved s LEFT JOIN tracks t ON t.id=s.track_id ORDER BY s.artist, s.album, s.title COLLATE NOCASE").all(); };
  
  // Library browsing: organize saved files by artist/album/playlist
  const libraryArtists = () => db.prepare("SELECT DISTINCT s.artist FROM saved s WHERE s.artist!='' ORDER BY s.artist COLLATE NOCASE").all().map(r => r.artist);
  const libraryAlbums = (artist) => {
    artist = artist || "";
    if (artist) {
      return db.prepare("SELECT DISTINCT s.album FROM saved s WHERE s.artist=? ORDER BY s.album COLLATE NOCASE").all(artist).map(r => r.album);
    }
    return db.prepare("SELECT DISTINCT s.album FROM saved s WHERE s.artist!='' ORDER BY s.album COLLATE NOCASE").all().map(r => r.album);
  };
  const librarySongs = (artist, album) => {
    artist = artist || ""; album = album || "";
    if (artist && album) {
      return db.prepare("SELECT s.path, s.track_id, s.title, s.artist, s.album, s.format, s.size, COALESCE(t.explicit, 0) explicit, t.released FROM saved s LEFT JOIN tracks t ON t.id=s.track_id WHERE s.artist=? AND s.album=? ORDER BY s.title COLLATE NOCASE").all(artist, album);
    }
    if (artist) {
      return db.prepare("SELECT s.path, s.track_id, s.title, s.artist, s.album, s.format, s.size, COALESCE(t.explicit, 0) explicit, t.released FROM saved s LEFT JOIN tracks t ON t.id=s.track_id WHERE s.artist=? ORDER BY s.album, s.title COLLATE NOCASE").all(artist);
    }
    return savedList();
  };
  
  // Check if a track is saved
  const isSaved = (trackId) => db.prepare("SELECT 1 FROM saved WHERE track_id=?").get(trackId) !== undefined;
  
  // Get playlists that contain a saved track
  const savedInPlaylists = (trackId) => db.prepare("SELECT p.id, p.name FROM saved s JOIN playlist_tracks pt ON pt.track_id=s.track_id JOIN playlists p ON p.id=pt.playlist_id WHERE s.track_id=?").all(trackId);
  const deleteSaved = rel => manage.remove(rel);

  // Changing a playlist on Spotify itself (playlists you own or help edit), then re-reading it here.
  async function changePlaylist(method, playlist, bodyObj) {
    const r = await fetchImpl(API + "/playlists/" + playlist + "/items", { method, headers: { authorization: "Bearer " + await freshToken(), "content-type": "application/json" }, body: JSON.stringify(bodyObj), signal: AbortSignal.timeout(20000) });
    if (r.ok) return;
    const j = await r.json().catch(() => ({}));
    throw fail(r.status === 403 ? 403 : 502, r.status === 403 ? "Spotify refused. Disconnect and connect Spotify again (Settings) to allow editing your playlists." : "Spotify: " + ((j.error && j.error.message) || r.status));
  }
  // Removing a playlist (unfollow: for one you own, Spotify deletes it) and renaming it, both on Spotify itself, then here.
  async function deletePlaylist(playlist) {
    notLiked(playlist);
    if (!validId(playlist)) throw fail(400, "Pick a playlist first.");
    const row = db.prepare("SELECT name FROM playlists WHERE id=?").get(playlist);
    const r = await fetchImpl(API + "/me/library?uris=" + encodeURIComponent("spotify:playlist:" + playlist), { method: "DELETE", headers: { authorization: "Bearer " + await freshToken() }, signal: AbortSignal.timeout(20000) });
    if (!r.ok) { const j = await r.json().catch(() => ({})); throw fail(r.status === 403 ? 403 : 502, r.status === 403 ? "Spotify refused. Reconnect Spotify in Settings to allow editing." : "Spotify: " + ((j.error && j.error.message) || r.status)); }
    db.prepare("DELETE FROM playlists WHERE id=?").run(playlist);
    db.prepare("DELETE FROM playlist_tracks WHERE playlist_id=?").run(playlist);
    if (row) fs.rmSync(path.join(libraryDir, "Playlists", `${safeName(row.name)} (${playlist}).json`), { force: true });
  }
  async function editPlaylist(playlist, name, description) {
    notLiked(playlist);
    if (!validId(playlist)) throw fail(400, "Pick a playlist first.");
    name = String(name || "").trim().slice(0, 100); description = String(description || "").slice(0, 300);
    if (!name) throw fail(400, "A playlist needs a name.");
    const r = await fetchImpl(API + "/playlists/" + playlist, { method: "PUT", headers: { authorization: "Bearer " + await freshToken(), "content-type": "application/json" }, body: JSON.stringify({ name, description }), signal: AbortSignal.timeout(20000) });
    if (!r.ok) { const j = await r.json().catch(() => ({})); throw fail(r.status === 403 ? 403 : 502, r.status === 403 ? "Spotify refused. Only playlists you own can be renamed." : "Spotify: " + ((j.error && j.error.message) || r.status)); }
    db.prepare("UPDATE playlists SET name=?, description=? WHERE id=?").run(name, description, playlist);
  }
  async function addToPlaylist(playlist, track) {
    notLiked(playlist);
    if (!validId(playlist) || !validId(track)) throw fail(400, "Pick a playlist and a song first.");
    await changePlaylist("POST", playlist, { uris: ["spotify:track:" + track] });
    await syncPlaylist(playlist).catch(() => {});
  }
  async function removeFromPlaylist(playlist, track) {
    notLiked(playlist);
    if (!validId(playlist) || !validId(track)) throw fail(400, "Pick a playlist and a song first.");
    const items = (await pages(`/playlists/${playlist}/items?limit=50`)).map(x => x && x.item).filter(t => t && validId(t.id));
    if (!items.some(t => t.id === track)) throw fail(404, "That song is not in the playlist. Sync the playlist, then try again.");
    await changePlaylist("DELETE", playlist, { items: [{ uri: "spotify:track:" + track }] });   // Spotify removes every copy of the song
    await syncPlaylist(playlist).catch(() => {});
  }

  // A song seen outside the library (an artist's album, a search, Home) is remembered so it can be played, queued and saved.
  // It is in no playlist or saved album, so the library lists never show it.
  function remember(t, album) {
    db.prepare("INSERT OR REPLACE INTO tracks(id,title,artist,album,album_id,track_no,duration_ms,art,explicit,released) VALUES(?,?,?,?,?,?,?,?,?,?)")
      .run(t.id, t.name || "", (t.artists || []).map(a => a.name).join(", "), album.name || "", album.id || "", t.track_number || 0, t.duration_ms || 0, art(album.images), t.explicit ? 1 : 0, album.release_date || "");
  }
  const browsedTracks = id => db.prepare("SELECT " + LIKEDCOL + ", t.album_id, t.id, t.title, t.artist, t.album, t.duration_ms, t.art, t.explicit, t.released FROM browsed l JOIN tracks t ON t.id=l.track_id WHERE l.album_id=? ORDER BY l.pos").all(id);
  const asAlbum = a => ({ id: a.id, name: a.name || "", artist: (a.artists && a.artists[0] && a.artists[0].name) || "Unknown", released: a.release_date || "", total: a.total_tracks || 0, art: art(a.images), group: a.album_type || "album" });

  // One album with its songs: from the library when it is saved there, otherwise from Spotify.
  async function albumPage(id) {
    if (!validId(id)) throw fail(400, "Pick an album.");
    const mine = db.prepare("SELECT * FROM albums WHERE id=?").get(id), had = mine ? albumTracks(id) : [];
    if (had.length) return { album: mine, tracks: had };
    const kept = db.prepare("SELECT * FROM browsed_albums WHERE id=?").get(id);
    if (kept) return { album: kept, tracks: browsedTracks(id) };
    const x = await api("/albums/" + id), items = [...((x.tracks && x.tracks.items) || [])];
    if (x.tracks && x.tracks.next) items.push(...await pages(x.tracks.next));
    const a = asAlbum(x);
    tx(() => {
      db.prepare("DELETE FROM browsed WHERE album_id=?").run(id);
      items.filter(t => t && validId(t.id)).forEach((t, i) => { remember(t, x); db.prepare("INSERT INTO browsed VALUES(?,?,?)").run(id, i, t.id); });
      db.prepare("INSERT OR REPLACE INTO browsed_albums VALUES(?,?,?,?,?,?)").run(id, a.name, a.artist, a.released, a.total, a.art);
    });
    return { album: a, tracks: browsedTracks(id) };
  }
  // Everything an artist has released, whether or not it is in your library. Ten at a time is the most every Spotify app may ask for.
  async function artistPage(id) {
    if (!validId(id)) throw fail(400, "Pick an artist.");
    const who = await api("/artists/" + id), seen = new Map();
    let url = `/artists/${id}/albums?include_groups=album,single,compilation&limit=10`;
    for (let n = 0; url && n < 30; n++) {
      if (url.startsWith("http") && !url.startsWith(API + "/")) break;
      const j = await api(url);
      for (const a of j.items || []) if (a && validId(a.id)) seen.set(a.id, a);
      url = j.next;
    }
    const albums = [...seen.values()].map(asAlbum).sort((a, b) => b.released.localeCompare(a.released));
    return { artist: asArtist(who), albums };
  }

  // A song as Spotify describes it, in the shape the lists use.
  const isLiked = id => !!db.prepare("SELECT 1 FROM playlist_tracks WHERE playlist_id='liked' AND track_id=?").get(id);
  const asSong = t => ({ id: t.id, title: t.name || "", artist: (t.artists || []).map(a => a.name).join(", "), album: (t.album && t.album.name) || "", album_id: (t.album && t.album.id) || "", released: (t.album && t.album.release_date) || "", duration_ms: t.duration_ms || 0, art: art(t.album && t.album.images), explicit: t.explicit ? 1 : 0, liked: isLiked(t.id) ? 1 : 0 });
  const isFollowed = id => !!db.prepare("SELECT 1 FROM followed WHERE id=?").get(id);
  const asArtist = a => ({ id: a.id, name: a.name || "", art: art(a.images), followed: isFollowed(a.id) ? 1 : 0 });
  const followedArtists = () => db.prepare("SELECT id, name, art, 1 followed FROM followed ORDER BY name COLLATE NOCASE").all();
  async function findArtists(q) {
    q = String(q || "").trim().slice(0, 100);
    if (!q) return [];
    const j = await api("/search?" + new URLSearchParams({ q, type: "artist", limit: "10" }));
    return ((j.artists && j.artists.items) || []).filter(a => a && validId(a.id)).map(asArtist);
  }
  // Home: what was played lately and what is played most. Read live, nothing kept.
  async function home(range) {
    if (!["short_term", "medium_term", "long_term"].includes(range)) range = "short_term";
    let error = "";
    const get = url => api(url).then(j => j.items || []).catch(e => { error = e.message; return []; });
    const [recent, tracks, artists] = await Promise.all([get("/me/player/recently-played?limit=30"), get("/me/top/tracks?limit=20&time_range=" + range), get("/me/top/artists?limit=12&time_range=" + range)]);
    for (const t of [...tracks, ...recent.map(x => x && x.track)]) if (t && validId(t.id) && t.album && !song(t.id)) remember(t, t.album);
    const once = new Map(); for (const x of recent) if (x && x.track && validId(x.track.id) && !once.has(x.track.id)) once.set(x.track.id, x.track);
    return { range, error, recent: [...once.values()].map(asSong), tracks: tracks.filter(t => t && validId(t.id)).map(asSong), artists: artists.filter(a => a && validId(a.id)).map(asArtist) };
  }

  // The heart: like a song, save an album or follow an artist (and undo), on Spotify first and then here.
  async function setLiked(type, id, on) {
    if (!["track", "album", "artist", "playlist"].includes(type) || !validId(id) || id === LIKED) throw fail(400, "Nothing to save to your library.");
    // Un-liking one of your own playlists would remove it for good: that stays with Delete.
    if (type === "playlist" && db.prepare("SELECT 1 FROM playlists WHERE id=? AND readable=1").get(id)) throw fail(400, "This is your own playlist. Use Delete to remove it.");
    const r = await fetchImpl(API + "/me/library?uris=" + encodeURIComponent(`spotify:${type}:${id}`), { method: on ? "PUT" : "DELETE", headers: { authorization: "Bearer " + await freshToken() }, signal: AbortSignal.timeout(20000) });
    if (!r.ok) { const j = await r.json().catch(() => ({})); throw fail(r.status === 403 ? 403 : 502, r.status === 403 ? "Spotify refused. Connect Spotify again (Settings) to allow this." : "Spotify: " + ((j.error && j.error.message) || r.status)); }
    const put = db.prepare("INSERT OR REPLACE INTO tracks(id,title,artist,album,album_id,track_no,duration_ms,art,explicit,released) VALUES(?,?,?,?,?,?,?,?,?,?)");
    const keep = (t, album) => put.run(t.id, t.name || "", (t.artists || []).map(a => a.name).join(", "), album.name || "", album.id || "", t.track_number || 0, t.duration_ms || 0, art(album.images), t.explicit ? 1 : 0, album.release_date || "");
    if (type === "playlist") {
      const x = on ? await api("/playlists/" + id) : null;
      db.prepare("DELETE FROM playlists WHERE id=?").run(id);
      if (x) db.prepare("INSERT INTO playlists VALUES(?,?,?,?,?,?,?,?,?)").run(id, x.name || "", x.description || "", (x.owner && x.owner.display_name) || "", (x.items || x.tracks || {}).total || 0, art(x.images), 0, null, -0.5);
    } else if (type === "artist") {
      db.prepare("DELETE FROM followed WHERE id=?").run(id);
      if (on) { const a = await api("/artists/" + id); db.prepare("INSERT INTO followed VALUES(?,?,?,0)").run(id, a.name || "", art(a.images)); }
    } else if (type === "track") {
      if (on && !song(id)) { const t = await api("/tracks/" + id); keep(t, t.album || {}); }
      db.prepare("DELETE FROM playlist_tracks WHERE playlist_id=? AND track_id=?").run(LIKED, id);
      if (on) db.prepare("INSERT INTO playlist_tracks SELECT ?, COALESCE(MIN(pos), 1) - 1, ? FROM playlist_tracks WHERE playlist_id=?").run(LIKED, id, LIKED);
      db.prepare("UPDATE playlists SET total=(SELECT COUNT(*) FROM playlist_tracks WHERE playlist_id=?) WHERE id=? AND synced_at IS NOT NULL").run(LIKED, LIKED);
    } else {
      const x = on ? await api("/albums/" + id) : null;
      tx(() => {
        db.prepare("DELETE FROM albums WHERE id=?").run(id); db.prepare("DELETE FROM album_tracks WHERE album_id=?").run(id);
        if (!x) return;
        db.prepare("INSERT INTO albums VALUES(?,?,?,?,?,?,?)").run(id, x.name || "", (x.artists && x.artists[0] && x.artists[0].name) || "Unknown", x.release_date || "", x.total_tracks || 0, art(x.images), -1);
        ((x.tracks && x.tracks.items) || []).filter(t => t && validId(t.id)).forEach((t, i) => { keep(t, x); db.prepare("INSERT INTO album_tracks VALUES(?,?,?)").run(id, i, t.id); });
      });
    }
  }
  async function createPlaylist(name) {
    name = String(name || "").trim().slice(0, 100);
    if (!name) throw fail(400, "A playlist needs a name.");
    const r = await fetchImpl(API + "/me/playlists", { method: "POST", headers: { authorization: "Bearer " + await freshToken(), "content-type": "application/json" }, body: JSON.stringify({ name, public: false }), signal: AbortSignal.timeout(20000) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !validId(j.id)) throw fail(r.status === 403 ? 403 : 502, "Spotify: " + ((j.error && j.error.message) || r.status));
    db.prepare("INSERT OR REPLACE INTO playlists VALUES(?,?,?,?,?,?,?,?,?)").run(j.id, name, "", conf.name || "", 0, "", 1, new Date().toISOString(), -0.5);
    return j.id;
  }

  // Search all of Spotify. A year (1900 to 2099) narrows the songs and albums to that year: "black coffee 2021".
  async function search(q) {
    q = String(q || "").trim().slice(0, 100);
    if (!q) return { songs: [], albums: [], artists: [] };
    const year = (/(?:^|\s)((?:19|20)\d\d)(?=\s|$)/.exec(q) || [])[1];
    const rest = year ? q.replace(year, " ").replace(/\s+/g, " ").trim() : q;
    const dated = year ? `${rest} year:${year}`.trim() : q;
    const find = (query, type) => api("/search?" + new URLSearchParams({ q: query, type, limit: "10" }));
    const [main, who] = await Promise.all([find(dated, "track,album"), rest ? find(rest, "artist") : null]);
    const tracks = ((main.tracks && main.tracks.items) || []).filter(t => t && validId(t.id));
    for (const t of tracks) if (t.album && !song(t.id)) remember(t, t.album);
    return {
      songs: tracks.map(asSong),
      albums: ((main.albums && main.albums.items) || []).filter(a => a && validId(a.id)).map(asAlbum),
      artists: ((who && who.artists && who.artists.items) || []).filter(a => a && validId(a.id)).map(asArtist),
    };
  }
  // Suggestions. Spotify no longer gives apps recommendations or related artists, so similar artists come from the open
  // ListenBrainz service (MusicBrainz finds each artist's id). Only artist names are sent. Kept for a day.
  const suggestFile = path.join(dataDir, "suggest.json");
  const LB = "https://labs.api.listenbrainz.org/similar-artists/json";
  const LBALG = "session_based_days_9000_session_300_contribution_5_threshold_15_limit_50_skip_30";
  const norm = s => String(s || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  async function outside(url) {
    const r = await fetchImpl(url, { headers: { "user-agent": "JoolzJamz/1.2 (https://github.com/joolay/umbrel-apps)", accept: "application/json" }, signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw new Error(new URL(url).hostname + " answered " + r.status);
    return r.json();
  }
  async function similarTo(names) {
    const score = new Map();
    for (const name of names) {
      try {
        await new Promise(ok => setTimeout(ok, mbGap));   // MusicBrainz asks for one request a second
        const found = await outside("https://musicbrainz.org/ws/2/artist?" + new URLSearchParams({ query: 'artist:"' + name.replace(/["\\]/g, " ") + '"', fmt: "json", limit: "3" }));
        const who = (found.artists || []).find(a => norm(a.name) === norm(name));
        if (!who) continue;
        const rows = await outside(LB + "?" + new URLSearchParams({ artist_mbids: who.id, algorithm: LBALG }));
        const top = Math.max(1, ...(Array.isArray(rows) ? rows : []).map(x => +x.score || 0));
        for (const x of Array.isArray(rows) ? rows : []) if (x && x.name) score.set(x.name, (score.get(x.name) || 0) + (+x.score || 0) / top);
      } catch (e) { console.error("suggest", name, e.message); }
    }
    return [...score].sort((a, b) => b[1] - a[1]).map(x => x[0]);
  }
  async function makeSuggestions() {
    const top = await api("/me/top/artists?limit=5&time_range=medium_term").then(j => (j.items || []).map(a => a.name)).catch(() => []);
    const mine = new Map();   // how often each artist turns up in the library
    for (const r of db.prepare("SELECT artist FROM tracks WHERE id IN (SELECT track_id FROM playlist_tracks UNION SELECT track_id FROM album_tracks)").all())
      for (const n of String(r.artist || "").split(", ")) if (n) mine.set(n, (mine.get(n) || 0) + 1);
    const common = [...mine].sort((a, b) => b[1] - a[1]).map(x => x[0]);
    const follows = followedArtists().map(a => a.name);
    const seeds = (top.length ? top : follows.length ? follows : common).slice(0, 5);
    const known = new Set([...seeds, ...follows, ...common].map(norm));
    let source = "listenbrainz", names = (await similarTo(seeds)).filter(n => !known.has(norm(n)));
    // Fallback: artists already in your music that you don't follow yet.
    if (!names.length) { source = "library"; const f = new Set(follows.map(norm)); names = common.filter(n => !f.has(norm(n))); }
    const out = { at: Date.now(), source, seeds, artists: [], albums: [], songs: [], playlists: [] };
    const find = (q, type) => api("/search?" + new URLSearchParams({ q, type, limit: "10" }));
    const items = (j, key) => ((j[key] && j[key].items) || []).filter(x => x && validId(x.id));
    const by = (x, name) => (x.artists || []).some(a => norm(a.name) === norm(name));
    const myPlaylists = new Set(db.prepare("SELECT id FROM playlists").all().map(r => r.id));
    for (const name of names.slice(0, 10)) {
      if (out.artists.length >= 6) break;
      const a = items(await find(name, "artist"), "artists").find(x => norm(x.name) === norm(name));
      if (!a) continue;
      out.artists.push(asArtist(a));
      const j = await find(name, "album,track,playlist");
      const al = items(j, "albums").find(x => by(x, name) && !db.prepare("SELECT 1 FROM albums WHERE id=?").get(x.id));
      if (al) out.albums.push(asAlbum(al));
      const t = items(j, "tracks").find(x => by(x, name) && x.album && !db.prepare("SELECT 1 FROM playlist_tracks WHERE track_id=? UNION SELECT 1 FROM album_tracks WHERE track_id=?").get(x.id, x.id));
      if (t) { if (!song(t.id)) remember(t, t.album); out.songs.push(asSong(t)); }
      const pl = items(j, "playlists").find(x => !myPlaylists.has(x.id) && !out.playlists.some(p => p.id === x.id));
      if (pl) out.playlists.push({ id: pl.id, name: pl.name || "", owner: (pl.owner && pl.owner.display_name) || "", total: (pl.items || pl.tracks || {}).total || 0, art: art(pl.images) });
    }
    return out;
  }
  let suggesting = null;
  async function suggestions() {
    let kept = null; try { kept = JSON.parse(fs.readFileSync(suggestFile, "utf8")); } catch {}
    // A day for a good list; an hour when it had to fall back or came up empty.
    if (!kept || Date.now() - kept.at > (kept.source === "listenbrainz" && kept.artists.length ? 24 : 1) * 3600000) {
      if (!suggesting) suggesting = makeSuggestions().then(v => { fs.writeFileSync(suggestFile, JSON.stringify(v)); return v; }).finally(() => { suggesting = null; });
      kept = await suggesting;
    }
    return { ...kept, artists: kept.artists.map(a => ({ ...a, followed: isFollowed(a.id) ? 1 : 0 })), songs: kept.songs.map(t => ({ ...t, liked: isLiked(t.id) ? 1 : 0 })) };
  }

  const count = t => db.prepare("SELECT COUNT(*) n FROM " + t).get().n;
  const have = (link, col) => `(SELECT COUNT(DISTINCT l.track_id) FROM ${link} l WHERE l.${col}=x.id AND l.track_id IN (SELECT track_id FROM saved)) n_saved, (SELECT COUNT(DISTINCT l.track_id) FROM ${link} l WHERE l.${col}=x.id) n_songs`;
  const state = () => (ensureScan(), {
    clientId: conf.clientId || "", connected: !!conf.refresh, needsReconnect: !!conf.refresh && !SCOPES.split(" ").every(allowed), spotifyName: conf.name || "", job: { ...job },
    dl: { ...dl }, saveRoot: saveRoot(),
    savedScanAt,
    stats: { playlists: count("playlists") - (db.prepare("SELECT 1 FROM playlists WHERE id=?").get(LIKED) ? 1 : 0), albums: count("albums"), tracks: db.prepare("SELECT COUNT(*) n FROM (SELECT track_id FROM playlist_tracks UNION SELECT track_id FROM album_tracks)").get().n },
    playlists: db.prepare(`SELECT x.*, ${have("playlist_tracks", "playlist_id")} FROM playlists x ORDER BY x.pos`).all(),
    albums: db.prepare(`SELECT x.*, ${have("album_tracks", "album_id")} FROM albums x ORDER BY x.pos`).all(),
  });
  return {
    suggestions, isLiked, defaultSaveAudio, albumPage, artistPage, home, followedArtists, findArtists, setLiked, createPlaylist, manage, albumTracks, songs, song, coverFile, search, saveSong, startSave, cancelSave, savedZip, scanSaved, savedList, deleteSaved, setSaveRoot, fetchLyrics, addToPlaylist, removeFromPlaylist, deletePlaylist, editPlaylist, freshToken, play, setClientId, authUrl, finishAuth, disconnect, start, state, tracksOf, validId, libraryArtists, libraryAlbums, librarySongs, isSaved, savedInPlaylists };
};
