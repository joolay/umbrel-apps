// Neighbourly: a map of Windmill Road (Musgrave) and nearby streets, with neighbours who chose to share their details.
// Accounts live only in this app. Neighbour details are decrypted for a viewer only when rules.js allows it.
"use strict";
const http = require("http"), fs = require("fs"), path = require("path"), crypto = require("crypto");
const openStore = require("./store"), noticeFor = require("./notice"), R = require("./rules"), streets = require("./streets"), address = require("./address");
const services = require("./services");
const Geo = require("./public/geo");
const openOverlays = require("./overlays");
const SEED = require("./seed.json");   // Windmill Road outlines from eThekwini Municipality GIS

const PORT = +process.env.PORT || 3935;
const PUBLIC_DIR = path.join(__dirname, "public");
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
const store = openStore(DATA_DIR, process.env.APP_SEED);
const { db, save, seal, unseal, mac } = store;
const saved = openOverlays(DATA_DIR);

// The first account (the Street Admin) needs this: Umbrel shows it as the app's default password.
let SETUP_CODE = process.env.SETUP_CODE || "";
function setupCode() {   // never empty: without one from Umbrel, write one into the data folder
  if (!SETUP_CODE) {
    SETUP_CODE = crypto.randomBytes(9).toString("base64url");
    fs.writeFileSync(path.join(DATA_DIR, "setup-code.txt"), SETUP_CODE + "\n", { mode: 0o600 });
  }
  return SETUP_CODE;
}
if (!db.users.length) setupCode();
// The notice gives the responsible party's name and an email address only: drop a street address or phone saved earlier.
{
  const party = db.settings.party, master = db.users.find(x => x.master);
  const mail = (String(party.contact || "").match(/[^\s@,;:<>()]+@[^\s@,;:<>()]+\.[^\s@,;:<>()]+/) || [])[0] || (master ? unseal(master.sealed).email : "");
  if (master && ("address" in party || party.contact !== mail)) { db.settings.party = { name: party.name, contact: mail }; save(); }
}

/* ---------- two worlds: the real one (db), and a demo copy that real neighbours never see ---------- */
const demoOn = () => db.settings.demo !== false;   // on until the master switches it off
const emptyDemo = () => ({ users: [], reports: [], invites: [], streets: [], blocklist: [], prefills: [], bars: [], outages: [], offers: [], incidents: [] });
const streetsOf = w => (w === db ? db.settings.streets : w.streets);
const BOT = "demo.neighbour@watch.test", INVITE_TTL = 7 * 86400e3;

const fail = (status, message, code) => Object.assign(new Error(message), { status, code: code || "not_allowed" });
const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const scrypt = (secret, salt) => new Promise((ok, bad) => crypto.scrypt(String(secret), salt, 32, (e, k) => (e ? bad(e) : ok(k.toString("base64")))));
async function hashed(secret) { const salt = crypto.randomBytes(16).toString("base64"); return { salt, hash: await scrypt(secret, salt) }; }
const matches = async (secret, h) => same(await scrypt(secret, h.salt), h.hash);

/* ---------- sessions: a signed token in a request header (no cookies) ---------- */
const TTL = 30 * 86400e3;
const mint = u => { const body = `${u.id}.${u.tv}.${Date.now().toString(36)}`; return body + "." + mac("session:" + body); };
function userOf(req) {
  const p = String(req.headers["x-gd-token"] || "").split(".");
  if (p.length !== 4 || !same(p[3], mac("session:" + p.slice(0, 3).join(".")))) return null;
  let w = db, u = db.users.find(x => x.id === p[0]);
  if (!u && demoOn()) { w = db.demo; u = w.users.find(x => x.id === p[0] && !x.shadow); }
  return u && String(u.tv) === p[1] && parseInt(p[2], 36) + TTL > Date.now() ? { u, w } : null;
}
const attempts = new Map();
function throttle(key, max, windowMs) {
  const now = Date.now(), a = (attempts.get(key) || []).filter(t => now - t < windowMs);
  a.push(now); attempts.set(key, a);
  if (attempts.size > 5000) attempts.clear();
  if (a.length > max) throw fail(429, "Too many attempts. Try again in a few minutes.", "slow_down");
}
const ip = req => String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").split(",")[0].trim();

/* ---------- the map ---------- */
function mapData(w = db) {
  const s = w === db ? db.settings.streets : db.settings.streets.concat(w.streets), seen = new Set();
  return {
    parcels: SEED.parcels.concat(...s.map(x => x.parcels)).filter(p => !seen.has(p.id) && seen.add(p.id)),
    buildings: SEED.buildings.concat(...s.map(x => x.buildings)),
    roads: SEED.roads.concat(s.map(x => ({ name: x.name, lines: x.lines })))
  };
}
function context(w = db) {
  const cache = new Map(), streetCache = new Map(), map = mapData(w), parcels = new Map(map.parcels.map(p => [p.id, p]));
  const lots = new Map();
  return {
    version: noticeFor(db.settings).version, parcels,
    // the building a person says they are in, only while it stands on their property
    building: u => { if (!u.bld) return ""; if (!lots.has(u.pid)) lots.set(u.pid, Geo.buildingsOn(parcels.get(u.pid), map.buildings).map(Geo.buildingKey)); return lots.get(u.pid).includes(u.bld) ? u.bld : ""; },
    street: pid => { if (!streetCache.has(pid)) streetCache.set(pid, R.streetName(parcels.get(pid), map.roads)); return streetCache.get(pid); },
    open: u => { if (!cache.has(u.id)) cache.set(u.id, unseal(u.sealed)); return cache.get(u.id); }
  };
}
const addressOf = (pid, ctx) => (ctx.parcels.get(pid) || {}).address || (pid ? "Property without a number" : "");

function me(u, ctx) {
  const d = ctx.open(u);
  return { id: u.id, name: d.name, email: d.email, phone: d.phone || "", pid: u.pid || "", bld: ctx.building(u), kind: d.kind || "", tenure: d.tenure || "", unit: d.unit || "", use: d.use || "", since: d.since || "", until: d.until || "", status: u.status, admin: !!u.admin, master: !!u.master, street: ctx.street(u.pid), radius: R.radiusOf(u), shareAdmin: !!u.shareAdmin,
    agreed: R.agreed(u, ctx.version), mustChange: !!u.mustChange, movedOut: !!u.movedOut, prefs: u.prefs || {} };
}
// What the signed-in administrator may do to an account (the server checks the same list before acting).
function powers(u, t, ctx) {
  const manage = R.mayManage(u, t, ctx), blocked = t.status === "suspended";
  return {
    block: manage && !blocked, unblock: manage && blocked && (u.master || !t.blockedByMaster), remove: manage,
    "make-admin": t.status === "verified" && !t.admin && (u.master || (u.admin && R.active(u, ctx.version) && R.sameStreet(u, t, ctx))),
    "remove-admin": !!t.admin && !t.master && (u.id === t.id || !!u.master),
    "reset-password": !!u.master && u.id !== t.id,
    "confirm-unit": !!u.master && u.id !== t.id && t.status === "verified" && !!R.homeUnit(ctx.open(t)) && ctx.open(t).tenure === "owner" && t.unitOk !== R.homeUnit(ctx.open(t))
  };
}
const invitable = (u, ctx) => [...ctx.parcels.values()].filter(p => p.address && R.mayInvite(u, p.id, ctx)).map(p => ({ pid: p.id, address: p.address }))
  .sort((a, b) => a.address.localeCompare(b.address, undefined, { numeric: true }));
