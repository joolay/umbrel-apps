// Sending an alert to the owner: Telegram bot and/or ntfy. Alerts are short by default (who, where, which watch);
// a watch can ask for a snippet of the message too. Quiet hours turn a normal alert silent; "urgent" always gets through.
"use strict";

const clip = (s, n) => { s = String(s || "").replace(/\s+/g, " ").trim(); return s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s; };

// The text of an alert. `detail` is "minimal" or "snippet".
function format(a, detail) {
  const where = a.chatName ? (a.senderName && a.senderName !== a.chatName ? a.senderName + " in " + a.chatName : a.chatName) : (a.senderName || "someone");
  const title = (a.urgent ? "Urgent: " : "") + a.ruleName;
  let body = where;
  if (a.reason) body += "\n" + clip(a.reason, 120);
  if (detail === "snippet" && a.snippet) body += "\n“" + clip(a.snippet, 200) + "”";
  return { title, body, text: title + "\n" + body };
}

function isQuiet(settings, date = new Date()) {
  const q = settings.quiet || {};
  if (!q.on) return false;
  let hm;
  try { hm = new Intl.DateTimeFormat("en-GB", { timeZone: settings.tz || "Africa/Johannesburg", hour: "2-digit", minute: "2-digit", hour12: false }).format(date); } catch { return false; }
  const to = s => { const [h, m] = s.split(":").map(Number); return h * 60 + m; };
  const now = to(hm.replace(/^24:/, "00:")), from = to(q.from), end = to(q.to);
  return from === end ? false : from < end ? now >= from && now < end : now >= from || now < end;
}

module.exports = function makeNotify({ settings, fetchImpl }) {
  const doFetch = fetchImpl || ((...a) => fetch(...a));
  const channels = () => { const s = settings.get(), out = []; if (s.telegram.token && s.telegram.chatId) out.push("telegram"); if (s.ntfy.topic) out.push("ntfy"); return out; };

  async function telegram(text, { silent = false, markup } = {}) {
    const s = settings.get().telegram;
    const r = await doFetch("https://api.telegram.org/bot" + s.token + "/sendMessage", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ chat_id: s.chatId, text: text.slice(0, 3900), disable_notification: !!silent, disable_web_page_preview: true, ...(markup ? { reply_markup: markup } : {}) }), signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error("Telegram answered " + r.status);
  }
  async function ntfy(title, body, { urgent = false, silent = false } = {}) {
    const n = settings.get().ntfy, headers = { "content-type": "application/json" };
    if (n.token) headers.authorization = "Bearer " + n.token;
    const r = await doFetch(n.url, { method: "POST", headers, body: JSON.stringify({ topic: n.topic, title: clip(title, 120), message: clip(body, 1000), priority: urgent ? 5 : silent ? 2 : 3, tags: urgent ? ["rotating_light"] : ["speech_balloon"] }), signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error("ntfy answered " + r.status);
  }

  return {
    channels, telegram, ntfy, format, isQuiet: d => isQuiet(settings.get(), d),
    // Send one alert to the channels the watch asks for (none chosen = every channel that is set up). Returns the channels that worked.
    async alert(a, rule) {
      const want = (rule.notify && rule.notify.length ? rule.notify : channels()).filter(c => channels().includes(c));
      const f = format(a, rule.detail), silent = rule.priority === "silent" || (rule.priority !== "urgent" && isQuiet(settings.get()));
      const urgent = rule.priority === "urgent" || a.urgent, ok = [], errors = [];
      for (const c of want) {
        try { if (c === "telegram") await telegram(f.text, { silent: silent && !urgent }); else await ntfy(f.title, f.body, { urgent, silent: silent && !urgent }); ok.push(c); }
        catch (e) { errors.push(c + ": " + e.message); }
      }
      return { ok, errors };
    },
    async test() {
      const results = {};
      for (const c of channels()) { try { if (c === "telegram") await telegram("Comms Triage: test alert. If you can read this, Telegram works."); else await ntfy("Comms Triage", "Test alert. If you can read this, ntfy works."); results[c] = "ok"; } catch (e) { results[c] = e.message; } }
      return results;
    }
  };
};
module.exports.format = format; module.exports.isQuiet = isQuiet; module.exports.clip = clip;
