"use strict";
// How alike are two people's names? Used to link image patients to eMD patients (imglink.js), and by DICOM Server (a copy of this file) to find records that
// may be one person. Nothing here decides alone: what may be linked without a person looking is decided in imglink.js.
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
  const others = (x, y) => { const p = a.filter(z => z !== x), q = b.filter(z => z !== y); if (!p.length || !q.length) return x === a[0] && y === b[0] ? 0.97 : 0.92; return p.some(m => q.some(n => m === n || Math.min(m.length, n.length) === 1 && m[0] === n[0])) ? 0.97 : 0.88; };      // Anna / Anna Beth is nearly sure; Anna Beth / Anna Carol is somebody else more often than not
  for (const x of a) for (const y of b) { const short = Math.min(x.length, y.length), v = short === 1 ? (x[0] === y[0] ? 0.72 : 0) : x !== y && short >= 3 && (x.startsWith(y) || y.startsWith(x)) ? 0.88 : alike(x, y) * others(x, y); if (v > best) best = v; }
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
// The person's name in eMD's spelling, divided over first name and surname the way the images have it. null: nothing to correct.
const tokens = s => String(s || "").replace(/\([^)]*\)/g, " ").split(/[\s,]+/).filter(x => words(x).length && !words(x).every(w => TITLES.has(w)));
const halves = t => { let k = t.length - 1; while (k > 1 && PART.has(plain(t[k - 1]))) k--; return { g: t.slice(0, k), s: t.slice(k) }; };      // eMD writes the surname last
const split = s => { const x = halves(tokens(s)); return { first: x.g.join(" "), last: x.s.join(" ") }; };
const PART = new Set(["van", "von", "der", "den", "de", "du", "da", "di", "dos", "del", "la", "le", "el", "al", "bin", "ibn", "st", "ten", "ter"]);
function spell(person, other) {
  if (compare(person, other).exact) return null; const t = tokens(other), f = name(person.first), l = name(person.last), j = x => x.join(" "), w = x => x.flatMap(words); if (!t.length) return null;
  if ((!f.length || !l.length) && f.length + l.length === 1 && t.length > 1) { const x = halves(t); return { first: j(x.g), last: j(x.s) }; }
  if (!f.length || !l.length) { const r = f.length ? { first: j(t), last: "" } : { first: "", last: j(t) }; return keyOf(f.length ? f : l) === keyOf(w(t)) ? null : r; }
  if (t.length < 2) return null; let best = { v: 0 };      // one word cannot replace a whole name
  for (let k = 1; k < t.length; k++) for (const [g, s] of [[t.slice(0, k), t.slice(k)], [t.slice(k), t.slice(0, k)]]) { const v = 0.55 * alike(l.join(""), w(s).join("")) + 0.45 * given(f, w(g)); if (v > best.v + 1e-9) best = { v, g, s }; }
  if (best.g && best.g[0] === t[0]) { while (best.g.length > 1 && PART.has(plain(best.g[best.g.length - 1]))) best = { ...best, g: best.g.slice(0, -1), s: [best.g[best.g.length - 1], ...best.s] }; }
  if (best.v < 0.6) best = halves(t);      // another name altogether
  const fewer = w(best.g).every(x => f.some(y => x === y || x.length === 1 && y[0] === x)), same = keyOf(w(best.s)) === keyOf(l);      // eMD has only an initial or fewer first names: that is less, not a better spelling
  const r = { first: fewer ? person.first : j(best.g), last: same ? person.last : j(best.s) }; return r.first === person.first && r.last === person.last || r.first.length > 60 || r.last.length > 60 ? null : r;
}
module.exports = { compare, name, keyOf, alike, spell, split, distance, sounds: s => squeeze(sound(s)) };
