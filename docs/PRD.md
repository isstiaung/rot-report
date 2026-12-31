# Rot Report (codename info-diet): Product Requirements (v1)

Public name: **Rot Report** (D-17). The codebase, packages and this repo keep the codename `info-diet` until the public release. The name is the joke; the product's tone stays descriptive and non-judging (§3).

Status: **v0.3**, all decisions signed off on 2026-12-17 (after an adversarial review on 2026-12-16)

> All decisions D-1 to D-18 were signed off on 2026-12-16/17. §18 records each answer.

> **Changed since this was written (extension version 0.2.0, December 2026).** This document is kept as the record of the original design. Three parts of it no longer describe the code:
>
> - **Post text is not stored.** A post is sorted into a category and topics when it arrives, and only that result is kept. Wherever this document says post text is stored, searched or shown, read "category, topics, account and a link to the post". See [WHAT-IS-RECORDED.md](WHAT-IS-RECORDED.md).
> - **Labelling (§8) is no longer a nightly batch sent to Claude.** It happens on arrival, by default with Cloudflare's Clef model in the owner's own account; Claude, OpenAI, Gemini or another service can be used with the owner's own key. See [SELF-HOSTING.md](SELF-HOSTING.md), "Sorting".
> - **Bookmarks are gone**: no saved-post capture, no Bookmarks page, no `bookmarks` tool for Claude. The search page became Find: posts by site, account, category, topic and time, and pages on ordinary websites by the words in their titles.

## 1. Summary

info-diet measures everything its owner consumes on the web, on desktop and on the phone, and turns it into a weekly picture of their information diet. It blocks nothing. It records:
- what was opened
- what was actually read
- which feed items were actually seen
- whether each one was chosen or served

A self-hosted Cloudflare backend holds the data. A weekly summary, a dashboard and an MCP server all read from it.

v1 is built for one user, the author. It is structured from day one to become an open-source, self-hostable project.

```mermaid
flowchart LR
  subgraph Devices
    BD["Brave desktop<br/>extension"]
    BA["Brave Nightly Android<br/>extension (best effort)"]
    QF["Quiet Feed Android app<br/>embedded collector"]
  end
  subgraph CF["User's Cloudflare account"]
    W["Worker<br/>ingest · auth · MCP · dashboard"]
    D1[("D1<br/>visits · items · labels")]
    KV[("KV<br/>OAuth grants")]
    CRON["Cron Triggers<br/>labeling · summaries · canary"]
  end
  CL["Claude API<br/>user's own key"]
  subgraph Readers
    DASH["Dashboard"]
    MAIL["Weekly email"]
    POP["Extension popup"]
    AG["Agents via MCP<br/>Claude Code · claude.ai"]
  end
  BD -- "ingest token" --> W
  BA -- "ingest token" --> W
  QF -- "ingest token" --> W
  W <--> D1
  W <--> KV
  CRON --> W
  W -- "batches · narrative" --> CL
  W --> DASH & MAIL & POP
  AG -- "OAuth, full scope" --> W
```

## 2. Product goals and non-goals

**Goals**
- Accurate measurement of engaged time, reading depth and feed items seen, across all browsing that isn't excluded.
- One cross-device view: Brave desktop, Brave Nightly on Android, and Quiet Feed's Android app.
- A weekly summary that describes behavior against the user's own baseline and stated goals.
- Data that agents can query over MCP, and that never gets locked in thanks to full export.
- Site support that outside contributors can extend by adding one folder.

**Non-goals (v1)**
- Blocking, limiting or hiding content. That is Quiet Feed's job.
- Judging the truth or quality of individual articles.
- A single composite "diet score".
- Tracking native apps outside the browser and Quiet Feed, such as the official X or Instagram Android apps.
- Multi-user hosting. One deployment serves one person.
- Firefox builds. The code stays cross-browser (WXT), but v1 ships and tests only on Brave. (D-1, signed off)

## 3. Principles

1. **Describe, don't preach.** Use neutral language, show no "junk" labels, and compare only with the user's own baseline.
2. **The user decides what is valuable.** Tags, topic intentions and targets come from the user. AI labels are suggestions the user can correct.
3. **Show coverage.** Every classified share states what fraction of activity could be classified, including `unknown`.
4. **The data belongs to the user.** Self-hosted, exportable, and deletable. The only thing that leaves the user's account is what they send to the Claude API, and they choose what that covers.
5. **Be honest about permissions.** State the real permission set (§11.4), and never claim it is "minimal" when it isn't.
6. **Built to be open-sourced.** Preferences live in settings, not code. Sites are added as templates. Self-hosting is documented step by step.

## 4. v1 scope: components

**info-diet is its own app:** the collector (core + site definitions), the extension and the server. **Quiet Feed is a separate app that uses info-diet:** it hosts info-diet's collector inside its WebViews and sends records to the user's info-diet server. Quiet Feed owns none of info-diet's data, definitions or logic.

