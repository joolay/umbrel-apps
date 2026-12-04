"use strict";
// Keeps eThekwini map pictures on this device, so the map around a person is already there. Nothing else is touched: the app's own pages and
// everything about people always come from the server. OpenStreetMap is left out (its rules forbid bulk saving).
const CACHE = "nw-map-v1", KEEP = 30 * 86400000, MOST = 4000;
const PICTURE = /^https:\/\/gis\.durban\.gov\.za\/server\/rest\/services\/.+\/export(Image)?\?/;
let added = 0;
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", e => { if (e.request.method === "GET" && PICTURE.test(e.request.url)) e.respondWith(picture(e)); });
async function picture(e) {
  const cache = await caches.open(CACHE), url = e.request.url, old = await cache.match(url);
  if (old && Date.now() - +old.headers.get("x-saved") < KEEP) return old;
  try {
    const r = await fetch(url, { mode: "cors", credentials: "omit" });
    if (!r.ok || !(r.headers.get("content-type") || "").startsWith("image/")) return old || r;   // an error is never kept
    const body = await r.blob(), headers = { "content-type": body.type, "x-saved": String(Date.now()) };
    e.waitUntil(cache.put(url, new Response(body, { headers })).then(() => ++added % 100 ? 0 : trim(cache)).catch(() => {}));
    return new Response(body, { headers });
  } catch (err) { if (old) return old; throw err; }   // no signal: an older picture beats a blank
}
async function trim(cache) { const keys = await cache.keys(); for (const k of keys.slice(0, Math.max(0, keys.length - MOST))) await cache.delete(k); }
