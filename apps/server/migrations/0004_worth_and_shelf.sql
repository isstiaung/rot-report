-- "Worth it?" (decided 2026-12-22): your own yes or no on single pages and posts you spent time on, asked once a week.
-- target: a page's url, or platform:platform_item_id. source: its domain, or platform:author, for "who earns your time".
CREATE TABLE worth (
  target_type TEXT NOT NULL CHECK (target_type IN ('url', 'item')),
  target TEXT NOT NULL,
  source TEXT NOT NULL,
  worth INTEGER NOT NULL CHECK (worth IN (0, 1)),
  week_start TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (target_type, target)
);
CREATE INDEX worth_week ON worth (week_start);
CREATE INDEX worth_source ON worth (source);
-- What you did with a saved post: read it, opened it, filed it, wrote a note. The save itself stays on item.
CREATE TABLE bookmark (
  platform TEXT NOT NULL,
  platform_item_id TEXT NOT NULL,
  read_at INTEGER,
  opened_at INTEGER,
  collection TEXT,
  note TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (platform, platform_item_id)
);
CREATE INDEX bookmark_collection ON bookmark (collection);
