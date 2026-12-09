"use strict";
// Live smoke test (run by hand, not in npm test): fetches real feeds and reads real articles end to end.
const os = require("os"), fs = require("fs"), path = require("path");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "newsroom-live-"));
const feeds = require("./feeds")({ dataDir: tmp, log: m => console.log("  [feeds] " + m) });
const reader = require("./reader")({ resolveUrl: feeds.resolveUrl, log: m => console.log("  [reader] " + m) });

(async () => {
  const grab = async (id, n) => {
    const src = feeds.DEFAULTS.find(s => s.id === id);
    await feeds.refresh(src);
    const st = feeds.state({});
    return { src, items: (st.bySource[id] || []).slice(0, n) };
  };
  for (const id of ["iol", "sabc", "top", "news24"]) {
    try {
      const { src, items } = await grab(id, 2);
      console.log("== " + id + ": " + items.length + " items; first: " + (items[0] && items[0].title.slice(0, 70)));
      if (!items.length) continue;
      for (const it of items.slice(0, 2)) {
        const art = await reader.read(it.url, it);
        const ps = art.blocks.filter(b => b.t === "p").length, imgs = art.blocks.filter(b => b.t === "img").length;
        console.log("   " + it.url.slice(0, 75));
        console.log("   -> " + (art.status || "?") + " | textLen " + art.textLen + " | " + ps + " paras, " + imgs + " imgs | hero " + (art.hero ? "yes" : "NO") + " | title: " + art.title.slice(0, 50));
      }
    } catch (e) { console.log("== " + id + " ERROR: " + e.message); }
  }
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
