// Spotify connection and library sync: metadata, artwork and playlist contents only. Spotify's Web API has no way to download audio.
// Written for the February 2026 Development Mode API (/playlists/{id}/items, entries under `item`, contents only for playlists you own or help edit).
"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { DatabaseSync } = require("node:sqlite");

const API = "https://api.spotify.com/v1", AUTH = "https://accounts.spotify.com";
const SCOPES = "playlist-read-private playlist-read-collaborative playlist-modify-public playlist-modify-private user-library-read streaming user-read-email user-read-private user-read-playback-state user-modify-playback-state";
const ART_HOSTS = /(^|\.)(scdn\.co|spotifycdn\.com)$/;
const safeName = s => String(s || "").replace(/[\u0000-\u001f<>:"/\\|?*]/g, "_").replace(/^\.+/, "_").trim().slice(0, 80) || "Unknown";
const validId = s => typeof s === "string" && /^[A-Za-z0-9]{1,40}$/.test(s);

module.exports = function makeLibrary({ dataDir, libraryDir, fetchImpl = fetch }) {
  fs.mkdirSync(libraryDir, { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, "spotify-sync.db"));
  db.exec(`
    CREATE TABLE IF NOT EXISTS playlists(id TEXT PRIMARY KEY, name TEXT, description TEXT, owner TEXT, total INTEGER, art TEXT, readable INTEGER, synced_at TEXT, pos INTEGER);
    CREATE TABLE IF NOT EXISTS albums(id TEXT PRIMARY KEY, name TEXT, artist TEXT, released TEXT, total INTEGER, art TEXT, pos INTEGER);
    CREATE TABLE IF NOT EXISTS tracks(id TEXT PRIMARY KEY, title TEXT, artist TEXT, album TEXT, album_id TEXT, track_no INTEGER, duration_ms INTEGER, art TEXT);
    CREATE TABLE IF NOT EXISTS playlist_tracks(playlist_id TEXT, pos INTEGER, track_id TEXT, PRIMARY KEY(playlist_id, pos));`);

  const confFile = path.join(dataDir, "spotify.json");
  let conf = {}; try { conf = JSON.parse(fs.readFileSync(confFile, "utf8")); } catch {}
  const saveConf = () => { fs.writeFileSync(confFile + ".tmp", JSON.stringify(conf), { mode: 0o600 }); fs.renameSync(confFile + ".tmp", confFile); };

  const fail = (status, message) => Object.assign(new Error(message), { status });
  const pending = new Map();   // state -> { verifier, redirect, at }
  const job = { running: false, label: "", done: 0, total: 0, errors: 0, finishedAt: "", message: "" };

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
    conf.access = j.access_token; conf.until = Date.now() + (j.expires_in - 60) * 1000; if (j.refresh_token) conf.refresh = j.refresh_token;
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
    if (!/^[A-Za-z0-9]{1,80}$/.test(device || "") || !["playlist", "album"].includes(type) || !validId(id) || (track && !validId(track))) throw fail(400, "Nothing to play.");
    const r = await fetchImpl(API + "/me/player/play?device_id=" + device, { method: "PUT", headers: { authorization: "Bearer " + await freshToken(), "content-type": "application/json" }, body: JSON.stringify({ context_uri: `spotify:${type}:${id}`, ...(track ? { offset: { uri: "spotify:track:" + track } } : {}) }), signal: AbortSignal.timeout(20000) });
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
  async function pages(url) {
    const out = [];
    while (url) {
      if (url.startsWith("http") && !url.startsWith(API + "/")) break;   // the token only ever goes to Spotify
      const j = await api(url); out.push(...(j.items || [])); url = j.next;
    }
    return out;
  }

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

  // The lists of playlists and saved albums (no playlist contents).
  async function refreshLists() {
    const me = await api("/me");
    const lists = (await pages("/me/playlists?limit=50")).filter(p => p && validId(p.id));
    const albums = (await pages("/me/albums?limit=50")).map(x => x && x.album).filter(a => a && validId(a.id));
    const seen = new Map(db.prepare("SELECT id, synced_at FROM playlists").all().map(r => [r.id, r.synced_at]));
    tx(() => {
      db.exec("DELETE FROM playlists; DELETE FROM albums;");
      const p = db.prepare("INSERT OR REPLACE INTO playlists VALUES(?,?,?,?,?,?,?,?,?)");
      lists.forEach((l, i) => p.run(l.id, l.name || "", l.description || "", (l.owner && l.owner.display_name) || "", (l.items || l.tracks || {}).total || 0, art(l.images), (l.owner && l.owner.id === me.id) || l.collaborative ? 1 : 0, seen.get(l.id) || null, i));
      const a = db.prepare("INSERT OR REPLACE INTO albums VALUES(?,?,?,?,?,?,?)");
      albums.forEach((x, i) => a.run(x.id, x.name || "", (x.artists && x.artists[0] && x.artists[0].name) || "Unknown", x.release_date || "", x.total_tracks || (x.tracks && x.tracks.total) || 0, art(x.images), i));
    });
    for (const x of albums) await saveArt(art(x.images), albumFile(x.artists && x.artists[0] && x.artists[0].name, x.name)).catch(() => job.errors++);
  }

  async function syncPlaylist(id) {
    const pl = db.prepare("SELECT * FROM playlists WHERE id=?").get(id);
    if (!pl || !pl.readable) return;
    const items = (await pages(`/playlists/${id}/items?limit=50`)).map(x => x && (x.item || x.track)).filter(t => t && validId(t.id) && t.album);
    tx(() => {
      db.prepare("DELETE FROM playlist_tracks WHERE playlist_id=?").run(id);
      const t = db.prepare("INSERT OR REPLACE INTO tracks VALUES(?,?,?,?,?,?,?,?)"), l = db.prepare("INSERT INTO playlist_tracks VALUES(?,?,?)");
      items.forEach((x, i) => {
        t.run(x.id, x.name || "", (x.artists || []).map(a => a.name).join(", "), x.album.name || "", x.album.id || "", x.track_number || 0, x.duration_ms || 0, art(x.album.images));
        l.run(id, i, x.id);
      });
      db.prepare("UPDATE playlists SET synced_at=?, total=? WHERE id=?").run(new Date().toISOString(), items.length, id);
    });
    for (const x of items) await saveArt(art(x.album.images), albumFile(x.artists && x.artists[0] && x.artists[0].name, x.album.name)).catch(() => job.errors++);
    const dir = path.join(libraryDir, "Playlists"); fs.mkdirSync(dir, { recursive: true });
    await saveArt(pl.art, path.join(dir, id + ".jpg")).catch(() => job.errors++);
    fs.writeFileSync(path.join(dir, `${safeName(pl.name)} (${id}).json`), JSON.stringify({ name: pl.name, owner: pl.owner, syncedAt: new Date().toISOString(), tracks: tracksOf(id) }, null, 2));
  }

  // One background job at a time: "lists" refreshes the lists, "all" also syncs every readable playlist, an id syncs that one.
  function start(what) {
    if (job.running) throw fail(409, "A sync is already running.");
    if (!conf.refresh) throw fail(409, "Spotify isn't connected.");
    Object.assign(job, { running: true, label: "Reading your library", done: 0, total: 0, errors: 0, message: "" });
    return (async () => {
      try {
        if (what === "lists" || what === "all") await refreshLists();
        const ids = what === "all" ? db.prepare("SELECT id FROM playlists WHERE readable=1 ORDER BY pos").all().map(r => r.id) : what === "lists" ? [] : [what];
        job.total = ids.length;
        for (const id of ids) {
          job.label = (db.prepare("SELECT name FROM playlists WHERE id=?").get(id) || {}).name || "Playlist";
          try { await syncPlaylist(id); } catch (e) { job.errors++; job.message = e.message; console.error("sync", id, e.message); }
          job.done++;
        }
      } catch (e) { job.errors++; job.message = e.message; console.error("sync:", e.message); }
      job.running = false; job.finishedAt = new Date().toISOString();
    })();
  }

  // One song straight into the library (from Search), saved the same way as playlist songs. Adding a song this way asks for no new Spotify permissions.
  async function syncTrack(id) {
    if (!validId(id)) throw fail(400, "That song id is not right.");
    const t = await api("/tracks/" + id);
    if (!t || !validId(t.id) || !t.album) throw fail(502, "Spotify did not know that song.");
    tx(() => db.prepare("INSERT OR REPLACE INTO tracks VALUES(?,?,?,?,?,?,?,?)").run(t.id, t.name || "", (t.artists || []).map(a => a.name).join(", "), t.album.name || "", t.album.id || "", t.track_number || 0, t.duration_ms || 0, art(t.album.images)));
    await saveArt(art(t.album.images), albumFile(t.artists && t.artists[0] && t.artists[0].name, t.album.name)).catch(() => job.errors++);
    return { id: t.id, title: t.name || "", artist: (t.artists || []).map(a => a.name).join(", "), album: t.album.name || "" };
  }

  // Search: the saved library (SQLite) and all of Spotify, side by side.
  const like = q => "%" + String(q || "").replace(/[\\%_]/g, c => "\\" + c) + "%";
  function searchLocal(q) {
    const p = like(q);
    return {
      tracks: db.prepare("SELECT * FROM tracks WHERE title LIKE ? ESCAPE '\\' OR artist LIKE ? ESCAPE '\\' OR album LIKE ? ESCAPE '\\' ORDER BY artist, album, track_no LIMIT 50").all(p, p, p),
      playlists: db.prepare("SELECT * FROM playlists WHERE name LIKE ? ESCAPE '\\' ORDER BY pos LIMIT 10").all(p),
      albums: db.prepare("SELECT * FROM albums WHERE name LIKE ? ESCAPE '\\' OR artist LIKE ? ESCAPE '\\' ORDER BY pos LIMIT 10").all(p, p),
    };
  }
  async function searchSpotify(q) {
    const j = await api("/search?type=track&limit=20&q=" + encodeURIComponent(String(q || "").slice(0, 200)));
    return ((j.tracks && j.tracks.items) || []).filter(t => t && validId(t.id) && t.album).map(t => ({ id: t.id, title: t.name || "", artist: (t.artists || []).map(a => a.name).join(", "), album: t.album.name || "", duration_ms: t.duration_ms || 0, art: art(t.album.images) }));
  }

  // Adding and removing songs in a playlist on Spotify itself (playlists you own or help edit), then re-reading it here.
  // Editing needs the playlist-modify scopes; a connection made before them returns 403, so point the person back to Settings.
  async function changePlaylist(method, playlist, bodyObj) {
    const r = await fetchImpl(API + "/playlists/" + playlist + "/tracks", { method, headers: { authorization: "Bearer " + await freshToken(), "content-type": "application/json" }, body: JSON.stringify(bodyObj), signal: AbortSignal.timeout(20000) });
    if (r.ok) return;
    const j = await r.json().catch(() => ({}));
    throw fail(r.status === 403 ? 403 : 502, r.status === 403 ? "Spotify refused. Disconnect and connect Spotify again (Settings) to allow editing your playlists." : "Spotify: " + ((j.error && j.error.message) || r.status));
  }
  async function addToPlaylist(playlist, track) {
    if (!validId(playlist) || !validId(track)) throw fail(400, "Pick a playlist and a song first.");
    await changePlaylist("POST", playlist, { uris: ["spotify:track:" + track] });
    await syncPlaylist(playlist).catch(() => {});
  }
  async function removeFromPlaylist(playlist, track) {
    if (!validId(playlist) || !validId(track)) throw fail(400, "Pick a playlist and a song first.");
    const songs = (await pages(`/playlists/${playlist}/items?limit=50`)).map(x => x && x.item).filter(t => t && validId(t.id));
    const pos = songs.findIndex(t => t.id === track);
    if (pos < 0) throw fail(404, "That song is not in the playlist. Sync the playlist, then try again.");
    await changePlaylist("DELETE", playlist, { tracks: [{ uri: "spotify:track:" + track, positions: [pos] }] });
    await syncPlaylist(playlist).catch(() => {});
  }

  const tracksOf = id => db.prepare("SELECT t.id, t.title, t.artist, t.album, t.duration_ms, t.art FROM playlist_tracks l JOIN tracks t ON t.id=l.track_id WHERE l.playlist_id=? ORDER BY l.pos").all(id);
  const count = t => db.prepare("SELECT COUNT(*) n FROM " + t).get().n;
  const state = () => ({
    clientId: conf.clientId || "", connected: !!conf.refresh, spotifyName: conf.name || "", job: { ...job },
    stats: { playlists: count("playlists"), albums: count("albums"), tracks: count("tracks") },
    playlists: db.prepare("SELECT * FROM playlists ORDER BY pos").all(),
    albums: db.prepare("SELECT * FROM albums ORDER BY pos").all(),
  });
  return { freshToken, play, setClientId, authUrl, finishAuth, disconnect, start, state, tracksOf, validId, syncTrack, searchLocal, searchSpotify, addToPlaylist, removeFromPlaylist };
};
