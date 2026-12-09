// The WhatsApp link (a "linked device", like WhatsApp Web) using the Baileys library. READ-ONLY BY DESIGN:
//  - this file never sends a message, a reaction, a read receipt (blue ticks), a typing/online presence or any change to a chat. test.js checks that
//    none of those calls appear in this file, so nobody adds one by accident;
//  - the phone keeps buzzing as normal (markOnlineOnConnect is off), and only new messages are kept (no history download).
// It is an unofficial route, so it can stop working when WhatsApp changes, and using it is against WhatsApp's terms (the owner accepted that for his own number).
"use strict";
const fs = require("fs"), path = require("path");

const silent = { level: "silent", trace() {}, debug() {}, info() {}, warn() {}, error() {}, fatal() {}, child() { return silent; } };

// Text of a message (plain text, a caption on a photo/video/document, a list or button reply, a quoted reply...). Voice notes and pictures without a caption have no text.
function textOf(message, normalize) {
  let c = message;
  try { c = normalize ? normalize(message) : message; } catch { c = message; }
  if (!c) return "";
  const t = c.conversation || (c.extendedTextMessage && c.extendedTextMessage.text) || (c.imageMessage && c.imageMessage.caption) || (c.videoMessage && c.videoMessage.caption) ||
    (c.documentMessage && [c.documentMessage.caption, c.documentMessage.fileName].filter(Boolean).join(" ")) || (c.buttonsResponseMessage && c.buttonsResponseMessage.selectedDisplayText) ||
    (c.listResponseMessage && c.listResponseMessage.title) || (c.templateButtonReplyMessage && c.templateButtonReplyMessage.selectedDisplayText) || (c.pollCreationMessage && c.pollCreationMessage.name) || "";
  return String(t || "").trim();
}

// One Baileys message in, one plain message out (or null when it is not a chat message we care about).
// `names` is the map of known chat/contact names; `me` is the linked number's id.
function toIncoming(m, { type, names = new Map(), normalize, isGroup = j => /@g\.us$/.test(j), me = "" } = {}) {
  if (!m || !m.key || !m.message) return null;
  const k = m.key;
  let chat = k.remoteJid || "";
  if (/@lid$/.test(chat) && k.remoteJidAlt) chat = k.remoteJidAlt;        // prefer the phone-number address: it stays the same
  if (!chat || /^status@broadcast$|@broadcast$|@newsletter$/.test(chat)) return null;
  const group = isGroup(chat), mine = !!k.fromMe;
  let sender = group ? (k.participantAlt || k.participant || "") : (mine ? me : chat);
  const senderName = mine ? "" : (m.pushName || names.get(sender) || "");
  const ts = Number(m.messageTimestamp && m.messageTimestamp.toNumber ? m.messageTimestamp.toNumber() : m.messageTimestamp) || Math.floor(Date.now() / 1000);
  const text = textOf(m.message, normalize);
  if (!text) return null;
  const name = group ? (names.get(chat) || "") : (names.get(chat) || (!mine ? m.pushName || "" : ""));
  return { source: "whatsapp", chat: { jid: chat, name, group }, id: String(k.id || ""), sender, senderName, ts, text, mine, live: type === "notify" };
}

