-- Ideas together get the same details as any gift (hearts, category, how many, details, about),
-- so they're shown and edited just like the gifts on your own lists.
ALTER TABLE couple_ideas ADD COLUMN description TEXT;
ALTER TABLE couple_ideas ADD COLUMN category_id TEXT;
ALTER TABLE couple_ideas ADD COLUMN rating INTEGER NOT NULL DEFAULT 0;
ALTER TABLE couple_ideas ADD COLUMN quantity INTEGER NOT NULL DEFAULT 1;
ALTER TABLE couple_ideas ADD COLUMN specifics TEXT;
