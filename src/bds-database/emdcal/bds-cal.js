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
  /* appointment window: BDS hides some of eMD's fields and buttons unless the person turned them on in BDS Settings (window.parent.BDS_SHOW = keys to show) */
  function show() { try { var x = P && P.BDS_SHOW; return Array.isArray(x) ? x : []; } catch (e) { return []; } }
  function dlg() {
    var m = doc.querySelector("app-event-detail"); if (!m) return; var on = show();
    function mark(k, el) { if (el) el.classList.toggle("bds-off", on.indexOf(k) < 0); }
    [].forEach.call(m.querySelectorAll("button"), function (b) { if (/^not kept\s*\(billed\)/i.test(b.textContent.trim())) mark("nkb", b); });
    newbtns(m);
    [].forEach.call(m.querySelectorAll("img"), function (i) { if (/emr/i.test((i.alt || "") + " " + (i.getAttribute("src") || ""))) mark("emr", i); });
    [].forEach.call(m.querySelectorAll("textarea"), function (t) { if (/primary complaint/i.test(t.getAttribute("placeholder") || "") || t.id === "complaint") mark("complaint", t.closest(".col-12") || t.parentElement); });
    [].forEach.call(m.querySelectorAll("label"), function (l) { var t = l.textContent.trim().toLowerCase(), k = t === "location" ? "loc" : t === "procedure" ? "proc" : t === "auth number" ? "auth" : ""; if (k && l.parentElement && l.parentElement.querySelectorAll("label").length === 1) mark(k, l.parentElement); });
  }
  /* the appointment window's Create new patient / Auto Member / Self registration (owner, 10/12/2026): drawn as one row of BDS tiles, and pressing one opens
     BDS's own version of that eMD form over the calendar (window.parent.BDS_CALNEW) instead of eMD's, which BDS cannot show. Hidden for people who may not create patients. */
  var NEWB = [["new", /^(create\s+)?new patient$/i, "Create new patient", "Full details form"], ["auto", /^auto\s*member$/i, "Auto Member", "Ask the medical aid"], ["self", /self[\s-]*reg/i, "Self registration", "Patient fills it in"]];
  function newbtns(m) {
    var C = CC(), may = false; try { may = !!(P && P.BDS_CANNEW && P.BDS_CALNEW); } catch (e) { may = false; }
    [].forEach.call(m.querySelectorAll("button, a.btn"), function (b) {
      var t = String(b.getAttribute("data-bdslbl") || b.textContent || "").replace(/\s+/g, " ").trim(), hit = NEWB.filter(function (n) { return n[1].test(t); })[0]; if (!hit) return;
      b.classList.toggle("bds-off", !may); if (b.getAttribute("data-bdsnew")) return;
      b.setAttribute("data-bdsnew", hit[0]); b.setAttribute("data-bdslbl", t); b.classList.add("bds-npb"); b.title = hit[2];
      if (C) b.innerHTML = '<i><svg viewBox="0 0 24 24" aria-hidden="true">' + C.ICONS["np_" + hit[0]] + "</svg></i><span>" + hit[2] + "</span><small>" + hit[3] + "</small>";
    });
    if (may && m.querySelector("[data-bdsnew]")) { try { if (P.BDS_WARMNEW) P.BDS_WARMNEW(); } catch (e) { /* loads when pressed instead */ } }
    [].forEach.call(m.querySelectorAll("[data-bdsnew]"), function (b) { var pa = b.parentElement; if (pa && [].every.call(pa.children, function (c) { return c.hasAttribute("data-bdsnew"); })) pa.classList.add("bds-nprow"); });
  }
  ["click", "mousedown", "pointerdown", "touchstart"].forEach(function (k) {
    doc.addEventListener(k, function (e) {
      var b = e.target && e.target.closest && e.target.closest("[data-bdsnew]"); if (!b) return;
      var ok = false; if (k === "click") { try { ok = !!(P && P.BDS_CALNEW && P.BDS_CALNEW(b.getAttribute("data-bdsnew"))); } catch (x) { ok = false; } if (!ok) return; }
      e.preventDefault(); e.stopPropagation(); if (e.stopImmediatePropagation) e.stopImmediatePropagation();
    }, true);
  });
  /* phone and tablet: the Online Bookings window can be put away into the top bar's bell; the style sheet shows the button only there */
  function setmin(on) { if (P) P.BDS_OBMIN = !!on; root.classList.toggle("bds-obmin", !!on); }
  function obmin(ob) {
    if (!ob || !P) return;   /* without the top bar's bell there would be no way back */
    root.classList.toggle("bds-obmin", !!P.BDS_OBMIN);
    if (ob.querySelector(".bds-min")) return;
    var b = doc.createElement("button"); b.type = "button"; b.className = "bds-min"; b.textContent = "\u2013"; b.title = "Minimise to the top bar"; b.setAttribute("aria-label", b.title);
    b.addEventListener("click", function (e) { e.stopPropagation(); setmin(true); });
    ob.appendChild(b);
  }
  /* eMD sometimes draws its Online Bookings panel empty although bookings are waiting (the bell counts today and the weeks ahead): BDS then lists them itself, and steps aside as soon as eMD shows its own */
  var PENDING = [], MAYBOOK = false;
  function obfill(ob) {
    if (!ob) return;
    var mine = ob.querySelector(".bds-obf"), theirs = [].some.call(ob.childNodes, function (c) { return !(c.classList && (c.classList.contains("bds-obf") || c.classList.contains("bds-min"))) && c.nodeType !== 8 && String(c.textContent || "").trim(); });
    if (theirs || !PENDING.length) { if (mine) mine.remove(); return; }
    var p2 = function (n) { return ("0" + n).slice(-2); };
    var rows = PENDING.map(function (b) { var d = new Date(b.start); return [String(b.title || "Online booking"), p2(d.getDate()) + "/" + p2(d.getMonth() + 1) + "/" + d.getFullYear() + " at " + p2(d.getHours()) + ":" + p2(d.getMinutes()) + (b.doctor ? ", " + b.doctor : ""), String(b.id)]; }), key = JSON.stringify([rows, MAYBOOK]);
    if (!mine) { mine = doc.createElement("div"); mine.className = "bds-obf"; ob.appendChild(mine); }
    if (mine.getAttribute("data-k") === key) return;
    mine.setAttribute("data-k", key); mine.textContent = ""; mine.appendChild(doc.createElement("h5")).textContent = "Online Bookings";
    rows.forEach(function (r) { var c = mine.appendChild(doc.createElement("div")); c.className = "bds-obf-card"; c.appendChild(doc.createElement("b")).textContent = r[0]; c.appendChild(doc.createElement("span")).textContent = r[1];
      if (!MAYBOOK) { c.appendChild(doc.createElement("small")).textContent = "Your role cannot accept or decline bookings."; return; }
      var act = c.appendChild(doc.createElement("div")); act.className = "bds-obf-act";
      [["accept", "Accept"], ["decline", "Decline"]].forEach(function (a) { var btn = act.appendChild(doc.createElement("button")); btn.type = "button"; btn.className = "bds-obf-" + a[0]; btn.textContent = a[1]; btn.addEventListener("click", function (e) { e.stopPropagation(); answer(btn, r[2], a[0], a[1]); }); });
    });
  }
  /* answering texts the patient, so it takes a second tap */
  function answer(btn, id, action, label) {
    if (!P || !P.BDS_ANSWER) return;
    if (btn.getAttribute("data-sure") !== "1") { btn.setAttribute("data-sure", "1"); btn.textContent = "Tap to " + action; setTimeout(function () { if (btn.isConnected && !btn.disabled) { btn.removeAttribute("data-sure"); btn.textContent = label; } }, 3500); return; }
    var all = btn.parentElement.querySelectorAll("button"); [].forEach.call(all, function (x) { x.disabled = true; }); btn.textContent = "Sending...";
    var back = function () { [].forEach.call(all, function (x) { x.disabled = false; }); btn.removeAttribute("data-sure"); btn.textContent = label; };
    P.BDS_ANSWER(id, action).then(back, back);
  }
  /* live calendar: once a minute, when the calendar is opened or returned to, and 2 seconds after a save, ask again for exactly what eMD's calendar last asked for; if an appointment differs, have eMD's calendar fetch it again (no page reload) */
  var LIVE = {}, RANGE = "", asked = 0, answered = 0, looking = false, redrawing = false, nativeFetch = window.fetch ? window.fetch.bind(window) : null;
  function sig(txt) {
    try {
      var a = JSON.parse(txt); if (!Array.isArray(a)) return null;
      var F = ["id", "start", "end", "title", "patient_name", "appointment_status", "type", "notes", "complaint", "deleted", "color", "online_booking_ind", "mycustomvalue", "MVResponseValid", "pat_refunid"];
      return JSON.stringify(a.map(function (x) { return F.map(function (k) { return x && x[k] != null ? x[k] : ""; }); }).sort(function (p, q) { return String(p[0]) < String(q[0]) ? -1 : 1; }));
    } catch (e) { return null; }
  }
  try {
    var X = XMLHttpRequest.prototype, open0 = X.open, head0 = X.setRequestHeader, send0 = X.send;
    X.open = function (m, u) { this.bdsM = String(m).toUpperCase(); this.bdsU = String(u); this.bdsH = {}; return open0.apply(this, arguments); };
    X.setRequestHeader = function (k, v) { if (this.bdsH) this.bdsH[k] = v; return head0.apply(this, arguments); };
    X.send = function () {
      var me = this, u = me.bdsU || "";
      if (me.bdsM === "GET" && /\/calevents\//.test(u)) {
        var range = (/[?&]start=[^&]*&end=[^&]*/.exec(u) || [""])[0].slice(1), key = u.split("?")[0];
        if (range !== RANGE) { RANGE = range; LIVE = {}; }
        asked++; var it = LIVE[key] = { url: u, head: me.bdsH, sig: null };
        me.addEventListener("loadend", function () { answered++; if (me.status === 200) it.sig = sig(me.responseText); });
      } else if (me.bdsM && me.bdsM !== "GET" && /calevents/.test(u)) me.addEventListener("loadend", afterSave);   /* saved on this screen: give eMD 2 seconds, then look */
      return send0.apply(this, arguments);
    };
  } catch (e) { /* no live updates, the calendar works as before */ }
  function quiet() {   /* never redraw under someone's hands, or on a calendar nobody can see */
    var fr = window.frameElement;
    return !!P && !document.hidden && !P.document.hidden && !(fr && !fr.getClientRects().length) && !busy && !redrawing && !doc.querySelector("app-event-detail, app-eventdetailmodal, .modal.show, .modal.in");
  }
  var saveTimer = 0;
  function afterSave(e, tries) {   /* an appointment window may still be closing: try a few more times */
    var n = typeof tries === "number" ? tries : 0; clearTimeout(saveTimer);
    saveTimer = setTimeout(function () { if ((looking || !quiet()) && n < 5) afterSave(null, n + 1); else look(); }, 2000);
  }
  function look() {
    if (looking || !nativeFetch || !quiet()) return; var list = Object.keys(LIVE).map(function (k) { return LIVE[k]; }).filter(function (i) { return i.sig !== null; }); if (!list.length) return;
    looking = true; var seen = asked;
    Promise.all(list.map(function (i) {
      var h = {}, k; for (k in i.head) h[k] = i.head[k]; h["x-bds-poll"] = "1";
      return nativeFetch(i.url.replace(/([?&]ts=)\d+/, "$1" + Date.now()), { credentials: "same-origin", headers: h }).then(function (r) { return r.ok ? r.text() : ""; }).then(function (t) { var s = sig(t); return s !== null && s !== i.sig ? { item: i, sig: s } : null; });
    })).then(function (found) {
      var changed = found.filter(Boolean); if (!changed.length || asked !== seen || !quiet()) return;
      redraw(function (did) { if (!did) changed.forEach(function (c) { c.item.sig = c.sig; }); });   /* if eMD's calendar could not be made to fetch, do not keep trying for the same change */
      try { if (P.BDS_CHANGED) P.BDS_CHANGED(); } catch (e) { /* parent gone */ }
    }).catch(function () { /* eMD or the network is away: try again next time */ }).then(function () { looking = false; });
  }
  /* make eMD's own calendar fetch again: its own fetch method if it can be found, otherwise the way a person would (step to the next day / week / month and back) */
  function redraw(cb) {
    if (redrawing) return; redrawing = true; var from = asked;
    var done = function () { redrawing = false; soon(); if (cb) cb(asked > from); };
    try {
      var el = doc.querySelector("mwl-calendar-week-view,mwl-calendar-day-view,mwl-calendar-month-view");
      for (; el && el !== doc.body && asked === from && window.ng; el = el.parentElement) {
        var probe = window.ng.probe(el), inst = [probe && probe.componentInstance, probe && probe.context];
        inst.forEach(function (c) {
          if (!c || asked !== from) return; var proto = Object.getPrototypeOf(c);
          Object.getOwnPropertyNames(proto || {}).forEach(function (n) {
            if (asked === from && /^(fetch|get|load|refresh|reload)\w*(events?|appointments?|calendar)$/i.test(n)) { var f = Object.getOwnPropertyDescriptor(proto, n).value; if (typeof f === "function" && !f.length) try { f.call(c); } catch (e) { /* not that one */ } }
          });
        });
      }
    } catch (e) { /* fall through to the buttons */ }
    setTimeout(function () {
      if (asked !== from) return done();
      var before = answered, n = 0; if (!nav("next")) return done();
      (function back() { if (answered > before || ++n > 40) { nav("prev"); return setTimeout(done, 300); } setTimeout(back, 100); })();
    }, 250);
  }
  setInterval(look, 60000);
  window.addEventListener("focus", look); try { P.addEventListener("focus", look); } catch (e) { /* no parent */ }
  document.addEventListener("visibilitychange", function () { if (!document.hidden) look(); });
  function fix() {
    var ex = excl(), ng = window.ng;
    var ob = doc.querySelector("app-onlinebookings");   // the panel and the calendar column beside it (marked so the style sheet can hide / widen them)
    if (ob && ob.parentElement && !ob.parentElement.classList.contains("bds-ob-col")) { ob.parentElement.classList.add("bds-ob-col"); if (ob.parentElement.previousElementSibling) ob.parentElement.previousElementSibling.classList.add("bds-cal-col"); }
    obmin(ob); obfill(ob);
    top(); dlg();
    if (!ng || !ng.probe) return;
    notes(); vsw();
    [].forEach.call(doc.querySelectorAll("mwl-calendar-week-view,mwl-calendar-month-view"), function (el) {
      try {
        var c = ng.probe(el).componentInstance; if (!c || same(c.excludeDays, ex)) return;
        c.excludeDays = ex.slice();
        c.ngOnChanges({ excludeDays: { currentValue: c.excludeDays, previousValue: [], firstChange: false, isFirstChange: function () { return false; } } });
        c.cdr.detectChanges();
      } catch (e) { /* leave this view as eMD draws it */ }
    });
  }
  /* notes: eMD's own list drops them, but the data it receives has them; keep them by appointment id and show them in each appointment block */
  var NOTES = {}, DEMO = {}, STAT = {};   /* STAT: per appointment id, eMD's status word and the flags the status icons show (from the same answer eMD's calendar gets) */
  function CC() { try { return P && P.BDS_CC; } catch (e) { return null; } }
  function cols() { try { return P && P.BDS_COLORS; } catch (e) { return null; } }
  /* age and sex from a South African ID number (YYMMDD SSSS ...): only the result is kept, never the number */
  function demo(id) {
    id = String(id == null ? "" : id).replace(/\D+/g, ""); if (id.length === 12) id = "0" + id; /* a stored number loses its leading zero (births 2000-2009) */ if (!/^\d{13}$/.test(id) && !/^\d{6}$/.test(id)) return null;   /* only the first 6 digits (the birthday) are enough for an age */
    var yy = +id.slice(0, 2), mm = +id.slice(2, 4), dd = +id.slice(4, 6), now = new Date(), cy = now.getFullYear() % 100, yr = yy > cy ? 1900 + yy : 2000 + yy;
    if (mm < 1 || mm > 12 || dd < 1 || dd > 31) return null;
    var age = now.getFullYear() - yr - ((now.getMonth() + 1 < mm || (now.getMonth() + 1 === mm && now.getDate() < dd)) ? 1 : 0);
    return age < 0 || age > 120 ? null : { age: age, sex: id.length < 13 ? "" : +id.slice(6, 10) >= 5000 ? "m" : "f" };
  }
  var PAT = {};
  /* the booking carries no ID number: ask BDS for the patient's age and gender (found through the patient record), once per patient */
  var ASKED = {}, WAIT = [], asking = false;
  function lookup(x) {
    var u = String(x.pat_refunid).toUpperCase(), q = String(x.patient_lastname || x.patient_name || "").trim(); if (!/^[0-9A-F]{32}$/.test(u) || q.length < 3 || ASKED[u]) return; ASKED[u] = 1;
    WAIT.push({ u: u, q: q, x: x }); nextAge();
  }
  /* one patient at a time with a pause between, so a month full of bookings does not hit eMD all at once */
  function nextAge() {
    if (asking || !WAIT.length) return; asking = true;
    var w = WAIT.shift(), u = w.u, q = w.q, x = w.x, done = function () { setTimeout(function () { asking = false; nextAge(); }, 1500); };
    try { fetch("/api/patage?unid=" + u + "&q=" + encodeURIComponent(q), { credentials: "same-origin" }).then(function (r) { return r.json(); }).then(function (j) { if (j && typeof j.age === "number") { PAT[u] = { age: j.age, sex: j.gender === "Male" ? "m" : j.gender === "Female" ? "f" : "" }; DEMO[String(x.id)] = PAT[u]; soon(); } }).catch(function () { delete ASKED[u]; }).then(done); } catch (e) { delete ASKED[u]; done(); }
  }
  /* "New" bubble: no history in eMD before the day of the booking. "Recent" bubble: a visit in the 2 months before that day. FIRST holds each patient's dates; until they are known nothing is marked */
  var FIRST = {}, SEEN = {}, FQ = [], fbusy = false;
  function history(u) { u = String(u || "").toUpperCase(); if (!/^[0-9A-F]{32}$/.test(u) || SEEN[u]) return; SEEN[u] = 1; FQ.push(u); nextFirst(); }
  function nextFirst() {
    if (fbusy || !FQ.length) return; fbusy = true;
    var u = FQ.shift(), done = function () { setTimeout(function () { fbusy = false; nextFirst(); }, 300); }, retry = function () { setTimeout(function () { delete SEEN[u]; }, 60000); };
    try { fetch("/api/patfirst?unid=" + u, { credentials: "same-origin" }).then(function (r) { return r.ok ? r.json() : null; }).then(function (j) { if (j && typeof j.first === "string") { FIRST[u] = j; soon(); } else retry(); }).catch(retry).then(done); } catch (e) { retry(); done(); }
  }
  function iso(d) { return d.getFullYear() + "-" + ("0" + (d.getMonth() + 1)).slice(-2) + "-" + ("0" + d.getDate()).slice(-2); }
  /* the same day n calendar months before d (30 April minus 2 months is 28/29 February) */
  function back(d, n) { var f = new Date(d.getFullYear(), d.getMonth() - n, 1); f.setDate(Math.min(d.getDate(), new Date(f.getFullYear(), f.getMonth() + 1, 0).getDate())); return iso(f); }
  /* the bubble for a booking, from the patient's last visit before the day of the booking (owner, 07/12/2026):
     New = no history; 1d ... 14d; +2w, +3w ... up to 2 months; +2m, +3m, +4m, +5m up to 6 months; +6m = 6 months to 1 year; +1y = 1 to 1.5 years; +1.5y = 1.5 to 2 years; and on in half years */
  function mark(ev) {
    var u = String(ev && ev.pat_refunid || "").toUpperCase(); if (!u) return "";
    if (!(u in FIRST)) { history(u); return ""; }
    var d = new Date(ev.start), day = iso(d), h = FIRST[u];
    if (!h.first || h.first >= day) return "New";
    var last = ""; (h.visits || []).forEach(function (v) { if (v < day && v > last) last = v; }); if (!last) return "";
    if (last >= back(d, 2)) {      // under 2 months (owner, 07/12/2026): 1d ... 14d, then +2w, +3w ... in whole weeks
      var p = function (x) { x = x.split("-"); return Date.UTC(+x[0], +x[1] - 1, +x[2]); }, days = Math.round((p(day) - p(last)) / 864e5);
      return days <= 14 ? days + "d" : "+" + Math.floor(days / 7) + "w";
    }
    for (var mo = 3; mo <= 6; mo++) if (last >= back(d, mo)) return "+" + (mo - 1) + "m";      // 2 to 6 months: +2m, +3m, +4m, +5m
    if (last >= back(d, 12)) return "+6m";
    for (var n = 18; n <= 600; n += 6) if (last >= back(d, n)) return "+" + (n - 6) / 12 + "y";
    return "+50y";
  }
  function markClass(m) { return /^\d+d$|w$/.test(m) ? " bds-recent" : /^\+[2-5]m$/.test(m) ? " bds-m6" : m === "+6m" ? " bds-ago" : m.charAt(0) === "+" ? " bds-ago bds-old" : ""; }      /* +1y and longer red (owner, 07/12/2026) */
  function markTitle(m) {
    if (m === "New") return "New patient: no previous history";
    var n = m.replace(/\D*$/, "").replace("+", ""), u = m.slice(-1), w = { d: " day", w: " week", m: " month", y: " year" }[u] + (n === "1" ? "" : "s");
    return m.charAt(0) === "+" ? "Last visit more than " + n + w + " before this booking" : "Last visit " + n + w + " before this booking";
  }
  /* appointment colour and status icons (owner, 10/12/2026): the colour comes from the set chosen in BDS Settings > Calendar (no two statuses share one),
     and BDS's own icons replace eMD's status pictures. If eMD's icon row holds anything other than its status pictures, it is left as eMD draws it */
  function paint(box, ev) {
    var C = CC(), cl = cols(), st0 = ev && STAT[String(ev.id)], st = st0 || (ev && ev.appointment_status != null ? { s: String(ev.appointment_status) } : null);   /* what eMD has SAVED (its last answer) first (owner, 11/12/2026: a change only on screen must not look saved); eMD's own event only when no answer was caught */   /* the status eMD's calendar holds now (11/12/2026: it can be newer than, or missing from, the answer BDS caught); the flags still come from that answer */
    if (!C || !ev || !ev.pat_refunid || !st) { box.classList.remove("bds-myic"); var o0 = box.querySelector(".bds-ic"); if (o0) o0.remove(); return; }
    var k = C.statusKey(st.s), c = cl && cl[k];
    if (!c && box.hasAttribute("data-bdsc")) { box.removeAttribute("data-bdsc"); box.style.removeProperty("background-color"); box.style.removeProperty("border-color"); }   /* eMD's own colours again */
    if (c && box.getAttribute("data-bdsc") !== c) { box.setAttribute("data-bdsc", c); box.style.setProperty("background-color", c, "important"); box.style.setProperty("border-color", "rgba(255,255,255,.7)", "important"); }
    var a = box.querySelector("mwl-calendar-event-actions"), acts = a ? [].slice.call(a.querySelectorAll(".cal-event-action")) : [];
    if (acts.some(function (x) { return !x.querySelector("img.icons") || String(x.textContent || "").trim(); })) { box.classList.remove("bds-myic"); var o1 = box.querySelector(".bds-ic"); if (o1) o1.remove(); return; }
    var list = [[k, (C.STATUS.filter(function (z) { return z[0] === k; })[0] || [])[1]]];
    if (st.online) list.push(["online", "Booked online"]); if (st.sms) list.push(["sms", "Reminder SMS sent"]);
    if (st.ver === true) list.push(["ver", "Medical aid verified"]); else if (st.ver === false) list.push(["unver", "Medical aid not verified"]);
    if (st.virt) list.push(["virt", "Virtual consult"]);
    var key = list.map(function (x) { return x[0]; }).join(","), w = box.querySelector(".bds-ic");
    box.classList.add("bds-myic");
    if (w && w.getAttribute("data-k") === key) return;
    if (!w) { w = doc.createElement("div"); w.className = "bds-ic"; box.appendChild(w); }
    w.setAttribute("data-k", key);
    w.innerHTML = '<div class="cal-event-actions">' + list.map(function (x) { return '<span class="cal-event-action" title="' + x[1] + '" style="color:' + C.TINT[x[0]] + '"><svg viewBox="0 0 24 24" aria-hidden="true">' + C.ICONS[x[0]] + "</svg></span>"; }).join("") + "</div>";
  }
  /* the bubble sits on the top border, just left of eMD's status icons */
  function bubble(box, ev) {
    var old = box.querySelector(".bds-new"), m = mark(ev);
    if (!m) { if (old) old.remove(); return; }
    if (!old) { old = doc.createElement("span"); box.appendChild(old); }
    if (old.textContent !== m) { old.className = "bds-new" + markClass(m); old.textContent = m; old.title = markTitle(m); }
    var wk = !!(box.closest && box.closest(".cal-week-view")), a = box.classList.contains("bds-myic") ? box.querySelector(".bds-ic") : box.querySelector("mwl-calendar-event-actions"), r = (a && a.offsetWidth ? a.offsetWidth + (wk ? 8 : 13) : (wk ? 6 : 10)) + "px"; if (old.style.right !== r) old.style.right = r;
  }
  function keep(txt) { try { var a = JSON.parse(txt); (Array.isArray(a) ? a : []).forEach(function (x) { if (x && x.id != null) { var nt = String(x.notes == null || typeof x.notes === "object" ? "" : x.notes).replace(/\s+/g, " ").trim().slice(0, 300); if (nt || !(String(x.id) in NOTES)) NOTES[String(x.id)] = nt; } STAT[String(x.id)] = { s: String(x.appointment_status == null ? "" : x.appointment_status), sms: !!x.sms_unid, ver: String(x.MVResponseValid) === "1" ? true : String(x.MVResponseValid) === "0" ? false : null, online: String(x.online_booking_ind) === "1", virt: String(x.type) === "3" }; var dm = demo(x.pat_idnumber); if (dm) DEMO[String(x.id)] = dm; else if (x.pat_refunid) { var pu = String(x.pat_refunid).toUpperCase(); if (PAT[pu]) DEMO[String(x.id)] = PAT[pu]; else lookup(x); }   /* a refetch without notes (after closing an appointment window) must not blank the ones already known */ }); } catch (e) { /* not a list */ } }
  try { var xo = XMLHttpRequest.prototype.open; XMLHttpRequest.prototype.open = function (m, u) { var me = this; if (/\/calevents\//.test(String(u))) this.addEventListener("load", function () { keep(me.responseText); soon(); }); return xo.apply(this, arguments); }; } catch (e) { /* leave as is */ }
  try { var fo = window.fetch; window.fetch = function (u) { var r = fo.apply(this, arguments); if (/\/calevents\//.test(String(u && u.url || u))) r.then(function (x) { return x.clone().text(); }).then(function (tx) { keep(tx); soon(); }).catch(function () {}); return r; }; } catch (e) { /* leave as is */ }
  /* quick status buttons on every appointment cell (Present, Cancelled, Not kept): press the matching button inside eMD's own appointment window, which is kept invisible while it happens, so eMD saves it exactly as if it had been opened and clicked */
  /* text pills, the same height as the status icons and sitting on the lower border as they sit on the upper one (owner, 11/12/2026) */
  var QA = [["present", "Present", /^present/i, '<path d="M5 12.500l4.500 4.500L19 7.500"/>'], ["notkept", "Missed", /^not kept$/i, '<circle cx="12" cy="12" r="8"/><path d="M6.500 6.500l11 11"/>'], ["cancelled", "Cancelled", /^cancelled/i, '<path d="M6 6l12 12M18 6L6 18"/>']];
  function qa(box, ev) {
    var o = box.querySelector(".bds-qa"); if (o && o.querySelector(".t")) return; if (o) o.remove();      /* an older row is redrawn */
    var w = doc.createElement("div"); w.className = "bds-qa";
    w.innerHTML = QA.map(function (q) { return '<button type="button" class="bds-q bds-q-' + q[0] + '" data-q="' + q[0] + '" title="' + q[1] + '" aria-label="Mark ' + q[1].toLowerCase() + '"><span class="t">' + q[1] + '</span><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.600" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + q[3] + "</svg></button>";      /* words; icons when the cell is too narrow */ }).join("");
    box.appendChild(w);
  }
  var busy = false;
  function quick(k, box) {
    if (busy) return; var q = QA.filter(function (x) { return x[0] === k; })[0], tgt = box.querySelector(".cal-event-title") || box; if (!q) return;
    busy = true; root.classList.add("bds-quick");
    var done = function () { busy = false; root.classList.remove("bds-quick"); }, n = 0;
    tgt.click();
    (function wait() {
      var m = doc.querySelector("app-event-detail"), b = m && [].slice.call(m.querySelectorAll("button")).filter(function (x) { return q[2].test(x.textContent.trim()); })[0];
      /* 11/12/2026 (owner: a Present cell went green but was blue again after a refresh): if eMD's window is still open shortly after the status button,
         it was only changed on screen, not saved, so press eMD's own Save (and OK / Yes on a question eMD asks); closing it without saving lost the change */
      if (b) { b.click(); var t = 0, saved = false; (function gone() {
        var open = doc.querySelector("app-event-detail");
        if (!open) return done();
        var ok = [].slice.call(doc.querySelectorAll(".modal button, .swal2-confirm, [role=dialog] button")).filter(function (x) { return !open.contains(x) && x.offsetParent && /^(ok|yes|confirm)$/i.test(x.textContent.trim()); })[0];
        if (ok) ok.click();
        else if (!saved && t >= 3) { var sv = [].slice.call(open.querySelectorAll("button")).concat([].slice.call(doc.querySelectorAll(".bds-actbar button"))).filter(function (x) { return /^save$/i.test(x.textContent.trim()); })[0]; if (sv) { saved = true; sv.click(); } }
        if (++t > 25) { var c = doc.querySelector(".modal .close"); if (c) c.click(); return done(); }
        setTimeout(gone, 200);
      })(); return; }
      if (++n > 20) { var c2 = doc.querySelector(".modal .close"); if (c2) c2.click(); return done(); }
      setTimeout(wait, 150);
    })();
  }
  doc.addEventListener("click", function (e) { var b = e.target && e.target.closest && e.target.closest(".bds-q"); if (!b) return; e.stopPropagation(); e.preventDefault(); quick(b.getAttribute("data-q"), b.closest(".cal-event")); }, true);
  /* phone number (its own line, above the note) and medical aid (below the note), from the same data eMD uses for its hover card; shown only when the cell is tall enough */
  function put(box, cls, txt, before, dm) {
    var old = box.querySelector("." + cls), key = (dm ? dm.sex + dm.age + "|" : "") + txt;
    if (!txt && !dm) { if (old) old.remove(); return; }
    if (old) { if (old.getAttribute("data-k") !== key) fill(old, txt, dm, key); return; }
    var d = doc.createElement("div"); d.className = cls; fill(d, txt, dm, key); box.insertBefore(d, before ? box.querySelector(before) : null);
  }
  /* age, then the gender symbol, in a pill on the top-left border, styled like the status icons (owner, 11/12/2026); after the POPIA "!" when that shows */
  function agePill(box, dm) {
    var o = box.querySelector(".bds-agx"), t = dm && typeof dm.age === "number" ? String(dm.age) : "";
    box.classList.toggle("bds-haspop", !!box.querySelector(".bds-popia"));
    if (!t) { if (o) o.remove(); return; }
    if (!o || o.tagName !== "DIV") { if (o) o.remove(); o = doc.createElement("div"); o.className = "bds-agx"; box.appendChild(o); }
    var k = dm.age + "|" + (dm.sex || ""); if (o.getAttribute("data-k") === k) return; o.setAttribute("data-k", k);
    /* age and gender each in their own pill (owner, 11/12/2026) */
    o.innerHTML = '<span class="bds-pill bds-age" title="' + dm.age + ' years">Age ' + dm.age + "</span>" + (dm.sex === "m" || dm.sex === "f" ? '<span class="bds-pill bds-sx-' + dm.sex + '" title="' + (dm.sex === "m" ? "Male" : "Female") + '">' + (dm.sex === "m" ? '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10" cy="14" r="5.5"/><path d="M14 10l6-6M14.5 4H20v5.5"/></svg>' : '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="9" r="5.5"/><path d="M12 14.5V22M8.5 18.5h7"/></svg>') + "</span>" : "");      /* drawn, not the \u2640 / \u2642 characters, which iPhones and iPads draw unevenly */
  }
  function fill(el, txt, dm, key) {
    el.textContent = ""; el.setAttribute("data-k", key); el.title = (dm ? (dm.sex === "m" ? "Male, " : dm.sex === "f" ? "Female, " : "") + dm.age + " years  " : "") + txt;
    el.appendChild(doc.createElement("span")).textContent = txt;   /* phone number on the left, age and gender symbol on the right of the same line */
    if (dm) { var s = doc.createElement("span"); s.className = "bds-sx bds-sx-" + dm.sex; s.textContent = (dm.sex === "m" ? "\u2642 " : dm.sex === "f" ? "\u2640 " : "") + dm.age; el.appendChild(s); }
  }
  function meta(box, ev) {
    var v = ev && Array.isArray(ev.mycustomvalue) ? ev.mycustomvalue : null, ph = "", ma = "", h = box.offsetHeight;
    if (v && ev.pat_refunid) {
      ph = String(v[2] == null ? "" : v[2]).trim(); if (!/^[+()\d][\d\s()+-]{6,}$/.test(ph)) ph = "";   /* a booking without a phone number shifts the list: do not show the name as a number */
      for (var i = 0; i < v.length - 1; i++) if (/medical aid/i.test(String(v[i]))) { ma = String(v[i + 1] == null ? "" : v[i + 1]).trim(); break; }
      if (!ma || /^(undefined|null)$/i.test(ma) || /:$/.test(ma)) ma = "";
      else ma = ma.replace(/\s+/g, " ").replace(/^(.+?)\s+\1(?=\s|$)/i, "$1");   /* eMD gives scheme and plan one after the other: "Private Private", "DISCOVERY DISCOVERY KEYCARE..." show the repeated name once */
    }
    var dm = ev && ev.pat_refunid ? DEMO[String(ev.id)] : null;
    put(box, "bds-phone", h >= 56 ? ph : "", ".bds-note,.bds-ma", null);
    agePill(box, dm);
    put(box, "bds-ma", h >= 80 ? ma : "", null);
  }
  /* POPIA (owner, 08/12/2026): a red "!" on the top-left corner of an appointment whose patient has no POPIA consent on file in eMD. Asked from /api/popia in
     batches; a patient BDS cannot tell about (lookup not learnt yet, eMD down) gets nothing and is asked again later */
  var POPC = {}, POPASK = {}, POPQ = [], popT = 0;
  function popmark(box, ev) {
    var u = String(ev && ev.pat_refunid || "").toUpperCase(), old = box.querySelector(".bds-popia");
    if (!/^[0-9A-F]{32}$/.test(u)) { if (old) old.remove(); return; }
    if (!(u in POPC)) { if (!POPASK[u]) { POPASK[u] = 1; POPQ.push(u); clearTimeout(popT); popT = setTimeout(popask, 250); } if (old) old.remove(); return; }
    if (POPC[u] !== false) { if (old) old.remove(); return; }
    if (!old) {
      old = doc.createElement("b"); old.className = "bds-popia"; old.textContent = "!"; old.title = "POPIA consent not on file in eMD: press to open the consent form"; old.setAttribute("aria-label", old.title); old.setAttribute("role", "button");
      var go = function (e) { e.preventDefault(); e.stopPropagation(); if (e.stopImmediatePropagation) e.stopImmediatePropagation(); try { if (P && P.BDS_POPIA) { delete POPC[u]; delete POPASK[u]; P.BDS_POPIA(u); } } catch (x) { /* parent gone */ } };
      old.addEventListener("click", go, true); ["mousedown", "pointerdown", "touchstart"].forEach(function (k) { old.addEventListener(k, function (e) { e.stopPropagation(); }, true); }); box.appendChild(old);
    }
  }
  function popask() {
    var list = POPQ.splice(0, 40); if (!list.length) return;
    try {
      fetch("/api/popia?u=" + list.join(","), { credentials: "same-origin" }).then(function (r) { return r.ok ? r.json() : null; }).then(function (j) {
        list.forEach(function (u) { var v = j && j.s ? j.s[u] : null; if (v === true || v === false) POPC[u] = v; else setTimeout(function () { delete POPASK[u]; }, 120000); });
        soon(); if (POPQ.length) setTimeout(popask, 300);
      }).catch(function () { list.forEach(function (u) { setTimeout(function () { delete POPASK[u]; }, 60000); }); });
    } catch (e) { /* old browser */ }
  }
  function notes() {
    [].forEach.call(doc.querySelectorAll("mwl-calendar-week-view-event,mwl-calendar-day-view-event"), function (el) {   /* the day view draws its events with its own component */
      try {
        var c = window.ng.probe(el).componentInstance, ev = (c.weekEvent || c.dayEvent) && (c.weekEvent || c.dayEvent).event, n = ev && NOTES[String(ev.id)], box = el.querySelector(".cal-event");
        if (!box) return; box.classList.toggle("bds-plain", !!ev && !ev.pat_refunid);   /* an event (Lunch, Jumuah...) has no patient; an appointment does */
        if (ev && ev.pat_refunid) qa(box, ev);   /* status buttons only on appointments, not on events like Lunch */
        meta(box, ev);
        paint(box, ev); bubble(box, ev); popmark(box, ev);
        var old = box.querySelector(".bds-note");
        if (!n) { if (old) old.remove(); return; }
        if (old) { if (old.textContent !== n) old.textContent = n; return; }
        var d = doc.createElement("div"); d.className = "bds-note"; d.textContent = n; d.title = n; box.insertBefore(d, box.querySelector(".bds-ma"));
      } catch (e) { /* leave this one as eMD draws it */ }
    });
    trim();
  }
  /* a short appointment shows only the lines that fit whole (name first), so nothing is cut in half or spills into the next one */
  /* and where the quick Present button is showing (tablet), a line stops above it so the text never runs under the button (owner, 07/12/2026) */
  function trim() {
    [].forEach.call(doc.querySelectorAll(".cal-day-view .cal-event, .cal-week-view .cal-event"), function (box) {
      var q0 = box.querySelector(".bds-qa"); if (q0) { q0.classList.remove("bds-qshort"); if (q0.offsetWidth > box.clientWidth - 14) q0.classList.add("bds-qshort"); }      /* too narrow for the words: icons */
      var end = box.getBoundingClientRect().bottom + 1, q = box.querySelector(".bds-qa"), qs = q && window.getComputedStyle(q);
      if (q && qs.display !== "none" && qs.opacity !== "0") { var qt = q.getBoundingClientRect().top; if (qt > box.getBoundingClientRect().top) end = Math.min(end, qt - 2); }
      [].forEach.call(box.querySelectorAll(".bds-phone,.bds-note,.bds-ma"), function (l) { l.style.visibility = l.getBoundingClientRect().bottom > end ? "hidden" : ""; });
    });
  }
  /* eMD's top row (full date, doctor picker, search, settings, legend) is hidden: BDS shows those as buttons in its third dock and clicks the real ones from here */
  function top() { var g = doc.querySelector("a.btn-floating .fa-cog"), a = g && g.closest("a"), row = a && a.closest(".row"); if (row && !row.classList.contains("bds-top")) { row.classList.add("bds-top"); if (row.parentElement) row.parentElement.classList.add("bds-wrap"); setTimeout(fit, 80); } }
  function dtog() { return doc.querySelector(".btn-group .dropdown-toggle.btn-sm") || doc.querySelector(".btn-group .dropdown-toggle"); }
  function ditems() { var t = dtog(); return t ? [].slice.call(t.parentElement.querySelectorAll(".dropdown-item")) : []; }
  function docs(cb) { var t = dtog(); if (!t) { cb([], ""); return; } var cur = t.textContent.replace(/\s+/g, " ").trim(); t.click(); setTimeout(function () { var l = ditems().map(function (e) { return e.textContent.replace(/\s+/g, " ").trim(); }); try { cb(l, cur); } catch (e) { /* caller gone */ } t.click(); }, 120); }
  function doctor(i) { var t = dtog(); if (!t) return false; t.click(); setTimeout(function () { var it = ditems()[i]; if (it) it.click(); else t.click(); }, 120); return true; }
  function act(k) { var e = k === "settings" ? doc.querySelector("a.btn-floating .fa-cog") : k === "legend" ? doc.querySelector("a.btn-floating .fa-file-alt") : k === "search" ? doc.querySelector("i.fa-search") : null; if (!e) return false; (e.closest("a,button") || e).click(); return true; }
  /* Day / Week / Month: BDS shows these in its own left dock; the buttons here are hidden and clicked for it */
  function vbtns() { var o = {}; [].forEach.call(doc.querySelectorAll("button.btn-rounded"), function (b) { var k = b.textContent.trim().toLowerCase(); if (k === "day" || k === "week" || k === "month") o[k] = b; }); return o; }
  function vsw() { var td = doc.querySelector("[mwlcalendartoday]"), ng = td && td.parentElement; if (ng && !ng.classList.contains("bds-vsw")) ng.classList.add("bds-vsw"); var b = vbtns(), g = b.week && b.week.parentElement; if (g && !g.classList.contains("bds-vsw") && b.day && b.month && b.day.parentElement === g) g.classList.add("bds-vsw"); }
  function vmode() { var b = vbtns(); for (var k in b) if (b[k].classList.contains("active")) return k; return ""; }
  function extra(k) { var want = { walkin: /walk/i, theatre: /theatre/i, bulk: /bulk/i }[k], l = [].slice.call(doc.querySelectorAll(".fixed-action-btn a, .fixed-action-btn button")); for (var i = 0; i < l.length; i++) { var tp = l[i].getAttribute("mdbtooltip") || l[i].getAttribute("ng-reflect-mdb-tooltip") || l[i].title || ""; if (want && want.test(tp)) { l[i].click(); return true; } } return false; }
  function nav(k) { var e = doc.querySelector(k === "prev" ? "[mwlcalendarpreviousview]" : k === "next" ? "[mwlcalendarnextview]" : "[mwlcalendartoday]"); if (e) e.click(); return !!e; }
  function vset(k) { var b = vbtns(); if (!b[k]) return false; b[k].click(); return true; }
  /* eMD lays its calendar out for about 1100 px; on narrower screens shrink it to fit instead of cutting it off */
  function zset(z) { if (root.getAttribute("data-bdsz") !== String(z)) { root.setAttribute("data-bdsz", String(z)); root.style.zoom = z === 1 ? "" : String(z); root.style.setProperty("--bdsz", String(z)); } }
  function fit() {   // eMD's week grid needs about 1240px: below that shrink the page; then if anything still sticks out on the right, shrink by exactly that much
    var w = window.innerWidth || root.clientWidth, z = w < 1240 ? Math.max(0.5, w / 1240) : 1; zset(z);
    setTimeout(function () {
      growgrid(true);
      var cz = parseFloat(root.getAttribute("data-bdsz")) || 1, sw = root.scrollWidth, cw = root.clientWidth, ih = window.innerHeight || root.clientHeight;
      if (sw > cw + 1) cz = Math.max(0.5, Math.round(cz * cw / sw * 1000) / 1000);
      var nat = root.scrollHeight / (parseFloat(root.getAttribute("data-bdsz")) || 1);   // height at 100%: shrink so the whole day fits the screen, no scrolling
      if (nat > 0 && ih > 200) cz = Math.min(cz, Math.max(0.5, Math.floor(ih / nat * 1000) / 1000));
      zset(cz); setTimeout(growgrid, 80);
    }, 150);
  }
  fit(); window.addEventListener("resize", fit); window.addEventListener("resize", function () { if (typeof soon === "function") soon(); });
  /* month view: eMD shows a row of dots per day; BDS lists the day's appointments as small coloured lines (time and name), like the week view cells, with "+n more" */
  function month() {
    var mv = doc.querySelector(".cal-month-view");
    if (mv) {   /* the weeks share the screen height, so every day has room for several lines */
      var z = parseFloat(root.getAttribute("data-bdsz")) || 1, nr = mv.querySelectorAll(".cal-days .cal-cell-row").length || mv.querySelectorAll(".cal-day-cell").length / 7 || 5, hh = 34;   /* hh: the weekday header row */
      var avail = ((window.innerHeight || 700) / z) - mv.getBoundingClientRect().top / z - hh - 12, per = Math.max((window.innerHeight || 700) < 520 ? 44 : (window.matchMedia("(max-width:700px) and (orientation:portrait)").matches ? 64 : 96), Math.min(520, Math.floor(avail / nr)));
      if (mv.getAttribute("data-mh") !== String(per)) { mv.setAttribute("data-mh", String(per)); mv.style.setProperty("--mh", per + "px"); } if (mv.scrollTop) mv.scrollTop = 0;
    }
    [].forEach.call(doc.querySelectorAll("mwl-calendar-month-cell"), function (el) {
      try {
        var day = window.ng.probe(el).componentInstance.day, evs = (day && day.events || []).slice().sort(function (a, b) { return new Date(a.start) - new Date(b.start); }), cell = el.querySelector(".cal-day-cell") || el;
        var top = el.querySelector(".cal-cell-top"), old = el.querySelector(".bds-mlist"); if (!top) return;
        var rows = Math.max(1, Math.floor(((cell.offsetHeight || 100) - (top.offsetHeight || 24) - 6) / (window.matchMedia && window.matchMedia("(min-width:1024px)").matches ? 22 : 17))), show = evs.length > rows ? Math.max(1, rows - 1) : evs.length;
        var mcl = cols(), key = rows + "|" + (mcl ? JSON.stringify(mcl) : "") + "|" + evs.map(function (e) { return e.id + e.title + e.start + (NOTES[String(e.id)] ? "n" : "") + mark(e) + (STAT[String(e.id)] ? STAT[String(e.id)].s : ""); }).join(",");
        if (old && old.getAttribute("data-k") === key) return;
        if (!evs.length) { if (old) old.remove(); return; }
        if (!old) { old = doc.createElement("div"); old.className = "bds-mlist"; top.insertAdjacentElement("afterend", old); }
        old.setAttribute("data-k", key); old.textContent = "";
        evs.slice(0, show).forEach(function (e) {
          var d = new Date(e.start), t = ("0" + d.getHours()).slice(-2) + ":" + ("0" + d.getMinutes()).slice(-2), s = doc.createElement("span"), col = e.color || {};
          var mc = cols(), sx = STAT[String(e.id)] ? STAT[String(e.id)].s : e.appointment_status != null ? String(e.appointment_status) : null, mk0 = CC() && sx != null ? mc && mc[CC().statusKey(sx)] : null; s.className = "bds-mp" + (e.pat_refunid || !mc ? "" : " bds-plain");
          if (e.pat_refunid && mk0) { s.style.setProperty("--mp", mk0); s.style.setProperty("--ms", mk0); } else if ((e.pat_refunid || !mc) && col.primary) { s.style.setProperty("--mp", col.primary); s.style.setProperty("--ms", col.secondary || col.primary); if (dark(col.secondary || col.primary)) s.classList.add("bds-dk"); }
          /* the booking's time and name, then its bubble at the right-hand end (owner, 07/12/2026: no pencil for notes on the month view) */
          var tx = doc.createElement("span"); tx.className = "bds-mt"; tx.textContent = t + " " + String(e.title || "").replace(/\s+/g, " ").trim(); s.appendChild(tx); s.title = tx.textContent + (NOTES[String(e.id)] ? " (has a note)" : "");
          var mk = mark(e); if (mk) { var nw = doc.createElement("b"); nw.className = "bds-new-m" + markClass(mk); nw.textContent = mk; nw.title = markTitle(mk); s.appendChild(nw); } old.appendChild(s);
        });
        if (evs.length > show) { var m = doc.createElement("span"); m.className = "bds-more"; m.textContent = "+" + (evs.length - show) + " more"; old.appendChild(m); }
      } catch (e) { /* leave this day as eMD draws it */ }
    });
  }
  /* desktop day view (and tablets in landscape, 08/12/2026): a month calendar in the space on the right (owner, 07/12/2026). The day shown is filled, today is ringed, the days BDS hides are dimmed;
     click a day to open it, the arrows change the month shown, Today goes back to today. The day view moves the way eMD's own Today button moves it
     (its viewDateChange, so eMD loads that day's bookings as usual), or else by stepping with eMD's arrows. */
  var MINI = { m: null, k: "" }, MON = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  function viewDate() { try { var dv = doc.querySelector("mwl-calendar-day-view"), v = dv && window.ng.probe(dv).componentInstance.viewDate; return v ? new Date(v) : null; } catch (e) { return null; } }
  function goDate(t) {
    t = new Date(t.getFullYear(), t.getMonth(), t.getDate());
    try {
      var el = doc.querySelector("[mwlcalendartoday]"), dbg = el && window.ng.probe(el), inst = null;
      ((dbg && dbg.providerTokens) || []).forEach(function (k) { try { var x = dbg.injector.get(k); if (x && x.viewDateChange && typeof x.viewDateChange.emit === "function") inst = x; } catch (e) { /* not this one */ } });
      if (inst) { inst.viewDateChange.emit(t); return; }
    } catch (e) { /* step instead */ }
    var cur = viewDate(); if (!cur) return;
    var n = Math.round((Date.UTC(t.getFullYear(), t.getMonth(), t.getDate()) - Date.UTC(cur.getFullYear(), cur.getMonth(), cur.getDate())) / 864e5);
    if (Math.abs(n) > 93) return; for (var i = 0; i < Math.abs(n); i++) nav(n > 0 ? "next" : "prev");
  }
  /* the summary under the month calendar (owner, 07/12/2026): booked patients, Present, Not kept and Cancelled for the week (Monday to Sunday) and the month of the day shown.
     Numbers only, from /api/calendar/counts (all doctors, as eMD records the status); read again after 90 s */
  var CNT = {};
  function cnt(from, to) {
    var k = from + "/" + to, c = CNT[k] || (CNT[k] = { v: null, at: 0, busy: false });
    if (!c.busy && Date.now() - c.at > 90e3) {
      c.busy = true; c.at = Date.now();
      try { fetch("/api/calendar/counts?from=" + from + "&to=" + to, { credentials: "same-origin" }).then(function (r) { return r.ok ? r.json() : null; }).then(function (j) { c.busy = false; if (j && (typeof j.booked === "number" || j.offline)) { c.v = j; soon(); } else c.at = Date.now() - 60e3; }).catch(function () { c.busy = false; c.at = Date.now() - 60e3; }); } catch (e) { c.busy = false; }
    }
    return c.v;
  }
  function summary(vd) {
    var ws = new Date(vd.getFullYear(), vd.getMonth(), vd.getDate() - ((vd.getDay() + 6) % 7)), we = new Date(ws.getFullYear(), ws.getMonth(), ws.getDate() + 6);
    var ms = new Date(vd.getFullYear(), vd.getMonth(), 1), me = new Date(vd.getFullYear(), vd.getMonth() + 1, 0), sh = function (d) { return d.getDate() + " " + MON[d.getMonth()].slice(0, 3); };
    var parts = [["This week", sh(ws) + " to " + sh(we), cnt(iso(ws), iso(we))], [MON[vd.getMonth()], String(vd.getFullYear()), cnt(iso(ms), iso(me))]];
    var sig = JSON.stringify(parts.map(function (x) { return x[2]; }));
    var h = '<div class="sm"><h3>Summary</h3>' + parts.map(function (x) {
      var v = x[2], num = function (k) { return !v ? "\u2026" : v.offline ? "\u2013" : String(v[k] || 0); };
      return '<div class="sc"><div class="st"><b>' + x[0] + "</b><small>" + x[1] + "</small></div>" +
        [["booked", "Booked patients", "b"], ["present", "Present", "p"], ["notKept", "Not kept", "n"], ["cancelled", "Cancelled", "c"]].map(function (r) { return '<div class="sr"><i class="' + r[2] + '"></i><span>' + r[1] + "</span><b>" + num(r[0]) + "</b></div>"; }).join("") +
        (v && v.pending ? '<div class="sr q"><i></i><span>Online requests waiting</span><b>' + v.pending + "</b></div>" : "") + "</div>";
    }).join("") + '<p class="sn">' + (parts[0][2] && parts[0][2].offline ? "eMD can't be reached right now." : "All doctors, as eMD records each appointment.") + "</p></div>";
    return { h: h, sig: sig };
  }
  function daymini() {
    var dv = doc.querySelector(".cal-day-view"), host = dv && (dv.closest("mwl-calendar-day-view") || dv), old = doc.querySelector(".bds-mini");
    var mq = function (q) { return (P || window).matchMedia(q).matches; }, tab = mq("(hover:none) and (pointer:coarse) and (orientation:landscape) and (min-width:900px)");      /* and tablets held sideways (owner, 08/12/2026) */
    var on = !!host && vmode() === "day" && (tab || mq("(hover:hover) and (pointer:fine) and (min-width:1000px)")); root.classList.toggle("bds-minitab", on && tab);
    if (!on) { if (old) old.remove(); root.classList.remove("bds-hasmini"); root.classList.remove("bds-minitab"); return; }
    var par = host.parentElement; par.classList.add("bds-minihost"); root.classList.add("bds-hasmini");
    var vd = viewDate() || new Date(), now = new Date();
    if (!MINI.m || MINI.k !== vd.toDateString()) { MINI.m = new Date(vd.getFullYear(), vd.getMonth(), 1); MINI.k = vd.toDateString(); }
    var sum = summary(vd), key = MINI.m.getFullYear() + "-" + MINI.m.getMonth() + "|" + vd.toDateString() + "|" + now.toDateString() + "|" + excl().join() + "|" + sum.sig;
    if (old && old.parentElement === par && old.previousElementSibling === host && old.getAttribute("data-k") === key) return;
    if (old) old.remove();
    var y = MINI.m.getFullYear(), mo = MINI.m.getMonth(), first = new Date(y, mo, 1), start = new Date(y, mo, 1 - ((first.getDay() + 6) % 7)), x = excl();
    var h = '<div class="mh"><button type="button" class="nv" data-mm="-1" aria-label="Previous month">&#8249;</button><b>' + MON[mo] + " " + y + '</b><button type="button" class="nv" data-mm="1" aria-label="Next month">&#8250;</button></div><div class="g">';
    ["M", "T", "W", "T", "F", "S", "S"].forEach(function (w) { h += '<span class="wd">' + w + "</span>"; });
    for (var i = 0; i < 42; i++) {
      var d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i), c = "d";
      if (d.getMonth() !== mo) c += " out"; if (x.indexOf(d.getDay()) >= 0) c += " off"; if (d.toDateString() === now.toDateString()) c += " today"; if (d.toDateString() === vd.toDateString()) c += " sel";
      h += '<button type="button" class="' + c + '" data-d="' + iso(d) + '" aria-label="' + d.toDateString() + '">' + d.getDate() + "</button>";
    }
    h += '</div><button type="button" class="td" data-d="' + iso(now) + '">Today</button>' + sum.h;
    var box = doc.createElement("aside"); box.className = "bds-mini"; box.setAttribute("data-k", key); box.innerHTML = h;
    box.addEventListener("click", function (e) {
      var b = e.target.closest && e.target.closest("button"); if (!b) return;
      if (b.hasAttribute("data-mm")) { MINI.m = new Date(MINI.m.getFullYear(), MINI.m.getMonth() + +b.getAttribute("data-mm"), 1); daymini(); return; }
      var p = (b.getAttribute("data-d") || "").split("-"); if (p.length === 3) goDate(new Date(+p[0], +p[1] - 1, +p[2]));
    });
    host.insertAdjacentElement("afterend", box);
  }
  /* phones and tablets (owner, 17/12/2026): eMD starts moving an appointment the moment it is touched, so the calendar could not be swiped from one.
     eMD's own touch handling is kept away from appointments: a swipe scrolls, a tap opens, and only press and hold picks one up, which is then moved with the
     mouse events eMD's drag also understands */
  var HOLD = null;
  function mouse(type, el, t) { el.dispatchEvent(new window.MouseEvent(type, { bubbles: true, cancelable: true, view: window, button: 0, buttons: type === "mouseup" ? 0 : 1, clientX: t.clientX, clientY: t.clientY })); }
  function drop(ask) { if (!HOLD) return; var h = HOLD; HOLD = null; clearTimeout(h.timer); h.el.removeEventListener("touchmove", held); h.el.removeEventListener("touchend", let_go); h.el.removeEventListener("touchcancel", let_go); h.box.classList.remove("bds-held"); if (!h.on) return;
    /* dropped somewhere else: always ask first (owner, 17/12/2026). Anything but OK puts it back where it was picked up, so eMD sees no change */
    var el = h.el.isConnected ? h.el : doc.body, at = { clientX: h.x, clientY: h.y }, who = (h.box.textContent || "").replace(/\s+/g, " ").trim().slice(0, 80);
    if (ask && (Math.abs(h.last.clientX - h.x) > 8 || Math.abs(h.last.clientY - h.y) > 8) && window.confirm("Move this appointment to where you dropped it?" + (who ? "\n\n" + who : ""))) at = h.last;
    else mouse("mousemove", el, at);
    mouse("mouseup", el, at); }
  function held(e) {
    if (!HOLD || e.touches.length !== 1) return drop(); var t = e.touches[0]; HOLD.last = t;
    if (!HOLD.on) { if (Math.abs(t.clientX - HOLD.x) > 8 || Math.abs(t.clientY - HOLD.y) > 8) drop(); return; }      /* moved before the hold was up: a swipe */
    if (e.cancelable) e.preventDefault(); mouse("mousemove", HOLD.el.isConnected ? HOLD.el : doc.body, t);
  }
  function let_go(e) { if (HOLD && HOLD.on && e.cancelable) e.preventDefault(); drop(e.type === "touchend"); }
  doc.addEventListener("touchstart", function (e) {
    var el = e.target && e.target.nodeType === 1 ? e.target : e.target && e.target.parentElement, box = el && el.closest(".cal-event-container,.cal-event");
    drop(); if (!box) return;
    e.stopPropagation(); if (e.touches.length !== 1) return;
    var t = e.touches[0]; HOLD = { el: el, box: box, x: t.clientX, y: t.clientY, last: t, on: false, timer: 0 };
    el.addEventListener("touchmove", held, { passive: false }); el.addEventListener("touchend", let_go); el.addEventListener("touchcancel", let_go);
    HOLD.timer = setTimeout(function () { if (!HOLD) return; HOLD.on = true; HOLD.box.classList.add("bds-held"); if (window.navigator.vibrate) try { window.navigator.vibrate(20); } catch (x) { /* not allowed */ } mouse("mousedown", HOLD.el, HOLD.last); }, 500);
  }, { capture: true, passive: true });
  /* day view: the full date of the day shown, above the hours (owner, 17/12/2026) */
  var WEEKDAY = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  function daydate() {
    var dv = doc.querySelector(".cal-day-view"), d = dv && viewDate(); if (!d) { var gone = doc.querySelector(".bds-date"); if (gone) gone.remove(); return; }
    var text = WEEKDAY[d.getDay()] + ", " + d.getDate() + " " + MON[d.getMonth()] + " " + d.getFullYear(), bar = dv.querySelector(".bds-date");
    if (!bar) { bar = doc.createElement("div"); bar.className = "bds-date"; }
    if (dv.firstChild !== bar) dv.insertBefore(bar, dv.firstChild);
    if (bar.textContent !== text) bar.textContent = text;      /* only on a change: every change here is seen by the page watcher again */
  }
  /* day view: eMD draws every appointment 150px wide at the left; here they grow with the page (overlapping ones share the width) */
  function dayfit() {
    var rows = doc.querySelector(".cal-day-view .cal-hour-rows"); if (!rows) return;
    var list = [].map.call(rows.querySelectorAll(".cal-event-container"), function (e) {
      if (!e.hasAttribute("data-l0")) { var st = e.getAttribute("style") || "", m = /margin-left:\s*([\d.]+)px/.exec(st), t = /margin-top:\s*([\d.]+)px/.exec(st), h = /height:\s*([\d.]+)px/.exec(st); e.setAttribute("data-l0", m ? m[1] : "70"); e.setAttribute("data-t0", t ? t[1] : "0"); e.setAttribute("data-h0", h ? h[1] : "30"); }
      return { e: e, l: +e.getAttribute("data-l0"), t: +e.getAttribute("data-t0"), b: +e.getAttribute("data-t0") + +e.getAttribute("data-h0") };
    }).sort(function (a, b) { return a.t - b.t || a.l - b.l; });
    if (!list.length) return;
    var base = Math.min.apply(null, list.map(function (x) { return x.l; })), colw = 150, total = rows.clientWidth - base - 8, i = 0;
    while (i < list.length) {
      var j = i, end = list[i].b, cols = 1;
      while (j < list.length && list[j].t < end) { end = Math.max(end, list[j].b); cols = Math.max(cols, Math.round((list[j].l - base) / colw) + 1); j++; }
      var w = Math.floor(total / cols);
      for (var k = i; k < j; k++) { var x = list[k], col = Math.round((x.l - base) / colw); x.e.style.setProperty("width", (w - 4) + "px", "important"); x.e.style.setProperty("margin-left", (base + col * w) + "px", "important"); }
      i = j;
    }
  }
  /* phone held upright: the week view is twice as wide as the screen (about 3 days showing); bring today's column (or the first day) into view once per week */
  function weekscroll() {
    try {
      var wv = doc.querySelector(".cal-week-view"); if (!wv || !window.matchMedia("(max-width:700px) and (orientation:portrait)").matches) return;
      var hs = wv.querySelectorAll(".cal-day-headers .cal-header"), key = hs.length ? hs[0].textContent.replace(/\s+/g, " ").trim() : ""; if (!key || wv.getAttribute("data-sx") === key) return;
      wv.setAttribute("data-sx", key);
      var t = wv.querySelector(".cal-day-headers .cal-header.cal-today"), wr = wv.getBoundingClientRect();
      if (t) { var r = t.getBoundingClientRect(); wv.scrollLeft = Math.max(0, wv.scrollLeft + (r.left - wr.left) - (wr.width - r.width) / 2); } else wv.scrollLeft = 0;
    } catch (e) { /* the week simply opens at the left */ }
  }
  /* phone held upright: the month is twice as wide as the screen (3 day columns showing); open on today's column */
  function monthscroll() {
    try {
      var mv = doc.querySelector(".cal-month-view"); if (!mv || !window.matchMedia("(max-width:700px) and (orientation:portrait)").matches) return;
      var cells = mv.querySelectorAll(".cal-day-cell"), key = cells.length ? cells.length + (cells[0].textContent || "").replace(/\s+/g, " ").trim().slice(0, 12) : ""; if (!key || mv.getAttribute("data-sx") === key) return;
      mv.setAttribute("data-sx", key);
      var t = mv.querySelector(".cal-day-cell.cal-today"), wr = mv.getBoundingClientRect();
      if (t) { var r = t.getBoundingClientRect(); mv.scrollLeft = Math.max(0, mv.scrollLeft + (r.left - wr.left) - (wr.width - r.width) / 2); } else mv.scrollLeft = 0;
    } catch (e) { /* the month simply opens at the left */ }
  }
  /* week and day view: the hour rows are stretched (or, on a short screen, squeezed) so the grid fills the visible height exactly: no empty space below it and no scrolling.
     Done by hand: the hour segments get --hk, and every event's top / height is rescaled from the values eMD wrote. */
  function gridK(k, base) {
    gridK.n = (gridK.n || 0) + 1;
    if (base) { root.setAttribute("data-sh", String(base)); root.style.setProperty("--bds-seg", base + "px"); }
    root.style.setProperty("--hk", String(k)); root.setAttribute("data-hk", String(k));
    /* set straight on the elements (inline, important): the readout on the phone showed the stylesheet rule for the row height was not taking effect, so the events were stretched but the rows were not */
    [].forEach.call(doc.querySelectorAll(".cal-week-view .cal-hour-segment,.cal-day-view .cal-hour-segment"), function (g) {
      var b = parseFloat(root.getAttribute("data-sh")) || base || 30;
      g.style.setProperty("height", (b * k) + "px", "important"); g.style.setProperty("min-height", "0", "important"); g.style.setProperty("box-sizing", "border-box", "important");
      /* each row sits in a wrapper that was fixed at the old height (the readout showed row 43px inside a 30px wrapper), so the wrapper takes the new height too */
      var q = g.parentElement; if (q && q.tagName !== "BODY" && !/cal-(week|day)-view|cal-hour-rows|cal-time-events|cal-day-column/.test(q.className || "")) { q.style.setProperty("height", (b * k) + "px", "important"); q.style.setProperty("min-height", "0", "important"); q.style.setProperty("box-sizing", "border-box", "important"); }
    });
    [].forEach.call(doc.querySelectorAll(".cal-week-view,.cal-day-view,.cal-week-view .cal-time-events,.cal-day-view .cal-hour-rows"), function (g) {
      g.style.setProperty("height", "auto", "important"); g.style.setProperty("max-height", "none", "important");
    });
    [].forEach.call(doc.querySelectorAll(".cal-week-view .cal-event-container,.cal-day-view .cal-event-container"), function (e) {
      if (!e.hasAttribute("data-v0")) {
        var st = e.getAttribute("style") || "", t = /(?:^|;)\s*top:\s*(-?[\d.]+)px/.exec(st), m = /margin-top:\s*(-?[\d.]+)px/.exec(st), h = /(?:^|;)\s*height:\s*([\d.]+)px/.exec(st);
        e.setAttribute("data-v0", t ? "t" : "m"); e.setAttribute("data-vt", t ? t[1] : (m ? m[1] : "0")); e.setAttribute("data-vh", h ? h[1] : "");
      }
      var pr = e.getAttribute("data-v0") === "t" ? "top" : "margin-top";
      e.style.setProperty(pr, (+e.getAttribute("data-vt") * k) + "px", "important");
      if (e.getAttribute("data-vh")) e.style.setProperty("height", (+e.getAttribute("data-vh") * k) + "px", "important");
    });
  }
  /* TEMPORARY readout (0.11.14): shows what the grid-fill sum measured, so the dead space can be traced on the phone. Removed again once found. */
  function ggdbg(msg, wk) {
    try {
      if (!window.BDS_DEBUG && !/bdsdebug/.test(location.search)) { var od = doc.getElementById("bds-dbg"); if (od) od.remove(); return; }
      var d = doc.getElementById("bds-dbg"), z = parseFloat(root.getAttribute("data-bdsz")) || 1;
      if (!d) { d = doc.createElement("div"); d.id = "bds-dbg"; (doc.body || root).appendChild(d); }
      d.style.cssText = "position:fixed;left:6px;right:6px;bottom:6px;z-index:99999;background:rgba(255,255,255,.95);color:#000;font:" + (10 / z) + "px/1.2 monospace;padding:" + (6 / z) + "px;border-radius:" + (8 / z) + "px;white-space:pre-wrap;word-break:break-all;pointer-events:none";
      var ch = [], el = wk, cs;
      for (var i = 0; el && el !== doc.documentElement && i < 2; i++, el = el.parentElement) { cs = window.getComputedStyle(el); ch.push((el.tagName || "").toLowerCase() + "." + String(el.className && el.className.baseVal === undefined ? el.className : "").split(" ")[0] + " h" + Math.round(el.clientHeight) + "/" + Math.round(el.scrollHeight) + " ov:" + cs.overflowY + " mh:" + cs.maxHeight + " ht:" + cs.height); }
      var sg = doc.querySelectorAll(".cal-week-view .cal-hour-segment,.cal-day-view .cal-hour-segment"), s0 = sg[0], c0 = s0 && window.getComputedStyle(s0), p0 = s0 && s0.parentElement, cp = p0 && window.getComputedStyle(p0), ok = 0, k;
      for (k = 0; k < sg.length; k++) if (sg[k].style.height && sg[k].style.getPropertyPriority("height") === "important") ok++;
      var ex = s0 ? ("segs=" + sg.length + " inline=" + ok + " seg0[style='" + (s0.getAttribute("style") || "") + "' h=" + c0.height + " maxh=" + c0.maxHeight + " box=" + c0.boxSizing + " disp=" + c0.display + "] parent[." + String(p0.className).split(" ")[0] + " h=" + cp.height + " ov=" + cp.overflowY + " disp=" + cp.display + " flex=" + cp.flex + "] hk=" + root.getAttribute("data-hk") + " sh=" + root.getAttribute("data-sh") + " gk=" + (gridK.n || 0)) : "no segments";
      d.textContent = "v0.11.16 gg#" + (ggdbg.n = (ggdbg.n || 0) + 1) + " " + msg + "\n" + ex + "\ninner " + window.innerWidth + "x" + window.innerHeight + " html h" + root.clientHeight + "/" + root.scrollHeight + " zoom:" + root.style.zoom + "\n" + ch.join("\n");
    } catch (e) { /* the readout must never break the calendar */ }
  }
  function growgrid(reset) {
    try {
      var wk = doc.querySelector(".cal-week-view,.cal-day-view"), seg = doc.querySelector(".cal-hour-segment");
      if (!wk || !seg) { root.style.removeProperty("--hk"); root.removeAttribute("data-hk"); return; }
      if (reset) { if (root.hasAttribute("data-hk")) gridK(1); root.removeAttribute("data-hk"); root.style.removeProperty("--hk"); return; }
      var has = root.hasAttribute("data-hk"), k0 = has ? parseFloat(root.getAttribute("data-hk")) || 1 : 1;
      var z = parseFloat(root.getAttribute("data-bdsz")) || 1, ih = window.innerHeight || root.clientHeight;
      var base = has ? parseFloat(root.getAttribute("data-sh")) : seg.getBoundingClientRect().height / z;   /* an hour row, in the page's own (unzoomed) pixels */
      var n = doc.querySelectorAll(".cal-time-label-column .cal-hour-segment").length || doc.querySelectorAll(".cal-day-view .cal-hour-segment").length;
      if (!base || !n || ih < 150) { ggdbg("early base=" + base + " n=" + n + " ih=" + ih, wk); return; }
      /* Same fixed sum the month view uses (and it works there): the room from the top of the hour rows to the bottom of the screen, shared equally between the rows.
         The top of the rows does not move when the rows grow, so there is nothing to chase: no measuring of where the grid ends, no repeating. */
      var body = doc.querySelector(".cal-week-view .cal-time-events,.cal-day-view .cal-hour-rows") || wk, top = body.getBoundingClientRect().top;
      var avail = ih / z - top / z - 12, lo = ih < 520 ? 0.4 : 1, k = Math.max(lo, Math.min(4, (avail / n) / base));
      k = Math.round(k * 100) / 100;
      ggdbg("z=" + z + " ih=" + ih + " top=" + Math.round(top) + " n=" + n + " base=" + Math.round(base * 10) / 10 + " k0=" + k0 + " k=" + k + " avail=" + Math.round(avail) + " wkB=" + Math.round(wk.getBoundingClientRect().bottom), wk);
      if (Math.abs(k - k0) * base < 1.5) { if (has) gridK(k0, base); return; }
      gridK(k, base);
    } catch (e) { ggdbg("ERR " + e.message); }
  }
  /* close whatever eMD has open on top of the calendar (Legend, Settings...) when another dock button is used */
  function closeall() { [].forEach.call(doc.querySelectorAll("mdb-modal-container .close"), function (b) { if (b.offsetParent !== null) b.click(); }); }
  /* red line across the calendar at the current time (week and day views; only while today is shown) */
  function nowline() {
    var cols = doc.querySelector(".cal-time-events .cal-day-columns") || doc.querySelector(".cal-day-view .cal-hour-rows"), old = doc.querySelector(".bds-now");
    var lab = doc.querySelectorAll(cols && cols.classList.contains("cal-hour-rows") ? ".cal-day-view .cal-hour-rows .cal-hour" : ".cal-time-label-column .cal-hour"), first = lab[0] && /^(\d+)\s*(AM|PM)?/i.exec(lab[0].textContent.trim());
    if (!cols || !first || !lab.length) { if (old) old.remove(); return; }
    var h0 = +first[1] % 12 + (/pm/i.test(first[2] || "") || (!first[2] && +first[1] === 12) ? 12 : 0), n = new Date(), m = n.getHours() * 60 + n.getMinutes(), p = (m - h0 * 60) / (lab.length * 60);
    var cs = cols.querySelectorAll(".cal-day-column"), ti = -1, i, today = n.toDateString();
    var hd = doc.querySelectorAll(".cal-day-headers .cal-header"); for (i = 0; i < hd.length; i++) if (hd[i].classList.contains("cal-today")) ti = i;
    var dv = doc.querySelector("mwl-calendar-day-view"), vd = null; try { vd = dv && window.ng.probe(dv).componentInstance.viewDate; } catch (e) { /* unknown */ }
    if (p < 0 || p > 1 || (hd.length > 1 && ti < 0) || (cols.classList.contains("cal-hour-rows") && vd && new Date(vd).toDateString() !== today)) { if (old) old.remove(); return; }
    if (!old) { old = doc.createElement("div"); old.className = "bds-now"; cols.appendChild(old); }
    old.style.top = (p * 100) + "%";
    old.style.left = "0"; old.style.width = "100%";
  }
  setInterval(nowline, 30000);
  /* a cell enlarged under the mouse stays inside the calendar's frame: it grows only as far as there is room, and towards the side that has it */
  doc.addEventListener("mouseover", function (e) {
    var el = e.target && e.target.closest && e.target.closest(".cal-week-view .cal-event,.cal-day-view .cal-event");
    if (!el || (e.relatedTarget && el.contains(e.relatedTarget))) return;
    var w = el.closest(".cal-week-view,.cal-day-view").getBoundingClientRect(), r = el.getBoundingClientRect(), ih = window.innerHeight / (parseFloat(root.getAttribute("data-bdsz")) || 1);
    var l = Math.max(0, r.left - w.left - 6), rt = Math.max(0, w.right - r.right - 6), t = Math.max(0, r.top - Math.max(0, w.top) - 14), b = Math.max(0, Math.min(w.bottom, Math.max(ih, r.bottom)) - r.bottom - 26);
    el.style.setProperty("--hs", String(Math.max(1, Math.min(1.1, 1 + (l + rt) / r.width, 1 + (t + b) / r.height))));
    el.style.transformOrigin = (l + rt ? l / (l + rt) * 100 : 50) + "% " + (t + b ? t / (t + b) * 100 : 50) + "%";
  });
  /* landscape phones: eMD's page sits in a fixed-width centred container (about 720px) leaving dead bands left and right; open every wrapper above the calendar to the full width */
  function widen() {
    if (!P.matchMedia("(max-height:520px)").matches) return;
    var c = doc.querySelector(".cal-week-view,.cal-day-view,.cal-month-view"), e = c && c.parentElement;
    while (e && e !== doc.body && e !== doc.documentElement) {
      var cs = P.getComputedStyle(e);
      if (cs.maxWidth !== "none" || /container/.test(e.className || "")) e.style.setProperty("max-width", "none", "important");
      if (/container/.test(e.className || "") || (cs.marginLeft !== "0px" && cs.marginLeft === cs.marginRight)) { e.style.setProperty("width", "100%", "important"); e.style.setProperty("margin-left", "0", "important"); e.style.setProperty("margin-right", "0", "important"); }
      e = e.parentElement;
    }
  }
  /* eMD's own colours (the default since 11/12/2026): the frosted sheen is lighter so the colour shows as eMD has it, events keep their eMD colour too,
     and an appointment eMD paints dark gets white text (never dark colour under black text) */
  function dark(c) {
    var m = /^#([0-9a-f]{6})$/i.exec(String(c || "").trim()), r, g, b, a = 1;
    if (m) { r = parseInt(m[1].slice(0, 2), 16); g = parseInt(m[1].slice(2, 4), 16); b = parseInt(m[1].slice(4), 16); }
    else { m = /rgba?\(\s*([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)(?:[ ,/]+([\d.]+))?/i.exec(String(c || "")); if (!m) return false; r = +m[1]; g = +m[2]; b = +m[3]; a = m[4] == null ? 1 : +m[4]; }
    if (a < 0.5) return false;
    var L = function (v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * L(r) + 0.7152 * L(g) + 0.0722 * L(b) < 0.22;
  }
  function emdcol() {
    root.classList.toggle("bds-emdcol", !cols());
    [].forEach.call(doc.querySelectorAll(".cal-week-view .cal-event,.cal-day-view .cal-event"), function (e) { var d = dark(getComputedStyle(e).backgroundColor); if (e.classList.contains("bds-dk") !== d) e.classList.toggle("bds-dk", d); });
  }
  /* phone: start and end as two labelled lines (date | time), with the length of the appointment beside End (owner, 11/12/2026).
     Only rearranged when exactly two dates and two times share a container that holds nothing else to fill in */
  function when(body) {
    var ds = [].slice.call(body.querySelectorAll("input[type=date]")), ts = [].slice.call(body.querySelectorAll("input[type=time]"));
    if (ds.length !== 2 || ts.length !== 2) return;
    var all = ds.concat(ts), w = all[0].parentElement;
    while (w && w !== body && !all.every(function (e) { return w.contains(e); })) w = w.parentElement;
    if (!w || w === body || w.querySelectorAll("input:not([type=hidden]),select,textarea,button").length !== 4) return;
    if (!w.classList.contains("bds-when")) {
      w.classList.add("bds-when");
      all.forEach(function (e) { for (var a = e.parentElement; a && a !== w; a = a.parentElement) a.classList.add("bds-wc"); });
      [["Start", 1], ["End", 2]].forEach(function (l) { var d = doc.createElement("div"); d.className = "bds-wl"; d.style.gridRow = String(l[1]); d.textContent = l[0]; if (l[1] === 2) d.appendChild(doc.createElement("small")).className = "bds-dur"; w.insertBefore(d, w.firstChild); });
      ["input", "change"].forEach(function (k) { w.addEventListener(k, function () { dur(w); }); });
    }
    [[ds[0], 1, 2], [ts[0], 1, 3], [ds[1], 2, 2], [ts[1], 2, 3]].forEach(function (x) { x[0].style.gridRow = String(x[1]); x[0].style.gridColumn = String(x[2]); });
    dur(w);
    function dur(w) {
      var d = w.querySelectorAll("input[type=date]"), t = w.querySelectorAll("input[type=time]"), o = w.querySelector(".bds-dur"); if (!o || d.length < 2 || t.length < 2) return;
      var a = Date.parse((d[0].value || "") + "T" + (t[0].value || "") + ":00"), b = Date.parse((d[1].value || d[0].value || "") + "T" + (t[1].value || "") + ":00"), m = Math.round((b - a) / 60000);
      o.textContent = !isFinite(m) || m <= 0 ? "" : m < 60 ? m + " min" : Math.floor(m / 60) + " h" + (m % 60 ? " " + (m % 60) : "");
    }
  }
  /* phone: the Event detail window must fit the screen without scrolling. Status buttons share one line, tick boxes two columns; if it is still too tall, the whole window is drawn a little smaller */
  function sheet() {
    var m = doc.querySelector("app-event-detail"), mod = m && (m.closest(".modal") || m.querySelector(".modal")), dlg = mod && mod.querySelector(".modal-dialog"), body = dlg && dlg.querySelector(".modal-body");
    if (!body) return;
    [].forEach.call(body.querySelectorAll("button"), function (b) { if (/^save$/i.test(b.textContent.trim())) b.classList.add("bds-save"); });
    function squeeze() {   /* still taller than the screen: draw the whole window a little smaller */
      dlg.style.removeProperty("zoom");
      var have = mod.clientHeight, need = mod.scrollHeight;
      if (have > 0 && need > have + 1) dlg.style.setProperty("zoom", "calc(" + Math.max(0.65, Math.floor((have - 4) / need * 100) / 100) + " / var(--bdsz,1))", "important");
    }
    if (!P.matchMedia("(max-width:700px) and (orientation:portrait)").matches) { squeeze(); return; }
    function line(els, cls) {   /* the pieces of the shared container that hold these elements sit side by side */
      if (els.length < 2) return;
      var a = els[0].parentElement; while (a && a !== body && !els.every(function (e) { return a.contains(e); })) a = a.parentElement;
      if (a) els.forEach(function (e) { while (e.parentElement !== a) e = e.parentElement; if (!e.classList.contains(cls)) e.classList.add(cls); });
    }
    line([].filter.call(body.querySelectorAll("button"), function (b) { return QA.some(function (q) { return q[2].test(b.textContent.trim()); }); }), "bds-third");
    line([].slice.call(body.querySelectorAll("input[type=checkbox]")), "bds-half");
    /* Delete, Patient, Claim, Save: moved into a bar fixed to the bottom of the window (owner, 11/12/2026), so they are always in reach and never stack.
       Moving keeps eMD's own buttons (and what they do); when eMD draws one again it is moved again */
    var sheetBox = dlg.querySelector(".modal-content") || dlg;
    var ab = sheetBox.querySelector(":scope>.bds-actbar"), mv = [].filter.call(sheetBox.querySelectorAll("button, a.btn"), function (b) { return !b.closest(".bds-actbar") && /^(delete|save|patient|claim)$/i.test(b.textContent.trim()); });
    if (mv.length) {
      if (!ab) { ab = doc.createElement("div"); ab.className = "bds-actbar"; sheetBox.appendChild(ab); }
      mv.forEach(function (b) { var k = b.textContent.trim().toLowerCase(); b.classList.add("bds-ab-" + k); ab.appendChild(b); });
    }
    if (ab) { sheetBox.classList.add("bds-hasbar"); ab.classList.toggle("bds-empty", !ab.querySelector("button:not(.bds-off), a.btn:not(.bds-off)")); }
    [].forEach.call(body.querySelectorAll("button"), function (b) { if (/^available slots$/i.test(b.textContent.trim())) b.classList.add("bds-slots"); });
    when(body);
    /* one height for every field, set on the element itself so eMD's own sizes cannot win; wrappers that only hold the field follow it */
    [].forEach.call(body.querySelectorAll("input:not([type=checkbox]):not([type=radio]):not([type=hidden]), select"), function (i) {
      if (!i.offsetParent) return;
      i.style.setProperty("height", "40px", "important"); i.style.setProperty("min-height", "0", "important");
      for (var e = i.parentElement; e && e !== body && e.children.length === 1 && !/(^|\s)(row|modal)/.test(e.className); e = e.parentElement) e.classList.add("bds-hug");
    });
    /* the patient's name and the round buttons beside it: one centred line */
    var rb = body.querySelector(".btn-floating");
    if (rb) { var pr = rb.parentElement; while (pr !== body && !pr.querySelector("input:not([type=checkbox])")) pr = pr.parentElement; if (pr !== body && pr.querySelectorAll("input:not([type=checkbox]),textarea,select").length === 1) { pr.classList.add("bds-prow"); [].forEach.call(pr.children, function (c) { if (c.querySelector("input") || c.tagName === "INPUT") c.classList.add("bds-grow"); }); } }
    [].forEach.call(body.querySelectorAll(".bds-half"), function (h) { if (h.textContent.trim().length > 24) h.classList.add("bds-wide"); });
    squeeze();
  }
  var t = 0; function soon() { clearTimeout(t); t = setTimeout(function () { fix(); nowline(); month(); daydate(); growgrid(); weekscroll(); monthscroll(); daymini(); dayfit(); widen(); sheet(); emdcol(); }, 60); }
  try { new MutationObserver(soon).observe(doc.documentElement, { childList: true, subtree: true }); } catch (e) { /* old browser */ }
  root.classList.add("bds-nobk");
  window.BDSCal = { refresh: function () { setTimeout(function () { redraw(); }, 2000); }, look: look, close: closeall, openBookings: function () { setmin(false); }, bookings: function (n, items, may) { if (items) { PENDING = items; MAYBOOK = !!may; } if (P) { if (n > (P.BDS_OBN || 0)) setmin(false); P.BDS_OBN = n; } root.classList.toggle("bds-nobk", !(n > 0)); soon(); }, fix: fix, theme: theme, mode: vmode, view: vset, nav: nav, extra: extra, docs: docs, doctor: doctor, act: act };
})();
