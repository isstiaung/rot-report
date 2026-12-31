# Device API

Base URL: the user's server, e.g. `https://rotreport.example.com`. All bodies are JSON. Device calls use `Authorization: Bearer idt_…` (an **ingest** token: send-only, never valid for reading user data). There are no read-capable bearer tokens; reading is OAuth (MCP) or the Access-protected dashboard.

## Pairing
`POST /pair` `{ "code": "ABCDE-12345", "device_name"?: "Brave on Pixel" }` → `201 { "token": "idt_…", "token_id": "…", "device_name": "…" }`
- Code: 10 Crockford base32 chars, dash optional, case-insensitive; 10 minutes; single use. Issued from the dashboard with a device name; the optional `device_name` the device sends is stored as its self-reported name and shown next to it (the dashboard name wins).
- Errors: `400 {"error":"invalid_or_expired_code"}`, `429 {"error":"too_many_attempts"}` (5 failures per IP / 20 global per 10 min).

## Ingest
`POST /ingest` `{ "records": CaptureRecord[], "sent_at"?: number }` (≤ 1 MB, ≤ 500 records). `sent_at` is the device clock (ms) at send time; the server shifts the batch's timestamps when the device clock is more than 2 minutes off (PRD §11.2).
→ `200 { "accepted": n, "rejected": [{ "id": "…", "reason": "…" }], "resend"?: ["…"], "resend_soon"?: ["…"] }`
- Upsert per `records.md`. Idempotent: resending a batch is safe.
- `401` bad token → stop and show "re-pair". `413` → split the batch. `429`/`5xx` → retry with backoff (30 s, doubling, max 30 min), keep the buffer.
- `resend` and `resend_soon` (both optional): ids of records in this batch whose text the server did not sort this time and would like again. The server reads a post's text once, to sort it, and does not keep it, so the device is the only place the text can come from. A server may send either list, both, or neither.
  - **`resend`: tried, and it did not work.** The server tried to sort the record and could not, or its sorter gave no answers at all for this upload.
  - **`resend_soon`: not tried.** The sorter was working, but the upload held more posts than the server sorts in one go, and it did not get to this one.
  - **Only feed items are listed.** The server does not sort page visits to x.com, twitter.com or instagram.com: their `title` and `excerpt` are dropped on arrival, neither stored nor sent to the sorter. A device treats a visit's id in either list the same way as an item's all the same, never keeps a focus span, and ignores ids that were not in the upload.
  - **What the device does with `resend`.** It keeps the record after the upload instead of forgetting it, and sends the same record again on a later sync. The wait doubles each time the record is listed under `resend` again: 5 minutes after the first upload, then 10, 20, 40, 80 and 160 minutes, and 240 minutes (4 hours) from there on. There is no limit on how many times.
  - **What the device does with `resend_soon`.** It keeps the record, text included, and sends it again once 15 seconds have passed: normally at the next sync, or later in the same sync run if that run is still uploading by then. This listing counts for nothing: it starts no wait, and a wait the record already has from an earlier `resend` is not moved or doubled. So a long backlog clears at the server's pace per upload, a sync at a time, instead of waiting out the doubling.
  - An id in both lists is treated as `resend`.
  - **When it ends**, for both lists. When an answer no longer lists the id, the device forgets the record as it does any uploaded record. When the record is more than 24 hours old (by `first_seen_at` for an item, `started_at` for a visit), it is not kept: a kept copy is deleted and never sent again.
  - **A kept record that changes** in the meantime (a post still on screen) uploads at the next sync as any record does. That upload does not move its next try: a `resend` listing sets a new time, with the doubled wait, only once the time set before has passed.
  - A record that has left the device and is seen again later starts again at 5 minutes.
  - A server that sends neither list gets the old behaviour: everything it answered for is forgotten.

**The server keeps no text from posts seen in a feed.** Page titles are separate: see [docs/WHAT-IS-RECORDED.md](../docs/WHAT-IS-RECORDED.md). The weekly "Was it worth it?" question names a post by its account, category and the time it was seen, with its link.

**What waits on the device.** Records that could not be uploaded yet wait in the device's buffer: at most 50,000 records, each for at most 30 days. Their text waits for at most 24 hours. A waiting record captured more than 24 hours ago (same two times as above) keeps everything except text: an `item` loses `text`, and a `visit` to x.com, twitter.com or instagram.com (or a subdomain) loses `title` and `excerpt`, sent as empty strings. `text_truncated` goes with the text it described. A visit with an empty `domain` is judged by the host of its `url`, as the server does.
- Text more than 24 hours old is **never uploaded**: the rule is applied when a record is put in the buffer and again when a batch is taken from it.
- Text can **stay in the device's storage up to 5 minutes longer** than the 24 hours. A pass over the whole buffer removes it; sync runs start that pass, at most once in 5 minutes (the time of the last pass is stored, so a restarted service worker does not repeat it). This is what makes the rule hold after the browser was closed for days, or while nothing can be uploaded.

## Tagging from the popup
`POST /tags` `{ "target_type": "domain" | "account", "target": "nytimes.com" | "x:someuser", "valued": true | false | null }` → `200 { "ok": true }`
- Write-only (ingest token): sets or clears the user's valued / low-value tag (a `label` with origin `user`). `null` clears it. The popup never reads tags back from the server; it remembers what it set locally.

## Settings (device cache)
`GET /settings` → `200 DeviceSettings` with `ETag`; send `If-None-Match` → `304` when unchanged. Devices fetch on start and every 6 hours.

Optional `client_updates: { extension?: { latest: "x.y.z", url?: string } }`: the newest released extension, configured on the server (`EXTENSION_LATEST`, `EXTENSION_RELEASES_URL`). Clients that can't update themselves (an unpacked extension) compare it with their own version and tell the user. Clients ignore it otherwise.

```jsonc
{
  "version": 12,
  "thresholds": {            // D-3; all optional, defaults in core
    "idle_ms": 30000, "idle_article_ms": 90000, "wpm": 230,
    "read_time_frac": 0.6, "read_scroll_pct": 75, "partial_time_frac": 0.2, "partial_scroll_pct": 30,
    "seen_visible_frac": 0.5, "seen_after_ms": 1000, "visit_close_ms": 1800000
  },
  "exclusions": { "extra_hosts": ["example.org"], "allowed_hosts": [] },
  "text_policy": { "default": "title_only", "domains": { "nytimes.com": "full" } },  // full | title_only | none
  "caps": { "item_text": 4000, "excerpt": 500, "title": 300 },                     // never above these
  "tombstones": [ { "target_type": "domain", "target": "example.com", "at": 1765900000000 } ]
}
```
Tombstone `target_type`: `visit` (id), `domain`, `account` (`platform:author`), `day` (`YYYY-MM-DD` in the record's tz), `all`. Devices purge matching buffered records and stop sending them.

## Site definitions (remote updates, PRD §7.1)
- `GET /definitions/manifest.json` → `{ "sites": [{ "id": "x", "version": "2026.12.17-1", "sha256": "…", "min_core": "0.1.0" }], "signature": "<base64 Ed25519 over the canonical JSON of sites>" }`
- `GET /definitions/<id>.json` → the `site.json` content; its SHA-256 (hex, over the exact bytes) must match the manifest.
- Both need the ingest token. See `signing.md` for verification. Devices check on start and every 6 hours.

## Errors
Every error body is `{ "error": "<code>", "description"?: "…" }`.
