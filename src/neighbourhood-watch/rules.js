// Who may see whom. Everything here is checked on the server for every request.
"use strict";
const K = Math.cos(29.85 * Math.PI / 180) * 111320, KY = 110850;
const str = (s, n) => String(s == null ? "" : s).replace(/[\u0000-\u001f]/g, " ").trim().slice(0, n);
const date = s => (/^\d{4}-\d{2}-\d{2}$/.test(String(s)) && !isNaN(Date.parse(s)) && new Date(s).toISOString().startsWith(s) ? s : "");
const email = s => { const e = str(s, 200).toLowerCase(); return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : ""; };
// For matching a person against the blocklist: word order, punctuation and the dialling code do not matter.
const sameNameKey = s => String(s || "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N} ]/gu, " ").split(/\s+/).filter(Boolean).sort().join(" ");
const phoneKey = s => { const d = String(s || "").replace(/\D/g, ""); return d.length >= 9 ? d.slice(-9) : ""; };
// A phone number is compulsory: nine digits or more.
const phone = s => { const p = str(s, 30).replace(/[^+\d ()-]/g, "").trim(); return phoneKey(p) ? p : ""; };
const KINDS = ["house", "business", "apartment", "outhouse"], TENURES = ["owner", "tenant", "employee"];
// An owner who does not live there says why; "" means they live there. Nobody else has this.
const useOf = (tenure, use) => (tenure === "owner" && (use === "rented" || use === "nonres") ? use : "");
const today = () => new Date(Date.now() + 2 * 3600e3).toISOString().slice(0, 10);   // South African date

function segment(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy;
  const t = l ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l)) : 0;
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}
const metres = r => r.map(p => [p[0] * K, p[1] * KY]);
// Smallest distance in metres from the corners of one outline to the edges of a line or outline.
function toLine(points, line) {
  let best = Infinity;
  for (const p of points) for (let i = 1; i < line.length; i++) best = Math.min(best, segment(p, line[i - 1], line[i]));
  return best;
}
function gap(a, b) {
  const x = metres(a), y = metres(b);
  return Math.min(toLine(x, y.concat([y[0]])), toLine(y, x.concat([x[0]])));
}
const lineGap = (ring, line) => toLine(metres(ring), metres(line));

