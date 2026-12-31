# Rot Report browser extension

The info-diet extension measures what you read in the browser and sends it to **your own** Rot Report server. It never blocks or hides anything. Targets: Brave desktop, and Brave Nightly on Android (experimental extension support). Both use the same MV3 build, made with WXT.

What it does:

- **Content script** (every http(s) page): runs the core collector (`packages/core`, `createCollector`) with the site definitions (`sites/*`). The collector records:
  - visits: engaged time, scroll depth, read state, and arrival (chosen, served, redirected or unknown)
  - feed items seen on X, Instagram and Hacker News
  - focused-time spans

  It then hands the records to the service worker.
- **Service worker** does five jobs:
  - **Buffering.** Records go into extension IndexedDB, merged locally with the same rules the server uses (`spec/records.md`). The buffer keeps at most 50,000 records, each for at most 30 days; the oldest go first, and the options page says how many were dropped. Text waits for at most 24 hours: a waiting record captured more than a day ago keeps its numbers and loses its text (a feed item its `text`; a visit to X or Instagram its `title` and `excerpt`). Text older than that is never uploaded (it is checked whenever the buffer is written or read for an upload). A pass over the whole buffer, started by sync runs at most once in 5 minutes, removes it from storage, so this also holds after the browser was closed for days; until that pass, old text can sit in storage up to 5 minutes longer.
  - **Uploading.** It uploads to `POST /ingest` every 30 s (alarm), and soon after page activity. Batches are at most 500 records or 1 MB. On failure it backs off: 30 s, doubling, up to 30 min. A 401 stops uploads and asks you to pair again; a 413 splits the batch; records the server rejects are dropped. The server reads a post's text once, to sort it, and does not keep it. If it could not sort a record this time (its AI was down or busy) it asks for the record again (`resend` in its answer): the extension keeps that record after the upload and sends it again later. The wait is 5 minutes at first and doubles each time the server asks again, up to 4 hours; it stops when the server no longer asks, or when the record is more than 24 hours old (it is then deleted and never sent again). When the server only had no room for a record in that upload (`resend_soon`), the extension sends it again at the next sync instead, with no wait added.
  - **Settings and site definitions.** It fetches `GET /settings` (ETag) and the remote site definitions on start and every 6 h. Definitions are checked: Ed25519 signature, sha256, schema, `min_core`, privacy floor. It falls back to last-good, then to the definitions bundled with the build. Deletion tombstones are applied to the buffer.
  - **Browser signals pages can't see.** Window focus, the `webNavigation` transition type, which feed item a link was opened from, and audible background tabs (recorded as `focus_span` with kind `media`).
  - **Local rollup** for the popup.
- **Popup** shows today and this week **for this device**, computed locally, because a device token can't read the server. It shows:
  - engaged time and pages
  - feed checks
  - chosen vs served vs blocked
  - read vs skimmed
  - top sites and accounts

  It also has tag buttons for the current site (`POST /tags`), sync status, and a link to the dashboard for all devices.
- **Options page:** pairing, connection, sync status, mode, definitions (version and where each came from), exclusions (read-only), Sync now, and Disconnect.

## Build

Needs Node 22.18 or newer.

```sh
cd apps/extension
npm ci             # or npm install
npm run build      # unpacked MV3 folder: .output/chrome-mv3/
npm run zip        # .output/rot-report-<version>-chrome.zip
npm test           # vitest unit tests
npm run compile    # typecheck
npm run verify     # build + Playwright end-to-end check (below)
```

`packages/core` and `sites/*` are compiled into the bundle through relative paths (`../../packages/core/src`, `../../sites/index.ts`), so the extension builds from a plain checkout of the repo. Only `npm ci` in this folder is needed, not in the repo root. The release workflow does exactly that on `ext-v*` tags.

## Install on Brave desktop (unpacked)

1. `npm run build`, or download `rot-report-<version>-chrome.zip` from the GitHub release and unzip it into a folder you keep, such as `~/Extensions/rot-report`.
   - Brave loads the extension from that folder every time it starts. Don't leave it in Downloads.
   - Don't move, rename or delete the folder. That removes the extension, along with any records it hasn't uploaded yet.
   - **To update:** unzip the new release over the same folder, then click reload on the extension's card. The id and pairing stay the same.
2. Open `brave://extensions` and turn on **Developer mode** (top right).
3. Click **Load unpacked** and pick `apps/extension/.output/chrome-mv3`, or the unzipped folder. `manifest.json` must be at its top level.
4. The options page opens from the toolbar popup (**Settings**). Pair the extension there (see below).

After a rebuild, click the reload icon on the extension's card.

