// BDS Payroll (Berea Dental Studio): monthly payroll with SARS PAYE/UIF/SDL and payslips, plus leave on BCEA rules. Zero-dependency Node server.
// People, roles and passwords are JoolzApp Biz (JAB) accounts: JAB's data folder is mounted at JAB_DIR and accounts.js is the same file as src/jab/accounts.js (keep them equal).
// Admins run payroll, edit staff details and settings, and approve leave. Everyone else sees their own leave balances, asks for leave and opens their own finalised payslips.
"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, "data"));
const JAB_DIR = path.resolve(process.env.JAB_DIR || path.join(__dirname, "jab-data"));
const accounts = require("./accounts")({ dataDir: JAB_DIR });
const store = require("./store")({ dataDir: DATA_DIR, people: () => accounts.list() });
const L = require("./leave");
const shared = require("./shared")({ dataDir: DATA_DIR, db: store.load, save: store.persist, today: store.today });

const PORT = +process.env.PORT || 3937;
const VERSION = (() => { try { return JSON.parse(fs.readFileSync(path.join(__dirname, "package.json"), "utf8")).version; } catch { return ""; } })();
const PUBLIC_DIR = path.join(__dirname, "public");
// The running version, since when, the newest in the store and the history (public: the shared title version and update banner read it).
const versionInfo = require("./version")({ dataDir: DATA_DIR, version: VERSION, id: "joolay-bds-payroll" });
const MAX_BODY = 128 * 1024;

/* ---------- sessions (same contract as JAB and BDS Database; each app keeps its own cookie) ---------- */
function tokensOf(req) {
  const out = [], h = String(req.headers["x-gd-token"] || "");
  if (h) out.push(h);
  const m = String(req.headers.cookie || "").match(/(?:^|;\s*)pay_token=([^;]+)/);
  if (m && m[1] !== h) out.push(m[1]);
  return out;
}
function setSessionCookie(req, res, token, remember) {
  if (remember === undefined) remember = /(?:^|;\s*)pay_rem=1/.test(String(req.headers.cookie || ""));
  const secure = String(req.headers["x-forwarded-proto"] || "").includes("https") ? "; Secure" : "", age = remember ? `; Max-Age=${90 * 86400}` : "";
  res.setHeader("set-cookie", [`pay_token=${token}; Path=/; HttpOnly; SameSite=Lax${age}${secure}`, remember ? `pay_rem=1; Path=/; HttpOnly; SameSite=Lax${age}${secure}` : `pay_rem=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`]);
}
const clearSessionCookie = res => res.setHeader("set-cookie", ["pay_token=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0", "pay_rem=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0"]);
function currentUser(req) {
  for (const t of tokensOf(req)) { const v = accounts.verify(t); if (v) { req._session = v; accounts.touch(v.user.id); return v.user; } }
  return null;
}
const attempts = new Map();
function throttled(req, key, max, windowMs) {
  const ip = String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").split(",")[0].trim();
  const k = key + ":" + ip, now = Date.now();
  const a = (attempts.get(k) || []).filter(t => now - t < windowMs); a.push(now); attempts.set(k, a);
  if (attempts.size > 2000) attempts.clear();
  return a.length > max;
}
function readBody(req, max = MAX_BODY) {
  return new Promise((ok, bad) => {
    const chunks = []; let size = 0;
    req.on("data", c => { size += c.length; if (size > max) { bad(Object.assign(new Error("Too much data."), { status: 413 })); req.destroy(); } else chunks.push(c); });
    req.on("end", () => ok(Buffer.concat(chunks))); req.on("error", bad);
  });
}
const json = async (req, max) => { try { return JSON.parse((await readBody(req, max)).toString() || "{}"); } catch (e) { throw e.status ? e : Object.assign(new Error("Bad request."), { status: 400 }); } };
const send = (res, code, obj) => { res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(obj)); };
const sendErr = (res, e) => send(res, e.status || 500, { code: e.status === 401 || e.status === 423 ? "bad_login" : "error", message: e.status ? e.message : "Something went wrong.", left: e.left });

