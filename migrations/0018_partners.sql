-- Partners: two accounts that belong together (a couple). One asks, the other says yes. Linked
-- partners are paired automatically in couples Secret Santas.
CREATE TABLE IF NOT EXISTS partners (
  a           TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  b           TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  asked_by    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  accepted_at INTEGER,
  created_at  INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY (a, b)
);
CREATE INDEX IF NOT EXISTS partners_b ON partners(b);
