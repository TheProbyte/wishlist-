-- Secret Santa in couples: each couple draws another couple, and both partners share the slip.
ALTER TABLE exchanges ADD COLUMN couples INTEGER NOT NULL DEFAULT 0;
ALTER TABLE exchange_members ADD COLUMN partner_id TEXT REFERENCES users(id) ON DELETE SET NULL;