module.exports = function makeWA({ dataDir, onMessage, onName, log = () => {}, loadBaileys }) {
  const authDir = path.join(dataDir, "wa-auth");
  const load = loadBaileys || (() => import("@whiskeysockets/baileys"));
  const names = new Map();
  let B = null, sock = null, backoff = 0, timer = null, wantPhone = "", stopped = false, gen = 0;
  const st = { state: "idle", qr: "", pairingCode: "", me: "", since: 0, error: "" };
  const set = (o) => Object.assign(st, o);
  const hasAuth = () => { try { return fs.existsSync(path.join(authDir, "creds.json")); } catch { return false; } };
  const nameIt = (jid, n) => { n = String(n || "").trim(); if (!jid || !n) return; names.set(jid, n); if (onName) onName(jid, n); };

  async function start(opts = {}) {
    if (sock || stopped) return;
    if (opts.phone) wantPhone = String(opts.phone).replace(/\D/g, "").slice(0, 20);
    const my = ++gen;
    set({ state: "connecting", error: "", qr: "", pairingCode: "" });
    try {
      B = B || await load();
      const make = B.default || B.makeWASocket;
      fs.mkdirSync(authDir, { recursive: true, mode: 0o700 });
      const { state, saveCreds } = await B.useMultiFileAuthState(authDir);
      let version; try { version = (await B.fetchLatestBaileysVersion()).version; } catch { /* the library's own default */ }
      sock = make({
        ...(version ? { version } : {}), auth: state, logger: silent, browser: B.Browsers.ubuntu("Chrome"),
        printQRInTerminal: false, markOnlineOnConnect: false, syncFullHistory: false, shouldSyncHistoryMessage: () => false,
        generateHighQualityLinkPreview: false, emitOwnEvents: false, getMessage: async () => undefined
      });
      const s = sock;
      s.ev.on("creds.update", saveCreds);
      s.ev.on("connection.update", async u => {
        if (my !== gen) return;
        if (u.qr) {
          set({ state: "qr", qr: u.qr });
          if (wantPhone && !s.authState.creds.registered && !st.pairingCode) { try { set({ pairingCode: await s.requestPairingCode(wantPhone) }); } catch (e) { set({ error: "Couldn't get a pairing code: " + e.message }); } }
        }
        if (u.connection === "open") {
          backoff = 0; wantPhone = "";
          set({ state: "open", qr: "", pairingCode: "", me: (s.user && s.user.id) || "", since: Date.now(), error: "" });
          try { const g = await s.groupFetchAllParticipating(); for (const id of Object.keys(g || {})) nameIt(id, g[id].subject); } catch (e) { log("group list: " + e.message); }
        }
        if (u.connection === "close") {
          sock = null;
          const code = u.lastDisconnect && u.lastDisconnect.error && u.lastDisconnect.error.output && u.lastDisconnect.error.output.statusCode;
          if (code === B.DisconnectReason.loggedOut) { wipe(); set({ state: "logged_out", me: "", error: "WhatsApp unlinked this device. Link it again to carry on." }); return; }
          if (stopped) return;
          set({ state: "closed", error: code ? "Disconnected (" + code + "). Reconnecting..." : "Disconnected. Reconnecting..." });
          const wait = code === B.DisconnectReason.restartRequired ? 500 : Math.min(120000, 3000 * 2 ** backoff++);
          clearTimeout(timer); timer = setTimeout(() => start(), wait); timer.unref && timer.unref();
        }
      });
      s.ev.on("contacts.upsert", cs => { for (const c of cs || []) { const n = c.name || c.notify || c.verifiedName; nameIt(c.id, n); if (c.phoneNumber) nameIt(c.phoneNumber, n); if (c.lid) nameIt(c.lid, n); } });
      s.ev.on("contacts.update", cs => { for (const c of cs || []) { const n = c.name || c.notify || c.verifiedName; if (c.id) nameIt(c.id, n); } });
      s.ev.on("groups.upsert", gs => { for (const g of gs || []) nameIt(g.id, g.subject); });
      s.ev.on("groups.update", gs => { for (const g of gs || []) if (g.id && g.subject) nameIt(g.id, g.subject); });
      s.ev.on("chats.upsert", cs => { for (const c of cs || []) if (c.id && c.name) nameIt(c.id, c.name); });
      s.ev.on("messages.upsert", ({ messages, type }) => {
        for (const m of messages || []) {
          let inc = null;
          try { inc = toIncoming(m, { type, names, normalize: B.normalizeMessageContent, isGroup: B.isJidGroup, me: (st.me || "").replace(/:\d+@/, "@") }); } catch (e) { log("message skipped: " + e.message); }
          if (inc) Promise.resolve(onMessage(inc)).catch(e => log("message failed: " + e.message));
        }
      });
    } catch (e) {
      sock = null; set({ state: "closed", error: "Couldn't start the WhatsApp link: " + e.message });
      clearTimeout(timer); timer = setTimeout(() => start(), Math.min(120000, 5000 * 2 ** backoff++)); timer.unref && timer.unref();
    }
  }

  function wipe() { try { fs.rmSync(authDir, { recursive: true, force: true }); } catch { /* nothing to remove */ } }
  async function logout() {
    gen++; clearTimeout(timer);
    try { if (sock) await sock.logout(); } catch { /* already gone */ }
    try { if (sock && sock.end) sock.end(undefined); } catch { /* already closed */ }
    sock = null; wipe(); wantPhone = ""; set({ state: "idle", qr: "", pairingCode: "", me: "", since: 0, error: "" });
  }
  function stop() { stopped = true; gen++; clearTimeout(timer); try { if (sock && sock.end) sock.end(undefined); } catch { /* closed */ } sock = null; }

  return { start, logout, stop, state: () => ({ ...st, linked: hasAuth() }), hasAuth, names };
};
module.exports.toIncoming = toIncoming; module.exports.textOf = textOf;
