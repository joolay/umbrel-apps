(function () {
  "use strict";
  var songs = [], songsKey = "", found = null, shown = [], q = "", view = null, S = null, tab = "playlists", settings = false, timer = 0, ver = null;
  var lastZip = "";   // the save job we already offered to this device
  var queue = [], qi = -1;   // the app's own play queue: songs in order, which one is playing
  try { queue = JSON.parse(localStorage.getItem("ssQueue") || "[]"); } catch (e) {}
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
    // The top bar's play/pause button mirrors the player; a finished queue song moves the queue on.
    var tb = el("tbPlay"); if (tb) { tb.hidden = !t; tb.setAttribute("aria-label", paused ? "Play" : "Pause"); }
    var ico = el("tbPlayIco"); if (ico && t) ico.innerHTML = paused ? '<path d="M7 5v14l12-7z"/>' : '<path d="M7 5h4v14H7zM13 5h4v14h-4z"/>';
    if (t && qi >= 0 && qi < queue.length) {
      var want = "spotify:track:" + queue[qi].id, got = (st.track_window.current_track.uri || "");
      if (got !== want) { qi = queue.findIndex(function (s, i) { return i > qi && "spotify:track:" + s.id === got; }); drawQueue(); }   // someone skipped ahead
      if (st.paused && st.position === 0 && pos && dur && pos >= dur - 2000) nextInQueue();
    }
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

  // The queue: kept on this device, played one song at a time, editable from the top bar's queue button.
  var qOpen = false;
  function keepQueue() { try { localStorage.setItem("ssQueue", JSON.stringify(queue)); } catch (e) {} var n = el("tbQueueN"), b = el("tbQueue"); if (b) b.hidden = !S; if (n) { n.hidden = !queue.length; n.textContent = queue.length; } }
  function nextInQueue() { if (qi + 1 < queue.length) playQueue(qi + 1); else { qi = -1; drawQueue(); } }
  function playQueue(i) { qi = i; drawQueue(); play("track", queue[i].id); }
  function addToQueue(t) { queue.push({ id: t.id, title: t.title, artist: t.artist, art: t.art || "", dur: t.duration_ms || 0 }); keepQueue(); drawQueue(); toast("Added to queue"); }
  function drawQueue() {
    var d = el("dlg");
    if (qOpen) {
      d.innerHTML = '<div class="ss-head" style="margin:0 0 8px"><h2>Queue</h2><div class="ss-two"><button class="btn small danger" data-qclear>Clear</button><button class="btn small" data-close>Close</button></div></div>' +
        (queue.length ? queue.map(function (s, i) {
          return '<div class="ss-track"><img alt="" loading="lazy" src="' + esc(s.art) + '"><div>' + esc(s.title) + "<small>" + esc(s.artist) + (i === qi ? " · playing" : "") + "</small></div>" +
            '<div class="ss-two"><button class="btn small" data-qplay="' + i + '">Play</button><button class="btn small" data-qup="' + i + '"' + (i ? "" : " disabled") + '>↑</button><button class="btn small" data-qdown="' + i + '"' + (i + 1 < queue.length ? "" : " disabled") + '>↓</button><button class="btn small danger" data-qdel="' + i + '">✕</button></div></div>';
        }).join("") : '<p class="muted">The queue is empty. Add songs from their details view.</p>');
      if (!d.open) d.show();
    }
    keepQueue();
  }

  // Saving songs as music files: format, bitrate and where they go. The same three picks serve a song, a playlist or an album.
  function savePicks(what, id) {
    return '<div class="ss-dl"><label class="f">Format<select class="f" id="dlf">' + ["mp3", "m4a", "opus", "flac", "wav"].map(function (f) { return '<option' + (f === "mp3" ? " selected" : "") + ">" + f + "</option>"; }).join("") + '</select></label>' +
      '<label class="f">Bitrate<select class="f" id="dlr">' + [128, 192, 256, 320].map(function (r) { return '<option' + (r === 192 ? " selected" : "") + ">" + r + "</option>"; }).join("") + '</select></label>' +
      '<label class="f">Save to<select class="f" id="dld"><option value="umbrel">Umbrel folder</option><option value="device">This device</option></select></label>' +
      '<button class="btn primary" data-save="' + esc(what) + '" data-id="' + esc(id) + '">Save</button></div>';
  }
  function picks() { var f = document.getElementById("dlf"), r = document.getElementById("dlr"), d = document.getElementById("dld"); return { format: f ? f.value : "mp3", rate: r ? +r.value : 192, dest: d ? d.value : "umbrel" }; }
  function startSave(what, id) {
    var p = picks();
    api("POST", "api/save", { kind: what, id: id, format: p.format, rate: p.rate, dest: p.dest }).then(function () { toast("Saving started"); load(); }).catch(oops);
  }

  var box = document.getElementById("q");
  function match() { var words = q.toLowerCase().split(/\s+/); return function (x) { var s = [x.title, x.name, x.artist, x.album, x.owner].join(" ").toLowerCase(); return words.every(function (w) { return s.indexOf(w) >= 0; }); }; }
  function clock(ms) { var s = Math.round(ms / 1000); return Math.floor(s / 60) + ":" + ("0" + s % 60).slice(-2); }
  function remember(list) { return list.map(function (t) { return shown.push(t) - 1; }); }
  function rows(list) {
    var at = remember(list);
    return list.map(function (t, i) { return '<div class="ss-track" role="button" tabindex="0" data-song="' + at[i] + '"><img alt="" loading="lazy" src="' + esc(t.art) + '"><div>' + esc(t.title) + "<small>" + esc(t.artist) + " · " + esc(t.album) + "</small></div><small>" + clock(t.duration_ms) + "</small></div>"; }).join("");
  }
  var LIMIT = 200;   // keeps big libraries quick; search narrows it down
  function songList(list, empty) {
    if (!list.length) return '<p class="muted">' + empty + "</p>";
    return '<section class="card ss-list">' + rows(list.slice(0, LIMIT)) + "</section>" + (list.length > LIMIT ? '<p class="muted">Showing ' + LIMIT + " of " + list.length + ". Search to find the rest.</p>" : "");
  }
  function results() {
    var m = match(), pl = S.playlists.filter(m), al = S.albums.filter(m);
    return "<h2>Songs in your library</h2>" + songList(songs.filter(m), "No songs match.") +
      (pl.length ? "<h2>Playlists</h2>" + playlists(pl) : "") + (al.length ? "<h2>Albums</h2>" + albums(al) : "") +
      (S.connected ? "<h2>On Spotify</h2>" + (found === null ? '<button class="btn" data-find>Search all of Spotify</button>' : songList(found, "Nothing found on Spotify.")) : "");
  }
  // One song: its cover, details, play and download.
  function showSong(i) {
    var t = shown[i]; if (!t) return;
    qOpen = false;
    var mine = songs.some(function (x) { return x.id === t.id; });
    var get = function (what, label) { return '<a class="btn" download href="api/download?track=' + esc(t.id) + "&what=" + what + '">' + label + "</a>"; };
    var minePls = S.playlists.filter(function (p) { return p.readable; });
    dlg.innerHTML = '<div class="ss-head" style="margin:0 0 10px">' + (view ? '<button class="btn small" data-back>Back</button>' : "<span></span>") + '<button class="btn small" data-close>Close</button></div>' +
      '<div class="ss-song">' + img(t.art) + "<h2>" + esc(t.title) + '</h2><p class="muted">' + esc(t.artist) + '</p><p class="muted">' + esc(t.album) + " · " + clock(t.duration_ms) + "</p>" +
      '<div class="ss-acts"><button class="btn primary" data-play="track" data-id="' + esc(t.id) + '">Play</button><button class="btn" data-queue="' + i + '">Add to queue</button>' + (mine ? get("details", "Details file") + get("cover", "Cover") : "") + "</div>" +
      (S.connected && minePls.length ? '<div class="ss-dl"><label class="f">Add to playlist<select class="f" id="pladd">' + minePls.map(function (p) { return '<option value="' + esc(p.id) + '">' + esc(p.name) + "</option>"; }).join("") + '</select></label><button class="btn" data-pladd="' + esc(t.id) + '">Add</button></div>' : "") +
      (mine ? savePicks("track", t.id) : '<p class="muted">Not in your synced library, so there is nothing to save.</p>') + "</div>";
    if (!dlg.open) dlg.show();
  }
  // The song list is fetched again only after a sync changes the library.
  function loadSongs() {
    var key = S.job.finishedAt + ":" + S.stats.tracks;
    if (key === songsKey || S.job.running) return;
    songsKey = key; api("GET", "api/songs").then(function (j) { songs = j.songs; if (!settings && (q || tab === "songs")) render(); }).catch(function () { songsKey = ""; });
  }

  function overview() {
    var j = S.job, st = S.stats;
    return '<section class="card"><div class="ss-stats"><div><b>' + st.playlists + '</b>Playlists</div><div><b>' + st.albums + '</b>Albums</div><div><b>' + st.tracks + '</b>Songs listed</div></div>' +
      '<div class="ss-head"><p class="muted">' + (j.running ? "Syncing: " + esc(j.label) + (j.total ? " (" + j.done + " of " + j.total + ")" : "") : j.message ? esc(j.message) : j.finishedAt ? "Last sync " + when(j.finishedAt) : S.connected ? "Connected to Spotify" + (S.spotifyName ? " as " + esc(S.spotifyName) : "") : "Spotify is not connected yet") + '</p>' +
      (S.connected ? '<button class="btn primary" data-sync="all"' + (j.running ? " disabled" : "") + ">Sync all</button>" : '<button class="btn primary" data-open-settings>Connect Spotify</button>') + "</div>" +
      (j.running && j.total ? '<div class="ss-bar"><i style="width:' + Math.round(j.done / j.total * 100) + '%"></i></div>' : "") + "</section>";
  }
  function saving() {
    var d = S.dl;
    if (!d || (!d.running && !d.finishedAt)) return "";
    if (d.ready && d.key && d.key !== lastZip) { lastZip = d.key; location.href = "api/save/zip?key=" + encodeURIComponent(d.key); }   // the finished folder, straight to this device
    return '<section class="card"><div class="ss-head"><p class="muted">' + (d.running ? "Saving: " + esc(d.label) + " (" + d.done + " of " + d.total + (d.errors ? ", " + d.errors + " failed" : "") + ")" : d.errors ? "Saved " + d.files + " of " + d.total + " · " + esc(d.message || "Some songs failed") : "Saved " + d.files + " songs " + (d.dest === "device" ? "to this device" : "to the Umbrel folder") + " · " + when(d.finishedAt)) + '</p>' +
      (d.ready ? '<a class="btn" download href="api/save/zip?key=' + encodeURIComponent(d.key) + '">Save to this device</a>' : "") + "</div>" +
      (d.running && d.total ? '<div class="ss-bar"><i style="width:' + Math.round(d.done / d.total * 100) + '%"></i></div>' : "") + "</section>";
  }

  // Saved songs: music files in the app's Saved folder, with deletes. The list follows the server's rescans, so files other apps add or remove show up too.
  var savedFiles = [], savedKey = "";
  function loadSaved() {
    var key = (S.dl && S.dl.finishedAt || "") + ":" + S.savedScanAt;
    if (key === savedKey) return;
    savedKey = key;
    return api("GET", "api/saved").then(function (j) { savedFiles = j.saved; if (!settings && tab === "saved" && !q) render(); }).catch(function () { savedKey = ""; });
  }
  function savedView() {
    var mb = function (n) { return n > 1048576 ? (n / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(n / 1024)) + " kB"; };
    return '<section class="card"><div class="ss-head"><h2>Saved songs</h2><button class="btn small" data-resaved>Refresh</button></div>' +
      '<p class="muted">Music files in the app\'s Saved folder (rescanned every minute, so changes made elsewhere appear here too).</p>' +
      (savedFiles.length ? savedFiles.map(function (f) {
        return '<div class="ss-track"><span class="ss-art" style="width:40px;height:40px;border-radius:8px;flex:none"></span><div>' + esc(f.title) + "<small>" + esc(f.artist) + " · " + esc(f.album) + " · " + esc(f.format) + " · " + mb(f.size || 0) + "</small></div>" +
          (f.track_id ? '<button class="btn small" data-play="track" data-id="' + esc(f.track_id) + '">Play</button>' : "") +
          '<button class="btn small danger" data-savedel="' + esc(f.path) + '" aria-label="Delete ' + esc(f.title) + '">Delete</button></div>';
      }).join("") : '<p class="muted">Nothing saved yet. Save a song, playlist or album first.</p>') + "</section>";
  }
  function playlists(list) {
    list = list || S.playlists;
    if (!list.length) return '<p class="muted">No playlists yet.</p>';
    return '<div class="ss-grid">' + list.map(function (p) {
      return '<article class="card ss-item"><div data-list="' + esc(p.id) + '" role="button" tabindex="0" aria-label="Show songs in ' + esc(p.name) + '">' + img(p.art) + "</div><strong>" + esc(p.name) + "</strong><small>" +
        (p.readable ? p.total + " songs</small><small>" + when(p.synced_at) : "By " + esc(p.owner) + " · cover only") + "</small>" +
        '<div class="ss-two">' + playBtn("playlist", p.id, p.name) + (p.readable ? '<button class="btn small" data-sync="' + esc(p.id) + '"' + (S.job.running ? " disabled" : "") + ">Sync</button>" : "") + "</div></article>";
    }).join("") + "</div>";
  }
  function albums(list) {
    list = list || S.albums;
    if (!list.length) return '<p class="muted">No saved albums yet.</p>';
    return '<div class="ss-grid">' + list.map(function (a) { return '<article class="card ss-item"><div data-album="' + esc(a.id) + '" role="button" tabindex="0" aria-label="Show songs in ' + esc(a.name) + '">' + img(a.art) + "</div>" + "<strong>" + esc(a.name) + "</strong><small>" + esc(a.artist) + "</small><small>" + a.total + " songs · " + esc(String(a.released).slice(0, 4)) + "</small>" + playBtn("album", a.id, a.name) + "</article>"; }).join("") + "</div>";
  }
  function settingsView() {
    return '<section class="card"><h2>Spotify</h2>' + (S.connected ? '<p class="muted">Connected' + (S.spotifyName ? " as " + esc(S.spotifyName) : "") + '.</p><div class="ss-acts"><button class="btn" data-sync="lists">Refresh lists</button><button class="btn danger" data-disconnect>Disconnect</button></div>' :
      '<p class="muted">1. At developer.spotify.com create an app and add this Redirect URI:</p><code class="ss-code">' + esc(S.redirectUri) + "</code>" +
      (S.redirectUri.indexOf("https://") ? '<p class="muted">Spotify only accepts https. Open this app on its https (Tailscale) address to connect.</p>' : "") +
      '<label class="f">2. Client ID<input class="f" id="cid" autocomplete="off" spellcheck="false" value="' + esc(S.clientId) + '"></label><div class="ss-acts"><button class="btn primary" data-connect>Save and connect</button></div>') + "</section>" +
      '<section class="card"><h2>Songs and saving</h2><p class="muted">Songs play here by streaming from Spotify (Premium, internet needed). Save makes a copy of each song as a music file (mp3, m4a, opus, flac or wav, with a bitrate of your choice) into the app\'s Saved folder on the Umbrel, or straight to the device you are using. Details and covers are saved too.</p></section>' +
      '<section class="card"><h2>Account</h2><div class="ss-acts">' + (QA ? '<button class="btn" data-quick>Quick Access (PIN or pattern)</button>' : "") + '<button class="btn danger" data-signout>Sign out</button></div></section>' +
      '<section class="card"><h2>Version history</h2>' + ((ver && ver.history) || []).slice().reverse().map(function (h) { return '<p class="muted"><b>v' + esc(h.version) + "</b> " + when(h.since) + (h.notes ? "<br>" + esc(h.notes) : "") + "</p>"; }).join("") + "</section>";
  }
  function render() {
    if (!S) return;
    menubar.hidden = settings; box.parentNode.hidden = settings; gear.setAttribute("aria-pressed", settings);
    if (settings && document.activeElement && document.activeElement.id === "cid") return;
    menubar.querySelectorAll("[data-tab]").forEach(function (b) { b.setAttribute("aria-selected", b.dataset.tab === tab); });
    if (!dlg.open) shown = [];
    main.innerHTML = settings ? settingsView() : q ? results() : overview() + saving() + (tab === "albums" ? albums() : tab === "songs" ? songList(songs, "No songs yet. Press Sync all.") : tab === "saved" ? savedView() : playlists());
  }
  function load() {
    clearTimeout(timer);
    return api("GET", "api/state").then(function (j) { var first = !S; S = j; if (first) start(); setupPlayer(); loadSongs(); if (tab === "saved" && !q) loadSaved(); keepQueue(); render(); if (j.job.running || (j.dl && j.dl.running)) timer = setTimeout(load, 2000); }).catch(oops);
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
  function closePanes() { view = null; qOpen = false; if (dlg.open) dlg.close(); if (document.activeElement) document.activeElement.blur(); }
  function showList(type, id) {
    qOpen = false;
    var p = (type === "album" ? S.albums : S.playlists).filter(function (x) { return x.id === id; })[0];
    api("GET", "api/tracks?" + type + "=" + encodeURIComponent(id)).then(function (j) { view = { type: type, p: p, id: id, tracks: j.tracks }; drawList(); }).catch(oops);
  }
  function drawList() {
    var p = view.p;
    var at = view.tracks.length ? remember(view.tracks) : [];
    dlg.innerHTML = '<div class="ss-head" style="margin:0 0 8px"><h2>' + esc(p.name) + '</h2><div class="ss-two">' + (view.type === "playlist" ? (p.readable ? '<button class="btn small" data-plrename>Rename</button>' : "") + '<button class="btn small danger" data-pldelete>Delete</button>' : "") + '<button class="btn small" data-close>Close</button></div></div>' +
      (view.tracks.length ? savePicks(view.type, view.id) : "") +
      (view.tracks.length ? view.tracks.map(function (t, i) {
        return '<div class="ss-track" role="button" tabindex="0" data-song="' + at[i] + '"><img alt="" loading="lazy" src="' + esc(t.art) + '"><div>' + esc(t.title) + "<small>" + esc(t.artist) + " · " + esc(t.album) + "</small></div><small>" + clock(t.duration_ms) + "</small>" +
          (view.type === "playlist" ? '<button class="btn small danger" data-plremove="' + esc(t.id) + '" data-pl="' + esc(view.id) + '" aria-label="Remove ' + esc(t.title) + ' from this playlist">✕</button>' : "") + "</div>";
      }).join("") : '<p class="muted">' + (view.type === "album" ? "Press Refresh lists in Settings to list its songs." : p.readable ? "Press Sync to list its songs." : "Spotify only shares the songs of playlists you own or help edit.") + "</p>");
    if (!dlg.open) dlg.show();   // not modal, so the player stays usable
  }
  function savePref(b) { api("POST", "api/prefs", b).catch(function () {}); }
  document.addEventListener("keydown", function (e) { if ((e.key === "Enter" || e.key === " ") && e.target.matches("[role=button]")) { e.preventDefault(); e.target.click(); } });
  document.addEventListener("click", function (e) {
    var t = e.target.closest("[data-tab],[data-settings],[data-open-settings],[data-sync],[data-list],[data-album],[data-song],[data-back],[data-find],[data-close],[data-play],[data-ctl],[data-connect],[data-disconnect],[data-quick],[data-signout],[data-logout],[data-save],[data-queue],[data-pladd],[data-plremove],[data-savedel],[data-plrename],[data-pldelete],[data-resaved],[data-qplay],[data-qup],[data-qdown],[data-qdel],[data-qclear]");
    if (!t) return;
    var d = t.dataset;
    if (d.play) play(d.play, d.id, d.track);
    else if (d.ctl) { if (player) player[d.ctl](); }
    else if (d.save) startSave(d.save, d.id);
    else if (d.queue) addToQueue(shown[+d.queue]);
    else if (d.pladd) { var sel = document.getElementById("pladd"); api("POST", "api/playlist/add", { playlist: sel ? sel.value : "", track: d.pladd }).then(function () { toast("Added to playlist"); if (view) showList(view.type, view.id); load(); }).catch(oops); }
    else if (t.hasAttribute("data-plrename")) { var nn = prompt("New name for the playlist (changes on Spotify too):", view.p.name); if (nn) api("POST", "api/playlist/edit", { playlist: view.id, name: nn, description: view.p.description || "" }).then(function () { view.p.name = nn; drawList(); load(); toast("Renamed"); }).catch(oops); }
    else if (t.hasAttribute("data-pldelete")) { if (confirm("Delete this playlist? It is removed from your Spotify account too.")) api("POST", "api/playlist/delete", { playlist: view.id }).then(function () { closePanes(); load(); toast("Deleted"); }).catch(oops); }
    else if (d.plremove) { if (confirm("Remove this song from the playlist? This changes the playlist on Spotify too.")) api("POST", "api/playlist/remove", { playlist: d.pl, track: d.plremove }).then(function () { toast("Removed"); showList(view.type, view.id); load(); }).catch(oops); }
    else if (d.savedel) { if (confirm("Delete this saved file from the Umbrel?")) api("POST", "api/saved/delete", { path: d.savedel }).then(function () { savedKey = ""; loadSaved(); toast("Deleted"); }).catch(oops); }
    else if (t.hasAttribute("data-resaved")) { savedKey = ""; loadSaved(); }
    else if (d.qplay !== undefined) playQueue(+d.qplay);
    else if (d.qup !== undefined) { var u = +d.qup; if (u > 0) { queue.splice(u - 1, 0, queue.splice(u, 1)[0]); if (qi === u) qi = u - 1; else if (qi === u - 1) qi = u; drawQueue(); } }
    else if (d.qdown !== undefined) { var v = +d.qdown; if (v + 1 < queue.length) { queue.splice(v + 1, 0, queue.splice(v, 1)[0]); if (qi === v) qi = v + 1; else if (qi === v + 1) qi = v; drawQueue(); } }
    else if (d.qdel !== undefined) { var w = +d.qdel; queue.splice(w, 1); if (qi === w) qi = -1; else if (qi > w) qi--; drawQueue(); }
    else if (t.hasAttribute("data-qclear")) { queue = []; qi = -1; drawQueue(); }
    else if (d.tab) { closePanes(); q = box.value = ""; tab = d.tab; settings = false; savePref({ tab: tab }); render(); }
    else if (t.hasAttribute("data-settings") || t.hasAttribute("data-open-settings")) { closePanes(); settings = t.hasAttribute("data-open-settings") || !settings; render(); if (settings && !ver) api("GET", "api/version").then(function (v) { ver = v; render(); }).catch(function () {}); }
    else if (d.sync) api("POST", "api/sync", { what: d.sync }).then(load).catch(oops);
    else if (d.list) { closePanes(); showList("playlist", d.list); }
    else if (d.album) { closePanes(); showList("album", d.album); }
    else if (d.song) showSong(+d.song);
    else if (t.hasAttribute("data-back")) drawList();
    else if (t.hasAttribute("data-find")) { var asked = q; api("GET", "api/search?q=" + encodeURIComponent(q)).then(function (j) { if (asked === q) { found = j.songs; render(); } }).catch(oops); }
    else if (t.hasAttribute("data-close")) { qOpen ? (qOpen = false, dlg.close()) : closePanes(); }
    else if (t.hasAttribute("data-connect")) api("POST", "api/spotify/client", { clientId: document.getElementById("cid").value }).then(function () { return api("POST", "api/spotify/connect"); }).then(function (j) { location.href = j.url; }).catch(oops);
    else if (t.hasAttribute("data-disconnect")) { if (confirm("Disconnect Spotify? What is already saved stays.")) { if (player) { player.disconnect(); nowPlaying(null); } api("POST", "api/spotify/disconnect").then(function () { location.reload(); }).catch(oops); } }
    else if (t.hasAttribute("data-quick")) QA.manage();
    else api("POST", "api/account/logout").catch(function () {}).then(function () { try { localStorage.removeItem("gd.token"); sessionStorage.removeItem("gd.token"); } catch (x) {} location.reload(); });
  });
  box.addEventListener("input", function () { closePanes(); q = box.value.trim(); found = null; render(); });
  var tbPlay = el("tbPlay"), tbQueue = el("tbQueue");
  if (tbPlay) tbPlay.addEventListener("click", function () { if (player) player.togglePlay(); });
  if (tbQueue) tbQueue.addEventListener("click", function () { closePanes(); qOpen = true; drawQueue(); });
  window.addEventListener("jz-theme", function (e) { savePref({ theme: e.detail }); });
  load();
})();
