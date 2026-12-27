-- Job queue and audit log for the external AI game commentator / read-only DB analyst (neroluola).
-- Stores ONLY game event triggers and single invoking query texts; never chat message history.
CREATE TABLE IF NOT EXISTS ai_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_key TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('day_finalized', 'league_closed', 'matto_closed', 'imitation_closed', 'analyst_query')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'claimed', 'done', 'skipped', 'dry_run', 'failed')),
  target_day TEXT,
  chat_id INTEGER NOT NULL,
  thread_id INTEGER,
  reply_to_message_id INTEGER,
  placeholder_message_id INTEGER,
  requested_by INTEGER,
  prompt_text TEXT,
  context_json TEXT,
  created_at TEXT NOT NULL,
  claimed_at TEXT,
  completed_at TEXT,
  response_text TEXT,
  sent_message_id INTEGER,
  error_text TEXT
);
CREATE INDEX IF NOT EXISTS ai_jobs_status_created ON ai_jobs(status, created_at);
