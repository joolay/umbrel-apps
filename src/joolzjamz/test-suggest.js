"use strict";
// Suggestions and playlist hearts: every outside call is faked.
const assert = require("assert"), fs = require("fs"), os = require("os"), path = require("path");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sg-"));
const json = j => ({ ok: true, status: 200, headers: new Map(), json: async () => j });
const sent = [];
let lbDown = false;
const fake = async (url, o) => {
  if (url.includes("/api/token")) return json({ access_token: "a", refresh_token: "r", expires_in: 3600, scope: "" });
  if (url.endsWith("/me")) return json({ id: "me", display_name: "Z" });
  if (url.includes("/me/top/artists")) return json({ items: [{ id: "ar1", name: "Seed" }] });
  if (url.startsWith("https://musicbrainz.org/")) { sent.push(url); assert(o.headers["user-agent"]); assert(!o.headers.authorization, "no Spotify token outside Spotify"); return json({ artists: [{ id: "mb1", name: "Seed" }] }); }
  if (url.startsWith("https://labs.api.listenbrainz.org/")) { sent.push(url); assert(!o.headers.authorization); if (lbDown) return { ok: false, status: 503 }; return json([{ name: "Seed", score: 9 }, { name: "Névé", score: 8 }]); }
  if (url.includes("/search?")) {
    const type = new URL(url).searchParams.get("type");
    if (type === "artist") return json({ artists: { items: [{ id: "ar9", name: "Neve" }] } });
    return json({ albums: { items: [{ id: "al9", name: "LP", artists: [{ name: "Neve" }] }] }, tracks: { items: [{ id: "t9", name: "One", artists: [{ name: "Neve" }], album: { id: "al9", name: "LP" } }] }, playlists: { items: [null, { id: "pl9", name: "Mix", owner: { display_name: "x" } }] } });
  }
  if (url.endsWith("/playlists/pl9")) return json({ id: "pl9", name: "Mix", owner: { display_name: "x" } });
  if (url.includes("/me/library?uris=spotify%3Aplaylist%3Apl9")) { sent.push(o.method); return json({}); }
  throw new Error("unexpected " + url);
};
(async () => {
  const lib = require("./library.js")({ dataDir: dir, libraryDir: path.join(dir, "l"), fetchImpl: fake, mbGap: 0 });
  lib.setClientId("c".repeat(32));
  const u = new URL(lib.authUrl("https://x/cb")); await lib.finishAuth("code", u.searchParams.get("state"));
  const s = await lib.suggestions();
  assert.equal(s.source, "listenbrainz");
  assert.deepEqual([s.artists[0].id, s.albums[0].id, s.songs[0].id, s.playlists[0].id], ["ar9", "al9", "t9", "pl9"]);
  const n = sent.length; await lib.suggestions(); assert.equal(sent.length, n, "kept for the day");
  await lib.setLiked("playlist", "pl9", true); assert(lib.state().playlists.some(p => p.id === "pl9" && !p.readable));
  await lib.setLiked("playlist", "pl9", false); assert(!lib.state().playlists.some(p => p.id === "pl9"));
  lbDown = true; fs.rmSync(path.join(dir, "suggest.json"));
  assert.equal((await lib.suggestions()).source, "library", "falls back when the service is down");
  console.log("suggest tests passed"); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
