"use strict";
// Runs the real ffmpeg/ffprobe on a throwaway folder; skipped where they are not installed.
const assert = require("assert"), fs = require("fs"), os = require("os"), path = require("path"), cp = require("child_process");
try { cp.execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); cp.execFileSync("ffprobe", ["-version"], { stdio: "ignore" }); }
catch { console.log("manage tests skipped (no ffmpeg)"); process.exit(0); }
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jj-")), root = path.join(dir, "Music");
const lib = require("./library")({ dataDir: dir, libraryDir: path.join(dir, "lib"), musicDir: root });
const make = (rel, extra = []) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); cp.execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=duration=1", ...extra, path.join(root, rel)]); };
(async () => {
  assert.strictEqual(lib.state().saveRoot, root);
  const pic = path.join(dir, "c.png");
  cp.execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "color=red:size=64x64", "-frames:v", "1", pic]);
  for (const ext of ["mp3", "m4a", "flac", "opus", "wav"]) {
    const rel = `Old/Stuff/01 - ${ext}.${ext}`;
    make(rel);
    lib.scanSaved();
    const r = await lib.manage.edit(rel, { title: "New " + ext, artist: "Band", album: "LP", track: "3" }, { move: true });
    assert.strictEqual(r.path, path.join("Band", "LP", `03 - New ${ext}.${ext}`));
    const d = await lib.manage.details(r.path);
    if (ext !== "wav") assert.strictEqual(d.tags.title, "New " + ext, ext);
    assert.strictEqual(lib.savedList().filter(s => s.path === r.path).length, 1);
  }
  assert.ok(!fs.existsSync(path.join(root, "Old")), "emptied folders are removed");
  for (const ext of ["mp3", "m4a"]) {
    const p = path.join("Band", "LP", `03 - New ${ext}.${ext}`);
    await lib.manage.edit(p, {}, { cover: fs.readFileSync(pic) });
    assert.strictEqual((await lib.manage.details(p)).cover, true);
    assert.ok((await lib.manage.coverOf(p)).length > 100);
    assert.strictEqual((await lib.manage.details(p)).tags.title, "New " + ext, "a new cover keeps the details");
  }
  // A file already in the folder is listed by its own tags.
  make("x/y/z.mp3", ["-metadata", "title=Tagged", "-metadata", "artist=Someone", "-metadata", "album=Record"]);
  lib.scanSaved(); await new Promise(ok => setTimeout(ok, 2000));
  assert.deepStrictEqual(lib.savedList().filter(s => s.path === "x/y/z.mp3").map(s => [s.title, s.artist, s.album]), [["Tagged", "Someone", "Record"]]);
  // A file is tied to a synced song only when title and artist both match, and the counts follow.
  const raw = new (require("node:sqlite").DatabaseSync)(path.join(dir, "joolzjamz.db"));
  raw.exec("INSERT INTO tracks(id,title,artist) VALUES('t1','tagged','Someone, Guest'),('t2','Tagged','Another'); INSERT INTO playlists VALUES('p1','P','','',2,'',1,'',0); INSERT INTO playlist_tracks VALUES('p1',0,'t1'),('p1',1,'t2')");
  lib.scanSaved();
  assert.strictEqual(lib.savedList().find(s => s.path === "x/y/z.mp3").track_id, "t1");
  const pl = lib.state().playlists[0]; assert.deepStrictEqual([pl.n_saved, pl.n_songs], [1, 2]);
  // Nothing outside the Music folder, whether by ".." or by a link.
  fs.writeFileSync(path.join(dir, "secret.mp3"), "no");
  fs.symlinkSync(path.join(dir, "secret.mp3"), path.join(root, "link.mp3"));
  for (const bad of ["../secret.mp3", path.join(dir, "secret.mp3"), "link.mp3", ""]) assert.throws(() => lib.manage.resolve(bad));
  assert.throws(() => lib.deleteSaved("../secret.mp3"));
  fs.rmSync(path.join(root, "link.mp3"));
  for (const s of lib.savedList()) lib.deleteSaved(s.path);
  assert.deepStrictEqual(fs.readdirSync(root), [], "everything deleted, the Music folder itself stays");
  console.log("manage tests passed");
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
