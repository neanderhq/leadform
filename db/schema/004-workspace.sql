CREATE TABLE IF NOT EXISTS leadform_workspace (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  alert_recipient TEXT,
  recipient_revision INTEGER NOT NULL DEFAULT 1
);

ALTER TABLE forms ADD COLUMN IF NOT EXISTS alerts_recipient_revision INTEGER;

-- A new managed sender and mailbox require a new opt-in. Keep delivery history.
UPDATE forms SET alerts_enabled=false
WHERE alerts_enabled AND alerts_recipient_revision IS NULL;

UPDATE response_alerts
SET state=CASE WHEN attempts=0 THEN 'failed' ELSE 'unconfirmed' END
WHERE state IN ('queued','sending') AND NOT (payload ? 'recipient_revision');
