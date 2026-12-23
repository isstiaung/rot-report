# Capture records (schema_version 1)

The TypeScript source of truth is `packages/core/src/types.ts`. This page adds the rules the types can't express.

## Common fields (every record)
`type`, `id` (ULID made on the device), `schema_version` (1), `collector_version` (semver of core), `device_id` (ULID, made once per install), `tz` (IANA zone), `utc_offset_min` (minutes east of UTC at capture). Timestamps are Unix **milliseconds**, UTC.

## `visit`
One page view in one tab (or one SPA route within a tab: a route change closes the visit and opens a new one).
- Sent repeatedly while open (heartbeats). Same `id` each time.
- `url` is already normalized (query + fragment stripped except the site's `keep_params`). `domain` drops a leading `www.`.
- `title` ≤ 300 chars, `excerpt` ≤ 500 chars, after the text policy. `text_truncated` true if either was cut.
- `arrival`: `chosen` | `served` | `redirect_blocked` | `unknown`. `surface` is the adapter surface id when known (`x:for_you`).
- `read_state` is computed on the device at each send from the current values (`n/a` unless `page_type = article`).

## `focus_span`
Device-level timeline. `kind`: `focused` (engaged time in a visit), `media` (an audible background tab), `idle`. Spans are sent once, when closed. Never overlapping for the same device and kind.

## `item`
One feed item in one visit, keyed for merging by **(`visit_id`, `platform`, `platform_item_id`)**. `id` is a ULID made when first observed in that visit; resends reuse it.
- `platform_item_id` is the site's own id for the item (a post code or status id) when it has one. A definition may fall back to a **namespaced** id, `<prefix>:<value>` (`site-definition.md`, `items.id`): Instagram ads with no post link are `ad:<advertiser>`, so two such ads from one advertiser in one visit merge into one item.
- Seen items: `first_seen_at`, `dwell_ms` (grows), `max_visible_pct` (0–100), `text` ≤ 4,000 chars after policy.
- Blocked items (Quiet Feed marker): `blocked_by` = filter id; **no** `text`, `dwell_ms = 0`, `first_seen_at` = when the blocked element was found. Only `platform_item_id`, `author`, `kind`, `blocked_by` carry information (D-2).
- `arrival`: per item (D-5). `action`: `none` | `open` | `like` | `save` | `skip` | `reply`.
- Saves (Quiet Feed's Save, `recordSave`): `saved_at` (ms) and `url` (the post's permalink, on the site's own host; omitted when the site's text policy is `none`). `action` becomes `save`.
- Undo of a save (Quiet Feed's Undo, `recordUnsave`): the record is sent again at once with **no** `saved_at` or `url`, `unsaved_at` (ms) set, and `action` back to what it was before the save (`none` if nothing). `unsaved_at` is later than the `saved_at` it takes back, and a later save is later than the undo (core keeps them in order whatever the clocks say). A new save clears `unsaved_at` from the record. Removing a `data-ind-action="save"` marker never withdraws a save.

### Saves and undo (merge)
Let *U* be the latest `unsaved_at` known for the item (stored or incoming). A `saved_at` counts only if it is **later than** *U*; of the ones that count, the later is kept. So:
- an undo later than the stored save clears `saved_at` and `url` (the item `url` only ever comes with a save), and a stored `save` action takes the undo record's action (even `none`);
- a stale save sent again (an old batch retried, or arriving after its undo) doesn't bring the save, its link or its `save` action back;
- a save after the undo counts again; the same undo sent again changes nothing.
`unsaved_at` itself is kept at its max. Readers of saves (Bookmarks, MCP `bookmarks`, exports) only see `saved_at`, so a withdrawn save disappears from all of them. An undo takes back the **post**, not just the visit it was pressed on: Bookmarks and MCP `bookmarks` list a post only if its latest `saved_at` is later than the latest `unsaved_at` of that post on any visit (decided 12-20). Exports stay row by row. The extension's buffer applies the same rule before upload.

A press on the site's own bookmark button is a save too (core 0.1.10, `actions` in the site definition): `saved_at` is set and `url` is left out, so the server builds the link from the post's id. Pressing it off (`unsave`) sends `unsaved_at`, also for a post saved on an earlier visit. Only a primary click on the button counts, for both (core 0.1.11). Removing a post on the Bookmarks page sets `unsaved_at` on the server in the same way.

What you did with a saved post on the server (read, note, collection, whether the weekly email has named it: the `bookmark` table) lasts as long as its save. When an undo arrives that leaves the post with no save standing, or you forget the rows that held the save, that row goes too, so saving the post again starts fresh. Forgetting a visit, day or site never brings a withdrawn save back: before the rows go, the post's remaining rows take over the latest `unsaved_at` of the ones being forgotten (decided 12-23).

## Server merge rules (upsert)
Records can arrive more than once, out of order, from several sends.

| Record | Key | On conflict |
|---|---|---|
| `visit` | `id` | numeric fields take the **max** (`open_ms`, `engaged_ms`, `max_scroll_pct`, `last_heartbeat_at`, `word_count`); `ended_at` = max when set; `read_state` from the record with the latest `last_heartbeat_at`; text fields: latest non-empty; `arrival`: first non-`unknown` wins |
| `item` | (`visit_id`, `platform`, `platform_item_id`) | `dwell_ms`, `max_visible_pct` max; `first_seen_at` min; `action`: latest non-`none` (except for saves and their undo, below); text fields latest non-empty; a seen item never turns back into blocked; `saved_at`, `unsaved_at`, `url`: "Saves and undo" above |
| `focus_span` | `id` | ignore duplicates |

Records covered by a deletion tombstone (`api.md`) are dropped on arrival. A tombstone covers a record when the target matches **and** the record's time (`started_at` for visits and focus spans, `first_seen_at` for items) is ≤ the tombstone's `at`; `visit` tombstones (by id) always match. "Forget this domain" therefore deletes the past, and new visits after it are recorded again (exclusions are the tool for "never record").

## Validation
The server rejects (per record, not per batch) records with: unknown `type`, `schema_version` > supported, timestamps more than 7 days in the future, text over the caps, unknown enum values. Rejected records are reported back so the device can drop them instead of retrying forever.
