-- Rot Report server schema v1. Timestamps are Unix milliseconds (UTC) unless the column says otherwise.

-- ---------------------------------------------------------------- auth: machine tokens + pairing (PRD §12)
CREATE TABLE machine_token (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,              -- given in the dashboard (wins)
  reported_name TEXT,              -- what the device called itself at pairing (spec/api.md)
  scope TEXT NOT NULL CHECK (scope = 'ingest'),
  token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER,
  revoked_at INTEGER
);

CREATE TABLE pairing_code (
  code_hash TEXT PRIMARY KEY,
  device_name TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  used_at INTEGER
);

CREATE TABLE pair_attempt (
  ip TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX pair_attempt_at ON pair_attempt (at);

-- Per-token daily quota counters (PRD §11.2: cap what a stolen ingest token could write).
CREATE TABLE token_usage (
  token_id TEXT NOT NULL,
  day TEXT NOT NULL,            -- UTC YYYY-MM-DD
  records INTEGER NOT NULL DEFAULT 0,
  bytes INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (token_id, day)
);

-- One row per capture install (device_id is a ULID the host makes once).
CREATE TABLE device (
  device_id TEXT PRIMARY KEY,
  token_id TEXT,
  source TEXT,
  collector_version TEXT,
  tz TEXT,
  first_seen_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL
);

-- Ingest errors for the health page. Never holds record text.
CREATE TABLE ingest_error (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  token_id TEXT,
  reason TEXT NOT NULL,
  count INTEGER NOT NULL
);
CREATE INDEX ingest_error_at ON ingest_error (at);

-- ---------------------------------------------------------------- capture records (spec/records.md)
CREATE TABLE visit (
  rid INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  device_id TEXT NOT NULL,
  token_id TEXT,
  source TEXT NOT NULL,
  url TEXT NOT NULL,
  domain TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  excerpt TEXT NOT NULL DEFAULT '',
  word_count INTEGER NOT NULL DEFAULT 0,
  published_at TEXT,
  published_ms INTEGER,
  page_type TEXT NOT NULL,
  arrival TEXT NOT NULL,
  surface TEXT,
  started_at INTEGER NOT NULL,
  last_heartbeat_at INTEGER NOT NULL,
  ended_at INTEGER,
  open_ms INTEGER NOT NULL DEFAULT 0,
  engaged_ms INTEGER NOT NULL DEFAULT 0,
  max_scroll_pct REAL NOT NULL DEFAULT 0,
  read_state TEXT NOT NULL,
  blocker_active INTEGER NOT NULL DEFAULT 0,
  feed_mode TEXT NOT NULL DEFAULT 'normal',
  text_truncated INTEGER NOT NULL DEFAULT 0,
  tz TEXT NOT NULL,
  utc_offset_min INTEGER NOT NULL,
  local_day TEXT NOT NULL,       -- YYYY-MM-DD of started_at in the record's own tz
  schema_version INTEGER NOT NULL,
  collector_version TEXT NOT NULL,
  received_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX visit_started ON visit (started_at);
CREATE INDEX visit_domain ON visit (domain, started_at);
CREATE INDEX visit_device ON visit (device_id, started_at);
CREATE INDEX visit_url ON visit (url);
CREATE INDEX visit_local_day ON visit (local_day);

CREATE TABLE focus_span (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL,
  visit_id TEXT,
  started_at INTEGER NOT NULL,
  ended_at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  tz TEXT NOT NULL,
  utc_offset_min INTEGER NOT NULL,
  local_day TEXT NOT NULL,
  collector_version TEXT NOT NULL,
  received_at INTEGER NOT NULL
);
CREATE INDEX focus_span_started ON focus_span (started_at);
CREATE INDEX focus_span_device ON focus_span (device_id, started_at);
CREATE INDEX focus_span_visit ON focus_span (visit_id);

CREATE TABLE item (
  rid INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL,
  visit_id TEXT NOT NULL,
  platform TEXT NOT NULL,
  platform_item_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  surface TEXT,
  author TEXT,
  text TEXT,
  media_type TEXT,
  first_seen_at INTEGER NOT NULL,
  dwell_ms INTEGER NOT NULL DEFAULT 0,
  max_visible_pct REAL NOT NULL DEFAULT 0,
  action TEXT NOT NULL DEFAULT 'none',
  arrival TEXT NOT NULL,
  blocked_by TEXT,
  text_truncated INTEGER NOT NULL DEFAULT 0,
  device_id TEXT NOT NULL,
  tz TEXT NOT NULL,
  utc_offset_min INTEGER NOT NULL,
  local_day TEXT NOT NULL,
  collector_version TEXT NOT NULL,
  received_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (visit_id, platform, platform_item_id)
);
CREATE INDEX item_seen ON item (first_seen_at);
CREATE INDEX item_platform ON item (platform, first_seen_at);
CREATE INDEX item_author ON item (platform, author);
CREATE INDEX item_pid ON item (platform, platform_item_id);
CREATE INDEX item_local_day ON item (local_day);

-- Visits / items forgotten by the user. Resends of these ids, and records that belong to them, are dropped.
CREATE TABLE forgotten_visit (
  id TEXT PRIMARY KEY,
  at INTEGER NOT NULL
);

-- Tombstones (PRD §5 `deletion`, spec/api.md). Devices receive them through GET /settings.
CREATE TABLE deletion (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  target_type TEXT NOT NULL CHECK (target_type IN ('visit', 'domain', 'account', 'day', 'all')),
  target TEXT NOT NULL,
  at INTEGER NOT NULL
);

-- ---------------------------------------------------------------- full-text search (MCP `search`), kept in sync by triggers
CREATE VIRTUAL TABLE visit_fts USING fts5 (title, excerpt, url UNINDEXED, content = 'visit', content_rowid = 'rid', tokenize = 'unicode61 remove_diacritics 2');
CREATE TRIGGER visit_fts_ai AFTER INSERT ON visit BEGIN
  INSERT INTO visit_fts (rowid, title, excerpt, url) VALUES (new.rid, new.title, new.excerpt, new.url);
END;
CREATE TRIGGER visit_fts_ad AFTER DELETE ON visit BEGIN
  INSERT INTO visit_fts (visit_fts, rowid, title, excerpt, url) VALUES ('delete', old.rid, old.title, old.excerpt, old.url);
END;
CREATE TRIGGER visit_fts_au AFTER UPDATE OF title, excerpt, url ON visit BEGIN
  INSERT INTO visit_fts (visit_fts, rowid, title, excerpt, url) VALUES ('delete', old.rid, old.title, old.excerpt, old.url);
  INSERT INTO visit_fts (rowid, title, excerpt, url) VALUES (new.rid, new.title, new.excerpt, new.url);
END;

CREATE VIRTUAL TABLE item_fts USING fts5 (author, text, content = 'item', content_rowid = 'rid', tokenize = 'unicode61 remove_diacritics 2');
CREATE TRIGGER item_fts_ai AFTER INSERT ON item BEGIN
  INSERT INTO item_fts (rowid, author, text) VALUES (new.rid, coalesce(new.author, ''), coalesce(new.text, ''));
END;
CREATE TRIGGER item_fts_ad AFTER DELETE ON item BEGIN
  INSERT INTO item_fts (item_fts, rowid, author, text) VALUES ('delete', old.rid, coalesce(old.author, ''), coalesce(old.text, ''));
END;
CREATE TRIGGER item_fts_au AFTER UPDATE OF author, text ON item BEGIN
  INSERT INTO item_fts (item_fts, rowid, author, text) VALUES ('delete', old.rid, coalesce(old.author, ''), coalesce(old.text, ''));
  INSERT INTO item_fts (rowid, author, text) VALUES (new.rid, coalesce(new.author, ''), coalesce(new.text, ''));
END;

-- ---------------------------------------------------------------- labels (PRD §5, §8)
-- target_type: domain | account (platform:author) | url | item (platform:platform_item_id)
-- Each field carries its origin; precedence per field is user > rule > list > ai.
CREATE TABLE label (
  target_type TEXT NOT NULL CHECK (target_type IN ('domain', 'account', 'url', 'item')),
  target TEXT NOT NULL,
  category TEXT,
  category_origin TEXT,
  topics TEXT,                    -- JSON array of strings
  topics_origin TEXT,
  tone TEXT,
  tone_origin TEXT,
  quality REAL,                   -- 0..1
  quality_origin TEXT,
  valued INTEGER,                 -- 1 valued, 0 low-value, NULL untagged
  valued_origin TEXT,
  state TEXT NOT NULL DEFAULT 'done' CHECK (state IN ('pending', 'queued', 'done', 'failed', 'skipped')),
  state_reason TEXT,
  ai_attempts INTEGER NOT NULL DEFAULT 0,
  ai_request_id INTEGER,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (target_type, target)
);
CREATE INDEX label_state ON label (state);

-- Quality lists (e.g. Lin et al. domain ratings), imported by the user from the dashboard.
CREATE TABLE list_entry (
  domain TEXT PRIMARY KEY,
  quality REAL,
  lean REAL,
  source TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

-- ---------------------------------------------------------------- AI labeling (Message Batches) + spend
CREATE TABLE ai_batch (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  anthropic_id TEXT UNIQUE,
  model TEXT NOT NULL,
  status TEXT NOT NULL,           -- submitted | ended | failed
  request_count INTEGER NOT NULL,
  submitted_at INTEGER NOT NULL,
  ended_at INTEGER,
  succeeded INTEGER NOT NULL DEFAULT 0,
  errored INTEGER NOT NULL DEFAULT 0,
  expired INTEGER NOT NULL DEFAULT 0,
  canceled INTEGER NOT NULL DEFAULT 0,
  refused INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0,
  est_usd REAL NOT NULL DEFAULT 0,  -- reserved against the budget while the batch runs
  kind TEXT NOT NULL DEFAULT 'nightly', -- nightly | retry
  error TEXT
);

CREATE TABLE ai_request (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  batch_id INTEGER NOT NULL,
  custom_id TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target TEXT NOT NULL,
  outcome TEXT,                   -- succeeded | errored | expired | canceled | refused | invalid
  UNIQUE (batch_id, custom_id)
);

CREATE TABLE ai_usage (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  month TEXT NOT NULL,            -- YYYY-MM in the home time zone
  purpose TEXT NOT NULL,          -- label | narrative
  model TEXT NOT NULL,
  input_tokens INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL,
  cache_write_tokens INTEGER NOT NULL,
  cache_read_tokens INTEGER NOT NULL,
  usd REAL NOT NULL,
  ref TEXT
);
CREATE INDEX ai_usage_month ON ai_usage (month);

-- ---------------------------------------------------------------- settings (single JSON document, versioned)
CREATE TABLE settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  json TEXT NOT NULL,
  version INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- ---------------------------------------------------------------- derived data
CREATE TABLE aggregate_daily (
  day TEXT NOT NULL,              -- local day in the record's tz
  platform TEXT NOT NULL,         -- item platform, or 'web' / site id for visit rows
  kind TEXT NOT NULL,             -- item kind, or '_visits' for visit rows
  impressions INTEGER NOT NULL DEFAULT 0,
  unique_items INTEGER NOT NULL DEFAULT 0,
  blocked INTEGER NOT NULL DEFAULT 0,
  checks INTEGER NOT NULL DEFAULT 0,
  engaged_ms INTEGER NOT NULL DEFAULT 0,
  computed_at INTEGER NOT NULL,
  PRIMARY KEY (day, platform, kind)
);

CREATE TABLE weekly_summary (
  week_start TEXT PRIMARY KEY,    -- Monday, YYYY-MM-DD in the home tz
  computed_at INTEGER NOT NULL,
  complete INTEGER NOT NULL,      -- 1 once the week has ended
  panels TEXT NOT NULL,           -- JSON (WeekPanels)
  narrative TEXT,
  question TEXT,
  narrative_model TEXT,
  narrative_note TEXT,
  email_sent_at INTEGER
);

CREATE TABLE canary_daily (
  platform TEXT NOT NULL,
  day TEXT NOT NULL,              -- home tz day
  visits INTEGER NOT NULL,
  engaged_feed_ms INTEGER NOT NULL,
  items INTEGER NOT NULL,
  unknown_surface_visits INTEGER NOT NULL,
  computed_at INTEGER NOT NULL,
  PRIMARY KEY (platform, day)
);

CREATE TABLE canary_alert (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  platform TEXT NOT NULL,
  day TEXT NOT NULL,
  metric TEXT NOT NULL,
  value REAL NOT NULL,
  median REAL NOT NULL,
  created_at INTEGER NOT NULL,
  emailed_at INTEGER,
  resolved_at INTEGER,
  UNIQUE (platform, day, metric)
);

-- Idempotency for the hourly dispatcher (one run per job per period).
CREATE TABLE job_run (
  job TEXT NOT NULL,
  period TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  result TEXT,
  PRIMARY KEY (job, period)
);

-- ---------------------------------------------------------------- remote site definitions (PRD §7.1, spec/signing.md)
-- Written only by the user's publish script (wrangler d1 execute --remote). The Worker only reads.
-- name: 'manifest.json' or '<site id>.json'; body: the exact bytes to serve.
CREATE TABLE definition (
  name TEXT PRIMARY KEY,
  body TEXT NOT NULL,
  sha256 TEXT,
  updated_at INTEGER NOT NULL
);
