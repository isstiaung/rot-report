# Spike 2 + 3: Brave Nightly (Android) probe extension

Throwaway MV3 extension, built with WXT 0.21. It answers two PRD questions (§14):

- **Spike 2:** which extension APIs actually work in Brave Nightly on Android.
- **Spike 3:** capturing X, Instagram and HN page fixtures from mobile web.

It records results; it measures nothing for the real product. Results are written down in [`RESULT.md`](RESULT.md).

## What it probes

The service worker runs the probe suite on every start, which covers install. Results go to `chrome.storage.local`, so they survive service-worker restarts. Event-based probes start as `pending` and turn `pass` when the event first fires. A probe that stays `pending` is a finding too.

| Probe id | What it checks |
|---|---|
| `env` | `runtime.getPlatformInfo`, UA, extension id |
| `runtime.onInstalled` / `runtime.onStartup` | Lifecycle events. `onStartup` only fires after a full browser restart. |
| `storage.local` | Write + read round-trip |
| `indexedDB.sw` | IndexedDB open / write / read from the service worker |
| `tabs.query`, `tabs.onActivated`, `tabs.onUpdated` | Tab API and events (with a tally of `changeInfo` keys) |
| `windows.getAll`, `windows.onFocusChanged` | Window API; **every** focus event is logged with a timestamp. `WINDOW_ID_NONE` means the browser lost focus. |
| `webNavigation.api`, `webNavigation.onCommitted` | Top-frame commits, logging `transitionType` + `transitionQualifiers` per navigation, plus a tally |
| `idle.queryState`, `idle.onStateChanged` | `queryState(15)`, `setDetectionInterval(15)`, and state change events |
| `alarms.create`, `alarms.onAlarm` | A 1-minute repeating alarm. Each firing is logged with how late it was and the gap since the last one. Gaps over 90 s are counted: they show whether alarms fire while the screen is off. |
| `sw.lifetime` | One record per service-worker boot (first event to last event). Each alarm and each event is a heartbeat. |
| `page.popup`, `page.options`, `page.results` | Each extension page records when it loads, and whether it loaded as a real action popup or as a tab |
| `action.api` | `chrome.action` present; `openPopup` present |
| `cs.<site>` and `cs.<site>.*` | Content script on `x.com`, `*.instagram.com` and `news.ycombinator.com`. Records that it ran, whether `sender.tab` was set, `visibilityState` at load, `IntersectionObserver` callback, `MutationObserver` records, and counts of `pointerdown` / `touchstart` / `scroll` / `wheel` / `keydown` / `focus` / `blur` / `visibilitychange`. The `cs.<site>.sendMessage` probe shows whether `runtime.sendMessage` to the service worker works, and its latency. |
| `fetch` | `fetch()` from the service worker to the URL set on the options page (skipped when empty). Saving asks for an optional host permission for that origin, which also probes `permissions.request`. |
| `fixture.*` | Capture pipeline (see below) |
| `report.copy`, `report.anchorDownload` | Whether the clipboard and `<a download>` work from an extension page |
| `downloads.optional` | `downloads` is **not** requested at install. It is an `optional_permissions` entry. The results page has a "Request downloads + test" button that asks for it and calls `downloads.download`. |
| `permissions` | What was actually granted |

If `runtime.sendMessage` fails, content scripts and pages write the failure straight into `storage.local` under `fallback`. The results page shows these under "Messaging failures".

Downloads can't be detected from page code. So every download attempt is recorded as `partial`, followed by **"Yes, it downloaded" / "No"** buttons. Tap the one that matches what happened, and the probe flips to `pass` or `fail`.

### Permissions requested

`tabs`, `webNavigation`, `idle`, `alarms`, `storage`, and host permissions for the three sites. Optional: `downloads`, and `https://*/*` + `http://*/*` (requested only for the fetch-probe origin). `windows` needs no permission.

### Extension id

The manifest has a `key`, so the id is always **`bmadbpgoiggbemecnicahfjipndnphia`**, on every machine and for every unpacked load. On a phone with no toolbar you can type the pages straight into the address bar:

- `chrome-extension://bmadbpgoiggbemecnicahfjipndnphia/results.html`
- `chrome-extension://bmadbpgoiggbemecnicahfjipndnphia/options.html`
- `chrome-extension://bmadbpgoiggbemecnicahfjipndnphia/popup.html` (as a tab; it then records "loaded as a tab")

## Fixture capture (spike 3)

On the three sites, a small purple **snap** button sits at the bottom-left of the page. You can turn it off on the options page; it is on by default. The popup also has "Capture this tab".

A snapshot is `document.documentElement.outerHTML` of a clone, after these steps:

- Removed:
  - `<script>`, `<noscript>` and `<iframe>`
  - `<link rel=preload|prefetch|modulepreload>`
  - all `on*` attributes
  - HTML comments
  - the probe's own button and toast
