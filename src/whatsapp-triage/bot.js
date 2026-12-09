// The Telegram side: pairing (the owner sends "/start <code>" shown in the app, so only his chat is ever answered) and a few commands.
// Everything here only manages the app's own watches and reports; it can never send anything to WhatsApp.
"use strict";
const { cleanRule, problem, describe } = require("./rules");
const { draft } = require("./draft");

const HELP = [
  "Comms Triage commands:",
  "/status – is WhatsApp linked, what is watching",
  "/rules – your watches, numbered",
  "/mute 2 [hours] – pause watch 2 (default 8 hours)",
  "/unmute 2 – switch watch 2 back on",
  "/digest [hours] – the alerts from the last 24 hours (or that many)",
  "Or just say it, e.g. “watch Berea Dental group for anything dental” or “monitor all groups for water or electricity updates”, then /confirm."
].join("\n");

module.exports = function makeBot({ settings, notify, engine, store, ai, wa, fetchImpl, log = () => {}, now = Date.now }) {
  const doFetch = fetchImpl || ((...a) => fetch(...a));
  let pending = null, offset = 0, running = false, timer = null, lastToken = "";
  const reply = t => notify.telegram(t).catch(e => log("telegram reply: " + e.message));
  const chatName = jid => { const c = store.getChat(jid); return c && c.name ? c.name : jid.split("@")[0]; };
  const ruleLine = (r, i) => (i + 1) + ". " + (r.enabled ? "" : "(off) ") + (r.muteUntil > now() ? "(muted) " : "") + r.name + " – " + describe(r, chatName);

  async function handle(update) {
    const m = update && update.message;
    if (!m || typeof m.text !== "string" || !m.chat) return;
    const t = settings.get().telegram, id = String(m.chat.id), text = m.text.trim();
    // Pairing: only the exact code from the app, only while one is showing.
    if (!t.chatId) {
      const code = (/^\/start(?:@\w+)?\s+(\S+)$/.exec(text) || [])[1];
      if (code && t.pairCode && code === t.pairCode) { settings.update({ telegram: { chatId: id, pairCode: "" } }); await reply("Paired. This chat will now get your alerts. Send /help to see what I can do."); }
      return;
    }
    if (id !== String(t.chatId)) return;       // anyone else is ignored without a word

    const [cmdRaw, ...rest] = text.split(/\s+/), cmd = cmdRaw.toLowerCase().replace(/@\w+$/, ""), arg = rest.join(" ");
    const rules = settings.rules();
    if (cmd === "/start" || cmd === "/help") return reply(HELP);
    if (cmd === "/status") {
      const w = wa.state(), s = engine.status();
      return reply("WhatsApp: " + (w.state === "open" ? "linked and listening" : w.state) + "\nWatches on: " + rules.filter(r => r.enabled).length + " of " + rules.length + "\nSmart check: " + (ai.available() ? ai.backend() : "off") + "\nLast alert: " + (s.lastAlertAt ? new Date(s.lastAlertAt).toISOString().replace("T", " ").slice(0, 16) + " UTC" : "none yet"));
    }
    if (cmd === "/rules") return reply(rules.length ? rules.map(ruleLine).join("\n") : "No watches yet. Tell me what to watch, e.g. “watch all groups for water or electricity updates”.");
    if (cmd === "/mute" || cmd === "/unmute") {
      const n = parseInt(rest[0], 10), r = rules[n - 1];
      if (!r) return reply("Which watch? Send /rules for the numbers, then e.g. /mute 2 or /unmute 2.");
      if (cmd === "/unmute") { settings.patchRule(r.id, { muteUntil: 0, enabled: true }); return reply("Watch " + n + " is on again."); }
      const hours = Math.max(1, Math.min(720, parseFloat(rest[1]) || 8));
      settings.patchRule(r.id, { muteUntil: now() + hours * 3600000 }); return reply("Watch " + n + " paused for " + hours + " hour" + (hours === 1 ? "" : "s") + ".");
    }
    if (cmd === "/digest") {
      const h = Math.max(1, Math.min(168, parseFloat(rest[0]) || 24)), list = engine.digest(h);
      return reply(list.length ? "Alerts in the last " + h + " hours:\n" + list.slice(0, 25).map(a => "• " + a.ruleName + " – " + (a.senderName || a.chatName) + (a.reason ? " (" + a.reason + ")" : "")).join("\n") : "Nothing in the last " + h + " hours.");
    }
    if (cmd === "/cancel") { pending = null; return reply("Dropped."); }
    if (cmd === "/confirm") {
      if (!pending) return reply("Nothing waiting. Tell me what to watch first.");
      const res = settings.saveRule(pending); pending = null;
      return reply(res.error ? "Couldn't save it: " + res.error : "Done. Watching " + describe(res.rule, chatName) + ". /rules shows all your watches.");
    }
    // Anything else that sounds like a request becomes a draft to confirm.
    if (/^(\/watch\b|watch\b|monitor\b|keep an eye|tell me when|let me know when|alert me|notify me)/i.test(text)) {
      const d = draft(text.replace(/^\/watch\s*/i, ""), store.chats(500).filter(c => !c.never && c.source === "whatsapp"));
      const r = cleanRule({ ...d.rule, mode: ai.available() ? "both" : "keywords", detail: settings.get().defaultDetail });
      const why = problem(r);
      if (why || d.needs.includes("chat")) { pending = null; return reply((why || "I couldn't tell which chat you meant.") + " Try naming the chat exactly, or say “all groups”."); }
      pending = r;
      return reply("I'll watch " + describe(r, chatName) + (r.priority !== "normal" ? " (" + r.priority + ")" : "") + (r.detail === "snippet" ? ", with a snippet of the message" : ", short alerts") + ".\nSend /confirm to save it, or /cancel.");
    }
    return reply("I didn't catch that. Send /help for what I can do.");
  }

  async function poll() {
    if (running) return; running = true;
    try {
      while (running) {
        const t = settings.get().telegram;
        if (!t.token) { await new Promise(r => { timer = setTimeout(r, 5000); }); continue; }
        if (t.token !== lastToken) {
          lastToken = t.token; offset = 0;
          try { const r = await doFetch("https://api.telegram.org/bot" + t.token + "/getMe", { signal: AbortSignal.timeout(15000) }); const j = await r.json(); if (j.ok) settings.update({ telegram: { botName: j.result.username || "" } }); } catch (e) { log("getMe: " + e.message); }
        }
        try {
          const r = await doFetch("https://api.telegram.org/bot" + t.token + "/getUpdates?timeout=25&offset=" + offset + "&allowed_updates=%5B%22message%22%5D", { signal: AbortSignal.timeout(40000) });
          if (!r.ok) throw new Error("getUpdates " + r.status);
          const j = await r.json();
          for (const u of j.result || []) { offset = u.update_id + 1; try { await handle(u); } catch (e) { log("telegram command: " + e.message); } }
        } catch (e) { log("telegram poll: " + e.message); await new Promise(r => { timer = setTimeout(r, 10000); }); }
      }
    } finally { running = false; }
  }
  return { handle, start() { if (!running) poll(); }, stop() { running = false; clearTimeout(timer); }, pending: () => pending };
};
