// Watch rules: who to watch (one chat, several chats, or every group / conversation) and what to watch for (topic words and/or a plain-English description).
// Pure functions only (no network, no disk), so test.js can check every rule without WhatsApp.
"use strict";

// Topic presets. Words are matched as whole words or phrases, ignoring case and accents. "/.../" is a regular expression.
// Tuned for South Africa (load shedding, Eskom, eThekwini / municipal water). Edit freely: a rule can also carry its own words.
const PRESETS = {
  dental: { label: "Dental", words: ["dental", "dentist", "dentistry", "patient", "patients", "appointment", "appointments", "extraction", "crown", "crowns", "root canal", "denture", "dentures", "filling", "braces", "hygienist", "sada", "x-ray", "xray", "locum", "medical aid", "practice"] },
  water: { label: "Water", words: ["water", "no water", "water outage", "water cut", "water cuts", "burst pipe", "burst main", "reservoir", "low pressure", "water pressure", "water restrictions", "water shedding", "tanker", "tankers", "water is off", "water is back"] },
  electricity: { label: "Electricity", words: ["electricity", "load shedding", "loadshedding", "load-shedding", "/stage [1-8]/", "power outage", "power cut", "power cuts", "no power", "power is off", "power is back", "power failure", "eskom", "city power", "substation", "transformer", "tripped", "outage", "outages", "blackout", "lights are off", "lights are back", "power"] }
};
const PRESET_HINTS = { // words people say that point at a preset
  dental: /\b(dental|dentist|dentistry|teeth|tooth|patients?)\b/,
  water: /\b(water|burst pipes?|pipes?|reservoir)\b/,
  electricity: /\b(electricity|electric|power|load ?shedding|eskom|outages?|blackouts?)\b/
};

const norm = s => String(s == null ? "" : s).normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim();
const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const wordRe = new Map();
function compile(word) {
  if (wordRe.has(word)) return wordRe.get(word);
  let re = null;
  const m = /^\/(.+)\/$/.exec(word);
  try { re = m ? new RegExp("(?<![a-z0-9])(?:" + m[1] + ")(?![a-z0-9])", "i") : new RegExp("(?<![a-z0-9])" + escapeRe(norm(word)).replace(/\s+/g, "\\s+") + "(?![a-z0-9])", "i"); } catch { re = null; }
  if (wordRe.size > 2000) wordRe.clear();
  wordRe.set(word, re); return re;
}

// All the words a rule watches for: its presets plus its own words.
function wordsOf(rule) {
  const t = (rule && rule.topic) || {}, out = [];
  for (const id of t.presets || []) if (PRESETS[id]) out.push(...PRESETS[id].words);
  for (const w of t.words || []) if (String(w).trim()) out.push(String(w).trim());
  return [...new Set(out)];
}

// Which of the rule's words appear in the text (returns the list, empty = no match).
function hits(rule, text) {
  const t = norm(text);
  if (!t) return [];
  const found = [];
  for (const w of wordsOf(rule)) { const re = compile(w); if (re && re.test(t)) found.push(w); if (found.length >= 6) break; }
  return found;
}

// Is this chat inside the rule's scope?
function inScope(rule, chat) {
  const s = (rule && rule.scope) || {};
  if (!chat || !chat.jid) return false;
  if ((s.exclude || []).includes(chat.jid)) return false;
  if (!(s.sources || ["whatsapp"]).includes(chat.source || "whatsapp")) return false;
  if (s.mode === "chats") return (s.chats || []).includes(chat.jid);
  const k = s.kinds || "both";
  return k === "both" || (k === "groups" && !!chat.group) || (k === "direct" && !chat.group);
}

// What a rule needs for a message. `candidate` = worth looking at; `needsAI` = a smart check decides. Pure: the engine does the rest.
function plan(rule, msg, chat, now = Date.now()) {
  if (!rule || !rule.enabled) return { candidate: false, why: "off" };
  if (rule.muteUntil && rule.muteUntil > now) return { candidate: false, why: "muted" };
  if (!inScope(rule, chat)) return { candidate: false, why: "scope" };
  const text = String((msg && msg.text) || "");
  if (!text.trim()) return { candidate: false, why: "no text" };
  const found = hits(rule, text), mode = rule.mode || "keywords";
  if (mode === "keywords") return found.length ? { candidate: true, needsAI: false, hits: found } : { candidate: false, why: "no words" };
  if (mode === "both") return found.length ? { candidate: true, needsAI: true, hits: found } : { candidate: false, why: "no words" };
  // "ai": every in-scope message gets the smart check (kept short and capped by the engine)
  return text.trim().length >= 12 ? { candidate: true, needsAI: true, hits: found } : { candidate: false, why: "too short" };
}

