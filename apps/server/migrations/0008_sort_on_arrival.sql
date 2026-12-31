-- Post text is no longer stored: posts are sorted into a category and topics when they arrive (src/sort.ts).
-- The second half of this file deletes what earlier versions stored.

-- Whether a post arrived with words at all (a count for the health check; the words themselves are not kept).
-- Rows from before this change keep 0: the count is only read for recent days.
ALTER TABLE item ADD COLUMN has_text INTEGER NOT NULL DEFAULT 0;

-- "Was it worth it?": the first line of a post you spent time on, kept only until you answer (or two weeks at most).
CREATE TABLE worth_hint (
  platform TEXT NOT NULL,
  platform_item_id TEXT NOT NULL,
  line TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (platform, platform_item_id)
);

-- What sorting used, one row per day (home time zone) and model.
CREATE TABLE sort_usage (
  day TEXT NOT NULL,
  model TEXT NOT NULL,
  requests INTEGER NOT NULL DEFAULT 0,
  targets INTEGER NOT NULL DEFAULT 0,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  usd REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (day, model)
);

-- Layout-change check: posts that arrived with no account, or with no words.
ALTER TABLE canary_daily ADD COLUMN posts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE canary_daily ADD COLUMN no_author INTEGER NOT NULL DEFAULT 0;
ALTER TABLE canary_daily ADD COLUMN no_text INTEGER NOT NULL DEFAULT 0;

-- The last thing a sorter said, for the health page: when it last worked, and its last failure.
CREATE TABLE sort_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  ok_at INTEGER,
  problem TEXT,
  problem_at INTEGER
);

-- The nightly batches are gone. Anything still marked as sent in one goes back to waiting.
UPDATE label SET state = 'pending', state_reason = NULL WHERE state = 'queued';

-- ------------------------------------------------------------------ what earlier versions stored

-- Earlier versions stored the words of posts, a list of saved posts with notes, the titles of X and Instagram pages,
-- and a record of nightly batches sent to an AI service. None of that is kept any more. This removes what is left.
-- It cannot be undone: export first if you want a copy of your saved posts.

-- The words of posts, and the search index over them.
DROP TRIGGER IF EXISTS item_fts_ai;
DROP TRIGGER IF EXISTS item_fts_ad;
DROP TRIGGER IF EXISTS item_fts_au;
DROP TABLE IF EXISTS item_fts;
DROP INDEX IF EXISTS item_old_text;
DROP INDEX IF EXISTS item_saved;
ALTER TABLE item DROP COLUMN text;

-- Saved posts.
ALTER TABLE item DROP COLUMN saved_at;
ALTER TABLE item DROP COLUMN unsaved_at;
ALTER TABLE item DROP COLUMN url;
DROP TABLE IF EXISTS bookmark;

-- Titles and excerpts of pages on X and Instagram: often a post's own words, or a search.
UPDATE visit SET title = '', excerpt = ''
 WHERE (title <> '' OR excerpt <> '')
   AND (domain IN ('x.com', 'twitter.com', 'instagram.com') OR domain LIKE '%.x.com' OR domain LIKE '%.twitter.com' OR domain LIKE '%.instagram.com');

-- The nightly batches.
DROP TABLE IF EXISTS ai_request;
DROP TABLE IF EXISTS ai_batch;
ALTER TABLE label DROP COLUMN ai_request_id;

-- Past weeks were counted with the old tables: count them again when they are next opened.
UPDATE weekly_summary SET computed_at = 0;
