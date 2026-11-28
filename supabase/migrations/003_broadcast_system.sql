-- KRISH GROUP RANKING PRO — Safe Additive Migration 003: Group & Channel Broadcast System
-- Preserves all existing tables and data. Safe to re-run (IF NOT EXISTS).

ALTER TABLE profiles
  ADD COLUMN IF NOT EXISTS telegram_user_id TEXT;

CREATE TABLE IF NOT EXISTS channels (
  id SERIAL PRIMARY KEY,
  telegram_chat_id TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  username TEXT,
  description TEXT,
  member_count INTEGER NOT NULL DEFAULT 0,
  bot_status TEXT NOT NULL DEFAULT 'administrator',
  can_post_messages BOOLEAN NOT NULL DEFAULT FALSE,
  can_pin_messages BOOLEAN NOT NULL DEFAULT FALSE,
  is_authorized BOOLEAN NOT NULL DEFAULT TRUE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  registered_by_uid TEXT REFERENCES profiles(uid) ON DELETE SET NULL,
  last_synced_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_channels_is_active ON channels(is_active);

CREATE TABLE IF NOT EXISTS broadcast_jobs (
  id SERIAL PRIMARY KEY,
  title TEXT NOT NULL DEFAULT '',
  target_type TEXT NOT NULL CHECK (target_type IN ('group', 'channel')),
  selection_mode TEXT NOT NULL DEFAULT 'all' CHECK (selection_mode IN ('all', 'selected')),
  message_type TEXT NOT NULL DEFAULT 'text' CHECK (message_type IN ('text', 'photo', 'video', 'document')),
  text_content TEXT NOT NULL DEFAULT '',
  media_source TEXT,
  media_ref TEXT,
  media_filename TEXT,
  media_mime_type TEXT,
  inline_buttons JSONB,
  pin_message BOOLEAN NOT NULL DEFAULT FALSE,
  dry_run BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'awaiting_confirmation'
    CHECK (status IN ('draft', 'awaiting_confirmation', 'scheduled', 'running', 'paused', 'completed', 'stopped', 'cancelled', 'failed')),
  total_recipients INTEGER NOT NULL DEFAULT 0,
  sent_count INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  skipped_count INTEGER NOT NULL DEFAULT 0,
  scheduled_for TIMESTAMPTZ,
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_by_uid TEXT REFERENCES profiles(uid) ON DELETE SET NULL,
  created_by_telegram_id TEXT,
  source TEXT NOT NULL DEFAULT 'dashboard' CHECK (source IN ('dashboard', 'telegram')),
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_broadcast_jobs_status ON broadcast_jobs(status);
CREATE INDEX IF NOT EXISTS idx_broadcast_jobs_target_type ON broadcast_jobs(target_type);
CREATE INDEX IF NOT EXISTS idx_broadcast_jobs_scheduled_for ON broadcast_jobs(scheduled_for);

CREATE TABLE IF NOT EXISTS broadcast_recipients (
  id SERIAL PRIMARY KEY,
  job_id INTEGER NOT NULL REFERENCES broadcast_jobs(id) ON DELETE CASCADE,
  destination_type TEXT NOT NULL CHECK (destination_type IN ('group', 'channel')),
  destination_id INTEGER NOT NULL,
  telegram_chat_id TEXT NOT NULL,
  destination_title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'sending', 'sent', 'failed', 'skipped', 'dry_run_ok')),
  telegram_message_id BIGINT,
  pinned BOOLEAN NOT NULL DEFAULT FALSE,
  pin_error TEXT,
  error_code INTEGER,
  error_message TEXT,
  retry_count INTEGER NOT NULL DEFAULT 0,
  sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Unique constraint guarantees zero duplicate delivery for the same broadcast job + destination
CREATE UNIQUE INDEX IF NOT EXISTS uq_broadcast_recipients_job_chat
  ON broadcast_recipients(job_id, telegram_chat_id);
CREATE INDEX IF NOT EXISTS idx_broadcast_recipients_job_status
  ON broadcast_recipients(job_id, status);

CREATE TABLE IF NOT EXISTS broadcast_logs (
  id SERIAL PRIMARY KEY,
  job_id INTEGER NOT NULL REFERENCES broadcast_jobs(id) ON DELETE CASCADE,
  recipient_id INTEGER REFERENCES broadcast_recipients(id) ON DELETE SET NULL,
  telegram_chat_id TEXT,
  level TEXT NOT NULL DEFAULT 'info' CHECK (level IN ('info', 'warn', 'error')),
  event TEXT NOT NULL,
  message TEXT NOT NULL,
  details JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_broadcast_logs_job_created ON broadcast_logs(job_id, created_at);
CREATE INDEX IF NOT EXISTS idx_broadcast_logs_event ON broadcast_logs(event);

-- Row Level Security for Supabase deployments (admin-only access to broadcast tables)
ALTER TABLE channels ENABLE ROW LEVEL SECURITY;
ALTER TABLE broadcast_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE broadcast_recipients ENABLE ROW LEVEL SECURITY;
ALTER TABLE broadcast_logs ENABLE ROW LEVEL SECURITY;
