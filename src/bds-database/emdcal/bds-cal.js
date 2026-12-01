/* BDS changes inside eMD's own calendar (loaded by calproxy.js into the proxied calendar page). Everything here is optional: if eMD changes its page, the calendar still works, it just looks like plain eMD again.
   - copies BDS's Glass theme variables (light / dark) into this page, and keeps them in step
   - hides the days BDS is told to hide (window.parent.BDS_EXCL, e.g. [0] for Sunday) in the week and month views
   - hides the Online Bookings panel unless BDS says there are bookings (BDSCal.bookings(n)) */
(function () {
  "use strict";
  var P = null; try { if (window.parent && window.parent !== window) { void window.parent.document; P = window.parent; } } catch (e) { P = null; }
  var doc = document, root = doc.documentElement;
  var VARS = ["accent", "accent-2", "accent-t", "solid", "bg", "text", "muted", "line", "chip", "glass", "glass-strong", "glass-line", "shadow", "r", "r-sm", "r-pill", "g1", "g2", "g3", "danger", "ok", "warn"];
  function theme() {
    if (!P) return;
    try {
      var cs = P.getComputedStyle(P.document.documentElement);
      VARS.forEach(function (k) { var v = cs.getPropertyValue("--" + k); if (v && v.trim()) root.style.setProperty("--" + k, v.trim()); });
      root.style.colorScheme = cs.colorScheme && cs.colorScheme !== "normal" ? cs.colorScheme : "";
    } catch (e) { /* the parent went away */ }
  }
  theme();
  try { new P.MutationObserver(theme).observe(P.document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class", "style"] }); P.matchMedia("(prefers-color-scheme:dark)").addEventListener("change", theme); } catch (e) { /* no parent */ }

  var same = function (a, b) { a = a || []; b = b || []; return a.length === b.length && a.every(function (x, i) { return x === b[i]; }); };
  function excl() { try { var x = P && P.BDS_EXCL; return Array.isArray(x) ? x : []; } catch (e) { return []; } }
  function fix() {
    var ex = excl(), ng = window.ng;
    var ob = doc.querySelector("app-onlinebookings");   // the panel and the calendar column beside it (marked so the style sheet can hide / widen them)
    if (ob && ob.parentElement && !ob.parentElement.classList.contains("bds-ob-col")) { ob.parentElement.classList.add("bds-ob-col"); if (ob.parentElement.previousElementSibling) ob.parentElement.previousElementSibling.classList.add("bds-cal-col"); }
    if (!ng || !ng.probe) return;
    [].forEach.call(doc.querySelectorAll("mwl-calendar-week-view,mwl-calendar-month-view"), function (el) {
      try {
        var c = ng.probe(el).componentInstance; if (!c || same(c.excludeDays, ex)) return;
        c.excludeDays = ex.slice();
        c.ngOnChanges({ excludeDays: { currentValue: c.excludeDays, previousValue: [], firstChange: false, isFirstChange: function () { return false; } } });
        c.cdr.detectChanges();
      } catch (e) { /* leave this view as eMD draws it */ }
    });
  }
  var t = 0; function soon() { clearTimeout(t); t = setTimeout(fix, 60); }
  try { new MutationObserver(soon).observe(doc.documentElement, { childList: true, subtree: true }); } catch (e) { /* old browser */ }
  root.classList.add("bds-nobk");
  window.BDSCal = { bookings: function (n) { root.classList.toggle("bds-nobk", !(n > 0)); soon(); }, fix: fix, theme: theme };
})();