| Component | What it is |
|---|---|
| **Core library** (`packages/core`) | TypeScript that touches only the page (no extension APIs). Holds the record types, engaged-time clock, visibility and "seen" detection, the adapter runtime, and the private-surface exclusion check. It does **no** storage and **no** network. It emits records to a host-supplied sink. Ships as an ES module and as one self-contained IIFE that can be injected as a string. |
| **Site adapters** (`sites/<id>/`) | Item extraction for X, Instagram and Hacker News, covering desktop and mobile web layouts, plus each site's private-surface list. |
| **Extension** (`apps/extension`) | MV3, built with WXT. Content scripts run core and the adapters. The service worker buffers records in extension-origin IndexedDB, tracks tab focus and navigation, and uploads. Also provides the popup and options. |
| **Server** (`apps/server`) | Cloudflare Worker with D1, KV, Cron Triggers and static assets. Handles ingest, labeling, summaries, the dashboard, email, MCP, exports, auth, and the health canary. |
| **Quiet Feed integration** | On desktop, info-diet reads Quiet Feed's page markers. On Android, Quiet Feed injects core and the adapters into its WebViews. Records cross a **native bridge**. Quiet Feed's native code buffers them, holds the token and uploads. This needs native-code changes in Quiet Feed (§13). |
| **Site-definitions spec** (`spec/`) | The item-kind vocabulary, folder layout and fixture format, shared with Quiet Feed. Each project keeps its own engine. |

## 5. Data model

Every record carries `schema_version`, `collector_version`, `device_id` and `tz` (IANA zone) plus `utc_offset_min` at capture time. The server adds `received_at`. IDs are ULIDs generated on the device.

**`visit`**: one page view in one tab. Updated while it is open (see §11.2 for merge rules).
- `id`, `source` (`extension` | `quietfeed-android`), `url` (normalized, §6.6), `domain`, `title`, `excerpt` (≤500 chars + meta description; empty for `text_policy=none` domains), `word_count`, `published_at?`
- `page_type`: `article` | `feed` | `reference` | `video` | `search` | `other`
- `arrival` (§6.4), `surface?` (the adapter-defined feed surface, e.g. `x:for_you`, `x:following`, `ig:explore`, `hn:front`)
- `started_at`, `last_heartbeat_at`, `ended_at?`, `open_ms`, `engaged_ms`, `max_scroll_pct`
- `read_state`: `skim` | `partial` | `read` | `n/a`
- `blocker_active`, `feed_mode` (`normal` | `paged`)

**`focus_span`**: the device-level focus timeline, used by the Focus and Checking panels.
- `id`, `visit_id?`, `started_at`, `ended_at`, `kind`: `focused` | `media` (an audible background tab) | `idle`

**`item`**: one feed item, either seen or served-and-blocked, within one visit.
- `id`, `visit_id`, `platform`, `platform_item_id`, `kind` (spec vocabulary), `surface`
- `author`, `text`, `media_type`. Blocked items store `platform_item_id`, `author`, `kind` and the hiding filter id only, with no text. (D-2, signed off)
- `first_seen_at`, `dwell_ms`, `max_visible_pct`, `action` (`none` | `open` | `like` | `save` | `skip` | `reply`), `blocked_by?`
- Repeated sightings of the same `platform_item_id` within a visit merge into one record. Across visits and devices, panels report both **impressions** and **unique items**.

**`label`**: the classification of a `domain`, `account`, `url` or `item`.
- `target_type`, `target`, per-field values: `category`, `topics[]`, `tone?`, `quality?`, `valued?`
- `origin` per field (`user` | `rule` | `list` | `ai`), plus `state` (`pending` | `done` | `failed` | `skipped`)
- **Precedence per field:** user > rule > list > ai. A later layer fills only the fields that are still empty. A user value always wins.

**`settings`**: goals, tags, exclusions, text policies, model choices, thresholds and budget. Synced, and cached on devices.

**`aggregate_daily`**: per local day, platform and kind: impressions, unique items, blocked count, check count (§10.1), engaged minutes on surface.

**`deletion`**: a tombstone (target, scope, at). Devices honor it for anything still buffered.

## 6. Capture rules

The defaults are starting points. M1 includes a calibration pass against screen recordings, and every value can be changed in settings. D-3 (signed off) covers the whole threshold set.

### 6.1 Pipeline on desktop

```mermaid
flowchart TD
  A["Page load or SPA route change"] --> B{"Excluded domain,<br/>category or private surface?"}
  B -- yes --> Z["Record nothing<br/>stop any open visit"]
  B -- no --> C["Open or continue visit<br/>normalize URL, apply text policy"]
  C --> D["Engaged-time clock<br/>visibility · focus · input"]
  C --> E{"Adapter for this site?"}
  E -- yes --> F["Item tracker<br/>IntersectionObserver + MutationObserver"]
  E -- no --> G["Page-level only"]
  D & F & G --> H["Emit records to sink"]
  H --> I["Content script → service worker<br/>runtime message"]
  I --> J[("Extension-origin IndexedDB<br/>buffer")]
  J --> K{"Alarm, ≥30 s<br/>or page activity"}
  K --> L["POST /ingest<br/>batched, upsert"]
  L -- "fail" --> J
```

