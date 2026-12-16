# Spike 2 + 3 result: Brave Nightly on Android

Status: **desktop baseline done (automated); Android not yet run.**

PRD references: §14 spikes 2 and 3, §11.4 (permissions), §6.4 (arrival signals).

## 1. Desktop baseline (Playwright, 2026-12-17)

Setup:
- Playwright 1.65.2 with bundled Chromium 159.0.8154.6, new headless mode, on macOS arm64
- Persistent context with `--load-extension`
- Script: `verify/verify.mjs`, full run with the 70 s alarm wait
- Result: **41/42 checks passed, 0 failed, 1 soft warning**

This is Chromium, not Brave desktop. It shows the probe itself works, and gives the reference values the Android run is compared against.

| Probe | Desktop result | Details |
|---|---|---|
| Extension loads; id pinned by manifest `key` | pass | `bmadbpgoiggbemecnicahfjipndnphia` |
| `runtime.onInstalled` | pass | `reason=install` |
| `runtime.onStartup` | pending | Expected: it only fires after a browser restart, which the run doesn't do |
| `storage.local` read/write | pass | round-trip ok |
| IndexedDB from SW | pass | round-trip ok |
| `tabs.query` | pass | |
| `tabs.onActivated` | pass | |
| `tabs.onUpdated` | pass | keys seen: status, url, title, favIconUrl |
| `windows.getAll` | pass | 1 normal window, focused |
| `windows.onFocusChanged` | pass | Fired when a second window opened. No `WINDOW_ID_NONE` seen (headless never loses OS focus). |
| `webNavigation.onCommitted` | pass | `typed` (address bar), `link` (tabs opened by the extension), `start_page`; qualifiers empty |
| `idle.queryState` + `setDetectionInterval(15)` | pass | |
| `idle.onStateChanged` | pass | `idle` then `active` |
| `alarms.create` (1 min) | pass | |
| `alarms.onAlarm` | pass | Fired once, 4 ms late, in the 70 s window |
| SW lifetime | info | One boot, alive 60 s or more while events kept coming |
| Action popup | pass | Opened as a real popup via `chrome.action.openPopup()` (300x233, "NOT in a tab") |
| Options page | pass | `options_ui.open_in_tab` |
| Results page | pass | |
| Content script on HN | pass | `sender.tab` set; sendMessage to SW in about 1 ms; IntersectionObserver fired; MutationObserver 9 records in 10 s; counts arrived (pointerdown, wheel, scroll, keydown) |
| Content script on Instagram (logged out) | pass | ran; IO fired; `visibilitychange` seen |
| Content script on X (logged out) | **warn** | x.com returned an HTTP error page to headless Chromium (bot check), so the script never ran. Not a probe bug; re-check on a real browser. |
| `fetch` from SW | pass | `https://news.ycombinator.com/robots.txt`, HTTP 200 |
| Fixture capture (snap button) | pass | HN, 33 KB, about 2 ms to build |
| Fixture stored in IndexedDB | pass | last-10 list visible on the results page |
| Delivery tab (`tabs.create`) | pass | |
| Fixture `<a download>` from extension page | pass | Automatic download with no user gesture, named `hn-desktop-<stamp>.html`. At a 390 px viewport it was named `hn-mobile-<stamp>.html`. |
| Fixture checks | pass | Header comment present. No script, noscript or iframe. No `on*` handlers. No `auth=`/`token=` in URLs. HN classes (`athing`, `titleline`) and `href`s kept. Text and `<title>` scrubbed (`xxxxxx xxxx`); no stray letters or digits in text nodes. |
| Report download (`<a download>`) | pass | valid JSON |
| Report copy | pass | `navigator.clipboard.writeText` |
| `downloads` optional permission | not run | The permission prompt can't be automated; it's tested by hand on the phone |

Artifacts from the run, regenerated each time, are in `verify/out/`: fixtures, the report JSON, `desktop-storage.json` and `checks.json`.

## 2. Android results (Brave Nightly), to fill in on device

- Nightly version (`brave://version`):
- Android version / device:
- Date:
- How it was installed (flag name, folder location, picker, zip or folder):
- Report JSON saved at:

| Probe | Result (pass / fail / partial / pending) | Notes |
|---|---|---|
| Flag + Load unpacked worked | | |
| Extension id = `bmadbpgoiggbemecnicahfjipndnphia` | | |
| `runtime.onInstalled` | | |
| `runtime.onStartup` (after restarting Nightly) | | |
| `storage.local` | | |
| IndexedDB from SW | | |
| `tabs.query` / `onActivated` / `onUpdated` | | |
| `windows.getAll` | | |
| `windows.onFocusChanged` (any events at all? `WINDOW_ID_NONE` on app switch?) | | |
| `webNavigation.onCommitted` (which transition types? `typed`? `link`? qualifiers?) | | |
| `idle.queryState` / `onStateChanged` (`locked` on screen off?) | | |
| `alarms.onAlarm` (fires? gaps over 90 s while locked? max gap) | | |
| SW lifetime (boots, median and max seconds) | | |
| Action popup (menu sheet? "NOT in a tab"?) | | |
| Options page | | |
| Results page via typed `chrome-extension://` URL | | |
| Content script on X (ran, `sender.tab`, sendMessage) | | |
| Content script on Instagram | | |
| Content script on HN | | |
| `visibilitychange` / focus / blur on app switch and lock | | |
| IntersectionObserver / MutationObserver | | |
| touchstart / pointerdown / scroll counts arriving | | |
| `fetch` from SW (URL used) | | |
| Fixture: snap button visible and usable | | |
| Fixture: delivery tab opened | | |
| Fixture: `<a download>` landed in Downloads | | |
| Fixture: IndexedDB fallback + Copy HTML worked | | |
| Report: copy / download | | |
| `downloads` optional permission | | |
| `permissions.request` prompt (fetch origin) | | |
| Survives a Nightly update (flag, extension, id) | | |

### Fixtures captured (spike 3)

| Site | Surface | File | Notes (selectors that look stable, surprises) |
|---|---|---|---|
| X | For You | | |
| X | Following | | |
| X | Post detail | | |
| X | Profile | | |
| X | Search | | |
| IG | Home | | |
| IG | Explore | | |
| IG | Post | | |
| IG | Profile | | |
| HN | Front page | | |
| HN | Item | | |

## 3. Fallback decision

From PRD §14, spike 2: **if APIs are missing, Brave Nightly on Android runs a content-script-only mode.** In that mode:

- engaged time and items still work, because they come from the content script (visibility, input events, IntersectionObserver, MutationObserver)
- arrival becomes mostly `unknown`, because there are no `webNavigation` transition types (see the §6.4 table)
- Focus comes from page visibility (`document.visibilityState` and focus/blur) rather than `windows.onFocusChanged`

Decide from the Android table:

- [ ] **Full mode works on Android.** Every required probe passes: `tabs`, `windows.onFocusChanged`, `webNavigation`, `idle`, `alarms`, popup, options, content script + messaging. Same build, no special-casing.
- [ ] **Partial.** List which APIs are missing and which collector features fall back:
- [ ] **Content-script-only mode.** Background APIs are unusable, but content scripts and messaging, or `storage.local` straight from the content script, work.
- [ ] **No extension path.** Content scripts don't run either. Android capture then relies on Quiet Feed's WebView collector only.

Batching and upload: if `alarms` don't fire while the screen is locked, flush on page activity and on `visibilitychange → hidden` instead (§6.1 already allows "alarm ≥30 s **or** page activity").

Decision: _(fill in)_
