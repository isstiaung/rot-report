# Site definitions (`site.json`)

A site adapter is **data**: everything that changes when a site changes its layout lives in `site.json`, which can be updated remotely (signed, `signing.md`). `hooks.ts` is only for logic JSON can't express, ships with a build, and should usually be empty.

## Folder layout
```
sites/<id>/
  site.json        # the definition (validated by spec/site-definition.schema.json)
  hooks.ts         # optional (none of the bundled sites needs one); exports Partial<SiteHooks> (packages/core/src/adapter/hooks.ts)
  fixtures/        # <layout>-<name>.html + .expected.json (spec/fixtures.md)
  site.test.ts     # runs the adapter over every fixture (shared harness)
  README.md        # coverage, known gaps, date last verified live
```

## Shape
```jsonc
{
  "id": "x",                                  // = platform in item records; [a-z0-9_]+
  "name": "X",
  "version": "2026.12.17-1",                  // YYYY.MM.DD-n: compare the date part as a string, then n as an integer (so -10 > -9)
  "min_core": "0.1.0",                        // semver of @rot-report/core this needs
  "hosts": ["x.com", "mobile.x.com", "twitter.com"],
  "keep_params": [{ "path": "^/search$", "params": ["q"] }],     // URL normalization allow-list
  "layouts": [{ "id": "mobile", "max_width": 699 }, { "id": "desktop", "min_width": 700 }],
  "page_types": [{ "when": { "path": "^/[^/]+/status/\\d+" }, "type": "feed" }],   // first match; default "feed"
  "surfaces": [                                // first match wins; none = surface unknown
    { "id": "x:following", "arrival": "chosen", "when": { "path": "^/home$", "selector_exists": "[role=tab][aria-selected=true][href='/home'] ..." } },
    { "id": "x:for_you",   "arrival": "served", "when": { "path": "^/home$" } }
    // "sticky": true on a surface → URL changes that stay on it continue the same visit (IG Reels: one visit for a
    // swiping session, not one per reel). The visit keeps the URL it started on.
  ],
  "private_surfaces": [                        // any match → record nothing on this page, close the visit
    { "path": "^/messages" }, { "path": "^/i/chat" }, { "selector_exists": "[data-testid='DMDrawer'] [aria-expanded='true']" }
  ],
  "items": {
    "selector": "article[data-testid='tweet']",         // each match is one item element
    "id":   { "selector": "a[href*='/status/'] time", "closest": "a", "attr": "href", "regex": "/status/(\\d+)" },
    "fields": {
      "author":     { "selector": "[data-testid='User-Name'] a[href^='/']", "attr": "href", "regex": "^/([^/?#]+)" },
      "text":       { "selector": "[data-testid='tweetText']", "text": true },
      "media_type": [ { "if": { "selector_exists": "video" }, "value": "video" },
                      { "if": { "selector_exists": "[data-testid='tweetPhoto']" }, "value": "image" } ]
    },
    "kinds": [                                           // first match; else default_kind
      { "if": { "text_matches": { "selector": "[data-testid='placementTracking'], span", "regex": "^(Ad|Promoted)$" } }, "kind": "ad" },
      { "if": { "selector_exists": "[data-testid='socialContext']" }, "kind": "repost" }
    ],
    "default_kind": "post",
    "actions": [                                         // a click inside the item on the first match → item.action, except save / unsave
      { "selector": "[data-testid='like']", "action": "like" },
      { "selector": "[data-testid='bookmark']", "action": "save" },   // only names the bookmark button: nothing is recorded ("Bookmark buttons" below)
      { "selector": "[data-testid='reply']", "action": "reply" },
      { "selector": "a[href]", "action": "open" }
    ]
  },
  "overlays": ["[role='dialog'][aria-modal='true']"],  // while any is present, item dwell pauses
  "overlay_paths": ["^/[^/]+/status/\\d+/photo/\\d+"]  // routes opened over the page: the visit continues
}
```

## Conditions (`when`, `if`)
An object; **all** keys present must hold:
- `path`: regex tested against `location.pathname` (page-level only).
- `selector_exists` / `selector_absent`: CSS selector, relative to the item element inside `items`, else to `document`.
- `text_matches`: `{ "selector"?: css, "regex": string }` — any matched element's trimmed `textContent` matches.
- `attr_matches`: `{ "selector"?: css, "attr": name, "regex": string }`.
- `closest_exists`: CSS selector that the item element itself or one of its **ancestors** matches (on the page: `<html>`). For markers another tool puts on a wrapper, such as Quiet Feed's `data-ind-kind`. Core 0.1.9.
- `any`: Condition[] (at least one), `all`: Condition[], `not`: Condition.
- `layout`: `"mobile"` | `"desktop"`.