// Each person chooses how far from their property others may see them.
const DEFAULT_RADIUS = 100, MIN_RADIUS = 10, MAX_RADIUS = 500;
const radiusOf = u => u.radius || DEFAULT_RADIUS;
const lives = (u, d) => !!u.pid && !!d.since && (!d.until || d.until >= today());
// The notice is shown only when an account is created (owner, 5/12/2026): a later change to its wording does not ask again.
const agreed = u => !!u.consent;
const active = (u, version) => u.status === "verified" && agreed(u, version);
// ctx = { version, parcels: Map(id -> parcel), open(user) -> details }
function within(a, b, metresApart, ctx) {
  const x = ctx.parcels.get(a.pid), y = ctx.parcels.get(b.pid);
  return !!x && !!y && (a.pid === b.pid || gap(x.ring, y.ring) <= metresApart);
}
// May `viewer` see `target`'s details? Returns "" (no), "full", or "past" (no contact details).
function sees(viewer, target, ctx) {
  if (viewer.id === target.id || viewer.master) return "full";   // the master administrator sees everything (said so in the notice)
  if (!active(viewer, ctx.version) || !active(target, ctx.version)) return "";
  if (viewer.admin && target.shareAdmin) return "full";   // the person allowed Street Admins
  const v = ctx.open(viewer), t = ctx.open(target);
  if (!lives(viewer, v) || !target.pid || !t.since || !within(viewer, target, radiusOf(target), ctx)) return "";
  return lives(target, t) ? "full" : "past";
}
// May a Street Admin read the contact details of an account in the accounts list?
function adminReads(viewer, target, ctx) {
  if (viewer.master || viewer.id === target.id) return true;
  if (!viewer.admin || !active(viewer, ctx.version) || !agreed(target, ctx.version)) return false;
  return !!target.shareAdmin || sees(viewer, target, ctx) === "full";
}
// A property's street: from its address, otherwise the nearest road on the map.
function streetName(parcel, roads) {
  if (!parcel) return "";
  const named = String(parcel.address || "").replace(/^\d+[A-Za-z]?\s+/, "").trim();
  if (named) { const r = roads.find(x => x.name === named) || roads.find(x => x.name.startsWith(named + " ")); return r ? r.name : named; }
  let best = "", d = Infinity;
  for (const r of roads) for (const line of r.lines) { const g = line.length > 1 ? lineGap(parcel.ring, line) : Infinity; if (g < d) { d = g; best = r.name; } }
  return best;
}
// Street Admins act only on their own street.
const sameStreet = (a, b, ctx) => !!a.pid && !!b.pid && !!ctx.street(a.pid) && ctx.street(a.pid) === ctx.street(b.pid);
// May `actor` block or remove `target`? The master: anyone else. A Street Admin: ordinary users on their street.
const mayManage = (actor, target, ctx) => actor.id !== target.id && (!!actor.master || (!!actor.admin && !target.admin && !target.master && active(actor, ctx.version) && sameStreet(actor, target, ctx)));
// May `viewer` confirm that `target` really is who and where they say?
function mayVerify(viewer, target, ctx) {
  if (viewer.id === target.id || target.status !== "pending" || !agreed(target, ctx.version)) return false;
  const t = ctx.open(target);
  if (!target.pid || !t.since || !t.name) return false;
  if (viewer.master) return true;
  if (target.hold || !active(viewer, ctx.version)) return false;   // a blocklist match is decided by the master alone
  // A neighbour must be genuinely close, however wide the applicant set their own distance.
  return (viewer.admin && sameStreet(viewer, target, ctx)) || (lives(viewer, ctx.open(viewer)) && within(viewer, target, Math.min(radiusOf(target), DEFAULT_RADIUS), ctx));
}
// One house: the same plot, or plots the municipality gives the same address.
const sameHouse = (a, b, ctx) => !!a && !!b && (a === b || !!(ctx.parcels.get(a) || {}).address && (ctx.parcels.get(a) || {}).address === (ctx.parcels.get(b) || {}).address);
// Apartments and sectional units share one outline, so each unit is its own household.
const unitKey = s => String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const homeUnit = d => (d && d.kind === "apartment" ? unitKey(d.unit) : "");
// A verified owner of that house, or of that unit. A unit counts only once the master administrator has confirmed it,
// so nobody can claim someone else's flat.
function ownsHouse(u, pid, ctx, unit) {
  if (!active(u, ctx.version) || !sameHouse(u.pid, pid, ctx)) return false;
  const d = ctx.open(u), mine = homeUnit(d);
  if (d.kind === "apartment" && (!mine || !(u.master || u.unitOk === mine))) return false;
  return d.tenure === "owner" && lives(u, d) && mine === (unit || "");
}
// May this owner remove or block that person from the house? Tenants and employees only, never an administrator.
function mayEvict(actor, target, ctx) {
  if (actor.id === target.id || target.master || target.admin || target.noEvict || !agreed(target, ctx.version)) return false;
  const t = ctx.open(target), unit = homeUnit(t);
  if (t.kind === "apartment" && !unit) return false;
  return ownsHouse(actor, target.pid, ctx, unit) && (t.tenure === "tenant" || t.tenure === "employee") && !t.until;
}
// May this owner offer that person a spouse link or the ownership? Only someone registered at the same house or unit.
function mayOffer(owner, target, ctx) {
  if (owner.id === target.id || owner.coOwnerOf || owner.spouse === target.id || target.status === "suspended" || target.hold || !agreed(target, ctx.version)) return false;
  const t = ctx.open(target), unit = homeUnit(t);
  if (!target.pid || !t.since || t.until || (t.kind === "apartment" && !unit)) return false;
  return ownsHouse(owner, target.pid, ctx, unit);
}
// Who may invite someone to a property: the master anywhere; a verified resident only close to home.
function mayInvite(u, pid, ctx) {
  if (!ctx.parcels.has(pid)) return false;
  if (u.master) return true;
  return active(u, ctx.version) && lives(u, ctx.open(u)) && within(u, { pid }, DEFAULT_RADIUS, ctx);
}
// Reports go to the master and to whoever the reporter chose, never to the person they are about.
const readsReport = (viewer, r) => !!viewer.master || (!!viewer.admin && r.target !== viewer.id && (r.to === "all" || r.to === viewer.id));
module.exports = { unitKey, homeUnit, mayOffer, useOf, sameHouse, ownsHouse, mayEvict, sameNameKey, phoneKey, phone, KINDS, TENURES, mayInvite, streetName, sameStreet, mayManage, str, date, email, today, gap, lineGap, lives, agreed, active, sees, adminReads, mayVerify, readsReport, radiusOf, DEFAULT_RADIUS, MIN_RADIUS, MAX_RADIUS };
