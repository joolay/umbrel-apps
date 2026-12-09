(function () {
  "use strict";
  var S = null, ver = null, tab = "watches", settings = false, poll = 0, chatQ = "", chatF = "all", lastBusy = 0;
  var main = document.getElementById("main"), dlg = document.getElementById("dlg");
  var gear = document.querySelector("[data-settings]"), menubar = document.querySelector(".menubar");
  var token = function () { try { return localStorage.getItem("gd.token") || sessionStorage.getItem("gd.token") || ""; } catch (e) { return ""; } };

  // The page talks only to its own server. The design preview swaps in a pretend server (window.__TRIAGE_DEMO__) so it can show sample data.
  function api(method, path, body) {
    if (window.__TRIAGE_DEMO__) return window.__TRIAGE_DEMO__(method, path, body || {});
    var h = {}; if (token()) h["x-gd-token"] = token(); if (method !== "GET") h["content-type"] = "application/json";
    return fetch(path.replace(/^\//, ""), { method: method, headers: h, body: method === "GET" ? undefined : JSON.stringify(body || {}) }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) { if (r.ok) return j; var e = new Error(j.message || "Error " + r.status); e.status = r.status; throw e; });
    });
  }
  var QA = window.JZQuick ? JZQuick({ app: "whatsapp-triage", name: "Comms Triage", request: api }) : null;
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return "&#" + c.charCodeAt(0) + ";"; }); }
  function pref(k) { return S && S.user && S.user.prefs ? S.user.prefs[k] : undefined; }
  function el(id) { return document.getElementById(id); }
  function toast(msg) { var t = document.createElement("div"); t.className = "toast"; t.textContent = msg; document.body.appendChild(t); setTimeout(function () { t.remove(); }, 3500); }
  var oops = function (e) { if (e.status === 401) location.reload(); else toast(e.message); };

  // Dates follow the account's regional settings: DD/MM/YYYY and 24-hour unless the account says otherwise.
  function when(t) {
    if (!t) return "never";
    var d = new Date(t < 1e12 ? t * 1000 : t), p = function (n) { return (n < 10 ? "0" : "") + n; }, f = pref("dateFormat") || "DD/MM/YYYY";
    var date = f.replace("YYYY", d.getFullYear()).replace("MM", p(d.getMonth() + 1)).replace("DD", p(d.getDate()));
    var time = String(pref("timeFormat") || "24").indexOf("12") === 0 ? d.toLocaleTimeString("en-ZA", { hour: "numeric", minute: "2-digit", hour12: true }) : p(d.getHours()) + ":" + p(d.getMinutes());
    var today = new Date(); if (d.toDateString() === today.toDateString()) return "today " + time;
    return date + " " + time;
  }
  var ICON = {
    bell: '<svg viewBox="0 0 24 24"><path d="M6 9a6 6 0 1 1 12 0c0 6 2.5 7.5 2.5 7.5h-17S6 15 6 9z"/><path d="M10 20a2 2 0 0 0 4 0"/></svg>',
    chat: '<svg viewBox="0 0 24 24"><path d="M4 5h16v11H9l-5 4z"/></svg>',
    eye: '<svg viewBox="0 0 24 24"><path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>'
  };
  function empty(icon, title, text) { return '<section class="card tg-empty">' + (ICON[icon] || "") + "<h2>" + esc(title) + '</h2><p class="muted">' + esc(text) + "</p></section>"; }

  // Opening a tab, Settings or a dialog always closes whatever is open first (open pane, dialogs inside it).
  function closeAll() { if (dlg.open) dlg.close(); dlg.innerHTML = ""; settings = false; if (gear) gear.setAttribute("aria-pressed", "false"); }

  /* ---------- names ---------- */
  function chatOf(jid) { return (S.chats || []).filter(function (c) { return c.jid === jid; })[0]; }
  function chatName(jid) { var c = chatOf(jid); return c && c.name ? c.name : String(jid).split("@")[0].replace(/^gmail:/, ""); }
  function ruleLine(r) {
    var s = r.scope, where = s.mode === "chats" ? (s.chats.length === 1 ? chatName(s.chats[0]) : s.chats.length + " chats") : (s.kinds === "groups" ? "all groups" : s.kinds === "direct" ? "all one-to-one chats" : "all groups and conversations");
    var what = r.topic.presets.map(function (p) { return (S.presets[p] || p).toLowerCase(); }).concat(r.topic.words.slice(0, 3)).join(", ") || (r.topic.describe ? "“" + r.topic.describe.slice(0, 50) + "”" : "anything");
    return what + " in " + where;
  }
  var MODE = { keywords: "Words only", both: "Words + smart check", ai: "Smart check only" };

  /* ---------- status ---------- */
  function waChip() {
    var w = S.wa, m = { open: ["ok", "WhatsApp linked"], connecting: ["warn", "Connecting…"], qr: ["warn", "Waiting for you to link"], closed: ["warn", "Reconnecting…"], logged_out: ["bad", "WhatsApp unlinked"], idle: ["bad", "WhatsApp not linked"] }[w.state] || ["bad", w.state];
    return '<span class="chip ' + m[0] + '"><i class="tg-dot ' + m[0] + '"></i>' + m[1] + "</span>";
  }
  function statusCard() {
    var ch = S.channels || [], chips = waChip() +
      (ch.indexOf("telegram") >= 0 ? '<span class="chip ok">Telegram</span>' : "") + (ch.indexOf("ntfy") >= 0 ? '<span class="chip ok">ntfy</span>' : "") +
      (ch.length ? "" : '<span class="chip warn">No notifications set up</span>') +
      '<span class="chip">' + (S.ai.available ? "Smart check: " + esc(S.ai.backend) : "Smart check off") + "</span>";
    var warn = S.wa.error ? '<p class="tg-note">' + esc(S.wa.error) + "</p>" : "";
    if (S.notifyErrors && S.notifyErrors.length) warn += '<p class="tg-note">Last alert couldn’t be delivered: ' + esc(S.notifyErrors.join("; ")) + "</p>";
    return '<section class="card" id="statusCard"><div class="tg-head"><div class="tg-chips">' + chips + '</div><span class="muted">' + (S.stats.lastAlertAt ? "Last alert " + when(S.stats.lastAlertAt) : "No alerts yet") + "</span></div>" + warn + "</section>";
  }

  /* ---------- watches ---------- */
  function renderWatches() {
    var h = statusCard();
    if (S.wa.state !== "open" && !S.wa.linked) h += '<section class="card"><h2>Link your WhatsApp first</h2><p class="muted">This is read-only: it can read new messages but never send, reply or mark anything as read.</p><div class="tg-acts"><button class="btn primary" data-open-settings>Link WhatsApp</button></div></section>';
    h += '<section class="card"><h2>Tell it in words</h2><div class="tg-say"><input class="f" id="say" placeholder="e.g. watch the Berea Dental group for anything dental" autocomplete="off" aria-label="Describe what to watch"><button class="btn primary" data-say>Draft it</button></div>' +
      '<div class="tg-ex"><button class="chip" data-eg="Watch all groups and conversations for water or electricity updates">Water and electricity, everywhere</button><button class="chip" data-eg="Watch the dental group for anything dental">One group, one topic</button></div></section>';
    h += '<section class="card"><div class="tg-head"><h2>Your watches</h2><button class="btn small" data-new>New watch</button></div>';
    if (!S.rules.length) h += '<p class="muted">Nothing is being watched yet. Describe one above, or tap New watch.</p>';
    S.rules.forEach(function (r) {
      var muted = r.muteUntil && r.muteUntil > Date.now();
      h += '<div class="tg-row' + (r.enabled && !muted ? "" : " tg-off") + '"><div class="tg-main"><strong>' + esc(r.name) + "</strong><small>" + esc(ruleLine(r)) + '</small><div class="tg-chips" style="margin-top:6px"><span class="chip">' + MODE[r.mode] + '</span><span class="chip">' + (r.detail === "snippet" ? "With a snippet" : "Short alerts") + "</span>" + (r.priority !== "normal" ? '<span class="chip ' + (r.priority === "urgent" ? "bad" : "") + '">' + r.priority + "</span>" : "") + (muted ? '<span class="chip warn">Paused until ' + when(r.muteUntil) + "</span>" : "") + (r.enabled ? "" : '<span class="chip warn">Off</span>') + '</div></div><div class="tg-acts" style="margin:0"><button class="btn small" data-edit="' + esc(r.id) + '">Edit</button><button class="btn small" data-pause="' + esc(r.id) + '">' + (muted ? "Resume" : "Pause") + '</button><button class="btn small" data-toggle="' + esc(r.id) + '">' + (r.enabled ? "Turn off" : "Turn on") + "</button></div></div>";
    });
    return h + "</section>";
  }

  /* ---------- the watch editor ---------- */
  function blankRule() { return { id: "", name: "", enabled: true, scope: { mode: "all", sources: ["whatsapp"], chats: [], kinds: "both", exclude: [] }, topic: { presets: [], words: [], describe: "" }, mode: S.ai.available ? "both" : "keywords", detail: (S.settings && S.settings.defaultDetail) || "minimal", priority: "normal", notify: [], cooldownMin: 5 }; }
  function sel(id, val, opts, dis) { return '<select class="f" id="' + id + '">' + opts.map(function (o) { return '<option value="' + o[0] + '"' + (o[0] === val ? " selected" : "") + (dis && dis.indexOf(o[0]) >= 0 ? " disabled" : "") + ">" + o[1] + "</option>"; }).join("") + "</select>"; }
  function openRule(rule, notes) {
    closeAll();
    var r = JSON.parse(JSON.stringify(rule)), aiOff = !S.ai.available, chats = (S.chats || []).filter(function (c) { return c.source === "whatsapp" && !c.never; });
    var h = "<h2>" + (r.id ? "Edit watch" : "New watch") + "</h2>" + (notes && notes.length ? '<p class="tg-note">' + notes.map(esc).join(" ") + "</p>" : "") +
      '<label class="f">Name<input class="f" id="rName" maxlength="80" value="' + esc(r.name) + '" placeholder="e.g. Dental messages"></label>' +
      '<h3>Where</h3><div class="tg-seg"><button class="btn small" data-scope="all" aria-pressed="' + (r.scope.mode === "all") + '">All chats</button><button class="btn small" data-scope="chats" aria-pressed="' + (r.scope.mode === "chats") + '">Chosen chats</button></div>' +
      '<div id="scAll"' + (r.scope.mode === "all" ? "" : " hidden") + ">" + '<label class="f">Which ones' + sel("rKinds", r.scope.kinds, [["both", "Groups and conversations"], ["groups", "Groups only"], ["direct", "One-to-one chats only"]]) + "</label></div>" +
      '<div id="scPick"' + (r.scope.mode === "chats" ? "" : " hidden") + '><input class="f" id="pickQ" placeholder="Search chats" autocomplete="off"><div class="tg-pick" id="pickList">' + pickList(chats, r.scope.chats, "") + "</div></div>" +
      '<h3>What to watch for</h3><div class="tg-checks" id="rPresets">' + Object.keys(S.presets).map(function (k) { return '<label><input type="checkbox" value="' + k + '"' + (r.topic.presets.indexOf(k) >= 0 ? " checked" : "") + "> " + esc(S.presets[k]) + "</label>"; }).join("") + "</div>" +
      '<label class="f">Your own words (separate with commas)<input class="f" id="rWords" value="' + esc(r.topic.words.join(", ")) + '" placeholder="e.g. invoice, break-in, suspicious car"></label>' +
      '<label class="f">Or describe it in a sentence (for the smart check)<textarea class="f" id="rDesc" maxlength="400" placeholder="e.g. anything about a patient emergency or a cancelled appointment"' + (aiOff ? " disabled" : "") + ">" + esc(r.topic.describe) + "</textarea></label>" + (aiOff ? '<p class="muted">Switch the smart check on in Settings to use this.</p>' : "") +
      '<div class="tg-two"><label class="f">How it checks' + sel("rMode", aiOff && r.mode !== "keywords" ? "keywords" : r.mode, [["keywords", MODE.keywords], ["both", MODE.both], ["ai", MODE.ai]], aiOff ? ["both", "ai"] : []) + '</label><label class="f">What the alert shows' + sel("rDetail", r.detail, [["minimal", "Who and where only"], ["snippet", "Plus a snippet of the message"]]) + "</label></div>" +
      '<div class="tg-two"><label class="f">How loud' + sel("rPrio", r.priority, [["normal", "Normal"], ["urgent", "Urgent (always buzzes)"], ["silent", "Silent"]]) + '</label><label class="f">Wait between alerts (minutes)<input class="f" id="rCool" type="number" min="0" max="1440" value="' + r.cooldownMin + '"></label></div>' +
      '<h3>Send it to</h3><div class="tg-checks" id="rNotify"><label><input type="checkbox" value="telegram"' + (r.notify.indexOf("telegram") >= 0 ? " checked" : "") + "> Telegram</label><label><input type=\"checkbox\" value=\"ntfy\"" + (r.notify.indexOf("ntfy") >= 0 ? " checked" : "") + "> ntfy</label></div><p class=\"muted\">None ticked means every channel that is set up.</p>" +
      '<div class="tg-try" id="tryBox"></div>' +
      '<div class="tg-sticky"><button class="btn" data-try>Try it on the last 7 days</button><button class="btn primary" data-save>Save</button><button class="btn" data-close>Cancel</button>' + (r.id ? '<button class="btn danger" data-del="' + esc(r.id) + '">Delete</button>' : "") + "</div>";
    dlg.innerHTML = h; dlg.dataset.rule = JSON.stringify({ id: r.id, enabled: r.enabled, scope: r.scope, created: r.created }); dlg.dataset.mode = r.scope.mode;
    dlg.showModal();
  }
  function pickList(chats, picked, q) {
    q = (q || "").toLowerCase();
    var list = chats.filter(function (c) { return !q || (c.name || c.jid).toLowerCase().indexOf(q) >= 0; }).slice(0, 150);
    return list.length ? list.map(function (c) { return '<label><input type="checkbox" data-jid="' + esc(c.jid) + '"' + (picked.indexOf(c.jid) >= 0 ? " checked" : "") + "> " + esc(c.name || c.jid.split("@")[0]) + ' <small class="muted">' + (c.group ? "group" : "person") + "</small></label>"; }).join("") : '<p class="muted" style="padding:10px">No chats yet. They appear as messages arrive.</p>';
  }
  function collect() {
    var base = JSON.parse(dlg.dataset.rule || "{}"), mode = dlg.dataset.mode || "all", jids = [];
    dlg.querySelectorAll("#pickList input[data-jid]").forEach(function (i) { if (i.checked) jids.push(i.getAttribute("data-jid")); });
    // chats ticked earlier but filtered out of the list by the search box stay ticked
    ((base.scope && base.scope.chats) || []).forEach(function (j) { if (jids.indexOf(j) < 0 && !dlg.querySelector('#pickList input[data-jid="' + j.replace(/"/g, "") + '"]')) jids.push(j); });
    var presets = [], notify = [];
    dlg.querySelectorAll("#rPresets input:checked").forEach(function (i) { presets.push(i.value); });
    dlg.querySelectorAll("#rNotify input:checked").forEach(function (i) { notify.push(i.value); });
    return { id: base.id || "", enabled: base.enabled !== false, created: base.created, name: el("rName").value, scope: { mode: mode, sources: ["whatsapp"], chats: mode === "chats" ? jids : [], kinds: el("rKinds").value, exclude: [] },
      topic: { presets: presets, words: el("rWords").value.split(","), describe: el("rDesc").value }, mode: el("rMode").value, detail: el("rDetail").value, priority: el("rPrio").value, notify: notify, cooldownMin: +el("rCool").value };
  }

  /* ---------- alerts and chats ---------- */
  function renderAlerts() {
    if (!S.alerts.length) return statusCard() + empty("bell", "No alerts yet", "When something you asked to watch for is spoken about, it shows up here and is sent to your phone.");
    var h = statusCard() + '<section class="card"><h2>Recent alerts</h2>';
    S.alerts.forEach(function (a) {
      h += '<div class="tg-row"><div class="tg-main"><strong>' + (a.urgent ? '<span class="chip bad">Urgent</span> ' : "") + esc(a.ruleName) + "</strong><small>" + esc((a.senderName && a.senderName !== a.chatName ? a.senderName + " in " : "") + (a.chatName || "a chat")) + "</small>" + (a.reason ? '<small>' + esc(a.reason) + "</small>" : "") + (a.snippet ? '<small>“' + esc(a.snippet) + "”</small>" : "") + '</div><div class="tg-time">' + when(a.ts) + (a.sent ? "<br>sent: " + esc(a.sent.replace(/,/g, ", ")) : "<br>not sent") + "</div></div>";
    });
    return h + "</section>";
  }
  function renderChats() {
    var q = chatQ.toLowerCase(), list = (S.chats || []).filter(function (c) {
      if (chatF === "groups" && !c.group) return false; if (chatF === "people" && c.group) return false; if (chatF === "never" && !c.never) return false;
      return !q || (c.name || c.jid).toLowerCase().indexOf(q) >= 0;
    });
    var h = statusCard() + '<section class="card"><div class="tg-filter"><input class="f" id="chatQ" type="search" placeholder="Search chats" value="' + esc(chatQ) + '" autocomplete="off" aria-label="Search chats">' +
      ["all", "groups", "people", "never"].map(function (f) { return '<button class="btn small" data-cf="' + f + '" aria-pressed="' + (chatF === f) + '">' + { all: "All", groups: "Groups", people: "People", never: "Never stored" }[f] + "</button>"; }).join("") + "</div>";
    if (!(S.chats || []).length) return h + '<p class="muted" style="margin-top:10px">No chats yet. Once WhatsApp is linked they appear here as messages arrive.</p></section>';
    h += '<p class="muted" style="margin-top:10px">“Never store” drops a chat at the door: nothing from it is kept or checked, and what was kept is deleted.</p>';
    list.slice(0, 200).forEach(function (c) {
      h += '<div class="tg-row' + (c.never ? " tg-off" : "") + '"><div class="tg-main"><strong>' + esc(c.name || c.jid.split("@")[0]) + "</strong><small>" + (c.group ? "Group" : "Person") + (c.ts ? " · last message " + when(c.ts) : "") + (c.n ? " · " + c.n + " kept" : "") + '</small></div><div class="tg-acts" style="margin:0">' + (c.never ? "" : '<button class="btn small" data-watch="' + esc(c.jid) + '">Watch</button>') + '<button class="btn small" data-never="' + esc(c.jid) + '" data-on="' + (c.never ? 0 : 1) + '">' + (c.never ? "Store again" : "Never store") + "</button></div></div>";
    });
    if (list.length > 200) h += '<p class="muted">Showing 200 of ' + list.length + ". Search to narrow it down.</p>";
    if (!list.length) h += '<p class="muted">No chats match.</p>';
    return h + "</section>";
  }

  /* ---------- settings ---------- */
  function waCard() {
    var w = S.wa, h = "<h2>WhatsApp</h2>";
    if (w.state === "open") return h + '<p><span class="chip ok"><i class="tg-dot ok"></i>Linked' + (w.me ? " as +" + esc(w.me) : "") + '</span></p><p class="muted">Read-only: this app can read new messages as a linked device. It never sends, replies, reacts or marks anything as read, and your phone keeps buzzing as normal.</p><div class="tg-acts"><button class="btn danger" data-unlink>Unlink</button></div>';
    h += '<p class="muted">On your phone: WhatsApp › Settings › Linked devices › Link a device. Then scan the code, or choose “Link with phone number instead” and type the code below.</p>';
    if (w.qr) h += '<img class="tg-qr" alt="QR code to scan from WhatsApp" src="' + esc(w.qr) + '">';
    if (w.pairingCode) h += '<span class="tg-code">' + esc(w.pairingCode.replace(/^(.{4})(.+)$/, "$1-$2")) + "</span><p class=\"muted\" style=\"text-align:center\">Type this code in WhatsApp when it asks.</p>";
    if (w.state === "connecting" || w.state === "closed") h += '<p class="muted">' + (w.state === "closed" ? "Reconnecting…" : "Connecting…") + "</p>";
    if (w.error) h += '<p class="tg-note">' + esc(w.error) + "</p>";
    h += '<div class="tg-acts"><button class="btn primary" data-link>' + (w.qr || w.state === "connecting" ? "Get a new code" : "Link WhatsApp") + '</button></div><label class="f">Or link with your phone number instead (with country code)<input class="f" id="phone" inputmode="tel" placeholder="27 82 123 4567" autocomplete="off"></label><div class="tg-acts"><button class="btn" data-link-phone>Get a pairing code</button></div>' +
      '<p class="tg-note">This uses WhatsApp’s linked-device system through an unofficial library. It breaks the WhatsApp terms of use, and WhatsApp can occasionally stop it working or restrict the number. It only ever reads, which keeps that risk low.</p>';
    return h;
  }
  function renderSettings() {
    var st = S.settings, tg = st.telegram, nt = st.ntfy, a = st.ai, h = '<section class="card" id="waCard">' + waCard() + "</section>";
    h += '<section class="card"><h2>Telegram</h2><p class="muted">Create a bot with @BotFather in Telegram, paste its token here, then pair this chat.</p>' +
      '<label class="f">Bot token<input class="f" id="tgToken" type="password" autocomplete="off" placeholder="' + (tg.configured ? "Saved (leave blank to keep)" : "123456:ABC…") + '"></label>' +
      '<div class="tg-acts"><button class="btn" data-tg-save>Save token</button>' + (tg.configured ? '<button class="btn" data-tg-pair>Pair my Telegram</button><button class="btn danger" data-tg-remove>Remove</button>' : "") + '</div><div id="tgStatus">' + tgStatus() + "</div></section>";
    h += '<section class="card"><h2>ntfy</h2><p class="muted">Free push notifications. Use ntfy.sh with a long, hard-to-guess topic name, or your own ntfy server.</p><div class="tg-two"><label class="f">Server<input class="f" id="ntUrl" value="' + esc(nt.url) + '"></label><label class="f">Topic<input class="f" id="ntTopic" value="' + esc(nt.topic) + '" placeholder="e.g. joolz-triage-7f3k9"></label></div>' +
      '<label class="f">Access token (only if your server needs one)<input class="f" id="ntToken" type="password" autocomplete="off" placeholder="' + (nt.hasToken ? "Saved (leave blank to keep)" : "") + '"></label><div class="tg-acts"><button class="btn" data-nt-save>Save ntfy</button>' + (nt.configured ? '<button class="btn danger" data-nt-remove>Remove</button>' : "") + "</div></section>";
    h += '<section class="card"><h2>Alerts</h2><div class="tg-acts" style="margin:0 0 8px"><button class="btn" data-test>Send a test alert</button></div><label class="f">Default for new watches' + sel("sDetail", st.defaultDetail, [["minimal", "Who and where only"], ["snippet", "Plus a snippet of the message"]]) + "</label>" +
      '<label class="tg-checks" style="margin-top:12px"><span><input type="checkbox" id="qOn"' + (st.quiet.on ? " checked" : "") + '> Quiet hours: normal alerts arrive silently (urgent ones still buzz)</span></label><div class="tg-two"><label class="f">From<input class="f" id="qFrom" type="time" value="' + esc(st.quiet.from) + '"></label><label class="f">To<input class="f" id="qTo" type="time" value="' + esc(st.quiet.to) + '"></label></div><div class="tg-acts"><button class="btn" data-alerts-save>Save</button></div></section>';
    h += '<section class="card"><h2>Smart check</h2><p class="muted">Optional. A watch can also use a model to judge whether a message really matches, instead of only looking for words.</p><label class="f">Use' + sel("aiBackend", a.backend, [["none", "Off (words only)"], ["claude", "Claude (message text is sent to Anthropic)"], ["ollama", "Ollama on my server (stays private)"]]) + "</label>" +
      '<div id="aiClaude"' + (a.backend === "claude" ? "" : " hidden") + '><label class="f">Anthropic API key<input class="f" id="aiKey" type="password" autocomplete="off" placeholder="' + (a.hasKey ? "Saved (leave blank to keep)" : "sk-ant-…") + '"></label><label class="f">Model<input class="f" id="aiModel" value="' + esc(a.model) + '"></label></div>' +
      '<div id="aiOllama"' + (a.backend === "ollama" ? "" : " hidden") + '><div class="tg-two"><label class="f">Ollama address<input class="f" id="aiOUrl" value="' + esc(a.ollamaUrl) + '"></label><label class="f">Model<input class="f" id="aiOModel" value="' + esc(a.ollamaModel) + '"></label></div></div>' +
      (S.ai.lastError ? '<p class="tg-note">Last smart check failed: ' + esc(S.ai.lastError) + " (watches fall back to words).</p>" : "") + '<div class="tg-acts"><button class="btn" data-ai-save>Save</button>' + (a.hasKey ? '<button class="btn danger" data-ai-clear>Remove key</button>' : "") + "</div></section>";
    h += '<section class="card"><h2>Privacy</h2><p class="muted">Message text is kept on your Umbrel only so a new watch can be tried on recent messages, then deleted. ' + S.stats.messages + " message" + (S.stats.messages === 1 ? "" : "s") + " kept now" + (S.stats.since ? ", the oldest from " + when(S.stats.since) : "") + '.</p><label class="f">Keep message text for (days)<input class="f" id="sKeep" type="number" min="1" max="90" value="' + st.retentionDays + '"></label><div class="tg-acts"><button class="btn" data-keep-save>Save</button></div><p class="muted" style="margin-top:10px">Chats you never want stored are set in the Chats tab.</p></section>';
    h += '<section class="card"><h2>Account</h2><div class="tg-acts" style="margin:0"><button class="btn" data-quick>Quick Access (PIN or pattern)</button></div></section>';
    h += '<section class="card"><h2>Version history</h2>' + (((ver && ver.history) || []).slice().reverse().map(function (x) { return '<p class="muted"><b>v' + esc(x.version) + "</b> " + when(x.since) + (x.notes ? "<br>" + esc(x.notes) : "") + "</p>"; }).join("") || '<p class="muted">No history yet.</p>') + "</section>";
    return h;
  }
  function tgStatus() {
    var tg = S.settings.telegram;
    if (!tg.configured) return "";
    if (tg.paired) return '<p><span class="chip ok"><i class="tg-dot ok"></i>Paired' + (tg.botName ? " with @" + esc(tg.botName) : "") + '</span></p><p class="muted">Send /help to your bot to see what it understands, for example “watch all groups for water or electricity”.</p>';
    if (tg.pairCode) return '<p class="tg-note">In Telegram, open your bot' + (tg.botName ? " (@" + esc(tg.botName) + ")" : "") + " and send this exactly:</p><span class=\"tg-code\" style=\"letter-spacing:.05em;font-size:1.3rem\">/start " + esc(tg.pairCode) + "</span>";
    return '<p class="muted">Token saved. Tap “Pair my Telegram” to connect this chat.</p>';
  }

  /* ---------- drawing ---------- */
  function render() {
    if (!S) return;
    menubar.querySelectorAll("[data-tab]").forEach(function (b) { b.setAttribute("aria-selected", String(!settings && b.getAttribute("data-tab") === tab)); });
    if (gear) gear.setAttribute("aria-pressed", String(settings));
    main.innerHTML = settings ? renderSettings() : tab === "alerts" ? renderAlerts() : tab === "chats" ? renderChats() : renderWatches();
    if (!settings && tab === "chats") { var q = el("chatQ"); if (q && chatQ) { q.focus(); q.setSelectionRange(chatQ.length, chatQ.length); } }
  }
  // While the link is being made, only the link card refreshes, so nothing the owner is typing elsewhere is lost.
  function refreshLive() {
    var c = el("waCard"); if (c && settings) c.innerHTML = waCard();
    var t = el("tgStatus"); if (t && settings) t.innerHTML = tgStatus();
    var s = el("statusCard"); if (s && !settings) { var tmp = document.createElement("div"); tmp.innerHTML = statusCard(); s.replaceWith(tmp.firstChild); }
  }
  function load(first) {
    return api("GET", "api/state").then(function (j) {
      var prevRules = S && JSON.stringify(S.rules), prevAlerts = S && S.alerts.length, wasSettings = settings;
      S = j;
      if (first) {
        var mine = pref("whatsapp-triage") || {};
        if (window.JZTheme && mine.theme !== undefined) JZTheme.set(mine.theme, true);
        if (window.JZBar) JZBar.setUser({ name: S.user.name });
        if (mine.tab && ["watches", "alerts", "chats"].indexOf(mine.tab) >= 0) tab = mine.tab;
        if (QA) QA.offer();
        render();
      } else if (dlg.open) { /* leave an open form alone */ }
      else if (settings || (el("say") && el("say").value)) refreshLive();
      else if (prevRules !== JSON.stringify(S.rules) || prevAlerts !== S.alerts.length || wasSettings) render(); else refreshLive();
    }).catch(oops);
  }
  function schedule() {
    clearTimeout(poll);
    var busy = S && (S.wa.state === "connecting" || S.wa.state === "qr" || (S.settings.telegram.configured && !S.settings.telegram.paired && S.settings.telegram.pairCode));
    poll = setTimeout(function () { if (document.hidden) return schedule(); load().then(schedule); }, busy ? 3000 : 20000);
  }
  function post(path, body, ok) { return api("POST", path, body).then(function (j) { if (ok) toast(ok); return load().then(function () { render(); return j; }); }).catch(oops); }
  function ask(text, label, fn) {
    closeAll(); dlg.innerHTML = "<h2>Are you sure?</h2><p>" + esc(text) + '</p><div class="tg-sticky"><button class="btn danger" data-yes>' + esc(label) + '</button><button class="btn" data-close>Cancel</button></div>';
    dlg.showModal(); dlg.querySelector("[data-yes]").onclick = function () { dlg.close(); fn(); };
  }

  /* ---------- clicks ---------- */
  document.addEventListener("click", function (e) {
    var t = e.target.closest("[data-tab],[data-settings],[data-open-settings],[data-say],[data-eg],[data-new],[data-edit],[data-pause],[data-toggle],[data-scope],[data-try],[data-save],[data-close],[data-del],[data-cf],[data-watch],[data-never],[data-link],[data-link-phone],[data-unlink],[data-tg-save],[data-tg-pair],[data-tg-remove],[data-nt-save],[data-nt-remove],[data-test],[data-alerts-save],[data-ai-save],[data-ai-clear],[data-keep-save],[data-quick]");
    if (!t) return;
    var v = function (n) { return t.getAttribute("data-" + n); };
    if (t.hasAttribute("data-tab")) { closeAll(); tab = v("tab"); render(); api("POST", "api/prefs", { tab: tab }).catch(function () {}); }
    else if (t.hasAttribute("data-settings")) { var open = !settings; closeAll(); settings = open; render(); }
    else if (t.hasAttribute("data-open-settings")) { closeAll(); settings = true; render(); }
    else if (t.hasAttribute("data-eg")) { el("say").value = v("eg"); el("say").focus(); }
    else if (t.hasAttribute("data-say")) {
      var text = el("say").value.trim(); if (!text) return toast("Type what you want watched first.");
      api("POST", "api/draft", { text: text }).then(function (d) { var notes = d.notes.slice(); if (d.needs.indexOf("topic") >= 0) notes.push("I couldn’t tell what to watch for. Pick a topic below."); if (d.needs.indexOf("chat") >= 0) notes.push("Pick which chat you meant."); openRule(d.rule, notes); }).catch(oops);
    }
    else if (t.hasAttribute("data-new")) openRule(blankRule());
    else if (t.hasAttribute("data-edit")) openRule(S.rules.filter(function (r) { return r.id === v("edit"); })[0]);
    else if (t.hasAttribute("data-pause")) { var r = S.rules.filter(function (x) { return x.id === v("pause"); })[0]; post("api/rule/patch", { id: r.id, muteHours: r.muteUntil > Date.now() ? 0 : 8 }, r.muteUntil > Date.now() ? "Watch resumed." : "Paused for 8 hours."); }
    else if (t.hasAttribute("data-toggle")) { var q = S.rules.filter(function (x) { return x.id === v("toggle"); })[0]; post("api/rule/patch", { id: q.id, enabled: !q.enabled }); }
    else if (t.hasAttribute("data-scope")) {
      dlg.dataset.mode = v("scope"); dlg.querySelectorAll("[data-scope]").forEach(function (b) { b.setAttribute("aria-pressed", String(b === t)); });
      el("scAll").hidden = v("scope") !== "all"; el("scPick").hidden = v("scope") !== "chats";
    }
    else if (t.hasAttribute("data-try")) {
      var box = el("tryBox"); box.innerHTML = '<p class="muted">Looking…</p>';
      api("POST", "api/rule/test", { rule: collect(), days: 7 }).then(function (d) {
        box.innerHTML = "<h3>Last " + d.days + " days: " + d.total + " message" + (d.total === 1 ? "" : "s") + " would have alerted</h3><p class=\"muted\">Checked " + d.scanned + " kept messages." + (d.note ? " " + esc(d.note) : "") + "</p>" + d.examples.map(function (x) { return '<div class="tg-ex-row">' + esc(x.chatName) + (x.senderName ? " · " + esc(x.senderName) : "") + "<small>" + when(x.ts) + " · “" + esc(x.snippet) + "”</small></div>"; }).join("");
      }).catch(function (err) { box.innerHTML = '<p class="tg-note">' + esc(err.message) + "</p>"; });
    }
    else if (t.hasAttribute("data-save")) { api("POST", "api/rule", { rule: collect() }).then(function () { dlg.close(); toast("Saved."); return load().then(render); }).catch(function (err) { toast(err.message); }); }
    else if (t.hasAttribute("data-close")) { dlg.close(); }
    else if (t.hasAttribute("data-del")) { var id = v("del"); ask("This deletes the watch. Alerts it already raised stay in the list.", "Delete watch", function () { post("api/rule/delete", { id: id }, "Deleted."); }); }
    else if (t.hasAttribute("data-cf")) { chatF = v("cf"); render(); }
    else if (t.hasAttribute("data-watch")) { var b = blankRule(); b.scope.mode = "chats"; b.scope.chats = [v("watch")]; b.name = chatName(v("watch")) + " watch"; openRule(b); }
    else if (t.hasAttribute("data-never")) {
      var on = v("on") === "1", jid = v("never");
      if (on) ask("Nothing from this chat will be kept or checked from now on, and the messages already kept are deleted.", "Never store", function () { post("api/chat/never", { jid: jid, never: true }, "Chat dropped."); }); else post("api/chat/never", { jid: jid, never: false }, "Chat will be stored again.");
    }
    else if (t.hasAttribute("data-link")) post("api/wa/connect", {}).then(function () { setTimeout(function () { load().then(function () { refreshLive(); schedule(); }); }, 1500); });
    else if (t.hasAttribute("data-link-phone")) { var ph = el("phone").value.replace(/\D/g, ""); if (ph.length < 8) return toast("Type your number with the country code."); post("api/wa/connect", { phone: ph }).then(function () { setTimeout(function () { load().then(function () { refreshLive(); schedule(); }); }, 2500); }); }
    else if (t.hasAttribute("data-unlink")) ask("Comms Triage stops reading your messages and forgets the link. You can link again any time.", "Unlink", function () { post("api/wa/logout", {}, "Unlinked."); });
    else if (t.hasAttribute("data-tg-save")) { var tk = el("tgToken").value.trim(); if (!tk) return toast("Paste the bot token first."); post("api/settings", { telegram: { token: tk } }, "Token saved."); }
    else if (t.hasAttribute("data-tg-pair")) api("POST", "api/telegram/pair", {}).then(function () { return load(); }).then(function () { render(); schedule(); }).catch(oops);
    else if (t.hasAttribute("data-tg-remove")) ask("The bot token is deleted and Telegram stops getting alerts.", "Remove Telegram", function () { post("api/settings", { clear: ["telegram"] }, "Telegram removed."); });
    else if (t.hasAttribute("data-nt-save")) post("api/settings", { ntfy: { url: el("ntUrl").value, topic: el("ntTopic").value, token: el("ntToken").value } }, "ntfy saved.");
    else if (t.hasAttribute("data-nt-remove")) post("api/settings", { clear: ["ntfy"] }, "ntfy removed.");
    else if (t.hasAttribute("data-test")) api("POST", "api/notify/test", {}).then(function (j) { var ks = Object.keys(j.results); toast(ks.length ? ks.map(function (k) { return k + ": " + j.results[k]; }).join(" · ") : "Set up Telegram or ntfy first."); }).catch(oops);
    else if (t.hasAttribute("data-alerts-save")) post("api/settings", { defaultDetail: el("sDetail").value, quiet: { on: el("qOn").checked, from: el("qFrom").value, to: el("qTo").value } }, "Saved.");
    else if (t.hasAttribute("data-ai-save")) { var be = el("aiBackend").value, body = { backend: be }; if (be === "claude") { body.apiKey = el("aiKey").value; body.model = el("aiModel").value; } if (be === "ollama") { body.ollamaUrl = el("aiOUrl").value; body.ollamaModel = el("aiOModel").value; } post("api/settings", { ai: body }, "Saved."); }
    else if (t.hasAttribute("data-ai-clear")) post("api/settings", { clear: ["aiKey"], ai: { backend: "none" } }, "Key removed.");
    else if (t.hasAttribute("data-keep-save")) post("api/settings", { retentionDays: +el("sKeep").value }, "Saved.");
    else if (t.hasAttribute("data-quick")) { if (QA) QA.manage(); }
  });
  document.addEventListener("input", function (e) {
    if (e.target.id === "chatQ") { chatQ = e.target.value; render(); }
    else if (e.target.id === "pickQ") { var picked = []; dlg.querySelectorAll("#pickList input:checked").forEach(function (i) { picked.push(i.getAttribute("data-jid")); }); var base = JSON.parse(dlg.dataset.rule || "{}"); base.scope = base.scope || {}; base.scope.chats = picked.concat((base.scope.chats || []).filter(function (j) { return picked.indexOf(j) < 0 && !dlg.querySelector('#pickList input[data-jid="' + j.replace(/"/g, "") + '"]'); })); dlg.dataset.rule = JSON.stringify(base); el("pickList").innerHTML = pickList((S.chats || []).filter(function (c) { return c.source === "whatsapp" && !c.never; }), base.scope.chats, e.target.value); }
  });
  document.addEventListener("change", function (e) {
    if (e.target.id === "aiBackend") { el("aiClaude").hidden = e.target.value !== "claude"; el("aiOllama").hidden = e.target.value !== "ollama"; }
  });
  document.addEventListener("keydown", function (e) { if (e.key === "Enter" && e.target.id === "say") { e.preventDefault(); var b = document.querySelector("[data-say]"); if (b) b.click(); } });
  var lo = el("logout"); if (lo) lo.addEventListener("click", function () { api("POST", "api/account/logout").catch(function () {}).then(function () { try { localStorage.removeItem("gd.token"); sessionStorage.removeItem("gd.token"); } catch (x) {} location.reload(); }); });
  window.addEventListener("jz-theme", function (e) { api("POST", "api/prefs", { theme: e.detail }).catch(function () {}); });
  document.addEventListener("visibilitychange", function () { if (!document.hidden && S) load(); });

  api("GET", "api/version").then(function (j) { ver = j; }).catch(function () {});
  load(true).then(schedule);
})();