### 6.2 Engaged time

- Time accrues only when the tab is visible **and** the window is focused **and** there was user input (scroll, key, pointer, touch) within the idle cut-off.
- A video playing with its sound on, on that visible and focused page, counts as input for as long as it plays: watching a video is time spent even when nothing is touched. A muted video does not count (feeds play those by themselves). The collector reads only the page's own `<video>` elements, so a player embedded from another site is not seen.
- Idle cut-off: **30 s** by default, and **90 s** on `article` pages. These are starting values, and the research's 5.5 s rule is meant for news analytics on desktop. On touch devices, scroll-momentum events count as input.
- A visit closes after **30 min** with no heartbeat, or on unload. The server closes any visit that has had no heartbeat for 30 min.
- Audible background tabs record `focus_span(kind=media)`. This is reported separately and **not** added to engaged reading time.
- Only one engaged stream per device: just the focused tab. Simultaneous use across any number of devices counts in full on every device, and the dashboard shows the overlap. (D-4, signed off)

### 6.3 Read state

```mermaid
flowchart TD
  S["Visit ends, page_type = article"] --> W{"word_count ≤ 100?"}
  W -- yes --> NA["n/a"]
  W -- no --> E["expected = word_count ÷ 230 wpm"]
  E --> R{"engaged ≥ 60% of expected<br/>AND scroll ≥ 75% of body?"}
  R -- yes --> READ["read"]
  R -- no --> P{"engaged ≥ 20% of expected<br/>OR scroll ≥ 30%?"}
  P -- yes --> PART["partial"]
  P -- no --> SKIM["skim"]
```

### 6.4 Arrival, and chosen vs served

What the browser can tell us depends on the platform. Anything the system can't determine is `unknown`, and coverage is shown.

| Signal | Desktop extension | Brave Nightly Android | Quiet Feed WebView |
|---|---|---|---|
| `webNavigation` transition type (typed, link, bookmark, generated/search, reload) | yes | spike 2 | no |
| Adapter surface from the SPA route (`x:for_you`, `ig:explore`, …) | yes | yes | yes |
| Click origin inside the page (link clicked from a feed item) | yes | yes | yes |
| Quiet Feed redirect marker (§13) | yes | yes | yes (in process) |

```mermaid
flowchart TD
  V["Visit or item"] --> Q{"Quiet Feed redirect marker?"}
  Q -- yes --> RB["redirect_blocked<br/>(not chosen)"]
  Q -- no --> S{"Adapter surface known?"}
  S -- "algorithmic surface<br/>for_you · explore · reels · suggested · ads" --> SV["SERVED"]
  S -- "following (followed author) · profile · search · thread you opened" --> CH["CHOSEN"]
  S -- no --> T{"Navigation signal"}
  T -- "typed · bookmark · search" --> CH
  T -- "link clicked from a feed item" --> IN["inherits the item's arrival"]
  T -- "link from a non-feed page" --> CH
  T -- "none available" --> UN["unknown"]
```

**D-5 (signed off):** Arrival is decided per item. In a "Following" feed, a post by an account you follow is **chosen**. Reposts, quotes and suggested posts from accounts you don't follow, and ads, are **served**. A link opened from a feed item inherits the arrival of the item it came from.

### 6.5 Item seen

```mermaid
stateDiagram-v2
  [*] --> Present: element mounts
  Present --> Blocked: Quiet Feed marker data-ind-hidden
  Present --> Visible: visible ≥ min(50% of item, 50% of viewport)
  Visible --> Present: drops below threshold
  Visible --> Seen: held ≥ 1 s
  Seen --> Seen: dwell accumulates while visible
  Blocked --> [*]: record blocked_by, author, kind
  Seen --> [*]: merge by platform_item_id
```

- Items are keyed by `platform_item_id`, not by DOM node, so recycled or re-mounted nodes merge.
- A MutationObserver finds blocked elements, because `display:none` elements never intersect. An element counts as blocked **only** if it carries Quiet Feed's marker. Elements the site hid itself are ignored.
- Overlays such as modals and image viewers pause item dwell. The adapter defines the overlay selectors (best effort).
- Item dwell also pauses when engaged time does: the tab is hidden, the window loses focus, or there has been no input for the idle cut-off (a video playing with sound counts as input, as in 6.2). Time the machine was asleep is not dwell either.

### 6.6 Exclusions and text policy

