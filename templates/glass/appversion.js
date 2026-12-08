/* App version in the title and update banner (opt-in: <script src="jz.js" data-version="api/version">; the standard for every app).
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
    st.textContent = ".jz-vb{position:fixed;left:50%;top:calc(var(--dock-h,56px) + 10px);z-index:25;transform:translate(-50%,-14px);opacity:0;pointer-events:none;transition:opacity .35s,transform .35s;display:flex;align-items:center;gap:12px;max-width:calc(100vw - 24px);padding:14px 26px;border-radius:99px;border:1px solid var(--glass-line,rgba(0,0,0,.12));background:var(--glass,rgba(255,255,255,.75));-webkit-backdrop-filter:blur(18px) saturate(1.4);backdrop-filter:blur(18px) saturate(1.4);box-shadow:0 12px 32px rgba(0,0,0,.18);color:var(--text,inherit);font:inherit;font-size:1.12rem;cursor:pointer;white-space:nowrap}" +
      ".jz-vb.on{opacity:1;transform:translate(-50%,0);pointer-events:auto}.jz-vb b{font-weight:700}.jz-vb i{width:12px;height:12px;border-radius:50%;background:#2f9e6b;flex:none}.jz-vb.up i{background:#f5a524}.jz-vb em{font-style:normal;font-weight:600;color:#2f9e6b}.jz-vb.up em{color:#b97500}[data-theme=dark] .jz-vb.up em{color:#ffc15a}" +
      "@media(prefers-reduced-motion:reduce){.jz-vb{transition:opacity .2s}}";
    document.head.appendChild(st);
  }
  /* "Updated" icon next to the title: shown from the moment the running version differs from the one the person signed in with, and it stays until the next sign-in
     (the sign-in screen, gate.js, records the running version under the same key). No record yet = nothing to compare with, so the version is remembered and no icon is shown. */
  var LV = "jz.loginver:" + url;
  function mark(j) {
    if (!j || !j.version) return; var base = null; try { base = localStorage.getItem(LV); if (!base) { localStorage.setItem(LV, j.version); base = j.version; } } catch (x) { return; }
    var br = document.querySelector(".topbar .brand"), old = document.getElementById("jz-upd"); if (base === j.version) { if (old) old.remove(); return; }
    if (!document.getElementById("jz-upd-css")) { var st = document.createElement("style"); st.id = "jz-upd-css"; st.textContent = ".jz-upd{display:inline-grid;place-items:center;flex:none;width:24px;height:24px;border-radius:50%;background:#2f9e6b;color:#fff;box-shadow:0 0 0 3px rgba(47,158,107,.25);cursor:help;align-self:center}.jz-upd svg{width:14px;height:14px;fill:none;stroke:currentColor;stroke-width:2.4;stroke-linecap:round;stroke-linejoin:round}"; document.head.appendChild(st); }
    if (!br) return; if (!old) { old = document.createElement("span"); old.id = "jz-upd"; old.className = "jz-upd"; old.setAttribute("role", "img"); old.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V6M6 11l6-6 6 6"/></svg>'; br.appendChild(old); }
    old.title = "Updated to v" + String(j.version).replace(/[^0-9.]/g, "") + " (you signed in on v" + String(base).replace(/[^0-9.]/g, "") + "). This mark stays until you sign in again."; old.setAttribute("aria-label", old.title);
  }
  /* The running version next to the app's title ("Payroll & Leave v1.1.1"), on every app that sets data-version. An app that already has its own
     <small id="appv"> in .brand (BDS, Neighbourly) gets it filled; any other app gets one added. Hidden until the version is known. */
  function titleVersion(j) {
    if (!j || !j.version) return; var br = document.querySelector(".topbar .brand"); if (!br) return;
    var v = document.getElementById("appv");
    if (!v) { v = document.createElement("small"); v.id = "appv"; var name = br.querySelector("span"); if (name && name.nextSibling) br.insertBefore(v, name.nextSibling); else br.appendChild(v); }
    if (!document.getElementById("jz-appv-css")) { var st = document.createElement("style"); st.id = "jz-appv-css"; st.textContent = "#appv{font-size:.66em;font-weight:600;color:var(--muted,#6b7488);flex:none;margin-left:-4px;align-self:flex-end;padding-bottom:3px;white-space:nowrap}#appv:empty{display:none}"; document.head.appendChild(st); }
    v.textContent = "v" + String(j.version).replace(/[^0-9.]/g, "");
  }
  function hide() { if (timer) { clearTimeout(timer); timer = null; } if (el) { el.classList.remove("on"); el.setAttribute("aria-hidden", "true"); } }
  function mount() { if (el) return el; css(); el = document.createElement("button"); el.type = "button"; el.className = "jz-vb"; el.setAttribute("role", "status"); el.addEventListener("click", function () { if (el.dataset.reload) location.reload(); else hide(); }); document.body.appendChild(el); return el; }
  function show(j) {
    titleVersion(j); mark(j); if (!j || !j.version) return; if (first === null) first = j.version;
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
