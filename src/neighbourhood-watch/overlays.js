// Municipal overlay pictures the master administrator saved for a street, suburb or ward. The master's browser fetches them from
// eThekwini and sends them here; everyone else sees overlays only from these copies. Public municipal drawings, nothing about people.
"use strict";
const fs = require("fs"), path = require("path"), crypto = require("crypto");

const KEYS = ["zoning", "erf", "wards", "suburbs", "servitudes", "leases", "muni", "open", "moss", "water", "lines", "lights", "subs", "beacons", "student", "billboards"];
const LEVELS = ["0.002", "0.004", "0.008"];   // picture sizes, in degrees
const TILE = /^-?\d{1,6}_-?\d{1,6}$/, KINDS = ["street", "suburb", "ward"], PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_PICTURE = 900e3, MAX_AREAS = 40, MAX_BYTES = 1.5e9;
const fail = (message, status) => Object.assign(new Error(message), { status: status || 400, code: "overlays" });

module.exports = function openOverlays(dir) {
  const root = path.join(dir, "overlays"), list = path.join(root, "index.json");
  let areas = [];
  try { areas = JSON.parse(fs.readFileSync(list, "utf8")); } catch { /* none saved yet */ }
  const write = () => { fs.mkdirSync(root, { recursive: true }); fs.writeFileSync(list + ".tmp", JSON.stringify(areas)); fs.renameSync(list + ".tmp", list); };
  const fileOf = name => path.join(root, ...name.split("/")) + ".png";   // name: "key/size/i_j", checked before it gets here
  const total = () => areas.reduce((t, a) => t + Object.values(a.files).reduce((s, n) => s + n, 0), 0);
  const find = id => { const a = areas.find(x => x.id === id); if (!a) throw fail("That saved area no longer exists.", 404); return a; };
  return {
    // what the map needs: the areas, and which pictures exist as { "key/size": ["i_j", ...] }
    index() {
      const have = {};
      for (const a of areas) for (const name of Object.keys(a.files)) { const [k, T, ij] = name.split("/"); (have[k + "/" + T] = have[k + "/" + T] || new Set()).add(ij); }
      for (const k in have) have[k] = [...have[k]];
      return { areas: areas.map(a => ({ id: a.id, name: a.name, kind: a.kind, at: a.at, done: a.done, overlays: a.overlays, count: Object.keys(a.files).length, bytes: Object.values(a.files).reduce((s, n) => s + n, 0) })), have };
    },
    start(body) {
      const name = String(body.name || "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, 80), kind = String(body.kind);
      const overlays = KEYS.filter(k => Array.isArray(body.overlays) && body.overlays.includes(k));
      if (!name || !KINDS.includes(kind) || !overlays.length) throw fail("Choose an area and at least one overlay.");
      let a = areas.find(x => x.name === name && x.kind === kind);   // fetching an area again refreshes it
      if (!a) { if (areas.length >= MAX_AREAS) throw fail("Remove a saved area first."); a = { id: crypto.randomBytes(9).toString("base64url"), name, kind, files: {} }; areas.push(a); }
      a.overlays = [...new Set([...(a.overlays || []), ...overlays])]; a.at = new Date().toISOString(); a.done = false; write();
      return a.id;
    },
    add(id, pictures) {
      const a = find(id), entries = Object.entries(pictures || {});
      if (!entries.length || entries.length > 60) throw fail("Send between 1 and 60 pictures at a time.");
      let size = total();
      const checked = entries.map(([name, data]) => {
        const [k, T, ij, more] = String(name).split("/");
        if (more !== undefined || !a.overlays.includes(k) || !LEVELS.includes(T) || !TILE.test(ij || "")) throw fail("That picture's name is not right.");
        const buf = Buffer.from(String(data), "base64");
        if (buf.length > MAX_PICTURE || !buf.subarray(0, 8).equals(PNG)) throw fail("That is not a map picture.");
        size += buf.length;
        return [name, buf];
      });
      if (size > MAX_BYTES) throw fail("There is no more room for saved overlays. Remove an area first.", 413);
      for (const [name, buf] of checked) { fs.mkdirSync(path.dirname(fileOf(name)), { recursive: true }); fs.writeFileSync(fileOf(name), buf); a.files[name] = buf.length; }
      write();
    },
    finish(id) { find(id).done = true; write(); },
    remove(id) {
      const a = find(id); areas = areas.filter(x => x !== a);
      for (const name of Object.keys(a.files)) if (!areas.some(x => x.files[name])) fs.rmSync(fileOf(name), { force: true });   // neighbouring areas share pictures
      write();
    },
    // the file for "/overlays/key/size/i_j.png", or null
    picture(p) {
      const m = /^\/overlays\/([a-z]{2,12})\/(0\.00[248])\/(-?\d{1,6}_-?\d{1,6})\.png$/.exec(p);
      if (!m || !KEYS.includes(m[1])) return null;
      const f = fileOf(m.slice(1).join("/"));
      return fs.existsSync(f) ? f : null;
    }
  };
};
module.exports.KEYS = KEYS;
