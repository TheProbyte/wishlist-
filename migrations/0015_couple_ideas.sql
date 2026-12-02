-- Couples Secret Santa: ideas for the two of you together, apart from your own wish lists. Kept
-- per couple (a, b: the two partners, sorted) and seen only by them and the couple who drew them.
-- Who's getting each one (claimed_by) is never shown to the couple it's for.
CREATE TABLE IF NOT EXISTS couple_ideas (
  id          TEXT PRIMARY KEY,
  exchange_id TEXT NOT NULL REFERENCES exchanges(id) ON DELETE CASCADE,
  a           TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  b           TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  url         TEXT,
  image_url   TEXT,
  price_cents INTEGER,
  currency    TEXT,
  store       TEXT,
  note        TEXT,
  added_by    TEXT REFERENCES users(id) ON DELETE SET NULL,
  claimed_by  TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at  INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX IF NOT EXISTS couple_ideas_pair ON couple_ideas(exchange_id, a, b);
