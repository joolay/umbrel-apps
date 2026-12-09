# Newsroom

Clean, readable news on the Umbrel. Newsroom gathers articles from many publishers (IOL, News24, TimesLIVE,
EWN, SABC News, Google News, plus any RSS feed a person adds) and shows each one inside the app as text with
its photos - no ads, cookie banners, sign-in walls or auto-playing videos, and no need to open the publisher's page.

- Source: this folder, built by `.github/workflows/build-images.yml`; store entry `../joolay-newsroom`.
- Zero-dependency Node 22 server; sign-in is the shared JoolzApp account (everyone with an account can read).
- `feeds.js` fetches RSS/Atom feeds every 15 minutes (top of the cache in `<app data>/data/cache/`), merges them
  into the front page, and decodes Google News article links (the feed only carries a `news.google.com/rss/articles/<id>`
  address; the real one is fetched from Google once per article and kept in `gnews-urls.json`).
- `reader.js` rebuilds each article server-side, best source first: the feed's own full `content:encoded`
  (SABC), JSON-LD `articleBody` on the page, the escaped body text in a Next.js/RSC payload (IOL), or the
  rendered article block's paragraphs and figures (News24 and most publishers). Everything else - scripts,
  trackers, ad slots, share bars - is dropped. Pictures are served through `/api/img` with the publisher as
  referer, so hot-link protection doesn't break them.
- Reading preferences (chosen sources, custom feeds, saved articles) live on the person's JoolzApp account
  (`pref.newsroom`); saved articles are also written to `<app data>/data/articles/` so they stay readable
  even if the publisher deletes them.
- The UI follows the Glass theme (`jz.js`), the shared gate, menu bar + toolbar, version banner and Settings.

## Tests

`node test-newsroom.js` (also `npm test`) parses fixture feeds, checks the Google News link table logic with a
fake fetch, and runs the reader over fixture article pages (feed content, JSON-LD, RSC payload, rendered HTML)
without touching the network.
