// eMD's patient launchpad through BDS: /emd/... is passed to eMD with BDS's own eMD session (emd.pass), eMD's absolute addresses are made relative, and BDS's
// emdlp/bds-lp.js + bds-lp.css are added to the page. Same idea as calproxy.js for the calendar, but this is eMD's classic web page, so saves are GET agents too:
// anything that looks like a change is only let through for roles with "launchpad.edit" and is audited.
const esc = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
module.exports = function makeLp({ emd }) {
  const hostRe = () => { try { return new RegExp("https?:\\/\\/" + esc(new URL(emd.base()).host), "gi"); } catch { return /https?:\/\/emdmix001\.e-md\.co\.za/gi; } };
  const patchText = t => String(t).replace(hostRe(), "");
  const patchHtml = h => patchText(h).replace(/<head[^>]*>/i, m => m + '<script src="/emdlp/bds-lp.js"></script><link rel="stylesheet" href="/emdlp/bds-lp.css">');
  const WRITE_Q = /(?:crud=(?:create|update|delete)|lookuptype=[^&]*(?:save|update|delete|create|insert|remove|upload|submit|send|restore|softdelete|cancel|merge|link))/i;
  function isWrite(method, target) {
    if (method !== "GET" && method !== "HEAD") return true;
    let q = ""; try { q = decodeURIComponent(String(target).split("?").slice(1).join("?").replace(/\+/g, " ")); } catch { q = String(target); }
    return WRITE_Q.test(q);
  }
  const isText = type => /^(text\/html|text\/css|application\/javascript|text\/javascript|application\/x-javascript)/i.test(type);
  const isStatic = target => /\.(js|css|png|jpe?g|gif|svg|ico|woff2?|ttf|eot)(\?|$)/i.test(String(target).split("?")[0]);
  const cache = new Map();   // static files only, so one launchpad does not hit eMD for every icon again
  async function handle({ method, target, headers, body }) {
    const key = method === "GET" && isStatic(target) ? target : "";
    if (key) { const h = cache.get(key); if (h && Date.now() - h.t < 3600e3) return h.v; }
    const r = await emd.pass({ path: target, method, headers, body });
    let buf = r.buf, type = r.type;
    if (isText(type)) { const t = r.buf.toString("utf8"); buf = Buffer.from(/text\/html/i.test(type) ? patchHtml(t) : patchText(t), "utf8"); }
    const v = { status: r.status, type, disposition: r.disposition, location: patchText(r.location || ""), buf, staticFile: !!key };
    if (key && r.status === 200) { cache.set(key, { t: Date.now(), v }); if (cache.size > 400) cache.clear(); }
    return v;
  }
  return { handle, isWrite, patchText, patchHtml, clear: () => cache.clear() };
};
