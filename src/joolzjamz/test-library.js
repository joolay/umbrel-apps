"use strict";
const assert = require("assert"), fs = require("fs"), os = require("os"), path = require("path");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ss-"));
const json = j => ({ ok: true, status: 200, headers: new Map(), json: async () => j, arrayBuffer: async () => new ArrayBuffer(3) });
const img = [{ url: "https://i.scdn.co/image/a" }];
const played = [], libraryCalls = [], searched = [];
const edits = [];   // playlist changes made on Spotify: [method, body]
const fake = async (url, o) => {
  if (url.includes("/me/player/play")) { played.push(JSON.parse(o.body)); return json({}); }
  if (url.includes("/me/following")) return json({ artists: { items: [{ id: "ar2", name: "B", images: img }], next: null } });
  if (url.includes("/me/player/recently-played")) return json({ items: [{ track: { id: "t1", name: "Song", artists: [{ name: "AC/DC" }], album: { id: "al2", name: "LP" } } }, { track: { id: "t1", name: "Song" } }] });
  if (url.includes("/me/top/tracks")) return json({ items: [{ id: "l1", name: "Liked l1", artists: [{ name: "B" }], album: { id: "al3", name: "Faves" } }] });
  if (url.includes("/me/top/artists")) return json({ items: [{ id: "ar1", name: "AC/DC", images: img }] });
  if (url.includes("/me/library?uris=spotify%3Atrack") || url.includes("/me/library?uris=spotify%3Aartist")) { libraryCalls.push([o.method, decodeURIComponent(url.split("uris=")[1])]); return json({}); }
  if (url.endsWith("/me/playlists") && o && o.method === "POST") return json({ id: "new1" });
  if (url.includes("/artists/ar1/albums")) return url.includes("offset=10") ? json({ items: [{ id: "al9", name: "Newer", album_type: "single", release_date: "2024-05-01", artists: [{ name: "AC/DC" }], images: img }], next: null })
    : json({ items: [{ id: "al8", name: "Older", album_type: "album", release_date: "1980-07-25", total_tracks: 2, artists: [{ name: "AC/DC" }], images: img }], next: "https://api.spotify.com/v1/artists/ar1/albums?offset=10&limit=10" });
  if (url.includes("/albums/al8") && !url.includes("/me/")) return json({ id: "al8", name: "Older", album_type: "album", release_date: "1980-07-25", artists: [{ name: "AC/DC" }], images: img, tracks: { items: [{ id: "n1", name: "Bells", artists: [{ name: "AC/DC" }], track_number: 1 }, { id: "n2", name: "Thrill", artists: [{ name: "AC/DC" }], track_number: 2 }], next: null } });
  if (url.includes("/search?")) { const u = new URL(url); searched.push([u.searchParams.get("q"), u.searchParams.get("type")]); return json({ artists: { items: [{ id: "ar1", name: "AC/DC" }] }, albums: { items: [] }, tracks: { items: [{ id: "s1", name: "Found", artists: [{ name: "AC/DC" }], album: { id: "al8", name: "Older", release_date: "1980-07-25" } }] } }); }
  if (url.includes("/artists/ar1")) return json({ id: "ar1", name: "AC/DC", images: img });
  if (url.includes("/api/token")) return json({ access_token: "a", refresh_token: "r", expires_in: 3600, scope: "playlist-read-private user-follow-read" });
  if (url.includes("/image/")) return json({});
  if (url.endsWith("/me")) return json({ id: "me", display_name: "Z" });
  if (url.includes("/me/playlists")) return json({ items: [{ id: "p1", name: "Mine", owner: { id: "me" }, items: { total: 1 }, images: img }, { id: "p2", name: "Theirs", owner: { id: "x" }, images: img }] });
  if (url.includes("/me/tracks")) return json({ total: 2, items: ["l1", "l2"].map(id => ({ track: { id, name: "Liked " + id, artists: [{ name: "B", id: "ar2" }], album: { id: "al3", name: "Faves", images: img }, duration_ms: 1000 } })) });
  if (url.includes("/me/albums")) return json({ items: [{ album: { id: "al1", name: "../..", artists: [{ name: ".." }], total_tracks: 2, images: img, tracks: { items: [{ id: "t2", name: "Deep cut", artists: [{ name: "B", id: "ar2" }] }] } } }] });
  if (url.endsWith("/playlists/p1/items") && o && o.method) { edits.push([o.method, JSON.parse(o.body)]); return json({ snapshot_id: "s" }); }
  if (url.includes("/playlists/p1/items")) return json({ items: [{ item: { id: "t1", name: "Song", explicit: true, artists: [{ name: "AC/DC", id: "ar1" }], album: { id: "al2", name: "LP", images: img }, duration_ms: 1000 } }, { item: null }] });
  if (url.endsWith("/me/library?uris=spotify%3Aplaylist%3Ap1")) { edits.push([o.method, "unfollow"]); return json({}); }
  if (url.endsWith("/playlists/p1") && o && o.method === "PUT") { edits.push(["PUT", JSON.parse(o.body)]); return json({}); }
  throw new Error("unexpected " + url);
};
(async () => {
  // The save test writes the "music" itself: no network, no ffmpeg, but the same paths and job rules.
  const saved = [], zipped = [];
  const fakeSave = async (t, format, rate, outFile, onPct) => { saved.push([t.id, format, rate, outFile]); if (onPct) onPct(57); fs.writeFileSync(outFile + "." + format, "audio"); };
  const db2 = new (require("node:sqlite").DatabaseSync)(path.join(dir, "joolzjamz.db"));   // a second connection, to peek at the rows
  const lyr = [];   // lyrics calls seen (Spotify's color-lyrics API)
  const fake2 = async (url, o) => {
    if (url.includes("color-lyrics")) { lyr.push([url, o && o.headers && o.headers.authorization]); return json({ lyrics: { lines: [{ startTimeMs: 0, words: "la la la" }, { startTimeMs: 4200, words: "second line" }] } }); }
    return fake(url, o);
  };
  const lib = require("./library")({ dataDir: dir, libraryDir: path.join(dir, "lib"), fetchImpl: fake2, saveAudio: fakeSave, zipFiles: async (files, zip) => { zipped.push(files); fs.writeFileSync(zip, "zip"); } });
  lib.setClientId("a".repeat(32));
  const state = new URL(lib.authUrl("https://x/auth/spotify/callback")).searchParams.get("state");
  await assert.rejects(lib.finishAuth("c", "wrong"));
  await lib.finishAuth("c", state);
  await lib.start("lists");   // a first refresh also reads playlists never read yet, not only their names
  assert.strictEqual(lib.tracksOf("p1")[0].title, "Song");
  await lib.start("all");
  const s = lib.state();
  assert.deepStrictEqual(s.stats, { playlists: 2, albums: 1, tracks: 4 });   // Liked Songs is not counted as a playlist
  assert.deepStrictEqual(lib.songs().map(t => t.title), ["Deep cut", "Liked l1", "Liked l2", "Song"]);
  assert.strictEqual(lib.songs().find(t => t.id === "t1").explicit, 1);   // explicit badge
  assert.strictEqual(lib.albumTracks("al1")[0].id, "t2");
  assert(fs.existsSync(lib.coverFile(lib.song("t1"))));
  assert.strictEqual(s.job.errors, 0, s.job.message);
  assert.deepStrictEqual(s.playlists.map(p => [p.id, p.readable]), [["liked", 1], ["p1", 1], ["p2", 0]]);   // Liked Songs comes first
  assert.strictEqual(s.playlists[0].total, 2);
  assert.strictEqual(s.job.pct, 100);
  assert.strictEqual(s.needsReconnect, true, "an older connection is asked to connect again");
  assert.deepStrictEqual(lib.followedArtists().map(a => a.name), ["B"]);
  const h = await lib.home("nonsense");
  assert(h.range === "short_term" && h.recent.length === 1 && h.tracks[0].liked === 1 && h.artists[0].followed === 0 && !h.error);
  await lib.setLiked("track", "t1", true);
  assert.deepStrictEqual(lib.tracksOf("liked").map(x => [x.id, x.liked]), [["t1", 1], ["l1", 1], ["l2", 1]]);
  await lib.setLiked("track", "t1", false);
  await lib.setLiked("artist", "ar1", true);
  assert.strictEqual(lib.followedArtists().length, 2);
  await lib.setLiked("artist", "ar1", false);
  assert.deepStrictEqual(libraryCalls.slice(0, 2), [["PUT", "spotify:track:t1"], ["DELETE", "spotify:track:t1"]]);
  await assert.rejects(lib.setLiked("show", "t1", true), /Nothing to save/);
  await assert.rejects(lib.setLiked("playlist", "p1", false), /your own playlist/);
  await assert.rejects(lib.setLiked("playlist", "liked", false), /Nothing to save/);
  assert.strictEqual(await lib.createPlaylist(" Fresh "), "new1");
  assert.strictEqual(lib.state().playlists[1].name, "Fresh");
  assert.deepStrictEqual(lib.tracksOf("liked").map(t => t.id), ["l1", "l2"]);
  assert.strictEqual(lib.tracksOf("p1")[0].title, "Song");
  assert(fs.existsSync(path.join(dir, "lib", "Music", "AC_DC", "LP", "cover.jpg")));
  assert(fs.existsSync(path.join(dir, "lib", "Playlists", "Mine (p1).json")));
  assert(!fs.existsSync(path.join(dir, "cover.jpg")), "names must not escape the library");
  await lib.play({ device: "abc123", type: "playlist", id: "p1", track: "t1" });
  assert.deepStrictEqual(played[0], { context_uri: "spotify:playlist:p1", offset: { uri: "spotify:track:t1" } });
  await assert.rejects(lib.play({ device: "a&b", type: "playlist", id: "p1" }));
  await lib.play({ device: "abc123", type: "track", id: "t1" });
  assert.deepStrictEqual(played[1], { uris: ["spotify:track:t1"] });
  await lib.play({ device: "abc123", type: "playlist", id: "liked", track: "l2" });
  assert.deepStrictEqual(played[2], { uris: ["spotify:track:l2"] });
  await assert.rejects(lib.deletePlaylist("liked"), /Liked Songs/);
  await assert.rejects(lib.addToPlaylist("liked", "t1"), /Liked Songs/);
  // Saving songs: one song to the Umbrel folder, a playlist to the device (zipped), then re-saving skips what is already there.
  await assert.throws(() => lib.startSave("track", "nope", "mp3", 192, "umbrel"), /Sync first/);
  await assert.throws(() => lib.startSave("track", "t1", "mp3", 123, "umbrel"), /format/);
  await assert.throws(() => lib.startSave("track", "t1", "flac", 192, "umbrel"), /format/);   // only mp3 and m4a
  lib.startSave("track", "t1", "mp3", 192, "umbrel");
  await new Promise(ok => setTimeout(ok, 50));
  assert(saved.length === 1 && saved[0][1] === "mp3" && saved[0][2] === 192);
  assert(fs.existsSync(path.join(dir, "lib", "Saved", "AC_DC", "LP", "00 - Song.mp3")));
  assert(!lib.state().dl.running && lib.state().dl.files === 1);
  lib.startSave("playlist", "p1", "m4a", 192, "device");
  await new Promise(ok => setTimeout(ok, 50));
  assert(zipped.length === 1 && zipped[0].length === 1, "only the new song is zipped");
  const key = lib.state().dl.key;
  assert(lib.state().dl.ready && lib.savedZip(key).endsWith("saved-songs.zip"));
  assert.strictEqual(lib.state().dl.items.length, 1, "each song has its own progress row");
  assert.throws(() => lib.savedZip("wrong key"), /Nothing to save/);
  assert.throws(() => lib.cancelSave(), /No save is running/);
  lib.startSave("track", "t1", "m4a", 192, "device");   // one song to the device: the file itself, no zip wrapper
  await new Promise(ok => setTimeout(ok, 50));
  assert(lib.state().dl.ready && lib.savedZip(lib.state().dl.key).endsWith(".m4a"), "a single song arrives as its own file");
  // Playlist editing: add a song on Spotify, remove the first copy of another, then the local list follows.
  await lib.addToPlaylist("p1", "t2");
  assert.deepStrictEqual(edits[0], ["POST", { uris: ["spotify:track:t2"] }]);
  await lib.removeFromPlaylist("p1", "t1");
  assert.deepStrictEqual(edits[1], ["DELETE", { items: [{ uri: "spotify:track:t1" }] }]);
  await assert.rejects(lib.removeFromPlaylist("p1", "nope"), /not in the playlist/);
  // Playlist delete and rename: on Spotify, then the local rows follow.
  await lib.editPlaylist("p1", "Mine 2", "notes");
  assert.deepStrictEqual(edits[edits.length - 1], ["PUT", { name: "Mine 2", description: "notes" }]);
  assert.strictEqual(db2.prepare("SELECT name, description FROM playlists WHERE id=?").get("p1").name, "Mine 2");
  await lib.deletePlaylist("p1");
  assert.deepStrictEqual(edits[edits.length - 1], ["DELETE", "unfollow"]);
  assert(!lib.state().playlists.some(x => x.id === "p1") && lib.tracksOf("p1").length === 0, "local rows follow");
  assert(!fs.existsSync(path.join(dir, "lib", "Playlists", "Mine 2 (p1).json")), "the playlist file goes too");
  await assert.rejects(lib.editPlaylist("p1", "", ""), /needs a name/);
  // The Saved folder is watched: files other apps drop in are adopted, deletions are followed.
  const outside = path.join(dir, "lib", "Saved", "New Artist", "New Album", "05 - Outside Song.mp3");
  fs.mkdirSync(path.dirname(outside), { recursive: true }); fs.writeFileSync(outside, "audio");   // another app's change
  lib.scanSaved();   // the first scan already ran with the first state() call
  const list = lib.savedList();
  assert(list.some(f => f.path.endsWith("05 - Outside Song.mp3") && f.artist === "New Artist" && f.album === "New Album"), "an outside file is adopted");
  assert(list.some(f => f.path.endsWith("00 - Song.m4a") && f.track_id === "t1"), "saved files are listed with their track");
  fs.rmSync(path.join(dir, "lib", "Saved", "AC_DC"), { recursive: true });   // another app removes a folder
  lib.scanSaved();
  assert(!lib.savedList().some(f => f.artist === "AC_DC"), "removed files are forgotten");
  lib.deleteSaved(path.join("New Artist", "New Album", "05 - Outside Song.mp3"));
  assert(!fs.existsSync(outside) && lib.savedList().length === 0);
  assert.throws(() => lib.deleteSaved("../cover.jpg"), /not in the Music folder/);   // no escape from the Saved folder
  // Lyrics: fetchLyrics reads through fetchImpl; the save pipeline embeds + writes the .lrc side file.
  fs.mkdirSync(path.join(dir, "d3"), { recursive: true });
  const lib3 = require("./library")({ dataDir: path.join(dir, "d3"), libraryDir: path.join(dir, "l3"), fetchImpl: fake2 });
  lib3.setClientId("b".repeat(32));
  const st3 = new URL(lib3.authUrl("https://x/cb")).searchParams.get("state");
  await lib3.finishAuth("c", st3);
  const l3 = await lib3.fetchLyrics({ id: "t1" });
  assert.strictEqual(l3, "[00:00.00]la la la\n[00:04.20]second line", l3);
  assert(lyr.some(u => u[0].includes("color-lyrics/v2/track/t1") && u[1] === "Bearer a"), "lyrics come from Spotify, with its token");
  assert.strictEqual(await lib3.fetchLyrics({}), "", "no id: no lyrics, no error");
  // The server builds the library without injections: the real savers must be reachable (a crash here broke 1.2.0).
  fs.mkdirSync(path.join(dir, "d2"), { recursive: true });
  require("./library")({ dataDir: path.join(dir, "d2"), libraryDir: path.join(dir, "l2"), fetchImpl: fake });
  // The Music folder can live anywhere the app reaches: songs, the watcher and deletes follow it.
  const music = path.join(dir, "music-folder");
  lib.setSaveRoot(music);
  assert.strictEqual(lib.state().saveRoot, music);
  lib.startSave("track", "t2", "mp3", 192, "umbrel");
  await new Promise(ok => setTimeout(ok, 50));
  assert(fs.existsSync(path.join(music, ...lib.savedList()[0].path.split("/"))), "saves go to the chosen folder");
  assert(lib.savedList()[0].path.indexOf("Deep cut") >= 0, "the watcher follows the folder");
  lib.deleteSaved(lib.savedList()[0].path);
  assert(lib.savedList().length === 0, "deletes follow the folder too");
  assert.throws(() => lib.setSaveRoot("not/absolute"), /folder picker/);
  // An artist's releases (all pages, newest first) and one album's songs, without them joining the library.
  const ap = await lib.artistPage("ar1");
  assert.deepStrictEqual(ap.albums.map(a => [a.id, a.group]), [["al9", "single"], ["al8", "album"]]);
  const before = lib.songs().length, tracksBefore = lib.state().stats.tracks;
  const al = await lib.albumPage("al8");
  assert.deepStrictEqual(al.tracks.map(t => [t.id, t.released]), [["n1", "1980-07-25"], ["n2", "1980-07-25"]]);
  assert(al.album.name === "Older" && lib.songs().length === before && lib.state().stats.tracks === tracksBefore, "browsing adds nothing to the library");
  assert.strictEqual((await lib.albumPage("al1")).tracks[0].id, "t2", "a saved album comes from the library");
  lib.startSave("album", "al8", "mp3", 192, "umbrel");
  await new Promise(ok => setTimeout(ok, 80));
  assert.strictEqual(lib.savedList().filter(f => f.album === "Older").length, 2, "an album outside the library can be saved");
  // Search by artist and year.
  const found = await lib.search("ac/dc 1980");
  assert.deepStrictEqual(searched, [["ac/dc year:1980", "track,album"], ["ac/dc", "artist"]]);
  assert(found.songs[0].released === "1980-07-25" && found.artists[0].id === "ar1");
  lib.startSave("track", "s1", "mp3", 192, "umbrel");   // a search result can be saved too
  await new Promise(ok => setTimeout(ok, 50));
  fs.rmSync(dir, { recursive: true, force: true });
  console.log("library tests passed");
})().catch(e => { console.error(e); process.exit(1); });
