"use strict";
// The owner's read-only Claude connection: off until a key is made, only look-ups, every refusal, and nothing on the server changes. Made-up data only.
const assert = require("assert"), fs = require("fs"), os = require("os"), path = require("path"), http = require("http"), crypto = require("crypto");
const fakeOrthanc = require("./fake-orthanc");
(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dcmcl-")), fo = fakeOrthanc(), op = await fo.listen(), DATA = path.join(tmp, "data");
  Object.assign(process.env, { DATA_DIR: DATA, IMPORT_DIR: path.join(tmp, "in"), EXPORT_DIR: path.join(tmp, "out"), UMBREL_HOME: path.join(tmp, "home"), ORTHANC_URL: "http://127.0.0.1:" + op, ORTHANC_PASSWORD: "x", NO_WATCH: "1", PORT: "0" });
  const app = require("./server"); await new Promise(r => app.server.listen(0, "127.0.0.1", r)); const port = app.server.address().port; let n = 0; const ok = (v, m) => { assert.ok(v, m); n++; }, eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); n++; };
  const call = (method, p, body, headers = {}) => new Promise((yes, no) => { const b = body === undefined ? null : Buffer.isBuffer(body) ? body : Buffer.from(typeof body === "string" ? body : JSON.stringify(body)); const r = http.request({ port, method, path: p, headers }, res => { const c = []; res.on("data", d => c.push(d)); res.on("end", () => { const t = Buffer.concat(c).toString(); let j = null; try { j = JSON.parse(t); } catch { /* not json */ } yes({ status: res.statusCode, json: j, text: t }); }); }); r.on("error", no); if (b) r.write(b); r.end(); });
  const page = (m, p, b) => call(m, p, b, { "x-requested-with": "jz", "content-type": "application/json" });
  const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 40, 0, 60, 1, 1, 0x11, 0, 0xff, 0xda, 0, 2]), crypto.randomBytes(400), Buffer.from([0xff, 0xd9])]);
  const p = (await page("POST", "/api/sync/patients", { first: "Test", last: "Patient", number: "T1", at: "2026-12-01 09:00:00" })).json, s = (await page("POST", "/api/sync/studies", { patient: p.uid, layout: 4, at: "2026-12-01 10:00:00" })).json;
  ok(p && p.uid && s && s.uid, "made-up patient and study: " + JSON.stringify([p, s])); const im = await call("POST", "/api/sync/images?study=" + s.uid + "&pos=0&at=" + encodeURIComponent("2026-12-01 10:00:00"), jpg, { "x-requested-with": "jz", "content-type": "image/jpeg" }); eq(im.status, 200, im.text);

  const mcp = (body, key, h = {}) => call("POST", "/mcp", body, Object.assign({ "content-type": "application/json", accept: "application/json, text/event-stream" }, key ? { authorization: "Bearer " + key } : {}, h));
  const init = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } };
  eq((await mcp(init, "read_" + "0".repeat(64))).status, 401, "off until a key is made"); eq((await page("GET", "/api/claude")).json.on, false);
  eq((await call("POST", "/api/claude", {}, { "content-type": "application/json" })).status, 403, "another website cannot make a key");
  const key = (await page("POST", "/api/claude", {})).json.key; ok(/^read_[0-9a-f]{64}$/.test(key)); ok(!fs.readFileSync(path.join(DATA, "claude.json"), "utf8").includes(key), "only a hash is kept"); ok(!JSON.stringify((await page("GET", "/api/claude")).json).includes(key), "the key is never shown again");
  eq((await mcp(init)).status, 401); eq((await mcp(init, key.slice(0, -1) + (key.endsWith("0") ? "1" : "0"))).status, 401); eq((await mcp(init, key, { origin: "https://example.com" })).status, 403, "no web pages"); eq((await call("GET", "/mcp", undefined, { authorization: "Bearer " + key })).status, 405);
  // Umbrel lets /mcp through without its login: no spelling of it may reach the rest of the app
  for (const x of ["/mcp/", "/mcp/../api/settings", "/mcp/..%2fapi/settings", "/MCP", "//mcp", "/%6dcp", "/mcp?x=1", "/mcp/../instances"]) eq((await call("GET", x, undefined, { authorization: "Bearer " + key })).status, 404, x);

  let r = await mcp(init, key); eq(r.status, 200); eq(r.json.result.protocolVersion, "2025-06-18"); eq(r.json.result.serverInfo.version, require("./package.json").version);
  eq((await mcp({ jsonrpc: "2.0", method: "notifications/initialized" }, key)).status, 202); r = await mcp({ jsonrpc: "2.0", id: 2, method: "tools/list" }, key); const tools = r.json.result.tools;
  eq(tools.map(t => t.name), ["find_patients", "get_study", "view_xray", "find_dicom_studies", "get_dicom_study", "view_dicom_image", "server_status"]); ok(tools.every(t => t.annotations.readOnlyHint === true && t.annotations.destructiveHint === false));
  const before = app.sync.overview(), seqBefore = JSON.stringify(before.last === undefined ? before.stats || before.totals || "" : before.last), filesBefore = fs.readdirSync(DATA).sort(); fo.calls.length = 0;
  const use = async (name, args) => { const x = (await mcp({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name, arguments: args } }, key)).json; return x.result ? { err: !!x.result.isError, c: x.result.content[0], o: x.result.content[0].type === "text" && !x.result.isError ? JSON.parse(x.result.content[0].text) : null } : { rpc: x.error }; };
  let t = await use("find_patients", { search: "patient" }); eq(t.o.total, 1); eq(t.o.items[0].studies[0].uid, s.uid); eq((await use("find_patients", {})).o.total, 1);
  t = await use("get_study", { id: s.uid }); eq(t.o.patient.last, "Patient"); eq(t.o.images.length, 1); const img = t.o.images[0].uid;
  t = await use("view_xray", { id: img }); eq(t.c.type, "image"); eq(t.c.mimeType, "image/jpeg"); ok(Buffer.from(t.c.data, "base64").equals(jpg), "the picture as it is"); ok(Buffer.from((await use("view_xray", { id: img, original: true })).c.data, "base64").equals(jpg));
  ok((await use("view_xray", { id: p.uid })).err, "a patient is not a picture"); ok((await use("get_study", { id: "../x" })).err); ok((await use("get_study", {})).err); eq((await use("delete_patient", { id: p.uid })).rpc.code, -32602); eq((await use("constructor", {})).rpc.code, -32602);
  t = await use("find_dicom_studies", { search: "smith" }); ok(t.o.studies.length > 0); const sid = t.o.studies[0].id; t = await use("get_dicom_study", { id: sid }); ok(t.o.series.length > 0); const oid = "aaaaaaaa-aaaaaaaa-aaaaaaaa-aaaaaaaa-aaaaaaaa"; t = await use("view_dicom_image", { id: oid }); eq(t.c.mimeType, "image/png"); eq((await use("server_status", {})).o.engineWorking, true);
  ok(fo.calls.every(c => c.startsWith("GET ") || c === "POST /tools/find"), "the DICOM engine is only read: " + fo.calls.join(", "));
  const after = app.sync.overview(); eq(JSON.stringify(after.last === undefined ? after.stats || after.totals || "" : after.last), seqBefore, "no record changed"); eq(fs.readdirSync(DATA).sort().filter(f => f !== "claude-log.jsonl"), filesBefore, "no files added");
  eq((await mcp({ jsonrpc: "2.0", id: 4, method: "resources/list" }, key)).json.error.code, -32601); eq((await mcp("{", key)).status, 400); eq((await mcp("x".repeat(70000), key)).status, 413);
  const log = fs.readFileSync(path.join(DATA, "claude-log.jsonl"), "utf8"); ok(log.includes(img) && !/patient"|smith|Test/.test(log.replace(/find_patients/g, "")), "the log holds IDs, not names or searches");

  const k2 = (await page("POST", "/api/claude", {})).json.key; eq((await mcp(init, key)).status, 401, "a new key ends the old one"); eq((await mcp(init, k2)).status, 200);
  eq((await page("DELETE", "/api/claude")).status, 200); eq((await mcp(init, k2)).status, 401, "off is off at once");
  console.log("claude connection tests passed (" + n + " checks)"); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