/* ---------- private notes: kept by whoever wrote them; what the person later enters sits on top ---------- */
const NOTE_FIELDS = ["name", "email", "phone", "since", "kind", "tenure"];
const noteStore = (u, w) => (u.master || w === db ? db.prefills : db.demo.prefills);
const phoneMac = phone => (R.phoneKey(phone) ? mac("phone:" + R.phoneKey(phone)) : "");
// Is this note about that person? Their email, or the same address with the same name or phone number.
// (One address can cover more than one plot on the map, so plots are compared by address too.)
function noteAbout(f, t, d, ctx) {
  if (f.link) return f.link === t.id;
  if (f.key && f.key === t.key) return true;
  const same = !!f.pid && (f.pid === t.pid || !!addressOf(f.pid, ctx) && addressOf(f.pid, ctx) === addressOf(t.pid, ctx));
  return same && (R.sameNameKey(unseal(f.sealed).name) === R.sameNameKey(d.name) || (!!f.phoneKey && f.phoneKey === phoneMac(d.phone)));
}
// Only the fields the person actually filled in replace what the note says.
const theirDetails = (t, d) => { const o = { pid: t.pid }; for (const k of NOTE_FIELDS) if (d[k]) o[k] = d[k]; return o; };
function takeUpdate(f, t, d) { f.link = t.id; f.theirs = seal(theirDetails(t, d)); delete f.ask; }
// The master's own notes follow a neighbour once that neighbour is confirmed.
function syncMasterNotes(t, w, ctx) {
  if (w !== db || t.status !== "verified" || t.master) return;
  const master = db.users.find(x => x.master), d = ctx.open(t);
  for (const f of db.prefills) if (master && f.by === master.id && noteAbout(f, t, d, ctx)) takeUpdate(f, t, d);
}
function noteView(f, u, w, ctx) {
  const merged = { ...unseal(f.sealed), pid: f.pid, ...(f.theirs ? unseal(f.theirs) : {}) };
  const out = { id: f.id, ...merged, address: addressOf(merged.pid, ctx), updated: !!f.theirs };
  const asker = f.ask && w.users.find(t => t.id === f.ask && t.status === "verified");
  if (asker) { const o = theirDetails(asker, ctx.open(asker)); out.request = { ...o, address: addressOf(o.pid, ctx) }; }
  return out;
}
// Someone left: what they entered goes from other people's notes. Their own notes go too.
function forgetInNotes(t, w, everything) {
  const d = unseal(t.sealed), list = w === db ? db.prefills : db.demo.prefills;
  let keep = list.filter(f => f.by !== t.id && !(everything && noteAbout(f, t, d, context(w))));
  for (const f of keep) { if (f.link === t.id) { f.link = ""; f.theirs = ""; } if (f.ask === t.id) delete f.ask; }
  if (w === db) db.prefills = keep; else db.demo.prefills = keep;
}

/* ---------- blocklist cross-check ---------- */
// Which entries share this person's name or phone number (the email itself is refused outright at registration).
function blockHits(w, d, u) {
  const ids = [], fields = new Set(), name = R.sameNameKey(d.name), phone = R.phoneKey(d.phone);
  for (const b of w === db ? db.blocklist : db.blocklist.concat(w.blocklist)) {
    if (u && (b.key === u.key || (u.cleared || []).includes(b.id))) continue;
    const x = unseal(b.sealed);
    const hit = [name && name === R.sameNameKey(x.name) ? "name" : "", phone && phone === R.phoneKey(x.phone) ? "phone" : ""].filter(Boolean);
    if (hit.length) { ids.push(b.id); hit.forEach(h => fields.add(h)); }
  }
  return { ids, fields: [...fields] };
}
// A match does not block anyone by itself (names are shared): the account waits for the master to decide.
function holdIfListed(u, w, d) {
  if (u.master || u.status === "suspended") return;
  const hits = blockHits(w, d, u);
  if (!hits.ids.length) return;
  u.hold = { ids: [...new Set([...(u.hold ? u.hold.ids : []), ...hits.ids])], fields: [...new Set([...(u.hold ? u.hold.fields : []), ...hits.fields])] };
  u.status = "pending"; u.verifiedBy = ""; u.admin = false;
}
/* ---------- owners and their household: remove from the house, or block from registering there again ---------- */
const barsIn = w => (w === db ? db.bars || [] : (db.bars || []).concat(w.bars || []));
const barred = (w, pid, unit, key, phone, ctx) => barsIn(w).some(b => R.sameHouse(b.pid, pid, ctx) && (!b.unit || b.unit === unit) && (b.key === key || !!b.phoneKey && b.phoneKey === phoneMac(phone)));
const NOT_HERE = () => fail(400, "You can't register at this address. For help contact " + db.settings.party.name + ": " + db.settings.party.contact + ".", "barred");
// Off the address: the account stays, but needs a home (and a neighbour's confirmation) again.
function moveOut(t, w) {
  unlink(t, w); dropOffers(t, w); delete t.noEvict; delete t.unitOk;
  Object.assign(t, { pid: "", status: t.status === "suspended" ? "suspended" : "pending", verifiedBy: "", admin: false, armed: "", movedOut: true });
  delete t.alert;
  w.invites = w.invites.filter(i => i.by !== t.id);
}
function household(u, w, ctx, out) {
  const unit = R.homeUnit(ctx.open(u)), owner = R.ownsHouse(u, u.pid, ctx, unit);
  ownership(u, w, ctx, out, owner);
  if (owner) out.household = w.users.filter(t => R.mayEvict(u, t, ctx)).map(t => { const d = ctx.open(t); return { id: t.id, name: d.name, tenure: d.tenure, status: t.status }; });
  const bars = (w.bars || []).filter(b => u.master || owner && R.sameHouse(b.pid, u.pid, ctx) && (b.unit || "") === unit);
  if (bars.length) out.houseBars = bars.map(b => ({ id: b.id, at: b.at, name: unseal(b.sealed).name, address: addressOf(b.pid, ctx) }));
}

/* ---------- owners: link a spouse as joint owner, or hand the ownership over. Nothing changes until the other person accepts. ---------- */
const OFFER_MS = 14 * 86400e3;
const offersIn = w => (w.offers || []).filter(o => o.until > Date.now());
const dropOffers = (t, w) => { w.offers = offersIn(w).filter(o => o.from !== t.id && o.to !== t.id); };
// Ends a spouse link and leaves both as they are.
function unlink(t, w) {
  const other = t.spouse && w.users.find(x => x.id === t.spouse);
  for (const x of [t, other]) if (x) { delete x.spouse; delete x.coOwnerOf; delete x.prevTenure; }
}
const setDetails = (t, ctx, change) => { const d = { ...ctx.open(t), ...change }; t.sealed = seal(d); Object.assign(ctx.open(t), change); };
function offerValid(o, from, to, ctx) {
  return !!from && !!to && R.mayOffer(from, to, ctx) && (o.type !== "spouse" || !from.spouse && !to.spouse);
}
function ownership(u, w, ctx, out, owner) {
  const named = id => { const t = w.users.find(x => x.id === id); return t ? ctx.open(t).name : ""; };
  const view = o => ({ id: o.id, type: o.type, after: o.after || "" });
  const mine = ctx.open(u), spouse = u.spouse && w.users.find(x => x.id === u.spouse);
  const o = {
    owner,
    spouse: spouse ? { name: ctx.open(spouse).name } : null,
    needsUnit: mine.tenure === "owner" && !!R.homeUnit(mine) && !owner && !u.master && u.unitOk !== R.homeUnit(mine),
    candidates: owner && !u.coOwnerOf ? w.users.filter(t => R.mayOffer(u, t, ctx)).map(t => ({ id: t.id, name: ctx.open(t).name, spouse: !u.spouse && !t.spouse })) : [],
    sent: offersIn(w).filter(x => x.from === u.id).map(x => ({ ...view(x), name: named(x.to) })),
    received: offersIn(w).filter(x => x.to === u.id && offerValid(x, w.users.find(t => t.id === x.from), u, ctx)).map(x => ({ ...view(x), name: named(x.from), address: addressOf(u.pid, ctx) }))
  };
  if (o.owner || o.spouse || o.needsUnit || o.sent.length || o.received.length) out.ownership = o;
}
function ownershipAct(u, w, ctx, body) {
  const action = String(body.action);
  if (action === "unlink") {
    const other = u.spouse && w.users.find(x => x.id === u.spouse);
    if (!other) throw fail(404, "You have no linked spouse.");
    // Whoever became an owner through the link goes back to what they were; they can't then be removed or blocked from the house by the other.
    const added = u.coOwnerOf ? u : other, was = added.prevTenure || "tenant";
    unlink(u, w);
    if (was !== "owner") { setDetails(added, ctx, { tenure: was, use: "" }); added.noEvict = true; }
    return;
  }
  if (action === "offer") {
    const to = w.users.find(x => x.id === body.to), type = body.type === "spouse" ? "spouse" : body.type === "transfer" ? "transfer" : "";
    if (!type || !to || !offerValid({ type }, u, to, ctx)) throw fail(403, "Only a verified owner can offer that, to someone registered at the same house or unit.");
    if (type === "transfer" && !["leave", "tenant"].includes(body.after)) throw fail(400, "Say whether you are leaving or staying as a tenant.", "missing");
    w.offers = offersIn(w).filter(o => !(o.from === u.id && o.type === type));
    w.offers.push({ id: crypto.randomBytes(9).toString("base64url"), type, from: u.id, to: to.id, after: type === "transfer" ? body.after : "", until: Date.now() + OFFER_MS });
    return;
  }
  const o = offersIn(w).find(x => x.id === body.id);
  if (!o || !(action === "cancel" ? o.from === u.id : o.to === u.id) || !["cancel", "accept", "decline"].includes(action)) throw fail(404, "That offer is no longer open.");
  w.offers = offersIn(w).filter(x => x !== o);
  if (action !== "accept") return;
  const from = w.users.find(x => x.id === o.from);
  if (!offerValid(o, from, u, ctx)) throw fail(400, "That offer no longer applies.", "stale");
  const was = ctx.open(u).tenure, unit = R.homeUnit(ctx.open(u));
  if (u.status !== "verified") Object.assign(u, { status: "verified", verifiedBy: from.id, verifiedAt: new Date().toISOString() });
  if (unit) u.unitOk = unit;
  delete u.noEvict;
  if (o.type === "spouse") {
    setDetails(u, ctx, { tenure: "owner", use: ctx.open(from).use || "" });
    Object.assign(u, { spouse: from.id, coOwnerOf: from.id, prevTenure: was });
    from.spouse = u.id;
    return;
  }
  // Transfer: the old owner, and a spouse who owns only through them, stop being owners.
  const partner = from.spouse && w.users.find(x => x.id === from.spouse), going = [from];
  if (partner && partner.coOwnerOf === from.id && partner.prevTenure !== "owner") going.push(partner);
  unlink(from, w);
  if (u.spouse) unlink(u, w);
  setDetails(u, ctx, { tenure: "owner" });
  for (const x of going) {
    if (o.after === "tenant") setDetails(x, ctx, { tenure: "tenant", use: "" });
    else if (x.master) { x.pid = ""; delete x.unitOk; }
    else moveOut(x, w);
    dropOffers(x, w);
  }
}

