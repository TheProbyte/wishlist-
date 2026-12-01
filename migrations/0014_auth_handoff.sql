-- Signing in when Google sends you back to a different browser from the app you started in:
-- the sign-in waits here (by a hash of its state) until the app that started it picks it up.
CREATE TABLE IF NOT EXISTS auth_handoffs (
  state      TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  user_id    TEXT REFERENCES users(id) ON DELETE CASCADE
);
