"use strict";
// AI reader for what parse.js cannot map: PDFs (sent to Claude as a document) and spreadsheets with odd columns (sent as text). The key is the owner's own Anthropic key,
// kept in this app's data folder (never sent back to the browser). Claude is asked to answer through one tool so the result is structured, and the result is only ever a DRAFT
// that the owner reviews and edits before it is saved. Only dentists (practice 054) are wanted.
const { clean, rand } = require("./parse");
const URL_ = "https://api.anthropic.com/v1/messages";
const TOOL = {
  name: "record_tariffs", description: "Record the dental benefit table read from the document.",
  input_schema: { type: "object", required: ["rows"], properties: {
    scheme: { type: "string", description: "Medical scheme name, e.g. Discovery Health" }, option: { type: "string", description: "Plan or option the table applies to, e.g. KeyCare Smart. Empty if it applies to all plans." },
    year: { type: "integer", description: "Benefit year the document is for, e.g. 2026. 0 if not stated." }, notes: { type: "string", description: "Anything the reader should know: missing pages, things you could not read." },
    rows: { type: "array", items: { type: "object", required: ["code", "status"], properties: {
      code: { type: "string", description: "Four-digit dental tariff code, e.g. 8101" }, desc: { type: "string" },
      status: { type: "string", enum: ["covered", "not", "custom"], description: "covered = paid; not = not covered or excluded; custom = paid only by quote, pre-authorisation, motivation, clinical review or an amount that is not a fixed rand figure" },
      amount: { type: ["number", "null"], description: "Rand amount paid for ONE item. null if the document gives no rand amount (percentages and multiples of a tariff are NOT rand amounts)" },
      rule: { type: "string", description: "Limitations in plain words: how many per year, per tooth, waiting periods, pre-authorisation, age limits, codes that cannot be claimed together. Include any percentage or tariff-multiple wording here." } } } } } },
};
const PROMPT = "Read this medical scheme dental benefit / tariff document and record the table with the record_tariffs tool. Rules: (1) Only dentists, practice number 054, count. Leave out dental therapists, maxillo-facial and oral surgeons, orthodontists, prosthodontists, periodontists and every other discipline; if the same code appears at several disciplines keep only the dentist's. (2) Record every four-digit dental code the document lists for dentists (codes in the 8000 series and any others listed such as 9099), each once. (3) Do not invent anything: if the document does not say whether a code is covered, use status custom and say so in the rule. (4) amount is rand only. (5) Say the year, scheme and plan the document is for, if it says. (6) Put every limitation in the rule column. Keep each rule short.";

module.exports = function makeAi({ getSettings, fetchImpl, timeoutMs = 240000 }) {
  const doFetch = fetchImpl || ((...a) => fetch(...a));
  async function call(content) {
    const s = getSettings(); if (!s.apiKey) { const e = new Error("Add your Anthropic key in Settings first, so this file can be read."); e.status = 400; throw e; }
    const r = await doFetch(URL_, { method: "POST", headers: { "content-type": "application/json", "x-api-key": s.apiKey, "anthropic-version": "2023-06-01" }, signal: AbortSignal.timeout(timeoutMs),
      body: JSON.stringify({ model: s.model || "claude-sonnet-5-5", max_tokens: 16000, tools: [TOOL], tool_choice: { type: "tool", name: "record_tariffs" }, messages: [{ role: "user", content }] }) });
    if (!r.ok) { let m = ""; try { m = (await r.json()).error.message; } catch {} const e = new Error("The AI service refused (" + r.status + ")" + (m ? ": " + String(m).slice(0, 160) : "") + "."); e.status = r.status === 401 ? 400 : 502; throw e; }
    const j = await r.json(), t = (j.content || []).find(x => x.type === "tool_use");
    if (!t || !t.input) { const e = new Error("The AI did not return a table."); e.status = 502; throw e; }
    return { input: t.input, cut: j.stop_reason === "max_tokens" };
  }
  function shape({ input, cut }) {
    const seen = new Set(), rows = [];
    for (const x of Array.isArray(input.rows) ? input.rows : []) {
      const code = clean(x && x.code, 12); if (!/^\d{4}$/.test(code) || seen.has(code)) continue; seen.add(code);
      const status = ["covered", "not", "custom"].includes(x.status) ? x.status : "custom", amt = typeof x.amount === "number" ? rand(x.amount) : rand(x.amount);
      rows.push({ code, desc: clean(x.desc, 200), status, amount: status === "not" ? null : amt, rule: clean(x.rule, 400) });
    }
    rows.sort((a, b) => a.code.localeCompare(b.code));
    const y = Number(input.year); return { rows, year: y >= 2000 && y <= 2100 ? y : 0, scheme: clean(input.scheme, 80), option: clean(input.option, 80), notes: [clean(input.notes, 300), cut ? "The AI ran out of room, so the table may be cut short. Upload fewer pages to read the rest." : ""].filter(Boolean).join(" ") };
  }
  return {
    pdf: async buf => shape(await call([{ type: "document", source: { type: "base64", media_type: "application/pdf", data: buf.toString("base64") } }, { type: "text", text: PROMPT }])),
    text: async text => shape(await call([{ type: "text", text: PROMPT + "\n\nThe document, as text:\n" + String(text).slice(0, 400000) }])),
    shape,
  };
};
