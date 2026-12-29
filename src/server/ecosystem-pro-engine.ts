import { GoogleGenAI } from '@google/genai';
import { and, desc, eq, ilike, or, sql } from 'drizzle-orm';
import { createPool, db } from '../db/index.ts';
import {
  achievements,
  dailyScores,
  groups,
  groupUserStats,
  monthlyScores,
  systemSettings,
  tgSeasons,
  tgUserProfiles,
} from '../db/schema.ts';
import {
  generateContentWithFallback,
  isGeminiApiKeyConfigured,
  recordAiUsageLog,
} from './ai-telemetry.ts';
import { escapeHtml, getPeriodKeysUtc } from './bot-leaderboard.ts';
import type {
  BroadcastCommandMessage as TelegramMessage,
  TelegramCallbackQuery,
} from './broadcast-commands.ts';
import {
  answerTelegramCallbackQuery,
  sendTelegramMessage,
} from './telegram.ts';
import {
  renderAiInsightsCardPng,
  renderPersonalWrappedStoryPng,
  renderTodayReportPng,
  renderWrappedStoryPng,
  sendPhotoWithTextFallback,
} from './visual-report-cards.ts';

// ============================================================
// ECOSYSTEM PRO ENGINE (Modules 2, 5, 6, 7, 8, 9)
// Persisted safely in provisioned PostgreSQL tables (system_settings,
// user_preferences, daily_drop_snapshots, ranking_snapshots, tg_seasons,
// ai_usage_logs, audit_logs) — zero runtime DDL and zero ranking edits.
// ============================================================

export type SupportedLang = 'en' | 'hi';

export interface ArenaMissionConfigItem {
  key: string;
  label: string;
  desc: string;
  target: number;
  rewardXp: number;
  rewardCoins: number;
  enabled: boolean;
}

export interface EcosystemControls {
  features: {
    globalLeaderboards: boolean;
    aiInsights: boolean;
    krishArena: boolean;
    groupStudio: boolean;
    dailyDrop: boolean;
    wrapped2026: boolean;
    bilingualSupport: boolean;
    onboardingGuide: boolean;
  };
  rewards: {
    xpPerCoinMultiplier: number;
    streakFreezeCoinCost: number;
    gameBaseXp: number;
    dailyMissionCoins: number;
    dailyMissionXp: number;
    weeklyChestCoins: number;
    weeklyChestXp: number;
  };
  ai: {
    enabled: boolean;
    dailyLimit: number;
    userDailyLimit: number;
  };
  missions: ArenaMissionConfigItem[];
  updatedAt: string;
  updatedByUid: string | null;
}

export const ECOSYSTEM_SETTINGS_KEY = 'ecosystem_controls';

export const DEFAULT_ECOSYSTEM_CONTROLS: EcosystemControls = {
  features: {
    globalLeaderboards: true,
    aiInsights: true,
    krishArena: true,
    groupStudio: true,
    dailyDrop: true,
    wrapped2026: true,
    bilingualSupport: true,
    onboardingGuide: true,
  },
  rewards: {
    xpPerCoinMultiplier: 1.5,
    streakFreezeCoinCost: 500,
    gameBaseXp: 25,
    dailyMissionCoins: 150,
    dailyMissionXp: 75,
    weeklyChestCoins: 600,
    weeklyChestXp: 250,
  },
  ai: {
    enabled: true,
    dailyLimit: 200,
    userDailyLimit: 20,
  },
  missions: [
    {
      key: 'daily_spark',
      label: 'Daily Spark',
      desc: 'Send 5+ messages in verified groups today',
      target: 5,
      rewardXp: 75,
      rewardCoins: 150,
      enabled: true,
    },
    {
      key: 'streak_keeper',
      label: 'Streak Keeper',
      desc: 'Maintain a 3-day active participation streak',
      target: 3,
      rewardXp: 100,
      rewardCoins: 200,
      enabled: true,
    },
    {
      key: 'weekly_grinder',
      label: 'Weekly Grinder',
      desc: 'Send 25+ verified messages over the past 7 days',
      target: 25,
      rewardXp: 250,
      rewardCoins: 600,
      enabled: true,
    },
    {
      key: 'community_explorer',
      label: 'Community Explorer',
      desc: 'Participate in 2+ tracked verified groups',
      target: 2,
      rewardXp: 150,
      rewardCoins: 250,
      enabled: true,
    },
    {
      key: 'weekly_chest',
      label: 'Weekly Arena Chest',
      desc: 'Reach 100+ cumulative messages to unlock the grand bonus',
      target: 100,
      rewardXp: 500,
      rewardCoins: 800,
      enabled: true,
    },
  ],
  updatedAt: new Date(0).toISOString(),
  updatedByUid: null,
};

function mergeEcosystemControls(raw: unknown): EcosystemControls {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const rawFeatures =
    src.features && typeof src.features === 'object'
      ? (src.features as Record<string, unknown>)
      : {};
  const rawRewards =
    src.rewards && typeof src.rewards === 'object'
      ? (src.rewards as Record<string, unknown>)
      : {};
  const rawAi =
    src.ai && typeof src.ai === 'object' ? (src.ai as Record<string, unknown>) : {};
  const rawMissions = Array.isArray(src.missions) ? src.missions : null;

  const numOr = (val: unknown, fallback: number, min: number, max: number) => {
    const n = Number(val);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  };

  const missions: ArenaMissionConfigItem[] = DEFAULT_ECOSYSTEM_CONTROLS.missions.map((def) => {
    const found = rawMissions?.find(
      (m) => m && typeof m === 'object' && (m as Record<string, unknown>).key === def.key
    ) as Record<string, unknown> | undefined;
    if (!found) return { ...def };
    return {
      key: def.key,
      label: typeof found.label === 'string' && found.label.trim() ? found.label.trim().slice(0, 60) : def.label,
      desc: typeof found.desc === 'string' && found.desc.trim() ? found.desc.trim().slice(0, 140) : def.desc,
      target: Math.round(numOr(found.target, def.target, 1, 100_000)),
      rewardXp: Math.round(numOr(found.rewardXp, def.rewardXp, 5, 50_000)),
      rewardCoins: Math.round(numOr(found.rewardCoins, def.rewardCoins, 0, 100_000)),
      enabled: typeof found.enabled === 'boolean' ? found.enabled : def.enabled,
    };
  });

  return {
    features: {
      globalLeaderboards:
        typeof rawFeatures.globalLeaderboards === 'boolean'
          ? rawFeatures.globalLeaderboards
          : DEFAULT_ECOSYSTEM_CONTROLS.features.globalLeaderboards,
      aiInsights:
        typeof rawFeatures.aiInsights === 'boolean'
          ? rawFeatures.aiInsights
          : DEFAULT_ECOSYSTEM_CONTROLS.features.aiInsights,
      krishArena:
        typeof rawFeatures.krishArena === 'boolean'
          ? rawFeatures.krishArena
          : DEFAULT_ECOSYSTEM_CONTROLS.features.krishArena,
      groupStudio:
        typeof rawFeatures.groupStudio === 'boolean'
          ? rawFeatures.groupStudio
          : DEFAULT_ECOSYSTEM_CONTROLS.features.groupStudio,
      dailyDrop:
        typeof rawFeatures.dailyDrop === 'boolean'
          ? rawFeatures.dailyDrop
          : DEFAULT_ECOSYSTEM_CONTROLS.features.dailyDrop,
      wrapped2026:
        typeof rawFeatures.wrapped2026 === 'boolean'
          ? rawFeatures.wrapped2026
          : DEFAULT_ECOSYSTEM_CONTROLS.features.wrapped2026,
      bilingualSupport:
        typeof rawFeatures.bilingualSupport === 'boolean'
          ? rawFeatures.bilingualSupport
          : DEFAULT_ECOSYSTEM_CONTROLS.features.bilingualSupport,
      onboardingGuide:
        typeof rawFeatures.onboardingGuide === 'boolean'
          ? rawFeatures.onboardingGuide
          : DEFAULT_ECOSYSTEM_CONTROLS.features.onboardingGuide,
    },
    rewards: {
      xpPerCoinMultiplier: Number(
        numOr(rawRewards.xpPerCoinMultiplier, DEFAULT_ECOSYSTEM_CONTROLS.rewards.xpPerCoinMultiplier, 0.5, 10).toFixed(2)
      ),
      streakFreezeCoinCost: Math.round(
        numOr(rawRewards.streakFreezeCoinCost, DEFAULT_ECOSYSTEM_CONTROLS.rewards.streakFreezeCoinCost, 50, 50_000)
      ),
      gameBaseXp: Math.round(
        numOr(rawRewards.gameBaseXp, DEFAULT_ECOSYSTEM_CONTROLS.rewards.gameBaseXp, 5, 500)
      ),
      dailyMissionCoins: Math.round(
        numOr(rawRewards.dailyMissionCoins, DEFAULT_ECOSYSTEM_CONTROLS.rewards.dailyMissionCoins, 10, 50_000)
      ),
      dailyMissionXp: Math.round(
        numOr(rawRewards.dailyMissionXp, DEFAULT_ECOSYSTEM_CONTROLS.rewards.dailyMissionXp, 5, 25_000)
      ),
      weeklyChestCoins: Math.round(
        numOr(rawRewards.weeklyChestCoins, DEFAULT_ECOSYSTEM_CONTROLS.rewards.weeklyChestCoins, 25, 100_000)
      ),
      weeklyChestXp: Math.round(
        numOr(rawRewards.weeklyChestXp, DEFAULT_ECOSYSTEM_CONTROLS.rewards.weeklyChestXp, 10, 50_000)
      ),
    },
    ai: {
      enabled:
        typeof rawAi.enabled === 'boolean' ? rawAi.enabled : DEFAULT_ECOSYSTEM_CONTROLS.ai.enabled,
      dailyLimit: Math.round(numOr(rawAi.dailyLimit, DEFAULT_ECOSYSTEM_CONTROLS.ai.dailyLimit, 0, 50_000)),
      userDailyLimit: Math.round(
        numOr(rawAi.userDailyLimit, DEFAULT_ECOSYSTEM_CONTROLS.ai.userDailyLimit, 0, 1_000)
      ),
    },
    missions,
    updatedAt: typeof src.updatedAt === 'string' ? src.updatedAt : new Date().toISOString(),
    updatedByUid: typeof src.updatedByUid === 'string' ? src.updatedByUid : null,
  };
}

let cachedControls: { data: EcosystemControls; expiresAt: number } | null = null;

