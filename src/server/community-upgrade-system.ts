/**
 * KRISH GROUP RANKING PRO — Community Upgrade System
 *
 * Implements:
 * 1. Daily Rewards & Streaks (/myrewards, /rewardleaderboard, claim button w/ duplicate guard)
 * 2. Achievement System — 7 Milestone Badges (/myachievements, /groupachievements, /achievementleaderboard)
 * 3. Group Analytics System (/dailyactivity, /weeklyactivity, /monthlyactivity, /topchatters, /messagecount)
 * 4. Smart Group Tools (/keywords, /groupnotes, /get, /save in group, /quickpoll, /groupvote, /eventcreate, /eventlist)
 *
 * Strictly separate from LOCKED Group Ranking System (never modifies ranking.ts or ranking scores).
 */

import { and, desc, eq, gte, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  activityEvents,
  challengeScores,
  dailyRewardClaims,
  dailyScores,
  groupKeywords,
  groupMembers,
  groupNotes,
  groups,
  groupUserStats,
  monthlyScores,
  rewardBalances,
  tgGroupEvents,
  tgUserProfiles,
  userAchievements,
  weeklyScores,
} from '../db/schema.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import type {
  BroadcastCommandMessage as TelegramMessage,
  TelegramCallbackQuery,
} from './broadcast-commands.ts';
import { isAuthorizedTelegramAdmin } from './broadcast.ts';
import {
  answerTelegramCallbackQuery,
  editTelegramMessageText,
  isTelegramChatAdministrator,
  sendTelegramMessage,
} from './telegram.ts';
import { awardUserCoinsAndXp, ensureTgUserProfile, goldHeader } from './bot-ultimate-economy.ts';

export const COMMUNITY_UPGRADE_COMMAND_NAMES = new Set<string>([
  // Daily Rewards
  'myrewards',
  'rewardleaderboard',
  // Achievements
  'myachievements',
  'groupachievements',
  'achievementleaderboard',
  // Group Analytics
  'dailyactivity',
  'weeklyactivity',
  'monthlyactivity',
  'topchatters',
  'messagecount',
  // Smart Group Tools
  'keywords',
  'groupnotes',
  'get',
  'quickpoll',
  'groupvote',
  'eventcreate',
  'eventlist',
]);

export interface CommunityUpgradeResult {
  handled: boolean;
  failed?: boolean;
  reason?: string;
  command: string;
  replyMessageId?: number;
}

export interface BadgeDefinition {
  key: string;
  title: string;
  icon: string;
  requirement: string;
}

export const MILESTONE_BADGES: BadgeDefinition[] = [
  { key: 'first_message', title: 'First Message', icon: '💬', requirement: 'Send at least 1 message in the group' },
  { key: 'active_member', title: 'Active Member', icon: '⚡', requirement: 'Send 50+ messages or keep a 3-day streak' },
  { key: 'quiz_champion', title: 'Quiz Champion', icon: '🧠', requirement: 'Win 3+ group quizzes or games' },
  { key: 'challenge_winner', title: 'Challenge Winner', icon: '🎯', requirement: 'Complete or win a group challenge' },
  { key: 'weekly_champion', title: 'Weekly Champion', icon: '🏆', requirement: 'Reach 150+ group messages or 300+ game pts' },
  { key: 'helpful_member', title: 'Helpful Member', icon: '🤝', requirement: 'Earn 5+ reputation/karma points' },
  { key: 'group_veteran', title: 'Group Veteran', icon: '👑', requirement: '250+ messages or 7-day activity streak' },
];

