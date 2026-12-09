// "Tell it in words": turns a sentence like "watch the Berea Dental group for anything dental" or
// "monitor all groups and conversations about water or electricity" into a watch rule draft.
// Works with no AI at all (plain pattern matching); the page and the Telegram bot show the draft for the owner to confirm.
"use strict";
const { PRESETS, PRESET_HINTS, norm } = require("./rules");

const STOP = new Set(["any", "all", "anything", "everything", "message", "messages", "msg", "msgs", "related", "relating", "update", "updates", "news", "info", "information", "talk", "talks", "discussion", "discussions", "mention", "mentions", "mentioning", "regarding", "concerning", "about", "to", "the", "a", "an", "of", "on", "in", "me", "my", "please", "that", "is", "are", "was", "when", "if", "when", "someone", "anyone", "says", "said", "speaks", "spoken", "spoke", "talking", "stuff", "things", "notify", "tell", "alert", "watch", "monitor", "group", "groups", "chat", "chats", "conversation", "conversations", "and", "or", "for", "with", "from"]);
const tokens = s => norm(s).replace(/[^a-z0-9' ]+/g, " ").split(" ").filter(Boolean);
const wordsKeep = s => norm(s).replace(/[^a-z0-9'\- ]+/g, " ").split(" ").filter(Boolean);   // keeps hyphens: "break-ins"

// Find the chat(s) a sentence names. Whole-name matches win; otherwise the chat sharing the most of its name's words (at least 60 %).
function findChats(text, chats) {
  const t = " " + norm(text).replace(/[^a-z0-9' ]+/g, " ").replace(/\s+/g, " ") + " ";
  const exact = [];
  for (const c of chats) { const n = norm(c.name || "").replace(/[^a-z0-9' ]+/g, " ").replace(/\s+/g, " ").trim(); if (n.length >= 3 && t.includes(" " + n + " ")) exact.push({ c, score: n.length }); }
  if (exact.length) { exact.sort((a, b) => b.score - a.score); const top = exact[0].score; return exact.filter(e => e.score === top || e.score >= top * 0.8).map(e => e.c).slice(0, 5); }
  const GENERIC = new Set(["group", "groups", "chat", "chats", "the", "and", "for"]);
  const words = new Set(tokens(text).filter(w => w.length > 2));
  let best = [], bestScore = 0;
  for (const c of chats) {
    const nt = tokens(c.name || "").filter(w => w.length > 2 && !GENERIC.has(w));
    if (!nt.length) continue;
    const common = nt.filter(w => words.has(w)).length, score = common / nt.length;
    if (common && score >= 0.6) { if (score > bestScore) { best = [c]; bestScore = score; } else if (score === bestScore) best.push(c); }
  }
  return best.length === 1 ? best : [];
}

function draft(text, chats = []) {
  const raw = String(text || "").trim().slice(0, 500), low = norm(raw);
  const notes = [], needs = [];
  const rule = { scope: { mode: "all", chats: [], kinds: "both" }, topic: { presets: [], words: [] }, mode: "keywords", detail: "minimal", priority: "normal" };
  if (!raw) return { rule, notes, needs: ["text"] };

  // What to watch for
  for (const id of Object.keys(PRESETS)) if (PRESET_HINTS[id].test(low)) rule.topic.presets.push(id);
  // Own words after "for / about / regarding / mentioning ...", minus the filler and the words a preset already covers
  const m = /\b(?:for|about|regarding|concerning|mentioning|mentions?|containing|that say|saying)\b\s+(.+)$/i.exec(raw);
  if (m) {
    const tail = norm(m[1]).replace(/\b(in|on|from|within) (the |my )?[^,]*\b(group|chat|conversation)s?\b.*$/, "");
    const preset = new RegExp(Object.values(PRESET_HINTS).map(r => r.source.replace(/^\\b\(|\)\\b$/g, "")).join("|"), "i");
    for (const part of tail.split(/\s*(?:,|\bor\b|\band\b|\/|;)\s*/)) {
      const ws = wordsKeep(part).filter(w => !STOP.has(w));
      if (!ws.length || preset.test(ws.join(" "))) continue;
      const phrase = ws.join(" ");
      if (phrase.length >= 3 && phrase.length <= 40) rule.topic.words.push(phrase);
    }
  }
  rule.topic.words = [...new Set(rule.topic.words)].slice(0, 8);
  if (!rule.topic.presets.length && !rule.topic.words.length) needs.push("topic");

  // Where to watch
  const allGroups = /\ball (?:my |the )?groups?\b/.test(low), allChats = /\ball (?:my |the )?(?:chats|conversations|messages)\b|\bevery(?:thing| chat| conversation)\b|\beverywhere\b/.test(low);
  if (allGroups || allChats) {
    rule.scope.mode = "all";
    rule.scope.kinds = allGroups && !/conversations?|chats?\b(?!.*groups)|one.to.one|individual|direct|private|people|contacts/.test(low.replace(/all (my |the )?groups?/, "")) ? "groups" : "both";
    if (/\b(all )?(one.to.one|individual|direct|private) (chats|conversations|messages)\b/.test(low) && !allGroups) rule.scope.kinds = "direct";
  } else {
    const found = findChats(raw, chats);
    if (found.length) { rule.scope = { mode: "chats", chats: found.map(c => c.jid), kinds: "both" }; notes.push("Watching " + found.map(c => c.name).join(", ") + "."); }
    else if (/\b(this|that|the) (group|chat|conversation)\b|\b(group|chat)\b/.test(low) && chats.length) needs.push("chat");
    else if (!chats.length) notes.push("No chats known yet, so I couldn't match a name. Pick the chat below, or choose all chats.");
    else rule.scope.mode = "all";
  }

  // How to tell the owner
  if (/\burgent(ly)?\b|\bimmediately\b|\basap\b|\bright away\b/.test(low)) rule.priority = "urgent";
  else if (/\bquiet(ly)?\b|\bsilent(ly)?\b|\bno sound\b/.test(low)) rule.priority = "silent";
  if (/\b(with|include|show|send)\b.{0,20}\b(details?|snippets?|text|the message|what (?:was|is) said)\b|\bwhat they said\b/.test(low)) rule.detail = "snippet";
  if (/\b(just|only) (tell|let) me (who|where)\b|\bno details?\b|\bkeep it (short|private)\b/.test(low)) rule.detail = "minimal";

  const what = [...rule.topic.presets.map(p => PRESETS[p].label), ...rule.topic.words].join(" / ") || "Watch";
  const where = rule.scope.mode === "chats" ? (chats.find(c => c.jid === rule.scope.chats[0]) || {}).name || "chat" : rule.scope.kinds === "groups" ? "all groups" : "all chats";
  rule.name = (what + " in " + where).slice(0, 80);
  return { rule, notes, needs };
}

module.exports = { draft, findChats };
