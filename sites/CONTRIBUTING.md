# Adding or fixing a site

A site adapter is one folder under `sites/`. You should never need to touch `packages/core`. If you do, the spec is missing something, so open an issue.

```
sites/<id>/
  site.json        # the definition, data only (spec/site-definition.md, validated by spec/site-definition.schema.json)
  hooks.ts         # optional and rare: default-exports Partial<SiteHooks> for what JSON can't express
  fixtures/        # <layout>-<name>.html + <layout>-<name>.expected.json (spec/fixtures.md)
  site.test.ts     # three lines, see step 4
  README.md        # coverage, known gaps, date last verified live
```

## 1. Write `site.json`
Start from an existing site: `hn` is the simplest real one, `x` the most complete.
- `id` matches `[a-z0-9_]+` and equals the folder name. It becomes `platform` in item records.
- `version` is `YYYY.MM.DD-n`. Bump it on every change, because devices only take newer versions. The date part is compared as a string and `n` as an integer, so `-10` is newer than `-9`.
- `keep_params`: query params are stripped from URLs unless listed here, per path regex. Keep only what you need.
- `surfaces`: the first match wins. `arrival` is `chosen` when the user picked the content (following, profile, search, thread) or `served` when the platform picked it (for you, explore, reels). Item kinds marked **served** in `spec/kinds.md` stay served on every surface.
- `private_surfaces`: pages where nothing may be recorded (DMs, chats, close-friends content). A remote update can add entries but never remove one (spec/signing.md), so list generously.
- `items.selector` matches one element per feed item. `items.id` must give a stable platform id; an empty id means "not an item". Prefer the element Quiet Feed marks (`data-ind-hidden`, `data-ind-action`) or an ancestor of it.
- Regexes are JavaScript, compiled with `u`, with no lookbehind. Selectors may use `:has()`.
- `overlays`: selectors for things that cover the feed (modals, media viewers). Dwell pauses while one is present.

## 2. Capture fixtures
1. Use the probe extension (`spikes/2-nightly-probe`, "snap" button) on each surface, at desktop width and at phone width (under 700 px).
2. Save the captures as `fixtures/desktop-<name>.html` and `fixtures/mobile-<name>.html`. The first line must be the header comment (`<!-- fixture url=… viewport=WxH dpr=n captured=… scrubbed=… -->`). The harness reads `url` for path-based rules and `viewport` for the layout.
3. Scrub text unless the site is public and you were logged out.
4. **Read every fixture before committing it.** Handles and ids stay in links even when text is scrubbed. Replace every account name with an invented one (in links, in link text and in the expected file): the repository holds no real accounts, on public sites too.
5. Rules that read the platform's own labels ("Ad", "Sponsored", "Following") need those labels unscrubbed. Fix them by hand.
6. Capture every private surface too, with `"private": true` in its expected file. The test checks that nothing at all is extracted or emitted there.

## 3. Write `.expected.json`
```json
{ "layout": "mobile", "surface": "x:for_you", "page_type": "feed", "private": false,
  "items": [{ "platform_item_id": "1868…", "kind": "post", "author": "someuser", "text_prefix": "xxxx xx", "media_type": "image" }] }
```
List every item in document order. For long pages, list a few and add `"min_items": n`. Fields you leave out are not checked.

## 4. Add the test
```ts
// sites/<id>/site.test.ts
import { siteFixtureSuite } from '@rot-report/core/harness';
import hooks from './hooks'; // only if you have hooks
import def from './site.json';

siteFixtureSuite(import.meta.dirname, def, hooks);
```
Run it with `npm test -w @rot-report/core -- sites/<id>`. The suite:
- validates `site.json`;
- checks that there are desktop and mobile fixtures;
- runs the adapter over each fixture and compares the result with its expected file;
- runs the whole collector over each fixture. Private fixtures must emit nothing.

## 5. Register the site
- Add the definition to `bundledDefinitions` in `sites/index.ts`.
- If it has hooks, add them to `sites/hooks.ts`.
- Update the site's README: coverage, gaps and "Last verified live".

## 6. Ship a fix without a release
Definitions are signed and published to the server. Devices pick them up within 6 hours (PRD §7.1).
```sh
node scripts/definitions/build-manifest.mjs     # validate, hash and sign into dist/definitions/
node scripts/definitions/publish.mjs            # dry run: prints the wrangler command
node scripts/definitions/publish.mjs --execute  # publishes to the remote D1
```
Hook changes and new sites still need a new build.
