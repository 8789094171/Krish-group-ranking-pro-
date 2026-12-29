import { and, desc, eq, gte, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  activityEvents,
  channels,
  dailyScores,
  groupMembers,
  groups,
  groupUserStats,
  hangmanSessions,
  userGifts,
} from '../db/schema.ts';
import { escapeHtml, getPeriodKeysUtc } from './bot-leaderboard.ts';
import { formatBotCard, resolveEmojiSlot } from './bot-reply-formatter.ts';
import type { TelegramCallbackQuery } from './broadcast-commands.ts';
import { getTelegramActorContext, isAuthorizedTelegramAdmin } from './broadcast.ts';
import {
  countUserBroadcastJobsToday,
  getOrCreateGroupSettings,
  getOrCreateUserPermissions,
  updateGroupSettings,
} from './platform.ts';
import {
  answerTelegramCallbackQuery,
  editTelegramMessageText,
  isTelegramChatAdministrator,
  sendTelegramMessage,
} from './telegram.ts';
import { maybeNotifyTierPromotion } from './ranking-pro-upgrades.ts';

type TelegramInlineKeyboardMarkup = {
  inline_keyboard: Array<Array<{ text: string; callback_data?: string; url?: string }>>;
};

type TelegramMessage = {
  message_id: number;
  date: number;
  text?: string;
  caption?: string;
  chat: { id: number; type: string; title?: string; username?: string };
  from?: {
    id: number;
    is_bot?: boolean;
    first_name?: string;
    last_name?: string;
    username?: string;
  };
};

export const PRO_COMMAND_NAMES: ReadonlySet<string> = new Set([
  'rankings',
  'topgame',
  'topusers',
  'topgroups',
  'profile',
  'mygifts',
  'mytop',
  'groupstats',
  'hangman',
  'stophangman',
  'settings',
  'today',
  'week',
  'overall',
  'topmembers',
]);

type GroupRow = typeof groups.$inferSelect;

interface HangmanWordEntry {
  word: string;
  category: string;
  hint: string;
}

const HANGMAN_WORD_BANK: readonly HangmanWordEntry[] = [
  { word: 'TELEGRAM', category: 'Technology', hint: 'Cloud-based messaging platform' },
  { word: 'ALGORITHM', category: 'Technology', hint: 'Step-by-step problem solving logic' },
  { word: 'DATABASE', category: 'Technology', hint: 'Structured persistent data storage' },
  { word: 'KEYBOARD', category: 'Technology', hint: 'Primary typing input device' },
  { word: 'SATELLITE', category: 'Space', hint: 'Orbits a planet to relay signals' },
  { word: 'ASTRONAUT', category: 'Space', hint: 'Trained human space explorer' },
  { word: 'GALAXY', category: 'Space', hint: 'Massive system of billions of stars' },
  { word: 'NEBULA', category: 'Space', hint: 'Giant interstellar cloud of dust and gas' },
  { word: 'HIMALAYA', category: 'Geography', hint: 'Highest mountain range on Earth' },
  { word: 'AUSTRALIA', category: 'Countries', hint: 'Country and continent in the Southern Hemisphere' },
  { word: 'SINGAPORE', category: 'Countries', hint: 'Island city-state in Southeast Asia' },
  { word: 'PORTUGAL', category: 'Countries', hint: 'European country on the Iberian Peninsula' },
  { word: 'ELEPHANT', category: 'Animals', hint: 'Largest living land mammal' },
  { word: 'PENGUIN', category: 'Animals', hint: 'Flightless tuxedo-patterned seabird' },
  { word: 'CHEETAH', category: 'Animals', hint: 'Fastest land sprinter in nature' },
  { word: 'DOLPHIN', category: 'Animals', hint: 'Highly intelligent marine mammal' },
  { word: 'CHAMPION', category: 'Sports', hint: 'Title awarded to the overall winner' },
  { word: 'MARATHON', category: 'Sports', hint: 'Long-distance running race of 42.2 km' },
  { word: 'CRICKET', category: 'Sports', hint: 'Bat-and-ball sport played with wickets' },
  { word: 'OLYMPICS', category: 'Sports', hint: 'Global multi-sport tournament every four years' },
  { word: 'VOLCANO', category: 'Nature', hint: 'Mountain that can erupt molten lava' },
  { word: 'RAINBOW', category: 'Nature', hint: 'Seven-color arc seen after sunlight meets rain' },
  { word: 'WATERFALL', category: 'Nature', hint: 'River cascading steeply over a cliff' },
  { word: 'DIAMOND', category: 'Science', hint: 'Hardest naturally occurring crystal' },
  { word: 'GRAVITY', category: 'Science', hint: 'Invisible force keeping planets in orbit' },
  { word: 'MOLECULE', category: 'Science', hint: 'Two or more atoms bonded together' },
  { word: 'SPECTRUM', category: 'Science', hint: 'Full band of visible light wavelengths' },
  { word: 'ESPRESSO', category: 'Food', hint: 'Concentrated Italian coffee shot' },
  { word: 'CHOCOLATE', category: 'Food', hint: 'Sweet treat crafted from roasted cacao' },
  { word: 'AVOCADO', category: 'Food', hint: 'Creamy green fruit used for guacamole' },
  { word: 'SYMPHONY', category: 'Culture', hint: 'Extended musical composition for an orchestra' },
  { word: 'TREASURE', category: 'Adventure', hint: 'Hidden collection of precious riches' },
  { word: 'COMPASS', category: 'Adventure', hint: 'Magnetic instrument pointing north' },
  { word: 'LABYRINTH', category: 'Adventure', hint: 'Intricate maze of winding pathways' },
  { word: 'VICTORY', category: 'Gaming', hint: 'Achieving triumph in a match' },
  { word: 'STRATEGY', category: 'Gaming', hint: 'Careful long-term plan to win' },
];

const HANGMAN_STAGES: readonly string[] = [
  '  +---+\n  |   |\n      |\n      |\n      |\n      |\n=========',
  '  +---+\n  |   |\n  O   |\n      |\n      |\n      |\n=========',
  '  +---+\n  |   |\n  O   |\n  |   |\n      |\n      |\n=========',
  '  +---+\n  |   |\n  O   |\n /|   |\n      |\n      |\n=========',
  '  +---+\n  |   |\n  O   |\n /|\\  |\n      |\n      |\n=========',
  '  +---+\n  |   |\n  O   |\n /|\\  |\n /    |\n      |\n=========',
  '  +---+\n  |   |\n  O   |\n /|\\  |\n / \\  |\n      |\n=========',
];

// Concurrency lock per Hangman session ID to prevent duplicate letter/reward processing
const activeHangmanLocks = new Set<number>();

function formatDisplayName(
  firstName?: string | null,
  lastName?: string | null,
  username?: string | null,
  fallbackId?: string
): string {
  const full = [firstName || '', lastName || ''].join(' ').trim();
  if (full) return full;
  if (username) return `@${username.replace(/^@/, '')}`;
  return fallbackId ? `User ${fallbackId}` : 'Member';
}

function rankMedal(rank: number): string {
  if (rank === 1) return '🥇';
  if (rank === 2) return '🥈';
  if (rank === 3) return '🥉';
  return `#${rank}`;
}

function formatDateShort(dt: Date | string | null | undefined): string {
  if (!dt) return '—';
  const d = dt instanceof Date ? dt : new Date(dt);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toISOString().slice(0, 10);
}

async function canRunGroupAdminCommand(params: {
  chatId: number | string;
  userId?: number;
  username?: string;
}): Promise<{ allowed: boolean; actorUid: string | null; reason: string }> {
  const actor = await getTelegramActorContext(params.userId, params.username);
  if (actor.isAdmin) {
    return { allowed: true, actorUid: actor.profileUid, reason: 'platform_admin' };
  }
  if (!params.userId) {
    return { allowed: false, actorUid: null, reason: 'missing_user' };
  }
  const tgCheck = await isTelegramChatAdministrator(params.chatId, params.userId);
  if (tgCheck.isAdmin) {
    return { allowed: true, actorUid: actor.profileUid, reason: `group_${tgCheck.status}` };
  }
  return {
    allowed: false,
    actorUid: actor.profileUid,
    reason: tgCheck.error || `not_group_admin:${tgCheck.status}`,
  };
}

async function resolveTargetGroup(params: {
  query: string;
  chat: TelegramMessage['chat'];
  ensureGroupRegistered: (chatId: string) => Promise<GroupRow | null>;
}): Promise<GroupRow | null> {
  const q = params.query.trim();
  if (!q) {
    if (params.chat.type === 'group' || params.chat.type === 'supergroup') {
      return await params.ensureGroupRegistered(String(params.chat.id));
    }
    return null;
  }

  const allGroups = await db.select().from(groups).where(eq(groups.isActive, true));
  if (/^-?\d+$/.test(q)) {
    const byChat = allGroups.find((g) => g.telegramChatId === q);
    if (byChat) return byChat;
    if (/^\d{1,6}$/.test(q)) {
      const byId = allGroups.find((g) => g.id === Number(q));
      if (byId) return byId;
    }
  }
  const normalized = q.replace(/^@/, '').toLowerCase();
  return (
    allGroups.find((g) => g.username && g.username.toLowerCase() === normalized) ??
    allGroups.find((g) => g.title.toLowerCase().includes(normalized)) ??
    null
  );
}

/**
 * Backfill group_user_stats from existing group_members if a verified group
 * already has historical observed messages before group_user_stats was introduced.
 */
async function ensureGroupUserStatsSynced(groupId: number): Promise<void> {
  const [existingCount] = await db
    .select({ cnt: sql<number>`count(*)::int` })
    .from(groupUserStats)
    .where(eq(groupUserStats.groupId, groupId));

  if ((existingCount?.cnt ?? 0) > 0) return;

  const members = await db
    .select()
    .from(groupMembers)
    .where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.isBot, false)))
    .limit(500);

  if (members.length === 0) return;

  for (const m of members) {
    if (m.messageCount <= 0) continue;
    await db
      .insert(groupUserStats)
      .values({
        groupId: m.groupId,
        telegramChatId: m.telegramChatId,
        telegramUserId: m.telegramUserId,
        username: m.username,
        firstName: m.firstName || 'Member',
        lastName: m.lastName,
        rankingPoints: m.messageCount,
        gamePoints: 0,
        gamesPlayed: 0,
        gamesWon: 0,
        gamesLost: 0,
        messagesCount: m.messageCount,
        lastActiveAt: m.lastSeenAt,
      })
      .onConflictDoNothing({
        target: [groupUserStats.groupId, groupUserStats.telegramUserId],
      });
  }
}

/**
 * Award a persistent gift to a user (increments quantity if repeatable, or grants once for milestones).
 */
export async function awardUserGift(params: {
  telegramUserId: string;
  groupId?: number | null;
  giftKey: string;
  giftName: string;
  giftEmoji: string;
  source: string;
  repeatable?: boolean;
}): Promise<boolean> {
  try {
    if (params.repeatable) {
      await db
        .insert(userGifts)
        .values({
          telegramUserId: params.telegramUserId,
          groupId: params.groupId ?? null,
          giftKey: params.giftKey,
          giftName: params.giftName,
          giftEmoji: params.giftEmoji,
          quantity: 1,
          source: params.source,
          awardedAt: new Date(),
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: [userGifts.telegramUserId, userGifts.giftKey],
          set: {
            quantity: sql`${userGifts.quantity} + 1`,
            giftName: params.giftName,
            giftEmoji: params.giftEmoji,
            updatedAt: new Date(),
          },
        });
      return true;
    }

    const inserted = await db
      .insert(userGifts)
      .values({
        telegramUserId: params.telegramUserId,
        groupId: params.groupId ?? null,
        giftKey: params.giftKey,
        giftName: params.giftName,
        giftEmoji: params.giftEmoji,
        quantity: 1,
        source: params.source,
        awardedAt: new Date(),
        updatedAt: new Date(),
      })
      .onConflictDoNothing({
        target: [userGifts.telegramUserId, userGifts.giftKey],
      })
      .returning({ id: userGifts.id });

    return inserted.length > 0;
  } catch (err) {
    console.warn('[Pro Commands] Failed to award user gift:', err);
    return false;
  }
}

/**
 * Called from ranking.ts whenever a human member sends a verified accepted message in a group.
 * Respects group settings (rankingEnabled, pointsPerMessage) and awards milestone gifts cleanly.
 */
