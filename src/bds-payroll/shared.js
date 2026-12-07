// Shared staff: people employed (and paid, with PAYE and UIF) by another practice, who sometimes work here. This practice does not pay them:
// the other practice invoices its share and is paid like a supplier (EFT or cash). Kept apart from payroll: nothing here reaches a payslip, PAYE, UIF or the EMP201.
// Three records: work logged here (what it should cost), invoices from the practice (what is billed) and payments (what was paid, with receipt).
"use strict";
const fs = require("fs"), path = require("path"), crypto = require("crypto");

const str = (s, n) => String(s == null ? "" : s).replace(/[\u0000-\u001f<>]/g, " ").trim().slice(0, n);
const money = v => { v = +v; return Number.isFinite(v) ? Math.round(Math.min(1e7, Math.max(0, v)) * 100) / 100 : 0; };
const r2 = x => Math.round((x + Number.EPSILON) * 100) / 100;
const isDate = s => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);
const fail = (status, message) => Object.assign(new Error(message), { status });
const id = () => crypto.randomBytes(8).toString("hex");
const UNITS = ["hour", "session", "day"];

module.exports = function makeShared({ dataDir, db, save, today }) {
  const FILES = path.join(dataDir, "shared-files");
  const S = () => { const d = db(); d.shared = d.shared || {}; for (const k of ["practices", "people", "work", "invoices", "payments"]) d.shared[k] = Array.isArray(d.shared[k]) ? d.shared[k] : []; return d.shared; };
  const find = (k, i) => S()[k].find(x => x.id === i);
  const live = k => S()[k].filter(x => !x.removed);

  function setPractice(o) {
    const name = str(o.name, 80); if (!name) throw fail(400, "Enter the practice's name.");
    const p = o.id ? find("practices", o.id) : null;
    const v = { name, practitioner: str(o.practitioner, 80), contact: str(o.contact, 80), vatNo: str(o.vatNo, 20) };
    if (p) Object.assign(p, v); else S().practices.push({ id: id(), ...v, at: new Date().toISOString() });
    save(); return true;
  }
  function setPerson(o) {
    const name = str(o.name, 60); if (!name) throw fail(400, "Enter the person's name.");
    if (!find("practices", o.practiceId)) throw fail(400, "Pick the practice that employs them.");
    const p = o.id ? find("people", o.id) : null;
    const v = { name, practiceId: o.practiceId, role: str(o.role, 40), rate: money(o.rate), unit: UNITS.includes(o.unit) ? o.unit : "hour" };
    if (p) Object.assign(p, v); else S().people.push({ id: id(), ...v, at: new Date().toISOString() });
    save(); return true;
  }
  // Work done here: the agreed rate x hours/sessions/days (or an amount typed in), to check invoices against.
  function addWork(o) {
    const p = find("people", o.personId); if (!p) throw fail(400, "Pick the person.");
    const qty = Math.min(1000, Math.max(0, Math.round((+o.qty || 0) * 4) / 4));
    const amount = o.amount !== "" && o.amount != null ? money(o.amount) : r2(qty * p.rate);
    if (!qty && !amount) throw fail(400, "Enter the hours, sessions or days.");
    S().work.push({ id: id(), personId: p.id, practiceId: p.practiceId, date: isDate(o.date) ? o.date : today(), qty, unit: p.unit, rate: p.rate, amount, note: str(o.note, 120), at: new Date().toISOString() });
    save(); return true;
  }
  function addInvoice(o) {
    const pr = find("practices", o.practiceId); if (!pr) throw fail(400, "Pick the practice.");
    const amount = money(o.amount); if (!amount) throw fail(400, "Enter the invoice total.");
    S().invoices.push({ id: id(), practiceId: pr.id, number: str(o.number, 30), date: isDate(o.date) ? o.date : today(), amount, vat: Math.min(amount, money(o.vat)), note: str(o.note, 120), file: cleanFile(o.file), at: new Date().toISOString() });
    save(); return true;
  }
  // A payment to the practice. Cash needs proof: a receipt number or a photo of the signed receipt (the page asks; saving without one is allowed but flagged).
  function addPayment(o, by) {
    const pr = find("practices", o.practiceId); if (!pr) throw fail(400, "Pick the practice.");
    const amount = money(o.amount); if (!amount) throw fail(400, "Enter the amount paid.");
    const inv = o.invoiceId ? find("invoices", o.invoiceId) : null;
    S().payments.push({ id: id(), practiceId: pr.id, invoiceId: inv && inv.practiceId === pr.id ? inv.id : "", date: isDate(o.date) ? o.date : today(), amount,
      method: o.method === "eft" ? "eft" : "cash", receiptNo: str(o.receiptNo, 30), receivedBy: str(o.receivedBy, 60), cashFrom: str(o.cashFrom, 60), file: cleanFile(o.file), note: str(o.note, 120), by: by.id, at: new Date().toISOString() });
    save(); return true;
  }
  // The signed receipt often comes later: add its number, who signed and a photo to a payment already recorded.
  function addReceipt(i, o) {
    const x = find("payments", i); if (!x) throw fail(404, "Not found.");
    if (o.receiptNo) x.receiptNo = str(o.receiptNo, 30);
    if (o.receivedBy) x.receivedBy = str(o.receivedBy, 60);
    const f = cleanFile(o.file); if (f) x.file = f;
    save(); return true;
  }
  function remove(kind, i) {
    if (!["practices", "people", "work", "invoices", "payments"].includes(kind)) throw fail(404, "Not found.");
    const x = find(kind, i); if (!x) throw fail(404, "Not found.");
    if (kind === "practices" || kind === "people") x.removed = new Date().toISOString();   // keep history readable
    else S()[kind] = S()[kind].filter(y => y !== x);
    save(); return true;
  }

  /* ---------- photos of invoices and receipts (JPEG made small on the device) ---------- */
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

  /* ---------- what the page shows ---------- */
  function summary() {
    const s = S(), sum = xs => r2(xs.reduce((a, x) => a + x.amount, 0));
    const practices = live("practices").map(p => {
      const work = s.work.filter(w => w.practiceId === p.id), inv = s.invoices.filter(x => x.practiceId === p.id), pay = s.payments.filter(x => x.practiceId === p.id);
      const invoiced = sum(inv), paid = sum(pay), worked = sum(work);
      return { ...p, worked, invoiced, paid, owed: r2(invoiced - paid), notInvoiced: r2(Math.max(0, worked - invoiced)),
        cashNoProof: pay.filter(x => x.method === "cash" && !x.receiptNo && !x.file).length };
    });
    const months = {};
    for (const x of s.payments) { const m = x.date.slice(0, 7); months[m] = months[m] || { cash: 0, eft: 0 }; months[m][x.method] = r2(months[m][x.method] + x.amount); }
    return { practices, people: live("people"), work: s.work.slice().sort((a, b) => b.date.localeCompare(a.date)), invoices: s.invoices.slice().sort((a, b) => b.date.localeCompare(a.date)),
      payments: s.payments.slice().sort((a, b) => b.date.localeCompare(a.date)), months, units: UNITS };
  }
  return { addReceipt, setPractice, setPerson, addWork, addInvoice, addPayment, remove, saveFile, filePath, summary };
};
