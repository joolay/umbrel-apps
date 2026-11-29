// node test-audiotracks.js : English is picked by default, the playlist rewrite flags the right track, nothing else changes.
"use strict";
const A = require("./audiotracks");
let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("FAIL", m); } else console.log("ok  ", m); };
const probeJson = { streams: [
  { codec_type: "audio", codec_name: "ac3", channels: 6, tags: { language: "fre" }, disposition: { default: 1 } },
  { codec_type: "audio", codec_name: "eac3", channels: 6, tags: { language: "eng" }, disposition: { default: 0 } },
  { codec_type: "audio", codec_name: "aac", channels: 2, tags: { language: "ger" }, disposition: { default: 0 } } ] };
const t = A.parse(probeJson);
ok(t.length === 3 && t[0].lang === "fra" && t[1].lang === "eng" && t[1].name === "English", "tracks parsed with 3-letter languages");
ok(A.pick(t, "eng") === 1, "English is chosen even when French is the file's default");
ok(A.pick(t, "") === 1, "no preference given means English");
ok(A.pick(t, "deu") === 2, "another wanted language is found");
ok(A.pick(A.parse({ streams: [{ codec_type: "audio", tags: { language: "fre" }, disposition: { default: 1 } }, { codec_type: "audio", tags: { language: "ger" } }] }), "eng") === 0, "no English track: the file's own default stays");
ok(A.parse({ streams: [{ codec_type: "audio", tags: { title: "English 5.1" } }] })[0].lang === "eng", "language found from the track title when the tag is missing");
ok(A.pick([], "eng") === -1, "no audio tracks: nothing to pick");
const m = ['#EXTM3U', '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="fre",LANGUAGE="fre",DEFAULT=YES,AUTOSELECT=YES,URI="audio-0.m3u8"', '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="eng",LANGUAGE="eng",URI="audio-1.m3u8"', '#EXT-X-STREAM-INF:BANDWIDTH=1,AUDIO="a"', 'video-0.m3u8'].join("\n");
const r = A.rewriteMaster(m, 1, "eng").split("\n");
ok(/LANGUAGE="fre".*DEFAULT=NO/.test(r[1]) && /LANGUAGE="eng".*DEFAULT=YES/.test(r[2]) && r[3] === "#EXT-X-STREAM-INF:BANDWIDTH=1,AUDIO=\"a\"" && r[4] === "video-0.m3u8", "playlist: English flagged default, other lines untouched");
ok(!/DEFAULT=YES.*DEFAULT/.test(r[2]) && (r[2].match(/DEFAULT=/g) || []).length === 1, "a flag is never written twice");
const m2 = m.replace(/LANGUAGE="[a-z]+",/g, "");
ok(/NAME="eng".*DEFAULT=YES/.test(A.rewriteMaster(m2, 1, "eng").split("\n")[2]), "no LANGUAGE attribute: the track number decides");
ok(A.rewriteMaster("#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,LANGUAGE=\"eng\",URI=\"a\"", 0, "eng") === "#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,LANGUAGE=\"eng\",URI=\"a\"", "a single track is left alone");
console.log(fails ? fails + " FAILED" : "ALL PASSED"); process.exit(fails ? 1 : 0);
