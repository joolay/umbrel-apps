"use strict";
const tidy = require("./tidyname");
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
  const webUrl = () => baseOf(load()) + DB + "/cloud?OpenForm";      // the official eMD web app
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
    while ((m = re.exec(h))) out.push({ unid: m[1], role: m[2].trim(), name: tidy(m[3].trim()), id: m[4].trim(), plan: m[5].trim(), member: m[6].trim(), acc: m[7].trim(), file: m[8].trim() });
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
  // Pass-through for eMD's own web pages (the patient launchpad shown inside BDS, see lpproxy.js). Not serialised and not slowed like req(): one launchpad page makes dozens of calls.
  let passN = 0; const passQ = [];      // at most 6 launchpad requests to eMD at once: its page asks for dozens of files together and the Umbrel should not be flooded
  const slot = () => new Promise(ok => { if (passN < 6) { passN++; ok(); } else passQ.push(ok); });
  const free = () => { const n = passQ.shift(); if (n) n(); else passN--; };
  async function pass(a) { await slot(); try { return await pass1(a); } finally { free(); } }
  /* POPIA (owner, 08/12/2026): eMD loads a patient's POPIA tab with its data agent and a lookup name of its own. When the tab is opened inside BDS that request
     passes through here, so the lookup name is noted (<data>/emd-sections.json) and reused to check other patients: done = eMD lists a dated consent document. */
  const SECT = path.join(dataDir, "emd-sections.json");
  const sections = () => { try { return JSON.parse(fs.readFileSync(SECT, "utf8")) || {}; } catch { return {}; } };
  function learn(p) {
    try {
      if (!/\(LoadData\)\?OpenAgent/i.test(p)) return; const q = new URLSearchParams(p.split("?")[1] || ""), wf = q.get("WF_Params") || "", lt = q.get("lookuptype") || "";
      const m = /sectionLoad=(PatBodyPOPIA)\b/.exec(wf); if (!m || !/^[\w+\/=%\-.]{1,160}$/.test(lt)) return;
      const cur = sections(); if (cur[m[1]] === lt) return; cur[m[1]] = lt; fs.writeFileSync(SECT, JSON.stringify(cur), { mode: 0o600 }); popCache.clear();
    } catch { /* only a convenience */ }
  }
  const popCache = new Map();
  const popiaKnown = () => !!sections().PatBodyPOPIA;
  function popiaDone(t) { const x = String(t || "").replace(/<[^>]*>/g, " "); return /\.pdf\b|attach_file/i.test(x) && /\b(19|20)\d\d[-\/]\d\d[-\/]\d\d\b/.test(x); }
  async function popia(unid) {      // true = consent on file, false = none, null = cannot tell (lookup not learnt yet, or eMD did not answer)
    unid = String(unid || "").toUpperCase(); if (!/^[0-9A-F]{32}$/.test(unid)) return null;
    const hit = popCache.get(unid); if (hit && Date.now() - hit.t < (hit.v ? 12 * 3600e3 : 10 * 60e3)) return hit.v;
    const lt = sections().PatBodyPOPIA; if (!lt) return null;
    try { const v = popiaDone(await agent("CRUD=read $$ sectionLoad=PatBodyPOPIA $$ WindowWidth=1400 $$", lt, unid, 30000)); popCache.set(unid, { t: Date.now(), v }); if (popCache.size > 3000) popCache.clear(); return v; }
    catch { return null; }
  }
  async function pass1({ path: p, method, headers, body }) {
    learn(p); const c = load(); if (!c.username || !c.password) throw fail(409, "eMD is not connected yet. An admin can add the login in Settings.");
    if (!/^\/emd\/[\w\-.\/()$%~+,:@ ]*$/.test(p.split("?")[0]) || /\.\.|%2e/i.test(p.split("?")[0])) throw fail(400, "Not allowed.");
    if (!loggedAt || Date.now() - loggedAt > 25 * 60e3) await run(async () => { if (!loggedAt || Date.now() - loggedAt > 25 * 60e3) await login(); });
    const base = baseOf(c);
    for (let go = 0; go < 2; go++) {
      const h = { "user-agent": "BDS-Database/1", cookie: jar(), origin: base, referer: base + DB + "/cloud?OpenForm" };
      for (const k of ["content-type", "accept", "x-requested-with"]) if (headers && headers[k]) h[k] = headers[k];
      let res; try { res = await doFetch(base + p, { method: method || "GET", redirect: "manual", signal: AbortSignal.timeout(60000), headers: h, body: body && body.length ? body : undefined }); }
      catch (e) { throw fail(502, e && e.name === "TimeoutError" ? "eMD did not answer in time." : "Could not reach eMD from the Umbrel."); }
      absorb(res); const buf = Buffer.from(await res.arrayBuffer()), type = res.headers.get("content-type") || "application/octet-stream";
      const loc = res.headers.get("location") || "", html = /text\/html/i.test(type) ? buf.toString("utf8", 0, 4000) : "";
      if (go === 0 && (res.status === 401 || res.status === 403 || /names\.nsf\?Login/i.test(loc) || (/text\/html/i.test(type) && /name="Password"/i.test(html) && /names\.nsf/i.test(html)))) { await run(async () => { await login(); }); continue; }
      return { status: res.status, type, disposition: res.headers.get("content-disposition") || "", location: loc, buf };
    }
    throw fail(401, "eMD signed us out again. Check the login in Settings.");
  }
  async function test() {
    const t0 = Date.now();
    return run(async () => {
      await login();
      const res = await req(baseOf(load()) + DB + "/cloud?OpenForm"); const ok = res.status < 400;
      return { ok, ms: Date.now() - t0, message: ok ? "Signed in to eMD from the Umbrel." : "eMD answered " + res.status + "." };
    });
  }
  // The medical aid list eMD's own quick patient form offers (about 1,200 schemes and plans). Read-only; the option value is exactly what eMD's save expects.
  let schemeCache = null, schemeAt = 0;
  const unent = v => String(v).replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&nbsp;/g, " ");
  async function schemes(doctorId) {
    if (schemeCache && Date.now() - schemeAt < 6 * 3600e3) return schemeCache;
    if (!/^[0-9A-Fa-f]{20,40}$/.test(String(doctorId || ""))) throw fail(409, "Reload the calendar first, then try again.");
    return run(async () => {
      const c = load(); if (!c.username || !c.password) throw fail(409, "eMD is not connected yet. An admin can add the login in Settings.");
      if (!loggedAt || Date.now() - loggedAt > 25 * 60e3) await login();
      const url = baseOf(c) + DB + "/(LoadData)?OpenAgent&WF_Params=" + encodeURIComponent("drID=" + doctorId + " $$ doctorname=x $$ firstname=x $$ lastname=x $$ startDT=2026-01-01 09:00 $$ endDT=2026-01-01 09:15 $$ ") + "&lookuptype=LoadInclusivePatientLightMean&lookupkey=MEANCalPatForm&shortname=&" + encodeURIComponent(new Date().toString());
      const res = await req(url, { timeout: 40000 }), t = res.status < 300 ? await res.text() : "", sel = /<select[^>]*id="selMA"[\s\S]*?<\/select>/i.exec(t);
      if (!sel) throw fail(502, "eMD did not send its medical aid list.");
      const out = []; const re = /<option[^>]*value="([^"]*)"[^>]*>([\s\S]*?)<\/option>/gi; let m;
      while ((m = re.exec(sel[0]))) { const v = unent(m[1]).trim(), lab = unent(m[2].replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim(); if (v && v !== "Private" && lab) out.push({ v, t: lab }); }
      if (out.length < 10) throw fail(502, "eMD's medical aid list looked incomplete. Nothing was saved.");
      schemeCache = out; schemeAt = Date.now(); return out;
    });
  }
  // A new patient, saved the way eMD's own calendar quick form saves one (recorded 30/11/2026): the form fields are posted as a short "DASshorty" document, then eMD's create-patient agent is called with that document's ID.
  const clean = (v, n) => String(v == null ? "" : v).replace(/\$[~|]\$/g, " ").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, n);
  async function createPatient(p, doctorLabel, startWall, endWall, doctorId) {
    const nameRe = /^[A-Za-z\s]+$/, first = tidy(clean(p.first, 60)), last = tidy(clean(p.last, 60)), id = clean(p.id, 20), cell = clean(p.cell, 20), email = clean(p.email, 120), gen = p.gender === "Male" || p.gender === "Female" ? p.gender : "";
    if (!first || !last) throw fail(400, "Enter the patient's first name and surname.");
    if (!nameRe.test(first) || !nameRe.test(last)) throw fail(400, "eMD only accepts letters and spaces in a patient's name.");
    if (!id) throw fail(400, "Enter the ID number, the birthday or the passport number.");
    if (!/^[0-9A-Za-z]{5,20}$/.test(id)) throw fail(400, "That ID number does not look right.");
    if (/^\d{6}$/.test(id)) { const yy = +id.slice(0, 2), mm = +id.slice(2, 4), dd = +id.slice(4, 6), dt = new Date(Date.UTC(2000 + yy, mm - 1, dd)); if (mm < 1 || mm > 12 || dd < 1 || dt.getUTCMonth() !== mm - 1) throw fail(400, "That birthday does not look right."); }   // a birthday is kept as the first six digits of an ID: yymmdd
    if (!gen) throw fail(400, "Pick the patient's gender.");
    if (cell && !/^[0-9+ ]{7,20}$/.test(cell)) throw fail(400, "That cell number does not look right.");
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw fail(400, "That email address does not look right.");
    if (!doctorLabel) throw fail(409, "Reload the calendar first, then try again.");
    const scheme = clean(p.scheme, 200), maNo = clean(p.maNumber, 30); const dep = scheme ? clean(p.depCode, 2) || "00" : "00"; if (!/^\d{2}$/.test(dep)) throw fail(400, "The dependant code is two digits (00 for the main member).");
    if (scheme) {
      if (!(await schemes(doctorId)).some(x => x.v === scheme)) throw fail(400, "Pick the medical aid from eMD's list.");
      if (!/^[0-9A-Za-z][0-9A-Za-z\- ]{2,29}$/.test(maNo)) throw fail(400, "Enter the medical aid membership number (eMD needs it with a scheme).");
    }
    const pairs = [["MEANCalStartDate", startWall || ""], ["MEANCalEndDate", endWall || ""], ["patNameFirst", first], ["patNameMiddle", ""], ["patNameLast", last], ["patNickName", ""], ["patMaidenName", ""], ["patIDNumber", id], ["patDoctor", clean(doctorLabel, 160)], ["selMA", scheme || "Private"], ["MANumber", scheme ? maNo : ""], ["patDependantCode", dep], ["selGen", gen], ["patAccountNo", ""], ["patCellTel", cell], ["patEmail", email], ["patDepDependantCode", "01"]];
    const data = pairs.map(([k, v]) => k + " $~$ " + v).join(" $|$ ") + " $|$ ";
    return run(async () => {
      const c = load(); if (!c.username || !c.password) throw fail(409, "eMD is not connected yet. An admin can add the login in Settings.");
      if (!loggedAt || Date.now() - loggedAt > 25 * 60e3) await login();
      const post = await req(baseOf(c) + DB + "/api/data/documents?form=DASshorty&multipart=false", { method: "POST", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify({ LongTextBody: { contentType: "text/plain", data, type: "richtext" } }) });
      const loc = post.headers.get("location") || "", unid = loc.split("/").pop();
      if (post.status !== 201 || !/^[0-9A-Fa-f]{32}$/.test(unid)) throw fail(502, "eMD did not accept the new patient form (" + post.status + "). Nothing was saved.");
      const url = baseOf(c) + DB + "/(LoadData)?OpenAgent&WF_Params=" + encodeURIComponent("CRUD=create $$ PATUNID= $$ WindowWidth=689 $$ GridContainer=SaveInclusiveLightPatResp $$ userLNFull=" + c.username + "/Doctor/eMD $$ ") + "&lookuptype=LoadInclusivePatientMain&lookupkey=" + unid + "&shortname=&" + encodeURIComponent(new Date().toString());
      const res = await req(url, { timeout: 40000 }), t = res.status < 300 ? await res.text() : "";
      if (!/Patient record saved/i.test(t)) throw fail(502, "eMD did not confirm saving the patient. Check eMD before trying again, so the patient is not entered twice.");
      cache.clear(); topCache.t = 0; return { ok: true };
    });
  }
  // Auto Member (eMD's "New Patient Search From Scheme"): ask the medical scheme about a membership number and let eMD create the patient(s) it finds. Same agent calls eMD's own page makes (read from UIScripts.js 30/11/2026).
  const decode = v => String(v).replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  async function agent(params, type, key, timeout) {
    return run(async () => {
      const c = load(); if (!c.username || !c.password) throw fail(409, "eMD is not connected yet. An admin can add the login in Settings.");
      for (let go = 0; go < 2; go++) {
        if (!loggedAt || Date.now() - loggedAt > 25 * 60e3 || go) await login();
        const url = baseOf(c) + DB + "/(LoadData)?OpenAgent&WF_Params=" + encodeURIComponent(params) + "&lookuptype=" + type + "&lookupkey=" + encodeURIComponent(key || "") + "&" + encodeURIComponent(new Date().toString());
        const res = await req(url, { timeout: timeout || 40000 }), t = res.status < 300 ? await res.text() : ""; if (go === 0 && looksLikeLogin(res, t)) continue;
        if (res.status >= 300) throw fail(502, "eMD answered " + res.status + ". Try again in a moment."); return t;
      }
    });
  }
  // Medical aid checks for a patient eMD already has: the same agent eMD's own "Patient Benefit" screen calls (read from UIScripts.js 30/11/2026).
  // loadInd: Initialize (who the aid is and which checks the scheme offers), MemberValidation, BenefitCheckAuto, DiscoverySavings (+ ReqAmt). The last three ask the scheme live.
  const decodeAll = v => decode(String(v).replace(/&nbsp;/g, " ")).replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n));
  function htmlLines(html) {
    // eMD's answers are loosely nested <p>/<div> pieces: cut at every block boundary, keep each piece's own colour, then glue the pieces that belong together
    const raw = String(html || "").replace(/<\/t[dh]>/gi, "\u0002").split(/<\/?(?:p|div|tr|li|h\d|table|tbody|thead)\b[^>]*>|<br\s*\/?>/i), pieces = [];
    for (const b of raw) {
      const t = decodeAll(b.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").replace(/(?:\s*\u0002\s*)+/g, " · ").replace(/^(?: · )+|(?: · )+$/g, "").trim();
      if (!t || /^Click to view results\.?$/i.test(t)) continue;
      pieces.push({ t: t.replace(/^.*?Click to view results\.?\s*/i, ""), head: /<u>/i.test(b), tone: /<font[^>]*color\s*=\s*["']?(?:green|#0*8000|#00ff00)|text-success/i.test(b) ? "ok" : /<font[^>]*color\s*=\s*["']?(?:red|#f00|#ff0000)|text-danger/i.test(b) ? "bad" : "" });
    }
    const out = [];
    for (let i = 0; i < pieces.length; i++) {
      const x = pieces[i], last = out[out.length - 1];
      if (/designed only to inform you/i.test(x.t) || (x.head && /^Disclaimer\s*:?$/i.test(x.t))) continue;      // the scheme's long legal disclaimer is replaced by a short note in the app
      if (!x.head && last && !last.head && /^(?:\(?(?:Male|Female)\)?$|ID:|.*valid and active)/i.test(x.t)) { last.t += " · " + x.t.trim(); last.tone = last.tone || x.tone; continue; }
      if (!x.head && /\S\s*:$/.test(x.t) && x.t.length < 40 && pieces[i + 1] && !pieces[i + 1].head && !/\S\s*:$/.test(pieces[i + 1].t)) { const n = pieces[++i]; out.push({ t: x.t.replace(/\s*:$/, "") + ": " + n.t, tone: x.tone || n.tone, head: false }); continue; }
      out.push({ t: x.t.replace(/\s*:$/, "").slice(0, 400), tone: x.tone, head: x.head });
    }
    for (const x of out) if (!x.tone) { if (/(?:unable to|technical error|not (?:enough|valid|covered|active|eligible)|insufficient|reject|declin|fail|invalid|error)/i.test(x.t)) x.tone = "bad"; else if (/(?:status messages|status|result)\s*:\s*success\b|valid and active|\bapproved\b|enough .*funds available/i.test(x.t)) x.tone = "ok"; }
    return out.map(x => ({ t: x.t, tone: x.tone, head: !!x.head }));
  }
  function parseAid(t) {
    const parts = {}; for (const seg of String(t).trim().split("$|$")) { const i = seg.indexOf("$~$"); if (i > 0) parts[seg.slice(0, i).trim()] = seg.slice(i + 3); }
    const body = parts.patientBenefitAllBody || "", pv = []; const re = /<p\b[^>]*>([\s\S]*?)<\/p>/gi; let m; while ((m = re.exec(body))) pv.push(decodeAll(m[1].replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim());
    const get = k => { const i = pv.findIndex(x => x.toLowerCase().replace(/:$/, "") === k); return i >= 0 ? pv[i + 1] || "" : ""; };
    const actions = []; if (/patBenefitMemValidation/.test(body)) actions.push("validate"); if (/patBenefitCk(?:Auto)?\b/.test(body)) actions.push("benefit"); if (/patBenefitDiscSavingCk/.test(body)) actions.push("savings");
    const lines = []; for (const k of Object.keys(parts)) if (k !== "patientBenefitAllBody" && k !== "BenefitPatFullname" && k !== "patientBenefitAllActions") lines.push(...htmlLines(parts[k]));
    return { name: decodeAll((parts.BenefitPatFullname || "").replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim(), admin: get("medical admin"), plan: get("medical aid"), number: get("medical aid no"), actions, lines };
  }
  async function aid(unid, mode, amount) {
    if (!/^[0-9A-F]{32}$/.test(unid)) throw fail(400, "That is not a valid eMD record ID.");
    const ind = { info: "Initialize", validate: "MemberValidation", benefit: "BenefitCheckAuto", savings: "DiscoverySavings" }[mode]; if (!ind) throw fail(400, "Unknown check.");
    let extra = ""; if (mode === "savings") { const a = Number(amount); if (!Number.isFinite(a) || a <= 0 || a > 1e6) throw fail(400, "Enter the amount to check, more than 0."); extra = "ReqAmt=" + a.toFixed(2) + " $$ "; }
    const t = await agent("patUNID=" + unid + " $$ loadInd=" + ind + " $$ " + extra, "LoadPatientBenifitAll", "", mode === "info" ? 30000 : 90000);
    const r = parseAid(t); if (mode !== "info" && !r.lines.length) r.lines.push({ t: "The scheme did not send an answer. Try again in a moment, or check in eMD.", tone: "bad" });
    return r;
  }
  async function autoSchemes(q) {
    q = clean(q, 60); if (q.length < 3) return [];
    const t = await agent("AltMedAidView=True $$ ", "autoCompleteMedAid", q, 20000); let j; try { j = JSON.parse(t); } catch { return []; }
    return (Array.isArray(j) ? j : []).slice(0, 30).map(x => ({ t: clean(x && x.maDisplay, 200), needId: !!x && x.maIDValidation === "Yes" })).filter(x => x.t);
  }
  function parseMembers(html) {
    const out = [], re = /<input\b[^>]*>/gi; let m, last = null;
    const parts = String(html).split(/(<input\b[^>]*>)/i);
    for (let i = 0; i < parts.length; i++) {
      const tag = parts[i]; if (!/^<input\b/i.test(tag) || !/name\s*=\s*["']?mvAutoCreateMemberItem/i.test(tag)) continue;
      const v = /value\s*=\s*"([^"]*)"/i.exec(tag) || /value\s*=\s*'([^']*)'/i.exec(tag); if (!v) continue;
      const label = decode((parts[i + 1] || "").replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim().slice(0, 200);
      const o = { v: decode(v[1]), label: label || "Member " + (out.length + 1) };
      // what the scheme sends for each member (format seen in a real answer 30/11/2026): "01 : AB ANNA BETH SMITH (Female) ID: 0000000000000"
      const d = /^(\d{2})\s*:\s*(.+?)\s*\((Male|Female)\)\s*(?:ID:\s*([0-9A-Za-z]+))?/i.exec(label);
      if (d) {
        const t = d[2].split(/\s+/).filter(Boolean), ini = t.length > 2 && t[0].length <= 4 && t[0] === t.slice(1, -1).map(x => x[0]).join("").toUpperCase() ? 1 : 0, given = t.slice(ini, -1), last = t[t.length - 1];
        Object.assign(o, { dep: d[1], first: given.join(" ").slice(0, 60), last: String(last || "").slice(0, 60), gender: /^f/i.test(d[3]) ? "Female" : "Male", id: d[4] || "" });
      }
      out.push(o);
    }
    return out;
  }
  async function autoLookup(b, doctorLabel) {
    const scheme = clean(b.scheme, 200), no = clean(b.maNumber, 30), idn = clean(b.idNumber, 20);
    if (!scheme) throw fail(400, "Pick the medical aid."); if (!no && !idn) throw fail(400, "Enter the membership number (or the ID number for schemes that use it).");
    if (no && !/^[0-9A-Za-z][0-9A-Za-z\- ]{1,29}$/.test(no)) throw fail(400, "That membership number does not look right."); if (idn && !/^\d{5,20}$/.test(idn)) throw fail(400, "That ID number does not look right.");
    if (!doctorLabel) throw fail(409, "Reload the calendar first, then try again.");
    const t = await agent("AutoMedAidNo=" + no + " $$ AutoIDNo=" + idn + " $$ AutoMedAid=" + scheme + " $$ AutoDoctor=" + clean(doctorLabel, 160) + " $$ getRequest=MemberValidationCreate $$ ", "MemberValidation", "", 60000);
    let html = ""; for (const part of t.trim().split("$|$")) { const v = part.split("$~$"); if (v.length > 1 && /MemberValidationCreate/.test(v[0])) html = v.slice(1).join("$~$"); }
    const members = parseMembers(html || t);
    if (!members.length) return { members: [], message: decode((html || t).replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim().slice(0, 400) || "The scheme did not return any members." };
    return { members, message: "" };
  }
  async function autoCreate(values, startWall, endWall) {
    if (!values.length || values.length > 12) throw fail(400, "Pick who to create.");
    const t = await agent("createPatList=" + values.map(v => v + "$|$").join("") + " $$ destSource=MeanCalendarAutoMem $$ MEANCalstartdatetime=" + startWall + " $$ MEANCalenddatetime=" + endWall + " $$ ", "MemberValidationCreatePat", "", 90000);
    for (const part of t.trim().split("$|$")) { const v = part.split("$~$"); if (v.length > 1 && /MEAN_AUTOMEMBER_PATIENT/.test(v[1])) { let j; try { j = JSON.parse(v[0]); } catch { continue; } const pl = j && j.payload || {}, ids = [].concat(pl.patunid || []), fn = [].concat(pl.firstname || []), ln = [].concat(pl.lastname || []);
      const out = ids.map((u, i) => ({ unid: String(u).toUpperCase(), name: tidy(((fn[i] || "") + " " + (ln[i] || "")).trim()) })).filter(x => /^[0-9A-F]{32}$/.test(x.unid)); if (out.length) { cache.clear(); topCache.t = 0; return out; } } }
    throw fail(502, "eMD did not confirm creating the patient. Check eMD before trying again, so nobody is entered twice.");
  }
  // eMD's Visit Queue page (menu "Visit Queue"): the open visits per doctor. Read-only: the same list agent the page loads (LoadVisitQueue), parsed into rows.
  const strip = h => decode(String(h || "").replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
  function parseQueue(t) {
    const out = [], body = String(t).split("$~$").slice(1).join("$~$") || String(t), docs = body.split(/<div\s+Class="panel-heading/i).slice(1);
    for (const d of docs) {
      const nm = /<strong>([^<]*)<\/strong>\s*\(([^)]*)\)/i.exec(d), doctor = nm ? strip(nm[1]) : "", role = nm ? strip(nm[2]) : "";
      for (const row of d.split(/<p class='col-lg-12 col-md-6 col-sm-12 '/).slice(1)) {
        const when = /<strong>(\d{4})\/(\d\d)\/(\d\d) (\d\d:\d\d)<\/strong><br>([^<]*)/.exec(row), u = /LoadInclusivePatientMain\('read', '([0-9A-Fa-f]{32})'/.exec(row); if (!when || !u) continue;
        const name = /LoadInclusivePatientMain\('read'[^>]*>\s*<i[^>]*title="([^"]*)"[^>]*>[^<]*<\/i>\s*([^<]*)</.exec(row), id = /ID:\s*([^<]*)<\/p>\s*<p[^>]*>([^<]*)<\/p>/.exec(row), ma = /Medical Aid No:\s*([^<]*)</.exec(row), acc = /Acc No:\s*([^<]*)</.exec(row), mod = /Last modified:\s*([^<]*)</.exec(row), vis = /loadVisitinfo\('[0-9A-Fa-f]{32}',\s*'claimIndex','([0-9A-Fa-f]{32})'/.exec(row);
        out.push({ unid: u[1].toUpperCase(), visit: vis ? vis[1].toUpperCase() : "", doctor, doctorRole: role, date: when[1] + "-" + when[2] + "-" + when[3], time: when[4], status: strip(when[5]), name: name ? tidy(strip(name[2])) : "", role: name ? strip(name[1]) : "", id: id ? strip(id[1]) : "", plan: id ? strip(id[2]) : "", member: ma ? strip(ma[1]) : "", acc: acc ? strip(acc[1]) : "", file: "", modified: mod ? strip(mod[1]) : "" });
      }
    }
    return out;
  }
  // eMD's own Patients tab "Top 10 Last created / modified patients": the agent its page calls on load (LoadLastModifiedPatients, read 3/12/2026).
  // The answer is "$~$"-joined: the HTML list, then a total. Each patient is a block opened by <p ... card>: name link (LoadInclusivePatientMain('read','<unid>'...)),
  // then "ID: ..", the plan, "Med Aid#: ..", "Acc#: ..", "File#: ..", and the row of icon buttons (we only note which exist; Benefits is missing for private patients).
  function parseTop(t) {
    const html = String(t).split("$~$")[1] || String(t), out = [];
    for (const blk of html.split(/<p\b[^>]*class\s*=\s*["']?[^"'>]*\bcard\b/i).slice(1)) {
      const u = /LoadInclusivePatientMain\(\s*['"]read['"]\s*,\s*['"]([0-9A-Fa-f]{32})['"]/.exec(blk); if (!u) continue;
      const link = /LoadInclusivePatientMain\(\s*['"]read['"][^>]*>([\s\S]*?)<\/a>/i.exec(blk), name = strip(String(link ? link[1] : "").replace(/<i\b[\s\S]*?<\/i>/gi, " "));
      const ps = [...blk.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)].map(m => strip(m[1])).filter(Boolean);
      const lab = re => { const x = ps.find(v => re.test(v)); return x ? x.replace(re, "").trim() : ""; };
      const iId = ps.findIndex(v => /^ID\s*:/i.test(v)), plan = iId >= 0 && ps[iId + 1] && !/^(Med Aid|Acc|File)\s*#?\s*:/i.test(ps[iId + 1]) ? ps[iId + 1] : "";
      out.push({ unid: u[1].toUpperCase(), name, id: lab(/^ID\s*:\s*/i), plan, medAid: lab(/^Med Aid\s*#?\s*:\s*/i), acc: lab(/^Acc\s*#?\s*:\s*/i), file: lab(/^File\s*#?\s*:\s*/i), benefits: /PatBenefitAll/.test(blk), dr: ((/patientQueueGetDr\(\s*['"][0-9A-Fa-f]{32}['"]\s*,\s*['"]([0-9A-Fa-f]{32})['"]/.exec(blk) || [])[1] || "").toUpperCase() });
    }
    return out;
  }
  let topCache = { t: 0, v: [] }, topJob = null;
  function top(now) {      // now: somebody just saved something
    if (!now && Date.now() - topCache.t < 120e3) return Promise.resolve(topCache.v);
    return topJob || (topJob = freshTop().finally(() => { topJob = null; }));
  }
  async function freshTop() {
    const c = load(), v = parseTop(await agent("ACLUserRoles=$$WebClient; [v3 Rollout] $$ userLNFull=" + c.username + "/Doctor/eMD $$ ", "LoadLastModifiedPatients", "", 40000));
    topCache = { t: Date.now(), v }; return v;
  }
  async function queue() { return parseQueue(await agent("ACLUserRoles=$$WebClient; [v3 Rollout] $$ ", "LoadVisitQueue", "", 40000)); }
  // One visit's real lines (diagnosis, treatment, tooth, quantity, amount) and its claim status: the agent eMD's own Visit History tab calls when a visit is opened
  // (read from the page 1/12/2026, LoadStatus=0 = "view only"). The answer is records "id$~$html" joined by "$|$"; the lines are the keyContainer blocks of ClaimsGridContainer_<key>
  // with inputs id="type_<n>", Claimdesc_, ClaimQTY_, ClaimCode_, ClaimICD_, ClaimTARRIF_, ClaimPRICE_ (the line total), ToothNo_ and a ToothSurface_ multi-select. Nothing is written.
  const TAG = "(?:[^>\"']|\"[^\"]*\"|'[^']*')*";
  const attrOf = (tag, name) => { const m = new RegExp("\\b" + name + "\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)')", "i").exec(tag); return m ? decodeAll(m[1] != null ? m[1] : m[2]) : ""; };
  const inputVal = (blk, name) => { const m = new RegExp("<input\\b" + TAG + "\\bid\\s*=\\s*[\"']" + name + "_\\d+[\"']" + TAG + ">", "i").exec(blk); return m ? attrOf(m[0], "value").trim() : ""; };
  function surfacesOf(blk) {
    const m = new RegExp("<select\\b" + TAG + "\\bid\\s*=\\s*[\"']ToothSurface_\\d+[\"']" + TAG + ">([\\s\\S]*?)</select>", "i").exec(blk); if (!m) return "";
    const out = []; for (const o of m[1].matchAll(new RegExp("<option\\b(" + TAG + ")>([^<]*)", "gi"))) if (/\bselected\b/i.test(o[1])) { const v = (attrOf(o[1], "value") || decodeAll(o[2])).trim(); if (v) out.push(v); }
    return out.join(",");
  }
  function parseVisit(t) {
    const recs = {}; for (const r of String(t || "").split("$|$")) { const i = r.indexOf("$~$"); if (i > 0) { const id = r.slice(0, i).trim().replace(/_\d+$/, ""); if (!(id in recs)) recs[id] = r.slice(i + 3); } }
    const txt = h => decodeAll(String(h || "").replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
    const lines = []; for (const blk of String(recs.ClaimsGridContainer || "").split(/<div\s+id\s*=\s*['"]keyContainer_\d+['"]/i).slice(1)) {
      const l = { type: inputVal(blk, "type"), desc: inputVal(blk, "Claimdesc"), qty: inputVal(blk, "ClaimQTY"), code: inputVal(blk, "ClaimCode"), icd: inputVal(blk, "ClaimICD"), tariff: inputVal(blk, "ClaimTARRIF"), price: inputVal(blk, "ClaimPRICE"), tooth: inputVal(blk, "ToothNo"), surfaces: surfacesOf(blk) };
      if (l.desc || l.code) lines.push(l);
    }
    const date = (/(\d{4}-\d{2}-\d{2})/.exec(txt(recs.visitDateContainer)) || [])[1] || "", notes = txt(recs.visitNotesContainer).replace(/^Notes\s*:\s*/i, "");
    const resp = txt(recs.claimResponse).replace(/^(multiple_stop\s*)?(Click For more info\s*)?(Response\s*)?(Response \d+\s*)?/i, "").trim();
    const sent = /Sent via EDI[^:]*:\s*Target:\s*(.*?)\s+Batch Number:\s*(\S+)\s+Process Date:\s*(\d{4}\/\d{2}\/\d{2}(?:\s+\d{1,2}:\d{2})?)/i.exec(resp);
    return { date, notes, lines, claim: sent ? { sent: true, target: sent[1], batch: sent[2], at: sent[3] } : { sent: false, text: resp.slice(0, 160) }, found: !!recs.ClaimsGridContainer };
  }
  async function visit(patUnid, visitUnid) {
    if (!/^[0-9A-F]{32}$/.test(patUnid) || !/^[0-9A-F]{32}$/.test(visitUnid)) throw fail(400, "That is not a valid eMD record ID.");
    const c = load(), t = await agent("userLNFull=" + c.username + "/Doctor/eMD $$ visitUNID=" + visitUnid + " $$ ACLUserRoles=$$WebClient; [v3 Rollout] $$ LoadStatus=0 $$ GridContainer=ClaimsGridContainer_1 $$ multiClaimContKey=1 $$ amalgamatedInd=true $$ ", "LoadVisitPatByUnid", patUnid, 60000);
    const r = parseVisit(t); if (!r.found) throw fail(502, "eMD did not send that visit's lines."); return r;
  }
  // what eMD\'s own calendar sends after a change (calendarActions): the patient and doctor references, the user and the action word, e.g. appointmentNotKept
  async function calendarAction({ patUnid, drUnid, userName, action }) {
    if (!/^[0-9A-Fa-f]{32}$/.test(String(patUnid)) || !/^[0-9A-Fa-f]{32}$/.test(String(drUnid))) throw fail(400, "Missing patient or doctor reference.");
    return agent("patRefUNID=" + patUnid + " $$ drRefUNID=" + drUnid + " $$ userLN=" + String(userName || "").replace(/[$\r\n]/g, " ") + " $$ userAction=" + (action || "appointmentNotKept") + " $$ ", "calendarActions", "", 30000);
  }
  return { pass, popia, popiaKnown, popiaDone, base: () => baseOf(load()), calendarAction, top, parseTop, publicSettings, setSettings, clearSettings, search, test, parse, createPatient, schemes, autoSchemes, autoLookup, autoCreate, queue, parseQueue, parseMembers, webUrl, aid, parseAid, visit, parseVisit };
};
