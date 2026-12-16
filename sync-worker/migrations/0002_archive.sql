-- Additive only. Keep v1 rows and their revision sequence intact for old cursors.
CREATE TABLE IF NOT EXISTS archive_manifest (
  rev INTEGER PRIMARY KEY,
  id TEXT NOT NULL UNIQUE CHECK(length(id) = 64),
  count INTEGER NOT NULL CHECK(count BETWEEN 1 AND 256),
  first_at INTEGER NOT NULL,
  last_at INTEGER NOT NULL,
  bytes INTEGER NOT NULL,
  raw_bytes INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

-- One fenced writer across devices. An interrupted R2 put can be reconciled
-- from the digest without storing any data rows in D1.
CREATE TABLE IF NOT EXISTS archive_writer (
  slot INTEGER PRIMARY KEY CHECK(slot = 1),
  token TEXT,
  digest TEXT,
  expires INTEGER NOT NULL
);
INSERT OR IGNORE INTO archive_writer(slot, expires) VALUES (1, 0);
