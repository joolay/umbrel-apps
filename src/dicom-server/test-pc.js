"use strict";
// The page as a server PC shows it (pc.js): closed without a ticket, the script still works after the wording is adapted, no engine tabs.
const assert = require("assert"), http = require("http"), fs = require("fs"), os = require("os"), path = require("path"), vm = require("vm"), crypto = require("crypto"), { spawn } = require("child_process");
const PORT = 18976, TOKEN = crypto.randomBytes(32).toString("hex"), tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dsvpc-"));
const get = (p, headers = {}, method = "GET") => new Promise((ok, no) => { const r = http.request({ host: "127.0.0.1", port: PORT, path: p, method, headers }, x => { const c = []; x.on("data", d => c.push(d)); x.on("end", () => ok({ status: x.statusCode, headers: x.headers, text: Buffer.concat(c).toString() })); }); r.on("error", no); r.end(); });
const p = spawn(process.execPath, ["--no-warnings", path.join(__dirname, "pc.js")], { env: Object.assign({}, process.env, { PORT, SYNC_PORT: 18977, SYNC_HOST: "127.0.0.1", TOKEN, LAN: "192.0.2.10", DATA_DIR: tmp, IMPORT_DIR: path.join(tmp, "in"), EXPORT_DIR: path.join(tmp, "out"), NO_WATCH: "1", ORTHANC_URL: "none" }), stdio: ["pipe", "pipe", "inherit"] });
(async () => {
  await new Promise((ok, no) => { p.stdout.on("data", d => /READY/.test(d) && ok()); p.on("exit", () => no(new Error("did not start"))); });
  assert.strictEqual((await get("/")).status, 403); const t = (await get("/ticket", { "x-token": TOKEN }, "POST")).text, open = await get("/open?t=" + t); assert.strictEqual(open.status, 302); assert.strictEqual((await get("/open?t=" + t)).status, 403, "a ticket works once");
  const cookie = open.headers["set-cookie"][0].split(";")[0], js = (await get("/app.js", { cookie })).text, html = (await get("/", { cookie })).text;
  new vm.Script(js); assert.ok(js.includes("192.0.2.10") && !js.includes("location.hostname"));
  for (const v of ["dash", "studies", "import", "export", "devices"]) assert.ok(html.includes('data-off="' + v + '" hidden') && !html.includes('data-v="' + v + '"'), v + " is hidden"); for (const v of ["frames", "sync", "bin"]) assert.ok(html.includes('data-v="' + v + '"') && html.includes('data-view="' + v + '"'), v + " is there");
  assert.deepStrictEqual(JSON.parse((await get("/api/sync/bin", { cookie })).text), { total: 0, items: [] });
  await new Promise(r => { p.removeAllListeners("exit"); p.on("exit", r); p.stdin.end(); }); console.log("server PC page tests passed"); process.exit(0);
})().catch(e => { console.error("FAIL", e); p.kill(); process.exit(1); });
