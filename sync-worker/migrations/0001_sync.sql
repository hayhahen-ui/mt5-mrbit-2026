-- Keep one winner per logical key. A successful UPSERT also moves that
-- winner to a new monotone revision, including for historical imports.
CREATE TABLE IF NOT EXISTS sync_records (
  rev INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK(kind IN ('snapshot','m5','neural','kaizen','paper','settings')),
  id TEXT NOT NULL CHECK(length(id) BETWEEN 1 AND 240),
  updated_at INTEGER NOT NULL CHECK(updated_at > 0),
  payload TEXT NOT NULL CHECK(json_valid(payload)),
  UNIQUE(kind, id)
);
CREATE INDEX IF NOT EXISTS sync_kind_rev ON sync_records(kind, rev);
CREATE INDEX IF NOT EXISTS sync_kind_time ON sync_records(kind, updated_at);
