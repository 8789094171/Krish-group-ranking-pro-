import { GoogleGenAI } from '@google/genai';
import { and, desc, eq, ilike, or, sql } from 'drizzle-orm';
import { createPool, db } from '../db/index.ts';
import {
  achievements,
  channels,
  dailyScores,
  groups,
  groupUserStats,
  monthlyScores,
  retainedMessages,
  telegramStarsPayments,
  tgSeasons,
  tgUserProfiles,
} from '../db/schema.ts';
import { generateContentWithFallback, isGeminiApiKeyConfigured } from './ai-telemetry.ts';
import { escapeHtml, getPeriodKeysUtc as getPeriodKeysUtcCore } from './bot-leaderboard.ts';
import {
  awardUserCoinsAndXp as awardUserCoinsAndXpCore,
  ensureTgUserProfile as ensureTgUserProfileCore,
} from './bot-ultimate-economy.ts';
import { isAuthorizedTelegramAdmin } from './broadcast.ts';
import type {
  BroadcastCommandMessage as TelegramMessage,
  TelegramCallbackQuery,
} from './broadcast-commands.ts';
import { isBotOwner } from './group-removal-system.ts';
import {
  answerTelegramCallbackQuery,
  isTelegramChatAdministrator,
  sendTelegramMessage,
} from './telegram.ts';
import {
  renderAiInsightsCardPng,
  renderCompareCardPng,
  renderGroupInfoCardPng,
  renderRankingsCardPng,
  renderTodayReportPng,
  renderUserInfoCardPng,
  renderWrappedStoryPng,
  sendPhotoWithTextFallback,
} from './visual-report-cards.ts';

function getPeriodKeysUtc() {
  const k = getPeriodKeysUtcCore();
  return { dayKey: k.scoreDate, weekKey: k.scoreWeek, monthKey: k.scoreMonth };
}

function ensureTgUserProfile(params: {
  telegramUserId: string;
  username: string | null;
  firstName: string;
}) {
  return ensureTgUserProfileCore({
    id: params.telegramUserId,
    username: params.username ?? undefined,
    first_name: params.firstName,
  });
}

function awardUserCoinsAndXp(params: {
  telegramUserId: string;
  username: string | null;
  firstName: string;
  coinsDelta: number;
  xpDelta: number;
  txType: string;
  description: string;
  txKey?: string;
  telegramChatId?: string;
}) {
  return awardUserCoinsAndXpCore({
    user: {
      id: params.telegramUserId,
      username: params.username ?? undefined,
      first_name: params.firstName,
    },
    coinsDelta: params.coinsDelta,
    xpDelta: params.xpDelta,
    txType: params.txType,
    description: params.description,
    txKey: params.txKey,
  });
}

export const ARENA_ANALYTICS_COMMAND_NAMES = new Set<string>([
  // Rankings extensions
  'toplanguages',
  'userrank',
  // Wrapped & Directory
  'wrapped',
  'directory',
  'discover',
  'searchgroups',
  // Arena, Seasons, Missions, XP Vault, Trophies, Rivals, Streaks
  'arena',
  'seasons',
  'missions',
  'dailymission',
  'weeklychest',
  'xpvault',
  'trophies',
  'rivals',
  'streakfreeze',
  'streakrescue',
  // AI Catch-Up, Recaps & Analytics
  'catchup',
  'recap',
  'recentrecaps',
  'aisummary',
  'aipersona',
  'aiinsights',
  // Group Studio 2.0
  'groupstudio',
  'topicrank',
  'milestones',
  'autogoals',
  'managedchannels',
  // Explorer & Search
  'explore',
  'search',
  'randomgroup',
  'myexplorer',
  'explorerprogress',
  // Passes, Gifting, Referrals, Spotlight & Pools
  'aipass',
  'arenapass',
  'networkpro',
  'gift',
  'referrals',
  'spotlight',
  'pool',
]);

export const PHOTO_REPORT_COMMAND_NAMES = new Set<string>([
  'rankings',
  'today',
  'userinfo',
  'groupinfo',
  'compare',
  'groupcompare',
]);

let arenaAnalyticsTablesPromise: Promise<void> | null = null;

