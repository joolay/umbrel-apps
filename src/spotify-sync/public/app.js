(function () {
  "use strict";
  var S = null, tab = "playlists", settings = false, timer = 0, ver = null;
  var searchQ = "", searchRes = null, searchBusy = false;   // Search tab: the query, its results and a spinner flag
  var main = document.getElementById("main"), dlg = document.getElementById("dlg");
  var gear = document.querySelector("[data-settings]"), menubar = document.querySelector(".menubar");
  var token = function () { try { return localStorage.getItem("gd.token") || sessionStorage.getItem("gd.token") || ""; } catch (e) { return ""; } };
  function api(method, path, body) {
    var h = {}; if (token()) h["x-gd-token"] = token(); if (method !== "GET") h["content-type"] = "application/json";
    return fetch(path.replace(/^\//, ""), { method: method, headers: h, body: method === "GET" ? undefined : JSON.stringify(body || {}) }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) { if (r.ok) return j; var e = new Error(j.message || "Error " + r.status); e.status = r.status; throw e; });
    });
  }
  var QA = window.JZQuick ? JZQuick({ app: "spotify-sync", name: "Spotify Sync", request: api }) : null;
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return "&#" + c.charCodeAt(0) + ";"; }); }
  function pref(k) { return S && S.user && S.user.prefs ? S.user.prefs[k] : undefined; }
  // Dates follow the account's regional settings; DD/MM/YYYY and 24-hour when unset.
  function when(iso) {
    if (!iso) return "Not synced";
    var d = new Date(iso), p = function (n) { return (n < 10 ? "0" : "") + n; }, f = pref("dateFormat") || "DD/MM/YYYY";
    var date = f.replace("YYYY", d.getFullYear()).replace("MM", p(d.getMonth() + 1)).replace("DD", p(d.getDate()));
    var time = String(pref("timeFormat") || "24").indexOf("12") === 0 ? d.toLocaleTimeString("en-ZA", { hour: "numeric", minute: "2-digit", hour12: true }) : p(d.getHours()) + ":" + p(d.getMinutes());
    return date + " " + time;
  }
  function img(url) { return url ? '<img class="ss-art" loading="lazy" alt="" src="' + esc(url) + '">' : '<span class="ss-art"></span>'; }
  function toast(msg) { var t = document.createElement("div"); t.className = "toast"; t.textContent = msg; document.body.appendChild(t); setTimeout(function () { t.remove(); }, 3500); }
  var oops = function (e) { if (e.status === 401) location.reload(); else toast(e.message); };

  // Playback inside the app: Spotify's Web Playback SDK turns this page into a Spotify player (Premium, https).
  var player = null, device = "", playErr = "", paused = true, pos = 0, dur = 0;
  var ICON = { play: '<svg viewBox="0 0 24 24"><path d="M7 5v14l12-7z"/></svg>', pause: '<svg viewBox="0 0 24 24"><path d="M7 5h4v14H7zM13 5h4v14h-4z"/></svg>' };
  function el(id) { return document.getElementById(id); }
  function setupPlayer() {
    if (player || !S.connected || el("sdk")) return;
    if (window.isSecureContext === false) { playErr = "Playing needs the app's https address."; return; }
    window.onSpotifyWebPlaybackSDKReady = function () {
      player = new Spotify.Player({ name: "Spotify Sync", volume: 0.8, getOAuthToken: function (cb) { api("GET", "api/spotify/token").then(function (j) { cb(j.token); }).catch(oops); } });
      player.addListener("ready", function (d) { device = d.device_id; playErr = ""; });
      player.addListener("not_ready", function () { device = ""; });
      player.addListener("account_error", function () { playErr = "Playing needs Spotify Premium."; toast(playErr); });
      player.addListener("initialization_error", function () { playErr = "This browser can't play Spotify."; toast(playErr); });
      player.addListener("authentication_error", function () { playErr = "Disconnect and connect Spotify again to allow playing."; toast(playErr); });
      player.addListener("playback_error", function (e) { toast(e.message); });
      player.addListener("autoplay_failed", function () { toast("Press play to start."); });
      player.addListener("player_state_changed", nowPlaying);
      player.connect();
    };
    var s = document.createElement("script"); s.id = "sdk"; s.src = "https://sdk.scdn.co/spotify-player.js"; s.onerror = function () { playErr = "Can't reach Spotify's player."; s.remove(); }; document.body.appendChild(s);
  }
  function nowPlaying(st) {
    var t = st && st.track_window && st.track_window.current_track;
    el("player").hidden = !t; document.body.classList.toggle("playing", !!t);
    if (!t) return;
    paused = st.paused; pos = st.position; dur = st.duration;
    el("pArt").src = (t.album.images[0] || {}).url || ""; el("pTitle").textContent = t.name; el("pArtist").textContent = t.artists.map(function (a) { return a.name; }).join(", ");
    el("pPlay").innerHTML = paused ? ICON.play : ICON.pause; progress();
  }
  function progress() { el("pPos").style.width = (dur ? Math.min(100, pos / dur * 100) : 0) + "%"; }
  setInterval(function () { if (!paused) { pos += 1000; progress(); } }, 1000);
  function play(type, id, track) {
    if (playErr || !device) return toast(playErr || "The player is still starting. Try again in a moment.");
    player.activateElement();   // iPhone and iPad only allow sound from inside the tap
    api("POST", "api/play", { device: device, type: type, id: id, track: track || "" }).catch(oops);
  }
  function playBtn(type, id, name) { return '<button class="btn small primary" data-play="' + type + '" data-id="' + esc(id) + '" aria-label="Play ' + esc(name) + '">Play</button>'; }

  function overview() {
    var j = S.job, st = S.stats;
    return '<section class="card"><div class="ss-stats"><div><b>' + st.playlists + '</b>Playlists</div><div><b>' + st.albums + '</b>Albums</div><div><b>' + st.tracks + '</b>Songs listed</div></div>' +
      '<div class="ss-head"><p class="muted">' + (j.running ? "Syncing: " + esc(j.label) + (j.total ? " (" + j.done + " of " + j.total + ")" : "") : j.message ? esc(j.message) : j.finishedAt ? "Last sync " + when(j.finishedAt) : S.connected ? "Connected to Spotify" + (S.spotifyName ? " as " + esc(S.spotifyName) : "") : "Spotify is not connected yet") + '</p>' +
      (S.connected ? '<button class="btn primary" data-sync="all"' + (j.running ? " disabled" : "") + ">Sync all</button>" : '<button class="btn primary" data-open-settings>Connect Spotify</button>') + "</div>" +
      (j.running && j.total ? '<div class="ss-bar"><i style="width:' + Math.round(j.done / j.total * 100) + '%"></i></div>' : "") + "</section>";
  }
  function playlists() {
    if (!S.playlists.length) return '<p class="muted">No playlists yet.</p>';
    return '<div class="ss-grid">' + S.playlists.map(function (p) {
      return '<article class="card ss-item"><div data-list="' + esc(p.id) + '" role="button" tabindex="0" aria-label="Show songs in ' + esc(p.name) + '">' + img(p.art) + "</div><strong>" + esc(p.name) + "</strong><small>" +
        (p.readable ? p.total + " songs</small><small>" + when(p.synced_at) : "By " + esc(p.owner) + " · cover only") + "</small>" +
        '<div class="ss-two">' + playBtn("playlist", p.id, p.name) + (p.readable ? '<button class="btn small" data-sync="' + esc(p.id) + '"' + (S.job.running ? " disabled" : "") + ">Sync</button>" : "") + "</div></article>";
    }).join("") + "</div>";
  }
  function albums() {
    if (!S.albums.length) return '<p class="muted">No saved albums yet.</p>';
    return '<div class="ss-grid">' + S.albums.map(function (a) { return '<article class="card ss-item">' + img(a.art) + "<strong>" + esc(a.name) + "</strong><small>" + esc(a.artist) + "</small><small>" + a.total + " songs · " + esc(String(a.released).slice(0, 4)) + "</small>" + playBtn("album", a.id, a.name) + "</article>"; }).join("") + "</div>";
  }
  // Search tab: one box, two answers (the saved library and all of Spotify). Spotify results can be saved or added to a playlist.
  function searchView() {
    var mine = S.playlists.filter(function (p) { return p.readable; });
    var local = searchRes && searchRes.local, sp = searchRes && searchRes.spotify;
    var secs = function (ms) { var s = Math.round((ms || 0) / 1000); return Math.floor(s / 60) + ":" + ("0" + s % 60).slice(-2); };
    var row = function (t, right) { return '<div class="ss-track"><img alt="" loading="lazy" src="' + esc(t.art || "") + '"><div>' + esc(t.title) + "<small>" + esc(t.artist) + " · " + esc(t.album || "") + "</small></div><small>" + secs(t.duration_ms) + "</small>" + right + "</div>"; };
    return '<section class="card"><div class="ss-search"><input class="f" id="sq" placeholder="Songs, artists, albums…" value="' + esc(searchQ) + '" aria-label="Search songs" enterkeyhint="search"><button class="btn primary" data-search' + (searchBusy ? " disabled" : "") + ">" + (searchBusy ? "Searching…" : "Search") + "</button></div>" +
      (searchRes ? '<div class="ss-head"><h2>In your library</h2></div>' +
        (local.tracks.length ? local.tracks.map(function (t) { return row(t, playBtn("album", t.album_id || "", t.title)); }).join("") : '<p class="muted">No saved songs match.</p>') +
        (local.playlists.length || local.albums.length ? '<p class="muted">Also: ' + local.playlists.map(function (p) { return "playlist " + esc(p.name); }).concat(local.albums.map(function (a) { return "album " + esc(a.name); })).join(", ") + "</p>" : "") +
        '<div class="ss-head"><h2>On Spotify</h2></div>' +
        (searchRes.spotifyError ? '<p class="muted">' + esc(searchRes.spotifyError) + "</p>" :
          !sp.length ? '<p class="muted">Nothing found on Spotify.</p>' :
            '<label class="f">Add songs to<select class="f" id="addto">' + (mine.length ? mine.map(function (p) { return '<option value="' + esc(p.id) + '">' + esc(p.name) + "</option>"; }).join("") : '<option value="">No playlists you can edit</option>') + "</select></label>" +
            sp.map(function (t) { return row(t, '<div class="ss-two"><button class="btn small" data-add="' + esc(t.id) + '">Add</button><button class="btn small" data-save-song="' + esc(t.id) + '">Save</button></div>'); }).join("")) :
        '<p class="muted">Search your saved songs and all of Spotify. Save a song to add just that one to your library, or Add it to one of your playlists (Spotify itself changes too).</p>') + "</section>";
  }
  function settingsView() {
    return '<section class="card"><h2>Spotify</h2>' + (S.connected ? '<p class="muted">Connected' + (S.spotifyName ? " as " + esc(S.spotifyName) : "") + '.</p><div class="ss-acts"><button class="btn" data-sync="lists">Refresh lists</button><button class="btn danger" data-disconnect>Disconnect</button></div>' :
      '<p class="muted">1. At developer.spotify.com create an app and add this Redirect URI:</p><code class="ss-code">' + esc(S.redirectUri) + "</code>" +
      (S.redirectUri.indexOf("https://") ? '<p class="muted">Spotify only accepts https. Open this app on its https (Tailscale) address to connect.</p>' : "") +
      '<label class="f">2. Client ID<input class="f" id="cid" autocomplete="off" spellcheck="false" value="' + esc(S.clientId) + '"></label><div class="ss-acts"><button class="btn primary" data-connect>Save and connect</button></div>') + "</section>" +
      '<section class="card"><h2>No offline music</h2><p class="muted">Songs play here by streaming from Spotify (Premium, internet needed). This app saves playlists, album and song details and artwork. Spotify does not let any app download the songs, even with Premium.</p></section>' +
      '<section class="card"><h2>Account</h2><div class="ss-acts">' + (QA ? '<button class="btn" data-quick>Quick Access (PIN or pattern)</button>' : "") + '<button class="btn danger" data-signout>Sign out</button></div></section>' +
      '<section class="card"><h2>Version history</h2>' + ((ver && ver.history) || []).slice().reverse().map(function (h) { return '<p class="muted"><b>v' + esc(h.version) + "</b> " + when(h.since) + (h.notes ? "<br>" + esc(h.notes) : "") + "</p>"; }).join("") + "</section>";
  }
  function render() {
    if (!S) return;
    menubar.hidden = settings; gear.setAttribute("aria-pressed", settings);
    if (settings && document.activeElement && document.activeElement.id === "cid") return;
    if (!settings && tab === "search" && document.activeElement && document.activeElement.id === "sq") return;   // keep typing while the page refreshes behind
    menubar.querySelectorAll("[data-tab]").forEach(function (b) { b.setAttribute("aria-selected", b.dataset.tab === tab); });
    main.innerHTML = settings ? settingsView() : overview() + (tab === "albums" ? albums() : tab === "search" ? searchView() : playlists());
  }
  function load() {
    clearTimeout(timer);
    return api("GET", "api/state").then(function (j) { var first = !S; S = j; if (first) start(); setupPlayer(); render(); if (j.job.running) timer = setTimeout(load, 2000); }).catch(oops);
  }
  function start() {
    var mine = pref("spotify-sync") || {};
    if (mine.tab) tab = mine.tab;
    if (window.JZTheme && mine.theme !== undefined) JZTheme.set(mine.theme, true);
    if (window.JZBar) JZBar.setUser({ name: S.user.name });
    if (!S.connected) settings = true;
    if (/spotify=failed/.test(location.search)) toast("Spotify did not connect. Try again.");
    if (location.search) history.replaceState(null, "", location.pathname);
    if (QA) QA.offer();
  }
  function closePanes() { if (dlg.open) dlg.close(); if (document.activeElement) document.activeElement.blur(); }
  function showList(id) {
    var p = S.playlists.filter(function (x) { return x.id === id; })[0];
    api("GET", "api/tracks?playlist=" + encodeURIComponent(id)).then(function (j) {
      dlg.innerHTML = '<div class="ss-head" style="margin:0 0 8px"><h2>' + esc(p.name) + '</h2><button class="btn small" data-close>Close</button></div>' +
        (j.tracks.length ? '<div class="ss-acts" style="margin-top:0"><button class="btn small" data-find>Add songs</button></div>' + j.tracks.map(function (t) { var s = Math.round(t.duration_ms / 1000); return '<div class="ss-track" role="button" tabindex="0" data-play="playlist" data-id="' + esc(id) + '" data-track="' + esc(t.id) + '"><img alt="" loading="lazy" src="' + esc(t.art) + '"><div>' + esc(t.title) + "<small>" + esc(t.artist) + " · " + esc(t.album) + "</small></div><small>" + Math.floor(s / 60) + ":" + ("0" + s % 60).slice(-2) + '</small><button class="btn small danger" data-remove="' + esc(t.id) + '" data-pl="' + esc(id) + '" aria-label="Remove ' + esc(t.title) + ' from this playlist">✕</button></div>'; }).join("") :
          '<p class="muted">' + (p.readable ? "Press Sync to list its songs." : "Spotify only shares the songs of playlists you own or help edit.") + "</p>");
      if (!dlg.open) dlg.show();   // not modal, so the player stays usable
    }).catch(oops);
  }
  function runSearch() {
    var i = document.getElementById("sq"); searchQ = (i ? i.value : searchQ).trim();
    if (!searchQ || searchBusy) return;
    searchBusy = true; render();
    api("GET", "api/search?q=" + encodeURIComponent(searchQ)).then(function (j) { searchRes = j; }).catch(oops).then(function () { searchBusy = false; render(); });
  }
  function savePref(b) { api("POST", "api/prefs", b).catch(function () {}); }
  document.addEventListener("click", function (e) {
    var t = e.target.closest("[data-tab],[data-settings],[data-open-settings],[data-sync],[data-list],[data-close],[data-play],[data-ctl],[data-connect],[data-disconnect],[data-quick],[data-signout],[data-logout],[data-search],[data-add],[data-save-song],[data-remove],[data-find]");
    if (!t) return;
    var d = t.dataset;
    if (d.play) play(d.play, d.id, d.track);
    else if (d.ctl) { if (player) player[d.ctl](); }
    else if (t.hasAttribute("data-search")) runSearch();
    else if (d.saveSong) api("POST", "api/track", { id: d.saveSong }).then(function (j) { toast("Saved " + (j.track && j.track.title || "song")); load(); }).catch(oops);
    else if (d.add) { var sel = document.getElementById("addto"); api("POST", "api/playlist/add", { playlist: sel ? sel.value : "", track: d.add }).then(function () { toast("Added to playlist"); }).catch(oops); }
    else if (d.remove) { var pl = d.pl; if (confirm("Remove this song from the playlist?")) api("POST", "api/playlist/remove", { playlist: pl, track: d.remove }).then(function () { toast("Removed"); showList(pl); load(); }).catch(oops); }
    else if (t.hasAttribute("data-find")) { dlg.close(); tab = "search"; settings = false; searchRes = null; render(); var q = document.getElementById("sq"); if (q) q.focus(); }
    else if (d.tab) { closePanes(); tab = d.tab; settings = false; savePref({ tab: tab }); render(); }
    else if (t.hasAttribute("data-settings") || t.hasAttribute("data-open-settings")) { closePanes(); settings = t.hasAttribute("data-open-settings") || !settings; render(); if (settings && !ver) api("GET", "api/version").then(function (v) { ver = v; render(); }).catch(function () {}); }
    else if (d.sync) api("POST", "api/sync", { what: d.sync }).then(load).catch(oops);
    else if (d.list) showList(d.list);
    else if (t.hasAttribute("data-close")) dlg.close();
    else if (t.hasAttribute("data-connect")) api("POST", "api/spotify/client", { clientId: document.getElementById("cid").value }).then(function () { return api("POST", "api/spotify/connect"); }).then(function (j) { location.href = j.url; }).catch(oops);
    else if (t.hasAttribute("data-disconnect")) { if (confirm("Disconnect Spotify? What is already saved stays.")) { if (player) { player.disconnect(); nowPlaying(null); } api("POST", "api/spotify/disconnect").then(function () { location.reload(); }).catch(oops); } }
    else if (t.hasAttribute("data-quick")) QA.manage();
    else api("POST", "api/account/logout").catch(function () {}).then(function () { try { localStorage.removeItem("gd.token"); sessionStorage.removeItem("gd.token"); } catch (x) {} location.reload(); });
  });
  window.addEventListener("jz-theme", function (e) { savePref({ theme: e.detail }); });
  document.addEventListener("keydown", function (e) { if (e.key === "Enter" && e.target && e.target.id === "sq") runSearch(); });
  load();
})();
