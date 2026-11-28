-- KRISH GROUP RANKING PRO
-- Migration 001: Core PostgreSQL Schema (Supabase & PostgreSQL 15+ Compatible)

CREATE TABLE IF NOT EXISTS public.profiles (
  id SERIAL PRIMARY KEY,
  uid TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT '',
  photo_url TEXT,
  telegram_handle TEXT,
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'moderator', 'member')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.groups (
  id SERIAL PRIMARY KEY,
  telegram_chat_id TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  username TEXT,
  chat_type TEXT NOT NULL DEFAULT 'supergroup' CHECK (chat_type IN ('group', 'supergroup')),
  description TEXT,
  member_count INTEGER NOT NULL DEFAULT 0 CHECK (member_count >= 0),
  baseline_member_count INTEGER NOT NULL DEFAULT 0 CHECK (baseline_member_count >= 0),
  bot_status TEXT NOT NULL DEFAULT 'member',
  is_verified BOOLEAN NOT NULL DEFAULT TRUE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  all_time_score NUMERIC(14, 2) NOT NULL DEFAULT 0,
  all_time_rank INTEGER,
  previous_all_time_rank INTEGER,
  total_verified_events INTEGER NOT NULL DEFAULT 0,
  total_verified_joins INTEGER NOT NULL DEFAULT 0,
  total_verified_leaves INTEGER NOT NULL DEFAULT 0,
  registered_by_uid TEXT REFERENCES public.profiles(uid) ON DELETE SET NULL,
  last_synced_at TIMESTAMPTZ,
  last_event_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.activity_events (
  id SERIAL PRIMARY KEY,
  group_id INTEGER NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  telegram_chat_id TEXT NOT NULL,
  telegram_update_id BIGINT NOT NULL UNIQUE,
  telegram_message_id BIGINT,
  actor_hash TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK (event_type IN ('message', 'member_join', 'member_leave', 'bot_status')),
  content_length INTEGER NOT NULL DEFAULT 0,
  points_awarded NUMERIC(10, 2) NOT NULL DEFAULT 0,
  is_accepted BOOLEAN NOT NULL DEFAULT TRUE,
  rejection_reason TEXT,
  event_date TEXT NOT NULL,
  event_week TEXT NOT NULL,
  event_month TEXT NOT NULL,
  event_timestamp TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.score_rules (
  id SERIAL PRIMARY KEY,
  rule_key TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL,
  description TEXT NOT NULL,
  value NUMERIC(10, 2) NOT NULL,
  unit TEXT NOT NULL DEFAULT 'points',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  updated_by_uid TEXT REFERENCES public.profiles(uid) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.daily_scores (
  id SERIAL PRIMARY KEY,
  group_id INTEGER NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  score_date TEXT NOT NULL,
  message_count INTEGER NOT NULL DEFAULT 0,
  active_participants INTEGER NOT NULL DEFAULT 0,
  verified_joins INTEGER NOT NULL DEFAULT 0,
  verified_leaves INTEGER NOT NULL DEFAULT 0,
  rejected_spam_count INTEGER NOT NULL DEFAULT 0,
  activity_points NUMERIC(12, 2) NOT NULL DEFAULT 0,
  participation_points NUMERIC(12, 2) NOT NULL DEFAULT 0,
  growth_points NUMERIC(12, 2) NOT NULL DEFAULT 0,
  total_score NUMERIC(14, 2) NOT NULL DEFAULT 0,
  rank INTEGER,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_daily_scores_group_date UNIQUE (group_id, score_date)
);

CREATE TABLE IF NOT EXISTS public.weekly_scores (
  id SERIAL PRIMARY KEY,
  group_id INTEGER NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  score_week TEXT NOT NULL,
  message_count INTEGER NOT NULL DEFAULT 0,
  active_participants INTEGER NOT NULL DEFAULT 0,
  verified_joins INTEGER NOT NULL DEFAULT 0,
  verified_leaves INTEGER NOT NULL DEFAULT 0,
  activity_points NUMERIC(12, 2) NOT NULL DEFAULT 0,
  participation_points NUMERIC(12, 2) NOT NULL DEFAULT 0,
  growth_points NUMERIC(12, 2) NOT NULL DEFAULT 0,
  total_score NUMERIC(14, 2) NOT NULL DEFAULT 0,
  rank INTEGER,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_weekly_scores_group_week UNIQUE (group_id, score_week)
);

CREATE TABLE IF NOT EXISTS public.monthly_scores (
  id SERIAL PRIMARY KEY,
  group_id INTEGER NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  score_month TEXT NOT NULL,
  message_count INTEGER NOT NULL DEFAULT 0,
  active_participants INTEGER NOT NULL DEFAULT 0,
  verified_joins INTEGER NOT NULL DEFAULT 0,
  verified_leaves INTEGER NOT NULL DEFAULT 0,
  activity_points NUMERIC(12, 2) NOT NULL DEFAULT 0,
  participation_points NUMERIC(12, 2) NOT NULL DEFAULT 0,
  growth_points NUMERIC(12, 2) NOT NULL DEFAULT 0,
  total_score NUMERIC(14, 2) NOT NULL DEFAULT 0,
  rank INTEGER,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_monthly_scores_group_month UNIQUE (group_id, score_month)
);

CREATE TABLE IF NOT EXISTS public.ranking_snapshots (
  id SERIAL PRIMARY KEY,
  group_id INTEGER NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  period_type TEXT NOT NULL CHECK (period_type IN ('daily', 'weekly', 'monthly', 'all_time')),
  period_key TEXT NOT NULL,
  rank INTEGER NOT NULL,
  previous_rank INTEGER,
  total_score NUMERIC(14, 2) NOT NULL DEFAULT 0,
  member_count INTEGER NOT NULL DEFAULT 0,
  active_participants INTEGER NOT NULL DEFAULT 0,
  captured_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.audit_logs (
  id SERIAL PRIMARY KEY,
  actor_uid TEXT,
  actor_email TEXT,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT,
  status TEXT NOT NULL DEFAULT 'success' CHECK (status IN ('success', 'rejected', 'error')),
  details JSONB,
  ip_address TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Performance & Deduplication Indexes
CREATE INDEX IF NOT EXISTS idx_groups_all_time_score ON public.groups (all_time_score DESC);
CREATE INDEX IF NOT EXISTS idx_groups_is_active ON public.groups (is_active);
CREATE INDEX IF NOT EXISTS idx_activity_group_date ON public.activity_events (group_id, event_date);
CREATE INDEX IF NOT EXISTS idx_activity_group_actor_ts ON public.activity_events (group_id, actor_hash, event_timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_activity_event_type ON public.activity_events (event_type);
CREATE INDEX IF NOT EXISTS idx_daily_scores_date_score ON public.daily_scores (score_date, total_score DESC);
CREATE INDEX IF NOT EXISTS idx_weekly_scores_week_score ON public.weekly_scores (score_week, total_score DESC);
CREATE INDEX IF NOT EXISTS idx_monthly_scores_month_score ON public.monthly_scores (score_month, total_score DESC);
CREATE INDEX IF NOT EXISTS idx_snapshots_group_period ON public.ranking_snapshots (group_id, period_type, captured_at DESC);
CREATE INDEX IF NOT EXISTS idx_snapshots_period_captured ON public.ranking_snapshots (period_type, captured_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON public.audit_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_action ON public.audit_logs (action);

-- Default Verified Scoring Rules (Server-Side Configurable)
INSERT INTO public.score_rules (rule_key, label, description, value, unit, is_active) VALUES
  ('message_points', 'Verified Message Activity', 'Points awarded per verified non-spam message collected via Telegram webhook.', 1.00, 'points', TRUE),
  ('active_participant_bonus', 'Active Participant Daily Bonus', 'Daily bonus awarded per unique non-bot member participating in a group.', 5.00, 'points', TRUE),
  ('member_join_points', 'Verified Member Join', 'Points awarded when a real member join event is received via chat_member updates.', 3.00, 'points', TRUE),
  ('member_leave_penalty', 'Member Leave Adjustment', 'Score adjustment applied when a member leaves or is removed from the group.', -1.00, 'points', TRUE),
  ('spam_cooldown_seconds', 'Anti-Spam Cooldown Window', 'Minimum seconds required between consecutive scored messages from the same member.', 15.00, 'seconds', TRUE),
  ('daily_user_message_cap', 'Daily Scored Message Cap per Member', 'Maximum scored messages counted per member per group within a single UTC day.', 40.00, 'messages', TRUE),
  ('min_message_length', 'Minimum Message Character Length', 'Minimum text/caption characters required for a message to earn activity points.', 3.00, 'chars', TRUE)
ON CONFLICT (rule_key) DO NOTHING;
