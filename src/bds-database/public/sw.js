/* BDS Database service worker: notifications only (owner, 08/12/2026). It caches nothing, so updates and the eMD pages are never held back.
   push: show the notification the server sent (content-free: what happened and how many) and put the count on the app icon where the device allows it.
   click: bring BDS to the front on the right screen, or open it. */
self.addEventListener("install", function () { self.skipWaiting(); });
self.addEventListener("activate", function (e) { e.waitUntil(self.clients.claim()); });

function badge(n) {
  try {
    var nav = self.navigator;
    if (!nav || !nav.setAppBadge) return Promise.resolve();
    return (n > 0 ? nav.setAppBadge(n) : nav.clearAppBadge()).catch(function () {});
  } catch (e) { return Promise.resolve(); }
}

self.addEventListener("push", function (e) {
  var d = {};
  try { d = e.data ? e.data.json() : {}; } catch (x) { d = {}; }
  var title = d.title || "BDS Database", n = typeof d.count === "number" ? d.count : null;
  e.waitUntil(Promise.all([
    self.registration.showNotification(title, {
      body: d.body || "Something new in BDS.",
      tag: d.tag || "bds-" + (d.kind || "note"),
      renotify: true,
      icon: "icon-180.png",
      badge: "icon-180.png",
      data: { view: d.view || "", kind: d.kind || "" }
    }),
    n === null ? Promise.resolve() : badge(n)
  ]));
});

self.addEventListener("notificationclick", function (e) {
  e.notification.close();
  var view = (e.notification.data && e.notification.data.view) || "";
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(function (list) {
    for (var i = 0; i < list.length; i++) {
      var c = list[i];
      if (c.url.indexOf(self.registration.scope) === 0 && "focus" in c) { c.postMessage({ type: "bds-go", view: view }); return c.focus(); }
    }
    return self.clients.openWindow(self.registration.scope + (view ? "#go=" + view : ""));
  }));
});

/* the page tells the worker the current count so the icon badge follows it (and clears) while BDS is open */
self.addEventListener("message", function (e) { if (e.data && e.data.type === "bds-badge") badge(+e.data.count || 0); });
