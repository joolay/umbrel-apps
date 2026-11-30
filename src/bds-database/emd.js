"use strict";
// Live, READ-ONLY look-ups in the eMD (Domino) patient search. Nothing from eMD is copied into BDS Database: a search result is shown and,
// only when the person opens that patient, its small label (name, ID number, plan) and eMD record ID are kept next to the local notes and imaging.
// The eMD login is entered once in BDS Database > Settings (admin) and stored only in <data>/emd.json (0600). It never goes through chat or any API response.
// Only the patient SEARCH list is requested; opening a full eMD patient record is never done (it triggers eMD's benefit checks).
const fs = require("fs"), path = require("path");
const DEFAULT_BASE = "https://emdmix001.e-md.co.za";
const DB = "/emd/dr76/emdd7680a.nsf";
const fail = (status, message) => Object.assign(new Error(message), { status });

module.exports = function makeEmd({ dataDir, fetchImpl }) {
  const FILE = path.join(dataDir, "emd.json"), doFetch = fetchImpl || ((...a) => fetch(...a));
  let cookies = {}, loggedAt = 0, lastReq = 0, chain = Promise.resolve();
  const cache = new Map();

  const load = () => { try { return JSON.parse(fs.readFileSync(FILE, "utf8")); } catch { return {}; } };
  const save = o => { const t = FILE + ".tmp"; fs.writeFileSync(t, JSON.stringify(o), { mode: 0o600 }); fs.renameSync(t, FILE); };
  const baseOf = c => String(c.base || DEFAULT_BASE).replace(/\/+$/, "");
  function publicSettings() { const c = load(); return { calShift: c.calShift === undefined || c.calShift === "" ? 2 : Number(c.calShift) || 0, base: baseOf(c), username: c.username || "", hasPassword: !!c.password, configured: !!(c.username && c.password) }; }
  function setSettings({ base, username, password, calShift }) {
    const c = load();
    if (calShift !== undefined) { const n = Number(calShift); if (!Number.isFinite(n) || Math.abs(n) > 12) throw fail(400, "The calendar time shift is a number of hours between -12 and 12."); c.calShift = n; }
    if (base !== undefined) { const b = String(base).trim().replace(/\/+$/, ""); if (b && !/^https:\/\/[a-z0-9.\-]+(:\d+)?$/i.test(b)) throw fail(400, "The eMD address must start with https:// and have no path."); c.base = b || DEFAULT_BASE; }
    if (username !== undefined) c.username = String(username).trim().slice(0, 120);
    if (password) c.password = String(password).slice(0, 200);        // an empty password keeps the saved one
    save(c); cookies = {}; loggedAt = 0; cache.clear(); return publicSettings();
  }
  function clearSettings() { try { fs.unlinkSync(FILE); } catch {} cookies = {}; loggedAt = 0; cache.clear(); }

  const jar = () => Object.entries(cookies).map(([k, v]) => k + "=" + v).join("; ");
  function absorb(res) { for (const s of (res.headers.getSetCookie ? res.headers.getSetCookie() : [])) { const m = /^([^=;\s]+)=([^;]*)/.exec(s); if (m) { if (m[2] === "" || /expires=Thu, 01 Jan 1970/i.test(s)) delete cookies[m[1]]; else cookies[m[1]] = m[2]; } } }
  async function req(url, opt = {}) {
    const gap = 800 - (Date.now() - lastReq); if (gap > 0) await new Promise(r => setTimeout(r, gap));   // be gentle: eMD is the practice's live system
    lastReq = Date.now();
    let res; try { res = await doFetch(url, { redirect: "manual", signal: AbortSignal.timeout(opt.timeout || 20000), ...opt, headers: { "user-agent": "BDS-Database/1", cookie: jar(), ...(opt.headers || {}) } }); }
    catch (e) { throw fail(502, e && e.name === "TimeoutError" ? "eMD did not answer in time. Try again in a moment." : "Could not reach eMD from the Umbrel."); }
    absorb(res); return res;
  }
  async function login() {
    const c = load(); if (!c.username || !c.password) throw fail(409, "The eMD login is not set up yet (Settings, admin only).");
    cookies = {};
    const body = new URLSearchParams({ Username: c.username, Password: c.password, RedirectTo: DB + "/cloud?OpenForm" }).toString();   // standard Domino form login
    const res = await req(baseOf(c) + "/names.nsf?Login", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body });
    if (res.status >= 400) throw fail(502, "eMD refused the sign-in page (" + res.status + ").");
    if (!Object.keys(cookies).some(k => /^(DomAuthSessId|LtpaToken)/i.test(k))) throw fail(401, "eMD did not accept the saved login. Check the username and password in Settings.");
    loggedAt = Date.now();
  }
  const searchUrl = (c, s) => baseOf(c) + DB + "/(LoadData)?OpenAgent&WF_Params=" + encodeURIComponent(`searchParam=${s} $$ searchTextBoolean=false $$ userLNFull=${c.username}/Doctor/eMD $$ multiDBSelectInput=undefined $$ ACLUserRoles=$$WebClient; [v3 Rollout] $$ `) + "&lookuptype=LoadSearchPatient&lookupkey=&shortname=&" + Date.now();
  function parse(h) {
    const out = [], re = /softDeleteFile\('([0-9A-F]{32})'[\s\S]*?title="([^"]*)"[^>]*>(?:person|people)<\/i>\s*([^<]*)<\/a><\/p><p[^>]*>ID:\s*([^<]*)<\/p><p[^>]*>([^<]*)<\/p><p[^>]*>Med Aid#:\s*([^<]*)<\/p><p[^>]*>([^<]*)<\/p><p[^>]*>([^<]*)<\/p>/g; let m;
    while ((m = re.exec(h))) out.push({ unid: m[1], role: m[2].trim(), name: m[3].trim(), id: m[4].trim(), plan: m[5].trim(), member: m[6].trim(), acc: m[7].trim(), file: m[8].trim() });
    return out;
  }
  const looksLikeLogin = (res, t) => res.status === 401 || res.status === 403 || (res.status >= 300 && res.status < 400) || /names\.nsf\?Login|name="Password"/i.test(t.slice(0, 4000));
  const run = fn => { const p = chain.then(fn, fn); chain = p.catch(() => {}); return p; };      // one request at a time

  async function search(q) {
    q = String(q || "").trim();
    if (q.length < 3) throw fail(400, "Type at least 3 letters or digits.");
    if (q.length > 60) throw fail(400, "That search is too long.");
    const hit = cache.get(q.toLowerCase()); if (hit && Date.now() - hit.t < 60e3) return hit.rows;
    return run(async () => {
      const c = load(); if (!c.username || !c.password) throw fail(409, "eMD is not connected yet. An admin can add the login in Settings.");
      if (!loggedAt || Date.now() - loggedAt > 25 * 60e3) await login();
      for (let tries = 0; tries < 2; tries++) {
        const res = await req(searchUrl(c, q)), t = res.status < 300 ? await res.text() : "";
        if (looksLikeLogin(res, t)) { if (tries) throw fail(401, "eMD signed us out again. Check the login in Settings."); await login(); continue; }
        const rows = parse(t).slice(0, 50); cache.set(q.toLowerCase(), { t: Date.now(), rows }); if (cache.size > 200) cache.clear(); return rows;
      }
    });
  }
  async function test() {
    const t0 = Date.now();
    return run(async () => {
      await login();
      const res = await req(baseOf(load()) + DB + "/cloud?OpenForm"); const ok = res.status < 400;
      return { ok, ms: Date.now() - t0, message: ok ? "Signed in to eMD from the Umbrel." : "eMD answered " + res.status + "." };
    });
  }
  return { publicSettings, setSettings, clearSettings, search, test, parse };
};