export async function getEcosystemControls(forceRefresh = false): Promise<EcosystemControls> {
  if (!forceRefresh && cachedControls && cachedControls.expiresAt > Date.now()) {
    return cachedControls.data;
  }
  try {
    const [row] = await db
      .select()
      .from(systemSettings)
      .where(eq(systemSettings.settingKey, ECOSYSTEM_SETTINGS_KEY))
      .limit(1);
    const merged = mergeEcosystemControls(row?.settingValue ?? null);
    cachedControls = { data: merged, expiresAt: Date.now() + 15_000 };
    return merged;
  } catch (err) {
    console.warn('[EcosystemControls] Falling back to defaults:', err instanceof Error ? err.message : err);
    return { ...DEFAULT_ECOSYSTEM_CONTROLS };
  }
}

export async function updateEcosystemControls(
  patch: Partial<EcosystemControls>,
  actorUid: string | null
): Promise<EcosystemControls> {
  const current = await getEcosystemControls(true);
  const next = mergeEcosystemControls({
    ...current,
    ...patch,
    features: { ...current.features, ...(patch.features || {}) },
    rewards: { ...current.rewards, ...(patch.rewards || {}) },
    ai: { ...current.ai, ...(patch.ai || {}) },
    missions: patch.missions ?? current.missions,
    updatedAt: new Date().toISOString(),
    updatedByUid: actorUid,
  });

  await db
    .insert(systemSettings)
    .values({
      settingKey: ECOSYSTEM_SETTINGS_KEY,
      settingValue: next as unknown as Record<string, unknown>,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: systemSettings.settingKey,
      set: {
        settingValue: next as unknown as Record<string, unknown>,
        updatedAt: new Date(),
      },
    });

  cachedControls = { data: next, expiresAt: Date.now() + 15_000 };
  return next;
}

// ============================================================
// USER LANGUAGE PREFERENCES (English / Hindi persisted in user_preferences)
// ============================================================

export async function getUserLanguage(telegramUserId: string): Promise<SupportedLang> {
  if (!telegramUserId || telegramUserId === '0') return 'en';
  try {
    const pool = createPool();
    const res = await pool.query<{ language: string }>(
      `SELECT language FROM user_preferences WHERE telegram_user_id = $1 LIMIT 1`,
      [telegramUserId]
    );
    const lang = String(res.rows[0]?.language || 'en').toLowerCase();
    return lang === 'hi' ? 'hi' : 'en';
  } catch {
    return 'en';
  }
}

export async function setUserLanguage(telegramUserId: string, lang: SupportedLang): Promise<SupportedLang> {
  if (!telegramUserId || telegramUserId === '0') return lang;
  const pool = createPool();
  await pool.query(
    `INSERT INTO user_preferences (telegram_user_id, language, updated_at)
     VALUES ($1, $2, NOW())
     ON CONFLICT (telegram_user_id) DO UPDATE SET language = EXCLUDED.language, updated_at = NOW()`,
    [telegramUserId, lang]
  );
  return lang;
}

// ============================================================
// AI QUOTA CHECK & USAGE TELEMETRY
// ============================================================

