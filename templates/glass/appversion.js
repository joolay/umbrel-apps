/* App version in the top bar (opt-in: <script src="jz.js" data-version="api/version">).
   The app serves a PUBLIC json { version, since, latest } at that address: version = what is running, since = when that version first started (ms),
   latest = the newest version in the store (may be null). The bar shows "v0.8.6" next to the app name, plus a tag:
     "Updated, tap to reload"  the server now runs a newer version than this page loaded (reloading gets it);
     "Please update"           a newer version is in the store than the one running;
     "Updated"                 this version started within the last 3 days (data-version-days changes that).
   Checked at load, every 10 minutes and when the tab comes back into view. Never blocks or breaks the page. */
(function () {
  var s = window.JZ_SCRIPT, url = s && s.getAttribute("data-version"); if (!url) return;
  var days = Number(s.getAttribute("data-version-days")) || 3, first = null, el = null, tag = null;
  function num(v) { return String(v || "").split(".").map(function (x) { return parseInt(x, 10) || 0; }); }
  function newer(a, b) { var x = num(a), y = num(b), i; for (i = 0; i < 4; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); } return false; }
  function dmy(ms) { var d = new Date(ms); return ("0" + d.getDate()).slice(-2) + "/" + ("0" + (d.getMonth() + 1)).slice(-2) + "/" + d.getFullYear(); }
  function css() {
    if (document.getElementById("jz-ver-css")) return; var st = document.createElement("style"); st.id = "jz-ver-css";
    st.textContent = ".jz-ver{display:inline-flex;align-items:center;gap:6px;margin-left:8px;font-size:.72rem;font-weight:600;color:var(--muted);white-space:nowrap;vertical-align:middle}" +
      ".jz-tag{font:inherit;font-size:.66rem;font-weight:700;letter-spacing:.02em;padding:1px 8px;border-radius:99px;border:1px solid transparent;cursor:default;line-height:1.5}" +
      ".jz-tag.ok{background:color-mix(in srgb,#2f9e6b 18%,transparent);color:#2f9e6b;border-color:color-mix(in srgb,#2f9e6b 45%,transparent)}" +
      ".jz-tag.up{background:color-mix(in srgb,#f5a524 20%,transparent);color:#b97500;border-color:color-mix(in srgb,#f5a524 55%,transparent)}[data-theme=dark] .jz-tag.up{color:#ffc15a}" +
      "button.jz-tag{cursor:pointer}@media(max-width:380px){.jz-ver .jz-vn{display:none}}";
    document.head.appendChild(st);
  }
  function mount() {
    if (el) return el; var host = document.querySelector(".topbar .brand") || document.querySelector(".brand"); if (!host) return null;
    css(); el = document.createElement("span"); el.className = "jz-ver"; el.hidden = true; host.appendChild(el); return el;
  }
  function show(j) {
    var e = mount(); if (!e || !j || !j.version) return; if (first === null) first = j.version;
    var t = null, title = "", cls = "", txt = "", reload = false;
    if (j.version !== first) { cls = "ok"; txt = "Updated, tap to reload"; title = "This app was updated to v" + j.version + ". Tap to load it."; reload = true; }
    else if (j.latest && newer(j.latest, j.version)) { cls = "up"; txt = "Please update"; title = "v" + j.latest + " is available (you have v" + j.version + "). Update it in umbrelOS or App Updater."; }
    else if (j.since && Date.now() - j.since < days * 86400000) { cls = "ok"; txt = "Updated"; title = "Updated to v" + j.version + " on " + dmy(j.since); }
    e.innerHTML = ""; var v = document.createElement("span"); v.className = "jz-vn"; v.textContent = "v" + j.version; e.appendChild(v);
    if (txt) { t = document.createElement(reload ? "button" : "span"); t.className = "jz-tag " + cls; t.textContent = txt; t.title = title; if (reload) { t.type = "button"; t.addEventListener("click", function () { location.reload(); }); } e.appendChild(t); }
    e.title = title || "Version " + j.version; e.hidden = false;
  }
  function check() { try { fetch(url, { cache: "no-store" }).then(function (r) { return r.ok ? r.json() : null; }).then(show).catch(function () {}); } catch (x) {} }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", check); else check();
  setInterval(check, 600000);
  document.addEventListener("visibilitychange", function () { if (!document.hidden) check(); });
  window.JZVersion = { check: check, newer: newer };
})();
