/* App version banner (opt-in: <script src="jz.js" data-version="api/version">).
   The app serves a PUBLIC json { version, since, latest } at that address: version = what is running, since = when that version first started (ms),
   latest = the newest version in the store (may be null). A small glass banner slides in under the top bar, then fades away by itself:
     "v0.8.7 · Updated"                 this version started within the last 3 days (data-version-days changes that)   - shows 6 s
     "v0.8.6 · Please update"           a newer version is in the store than the one running                              - shows 12 s
     "v0.8.7 · Updated, tap to reload"  the app was updated while this page was open                                       - stays until tapped
   Each news item is shown ONCE per device (remembered in localStorage): after it has been shown it counts as seen and never comes back; nothing is shown when there is no news
   (the app lists its version history in its own Settings). Tap the banner to dismiss it. Checked at load, every 10 minutes and when
   the tab comes back into view. Never blocks or breaks the page. */
(function () {
  var s = window.JZ_SCRIPT, url = s && s.getAttribute("data-version"); if (!url) return;
  var days = Number(s.getAttribute("data-version-days")) || 3, first = null, shown = null, el = null, timer = null;
  function num(v) { return String(v || "").split(".").map(function (x) { return parseInt(x, 10) || 0; }); }
  function newer(a, b) { var x = num(a), y = num(b), i; for (i = 0; i < 4; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); } return false; }
  function dmy(ms) { var d = new Date(ms); return ("0" + d.getDate()).slice(-2) + "/" + ("0" + (d.getMonth() + 1)).slice(-2) + "/" + d.getFullYear(); }
  function css() {
    if (document.getElementById("jz-ver-css")) return; var st = document.createElement("style"); st.id = "jz-ver-css";
    st.textContent = ".jz-vb{position:fixed;left:50%;top:calc(var(--dock-h,56px) + 10px);z-index:25;transform:translate(-50%,-14px);opacity:0;pointer-events:none;transition:opacity .35s,transform .35s;display:flex;align-items:center;gap:8px;max-width:calc(100vw - 24px);padding:7px 16px;border-radius:99px;border:1px solid var(--glass-line,rgba(0,0,0,.12));background:var(--glass,rgba(255,255,255,.75));-webkit-backdrop-filter:blur(18px) saturate(1.4);backdrop-filter:blur(18px) saturate(1.4);box-shadow:0 8px 24px rgba(0,0,0,.14);color:var(--text,inherit);font:inherit;font-size:.82rem;cursor:pointer;white-space:nowrap}" +
      ".jz-vb.on{opacity:1;transform:translate(-50%,0);pointer-events:auto}.jz-vb b{font-weight:700}.jz-vb i{width:8px;height:8px;border-radius:50%;background:#2f9e6b;flex:none}.jz-vb.up i{background:#f5a524}.jz-vb em{font-style:normal;font-weight:600;color:#2f9e6b}.jz-vb.up em{color:#b97500}[data-theme=dark] .jz-vb.up em{color:#ffc15a}" +
      "@media(prefers-reduced-motion:reduce){.jz-vb{transition:opacity .2s}}";
    document.head.appendChild(st);
  }
  function hide() { if (timer) { clearTimeout(timer); timer = null; } if (el) { el.classList.remove("on"); el.setAttribute("aria-hidden", "true"); } }
  function mount() { if (el) return el; css(); el = document.createElement("button"); el.type = "button"; el.className = "jz-vb"; el.setAttribute("role", "status"); el.addEventListener("click", function () { if (el.dataset.reload) location.reload(); else hide(); }); document.body.appendChild(el); return el; }
  function show(j) {
    if (!j || !j.version) return; if (first === null) first = j.version;
    var cls = "", txt = "", ms = 6000, reload = false, title = "";
    if (j.version !== first) { txt = "Updated, tap to reload"; ms = 0; reload = true; title = "This app was updated to v" + j.version + ". Tap to load it."; }
    else if (j.latest && newer(j.latest, j.version)) { cls = "up"; txt = "Please update"; ms = 12000; title = "v" + j.latest + " is available. Update it in umbrelOS or App Updater."; }
    else if (j.since && Date.now() - j.since < days * 86400000) { txt = "Updated"; title = "Updated to v" + j.version + " on " + dmy(j.since); }
    else return;
    var key = j.version + "|" + txt + "|" + (j.latest || ""); if (key === shown) return; shown = key;
    if (!reload) { try { var k = "jz.ver.seen:" + url; if (localStorage.getItem(k) === key) return; localStorage.setItem(k, key); } catch (x) { /* storage off: show it this once per page load */ } }
    var e = mount(); e.className = "jz-vb " + cls; e.dataset.reload = reload ? "1" : ""; e.title = title || "Version " + j.version;
    e.innerHTML = "<i></i><b>v" + j.version.replace(/[^0-9.]/g, "") + "</b>" + "<em>" + txt + "</em>"; e.removeAttribute("aria-hidden");
    if (timer) clearTimeout(timer); void e.offsetWidth; e.classList.add("on"); if (ms) timer = setTimeout(hide, ms);
  }
  function check() { try { fetch(url, { cache: "no-store" }).then(function (r) { return r.ok ? r.json() : null; }).then(show).catch(function () {}); } catch (x) {} }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", check); else check();
  setInterval(check, 600000);
  document.addEventListener("visibilitychange", function () { if (!document.hidden) check(); });
  window.JZVersion = { check: check, newer: newer, hide: hide };
})();