export async function checkAiQuotaAvailability(actorKey?: string | null): Promise<{
  allowed: boolean;
  reason: string | null;
  usedToday: number;
  dailyLimit: number;
  userUsedToday: number;
  userDailyLimit: number;
}> {
  const controls = await getEcosystemControls();
  if (!controls.ai.enabled || !controls.features.aiInsights) {
    return {
      allowed: false,
      reason: 'AI Insights are currently paused by the administrator.',
      usedToday: 0,
      dailyLimit: controls.ai.dailyLimit,
      userUsedToday: 0,
      userDailyLimit: controls.ai.userDailyLimit,
    };
  }

  try {
    const pool = createPool();
    const [globalRes, userRes] = await Promise.all([
      pool.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt FROM ai_usage_logs
         WHERE created_at >= date_trunc('day', NOW() AT TIME ZONE 'UTC')
           AND status = 'success'`
      ),
      actorKey
        ? pool.query<{ cnt: number }>(
            `SELECT COUNT(*)::int AS cnt FROM ai_usage_logs
             WHERE created_at >= date_trunc('day', NOW() AT TIME ZONE 'UTC')
               AND status = 'success'
               AND (telegram_user_id = $1 OR actor_uid = $1)`,
            [actorKey]
          )
        : Promise.resolve({ rows: [{ cnt: 0 }] }),
    ]);

    const usedToday = Number(globalRes.rows[0]?.cnt ?? 0);
    const userUsedToday = Number(userRes.rows[0]?.cnt ?? 0);

    if (controls.ai.dailyLimit > 0 && usedToday >= controls.ai.dailyLimit) {
      return {
        allowed: false,
        reason: `Daily global AI quota reached (${usedToday}/${controls.ai.dailyLimit}).`,
        usedToday,
        dailyLimit: controls.ai.dailyLimit,
        userUsedToday,
        userDailyLimit: controls.ai.userDailyLimit,
      };
    }

    if (actorKey && controls.ai.userDailyLimit > 0 && userUsedToday >= controls.ai.userDailyLimit) {
      return {
        allowed: false,
        reason: `Daily per-user AI limit reached (${userUsedToday}/${controls.ai.userDailyLimit}).`,
        usedToday,
        dailyLimit: controls.ai.dailyLimit,
        userUsedToday,
        userDailyLimit: controls.ai.userDailyLimit,
      };
    }

    return {
      allowed: true,
      reason: null,
      usedToday,
      dailyLimit: controls.ai.dailyLimit,
      userUsedToday,
      userDailyLimit: controls.ai.userDailyLimit,
    };
  } catch {
    return {
      allowed: true,
      reason: null,
      usedToday: 0,
      dailyLimit: controls.ai.dailyLimit,
      userUsedToday: 0,
      userDailyLimit: controls.ai.userDailyLimit,
    };
  }
}

export async function getAiUsageTelemetrySummary() {
  const pool = createPool();
  const [totalsRes, byFeatureRes, recentRes] = await Promise.all([
    pool.query<{
      total_calls: number;
      calls_today: number;
      success_today: number;
      failed_today: number;
      total_tokens_today: number;
      avg_latency_ms: number;
    }>(
      `SELECT
         COUNT(*)::int AS total_calls,
         COUNT(*) FILTER (WHERE created_at >= date_trunc('day', NOW() AT TIME ZONE 'UTC'))::int AS calls_today,
         COUNT(*) FILTER (WHERE created_at >= date_trunc('day', NOW() AT TIME ZONE 'UTC') AND status = 'success')::int AS success_today,
         COUNT(*) FILTER (WHERE created_at >= date_trunc('day', NOW() AT TIME ZONE 'UTC') AND status <> 'success')::int AS failed_today,
         COALESCE(SUM(total_tokens) FILTER (WHERE created_at >= date_trunc('day', NOW() AT TIME ZONE 'UTC')), 0)::int AS total_tokens_today,
         COALESCE(ROUND(AVG(latency_ms))::int, 0) AS avg_latency_ms
       FROM ai_usage_logs`
    ),
    pool.query<{ feature: string; calls: number; success_calls: number }>(
      `SELECT feature, COUNT(*)::int AS calls, COUNT(*) FILTER (WHERE status = 'success')::int AS success_calls
       FROM ai_usage_logs
       GROUP BY feature
       ORDER BY calls DESC
       LIMIT 10`
    ),
    pool.query<{
      id: number;
      model: string;
      channel: string;
      feature: string;
      status: string;
      latency_ms: number;
      total_tokens: number | null;
      created_at: string;
    }>(
      `SELECT id, model, channel, feature, status, latency_ms, total_tokens, created_at
       FROM ai_usage_logs
       ORDER BY created_at DESC
       LIMIT 15`
    ),
  ]);

  const controls = await getEcosystemControls();
  const t = totalsRes.rows[0] || {
    total_calls: 0,
    calls_today: 0,
    success_today: 0,
    failed_today: 0,
    total_tokens_today: 0,
    avg_latency_ms: 0,
  };

  return {
    controls: controls.ai,
    summary: {
      totalCalls: Number(t.total_calls),
      callsToday: Number(t.calls_today),
      successToday: Number(t.success_today),
      failedToday: Number(t.failed_today),
      totalTokensToday: Number(t.total_tokens_today),
      avgLatencyMs: Number(t.avg_latency_ms),
    },
    byFeature: byFeatureRes.rows.map((r) => ({
      feature: r.feature,
      calls: Number(r.calls),
      successCalls: Number(r.success_calls),
    })),
    recentLogs: recentRes.rows.map((r) => ({
      id: Number(r.id),
      model: r.model,
      channel: r.channel,
      feature: r.feature,
      status: r.status,
      latencyMs: Number(r.latency_ms),
      totalTokens: r.total_tokens !== null ? Number(r.total_tokens) : null,
      createdAt: new Date(r.created_at).toISOString(),
    })),
  };
}

// ============================================================
// MODULE 2: STRICTLY DB-GROUNDED AI INSIGHTS ENGINE
// ============================================================

export interface VerifiedAiInsightsReport {
  ok: boolean;
  generatedAt: string;
  language: SupportedLang;
  source: 'gemini' | 'verified_db_analytics';
  model: string | null;
  quota: {
    allowed: boolean;
    reason: string | null;
    usedToday: number;
    dailyLimit: number;
  };
  networkPerformance: {
    scoreDate: string;
    scoreWeek: string;
    activeGroups: number;
    messagesToday: number;
    messagesYesterday: number;
    messagesThisWeek: number;
    dailyVsYesterdayPct: number | null;
    dailyVsWeeklySharePct: number;
  };
  selectedGroup: {
    id: number;
    title: string;
    username: string | null;
    rank: number | null;
    previousRank: number | null;
    rankDelta: number;
    memberCount: number;
    score: number;
    messagesToday: number;
    messagesThisWeek: number;
    totalMessages: number;
    topMembers: Array<{ telegramUserId: string; name: string; username: string | null; messages: number }>;
  } | null;
  userVsGlobalOne: {
    user: {
      telegramUserId: string;
      displayName: string;
      username: string | null;
      globalRank: number;
      xp: number;
      level: number;
      coins: number;
      streakDays: number;
      totalMessages: number;
    };
    globalNumberOne: {
      telegramUserId: string;
      displayName: string;
      username: string | null;
      globalRank: number;
      xp: number;
      level: number;
      streakDays: number;
      totalMessages: number;
    } | null;
    xpGapToNumberOne: number;
    messagesGapToNumberOne: number;
    levelGapToNumberOne: number;
  } | null;
  gainingGroups: Array<{
    id: number;
    title: string;
    username: string | null;
    messagesToday: number;
    messagesYesterday: number;
    deltaMessages: number;
    rankDelta: number;
    currentRank: number | null;
  }>;
  losingGroups: Array<{
    id: number;
    title: string;
    username: string | null;
    messagesToday: number;
    messagesYesterday: number;
    deltaMessages: number;
    rankDelta: number;
    currentRank: number | null;
  }>;
  mostActiveUsers: Array<{
    rank: number;
    telegramUserId: string;
    displayName: string;
    username: string | null;
    xp: number;
    level: number;
    totalMessages: number;
    streakDays: number;
  }>;
  narrative: string;
  insights: string[];
}

export async function buildVerifiedAiInsightsReport(params: {
  groupId?: number | null;
  telegramUserId?: string | null;
  generateNarrative?: boolean;
  lang?: SupportedLang;
  actorUid?: string | null;
}): Promise<VerifiedAiInsightsReport> {
  const pool = createPool();
  const keys = getPeriodKeysUtc();
  const yesterdayDate = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const lang: SupportedLang = params.lang === 'hi' ? 'hi' : 'en';

  const [networkRes, groupTrendRes, activeUsersRes, rankedUsersRes] = await Promise.all([
    pool.query<{
      active_groups: number;
      msgs_today: number;
      msgs_yesterday: number;
      msgs_week: number;
    }>(
      `SELECT
         (SELECT COUNT(*)::int FROM groups WHERE is_active = TRUE) AS active_groups,
         (SELECT COALESCE(SUM(message_count), 0)::int FROM daily_scores WHERE score_date = $1) AS msgs_today,
         (SELECT COALESCE(SUM(message_count), 0)::int FROM daily_scores WHERE score_date = $2) AS msgs_yesterday,
         GREATEST(
           (SELECT COALESCE(SUM(message_count), 0)::int FROM weekly_scores WHERE score_week = $3),
           (SELECT COALESCE(SUM(message_count), 0)::int FROM daily_scores WHERE score_date >= TO_CHAR((NOW() AT TIME ZONE 'UTC') - INTERVAL '6 days', 'YYYY-MM-DD'))
         )::int AS msgs_week`,
      [keys.scoreDate, yesterdayDate, keys.scoreWeek]
    ),
    pool.query<{
      id: number;
      title: string;
      username: string | null;
      all_time_rank: number | null;
      previous_all_time_rank: number | null;
      member_count: number;
      all_time_score: number;
      msgs_today: number;
      msgs_yesterday: number;
      msgs_week: number;
      total_msgs: number;
    }>(
      `SELECT
         g.id,
         g.title,
         g.username,
         g.all_time_rank,
         g.previous_all_time_rank,
         g.member_count,
         g.all_time_score::float AS all_time_score,
         COALESCE(d_today.message_count, 0)::int AS msgs_today,
         COALESCE(d_yest.message_count, 0)::int AS msgs_yesterday,
         COALESCE(w_curr.message_count, 0)::int AS msgs_week,
         COALESCE(g.total_verified_events, 0)::int AS total_msgs
       FROM groups g
       LEFT JOIN daily_scores d_today ON d_today.group_id = g.id AND d_today.score_date = $1
       LEFT JOIN daily_scores d_yest ON d_yest.group_id = g.id AND d_yest.score_date = $2
       LEFT JOIN weekly_scores w_curr ON w_curr.group_id = g.id AND w_curr.score_week = $3
       WHERE g.is_active = TRUE
       ORDER BY g.all_time_score DESC, g.member_count DESC`,
      [keys.scoreDate, yesterdayDate, keys.scoreWeek]
    ),
    pool.query<{
      telegram_user_id: string;
      first_name: string | null;
      last_name: string | null;
      username: string | null;
      xp: number;
      level: number;
      coins: number;
      streak_days: number;
      total_msgs: number;
      pos: number;
    }>(
      `WITH agg AS (
         SELECT
           tp.telegram_user_id,
           tp.first_name,
           tp.last_name,
           tp.username,
           tp.xp,
           tp.level,
           tp.coins,
           tp.streak_days,
           COALESCE(SUM(gus.messages_count), 0)::int AS total_msgs
         FROM tg_user_profiles tp
         LEFT JOIN group_user_stats gus ON gus.telegram_user_id = tp.telegram_user_id
         GROUP BY tp.telegram_user_id, tp.first_name, tp.last_name, tp.username, tp.xp, tp.level, tp.coins, tp.streak_days
       )
       SELECT *, ROW_NUMBER() OVER (ORDER BY xp DESC, total_msgs DESC)::int AS pos
       FROM agg
       ORDER BY pos ASC
       LIMIT 10`
    ),
    params.telegramUserId
      ? pool.query<{
          telegram_user_id: string;
          first_name: string | null;
          last_name: string | null;
          username: string | null;
          xp: number;
          level: number;
          coins: number;
          streak_days: number;
          total_msgs: number;
          pos: number;
        }>(
          `WITH agg AS (
             SELECT
               tp.telegram_user_id,
               tp.first_name,
               tp.last_name,
               tp.username,
               tp.xp,
               tp.level,
               tp.coins,
               tp.streak_days,
               COALESCE(SUM(gus.messages_count), 0)::int AS total_msgs
             FROM tg_user_profiles tp
             LEFT JOIN group_user_stats gus ON gus.telegram_user_id = tp.telegram_user_id
             GROUP BY tp.telegram_user_id, tp.first_name, tp.last_name, tp.username, tp.xp, tp.level, tp.coins, tp.streak_days
           ),
           ranked AS (
             SELECT *, ROW_NUMBER() OVER (ORDER BY xp DESC, total_msgs DESC)::int AS pos FROM agg
           )
           SELECT * FROM ranked WHERE telegram_user_id = $1 LIMIT 1`,
          [params.telegramUserId]
        )
      : Promise.resolve({ rows: [] }),
  ]);

  const net = networkRes.rows[0] || { active_groups: 0, msgs_today: 0, msgs_yesterday: 0, msgs_week: 0 };
  const msgsToday = Number(net.msgs_today ?? 0);
  const msgsYesterday = Number(net.msgs_yesterday ?? 0);
  const msgsWeek = Number(net.msgs_week ?? 0);
  const dailyVsYesterdayPct =
    msgsYesterday > 0 ? Math.round(((msgsToday - msgsYesterday) / msgsYesterday) * 100) : null;
  const dailyVsWeeklySharePct =
    msgsWeek > 0 ? Math.min(100, Math.round((msgsToday / msgsWeek) * 100)) : 0;

  const targetGroupRow =
    (params.groupId ? groupTrendRes.rows.find((g) => g.id === params.groupId) : undefined) ||
    groupTrendRes.rows[0] ||
    null;

  let selectedGroup: VerifiedAiInsightsReport['selectedGroup'] = null;
  if (targetGroupRow) {
    const topMemRes = await db
      .select()
      .from(groupUserStats)
      .where(eq(groupUserStats.groupId, targetGroupRow.id))
      .orderBy(desc(groupUserStats.messagesCount), desc(groupUserStats.rankingPoints))
      .limit(5);
    const curRank = targetGroupRow.all_time_rank ? Number(targetGroupRow.all_time_rank) : null;
    const prevRank = targetGroupRow.previous_all_time_rank
      ? Number(targetGroupRow.previous_all_time_rank)
      : null;

    selectedGroup = {
      id: targetGroupRow.id,
      title: targetGroupRow.title,
      username: targetGroupRow.username,
      rank: curRank,
      previousRank: prevRank,
      rankDelta: curRank && prevRank ? prevRank - curRank : 0,
      memberCount: Number(targetGroupRow.member_count ?? 0),
      score: Math.round(Number(targetGroupRow.all_time_score ?? 0)),
      messagesToday: Number(targetGroupRow.msgs_today ?? 0),
      messagesThisWeek: Number(targetGroupRow.msgs_week ?? 0),
      totalMessages: Number(targetGroupRow.total_msgs ?? 0),
      topMembers: topMemRes.map((m) => ({
        telegramUserId: m.telegramUserId,
        name: [m.firstName, m.lastName].filter(Boolean).join(' ').trim() || m.username || `User ${m.telegramUserId}`,
        username: m.username,
        messages: Number(m.messagesCount ?? 0),
      })),
    };
  }

  const enrichedTrends = groupTrendRes.rows.map((g) => {
    const curRank = g.all_time_rank ? Number(g.all_time_rank) : null;
    const prevRank = g.previous_all_time_rank ? Number(g.previous_all_time_rank) : null;
    return {
      id: g.id,
      title: g.title,
      username: g.username,
      messagesToday: Number(g.msgs_today ?? 0),
      messagesYesterday: Number(g.msgs_yesterday ?? 0),
      deltaMessages: Number(g.msgs_today ?? 0) - Number(g.msgs_yesterday ?? 0),
      rankDelta: curRank && prevRank ? prevRank - curRank : 0,
      currentRank: curRank,
    };
  });

  const gainingGroups = [...enrichedTrends]
    .filter((g) => g.deltaMessages > 0 || g.rankDelta > 0)
    .sort((a, b) => b.deltaMessages - a.deltaMessages || b.rankDelta - a.rankDelta)
    .slice(0, 5);

  const losingGroups = [...enrichedTrends]
    .filter((g) => g.deltaMessages < 0 || g.rankDelta < 0)
    .sort((a, b) => a.deltaMessages - b.deltaMessages || a.rankDelta - b.rankDelta)
    .slice(0, 5);

  const formatName = (r: {
    first_name: string | null;
    last_name: string | null;
    username: string | null;
    telegram_user_id: string;
  }) =>
    [r.first_name, r.last_name].filter(Boolean).join(' ').trim() ||
    (r.username ? `@${r.username}` : `User ${r.telegram_user_id}`);

  const mostActiveUsers = activeUsersRes.rows.map((u) => ({
    rank: Number(u.pos),
    telegramUserId: u.telegram_user_id,
    displayName: formatName(u),
    username: u.username,
    xp: Number(u.xp ?? 0),
    level: Number(u.level ?? 1),
    totalMessages: Number(u.total_msgs ?? 0),
    streakDays: Number(u.streak_days ?? 0),
  }));

  const globalTop = mostActiveUsers[0] || null;
  const requestedUser = rankedUsersRes.rows[0]
    ? {
        telegramUserId: rankedUsersRes.rows[0].telegram_user_id,
        displayName: formatName(rankedUsersRes.rows[0]),
        username: rankedUsersRes.rows[0].username,
        globalRank: Number(rankedUsersRes.rows[0].pos),
        xp: Number(rankedUsersRes.rows[0].xp ?? 0),
        level: Number(rankedUsersRes.rows[0].level ?? 1),
        coins: Number(rankedUsersRes.rows[0].coins ?? 0),
        streakDays: Number(rankedUsersRes.rows[0].streak_days ?? 0),
        totalMessages: Number(rankedUsersRes.rows[0].total_msgs ?? 0),
      }
    : null;

  const userVsGlobalOne: VerifiedAiInsightsReport['userVsGlobalOne'] = requestedUser
    ? {
        user: requestedUser,
        globalNumberOne: globalTop
          ? {
              telegramUserId: globalTop.telegramUserId,
              displayName: globalTop.displayName,
              username: globalTop.username,
              globalRank: globalTop.rank,
              xp: globalTop.xp,
              level: globalTop.level,
              streakDays: globalTop.streakDays,
              totalMessages: globalTop.totalMessages,
            }
          : null,
        xpGapToNumberOne: globalTop ? Math.max(0, globalTop.xp - requestedUser.xp) : 0,
        messagesGapToNumberOne: globalTop
          ? Math.max(0, globalTop.totalMessages - requestedUser.totalMessages)
          : 0,
        levelGapToNumberOne: globalTop ? Math.max(0, globalTop.level - requestedUser.level) : 0,
      }
    : null;

  // Deterministic, 100% DB-grounded insights
  const deterministicInsights: string[] = [];
  if (lang === 'hi') {
    deterministicInsights.push(
      `नेटवर्क स्तर पर आज ${msgsToday.toLocaleString('en-US')} संदेश और इस सप्ताह ${msgsWeek.toLocaleString('en-US')} संदेश (${dailyVsWeeklySharePct}% साप्ताहिक हिस्सा) दर्ज हुए।`
    );
    if (selectedGroup) {
      deterministicInsights.push(
        `${selectedGroup.title} अभी रैंक ${selectedGroup.rank ? `#${selectedGroup.rank}` : 'Unranked'} पर है (${selectedGroup.score.toLocaleString('en-US')} अंक, आज ${selectedGroup.messagesToday} संदेश)।`
      );
    }
    if (gainingGroups[0]) {
      deterministicInsights.push(
        `सबसे तेज़ बढ़त: ${gainingGroups[0].title} (+${gainingGroups[0].deltaMessages} संदेश बनाम कल)।`
      );
    }
    if (userVsGlobalOne?.globalNumberOne) {
      deterministicInsights.push(
        `#${userVsGlobalOne.user.globalRank} ${userVsGlobalOne.user.displayName} ग्लोबल #1 (${userVsGlobalOne.globalNumberOne.displayName}) से ${userVsGlobalOne.xpGapToNumberOne.toLocaleString('en-US')} XP पीछे हैं।`
      );
    } else if (globalTop) {
      deterministicInsights.push(
        `ग्लोबल #1 लीडर: ${globalTop.displayName} (${globalTop.xp.toLocaleString('en-US')} XP, Lv.${globalTop.level})।`
      );
    }
  } else {
    deterministicInsights.push(
      `Across ${net.active_groups} active groups, ${msgsToday.toLocaleString('en-US')} verified messages arrived today (${dailyVsWeeklySharePct}% of this week's ${msgsWeek.toLocaleString('en-US')} total).`
    );
    if (selectedGroup) {
      deterministicInsights.push(
        `${selectedGroup.title} stands at Rank ${selectedGroup.rank ? `#${selectedGroup.rank}` : 'Unranked'} with ${selectedGroup.score.toLocaleString('en-US')} points and ${selectedGroup.messagesThisWeek.toLocaleString('en-US')} weekly messages.`
      );
    }
    if (gainingGroups[0]) {
      deterministicInsights.push(
        `Top upward momentum: ${gainingGroups[0].title} (${gainingGroups[0].deltaMessages >= 0 ? `+${gainingGroups[0].deltaMessages}` : gainingGroups[0].deltaMessages} msgs vs yesterday).`
      );
    } else if (losingGroups[0]) {
      deterministicInsights.push(
        `Watch engagement dip: ${losingGroups[0].title} dropped ${Math.abs(losingGroups[0].deltaMessages)} messages compared to yesterday.`
      );
    }
    if (userVsGlobalOne?.globalNumberOne) {
      deterministicInsights.push(
        `Rank #${userVsGlobalOne.user.globalRank} ${userVsGlobalOne.user.displayName} trails Global #1 (${userVsGlobalOne.globalNumberOne.displayName}) by ${userVsGlobalOne.xpGapToNumberOne.toLocaleString('en-US')} XP and ${userVsGlobalOne.messagesGapToNumberOne.toLocaleString('en-US')} messages.`
      );
    } else if (globalTop) {
      deterministicInsights.push(
        `Global #1 User Leader is ${globalTop.displayName} at Lv.${globalTop.level} with ${globalTop.xp.toLocaleString('en-US')} XP and ${globalTop.totalMessages.toLocaleString('en-US')} recorded messages.`
      );
    }
  }

  let narrative = deterministicInsights.join(' ');
  let finalInsights = deterministicInsights;
  let source: VerifiedAiInsightsReport['source'] = 'verified_db_analytics';
  let modelUsed: string | null = null;

  const quota = await checkAiQuotaAvailability(params.telegramUserId || params.actorUid || null);

  if (params.generateNarrative && quota.allowed && isGeminiApiKeyConfigured()) {
    try {
      const apiKey = process.env.GEMINI_API_KEY!.trim();
      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      });

      const factsPayload = {
        dateUtc: keys.scoreDate,
        activeGroups: net.active_groups,
        messagesToday: msgsToday,
        messagesYesterday: msgsYesterday,
        messagesThisWeek: msgsWeek,
        selectedGroup: selectedGroup
          ? {
              title: selectedGroup.title,
              rank: selectedGroup.rank,
              score: selectedGroup.score,
              members: selectedGroup.memberCount,
              todayMessages: selectedGroup.messagesToday,
              weeklyMessages: selectedGroup.messagesThisWeek,
              topContributors: selectedGroup.topMembers.slice(0, 3),
            }
          : null,
        topGainingGroups: gainingGroups.slice(0, 3).map((g) => ({
          title: g.title,
          today: g.messagesToday,
          yesterday: g.messagesYesterday,
          delta: g.deltaMessages,
        })),
        topDecliningGroups: losingGroups.slice(0, 3).map((g) => ({
          title: g.title,
          today: g.messagesToday,
          yesterday: g.messagesYesterday,
          delta: g.deltaMessages,
        })),
        mostActiveUsers: mostActiveUsers.slice(0, 3).map((u) => ({
          rank: u.rank,
          name: u.displayName,
          xp: u.xp,
          level: u.level,
          messages: u.totalMessages,
        })),
        userHeadToHeadVsGlobalOne: userVsGlobalOne,
      };

      const prompt =
        (lang === 'hi'
          ? 'Write 4 concise analytical bullet points in clean Hinglish/Hindi (Devanagari) summarizing the VERIFIED JSON stats below. '
          : 'Write 4 concise, high-signal analytical bullet points in English summarizing the VERIFIED JSON stats below. ') +
        'STRICT RULE: Use ONLY exact numbers and entity names from the JSON. NEVER invent any number or user. Separate each bullet by a newline without markdown prefixes.\n\n' +
        JSON.stringify(factsPayload);

      const startedAt = Date.now();
      let generatedText = '';

      // Prefer @google/genai Interactions API (`gemini-helium`) per Gemini SDK spec, with graceful fallback
      try {
        const interactionsApi = (ai as unknown as {
          interactions?: {
            create: (args: {
              model: string;
              store?: boolean;
              input: string;
            }) => Promise<{ outputs?: Array<{ type?: string; text?: string }> }>;
          };
        }).interactions;

        if (interactionsApi && typeof interactionsApi.create === 'function') {
          const inter = await interactionsApi.create({
            model: 'gemini-helium',
            store: false,
            input: prompt,
          });
          const textOut = inter.outputs?.find((o) => o.type === 'text' && o.text)?.text?.trim();
          if (textOut) {
            generatedText = textOut;
            modelUsed = 'gemini-helium';
            await recordAiUsageLog({
              model: 'gemini-helium',
              channel: params.actorUid ? 'web_dashboard' : 'telegram',
              feature: 'ai_insights_module2',
              status: 'success',
              latencyMs: Date.now() - startedAt,
              actorUid: params.actorUid ?? null,
              telegramUserId: params.telegramUserId ?? null,
            });
          }
        }
      } catch {
        // Fall back to standard generateContentWithFallback helper below
      }

      if (!generatedText) {
        const { response, model } = await generateContentWithFallback({
          ai,
          contents: prompt,
          channel: params.actorUid ? 'web_dashboard' : 'telegram',
          feature: 'ai_insights_module2',
          actorUid: params.actorUid ?? null,
          telegramUserId: params.telegramUserId ?? null,
        });
        generatedText = (response.text || '').trim();
        modelUsed = model;
      }

      if (generatedText) {
        const parsedBullets = generatedText
          .split('\n')
          .map((line) => line.replace(/^[\s•\-\*\d.)]+/, '').trim())
          .filter((line) => line.length > 10);
        if (parsedBullets.length > 0) {
          finalInsights = parsedBullets.slice(0, 4);
          narrative = finalInsights.join(' ');
          source = 'gemini';
        }
      }
    } catch (err) {
      console.warn('[AIInsightsModule2] Falling back to DB insights:', err instanceof Error ? err.message : err);
    }
  }

  return {
    ok: true,
    generatedAt: new Date().toISOString(),
    language: lang,
    source,
    model: modelUsed,
    quota: {
      allowed: quota.allowed,
      reason: quota.reason,
      usedToday: quota.usedToday,
      dailyLimit: quota.dailyLimit,
    },
    networkPerformance: {
      scoreDate: keys.scoreDate,
      scoreWeek: keys.scoreWeek,
      activeGroups: Number(net.active_groups ?? 0),
      messagesToday: msgsToday,
      messagesYesterday: msgsYesterday,
      messagesThisWeek: msgsWeek,
      dailyVsYesterdayPct,
      dailyVsWeeklySharePct,
    },
    selectedGroup,
    userVsGlobalOne,
    gainingGroups,
    losingGroups,
    mostActiveUsers,
    narrative,
    insights: finalInsights,
  };
}

