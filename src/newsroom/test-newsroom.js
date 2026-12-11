"use strict";
// Newsroom's tests: feed parsing, Google News link decoding (with a fake network) and article extraction,
// all offline. Regression rule from Spotify Sync: construct the modules with NO injections at least once,
// exactly like the server does, so a default-parameter scope bug can't slip through.
process.env.NEWSROOM_NO_CURL = "1";   // the reader tests fake the network; never shell out to curl
const assert = require("assert");
const os = require("os"), fs = require("fs"), path = require("path");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "newsroom-test-"));
const feeds = require("./feeds")({ dataDir: tmp, now: () => Date.now() });
const reader = require("./reader")({ log: () => {} });

let pass = 0, fail = 0;
async function test(name, fn) {
  try { await fn(); console.log("ok   " + name); pass++; }
  catch (e) { console.log("FAIL " + name + ": " + e.message); fail++; }
}
const eq = (a, b, m) => assert.strictEqual(a, b, m);

// ---- fixtures ----
const RSS = `<?xml version="1.0"?><rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:media="http://search.yahoo.com/mrss/" xmlns:dc="http://purl.org/dc/elements/1.1/">
<channel><title>Feed</title>
<item><title><![CDATA[Police warn public &amp; warn again]]></title><link>https://example.co.za/a/one</link><pubDate>Wed, 09 Dec 2026 05:16:52 GMT</pubDate><dc:creator><![CDATA[Thabo Covane]]></dc:creator>
<description><![CDATA[A summary &amp; more.]]></description>
<content:encoded><![CDATA[<p>${"Word ".repeat(60)}</p><p>Second paragraph here.</p><figure><img src="https://img.example.co.za/pic.jpg"><figcaption>A caption</figcaption></figure>]]></content:encoded>
<media:content url="https://img.example.co.za/thumb.jpg"><media:credit>Someone</media:credit></media:content></item>
<item><title>No content item</title><link>https://example.co.za/a/two</link><description>Short one.</description></item>
</channel></rss>`;

const GNEWS = `<?xml version="1.0"?><rss version="2.0"><channel><title>Google News</title>
<item><title>A big story happening - Example News</title><link>https://news.google.com/rss/articles/CBMiTESTID12345?oc=5</link><pubDate>Tue, 08 Dec 2026 20:00:00 GMT</pubDate><description>&lt;a href="x"&gt;Example News&lt;/a&gt;</description><source url="https://www.example.com">Example News</source></item>
</channel></rss>`;

