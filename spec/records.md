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
- Seen items: `first_seen_at`, `dwell_ms` (grows), `max_visible_pct` (0–100), `text` ≤ 4,000 chars after policy. `text_stand_in: true` (core 0.1.17) when `text` is not the post's own words but a stand-in for them, such as an image description; left out otherwise. The server keeps it as a yes/no mark for its layout-change check, like the mark that words arrived at all.
- Blocked items (Quiet Feed marker): `blocked_by` = filter id; **no** `text`, `dwell_ms = 0`, `first_seen_at` = when the blocked element was found. Only `platform_item_id`, `author`, `kind`, `blocked_by` carry information (D-2).
- `arrival`: per item (D-5). `action`: `none` | `open` | `like` | `skip` | `reply`.
- **Saves are no longer recorded.** Older collectors sent a save as `action: "save"` with `saved_at`, `unsaved_at` (its Undo) and `url` (the post's link). Collectors now send none of these, the extension takes them out of anything an older build left in its buffer, and the server reads a record that still carries them as an ordinary sighting (`save` becomes `none`, the three fields are not read).

## Server merge rules (upsert)
Records can arrive more than once, out of order, from several sends.

| Record | Key | On conflict |
|---|---|---|
| `visit` | `id` | numeric fields take the **max** (`open_ms`, `engaged_ms`, `max_scroll_pct`, `last_heartbeat_at`, `word_count`); `ended_at` = max when set; `read_state` from the record with the latest `last_heartbeat_at`; text fields (`title`, `excerpt`): latest non-empty, except that for a visit to x.com, twitter.com or instagram.com (or a subdomain) both are stored empty, whatever was sent; `arrival`: first non-`unknown` wins |
| `item` | (`visit_id`, `platform`, `platform_item_id`) | `dwell_ms`, `max_visible_pct` max; `first_seen_at` min; `action`: latest non-`none`; `author`, `media_type`, `surface`: latest non-empty; `text` is never written: the server reads it once on arrival to sort the post and does not store it (the one exception is in `api.md`, "Ingest"); a seen item never turns back into blocked |
| `focus_span` | `id` | ignore duplicates |

Records covered by a deletion tombstone (`api.md`) are dropped on arrival. A tombstone covers a record when the target matches **and** the record's time (`started_at` for visits and focus spans, `first_seen_at` for items) is ≤ the tombstone's `at`; `visit` tombstones (by id) always match. "Forget this domain" therefore deletes the past, and new visits after it are recorded again (exclusions are the tool for "never record").

## Validation
The server rejects (per record, not per batch) records with: unknown `type`, `schema_version` > supported, timestamps more than 7 days in the future, text over the caps, unknown enum values. Rejected records are reported back so the device can drop them instead of retrying forever.