async function accountRoutes(req, res, p) {
  if (!p.startsWith("/api/account/")) return false;
  try {
    const body = req.method === "GET" ? {} : await json(req);
    const issue = (u, remember) => { const token = accounts.mint(u.id); setSessionCookie(req, res, token, remember); return token; };
    if (p === "/api/account/register") return send(res, 410, { code: "signup_moved", message: "Ask the practice admin to add you to JoolzApp Biz." }), true;
    if (p === "/api/account/login" && req.method === "POST") {
      if (body.quick && typeof body.quick === "object") {
        if (throttled(req, "quick", 40, 600e3)) return send(res, 429, { code: "slow_down", message: "Too many attempts. Try again in a few minutes." }), true;
        const u = accounts.qLogin(body.quick); send(res, 200, { token: issue(u, true), user: accounts.publicUser(u) }); return true;
      }
      if (throttled(req, "login", 10, 600e3)) return send(res, 429, { code: "slow_down", message: "Too many attempts. Try again in a few minutes." }), true;
      const u = accounts.login(String(body.email || ""), String(body.password || ""));
      send(res, 200, { token: issue(u, !!body.remember), user: accounts.publicUser(u) }); return true;
    }
    if (p === "/api/account/forgot" && req.method === "POST") {
      if (throttled(req, "forgot", 5, 3600e3)) return send(res, 429, { code: "slow_down", message: "Too many attempts. Try again later." }), true;
      send(res, 200, { ok: true, message: "Ask the practice admin to set a new password for you (JoolzApp Biz, Settings, Admin, People)." }); return true;
    }
    if (p === "/api/account/logout" && req.method === "POST") { clearSessionCookie(res); send(res, 200, { ok: true }); return true; }
    const u = currentUser(req);
    if (!u) return send(res, 401, { code: "signin_required", message: "Sign in to continue." }), true;
    if (p === "/api/account/me" && req.method === "GET") { setSessionCookie(req, res, accounts.mint(u.id)); send(res, 200, { user: { ...accounts.publicUser(u), portalUrl: "" } }); return true; }
    if (p === "/api/account/password" && req.method === "POST") {
      if (throttled(req, "pw", 10, 600e3)) return send(res, 429, { code: "slow_down", message: "Too many attempts. Try again in a few minutes." }), true;
      accounts.changeOwnPassword(u.id, String(body.current || ""), String(body.password || ""));
      send(res, 200, { ok: true, token: issue(u) }); return true;
    }
    if (p === "/api/account/quick/status" && req.method === "GET") return send(res, 200, accounts.qStatus(u)), true;
    if (p === "/api/account/quick" && req.method === "GET") return send(res, 200, { devices: accounts.qList(u) }), true;
    if (p === "/api/account/quick" && req.method === "POST") return send(res, 201, accounts.qSetup(u.id, { kind: String(body.kind || ""), code: String(body.code || ""), label: String(body.label || "This device") })), true;
    const m = /^\/api\/account\/quick\/([\w-]{22})$/.exec(p);
    if (m && req.method === "DELETE") return send(res, 200, accounts.qRemove(u.id, m[1])), true;
    send(res, 404, { code: "not_found" }); return true;
  } catch (e) {
    if (e && e.status) { sendErr(res, e); return true; }
    throw e;
  }
}

/* ---------- what the page needs ---------- */
const pub = st => st && ({ id: st.id, name: st.name, role: st.role, jobTitle: st.jobTitle, include: st.include, workDays: st.workDays, start: st.start });
function state(user) {
  const admin = user.role === "admin", s = store.settings(), t = store.today(), y = +t.slice(0, 4);
  const hol = [y, y + 1].flatMap(yy => [...L.holidays(yy)].map(([date, name]) => ({ date, name })));
  const me = store.staffOf(user.id), mine = store.leavesOf(user.id);
  const o = {
    me: { ...accounts.publicUser(user), staff: pub(me) }, admin, today: t, version: VERSION, types: L.TYPES, holidays: hol,
    policy: s.policy, bcea: L.BCEA, follow: { leader: s.follow.leader, staff: s.follow.staff },
    balances: store.balancesOf(user.id), leave: mine, payslips: store.payslips(user.id),
    loans: store.loansOf(user.id).map(l => ({ id: l.id, amount: l.amount, instalment: l.instalment, date: l.date, startPeriod: l.startPeriod, rate: l.rate, note: l.note, balance: l.balance, repaid: l.repaid, settled: l.settled, status: l.status })),
    thirteenth: { enabled: s.thirteenth.enabled }
  };
  if (admin) {
    o.settings = s; o.staff = store.allStaff(); o.leaveAll = store.all(); o.loansAll = store.allLoans(); o.reminders = store.reminders(); o.lapseAlerts = store.lapseAlerts(); o.shared = shared.summary(); o.officialRateNow = require("./tax").officialRate(t.slice(0, 7));
    o.balancesAll = Object.fromEntries(o.staff.map(x => [x.id, store.balancesOf(x.id)]));
  } else {
    // Others see who is away (names, dates and type only) so the calendar makes sense, never anyone's balances or pay.
    const names = Object.fromEntries(store.allStaff().map(x => [x.id, x.name]));
    o.away = store.all().filter(l => l.status === "approved" && l.to >= t && l.userId !== user.id).map(l => ({ id: l.id, name: names[l.userId] || "", from: l.from, to: l.to, half: l.half }));
  }
  return o;
}

