-- KRISH GROUP RANKING PRO
-- Migration 002: Row Level Security (RLS) & Role Permissions for Supabase PostgreSQL
-- Keep SUPABASE_SERVICE_ROLE_KEY strictly on the backend server.

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.activity_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.score_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.daily_scores ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.weekly_scores ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.monthly_scores ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ranking_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

-- Helper function checking admin role from profiles table
CREATE OR REPLACE FUNCTION public.is_admin(check_uid TEXT)
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE uid = check_uid AND role = 'admin'
  );
$$;

-- PROFILES: users read/update only their own non-role fields; admins read/manage all
DROP POLICY IF EXISTS "profiles_select_own_or_admin" ON public.profiles;
CREATE POLICY "profiles_select_own_or_admin"
  ON public.profiles FOR SELECT
  USING (auth.uid()::text = uid OR public.is_admin(auth.uid()::text));

DROP POLICY IF EXISTS "profiles_update_own_safe" ON public.profiles;
CREATE POLICY "profiles_update_own_safe"
  ON public.profiles FOR UPDATE
  USING (auth.uid()::text = uid)
  WITH CHECK (
    auth.uid()::text = uid
    AND role = (SELECT p.role FROM public.profiles p WHERE p.uid = auth.uid()::text)
  );

DROP POLICY IF EXISTS "profiles_admin_all" ON public.profiles;
CREATE POLICY "profiles_admin_all"
  ON public.profiles FOR ALL
  USING (public.is_admin(auth.uid()::text));

-- GROUPS: public read for active verified groups; writes strictly server-side / admin
DROP POLICY IF EXISTS "groups_public_read_active" ON public.groups;
CREATE POLICY "groups_public_read_active"
  ON public.groups FOR SELECT
  USING (is_active = TRUE OR public.is_admin(auth.uid()::text));

DROP POLICY IF EXISTS "groups_admin_write" ON public.groups;
CREATE POLICY "groups_admin_write"
  ON public.groups FOR ALL
  USING (public.is_admin(auth.uid()::text));

-- SCORES & SNAPSHOTS: public read-only; mutations restricted to backend service role / admin
DROP POLICY IF EXISTS "daily_scores_public_read" ON public.daily_scores;
CREATE POLICY "daily_scores_public_read"
  ON public.daily_scores FOR SELECT
  USING (TRUE);

DROP POLICY IF EXISTS "weekly_scores_public_read" ON public.weekly_scores;
CREATE POLICY "weekly_scores_public_read"
  ON public.weekly_scores FOR SELECT
  USING (TRUE);

DROP POLICY IF EXISTS "monthly_scores_public_read" ON public.monthly_scores;
CREATE POLICY "monthly_scores_public_read"
  ON public.monthly_scores FOR SELECT
  USING (TRUE);

DROP POLICY IF EXISTS "ranking_snapshots_public_read" ON public.ranking_snapshots;
CREATE POLICY "ranking_snapshots_public_read"
  ON public.ranking_snapshots FOR SELECT
  USING (TRUE);

-- SCORE RULES: readable by authenticated/public for transparency; editable only by admins
DROP POLICY IF EXISTS "score_rules_read" ON public.score_rules;
CREATE POLICY "score_rules_read"
  ON public.score_rules FOR SELECT
  USING (TRUE);

DROP POLICY IF EXISTS "score_rules_admin_write" ON public.score_rules;
CREATE POLICY "score_rules_admin_write"
  ON public.score_rules FOR ALL
  USING (public.is_admin(auth.uid()::text));

-- ACTIVITY EVENTS: aggregated views are public; raw event ledger restricted to admins & service role
DROP POLICY IF EXISTS "activity_events_admin_read" ON public.activity_events;
CREATE POLICY "activity_events_admin_read"
  ON public.activity_events FOR SELECT
  USING (public.is_admin(auth.uid()::text));

-- AUDIT LOGS: strictly read-only for admins; inserts happen via backend service role only
DROP POLICY IF EXISTS "audit_logs_admin_read" ON public.audit_logs;
CREATE POLICY "audit_logs_admin_read"
  ON public.audit_logs FOR SELECT
  USING (public.is_admin(auth.uid()::text));
