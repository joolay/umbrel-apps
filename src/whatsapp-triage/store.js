// The app's own small database (SQLite, in the app's data folder): chats it has seen, recent message text, and the alerts it has raised.
// Message text is kept only for `retentionDays` (default 14) so a dry run of a new watch has something to look at, then deleted.
"use strict";
const fs = require("fs"), path = require("path");
const { DatabaseSync } = require("node:sqlite");

module.exports = function makeStore({ dataDir, now = Date.now }) {
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, "triage.db"));
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS chats(jid TEXT PRIMARY KEY, source TEXT NOT NULL DEFAULT 'whatsapp', name TEXT NOT NULL DEFAULT '', is_group INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL DEFAULT 0, never INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS messages(chat TEXT NOT NULL, id TEXT NOT NULL, sender TEXT NOT NULL DEFAULT '', sender_name TEXT NOT NULL DEFAULT '', ts INTEGER NOT NULL, text TEXT NOT NULL DEFAULT '', mine INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(chat, id));
    CREATE INDEX IF NOT EXISTS messages_ts ON messages(ts);
    CREATE TABLE IF NOT EXISTS alerts(id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, rule_id TEXT NOT NULL, rule_name TEXT NOT NULL, chat TEXT NOT NULL, chat_name TEXT NOT NULL DEFAULT '', sender_name TEXT NOT NULL DEFAULT '', snippet TEXT NOT NULL DEFAULT '', reason TEXT NOT NULL DEFAULT '', urgent INTEGER NOT NULL DEFAULT 0, sent TEXT NOT NULL DEFAULT '');
    CREATE INDEX IF NOT EXISTS alerts_ts ON alerts(ts);
  `);
  const q = {
    upChat: db.prepare("INSERT INTO chats(jid, source, name, is_group, updated_at) VALUES(?,?,?,?,?) ON CONFLICT(jid) DO UPDATE SET name = CASE WHEN excluded.name != '' THEN excluded.name ELSE chats.name END, is_group = excluded.is_group, updated_at = MAX(chats.updated_at, excluded.updated_at)"),
    nameChat: db.prepare("UPDATE chats SET name = ? WHERE jid = ? AND (name = '' OR name != ?)"),
    getChat: db.prepare("SELECT jid, source, name, is_group AS \"group\", updated_at AS ts, never FROM chats WHERE jid = ?"),
    chats: db.prepare("SELECT c.jid, c.source, c.name, c.is_group AS \"group\", c.updated_at AS ts, c.never, (SELECT COUNT(*) FROM messages m WHERE m.chat = c.jid) AS n FROM chats c ORDER BY c.updated_at DESC LIMIT ?"),
    setNever: db.prepare("UPDATE chats SET never = ? WHERE jid = ?"),
    wipeChat: db.prepare("DELETE FROM messages WHERE chat = ?"),
    addMsg: db.prepare("INSERT OR IGNORE INTO messages(chat, id, sender, sender_name, ts, text, mine) VALUES(?,?,?,?,?,?,?)"),
    recent: db.prepare("SELECT sender_name, text, ts, mine FROM messages WHERE chat = ? AND ts < ? ORDER BY ts DESC LIMIT ?"),
    since: db.prepare("SELECT m.chat, m.id, m.sender, m.sender_name, m.ts, m.text, m.mine FROM messages m WHERE m.ts >= ? AND m.mine = 0 ORDER BY m.ts DESC LIMIT ?"),
    purgeMsgs: db.prepare("DELETE FROM messages WHERE ts < ?"),
    purgeAlerts: db.prepare("DELETE FROM alerts WHERE ts < ?"),
    addAlert: db.prepare("INSERT INTO alerts(ts, rule_id, rule_name, chat, chat_name, sender_name, snippet, reason, urgent, sent) VALUES(?,?,?,?,?,?,?,?,?,?)"),
    setSent: db.prepare("UPDATE alerts SET sent = ? WHERE id = ?"),
    alerts: db.prepare("SELECT id, ts, rule_id AS ruleId, rule_name AS ruleName, chat, chat_name AS chatName, sender_name AS senderName, snippet, reason, urgent, sent FROM alerts ORDER BY ts DESC LIMIT ?"),
    alertsSince: db.prepare("SELECT id, ts, rule_name AS ruleName, chat_name AS chatName, sender_name AS senderName, reason, urgent FROM alerts WHERE ts >= ? ORDER BY ts DESC LIMIT 100"),
    count: db.prepare("SELECT COUNT(*) AS n, MIN(ts) AS first FROM messages")
  };
  const sec = ms => Math.floor(ms / 1000);

  return {
    // A chat seen (or renamed). A blank name never overwrites a known one.
    chat(jid, { source = "whatsapp", name = "", group = false, ts = sec(now()) } = {}) { q.upChat.run(jid, source, String(name || "").slice(0, 120), group ? 1 : 0, ts); },
    rename(jid, name) { if (name) q.nameChat.run(String(name).slice(0, 120), jid, String(name).slice(0, 120)); },
    getChat(jid) { const c = q.getChat.get(jid); return c ? { ...c, group: !!c.group, never: !!c.never } : null; },
    chats(limit = 500) { return q.chats.all(limit).map(c => ({ ...c, group: !!c.group, never: !!c.never })); },
    // "Never store this chat": the chat is dropped at the door from now on, and what was kept is deleted.
    setNever(jid, never) { q.setNever.run(never ? 1 : 0, jid); if (never) q.wipeChat.run(jid); },
    // Returns true when the message is new (false = already seen, so nothing should be raised for it twice).
    message(chat, m) { if (!m.text) return false; return Number(q.addMsg.run(chat, String(m.id), String(m.sender || ""), String(m.senderName || "").slice(0, 120), m.ts, String(m.text).slice(0, 4000), m.mine ? 1 : 0).changes) > 0; },
    context(chat, before, n = 3) { return q.recent.all(chat, before, n).reverse(); },
    since(tsSec, limit = 3000) { return q.since.all(tsSec, limit); },
    purge(retentionDays) { const t = sec(now()) - Math.max(1, retentionDays) * 86400; q.purgeMsgs.run(t); q.purgeAlerts.run(sec(now()) - 90 * 86400); },
    addAlert(a) { return Number(q.addAlert.run(a.ts, a.ruleId, a.ruleName, a.chat, a.chatName || "", a.senderName || "", a.snippet || "", a.reason || "", a.urgent ? 1 : 0, a.sent || "").lastInsertRowid); },
    setSent(id, sent) { q.setSent.run(String(sent || ""), id); },
    alerts(limit = 60) { return q.alerts.all(limit).map(a => ({ ...a, urgent: !!a.urgent })); },
    alertsSince(tsSec) { return q.alertsSince.all(tsSec).map(a => ({ ...a, urgent: !!a.urgent })); },
    stats() { const r = q.count.get(); return { messages: r.n, since: r.first || 0 }; },
    close() { try { db.close(); } catch { /* already closed */ } }
  };
};
