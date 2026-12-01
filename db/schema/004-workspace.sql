CREATE TABLE IF NOT EXISTS leadform_workspace (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  alert_recipient TEXT,
  recipient_revision INTEGER NOT NULL DEFAULT 1
);

ALTER TABLE forms ADD COLUMN IF NOT EXISTS alerts_recipient_revision INTEGER;

-- Keep legacy opt-ins. The runtime binds them only to an authorized recipient.
UPDATE response_alerts
SET state=CASE WHEN attempts=0 THEN 'failed' ELSE 'unconfirmed' END
WHERE state IN ('queued','sending') AND NOT (payload ? 'recipient_revision');
