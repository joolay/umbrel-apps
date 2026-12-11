"use strict";
// Newsroom's feed engine: fetches RSS/Atom feeds on a schedule, parses them with no dependencies, and decodes
// Google News article links (the feed only carries news.google.com/rss/articles/<id>; the real address is fetched
// from Google when an article is opened and then cached, because the signature changes on every request).
// Cache lives in <dataDir>/cache/<source>.json so the app starts instantly and survives restarts.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
// The built-in sources. "gnews" sources are Google News feeds (top stories or site: queries); their items
// need link decoding, and every item names its real publisher in <source>.
// "group" splits the front page: "za" sources make up the Front tab, "global" ones the Global tab.
const DEFAULTS = [
  { id: "top", name: "Top stories", kind: "gnews", url: "https://news.google.com/rss?hl=en-ZA&gl=ZA&ceid=ZA:en", group: "za", fixed: true },
  { id: "iol", name: "IOL", kind: "rss", url: "https://www.iol.co.za/rss/", site: "https://www.iol.co.za", group: "za", fixed: true },
  { id: "news24", name: "News24", kind: "gnews", url: "https://news.google.com/rss/search?q=when:2d+site:news24.com&hl=en-ZA&gl=ZA&ceid=ZA:en", site: "https://www.news24.com", group: "za", fixed: true },
  { id: "timeslive", name: "TimesLIVE", kind: "gnews", url: "https://news.google.com/rss/search?q=when:2d+site:timeslive.co.za&hl=en-ZA&gl=ZA&ceid=ZA:en", site: "https://www.timeslive.co.za", group: "za", fixed: true },
  { id: "ewn", name: "EWN", kind: "gnews", url: "https://news.google.com/rss/search?q=when:2d+site:ewn.co.za&hl=en-ZA&gl=ZA&ceid=ZA:en", site: "https://www.ewn.co.za", group: "za", fixed: true },
  { id: "sabc", name: "SABC News", kind: "gnews", url: "https://news.google.com/rss/search?q=when:2d+site:sabcnews.com&hl=en-ZA&gl=ZA&ceid=ZA:en", site: "https://www.sabcnews.com", group: "za", fixed: true },
  { id: "citizen", name: "The Citizen", kind: "rss", url: "https://www.citizen.co.za/feed/", site: "https://www.citizen.co.za", group: "za", fixed: true },
  { id: "mg", name: "Mail & Guardian", kind: "rss", url: "https://mg.co.za/rss/", site: "https://mg.co.za", group: "za", fixed: true },
  { id: "world", name: "Top stories", kind: "gnews", url: "https://news.google.com/rss/headlines/section/topic/WORLD?hl=en-GB&gl=GB&ceid=GB:en", group: "global", fixed: true },
  { id: "iol-world", name: "IOL World", kind: "rss", url: "https://iol.co.za/rss/iol/news/world/", site: "https://www.iol.co.za", group: "global", fixed: true },
  { id: "news24-world", name: "News24 World", kind: "gnews", url: "https://news.google.com/rss/search?q=when:7d+site:news24.com/world&hl=en-ZA&gl=ZA&ceid=ZA:en", site: "https://www.news24.com", group: "global", fixed: true },
  { id: "timeslive-world", name: "TimesLIVE World", kind: "gnews", url: "https://news.google.com/rss/search?q=when:7d+site:timeslive.co.za/news/world&hl=en-ZA&gl=ZA&ceid=ZA:en", site: "https://www.timeslive.co.za", group: "global", fixed: true },
  { id: "ewn-world", name: "EWN World", kind: "page", url: "https://www.ewn.co.za/topics/World", site: "https://www.ewn.co.za", group: "global", fixed: true },
  { id: "zeteo", name: "Zeteo", kind: "rss", url: "https://zeteo.substack.com/feed", site: "https://www.zeteo.com", group: "global", fixed: true },
  { id: "aljazeera", name: "Al Jazeera", kind: "rss", url: "https://www.aljazeera.com/xml/rss/all.xml", site: "https://www.aljazeera.com", group: "global", fixed: true }
];