/* ---------- armed response: a private number, released only on a report, which is logged and raises an alert ---------- */
const ALERT_MS = 3600e3, LOG_MS = 90 * 86400e3;
// A number counts while its owner still lives there, verified and having agreed to the current notice.
const hasNumber = (t, ctx) => !!t.armed && R.active(t, ctx.version) && !ctx.open(t).until;
const recentLog = t => (t.armedLog || []).filter(x => Date.parse(x.at) > Date.now() - LOG_MS).slice(-50);
// Who raised each live alert, once per report however many residents hold a number there.
function alertReports(live) {
  const seen = new Map();
  for (const t of live) for (const x of t.alert.by || []) seen.set(t.pid + x.at + x.sealed, { pid: t.pid, at: x.at, ...unseal(x.sealed) });
  return [...seen.values()];
}
function alertState(u, w, ctx) {
  const sees = u.master || R.active(u, ctx.version), live = w.users.filter(t => t.alert && t.alert.until > Date.now() && t.alert.pid === t.pid && t.armed);
  return {
    incidents: sees ? incidentList(u, w) : [],
    outages: sees ? liveOutages(w).map(o => ({ pid: o.pid, type: o.type, since: o.at, until: o.until, ...(o.sealed ? unseal(o.sealed) : {}) })) : [],
    alerts: sees ? [...new Set(live.map(t => t.pid))] : [],
    alertBy: sees ? alertReports(live) : [],
    armedAt: sees ? [...new Set(w.users.filter(t => t.id !== u.id && t.pid !== u.pid && hasNumber(t, ctx)).map(t => t.pid))] : [],
    mine: { armed: u.armed ? unseal(u.armed) : "", alertUntil: live.includes(u) ? u.alert.until : 0, armedLog: recentLog(u).map(x => ({ at: x.at, ...unseal(x.sealed) })).reverse() }
  };
}
/* ---------- water and power outages: marked on a property by someone there, gone after 6 hours or when reset ---------- */
const OUTAGE_MS = 6 * 3600e3, OUTAGES = ["water", "power", "internet"];
const liveOutages = w => (w.outages || []).filter(o => o.until > Date.now());
/* ---------- quick incident reports: type, place and time, seen by verified neighbours with the reporter's name ---------- */
const INCIDENTS = ["breakin", "theft", "suspicious", "fire", "medical", "crash", "hazard", "other"];
const SHOWN_MS = 7 * 86400e3;   // listed for 7 days, kept as long as the armed response log
const keptIncidents = w => (w.incidents || []).filter(i => Date.parse(i.at) > Date.now() - LOG_MS);
const incidentList = (u, w) => keptIncidents(w).filter(i => Date.parse(i.at) > Date.now() - SHOWN_MS)
  .sort((a, b) => b.at.localeCompare(a.at)).slice(0, 200)
  .map(i => ({ id: i.id, type: i.type, pid: i.pid, at: i.at, mine: i.by === u.id || !!u.master, ...unseal(i.sealed) }));
function demoPanel(ctx) {
  const bot = db.demo.users.find(x => x.bot), open = db.reports.filter(r => r.state === "open").length;
  return { on: demoOn(), waiting: db.users.filter(x => x.status === "pending").length, reports: open,
    neighbour: demoOn() && bot ? { name: ctx.open(bot).name, email: ctx.open(bot).email, password: unseal(db.demo.secret), address: addressOf(bot.pid, ctx) } : null };
}
function state(u, w) {
  const ctx = context(w), n = noticeFor(db.settings), mine = me(u, ctx);
  const out = { me: mine, notice: n };
  if (u.master) { out.demo = demoPanel(ctx); }
  else if (w !== db) out.demoUser = true;
  if (!mine.agreed) return out;   // nothing else until the current notice is accepted
  out.map = mapData(w);
  { const a = alertState(u, w, ctx); out.incidents = a.incidents; out.outages = a.outages; out.alertBy = a.alertBy; out.alerts = a.alerts; out.armedAt = a.armedAt; Object.assign(mine, a.mine); }
  out.invitable = invitable(u, ctx);
  out.contacts = db.settings.contacts || [];
  if (u.master) out.esp = { token: !!db.settings.esp?.token, schedule: db.settings.esp?.schedule || null, area: db.settings.esp?.area || null };
  household(u, w, ctx, out);
  out.invites = w.invites.filter(i => i.by === u.id && i.expires > Date.now()).map(i => ({ id: i.id, address: addressOf(i.pid, ctx), expires: new Date(i.expires + 2 * 3600e3).toISOString().slice(0, 10) }));
  if (R.active(u, ctx.version) || u.master) out.prefills = noteStore(u, w).filter(f => f.by === u.id).map(f => noteView(f, u, w, ctx));
  out.neighbours = [];
  for (const t of w.users) {
    const level = t.id === u.id ? "" : R.sees(u, t, ctx);
    if (!level) continue;
    const d = ctx.open(t);
    out.neighbours.push({ id: t.id, pid: t.pid, bld: ctx.building(t), address: addressOf(t.pid, ctx), name: d.name, kind: d.kind || "", tenure: d.tenure || "", unit: d.unit || "", use: d.use || "", since: d.since, until: d.until || "", ...(level === "full" ? { phone: d.phone || "", email: d.email } : {}) });
  }
  out.admins = w.users.filter(t => t.admin).map(t => ({ id: t.id, name: ctx.open(t).name, master: !!t.master }));
  out.pending = w.users.filter(t => R.mayVerify(u, t, ctx)).map(t => { const d = ctx.open(t); return { id: t.id, name: d.name, address: addressOf(t.pid, ctx), since: d.since, kind: d.kind || "", tenure: d.tenure || "", unit: d.unit || "", use: d.use || "", ...(u.master && t.hold ? { hold: t.hold.fields } : {}) }; });
  if (u.master) out.blocklist = w.blocklist.map(b => ({ id: b.id, at: b.at, ...unseal(b.sealed) }));
  if (u.status === "suspended") out.contact = db.settings.party.contact;
  if (u.admin) {
    const nameOf = id => { const t = w.users.find(x => x.id === id); return t ? ctx.open(t).name : "(account removed)"; };
    out.admin = {
      settings: { party: u.master ? db.settings.party : null, streets: streetsOf(w).map(s => ({ name: s.name, count: s.parcels.length })) },
      users: w.users.map(t => {
        const d = ctx.open(t), full = R.adminReads(u, t, ctx);
        return { id: t.id, name: d.name, address: addressOf(t.pid, ctx), status: t.status, admin: !!t.admin, master: !!t.master, can: powers(u, t, ctx), agreed: R.agreed(t, ctx.version), verifiedBy: t.verifiedBy ? nameOf(t.verifiedBy) : "",
          held: !!t.hold, ...(u.master ? { matches: blockHits(w, d, t).fields } : {}),
          ...(full ? { email: d.email, unit: d.unit || "", kind: d.kind || "", tenure: d.tenure || "", use: d.use || "", phone: d.phone || "", since: d.since || "", until: d.until || "" } : {}), ...(u.master ? { radius: R.radiusOf(t), shareAdmin: !!t.shareAdmin } : {}) };
      }),
      reports: w.reports.filter(r => R.readsReport(u, r)).map(r => { const x = unseal(r.sealed); return { id: r.id, at: r.at, state: r.state, kind: r.kind, from: nameOf(r.by), about: x.about, address: addressOf(r.pid, ctx), text: x.text }; })
    };
  }
  return out;
}
// The blocklist outlives the account, so a blocked person cannot delete it and register again with the same address.
function listBlock(w, t, by, ctx) {
  const d = ctx.open(t);
  w.blocklist = w.blocklist.filter(b => b.key !== t.key);
  w.blocklist.push({ id: crypto.randomBytes(9).toString("base64url"), key: t.key, at: new Date().toISOString(), by: by.id, sealed: seal({ name: d.name, email: d.email, phone: d.phone || "", address: addressOf(t.pid, ctx), by: ctx.open(by).name }) });
}
// Deleting your own account erases everything about you; removal by an administrator keeps abuse reports.
function removeUser(t, own, w, everything) {
  if (w === db && t.master && db.users.length > 1) throw fail(400, "Remove the other accounts first, then you can delete yours.", "master");
  forgetInNotes(t, w, everything);
  unlink(t, w); dropOffers(t, w);   // a spouse left behind stays an owner
  w.users.splice(w.users.indexOf(t), 1);
  if (w.outages) w.outages = w.outages.filter(o => o.by !== t.id);
  if (w.incidents) w.incidents = w.incidents.filter(i => i.by !== t.id);
  w.reports = w.reports.filter(r => own ? r.by !== t.id && r.target !== t.id : r.kind === "abuse" || r.target !== t.id);
  w.invites = w.invites.filter(i => i.by !== t.id);
  for (const x of w.users) if (x.verifiedBy === t.id) x.verifiedBy = "";
  found.delete(t.id);
  if (!db.users.length) { db.reports = []; db.invites = []; db.prefills = []; db.blocklist = []; db.bars = []; db.outages = []; db.demo = emptyDemo(); delete db.settings.demo; db.settings.party = { name: "", contact: "" }; }
}
const found = new Map();   // street searches waiting for the Street Admin to confirm