## Extractors (`id`, field values)
`{ "from"?: "item" | "next_sibling" | "previous_sibling" | "parent" | "document", "selector"?: css, "closest"?: css, "attr"?: name, "text"?: true, "regex"?: string, "stand_in"?: true }`
1. Start at the item element (`from` moves it first: e.g. HN's author row is the item's `next_sibling` element).
2. `selector` → first matching descendant (omit = the start element itself). `closest` → then walk up to the nearest ancestor matching it.
3. Read `attr` or, with `text: true`, the trimmed `textContent` (whitespace collapsed).
4. `regex` → first capture group if any, else the whole match; no match → empty.
Empty `id` → the element is not an item.

`stand_in: true` (core 0.1.17, not on an `items.id` extractor) is for `fields.text`: what the extractor finds is not the post's own words but something standing in for them, such as an image description. The item is then recorded with `text_stand_in: true` (`records.md`), and a stand-in never replaces own words already read for the same item. The server counts such a post as arriving without its own words in its layout-change check, so a caption selector that stops matching is still noticed.

**`items.id`** (core 0.1.9) is one extractor or `{ "first_of": [IdExtractor, …] }` (first non-empty wins). An id extractor may also carry:
- `if`: a Condition, evaluated on the item like `kinds`; when it doesn't hold the extractor is skipped (empty).
- `prefix`: put before a non-empty result. Must match `^[a-z]{1,12}:$` (e.g. `ad:`), so a fallback id can never equal a real one (a post code has no `:`).

Use them for fallback ids that must only apply to some items. Instagram's phone-layout ads have no post link, so after the post-link extractor it tries the advertiser's profile link, only for an ad:
```jsonc
"id": { "first_of": [
  { "selector": "a[href*='/p/']", "attr": "href", "regex": "/p/([A-Za-z0-9_-]+)" },
  { "if": { "any": [ { "text_matches": { "selector": "span", "regex": "^(?:Ad|Sponsored)$" } },
                     { "closest_exists": "[data-ind-kind='ad']" } ] },
    "selector": "a[href^='/'][href$='/']", "attr": "href", "regex": "^/([A-Za-z0-9._]{1,30})/$", "prefix": "ad:" }
] }                                                    // → "DSabc123", or "ad:brandname" for an ad with no post link
```
`if` and `prefix` are only allowed in `items.id`, not in field values.
A field may instead be a **constant list** `[{ "if": Condition, "value": string }]` (first match wins), or **`{ "first_of": [Extractor, …] }`**: each extractor is tried in order and the first non-empty result wins (e.g. Hacker News authors: inside a comment, else in the row after a story).

## Regexes
JavaScript syntax, no flags except that they're compiled with `u`. Must not use lookbehind (Android WebView compatibility margin).

## Validation
`spec/site-definition.schema.json` (JSON Schema 2020-12). Core rejects any definition that fails it.

**`min_core`:** a definition that uses syntax added in a core version must set `min_core` to that version (`closest_exists`, and `first_of`/`if`/`prefix` in `items.id`: **0.1.9**; the `unsave` action: **0.1.10**). Devices on an older core skip it before downloading it (`needs core …`) and keep the definition they have; an older core given it anyway rejects it as invalid (unknown property).

**A definition the core can't use** (core 0.1.11): the collector checks every definition it is handed, the bundled ones too. If one is invalid for this core, or its `min_core` is newer than this core, and no usable definition covers the same host, the collector records **nothing** on that definition's `hosts` (subdomains included): `debug()` reports `excluded: true, reason: "definition"` and lists it in `rejected_definitions`. It does not fall back to measuring the site as a plain web page, because without the definition it can't tell the site's private pages (`private_surfaces`) from the rest. Cores up to 0.1.10 did fall back, so a host must never hand an older core a definition whose `min_core` is newer: keep the core and the bundled definitions in step. The extension applies `min_core` to its bundled definitions as well as to cached ones, and uses an older usable definition when it has one.

**Bookmark buttons:** saves are no longer recorded, so the collector does nothing with a `save` or `unsave` rule beyond knowing the click was on a button (it is then not taken for opening the post). Both actions stay valid, and the shipped definitions still carry them. If you write such rules, an `unsave` rule must come before the `save` rule it shares a button with (first match wins).
