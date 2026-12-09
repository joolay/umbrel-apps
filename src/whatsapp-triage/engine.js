// The engine: every message from any source (WhatsApp now, Gmail next) comes in through ingest(), is stored (unless the chat is on the
// "never store" list), and is checked against every watch. A match becomes an alert, saved and sent to Telegram and/or ntfy.
"use strict";
const rules = require("./rules");

module.exports = function makeEngine({ store, settings, ai, notify, now = Date.now, log = () => {} }) {
  const lastAlert = new Map();   // "ruleId|chat" -> ms, for the per-watch cooldown
  const status = { lastMessageAt: 0, lastAlertAt: 0, aiSkipped: 0, notifyErrors: [] };
  const sec = ms => Math.floor(ms / 1000);

  async function judge(rule, p, m, chat) {
    // Returns { ok, reason, urgent } or null when the message should not alert.
    if (!p.needsAI) return { ok: true, reason: p.hits.length ? "mentions " + p.hits.slice(0, 3).join(", ") : "", urgent: false };
    if (ai.available() && ai.allow()) {
      try {
        const v = await ai.classify({ rule, msg: m, chat, context: store.context(chat.jid, m.ts, 3) });
        return v.match ? { ok: true, reason: v.reason || (p.hits.length ? "mentions " + p.hits.slice(0, 3).join(", ") : ""), urgent: v.urgent } : null;
      } catch (e) { log("smart check failed: " + e.message); }
    } else if (ai.available()) { status.aiSkipped++; }
    // The smart check is off, busy or failed. For "keywords + smart" it is better to over-alert than to miss something; "smart only" stays quiet.
    return rule.mode === "both" ? { ok: true, reason: "mentions " + p.hits.slice(0, 3).join(", ") + " (smart check unavailable)", urgent: false } : null;
  }

  async function ingest(m) {
    const chat = { jid: m.chat.jid, source: m.source || "whatsapp", name: m.chat.name || "", group: !!m.chat.group };
    store.chat(chat.jid, { source: chat.source, name: chat.name, group: chat.group, ts: m.ts });
    const known = store.getChat(chat.jid) || chat;
    if (known.never) return [];
    chat.name = known.name || chat.name;
    if (!store.message(chat.jid, { id: m.id, sender: m.sender, senderName: m.senderName, ts: m.ts, text: m.text, mine: m.mine })) return [];
    status.lastMessageAt = now();
    if (!m.live || m.mine || !m.text) return [];
    if (now() - m.ts * 1000 > 15 * 60 * 1000) return [];     // old news (a reconnect catching up) never alerts
    const raised = [];
    for (const rule of settings.rules()) {
      const p = rules.plan(rule, { text: m.text }, chat, now());
      if (!p.candidate) continue;
      const key = rule.id + "|" + chat.jid, last = lastAlert.get(key) || 0;
      if (rule.cooldownMin && now() - last < rule.cooldownMin * 60000) continue;
      const v = await judge(rule, p, m, chat);
      if (!v) continue;
      lastAlert.set(key, now());
      if (lastAlert.size > 5000) lastAlert.clear();
      const a = { ts: sec(now()), ruleId: rule.id, ruleName: rule.name, chat: chat.jid, chatName: chat.name, senderName: m.senderName || "", snippet: rule.detail === "snippet" ? String(m.text).slice(0, 300) : "", reason: v.reason, urgent: v.urgent || rule.priority === "urgent" };
      a.id = store.addAlert(a);
      status.lastAlertAt = now();
      try { const r = await notify.alert({ ...a, snippet: String(m.text).slice(0, 300) }, rule); store.setSent(a.id, r.ok.join(",")); a.sent = r.ok.join(","); if (r.errors.length) { status.notifyErrors = r.errors.slice(0, 3); log("notify: " + r.errors.join("; ")); } else status.notifyErrors = []; }
      catch (e) { log("notify failed: " + e.message); }
      raised.push(a);
    }
    return raised;
  }

  // "What would this watch have caught in the last N days?" Words only (the smart check is not run, so this costs nothing).
  function dryRun(rule, days = 7) {
    const msgs = store.since(sec(now()) - days * 86400), byChat = new Map(), out = [];
    let total = 0;
    for (const m of msgs) {
      let c = byChat.get(m.chat); if (!c) { c = store.getChat(m.chat) || { jid: m.chat, name: "", group: false, source: "whatsapp" }; byChat.set(m.chat, c); }
      if (c.never) continue;
      const p = rules.plan({ ...rule, enabled: true, muteUntil: 0, mode: rule.mode === "ai" ? "ai" : "keywords" }, { text: m.text }, c, now());
      if (!p.candidate) continue;
      if (rule.mode === "ai") continue;       // would need the smart check
      total++;
      if (out.length < 25) out.push({ ts: m.ts, chatName: c.name || c.jid, senderName: m.sender_name, hits: p.hits, snippet: String(m.text).slice(0, 140) });
    }
    return { days, scanned: msgs.length, total, examples: out, note: rule.mode === "ai" ? "A smart-only watch can't be tried on old messages." : rule.mode === "both" ? "Words only: the smart check would remove some of these." : "" };
  }

  return { ingest, dryRun, status: () => ({ ...status }), digest: hours => store.alertsSince(sec(now()) - hours * 3600) };
};