/* ---------- invitations: a one-time link from a neighbour, for one property near them ---------- */
function findInvite(code) {
  const key = mac("invite:" + String(code || ""));
  for (const w of demoOn() ? [db, db.demo] : [db]) {
    const i = w.invites.find(x => x.key === key && x.expires > Date.now()), by = i && w.users.find(x => x.id === i.by);
    if (!by || by.status !== "verified") continue;
    const ctx = context(w);
    if (R.mayInvite(by, i.pid, ctx)) return { invite: i, by, w, ctx };
  }
  throw fail(400, "That invitation has expired or was already used. Ask your neighbour for a new one.", "bad_invite");
}

/* ---------- the demo world: the master's stand-in and one demo neighbour ---------- */
function stand(account) {
  let s = db.demo.users.find(x => x.shadow);
  if (!s || s.id !== account.id) {
    db.demo = emptyDemo();
    s = { id: account.id, shadow: true, key: "", tv: account.tv, admin: true, master: true, status: "verified", pid: account.pid, radius: account.radius, shareAdmin: account.shareAdmin, createdAt: account.createdAt, sealed: account.sealed, devices: [] };
    db.demo.users.push(s);
  }
  s.consent = account.consent; s.prefs = account.prefs; s.mustChange = account.mustChange;
  return s;
}
// The property closest to `pid` (or one on Windmill Road when there is none yet).
function nextDoor(pid, ctx) {
  const all = [...ctx.parcels.values()].filter(p => p.address && p.id !== pid), home = ctx.parcels.get(pid);
  if (!home) return (all.find(p => /Windmill Road$/.test(p.address)) || all[0] || {}).id || "";
  let best = "", d = Infinity;
  for (const p of all) { const g = R.gap(p.ring, home.ring); if (g < d) { d = g; best = p.id; } }
  return best;
}
// The demo neighbour stays next door to the master, until someone signed in as them changes their own details.
function follow(s, ctx) {
  const bot = db.demo.users.find(x => x.bot && x.auto);
  if (bot && s.pid && bot.near !== s.pid) { bot.pid = nextDoor(s.pid, ctx); bot.near = s.pid; save(); }
}
async function seedDemo(account) {
  const s = stand(account);
  if (db.demo.seeded) {   // the demo neighbour has "read" whatever the notice says now
    const bot = db.demo.users.find(x => x.bot), version = noticeFor(db.settings).version;
    if (bot && bot.armed === undefined) { bot.armed = seal("000 000 0000"); save(); }
    if (bot && bot.consent.version !== version) { bot.consent = { version, at: new Date().toISOString() }; save(); }
    follow(s, context(db.demo));
    return s;
  }
  db.demo.seeded = true;
  const password = crypto.randomBytes(9).toString("base64url"), pass = await hashed(password), ctx = context(db.demo), now = new Date().toISOString();
  db.demo.secret = seal(password);
  db.demo.users.push({ id: crypto.randomBytes(9).toString("base64url"), bot: true, auto: true, key: mac("email:" + BOT), pass, tv: 1, admin: false, master: false, radius: R.DEFAULT_RADIUS, shareAdmin: false, status: "verified", pid: nextDoor(s.pid, ctx), near: s.pid, createdAt: now,
    consent: { version: ctx.version, at: now }, sealed: seal({ name: "Demo Neighbour", email: BOT, phone: "000 000 0000", kind: "house", tenure: "owner", since: "2020-01-01", until: "" }), devices: [], prefs: {}, verifiedBy: account.id, armed: seal("000 000 0000") });
  save();
  return s;
}

/* ---------- API ---------- */
async function register(req, body) {
  throttle("register:" + ip(req), 8, 3600e3);
  throttle("register-all", 60, 3600e3);
  const first = !db.users.length;
  if (first) {
    if (!same(String(body.setupCode || "").trim(), setupCode())) throw fail(400, "That setup code is not right.", "bad_code");
    const party = { name: R.str(body.party && body.party.name, 80), contact: R.email(body.party && body.party.contact) };
    if (!party.name || !party.contact) throw fail(400, "Give the Street Admin's name and a contact email address for the POPIA notice.", "missing");
    db.settings.party = party;
    if (!body.noticeVersion) return { review: noticeFor(db.settings) };   // show the admin their own notice before creating the account
  }
  if (body.noticeVersion !== noticeFor(db.settings).version || body.agree !== true) throw fail(400, "Read and accept the privacy notice first.", "no_consent");
  if (body.adult !== true) throw fail(400, "Only people 18 or older can have an account.", "no_consent");
  const name = R.str(body.name, 80), email = R.email(body.email), password = String(body.password || "");
  if (!name || !email) throw fail(400, "Give your name and a valid email address.", "missing");
  if (password.length < 8 || password.length > 200) throw fail(400, "Use a password of at least 8 characters.", "weak");
  const kind = R.KINDS.includes(body.kind) ? body.kind : "", tenure = R.TENURES.includes(body.tenure) ? body.tenure : "", since = R.date(body.since);
  if (!kind || !tenure || !since) throw fail(400, "Give your dwelling type, resident type and the date you moved in.", "missing");
  if (since > R.today()) throw fail(400, "The date you moved in can't be in the future.", "bad_date");
  const phone = R.phone(body.phone);
  if (!phone) throw fail(400, "Give your phone number.", "missing");
  const unit = kind === "apartment" ? R.str(body.unit, 20) : "";
  if (kind === "apartment" && !R.unitKey(unit)) throw fail(400, "Give your unit or flat number.", "missing");
  const pass = await hashed(password), key = mac("email:" + email);
  // Looked up after the slow hash, so one invitation cannot be used twice at the same moment.
  const inv = !first && body.invite ? findInvite(body.invite) : null, w = inv ? inv.w : db;
  if (db.users.some(u => u.key === key) || w.users.some(u => u.key === key) || db.blocklist.concat(w.blocklist).some(b => b.key === key))
    throw fail(400, "Couldn't create the account. If you already have one, sign in. To ask for help or report abuse, contact " + db.settings.party.name + ": " + db.settings.party.contact + ".", "taken");
  if (w.users.length >= 2000) throw fail(400, "This app is full.", "full");
  // Everyone registers the property where they live: named by the invitation, or chosen at sign-up.
  const pid = inv ? inv.invite.pid : context(w).parcels.has(body.pid) ? body.pid : "";
  if (!pid) throw fail(400, "Choose the address where you live.", "missing");
  if (barred(w, pid, R.unitKey(unit), key, phone, context(w))) throw NOT_HERE();
  const now = new Date().toISOString();
  const u = { id: crypto.randomBytes(9).toString("base64url"), key, pass, tv: 1, admin: first, master: first, radius: R.DEFAULT_RADIUS, shareAdmin: false, status: first ? "verified" : "pending", pid, createdAt: now,
    consent: { version: body.noticeVersion, at: now }, sealed: seal({ name, email, phone, kind, unit, tenure, use: R.useOf(tenure, body.use), since, until: "" }), devices: [], prefs: {} };
  if (inv) {
    Object.assign(u, { status: "verified", verifiedBy: inv.by.id, verifiedAt: now, invited: true });
    w.invites.splice(w.invites.indexOf(inv.invite), 1);
  }
  holdIfListed(u, w, { name, phone });
  w.users.push(u); if (inv) syncMasterNotes(u, w, context(w)); save();
  if (first) { try { fs.unlinkSync(path.join(DATA_DIR, "setup-code.txt")); } catch { /* none */ } }
  return { token: mint(u) };
}
async function login(req, body) {
  throttle("login:" + ip(req), 30, 600e3);
  throttle("login-all", 600, 600e3);
  if (body.quick) {
    const q = body.quick, u = db.users.concat(demoOn() ? db.demo.users : []).find(x => x.devices.some(d => d.id === q.deviceId)), d = u && u.devices.find(x => x.id === q.deviceId);
    if (!d || !same(mac("device:" + q.deviceSecret), d.secret)) throw fail(401, "That did not work on this device.", "bad_login");
    d.fails++; save();   // counted before the slow check, so parallel guesses cannot slip through
    if (d.fails > 5 || !(await matches(q.code, d.code))) {
      if (d.fails >= 5) { u.devices = u.devices.filter(x => x !== d); save(); throw fail(423, "Too many tries. Sign in with your password.", "locked"); }
      throw fail(401, "Wrong code. " + (5 - d.fails) + " tries left.", "bad_login");
    }
    d.fails = 0; save();
    return { token: mint(u), user: { id: u.id } };
  }
  const key = mac("email:" + R.email(body.email));
  throttle("login-account:" + key, 10, 900e3);
  const u = db.users.find(x => x.key === key) || (demoOn() ? db.demo.users.find(x => x.key === key) : undefined);
  const ok = u ? await matches(body.password, u.pass) : (await hashed(body.password), false);
  if (!ok) throw fail(400, "That email and password don't match.", "bad_login");
  return { token: mint(u), user: { id: u.id } };
}