// Subjects under the source selector, fetched only when someone picks one. Each tab has its own edition.
const TOPICS = [
  { id: "politics", name: "Politics", query: "world+politics" },
  { id: "business", name: "Business", section: "BUSINESS" },
  { id: "sport", name: "Sport", section: "SPORTS" },
  { id: "technology", name: "Technology", section: "TECHNOLOGY" },
  { id: "entertainment", name: "Entertainment", section: "ENTERTAINMENT", local: "(entertainment+OR+music+OR+film+OR+celebrity)" },
  { id: "health", name: "Health", section: "HEALTH" },
  { id: "science", name: "Science", section: "SCIENCE" }
];
// Front is for South African news (owner, 1.0.5): Google News mixes in publishers from everywhere, so on that tab
// its subjects search South African sites only, and anything else it slips in is dropped.
const SA_SITES = ["za", "news24.com", "sabcnews.com", "enca.com"];
const SA_QUERY = "(" + SA_SITES.map(s => "site:" + s).join("+OR+") + ")";
// Built-in sources added after people had already ticked their list: each starts ticked, until they untick it.
const ADDED = ["world", "iol-world", "news24-world", "timeslive-world", "ewn-world", "citizen", "mg"];
function withNewSources(prefs) {
  const have = prefs && Array.isArray(prefs.sources) ? prefs.sources : [];
  const missing = ADDED.filter(id => !have.includes(id) && !((prefs && prefs.known) || []).includes(id));
  return have.length && missing.length ? { ...prefs, sources: have.concat(missing) } : prefs;
}
function isSouthAfrican(address) {
  let host = "";
  try { host = new URL(address).hostname.toLowerCase(); } catch { return false; }
  return SA_SITES.some(s => host === s || host.endsWith("." + s));
}
const EDITION = { za: "hl=en-ZA&gl=ZA&ceid=ZA:en", global: "hl=en-GB&gl=GB&ceid=GB:en" };
function topicSource(group, id) {
  const t = TOPICS.find(x => x.id === id), ed = EDITION[group];
  if (!t || !ed) return null;
  const url = group === "za" ? "https://news.google.com/rss/search?q=when:7d+" + (t.local || id) + "+" + SA_QUERY + "&" + ed
    : t.section ? "https://news.google.com/rss/headlines/section/topic/" + t.section + "?" + ed
    : "https://news.google.com/rss/search?q=when:2d+" + t.query + "&" + ed;
  return { id: "t-" + group + "-" + id, name: t.name, kind: "gnews", url, group };
}

const sha1 = s => crypto.createHash("sha1").update(String(s)).digest("hex");
const entities = s => String(s == null ? "" : s)
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
  .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&nbsp;/g, " ")
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const cdata = s => { const m = /^<!\[CDATA\[([\s\S]*)\]\]>$/m.exec(String(s == null ? "" : s).trim()); return m ? m[1] : String(s == null ? "" : s); };
const entities2 = s => entities(entities(s));   // Google News double-encodes (&amp;nbsp;), so decode twice
const text = (xml, tag) => { const m = new RegExp("<" + tag + "(?:\\s[^>]*)?>([\\s\\S]*?)</" + tag + ">", "i").exec(xml); return m ? entities2(cdata(m[1])).trim() : ""; };
const attr = (xml, tag, name) => { const m = new RegExp("<" + tag + "[^>]*\\b" + name + '="([^"]*)"', "i").exec(xml); return m ? entities(m[1]) : ""; };

