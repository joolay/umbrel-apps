"use strict";
// The same server on an ordinary Windows PC. DS Viewer Sync starts this file, and it ends together with DS Viewer Sync.
//  - The encrypted sync port is open to the other PCs, exactly as on the Umbrel.
//  - The manager page has no login of its own here, so it answers on this PC only, and only to a browser that DS Viewer Sync opened.
const http = require("http"), fs = require("fs"), path = require("path"), crypto = require("crypto");
const { PORT, SYNC_PORT, TOKEN, LAN = "", SYNC_HOST = "0.0.0.0" } = process.env, NOENGINE = process.env.ORTHANC_URL === "none";
if (!/^[0-9a-f]{64}$/.test(TOKEN || "")) { console.error("start this from DS Viewer Sync"); process.exit(2); }
const { server, sync } = require("./server"), version = require("./package.json").version, pub = path.join(__dirname, "public");

// wording and tabs that differ on a PC
const swap = (t, list) => list.reduce((s, [a, b]) => s.split(a).join(b), t);
const words = [["in the Umbrel's Home folder (Files app, or the network share if it is switched on)", "in the server's data folder on this PC"], ["Export to the Umbrel's Home folder", "Export to a folder"], ["Import from a folder on the Umbrel", "Import from a folder"], ["Images live in this app's data folder on the Umbrel, so Umbrel backups include them. Change the AE title or port in the app's compose file.", "Images live in the server's data folder on this PC. Include that folder in your backups."], ["Make sure Umbrel backups are running.", "Make sure this PC is backed up."], ["Saved in Home / DICOM-Export on the Umbrel.", "Saved in the server's data folder."], ["Free on the Umbrel", "Free on the server's drive"], ["fit on the Umbrel", "fit on the server"], ["Home / DICOM-", "DICOM-"]];
function page(name) {
  let t = swap(fs.readFileSync(path.join(pub, name), "utf8"), name === "app.js" ? words.map(([a, b]) => [a, b.replace(/'/g, "\\'")]) : words);   // in the script an apostrophe could end a text
  if (name === "app.js") t = t.split("location.hostname").join(JSON.stringify(LAN));   // the address for the other PCs, not "127.0.0.1"
  if (NOENGINE && name === "index.html") { // without the DICOM engine there is nothing to show on these tabs
    t = t.replace(/^.*class="mb-btn" role="tab" data-v="(dash|studies|import|export|devices)".*\n/gm, "").replace(/data-view="(dash|studies|import|export|devices)"( hidden)?/g, 'data-off="$1" hidden').replace(/<button class="tb-btn" data-settings.*<\/button>\n/, "").replace("<title>DICOM Server", "<title>DS Viewer Server").replace("<span>DICOM Server</span>", "<span>DS Viewer Server</span>");
  }
  if (NOENGINE && name === "app.js") t = t.replace('var view = "dash"', 'var view = "sync"').replace('? first : "dash"); loadRecent(); loadActivity();', '? first : "sync");');
  return t;
}
const TYPES = { "index.html": "text/html; charset=utf-8", "app.js": "text/javascript; charset=utf-8" };
const same = (a, b) => { a = Buffer.from(String(a || "")); b = Buffer.from(b); return a.length === b.length && crypto.timingSafeEqual(a, b); };
const session = crypto.randomBytes(32).toString("hex"), tickets = new Map(), COOKIE = "dsvserver" + PORT;
const say = (res, code, text) => { res.writeHead(code, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" }); res.end(text); };

const door = http.createServer((req, res) => {
  const host = req.headers.host || ""; if (host !== "127.0.0.1:" + PORT) return say(res, 403, "This page only opens on the server PC.");   // also stops other websites from reaching it under a false name
  const u = new URL(req.url, "http://x"), own = same(req.headers["x-token"], TOKEN);
  if (u.pathname === "/ticket" && req.method === "POST") { if (!own) return say(res, 403, "no"); const t = crypto.randomBytes(24).toString("hex"); tickets.set(t, Date.now() + 60000); return say(res, 200, t); }
  if (u.pathname === "/open") {   // a ticket works once, within a minute
    const t = u.searchParams.get("t"), till = tickets.get(t); tickets.delete(t); if (!till || till < Date.now()) return say(res, 403, "Open this page from DS Viewer Sync, with the button \"Open PC Sync page\".");
    res.writeHead(302, { location: "/#sync", "set-cookie": COOKIE + "=" + session + "; Path=/; HttpOnly; SameSite=Lax", "cache-control": "no-store", "referrer-policy": "no-referrer" }); return res.end();
  }
  const m = new RegExp("(?:^|; )" + COOKIE + "=([0-9a-f]{64})").exec(req.headers.cookie || ""); if (!own && !(m && same(m[1], session))) return say(res, 403, "Open this page from DS Viewer Sync, with the button \"Open PC Sync page\".");
  res.setHeader("x-frame-options", "DENY"); res.setHeader("x-content-type-options", "nosniff");
  if (u.pathname === "/api/version") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ version, since: 0, latest: null, history: [], notes: "" })); }   // DS Viewer Sync brings the updates
  const f = u.pathname === "/" ? "index.html" : u.pathname.slice(1); if (TYPES[f] && req.method === "GET") { res.writeHead(200, { "content-type": TYPES[f], "cache-control": "no-store" }); return res.end(page(f)); }
  server.emit("request", req, res);
});
door.requestTimeout = 0;
const busy = (what, port) => e => { console.error(e.code === "EADDRINUSE" ? "Port " + port + " is already used by another program." : what + ": " + e.message); process.exit(3); };
const pcs = sync.server(); pcs.on("error", busy("sync", SYNC_PORT)); door.on("error", busy("page", PORT));
pcs.listen(+SYNC_PORT, SYNC_HOST, () => door.listen(+PORT, "127.0.0.1", () => console.log("READY")));
// DS Viewer Sync holds the other end of this pipe: when it closes, or the program is gone, the server ends too
const end = () => { try { sync.close(); } catch { /* already closed */ } process.exit(0); }; process.stdin.on("end", end).on("error", end).resume();