export async function recordUserActivityPoints(params: {
  groupId: number;
  telegramChatId: string;
  user: {
    id: number;
    is_bot?: boolean;
    first_name?: string;
    last_name?: string;
    username?: string;
  };
  rankingEnabled: boolean;
  pointsPerMessage: number;
  boostMultiplier?: number;
}): Promise<void> {
  if (!params.user || params.user.is_bot) return;

  const tgUserId = String(params.user.id);
  const baseDelta = Math.max(1, Math.min(20, params.pointsPerMessage || 1));
  const mult = Math.max(1, Math.min(5, params.boostMultiplier || 1));
  const deltaPoints = params.rankingEnabled ? Math.max(1, Math.min(100, Math.round(baseDelta * mult))) : 0;
  const now = new Date();

  try {
    const [row] = await db
      .insert(groupUserStats)
      .values({
        groupId: params.groupId,
        telegramChatId: params.telegramChatId,
        telegramUserId: tgUserId,
        username: params.user.username ?? null,
        firstName: (params.user.first_name || 'Member').slice(0, 120),
        lastName: params.user.last_name ? params.user.last_name.slice(0, 120) : null,
        rankingPoints: deltaPoints,
        gamePoints: 0,
        gamesPlayed: 0,
        gamesWon: 0,
        gamesLost: 0,
        messagesCount: 1,
        lastActiveAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [groupUserStats.groupId, groupUserStats.telegramUserId],
        set: {
          username: params.user.username ?? null,
          firstName: (params.user.first_name || 'Member').slice(0, 120),
          lastName: params.user.last_name ? params.user.last_name.slice(0, 120) : null,
          rankingPoints: sql`${groupUserStats.rankingPoints} + ${deltaPoints}`,
          messagesCount: sql`${groupUserStats.messagesCount} + 1`,
          lastActiveAt: now,
          updatedAt: now,
        },
      })
      .returning({
        messagesCount: groupUserStats.messagesCount,
        rankingPoints: groupUserStats.rankingPoints,
      });

    if (row) {
      if (deltaPoints > 0) {
        const previousPoints = Math.max(0, row.rankingPoints - deltaPoints);
        const displayName = formatDisplayName(
          params.user.first_name,
          params.user.last_name,
          params.user.username,
          tgUserId
        );
        void maybeNotifyTierPromotion({
          telegramChatId: params.telegramChatId,
          userId: tgUserId,
          displayName,
          previousPoints,
          newPoints: row.rankingPoints,
        }).catch(() => {});
      }

      if (row.messagesCount === 1) {
        await awardUserGift({
          telegramUserId: tgUserId,
          groupId: params.groupId,
          giftKey: 'first_spark_gift',
          giftName: 'First Activity Spark',
          giftEmoji: '✨',
          source: 'ranking_milestone',
        });
      } else if (row.messagesCount === 25) {
        await awardUserGift({
          telegramUserId: tgUserId,
          groupId: params.groupId,
          giftKey: 'active_chatter_25',
          giftName: 'Active Contributor Box',
          giftEmoji: '🎁',
          source: 'ranking_milestone',
        });
      } else if (row.messagesCount === 100) {
        await awardUserGift({
          telegramUserId: tgUserId,
          groupId: params.groupId,
          giftKey: 'elite_member_100',
          giftName: 'Elite Group Crown',
          giftEmoji: '👑',
          source: 'ranking_milestone',
        });
      }
    }
  } catch (err) {
    console.warn('[Pro Commands] Failed to record user activity points:', err);
  }
}

// ============================================================
// PAGINATED LEADERBOARD BUILDERS (/rankings, /topgame, /topusers, /topgroups)
// ============================================================

const PAGE_SIZE = 10;

async function buildGroupRankingsView(
  group: GroupRow,
  pageInput: number,
  period: 'overall' | 'today' | 'week' = 'overall'
): Promise<{
  text: string;
  replyMarkup: TelegramInlineKeyboardMarkup;
}> {
  await ensureGroupUserStatsSynced(group.id);

  const now = new Date();
  const startOfTodayUtc = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const sevenDaysAgoUtc = new Date(now.getTime() - 7 * 86400_000);

  const whereClause =
    period === 'today'
      ? and(eq(groupUserStats.groupId, group.id), gte(groupUserStats.lastActiveAt, startOfTodayUtc))
      : period === 'week'
      ? and(eq(groupUserStats.groupId, group.id), gte(groupUserStats.lastActiveAt, sevenDaysAgoUtc))
      : eq(groupUserStats.groupId, group.id);

  const [countRow] = await db
    .select({ cnt: sql<number>`count(*)::int` })
    .from(groupUserStats)
    .where(whereClause);

  const totalCount = countRow?.cnt ?? 0;
  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE));
  const page = Math.max(1, Math.min(totalPages, pageInput));
  const offset = (page - 1) * PAGE_SIZE;

  const rows = await db
    .select()
    .from(groupUserStats)
    .where(whereClause)
    .orderBy(
      desc(sql`(${groupUserStats.rankingPoints} + ${groupUserStats.gamePoints})`),
      desc(groupUserStats.messagesCount),
      desc(groupUserStats.lastActiveAt)
    )
    .limit(PAGE_SIZE)
    .offset(offset);

  const periodBadge =
    period === 'today' ? "Today's Activity" : period === 'week' ? 'Weekly Activity' : 'Overall Leaderboard';

  const starIcon = resolveEmojiSlot('star', '⭐');
  const lines: string[] = [
    `<i>Page ${page}/${totalPages} · ${totalCount} active member${totalCount === 1 ? '' : 's'}</i>`,
    '',
  ];

  if (rows.length === 0) {
    lines.push(
      `<i>No member activity recorded for ${periodBadge.toLowerCase()} yet.</i>`,
      'Send messages or play <code>/hangman</code> in this group to climb the leaderboard!'
    );
  } else {
    rows.forEach((row, idx) => {
      const rank = offset + idx + 1;
      const totalPts = row.rankingPoints + row.gamePoints;
      const name = escapeHtml(formatDisplayName(row.firstName, row.lastName, row.username, row.telegramUserId));
      const handle = row.username ? ` (@${escapeHtml(row.username)})` : '';
      lines.push(
        `${rankMedal(rank)} <b>${name}</b>${handle}\n` +
          `    ${starIcon} <b>${totalPts.toLocaleString()}</b> pts (Chat: ${row.rankingPoints} · Game: ${row.gamePoints}) · 💬 ${row.messagesCount}`
      );
    });
  }

  const prevPage = page > 1 ? page - 1 : totalPages;
  const nextPage = page < totalPages ? page + 1 : 1;
  const navRow: Array<{ text: string; callback_data: string }> =
    totalPages > 1
      ? [
          { text: '⏮ 1', callback_data: `rk:period:${group.id}:${period}:1` },
          { text: `⬅️ ${prevPage}`, callback_data: `rk:period:${group.id}:${period}:${prevPage}` },
          { text: `🔄 ${page}/${totalPages}`, callback_data: `rk:noop:${page}:${totalPages}` },
          { text: `${nextPage} ➡️`, callback_data: `rk:period:${group.id}:${period}:${nextPage}` },
          { text: `${totalPages} ⏭`, callback_data: `rk:period:${group.id}:${period}:${totalPages}` },
        ]
      : [{ text: `🔄 ${page}/${totalPages}`, callback_data: `rk:noop:${page}:${totalPages}` }];

  return {
    text: formatBotCard({
      theme: 'ranking',
      title: `${group.title} — ${periodBadge}`,
      statusBadge: `PAGE ${page}/${totalPages}`,
      lines,
    }),
    replyMarkup: {
      inline_keyboard: [
        navRow,
        [
          { text: period === 'overall' ? '• Overall •' : 'Overall', callback_data: `rk:period:${group.id}:overall:1` },
          { text: period === 'today' ? '• Today •' : 'Today', callback_data: `rk:period:${group.id}:today:1` },
          { text: period === 'week' ? '• Week •' : 'Week', callback_data: `rk:period:${group.id}:week:1` },
        ],
        [
          { text: '🎮 Game Points', callback_data: `tg:page:${group.id}:1` },
          { text: '🌍 Top Groups', callback_data: 'tgrp:page:1' },
          { text: '👤 My Profile', callback_data: `rk:myprofile:${group.id}` },
        ],
        [
          { text: '🏠 Main Menu', callback_data: 'home:main' },
          { text: '✕ Close', callback_data: 'kui:close' },
        ],
      ],
    },
  };
}

async function buildGroupGameLeaderboardView(group: GroupRow, pageInput: number): Promise<{
  text: string;
  replyMarkup: TelegramInlineKeyboardMarkup;
}> {
  const [countRow] = await db
    .select({ cnt: sql<number>`count(*)::int` })
    .from(groupUserStats)
    .where(
      and(
        eq(groupUserStats.groupId, group.id),
        sql`(${groupUserStats.gamePoints} > 0 OR ${groupUserStats.gamesPlayed} > 0)`
      )
    );

  const totalCount = countRow?.cnt ?? 0;
  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE));
  const page = Math.max(1, Math.min(totalPages, pageInput));
  const offset = (page - 1) * PAGE_SIZE;

  const rows = await db
    .select()
    .from(groupUserStats)
    .where(
      and(
        eq(groupUserStats.groupId, group.id),
        sql`(${groupUserStats.gamePoints} > 0 OR ${groupUserStats.gamesPlayed} > 0)`
      )
    )
    .orderBy(
      desc(groupUserStats.gamePoints),
      desc(groupUserStats.gamesWon),
      desc(groupUserStats.gamesPlayed)
    )
    .limit(PAGE_SIZE)
    .offset(offset);

  const lines: string[] = [
    `🎮 <b>Game Points Leaderboard — ${escapeHtml(group.title)}</b>`,
    `<i>Page ${page}/${totalPages} · ${totalCount} game player${totalCount === 1 ? '' : 's'}</i>`,
    '',
  ];

  if (rows.length === 0) {
    lines.push(
      '<i>No game points recorded in this group yet.</i>',
      'Group admins can launch a live round with <code>/hangman</code> to award game points!'
    );
  } else {
    rows.forEach((row, idx) => {
      const rank = offset + idx + 1;
      const name = escapeHtml(formatDisplayName(row.firstName, row.lastName, row.username, row.telegramUserId));
      lines.push(
        `${rankMedal(rank)} <b>${name}</b> — 🎯 <b>${row.gamePoints.toLocaleString()}</b> pts\n` +
          `    🏅 Wins: <b>${row.gamesWon}</b> · Losses: ${row.gamesLost} · Played: ${row.gamesPlayed}`
      );
    });
  }

  const prevPage = page > 1 ? page - 1 : totalPages;
  const nextPage = page < totalPages ? page + 1 : 1;
  const navRow: Array<{ text: string; callback_data: string }> =
    totalPages > 1
      ? [
          { text: '⏮ 1', callback_data: `tg:page:${group.id}:1` },
          { text: `⬅️ ${prevPage}`, callback_data: `tg:page:${group.id}:${prevPage}` },
          { text: `🔄 ${page}/${totalPages}`, callback_data: `tg:noop:${page}:${totalPages}` },
          { text: `${nextPage} ➡️`, callback_data: `tg:page:${group.id}:${nextPage}` },
          { text: `${totalPages} ⏭`, callback_data: `tg:page:${group.id}:${totalPages}` },
        ]
      : [{ text: `🔄 ${page}/${totalPages}`, callback_data: `tg:noop:${page}:${totalPages}` }];

  return {
    text: lines.join('\n'),
    replyMarkup: {
      inline_keyboard: [
        navRow,
        [
          { text: '🏆 Group Rankings', callback_data: `rk:page:${group.id}:1` },
          { text: '🌍 Global Users', callback_data: 'tu:page:1' },
        ],
        [
          { text: '🏠 Main Menu', callback_data: 'home:main' },
          { text: '✕ Close', callback_data: 'kui:close' },
        ],
      ],
    },
  };
}

async function buildGlobalTopUsersView(pageInput: number): Promise<{
  text: string;
  replyMarkup: TelegramInlineKeyboardMarkup;
}> {
  // Strictly deduplicated by telegram_user_id using SQL GROUP BY
  const [countRow] = await db
    .select({
      cnt: sql<number>`count(distinct ${groupUserStats.telegramUserId})::int`,
    })
    .from(groupUserStats);

  const totalCount = countRow?.cnt ?? 0;
  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE));
  const page = Math.max(1, Math.min(totalPages, pageInput));
  const offset = (page - 1) * PAGE_SIZE;

  const rows = await db
    .select({
      telegramUserId: groupUserStats.telegramUserId,
      firstName: sql<string>`max(${groupUserStats.firstName})`,
      lastName: sql<string | null>`max(${groupUserStats.lastName})`,
      username: sql<string | null>`max(${groupUserStats.username})`,
      totalRankingPoints: sql<number>`coalesce(sum(${groupUserStats.rankingPoints}), 0)::int`,
      totalGamePoints: sql<number>`coalesce(sum(${groupUserStats.gamePoints}), 0)::int`,
      totalPoints: sql<number>`coalesce(sum(${groupUserStats.rankingPoints} + ${groupUserStats.gamePoints}), 0)::int`,
      totalMessages: sql<number>`coalesce(sum(${groupUserStats.messagesCount}), 0)::int`,
      totalWins: sql<number>`coalesce(sum(${groupUserStats.gamesWon}), 0)::int`,
      groupsCount: sql<number>`count(distinct ${groupUserStats.groupId})::int`,
    })
    .from(groupUserStats)
    .groupBy(groupUserStats.telegramUserId)
    .orderBy(
      desc(sql`coalesce(sum(${groupUserStats.rankingPoints} + ${groupUserStats.gamePoints}), 0)`),
      desc(sql`coalesce(sum(${groupUserStats.messagesCount}), 0)`),
      groupUserStats.telegramUserId
    )
    .limit(PAGE_SIZE)
    .offset(offset);

  const starIcon = resolveEmojiSlot('star', '⭐');
  const lines: string[] = [
    `<i>Page ${page}/${totalPages} · ${totalCount.toLocaleString()} unique Telegram user${totalCount === 1 ? '' : 's'} (deduplicated)</i>`,
    '',
  ];

  if (rows.length === 0) {
    lines.push('<i>No global user activity recorded yet. Participate in any verified group to appear here!</i>');
  } else {
    rows.forEach((row, idx) => {
      const rank = offset + idx + 1;
      const name = escapeHtml(formatDisplayName(row.firstName, row.lastName, row.username, row.telegramUserId));
      const handle = row.username ? ` (@${escapeHtml(row.username)})` : '';
      lines.push(
        `${rankMedal(rank)} <b>${name}</b>${handle}\n` +
          `    ${starIcon} <b>${row.totalPoints.toLocaleString()}</b> pts (Rank: ${row.totalRankingPoints} · Game: ${row.totalGamePoints}) · 👥 ${row.groupsCount} grp`
      );
    });
  }

  const prevPage = page > 1 ? page - 1 : totalPages;
  const nextPage = page < totalPages ? page + 1 : 1;
  const navRow: Array<{ text: string; callback_data: string }> =
    totalPages > 1
      ? [
          { text: '⏮ 1', callback_data: 'tu:page:1' },
          { text: `⬅️ ${prevPage}`, callback_data: `tu:page:${prevPage}` },
          { text: `🔄 ${page}/${totalPages}`, callback_data: `tu:noop:${page}:${totalPages}` },
          { text: `${nextPage} ➡️`, callback_data: `tu:page:${nextPage}` },
          { text: `${totalPages} ⏭`, callback_data: `tu:page:${totalPages}` },
        ]
      : [{ text: `🔄 ${page}/${totalPages}`, callback_data: `tu:noop:${page}:${totalPages}` }];

  return {
    text: formatBotCard({
      theme: 'ranking',
      title: 'Global Top Users Leaderboard',
      statusBadge: `PAGE ${page}/${totalPages}`,
      lines,
    }),
    replyMarkup: {
      inline_keyboard: [
        navRow,
        [{ text: '🌐 Global Top Groups', callback_data: 'tgrp:page:1' }],
        [
          { text: '🏠 Main Menu', callback_data: 'home:main' },
          { text: '✕ Close', callback_data: 'kui:close' },
        ],
      ],
    },
  };
}

