# Collector API (page side)

`@rot-report/core` exposes one entry point for hosts: the extension content script (ES module import) and Quiet Feed's WebView (the IIFE build, global `RotReportCollector`). Core touches only the page: no storage, no network, no extension APIs.

```ts
import { createCollector } from '@rot-report/core';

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
collector.recordSave({ item_id, url, at }); // Quiet Feed's Save: true once recorded on that item and emitted
collector.recordUnsave({ item_id, at });   // its Undo: true once this visit's save is withdrawn and emitted; false if unknown or not saved
```

## Behaviour the host can rely on
- **Exclusions first.** If the URL is excluded (`exclusionReason`) or the page is a private surface, nothing is emitted for it, and an open visit is ended. Re-checked on every SPA route change.
- **A definition this core can't use** (invalid for it, or `min_core` newer than the core; core 0.1.11): nothing is emitted on that definition's hosts unless another, usable definition covers them. `debug()` shows `excluded: true, reason: "definition"` and the definition under `rejected_definitions`. The site is not measured as a plain web page instead, since the definition is what marks its private pages. Hosts pass their bundled definitions as they are; they need no check of their own.
- **A save's link** (core 0.1.12): `recordSave` keeps `url` only if it is a plain `https:` address on the site's own hosts (no port, no user); anything else is dropped and the save still counts.
- **Updates keep what was private** (core 0.1.12): the definitions passed at creation are a floor. `updateDefinitions` takes a definition that keeps every `private_surfaces` condition of the one it started with (it may add more); one that drops a condition, or an update that leaves a starting site out, is treated like a definition the core can't use: nothing is emitted on that site until a usable one arrives. The floor is matched by host as well as by id (core 0.1.13): an update must also keep every host its starting definition lists, and a definition under another id may not cover a starting definition's hosts (it is refused, and the starting one stays in use). Hosts that verify signed updates already hold the same rule against their bundled definitions (`privacyFloorViolation`, spec/signing.md); this covers anything else that can reach the handle.
- **What 0.1.13 changed in what is measured** (no record shape or signature changed):
  - Item dwell pauses at the idle cut-off, as engaged time does; a gap of more than 5 s between ticks (the machine slept) is not dwell.
  - A visit opened by an in-page navigation is read from the new page, not the one before: its title can be empty for about a second, and a private page's title is never carried into the visit that follows.
  - Text inside a `form`, `[role=textbox]` or `[contenteditable]` is never read into the excerpt, word count or page type.
  - More pages count as search (common parameter names and paths, or a query value of three or more characters repeated in the title), so their titles are not kept.
  - A window blur is judged from `document.hasFocus()` on the next task, so a click into an embedded frame does not stop engaged time.
  - An ordinary heartbeat emits only the items that changed; a forced one emits all.
  - Also excluded: `/sign_in`, `/log_in`, `/wp-login`, `/sign_up`, sign-in page files such as `/login.php`, hosts with a closing dot, and 100.64.0.0/10.
- **Watched video** (core 0.1.14): while the page is visible and focused, a `<video>` in it that is playing with its sound on (not paused, not muted, volume above zero) counts as input on every tick, so engaged time and item dwell run without anything being touched, and stop at the idle cut-off after it ends. Muted video does not count. (0.1.13 let dwell alone carry on for any playing video; that is replaced by this.)
- **Visits:** a page load or SPA route change opens a visit. The collector emits the visit record on every **heartbeat** (every 15 s while engaged, plus on `visibilitychange` to hidden, `pagehide`, route change and `flush`). Same `id` each time.
- **Items:** emitted with the heartbeat when new or changed (dwell, visibility, action).
- **Focus spans:** `focused` spans from the engaged clock, emitted when closed. (`media` spans are the extension service worker's job: it knows which tabs are audible.)
- **Quiet Feed markers:** `data-ind-redirected-from` on `<html>` (arrival `redirect_blocked`), `data-ind-feed-mode` on `<html>` (`feed_mode`). `blocker_active` = any `data-ind-hidden` marker present on the page.
  - **Blocked items:** Quiet Feed marks whatever element its rule hides, which may be the item, an ancestor (X: the timeline cell `div[data-testid="cellInnerDiv"]`; Instagram: sometimes a wrapper), a descendant (a like count, a badge) or something outside any item (a nav link). An item is blocked iff `item.closest('[data-ind-hidden]')` is non-null; markers inside an item or outside every item are ignored (they only set `blocker_active`). Item elements are also searched inside marked elements, since hidden elements are `display:none`.
  - The marked element carries `data-ind-kind` (spec/kinds.md vocabulary) when Quiet Feed knows it; that wins over the adapter's kind for blocked items. Filter ids that hide non-items (e.g. `explore`, `likeCounts`, `xTrends`) never produce item records.
  - **Actions:** `item.closest('[data-ind-action]')` (`skip` / `open`); on X it sits on the timeline cell, on Instagram on the article.
- **The site's own bookmark button** (definition `actions` `save` / `unsave`, core 0.1.10): a press is a save (`saved_at`), pressing it off takes the save back (`unsaved_at`). Scripted presses count, since Quiet Feed presses the button itself. Only a primary click counts (core 0.1.11): a middle or right click on the button is ignored, though on a link it still counts as `open`.
- **Text policy and caps** applied before emitting (`spec/api.md` settings; never above 4,000 / 500 / 300).
- **Arrival:** Quiet Feed redirect marker → `redirect_blocked`; adapter surface → its arrival (item kinds per `kinds.md`); else `hints.openerItem` → inherited; else `hints.transition` typed/bookmark/generated → `chosen`, link from a non-feed page → `chosen`; else `unknown`.
- Records are plain JSON-serialisable objects (`packages/core/src/types.ts`).
