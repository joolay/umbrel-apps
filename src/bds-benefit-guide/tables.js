"use strict";
// The editable tariff / benefit tables (one per scheme, plan and year), the uploaded originals, the AI settings, and the import that turns a file into a DRAFT table.
// Nothing an import finds is live until the owner has looked at it and saved it.
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const parse = require("./parse"), { clean } = parse;

module.exports = function makeTables({ dataDir, fetchImpl, now = Date.now }) {
  const FILE = path.join(dataDir, "tables.json"), SET = path.join(dataDir, "settings.json"), FILES = path.join(dataDir, "files");
  const fail = (status, m) => Object.assign(new Error(m), { status });
  let cache = null; const drafts = new Map();
  const load = () => { if (cache) return cache; try { const j = JSON.parse(fs.readFileSync(FILE, "utf8")); cache = { tables: Array.isArray(j.tables) ? j.tables : [] }; } catch { cache = { tables: [] }; } return cache; };
  const save = () => { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(FILE + ".tmp", JSON.stringify(load())); fs.renameSync(FILE + ".tmp", FILE); };
  const settings = () => { try { const j = JSON.parse(fs.readFileSync(SET, "utf8")); return { apiKey: String(j.apiKey || ""), model: clean(j.model, 60) || "claude-sonnet-5-5" }; } catch { return { apiKey: "", model: "claude-sonnet-5-5" }; } };
  function setSettings(b) {
    const s = settings(); if (b.clearKey) s.apiKey = ""; else if (typeof b.apiKey === "string" && b.apiKey.trim()) { const k = b.apiKey.trim(); if (!/^[\w-]{20,300}$/.test(k)) throw fail(400, "That does not look like an API key."); s.apiKey = k; }
    if (typeof b.model === "string" && b.model.trim()) s.model = clean(b.model, 60);
    fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(SET + ".tmp", JSON.stringify(s), { mode: 0o600 }); fs.renameSync(SET + ".tmp", SET); return view();
  }
  const view = () => { const s = settings(); return { hasKey: !!s.apiKey, last4: s.apiKey ? s.apiKey.slice(-4) : "", model: s.model }; };
  const ai = require("./ai")({ getSettings: settings, fetchImpl });

  function cleanRows(rows) {
    const seen = new Set(), out = []; if (!Array.isArray(rows)) throw fail(400, "The table has no rows.");
    for (const r of rows.slice(0, 5000)) {
      const code = clean(r && r.code, 12); if (!/^\d{4}$/.test(code)) throw fail(400, "Every row needs a four-digit code (found \"" + code + "\")."); if (seen.has(code)) throw fail(400, "Code " + code + " is in the table twice.");
      seen.add(code); const status = ["covered", "not", "custom"].includes(r.status) ? r.status : "custom";
      let amount = r.amount === "" || r.amount == null ? null : parse.rand(r.amount); if (status === "not") amount = null;
      out.push({ code, desc: clean(r.desc, 200), status, amount, rule: clean(r.rule, 400) });
    }
    return out.sort((a, b) => a.code.localeCompare(b.code));
  }
  const slug = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 50);
  const brief = t => ({ id: t.id, scheme: t.scheme, option: t.option, year: t.year, rows: t.rows.length, file: t.file ? t.file.name : "", updatedAt: t.updatedAt });
  function put(b) {
    const scheme = clean(b.scheme, 80), option = clean(b.option, 80), year = Math.round(Number(b.year)); if (!scheme) throw fail(400, "Say which medical aid this table is for.");
    if (!(year >= 2000 && year <= 2100)) throw fail(400, "Say which year this table is for (for example 2026).");
    const L = load(), id = b.id && L.tables.some(t => t.id === b.id) ? b.id : slug(scheme + "-" + option + "-" + year) + "-" + crypto.randomBytes(3).toString("hex");
    const t = { id, scheme, option, year, practice: "054", rows: cleanRows(b.rows), updatedAt: now() }, old = L.tables.find(x => x.id === id);
    t.file = old ? old.file : undefined;
    if (b.draftId && drafts.has(b.draftId)) { const d = drafts.get(b.draftId); if (d.file) { t.file = d.file; } drafts.delete(b.draftId); }
    if (old) L.tables[L.tables.indexOf(old)] = t; else L.tables.push(t);
    save(); return t;
  }
  function remove(id) { const L = load(), i = L.tables.findIndex(t => t.id === id); if (i < 0) throw fail(404, "No such table."); const [t] = L.tables.splice(i, 1); save(); if (t.file && t.file.stored) { try { fs.unlinkSync(path.join(FILES, t.file.stored)); } catch {} } return true; }
  const list = () => load().tables.map(brief).sort((a, b) => (a.scheme + a.option).localeCompare(b.scheme + b.option) || b.year - a.year);
  const get = id => { const t = load().tables.find(x => x.id === id); if (!t) throw fail(404, "No such table."); return t; };
  const forGuide = () => load().tables.map(t => ({ scheme: t.scheme, option: t.option, year: t.year, practice: t.practice, rows: t.rows, updatedAt: t.updatedAt }));

  async function importFile({ name, type, data }) {
    name = clean(name, 120).replace(/[\\/]/g, "_") || "file"; if (typeof data !== "string" || !data) throw fail(400, "No file arrived.");
    const buf = Buffer.from(data, "base64"); if (!buf.length || buf.length > 25e6) throw fail(400, buf.length ? "That file is too large (25 MB at most)." : "That file is empty.");
    const ext = name.toLowerCase().replace(/^.*\./, ""); if (!["pdf", "csv", "tsv", "txt", "xlsx"].includes(ext)) throw fail(400, "Upload a PDF, Excel (.xlsx) or CSV file. (An old .xls file: save it as .xlsx first.)");
    let r = null, via = "columns";
    try { r = await parse.fromFile({ name, type, buf }); } catch (e) { if (ext === "xlsx") throw fail(400, "That Excel file could not be opened: " + String(e.message).slice(0, 100)); throw e; }
    if (!r) { via = "ai"; r = ext === "pdf" ? await ai.pdf(buf) : await ai.text(await parse.asText(buf, name)); }
    if (!r.rows.length) throw fail(422, "No dentist (054) codes were found in that file.");
    fs.mkdirSync(FILES, { recursive: true }); const stored = crypto.randomBytes(6).toString("hex") + "-" + name; fs.writeFileSync(path.join(FILES, stored), buf);
    const id = crypto.randomBytes(8).toString("hex"), d = { draftId: id, scheme: r.scheme || "", option: r.option || "", year: r.year || 0, rows: r.rows, via, skipped: r.skipped || 0, notes: r.notes || "", file: { name, size: buf.length, at: now(), stored } };
    drafts.set(id, d); if (drafts.size > 20) drafts.delete(drafts.keys().next().value); return d;
  }
  return { list, get, put, remove, forGuide, importFile, settings: view, setSettings };
};
