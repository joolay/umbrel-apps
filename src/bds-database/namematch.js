"use strict";
// How alike are two people's names? Used to link image patients to eMD patients (imglink.js). Nothing here decides alone: only `exact` may be linked
// without a person looking, everything else is an option to check.
const TITLES = new Set(["mr", "mrs", "ms", "miss", "master", "mstr", "dr", "prof", "rev", "adv", "mnr", "mev", "mej"]);
const plain = s => String(s || "").normalize("NFKD").replace(/[̀-ͯ'’`]/g, "").toLowerCase();
const words = s => plain(s).replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(" ").filter(w => w && !/^\d+$/.test(w));
const name = s => { const w = words(s), t = w.filter(x => !TITLES.has(x)); return t.length ? t : w; };
const keyOf = w => [...w].sort().join(" ");      // the same words in any order

// edit distance in which two swapped neighbours count as one mistake (Jhon / John)
function distance(a, b) {
  const d = [Array.from({ length: b.length + 1 }, (_, j) => j)];
  for (let i = 1; i <= a.length; i++) { d[i] = [i]; for (let j = 1; j <= b.length; j++) { const c = a[i - 1] === b[j - 1] ? 0 : 1; d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + c); if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1); } }
  return d[a.length][b.length];
}
// how a name sounds, roughly: Naidoo / Naidu, Pillay / Pillai, Mohamed / Muhammed, Steven / Stephen
const sound = s => { const t = s.replace(/ph/g, "f").replace(/sch|sh/g, "s").replace(/th/g, "t").replace(/ck|[cq]/g, "k").replace(/x/g, "ks").replace(/z/g, "s").replace(/[wv]/g, "f").replace(/y/g, "i").replace(/j/g, "g"); return t.slice(0, 1) + t.slice(1).replace(/[aeiouh]/g, ""); };
const squeeze = s => s.replace(/(.)\1+/g, "$1");
function alike(a, b) {
  if (!a || !b) return 0; if (a === b) return 1; const s = 1 - distance(a, b) / Math.max(a.length, b.length);
  return squeeze(sound(a)) === squeeze(sound(b)) ? Math.max(s, Math.min(0.93, s + 0.25)) : s;
}
function given(a, b) {      // two lists of first names: a full name against an initial or a short form counts, but never as certain
  if (!a.length || !b.length) return 0; let best = alike(a.join(""), b.join(""));
  for (const x of a) for (const y of b) { const short = Math.min(x.length, y.length), v = short === 1 ? (x[0] === y[0] ? 0.72 : 0) : x !== y && short >= 3 && (x.startsWith(y) || y.startsWith(x)) ? 0.88 : alike(x, y) * 0.97; if (v > best) best = v; }
  return best;
}
// person: { first, last } from the images; other: one written name from eMD, whose word order is not fixed
function compare(person, other) {
  const f = name(person.first), l = name(person.last), o = name(other); if (!o.length || !f.length && !l.length) return { score: 0, exact: false };
  if (f.length && l.length && keyOf([...f, ...l]) === keyOf(o)) return { score: 1, exact: true };
  if (!f.length || !l.length) { const w = (f.length ? f : l).join(""), s = Math.max(alike(w, o.join("")), ...o.map(x => alike(w, x))); return { score: s >= 0.8 ? s * 0.8 : 0, exact: false }; }
  let score = 0; for (let k = 1; k < o.length; k++) for (const [g, s] of [[o.slice(0, k), o.slice(k)], [o.slice(k), o.slice(0, k)]]) for (const [ff, ll] of [[f, l], [l, f]]) { const a = alike(ll.join(""), s.join("")), b = given(ff, g); if (a >= 0.6 && b >= 0.55) score = Math.max(score, 0.55 * a + 0.45 * b); }
  return { score: Math.min(0.99, score), exact: false };
}
module.exports = { compare, name, keyOf, alike };
