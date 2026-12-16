ALTER TABLE forms ADD COLUMN IF NOT EXISTS capture_campaign boolean NOT NULL DEFAULT false;
ALTER TABLE responses ADD COLUMN IF NOT EXISTS campaign_attribution jsonb;
CREATE INDEX IF NOT EXISTS responses_campaign_source_idx
  ON responses (form_id, (campaign_attribution->>'utm_source'))
  WHERE campaign_attribution IS NOT NULL;
