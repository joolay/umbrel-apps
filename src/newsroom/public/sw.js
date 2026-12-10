// Offline reading. The app's own files and the last headlines are kept as they are used; saved articles and their
// photos are put in "nr-saved" by app.js. Everything is asked of the server first, so nothing goes stale while online.
"use strict";
var SHELL = "nr-shell", DATA = "nr-saved";
var FILES = ["app.js", "app.css", "jz.js", "quick-ui.js", "icon.svg", "icon-180.png", "manifest.webmanifest"];
var at = function (p) { return new URL(p, self.registration.scope).href; };

// The sign-in page also answers "/", so only the app itself (marked by the server) is ever kept.
var isApp = function (r) { return r.ok && !r.redirected && r.headers.get("x-newsroom") === "app"; };
var isOk = function (r) { return r.ok && !r.redirected; };

self.addEventListener("install", function (e) {
  self.skipWaiting();
  e.waitUntil(caches.open(SHELL).then(function (c) {
    return Promise.all([""].concat(FILES).map(function (p) {
      return fetch(at(p), { cache: "no-cache" }).then(function (r) { if (p ? isOk(r) : isApp(r)) return c.put(at(p), r); }).catch(function () {});
    }));
  }));
});
self.addEventListener("activate", function (e) { e.waitUntil(self.clients.claim()); });

// Network first; the kept copy only when the server cannot be reached.
function fresh(req, name, key, keep, wait, mark) {
  return caches.open(name).then(function (c) {
    return c.match(key, { ignoreVary: true }).then(function (old) {
      var fallback = function () {
        if (!old) return Response.error();
        if (!mark) return old;
        var h = new Headers(old.headers); h.set("x-offline", "1");
        return new Response(old.body, { status: 200, headers: h });
      };
      var net = fetch(req).then(function (r) {
        if (r.status >= 502 && old) return fallback();   // the Umbrel answers but the app is not up
        if (keep(r)) return c.put(key, r.clone()).catch(function () {}).then(function () { return r; });
        return r;
      });
      if (!old) return net;
      var slow = new Promise(function (done) { setTimeout(function () { done(null); }, wait); });
      return Promise.race([net, slow]).then(function (r) { return r || fallback(); }, fallback);
    });
  });
}

self.addEventListener("fetch", function (e) {
  var req = e.request, url = new URL(req.url), scope = new URL(self.registration.scope);
  if (req.method !== "GET" || url.origin !== scope.origin || url.pathname.indexOf(scope.pathname) !== 0) return;
  var p = url.pathname.slice(scope.pathname.length);
  if (p === "" || p === "index.html") e.respondWith(fresh(req, SHELL, at(""), isApp, 6000));
  else if (FILES.indexOf(p) >= 0) e.respondWith(fresh(req, SHELL, at(p), isOk, 6000));
  else if (p === "api/state") e.respondWith(fresh(req, SHELL, at(p), isOk, 15000, true));
  else if (p === "api/saved/article") e.respondWith(fresh(req, DATA, req.url, function () { return false; }, 6000));
  else if (p === "api/img" || p === "api/thumb") e.respondWith(caches.open(DATA).then(function (c) { return c.match(req.url, { ignoreVary: true }); }).then(function (hit) { return hit || fetch(req); }));
});
