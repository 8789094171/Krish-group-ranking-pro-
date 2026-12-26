-- ============================================================================
-- KRISH GROUP RANKING PRO
-- Migration 005: Complete Supabase PostgreSQL 15+ Schema, Indexes,
--                Row Level Security (RLS), Role Permissions & Rank Functions
--
-- Idempotent: Safe to run on a fresh Supabase database OR on top of
-- migrations 001–004 without dropping or resetting any existing data.
--
-- SECURITY:
--   - Keep SUPABASE_SERVICE_ROLE_KEY strictly on the backend server.
--   - Never expose service_role credentials in browsers or Telegram messages.
--   - Anon/authenticated clients receive read-only access to public rankings;
--     all score mutations and audit inserts execute strictly server-side.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. UTILITY TRIGGER FUNCTION (updated_at)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
BEGIN
  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$;

-- ----------------------------------------------------------------------------
-- 2. CORE TABLES (9 Tables)
-- ----------------------------------------------------------------------------

-- 2.1 User profiles (linked to Supabase/Firebase Auth UID)
CREATE TABLE IF NOT EXISTS public.profiles (
  id SERIAL PRIMARY KEY,
  uid TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT '',
  photo_url TEXT,
  telegram_handle TEXT,
  telegram_user_id TEXT,
  role TEXT NOT NULL DEFAULT 'member'
    CHECK (role IN ('admin', 'moderator', 'member')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS telegram_user_id TEXT;

-- 2.2 Verified Telegram groups where the authorized bot is present
CREATE TABLE IF NOT EXISTS public.groups (
  id SERIAL PRIMARY KEY,
  telegram_chat_id TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  username TEXT,
  chat_type TEXT NOT NULL DEFAULT 'supergroup'
    CHECK (chat_type IN ('group', 'supergroup')),
  description TEXT,
  country_code TEXT,
  category TEXT NOT NULL DEFAULT 'General',
  member_count INTEGER NOT NULL DEFAULT 0 CHECK (member_count >= 0),
  baseline_member_count INTEGER NOT NULL DEFAULT 0 CHECK (baseline_member_count >= 0),
  bot_status TEXT NOT NULL DEFAULT 'member'
    CHECK (bot_status IN ('creator', 'administrator', 'member', 'restricted', 'left', 'kicked')),
  can_pin_messages BOOLEAN NOT NULL DEFAULT FALSE,
  can_delete_messages BOOLEAN NOT NULL DEFAULT FALSE,
  can_restrict_members BOOLEAN NOT NULL DEFAULT FALSE,
  is_verified BOOLEAN NOT NULL DEFAULT TRUE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  ranking_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  all_time_score NUMERIC(14, 2) NOT NULL DEFAULT 0,
  all_time_rank INTEGER,
  previous_all_time_rank INTEGER,
  xp INTEGER NOT NULL DEFAULT 0 CHECK (xp >= 0),
  level INTEGER NOT NULL DEFAULT 1 CHECK (level >= 1),
  total_verified_events INTEGER NOT NULL DEFAULT 0 CHECK (total_verified_events >= 0),
  total_verified_joins INTEGER NOT NULL DEFAULT 0 CHECK (total_verified_joins >= 0),
  total_verified_leaves INTEGER NOT NULL DEFAULT 0 CHECK (total_verified_leaves >= 0),
  registered_by_uid TEXT REFERENCES public.profiles(uid) ON DELETE SET NULL,
  owner_telegram_id TEXT,
  last_synced_at TIMESTAMPTZ,
  last_event_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.groups
  ADD COLUMN IF NOT EXISTS country_code TEXT,
  ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT 'General',
  ADD COLUMN IF NOT EXISTS can_pin_messages BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS can_delete_messages BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS can_restrict_members BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS ranking_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS xp INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS level INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS owner_telegram_id TEXT;

-- 2.3 Privacy-preserving activity event ledger (strictly server-side ingestion)
CREATE TABLE IF NOT EXISTS public.activity_events (
  id SERIAL PRIMARY KEY,
  group_id INTEGER NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  telegram_chat_id TEXT NOT NULL,
  telegram_update_id BIGINT NOT NULL UNIQUE,
  telegram_message_id BIGINT,
  actor_hash TEXT NOT NULL,
  event_type TEXT NOT NULL
    CHECK (event_type IN ('message', 'member_join', 'member_leave', 'bot_status')),
  content_length INTEGER NOT NULL DEFAULT 0 CHECK (content_length >= 0),
  points_awarded NUMERIC(10, 2) NOT NULL DEFAULT 0,
  is_accepted BOOLEAN NOT NULL DEFAULT TRUE,
  rejection_reason TEXT,
  event_date TEXT NOT NULL,  -- UTC YYYY-MM-DD
  event_week TEXT NOT NULL,  -- ISO YYYY-Www
  event_month TEXT NOT NULL, -- UTC YYYY-MM
  event_timestamp TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2.4 Configurable server-side scoring rules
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

-- 2.5 Daily aggregated verified scores
CREATE TABLE IF NOT EXISTS public.daily_scores (
  id SERIAL PRIMARY KEY,
  group_id INTEGER NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  score_date TEXT NOT NULL, -- UTC YYYY-MM-DD
  message_count INTEGER NOT NULL DEFAULT 0 CHECK (message_count >= 0),
  active_participants INTEGER NOT NULL DEFAULT 0 CHECK (active_participants >= 0),
  verified_joins INTEGER NOT NULL DEFAULT 0 CHECK (verified_joins >= 0),
  verified_leaves INTEGER NOT NULL DEFAULT 0 CHECK (verified_leaves >= 0),
  rejected_spam_count INTEGER NOT NULL DEFAULT 0 CHECK (rejected_spam_count >= 0),
  activity_points NUMERIC(12, 2) NOT NULL DEFAULT 0,
  participation_points NUMERIC(12, 2) NOT NULL DEFAULT 0,
  growth_points NUMERIC(12, 2) NOT NULL DEFAULT 0,
  total_score NUMERIC(14, 2) NOT NULL DEFAULT 0,
  rank INTEGER,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_daily_scores_group_date UNIQUE (group_id, score_date)
);

-- 2.6 Weekly aggregated verified scores
CREATE TABLE IF NOT EXISTS public.weekly_scores (
  id SERIAL PRIMARY KEY,
  group_id INTEGER NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  score_week TEXT NOT NULL, -- ISO YYYY-Www
  message_count INTEGER NOT NULL DEFAULT 0 CHECK (message_count >= 0),
  active_participants INTEGER NOT NULL DEFAULT 0 CHECK (active_participants >= 0),
  verified_joins INTEGER NOT NULL DEFAULT 0 CHECK (verified_joins >= 0),
  verified_leaves INTEGER NOT NULL DEFAULT 0 CHECK (verified_leaves >= 0),
  activity_points NUMERIC(12, 2) NOT NULL DEFAULT 0,
  participation_points NUMERIC(12, 2) NOT NULL DEFAULT 0,
  growth_points NUMERIC(12, 2) NOT NULL DEFAULT 0,
  total_score NUMERIC(14, 2) NOT NULL DEFAULT 0,
  rank INTEGER,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_weekly_scores_group_week UNIQUE (group_id, score_week)
);

-- 2.7 Monthly aggregated verified scores
CREATE TABLE IF NOT EXISTS public.monthly_scores (
  id SERIAL PRIMARY KEY,
  group_id INTEGER NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  score_month TEXT NOT NULL, -- UTC YYYY-MM
  message_count INTEGER NOT NULL DEFAULT 0 CHECK (message_count >= 0),
  active_participants INTEGER NOT NULL DEFAULT 0 CHECK (active_participants >= 0),
  verified_joins INTEGER NOT NULL DEFAULT 0 CHECK (verified_joins >= 0),
  verified_leaves INTEGER NOT NULL DEFAULT 0 CHECK (verified_leaves >= 0),
  activity_points NUMERIC(12, 2) NOT NULL DEFAULT 0,
  participation_points NUMERIC(12, 2) NOT NULL DEFAULT 0,
  growth_points NUMERIC(12, 2) NOT NULL DEFAULT 0,
  total_score NUMERIC(14, 2) NOT NULL DEFAULT 0,
  rank INTEGER,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_monthly_scores_group_month UNIQUE (group_id, score_month)
);

-- 2.8 Point-in-time ranking snapshots for verifiable rank history
CREATE TABLE IF NOT EXISTS public.ranking_snapshots (
  id SERIAL PRIMARY KEY,
  group_id INTEGER NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  period_type TEXT NOT NULL
    CHECK (period_type IN ('daily', 'weekly', 'monthly', 'all_time')),
  period_key TEXT NOT NULL,
  rank INTEGER NOT NULL CHECK (rank >= 1),
  previous_rank INTEGER,
  total_score NUMERIC(14, 2) NOT NULL DEFAULT 0,
  member_count INTEGER NOT NULL DEFAULT 0 CHECK (member_count >= 0),
  active_participants INTEGER NOT NULL DEFAULT 0 CHECK (active_participants >= 0),
  captured_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2.9 Immutable security & administrative audit logs
CREATE TABLE IF NOT EXISTS public.audit_logs (
  id SERIAL PRIMARY KEY,
  actor_uid TEXT,
  actor_email TEXT,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT,
  status TEXT NOT NULL DEFAULT 'success'
    CHECK (status IN ('success', 'rejected', 'error')),
  details JSONB,
  ip_address TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ----------------------------------------------------------------------------
-- 3. INDEXES (Deduplication, Anti-Spam Lookups & Leaderboard Speed)
-- ----------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_profiles_role ON public.profiles (role);
CREATE INDEX IF NOT EXISTS idx_profiles_tg_user_id ON public.profiles (telegram_user_id);

CREATE INDEX IF NOT EXISTS idx_groups_all_time_score ON public.groups (all_time_score DESC);
CREATE INDEX IF NOT EXISTS idx_groups_is_active ON public.groups (is_active);
CREATE INDEX IF NOT EXISTS idx_groups_country_code ON public.groups (country_code);
CREATE INDEX IF NOT EXISTS idx_groups_registered_by ON public.groups (registered_by_uid);

CREATE INDEX IF NOT EXISTS idx_activity_group_date ON public.activity_events (group_id, event_date);
CREATE INDEX IF NOT EXISTS idx_activity_group_actor_ts
  ON public.activity_events (group_id, actor_hash, event_timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_activity_group_actor_date_accepted
  ON public.activity_events (group_id, actor_hash, event_date, event_type)
  WHERE is_accepted = TRUE;
CREATE INDEX IF NOT EXISTS idx_activity_event_type ON public.activity_events (event_type);

CREATE INDEX IF NOT EXISTS idx_daily_scores_date_score ON public.daily_scores (score_date, total_score DESC);
CREATE INDEX IF NOT EXISTS idx_weekly_scores_week_score ON public.weekly_scores (score_week, total_score DESC);
CREATE INDEX IF NOT EXISTS idx_monthly_scores_month_score ON public.monthly_scores (score_month, total_score DESC);

CREATE INDEX IF NOT EXISTS idx_snapshots_group_period
  ON public.ranking_snapshots (group_id, period_type, captured_at DESC);
CREATE INDEX IF NOT EXISTS idx_snapshots_period_captured
  ON public.ranking_snapshots (period_type, captured_at DESC);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON public.audit_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_action ON public.audit_logs (action);

-- ----------------------------------------------------------------------------
-- 4. UPDATED_AT TRIGGERS
-- ----------------------------------------------------------------------------
DROP TRIGGER IF EXISTS trg_profiles_updated_at ON public.profiles;
CREATE TRIGGER trg_profiles_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_groups_updated_at ON public.groups;
CREATE TRIGGER trg_groups_updated_at
  BEFORE UPDATE ON public.groups
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_score_rules_updated_at ON public.score_rules;
CREATE TRIGGER trg_score_rules_updated_at
  BEFORE UPDATE ON public.score_rules
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_daily_scores_updated_at ON public.daily_scores;
CREATE TRIGGER trg_daily_scores_updated_at
  BEFORE UPDATE ON public.daily_scores
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_weekly_scores_updated_at ON public.weekly_scores;
CREATE TRIGGER trg_weekly_scores_updated_at
  BEFORE UPDATE ON public.weekly_scores
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_monthly_scores_updated_at ON public.monthly_scores;
CREATE TRIGGER trg_monthly_scores_updated_at
  BEFORE UPDATE ON public.monthly_scores
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 5. DEFAULT SERVER-SIDE SCORING RULES
-- ----------------------------------------------------------------------------
INSERT INTO public.score_rules (rule_key, label, description, value, unit, is_active) VALUES
  ('message_points', 'Verified Message Activity', 'Points awarded per verified non-spam message collected via Telegram webhook.', 1.00, 'points', TRUE),
  ('active_participant_bonus', 'Active Participant Daily Bonus', 'Daily bonus awarded once per unique non-bot member participating in a group.', 5.00, 'points', TRUE),
  ('member_join_points', 'Verified Member Join', 'Points awarded when a real member join event is received via chat_member updates.', 3.00, 'points', TRUE),
  ('member_leave_penalty', 'Member Leave Adjustment', 'Score adjustment applied when a member leaves or is removed from the group.', -1.00, 'points', TRUE),
  ('spam_cooldown_seconds', 'Anti-Spam Cooldown Window', 'Minimum seconds required between consecutive scored messages from the same member.', 15.00, 'seconds', TRUE),
  ('daily_user_message_cap', 'Daily Scored Message Cap per Member', 'Maximum scored messages counted per member per group within a single UTC day.', 40.00, 'messages', TRUE),
  ('min_message_length', 'Minimum Message Character Length', 'Minimum text/caption characters required for a message to earn activity points.', 3.00, 'chars', TRUE)
ON CONFLICT (rule_key) DO NOTHING;

-- ----------------------------------------------------------------------------
-- 6. HARDENED ROLE HELPER FUNCTIONS (SECURITY DEFINER + pinned search_path)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_admin(check_uid TEXT)
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT COALESCE(
    check_uid IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.profiles
      WHERE uid = check_uid AND role = 'admin'
    ),
    FALSE
  );
$$;

CREATE OR REPLACE FUNCTION public.is_moderator_or_admin(check_uid TEXT)
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT COALESCE(
    check_uid IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.profiles
      WHERE uid = check_uid AND role IN ('admin', 'moderator')
    ),
    FALSE
  );
$$;

REVOKE ALL ON FUNCTION public.is_admin(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_moderator_or_admin(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_admin(TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_moderator_or_admin(TEXT) TO authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 7. SERVER-SIDE ATOMIC RANK RECOMPUTATION (service_role only)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.recompute_period_ranks(
  p_score_date TEXT,
  p_score_week TEXT,
  p_score_month TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  -- Daily ranks
  WITH ranked AS (
    SELECT
      ds.id,
      RANK() OVER (ORDER BY ds.total_score DESC, ds.active_participants DESC, ds.message_count DESC) AS rnk
    FROM public.daily_scores ds
    JOIN public.groups g ON g.id = ds.group_id
    WHERE ds.score_date = p_score_date
      AND g.is_active = TRUE
      AND g.ranking_enabled = TRUE
  )
  UPDATE public.daily_scores ds
  SET rank = ranked.rnk, updated_at = NOW()
  FROM ranked
  WHERE ds.id = ranked.id;

  -- Weekly ranks
  WITH ranked AS (
    SELECT
      ws.id,
      RANK() OVER (ORDER BY ws.total_score DESC, ws.active_participants DESC, ws.message_count DESC) AS rnk
    FROM public.weekly_scores ws
    JOIN public.groups g ON g.id = ws.group_id
    WHERE ws.score_week = p_score_week
      AND g.is_active = TRUE
      AND g.ranking_enabled = TRUE
  )
  UPDATE public.weekly_scores ws
  SET rank = ranked.rnk, updated_at = NOW()
  FROM ranked
  WHERE ws.id = ranked.id;

  -- Monthly ranks
  WITH ranked AS (
    SELECT
      ms.id,
      RANK() OVER (ORDER BY ms.total_score DESC, ms.active_participants DESC, ms.message_count DESC) AS rnk
    FROM public.monthly_scores ms
    JOIN public.groups g ON g.id = ms.group_id
    WHERE ms.score_month = p_score_month
      AND g.is_active = TRUE
      AND g.ranking_enabled = TRUE
  )
  UPDATE public.monthly_scores ms
  SET rank = ranked.rnk, updated_at = NOW()
  FROM ranked
  WHERE ms.id = ranked.id;

  -- All-time ranks (preserving previous rank for delta tracking)
  WITH ranked AS (
    SELECT
      id,
      RANK() OVER (ORDER BY all_time_score DESC, member_count DESC, total_verified_events DESC) AS rnk
    FROM public.groups
    WHERE is_active = TRUE AND ranking_enabled = TRUE
  )
  UPDATE public.groups g
  SET
    previous_all_time_rank = CASE
      WHEN g.all_time_rank IS DISTINCT FROM ranked.rnk THEN g.all_time_rank
      ELSE g.previous_all_time_rank
    END,
    all_time_rank = ranked.rnk,
    updated_at = NOW()
  FROM ranked
  WHERE g.id = ranked.id;
END;
$$;

REVOKE ALL ON FUNCTION public.recompute_period_ranks(TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.recompute_period_ranks(TEXT, TEXT, TEXT) TO service_role;

-- ----------------------------------------------------------------------------
-- 8. ROW LEVEL SECURITY (RLS) ON ALL 9 TABLES
-- ----------------------------------------------------------------------------
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.activity_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.score_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.daily_scores ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.weekly_scores ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.monthly_scores ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ranking_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

-- 8.1 PROFILES
DROP POLICY IF EXISTS "profiles_select_own_or_admin" ON public.profiles;
CREATE POLICY "profiles_select_own_or_admin"
  ON public.profiles FOR SELECT
  TO authenticated
  USING (auth.uid()::text = uid OR public.is_admin(auth.uid()::text));

DROP POLICY IF EXISTS "profiles_insert_own_member" ON public.profiles;
CREATE POLICY "profiles_insert_own_member"
  ON public.profiles FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid()::text = uid AND role = 'member');

DROP POLICY IF EXISTS "profiles_update_own_safe" ON public.profiles;
CREATE POLICY "profiles_update_own_safe"
  ON public.profiles FOR UPDATE
  TO authenticated
  USING (auth.uid()::text = uid)
  WITH CHECK (
    auth.uid()::text = uid
    AND role = (SELECT p.role FROM public.profiles p WHERE p.uid = auth.uid()::text)
  );

DROP POLICY IF EXISTS "profiles_admin_all" ON public.profiles;
CREATE POLICY "profiles_admin_all"
  ON public.profiles FOR ALL
  TO authenticated
  USING (public.is_admin(auth.uid()::text))
  WITH CHECK (public.is_admin(auth.uid()::text));

-- 8.2 GROUPS
DROP POLICY IF EXISTS "groups_public_read_active" ON public.groups;
CREATE POLICY "groups_public_read_active"
  ON public.groups FOR SELECT
  TO anon, authenticated
  USING ((is_active = TRUE AND is_verified = TRUE) OR public.is_moderator_or_admin(auth.uid()::text));

DROP POLICY IF EXISTS "groups_admin_write" ON public.groups;
CREATE POLICY "groups_admin_write"
  ON public.groups FOR ALL
  TO authenticated
  USING (public.is_admin(auth.uid()::text))
  WITH CHECK (public.is_admin(auth.uid()::text));

-- 8.3 SCORE_RULES (transparent read, admin-only write)
DROP POLICY IF EXISTS "score_rules_read" ON public.score_rules;
CREATE POLICY "score_rules_read"
  ON public.score_rules FOR SELECT
  TO anon, authenticated
  USING (TRUE);

DROP POLICY IF EXISTS "score_rules_admin_write" ON public.score_rules;
CREATE POLICY "score_rules_admin_write"
  ON public.score_rules FOR ALL
  TO authenticated
  USING (public.is_admin(auth.uid()::text))
  WITH CHECK (public.is_admin(auth.uid()::text));

-- 8.4 SCORES & SNAPSHOTS (public read-only; mutations strictly via service_role)
DROP POLICY IF EXISTS "daily_scores_public_read" ON public.daily_scores;
CREATE POLICY "daily_scores_public_read"
  ON public.daily_scores FOR SELECT
  TO anon, authenticated
  USING (TRUE);

DROP POLICY IF EXISTS "weekly_scores_public_read" ON public.weekly_scores;
CREATE POLICY "weekly_scores_public_read"
  ON public.weekly_scores FOR SELECT
  TO anon, authenticated
  USING (TRUE);

DROP POLICY IF EXISTS "monthly_scores_public_read" ON public.monthly_scores;
CREATE POLICY "monthly_scores_public_read"
  ON public.monthly_scores FOR SELECT
  TO anon, authenticated
  USING (TRUE);

DROP POLICY IF EXISTS "ranking_snapshots_public_read" ON public.ranking_snapshots;
CREATE POLICY "ranking_snapshots_public_read"
  ON public.ranking_snapshots FOR SELECT
  TO anon, authenticated
  USING (TRUE);

-- 8.5 ACTIVITY_EVENTS (raw ledger restricted to moderators/admins; inserts service_role only)
DROP POLICY IF EXISTS "activity_events_admin_read" ON public.activity_events;
CREATE POLICY "activity_events_admin_read"
  ON public.activity_events FOR SELECT
  TO authenticated
  USING (public.is_moderator_or_admin(auth.uid()::text));

-- 8.6 AUDIT_LOGS (immutable append-only via service_role; read strictly admin)
DROP POLICY IF EXISTS "audit_logs_admin_read" ON public.audit_logs;
CREATE POLICY "audit_logs_admin_read"
  ON public.audit_logs FOR SELECT
  TO authenticated
  USING (public.is_admin(auth.uid()::text));

-- ----------------------------------------------------------------------------
-- 9. EXPLICIT ROLE PERMISSIONS (Least-Privilege GRANT / REVOKE)
-- ----------------------------------------------------------------------------
REVOKE ALL ON public.profiles,
              public.groups,
              public.activity_events,
              public.score_rules,
              public.daily_scores,
              public.weekly_scores,
              public.monthly_scores,
              public.ranking_snapshots,
              public.audit_logs
  FROM PUBLIC, anon, authenticated;

-- Public anonymous read access strictly to verified leaderboards & transparent rules
GRANT SELECT ON public.groups,
                public.score_rules,
                public.daily_scores,
                public.weekly_scores,
                public.monthly_scores,
                public.ranking_snapshots
  TO anon;

-- Authenticated users (further constrained row-by-row by RLS above)
GRANT SELECT, INSERT, UPDATE, DELETE ON public.profiles TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.groups, public.score_rules TO authenticated;
GRANT SELECT ON public.daily_scores,
                public.weekly_scores,
                public.monthly_scores,
                public.ranking_snapshots,
                public.activity_events,
                public.audit_logs
  TO authenticated;

-- Backend service role (full control for webhook ingestion, sync & audit logging)
GRANT ALL ON public.profiles,
             public.groups,
             public.activity_events,
             public.score_rules,
             public.daily_scores,
             public.weekly_scores,
             public.monthly_scores,
             public.ranking_snapshots,
             public.audit_logs
  TO service_role;

GRANT USAGE, SELECT ON SEQUENCE
  public.profiles_id_seq,
  public.groups_id_seq,
  public.activity_events_id_seq,
  public.score_rules_id_seq,
  public.daily_scores_id_seq,
  public.weekly_scores_id_seq,
  public.monthly_scores_id_seq,
  public.ranking_snapshots_id_seq,
  public.audit_logs_id_seq
  TO service_role;

GRANT USAGE, SELECT ON SEQUENCE
  public.profiles_id_seq,
  public.groups_id_seq,
  public.score_rules_id_seq
  TO authenticated;

COMMIT;
