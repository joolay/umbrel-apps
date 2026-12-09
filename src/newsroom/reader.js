"use strict";
// Newsroom's reader: turns a publisher's article page (or a feed's full content) into clean, readable blocks
// of text and photos - no ads, cookie banners, sign-in walls, auto-playing videos or tracker pixels, because
// only the article itself is kept and every picture is served through the app's own image proxy.
// Extraction order, best first:
//   1. the feed's full content (content:encoded) when the feed carries the whole article (Zeteo does);
//   2. the article data Arc publishers put on the page (News24, TimesLIVE): exact paragraphs, nothing else;
//   3. JSON-LD articleBody;
//   4. Mozilla Readability (Firefox's Reader View) on the page, after adverts and "related" boxes are removed;
//   5. the escaped Next.js/RSC payload holding the body text (IOL), only when the above found little.
// Whatever the path, tidy() then drops promo lines, and every link inside the text is turned into plain text.
const crypto = require("crypto");
const { execFile } = require("child_process");
const { Readability } = require("@mozilla/readability");
const { parseHTML } = require("linkedom");

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const sha1 = s => crypto.createHash("sha1").update(String(s)).digest("hex");
const MAX_HTML = 4 * 1024 * 1024;
const VERSION = 2;   // raise it when extraction changes, so cached articles are read again

// Short lines that are advertising or navigation, never part of a story.
const DROP = /^(also read|read (also|more|next)\b|related( stories| articles)?\b|recommended stories|(watch|listen)( also| now)?\s*:|share( this( article| story)?)?$|story audio is generated|list \d+ of \d+|advertisement$|subscribe (now|today|here|to)\b|sign up\b|follow us\b|click here\b|save$|spotify$|apple podcasts$|read this for free$|play now$|find a job$)/i;
const PROMO = /whatsapp channel|join us on whatsapp|just click follow|download (the|our) .{0,25}app\b|subscribe or donate|please (subscribe|donate)|become a (paid )?subscriber|emails sometimes get buried|newsletter without a paywall|jobs portal|browse the latest vacancies/i;
// Everything from one of these lines on is the publisher's sign-off clutter.
const STOP = /^(join us on whatsapp|check out more from|still want to get .{0,40}content|ready for your next move|thank you for being a paid subscriber)/i;
// Page boxes removed before the article is picked out.
const JUNK = /(^|[-_\s])(ad|ads|adslot|advert\w*|promo\w*|related|recommend\w*|more-on|newsletter|subscri\w*|paywall|share|sharing|social|comments?|whatsapp|cookie\w*|banner|breadcrumbs?|read-?more|jobs?|outbrain|taboola)([-_\s]|$)/i;

