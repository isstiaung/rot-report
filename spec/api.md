# Device API

Base URL: the user's server, e.g. `https://rotreport.example.com`. All bodies are JSON. Device calls use `Authorization: Bearer idt_…` (an **ingest** token: send-only, never valid for reading user data). There are no read-capable bearer tokens; reading is OAuth (MCP) or the Access-protected dashboard.

## Pairing
`POST /pair` `{ "code": "ABCDE-12345", "device_name"?: "Brave on Pixel" }` → `201 { "token": "idt_…", "token_id": "…", "device_name": "…" }`
- Code: 10 Crockford base32 chars, dash optional, case-insensitive; 10 minutes; single use. Issued from the dashboard with a device name; the optional `device_name` the device sends is stored as its self-reported name and shown next to it (the dashboard name wins).
- Errors: `400 {"error":"invalid_or_expired_code"}`, `429 {"error":"too_many_attempts"}` (5 failures per IP / 20 global per 10 min).

## Ingest
`POST /ingest` `{ "records": CaptureRecord[], "sent_at"?: number }` (≤ 1 MB, ≤ 500 records). `sent_at` is the device clock (ms) at send time; the server shifts the batch's timestamps when the device clock is more than 2 minutes off (PRD §11.2).
→ `200 { "accepted": n, "rejected": [{ "id": "…", "reason": "…" }] }`
- Upsert per `records.md`. Idempotent: resending a batch is safe.
- `401` bad token → stop and show "re-pair". `413` → split the batch. `429`/`5xx` → retry with backoff (30 s, doubling, max 30 min), keep the buffer.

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