// ============================================================
// MODULE 6: DAILY DROP ENGINE & HISTORICAL SNAPSHOTS
// ============================================================

export interface DailyDropReportPayload {
  ok: boolean;
  date: string;
  availableDates: string[];
  summary: {
    totalMessages: number;
    activeGroups: number;
    activeMembers: number;
    achievementsUnlocked: number;
    yesterdayMessages: number;
    deltaVsYesterdayPct: number | null;
  };
  biggestMovers: Array<{
    groupId: number;
    title: string;
    username: string | null;
    currentRank: number | null;
    previousRank: number | null;
    rankDelta: number;
    messagesOnDate: number;
    messagesYesterday: number;
    messageDelta: number;
  }>;
  mostActiveGroups: Array<{
    rank: number;
    groupId: number;
    title: string;
    username: string | null;
    messages: number;
    activeParticipants: number;
    score: number;
  }>;
  mostActiveMembers: Array<{
    rank: number;
    telegramUserId: string;
    displayName: string;
    username: string | null;
    messages: number;
    groupTitle: string | null;
  }>;
  newAchievements: Array<{
    id: number;
    title: string;
    description: string;
    badgeTier: string;
    groupTitle: string | null;
    unlockedAt: string;
  }>;
  snapshots: Array<{
    snapshotDate: string;
    scopeKey: string;
    totalMessages: number;
    activeMembers: number;
    topMemberName: string | null;
    topMemberCount: number;
  }>;
}