const ATOM = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Atom feed</title>
<entry><title>Atom entry</title><link rel="alternate" href="https://atom.example/one"/><published>2026-12-08T10:00:00Z</published><author><name>Janie Atom</name></author><content type="html">&lt;p&gt;${"Atom ".repeat(120)}&lt;/p&gt;</content><summary>An atom summary</summary></entry></feed>`;

const N24PAGE = `<!doctype html><html><head><title>t</title>
<meta property="og:title" content="TV licences set for hike">
<meta property="og:image" content="https://cdn.example/hero.jpg">
<script type="application/ld+json">{"@type":"NewsArticle","headline":"TV licences set for hike","articleBody":"${"Para text. ".repeat(60)}\\n\\n${"Second para text. ".repeat(60)}\\n\\n${"Third para text. ".repeat(60)}","datePublished":"2026-12-08T09:00:00Z","author":{"name":"William Reporter"}}</script>
</head><body><article class="b-article-body"><p>${"Body paragraph number one has plenty of words. ".repeat(8)}</p><figure><img data-src="https://cdn.example/inline.jpg" alt="Inline"><figcaption>The inline picture</figcaption></figure><p>${"Body paragraph number two also has plenty of words. ".repeat(8)}</p><p class="ad">Subscribe to our newsletter!</p><h2>A subheading</h2><p>${"Third body paragraph with words to say. ".repeat(8)}</p></article></body></html>`;

const IOLPAGE = `<!doctype html><html><head><meta property="og:title" content="IOL headline"><meta property="og:image" content="https://iol.example/img.jpg"></head><body><script id="x">{"stuff":1}</script>
<script>self.__next_f.push([1,"0:[\\"$L1\\"...]"])</script>
<div hidden>hydration</div>
<script>{"props":1}</script>
<div data="groot">"${"IOL paragraph text repeated a good number of times to pass the length test. ".repeat(20)}\\n\\nSecond paragraph of the IOL body text.\\n\\nThird paragraph of the IOL body text." , "more":1}</div>
</body></html>`;

const SABCFEEDITEM = { title: "SABC story", url: "https://sabc.example/one", sourceName: "SABC News", published: 1, image: "", author: "", content: `<p>${"SABC body ".repeat(200)}</p><p>Second paragraph of SABC body text.</p><figure><img src="https://sabc.example/pic.jpg"></figure>`, summary: "" };

(async () => {
  await test("RSS parsing: CDATA, entities, media image, content:encoded, creator", () => {
    const j = feeds.parseFeed(RSS);
    eq(j.items.length, 2, "item count");
    const one = j.items[0];
    eq(one.title, "Police warn public & warn again", "title with entity");
    eq(one.url, "https://example.co.za/a/one");
    eq(one.image, "https://img.example.co.za/thumb.jpg", "media:content image");
    eq(one.author, "Thabo Covane");
    assert(one.content.includes("Second paragraph"), "content:encoded kept");
    assert(one.published > 0, "date parsed");
    eq(j.items[1].content, "", "short item has no content");
  });
  await test("Google News feed items carry their publisher, clean title, no junk summary", () => {
    const j = feeds.parseFeed(GNEWS);
    eq(j.items[0].sourceName, "Example News");
    assert(j.items[0].url.includes("CBMiTESTID12345"));
    eq(j.items[0].title, "A big story happening", "publisher suffix stripped: " + j.items[0].title);
    eq(j.items[0].summary, "", "gnews summary is only the repeated headline");
  });
  await test("double-encoded entities decode fully (&amp;nbsp; -> space)", () => {
    const j = feeds.parseFeed(GNEWS.replace("A big story happening", "A big&amp;nbsp;story&amp;nbsp;happening"));
    eq(j.items[0].title, "A big story happening", "decoded twice");
  });
  await test("Atom parsing", () => {
    const j = feeds.parseFeed(ATOM);
    eq(j.items.length, 1);
    eq(j.items[0].url, "https://atom.example/one");
    eq(j.items[0].author, "Janie Atom");
    assert(j.items[0].content.length > 100);
  });

  // Google News decoding with a fake network: the article page gives sg/ts, batchexecute answers with the URL.
  const fakeFeeds = require("./feeds")({
    dataDir: tmp + "-g", fetchImpl: async (u, o) => {
      if (String(u).includes("/rss/articles/")) return { ok: true, text: async () => '<c-wiz data-n-a-sg="SIG123" data-n-a-ts="1796794007"></c-wiz>' };
      return { ok: true, text: async () => `)]}'\n\n[[["wrb.fr","garturlreq","[\\"garturlres\\",\\"https:\\/\\/www.news24.com\\/story\\/20261208\\/",null,null,null,"generic"]],null,null,null,null]]` };
    }
  });
  await test("Google News link decoding via signature + batchexecute", async () => {
    const url = await fakeFeeds.resolveUrl("https://news.google.com/rss/articles/CBMiTESTID12345?oc=5");
    eq(url, "https://www.news24.com/story/20261208/", "decoded");
  });
  await test("non-Google links pass through untouched", async () => {
    eq(await fakeFeeds.resolveUrl("https://www.iol.co.za/x/"), "https://www.iol.co.za/x/");
  });

  await test("reader: JSON-LD articleBody path (News24-like)", async () => {
    const art = await makeFakeReader(N24PAGE, "https://www.news24.com/story/").read("https://www.news24.com/story/", { title: "From feed" });
    eq(art.title, "TV licences set for hike", "og:title / headline");
    eq(art.byline, "William Reporter");
    assert(art.published > 0, "ld date");
    assert(art.hero.includes("/api/img?u="), "hero proxied");
    const ps = art.blocks.filter(b => b.t === "p");
    assert(ps.length >= 3, "paragraphs: " + ps.length);
    assert(!JSON.stringify(art.blocks).includes("newsletter"), "noise paragraph dropped");
    assert(art.textLen > 400, "enough text");
  });
  await test("reader: escaped RSC payload path (IOL-like)", async () => {
    const art = await makeFakeReader(IOLPAGE, "https://www.iol.co.za/x/").read("https://www.iol.co.za/x/", { title: "From feed" });
    const ps = art.blocks.filter(b => b.t === "p");
    assert(ps.length >= 3, "paragraphs from \\\\n\\\\n payload: " + ps.length);
    assert(art.textLen > 400);
    eq(art.source, "iol.co.za");
  });
  await test("reader: feed content path (SABC-like) - no network needed", async () => {
    const r = makeFakeReader("", "https://www.sabc.co.za/x/");
    const art = await r.read("https://www.sabc.co.za/one", SABCFEEDITEM);
    const ps = art.blocks.filter(b => b.t === "p");
    assert(ps.length >= 2, "feed paragraphs");
    assert(art.hero.includes("/api/img?u="), "feed image proxied, shown at the top");
    assert(art.textLen > 400);
  });
  await test("reader: imgSrc picks data-src and skips sprites", () => {
    const src = reader.imgSrc('<img data-src="https://cdn.example/inline.jpg" src="1x1.gif" alt="">', "https://www.news24.com/");
    eq(src, "https://cdn.example/inline.jpg");
    eq(reader.imgSrc('<img src="https://cdn.example/logo.svg">', "https://x/"), "", "svg skipped");
  });

  await test("modules construct with NO injections (regression rule)", () => {
    const f = require("./feeds")({ dataDir: tmp + "-b" });
    const r = require("./reader")({});
    assert(f.state({}) && r, "no crash");
  });
  await test("built-in sources split into Front and Global groups", () => {
    const f = require("./feeds")({ dataDir: tmp + "-c" });
    const st = f.state({});
    const za = st.sources.filter(s => (s.group || "za") === "za"), gl = st.sources.filter(s => s.group === "global");
    assert(za.length >= 8, "za sources: " + za.length);
    const old = f.withNewSources({ sources: ["iol"] });
    assert(old.sources.join() === "iol,world,iol-world,news24-world,timeslive-world,ewn-world,citizen,mg", "an older ticked list gets the new sources");
    const page = f.parsePage('<h3 class="a"><a href="/2026/01/05/a-world-story" class=""><span></span> A world story &amp; more</a></h3><a href="/tag/Nigeria">Nigeria</a>', "https://www.ewn.co.za/topics/World").items;
    assert(page.length === 1 && page[0].title === "A world story & more" && page[0].url === "https://www.ewn.co.za/2026/01/05/a-world-story", "a section page gives its stories: " + JSON.stringify(page));
    assert(f.withNewSources({ sources: ["iol"], known: f.ADDED }).sources.join() === "iol", "unticking it sticks");
    assert(f.withNewSources({ sources: [] }).sources.length === 0, "nothing ticked still means everything");
    assert(["world", "zeteo", "aljazeera"].every(id => gl.some(s => s.id === id)), "global sources present");
    assert(gl.every(s => /^https?:\/\//.test(s.url)), "global feeds have urls");
  });
  await test("feeds: Mail & Guardian's paid partner content is left out", () => {
    const f = require("./feeds")({ dataDir: tmp + "-mg" });
    const item = p => "<item><title>A story about something</title><link>https://mg.co.za/" + p + "/x/</link></item>";
    const got = f.parseFeed("<rss><channel>" + item("news") + item("partner-content") + "</channel></rss>").items;
    assert(got.length === 1 && /\/news\//.test(got[0].url), "only the news item: " + got.length);
  });
  await test("reader: feed summary fallback (NYT-like, page refuses to be read)", async () => {
    const r = makeFakeReader("", "https://www.nytimes.com/x");   // empty page: the fetch failed
    const art = await r.read("https://www.nytimes.com/x", { title: "NYT headline", summary: "A short summary of the story for the card.", image: "https://static01.nyt.com/img.jpg" });
    assert(art.blocks.length === 1 && art.blocks[0].t === "p", "summary becomes the body");
    assert(art.textLen > 0, "some text");
    assert(art.hero.includes("/api/img?u="), "feed photo still shown");
  });

  await test("reader: adverts, related boxes and links are stripped from a page", async () => {
    const p = t => "<p>" + t + "</p>";
    const html = '<html><body><div class="article-body">' + [1, 2, 3].map(n => p("Real sentence " + n + " about the story, with <a href='https://x.test/y'>a linked phrase</a> inside it, long enough to count. ".repeat(2))).join("") +
      p('Read more: <a href="https://x.test/o">Another story</a>') + p('<a href="https://x.test/p">A link on its own line</a>') + "</div>" +
      '<div class="promo">' + p("ADVERT best insurance deals from our partner") + '<img src="https://ads.test/b.jpg"></div><div class="related">' + p("RELATED teaser for a different story.") + "</div></body></html>";
    const art = await makeFakeReader(html, "https://x.test/a").read("https://x.test/a");
    const all = JSON.stringify(art.blocks);
    assert(!/ADVERT|RELATED|Read more|on its own line|ads\.test|data-href|<a /.test(all), "clutter left: " + all.slice(0, 200));
    assert(all.includes("a linked phrase"), "words of a link are kept");
    eq(art.note, "");
  });
  await test("reader: subscriber story shows the intro and says so", async () => {
    const html = "<script>Fusion.globalContent=" + JSON.stringify({ headlines: { basic: "H" }, content_elements: [], content_restrictions: { content_code: "premium" }, description: { basic: "The intro only." } }) + ";</script>";
    const art = await makeFakeReader(html, "https://www.news24.com/x").read("https://www.news24.com/x");
    eq(art.note, "subscriber");
    eq(art.blocks.length, 1);
  });
  await test("reader: a refused page with no summary still opens, with a note", async () => {
    const r = require("./reader")({ fetchImpl: async () => ({ status: 401, ok: false, text: async () => "" }) });
    const art = await r.read("https://www.reuters.com/x", { title: "Headline only", summary: "" });
    eq(art.note, "blocked"); eq(art.title, "Headline only");
  });
  await test("feeds: Google News topic and author pages are not headlines", () => {
    const item = t => "<item><title>" + t + " - EWN</title><link>https://news.google.com/rss/articles/" + t.length + "</link><source url='x'>EWN</source></item>";
    const got = feeds.parseFeed("<rss>" + ["life imprisonment", "Tamika van As", "charlie and the chocolate factory", "Man dies in Tembisa settlement fire"].map(item).join("") + "</rss>").items;
    eq(got.length, 1);
  });
  await test("feeds: a subject is fetched when picked, in its tab's edition", async () => {
    const seen = [];
    const f = require("./feeds")({ dataDir: tmp + "-topic", fetchImpl: async u => { seen.push(u); return { ok: true, text: async () => "<rss><item><title>The local team wins the final - Paper</title><link>https://news.google.com/rss/articles/abc</link><source url=\"https://paper.co.za\">Paper</source></item><item><title>A foreign magazine story slips in - Vogue India</title><link>https://news.google.com/rss/articles/def</link><source url=\"https://www.vogue.in\">Vogue India</source></item></rss>" }; } });
    const list = await f.topic("za", "sport");
    assert(list.length === 1 && list[0].source === "t-za-sport" && list[0].sourceName === "Paper" && list[0].group === "za", JSON.stringify(list));
    assert(seen.length === 1 && /q=when:7d\+sport\+\(site:za.*hl=en-ZA/.test(seen[0]), seen.join());
    assert((await f.topic("global", "sport")).length === 2 && /topic\/SPORTS\?hl=en-GB/.test(seen[1]), "Global keeps every publisher");
    assert((await f.topic("za", "nope")) === null && (await f.topic("mars", "sport")) === null, "unknown subjects refused");
    assert(f.find("https://news.google.com/rss/articles/abc", {}).sourceName === "Paper", "found for reading and thumbnails");
    assert(!f.sourcesOf({}).some(x => x.id.startsWith("t-")), "subjects stay out of All sources");
  });
  await test("thumbs: asks a publisher once, and gives a name card when there is nothing", async () => {
    let calls = 0;
    const t = require("./thumbs")({ dataDir: tmp + "-th", pageImage: async u => { calls++; return u.endsWith("a") ? "https://p.example/pic.jpg" : ""; } });
    const got = await Promise.all([t.find("https://x.example/a"), t.find("https://x.example/a")]);
    assert(got[0] === "https://p.example/pic.jpg" && got[1] === got[0] && calls === 1, got.join() + calls);
    assert((await t.find("https://x.example/b")) === "" && (await t.find("https://x.example/b")) === "" && calls === 2, "a miss is remembered for a while");
    assert(t.placeholder("A <b> paper").includes("<svg") && !t.placeholder("<b>").includes("<b>"), "name card is escaped");
    require("./thumbs")();
  });
  await test("safe: home network addresses are refused", async () => {
    const { publicUrl } = require("./safe");
    for (const u of ["http://127.0.0.1/x", "http://192.168.1.5/", "http://100.118.10.62:3941/", "http://umbrel.local/", "http://[::1]/", "file:///etc/passwd", "http://localhost:3000/"]) eq(await publicUrl(u), false, u);
    eq(await publicUrl("https://x.example.com/a", async () => [{ address: "93.184.216.34" }]), true);
    eq(await publicUrl("https://x.example.com/a", async () => [{ address: "10.0.0.2" }]), false);
  });
  console.log((fail ? "\n" + fail + " failed, " : "\nAll ") + pass + " passed");
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

function makeFakeReader(html, url) {
  // tests fake the page the same way fetchPage returns it: { status, ok, text }
  return require("./reader")({ resolveUrl: async () => url, fetchImpl: async () => ({ status: 200, ok: true, text: async () => html }) });
}
