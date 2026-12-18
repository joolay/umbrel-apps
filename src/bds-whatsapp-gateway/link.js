"use strict";
// The practice's WhatsApp link (Baileys). BDS drives it through server.js; it stays connected while BDS restarts or updates.
// Every incoming call is declined and the caller is asked for a voice note (owner, 17/12/2026).
// Events for BDS are queued on disk until BDS has taken them, so nothing is lost while BDS is away.
const fs = require("fs"), path = require("path");

const REPLY = "Sorry, we can't take WhatsApp calls on this number. Please send us a voice note or a message.";
const QUEUED = ["messages.upsert", "messages.update", "message-receipt.update", "chats.update", "lid-mapping.update"];
const MAX_QUEUE = 5000, REPLY_EVERY = 3600e3;

/* Two Baileys builds travel in the image: the newest ("current") and the one that was working before it ("previous", an npm alias).
   If the current one has not connected within five minutes (and WhatsApp can be reached at all), the Gateway switches to the previous one by itself and tells BDS.
   A newer current build is tried again; the same one is not. */
const versionOf = n => { try { return JSON.parse(fs.readFileSync(path.join(__dirname, "node_modules", ...n.split("/"), "package.json"), "utf8")).version; } catch { return ""; } };
const realLibs = () => ({ current: { version: versionOf("@whiskeysockets/baileys"), load: () => import("@whiskeysockets/baileys") }, previous: { version: versionOf("baileys-previous"), load: () => import("baileys-previous") } });
const reachable = async () => { try { await fetch("https://web.whatsapp.com", { method: "HEAD", signal: AbortSignal.timeout(8000) }); return true; } catch { return false; } };