async function api(req, p, body, session) {
  const method = req.method, route = method + " " + p;
  if (route === "GET /api/public") return { first: !db.users.length, contact: db.users.length ? db.settings.party.contact : "", notice: db.users.length ? noticeFor(db.settings) : null };
  if (route === "POST /api/register") return register(req, body);
  if (route === "POST /api/account/login") return login(req, body);
  if (route === "POST /api/invite/check") {
    throttle("invite:" + ip(req), 30, 600e3);
    const i = findInvite(body.code);
    return { from: i.ctx.open(i.by).name, address: addressOf(i.invite.pid, i.ctx), notice: noticeFor(db.settings), demo: i.w !== db };
  }
  // Used by the sign-up steps too, so no account is needed.
  if (route === "POST /api/address/search") {
    throttle("address:" + (session ? session.u.id : ip(req)), 120, 600e3);
    const w = !session ? db : demoOn() && session.u.master ? db.demo : session.w;
    return address.search(body.q, body.osm === true, context(w).parcels);
  }
  if (route === "POST /api/address/locate") {
    throttle("address:" + (session ? session.u.id : ip(req)), 120, 600e3);
    const w = !session ? db : demoOn() && session.u.master ? db.demo : session.w;
    return address.locate(body.lat, body.lon, context(w).parcels);
  }
  if (!session) throw fail(401, "Sign in to continue.", "signin_required");
  // `account` is who signed in; `u` in world `w` is what they act on. In demo mode the master acts on a stand-in.
  const account = session.u;
  let w = session.w, u = account;
  if (account.master && w === db && demoOn()) { u = await seedDemo(account); w = db.demo; }
  const ctx = context(w);

  if (route === "GET /api/state") return state(u, w);
  if (route === "POST /api/consent") {
    if (body.agree !== true || body.noticeVersion !== ctx.version) throw fail(400, "Read and accept the privacy notice first.", "no_consent");
    account.consent = u.consent = { version: ctx.version, at: new Date().toISOString() }; save(); return state(u, w);
  }
  // Rights that never depend on having agreed to the current notice. They act on the account itself, never on a demo stand-in.
  const own = session.w, mineCtx = context(own);
  if (route === "GET /api/export") return { account: me(account, mineCtx), address: addressOf(account.pid, mineCtx), consent: account.consent, createdAt: account.createdAt, privateNotes: noteStore(account, own).filter(f => f.by === account.id).map(f => noteView(f, account, own, mineCtx)), armedResponseNumber: account.armed ? unseal(account.armed) : "", blockedFromAddresses: (own.bars || []).filter(b => b.key === account.key).map(b => ({ address: addressOf(b.pid, mineCtx), at: b.at })), askedForIt: recentLog(account).map(x => ({ at: x.at, ...unseal(x.sealed) })), incidentsReported: (own.incidents || []).filter(i => i.by === account.id).map(i => ({ at: i.at, type: i.type, ...unseal(i.sealed) })), reportsSent: own.reports.filter(r => r.by === account.id).map(r => ({ at: r.at, kind: r.kind, ...unseal(r.sealed) })) };
  if (route === "DELETE /api/account") {
    if (!(await matches(body.password, account.pass))) throw fail(400, "That password is not right.", "bad_login");
    removeUser(account, true, own, body.eraseNotes === true); save(); return { ok: true };
  }
  if (route === "PUT /api/account/password") {
    if (!(await matches(body.current, account.pass))) throw fail(400, "Your current password is not right.", "bad_login");
    if (String(body.password || "").length < 8) throw fail(400, "Use a password of at least 8 characters.", "weak");
    account.pass = await hashed(body.password); account.tv++; account.devices = []; account.mustChange = false; save(); return { token: mint(account) };
  }
  if (route === "GET /api/account/quick/status") return { available: true, kind: null };
  if (route === "POST /api/account/quick") {
    const kind = String(body.kind || ""), code = String(body.code || "");
    if (!(kind === "pin4" && /^\d{4}$/.test(code) || kind === "pin6" && /^\d{6}$/.test(code) || kind === "pattern" && /^p:[0-8]{4,9}$/.test(code))) throw fail(400, "Choose a PIN or a pattern of 4 or more dots.", "weak");
    const deviceId = crypto.randomBytes(16).toString("base64url"), deviceSecret = crypto.randomBytes(24).toString("base64url");
    account.devices = account.devices.slice(-9).concat({ id: deviceId, secret: mac("device:" + deviceSecret), code: await hashed(code), kind, fails: 0 }); save();
    return { deviceId, deviceSecret, kind };
  }
  const dev = /^\/api\/account\/quick\/([\w-]{22})$/.exec(p);
  if (dev && method === "DELETE") { account.devices = account.devices.filter(d => d.id !== dev[1]); save(); return { ok: true }; }
  if (route === "PUT /api/prefs") {
    if (["light", "dark", ""].includes(body.theme)) account.prefs.theme = body.theme;
    if (["council", "satellite"].includes(body.map)) account.prefs.map = body.map;
    if (Array.isArray(body.hide)) account.prefs.hide = ["parcels", "houses", "around", "labels", "people", "reach", "outages", "incidents", "scale"].filter(k => body.hide.includes(k));
    if (Array.isArray(body.over)) account.prefs.over = [...new Set(body.over.filter(k => typeof k === "string" && /^[a-z]{2,12}$/.test(k)))].slice(0, 40);
    save(); return { ok: true };
  }

  if (!R.agreed(u, ctx.version)) throw fail(403, "Read and accept the privacy notice first.", "no_consent");

  if (account.master && route === "PUT /api/demo") {
    db.settings.demo = body.on === true; found.delete(account.id);
    if (!demoOn()) { save(); return state(account, db); }
    const s = await seedDemo(account);
    if (account.pid) { Object.assign(s, { pid: account.pid, sealed: account.sealed, radius: account.radius, shareAdmin: account.shareAdmin }); follow(s, context(db.demo)); }
    save(); return state(s, db.demo);
  }
  if (account.master && (route === "POST /api/demo/reset" || route === "POST /api/demo/enter")) {
    if (!demoOn()) throw fail(400, "Switch Demo on first.", "demo_off");
    if (route.endsWith("reset")) { db.demo = emptyDemo(); const s = await seedDemo(account); save(); return state(s, db.demo); }
    const bot = db.demo.users.find(x => x.bot);
    if (!bot) throw fail(404, "The demo neighbour was removed. Reset the demo to bring it back.");
    return { token: mint(bot) };
  }
  if (route === "POST /api/invite") {
    throttle("invite-make:" + u.id, 20, 3600e3);
    if (!R.mayInvite(u, body.pid, ctx)) throw fail(403, "You can invite people to properties within " + R.DEFAULT_RADIUS + " m of yours, once you are verified and My details (in Settings) are filled in.");
    w.invites = w.invites.filter(i => i.expires > Date.now());
    if (w.invites.filter(i => i.by === u.id).length >= (u.master ? 50 : 5)) throw fail(400, "You have too many unused invitations. Cancel one first.", "full");
    const code = crypto.randomBytes(18).toString("base64url");
    w.invites.push({ id: crypto.randomBytes(9).toString("base64url"), key: mac("invite:" + code), by: u.id, pid: body.pid, expires: Date.now() + INVITE_TTL });
    save(); return { ...state(u, w), code };
  }
  if (route === "POST /api/invite/cancel") {
    const k = w.invites.findIndex(i => i.id === body.id && i.by === u.id);
    if (k >= 0) w.invites.splice(k, 1);
    save(); return state(u, w);
  }
  // Private notes: each person sees and changes only the ones they wrote (the master included).
  if (route === "POST /api/prefill" || route === "POST /api/prefill/remove" || route === "POST /api/prefill/answer") {
    if (!u.master && !R.active(u, ctx.version)) throw fail(403, "You can keep private notes once you have been verified.");
    const list = noteStore(u, w), old = list.find(f => f.id === body.id && f.by === u.id);
    if (body.id && !old) throw fail(404, "That note no longer exists.");
    if (route.endsWith("remove")) { if (old) list.splice(list.indexOf(old), 1); save(); return state(u, w); }
    if (route.endsWith("answer")) {
      const t = old && old.ask && w.users.find(x => x.id === old.ask && x.status === "verified");
      if (!t) throw fail(404, "That request is no longer open.");
      if (body.accept === true) takeUpdate(old, t, ctx.open(t)); else delete old.ask;
      save(); return state(u, w);
    }
    const email = R.email(body.email), pid = ctx.parcels.has(body.pid) ? body.pid : "", name = R.str(body.name, 80);
    const kind = R.KINDS.includes(body.kind) ? body.kind : "", tenure = R.TENURES.includes(body.tenure) ? body.tenure : "";
    if (!name || !pid || !kind) throw fail(400, "Give a name, a property and its type.", "missing");
    if (body.email && !email) throw fail(400, "Check the email address.", "missing");
    if (!old && list.filter(f => f.by === u.id).length >= (u.master ? 500 : 100)) throw fail(400, "That is too many notes.", "full");
    const next = { name, email, phone: R.str(body.phone, 30).replace(/[^+\d ()-]/g, ""), since: R.date(body.since), kind, tenure, note: R.str(body.note, 500) };
    // The form shows what the person entered on top of the writer's own text. A field left as shown stays theirs;
    // a field the writer changes becomes the writer's.
    const over = old && old.theirs ? unseal(old.theirs) : {}, before = old ? unseal(old.sealed) : {};
    let at = pid;
    for (const k of NOTE_FIELDS) if (k in over) { if (next[k] === over[k]) next[k] = before[k] || ""; else delete over[k]; }
    if ("pid" in over) { if (pid === over.pid) at = old.pid; else delete over.pid; }
    const f = { id: old ? old.id : crypto.randomBytes(9).toString("base64url"), by: u.id, key: next.email ? mac("email:" + next.email) : "", phoneKey: phoneMac(next.phone), pid: at, sealed: seal(next),
      theirs: Object.keys(over).length ? seal(over) : "", link: old ? old.link || "" : "" };
    if (old) list[list.indexOf(old)] = f; else list.push(f);
    if (u.master) for (const t of db.users) syncMasterNotes(t, db, context(db));
    save(); return state(u, w);
  }
  // A signed-up neighbour offers their current details to whoever saved a note about them. They are not told who.
  if (route === "POST /api/notes/request") {
    if (!R.active(u, ctx.version) || !ctx.open(u).since) throw fail(403, "Fill in My details (in Settings) and get verified first.");
    throttle("notes-ask:" + u.id, 3, 86400e3);
    const d = ctx.open(u);
    for (const f of w === db ? db.prefills : db.demo.prefills) if (f.by !== u.id && noteAbout(f, u, d, ctx)) f.ask = u.id;
    save(); return { ok: true };
  }

  if (route === "GET /api/alerts") return alertState(u, w, ctx);
  if (route === "PUT /api/armed") {
    const raw = R.str(body.number, 30), number = raw.replace(/[^+\d ()-]/g, "").trim();
    if (raw && number.replace(/\D/g, "").length < 5) throw fail(400, "Check the armed response number.", "missing");
    if (number) u.armed = seal(number); else { u.armed = ""; delete u.alert; }
    save(); return state(u, w);
  }
  if (route === "POST /api/alert") {
    if (!u.master && !R.active(u, ctx.version)) throw fail(403, "You can report suspicious activity once you have been verified.");
    const pid = String(body.pid || "");
    if (pid === u.pid) throw fail(400, "That is your own property.");
    const owners = w.users.filter(t => t.pid === pid && t.id !== u.id && hasNumber(t, ctx));
    if (!owners.length) throw fail(404, "There is no armed response number for that property.", "none");
    throttle("alert:" + u.id, 5, 3600e3);
    const at = new Date().toISOString(), who = seal({ name: ctx.open(u).name, address: addressOf(u.pid, ctx) });
    for (const t of owners) { const earlier = t.alert && t.alert.pid === pid && t.alert.until > Date.now() ? t.alert.by || [] : []; t.alert = { pid, until: Date.now() + ALERT_MS, by: [...earlier, { at, sealed: who }].slice(-10) }; t.armedLog = [...recentLog(t), { at, sealed: who }].slice(-50); }
    save();   // recorded before the number is given out
    return { ...state(u, w), numbers: [...new Set(owners.map(t => unseal(t.armed)))] };
  }
  if (route === "POST /api/alert/clear") {
    if (!u.armed || !u.pid) throw fail(403, "Only the person whose number it is can clear this alert.");
    for (const t of w.users) if (t.pid === u.pid) delete t.alert;
    save(); return state(u, w);
  }
  if (route === "POST /api/outage") {
    if (!u.master && !R.active(u, ctx.version)) throw fail(403, "You can mark an outage once you have been verified.");
    if (!u.pid || ctx.open(u).until) throw fail(403, "Only someone at a property can mark an outage there.");
    const type = String(body.type);
    if (!OUTAGES.includes(type)) throw fail(400, "Choose water, power or internet.", "missing");
    throttle("outage:" + u.id, 30, 3600e3);
    // Everyone who sees a mark sees who made it: that is what keeps it honest.
    w.outages = liveOutages(w).filter(o => !(o.type === type && R.sameHouse(o.pid, u.pid, ctx)));
    if (body.on) w.outages.push({ pid: u.pid, type, at: new Date().toISOString(), until: Date.now() + OUTAGE_MS, by: u.id, sealed: seal({ name: ctx.open(u).name, address: addressOf(u.pid, ctx) }) });
    save(); return state(u, w);
  }
  if (route === "POST /api/household") {
    const t = w.users.find(x => x.id === body.id), action = String(body.action);
    if (!t || !R.mayEvict(u, t, ctx)) throw fail(403, "Only a verified owner can do that, for a tenant or employee of their own house.");
    if (action !== "remove" && action !== "block") throw fail(400, "Choose remove or block.", "missing");
    if (action === "block") {
      const d = ctx.open(t);
      w.bars = (w.bars || []).filter(b => !(b.key === t.key && R.sameHouse(b.pid, t.pid, ctx) && (b.unit || "") === R.homeUnit(d)));
      w.bars.push({ id: crypto.randomBytes(9).toString("base64url"), pid: t.pid, unit: R.homeUnit(d), key: t.key, phoneKey: phoneMac(d.phone), at: new Date().toISOString(), by: u.id, sealed: seal({ name: d.name }) });
    }
    moveOut(t, w); save(); return state(u, w);
  }
  if (route === "POST /api/household/unblock") {
    const b = (w.bars || []).find(x => x.id === body.id);
    if (!b || !(u.master || R.ownsHouse(u, b.pid, ctx, b.unit))) throw fail(403, "Only an owner of that house can unblock.");
    w.bars.splice(w.bars.indexOf(b), 1); save(); return state(u, w);
  }
  if (route === "POST /api/ownership") {
    throttle("ownership:" + u.id, 30, 3600e3);
    ownershipAct(u, w, ctx, body); save(); return state(u, w);
  }
  if (route === "PUT /api/sharing") {
    if (body.radius !== undefined) {
      const m = Math.round(+body.radius);
      if (!(m >= R.MIN_RADIUS && m <= R.MAX_RADIUS)) throw fail(400, "Choose a distance from " + R.MIN_RADIUS + " to " + R.MAX_RADIUS + " m.", "bad_radius");
      u.radius = m;
    }
    if (typeof body.shareAdmin === "boolean") u.shareAdmin = body.shareAdmin;
    save(); return state(u, w);
  }
  // Which building on my property I am in (optional). It changes only where I am drawn, never who may see whom.
  if (route === "PUT /api/building") {
    const bld = String(body.bld || "").slice(0, 40);
    if (bld && !ctx.building({ pid: u.pid, bld })) throw fail(400, "That building is not on your property.", "bad_building");
    if (bld) u.bld = bld; else delete u.bld;
    save(); return state(u, w);
  }
  if (route === "PUT /api/profile") {
    const old = ctx.open(u);
    const next = { name: R.str(body.name, 80), email: old.email, kind: R.KINDS.includes(body.kind) ? body.kind : "", tenure: R.TENURES.includes(body.tenure) ? body.tenure : "", phone: R.phone(body.phone), since: R.date(body.since), until: R.date(body.until) };
    next.use = R.useOf(next.tenure, body.use === undefined ? old.use : body.use);
    next.unit = next.kind === "apartment" ? R.str(body.unit === undefined ? old.unit : body.unit, 20) : "";
    const pid = ctx.parcels.has(body.pid) ? body.pid : "";
    if (next.kind === "apartment" && !R.unitKey(next.unit)) throw fail(400, "Give your unit or flat number.", "missing");
    if (!next.name || !next.phone || !pid || !next.since || !next.kind || !next.tenure) throw fail(400, "Give your name, phone number, address, dwelling type, resident type and the date you moved in.", "missing");
    if (next.since > R.today() || next.until && (next.until < next.since || next.until > R.today())) throw fail(400, "Check the dates: they can't be in the future, and you can't leave before you arrived.", "bad_date");
    // A new property or name has to be confirmed again, so nobody can move their account next to someone to look.
    const moved = pid !== u.pid || R.homeUnit(next) !== R.homeUnit(old);
    if (!u.master && moved && barred(w, pid, R.homeUnit(next), u.key, next.phone, ctx)) throw NOT_HERE();
    // Becoming an owner is confirmed again too: an owner can remove others from the house.
    if (!u.master && u.status === "verified" && (pid !== u.pid || next.name !== old.name || old.until && !next.until || next.tenure === "owner" && old.tenure !== "owner")) { u.status = "pending"; u.verifiedBy = ""; }
    if (u.admin && !u.master && u.pid && ctx.street(pid) !== ctx.street(u.pid)) u.admin = false;   // Street Admin of the street they live on
    // Moving, or no longer being the owner, ends a spouse link and any open offer.
    if (moved || next.tenure !== "owner" && old.tenure === "owner" || next.until) { unlink(u, w); dropOffers(u, w); }
    if (pid !== u.pid) { delete u.noEvict; delete u.bld; }
    u.pid = pid; u.sealed = seal(next); delete u.movedOut;
    // The master's first address and phone number count for the real account even when given in Demo.
    if (u.shadow) {
      const real = unseal(account.sealed);
      if (!account.pid && context(db).parcels.has(pid)) { account.pid = pid; account.sealed = u.sealed; }
      else if (!real.phone) account.sealed = seal({ ...real, phone: next.phone });
    }
    holdIfListed(u, w, next);
    if (u.bot) u.auto = false;
    else if (u.shadow) follow(u, ctx);
    syncMasterNotes(u, w, context(w)); save(); return state(u, w);
  }
  if (route === "POST /api/verify") {
    const t = w.users.find(x => x.id === body.id);
    if (!t || !R.mayVerify(u, t, ctx)) throw fail(403, "You can't verify that person.");
    t.status = "verified"; t.verifiedBy = u.id; t.verifiedAt = new Date().toISOString();
    if (u.master && R.homeUnit(ctx.open(t))) t.unitOk = R.homeUnit(ctx.open(t));
    if (t.hold) { t.cleared = [...(t.cleared || []), ...t.hold.ids]; delete t.hold; }
    syncMasterNotes(t, w, ctx); save(); return state(u, w);
  }
  if (route === "POST /api/incident") {
    if (!u.master && !R.active(u, ctx.version)) throw fail(403, "You can report an incident once you have been verified.");
    const type = String(body.type), pid = String(body.pid || ""), at = body.at ? Date.parse(body.at) : Date.now();
    if (!INCIDENTS.includes(type)) throw fail(400, "Choose what happened.", "missing");
    if (!ctx.parcels.has(pid)) throw fail(400, "Choose where it happened.", "missing");
    if (!(at <= Date.now() + 300e3 && at > Date.now() - SHOWN_MS)) throw fail(400, "Give a time within the last 7 days.", "missing");
    throttle("incident:" + u.id, 10, 3600e3);
    w.incidents = keptIncidents(w).slice(-999);
    w.incidents.push({ id: crypto.randomBytes(9).toString("base64url"), type, pid, at: new Date(at).toISOString(), by: u.id,
      sealed: seal({ note: R.str(body.note, 200), name: ctx.open(u).name, from: addressOf(u.pid, ctx), where: addressOf(pid, ctx) }) });
    save(); return state(u, w);
  }
  if (route === "POST /api/incident/remove") {
    const i = (w.incidents || []).find(x => x.id === body.id);
    if (!i || !(u.master || i.by === u.id)) throw fail(404, "That report can't be removed.");
    w.incidents.splice(w.incidents.indexOf(i), 1); save(); return state(u, w);
  }
  /* municipal overlays saved on this server: everyone reads them, only the master fetches or removes them */
  if (route === "GET /api/overlays") return saved.index();
  if (route.startsWith("POST /api/overlays/")) {
    if (!account.master) throw fail(403, "Only the master administrator can do that.");
    if (route.endsWith("/start")) return { id: saved.start(body) };
    if (route.endsWith("/pictures")) { saved.add(body.id, body.pictures); return { ok: true }; }
    if (route.endsWith("/finish")) { saved.finish(body.id); return saved.index(); }
    if (route.endsWith("/remove")) { saved.remove(body.id); return saved.index(); }
    throw fail(404, "Not found.", "not_found");
  }
  /* emergency numbers the master adds for the street, and the EskomSePush feed */
  if (route === "GET /api/services") {
    if (!u.master && !R.active(u, ctx.version)) return { configured: false };
    const esp = db.settings.esp || {};
    if (!esp.token || !(esp.schedule || esp.area)) return { configured: false };
    throttle("services:" + u.id, 60, 600e3);
    return { configured: true, place: (esp.schedule || esp.area).name, ...(await services.status(unseal(esp.token), esp.schedule?.id, esp.area?.id)) };
  }
  if (route === "PUT /api/contacts" || route === "PUT /api/services" || route === "GET /api/services/find") {
    if (!account.master) throw fail(403, "Only the master administrator can do that.");
    if (route === "PUT /api/contacts") {
      db.settings.contacts = (Array.isArray(body.contacts) ? body.contacts : []).slice(0, 20)
        .map(c => ({ name: R.str(c && c.name, 60), number: R.str(c && c.number, 30).replace(/[^+\d ()-]/g, "").trim() }))
        .filter(c => c.name && c.number.replace(/\D/g, "").length >= 3);
      save(); return state(u, w);
    }
    const esp = db.settings.esp || {};
    if (route === "GET /api/services/find") {
      const words = R.str(new URL(req.url, "http://x").searchParams.get("text"), 60);
      if (!esp.token) throw fail(400, "Save your EskomSePush token first.", "missing");
      if (words.length < 3) throw fail(400, "Type at least three letters of your suburb.", "missing");
      throttle("espfind", 5, 3600e3);   // each search costs allowance
      try { return await services.find(unseal(esp.token), words); } catch (e) { throw fail(502, e.message); }
    }
    if (typeof body.token === "string") { const t = body.token.trim().slice(0, 100); if (t) esp.token = seal(t); else delete esp.token; }
    for (const k of ["schedule", "area"]) if (body[k] !== undefined) esp[k] = body[k] && body[k].id ? { id: R.str(body[k].id, 120), name: R.str(body[k].name, 160) } : null;
    db.settings.esp = esp; services.forget(); save(); return state(u, w);
  }
  if (route === "POST /api/report") {
    throttle("report:" + u.id, 10, 3600e3);
    const blocked = u.status === "suspended";
    // A blocked person writes to the master administrator only, as an abuse report, naming an administrator or not.
    const kind = blocked ? "abuse" : ["data", "suspicious", "abuse"].includes(body.kind) ? body.kind : "data";
    // Wrong details need a verified neighbour; suspicious data and abuse of power can be reported by anyone, even a suspended account.
    if (kind === "data" && !R.active(u, ctx.version)) throw fail(403, "You can report wrong details once you have been verified.");
    const text = R.str(body.text, 1000), t = body.target ? w.users.find(x => x.id === body.target) : null;
    let pid = ctx.parcels.has(body.pid) ? body.pid : "";
    if (kind === "abuse") { if ((!t && !blocked) || t && (!t.admin || t === u) && !blocked) throw fail(400, "Choose the administrator the report is about.", "missing"); pid = ""; }
    else if (body.target && (!t || !R.sees(u, t, ctx))) throw fail(403, "You can't report that account.");
    const to = blocked ? (w.users.find(x => x.master) || {}).id : body.to === "all" ? "all" : (w.users.find(x => x.id === body.to && x.admin) || w.users.find(x => x.master) || {}).id;
    if (t && to === t.id && !t.master) throw fail(400, "Send it to someone other than the person it is about.", "bad_to");
    if (!text || (kind === "data" && !(pid || t))) throw fail(400, "Say what is wrong.", "missing");
    w.reports.push({ id: crypto.randomBytes(9).toString("base64url"), kind, to, by: u.id, target: t ? t.id : "", pid: t ? t.pid : pid, sealed: seal({ text, about: t ? ctx.open(t).name : "" }), at: new Date().toISOString(), state: "open" });
    w.reports = w.reports.slice(-500); save(); return { ok: true };
  }

  if (route === "POST /api/blocklist/lift") {
    if (!u.master) throw fail(403, "Only the master administrator can do that.");
    const b = w.blocklist.find(x => x.id === body.id);
    if (b) {
      w.blocklist.splice(w.blocklist.indexOf(b), 1);
      for (const x of w.users) if (x.hold) { x.hold.ids = x.hold.ids.filter(i => i !== b.id); if (!x.hold.ids.length) delete x.hold; }
      const t = w.users.find(x => x.key === b.key && x.status === "suspended");
      if (t) { t.status = "pending"; t.blockedByMaster = false; }
    }
    save(); return state(u, w);
  }
  /* ----- Street Admin only ----- */
  if (!u.admin) throw fail(403, "Only a Street Admin can do that.");
  if (route === "POST /api/admin/user") {
    const t = w.users.find(x => x.id === body.id), action = String(body.action);
    if (!t) throw fail(404, "That account no longer exists.");
    const can = powers(u, t, ctx);
    if (!Object.prototype.hasOwnProperty.call(can, action) || !can[action]) throw fail(403, "You can't do that to this account.");
    let temporary;
    if (action === "block") { listBlock(w, t, u, ctx); t.status = "suspended"; t.admin = false; t.blockedByMaster = !!u.master; t.tv++; w.invites = w.invites.filter(i => i.by !== t.id); }
    else if (action === "unblock") { t.status = "pending"; t.blockedByMaster = false; w.blocklist = w.blocklist.filter(b => b.key !== t.key); }
    else if (action === "remove") removeUser(t, false, w);
    else if (action === "make-admin") t.admin = true;
    else if (action === "remove-admin") t.admin = false;
    else if (action === "confirm-unit") t.unitOk = R.homeUnit(ctx.open(t));
    else { temporary = crypto.randomBytes(9).toString("base64url"); t.pass = await hashed(temporary); t.tv++; t.devices = []; t.mustChange = true; }
    save(); return { ...state(u, w), temporary };
  }
  if (u.status !== "verified") throw fail(403, "You need to be verified again first.");
  if (route === "POST /api/admin/report") {
    const r = w.reports.find(x => x.id === body.id); if (!r || !R.readsReport(u, r)) throw fail(404, "That report no longer exists.");
    if (body.action === "delete" && !u.master) throw fail(403, "Only the master administrator can delete a report.");
    if (body.action === "delete") w.reports.splice(w.reports.indexOf(r), 1); else r.state = "resolved";
    save(); return state(u, w);
  }
  if (route === "PUT /api/admin/settings") {
    if (!u.master) throw fail(403, "Only the master administrator can do that.");
    if (w !== db) throw fail(400, "Switch Demo off to change these: it asks every real neighbour to agree again.", "demo_on");
    const party = { name: R.str(body.name, 80), contact: R.email(body.contact) };
    if (!party.name || !party.contact) throw fail(400, "Give your name and a contact email address.", "missing");
    db.settings.party = party; save(); return state(u, w);
  }
  if (route === "POST /api/admin/street/find" || route === "POST /api/admin/area/find") {
    const byArea = route === "POST /api/admin/area/find";
    throttle("street:" + u.id, 20, 600e3);
    // When this server cannot reach the municipality, the master's browser fetches what is asked for and sends it back.
    const got = u.master && body.got && typeof body.got === "object" ? body.got : null, need = [];
    const get = async (url, opts) => {
      if (got) {
        if (Object.prototype.hasOwnProperty.call(got, url)) return { ok: true, json: async () => got[url] };
        need.push(url); throw new Error("not fetched yet");
      }
      try { return await fetch(url, opts); }
      catch (e) { need.push(url); const why = e.cause && (e.cause.code || e.cause.message); console.error("Municipal map service: " + e.message + (why ? " (" + why + ")" : "")); throw new Error(why || e.message); }
    };
    let s;
    try { s = byArea ? await streets.findArea(body.bbox, mapData(w), get) : await streets.findStreet(body.name, mapData(w), get); }
    catch (e) { if (u.master && need.length) return { need }; throw e; }
    if (!s.parcels.length) throw fail(400, "Every property " + (byArea ? "in this area" : "on " + s.name) + " is already on the map.", "nothing");
    found.clear(); found.set(u.id, s); return { street: s };
  }
  if (route === "POST /api/admin/street/add") {
    const s = found.get(u.id); if (!s || s.name !== body.name) throw fail(400, "Search for the street again.", "stale");
    const list = streetsOf(w), have = new Set(ctx.parcels.keys()), parts = s.parts || [s];
    const added = parts.map(x => ({ name: x.name, lines: x.lines, buildings: x.buildings, parcels: x.parcels.filter(y => !have.has(y.id)) })).filter(x => x.parcels.length);
    const fresh = added.filter(x => !list.some(y => y.name === x.name)).length;
    if (list.length + fresh > 150 || mapData(w).parcels.length + added.reduce((t, x) => t + x.parcels.length, 0) > 3000) throw fail(400, "The map is full.", "full");
    for (const x of added) {   // a street already added before grows
      const old = list.find(y => y.name === x.name);
      if (old) { old.parcels.push(...x.parcels); old.buildings.push(...x.buildings); old.lines.push(...x.lines); }
      else list.push(x);
    }
    found.delete(u.id); save(); return state(u, w);
  }
  if (route === "POST /api/admin/street/remove") {
    const s = streetsOf(w)[body.index];
    if (!s || s.name !== body.name) throw fail(404, "That street is not on the list.");
    const ids = new Set(s.parcels.map(x => x.id));
    if (w.users.some(x => ids.has(x.pid))) throw fail(400, "Someone lives on a property from that street, so it stays.", "in_use");
    streetsOf(w).splice(body.index, 1); save(); return state(u, w);
  }
  throw fail(404, "Not found.", "not_found");
}

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json", ".webmanifest": "application/manifest+json" };
const send = (res, code, obj) => { res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(obj)); };
function readBody(req, max) {
  return new Promise((ok, bad) => {
    const chunks = []; let size = 0;
    req.on("data", c => { size += c.length; if (size > (max || 20000)) { bad(fail(413, "Too large.", "too_large")); req.destroy(); } else chunks.push(c); });
    req.on("end", () => { try { ok(JSON.parse(Buffer.concat(chunks).toString() || "{}") || {}); } catch { bad(fail(400, "Bad request.", "bad_json")); } });
    req.on("error", bad);
  });
}
// Public and read-only: what is running and the newest version in the store, for the update notice.
const versionInfo = require("./version")({ dataDir: DATA_DIR, version: require("./package.json").version, id: "joolay-neighbourhood-watch" });
const server = http.createServer(async (req, res) => {
  try {
    const p = decodeURIComponent(new URL(req.url, "http://x").pathname);
    if (p === "/api/version" && req.method === "GET") return send(res, 200, versionInfo.info());
    if (p === "/api/app-config") return send(res, 200, { accounts: true });
    if (p.startsWith("/api/")) {
      const session = userOf(req);
      // Only the master may send the larger map data a street search needs.
      const body = req.method === "GET" ? {} : await readBody(req, (p === "/api/admin/street/find" || p === "/api/admin/area/find" || p === "/api/overlays/pictures") && session && session.u.master ? 6e6 : 0);
      return send(res, 200, await api(req, p, body, session));
    }
    if (p.startsWith("/overlays/")) {
      const pic = saved.picture(p);
      if (!pic) { res.writeHead(404); return res.end("Not found"); }
      res.writeHead(200, { "content-type": "image/png", "cache-control": "max-age=3600", "x-content-type-options": "nosniff" });
      return fs.createReadStream(pic).pipe(res);
    }
    const f = path.normalize(path.join(PUBLIC_DIR, p === "/" ? "/index.html" : p));
    if (!f.startsWith(PUBLIC_DIR + path.sep) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end("Not found"); }
    res.writeHead(200, { "content-type": TYPES[path.extname(f)] || "application/octet-stream", "cache-control": "no-cache", "x-content-type-options": "nosniff", "x-frame-options": "SAMEORIGIN", "referrer-policy": "strict-origin-when-cross-origin" });
    fs.createReadStream(f).pipe(res);
  } catch (e) {
    if (!e.status) console.error(e.message);
    if (!res.headersSent) send(res, e.status || 500, { code: e.code || "server_error", message: e.status ? e.message : "Something went wrong." }); else res.end();
  }
});
if (require.main === module) server.listen(PORT, () => console.log(`Neighbourly running on http://0.0.0.0:${PORT}`));
module.exports = { server, store };
