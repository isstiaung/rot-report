-- Bookmarks (decided 2026-12-19): Quiet Feed's Save is recorded on the item, with when it was saved and its permalink.
ALTER TABLE item ADD COLUMN saved_at INTEGER;
ALTER TABLE item ADD COLUMN url TEXT;
CREATE INDEX item_saved ON item (saved_at) WHERE saved_at IS NOT NULL;
