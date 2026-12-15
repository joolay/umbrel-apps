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
    ({ dash: loadDash, studies: function () { if (!studiesLoaded) loadStudies(true); }, import: loadImport, export: loadExport, devices: loadDevices, sync: loadSync, settings: loadSettings })[v]();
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
        '<div class="acts"><button class="btn primary" data-a="view">View</button>' + '<a class="btn" target="_blank" rel="noopener" href="stone-webviewer/index.html?study=' + encodeURIComponent(s.uid) + '">Stone viewer</a>' + '<a class="btn" target="_blank" rel="noopener" href="ohif/viewer?StudyInstanceUIDs=' + encodeURIComponent(s.uid) + '">OHIF</a>' + (cbct ? '<a class="btn" target="_blank" rel="noopener" href="volview/index.html?names=[archive.zip]&urls=[../studies/' + s.id + '/archive]">3D (VolView)</a>' : "") + "</div>" +
        '<div class="acts"><a class="btn small" href="/api/studies/' + id + '/archive">Download zip</a><a class="btn small" href="/api/studies/' + id + '/media">Download CD (DICOMDIR)</a><button class="btn small" data-a="exp">Export to folder</button><button class="btn small" data-a="send">Send to device</button><button class="btn small" data-a="assign">Move to another patient</button><button class="btn small" data-a="anon">Anonymised copy</button><button class="btn small danger" data-a="del">Delete</button><button class="btn small" data-a="close">Close</button></div>';
      sh.showModal();
      var act = { view: function () { openViewer(d, 0); }, exp: function () { chooseLayout([id]); }, send: function () { sendDialog([id]); }, assign: function () { assignDialog(s); }, anon: function () { api("POST", "/api/studies/" + id + "/anonymize").then(function () { toast("Anonymised copy created"); loadDash(); }).catch(function (e) { toast(e.message, true); }); }, del: function () { confirmDelete(s); }, close: function () { sh.close(); } };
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
  function openViewer(d, si) { V.d = d; $("vwSeries").innerHTML = d.series.map(function (s, i) { return '<option value="' + i + '">' + esc(s.modality + " " + s.number + " " + s.description) + " (" + s.instances.length + ")</option>"; }).join(""); try { $("sheet").close(); } catch (e) {} $("viewer").showModal(); setSeries(si); }
  function setSeries(si) { V.si = si; V.ii = 0; $("vwSeries").value = si; var n = V.d.series[si].instances.length; $("vwSlice").max = Math.max(0, n - 1); $("vwSlice").value = 0; $("vwSlice").hidden = n < 2; resetView(); loadImage(); }
  function resetView() { V.z = 1; V.x = 0; V.y = 0; V.inv = false; V.flip = false; V.rot = 0; V.b = 100; V.c = 100; V.pts = []; $("vwB").value = 100; $("vwC").value = 100; applyT(); }
  function applyT() { var w = $("vwWrap"); w.style.transform = "translate(-50%,-50%) translate(" + V.x + "px," + V.y + "px) scale(" + V.z + ") rotate(" + V.rot + "deg) scaleX(" + (V.flip ? -1 : 1) + ")"; $("vwImg").style.filter = "invert(" + (V.inv ? 1 : 0) + ") brightness(" + V.b / 100 + ") contrast(" + V.c / 100 + ")"; $("vwRuler").classList.toggle("on", V.ruler); $("vwStage").style.cursor = V.ruler ? "crosshair" : "grab"; drawRuler(); }
  function fit() { var im = $("vwImg"), st = $("vwStage"); if (!im.naturalWidth) return; var r = V.rot % 180 ? [im.naturalHeight, im.naturalWidth] : [im.naturalWidth, im.naturalHeight]; V.z = Math.min(st.clientWidth / r[0], st.clientHeight / r[1], 4) * 0.98; V.x = 0; V.y = 0; applyT(); }
  function loadImage() {
    var s = V.d.series[V.si], id = s.instances[V.ii], im = $("vwImg"); $("vwPos").textContent = (V.ii + 1) + " / " + s.instances.length; V.pts = [];
    im.onload = function () { $("vwSvg").setAttribute("viewBox", "0 0 " + im.naturalWidth + " " + im.naturalHeight); if (!V.fitted || V.fitFor !== V.si) { fit(); V.fitted = true; V.fitFor = V.si; } else applyT(); };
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
      var key = JSON.stringify([s.conflicts, s.duplicates, s.merges]); if (key === syKey) return; syKey = key;   // a button must not vanish under the pointer
      $("syConf").innerHTML = s.conflicts.length ? s.conflicts.map(function (c) { return '<div class="item"><div class="grow">' + confText(c) + '</div><button class="btn small" data-keep="' + c.n + '">Keep as is</button><button class="btn small" data-other="' + c.n + '">' + (c.type === "edit" ? "Use the other" : "Delete it") + "</button></div>"; }).join("") : '<span class="muted">Nothing to decide.</span>';
      qa("[data-keep]").forEach(function (b) { b.onclick = function () { act("POST", "/api/sync/conflicts/" + b.getAttribute("data-keep"), { action: "keep" }, "Kept"); }; });
      qa("[data-other]").forEach(function (b) { b.onclick = function () { act("POST", "/api/sync/conflicts/" + b.getAttribute("data-other"), { action: "other" }, "Changed"); }; });
      $("syDup").innerHTML = s.duplicates.length ? s.duplicates.map(function (d, i) { return '<div class="item"><div class="grow"><span class="chip">' + esc(d.reason) + "</span>" + d.patients.map(function (p) { return "<div><b>" + esc(p.label) + '</b> ' + (p.archived ? '<span class="chip">archived</span> ' : "") + '<span class="muted">' + p.studies + (p.studies === 1 ? " study" : " studies") + ", added " + date(String(p.created).slice(0, 10).replace(/-/g, "")) + "</span></div>"; }).join("") + '</div><button class="btn small" data-notdup="' + d.key + '">Different people</button><button class="btn small" data-merge="' + i + '">Compare…</button></div>'; }).join("") : '<span class="muted">None found.</span>';
      $("syMerged").innerHTML = s.merges.length ? "<h3>Merged</h3>" + s.merges.map(function (m) { return '<div class="item"><div class="grow"><b>' + esc(m.from) + "</b> was merged into <b>" + esc(m.to) + '</b><div class="muted">' + ago(m.at) + '</div></div><button class="btn small" data-unmerge="' + m.n + '">Undo merge</button></div>'; }).join("") : "";
      qa("[data-unmerge]").forEach(function (b) { b.onclick = function () { ask('<h2>Undo this merge?</h2><p class="small">Both records come back, each with its own studies. Studies added after the merge stay with the record that was kept.</p>', [{ label: "Undo merge", cls: "primary", run: function () { act("DELETE", "/api/sync/merge/" + b.getAttribute("data-unmerge"), undefined, "Merge undone"); } }, { label: "Cancel" }]); }; });
      qa("[data-notdup]").forEach(function (b) { b.onclick = function () { act("POST", "/api/sync/notduplicate", { key: b.getAttribute("data-notdup") }, "Noted"); }; });
      qa("[data-merge]").forEach(function (b) { b.onclick = function () { mergeDialog(s.duplicates[+b.getAttribute("data-merge")]); }; });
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
        return '<label><input type="radio" name="mk" value="' + p.uid + '"' + (i ? "" : " checked") + "> <b>Keep this record</b>" + line(p, "First name", "first", p.first) + line(p, "Last name", "last", p.last) + line(p, "Number", "number", p.number) + line(p, "Comment", "comment", p.comment) + '<div class="muted">Added ' + esc(day(p.created)) + "</div>" +
          (p.studies.map(function (s) { return '<div class="st"><b>' + esc(day(s.date)) + "</b> " + esc(s.description) + (s.comment ? "<div>" + esc(s.comment) + "</div>" : "") + '<div class="pics">' + s.images.filter(function (x) { return x.picture && pics++ < 12; }).map(function (x) { return '<div><img loading="lazy" alt="X-ray" src="/api/sync/image/' + x.uid + '"><span class="muted small">' + esc([x.teeth.length ? "teeth " + x.teeth.join(", ") : "", x.comment].filter(Boolean).join(" · ")) + "</span></div>"; }).join("") + '</div><div class="muted small">' + s.images.length + (s.images.length === 1 ? " image" : " images") + "</div></div>"; }).join("") || '<div class="st muted">No studies</div>') + "</label>";
      };
      $("dlg").classList.add("wide"); $("dlg").addEventListener("close", function () { this.classList.remove("wide"); }, { once: true });
      ask('<h2>Same person?</h2><p class="small">Compare the X-rays and details. Differences are marked. All studies move to the record you keep; you can undo this later.</p><div class="cmp small">' + list.map(col).join("") + "</div>", [{ label: "Merge", cls: "primary", run: function (dlg) {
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
  $("syBinGo").onclick = function loadBin() { api("GET", "/api/sync/bin").then(function (r) { $("syBin").innerHTML = r.items.length ? r.items.map(function (x) { return '<div class="item"><span class="chip">' + esc(x.kind) + '</span><div class="grow"><b>' + esc(x.label) + '</b><div class="muted small">' + esc(x.device) + (x.at ? ", " + ago(x.at) : "") + '</div></div><button class="btn small" data-back="' + x.uid + '">Put back</button></div>'; }).join("") : '<span class="muted">Nothing has been deleted.</span>'; qa("[data-back]").forEach(function (b) { b.onclick = function () { api("POST", "/api/sync/restore", { uid: b.getAttribute("data-back") }).then(function () { toast("Put back"); loadSync(); loadBin(); }, function (e) { toast(e.message, true); }); }; }); }).catch(function (e) { $("syBin").textContent = e.message; }); };

  // ---------- settings ----------
  function loadSettings() {
    api("GET", "/api/settings").then(function (s) { $("stWatch").checked = s.watch; $("stPics").checked = s.convertImages; $("stAfter").value = s.afterImport; $("stDays").value = s.keepDays; });
    api("GET", "/api/status").then(function (s) { status = s; var o = s.orthanc; $("srv").innerHTML = [["Engine", o.up ? "Orthanc " + o.version : "not running"], ["AE title", s.aet], ["DICOM port", s.dicomPort], ["Plugins", (s.plugins || []).join(", ") || "–"], ["Storage", s.disk ? s.disk.freeGB + " GB free of " + s.disk.totalGB + " GB" : "–"]].map(function (r) { return '<span class="k">' + r[0] + '</span><span class="v">' + esc(r[1]) + "</span><span></span>"; }).join(""); });
    api("GET", "/api/version").then(function (v) { $("hist").innerHTML = (v.history || []).slice().reverse().map(function (h) { return '<div class="item"><b>v' + esc(h.version) + '</b><span class="grow muted">' + esc(h.notes || "") + '</span><span class="muted small">' + new Date(h.since).toLocaleDateString("en-GB") + "</span></div>"; }).join("") || "–"; });
  }
  function saveSet() { api("PUT", "/api/settings", { watch: $("stWatch").checked, convertImages: $("stPics").checked, afterImport: $("stAfter").value, keepDays: +$("stDays").value }).then(function () { toast("Saved"); }); }
  ["stWatch", "stPics", "stAfter", "stDays"].forEach(function (id) { $(id).onchange = saveSet; });

  var first = location.hash.slice(1); show(first && document.querySelector('[data-view="' + first + '"]') ? first : "dash"); loadRecent(); loadActivity();
  setInterval(function () { if (!document.hidden && view === "sync" && !$("dlg").open) loadSync(); if (!document.hidden && view === "dash") { loadDash(); loadRecent(); loadActivity(); } }, 8000);
})();
