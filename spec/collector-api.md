# Collector API (page side)

`@info-diet/core` exposes one entry point for hosts: the extension content script (ES module import) and Quiet Feed's WebView (the IIFE build, global `RotReportCollector`). Core touches only the page: no storage, no network, no extension APIs.

```ts
import { createCollector } from '@info-diet/core';

const collector = createCollector({
  source: 'extension',                    // or 'quietfeed-android'
  deviceId: '01J…',                       // ULID made once per install by the host
  sink: (record) => { /* host buffers + uploads */ },
  settings: deviceSettings,               // spec/api.md DeviceSettings (may be partial; core fills defaults)
  definitions: [xDef, igDef, hnDef],      // validated SiteDefinition objects (host already verified signatures)
  hints: {                                // optional, from the host; all may change later via setHints
    windowFocused: true,                  // host's knowledge of OS/browser window focus (extension: windows.onFocusChanged)
    transition: 'link',                   // webNavigation transition for this page load, if known: typed | link | bookmark | generated | reload | auto | other
    openerItem: { platform: 'x', platform_item_id: '…', arrival: 'served' }  // link opened from a feed item (inherits arrival)
  },
  now: () => Date.now(),                  // injectable for tests
});

collector.start();                         // attaches observers; safe to call once
collector.setHints({ windowFocused: false });
collector.updateSettings(newSettings);
collector.updateDefinitions(newDefs);
collector.flush('pagehide');               // emit current state of the open visit/items now
collector.stop();                          // detaches; emits final records (visit ended_at set)
collector.debug();                         // { visit, items, excluded, reason, surface, layout } for the results/debug page
```

## Behaviour the host can rely on
- **Exclusions first.** If the URL is excluded (`exclusionReason`) or the page is a private surface, nothing is emitted for it, and an open visit is ended. Re-checked on every SPA route change.
- **Visits:** a page load or SPA route change opens a visit. The collector emits the visit record on every **heartbeat** (every 15 s while engaged, plus on `visibilitychange` to hidden, `pagehide`, route change and `flush`). Same `id` each time.
- **Items:** emitted with the heartbeat when new or changed (dwell, visibility, action).
- **Focus spans:** `focused` spans from the engaged clock, emitted when closed. (`media` spans are the extension service worker's job: it knows which tabs are audible.)
- **Quiet Feed markers:** reads `data-ind-hidden` (blocked items), `data-ind-redirected-from` on `<html>` (arrival `redirect_blocked`), `data-ind-feed-mode` on `<html>` (`feed_mode`), `data-ind-action` on items (`skip`/`open`). `blocker_active` = any marker present on the page.
- **Text policy and caps** applied before emitting (`spec/api.md` settings; never above 4,000 / 500 / 300).
- **Arrival:** Quiet Feed redirect marker → `redirect_blocked`; adapter surface → its arrival (item kinds per `kinds.md`); else `hints.openerItem` → inherited; else `hints.transition` typed/bookmark/generated → `chosen`, link from a non-feed page → `chosen`; else `unknown`.
- Records are plain JSON-serialisable objects (`packages/core/src/types.ts`).