- **Always**, scrub on or off:
  - Secret-looking query params are removed from `href`, `src` and `action`: `auth`, `token`, `csrf`, `*session*`, `sig`, `code`, `state`, and similar. For example, HN vote and logout links carry `auth=` when you're logged in.
  - `csrf` / `token` meta tags are blanked.
- Kept: every other attribute, including `class`, `data-testid`, `aria-*`, `role` and `href`.
- **Text scrub** (on by default):
  - Every letter becomes `x` and every digit `0`, in text nodes (except `<style>`) and in the `alt`, `aria-label`, `aria-description`, `aria-valuetext`, `title` and `placeholder` attributes.
  - Description meta tags (`description`, `og:*`, `twitter:*`) are scrubbed too.
  - Length, whitespace, punctuation and emoji are kept.
  - **This is not anonymisation.** Handles and ids still appear in `href`s, `data-testid`s and image URLs. Read a fixture before committing it.
- A header comment comes first, after the doctype. It records the URL (query stripped), viewport, devicePixelRatio, userAgent, timestamp and scrub on/off.
- File name: `<site>-<layout>-<yyyymmdd-hhmm>.html`. `layout` is `mobile` when the viewport is narrower than 700 px, otherwise `desktop`. Sites are `x`, `ig` and `hn`.
- Not captured: shadow DOM content, canvas, and form input state.

Delivery is two paths, and both are recorded:

1. The service worker stores the capture in extension IndexedDB, keeping the last 10 (`fixture.idb`). It then opens `deliver.html?id=…` in a new tab (`fixture.deliverTab`). That page immediately tries blob + `<a download>` (`fixture.anchorDownload`), then shows the confirm buttons, "Download again", and "Copy HTML".
2. Fallback: the results page lists the stored captures, each with Download and Copy HTML buttons.

## Build

Needs Node 20+ (tested with Node 22).

```sh
cd spikes/2-nightly-probe
npm install
npm run build      # unpacked MV3 folder: .output/chrome-mv3/
npm run zip        # .output/info-diet-nightly-probe-0.1.0-chrome.zip
npm run compile    # typecheck only
```

## Install on Brave desktop

1. `npm run build`
2. Open `brave://extensions` and turn on **Developer mode** (top right).
3. Click **Load unpacked** and pick `spikes/2-nightly-probe/.output/chrome-mv3`.
4. Open the results page from the toolbar popup, or at `chrome-extension://bmadbpgoiggbemecnicahfjipndnphia/results.html`.

After a rebuild, click the reload icon on the extension's card.

## Desktop verification (Playwright)

```sh
npm run verify               # build + verify/verify.mjs, about 2 min (waits 70 s for the first alarm)
SKIP_ALARM=1 node verify/verify.mjs   # about 30 s, skips the alarm check
HEADED=1 node verify/verify.mjs       # watch it
```

It loads the build into Playwright's bundled Chromium in new headless mode, using a throwaway profile in `verify/.profile`. Then it:

- drives the results, options and popup pages
- opens HN, scrolls and types, taps **snap**, and checks the downloaded fixture (header, scrubbing, removed elements, kept structure)
- repeats the capture at a phone-sized viewport
- downloads and copies the report
- tries the logged-out X and Instagram front pages
- writes everything to `verify/out/` (fixtures, report, `desktop-storage.json`, `checks.json`)

Playwright is pinned to 1.65.2 because that version's Chromium (rev 1255) was already in the local cache. If yours is missing, run `npx playwright install chromium`.

## Install on Brave Nightly for Android

> **From docs/forums, not yet verified on device.** This was researched on 2026-12-17. The feature is days to weeks old and changes from build to build.

