"use strict";
const assert = require("assert"), fs = require("fs"), os = require("os"), path = require("path");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ss-"));
const json = j => ({ ok: true, status: 200, headers: new Map(), json: async () => j, arrayBuffer: async () => new ArrayBuffer(3) });
const img = [{ url: "https://i.scdn.co/image/a" }];
const played = [];
const changes = [];   // playlist edits: [method, body]
const fake = async (url, o) => {
  if (url.includes("/me/player/play")) { played.push(JSON.parse(o.body)); return json({}); }
  if (url.includes("/api/token")) return json({ access_token: "a", refresh_token: "r", expires_in: 3600 });
  if (url.includes("/image/")) return json({});
  if (url.endsWith("/me")) return json({ id: "me", display_name: "Z" });
  if (url.includes("/me/playlists")) return json({ items: [{ id: "p1", name: "Mine", owner: { id: "me" }, items: { total: 1 }, images: img }, { id: "p2", name: "Theirs", owner: { id: "x" }, images: img }] });
  if (url.includes("/me/albums")) return json({ items: [{ album: { id: "al1", name: "../..", artists: [{ name: ".." }], total_tracks: 2, images: img } }] });
  if (url.includes("/playlists/p1/items")) return json({ items: [{ item: { id: "t1", name: "Song", artists: [{ name: "AC/DC" }], album: { id: "al2", name: "LP", images: img }, duration_ms: 1000 } }, { item: null }] });
  if (url.includes("/search?")) return json({ tracks: { items: [{ id: "t5", name: "Found Song", artists: [{ name: "X" }], album: { id: "al5", name: "EP", images: img }, duration_ms: 2000 }] } });
  if (url.endsWith("/tracks/t5")) return json({ id: "t5", name: "Found Song", artists: [{ name: "X" }], album: { id: "al5", name: "EP", images: img }, duration_ms: 2000 });
  if (url.endsWith("/playlists/p1/tracks")) { changes.push([o.method, JSON.parse(o.body)]); return json({ snapshot_id: "s" }); }
  throw new Error("unexpected " + url);
};
(async () => {
  const lib = require("./library")({ dataDir: dir, libraryDir: path.join(dir, "lib"), fetchImpl: fake });
  lib.setClientId("a".repeat(32));
  const state = new URL(lib.authUrl("https://x/auth/spotify/callback")).searchParams.get("state");
  await assert.rejects(lib.finishAuth("c", "wrong"));
  await lib.finishAuth("c", state);
  await lib.start("all");
  const s = lib.state();
  assert.deepStrictEqual(s.stats, { playlists: 2, albums: 1, tracks: 1 });
  assert.strictEqual(s.job.errors, 0, s.job.message);
  assert.deepStrictEqual(s.playlists.map(p => p.readable), [1, 0]);
  assert.strictEqual(lib.tracksOf("p1")[0].title, "Song");
  assert(fs.existsSync(path.join(dir, "lib", "Music", "AC_DC", "LP", "cover.jpg")));
  assert(fs.existsSync(path.join(dir, "lib", "Playlists", "Mine (p1).json")));
  assert(!fs.existsSync(path.join(dir, "cover.jpg")), "names must not escape the library");
  await lib.play({ device: "abc123", type: "playlist", id: "p1", track: "t1" });
  assert.deepStrictEqual(played[0], { context_uri: "spotify:playlist:p1", offset: { uri: "spotify:track:t1" } });
  await assert.rejects(lib.play({ device: "a&b", type: "playlist", id: "p1" }));
  // One song from search, into the library on its own.
  assert.deepStrictEqual(await lib.syncTrack("t5"), { id: "t5", title: "Found Song", artist: "X", album: "EP" });
  assert(lib.state().stats.tracks === 2);
  assert(lib.searchLocal("found").tracks.some(t => t.id === "t5"));
  assert.strictEqual((await lib.searchSpotify("found")).length, 1);
  assert(fs.existsSync(path.join(dir, "lib", "Music", "X", "EP", "cover.jpg")));
  await assert.rejects(lib.syncTrack("bad id!"));
  // Playlist editing on Spotify, then re-read here.
  await lib.addToPlaylist("p1", "t5");
  assert.deepStrictEqual(changes[0], ["POST", { uris: ["spotify:track:t5"] }]);
  await lib.removeFromPlaylist("p1", "t1");   // first copy of the song, position 0
  assert.deepStrictEqual(changes[1], ["DELETE", { tracks: [{ uri: "spotify:track:t1", positions: [0] }] }]);
  await assert.rejects(lib.addToPlaylist("p1", "bad id!"));
  fs.rmSync(dir, { recursive: true, force: true });
  console.log("library tests passed");
})().catch(e => { console.error(e); process.exit(1); });