export async function ensureArenaAnalyticsTables(): Promise<void> {
  if (!arenaAnalyticsTablesPromise) {
    arenaAnalyticsTablesPromise = (async () => {
      const pool = createPool();
      try {
        await pool.query('SELECT 1 FROM daily_drop_snapshots LIMIT 1');
        await pool.query('SELECT 1 FROM group_ai_recaps LIMIT 1');
        await pool.query('SELECT 1 FROM group_ai_personas LIMIT 1');
        await pool.query('SELECT 1 FROM group_studio_goals LIMIT 1');
        await pool.query('SELECT 1 FROM user_arena_rewards_state LIMIT 1');
        await pool.query('SELECT 1 FROM group_ai_pools LIMIT 1');
        return;
      } catch {
        // Fall through only if tables do not exist yet
      }
      await pool.query(`
        CREATE TABLE IF NOT EXISTS daily_drop_snapshots (
          id SERIAL PRIMARY KEY,
          snapshot_date TEXT NOT NULL,
          scope_key TEXT NOT NULL,
          group_id INTEGER REFERENCES groups(id) ON DELETE CASCADE,
          total_messages INTEGER NOT NULL DEFAULT 0,
          active_members INTEGER NOT NULL DEFAULT 0,
          top_member_name TEXT,
          top_member_count INTEGER NOT NULL DEFAULT 0,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE UNIQUE INDEX IF NOT EXISTS uq_daily_drop_date_scope
          ON daily_drop_snapshots (snapshot_date, scope_key);

        CREATE TABLE IF NOT EXISTS group_ai_recaps (
          id SERIAL PRIMARY KEY,
          group_id INTEGER REFERENCES groups(id) ON DELETE CASCADE,
          telegram_chat_id TEXT NOT NULL,
          recap_type TEXT NOT NULL DEFAULT 'recap',
          persona TEXT NOT NULL DEFAULT 'analyst',
          message_count INTEGER NOT NULL DEFAULT 0,
          summary_text TEXT NOT NULL,
          model_used TEXT,
          requested_by_user_id TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS idx_group_ai_recaps_chat
          ON group_ai_recaps (telegram_chat_id, created_at DESC);

        CREATE TABLE IF NOT EXISTS group_ai_personas (
          telegram_chat_id TEXT PRIMARY KEY,
          persona TEXT NOT NULL DEFAULT 'analyst',
          updated_by_user_id TEXT,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS group_studio_goals (
          id SERIAL PRIMARY KEY,
          group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
          telegram_chat_id TEXT NOT NULL,
          goal_type TEXT NOT NULL DEFAULT 'daily_messages',
          target_value INTEGER NOT NULL DEFAULT 500,
          auto_scale BOOLEAN NOT NULL DEFAULT TRUE,
          updated_by_user_id TEXT,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE UNIQUE INDEX IF NOT EXISTS uq_group_studio_goals_group_type
          ON group_studio_goals (group_id, goal_type);

        CREATE TABLE IF NOT EXISTS user_arena_rewards_state (
          telegram_user_id TEXT PRIMARY KEY,
          streak_freezes INTEGER NOT NULL DEFAULT 1,
          last_daily_mission_date TEXT,
          last_weekly_chest_key TEXT,
          last_streak_rescue_date TEXT,
          explored_group_ids TEXT NOT NULL DEFAULT '[]',
          referral_code TEXT,
          referred_by_user_id TEXT,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS group_ai_pools (
          group_id INTEGER PRIMARY KEY REFERENCES groups(id) ON DELETE CASCADE,
          telegram_chat_id TEXT NOT NULL,
          pool_coins INTEGER NOT NULL DEFAULT 0,
          contributors_count INTEGER NOT NULL DEFAULT 0,
          spotlight_until TIMESTAMPTZ,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);
    })().catch((err) => {
      arenaAnalyticsTablesPromise = null;
      throw err;
    });
  }
  await arenaAnalyticsTablesPromise;
}

function getAiClient(): GoogleGenAI | null {
  if (!isGeminiApiKeyConfigured()) return null;
  const apiKey = process.env.GEMINI_API_KEY!.trim();
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

function getAppBaseUrl(): string {
  return (process.env.APP_URL || process.env.PUBLIC_APP_URL || '').trim().replace(/\/+$/, '');
}

async function isGroupAdminOrOwner(chatId: number, userId: number): Promise<boolean> {
  if (await isBotOwner(userId).catch(() => false)) return true;
  if (await isAuthorizedTelegramAdmin(userId).catch(() => false)) return true;
  const tg = await isTelegramChatAdministrator(chatId, userId).catch(() => ({ isAdmin: false }));
  return Boolean(tg.isAdmin);
}

async function getOrCreateUserArenaState(telegramUserId: string): Promise<{
  telegram_user_id: string;
  streak_freezes: number;
  last_daily_mission_date: string | null;
  last_weekly_chest_key: string | null;
  last_streak_rescue_date: string | null;
  explored_group_ids: string;
  referral_code: string;
  referred_by_user_id: string | null;
}> {
  await ensureArenaAnalyticsTables();
  const pool = createPool();
  const refCode = `KRISH${telegramUserId.slice(-6)}`;
  const res = await pool.query(
    `INSERT INTO user_arena_rewards_state (telegram_user_id, streak_freezes, referral_code)
     VALUES ($1, 1, $2)
     ON CONFLICT (telegram_user_id) DO UPDATE SET updated_at = NOW()
     RETURNING *`,
    [telegramUserId, refCode]
  );
  return res.rows[0];
}

function parseExploredIds(raw: string | null | undefined): number[] {
  try {
    const arr = JSON.parse(raw || '[]');
    return Array.isArray(arr) ? arr.map(Number).filter((n) => Number.isInteger(n) && n > 0) : [];
  } catch {
    return [];
  }
}

async function getGroupRankPosition(groupId: number): Promise<number | null> {
  const pool = createPool();
  const res = await pool.query<{ pos: number }>(
    `SELECT pos FROM (
       SELECT id, ROW_NUMBER() OVER (ORDER BY all_time_score DESC, member_count DESC, id ASC)::int AS pos
       FROM groups
       WHERE is_active = TRUE
     ) ranked
     WHERE id = $1`,
    [groupId]
  );
  return res.rows[0]?.pos ?? null;
}

async function getGroupGlobalCount(): Promise<number> {
  const pool = createPool();
  const res = await pool.query<{ cnt: number }>(
    `SELECT COUNT(*)::int AS cnt FROM groups WHERE is_active = TRUE`
  );
  return Number(res.rows[0]?.cnt ?? 0);
}

// ============================================================
// PHOTO-UPGRADED COMMANDS (6 + /wrapped + /aiinsights = 8 total with /event)
// ============================================================

export async function handlePhotoReportCommand(params: {
  updateId: number;
  command: string;
  rawArgsText: string;
  args: string[];
  message: TelegramMessage;
  ensureGroupRegistered: (chat: TelegramMessage['chat']) => Promise<typeof groups.$inferSelect | null>;
}): Promise<{ handled: boolean; failed: boolean; reason: string; command: string; replyMessageId?: number }> {
  const { command, args, message } = params;
  const chatId = message.chat.id;
  const from = message.from;
  const isGroup = message.chat.type === 'group' || message.chat.type === 'supergroup';
  const keys = getPeriodKeysUtc();

  await ensureArenaAnalyticsTables();

  // 1. /rankings — Real PostgreSQL Leaderboard PNG + Text Fallback
  if (command === 'rankings') {
    const periodArg = (args[0] || '').toLowerCase();
    const period: 'overall' | 'today' | 'week' | 'month' =
      periodArg === 'today' || periodArg === 'daily'
        ? 'today'
        : periodArg === 'week' || periodArg === 'weekly'
          ? 'week'
          : periodArg === 'month' || periodArg === 'monthly'
            ? 'month'
            : 'overall';

    if (isGroup) {
      const group = await params.ensureGroupRegistered(message.chat);
      if (group) {
        const topMembers = await db
          .select()
          .from(groupUserStats)
          .where(eq(groupUserStats.groupId, group.id))
          .orderBy(desc(groupUserStats.messagesCount), desc(groupUserStats.rankingPoints))
          .limit(10);

        const groupRank = await getGroupRankPosition(group.id);
        const periodTitle =
          period === 'today'
            ? "TODAY'S LEADERBOARD"
            : period === 'week'
              ? 'WEEKLY LEADERBOARD'
              : period === 'month'
                ? 'MONTHLY LEADERBOARD'
                : 'OVERALL LEADERBOARD';

        const rows = topMembers.map((m, idx) => ({
          rank: idx + 1,
          name: m.firstName || m.username || `User ${m.telegramUserId}`,
          subtitle: m.username ? `@${m.username}` : `${m.rankingPoints} pts`,
          metricValue: `${Number(m.messagesCount).toLocaleString('en-US')} msgs`,
          metricLabel: `${Number(m.rankingPoints).toLocaleString('en-US')} pts`,
        }));

        const captionLines =
          rows.length > 0
            ? rows
                .slice(0, 8)
                .map(
                  (r) =>
                    `<b>#${r.rank}</b> ${escapeHtml(r.name)} — <b>${escapeHtml(r.metricValue)}</b>`
                )
                .join('\n')
            : 'No recorded group member messages yet.';

        const caption =
          `🏆 <b>${escapeHtml(group.title)} — ${periodTitle}</b>\n` +
          `${groupRank ? `🌍 Global Group Rank: <b>#${groupRank}</b>\n` : ''}\n` +
          `${captionLines}`;

        const delivery = await sendPhotoWithTextFallback({
          chatId,
          replyToMessageId: message.message_id,
          filename: `rankings_${group.id}_${period}.png`,
          caption,
          fallbackText: caption,
          renderPng: () =>
            renderRankingsCardPng({
              title: periodTitle,
              subtitle: `${group.title} • Global Rank ${groupRank ? `#${groupRank}` : 'Unranked'}`,
              badgeText: period.toUpperCase(),
              rows,
              footerLeft: `Active Members Tracked: ${topMembers.length}`,
            }),
          replyMarkup: {
            inline_keyboard: [
              [
                { text: period === 'today' ? '• Today •' : 'Today', callback_data: `rk:period:${group.id}:today:1` },
                { text: period === 'week' ? '• Weekly •' : 'Weekly', callback_data: `rk:period:${group.id}:week:1` },
                { text: period === 'overall' ? '• Overall •' : 'Overall', callback_data: `rk:period:${group.id}:overall:1` },
              ],
            ],
          },
        });
        return {
          handled: delivery.ok,
          failed: !delivery.ok,
          reason: delivery.ok
            ? delivery.usedPhoto
              ? 'rankings_photo_sent'
              : 'rankings_text_sent'
            : `rankings_send_failed:${delivery.error || 'unknown'}`,
          command,
          replyMessageId: delivery.messageId,
        };
      }
    }

    // Global group leaderboard in DM or fallback
    const topGroups = await db
      .select()
      .from(groups)
      .where(eq(groups.isActive, true))
      .orderBy(desc(groups.allTimeScore), desc(groups.memberCount))
      .limit(10);

    const rows = topGroups.map((g, idx) => ({
      rank: idx + 1,
      name: g.title,
      subtitle: `${g.category || 'Community'} • ${Number(g.memberCount).toLocaleString('en-US')} members`,
      metricValue: `${Math.round(Number(g.allTimeScore || 0)).toLocaleString('en-US')} pts`,
      metricLabel: g.countryCode || 'GLOBAL',
    }));

    const captionLines =
      rows.length > 0
        ? rows.slice(0, 8).map((r) => `<b>#${r.rank}</b> ${escapeHtml(r.name)} — <b>${escapeHtml(r.metricValue)}</b>`).join('\n')
        : 'No verified active groups ranked yet.';

    const caption = `🏆 <b>KRISH GLOBAL GROUP RANKINGS</b>\n\n${captionLines}`;

    const delivery = await sendPhotoWithTextFallback({
      chatId,
      replyToMessageId: message.message_id,
      filename: `global_rankings_${period}.png`,
      caption,
      fallbackText: caption,
      renderPng: () =>
        renderRankingsCardPng({
          title: 'GLOBAL GROUP RANKINGS',
          subtitle: 'Verified KRISH Network Leaderboard',
          badgeText: 'GLOBAL TOP',
          rows,
        }),
    });
    return {
      handled: delivery.ok,
      failed: !delivery.ok,
      reason: delivery.ok
        ? delivery.usedPhoto
          ? 'global_rankings_photo_sent'
          : 'global_rankings_text_sent'
        : `global_rankings_send_failed:${delivery.error || 'unknown'}`,
      command,
      replyMessageId: delivery.messageId,
    };
  }

  // 2. /today — Daily Statistics Card + Persisted Daily Drop Snapshot
  if (command === 'today') {
    const pool = createPool();
    const todayKey = keys.dayKey;
    const yesterdayDate = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);

    if (isGroup) {
      const group = await params.ensureGroupRegistered(message.chat);
      if (group) {
        const [todayScoreRow] = await db
          .select()
          .from(dailyScores)
          .where(and(eq(dailyScores.groupId, group.id), eq(dailyScores.scoreDate, todayKey)))
          .limit(1);

        const topTodayRes = await pool.query<{ name: string; cnt: number }>(
          `SELECT COALESCE(NULLIF(sender_name, ''), NULLIF(sender_username, ''), 'Member') AS name,
                  COUNT(*)::int AS cnt
           FROM retained_messages
           WHERE telegram_chat_id = $1
             AND created_at >= date_trunc('day', NOW() AT TIME ZONE 'UTC')
             AND is_deleted = FALSE
           GROUP BY 1
           ORDER BY cnt DESC
           LIMIT 6`,
          [group.telegramChatId]
        );

        let leaders = topTodayRes.rows.map((r, idx) => ({
          rank: idx + 1,
          name: r.name,
          count: Number(r.cnt),
        }));

        if (leaders.length === 0) {
          const fallbackMembers = await db
            .select()
            .from(groupUserStats)
            .where(eq(groupUserStats.groupId, group.id))
            .orderBy(desc(groupUserStats.messagesCount))
            .limit(6);
          leaders = fallbackMembers
            .filter((m) => m.messagesCount > 0)
            .map((m, idx) => ({
              rank: idx + 1,
              name: m.firstName || m.username || `User ${m.telegramUserId}`,
              count: m.messagesCount,
            }));
        }

        const totalToday = Math.max(
          Number(todayScoreRow?.messageCount ?? 0),
          topTodayRes.rows.reduce((sum, r) => sum + Number(r.cnt), 0)
        );
        const activeToday = Math.max(
          Number(todayScoreRow?.activeParticipants ?? 0),
          topTodayRes.rows.length
        );
        const scopeKey = `group:${group.id}`;

        // Persist dated daily drop snapshot in PostgreSQL
        await pool.query(
          `INSERT INTO daily_drop_snapshots
             (snapshot_date, scope_key, group_id, total_messages, active_members, top_member_name, top_member_count, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,NOW())
           ON CONFLICT (snapshot_date, scope_key) DO UPDATE SET
             total_messages = EXCLUDED.total_messages,
             active_members = EXCLUDED.active_members,
             top_member_name = EXCLUDED.top_member_name,
             top_member_count = EXCLUDED.top_member_count,
             updated_at = NOW()`,
          [
            todayKey,
            scopeKey,
            group.id,
            totalToday,
            activeToday,
            leaders[0]?.name || null,
            leaders[0]?.count ?? 0,
          ]
        );

        const prevSnap = await pool.query<{ total_messages: number }>(
          `SELECT total_messages FROM daily_drop_snapshots WHERE snapshot_date = $1 AND scope_key = $2 LIMIT 1`,
          [yesterdayDate, scopeKey]
        );
        const prevMsgs = prevSnap.rows[0]?.total_messages;
        const deltaLabel =
          typeof prevMsgs === 'number' && prevMsgs > 0
            ? `${totalToday >= prevMsgs ? '+' : ''}${Math.round(((totalToday - prevMsgs) / prevMsgs) * 100)}%`
            : 'Baseline Day';

        const caption =
          `📅 <b>TODAY'S ACTIVITY DROP — ${escapeHtml(group.title)}</b>\n` +
          `📆 Date: <code>${todayKey}</code>\n` +
          `💬 Messages Today: <b>${totalToday.toLocaleString('en-US')}</b> (${escapeHtml(deltaLabel)})\n` +
          `👥 Active Members: <b>${activeToday.toLocaleString('en-US')}</b>\n\n` +
          (leaders.length > 0
            ? leaders.map((l) => `<b>#${l.rank}</b> ${escapeHtml(l.name)} — <b>${l.count}</b> msgs`).join('\n')
            : 'No messages recorded yet today.');

        const delivery = await sendPhotoWithTextFallback({
          chatId,
          replyToMessageId: message.message_id,
          filename: `today_drop_${group.id}_${todayKey}.png`,
          caption,
          fallbackText: caption,
          renderPng: () =>
            renderTodayReportPng({
              dateLabel: todayKey,
              scopeTitle: group.title,
              totalMessagesToday: totalToday,
              activeMembersToday: activeToday,
              deltaLabel,
              topLeaders: leaders,
            }),
        });
        return {
          handled: true,
          failed: !delivery.ok,
          reason: delivery.usedPhoto ? 'today_photo_sent' : 'today_text_sent',
          command,
          replyMessageId: delivery.messageId,
        };
      }
    }

    // Global daily drop in DM
    const dailyRows = await db
      .select({
        groupId: dailyScores.groupId,
        totalScore: dailyScores.totalScore,
        messageCount: dailyScores.messageCount,
        title: groups.title,
      })
      .from(dailyScores)
      .innerJoin(groups, eq(groups.id, dailyScores.groupId))
      .where(eq(dailyScores.scoreDate, todayKey))
      .orderBy(desc(dailyScores.messageCount), desc(dailyScores.totalScore))
      .limit(6);

    const totalToday = dailyRows.reduce((acc, r) => acc + Number(r.messageCount || 0), 0);
    const leaders = dailyRows.map((r, idx) => ({
      rank: idx + 1,
      name: r.title,
      count: Number(r.messageCount || 0),
    }));

    const caption =
      `📅 <b>GLOBAL DAILY ACTIVITY DROP (${todayKey})</b>\n` +
      `💬 Top Groups Messages Today: <b>${totalToday.toLocaleString('en-US')}</b>\n\n` +
      (leaders.length > 0
        ? leaders.map((l) => `<b>#${l.rank}</b> ${escapeHtml(l.name)} — <b>${l.count}</b> msgs`).join('\n')
        : 'No daily scores recorded yet today.');

    const delivery = await sendPhotoWithTextFallback({
      chatId,
      replyToMessageId: message.message_id,
      filename: `today_global_${todayKey}.png`,
      caption,
      fallbackText: caption,
      renderPng: () =>
        renderTodayReportPng({
          dateLabel: todayKey,
          scopeTitle: 'Global Verified Groups',
          totalMessagesToday: totalToday,
          activeMembersToday: leaders.length,
          deltaLabel: 'Live UTC',
          topLeaders: leaders,
        }),
    });
    return {
      handled: true,
      failed: !delivery.ok,
      reason: delivery.usedPhoto ? 'today_global_photo_sent' : 'today_global_text_sent',
      command,
      replyMessageId: delivery.messageId,
    };
  }

  // 3. /userinfo — User Profile Visual Card PNG
  if (command === 'userinfo') {
    const replyUser = message.reply_to_message?.from;
    let targetUserId = replyUser ? String(replyUser.id) : from ? String(from.id) : '';
    let targetName =
      replyUser
        ? [replyUser.first_name, replyUser.last_name].filter(Boolean).join(' ').trim() || replyUser.username || `User ${replyUser.id}`
        : from
          ? [from.first_name, from.last_name].filter(Boolean).join(' ').trim() || from.username || `User ${from.id}`
          : 'Member';
    let targetUsername: string | null = replyUser?.username || (!replyUser ? from?.username || null : null);

    if (!replyUser && args[0]) {
      const token = args[0].trim();
      if (/^\d{4,20}$/.test(token)) {
        targetUserId = token;
        targetName = `User ${token}`;
        targetUsername = null;
      } else {
        const uname = token.replace(/^@/, '');
        const [found] = await db
          .select()
          .from(tgUserProfiles)
          .where(ilike(tgUserProfiles.username, uname))
          .limit(1);
        if (found) {
          targetUserId = found.telegramUserId;
          targetName = found.firstName || `@${uname}`;
          targetUsername = found.username;
        } else {
          const [fromStat] = await db
            .select()
            .from(groupUserStats)
            .where(ilike(groupUserStats.username, uname))
            .limit(1);
          if (fromStat) {
            targetUserId = fromStat.telegramUserId;
            targetName = fromStat.firstName || `@${uname}`;
            targetUsername = fromStat.username;
          }
        }
      }
    }

    const profile = await ensureTgUserProfile({
      telegramUserId: targetUserId || '0',
      username: targetUsername,
      firstName: targetName,
    });

    const pool = createPool();
    const statAgg = await pool.query<{ total_msgs: number }>(
      `SELECT COALESCE(SUM(messages_count), 0)::int AS total_msgs
       FROM group_user_stats
       WHERE telegram_user_id = $1`,
      [targetUserId]
    );
    const totalMsgs = Number(statAgg.rows[0]?.total_msgs ?? 0);
    const bestStreak = Math.max(Number(profile.bestStreak ?? 0), Number(profile.streakDays ?? 0));

    const rankRes = await pool.query<{ pos: number }>(
      `SELECT pos FROM (
         SELECT telegram_user_id, ROW_NUMBER() OVER (ORDER BY xp DESC, coins DESC)::int AS pos
         FROM tg_user_profiles
       ) r WHERE telegram_user_id = $1`,
      [targetUserId]
    );
    const rankLabel = rankRes.rows[0]?.pos ? `#${rankRes.rows[0].pos}` : 'Unranked';
    const groupTitle = isGroup ? message.chat.title || undefined : undefined;

    const caption =
      `👤 <b>USER PROFILE — ${escapeHtml(profile.firstName || targetName)}</b>\n` +
      `🆔 ID: <code>${escapeHtml(targetUserId)}</code>${profile.username ? ` • @${escapeHtml(profile.username)}` : ''}\n` +
      `🏆 Global Rank: <b>${rankLabel}</b> • ⭐ Level <b>${profile.level}</b>\n` +
      `💰 Coins: <b>${Number(profile.coins).toLocaleString('en-US')}</b> • ⚡ XP: <b>${Number(profile.xp).toLocaleString('en-US')}</b>\n` +
      `💬 Messages: <b>${totalMsgs.toLocaleString('en-US')}</b> • 🔥 Streak: <b>${bestStreak}d</b>`;

    const delivery = await sendPhotoWithTextFallback({
      chatId,
      replyToMessageId: message.message_id,
      filename: `userinfo_${targetUserId}.png`,
      caption,
      fallbackText: caption,
      renderPng: () =>
        renderUserInfoCardPng({
          displayName: profile.firstName || targetName,
          username: profile.username || targetUsername,
          telegramUserId: targetUserId,
          rankLabel,
          level: profile.level,
          xp: profile.xp,
          coins: profile.coins,
          messages: totalMsgs,
          streak: bestStreak,
          statusLabel: profile.vipTier || 'ARENA MEMBER',
          groupTitle,
        }),
    });
    return {
      handled: true,
      failed: !delivery.ok,
      reason: delivery.usedPhoto ? 'userinfo_photo_sent' : 'userinfo_text_sent',
      command,
      replyMessageId: delivery.messageId,
    };
  }

  // 4. /groupinfo — Group Statistics Card PNG
  if (command === 'groupinfo') {
    let targetGroup: typeof groups.$inferSelect | null = null;
    if (args[0]) {
      const q = args.join(' ').trim().replace(/^@/, '');
      const [found] = await db
        .select()
        .from(groups)
        .where(or(ilike(groups.username, q), ilike(groups.title, `%${q}%`), eq(groups.telegramChatId, q)))
        .limit(1);
      targetGroup = found || null;
    } else if (isGroup) {
      targetGroup = await params.ensureGroupRegistered(message.chat);
    }

    if (!targetGroup) {
      const sent = await sendTelegramMessage({
        chatId,
        replyToMessageId: message.message_id,
        parseMode: 'HTML',
        text: '⚠️ Group not found. Use <code>/groupinfo</code> inside a group or pass <code>/groupinfo @groupusername</code>.',
      });
      return { handled: true, failed: !sent.ok, reason: 'groupinfo_not_found', command, replyMessageId: sent.ok ? sent.messageId : undefined };
    }

    const pool = createPool();
    const [msgAgg, todayAgg, rankPos] = await Promise.all([
      pool.query<{ total_msgs: number }>(
        `SELECT COALESCE(SUM(messages_count), 0)::int AS total_msgs
         FROM group_user_stats WHERE group_id = $1`,
        [targetGroup.id]
      ),
      pool.query<{ today_msgs: number }>(
        `SELECT COALESCE(message_count, 0)::int AS today_msgs
         FROM daily_scores WHERE group_id = $1 AND score_date = $2 LIMIT 1`,
        [targetGroup.id, keys.dayKey]
      ),
      getGroupRankPosition(targetGroup.id),
    ]);

    const totalMessages = Number(msgAgg.rows[0]?.total_msgs ?? 0);
    const activeToday = Number(todayAgg.rows[0]?.today_msgs ?? 0);
    const groupScore = Math.round(Number(targetGroup.allTimeScore || 0));
    const rankLabel = rankPos ? `#${rankPos}` : 'Unranked';
    const healthLabel = targetGroup.isActive ? 'HEALTHY' : 'INACTIVE';

    const caption =
      `🏠 <b>GROUP INTELLIGENCE — ${escapeHtml(targetGroup.title)}</b>\n` +
      `🆔 Chat ID: <code>${escapeHtml(targetGroup.telegramChatId)}</code>\n` +
      `🏆 Global Rank: <b>${rankLabel}</b> • ⭐ Score: <b>${groupScore.toLocaleString('en-US')}</b>\n` +
      `👥 Members: <b>${Number(targetGroup.memberCount).toLocaleString('en-US')}</b>\n` +
      `💬 Recorded Messages: <b>${totalMessages.toLocaleString('en-US')}</b> • 📅 Today: <b>${activeToday.toLocaleString('en-US')}</b>\n` +
      `🏷️ Category: <b>${escapeHtml(targetGroup.category || 'General')}</b> • 🌐 Region: <b>${escapeHtml(targetGroup.countryCode || 'GLOBAL')}</b>`;

    const delivery = await sendPhotoWithTextFallback({
      chatId,
      replyToMessageId: message.message_id,
      filename: `groupinfo_${targetGroup.id}.png`,
      caption,
      fallbackText: caption,
      renderPng: () =>
        renderGroupInfoCardPng({
          groupTitle: targetGroup!.title,
          username: targetGroup!.username,
          chatId: targetGroup!.telegramChatId,
          rankLabel,
          score: groupScore,
          memberCount: targetGroup!.memberCount,
          totalMessages,
          activeToday,
          category: targetGroup!.category || 'General',
          language: targetGroup!.countryCode || 'GLOBAL',
          healthLabel,
        }),
    });
    return {
      handled: true,
      failed: !delivery.ok,
      reason: delivery.usedPhoto ? 'groupinfo_photo_sent' : 'groupinfo_text_sent',
      command,
      replyMessageId: delivery.messageId,
    };
  }

  // 5. /compare & /groupcompare — Head-to-Head Visual Card PNG (+ optional Gemini verdict)
  if (command === 'compare' || command === 'groupcompare') {
    let leftGroup: typeof groups.$inferSelect | null = null;
    let rightGroup: typeof groups.$inferSelect | null = null;

    if (args.length >= 2) {
      const q1 = args[0].replace(/^@/, '');
      const q2 = args[1].replace(/^@/, '');
      const [g1] = await db
        .select()
        .from(groups)
        .where(or(ilike(groups.username, q1), ilike(groups.title, `%${q1}%`), eq(groups.telegramChatId, q1)))
        .limit(1);
      const [g2] = await db
        .select()
        .from(groups)
        .where(or(ilike(groups.username, q2), ilike(groups.title, `%${q2}%`), eq(groups.telegramChatId, q2)))
        .limit(1);
      leftGroup = g1 || null;
      rightGroup = g2 || null;
    } else if (isGroup) {
      leftGroup = await params.ensureGroupRegistered(message.chat);
      if (args[0]) {
        const q = args[0].replace(/^@/, '');
        const [g2] = await db
          .select()
          .from(groups)
          .where(or(ilike(groups.username, q), ilike(groups.title, `%${q}%`), eq(groups.telegramChatId, q)))
          .limit(1);
        rightGroup = g2 || null;
      } else {
        // Compare against current global #1 (or #2 if this group is already #1)
        const leaders = await db
          .select()
          .from(groups)
          .where(eq(groups.isActive, true))
          .orderBy(desc(groups.allTimeScore))
          .limit(2);
        rightGroup = leaders.find((g) => g.id !== leftGroup?.id) || leaders[0] || null;
      }
    } else {
      const topTwo = await db
        .select()
        .from(groups)
        .where(eq(groups.isActive, true))
        .orderBy(desc(groups.allTimeScore))
        .limit(2);
      leftGroup = topTwo[0] || null;
      rightGroup = topTwo[1] || null;
    }

    if (!leftGroup || !rightGroup) {
      const sent = await sendTelegramMessage({
        chatId,
        replyToMessageId: message.message_id,
        parseMode: 'HTML',
        text:
          `⚔️ <b>HEAD-TO-HEAD GROUP COMPARE</b>\n\n` +
          `Could not find two groups to compare.\n` +
          `Usage: <code>/compare @othergroup</code> (inside a group) or <code>/groupcompare @group1 @group2</code>.`,
      });
      return { handled: true, failed: !sent.ok, reason: 'compare_groups_missing', command, replyMessageId: sent.ok ? sent.messageId : undefined };
    }

    const pool = createPool();
    const fetchStats = async (gid: number) => {
      const [agg, weekAgg, rank] = await Promise.all([
        pool.query<{ total_msgs: number; active_members: number }>(
          `SELECT COALESCE(SUM(messages_count), 0)::int AS total_msgs,
                  COUNT(*)::int AS active_members
           FROM group_user_stats WHERE group_id = $1`,
          [gid]
        ),
        pool.query<{ week_msgs: number }>(
          `SELECT COALESCE(message_count, 0)::int AS week_msgs
           FROM weekly_scores WHERE group_id = $1 AND score_week = $2 LIMIT 1`,
          [gid, keys.weekKey]
        ),
        getGroupRankPosition(gid),
      ]);
      return {
        totalMsgs: Number(agg.rows[0]?.total_msgs ?? 0),
        weekMsgs: Number(weekAgg.rows[0]?.week_msgs ?? 0),
        activeMembers: Number(agg.rows[0]?.active_members ?? 0),
        rank,
      };
    };

    const [ls, rs] = await Promise.all([fetchStats(leftGroup.id), fetchStats(rightGroup.id)]);
    const cmp = (a: number, b: number): 'left' | 'right' | 'tie' => (a > b ? 'left' : b > a ? 'right' : 'tie');
    const leftScore = Math.round(Number(leftGroup.allTimeScore || 0));
    const rightScore = Math.round(Number(rightGroup.allTimeScore || 0));

    const metrics = [
      {
        label: 'TOTAL SCORE',
        leftVal: leftScore.toLocaleString('en-US'),
        rightVal: rightScore.toLocaleString('en-US'),
        winner: cmp(leftScore, rightScore),
      },
      {
        label: 'MEMBERS',
        leftVal: Number(leftGroup.memberCount).toLocaleString('en-US'),
        rightVal: Number(rightGroup.memberCount).toLocaleString('en-US'),
        winner: cmp(leftGroup.memberCount, rightGroup.memberCount),
      },
      {
        label: 'RECORDED MESSAGES',
        leftVal: ls.totalMsgs.toLocaleString('en-US'),
        rightVal: rs.totalMsgs.toLocaleString('en-US'),
        winner: cmp(ls.totalMsgs, rs.totalMsgs),
      },
      {
        label: 'WEEKLY ACTIVITY',
        leftVal: ls.weekMsgs.toLocaleString('en-US'),
        rightVal: rs.weekMsgs.toLocaleString('en-US'),
        winner: cmp(ls.weekMsgs, rs.weekMsgs),
      },
      {
        label: 'TRACKED PARTICIPANTS',
        leftVal: ls.activeMembers.toLocaleString('en-US'),
        rightVal: rs.activeMembers.toLocaleString('en-US'),
        winner: cmp(ls.activeMembers, rs.activeMembers),
      },
    ];

    const scoreGap = Math.abs(leftScore - rightScore);
    const leaderName = leftScore >= rightScore ? leftGroup.title : rightGroup.title;
    const verdictSummary = `${leaderName} leads by ${scoreGap.toLocaleString('en-US')} score points based on verified PostgreSQL telemetry.`;

    const caption =
      `⚔️ <b>HEAD-TO-HEAD COMPARISON</b>\n\n` +
      `🟡 <b>${escapeHtml(leftGroup.title)}</b> (${ls.rank ? `#${ls.rank}` : 'Unranked'})\n` +
      `🟣 <b>${escapeHtml(rightGroup.title)}</b> (${rs.rank ? `#${rs.rank}` : 'Unranked'})\n\n` +
      `⭐ Score: <b>${leftScore.toLocaleString('en-US')}</b> vs <b>${rightScore.toLocaleString('en-US')}</b>\n` +
      `👥 Members: <b>${leftGroup.memberCount.toLocaleString('en-US')}</b> vs <b>${rightGroup.memberCount.toLocaleString('en-US')}</b>\n` +
      `💬 Messages: <b>${ls.totalMsgs.toLocaleString('en-US')}</b> vs <b>${rs.totalMsgs.toLocaleString('en-US')}</b>\n` +
      `📈 Weekly Activity: <b>${ls.weekMsgs.toLocaleString('en-US')}</b> vs <b>${rs.weekMsgs.toLocaleString('en-US')}</b>\n\n` +
      `💡 ${escapeHtml(verdictSummary)}`;

    const delivery = await sendPhotoWithTextFallback({
      chatId,
      replyToMessageId: message.message_id,
      filename: `compare_${leftGroup.id}_vs_${rightGroup.id}.png`,
      caption,
      fallbackText: caption,
      renderPng: () =>
        renderCompareCardPng({
          leftName: leftGroup!.title,
          rightName: rightGroup!.title,
          leftRank: ls.rank ? `#${ls.rank}` : 'Unranked',
          rightRank: rs.rank ? `#${rs.rank}` : 'Unranked',
          metrics,
          verdictSummary,
        }),
    });
    return {
      handled: true,
      failed: !delivery.ok,
      reason: delivery.usedPhoto ? 'compare_photo_sent' : 'compare_text_sent',
      command,
      replyMessageId: delivery.messageId,
    };
  }

  return { handled: false, failed: false, reason: 'not_photo_report_command', command };
}