const { publicUrl } = require("./safe");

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
  // A paragraph keeps its words and emphasis only: links become plain text and every attribute is dropped.
  // A paragraph that is nothing but a link is navigation, so it goes altogether.
  function para(html) {
    const raw = String(html).replace(/(<|&lt;)!--[\s\S]*?--(>|&gt;)/g, "").replace(/<script[\s\S]*?<\/script>/gi, "").replace(/<style[\s\S]*?<\/style>/gi, "");
    const linked = (raw.match(/<a\b[\s\S]*?<\/a>/gi) || []).reduce((n, a) => n + stripTags(a).length, 0);
    const s = raw
      .replace(/<(\/?)(em|strong|b|i|br)\b[^>]*>/gi, "\u0001$1$2\u0002")
      .replace(/<\/?a\b[^>]*>/gi, "")
      .replace(/<\/?[a-z][^>]*>/gi, " ")
      .replace(/</g, "&lt;")
      .replace(/\u0001/g, "<").replace(/\u0002/g, ">")
      .replace(/\s+/g, " ").trim();
    const text = stripTags(s);
    if (text.length < 2 || linked / text.length > 0.8) return null;
    return { t: "p", html: s.slice(0, 6000) };
  }
  function tidy(blocks) {
    const out = [], seen = new Set();
    for (const b of blocks) {
      if (b.t === "img") { if (!seen.has(b.raw)) { seen.add(b.raw); out.push(b); } continue; }
      const t = stripTags(b.html);
      if (STOP.test(t)) break;
      if (!t || (t.length < 200 && DROP.test(t)) || (t.length < 320 && PROMO.test(t))) continue;
      if (t.length < 80) { if (seen.has(t)) continue; seen.add(t); }   // a repeated short line is clutter
      out.push(b);
    }
    while (out.length && out[out.length - 1].t === "h") out.pop();
    return out.slice(0, 220);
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
    return tidy(out);
  }
  function fromFeedHtml(html, base, ref) {   // content:encoded / Atom content: full article HTML
    return fromPageHtml("<html><body><article>" + String(html) + "</article></body></html>", base, ref);
  }

  // The element walker: paragraphs, headings, list items, figures and quotes in document order.
  function walkHtml(body, base, ref) {
    const out = [];
    const re = /<img[^>]*\/?>|<(p|h2|h3|figure|blockquote|li)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/gi;
    let m;
    while ((m = re.exec(body)) && out.length < 400) {
      const tag = m[1] && m[1].toLowerCase(), inner = m[2];
      if (!tag || tag === "figure") { const b = imgBlock(m[0], base, ref); if (b && !tiny(m[0])) out.push(b); }
      else if (tag === "h2" || tag === "h3") { const t = clean(inner); if (t && t.length < 160) out.push({ t: "h", html: t }); }
      else if (tag === "blockquote") { const t = clean(inner); if (t) out.push({ t: "q", html: t.slice(0, 2000) }); }
      else { const b = para(inner); if (b) out.push(b); }
    }
    return out;
  }
  const tiny = tag => { const w = /\bwidth="(\d+)"/i.exec(tag); return !!w && +w[1] < 200; };   // avatars and badges

  // Readability on the page, with adverts, menus and "related stories" boxes taken out first.
  function fromPageHtml(html, base, ref) {
    try {
      const { document } = parseHTML(String(html));
      for (const el of [...document.querySelectorAll("script,style,noscript,svg,iframe,form,nav,aside,footer,button,select,template")]) el.remove();
      for (const el of [...document.querySelectorAll("[class],[id]")]) {
        if (/^(HTML|BODY|ARTICLE|MAIN)$/.test(el.tagName)) continue;
        if (JUNK.test((el.getAttribute("class") || "") + " " + (el.getAttribute("id") || "")) && el.textContent.length < 1500) el.remove();
      }
      const fallback = (document.querySelector("article") || document.body || {}).innerHTML || "";
      let content = "";
      try { const a = new Readability(document, { charThreshold: 200 }).parse(); content = (a && a.content) || ""; } catch (e) { log("readability: " + e.message); }
      return tidy(walkHtml(content || fallback, base, ref));
    } catch (e) { log("extract: " + e.message); return []; }
  }

  // Arc publishers (News24, TimesLIVE) put the whole article on the page as data.
  function fusionData(html) {
    const i = html.indexOf("Fusion.globalContent=");
    if (i < 0) return null;
    const start = html.indexOf("{", i);
    let depth = 0, quoted = false;
    for (let j = start; j >= 0 && j < html.length; j++) {
      const c = html[j];
      if (quoted) { if (c === "\\") j++; else if (c === '"') quoted = false; continue; }
      if (c === '"') quoted = true;
      else if (c === "{") depth++;
      else if (c === "}" && !--depth) { try { return JSON.parse(html.slice(start, j + 1)); } catch { return null; } }
    }
    return null;
  }
  function fromFusion(g, base, ref) {
    const out = [];
    const walk = els => {
      for (const e of els || []) {
        if (!e) continue;
        if (e.type === "text") { const b = para(e.content || ""); if (b) out.push(b); }
        else if (e.type === "header") { const t = clean(e.content || ""); if (t) out.push({ t: "h", html: t.slice(0, 200) }); }
        else if (e.type === "quote") { const t = (e.content_elements || []).map(x => clean(x.content || "")).join(" ").trim(); if (t) out.push({ t: "q", html: t.slice(0, 2000) }); }
        else if (e.type === "list") for (const it of e.items || []) { const b = it && it.type === "text" && para(it.content || ""); if (b) out.push(b); }
        else if (e.type === "image" && /^https?:/.test(e.url || "")) out.push({ t: "img", src: proxied(e.url, ref), raw: e.url, alt: clean(e.alt_text || e.caption || "").slice(0, 200), cap: clean(e.caption || "").slice(0, 300) });
      }
    };
    walk(g.content_elements);
    return tidy(out);
  }
  const textOf = blocks => blocks.filter(b => b.t === "p").reduce((n, b) => n + stripTags(b.html).length, 0);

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
    let blocks = [], note = "", intro = "";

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
        if (art.headline) title = decodeEnt(String(art.headline));
        if (art.datePublished) { const t = new Date(art.datePublished).getTime(); if (t) published = t; }
        const authors = [].concat(art.author || []).map(a => (a && a.name) || String(a || "")).filter(Boolean);
        if (authors.length) byline = authors.join(", ").slice(0, 120);
        if (Array.isArray(art.image) && art.image[0]) hero = hero || (typeof art.image[0] === "string" ? art.image[0] : (art.image[0] && art.image[0].url) || "");
        else if (typeof art.image === "string") hero = hero || art.image;
      }
      if (!published) { const t = new Date(meta(html, "article:published_time")).getTime(); if (t) published = t; }
      if (!hero) hero = meta(html, "og:image");

      // 2. Arc article data
      const g = fusionData(html);
      if (g) {
        if (g.headlines && g.headlines.basic) title = String(g.headlines.basic);
        const by = ((g.credits && g.credits.by) || []).map(x => x && x.name).filter(Boolean);
        if (by.length) byline = by.join(", ").slice(0, 120);
        const pic = g.promo_items && g.promo_items.basic && g.promo_items.basic.url;
        if (!hero && pic) hero = pic;
        if (!blocks.length) blocks = fromFusion(g, base, target);
        // A subscriber story arrives without a body: show its intro and say so; the paywall is left alone.
        if (!blocks.length && g.content_restrictions && g.content_restrictions.content_code === "premium") {
          note = "subscriber";
          intro = (g.description && g.description.basic) || "";
        }
      }
      // 3. JSON-LD articleBody
      if (!blocks.length && !note && art && typeof art.articleBody === "string" && art.articleBody.length > 400) blocks = fromText(decodeEnt(art.articleBody));
      // 4. Readability
      if (!blocks.length && !note) blocks = fromPageHtml(html, base, target);
      // 5. the escaped body text inside a Next.js/RSC payload (never style sheets, which look much the same)
      const raw = blocks.some(b => b.t === "p" && b.html.includes("\\n\\n"));   // the payload itself leaked through
      if (!note && (raw || textOf(blocks) < 600)) {
        const re = /"((?:[^"\\]|\\.){900,})"/g;
        let m, hit = "";
        while ((m = re.exec(html)) && !hit) {
          const s = m[1];
          if ((s.match(/\\n\\n/g) || []).length >= 2 && /[a-z]{3}/i.test(s) && !/[{}]|!important|font-family/.test(s)) hit = s;
        }
        if (hit) {
          let t = "";
          try { t = JSON.parse('"' + hit + '"'); } catch { /* best effort */ }
          const alt = t ? fromText(t) : [];
          if (alt.length && (raw || textOf(alt) > textOf(blocks))) blocks = alt;
        }
      }
    }

    // Nothing readable: show what is known and say why, with the full story a tap away at the source.
    if (!blocks.length) {
      if (!note) note = status === 401 || status === 403 ? "blocked" : "unreadable";
      const b = para(clean(intro || (feedItem && feedItem.summary) || ""));
      if (b) blocks.push(b);
    }
    const first = blocks.find(b => b.t === "img");
    if (hero && first && first.raw === hero) blocks.splice(blocks.indexOf(first), 1);   // not the same photo twice

    // A hero from the feed's media, in case the page hid its picture behind scripts.
    const textLen = textOf(blocks);
    if (!hero) { const pic = blocks.find(b => b.t === "img"); if (pic) { hero = pic.raw; blocks.splice(blocks.indexOf(pic), 1); } }

    return {
      id: sha1(orig),
      url: orig, realUrl: target, status,
      title: (title || "Untitled").replace(/\s+/g, " ").slice(0, 300),
      byline: byline.slice(0, 120), published: published || 0,
      source: (feedItem && feedItem.sourceName) || hostName(target),
      hero: hero ? proxied(hero, target) : "",
      blocks, textLen, note, v: VERSION
    };
  }

  // The picture a publisher's page offers for sharing: used for a tile whose feed sent none.
  async function pageImage(url) {
    const target = await resolveUrl(url);
    if (/^https:\/\/news\.google\.com\//.test(target) || !(await publicUrl(target))) return "";
    const page = await fetchPage(target, 12000);
    if (!page || !page.ok || !page.text || page.text.length > MAX_HTML) return "";
    const img = meta(page.text, "og:image") || meta(page.text, "twitter:image");
    if (!img) return "";
    try { return new URL(img, target).href; } catch { return ""; }
  }

  function hostName(u) { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return ""; } }

  return { read, pageImage, fromText, fromPageHtml, imgSrc, hostName };
};