The manifest carries a public `key`, so the extension id is always **`nhcejipnkmlobheepoiljoggjffamkjp`**, on every machine and for every unpacked load. The private half of that key was thrown away. The extension is only ever loaded unpacked; it is never packed as a `.crx`.

## Install from a GitHub release

Pushing a tag `ext-v<version>` (it must match `package.json`'s `version`) runs `.github/workflows/release-extension.yml`. The workflow runs `npm ci && npm run zip` here and attaches `.output/rot-report-<version>-chrome.zip` to a GitHub release. Download the zip, unzip it, and load the folder as above.

## Install on Brave Nightly for Android (best effort, D-16)

> Researched on 2026-12-17 for the spike 2 probe (`spikes/2-nightly-probe/README.md`), not yet confirmed on a device. The feature is new and changes from build to build.

1. **Install a recent Nightly.** Extension support first shipped in Nightly 1.102.25. The phone extensions page arrived in 1.102.53 and 1.103.x, with a fix in 1.103.38. Get the newest build. You may need the APK from [brave-browser releases](https://github.com/brave/brave-browser/releases) (`Bravearm64Universal.apk`) if the Play Store lags behind.
2. **Turn on the flag:** go to `brave://flags/#brave-android-extensions`, set it to Enabled, and restart Nightly.
3. **Get the unpacked folder onto the phone.** Either:
   - run `adb push .output/chrome-mv3 /sdcard/Download/rot-report`, or
   - copy the release zip to the phone and unzip it with the Files app.

   `manifest.json` must be at the top of the folder you pick. Don't pick a folder that contains `node_modules` or `.git`.
4. **Load it.** Open `brave://extensions`, turn on **Developer mode**, tap **Load unpacked**, and pick the folder. Turn off screen overlays (chat bubbles, floating apps) first: they make the install dialog ignore taps.
5. **Open the popup** from the app menu: **Extensions** opens a bottom sheet that lists extensions and opens their popups. If that doesn't work, type the pages into the address bar. The id is pinned, so these URLs work on every install:
   - `chrome-extension://nhcejipnkmlobheepoiljoggjffamkjp/options.html`
   - `chrome-extension://nhcejipnkmlobheepoiljoggjffamkjp/popup.html`

**Content-script-only mode.** Nightly may lack `tabs`, `windows`, `webNavigation` or `alarms`. The service worker checks for them on every start. If any are missing, the extension keeps working with what pages can measure:

- engaged time and feed items still work
- focus comes from page visibility
- arrival is mostly `unknown`, except on adapter surfaces and links from feed items
- uploads run after page activity and on **Sync now** instead of on a timer

The options page and the popup show which mode is active, and which APIs are missing.

## Pairing

**One click (0.1.7):** in this browser, open your dashboard's Devices page and click **Pair this browser**. The extension opens its settings with your server's address and a code filled in; check the address and click **Connect**. The address always comes from the page you clicked on (the browser reports it, the page can't fake it), and nothing pairs until you confirm. Any page can make this offer, so it is taken only from a page you have just clicked on, not twice within a few seconds, and Connect waits a second before it can be pressed. If this browser is already connected to another server, the settings page names both and says what connecting would replace. Pairing again from the same browser replaces its old token on the server.

**By hand** (another browser or a phone):

1. On your dashboard (`<server>/app`), open Devices → **Code for another device**. It shows a 10-character code, valid once for 10 minutes.
2. In the extension's options page, enter the server URL (`https://…`; `http://` is allowed only for `localhost`), the code, and optionally a device name. Then click **Connect**. Only the domain is used, so pasting the dashboard link (`https://…/app/devices`) works too. An address that isn't a Rot Report server gets a plain message saying so.
3. The extension calls `POST /pair` and stores the returned **ingest token** in `chrome.storage.local`. The token is send-only: it can upload records, read `/settings` and `/definitions/*`, and set tags. It can't read your data.

Nothing is recorded until the extension is paired. If the token is revoked, uploads stop with "re-pair needed", and recording pauses until you pair again (nothing recorded then could ever upload). Records already waiting are kept and upload after re-pairing. **Disconnect** deletes:

- the token
- the records waiting to upload
- the cached settings and definitions
- this device's local summary

The device id is kept.

## Permissions, and why

| Permission | Why |
|---|---|
| Host access to all sites (`<all_urls>`) | The content script has to run on the pages you read to measure them. Exclusions are checked at runtime, before anything is recorded. The same permission lets the service worker reach your server, whatever its URL. |
| `tabs` | Which tab is active, audible background tabs, the current site for the popup's tag buttons |
| `webNavigation` | How a page was opened (typed, link, bookmark, search, reload), for chosen vs served, and which tab a link opened into |
| `idle` | Screen lock, to stop counting focus and background audio |
| `alarms` | Upload every 30 s, and refresh settings and definitions every 6 h, even while no page is active |
| `storage` | Token, device id, status (`chrome.storage.local`). Records wait in extension IndexedDB. |
| `scripting` | After an install, update or reload, puts a fresh content script into tabs that were already open, so they keep being measured without reloading each one |

The extension doesn't ask for `downloads`, `history`, `cookies` or `webRequest`, and it runs no remote code. Remote site definitions are JSON data: they're checked against a signature made with the key your build carries (your own, if you built the extension after step 1 of the self-hosting guide; this project's, if you installed a release zip), and they can never remove a bundled private surface. Private windows are your choice: the extension runs there only if you turn on Brave's "Allow in Private" switch for it (off by default).

## Privacy notes

- Records go only to the server you paired with. Nothing else is contacted.
- URLs lose their query strings and fragments before anything is stored. The exception is per-site allow-listed parameters, such as `id` on HN item pages.
- **Never recorded:**
  - private windows, unless you turn on Brave's "Allow in Private" for the extension
  - banking, health and payment pages: any host with bank, health, clinic, pharmacy, hospital, insurance, patient or mychart anywhere in its name, plus a short list of named banks, brokers, payment and health services
  - sign-in, password-reset, magic-link, invite, verify and unsubscribe pages
  - webmail and chat
  - document editors
  - password managers, sign-in and SSO pages
  - localhost, private IPs and intranet hosts
  - hosts you exclude on the dashboard
  - private surfaces on supported sites (X and Instagram DMs)
- Search result pages keep no title (it would contain your search) unless that site's text policy is `full`. Path segments that look like tokens or keys are replaced with `:token`.
- Text follows your text policy, and hard caps apply whatever the policy says: titles 300 characters, excerpts 500, feed items 4,000.
- A page can tell the extension is installed: each time the extension starts in a page it sends an event there, named with the extension's id, and the page can listen for it. The page can read nothing that is recorded, and sending that event itself does not stop the page being measured.
- Deletions you make on the dashboard reach the device as tombstones. Matching records still waiting to upload are dropped, and the popup's local summary forgets them too.

## End-to-end check (Playwright)

```sh
npm run verify            # build, then verify/verify.mjs (about 1 min)
HEADED=1 node verify/verify.mjs
```

The check works like this:

1. It starts a **local mock server** (`verify/mock-server.mjs`), which implements `/pair`, `/ingest`, `/settings` (ETag), `/definitions/*` (nothing published, to exercise the bundled fallback), and `/tags`.
2. It loads the built extension into Playwright's Chromium in new headless mode.
3. It pairs through the options page: first with an address that isn't a Rot Report server (expects a plain message), then by pasting the dashboard link `<mock>/app/devices`.
4. It browses news.ycombinator.com (front page, then a comments page) and visits an excluded host, `example.org`, which is in the mock's settings.
5. It syncs, then checks the visit and item records that arrived.
6. It checks the popup: local summary, tagging, and phone-width layout.
7. It runs the after-update re-injection (the test browser can't reload a command-line-loaded extension, so it calls the worker's re-inject directly) and checks that a live tab is skipped, that a freshly injected content script measures an already-open page, that the copy before it steps aside, and that a page sending WXT's "script started" event does not stop its own measurement.
8. It revokes the token to check the 401 "re-pair" path and that nothing new is recorded meanwhile, pairs again from the mock dashboard's button (an offer from a page that was not clicked must do nothing), then disconnects.

Output goes to `verify/out/`: `records.json`, `checks.json` and screenshots. Playwright is pinned to 1.65.2, the same as the probe. If its Chromium is missing, run `npx playwright install chromium`.

## Layout

```
entrypoints/background.ts   service worker: wires browser events to lib/engine.ts
entrypoints/content.ts      collector host on every http(s) page
entrypoints/popup/          today / this week for this device, tags, sync status
entrypoints/options/        pairing, status, definitions, exclusions, disconnect
lib/engine.ts               SW logic: ingest, sync scheduling, refresh, pairing, tabs/focus/nav/media
lib/buffer.ts, merge.ts     IndexedDB upload buffer with local merge (records.md)
lib/sync.ts                 POST /ingest batches, backoff, 401/413/rejected handling
lib/settings.ts             GET /settings with ETag
lib/tombstones.ts           deletion tombstones
lib/definitions.ts          remote definitions: fetch, verify (core), last-good, fallback
lib/rollup.ts               local per-day rollup for the popup
lib/opener.ts               link-from-feed-item detection
lib/pair-offer.ts           the guards on a page's offer to pair
lib/context.ts              when a content script is finished (the page can't say so)
test/                       vitest (fake-indexeddb, fake fetch, throwaway Ed25519 keys)
verify/                     mock server + Playwright check
```