These run on the device, before anything is buffered. They use the settings cache synced from the server.
- **URL normalization:** query strings and fragments are stripped by default. Each site keeps an allow-list of parameters it needs (for example `q` on search pages). This removes magic links, OAuth codes and reset tokens in queries; path segments that look like tokens (JWTs, long mixed-case keys) become `:token`, and search result pages keep no title unless the site's policy is `full` (core 0.1.6, 2026-12-18).
- **Excluded by default (nothing recorded):**
  - private windows, unless the user turns on Brave's "Allow in Private" for the extension (decided 2026-12-17)
  - banking, health and payment pages: a keyword anywhere in a host label (bank, health, clinic, pharmacy, hospital, insurance, patient, mychart) plus a short list of named services (core 0.1.6)
  - sign-in, password-reset, magic-link, invite, verify and unsubscribe pages
  - webmail and chat web apps (Gmail, Outlook, Slack, WhatsApp, Discord)
  - document editors (Docs, Notion, Office)
  - password managers, auth and SSO pages
  - `localhost`, private IP addresses and intranet hosts
  - any extra domains the user adds to the exclusion list
- **No work/personal split (D-6, signed off):** all tracked browsing is treated as personal. There is no work category or work-domain list.
- **Private surfaces (each adapter maintains a tested list):**
  - X: `/messages`, `/i/chat`, the DM drawer
  - Instagram: `/direct/*` and the DM sheet, Close Friends stories
  - These are re-checked on every SPA route change.
- **Text policy per domain or category:** `full` | `title_only` | `none`. The default is `full` for adapters, the excerpt for articles, and `title_only` for unknown categories. (D-7, signed off)
- **Hard text caps, regardless of policy:** feed item text 4,000 characters; article excerpt 500; title 300. Longer text is cut at the cap and the record gets `text_truncated: true`. The caps are settings, but no policy can exceed them.

## 7. Site adapters

v1 sites: **X, Instagram and Hacker News**, each covering desktop and mobile web layouts.

```
sites/<id>/
  site.json        # match rules, layouts, surfaces, item selector, fields, kind rules,
                   # private surfaces, overlay selectors, URL param allow-list
  hooks.ts         # optional logic for what JSON can't express
  fixtures/        # <layout>-<name>.html + .expected.json
  site.test.ts     # runs the adapter against the fixtures
  README.md        # coverage, known gaps, date last verified live
```

- Contributors add a site without touching `packages/core`. `CONTRIBUTING.md` walks through it.
- Selectors count as unverified until someone confirms them on the live site. The README records the date.
- **Fixture tests catch regressions in our own code, not changes to the live site.** Live breakage is caught by the health canary (§11.5).
- **Shared with Quiet Feed via `spec/`:** kind vocabulary, folder layout and fixture format. Each project keeps its own definitions and engine.
- **Definitions are data, not code.** `site.json` holds everything that can change when a site changes its layout: selectors, regular expressions (as strings), kind rules and surfaces. `hooks.ts` is for what JSON truly can't express, and should stay small, because hooks can only change with a new build.

### 7.1 Remote definition updates (D-15, signed off)

Site fixes reach every host without a rebuild: the extension on desktop and on Android, and Quiet Feed's app.

```mermaid
sequenceDiagram
  participant Dev as User (repo)
  participant W as info-diet server
  participant H as Host (extension SW / Quiet Feed native)
  participant C as Collector (core)
  Dev->>Dev: fix sites/<id>/site.json, tests pass
  Dev->>W: publish-definitions (signed with user's Ed25519 key)
  H->>W: GET /definitions/manifest.json (on start + every 6 h, ingest token)
  W-->>H: manifest: site ids, versions, hashes, min_core
  H->>W: GET /definitions/<id>.json if newer
  H->>H: verify signature + hash, validate schema, check min_core
  alt valid
    H->>C: load new definitions (cached as last-good)
  else invalid
    H->>C: keep last-good, else bundled
  end
```

- **Signed.** `npm run publish-definitions` signs each file with an Ed25519 key that stays on the user's machine. The public key is bundled in the collector. A compromised server can't push a definition the collector will accept.
- **Can't weaken privacy.** A remote definition can add private surfaces but never remove the bundled ones. It can't change exclusions, text policy or the D-7 caps, which live outside definitions.
- **Fallback chain:** newest valid remote → last-good cached → bundled with the build.
- **Versioned:** each definition declares `min_core`. A definition that needs a newer core waits for the next build.
- **Loop with the canary:** the canary (§11.5) flags a broken site → fix and test in the repo → publish → every device picks it up within 6 hours.
- `ingest` tokens can read `/definitions/*` and nothing else.

## 8. Classification

```mermaid
flowchart LR
  U["Unlabeled target"] --> R["1 · Rules<br/>domain → category"]
  R --> L["2 · Lists<br/>Lin et al. quality · lean"]
  L --> T["3 · User tags<br/>valued / low"]
  T --> Q{"Still missing fields,<br/>AI allowed for category,<br/>within budget?"}
  Q -- yes --> P["state = pending<br/>queue for nightly batch"]
  Q -- no --> S["state = skipped"]
```

