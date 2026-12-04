// Load shedding and community outage reports from EskomSePush. The master administrator gives their own token.
// Nothing about residents is ever sent: only the token, the chosen area ids and, while choosing an area, the words typed.
// A free token has a small daily allowance, so answers are kept and only fetched when someone opens the panel.
"use strict";
const BASE = () => (process.env.ESP_URL ?? "https://developer.sepush.co.za/business").replace(/\/$/, "");
const SCHEDULE_MS = 2 * 3600e3, REPORT_MS = 6 * 3600e3, CATEGORIES = ["electricity", "water", "internet"];
const cache = new Map();
const text = (v, n = 80) => (typeof v === "string" || typeof v === "number" ? String(v).slice(0, n) : "");

async function get(token, path) {
  const res = await fetch(BASE() + path, { headers: { token }, signal: AbortSignal.timeout(12000) });
  if (!res.ok) throw new Error(res.status === 403 || res.status === 401 ? "EskomSePush did not accept the token." : res.status === 429 ? "Today's EskomSePush allowance is used up." : "EskomSePush did not answer (" + res.status + ").");
  return res.json();
}
// The last good answer is kept and shown when a later request fails; a failure is not retried for 15 minutes.
async function kept(key, ms, fetcher) {
  let c = cache.get(key);
  if (c && Date.now() < c.next) return c;
  try { c = { data: await fetcher(), at: Date.now(), next: Date.now() + ms, error: "" }; }
  catch (e) { c = { ...c, next: Date.now() + 900e3, error: e.message || "EskomSePush did not answer." }; }
  cache.set(key, c);
  return c;
}
const events = j => (Array.isArray(j && j.events) ? j.events : []).slice(0, 8).map(e => ({ start: text(e.start), end: text(e.end), note: text(e.note) }));
function report(category, j) {
  const count = x => (Array.isArray(x) ? x.length : Number.isFinite(x) ? x : null);
  return { category, state: text(j && j.health && j.health.state, 30) || "UNKNOWN", reports: count(j && j.reports) };
}
async function status(token, schedule, area) {
  const out = { schedule: null, reports: [], at: 0, error: "" };
  const note = c => { out.error = out.error || c.error || ""; if (c.at && (!out.at || c.at < out.at)) out.at = c.at; return c.data; };
  if (schedule) {
    const j = note(await kept("s:" + token + schedule, SCHEDULE_MS, () => get(token, "/3.0/schedule?id=" + encodeURIComponent(schedule))));
    if (j) out.schedule = events(j);
  }
  if (area) for (const c of CATEGORIES) {
    const j = note(await kept("r:" + token + area + c, REPORT_MS, () => get(token, `/3.1/reports?id=${encodeURIComponent(area)}&category=${c}`)));
    if (j) out.reports.push(report(c, j));
  }
  return out;
}
async function find(token, words) {
  const one = async version => {
    const j = await get(token, `/${version}/areas_search?text=` + encodeURIComponent(words));
    return (Array.isArray(j) ? j : (j && j.areas) || []).slice(0, 15).map(a => ({ id: text(a.id, 120), name: [text(a.name), text(a.region)].filter(Boolean).join(", ") })).filter(a => a.id);
  };
  // Load shedding schedules and community reports use different area ids.
  const [schedule, area] = await Promise.allSettled([one("3.0"), one("3.1")]);
  if (schedule.status === "rejected" && area.status === "rejected") throw schedule.reason;
  return { schedule: schedule.value || [], area: area.value || [] };
}
module.exports = { status, find, forget: () => cache.clear() };
