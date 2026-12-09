// Managing saved music files from the Library tab: read and edit tags and cover art, move files to match, delete, and serve one file.
// Every path from the browser is relative to the Music folder and is checked (symlinks included) before anything is touched.
"use strict";
const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");

const AUDIO = new Set([".mp3", ".m4a", ".opus", ".flac", ".wav"]);
const FIELDS = ["title", "artist", "album", "album_artist", "track", "date", "genre"];
const safeName = s => String(s || "").replace(/[\u0000-\u001f<>:"/\\|?*]/g, "_").replace(/^\.+/, "_").trim().slice(0, 80) || "Unknown";
const fail = (status, message) => Object.assign(new Error(message), { status });
const run = (cmd, args) => new Promise((ok, err) => execFile(cmd, args, { timeout: 120000, maxBuffer: 4 << 20 }, (e, out) => (e ? err(e) : ok(out))));

// umbrelOS's Files app runs as user 1000: hand it what this app creates, so files can be managed there too.
function share(file, root) {
  for (let f = file; f.startsWith(root + path.sep); f = path.dirname(f)) try { fs.chownSync(f, 1000, 1000); } catch { /* not root, or a share that has no owners */ }
}
// Remove folders left empty, never the Music folder itself or anything above it.
function prune(dir, root) {
  for (let d = dir; d.startsWith(root + path.sep); d = path.dirname(d)) try { fs.rmdirSync(d); } catch { return; }
}

async function readTags(file) {
  const j = JSON.parse(await run("ffprobe", ["-v", "error", "-of", "json", "-show_format", "-show_streams", file]));
  const raw = {};
  for (const src of [...(j.streams || []).filter(s => s.codec_type === "audio").map(s => s.tags), j.format && j.format.tags])
    for (const [k, v] of Object.entries(src || {})) raw[k.toLowerCase()] = String(v);
  const tags = {}; for (const k of FIELDS) tags[k] = raw[k] || "";
  return { tags, cover: (j.streams || []).some(s => s.codec_type === "video"), duration: Math.round(+(j.format && j.format.duration) || 0) };
}

module.exports = function makeManage({ db, saveRoot }) {
  db.exec("CREATE TABLE IF NOT EXISTS probed(path TEXT PRIMARY KEY, mtime INTEGER)");

  function resolve(rel) {
    const root = path.resolve(saveRoot()), file = path.resolve(root, String(rel || ""));
    if (!file.startsWith(root + path.sep) || !AUDIO.has(path.extname(file).toLowerCase())) throw fail(400, "That file is not in the Music folder.");
    let real; try { real = fs.realpathSync(file); } catch { throw fail(404, "That file is no longer there."); }
    if (!real.startsWith(fs.realpathSync(root) + path.sep) || !fs.statSync(real).isFile()) throw fail(400, "That file is not in the Music folder.");
    return { root, file, rel: path.relative(root, file) };
  }
  const note = (rel, tags) => db.prepare("UPDATE saved SET title=COALESCE(NULLIF(?,''),title), artist=COALESCE(NULLIF(?,''),artist), album=COALESCE(NULLIF(?,''),album) WHERE path=?")
    .run(tags.title, String(tags.album_artist || tags.artist).split(", ")[0], tags.album, rel);

  // Files that were already in the folder (or changed elsewhere) are listed by their own tags, each read once.
  let reading = false;
  async function readNew() {
    if (reading) return;
    reading = true;
    try {
      const seen = new Map(db.prepare("SELECT path, mtime FROM probed").all().map(r => [r.path, r.mtime]));
      for (const { path: rel } of db.prepare("SELECT path FROM saved").all()) {
        try {
          const f = resolve(rel), mtime = Math.round(fs.statSync(f.file).mtimeMs);
          if (seen.get(rel) === mtime) continue;
          note(rel, (await readTags(f.file)).tags);
          db.prepare("INSERT OR REPLACE INTO probed VALUES(?,?)").run(rel, mtime);
        } catch { /* unreadable or still being written: next time */ }
      }
    } finally { reading = false; }
  }

  async function details(rel) {
    const f = resolve(rel);
    return { path: f.rel, size: fs.statSync(f.file).size, ...(await readTags(f.file)) };
  }

  // Write tags (and optionally a new cover) into a copy, then swap it in, so a failed edit leaves the song as it was.
  async function edit(rel, changes, { move = false, cover = null } = {}) {
    const f = resolve(rel), ext = path.extname(f.file).toLowerCase();
    const tags = {};
    for (const k of FIELDS) if (changes && typeof changes[k] === "string") tags[k] = changes[k].replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 200);
    if (cover && ext !== ".mp3" && ext !== ".m4a") throw fail(400, "Cover art can be changed on mp3 and m4a files.");
    const tmp = path.join(path.dirname(f.file), ".jz-edit-" + process.pid + "-" + Date.now() + ext), art = tmp + ".img";
    try {
      const args = ["-v", "error", "-y", "-i", f.file];
      if (cover) { fs.writeFileSync(art, cover); args.push("-i", art, "-map", "0:a", "-map", "1:v", "-c:a", "copy", "-c:v", "mjpeg", "-disposition:v", "attached_pic"); }
      else args.push("-map", "0", "-c", "copy");
      args.push("-map_metadata", "0");
      for (const [k, v] of Object.entries(tags)) args.push(ext === ".opus" ? "-metadata:s:a:0" : "-metadata", k + "=" + v);
      if (ext === ".mp3") args.push("-id3v2_version", "3");
      args.push(tmp);
      await run("ffmpeg", args).catch(() => { throw fail(422, "That file's details could not be changed."); });
      fs.renameSync(tmp, f.file);
    } finally { for (const x of [tmp, art]) fs.rmSync(x, { force: true }); }
    share(f.file, f.root);
    const now = (await readTags(f.file)).tags;
    note(f.rel, now);
    return { path: move ? relocate(f, now) : f.rel };
  }

  // Artist/Album/NN - Title, the same layout saving uses. Never overwrites another file.
  function relocate(f, t) {
    const ext = path.extname(f.file), old = path.basename(f.file, ext);
    const no = String(parseInt(t.track, 10) || parseInt((/^(\d+) - /.exec(old) || [])[1], 10) || 0).padStart(2, "0");   // no track tag: keep the file's number
    const title = t.title || old.replace(/^\d+ - /, "");
    const to = path.join(f.root, safeName(String(t.album_artist || t.artist).split(", ")[0]), safeName(t.album), no + " - " + safeName(title) + ext);
    if (to === f.file) return f.rel;
    if (fs.existsSync(to)) throw fail(409, "Details saved, but a file with that name is already there, so it was not moved.");
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.renameSync(f.file, to);
    const lrc = f.file.slice(0, -ext.length) + ".lrc";
    if (fs.existsSync(lrc)) fs.renameSync(lrc, to.slice(0, -ext.length) + ".lrc");
    share(to, f.root); prune(path.dirname(f.file), f.root);
    const rel = path.relative(f.root, to);
    db.prepare("UPDATE saved SET path=? WHERE path=?").run(rel, f.rel);
    db.prepare("DELETE FROM probed WHERE path=?").run(f.rel);
    return rel;
  }

  function remove(rel) {
    const f = resolve(rel), ext = path.extname(f.file);
    fs.rmSync(f.file, { force: true });
    fs.rmSync(f.file.slice(0, -ext.length) + ".lrc", { force: true });
    db.prepare("DELETE FROM saved WHERE path=?").run(f.rel);
    db.prepare("DELETE FROM probed WHERE path=?").run(f.rel);
    prune(path.dirname(f.file), f.root);
    return { ok: true };
  }

  async function coverOf(rel) {
    const f = resolve(rel);
    return new Promise((ok, err) => execFile("ffmpeg", ["-v", "error", "-i", f.file, "-an", "-frames:v", "1", "-c:v", "mjpeg", "-f", "image2pipe", "-"], { encoding: "buffer", maxBuffer: 8 << 20, timeout: 30000 }, (e, out) => (e || !out.length ? err(fail(404, "No cover art.")) : ok(out))));
  }

  return { resolve, details, edit, remove, coverOf, readNew };
};
module.exports.share = share;
module.exports.prune = prune;