module.exports = function makeLink({ dataDir, bdsDir, lib: injected, libs: injectedLibs, logger: injectedLogger, now = Date.now, retryMs = 5000, settleMs = 2000, watchdogMs = 5 * 60e3, canReach = reachable }) {
  const AUTH = path.join(dataDir, "whatsapp-auth"), STATE = path.join(dataDir, "gateway.json"), QUEUE = path.join(dataDir, "queue.json"), SENT = path.join(dataDir, "sent.json");
  const read = (f, d) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return d; } };
  const write = (f, o) => { try { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f + ".tmp", typeof o === "string" ? o : JSON.stringify(o)); fs.renameSync(f + ".tmp", f); } catch (e) { console.error("gateway save", e.message); } };
  const wire = require("./wire");

  const saved = Object.assign({ on: false, adopted: false, declined: 0, replied: {}, lib: "current", failed: "", switchedAt: 0 }, read(STATE, {}));
  const libs = injectedLibs || (injected ? { current: { version: "test", load: async () => injected }, previous: { version: "", load: async () => injected } } : realLibs());
  if (saved.lib === "previous" && saved.failed !== libs.current.version) { saved.lib = "current"; saved.failed = ""; }      // a newer build arrived with this image: give it a go
  const keep = () => write(STATE, saved);
  let queue = read(QUEUE, []), seq = Math.max(queue.length ? queue[queue.length - 1].n : 0, now()), qT = null;      // never goes back, also across restarts
  const sent = new Map(read(SENT, []).map(([k, v]) => [k, wire.unpack(v)]));
  const waiting = new Set();
  const flushQueue = () => { clearTimeout(qT); qT = null; write(QUEUE, queue); };
  function push(name, data) {
    queue.push({ n: ++seq, name, data: wire.pack(data) }); if (queue.length > MAX_QUEUE) queue.splice(0, queue.length - MAX_QUEUE);
    if (!qT) qT = setTimeout(flushQueue, 200);
    wake();
  }
  const wake = () => { for (const f of [...waiting]) f(); };

  const st = { state: "off", qr: "", closeCode: 0, rev: now(), user: null, version: "" };
  const set = o => { Object.assign(st, o); st.rev++; wake(); };
  let sock = null, B = null, retry = null, starting = false;
  const using = () => (saved.lib === "previous" ? libs.previous : libs.current);
  const loadLib = async () => B || (B = await using().load());
  let wd = null;
  const disarm = () => { clearTimeout(wd); wd = null; };
  const arm = () => { if (wd || saved.lib === "previous" || !libs.previous.version || libs.previous.version === libs.current.version) return; wd = setTimeout(guard, watchdogMs); if (wd.unref) wd.unref(); };
  async function guard() {
    wd = null; if (!saved.on || st.state === "connected" || st.state === "qr" || !have() || saved.lib === "previous") return;
    if (!(await canReach())) return arm();      // no internet is not Baileys' fault
    saved.lib = "previous"; saved.failed = libs.current.version; saved.switchedAt = now(); keep();
    console.error("gateway: Baileys " + saved.failed + " did not connect, using " + libs.previous.version);
    const s = sock; sock = null; if (s) { try { s.end(undefined); } catch {} }
    B = null; clearTimeout(retry); set({ state: "closed" }); connect();
  }
  const have = () => fs.existsSync(path.join(AUTH, "creds.json"));

  function remember(m) {
    const id = m && m.key && m.key.id; if (!id || !m.message) return;
    sent.set(id, m.message); while (sent.size > 500) sent.delete(sent.keys().next().value);
    write(SENT, [...sent].map(([k, v]) => [k, wire.pack(v)]));
  }

  async function calls(s, list) {
    for (const c of list || []) {
      if (!c || c.status !== "offer") continue;
      try { await s.rejectCall(c.id, c.from); saved.declined++; keep(); } catch (e) { console.error("gateway call", String(e.message || e).slice(0, 100)); continue; }
      // no reply to group calls, to calls that rang while we were away, or twice within the hour
      const who = String(c.from || ""); if (c.isGroup || c.offline || !who || now() - (saved.replied[who] || 0) < REPLY_EVERY) continue;
      for (const [k, t] of Object.entries(saved.replied)) if (now() - t >= REPLY_EVERY) delete saved.replied[k];
      saved.replied[who] = now(); keep();
      try { remember(await s.sendMessage(c.chatId || who, { text: REPLY })); } catch (e) { console.error("gateway reply", String(e.message || e).slice(0, 100)); }
    }
  }

  async function connect() {
    if (!saved.on || starting || sock) return;
    starting = true; set({ state: "starting", qr: "", closeCode: 0 }); if (have()) arm();
    try {
      const L = await loadLib(), M = L.default && !L.makeWASocket ? L.default : L, make = L.makeWASocket || L.default;
      fs.mkdirSync(AUTH, { recursive: true });
      const { state, saveCreds } = await M.useMultiFileAuthState(AUTH);
      let version; try { if (M.fetchLatestWaWebVersion) version = (await M.fetchLatestWaWebVersion()).version; } catch {}
      let logger = injectedLogger; if (!logger) { try { logger = (await import("pino")).default({ level: "silent" }); } catch {} }
      const keys = M.makeCacheableSignalKeyStore ? M.makeCacheableSignalKeyStore(state.keys, logger) : state.keys;
      if (!saved.on) return set({ state: "off" });
      const s = make({ auth: { creds: state.creds, keys }, version, logger, getMessage: async key => sent.get(key && key.id), browser: ["BDS Database", "Chrome", "1.0"], syncFullHistory: false, markOnlineOnConnect: false, generateHighQualityLinkPreview: false });
      sock = s;
      s.ev.on("creds.update", saveCreds);
      s.ev.on("call", list => { if (s === sock) calls(s, list); });
      for (const name of QUEUED) s.ev.on(name, data => { if (s === sock) push(name, data); });
      s.ev.on("connection.update", u => {
        if (s !== sock) return;
        if (u.qr) set({ state: "qr", qr: u.qr });
        if (u.connection === "open") { disarm(); const me = s.user || {}; set({ state: "connected", qr: "", closeCode: 0, user: { id: me.id || "", name: me.name || me.notify || "" } }); }
        if (u.connection === "close") {
          const code = (u.lastDisconnect && u.lastDisconnect.error && u.lastDisconnect.error.output && u.lastDisconnect.error.output.statusCode) || 0, DR = M.DisconnectReason || {};
          sock = null;
          if (code === (DR.loggedOut || 401)) { disarm(); saved.on = false; keep(); wipe(); return set({ state: "off", qr: "", closeCode: code, user: null }); }
          set({ state: "closed", qr: "", closeCode: code });
          if (saved.on && code !== (DR.connectionReplaced || 440)) again();
        }
      });
    } catch (e) { sock = null; set({ state: "closed" }); console.error("gateway start", String(e.message || e).slice(0, 160)); again(); }
    finally { starting = false; }
  }
  const again = () => { clearTimeout(retry); retry = setTimeout(() => connect(), retryMs); if (retry.unref) retry.unref(); };
  function wipe() { try { fs.rmSync(AUTH, { recursive: true, force: true }); } catch {} }
  async function halt(unlink) {
    saved.on = false; keep(); disarm(); clearTimeout(retry); const s = sock; sock = null;
    if (s) { try { if (unlink) await s.logout(); else s.end(undefined); } catch {} }
    if (unlink) { wipe(); set({ user: null }); }
    set({ state: "off", qr: "", closeCode: 0 });
  }
  async function start() { saved.on = true; keep(); if (st.state === "closed") clearTimeout(retry); await connect(); }

  /* the move from BDS's own link: BDS stops it first, then the session is copied, so WhatsApp never sees two at once. release() is the way back */
  const bdsAuth = () => path.join(bdsDir, "whatsapp-auth");
  async function adopt() {
    await halt(false);
    if (fs.existsSync(path.join(bdsAuth(), "creds.json"))) { wipe(); fs.cpSync(bdsAuth(), AUTH, { recursive: true }); }
    saved.adopted = true; keep(); queue = []; flushQueue();
  }
  async function release() {
    await halt(false); await new Promise(r => setTimeout(r, settleMs));      // let the last keys be written
    if (have()) { fs.rmSync(bdsAuth(), { recursive: true, force: true }); fs.cpSync(AUTH, bdsAuth(), { recursive: true }); wipe(); }
    saved.adopted = false; keep();
  }

  /* BDS asks for events after number `after`; anything up to it has been handled and is dropped */
  function take(after) {
    if (after > seq) after = 0;
    const left = queue.filter(e => e.n > after); if (left.length !== queue.length) { queue = left; if (!qT) qT = setTimeout(flushQueue, 200); }
    return queue.slice(0, 100);
  }
  function poll(after, rev, waitMs) {
    return new Promise(ok => {
      const answer = () => ({ events: take(after), seq, state: snapshot() });
      if (rev !== st.rev || take(after).length) return ok(answer());
      let t = null; const done = () => { clearTimeout(t); waiting.delete(done); ok(answer()); };
      t = setTimeout(done, waitMs); waiting.add(done);
    });
  }
  const snapshot = () => ({ ...st, on: saved.on, adopted: saved.adopted, linked: have(), declined: saved.declined, lib: { using: saved.lib, version: using().version, current: libs.current.version, previous: libs.previous.version, failed: saved.failed, at: saved.switchedAt } });

  async function rpc(method, args) {
    if (!sock || st.state !== "connected") throw Object.assign(new Error("WhatsApp is not connected."), { status: 409 });
    const s = sock, [a, b, c] = args || [];
    if (method === "sendMessage") { const r = await s.sendMessage(a, b); remember(r); return r; }
    if (method === "onWhatsApp") return s.onWhatsApp(a);
    if (method === "readMessages") return s.readMessages(a);
    if (method === "profilePictureUrl") return s.profilePictureUrl(a, b);
    if (method === "getPNForLID") return s.signalRepository && s.signalRepository.lidMapping ? s.signalRepository.lidMapping.getPNForLID(a) : null;
    if (method === "download") { const L = await loadLib(), M = L.default && !L.makeWASocket ? L.default : L; return M.downloadMediaMessage(a, "buffer", {}, { reuploadRequest: s.updateMediaMessage }); }
    void c; throw Object.assign(new Error("Unknown request."), { status: 404 });
  }

  const stop = () => { clearTimeout(retry); disarm(); if (qT) flushQueue(); const s = sock; sock = null; if (s) { try { s.end(undefined); } catch {} } wake(); };
  return { start, halt, adopt, release, poll, rpc, snapshot, boot: connect, stop, REPLY };
};
