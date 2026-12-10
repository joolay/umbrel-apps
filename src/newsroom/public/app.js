(function () {
  "use strict";
  var S = null, items = [], saved = [], settings = false, tab = "front", reading = null, art = null, ver = null;
  var VIEWS = ["thumbs", "list", "tiles", "tall"], since = 0;   // since: stories newer than this are "New"
  var src = "", q = "", timer = 0, topics = {};   // topics: "za:sport" -> its headlines
  var main = document.getElementById("main"), box = document.getElementById("q"), toolbarEl = document.querySelector(".toolbar"), listY = 0;
  var gear = document.querySelector("[data-settings]"), menubar = document.querySelector(".menubar");
  var token = function () { try { return localStorage.getItem("gd.token") || sessionStorage.getItem("gd.token") || ""; } catch (e) { return ""; } };
  function api(method, path, body) {
    var h = {}; if (token()) h["x-gd-token"] = token(); if (method !== "GET") h["content-type"] = "application/json";
    return fetch(path.replace(/^\//, ""), { method: method, headers: h, body: method === "GET" ? undefined : JSON.stringify(body || {}) }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) { if (r.ok) { if (r.headers && r.headers.get("x-offline")) j._offline = true; return j; } var e = new Error(j.message || "Error " + r.status); e.status = r.status; e.code = j.code; throw e; });
    });
  }
  var QA = window.JZQuick ? JZQuick({ app: "newsroom", name: "Newsroom", request: api }) : null;
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return "&#" + c.charCodeAt(0) + ";"; }); }
  function pref(k) { return S && S.user && S.user.prefs ? S.user.prefs[k] : undefined; }
  function el(id) { return document.getElementById(id); }
  function toast(msg) { var t = document.createElement("div"); t.className = "toast"; t.textContent = msg; document.body.appendChild(t); setTimeout(function () { t.remove(); }, 3500); }
  var oops = function (e) { if (e.status === 401) location.reload(); else toast(!e.status && (offline || e instanceof TypeError) ? "You're offline. Saved articles still open." : e.message || "Something went wrong."); };

  // ---- offline reading: saved articles and their photos are kept on this device (needs the https address) ----
  var offline = false, kept = {}, syncing = false, again = false, signedOut = false;
  var canKeep = false;
  try { canKeep = !!(window.isSecureContext && navigator.serviceWorker && window.caches); } catch (x) { /* some private or boxed-in browsers refuse even the question */ }
  if (canKeep) {
    navigator.serviceWorker.register("sw.js").catch(function () { canKeep = false; });
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(function () {});
  }
  var abs = function (u) { return new URL(u, document.baseURI).href; };
  function keepOne(cache, url) {   // the response from the cache, fetched into it first if need be
    return cache.match(url, { ignoreVary: true }).then(function (hit) {
      if (hit) return hit;
      return fetch(url, { headers: token() ? { "x-gd-token": token() } : {} }).then(function (r) {
        if (!r.ok || r.redirected || signedOut) return null;
        return cache.put(url, r.clone()).then(function () { return r; });
      }).catch(function () { return null; });
    });
  }
  function syncOffline() {
    if (!canKeep || offline || signedOut) return;
    if (syncing) { again = true; return; }
    syncing = true;
    var want = {}, have = {}, list = saved.slice(0, 200);
    caches.open("nr-saved").then(function (cache) {
      var keep = function (u) { if (!u) return Promise.resolve(null); u = abs(u); want[u] = 1; return keepOne(cache, u); };
      return list.reduce(function (chain, s) {
        return chain.then(function () {
          return keep("api/saved/article?url=" + encodeURIComponent(s.url)).then(function (r) {
            if (!r) return;
            return r.clone().json().then(function (a) {
              var pics = [a.hero, s.hero, "api/thumb?u=" + encodeURIComponent(s.url)].concat((a.blocks || []).map(function (b) { return b.t === "img" ? b.src : ""; }));
              return Promise.all(pics.map(keep)).then(function () { have[s.url] = 1; });
            });
          }).catch(function () {});
        });
      }, Promise.resolve()).then(function () {
        return cache.keys().then(function (keys) { return Promise.all(keys.filter(function (k) { return !want[k.url]; }).map(function (k) { return cache.delete(k); })); });   // no longer saved
      });
    }).catch(function () {}).then(function () {
      syncing = false; kept = have;
      if (again) { again = false; return syncOffline(); }
      if (S && !reading && (tab === "saved" || settings)) render();
    });
  }
  function forget() {   // signing out leaves nothing of yours on the device
    signedOut = true;
    return canKeep ? Promise.all([caches.delete("nr-saved"), caches.delete("nr-shell")]).catch(function () {}) : Promise.resolve();
  }

  // Time ago on the cards; full regional date and time inside an article.
  function ago(ts) {
    if (!ts) return "";
    var s = Math.max(1, Math.round((Date.now() - ts) / 1000));
    if (s < 3600) return Math.max(1, Math.round(s / 60)) + " min ago";
    if (s < 86400) return Math.round(s / 3600) + " h ago";
    if (s < 2 * 86400) return "yesterday";
    return when(ts, true);
  }
  function when(ts, dateOnly) {
    if (!ts) return "";
    var d = new Date(ts), p = function (n) { return (n < 10 ? "0" : "") + n; }, f = pref("dateFormat") || "DD/MM/YYYY";
    var date = f.replace("YYYY", d.getFullYear()).replace("MM", p(d.getMonth() + 1)).replace("DD", p(d.getDate()));
    if (dateOnly) return date;
    var time = String(pref("timeFormat") || "24").indexOf("12") === 0 ? d.toLocaleTimeString("en-ZA", { hour: "numeric", minute: "2-digit", hour12: true }) : p(d.getHours()) + ":" + p(d.getMinutes());
    return date + " " + time;
  }

  // ---- the front page ----
  // The tabs: Front = South African sources, Global = the world's, Saved = bookmarks.
  var GROUP = { front: "za", global: "global" };
  var inTab = function (it) { var g = GROUP[tab]; return g ? (it.group || "za") === g : true; };
  var IC = {
    save: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3.5h12v17l-6-4.5-6 4.5z"/></svg>',
    trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 7h14M9 7V5h6v2m-8 0 1 13h8l1-13"/></svg>'
  };
  function icBtn(kind, attrs, label, cls) { return '<button class="btn small ' + (cls || "") + '"' + attrs + ' aria-label="' + esc(label) + '" title="' + esc(label) + '">' + IC[kind] + "</button>"; }
  function meta(source, ts, extra) {
    return '<div class="nr-meta"><span class="nr-src">' + esc(source) + "</span>" + (ts ? "<span>" + esc(ago(ts)) + "</span>" : "") + (extra ? "<span>" + esc(extra) + "</span>" : "") + "</div>";
  }
  // ---- read, new, days and views (all kept on the account) ----
  function key(url) { for (var h = 2166136261, i = 0; i < url.length; i++) h = Math.imul(h ^ url.charCodeAt(i), 16777619); return (h >>> 0).toString(36); }
  function isRead(url) { return ((S.prefs && S.prefs.read) || []).indexOf(key(url)) >= 0; }
  function markRead(url) {
    if (isRead(url)) return;
    var read = ((S.prefs && S.prefs.read) || []).concat([key(url)]).slice(-600);
    S.prefs = S.prefs || {}; S.prefs.read = read;
    savePref({ read: read });
  }
  function view() { var v = S && S.prefs && S.prefs.view; return VIEWS.indexOf(v) >= 0 ? v : "thumbs"; }
  function dayName(ts) {
    if (!ts) return "Earlier";
    var d = new Date(ts), t = new Date(), y = new Date(); y.setDate(y.getDate() - 1);
    if (d.toDateString() === t.toDateString()) return "Today";
    if (d.toDateString() === y.toDateString()) return "Yesterday";
    return d.toLocaleDateString("en-ZA", { weekday: "long" }) + " " + when(ts, true);
  }
  function tile(o, lead) {
    var thumb = "api/thumb?u=" + encodeURIComponent(o.url);
    return '<article class="nr-card' + (lead ? " nr-lead" : "") + (o.flag === "Read" ? " is-read" : "") + '" role="button" tabindex="0" ' + o.open + '="' + esc(o.url) + '">' +
      '<div class="nr-pic"><img class="nr-img" alt="" loading="lazy" src="' + esc(o.image || thumb) + '" data-thumb="' + esc(thumb) + '">' +
      (o.flag ? '<span class="nr-flag ' + (o.flag === "New" ? "new" : "read") + '">' + o.flag + "</span>" : "") + "</div>" +
      '<div class="nr-body">' + meta(o.source, o.published, o.extra) + '<h2 class="nr-title">' + esc(o.title) + "</h2>" +
      (o.summary ? '<p class="nr-sum">' + esc(o.summary) + "</p>" : "") + "</div>" + o.button + "</article>";
  }
  function isSaved(url) { return saved.some(function (s) { return s.url === url; }); }
  function matches(text) {
    var s = text.toLowerCase();
    return q.toLowerCase().split(/\s+/).every(function (w) { return s.indexOf(w) >= 0; });
  }
  function empty(msg) { return '<p class="nr-empty glass">' + msg + "</p>"; }
  function card(it, i) {
    var on = isSaved(it.url), flag = isRead(it.url) ? "Read" : it.published > since ? "New" : "";
    return tile({ flag: flag, extra: view() === "tall" ? dayName(it.published) : "", open: "data-open", url: it.url, image: it.image, source: it.sourceName || it.source, published: it.published, title: it.title, summary: it.summary,
      button: '<button type="button" class="nr-save' + (on ? " on" : "") + '" ' + (on ? "data-unsave" : "data-save") + '="' + esc(it.url) + '" aria-label="' + esc((on ? "Remove from saved: " : "Save: ") + it.title) + '" title="' + (on ? "Remove from saved" : "Save") + '">' + IC.save + "</button>" }, i === 0 && view() === "thumbs");
  }
  function feed() {
    var list;
    if (src.indexOf("t:") === 0) {
      list = topics[GROUP[tab] + ":" + src.slice(2)];
      if (!list) return empty("Fetching headlines…");
    } else {
      list = items.filter(inTab);
      if (src) list = list.filter(function (i) { return i.source === src; });
    }
    if (q) list = list.filter(function (i) { return matches(i.title + " " + i.sourceName + " " + i.summary); });
    if (!list.length) return empty(q ? "Nothing matches your search." : "No news yet. Give it a moment, then press refresh.");
    var day = "";
    return '<div class="nr-feed v-' + view() + '">' + list.map(function (it, i) {
      var d = dayName(it.published), head = "";
      if (d !== day && view() !== "tall") head = '<h2 class="nr-day">' + esc(d) + "</h2>";   // tall view carries the day on each story
      day = d;
      return head + card(it, i);
    }).join("") + "</div>";
  }

  // ---- the article view ----
  function blockHtml(b) {
    if (b.t === "h") return "<h2>" + esc(b.html) + "</h2>";
    if (b.t === "q") return "<blockquote>" + esc(b.html) + "</blockquote>";
    if (b.t === "img") return '<figure><img alt="' + esc(b.alt) + '" loading="lazy" src="' + esc(b.src) + '">' + (b.cap ? "<figcaption>" + esc(b.cap) + "</figcaption>" : "") + "</figure>";
    // paragraphs keep only inline markup; links open inside Newsroom
    return "<p>" + b.html.replace(/<a data-href="([^"]*)">([\s\S]*?)<\/a>/g, function (m, h, t) { return '<a data-goto="' + esc(h) + '">' + t + "</a>"; }) + "</p>";
  }
  var NOTES = {
    subscriber: "This story is for %s subscribers, so only the intro is shown. Use Open at source to read it.",
    blocked: "%s does not let apps read its articles. Use Open at source to read it.",
    unreadable: "This page could not be turned into a clean article. Use Open at source to read it."
  };
  function articleView() {
    var a = art;
    return '<article class="nr-art glass">' +
      '<div class="nr-kicker">' + esc(a.source) + "</div>" +
      '<h1 class="nr-h1">' + esc(a.title) + "</h1>" +
      '<div class="nr-by">' + [a.byline ? "By " + a.byline : "", when(a.published)].filter(Boolean).map(function (x) { return "<span>" + esc(x) + "</span>"; }).join("") + "</div>" +
      (a.hero ? '<img class="nr-hero" alt="" src="' + esc(a.hero) + '">' : "") +
      a.blocks.map(blockHtml).join("") +
      (a.note ? '<p class="nr-note">' + esc(NOTES[a.note] ? NOTES[a.note].replace("%s", a.source) : NOTES.unreadable) + "</p>" : "") +
      "</article>";
  }

  // ---- saved ----
  function savedView() {
    if (!saved.length) return empty("Nothing saved yet. Use the bookmark on a story; it then stays readable even if the publisher removes it.");
    var list = q ? saved.filter(function (s) { return matches(s.title + " " + s.source); }) : saved;
    if (!list.length) return empty("Nothing matches your search.");
    return '<div class="nr-feed v-' + view() + '">' + list.map(function (s) {
      return tile({ open: "data-saved", url: s.url, image: s.hero, source: s.source, published: s.published, title: s.title,
        extra: Math.max(1, Math.round((s.words || 0) / 1000)) + " min read" + (kept[s.url] ? " · on this device" : ""),   // words = characters of text
        button: '<button type="button" class="nr-save danger" data-unsave="' + esc(s.url) + '" aria-label="' + esc("Remove " + s.title) + '" title="Remove">' + IC.trash + "</button>" });
    }).join("") + "</div>";
  }

  // ---- settings ----
  function settingsView() {
    var p = S.prefs || {}, chosen = new Set(p.sources && p.sources.length ? p.sources : S.sources.map(function (s) { return s.id; }));
    var groups = [{ g: "za", title: "South Africa (Front tab)" }, { g: "global", title: "Global tab" }, { g: "custom", title: "Your feeds (Front tab)" }];
    var byGroup = { za: [], global: [], custom: [] };
    S.sources.forEach(function (s) { (byGroup[s.custom ? "custom" : (s.group || "za")] || (byGroup[s.custom ? "custom" : (s.group || "za")] = [])).push(s); });
    return '<div class="nr-settings"><section class="card"><h2>Sources</h2><p class="muted">Choose the publishers on your Front and Global tabs.</p>' +
      groups.filter(function (G) { return (byGroup[G.g] || []).length; }).map(function (G) {
        return '<h3 class="nr-group">' + esc(G.title) + "</h3>" +
          (byGroup[G.g] || []).map(function (s) {
        return '<label class="nr-row"><span>' + esc(s.name) + '</span><input type="checkbox" data-src-toggle="' + esc(s.id) + '"' + (chosen.has(s.id) ? " checked" : "") + "></label>";
          }).join("");
      }).join("") +
      '<div class="nr-acts"><button class="btn primary" data-srckey>Apply</button></div></section>' +
      '<section class="card"><h2>Add a feed</h2><p class="muted">Any news site\'s RSS or Atom feed address.</p>' +
      '<label class="f">Name<input class="f" id="feedName" placeholder="My newspaper"></label>' +
      '<label class="f">Feed address<input class="f" id="feedUrl" placeholder="https://example.co.za/rss" inputmode="url" spellcheck="false"></label>' +
      '<div class="nr-acts"><button class="btn" data-feedadd>Add feed</button></div>' +
      (p.custom && p.custom.length ? '<div>' + p.custom.map(function (c) { return '<div class="nr-row"><span>' + esc(c.name) + '</span>' + icBtn("trash", ' data-feeddel="' + esc(c.url) + '"', "Remove " + c.name, "danger") + "</div>"; }).join("") + "</div>" : "") +
      "</section>" +
      '<section class="card"><h2>Offline reading</h2><p class="muted">' + (canKeep ? Object.keys(kept).length + " of " + saved.length + " saved articles are on this device and open without a connection. On an iPhone or iPad, add Newsroom to your Home Screen so they are kept." : "Not available at this address. Open Newsroom by its https address to read saved articles without a connection.") + "</p></section>" +
      '<section class="card"><h2>About</h2><p class="muted">Articles are fetched by your Umbrel and shown as clean text with their photos - no ads, cookie banners or sign-in walls. Saved articles are kept on your JoolzApp account.</p></section>' +
      '<section class="card"><h2>Account</h2><div class="nr-acts">' + (QA ? '<button class="btn" data-quick>Quick Access (PIN or pattern)</button>' : "") + '<button class="btn danger" data-signout>Sign out</button></div></section>' +
      '<section class="card"><h2>Version history</h2>' + ((ver && ver.history) || []).slice().reverse().map(function (h) { return '<p class="muted"><b>v' + esc(h.version) + "</b> " + when(h.since) + (h.notes ? "<br>" + esc(h.notes) : "") + "</p>"; }).join("") + "</section></div>";
  }

  var VIEW_NAME = { thumbs: "Thumbnails", list: "List", tiles: "Filled tiles", tall: "Full screen" };
  var ic = function (d) { return '<svg viewBox="0 0 24 24">' + d + "</svg>"; };
  var VIEW_ICON = {
    thumbs: ic('<path d="M4 6h9M4 10h7M4 15h9M4 19h7"/><rect x="16" y="4.5" width="4.5" height="6" rx="1"/><rect x="16" y="13.5" width="4.5" height="6" rx="1"/>'),
    list: ic('<path d="M4 6h16M4 10h16M4 14h16M4 18h16"/>'),
    tiles: ic('<rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/>'),
    tall: ic('<rect x="6" y="3.5" width="12" height="17" rx="2"/><path d="M9 15h6M9 17.5h4"/>')
  };
  function toolbar() {
    var list = !reading, news = list && tab !== "saved";
    toolbarEl.hidden = settings;
    el("tbSource").hidden = !news; el("tbRefresh").hidden = !news || settings; box.hidden = !list;
    var vb = el("tbView"), v = view();
    vb.hidden = !list; vb.innerHTML = VIEW_ICON[v];
    vb.title = "Change view"; vb.setAttribute("aria-label", "Change view, now " + VIEW_NAME[v]);
    document.documentElement.classList.toggle("nr-snap", list && !settings && v === "tall");
    el("tbBack").hidden = list; el("tbGap").hidden = list;
    var save = el("tbSave"), open = el("tbOpen");
    save.hidden = open.hidden = list || !art;
    if (!list && art) {
      var on = isSaved(reading.url);
      save.removeAttribute("data-save"); save.removeAttribute("data-unsave");
      save.setAttribute(on ? "data-unsave" : "data-save", reading.url);
      save.setAttribute("aria-pressed", on);
      save.setAttribute("aria-label", on ? "Remove from saved" : "Save this article");
      save.querySelector("span").textContent = on ? "Saved" : "Save";
      open.href = art.realUrl || reading.url;
    }
  }
  function render() {
    if (!S) return;
    menubar.hidden = settings;
    toolbar();
    gear.setAttribute("aria-pressed", settings);
    menubar.querySelectorAll("[data-tab]").forEach(function (b) { b.setAttribute("aria-selected", b.dataset.tab === tab); });
    if (settings && document.activeElement && /^feed/.test(document.activeElement.id)) return;   // don't pull the form away while typing
    if (settings) { document.documentElement.classList.remove("nr-snap"); main.innerHTML = settingsView(); return; }
    if (reading) { main.innerHTML = art ? articleView() : empty("Reading…"); return; }
    main.innerHTML = (offline ? '<p class="nr-offline">Offline: your saved articles and the last headlines.</p>' : "") + (tab === "saved" ? savedView() : feed());
    // the toolbar's source dropdown
    var lbl = document.querySelector(".mb-select .mb-label"), menu = document.querySelector("[data-menu-for=source]");
    var g = GROUP[tab] || "za";
    function option(id, name) { return '<button type="button" class="mb-item" role="option" data-pick="' + esc(id) + '" aria-selected="' + (src === id) + '">' + esc(name) + "</button>"; }
    var subjects = (S.topics || []).map(function (t) { return { id: "t:" + t.id, name: t.name }; });
    var publishers = S.sources.filter(function (s) { return (s.group || "za") === g; });
    if (menu) menu.innerHTML = option("", "All sources") +
      (subjects.length ? '<div class="nr-head">Subjects</div>' + subjects.map(function (t) { return option(t.id, t.name); }).join("") : "") +
      '<div class="nr-head">Publishers</div>' + publishers.map(function (s) { return option(s.id, s.name); }).join("");
    if (lbl) lbl.textContent = (subjects.concat(publishers).filter(function (s) { return s.id === src; })[0] || { name: "All sources" }).name;
  }
  function loadTopic(refresh) {
    var g = GROUP[tab], t = src.slice(2), key = g + ":" + t;
    return api("GET", "api/topic?g=" + g + "&t=" + encodeURIComponent(t) + (refresh ? "&refresh=1" : "")).then(function (j) { topics[key] = j.items || []; render(); }).catch(function (e) { topics[key] = topics[key] || []; render(); oops(e); });
  }
  function load(refresh) {
    clearTimeout(timer);
    return api("GET", "api/state" + (refresh ? "?refresh=1" : "")).then(function (j) {
      var first = !S;
      S = j; items = j.items || []; saved = j.saved || [];
      offline = !!j._offline;
      if (first && offline) { tab = "saved"; if (canKeep) caches.open("nr-saved").then(function (c) { saved.forEach(function (s) { c.match(abs("api/saved/article?url=" + encodeURIComponent(s.url)), { ignoreVary: true }).then(function (r) { if (r) { kept[s.url] = 1; if (tab === "saved" && !reading) render(); } }); }); }); }
      if (first) start();
      if (window.JZBar) JZBar.setUser({ name: S.user.name });
      render();
      syncOffline();
      if (!items.length && !refresh) timer = setTimeout(function () { load(true); }, 8000);   // first fetch still warming up
    }).catch(oops);
  }
  function start() {
    var mine = pref("newsroom") || {};
    if (mine.theme !== undefined && window.JZTheme) JZTheme.set(mine.theme, true);   // the theme choice follows the account
    var pr = S.prefs || (S.prefs = {}), t = Date.now();
    if (!pr.visit || t - pr.visit > 30 * 60000) { since = pr.visit || t - 86400000; savePref({ visit: t, since: since }); }   // a new visit
    else since = pr.since || pr.visit;
    if (QA) QA.offer();
  }

  // ---- reading an article ----
  function openArticle(url) {
    if (offline && isSaved(url)) { markRead(url); return openSaved(url); }
    if (!reading) listY = window.scrollY;
    markRead(url);
    reading = { url: url }; art = null; render();
    window.scrollTo(0, 0);
    return api("GET", "api/article?url=" + encodeURIComponent(url)).then(function (a) {
      if (!reading || reading.url !== url) return;
      art = a; render();
    }).catch(function (e) {
      reading = null;
      if (e.code === "unreadable") toast("That page could not be read.");
      else oops(e);
      render();
    });
  }
  function openSaved(url) {
    if (!reading) listY = window.scrollY;
    reading = { url: url }; art = null; render();
    window.scrollTo(0, 0);
    return api("GET", "api/saved/article?url=" + encodeURIComponent(url)).then(function (a) {
      if (!reading || reading.url !== url) return;
      art = a; art.realUrl = url; render();
    }).catch(function (e) { reading = null; oops(e); render(); });
  }
  function saveArticle(url) {
    return api("POST", "api/save", { url: url }).then(function (j) { saved = j.saved || saved; toast("Saved"); render(); syncOffline(); }).catch(oops);
  }
  function unsave(url) {
    return api("POST", "api/unsave", { url: url }).then(function (j) { saved = j.saved || []; toast("Removed"); render(); syncOffline(); }).catch(oops);
  }
  function savePref(next) { return api("POST", "api/prefs", next).then(function (j) { if (j.prefs) { var mine = S.prefs || {}; S.prefs = j.prefs; ["view", "read", "visit", "since"].forEach(function (k) { if (next[k] === undefined && mine[k] !== undefined) S.prefs[k] = mine[k]; }); } }).catch(function () {}); }

  document.addEventListener("keydown", function (e) { if ((e.key === "Enter" || e.key === " ") && e.target.matches("[role=button]")) { e.preventDefault(); e.target.click(); } });
  document.addEventListener("click", function (e) {
    var t = e.target.closest("[data-tab],[data-settings],[data-open],[data-saved],[data-back],[data-save],[data-unsave],[data-goto],[data-quick],[data-signout],[data-srckey],[data-feedadd],[data-feeddel],[data-pick],[data-logout]");
    if (!t) return;
    var d = t.dataset;
    if (d.tab) { reading = null; tab = d.tab; settings = false; src = ""; render(); window.scrollTo(0, 0); }
    else if (t.hasAttribute("data-settings")) { reading = null; settings = !settings; render(); if (settings && !ver) api("GET", "api/version").then(function (v) { ver = v; if (settings) render(); }).catch(function () {}); }
    else if (d.open) openArticle(d.open);
    else if (d.saved) openSaved(d.saved);
    else if (t.hasAttribute("data-back")) { reading = null; render(); window.scrollTo(0, listY); }
    else if (d.save) saveArticle(d.save);
    else if (d.unsave) unsave(d.unsave);
    else if (d.goto) openArticle(d.goto);   // a link inside an article: read it here too
    else if (t.hasAttribute("data-quick")) QA.manage();
    else if (t.hasAttribute("data-signout") || t.hasAttribute("data-logout")) forget().then(function () { return api("POST", "api/account/logout"); }).catch(function () {}).then(function () { try { localStorage.removeItem("gd.token"); sessionStorage.removeItem("gd.token"); } catch (x) {} location.reload(); });
    else if (t.hasAttribute("data-srckey")) {
      var on = [].slice.call(document.querySelectorAll("[data-src-toggle]:checked")).map(function (c) { return c.dataset.srcToggle; });
      savePref({ sources: on }).then(function () { toast("Sources saved"); load(true); });
    }
    else if (t.hasAttribute("data-feedadd")) {
      var name = el("feedName").value.trim(), url = el("feedUrl").value.trim();
      if (!name || !/^https?:\/\//.test(url)) return toast("Give the feed a name and address.");
      var custom = ((S.prefs && S.prefs.custom) || []).concat([{ name: name, url: url }]);
      savePref({ custom: custom }).then(function () { el("feedName").value = ""; el("feedUrl").value = ""; toast("Feed added"); load(true).then(function () { settings = true; render(); }); });
    }
    else if (d.feeddel) {
      var keep = ((S.prefs && S.prefs.custom) || []).filter(function (c) { return c.url !== d.feeddel; });
      savePref({ custom: keep }).then(function () { toast("Feed removed"); load(true).then(function () { settings = true; render(); }); });
    }
    else if (d.pick !== undefined && d.pick !== null) { src = d.pick; render(); window.scrollTo(0, 0); if (src.indexOf("t:") === 0) loadTopic(); }
  });
  document.addEventListener("error", function (e) {
    var i = e.target; if (!i.matches || !i.matches(".nr-img,.nr-hero,.nr-art figure img")) return;
    var t = i.dataset.thumb;
    if (t && i.getAttribute("src") !== t) { i.src = t; return; }   // the feed's picture failed: ask the app for another
    (i.closest("figure") || i).remove();
  }, true);
  el("tbView").addEventListener("click", function () {
    var v = VIEWS[(VIEWS.indexOf(view()) + 1) % VIEWS.length];
    S.prefs = S.prefs || {}; S.prefs.view = v; savePref({ view: v });
    render(); window.scrollTo(0, 0); toast(VIEW_NAME[v] + " view");
  });
  box.addEventListener("input", function () { q = box.value.trim(); if (!reading && !settings) render(); });
  // ---- refresh: a button in the top bar with a mouse, pull the feed down on a touch screen ----
  var busy = false, pull = document.createElement("div"), from = null, pulled = 0, PULL = 70;
  pull.className = "nr-pull"; pull.hidden = true; pull.setAttribute("aria-hidden", "true");
  pull.innerHTML = '<svg viewBox="0 0 24 24"><path d="M20 12a8 8 0 1 1-2.5-5.8"/><path d="M20 4v4h-4"/></svg>';
  document.body.appendChild(pull);
  function canRefresh() { return !!S && !reading && !settings && tab !== "saved"; }
  function refresh() {
    if (busy || !canRefresh()) return;
    busy = true; el("tbRefresh").classList.add("spin"); pull.classList.add("spin");
    (src.indexOf("t:") === 0 ? loadTopic(true) : load(true)).then(function () {
      busy = false; pulled = 0; el("tbRefresh").classList.remove("spin"); pull.classList.remove("spin"); pull.hidden = true;
    });
  }
  function drawPull(px) {
    pull.hidden = px <= 0;
    pull.style.transform = "translate(-50%," + Math.min(px, PULL + 20) / 2 + "px)";
    pull.firstChild.style.transform = "rotate(" + px * 3 + "deg)";
    pull.classList.toggle("ready", px >= PULL);
  }
  el("tbRefresh").addEventListener("click", refresh);
  document.addEventListener("touchstart", function (e) {
    from = !busy && canRefresh() && e.touches.length === 1 && window.scrollY <= 0 && !e.target.closest(".jz-dock,.mb-menu,dialog") ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null;
    pulled = 0;
  }, { passive: true });
  document.addEventListener("touchmove", function (e) {
    if (!from) return;
    var dx = e.touches[0].clientX - from.x, dy = e.touches[0].clientY - from.y;
    if (window.scrollY > 0 || Math.abs(dx) > Math.abs(dy)) { from = null; pulled = 0; return drawPull(0); }
    pulled = Math.max(0, dy); drawPull(pulled);
  }, { passive: true });
  function release(go) { if (!from) return; from = null; if (go && pulled >= PULL) { drawPull(PULL); refresh(); } else drawPull(0); }
  document.addEventListener("touchend", function () { release(true); });
  document.addEventListener("touchcancel", function () { release(false); });
  window.addEventListener("jz-theme", function (e) { savePref({ theme: e.detail }); });
  window.addEventListener("offline", function () { offline = true; if (S) render(); });
  window.addEventListener("online", function () { if (S) load(true); });
  load();
})();