// ============================================================
// ULTIMATE ARENA, WRAPPED, DIRECTORY, AI RECAPS, STUDIO & EXPLORER COMMANDS
// ============================================================

export async function handleArenaAnalyticsCommand(params: {
  updateId: number;
  command: string;
  rawArgsText: string;
  args: string[];
  message: TelegramMessage;
  ensureGroupRegistered: (chat: TelegramMessage['chat']) => Promise<typeof groups.$inferSelect | null>;
}): Promise<{ handled: boolean; failed: boolean; reason: string; command: string; replyMessageId?: number }> {
  const { command, args, rawArgsText, message } = params;
  const chatId = message.chat.id;
  const chatIdStr = String(chatId);
  const from = message.from;
  const userIdStr = from ? String(from.id) : '0';
  const userDisplayName = from
    ? [from.first_name, from.last_name].filter(Boolean).join(' ').trim() || from.username || `User ${from.id}`
    : 'Member';
  const isGroup = message.chat.type === 'group' || message.chat.type === 'supergroup';
  const keys = getPeriodKeysUtc();
  const pool = createPool();

  await ensureArenaAnalyticsTables();

  const reply = async (text: string, replyMarkup?: { inline_keyboard: Array<Array<{ text: string; callback_data?: string; url?: string }>> }) => {
    const res = await sendTelegramMessage({
      chatId,
      replyToMessageId: message.message_id,
      parseMode: 'HTML',
      text,
      replyMarkup,
    });
    return { handled: true, failed: !res.ok, reason: `arena_analytics:${command}`, command, replyMessageId: res.ok ? res.messageId : undefined };
  };

  switch (command) {
    // --------------------------------------------------------
    // 1. RANKINGS EXTENSIONS (/toplanguages, /userrank)
    // --------------------------------------------------------
    case 'toplanguages': {
      const langRows = await pool.query<{ lang: string; group_count: number; total_score: number; total_members: number }>(
        `SELECT COALESCE(NULLIF(UPPER(TRIM(country_code)), ''), 'GLOBAL') AS lang,
                COUNT(*)::int AS group_count,
                COALESCE(SUM(all_time_score), 0)::bigint AS total_score,
                COALESCE(SUM(member_count), 0)::int AS total_members
         FROM groups
         WHERE is_active = TRUE
         GROUP BY 1
         ORDER BY total_score DESC, group_count DESC
         LIMIT 12`
      );
      if (langRows.rows.length === 0) {
        return reply('🌐 <b>LANGUAGE & REGION RANKINGS</b>\n\nNo active verified groups recorded yet.');
      }
      const lines = langRows.rows.map(
        (r, i) =>
          `${i + 1}. <b>${escapeHtml(r.lang)}</b> — <b>${r.group_count}</b> groups • ⭐ ${Math.round(Number(r.total_score)).toLocaleString('en-US')} pts • 👥 ${Number(r.total_members).toLocaleString('en-US')}`
      );
      return reply(
        `🌐 <b>TOP LANGUAGES & REGIONS LEADERBOARD</b>\n\n${lines.join('\n')}\n\n<i>Ranked from live verified PostgreSQL group records.</i>`
      );
    }

    case 'userrank': {
      const profile = await ensureTgUserProfile({
        telegramUserId: userIdStr,
        username: from?.username || null,
        firstName: userDisplayName,
      });
      const globalRank = await pool.query<{ pos: number; total: number }>(
        `WITH ranked AS (
           SELECT telegram_user_id, ROW_NUMBER() OVER (ORDER BY xp DESC, coins DESC)::int AS pos, COUNT(*) OVER ()::int AS total
           FROM tg_user_profiles
         )
         SELECT pos, total FROM ranked WHERE telegram_user_id = $1`,
        [userIdStr]
      );
      const [msgStats, recentStats] = await Promise.all([
        pool.query<{ total_msgs: number; groups_active: number }>(
          `SELECT COALESCE(SUM(messages_count), 0)::int AS total_msgs,
                  COUNT(DISTINCT group_id)::int AS groups_active
           FROM group_user_stats WHERE telegram_user_id = $1`,
          [userIdStr]
        ),
        pool.query<{ today_msgs: number; week_msgs: number }>(
          `SELECT COUNT(*) FILTER (WHERE created_at >= date_trunc('day', NOW() AT TIME ZONE 'UTC'))::int AS today_msgs,
                  COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '7 days')::int AS week_msgs
           FROM retained_messages
           WHERE sender_telegram_id = $1 AND is_deleted = FALSE`,
          [userIdStr]
        ),
      ]);
      const pos = globalRank.rows[0]?.pos;
      const total = globalRank.rows[0]?.total ?? 0;
      const st = msgStats.rows[0];
      const rec = recentStats.rows[0];
      return reply(
        `🏅 <b>YOUR GLOBAL USER RANK — ${escapeHtml(userDisplayName)}</b>\n\n` +
          `🌍 Global Rank: <b>${pos ? `#${pos} / ${total}` : 'Unranked'}</b>\n` +
          `⭐ Level: <b>${profile.level}</b> • ⚡ XP: <b>${Number(profile.xp).toLocaleString('en-US')}</b>\n` +
          `💰 Coins: <b>${Number(profile.coins).toLocaleString('en-US')}</b> • 🔥 Streak: <b>${profile.streakDays}d</b>\n` +
          `💬 Recorded Messages: <b>${Number(st?.total_msgs ?? 0).toLocaleString('en-US')}</b> (Today: ${rec?.today_msgs ?? 0} • Week: ${rec?.week_msgs ?? 0})\n` +
          `🏠 Active Groups: <b>${st?.groups_active ?? 0}</b>`
      );
    }

    // --------------------------------------------------------
    // 2. GROUP WRAPPED 2026 (/wrapped) — Vertical 1080x1920 PNG
    // --------------------------------------------------------
    case 'wrapped': {
      const year = new Date().getUTCFullYear();
      let targetGroup: typeof groups.$inferSelect | null = null;
      if (isGroup) {
        targetGroup = await params.ensureGroupRegistered(message.chat);
      } else if (args[0]) {
        const q = args.join(' ').trim().replace(/^@/, '');
        const [found] = await db
          .select()
          .from(groups)
          .where(or(ilike(groups.username, q), ilike(groups.title, `%${q}%`)))
          .limit(1);
        targetGroup = found || null;
      } else {
        const [top] = await db
          .select()
          .from(groups)
          .where(eq(groups.isActive, true))
          .orderBy(desc(groups.allTimeScore))
          .limit(1);
        targetGroup = top || null;
      }

      if (!targetGroup) {
        return reply('🎁 <b>GROUP WRAPPED</b>\n\nRun <code>/wrapped</code> inside a group or pass <code>/wrapped @groupusername</code>.');
      }

      const [memberAgg, topContribs, monthlyRows, gameRows, achRows, peakDayRows, rankPos] = await Promise.all([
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
        pool.query<{ game_type: string; plays: number }>(
          `SELECT game_type, COUNT(*)::int AS plays
           FROM tg_playable_games
           WHERE chat_id = $1
           GROUP BY game_type
           ORDER BY plays DESC
           LIMIT 3`,
          [targetGroup.telegramChatId]
        ),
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
        getGroupRankPosition(targetGroup.id),
      ]);

      const totalMessages = Number(memberAgg.rows[0]?.total_msgs ?? 0);
      const activeMembers = Number(memberAgg.rows[0]?.active_members ?? 0);
      const sortedMonths = [...monthlyRows].reverse().map((m) => ({
        label: m.scoreMonth.slice(-2) + '/' + m.scoreMonth.slice(2, 4),
        count: Number(m.messageCount || 0),
      }));

      let growthLabel = 'Insufficient history';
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

      const peakDayLabel = peakDayRows[0]
        ? `${peakDayRows[0].scoreDate} (${peakDayRows[0].messageCount} msgs)`
        : 'Historical daily data unavailable';

      const popularGames = gameRows.rows.map((g) => `${g.game_type.toUpperCase()} (${g.plays})`);
      const groupAch = achRows.map((a) => a.title);
      const dataNote =
        sortedMonths.length === 0
          ? 'Note: Only live recorded statistics are shown; prior months have no recorded history.'
          : `Based on ${sortedMonths.length} recorded monthly snapshot(s) in PostgreSQL.`;

      const caption =
        `🎁 <b>GROUP WRAPPED ${year} — ${escapeHtml(targetGroup.title)}</b>\n\n` +
        `🏆 Global Rank: <b>${rankPos ? `#${rankPos}` : 'Unranked'}</b>\n` +
        `💬 Recorded Messages: <b>${totalMessages.toLocaleString('en-US')}</b>\n` +
        `👥 Active Members: <b>${activeMembers.toLocaleString('en-US')}</b> / ${Number(targetGroup.memberCount).toLocaleString('en-US')}\n` +
        `📈 Growth: <b>${escapeHtml(growthLabel)}</b>\n` +
        `🔥 Peak Day: <b>${escapeHtml(peakDayLabel)}</b>\n` +
        `🎮 Top Games: <b>${escapeHtml(popularGames.join(', ') || 'No recorded games yet')}</b>\n` +
        `🏅 Achievements: <b>${escapeHtml(groupAch.join(', ') || 'None unlocked yet')}</b>\n\n` +
        `<i>${escapeHtml(dataNote)}</i>`;

      const delivery = await sendPhotoWithTextFallback({
        chatId,
        replyToMessageId: message.message_id,
        filename: `wrapped_${year}_${targetGroup.id}.png`,
        caption,
        fallbackText: caption,
        renderPng: () =>
          renderWrappedStoryPng({
            year,
            groupTitle: targetGroup!.title,
            rankLabel: rankPos ? `#${rankPos}` : 'Unranked',
            totalMessages,
            activeMembers,
            totalMembers: targetGroup!.memberCount,
            growthLabel,
            topContributors: topContribs.map((c) => ({
              name: c.firstName || c.username || `User ${c.telegramUserId}`,
              messages: c.messagesCount,
            })),
            monthlyBars: sortedMonths,
            popularGames,
            peakDayLabel,
            achievements: groupAch,
            dataNote,
          }),
      });
      return {
        handled: true,
        failed: !delivery.ok,
        reason: delivery.usedPhoto ? 'wrapped_story_photo_sent' : 'wrapped_text_sent',
        command,
        replyMessageId: delivery.messageId,
      };
    }

    // --------------------------------------------------------
    // 3. GROUP DIRECTORY (/directory, /discover, /searchgroups)
    // --------------------------------------------------------
    case 'directory':
    case 'discover':
    case 'searchgroups': {
      const query = rawArgsText.trim();
      const baseConds = [eq(groups.isActive, true), eq(groups.rankingEnabled, true)];
      const rows = query
        ? await db
            .select()
            .from(groups)
            .where(
              and(
                ...baseConds,
                or(
                  ilike(groups.title, `%${query}%`),
                  ilike(groups.category, `%${query}%`),
                  ilike(groups.countryCode, `%${query}%`),
                  ilike(groups.username, `%${query.replace(/^@/, '')}%`)
                )
              )
            )
            .orderBy(desc(groups.allTimeScore), desc(groups.memberCount))
            .limit(10)
        : await db
            .select()
            .from(groups)
            .where(and(...baseConds))
            .orderBy(desc(groups.allTimeScore), desc(groups.memberCount))
            .limit(10);

      if (rows.length === 0) {
        return reply(
          `🧭 <b>KRISH PUBLIC GROUP DIRECTORY</b>\n\n` +
            (query
              ? `No listed communities matched <code>${escapeHtml(query)}</code>.`
              : `No communities are currently listed in the directory.`) +
            `\n\n<i>Only active groups with ranking enabled appear here.</i>`
        );
      }

      const lines = rows.map((g, i) => {
        const handle = g.username ? ` — @${escapeHtml(g.username)}` : '';
        return `${i + 1}. <b>${escapeHtml(g.title)}</b>${handle}\n   🏷️ ${escapeHtml(g.category || 'General')} • 🌐 ${escapeHtml(g.countryCode || 'GLOBAL')} • 👥 ${Number(g.memberCount).toLocaleString('en-US')} • ⭐ ${Math.round(Number(g.allTimeScore || 0)).toLocaleString('en-US')}`;
      });

      return reply(
        `🧭 <b>${command === 'searchgroups' && query ? `DIRECTORY SEARCH: ${escapeHtml(query)}` : 'PUBLIC GROUP DIRECTORY'}</b>\n\n` +
          `${lines.join('\n\n')}\n\n` +
          `🔍 Filter by topic or region: <code>/searchgroups gaming</code> or <code>/discover IN</code>`
      );
    }

    // --------------------------------------------------------
    // 4. ARENA, SEASONS, MISSIONS, XP VAULT, TROPHIES, RIVALS, STREAKS
    // --------------------------------------------------------
    case 'arena': {
      const profile = await ensureTgUserProfile({
        telegramUserId: userIdStr,
        username: from?.username || null,
        firstName: userDisplayName,
      });
      const state = await getOrCreateUserArenaState(userIdStr);
      const explored = parseExploredIds(state.explored_group_ids);
      const appUrl = getAppBaseUrl();
      const tier =
        profile.xp >= 10000
          ? 'Legend'
          : profile.xp >= 5000
            ? 'Diamond'
            : profile.xp >= 2500
              ? 'Platinum'
              : profile.xp >= 1200
                ? 'Gold'
                : profile.xp >= 500
                  ? 'Silver'
                  : 'Bronze';

      const buttons: Array<Array<{ text: string; callback_data?: string; url?: string }>> = [
        [
          { text: '🎯 Missions', callback_data: 'aa:missions' },
          { text: '🏦 XP Vault', callback_data: 'aa:xpvault' },
        ],
        [
          { text: '🏆 Trophies', callback_data: 'aa:trophies' },
          { text: '⚔️ Rivals', callback_data: 'aa:rivals' },
        ],
      ];
      if (appUrl) {
        buttons.unshift([{ text: '🚀 Open KRISH Arena Mini App', url: `${appUrl}/arena` }]);
      }

      return reply(
        `🏟️ <b>KRISH ARENA HUB — ${escapeHtml(userDisplayName)}</b>\n\n` +
          `🏅 Tier: <b>${tier}</b> • ⭐ Level <b>${profile.level}</b>\n` +
          `⚡ XP Vault: <b>${Number(profile.xp).toLocaleString('en-US')} XP</b>\n` +
          `💰 Coins: <b>${Number(profile.coins).toLocaleString('en-US')}</b>\n` +
          `🔥 Daily Streak: <b>${profile.streakDays} days</b> (🧊 Freezes: ${state.streak_freezes})\n` +
          `🧭 Groups Explored: <b>${explored.length}</b>\n\n` +
          `Use <code>/missions</code>, <code>/dailymission</code>, <code>/weeklychest</code>, <code>/seasons</code>, <code>/trophies</code>, <code>/rivals</code>.`,
        { inline_keyboard: buttons }
      );
    }

    case 'seasons': {
      const seasonRows = await db.select().from(tgSeasons).orderBy(desc(tgSeasons.seasonNumber)).limit(5);
      const topGroups = await db
        .select()
        .from(groups)
        .where(eq(groups.isActive, true))
        .orderBy(desc(groups.allTimeScore))
        .limit(5);

      const currentSeason = seasonRows[0];
      const seasonHeader = currentSeason
        ? `🏆 <b>SEASON #${currentSeason.seasonNumber}: ${escapeHtml(currentSeason.title)}</b>\nStatus: <b>${escapeHtml(currentSeason.status.toUpperCase())}</b>`
        : `🏆 <b>CURRENT MONTHLY SEASON (${keys.monthKey})</b>\nStatus: <b>ACTIVE</b>`;

      const topLines =
        topGroups.length > 0
          ? topGroups.map((g, i) => `${i + 1}. <b>${escapeHtml(g.title)}</b> — ⭐ ${Math.round(Number(g.allTimeScore || 0)).toLocaleString('en-US')} pts`).join('\n')
          : 'No active groups ranked this season yet.';

      return reply(`${seasonHeader}\n\n<b>Top Season Contenders:</b>\n${topLines}`);
    }

    case 'missions': {
      const state = await getOrCreateUserArenaState(userIdStr);
      const msgStats = await pool.query<{ today_msgs: number; week_msgs: number }>(
        `SELECT COUNT(*) FILTER (WHERE created_at >= date_trunc('day', NOW() AT TIME ZONE 'UTC'))::int AS today_msgs,
                COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '7 days')::int AS week_msgs
         FROM retained_messages
         WHERE sender_telegram_id = $1 AND is_deleted = FALSE`,
        [userIdStr]
      );
      const todayMsgs = Number(msgStats.rows[0]?.today_msgs ?? 0);
      const weekMsgs = Number(msgStats.rows[0]?.week_msgs ?? 0);
      const dailyDone = state.last_daily_mission_date === keys.dayKey;
      const weeklyDone = state.last_weekly_chest_key === keys.weekKey;

      return reply(
        `🎯 <b>ARENA MISSIONS — ${escapeHtml(userDisplayName)}</b>\n\n` +
          `1. <b>Daily Activity Mission</b> (5+ messages today)\n` +
          `   Progress: <b>${Math.min(todayMsgs, 5)}/5</b> • Reward: +150 coins & +75 XP\n` +
          `   Status: ${dailyDone ? '✅ Claimed Today' : todayMsgs >= 5 ? '🟢 Ready! Run /dailymission' : '⏳ In Progress'}\n\n` +
          `2. <b>Weekly Chest Mission</b> (25+ messages this week)\n` +
          `   Progress: <b>${Math.min(weekMsgs, 25)}/25</b> • Reward: +600 coins & +250 XP\n` +
          `   Status: ${weeklyDone ? '✅ Claimed This Week' : weekMsgs >= 25 ? '🟢 Ready! Run /weeklychest' : '⏳ In Progress'}`,
        {
          inline_keyboard: [
            [
              { text: '🎁 Claim Daily Mission', callback_data: 'aa:claim_daily' },
              { text: '🧰 Open Weekly Chest', callback_data: 'aa:claim_weekly' },
            ],
          ],
        }
      );
    }

    case 'dailymission': {
      const state = await getOrCreateUserArenaState(userIdStr);
      if (state.last_daily_mission_date === keys.dayKey) {
        return reply('✅ You already claimed your <b>Daily Mission</b> reward today. Come back tomorrow!');
      }
      const msgStats = await pool.query<{ today_msgs: number }>(
        `SELECT COUNT(*)::int AS today_msgs
         FROM retained_messages
         WHERE sender_telegram_id = $1
           AND created_at >= date_trunc('day', NOW() AT TIME ZONE 'UTC')
           AND is_deleted = FALSE`,
        [userIdStr]
      );
      const todayMsgs = Number(msgStats.rows[0]?.today_msgs ?? 0);
      if (todayMsgs < 5) {
        return reply(
          `⏳ <b>Daily Mission In Progress</b>\n\n` +
            `Send at least <b>5 messages</b> in active groups today to unlock your reward.\n` +
            `Current Progress: <b>${todayMsgs}/5</b>`
        );
      }

      const claimed = await pool.query(
        `UPDATE user_arena_rewards_state
         SET last_daily_mission_date = $2, updated_at = NOW()
         WHERE telegram_user_id = $1 AND (last_daily_mission_date IS NULL OR last_daily_mission_date <> $2)
         RETURNING telegram_user_id`,
        [userIdStr, keys.dayKey]
      );
      if (claimed.rows.length === 0) {
        return reply('✅ Daily Mission already claimed today.');
      }

      await awardUserCoinsAndXp({
        telegramUserId: userIdStr,
        username: from?.username || null,
        firstName: userDisplayName,
        coinsDelta: 150,
        xpDelta: 75,
        txType: 'daily_mission_claim',
        description: `Daily mission reward (${keys.dayKey})`,
        txKey: `daily_mission_${userIdStr}_${keys.dayKey}`,
        telegramChatId: chatIdStr,
      });

      return reply(
        `🎉 <b>DAILY MISSION COMPLETED!</b>\n\n` +
          `💰 Reward: <b>+150 coins</b>\n` +
          `⚡ Experience: <b>+75 XP</b>\n` +
          `💬 Recorded Messages Today: <b>${todayMsgs}</b>`
      );
    }

    case 'weeklychest': {
      const state = await getOrCreateUserArenaState(userIdStr);
      if (state.last_weekly_chest_key === keys.weekKey) {
        return reply('✅ You already opened your <b>Weekly Chest</b> this week!');
      }
      const msgStats = await pool.query<{ week_msgs: number }>(
        `SELECT COUNT(*)::int AS week_msgs
         FROM retained_messages
         WHERE sender_telegram_id = $1
           AND created_at >= NOW() - INTERVAL '7 days'
           AND is_deleted = FALSE`,
        [userIdStr]
      );
      const weekMsgs = Number(msgStats.rows[0]?.week_msgs ?? 0);
      if (weekMsgs < 25) {
        return reply(
          `🧰 <b>Weekly Chest Locked</b>\n\n` +
            `Reach <b>25 recorded messages</b> this week to open your Weekly Chest.\n` +
            `Current Progress: <b>${weekMsgs}/25</b>`
        );
      }

      const claimed = await pool.query(
        `UPDATE user_arena_rewards_state
         SET last_weekly_chest_key = $2, streak_freezes = streak_freezes + 1, updated_at = NOW()
         WHERE telegram_user_id = $1 AND (last_weekly_chest_key IS NULL OR last_weekly_chest_key <> $2)
         RETURNING streak_freezes`,
        [userIdStr, keys.weekKey]
      );
      if (claimed.rows.length === 0) {
        return reply('✅ Weekly Chest already claimed this week.');
      }

      await awardUserCoinsAndXp({
        telegramUserId: userIdStr,
        username: from?.username || null,
        firstName: userDisplayName,
        coinsDelta: 600,
        xpDelta: 250,
        txType: 'weekly_chest_claim',
        description: `Weekly chest reward (${keys.weekKey})`,
        txKey: `weekly_chest_${userIdStr}_${keys.weekKey}`,
        telegramChatId: chatIdStr,
      });

      return reply(
        `🧰 <b>WEEKLY CHEST OPENED!</b>\n\n` +
          `💰 Coins: <b>+600 coins</b>\n` +
          `⚡ Experience: <b>+250 XP</b>\n` +
          `🧊 Bonus: <b>+1 Streak Freeze</b> (Total: ${claimed.rows[0].streak_freezes})`
      );
    }

    case 'xpvault': {
      const profile = await ensureTgUserProfile({
        telegramUserId: userIdStr,
        username: from?.username || null,
        firstName: userDisplayName,
      });

      if (args[0]?.toLowerCase() === 'redeem') {
        const xpToSpend = Math.max(100, Number(args[1] || 200));
        if (!Number.isInteger(xpToSpend) || xpToSpend > 5000) {
          return reply('⚠️ Specify an integer between 100 and 5,000 XP: <code>/xpvault redeem 200</code>');
        }
        if (profile.xp < xpToSpend) {
          return reply(`⚠️ Insufficient XP in vault. You have <b>${profile.xp} XP</b>, need <b>${xpToSpend} XP</b>.`);
        }
        const coinsOut = Math.floor(xpToSpend * 1.5);
        await awardUserCoinsAndXp({
          telegramUserId: userIdStr,
          username: from?.username || null,
          firstName: userDisplayName,
          coinsDelta: coinsOut,
          xpDelta: -xpToSpend,
          txType: 'xp_vault_redeem',
          description: `Redeemed ${xpToSpend} XP for ${coinsOut} coins`,
          txKey: `xp_redeem_${userIdStr}_${Date.now()}`,
          telegramChatId: chatIdStr,
        });
        return reply(
          `🏦 <b>XP VAULT REDEMPTION COMPLETE</b>\n\n` +
            `⚡ Spent: <b>${xpToSpend} XP</b>\n` +
            `💰 Credited: <b>+${coinsOut} coins</b>`
        );
      }

      return reply(
        `🏦 <b>XP VAULT — ${escapeHtml(userDisplayName)}</b>\n\n` +
          `⚡ Available XP: <b>${Number(profile.xp).toLocaleString('en-US')} XP</b>\n` +
          `💰 Coin Balance: <b>${Number(profile.coins).toLocaleString('en-US')} coins</b>\n` +
          `⭐ Level: <b>${profile.level}</b>\n\n` +
          `Redeem XP for coins (1 XP = 1.5 coins, min 100 XP):\n` +
          `<code>/xpvault redeem 200</code>`
      );
    }

    case 'trophies': {
      const profile = await ensureTgUserProfile({
        telegramUserId: userIdStr,
        username: from?.username || null,
        firstName: userDisplayName,
      });
      const msgStats = await pool.query<{ total_msgs: number }>(
        `SELECT COALESCE(SUM(messages_count), 0)::int AS total_msgs
         FROM group_user_stats WHERE telegram_user_id = $1`,
        [userIdStr]
      );
      const totalMsgs = Number(msgStats.rows[0]?.total_msgs ?? 0);
      const bestStreak = Math.max(Number(profile.bestStreak ?? 0), Number(profile.streakDays ?? 0));
      const eventWinsRes = await pool
        .query<{ wins: number }>(
          `SELECT COUNT(*)::int AS wins FROM secret_number_events WHERE winner_telegram_id = $1 AND status = 'completed'`,
          [userIdStr]
        )
        .catch(() => ({ rows: [{ wins: 0 }] }));
      const eventWins = Number(eventWinsRes.rows[0]?.wins ?? 0);

      const trophies = [
        { name: 'First Spark', unlocked: totalMsgs >= 10, detail: `${Math.min(totalMsgs, 10)}/10 messages` },
        { name: 'Active Contributor', unlocked: totalMsgs >= 100, detail: `${Math.min(totalMsgs, 100)}/100 messages` },
        { name: 'Community Voice', unlocked: totalMsgs >= 1000, detail: `${Math.min(totalMsgs, 1000)}/1,000 messages` },
        { name: '7-Day Flame', unlocked: bestStreak >= 7, detail: `${Math.min(bestStreak, 7)}/7 day streak` },
        { name: 'XP Veteran', unlocked: profile.xp >= 1000, detail: `${Math.min(profile.xp, 1000)}/1,000 XP` },
        { name: 'Secret Number Winner', unlocked: eventWins >= 1, detail: `${eventWins} event win(s)` },
      ];
      const unlockedCount = trophies.filter((t) => t.unlocked).length;
      const lines = trophies.map(
        (t) => `${t.unlocked ? '🏆' : '🔒'} <b>${t.name}</b> — ${t.detail}`
      );

      return reply(
        `🏆 <b>TROPHY CASE — ${escapeHtml(userDisplayName)}</b>\n` +
          `Unlocked: <b>${unlockedCount}/${trophies.length}</b>\n\n` +
          `${lines.join('\n')}`
      );
    }

    case 'rivals': {
      const profile = await ensureTgUserProfile({
        telegramUserId: userIdStr,
        username: from?.username || null,
        firstName: userDisplayName,
      });
      const neighbors = await pool.query<{
        telegram_user_id: string;
        first_name: string;
        username: string | null;
        xp: number;
        coins: number;
        pos: number;
      }>(
        `WITH ranked AS (
           SELECT telegram_user_id, first_name, username, xp, coins,
                  ROW_NUMBER() OVER (ORDER BY xp DESC, coins DESC)::int AS pos
           FROM tg_user_profiles
         ),
         me AS (
           SELECT pos FROM ranked WHERE telegram_user_id = $1
         )
         SELECT r.* FROM ranked r, me
         WHERE r.pos BETWEEN GREATEST(1, me.pos - 2) AND me.pos + 2
         ORDER BY r.pos ASC`,
        [userIdStr]
      );

      if (neighbors.rows.length === 0) {
        return reply('⚔️ <b>LIVE RIVALS</b>\n\nNo rival profiles available yet.');
      }

      const lines = neighbors.rows.map((r) => {
        const isMe = r.telegram_user_id === userIdStr;
        const gap = r.xp - profile.xp;
        const gapLabel = isMe ? '👈 YOU' : gap > 0 ? `(+${gap} XP ahead)` : `(${Math.abs(gap)} XP behind)`;
        return `<b>#${r.pos}</b> ${escapeHtml(r.first_name || r.username || 'Player')} — ⚡ ${Number(r.xp).toLocaleString('en-US')} XP ${gapLabel}`;
      });

      return reply(`⚔️ <b>LIVE RIVALS COMPARISON</b>\n\n${lines.join('\n')}`);
    }

    case 'streakfreeze': {
      const state = await getOrCreateUserArenaState(userIdStr);
      if (args[0]?.toLowerCase() === 'buy') {
        const profile = await ensureTgUserProfile({
          telegramUserId: userIdStr,
          username: from?.username || null,
          firstName: userDisplayName,
        });
        const cost = 500;
        if (profile.coins < cost) {
          return reply(`⚠️ A Streak Freeze costs <b>${cost} coins</b>. Your balance: <b>${profile.coins} coins</b>.`);
        }
        await awardUserCoinsAndXp({
          telegramUserId: userIdStr,
          username: from?.username || null,
          firstName: userDisplayName,
          coinsDelta: -cost,
          xpDelta: 0,
          txType: 'streak_freeze_purchase',
          description: 'Purchased 1 Streak Freeze',
          txKey: `freeze_buy_${userIdStr}_${Date.now()}`,
          telegramChatId: chatIdStr,
        });
        const upd = await pool.query<{ streak_freezes: number }>(
          `UPDATE user_arena_rewards_state SET streak_freezes = streak_freezes + 1, updated_at = NOW() WHERE telegram_user_id = $1 RETURNING streak_freezes`,
          [userIdStr]
        );
        return reply(
          `🧊 <b>STREAK FREEZE PURCHASED!</b>\n\n` +
            `Available Freezes: <b>${upd.rows[0]?.streak_freezes ?? state.streak_freezes + 1}</b>\n` +
            `Use <code>/streakrescue</code> if you ever miss a day.`
        );
      }

      return reply(
        `🧊 <b>STREAK FREEZE INVENTORY</b>\n\n` +
          `Available Freezes: <b>${state.streak_freezes}</b>\n` +
          `Buy an extra freeze for 500 coins: <code>/streakfreeze buy</code>\n` +
          `Restore an interrupted streak: <code>/streakrescue</code>`
      );
    }

    case 'streakrescue': {
      const state = await getOrCreateUserArenaState(userIdStr);
      if (state.last_streak_rescue_date === keys.dayKey) {
        return reply('ℹ️ You already used a Streak Rescue today.');
      }
      if (state.streak_freezes <= 0) {
        return reply('⚠️ You have <b>0</b> Streak Freezes available. Buy one with <code>/streakfreeze buy</code> (500 coins).');
      }

      const upd = await pool.query<{ streak_freezes: number }>(
        `UPDATE user_arena_rewards_state
         SET streak_freezes = streak_freezes - 1, last_streak_rescue_date = $2, updated_at = NOW()
         WHERE telegram_user_id = $1 AND streak_freezes > 0
         RETURNING streak_freezes`,
        [userIdStr, keys.dayKey]
      );
      if (upd.rows.length === 0) {
        return reply('⚠️ No Streak Freeze available.');
      }

      const profile = await ensureTgUserProfile({
        telegramUserId: userIdStr,
        username: from?.username || null,
        firstName: userDisplayName,
      });
      const restoredStreak = Math.max(1, Number(profile.streakDays || 0));
      await db
        .update(tgUserProfiles)
        .set({ streakDays: restoredStreak, lastDailyDate: keys.dayKey, updatedAt: new Date() })
        .where(eq(tgUserProfiles.telegramUserId, userIdStr));

      return reply(
        `🛡️ <b>STREAK RESCUED!</b>\n\n` +
          `🔥 Protected Streak: <b>${restoredStreak} day(s)</b>\n` +
          `🧊 Remaining Freezes: <b>${upd.rows[0].streak_freezes}</b>`
      );
    }

    // --------------------------------------------------------
    // 5. AI CATCH-UP, RECAPS, SUMMARY, PERSONA & INSIGHTS
    // --------------------------------------------------------
    case 'aipersona': {
      const allowed = ['analyst', 'executive', 'casual', 'hype', 'concise'];
      const requested = (args[0] || '').toLowerCase().trim();
      const currentRes = await pool.query<{ persona: string }>(
        `SELECT persona FROM group_ai_personas WHERE telegram_chat_id = $1`,
        [chatIdStr]
      );
      const current = currentRes.rows[0]?.persona || 'analyst';

      if (!requested) {
        return reply(
          `🎭 <b>AI PERSONA SETTINGS</b>\n\n` +
            `Current Persona: <b>${escapeHtml(current)}</b>\n` +
            `Available: <code>${allowed.join(', ')}</code>\n\n` +
            `Change persona: <code>/aipersona executive</code>`
        );
      }

      if (!allowed.includes(requested)) {
        return reply(`⚠️ Invalid persona. Choose one of: <code>${allowed.join(', ')}</code>`);
      }

      if (isGroup && from && !(await isGroupAdminOrOwner(chatId, from.id))) {
        return reply('⛔ Only group administrators can change the group AI persona.');
      }

      await pool.query(
        `INSERT INTO group_ai_personas (telegram_chat_id, persona, updated_by_user_id, updated_at)
         VALUES ($1,$2,$3,NOW())
         ON CONFLICT (telegram_chat_id) DO UPDATE SET persona = EXCLUDED.persona, updated_by_user_id = EXCLUDED.updated_by_user_id, updated_at = NOW()`,
        [chatIdStr, requested, userIdStr]
      );
      return reply(`✅ AI persona for this chat updated to <b>${escapeHtml(requested)}</b>.`);
    }

    case 'recentrecaps': {
      const recaps = await pool.query<{
        id: number;
        recap_type: string;
        persona: string;
        message_count: number;
        summary_text: string;
        created_at: string;
      }>(
        `SELECT id, recap_type, persona, message_count, summary_text, created_at
         FROM group_ai_recaps
         WHERE telegram_chat_id = $1
         ORDER BY created_at DESC
         LIMIT 5`,
        [chatIdStr]
      );

      if (recaps.rows.length === 0) {
        return reply('🗂️ <b>RECENT RECAPS ARCHIVE</b>\n\nNo AI recaps have been generated in this chat yet. Run <code>/recap</code> or <code>/catchup</code>.');
      }

      const blocks = recaps.rows.map((r, i) => {
        const dt = new Date(r.created_at).toUTCString();
        const snippet = r.summary_text.slice(0, 220) + (r.summary_text.length > 220 ? '...' : '');
        return `${i + 1}. <b>[${escapeHtml(r.recap_type.toUpperCase())} • ${r.message_count} msgs]</b> (${escapeHtml(dt)})\n${escapeHtml(snippet)}`;
      });

      return reply(`🗂️ <b>RECENT RECAPS ARCHIVE</b>\n\n${blocks.join('\n\n')}`);
    }

    case 'catchup':
    case 'recap':
    case 'aisummary': {
      const group = isGroup ? await params.ensureGroupRegistered(message.chat) : null;
      const limitNum = Math.min(100, Math.max(10, Number(args[0]) || 40));

      const recentMsgs = await db
        .select({
          username: retainedMessages.senderUsername,
          firstName: retainedMessages.senderName,
          contentText: retainedMessages.textContent,
          sentAt: retainedMessages.createdAt,
        })
        .from(retainedMessages)
        .where(eq(retainedMessages.telegramChatId, chatIdStr))
        .orderBy(desc(retainedMessages.createdAt))
        .limit(limitNum);

      const personaRow = await pool.query<{ persona: string }>(
        `SELECT persona FROM group_ai_personas WHERE telegram_chat_id = $1`,
        [chatIdStr]
      );
      const persona = personaRow.rows[0]?.persona || 'analyst';

      const textSamples = recentMsgs
        .filter((m) => (m.contentText || '').trim().length > 0 && !m.contentText!.trim().startsWith('/'))
        .reverse()
        .slice(-limitNum);

      if (textSamples.length === 0) {
        return reply(
          `🧠 <b>${command.toUpperCase()}</b>\n\n` +
            `No retained conversation messages are available for this chat yet.\n` +
            `<i>Only messages the bot is authorized to retain under group privacy settings are summarized.</i>`
        );
      }

      const transcript = textSamples
        .map((m) => `${m.firstName || m.username || 'Member'}: ${(m.contentText || '').slice(0, 240)}`)
        .join('\n');

      let summaryText = '';
      let modelUsed = 'statistical-fallback';
      const ai = getAiClient();
      if (ai) {
        try {
          const { response, model } = await generateContentWithFallback({
            ai,
            channel: 'telegram',
            feature: `arena_${command}`,
            telegramUserId: userIdStr,
            telegramChatId: chatIdStr,
            contents:
              `You are a ${persona} community assistant for a Telegram group. ` +
              `Summarize the following ${textSamples.length} recorded group messages into 4 concise, factual bullet points in clean English. ` +
              `Do NOT invent topics or speakers not in the transcript.\n\nTranscript:\n${transcript}`,
          });
          summaryText = (response.text || '').trim();
          modelUsed = model;
        } catch (err) {
          console.warn(`[ArenaAI:${command}] Gemini fallback:`, err instanceof Error ? err.message : err);
        }
      }

      if (!summaryText) {
        const uniqueSpeakers = new Set(textSamples.map((m) => m.firstName || m.username || 'Member')).size;
        summaryText =
          `• Reviewed ${textSamples.length} recorded messages from ${uniqueSpeakers} participant(s).\n` +
          `• Latest topic snippet: "${(textSamples[textSamples.length - 1]?.contentText || '').slice(0, 140)}"\n` +
          `• AI summarization was temporarily unavailable; raw verified counts shown.`;
      }

      await pool.query(
        `INSERT INTO group_ai_recaps (group_id, telegram_chat_id, recap_type, persona, message_count, summary_text, model_used, requested_by_user_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [group?.id ?? null, chatIdStr, command, persona, textSamples.length, summaryText.slice(0, 3000), modelUsed, userIdStr]
      );

      return reply(
        `🧠 <b>${command === 'catchup' ? 'CHAT CATCH-UP' : command === 'aisummary' ? 'AI GROUP SUMMARY' : 'CONVERSATION RECAP'}</b>\n` +
          `🎭 Persona: <b>${escapeHtml(persona)}</b> • 💬 Messages Analyzed: <b>${textSamples.length}</b>\n\n` +
          `${escapeHtml(summaryText.slice(0, 3200))}`
      );
    }

    case 'aiinsights': {
      const group = isGroup ? await params.ensureGroupRegistered(message.chat) : null;
      const targetGroup =
        group ||
        (
          await db
            .select()
            .from(groups)
            .where(eq(groups.isActive, true))
            .orderBy(desc(groups.allTimeScore))
            .limit(1)
        )[0] ||
        null;

      if (!targetGroup) {
        return reply('🧠 <b>AI GROUP INSIGHTS</b>\n\nNo group data available yet.');
      }

      const [agg, todayAgg, weekAgg, rankPos, topContribs] = await Promise.all([
        pool.query<{ total_msgs: number; active_members: number }>(
          `SELECT COALESCE(SUM(messages_count), 0)::int AS total_msgs,
                  COUNT(*) FILTER (WHERE messages_count > 0)::int AS active_members
           FROM group_user_stats WHERE group_id = $1`,
          [targetGroup.id]
        ),
        pool.query<{ today_msgs: number }>(
          `SELECT COALESCE(message_count, 0)::int AS today_msgs
           FROM daily_scores WHERE group_id = $1 AND score_date = $2 LIMIT 1`,
          [targetGroup.id, keys.dayKey]
        ),
        pool.query<{ week_msgs: number }>(
          `SELECT COALESCE(message_count, 0)::int AS week_msgs
           FROM weekly_scores WHERE group_id = $1 AND score_week = $2 LIMIT 1`,
          [targetGroup.id, keys.weekKey]
        ),
        getGroupRankPosition(targetGroup.id),
        db
          .select()
          .from(groupUserStats)
          .where(eq(groupUserStats.groupId, targetGroup.id))
          .orderBy(desc(groupUserStats.messagesCount))
          .limit(3),
      ]);

      const stats = {
        total_msgs: Number(agg.rows[0]?.total_msgs ?? 0),
        today_msgs: Number(todayAgg.rows[0]?.today_msgs ?? 0),
        week_msgs: Number(weekAgg.rows[0]?.week_msgs ?? 0),
        active_members: Number(agg.rows[0]?.active_members ?? 0),
      };
      const groupScore = Math.round(Number(targetGroup.allTimeScore || 0));
      const rankLabel = rankPos ? `#${rankPos}` : 'Unranked';
      let bullets: string[] = [];
      let modelLabel = 'Live Metrics';

      const ai = getAiClient();
      if (ai) {
        try {
          const { response, model } = await generateContentWithFallback({
            ai,
            channel: 'telegram',
            feature: 'arena_aiinsights',
            telegramUserId: userIdStr,
            telegramChatId: chatIdStr,
            contents:
              `Generate 4 short, actionable English analytics insights (1 sentence each, separated by newlines, no markdown bullets) ` +
              `based ONLY on these verified Telegram group stats:\n` +
              `Group: ${targetGroup.title}\n` +
              `Global Rank: ${rankLabel}\n` +
              `Score: ${groupScore}\n` +
              `Members: ${targetGroup.memberCount}\n` +
              `Active Contributors: ${stats.active_members}\n` +
              `Total Recorded Messages: ${stats.total_msgs}\n` +
              `Today Messages: ${stats.today_msgs}\n` +
              `Weekly Messages: ${stats.week_msgs}\n` +
              `Top Contributors: ${topContribs.map((c) => `${c.firstName} (${c.messagesCount})`).join(', ') || 'None yet'}`,
          });
          const rawLines = (response.text || '')
            .split('\n')
            .map((l) => l.replace(/^[\s•\-\*\d.)]+/, '').trim())
            .filter((l) => l.length > 10);
          if (rawLines.length > 0) {
            bullets = rawLines.slice(0, 4);
            modelLabel = model;
          }
        } catch (err) {
          console.warn('[ArenaAI:aiinsights] Gemini error:', err instanceof Error ? err.message : err);
        }
      }

      if (bullets.length === 0) {
        bullets = [
          `Recorded ${stats.total_msgs.toLocaleString('en-US')} total messages with ${stats.week_msgs.toLocaleString('en-US')} this week.`,
          `${stats.active_members} tracked contributors out of ${targetGroup.memberCount.toLocaleString('en-US')} total members.`,
          `Current verified standing is ${rankLabel} with ${groupScore.toLocaleString('en-US')} ranking points.`,
          `Run /startevent or /missions to lift daily engagement and climb the global leaderboard.`,
        ];
      }

      const caption =
        `🧠 <b>AI ANALYTICS INSIGHTS — ${escapeHtml(targetGroup.title)}</b>\n` +
        `🏆 Rank: <b>${rankLabel}</b> • 💬 Messages: <b>${stats.total_msgs.toLocaleString('en-US')}</b> • 👥 Active: <b>${stats.active_members}</b>\n\n` +
        bullets.map((b) => `• ${escapeHtml(b)}`).join('\n');

      const delivery = await sendPhotoWithTextFallback({
        chatId,
        replyToMessageId: message.message_id,
        filename: `aiinsights_${targetGroup.id}.png`,
        caption,
        fallbackText: caption,
        renderPng: () =>
          renderAiInsightsCardPng({
            groupTitle: targetGroup.title,
            modelLabel,
            totalMessages: stats.total_msgs,
            activeMembers: stats.active_members,
            rankLabel,
            headline: `Engagement Diagnostic • ${stats.today_msgs} msgs today / ${stats.week_msgs} this week`,
            bullets,
          }),
      });
      return {
        handled: true,
        failed: !delivery.ok,
        reason: delivery.usedPhoto ? 'aiinsights_photo_sent' : 'aiinsights_text_sent',
        command,
        replyMessageId: delivery.messageId,
      };
    }

    // --------------------------------------------------------
    // 6. GROUP STUDIO 2.0 (/groupstudio, /topicrank, /milestones, /autogoals, /managedchannels)
    // --------------------------------------------------------
    case 'groupstudio': {
      const group = isGroup ? await params.ensureGroupRegistered(message.chat) : null;
      if (!group) {
        return reply('🎛️ <b>GROUP STUDIO 2.0</b>\n\nRun <code>/groupstudio</code> inside a Telegram group to inspect analytics, top contributors, milestones, and auto-goals.');
      }
      const [agg, todayAgg, weekAgg, rankPos, totalGroups, goalRes] = await Promise.all([
        pool.query<{ total_msgs: number; active_members: number }>(
          `SELECT COALESCE(SUM(messages_count), 0)::int AS total_msgs,
                  COUNT(*) FILTER (WHERE messages_count > 0)::int AS active_members
           FROM group_user_stats WHERE group_id = $1`,
          [group.id]
        ),
        pool.query<{ today_msgs: number }>(
          `SELECT COALESCE(message_count, 0)::int AS today_msgs
           FROM daily_scores WHERE group_id = $1 AND score_date = $2 LIMIT 1`,
          [group.id, keys.dayKey]
        ),
        pool.query<{ week_msgs: number }>(
          `SELECT COALESCE(message_count, 0)::int AS week_msgs
           FROM weekly_scores WHERE group_id = $1 AND score_week = $2 LIMIT 1`,
          [group.id, keys.weekKey]
        ),
        getGroupRankPosition(group.id),
        getGroupGlobalCount(),
        pool.query<{ target_value: number; auto_scale: boolean }>(
          `SELECT target_value, auto_scale FROM group_studio_goals WHERE group_id = $1 AND goal_type = 'daily_messages'`,
          [group.id]
        ),
      ]);
      const st = {
        total_msgs: Number(agg.rows[0]?.total_msgs ?? 0),
        today_msgs: Number(todayAgg.rows[0]?.today_msgs ?? 0),
        week_msgs: Number(weekAgg.rows[0]?.week_msgs ?? 0),
        active_members: Number(agg.rows[0]?.active_members ?? 0),
      };
      const dailyTarget = goalRes.rows[0]?.target_value ?? 250;
      const pct = Math.min(100, Math.round((st.today_msgs / Math.max(1, dailyTarget)) * 100));
      const appUrl = getAppBaseUrl();

      return reply(
        `🎛️ <b>GROUP STUDIO 2.0 — ${escapeHtml(group.title)}</b>\n\n` +
          `🏆 Global Rank: <b>${rankPos ? `#${rankPos} / ${totalGroups}` : 'Unranked'}</b>\n` +
          `⭐ Score: <b>${Math.round(Number(group.allTimeScore || 0)).toLocaleString('en-US')}</b> • 👥 Members: <b>${Number(group.memberCount).toLocaleString('en-US')}</b>\n` +
          `💬 Total Messages: <b>${st.total_msgs.toLocaleString('en-US')}</b>\n` +
          `📊 Today: <b>${st.today_msgs}</b> / ${dailyTarget} goal (${pct}%) • Weekly: <b>${st.week_msgs}</b>\n` +
          `🔥 Active Contributors: <b>${st.active_members}</b>\n\n` +
          `<b>Studio Tools:</b> <code>/milestones</code> • <code>/autogoals</code> • <code>/topicrank</code> • <code>/managedchannels</code> • <code>/compare</code> • <code>/wrapped</code>`,
        appUrl
          ? { inline_keyboard: [[{ text: '📊 Open Group Studio Web Dashboard', url: `${appUrl}/analytics` }]] }
          : undefined
      );
    }

    case 'topicrank': {
      const group = isGroup ? await params.ensureGroupRegistered(message.chat) : null;
      if (!group) {
        return reply('🧵 <b>FORUM TOPIC RANKINGS</b>\n\nRun <code>/topicrank</code> inside a group or forum supergroup.');
      }
      const topicRows = await pool.query<{ event_type: string; cnt: number }>(
        `SELECT event_type, COUNT(*)::int AS cnt
         FROM activity_events
         WHERE group_id = $1
         GROUP BY event_type
         ORDER BY cnt DESC
         LIMIT 8`,
        [group.id]
      );
      if (topicRows.rows.length === 0) {
        return reply(`🧵 <b>ACTIVITY & TOPIC BREAKDOWN — ${escapeHtml(group.title)}</b>\n\nNo recorded activity events yet.`);
      }
      const lines = topicRows.rows.map(
        (r, i) => `${i + 1}. <b>${escapeHtml(r.event_type)}</b> — ${Number(r.cnt).toLocaleString('en-US')} events`
      );
      return reply(`🧵 <b>ACTIVITY & TOPIC RANKINGS — ${escapeHtml(group.title)}</b>\n\n${lines.join('\n')}`);
    }

    case 'milestones': {
      const group = isGroup ? await params.ensureGroupRegistered(message.chat) : null;
      if (!group) {
        return reply('🚩 <b>GROUP MILESTONES</b>\n\nRun <code>/milestones</code> inside a group.');
      }
      const agg = await pool.query<{ total_msgs: number }>(
        `SELECT COALESCE(SUM(messages_count), 0)::int AS total_msgs FROM group_user_stats WHERE group_id = $1`,
        [group.id]
      );
      const totalMsgs = Number(agg.rows[0]?.total_msgs ?? 0);
      const targets = [100, 500, 1000, 5000, 10000, 50000, 100000];
      const nextTarget = targets.find((t) => totalMsgs < t) || 250000;
      const lines = targets.map(
        (t) => `${totalMsgs >= t ? '✅' : '⏳'} <b>${t.toLocaleString('en-US')} Messages</b>`
      );
      return reply(
        `🚩 <b>GROUP MILESTONES — ${escapeHtml(group.title)}</b>\n` +
          `Current Recorded Messages: <b>${totalMsgs.toLocaleString('en-US')}</b>\n` +
          `Next Milestone: <b>${nextTarget.toLocaleString('en-US')}</b> (${Math.max(0, nextTarget - totalMsgs).toLocaleString('en-US')} to go)\n\n` +
          `${lines.join('\n')}`
      );
    }

    case 'autogoals': {
      const group = isGroup ? await params.ensureGroupRegistered(message.chat) : null;
      if (!group) {
        return reply('🎯 <b>AUTO-GOALS</b>\n\nRun <code>/autogoals [daily_target]</code> inside a group.');
      }
      const parsedTarget = args[0] ? Number(args[0]) : null;
      if (parsedTarget !== null) {
        if (!from || !(await isGroupAdminOrOwner(chatId, from.id))) {
          return reply('⛔ Only group administrators can update daily auto-goals.');
        }
        if (!Number.isInteger(parsedTarget) || parsedTarget < 10 || parsedTarget > 100_000) {
          return reply('⚠️ Daily goal must be an integer between 10 and 100,000. Example: <code>/autogoals 500</code>');
        }
        await pool.query(
          `INSERT INTO group_studio_goals (group_id, telegram_chat_id, goal_type, target_value, auto_scale, updated_by_user_id, updated_at)
           VALUES ($1,$2,'daily_messages',$3,TRUE,$4,NOW())
           ON CONFLICT (group_id, goal_type) DO UPDATE SET target_value = EXCLUDED.target_value, updated_by_user_id = EXCLUDED.updated_by_user_id, updated_at = NOW()`,
          [group.id, chatIdStr, parsedTarget, userIdStr]
        );
        return reply(`✅ Daily message goal for <b>${escapeHtml(group.title)}</b> set to <b>${parsedTarget.toLocaleString('en-US')} messages/day</b>.`);
      }

      const [goalRow, todayRow] = await Promise.all([
        pool.query<{ target_value: number; auto_scale: boolean }>(
          `SELECT target_value, auto_scale FROM group_studio_goals WHERE group_id = $1 AND goal_type = 'daily_messages'`,
          [group.id]
        ),
        pool.query<{ today_msgs: number }>(
          `SELECT COALESCE(message_count, 0)::int AS today_msgs FROM daily_scores WHERE group_id = $1 AND score_date = $2 LIMIT 1`,
          [group.id, keys.dayKey]
        ),
      ]);
      const target = goalRow.rows[0]?.target_value ?? 250;
      const todayMsgs = Number(todayRow.rows[0]?.today_msgs ?? 0);
      const pct = Math.min(100, Math.round((todayMsgs / Math.max(1, target)) * 100));

      return reply(
        `🎯 <b>AUTO-GOALS — ${escapeHtml(group.title)}</b>\n\n` +
          `Daily Message Target: <b>${target.toLocaleString('en-US')}</b>\n` +
          `Today's Progress: <b>${todayMsgs.toLocaleString('en-US')} / ${target.toLocaleString('en-US')}</b> (${pct}%)\n\n` +
          `Admins can update target: <code>/autogoals 500</code>`
      );
    }

    case 'managedchannels': {
      const chRows = await db.select().from(channels).orderBy(desc(channels.createdAt)).limit(15);
      if (chRows.length === 0) {
        return reply(
          `📡 <b>MANAGED CHANNELS</b>\n\n` +
            `No verified Telegram channels are connected yet.\n` +
            `Admins can add a channel with <code>/addchannel @channelusername</code>.`
        );
      }
      const lines = chRows.map(
        (c, i) =>
          `${i + 1}. <b>${escapeHtml(c.title)}</b>${c.username ? ` (@${escapeHtml(c.username)})` : ''} — ${escapeHtml(c.isActive ? c.botStatus : 'inactive')} • 👥 ${Number(c.memberCount).toLocaleString('en-US')}`
      );
      return reply(`📡 <b>MANAGED CHANNELS (${chRows.length})</b>\n\n${lines.join('\n')}`);
    }

    // --------------------------------------------------------
    // 7. EXPLORER & SEARCH (/explore, /search, /randomgroup, /myexplorer, /explorerprogress)
    // --------------------------------------------------------
    case 'explore':
    case 'randomgroup': {
      const publicGroups = await db
        .select()
        .from(groups)
        .where(and(eq(groups.isActive, true), eq(groups.rankingEnabled, true)))
        .orderBy(sql`RANDOM()`)
        .limit(command === 'randomgroup' ? 1 : 5);

      if (publicGroups.length === 0) {
        return reply('🧭 <b>COMMUNITY EXPLORER</b>\n\nNo active verified groups are available to explore right now.');
      }

      // Track explored group IDs for real Explorer progress
      const state = await getOrCreateUserArenaState(userIdStr);
      const explored = new Set(parseExploredIds(state.explored_group_ids));
      for (const g of publicGroups) explored.add(g.id);
      await pool.query(
        `UPDATE user_arena_rewards_state SET explored_group_ids = $2, updated_at = NOW() WHERE telegram_user_id = $1`,
        [userIdStr, JSON.stringify([...explored])]
      );

      const lines = publicGroups.map((g, i) => {
        const link = g.username ? `https://t.me/${g.username.replace(/^@/, '')}` : '';
        return `${i + 1}. <b>${escapeHtml(g.title)}</b>${g.username ? ` (@${escapeHtml(g.username)})` : ''}\n   🏷️ ${escapeHtml(g.category || 'General')} • 👥 ${Number(g.memberCount).toLocaleString('en-US')} • ⭐ ${Math.round(Number(g.allTimeScore || 0)).toLocaleString('en-US')}${link ? `\n   🔗 ${escapeHtml(link)}` : ''}`;
      });

      return reply(
        `🧭 <b>${command === 'randomgroup' ? 'RANDOM PUBLIC GROUP' : 'EXPLORE VERIFIED COMMUNITIES'}</b>\n\n` +
          `${lines.join('\n\n')}\n\n` +
          `📍 Explorer Progress Updated: <b>${explored.size}</b> unique group(s) discovered.`
      );
    }

    case 'search': {
      const q = rawArgsText.trim();
      if (!q) {
        return reply('🔍 <b>GLOBAL SEARCH</b>\n\nUsage: <code>/search &lt;group name, topic, or @username&gt;</code>');
      }
      const clean = q.replace(/^@/, '');
      const [foundGroups, foundUsers] = await Promise.all([
        db
          .select()
          .from(groups)
          .where(
            and(
              eq(groups.isActive, true),
              eq(groups.rankingEnabled, true),
              or(ilike(groups.title, `%${clean}%`), ilike(groups.username, `%${clean}%`), ilike(groups.category, `%${clean}%`))
            )
          )
          .orderBy(desc(groups.allTimeScore))
          .limit(5),
        db
          .select()
          .from(tgUserProfiles)
          .where(or(ilike(tgUserProfiles.username, `%${clean}%`), ilike(tgUserProfiles.firstName, `%${clean}%`)))
          .orderBy(desc(tgUserProfiles.xp))
          .limit(5),
      ]);

      const groupBlock =
        foundGroups.length > 0
          ? foundGroups.map((g) => `• 🏠 <b>${escapeHtml(g.title)}</b>${g.username ? ` (@${escapeHtml(g.username)})` : ''} — ⭐ ${Math.round(Number(g.allTimeScore || 0))}`).join('\n')
          : '• No matching public groups.';
      const userBlock =
        foundUsers.length > 0
          ? foundUsers.map((u) => `• 👤 <b>${escapeHtml(u.firstName)}</b>${u.username ? ` (@${escapeHtml(u.username)})` : ''} — Lv.${u.level} (${u.xp} XP)`).join('\n')
          : '• No matching users.';

      return reply(
        `🔍 <b>SEARCH RESULTS: ${escapeHtml(q)}</b>\n\n` +
          `<b>Public Groups:</b>\n${groupBlock}\n\n` +
          `<b>Users:</b>\n${userBlock}`
      );
    }

    case 'myexplorer':
    case 'explorerprogress': {
      const state = await getOrCreateUserArenaState(userIdStr);
      const explored = parseExploredIds(state.explored_group_ids);
      const totalPublicRes = await pool.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt FROM groups WHERE is_active = TRUE AND ranking_enabled = TRUE`
      );
      const totalPublic = Number(totalPublicRes.rows[0]?.cnt ?? 0);
      const pct = totalPublic > 0 ? Math.min(100, Math.round((explored.length / totalPublic) * 100)) : 0;

      return reply(
        `🧭 <b>EXPLORER PROGRESS — ${escapeHtml(userDisplayName)}</b>\n\n` +
          `📍 Communities Discovered: <b>${explored.length} / ${totalPublic}</b> (${pct}%)\n` +
          `🏅 Explorer Rank: <b>${explored.length >= 25 ? 'Master Scout' : explored.length >= 10 ? 'Pathfinder' : explored.length >= 3 ? 'Scout' : 'Newcomer'}</b>\n\n` +
          `Discover more groups with <code>/explore</code> or <code>/randomgroup</code>.`
      );
    }

    // --------------------------------------------------------
    // 8. PASSES, GIFTING, REFERRALS, SPOTLIGHT & POOLS
    // --------------------------------------------------------
    case 'aipass':
    case 'arenapass':
    case 'networkpro': {
      const paidRows = await db
        .select()
        .from(telegramStarsPayments)
        .where(and(eq(telegramStarsPayments.telegramUserId, userIdStr), eq(telegramStarsPayments.status, 'paid')))
        .orderBy(desc(telegramStarsPayments.createdAt))
        .limit(5);

      const passMeta =
        command === 'aipass'
          ? { title: 'KRISH AI PASS', desc: 'Priority Gemini catch-ups, custom group personas & AI insights reports.' }
          : command === 'arenapass'
            ? { title: 'KRISH ARENA PASS', desc: 'Enhanced mission tracking, Arena profile customization & Trophy badges.' }
            : { title: 'KRISH NETWORK PRO', desc: 'Multi-group Studio analytics, managed channel tools & priority support.' };

      const activeSubs =
        paidRows.length > 0
          ? paidRows.map((p) => `✅ <b>${escapeHtml(p.title)}</b> (${p.starsAmount} ⭐)`).join('\n')
          : '⚪ No active paid pass linked to your Telegram ID.';

      return reply(
        `💎 <b>${passMeta.title}</b>\n\n` +
          `${passMeta.desc}\n\n` +
          `<b>Your Verified Passes:</b>\n${activeSubs}\n\n` +
          `To view or activate official Telegram Stars plans, run <code>/stars</code> or <code>/premium</code>.`
      );
    }

    case 'gift': {
      if (!from) return reply('⚠️ Unable to identify sender.');
      const replyTarget = message.reply_to_message?.from;
      let targetId = replyTarget ? String(replyTarget.id) : '';
      let targetName = replyTarget
        ? [replyTarget.first_name, replyTarget.last_name].filter(Boolean).join(' ').trim() || replyTarget.username || `User ${replyTarget.id}`
        : '';
      let targetUsername: string | null = replyTarget?.username || null;
      let amountRaw = replyTarget ? args[0] : args[1];

      if (!replyTarget && args[0]) {
        const clean = args[0].replace(/^@/, '');
        if (/^\d{4,20}$/.test(clean)) {
          targetId = clean;
          targetName = `User ${clean}`;
        } else {
          const [u] = await db
            .select()
            .from(tgUserProfiles)
            .where(ilike(tgUserProfiles.username, clean))
            .limit(1);
          if (u) {
            targetId = u.telegramUserId;
            targetName = u.firstName;
            targetUsername = u.username;
          }
        }
      }

      const amount = Number(amountRaw);
      if (!targetId || !Number.isInteger(amount) || amount < 10 || amount > 1_000_000) {
        return reply(
          `🎁 <b>GIFT COINS</b>\n\n` +
            `Send coins from your balance to another member:\n` +
            `• Reply to a member: <code>/gift 250</code>\n` +
            `• By username: <code>/gift @username 250</code>\n` +
            `Limits: 10 to 1,000,000 coins.`
        );
      }

      if (targetId === userIdStr) {
        return reply('⚠️ You cannot gift coins to yourself.');
      }

      const senderProfile = await ensureTgUserProfile({
        telegramUserId: userIdStr,
        username: from.username || null,
        firstName: userDisplayName,
      });
      if (senderProfile.coins < amount) {
        return reply(`⚠️ Insufficient balance. You have <b>${senderProfile.coins.toLocaleString('en-US')} coins</b>.`);
      }

      const txBase = `gift_${userIdStr}_${targetId}_${Date.now()}`;
      await awardUserCoinsAndXp({
        telegramUserId: userIdStr,
        username: from.username || null,
        firstName: userDisplayName,
        coinsDelta: -amount,
        xpDelta: 5,
        txType: 'gift_sent',
        description: `Gifted ${amount} coins to ${targetName}`,
        txKey: `${txBase}_out`,
        telegramChatId: chatIdStr,
      });
      await awardUserCoinsAndXp({
        telegramUserId: targetId,
        username: targetUsername,
        firstName: targetName || `User ${targetId}`,
        coinsDelta: amount,
        xpDelta: 0,
        txType: 'gift_received',
        description: `Received ${amount} coin gift from ${userDisplayName}`,
        txKey: `${txBase}_in`,
        telegramChatId: chatIdStr,
      });

      return reply(
        `🎁 <b>GIFT DELIVERED!</b>\n\n` +
          `👤 From: <b>${escapeHtml(userDisplayName)}</b>\n` +
          `👑 To: <b>${escapeHtml(targetName)}</b>\n` +
          `💰 Amount: <b>${amount.toLocaleString('en-US')} coins</b>`
      );
    }

    case 'referrals': {
      const state = await getOrCreateUserArenaState(userIdStr);
      const countRes = await pool.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt FROM user_arena_rewards_state WHERE referred_by_user_id = $1`,
        [userIdStr]
      );
      const refCount = Number(countRes.rows[0]?.cnt ?? 0);
      const inviteLink = `https://t.me/cchatfightbot?start=ref_${encodeURIComponent(state.referral_code)}`;
      return reply(
        `🤝 <b>REFERRAL PROGRAM — ${escapeHtml(userDisplayName)}</b>\n\n` +
          `🎟️ Your Code: <code>${escapeHtml(state.referral_code)}</code>\n` +
          `👥 Verified Referrals: <b>${refCount}</b>\n` +
          `🔗 Share Link:\n<code>${escapeHtml(inviteLink)}</code>`
      );
    }

    case 'spotlight': {
      const spotRows = await pool.query<{
        title: string;
        username: string | null;
        score: number;
        member_count: number;
        pool_coins: number;
      }>(
        `SELECT g.title, g.username, g.all_time_score::numeric AS score, g.member_count, COALESCE(p.pool_coins, 0)::int AS pool_coins
         FROM groups g
         LEFT JOIN group_ai_pools p ON p.group_id = g.id
         WHERE g.is_active = TRUE AND g.ranking_enabled = TRUE
         ORDER BY COALESCE(p.pool_coins, 0) DESC, g.all_time_score DESC
         LIMIT 5`
      );
      if (spotRows.rows.length === 0) {
        return reply('🌟 <b>COMMUNITY SPOTLIGHT</b>\n\nNo public groups available for spotlight yet.');
      }
      const lines = spotRows.rows.map(
        (g, i) =>
          `${i + 1}. <b>${escapeHtml(g.title)}</b>${g.username ? ` (@${escapeHtml(g.username)})` : ''} — ⭐ ${Math.round(Number(g.score || 0)).toLocaleString('en-US')} pts • 🏦 Pool: ${Number(g.pool_coins).toLocaleString('en-US')} coins`
      );
      return reply(
        `🌟 <b>KRISH COMMUNITY SPOTLIGHT</b>\n\n${lines.join('\n')}\n\nBoost your group's pool with <code>/pool contribute 100</code>.`
      );
    }

    case 'pool': {
      const group = isGroup ? await params.ensureGroupRegistered(message.chat) : null;
      if (!group) {
        return reply('🏦 <b>GROUP COMMUNITY POOL</b>\n\nRun <code>/pool</code> inside a group to inspect or contribute coins.');
      }

      if (args[0]?.toLowerCase() === 'contribute' || args[0]?.toLowerCase() === 'add') {
        const amount = Number(args[1]);
        if (!Number.isInteger(amount) || amount < 50 || amount > 100_000) {
          return reply('⚠️ Contribution must be an integer between 50 and 100,000 coins: <code>/pool contribute 100</code>');
        }
        const profile = await ensureTgUserProfile({
          telegramUserId: userIdStr,
          username: from?.username || null,
          firstName: userDisplayName,
        });
        if (profile.coins < amount) {
          return reply(`⚠️ Insufficient coins. Your balance: <b>${profile.coins.toLocaleString('en-US')} coins</b>.`);
        }

        await awardUserCoinsAndXp({
          telegramUserId: userIdStr,
          username: from?.username || null,
          firstName: userDisplayName,
          coinsDelta: -amount,
          xpDelta: Math.min(200, Math.floor(amount / 10)),
          txType: 'group_pool_contribute',
          description: `Contributed ${amount} coins to ${group.title} pool`,
          txKey: `pool_${group.id}_${userIdStr}_${Date.now()}`,
          telegramChatId: chatIdStr,
        });

        const upd = await pool.query<{ pool_coins: number; contributors_count: number }>(
          `INSERT INTO group_ai_pools (group_id, telegram_chat_id, pool_coins, contributors_count, updated_at)
           VALUES ($1,$2,$3,1,NOW())
           ON CONFLICT (group_id) DO UPDATE SET
             pool_coins = group_ai_pools.pool_coins + EXCLUDED.pool_coins,
             contributors_count = group_ai_pools.contributors_count + 1,
             updated_at = NOW()
           RETURNING pool_coins, contributors_count`,
          [group.id, chatIdStr, amount]
        );

        return reply(
          `🏦 <b>POOL CONTRIBUTION RECEIVED!</b>\n\n` +
            `🏠 Group: <b>${escapeHtml(group.title)}</b>\n` +
            `💰 Added: <b>+${amount.toLocaleString('en-US')} coins</b>\n` +
            `🏦 Total Pool: <b>${Number(upd.rows[0].pool_coins).toLocaleString('en-US')} coins</b>`
        );
      }

      const row = await pool.query<{ pool_coins: number; contributors_count: number }>(
        `SELECT pool_coins, contributors_count FROM group_ai_pools WHERE group_id = $1`,
        [group.id]
      );
      const poolCoins = Number(row.rows[0]?.pool_coins ?? 0);
      const contribCount = Number(row.rows[0]?.contributors_count ?? 0);
      return reply(
        `🏦 <b>GROUP COMMUNITY POOL — ${escapeHtml(group.title)}</b>\n\n` +
          `💰 Pool Balance: <b>${poolCoins.toLocaleString('en-US')} coins</b>\n` +
          `🤝 Contributions: <b>${contribCount}</b>\n\n` +
          `Support this group's spotlight pool:\n<code>/pool contribute 100</code>`
      );
    }

    default:
      return { handled: false, failed: false, reason: 'unhandled_arena_command', command };
  }
}