async function buildGlobalTopGroupsView(pageInput: number): Promise<{
  text: string;
  replyMarkup: TelegramInlineKeyboardMarkup;
}> {
  const [countRow] = await db
    .select({ cnt: sql<number>`count(*)::int` })
    .from(groups)
    .where(eq(groups.isActive, true));

  const totalCount = countRow?.cnt ?? 0;
  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE));
  const page = Math.max(1, Math.min(totalPages, pageInput));
  const offset = (page - 1) * PAGE_SIZE;

  const rows = await db
    .select()
    .from(groups)
    .where(eq(groups.isActive, true))
    .orderBy(desc(groups.allTimeScore), desc(groups.totalVerifiedEvents), desc(groups.memberCount))
    .limit(PAGE_SIZE)
    .offset(offset);

  const starIcon = resolveEmojiSlot('star', '⭐');
  const boltIcon = resolveEmojiSlot('bolt', '⚡');
  const lines: string[] = [
    `<i>Page ${page}/${totalPages} · ${totalCount.toLocaleString()} verified active group${totalCount === 1 ? '' : 's'}</i>`,
    '',
  ];

  if (rows.length === 0) {
    lines.push('<i>No verified groups ranked yet. Add the bot to your Telegram group to auto-activate!</i>');
  } else {
    rows.forEach((g, idx) => {
      const rank = offset + idx + 1;
      const handle = g.username ? ` (@${escapeHtml(g.username)})` : '';
      lines.push(
        `${rankMedal(rank)} <b>${escapeHtml(g.title)}</b>${handle}\n` +
          `    ${starIcon} <b>${Number(g.allTimeScore).toFixed(1)}</b> pts · 👥 ${g.memberCount.toLocaleString()} members · ${boltIcon} ${g.totalVerifiedEvents.toLocaleString()} events · Lv.${g.level}`
      );
    });
  }

  const prevPage = page > 1 ? page - 1 : totalPages;
  const nextPage = page < totalPages ? page + 1 : 1;
  const navRow: Array<{ text: string; callback_data: string }> =
    totalPages > 1
      ? [
          { text: '⏮ 1', callback_data: 'tgrp:page:1' },
          { text: `⬅️ ${prevPage}`, callback_data: `tgrp:page:${prevPage}` },
          { text: `🔄 ${page}/${totalPages}`, callback_data: `tgrp:noop:${page}:${totalPages}` },
          { text: `${nextPage} ➡️`, callback_data: `tgrp:page:${nextPage}` },
          { text: `${totalPages} ⏭`, callback_data: `tgrp:page:${totalPages}` },
        ]
      : [{ text: `🔄 ${page}/${totalPages}`, callback_data: `tgrp:noop:${page}:${totalPages}` }];

  return {
    text: formatBotCard({
      theme: 'ranking',
      title: 'Global Top Groups Leaderboard',
      statusBadge: `PAGE ${page}/${totalPages}`,
      lines,
    }),
    replyMarkup: {
      inline_keyboard: [
        navRow,
        [{ text: '🌍 Global Top Users', callback_data: 'tu:page:1' }],
        [
          { text: '🏠 Main Menu', callback_data: 'home:main' },
          { text: '✕ Close', callback_data: 'kui:close' },
        ],
      ],
    },
  };
}

// ============================================================
// INTERACTIVE GROUP SETTINGS PANEL (/settings)
// ============================================================

type SettingsSection = 'main' | 'ranking' | 'games' | 'points' | 'welcome' | 'admin';

async function buildGroupSettingsPanel(
  group: GroupRow,
  section: SettingsSection = 'main'
): Promise<{
  text: string;
  replyMarkup: TelegramInlineKeyboardMarkup;
}> {
  const settings = await getOrCreateGroupSettings(group.id);
  const title = escapeHtml(group.title);

  if (section === 'ranking') {
    return {
      text: [
        `🏆 <b>Ranking Settings — ${title}</b>`,
        '',
        `• Member Ranking Tracking: <b>${settings.rankingEnabled ? '✅ ON' : '❌ OFF'}</b>`,
        `• Points Per Message: <b>${settings.pointsPerMessage} pts</b>`,
        `• Anti-Spam Filter: <b>${settings.antiSpamEnabled ? '✅ ON' : '❌ OFF'}</b>`,
        '',
        '<i>When enabled, verified non-spam group messages automatically award member ranking points.</i>',
      ].join('\n'),
      replyMarkup: {
        inline_keyboard: [
          [
            {
              text: `Ranking: ${settings.rankingEnabled ? '✅ ON' : '❌ OFF'}`,
              callback_data: `gset:${group.id}:ranking:toggle_ranking`,
            },
          ],
          [
            {
              text: `Anti-Spam: ${settings.antiSpamEnabled ? '✅ ON' : '❌ OFF'}`,
              callback_data: `gset:${group.id}:ranking:toggle_antispam`,
            },
          ],
          [{ text: '⬅️ Back to Settings', callback_data: `gset:${group.id}:main` }],
        ],
      },
    };
  }

  if (section === 'games') {
    return {
      text: [
        `🎮 <b>Game Settings — ${title}</b>`,
        '',
        `• Group Games (Hangman): <b>${settings.gamesEnabled ? '✅ ON' : '❌ OFF'}</b>`,
        `• Admin-Only Game Start: <b>${settings.adminOnlyGames ? '✅ ON' : '❌ OFF'}</b>`,
        `• Win Reward Points: <b>+${settings.gameRewardPoints} pts</b>`,
        '',
        '<i>Control whether games can be launched inside this group and how winners are rewarded.</i>',
      ].join('\n'),
      replyMarkup: {
        inline_keyboard: [
          [
            {
              text: `Games: ${settings.gamesEnabled ? '✅ ON' : '❌ OFF'}`,
              callback_data: `gset:${group.id}:games:toggle_games`,
            },
          ],
          [
            {
              text: `Admin-Only Start: ${settings.adminOnlyGames ? '✅ ON' : '❌ OFF'}`,
              callback_data: `gset:${group.id}:games:toggle_admin_games`,
            },
          ],
          [{ text: '⬅️ Back to Settings', callback_data: `gset:${group.id}:main` }],
        ],
      },
    };
  }

  if (section === 'points') {
    return {
      text: [
        `⚡ <b>Points Settings — ${title}</b>`,
        '',
        `• Points per Accepted Message: <b>+${settings.pointsPerMessage} pts</b>`,
        `• Hangman Win Reward: <b>+${settings.gameRewardPoints} pts</b>`,
        '',
        '<i>Tap below to adjust point rates for this group. Changes persist immediately.</i>',
      ].join('\n'),
      replyMarkup: {
        inline_keyboard: [
          [
            {
              text: `Msg Points: +${settings.pointsPerMessage} (Cycle 1/2/3/5)`,
              callback_data: `gset:${group.id}:points:cycle_msg_pts`,
            },
          ],
          [
            {
              text: `Game Win Reward: +${settings.gameRewardPoints} (Cycle 10/25/50/100)`,
              callback_data: `gset:${group.id}:points:cycle_game_pts`,
            },
          ],
          [{ text: '⬅️ Back to Settings', callback_data: `gset:${group.id}:main` }],
        ],
      },
    };
  }

  if (section === 'welcome') {
    return {
      text: [
        `👋 <b>Welcome &amp; Protection Settings — ${title}</b>`,
        '',
        `• Welcome Message: <b>${settings.welcomeEnabled ? '✅ ON' : '❌ OFF'}</b>`,
        `• Goodbye Message: <b>${settings.goodbyeEnabled ? '✅ ON' : '❌ OFF'}</b>`,
        `• Anti-Spam Protection: <b>${settings.antiSpamEnabled ? '✅ ON' : '❌ OFF'}</b>`,
        `• Anti-Flood Protection: <b>${settings.antiFloodEnabled ? `✅ ON (${settings.floodMaxMessages}/${settings.floodWindowSeconds}s)` : '❌ OFF'}</b>`,
        `• Custom Rules: <b>${settings.rulesText ? 'Configured' : 'Not set'}</b>`,
      ].join('\n'),
      replyMarkup: {
        inline_keyboard: [
          [
            {
              text: `Welcome: ${settings.welcomeEnabled ? '✅ ON' : '❌ OFF'}`,
              callback_data: `gset:${group.id}:welcome:toggle_welcome`,
            },
            {
              text: `Goodbye: ${settings.goodbyeEnabled ? '✅ ON' : '❌ OFF'}`,
              callback_data: `gset:${group.id}:welcome:toggle_goodbye`,
            },
          ],
          [
            {
              text: `Anti-Spam: ${settings.antiSpamEnabled ? '✅ ON' : '❌ OFF'}`,
              callback_data: `gset:${group.id}:welcome:toggle_antispam`,
            },
            {
              text: `Anti-Flood: ${settings.antiFloodEnabled ? '✅ ON' : '❌ OFF'}`,
              callback_data: `gset:${group.id}:welcome:toggle_antiflood`,
            },
          ],
          [{ text: '⬅️ Back to Settings', callback_data: `gset:${group.id}:main` }],
        ],
      },
    };
  }

  if (section === 'admin') {
    return {
      text: [
        `🛡️ <b>Admin Permissions — ${title}</b>`,
        '',
        `• Admin-Only Commands: <b>/groupstats, /hangman, /stophangman, /settings</b>`,
        `• Admin-Only Game Start: <b>${settings.adminOnlyGames ? '✅ Enforced' : '🔓 Open'}</b>`,
        `• Moderation Logs: <b>${settings.moderationLogEnabled ? '✅ ON' : '❌ OFF'}</b>`,
        '',
        '<b>Bot Telegram Privileges:</b>',
        `• Bot Status: <b>${escapeHtml(group.botStatus)}</b>`,
        `• Pin Messages: <b>${group.canPinMessages ? '✅ Yes' : '❌ No'}</b>`,
        `• Delete Messages: <b>${group.canDeleteMessages ? '✅ Yes' : '❌ No'}</b>`,
        `• Restrict Members: <b>${group.canRestrictMembers ? '✅ Yes' : '❌ No'}</b>`,
      ].join('\n'),
      replyMarkup: {
        inline_keyboard: [
          [
            {
              text: `Moderation Log: ${settings.moderationLogEnabled ? '✅ ON' : '❌ OFF'}`,
              callback_data: `gset:${group.id}:admin:toggle_modlog`,
            },
          ],
          [
            {
              text: `Admin-Only Games: ${settings.adminOnlyGames ? '✅ ON' : '❌ OFF'}`,
              callback_data: `gset:${group.id}:admin:toggle_admin_games`,
            },
          ],
          [{ text: '⬅️ Back to Settings', callback_data: `gset:${group.id}:main` }],
        ],
      },
    };
  }

  return {
    text: formatBotCard({
      theme: 'settings',
      title: `Group Settings — ${group.title}`,
      statusBadge: 'ADMIN PANEL',
      lines: [
        `${resolveEmojiSlot('trophy', '🏆')} Ranking: <b>${settings.rankingEnabled ? 'ON' : 'OFF'}</b> (+${settings.pointsPerMessage} pts/msg)`,
        `🎮 Games: <b>${settings.gamesEnabled ? 'ON' : 'OFF'}</b> (+${settings.gameRewardPoints} pts/win)`,
        `👋 Welcome / Goodbye: <b>${settings.welcomeEnabled ? 'ON' : 'OFF'}</b> / <b>${settings.goodbyeEnabled ? 'ON' : 'OFF'}</b>`,
        `${resolveEmojiSlot('shield', '🛡️')} Anti-Spam / Anti-Flood: <b>${settings.antiSpamEnabled ? 'ON' : 'OFF'}</b> / <b>${settings.antiFloodEnabled ? 'ON' : 'OFF'}</b>`,
        `🔒 Admin-Only Game Control: <b>${settings.adminOnlyGames ? 'ON' : 'OFF'}</b>`,
      ],
      footer: 'Select a category below to manage this group’s settings (Group Admins only).',
    }),
    replyMarkup: {
      inline_keyboard: [
        [
          { text: '🏆 Ranking Settings', callback_data: `gset:${group.id}:ranking` },
          { text: '🎮 Game Settings', callback_data: `gset:${group.id}:games` },
        ],
        [
          { text: '⚡ Points Settings', callback_data: `gset:${group.id}:points` },
          { text: '👋 Welcome Settings', callback_data: `gset:${group.id}:welcome` },
        ],
        [
          { text: '🛡️ Admin Permissions', callback_data: `gset:${group.id}:admin` },
          { text: '🛡️ Security Pro Panel', callback_data: `secpro:nav:${group.id}:main` },
        ],
      ],
    },
  };
}