export async function getOrBuildDailyDropReport(params?: {
  date?: string | null;
  persistSnapshot?: boolean;
}): Promise<DailyDropReportPayload> {
  const pool = createPool();
  const keys = getPeriodKeysUtc();
  const requestedDate =
    params?.date && /^\d{4}-\d{2}-\d{2}$/.test(params.date) ? params.date : keys.scoreDate;

  const reqDateObj = new Date(`${requestedDate}T00:00:00.000Z`);
  const prevDate = new Date(reqDateObj.getTime() - 86_400_000).toISOString().slice(0, 10);

  const [
    datesRes,
    dailyGroupsRes,
    yesterdayTotalRes,
    moversRes,
    topMembersRes,
    achRes,
    snapHistoryRes,
  ] = await Promise.all([
    pool.query<{ d: string }>(
      `SELECT DISTINCT d FROM (
         SELECT score_date AS d FROM daily_scores
         UNION
         SELECT snapshot_date AS d FROM daily_drop_snapshots
       ) sub
       ORDER BY d DESC
       LIMIT 30`
    ),
    pool.query<{
      group_id: number;
      title: string;
      username: string | null;
      message_count: number;
      active_participants: number;
      total_score: number;
    }>(
      `SELECT ds.group_id, g.title, g.username, ds.message_count::int, ds.active_participants::int, ds.total_score::float
       FROM daily_scores ds
       INNER JOIN groups g ON g.id = ds.group_id
       WHERE ds.score_date = $1 AND g.is_active = TRUE
       ORDER BY ds.message_count DESC, ds.total_score DESC
       LIMIT 10`,
      [requestedDate]
    ),
    pool.query<{ total_msgs: number }>(
      `SELECT COALESCE(SUM(message_count), 0)::int AS total_msgs FROM daily_scores WHERE score_date = $1`,
      [prevDate]
    ),
    pool.query<{
      group_id: number;
      title: string;
      username: string | null;
      all_time_rank: number | null;
      previous_all_time_rank: number | null;
      msgs_date: number;
      msgs_prev: number;
    }>(
      `SELECT
         g.id AS group_id,
         g.title,
         g.username,
         g.all_time_rank,
         g.previous_all_time_rank,
         COALESCE(d1.message_count, 0)::int AS msgs_date,
         COALESCE(d0.message_count, 0)::int AS msgs_prev
       FROM groups g
       LEFT JOIN daily_scores d1 ON d1.group_id = g.id AND d1.score_date = $1
       LEFT JOIN daily_scores d0 ON d0.group_id = g.id AND d0.score_date = $2
       WHERE g.is_active = TRUE
       ORDER BY
         (COALESCE(g.previous_all_time_rank, g.all_time_rank, 0) - COALESCE(g.all_time_rank, 0)) DESC,
         (COALESCE(d1.message_count, 0) - COALESCE(d0.message_count, 0)) DESC,
         COALESCE(d1.message_count, 0) DESC
       LIMIT 8`,
      [requestedDate, prevDate]
    ),
    // Active members on that UTC day from retained_messages if present, fallback to top active stats
    pool.query<{
      telegram_user_id: string;
      display_name: string;
      username: string | null;
      msgs: number;
      group_title: string | null;
    }>(
      `SELECT
         rm.sender_telegram_id AS telegram_user_id,
         COALESCE(NULLIF(MAX(rm.sender_name), ''), NULLIF(MAX(rm.sender_username), ''), 'Member') AS display_name,
         NULLIF(MAX(rm.sender_username), '') AS username,
         COUNT(*)::int AS msgs,
         MAX(g.title) AS group_title
       FROM retained_messages rm
       LEFT JOIN groups g ON g.telegram_chat_id = rm.telegram_chat_id
       WHERE TO_CHAR(rm.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') = $1
         AND rm.is_deleted = FALSE
         AND rm.sender_telegram_id IS NOT NULL
       GROUP BY rm.sender_telegram_id
       ORDER BY msgs DESC
       LIMIT 10`,
      [requestedDate]
    ),
    pool.query<{
      id: number;
      title: string;
      description: string;
      badge_tier: string;
      group_title: string | null;
      unlocked_at: string;
    }>(
      `SELECT a.id, a.title, a.description, COALESCE(a.tier, 'gold') AS badge_tier, g.title AS group_title, a.unlocked_at
       FROM achievements a
       LEFT JOIN groups g ON g.id = a.group_id
       WHERE TO_CHAR(a.unlocked_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') = $1
       ORDER BY a.unlocked_at DESC
       LIMIT 10`,
      [requestedDate]
    ),
    pool.query<{
      snapshot_date: string;
      scope_key: string;
      total_messages: number;
      active_members: number;
      top_member_name: string | null;
      top_member_count: number;
    }>(
      `SELECT snapshot_date, scope_key, total_messages, active_members, top_member_name, top_member_count
       FROM daily_drop_snapshots
       ORDER BY snapshot_date DESC, id DESC
       LIMIT 20`
    ),
  ]);

  let mostActiveMembers = topMembersRes.rows.map((m, idx) => ({
    rank: idx + 1,
    telegramUserId: m.telegram_user_id,
    displayName: m.display_name,
    username: m.username,
    messages: Number(m.msgs),
    groupTitle: m.group_title,
  }));

  // If no retained messages were logged on that exact date, try activity_events or snapshot row without inventing
  let activeMembersCount = mostActiveMembers.length;
  const totalMessagesOnDate = dailyGroupsRes.rows.reduce((s, r) => s + Number(r.message_count ?? 0), 0);
  const sumParticipants = dailyGroupsRes.rows.reduce((s, r) => s + Number(r.active_participants ?? 0), 0);
  activeMembersCount = Math.max(activeMembersCount, sumParticipants);

  // If looking at a past historical snapshot and retained_messages is empty, hydrate from daily_drop_snapshots
  const existingGlobalSnap = snapHistoryRes.rows.find(
    (s) => s.snapshot_date === requestedDate && s.scope_key === 'global'
  );
  if (mostActiveMembers.length === 0 && existingGlobalSnap?.top_member_name) {
    mostActiveMembers = [
      {
        rank: 1,
        telegramUserId: 'snapshot',
        displayName: existingGlobalSnap.top_member_name,
        username: null,
        messages: Number(existingGlobalSnap.top_member_count ?? 0),
        groupTitle: 'Snapshot Leader',
      },
    ];
  }

  // Also grab recent achievements if none occurred on exact date so section stays helpful while labeled accurately
  let achRows = achRes.rows;
  if (achRows.length === 0) {
    const recentAch = await pool.query<{
      id: number;
      title: string;
      description: string;
      badge_tier: string;
      group_title: string | null;
      unlocked_at: string;
    }>(
      `SELECT a.id, a.title, a.description, COALESCE(a.tier, 'gold') AS badge_tier, g.title AS group_title, a.unlocked_at
       FROM achievements a
       LEFT JOIN groups g ON g.id = a.group_id
       ORDER BY a.unlocked_at DESC
       LIMIT 6`
    );
    achRows = recentAch.rows;
  }

  const yesterdayMessages = Number(yesterdayTotalRes.rows[0]?.total_msgs ?? 0);
  const effectiveMessages = Math.max(totalMessagesOnDate, Number(existingGlobalSnap?.total_messages ?? 0));
  const effectiveMembers = Math.max(activeMembersCount, Number(existingGlobalSnap?.active_members ?? 0));

  if ((params?.persistSnapshot || requestedDate === keys.scoreDate) && (effectiveMessages > 0 || dailyGroupsRes.rows.length > 0)) {
    await pool
      .query(
        `INSERT INTO daily_drop_snapshots
           (snapshot_date, scope_key, group_id, total_messages, active_members, top_member_name, top_member_count, updated_at)
         VALUES ($1, 'global', NULL, $2, $3, $4, $5, NOW())
         ON CONFLICT (snapshot_date, scope_key) DO UPDATE SET
           total_messages = GREATEST(daily_drop_snapshots.total_messages, EXCLUDED.total_messages),
           active_members = GREATEST(daily_drop_snapshots.active_members, EXCLUDED.active_members),
           top_member_name = COALESCE(EXCLUDED.top_member_name, daily_drop_snapshots.top_member_name),
           top_member_count = GREATEST(daily_drop_snapshots.top_member_count, EXCLUDED.top_member_count),
           updated_at = NOW()`,
        [
          requestedDate,
          effectiveMessages,
          effectiveMembers,
          mostActiveMembers[0]?.displayName ?? null,
          mostActiveMembers[0]?.messages ?? 0,
        ]
      )
      .catch(() => {});
  }

  const availableDates = Array.from(
    new Set([keys.scoreDate, ...datesRes.rows.map((r) => r.d)])
  ).sort((a, b) => b.localeCompare(a));

  return {
    ok: true,
    date: requestedDate,
    availableDates,
    summary: {
      totalMessages: effectiveMessages,
      activeGroups: dailyGroupsRes.rows.length,
      activeMembers: effectiveMembers,
      achievementsUnlocked: achRes.rows.length,
      yesterdayMessages,
      deltaVsYesterdayPct:
        yesterdayMessages > 0
          ? Math.round(((effectiveMessages - yesterdayMessages) / yesterdayMessages) * 100)
          : null,
    },
    biggestMovers: moversRes.rows.map((m) => {
      const curRank = m.all_time_rank ? Number(m.all_time_rank) : null;
      const prevRank = m.previous_all_time_rank ? Number(m.previous_all_time_rank) : null;
      return {
        groupId: Number(m.group_id),
        title: m.title,
        username: m.username,
        currentRank: curRank,
        previousRank: prevRank,
        rankDelta: curRank && prevRank ? prevRank - curRank : 0,
        messagesOnDate: Number(m.msgs_date),
        messagesYesterday: Number(m.msgs_prev),
        messageDelta: Number(m.msgs_date) - Number(m.msgs_prev),
      };
    }),
    mostActiveGroups: dailyGroupsRes.rows.map((g, idx) => ({
      rank: idx + 1,
      groupId: Number(g.group_id),
      title: g.title,
      username: g.username,
      messages: Number(g.message_count),
      activeParticipants: Number(g.active_participants),
      score: Number(g.total_score),
    })),
    mostActiveMembers,
    newAchievements: achRows.map((a) => ({
      id: Number(a.id),
      title: a.title,
      description: a.description,
      badgeTier: a.badge_tier,
      groupTitle: a.group_title,
      unlockedAt: new Date(a.unlocked_at).toISOString(),
    })),
    snapshots: snapHistoryRes.rows.map((s) => ({
      snapshotDate: s.snapshot_date,
      scopeKey: s.scope_key,
      totalMessages: Number(s.total_messages),
      activeMembers: Number(s.active_members),
      topMemberName: s.top_member_name,
      topMemberCount: Number(s.top_member_count),
    })),
  };
}

