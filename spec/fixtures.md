# Fixtures

```
sites/<id>/fixtures/<layout>-<name>.html            # a captured page (scrubbed), layout = desktop | mobile
sites/<id>/fixtures/<layout>-<name>.expected.json   # what the adapter must extract from it
sites/<id>/fixtures/local/…                         # same, for captures of logged-in pages: gitignored, tested locally
```

- **Logged-in captures (X, Instagram) never get committed** (decided 2026-12-17): usernames and ids survive the scrub. Put them in `fixtures/local/`. The harness runs them like any other fixture, and `.gitignore` keeps them out of the repo. Only public, logged-out pages (Hacker News) and hand-built synthetic pages go in `fixtures/`.

- Captured with the probe extension's "snap" button (or by hand). Text scrubbed (letters → `x`, digits → `0`) unless the site is public and the fixture comes from a logged-out page (Hacker News).
- The first line is an HTML comment: `<!-- fixture url=<url without query> viewport=<w>x<h> dpr=<n> captured=<ISO date> scrubbed=<true|false> -->`. The test harness reads `url` (for path-based surfaces) and `viewport` (for layout selection) from it.
- Read every fixture before committing: usernames and ids remain in links.

## `.expected.json`
```jsonc
{
  "layout": "mobile",
  "surface": "x:for_you",          // or null
  "page_type": "feed",
  "private": false,                // true if the page is a private surface (nothing may be extracted)
  "items": [                       // in document order; every item the adapter must find
    { "platform_item_id": "1868…", "kind": "post", "author": "someuser", "text_prefix": "xxxx xx", "media_type": "image" }
  ],
  "min_items": 5                   // optional: at least this many (when the list is long, list a few and set this)
}
```
Fields omitted from an expected item are not checked. `text_prefix` compares the start of the extracted text.