1. **Install a recent Nightly.**
   - Extension support merged on 2026-11-19 ([brave-core#40844](https://github.com/brave/brave-core/pull/40844)) and first shipped in Nightly 1.102.25 ([PiunikaWeb, 2026-11-23](https://piunikaweb.com/2026/11/23/brave-nightly-now-supports-extensions-on-android-but-theres-a-catch/)).
   - The phone extensions page and the menu entries came later, in 1.102.53 and 1.103.x. The extensions-page fix is in 1.103.38, from 2026-12-14. So get the newest build.
   - The Play Store Nightly lagged behind GitHub, so you may need the APK from [brave-browser releases](https://github.com/brave/brave-browser/releases) (`Bravearm64Universal.apk`).
2. **Turn on the flag.** Open `brave://flags/#brave-android-extensions` (feature `BraveAndroidExtensions`, off by default), set it to Enabled, and restart Nightly ([brave-browser#59354](https://github.com/brave/brave-browser/issues/59354)).
3. **Get the unpacked folder onto the phone.** Either works:
   - `adb push .output/chrome-mv3 /sdcard/Download/info-diet-probe`, or
   - copy `.output/info-diet-nightly-probe-0.1.0-chrome.zip` to the phone and unzip it with the Files app.

   Either way, `manifest.json` must be at the top of the folder you pick. Don't pick a folder that contains `node_modules` or `.git`; large folders are reported to load slowly ([Hooked README](https://github.com/Arbesa40/Hooked), [cromite#2930](https://github.com/uazo/cromite/issues/2930)).
4. **Load it.** Open `brave://extensions`, turn on **Developer mode**, tap **Load unpacked**, and pick the folder. A Brave developer confirmed on 2026-12-14 that unpacked extensions are supported through Developer mode ([brave-browser#4493](https://github.com/brave/brave-browser/issues/4493)).
   - **Unconfirmed:** what the picker looks like. Other Chromium Android forks use the Android system folder picker, so Downloads should be reachable. I found no Brave source that says so.
   - **Unconfirmed:** whether a `.zip` or `.crx` loads directly. Assume an unzipped folder.
5. **Turn off screen overlays before installing.** Chat bubbles and floating apps make the install dialog ignore taps ([brave-browser#62822](https://github.com/brave/brave-browser/issues/62822)).
6. **Open the popup** from the app menu: tap **Extensions** for a bottom sheet that lists extensions and opens their popups ([brave-browser#62228](https://github.com/brave/brave-browser/issues/62228), [brave-core#42198](https://github.com/brave/brave-core/pull/42198)). Pinned extensions also show directly in the menu ([brave-browser#62561](https://github.com/brave/brave-browser/issues/62561)). This is disabled on `brave://` pages. If none of it works, type the `chrome-extension://bmadbpgoiggbemecnicahfjipndnphia/...` URLs above.

Known limitations reported so far:

- No toolbar button on phones; toolbar UI is for tablets and foldables only.
- No DevTools for extensions yet, so the results page is the only window into the service worker.
- Preview pages have no tab id, so `sender.tab` is missing there. The `cs.*` probe records this.
- `chrome_url_overrides` doesn't work. A narrow popup leaves a gap in the sheet.
- Unknown: whether the flag and the unpacked extension survive a Nightly update. The protocol below checks this.
- Unpacked ids normally depend on the folder path. The manifest `key` here should keep the id fixed, but that is untested on Brave Android.

## 30-minute test protocol (Android)

Do it in one sitting, with the phone on battery (not charging), so Doze behaves normally.

1. **Install** (steps above). Note the Nightly version from `brave://version`.
2. **Open the results page.** Use Menu → Extensions → probe → Results, or type the `results.html` URL. Check that the first probes are filled in. Note whether the popup opened in the sheet (`page.popup` says "NOT in a tab") or only as a tab.
3. **Open the options page** from the results page link, and from `brave://extensions` → Details → Extension options if that exists. Optionally set the fetch URL (your Worker's health URL, or any HTTPS URL) and tap "Save and run fetch probe now". Note whether a permission prompt appears.
4. **Browse for 5 to 10 minutes:**
   - X: For You, then Following, then a thread
   - Instagram: home, then Explore, then Reels
   - HN: front page, then a comments page
   - Switch tabs a few times, open a link from a feed, and type a URL once (this gives `webNavigation` a `typed` transition).
5. **Switch apps.** Go to another app for about 1 minute, then come back. This should produce `visibilitychange`, `blur`/`focus`, and maybe `windows.onFocusChanged`.
6. **Lock the phone for at least 5 minutes**, with the screen off and Nightly in the foreground before you lock. Unlock and go back to the results page. Check:
   - `alarms.onAlarm`: fires and gaps over 90 s
   - `idle.onStateChanged`: did `locked` show up?
   - `sw.lifetime`
7. **Capture fixtures.** One per site per surface, with scrub on (the default). Tap **snap** on each:
   - X: For You, Following, a post detail, a profile, search results
   - IG: home feed, Explore, a post, a profile
   - HN: front page, an item page

   For each capture, note whether the download tab opened and whether the file landed in Downloads. Tap Yes/No on the deliver page. If downloads don't work, use **Copy HTML** on the deliver page or on the results page's capture list.
8. On the results page, tap **"Request downloads + test"** once and answer Yes/No.
9. Tap **"Download report"** (then Yes/No), then **"Copy report as JSON"**. Paste the JSON somewhere you can reach from the Mac (a note to yourself, an email, or a gist).
10. **Update survival (later):** after the next Nightly update, check that the flag is still on, the extension is still loaded, and the id is unchanged. Write the result in `RESULT.md`.

Then fill in the Android half of `RESULT.md`. Copy the captured fixtures into the repo's fixture folder only after reading them; see the scrub caveats above.

## Layout

```
entrypoints/background.ts      service worker: probe suite, event log, fixture store + delivery tab
entrypoints/content.ts         content script on X / IG / HN: page signals + snap button
entrypoints/popup/             action popup
entrypoints/options/           options page (fetch URL, snap toggle, scrub toggle)
entrypoints/results/           results.html: probe table, captures, live log, copy/download/clear
entrypoints/deliver/           deliver.html: per-capture download page
lib/snapshot.ts                fixture snapshot + scrub
lib/idb.ts, lib/shared.ts, lib/page.ts
verify/verify.mjs              Playwright desktop check
```