// ============================================================
// PERSISTENT PER-GROUP HANGMAN ENGINE (/hangman, /stophangman)
// ============================================================

type HangmanSessionRow = typeof hangmanSessions.$inferSelect;

function buildMaskedWord(word: string, guessed: string[]): string {
  const guessedSet = new Set(guessed.map((l) => l.toUpperCase()));
  return word
    .toUpperCase()
    .split('')
    .map((ch) => (ch === ' ' ? '  ' : guessedSet.has(ch) ? ch : '_'))
    .join(' ');
}

function isWordSolved(word: string, guessed: string[]): boolean {
  const guessedSet = new Set(guessed.map((l) => l.toUpperCase()));
  return word
    .toUpperCase()
    .split('')
    .every((ch) => ch === ' ' || guessedSet.has(ch));
}

function renderHangmanBoard(
  session: HangmanSessionRow,
  lastActionNote?: string,
  showHint = false
): {
  text: string;
  replyMarkup?: TelegramInlineKeyboardMarkup;
} {
  const guessed = Array.isArray(session.guessedLetters) ? session.guessedLetters : [];
  const guessedSet = new Set(guessed.map((l) => l.toUpperCase()));
  const stageIdx = Math.min(HANGMAN_STAGES.length - 1, Math.max(0, session.wrongGuesses));
  const stage = HANGMAN_STAGES[stageIdx];
  const masked =
    session.status === 'active'
      ? buildMaskedWord(session.word, guessed)
      : session.word.toUpperCase().split('').join(' ');

  const wrongLetters = guessed.filter((l) => !session.word.toUpperCase().includes(l.toUpperCase()));
  const participants = Array.isArray(session.participantsJson) ? session.participantsJson : [];

  const header =
    session.status === 'won'
      ? '🏆 <b>HANGMAN — VICTORY!</b>'
      : session.status === 'lost'
      ? '💀 <b>HANGMAN — GAME OVER</b>'
      : session.status === 'stopped'
      ? '🛑 <b>HANGMAN — STOPPED BY ADMIN</b>'
      : '🎯 <b>HANGMAN — LIVE GROUP GAME</b>';

  const lines: string[] = [
    header,
    `<pre>${escapeHtml(stage)}</pre>`,
    `🔤 Word: <code>${escapeHtml(masked)}</code> (${session.word.length} letters)`,
    `📂 Category: <b>${escapeHtml(session.category)}</b> · ❤️ Lives Left: <b>${Math.max(0, session.maxWrong - session.wrongGuesses)}/${session.maxWrong}</b>`,
    `🏆 Win Reward: <b>+${session.rewardPoints} game pts</b>`,
  ];

  if (showHint || session.wrongGuesses >= 3) {
    lines.push(`💡 Hint: <i>${escapeHtml(session.hint)}</i>`);
  }

  if (wrongLetters.length > 0) {
    lines.push(`❌ Wrong Letters: <code>${escapeHtml(wrongLetters.join(' '))}</code>`);
  }

  if (participants.length > 0) {
    const summary = participants
      .slice(0, 6)
      .map((p) => `${escapeHtml(p.name)} (${p.correctGuesses}✓)`)
      .join(', ');
    lines.push(`👥 Players: ${summary}`);
  }

  if (lastActionNote) {
    lines.push('', lastActionNote);
  }

  if (session.status === 'won' && session.winnerName) {
    lines.push(
      '',
      `🎉 Winner: <b>${escapeHtml(session.winnerName)}</b> earned <b>+${session.rewardPoints} game points</b> &amp; a 🏆 <b>Hangman Champion</b> gift!`
    );
  } else if (session.status === 'lost') {
    lines.push('', `🔎 The word was: <b>${escapeHtml(session.word.toUpperCase())}</b>`);
  } else if (session.status === 'stopped') {
    lines.push('', `🔎 The word was: <b>${escapeHtml(session.word.toUpperCase())}</b>`);
  } else {
    lines.push(
      '',
      '<i>Tap a letter below OR type a single letter / full word in chat to guess!</i>'
    );
  }

  if (session.status !== 'active') {
    return { text: lines.join('\n') };
  }

  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
  const remaining = alphabet.filter((ch) => !guessedSet.has(ch));
  const keyboard: Array<Array<{ text: string; callback_data: string }>> = [];

  for (let i = 0; i < remaining.length; i += 7) {
    keyboard.push(
      remaining.slice(i, i + 7).map((letter) => ({
        text: letter,
        callback_data: `hm:g:${session.id}:${letter}`,
      }))
    );
  }

  keyboard.push([
    { text: '💡 Hint', callback_data: `hm:hint:${session.id}` },
    { text: '🛑 Stop (Admin)', callback_data: `hm:stop:${session.id}` },
  ]);

  return {
    text: lines.join('\n'),
    replyMarkup: { inline_keyboard: keyboard },
  };
}

async function applyHangmanStatsDelta(params: {
  groupId: number;
  telegramChatId: string;
  userId: string;
  firstName: string;
  lastName?: string | null;
  username?: string | null;
  gamePointsDelta: number;
  gamesPlayedDelta?: number;
  gamesWonDelta?: number;
  gamesLostDelta?: number;
}): Promise<void> {
  const now = new Date();
  await db
    .insert(groupUserStats)
    .values({
      groupId: params.groupId,
      telegramChatId: params.telegramChatId,
      telegramUserId: params.userId,
      username: params.username ?? null,
      firstName: (params.firstName || 'Player').slice(0, 120),
      lastName: params.lastName ? params.lastName.slice(0, 120) : null,
      rankingPoints: 0,
      gamePoints: Math.max(0, params.gamePointsDelta),
      gamesPlayed: Math.max(0, params.gamesPlayedDelta ?? 0),
      gamesWon: Math.max(0, params.gamesWonDelta ?? 0),
      gamesLost: Math.max(0, params.gamesLostDelta ?? 0),
      messagesCount: 0,
      lastActiveAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [groupUserStats.groupId, groupUserStats.telegramUserId],
      set: {
        username: params.username ?? null,
        firstName: (params.firstName || 'Player').slice(0, 120),
        lastName: params.lastName ? params.lastName.slice(0, 120) : null,
        gamePoints: sql`${groupUserStats.gamePoints} + ${params.gamePointsDelta}`,
        gamesPlayed: sql`${groupUserStats.gamesPlayed} + ${params.gamesPlayedDelta ?? 0}`,
        gamesWon: sql`${groupUserStats.gamesWon} + ${params.gamesWonDelta ?? 0}`,
        gamesLost: sql`${groupUserStats.gamesLost} + ${params.gamesLostDelta ?? 0}`,
        lastActiveAt: now,
        updatedAt: now,
      },
    });
}

// Fast in-memory index of chats currently running an active Hangman game so
// normal group messages do NOT hit Cloud SQL when no Hangman game is active.
const activeHangmanChats = new Set<string>();
let hangmanActiveChatsLoaded = false;
let hangmanActiveChatsLoadPromise: Promise<void> | null = null;

async function ensureHangmanActiveChatsLoaded(): Promise<void> {
  if (hangmanActiveChatsLoaded) return;
  if (!hangmanActiveChatsLoadPromise) {
    hangmanActiveChatsLoadPromise = (async () => {
      try {
        const rows = await db
          .select({ telegramChatId: hangmanSessions.telegramChatId })
          .from(hangmanSessions)
          .where(eq(hangmanSessions.status, 'active'));
        activeHangmanChats.clear();
        for (const r of rows) {
          activeHangmanChats.add(String(r.telegramChatId));
        }
        hangmanActiveChatsLoaded = true;
      } catch (err) {
        console.warn('[Hangman] Failed to warm active chat cache:', err);
      } finally {
        hangmanActiveChatsLoadPromise = null;
      }
    })();
  }
  await hangmanActiveChatsLoadPromise;
}

function markHangmanChatActive(chatId: string) {
  activeHangmanChats.add(String(chatId));
}

function markHangmanChatInactive(chatId: string) {
  activeHangmanChats.delete(String(chatId));
}

async function processHangmanGuess(params: {
  sessionId: number;
  guessRaw: string;
  user: {
    id: number;
    first_name?: string;
    last_name?: string;
    username?: string;
  };
  chatId: string;
}): Promise<{
  ok: boolean;
  toast: string;
  updatedSession?: HangmanSessionRow;
  note?: string;
}> {
  if (activeHangmanLocks.has(params.sessionId)) {
    return { ok: false, toast: 'Processing another guess, tap again.' };
  }

  activeHangmanLocks.add(params.sessionId);
  try {
    const [session] = await db
      .select()
      .from(hangmanSessions)
      .where(eq(hangmanSessions.id, params.sessionId))
      .limit(1);

    if (!session || session.telegramChatId !== params.chatId) {
      return { ok: false, toast: 'Hangman game not found for this group.' };
    }
    if (session.status !== 'active') {
      return { ok: false, toast: 'This Hangman game has already ended.' };
    }

    const guess = params.guessRaw.trim().toUpperCase().replace(/[^A-Z]/g, '');
    if (!guess) {
      return { ok: false, toast: 'Invalid guess.' };
    }

    const userId = String(params.user.id);
    const displayName = formatDisplayName(
      params.user.first_name,
      params.user.last_name,
      params.user.username,
      userId
    );
    const wordUpper = session.word.toUpperCase();
    const guessed = Array.isArray(session.guessedLetters) ? [...session.guessedLetters] : [];
    const guessedSet = new Set(guessed.map((l) => l.toUpperCase()));
    const participants = Array.isArray(session.participantsJson)
      ? session.participantsJson.map((p) => ({ ...p }))
      : [];

    let participant = participants.find((p) => p.userId === userId);
    if (!participant) {
      participant = {
        userId,
        name: displayName,
        username: params.user.username ?? null,
        correctGuesses: 0,
        wrongGuesses: 0,
      };
      participants.push(participant);
    } else {
      participant.name = displayName;
    }

    let nextWrong = session.wrongGuesses;
    let nextStatus: 'active' | 'won' | 'lost' = 'active';
    let note = '';
    let letterBonus = 0;

    if (guess.length === 1) {
      if (guessedSet.has(guess)) {
        return { ok: false, toast: `Letter ${guess} was already guessed!` };
      }
      guessed.push(guess);

      if (wordUpper.includes(guess)) {
        participant.correctGuesses += 1;
        letterBonus = 2;
        note = `✅ <b>${escapeHtml(displayName)}</b> guessed <code>${guess}</code> (+2 game pts)!`;
        if (isWordSolved(wordUpper, guessed)) {
          nextStatus = 'won';
        }
      } else {
        participant.wrongGuesses += 1;
        nextWrong += 1;
        note = `❌ <b>${escapeHtml(displayName)}</b> guessed <code>${guess}</code> — not in the word.`;
        if (nextWrong >= session.maxWrong) {
          nextStatus = 'lost';
        }
      }
    } else {
      // Full word guess
      if (guess === wordUpper) {
        participant.correctGuesses += 1;
        for (const ch of wordUpper.split('')) {
          if (!guessedSet.has(ch)) guessed.push(ch);
        }
        nextStatus = 'won';
        note = `⚡ <b>${escapeHtml(displayName)}</b> solved the entire word <code>${escapeHtml(wordUpper)}</code>!`;
      } else {
        participant.wrongGuesses += 1;
        nextWrong += 1;
        note = `❌ <b>${escapeHtml(displayName)}</b> tried <code>${escapeHtml(guess)}</code> — wrong word!`;
        if (nextWrong >= session.maxWrong) {
          nextStatus = 'lost';
        }
      }
    }

    const now = new Date();
    const isFinished = nextStatus === 'won' || nextStatus === 'lost';

    // Atomic update: only allow reward transition once (prevents duplicate rewards)
    const [updated] = await db
      .update(hangmanSessions)
      .set({
        guessedLetters: guessed,
        wrongGuesses: nextWrong,
        status: nextStatus,
        participantsJson: participants,
        ...(nextStatus === 'won'
          ? {
              winnerTelegramId: userId,
              winnerName: displayName,
              rewardGranted: true,
              endedAt: now,
            }
          : isFinished
          ? {
              endedAt: now,
            }
          : {}),
        updatedAt: now,
      })
      .where(
        and(
          eq(hangmanSessions.id, session.id),
          eq(hangmanSessions.status, 'active')
        )
      )
      .returning();

    if (!updated) {
      return { ok: false, toast: 'Game already updated or finished.' };
    }

    if (isFinished) {
      markHangmanChatInactive(session.telegramChatId);
    }

    // Award per-letter bonus if still active
    if (letterBonus > 0 && !isFinished) {
      await applyHangmanStatsDelta({
        groupId: session.groupId,
        telegramChatId: session.telegramChatId,
        userId,
        firstName: params.user.first_name || displayName,
        lastName: params.user.last_name,
        username: params.user.username,
        gamePointsDelta: letterBonus,
      });
    }

    // Finalize win/loss statistics atomically once
    if (nextStatus === 'won' && !session.rewardGranted) {
      // Winner receives win reward + any letter bonus + gamesPlayed + gamesWon
      await applyHangmanStatsDelta({
        groupId: session.groupId,
        telegramChatId: session.telegramChatId,
        userId,
        firstName: params.user.first_name || displayName,
        lastName: params.user.last_name,
        username: params.user.username,
        gamePointsDelta: session.rewardPoints + letterBonus,
        gamesPlayedDelta: 1,
        gamesWonDelta: 1,
      });

      // Other participants get +1 gamesPlayed
      for (const p of participants) {
        if (p.userId === userId) continue;
        await applyHangmanStatsDelta({
          groupId: session.groupId,
          telegramChatId: session.telegramChatId,
          userId: p.userId,
          firstName: p.name,
          username: p.username,
          gamePointsDelta: 0,
          gamesPlayedDelta: 1,
        });
      }

      // Award repeatable Hangman Champion gift to winner
      await awardUserGift({
        telegramUserId: userId,
        groupId: session.groupId,
        giftKey: 'hangman_champion_trophy',
        giftName: 'Hangman Champion Trophy',
        giftEmoji: '🏆',
        source: 'hangman_win',
        repeatable: true,
      });
    } else if (nextStatus === 'lost') {
      // All participants get +1 gamesPlayed and +1 gamesLost
      for (const p of participants) {
        await applyHangmanStatsDelta({
          groupId: session.groupId,
          telegramChatId: session.telegramChatId,
          userId: p.userId,
          firstName: p.name,
          username: p.username,
          gamePointsDelta: 0,
          gamesPlayedDelta: 1,
          gamesLostDelta: 1,
        });
      }
    }

    return {
      ok: true,
      toast:
        nextStatus === 'won'
          ? `You won! +${session.rewardPoints} pts`
          : nextStatus === 'lost'
          ? 'Game Over!'
          : letterBonus > 0
          ? `Correct! +${letterBonus} pts`
          : 'Wrong guess!',
      updatedSession: updated,
      note,
    };
  } finally {
    activeHangmanLocks.delete(params.sessionId);
  }
}

