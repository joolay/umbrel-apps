// node test-torrentcfg.js : the torrent tuning only touches settings the streaming server lists, never lowers one, and reads every change back.
"use strict";
const http = require("http"), S = require("./streamcfg");
let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("FAIL", m); } else console.log("ok  ", m); };
function serve(vals, accept) {
  return new Promise(res => { const srv = http.createServer((q, r) => {
    if (q.url === "/settings" && q.method === "POST") { const c = []; q.on("data", d => c.push(d)); q.on("end", () => { const v = JSON.parse(Buffer.concat(c)); if (accept) Object.assign(vals, v); r.writeHead(200); r.end("{}"); }); return; }
    r.writeHead(200, { "content-type": "application/json" }); r.end(JSON.stringify({ values: vals })); });
    srv.listen(0, () => res({ srv, base: "http://127.0.0.1:" + srv.address().port, vals })); });
}
(async () => {
  let t = await serve({ cacheSize: 1, btMaxConnections: 55, btDownloadSpeedSoftLimit: 2621440, btDownloadSpeedHardLimit: 4194304 }, true);
  let r = await S.tune(t.base);
  ok(r.changed && Object.keys(r.applied).length === 3 && Object.values(r.applied).every(a => a.ok), "stock limits are raised and read back");
  ok(t.vals.cacheSize === 1, "other settings are left as they were");
  r = await S.tune(t.base); ok(!r.changed, "a second run changes nothing"); t.srv.close();
  t = await serve({ btMaxConnections: 500 }, true); r = await S.tune(t.base);
  ok(!("btMaxConnections" in r.applied) && t.vals.btMaxConnections === 500, "a limit the owner already raised is never lowered");
  ok(r.skipped.includes("btDownloadSpeedSoftLimit"), "settings the server does not list are reported as skipped, not invented"); t.srv.close();
  t = await serve({ btMaxConnections: 55 }, false); r = await S.tune(t.base);
  ok(r.applied.btMaxConnections && r.applied.btMaxConnections.ok === false, "a setting the server ignores is reported as not applied"); t.srv.close();
  console.log(fails ? fails + " FAILED" : "ALL PASSED"); process.exit(fails ? 1 : 0);
})();