// ============================================================
// MODULE 7: WRAPPED 2026 PAYLOAD BUILDER (GROUP & PERSONAL)
// ============================================================

export interface Wrapped2026GroupData {
  mode: 'group';
  year: number;
  groupId: number;
  groupTitle: string;
  username: string | null;
  rankLabel: string;
  totalMessages: number;
  activeMembers: number;
  totalMembers: number;
  growthLabel: string;
  peakDayLabel: string;
  topContributors: Array<{ name: string; messages: number }>;
  monthlyBars: Array<{ label: string; count: number }>;
  popularGames: string[];
  achievements: string[];
  dataNote: string;
}

export interface Wrapped2026UserData {
  mode: 'user';
  year: number;
  telegramUserId: string;
  displayName: string;
  username: string | null;
  globalRank: number;
  totalRankedUsers: number;
  rankLabel: string;
  level: number;
  xp: number;
  coins: number;
  streakDays: number;
  bestStreak: number;
  totalMessages: number;
  gamesPlayed: number;
  gamesWon: number;
  topGroups: Array<{ title: string; messages: number }>;
  achievements: string[];
  dataNote: string;
}

export async function buildWrapped2026Data(params: {
  mode: 'group' | 'user';
  groupId?: number | null;
  telegramUserId?: string | null;
}): Promise<Wrapped2026GroupData | Wrapped2026UserData | null> {
  const pool = createPool();
  const year = 2026;

  if (params.mode === 'user' && params.telegramUserId) {
    const tgId = params.telegramUserId.trim();
    const [profileRes, totalUsersRes, topGroupsRes, unlockedAchRes] = await Promise.all([
      pool.query<{
        telegram_user_id: string;
        first_name: string | null;
        last_name: string | null;
        username: string | null;
        xp: number;
        level: number;
        coins: number;
        streak_days: number;
        best_streak: number;
        games_played: number;
        games_won: number;
        total_msgs: number;
        pos: number;
      }>(
        `WITH agg AS (
           SELECT
             tp.telegram_user_id, tp.first_name, tp.last_name, tp.username,
             tp.xp, tp.level, tp.coins, tp.streak_days, tp.best_streak,
             COALESCE(SUM(gus.games_played), 0)::int AS games_played,
             COALESCE(SUM(gus.games_won), 0)::int AS games_won,
             COALESCE(SUM(gus.messages_count), 0)::int AS total_msgs
           FROM tg_user_profiles tp
           LEFT JOIN group_user_stats gus ON gus.telegram_user_id = tp.telegram_user_id
           GROUP BY tp.telegram_user_id, tp.first_name, tp.last_name, tp.username, tp.xp, tp.level, tp.coins, tp.streak_days, tp.best_streak
         ),
         ranked AS (
           SELECT *, ROW_NUMBER() OVER (ORDER BY xp DESC, total_msgs DESC)::int AS pos FROM agg
         )
         SELECT * FROM ranked WHERE telegram_user_id = $1 LIMIT 1`,
        [tgId]
      ),
      pool.query<{ cnt: number }>(`SELECT COUNT(*)::int AS cnt FROM tg_user_profiles`),
      pool.query<{ title: string; msgs: number }>(
        `SELECT g.title, COALESCE(gus.messages_count, 0)::int AS msgs
         FROM group_user_stats gus
         INNER JOIN groups g ON g.id = gus.group_id
         WHERE gus.telegram_user_id = $1
         ORDER BY msgs DESC
         LIMIT 5`,
        [tgId]
      ),
      pool.query<{ gift_name: string }>(
        `SELECT gift_name FROM user_gifts WHERE telegram_user_id = $1 ORDER BY awarded_at DESC LIMIT 4`,
        [tgId]
      ).catch(() => ({ rows: [] })),
    ]);

    const u = profileRes.rows[0];
    if (!u) return null;

    const totalRankedUsers = Math.max(1, Number(totalUsersRes.rows[0]?.cnt ?? 1));
    const displayName =
      [u.first_name, u.last_name].filter(Boolean).join(' ').trim() ||
      (u.username ? `@${u.username}` : `User ${u.telegram_user_id}`);
    const totalMessages = Number(u.total_msgs ?? 0);
    const bestStreak = Math.max(Number(u.best_streak ?? 0), Number(u.streak_days ?? 0));

    const derivedAchievements: string[] = unlockedAchRes.rows.map((r) => r.gift_name);
    if (totalMessages >= 100) derivedAchievements.push('100+ Messages Contributor');
    if (bestStreak >= 7) derivedAchievements.push('7-Day Flame');
    if (Number(u.games_won ?? 0) >= 1) derivedAchievements.push('Arena Winner');
    if (Number(u.xp ?? 0) >= 1000) derivedAchievements.push('XP Veteran');

    return {
      mode: 'user',
      year,
      telegramUserId: u.telegram_user_id,
      displayName,
      username: u.username,
      globalRank: Number(u.pos),
      totalRankedUsers,
      rankLabel: `#${u.pos} / ${totalRankedUsers}`,
      level: Number(u.level ?? 1),
      xp: Number(u.xp ?? 0),
      coins: Number(u.coins ?? 0),
      streakDays: Number(u.streak_days ?? 0),
      bestStreak,
      totalMessages,
      gamesPlayed: Number(u.games_played ?? 0),
      gamesWon: Number(u.games_won ?? 0),
      topGroups: topGroupsRes.rows.map((g) => ({
        title: g.title,
        messages: Number(g.msgs),
      })),
      achievements: Array.from(new Set(derivedAchievements)).slice(0, 4),
      dataNote: `Verified PostgreSQL telemetry across ${topGroupsRes.rows.length} group(s).`,
    };
  }

  // Group Wrapped 2026
  let targetGroup: typeof groups.$inferSelect | null = null;
  if (params.groupId) {
    const [g] = await db.select().from(groups).where(eq(groups.id, params.groupId)).limit(1);
    targetGroup = g || null;
  } else {
    const [top] = await db
      .select()
      .from(groups)
      .where(eq(groups.isActive, true))
      .orderBy(desc(groups.allTimeScore))
      .limit(1);
    targetGroup = top || null;
  }
  if (!targetGroup) return null;

  const [memberAgg, topContribs, monthlyRows, gameRows, achRows, peakDayRows, rankPosRes] =
    await Promise.all([
      pool.query<{ total_msgs: number; active_members: number }>(
        `SELECT COALESCE(SUM(messages_count), 0)::int AS total_msgs,
                COUNT(*) FILTER (WHERE messages_count > 0)::int AS active_members
         FROM group_user_stats WHERE group_id = $1`,
        [targetGroup.id]
      ),
      db
        .select()
        .from(groupUserStats)
        .where(eq(groupUserStats.groupId, targetGroup.id))
        .orderBy(desc(groupUserStats.messagesCount))
        .limit(5),
      db
        .select({ scoreMonth: monthlyScores.scoreMonth, messageCount: monthlyScores.messageCount })
        .from(monthlyScores)
        .where(eq(monthlyScores.groupId, targetGroup.id))
        .orderBy(desc(monthlyScores.scoreMonth))
        .limit(6),
      pool
        .query<{ game_type: string; plays: number }>(
          `SELECT game_type, COUNT(*)::int AS plays FROM tg_playable_games WHERE chat_id = $1 GROUP BY game_type ORDER BY plays DESC LIMIT 3`,
          [targetGroup.telegramChatId]
        )
        .catch(() => ({ rows: [] })),
      db
        .select({ title: achievements.title })
        .from(achievements)
        .where(eq(achievements.groupId, targetGroup.id))
        .orderBy(desc(achievements.unlockedAt))
        .limit(3),
      db
        .select({ scoreDate: dailyScores.scoreDate, messageCount: dailyScores.messageCount })
        .from(dailyScores)
        .where(eq(dailyScores.groupId, targetGroup.id))
        .orderBy(desc(dailyScores.messageCount))
        .limit(1),
      pool.query<{ pos: number }>(
        `SELECT pos FROM (
           SELECT id, ROW_NUMBER() OVER (ORDER BY all_time_score DESC, member_count DESC, id ASC)::int AS pos
           FROM groups WHERE is_active = TRUE
         ) r WHERE id = $1`,
        [targetGroup.id]
      ),
    ]);

  const totalMessages = Math.max(
    Number(memberAgg.rows[0]?.total_msgs ?? 0),
    Number(targetGroup.totalVerifiedEvents ?? 0)
  );
  const activeMembers = Number(memberAgg.rows[0]?.active_members ?? 0);
  const sortedMonths = [...monthlyRows].reverse().map((m) => ({
    label: `${m.scoreMonth.slice(-2)}/${m.scoreMonth.slice(2, 4)}`,
    count: Number(m.messageCount || 0),
  }));

  let growthLabel = 'Baseline Period';
  if (sortedMonths.length >= 2) {
    const prev = sortedMonths[sortedMonths.length - 2].count;
    const curr = sortedMonths[sortedMonths.length - 1].count;
    if (prev > 0) {
      const pct = Math.round(((curr - prev) / prev) * 100);
      growthLabel = `${pct >= 0 ? '+' : ''}${pct}% MoM`;
    } else if (curr > 0) {
      growthLabel = `+${curr} msgs`;
    }
  }

  const pos = rankPosRes.rows[0]?.pos ?? targetGroup.allTimeRank ?? null;

  return {
    mode: 'group',
    year,
    groupId: targetGroup.id,
    groupTitle: targetGroup.title,
    username: targetGroup.username,
    rankLabel: pos ? `#${pos}` : 'Unranked',
    totalMessages,
    activeMembers,
    totalMembers: targetGroup.memberCount,
    growthLabel,
    peakDayLabel: peakDayRows[0]
      ? `${peakDayRows[0].scoreDate} (${peakDayRows[0].messageCount} msgs)`
      : 'No daily peak yet',
    topContributors: topContribs.map((c) => ({
      name: c.firstName || c.username || `User ${c.telegramUserId}`,
      messages: c.messagesCount,
    })),
    monthlyBars: sortedMonths,
    popularGames: gameRows.rows.map((g) => `${g.game_type.toUpperCase()} (${g.plays})`),
    achievements: achRows.map((a) => a.title),
    dataNote:
      sortedMonths.length > 0
        ? `Based on ${sortedMonths.length} recorded monthly snapshot(s) in PostgreSQL.`
        : 'Showing live verified cumulative PostgreSQL telemetry.',
  };
}