/**
 * Called from ranking.ts for non-command group messages so group members can guess
 * either a single letter (A-Z) or the full word directly in group chat.
 */
export async function handleIncomingHangmanGuess(msg: TelegramMessage): Promise<boolean> {
  if (!msg.from || msg.from.is_bot) return false;
  if (msg.chat.type !== 'group' && msg.chat.type !== 'supergroup') return false;

  const rawText = (msg.text || '').trim();
  if (!rawText || rawText.startsWith('/')) return false;

  // Only consider clean single-letter or single alphabetic word messages (avoid hijacking normal sentences)
  if (!/^[a-zA-Z]{1,24}$/.test(rawText)) return false;

  const chatId = String(msg.chat.id);
  await ensureHangmanActiveChatsLoaded();
  if (!activeHangmanChats.has(chatId)) {
    return false;
  }

  const [activeSession] = await db
    .select()
    .from(hangmanSessions)
    .where(and(eq(hangmanSessions.telegramChatId, chatId), eq(hangmanSessions.status, 'active')))
    .orderBy(desc(hangmanSessions.id))
    .limit(1);

  if (!activeSession) {
    markHangmanChatInactive(chatId);
    return false;
  }

  // Accept either a 1-letter guess OR a full-word guess matching the target word length
  if (rawText.length !== 1 && rawText.length !== activeSession.word.length) {
    return false;
  }

  const res = await processHangmanGuess({
    sessionId: activeSession.id,
    guessRaw: rawText,
    user: msg.from,
    chatId,
  });

  if (!res.ok || !res.updatedSession) {
    return false;
  }

  const board = renderHangmanBoard(res.updatedSession, res.note);
  if (res.updatedSession.boardMessageId) {
    await editTelegramMessageText({
      chatId,
      messageId: res.updatedSession.boardMessageId,
      text: board.text,
      parseMode: 'HTML',
      replyMarkup: board.replyMarkup,
    });
  }

  if (res.updatedSession.status === 'won' || res.updatedSession.status === 'lost') {
    await sendTelegramMessage({
      chatId,
      text: board.text,
      parseMode: 'HTML',
      replyToMessageId: msg.message_id,
    });
  }

  return true;
}

// ============================================================
// MAIN COMMAND ROUTER FOR ALL 11 PRO COMMANDS
// ============================================================