- **The AI fills what the earlier layers leave empty.** A Cron Trigger deduplicates pending targets (by `platform_item_id` or URL) and submits a **Message Batch** to **`claude-sonnet-5-5`**. It runs at low effort, with structured output and a cached instruction prefix (topic list and label definitions). A later cron collects results, retries `errored` items once, and marks `expired` ones for the next night.
- **What is never sent:**
  - excluded or private surfaces
  - `none` text policies
  - blocked items
  - items from protected or private accounts, where the adapter can tell
- **AI is on for every category that isn't excluded, with a per-category off switch.** (D-8, signed off)
- **Budget:** a monthly spend ceiling (default **$40**) is tracked from API usage. When it is reached, labeling stops for the month and the dashboard says so. (D-9, signed off)
- **Cost estimate (to verify in week 1):** about 3,000 targets/day × about 200 input tokens is about 18M input tokens/month, and about 30 output tokens each is about 2.7M output tokens/month. At Sonnet 5.5 batch rates (half of $2/$10 per MTok), that's about $18 + $13.5 ≈ **$30/month** before caching and deduplication.
- The weekly narrative uses **`claude-opus-5-5`**, one call per week. Model names are settings.
- **The API key is the user's own** and is stored as a Worker secret. Text sent to Anthropic is subject to Anthropic's data retention, and deleting it in info-diet does not recall it (§11.6).

## 9. User goals and targets

All are defined by the user and active from day one.
- **Source tags:** `valued` or `low`, set from the popup, the dashboard, or the weekly reflection question.
- **Topic intentions:** *more of* and *less of*, matched against topic labels on URLs and items. The summary flags neglected "more of" topics.
- **Targets:** numeric goals evaluated in the user's home time zone, for example:
  - news ≤ 30 min a day
  - finish 3 long reads a week
  - ≥ 60% of reading chosen
  - no feeds before 10:00

  For the first two weeks, the dashboard shows actual values next to each target.

## 10. Weekly summary and surfaces

### 10.1 Definitions
- **Week:** Monday 00:00 to Sunday 24:00 in the user's **home time zone**. Each record keeps its own `tz`, so "local time" rules such as "before 10:00" use the zone where the record was captured. (D-10, signed off)
- **Baseline:** the trailing 4 weeks. Weeks 1–4 compare with whatever history exists and are labelled "baseline building".
- **News:** category `news`, from rules, lists or AI.
- **Long read:** an article with ≥ 1,500 words. (D-3, signed off)
- **Source:** the domain for web pages, the account for feed items.
- **Check:** a feed or news visit that starts more than 5 minutes after the previous one on the same site.
- **Session:** derived as consecutive `focus_span`s on one device, with gaps under 5 minutes. Sessions don't span devices.
- **Overlap:** clock time during which `focus_span`s from two or more devices are active at once. The dashboard reports total overlap, the peak number of devices active together, and the device combinations involved. Per-device totals are never reduced by overlap. (D-4)

### 10.2 Panels

| Panel | Shows | Computed from |
|---|---|---|
| Intake | Engaged hours by category | `visit.engaged_ms` × labels |
| Checking | Checks a day, first check of the day, late-night (00:00–05:00) sessions, longest session | `visit`, `focus_span`, `tz` |
| Depth | Read vs skimmed share of article time; long reads finished | `visit.read_state`, `word_count` |
| Focus | Tab switches per hour, median focused stretch, stretches ≥ 10 min | `focus_span` |
| Chosen vs served | Impressions and engaged time by chosen, served, blocked and unknown | `visit.arrival`, `surface`, `item`, §6.4 |
| Range | Distinct sources; top-3 share | `visit.domain`, `item.author` |
| Source quality | Mean rating of rated news visits, with coverage shown | `label.quality` |
| Freshness | Read within 48 h of publish vs older than 1 year, with coverage shown | `visit.published_at` |
| Goals | Progress on targets, valued vs low time, neglected topics | `settings`, labels |

Each week also gets a short Opus-written narrative and **one reflection question**.

