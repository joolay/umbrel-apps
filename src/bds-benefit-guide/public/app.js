(function () {
  "use strict";
  var $ = function (s) { return document.querySelector(s); }, esc = function (t) { return String(t == null ? "" : t).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); };
  var T = { list: [], sch: "", opt: "", year: "", ed: null, settings: null, view: "tables" };
  function api(p, m, b) { return fetch(p, { method: m || "GET", headers: b ? { "content-type": "application/json" } : {}, body: b ? JSON.stringify(b) : undefined }).then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok) throw new Error(j.message || "Something went wrong (" + r.status + ")"); return j; }); }); }
  function say(t, bad) { $("#msg").innerHTML = t ? '<div class="msg' + (bad ? " err" : "") + '">' + esc(t) + "</div>" : ""; }
  function load() { return api("api/tables").then(function (j) { T.list = j.tables; render(); }).catch(function (e) { say(e.message, true); }); }
  var KEY = '<span class="key k-covered">Covered</span><span class="key k-not">Not covered</span><span class="key k-custom">Custom amount</span>';
  function render() { if (T.view === "settings") return renderSettings(); if (T.ed) return renderEditor(); renderList(); }
  function uniq(a) { return a.filter(function (x, i) { return a.indexOf(x) === i; }); }
  function renderList() {
    var schs = uniq(T.list.map(function (t) { return t.scheme; })).sort(), h = '<div class="card" style="padding:14px"><label>Medical aid<select id="fs"><option value="">Choose a medical aid…</option>' + schs.map(function (s) { return '<option' + (s === T.sch ? " selected" : "") + ">" + esc(s) + "</option>"; }).join("") + "</select></label>";
    var of = T.list.filter(function (t) { return t.scheme === T.sch; }), opts = uniq(of.map(function (t) { return t.option; })).sort();
    if (T.sch) h += '<label>Plan<select id="fo"><option value="-">Choose a plan…</option>' + opts.map(function (o) { return '<option value="' + esc(o) + '"' + (o === T.opt ? " selected" : "") + ">" + esc(o || "All plans") + "</option>"; }).join("") + "</select></label>";
    var ys = T.opt === "-" ? [] : of.filter(function (t) { return t.option === T.opt; });
    if (T.sch && T.opt !== "-" && T.opt != null) h += '<label>Year<select id="fy"><option value="">Choose a year…</option>' + ys.map(function (t) { return '<option value="' + t.id + '"' + (t.id === T.year ? " selected" : "") + ">" + t.year + " (" + t.rows + " codes" + (t.file ? ", from " + esc(t.file) : "") + ")</option>"; }).join("") + "</select></label>";
    h += "</div>";
    if (!T.list.length) h += '<p class="hint">No tables yet. Upload a medical aid\'s PDF, Excel or CSV file, or start an empty table.</p>';
    $("#view").innerHTML = h;
    $("#fs").onchange = function () { T.sch = this.value; T.opt = "-"; T.year = ""; renderList(); };
    if ($("#fo")) $("#fo").onchange = function () { T.opt = this.value; T.year = ""; if (this.value !== "-") { var m = T.list.filter(function (t) { return t.scheme === T.sch && t.option === T.opt; }); if (m.length === 1) return open(m[0].id); } renderList(); };
    if ($("#fy")) $("#fy").onchange = function () { if (this.value) open(this.value); };
  }
  function open(id) { api("api/tables/" + id).then(function (t) { T.ed = { id: t.id, scheme: t.scheme, option: t.option, year: t.year, rows: t.rows, note: t.file ? "From the file " + t.file.name : "" }; T.year = id; render(); window.scrollTo(0, 0); }).catch(function (e) { say(e.message, true); }); }
  var STAT = [["covered", "Covered"], ["not", "Not covered"], ["custom", "Custom amount"]];
  function renderEditor() {
    var d = T.ed, q = (d.q || "").toLowerCase(), schs = uniq(T.list.map(function (t) { return t.scheme; }));
    var h = '<div class="card" style="padding:14px"><div class="row"><label>Medical aid<input id="e-s" list="sl" value="' + esc(d.scheme) + '"></label><label>Plan (empty = all plans)<input id="e-o" value="' + esc(d.option) + '"></label><label style="flex:0 1 90px">Year<input id="e-y" type="number" min="2000" max="2100" value="' + (d.year || "") + '"></label></div><datalist id="sl">' + schs.map(function (s) { return "<option>" + esc(s) + "</option>"; }).join("") + "</datalist>";
    h += '<p class="hint">Dentists only (practice number 054). Amounts in rand. ' + esc(d.note || "") + "</p>" + (d.warn ? '<div class="msg">' + esc(d.warn) + "</div>" : "") + "<div>" + KEY + '</div><div class="row" style="margin-top:6px"><label>Find a code<input id="e-q" placeholder="8101 or consultation" value="' + esc(d.q || "") + '"></label><button class="btn" id="e-add" type="button" style="flex:0 0 auto">Add a row</button></div></div>';
    h += '<div class="card wrap" style="padding:8px"><table class="tbl"><thead><tr><th style="width:68px">Code</th><th>Description</th><th style="width:130px">Cover</th><th style="width:96px">Paid (R)</th><th>Limitations</th><th></th></tr></thead><tbody>';
    d.rows.forEach(function (r, i) { if (q && (r.code + " " + r.desc).toLowerCase().indexOf(q) < 0) return; h += '<tr class="s-' + r.status + '" data-i="' + i + '"><td><input class="c-code" value="' + esc(r.code) + '" inputmode="numeric" maxlength="4"></td><td><input class="c-desc" value="' + esc(r.desc) + '"></td><td><select class="c-st">' + STAT.map(function (s) { return '<option value="' + s[0] + '"' + (r.status === s[0] ? " selected" : "") + ">" + s[1] + "</option>"; }).join("") + '</select></td><td><input class="c-amt" inputmode="decimal" value="' + (r.amount == null ? "" : r.amount) + '"' + (r.status === "not" ? " disabled" : "") + '></td><td><input class="c-rule" value="' + esc(r.rule) + '"></td><td><button class="btn c-del" type="button" aria-label="Delete row">✕</button></td></tr>'; });
    h += '</tbody></table></div><div class="row" style="margin:8px 0"><button class="btn primary" id="e-save" type="button">Save table</button><button class="btn" id="e-close" type="button">Close</button>' + (d.id ? '<button class="btn" id="e-del" type="button">Delete this table</button>' : "") + "</div>";
    $("#view").innerHTML = h; var v = $("#view");
    v.onchange = function (e) { grab(); if (e.target.classList.contains("c-st")) renderEditor(); };
    $("#e-q").oninput = function () { grab(); T.ed.q = this.value; var pos = this.selectionStart; renderEditor(); var n = $("#e-q"); n.focus(); n.setSelectionRange(pos, pos); };
    $("#e-add").onclick = function () { grab(); T.ed.q = ""; T.ed.rows.unshift({ code: "", desc: "", status: "custom", amount: null, rule: "" }); renderEditor(); };
    v.onclick = function (e) { if (e.target.classList.contains("c-del")) { grab(); var i = +e.target.closest("tr").dataset.i; T.ed.rows.splice(i, 1); renderEditor(); } };
    $("#e-close").onclick = function () { T.ed = null; T.opt = "-"; say(""); render(); };
    if ($("#e-del")) $("#e-del").onclick = function () { if (!confirm("Delete this table and its original file?")) return; api("api/tables/" + d.id, "DELETE").then(function () { T.ed = null; T.sch = ""; return load(); }).catch(function (e) { say(e.message, true); }); };
    $("#e-save").onclick = function () { grab(); api("api/tables", "PUT", { id: d.id, draftId: d.draftId, scheme: d.scheme, option: d.option, year: d.year, rows: d.rows }).then(function (t) { d.id = t.id; d.draftId = ""; say("Saved. BDS Database shows this table within a minute."); return load(); }).catch(function (e) { say(e.message, true); }); };
  }
  function grab() {
    var d = T.ed; if (!d || !$("#e-s")) return; d.scheme = $("#e-s").value; d.option = $("#e-o").value; d.year = +$("#e-y").value || "";
    document.querySelectorAll("#view tbody tr").forEach(function (tr) { var r = d.rows[+tr.dataset.i]; if (!r) return; r.code = tr.querySelector(".c-code").value.trim(); r.desc = tr.querySelector(".c-desc").value; r.status = tr.querySelector(".c-st").value; var a = tr.querySelector(".c-amt").value.trim(); r.amount = r.status === "not" || a === "" ? null : a; r.rule = tr.querySelector(".c-rule").value; });
  }
  function renderSettings() {
    var s = T.settings || {};
    $("#view").innerHTML = '<div class="card" style="padding:14px"><b>Reading PDFs and unusual files</b><p class="hint">CSV and Excel files with columns such as code, description, amount, cover and rule are read without AI. PDFs and other layouts are read by Claude using your own Anthropic key, kept only in this app and never shown again. Whatever it reads is a draft that you check before saving.</p>' +
      '<label>Anthropic API key ' + (s.hasKey ? "(saved, ends in " + esc(s.last4) + ")" : "(none yet)") + '<input id="k" type="password" autocomplete="off" placeholder="' + (s.hasKey ? "Type a new key to replace it" : "sk-ant-…") + '"></label><label>Model<input id="m" value="' + esc(s.model || "") + '"></label><div class="row"><button class="btn primary" id="ks" type="button">Save</button>' + (s.hasKey ? '<button class="btn" id="kc" type="button">Remove the key</button>' : "") + '<button class="btn" id="kb" type="button">Back</button></div></div>';
    $("#ks").onclick = function () { api("api/settings", "PUT", { apiKey: $("#k").value, model: $("#m").value }).then(function (j) { T.settings = j; say("Saved."); renderSettings(); }).catch(function (e) { say(e.message, true); }); };
    if ($("#kc")) $("#kc").onclick = function () { api("api/settings", "PUT", { clearKey: true }).then(function (j) { T.settings = j; renderSettings(); }); };
    $("#kb").onclick = function () { T.view = "tables"; say(""); render(); };
  }
  $("#set").onclick = function () { api("api/settings").then(function (j) { T.settings = j; T.view = "settings"; T.ed = null; render(); }); };
  $("#new").onclick = function () { T.view = "tables"; T.ed = { scheme: "", option: "", year: new Date().getFullYear(), rows: [{ code: "", desc: "", status: "custom", amount: null, rule: "" }] }; say(""); render(); };
  $("#file").onchange = function () {
    var f = this.files[0]; this.value = ""; if (!f) return; if (f.size > 25e6) return say("That file is too large (25 MB at most).", true);
    say("Reading " + f.name + "… a PDF can take a minute or two."); T.view = "tables";
    var fr = new FileReader(); fr.onload = function () { var b64 = String(fr.result).split(",")[1] || "";
      api("api/import", "POST", { name: f.name, type: f.type, data: b64 }).then(function (d) {
        T.ed = { draftId: d.draftId, scheme: d.scheme, option: d.option, year: d.year || new Date().getFullYear(), rows: d.rows, note: (d.via === "ai" ? "Read by AI from " : "Read from ") + f.name + " (" + d.rows.length + " codes). ", warn: [d.notes, d.skipped ? d.skipped + " rows for other disciplines were left out." : "", !d.scheme ? "The file does not say which medical aid it is for." : "", !d.year ? "The file does not say the year." : ""].filter(Boolean).join(" ") };
        say("Check the table, fill in anything missing and press Save table."); render(); window.scrollTo(0, 0);
      }).catch(function (e) { say(e.message, true); }); };
    fr.readAsDataURL(f);
  };
  $("#upl").onclick = function () { $("#file").click(); };
  load();
})();
