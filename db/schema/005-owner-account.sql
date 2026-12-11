CREATE TABLE IF NOT EXISTS leadform_owner (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  email TEXT,
  managed_uid TEXT,
  password_hash TEXT NOT NULL,
  CHECK ((email IS NULL) = (managed_uid IS NULL))
);
