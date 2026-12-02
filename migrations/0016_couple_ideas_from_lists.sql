-- An idea together can be one of your own wish list gifts, linked (not copied): its claims are
-- the gift's own, so it's taken in both places at once. If the gift is deleted, the idea stays
-- as a plain idea.
ALTER TABLE couple_ideas ADD COLUMN item_id TEXT REFERENCES items(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS couple_ideas_item ON couple_ideas(item_id);
