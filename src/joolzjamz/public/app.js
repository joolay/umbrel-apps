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
      player.addListener("ready", function (d) { device = d.device_id; playErr = ""; var w = waiting; waiting = null; if (w) start_(w); });   // the song tapped while it was starting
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
    if (src === "file") return;   // a downloaded song is playing; Spotify's reports are not about it
    var t = st && st.track_window && st.track_window.current_track;
    el("player").hidden = !t; document.body.classList.toggle("playing", !!t);
    if (t && qi >= 0 && qi < queue.length) {
      var want = "spotify:track:" + queue[qi].id, got = (st.track_window.current_track.uri || "");
      if (got !== want && !st.paused && st.position > 1500) { qi = queue.findIndex(function (s, i) { return i > qi && "spotify:track:" + s.id === got; }); drawQueue(); }   // someone skipped ahead
      }
    if (t && st.paused && st.position === 0 && pos && dur && pos >= dur - 2000 && (qi >= 0 || ai >= 0)) { pos = 0; next(1); return; }
    if (!t) return;
    paused = st.paused; pos = st.position; dur = st.duration;
    if ((t.uri || "") !== lastUri) { lastUri = t.uri || ""; nowId = (t.linked_from && t.linked_from.id) || t.id || ""; playerHeart(); if (lyOpen) drawLyrics(); }
    el("pArt").src = (t.album.images[0] || {}).url || ""; el("pTitle").textContent = t.name; el("pArtist").textContent = t.artists.map(function (a) { return a.name; }).join(", ");
    el("pPlay").innerHTML = paused ? ICON.play : ICON.pause; progress(); updLyrics();
  }
  // The player's heart follows the song that is playing.
  var nowLiked = false;
  function drawHeart() { var b = el("pLike"); if (!b) return; var label = nowLiked ? "Unlike this song" : "Like this song"; b.setAttribute("aria-pressed", nowLiked); b.setAttribute("aria-label", label); b.title = label; }
  function playerHeart() {
    var id = nowId; nowLiked = false; drawHeart();
    if (id) api("GET", "api/liked?id=" + encodeURIComponent(id)).then(function (j) { if (nowId === id) { nowLiked = !!j.liked; drawHeart(); } }).catch(function () {});
  }
  el("pLike").addEventListener("click", function () { if (!nowId) return toast("Nothing is playing."); setLike("track", nowId, !nowLiked); });
  var seekAt = null;   // where the finger is while dragging along the bar
  function progress() {
    var at = seekAt === null ? pos : seekAt, sk = el("pSeek");
    el("pPos").style.width = (dur ? Math.min(100, at / dur * 100) : 0) + "%"; var tm = el("pTime"); if (tm) tm.textContent = clock(at) + " / " + clock(dur);
    if (sk) { sk.setAttribute("aria-valuemax", Math.round(dur / 1000)); sk.setAttribute("aria-valuenow", Math.round(at / 1000)); sk.setAttribute("aria-valuetext", clock(at) + " of " + clock(dur)); }
  }
  // Tap or drag the progress bar to jump to that point (arrow keys move 5 seconds).
  function seekTo(ms) { if (!dur || (src !== "file" && !player)) return; pos = Math.max(0, Math.min(dur - 500, Math.round(ms))); if (src === "file") audio.currentTime = pos / 1000; else player.seek(pos); progress(); }
  (function () {
    var sk = document.getElementById("pSeek");
    var point = function (e) { var r = sk.firstElementChild.getBoundingClientRect(); return Math.max(0, Math.min(1, (e.clientX - r.left) / (r.width || 1))) * dur; };
    sk.addEventListener("pointerdown", function (e) { if (!dur) return; e.preventDefault(); try { sk.setPointerCapture(e.pointerId); } catch (er) {} seekAt = point(e); progress(); });
    sk.addEventListener("pointermove", function (e) { if (seekAt !== null) { seekAt = point(e); progress(); } });
    sk.addEventListener("pointerup", function (e) { if (seekAt === null) return; var to = point(e); seekAt = null; seekTo(to); });
    sk.addEventListener("pointercancel", function () { seekAt = null; progress(); });
    sk.addEventListener("keydown", function (e) { var step = e.key === "ArrowRight" ? 5000 : e.key === "ArrowLeft" ? -5000 : 0; if (step) { e.preventDefault(); seekTo(pos + step); } });
  })();
  var lastUri = "";   // the Spotify song last seen, to notice a change
  // The player's download arrow: save the song now playing, straight to the device, in the default format.
  (function () { var b = el("pLy"); if (b) b.addEventListener("click", function () { closePanes(); lyOpen = true; drawLyrics(); }); })();
  (function () { var b = el("pDl"); if (b) b.addEventListener("click", function () { if (!nowId) return toast("Nothing is playing."); var p = saveDefaults(); api("POST", "api/save", { kind: "track", id: nowId, format: p.format, rate: p.rate, dest: "device" }).then(function () { toast("Saving to this device"); load(); }).catch(oops); }); })();
  setInterval(function () { if (!paused) { pos = src === "file" ? audio.currentTime * 1000 : pos + 1000; progress(); updLyrics(); } }, 1000);
  // Play uses the downloaded file when there is one (this page's own audio, so the phone can show the song), Spotify otherwise.
  var audio = new Audio(), src = "sp", auto = [], ai = -1, unlocked = false, MS = navigator.mediaSession;
  var SILENT = "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA=";
  // iPhones only let a page make sound from inside a tap, so the tap that starts a list claims both players at once.
  function unlock() { if (player) player.activateElement(); if (unlocked || src === "file") return; unlocked = true; audio.src = SILENT; var r = audio.play(); if (r) r.catch(function () { unlocked = false; }); }
  function localFor(id) { var f = byTrack[id] || []; return f.filter(function (x) { return /^(mp3|m4a)$/i.test(x.format); })[0] || f[0] || null; }
  function findSong(id) {
    var all = [shown, view && view.tracks || [], songs, queue, sugg && sugg.songs || [], home && home.tracks || [], home && home.recent || []];
    for (var i = 0; i < all.length; i++) for (var k = 0; k < all[i].length; k++) if (all[i][k].id === id) return all[i][k];
    var f = localFor(id); return f ? { id: id, title: f.title, artist: f.artist, album: f.album, art: "" } : null;
  }
  function showPlayer(song) {
    el("player").hidden = false; document.body.classList.add("playing");
    el("pArt").src = song.art || ""; el("pTitle").textContent = song.title; el("pArtist").textContent = song.artist;
  }
  // What the lock screen shows and its buttons do. Only for downloaded songs: Spotify's player runs its own, and touching it can stop it on a locked phone.
  var msOn = false;
  function lockScreen(song, file) {
    if (!MS || !window.MediaMetadata) return;
    var pic = song.art || "api/library/cover?path=" + encodeURIComponent(file.path);
    MS.metadata = new MediaMetadata({ title: song.title, artist: song.artist, album: song.album || file.album || "", artwork: [{ src: new URL(pic, location.href).href, sizes: "640x640", type: "image/jpeg" }] });
    msOn = true;
    var set = function (a, f) { try { MS.setActionHandler(a, f); } catch (e) {} };
    set("play", function () { audio.play(); }); set("pause", function () { audio.pause(); });
    set("nexttrack", function () { next(1); }); set("previoustrack", function () { next(-1); });
    set("seekto", function (d) { seekTo(d.seekTime * 1000); });
  }
  function leaveLockScreen() {
    if (!msOn) return; msOn = false; MS.metadata = null;
    ["play", "pause", "nexttrack", "previoustrack", "seekto"].forEach(function (a) { try { MS.setActionHandler(a, null); } catch (e) {} });
  }
  function playFile(song, file) {
    if (player) { player.activateElement(); if (src === "sp") player.pause(); }
    src = "file"; unlocked = true; waiting = null;
    pos = 0; dur = song.duration_ms || song.dur || 0; paused = false; nowId = song.id || ""; playerHeart();
    audio.src = fileUrl(file.path);
    showPlayer(song); lockScreen(song, file); progress(); if (lyOpen) drawLyrics();
    var r = audio.play(); if (r) r.catch(function (e) { if (e && e.name === "AbortError") return; paused = true; el("pPlay").innerHTML = ICON.play; toast(e && e.name === "NotAllowedError" ? "Press play to start." : "This downloaded file would not play here."); });
  }
  function stopFile() { if (src !== "file") return; src = "sp"; audio.pause(); audio.removeAttribute("src"); leaveLockScreen(); }
  audio.addEventListener("play", function () { if (src !== "file") return; paused = false; el("pPlay").innerHTML = ICON.pause; });
  audio.addEventListener("pause", function () { if (src !== "file") return; paused = true; el("pPlay").innerHTML = ICON.play; });
  audio.addEventListener("loadedmetadata", function () { if (src === "file" && isFinite(audio.duration)) { dur = audio.duration * 1000; progress(); } });
  audio.addEventListener("timeupdate", function () { if (src === "file") { pos = audio.currentTime * 1000; progress(); updLyrics(); } });
  audio.addEventListener("ended", function () { if (src === "file") next(1); });

  var waiting = null, waitT = 0;
  function start_(w) { api("POST", "api/play", { device: device, type: w.type, id: w.id, track: w.track || "" }).catch(oops); }
  function reconnect_() { player.disconnect(); player.connect(); }   // connect alone does not announce the player again
  function playSpotify(type, id, track) {
    stopFile(); pos = 0;
    if (playErr) return toast(playErr);
    if (player) player.activateElement();   // iPhone and iPad only allow sound from inside the tap
    if (device) return start_({ type: type, id: id, track: track });
    // Not ready, or the phone dropped it: connect again and play this song as soon as it is.
    waiting = { type: type, id: id, track: track };
    if (player) reconnect_(); else setupPlayer();
    if (playErr) return toast(playErr);
    toast("Starting the player…");
    clearTimeout(waitT);
    waitT = setTimeout(function () {
      if (device || !waiting) return;
      waiting = null;
      toast(window.Spotify ? "Spotify's player loaded but did not connect. Close this tab, open it again and retry." : "Spotify's player did not load. Check for a content blocker, or your connection.");
    }, 15000);
  }
  function playSong(song) { var f = localFor(song.id); if (f) playFile(song, f); else playSpotify("track", song.id); }
  // A whole album or playlist with any downloaded song is played one song at a time here; one with none is left to Spotify.
  function playAll(type, id, list) {
    var any = list.some(function (x) { return localFor(x.id); });
    if (!any) return playSpotify(type, id);
    auto = vis(list); ai = -1; qi = -1; step(0);
  }
  function step(i) { if (i < 0 || i >= auto.length) return; ai = i; playSong(auto[i]); }
  function play(type, id, track) {
    if (type === "track") { var song = findSong(id); ai = -1; qi = -1; drawQueue(); if (song) return playSong(song); return playSpotify(type, id, track); }
    var p = (type === "album" ? S.albums : S.playlists).filter(function (x) { return x.id === id; })[0];
    if (view && view.id === id && view.type === type) return playAll(type, id, view.tracks);
    if ((type === "playlist" && (!p || !p.readable)) || (p && !p.n_saved)) { ai = -1; qi = -1; return playSpotify(type, id); }
    if (savedFiles.length) unlock(); else if (player) player.activateElement();   // the songs are fetched first, and that loses the tap
    tracksFor(type, id).then(function (list) { playAll(type, id, list); }).catch(oops);
  }
  function tracksFor(type, id) { return api("GET", type === "album" ? "api/album?id=" + encodeURIComponent(id) : "api/tracks?" + type + "=" + encodeURIComponent(id)).then(function (j) { return j.tracks; }); }
  // Next and previous follow the queue or the list being played; otherwise Spotify's own order.
  function next(by) {
    if (by < 0 && pos > 3000) return seekTo(0);
    if (qi >= 0) { if (qi + by >= 0 && qi + by < queue.length) playQueue(qi + by); else if (by > 0) { qi = -1; paused = true; el("pPlay").innerHTML = ICON.play; drawQueue(); } return; }
    if (ai >= 0) { step(ai + by); return; }
    if (src === "sp" && player) player[by > 0 ? "nextTrack" : "previousTrack"]();
  }
  function control(what) {
    if (what === "nextTrack") return next(1);
    if (what === "previousTrack") return next(-1);
    if (src === "file") { if (audio.paused) audio.play(); else audio.pause(); return; }
    if (player) player.togglePlay();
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
    heart: '<svg viewBox="0 0 24 24"' + S_ + '><path d="M12 20s-7.5-4.6-7.5-10.2A4.1 4.1 0 0 1 12 7.4a4.1 4.1 0 0 1 7.5 2.4C19.5 15.4 12 20 12 20z"/></svg>',
    plus: '<svg viewBox="0 0 24 24"' + F_ + '><path d="M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6z"/></svg>'
  };
  function icBtn(kind, attrs, label, cls) { return '<button class="btn small ' + (cls || "") + '"' + attrs + ' aria-label="' + esc(label) + '" title="' + esc(label) + '">' + IC[kind] + "</button>"; }
  function likeBtn(type, id, on, name) {
    var label = type === "playlist" ? (on ? "Remove " + name + " from your playlists" : "Add " + name + " to your playlists") : type === "artist" ? (on ? "Unfollow " : "Follow ") + name : type === "album" ? (on ? "Remove " + name + " from your albums" : "Save " + name + " to your albums") : (on ? "Unlike " : "Like ") + name;
    return icBtn("heart", ' data-like="' + type + '" data-id="' + esc(id) + '" data-on="' + (on ? "" : "1") + '" aria-pressed="' + !!on + '"', label, "ss-heart");
  }

  // Home: recently played and most played, read live from Spotify.
  var home = null, range = "short_term", homeBusy = false;
  function loadHome() {
    if (homeBusy || !S.connected || (home && home.range === range)) return;
    homeBusy = true; var asked = range;
    api("GET", "api/home?range=" + asked).then(function (j) { home = j; }).catch(function (e) { home = { range: asked, error: e.message, recent: [], tracks: [], artists: [] }; })
      .then(function () { homeBusy = false; if (tab === "home" && !settings && !q) render(); });
  }
  // Suggested: music that isn't yours yet, each item marked as such.
  var sugg = null, suggBusy = false;
  function sTag(x) { return x && x.suggested ? '<span class="ss-tag">Suggested</span>' : ""; }
  function loadSuggest() {
    if (suggBusy || sugg || !S.connected) return;
    suggBusy = true;
    api("GET", "api/suggest").then(function (j) {
      ["artists", "albums", "songs", "playlists"].forEach(function (k) { (j[k] || []).forEach(function (x) { x.suggested = 1; }); });
      sugg = j;
    }).catch(function (e) { sugg = { error: e.message, artists: [], albums: [], songs: [], playlists: [] }; })
      .then(function () { suggBusy = false; if (tab === "home" && !settings && !q && !page) render(); });
  }
  function suggestView() {
    loadSuggest();
    var head = "<h2>Suggested for you</h2>";
    if (!sugg) return head + '<p class="muted">Finding suggestions…</p>';
    if (sugg.error) return head + '<p class="muted">' + esc(sugg.error) + "</p>";
    if (!sugg.artists.length) return head + '<p class="muted">Nothing to suggest yet. Play or follow some music and look again later.</p>';
    return head + '<p class="muted">' + (sugg.source === "library" ? "Artists in your music that you don\'t follow yet." : "Because you listen to " + esc(sugg.seeds.slice(0, 3).join(", ")) + ".") + "</p>" +
      artistGrid(sugg.artists.slice(0, 4), "") +
      (sugg.albums.length ? albums(sugg.albums.slice(0, 4)) : "") +
      (sugg.playlists.length ? playlists(sugg.playlists.slice(0, 4)) : "") +
      (sugg.songs.length ? songList(vis(sugg.songs).slice(0, 4), "") : "");
  }
  function homeView() {
    if (!S.connected) return '<p class="muted">Connect Spotify in Settings first.</p>';
    loadHome();
    var pick = '<div class="ss-seg">' + [["short_term", "4 weeks"], ["medium_term", "6 months"], ["long_term", "All time"]].map(function (r) { return '<button class="btn small' + (r[0] === range ? " primary" : "") + '" data-range="' + r[0] + '" aria-pressed="' + (r[0] === range) + '">' + r[1] + "</button>"; }).join("") + "</div>";
    if (!home || home.range !== range) return suggestView() + pick + '<p class="muted">Loading…</p>';
    return suggestView() + pick + (home.error ? '<p class="muted">' + esc(home.error) + "</p>" : "") +
      "<h2>Your top artists</h2>" + artistGrid(home.artists, "Nothing here yet.") +
      "<h2>Your top songs</h2>" + songList(vis(home.tracks), "Nothing here yet.") +
      "<h2>Recently played</h2>" + songList(vis(home.recent), "Nothing here yet.");
  }
  // Followed artists, and finding more to follow.
  var followed = null, followedKey = "", artFound = null, artQ = "";
  function artistGrid(list, empty) {
    if (!list.length) return '<p class="muted">' + empty + "</p>";
    return '<div class="ss-grid">' + list.map(function (a) { return '<article class="card ss-item ss-artist"><div class="ss-open" data-artist="' + esc(a.id) + '" role="button" tabindex="0" aria-label="Albums by ' + esc(a.name) + '"><span class="ss-pic">' + img(a.art) + "</span><strong>" + esc(a.name) + '</strong></div>' + sTag(a) + '<div class="ss-two">' + likeBtn("artist", a.id, a.followed, a.name) + "</div></article>"; }).join("") + "</div>";
  }
  function artistsView() {
    var key = S.job.finishedAt || "-";
    if (key !== followedKey && !S.job.running) { followedKey = key; api("GET", "api/followed").then(function (j) { followed = j.artists; if (tab === "artists" && !settings) render(); }).catch(function () { followedKey = ""; }); }
    var m = q ? match() : null;
    return '<form class="ss-find" id="artForm"><input class="f" id="artq" type="search" placeholder="Find an artist to follow" aria-label="Find an artist to follow" value="' + esc(artQ) + '"><button class="btn primary">Find</button></form>' +
      (artFound ? "<h2>On Spotify</h2>" + artistGrid(artFound, "No artist found.") : "") +
      "<h2>You follow</h2>" + (followed === null ? '<p class="muted">Loading…</p>' : artistGrid(m ? followed.filter(m) : followed, S.needsReconnect ? "Connect Spotify again to see them." : "No artists yet. Sync, or find one above."));
  }
  // One artist: everything they have released, whether or not it is in your library.
  var page = null;   // { id, data, error }
  function openArtist(id) {
    closePanes(); settings = false; var asked = page = { id: id, data: null, error: "" };
    render(); window.scrollTo(0, 0);
    api("GET", "api/artist?id=" + encodeURIComponent(id)).then(function (j) { asked.data = j; }).catch(function (e) { asked.error = e.message; }).then(function () { if (page === asked) render(); });
  }
  function artistPage() {
    var back = '<div class="ss-head" style="margin:0"><button class="btn small" data-artback>Back</button></div>';
    if (!page.data) return back + '<p class="muted">' + (page.error ? esc(page.error) : "Loading…") + "</p>";
    var a = page.data.artist, mine = {}; S.albums.forEach(function (x) { mine[x.id] = x; });
    var list = page.data.albums.map(function (x) { return mine[x.id] ? Object.assign({}, x, { n_saved: mine[x.id].n_saved, n_songs: mine[x.id].n_songs }) : x; });
    return back + '<section class="card ss-who"><span class="ss-pic">' + img(a.art) + "</span><h2>" + esc(a.name) + "</h2>" + likeBtn("artist", a.id, a.followed, a.name) + "</section>" +
      [["album", "Albums"], ["single", "Singles and EPs"], ["compilation", "Compilations"]].map(function (g) {
        var some = list.filter(function (x) { return x.group === g[0]; });
        return some.length ? "<h2>" + g[1] + "</h2>" + albums(some) : "";
      }).join("") + (list.length ? "" : '<p class="muted">Spotify lists no releases for this artist.</p>');
  }
  function reconnect() {
    if (!S.connected) return '<p class="muted">Spotify not connected. Connect it in Settings.</p>';
    return S.needsReconnect ? '<section class="card ss-recon"><p>Connect Spotify again to use the heart button, Home and Artists.</p><button class="btn primary" data-connect>Connect again</button></section>' : "";
  }
  function setLike(type, id, on) {
    api("POST", "api/like", { type: type, id: id, on: on }).then(function () {
      var mark = function (list, key) { (list || []).forEach(function (x) { if (x.id === id) x[key] = on ? 1 : 0; }); };
      if (type === "track") { mark(shown, "liked"); mark(view && view.tracks, "liked"); if (home) { mark(home.tracks, "liked"); mark(home.recent, "liked"); } }
      if (type === "artist") { if (home) mark(home.artists, "followed"); mark(artFound, "followed"); if (found) mark(found.artists, "followed"); if (page && page.data && page.data.artist.id === id) page.data.artist.followed = on ? 1 : 0; followedKey = ""; }
      songsKey = "";
      if (type === "track" && id === nowId) { nowLiked = on; drawHeart(); }
      if (sugg) { if (type === "track") mark(sugg.songs, "liked"); if (type === "artist") mark(sugg.artists, "followed"); }
      toast(type === "playlist" ? (on ? "Playlist added to yours" : "Playlist removed") : type === "artist" ? (on ? "Following" : "Unfollowed") : type === "album" ? (on ? "Album saved" : "Album removed") : on ? "Added to Liked Songs" : "Removed from Liked Songs");
      load().then(function () { if (!dlg.open) return; if (songAt >= 0) showSong(songAt); else if (view) drawList(); });
    }).catch(oops);
  }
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
  // The sync button: a ring that fills as the library is read (a turning arc until the size of the job is known).
  var wasSyncing = false, doneT = 0, seenSync = null, syncedT = 0;
  // After a sync the library's totals show across the top bar for a few seconds (tap to close).
  function showSynced() {
    var bar = document.querySelector(".topbar"), st = S.stats, old = el("synced");
    if (old) old.remove();
    clearTimeout(syncedT);
    var n = document.createElement("button"); n.type = "button"; n.id = "synced"; n.className = "ss-synced"; n.setAttribute("role", "status");
    n.textContent = st.playlists + " playlists · " + st.albums + " albums · " + st.tracks + " songs · synced " + when(S.job.finishedAt);
    n.onclick = function () { n.remove(); };
    bar.classList.add("ss-has"); bar.appendChild(n);
    syncedT = setTimeout(function () { n.remove(); }, 5000);
  }
  function keepSyncBtn() {
    var b = el("tbSync"); if (!b || !S) return;
    var j = S.job, c = b.querySelector("circle"), run = !!j.running, wait = run && !j.total;
    b.hidden = !S.connected;
    b.classList.toggle("busy", run); b.classList.toggle("wait", wait);
    if (run) { clearTimeout(doneT); b.classList.remove("done"); c.style.strokeDashoffset = String(wait ? 75 : 100 - (j.pct || 0)); }
    else if (wasSyncing || (seenSync !== null && (j.finishedAt || "") !== seenSync)) {   // close the ring, hold it a moment, then say how it went
      b.classList.add("done"); c.style.strokeDashoffset = "0";
      doneT = setTimeout(function () { b.classList.remove("done"); c.style.strokeDashoffset = "100"; }, 2000);
      if (j.errors) toast("Sync finished, " + j.errors + (j.errors === 1 ? " problem: " : " problems. Last: ") + (j.message || "some artwork didn't load"));
      if (j.finishedAt) showSynced();
    }
    b.title = run ? "Syncing" + (wait ? "" : " \u2014 " + (j.pct || 0) + "%") : "Sync library";
    b.setAttribute("aria-label", b.title);
    wasSyncing = run;
    if (!run) seenSync = j.finishedAt || "";
  }
  function syncNow() {
    if (!S || S.job.running) return toast("Already syncing");
    api("POST", "api/sync", { what: "all" }).then(load).catch(function (e) { load(); oops(e); });
  }
  // A sync the Umbrel starts by itself shows too: look now and then, and only redraw when one is running.
  setInterval(function () { if (!document.hidden && S && S.connected && !S.job.running) api("GET", "api/state").then(function (j) { if (j.job.running || (j.job.finishedAt || "") !== (S.job.finishedAt || "")) load(); }).catch(function () {}); }, 20000);
  function keepDlBtn() { var b = el("tbDl"), ring = b ? b.querySelector(".tb-ring") : null, c = ring && ring.querySelector("circle"), d = S && S.dl; if (!b) return; b.hidden = !(d && (d.running || d.finishedAt)); if (!ring || !c) return;
    var sum = ((d && d.items) || []).reduce(function (n, it) { return n + (it.state === "saving" ? it.pct || 0 : it.state === "waiting" ? 0 : 100); }, 0);
    var pct = d && d.running ? Math.max(0, Math.min(100, Math.round(sum / Math.max(1, d.total)))) : 0;
    if (d && d.running) ring.removeAttribute("hidden"); else ring.setAttribute("hidden", ""); /* an SVG has no .hidden of its own */ c.style.strokeDashoffset = String(100 - pct); b.title = d && d.running ? "Downloads \u2014 " + pct + "%" : "Downloads"; }
  function drawDl() {
    var d = S && S.dl, e = el("dlg");
    if (dlOpen && e) {
      var items = (d && d.items) || [];
      e.innerHTML = '<div class="ss-head" style="margin:0 0 8px"><h2>Downloads</h2><div class="ss-two">' + (d && d.running ? '<button class="btn small danger" data-dlcancel>Cancel</button>' : "") + icBtn("close", ' data-close', "Close") + "</div></div>" +
        (d && d.running ? '<p class="muted">' + esc(d.label) + " · " + d.done + " of " + d.total + (d.errors ? " · " + d.errors + " failed" : "") + "</p>" : d && d.finishedAt ? '<p class="muted">' + (d.cancel ? "Cancelled" : "Finished") + " · " + when(d.finishedAt) + (d.ready ? ' · <a href="api/save/zip?key=' + encodeURIComponent(d.key) + '">Save to this device</a>' : "") + "</p>" : "") +
        (items.length ? items.map(function (it) {
          return '<div class="ss-track"><div class="ss-grow"><div>' + esc(it.title) + "<small>" + esc(it.artist) + " · " + (it.state === "done" ? "saved" : it.state === "failed" ? "failed" : it.state === "saving" ? (it.stage === "downloading" ? "downloading " + Math.round(it.pct) + "%" : it.stage === "converting" ? "converting…" : "finding the song…") : it.state === "skipped" ? "skipped" : "waiting") + "</small></div>" +
            '<div class="ss-bar ss-mini' + (it.state === "saving" && it.stage !== "downloading" ? " busy" : "") + '"><i style="width:' + (it.state === "done" ? 100 : Math.round(it.pct || 0)) + '%"></i></div></div></div>';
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
  function playQueue(i) { if (queue.some(function (x) { return localFor(x.id); })) unlock(); ai = -1; qi = i; drawQueue(); playSong(queue[i]); }
  function addToQueue(t) { queue.push(queued(t)); keepQueue(); drawQueue(); toast("Added to queue"); }
  function queued(t) { return { id: t.id, title: t.title, artist: t.artist, album: t.album || "", art: t.art || "", dur: t.duration_ms || 0, explicit: t.explicit || 0 }; }
  function drawQueue() {
    var d = el("dlg");
    if (qOpen) {
      d.innerHTML = '<div class="ss-head" style="margin:0 0 8px"><h2>Queue</h2><div class="ss-two"><button class="btn small danger" data-qclear>Clear</button><button class="btn small" data-close>Close</button></div></div>' +
        (queue.length ? queue.map(function (s, i) {
          return '<div class="ss-track ss-qrow" draggable="true" data-qrow="' + i + '" title="Drag to reorder">' + thumb(s, byTrack[s.id]) + "<div>" + esc(s.title) + "<small>" + esc(s.artist) + (i === qi ? " · playing" : "") + "</small></div>" +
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

  // Explicit songs can be hidden from the lists (Settings).
  function listPrefs() { return pref("joolzjamz") || {}; }
  function showArt() { return !listPrefs().hideArt; }
  function vis(list) { return listPrefs().hideEx ? list.filter(function (x) { return !x.explicit; }) : list; }
  var box = document.getElementById("q");
  function match() { var words = q.toLowerCase().split(/\s+/); return function (x) { var s = [x.title, x.name, x.artist, x.album, x.owner, String(x.released || "").slice(0, 4)].join(" ").toLowerCase(); return words.every(function (w) { return s.indexOf(w) >= 0; }); }; }
  function clock(ms) { var s = Math.round(ms / 1000); return Math.floor(s / 60) + ":" + ("0" + s % 60).slice(-2); }
  function remember(list) { return list.map(function (t) { return shown.push(t) - 1; }); }
  function rows(list) {
    var at = remember(list);
    return list.map(function (t, i) { return '<div class="ss-track" role="button" tabindex="0" data-song="' + at[i] + '">' + thumb(t, byTrack[t.id]) + "<div>" + esc(t.title) + "<small>" + esc(t.artist) + " · " + esc(t.album) + "</small></div>" + sTag(t) + "<small>" + clock(t.duration_ms) + "</small></div>"; }).join("");
  }
  var LIMIT = 200;   // keeps big libraries quick; search narrows it down
  function songList(list, empty) {
    if (!list.length) return '<p class="muted">' + empty + "</p>";
    return '<section class="card ss-list">' + rows(list.slice(0, LIMIT)) + "</section>" + (list.length > LIMIT ? '<p class="muted">Showing ' + LIMIT + " of " + list.length + ". Search to find the rest.</p>" : "");
  }
  function results() {
    var m = match(), pl = S.playlists.filter(m), al = S.albums.filter(m);
    var extra = others();
    return "<h2>Songs in your library</h2>" + songList(vis(songs).filter(m), "No songs match.") +
      (extra.length ? '<h2>Other files in your music folder</h2><section class="card ss-list">' + fileRows(extra) + "</section>" : "") +
      (pl.length ? "<h2>Playlists</h2>" + playlists(pl) : "") + (al.length ? "<h2>Albums</h2>" + albums(al) : "") +
      (S.connected ? "<h2>On Spotify</h2>" + (found === null ? '<button class="btn" data-find>Search all of Spotify</button>' : spotifyResults()) : "");
  }
  function spotifyResults() {
    if (!found.songs.length && !found.albums.length && !found.artists.length) return '<p class="muted">Nothing found on Spotify.</p>';
    return (found.artists.length ? "<h2>Artists</h2>" + artistGrid(found.artists, "") : "") +
      (found.albums.length ? "<h2>Albums</h2>" + albums(found.albums) : "") +
      (found.songs.length ? "<h2>Songs</h2>" + songList(vis(found.songs), "No songs.") : "");
  }
  // One song: its cover, details, play and download.
  function showSong(i) {
    var t = shown[i]; if (!t) return;
    qOpen = false; fOpen = false; songAt = i;
    var minePls = S.playlists.filter(function (p) { return p.readable && p.id !== "liked"; });
    dlg.innerHTML = '<div class="ss-head" style="margin:0 0 10px">' + (view ? '<button class="btn small" data-back>Back</button>' : "<span></span>") + '<button class="btn small" data-close>Close</button></div>' +
      '<div class="ss-song"><span class="ss-pic ss-big">' + img(t.art) + eMark(t) + '</span><h2>' + esc(t.title) + '</h2><p class="muted">' + esc(t.artist) + '</p><p class="muted">' + esc(t.album) + " · " + clock(t.duration_ms) + "</p>" +
      (byTrack[t.id] || []).map(function (f) { return '<div class="ss-track ss-file">' + badge("inline", "Downloaded") + "<div>Downloaded<small>" + esc(f.format) + " · " + mb(f.size || 0) + "</small></div>" + icBtn("edit", ' data-libedit="' + esc(f.path) + '"', "Edit or play the file") + icBtn("trash", ' data-savedel="' + esc(f.path) + '"', "Delete the file", "danger") + "</div>"; }).join("") +
      '<div class="ss-acts">' + icBtn("play", ' data-play="track" data-id="' + esc(t.id) + '"', "Play " + t.title, "primary") + icBtn("queue", ' data-queue="' + i + '"', "Add " + t.title + " to queue") + likeBtn("track", t.id, t.liked, t.title) + icBtn("save", ' data-save="track" data-id="' + esc(t.id) + '"', "Save " + t.title) + "</div>" +
      (S.connected && minePls.length ? '<div class="ss-add"><label for="pladd">Add to playlist</label><div><select class="f" id="pladd">' + minePls.map(function (p) { return '<option value="' + esc(p.id) + '">' + esc(p.name) + "</option>"; }).join("") + '</select>' + icBtn("plus", ' data-pladd="' + esc(t.id) + '"', "Add to playlist") + "</div></div>" : "") +
      (t.album_id && !S.albums.some(function (a) { return a.id === t.album_id; }) ? '<div class="ss-add"><button class="btn" data-like="album" data-id="' + esc(t.album_id) + '" data-on="1">Save album to your library</button></div>' : "") + "</div>";
    if (!dlg.open) dlg.show();
  }
  // The song list is fetched again only after a sync changes the library.
  function loadSongs() {
    var key = S.job.finishedAt + ":" + S.stats.tracks;
    if (key === songsKey || S.job.running) return;
    songsKey = key; api("GET", "api/songs").then(function (j) { songs = j.songs;
      if (!settings && (q || tab === "songs")) render(); }).catch(function () { songsKey = ""; });
  }

  function saving() {
    var d = S.dl;
    if (!d || !d.ready || !d.key || d.key === lastZip) return "";   // the finished folder, straight to this device
    lastZip = d.key; location.href = "api/save/zip?key=" + encodeURIComponent(d.key);
    return "";
  }

  // Downloaded files: music in the Music folder. The list follows the server's rescans, so files other apps add or remove show up too.
  var savedFiles = [], savedKey = "", byTrack = {};
  function loadSaved() {
    var key = (S.dl && S.dl.finishedAt || "") + ":" + S.savedScanAt;
    if (key === savedKey) return Promise.resolve();
    savedKey = key;
    return api("GET", "api/saved").then(function (j) {
      savedFiles = j.saved; byTrack = {};
      savedFiles.forEach(function (f) { if (f.track_id) (byTrack[f.track_id] = byTrack[f.track_id] || []).push(f); });
      if (!settings) render();
      if (view) drawList();
    }).catch(function () { savedKey = ""; });
  }
  var DOWN = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v10m-4.5-4 4.5 4.5 4.5-4.5M6 19h12"/></svg>';
  function badge(cls, label, text) { return '<span class="ss-dlb ' + cls + '" title="' + esc(label) + '" aria-label="' + esc(label) + '">' + DOWN + (text || "") + "</span>"; }
  // Explicit songs carry an E on the picture, top left; the download mark sits bottom right.
  function eMark(t) { return t && t.explicit ? '<span class="ss-e" title="Explicit" aria-label="Explicit">E</span>' : ""; }
  // A song's picture, marked when the song is explicit or downloaded.
  function thumb(t, downloaded) {
    var pic = showArt() && t.art ? '<img alt="" loading="lazy" src="' + esc(t.art) + '">' : '<i></i>';
    return '<span class="ss-thumb">' + pic + eMark(t) + (downloaded ? badge("", "Downloaded") : "") + "</span>";
  }
  // A playlist or album cover: solid mark when every song is downloaded, a count when only some are.
  function cover(x) {
    var mark = !x.n_saved ? "" : x.n_saved >= x.n_songs ? badge("big", "Downloaded") : badge("big part", x.n_saved + " of " + x.n_songs + " downloaded", "<b>" + x.n_saved + "/" + x.n_songs + "</b>");
    return '<span class="ss-pic">' + (x.id === "liked" ? '<span class="ss-liked" aria-hidden="true">♥</span>' : img(x.art)) + mark + "</span>";
  }

  // Songs tab: Spotify's songs plus any other music files in the folder. Select edits or deletes several downloaded files at once.
  var picking = false, picked = {}, editing = null;
  var mb = function (n) { return n > 1048576 ? (n / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(n / 1024)) + " kB"; };
  var fileUrl = function (p, extra) { return "api/library/file?path=" + encodeURIComponent(p) + (extra || ""); };
  function filesShown() { var list = vis(savedFiles); return q ? list.filter(match()) : list; }
  function others() {
    var known = {}; songs.forEach(function (t) { known[t.id] = 1; });
    return filesShown().filter(function (f) { return !known[f.track_id]; });
  }
  function fileRows(list) {
    return list.slice(0, LIMIT).map(function (f) {
      var inner = thumb(f, true) + "<div>" + esc(f.title) + "<small>" + esc(f.artist) + " · " + esc(f.album) + " · " + esc(f.format) + " · " + mb(f.size || 0) + "</small></div>";
      return picking ? '<label class="ss-track"><input type="checkbox" class="ss-pick" data-pick="' + esc(f.path) + '"' + (picked[f.path] ? " checked" : "") + ">" + inner + "</label>"
        : '<div class="ss-track ss-open" role="button" tabindex="0" data-libedit="' + esc(f.path) + '">' + inner + "</div>";
    }).join("") + (list.length > LIMIT ? '<p class="muted">Showing ' + LIMIT + " of " + list.length + ". Search to find the rest.</p>" : "");
  }
  function songsView() {
    var n = Object.keys(picked).length;
    var bar = '<div class="ss-acts ss-bar2">' + (picking
      ? '<button class="btn small" data-libpick>Done</button><button class="btn small" data-libpickall>All</button><button class="btn small primary" data-libbulk' + (n ? "" : " disabled") + ">Edit " + n + '</button><button class="btn small danger" data-libbulkdel' + (n ? "" : " disabled") + ">Delete " + n + "</button>"
      : (savedFiles.length ? '<button class="btn small" data-libpick>Select downloads</button>' : "")) + "</div>";
    if (picking) return bar + (filesShown().length ? '<section class="card ss-list">' + fileRows(filesShown()) + "</section>" : '<p class="muted">No downloaded files.</p>');
    var extra = others(), list = vis(songs);
    return bar + (list.length || !extra.length ? songList(list, "No songs yet.") : "") +
      (extra.length ? '<h2>Other files in your music folder</h2><section class="card ss-list">' + fileRows(extra) + "</section>" : "");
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
  function refreshFiles() { savedKey = ""; return load().then(loadSaved); }   // the covers' marks come with the state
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
        refreshFiles();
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
      var heart = p.id !== "liked" && !p.readable ? likeBtn("playlist", p.id, S.playlists.some(function (x) { return x.id === p.id; }), p.name) : "";   // your own are already yours
      return '<article class="card ss-item"><div class="ss-cw"><div data-list="' + esc(p.id) + '" role="button" tabindex="0" aria-label="Show songs in ' + esc(p.name) + '">' + cover(p) + "</div>" + sTag(p) + heart + "</div><strong>" + esc(p.name) + "</strong><small>" +
        (p.readable ? p.total + " songs</small><small>" + when(p.synced_at) : "By " + esc(p.owner) + (p.suggested ? "" : " · cover only")) + "</small>" +
        '<div class="ss-two">' + playBtn("playlist", p.id, p.name) + (p.suggested ? "" : icBtn("save", ' data-save="playlist" data-id="' + esc(p.id) + '"', "Save " + p.name) + icBtn("queue", ' data-queue-list="playlist" data-id="' + esc(p.id) + '"', "Queue " + p.name)) + "</div></article>";
    }).join("") + "</div>";
  }
  function albums(list) {
    list = list || S.albums;
    if (!list.length) return '<p class="muted">No saved albums yet.</p>';
    return '<div class="ss-grid">' + list.map(function (a) { var mine = S.albums.some(function (x) { return x.id === a.id; }); return '<article class="card ss-item"><div class="ss-cw"><div data-album="' + esc(a.id) + '" role="button" tabindex="0" aria-label="Show songs in ' + esc(a.name) + '">' + cover(a) + "</div>" + sTag(a) + likeBtn("album", a.id, mine, a.name) + "</div><strong>" + esc(a.name) + "</strong><small>" + esc(a.artist) + "</small><small>" + a.total + " songs · " + esc(String(a.released).slice(0, 4)) + "</small>" + '<div class="ss-two">' + playBtn("album", a.id, a.name) + icBtn("save", ' data-save="album" data-id="' + esc(a.id) + '"', "Save " + a.name) + icBtn("queue", ' data-queue-list="album" data-id="' + esc(a.id) + '"', "Queue " + a.name) + "</div></article>"; }).join("") + "</div>";
  }
  function settingsView() {
    return '<section class="card"><h2>Spotify</h2>' + (S.connected ? '<p class="muted">Connected' + (S.spotifyName ? " as " + esc(S.spotifyName) : "") + ". Lists refresh automatically.</p><div class=\"ss-acts\"><button class=\"btn danger\" data-disconnect>Disconnect</button></div>" :
      '<p class="muted">1. At developer.spotify.com create an app and add this Redirect URI:</p><code class="ss-code">' + esc(S.redirectUri) + "</code>" +
      (S.redirectUri.indexOf("https://") ? '<p class="muted">Spotify only accepts https. Open this app on its https (Tailscale) address to connect.</p>' : "") +
      '<label class="f">2. Client ID<input class="f" id="cid" autocomplete="off" spellcheck="false" value="' + esc(S.clientId) + '"></label><div class="ss-acts"><button class="btn primary" data-connect>Save and connect</button></div>') + "</section>" +
      (function () { var lp = listPrefs(); return '<section class="card"><h2>Songs and saving</h2><p class="muted">Downloaded songs play from your Umbrel, with their details on the lock screen; the rest stream from Spotify (Premium, internet needed). Save makes a copy of each song as a music file (mp3 or m4a, with a bitrate of your choice) into the app\'s Saved folder on the Umbrel, or straight to the device you are using. Details, covers and lyrics are saved too.</p>' +
      '<label class="inline"><input type="checkbox" id="hideEx"' + (lp.hideEx ? " checked" : "") + '> Hide explicit songs (they otherwise show an E on the artwork)</label>' +
      '<label class="inline"><input type="checkbox" id="hideArt"' + (lp.hideArt ? " checked" : "") + '> Hide album artwork in lists</label></section>'; })() +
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
    if (!settings && document.activeElement && document.activeElement.id === "artq") return;   // not while typing
    if (settings && document.activeElement && /^(cid|setFmt|setRate|setDest|hideEx|hideArt)$/.test(document.activeElement.id)) return;
    menubar.querySelectorAll("[data-tab]").forEach(function (b) { b.setAttribute("aria-selected", b.dataset.tab === tab); });
    if (!dlg.open) shown = [];
    main.innerHTML = settings ? settingsView() : page ? saving() + artistPage() : q ? results() : reconnect() + saving() + (tab === "home" ? homeView() : tab === "artists" ? artistsView() : tab === "albums" ? albums() : tab === "songs" ? songsView() : '<div class="ss-new">' + (S.connected ? '<button class="btn" data-newpl>' + IC.plus + " New playlist</button>" : "") + "</div>" + playlists());
  }
  function load() {
    clearTimeout(timer);
    return api("GET", "api/state").then(function (j) { var first = !S; S = j; if (first) { start(); if (j.connected) api("POST", "api/sync", { what: "lists" }).then(function () { if (!timer) timer = setTimeout(load, 2000); }).catch(function () {}); } setupPlayer(); loadSongs(); loadSaved(); keepQueue(); keepDlBtn(); keepSyncBtn(); if (dlOpen) drawDl(); render(); if (j.job.running || (j.dl && j.dl.running)) timer = setTimeout(load, 2000); }).catch(oops);
  }
  function start() {
    var mine = pref("joolzjamz") || {};
    if (/^(home|playlists|albums|songs|artists)$/.test(mine.tab)) tab = mine.tab;
    if (window.JZTheme && mine.theme !== undefined) JZTheme.set(mine.theme, true);
    if (window.JZBar) JZBar.setUser({ name: S.user.name });
    if (!S.connected) settings = true;
    if (/spotify=failed/.test(location.search)) toast("Spotify did not connect. Try again.");
    if (location.search) history.replaceState(null, "", location.pathname);
    if (QA) QA.offer();
  }
  var songAt = -1;
  function closePanes() { songAt = -1; view = null; qOpen = false; dlOpen = false; fOpen = false; lyOpen = false; if (dlg.open) dlg.close(); if (document.activeElement) document.activeElement.blur(); }
  function waitSync(then, n) {   // wait for a running sync job to finish (12 tries max), then continue
    api("GET", "api/state").then(function (j) { S = j; if (j.job.running && (n || 0) < 12) setTimeout(function () { waitSync(then, (n || 0) + 1); }, 1500); else then(); }).catch(then);
  }
  function showList(type, id, retried) {
    qOpen = false; fOpen = false;
    var p = (type === "album" ? S.albums : S.playlists).filter(function (x) { return x.id === id; })[0];
    if (type === "album") return void api("GET", "api/album?id=" + encodeURIComponent(id)).then(function (j) { view = { type: type, p: p || j.album, id: id, tracks: j.tracks }; drawList(); }).catch(oops);
    api("GET", "api/tracks?" + type + "=" + encodeURIComponent(id)).then(function (j) {
      view = { type: type, p: p, id: id, tracks: j.tracks, fetching: S.connected && !retried && !j.tracks.length };
      drawList();
      if (view.fetching) api("POST", "api/sync", { what: id }).then(function () { waitSync(function () { if (view && view.id === id && view.type === type) showList(type, id, true); }); }).catch(function () { if (view && view.id === id) { view.fetching = false; drawList(); } });
    }).catch(oops);
  }
  function drawList() {
    songAt = -1;
    var p = view.p, vt = vis(view.tracks);
    var at = vt.length ? remember(vt) : [];
    dlg.innerHTML = '<div class="ss-head" style="margin:0 0 8px"><h2>' + esc(p.name) + '</h2><div class="ss-two">' + (view.type === "playlist" && view.id !== "liked" ? (p.readable ? icBtn("edit", ' data-plrename', "Rename " + p.name) + icBtn("trash", ' data-pldelete', "Delete " + p.name, "danger") : likeBtn("playlist", view.id, S.playlists.some(function (x) { return x.id === view.id; }), p.name)) : "") + (view.type === "album" ? likeBtn("album", view.id, S.albums.some(function (a) { return a.id === view.id; }), p.name) : "") + icBtn("close", ' data-close', "Close") + "</div></div>" +
      (vt.length ? '<div class="ss-acts" style="margin-top:0">' + playBtn(view.type, view.id, p.name) + icBtn("queue", ' data-queue-list="' + esc(view.type) + '" data-id="' + esc(view.id) + '"', "Queue " + p.name) + icBtn("save", ' data-save="' + esc(view.type) + '" data-id="' + esc(view.id) + '"', "Save all of " + p.name) + "</div>" : "") +
      (vt.length ? vt.map(function (t, i) {
        return '<div class="ss-track" role="button" tabindex="0" data-song="' + at[i] + '">' + thumb(t, byTrack[t.id]) + "<div>" + esc(t.title) + "<small>" + esc(t.artist) + " · " + esc(t.album) + "</small></div><small>" + clock(t.duration_ms) + "</small>" +
          (view.type === "playlist" && view.id !== "liked" ? '<button class="btn small danger" data-plremove="' + esc(t.id) + '" data-pl="' + esc(view.id) + '" aria-label="Remove ' + esc(t.title) + ' from this playlist">✕</button>' : "") + "</div>";
      }).join("") : '<p class="muted">' + (view.fetching ? "Listing its songs…" : p.readable && view.type === "playlist" && !p.total ? "This playlist is empty. Open any song and use Add to playlist." : view.type === "album" || p.readable ? "No songs listed yet — they appear after the next automatic refresh." : "Spotify only shares the songs of playlists you own or help edit.") + "</p>");
    if (!dlg.open) dlg.show();   // not modal, so the player stays usable
  }
  function savePref(b) { api("POST", "api/prefs", b).catch(function () {}); }
  document.addEventListener("keydown", function (e) { if ((e.key === "Enter" || e.key === " ") && e.target.matches("[role=button]")) { e.preventDefault(); e.target.click(); } });
  document.addEventListener("change", function (e) {
    var t = e.target, mine = (S && S.user && S.user.prefs && (S.user.prefs["joolzjamz"] = S.user.prefs["joolzjamz"] || {})) || {};
    if (t.dataset.pick !== undefined) { if (t.checked) picked[t.dataset.pick] = 1; else delete picked[t.dataset.pick]; render(); }
    else if (t.id === "hideEx" || t.id === "hideArt") { mine[t.id] = t.checked; savePref(t.id === "hideEx" ? { hideEx: t.checked } : { hideArt: t.checked }); render(); }
  });
  document.addEventListener("click", function (e) {
    var t = e.target.closest("[data-tab],[data-artist],[data-artback],[data-like],[data-newpl],[data-range],[data-settings],[data-open-settings],[data-list],[data-album],[data-song],[data-back],[data-find],[data-close],[data-play],[data-ctl],[data-connect],[data-disconnect],[data-quick],[data-signout],[data-logout],[data-save],[data-queue],[data-pladd],[data-plremove],[data-savedel],[data-plrename],[data-pldelete],[data-qplay],[data-qup],[data-qdown],[data-qdel],[data-qclear],[data-saveset],[data-queue-list],[data-dlcancel],[data-fsbrowse],[data-fsup],[data-fsdir],[data-fsuse],[data-libedit],[data-libpick],[data-libpickall],[data-libbulk],[data-libbulkdel],[data-libsave]");
    if (!t) return;
    var d = t.dataset;
    if (d.play) play(d.play, d.id, d.track);
    else if (d.ctl) control(d.ctl);
    else if (d.save) startSave(d.save, d.id);
    else if (t.hasAttribute("data-saveset")) { var sv = { saveFormat: el("setFmt").value, saveRate: +el("setRate").value, saveDest: el("setDest").value }; savePref(sv); S.user.prefs["joolzjamz"] = Object.assign(pref("joolzjamz") || {}, sv); toast("Saved. New saves use these."); }
    else if (d.queueList) tracksFor(d.queueList, d.id).then(function (list) { list.forEach(function (x) { queue.push(queued(x)); }); keepQueue(); drawQueue(); toast("Added " + list.length + " songs to the queue"); }).catch(oops);
    else if (t.hasAttribute("data-dlcancel")) { if (confirm("Cancel the running save?")) api("POST", "api/save/cancel", {}).then(function () { load(); toast("Cancelled"); }).catch(oops); }
    else if (t.hasAttribute("data-fsbrowse")) { closePanes(); fOpen = true; showFs(S.saveRoot); }
    else if (t.hasAttribute("data-fsup")) showFs(fsParent);
    else if (d.fsdir) showFs(fsDir + "/" + d.fsdir);
    else if (t.hasAttribute("data-fsuse")) { api("POST", "api/save-root", { path: fsDir }).then(function () { S.saveRoot = fsDir; fOpen = false; dlg.close(); settings = true; render(); toast("Music folder set"); }).catch(oops); }
    else if (d.libedit !== undefined) editFile(d.libedit);
    else if (t.hasAttribute("data-libpick")) { picking = !picking; picked = {}; render(); }
    else if (t.hasAttribute("data-libpickall")) { filesShown().forEach(function (f) { picked[f.path] = 1; }); render(); }
    else if (t.hasAttribute("data-libbulk")) editMany();
    else if (t.hasAttribute("data-libbulkdel")) deleteMany();
    else if (t.hasAttribute("data-libsave")) saveEdit(t);
    else if (d.queue) addToQueue(shown[+d.queue]);
    else if (d.pladd) { var sel = document.getElementById("pladd"); api("POST", "api/playlist/add", { playlist: sel ? sel.value : "", track: d.pladd }).then(function () { toast("Added to playlist"); if (view) showList(view.type, view.id); load(); }).catch(oops); }
    else if (t.hasAttribute("data-plrename")) { var nn = prompt("New name for the playlist (changes on Spotify too):", view.p.name); if (nn) api("POST", "api/playlist/edit", { playlist: view.id, name: nn, description: view.p.description || "" }).then(function () { view.p.name = nn; drawList(); load(); toast("Renamed"); }).catch(oops); }
    else if (t.hasAttribute("data-pldelete")) { if (confirm("Delete this playlist? It is removed from your Spotify account too.")) api("POST", "api/playlist/delete", { playlist: view.id }).then(function () { closePanes(); load(); toast("Deleted"); }).catch(oops); }
    else if (d.plremove) { if (confirm("Remove this song from the playlist? This changes the playlist on Spotify too, and removes every copy of the song in it.")) api("POST", "api/playlist/remove", { playlist: d.pl, track: d.plremove }).then(function () { toast("Removed"); showList(view.type, view.id); load(); }).catch(oops); }
    else if (d.savedel) { if (confirm("Delete this saved file from the Umbrel?")) api("POST", "api/saved/delete", { path: d.savedel }).then(function () { if (dlg.open) closePanes(); refreshFiles(); toast("Deleted"); }).catch(oops); }
    else if (d.qplay !== undefined) playQueue(+d.qplay);
    else if (d.qup !== undefined) { var u = +d.qup; if (u > 0) { queue.splice(u - 1, 0, queue.splice(u, 1)[0]); if (qi === u) qi = u - 1; else if (qi === u - 1) qi = u; drawQueue(); } }
    else if (d.qdown !== undefined) { var v = +d.qdown; if (v + 1 < queue.length) { queue.splice(v + 1, 0, queue.splice(v, 1)[0]); if (qi === v) qi = v + 1; else if (qi === v + 1) qi = v; drawQueue(); } }
    else if (d.qdel !== undefined) { var w = +d.qdel; queue.splice(w, 1); if (qi === w) qi = -1; else if (qi > w) qi--; drawQueue(); }
    else if (t.hasAttribute("data-qclear")) { queue = []; qi = -1; drawQueue(); }
    else if (d.like) { if (d.like !== "playlist" || d.on || confirm("Remove this playlist from your Spotify library?")) setLike(d.like, d.id, !!d.on); }
    else if (d.artist) openArtist(d.artist);
    else if (t.hasAttribute("data-artback")) { closePanes(); page = null; render(); }
    else if (d.range) { range = d.range; render(); }
    else if (t.hasAttribute("data-newpl")) { var pn = prompt("Name for the new playlist:"); if (pn && pn.trim()) api("POST", "api/playlist/create", { name: pn }).then(function (j) { return load().then(function () { closePanes(); showList("playlist", j.id); toast("Playlist created"); }); }).catch(oops); }
    else if (d.tab) { closePanes(); page = null; home = null; artFound = null; artQ = ""; q = box.value = ""; tab = d.tab; settings = false; savePref({ tab: tab }); picking = false; picked = {}; render(); }
    else if (t.hasAttribute("data-settings") || t.hasAttribute("data-open-settings")) { closePanes(); settings = t.hasAttribute("data-open-settings") || !settings; render(); if (settings && !ver) api("GET", "api/version").then(function (v) { ver = v; render(); }).catch(function () {}); }
    else if (d.list) { closePanes(); showList("playlist", d.list); }
    else if (d.album) { closePanes(); showList("album", d.album); }
    else if (d.song) showSong(+d.song);
    else if (t.hasAttribute("data-back")) drawList();
    else if (t.hasAttribute("data-find")) { var asked = q; api("GET", "api/search?q=" + encodeURIComponent(q)).then(function (j) { if (asked === q) { found = j; render(); } }).catch(oops); }
    else if (t.hasAttribute("data-close")) { (qOpen || dlOpen || fOpen) ? (qOpen = dlOpen = fOpen = false, dlg.close()) : closePanes(); }
    else if (t.hasAttribute("data-connect")) api("POST", "api/spotify/client", { clientId: el("cid") ? el("cid").value : S.clientId }).then(function () { return api("POST", "api/spotify/connect"); }).then(function (j) { location.href = j.url; }).catch(oops);
    else if (t.hasAttribute("data-disconnect")) { if (confirm("Disconnect Spotify? What is already saved stays.")) { if (player) { player.disconnect(); nowPlaying(null); } api("POST", "api/spotify/disconnect").then(function () { location.reload(); }).catch(oops); } }
    else if (t.hasAttribute("data-quick")) QA.manage();
    else api("POST", "api/account/logout").catch(function () {}).then(function () { try { localStorage.removeItem("gd.token"); sessionStorage.removeItem("gd.token"); } catch (x) {} location.reload(); });
  });
  box.addEventListener("input", function () { if (dlg.open && !qOpen && !dlOpen) dlg.close(); view = null; qOpen = false; dlOpen = false; q = box.value.trim(); found = null; page = null; render(); });   // no blur here: the box must keep the keyboard
  document.addEventListener("submit", function (e) {
    if (e.target.id !== "artForm") return;
    e.preventDefault(); var asked = artQ = el("artq").value.trim(); el("artq").blur();
    if (!asked) { artFound = null; return render(); }
    api("GET", "api/followed/find?q=" + encodeURIComponent(asked)).then(function (j) { if (asked === artQ) { artFound = j.artists; render(); } }).catch(oops);
  });
  el("tbSync").addEventListener("click", syncNow);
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
