"use strict";
// node test-recall-remind.js: the recall reminder (preview, free hours, replies, booking) with a stand-in calendar and WhatsApp
const assert = require("assert"), fs = require("fs"), os = require("os"), path = require("path"), makeRecall = require("./recall");
const A = "A".repeat(32), B = "B".repeat(32), DOC = "doc1";
(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "recall-rem-")), created = [], sentTo = [], chats = {};
  let nowT = Date.parse("2026-12-18T10:00:00Z");
  const hist = [{ unid: A, title: "Ann Aid", start: "2026-04-10T09:00", end: "2026-04-10T10:00", status: "Accepted", plan: "Bestmed · Beat 3", phone: "0821234567", doctorId: DOC }, { unid: B, title: "Pat Private", start: "2026-02-10T09:00", end: "2026-02-10T10:00", status: "Accepted", plan: "", phone: "", doctorId: DOC }];
  let future = [{ unid: "", title: "Other", start: "2026-12-21T08:00", end: "2026-12-21T09:00", status: "Accepted", doctorId: DOC }, { unid: "", title: "Other", start: "2026-12-21T09:00", end: "2026-12-21T10:30", status: "Accepted", doctorId: DOC }, { unid: "", title: "Gone", start: "2026-12-21T10:30", end: "2026-12-21T11:30", status: "Cancelled", doctorId: DOC }];
  const cal = { wallOf: iso => iso, events: async (from, to) => ({ events: hist.concat(future).filter(e => e.start.slice(0, 10) >= from && e.start.slice(0, 10) <= to) }), create: async b => { created.push(b); future.push({ unid: b.unid, title: "Ann", start: b.date + "T" + b.time, end: b.date + "T" + String(+b.time.slice(0, 2) + 1).padStart(2, "0") + ":00", status: "Accepted", doctorId: b.doctorId }); return {}; } };
  const visits = { visits: async u => ({ visits: [{ date: u === A ? "2026-04-10" : "2026-02-10", entries: [{ kind: "treatment", code: "8159" }] }] }) };
  const wa = { normalise: p => { const d = String(p).replace(/\D/g, ""); if (d.length < 9) throw new Error("bad"); return d.startsWith("0") ? "27" + d.slice(1) : d; }, phoneOf: () => "",
    sendText: async (phone, text, user, unid) => { const m = { id: "m" + sentTo.length, d: "out", at: nowT, st: 1 }; sentTo.push({ phone, text, unid }); (chats[phone] = chats[phone] || []).push(m); return { message: m, phone }; },
    msgInfo: (phone, id) => { const m = (chats[phone] || []).find(x => x.id === id); return m ? { st: m.st, ra: m.ra || 0, da: m.da || 0 } : null; },
    repliesAfter: (phone, since) => (chats[phone] || []).filter(m => m.d === "in" && m.at > since).map(m => ({ id: m.id, at: m.at, t: m.t })) };
  const r = makeRecall({ dataDir: dir, cal, visits, wa, today: () => "2026-12-18", now: () => nowT, gap: 1, log() {} });
  await r.refreshPool(); await r.scanOnce(); await r.scanOnce();
  assert.ok(r.list().rows.find(x => x.unid === A).next === "", "no future booking yet");
  await assert.rejects(() => r.preview(A, {}), /Choose the doctor/);
  r.setRules({ book: { doctorId: DOC, from: "08:00", to: "13:00", lunchFrom: "13:00", lunchTo: "14:00", length: 60, options: 3, horizon: 14, lead: 2, days: [1, 2, 3, 4, 5] } });
  const p = await r.preview(A, {});
  assert.strictEqual(p.phone, "27821234567"); assert.strictEqual(p.chosen.length, 3);
  assert.ok(!p.free.some(f => f.date === "2026-12-19" || f.date === "2026-12-20"), "weekend and the lead time are skipped");
  assert.ok(!p.free.some(f => f.date === "2026-12-21" && ["08:00", "09:00", "10:00"].includes(f.time)), "busy hours are not offered (a 90 minute booking blocks two hours)");
  assert.ok(p.free.some(f => f.date === "2026-12-21" && f.time === "11:00"), "a cancelled booking does not block");
  assert.ok(new Set(p.chosen.map(x => x.date)).size === 3, "spread over different days " + JSON.stringify(p.chosen)); assert.ok(/Hi Ann, this is Berea Dental Studio/.test(p.text) && /1\) /.test(p.text) && /Reply NO/.test(p.text), p.text);
  assert.ok(/8 months|7 months|8 month/.test(p.text), "months since the last cleaning");
  await assert.rejects(() => r.sendReminder(A, {}, { id: "u" }), /confirm/);
  await assert.rejects(() => r.preview(B, {}), /no cell number/);
  const row = await r.sendReminder(A, { confirm: true, slots: p.chosen, text: p.text + "\nSee you soon!" }, { id: "u1" });
  assert.strictEqual(sentTo.length, 1); assert.ok(sentTo[0].text.endsWith("See you soon!"), "the edited text is what is sent"); assert.strictEqual(row.sent.read, false); assert.strictEqual(row.contacted, "2026-12-18");
  // another patient is not offered the same times while these are held
  const held = await r.freeSlots(B, 3); assert.ok(!held.some(h => p.chosen.some(c => c.date === h.date && c.time === h.time)), "held times are not offered twice");
  // ticks
  chats["27821234567"][0].st = 3; chats["27821234567"][0].da = nowT; assert.strictEqual(r.list().rows.find(x => x.unid === A).sent.delivered, true);
  chats["27821234567"][0].st = 4; chats["27821234567"][0].ra = nowT + 1000; let s = r.list().rows.find(x => x.unid === A).sent; assert.strictEqual(s.read, true); assert.ok(!s.choice);
  // the patient answers
  nowT += 60000; chats["27821234567"].push({ id: "in1", d: "in", at: nowT, t: "Hi, can I do 2 please" }); s = r.list().rows.find(x => x.unid === A).sent;
  assert.ok(s.replied && s.choice && s.choice.n === 2 && s.choice.date === p.chosen[1].date, "a number chooses an offered time");
  await r.bookChoice(A, { id: "u1" }); assert.strictEqual(created.length, 1); assert.strictEqual(created[0].time, p.chosen[1].time); assert.strictEqual(created[0].minutes, 60);
  assert.ok(/Confirmed: your check-up/.test(sentTo[1].text)); s = r.list().rows.find(x => x.unid === A).sent; assert.ok(s.booked);
  // a second tap does not book twice
  await r.bookChoice(A, { id: "u1" }); assert.strictEqual(created.length, 1);
  await r.refreshPool(); assert.strictEqual(r.list().rows.find(x => x.unid === A).next, p.chosen[1].date, "the future booking shows after the next diary read");
  // NO takes the patient off
  const q = await r.sendReminder(A, { confirm: true }, { id: "u1" }); nowT += 5000; chats["27821234567"].push({ id: "in2", d: "in", at: nowT, t: "NO thanks" }); r.syncReplies();
  assert.ok(!r.list().rows.some(x => x.unid === A), "opted out patients leave the list");
  // settings are checked
  assert.throws(() => r.setRules({ book: { from: "17:00", to: "08:00" } }), /before closing/);
  const again = makeRecall({ dataDir: dir, cal, visits, wa, today: () => "2026-12-18" }); assert.strictEqual(again.rules().book.doctorId, DOC, "kept after a restart");
  console.log("recall reminder tests passed"); fs.rmSync(dir, { recursive: true, force: true });
})().catch(e => { console.error(e); process.exit(1); });
