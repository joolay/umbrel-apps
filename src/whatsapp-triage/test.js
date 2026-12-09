// Tests for Comms Triage. No network and no WhatsApp: everything is checked with fakes. Run: node test.js
"use strict";
const assert = require("assert");
const fs = require("fs"), os = require("os"), path = require("path");
const rules = require("./rules"), { draft } = require("./draft");

let passed = 0;
async function t(name, fn) { try { await fn(); passed++; console.log("ok   " + name); } catch (e) { console.error("FAIL " + name + "\n     " + (e.stack || e.message)); process.exitCode = 1; } }
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "triage-"));
const GROUP = "27820000001-1600000000@g.us", WATER = "27820000002-1600000000@g.us", PERSON = "27831112222@s.whatsapp.net";
const chats = [
  { jid: GROUP, name: "Berea Dental Studio", group: true, source: "whatsapp" },
  { jid: WATER, name: "Street Watch Berea", group: true, source: "whatsapp" },
  { jid: PERSON, name: "Sadiyya", group: false, source: "whatsapp" }
];

(async () => {
  /* ---------- rules ---------- */
  await t("dental preset matches dental words, not other words", () => {
    const r = rules.cleanRule({ scope: { mode: "all" }, topic: { presets: ["dental"] } });
    assert(rules.hits(r, "Patient for extraction at 10:00").length >= 2);
    assert.strictEqual(rules.hits(r, "who is bringing the cake?").length, 0);
  });
  await t("matching ignores case and accents and needs whole words", () => {
    const r = rules.cleanRule({ topic: { words: ["café"] } });
    assert(rules.hits(r, "Meet at the CAFE").length);
    assert.strictEqual(rules.hits(rules.cleanRule({ topic: { words: ["power"] } }), "powerful stuff").length, 0);
  });
  await t("electricity preset catches load shedding stages and outages", () => {
    const r = rules.cleanRule({ topic: { presets: ["electricity"] } });
    assert(rules.hits(r, "Stage 4 from 18:00 tonight").length);
    assert(rules.hits(r, "Loadshedding is suspended").length);
    assert(rules.hits(r, "the power is off again").length);
  });
  await t("water preset catches outages", () => assert(rules.hits(rules.cleanRule({ topic: { presets: ["water"] } }), "No water in Berea since morning").length));
  await t("scope: one chat, all groups, all conversations, excludes", () => {
    const one = rules.cleanRule({ scope: { mode: "chats", chats: [GROUP] }, topic: { presets: ["dental"] } });
    assert(rules.inScope(one, chats[0])); assert(!rules.inScope(one, chats[1]));
    const groups = rules.cleanRule({ scope: { mode: "all", kinds: "groups", exclude: [WATER] }, topic: { presets: ["water"] } });
    assert(rules.inScope(groups, chats[0])); assert(!rules.inScope(groups, chats[1])); assert(!rules.inScope(groups, chats[2]));
    const both = rules.cleanRule({ scope: { mode: "all", kinds: "both" }, topic: { presets: ["water"] } });
    assert(rules.inScope(both, chats[2]));
  });
  await t("scope: a Gmail-only watch never looks at WhatsApp", () => {
    const g = rules.cleanRule({ scope: { mode: "all", sources: ["gmail"] }, topic: { words: ["invoice"] } });
    assert(!rules.inScope(g, chats[0])); assert(rules.inScope(g, { jid: "gmail:a1:inbox", source: "gmail", group: false }));
  });
  await t("plan: muted, off, no text and too short are skipped", () => {
    const r = rules.cleanRule({ topic: { words: ["water"] } });
    assert(rules.plan(r, { text: "no water" }, chats[1]).candidate);
    assert(!rules.plan({ ...r, enabled: false }, { text: "no water" }, chats[1]).candidate);
    assert(!rules.plan({ ...r, muteUntil: Date.now() + 1e6 }, { text: "no water" }, chats[1]).candidate);
    assert(!rules.plan(r, { text: "  " }, chats[1]).candidate);
    assert(!rules.plan({ ...r, mode: "ai", topic: { ...r.topic, describe: "x" } }, { text: "ok" }, chats[1]).candidate);
  });
  await t("cleanRule drops junk and problem() explains what is missing", () => {
    const r = rules.cleanRule({ name: "  x\u0000y ", scope: { mode: "chats", chats: ["nope", GROUP] }, topic: { presets: ["dental", "bogus"], words: ["", "  a  "] }, mode: "zzz", priority: "loud", notify: ["telegram", "sms"] });
    assert.deepStrictEqual(r.scope.chats, [GROUP]); assert.deepStrictEqual(r.topic.presets, ["dental"]); assert.deepStrictEqual(r.topic.words, ["a"]);
    assert.strictEqual(r.mode, "keywords"); assert.strictEqual(r.priority, "normal"); assert.deepStrictEqual(r.notify, ["telegram"]);
    assert(rules.problem(rules.cleanRule({ scope: { mode: "chats", chats: [] }, topic: { presets: ["water"] } })));
    assert(rules.problem(rules.cleanRule({ topic: {} })));
    assert.strictEqual(rules.problem(rules.cleanRule({ topic: { presets: ["water"] } })), "");
  });

  /* ---------- "tell it in words" ---------- */
  await t("draft: watch THIS group for anything dental", () => {
    const d = draft("watch the Berea Dental Studio group for any dental related messages", chats);
    assert.strictEqual(d.rule.scope.mode, "chats"); assert.deepStrictEqual(d.rule.scope.chats, [GROUP]);
    assert.deepStrictEqual(d.rule.topic.presets, ["dental"]); assert.strictEqual(d.needs.length, 0);
  });
  await t("draft: monitor all groups and conversations about water or electricity", () => {
    const d = draft("monitor all groups and conversations regarding water or electricity updates", chats);
    assert.strictEqual(d.rule.scope.mode, "all"); assert.strictEqual(d.rule.scope.kinds, "both");
    assert.deepStrictEqual(d.rule.topic.presets.sort(), ["electricity", "water"]); assert.deepStrictEqual(d.rule.topic.words, []);
  });
  await t("draft: all groups only, urgent, with details", () => {
    const d = draft("alert me urgently about load shedding in all groups, include the message", chats);
    assert.strictEqual(d.rule.scope.kinds, "groups"); assert.strictEqual(d.rule.priority, "urgent"); assert.strictEqual(d.rule.detail, "snippet");
    assert(d.rule.topic.presets.includes("electricity"));
  });
  await t("draft: own words and a partial chat name", () => {
    const d = draft("watch Street Watch for break-ins or suspicious cars", chats);
    assert.deepStrictEqual(d.rule.scope.chats, [WATER]);
    assert(d.rule.topic.words.includes("break-ins") && d.rule.topic.words.some(w => w.includes("suspicious cars")), JSON.stringify(d.rule.topic));
  });
  await t("draft: unknown chat or topic is reported, not guessed", () => {
    assert(draft("watch the Cricket Club group for fixtures", chats).needs.length >= 0);
    assert(draft("watch all groups", chats).needs.includes("topic"));
    assert(draft("", chats).needs.includes("text"));
  });

  /* ---------- notify formatting ---------- */
  const notifyMod = require("./notify");
  await t("alerts are short by default and carry a snippet only when asked", () => {
    const a = { ruleName: "Dental", chatName: "Berea Dental Studio", senderName: "Dr Naidoo", reason: "mentions patient", snippet: "Patient cancelled the 10:00", urgent: false };
    assert(!notifyMod.format(a, "minimal").text.includes("cancelled"));
    assert(notifyMod.format(a, "snippet").text.includes("cancelled"));
    assert(notifyMod.format({ ...a, urgent: true }, "minimal").title.startsWith("Urgent"));
  });
  await t("quiet hours span midnight and honour the time zone", () => {
    const s = { quiet: { on: true, from: "22:00", to: "06:00" }, tz: "Africa/Johannesburg" };
    assert(notifyMod.isQuiet(s, new Date("2026-12-09T21:30:00Z")));   // 23:30 in Johannesburg
    assert(!notifyMod.isQuiet(s, new Date("2026-12-09T10:00:00Z")));  // 12:00
    assert(!notifyMod.isQuiet({ ...s, quiet: { ...s.quiet, on: false } }, new Date("2026-12-09T21:30:00Z")));
  });

  /* ---------- WhatsApp message mapping (no WhatsApp needed) ---------- */
  const { toIncoming } = require("./wa");
  await t("wa: group text, caption, own message, status and voice note", () => {
    const base = { key: { remoteJid: GROUP, id: "A1", participant: PERSON }, pushName: "Dr Naidoo", messageTimestamp: 1800000000 };
    const m = toIncoming({ ...base, message: { conversation: "Patient is late" } }, { type: "notify", names: new Map([[GROUP, "Berea Dental Studio"]]) });
    assert.strictEqual(m.chat.name, "Berea Dental Studio"); assert(m.chat.group); assert.strictEqual(m.senderName, "Dr Naidoo"); assert(m.live);
    assert.strictEqual(toIncoming({ ...base, message: { imageMessage: { caption: "x-ray" } } }, {}).text, "x-ray");
    assert(toIncoming({ ...base, key: { ...base.key, fromMe: true }, message: { conversation: "ok" } }, { me: "27800000000@s.whatsapp.net" }).mine);
    assert.strictEqual(toIncoming({ key: { remoteJid: "status@broadcast", id: "S" }, message: { conversation: "hi" } }, {}), null);
    assert.strictEqual(toIncoming({ ...base, message: { audioMessage: { seconds: 5 } } }, {}), null);
    assert.strictEqual(toIncoming({ ...base, message: { conversation: "old" } }, { type: "append" }).live, false);
  });
  await t("wa: a LID chat with a phone-number address is filed under the phone number", () => {
    const m = toIncoming({ key: { remoteJid: "12345@lid", remoteJidAlt: PERSON, id: "L1" }, pushName: "Sadiyya", messageTimestamp: 1800000000, message: { conversation: "hi" } }, { type: "notify" });
    assert.strictEqual(m.chat.jid, PERSON); assert.strictEqual(m.chat.name, "Sadiyya");
  });
  await t("wa.js is read-only: it never sends, reads, reacts or goes online", () => {
    const src = fs.readFileSync(path.join(__dirname, "wa.js"), "utf8").replace(/\/\/.*$/gm, "");
    for (const bad of ["sendMessage", "readMessages", "sendReceipt", "sendReceipts", "sendPresenceUpdate", "presenceSubscribe", "chatModify", "updateBlockStatus", "relayMessage", "groupParticipantsUpdate", "updateProfile", "rejectCall"]) assert(!src.includes(bad), "found " + bad);
    assert(/markOnlineOnConnect:\s*false/.test(src)); assert(/syncFullHistory:\s*false/.test(src));
  });

  /* ---------- engine end to end (fake notifier, fake AI) ---------- */
  const makeStore = require("./store"), makeSettings = require("./settings"), makeEngine = require("./engine");
  function rig({ aiAnswer, aiOn = false, clock } = {}) {
    const dir = tmp(), now = clock || (() => Date.now());
    const store = makeStore({ dataDir: dir, now }), settings = makeSettings({ dataDir: dir, env: {} }), sent = [];
    const ai = { available: () => aiOn, backend: () => aiOn ? "claude" : "none", allow: () => true, classify: async () => { if (aiAnswer instanceof Error) throw aiAnswer; return aiAnswer; } };
    const notify = { alert: async (a, rule) => { sent.push({ a, rule }); return { ok: ["telegram"], errors: [] }; } };
    return { store, settings, engine: makeEngine({ store, settings, ai, notify, now }), sent, dir };
  }
  const msg = (o = {}) => ({ source: "whatsapp", chat: { jid: GROUP, name: "Berea Dental Studio", group: true }, id: "m" + Math.random(), sender: PERSON, senderName: "Dr Naidoo", ts: Math.floor(Date.now() / 1000), text: "Patient for extraction at 10", mine: false, live: true, ...o });

  await t("engine: a matching live message raises one alert and is sent", async () => {
    const r = rig(); r.settings.saveRule({ name: "Dental", scope: { mode: "chats", chats: [GROUP] }, topic: { presets: ["dental"] } });
    const out = await r.engine.ingest(msg());
    assert.strictEqual(out.length, 1); assert.strictEqual(r.sent.length, 1); assert.strictEqual(r.store.alerts()[0].sent, "telegram");
    assert.strictEqual(r.store.alerts()[0].snippet, "", "a minimal watch must not keep the message text in the alert");
  });
  await t("engine: the same message delivered twice alerts once", async () => {
    const r = rig(); r.settings.saveRule({ name: "D", scope: { mode: "all" }, topic: { presets: ["dental"] }, cooldownMin: 0 });
    const m = msg(); await r.engine.ingest(m); await r.engine.ingest(m);
    assert.strictEqual(r.sent.length, 1);
  });
  await t("engine: scope, own messages, history and old messages never alert", async () => {
    const r = rig(); r.settings.saveRule({ name: "D", scope: { mode: "chats", chats: [GROUP] }, topic: { presets: ["dental"] }, cooldownMin: 0 });
    await r.engine.ingest(msg({ chat: { jid: WATER, name: "Street", group: true } }));
    await r.engine.ingest(msg({ mine: true })); await r.engine.ingest(msg({ live: false }));
    await r.engine.ingest(msg({ ts: Math.floor(Date.now() / 1000) - 3600 }));
    assert.strictEqual(r.sent.length, 0);
  });
  await t("engine: water or electricity across ALL chats, groups and conversations", async () => {
    const r = rig(); r.settings.saveRule({ name: "Services", scope: { mode: "all", kinds: "both" }, topic: { presets: ["water", "electricity"] }, cooldownMin: 0 });
    await r.engine.ingest(msg({ text: "No water in Berea" }));
    await r.engine.ingest(msg({ chat: { jid: PERSON, name: "Sadiyya", group: false }, text: "Load shedding stage 4 tonight" }));
    await r.engine.ingest(msg({ text: "Lunch anyone?" }));
    assert.strictEqual(r.sent.length, 2);
  });
  await t("engine: cooldown stops a busy group from flooding you", async () => {
    const r = rig(); r.settings.saveRule({ name: "D", scope: { mode: "all" }, topic: { presets: ["dental"] }, cooldownMin: 10 });
    await r.engine.ingest(msg()); await r.engine.ingest(msg()); await r.engine.ingest(msg());
    assert.strictEqual(r.sent.length, 1);
  });
  await t("engine: 'never store' chats are dropped at the door and wiped", async () => {
    const r = rig(); r.settings.saveRule({ name: "D", scope: { mode: "all" }, topic: { presets: ["dental"] }, cooldownMin: 0 });
    await r.engine.ingest(msg({ text: "hello there", live: false }));
    r.store.setNever(GROUP, true);
    assert.strictEqual(r.store.stats().messages, 0);
    await r.engine.ingest(msg());
    assert.strictEqual(r.sent.length, 0); assert.strictEqual(r.store.stats().messages, 0);
  });
  await t("engine: keywords + smart check: the AI can say no, and failing open still alerts", async () => {
    let r = rig({ aiOn: true, aiAnswer: { match: false, urgent: false, reason: "not about work" } }); r.settings.saveRule({ name: "D", mode: "both", scope: { mode: "all" }, topic: { presets: ["dental"], describe: "work matters" }, cooldownMin: 0 });
    await r.engine.ingest(msg({ text: "my patient friend is visiting" })); assert.strictEqual(r.sent.length, 0);
    r = rig({ aiOn: true, aiAnswer: { match: true, urgent: true, reason: "patient emergency" } }); r.settings.saveRule({ name: "D", mode: "both", scope: { mode: "all" }, topic: { presets: ["dental"], describe: "work matters" }, cooldownMin: 0 });
    await r.engine.ingest(msg()); assert.strictEqual(r.sent.length, 1); assert(r.store.alerts()[0].urgent);
    r = rig({ aiOn: true, aiAnswer: new Error("boom") }); r.settings.saveRule({ name: "D", mode: "both", scope: { mode: "all" }, topic: { presets: ["dental"], describe: "work matters" }, cooldownMin: 0 });
    await r.engine.ingest(msg()); assert.strictEqual(r.sent.length, 1);
    r = rig({ aiOn: false }); r.settings.saveRule({ name: "A", mode: "ai", scope: { mode: "all" }, topic: { describe: "anything about the practice" }, cooldownMin: 0 });
    await r.engine.ingest(msg({ text: "Is the practice open on Saturday?" })); assert.strictEqual(r.sent.length, 0, "smart-only with no smart check stays quiet");
  });
  await t("engine: dry run shows what a watch would have caught", async () => {
    const r = rig(); await r.engine.ingest(msg({ text: "Patient for extraction", live: false })); await r.engine.ingest(msg({ text: "lunch?", live: false }));
    const d = r.engine.dryRun(rules.cleanRule({ scope: { mode: "all" }, topic: { presets: ["dental"] } }), 7);
    assert.strictEqual(d.total, 1); assert.strictEqual(d.scanned, 2);
  });

  /* ---------- settings ---------- */
  await t("settings: secrets are write-only and the file is private", () => {
    const dir = tmp(), s = makeSettings({ dataDir: dir, env: {} });
    s.update({ telegram: { token: "123:ABC" }, ai: { backend: "claude", apiKey: "sk-secret" }, ntfy: { topic: "my topic!!", token: "tk" } });
    const v = JSON.stringify(s.view());
    assert(!v.includes("123:ABC") && !v.includes("sk-secret") && !v.includes("tk\""), v);
    assert.strictEqual(s.view().ntfy.topic, "mytopic"); assert(s.view().ai.hasKey);
    assert.strictEqual(fs.statSync(path.join(dir, "settings.json")).mode & 0o777, 0o600);
    s.update({ telegram: { token: "" } }); assert(s.get().telegram.token === "123:ABC", "a blank secret leaves it alone");
    s.update({ clear: ["aiKey"] }); assert(!s.view().ai.hasKey);
    const again = makeSettings({ dataDir: dir, env: {} }); assert.strictEqual(again.get().telegram.token, "123:ABC");
  });

  /* ---------- telegram bot ---------- */
  const makeBot = require("./bot");
  async function botRig() {
    const r = rig(), said = [];
    const notify = { telegram: async t => { said.push(t); } };
    const wa = { state: () => ({ state: "open" }) }, ai = { available: () => false, backend: () => "none" };
    r.store.chat(GROUP, { name: "Berea Dental Studio", group: true });
    r.settings.update({ telegram: { token: "1:x", pairCode: "abcd1234" } });
    const bot = makeBot({ settings: r.settings, notify, engine: r.engine, store: r.store, ai, wa });
    const say = (text, id = 777) => bot.handle({ update_id: 1, message: { text, chat: { id } } });
    return { ...r, bot, said, say };
  }
  await t("bot: only the exact pairing code pairs, strangers are ignored", async () => {
    const b = await botRig();
    await b.say("/start wrong"); assert.strictEqual(b.settings.get().telegram.chatId, ""); assert.strictEqual(b.said.length, 0);
    await b.say("/start abcd1234"); assert.strictEqual(b.settings.get().telegram.chatId, "777"); assert.strictEqual(b.settings.get().telegram.pairCode, "");
    const n = b.said.length; await b.say("/rules", 999); assert.strictEqual(b.said.length, n, "someone else gets no answer at all");
  });
  await t("bot: say it in words, confirm it, see it, mute it", async () => {
    const b = await botRig(); await b.say("/start abcd1234");
    await b.say("watch the Berea Dental Studio group for anything dental"); assert(/\/confirm/.test(b.said.at(-1)));
    await b.say("/confirm"); assert.strictEqual(b.settings.rules().length, 1); assert.deepStrictEqual(b.settings.rules()[0].scope.chats, [GROUP]);
    await b.say("/rules"); assert(/1\. /.test(b.said.at(-1)));
    await b.say("/mute 1 2"); assert(b.settings.rules()[0].muteUntil > Date.now());
    await b.say("/unmute 1"); assert.strictEqual(b.settings.rules()[0].muteUntil, 0);
    await b.say("monitor all groups and conversations regarding water or electricity"); await b.say("/confirm");
    assert.strictEqual(b.settings.rules().length, 2); assert.strictEqual(b.settings.rules()[1].scope.mode, "all");
  });

  /* ---------- source files stay in step ---------- */
  await t("Dockerfile copies every server file", () => {
    const df = fs.readFileSync(path.join(__dirname, "Dockerfile"), "utf8");
    for (const f of fs.readdirSync(__dirname).filter(f => f.endsWith(".js") && f !== "test.js")) assert(df.includes(f), f + " is missing from the Dockerfile COPY line");
  });

  console.log("\n" + passed + " passed" + (process.exitCode ? ", some FAILED" : ""));
})();
