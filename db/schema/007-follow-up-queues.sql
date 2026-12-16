ALTER TABLE forms ADD COLUMN IF NOT EXISTS follow_up_routing jsonb;
ALTER TABLE responses ADD COLUMN IF NOT EXISTS follow_up_queue text NOT NULL DEFAULT 'General';
ALTER TABLE responses ADD COLUMN IF NOT EXISTS handled_at timestamptz;
CREATE INDEX IF NOT EXISTS responses_follow_up_queue_idx
  ON responses (form_id, follow_up_queue, submitted_at DESC, id DESC);
