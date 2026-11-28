-- KRISH GROUP RANKING PRO — Safe Additive Migration 004
-- Preserves all existing tables, users, groups, channels, scores, and broadcast history.

ALTER TABLE groups ADD COLUMN IF NOT EXISTS country_code TEXT;
ALTER TABLE groups ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT 'General';
ALTER TABLE groups ADD COLUMN IF NOT EXISTS can_pin_messages BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE groups ADD COLUMN IF NOT EXISTS can_delete_messages BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE groups ADD COLUMN IF NOT EXISTS can_restrict_members BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE groups ADD COLUMN IF NOT EXISTS xp INTEGER NOT NULL DEFAULT 0;
ALTER TABLE groups ADD COLUMN IF NOT EXISTS level INTEGER NOT NULL DEFAULT 1;
ALTER TABLE groups ADD COLUMN IF NOT EXISTS owner_telegram_id TEXT;

CREATE INDEX IF NOT EXISTS idx_groups_country_code ON groups(country_code);
CREATE INDEX IF NOT EXISTS idx_groups_registered_by ON groups(registered_by_uid);

ALTER TABLE channels ADD COLUMN IF NOT EXISTS country_code TEXT;
ALTER TABLE channels ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT 'General';
ALTER TABLE channels ADD COLUMN IF NOT EXISTS owner_telegram_id TEXT;

CREATE INDEX IF NOT EXISTS idx_channels_registered_by ON channels(registered_by_uid);
CREATE INDEX IF NOT EXISTS idx_broadcast_jobs_created_by ON broadcast_jobs(created_by_uid);

CREATE TABLE IF NOT EXISTS group_settings (
  id SERIAL PRIMARY KEY,
  group_id INTEGER NOT NULL UNIQUE REFERENCES groups(id) ON DELETE CASCADE,
  welcome_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  welcome_message TEXT NOT NULL DEFAULT 'Welcome {user} to {group}! Please review the group rules with /rules.',
  goodbye_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  goodbye_message TEXT NOT NULL DEFAULT '{user} has left {group}.',
  anti_spam_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  anti_flood_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  flood_max_messages INTEGER NOT NULL DEFAULT 6,
  flood_window_seconds INTEGER NOT NULL DEFAULT 10,
  delete_flood_messages BOOLEAN NOT NULL DEFAULT FALSE,
  rules_text TEXT NOT NULL DEFAULT '',
  moderation_log_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  updated_by_uid TEXT REFERENCES profiles(uid) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS group_reports (
  id SERIAL PRIMARY KEY,
  group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  reporter_uid TEXT REFERENCES profiles(uid) ON DELETE SET NULL,
  reporter_email TEXT,
  reason TEXT NOT NULL,
  details TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  resolution_note TEXT,
  resolved_by_uid TEXT REFERENCES profiles(uid) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_group_reports_status ON group_reports(status);
CREATE INDEX IF NOT EXISTS idx_group_reports_group ON group_reports(group_id);

CREATE TABLE IF NOT EXISTS achievements (
  id SERIAL PRIMARY KEY,
  group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  owner_uid TEXT REFERENCES profiles(uid) ON DELETE SET NULL,
  badge_key TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  tier TEXT NOT NULL DEFAULT 'bronze',
  unlocked_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_achievements_group_badge ON achievements(group_id, badge_key);
CREATE INDEX IF NOT EXISTS idx_achievements_owner ON achievements(owner_uid);

CREATE TABLE IF NOT EXISTS notifications (
  id SERIAL PRIMARY KEY,
  user_uid TEXT NOT NULL REFERENCES profiles(uid) ON DELETE CASCADE,
  type TEXT NOT NULL DEFAULT 'system',
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  link_path TEXT,
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_notifications_user_read ON notifications(user_uid, is_read, created_at);

CREATE TABLE IF NOT EXISTS user_permissions (
  id SERIAL PRIMARY KEY,
  user_uid TEXT NOT NULL UNIQUE REFERENCES profiles(uid) ON DELETE CASCADE,
  can_broadcast_groups BOOLEAN NOT NULL DEFAULT TRUE,
  can_broadcast_channels BOOLEAN NOT NULL DEFAULT TRUE,
  can_connect_destinations BOOLEAN NOT NULL DEFAULT TRUE,
  daily_broadcast_limit INTEGER NOT NULL DEFAULT 10,
  max_recipients_per_job INTEGER NOT NULL DEFAULT 25,
  max_destinations INTEGER NOT NULL DEFAULT 20,
  updated_by_uid TEXT REFERENCES profiles(uid) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS system_settings (
  id SERIAL PRIMARY KEY,
  setting_key TEXT NOT NULL UNIQUE,
  setting_value JSONB NOT NULL,
  updated_by_uid TEXT REFERENCES profiles(uid) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE group_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE group_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE achievements ENABLE ROW LEVEL SECURITY;
ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE system_settings ENABLE ROW LEVEL SECURITY;
