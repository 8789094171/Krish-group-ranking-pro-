import express from 'express';
import { GoogleGenAI } from '@google/genai';
import { createPool } from '../db/index.ts';
import { BOT_COMMAND_REGISTRY } from './bot-registry.ts';
import { getPeriodKeys } from './ranking.ts';
import { getTrophyTier } from './platform.ts';
import { hashTelegramActorId } from './telegram.ts';
import { generateContentWithFallback, isGeminiApiKeyConfigured } from './ai-telemetry.ts';
import { createRateLimiter } from './platform-routes.ts';
import { optionalAuth, requireAdmin, requireAuth, type AuthRequest } from '../middleware/auth.ts';
import {
  buildFullCommandInventory,
  generateCommandInventoryCsv,
  generateCommandInventoryTxt,
  getCommandInventorySummary,
  getNonEmptyCategories18,
  runAutomatedCommandAudit,
} from './command-inventory-audit.ts';
import {
  buildVerifiedAiInsightsReport,
  buildWrapped2026Data,
  getOrBuildDailyDropReport,
  getUserLanguage,
  renderWrapped2026PngBuffer,
  type SupportedLang,
} from './ecosystem-pro-engine.ts';
import { renderUserInfoCardPng } from './visual-report-cards.ts';
import { writeAuditLog } from '../db/users.ts';

interface CachedValue<T> {
  expiresAt: number;
  data: T;
}

const OVERVIEW_CACHE_TTL_MS = 15_000;
const AI_RECAP_CACHE_TTL_MS = 10 * 60_000;

let overviewCache: CachedValue<Record<string, unknown>> | null = null;
let aiRecapCache: CachedValue<Record<string, unknown>> | null = null;

function sanitizePositiveInt(raw: unknown, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(n)));
}

function buildDisplayName(firstName: string | null | undefined, lastName: string | null | undefined, username: string | null | undefined, telegramUserId: string): string {
  const combined = [firstName || '', lastName || ''].join(' ').trim();
  if (combined) return combined;
  if (username) return `@${username.replace(/^@/, '')}`;
  return `User ${telegramUserId}`;
}

function buildLevelFromXp(xp: number): { level: number; nextLevelXp: number; progressPct: number } {
  const level = Math.max(1, Math.floor(xp / 250) + 1);
  const currentBase = (level - 1) * 250;
  const nextLevelXp = level * 250;
  const progressPct = Math.max(0, Math.min(100, Math.round(((xp - currentBase) / 250) * 100)));
  return { level, nextLevelXp, progressPct };
}

function normalizeBadges(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => {
      if (typeof item === 'string') return item.trim();
      if (item && typeof item === 'object' && 'title' in item) {
        return String((item as Record<string, unknown>).title || '').trim();
      }
      return '';
    })
    .filter(Boolean);
}

/**
 * Shared SQL CTE for unified, privacy-safe non-bot user rankings.
 * Avoids N+1 queries by aggregating group_members, group_user_stats, tg_user_profiles,
 * and telegram_users in a single Postgres execution.
 */
const USER_AGGREGATION_CTE = `
WITH member_agg AS (
  SELECT
    telegram_user_id,
    MAX(NULLIF(BTRIM(username), '')) AS username,
    MAX(NULLIF(BTRIM(first_name), '')) AS first_name,
    MAX(NULLIF(BTRIM(last_name), '')) AS last_name,
    COALESCE(SUM(message_count), 0)::int AS member_messages,
    COALESCE(SUM(CASE WHEN last_seen_at >= (date_trunc('day', NOW() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') THEN GREATEST(1, LEAST(message_count, 50)) ELSE 0 END), 0)::int AS est_today_activity,
    COUNT(DISTINCT group_id)::int AS group_count,
    MAX(last_seen_at) AS last_seen_at,
    BOOL_OR(is_bot) AS any_bot
  FROM group_members
  WHERE is_bot = false
  GROUP BY telegram_user_id
),
primary_group AS (
  SELECT DISTINCT ON (gm.telegram_user_id)
    gm.telegram_user_id,
    gm.group_id AS primary_group_id,
    g.title AS primary_group_title,
    g.username AS primary_group_username
  FROM group_members gm
  INNER JOIN groups g ON g.id = gm.group_id
  WHERE gm.is_bot = false AND g.is_active = true
  ORDER BY gm.telegram_user_id, gm.message_count DESC, gm.last_seen_at DESC
),
stats_agg AS (
  SELECT
    telegram_user_id,
    MAX(NULLIF(BTRIM(username), '')) AS username,
    MAX(NULLIF(BTRIM(first_name), '')) AS first_name,
    MAX(NULLIF(BTRIM(last_name), '')) AS last_name,
    COALESCE(SUM(ranking_points), 0)::int AS ranking_points,
    COALESCE(SUM(game_points), 0)::int AS game_points,
    COALESCE(SUM(games_played), 0)::int AS games_played,
    COALESCE(SUM(games_won), 0)::int AS games_won,
    COALESCE(SUM(messages_count), 0)::int AS stats_messages,
    MAX(last_active_at) AS last_active_at
  FROM group_user_stats
  GROUP BY telegram_user_id
),
all_ids AS (
  SELECT telegram_user_id FROM member_agg
  UNION
  SELECT telegram_user_id FROM stats_agg
  UNION
  SELECT telegram_user_id FROM tg_user_profiles
),
merged AS (
  SELECT
    ids.telegram_user_id,
    COALESCE(NULLIF(BTRIM(tp.username), ''), sa.username, ma.username, NULLIF(BTRIM(tu.username), '')) AS username,
    COALESCE(NULLIF(BTRIM(tp.first_name), ''), sa.first_name, ma.first_name, NULLIF(BTRIM(tu.first_name), ''), 'Member') AS first_name,
    COALESCE(NULLIF(BTRIM(tp.last_name), ''), sa.last_name, ma.last_name, NULLIF(BTRIM(tu.last_name), '')) AS last_name,
    GREATEST(COALESCE(ma.member_messages, 0), COALESCE(sa.stats_messages, 0))::int AS messages,
    COALESCE(ma.est_today_activity, 0)::int AS today_score_hint,
    COALESCE(tp.xp, GREATEST(COALESCE(ma.member_messages, 0), COALESCE(sa.stats_messages, 0)) * 10)::int AS xp,
    GREATEST(COALESCE(tp.level, 1), (COALESCE(tp.xp, GREATEST(COALESCE(ma.member_messages, 0), COALESCE(sa.stats_messages, 0)) * 10) / 250) + 1)::int AS level,
    COALESCE(sa.ranking_points, 0)::int AS stats_ranking_points,
    COALESCE(sa.game_points, 0)::int AS game_points,
    COALESCE(sa.games_played, 0)::int AS games_played,
    COALESCE(sa.games_won, 0)::int AS games_won,
    COALESCE(tp.streak_days, 0)::int AS streak_days,
    COALESCE(tp.best_streak, 0)::int AS best_streak,
    COALESCE(tp.rep_points, 0)::int AS rep_points,
    COALESCE(tp.karma_points, 0)::int AS karma_points,
    COALESCE(tp.badges_json, '[]'::jsonb) AS badges_json,
    COALESCE(tp.is_vip, false) AS is_vip,
    COALESCE(tp.vip_tier, 'Standard') AS vip_tier,
    COALESCE(ma.group_count, 0)::int AS group_count,
    pg.primary_group_id,
    pg.primary_group_title,
    pg.primary_group_username,
    GREATEST(ma.last_seen_at, sa.last_active_at, tp.updated_at, tu.last_interaction_at) AS last_active_at,
    ROUND((
      COALESCE(sa.ranking_points, 0)::numeric * 1.0 +
      GREATEST(COALESCE(ma.member_messages, 0), COALESCE(sa.stats_messages, 0))::numeric * 1.5 +
      COALESCE(tp.xp, 0)::numeric * 0.25 +
      COALESCE(sa.games_won, 0)::numeric * 15.0 +
      COALESCE(tp.streak_days, 0)::numeric * 10.0
    ), 1) AS ranking_score
  FROM all_ids ids
  LEFT JOIN member_agg ma ON ma.telegram_user_id = ids.telegram_user_id
  LEFT JOIN stats_agg sa ON sa.telegram_user_id = ids.telegram_user_id
  LEFT JOIN tg_user_profiles tp ON tp.telegram_user_id = ids.telegram_user_id
  LEFT JOIN telegram_users tu ON tu.telegram_user_id = ids.telegram_user_id
  LEFT JOIN primary_group pg ON pg.telegram_user_id = ids.telegram_user_id
  WHERE COALESCE(ma.any_bot, false) = false
),
ranked AS (
  SELECT
    *,
    ROW_NUMBER() OVER (ORDER BY ranking_score DESC, messages DESC, xp DESC, telegram_user_id ASC)::int AS global_rank
  FROM merged
)
`;

