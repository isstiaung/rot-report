-- The weekly email names a saved post you never opened once, not every week: when it did.
ALTER TABLE bookmark ADD COLUMN mentioned_at INTEGER;
