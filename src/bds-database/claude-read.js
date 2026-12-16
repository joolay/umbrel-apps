"use strict";
// The owner's private, read-only connection for Claude (MCP over HTTP, address: /mcp). The same file is used in src/dicom-server and src/bds-database: keep them equal.
//  - It only offers the look-ups it is given in `tools`; there is nothing here that can change or delete anything.
//  - One key at a time, made by the owner in the app's Settings and shown once. Only its SHA-256 is kept (<dataDir>/claude.json). A new key replaces the old one.
//  - Off until a key is made. Every look-up is noted in <dataDir>/claude-log.jsonl: when, which look-up and which record ID, never names or search words.
//  - No cookies and no browser use: a request from a web page (it has an Origin) is refused.
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const sha = s => crypto.createHash("sha256").update(s).digest();
const VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"], MAX = 64 * 1024, PER_MINUTE = 120;

module.exports = function makeClaudeRead({ dataDir, name, title, version, instructions, tools, allowed = () => true, onUse = () => {}, now = Date.now }) {
  const FILE = path.join(dataDir, "claude.json"), LOG = path.join(dataDir, "claude-log.jsonl"); let used = 0, times = [];
  const load = () => { try { const j = JSON.parse(fs.readFileSync(FILE, "utf8")); return j && /^[0-9a-f]{64}$/.test(j.hash) ? j : null; } catch { return null; } };
  const save = o => { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(FILE + ".tmp", JSON.stringify(o), { mode: 0o600 }); fs.renameSync(FILE + ".tmp", FILE); };
  const lines = () => { try { return fs.readFileSync(LOG, "utf8").trim().split("\n").filter(Boolean); } catch { return []; } };
  function note(tool, id) {
    try { if (fs.existsSync(LOG) && fs.statSync(LOG).size > 2e6) fs.writeFileSync(LOG, lines().slice(-5000).join("\n") + "\n", { mode: 0o600 }); fs.appendFileSync(LOG, JSON.stringify({ at: now(), tool, id: id || undefined }) + "\n", { mode: 0o600 }); }
    catch { throw Object.assign(new Error("The look-up could not be noted in the log, so it was not done. Check the free space on the server."), { status: 500 }); }   // no look without a trace
  }
  const status = () => { const k = load(); return { on: !!k && !!allowed(k), created: k ? k.created : 0, used: Math.max(used, k && k.used || 0), recent: lines().slice(-20).reverse().map(l => { try { const j = JSON.parse(l); return { at: j.at, tool: (tools[j.tool] || {}).title || j.tool }; } catch { return null; } }).filter(Boolean) }; };
  function create(owner) { const key = "read_" + crypto.randomBytes(32).toString("hex"); save({ hash: sha(key).toString("hex"), created: now(), owner: owner || "", used: 0 }); used = 0; return { key, name }; }
  function remove() { try { fs.unlinkSync(FILE); } catch (e) { if (e.code !== "ENOENT") throw e; } used = 0; return { ok: true }; }

  const list = Object.entries(tools).map(([id, t]) => ({ name: id, title: t.title, description: t.description, inputSchema: { type: "object", properties: t.input || {}, required: t.required || [], additionalProperties: false }, annotations: { title: t.title, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } }));
  // only what the look-up asks for, in the right shape
  function args(t, a) {
    const out = {}; a = a && typeof a === "object" && !Array.isArray(a) ? a : {};
    for (const [k, p] of Object.entries(t.input || {})) {
      const v = a[k]; if (v === undefined || v === null || v === "") { if ((t.required || []).includes(k)) throw Object.assign(new Error("Give: " + k), { status: 400 }); continue; }
      if (p.type === "integer") { const n = Math.floor(Number(v)); if (!Number.isFinite(n)) throw Object.assign(new Error(k + " must be a number"), { status: 400 }); out[k] = Math.max(p.minimum, Math.min(p.maximum, n)); }
      else if (p.type === "boolean") out[k] = v === true;
      else { const s = String(v).trim(); if (s.length > (p.maxLength || 100) || (p.pattern && !new RegExp(p.pattern).test(s))) throw Object.assign(new Error(k + " is not valid"), { status: 400 }); out[k] = s; }
    }
    return out;
  }
  async function call(q) {
    const t = Object.prototype.hasOwnProperty.call(tools, q.name) ? tools[q.name] : null; if (!t) return { error: { code: -32602, message: "Unknown look-up" } };
    try {
      const n = now(); times = times.filter(x => n - x < 60000); if (times.length >= PER_MINUTE) throw Object.assign(new Error("Too many look-ups. Wait a minute."), { status: 429 }); times.push(n);
      const a = args(t, q.arguments); note(q.name, a.id); onUse(q.name, a.id); const r = await t.run(a);
      if (r && r.image) return { result: { content: [{ type: "image", data: r.image.toString("base64"), mimeType: r.type }].concat(r.text ? [{ type: "text", text: r.text }] : []) } };
      return { result: { content: [{ type: "text", text: JSON.stringify(r) }] } };
    } catch (e) { if (!e.status && !e.expose) console.error("claude", q.name, e.message); return { result: { isError: true, content: [{ type: "text", text: e.status || e.expose ? String(e.message).slice(0, 300) : "The look-up did not work." }] } }; }
  }
  async function answer(m) {
    if (!m || m.jsonrpc !== "2.0" || typeof m.method !== "string") return { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid request" } };
    if (m.id === undefined) return null;   // a notice: nothing to answer
    const p = m.params || {}; let r;
    if (m.method === "initialize") r = { result: { protocolVersion: VERSIONS.includes(p.protocolVersion) ? p.protocolVersion : VERSIONS[0], capabilities: { tools: { listChanged: false } }, serverInfo: { name, title, version }, instructions } };
    else if (m.method === "ping") r = { result: {} };
    else if (m.method === "tools/list") r = { result: { tools: list } };
    else if (m.method === "tools/call") r = await call(p);
    else r = { error: { code: -32601, message: "Not available" } };
    return Object.assign({ jsonrpc: "2.0", id: m.id }, r);
  }
  const say = (res, code, o, h) => { res.writeHead(code, Object.assign({ "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" }, h)); res.end(o === undefined ? "" : JSON.stringify(o)); };
  const body = req => new Promise((ok, no) => { let n = 0; const c = []; req.on("data", d => { n += d.length; if (n <= MAX) c.push(d); }); req.on("end", () => n > MAX ? no(new Error("large")) : ok(Buffer.concat(c).toString("utf8"))); req.on("error", no); });

  async function handle(req, res) {
    if (req.headers.origin) return say(res, 403, { error: "not for web pages" });
    const k = load(), m = /^Bearer (read_[0-9a-f]{64})$/.exec(req.headers.authorization || ""), ok = !!k && !!m && crypto.timingSafeEqual(sha(m[1]), Buffer.from(k.hash, "hex")) && !!allowed(k);
    if (!ok) { await new Promise(r => setTimeout(r, 500)); return say(res, 401, { error: "a key from the app's Settings is needed" }); }
    if (req.method !== "POST") return say(res, 405, { error: "POST only" }, { allow: "POST" });
    let j; try { j = JSON.parse(await body(req)); } catch (e) { return e.message === "large" ? say(res, 413, { error: "too large" }) : say(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Not JSON" } }); }
    if (now() - used > 3600e3) { try { save(Object.assign(k, { used: now() })); } catch { /* only for show */ } } used = now();
    if (Array.isArray(j)) { if (!j.length || j.length > 10) return say(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid request" } }); const out = []; for (const x of j) { const r = await answer(x); if (r) out.push(r); } return out.length ? say(res, 200, out) : say(res, 202); }
    const r = await answer(j); return r ? say(res, 200, r) : say(res, 202);
  }
  // true for /mcp itself and for any spelling that only looks like it ("/mcp/../x"): those must never reach the rest of the app, because Umbrel lets /mcp through without its login
  const mine = url => /^\/+mcp(?![\w-])/i.test(decode(url)); const decode = s => { try { return decodeURIComponent(s); } catch { return s; } };
  return { handle, mine, status, create, remove };
};
