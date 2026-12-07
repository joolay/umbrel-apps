// Shared staff: someone employed (and paid, with PAYE and UIF) by another practice, who also helps here. This practice pays that practice a fixed
// monthly contribution for services rendered, whatever the hours: a supplier payment (cash or EFT), never payroll. Nothing here reaches a payslip,
// PAYE, UIF or the EMP201. Per practice: the agreed monthly amount and from when; per payment: the month it is for, how it was paid and the proof.
"use strict";
const fs = require("fs"), path = require("path"), crypto = require("crypto");

const str = (s, n) => String(s == null ? "" : s).replace(/[\u0000-\u001f<>]/g, " ").trim().slice(0, n);
const money = v => { v = +v; return Number.isFinite(v) ? Math.round(Math.min(1e7, Math.max(0, v)) * 100) / 100 : 0; };
const r2 = x => Math.round((x + Number.EPSILON) * 100) / 100;
const isDate = s => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);
const isMonth = s => typeof s === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(s);
const fail = (status, message) => Object.assign(new Error(message), { status });
const id = () => crypto.randomBytes(8).toString("hex");
const nextMonth = p => { const [y, m] = p.split("-").map(Number), d = new Date(Date.UTC(y, m, 1)); return d.toISOString().slice(0, 7); };

module.exports = function makeShared({ dataDir, db, save, today }) {
  const FILES = path.join(dataDir, "shared-files");
  const S = () => { const d = db(); d.shared = d.shared || {}; for (const k of ["practices", "payments"]) d.shared[k] = Array.isArray(d.shared[k]) ? d.shared[k] : []; return d.shared; };
  const find = (k, i) => S()[k].find(x => x.id === i);

  // A practice and the agreed contribution: amount a month, from a month, until a month (empty = still running).
  function setPractice(o) {
    const name = str(o.name, 80); if (!name) throw fail(400, "Enter the practice's name.");
    const monthly = money(o.monthly); if (!monthly) throw fail(400, "Enter the agreed monthly contribution.");
    const from = isMonth(o.from) ? o.from : today().slice(0, 7), until = isMonth(o.until) && o.until >= from ? o.until : "";
    const v = { name, practitioner: str(o.practitioner, 80), staffName: str(o.staffName, 80), vatNo: str(o.vatNo, 20), monthly, from, until, note: str(o.note, 160) };
    const p = o.id ? find("practices", o.id) : null;
    if (p) Object.assign(p, v); else S().practices.push({ id: id(), ...v, at: new Date().toISOString() });
    save(); return true;
  }
  function addPayment(o, by) {
    const pr = find("practices", o.practiceId); if (!pr || pr.removed) throw fail(400, "Pick the practice.");
    const amount = money(o.amount); if (!amount) throw fail(400, "Enter the amount paid.");
    S().payments.push({ id: id(), practiceId: pr.id, month: isMonth(o.month) ? o.month : today().slice(0, 7), date: isDate(o.date) ? o.date : today(), amount,
      method: o.method === "eft" ? "eft" : "cash", invoiceNo: str(o.invoiceNo, 30), receiptNo: str(o.receiptNo, 30), receivedBy: str(o.receivedBy, 60), cashFrom: str(o.cashFrom, 60),
      file: cleanFile(o.file), note: str(o.note, 120), by: by.id, at: new Date().toISOString() });
    save(); return true;
  }
  // The signed receipt often comes later.
  function addReceipt(i, o) {
    const x = find("payments", i); if (!x) throw fail(404, "Not found.");
    if (o.receiptNo) x.receiptNo = str(o.receiptNo, 30);
    if (o.receivedBy) x.receivedBy = str(o.receivedBy, 60);
    const f = cleanFile(o.file); if (f) x.file = f;
    save(); return true;
  }
  function remove(kind, i) {
    if (!["practices", "payments"].includes(kind)) throw fail(404, "Not found.");
    const x = find(kind, i); if (!x) throw fail(404, "Not found.");
    if (kind === "practices") x.removed = new Date().toISOString(); else S().payments = S().payments.filter(y => y !== x);
    save(); return true;
  }

  /* ---------- photos of receipts and invoices (JPEG made small on the device) ---------- */
  const cleanFile = f => (typeof f === "string" && /^[a-f0-9]{24}\.jpg$/.test(f) && fs.existsSync(path.join(FILES, f)) ? f : "");
  function saveFile(dataUrl) {
    const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ""));
    if (!m) throw fail(400, "Send a photo (JPEG).");
    const buf = Buffer.from(m[1], "base64");
    if (buf.length > 1.5e6 || buf[0] !== 0xff || buf[1] !== 0xd8) throw fail(400, "That photo could not be used.");
    fs.mkdirSync(FILES, { recursive: true });
    const name = crypto.randomBytes(12).toString("hex") + ".jpg";
    fs.writeFileSync(path.join(FILES, name), buf, { mode: 0o600 });
    return name;
  }
  const filePath = name => (/^[a-f0-9]{24}\.jpg$/.test(name) ? path.join(FILES, name) : null);

  /* ---------- what the page shows: each month due, what was paid for it, and what is still owed ---------- */
  function summary() {
    const s = S(), now = today().slice(0, 7);
    const practices = s.practices.filter(p => !p.removed).map(p => {
      const pays = s.payments.filter(x => x.practiceId === p.id), months = [];
      const last = p.until && p.until < now ? p.until : now;
      for (let m = p.from; m <= last; m = nextMonth(m)) {
        const paid = r2(pays.filter(x => x.month === m).reduce((a, x) => a + x.amount, 0));
        months.push({ month: m, due: p.monthly, paid, left: r2(Math.max(0, p.monthly - paid)) });
      }
      const due = r2(months.reduce((a, x) => a + x.due, 0)), paid = r2(pays.reduce((a, x) => a + x.amount, 0));
      return { ...p, months: months.reverse(), due, paid, owed: r2(due - paid), unpaidMonths: months.filter(x => x.left > 0).length,
        cashNoProof: pays.filter(x => x.method === "cash" && !x.receiptNo && !x.file).length };
    });
    const totals = {};
    for (const x of s.payments) { const m = x.date.slice(0, 7); totals[m] = totals[m] || { cash: 0, eft: 0 }; totals[m][x.method] = r2(totals[m][x.method] + x.amount); }
    return { practices, payments: s.payments.slice().sort((a, b) => b.date.localeCompare(a.date)), totals };
  }
  return { setPractice, addPayment, addReceipt, remove, saveFile, filePath, summary };
};