const ID = /^[a-z0-9-]{3,40}$/;
const JID = /^(?:gmail:[\w.@:+\/ -]{1,160}|[0-9a-zA-Z._:+-]{3,80}@(?:s\.whatsapp\.net|g\.us|lid|c\.us))$/;
const clampStr = (s, n) => String(s == null ? "" : s).replace(/[\u0000-\u001f]/g, " ").trim().slice(0, n);
const uniq = a => [...new Set(a)];

// Cleans a rule that came from the page (or from a draft). Anything unknown is dropped.
function cleanRule(r, now = Date.now()) {
  r = r || {};
  const s = r.scope || {}, t = r.topic || {};
  const jids = a => uniq((Array.isArray(a) ? a : []).map(x => String(x)).filter(x => JID.test(x))).slice(0, 200);
  const out = {
    id: ID.test(String(r.id || "")) ? String(r.id) : "w-" + now.toString(36) + Math.random().toString(36).slice(2, 6),
    name: clampStr(r.name, 80) || "Watch",
    enabled: r.enabled !== false,
    scope: { mode: s.mode === "chats" ? "chats" : "all", sources: (() => { const a = uniq((Array.isArray(s.sources) ? s.sources : ["whatsapp"]).filter(x => x === "whatsapp" || x === "gmail")); return a.length ? a : ["whatsapp"]; })(), chats: jids(s.chats), kinds: ["groups", "direct", "both"].includes(s.kinds) ? s.kinds : "both", exclude: jids(s.exclude) },
    topic: {
      presets: uniq((Array.isArray(t.presets) ? t.presets : []).filter(p => PRESETS[p])),
      words: uniq((Array.isArray(t.words) ? t.words : []).map(w => clampStr(w, 60)).filter(Boolean)).slice(0, 60),
      describe: clampStr(t.describe, 400)
    },
    mode: ["keywords", "both", "ai"].includes(r.mode) ? r.mode : "keywords",
    detail: ["minimal", "snippet"].includes(r.detail) ? r.detail : "minimal",
    priority: ["normal", "urgent", "silent"].includes(r.priority) ? r.priority : "normal",
    notify: uniq((Array.isArray(r.notify) ? r.notify : []).filter(c => c === "telegram" || c === "ntfy")),
    cooldownMin: Math.max(0, Math.min(1440, Math.round(Number.isFinite(+r.cooldownMin) ? +r.cooldownMin : 5))),
    muteUntil: Number.isFinite(+r.muteUntil) && +r.muteUntil > now ? Math.round(+r.muteUntil) : 0,
    created: Number.isFinite(+r.created) && +r.created > 0 ? Math.round(+r.created) : now
  };
  return out;
}

// What is wrong with a rule that cannot be saved (empty string = fine).
function problem(rule) {
  if (rule.scope.mode === "chats" && !rule.scope.chats.length) return "Pick at least one chat, or choose all chats.";
  const hasWords = rule.topic.presets.length || rule.topic.words.length;
  if (rule.mode === "ai" && !rule.topic.describe) return "Describe what the smart check should look for.";
  if (rule.mode !== "ai" && !hasWords) return "Add a topic (a preset or some words) to watch for.";
  if (rule.mode === "both" && !rule.topic.describe && !hasWords) return "Add a topic to watch for.";
  return "";
}

// One short plain-English line for a rule, for the list and for Telegram.
function describe(rule, chatName = id => id) {
  const s = rule.scope;
  const where = s.mode === "chats" ? (s.chats.length === 1 ? chatName(s.chats[0]) : s.chats.length + " chats") : (s.kinds === "groups" ? "all groups" : s.kinds === "direct" ? "all one-to-one chats" : "all groups and conversations");
  const what = [...rule.topic.presets.map(p => PRESETS[p].label.toLowerCase()), ...rule.topic.words.slice(0, 3)].join(", ") || (rule.topic.describe ? "“" + rule.topic.describe.slice(0, 50) + "”" : "anything");
  return what + " in " + where;
}

module.exports = { PRESETS, PRESET_HINTS, norm, wordsOf, hits, inScope, plan, cleanRule, problem, describe };
