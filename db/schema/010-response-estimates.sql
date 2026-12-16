ALTER TABLE forms ADD COLUMN IF NOT EXISTS estimate_rule jsonb;
ALTER TABLE responses ADD COLUMN IF NOT EXISTS estimate jsonb;