/* ---------- a tile on the JoolzApp Biz dashboard (added once; the admin links its address there) ---------- */
function ensureJabTile() {
  const f = path.join(JAB_DIR, "jab.json");
  try {
    const c = JSON.parse(fs.readFileSync(f, "utf8"));
    if (!Array.isArray(c.apps) || c.apps.some(a => a && a.id === "payroll")) return;
    c.apps.push({ id: "payroll", name: "Payroll & Leave", desc: "Payslips, leave balances and leave requests", url: "", glyph: "wallet", c1: "#047857", c2: "#34d399", group: "", adminOnly: false });
    const t = f + "." + process.pid + ".tmp"; fs.writeFileSync(t, JSON.stringify(c, null, 2), { mode: 0o600 }); fs.renameSync(t, f);
  } catch { /* JAB not set up yet: try again next start */ }
}

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json", ".webmanifest": "application/manifest+json" };

const server = http.createServer(async (req, res) => {
  { const wh = res.writeHead;
    res.writeHead = function (...a) {
      const s = req._session;
      if (s && !res.headersSent && !res.getHeader("set-cookie") && Date.now() - s.iat > 3600e3) setSessionCookie(req, res, accounts.mint(s.user.id));
      return wh.apply(this, a);
    }; }
  try {
    const url = new URL(req.url, "http://x"), p = decodeURIComponent(url.pathname), m = req.method;
    if (p === "/healthz") { res.writeHead(200, { "content-type": "text/plain" }); return res.end("ok"); }
    if (p === "/api/version") return send(res, 200, versionInfo.info());
    const isPage = p === "/" || p === "/index.html" || p === "/payslip.html", isData = p.startsWith("/api/") && !p.startsWith("/api/account/") && p !== "/api/app-config";
    if (p === "/api/app-config") return send(res, 200, { accounts: true, signups: false, google: false, portalUrl: "", setup: false });
    if (await accountRoutes(req, res, p)) return;

    let user = null;
    if (isPage || isData) {
      user = currentUser(req);
      if (!user) {
        if (isPage) { res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }); return fs.createReadStream(path.join(PUBLIC_DIR, "gate.html")).pipe(res); }
        return send(res, 401, { code: "signin_required", message: "Sign in to continue." });
      }
    }
    if (isData) {
      try {
        const admin = user.role === "admin", need = () => { if (!admin) throw Object.assign(new Error("Only an admin can do that."), { status: 403 }); };
        if (p === "/api/state" && m === "GET") return send(res, 200, state(user));
        if (p === "/api/leave" && m === "POST") { const r = store.addLeave(user, await json(req)); return send(res, 201, { ...r, state: state(user) }); }
        let mm = /^\/api\/leave\/([a-f0-9]{16})\/(approve|decline|cancel)$/.exec(p);
        if (mm && m === "POST") {
          const b = await json(req);
          if (mm[2] === "cancel") { store.cancel(user, mm[1]); return send(res, 200, { state: state(user) }); }
          need(); const r = store.decide(user, mm[1], mm[2] === "approve", b.note); return send(res, 200, { ...r, state: state(user) });
        }
        mm = /^\/api\/staff\/([\w-]{1,40})$/.exec(p);
        if (mm && m === "PUT") { need(); store.setStaff(mm[1], await json(req)); return send(res, 200, { state: state(user) }); }
        if (p === "/api/settings" && m === "PUT") { need(); const s = store.setSettings(await json(req)); return send(res, 200, { warnings: s.warnings, state: state(user) }); }
        // Shared staff (another practice's employee; a fixed monthly contribution to that practice): supplier records only, never payroll.
        mm = /^\/api\/shared\/(practice|payment)$/.exec(p);
        if (mm && m === "POST") {
          need(); const b = await json(req);
          ({ practice: shared.setPractice, payment: o => shared.addPayment(o, user) })[mm[1]](b);
          return send(res, 200, { state: state(user) });
        }
        mm = /^\/api\/shared\/(practices|payments)\/([a-f0-9]{16})\/delete$/.exec(p);
        if (mm && m === "POST") { need(); shared.remove(mm[1], mm[2]); return send(res, 200, { state: state(user) }); }
        mm = /^\/api\/shared\/payments\/([a-f0-9]{16})\/receipt$/.exec(p);
        if (mm && m === "POST") { need(); shared.addReceipt(mm[1], await json(req)); return send(res, 200, { state: state(user) }); }
        if (p === "/api/shared/file" && m === "POST") { need(); const b = await json(req, 2.2e6); return send(res, 201, { file: shared.saveFile(b.dataUrl) }); }
        mm = /^\/api\/shared\/file\/([a-f0-9]{24}\.jpg)$/.exec(p);
        if (mm && m === "GET") { need(); const f = shared.filePath(mm[1]); if (!f || !fs.existsSync(f)) return send(res, 404, { message: "Not found" }); res.writeHead(200, { "content-type": "image/jpeg", "cache-control": "private, max-age=86400" }); return fs.createReadStream(f).pipe(res); }
        if (p === "/api/casual" && m === "POST") { need(); const c = store.addCasual(await json(req)); return send(res, 201, { id: c.id, state: state(user) }); }
        mm = /^\/api\/casual\/(x[a-f0-9]{16})$/.exec(p);
        if (mm && m === "POST") { need(); store.renameOrRemoveCasual(mm[1], await json(req)); return send(res, 200, { state: state(user) }); }
        if (p === "/api/loans" && m === "POST") { need(); store.addLoan(user, await json(req)); return send(res, 201, { state: state(user) }); }
        mm = /^\/api\/loans\/([a-f0-9]{16})$/.exec(p);
        if (mm && m === "POST") { need(); store.loanAction(user, mm[1], await json(req)); return send(res, 200, { state: state(user) }); }
        mm = /^\/api\/payroll\/(\d{4}-\d{2})\/thirteenth$/.exec(p);
        if (mm) {
          need();
          if (m === "GET") return send(res, 200, store.thirteenth(mm[1], { pct: url.searchParams.get("pct"), ...(url.searchParams.has("prorata") ? { prorata: url.searchParams.get("prorata") === "1" } : {}) }));
          if (m === "POST") { const b = await json(req); return send(res, 200, store.setThirteenth(mm[1], b.rows)); }
        }
        mm = /^\/api\/payroll\/(\d{4}-\d{2})(?:\/(inputs\/[\w-]{1,40}|finalise|reopen|sars))?$/.exec(p);
        if (mm) {
          need();
          if (!mm[2] && m === "GET") return send(res, 200, store.run(mm[1]));
          if (mm[2] && mm[2].startsWith("inputs/") && m === "PUT") return send(res, 200, store.setInputs(mm[1], mm[2].slice(7), await json(req)));
          if (mm[2] === "finalise" && m === "POST") return send(res, 200, store.finalise(user, mm[1]));
          if (mm[2] === "reopen" && m === "POST") return send(res, 200, store.reopen(mm[1]));
          if (mm[2] === "sars" && m === "POST") return send(res, 200, store.setSarsPaid(user, mm[1], await json(req)));
        }
        mm = /^\/api\/payslip\/(\d{4}-\d{2})\/([\w-]{1,40})$/.exec(p);
        if (mm && m === "GET") {   // your own, or anyone's for an admin; finalised months only
          if (mm[2] !== user.id) need();
          const s = store.payslip(mm[1], mm[2]); if (!s) return send(res, 404, { code: "not_found", message: "That payslip is not finalised yet." });
          return send(res, 200, s);
        }
        if (p === "/api/prefs" && m === "PUT") {   // the theme follows the person's JoolzApp Biz account
          const b = await json(req); if (["light", "dark", ""].includes(b.theme)) accounts.setPrefs(user.id, { ...(user.prefs || {}), theme: b.theme });
          return send(res, 200, { ok: true });
        }
        return send(res, 404, { code: "not_found", message: "Not found" });
      } catch (e) { if (e && e.status) return sendErr(res, e); throw e; }
    }

    let f = p === "/" ? "/index.html" : p;
    f = path.normalize(path.join(PUBLIC_DIR, f));
    if (!f.startsWith(PUBLIC_DIR) || !fs.existsSync(f) || fs.statSync(f).isDirectory() || path.basename(f) === "gate.html") { res.writeHead(404); return res.end("Not found"); }
    res.writeHead(200, { "content-type": TYPES[path.extname(f)] || "application/octet-stream", "cache-control": isPage ? "no-store" : "no-cache" });
    fs.createReadStream(f).pipe(res);
  } catch (e) {
    if (!(e && e.status)) console.error(e);
    if (!res.headersSent) send(res, e.status || 500, { code: "server_error", message: e.status ? e.message : "Something went wrong." }); else res.end();
  }
});
if (require.main === module) server.listen(PORT, () => { ensureJabTile(); console.log(`BDS Payroll running on http://0.0.0.0:${PORT}`); });
module.exports = { server, accounts, store };
