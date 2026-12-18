// WhatsApp Web link for BDS Database. The practice's own WhatsApp number is linked once, like WhatsApp Web (scan a QR code in Settings > WhatsApp), and the people the admin selects
// can then message patients and read their replies from the patient's screen. Built on Baileys (a WhatsApp Web client, no browser needed). This is an unofficial client: WhatsApp can
// restrict numbers that send unsolicited or bulk messages, so the app only sends one message at a time, typed by a person, never in bulk and never automatically.
// Everything lives in the data folder: whatsapp.json (settings), whatsapp-auth/ (the linked session: treat like a password), whatsapp-chats.json (messages and patient links).
"use strict";
const os = require("node:os"), { execFile } = require("node:child_process");
const fs = require("fs");
const path = require("path");

module.exports = function whatsapp(opts) {
  const dir = opts.dataDir, CFG = path.join(dir, "whatsapp.json"), AUTH = path.join(dir, "whatsapp-auth"), CHATS = path.join(dir, "whatsapp-chats.json");
  const MAX_MSGS = 500, MAX_TEXT = 4000;
  const fail = (status, message) => Object.assign(new Error(message), { status });
  const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return d; } };
  const writeJson = (f, o) => { fs.mkdirSync(dir, { recursive: true }); const t = f + ".tmp"; fs.writeFileSync(t, JSON.stringify(o)); fs.renameSync(t, f); };

  /* ---------- settings (admin) ---------- */
  let cfg = null;
  const config = () => cfg || (cfg = (() => { const j = readJson(CFG, {}); return { enabled: !!j.enabled, cc: /^\d{1,3}$/.test(String(j.cc || "")) ? String(j.cc) : "27", allowed: Array.isArray(j.allowed) ? j.allowed.filter(x => typeof x === "string").slice(0, 200) : [], blocked: Array.isArray(j.blocked) ? j.blocked.filter(x => typeof x === "string").slice(0, 200) : [], keepDays: [0, 30, 90, 180].includes(Number(j.keepDays)) ? Number(j.keepDays) : 90, viaGateway: !!j.viaGateway, noGateway: !!j.noGateway }; })());
  function setConfig(b) {
    const c = { ...config() };
    if ("enabled" in b) c.enabled = !!b.enabled;
    if ("cc" in b) { const v = String(b.cc || "").replace(/\D/g, ""); if (!/^\d{1,3}$/.test(v)) throw fail(400, "The country code is a number such as 27."); c.cc = v; }
    if ("blocked" in b) { if (!Array.isArray(b.blocked)) throw fail(400, "Pick people from the list."); c.blocked = [...new Set(b.blocked.map(String))].filter(x => /^[\w-]{4,64}$/.test(x)).slice(0, 200); }
    if ("allowed" in b) { if (!Array.isArray(b.allowed)) throw fail(400, "Pick people from the list."); c.allowed = [...new Set(b.allowed.map(String))].filter(x => /^[\w-]{4,64}$/.test(x)).slice(0, 200); }
    if ("keepDays" in b) { const v = Number(b.keepDays); if (![0, 30, 90, 180].includes(v)) throw fail(400, "Pick 30, 90 or 180 days, or forever."); c.keepDays = v; }
    for (const k of ["viaGateway", "noGateway"]) if (k in b) c[k] = !!b[k];
    cfg = c; writeJson(CFG, c); return c;
  }
  const isAllowed = u => !!u && (u.role === "admin" || !config().blocked.includes(u.id))   // everyone may use WhatsApp unless an admin switched them off (owner, 18/12/2026);

  /* ---------- numbers ---------- */
  function normalise(raw) {      // 082 123 4567, +27 82 123 4567, 0027821234567 -> 27821234567
    let d = String(raw || "").replace(/[^\d+]/g, ""), plus = d.startsWith("+"); d = d.replace(/\D/g, "");
    if (!plus && d.startsWith("00")) d = d.slice(2); else if (!plus && d.startsWith("0")) d = config().cc + d.slice(1);
    if (!/^[1-9]\d{7,14}$/.test(d)) throw fail(400, "That cell number does not look right. Use the full number, for example 082 123 4567.");
    return d;
  }

  /* ---------- messages ---------- */
  let db = null, saveT = null;
  const data = () => db || (db = (() => { const j = readJson(CHATS, {}); return { chats: j.chats && typeof j.chats === "object" ? j.chats : {}, links: j.links && typeof j.links === "object" ? j.links : {}, pats: j.pats && typeof j.pats === "object" ? j.pats : {}, pnames: j.pnames && typeof j.pnames === "object" ? j.pnames : {}, auto: j.auto && typeof j.auto === "object" ? j.auto : {}, cands: j.cands && typeof j.cands === "object" ? j.cands : {}, rel: j.rel && typeof j.rel === "object" ? j.rel : {} }; })());
  /* live updates (owner, 07/12/2026: chats were only refreshed every 6 to 30 s): every change to the chats, and every change of the link's state, tells the open
     BDS screens straight away through /api/whatsapp/events; they then fetch what they show as before. Only a counter is sent, never message content. */
  const listeners = new Set(); let rev = 0, notT = null, lastSig = "";
  const changed = () => { clearTimeout(notT); notT = setTimeout(() => { rev++; for (const f of listeners) { try { f(rev); } catch {} } }, 120); if (notT.unref) notT.unref(); };
  const sigT = setInterval(() => { const g = st.state + "|" + (st.qr ? 1 : 0) + "|" + st.error + "|" + st.number; if (g !== lastSig) { lastSig = g; changed(); } }, 1000); if (sigT.unref) sigT.unref();
  function onChange(f) { listeners.add(f); return () => listeners.delete(f); }
  const incoming = new Set();      // new messages from patients (not history, not our own): the server sends push notifications from here
  function onIncomingMsg(f) { incoming.add(f); return () => incoming.delete(f); }
  const save = () => { changed(); clearTimeout(saveT); saveT = setTimeout(() => { try { writeJson(CHATS, data()); } catch (e) { console.error("whatsapp save", e.message); } }, 300); if (saveT.unref) saveT.unref(); };
  /* ---------- shared photos, PDFs and other files: kept in the practice's own data folder, shown only to people with WhatsApp access ---------- */
  const MEDIA = path.join(dir, "whatsapp-media"), MAX_FILE = 25 * 1024 * 1024, SAFE_ID = /^[A-Za-z0-9_-]{4,80}$/;
  const mediaOf = m => { let x = m && m.message; if (x && x.ephemeralMessage && x.ephemeralMessage.message) x = x.ephemeralMessage.message; if (x && x.viewOnceMessage && x.viewOnceMessage.message) x = x.viewOnceMessage.message; if (!x) return null;
    for (const [k, kind] of [["imageMessage", "image"], ["documentMessage", "doc"], ["videoMessage", "video"], ["audioMessage", "audio"], ["stickerMessage", "image"]]) if (x[k]) return { kind, mime: String(x[k].mimetype || "application/octet-stream").split(";")[0].toLowerCase().slice(0, 80), name: String(x[k].fileName || "").replace(/[^\w .()-]/g, "_").slice(0, 80), size: Number(x[k].fileLength && x[k].fileLength.low !== undefined ? x[k].fileLength.low : x[k].fileLength) || 0 };
    return null; };
  async function keepMedia(B, s, m, num, id) {
    const md = mediaOf(m); if (!md || !SAFE_ID.test(id) || (md.size && md.size > MAX_FILE)) return;
    try {
      const buf = await B.downloadMediaMessage(m, "buffer", {}, { reuploadRequest: s.updateMediaMessage }); if (!buf || buf.length > MAX_FILE) return;
      fs.mkdirSync(MEDIA, { recursive: true }); fs.writeFileSync(path.join(MEDIA, id), buf);
      const c = data().chats[num], msg = c && c.msgs.find(x => x.id === id); if (msg) { msg.f = { k: md.kind, mime: md.mime, name: md.name, size: buf.length }; save(); }
    } catch (e) { console.error("whatsapp media", String(e.message || e).slice(0, 100)); }
  }
  /* the patient's WhatsApp profile picture: fetched with the practice's own link when they message us (or when the chat is opened), kept a week, hidden pictures are simply not shown */
  const PP_DAYS = 7, ppFile = num => path.join(MEDIA, "pp-" + num);
  async function fetchProfile(num) {
    const c = data().chats[num]; if (!c || !sock || st.state !== "connected" || !/^\d{6,20}$/.test(num)) return; if (c.pp && Date.now() - c.pp.at < PP_DAYS * 864e5) return; c.pp = { at: Date.now(), ok: !!(c.pp && c.pp.ok) };
    try {
      const url = await sock.profilePictureUrl(c.jid || num + "@s.whatsapp.net", "image"); if (!url || !/^https:\/\//.test(url)) { c.pp.ok = false; save(); return; }
      const r = await fetch(url, { signal: AbortSignal.timeout(15000) }); if (!r.ok) { c.pp.ok = false; save(); return; }
      const buf = Buffer.from(await r.arrayBuffer()); if (!buf.length || buf.length > 3 * 1024 * 1024) { c.pp.ok = false; save(); return; }
      fs.mkdirSync(MEDIA, { recursive: true }); fs.writeFileSync(ppFile(num), buf); c.pp.ok = true; save();
    } catch { c.pp.ok = false; save(); }
  }
  const profile = num => { num = String(num || "").replace(/\D/g, ""); const c = data().chats[num]; return c && c.pp && c.pp.ok && fs.existsSync(ppFile(num)) ? ppFile(num) : null; };
  function dropFile(m) { if (m && m.f && SAFE_ID.test(String(m.id || ""))) { try { fs.rmSync(path.join(MEDIA, m.id), { force: true }); } catch {} } }
  function sweep(now = Date.now()) {      /* files older than the admin's "keep for" setting are removed; the message stays, marked "file removed" */
    const d = config().keepDays; if (!d) return 0; let n = 0;
    for (const c of Object.values(data().chats)) for (const m of c.msgs) if (m.f && m.at < now - d * 864e5) { dropFile(m); m.f = null; m.gone = 1; n++; }
    if (n) save(); return n;
  }
  function media(id) {      // the saved file of one message: { path, mime, name } or null
    if (!SAFE_ID.test(String(id || ""))) return null;
    for (const c of Object.values(data().chats)) { const m = c.msgs.find(x => x.id === id && x.f); if (m) { const f = path.join(MEDIA, id); return fs.existsSync(f) ? { path: f, mime: m.f.mime, name: m.f.name, kind: m.f.k } : null; } }
    return null;
  }
  function mergeChat(from, to, lidJid) {
    const all = data().chats, a = all[from]; if (!a || !/@lid$/.test(String(a.jid || ""))) return false;      // only chats that really are under a hidden id
    const b = chat(to, to + "@s.whatsapp.net"); const ids = new Set(b.msgs.map(x => x.id));
    for (const m of a.msgs) if (!m.id || !ids.has(m.id)) b.msgs.push(m);
    b.msgs.sort((x, y) => x.at - y.at); b.unread = (b.unread || 0) + (a.unread || 0); b.last = Math.max(b.last || 0, a.last || 0); if (!b.name && a.name) b.name = a.name;
    b.jids = Array.from(new Set([...(b.jids || []), ...(a.jids || []), lidJid].filter(Boolean))).slice(-4);
    delete all[from]; const d = data(); for (const k of ["pats", "auto"]) if (d[k] && d[k][from] && !d[k][to]) { d[k][to] = d[k][from]; delete d[k][from]; }
    save(); return true;
  }
  function chat(num, jid) { const c = data().chats; return c[num] || (c[num] = { jid: jid || num + "@s.whatsapp.net", name: "", unread: 0, last: 0, msgs: [] }); }
  function addMsg(num, m, jid) {
    const c = chat(num, jid); if (jid) { c.jid = jid; c.jids = Array.isArray(c.jids) ? c.jids : []; if (c.jids.indexOf(jid) < 0) { c.jids.push(jid); if (c.jids.length > 4) c.jids.shift(); } }      // a chat can be named by phone number or by WhatsApp's hidden id (@lid)
    if (m.id && c.msgs.some(x => x.id === m.id)) return false;
    c.msgs.push(m); if (c.msgs.length > MAX_MSGS) for (const o of c.msgs.splice(0, c.msgs.length - MAX_MSGS)) dropFile(o);
    c.last = Math.max(c.last, m.at); if (m.d === "in") c.unread = (c.unread || 0) + 1; save(); return true;
  }
  const textOf = m => { const x = m && m.message; if (!x) return null; const t = x.conversation || (x.extendedTextMessage && x.extendedTextMessage.text) || (x.ephemeralMessage && x.ephemeralMessage.message && (x.ephemeralMessage.message.conversation || (x.ephemeralMessage.message.extendedTextMessage || {}).text)); if (t) return String(t).slice(0, MAX_TEXT); if (x.imageMessage) return "[Photo" + (x.imageMessage.caption ? ": " + String(x.imageMessage.caption).slice(0, 500) : "") + "]"; if (x.documentMessage) return "[Document]"; if (x.audioMessage) return "[Voice message]"; if (x.videoMessage) return "[Video]"; if (x.stickerMessage) return "[Sticker]"; if (x.contactMessage) return "[Contact]"; if (x.locationMessage) return "[Location]"; return null; };

  /* ---------- ticks and who read what ----------
     Outgoing messages: st 0 failed, 1 sending, 2 sent, 3 delivered, 4 read, 5 played (WhatsApp's own numbers), with the time of each step (sa, da, ra).
     Incoming messages: rb lists the staff who opened them (u id, n name, r role, at). Only a receptionist opening a chat sends the patient WhatsApp's blue ticks
     (owner, 07/12/2026); admin, doctor and assistant reads are kept inside BDS only. rs = when the blue ticks went to the patient, rq = waiting to be sent (not connected). */
  const tsMs = t => { const n = Number(t && t.low !== undefined ? t.low : t); return n ? (n < 1e12 ? n * 1000 : n) : Date.now(); };
  function outStatus(m, status, at) {
    status = Number(status); if (!(status >= 0 && status <= 5)) return; const t = at || Date.now();
    if (status === 0) { if ((m.st || 0) < 3) { m.st = 0; save(); } return; }
    if (status <= (m.st || 0) && m.st !== 0) return; m.st = status;
    if (status >= 2 && !m.sa) m.sa = t; if (status >= 3 && !m.da) m.da = t; if (status >= 4 && !m.ra) m.ra = t; save();
  }
  const SENDS_RECEIPT = new Set(["receptionist"]);
  /* read on the practice phone (or another device linked to the number): WhatsApp has already sent the patient blue ticks, so BDS marks those messages read too */
  const PHONE = { u: "phone", n: "Practice phone", r: "phone" };
  function chatByJid(jid) { const n = numOf(jid), all = data().chats; return all[n] || Object.values(all).find(c => c.jid === jid || (Array.isArray(c.jids) && c.jids.indexOf(jid) >= 0)) || null; }
  function readElsewhere(c, list) {
    const t = Date.now(); let ch = false;
    for (const m of list) { if (m.d !== "in" || (m.rs && !m.rph)) continue;      /* blue ticks BDS sent itself come back the same way: not a phone read */ m.rb = Array.isArray(m.rb) ? m.rb : []; if (!m.rb.some(r => r.u === "phone")) { m.rb.push({ ...PHONE, at: t }); ch = true; } if (!m.rs) { m.rs = t; m.rph = 1; delete m.rq; ch = true; } }
    const left = c.msgs.filter(m => m.d === "in" && !(m.rb || []).length).length; if ((c.unread || 0) > left) { c.unread = left; ch = true; }
    if (ch) save();
  }
  async function sendReceipts(c, list) {
    if (!list.length) return; if (st.state !== "connected" || !sock || !sock.readMessages) { for (const m of list) m.rq = 1; save(); return; }
    try { await sock.readMessages(list.map(m => ({ remoteJid: c.jid, id: m.id, fromMe: false }))); const t = Date.now(); for (const m of list) { m.rs = t; delete m.rq; } }
    catch (e) { for (const m of list) m.rq = 1; console.error("whatsapp receipt", String(e.message || e).slice(0, 100)); }
    save();
  }
  async function flushReceipts() { for (const c of Object.values(data().chats)) { const l = c.msgs.filter(m => m.d === "in" && m.rq && m.id); if (l.length) await sendReceipts(c, l); } }
  function markRead(num, user) {      // a staff member opened this chat: note who read each incoming message, and send blue ticks only for a receptionist
    const c = data().chats[num]; if (!c || !user || !user.id) return; const t = Date.now(), role = String(user.role || ""), name = String(user.name || user.email || "").slice(0, 60), fresh = []; let ch = false;
    for (const m of c.msgs) { if (m.d !== "in") continue; m.rb = Array.isArray(m.rb) ? m.rb : []; if (!m.rb.some(r => r.u === user.id)) { m.rb.push({ u: user.id, n: name, r: role, at: t }); ch = true; if (m.rb.length > 20) m.rb.splice(0, m.rb.length - 20); }
      if (SENDS_RECEIPT.has(role) && !m.rs && !m.rq && m.id && !/^l\d/.test(m.id)) fresh.push(m); }
    if (c.unread) { c.unread = 0; ch = true; } if (ch) save();      /* only when something changed: saving tells open screens to reload the chat, which opens it again */
    if (fresh.length) sendReceipts(c, fresh).catch(() => {});
  }

  /* ---------- the live link ----------
     Either BDS's own Baileys link, or (owner, 17/12/2026) the one held by the BDS WhatsApp Gateway app, which looks the same from here (gateway-lib.js) */
  const gw = require("./gateway-lib")({ dataDir: dir, ...(opts.gateway || {}) }), remote = () => config().viaGateway;
  const OLD_AUTH = AUTH + ".before-gateway";
  let moving = false;
  const st = { state: "off", qr: "", qrSvg: "", number: "", name: "", error: "", at: 0 };
  const seen = { phoneReads: 0, phoneReadAt: 0, chatReads: 0, chatReadAt: 0, receipts: 0, receiptAt: 0 };      // counts only, for checking that WhatsApp reports reads (no names or text)
  let sock = null, lib = null, wantOn = false, retry = null, starting = false;
  const loadLib = async () => remote() ? gw.lib : lib || (lib = opts.lib || (await import("@whiskeysockets/baileys")));
  const qrSvg = async s => { try { return opts.qr ? await opts.qr(s) : String(await (require("qrcode")).toString(s, { type: "svg", margin: 1, width: 280 })); } catch { return ""; } };
  const numOf = jid => String(jid || "").split("@")[0].split(":")[0].replace(/\D/g, "");

  async function start() {
    if (!config().enabled || starting || (sock && st.state !== "closed")) return;
    starting = true; wantOn = true; st.state = "starting"; st.error = ""; st.qr = ""; st.qrSvg = "";
    try {
      const L = await loadLib(), B = L.default && !L.makeWASocket ? L.default : L, make = L.makeWASocket || L.default;
      fs.mkdirSync(AUTH, { recursive: true });
      const { state, saveCreds } = await B.useMultiFileAuthState(AUTH);
      let version; try { if (B.fetchLatestWaWebVersion) version = (await B.fetchLatestWaWebVersion()).version; } catch {}
      let logger = opts.logger; if (!logger) { try { logger = (await import("pino")).default({ level: "silent" }); } catch {} }
      /* Baileys 7.2 (11/12/2026): keys through its cache (fewer disk reads, fewer "waiting for this message" failures) and getMessage, which WhatsApp needs
         when a phone asks for a message to be sent again; without it such messages never arrive */
      const keys = B.makeCacheableSignalKeyStore ? B.makeCacheableSignalKeyStore(state.keys, logger) : state.keys;
      const getMessage = async key => { const id = key && key.id; if (!id) return undefined; for (const c of Object.values(data().chats)) { const m = c.msgs.find(x => x.id === id && x.d === "out"); if (m && m.t && !m.f) return { conversation: m.t }; } return undefined; };
      const s = make({ auth: { creds: state.creds, keys }, version, logger, getMessage, browser: ["BDS Database", "Chrome", "1.0"], syncFullHistory: false, markOnlineOnConnect: false, generateHighQualityLinkPreview: false });
      sock = s;
      s.ev.on("creds.update", saveCreds);
      s.ev.on("connection.update", async u => {
        if (s !== sock) return;
        if (u.connection === "close-wait") { st.state = "closed"; st.error = "Connection lost, trying again."; st.qr = ""; st.qrSvg = ""; }
        if (u.qr) { st.state = "qr"; st.qr = u.qr; st.qrSvg = await qrSvg(u.qr); st.at = Date.now(); }
        if (u.connection === "open") { st.state = "connected"; st.qr = ""; st.qrSvg = ""; st.error = ""; st.at = Date.now(); const me = (s.user || {}); st.number = numOf(me.id); st.name = String(me.name || me.notify || ""); flushReceipts().catch(() => {}); }
        if (u.connection === "close") {
          const code = u.lastDisconnect && u.lastDisconnect.error && u.lastDisconnect.error.output && u.lastDisconnect.error.output.statusCode, DR = (B.DisconnectReason || {});
          sock = null; st.at = Date.now();
          if (code === (DR.loggedOut || 401)) { wipeAuth(); st.state = "off"; st.number = ""; st.name = ""; st.error = "WhatsApp was unlinked from the phone. Link it again with a new QR code."; wantOn = false; return; }
          st.state = "closed"; st.error = code === (DR.connectionReplaced || 440) ? "Another device took over this WhatsApp link." : "Connection lost, trying again.";
          if (wantOn && config().enabled && code !== (DR.connectionReplaced || 440)) { clearTimeout(retry); retry = setTimeout(() => { st.state = "off"; start().catch(() => {}); }, 5000); if (retry.unref) retry.unref(); }
        }
      });
      s.ev.on("messages.upsert", ev => {
        if (s !== sock) return;
        for (const m of ev.messages || []) {
          const k0 = m.key || {}, j0 = String(k0.remoteJid || "");
          /* WhatsApp's hidden id (@lid) with no phone number attached: ask Baileys' own LID -> number store, so the chat lands under the patient's number (11/12/2026) */
          if (/@lid$/.test(j0) && !k0.remoteJidAlt && !k0.senderPn && s.signalRepository && s.signalRepository.lidMapping && s.signalRepository.lidMapping.getPNForLID) {
            s.signalRepository.lidMapping.getPNForLID(j0).then(pn => one(m, pn || ""), () => one(m, "")); continue;
          }
          one(m);
        }
        function one(m, lidPn) {
          try {
            const k = m.key || {}, jid = String(k.remoteJid || ""); if (!jid || /@g\.us$|@broadcast$|@newsletter$/.test(jid)) return;
            const rm = m.message && m.message.reactionMessage; if (rm) { reacted(m, rm, jid, lidPn); return; }      // a reaction (17/12/2026): shown on the message, never a message of its own
            const t = textOf(m); if (t == null) return;
            const pn = /@lid$/.test(jid) ? (k.remoteJidAlt || k.senderPn || lidPn || "") : jid, num = numOf(pn || jid); if (!/^\d{6,20}$/.test(num)) return;
            const ts = Number(m.messageTimestamp && m.messageTimestamp.low !== undefined ? m.messageTimestamp.low : m.messageTimestamp), at = ts ? ts * 1000 : Date.now();
            if (k.fromMe) { if (ev.type === "notify" || ev.type === "append") { if (addMsg(num, { id: String(k.id || ""), d: "out", t, at, by: "", st: 2 }, jid)) keepMedia(B, s, m, num, String(k.id || "")); } }      // typed on the phone itself
            else { const fresh = addMsg(num, { id: String(k.id || ""), d: "in", t, at }, jid); if (fresh) keepMedia(B, s, m, num, String(k.id || "")); const c = chat(num, jid); if (m.pushName && !c.name) c.name = String(m.pushName).slice(0, 80); if (opts.onIncoming) opts.onIncoming(num); if (fresh && ev.type === "notify") for (const f of incoming) { try { f(num); } catch {} } fetchProfile(num).catch(() => {}); }
          } catch (e) { console.error("whatsapp message", e.message); }
        }
      });
      /* a chat saved earlier under the hidden id's digits (before its number was known) is moved to the real number once WhatsApp tells us the pair */
      s.ev.on("lid-mapping.update", u => { try { const l = numOf(u && u.lid), p = numOf(u && u.pn); if (l && p && l !== p) mergeChat(l, p, String(u.lid)); } catch {} });
      s.ev.on("messages.update", ups => { for (const u of ups || []) { const id = u.key && u.key.id, status = u.update && u.update.status; if (!id || status == null) continue; for (const c of Object.values(data().chats)) { const m = c.msgs.find(x => x.id === id); if (!m) continue; if (m.d === "out") { outStatus(m, status); if (Number(status) >= 3) { seen.receipts++; seen.receiptAt = Date.now(); } } else if (Number(status) >= 4) { seen.phoneReads++; seen.phoneReadAt = Date.now(); readElsewhere(c, [m]); } } } });
      s.ev.on("chats.update", ups => { for (const u of ups || []) { if (!u || !u.id || u.unreadCount !== 0) continue; seen.chatReads++; seen.chatReadAt = Date.now(); const c = chatByJid(u.id); if (c) readElsewhere(c, c.msgs.filter(m => m.d === "in")); } });      // the chat was opened on the phone or WhatsApp Web
      s.ev.on("message-receipt.update", ups => { for (const u of ups || []) { const id = u.key && u.key.id, r = u.receipt || {}; if (!id) continue; for (const c of Object.values(data().chats)) { const m = c.msgs.find(x => x.id === id && x.d === "out"); if (m) { if (r.readTimestamp) outStatus(m, 4, tsMs(r.readTimestamp)); else if (r.receiptTimestamp) outStatus(m, 3, tsMs(r.receiptTimestamp)); } } } });
    } catch (e) { sock = null; st.state = "off"; st.error = "Could not start WhatsApp: " + String(e.message || e).slice(0, 160); }
    finally { starting = false; }
  }
  function wipeAuth() { try { fs.rmSync(AUTH, { recursive: true, force: true }); } catch {} }
  async function stop(unlink) {
    wantOn = false; clearTimeout(retry); const s = sock; sock = null;
    if (s) { try { if (unlink) await s.logout(); else s.end(undefined); } catch {} }
    else if (remote()) { try { await (unlink ? gw.logout() : gw.stop()); } catch {} }
    if (unlink) wipeAuth(); st.state = "off"; st.qr = ""; st.qrSvg = ""; if (unlink) { st.number = ""; st.name = ""; } st.error = "";
  }
  const linkedBefore = () => { if (remote()) return gw.linked(); try { return fs.existsSync(path.join(AUTH, "creds.json")); } catch { return false; } };

  /* the move to the Gateway, once it is installed: BDS's own link is stopped first, then the Gateway copies the session, so no new QR code is needed
     and WhatsApp never sees both at once. BDS remembers it moved, so it never starts its own link again by itself, even if the Gateway is down */
  async function moveToGateway() {
    if (moving || remote() || config().noGateway || !gw.configured()) return false;
    moving = true;
    try {
      const state = await gw.state();      // throws while the Gateway is not running: BDS carries on with its own link
      if (!state.adopted) { await stop(false); await new Promise(r => setTimeout(r, opts.settleMs ?? 2000)); await gw.adopt(); } else await stop(false);
      setConfig({ viaGateway: true });
      if (fs.existsSync(AUTH)) { fs.rmSync(OLD_AUTH, { recursive: true, force: true }); fs.renameSync(AUTH, OLD_AUTH); }
      if (config().enabled) await start();
      return true;
    } catch (e) { console.error("whatsapp gateway move", String(e.message || e).slice(0, 120)); if (!remote() && config().enabled && linkedBefore()) await start(); return false; }
    finally { moving = false; }
  }
  /* the way back (Settings, admin): the Gateway hands the session back and BDS links by itself again */
  async function leaveGateway() {
    if (!remote()) { setConfig({ noGateway: true }); return; }
    gw.detach(); const s = sock; sock = null; wantOn = false; clearTimeout(retry); void s;
    let handed = false; try { await gw.release(); handed = true; } catch (e) { console.error("whatsapp gateway release", String(e.message || e).slice(0, 120)); }
    if (!handed && !fs.existsSync(AUTH) && fs.existsSync(OLD_AUTH)) fs.renameSync(OLD_AUTH, AUTH);      // Gateway gone: the copy from before the move (may need a new scan)
    setConfig({ viaGateway: false, noGateway: true }); st.state = "off"; st.error = ""; st.qr = ""; st.qrSvg = "";
    if (config().enabled) await start();
  }
  async function useGateway(on) { if (!on) return leaveGateway(); setConfig({ noGateway: false }); if (!await moveToGateway() && !remote()) throw fail(409, "BDS WhatsApp Gateway is not running yet."); }

  /* ---------- what the routes use ---------- */
  const status = () => ({ enabled: config().enabled, state: st.state, number: st.number, name: st.name, error: st.error, linked: linkedBefore(), gateway: { available: gw.configured(), using: remote(), version: remote() ? gw.versions().version : "", baileys: remote() ? gw.versions().baileys : "", lib: remote() ? gw.versions().lib : null }, qrSvg: st.state === "qr" ? st.qrSvg : "", seen: Object.assign({}, seen) });
  async function setEnabled(on) { const c = setConfig({ enabled: on }); if (on) await start(); else await stop(false); return c; }
  const attemptTimes = new Map();
  function rate(userId) { const now = Date.now(), a = (attemptTimes.get(userId) || []).filter(t => now - t < 60e3); a.push(now); attemptTimes.set(userId, a); if (a.length > 20) throw fail(429, "Slow down: WhatsApp can restrict a number that sends too fast."); }
  /* the chat a new message goes to; a number with no chat yet is looked up on WhatsApp first */
  async function target(phone, user) {
    const num = normalise(phone); rate(user.id);
    const c = data().chats[num]; let jid = c ? c.jid : num + "@s.whatsapp.net";
    if (!c) { try { const r = await sock.onWhatsApp(num); if (r && r[0] && r[0].exists === false) throw fail(404, "That number is not on WhatsApp."); if (r && r[0] && r[0].jid) jid = r[0].jid; } catch (e) { if (e.status) throw e; } }
    return { num, jid };
  }
  async function deliver(jid, content) { try { return await sock.sendMessage(jid, content); } catch (e) { throw fail(502, "WhatsApp did not accept the message (" + String(e.message || e).slice(0, 80) + ")."); } }
  function sent(r, num, jid, t, user, unid, cell) {
    const m = { id: String((r && r.key && r.key.id) || "l" + Date.now()), d: "out", t, at: Date.now(), by: user.id, byName: String(user.name || user.email || "").slice(0, 60), st: 1 }; if (r && r.status) outStatus(m, r.status);
    if (!addMsg(num, m, jid)) { const k = data().chats[num].msgs.find(x => x.id === m.id); if (k && !k.by) { k.by = m.by; k.byName = m.byName; save(); } }      // WhatsApp's own copy can arrive first
    if (unid) { data().pats[num] = unid; if (!cell) data().links[unid] = num; save(); } return m;
  }
  /* reactions (owner, 18/12/2026): m.rx = { them: emoji from the patient, us: emoji from the practice, usBy: who }. An empty reaction removes it. */
  const REACTIONS = ["\u{1F44D}", "\u2764\uFE0F", "\u{1F602}", "\u{1F62E}", "\u{1F622}", "\u{1F64F}"];
  function reacted(m, rm, jid, lidPn) {
    const k = m.key || {}, rk = rm.key || {}, id = String(rk.id || ""); if (!id) return;
    const pn = /@lid$/.test(jid) ? (k.remoteJidAlt || k.senderPn || lidPn || "") : jid, num = numOf(pn || jid), c = data().chats[num]; if (!c) return;
    const t = c.msgs.find(x => x.id === id); if (!t) return; const e = String(rm.text || "").slice(0, 16); t.rx = t.rx || {};
    if (k.fromMe) { if (e) { if (t.rx.us !== e) { t.rx.us = e; t.rx.usBy = ""; } } else { delete t.rx.us; delete t.rx.usBy; } }      // from the practice phone itself
    else if (e) t.rx.them = e; else delete t.rx.them;
    if (!t.rx.us && !t.rx.them) delete t.rx; save(); if (opts.onIncoming) opts.onIncoming(num);
  }
  async function react(phone, id, emoji, user) {
    ready(); const num = normalise(phone), c = data().chats[num], m = c && c.msgs.find(x => x.id === String(id || "")); if (!m) throw fail(404, "That message is no longer here.");
    const e = String(emoji || ""); if (e && REACTIONS.indexOf(e) < 0) throw fail(400, "That reaction is not available.");
    const jid = c.jid || (num + "@s.whatsapp.net"); await deliver(jid, { react: { text: e, key: { remoteJid: jid, id: m.id, fromMe: m.d === "out" } } });
    m.rx = m.rx || {}; if (e) { m.rx.us = e; m.rx.usBy = String(user.name || user.email || "").slice(0, 60); } else { delete m.rx.us; delete m.rx.usBy; } if (!m.rx.us && !m.rx.them) delete m.rx; save(); return m;
  }
  const ready = () => { if (st.state !== "connected" || !sock) throw fail(409, "WhatsApp is not connected. Ask the admin to link it in Settings, WhatsApp."); };
  async function sendText(phone, text, user, unid, cell) {      // unid: the patient whose screen it was sent from; cell: sent to the cell number on file (so not saved as an alternative number)
    ready(); normalise(phone); const t = String(text || "").replace(/\r\n/g, "\n").trim(); if (!t) throw fail(400, "Write a message first."); if (t.length > MAX_TEXT) throw fail(400, "That message is too long.");
    const { num, jid } = await target(phone, user), r = await deliver(jid, { text: t });
    return { message: sent(r, num, jid, t, user, unid, cell), phone: num };
  }
  /* voice notes (owner, 17/12/2026): whatever the browser recorded is turned into Ogg Opus, the only form WhatsApp plays as a voice note */
  const toVoice = buf => new Promise((ok, bad) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bds-voice-")), src = path.join(tmp, "in"), out = path.join(tmp, "out.ogg"); fs.writeFileSync(src, buf);
    execFile("ffmpeg", ["-nostdin", "-v", "error", "-protocol_whitelist", "file", "-i", src, "-vn", "-ac", "1", "-ar", "48000", "-c:a", "libopus", "-b:a", "32k", "-t", "600", "-f", "ogg", out], { timeout: 60000 }, e => {
      let o = null; try { if (!e) o = fs.readFileSync(out); } catch {} fs.rmSync(tmp, { recursive: true, force: true });
      if (o && o.length) ok(o); else bad(fail(400, "That recording could not be read. Please record it again."));
    });
  });
  async function sendVoice(phone, buf, seconds, user, unid, cell) {
    ready(); normalise(phone); if (!buf || !buf.length) throw fail(400, "Record a voice note first.");
    const audio = await toVoice(buf), secs = Math.min(600, Math.max(1, Math.round(Number(seconds) || 1)));
    const { num, jid } = await target(phone, user), r = await deliver(jid, { audio, mimetype: "audio/ogg; codecs=opus", ptt: true, seconds: secs });
    const m = sent(r, num, jid, "[Voice message]", user, unid, cell);
    if (SAFE_ID.test(m.id)) { try { fs.mkdirSync(MEDIA, { recursive: true }); fs.writeFileSync(path.join(MEDIA, m.id), audio);
      const k = data().chats[num].msgs.find(x => x.id === m.id); if (k) { k.f = { k: "audio", mime: "audio/ogg", name: "voice-note.ogg", size: audio.length }; if (!k.by) { k.by = m.by; k.byName = m.byName; } save(); } } catch (e) { console.error("whatsapp voice", String(e.message || e).slice(0, 100)); } }
    return { message: m, phone: num };
  }
  /* whose number is this: an alternative number linked to a patient, else the patient whose cell number on file it is (learnt when their screen is opened or a message is sent from it) */
  // for the recall list: how a message we sent is doing (ticks), and what the patient wrote back after it
  function msgInfo(phone, id) { let num; try { num = normalise(phone); } catch { return null; } const c = data().chats[num], m = c && c.msgs.find(x => x.id === id); return m ? { st: m.st || 0, sa: m.sa || 0, da: m.da || 0, ra: m.ra || 0 } : null; }
  function repliesAfter(phone, since) { let num; try { num = normalise(phone); } catch { return []; } const c = data().chats[num]; return c ? c.msgs.filter(m => m.d === "in" && m.at > since && typeof m.t === "string" && !/^\[/.test(m.t)).map(m => ({ id: m.id, at: m.at, t: m.t.slice(0, 200) })) : []; }
  function patientOf(num) { for (const [u, n] of Object.entries(data().links)) if (n === num) return u; return data().pats[num] || ""; }
  function notePatient(num, unid) { if (num && unid && data().pats[num] !== unid) { data().pats[num] = unid; delete data().auto[num]; save(); } }
  /* chats matched to patients from eMD (owner, 08/12/2026): only patients whose own record carries this number count, so a main member with a different number
     never shows; of those the adult is preferred (a parent sharing a number with a child), then the latest visit. If only children have the number, the chat
     reads "Parent of <child>". A tie made by staff (patient screen, sending, alternative number) is never replaced; one made here follows newer information. */
  /* everyone found for a number (owner, 11/12/2026): people whose own record has the number (own) and the rest of their medical-aid family (own: false),
     so staff can pick the right person from a list when the automatic choice is wrong (a parent and child on one number, a main member with no appointments) */
  function addCands(num, list) {
    const d = data(), a = d.cands[num] = Array.isArray(d.cands[num]) ? d.cands[num] : []; let ch = false;
    for (const x of list || []) {
      if (!x || !/^[0-9A-F]{32}$/.test(String(x.unid || ""))) continue;
      const k = a.find(y => y.unid === x.unid), v = { unid: x.unid, name: String(x.name || "").slice(0, 120), adult: x.adult === true ? true : x.adult === false ? false : null, main: !!x.main, own: x.own !== false, last: String(x.last || "").slice(0, 20) };
      if (!k) { a.push(v); ch = true; continue; }
      if (v.name && k.name !== v.name) { k.name = v.name; ch = true; } if (v.adult !== null && k.adult !== v.adult) { k.adult = v.adult; ch = true; }
      if (v.main && !k.main) { k.main = true; ch = true; } if (v.own && !k.own) { k.own = true; ch = true; } if (v.last > (k.last || "")) { k.last = v.last; ch = true; }
    }
    if (a.length > 12) a.splice(0, a.length - 12);
    for (const x of a) if (x.name && d.pnames[x.unid] !== x.name) { d.pnames[x.unid] = x.name; ch = true; }
    /* an automatic choice follows what is now known (a main member with this number beats a dependant); a staff choice is never touched */
    if (d.pats[num] && d.auto[num]) { const r = x => (x.adult === false ? 0 : x.main ? 3 : x.adult === true ? 2 : 1), own = a.filter(x => x.own);
      const b = own.reduce((p, x) => (!p || r(x) > r(p) || (r(x) === r(p) && String(x.last || "") > String(p.last || "")) ? x : p), null);
      if (b && b.unid !== d.pats[num]) { const cur = own.find(x => x.unid === d.pats[num]); if (!cur || r(b) > r(cur)) { d.pats[num] = b.unid; d.auto[num] = b.adult === false ? "minor" : 1; ch = true; } } }
    if (ch) save(); return ch;
  }
  const candidates = num => { const a = data().cands[normalise(num)] || []; return a.slice().sort((x, y) => (y.own - x.own) || (y.main - x.main) || ((y.adult === true) - (x.adult === true)) || String(x.name).localeCompare(String(y.name))); };
  /* staff pick (owner, 11/12/2026): from the list, or any patient found by search (found = { name, adult }, checked by the server); for a child the number can be
     marked as the Mother's, Father's or Guardian's. Kept like any staff tie, never replaced by the automatic match */
  const RELS = ["mother", "father", "guardian"];
  function choose(phone, unid, rel, found) {
    const num = normalise(phone), d = data();
    if (!/^[0-9A-F]{32}$/.test(String(unid || ""))) throw fail(400, "Choose a patient.");
    if (!(d.cands[num] || []).some(x => x.unid === unid)) { if (!found) throw fail(400, "That person is not linked to this number."); addCands(num, [{ unid, name: found.name, adult: found.adult, own: true }]); }
    d.pats[num] = unid; delete d.auto[num];
    if (RELS.includes(rel)) d.rel[num] = rel; else delete d.rel[num];
    save(); return num;
  }
  /* the name shown for a number: "Mother of …" etc. when staff said so, "Parent of …" when the automatic match is a child */
  const shown = (num, fn) => !fn ? "" : data().rel[num] && data().pats[num] ? data().rel[num].charAt(0).toUpperCase() + data().rel[num].slice(1) + " of " + fn : minorChat(num) ? "Parent of " + fn : fn;
  function matchPatients(list) {      // list: [{ num, unid, name, adult: true|false|null, last: "YYYY-MM-DD...", main?: true, own?: false }]
    const d = data(), best = {}; let ch = false;
    const rank = x => (x.adult === false ? 0 : x.main ? 3 : x.adult === true ? 2 : 1);      // a main member first, then an adult, then unknown, a child last
    const byNum = {}; for (const x of list || []) if (x && /^\d{6,20}$/.test(x.num)) (byNum[x.num] = byNum[x.num] || []).push(x);
    for (const [n, xs] of Object.entries(byNum)) if (d.chats[n] && addCands(n, xs)) ch = true;      // kept only for numbers with a chat
    for (const x of list || []) { if (!x || x.own === false || !/^\d{6,20}$/.test(x.num) || !/^[0-9A-F]{32}$/.test(x.unid)) continue; if (x.name && d.pnames[x.unid] !== x.name) { d.pnames[x.unid] = String(x.name).slice(0, 120); ch = true; }
      const b = best[x.num]; if (!b || rank(x) > rank(b) || (rank(x) === rank(b) && String(x.last || "") > String(b.last || ""))) best[x.num] = x; }
    for (const [num, x] of Object.entries(best)) {
      if (d.pats[num] && !d.auto[num]) continue; const mode = x.adult === false ? "minor" : 1;
      if (d.pats[num] !== x.unid || d.auto[num] !== mode) { d.pats[num] = x.unid; d.auto[num] = mode; ch = true; }
    }
    if (ch) save(); return Object.keys(best).length;
  }
  const matchFromCalendar = list => matchPatients((list || []).map(x => Object.assign({ adult: null }, x)));
  const unmatched = () => Object.keys(data().chats).filter(n => !data().pats[n] && !Object.values(data().links).includes(n));
  const minorChat = num => data().auto[num] === "minor";
  const pname = u => data().pnames[u] || "";
  function thread(phone, reader, nameOf) {      // nameOf(unid): the patient's full name on file, shown instead of their WhatsApp name      // reader: the staff member opening the chat (their reads are recorded), or nothing to just look
    const num = normalise(phone), c = data().chats[num];
    if (c && reader && typeof reader === "object") markRead(num, reader); else if (c && reader && c.unread) { c.unread = 0; save(); }
    if (c) fetchProfile(num).catch(() => {});
    const u = patientOf(num), fn = (u && nameOf && nameOf(u)) || "", file = shown(num, fn);
    const cands = candidates(num).map(x => ({ unid: x.unid, name: (nameOf && nameOf(x.unid)) || x.name || pname(x.unid), main: x.main, own: x.own, adult: x.adult }));
    return { phone: num, name: file || (c ? c.name : ""), waName: c ? c.name : "", unid: u, pp: !!profile(num), picked: !!u && !data().auto[num], rel: data().rel[num] || "", cands, messages: c ? c.msgs.slice(-200) : [] };
  }
  function linkPatient(unid, phone) { if (!phone) { delete data().links[unid]; save(); return null; } const n = normalise(phone); data().links[unid] = n; if (data().pats[n] !== unid) delete data().rel[n]; data().pats[n] = unid; save(); return n; }
  const phoneOf = unid => data().links[unid] || "";
  function inbox(nameOf) {      // newest first; nameOf(unid) -> the patient's name (looked up from the practice's own saved patients)
    return Object.entries(data().chats).filter(([, c]) => c.msgs.length).map(([num, c]) => { const l = c.msgs[c.msgs.length - 1], u = patientOf(num), fn = (u && nameOf && nameOf(u)) || ""; return { phone: num, name: fn ? shown(num, fn) : c.name || "", waName: c.name || "", unid: u || "", pp: !!(c.pp && c.pp.ok), unread: c.unread || 0, last: c.last, preview: String(l.t).slice(0, 80), dir: l.d, st: l.d === "out" ? l.st : undefined }; }).sort((a, b) => b.last - a.last).slice(0, 200);
  }
  const unreadTotal = () => Object.values(data().chats).reduce((n, c) => n + (c.unread || 0), 0);
  const flush = () => { clearTimeout(saveT); try { writeJson(CHATS, data()); } catch {} };
  const boot = () => { try { sweep(); } catch {} const t = setInterval(() => { try { sweep(); } catch {} }, 6 * 3600e3); if (t.unref) t.unref(); const own = () => { if (config().enabled && (remote() || linkedBefore())) start().catch(() => {}); };
    if (!remote() && !config().noGateway && gw.configured()) moveToGateway().catch(() => {}); else own();
    const g = setInterval(() => { moveToGateway().catch(() => {}); }, 15000); if (g.unref) g.unref(); };
  return { useGateway, moveToGateway, config, setConfig, isAllowed, normalise, status, setEnabled, start, stop, sendText, msgInfo, repliesAfter, sendVoice, react, REACTIONS, thread, media, profile, sweep, linkPatient, phoneOf, inbox, unreadTotal, onIncomingMsg, flush, boot, markRead, readElsewhere, patientOf, notePatient, matchFromCalendar, matchPatients, addCands, candidates, choose, unmatched, minorChat, pname, onChange, _inject: o => Object.assign(opts, o), _st: st, _merge: mergeChat };
};