export async function handleArenaAnalyticsCallbackQuery(
  callback: TelegramCallbackQuery
): Promise<{ handled: boolean; failed?: boolean; reason: string }> {
  const data = callback.data || '';
  if (!data.startsWith('aa:')) {
    return { handled: false, reason: 'not_arena_analytics_callback' };
  }

  const chat = callback.message?.chat;
  const from = callback.from;
  if (!chat || !from) {
    await answerTelegramCallbackQuery(callback.id, 'Panel unavailable.', true);
    return { handled: true, reason: 'aa_missing_context' };
  }

  const action = data.slice(3);
  const cmdMap: Record<string, string> = {
    missions: 'missions',
    xpvault: 'xpvault',
    trophies: 'trophies',
    rivals: 'rivals',
    claim_daily: 'dailymission',
    claim_weekly: 'weeklychest',
  };
  const mapped = cmdMap[action];
  if (!mapped) {
    await answerTelegramCallbackQuery(callback.id, 'Unknown Arena action.', true);
    return { handled: true, reason: 'aa_unknown_action' };
  }

  await answerTelegramCallbackQuery(callback.id, `Loading /${mapped}...`, false);
  const syntheticMsg: TelegramMessage = {
    message_id: callback.message!.message_id,
    chat,
    from,
    date: Math.floor(Date.now() / 1000),
    text: `/${mapped}`,
  };
  await handleArenaAnalyticsCommand({
    updateId: 0,
    command: mapped,
    rawArgsText: '',
    args: [],
    message: syntheticMsg,
    ensureGroupRegistered: async () => null,
  });
  return { handled: true, reason: `aa_cb:${mapped}` };
}
