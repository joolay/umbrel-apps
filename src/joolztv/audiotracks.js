// The audio tracks inside a file (ffprobe), which one should play by default (English first), and the playlist rewrite that makes the streaming server's HLS start on it.
// The picture is never touched: only the DEFAULT flag of the EXT-X-MEDIA audio lines changes. Which track is chosen is decided here and tested in test-audiotracks.js.
"use strict";
const { spawn } = require("child_process");
const ISO = { en: "eng", fr: "fra", fre: "fra", de: "deu", ger: "deu", es: "spa", it: "ita", pt: "por", ru: "rus", ja: "jpn", ko: "kor", zh: "zho", chi: "zho", nl: "nld", dut: "nld", hi: "hin", ar: "ara", tr: "tur", pl: "pol", sv: "swe", cs: "ces", cze: "ces", el: "ell", gre: "ell", he: "heb" };
const NAMES = { eng: "English", fra: "French", deu: "German", spa: "Spanish", ita: "Italian", por: "Portuguese", rus: "Russian", jpn: "Japanese", kor: "Korean", zho: "Chinese", nld: "Dutch", hin: "Hindi", ara: "Arabic", tur: "Turkish", pol: "Polish", swe: "Swedish", ces: "Czech", ell: "Greek", heb: "Hebrew" };
const lang3 = c => { c = String(c || "").toLowerCase().replace(/[^a-z].*$/, ""); return ISO[c] || (c.length === 3 ? c : ""); };
function fromTitle(t) { t = String(t || "").toLowerCase(); for (const k of Object.keys(NAMES)) if (t.indexOf(NAMES[k].toLowerCase()) >= 0) return k; return ""; }
/* ffprobe -show_streams json -> [{n: position among the audio tracks, lang: 3 letters or "", name, title, codec, ch, def}] */
function parse(j) {
  const out = []; let n = 0;
  for (const s of (j && j.streams) || []) {
    if (s.codec_type !== "audio") continue;
    const tg = s.tags || {}, lang = lang3(tg.language) || fromTitle(tg.title);
    out.push({ n: n++, lang, name: NAMES[lang] || (lang ? lang.toUpperCase() : "Unknown language"), title: String(tg.title || "").slice(0, 60), codec: s.codec_name || "", ch: s.channels || 0, def: !!(s.disposition && s.disposition.default) });
  }
  return out;
}
/* which track plays: the first one in the wanted language; else the file's own default; else the first. Returns its n, or -1 for "no change needed / no tracks". */
function pick(tracks, want) {
  if (!tracks || !tracks.length) return -1;
  const w = lang3(want || "eng"), hit = w && tracks.filter(t => t.lang === w);
  if (hit && hit.length) return (hit.filter(t => t.def)[0] || hit[0]).n;
  return (tracks.filter(t => t.def)[0] || tracks[0]).n;
}
/* master.m3u8 text -> the same text with only audio track number `n` (0-based among the audio EXT-X-MEDIA lines) flagged DEFAULT, unless `lang` finds it by LANGUAGE first */
function rewriteMaster(text, n, lang) {
  const lines = String(text).split(/\r?\n/), idx = [];
  lines.forEach((l, i) => { if (/^#EXT-X-MEDIA:/.test(l) && /TYPE=AUDIO/.test(l)) idx.push(i); });
  if (idx.length < 2) return String(text);
  let target = -1;
  if (lang) { const w = lang3(lang); idx.forEach((i, k) => { const m = /LANGUAGE="([^"]*)"/.exec(lines[i]); if (target < 0 && m && lang3(m[1]) === w) target = k; }); }
  if (target < 0) target = n >= 0 && n < idx.length ? n : -1;
  if (target < 0) return String(text);
  idx.forEach((i, k) => {
    let l = lines[i].replace(/,?DEFAULT=(YES|NO)/g, "").replace(/,?AUTOSELECT=(YES|NO)/g, "");
    lines[i] = l + ",DEFAULT=" + (k === target ? "YES" : "NO") + ",AUTOSELECT=YES";
  });
  return lines.join("\n");
}
function probe(url, { ffprobe = "ffprobe", timeout = 25000 } = {}) {
  return new Promise((ok, bad) => {
    let p; try { p = spawn(ffprobe, ["-v", "error", "-print_format", "json", "-show_streams", "-select_streams", "a", url], { stdio: ["ignore", "pipe", "ignore"] }); } catch (e) { return bad(Object.assign(new Error("ffprobe is not available"), { code: "no_ffmpeg" })); }
    const out = []; let done = false;
    const t = setTimeout(() => { if (!done) { done = true; p.kill("SIGKILL"); bad(Object.assign(new Error("timed out"), { code: "timeout" })); } }, timeout);
    p.stdout.on("data", d => out.push(d));
    p.on("error", e => { if (done) return; done = true; clearTimeout(t); bad(Object.assign(new Error(e.message), { code: e.code === "ENOENT" ? "no_ffmpeg" : "error" })); });
    p.on("close", code => { if (done) return; done = true; clearTimeout(t); if (code) return bad(Object.assign(new Error("unreadable"), { code: "unreadable" })); try { ok(parse(JSON.parse(Buffer.concat(out).toString()))); } catch (e) { bad(Object.assign(new Error("unreadable"), { code: "unreadable" })); } });
  });
}
module.exports = { parse, pick, rewriteMaster, probe, lang3, NAMES };