function getUtcDateKey(date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

function getDisplayName(user?: { first_name?: string; last_name?: string; username?: string }): string {
  if (!user) return 'Member';
  const full = [user.first_name, user.last_name].filter(Boolean).join(' ').trim();
  return full || (user.username ? `@${user.username}` : 'Member');
}

async function isGroupOrPlatformAdmin(
  chatId: number | string,
  userId: number,
  username?: string
): Promise<boolean> {
  const auth = await isAuthorizedTelegramAdmin(String(userId), username).catch(() => ({ authorized: false }));
  if (auth.authorized) return true;
  const check = await isTelegramChatAdministrator(chatId, userId).catch(() => ({ isAdmin: false }));
  return check.isAdmin;
}

async function resolveGroup(
  chatIdStr: string,
  ensureGroupRegistered?: (chatId: string) => Promise<typeof groups.$inferSelect | null>
): Promise<typeof groups.$inferSelect | null> {
  if (ensureGroupRegistered) {
    const g = await ensureGroupRegistered(chatIdStr).catch(() => null);
    if (g) return g;
  }
  const [row] = await db
    .select()
    .from(groups)
    .where(eq(groups.telegramChatId, chatIdStr))
    .limit(1);
  return row ?? null;
}

// ============================================================
// DAILY REWARDS WITH DUPLICATE CLAIM GUARD
// ============================================================

export async function claimDailyRewardSafe(params: {
  user: { id: number; first_name?: string; last_name?: string; username?: string };
  chatId: string;
}): Promise<{
  claimed: boolean;
  alreadyClaimed: boolean;
  pointsEarned: number;
  streakDay: number;
  totalRewardPoints: number;
  bestStreak: number;
}> {
  const tgUserId = String(params.user.id);
  const name = getDisplayName(params.user);
  const today = getUtcDateKey();
  const yesterday = getUtcDateKey(new Date(Date.now() - 86_400_000));

  const [existingClaim] = await db
    .select()
    .from(dailyRewardClaims)
    .where(
      and(
        eq(dailyRewardClaims.telegramUserId, tgUserId),
        eq(dailyRewardClaims.claimDate, today),
        eq(dailyRewardClaims.claimType, 'daily')
      )
    )
    .limit(1);

  const [bal] = await db
    .select()
    .from(rewardBalances)
    .where(eq(rewardBalances.telegramUserId, tgUserId))
    .limit(1);

  if (existingClaim) {
    return {
      claimed: false,
      alreadyClaimed: true,
      pointsEarned: 0,
      streakDay: bal?.currentStreak ?? existingClaim.streakDay,
      totalRewardPoints: bal?.rewardPoints ?? existingClaim.pointsEarned,
      bestStreak: bal?.bestStreak ?? existingClaim.streakDay,
    };
  }

  const nextStreak = bal?.lastClaimDate === yesterday ? bal.currentStreak + 1 : 1;
  const bestStreak = Math.max(bal?.bestStreak ?? 0, nextStreak);
  const basePoints = 50;
  const bonusPoints = Math.min(100, (nextStreak - 1) * 10);
  const totalAward = basePoints + bonusPoints;

  await db.insert(dailyRewardClaims).values({
    telegramUserId: tgUserId,
    telegramChatId: params.chatId,
    claimDate: today,
    streakDay: nextStreak,
    pointsEarned: basePoints,
    bonusPoints,
    claimType: 'daily',
  });

  const [updatedBal] = await db
    .insert(rewardBalances)
    .values({
      telegramUserId: tgUserId,
      username: params.user.username || null,
      firstName: name.slice(0, 120),
      rewardPoints: totalAward,
      currentStreak: nextStreak,
      bestStreak,
      totalClaims: 1,
      lastClaimDate: today,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: rewardBalances.telegramUserId,
      set: {
        username: params.user.username || null,
        firstName: name.slice(0, 120),
        rewardPoints: sql`${rewardBalances.rewardPoints} + ${totalAward}`,
        currentStreak: nextStreak,
        bestStreak,
        totalClaims: sql`${rewardBalances.totalClaims} + 1`,
        lastClaimDate: today,
        updatedAt: new Date(),
      },
    })
    .returning();

  // Keep user economy profile coins/streak synced if not already claimed today
  await awardUserCoinsAndXp({
    user: params.user,
    coinsDelta: totalAward,
    xpDelta: 25,
    txType: 'daily_reward',
    description: `Daily Reward Claim (Day ${nextStreak})`,
    txKey: `rew_daily:${tgUserId}:${today}`,
  }).catch(() => {});

  return {
    claimed: true,
    alreadyClaimed: false,
    pointsEarned: totalAward,
    streakDay: nextStreak,
    totalRewardPoints: updatedBal.rewardPoints,
    bestStreak: updatedBal.bestStreak,
  };
}

// ============================================================
// ACHIEVEMENTS EVALUATION (7 MILESTONE BADGES)
// ============================================================

export async function evaluateUserMilestoneBadges(params: {
  groupId: number | null;
  chatId: string;
  user: { id: number; first_name?: string; last_name?: string; username?: string };
}): Promise<{ unlockedBadges: BadgeDefinition[]; newlyUnlocked: BadgeDefinition[] }> {
  const tgUserId = String(params.user.id);
  const name = getDisplayName(params.user);

  const [memberRows, statsRows, challengeRows, profileRows, rewardRows, existingRows] = await Promise.all([
    params.groupId
      ? db
          .select({ messageCount: groupMembers.messageCount })
          .from(groupMembers)
          .where(and(eq(groupMembers.groupId, params.groupId), eq(groupMembers.telegramUserId, tgUserId)))
          .limit(1)
      : Promise.resolve([]),
    params.groupId
      ? db
          .select()
          .from(groupUserStats)
          .where(and(eq(groupUserStats.groupId, params.groupId), eq(groupUserStats.telegramUserId, tgUserId)))
          .limit(1)
      : Promise.resolve([]),
    db
      .select()
      .from(challengeScores)
      .where(and(eq(challengeScores.telegramChatId, params.chatId), eq(challengeScores.telegramUserId, tgUserId)))
      .limit(1),
    db
      .select()
      .from(tgUserProfiles)
      .where(eq(tgUserProfiles.telegramUserId, tgUserId))
      .limit(1),
    db
      .select()
      .from(rewardBalances)
      .where(eq(rewardBalances.telegramUserId, tgUserId))
      .limit(1),
    db
      .select({ badgeKey: userAchievements.badgeKey })
      .from(userAchievements)
      .where(and(eq(userAchievements.telegramChatId, params.chatId), eq(userAchievements.telegramUserId, tgUserId))),
  ]);

  const msgCount = Math.max(memberRows[0]?.messageCount ?? 0, statsRows[0]?.messagesCount ?? 0);
  const gamesWon = statsRows[0]?.gamesWon ?? 0;
  const gamePts = statsRows[0]?.gamePoints ?? 0;
  const challengeWins = (challengeRows[0]?.challengesWon ?? 0) + (challengeRows[0]?.completedCount ?? 0);
  const repPts = (profileRows[0]?.repPoints ?? 0) + (profileRows[0]?.karmaPoints ?? 0);
  const bestStreak = Math.max(profileRows[0]?.bestStreak ?? 0, rewardRows[0]?.bestStreak ?? 0);

  const qualifiedKeys = new Set<string>();
  if (msgCount >= 1) qualifiedKeys.add('first_message');
  if (msgCount >= 50 || bestStreak >= 3) qualifiedKeys.add('active_member');
  if (gamesWon >= 3) qualifiedKeys.add('quiz_champion');
  if (challengeWins >= 1) qualifiedKeys.add('challenge_winner');
  if (msgCount >= 150 || gamePts >= 300) qualifiedKeys.add('weekly_champion');
  if (repPts >= 5) qualifiedKeys.add('helpful_member');
  if (msgCount >= 250 || bestStreak >= 7) qualifiedKeys.add('group_veteran');

  const alreadySet = new Set(existingRows.map((r) => r.badgeKey));
  const newlyUnlocked: BadgeDefinition[] = [];

  for (const badge of MILESTONE_BADGES) {
    if (qualifiedKeys.has(badge.key) && !alreadySet.has(badge.key)) {
      await db
        .insert(userAchievements)
        .values({
          groupId: params.groupId,
          telegramChatId: params.chatId,
          telegramUserId: tgUserId,
          username: params.user.username || null,
          firstName: name.slice(0, 120),
          badgeKey: badge.key,
          badgeTitle: badge.title,
          badgeIcon: badge.icon,
        })
        .onConflictDoNothing();
      alreadySet.add(badge.key);
      newlyUnlocked.push(badge);
    }
  }

  return {
    unlockedBadges: MILESTONE_BADGES.filter((b) => alreadySet.has(b.key)),
    newlyUnlocked,
  };
}

// ============================================================
// PASSIVE HOOK CALLED AFTER VALID GROUP MESSAGES
// ============================================================

const passiveEvalCooldown = new Map<string, number>();

export async function checkPassiveAchievementsOnMessage(params: {
  chatId: string;
  user: { id: number; first_name?: string; last_name?: string; username?: string };
}): Promise<void> {
  const key = `${params.chatId}:${params.user.id}`;
  const last = passiveEvalCooldown.get(key) || 0;
  if (Date.now() - last < 60_000) return; // Throttle to once per minute per member
  passiveEvalCooldown.set(key, Date.now());

  const [grp] = await db
    .select({ id: groups.id })
    .from(groups)
    .where(eq(groups.telegramChatId, params.chatId))
    .limit(1);
  if (!grp) return;

  await evaluateUserMilestoneBadges({
    groupId: grp.id,
    chatId: params.chatId,
    user: params.user,
  }).catch(() => {});
}

// ============================================================
// MAIN COMMAND HANDLER
// ============================================================

export async function handleCommunityUpgradeCommand(params: {
  updateId: number;
  command: string;
  rawArgsText: string;
  args: string[];
  message: TelegramMessage;
  ensureGroupRegistered?: (chatId: string) => Promise<typeof groups.$inferSelect | null>;
}): Promise<CommunityUpgradeResult> {
  const { command, rawArgsText, args, message } = params;
  const isGroupSave = command === 'save' && (message.chat.type === 'group' || message.chat.type === 'supergroup');

  if (!COMMUNITY_UPGRADE_COMMAND_NAMES.has(command) && !isGroupSave) {
    return { handled: false, command };
  }

  const chatId = message.chat.id;
  const chatIdStr = String(chatId);
  const isGroup = message.chat.type === 'group' || message.chat.type === 'supergroup';
  const from = message.from || { id: 0, first_name: 'Member' };
  const userIdStr = String(from.id);
  const displayName = getDisplayName(from);

  const sendReply = async (
    text: string,
    replyMarkup?: Record<string, unknown>
  ): Promise<CommunityUpgradeResult> => {
    const sent = await sendTelegramMessage({
      chatId,
      text,
      parseMode: 'HTML',
      replyToMessageId: isGroup ? message.message_id : undefined,
      replyMarkup,
    });
    return {
      handled: true,
      command,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  };

  // -------------------------------------------------------------------------
  // 1. DAILY REWARDS (/myrewards, /rewardleaderboard)
  // -------------------------------------------------------------------------
  if (command === 'myrewards') {
    await ensureTgUserProfile(from);
    const [bal] = await db
      .select()
      .from(rewardBalances)
      .where(eq(rewardBalances.telegramUserId, userIdStr))
      .limit(1);
    const claims = await db
      .select()
      .from(dailyRewardClaims)
      .where(eq(dailyRewardClaims.telegramUserId, userIdStr))
      .orderBy(desc(dailyRewardClaims.claimedAt))
      .limit(5);

    const today = getUtcDateKey();
    const claimedToday = claims.some((c) => c.claimDate === today && c.claimType === 'daily');

    const lines = [
      goldHeader('🎁 MY DAILY REWARDS', escapeHtml(displayName)),
      '<i>Separate Reward Balance (Ranking points unchanged)</i>',
      '',
      `• Reward Points: <b>${(bal?.rewardPoints ?? 0).toLocaleString()}</b>`,
      `• Active Streak: <b>${bal?.currentStreak ?? 0} day(s)</b> (Best: ${bal?.bestStreak ?? 0}d)`,
      `• Total Claims: <b>${bal?.totalClaims ?? 0}</b>`,
      `• Today (${today}): <b>${claimedToday ? '✅ Claimed' : '🎁 Ready to Claim!'}</b>`,
    ];

    if (claims.length > 0) {
      lines.push('', '<b>Recent Claim History:</b>');
      for (const c of claims) {
        lines.push(`• <code>${c.claimDate}</code> — +${c.pointsEarned + c.bonusPoints} pts (Day ${c.streakDay})`);
      }
    }

    return sendReply(lines.join('\n'), {
      inline_keyboard: [
        [
          {
            text: claimedToday ? '✅ Claimed Today' : '🎁 Claim Daily Reward',
            callback_data: 'rew:claim',
          },
          { text: '🏆 Reward Board', callback_data: 'rew:board' },
        ],
      ],
    });
  }

  if (command === 'rewardleaderboard') {
    const top = await db
      .select()
      .from(rewardBalances)
      .orderBy(desc(rewardBalances.rewardPoints), desc(rewardBalances.currentStreak))
      .limit(15);

    const lines = [
      goldHeader('🏆 REWARD LEADERBOARD', 'Daily Reward Points & Activity Streaks'),
      '',
    ];
    if (top.length === 0) {
      lines.push('<i>No daily rewards claimed yet. Tap Claim inside /myrewards or run /dailybonus!</i>');
    } else {
      top.forEach((r, idx) => {
        const medal = idx === 0 ? '🥇' : idx === 1 ? '🥈' : idx === 2 ? '🥉' : `${idx + 1}.`;
        lines.push(
          `${medal} <b>${escapeHtml(r.firstName)}</b> — <b>${r.rewardPoints.toLocaleString()}</b> pts · 🔥 ${r.currentStreak}d (Best ${r.bestStreak}d)`
        );
      });
    }
    return sendReply(lines.join('\n'), {
      inline_keyboard: [[{ text: '🎁 Claim Daily Reward', callback_data: 'rew:claim' }]],
    });
  }

  // -------------------------------------------------------------------------
  // 2. ACHIEVEMENTS (/myachievements, /groupachievements, /achievementleaderboard)
  // -------------------------------------------------------------------------
  if (command === 'myachievements') {
    const grp = isGroup ? await resolveGroup(chatIdStr, params.ensureGroupRegistered) : null;
    const evalRes = await evaluateUserMilestoneBadges({
      groupId: grp?.id ?? null,
      chatId: chatIdStr,
      user: from,
    });
    const unlockedSet = new Set(evalRes.unlockedBadges.map((b) => b.key));
    const lines = [
      goldHeader('🏅 MY ACHIEVEMENT BADGES', escapeHtml(displayName)),
      `Unlocked: <b>${evalRes.unlockedBadges.length}/${MILESTONE_BADGES.length}</b>`,
      '',
    ];
    for (const b of MILESTONE_BADGES) {
      const done = unlockedSet.has(b.key);
      lines.push(`${done ? b.icon : '🔒'} <b>${b.title}</b> ${done ? '✅' : '— ' + b.requirement}`);
    }
    return sendReply(lines.join('\n'), {
      inline_keyboard: [
        [
          { text: '🏆 Achievement Board', callback_data: `ach:board:${chatIdStr}` },
          { text: '👥 Group Badges', callback_data: `ach:group:${chatIdStr}` },
        ],
      ],
    });
  }

  if (command === 'groupachievements') {
    if (!isGroup) return sendReply('Run <code>/groupachievements</code> inside a Telegram group.');
    const grp = await resolveGroup(chatIdStr, params.ensureGroupRegistered);
    const unlocked = await db
      .select()
      .from(userAchievements)
      .where(eq(userAchievements.telegramChatId, chatIdStr))
      .orderBy(desc(userAchievements.unlockedAt))
      .limit(15);

    const lines = [
      goldHeader('🏅 GROUP ACHIEVEMENTS', escapeHtml(grp?.title || message.chat.title || 'This Group')),
      '',
    ];
    if (unlocked.length === 0) {
      lines.push('<i>No member milestone badges unlocked in this group yet. Run /myachievements to check yours!</i>');
    } else {
      for (const u of unlocked) {
        const dt = u.unlockedAt.toISOString().slice(0, 10);
        lines.push(`${u.badgeIcon} <b>${escapeHtml(u.badgeTitle)}</b> — ${escapeHtml(u.firstName)} (<code>${dt}</code>)`);
      }
    }
    return sendReply(lines.join('\n'));
  }

  if (command === 'achievementleaderboard') {
    const scopeFilter = isGroup ? eq(userAchievements.telegramChatId, chatIdStr) : sql`1=1`;
    const rows = await db
      .select({
        telegramUserId: userAchievements.telegramUserId,
        firstName: sql<string>`MAX(${userAchievements.firstName})`,
        badgeCount: sql<number>`COUNT(*)::int`,
      })
      .from(userAchievements)
      .where(scopeFilter)
      .groupBy(userAchievements.telegramUserId)
      .orderBy(desc(sql`COUNT(*)`))
      .limit(15);

    const lines = [
      goldHeader('🏆 ACHIEVEMENT LEADERBOARD', isGroup ? escapeHtml(message.chat.title || 'Group') : 'Global'),
      '',
    ];
    if (rows.length === 0) {
      lines.push('<i>No achievement badges unlocked yet. Send messages, win quizzes, and run /myachievements!</i>');
    } else {
      rows.forEach((r, idx) => {
        const medal = idx === 0 ? '🥇' : idx === 1 ? '🥈' : idx === 2 ? '🥉' : `${idx + 1}.`;
        lines.push(`${medal} <b>${escapeHtml(r.firstName)}</b> — <b>${r.badgeCount}/${MILESTONE_BADGES.length}</b> badges`);
      });
    }
    return sendReply(lines.join('\n'));
  }

  // -------------------------------------------------------------------------
  // 3. GROUP ANALYTICS (/dailyactivity, /weeklyactivity, /monthlyactivity, /topchatters, /messagecount)
  // -------------------------------------------------------------------------
  if (
    command === 'dailyactivity' ||
    command === 'weeklyactivity' ||
    command === 'monthlyactivity' ||
    command === 'topchatters' ||
    command === 'messagecount'
  ) {
    if (!isGroup) return sendReply(`Run <code>/${command}</code> inside a Telegram group.`);
    const grp = await resolveGroup(chatIdStr, params.ensureGroupRegistered);
    if (!grp) return sendReply('This group is not registered yet.');

    if (command === 'dailyactivity') {
      const rows = await db
        .select()
        .from(dailyScores)
        .where(eq(dailyScores.groupId, grp.id))
        .orderBy(desc(dailyScores.scoreDate))
        .limit(7);
      const lines = [goldHeader('📊 DAILY ACTIVITY (LAST 7 DAYS)', escapeHtml(grp.title)), ''];
      if (rows.length === 0) {
        lines.push('<i>No daily activity recorded yet.</i>');
      } else {
        for (const r of rows) {
          lines.push(
            `• <code>${r.scoreDate}</code> — <b>${r.messageCount.toLocaleString()}</b> msgs · 👥 ${r.activeParticipants} active`
          );
        }
      }
      return sendReply(lines.join('\n'));
    }

    if (command === 'weeklyactivity') {
      const rows = await db
        .select()
        .from(weeklyScores)
        .where(eq(weeklyScores.groupId, grp.id))
        .orderBy(desc(weeklyScores.scoreWeek))
        .limit(6);
      const lines = [goldHeader('📊 WEEKLY ACTIVITY', escapeHtml(grp.title)), ''];
      if (rows.length === 0) {
        lines.push('<i>No weekly activity recorded yet.</i>');
      } else {
        for (const r of rows) {
          lines.push(
            `• <code>${r.scoreWeek}</code> — <b>${r.messageCount.toLocaleString()}</b> msgs · 👥 ${r.activeParticipants} active`
          );
        }
      }
      return sendReply(lines.join('\n'));
    }

    if (command === 'monthlyactivity') {
      const rows = await db
        .select()
        .from(monthlyScores)
        .where(eq(monthlyScores.groupId, grp.id))
        .orderBy(desc(monthlyScores.scoreMonth))
        .limit(6);
      const lines = [goldHeader('📊 MONTHLY ACTIVITY', escapeHtml(grp.title)), ''];
      if (rows.length === 0) {
        lines.push('<i>No monthly activity recorded yet.</i>');
      } else {
        for (const r of rows) {
          lines.push(
            `• <code>${r.scoreMonth}</code> — <b>${r.messageCount.toLocaleString()}</b> msgs · 👥 ${r.activeParticipants} active`
          );
        }
      }
      return sendReply(lines.join('\n'));
    }

    if (command === 'topchatters') {
      const chatters = await db
        .select()
        .from(groupMembers)
        .where(and(eq(groupMembers.groupId, grp.id), eq(groupMembers.isBot, false)))
        .orderBy(desc(groupMembers.messageCount), desc(groupMembers.lastSeenAt))
        .limit(15);
      const lines = [goldHeader('💬 TOP GROUP CHATTERS', escapeHtml(grp.title)), ''];
      if (chatters.length === 0) {
        lines.push('<i>No member messages recorded yet.</i>');
      } else {
        chatters.forEach((c, idx) => {
          const medal = idx === 0 ? '🥇' : idx === 1 ? '🥈' : idx === 2 ? '🥉' : `${idx + 1}.`;
          lines.push(`${medal} <b>${escapeHtml(c.firstName)}</b> — <b>${c.messageCount.toLocaleString()}</b> msgs`);
        });
      }
      return sendReply(lines.join('\n'));
    }

    // /messagecount
    const since24h = new Date(Date.now() - 86_400_000);
    const [totals] = await db
      .select({
        totalMsgs: sql<number>`COALESCE(SUM(${groupMembers.messageCount}), 0)::int`,
        trackedMembers: sql<number>`COUNT(*)::int`,
      })
      .from(groupMembers)
      .where(and(eq(groupMembers.groupId, grp.id), eq(groupMembers.isBot, false)));
    const [recent24h] = await db
      .select({ cnt: sql<number>`COUNT(*)::int` })
      .from(activityEvents)
      .where(and(eq(activityEvents.groupId, grp.id), gte(activityEvents.createdAt, since24h)));

    return sendReply(
      `${goldHeader('🔢 GROUP MESSAGE COUNT', escapeHtml(grp.title))}\n\n` +
        `• Tracked Member Messages: <b>${(totals?.totalMsgs ?? 0).toLocaleString()}</b>\n` +
        `• Verified Events (Last 24h): <b>${(recent24h?.cnt ?? 0).toLocaleString()}</b>\n` +
        `• Active Tracked Members: <b>${(totals?.trackedMembers ?? 0).toLocaleString()}</b>\n` +
        `• Total Group Verified Events: <b>${grp.totalVerifiedEvents.toLocaleString()}</b>`
    );
  }

  // -------------------------------------------------------------------------
  // 4. SMART GROUP TOOLS (/keywords, /save, /get, /groupnotes, /quickpoll, /groupvote, /eventcreate, /eventlist)
  // -------------------------------------------------------------------------
  if (command === 'keywords') {
    if (!isGroup) return sendReply('Run <code>/keywords</code> inside a Telegram group.');
    const grp = await resolveGroup(chatIdStr, params.ensureGroupRegistered);
    if (!grp) return sendReply('Group not registered yet.');
    const kw = await db
      .select()
      .from(groupKeywords)
      .where(eq(groupKeywords.groupId, grp.id))
      .orderBy(desc(groupKeywords.id))
      .limit(30);

    const lines = [goldHeader('🔑 GROUP KEYWORDS', escapeHtml(grp.title)), ''];
    if (kw.length === 0) {
      lines.push('<i>No watched keywords configured. Admins can add one with <code>/addkeyword &lt;word&gt;</code>.</i>');
    } else {
      for (const k of kw) {
        lines.push(
          `• <code>${escapeHtml(k.triggerText)}</code> — action: <b>${escapeHtml(k.action)}</b>`
        );
      }
    }
    return sendReply(lines.join('\n'));
  }

  if (command === 'save' && isGroup) {
    if (!(await isGroupOrPlatformAdmin(chatId, from.id, from.username))) {
      return sendReply('⛔ Only group administrators can save shared group notes.');
    }
    const grp = await resolveGroup(chatIdStr, params.ensureGroupRegistered);
    const key = (args[0] || '').toLowerCase().replace(/^#/, '').slice(0, 48);
    const replyContent = message.reply_to_message?.text || message.reply_to_message?.caption || '';
    const inlineContent = rawArgsText.slice(args[0]?.length || 0).trim();
    const content = (inlineContent || replyContent).slice(0, 2000);
    if (!key || !content) {
      return sendReply('Usage: <code>/save &lt;note_key&gt; &lt;text&gt;</code> (or reply to a message with <code>/save &lt;note_key&gt;</code>).');
    }

    await db
      .insert(groupNotes)
      .values({
        groupId: grp?.id ?? null,
        telegramChatId: chatIdStr,
        noteKey: key,
        content,
        createdByTelegramId: userIdStr,
        createdByName: displayName.slice(0, 120),
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [groupNotes.telegramChatId, groupNotes.noteKey],
        set: { content, createdByTelegramId: userIdStr, createdByName: displayName.slice(0, 120), updatedAt: new Date() },
      });

    return sendReply(`📝 Saved group note <code>#${escapeHtml(key)}</code>. Anyone can retrieve it with <code>/get ${escapeHtml(key)}</code>.`);
  }

  if (command === 'get') {
    if (!isGroup) return sendReply('Run <code>/get &lt;note_key&gt;</code> inside a group.');
    const key = (args[0] || '').toLowerCase().replace(/^#/, '').slice(0, 48);
    if (!key) return sendReply('Usage: <code>/get &lt;note_key&gt;</code> · View all keys with <code>/groupnotes</code>.');
    const [note] = await db
      .select()
      .from(groupNotes)
      .where(and(eq(groupNotes.telegramChatId, chatIdStr), eq(groupNotes.noteKey, key)))
      .limit(1);
    if (!note) {
      return sendReply(`No group note found for <code>${escapeHtml(key)}</code>. Check <code>/groupnotes</code>.`);
    }
    return sendReply(`${goldHeader(`📝 NOTE: #${escapeHtml(note.noteKey)}`)}\n\n${escapeHtml(note.content)}`);
  }

  if (command === 'groupnotes') {
    if (!isGroup) return sendReply('Run <code>/groupnotes</code> inside a group.');
    const notes = await db
      .select({ noteKey: groupNotes.noteKey, createdByName: groupNotes.createdByName })
      .from(groupNotes)
      .where(eq(groupNotes.telegramChatId, chatIdStr))
      .orderBy(groupNotes.noteKey)
      .limit(50);
    const lines = [goldHeader('🗂 SAVED GROUP NOTES', escapeHtml(message.chat.title || 'This Group')), ''];
    if (notes.length === 0) {
      lines.push('<i>No group notes saved yet. Admins can create one with <code>/save &lt;key&gt; &lt;text&gt;</code>.</i>');
    } else {
      lines.push(notes.map((n) => `• <code>#${escapeHtml(n.noteKey)}</code> (by ${escapeHtml(n.createdByName)})`).join('\n'));
      lines.push('', '<i>Retrieve any note with <code>/get &lt;key&gt;</code></i>');
    }
    return sendReply(lines.join('\n'));
  }

  if (command === 'quickpoll') {
    if (!isGroup) return sendReply('Run <code>/quickpoll &lt;Question&gt;</code> inside a group.');
    const q = rawArgsText.trim();
    if (!q) {
      return sendReply('Usage: <code>/quickpoll Should we host a quiz night tonight?</code>');
    }
    const grp = await resolveGroup(chatIdStr, params.ensureGroupRegistered);
    const [created] = await db
      .insert(tgGroupEvents)
      .values({
        chatId: chatIdStr,
        groupId: grp?.id ?? null,
        eventType: 'poll',
        title: q.slice(0, 120),
        description: 'Quick Yes/No community poll',
        creatorTelegramId: userIdStr,
        creatorName: displayName,
        status: 'active',
        optionsJson: ['Yes ✅', 'No ❌'],
        participantsJson: [],
      })
      .returning();

    return sendReply(
      `${goldHeader('📊 QUICK POLL', `#${created.id}`)}\n\n❓ <b>${escapeHtml(created.title)}</b>\n\n• 1. Yes ✅ (0 votes)\n• 2. No ❌ (0 votes)`,
      {
        inline_keyboard: [
          [
            { text: '1. Yes ✅ (0)', callback_data: `uev:vote:${created.id}:0` },
            { text: '2. No ❌ (0)', callback_data: `uev:vote:${created.id}:1` },
          ],
          [{ text: '❌ Close Poll', callback_data: `uev:close:${created.id}` }],
        ],
      }
    );
  }

  if (command === 'groupvote') {
    if (!isGroup) return sendReply('Run <code>/groupvote</code> inside a group.');
    const optNum = parseInt(args[0] || '', 10);
    const [poll] = await db
      .select()
      .from(tgGroupEvents)
      .where(and(eq(tgGroupEvents.chatId, chatIdStr), eq(tgGroupEvents.status, 'active'), eq(tgGroupEvents.eventType, 'poll')))
      .orderBy(desc(tgGroupEvents.createdAt))
      .limit(1);

    if (!poll || !Array.isArray(poll.optionsJson) || poll.optionsJson.length === 0) {
      return sendReply('No open poll in this group. Start one with <code>/quickpoll &lt;Question&gt;</code> or <code>/poll Question | Opt1 | Opt2</code>.');
    }

    if (!Number.isFinite(optNum) || optNum < 1 || optNum > poll.optionsJson.length) {
      const optList = poll.optionsJson.map((o, i) => `${i + 1}. ${escapeHtml(String(o))}`).join('\n');
      return sendReply(
        `${goldHeader('🗳 ACTIVE GROUP VOTE', escapeHtml(poll.title))}\n\n${optList}\n\nUsage: <code>/groupvote &lt;1-${poll.optionsJson.length}&gt;</code>`
      );
    }

    const parts = Array.isArray(poll.participantsJson) ? [...poll.participantsJson] : [];
    const filtered = parts.filter((p) => p.userId !== userIdStr);
    filtered.push({
      userId: userIdStr,
      name: displayName,
      joinedAt: new Date().toISOString(),
      optionIndex: optNum - 1,
    });
    await db
      .update(tgGroupEvents)
      .set({ participantsJson: filtered, updatedAt: new Date() })
      .where(eq(tgGroupEvents.id, poll.id));

    return sendReply(`🗳️ <b>${escapeHtml(displayName)}</b> voted for <b>${escapeHtml(String(poll.optionsJson[optNum - 1]))}</b> in Poll #${poll.id}.`);
  }

  if (command === 'eventcreate') {
    if (!isGroup) return sendReply('Run <code>/eventcreate</code> inside a group.');
    const raw = rawArgsText.trim();
    if (!raw) {
      return sendReply('Usage: <code>/eventcreate Friday Quiz Night | Win bonus coins at 8 PM!</code>');
    }
    const [title, ...rest] = raw.split('|').map((s) => s.trim());
    const grp = await resolveGroup(chatIdStr, params.ensureGroupRegistered);
    const [created] = await db
      .insert(tgGroupEvents)
      .values({
        chatId: chatIdStr,
        groupId: grp?.id ?? null,
        eventType: 'event',
        title: title.slice(0, 120),
        description: rest.join(' | ').slice(0, 300),
        creatorTelegramId: userIdStr,
        creatorName: displayName,
        status: 'active',
        optionsJson: [],
        participantsJson: [],
      })
      .returning();

    return sendReply(
      `${goldHeader('📅 GROUP EVENT CREATED', `#${created.id}`)}\n\n✦ <b>${escapeHtml(created.title)}</b>${created.description ? `\n📝 ${escapeHtml(created.description)}` : ''}\n👤 Host: ${escapeHtml(displayName)}`,
      {
        inline_keyboard: [
          [
            { text: '🎟️ Join Event', callback_data: `uev:join:${created.id}` },
            { text: '❌ Close Event', callback_data: `uev:close:${created.id}` },
          ],
        ],
      }
    );
  }

  if (command === 'eventlist') {
    if (!isGroup) return sendReply('Run <code>/eventlist</code> inside a group.');
    const active = await db
      .select()
      .from(tgGroupEvents)
      .where(and(eq(tgGroupEvents.chatId, chatIdStr), eq(tgGroupEvents.status, 'active')))
      .orderBy(desc(tgGroupEvents.createdAt))
      .limit(10);

    const lines = [goldHeader('📅 UPCOMING & ACTIVE EVENTS', escapeHtml(message.chat.title || 'Group')), ''];
    if (active.length === 0) {
      lines.push('<i>No active events or polls right now. Create one with /eventcreate or /quickpoll.</i>');
    } else {
      for (const ev of active) {
        const count = Array.isArray(ev.participantsJson) ? ev.participantsJson.length : 0;
        lines.push(`• <b>#${ev.id} [${ev.eventType.toUpperCase()}]</b> ${escapeHtml(ev.title)} — ${count} joined`);
      }
    }
    return sendReply(lines.join('\n'));
  }

  return { handled: false, command };
}

export async function handleCommunityUpgradeCallbackQuery(
  callback: TelegramCallbackQuery
): Promise<{ handled: boolean; reason: string }> {
  const data = callback.data || '';
  if (!data.startsWith('rew:') && !data.startsWith('ach:')) {
    return { handled: false, reason: 'not_community_cb' };
  }

  const chatId = callback.message?.chat.id;
  const chatIdStr = chatId ? String(chatId) : String(callback.from.id);
  const messageId = callback.message?.message_id;

  if (data === 'rew:claim') {
    const res = await claimDailyRewardSafe({ user: callback.from, chatId: chatIdStr });
    if (res.alreadyClaimed) {
      await answerTelegramCallbackQuery(
        callback.id,
        `Already claimed today! Streak: ${res.streakDay}d · Balance: ${res.totalRewardPoints} pts.`,
        true
      );
    } else {
      await answerTelegramCallbackQuery(
        callback.id,
        `+${res.pointsEarned} Reward Pts claimed! Streak: Day ${res.streakDay}.`,
        true
      );
    }
    return { handled: true, reason: 'rew_claim_cb' };
  }

  if (data === 'rew:board' && chatId && messageId) {
    const top = await db
      .select()
      .from(rewardBalances)
      .orderBy(desc(rewardBalances.rewardPoints), desc(rewardBalances.currentStreak))
      .limit(15);
    const lines = [goldHeader('🏆 REWARD LEADERBOARD'), ''];
    top.forEach((r, idx) => {
      const medal = idx === 0 ? '🥇' : idx === 1 ? '🥈' : idx === 2 ? '🥉' : `${idx + 1}.`;
      lines.push(`${medal} <b>${escapeHtml(r.firstName)}</b> — <b>${r.rewardPoints.toLocaleString()}</b> pts · 🔥 ${r.currentStreak}d`);
    });
    if (top.length === 0) lines.push('<i>No claims recorded yet.</i>');
    await answerTelegramCallbackQuery(callback.id);
    await editTelegramMessageText({
      chatId,
      messageId,
      text: lines.join('\n'),
      parseMode: 'HTML',
      replyMarkup: { inline_keyboard: [[{ text: '🎁 Claim Daily Reward', callback_data: 'rew:claim' }]] },
    }).catch(() => {});
    return { handled: true, reason: 'rew_board_cb' };
  }

  if (data.startsWith('ach:board:') && chatId && messageId) {
    const targetChat = data.split(':')[2] || chatIdStr;
    const rows = await db
      .select({
        firstName: sql<string>`MAX(${userAchievements.firstName})`,
        badgeCount: sql<number>`COUNT(*)::int`,
      })
      .from(userAchievements)
      .where(eq(userAchievements.telegramChatId, targetChat))
      .groupBy(userAchievements.telegramUserId)
      .orderBy(desc(sql`COUNT(*)`))
      .limit(15);
    const lines = [goldHeader('🏆 ACHIEVEMENT LEADERBOARD'), ''];
    if (rows.length === 0) lines.push('<i>No badges unlocked in this group yet.</i>');
    rows.forEach((r, idx) => {
      const medal = idx === 0 ? '🥇' : idx === 1 ? '🥈' : idx === 2 ? '🥉' : `${idx + 1}.`;
      lines.push(`${medal} <b>${escapeHtml(r.firstName)}</b> — ${r.badgeCount}/${MILESTONE_BADGES.length} badges`);
    });
    await answerTelegramCallbackQuery(callback.id);
    await editTelegramMessageText({ chatId, messageId, text: lines.join('\n'), parseMode: 'HTML' }).catch(() => {});
    return { handled: true, reason: 'ach_board_cb' };
  }

  if (data.startsWith('ach:group:') && chatId && messageId) {
    const targetChat = data.split(':')[2] || chatIdStr;
    const unlocked = await db
      .select()
      .from(userAchievements)
      .where(eq(userAchievements.telegramChatId, targetChat))
      .orderBy(desc(userAchievements.unlockedAt))
      .limit(15);
    const lines = [goldHeader('🏅 GROUP ACHIEVEMENTS'), ''];
    if (unlocked.length === 0) lines.push('<i>No group badges unlocked yet.</i>');
    for (const u of unlocked) {
      lines.push(`${u.badgeIcon} <b>${escapeHtml(u.badgeTitle)}</b> — ${escapeHtml(u.firstName)}`);
    }
    await answerTelegramCallbackQuery(callback.id);
    await editTelegramMessageText({ chatId, messageId, text: lines.join('\n'), parseMode: 'HTML' }).catch(() => {});
    return { handled: true, reason: 'ach_group_cb' };
  }

  await answerTelegramCallbackQuery(callback.id);
  return { handled: true, reason: 'community_cb_noop' };
}
