"use strict";
// BDS's side of BDS WhatsApp Gateway: it looks to whatsapp.js like Baileys, but the connection itself lives in the Gateway app.
// The Gateway writes whatsapp-gateway.json (where it is, and a key) into BDS's data folder; without that file BDS keeps its own link.
const fs = require("fs"), path = require("path"), EE = require("events");
const wire = require("./wire");

module.exports = function makeGatewayLib({ dataDir, errorMs = 3000, gapMs = 400 }) {
  const file = path.join(dataDir, "whatsapp-gateway.json");
  const conf = () => { try { const j = JSON.parse(fs.readFileSync(file, "utf8")); return /^https?:\/\//.test(j.url) && j.key ? j : null; } catch { return null; } };
  let seen = { linked: false, version: "", baileys: "", lib: null }, live = null, after = 0;

  async function req(p, body, ms = 90000) {
    const c = conf(); if (!c) throw new Error("BDS WhatsApp Gateway is not set up.");
    const r = await fetch(c.url + p, { method: body === undefined ? "GET" : "POST", headers: { authorization: "Bearer " + c.key }, body: body === undefined ? undefined : wire.pack(body), signal: AbortSignal.timeout(ms) });
    const j = wire.unpack(await r.text()); if (!r.ok) throw new Error(j.message || "The Gateway answered " + r.status);
    return j;
  }
  const rpc = (method, ...args) => req("/call", { method, args }).then(j => j.result);
  const post = p => req(p, {}).then(j => { if (j.state) seen.linked = j.state.linked; return j; });

  function makeWASocket() {
    if (live) live.gone = true;
    const ev = new EE(), me = live = { gone: false };
    const sock = {
      ev, user: null,
      sendMessage: (jid, content) => rpc("sendMessage", jid, content),
      onWhatsApp: n => rpc("onWhatsApp", n),
      readMessages: keys => rpc("readMessages", keys),
      profilePictureUrl: (jid, type) => rpc("profilePictureUrl", jid, type),
      signalRepository: { lidMapping: { getPNForLID: l => rpc("getPNForLID", l) } },
      updateMediaMessage: null,
      end() { me.gone = true; post("/stop").catch(() => {}); },
      async logout() { me.gone = true; await post("/logout"); },
    };
    const close = code => { me.gone = true; ev.emit("connection.update", { connection: "close", lastDisconnect: { error: { output: { statusCode: code } } } }); };
    (async () => {
      let rev = -1, last = "", failed = 0;
      try { await post("/start"); } catch { if (!me.gone) close(0); return; }
      while (!me.gone) {
        let j; try { j = await req("/poll?after=" + after + "&rev=" + rev, undefined, 40000); failed = 0; }
        catch { if (me.gone) return; if (++failed >= 3) return close(0); await new Promise(r => setTimeout(r, errorMs)); continue; }
        if (me.gone) return;
        const s = j.state; rev = s.rev; seen = { linked: s.linked, version: j.version, baileys: j.baileys, lib: j.state.lib || null };
        const now = s.state + "|" + s.qr;
        if (now !== last) {
          last = now;
          if (s.state === "qr") ev.emit("connection.update", { qr: s.qr });
          if (s.state === "connected") { sock.user = s.user || {}; ev.emit("connection.update", { connection: "open" }); }
          if (s.closeCode === 401) return close(401);
          if (s.state === "closed") ev.emit("connection.update", { connection: "close-wait" });
          if (s.closeCode === 440) return close(440);
        }
        if (after > j.seq) after = 0;
        for (const e of j.events) { try { ev.emit(e.name, wire.unpack(e.data)); } catch (x) { console.error("whatsapp gateway event", x.message); } after = e.n; }
        await new Promise(r => setTimeout(r, gapMs));      // BDS saves its chats within 300 ms: only then is an event acknowledged
      }
    })();
    return sock;
  }

  const lib = {
    useMultiFileAuthState: async () => ({ state: { creds: {}, keys: {} }, saveCreds() {} }),
    downloadMediaMessage: m => rpc("download", m),
    DisconnectReason: { loggedOut: 401, connectionReplaced: 440 },
    makeWASocket,
  };
  return { lib, configured: () => !!conf(), linked: () => seen.linked, versions: () => seen, state: () => req("/poll?after=" + after + "&rev=-1", undefined, 10000).then(j => { seen = { linked: j.state.linked, version: j.version, baileys: j.baileys, lib: j.state.lib || null }; return j.state; }), logout: () => post("/logout"), adopt: () => post("/adopt"), release: () => post("/release"), detach: () => { if (live) live.gone = true; }, stop: () => post("/stop") };
};