export function registerLiveLeaderboardRoutes(app: express.Express) {
  const pool = createPool();
  const aiRecapLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 20,
    keyPrefix: 'live_ai_recap',
  });

  // ============================================================
  // 1. LIVE PLATFORM OVERVIEW (Hub Statistics + All 8 Sections)
  // ============================================================
  app.get('/api/live/overview', async (req, res) => {
    const force = req.query.refresh === 'true';
    if (!force && overviewCache && overviewCache.expiresAt > Date.now()) {
      res.json(overviewCache.data);
      return;
    }

    try {
      const periods = getPeriodKeys(new Date());

      const [
        statsRes,
        userStatsRes,
        topGroupsRes,
        activeGroupsRes,
        topUsersRes,
        todayGroupsRes,
        todayUsersRes,
        hourlyRes,
        recentEventsRes,
        plansRes,
      ] = await Promise.all([
        pool.query(
          `
          SELECT
            (SELECT COUNT(*)::int FROM groups) AS registered_groups,
            (SELECT COUNT(*)::int FROM groups WHERE is_active = true) AS active_groups,
            (SELECT COALESCE(SUM(member_count), 0)::int FROM groups WHERE is_active = true) AS total_group_members,
            (SELECT COALESCE(SUM(total_verified_events), 0)::int FROM groups) AS total_verified_events,
            (SELECT COALESCE(SUM(message_count), 0)::int FROM daily_scores) AS daily_scores_sum,
            (SELECT COALESCE(SUM(message_count), 0)::int FROM daily_scores WHERE score_date = $1) AS messages_today_ds,
            (SELECT COALESCE(COUNT(DISTINCT group_id), 0)::int FROM daily_scores WHERE score_date = $1 AND message_count > 0) AS today_active_groups,
            (SELECT COALESCE(SUM(active_participants), 0)::int FROM daily_scores WHERE score_date = $1) AS today_active_participants_ds,
            (SELECT COALESCE(SUM(message_count), 0)::int FROM weekly_scores WHERE score_week = $2) AS messages_this_week_ws,
            (SELECT COALESCE(SUM(message_count), 0)::int FROM daily_scores WHERE score_date >= TO_CHAR((NOW() AT TIME ZONE 'UTC') - INTERVAL '6 days', 'YYYY-MM-DD')) AS messages_last_7d_ds,
            (SELECT COUNT(*)::int FROM activity_events WHERE event_date = $1 AND event_type = 'message' AND is_accepted = true) AS today_events_cnt
          `,
          [periods.scoreDate, periods.scoreWeek]
        ),
        pool.query(
          `
          SELECT
            (
              SELECT COUNT(DISTINCT telegram_user_id)::int FROM (
                SELECT telegram_user_id FROM group_members WHERE is_bot = false
                UNION
                SELECT telegram_user_id FROM group_user_stats
                UNION
                SELECT telegram_user_id FROM tg_user_profiles
                UNION
                SELECT telegram_user_id FROM telegram_users
              ) u
            ) AS registered_users,
            (
              SELECT COUNT(DISTINCT telegram_user_id)::int FROM (
                SELECT telegram_user_id FROM group_members WHERE is_bot = false AND last_seen_at >= NOW() - INTERVAL '7 days'
                UNION
                SELECT telegram_user_id FROM group_user_stats WHERE last_active_at >= NOW() - INTERVAL '7 days'
                UNION
                SELECT telegram_user_id FROM telegram_users WHERE last_interaction_at >= NOW() - INTERVAL '7 days'
              ) au
            ) AS active_users_7d,
            (
              SELECT COUNT(DISTINCT telegram_user_id)::int FROM (
                SELECT telegram_user_id FROM group_members WHERE is_bot = false AND last_seen_at >= (date_trunc('day', NOW() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')
                UNION
                SELECT telegram_user_id FROM group_user_stats WHERE last_active_at >= (date_trunc('day', NOW() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')
                UNION
                SELECT telegram_user_id FROM telegram_users WHERE last_interaction_at >= (date_trunc('day', NOW() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')
              ) tu
            ) AS today_seen_users
          `
        ),
        pool.query(
          `
          SELECT
            g.id,
            g.telegram_chat_id,
            g.title,
            g.username,
            g.chat_type,
            g.country_code,
            g.category,
            g.member_count,
            g.bot_status,
            g.all_time_rank,
            g.previous_all_time_rank,
            g.all_time_score::float AS all_time_score,
            g.xp,
            g.level,
            g.total_verified_events,
            g.total_verified_joins,
            g.total_verified_leaves,
            g.last_event_at,
            COALESCE(ds.message_count, 0)::int AS messages_today,
            COALESCE(ws.message_count, 0)::int AS messages_this_week
          FROM groups g
          LEFT JOIN daily_scores ds ON ds.group_id = g.id AND ds.score_date = $1
          LEFT JOIN weekly_scores ws ON ws.group_id = g.id AND ws.score_week = $2
          WHERE g.is_active = true
          ORDER BY g.all_time_rank ASC NULLS LAST, g.all_time_score DESC, g.member_count DESC
          LIMIT 10
          `,
          [periods.scoreDate, periods.scoreWeek]
        ),
        pool.query(
          `
          SELECT
            g.id,
            g.telegram_chat_id,
            g.title,
            g.username,
            g.chat_type,
            g.country_code,
            g.category,
            g.member_count,
            g.bot_status,
            g.all_time_rank,
            g.all_time_score::float AS all_time_score,
            g.xp,
            g.level,
            g.total_verified_events,
            g.last_event_at,
            COALESCE(ds.message_count, 0)::int AS messages_today,
            COALESCE(ws.message_count, 0)::int AS messages_this_week
          FROM groups g
          LEFT JOIN daily_scores ds ON ds.group_id = g.id AND ds.score_date = $1
          LEFT JOIN weekly_scores ws ON ws.group_id = g.id AND ws.score_week = $2
          WHERE g.is_active = true
          ORDER BY COALESCE(ds.message_count, 0) DESC, COALESCE(ws.message_count, 0) DESC, g.last_event_at DESC NULLS LAST, g.all_time_score DESC
          LIMIT 10
          `,
          [periods.scoreDate, periods.scoreWeek]
        ),
        pool.query(
          `
          ${USER_AGGREGATION_CTE}
          SELECT
            global_rank AS rank,
            telegram_user_id,
            username,
            first_name,
            last_name,
            messages,
            xp,
            level,
            stats_ranking_points,
            ranking_score::float AS ranking_score,
            games_won,
            games_played,
            streak_days,
            group_count,
            primary_group_id,
            primary_group_title,
            last_active_at
          FROM ranked
          ORDER BY global_rank ASC
          LIMIT 12
          `
        ),
        pool.query(
          `
          SELECT
            g.id,
            g.telegram_chat_id,
            g.title,
            g.username,
            g.member_count,
            g.all_time_rank,
            ds.message_count::int AS messages_today,
            ds.active_participants::int AS active_participants_today,
            ds.total_score::float AS score_today,
            ds.verified_joins::int AS joins_today,
            ds.rank AS daily_rank
          FROM daily_scores ds
          INNER JOIN groups g ON g.id = ds.group_id
          WHERE ds.score_date = $1 AND g.is_active = true
          ORDER BY ds.message_count DESC, ds.total_score DESC
          LIMIT 8
          `,
          [periods.scoreDate]
        ),
        pool.query(
          `
          ${USER_AGGREGATION_CTE}
          SELECT
            global_rank AS rank,
            telegram_user_id,
            username,
            first_name,
            last_name,
            messages,
            xp,
            level,
            ranking_score::float AS ranking_score,
            primary_group_id,
            primary_group_title,
            last_active_at
          FROM ranked
          WHERE last_active_at >= (date_trunc('day', NOW() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')
          ORDER BY last_active_at DESC, ranking_score DESC
          LIMIT 8
          `
        ),
        pool.query(
          `
          SELECT
            TO_CHAR(event_timestamp AT TIME ZONE 'UTC', 'HH24:00') AS hour_label,
            COUNT(*) FILTER (WHERE event_type = 'message' AND is_accepted = true)::int AS messages,
            COUNT(DISTINCT actor_hash)::int AS unique_actors
          FROM activity_events
          WHERE event_date = $1
          GROUP BY 1
          ORDER BY 1 ASC
          `,
          [periods.scoreDate]
        ),
        pool.query(
          `
          SELECT
            ae.id,
            ae.group_id,
            g.title AS group_title,
            g.username AS group_username,
            ae.event_type,
            ae.points_awarded::float AS points_awarded,
            ae.is_accepted,
            ae.event_timestamp
          FROM activity_events ae
          INNER JOIN groups g ON g.id = ae.group_id
          WHERE ae.is_accepted = true
          ORDER BY ae.event_timestamp DESC
          LIMIT 12
          `
        ),
        pool.query(
          `
          SELECT member_paid_mode, monthly_stars, monthly_days, yearly_stars, yearly_days
          FROM bot_star_plans
          ORDER BY id ASC
          LIMIT 1
          `
        ).catch(() => ({ rows: [] })),
      ]);

      const s = statsRes.rows[0] || {};
      const u = userStatsRes.rows[0] || {};

      const registeredGroups = Number(s.registered_groups ?? 0);
      const activeGroups = Number(s.active_groups ?? 0);
      const registeredUsers = Number(u.registered_users ?? 0);
      const activeUsers = Math.max(Number(u.active_users_7d ?? 0), Number(u.today_seen_users ?? 0));
      const totalMessages = Math.max(
        Number(s.total_verified_events ?? 0),
        Number(s.daily_scores_sum ?? 0)
      );
      const messagesToday = Math.max(
        Number(s.messages_today_ds ?? 0),
        Number(s.today_events_cnt ?? 0)
      );
      const messagesThisWeek = Math.max(
        Number(s.messages_this_week_ws ?? 0),
        Number(s.messages_last_7d_ds ?? 0)
      );
      const todayActiveGroups = Number(s.today_active_groups ?? 0);
      const todayActiveUsers = Math.max(
        Number(s.today_active_participants_ds ?? 0),
        Number(u.today_seen_users ?? 0)
      );

      const mapGroup = (row: Record<string, unknown>, idx: number) => {
        const rank = Number(row.all_time_rank ?? idx + 1);
        const prevRank = row.previous_all_time_rank !== null && row.previous_all_time_rank !== undefined
          ? Number(row.previous_all_time_rank)
          : null;
        return {
          id: Number(row.id),
          telegramChatId: String(row.telegram_chat_id),
          title: String(row.title),
          username: row.username ? String(row.username) : null,
          chatType: String(row.chat_type || 'supergroup'),
          countryCode: row.country_code ? String(row.country_code) : null,
          category: String(row.category || 'General'),
          memberCount: Number(row.member_count ?? 0),
          botStatus: String(row.bot_status || 'member'),
          rank,
          previousRank: prevRank,
          rankDelta: prevRank !== null ? prevRank - rank : 0,
          activityScore: Number(row.all_time_score ?? 0),
          xp: Number(row.xp ?? 0),
          level: Number(row.level ?? 1),
          trophyTier: getTrophyTier(rank),
          messagesToday: Number(row.messages_today ?? 0),
          messagesThisWeek: Number(row.messages_this_week ?? 0),
          totalMessages: Number(row.total_verified_events ?? 0),
          lastEventAt: row.last_event_at ? new Date(String(row.last_event_at)).toISOString() : null,
        };
      };

      const mapUser = (row: Record<string, unknown>) => {
        const tgId = String(row.telegram_user_id);
        const uname = row.username ? String(row.username) : null;
        return {
          rank: Number(row.rank),
          telegramUserId: tgId,
          displayName: buildDisplayName(
            row.first_name ? String(row.first_name) : null,
            row.last_name ? String(row.last_name) : null,
            uname,
            tgId
          ),
          username: uname,
          messages: Number(row.messages ?? 0),
          xp: Number(row.xp ?? 0),
          level: Number(row.level ?? 1),
          rankingScore: Number(row.ranking_score ?? 0),
          gamesWon: Number(row.games_won ?? 0),
          gamesPlayed: Number(row.games_played ?? 0),
          streakDays: Number(row.streak_days ?? 0),
          groupCount: Number(row.group_count ?? 0),
          primaryGroupId: row.primary_group_id ? Number(row.primary_group_id) : null,
          primaryGroupTitle: row.primary_group_title ? String(row.primary_group_title) : null,
          lastActiveAt: row.last_active_at ? new Date(String(row.last_active_at)).toISOString() : null,
        };
      };

      const topGroups = topGroupsRes.rows.map(mapGroup);
      const activeTelegramGroups = activeGroupsRes.rows.map(mapGroup);
      const topUsers = topUsersRes.rows.map(mapUser);
      const todayUsers = todayUsersRes.rows.map(mapUser);

      const leadGroup = topGroups[0] || null;
      const todayLeaderGroup = todayGroupsRes.rows[0] || null;
      const leadUser = topUsers[0] || null;

      const dataRecaps = [
        {
          id: 'top_group',
          label: 'Leading Community',
          headline: leadGroup ? `${leadGroup.title}` : 'No groups tracked yet',
          metric: leadGroup ? `${leadGroup.activityScore.toLocaleString()} pts` : '0 pts',
          detail: leadGroup
            ? `${leadGroup.memberCount.toLocaleString()} members · ${leadGroup.messagesThisWeek.toLocaleString()} messages this week`
            : 'Add @cchatfightbot to start ranking.',
          targetType: leadGroup ? 'group' : null,
          targetId: leadGroup ? String(leadGroup.id) : null,
        },
        {
          id: 'today_pace',
          label: "Today's Pulse",
          headline: todayLeaderGroup
            ? `${String(todayLeaderGroup.title)}`
            : `${messagesToday.toLocaleString()} messages today`,
          metric: todayLeaderGroup
            ? `${Number(todayLeaderGroup.messages_today ?? 0).toLocaleString()} msgs today`
            : `${todayActiveGroups} groups active`,
          detail: `${todayActiveGroups.toLocaleString()} active groups and ${todayActiveUsers.toLocaleString()} active participants recorded today (UTC ${periods.scoreDate}).`,
          targetType: todayLeaderGroup ? 'group' : null,
          targetId: todayLeaderGroup ? String(todayLeaderGroup.id) : null,
        },
        {
          id: 'top_user',
          label: 'Top Global Member',
          headline: leadUser ? leadUser.displayName : 'No members tracked yet',
          metric: leadUser ? `${leadUser.rankingScore.toLocaleString()} score` : '0 score',
          detail: leadUser
            ? `Lv.${leadUser.level} · ${leadUser.messages.toLocaleString()} messages · ${leadUser.xp.toLocaleString()} XP`
            : 'Send messages in verified groups to earn rank.',
          targetType: leadUser ? 'user' : null,
          targetId: leadUser ? leadUser.telegramUserId : null,
        },
      ];

      const planRow = plansRes.rows[0] as Record<string, unknown> | undefined;

      const payload = {
        ok: true,
        generatedAt: new Date().toISOString(),
        periods,
        statistics: {
          registeredGroups,
          activeGroups,
          registeredUsers,
          activeUsers,
          totalMessages,
          messagesToday,
          messagesThisWeek,
          todayActiveGroups,
          todayActiveUsers,
          totalGroupMembers: Number(s.total_group_members ?? 0),
          totalCommands: BOT_COMMAND_REGISTRY.length,
        },
        topGroups,
        activeTelegramGroups,
        topUsers,
        todayActivity: {
          scoreDate: periods.scoreDate,
          messagesToday,
          activeGroupsToday: todayActiveGroups,
          activeUsersToday: todayActiveUsers,
          topGroupsToday: todayGroupsRes.rows.map((r: Record<string, unknown>) => ({
            id: Number(r.id),
            telegramChatId: String(r.telegram_chat_id),
            title: String(r.title),
            username: r.username ? String(r.username) : null,
            memberCount: Number(r.member_count ?? 0),
            messagesToday: Number(r.messages_today ?? 0),
            activeParticipantsToday: Number(r.active_participants_today ?? 0),
            scoreToday: Number(r.score_today ?? 0),
            joinsToday: Number(r.joins_today ?? 0),
            dailyRank: r.daily_rank ? Number(r.daily_rank) : null,
            allTimeRank: r.all_time_rank ? Number(r.all_time_rank) : null,
          })),
          topUsersToday: todayUsers,
          hourlyBreakdown: hourlyRes.rows.map((h: Record<string, unknown>) => ({
            hour: String(h.hour_label),
            messages: Number(h.messages ?? 0),
            uniqueActors: Number(h.unique_actors ?? 0),
          })),
          recentEvents: recentEventsRes.rows.map((ev: Record<string, unknown>) => ({
            id: Number(ev.id),
            groupId: Number(ev.group_id),
            groupTitle: String(ev.group_title),
            groupUsername: ev.group_username ? String(ev.group_username) : null,
            eventType: String(ev.event_type),
            pointsAwarded: Number(ev.points_awarded ?? 0),
            eventTimestamp: new Date(String(ev.event_timestamp)).toISOString(),
          })),
        },
        dataRecaps,
        cachedAiRecap: aiRecapCache && aiRecapCache.expiresAt > Date.now() ? aiRecapCache.data : null,
        proSummary: {
          memberPaidMode: Boolean(planRow?.member_paid_mode ?? false),
          monthlyStars: Number(planRow?.monthly_stars ?? 0),
          monthlyDays: Number(planRow?.monthly_days ?? 30),
          yearlyStars: Number(planRow?.yearly_stars ?? 0),
          yearlyDays: Number(planRow?.yearly_days ?? 365),
          totalCommands: BOT_COMMAND_REGISTRY.length,
        },
        commandInventory: getCommandInventorySummary(),
      };

      overviewCache = {
        expiresAt: Date.now() + OVERVIEW_CACHE_TTL_MS,
        data: payload,
      };
      res.json(payload);
    } catch (error) {
      console.error('[LiveOverview] Error:', error);
      res.status(500).json({ ok: false, error: 'Unable to load live overview.' });
    }
  });

  // ============================================================
  // 2. PAGINATED GROUP LEADERBOARD
  // ============================================================
  app.get('/api/live/groups', async (req, res) => {
    try {
      const periods = getPeriodKeys(new Date());
      const periodRaw = String(req.query.period || 'all_time');
      const period = ['all_time', 'daily', 'weekly', 'monthly'].includes(periodRaw)
        ? periodRaw
        : 'all_time';
      const sortRaw = String(req.query.sort || 'score');
      const sort = ['score', 'today', 'week', 'members', 'growth'].includes(sortRaw)
        ? sortRaw
        : 'score';
      const country = String(req.query.country || '').trim().toUpperCase().slice(0, 4);
      const search = String(req.query.search || '').trim().slice(0, 120);
      const page = sanitizePositiveInt(req.query.page, 1, 1, 10_000);
      const pageSize = sanitizePositiveInt(req.query.pageSize, 15, 1, 50);
      const offset = (page - 1) * pageSize;

      const conditions: string[] = ['g.is_active = true'];
      const filterParams: unknown[] = [];

      if (country) {
        filterParams.push(country);
        conditions.push(`UPPER(g.country_code) = $${filterParams.length}`);
      }

      if (search) {
        const cleanSearch = search.replace(/^@/, '');
        filterParams.push(`%${cleanSearch}%`);
        const likeIdx = filterParams.length;
        filterParams.push(cleanSearch);
        const exactIdx = filterParams.length;
        conditions.push(
          `(g.title ILIKE $${likeIdx} OR g.username ILIKE $${likeIdx} OR g.telegram_chat_id ILIKE $${likeIdx} OR g.id::text = $${exactIdx})`
        );
      }

      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      const dateIdx = filterParams.length + 1;
      const weekIdx = filterParams.length + 2;
      const monthIdx = filterParams.length + 3;
      const limitIdx = filterParams.length + 4;
      const offsetIdx = filterParams.length + 5;

      let orderByClause = 'COALESCE(g.all_time_rank, 999999) ASC, g.all_time_score DESC, g.member_count DESC';
      if (period === 'daily') {
        orderByClause = 'COALESCE(ds.total_score, 0) DESC, COALESCE(ds.message_count, 0) DESC, g.all_time_score DESC';
      } else if (period === 'weekly') {
        orderByClause = 'COALESCE(ws.total_score, 0) DESC, COALESCE(ws.message_count, 0) DESC, g.all_time_score DESC';
      } else if (period === 'monthly') {
        orderByClause = 'COALESCE(ms.total_score, 0) DESC, COALESCE(ms.message_count, 0) DESC, g.all_time_score DESC';
      }

      if (sort === 'today') {
        orderByClause = 'COALESCE(ds.message_count, 0) DESC, COALESCE(ds.total_score, 0) DESC, g.all_time_score DESC';
      } else if (sort === 'week') {
        orderByClause = 'COALESCE(ws.message_count, 0) DESC, COALESCE(ws.total_score, 0) DESC, g.all_time_score DESC';
      } else if (sort === 'members') {
        orderByClause = 'g.member_count DESC, g.all_time_score DESC';
      } else if (sort === 'growth') {
        orderByClause = '(g.total_verified_joins - g.total_verified_leaves) DESC, g.member_count DESC';
      }

      const countSql = `
        SELECT COUNT(*)::int AS total_count
        FROM groups g
        ${whereClause}
      `;

      const dataSql = `
        SELECT
          g.id,
          g.telegram_chat_id,
          g.title,
          g.username,
          g.chat_type,
          g.country_code,
          g.category,
          g.member_count,
          g.bot_status,
          g.is_verified,
          g.all_time_rank,
          g.previous_all_time_rank,
          g.all_time_score::float AS all_time_score,
          g.xp,
          g.level,
          g.total_verified_events,
          g.total_verified_joins,
          g.total_verified_leaves,
          g.last_synced_at,
          g.last_event_at,
          COALESCE(ds.message_count, 0)::int AS messages_today,
          COALESCE(ds.total_score, 0)::float AS daily_score,
          ds.rank AS daily_rank,
          COALESCE(ws.message_count, 0)::int AS messages_this_week,
          COALESCE(ws.total_score, 0)::float AS weekly_score,
          ws.rank AS weekly_rank,
          COALESCE(ms.message_count, 0)::int AS messages_this_month,
          COALESCE(ms.total_score, 0)::float AS monthly_score,
          ms.rank AS monthly_rank
        FROM groups g
        LEFT JOIN daily_scores ds ON ds.group_id = g.id AND ds.score_date = $${dateIdx}
        LEFT JOIN weekly_scores ws ON ws.group_id = g.id AND ws.score_week = $${weekIdx}
        LEFT JOIN monthly_scores ms ON ms.group_id = g.id AND ms.score_month = $${monthIdx}
        ${whereClause}
        ORDER BY ${orderByClause}
        LIMIT $${limitIdx} OFFSET $${offsetIdx}
      `;

      const [countRes, rowsRes, countriesRes] = await Promise.all([
        pool.query(countSql, filterParams),
        pool.query(dataSql, [
          ...filterParams,
          periods.scoreDate,
          periods.scoreWeek,
          periods.scoreMonth,
          pageSize,
          offset,
        ]),
        pool.query(
          `SELECT DISTINCT country_code FROM groups WHERE is_active = true AND country_code IS NOT NULL AND country_code != '' ORDER BY country_code ASC`
        ),
      ]);

      const totalCount = Number(countRes.rows[0]?.total_count ?? 0);
      const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));

      const entries = rowsRes.rows.map((row: Record<string, unknown>, idx: number) => {
        const positionRank = offset + idx + 1;
        const periodScore =
          period === 'daily'
            ? Number(row.daily_score ?? 0)
            : period === 'weekly'
              ? Number(row.weekly_score ?? 0)
              : period === 'monthly'
                ? Number(row.monthly_score ?? 0)
                : Number(row.all_time_score ?? 0);
        const allTimeRank = row.all_time_rank ? Number(row.all_time_rank) : positionRank;
        const prevRank = row.previous_all_time_rank !== null && row.previous_all_time_rank !== undefined
          ? Number(row.previous_all_time_rank)
          : null;
        const rank =
          period === 'daily'
            ? Number(row.daily_rank ?? positionRank)
            : period === 'weekly'
              ? Number(row.weekly_rank ?? positionRank)
              : period === 'monthly'
                ? Number(row.monthly_rank ?? positionRank)
                : allTimeRank;

        return {
          id: Number(row.id),
          telegramChatId: String(row.telegram_chat_id),
          title: String(row.title),
          username: row.username ? String(row.username) : null,
          chatType: String(row.chat_type || 'supergroup'),
          countryCode: row.country_code ? String(row.country_code) : null,
          category: String(row.category || 'General'),
          memberCount: Number(row.member_count ?? 0),
          botStatus: String(row.bot_status || 'member'),
          isVerified: Boolean(row.is_verified),
          rank,
          allTimeRank,
          previousRank: prevRank,
          rankDelta: prevRank !== null ? prevRank - allTimeRank : 0,
          activityScore: periodScore,
          allTimeScore: Number(row.all_time_score ?? 0),
          messagesToday: Number(row.messages_today ?? 0),
          messagesThisWeek: Number(row.messages_this_week ?? 0),
          messagesThisMonth: Number(row.messages_this_month ?? 0),
          totalMessages: Number(row.total_verified_events ?? 0),
          netGrowth: Number(row.total_verified_joins ?? 0) - Number(row.total_verified_leaves ?? 0),
          xp: Number(row.xp ?? 0),
          level: Number(row.level ?? 1),
          trophyTier: getTrophyTier(rank),
          lastSyncedAt: row.last_synced_at ? new Date(String(row.last_synced_at)).toISOString() : null,
          lastEventAt: row.last_event_at ? new Date(String(row.last_event_at)).toISOString() : null,
        };
      });

      res.json({
        ok: true,
        period,
        periodKey:
          period === 'daily'
            ? periods.scoreDate
            : period === 'weekly'
              ? periods.scoreWeek
              : period === 'monthly'
                ? periods.scoreMonth
                : 'all_time',
        sort,
        country: country || null,
        availableCountries: countriesRes.rows.map((r: Record<string, unknown>) => String(r.country_code)),
        page,
        pageSize,
        totalCount,
        totalPages,
        entries,
      });
    } catch (error) {
      console.error('[LiveGroups] Error:', error);
      res.status(500).json({ ok: false, error: 'Unable to load group leaderboard.' });
    }
  });

  // ============================================================
  // 3. PAGINATED USER LEADERBOARD (Privacy-Safe, Zero N+1)
  // ============================================================
  app.get('/api/live/users', async (req, res) => {
    try {
      const search = String(req.query.search || '').trim().slice(0, 120);
      const sortRaw = String(req.query.sort || 'score');
      const sort = ['score', 'messages', 'xp', 'level'].includes(sortRaw) ? sortRaw : 'score';
      const periodRaw = String(req.query.period || 'all_time');
      const period = ['all_time', 'today', 'weekly'].includes(periodRaw) ? periodRaw : 'all_time';
      const groupIdRaw = req.query.groupId ? Number(req.query.groupId) : null;
      const page = sanitizePositiveInt(req.query.page, 1, 1, 10_000);
      const pageSize = sanitizePositiveInt(req.query.pageSize, 18, 1, 50);
      const offset = (page - 1) * pageSize;

      const conditions: string[] = [];
      const params: unknown[] = [];

      if (period === 'today') {
        conditions.push(`last_active_at >= (date_trunc('day', NOW() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')`);
      } else if (period === 'weekly') {
        conditions.push(`last_active_at >= NOW() - INTERVAL '7 days'`);
      }

      if (groupIdRaw && Number.isInteger(groupIdRaw) && groupIdRaw > 0) {
        params.push(groupIdRaw);
        conditions.push(
          `EXISTS (SELECT 1 FROM group_members gm_f WHERE gm_f.telegram_user_id = ranked.telegram_user_id AND gm_f.group_id = $${params.length} AND gm_f.is_bot = false)`
        );
      }

      if (search) {
        const cleanSearch = search.replace(/^@/, '');
        params.push(`%${cleanSearch}%`);
        const pIdx = params.length;
        conditions.push(
          `(COALESCE(username, '') ILIKE $${pIdx} OR COALESCE(first_name, '') ILIKE $${pIdx} OR COALESCE(last_name, '') ILIKE $${pIdx} OR TRIM(COALESCE(first_name, '') || ' ' || COALESCE(last_name, '')) ILIKE $${pIdx} OR telegram_user_id ILIKE $${pIdx})`
        );
      }

      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

      let orderByClause = 'global_rank ASC';
      if (sort === 'messages') {
        orderByClause = 'messages DESC, ranking_score DESC, global_rank ASC';
      } else if (sort === 'xp') {
        orderByClause = 'xp DESC, ranking_score DESC, global_rank ASC';
      } else if (sort === 'level') {
        orderByClause = 'level DESC, xp DESC, global_rank ASC';
      }

      const countSql = `
        ${USER_AGGREGATION_CTE}
        SELECT COUNT(*)::int AS total_count
        FROM ranked
        ${whereClause}
      `;

      const dataSql = `
        ${USER_AGGREGATION_CTE}
        SELECT
          global_rank AS rank,
          telegram_user_id,
          username,
          first_name,
          last_name,
          messages,
          xp,
          level,
          stats_ranking_points,
          ranking_score::float AS ranking_score,
          games_won,
          games_played,
          streak_days,
          group_count,
          primary_group_id,
          primary_group_title,
          last_active_at
        FROM ranked
        ${whereClause}
        ORDER BY ${orderByClause}
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}
      `;

      const [countRes, rowsRes, groupsListRes] = await Promise.all([
        pool.query(countSql, params),
        pool.query(dataSql, [...params, pageSize, offset]),
        pool.query(
          `SELECT id, title FROM groups WHERE is_active = true ORDER BY member_count DESC, id ASC LIMIT 50`
        ),
      ]);

      const totalCount = Number(countRes.rows[0]?.total_count ?? 0);
      const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));

      const entries = rowsRes.rows.map((row: Record<string, unknown>) => {
        const tgId = String(row.telegram_user_id);
        const uname = row.username ? String(row.username) : null;
        return {
          rank: Number(row.rank),
          telegramUserId: tgId,
          displayName: buildDisplayName(
            row.first_name ? String(row.first_name) : null,
            row.last_name ? String(row.last_name) : null,
            uname,
            tgId
          ),
          username: uname,
          messages: Number(row.messages ?? 0),
          xp: Number(row.xp ?? 0),
          level: Number(row.level ?? 1),
          rankingScore: Number(row.ranking_score ?? 0),
          gamesWon: Number(row.games_won ?? 0),
          gamesPlayed: Number(row.games_played ?? 0),
          streakDays: Number(row.streak_days ?? 0),
          groupCount: Number(row.group_count ?? 0),
          primaryGroupId: row.primary_group_id ? Number(row.primary_group_id) : null,
          primaryGroupTitle: row.primary_group_title ? String(row.primary_group_title) : null,
          lastActiveAt: row.last_active_at ? new Date(String(row.last_active_at)).toISOString() : null,
        };
      });

      res.json({
        ok: true,
        period,
        sort,
        groupId: groupIdRaw && Number.isInteger(groupIdRaw) ? groupIdRaw : null,
        page,
        pageSize,
        totalCount,
        totalPages,
        availableGroups: groupsListRes.rows.map((g: Record<string, unknown>) => ({
          id: Number(g.id),
          title: String(g.title),
        })),
        entries,
      });
    } catch (error) {
      console.error('[LiveUsers] Error:', error);
      res.status(500).json({ ok: false, error: 'Unable to load user leaderboard.' });
    }
  });

  // ============================================================
  // 4. USER DETAILS PAGE API (Privacy-Safe)
  // ============================================================
  app.get('/api/live/users/:telegramUserId', async (req, res) => {
    const rawId = String(req.params.telegramUserId || '').trim();
    if (!/^[0-9]{2,30}$/.test(rawId)) {
      res.status(400).json({ ok: false, error: 'Invalid Telegram user ID.' });
      return;
    }

    try {
      const periods = getPeriodKeys(new Date());
      const actorHash = hashTelegramActorId(rawId);

      const [userRes, totalUsersRes, membershipsRes, giftsRes, activityBreakdownRes] = await Promise.all([
        pool.query(
          `
          ${USER_AGGREGATION_CTE}
          SELECT
            global_rank,
            telegram_user_id,
            username,
            first_name,
            last_name,
            messages,
            xp,
            level,
            stats_ranking_points,
            game_points,
            games_played,
            games_won,
            streak_days,
            best_streak,
            rep_points,
            karma_points,
            badges_json,
            group_count,
            primary_group_id,
            primary_group_title,
            last_active_at,
            ranking_score::float AS ranking_score
          FROM ranked
          WHERE telegram_user_id = $1
          LIMIT 1
          `,
          [rawId]
        ),
        pool.query(
          `
          ${USER_AGGREGATION_CTE}
          SELECT COUNT(*)::int AS total_ranked FROM ranked
          `
        ),
        pool.query(
          `
          SELECT
            g.id AS group_id,
            g.title AS group_title,
            g.username AS group_username,
            g.member_count,
            g.all_time_rank,
            gm.status,
            gm.message_count AS member_messages,
            COALESCE(gus.ranking_points, 0)::int AS group_ranking_points,
            COALESCE(gus.messages_count, gm.message_count)::int AS messages_in_group,
            COALESCE(gus.games_won, 0)::int AS games_won_in_group,
            GREATEST(gm.last_seen_at, gus.last_active_at) AS last_seen_at
          FROM group_members gm
          INNER JOIN groups g ON g.id = gm.group_id
          LEFT JOIN group_user_stats gus
            ON gus.group_id = gm.group_id AND gus.telegram_user_id = gm.telegram_user_id
          WHERE gm.telegram_user_id = $1 AND gm.is_bot = false AND g.is_active = true
          ORDER BY messages_in_group DESC, gm.last_seen_at DESC
          LIMIT 20
          `,
          [rawId]
        ),
        pool.query(
          `
          SELECT gift_key, gift_name, gift_emoji, quantity, source, awarded_at
          FROM user_gifts
          WHERE telegram_user_id = $1
          ORDER BY awarded_at DESC
          LIMIT 16
          `,
          [rawId]
        ).catch(() => ({ rows: [] })),
        pool.query(
          `
          SELECT
            COUNT(*) FILTER (WHERE event_date = $2 AND event_type = 'message' AND is_accepted = true)::int AS today_events,
            COUNT(*) FILTER (WHERE event_week = $3 AND event_type = 'message' AND is_accepted = true)::int AS weekly_events,
            COUNT(*) FILTER (WHERE event_month = $4 AND event_type = 'message' AND is_accepted = true)::int AS monthly_events,
            COUNT(*) FILTER (WHERE event_type = 'message' AND is_accepted = true)::int AS all_time_events
          FROM activity_events
          WHERE actor_hash = $1
          `,
          [actorHash, periods.scoreDate, periods.scoreWeek, periods.scoreMonth]
        ),
      ]);

      if (userRes.rows.length === 0) {
        res.status(404).json({ ok: false, error: 'Telegram user profile not found.' });
        return;
      }

      const row = userRes.rows[0] as Record<string, unknown>;
      const totalRanked = Math.max(1, Number(totalUsersRes.rows[0]?.total_ranked ?? 1));
      const rank = Number(row.global_rank);
      const percentile = Math.max(1, Math.min(100, Math.ceil((rank / totalRanked) * 100)));
      const xp = Number(row.xp ?? 0);
      const levelInfo = buildLevelFromXp(xp);
      const act = activityBreakdownRes.rows[0] || {};
      const badges = normalizeBadges(row.badges_json);
      const gifts = giftsRes.rows.map((g: Record<string, unknown>) => ({
        key: String(g.gift_key),
        name: String(g.gift_name),
        emoji: String(g.gift_emoji || '🎁'),
        quantity: Number(g.quantity ?? 1),
        source: String(g.source || 'milestone'),
        awardedAt: new Date(String(g.awarded_at)).toISOString(),
      }));

      // Derive verified public milestone achievements dynamically from real user stats + saved badges
      const achievements: Array<{ title: string; description: string; tier: string }> = badges.map(
        (b) => ({
          title: b,
          description: 'Unlocked verified Telegram milestone badge.',
          tier: 'gold',
        })
      );

      const totalMessages = Math.max(Number(row.messages ?? 0), Number(act.all_time_events ?? 0));
      if (totalMessages >= 500) {
        achievements.push({
          title: 'Active Chatter 500+',
          description: 'Sent 500+ verified messages across tracked groups.',
          tier: 'gold',
        });
      } else if (totalMessages >= 100) {
        achievements.push({
          title: 'Verified Contributor 100+',
          description: 'Sent 100+ verified messages in active communities.',
          tier: 'silver',
        });
      }
      if (Number(row.games_won ?? 0) >= 5) {
        achievements.push({
          title: 'Arena Winner',
          description: `Won ${Number(row.games_won)} verified group games.`,
          tier: 'gold',
        });
      }
      if (Number(row.streak_days ?? 0) >= 3) {
        achievements.push({
          title: `${Number(row.streak_days)}-Day Streak`,
          description: 'Consistent daily participation across Telegram.',
          tier: 'platinum',
        });
      }

      const uname = row.username ? String(row.username) : null;

      res.json({
        ok: true,
        profile: {
          telegramUserId: rawId,
          displayName: buildDisplayName(
            row.first_name ? String(row.first_name) : null,
            row.last_name ? String(row.last_name) : null,
            uname,
            rawId
          ),
          username: uname,
          globalRank: rank,
          totalRankedUsers: totalRanked,
          percentileLabel: `Top ${percentile}%`,
          rankingScore: Number(row.ranking_score ?? 0),
          xp,
          level: Math.max(Number(row.level ?? 1), levelInfo.level),
          nextLevelXp: levelInfo.nextLevelXp,
          levelProgressPct: levelInfo.progressPct,
          trophyTier: getTrophyTier(rank),
          repPoints: Number(row.rep_points ?? 0),
          karmaPoints: Number(row.karma_points ?? 0),
          streakDays: Number(row.streak_days ?? 0),
          bestStreak: Number(row.best_streak ?? 0),
          lastActiveAt: row.last_active_at ? new Date(String(row.last_active_at)).toISOString() : null,
        },
        activity: {
          todayMessages: Number(act.today_events ?? 0),
          weeklyMessages: Number(act.weekly_events ?? 0),
          monthlyMessages: Number(act.monthly_events ?? 0),
          totalMessages,
          gamesPlayed: Number(row.games_played ?? 0),
          gamesWon: Number(row.games_won ?? 0),
          gamePoints: Number(row.game_points ?? 0),
          statsRankingPoints: Number(row.stats_ranking_points ?? 0),
        },
        groups: membershipsRes.rows.map((m: Record<string, unknown>) => ({
          groupId: Number(m.group_id),
          groupTitle: String(m.group_title),
          groupUsername: m.group_username ? String(m.group_username) : null,
          memberCount: Number(m.member_count ?? 0),
          groupRank: m.all_time_rank ? Number(m.all_time_rank) : null,
          messagesInGroup: Number(m.messages_in_group ?? 0),
          rankingPointsInGroup: Number(m.group_ranking_points ?? 0),
          gamesWonInGroup: Number(m.games_won_in_group ?? 0),
          lastSeenAt: m.last_seen_at ? new Date(String(m.last_seen_at)).toISOString() : null,
        })),
        achievements,
        gifts,
      });
    } catch (error) {
      console.error('[LiveUserDetail] Error:', error);
      res.status(500).json({ ok: false, error: 'Unable to load user profile.' });
    }
  });

  // ============================================================
  // 5. GROUP EXTRAS (Top Active Members & Features for GroupDetailPage)
  // ============================================================
  app.get('/api/live/groups/:id/extras', async (req, res) => {
    const groupId = Number(req.params.id);
    if (!Number.isInteger(groupId) || groupId <= 0) {
      res.status(400).json({ ok: false, error: 'Invalid group ID.' });
      return;
    }

    try {
      const periods = getPeriodKeys(new Date());
      const [
        membersRes,
        settingsRes,
        weeklySeriesRes,
        groupAndLeaderRes,
        goalsRes,
        channelsStatsRes,
        recentActivityRes,
      ] = await Promise.all([
        pool.query(
          `
          SELECT
            gm.telegram_user_id,
            COALESCE(NULLIF(BTRIM(gm.username), ''), gus.username) AS username,
            COALESCE(NULLIF(BTRIM(gm.first_name), ''), gus.first_name, 'Member') AS first_name,
            COALESCE(NULLIF(BTRIM(gm.last_name), ''), gus.last_name) AS last_name,
            GREATEST(gm.message_count, COALESCE(gus.messages_count, 0))::int AS messages,
            COALESCE(gus.ranking_points, 0)::int AS ranking_points,
            COALESCE(gus.games_won, 0)::int AS games_won,
            COALESCE(tp.xp, GREATEST(gm.message_count, COALESCE(gus.messages_count, 0)) * 10)::int AS xp,
            GREATEST(COALESCE(tp.level, 1), (COALESCE(tp.xp, GREATEST(gm.message_count, COALESCE(gus.messages_count, 0)) * 10) / 250) + 1)::int AS level,
            GREATEST(gm.last_seen_at, gus.last_active_at) AS last_seen_at
          FROM group_members gm
          LEFT JOIN group_user_stats gus
            ON gus.group_id = gm.group_id AND gus.telegram_user_id = gm.telegram_user_id
          LEFT JOIN tg_user_profiles tp
            ON tp.telegram_user_id = gm.telegram_user_id
          WHERE gm.group_id = $1 AND gm.is_bot = false
          ORDER BY (COALESCE(gus.ranking_points, 0) + GREATEST(gm.message_count, COALESCE(gus.messages_count, 0)) * 1.5) DESC, messages DESC
          LIMIT 25
          `,
          [groupId]
        ),
        pool.query(
          `
          SELECT
            welcome_enabled, goodbye_enabled, anti_spam_enabled, anti_flood_enabled,
            anti_link_enabled, ranking_enabled, games_enabled, moderation_log_enabled,
            rules_text
          FROM group_settings
          WHERE group_id = $1
          LIMIT 1
          `,
          [groupId]
        ),
        pool.query(
          `
          SELECT score_date, message_count, active_participants, total_score::float AS total_score
          FROM daily_scores
          WHERE group_id = $1
          ORDER BY score_date DESC
          LIMIT 7
          `,
          [groupId]
        ),
        pool.query(
          `
          SELECT
            g.id, g.telegram_chat_id, g.title, g.username, g.member_count,
            g.all_time_rank, g.all_time_score::float AS all_time_score, g.total_verified_events,
            COALESCE(ds.message_count, 0)::int AS today_messages,
            COALESCE(ws.message_count, 0)::int AS weekly_messages,
            (SELECT json_build_object(
              'id', l.id,
              'title', l.title,
              'username', l.username,
              'memberCount', l.member_count,
              'score', l.all_time_score::float,
              'rank', l.all_time_rank,
              'totalVerifiedEvents', l.total_verified_events
            ) FROM groups l WHERE l.is_active = true ORDER BY l.all_time_score DESC, l.member_count DESC LIMIT 1) AS global_leader
          FROM groups g
          LEFT JOIN daily_scores ds ON ds.group_id = g.id AND ds.score_date = $2
          LEFT JOIN weekly_scores ws ON ws.group_id = g.id AND ws.score_week = $3
          WHERE g.id = $1
          LIMIT 1
          `,
          [groupId, periods.scoreDate, periods.scoreWeek]
        ),
        pool.query<{ goal_type: string; target_value: number; auto_scale: boolean }>(
          `SELECT goal_type, target_value, auto_scale FROM group_studio_goals WHERE group_id = $1`,
          [groupId]
        ).catch(() => ({ rows: [] })),
        pool.query<{ total_channels: number; active_channels: number; total_subscribers: number }>(
          `SELECT
             COUNT(*)::int AS total_channels,
             COUNT(*) FILTER (WHERE is_active = true)::int AS active_channels,
             COALESCE(SUM(member_count) FILTER (WHERE is_active = true), 0)::int AS total_subscribers
           FROM channels`
        ),
        pool.query<{ id: number; event_type: string; points_awarded: number; is_accepted: boolean; event_timestamp: string }>(
          `SELECT id, event_type, points_awarded::float AS points_awarded, is_accepted, event_timestamp
           FROM activity_events
           WHERE group_id = $1
           ORDER BY event_timestamp DESC
           LIMIT 20`,
          [groupId]
        ),
      ]);

      const st = settingsRes.rows[0] as Record<string, unknown> | undefined;
      const enabledFeatures = [
        { key: 'ranking', label: 'Live Group Ranking', enabled: st ? Boolean(st.ranking_enabled) : true },
        { key: 'antispam', label: 'Anti-Spam Filter', enabled: st ? Boolean(st.anti_spam_enabled) : true },
        { key: 'antiflood', label: 'Anti-Flood Guard', enabled: st ? Boolean(st.anti_flood_enabled) : false },
        { key: 'antilink', label: 'Anti-Link Shield', enabled: st ? Boolean(st.anti_link_enabled) : false },
        { key: 'games', label: 'Group Games & XP', enabled: st ? Boolean(st.games_enabled) : true },
        { key: 'welcome', label: 'Welcome Greeting', enabled: st ? Boolean(st.welcome_enabled) : false },
        { key: 'goodbye', label: 'Goodbye Notice', enabled: st ? Boolean(st.goodbye_enabled) : false },
        { key: 'rules', label: 'Custom /rules', enabled: Boolean(st?.rules_text && String(st.rules_text).trim()) },
      ];

      const grp = groupAndLeaderRes.rows[0] as Record<string, unknown> | undefined;
      const dailyGoalRow = goalsRes.rows.find((g) => g.goal_type === 'daily_messages');
      const weeklyGoalRow = goalsRes.rows.find((g) => g.goal_type === 'weekly_messages');
      const dailyTarget = Number(dailyGoalRow?.target_value ?? 250);
      const weeklyTarget = Number(weeklyGoalRow?.target_value ?? 1500);
      const todayMessages = Number(grp?.today_messages ?? 0);
      const weeklyMessages = Number(grp?.weekly_messages ?? 0);
      const leaderRaw = grp?.global_leader as Record<string, unknown> | null | undefined;
      const leaderScore = Number(leaderRaw?.score ?? 0);
      const currentScore = Number(grp?.all_time_score ?? 0);
      const chStats = channelsStatsRes.rows[0] || { total_channels: 0, active_channels: 0, total_subscribers: 0 };

      res.json({
        ok: true,
        groupId,
        topMembers: membersRes.rows.map((m: Record<string, unknown>, idx: number) => {
          const tgId = String(m.telegram_user_id);
          const uname = m.username ? String(m.username) : null;
          return {
            rankInGroup: idx + 1,
            telegramUserId: tgId,
            displayName: buildDisplayName(
              m.first_name ? String(m.first_name) : null,
              m.last_name ? String(m.last_name) : null,
              uname,
              tgId
            ),
            username: uname,
            messages: Number(m.messages ?? 0),
            rankingPoints: Number(m.ranking_points ?? 0),
            gamesWon: Number(m.games_won ?? 0),
            xp: Number(m.xp ?? 0),
            level: Number(m.level ?? 1),
            lastSeenAt: m.last_seen_at ? new Date(String(m.last_seen_at)).toISOString() : null,
          };
        }),
        enabledFeatures,
        weeklyDailySeries: [...weeklySeriesRes.rows]
          .reverse()
          .map((d: Record<string, unknown>) => ({
            date: String(d.score_date),
            messages: Number(d.message_count ?? 0),
            participants: Number(d.active_participants ?? 0),
            totalScore: Number(d.total_score ?? 0),
          })),
        studio: {
          todayMessages,
          weeklyMessages,
          dailyGoal: {
            target: dailyTarget,
            current: todayMessages,
            progressPct: dailyTarget > 0 ? Math.min(100, Math.round((todayMessages / dailyTarget) * 100)) : 0,
            achieved: todayMessages >= dailyTarget,
          },
          weeklyGoal: {
            target: weeklyTarget,
            current: weeklyMessages,
            progressPct: weeklyTarget > 0 ? Math.min(100, Math.round((weeklyMessages / weeklyTarget) * 100)) : 0,
            achieved: weeklyMessages >= weeklyTarget,
          },
          comparisonVsLeader: leaderRaw
            ? {
                leaderId: Number(leaderRaw.id),
                leaderTitle: String(leaderRaw.title),
                leaderUsername: leaderRaw.username ? String(leaderRaw.username) : null,
                leaderRank: Number(leaderRaw.rank ?? 1),
                leaderScore,
                leaderMembers: Number(leaderRaw.memberCount ?? 0),
                scoreGap: Math.max(0, Math.round(leaderScore - currentScore)),
                memberGap: Math.max(0, Number(leaderRaw.memberCount ?? 0) - Number(grp?.member_count ?? 0)),
              }
            : null,
          channelEcosystem: {
            totalChannels: Number(chStats.total_channels ?? 0),
            activeChannels: Number(chStats.active_channels ?? 0),
            totalSubscribers: Number(chStats.total_subscribers ?? 0),
          },
          recentActivity: recentActivityRes.rows.map((ev) => ({
            id: Number(ev.id),
            eventType: String(ev.event_type),
            pointsAwarded: Number(ev.points_awarded ?? 0),
            isAccepted: Boolean(ev.is_accepted),
            eventTimestamp: new Date(String(ev.event_timestamp)).toISOString(),
          })),
        },
      });
    } catch (error) {
      console.error('[LiveGroupExtras] Error:', error);
      res.status(500).json({ ok: false, error: 'Unable to load group member highlights.' });
    }
  });

  // ============================================================
  // 6. UNIFIED SEARCH (Telegram Groups & Users by name, @username, ID)
  // ============================================================
  app.get('/api/live/search', async (req, res) => {
    try {
      const q = String(req.query.q || '').trim().slice(0, 120);
      const typeRaw = String(req.query.type || 'all');
      const type = ['all', 'groups', 'users'].includes(typeRaw) ? typeRaw : 'all';
      const page = sanitizePositiveInt(req.query.page, 1, 1, 10_000);
      const pageSize = sanitizePositiveInt(req.query.pageSize, 12, 1, 30);
      const offset = (page - 1) * pageSize;

      const cleanQ = q.replace(/^@/, '');
      const periods = getPeriodKeys(new Date());

      if (!cleanQ) {
        res.json({
          ok: true,
          query: '',
          type,
          page,
          pageSize,
          groups: { totalCount: 0, totalPages: 1, items: [] },
          users: { totalCount: 0, totalPages: 1, items: [] },
        });
        return;
      }

      const likeParam = `%${cleanQ}%`;

      const fetchGroups =
        type === 'all' || type === 'groups'
          ? Promise.all([
              pool.query(
                `
                SELECT COUNT(*)::int AS total_count
                FROM groups g
                WHERE g.is_active = true
                  AND (g.title ILIKE $1 OR COALESCE(g.username, '') ILIKE $1 OR g.telegram_chat_id ILIKE $1 OR g.id::text = $2)
                `,
                [likeParam, cleanQ]
              ),
              pool.query(
                `
                SELECT
                  g.id,
                  g.telegram_chat_id,
                  g.title,
                  g.username,
                  g.member_count,
                  g.all_time_rank,
                  g.all_time_score::float AS all_time_score,
                  g.xp,
                  g.level,
                  COALESCE(ds.message_count, 0)::int AS messages_today,
                  COALESCE(ws.message_count, 0)::int AS messages_this_week
                FROM groups g
                LEFT JOIN daily_scores ds ON ds.group_id = g.id AND ds.score_date = $3
                LEFT JOIN weekly_scores ws ON ws.group_id = g.id AND ws.score_week = $4
                WHERE g.is_active = true
                  AND (g.title ILIKE $1 OR COALESCE(g.username, '') ILIKE $1 OR g.telegram_chat_id ILIKE $1 OR g.id::text = $2)
                ORDER BY g.all_time_score DESC, g.member_count DESC
                LIMIT $5 OFFSET $6
                `,
                [likeParam, cleanQ, periods.scoreDate, periods.scoreWeek, pageSize, offset]
              ),
            ])
          : Promise.resolve([
              { rows: [{ total_count: 0 }] },
              { rows: [] },
            ]);

      const fetchUsers =
        type === 'all' || type === 'users'
          ? Promise.all([
              pool.query(
                `
                ${USER_AGGREGATION_CTE}
                SELECT COUNT(*)::int AS total_count
                FROM ranked
                WHERE (
                  COALESCE(username, '') ILIKE $1
                  OR COALESCE(first_name, '') ILIKE $1
                  OR COALESCE(last_name, '') ILIKE $1
                  OR TRIM(COALESCE(first_name, '') || ' ' || COALESCE(last_name, '')) ILIKE $1
                  OR telegram_user_id ILIKE $1
                )
                `,
                [likeParam]
              ),
              pool.query(
                `
                ${USER_AGGREGATION_CTE}
                SELECT
                  global_rank AS rank,
                  telegram_user_id,
                  username,
                  first_name,
                  last_name,
                  messages,
                  xp,
                  level,
                  ranking_score::float AS ranking_score,
                  primary_group_id,
                  primary_group_title
                FROM ranked
                WHERE (
                  COALESCE(username, '') ILIKE $1
                  OR COALESCE(first_name, '') ILIKE $1
                  OR COALESCE(last_name, '') ILIKE $1
                  OR TRIM(COALESCE(first_name, '') || ' ' || COALESCE(last_name, '')) ILIKE $1
                  OR telegram_user_id ILIKE $1
                )
                ORDER BY global_rank ASC
                LIMIT $2 OFFSET $3
                `,
                [likeParam, pageSize, offset]
              ),
            ])
          : Promise.resolve([
              { rows: [{ total_count: 0 }] },
              { rows: [] },
            ]);

      const [[groupCountRes, groupRowsRes], [userCountRes, userRowsRes]] = await Promise.all([
        fetchGroups,
        fetchUsers,
      ]);

      const gTotal = Number(groupCountRes.rows[0]?.total_count ?? 0);
      const uTotal = Number(userCountRes.rows[0]?.total_count ?? 0);

      res.json({
        ok: true,
        query: q,
        type,
        page,
        pageSize,
        groups: {
          totalCount: gTotal,
          totalPages: Math.max(1, Math.ceil(gTotal / pageSize)),
          items: groupRowsRes.rows.map((row: Record<string, unknown>, idx: number) => ({
            id: Number(row.id),
            telegramChatId: String(row.telegram_chat_id),
            title: String(row.title),
            username: row.username ? String(row.username) : null,
            memberCount: Number(row.member_count ?? 0),
            rank: row.all_time_rank ? Number(row.all_time_rank) : idx + 1,
            activityScore: Number(row.all_time_score ?? 0),
            messagesToday: Number(row.messages_today ?? 0),
            messagesThisWeek: Number(row.messages_this_week ?? 0),
            level: Number(row.level ?? 1),
          })),
        },
        users: {
          totalCount: uTotal,
          totalPages: Math.max(1, Math.ceil(uTotal / pageSize)),
          items: userRowsRes.rows.map((row: Record<string, unknown>) => {
            const tgId = String(row.telegram_user_id);
            const uname = row.username ? String(row.username) : null;
            return {
              rank: Number(row.rank),
              telegramUserId: tgId,
              displayName: buildDisplayName(
                row.first_name ? String(row.first_name) : null,
                row.last_name ? String(row.last_name) : null,
                uname,
                tgId
              ),
              username: uname,
              messages: Number(row.messages ?? 0),
              xp: Number(row.xp ?? 0),
              level: Number(row.level ?? 1),
              rankingScore: Number(row.ranking_score ?? 0),
              primaryGroupId: row.primary_group_id ? Number(row.primary_group_id) : null,
              primaryGroupTitle: row.primary_group_title ? String(row.primary_group_title) : null,
            };
          }),
        },
      });
    } catch (error) {
      console.error('[LiveSearch] Error:', error);
      res.status(500).json({ ok: false, error: 'Search query failed.' });
    }
  });

  // ============================================================
  // 7. GLOBAL STATS TELEMETRY (Database-Backed Breakdown)
  // ============================================================
  app.get('/api/live/global-stats', async (_req, res) => {
    try {
      const periods = getPeriodKeys(new Date());
      const [totalsRes, historyRes, countryRes, rejectionRes] = await Promise.all([
        pool.query(
          `
          SELECT
            (SELECT COUNT(*)::int FROM groups) AS registered_groups,
            (SELECT COUNT(*)::int FROM groups WHERE is_active = true) AS active_groups,
            (SELECT COALESCE(SUM(member_count), 0)::int FROM groups WHERE is_active = true) AS total_group_members,
            (SELECT COALESCE(SUM(total_verified_events), 0)::int FROM groups) AS total_verified_events,
            (SELECT COALESCE(SUM(message_count), 0)::int FROM daily_scores) AS daily_scores_sum,
            (SELECT COALESCE(SUM(message_count), 0)::int FROM daily_scores WHERE score_date = $1) AS messages_today,
            (SELECT COALESCE(SUM(message_count), 0)::int FROM weekly_scores WHERE score_week = $2) AS messages_this_week,
            (SELECT COALESCE(SUM(message_count), 0)::int FROM daily_scores WHERE score_date >= TO_CHAR((NOW() AT TIME ZONE 'UTC') - INTERVAL '6 days', 'YYYY-MM-DD')) AS messages_last_7d_ds,
            (SELECT COALESCE(SUM(message_count), 0)::int FROM monthly_scores WHERE score_month = $3) AS messages_this_month,
            (SELECT COALESCE(SUM(rejected_spam_count), 0)::int FROM daily_scores WHERE score_date = $1) AS spam_blocked_today,
            (SELECT COUNT(*)::int FROM channels WHERE is_active = true) AS registered_channels,
            (SELECT COUNT(*)::int FROM broadcast_jobs) AS broadcast_jobs
          `,
          [periods.scoreDate, periods.scoreWeek, periods.scoreMonth]
        ),
        pool.query(
          `
          SELECT
            score_date,
            COALESCE(SUM(message_count), 0)::int AS messages,
            COALESCE(SUM(active_participants), 0)::int AS active_participants,
            COALESCE(SUM(verified_joins), 0)::int AS joins,
            COALESCE(SUM(verified_leaves), 0)::int AS leaves,
            COALESCE(SUM(total_score), 0)::float AS total_score
          FROM daily_scores
          GROUP BY score_date
          ORDER BY score_date DESC
          LIMIT 14
          `
        ),
        pool.query(
          `
          SELECT
            COALESCE(NULLIF(BTRIM(country_code), ''), 'Global') AS region,
            COUNT(*)::int AS groups_count,
            COALESCE(SUM(member_count), 0)::int AS members_count,
            COALESCE(SUM(all_time_score), 0)::float AS score_sum
          FROM groups
          WHERE is_active = true
          GROUP BY 1
          ORDER BY groups_count DESC, score_sum DESC
          LIMIT 10
          `
        ),
        pool.query(
          `
          SELECT
            COUNT(*) FILTER (WHERE is_accepted = true)::int AS accepted_events,
            COUNT(*) FILTER (WHERE is_accepted = false)::int AS rejected_events
          FROM activity_events
          `
        ),
      ]);

      const t = totalsRes.rows[0] || {};
      const rej = rejectionRes.rows[0] || {};

      const userTotalsRes = await pool.query(`
        SELECT
          (SELECT COUNT(DISTINCT telegram_user_id)::int FROM (
            SELECT telegram_user_id FROM group_members WHERE is_bot = false
            UNION SELECT telegram_user_id FROM group_user_stats
            UNION SELECT telegram_user_id FROM tg_user_profiles
            UNION SELECT telegram_user_id FROM telegram_users
          ) u) AS registered_users,
          (SELECT COUNT(DISTINCT telegram_user_id)::int FROM (
            SELECT telegram_user_id FROM group_members WHERE is_bot = false AND last_seen_at >= NOW() - INTERVAL '7 days'
            UNION SELECT telegram_user_id FROM group_user_stats WHERE last_active_at >= NOW() - INTERVAL '7 days'
            UNION SELECT telegram_user_id FROM telegram_users WHERE last_interaction_at >= NOW() - INTERVAL '7 days'
          ) au) AS active_users
      `);
      const u = userTotalsRes.rows[0] || {};

      res.json({
        ok: true,
        periods,
        totals: {
          registeredGroups: Number(t.registered_groups ?? 0),
          activeGroups: Number(t.active_groups ?? 0),
          registeredUsers: Number(u.registered_users ?? 0),
          activeUsers: Number(u.active_users ?? 0),
          totalMessages: Math.max(Number(t.total_verified_events ?? 0), Number(t.daily_scores_sum ?? 0)),
          messagesToday: Number(t.messages_today ?? 0),
          messagesThisWeek: Math.max(Number(t.messages_this_week ?? 0), Number(t.messages_last_7d_ds ?? 0)),
          messagesThisMonth: Number(t.messages_this_month ?? 0),
          totalGroupMembers: Number(t.total_group_members ?? 0),
          spamBlockedToday: Number(t.spam_blocked_today ?? 0),
          registeredChannels: Number(t.registered_channels ?? 0),
          broadcastJobs: Number(t.broadcast_jobs ?? 0),
          acceptedEvents: Number(rej.accepted_events ?? 0),
          rejectedEvents: Number(rej.rejected_events ?? 0),
          totalCommands: BOT_COMMAND_REGISTRY.length,
        },
        dailyHistory: [...historyRes.rows]
          .reverse()
          .map((r: Record<string, unknown>) => ({
            date: String(r.score_date),
            messages: Number(r.messages ?? 0),
            activeParticipants: Number(r.active_participants ?? 0),
            joins: Number(r.joins ?? 0),
            leaves: Number(r.leaves ?? 0),
            totalScore: Number(r.total_score ?? 0),
          })),
        regionBreakdown: countryRes.rows.map((r: Record<string, unknown>) => ({
          region: String(r.region),
          groupsCount: Number(r.groups_count ?? 0),
          membersCount: Number(r.members_count ?? 0),
          scoreSum: Number(r.score_sum ?? 0),
        })),
        commandInventory: getCommandInventorySummary(),
      });
    } catch (error) {
      console.error('[LiveGlobalStats] Error:', error);
      res.status(500).json({ ok: false, error: 'Unable to load global statistics.' });
    }
  });

  // ============================================================
  // 8. AI ACTIVITY RECAPS (Live PostgreSQL Grounded + Gemini Synthesis)
  // ============================================================
  async function buildAiRecapPayload(forceGenerate: boolean) {
    const periods = getPeriodKeys(new Date());
    const [topGroupsRes, topUsersRes, statsRes] = await Promise.all([
      pool.query(
        `
        SELECT
          g.id, g.title, g.username, g.member_count, g.all_time_rank,
          g.all_time_score::float AS all_time_score,
          COALESCE(ds.message_count, 0)::int AS messages_today,
          COALESCE(ws.message_count, 0)::int AS messages_this_week
        FROM groups g
        LEFT JOIN daily_scores ds ON ds.group_id = g.id AND ds.score_date = $1
        LEFT JOIN weekly_scores ws ON ws.group_id = g.id AND ws.score_week = $2
        WHERE g.is_active = true
        ORDER BY g.all_time_score DESC
        LIMIT 5
        `,
        [periods.scoreDate, periods.scoreWeek]
      ),
      pool.query(
        `
        ${USER_AGGREGATION_CTE}
        SELECT
          global_rank AS rank, telegram_user_id, username, first_name, last_name,
          messages, xp, level, ranking_score::float AS ranking_score, primary_group_title
        FROM ranked
        ORDER BY global_rank ASC
        LIMIT 5
        `
      ),
      pool.query(
        `
        SELECT
          (SELECT COUNT(*)::int FROM groups WHERE is_active = true) AS active_groups,
          (SELECT COALESCE(SUM(message_count), 0)::int FROM daily_scores WHERE score_date = $1) AS messages_today,
          GREATEST(
            (SELECT COALESCE(SUM(message_count), 0)::int FROM weekly_scores WHERE score_week = $2),
            (SELECT COALESCE(SUM(message_count), 0)::int FROM daily_scores WHERE score_date >= TO_CHAR((NOW() AT TIME ZONE 'UTC') - INTERVAL '6 days', 'YYYY-MM-DD'))
          )::int AS messages_this_week,
          (SELECT COALESCE(SUM(total_verified_events), 0)::int FROM groups) AS total_messages
        `,
        [periods.scoreDate, periods.scoreWeek]
      ),
    ]);

    const s = statsRes.rows[0] || {};
    const topGroups = topGroupsRes.rows.map((r: Record<string, unknown>, idx: number) => ({
      id: Number(r.id),
      rank: Number(r.all_time_rank ?? idx + 1),
      title: String(r.title),
      username: r.username ? String(r.username) : null,
      memberCount: Number(r.member_count ?? 0),
      activityScore: Number(r.all_time_score ?? 0),
      messagesToday: Number(r.messages_today ?? 0),
      messagesThisWeek: Number(r.messages_this_week ?? 0),
    }));

    const topUsers = topUsersRes.rows.map((r: Record<string, unknown>) => {
      const tgId = String(r.telegram_user_id);
      const uname = r.username ? String(r.username) : null;
      return {
        rank: Number(r.rank),
        telegramUserId: tgId,
        displayName: buildDisplayName(
          r.first_name ? String(r.first_name) : null,
          r.last_name ? String(r.last_name) : null,
          uname,
          tgId
        ),
        username: uname,
        messages: Number(r.messages ?? 0),
        xp: Number(r.xp ?? 0),
        level: Number(r.level ?? 1),
        rankingScore: Number(r.ranking_score ?? 0),
        primaryGroupTitle: r.primary_group_title ? String(r.primary_group_title) : null,
      };
    });

    const deterministicSummary = [
      `Across ${Number(s.active_groups ?? 0)} active Telegram communities tracked by KRISH GROUP RANKING PRO, ${Number(s.messages_today ?? 0).toLocaleString()} verified messages were recorded today (${periods.scoreDate}) and ${Number(s.messages_this_week ?? 0).toLocaleString()} messages this week.`,
      topGroups[0]
        ? `${topGroups[0].title} holds Rank #${topGroups[0].rank} overall with ${topGroups[0].activityScore.toLocaleString()} points and ${topGroups[0].memberCount.toLocaleString()} members.`
        : 'Add @cchatfightbot to any Telegram group to track live rankings.',
      topUsers[0]
        ? `${topUsers[0].displayName} leads the global member standings at Lv.${topUsers[0].level} with ${topUsers[0].messages.toLocaleString()} messages and ${topUsers[0].rankingScore.toLocaleString()} ranking score.`
        : 'Active members earn XP and levels automatically with every message.',
    ].join(' ');

    if (!forceGenerate && aiRecapCache && aiRecapCache.expiresAt > Date.now()) {
      return {
        ...aiRecapCache.data,
        topGroups,
        topUsers,
        snapshot: {
          scoreDate: periods.scoreDate,
          scoreWeek: periods.scoreWeek,
          activeGroups: Number(s.active_groups ?? 0),
          messagesToday: Number(s.messages_today ?? 0),
          messagesThisWeek: Number(s.messages_this_week ?? 0),
          totalMessages: Number(s.total_messages ?? 0),
        },
      };
    }

    let narrative = deterministicSummary;
    let modelUsed: string | null = null;
    let geminiStatus: 'generated' | 'fallback_db' = 'fallback_db';

    if (forceGenerate && isGeminiApiKeyConfigured()) {
      try {
        const apiKey = process.env.GEMINI_API_KEY!.trim();
        const ai = new GoogleGenAI({
          apiKey,
          httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
        });
        const prompt = [
          'Write a crisp, insightful 3-sentence activity recap for the KRISH GROUP RANKING PRO Telegram community portal.',
          'ONLY reference the exact numbers provided below. Do not invent any names or numbers.',
          `Active groups: ${Number(s.active_groups ?? 0)}, Messages today: ${Number(s.messages_today ?? 0)}, Messages this week: ${Number(s.messages_this_week ?? 0)}, Total cumulative messages: ${Number(s.total_messages ?? 0)}.`,
          `Top groups: ${topGroups.map((g) => `#${g.rank} ${g.title} (${g.activityScore} pts, ${g.messagesToday} today)`).join('; ')}.`,
          `Top users: ${topUsers.map((u) => `#${u.rank} ${u.displayName} (Lv.${u.level}, ${u.messages} msgs, ${u.rankingScore} score)`).join('; ')}.`,
        ].join('\n');

        const { response, model } = await generateContentWithFallback({
          ai,
          contents: prompt,
          channel: 'live_portal_recap',
          feature: 'activity_recap',
        });
        if (response.text && response.text.trim()) {
          narrative = response.text.trim();
          modelUsed = model;
          geminiStatus = 'generated';
        }
      } catch (err) {
        console.warn('[LiveAiRecap] Gemini fallback to DB narrative:', err instanceof Error ? err.message : err);
      }
    }

    const result = {
      ok: true,
      generatedAt: new Date().toISOString(),
      model: modelUsed,
      source: geminiStatus,
      narrative,
      snapshot: {
        scoreDate: periods.scoreDate,
        scoreWeek: periods.scoreWeek,
        activeGroups: Number(s.active_groups ?? 0),
        messagesToday: Number(s.messages_today ?? 0),
        messagesThisWeek: Number(s.messages_this_week ?? 0),
        totalMessages: Number(s.total_messages ?? 0),
      },
      topGroups,
      topUsers,
    };

    aiRecapCache = {
      expiresAt: Date.now() + AI_RECAP_CACHE_TTL_MS,
      data: result,
    };

    return result;
  }

  app.get('/api/live/ai-recap', async (_req, res) => {
    try {
      const payload = await buildAiRecapPayload(false);
      res.json(payload);
    } catch (error) {
      console.error('[LiveAiRecap GET] Error:', error);
      res.status(500).json({ ok: false, error: 'Unable to load activity recap.' });
    }
  });

  app.post('/api/live/ai-recap', aiRecapLimiter, async (_req, res) => {
    try {
      const payload = await buildAiRecapPayload(true);
      res.json(payload);
    } catch (error) {
      console.error('[LiveAiRecap POST] Error:', error);
      res.status(500).json({ ok: false, error: 'Unable to generate AI activity recap.' });
    }
  });

  // ============================================================
  // 9. LIVE COMMAND INVENTORY, CATEGORIES & EXPORT ENDPOINTS
  // ============================================================
  app.get('/api/live/commands/inventory', optionalAuth, (req: AuthRequest, res) => {
    try {
      const isAdmin = req.profile?.role === 'admin';
      const publicOnly = !isAdmin || String(req.query.scope || '').toLowerCase() === 'public';
      const q = String(req.query.q || '').trim().toLowerCase().replace(/^\//, '');
      const category = String(req.query.category || '').trim();
      const status = String(req.query.status || '').trim();
      const page = sanitizePositiveInt(req.query.page, 1, 1, 200);
      const pageSize = sanitizePositiveInt(req.query.pageSize, 50, 1, 200);

      let records = buildFullCommandInventory().filter((r) =>
        publicOnly ? r.access === 'public' : true
      );
      if (q) {
        records = records.filter(
          (r) =>
            r.command.includes(q) ||
            r.description.toLowerCase().includes(q) ||
            r.category18.toLowerCase().includes(q)
        );
      }
      if (category) {
        records = records.filter((r) => r.category18 === category);
      }
      if (status) {
        records = records.filter((r) => r.implementationStatus === status);
      }

      const totalCount = records.length;
      const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
      const safePage = Math.min(page, totalPages);
      const items = records.slice((safePage - 1) * pageSize, safePage * pageSize);

      res.json({
        ok: true,
        scope: publicOnly ? 'public' : 'full',
        summary: getCommandInventorySummary(),
        categories: getNonEmptyCategories18(publicOnly).map((c) => ({
          index: c.index,
          name: c.name,
          count: c.commands.length,
        })),
        page: safePage,
        pageSize,
        totalCount,
        totalPages,
        items,
      });
    } catch (error) {
      console.error('[LiveCommandInventory] Error:', error);
      res.status(500).json({ ok: false, error: 'Unable to load command inventory.' });
    }
  });

  app.get('/api/live/commands/export', optionalAuth, (req: AuthRequest, res) => {
    try {
      const isAdmin = req.profile?.role === 'admin';
      const publicOnly = !isAdmin || String(req.query.scope || '').toLowerCase() !== 'full';
      const format = String(req.query.format || 'csv').toLowerCase() === 'txt' ? 'txt' : 'csv';
      const stamp = new Date().toISOString().slice(0, 10);
      if (format === 'txt') {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="krish-command-inventory-${stamp}.txt"`
        );
        return res.send(generateCommandInventoryTxt(publicOnly));
      }
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="krish-command-inventory-${stamp}.csv"`
      );
      return res.send(generateCommandInventoryCsv(publicOnly));
    } catch (error) {
      console.error('[LiveCommandExport] Error:', error);
      res.status(500).json({ ok: false, error: 'Unable to export command inventory.' });
    }
  });

  app.get('/api/admin/commands/audit', requireAuth, requireAdmin, async (_req, res) => {
    try {
      const report = await runAutomatedCommandAudit();
      res.json({ ok: true, report });
    } catch (error) {
      console.error('[AdminCommandAudit] Error:', error);
      res.status(500).json({ ok: false, error: 'Unable to run command audit.' });
    }
  });

  // ============================================================
  // 10. ECOSYSTEM PRO API ENDPOINTS (Group Studio Goals, Daily Drop,
  //     AI Insights, Wrapped 2026, Shareable User Profile Card PNG)
  // ============================================================

  app.put('/api/live/groups/:id/goals', requireAuth, async (req: AuthRequest, res) => {
    const groupId = Number(req.params.id);
    if (!Number.isInteger(groupId) || groupId <= 0) {
      res.status(400).json({ ok: false, error: 'Invalid group ID.' });
      return;
    }

    const dailyTargetRaw = Number(req.body?.dailyTarget);
    const weeklyTargetRaw = Number(req.body?.weeklyTarget);
    const dailyTarget = Number.isFinite(dailyTargetRaw) ? Math.max(10, Math.min(500_000, Math.trunc(dailyTargetRaw))) : null;
    const weeklyTarget = Number.isFinite(weeklyTargetRaw) ? Math.max(50, Math.min(2_000_000, Math.trunc(weeklyTargetRaw))) : null;

    if (!dailyTarget && !weeklyTarget) {
      res.status(400).json({ ok: false, error: 'Provide a valid dailyTarget or weeklyTarget.' });
      return;
    }

    try {
      const groupRes = await pool.query<{
        id: number;
        telegram_chat_id: string;
        registered_by_uid: string | null;
      }>(`SELECT id, telegram_chat_id, registered_by_uid FROM groups WHERE id = $1 LIMIT 1`, [groupId]);

      const groupRow = groupRes.rows[0];
      if (!groupRow) {
        res.status(404).json({ ok: false, error: 'Group not found.' });
        return;
      }

      const isAdmin = req.profile?.role === 'admin';
      const isCreator = Boolean(groupRow.registered_by_uid && groupRow.registered_by_uid === req.profile?.uid);
      let isGroupAdmin = false;
      if (!isAdmin && !isCreator && req.profile?.telegramUserId) {
        const memRes = await pool.query<{ is_admin: boolean }>(
          `SELECT is_admin FROM group_members WHERE group_id = $1 AND telegram_user_id = $2 LIMIT 1`,
          [groupId, req.profile.telegramUserId]
        );
        isGroupAdmin = Boolean(memRes.rows[0]?.is_admin);
      }

      if (!isAdmin && !isCreator && !isGroupAdmin) {
        res.status(403).json({ ok: false, error: 'Only platform admins or group owners can update studio goals.' });
        return;
      }

      if (dailyTarget) {
        await pool.query(
          `INSERT INTO group_studio_goals (group_id, telegram_chat_id, goal_type, target_value, updated_by_user_id, updated_at)
           VALUES ($1, $2, 'daily_messages', $3, $4, NOW())
           ON CONFLICT (group_id, goal_type) DO UPDATE SET
             target_value = EXCLUDED.target_value,
             updated_by_user_id = EXCLUDED.updated_by_user_id,
             updated_at = NOW()`,
          [groupId, groupRow.telegram_chat_id, dailyTarget, req.profile?.uid ?? null]
        );
      }
      if (weeklyTarget) {
        await pool.query(
          `INSERT INTO group_studio_goals (group_id, telegram_chat_id, goal_type, target_value, updated_by_user_id, updated_at)
           VALUES ($1, $2, 'weekly_messages', $3, $4, NOW())
           ON CONFLICT (group_id, goal_type) DO UPDATE SET
             target_value = EXCLUDED.target_value,
             updated_by_user_id = EXCLUDED.updated_by_user_id,
             updated_at = NOW()`,
          [groupId, groupRow.telegram_chat_id, weeklyTarget, req.profile?.uid ?? null]
        );
      }

      await writeAuditLog({
        actorUid: req.profile?.uid ?? null,
        actorEmail: req.profile?.email ?? null,
        action: 'update_group_studio_goals',
        targetType: 'group',
        targetId: String(groupId),
        status: 'success',
        details: { dailyTarget, weeklyTarget },
      });

      res.json({ ok: true, groupId, dailyTarget, weeklyTarget });
    } catch (error) {
      console.error('[GroupStudioGoals] Error:', error);
      res.status(500).json({ ok: false, error: 'Unable to update group studio goals.' });
    }
  });

  app.get('/api/live/daily-drop', async (req, res) => {
    try {
      const dateParam = typeof req.query.date === 'string' ? req.query.date.trim() : null;
      const report = await getOrBuildDailyDropReport({
        date: dateParam,
        persistSnapshot: true,
      });
      res.json(report);
    } catch (error) {
      console.error('[LiveDailyDrop] Error:', error);
      res.status(500).json({ ok: false, error: 'Unable to load Daily Drop report.' });
    }
  });

  app.get('/api/live/ai-insights', optionalAuth, async (req: AuthRequest, res) => {
    try {
      const groupIdRaw = req.query.groupId ? Number(req.query.groupId) : null;
      const groupId = groupIdRaw && Number.isInteger(groupIdRaw) && groupIdRaw > 0 ? groupIdRaw : null;
      const requestedTgId =
        typeof req.query.telegramUserId === 'string' && req.query.telegramUserId.trim()
          ? req.query.telegramUserId.trim()
          : req.profile?.telegramUserId ?? null;
      const langParam = String(req.query.lang || '').toLowerCase();
      const lang: SupportedLang =
        langParam === 'hi'
          ? 'hi'
          : langParam === 'en'
            ? 'en'
            : requestedTgId
              ? await getUserLanguage(requestedTgId)
              : 'en';

      const report = await buildVerifiedAiInsightsReport({
        groupId,
        telegramUserId: requestedTgId,
        generateNarrative: false,
        lang,
        actorUid: req.profile?.uid ?? null,
      });
      res.json(report);
    } catch (error) {
      console.error('[LiveAiInsights GET] Error:', error);
      res.status(500).json({ ok: false, error: 'Unable to load AI Insights.' });
    }
  });

  app.post('/api/live/ai-insights', aiRecapLimiter, optionalAuth, async (req: AuthRequest, res) => {
    try {
      const bodyGroup = req.body?.groupId ? Number(req.body.groupId) : null;
      const queryGroup = req.query.groupId ? Number(req.query.groupId) : null;
      const groupId =
        (bodyGroup && Number.isInteger(bodyGroup) && bodyGroup > 0 ? bodyGroup : null) ||
        (queryGroup && Number.isInteger(queryGroup) && queryGroup > 0 ? queryGroup : null);

      const requestedTgId =
        (typeof req.body?.telegramUserId === 'string' && req.body.telegramUserId.trim()) ||
        (typeof req.query.telegramUserId === 'string' && req.query.telegramUserId.trim()) ||
        req.profile?.telegramUserId ||
        null;

      const langRaw = String(req.body?.lang || req.query.lang || '').toLowerCase();
      const lang: SupportedLang =
        langRaw === 'hi'
          ? 'hi'
          : langRaw === 'en'
            ? 'en'
            : requestedTgId
              ? await getUserLanguage(requestedTgId)
              : 'en';

      const report = await buildVerifiedAiInsightsReport({
        groupId,
        telegramUserId: requestedTgId,
        generateNarrative: true,
        lang,
        actorUid: req.profile?.uid ?? null,
      });
      res.json(report);
    } catch (error) {
      console.error('[LiveAiInsights POST] Error:', error);
      res.status(500).json({ ok: false, error: 'Unable to generate AI Insights.' });
    }
  });

  app.get('/api/live/wrapped-2026', optionalAuth, async (req: AuthRequest, res) => {
    try {
      const modeParam = String(req.query.mode || 'group').toLowerCase();
      const tgId =
        (typeof req.query.telegramUserId === 'string' && req.query.telegramUserId.trim()) ||
        (modeParam === 'user' ? req.profile?.telegramUserId ?? null : null);
      const groupIdRaw = req.query.groupId ? Number(req.query.groupId) : null;
      const groupId = groupIdRaw && Number.isInteger(groupIdRaw) && groupIdRaw > 0 ? groupIdRaw : null;

      const mode: 'group' | 'user' = modeParam === 'user' && tgId ? 'user' : 'group';
      const data = await buildWrapped2026Data({ mode, groupId, telegramUserId: tgId });
      if (!data) {
        res.status(404).json({ ok: false, error: 'No Wrapped 2026 stats found for this target yet.' });
        return;
      }
      res.json({ ok: true, wrapped: data });
    } catch (error) {
      console.error('[LiveWrapped2026] Error:', error);
      res.status(500).json({ ok: false, error: 'Unable to load Wrapped 2026 report.' });
    }
  });

  app.get('/api/live/wrapped-2026/card.png', optionalAuth, async (req: AuthRequest, res) => {
    try {
      const modeParam = String(req.query.mode || 'group').toLowerCase();
      const tgId =
        (typeof req.query.telegramUserId === 'string' && req.query.telegramUserId.trim()) ||
        (modeParam === 'user' ? req.profile?.telegramUserId ?? null : null);
      const groupIdRaw = req.query.groupId ? Number(req.query.groupId) : null;
      const groupId = groupIdRaw && Number.isInteger(groupIdRaw) && groupIdRaw > 0 ? groupIdRaw : null;

      const mode: 'group' | 'user' = modeParam === 'user' && tgId ? 'user' : 'group';
      const data = await buildWrapped2026Data({ mode, groupId, telegramUserId: tgId });
      if (!data) {
        res.status(404).json({ ok: false, error: 'Wrapped 2026 target not found.' });
        return;
      }
      const pngBuffer = await renderWrapped2026PngBuffer(data);
      const slug =
        data.mode === 'user'
          ? `user-${data.telegramUserId.replace(/[^a-zA-Z0-9_-]/g, '')}`
          : `group-${data.groupId}`;
      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Cache-Control', 'public, max-age=120');
      res.setHeader('Content-Disposition', `attachment; filename="krish-wrapped-2026-${slug}.png"`);
      res.send(pngBuffer);
    } catch (error) {
      console.error('[LiveWrapped2026CardPng] Error:', error);
      res.status(500).json({ ok: false, error: 'Unable to render Wrapped 2026 PNG.' });
    }
  });

  app.get('/api/live/users/:telegramUserId/card.png', async (req, res) => {
    try {
      const rawId = String(req.params.telegramUserId || '').trim();
      if (!rawId) {
        res.status(400).json({ ok: false, error: 'Telegram user ID is required.' });
        return;
      }

      const detailRes = await pool.query(
        `
        ${USER_AGGREGATION_CTE}
        SELECT *
        FROM ranked
        WHERE telegram_user_id = $1 OR LOWER(COALESCE(username, '')) = LOWER($2)
        LIMIT 1
        `,
        [rawId, rawId.replace(/^@/, '')]
      );
      const row = detailRes.rows[0] as Record<string, unknown> | undefined;
      if (!row) {
        res.status(404).json({ ok: false, error: 'User ranking record not found.' });
        return;
      }

      const rank = Number(row.global_rank ?? 1);
      const xp = Number(row.xp ?? 0);
      const level = Math.max(Number(row.level ?? 1), buildLevelFromXp(xp).level);
      const uname = row.username ? String(row.username) : null;
      const displayName = buildDisplayName(
        row.first_name ? String(row.first_name) : null,
        row.last_name ? String(row.last_name) : null,
        uname,
        String(row.telegram_user_id)
      );

      const png = await renderUserInfoCardPng({
        displayName,
        username: uname,
        telegramUserId: String(row.telegram_user_id),
        rankLabel: `#${rank}`,
        level,
        xp,
        coins: Number(row.coins ?? 0),
        messages: Number(row.messages ?? 0),
        streak: Number(row.streak_days ?? 0),
        statusLabel: (getTrophyTier(rank) ?? 'contender').toUpperCase(),
        groupTitle: row.primary_group_title ? String(row.primary_group_title) : undefined,
      });

      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Cache-Control', 'public, max-age=60');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="krish-profile-${String(row.telegram_user_id).replace(/[^a-zA-Z0-9_-]/g, '')}.png"`
      );
      res.send(png);
    } catch (error) {
      console.error('[LiveUserCardPng] Error:', error);
      res.status(500).json({ ok: false, error: 'Unable to render user ranking card.' });
    }
  });

  app.get('/api/live/users/:telegramUserId/history', async (req, res) => {
    try {
      const rawId = String(req.params.telegramUserId || '').trim();
      if (!rawId) {
        res.status(400).json({ ok: false, error: 'Telegram user ID is required.' });
        return;
      }

      const [dailyTimelineRes, groupTimelineRes] = await Promise.all([
        pool.query<{ day: string; messages: number }>(
          `
          SELECT TO_CHAR(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, COUNT(*)::int AS messages
          FROM retained_messages
          WHERE sender_telegram_id = $1 AND is_deleted = FALSE
          GROUP BY day
          ORDER BY day DESC
          LIMIT 14
          `,
          [rawId]
        ),
        pool.query<{
          group_id: number;
          group_title: string;
          messages_count: number;
          ranking_points: number;
          games_won: number;
          last_active_at: string | null;
        }>(
          `
          SELECT
            g.id AS group_id,
            g.title AS group_title,
            gus.messages_count::int,
            gus.ranking_points::int,
            gus.games_won::int,
            gus.last_active_at
          FROM group_user_stats gus
          INNER JOIN groups g ON g.id = gus.group_id
          WHERE gus.telegram_user_id = $1
          ORDER BY gus.messages_count DESC, gus.ranking_points DESC
          LIMIT 25
          `,
          [rawId]
        ),
      ]);

      res.json({
        ok: true,
        telegramUserId: rawId,
        dailyTimeline: [...dailyTimelineRes.rows].reverse().map((r) => ({
          date: r.day,
          messages: Number(r.messages),
        })),
        groupBreakdown: groupTimelineRes.rows.map((g) => ({
          groupId: Number(g.group_id),
          groupTitle: g.group_title,
          messagesCount: Number(g.messages_count),
          rankingPoints: Number(g.ranking_points),
          gamesWon: Number(g.games_won),
          lastActiveAt: g.last_active_at ? new Date(g.last_active_at).toISOString() : null,
        })),
      });
    } catch (error) {
      console.error('[LiveUserHistory] Error:', error);
      res.status(500).json({ ok: false, error: 'Unable to load user ranking history.' });
    }
  });
}