export async function handleProBotCommand(params: {
  updateId: number;
  command: string;
  rawArgsText: string;
  args: string[];
  message: TelegramMessage;
  ensureGroupRegistered: (chatId: string) => Promise<GroupRow | null>;
}): Promise<{
  handled: boolean;
  failed?: boolean;
  reason: string;
  command: string;
  replyMessageId?: number;
}> {
  const { command, rawArgsText, message } = params;
  const chat = message.chat;
  const chatId = String(chat.id);
  const isGroupChat = chat.type === 'group' || chat.type === 'supergroup';
  const fromUser = message.from;

  let replyText = '';
  let replyMarkup: TelegramInlineKeyboardMarkup | undefined;

  try {
    switch (command) {
      // ----------------------------------------------------------
      // 1. /rankings /topmembers /today /week /overall — View the group leaderboard (Paginated)
      // ----------------------------------------------------------
      case 'rankings':
      case 'topmembers':
      case 'today':
      case 'week':
      case 'overall': {
        const targetGroup = await resolveTargetGroup({
          query: rawArgsText,
          chat,
          ensureGroupRegistered: params.ensureGroupRegistered,
        });
        if (!targetGroup) {
          replyText = isGroupChat
            ? '🏆 <b>Group Rankings Unavailable</b>\n\nCould not verify this group with Telegram right now. Make sure the bot is active in the group.'
            : '🏆 <b>Group Rankings</b>\n\nRun <code>/rankings</code> inside a Telegram group, or specify a group: <code>/rankings @groupusername</code>.';
          break;
        }
        const period: 'overall' | 'today' | 'week' =
          command === 'today' ? 'today' : command === 'week' ? 'week' : 'overall';
        const view = await buildGroupRankingsView(targetGroup, 1, period);
        replyText = view.text;
        replyMarkup = view.replyMarkup;
        break;
      }

      // ----------------------------------------------------------
      // 2. /topgame — View the group points leaderboard (Paginated)
      // ----------------------------------------------------------
      case 'topgame': {
        const targetGroup = await resolveTargetGroup({
          query: rawArgsText,
          chat,
          ensureGroupRegistered: params.ensureGroupRegistered,
        });
        if (!targetGroup) {
          replyText = isGroupChat
            ? '🎮 <b>Game Points Leaderboard Unavailable</b>\n\nCould not verify this group with Telegram right now. Make sure the bot is active in the group.'
            : '🎮 <b>Game Points Leaderboard</b>\n\nRun <code>/topgame</code> inside a Telegram group, or pass a group: <code>/topgame @groupusername</code>.';
          break;
        }
        const view = await buildGroupGameLeaderboardView(targetGroup, 1);
        replyText = view.text;
        replyMarkup = view.replyMarkup;
        break;
      }

      // ----------------------------------------------------------
      // 3. /topusers — View the global users leaderboard (Deduplicated)
      // ----------------------------------------------------------
      case 'topusers': {
        const view = await buildGlobalTopUsersView(1);
        replyText = view.text;
        replyMarkup = view.replyMarkup;
        break;
      }

      // ----------------------------------------------------------
      // 4. /topgroups — View the global groups leaderboard (Paginated)
      // ----------------------------------------------------------
      case 'topgroups': {
        const view = await buildGlobalTopGroupsView(1);
        replyText = view.text;
        replyMarkup = view.replyMarkup;
        break;
      }

      // ----------------------------------------------------------
      // 5. /profile — View your stats (+ preserved linked account info)
      // ----------------------------------------------------------
      case 'profile': {
        if (!fromUser) {
          replyText = '❌ Could not identify your Telegram user profile.';
          break;
        }
        const tgUserId = String(fromUser.id);
        const actor = await getTelegramActorContext(fromUser.id, fromUser.username);
        const displayName = formatDisplayName(
          fromUser.first_name,
          fromUser.last_name,
          fromUser.username,
          tgUserId
        );

        // Current group stats (if run inside a verified group)
        let currentGroup: GroupRow | null = null;
        let currentGroupRank: number | null = null;
        let currentGroupPoints = 0;

        if (isGroupChat) {
          currentGroup = await params.ensureGroupRegistered(chatId);
          if (currentGroup) {
            await ensureGroupUserStatsSynced(currentGroup.id);
            const [meInGroup] = await db
              .select()
              .from(groupUserStats)
              .where(
                and(
                  eq(groupUserStats.groupId, currentGroup.id),
                  eq(groupUserStats.telegramUserId, tgUserId)
                )
              )
              .limit(1);

            if (meInGroup) {
              currentGroupPoints = meInGroup.rankingPoints + meInGroup.gamePoints;
              const [higherRow] = await db
                .select({ cnt: sql<number>`count(*)::int` })
                .from(groupUserStats)
                .where(
                  and(
                    eq(groupUserStats.groupId, currentGroup.id),
                    sql`(${groupUserStats.rankingPoints} + ${groupUserStats.gamePoints}) > ${currentGroupPoints}`
                  )
                );
              currentGroupRank = (higherRow?.cnt ?? 0) + 1;
            }
          }
        }

        // Global aggregated stats strictly by Telegram User ID
        const [[agg], [giftSummary]] = await Promise.all([
          db
            .select({
              totalRankingPoints: sql<number>`coalesce(sum(${groupUserStats.rankingPoints}), 0)::int`,
              totalGamePoints: sql<number>`coalesce(sum(${groupUserStats.gamePoints}), 0)::int`,
              totalGamesPlayed: sql<number>`coalesce(sum(${groupUserStats.gamesPlayed}), 0)::int`,
              totalGamesWon: sql<number>`coalesce(sum(${groupUserStats.gamesWon}), 0)::int`,
              totalGamesLost: sql<number>`coalesce(sum(${groupUserStats.gamesLost}), 0)::int`,
              totalMessages: sql<number>`coalesce(sum(${groupUserStats.messagesCount}), 0)::int`,
              groupsActive: sql<number>`count(distinct ${groupUserStats.groupId})::int`,
              lastActiveAt: sql<Date | null>`max(${groupUserStats.lastActiveAt})`,
            })
            .from(groupUserStats)
            .where(eq(groupUserStats.telegramUserId, tgUserId)),
          db
            .select({
              totalGifts: sql<number>`coalesce(sum(${userGifts.quantity}), 0)::int`,
              uniqueTypes: sql<number>`count(*)::int`,
            })
            .from(userGifts)
            .where(eq(userGifts.telegramUserId, tgUserId)),
        ]);

        const totalRankingPoints = agg?.totalRankingPoints ?? 0;
        const totalGamePoints = agg?.totalGamePoints ?? 0;
        const totalPoints = totalRankingPoints + totalGamePoints;
        const totalGamesPlayed = agg?.totalGamesPlayed ?? 0;
        const totalGamesWon = agg?.totalGamesWon ?? 0;
        const totalGamesLost = agg?.totalGamesLost ?? 0;
        const totalMessages = agg?.totalMessages ?? 0;
        const groupsActive = agg?.groupsActive ?? 0;
        const totalGifts = giftSummary?.totalGifts ?? 0;

        // Calculate global rank across unique Telegram users
        let globalRankLabel = 'Unranked';
        if (totalPoints > 0 || totalMessages > 0) {
          const higherRes = await db.execute<{ cnt: number }>(sql`
            SELECT count(*)::int AS cnt FROM (
              SELECT telegram_user_id
              FROM group_user_stats
              GROUP BY telegram_user_id
              HAVING COALESCE(SUM(ranking_points + game_points), 0) > ${totalPoints}
            ) ranked
          `);
          const higherCount = Number(higherRes.rows?.[0]?.cnt ?? 0);
          globalRankLabel = `#${higherCount + 1}`;
        }

        const lines: string[] = [
          `<b>Name:</b> ${escapeHtml(displayName)}${fromUser.username ? ` (@${escapeHtml(fromUser.username)})` : ''}`,
          `<b>Telegram ID:</b> <code>${tgUserId}</code>`,
          `<b>Global Rank:</b> <b>${globalRankLabel}</b>`,
        ];

        if (currentGroup) {
          lines.push(
            `<b>Group Rank (${escapeHtml(currentGroup.title)}):</b> <b>${
              currentGroupRank ? `#${currentGroupRank}` : 'Unranked'
            }</b> (${currentGroupPoints.toLocaleString()} pts)`
          );
        }

        lines.push(
          '',
          `${resolveEmojiSlot('chart', '📊')} <b>Points &amp; Game Statistics</b>`,
          `• Total Points: <b>${totalPoints.toLocaleString()}</b> (Ranking: ${totalRankingPoints.toLocaleString()} · Game: ${totalGamePoints.toLocaleString()})`,
          `• Game Points: <b>${totalGamePoints.toLocaleString()}</b>`,
          `• Games Played: <b>${totalGamesPlayed}</b> (Wins: <b>${totalGamesWon}</b> · Losses: <b>${totalGamesLost}</b>)`,
          `• Available Gifts: <b>${totalGifts}</b> (${giftSummary?.uniqueTypes ?? 0} types — use <code>/mygifts</code>)`,
          '',
          '<b>💬 Activity Statistics</b>',
          `• Verified Messages: <b>${totalMessages.toLocaleString()}</b>`,
          `• Active Groups: <b>${groupsActive}</b>`,
          `• Last Active: <code>${formatDateShort(agg?.lastActiveAt)}</code>`
        );

        // Preserve existing linked web account section
        if (actor.profile) {
          const [ownedGroups, ownedChannels, perms, todayLive] = await Promise.all([
            db
              .select({ cnt: sql<number>`count(*)::int` })
              .from(groups)
              .where(eq(groups.registeredByUid, actor.profile.uid)),
            db
              .select({ cnt: sql<number>`count(*)::int` })
              .from(channels)
              .where(eq(channels.registeredByUid, actor.profile.uid)),
            getOrCreateUserPermissions(actor.profile.uid),
            countUserBroadcastJobsToday(actor.profile.uid),
          ]);

          lines.push(
            '',
            '<b>🔗 Linked KRISH Platform Account</b>',
            `• Role: <b>${escapeHtml(actor.profile.role.toUpperCase())}</b>`,
            `• Owned Groups: <b>${ownedGroups[0]?.cnt ?? 0}</b>/${perms.maxDestinations} · Channels: <b>${ownedChannels[0]?.cnt ?? 0}</b>`,
            `• Broadcast Quota Today: <b>${todayLive}</b>/${perms.dailyBroadcastLimit}`
          );
        }

        replyText = formatBotCard({
          theme: 'ranking',
          title: `User Profile — ${displayName}`,
          statusBadge: globalRankLabel,
          lines,
        });
        break;
      }

      // ----------------------------------------------------------
      // 6. /mygifts — View your gifts
      // ----------------------------------------------------------
      case 'mygifts': {
        if (!fromUser) {
          replyText = '❌ Could not identify your Telegram account.';
          break;
        }
        const tgUserId = String(fromUser.id);
        const displayName = formatDisplayName(
          fromUser.first_name,
          fromUser.last_name,
          fromUser.username,
          tgUserId
        );

        const gifts = await db
          .select()
          .from(userGifts)
          .where(eq(userGifts.telegramUserId, tgUserId))
          .orderBy(desc(userGifts.updatedAt), desc(userGifts.quantity));

        const totalQty = gifts.reduce((acc, g) => acc + g.quantity, 0);

        if (gifts.length === 0) {
          replyText = [
            `🎁 <b>Your Gifts — ${escapeHtml(displayName)}</b>`,
            '',
            '<i>You have not earned any gifts yet.</i>',
            '',
            '<b>How to earn real gifts:</b>',
            '• ✨ Send your first verified group message — <b>First Activity Spark</b>',
            '• 🎁 Reach 25 verified messages — <b>Active Contributor Box</b>',
            '• 👑 Reach 100 verified messages — <b>Elite Group Crown</b>',
            '• 🏆 Win a group <code>/hangman</code> round — <b>Hangman Champion Trophy</b>',
          ].join('\n');
        } else {
          const lines = [
            `🎁 <b>Your Gifts — ${escapeHtml(displayName)}</b>`,
            `<i>Total Earned: ${totalQty} gift${totalQty === 1 ? '' : 's'} (${gifts.length} type${gifts.length === 1 ? '' : 's'})</i>`,
            '',
          ];
          for (const g of gifts) {
            lines.push(
              `${escapeHtml(g.giftEmoji)} <b>${escapeHtml(g.giftName)}</b> — Qty: <b>x${g.quantity}</b> · Earned: <code>${formatDateShort(g.awardedAt)}</code>`
            );
          }
          replyText = lines.join('\n');
        }
        break;
      }

      // ----------------------------------------------------------
      // 7. /mytop — View your group rankings across joined groups
      // ----------------------------------------------------------
      case 'mytop': {
        if (!fromUser) {
          replyText = '❌ Could not identify your Telegram account.';
          break;
        }
        const tgUserId = String(fromUser.id);
        const displayName = formatDisplayName(
          fromUser.first_name,
          fromUser.last_name,
          fromUser.username,
          tgUserId
        );

        // Pull all active verified groups where this user has stats
        const userGroupRows = await db
          .select({
            groupId: groupUserStats.groupId,
            groupTitle: groups.title,
            groupUsername: groups.username,
            rankingPoints: groupUserStats.rankingPoints,
            gamePoints: groupUserStats.gamePoints,
            messagesCount: groupUserStats.messagesCount,
            gamesWon: groupUserStats.gamesWon,
          })
          .from(groupUserStats)
          .innerJoin(groups, and(eq(groups.id, groupUserStats.groupId), eq(groups.isActive, true)))
          .where(eq(groupUserStats.telegramUserId, tgUserId))
          .orderBy(desc(sql`(${groupUserStats.rankingPoints} + ${groupUserStats.gamePoints})`))
          .limit(20);

        if (userGroupRows.length === 0) {
          replyText = [
            `🏅 <b>Your Group Rankings — ${escapeHtml(displayName)}</b>`,
            '',
            '<i>You are not ranked in any verified groups yet.</i>',
            'Send messages or play <code>/hangman</code> in a group with KRISH GROUP RANKING PRO to start ranking!',
          ].join('\n');
          break;
        }

        const rankedEntries = await Promise.all(
          userGroupRows.map(async (row) => {
            const totalPts = row.rankingPoints + row.gamePoints;
            const [higherRow] = await db
              .select({ cnt: sql<number>`count(*)::int` })
              .from(groupUserStats)
              .where(
                and(
                  eq(groupUserStats.groupId, row.groupId),
                  sql`(${groupUserStats.rankingPoints} + ${groupUserStats.gamePoints}) > ${totalPts}`
                )
              );
            const [totalMembersRow] = await db
              .select({ cnt: sql<number>`count(*)::int` })
              .from(groupUserStats)
              .where(eq(groupUserStats.groupId, row.groupId));
            return {
              ...row,
              totalPts,
              rank: (higherRow?.cnt ?? 0) + 1,
              rankedTotal: totalMembersRow?.cnt ?? 1,
            };
          })
        );

        rankedEntries.sort((a, b) => a.rank - b.rank || b.totalPts - a.totalPts);

        const lines = [
          `🏅 <b>Your Group Rankings — ${escapeHtml(displayName)}</b>`,
          `<i>Active in ${rankedEntries.length} verified group${rankedEntries.length === 1 ? '' : 's'}</i>`,
          '',
        ];

        for (const item of rankedEntries) {
          const handle = item.groupUsername ? ` (@${escapeHtml(item.groupUsername)})` : '';
          lines.push(
            `${rankMedal(item.rank)} <b>${escapeHtml(item.groupTitle)}</b>${handle}\n` +
              `    Rank: <b>#${item.rank}/${item.rankedTotal}</b> · ⭐ <b>${item.totalPts.toLocaleString()}</b> pts (Chat: ${item.rankingPoints} · Game: ${item.gamePoints})`
          );
        }

        replyText = lines.join('\n');
        break;
      }

      // ----------------------------------------------------------
      // 8. /groupstats — View the group stats (Group Admin ONLY)
      // ----------------------------------------------------------
      case 'groupstats': {
        const targetGroup = await resolveTargetGroup({
          query: rawArgsText,
          chat,
          ensureGroupRegistered: params.ensureGroupRegistered,
        });

        if (!targetGroup) {
          replyText =
            '📊 <b>Group Stats</b>\nRun <code>/groupstats</code> inside a verified group (Group Admin only), or pass a group username: <code>/groupstats @groupusername</code>.';
          break;
        }

        const perm = await canRunGroupAdminCommand({
          chatId: targetGroup.telegramChatId,
          userId: fromUser?.id,
          username: fromUser?.username,
        });

        if (!perm.allowed) {
          replyText =
            '🔒 <b>Admin Permission Required</b>\n\nOnly <b>Group Administrators</b> or authorized bot admins can view <code>/groupstats</code>.';
          break;
        }

        await ensureGroupUserStatsSynced(targetGroup.id);

        const periods = getPeriodKeysUtc(new Date());
        const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);

        const [
          [todayRow],
          [integrityRow],
          [observedRow],
          [userStatsAgg],
          [active7dRow],
          [hangmanAgg],
        ] = await Promise.all([
          db
            .select()
            .from(dailyScores)
            .where(
              and(eq(dailyScores.groupId, targetGroup.id), eq(dailyScores.scoreDate, periods.scoreDate))
            )
            .limit(1),
          db
            .select({
              accepted: sql<number>`count(*) filter (where ${activityEvents.isAccepted} = true)::int`,
              rejected: sql<number>`count(*) filter (where ${activityEvents.isAccepted} = false)::int`,
            })
            .from(activityEvents)
            .where(eq(activityEvents.groupId, targetGroup.id)),
          db
            .select({
              observedUsers: sql<number>`count(*)::int`,
            })
            .from(groupMembers)
            .where(and(eq(groupMembers.groupId, targetGroup.id), eq(groupMembers.isBot, false))),
          db
            .select({
              rankedUsers: sql<number>`count(*)::int`,
              totalRankingPoints: sql<number>`coalesce(sum(${groupUserStats.rankingPoints}), 0)::int`,
              totalGamePoints: sql<number>`coalesce(sum(${groupUserStats.gamePoints}), 0)::int`,
              totalMessages: sql<number>`coalesce(sum(${groupUserStats.messagesCount}), 0)::int`,
            })
            .from(groupUserStats)
            .where(eq(groupUserStats.groupId, targetGroup.id)),
          db
            .select({ cnt: sql<number>`count(*)::int` })
            .from(groupUserStats)
            .where(
              and(
                eq(groupUserStats.groupId, targetGroup.id),
                gte(groupUserStats.lastActiveAt, sevenDaysAgo)
              )
            ),
          db
            .select({
              totalGames: sql<number>`count(*)::int`,
              wonGames: sql<number>`count(*) filter (where ${hangmanSessions.status} = 'won')::int`,
              activeGames: sql<number>`count(*) filter (where ${hangmanSessions.status} = 'active')::int`,
            })
            .from(hangmanSessions)
            .where(eq(hangmanSessions.groupId, targetGroup.id)),
        ]);

        const netGrowth = targetGroup.memberCount - targetGroup.baselineMemberCount;
        replyText = [
          `📊 <b>Group Statistics — ${escapeHtml(targetGroup.title)}</b>`,
          '',
          '<b>👥 Users &amp; Activity</b>',
          `• Telegram Members: <b>${targetGroup.memberCount.toLocaleString()}</b> (Net Growth: ${netGrowth >= 0 ? `+${netGrowth}` : netGrowth})`,
          `• Registered / Observed Users: <b>${(observedRow?.observedUsers ?? 0).toLocaleString()}</b> (Ranked: ${(userStatsAgg?.rankedUsers ?? 0).toLocaleString()})`,
          `• Active Users (7d): <b>${(active7dRow?.cnt ?? 0).toLocaleString()}</b> · Today Active: <b>${todayRow?.activeParticipants ?? 0}</b>`,
          `• Today (${periods.scoreDate} UTC): <b>${todayRow?.messageCount ?? 0}</b> msgs · <b>${todayRow?.rejectedSpamCount ?? 0}</b> spam blocked`,
          '',
          '<b>🏆 Ranking Statistics</b>',
          `• Global Group Rank: <b>${targetGroup.allTimeRank ? `#${targetGroup.allTimeRank}` : 'Unranked'}</b>`,
          `• Group Score: <code>${Number(targetGroup.allTimeScore).toFixed(2)}</code> pts · Level <b>${targetGroup.level}</b> (${targetGroup.xp.toLocaleString()} XP)`,
          `• Member Ranking Points Pool: <b>${(userStatsAgg?.totalRankingPoints ?? 0).toLocaleString()}</b> pts`,
          `• Verified Events: <b>${integrityRow?.accepted ?? 0}</b> accepted · <b>${integrityRow?.rejected ?? 0}</b> filtered`,
          '',
          '<b>🎮 Game Statistics</b>',
          `• Hangman Rounds: <b>${hangmanAgg?.totalGames ?? 0}</b> total · <b>${hangmanAgg?.wonGames ?? 0}</b> solved · <b>${hangmanAgg?.activeGames ?? 0}</b> live`,
          `• Total Group Game Points: <b>${(userStatsAgg?.totalGamePoints ?? 0).toLocaleString()}</b> pts`,
          '',
          `• Bot Role: <b>${escapeHtml(targetGroup.botStatus)}</b> · Pin=${targetGroup.canPinMessages ? 'Yes' : 'No'} · Delete=${targetGroup.canDeleteMessages ? 'Yes' : 'No'}`,
        ].join('\n');
        break;
      }

      // ----------------------------------------------------------
      // 9. /hangman — Start the hangman game (Group Admin ONLY)
      // ----------------------------------------------------------
      case 'hangman': {
        if (!isGroupChat) {
          replyText =
            '🎯 <b>Hangman is a Group Game</b>\n\nRun <code>/hangman</code> inside a Telegram group (Group Admin only) to start a live round for your members.';
          break;
        }

        const group = await params.ensureGroupRegistered(chatId);
        if (!group) {
          replyText =
            '❌ Could not verify this group with Telegram right now. Make sure the bot is active in this group.';
          break;
        }

        const settings = await getOrCreateGroupSettings(group.id);
        if (!settings.gamesEnabled) {
          replyText =
            '⏸️ <b>Games Are Disabled in This Group</b>\n\nA Group Admin can enable games anytime inside <code>/settings</code> → <b>Game Settings</b>.';
          break;
        }

        const perm = await canRunGroupAdminCommand({
          chatId,
          userId: fromUser?.id,
          username: fromUser?.username,
        });
        if (!perm.allowed) {
          replyText =
            '🔒 <b>Admin Permission Required</b>\n\nOnly <b>Group Administrators</b> can start <code>/hangman</code> in this group.';
          break;
        }

        // Prevent duplicate active Hangman session inside the SAME group (other groups remain completely isolated)
        const [existingActive] = await db
          .select()
          .from(hangmanSessions)
          .where(and(eq(hangmanSessions.telegramChatId, chatId), eq(hangmanSessions.status, 'active')))
          .orderBy(desc(hangmanSessions.id))
          .limit(1);

        if (existingActive) {
          const board = renderHangmanBoard(
            existingActive,
            '⚠️ <i>A Hangman game is already running in this group! Finish it or use /stophangman.</i>'
          );
          replyText = board.text;
          replyMarkup = board.replyMarkup;
          break;
        }

        // Pick a random word from the real word bank
        const entry = HANGMAN_WORD_BANK[Math.floor(Math.random() * HANGMAN_WORD_BANK.length)];
        const starterName = formatDisplayName(
          fromUser?.first_name,
          fromUser?.last_name,
          fromUser?.username,
          fromUser ? String(fromUser.id) : 'admin'
        );

        const [created] = await db
          .insert(hangmanSessions)
          .values({
            groupId: group.id,
            telegramChatId: chatId,
            word: entry.word,
            category: entry.category,
            hint: entry.hint,
            guessedLetters: [],
            wrongGuesses: 0,
            maxWrong: 6,
            status: 'active',
            startedByTelegramId: fromUser ? String(fromUser.id) : '0',
            startedByName: starterName,
            rewardPoints: settings.gameRewardPoints || 25,
            rewardGranted: false,
            participantsJson: [],
          })
          .returning();

        markHangmanChatActive(chatId);

        const board = renderHangmanBoard(
          created,
          `🚀 Started by <b>${escapeHtml(starterName)}</b> — Good luck everyone!`
        );

        const sent = await sendTelegramMessage({
          chatId,
          text: board.text,
          parseMode: 'HTML',
          replyMarkup: board.replyMarkup,
        });

        if (sent.ok && sent.messageId) {
          await db
            .update(hangmanSessions)
            .set({ boardMessageId: sent.messageId, updatedAt: new Date() })
            .where(eq(hangmanSessions.id, created.id));
        }

        return {
          handled: true,
          failed: !sent.ok,
          reason: sent.ok ? `hangman_started:${created.id}` : `hangman_send_failed`,
          command,
          replyMessageId: sent.ok ? sent.messageId : undefined,
        };
      }

      // ----------------------------------------------------------
      // 10. /stophangman — Stop the hangman game (Group Admin ONLY)
      // ----------------------------------------------------------
      case 'stophangman': {
        if (!isGroupChat) {
          replyText = '🛑 Run <code>/stophangman</code> inside a Telegram group where a Hangman game is active.';
          break;
        }

        const perm = await canRunGroupAdminCommand({
          chatId,
          userId: fromUser?.id,
          username: fromUser?.username,
        });
        if (!perm.allowed) {
          replyText =
            '🔒 <b>Admin Permission Required</b>\n\nOnly <b>Group Administrators</b> or authorized admins can run <code>/stophangman</code>.';
          break;
        }

        const [active] = await db
          .select()
          .from(hangmanSessions)
          .where(and(eq(hangmanSessions.telegramChatId, chatId), eq(hangmanSessions.status, 'active')))
          .orderBy(desc(hangmanSessions.id))
          .limit(1);

        if (!active) {
          replyText = 'ℹ️ There is no active Hangman game running in this group right now.';
          break;
        }

        const adminName = formatDisplayName(
          fromUser?.first_name,
          fromUser?.last_name,
          fromUser?.username,
          fromUser ? String(fromUser.id) : 'Admin'
        );

        const [stopped] = await db
          .update(hangmanSessions)
          .set({
            status: 'stopped',
            endedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(and(eq(hangmanSessions.id, active.id), eq(hangmanSessions.telegramChatId, chatId)))
          .returning();

        markHangmanChatInactive(chatId);

        if (stopped && stopped.boardMessageId) {
          const stoppedBoard = renderHangmanBoard(
            stopped,
            `🛑 Stopped by <b>${escapeHtml(adminName)}</b>.`
          );
          await editTelegramMessageText({
            chatId,
            messageId: stopped.boardMessageId,
            text: stoppedBoard.text,
            parseMode: 'HTML',
          });
        }

        replyText = [
          '🛑 <b>Hangman Game Stopped</b>',
          '',
          `• Stopped By: <b>${escapeHtml(adminName)}</b>`,
          `• Revealed Word: <code>${escapeHtml(active.word.toUpperCase())}</code> (${escapeHtml(active.category)})`,
          '• Other groups were not affected.',
        ].join('\n');
        break;
      }

      // ----------------------------------------------------------
      // 11. /settings — Open the group settings (Group Admin ONLY in groups)
      // ----------------------------------------------------------
      case 'settings': {
        if (isGroupChat) {
          const group = await params.ensureGroupRegistered(chatId);
          if (!group) {
            replyText =
              '⚙️ <b>Group Settings Unavailable</b>\n\nCould not verify this group with Telegram right now. Make sure the bot is active in this group.';
            break;
          }

          const perm = await canRunGroupAdminCommand({
            chatId,
            userId: fromUser?.id,
            username: fromUser?.username,
          });
          if (!perm.allowed) {
            replyText =
              '🔒 <b>Admin Permission Required</b>\n\nOnly <b>Group Administrators</b> can open and modify <code>/settings</code> in this group.';
            break;
          }

          const panel = await buildGroupSettingsPanel(group, 'main');
          replyText = panel.text;
          replyMarkup = panel.replyMarkup;
        } else {
          // Preserve private chat account settings view
          const actor = await getTelegramActorContext(fromUser?.id, fromUser?.username);
          if (!actor.profile) {
            replyText = [
              '⚙️ <b>Account Settings</b>',
              '',
              'Your Telegram account is not yet linked to a web profile.',
              `• Your Telegram User ID: <code>${fromUser?.id ?? 'unknown'}</code>`,
              '• Run <code>/settings</code> inside a verified group as a Group Admin to configure Ranking, Games, Points, Welcome, and Admin Permissions.',
            ].join('\n');
          } else {
            const perms = await getOrCreateUserPermissions(actor.profile.uid);
            replyText = [
              '⚙️ <b>Account Settings &amp; Limits</b>',
              '',
              `• Account: <b>${escapeHtml(actor.profile.displayName || actor.profile.email)}</b> (${escapeHtml(actor.profile.role)})`,
              `• Group Broadcast Enabled: <b>${perms.canBroadcastGroups ? 'Yes' : 'No'}</b>`,
              `• Channel Broadcast Enabled: <b>${perms.canBroadcastChannels ? 'Yes' : 'No'}</b>`,
              `• Daily Live Broadcast Cap: <b>${perms.dailyBroadcastLimit}</b>`,
              `• Max Recipients per Broadcast: <b>${perms.maxRecipientsPerJob}</b>`,
              `• Max Connected Destinations: <b>${perms.maxDestinations}</b>`,
              '',
              '<i>Run <code>/settings</code> inside a verified group as a Group Admin to manage Ranking, Games, Points, Welcome, and Admin Permissions.</i>',
            ].join('\n');
          }
        }
        break;
      }

      default:
        return { handled: false, reason: 'not_pro_command', command };
    }
  } catch (err) {
    console.error(`[Pro Commands] Error executing /${command}:`, err);
    replyText = `❌ Could not process <code>/${escapeHtml(command)}</code> right now. Please try again shortly.`;
  }

  const sent = await sendTelegramMessage({
    chatId,
    text: replyText,
    parseMode: 'HTML',
    replyMarkup,
    replyToMessageId: isGroupChat ? message.message_id : undefined,
  });

  return {
    handled: true,
    failed: !sent.ok,
    reason: sent.ok ? `pro_cmd_ok:${command}` : `pro_cmd_send_failed:${command}`,
    command,
    replyMessageId: sent.ok ? sent.messageId : undefined,
  };
}

