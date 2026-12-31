-- The 15-minute job closes visits that stopped sending heartbeats. Without an index it read every visit each time;
-- this one holds only the open ones, which are few.
CREATE INDEX IF NOT EXISTS visit_open ON visit (last_heartbeat_at) WHERE ended_at IS NULL;
