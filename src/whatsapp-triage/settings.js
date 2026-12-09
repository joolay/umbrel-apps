// Settings and watch rules, kept as two small JSON files in the app's data folder (so updates never reset them).
// settings.json holds secrets (bot token, API key), so it is written with mode 0600 and the page only ever sees "is it set", never the value.
"use strict";
const fs = require("fs"), path = require("path");
const { cleanRule, problem } = require("./rules");

const clean = (s, n) => String(s == null ? "" : s).replace(/[\u0000-\u001f]/g, "").trim().slice(0, n);
const DEFAULTS = () => ({
  telegram: { token: "", chatId: "", botName: "", pairCode: "" },
  ntfy: { url: "https://ntfy.sh", topic: "", token: "" },
  ai: { backend: "none", apiKey: "", model: "claude-haiku-5-5", ollamaUrl: "http://host.docker.internal:11434", ollamaModel: "llama3.2" },
  retentionDays: 14,
  defaultDetail: "minimal",
  quiet: { on: false, from: "22:00", to: "06:00" },
  tz: process.env.TZ || "Africa/Johannesburg"
});

module.exports = function makeSettings({ dataDir, env = process.env }) {
  fs.mkdirSync(dataDir, { recursive: true });
  const sFile = path.join(dataDir, "settings.json"), rFile = path.join(dataDir, "rules.json");
  const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return d; } };
  const writeJson = (f, o, mode) => { const t = f + ".tmp"; fs.writeFileSync(t, JSON.stringify(o, null, 1), { mode: mode || 0o644 }); fs.renameSync(t, f); };
  let settings = merge(DEFAULTS(), readJson(sFile, {})), rules = (readJson(rFile, []) || []).map(r => cleanRule(r));

  function merge(base, over) {
    const out = { ...base };
    for (const k of Object.keys(base)) if (over && over[k] !== undefined) out[k] = (base[k] && typeof base[k] === "object" && !Array.isArray(base[k])) ? { ...base[k], ...(over[k] || {}) } : over[k];
    return out;
  }
  const saveS = () => writeJson(sFile, settings, 0o600), saveR = () => writeJson(rFile, rules);

  return {
    get: () => settings,
    // What the page may see: whether each secret is set, never the secret.
    view() {
      const s = settings, key = s.ai.apiKey || env.ANTHROPIC_API_KEY || "";
      return {
        telegram: { configured: !!s.telegram.token, paired: !!s.telegram.chatId, botName: s.telegram.botName || "", pairCode: s.telegram.pairCode || "" },
        ntfy: { configured: !!(s.ntfy.topic), url: s.ntfy.url, topic: s.ntfy.topic, hasToken: !!s.ntfy.token },
        ai: { backend: s.ai.backend, model: s.ai.model, hasKey: !!key, ollamaUrl: s.ai.ollamaUrl, ollamaModel: s.ai.ollamaModel },
        retentionDays: s.retentionDays, defaultDetail: s.defaultDetail, quiet: s.quiet, tz: s.tz
      };
    },
    // Changes from the page. A blank secret field means "leave it as it is"; `clear: [...]` removes one.
    update(b = {}) {
      const s = settings;
      if (b.telegram) { const t = b.telegram; if (clean(t.token, 200)) { s.telegram.token = clean(t.token, 200); s.telegram.chatId = ""; s.telegram.botName = ""; } if (t.pairCode !== undefined) s.telegram.pairCode = clean(t.pairCode, 12); if (t.botName !== undefined) s.telegram.botName = clean(t.botName, 64); if (t.chatId !== undefined) s.telegram.chatId = clean(t.chatId, 24); }
      if (b.ntfy) { const n = b.ntfy; if (n.url !== undefined) { const u = clean(n.url, 200).replace(/\/+$/, ""); if (!u || /^https?:\/\/[^\s]+$/.test(u)) s.ntfy.url = u || "https://ntfy.sh"; } if (n.topic !== undefined) s.ntfy.topic = clean(n.topic, 100).replace(/[^\w.-]/g, ""); if (clean(n.token, 200)) s.ntfy.token = clean(n.token, 200); }
      if (b.ai) { const a = b.ai; if (["none", "claude", "ollama"].includes(a.backend)) s.ai.backend = a.backend; if (clean(a.apiKey, 300)) s.ai.apiKey = clean(a.apiKey, 300); if (a.model !== undefined && clean(a.model, 80)) s.ai.model = clean(a.model, 80); if (a.ollamaUrl !== undefined && /^https?:\/\/[^\s]+$/.test(clean(a.ollamaUrl, 200))) s.ai.ollamaUrl = clean(a.ollamaUrl, 200).replace(/\/+$/, ""); if (a.ollamaModel !== undefined && clean(a.ollamaModel, 80)) s.ai.ollamaModel = clean(a.ollamaModel, 80); }
      for (const c of Array.isArray(b.clear) ? b.clear : []) {
        if (c === "telegram") s.telegram = DEFAULTS().telegram; else if (c === "ntfy") s.ntfy = DEFAULTS().ntfy; else if (c === "aiKey") s.ai.apiKey = ""; else if (c === "telegramPair") s.telegram.chatId = "";
      }
      if (Number.isFinite(+b.retentionDays)) s.retentionDays = Math.max(1, Math.min(90, Math.round(+b.retentionDays)));
      if (["minimal", "snippet"].includes(b.defaultDetail)) s.defaultDetail = b.defaultDetail;
      if (b.quiet && typeof b.quiet === "object") { const q = b.quiet, hm = /^([01]\d|2[0-3]):[0-5]\d$/; s.quiet = { on: !!q.on, from: hm.test(q.from) ? q.from : s.quiet.from, to: hm.test(q.to) ? q.to : s.quiet.to }; }
      if (typeof b.tz === "string" && /^[A-Za-z_]+\/[A-Za-z_+\-0-9/]+$/.test(b.tz)) { try { new Intl.DateTimeFormat("en", { timeZone: b.tz }); s.tz = b.tz; } catch { /* unknown zone: keep the old one */ } }
      saveS();
    },
    rules: () => rules,
    rule: id => rules.find(r => r.id === id) || null,
    // Save a rule (new or edited). Returns { rule } or { error }.
    saveRule(input) {
      const r = cleanRule(input), why = problem(r);
      if (why) return { error: why };
      const i = rules.findIndex(x => x.id === r.id);
      if (i >= 0) { r.created = rules[i].created; rules[i] = r; } else { if (rules.length >= 100) return { error: "That is a lot of watches (100). Remove some first." }; rules.push(r); }
      saveR(); return { rule: r };
    },
    patchRule(id, patch) { const r = rules.find(x => x.id === id); if (!r) return null; if (typeof patch.enabled === "boolean") r.enabled = patch.enabled; if (patch.muteUntil !== undefined) r.muteUntil = Number.isFinite(+patch.muteUntil) && +patch.muteUntil > Date.now() ? Math.round(+patch.muteUntil) : 0; saveR(); return r; },
    deleteRule(id) { const n = rules.length; rules = rules.filter(r => r.id !== id); if (rules.length !== n) saveR(); return rules.length !== n; }
  };
};
