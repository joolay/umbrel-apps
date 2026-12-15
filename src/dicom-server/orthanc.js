"use strict";
// Thin client for Orthanc's REST API (basic auth, JSON helpers, streamed file upload and a reverse proxy for the viewers).
const http = require("http"), fs = require("fs");
module.exports = function makeOrthanc({ url, user, password, timeoutMs = 60000 }) {
  const base = new URL(url);
  const auth = password ? "Basic " + Buffer.from((user || "orthanc") + ":" + password).toString("base64") : null;
  const opts = (method, path, headers) => ({ hostname: base.hostname, port: base.port || 80, method, path, headers: Object.assign({}, headers, auth ? { authorization: auth } : {}) });

  function request(method, path, { body, headers = {}, timeout = timeoutMs } = {}) {
    return new Promise((resolve, reject) => {
      const buf = body == null ? null : Buffer.isBuffer(body) ? body : Buffer.from(typeof body === "string" ? body : JSON.stringify(body));
      const h = Object.assign({}, headers);
      if (buf) { h["content-length"] = buf.length; if (!h["content-type"]) h["content-type"] = typeof body === "string" || Buffer.isBuffer(body) ? "application/octet-stream" : "application/json"; }
      const r = http.request(opts(method, path, h), res => {
        const chunks = []; res.on("data", c => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      });
      r.setTimeout(timeout, () => r.destroy(new Error("Orthanc did not answer in time")));
      r.on("error", reject); if (buf) r.write(buf); r.end();
    });
  }
  const text = r => r.body.toString("utf8");
  async function json(method, path, body, o) {
    const r = await request(method, path, { body, headers: body !== undefined ? { "content-type": "application/json" } : {}, timeout: o && o.timeout });
    let data = null; try { data = r.body.length ? JSON.parse(text(r)) : null; } catch { data = text(r); }
    if (r.status < 200 || r.status >= 300) { const e = new Error((data && (data.Message || data.HttpError || data.Details)) || ("Orthanc answered " + r.status)); e.status = r.status; e.data = data; throw e; }
    return data;
  }
  // upload one DICOM file from disk without reading it into memory (content-length is known, so Orthanc never sees chunked bodies)
  function postFile(path, file, timeout = 10 * 60000) {
    return new Promise((resolve, reject) => {
      let size; try { size = fs.statSync(file).size; } catch (e) { return reject(e); }
      const r = http.request(opts("POST", path, { "content-type": "application/dicom", "content-length": size }), res => {
        const chunks = []; res.on("data", c => chunks.push(c));
        res.on("end", () => { let d = null; const t = Buffer.concat(chunks).toString("utf8"); try { d = JSON.parse(t); } catch { d = t; } resolve({ status: res.statusCode, data: d }); });
      });
      r.setTimeout(timeout, () => r.destroy(new Error("Orthanc did not answer in time")));
      r.on("error", reject); fs.createReadStream(file).on("error", reject).pipe(r);
    });
  }
  // stream an Orthanc answer straight to a client (previews, archives, instance files)
  function pipeTo(method, path, res, { download, type } = {}) {
    return new Promise(resolve => {
      const r = http.request(opts(method, path, {}), up => {
        const h = { "content-type": type || up.headers["content-type"] || "application/octet-stream", "cache-control": "private, max-age=300" };
        if (up.headers["content-length"] && up.statusCode === 200) h["content-length"] = up.headers["content-length"];
        if (download) h["content-disposition"] = 'attachment; filename="' + String(download).replace(/[^\w.\- ]/g, "_") + '"';
        res.writeHead(up.statusCode, h); up.pipe(res); up.on("end", resolve);
      });
      r.on("error", () => { if (!res.headersSent) res.writeHead(502, { "content-type": "application/json" }); res.end(JSON.stringify({ error: "Orthanc is not reachable" })); resolve(); });
      r.end();
    });
  }
  // save an Orthanc answer (instance file, study zip, preview) to disk
  function download(path, dest) {
    return new Promise((resolve, reject) => {
      const r = http.request(opts("GET", path, {}), up => {
        if (up.statusCode !== 200) { up.resume(); return reject(Object.assign(new Error("Orthanc answered " + up.statusCode), { status: up.statusCode })); }
        const ws = fs.createWriteStream(dest); up.pipe(ws); ws.on("finish", () => resolve(dest)); ws.on("error", reject); up.on("error", reject);
      });
      r.setTimeout(30 * 60000, () => r.destroy(new Error("Orthanc did not answer in time")));
      r.on("error", reject); r.end();
    });
  }
  // reverse proxy for Orthanc's own pages (Stone / OHIF / VolView / Explorer 2 / DICOMweb): the login is added here, never sent to the browser
  function proxy(req, res) {
    const h = Object.assign({}, req.headers); delete h.authorization; delete h.cookie; delete h["accept-encoding"];
    h["x-forwarded-host"] = req.headers.host || ""; h["x-forwarded-proto"] = req.headers["x-forwarded-proto"] || "http";
    const r = http.request(opts(req.method, req.url, h), up => {
      const oh = Object.assign({}, up.headers); delete oh["www-authenticate"];
      res.writeHead(up.statusCode, oh); up.pipe(res);
    });
    r.on("error", () => { if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain" }); res.end("Orthanc is not reachable"); });
    req.pipe(r);
  }
  return { request, json, postFile, download, pipeTo, proxy, get: p => json("GET", p), post: (p, b, o) => json("POST", p, b === undefined ? {} : b, o), put: (p, b) => json("PUT", p, b), del: p => json("DELETE", p) };
};