// ============================================================
// CALLBACK QUERY HANDLER (rk:, tg:, tu:, tgrp:, hm:, gset:)
// ============================================================

export function isProCommandCallbackData(data: string): boolean {
  return (
    data.startsWith('rk:') ||
    data.startsWith('tg:') ||
    data.startsWith('tu:') ||
    data.startsWith('tgrp:') ||
    data.startsWith('hm:') ||
    data.startsWith('gset:')
  );
}

export async function handleProCommandCallbackQuery(
  callback: TelegramCallbackQuery
): Promise<{ handled: boolean; failed?: boolean; reason: string }> {
  const data = callback.data || '';
  const chatId = callback.message?.chat.id ?? callback.from?.id;
  const messageId = callback.message?.message_id ?? 0;
  const inlineMessageId = callback.inline_message_id;

  if (chatId === undefined && !inlineMessageId) {
    await answerTelegramCallbackQuery(callback.id, 'Could not locate chat context.', false);
    return { handled: true, reason: 'pro_cb_missing_chat' };
  }

  try {
    if (
      data.startsWith('rk:noop:') ||
      data.startsWith('tg:noop:') ||
      data.startsWith('tu:noop:') ||
      data.startsWith('tgrp:noop:')
    ) {
      const parts = data.split(':');
      const cur = parts[2] || '1';
      const tot = parts[3] || '1';
      await answerTelegramCallbackQuery(callback.id, `Page ${cur}/${tot}`);
      return { handled: true, reason: 'pro_cb_noop' };
    }

    // 1. /rankings pagination & period switching: rk:page:<groupId>:<page> or rk:period:<groupId>:<period>:<page>
    if (data.startsWith('rk:page:') || data.startsWith('rk:period:')) {
      const parts = data.split(':');
      const groupId = Number(parts[2]);
      const periodRaw = data.startsWith('rk:period:') ? parts[3] : 'overall';
      const period: 'overall' | 'today' | 'week' =
        periodRaw === 'today' ? 'today' : periodRaw === 'week' ? 'week' : 'overall';
      const page = Number(data.startsWith('rk:period:') ? parts[4] : parts[3]) || 1;
      const [group] = await db.select().from(groups).where(eq(groups.id, groupId)).limit(1);
      if (!group) {
        await answerTelegramCallbackQuery(callback.id, 'Group not found.', true);
        return { handled: true, reason: 'rk_group_not_found' };
      }
      // Prevent cross-group leakage when clicked inside a different group
      if (
        (callback.message?.chat.type === 'group' || callback.message?.chat.type === 'supergroup') &&
        String(group.telegramChatId) !== String(chatId)
      ) {
        await answerTelegramCallbackQuery(callback.id, 'This leaderboard belongs to another group.', true);
        return { handled: true, reason: 'rk_cross_group_denied' };
      }
      const view = await buildGroupRankingsView(group, page, period);
      const edited = await editTelegramMessageText({
        chatId,
        messageId,
        inlineMessageId,
        text: view.text,
        parseMode: 'HTML',
        replyMarkup: view.replyMarkup,
      });
      if (!edited && chatId !== undefined) {
        await sendTelegramMessage({ chatId, text: view.text, parseMode: 'HTML', replyMarkup: view.replyMarkup });
      }
      await answerTelegramCallbackQuery(callback.id, `${period.toUpperCase()} · Page ${page}`);
      return { handled: true, reason: `rk_${period}:${page}` };
    }

    if (data.startsWith('rk:myprofile:')) {
      const groupId = Number(data.split(':')[2]);
      const tgUserId = String(callback.from.id);
      const displayName = formatDisplayName(
        callback.from.first_name,
        undefined,
        callback.from.username,
        tgUserId
      );
      const [meInGroup] = Number.isInteger(groupId)
        ? await db
            .select()
            .from(groupUserStats)
            .where(and(eq(groupUserStats.groupId, groupId), eq(groupUserStats.telegramUserId, tgUserId)))
            .limit(1)
        : [];
      const [agg] = await db
        .select({
          totalRankingPoints: sql<number>`coalesce(sum(${groupUserStats.rankingPoints}), 0)::int`,
          totalGamePoints: sql<number>`coalesce(sum(${groupUserStats.gamePoints}), 0)::int`,
          totalMessages: sql<number>`coalesce(sum(${groupUserStats.messagesCount}), 0)::int`,
          groupsActive: sql<number>`count(distinct ${groupUserStats.groupId})::int`,
        })
        .from(groupUserStats)
        .where(eq(groupUserStats.telegramUserId, tgUserId));

      const pts = meInGroup ? meInGroup.rankingPoints + meInGroup.gamePoints : 0;
      const globalPts = (agg?.totalRankingPoints ?? 0) + (agg?.totalGamePoints ?? 0);
      await editTelegramMessageText({
        chatId,
        messageId,
        inlineMessageId,
        parseMode: 'HTML',
        text: [
          `👤 <b>My Ranking Profile — ${escapeHtml(displayName)}</b>`,
          '',
          `• Group Points: <b>${pts.toLocaleString()}</b> (${meInGroup?.messagesCount ?? 0} msgs)`,
          `• Global Points: <b>${globalPts.toLocaleString()}</b> across <b>${agg?.groupsActive ?? 0}</b> group(s)`,
          `• Total Messages: <b>${(agg?.totalMessages ?? 0).toLocaleString()}</b>`,
        ].join('\n'),
        replyMarkup: {
          inline_keyboard: [
            [
              { text: '⬅️ Back to Leaderboard', callback_data: `rk:period:${groupId}:overall:1` },
              { text: '🌐 Global Users', callback_data: 'tu:page:1' },
            ],
          ],
        },
      });
      await answerTelegramCallbackQuery(callback.id, 'Profile loaded');
      return { handled: true, reason: 'rk_myprofile' };
    }

    // 2. /topgame pagination: tg:page:<groupId>:<page>
    if (data.startsWith('tg:page:')) {
      const parts = data.split(':');
      const groupId = Number(parts[2]);
      const page = Number(parts[3]) || 1;
      const [group] = await db.select().from(groups).where(eq(groups.id, groupId)).limit(1);
      if (!group) {
        await answerTelegramCallbackQuery(callback.id, 'Group not found.', true);
        return { handled: true, reason: 'tg_group_not_found' };
      }
      if (
        (callback.message?.chat.type === 'group' || callback.message?.chat.type === 'supergroup') &&
        String(group.telegramChatId) !== String(chatId)
      ) {
        await answerTelegramCallbackQuery(callback.id, 'This leaderboard belongs to another group.', true);
        return { handled: true, reason: 'tg_cross_group_denied' };
      }
      const view = await buildGroupGameLeaderboardView(group, page);
      const edited = await editTelegramMessageText({
        chatId,
        messageId,
        text: view.text,
        parseMode: 'HTML',
        replyMarkup: view.replyMarkup,
      });
      if (!edited) {
        await sendTelegramMessage({ chatId, text: view.text, parseMode: 'HTML', replyMarkup: view.replyMarkup });
      }
      await answerTelegramCallbackQuery(callback.id, `Game Points · Page ${page}`);
      return { handled: true, reason: `tg_page:${page}` };
    }

    // 3. /topusers pagination: tu:page:<page>
    if (data.startsWith('tu:page:')) {
      const page = Number(data.split(':')[2]) || 1;
      const view = await buildGlobalTopUsersView(page);
      const edited = await editTelegramMessageText({
        chatId,
        messageId,
        text: view.text,
        parseMode: 'HTML',
        replyMarkup: view.replyMarkup,
      });
      if (!edited) {
        await sendTelegramMessage({ chatId, text: view.text, parseMode: 'HTML', replyMarkup: view.replyMarkup });
      }
      await answerTelegramCallbackQuery(callback.id, `Global Users · Page ${page}`);
      return { handled: true, reason: `tu_page:${page}` };
    }

    // 4. /topgroups pagination: tgrp:page:<page>
    if (data.startsWith('tgrp:page:')) {
      const page = Number(data.split(':')[2]) || 1;
      const view = await buildGlobalTopGroupsView(page);
      const edited = await editTelegramMessageText({
        chatId,
        messageId,
        text: view.text,
        parseMode: 'HTML',
        replyMarkup: view.replyMarkup,
      });
      if (!edited) {
        await sendTelegramMessage({ chatId, text: view.text, parseMode: 'HTML', replyMarkup: view.replyMarkup });
      }
      await answerTelegramCallbackQuery(callback.id, `Global Groups · Page ${page}`);
      return { handled: true, reason: `tgrp_page:${page}` };
    }

    // 5. Hangman callbacks: hm:g:<sessionId>:<letter> | hm:hint:<sessionId> | hm:stop:<sessionId>
    if (data.startsWith('hm:')) {
      const parts = data.split(':');
      const action = parts[1];
      const sessionId = Number(parts[2]);

      if (!Number.isInteger(sessionId)) {
        await answerTelegramCallbackQuery(callback.id, 'Invalid game button.', true);
        return { handled: true, reason: 'hm_invalid_id' };
      }

      if (action === 'hint') {
        const [session] = await db
          .select()
          .from(hangmanSessions)
          .where(eq(hangmanSessions.id, sessionId))
          .limit(1);
        if (!session || session.telegramChatId !== String(chatId)) {
          await answerTelegramCallbackQuery(callback.id, 'Game not found.', true);
          return { handled: true, reason: 'hm_hint_missing' };
        }
        const board = renderHangmanBoard(session, undefined, true);
        await editTelegramMessageText({
          chatId,
          messageId,
          text: board.text,
          parseMode: 'HTML',
          replyMarkup: board.replyMarkup,
        });
        await answerTelegramCallbackQuery(callback.id, `Hint: ${session.hint.slice(0, 120)}`, true);
        return { handled: true, reason: 'hm_hint' };
      }

      if (action === 'stop') {
        const perm = await canRunGroupAdminCommand({
          chatId,
          userId: callback.from.id,
          username: callback.from.username,
        });
        if (!perm.allowed) {
          await answerTelegramCallbackQuery(
            callback.id,
            'Only Group Administrators can stop the Hangman game.',
            true
          );
          return { handled: true, reason: 'hm_stop_denied' };
        }

        const [stopped] = await db
          .update(hangmanSessions)
          .set({ status: 'stopped', endedAt: new Date(), updatedAt: new Date() })
          .where(
            and(
              eq(hangmanSessions.id, sessionId),
              eq(hangmanSessions.telegramChatId, String(chatId)),
              eq(hangmanSessions.status, 'active')
            )
          )
          .returning();

        if (!stopped) {
          markHangmanChatInactive(String(chatId));
          await answerTelegramCallbackQuery(callback.id, 'Game already ended.', true);
          return { handled: true, reason: 'hm_stop_already_ended' };
        }

        markHangmanChatInactive(String(chatId));

        const adminName = formatDisplayName(
          callback.from.first_name,
          undefined,
          callback.from.username,
          String(callback.from.id)
        );
        const board = renderHangmanBoard(stopped, `🛑 Stopped by <b>${escapeHtml(adminName)}</b>.`);
        await editTelegramMessageText({
          chatId,
          messageId,
          text: board.text,
          parseMode: 'HTML',
        });
        await answerTelegramCallbackQuery(callback.id, 'Hangman stopped.');
        return { handled: true, reason: 'hm_stopped' };
      }

      if (action === 'g') {
        const letter = parts[3] || '';
        const res = await processHangmanGuess({
          sessionId,
          guessRaw: letter,
          user: callback.from,
          chatId: String(chatId),
        });

        await answerTelegramCallbackQuery(callback.id, res.toast, !res.ok);

        if (res.ok && res.updatedSession) {
          const board = renderHangmanBoard(res.updatedSession, res.note);
          await editTelegramMessageText({
            chatId,
            messageId,
            text: board.text,
            parseMode: 'HTML',
            replyMarkup: board.replyMarkup,
          });
        }
        return { handled: true, reason: res.ok ? `hm_guess:${letter}` : 'hm_guess_rejected' };
      }
    }

    // 6. Interactive Group Settings panel: gset:<groupId>:<section>[:<action>]
    if (data.startsWith('gset:')) {
      const parts = data.split(':');
      const groupId = Number(parts[1]);
      const section = (parts[2] || 'main') as SettingsSection;
      const action = parts[3];

      if (!Number.isInteger(groupId)) {
        await answerTelegramCallbackQuery(callback.id, 'Invalid settings button.', true);
        return { handled: true, reason: 'gset_invalid' };
      }

      const [group] = await db.select().from(groups).where(eq(groups.id, groupId)).limit(1);
      if (!group) {
        await answerTelegramCallbackQuery(callback.id, 'Group not found.', true);
        return { handled: true, reason: 'gset_group_missing' };
      }

      // Enforce strict group match unless platform admin
      if (String(group.telegramChatId) !== String(chatId)) {
        const platformAdmin = await isAuthorizedTelegramAdmin(
          callback.from.id,
          callback.from.username
        );
        if (!platformAdmin.authorized) {
          await answerTelegramCallbackQuery(
            callback.id,
            'Cross-group settings modification is not allowed.',
            true
          );
          return { handled: true, reason: 'gset_cross_group_denied' };
        }
      }

      const perm = await canRunGroupAdminCommand({
        chatId: group.telegramChatId,
        userId: callback.from.id,
        username: callback.from.username,
      });
      if (!perm.allowed) {
        await answerTelegramCallbackQuery(
          callback.id,
          'Group Administrator permission is required to change settings.',
          true
        );
        return { handled: true, reason: 'gset_permission_denied' };
      }

      let toast = 'Settings updated';
      if (action) {
        const current = await getOrCreateGroupSettings(group.id);
        if (action === 'toggle_ranking') {
          await updateGroupSettings(group.id, { rankingEnabled: !current.rankingEnabled }, perm.actorUid);
          toast = `Ranking ${!current.rankingEnabled ? 'enabled' : 'disabled'}`;
        } else if (action === 'toggle_games') {
          await updateGroupSettings(group.id, { gamesEnabled: !current.gamesEnabled }, perm.actorUid);
          toast = `Games ${!current.gamesEnabled ? 'enabled' : 'disabled'}`;
        } else if (action === 'toggle_admin_games') {
          await updateGroupSettings(group.id, { adminOnlyGames: !current.adminOnlyGames }, perm.actorUid);
          toast = `Admin-only games ${!current.adminOnlyGames ? 'ON' : 'OFF'}`;
        } else if (action === 'toggle_welcome') {
          await updateGroupSettings(group.id, { welcomeEnabled: !current.welcomeEnabled }, perm.actorUid);
          toast = `Welcome ${!current.welcomeEnabled ? 'ON' : 'OFF'}`;
        } else if (action === 'toggle_goodbye') {
          await updateGroupSettings(group.id, { goodbyeEnabled: !current.goodbyeEnabled }, perm.actorUid);
          toast = `Goodbye ${!current.goodbyeEnabled ? 'ON' : 'OFF'}`;
        } else if (action === 'toggle_antispam') {
          await updateGroupSettings(group.id, { antiSpamEnabled: !current.antiSpamEnabled }, perm.actorUid);
          toast = `Anti-Spam ${!current.antiSpamEnabled ? 'ON' : 'OFF'}`;
        } else if (action === 'toggle_antiflood') {
          await updateGroupSettings(group.id, { antiFloodEnabled: !current.antiFloodEnabled }, perm.actorUid);
          toast = `Anti-Flood ${!current.antiFloodEnabled ? 'ON' : 'OFF'}`;
        } else if (action === 'toggle_modlog') {
          await updateGroupSettings(
            group.id,
            { moderationLogEnabled: !current.moderationLogEnabled },
            perm.actorUid
          );
          toast = `Moderation Log ${!current.moderationLogEnabled ? 'ON' : 'OFF'}`;
        } else if (action === 'cycle_msg_pts') {
          const steps = [1, 2, 3, 5];
          const nextVal = steps[(steps.indexOf(current.pointsPerMessage) + 1) % steps.length];
          await updateGroupSettings(group.id, { pointsPerMessage: nextVal }, perm.actorUid);
          toast = `Points per message set to +${nextVal}`;
        } else if (action === 'cycle_game_pts') {
          const steps = [10, 25, 50, 100];
          const nextVal = steps[(steps.indexOf(current.gameRewardPoints) + 1) % steps.length];
          await updateGroupSettings(group.id, { gameRewardPoints: nextVal }, perm.actorUid);
          toast = `Game win reward set to +${nextVal} pts`;
        }
      } else {
        toast = `Opened ${section} settings`;
      }

      const panel = await buildGroupSettingsPanel(group, section);
      await editTelegramMessageText({
        chatId,
        messageId,
        inlineMessageId,
        text: panel.text,
        parseMode: 'HTML',
        replyMarkup: panel.replyMarkup,
      });
      await answerTelegramCallbackQuery(callback.id, toast);
      return { handled: true, reason: `gset:${section}:${action || 'view'}` };
    }
  } catch (err) {
    console.error('[Pro Commands] Callback error:', err instanceof Error ? err.stack || err.message : err);
    await answerTelegramCallbackQuery(callback.id, 'Your menu needs refreshing.', false).catch(() => {});
    return { handled: true, failed: true, reason: 'pro_cb_error' };
  }

  await answerTelegramCallbackQuery(callback.id);
  return { handled: false, reason: 'pro_cb_unhandled' };
}
