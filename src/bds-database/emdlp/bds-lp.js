/* BDS changes inside eMD's own page (loaded by lpproxy.js into the proxied page). BDS opens the patient given in ?bdsunid=, hides eMD's menus,
   and the dock buttons in BDS click eMD's own tabs and buttons through window.BDSLP. If eMD changes its page this only loses the tidy-up, never the patient. */
(function () {
  "use strict";
  var doc = document, root = doc.documentElement, q = new URLSearchParams(location.search), UNID = (q.get("bdsunid") || "").toUpperCase(), NEW = q.get("bdsnew") || "";
  /* bdsnew=new|auto|self opens eMD's own Create menu entries (Create new patient, Auto Member, Patient Self Registration) instead of a patient */
  var NEWFN = { "new": ["LoadInclusivePatientMain", ["loadform", "", "initialize", ""]], auto: ["patientAutoCreate", []], self: ["patientSelfRegistrationGetDr", []] };
  var WARM = NEW === "warm", ready = false;      /* bdsnew=warm: load eMD and wait; BDSLP.create(mode) opens the form later */
  if (!/^[0-9A-F]{32}$/.test(UNID) && !NEWFN[NEW] && !WARM) return;        // a normal eMD page: leave it alone
  if (!/^[0-9A-F]{32}$/.test(UNID)) UNID = "";
  root.classList.add("bds-lp");
  if (NEW) root.classList.add("bds-new");
  var REMOVED = /^(pathology|growth chart|clinical sketchpad)$/i, WRITE = { edit: 1, update: 1, claim: 1, dependant: 1, tools: 1, credit: 1 };
  var $ = function (s, r) { return (r || doc).querySelector(s); }, $$ = function (s, r) { return [].slice.call((r || doc).querySelectorAll(s)); };
  var txt = function (e) { return (e.textContent || "").replace(/\s+/g, " ").trim(); };
  var post = function (m) { try { m.bdslp = true; parent.postMessage(m, location.origin); } catch (e) { /* standalone */ } };
  function tabs() {   // eMD's tabs are <a><li class="PatNav" data-nav-body=...>: the click handler is on the li, the open tab has data-background-color="orange"
    var seen = {}, out = [];
    $$("#mySidenav a").forEach(function (a) {
      var li = a.querySelector("li.PatNav") || a.closest("li.PatNav"); if (!li) return;
      var t = txt(li); if (!t || t === "Menu" || seen[t] || REMOVED.test(t)) return; seen[t] = 1;
      out.push({ label: t, on: li.getAttribute("data-background-color") === "orange" || /active/.test(li.className), el: li });
    });
    return out;
  }
  var TOOLDEF = [["edit", "Edit", "#addDependantAction button.btn", /^edit$/i], ["update", "Update patient", "#UpdateInclusivePatAction", null], ["claim", "New claim", "#addDependantAction button", /^claim$/i], ["dependant", "New dependant", "#newDependantBtn", null], ["benefits", "Patient benefits", "#addDependantAction button", /patient benefits$/i], ["tools", "Tools", "#addDependantAction button", /tools$/i], ["selfreg", "Self registration", "#patientSelfRegistrationBtn", null], ["credit", "Add credit", "#PatBodyPatient button, #PatBodyPatient a.btn, #PatBodyPatient a[onclick], #PatBodyPatient input[type=button]", /^add credit$/i]];
  /* is one of eMD's buttons showing in eMD's own terms? Its bar sits in the header BDS hides (and off-screen), so only eMD's own display:none counts:
     eMD swaps Edit for "Update Patient" while editing, and the dock follows (owner, 08/12/2026: Update was never offered, so edits could not be saved) */
  function shown(e) { for (var x = e; x && x !== doc.body; x = x.parentElement) { if (x.classList && (x.classList.contains("bds-hide") || x.id === "addDependantAction")) continue; if (window.getComputedStyle(x).display === "none") return false; } return true; }
  /* eMD answers a save with JSON carrying successMsg (its green banner) or error; BDS hides that banner, so the answer is passed to BDS to show as a message */
  (function () {
    try {
      var X = window.XMLHttpRequest && window.XMLHttpRequest.prototype; if (!X || X.__bds) return; X.__bds = true; var open = X.open, send = X.send;
      X.open = function (m, u) { this.__bdsm = String(m || "GET").toUpperCase(); this.__bdsu = String(u || ""); return open.apply(this, arguments); };
      X.send = function () {
        var x = this; try { x.addEventListener("load", function () {
          var u = ""; try { u = decodeURIComponent(x.__bdsu.replace(/\+/g, " ")); } catch (e) { u = x.__bdsu; }
          if (x.__bdsm === "GET" && !/crud=(create|update|delete)|lookuptype=[^&]*(save|update|delete|create|insert|remove|upload|submit)/i.test(u)) return;
          var j = null; try { j = JSON.parse(x.responseText); } catch (e) { return; } if (!j || typeof j !== "object") return;
          var ok = typeof j.successMsg === "string" && j.successMsg.trim(), er = typeof j.error === "string" && j.error.trim() || j.error === true;
          if (ok || er) post({ type: "saved", ok: !!ok && !er, text: String(ok || (er === true ? "" : er) || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 200) });
        }); } catch (e) { /* not watched */ }
        return send.apply(this, arguments);
      };
    } catch (e) { /* old browser */ }
  })();
  function tool(k) {
    for (var i = 0; i < TOOLDEF.length; i++) if (TOOLDEF[i][0] === k) {
      var d = TOOLDEF[i], l = $$(d[2]); if (d[3]) l = l.filter(function (b) { return d[3].test(txt(b).replace(/^[a-z_]+\s+(?=[A-Z])/, "")); });
      return l[0] || null;
    }
    return null;
  }
  function info() {
    var hd = $$("#InclusivePatient .card-title, #InclusivePatient h4, #InclusivePatient h3").map(txt).filter(function (t) { return /Launchpad/i.test(t); })[0] || "";
    var cell = ""; $$("#PatBodyPatient .stats").forEach(function (w) { if (cell) return; var l = w.querySelector("label"), i = w.querySelector("input"); if (l && i && /^(cell|cellphone|cell phone|mobile)( ?(number|no\.?|#))?\s*\*?$/i.test(txt(l))) cell = String(i.value || "").trim(); });   /* the saved cell number, for WhatsApp */
    return { unid: UNID, cell: cell, title: hd, tabs: tabs().map(function (t, i) { return { i: i, label: t.label, on: t.on }; }), tools: TOOLDEF.map(function (d) { var e = tool(d[0]); return e && shown(e) ? { k: d[0], label: d[1], w: !!WRITE[d[0]] } : null; }).filter(Boolean) };
  }
  var last = "", t0 = 0;
  function push() { var i = info(), s = JSON.stringify(i); if (s !== last) { last = s; post({ type: "info", info: i }); } }
  function soon() { clearTimeout(t0); t0 = setTimeout(push, 120); }
  /* tells BDS the form is on screen, so its "Opening the form" cover can go */
  function formUp() {
    var n = 0, iv = setInterval(function () {
      var up = $$("#InclusivePatient input, #InclusivePatient select, .modal.in input, .modal.in select, .modal.show input, .modal.show select, .modal.in button, .modal.show button, .swal2-container button").some(function (e) { return e.type !== "hidden" && e.offsetParent !== null; });
      if (up || ++n > 100) { clearInterval(iv); post({ type: "formup" }); lastH = -1; size(); setTimeout(size, 600); setTimeout(size, 2000); }
    }, 100);
  }
  function create(mode) { var nf = NEWFN[mode]; if (!ready || !nf || typeof window[nf[0]] !== "function") return false; try { window[nf[0]].apply(window, nf[1]); } catch (e) { return false; } NEW = mode; formUp(); soon(); setTimeout(push, 1500); return true; }
  /* the sheet in BDS is only as tall as the form: send where the last field or button ends (0 = an eMD pop-up is open, use the full height) */
  var lastH = -1;
  function size() {
    if (!NEW || NEW === "warm") return;
    var pop = $$(".modal.in, .modal.show, .swal2-container, .ui-dialog").some(function (e) { return e.getClientRects().length > 0; }), h = 0;
    if (!pop) $$("#InclusivePatient input, #InclusivePatient select, #InclusivePatient textarea, #InclusivePatient button, #InclusivePatient a.btn, #InclusivePatient label, #InclusivePatient img, #InclusivePatient canvas, #InclusivePatient table").forEach(function (e) {
      if (e.type === "hidden" || !e.getClientRects().length) return; var r = e.getBoundingClientRect(); if (r.width > 1 && r.right > 0) h = Math.max(h, r.bottom + (window.pageYOffset || 0));
    });
    h = h ? Math.ceil(h) + 16 : 0; if (h !== lastH) { lastH = h; post({ type: "height", h: h }); }
  }
  function open() {
    var n = 0, iv = setInterval(function () {
      n++;
      if (window.jQuery && typeof window.LoadInclusivePatientMain === "function" && $("#InclusivePatient")) {
        clearInterval(iv); ready = true;
        if (WARM) return;
        if (NEW) formUp();
        try { if (UNID) window.LoadInclusivePatientMain("read", UNID, "initialize"); else { var nf = NEWFN[NEW]; window[nf[0]].apply(window, nf[1]); } } catch (e) { post({ type: "error", message: UNID ? "eMD would not open this patient." : "eMD would not open that." }); }
        post({ type: "opened" }); soon(); setTimeout(push, 1500); setTimeout(push, 4000);
      } else if (n > 400) { clearInterval(iv); if (!WARM) post({ type: "error", message: "eMD's page did not load." }); }
    }, 75);
  }
  // tidy-up (agreed with the owner 02/12/2026): hide the blue banner, the avatar, the mandatory-marker key, the "Personal Details" title, and the rarely used fields. Only hidden, never removed, so eMD still saves everything.
  var HIDE_FIELDS = /^(Nickname|Maiden Name|Passport Number|Title|Home language|Marital Status|Chronic Med[a-z.]*|Referring Dr[a-z. ]*|Referring Doctor[a-z. ]*|File (N[a-z.]*|#)|Dr\.? Email|Doctor.s Email)\s*\*?$/i;
  function tidy() {
    var cr = $("#crudType"); if (cr) { var bc = cr.closest(".card-header"); if (bc && !bc.classList.contains("bds-hide")) bc.classList.add("bds-hide"); }   /* the banner is the header of the big card that also holds the form */
    var body = $("#PatBodyPatient"), card = body && body.querySelector(".card.card-stats");
    if (card && !card.hasAttribute("data-bds-tidy")) {
      card.setAttribute("data-bds-tidy", "1");
      var h = card.querySelector(":scope > .card-header"); if (h) h.classList.add("bds-hide");
      var nodes = [].slice.call(card.childNodes), cc = card.querySelector(":scope > .card-content"), key = null;
      nodes.forEach(function (n) { if (n === cc) key = false; else if (key === null && n !== h && (n.nodeType === 3 || n.nodeName === "I")) { var s = doc.createElement("span"); s.className = "bds-hide"; card.insertBefore(s, n); s.appendChild(n); } });
    }
    var pc = body && body.querySelector("p.category"); if (pc && /^Personal Details$/i.test(pc.textContent.trim())) pc.classList.add("bds-hide");
    $$("#PatBodyPatient label.control-label, #PatBodyPatient .stats > label").forEach(function (l) { if (HIDE_FIELDS.test(l.textContent.trim().replace(/\s+/g, " "))) { var w = l.closest(".stats"), fg = w && w.parentElement; if (fg && fg.classList.contains("form-group") && fg.children.length <= 3) w = fg;   /* a field is a form-group holding the label column and the input column */ if (w && !w.classList.contains("bds-hide")) w.classList.add("bds-hide");
      /* a label in a column of its own leaves its drop-down behind: hide that next column too */
      var nx = w && !w.querySelector("input,select,textarea") && w.nextElementSibling; if (nx && !nx.querySelector("label") && (nx.matches("select,input,textarea") || nx.querySelector("select,input,textarea")) && !nx.classList.contains("bds-hide")) nx.classList.add("bds-hide"); } });
  }
  function chrome() {   // mark eMD's own menu column and the column next to it so the style sheet can hide the one and widen the other
    $$("a[onclick^='PatNavAction']").forEach(function (a) { var u = a.closest("ul"); if (u && !u.classList.contains("bds-hide")) u.classList.add("bds-hide"); });
    var m = $("#mySidenav"); if (m && !m.classList.contains("bds-hide")) { m.classList.add("bds-hide"); var s = m.nextElementSibling; if (s) s.classList.add("bds-wide"); }
    var cr = tool("credit"); if (cr && !cr.classList.contains("bds-hide")) cr.classList.add("bds-hide");   /* "Add credit" lives in the third dock instead (clicking a hidden button still works) */
    $$("footer").forEach(function (f) { if (!f.querySelector("form,input,select,textarea") && !f.classList.contains("bds-hide")) f.classList.add("bds-hide"); });   /* eMD's footer: the "eMD ... licensed to" banner under the page */
    if (Date.now() - (chrome.t || 0) < 3000 || doc.querySelector(".bds-lic")) return; chrome.t = Date.now();   /* scan at most every 3 s (a big page must not slow down), and not again once found */
    $$("body *").forEach(function (e) {   /* the licence banner when it is not a footer element: a small block at the bottom whose text says licensed / licence, holding no form fields */
      if (e.classList.contains("bds-hide") || e.children.length > 6 || !/licen[sc]e[ds]?\b/i.test(e.textContent || "") || (e.textContent || "").length > 220 || e.querySelector("form,input,select,textarea,button")) return;
      var r = e.getBoundingClientRect(), tall = Math.max(doc.documentElement.scrollHeight, 1); if (r.height && r.top + (window.pageYOffset || 0) > tall * 0.6) e.classList.add("bds-hide", "bds-lic");
    });
  }
  // eMD's clinical-notes app (#InclusivePatientMEAN, an iframe 100vh tall) stays on top of the page when another tab is chosen, so the other tabs end up pushed out of sight: hide it unless Clinical Notes is the chosen tab
  function meanFix(li) {
    var m = $("#InclusivePatientMEAN"), nb = li && li.getAttribute && li.getAttribute("data-nav-body"); if (!m) return;
    if (window.jQuery) window.jQuery(m).hide(); else m.style.display = "none";
  }
  doc.addEventListener("click", function (e) {
    var li = e.target && e.target.closest && e.target.closest("li.PatNav"); if (!li) return;
    [0, 150, 600, 1500].forEach(function (ms) { setTimeout(function () { meanFix(li); }, ms); });
  }, true);
  doc.addEventListener("DOMContentLoaded", function () {
    open(); chrome();
    var mt = 0;      /* eMD's page animates (loading spinners change style every frame): do the tidy-up at most 4 times a second, not on every single change, which froze phones */
    try { new MutationObserver(function () { if (mt) return; mt = setTimeout(function () { mt = 0; chrome(); tidy(); soon(); size(); }, 250); }).observe(doc.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style"] }); } catch (e) { /* no observer */ }
  });
  window.BDSLP = {
    create: create,
    info: info,
    tab: function (i) { var t = tabs()[i]; if (t) { t.el.click(); soon(); return true; } return false; },
    close: function () {   // close whatever a tool button opened on top of the launchpad (eMD dialogs) before another button is used
      $$(".modal.in .close,.modal.show .close,.modal.in [data-dismiss='modal'],.modal.show [data-dismiss='modal'],.ui-dialog-titlebar-close").forEach(function (b) { if (b.offsetParent !== null) b.click(); });
      try { if (window.jQuery) { window.jQuery(".modal.in,.modal.show").modal("hide"); window.jQuery(".ui-dialog-content:visible").dialog("close"); } } catch (e) { /* none open */ }
    },
    /* the same icon buttons eMD's Patients tab shows on every patient row: the page's own functions, called with the patient (dr = eMD's doctor reference, taken from eMD's list) */
    act: function (k, dr) {
      var fns = { claim: ["loadVisitinfo", [UNID, "patientsIndex", "", "3"]], queue: ["patientQueueGetDr", [UNID, dr || ""]], pay: ["PayWizzard", [UNID, "initialize", "patient"]], rec: ["QuickVoiceToText", [UNID]], ben: ["PatBenefitAll", [UNID]] }, f = fns[k];
      if (k === "popia") {      /* the red POPIA "!" in BDS (owner, 08/12/2026): open the POPIA tab and press eMD's own "Create Now", which opens the consent form to sign */
        var pt = tabs().filter(function (t) { return /popia/i.test(t.label); })[0]; if (!pt || !UNID) return false; pt.el.click(); soon();
        var tries = 0, go = function () { var b = $$("#PatBodyPOPIA button, #PatBodyPOPIA a.btn").filter(function (x) { return /create\s*now/i.test(x.textContent) && x.offsetParent !== null; })[0];
          if (b) { b.click(); soon(); } else if (++tries < 40) setTimeout(go, 250); };
        setTimeout(go, 300); return true;
      }
      if (!f || !UNID || typeof window[f[0]] !== "function" || (k === "queue" && !dr)) return false;
      try { window[f[0]].apply(window, f[1]); soon(); return true; } catch (e) { return false; }
    },
    tool: function (k) { var e = tool(k); if (e) { e.click(); soon(); return true; } return false; },
    open: function (u) { if (/^[0-9A-Fa-f]{32}$/.test(u)) try { window.LoadInclusivePatientMain("read", String(u).toUpperCase(), "initialize"); return true; } catch (e) { return false; } return false; }
  };
})();