export async function renderWrapped2026PngBuffer(
  data: Wrapped2026GroupData | Wrapped2026UserData
): Promise<Buffer> {
  if (data.mode === 'user') {
    return renderPersonalWrappedStoryPng({
      year: data.year,
      displayName: data.displayName,
      username: data.username,
      rankLabel: data.rankLabel,
      level: data.level,
      xp: data.xp,
      coins: data.coins,
      streakDays: data.streakDays,
      bestStreak: data.bestStreak,
      totalMessages: data.totalMessages,
      gamesWon: data.gamesWon,
      topGroups: data.topGroups,
      achievements: data.achievements,
      dataNote: data.dataNote,
    });
  }
  return renderWrappedStoryPng({
    year: data.year,
    groupTitle: data.groupTitle,
    rankLabel: data.rankLabel,
    totalMessages: data.totalMessages,
    activeMembers: data.activeMembers,
    totalMembers: data.totalMembers,
    growthLabel: data.growthLabel,
    topContributors: data.topContributors,
    monthlyBars: data.monthlyBars,
    popularGames: data.popularGames,
    peakDayLabel: data.peakDayLabel,
    achievements: data.achievements,
    dataNote: data.dataNote,
  });
}

// ============================================================
// TELEGRAM BOT ECOSYSTEM COMMANDS (/lang, /guide, /dailydrop, /mywrapped, /myanalysis)
// ============================================================

export const ECOSYSTEM_PRO_COMMAND_NAMES = new Set<string>([
  'lang',
  'guide',
  'dailydrop',
  'mywrapped',
  'myanalysis',
]);

function buildGuideHtml(lang: SupportedLang, userName: string): string {
  const safeName = escapeHtml(userName);
  if (lang === 'hi') {
    return (
      `🌸 <b>KRISH GROUP RANKING PRO — शुरुआत गाइड (हिंदी)</b>\n` +
      `नमस्ते <b>${safeName}</b>! यहाँ बोट और वेब डैशबोर्ड की मुख्य सुविधाएँ हैं:\n\n` +
      `🏆 <b>1. ग्लोबल और ग्रुप रैंकिंग</b>\n` +
      `• <code>/rankings</code> — आज, साप्ताहिक और ऑल-टाइम लीडरबोर्ड\n` +
      `• <code>/today</code> या <code>/dailydrop</code> — आज की गतिविधि और टॉप मूवर्स\n\n` +
      `🏟️ <b>2. KRISH Arena और मिशन्स</b>\n` +
      `• <code>/arena</code>, <code>/missions</code>, <code>/dailymission</code>, <code>/weeklychest</code>\n` +
      `• <code>/trophies</code>, <code>/rivals</code>, <code>/streakfreeze</code>, <code>/xpvault</code>\n\n` +
      `🧠 <b>3. AI इनसाइट्स और Wrapped 2026</b>\n` +
      `• <code>/aiinsights</code> — ग्रुप और रैंकिंग का AI विश्लेषण\n` +
      `• <code>/myanalysis</code> — आपका रैंक बनाम ग्लोबल #1 तुलना\n` +
      `• <code>/wrapped</code> या <code>/mywrapped</code> — 1080x1920 Wrapped 2026 कार्ड\n\n` +
      `🌐 भाषा बदलने के लिए: <code>/lang en</code> या <code>/lang hi</code>`
    );
  }
  return (
    `🌸 <b>KRISH GROUP RANKING PRO — BEGINNER GUIDE</b>\n` +
    `Welcome <b>${safeName}</b>! Everything runs through live PostgreSQL telemetry:\n\n` +
    `🏆 <b>1. Global &amp; Group Leaderboards</b>\n` +
    `• <code>/rankings</code> — Today, Weekly, Monthly &amp; All-Time leaderboards\n` +
    `• <code>/dailydrop</code> or <code>/today</code> — Daily movers, top groups &amp; snapshots\n\n` +
    `🏟️ <b>2. KRISH Arena &amp; Rewards</b>\n` +
    `• <code>/arena</code>, <code>/missions</code>, <code>/dailymission</code>, <code>/weeklychest</code>\n` +
    `• <code>/trophies</code>, <code>/rivals</code>, <code>/streakfreeze</code>, <code>/xpvault</code>\n\n` +
    `🧠 <b>3. AI Insights &amp; Wrapped 2026</b>\n` +
    `• <code>/aiinsights</code> — Verified DB + Gemini group &amp; velocity briefing\n` +
    `• <code>/myanalysis</code> — Personal ranking comparison vs Global #1\n` +
    `• <code>/wrapped</code> or <code>/mywrapped</code> — Shareable 1080x1920 PNG story card\n\n` +
    `🎛️ <b>4. Group Studio &amp; Profile</b>\n` +
    `• <code>/groupstudio</code>, <code>/autogoals</code>, <code>/userinfo</code>, <code>/userrank</code>\n` +
    `🌐 Switch language anytime: <code>/lang hi</code> or <code>/lang en</code>`
  );
}

