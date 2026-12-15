CREATE TABLE IF NOT EXISTS leadform_submission_budgets (
  scope TEXT PRIMARY KEY,
  form_id TEXT UNIQUE REFERENCES forms(id) ON DELETE CASCADE,
  window_hour BIGINT NOT NULL,
  used INTEGER NOT NULL CHECK (used > 0)
);
