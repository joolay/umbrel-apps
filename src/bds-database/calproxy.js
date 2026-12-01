"use strict";
// eMD's own calendar (an Angular app on node.e-md.co.za:3013) shown inside BDS, served through BDS itself.
// Why it has to come through BDS: the calendar waits for its parent page to answer a "MEANSecurity" handshake from an eMD address, and its data calls
// (node.e-md.co.za:3011 / :3015) are refused unless they look like they come from eMD. So BDS
//   1. serves the calendar's own files from /emdcal/ with a few small edits to its main script (see patchJs),
//   2. relays the calendar's data calls through /emdcal/p3011/ and /emdcal/p3015/ with eMD's Origin and Referer, and only lets people who may change appointments write,
//   3. answers the handshake and passes cancel / delete / not-kept on to eMD from the page (public/index.html).
// If eMD ever changes its script so an edit no longer matches, status() says so and BDS keeps showing its own calendar.
const UI_PORT = 3013;
const TYPES = { ".js": "application/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".html": "text/html; charset=utf-8", ".ico": "image/x-icon", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".gif": "image/gif", ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf", ".eot": "application/vnd.ms-fontobject", ".json": "application/json", ".map": "application/json" };

// The edits: plain text swaps in the calendar's main script.
function patchJs(text) {
  let t = String(text), hits = { servers: false, cloud: false, api: 0 };
  const swap = (a, b) => (t.includes(a) ? (t = t.split(a).join(b), true) : false);
  hits.servers = swap('available_servers:["https://www.e-md.co.za"', 'available_servers:["*","https://www.e-md.co.za"');   // also ask a parent page on any address (the handshake goes to "*")
  hits.cloud = swap('cloudServer:"https://www.e-md.co.za"', 'cloudServer:"*"');                                           // and let it post its messages to any parent
  t = t.replace(/https:\/\/node\.e-md\.co\.za:(3011|3015)/g, (m, port) => (hits.api++, "p" + port));                      // its data calls go to /emdcal/p3011/... and /emdcal/p3015/... (relative to <base href="/emdcal/">)
  t = t.split("../../assets/").join("assets/").split("../assets/").join("assets/");                                      // its icons are written as ../assets/..., which at /emdcal/ would land outside it
  return { text: t, hits, ok: hits.servers && hits.cloud && hits.api >= 3 };
}
const patchHtml = h => String(h).replace(/<base href="\/">/i, '<base href="/emdcal/">')
  .replace(/<\/head>/i, '<link rel="stylesheet" href="bds-cal.css"></head>').replace(/<\/body>/i, '<script src="bds-cal.js"></script></body>');   // BDS look and tweaks (emdcal/ folder)

module.exports = function makeCalProxy({ config, fetchImpl }) {
  const doFetch = fetchImpl || ((...a) => fetch(...a));
  const cache = new Map(), fail = (status, message) => Object.assign(new Error(message), { status });
  const hostName = () => { try { return new URL(config().host).hostname; } catch { return "node.e-md.co.za"; } };
  const upstream = (port, p) => "https://" + hostName() + ":" + port + p;
  const headersOf = () => { const o = config().origin; return { "user-agent": "BDS-Database/1", origin: o, referer: o + "/" }; };

  async function load(key, port, p, ttl, build) {
    const hit = cache.get(key); if (hit && Date.now() - hit.t < ttl) return hit.v;
    let r; try { r = await doFetch(upstream(port, p), { headers: headersOf(), redirect: "follow", signal: AbortSignal.timeout(30000) }); } catch { throw fail(502, "Could not reach eMD's calendar from the Umbrel."); }
    if (!r.ok) throw fail(502, "eMD's calendar answered " + r.status + ".");
    const v = build({ type: r.headers.get("content-type") || "", buf: Buffer.from(await r.arrayBuffer()) });
    cache.set(key, { t: Date.now(), v }); if (cache.size > 120) cache.delete(cache.keys().next().value); return v;
  }

  // the calendar's page, with its <base> pointed at /emdcal/
  const page = () => load("page", UI_PORT, "/", 5 * 60e3, ({ buf }) => ({ type: TYPES[".html"], buf: Buffer.from(patchHtml(buf.toString("utf8")), "utf8") }));
  // one of its files; scripts get the edits
  function asset(file) {
    if (!/^[\w\-.\/]{1,120}$/.test(file) || file.includes("..") || file.startsWith("/")) throw fail(404, "Not found");
    const ext = (file.match(/\.[A-Za-z0-9]+$/) || [""])[0].toLowerCase();
    return load("a:" + file, UI_PORT, "/" + file, 6 * 3600e3, ({ type, buf }) => {
      if (ext === ".js") { const p = patchJs(buf.toString("utf8")); return { type: TYPES[".js"], buf: Buffer.from(p.text, "utf8"), patched: p }; }
      return { type: TYPES[ext] || type || "application/octet-stream", buf };
    });
  }
  // can the real calendar be shown? Needs the page, its main script and every edit to have matched
  let st = null, stAt = 0;
  async function status() {
    if (st && Date.now() - stAt < 10 * 60e3) return st;
    try {
      const h = (await page()).buf.toString("utf8"), m = h.match(/src="(main\.[\w.]+\.js)"/);
      if (!m) st = { ok: false, reason: "eMD's calendar page has changed (no main script)." };
      else { const a = await asset(m[1]); st = a.patched && a.patched.ok ? { ok: true } : { ok: false, reason: "eMD's calendar script has changed, so BDS cannot show it yet." }; }
    } catch (e) { st = { ok: false, reason: e.message || "eMD's calendar could not be reached." }; if (e.status === 502) { stAt = Date.now() - 9 * 60e3; return st; } }
    stAt = Date.now(); return st;
  }
  // a data call of the calendar, sent on with eMD's Origin and Referer
  async function forward(port, rest, { method, search, headers, body }) {
    if (port !== "3011" && port !== "3015") throw fail(404, "Not found");
    const h = headersOf(); for (const k of ["content-type", "authorization", "accept"]) if (headers && headers[k]) h[k] = String(headers[k]);
    let r; try { r = await doFetch(upstream(port, "/" + rest + (search || "")), { method, headers: h, body: method === "GET" ? undefined : body, redirect: "manual", signal: AbortSignal.timeout(30000) }); } catch { throw fail(502, "Could not reach eMD's calendar from the Umbrel."); }
    return { status: r.status, type: r.headers.get("content-type") || "application/json", buf: Buffer.from(await r.arrayBuffer()) };
  }
  return { page, asset, status, forward, patchJs, patchHtml, clear: () => { cache.clear(); st = null; } };
};
