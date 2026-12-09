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
  var QA = window.JZQuick ? JZQuick({ app: "joolzjamz", name: "JoolzJamz", request: api }) : null;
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
      player = new Spotify.Player({ name: "JoolzJamz", volume: 0.8, getOAuthToken: function (cb) { api("GET", "api/spotify/token").then(function (j) { cb(j.token); }).catch(oops); } });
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
    if (t && qi >= 0 && qi < queue.length) {
      var want = "spotify:track:" + queue[qi].id, got = (st.track_window.current_track.uri || "");
      if (got !== want) { qi = queue.findIndex(function (s, i) { return i > qi && "spotify:track:" + s.id === got; }); drawQueue(); }   // someone skipped ahead
      if (st.paused && st.position === 0 && pos && dur && pos >= dur - 2000) nextInQueue();
    }
    if (!t) return;
    paused = st.paused; pos = st.position; dur = st.duration;
    if (paused) stopFade();
    if ((t.uri || "") !== lastUri) { lastUri = t.uri || ""; nowId = t.id || ""; if (+listPrefs().crossfade) fade(1); if (lyOpen) drawLyrics(); }
    el("pArt").src = (t.album.images[0] || {}).url || ""; el("pTitle").textContent = t.name; el("pArtist").textContent = t.artists.map(function (a) { return a.name; }).join(", ");
    el("pPlay").innerHTML = paused ? ICON.play : ICON.pause; progress(); updLyrics();
  }
  function progress() { el("pPos").style.width = (dur ? Math.min(100, pos / dur * 100) : 0) + "%"; var tm = el("pTime"); if (tm) tm.textContent = clock(pos) + " / " + clock(dur); }
  // Crossfade (Settings, 0-12 s): the volume eases out over the song's last seconds and back in on the next one.
  var BASE = 0.8, fading = null, lastUri = "";
  function stopFade() { if (fading) { clearInterval(fading); fading = null; } if (player) try { player.setVolume(BASE); } catch (e) {} }
  function fade(dir) {
    if (!player) return; stopFade();
    var cf = +listPrefs().crossfade || 0; if (!cf) return;
    var total = cf * 1000, t0 = Date.now(), from = dir < 0 ? BASE : 0, to = dir < 0 ? 0 : BASE;
    try { player.setVolume(from); } catch (e) { return; }
    fading = setInterval(function () {
      var k = Math.min(1, (Date.now() - t0) / total);
      try { player.setVolume(from + (to - from) * k); } catch (e) {}
      if (k >= 1) { clearInterval(fading); fading = null; }
    }, 200);
  }
  // The player's download arrow: save the song now playing, straight to the device, in the default format.
  (function () { var b = el("pLy"); if (b) b.addEventListener("click", function () { closePanes(); lyOpen = true; drawLyrics(); }); })();
  (function () { var b = el("pDl"); if (b) b.addEventListener("click", function () { var now = el("pTitle").textContent, s = songs.filter(function (x) { return x.title === now; })[0]; if (!s) return toast("Nothing is playing."); var p = saveDefaults(); api("POST", "api/save", { kind: "track", id: s.id, format: p.format, rate: p.rate, dest: "device" }).then(function () { toast("Saving to this device"); load(); }).catch(oops); }); })();
  setInterval(function () { if (!paused) { pos += 1000; progress(); updLyrics();
    var cf = +listPrefs().crossfade || 0;
    if (cf && dur && pos >= dur - cf * 1000 && !fading && qi >= 0 && queue.length) fade(-1);
  } }, 1000);
  function play(type, id, track) {
    if (playErr || !device) return toast(playErr || "The player is still starting. Try again in a moment.");
    player.activateElement();   // iPhone and iPad only allow sound from inside the tap
    api("POST", "api/play", { device: device, type: type, id: id, track: track || "" }).catch(oops);
  }
  // Icon buttons: compact, no wrapping or text overflow, a title for anyone who wonders what they do.
  var S_ = ' fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"', F_ = ' fill="currentColor"';
  var IC = {
    play: '<svg viewBox="0 0 24 24"' + F_ + '><path d="M7 5v14l12-7z"/></svg>',
    save: '<svg viewBox="0 0 24 24"' + S_ + '><path d="M12 4v10"/><path d="m8 10.5 4 4 4-4"/><path d="M5 17v2.5h14V17"/></svg>',
    queue: '<svg viewBox="0 0 24 24"' + F_ + '><path d="M4 6h12v2H4zM4 11h12v2H4zM4 16h8v2H4z"/><path d="M16 13l6 3-6 3z"/></svg>',
    edit: '<svg viewBox="0 0 24 24"' + S_ + '><path d="M4 20h4L19.5 8.5a2.1 2.1 0 0 0-3-3L5 17z"/></svg>',
    trash: '<svg viewBox="0 0 24 24"' + S_ + '><path d="M5 7h14M9 7V5h6v2m-8 0 1 13h8l1-13"/></svg>',
    close: '<svg viewBox="0 0 24 24"' + S_ + '><path d="M6 6l12 12M18 6 6 18"/></svg>',
    plus: '<svg viewBox="0 0 24 24"' + F_ + '><path d="M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6z"/></svg>'
  };
  function icBtn(kind, attrs, label, cls) { return '<button class="btn small ' + (cls || "") + '"' + attrs + ' aria-label="' + esc(label) + '" title="' + esc(label) + '">' + IC[kind] + "</button>"; }
  function playBtn(type, id, name) { return icBtn("play", ' data-play="' + type + '" data-id="' + esc(id) + '"', "Play " + name, "primary"); }

  // The queue: kept on this device, played one song at a time, editable from the top bar's queue button.
  var qOpen = false, dlOpen = false, fOpen = false, fsDir = "", fsList = [], fsParent = "";   // fOpen: the Music folder picker
  function showFs(dir) {
    api("GET", "api/fs?dir=" + encodeURIComponent(dir || "")).then(function (j) { fsDir = j.dir; fsList = j.dirs; fsParent = j.parent; drawFs(); }).catch(oops);
  }
  function drawFs() {
    var d = el("dlg");
    if (!fOpen) return;
    d.innerHTML = '<div class="ss-head" style="margin:0 0 8px"><h2>Music folder</h2>' + icBtn("close", ' data-close', "Close") + "</div>" +
      '<p class="muted">' + esc(fsDir) + "</p>" +
      (fsParent ? '<button class="btn small" data-fsup>↑ ' + esc(fsParent) + "</button>" : "") +
      '<div class="ss-list">' + (fsList.length ? fsList.map(function (n) { return '<div class="ss-track" role="button" tabindex="0" data-fsdir="' + esc(n) + '"><div>' + esc(n) + "</div><small>folder</small></div>"; }).join("") : '<p class="muted">No folders here.</p>') + "</div>" +
      '<div class="ss-acts"><button class="btn primary" data-fsuse>Use this folder</button></div>';
    if (!d.open) d.show();
  }
  function keepDlBtn() { var b = el("tbDl"), ring = b ? b.querySelector(".tb-ring") : null, c = ring && ring.querySelector("circle"), d = S && S.dl; if (!b) return; b.hidden = !(d && (d.running || d.finishedAt)); if (!ring || !c) return;
    var pct = d && d.running ? Math.max(0, Math.min(100, Math.round(d.done / Math.max(1, d.total) * 100))) : 0;
    ring.hidden = !d || !d.running; c.style.strokeDashoffset = String(100 - pct); b.title = d && d.running ? "Downloads \u2014 " + pct + "%" : "Downloads"; }
  function drawDl() {
    var d = S && S.dl, e = el("dlg");
    if (dlOpen && e) {
      var items = (d && d.items) || [];
      e.innerHTML = '<div class="ss-head" style="margin:0 0 8px"><h2>Downloads</h2><div class="ss-two">' + (d && d.running ? '<button class="btn small danger" data-dlcancel>Cancel</button>' : "") + icBtn("close", ' data-close', "Close") + "</div></div>" +
        (d && d.running ? '<p class="muted">' + esc(d.label) + " · " + d.done + " of " + d.total + (d.errors ? " · " + d.errors + " failed" : "") + "</p>" : d && d.finishedAt ? '<p class="muted">' + (d.cancel ? "Cancelled" : "Finished") + " · " + when(d.finishedAt) + (d.ready ? ' · <a href="api/save/zip?key=' + encodeURIComponent(d.key) + '">Save to this device</a>' : "") + "</p>" : "") +
        (items.length ? items.map(function (it) {
          return '<div class="ss-track"><div class="ss-grow"><div>' + esc(it.title) + "<small>" + esc(it.artist) + " · " + (it.state === "done" ? "saved" : it.state === "failed" ? "failed" : it.state === "saving" ? Math.round(it.pct) + "%" : "waiting") + "</small></div>" +
            '<div class="ss-bar ss-mini"><i style="width:' + (it.state === "done" ? 100 : Math.round(it.pct || 0)) + '%"></i></div></div></div>';
        }).join("") : '<p class="muted">Nothing has been saved yet.</p>');
      if (!e.open) e.show();
    }
    keepDlBtn();
  }
  // Lyrics pane: Spotify's own lyrics for whatever is playing, the current line lit and scrolled into view.
  var lyOpen = false, lyLines = [], lyKey = "", lyAt = -1, nowId = "";
  function parseLrc(s) {
    var out = [];
    String(s || "").split(/\r?\n/).forEach(function (l) { var m = l.match(/^\[(\d+):(\d+(?:\.\d+)?)\](.*)$/); if (m) out.push({ at: +m[1] * 60000 + Math.round(+m[2] * 1000), text: m[3] }); });
    return out;
  }
  function drawLyrics() {
    var d = el("dlg"); if (!lyOpen || !d) return;
    var head = '<div class="ss-head" style="margin:0 0 8px"><h2>Lyrics</h2>' + icBtn("close", ' data-close', "Close") + "</div>";
    if (!nowId) { d.innerHTML = head + '<p class="muted">Play something to see its lyrics.</p>'; if (!d.open) d.show(); return; }
    if (nowId !== lyKey) { var key = nowId; lyKey = key; lyLines = []; lyAt = -1; api("GET", "api/lyrics?track=" + encodeURIComponent(key)).then(function (j) { if (lyKey !== key) return; lyLines = parseLrc(j.lyrics); if (lyOpen) drawLyrics(); }).catch(function () { lyLines = []; if (lyOpen) drawLyrics(); }); }
    d.innerHTML = head + (lyLines.length ? '<div class="ss-lyr" id="lyBox">' + lyLines.map(function (l, i) { return '<p class="ss-ly" data-ly="' + i + '">' + esc(l.text || "\u00a0") + "</p>"; }).join("") + "</div>" : '<p class="muted">No lyrics for this song.</p>');
    if (!d.open) d.show();
    lyAt = -1; updLyrics();
  }
  function updLyrics() {
    if (!lyOpen || !lyLines.length) return;
    var at = -1; for (var i = 0; i < lyLines.length; i++) { if (lyLines[i].at <= pos + 300) at = i; else break; }
    if (at === lyAt) return; lyAt = at;
    var box = el("lyBox"); if (!box) return;
    var kids = box.querySelectorAll(".ss-ly");
    for (var i = 0; i < kids.length; i++) kids[i].classList.toggle("on", i === at);
    if (at >= 0 && kids[at]) box.scrollTop = kids[at].offsetTop - box.offsetHeight / 2 + kids[at].offsetHeight / 2;
  }
  function keepQueue() { try { localStorage.setItem("ssQueue", JSON.stringify(queue)); } catch (e) {} var n = el("tbQueueN"), b = el("tbQueue"); if (b) b.hidden = !S; if (n) { n.hidden = !queue.length; n.textContent = queue.length; } }
  function nextInQueue() { if (qi + 1 < queue.length) playQueue(qi + 1); else { qi = -1; drawQueue(); } }
  function playQueue(i) { qi = i; drawQueue(); play("track", queue[i].id); }
  function addToQueue(t) { queue.push({ id: t.id, title: t.title, artist: t.artist, art: t.art || "", dur: t.duration_ms || 0, explicit: t.explicit || 0 }); keepQueue(); drawQueue(); toast("Added to queue"); }
  function drawQueue() {
    var d = el("dlg");
    if (qOpen) {
      d.innerHTML = '<div class="ss-head" style="margin:0 0 8px"><h2>Queue</h2><div class="ss-two"><button class="btn small danger" data-qclear>Clear</button><button class="btn small" data-close>Close</button></div></div>' +
        (queue.length ? queue.map(function (s, i) {
          return '<div class="ss-track ss-qrow" draggable="true" data-qrow="' + i + '" title="Drag to reorder">' + (showArt() && s.art ? '<img alt="" loading="lazy" src="' + esc(s.art) + '">' : "") + "<div>" + ex(s) + esc(s.title) + "<small>" + esc(s.artist) + (i === qi ? " · playing" : "") + "</small></div>" +
            '<div class="ss-two">' + icBtn("play", ' data-qplay="' + i + '"', "Play " + s.title) + '<button class="btn small" data-qup="' + i + '"' + (i ? "" : " disabled") + '>↑</button><button class="btn small" data-qdown="' + i + '"' + (i + 1 < queue.length ? "" : " disabled") + '>↓</button><button class="btn small danger" data-qdel="' + i + '">✕</button></div></div>';
        }).join("") : '<p class="muted">The queue is empty. Add songs from their details view.</p>');
      if (!d.open) d.show();
    }
    keepQueue();
  }

  // Saving songs as music files: format, bitrate and destination are picked once in Settings and serve every Save button.
  function saveDefaults() { var mine = pref("joolzjamz") || {}; return { format: mine.saveFormat || "mp3", rate: mine.saveRate || 192, dest: mine.saveDest || "umbrel" }; }
  function startSave(what, id) {
    var p = saveDefaults();
    api("POST", "api/save", { kind: what, id: id, format: p.format, rate: p.rate, dest: p.dest }).then(function () { toast("Saving started"); load(); }).catch(oops);
  }

  // Explicit songs: an E badge before the title, and optional hiding from the lists (Settings).
  function ex(t) { return t && t.explicit ? '<span class="ss-ex" title="Explicit">E</span>' : ""; }
  function listPrefs() { return pref("joolzjamz") || {}; }
  function showArt() { return !listPrefs().hideArt; }
  function vis(list) { return listPrefs().hideEx ? list.filter(function (x) { return !x.explicit; }) : list; }
  var genre = ""; try { genre = localStorage.getItem("ssGenre") || ""; } catch (e) {}
  var genres = [];
  function byGenre(list) { return genre ? list.filter(function (x) { return String(x.genres || "").split(",").indexOf(genre) >= 0; }) : list; }
  function genreBar() { return genres.length ? '<div class="ss-acts" style="margin:0 0 10px"><select class="f ss-gsel" id="genreSel" aria-label="Filter by genre"><option value="">All genres</option>' + genres.map(function (g) { return '<option value="' + esc(g) + '"' + (g === genre ? " selected" : "") + ">" + esc(g) + "</option>"; }).join("") + "</select></div>" : ""; }
  var box = document.getElementById("q");
  function match() { var words = q.toLowerCase().split(/\s+/); return function (x) { var s = [x.title, x.name, x.artist, x.album, x.owner].join(" ").toLowerCase(); return words.every(function (w) { return s.indexOf(w) >= 0; }); }; }
  function clock(ms) { var s = Math.round(ms / 1000); return Math.floor(s / 60) + ":" + ("0" + s % 60).slice(-2); }
  function remember(list) { return list.map(function (t) { return shown.push(t) - 1; }); }
  function rows(list) {
    var at = remember(list);
    return list.map(function (t, i) { return '<div class="ss-track" role="button" tabindex="0" data-song="' + at[i] + '">' + (showArt() && t.art ? '<img alt="" loading="lazy" src="' + esc(t.art) + '">' : "") + "<div>" + (t.saved ? '<span class="ss-saved" title="Saved">⬇</span>' : "") + ex(t) + esc(t.title) + "<small>" + esc(t.artist) + " · " + esc(t.album) + "</small></div><small>" + clock(t.duration_ms) + "</small></div>"; }).join("");
  }
  var LIMIT = 200;   // keeps big libraries quick; search narrows it down
  function songList(list, empty) {
    if (!list.length) return '<p class="muted">' + empty + "</p>";
    return '<section class="card ss-list">' + rows(list.slice(0, LIMIT)) + "</section>" + (list.length > LIMIT ? '<p class="muted">Showing ' + LIMIT + " of " + list.length + ". Search to find the rest.</p>" : "");
  }
  function results() {
    var m = match(), pl = S.playlists.filter(m), al = S.albums.filter(m);
    return "<h2>Songs in your library</h2>" + songList(vis(songs).filter(m), "No songs match.") +
      (pl.length ? "<h2>Playlists</h2>" + playlists(pl) : "") + (al.length ? "<h2>Albums</h2>" + albums(al) : "") +
      (S.connected ? "<h2>On Spotify</h2>" + (found === null ? '<button class="btn" data-find>Search all of Spotify</button>' : songList(found, "Nothing found on Spotify.")) : "");
  }
  // One song: its cover, details, play and download.
  function showSong(i) {
    var t = shown[i]; if (!t) return;
    qOpen = false; fOpen = false;
    var mine = songs.some(function (x) { return x.id === t.id; });
    var get = function (what, label) { return '<a class="btn" download href="api/download?track=' + esc(t.id) + "&what=" + what + '">' + label + "</a>"; };
    var minePls = S.playlists.filter(function (p) { return p.readable; });
    dlg.innerHTML = '<div class="ss-head" style="margin:0 0 10px">' + (view ? '<button class="btn small" data-back>Back</button>' : "<span></span>") + '<button class="btn small" data-close>Close</button></div>' +
      '<div class="ss-song">' + img(t.art) + "<h2>" + ex(t) + esc(t.title) + '</h2><p class="muted">' + esc(t.artist) + '</p><p class="muted">' + esc(t.album) + " · " + clock(t.duration_ms) + "</p>" +
      (t.genres ? '<p class="muted">' + String(t.genres).split(",").filter(Boolean).map(function (g) { return esc(g.trim()); }).join(" · ") + "</p>" : "") +
      '<div class="ss-acts">' + icBtn("play", ' data-play="track" data-id="' + esc(t.id) + '"', "Play " + t.title, "primary") + icBtn("queue", ' data-queue="' + i + '"', "Add " + t.title + " to queue") + (mine ? icBtn("save", ' data-save="track" data-id="' + esc(t.id) + '"', "Save " + t.title) + get("details", "Details") + get("cover", "Cover") : "") + "</div>" +
      (S.connected && minePls.length ? '<div class="ss-dl"><label class="f">Add to playlist<select class="f" id="pladd">' + minePls.map(function (p) { return '<option value="' + esc(p.id) + '">' + esc(p.name) + "</option>"; }).join("") + '</select></label>' + icBtn("plus", ' data-pladd="' + esc(t.id) + '"', "Add to playlist") + "</div>" : "") +
      (mine ? "" : '<p class="muted">Not in your synced library, so there is nothing to save.</p>') + "</div>";
    if (!dlg.open) dlg.show();
  }
  // The song list is fetched again only after a sync changes the library.
  function loadSongs() {
    var key = S.job.finishedAt + ":" + S.stats.tracks;
    if (key === songsKey || S.job.running) return;
    songsKey = key; api("GET", "api/songs").then(function (j) { songs = j.songs;
      var seen = {}; genres = [];
      songs.forEach(function (s) { String(s.genres || "").split(",").forEach(function (g) { g = g.trim(); if (g && !seen[g]) { seen[g] = 1; genres.push(g); } }); });
      genres.sort();
      if (!settings && (q || tab === "songs")) render(); }).catch(function () { songsKey = ""; });
  }

  function overview() {
    var j = S.job, st = S.stats, d = S.dl;
    return '<section class="card ss-status"><p class="muted">' + st.playlists + " playlists · " + st.albums + " albums · " + st.tracks + " songs · " +
      (j.running ? "syncing " + esc(j.label) + (j.total ? " " + j.done + "/" + j.total : "") : j.finishedAt ? "synced " + when(j.finishedAt) : S.connected ? "connected" + (S.spotifyName ? " as " + esc(S.spotifyName) : "") : "Spotify not connected") +
      (d && d.running ? " · saving " + d.done + "/" + d.total : d && d.finishedAt && !d.cancel ? " · saved " + d.files : "") + "</p>" +
      (j.running && j.total ? '<div class="ss-bar ss-mini"><i style="width:' + Math.round(j.done / j.total * 100) + '%"></i></div>' : "") + "</section>";
  }
  function saving() {
    var d = S.dl;
    if (!d || !d.ready || !d.key || d.key === lastZip) return "";   // the finished folder, straight to this device
    lastZip = d.key; location.href = "api/save/zip?key=" + encodeURIComponent(d.key);
    return "";
  }

  // Saved songs: music files in the app's Saved folder, with deletes. The list follows the server's rescans, so files other apps add or remove show up too.
  var savedFiles = [], savedKey = "";
  function loadSaved() {
    var key = (S.dl && S.dl.finishedAt || "") + ":" + S.savedScanAt;
    if (key === savedKey) return;
    savedKey = key;
    return api("GET", "api/saved").then(function (j) { savedFiles = j.saved; if (!settings && (tab === "library" || (tab === "saved" && !q))) render(); }).catch(function () { savedKey = ""; });
  }
  function savedView() {
    var mb = function (n) { return n > 1048576 ? (n / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(n / 1024)) + " kB"; };
    return '<section class="card"><div class="ss-head"><h2>Saved songs</h2><button class="btn small" data-resaved>Refresh</button></div>' +
      '<p class="muted">Music files in the app\'s Saved folder (rescanned every minute, so changes made elsewhere appear here too).</p>' +
      (savedFiles.length ? savedFiles.map(function (f) {
        return '<div class="ss-track"><span class="ss-art" style="width:40px;height:40px;border-radius:8px;flex:none"></span><div>' + ex(f) + esc(f.title) + "<small>" + esc(f.artist) + " · " + esc(f.album) + " · " + esc(f.format) + " · " + mb(f.size || 0) + "</small></div>" +
          (f.track_id ? icBtn("play", ' data-play="track" data-id="' + esc(f.track_id) + '"', "Play " + f.title) : "") +
          icBtn("trash", ' data-savedel="' + esc(f.path) + '"', "Delete " + f.title, "danger") + "</div>";
      }).join("") : '<p class="muted">Nothing saved yet. Save a song, playlist or album first.</p>') + "</section>";
  }
  
  // Library: every music file in the Music folder, by artist and album, to play, edit, move, download or delete.
  var libArtist = null, libAlbum = null, picking = false, picked = {}, editing = null;
  var mb = function (n) { return n > 1048576 ? (n / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(n / 1024)) + " kB"; };
  var fileUrl = function (p, extra) { return "api/library/file?path=" + encodeURIComponent(p) + (extra || ""); };
  function libShown() {
    var list = savedFiles;
    if (q) { var m = match(); return list.filter(m); }
    if (libArtist !== null) list = list.filter(function (f) { return f.artist === libArtist; });
    if (libAlbum !== null) list = list.filter(function (f) { return f.album === libAlbum; });
    return list;
  }
  function groups(list, key) { var n = {}, out = []; list.forEach(function (f) { if (!(f[key] in n)) { n[f[key]] = 0; out.push(f[key]); } n[f[key]]++; }); return out.sort(function (a, b) { return a.localeCompare(b); }).map(function (k) { return [k, n[k]]; }); }
  function fileRows(list) {
    return list.slice(0, LIMIT).map(function (f) {
      return '<div class="ss-track">' + (picking ? '<input type="checkbox" class="ss-pick" data-pick="' + esc(f.path) + '"' + (picked[f.path] ? " checked" : "") + ' aria-label="Select ' + esc(f.title) + '">' : "") +
        "<div>" + ex(f) + esc(f.title) + "<small>" + esc(f.artist) + " · " + esc(f.album) + " · " + esc(f.format) + " · " + mb(f.size || 0) + "</small></div>" +
        (picking ? "" : icBtn("edit", ' data-libedit="' + esc(f.path) + '"', "Edit " + f.title) + icBtn("trash", ' data-savedel="' + esc(f.path) + '"', "Delete " + f.title, "danger")) + "</div>";
    }).join("") + (list.length > LIMIT ? '<p class="muted">Showing ' + LIMIT + " of " + list.length + ". Search to find the rest.</p>" : "");
  }
  function renderLibrary() {
    var list = libShown(), n = Object.keys(picked).length, songsHere = q || libAlbum !== null || picking;
    var title = q ? "Matching files" : libAlbum !== null ? libAlbum : libArtist !== null ? libArtist : "Library";
    var head = '<div class="ss-head"><h2>' + esc(title) + '</h2><div class="ss-two">' + (!q && libArtist !== null ? '<button class="btn small" data-libback="' + (libAlbum !== null ? "artist" : "root") + '">Back</button>' : "") +
      (savedFiles.length ? '<button class="btn small" data-libpick>' + (picking ? "Done" : "Select") + "</button>" : "") + "</div></div>";
    var bar = picking ? '<div class="ss-acts"><button class="btn small" data-libpickall>All</button><button class="btn small primary" data-libbulk' + (n ? "" : " disabled") + ">Edit " + n + '</button><button class="btn small danger" data-libbulkdel' + (n ? "" : " disabled") + ">Delete " + n + "</button></div>" : "";
    var rowsHtml;
    if (!savedFiles.length) rowsHtml = '<p class="muted">No music files yet. Save a song, playlist or album, or choose a folder with music in Settings.</p>';
    else if (!list.length) rowsHtml = '<p class="muted">Nothing here.</p>';
    else if (songsHere) rowsHtml = fileRows(list);
    else {
      var key = libArtist === null ? "artist" : "album";
      rowsHtml = groups(list, key).map(function (g) { return '<div class="ss-track ss-open" role="button" tabindex="0" data-lib' + key + '="' + esc(g[0]) + '"><div>' + esc(g[0]) + "</div><small>" + g[1] + (g[1] === 1 ? " song" : " songs") + "</small></div>"; }).join("");
    }
    return '<section class="card">' + head + '<p class="muted">' + esc(S.saveRoot || "") + "</p>" + bar + rowsHtml + "</section>";
  }
  var LABELS = { title: "Title", artist: "Artist", album: "Album", album_artist: "Album artist", track: "Track number", date: "Year", genre: "Genre" };
  function field(k, v, hint) { return '<label class="f">' + LABELS[k] + '<input class="f" data-tag="' + k + '" value="' + esc(v) + '"' + (hint ? ' placeholder="' + hint + '"' : "") + "></label>"; }
  function editFile(p) {
    closePanes();
    api("GET", "api/library/details?path=" + encodeURIComponent(p)).then(function (j) {
      editing = { path: j.path, tags: j.tags };
      var art = /\.(mp3|m4a)$/i.test(j.path);
      dlg.innerHTML = '<div class="ss-head" style="margin:0 0 8px"><h2>Edit song</h2>' + icBtn("close", ' data-close', "Close") + "</div>" +
        (j.cover ? '<img class="ss-cover" alt="" src="api/library/cover?path=' + encodeURIComponent(j.path) + "&t=" + j.size + '">' : "") +
        '<audio controls preload="none" class="ss-audio" src="' + esc(fileUrl(j.path)) + '"></audio>' +
        '<p class="muted ss-path">' + esc(j.path) + " · " + mb(j.size) + (j.duration ? " · " + clock(j.duration * 1000) : "") + "</p>" +
        Object.keys(LABELS).map(function (k) { return field(k, j.tags[k] || ""); }).join("") +
        (art ? '<label class="f">New cover picture<input type="file" class="f" id="libCover" accept="image/jpeg,image/png"></label>' : "") +
        '<label class="inline"><input type="checkbox" id="libMove" checked> Rename and move the file to match</label>' +
        '<div class="ss-acts"><button class="btn primary" data-libsave>Save changes</button><a class="btn" download href="' + esc(fileUrl(j.path, "&dl=1")) + '">Download</a><button class="btn danger" data-savedel="' + esc(j.path) + '">Delete</button></div>';
      if (!dlg.open) dlg.show();
    }).catch(oops);
  }
  function editMany() {
    closePanes();
    var n = Object.keys(picked).length; if (!n) return;
    editing = { many: Object.keys(picked) };
    dlg.innerHTML = '<div class="ss-head" style="margin:0 0 8px"><h2>Edit ' + n + " songs</h2>" + icBtn("close", ' data-close', "Close") + '</div><p class="muted">Only the boxes you fill in are changed.</p>' +
      ["artist", "album", "album_artist", "date", "genre"].map(function (k) { return field(k, "", "Keep as is"); }).join("") +
      '<label class="inline"><input type="checkbox" id="libMove" checked> Move the files to match</label><div class="ss-acts"><button class="btn primary" data-libsave>Save changes</button></div>';
    if (!dlg.open) dlg.show();
  }
  function readCover() {
    var box = el("libCover"), f = box && box.files && box.files[0];
    if (!f) return Promise.resolve("");
    if (f.size > 5 * 1048576) return Promise.reject(new Error("That picture is too big (5 MB at most)."));
    return new Promise(function (ok, bad) { var r = new FileReader(); r.onload = function () { ok(String(r.result).split(",")[1] || ""); }; r.onerror = function () { bad(new Error("Could not read that picture.")); }; r.readAsDataURL(f); });
  }
  function refreshFiles() { savedKey = ""; return loadSaved(); }
  function saveEdit(btn) {
    if (!editing) return;
    var job = editing, move = el("libMove").checked, tags = {};
    dlg.querySelectorAll("[data-tag]").forEach(function (i) { var k = i.dataset.tag, v = i.value.trim(); if (job.many ? v : v !== (job.tags[k] || "")) tags[k] = v; });
    btn.disabled = true;
    readCover().then(function (cover) {
      if (job.many && !Object.keys(tags).length) throw new Error("Fill in at least one box.");
      var failed = 0, why = "";
      return (job.many || [job.path]).reduce(function (chain, p) {   // one at a time: each file is rewritten
        return chain.then(function () { return api("POST", "api/library/edit", { path: p, tags: tags, move: move, cover: cover }).catch(function (e) { failed++; why = e.message; }); });
      }, Promise.resolve()).then(function () {
        closePanes(); picked = {}; picking = false;
        Promise.resolve(refreshFiles()).then(function () { if (!libShown().length) { libArtist = libAlbum = null; render(); } });   // renamed artist or album: back to the top
        toast(failed ? (job.many ? failed + " not changed. " : "") + why : "Saved");
      });
    }).catch(function (e) { btn.disabled = false; toast(e.message); });
  }
  function deleteMany() {
    var list = Object.keys(picked);
    if (!list.length || !confirm("Delete " + list.length + " saved files from the Umbrel? This cannot be undone.")) return;
    list.reduce(function (chain, p) { return chain.then(function () { return api("POST", "api/saved/delete", { path: p }).catch(oops); }); }, Promise.resolve()).then(function () { picked = {}; picking = false; refreshFiles(); toast("Deleted"); });
  }
  function playlists(list) {
    list = list || S.playlists;
    if (!list.length) return '<p class="muted">No playlists yet.</p>';
    return '<div class="ss-grid">' + list.map(function (p) {
      return '<article class="card ss-item"><div data-list="' + esc(p.id) + '" role="button" tabindex="0" aria-label="Show songs in ' + esc(p.name) + '">' + img(p.art) + "</div><strong>" + esc(p.name) + "</strong><small>" +
        (p.readable ? p.total + " songs</small><small>" + when(p.synced_at) : "By " + esc(p.owner) + " · cover only") + "</small>" +
        '<div class="ss-two">' + playBtn("playlist", p.id, p.name) + icBtn("save", ' data-save="playlist" data-id="' + esc(p.id) + '"', "Save " + p.name) + icBtn("queue", ' data-queue-list="playlist" data-id="' + esc(p.id) + '"', "Queue " + p.name) + "</div></article>";
    }).join("") + "</div>";
  }
  function albums(list) {
    list = list || S.albums;
    if (!list.length) return '<p class="muted">No saved albums yet.</p>';
    return '<div class="ss-grid">' + list.map(function (a) { return '<article class="card ss-item"><div data-album="' + esc(a.id) + '" role="button" tabindex="0" aria-label="Show songs in ' + esc(a.name) + '">' + img(a.art) + "</div>" + "<strong>" + esc(a.name) + "</strong><small>" + esc(a.artist) + "</small><small>" + a.total + " songs · " + esc(String(a.released).slice(0, 4)) + "</small>" + '<div class="ss-two">' + playBtn("album", a.id, a.name) + icBtn("save", ' data-save="album" data-id="' + esc(a.id) + '"', "Save " + a.name) + icBtn("queue", ' data-queue-list="album" data-id="' + esc(a.id) + '"', "Queue " + a.name) + "</div></article>"; }).join("") + "</div>";
  }
  function settingsView() {
    return '<section class="card"><h2>Spotify</h2>' + (S.connected ? '<p class="muted">Connected' + (S.spotifyName ? " as " + esc(S.spotifyName) : "") + ". Lists refresh automatically.</p><div class=\"ss-acts\"><button class=\"btn danger\" data-disconnect>Disconnect</button></div>" :
      '<p class="muted">1. At developer.spotify.com create an app and add this Redirect URI:</p><code class="ss-code">' + esc(S.redirectUri) + "</code>" +
      (S.redirectUri.indexOf("https://") ? '<p class="muted">Spotify only accepts https. Open this app on its https (Tailscale) address to connect.</p>' : "") +
      '<label class="f">2. Client ID<input class="f" id="cid" autocomplete="off" spellcheck="false" value="' + esc(S.clientId) + '"></label><div class="ss-acts"><button class="btn primary" data-connect>Save and connect</button></div>') + "</section>" +
      (function () { var lp = listPrefs(); return '<section class="card"><h2>Songs and saving</h2><p class="muted">Songs play here by streaming from Spotify (Premium, internet needed). Save makes a copy of each song as a music file (mp3 or m4a, with a bitrate of your choice) into the app\'s Saved folder on the Umbrel, or straight to the device you are using. Details, covers and lyrics are saved too.</p>' +
      '<label class="inline"><input type="checkbox" id="hideEx"' + (lp.hideEx ? " checked" : "") + '> Hide explicit songs (they otherwise show an E badge)</label>' +
      '<label class="inline"><input type="checkbox" id="hideArt"' + (lp.hideArt ? " checked" : "") + '> Hide album artwork in lists</label>' +
      '<label class="f">Crossfade between songs<input type="range" id="setCf" min="0" max="12" step="1" value="' + (lp.crossfade || 0) + '"><small class="muted" id="cfVal">' + (lp.crossfade ? lp.crossfade + " s" : "Off") + '</small></label></section>'; })() +
      (function () { var d = saveDefaults(); return '<section class="card"><h2>Saving</h2><p class="muted">Every Save button uses these.</p><div class="ss-dl">' +
        '<label class="f">Format<select class="f" id="setFmt">' + ["mp3", "m4a"].map(function (f) { return '<option' + (f === d.format ? " selected" : "") + ">" + f + "</option>"; }).join("") + '</select></label>' +
        '<label class="f">Bitrate<select class="f" id="setRate">' + [128, 192, 256, 320].map(function (r) { return '<option' + (r === d.rate ? " selected" : "") + ">" + r + "</option>"; }).join("") + '</select></label>' +
        '<label class="f">Save to<select class="f" id="setDest"><option value="umbrel"' + (d.dest === "umbrel" ? " selected" : "") + '>Umbrel folder</option><option value="device"' + (d.dest === "device" ? " selected" : "") + '>This device</option></select></label>' +
        '<button class="btn" data-saveset>Apply</button></div>' +
        '<label class="f">Music folder (Umbrel)<input class="f" readonly value="' + esc(S.saveRoot || "") + '"></label><div class="ss-acts"><button class="btn" data-fsbrowse>Browse</button></div></section>'; })() +
      '<section class="card"><h2>Account</h2><div class="ss-acts">' + (QA ? '<button class="btn" data-quick>Quick Access (PIN or pattern)</button>' : "") + '<button class="btn danger" data-signout>Sign out</button></div></section>' +
      '<section class="card"><h2>Version history</h2>' + ((ver && ver.history) || []).slice().reverse().map(function (h) { return '<p class="muted"><b>v' + esc(h.version) + "</b> " + when(h.since) + (h.notes ? "<br>" + esc(h.notes) : "") + "</p>"; }).join("") + "</section>";
  }
  function render() {
    if (!S) return;
    menubar.hidden = settings; box.parentNode.hidden = settings; gear.setAttribute("aria-pressed", settings);
    if (settings && document.activeElement && /^(cid|setFmt|setRate|setDest|setCf|hideEx|hideArt|genreSel)$/.test(document.activeElement.id)) return;
    menubar.querySelectorAll("[data-tab]").forEach(function (b) { b.setAttribute("aria-selected", b.dataset.tab === tab); });
    if (!dlg.open) shown = [];
    main.innerHTML = settings ? settingsView() : q && tab !== "library" ? results() : overview() + saving() + (tab === "albums" ? albums() : tab === "songs" ? genreBar() + songList(byGenre(vis(songs)), "No songs yet.") : tab === "library" ? renderLibrary() : tab === "saved" ? savedView() : playlists());
  }
  function load() {
    clearTimeout(timer);
    return api("GET", "api/state").then(function (j) { var first = !S; S = j; if (first) { start(); if (j.connected) api("POST", "api/sync", { what: "lists" }).then(function () { if (!timer) timer = setTimeout(load, 2000); }).catch(function () {}); } setupPlayer(); loadSongs(); if (tab === "library" || (tab === "saved" && !q)) loadSaved(); keepQueue(); keepDlBtn(); if (dlOpen) drawDl(); render(); if (j.job.running || (j.dl && j.dl.running)) timer = setTimeout(load, 2000); }).catch(oops);
  }
  function start() {
    var mine = pref("joolzjamz") || {};
    if (mine.tab) tab = mine.tab;
    if (window.JZTheme && mine.theme !== undefined) JZTheme.set(mine.theme, true);
    if (window.JZBar) JZBar.setUser({ name: S.user.name });
    if (!S.connected) settings = true;
    if (/spotify=failed/.test(location.search)) toast("Spotify did not connect. Try again.");
    if (location.search) history.replaceState(null, "", location.pathname);
    if (QA) QA.offer();
  }
  function closePanes() { view = null; qOpen = false; dlOpen = false; fOpen = false; lyOpen = false; if (dlg.open) dlg.close(); if (document.activeElement) document.activeElement.blur(); }
  function waitSync(then, n) {   // wait for a running sync job to finish (12 tries max), then continue
    api("GET", "api/state").then(function (j) { S = j; if (j.job.running && (n || 0) < 12) setTimeout(function () { waitSync(then, (n || 0) + 1); }, 1500); else then(); }).catch(then);
  }
  function showList(type, id, retried) {
    qOpen = false; fOpen = false;
    var p = (type === "album" ? S.albums : S.playlists).filter(function (x) { return x.id === id; })[0];
    api("GET", "api/tracks?" + type + "=" + encodeURIComponent(id)).then(function (j) {
      view = { type: type, p: p, id: id, tracks: j.tracks, fetching: S.connected && !retried && !j.tracks.length };
      drawList();
      if (view.fetching) api("POST", "api/sync", { what: id }).then(function () { waitSync(function () { if (view && view.id === id && view.type === type) showList(type, id, true); }); }).catch(function () { if (view && view.id === id) { view.fetching = false; drawList(); } });
    }).catch(oops);
  }
  function drawList() {
    var p = view.p, vt = vis(view.tracks);
    var at = vt.length ? remember(vt) : [];
    dlg.innerHTML = '<div class="ss-head" style="margin:0 0 8px"><h2>' + esc(p.name) + '</h2><div class="ss-two">' + (view.type === "playlist" ? (p.readable ? icBtn("edit", ' data-plrename', "Rename " + p.name) : "") + icBtn("trash", ' data-pldelete', "Delete " + p.name, "danger") : "") + icBtn("close", ' data-close', "Close") + "</div></div>" +
      (vt.length ? '<div class="ss-acts" style="margin-top:0">' + icBtn("save", ' data-save="' + esc(view.type) + '" data-id="' + esc(view.id) + '"', "Save all of " + p.name, "primary") + "</div>" : "") +
      (vt.length ? vt.map(function (t, i) {
        return '<div class="ss-track" role="button" tabindex="0" data-song="' + at[i] + '">' + (showArt() && t.art ? '<img alt="" loading="lazy" src="' + esc(t.art) + '">' : "") + "<div>" + (t.saved ? '<span class="ss-saved" title="Saved">⬇</span>' : "") + ex(t) + esc(t.title) + "<small>" + esc(t.artist) + " · " + esc(t.album) + "</small></div><small>" + clock(t.duration_ms) + "</small>" +
          (view.type === "playlist" ? '<button class="btn small danger" data-plremove="' + esc(t.id) + '" data-pl="' + esc(view.id) + '" aria-label="Remove ' + esc(t.title) + ' from this playlist">✕</button>' : "") + "</div>";
      }).join("") : '<p class="muted">' + (view.fetching ? "Listing its songs…" : view.type === "album" || p.readable ? "No songs listed yet — they appear after the next automatic refresh." : "Spotify only shares the songs of playlists you own or help edit.") + "</p>");
    if (!dlg.open) dlg.show();   // not modal, so the player stays usable
  }
  function savePref(b) { api("POST", "api/prefs", b).catch(function () {}); }
  document.addEventListener("keydown", function (e) { if ((e.key === "Enter" || e.key === " ") && e.target.matches("[role=button]")) { e.preventDefault(); e.target.click(); } });
  document.addEventListener("change", function (e) {
    var t = e.target, mine = (S && S.user && S.user.prefs && (S.user.prefs["joolzjamz"] = S.user.prefs["joolzjamz"] || {})) || {};
    if (t.dataset.pick !== undefined) { if (t.checked) picked[t.dataset.pick] = 1; else delete picked[t.dataset.pick]; render(); }
    else if (t.id === "hideEx" || t.id === "hideArt") { mine[t.id] = t.checked; savePref(t.id === "hideEx" ? { hideEx: t.checked } : { hideArt: t.checked }); render(); }
    else if (t.id === "setCf") { var v = Math.max(0, Math.min(12, Math.round(+t.value || 0))); mine.crossfade = v; savePref({ crossfade: v }); var l = el("cfVal"); if (l) l.textContent = v ? v + " s" : "Off"; if (!v) stopFade(); }
    else if (t.id === "genreSel") { genre = t.value; try { localStorage.setItem("ssGenre", genre); } catch (er) {} render(); }
  });
  document.addEventListener("click", function (e) {
    var t = e.target.closest("[data-tab],[data-settings],[data-open-settings],[data-list],[data-album],[data-song],[data-back],[data-find],[data-close],[data-play],[data-ctl],[data-connect],[data-disconnect],[data-quick],[data-signout],[data-logout],[data-save],[data-queue],[data-pladd],[data-plremove],[data-savedel],[data-plrename],[data-pldelete],[data-resaved],[data-qplay],[data-qup],[data-qdown],[data-qdel],[data-qclear],[data-saveset],[data-queue-list],[data-dlcancel],[data-seek],[data-fsbrowse],[data-fsup],[data-fsdir],[data-fsuse],[data-libartist],[data-libalbum],[data-libback],[data-libedit],[data-libpick],[data-libpickall],[data-libbulk],[data-libbulkdel],[data-libsave]");
    if (!t) return;
    var d = t.dataset;
    if (d.play) play(d.play, d.id, d.track);
    else if (d.ctl) { if (player) player[d.ctl](); }
    else if (d.save) startSave(d.save, d.id);
    else if (t.hasAttribute("data-saveset")) { var sv = { saveFormat: el("setFmt").value, saveRate: +el("setRate").value, saveDest: el("setDest").value }; savePref(sv); S.user.prefs["joolzjamz"] = Object.assign(pref("joolzjamz") || {}, sv); toast("Saved. New saves use these."); }
    else if (d.queueList) api("GET", "api/tracks?" + d.queueList + "=" + encodeURIComponent(d.id)).then(function (j) { j.tracks.forEach(function (x) { queue.push({ id: x.id, title: x.title, artist: x.artist, art: x.art || "", dur: x.duration_ms || 0 }); }); keepQueue(); drawQueue(); toast("Added " + j.tracks.length + " songs to the queue"); }).catch(oops);
    else if (t.hasAttribute("data-dlcancel")) { if (confirm("Cancel the running save?")) api("POST", "api/save/cancel", {}).then(function () { load(); toast("Cancelled"); }).catch(oops); }
    else if (d.seek) { if (player) player.seek(Math.max(0, pos + (+d.seek) * 1000)); }
    else if (t.hasAttribute("data-fsbrowse")) { closePanes(); fOpen = true; showFs(S.saveRoot); }
    else if (t.hasAttribute("data-fsup")) showFs(fsParent);
    else if (d.fsdir) showFs(fsDir + "/" + d.fsdir);
    else if (t.hasAttribute("data-fsuse")) { api("POST", "api/save-root", { path: fsDir }).then(function () { S.saveRoot = fsDir; fOpen = false; dlg.close(); settings = true; render(); toast("Music folder set"); }).catch(oops); }
    else if (d.libedit !== undefined) editFile(d.libedit);
    else if (d.libartist !== undefined) { libArtist = d.libartist; libAlbum = null; render(); }
    else if (d.libalbum !== undefined) { libAlbum = d.libalbum; render(); }
    else if (d.libback !== undefined) { if (d.libback === "root") libArtist = null; libAlbum = null; render(); }
    else if (t.hasAttribute("data-libpick")) { picking = !picking; picked = {}; render(); }
    else if (t.hasAttribute("data-libpickall")) { libShown().forEach(function (f) { picked[f.path] = 1; }); render(); }
    else if (t.hasAttribute("data-libbulk")) editMany();
    else if (t.hasAttribute("data-libbulkdel")) deleteMany();
    else if (t.hasAttribute("data-libsave")) saveEdit(t);
    else if (d.queue) addToQueue(shown[+d.queue]);
    else if (d.pladd) { var sel = document.getElementById("pladd"); api("POST", "api/playlist/add", { playlist: sel ? sel.value : "", track: d.pladd }).then(function () { toast("Added to playlist"); if (view) showList(view.type, view.id); load(); }).catch(oops); }
    else if (t.hasAttribute("data-plrename")) { var nn = prompt("New name for the playlist (changes on Spotify too):", view.p.name); if (nn) api("POST", "api/playlist/edit", { playlist: view.id, name: nn, description: view.p.description || "" }).then(function () { view.p.name = nn; drawList(); load(); toast("Renamed"); }).catch(oops); }
    else if (t.hasAttribute("data-pldelete")) { if (confirm("Delete this playlist? It is removed from your Spotify account too.")) api("POST", "api/playlist/delete", { playlist: view.id }).then(function () { closePanes(); load(); toast("Deleted"); }).catch(oops); }
    else if (d.plremove) { if (confirm("Remove this song from the playlist? This changes the playlist on Spotify too.")) api("POST", "api/playlist/remove", { playlist: d.pl, track: d.plremove }).then(function () { toast("Removed"); showList(view.type, view.id); load(); }).catch(oops); }
    else if (d.savedel) { if (confirm("Delete this saved file from the Umbrel?")) api("POST", "api/saved/delete", { path: d.savedel }).then(function () { if (dlg.open) closePanes(); savedKey = ""; loadSaved(); toast("Deleted"); }).catch(oops); }
    else if (t.hasAttribute("data-resaved")) { savedKey = ""; loadSaved(); }
    else if (d.qplay !== undefined) playQueue(+d.qplay);
    else if (d.qup !== undefined) { var u = +d.qup; if (u > 0) { queue.splice(u - 1, 0, queue.splice(u, 1)[0]); if (qi === u) qi = u - 1; else if (qi === u - 1) qi = u; drawQueue(); } }
    else if (d.qdown !== undefined) { var v = +d.qdown; if (v + 1 < queue.length) { queue.splice(v + 1, 0, queue.splice(v, 1)[0]); if (qi === v) qi = v + 1; else if (qi === v + 1) qi = v; drawQueue(); } }
    else if (d.qdel !== undefined) { var w = +d.qdel; queue.splice(w, 1); if (qi === w) qi = -1; else if (qi > w) qi--; drawQueue(); }
    else if (t.hasAttribute("data-qclear")) { queue = []; qi = -1; drawQueue(); }
    else if (d.tab) { closePanes(); q = box.value = ""; tab = d.tab; settings = false; savePref({ tab: tab }); picking = false; picked = {}; libArtist = libAlbum = null; if (tab === "library" || tab === "saved") loadSaved(); render(); }
    else if (t.hasAttribute("data-settings") || t.hasAttribute("data-open-settings")) { closePanes(); settings = t.hasAttribute("data-open-settings") || !settings; render(); if (settings && !ver) api("GET", "api/version").then(function (v) { ver = v; render(); }).catch(function () {}); }
    else if (d.list) { closePanes(); showList("playlist", d.list); }
    else if (d.album) { closePanes(); showList("album", d.album); }
    else if (d.song) showSong(+d.song);
    else if (t.hasAttribute("data-back")) drawList();
    else if (t.hasAttribute("data-find")) { var asked = q; api("GET", "api/search?q=" + encodeURIComponent(q)).then(function (j) { if (asked === q) { found = j.songs; render(); } }).catch(oops); }
    else if (t.hasAttribute("data-close")) { (qOpen || dlOpen || fOpen) ? (qOpen = dlOpen = fOpen = false, dlg.close()) : closePanes(); }
    else if (t.hasAttribute("data-connect")) api("POST", "api/spotify/client", { clientId: document.getElementById("cid").value }).then(function () { return api("POST", "api/spotify/connect"); }).then(function (j) { location.href = j.url; }).catch(oops);
    else if (t.hasAttribute("data-disconnect")) { if (confirm("Disconnect Spotify? What is already saved stays.")) { if (player) { player.disconnect(); nowPlaying(null); } api("POST", "api/spotify/disconnect").then(function () { location.reload(); }).catch(oops); } }
    else if (t.hasAttribute("data-quick")) QA.manage();
    else api("POST", "api/account/logout").catch(function () {}).then(function () { try { localStorage.removeItem("gd.token"); sessionStorage.removeItem("gd.token"); } catch (x) {} location.reload(); });
  });
  box.addEventListener("input", function () { if (dlg.open && !qOpen && !dlOpen) dlg.close(); view = null; qOpen = false; dlOpen = false; q = box.value.trim(); found = null; render(); });   // no blur here: the box must keep the keyboard
  el("tbQueue").addEventListener("click", function () { closePanes(); qOpen = true; drawQueue(); });
  el("tbDl").addEventListener("click", function () { closePanes(); dlOpen = true; drawDl(); });
  // Drag to reorder the queue: pick a row up, drop it on another. Works with the ↑/↓ buttons too.
  var dragI = -1;
  dlg.addEventListener("dragstart", function (e) { var r = e.target.closest(".ss-qrow"); if (!r) return; dragI = +r.dataset.qrow; e.dataTransfer.effectAllowed = "move"; try { e.dataTransfer.setData("text/plain", String(dragI)); } catch (x) {} });
  dlg.addEventListener("dragover", function (e) { if (qOpen && dragI >= 0 && e.target.closest(".ss-qrow")) e.preventDefault(); });
  dlg.addEventListener("drop", function (e) {
    if (!qOpen || dragI < 0) return;
    var r = e.target.closest(".ss-qrow"); if (!r) return;
    e.preventDefault();
    var to = +r.dataset.qrow;
    if (to === dragI) return;
    var m = queue.splice(dragI, 1)[0];
    queue.splice(to, 0, m);
    if (qi === dragI) qi = to; else if (dragI < qi && to >= qi) qi--; else if (dragI > qi && to <= qi) qi++;
    dragI = -1; drawQueue();
  });
  dlg.addEventListener("dragend", function () { dragI = -1; });
  window.addEventListener("jz-theme", function (e) { savePref({ theme: e.detail }); });
  load();
})();
