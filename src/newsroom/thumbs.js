"use strict";
// A picture for every tile. Google News feeds carry none, so the publisher's page is asked for its share picture
// (og:image) the first time a tile comes into view. Answers are remembered on disk; a miss is retried after an hour.
const fs = require("fs");
const path = require("path");

module.exports = function makeThumbs({ dataDir, pageImage, now = Date.now, limit = 3, log = () => {} } = {}) {
  const file = path.join(path.resolve(dataDir || "."), "thumbs.json");
  let known = {};   // article url -> { img, at }
  try { known = JSON.parse(fs.readFileSync(file, "utf8")); } catch { /* first start */ }
  const pending = new Map(), waiting = [];
  let running = 0, saveTimer = null;
  const save = () => {
    if (saveTimer) return;
    saveTimer = setTimeout(() => { saveTimer = null; try { fs.writeFileSync(file, JSON.stringify(known)); } catch { /* best effort */ } }, 2000);
    if (saveTimer.unref) saveTimer.unref();
  };
  const next = () => { while (running < limit && waiting.length) { running++; waiting.pop()(); } };   // newest request first: it is what is on screen

  function find(url) {
    const hit = known[url];
    if (hit && (hit.img || now() - hit.at < 3600e3)) return Promise.resolve(hit.img);
    if (pending.has(url)) return pending.get(url);
    const p = new Promise(done => {
      waiting.push(async () => {
        let img = "";
        try { img = (await pageImage(url)) || ""; } catch (e) { log("thumbnail: " + e.message); }
        known[url] = { img, at: now() };
        const keys = Object.keys(known);
        if (keys.length > 3000) for (const k of keys.slice(0, 500)) delete known[k];
        save(); pending.delete(url); running--; done(img); next();
      });
    });
    pending.set(url, p);
    next();
    return p;
  }

  const xml = s => String(s || "").replace(/[<>&"']/g, c => "&#" + c.charCodeAt(0) + ";");
  // When a publisher gives no picture at all, the tile still gets one: the publisher's name on the app's colours.
  const placeholder = name => '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 90" preserveAspectRatio="xMidYMid slice"><defs><linearGradient id="g" x2="1" y2="1"><stop stop-color="#1d4ed8"/><stop offset="1" stop-color="#60a5fa"/></linearGradient></defs><rect width="160" height="90" fill="url(#g)"/><text x="80" y="50" text-anchor="middle" font-family="system-ui,sans-serif" font-size="13" font-weight="700" fill="#fff">' + xml(String(name || "News").slice(0, 14)) + "</text></svg>";

  return { find, placeholder };
};
