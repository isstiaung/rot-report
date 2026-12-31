-- Small experiments (decided 2026-12-22): one change tried for a week, then the week before and the week of it side by side.
CREATE TABLE experiment (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  site TEXT,
  start_day TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
