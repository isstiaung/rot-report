-- Undo a save (decided 2026-12-20): Quiet Feed's Undo on "Saved to Rot Report" withdraws the save. The item keeps when
-- its latest save was taken back; a save counts only if its saved_at is later than this (src/ingest.ts ITEM_UPSERT).
ALTER TABLE item ADD COLUMN unsaved_at INTEGER;