export async function handleEcosystemBotCommand(params: {
  command: string;
  args: string[];
  rawArgsText: string;
  message: TelegramMessage;
  ensureGroupRegistered: (chat: TelegramMessage['chat']) => Promise<typeof groups.$inferSelect | null>;
}): Promise<{ handled: boolean; failed: boolean; reason: string; command: string; replyMessageId?: number }> {
  const { command, args, message } = params;
  const chatId = message.chat.id;
  const from = message.from;
  const userIdStr = from ? String(from.id) : '0';
  const userName = from
    ? [from.first_name, from.last_name].filter(Boolean).join(' ').trim() || from.username || `User ${from.id}`
    : 'Member';
  const isGroup = message.chat.type === 'group' || message.chat.type === 'supergroup';
  const controls = await getEcosystemControls();

  const reply = async (
    text: string,
    replyMarkup?: { inline_keyboard: Array<Array<{ text: string; callback_data?: string; url?: string }>> }
  ) => {
    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId: message.message_id,
      parseMode: 'HTML',
      text,
      replyMarkup,
    });
    return {
      handled: true,
      failed: !sent.ok,
      reason: `ecosystem:${command}`,
      command,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  };

  if (command === 'lang') {
    const arg = (args[0] || '').toLowerCase().trim();
    if (arg === 'en' || arg === 'english') {
      await setUserLanguage(userIdStr, 'en');
      return reply('✅ Preferred bot language saved as <b>English</b>.\nTry <code>/guide</code> to see your interactive quick-start guide.');
    }
    if (arg === 'hi' || arg === 'hindi' || arg === 'हिंदी') {
      await setUserLanguage(userIdStr, 'hi');
      return reply('✅ आपकी भाषा <b>हिंदी (Hindi)</b> सेट हो गई है।\nशुरुआत गाइड के लिए <code>/guide</code> भेजें।');
    }
    const current = await getUserLanguage(userIdStr);
    return reply(
      `🌐 <b>LANGUAGE PREFERENCE / भाषा चुनें</b>\n\n` +
        `Current / वर्तमान: <b>${current === 'hi' ? 'हिंदी (Hindi)' : 'English'}</b>\n` +
        `Use buttons below or send <code>/lang en</code> / <code>/lang hi</code>.`,
      {
        inline_keyboard: [
          [
            { text: current === 'en' ? '✓ English' : '🇬🇧 English', callback_data: 'eco:lang:en' },
            { text: current === 'hi' ? '✓ हिंदी (Hindi)' : '🇮🇳 हिंदी (Hindi)', callback_data: 'eco:lang:hi' },
          ],
          [{ text: '📘 Open Guide', callback_data: 'eco:guide' }],
        ],
      }
    );
  }

  if (command === 'guide') {
    const lang = await getUserLanguage(userIdStr);
    return reply(buildGuideHtml(lang, userName), {
      inline_keyboard: [
        [
          { text: lang === 'hi' ? '🇬🇧 Switch to English' : '🇮🇳 हिंदी में पढ़ें', callback_data: `eco:lang:${lang === 'hi' ? 'en' : 'hi'}` },
          { text: '📅 Daily Drop', callback_data: 'eco:dailydrop' },
        ],
        [
          { text: '🏟️ KRISH Arena', callback_data: 'aa:missions' },
          { text: '🧠 My Analysis', callback_data: 'eco:myanalysis' },
        ],
      ],
    });
  }

  if (command === 'dailydrop') {
    if (!controls.features.dailyDrop) {
      return reply('⏸️ Daily Drop is currently paused by platform administrators.');
    }
    const dateArg = args[0] && /^\d{4}-\d{2}-\d{2}$/.test(args[0]) ? args[0] : undefined;
    const drop = await getOrBuildDailyDropReport({ date: dateArg, persistSnapshot: !dateArg });
    const lang = await getUserLanguage(userIdStr);

    const moversLines =
      drop.biggestMovers.slice(0, 5).map((m, i) => {
        const deltaStr = m.rankDelta > 0 ? `▲${m.rankDelta}` : m.rankDelta < 0 ? `▼${Math.abs(m.rankDelta)}` : '•';
        const msgDiffStr = m.messageDelta >= 0 ? `+${m.messageDelta}` : `${m.messageDelta}`;
        return `${i + 1}. <b>${escapeHtml(m.title)}</b> (${deltaStr}) — <b>${m.messagesOnDate.toLocaleString('en-US')}</b> msgs (${msgDiffStr})`;
      });

    const memberLines = drop.mostActiveMembers
      .slice(0, 5)
      .map((m) => `<b>#${m.rank}</b> ${escapeHtml(m.displayName)} — <b>${m.messages}</b> msgs`);

    const caption =
      (lang === 'hi'
        ? `📦 <b>KRISH दैनिक ड्रॉप — ${drop.date}</b>\n\n`
        : `📦 <b>KRISH DAILY DROP — ${drop.date}</b>\n\n`) +
      `💬 Messages: <b>${drop.summary.totalMessages.toLocaleString('en-US')}</b>` +
      (drop.summary.deltaVsYesterdayPct !== null
        ? ` (${drop.summary.deltaVsYesterdayPct >= 0 ? '+' : ''}${drop.summary.deltaVsYesterdayPct}% vs yesterday)`
        : '') +
      `\n🏠 Active Groups: <b>${drop.summary.activeGroups}</b> • 👥 Members: <b>${drop.summary.activeMembers}</b>\n` +
      `🏅 New Achievements: <b>${drop.summary.achievementsUnlocked}</b>\n\n` +
      `<b>📈 Biggest Movers:</b>\n${moversLines.join('\n') || 'No group movement logged yet.'}\n\n` +
      `<b>🔥 Top Members:</b>\n${memberLines.join('\n') || 'No member activity recorded for this date.'}`;

    const delivery = await sendPhotoWithTextFallback({
      chatId,
      replyToMessageId: message.message_id,
      filename: `daily_drop_${drop.date}.png`,
      caption,
      fallbackText: caption,
      renderPng: () =>
        renderTodayReportPng({
          dateLabel: drop.date,
          scopeTitle: 'KRISH Daily Drop Report',
          totalMessagesToday: drop.summary.totalMessages,
          activeMembersToday: drop.summary.activeMembers,
          deltaLabel:
            drop.summary.deltaVsYesterdayPct !== null
              ? `${drop.summary.deltaVsYesterdayPct >= 0 ? '+' : ''}${drop.summary.deltaVsYesterdayPct}% vs Yest`
              : `${drop.summary.activeGroups} Groups`,
          topLeaders: drop.mostActiveGroups.slice(0, 6).map((g) => ({
            rank: g.rank,
            name: g.title,
            count: g.messages,
          })),
        }),
    });

    return {
      handled: true,
      failed: !delivery.ok,
      reason: delivery.usedPhoto ? 'dailydrop_photo_sent' : 'dailydrop_text_sent',
      command,
      replyMessageId: delivery.messageId,
    };
  }

  if (command === 'mywrapped') {
    if (!controls.features.wrapped2026) {
      return reply('⏸️ Wrapped 2026 is currently paused by platform administrators.');
    }
    const targetId =
      args[0] && /^\d{4,20}$/.test(args[0])
        ? args[0]
        : message.reply_to_message?.from?.id
          ? String(message.reply_to_message.from.id)
          : userIdStr;

    const wrapped = await buildWrapped2026Data({ mode: 'user', telegramUserId: targetId });
    if (!wrapped || wrapped.mode !== 'user') {
      return reply(
        '🎁 <b>PERSONAL WRAPPED 2026</b>\n\nSend a few messages in any tracked group first so we can build your verified 2026 Wrapped card!'
      );
    }

    const caption =
      `🎁 <b>PERSONAL WRAPPED ${wrapped.year} — ${escapeHtml(wrapped.displayName)}</b>\n\n` +
      `🏆 Global Rank: <b>${escapeHtml(wrapped.rankLabel)}</b>\n` +
      `⭐ Level <b>${wrapped.level}</b> • ⚡ <b>${wrapped.xp.toLocaleString('en-US')} XP</b> • 💰 <b>${wrapped.coins.toLocaleString('en-US')} Coins</b>\n` +
      `💬 Verified Messages: <b>${wrapped.totalMessages.toLocaleString('en-US')}</b>\n` +
      `🔥 Streak: <b>${wrapped.streakDays}d</b> (Best: ${wrapped.bestStreak}d) • 🎮 Wins: <b>${wrapped.gamesWon}</b>\n` +
      `<i>${escapeHtml(wrapped.dataNote)}</i>`;

    const delivery = await sendPhotoWithTextFallback({
      chatId,
      replyToMessageId: message.message_id,
      filename: `mywrapped_2026_${wrapped.telegramUserId}.png`,
      caption,
      fallbackText: caption,
      renderPng: () => renderWrapped2026PngBuffer(wrapped),
    });

    return {
      handled: true,
      failed: !delivery.ok,
      reason: delivery.usedPhoto ? 'mywrapped_photo_sent' : 'mywrapped_text_sent',
      command,
      replyMessageId: delivery.messageId,
    };
  }

  if (command === 'myanalysis') {
    if (!controls.features.aiInsights) {
      return reply('⏸️ AI Insights are currently paused by platform administrators.');
    }
    const lang = await getUserLanguage(userIdStr);
    const group = isGroup ? await params.ensureGroupRegistered(message.chat) : null;
    const report = await buildVerifiedAiInsightsReport({
      groupId: group?.id ?? null,
      telegramUserId: userIdStr,
      generateNarrative: true,
      lang,
    });

    const h2h = report.userVsGlobalOne;
    const h2hLine =
      h2h && h2h.globalNumberOne
        ? `\n\n⚔️ <b>Head-to-Head vs Global #1 (${escapeHtml(h2h.globalNumberOne.displayName)}):</b>\n` +
          `• Your Rank: <b>#${h2h.user.globalRank}</b> (${h2h.user.xp.toLocaleString('en-US')} XP, ${h2h.user.totalMessages.toLocaleString('en-US')} msgs)\n` +
          `• Global #1: <b>#1</b> (${h2h.globalNumberOne.xp.toLocaleString('en-US')} XP, ${h2h.globalNumberOne.totalMessages.toLocaleString('en-US')} msgs)\n` +
          `• Gap to Close: <b>${h2h.xpGapToNumberOne.toLocaleString('en-US')} XP</b> • <b>${h2h.messagesGapToNumberOne.toLocaleString('en-US')} msgs</b>`
        : '';

    const caption =
      `🧠 <b>AI PERSONAL &amp; ECOSYSTEM ANALYSIS</b>\n` +
      `📊 Today: <b>${report.networkPerformance.messagesToday.toLocaleString('en-US')}</b> • Week: <b>${report.networkPerformance.messagesThisWeek.toLocaleString('en-US')}</b>` +
      `${h2hLine}\n\n` +
      report.insights.map((b) => `• ${escapeHtml(b)}`).join('\n');

    const delivery = await sendPhotoWithTextFallback({
      chatId,
      replyToMessageId: message.message_id,
      filename: `myanalysis_${userIdStr}.png`,
      caption,
      fallbackText: caption,
      renderPng: () =>
        renderAiInsightsCardPng({
          groupTitle: h2h ? `${h2h.user.displayName} vs Global #1` : 'KRISH Ecosystem Insights',
          modelLabel: report.model || 'Verified DB Engine',
          totalMessages: h2h ? h2h.user.totalMessages : report.networkPerformance.messagesThisWeek,
          activeMembers: report.networkPerformance.activeGroups,
          rankLabel: h2h ? `#${h2h.user.globalRank}` : 'Global',
          headline:
            h2h && h2h.globalNumberOne
              ? `XP Gap to #1: ${h2h.xpGapToNumberOne.toLocaleString('en-US')} XP`
              : `Daily Share: ${report.networkPerformance.dailyVsWeeklySharePct}% of Weekly Activity`,
          bullets: report.insights,
        }),
    });

    return {
      handled: true,
      failed: !delivery.ok,
      reason: delivery.usedPhoto ? 'myanalysis_photo_sent' : 'myanalysis_text_sent',
      command,
      replyMessageId: delivery.messageId,
    };
  }

  return { handled: false, failed: false, reason: 'not_ecosystem_command', command };
}

export async function handleEcosystemCallbackQuery(
  callback: TelegramCallbackQuery
): Promise<{ handled: boolean; failed?: boolean; reason: string }> {
  const data = callback.data || '';
  if (!data.startsWith('eco:')) {
    return { handled: false, reason: 'not_ecosystem_callback' };
  }

  const chat = callback.message?.chat;
  const from = callback.from;
  if (!chat || !from) {
    await answerTelegramCallbackQuery(callback.id, 'Panel unavailable.', true);
    return { handled: true, reason: 'eco_missing_context' };
  }

  const userIdStr = String(from.id);
  const userName =
    [from.first_name, from.last_name].filter(Boolean).join(' ').trim() || from.username || `User ${from.id}`;

  if (data === 'eco:lang:en' || data === 'eco:lang:hi') {
    const lang: SupportedLang = data.endsWith(':hi') ? 'hi' : 'en';
    await setUserLanguage(userIdStr, lang);
    await answerTelegramCallbackQuery(
      callback.id,
      lang === 'hi' ? 'भाषा हिंदी में बदली गई' : 'Language switched to English',
      false
    );
    await sendTelegramMessage({
      chatId: chat.id,
      parseMode: 'HTML',
      text: buildGuideHtml(lang, userName),
    });
    return { handled: true, reason: `eco_lang_${lang}` };
  }

  if (data === 'eco:guide' || data === 'eco:dailydrop' || data === 'eco:myanalysis') {
    const cmd = data.slice(4);
    await answerTelegramCallbackQuery(callback.id, `Loading /${cmd}...`, false);
    const syntheticMsg: TelegramMessage = {
      message_id: callback.message!.message_id,
      chat,
      from,
      date: Math.floor(Date.now() / 1000),
      text: `/${cmd}`,
    };
    await handleEcosystemBotCommand({
      command: cmd,
      args: [],
      rawArgsText: '',
      message: syntheticMsg,
      ensureGroupRegistered: async () => null,
    });
    return { handled: true, reason: `eco_cb:${cmd}` };
  }

  await answerTelegramCallbackQuery(callback.id, 'Unknown option.', true);
  return { handled: true, reason: 'eco_unknown' };
}

export { tgSeasons, achievements, groupUserStats, monthlyScores, dailyScores, groups, tgUserProfiles };
