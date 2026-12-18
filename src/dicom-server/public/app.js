(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); }, qa = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var esc = function (s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); };
  var H = { "x-requested-with": "jz" };
  function api(method, path, body) {
    var o = { method: method, headers: Object.assign({}, H) };
    if (body !== undefined) { o.body = JSON.stringify(body); o.headers["content-type"] = "application/json"; }
    return fetch(path, o).then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok) throw new Error(j.error || ("Error " + r.status)); return j; }); });
  }
  var toastT; function toast(msg, err) { var t = $("toast"); t.textContent = msg; t.className = "toast" + (err ? " err" : ""); t.hidden = false; clearTimeout(toastT); toastT = setTimeout(function () { t.hidden = true; }, err ? 6000 : 3000); }
  function date(d) { return /^\d{8}$/.test(d || "") ? d.slice(6) + "/" + d.slice(4, 6) + "/" + d.slice(0, 4) : (d || ""); }
  function ago(ms) { var s = Math.max(0, (Date.now() - ms) / 1000); return s < 60 ? "just now" : s < 3600 ? Math.floor(s / 60) + " min ago" : s < 86400 ? Math.floor(s / 3600) + " h ago" : new Date(ms).toLocaleDateString("en-GB"); }
  function size(mb) { return mb >= 1024 ? (mb / 1024).toFixed(1) + " GB" : Math.round(mb) + " MB"; }
  function copy(text) { (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject()).then(function () { toast("Copied"); }, function () { toast(text); }); }
  function ask(html, buttons) { // small dialog: returns after a button; buttons: [{label, cls, run}]
    var d = $("dlg"); d.innerHTML = html + '<div class="acts" id="dlgActs"></div>';
    buttons.forEach(function (b) { var e = document.createElement("button"); e.className = "btn " + (b.cls || ""); e.textContent = b.label; e.onclick = function () { if (b.keep) { b.run && b.run(d); return; } d.close(); b.run && b.run(d); }; $("dlgActs").appendChild(e); });
    d.showModal();
  }

  // ---------- views ----------
  var view = "dash", status = null;
  function show(v) {
    view = v; qa("[data-view]").forEach(function (s) { s.hidden = s.getAttribute("data-view") !== v; });
    qa("#tabs .mb-btn").forEach(function (b) { b.setAttribute("aria-selected", String(b.getAttribute("data-v") === v)); });
    var g = document.querySelector("[data-settings]"); if (g) g.setAttribute("aria-pressed", String(v === "settings"));
    if (location.hash !== "#" + v) history.replaceState(null, "", "#" + v);
    ({ dash: loadDash, studies: function () { if (!studiesLoaded) loadStudies(true); }, frames: loadFrames, import: loadImport, export: loadExport, devices: loadDevices, sync: loadSync, bin: function () { loadBin(true); }, settings: loadSettings })[v]();
    window.scrollTo(0, 0);
  }
  qa("#tabs .mb-btn").forEach(function (b) { b.onclick = function () { show(b.getAttribute("data-v")); }; });
  var gear = document.querySelector("[data-settings]"); if (gear) gear.addEventListener("click", function () { show(view === "settings" ? "dash" : "settings"); });
  window.addEventListener("hashchange", function () { var v = location.hash.slice(1); if (v && v !== view && document.querySelector('[data-view="' + v + '"]')) show(v); });

  // ---------- overview ----------
  function loadDash() {
    return api("GET", "/api/status").then(function (s) {
      status = s; var st = s.stats || {}; $("down").hidden = s.orthanc.up; $("downWhy").textContent = s.orthanc.error || "";
      $("stats").innerHTML = [["Patients", st.CountPatients], ["Studies", st.CountStudies], ["Images", st.CountInstances], ["Used", st.TotalDiskSizeMB != null ? size(st.TotalDiskSizeMB) : "–"], ["Free space", s.disk ? s.disk.freeGB + " GB" : "–"]].map(function (x) { return '<div class="stat"><b>' + esc(x[1] == null ? "–" : x[1]) + "</b><span>" + x[0] + "</span></div>"; }).join("");
      var host = location.hostname;
      $("connect").innerHTML = [["Server address", host], ["Port", s.dicomPort], ["AE title", s.aet]].map(function (r) { return '<span class="k">' + r[0] + '</span><span class="v">' + esc(r[1]) + '</span><button class="btn small" data-copy="' + esc(r[1]) + '">Copy</button>'; }).join("");
      qa("[data-copy]").forEach(function (b) { b.onclick = function () { copy(b.getAttribute("data-copy")); }; }); qa(".aet").forEach(function (e) { e.textContent = s.aet; });
      $("watchPath").textContent = "Home / DICOM-Import"; $("expPath").textContent = "Home / DICOM-Export";
    }).catch(function () { $("down").hidden = false; $("downWhy").textContent = "The app itself is not answering."; });
  }
  function miniStudy(s) { return '<div class="card study" data-open="' + s.id + '"><img loading="lazy" src="/api/studies/' + s.id + '/thumb" alt="" onerror="this.outerHTML=\'<div class=ph>no preview</div>\'"><div><b>' + esc(s.patientName || "(no name)") + '</b><div class="sub2">' + esc(s.patientId) + " · " + date(s.date) + "</div>" + (s.description ? '<div class="sub2">' + esc(s.description) + "</div>" : "") + '<div class="chips">' + s.modalities.map(function (m) { return '<span class="chip">' + esc(m) + "</span>"; }).join("") + '<span class="chip">' + s.instances + " image" + (s.instances === 1 ? "" : "s") + "</span></div></div></div>"; }
  function bindOpen(root) { qa("[data-open]", root).forEach(function (e) { e.onclick = function (ev) { if (ev.target.closest(".sel")) return; openStudy(e.getAttribute("data-open")); }; }); }
  function loadRecent() { api("GET", "/api/recent").then(function (r) { $("recent").innerHTML = r.studies.length ? r.studies.map(miniStudy).join("") : '<span class="muted small">No images received yet. Send a test image from your imaging software, or use Import.</span>'; bindOpen($("recent")); }).catch(function () {}); }
  function loadActivity() { api("GET", "/api/log").then(function (r) { $("activity").innerHTML = r.events.length ? r.events.slice(0, 25).map(function (e) { return '<div class="item"><span class="chip">' + esc(e.kind) + '</span><span class="grow">' + esc(e.msg) + '</span><span class="muted small">' + ago(e.at) + "</span></div>"; }).join("") : "Nothing yet."; }).catch(function () {}); }

  // ---------- studies ----------
  var studiesLoaded = false, offset = 0, total = 0, sel = {}, selCount = 0, qT;
  function params() { var p = new URLSearchParams(); if ($("q").value.trim()) p.set("q", $("q").value.trim()); if ($("from").value) p.set("from", $("from").value.replace(/-/g, "")); if ($("to").value) p.set("to", $("to").value.replace(/-/g, "")); if ($("mod").value) p.set("modality", $("mod").value); return p; }
  function card(s) { return '<article class="card study" data-open="' + s.id + '"><label class="sel"><input type="checkbox" data-sel="' + s.id + '"' + (sel[s.id] ? " checked" : "") + ' aria-label="Select"></label><img loading="lazy" src="/api/studies/' + s.id + '/thumb" alt="" onerror="this.outerHTML=\'<div class=ph>no preview</div>\'"><div><b>' + esc(s.patientName || "(no name)") + '</b><div class="sub2">' + esc(s.patientId) + " · " + date(s.date) + "</div>" + (s.description ? '<div class="sub2">' + esc(s.description) + "</div>" : "") + '<div class="chips">' + s.modalities.map(function (m) { return '<span class="chip">' + esc(m) + "</span>"; }).join("") + '<span class="chip">' + s.instances + " image" + (s.instances === 1 ? "" : "s") + '</span><span class="chip">' + size(s.mb) + "</span></div></div></article>"; }
  function loadStudies(reset) {
    studiesLoaded = true; if (reset) { offset = 0; $("list").innerHTML = ""; }
    var p = params(); p.set("offset", offset); p.set("limit", 30);
    $("listNote").textContent = "Loading…";
    return api("GET", "/api/studies?" + p).then(function (r) {
      total = r.total; var html = r.studies.map(card).join(""); $("list").insertAdjacentHTML("beforeend", html); offset += r.studies.length; bindOpen($("list"));
      qa("[data-sel]", $("list")).forEach(function (c) { c.onchange = function () { if (c.checked) { sel[c.getAttribute("data-sel")] = 1; } else delete sel[c.getAttribute("data-sel")]; updBulk(); }; });
      $("more").hidden = offset >= total || !r.studies.length; $("listNote").textContent = total ? "Showing " + Math.min(offset, total) + " of " + total : "No studies found.";
    }).catch(function (e) { $("listNote").textContent = e.message; });
  }
  function updBulk() { selCount = Object.keys(sel).length; $("bulk").hidden = !selCount; $("bulkN").textContent = selCount + " selected"; }
  ["q", "from", "to", "mod"].forEach(function (id) { $(id).addEventListener("input", function () { clearTimeout(qT); qT = setTimeout(function () { loadStudies(true); }, 350); }); });
  $("more").onclick = function () { loadStudies(false); };
  $("bulkClr").onclick = function () { sel = {}; qa("[data-sel]").forEach(function (c) { c.checked = false; }); updBulk(); };
  $("bulkExp").onclick = function () { chooseLayout(Object.keys(sel)); };
  $("bulkSend").onclick = function () { sendDialog(Object.keys(sel)); };

  // ---------- one study ----------
  function openStudy(id) {
    api("GET", "/api/studies/" + id).then(function (d) {
      var s = d.study, sh = $("sheet");
      var cbct = d.series.some(function (x) { return x.instances.length > 60; });
      sh.innerHTML = '<h2>' + esc(s.patientName || "(no name)") + '</h2><div class="muted small">' + esc(s.patientId) + (s.birth ? " · born " + date(s.birth) : "") + " · " + date(s.date) + (s.description ? " · " + esc(s.description) : "") + '</div>' +
        '<div class="series">' + d.series.map(function (x, i) { return '<button data-ser="' + i + '"><img loading="lazy" src="/api/instances/' + x.instances[Math.floor(x.instances.length / 2)] + '/preview" alt="" onerror="this.style.visibility=\'hidden\'"><span>' + esc(x.modality) + " " + esc(x.number) + " " + esc(x.description) + "<br>" + x.instances.length + " image" + (x.instances.length === 1 ? "" : "s") + "</span></button>"; }).join("") + "</div>" +
        '<div class="acts">' + (d.frames ? '<button class="btn primary" data-a="frames">DS Viewer frames</button><button class="btn" data-a="view">View</button>' : '<button class="btn primary" data-a="view">View</button>') + '<a class="btn" target="_blank" rel="noopener" href="stone-webviewer/index.html?study=' + encodeURIComponent(s.uid) + '">Stone viewer</a>' + '<a class="btn" target="_blank" rel="noopener" href="ohif/viewer?StudyInstanceUIDs=' + encodeURIComponent(s.uid) + '">OHIF</a>' + (cbct ? '<a class="btn" target="_blank" rel="noopener" href="volview/index.html?names=[archive.zip]&urls=[../studies/' + s.id + '/archive]">3D (VolView)</a>' : "") + "</div>" +
        '<div class="acts"><a class="btn small" href="/api/studies/' + id + '/archive">Download zip</a><a class="btn small" href="/api/studies/' + id + '/media">Download CD (DICOMDIR)</a><button class="btn small" data-a="exp">Export to folder</button><button class="btn small" data-a="send">Send to device</button><button class="btn small" data-a="assign">Move to another patient</button><button class="btn small" data-a="anon">Anonymised copy</button><button class="btn small danger" data-a="del">Delete</button><button class="btn small" data-a="close">Close</button></div>';
      sh.showModal();
      var act = { view: function () { openViewer(d, 0); }, frames: function () { sh.close(); show("frames"); openFrames(d.frames); }, exp: function () { chooseLayout([id]); }, send: function () { sendDialog([id]); }, assign: function () { assignDialog(s); }, anon: function () { api("POST", "/api/studies/" + id + "/anonymize").then(function () { toast("Anonymised copy created"); loadDash(); }).catch(function (e) { toast(e.message, true); }); }, del: function () { confirmDelete(s); }, close: function () { sh.close(); } };
      qa("[data-a]", sh).forEach(function (b) { b.onclick = function () { act[b.getAttribute("data-a")](); }; });
      qa("[data-ser]", sh).forEach(function (b) { b.onclick = function () { openViewer(d, +b.getAttribute("data-ser")); }; });
    }).catch(function (e) { toast(e.message, true); });
  }
  function confirmDelete(s) {
    ask("<h2>Delete this study?</h2><p>" + esc(s.patientName) + " · " + date(s.date) + " · " + s.instances + " images will be removed from the server for good. Export it first if you may need it again.</p>", [{ label: "Delete", cls: "danger", run: function () { api("DELETE", "/api/studies/" + s.id).then(function () { $("sheet").close(); toast("Deleted"); delete sel[s.id]; updBulk(); loadStudies(true); }).catch(function (e) { toast(e.message, true); }); } }, { label: "Keep it" }]);
  }
  function assignDialog(s) {
    ask("<h2>Move to another patient</h2><p class=\"muted small\">Changes the patient number and name on every image of this study. Use it when images arrived under the wrong patient. The images get new internal IDs, so anything linked to the old ones must be fetched again.</p><label>Patient number<input id=\"aId\" value=\"" + esc(s.patientId) + "\"></label><label>Name (Surname Name)<input id=\"aName\" value=\"" + esc(s.patientName) + "\"></label>", [{ label: "Save", cls: "primary", run: function () { api("POST", "/api/studies/" + s.id + "/assign", { patientId: $("aId").value, patientName: $("aName").value }).then(function () { $("sheet").close(); toast("Moved"); loadStudies(true); }).catch(function (e) { toast(e.message, true); }); } }, { label: "Cancel" }]);
  }
  function chooseLayout(ids) {
    ask('<h2>Export ' + ids.length + " stud" + (ids.length === 1 ? "y" : "ies") + '</h2><label>Layout<select id="xl"><option value="flat">Plain .dcm files in one folder</option><option value="dicomdir">DICOMDIR + DICOM folder (patient CD)</option><option value="zip">One zip per study</option><option value="png">Pictures only (PNG)</option></select></label><p class="muted small">Saved in Home / DICOM-Export on the Umbrel.</p>', [{ label: "Export", cls: "primary", run: function () { api("POST", "/api/export", { studyIds: ids, layout: $("xl").value }).then(function () { toast("Export started"); try { $("sheet").close(); } catch (e) {} show("export"); }).catch(function (e) { toast(e.message, true); }); } }, { label: "Cancel" }]);
  }
  function sendDialog(ids) {
    api("GET", "/api/modalities").then(function (r) {
      if (!r.modalities.length) return ask("<h2>No devices yet</h2><p>Add the PC or machine under Devices first.</p>", [{ label: "Go to Devices", cls: "primary", run: function () { try { $("sheet").close(); } catch (e) {} show("devices"); } }, { label: "Cancel" }]);
      ask('<h2>Send ' + ids.length + " stud" + (ids.length === 1 ? "y" : "ies") + ' to a device</h2><label>Device<select id="sd">' + r.modalities.map(function (m) { return "<option>" + esc(m.name) + "</option>"; }).join("") + "</select></label>", [{ label: "Send", cls: "primary", run: function () { api("POST", "/api/modalities/" + encodeURIComponent($("sd").value) + "/send", { studyIds: ids }).then(function () { toast("Sending…"); }).catch(function (e) { toast(e.message, true); }); } }, { label: "Cancel" }]);
    });
  }

  // ---------- viewer ----------
  var V = { d: null, si: 0, ii: 0, z: 1, x: 0, y: 0, inv: false, flip: false, rot: 0, b: 100, c: 100, ruler: false, pts: [], sp: null, cols: 0 };
  function openViewer(d, si, ii) { V.d = d; V.fitted = false; $("vwSeries").innerHTML = d.series.map(function (s, i) { return '<option value="' + i + '">' + esc(s.modality + " " + s.number + " " + s.description) + " (" + s.instances.length + ")</option>"; }).join(""); try { $("sheet").close(); } catch (e) {} $("viewer").showModal(); setSeries(si, ii); }
  function setSeries(si, ii) { V.si = si; V.ii = ii || 0; $("vwSeries").value = si; var n = V.d.series[si].instances.length; $("vwSlice").max = Math.max(0, n - 1); $("vwSlice").value = V.ii; $("vwSlice").hidden = n < 2; resetView(); loadImage(); }
  function resetView() { V.z = 1; V.x = 0; V.y = 0; V.inv = false; V.flip = false; V.rot = 0; V.b = 100; V.c = 100; V.pts = []; $("vwB").value = 100; $("vwC").value = 100; applyT(); }
  function applyT() { var w = $("vwWrap"); w.style.transform = "translate(-50%,-50%) translate(" + V.x + "px," + V.y + "px) scale(" + V.z + ") rotate(" + V.rot + "deg) scaleX(" + (V.flip ? -1 : 1) + ")"; $("vwImg").style.filter = "invert(" + (V.inv ? 1 : 0) + ") brightness(" + V.b / 100 + ") contrast(" + V.c / 100 + ")"; $("vwRuler").classList.toggle("on", V.ruler); $("vwStage").style.cursor = V.ruler ? "crosshair" : "grab"; drawRuler(); }
  function fit() { var im = $("vwImg"), st = $("vwStage"); if (!im.naturalWidth) return; var r = V.rot % 180 ? [im.naturalHeight, im.naturalWidth] : [im.naturalWidth, im.naturalHeight]; V.z = Math.min(st.clientWidth / r[0], st.clientHeight / r[1], 4) * 0.98; V.x = 0; V.y = 0; applyT(); }
  function loadImage() {
    var s = V.d.series[V.si], id = s.instances[V.ii], im = $("vwImg"), it = s.items && s.items[V.ii]; $("vwPos").textContent = (V.ii + 1) + " / " + s.instances.length; V.pts = [];
    im.onload = function () { $("vwSvg").setAttribute("viewBox", "0 0 " + im.naturalWidth + " " + im.naturalHeight); if (!V.fitted || V.fitFor !== V.si || it) { fit(); V.fitted = true; V.fitFor = V.si; } else applyT(); };
    if (it) { V.sp = null; V.cols = 0; im.src = it.src; $("vwInfo").textContent = it.info; return; }
    im.src = "/api/instances/" + id + "/preview"; if (s.instances[V.ii + 1]) (new Image()).src = "/api/instances/" + s.instances[V.ii + 1] + "/preview";
    api("GET", "/api/instances/" + id + "/tags").then(function (t) { var ps = String(t.PixelSpacing || t.ImagerPixelSpacing || "").split("\\").map(Number); V.sp = ps[0] > 0 ? ps[0] : null; V.cols = +t.Columns || 0; $("vwInfo").textContent = [t.PatientName && String(t.PatientName).replace(/\^/g, " "), t.PatientID, t.StudyDate && date(t.StudyDate), (t.Modality || "") + (t.BodyPartExamined ? " · " + t.BodyPartExamined : ""), t.Columns && t.Rows ? t.Columns + " × " + t.Rows : "", V.sp ? V.sp + " mm/pixel" : "no scale in this image"].filter(Boolean).join("\n"); drawRuler(); }).catch(function () {});
  }
  function drawRuler() {
    var svg = $("vwSvg"), im = $("vwImg"); if (!im.naturalWidth) return; var sw = 3 / V.z, h = "";
    V.pts.forEach(function (p) { h += '<circle cx="' + p[0] + '" cy="' + p[1] + '" r="' + 5 / V.z + '" fill="#ffd54a"/>'; });
    if (V.pts.length === 2) { var a = V.pts[0], b = V.pts[1], px = Math.hypot(b[0] - a[0], b[1] - a[1]), scale = V.sp && V.cols ? V.sp * (V.cols / im.naturalWidth) : null, txt = scale ? (px * scale).toFixed(1) + " mm" : Math.round(px) + " px (no scale)"; h += '<line x1="' + a[0] + '" y1="' + a[1] + '" x2="' + b[0] + '" y2="' + b[1] + '" stroke="#ffd54a" stroke-width="' + sw + '"/><text x="' + (a[0] + b[0]) / 2 + '" y="' + ((a[1] + b[1]) / 2 - 8 / V.z) + '" font-size="' + 16 / V.z + '" fill="#ffd54a" stroke="#000" stroke-width="' + 0.6 / V.z + '" text-anchor="middle">' + txt + "</text>"; }
    svg.innerHTML = h;
  }
  $("vwSeries").onchange = function () { setSeries(+this.value); };
  $("vwClose").onclick = function () { $("viewer").close(); V.fitted = false; };
  $("vwSlice").oninput = function () { V.ii = +this.value; loadImage(); };
  function step(n) { var len = V.d.series[V.si].instances.length, i = Math.max(0, Math.min(len - 1, V.ii + n)); if (i !== V.ii) { V.ii = i; $("vwSlice").value = i; loadImage(); } }
  qa(".vw-tools [data-t]").forEach(function (b) { b.onclick = function () { var t = b.getAttribute("data-t"); if (t === "in") V.z *= 1.25; else if (t === "out") V.z /= 1.25; else if (t === "fit") fit(); else if (t === "inv") V.inv = !V.inv; else if (t === "flip") V.flip = !V.flip; else if (t === "rot") V.rot = (V.rot + 90) % 360; else if (t === "ruler") { V.ruler = !V.ruler; V.pts = []; } else if (t === "reset") { resetView(); fit(); return; } applyT(); }; });
  $("vwB").oninput = function () { V.b = +this.value; applyT(); }; $("vwC").oninput = function () { V.c = +this.value; applyT(); };
  var drag = null, st = $("vwStage");
  st.addEventListener("pointerdown", function (e) { if (V.ruler) return; drag = { x: e.clientX - V.x, y: e.clientY - V.y }; st.setPointerCapture(e.pointerId); });
  st.addEventListener("pointermove", function (e) { if (!drag) return; V.x = e.clientX - drag.x; V.y = e.clientY - drag.y; applyT(); });
  st.addEventListener("pointerup", function () { drag = null; });
  st.addEventListener("wheel", function (e) { e.preventDefault(); var n = V.d.series[V.si].instances.length; if (n > 1 && !e.ctrlKey) step(e.deltaY > 0 ? 1 : -1); else { V.z *= e.deltaY < 0 ? 1.1 : 1 / 1.1; applyT(); } }, { passive: false });
  $("vwWrap").addEventListener("click", function (e) { if (!V.ruler) return; var im = $("vwImg"), r = im.getBoundingClientRect(); var k = im.naturalWidth / im.offsetWidth; var x = e.offsetX * k, y = e.offsetY * k; if (e.target !== im) return; if (V.pts.length >= 2) V.pts = []; V.pts.push([x, y]); drawRuler(); });
  document.addEventListener("keydown", function (e) { if (!$("viewer").open) return; if (e.key === "ArrowRight" || e.key === "ArrowDown") step(1); else if (e.key === "ArrowLeft" || e.key === "ArrowUp") step(-1); else if (e.key === "i") { V.inv = !V.inv; applyT(); } });

  // ---------- DS Viewer frames ----------
  // Positions measured in DS Viewer 3.31 itself (image area 1637 x 811). Entry n is the frame of the image saved at place n, which is not the reading order.
  var LAY = {
    18: ["18 pictures", [[543,176,149,198],[743,176,149,198],[943,176,149,198],[543,436,149,198],[743,436,149,198],[943,436,149,198],[54,100,193,170],[298,100,193,170],[1144,100,193,170],[1388,100,193,170],[54,540,193,170],[298,540,193,170],[1144,540,193,170],[1388,540,193,170],[54,320,193,170],[298,320,193,170],[1144,320,193,170],[1388,320,193,170]]],
    15: ["15 pictures", [[408,262,247,286],[694,262,247,286],[980,262,247,286],[733,15,170,209],[733,587,170,203],[161,301,170,209],[1305,301,171,209],[161,15,170,209],[447,15,170,209],[161,587,170,203],[447,587,170,203],[1019,15,170,209],[1305,15,171,209],[1019,587,170,203],[1305,587,171,203]]],
    4: ["2 x 2", [[318,30,449,337],[869,30,450,337],[318,443,449,338],[869,443,450,338]]],
    2: ["1 x 2", [[204,194,563,423],[869,194,564,423]]],
    20: ["4 x 5", [[161,15,222,166],[434,15,222,166],[707,15,222,166],[980,15,222,166],[1253,15,223,166],[161,219,222,167],[434,219,222,167],[707,219,222,167],[980,219,222,167],[1253,219,223,167],[161,424,222,167],[434,424,222,167],[707,424,222,167],[980,424,222,167],[1253,424,223,167],[161,629,222,161],[434,629,222,161],[707,629,222,161],[980,629,222,161],[1253,629,223,161]]],
    5: ["4 + 1", [[295,20,1047,578],[295,618,223,172],[569,618,223,172],[843,618,223,172],[1117,618,223,172]]],
    7: ["Edo-FMX", [[102,341,205,205],[409,341,205,205],[1023,341,205,205],[1330,341,205,205],[716,156,205,236],[716,494,205,236]]],
    6: ["4-BWW", [[102,341,205,205],[409,341,205,205],[1023,341,205,205],[1330,341,205,205]]]
  };
  var D = { uid: "", s: null, key: "", sel: -1, list: "", t: 0 };
  var one = [[294, 20, 1049, 770]], dsDate = function (s) { s = String(s || ""); return day(s) + (s.length > 15 ? " " + s.slice(11, 16) : ""); }, MODE = { 1: "X-ray", 2: "Camera photo" };
  function layName(n, d) { return LAY[n] ? LAY[n][0] : String(d || "").replace(/^[\s+]+$/, "") || "1 picture"; }
  function loadFrames() { loadPeople(); if (D.uid) refreshFrames(); }
  function loadPeople() {
    var q = $("dvQ").value.trim();
    return api("GET", "/api/sync/patients?q=" + encodeURIComponent(q)).then(function (r) {
      if (q !== $("dvQ").value.trim()) return; var key = JSON.stringify(r); if (key === D.list) return; D.list = key;
      $("dvList").innerHTML = r.items.map(function (p) { return '<div class="dv-p"><div class="dv-h"><div class="grow"><b>' + esc([p.last, p.first].filter(Boolean).join(", ") || "(no name)") + "</b>" + (p.archived ? ' <span class="chip">archived</span>' : "") + '<div class="muted small">' + esc(p.number) + '</div></div><button type="button" class="dv-e" data-pa="' + p.uid + '" aria-label="Edit ' + esc([p.first, p.last].filter(Boolean).join(" ") || "patient") + '">Edit</button></div>' + (p.studies.map(function (s) { return '<button type="button" data-fr="' + s.uid + '"><span>' + esc(dsDate(s.date)) + '</span><span class="muted">' + esc(layName(s.layout, s.description)) + " · " + s.images + "</span></button>"; }).join("") || '<div class="muted small">No studies</div>') + "</div>"; }).join("") + (r.total > r.items.length ? '<p class="muted small">' + r.total + " patients. Search to see others.</p>" : "") || '<p class="muted small">' + (q ? "Nobody found." : "No patients yet. Link a practice PC under PC Sync, and its DS Viewer patients appear here.") + "</p>";
      qa("[data-fr]", $("dvList")).forEach(function (b) { b.onclick = function () { leaveAdjust(function () { openFrames(b.getAttribute("data-fr")); }); }; }); qa("[data-pa]", $("dvList")).forEach(function (b) { b.onclick = function () { leaveAdjust(function () { editPatient(b.getAttribute("data-pa")); }); }; }); mark();
    }).catch(function (e) { D.list = ""; $("dvList").textContent = e.message; });
  }
  function mark() { qa("[data-fr]", $("dvList")).forEach(function (b) { b.setAttribute("aria-current", String(b.getAttribute("data-fr") === D.uid)); }); }
  function openFrames(uid) { D.uid = uid; D.key = ""; D.sel = -1; $("dv").classList.add("has"); mark(); return refreshFrames(); }
  function refreshFrames() {
    var uid = D.uid; if (A.on) return Promise.resolve(); return api("GET", "/api/sync/frames/" + uid).then(function (s) { if (uid !== D.uid || A.on) return; var key = JSON.stringify(s); if (key === D.key) return; D.key = key; D.s = s; drawFrames(); })
      .catch(function (e) { if (uid !== D.uid) return; D.key = ""; $("dvHint").hidden = false; $("dvOpen").hidden = true; $("dvHint").textContent = e.message === "no such study" ? "This study was deleted in DS Viewer." : e.message; });
  }
  function drawFrames() {
    var s = D.s, p = s.patient, box = (LAY[s.layout] || [0, one])[1], g = 16, x0 = 1e9, y0 = 1e9, x1 = 0, y1 = 0; $("dvHint").hidden = true; $("dvOpen").hidden = false;
    box.forEach(function (b) { x0 = Math.min(x0, b[0]); y0 = Math.min(y0, b[1]); x1 = Math.max(x1, b[0] + b[2]); y1 = Math.max(y1, b[1] + b[3]); }); x0 -= g; y0 -= g; var w = x1 + g - x0, h = y1 + g - y0;   // only the empty edge is left out
    $("dvName").textContent = [p.last, p.first].filter(Boolean).join(", ") || "(no name)"; $("dvSub").textContent = [p.number, dsDate(s.date), layName(s.layout, s.description), s.comment].filter(Boolean).join(" · ") + (p.archived ? " · archived" : "");
    var st = $("dvStage"); st.style.setProperty("--ar", w / h); var by = {}; s.images.forEach(function (i) { if (i.pos >= 0) by[i.pos] = i; });
    st.innerHTML = box.map(function (b, n) {
      var i = by[n], pos = "left:" + (b[0] - x0) / w * 100 + "%;top:" + (b[1] - y0) / h * 100 + "%;width:" + b[2] / w * 100 + "%;height:" + b[3] / h * 100 + "%", no = '<span class="no">' + (n + 1) + "</span>";
      if (!i) return '<button type="button" class="fr dv-add" data-add="' + n + '" style="' + pos + '" aria-label="Add a photo to frame ' + (n + 1) + '"><span>+</span>' + no + "</button>";
      var what = i.kind === "picture" ? (i.here ? '<img alt="" draggable="false" src="' + src(i) + '">' : '<span class="say">' + (p.archived === 3 ? "in the archive file" : "not here yet") + "</span>") : '<span class="say">' + (i.kind === "video" ? "Video" : "Other file") + ": open in DS Viewer</span>";
      return '<button type="button" class="fr full" data-n="' + n + '" style="' + pos + '" aria-label="Image in frame ' + (n + 1) + '">' + what + no + (i.ops ? '<span class="ed">' + (i.ops.flip ? "Edited, mirrored" : "Edited") + "</span>" : "") + "</button>";
    }).join("");
    qa("img", st).forEach(function (i) { i.onerror = function () { i.replaceWith(Object.assign(document.createElement("span"), { className: "say", textContent: "cannot be shown" })); }; });
    qa("[data-n]", st).forEach(function (b) { b.onclick = function () { var n = +b.getAttribute("data-n"); if (A.on) return choose(n); if (D.sel === n) return enlarge(n); pick(n); }; }); qa("[data-add]", st).forEach(function (b) { b.onclick = function () { if (A.on) return; addTo = +b.getAttribute("data-add"); $("dvFile").click(); }; });
    pick(by[D.sel] ? D.sel : -1);
  }
  function src(i) { return "/api/sync/image/" + i.uid + "?v=" + i.file; }
  function at(n) { return D.s.images.filter(function (i) { return i.pos === n; })[0]; }
  function pick(n) {
    D.sel = n; qa("[data-n]", $("dvStage")).forEach(function (b) { b.setAttribute("aria-pressed", String(+b.getAttribute("data-n") === n)); }); var i = n < 0 ? null : at(n), on = {}; if (i) i.teeth.forEach(function (t) { on[t] = 1; });
    var row = function (a, b) { var h = ""; for (var t = a; a < b ? t <= b : t >= b; t += a < b ? 1 : -1) h += '<span class="' + (on[t] ? "on" : "") + '">' + t + "</span>"; return h; }, over = D.s.images.filter(function (x) { return x.pos < 0; }).length;
    $("dvInfo").innerHTML = '<div class="dv-teeth" role="img" aria-label="' + esc(i && i.teeth.length ? "Marked teeth " + i.teeth.join(", ") : "No teeth marked") + '"><i>R</i><div>' + row(1, 16) + row(32, 17) + "</div><i>L</i></div>" +
      '<div class="grow small">' + (i ? "<b>Frame " + (n + 1) + "</b> · " + esc(MODE[i.mode] || "Imported image") + " · " + esc(dsDate(i.date)) + (i.ops ? '<div class="warn-t">' + esc(opsText(i.ops)) + "</div>" : "") + (i.comment ? "<div>" + esc(i.comment) + "</div>" : "") + (i.voice ? '<div class="muted">Has a voice note. Listen to it in DS Viewer.</div>' : "") : '<span class="muted">Tap an image for its details, tap it again to enlarge it. Tap an empty frame to add a photo.</span>') + (over ? '<div class="warn-t">' + over + (over === 1 ? " image does" : " images do") + " not fit in this layout. DS Viewer Sync moves such images to an extra study.</div>" : "") + "</div>" + (i ? '<button class="btn small" id="dvEdit">Edit</button>' : "") + (i && i.kind === "picture" && i.here ? '<button class="btn small primary" id="dvZoom">Enlarge</button>' : "");
    if ($("dvEdit")) $("dvEdit").onclick = function () { editImage(i); };
    if ($("dvZoom")) $("dvZoom").onclick = function () { enlarge(n); };
  }
  function enlarge(n) {
    var s = D.s, l = s.images.filter(function (i) { return i.pos >= 0 && i.kind === "picture" && i.here; }), k = l.indexOf(at(n)); if (k < 0) return; var p = s.patient, name = [p.first, p.last].filter(Boolean).join(" ");
    openViewer({ series: [{ modality: layName(s.layout, s.description), number: "", description: dsDate(s.date), instances: l.map(function (i) { return i.uid; }), items: l.map(function (i) { return { src: src(i), info: [name, p.number, "Frame " + (i.pos + 1) + " · " + (MODE[i.mode] || "Imported image") + " · " + dsDate(i.date), i.ops ? opsText(i.ops) : "", i.teeth.length ? "Teeth " + i.teeth.join(", ") : "", i.comment].filter(Boolean).join("\n") }; }) }] }, 0, k);
  }
  function full(on) { $("dvMain").classList.toggle("fs", on); document.documentElement.classList.toggle("dv-lock", on); $("dvFull").setAttribute("aria-pressed", String(on)); $("dvFull").textContent = on ? "Leave full screen" : "Full screen"; }
  $("dvFull").onclick = function () { full(!$("dvMain").classList.contains("fs")); };
  $("dvBig").onclick = function () { var on = $("dvStage").classList.toggle("big"); this.setAttribute("aria-pressed", String(on)); this.textContent = on ? "Fit" : "Larger"; };
  $("dvBack").onclick = function () { leaveAdjust(function () { full(false); $("dv").classList.remove("has"); }); };

  // ---------- editing on the DS Viewer page ----------
  var stampNow = function () { var d = new Date(), z = function (n) { return String(n).padStart(2, "0"); }; return d.getFullYear() + "-" + z(d.getMonth() + 1) + "-" + z(d.getDate()) + " " + z(d.getHours()) + ":" + z(d.getMinutes()) + ":" + z(d.getSeconds()); };
  function again() { D.key = ""; D.list = ""; loadPeople(); if (D.uid) return refreshFrames(); }
  // the window stays open with what was typed when something is wrong
  function saving(promise, dlg, done) { promise.then(function (r) { dlg.close(); if (done) done(r); again(); }, function (e) { toast(e.message, true); }); }
  function put(uid, fields, old) { return api("PUT", "/api/sync/record/" + uid, { fields: fields, old: old }); }
  function patientForm(p) { return '<div class="row2"><label>First name<input id="paF" maxlength="60" autocomplete="off" value="' + esc(p.first) + '"></label><label>Last name<input id="paL" maxlength="60" autocomplete="off" value="' + esc(p.last) + '"></label></div><label>Patient number<input id="paN" maxlength="60" autocomplete="off" value="' + esc(p.number) + '"></label><label>Comment<textarea id="paC" rows="3" maxlength="2000">' + esc(p.comment) + "</textarea></label>"; }
  function toBin(what, uids, after) { ask("<h2>Delete " + esc(what) + '?</h2><p class="small">It disappears from DS Viewer on every PC and goes to the recycle bin on this server. You can put it back there at any time.</p>', [{ label: "Delete", cls: "danger", run: function () { api("POST", "/api/sync/delete", { uids: uids }).then(function () { toast("Moved to the recycle bin"); if (after) after(); again(); }, function (e) { toast(e.message, true); }); } }, { label: "Cancel" }]); }
  $("dvNew").onclick = function () { leaveAdjust(function () {
    ask("<h2>New patient</h2>" + patientForm({ first: "", last: "", number: "", comment: "" }), [{ label: "Add", cls: "primary", keep: true, run: function (d) { saving(api("POST", "/api/sync/patients", { first: $("paF").value, last: $("paL").value, number: $("paN").value, comment: $("paC").value, at: stampNow() }), d, function (r) { toast("Patient added"); newStudy(r.uid); }); } }, { label: "Cancel" }]);
  }); };
  function editPatient(uid) {
    api("GET", "/api/sync/patient/" + uid).then(function (p) {
      var name = [p.first, p.last].filter(Boolean).join(" ") || p.number || "this patient";
      ask("<h2>Edit patient</h2>" + patientForm(p), [{ label: "Save", cls: "primary", keep: true, run: function (d) { saving(put(uid, { FirstName: $("paF").value, LastName: $("paL").value, PatientNo: $("paN").value, PComments: $("paC").value }, { FirstName: p.first, LastName: p.last, PatientNo: p.number, PComments: p.comment }), d, function () { toast("Saved"); }); } },
        { label: "New study", run: function () { newStudy(uid); } }, { label: "Delete patient", cls: "danger", run: function () { toBin(name + " with " + p.studies.length + (p.studies.length === 1 ? " study" : " studies"), [uid], function () { if (D.s && D.s.patient.uid === uid) closeStudy(); }); } }, { label: "Cancel" }]);
    }, function (e) { toast(e.message, true); });
  }
  function closeStudy() { D.uid = ""; D.s = null; D.key = ""; $("dvOpen").hidden = true; $("dvHint").hidden = false; $("dvHint").textContent = "Choose a study to see its images in the DS Viewer frames."; $("dv").classList.remove("has"); }
  function newStudy(patient) {
    var pic = function (b) { return '<svg viewBox="0 0 1637 811" aria-hidden="true">' + b.map(function (r) { return '<rect x="' + r[0] + '" y="' + r[1] + '" width="' + r[2] + '" height="' + r[3] + '" fill="#808080"/>'; }).join("") + "</svg>"; }, order = [18, 15, 20, 7, 6, 5, 4, 2];
    ask('<h2>New study</h2><div class="lay">' + order.map(function (n, k) { return '<label><input type="radio" name="lay" value="' + n + '"' + (k ? "" : " checked") + ">" + pic(LAY[n][1]) + "<span>" + esc(LAY[n][0]) + "</span></label>"; }).join("") + '<label><input type="radio" name="lay" value="1">' + pic(one) + '<span>1 picture</span></label></div><label>Comment<input id="stC" maxlength="2000" autocomplete="off"></label>', [{ label: "Add", cls: "primary", keep: true, run: function (d) { saving(api("POST", "/api/sync/studies", { patient: patient, layout: +d.querySelector("[name=lay]:checked").value, comment: $("stC").value, at: stampNow() }), d, function (r) { toast("Study added. Tap a frame to add a photo."); openFrames(r.uid); }); } }, { label: "Cancel" }]);
  }
  $("dvStudy").onclick = function () { leaveAdjust(function () {
    var s = D.s, sec = String(s.date).slice(16) || ":00"; if (!s) return;
    ask('<h2>Edit study</h2><label>Date and time<input id="stD" type="datetime-local" value="' + esc(String(s.date).slice(0, 16).replace(" ", "T")) + '"></label><label>Comment<textarea id="stC" rows="3" maxlength="2000">' + esc(s.comment) + "</textarea></label>", [{ label: "Save", cls: "primary", keep: true, run: function (d) { var f = { SComments: $("stC").value }, o = { SComments: s.comment }, v = $("stD").value; if (v && v !== String(s.date).slice(0, 16).replace(" ", "T")) { f.StudyDate = v.slice(0, 16).replace("T", " ") + sec; o.StudyDate = s.date; } saving(put(s.uid, f, o), d, function () { toast("Saved"); }); } },
      { label: "New study", run: function () { newStudy(s.patient.uid); } }, { label: "Delete study", cls: "danger", run: function () { toBin("this study with " + s.images.length + (s.images.length === 1 ? " image" : " images"), [s.uid], closeStudy); } }, { label: "Cancel" }]);
  }); };
  function editImage(i) {
    var on = {}, was = "0" + Array.from({ length: 32 }, function (x, k) { return i.teeth.indexOf(k + 1) >= 0 ? 1 : 0; }).join(""); i.teeth.forEach(function (t) { on[t] = 1; }); var T = []; for (var t = 1; t <= 16; t++) T.push(t); for (t = 32; t >= 17; t--) T.push(t);
    var n = (LAY[D.s.layout] || [0, one])[1].length, opts = ""; for (var k = 0; k < n; k++) opts += '<option value="' + k + '"' + (k === i.pos ? " selected" : "") + ">Frame " + (k + 1) + (at(k) && k !== i.pos ? " (change places)" : "") + "</option>";
    ask("<h2>Edit image</h2><label>Comment<textarea id=\"imC\" rows=\"3\" maxlength=\"2000\">" + esc(i.comment) + '</textarea></label><p class="small" style="margin:10px 0 0">Marked teeth</p><div class="teeth">' + T.map(function (t) { return '<button type="button" data-th="' + t + '" aria-pressed="' + !!on[t] + '">' + t + "</button>"; }).join("") + "</div>" + (i.pos >= 0 ? '<label>Place<select id="imP">' + opts + "</select></label>" : ""), [{ label: "Save", cls: "primary", keep: true, run: function (d) {
      var f = {}, o = {}, now = "0" + Array.from({ length: 32 }, function (x, k) { return on[k + 1] ? 1 : 0; }).join(""), to = $("imP") ? +$("imP").value : i.pos; if ($("imC").value !== i.comment) { f.IComments = $("imC").value; o.IComments = i.comment; } if (now !== was) f.TLocation = now;
      saving((Object.keys(f).length ? put(i.uid, f, o) : Promise.resolve()).then(function () { if (to !== i.pos) return api("POST", "/api/sync/image/" + i.uid + "/move", { to: to }).then(function () { D.sel = to; }); }), d, function () { toast("Saved"); });
    } }, { label: "Delete image", cls: "danger", run: function () { toBin("this image", [i.uid]); } }, { label: "Cancel" }]);
    qa("[data-th]", $("dlg")).forEach(function (b) { b.onclick = function () { var t = b.getAttribute("data-th"); if (on[t]) delete on[t]; else on[t] = 1; b.setAttribute("aria-pressed", String(!!on[t])); }; });
  }

  // ---- adding photos: the first goes to the chosen frame, the others to the next empty ones
  var addTo = 0, BIG = 4000;
  function loadPic(url) { return new Promise(function (ok, no) { var i = new Image(); i.onload = function () { ok(i); }; i.onerror = function () { no(new Error("This picture cannot be opened here.")); }; i.src = url; }); }
  function toJpeg(c) { return new Promise(function (ok, no) { c.toBlob(function (b) { if (b && b.type === "image/jpeg") ok(b); else no(new Error("The picture could not be made.")); }, "image/jpeg", 0.95); }); }
  function photo(file) { // straightened (phones note the turn in the file), without the place where it was taken, and never larger than DS Viewer can handle
    var u = URL.createObjectURL(file); return loadPic(u).then(function (im) { var k = Math.min(1, BIG / Math.max(im.naturalWidth, im.naturalHeight)), c = document.createElement("canvas"); c.width = Math.round(im.naturalWidth * k); c.height = Math.round(im.naturalHeight * k); var x = c.getContext("2d"); x.fillStyle = "#fff"; x.fillRect(0, 0, c.width, c.height); x.drawImage(im, 0, 0, c.width, c.height); return toJpeg(c); }).finally(function () { URL.revokeObjectURL(u); });
  }
  $("dvFile").onchange = function () {
    var files = Array.prototype.slice.call(this.files), n = (LAY[D.s.layout] || [0, one])[1].length, free = [], study = D.s.uid, good = 0, bad = []; this.value = ""; if (!files.length) return; for (var k = 0; k < n; k++) { var p = (addTo + k) % n; if (!at(p)) free.push(p); }
    toast(files.length === 1 ? "Adding the photo…" : "Adding " + files.length + " photos…");
    files.reduce(function (q, f) { return q.then(function () { if (!free.length) { bad.push("No empty frame left for " + f.name); return; } var pos = free[0]; return photo(f).then(function (b) { return fetch("/api/sync/images?study=" + study + "&pos=" + pos + "&at=" + encodeURIComponent(stampNow()), { method: "POST", headers: Object.assign({ "content-type": "image/jpeg" }, H), body: b }); }).then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok) throw new Error(j.error || "Error " + r.status); free.shift(); good++; }); }).catch(function (e) { bad.push(f.name + ": " + e.message); }); }); }, Promise.resolve())
      .then(function () { if (bad.length) toast((good ? good + " added. " : "") + bad[0] + (bad.length > 1 ? " (and " + (bad.length - 1) + " more)" : ""), true); else toast(good === 1 ? "Photo added" : good + " photos added"); again(); });
  };

  // ---- adjusting one or more pictures. Everything is always worked out from the original, so nothing gets worse by doing it again.
  var A = { on: false, sel: {}, ops: {}, pics: {}, busy: false }, PLAIN = { rot: 0, flip: false, inv: false, b: 100, c: 100, s: 0, g: 100 };
  function opsText(o) { var l = []; if (o.rot) l.push(["", "turned right", "upside down", "turned left"][o.rot]); if (o.flip) l.push("mirrored"); if (o.inv) l.push("inverted"); if (o.b !== 100) l.push("brightness " + o.b + " %"); if (o.c !== 100) l.push("contrast " + o.c + " %"); if (o.g !== 100) l.push("midtones " + o.g + " %"); if (o.s) l.push("sharpness " + o.s + " %"); return "Edited: " + l.join(", "); }
  function sameOps(a, b) { a = a || PLAIN; b = b || PLAIN; return Object.keys(PLAIN).every(function (k) { return a[k] === b[k]; }); }
  // the picture with everything done to it, at most `max` pixels wide or high
  function paint(im, o, max) {
    var k = Math.min(1, max / Math.max(im.naturalWidth, im.naturalHeight)), w = Math.max(1, Math.round(im.naturalWidth * k)), h = Math.max(1, Math.round(im.naturalHeight * k)), c = document.createElement("canvas"), odd = o.rot % 2; c.width = odd ? h : w; c.height = odd ? w : h;
    var x = c.getContext("2d", { willReadFrequently: true }); x.translate(c.width / 2, c.height / 2); x.rotate(o.rot * Math.PI / 2); x.scale(o.flip ? -1 : 1, 1); x.drawImage(im, -w / 2, -h / 2, w, h); x.setTransform(1, 0, 0, 1, 0, 0);
    if (!o.inv && o.b === 100 && o.c === 100 && o.g === 100 && !o.s) return c; var d = x.getImageData(0, 0, c.width, c.height), a = d.data, t = new Uint8ClampedArray(256), i, n = a.length;
    for (i = 0; i < 256; i++) { var v = o.inv ? 255 - i : i; v = 255 * Math.pow(v / 255, 100 / o.g) * o.b / 100; t[i] = (v - 128) * o.c / 100 + 128; }
    for (i = 0; i < n; i += 4) { a[i] = t[a[i]]; a[i + 1] = t[a[i + 1]]; a[i + 2] = t[a[i + 2]]; }
    if (o.s) sharpen(a, c.width, c.height, o.s / 100 * 2.2, Math.max(1, Math.round(Math.max(c.width, c.height) / 900))); x.putImageData(d, 0, 0); return c;
  }
  // strengthens the difference with the surroundings (r pixels each way), separately for each colour
  function sharpen(a, W, Ht, amount, r) {
    var s = new Uint8ClampedArray(a), row = new Float32Array(W * Ht), win = 2 * r + 1; for (var ch = 0; ch < 3; ch++) {
      for (var y = 0; y < Ht; y++) { var sum = 0, o = y * W; for (var q = -r; q <= r; q++) sum += s[(o + Math.min(W - 1, Math.max(0, q))) * 4 + ch]; for (var x = 0; x < W; x++) { row[o + x] = sum / win; sum += s[(o + Math.min(W - 1, x + r + 1)) * 4 + ch] - s[(o + Math.max(0, x - r)) * 4 + ch]; } }
      for (x = 0; x < W; x++) { sum = 0; for (q = -r; q <= r; q++) sum += row[Math.min(Ht - 1, Math.max(0, q)) * W + x]; for (y = 0; y < Ht; y++) { var p = (y * W + x) * 4 + ch, v = s[p]; a[p] = v + amount * (v - sum / win); sum += row[Math.min(Ht - 1, y + r + 1) * W + x] - row[Math.max(0, y - r) * W + x]; } }
    }
  }
  function can(i) { return i && i.pos >= 0 && i.kind === "picture" && i.here; }
  function byUid(u) { return D.s.images.filter(function (i) { return i.uid === u; })[0]; }
  function changed() { return Object.keys(A.ops).filter(function (u) { var i = byUid(u); return i && !sameOps(A.ops[u], i.ops); }); }
  function original(i) { return A.pics[i.uid] || (A.pics[i.uid] = loadPic("/api/sync/image/" + i.uid + "?original=1&v=" + i.file)); }
  var due = {}, asked = false; function redraw(u) { due[u] = 1; if (asked) return; asked = true; requestAnimationFrame(function () { asked = false; var l = Object.keys(due); due = {}; l.forEach(function (u) { var i = byUid(u); original(i).then(function (im) { if (!A.on || !byUid(u)) return; var b = $("dvStage").querySelector('[data-n="' + i.pos + '"]'), old = b && b.querySelector("img,canvas,.say"), o = A.ops[u] || i.ops || PLAIN; if (old) old.replaceWith(paint(im, o, Math.min(900, Math.max(b.clientWidth, b.clientHeight) * (window.devicePixelRatio || 1)))); }, function (e) { toast(e.message, true); }); }); }); }
  function chosen() { return Object.keys(A.sel); }
  function showAdjust() {
    var l = chosen(), last = l.length && (A.ops[l[l.length - 1]] || byUid(l[l.length - 1]).ops) || PLAIN, n = changed().length; $("adN").textContent = l.length ? l.length + (l.length === 1 ? " image selected" : " images selected") : "Tap the images to change"; qa("[data-ad],[data-sl]", $("dvTools")).forEach(function (b) { b.disabled = !l.length || A.busy; }); $("adDel").disabled = !l.length || A.busy; $("adYes").disabled = !n || A.busy; $("adNo").disabled = $("adAll").disabled = $("adNone").disabled = A.busy; $("adYes").textContent = n ? "Save " + n + (n === 1 ? " image" : " images") : "Save";
    qa("[data-sl]", $("dvTools")).forEach(function (s) { var k = s.getAttribute("data-sl"); s.value = last[k]; s.parentNode.querySelector("output").textContent = last[k] + " %"; }); qa("[data-n]", $("dvStage")).forEach(function (b) { var i = at(+b.getAttribute("data-n")); b.setAttribute("aria-pressed", String(!!A.sel[i.uid])); });
  }
  function choose(n) { var i = at(n); if (A.busy) return; if (!can(i) || !/jpg/.test(i.ext)) return toast("This one cannot be adjusted here", true); if (A.sel[i.uid]) delete A.sel[i.uid]; else A.sel[i.uid] = 1; showAdjust(); }
  function setAdjust(on) { var n = D.sel; A.on = on; A.sel = {}; A.ops = {}; A.pics = {}; A.busy = false; $("dvTools").hidden = !on; $("dvInfo").hidden = on; $("dvStage").classList.toggle("adj", on); $("dvAdj").setAttribute("aria-pressed", String(on)); $("adSay").textContent = ""; if (on) { var i = n >= 0 && at(n); if (can(i) && /jpg/.test(i.ext)) A.sel[i.uid] = 1; showAdjust(); } else again(); }
  // nothing that was changed but not saved is lost without asking
  function leaveAdjust(go) { if (!A.on) return go(); if (A.busy) return toast("One moment, the images are being saved", true); if (!changed().length) { setAdjust(false); return go(); } ask("<h2>Leave without saving?</h2><p class=\"small\">The changes to " + changed().length + " image(s) are not saved yet.</p>", [{ label: "Keep editing", cls: "primary" }, { label: "Leave", run: function () { setAdjust(false); go(); } }]); }
  $("dvAdj").onclick = function () { if (A.on) leaveAdjust(function () {}); else setAdjust(true); }; $("adNo").onclick = function () { leaveAdjust(function () {}); };
  $("adAll").onclick = function () { D.s.images.forEach(function (i) { if (can(i) && /jpg/.test(i.ext)) A.sel[i.uid] = 1; }); showAdjust(); }; $("adNone").onclick = function () { A.sel = {}; showAdjust(); };
  function each(f) { chosen().forEach(function (u) { var o = Object.assign({}, A.ops[u] || byUid(u).ops || PLAIN); f(o); A.ops[u] = o; redraw(u); }); showAdjust(); }
  qa("[data-ad]", $("dvTools")).forEach(function (b) { b.onclick = function () { var k = b.getAttribute("data-ad"); each(function (o) { // flips are seen on the picture as it is turned now
    if (k === "left") o.rot = (o.rot + 3) % 4; else if (k === "right") o.rot = (o.rot + 1) % 4; else if (k === "fh") { o.rot = (4 - o.rot) % 4; o.flip = !o.flip; } else if (k === "fv") { o.rot = (6 - o.rot) % 4; o.flip = !o.flip; } else if (k === "inv") o.inv = !o.inv; else Object.assign(o, PLAIN); }); }; });
  qa("[data-sl]", $("dvTools")).forEach(function (s) { s.oninput = function () { var k = s.getAttribute("data-sl"), v = +s.value; each(function (o) { o[k] = v; }); }; });
  $("adDel").onclick = function () { var l = chosen(); toBin(l.length === 1 ? "this image" : "these " + l.length + " images", l, function () { var rest = changed().filter(function (u) { return l.indexOf(u) < 0; }); if (!rest.length) setAdjust(false); else { l.forEach(function (u) { delete A.sel[u]; delete A.ops[u]; D.s.images = D.s.images.filter(function (i) { return i.uid !== u; }); }); drawFrames(); $("dvStage").classList.add("adj"); rest.forEach(redraw); showAdjust(); } }); };
  $("adYes").onclick = function () {
    var l = changed(), done = 0, bad = []; A.busy = true; showAdjust();
    l.reduce(function (q, u) { return q.then(function () { var i = byUid(u), o = A.ops[u]; $("adSay").textContent = "Saving " + (done + bad.length + 1) + " of " + l.length + "…";
      return (sameOps(o, PLAIN) ? api("POST", "/api/sync/image/" + u + "/original?from=" + i.file) : original(i).then(function (im) { return toJpeg(paint(im, o, 1e9)); }).then(function (b) { return fetch("/api/sync/image/" + u + "/adjust?from=" + i.file + "&ops=" + encodeURIComponent(JSON.stringify(o)), { method: "POST", headers: Object.assign({ "content-type": "image/jpeg" }, H), body: b }).then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok) throw new Error(j.error || "Error " + r.status); }); }); })).then(function () { done++; }, function (e) { bad.push("Frame " + (i.pos + 1) + ": " + e.message); }); }); }, Promise.resolve())
      .then(function () { setAdjust(false); if (bad.length) toast((done ? done + " saved. " : "") + bad[0], true); else toast(done === 1 ? "Image saved. The original is kept." : done + " images saved. The originals are kept."); });
  };
  $("dvQ").addEventListener("input", function () { clearTimeout(D.t); D.t = setTimeout(loadPeople, 300); });
  document.addEventListener("keydown", function (e) { if (e.key === "Escape" && !$("viewer").open && $("dvMain").classList.contains("fs")) full(false); });

  // ---------- import ----------
  var curJob = null, importBusy = false;
  function loadImport() { loadJobs(); browse(browsePath); api("GET", "/api/settings").then(function (s) { $("sWatch").checked = s.watch; $("pPics").checked = s.convertImages; }); }
  $("pMode").onchange = function () { $("fixedBox").hidden = this.value !== "fixed"; };
  $("sWatch").onchange = function () { api("PUT", "/api/settings", { watch: this.checked }).then(function () { toast("Saved"); }); };
  $("pickFiles").onclick = function () { $("fFiles").click(); }; $("pickDir").onclick = function () { $("fDir").click(); };
  $("fFiles").onchange = function () { startUpload(Array.prototype.map.call(this.files, function (f) { return { file: f, path: f.name }; })); this.value = ""; };
  $("fDir").onchange = function () { startUpload(Array.prototype.map.call(this.files, function (f) { return { file: f, path: f.webkitRelativePath || f.name }; })); this.value = ""; };
  var dz = $("drop");
  ["dragenter", "dragover"].forEach(function (n) { dz.addEventListener(n, function (e) { e.preventDefault(); dz.classList.add("over"); }); });
  ["dragleave", "drop"].forEach(function (n) { dz.addEventListener(n, function (e) { e.preventDefault(); dz.classList.remove("over"); }); });
  dz.addEventListener("drop", function (e) {
    var items = e.dataTransfer.items, out = [];
    if (items && items[0] && items[0].webkitGetAsEntry) {
      var entries = Array.prototype.map.call(items, function (i) { return i.webkitGetAsEntry(); }).filter(Boolean);
      var walk = function (en, base) { return new Promise(function (res) { if (en.isFile) { en.file(function (f) { out.push({ file: f, path: base + f.name }); res(); }, res); } else { var rd = en.createReader(), all = []; (function more() { rd.readEntries(function (list) { if (!list.length) { Promise.all(all.map(function (c) { return walk(c, base + en.name + "/"); })).then(res); } else { all = all.concat(Array.prototype.slice.call(list)); more(); } }, res); })(); } }); };
      Promise.all(entries.map(function (en) { return walk(en, ""); })).then(function () { startUpload(out); });
    } else startUpload(Array.prototype.map.call(e.dataTransfer.files, function (f) { return { file: f, path: f.name }; }));
  });
  function startUpload(list) {
    if (!list.length) return toast("Nothing to import", true); if (importBusy) return toast("An import is already running", true);
    importBusy = true; $("up").hidden = false; $("res").innerHTML = ""; var total = list.reduce(function (n, x) { return n + x.file.size; }, 0), sent = 0, done = 0, failed = 0, i = 0;
    var o = { patientMode: $("pMode").value, patientId: $("pId").value.trim(), patientName: $("pName").value.trim(), convertImages: $("pPics").checked };
    if (o.patientMode === "fixed" && !o.patientId && !o.patientName) { importBusy = false; $("up").hidden = true; return toast("Give a patient number or name", true); }
    var upd = function () { $("upBar").style.width = Math.round(total ? sent / total * 100 : 100) + "%"; $("upTxt").textContent = "Uploading " + done + " of " + list.length + " files (" + size(sent / 1048576) + " of " + size(total / 1048576) + ")" + (failed ? " · " + failed + " could not be sent" : ""); };
    upd();
    api("POST", "/api/import/jobs", o).then(function (job) {
      curJob = job.id; var puts = function () { var x = list[i++]; if (!x) return Promise.resolve(); var send = function (n) { return fetch("/api/import/jobs/" + job.id + "/file?name=" + encodeURIComponent(x.path), { method: "PUT", headers: Object.assign({ "content-type": "application/octet-stream" }, H), body: x.file }).then(function (r) { if (!r.ok) throw new Error(r.status); }).catch(function (e) { if (n < 1) return send(n + 1); failed++; }); }; return send(0).then(function () { done++; sent += x.file.size; upd(); return puts(); }); };
      return Promise.all([puts(), puts(), puts(), puts()]).then(function () { return api("POST", "/api/import/jobs/" + job.id + "/finish"); }).then(function () { return poll(job.id); });
    }).catch(function (e) { toast(e.message, true); }).then(function () { importBusy = false; $("up").hidden = true; loadJobs(); });
  }
  function poll(id) { return api("GET", "/api/import/jobs/" + id).then(function (j) { var c = j.counts; $("upBar").style.width = Math.round(c.received ? (c.received - j.pending) / c.received * 100 : 100) + "%"; $("upTxt").textContent = "Importing… " + (c.received - j.pending) + " of " + c.received + " files processed"; if (j.state !== "done") return new Promise(function (r) { setTimeout(r, 900); }).then(function () { return poll(id); }); showResult(j, $("res")); loadDash(); }); }
  function showResult(j, el) {
    var c = j.counts; el.innerHTML = '<div class="res"><b>' + (c.failed ? "Finished with problems" : "Import finished") + '</b><div class="grid3">' + [["New", c.stored, ""], ["Already stored", c.duplicate, ""], ["Repaired", c.repaired, ""], ["Pictures", c.converted, ""], ["Skipped", c.skipped, ""], ["Failed", c.failed, c.failed ? "var(--danger)" : ""]].map(function (x) { return '<div><b style="' + (x[2] ? "color:" + x[2] : "") + '">' + x[1] + "</b><span class=\"muted small\">" + x[0] + "</span></div>"; }).join("") + "</div>" +
      (j.problems.length ? '<div class="prob">' + j.problems.map(function (p) { return "<div><b>" + esc(p.file) + "</b><br><span class=\"muted\">" + esc(p.detail) + "</span></div>"; }).join("") + "</div>" : "") +
      '<div class="acts"><a class="btn small" href="/api/import/jobs/' + j.id + '/report.csv">Download report (CSV)</a>' + (j.studies.length ? '<button class="btn small" id="showSt">Show imported studies</button>' : "") + "</div></div>";
    var b = el.querySelector("#showSt"); if (b) b.onclick = function () { j.studies.slice(0, 1).forEach(openStudy); show("studies"); loadStudies(true); };
  }
  function loadJobs() { api("GET", "/api/import/jobs").then(function (r) { $("jobs").innerHTML = r.jobs.length ? r.jobs.slice(0, 12).map(function (j) { return '<div class="item"><span class="chip ' + (j.counts.failed ? "bad" : j.state === "done" ? "ok" : "warn") + '">' + esc(j.source) + '</span><span class="grow">' + esc(j.summary) + '</span><span class="muted small">' + ago(j.created) + '</span><a class="btn small" href="/api/import/jobs/' + j.id + '/report.csv">Report</a></div>'; }).join("") : "None yet."; }).catch(function () {}); }
  var browsePath = "";
  function browse(p) { api("GET", "/api/folders" + (p ? "?path=" + encodeURIComponent(p) : "")).then(function (r) { browsePath = r.path; $("fPath").textContent = r.path; $("fUp").disabled = !r.parent; $("fUp").onclick = function () { browse(r.parent); }; $("fInfo").textContent = r.files + " file" + (r.files === 1 ? "" : "s") + " directly in this folder"; $("fList").innerHTML = r.folders.map(function (f) { return '<button data-f="' + esc(f) + '">📁 ' + esc(f) + "</button>"; }).join("") || '<span class="muted small">No sub-folders</span>'; qa("[data-f]", $("fList")).forEach(function (b) { b.onclick = function () { browse(r.path + "/" + b.getAttribute("data-f")); }; }); }).catch(function (e) { $("fList").textContent = e.message; }); }
  $("fGo").onclick = function () { api("POST", "/api/import/folder", { path: browsePath, patientMode: $("pMode").value, patientId: $("pId").value.trim(), patientName: $("pName").value.trim(), convertImages: $("pPics").checked }).then(function (j) { toast("Importing " + j.counts.received + " files…"); $("res").innerHTML = ""; $("up").hidden = false; importBusy = true; return poll(j.id); }).catch(function (e) { toast(e.message, true); }).then(function () { importBusy = false; $("up").hidden = true; loadJobs(); }); };

  // ---------- export ----------
  var expT;
  function loadExport() { clearTimeout(expT); api("GET", "/api/export").then(function (r) { $("exps").innerHTML = r.jobs.length ? r.jobs.map(function (j) { return '<div class="item"><span class="chip ' + (j.state === "done" ? "ok" : j.state === "failed" ? "bad" : "warn") + '">' + esc(j.state) + '</span><span class="grow">' + j.done + " of " + j.total + " studies · " + j.files + " files · " + esc(j.layout) + (j.error ? " · " + esc(j.error) : "") + '</span><span class="muted small">' + ago(j.started) + "</span></div>"; }).join("") : "None yet."; if (view === "export" && r.jobs.some(function (j) { return j.state === "running"; })) expT = setTimeout(loadExport, 1500); }).catch(function () {}); }
  $("expAll").onclick = function () { ask("<h2>Export everything?</h2><p>Every study on the server is written to Home / DICOM-Export. This can take a while and use a lot of space.</p>", [{ label: "Export", cls: "primary", run: function () { api("POST", "/api/export", { all: true, layout: $("expLayout").value }).then(function () { toast("Export started"); loadExport(); }).catch(function (e) { toast(e.message, true); }); } }, { label: "Cancel" }]); };

  // ---------- devices ----------
  function loadDevices() {
    api("GET", "/api/modalities").then(function (r) {
      $("devs").innerHTML = r.modalities.length ? r.modalities.map(function (m) { return '<div class="item"><div class="grow"><b>' + esc(m.name) + '</b><div class="muted small">' + esc(m.aet) + " · " + esc(m.host) + ":" + m.port + '</div></div><span class="chip" id="e-' + esc(m.name.replace(/\W/g, "_")) + '"></span><button class="btn small" data-echo="' + esc(m.name) + '">Test</button><button class="btn small" data-edit="' + esc(m.name) + '">Edit</button><button class="btn small danger" data-rm="' + esc(m.name) + '">Remove</button></div>'; }).join("") : '<span class="muted small">No devices yet.</span>';
      $("qDev").innerHTML = r.modalities.map(function (m) { return "<option>" + esc(m.name) + "</option>"; }).join("");
      qa("[data-echo]").forEach(function (b) { b.onclick = function () { var n = b.getAttribute("data-echo"), c = $("e-" + n.replace(/\W/g, "_")); c.textContent = "testing…"; c.className = "chip warn"; api("POST", "/api/modalities/" + encodeURIComponent(n) + "/echo").then(function (r) { c.textContent = r.ok ? "answers (" + r.ms + " ms)" : "no answer"; c.className = "chip " + (r.ok ? "ok" : "bad"); c.title = r.error || ""; }); }; });
      qa("[data-rm]").forEach(function (b) { b.onclick = function () { ask("<h2>Remove " + esc(b.getAttribute("data-rm")) + "?</h2>", [{ label: "Remove", cls: "danger", run: function () { api("DELETE", "/api/modalities/" + encodeURIComponent(b.getAttribute("data-rm"))).then(loadDevices); } }, { label: "Cancel" }]); }; });
      qa("[data-edit]").forEach(function (b) { b.onclick = function () { devDialog(r.modalities.filter(function (m) { return m.name === b.getAttribute("data-edit"); })[0]); }; });
    }).catch(function (e) { $("devs").textContent = e.message; });
  }
  function devDialog(m) {
    m = m || { name: "", aet: "", host: "", port: 104 };
    ask('<h2>' + (m.name ? "Edit device" : "Add a device") + '</h2><label>Name<input id="dN" value="' + esc(m.name) + '"' + (m.name ? " readonly" : "") + ' placeholder="Practice PC"></label><label>AE title (as set in its DICOM software)<input id="dA" value="' + esc(m.aet) + '" maxlength="16"></label><label>Address (IP or name)<input id="dH" value="' + esc(m.host) + '" placeholder="192.168.1.50"></label><label>Port<input id="dP" type="number" value="' + m.port + '"></label><label class="chk"><input type="checkbox" id="dF"' + (m.allowFind ? " checked" : "") + '> Let it search and fetch images from this server</label>', [{ label: "Save", cls: "primary", run: function () { api("PUT", "/api/modalities/" + encodeURIComponent($("dN").value.trim()), { aet: $("dA").value.trim(), host: $("dH").value.trim(), port: +$("dP").value, allowFind: $("dF").checked, allowGet: $("dF").checked, allowMove: $("dF").checked }).then(function () { toast("Saved"); loadDevices(); }).catch(function (e) { toast(e.message, true); }); } }, { label: "Cancel" }]);
  }
  $("devAdd").onclick = function () { devDialog(); };
  $("qGo").onclick = function () { var n = $("qDev").value; if (!n) return toast("Add a device first", true); $("qRes").textContent = "Searching…"; api("POST", "/api/modalities/" + encodeURIComponent(n) + "/query", { patientName: $("qName").value, patientId: $("qId").value }).then(function (r) { $("qRes").innerHTML = r.answers.length ? r.answers.map(function (a) { return '<div class="item"><span class="grow"><b>' + esc(a.patientName) + "</b> " + esc(a.patientId) + " · " + date(a.date) + " " + esc(a.description) + '</span><button class="btn small" data-fetch="' + r.query + "/" + a.index + '">Fetch</button></div>'; }).join("") : "Nothing found."; qa("[data-fetch]", $("qRes")).forEach(function (b) { b.onclick = function () { var p = b.getAttribute("data-fetch").split("/"); api("POST", "/api/queries/" + p[0] + "/answers/" + p[1] + "/retrieve").then(function () { toast("Fetching… it will appear in Studies"); }).catch(function (e) { toast(e.message, true); }); }; }); }).catch(function (e) { $("qRes").textContent = e.message; }); };

  // ---------- PC sync ----------
  var FIELD = { PatientNo: "Patient number", FirstName: "First name", LastName: "Last name", PComments: "Patient comment", StudyDate: "Study date", SComments: "Study comment", SDescription: "Study description", IComments: "Image comment", TLocation: "Marked teeth", IArrayPos: "Frame", StudyUid: "Study", PatientUid: "Patient" };
  function shown(c, v) { if (v == null || v === "") return "(empty)"; if (c.field === "TLocation") { var t = []; String(v).split("").forEach(function (x, i) { if (i && x === "1") t.push(i); }); return t.length ? "teeth " + t.join(", ") : "(none)"; } return /Uid$/.test(c.field) ? "another record" : c.field === "IArrayPos" ? "frame " + (+v + 1) : v; }
  function confText(c) {
    if (c.type === "delete") return "<b>" + esc(c.label) + "</b><div>" + esc(c.device) + " deleted this, but it had been changed on another PC. It was <b>kept</b>.</div>";
    if (c.type === "restored") return "<b>" + esc(c.label) + "</b><div>" + esc(c.otherDevice) + " deleted this, then new work arrived from " + esc(c.device) + ". It was <b>brought back</b>.</div>";
    return "<b>" + esc(c.label) + "</b><div>" + esc(FIELD[c.field] || c.field) + ' was changed on two PCs. In use: <b>' + esc(shown(c, c.kept)) + "</b> (" + esc(c.device) + "). Other: <b>" + esc(shown(c, c.other)) + "</b> (" + esc(c.otherDevice) + ").</div>";
  }
  var syKey = "";
  function act(method, path, body, done) { api(method, path, body).then(function () { toast(done); loadSync(); }, function (e) { toast(e.message, true); }); }
  function loadSync() {
    return api("GET", "/api/sync").then(function (s) {
      $("arCall").innerHTML = (s.recall || []).map(function (x) { return '<p class="small"><b>' + esc(x.label) + "</b> has new work, but the older images are in " + esc(x.file) + ". Open that file in DS Viewer Sync on a PC.</p>"; }).join("");
      $("syStats").innerHTML = [["Patients", s.patients], ["Archived", s.archived], ["Studies", s.studies], ["Images", s.images], ["On their way", s.missing + s.waiting]].map(function (x) { return '<div class="stat"><b>' + esc(x[1]) + "</b><span>" + x[0] + "</span></div>"; }).join("");
      $("syErr").hidden = !s.error; $("syErr").textContent = s.error ? "The DICOM engine is not answering, so new images are kept beside it for now. Nothing is lost." : "";
      $("syDevs").innerHTML = s.devices.length ? s.devices.map(function (d) { var on = d.lastSeen && Date.now() - d.lastSeen < 90000; return '<div class="item"><div class="grow"><b>' + esc(d.name) + '</b><div class="muted small">' + (d.lastSeen ? "last seen " + ago(d.lastSeen) : "not linked yet") + '</div>' + pcHealth(d) + '</div><span class="chip ' + (on ? "ok" : d.lastSeen ? "warn" : "") + '">' + (on ? "connected" : d.lastSeen ? "offline" : "waiting") + '</span><button class="btn small danger" data-syrm="' + d.id + '" data-name="' + esc(d.name) + '">Remove</button></div>'; }).join("") : '<p class="muted small">No PCs yet.</p>';
      qa("[data-syrm]").forEach(function (b) { b.onclick = function () { ask("<h2>Remove " + esc(b.getAttribute("data-name")) + '?</h2><p class="small">The PC stops syncing. The copy it already has stays on that PC.</p>', [{ label: "Remove", cls: "danger", run: function () { act("DELETE", "/api/sync/devices/" + b.getAttribute("data-syrm"), undefined, "Removed"); } }, { label: "Cancel" }]); }; });
      showHealth(s);
      var key = JSON.stringify([s.conflicts, s.duplicates, s.similar, s.merges]); if (key === syKey) return; syKey = key;   // a button must not vanish under the pointer
      $("syConf").innerHTML = s.conflicts.length ? s.conflicts.map(function (c) { return '<div class="item"><div class="grow">' + confText(c) + '</div><button class="btn small" data-keep="' + c.n + '">Keep as is</button><button class="btn small" data-other="' + c.n + '">' + (c.type === "edit" ? "Use the other" : "Delete it") + "</button></div>"; }).join("") : '<span class="muted">Nothing to decide.</span>';
      qa("[data-keep]").forEach(function (b) { b.onclick = function () { act("POST", "/api/sync/conflicts/" + b.getAttribute("data-keep"), { action: "keep" }, "Kept"); }; });
      qa("[data-other]").forEach(function (b) { b.onclick = function () { act("POST", "/api/sync/conflicts/" + b.getAttribute("data-other"), { action: "other" }, "Changed"); }; });
      var dups = s.duplicates.concat(s.similar || []); $("syDup").innerHTML = dups.length ? dups.map(function (d, i) { return '<div class="item"><div class="grow"><span class="chip">' + esc(d.reason) + (d.score ? ", " + d.score + "%" : "") + "</span>" + d.patients.map(function (p) { return "<div><b>" + esc(p.label) + '</b> ' + (p.archived ? '<span class="chip">archived</span> ' : "") + '<span class="muted">' + p.studies + (p.studies === 1 ? " study" : " studies") + ", added " + date(String(p.created).slice(0, 10).replace(/-/g, "")) + "</span></div>"; }).join("") + '</div><button class="btn small" data-notdup="' + d.key + '">Different people</button><button class="btn small" data-merge="' + i + '">Compare…</button></div>'; }).join("") : '<span class="muted">None found.</span>';
      $("syMerged").innerHTML = s.merges.length ? "<h3>Merged</h3>" + s.merges.map(function (m) { return '<div class="item"><div class="grow"><b>' + esc(m.from) + "</b> was merged into <b>" + esc(m.to) + '</b><div class="muted">' + ago(m.at) + '</div></div><button class="btn small" data-unmerge="' + m.n + '">Undo merge</button></div>'; }).join("") : "";
      qa("[data-unmerge]").forEach(function (b) { b.onclick = function () { ask('<h2>Undo this merge?</h2><p class="small">Both records come back, each with its own studies. Studies added after the merge stay with the record that was kept.</p>', [{ label: "Undo merge", cls: "primary", run: function () { act("DELETE", "/api/sync/merge/" + b.getAttribute("data-unmerge"), undefined, "Merge undone"); } }, { label: "Cancel" }]); }; });
      qa("[data-notdup]").forEach(function (b) { b.onclick = function () { act("POST", "/api/sync/notduplicate", { key: b.getAttribute("data-notdup") }, "Noted"); }; });
      qa("[data-merge]").forEach(function (b) { b.onclick = function () { mergeDialog(dups[+b.getAttribute("data-merge")]); }; });
    }).catch(function (e) { $("syDevs").textContent = e.message; });
  }
  function bytes(n) { return n > 0 && n < 1048576 ? "under 1 MB" : n >= 1073741824 ? (n / 1073741824).toFixed(1) + " GB" : Math.round(n / 1048576) + " MB"; }
  var LOW = 10737418240;
  // ---- archive
  $("arGo").onclick = function () {
    var y = +$("arY").value; if (!Number.isInteger(y) || y < 10 || y > 100) return toast("Choose 10 years or more", true); $("arRes").textContent = "Looking…";
    api("GET", "/api/sync/quiet?years=" + y).then(function (r) {
      if (!r.total) { $("arRes").innerHTML = '<p class="muted">Nobody: every patient has activity in the last ' + y + " years, or a date that cannot be read.</p>"; return; }
      var shown = r.items.slice(0, 500);
      $("arRes").innerHTML = "<p><b>" + r.total + (r.total === 1 ? " patient" : " patients") + "</b>, " + r.images + " images, " + bytes(r.size) + (r.total > shown.length ? ". The 500 longest inactive are shown; archive them first, then look again." : ".") + '</p><label class="chk"><input type="checkbox" id="arAll" checked> All of them</label><div style="max-height:340px;overflow:auto">' + shown.map(function (x) { return '<label class="chk"><input type="checkbox" data-ar="' + x.uid + '" checked><span class="grow">' + esc(x.label) + ' <span class="muted">last activity ' + esc(day(x.last)) + ", " + x.images + (x.images === 1 ? " image" : " images") + "</span></span></label>"; }).join("") + '</div><label class="chk"><input type="checkbox" id="arFree"> Also free the space on the PCs (then only this server keeps these images)</label><div class="acts"><button class="btn primary" id="arDo">Archive the ticked patients</button></div>';
      $("arAll").onchange = function () { var on = this.checked; qa("[data-ar]").forEach(function (c) { c.checked = on; }); };
      $("arDo").onclick = function () {
        var u = qa("[data-ar]").filter(function (c) { return c.checked; }).map(function (c) { return c.getAttribute("data-ar"); }), free = $("arFree").checked; if (!u.length) return toast("Nobody is ticked", true);
        ask("<h2>Archive " + u.length + (u.length === 1 ? " patient" : " patients") + '?</h2><p class="small">They disappear from DS Viewer on every PC. They stay on this server and can be brought back. DS Viewer stores no birth dates: untick patients who were children, because their records usually have to be kept at hand longer.</p>' + (free ? '<p class="small"><b>The images leave the PCs</b> once this server has checked its own copy. Make sure Umbrel backups are running.</p>' : ""), [{ label: "Archive", cls: "primary", run: function () { api("POST", "/api/sync/archive", { years: y, uids: u, free: free }).then(function (r) { toast(r.archived + " archived"); $("arRes").innerHTML = ""; loadSync(); }, function (e) { toast(e.message, true); }); } }, { label: "Cancel" }]);
      };
    }).catch(function (e) { $("arRes").textContent = e.message; });
  };
  $("arList").onclick = function () { $("arRes").innerHTML = '<label>Search the archive<input id="arQ" placeholder="name or number" autocomplete="off"></label><div id="arIn"></div>'; var t; $("arQ").oninput = function () { clearTimeout(t); t = setTimeout(look, 250); }; look();
    function look() { api("GET", "/api/sync/archived?q=" + encodeURIComponent($("arQ").value)).then(function (r) { $("arIn").innerHTML = (r.items.map(function (x) { return '<div class="item"><div class="grow"><b>' + esc(x.label) + "</b>" + (x.file ? ' <span class="muted">' + (x.until > Date.now() ? "in " + esc(x.file) + "; also on this server until " + esc(new Date(x.until).toLocaleDateString()) : "images in " + esc(x.file)) + "</span>" : x.freed ? ' <span class="muted">images on this server only</span>' : "") + '</div><button class="btn small" data-un="' + x.uid + '">Bring back</button></div>'; }).join("") || '<p class="muted">Nobody found.</p>') + (r.total > r.items.length ? '<p class="muted">' + r.total + " in all. Search to see others.</p>" : ""); qa("[data-un]").forEach(function (b) { b.onclick = function () { api("POST", "/api/sync/unarchive", { uid: b.getAttribute("data-un") }).then(function () { toast("Back in DS Viewer"); loadSync(); look(); }, function (e) { toast(e.message, true); }); }; }); }, function (e) { toast(e.message, true); }); }
  };
  // ---- patients without images
  $("blGo").onclick = function () {
    $("blRes").textContent = "Looking…"; api("GET", "/api/sync/blank").then(function (r) {
      if (!r.total) { $("blRes").innerHTML = '<p class="muted">None: every patient has at least one image.</p>'; return; }
      var keep = function (x) { return x.fresh || x.note || x.binned; };
      $("blRes").innerHTML = "<p><b>" + r.total + (r.total === 1 ? " patient" : " patients") + " without images</b>" + (r.total > r.items.length ? ". The first " + r.items.length + " are shown; clear them first, then look again." : ".") + ' Not ticked by itself: added in the last 14 days, with a comment, or with images in the recycle bin.</p><div class="acts"><button class="btn small" id="blAll">Tick all</button><button class="btn small" id="blNone">Tick none</button></div><div style="max-height:340px;overflow:auto">' + r.items.map(function (x) { return '<label class="chk"><input type="checkbox" data-bl="' + x.uid + '"' + (keep(x) ? "" : " checked") + '><span class="grow">' + esc(x.label) + ' <span class="muted">' + (x.created ? "added " + esc(day(x.created)) : "no date") + (x.studies ? ", " + x.studies + (x.studies === 1 ? " empty study" : " empty studies") : "") + "</span>" + (x.fresh ? ' <span class="chip">new</span>' : "") + (x.binned ? ' <span class="chip">' + x.binned + " in the recycle bin</span>" : "") + (x.note ? '<br><span class="muted">' + esc(x.note) + "</span>" : "") + "</span></label>"; }).join("") + '</div><div class="acts"><button class="btn danger" id="blDo"></button></div>';
      var picked = function () { return qa("[data-bl]").filter(function (c) { return c.checked; }).map(function (c) { return c.getAttribute("data-bl"); }); }, say = function () { var n = picked().length; $("blDo").textContent = "Clear " + n + (n === 1 ? " patient" : " patients"); $("blDo").disabled = !n; }, all = function (on) { qa("[data-bl]").forEach(function (c) { c.checked = on; }); say(); };
      qa("[data-bl]").forEach(function (c) { c.onchange = say; }); $("blAll").onclick = function () { all(true); }; $("blNone").onclick = function () { all(false); }; say();
      $("blDo").onclick = function () { var u = picked(); ask("<h2>Clear " + u.length + (u.length === 1 ? " patient" : " patients") + '?</h2><p class="small">They disappear from DS Viewer on every PC and go to the recycle bin. Whoever gets an image before you press Clear stays.</p>', [{ label: "Clear", cls: "danger", run: function () { api("POST", "/api/sync/blank", { uids: u }).then(function (x) { toast(x.cleared + " moved to the recycle bin" + (x.kept ? ", " + x.kept + " kept: they have images now" : "")); $("blGo").onclick(); loadSync(); }, function (e) { toast(e.message, true); }); } }, { label: "Cancel" }]); };
    }).catch(function (e) { $("blRes").textContent = e.message; });
  };
  function day(s) { s = String(s || "").slice(0, 10); return /^\d{4}-\d\d-\d\d$/.test(s) ? date(s.replace(/-/g, "")) : s; }
  function pcHealth(d) { var s = d.status; if (!s || !s.total) return ""; return '<div class="muted small">' + esc("Uses " + bytes(s.used) + ", " + bytes(s.free) + " free" + (s.backup ? ", database backup " + day(s.backup) : "")) + "</div>" + (s.free < LOW ? '<span class="chip bad">low space</span> ' : "") + (s.damaged ? '<span class="chip bad">' + s.damaged + " damaged file" + (s.damaged === 1 ? "" : "s") + "</span>" : ""); }
  function showHealth(s) {
    var h = s.health, k = s.disk, rows = [["Images in this app", bytes(h.size)], ["Free on the Umbrel", k ? bytes(k.free) + " of " + bytes(k.total) : "–"], ["Files checked in the last month", h.checked + " of " + h.files], ["Damaged files repaired", h.repaired], ["Last database backup", h.backup ? date(h.backup) : "not yet"]];
    $("syHealth").innerHTML = rows.map(function (r) { return '<div class="item"><span class="grow">' + r[0] + "</span><b>" + esc(r[1]) + "</b></div>"; }).join("") + (k && k.free < LOW ? '<p><span class="chip bad">low space</span> New images may soon not fit on the Umbrel.</p>' : "") + (h.waiting ? '<p><span class="chip bad">' + h.waiting + " file" + (h.waiting === 1 ? "" : "s") + "</span> missing or damaged, waiting for a good copy from a PC. Switch on all PCs.</p>" : "") + (h.backupError ? '<p><span class="chip bad">backup failed</span> ' + esc(h.backupError) + "</p>" : "");
  }
  $("syCheck").onclick = function () { var b = this; b.disabled = true; b.textContent = "Checking…"; api("POST", "/api/sync/check", {}).then(function (r) { toast(r.damaged ? r.damaged + " damaged or missing. Asking the PCs for good copies." : "All " + r.files + " files are good"); }, function (e) { toast(e.message, true); }).then(function () { b.disabled = false; b.textContent = "Check all files now"; loadSync(); }); };
  // both records next to each other, with their X-rays, before anything is merged
  function mergeDialog(d) {
    Promise.all(d.patients.map(function (p) { return api("GET", "/api/sync/patient/" + p.uid); })).then(function (list) {
      var differs = function (k) { return list.some(function (p) { return String(p[k]).trim().toLowerCase() !== String(list[0][k]).trim().toLowerCase(); }); };
      var line = function (p, name, k, v) { return "<div>" + name + ": <span" + (differs(k) ? ' class="diff"' : "") + ">" + esc(v || "(empty)") + "</span></div>"; };
      var col = function (p, i) {
        var pics = 0;
        return '<label><input type="radio" name="mk" value="' + p.uid + '"' + (i ? "" : " checked") + "> <b>" + (i ? "Newer record" : "Oldest record: this one is kept") + "</b>" + line(p, "First name", "first", p.first) + line(p, "Last name", "last", p.last) + line(p, "Number", "number", p.number) + line(p, "Comment", "comment", p.comment) + '<div class="muted">Added ' + esc(day(p.created)) + "</div>" +
          (p.studies.map(function (s) { return '<div class="st"><b>' + esc(day(s.date)) + "</b> " + esc(s.description) + (s.comment ? "<div>" + esc(s.comment) + "</div>" : "") + '<div class="pics">' + s.images.filter(function (x) { return x.picture && pics++ < 12; }).map(function (x) { return '<div><img loading="lazy" alt="X-ray" src="/api/sync/image/' + x.uid + '"><span class="muted small">' + esc([x.teeth.length ? "teeth " + x.teeth.join(", ") : "", x.comment].filter(Boolean).join(" · ")) + "</span></div>"; }).join("") + '</div><div class="muted small">' + s.images.length + (s.images.length === 1 ? " image" : " images") + "</div></div>"; }).join("") || '<div class="st muted">No studies</div>') + "</label>";
      };
      $("dlg").classList.add("wide"); $("dlg").addEventListener("close", function () { this.classList.remove("wide"); }, { once: true });
      ask('<h2>Same person?</h2><p class="small">Compare the X-rays and details. Differences are marked. The oldest record stays the main one, and the studies of the other record move to it with their frames and photos. Tick the other record to keep that one instead, for example because its name is spelled correctly. You can undo this later.</p><div class="cmp small">' + list.map(col).join("") + "</div>", [{ label: "Merge", cls: "primary", run: function (dlg) {
        var to = dlg.querySelector("[name=mk]:checked").value, from = d.patients.filter(function (p) { return p.uid !== to; });
        from.reduce(function (q, p) { return q.then(function () { return api("POST", "/api/sync/merge", { from: p.uid, to: to }); }); }, Promise.resolve()).then(function () { toast("Merged"); loadSync(); }, function (e) { toast(e.message, true); loadSync(); });
      } }, { label: "Cancel" }]);
      qa(".cmp img", $("dlg")).forEach(function (i) { i.onerror = function () { i.replaceWith(Object.assign(document.createElement("span"), { className: "muted", textContent: "no preview" })); }; });
    }).catch(function (e) { toast(e.message, true); });
  }
  $("syAdd").onclick = function () { ask('<h2>Add a PC</h2><label>Name<input id="syN" placeholder="Surgery 1" maxlength="60" autocomplete="off"></label>', [{ label: "Make code", cls: "primary", run: function () {
    api("POST", "/api/sync/devices", { name: $("syN").value }).then(function (r) { var a = location.hostname; loadSync();
      ask("<h2>Link " + esc(r.name) + '</h2><p class="small">On that PC, open <b>DS Viewer Sync</b> and fill these in. The code is shown only once and works for one PC. Treat it like a password.</p><div class="kv2"><span class="k">Address</span><span class="v">' + esc(a) + '</span><button class="btn small" data-c="' + esc(a) + '">Copy</button><span class="k">Code</span><span class="v" style="overflow-wrap:anywhere">' + esc(r.code) + '</span><button class="btn small" data-c="' + esc(r.code) + '">Copy</button></div>', [{ label: "Done" }]);
      qa("[data-c]", $("dlg")).forEach(function (b) { b.onclick = function () { copy(b.getAttribute("data-c")); }; }); }, function (e) { toast(e.message, true); });
  } }, { label: "Cancel" }]); };
  // ---------- recycle bin ----------
  var B = { n: 0, sel: {}, t: 0 }, KIND = { patient: "Patient", study: "Study", image: "Image" };
  function loadBin(first) {
    if (first) { B.n = 0; B.sel = {}; binActs(); } var q = $("bnQ").value.trim(), k = $("bnK").value, from = B.n;
    return api("GET", "/api/sync/bin?offset=" + from + "&kind=" + k + "&q=" + encodeURIComponent(q)).then(function (r) {
      if (q !== $("bnQ").value.trim() || k !== $("bnK").value) return; var h = r.items.map(function (x) { var what = [x.studies ? x.studies + (x.studies === 1 ? " study" : " studies") : "", x.images ? x.images + (x.images === 1 ? " image" : " images") : ""].filter(Boolean).join(", "); return '<label class="bn"><input type="checkbox" data-bn="' + x.uid + '">' + (x.picture ? '<img alt="" loading="lazy" src="/api/sync/image/' + x.uid + '">' : "") + '<span class="grow"><b>' + esc(x.label) + '</b><br><span class="muted">' + KIND[x.kind] + (what ? " with " + what : "") + ". Deleted " + (x.device === "Server" ? "on this page" : "on " + esc(x.device)) + (x.at ? ", " + esc(new Date(x.at).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })) : "") + "</span></span></label>"; }).join("");
      if (first) $("bnList").innerHTML = h || '<p class="muted">' + (q || k ? "Nothing found." : "The recycle bin is empty.") + "</p>"; else $("bnList").insertAdjacentHTML("beforeend", h); B.n = from + r.items.length; $("bnMore").hidden = B.n >= r.total;
      qa("[data-bn]", $("bnList")).forEach(function (c) { c.onchange = function () { var u = c.getAttribute("data-bn"); if (c.checked) B.sel[u] = 1; else delete B.sel[u]; binActs(); }; }); qa("img", $("bnList")).forEach(function (i) { i.onerror = function () { i.remove(); }; });
    }).catch(function (e) { $("bnList").textContent = e.message; });
  }
  function binActs() { var n = Object.keys(B.sel).length; $("bnActs").hidden = !n; $("bnBack").textContent = "Put back " + n + (n === 1 ? " item" : " items"); }
  $("bnQ").addEventListener("input", function () { clearTimeout(B.t); B.t = setTimeout(function () { loadBin(true); }, 300); }); $("bnK").onchange = function () { loadBin(true); }; $("bnMore").onclick = function () { loadBin(false); };
  $("bnNone").onclick = function () { B.sel = {}; qa("[data-bn]").forEach(function (c) { c.checked = false; }); binActs(); };
  $("bnBack").onclick = function () { api("POST", "/api/sync/restore", { uids: Object.keys(B.sel) }).then(function () { toast("Put back on every PC"); D.key = ""; D.list = ""; loadBin(true); }, function (e) { toast(e.message, true); loadBin(true); }); };

  // ---------- settings ----------
  // ---------- tidy names ----------
  var tnTimer = null;
  function tnEsc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }
  function tnLoad() {
    $("tnState").textContent = "Looking…";
    api("GET", "/api/names").then(function (r) {
      var l = $("tnList"); $("tnGo").hidden = !r.items.length; $("tnState").textContent = r.items.length ? r.items.length + " to tidy" : "All names are already tidy.";
      l.innerHTML = r.items.map(function (i) { return '<label class="chk"><input type="checkbox" checked data-k="' + tnEsc(i.key) + '"> ' + tnEsc((i.old.first + " " + i.old.last).trim()) + " → <b>" + tnEsc((i.to.first + " " + i.to.last).trim()) + '</b> <span class="muted">' + tnEsc(i.from) + "</span></label>"; }).join("");
      if (r.job && r.job.running) tnPoll();
    }).catch(function (e) { $("tnState").textContent = e.message || "Could not look"; });
  }
  function tnPoll() {
    clearTimeout(tnTimer);
    api("GET", "/api/names/job").then(function (j) {
      $("tnState").textContent = (j.running ? "Correcting " : "Corrected ") + j.done + " of " + j.total + (j.failed.length ? " · " + j.failed.length + " could not be changed: " + j.failed[0].why : "");
      if (j.running) tnTimer = setTimeout(tnPoll, 1500); else tnLoad();
    });
  }
  $("tnLoad").onclick = tnLoad;
  $("tnGo").onclick = function () {
    var keys = Array.prototype.map.call($("tnList").querySelectorAll("input:checked"), function (x) { return x.getAttribute("data-k"); }); if (!keys.length) return;
    api("POST", "/api/names/apply", { keys: keys }).then(tnPoll).catch(function (e) { toast(e.message || "Could not start"); });
  };
  function loadSettings() {
    loadClaude();
    api("GET", "/api/settings").then(function (s) { $("stWatch").checked = s.watch; $("stPics").checked = s.convertImages; $("stAfter").value = s.afterImport; $("stDays").value = s.keepDays; });
    api("GET", "/api/status").then(function (s) { status = s; var o = s.orthanc; $("srv").innerHTML = [["Engine", o.up ? "Orthanc " + o.version : "not running"], ["AE title", s.aet], ["DICOM port", s.dicomPort], ["Plugins", (s.plugins || []).join(", ") || "–"], ["Storage", s.disk ? s.disk.freeGB + " GB free of " + s.disk.totalGB + " GB" : "–"]].map(function (r) { return '<span class="k">' + r[0] + '</span><span class="v">' + esc(r[1]) + "</span><span></span>"; }).join(""); });
    api("GET", "/api/version").then(function (v) { $("hist").innerHTML = (v.history || []).slice().reverse().map(function (h) { return '<div class="item"><b>v' + esc(h.version) + '</b><span class="grow muted">' + esc(h.notes || "") + '</span><span class="muted small">' + new Date(h.since).toLocaleDateString("en-GB") + "</span></div>"; }).join("") || "–"; });
  }
  function loadClaude() {
    return api("GET", "/api/claude").then(function (c) {
      $("clCard").hidden = false; $("clOff").hidden = !c.on; $("clNew").textContent = c.on ? "Make a new key" : "Make a key";
      $("clState").textContent = c.on ? "On. Key made " + new Date(c.created).toLocaleDateString("en-GB") + (c.used ? ", last used " + ago(c.used) : ", not used yet") + "." : "Off.";
      $("clLog").innerHTML = c.recent.map(function (r) { return '<div class="item"><span class="grow">' + esc(r.tool) + '</span><span class="muted">' + esc(new Date(r.at).toLocaleString("en-GB", { dateStyle: "short", timeStyle: "short" })) + "</span></div>"; }).join("");
    }).catch(function () { $("clCard").hidden = true; });
  }
  function newKey() {
    api("POST", "/api/claude").then(function (k) {
      loadClaude(); var url = location.origin + "/mcp", cmd = "claude mcp add --transport http --scope user " + k.name + " " + url + ' --header "Authorization: Bearer ' + k.key + '"';
      var row = function (n, v) { return '<span class="k">' + n + '</span><span class="v" style="overflow-wrap:anywhere">' + esc(v) + '</span><button class="btn small" data-c="' + esc(v) + '">Copy</button>'; };
      ask('<h2>Your Claude key</h2><p class="small">Shown only once. Treat it like a password: do not send it in a chat. On the computer where you use Claude, run the command in a terminal, then start Claude again.</p><div class="kv2">' + row("Address", url) + row("Key", k.key) + row("Command", cmd) + "</div>" + (location.protocol === "https:" ? "" : '<p class="small"><b>This page is open without https, so names and X-rays would travel unprotected on your network.</b> Open DICOM Server at its https Tailscale address and make the key there.</p>'), [{ label: "Done" }]);
      qa("[data-c]", $("dlg")).forEach(function (b) { b.onclick = function () { copy(b.getAttribute("data-c")); }; });
    }, function (e) { toast(e.message, true); });
  }
  $("clNew").onclick = function () { if ($("clOff").hidden) return newKey(); ask("<h2>Make a new key?</h2><p>The key you use now stops working at once.</p>", [{ label: "Make a new key", cls: "primary", run: newKey }, { label: "Cancel" }]); };
  $("clOff").onclick = function () { ask("<h2>Turn the Claude connection off?</h2><p>The key stops working at once. You can make a new one at any time.</p>", [{ label: "Turn off", cls: "danger", run: function () { api("DELETE", "/api/claude").then(function () { toast("Claude connection is off"); loadClaude(); }, function (e) { toast(e.message, true); }); } }, { label: "Cancel" }]); };
  function saveSet() { api("PUT", "/api/settings", { watch: $("stWatch").checked, convertImages: $("stPics").checked, afterImport: $("stAfter").value, keepDays: +$("stDays").value }).then(function () { toast("Saved"); }); }
  ["stWatch", "stPics", "stAfter", "stDays"].forEach(function (id) { $(id).onchange = saveSet; });

  var first = location.hash.slice(1); show(first && document.querySelector('[data-view="' + first + '"]') ? first : "dash"); loadRecent(); loadActivity();
  setInterval(function () { if (!document.hidden && view === "sync" && !$("dlg").open) loadSync(); if (!document.hidden && view === "frames" && !$("viewer").open && !$("dlg").open && !A.on) loadFrames(); if (!document.hidden && view === "dash") { loadDash(); loadRecent(); loadActivity(); } }, 8000);
})();