### 10.3 Surfaces
- **Dashboard:** served by the Worker, protected by Cloudflare Access **and** checked in code (§12). Full drill-down, plus settings, goals, devices, tokens, deletion, health and spend.
- **Weekly email:** headline numbers, the narrative, and a link. It is sent through Cloudflare's `send_email` to a verified destination address on the user's zone (spike 4). It contains no tracking pixel.
- **Extension popup:** today and this week so far **for this device**, computed locally (device tokens can't read; the all-devices view is the dashboard, one tap away), controls to tag the current source (`POST /tags`, write-only), and sync and health status.

```mermaid
sequenceDiagram
  autonumber
  participant C as Cron (nightly)
  participant W as Worker
  participant D as D1
  participant A as Claude API
  C->>W: label job
  W->>D: pending targets (dedup, within budget)
  W->>A: Message Batch (Sonnet 5.5)
  Note over W,A: later cron polls until ended (≤24 h)
  W->>A: fetch results
  W->>D: write labels · retry errored · expire → requeue
  C->>W: Monday summary job
  W->>D: wait for labels or mark coverage partial
  W->>D: compute panels and aggregates
  W->>A: narrative (Opus 5.5)
  W->>W: render dashboard week and email
  W-->>C: send_email to the user
```

## 11. Server, sync and storage

### 11.1 Stack
Cloudflare Workers (TypeScript), D1 (with FTS5 for `search`), KV (OAuth grants), Cron Triggers, static assets, and `send_email`. **Requires Workers Paid** (D1 holds 10 GB per database on Paid and 500 MB on Free) **and a domain on Cloudflare** (needed for Access, email, and turning off `workers.dev`). (D-11, signed off)

### 11.2 Sync and merge
- Devices upload batches to `POST /ingest`. Each request carries the device's clock, and the server corrects skew larger than 2 minutes.
- **Upsert with monotonic merge:**
  - `ended_at`, `engaged_ms`, `max_scroll_pct` and `dwell_ms` take the max
  - `read_state` is recomputed on the server
  - tombstones win
- Inserts are chunked to stay within D1's bound-parameter limit per statement.
- Per-token quotas (records/day, bytes/day) cap what a stolen ingest token could write.

### 11.3 Retention
- Everything is kept **forever** by default, including item text and excerpts. Nothing is pruned automatically. The user can delete by time range, site or item (§11.6), and a retention period can be set later in settings. Size check: at the D-7 caps, a year of text is a few hundred MB, well within D1's 10 GB. (D-12, signed off)
- Volume estimate: about 1 GB a year at this capture depth.

### 11.4 Extension permissions (the honest list)
- Content scripts on `<all_urls>`, with exclusions applied at runtime
- `tabs`, `webNavigation`, `idle`, `alarms`, `storage`
- Host permission for the user's server

Spike 2 checks which of these exist on Brave Android.

### 11.5 Health and observability
- A daily canary for each adapter checks items per engaged feed minute, the extraction failure rate, and the share of surfaces that can't be identified. A drop of more than 50% from that adapter's 14-day median triggers an alert in the dashboard and an email.
- The health page shows the last sync time per device, ingest errors, batch status, spend against budget, and the `collector_version` running on each device.
- Workers logs are enabled, and they never log record text.

### 11.6 Deletion
- "Forget" works on a visit, a domain, an account, a day or everything. It cascades to items, labels, aggregates and FTS, writes a tombstone, and devices purge matching buffered records.
- Forgetting a domain always asks whether to stop recording it from now on (adds it to the excluded sites) or only delete the past. There is no default (decided 2026-12-17).
- The UI says plainly that text already sent to the Claude API can't be recalled.

## 12. Auth and access

```mermaid
flowchart LR
  subgraph Public["Reachable without Access<br/>(each path checks its own token)"]
    I["/ingest · /definitions/*"]
    P["/pair"]
    M["/mcp"]
    O["/.well-known/* · /oauth/token · /oauth/register"]
  end
  subgraph Protected["Behind Access (path-scoped app) + JWT checked in code"]
    DB["/app (dashboard) · /api/* (incl. exports) · /authorize"]
  end
  X["Everything else"] --> DENY["404 (deny by default)"]
```

- **Deployment hardening:** `workers_dev = false`, `preview_urls = false`. The Worker serves only the user's custom hostname. Dashboard routes verify `Cf-Access-Jwt-Assertion` in code, so a misconfigured Access policy fails closed.
- **Scopes (D-13, signed off: no `aggregates` scope; data flows into info-diet, nothing is shared out to other apps):**
  - `full`: OAuth grants only (interactive sign-in). There are no read-capable bearer tokens (decided 2026-12-17).
  - `ingest`: write-only, plus read access to `/definitions/*` (§7.1)
- **Interactive clients** (claude.ai, Claude Code): OAuth. The Worker is the authorization server through **Workers OAuth Provider v1**, with grants stored in KV. The user signs in through **Cloudflare Access**: a self-hosted Access application scoped to the paths `/authorize`, `/app` and `/api`, with the Access JWT verified in the Worker (team JWKS, AUD, issuer, email allow-list). No OIDC client or callback is needed (spike 1 finding; replaces Access for SaaS). A consent screen approves the grant (interactive clients always get `full`). Refresh tokens last up to 365 days but lapse after 30 days unused. `/` redirects to `/app`, because an Access path on `/` would cover the public paths too.
- **Machine clients:** send-only `ingest` bearer tokens (devices, Quiet Feed, scripts), stored as hashes in D1. They don't expire but can be revoked. Reading always goes through OAuth sign-in, whose grants lapse after 30 days unused. The dashboard lists every token and grant (D1 + KV) and when each was last used. (D-14, signed off)

```mermaid
sequenceDiagram
  autonumber
  actor U as User
  participant DB as Dashboard (Access)
  participant W as Worker
  participant X as Device (extension / Quiet Feed native)
  U->>DB: "Pair a device"
  DB->>W: create code (10 chars, 10 min TTL, single use)
  W-->>DB: show code
  U->>X: enter server URL + code
  X->>W: POST /pair {code, device name}
  Note over W: rate-limited: 5 failures per IP, 20 global, per 10 min
  W-->>X: ingest token (shown once)
  X->>X: store token (extension storage / Android EncryptedSharedPreferences)
  X->>W: POST /ingest (Bearer token)
```

```mermaid
sequenceDiagram
  autonumber
  participant C as MCP client (claude.ai / Claude Code)
  participant W as Worker (OAuth Provider)
  participant A as Cloudflare Access
  actor U as User
  C->>W: /mcp (no token) → 401 + resource metadata
  C->>W: discover · register (CIMD / DCR)
  C->>U: open /authorize in browser
  U->>A: /authorize hits Access first: log in
  A->>W: request + Cf-Access-Jwt-Assertion
  W->>W: verify JWT (JWKS, AUD, issuer, allowed email)
  W->>U: consent: approve full access
  W-->>C: code → access + refresh token
  C->>W: /mcp tools with Bearer token
```

## 13. Integrations

**MCP server** (on the Worker; tools respect the token's scope):
- `items_seen(since, until, platform?, kind?)`
- `bookmarks(platform?)`: posts saved with Quiet Feed's Save, newest first
- `visits(since, until, domain?)`
- `search(query, since?)`
- `weekly_summary(week?)`
- `goal_progress(week?)`
- `daily_aggregates(since, until)`

**Exports:**
- Full JSON and CSV export, downloaded from the dashboard (`/api/export`, behind Access)

**Quiet Feed: desktop**
- info-diet reads `data-ind-hidden="<filter>"` to record blocked items and `blocker_active`.
- **One small Quiet Feed change:** when it redirects (/reels, /explore, trends, the switch to Following), it marks the destination page, e.g. `data-ind-redirected-from` on `<html>`, so info-diet records `redirect_blocked`.
  - Value (as built in Quiet Feed, 2026-12-17): the pathname the user was moved from, without a query string (`/reels/`, `/explore/`, `/` for Instagram home sent to Following), or `tab:<label>` when a tab was switched without a URL change (`tab:For you` on X). Chained redirects keep the first page asked for.
  - Removed on the next URL change and when Quiet Feed's filters are switched off. Also available as `__INSTA_INJECTOR.inspect().redirectedFrom` (null when absent).
  - A blocked link stopped before navigation (toast, no page change) sets no marker, so it is not recorded as `redirect_blocked`.

**Quiet Feed: Android**

```mermaid
flowchart LR
  subgraph WV["Quiet Feed WebView (x.com / instagram.com)"]
    C["core + adapters<br/>(injected IIFE)"]
  end
  subgraph N["Quiet Feed native code"]
    B["Bridge<br/>WebMessageListener"]
    Q[("Local buffer<br/>Room / file")]
    T["Token<br/>EncryptedSharedPreferences"]
    UP["Uploader<br/>WorkManager"]
  end
  C -- "records only (no token, no network)" --> B
  B --> Q --> UP
  T --> UP
  UP -- "HTTPS, ingest token" --> W["User's Worker"]
```

- The injected script never holds the token and never makes network calls. That avoids the sites' content-security policies and keeps the token out of X's and Instagram's own JS.
- Settings: info-diet reporting (default **off**), server URL, a pairing code, last sync, and Disconnect.
- Site fixes reach Quiet Feed through remote definition updates (§7.1). Quiet Feed's native code fetches and verifies them, and injects them alongside the collector. Only core or hook changes need a new Quiet Feed build.
- Quiet Feed rewords its README and adds the host permission for the server.

**Quiet Feed paged mode** (a Quiet Feed feature, not in info-diet v1): it sets `data-ind-feed-mode="paged"` on `<html>` and `data-ind-action` on item elements. info-diet records `feed_mode` and `action` from them.
- As built in Quiet Feed (2026-12-17, tested only against its mock page): `data-ind-feed-mode="paged"` is present only on Instagram's home feed (`/`) with the "One at a Time" filter on (off by default); absent means `normal`. Also `inspect().feedMode`.
- `data-ind-action` on the item element (`main article` on Instagram): `skip` (one fixed Skip button acting on the item on screen) or `open` (a link inside the item was followed). A later action overwrites an earlier one.
- X (Quiet Feed PR, open): active only on `/home`; the item element carrying `data-ind-action` is the timeline cell `div[data-testid="cellInnerDiv"]` containing an article. Same attribute and values as Instagram. Filter ids: `pagedFeed` (Instagram, merged), `xPagedFeed` (X); both off by default.
- No `save` action yet. All of it is tested on mock pages only.

## 14. Spikes (do first)

1. **OAuth + Access + MCP:** Workers OAuth Provider v1 with Access in front of `/authorize`, working end to end from **both** claude.ai and Claude Code, plus send-only ingest tokens alongside. Local result: `spikes/1-oauth-mcp/RESULT.md`.
2. **Brave Nightly on Android:** check that `tabs`, `windows.onFocusChanged`, `webNavigation`, `idle`, `alarms`, the popup and the options page work, and that the unpacked extension and the flag survive Nightly updates. **Fallback if APIs are missing:** a content-script-only mode (engaged time and items still work; arrival becomes mostly `unknown`; Focus comes from page visibility).
3. **Mobile layouts:** capture X, Instagram and HN fixtures from mobile web in Brave on Android.
4. **Email:** `send_email` from the user's zone to their verified address.
5. **Quiet Feed bridge:** a WebView `WebMessageListener` round-trip carrying records from injected script to native code, on x.com with its CSP active.

## 15. Milestones

| # | Milestone | Done when |
|---|---|---|
| M0 | Spikes | All five spikes have a written result |
| M1 | Capture, sync, safety | Base layer, focus spans, exclusions and text policy, URL normalization, local buffer, `/ingest` upsert, minimal Access-protected admin page, pairing + ingest tokens, deletion, export, calibration pass |
| M2 | Adapters + health | HN, X and IG adapters (desktop + mobile) with fixtures and private surfaces; health canary; spec and CONTRIBUTING published |
| M3 | Labels and goals | Rules, lists, tags; nightly Sonnet batch with budget and retries; goals and targets |
| M4 | Surfaces | Full dashboard, popup, weekly email with Opus narrative |
| M5 | Agent access | OAuth, scoped tokens, MCP |
| M6 | Quiet Feed | Desktop markers + redirect marker; Android bridge, native uploader, collector embed, README update |

The first summary with a real baseline arrives around week 5 after M4.

## 16. Testing

- Unit tests with fake timers for the engaged-time clock, the read-state rules and the item state machine.
- Adapter fixture tests (§7), plus fixture tests for the private-surface exclusions.
- Integration tests for `/ingest` merge, tombstones, scope enforcement, and pairing rate limits.
- A calibration pass in M1: one recorded day compared against the logged data.

## 17. Success criteria (personal v1)

- ≥ 90% of engaged browsing time attributed to a visit, compared against a screen recording of one day.
- Spot-checks of 50 "seen" items per adapter against a screen recording show ≥ 90% agreement.
- The dashboard is visited every week for 4 consecutive weeks, measured from Worker access logs.
- A live site change that breaks an adapter triggers a canary alert within 2 days.
- AI spend stays within budget, and its coverage is reported.

## 18. Decisions (all signed off)

| # | Decision | Proposed default |
|---|---|---|
| D-1 | Firefox in v1? | **Signed off:** no. Brave only; code stays cross-browser |
| D-2 | Store text of blocked (never-seen) items? | **Signed off:** no. Metadata only (item id, author, kind, filter id) |
| D-3 | Thresholds: idle 30 s / 90 s; read 60%+75%; partial 20% or 30%; 230 wpm; seen = 50%·1 s; long read ≥ 1,500 words; session gap 5 min; visit close 30 min | **Signed off:** as listed, calibrated in M1 (seen = 1 s most likely to move) |
| D-4 | Simultaneous use across devices | **Signed off:** count every device in full, across all devices (not just two); show the overlap |
| D-5 | Arrival edge cases | **Signed off:** per item. Following-feed posts by followed authors = chosen; reposts, suggested and ads = served; links inherit their item's arrival |
| D-6 | Work browsing | **Signed off:** no work/personal split; all tracked browsing is personal |
| D-7 | Text policy defaults | **Signed off:** full for adapters, excerpt for articles, title only elsewhere; hard caps 4,000 / 500 / 300 characters |
| D-8 | Which categories may go to the Claude API | **Signed off:** all except the excluded ones; user can switch any off |
| D-9 | Monthly AI budget | **Signed off:** $40 hard cap |
| D-10 | Week boundary and home time zone | **Signed off:** Mon–Sun, home zone set in settings |
| D-11 | Workers Paid + domain on Cloudflare as requirements | **Signed off:** yes |
| D-12 | Text retention | **Signed off:** forever; no automatic pruning |
| D-13 | `aggregates` scope | **Signed off:** dropped. Only `full` and `ingest`; no app reads from info-diet except the user's own clients |
| D-14 | Token expiry | **Signed off:** ingest (send-only) tokens never expire, revocable from the dashboard. No read-capable tokens exist: reading is OAuth only (2026-12-17) |
| D-15 | How site fixes reach devices | **Signed off:** remote, signed definition updates in v1, for all hosts (§7.1) |
| D-16 | Brave Nightly on Android: supported target or best effort | **Signed off:** best effort, with a content-script-only fallback; v1 is not blocked on Nightly gaps |
| D-17 | Public project name | **Signed off:** Rot Report. No app, extension or GitHub project by that name found on 2026-12-17; the "rot" space is crowded with blockers (Rot Dot, RotBlock, BlockRot, MindRot) |
| D-18 | Where `spec/` lives | **Signed off:** in this repo; Quiet Feed links to the sections it uses |