module.exports = function makeFeeds({ dataDir, fetchImpl, now = Date.now, everyMs = 15 * 60000, log = () => {} }) {
  const doFetch = fetchImpl || ((u, o) => fetch(u, o));
  const dir = path.join(path.resolve(dataDir), "cache");
  const gnewsFile = path.join(path.resolve(dataDir), "gnews-urls.json");
  try { fs.mkdirSync(dir, { recursive: true }); } catch { /* read-only data folder: caches live until restart */ }
  let gnewsUrls = {};         // google id -> { url, at }: decoded article addresses
  try { gnewsUrls = JSON.parse(fs.readFileSync(gnewsFile, "utf8")); } catch { /* first start */ }
  const timers = new Map();   // running refreshes, so a burst of requests triggers one fetch
  const pending = new Map();  // decoding in flight, at most one per article id

  function saveGnews() { try { fs.writeFileSync(gnewsFile, JSON.stringify(gnewsUrls)); } catch { /* best effort */ } }

  // ---- fetching ----
  async function get(url, timeoutMs, accept) {
    const r = await doFetch(url, { headers: { "user-agent": UA, accept: accept || "text/html,application/xhtml+xml,*/*;q=0.8", "accept-language": "en-US,en;q=0.9" }, redirect: "follow", signal: AbortSignal.timeout(timeoutMs || 20000) });
    return r;
  }

  // ---- Google News decoding ----
  // 1) the article page holds a short-lived signature (data-n-a-sg / -ts);
  // 2) one batchexecute call trades id + signature for the publisher's real address.
  async function decodeGnews(id) {
    const key = String(id).replace(/^.*\//, "").split("?")[0];
    if (gnewsUrls[key] && now() - gnewsUrls[key].at < 30 * 86400e3) return gnewsUrls[key].url;
    if (pending.has(key)) return pending.get(key);
    const p = (async () => {
      let url = "";
      const once = async () => {
      try {
        const page = await get("https://news.google.com/rss/articles/" + key + "?hl=en-ZA&gl=ZA&ceid=ZA:en", 15000);
        const html = await page.text();
        const sg = /data-n-a-sg="([^"]+)"/.exec(html), ts = /data-n-a-ts="([^"]+)"/.exec(html);
        if (sg && ts) {
          const payload = JSON.stringify(["garturlreq", [["X", "X", ["X", "X"], null, null, 1, 1, "US:en", null, 1, null, null, null, null, null, 0, 1], "X", "X", 1, [1, 1, 1], 1, 1, null, 0, 0, null, 0], key, +ts[1], sg[1]]);
          const r = await doFetch("https://news.google.com/_/DotsSplashUi/data/batchexecute", {
            method: "POST", headers: { "content-type": "application/x-www-form-urlencoded;charset=UTF-8", "user-agent": UA },
            body: "f.req=" + encodeURIComponent(JSON.stringify([[["Fbv4je", payload, null, "generic"]]])), signal: AbortSignal.timeout(15000)
          });
          if (r.ok) {
            const txt = await r.text();
            // the row holds ["garturlres","<real url>",...]; the URL may carry escaped slashes
            const m = /garturlres[\s\S]{0,6}?((?:https?:)?\\?\/?\\?\/(?:[^"\\]|\\[^"]){10,})/.exec(txt);   // URL may be https:\/\/ (escaped) or https:// (plain)
            if (m) { try { url = JSON.parse('"' + m[1] + '"'); } catch { /* malformed row */ } if (!/^https?:\/\//.test(url)) url = m[1]; }
            if (!url && m) { url = /^https?:\/\//.test(m[1]) ? m[1] : ""; }   // already unescaped by the same capture
          }
        }
      } catch (e) { log("google news decode: " + e.message); }
      return url; };
      url = await once();
      if (!url) { await new Promise(ok => setTimeout(ok, 4000)); url = await once(); }   // Google throttles bursts: one retry after a pause
      if (url) { gnewsUrls[key] = { url, at: now() }; if (Object.keys(gnewsUrls).length > 2000) for (const k of Object.keys(gnewsUrls).slice(0, 500)) delete gnewsUrls[k]; saveGnews(); }
      return url;
    })();
    pending.set(key, p);
    try { return await p; } finally { pending.delete(key); }
  }
  const gnewsId = u => /^https:\/\/news\.google\.com\/rss\/articles\/([\w-]+)/.exec(String(u)) && RegExp.$1;
  async function resolveUrl(u) {
    const id = gnewsId(u);
    return id ? (await decodeGnews(id)) || u : String(u || "");
  }

  // ---- parsing (RSS 2.0 and Atom, no dependencies) ----
  function parseFeed(xml) {
    const items = [];
    const blocks = xml.split(/<item(?:\s[^>]*)?>/i).slice(1);
    if (blocks.length) {
      for (const raw of blocks) {
        const it = raw.split(/<\/item>/i)[0];
        const title = text(it, "title");
        let link = text(it, "link");
        if (!/^https?:\/\//.test(link)) { const alt = /<guid[^>]*>(https?:\/\/[^<]+)<\/guid>/i.exec(it); if (alt) link = entities(alt[1]); }
        if (!title || !link) continue;
        if (/^https?:\/\/(www\.)?mg\.co\.za\/partner-content\//i.test(link)) continue;   // paid placements, not news
        let content = "";
        const ce = /<content:encoded>([\s\S]*?)<\/content:encoded>/i.exec(it);
        if (ce) content = cdata(ce[1]);
        const desc = /<description>([\s\S]*?)<\/description>/i.exec(it);
        const summary = desc ? entities2(cdata(desc[1])).replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim() : "";
        let image = attr(it, "media:content", "url") || attr(it, "media:thumbnail", "url") || attr(it, "enclosure", "url") || "";
        if (!image) { const mi = /<media:content[^>]*url="([^"]+)"/i.exec(it) || /<enclosure[^>]*url="([^"]+)"/i.exec(it); image = mi ? entities(mi[1]) : ""; }
        const pub = text(it, "pubDate") || text(it, "dc:date") || "";
        const author = text(it, "dc:creator") || text(it, "author");
        const sourceName = text(it, "source"), sourceUrl = attr(it, "source", "url");
        if (sourceName && isPage(stripPublisher(title, sourceName))) continue;
        items.push(mkItem({ title, url: link, published: pub, author, summary, image, content, sourceName, sourceUrl }));
      }
      return { items };
    }
    // Atom
    for (const raw of xml.split(/<entry(?:\s[^>]*)?>/i).slice(1)) {
      const it = raw.split(/<\/entry>/i)[0];
      const title = text(it, "title");
      let link = attr(it, "link", "href");
      if (!link) { const m = /<link[^>]*rel="alternate"[^>]*href="([^"]+)"/i.exec(it); if (m) link = entities(m[1]); }
      if (!title || !link) continue;
      const content = text(it, "content") || text(it, "summary");
      const summary = (text(it, "summary") || content).replace(/<[^>]+>/g, "").trim();
      const pub = text(it, "published") || text(it, "updated");
      const author = text(it, "author").replace(/<[^>]+>/g, "").trim() || text(it, "name");
      const image = attr(it, "media:thumbnail", "url") || attr(it, "media:content", "url");
      items.push(mkItem({ title, url: link, published: pub, author, summary, image, content, sourceName: "" }));
    }
    return { items };
  }
  // A section page with no feed (EWN World): headings that link to a dated story, /2026/12/09/slug. The page gives
  // no time of day, so a story counts as midday that day, and the page's own order breaks ties.
  function parsePage(html, base) {
    const items = [], seen = new Set();
    const re = /<h[1-6][^>]*>\s*<a[^>]*href="((?:https?:\/\/[^"\/]+)?\/(20\d\d)\/(\d\d)\/(\d\d)\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
    for (let m; (m = re.exec(html)); ) {
      const title = entities2(m[5].replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
      const url = new URL(m[1], base).href;
      if (!title || seen.has(url)) continue;
      seen.add(url);
      const midday = Date.parse(m[2] + "-" + m[3] + "-" + m[4] + "T12:00:00+02:00") - items.length * 1000;
      items.push(mkItem({ title, url, published: new Date(Math.min(midday, now())).toUTCString(), author: "", summary: "", image: "", content: "", sourceName: "" }));
    }
    return { items };
  }
  // Google News items ("Top stories" and site: queries): the title is "Headline - Publisher" and the
  // description only repeats the headline with the publisher name - strip both so the tiles read cleanly.
  const stripPublisher = (title, publisher) => {
    let t = title.replace(/\s+/g, " ").trim();
    if (publisher) {
      const esc = String(publisher).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      t = t.replace(new RegExp("\\s*[-\u2013\u2014|]?\\s*" + esc + "\\s*$", "i"), "").trim();
    }
    return t;
  };
  // Google News site searches also return topic and author pages ("diesel price", "Tamika van As"): not stories.
  const isPage = t => t.split(/\s+/).length < 4 || t === t.toLowerCase() || /latest .*news|news headlines/i.test(t) || /(bedroom|property|apartment|house|flat)\b.*\b(for sale|to rent|for rent) in /i.test(t);   // property adverts
  const mkItem = o => ({
    id: sha1(o.url),
    title: stripPublisher(o.title, o.sourceName),
    url: o.url,
    published: o.published ? new Date(o.published).getTime() || 0 : 0,
    author: (o.author || "").replace(/\s+/g, " ").trim(),
    summary: o.sourceName ? "" : o.summary.slice(0, 600),   // a gnews description is only the headline again
    image: o.image || "",
    content: o.content || "",
    sourceName: o.sourceName || "",
    sourceUrl: o.sourceUrl || ""
  });

  // ---- sources and caching ----
  const sourcesOf = prefs => {
    const out = DEFAULTS.slice();
    for (const c of (prefs && Array.isArray(prefs.custom) ? prefs.custom : [])) {
      if (c && /^https?:\/\//.test(c.url || "") && c.name) out.push({ id: "c-" + sha1(c.url).slice(0, 10), name: String(c.name).slice(0, 40), kind: "rss", url: c.url, site: c.url.replace(/^(https?:\/\/[^/]+).*/, "$1"), group: "za", custom: true });
    }
    return out;
  };
  const cacheFile = s => path.join(dir, s.id + ".json");
  function loadCache(s) {
    try { const j = JSON.parse(fs.readFileSync(cacheFile(s), "utf8")); if (j && Array.isArray(j.items)) return j; } catch {}
    return null;
  }
  function refresh(s) {
    if (timers.has(s.id)) return timers.get(s.id);
    const p = (async () => {
      let j = null;
      try {
        const r = await get(s.url, 20000, "application/rss+xml, application/atom+xml, application/xml, text/xml, */*");
        if (r.ok) j = s.kind === "page" ? parsePage(await r.text(), s.url) : parseFeed(await r.text());
        if (j && !j.items.length && s.kind === "page") j = null;   // a redesigned page: keep what we had
      } catch (e) { log("feed " + s.id + ": " + e.message); }
      const out = { fetchedAt: now(), items: j ? j.items.slice(0, 60) : (loadCache(s) || { items: [] }).items };
      try { fs.writeFileSync(cacheFile(s), JSON.stringify(out)); } catch { /* read-only */ }
      return out;
    })();
    timers.set(s.id, p);
    p.catch(() => {}).then(() => timers.delete(s.id));
    return p;
  }
  // Fresh enough for five minutes; a stale cache is served at once and refreshed in the background.
  function cached(s, force) {
    const c = loadCache(s);
    if (force) { refresh(s); return c; }
    if (!c || now() - c.fetchedAt > Math.min(everyMs, 5 * 60000)) refresh(s);
    return c;
  }

  // For a person's own refresh: wait for their sources to answer, but never longer than ms.
  function refreshNow(prefs, ms = 10000) {
    const on = prefs && Array.isArray(prefs.sources) && prefs.sources.length ? new Set(prefs.sources) : null;
    let t;
    return Promise.race([Promise.allSettled(sourcesOf(prefs).filter(s => !on || on.has(s.id)).map(refresh)), new Promise(r => { t = setTimeout(r, ms); })]).then(() => clearTimeout(t));
  }
  function state(prefs, force) {
    const sources = sourcesOf(prefs);
    const enabled = new Set(prefs && Array.isArray(prefs.sources) && prefs.sources.length ? prefs.sources : sources.map(s => s.id));
    const bySource = {};
    const merged = [];
    for (const s of sources) {
      if (!enabled.has(s.id)) continue;
      const c = cached(s, force);
      const items = decorate(s, c);
      bySource[s.id] = items;
      for (const it of items) merged.push(it);
    }
    merged.sort((a, b) => (b.published || 0) - (a.published || 0));
    const items = merged.slice(0, 150);
    // a busy source must not push a quiet one (like SABC) off the page: keep every source's 8 newest in view
    for (const id of Object.keys(bySource)) for (const it of bySource[id].slice(0, 8)) if (!items.some(x => x.url === it.url)) items.push(it);
    items.sort((a, b) => (b.published || 0) - (a.published || 0));
    return { sources, bySource, items: items.slice(0, 200), enabled: [...enabled] };
  }

  const local = s => it => !(s.kind === "gnews" && s.group === "za" && it.sourceUrl && !isSouthAfrican(it.sourceUrl));
  const decorate = (s, c) => ((c && c.items) || []).filter(local(s)).map(it => ({ ...it, source: s.id, sourceName: it.sourceName || s.name, kind: s.kind, site: s.site || "", group: s.group || "za" }));
  // One subject's headlines, newest first. Waits for the first fetch; afterwards the cache answers at once.
  async function topic(group, id, force) {
    const s = topicSource(group, id);
    if (!s) return null;
    let c = loadCache(s);
    if (force || !c || !c.items.length) c = await refresh(s); else cached(s);
    return decorate(s, c).sort((a, b) => (b.published || 0) - (a.published || 0));
  }
  // The feed item behind an address, wherever it was listed.
  function find(url, prefs) {
    for (const s of sourcesOf(prefs).concat(Object.keys(EDITION).flatMap(g => TOPICS.map(t => topicSource(g, t.id))))) {
      const it = decorate(s, loadCache(s)).find(x => x.url === url);
      if (it) return it;
    }
    return null;
  }

  // Startup: refresh everything once, then on the schedule. Stale caches (if any) are served meanwhile.
  const start = prefs => {
    for (const s of sourcesOf(prefs)) refresh(s).catch(() => {});
    const tick = () => { for (const s of sourcesOf(prefs)) { const c = loadCache(s); if (!c || now() - c.fetchedAt > everyMs - 60000) refresh(s).catch(() => {}); } };
    const t = setInterval(tick, everyMs);
    if (t.unref) t.unref();
  };

  return { DEFAULTS, ADDED, withNewSources, TOPICS, topic, find, sourcesOf, state, refreshNow, refresh, start, resolveUrl, decodeGnews, parseFeed, parsePage, _entities: entities };
};
