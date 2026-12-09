"use strict";
// Newsroom's reader: turns a publisher's article page (or a feed's full content) into clean, readable blocks
// of text and photos - no ads, cookie banners, sign-in walls, auto-playing videos or tracker pixels, because
// only the article itself is kept and every picture is served through the app's own image proxy.
// Extraction order, best first:
//   1. the feed's full content (content:encoded) when the feed carries the whole article (SABC does);
//   2. JSON-LD articleBody (structured data on the page);
//   3. the page's escaped Next.js/RSC payload holding the body text with \n\n paragraphs (IOL);
//   4. the rendered HTML: the main article block's paragraphs and figures (News24 and most publishers).
const crypto = require("crypto");
const { execFile } = require("child_process");

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const sha1 = s => crypto.createHash("sha1").update(String(s)).digest("hex");
const MAX_HTML = 4 * 1024 * 1024;

const NOISE = /newsletter|subscribe|signup|sign-up|related|advert|sidebar|footer|cookie|banner|share|social|comment|promo|paywall|breadcrumbs?-|masthead|__|hidden|skip/;

module.exports = function makeReader({ fetchImpl, resolveUrl = async u => u, log = () => {} }) {
  const doFetch = fetchImpl || ((u, o) => fetch(u, o));

  // ---- small HTML helpers (no dependencies) ----
  const decodeEnt = s => String(s == null ? "" : s)
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  const stripTags = s => decodeEnt(String(s).replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
  const clean = s => decodeEnt(String(s).replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();

  // Absolute URL for a possibly relative image address.
  function absUrl(u, base) {
    try { return new URL(decodeEnt(String(u || "").trim()), base || "http://x/").href; } catch { return ""; }
  }
  // <img> attributes often hide the real picture in data-src / srcset / data-lazy; find something fetchable.
  function imgSrc(tag, base) {
    for (const a of ["data-src", "data-original", "data-lazy-src", "data-srcset", "srcset", "src"]) {
      const m = new RegExp("\\b" + a + '="([^"]+)"', "i").exec(tag);
      if (!m) continue;
      let v = decodeEnt(m[1]).trim().split(",")[0].trim().split(/\s+/)[0];   // srcset: take the first candidate
      if (!/^https?:\/\//i.test(v)) v = absUrl(v, base);
      if (/^https?:\/\//i.test(v) && !/\.svg($|\?)/i.test(v) && !/sprite|logo|icon|placeholder|1x1|pixel|blank|spacer/i.test(v)) return v;
    }
    return "";
  }

  // ---- block builders ----
  // A block is one of:  { t:"p", html }  { t:"h", html }  { t:"q", html }  { t:"img", src, alt, cap }
  const proxied = (u, ref) => "/api/img?u=" + encodeURIComponent(u) + (ref ? "&r=" + encodeURIComponent(ref) : "");
  function imgBlock(tag, base, ref) {
    const src = imgSrc(tag, base);
    if (!src) return null;
    let cap = "";
    const fig = /<figcaption[^>]*>([\s\S]*?)<\/figcaption>/i.exec(tag);
    if (fig) cap = clean(fig[1]).slice(0, 300);
    const alt = decodeEnt(/(?:\balt)="([^"]*)"/i.exec(tag) ? /(?:\balt)="([^"]*)"/i.exec(tag)[1] : "");
    return { t: "img", src: proxied(src, ref), raw: src, alt: (alt || cap || "").slice(0, 200), cap };
  }
  // A paragraph of inline HTML: keep only em/strong/b/i/a/br, drop every other tag and attribute.
  function para(html) {
    let s = String(html)
      .replace(/<script[\s\S]*?<\/script>/gi, "").replace(/<style[\s\S]*?<\/style>/gi, "")
      .replace(/<\/?(?!\/?(a|em|strong|b|i|br)\b)[a-z][a-z0-9-]*[^>]*>/gi, " ")   // drop all tags except the inline set
      .replace(/<a\s[^>]*href="([^"]*)"[^>]*>/gi, (m, h) => /^https?:\/\//i.test(h) ? '<a data-href="' + h.replace(/"/g, "&quot;") + '">' : " ")
      .replace(/\s+/g, " ").trim();
    const text = stripTags(s);
    if (!text || text.length < 2) return null;
    return { t: "p", html: s.slice(0, 6000) };
  }
  function fromText(text) {   // plain body text with \n\n paragraphs (JSON-LD, RSC payloads)
    const out = [];
    for (let raw of String(text).split(/\n{2,}|\r\n\r\n/)) {
      if (raw.length > 4200 && /\./.test(raw)) raw = raw.replace(/([.!?])\s+(?=[A-Z"“'])/g, "$1\n");   // one huge block: break it into sentences
      const p = raw.replace(/\s+/g, " ").trim();
      if (p.length < 2) continue;
      if (p.length < 80 && !/[.!?…]$/.test(p)) out.push({ t: "h", html: clean(p).slice(0, 200) });
      else { const b = para(clean(p)); if (b) out.push(b); }
    }
    return out;
  }
  function fromFeedHtml(html, base, ref) {   // content:encoded / Atom content: full article HTML
    return walkHtml(String(html).replace(/<!--[\s\S]*?-->/g, ""), base, ref);
  }

  // The element walker: paragraphs, headings, figures and quotes in document order.
  function walkHtml(body, base, ref) {
    const out = [];
    // self-closing <img> first, then paired elements (so an opening tag is never eaten on its own)
    const re = /<img[^>]*\/?>|<(p|h2|h3|figure|blockquote)[^>]*>([\s\S]*?)<\/\1>/gi;
    let m;
    while ((m = re.exec(body)) && out.length < 220) {
      if (m[1]) {   // paired element
        const tag = m[1].toLowerCase(), inner = m[2];
        if (tag === "p") {
          const t = clean(inner);
          if (NOISE.test(t) && t.length < 120) continue;
          const b = para(inner);
          if (b) out.push(b);
        } else if (tag === "h2" || tag === "h3") {
          const t = clean(inner);
          if (t && t.length < 120 && !NOISE.test(t)) out.push({ t: "h", html: t.slice(0, 200) });
        } else if (tag === "blockquote") {
          const b = para(inner); if (b) out.push({ t: "q", html: b.html.slice(0, 2000) });
        } else {
          const b = imgBlock(m[0], base, ref); if (b) out.push(b);
        }
      } else {
        const b = imgBlock(m[0], base, ref); if (b) out.push(b);
      }
    }
    return out;
  }

  // The rendered-HTML extractor: walk the likely article containers plus the whole page, and keep the
  // one whose paragraphs give the most real text (some pages carry an empty <article>, like News24).
  function fromPageHtml(html, base, ref) {
    let h = String(html)
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/<(script|style|noscript|svg|iframe|form|nav|header|footer|aside|button|select|template)[\s\S]*?<\/\1>/gi, "");
    const cands = [];
    let m;
    const articleRe = /<article[^>]*>/gi;
    while ((m = articleRe.exec(h)) && cands.length < 12) cands.push(h.slice(m.index, m.index + 400000).split("</article>")[0]);
    for (const marker of ["article-body", "article__body", "article_body", "story-body", "storyBody", "post-content", "entry-content", "articleBody", "article-content", "c-entry-content", "article__content"]) {
      const i = h.indexOf(marker);
      if (i > -1) cands.push(h.slice(Math.max(0, i - 200), i + 400000));
    }
    let best = null, bestLen = 0;
    for (const c of cands) {
      const blocks = walkHtml(c, base, ref);
      const len = blocks.filter(b => b.t === "p").reduce((n, b) => n + stripTags(b.html).length, 0);
      if (len > bestLen) { bestLen = len; best = blocks; }
    }
    // nothing usable in the containers: walk the whole page (the noise filter drops menus and banners)
    if (bestLen < 600) { const blocks = walkHtml(h, base, ref); const len = blocks.filter(b => b.t === "p").reduce((n, b) => n + stripTags(b.html).length, 0); if (len > bestLen) best = blocks; }
    return best || [];
  }

  // ---- metadata ----
  function meta(html, prop) {
    const m = new RegExp('<meta[^>]*(?:property|name)="' + prop + '"[^>]*content="([^"]*)"', "i").exec(html) ||
      new RegExp('<meta[^>]*content="([^"]*)"[^>]*(?:property|name)="' + prop + '"', "i").exec(html);
    return m ? decodeEnt(m[1]).trim() : "";
  }
  function ldJson(html) {
    const out = [];
    const re = /<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi;
    let m;
    while ((m = re.exec(html))) { try { const j = JSON.parse(m[1].trim()); out.push(...(Array.isArray(j) ? j : [j])); } catch { /* skip broken block */ } }
    return out;
  }

  // ---- read one article ----
  // A few publishers (IOL) block Node's TLS fingerprint but serve curl; try curl when it is installed.
  let curlReady = null;
  function haveCurl() {
    if (process.env.NEWSROOM_NO_CURL) curlReady = Promise.resolve(false);
    if (!curlReady) curlReady = new Promise(res => { try { execFile("curl", ["--version"], { timeout: 5000 }, e => res(!e)); } catch { res(false); } });
    return curlReady;
  }
  async function fetchPage(url, timeoutMs) {
    // plain fetch, always available
    const viaFetch = () => doFetch(url, { headers: { "user-agent": UA, accept: "text/html,application/xhtml+xml,*/*;q=0.8", "accept-language": "en-US,en;q=0.9" }, redirect: "follow", signal: AbortSignal.timeout(timeoutMs) })
      .then(async r => ({ status: r.status, ok: r.ok, text: await r.text() }))
      .catch(() => null);
    if (!(await haveCurl())) return viaFetch();
    return new Promise(resolve => {
      let settled = false;
      const settle = v => { if (!settled) { settled = true; resolve(v); } };
      execFile("curl", ["-sL", "--compressed", "--max-time", String(Math.round(timeoutMs / 1000)), "-A", UA, "-H", "accept: text/html,application/xhtml+xml,*/*;q=0.8", "-H", "accept-language: en-US,en;q=0.9", "-w", "\n__NR_STATUS__%{http_code}", url], { timeout: timeoutMs + 2000, maxBuffer: MAX_HTML * 2 }, (e, out) => {
        if (e || typeof out !== "string") return viaFetch().then(settle);   // curl failed: plain fetch
        const m = /\n__NR_STATUS__(\d+)$/.exec(out);
        const status = m ? +m[1] : 0, body = m ? out.slice(0, m.index) : out;
        settle({ status, ok: status >= 200 && status < 300, text: body });
      });
    });
  }

  // feedItem (optional) carries what the feed already knew: title, image, content, published, author.
  async function read(url, feedItem) {
    const orig = String(url || "");
    let target = await resolveUrl(orig);
    let html = "", status = 0;
    const page = await fetchPage(target, 20000);
    if (page && page.ok && page.text && page.text.length <= MAX_HTML) html = page.text;
    if (page) status = page.status;

    const base = target;
    let title = (feedItem && feedItem.title) || "", byline = (feedItem && feedItem.author) || "", published = (feedItem && feedItem.published) || 0, hero = (feedItem && feedItem.image) || "";
    let blocks = [];

    // 1. the feed's own full content
    const feedHtml = (feedItem && feedItem.content) || "";
    if (feedHtml.replace(/<[^>]+>/g, "").length > 1200) {
      blocks = fromFeedHtml(feedHtml, base, target);
      if (!hero) { const im = /<img[^>]*>/i.exec(feedHtml); if (im) hero = imgSrc(im[0], base); }
    }

    if (html) {
      const ogTitle = meta(html, "og:title");
      if (ogTitle) title = ogTitle;
      if (!byline) byline = meta(html, "author") || meta(html, "article:author");
      const ld = ldJson(html);
      const art = ld.find(e => e && /NewsArticle|Article|ReportageNewsArticle|BlogPosting/i.test(String(e["@type"])));
      if (art) {
        if (art.headline) title = String(art.headline);
        if (art.datePublished) { const t = new Date(art.datePublished).getTime(); if (t) published = t; }
        const authors = [].concat(art.author || []).map(a => (a && a.name) || String(a || "")).filter(Boolean);
        if (authors.length) byline = authors.join(", ").slice(0, 120);
        if (Array.isArray(art.image) && art.image[0]) hero = hero || (typeof art.image[0] === "string" ? art.image[0] : (art.image[0] && art.image[0].url) || "");
        else if (typeof art.image === "string") hero = hero || art.image;
      }
      if (!published) { const t = new Date(meta(html, "article:published_time")).getTime(); if (t) published = t; }
      if (!hero) hero = meta(html, "og:image");

      // 2. JSON-LD articleBody
      if (!blocks.length && art && typeof art.articleBody === "string" && art.articleBody.length > 400) {
        blocks = fromText(art.articleBody);
      }
      // 3. the escaped body text inside a Next.js/RSC payload: a long JSON string with \n\n between paragraphs
      if (!blocks.length) {
        const re = /"((?:[^"\\]|\\.){900,})"/g;
        let m, hit = "";
        while ((m = re.exec(html)) && !hit) {
          const s = m[1];
          if ((s.match(/\\n\\n/g) || []).length >= 2 && /[a-z]{3}/i.test(s)) hit = s;
        }
        if (hit) {
          let t = "";
          try { t = JSON.parse('"' + hit + '"'); } catch { /* best effort */ }
          if (t) blocks = fromText(t);
        }
      }
      // 4. rendered HTML
      if (!blocks.length) blocks = fromPageHtml(html, base, target);
    }

    // A publisher that refuses being read (like the NYT) still leaves the feed's own summary: show that
    // rather than nothing, with the full article a tap away at the source.
    if (!blocks.length && feedItem && feedItem.summary) {
      const b = para(clean(feedItem.summary));
      if (b) blocks.push(b);
    }

    // A hero from the feed's media, in case the page hid its picture behind scripts.
    const textLen = blocks.filter(b => b.t === "p").reduce((n, b) => n + stripTags(b.html).length, 0);
    if (!hero && blocks.length) { const first = blocks.find(b => b.t === "img"); if (first) hero = first.raw; }

    return {
      id: sha1(orig),
      url: orig, realUrl: target, status,
      title: (title || "Untitled").replace(/\s+/g, " ").slice(0, 300),
      byline: byline.slice(0, 120), published: published || 0,
      source: (feedItem && feedItem.sourceName) || hostName(target),
      hero: hero ? proxied(hero, target) : "",
      blocks, textLen
    };
  }

  function hostName(u) { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return ""; } }

  return { read, fromText, fromPageHtml, imgSrc, hostName };
};
