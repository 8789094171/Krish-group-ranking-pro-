/**
 * KRISH GROUP RANKING PRO — Real Section 3 Commands & Unified Profile System
 * Implements all missing Section 3 commands backed by PostgreSQL & Telegram Bot API:
 *   /rankinfo, /bio, /setbio, /mygroups, /groupid, /online,
 *   /coin, /8ball, /replyinfo, /autoreply, /autoapprove, /automod
 * Plus real PostgreSQL-backed Profile Panel & Group Ranking Summary cards.
 */

import crypto from 'crypto';
import { and, desc, eq, gte, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  activityEvents,
  dailyScores,
  groupKeywords,
  groupMembers,
  groups,
  groupUserStats,
  moderationLogs,
  rankingSnapshots,
  scoreRules,
  systemSettings,
  telegramUsers,
  tgUserProfiles,
} from '../db/schema.ts';
import { getTelegramActorContext, isAuthorizedTelegramAdmin } from './broadcast.ts';
import type { BroadcastCommandMessage as TelegramMessage, TelegramCallbackQuery } from './broadcast-commands.ts';
import { getPeriodKeysUtc } from './bot-leaderboard.ts';
import {
  buildUnicodeProgressBar,
  escapeReplyHtml,
  formatKawaiiCard,
  formatKawaiiErrorCard,
  formatKawaiiProfilePanel,
  formatKawaiiSuccessCard,
  sanitizeTelegramErrorReason,
} from './bot-reply-formatter.ts';
import { ensureTgUserProfile } from './bot-ultimate-economy.ts';
import { isBotOwner } from './group-removal-system.ts';
import {
  evaluateMessageLinkPolicy,
  getGroupProtectionConfig,
  updateGroupProtectionConfig,
} from './advanced-protection-system.ts';
import { getCachedGroupKeywords, logModerationAction } from './message-retention.ts';
import {
  computeGroupXpAndLevel,
  getOrCreateGroupSettings,
  getTrophyTier,
  updateGroupSettings,
} from './platform.ts';
import {
  answerTelegramCallbackQuery,
  editTelegramMessageText,
  getVerifiedBotInfo,
  hashTelegramActorId,
  isTelegramChatAdministrator,
  sendTelegramMessage,
} from './telegram.ts';

export const KAWAII_UPGRADE_COMMAND_NAMES = new Set<string>([
  'rankinfo',
  'bio',
  'setbio',
  'mygroups',
  'groupid',
  'online',
  'coin',
  '8ball',
  'replyinfo',
  'autoreply',
  'autoapprove',
  'automod',
  'time',
]);

function autoApproveSettingKey(chatId: string | number): string {
  return `autoapprove_cfg:${String(chatId).trim()}`;
}

export async function isGroupAutoApproveEnabled(chatId: string | number): Promise<boolean> {
  try {
    const [row] = await db
      .select()
      .from(systemSettings)
      .where(eq(systemSettings.settingKey, autoApproveSettingKey(chatId)))
      .limit(1);
    const val = row?.settingValue as { enabled?: boolean } | null;
    return Boolean(val?.enabled);
  } catch {
    return false;
  }
}

export async function setGroupAutoApproveSetting(params: {
  chatId: string | number;
  enabled: boolean;
  updatedBy: string;
}): Promise<void> {
  const key = autoApproveSettingKey(params.chatId);
  const value = {
    enabled: params.enabled,
    chatId: String(params.chatId),
    updatedBy: params.updatedBy,
    updatedAt: new Date().toISOString(),
  };
  await db
    .insert(systemSettings)
    .values({
      settingKey: key,
      settingValue: value,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: systemSettings.settingKey,
      set: {
        settingValue: value,
        updatedAt: new Date(),
      },
    });
}

async function verifyAdminPermission(params: {
  chatId: number | string;
  userId?: number;
  username?: string;
  senderChatId?: number | string;
}): Promise<{ allowed: boolean; actorLabel: string; uid: string | null }> {
  const label = params.username ? `@${params.username}` : String(params.userId || 'admin');
  if (!params.userId) {
    return { allowed: false, actorLabel: label, uid: null };
  }
  if (
    params.userId === 1087968824 &&
    params.senderChatId !== undefined &&
    String(params.senderChatId) === String(params.chatId)
  ) {
    return { allowed: true, actorLabel: 'Anonymous Admin', uid: null };
  }
  const actor = await getTelegramActorContext(params.userId, params.username);
  if (actor.isAdmin || (await isBotOwner(params.userId, params.username))) {
    return { allowed: true, actorLabel: label, uid: actor.profileUid };
  }
  const tgCheck = await isTelegramChatAdministrator(params.chatId, params.userId);
  return {
    allowed: Boolean(tgCheck.isAdmin),
    actorLabel: label,
    uid: actor.profileUid,
  };
}

/**
 * Shared real user profile card builder used by /profile, /myprofile, and interactive buttons.
 * Uses strictly verified PostgreSQL records (zero fabricated stats or timestamps).
 */
export async function buildRealKawaiiProfileCard(params: {
  targetUser: {
    id: number;
    first_name?: string;
    last_name?: string;
    username?: string;
  };
  chatId?: number | string;
  isGroup?: boolean;
}): Promise<string> {
  const uid = String(params.targetUser.id);
  const [tgUserRow, tgProfileRow, actorCtx, memberRows, userStatRows] = await Promise.all([
    db.select().from(telegramUsers).where(eq(telegramUsers.telegramUserId, uid)).limit(1),
    db.select().from(tgUserProfiles).where(eq(tgUserProfiles.telegramUserId, uid)).limit(1),
    getTelegramActorContext(params.targetUser.id, params.targetUser.username),
    db
      .select({
        groupId: groupMembers.groupId,
        messageCount: groupMembers.messageCount,
        lastSeenAt: groupMembers.lastSeenAt,
        createdAt: groupMembers.createdAt,
        groupTitle: groups.title,
        groupRank: groups.allTimeRank,
      })
      .from(groupMembers)
      .leftJoin(groups, eq(groupMembers.groupId, groups.id))
      .where(eq(groupMembers.telegramUserId, uid))
      .orderBy(desc(groupMembers.messageCount))
      .limit(10),
    db
      .select({
        totalMessages: sql<number>`coalesce(sum(${groupUserStats.messagesCount}), 0)::int`,
        rankingPoints: sql<number>`coalesce(sum(${groupUserStats.rankingPoints}), 0)::int`,
        gamesPlayed: sql<number>`coalesce(sum(${groupUserStats.gamesPlayed}), 0)::int`,
      })
      .from(groupUserStats)
      .where(eq(groupUserStats.telegramUserId, uid)),
  ]);

  const tgUser = tgUserRow[0];
  const prof = tgProfileRow[0];

  const firstName = params.targetUser.first_name || tgUser?.firstName || prof?.firstName || 'Member';
  const lastName = params.targetUser.last_name || tgUser?.lastName || prof?.lastName || '';
  const fullName = [firstName, lastName].filter(Boolean).join(' ').trim();
  const username = params.targetUser.username || tgUser?.username || prof?.username || null;

  const xp = prof?.xp ?? 0;
  const level = prof?.level ?? 1;
  const coins = prof?.coins ?? 0;
  const streakDays = prof?.streakDays ?? 0;
  const memberMessages = memberRows.reduce((sum, r) => sum + (r.messageCount || 0), 0);
  const statMessages = userStatRows[0]?.totalMessages ?? 0;
  const totalMessages = Math.max(memberMessages, statMessages);
  const totalRankingPts = userStatRows[0]?.rankingPoints ?? 0;
  const totalGamesPlayed = userStatRows[0]?.gamesPlayed ?? 0;

  let currentGroupStats = '';
  let rankLabel = prof?.isVip ? prof.vipTier || 'VIP Member' : 'Member';
  let historyLines: string[] = [];

  if (params.isGroup && params.chatId !== undefined) {
    const [grp] = await db
      .select()
      .from(groups)
      .where(eq(groups.telegramChatId, String(params.chatId)))
      .limit(1);

    if (grp) {
      rankLabel = grp.allTimeRank ? `Group #${grp.allTimeRank} · Level ${level}` : `Level ${level}`;
      const actorHash = hashTelegramActorId(params.targetUser.id);
      const [hereAct, recentSnaps] = await Promise.all([
        db
          .select({
            accepted: sql<number>`count(*) filter (where ${activityEvents.isAccepted} = true and ${activityEvents.eventType} = 'message')::int`,
            pts: sql<string>`coalesce(sum(case when ${activityEvents.isAccepted} = true then ${activityEvents.pointsAwarded} else 0 end), 0)::text`,
          })
          .from(activityEvents)
          .where(and(eq(activityEvents.groupId, grp.id), eq(activityEvents.actorHash, actorHash))),
        db
          .select()
          .from(rankingSnapshots)
          .where(eq(rankingSnapshots.groupId, grp.id))
          .orderBy(desc(rankingSnapshots.capturedAt))
          .limit(3),
      ]);

      currentGroupStats = `${escapeReplyHtml(grp.title)}: ${hereAct[0]?.accepted ?? 0} verified msgs (${Number(hereAct[0]?.pts ?? 0).toFixed(1)} pts)`;
      if (recentSnaps.length > 0) {
        historyLines = recentSnaps.map(
          (s) =>
            `${s.periodType.toUpperCase()} Snapshot Rank #${s.rank} (${Number(s.totalScore).toFixed(1)} pts · ${new Date(s.capturedAt).toISOString().slice(0, 10)})`
        );
      }
    }
  } else if (actorCtx.isAdmin) {
    rankLabel = 'Bot Administrator';
  }

  const joinedDate = prof?.createdAt
    ? new Date(prof.createdAt).toISOString().slice(0, 10)
    : memberRows[0]?.createdAt
      ? new Date(memberRows[0].createdAt).toISOString().slice(0, 10)
      : tgUser?.lastInteractionAt
        ? new Date(tgUser.lastInteractionAt).toISOString().slice(0, 10)
        : null;

  const extraLines: Array<string | false> = [
    `Coins: <b>${coins.toLocaleString()}</b> · Streak: <b>${streakDays}d</b>`,
    `Active Groups Tracked: <b>${memberRows.length}</b>`,
    currentGroupStats ? `This Group: ${currentGroupStats}` : false,
    actorCtx.profile
      ? `Web Account: <b>Linked (${escapeReplyHtml(actorCtx.profile.role.toUpperCase())})</b>`
      : 'Web Account: <i>Not linked</i>',
  ];

  const expandableLines: string[] = [
    `Ranking Points: <b>${totalRankingPts.toLocaleString()}</b> · Games Played: <b>${totalGamesPlayed.toLocaleString()}</b>`,
    ...(memberRows.length > 0
      ? memberRows
          .slice(0, 4)
          .map(
            (m) =>
              `${escapeReplyHtml(m.groupTitle || `Group #${m.groupId}`)}: <b>${m.messageCount} msgs</b>${m.groupRank ? ` (Rank #${m.groupRank})` : ''}`
          )
      : ['No group message records logged yet.']),
    ...historyLines,
  ];

  return formatKawaiiProfilePanel({
    heading: 'WELCOME TO YOUR GROUP PANEL',
    name: fullName,
    userId: uid,
    username,
    rank: rankLabel,
    level,
    xp: xp.toLocaleString(),
    messageCount: totalMessages.toLocaleString(),
    bio: prof?.bio || null,
    joinedDate,
    footerNote: 'Your group journey starts here!',
    extraLines,
    expandableLines,
  });
}

export async function buildRealGroupRankingSummaryCard(chatId?: number | string): Promise<string> {
  if (chatId !== undefined) {
    const [grp] = await db
      .select()
      .from(groups)
      .where(eq(groups.telegramChatId, String(chatId)))
      .limit(1);
    if (grp) {
      const periods = getPeriodKeysUtc(new Date());
      const [dRow] = await db
        .select()
        .from(dailyScores)
        .where(and(eq(dailyScores.groupId, grp.id), eq(dailyScores.scoreDate, periods.scoreDate)))
        .limit(1);
      const xpInfo = computeGroupXpAndLevel({
        allTimeScore: Number(grp.allTimeScore),
        totalVerifiedEvents: grp.totalVerifiedEvents,
        totalVerifiedJoins: grp.totalVerifiedJoins,
        memberCount: grp.memberCount,
      });
      return formatKawaiiCard({
        theme: 'ranking',
        title: `${grp.title} — Live Group Ranking`,
        statusBadge: grp.allTimeRank ? `#${grp.allTimeRank}` : 'ACTIVE',
        lines: [
          `Global All-Time Rank: <b>${grp.allTimeRank ? `#${grp.allTimeRank}` : 'Unranked'}</b> (${Number(grp.allTimeScore).toFixed(2)} pts)`,
          `Daily Rank (${periods.scoreDate}): <b>${dRow?.rank ? `#${dRow.rank}` : '—'}</b> (${Number(dRow?.totalScore ?? 0).toFixed(2)} pts)`,
          `Level: <b>Lv.${xpInfo.level}</b> (${xpInfo.xp.toLocaleString()} XP) · ${buildUnicodeProgressBar(xpInfo.levelProgressPct, 10)}`,
          `Members: <b>${grp.memberCount.toLocaleString()}</b> · Verified Events: <b>${grp.totalVerifiedEvents.toLocaleString()}</b>`,
        ],
        nextAction: 'Run /leaderboard or /top to inspect top ranked communities.',
      });
    }
  }

  const topGroups = await db
    .select()
    .from(groups)
    .where(eq(groups.isActive, true))
    .orderBy(desc(groups.allTimeScore))
    .limit(5);

  return formatKawaiiCard({
    theme: 'ranking',
    title: 'Top Verified Telegram Communities',
    statusBadge: `TOP ${topGroups.length}`,
    lines:
      topGroups.length > 0
        ? topGroups.map(
            (g, i) =>
              `#${i + 1} <b>${escapeReplyHtml(g.title)}</b> — <code>${Number(g.allTimeScore).toFixed(1)} pts</code> (${g.memberCount.toLocaleString()} members)`
          )
        : ['No active ranked groups recorded yet. Add the bot to a group to start!'],
    nextAction: 'Run /leaderboard for full Top 10/20/50/100 pagination.',
  });
}

async function buildAutomodPanelPayload(group: typeof groups.$inferSelect) {
  const [settings, autoApprove] = await Promise.all([
    getOrCreateGroupSettings(group.id),
    isGroupAutoApproveEnabled(group.telegramChatId),
  ]);
  const locks = (settings.locks || {}) as Record<string, boolean>;
  const antiBot = Boolean(locks.bots);
  const antiForward = Boolean(locks.forwards);

  const text = formatKawaiiCard({
    theme: 'moderation',
    title: `Auto-Moderation — ${group.title}`,
    statusBadge: 'PROTECTION',
    lines: [
      `Anti-Spam Shield: <b>${settings.antiSpamEnabled ? 'ON 🟢' : 'OFF 🔴'}</b>`,
      `Anti-Flood Guard: <b>${settings.antiFloodEnabled ? `ON 🟢 (${settings.floodMaxMessages}/${settings.floodWindowSeconds}s)` : 'OFF 🔴'}</b>`,
      `Anti-Link Filter: <b>${settings.antiLinkEnabled ? 'ON 🟢' : 'OFF 🔴'}</b>`,
      `Bot-Join Blocker: <b>${antiBot ? 'ON 🟢' : 'OFF 🔴'}</b>`,
      `Forward Filter: <b>${antiForward ? 'ON 🟢' : 'OFF 🔴'}</b>`,
      `Auto-Approve Join Requests: <b>${autoApprove ? 'ON 🟢' : 'OFF 🔴'}</b>`,
      `Moderation Logging: <b>${settings.moderationLogEnabled ? 'ON 🟢' : 'OFF 🔴'}</b>`,
    ],
    footer: 'Admin-only live controls synced directly to group protection rules',
  });

  const replyMarkup = {
    inline_keyboard: [
      [
        {
          text: `Anti-Spam: ${settings.antiSpamEnabled ? 'ON' : 'OFF'}`,
          callback_data: `kmod:${group.id}:antispam`,
        },
        {
          text: `Anti-Flood: ${settings.antiFloodEnabled ? 'ON' : 'OFF'}`,
          callback_data: `kmod:${group.id}:antiflood`,
        },
      ],
      [
        {
          text: `Anti-Link: ${settings.antiLinkEnabled ? 'ON' : 'OFF'}`,
          callback_data: `kmod:${group.id}:antilink`,
        },
        {
          text: `Auto-Approve: ${autoApprove ? 'ON' : 'OFF'}`,
          callback_data: `kmod:${group.id}:autoapprove`,
        },
      ],
      [
        {
          text: `Block Bots: ${antiBot ? 'ON' : 'OFF'}`,
          callback_data: `kmod:${group.id}:antibot`,
        },
        {
          text: `No Forwards: ${antiForward ? 'ON' : 'OFF'}`,
          callback_data: `kmod:${group.id}:antiforward`,
        },
      ],
      [
        { text: '✧ Refresh', callback_data: `kmod:${group.id}:refresh` },
        { text: 'Close', callback_data: 'kui:close' },
      ],
    ],
  };

  return { text, replyMarkup };
}

export async function handleAutomodCallbackQuery(
  callback: TelegramCallbackQuery
): Promise<{ handled: boolean; reason: string }> {
  const data = callback.data || '';
  if (!data.startsWith('kmod:')) {
    return { handled: false, reason: 'not_kmod_callback' };
  }

  const parts = data.split(':');
  const groupId = Number(parts[1]);
  const action = parts[2] || 'refresh';
  const chatId = callback.message?.chat.id;
  const messageId = callback.message?.message_id;

  if (!chatId || !messageId || !Number.isInteger(groupId) || groupId <= 0) {
    await answerTelegramCallbackQuery(callback.id, 'Invalid auto-moderation button.', true);
    return { handled: true, reason: 'kmod_invalid' };
  }

  const perm = await verifyAdminPermission({
    chatId,
    userId: callback.from.id,
    username: callback.from.username,
  });
  if (!perm.allowed) {
    await answerTelegramCallbackQuery(
      callback.id,
      'Group Administrator permission required for Auto-Moderation.',
      true
    );
    return { handled: true, reason: 'kmod_permission_denied' };
  }

  const [group] = await db.select().from(groups).where(eq(groups.id, groupId)).limit(1);
  if (!group) {
    await answerTelegramCallbackQuery(callback.id, 'Group record not found.', true);
    return { handled: true, reason: 'kmod_group_missing' };
  }

  if (String(group.telegramChatId) !== String(chatId)) {
    const platAdmin = await isAuthorizedTelegramAdmin(callback.from.id, callback.from.username);
    if (!platAdmin.authorized) {
      await answerTelegramCallbackQuery(
        callback.id,
        'You can only toggle Auto-Moderation inside its matching group.',
        true
      );
      return { handled: true, reason: 'kmod_cross_chat_denied' };
    }
  }

  const current = await getOrCreateGroupSettings(group.id);
  const currentLocks = { ...(current.locks || {}) } as Record<string, boolean>;

  if (action === 'antispam') {
    await updateGroupSettings(group.id, { antiSpamEnabled: !current.antiSpamEnabled }, perm.uid);
  } else if (action === 'antiflood') {
    await updateGroupSettings(group.id, { antiFloodEnabled: !current.antiFloodEnabled }, perm.uid);
  } else if (action === 'antilink') {
    await updateGroupSettings(group.id, { antiLinkEnabled: !current.antiLinkEnabled }, perm.uid);
  } else if (action === 'antibot') {
    await updateGroupSettings(
      group.id,
      { locks: { ...currentLocks, bots: !currentLocks.bots } },
      perm.uid
    );
  } else if (action === 'antiforward') {
    await updateGroupSettings(
      group.id,
      { locks: { ...currentLocks, forwards: !currentLocks.forwards } },
      perm.uid
    );
  } else if (action === 'autoapprove') {
    const cur = await isGroupAutoApproveEnabled(group.telegramChatId);
    await setGroupAutoApproveSetting({
      chatId: group.telegramChatId,
      enabled: !cur,
      updatedBy: perm.actorLabel,
    });
  }

  const panel = await buildAutomodPanelPayload(group);
  await editTelegramMessageText({
    chatId,
    messageId,
    parseMode: 'HTML',
    text: panel.text,
    replyMarkup: panel.replyMarkup,
  });

  await answerTelegramCallbackQuery(
    callback.id,
    action === 'refresh' ? 'Auto-Moderation status refreshed.' : `Updated ${action} rule.`
  );
  return { handled: true, reason: `kmod_${action}` };
}

export async function handleKawaiiUpgradeCommand(params: {
  updateId: number;
  command: string;
  rawArgsText: string;
  args: string[];
  message: TelegramMessage;
  ensureGroupRegistered: (chatId: string) => Promise<typeof groups.$inferSelect | null>;
}): Promise<{ handled: boolean; failed?: boolean; reason: string; command: string; replyMessageId?: number }> {
  const cmd = params.command.toLowerCase();
  if (!KAWAII_UPGRADE_COMMAND_NAMES.has(cmd)) {
    return { handled: false, command: cmd, reason: 'not_kawaii_upgrade_command' };
  }

  const chat = params.message.chat;
  const chatId = String(chat.id);
  const isGroup = chat.type === 'group' || chat.type === 'supergroup';
  const replyToMessageId = isGroup ? params.message.message_id : undefined;
  const from = params.message.from;

  const sendCard = async (text: string, replyMarkup?: Record<string, unknown>) => {
    const res = await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      replyToMessageId,
      text,
      replyMarkup,
    });
    return {
      handled: res.ok,
      failed: !res.ok && !res.chatInaccessible,
      command: cmd,
      replyMessageId: res.ok ? res.messageId : undefined,
      reason: res.ok ? `kawaii_${cmd}_ok` : `kawaii_${cmd}_send_failed`,
    };
  };

  try {
    switch (cmd) {
      case 'rankinfo': {
        const rules = await db.select().from(scoreRules).where(eq(scoreRules.isActive, true));
        const ruleLines =
          rules.length > 0
            ? rules
                .slice(0, 8)
                .map(
                  (r) =>
                    `<b>${escapeReplyHtml(r.label || r.ruleKey)}</b>: +${Number(r.value)} ${escapeReplyHtml(r.unit)}`
                )
            : [
                'Verified messages, member joins &amp; active participation build score points.',
              ];

        const [grp] = isGroup
          ? await db
              .select()
              .from(groups)
              .where(eq(groups.telegramChatId, chatId))
              .limit(1)
          : [];
        const prof = from?.id
          ? (
              await db
                .select()
                .from(tgUserProfiles)
                .where(eq(tgUserProfiles.telegramUserId, String(from.id)))
                .limit(1)
            )[0]
          : undefined;

        const level = prof?.level ?? 1;
        const xp = prof?.xp ?? 0;
        const nextLevelXp = level * 250;
        const pct = Math.min(100, Math.round(((xp % 250) / 250) * 100));
        const tierLabel = grp?.allTimeRank ? getTrophyTier(grp.allTimeRank) || 'contender' : 'active';

        return await sendCard(
          formatKawaiiCard({
            theme: 'ranking',
            title: 'Ranking Mechanics & Progression Guide',
            statusBadge: `TIER: ${String(tierLabel).toUpperCase()}`,
            lines: [
              `Your Profile Level: <b>Lv.${level}</b> (${xp.toLocaleString()} XP) · Next Goal: ${nextLevelXp} XP`,
              `XP Progress: <code>${buildUnicodeProgressBar(pct, 10)}</code>`,
              grp
                ? `Current Group Rank: <b>${grp.allTimeRank ? `#${grp.allTimeRank}` : 'Unranked'}</b> (${Number(grp.allTimeScore).toFixed(2)} pts)`
                : 'Tip: Run inside a group or use <code>/leaderboard</code> to check group ranks.',
              'Trophy Tiers: #1 Champion · Top 3 Gold · Top 10 Silver · Top 20 Bronze',
            ],
            expandableTitle: 'ACTIVE SCORING WEIGHTS',
            expandableDetails: ruleLines,
            nextAction: 'Use /rank, /myrank, or /leaderboard to view live standings.',
          })
        );
      }

      case 'bio': {
        let targetId = from?.id ? String(from.id) : '';
        let targetName = from?.first_name || 'Member';
        let targetUsername = from?.username || null;

        if (params.message.reply_to_message?.from?.id) {
          const rf = params.message.reply_to_message.from;
          targetId = String(rf.id);
          targetName = rf.first_name || 'Member';
          targetUsername = rf.username || null;
        } else if (params.rawArgsText.trim()) {
          const clean = params.rawArgsText.trim().replace(/^@/, '');
          if (/^\d{5,20}$/.test(clean)) {
            targetId = clean;
          } else {
            const [uRow] = await db
              .select()
              .from(telegramUsers)
              .where(sql`lower(${telegramUsers.username}) = lower(${clean})`)
              .limit(1);
            if (!uRow) {
              return await sendCard(
                formatKawaiiErrorCard({
                  commandName: cmd,
                  reason: `No recorded member found for "${params.rawArgsText.trim()}".`,
                  solution: 'Reply to the user or use /bio with a tracked @username or User ID.',
                  permission: 'Public (All Members)',
                })
              );
            }
            targetId = uRow.telegramUserId;
            targetName = uRow.firstName || clean;
            targetUsername = uRow.username || null;
          }
        }

        const [prof] = await db
          .select()
          .from(tgUserProfiles)
          .where(eq(tgUserProfiles.telegramUserId, targetId))
          .limit(1);

        return await sendCard(
          formatKawaiiCard({
            theme: 'group',
            title: `${targetName}'s Profile Bio`,
            statusBadge: targetUsername ? `@${targetUsername}` : targetId,
            lines: [
              `User ID: <code>${escapeReplyHtml(targetId)}</code>`,
              `Bio: ${prof?.bio ? `<i>"${escapeReplyHtml(prof.bio)}"</i>` : '<i>No custom bio set yet.</i>'}`,
            ],
            nextAction:
              from && String(from.id) === targetId
                ? 'Update yours anytime with /setbio <your text>.'
                : undefined,
          })
        );
      }

      case 'setbio': {
        if (!from?.id) {
          return await sendCard(
            formatKawaiiErrorCard({
              commandName: cmd,
              reason: 'Could not identify your Telegram account.',
              solution: 'Send the command from a regular user account.',
            })
          );
        }
        const raw = params.rawArgsText.trim();
        if (!raw) {
          return await sendCard(
            formatKawaiiErrorCard({
              commandName: cmd,
              reason: 'No bio text was provided.',
              solution: 'Use /setbio <your text (max 200 chars)> or /setbio clear to remove it.',
              permission: 'Public (All Members)',
            })
          );
        }
        await ensureTgUserProfile(from);
        const clearRequested = /^(clear|none|reset|delete|off)$/i.test(raw);
        const cleanBio = clearRequested ? null : raw.replace(/\s+/g, ' ').trim().slice(0, 200);
        await db
          .update(tgUserProfiles)
          .set({ bio: cleanBio, updatedAt: new Date() })
          .where(eq(tgUserProfiles.telegramUserId, String(from.id)));

        return await sendCard(
          formatKawaiiSuccessCard({
            title: cleanBio ? 'Profile Bio Updated' : 'Profile Bio Cleared',
            action: 'SETBIO',
            details: [
              `Member: <b>${escapeReplyHtml(from.first_name || 'Member')}</b> (<code>${from.id}</code>)`,
              cleanBio ? `Saved Bio: <i>"${escapeReplyHtml(cleanBio)}"</i>` : 'Bio removed from profile.',
            ],
            nextAction: 'Run /profile or /bio to preview your card.',
          })
        );
      }

      case 'mygroups': {
        if (!from?.id) {
          return await sendCard(
            formatKawaiiErrorCard({
              commandName: cmd,
              reason: 'Missing Telegram sender details.',
              solution: 'Send /mygroups from your user account.',
            })
          );
        }
        const uid = String(from.id);
        const [memberGroups, actorCtx] = await Promise.all([
          db
            .select({
              groupId: groupMembers.groupId,
              messageCount: groupMembers.messageCount,
              lastSeenAt: groupMembers.lastSeenAt,
              title: groups.title,
              username: groups.username,
              rank: groups.allTimeRank,
              telegramChatId: groups.telegramChatId,
            })
            .from(groupMembers)
            .innerJoin(groups, eq(groupMembers.groupId, groups.id))
            .where(and(eq(groupMembers.telegramUserId, uid), eq(groups.isActive, true)))
            .orderBy(desc(groupMembers.messageCount))
            .limit(12),
          getTelegramActorContext(from.id, from.username),
        ]);

        const ownedGroups = actorCtx.profile
          ? await db
              .select({
                id: groups.id,
                title: groups.title,
                rank: groups.allTimeRank,
                memberCount: groups.memberCount,
              })
              .from(groups)
              .where(and(eq(groups.registeredByUid, actorCtx.profile.uid), eq(groups.isActive, true)))
              .limit(10)
          : [];

        const lines: string[] = [];
        if (memberGroups.length > 0) {
          for (const g of memberGroups) {
            lines.push(
              `<b>${escapeReplyHtml(g.title)}</b> — ${g.messageCount} msgs · Rank: <b>${g.rank ? `#${g.rank}` : 'Unranked'}</b>`
            );
          }
        } else {
          lines.push('No tracked group activity recorded yet for your Telegram account.');
        }

        const expand =
          ownedGroups.length > 0
            ? ownedGroups.map(
                (og) =>
                  `Owned: <b>${escapeReplyHtml(og.title)}</b> (${og.memberCount} members · ${og.rank ? `#${og.rank}` : 'Unranked'})`
              )
            : [];

        return await sendCard(
          formatKawaiiCard({
            theme: 'group',
            title: `${from.first_name || 'Your'} Tracked Groups`,
            statusBadge: `${memberGroups.length} GROUPS`,
            lines,
            expandableTitle: expand.length > 0 ? 'WEB-LINKED OWNED GROUPS' : undefined,
            expandableDetails: expand,
            nextAction: 'Stay active in connected groups to climb /leaderboard and /myrank!',
          })
        );
      }

      case 'groupid': {
        const [grp] = isGroup
          ? await db.select().from(groups).where(eq(groups.telegramChatId, chatId)).limit(1)
          : [];
        return await sendCard(
          formatKawaiiCard({
            theme: 'group',
            title: isGroup ? chat.title || 'Current Group Identity' : 'Private Chat Identity',
            statusBadge: chat.type.toUpperCase(),
            lines: [
              `Telegram Chat ID: <code>${escapeReplyHtml(chatId)}</code>`,
              `Chat Type: <b>${escapeReplyHtml(chat.type)}</b>`,
              chat.username ? `Username: @${escapeReplyHtml(chat.username)}` : 'Visibility: <i>Private / Invite-Link</i>',
              grp
                ? `Registry Status: <b>Verified Group (#${grp.id}${grp.allTimeRank ? ` · Rank #${grp.allTimeRank}` : ''})</b>`
                : 'Registry Status: <i>Not yet tracked in DB</i>',
            ],
          })
        );
      }

      case 'online': {
        if (!isGroup) {
          return await sendCard(
            formatKawaiiErrorCard({
              commandName: cmd,
              reason: 'This command checks group activity inside a Telegram group.',
              solution: 'Run /online inside any group where the bot is active.',
            })
          );
        }
        const grp = await params.ensureGroupRegistered(chatId);
        if (!grp) {
          return await sendCard(
            formatKawaiiErrorCard({
              commandName: cmd,
              reason: 'Unable to verify this group right now.',
              solution: 'Ensure the bot has permission to read messages in this group.',
            })
          );
        }

        const now = Date.now();
        const cut15m = new Date(now - 15 * 60_000);
        const cut1h = new Date(now - 60 * 60_000);
        const cut24h = new Date(now - 24 * 60 * 60_000);

        const [counts, recentList] = await Promise.all([
          db
            .select({
              m15: sql<number>`count(*) filter (where ${groupMembers.lastSeenAt} >= ${cut15m})::int`,
              h1: sql<number>`count(*) filter (where ${groupMembers.lastSeenAt} >= ${cut1h})::int`,
              h24: sql<number>`count(*) filter (where ${groupMembers.lastSeenAt} >= ${cut24h})::int`,
            })
            .from(groupMembers)
            .where(eq(groupMembers.groupId, grp.id)),
          db
            .select()
            .from(groupMembers)
            .where(and(eq(groupMembers.groupId, grp.id), gte(groupMembers.lastSeenAt, cut24h)))
            .orderBy(desc(groupMembers.lastSeenAt))
            .limit(8),
        ]);

        const lines = [
          `Active in last 15 min: <b>${counts[0]?.m15 ?? 0}</b>`,
          `Active in last 1 hour: <b>${counts[0]?.h1 ?? 0}</b>`,
          `Active in last 24 hours: <b>${counts[0]?.h24 ?? 0}</b>`,
          `Total Group Members: <b>${grp.memberCount.toLocaleString()}</b>`,
        ];

        const recentLines = recentList.map((m) => {
          const minsAgo = Math.max(0, Math.round((now - new Date(m.lastSeenAt).getTime()) / 60_000));
          const name = [m.firstName, m.lastName].filter(Boolean).join(' ') || (m.username ? `@${m.username}` : m.telegramUserId);
          return `<b>${escapeReplyHtml(name)}</b> — ${minsAgo === 0 ? 'just now' : `${minsAgo}m ago`} (${m.messageCount} msgs)`;
        });

        return await sendCard(
          formatKawaiiCard({
            theme: 'group',
            title: `${grp.title} — Recently Active Members`,
            statusBadge: `${counts[0]?.m15 ?? 0} RECENT`,
            lines,
            expandableTitle: recentLines.length > 0 ? 'RECENTLY SEEN MEMBERS (24H)' : undefined,
            expandableDetails: recentLines,
            footer: 'Based on verified real messages (Telegram Bot API does not expose hidden idle status)',
          })
        );
      }

      case 'coin': {
        const result = crypto.randomInt(0, 2) === 0 ? 'HEADS 🪙' : 'TAILS ✨';
        const caller = from?.first_name ? escapeReplyHtml(from.first_name) : 'Member';
        return await sendCard(
          formatKawaiiCard({
            theme: 'games',
            title: 'Cryptographic Coin Flip',
            statusBadge: result.split(' ')[0],
            lines: [
              `Flipped by: <b>${caller}</b>`,
              `Result: <b>${result}</b>`,
            ],
            footer: 'Fair 50/50 draw powered by crypto.randomInt',
          })
        );
      }

      case '8ball': {
        const question = params.rawArgsText.trim();
        if (!question) {
          return await sendCard(
            formatKawaiiErrorCard({
              commandName: cmd,
              reason: 'Please include a question for the Mystic 8-Ball.',
              solution: 'Example: /8ball Will our group hit Top 10 this week?',
              permission: 'Public (All Members)',
            })
          );
        }
        const answers = [
          'It is certain ✧',
          'Without a doubt ♡',
          'Yes — definitely ୨୧',
          'Signs point to yes ✨',
          'Ask again later 🌙',
          'Concentrate and ask again 🔮',
          'My sources say no ✧',
          'Very doubtful ❄️',
        ];
        const pick = answers[crypto.randomInt(0, answers.length)];
        return await sendCard(
          formatKawaiiCard({
            theme: 'games',
            title: 'Mystic 8-Ball Oracle',
            statusBadge: 'ORACLE',
            lines: [
              `Question: <i>${escapeReplyHtml(question.slice(0, 180))}</i>`,
              `Answer: <b>${pick}</b>`,
            ],
          })
        );
      }

      case 'replyinfo': {
        const rep = params.message.reply_to_message;
        if (!rep) {
          return await sendCard(
            formatKawaiiErrorCard({
              commandName: cmd,
              reason: 'You did not reply to any message.',
              solution: 'Reply to any message inside a chat with /replyinfo to inspect its verified metadata.',
              permission: 'Public (All Members)',
            })
          );
        }
        const sender = rep.from;
        const senderName = [sender?.first_name, sender?.last_name].filter(Boolean).join(' ') || 'Unknown';
        const preview = (rep.text || rep.caption || '').trim().slice(0, 180);
        return await sendCard(
          formatKawaiiCard({
            theme: 'utility',
            title: 'Replied Message Inspector',
            statusBadge: `MSG #${rep.message_id}`,
            lines: [
              `Message ID: <code>${rep.message_id}</code>`,
              sender ? `Sender: <b>${escapeReplyHtml(senderName)}</b> (<code>${sender.id}</code>)` : 'Sender: <i>Channel / Anonymous</i>',
              sender?.username ? `Username: @${escapeReplyHtml(sender.username)}` : false,
              preview ? `Text Preview: <i>${escapeReplyHtml(preview)}</i>` : 'Type: <i>Media / Non-text attachment</i>',
            ],
          })
        );
      }

      case 'autoreply': {
        if (!isGroup) {
          return await sendCard(
            formatKawaiiErrorCard({
              commandName: cmd,
              reason: 'Auto-reply rules belong to Telegram groups.',
              solution: 'Use /autoreply inside a group where the bot is active.',
              permission: 'Group Admin',
            })
          );
        }
        const grp = await params.ensureGroupRegistered(chatId);
        if (!grp) {
          return await sendCard(
            formatKawaiiErrorCard({
              commandName: cmd,
              reason: 'Group could not be verified yet.',
              solution: 'Send /autoreply again after ensuring the bot is in the group.',
            })
          );
        }

        const sub = (params.args[0] || 'list').toLowerCase();
        if (sub === 'list' || !params.rawArgsText.trim()) {
          const rows = await db
            .select()
            .from(groupKeywords)
            .where(eq(groupKeywords.groupId, grp.id))
            .orderBy(desc(groupKeywords.createdAt))
            .limit(15);

          return await sendCard(
            formatKawaiiCard({
              theme: 'settings',
              title: `${grp.title} — Auto-Reply Rules`,
              statusBadge: `${rows.length} TRIGGERS`,
              lines:
                rows.length > 0
                  ? rows.map(
                      (k) =>
                        `<code>${escapeReplyHtml(k.triggerText)}</code> → ${escapeReplyHtml(k.responseText.slice(0, 70))}`
                    )
                  : ['No auto-reply triggers configured yet for this group.'],
              nextAction: 'Admins: /autoreply add trigger | reply text   OR   /autoreply del trigger',
            })
          );
        }

        const perm = await verifyAdminPermission({
          chatId,
          userId: from?.id,
          username: from?.username,
          senderChatId: params.message.sender_chat?.id,
        });
        if (!perm.allowed) {
          return await sendCard(
            formatKawaiiErrorCard({
              commandName: cmd,
              reason: 'Only Group Administrators can add or delete auto-reply triggers.',
              solution: 'Ask a group admin to run this command.',
              permission: 'Group Admin',
            })
          );
        }

        if (sub === 'add') {
          const rest = params.rawArgsText.replace(/^add\s+/i, '').trim();
          const pipeIdx = rest.indexOf('|');
          const trigger = (pipeIdx >= 0 ? rest.slice(0, pipeIdx) : rest.split(/\s+/)[0] || '')
            .trim()
            .toLowerCase();
          const replyBody = (
            pipeIdx >= 0 ? rest.slice(pipeIdx + 1) : rest.slice(trigger.length)
          ).trim();

          if (!trigger || !replyBody) {
            return await sendCard(
              formatKawaiiErrorCard({
                commandName: cmd,
                reason: 'Invalid auto-reply format.',
                solution: 'Use: /autoreply add trigger word | Auto reply message here',
                permission: 'Group Admin',
              })
            );
          }

          const existing = await db
            .select()
            .from(groupKeywords)
            .where(
              and(
                eq(groupKeywords.groupId, grp.id),
                eq(groupKeywords.kind, 'autoresp'),
                eq(groupKeywords.triggerText, trigger)
              )
            )
            .limit(1);

          if (existing.length > 0) {
            await db
              .update(groupKeywords)
              .set({ responseText: replyBody.slice(0, 1000), updatedAt: new Date() })
              .where(eq(groupKeywords.id, existing[0].id));
          } else {
            await db.insert(groupKeywords).values({
              groupId: grp.id,
              telegramChatId: chatId,
              kind: 'autoresp',
              triggerText: trigger.slice(0, 64),
              responseText: replyBody.slice(0, 1000),
              action: 'reply',
              createdByTelegramId: from?.id ? String(from.id) : null,
            });
          }

          return await sendCard(
            formatKawaiiSuccessCard({
              title: 'Auto-Reply Trigger Saved',
              action: 'AUTOREPLY_ADD',
              details: [
                `Trigger: <code>${escapeReplyHtml(trigger)}</code>`,
                `Response: <i>${escapeReplyHtml(replyBody.slice(0, 140))}</i>`,
              ],
              nextAction: 'Run /autoreply list to view all saved triggers.',
            })
          );
        }

        if (sub === 'del' || sub === 'delete' || sub === 'remove') {
          const target = params.args.slice(1).join(' ').trim().toLowerCase();
          if (!target) {
            return await sendCard(
              formatKawaiiErrorCard({
                commandName: cmd,
                reason: 'Specify the trigger word to delete.',
                solution: 'Example: /autoreply del hello',
                permission: 'Group Admin',
              })
            );
          }
          const deleted = await db
            .delete(groupKeywords)
            .where(and(eq(groupKeywords.groupId, grp.id), eq(groupKeywords.triggerText, target)))
            .returning({ id: groupKeywords.id });

          if (deleted.length === 0) {
            return await sendCard(
              formatKawaiiErrorCard({
                commandName: cmd,
                reason: `Trigger "${target}" was not found in this group.`,
                solution: 'Run /autoreply list to see active triggers.',
                permission: 'Group Admin',
              })
            );
          }
          return await sendCard(
            formatKawaiiSuccessCard({
              title: 'Auto-Reply Trigger Removed',
              action: 'AUTOREPLY_DEL',
              details: [`Removed trigger: <code>${escapeReplyHtml(target)}</code>`],
            })
          );
        }

        return await sendCard(
          formatKawaiiErrorCard({
            commandName: cmd,
            reason: `Unknown subcommand "${sub}".`,
            solution: 'Use /autoreply list, /autoreply add trigger | reply, or /autoreply del trigger.',
            permission: 'Group Admin',
          })
        );
      }

      case 'autoapprove': {
        if (!isGroup) {
          return await sendCard(
            formatKawaiiErrorCard({
              commandName: cmd,
              reason: 'Join-request auto-approval is only available in Telegram groups.',
              solution: 'Run /autoapprove on or /autoapprove off inside your group.',
              permission: 'Group Admin',
            })
          );
        }
        const sub = (params.args[0] || 'status').toLowerCase();
        const current = await isGroupAutoApproveEnabled(chatId);

        if (sub === 'status' || sub === 'info') {
          return await sendCard(
            formatKawaiiCard({
              theme: 'settings',
              title: 'Join-Request Auto-Approval',
              statusBadge: current ? 'ENABLED' : 'DISABLED',
              lines: [
                `Current State: <b>${current ? 'ON 🟢' : 'OFF 🔴'}</b>`,
                'When ON, Telegram join requests (<code>chat_join_request</code>) are approved automatically if the bot is an admin with Add Members right.',
              ],
              nextAction: 'Group Admins can toggle with /autoapprove on or /autoapprove off.',
            })
          );
        }

        const perm = await verifyAdminPermission({
          chatId,
          userId: from?.id,
          username: from?.username,
          senderChatId: params.message.sender_chat?.id,
        });
        if (!perm.allowed) {
          return await sendCard(
            formatKawaiiErrorCard({
              commandName: cmd,
              reason: 'Only Group Administrators can change /autoapprove.',
              solution: 'Ask a group admin to run /autoapprove on or /autoapprove off.',
              permission: 'Group Admin',
            })
          );
        }

        if (sub !== 'on' && sub !== 'off') {
          return await sendCard(
            formatKawaiiErrorCard({
              commandName: cmd,
              reason: `Invalid option "${sub}".`,
              solution: 'Use /autoapprove on, /autoapprove off, or /autoapprove status.',
              permission: 'Group Admin',
            })
          );
        }

        const nextEnabled = sub === 'on';
        // Check if bot itself is an admin in live Telegram groups before turning ON
        let botAdminWarning = '';
        if (nextEnabled) {
          const botInfo = await getVerifiedBotInfo().catch(() => null);
          if (botInfo?.id) {
            const botStatus = await isTelegramChatAdministrator(chatId, botInfo.id).catch(() => null);
            if (botStatus && !botStatus.isAdmin) {
              botAdminWarning =
                'Note: Promote the bot as Group Admin with "Invite Users / Add Members" so Telegram allows join approvals.';
            }
          }
        }

        await setGroupAutoApproveSetting({
          chatId,
          enabled: nextEnabled,
          updatedBy: perm.actorLabel,
        });

        return await sendCard(
          formatKawaiiSuccessCard({
            title: 'Auto-Approve Join Requests Updated',
            action: nextEnabled ? 'AUTOAPPROVE_ON' : 'AUTOAPPROVE_OFF',
            details: [
              `Group: <b>${escapeReplyHtml(chat.title || chatId)}</b>`,
              `Auto-Approve: <b>${nextEnabled ? 'ENABLED 🟢' : 'DISABLED 🔴'}</b>`,
              botAdminWarning || false,
            ],
            nextAction: 'All new join requests will follow this live setting.',
          })
        );
      }

      case 'automod': {
        if (!isGroup) {
          return await sendCard(
            formatKawaiiErrorCard({
              commandName: cmd,
              reason: 'Auto-Moderation controls apply to Telegram groups.',
              solution: 'Run /automod inside a Telegram group.',
              permission: 'Group Admin',
            })
          );
        }
        const grp = await params.ensureGroupRegistered(chatId);
        if (!grp) {
          return await sendCard(
            formatKawaiiErrorCard({
              commandName: cmd,
              reason: 'This group could not be verified yet.',
              solution: 'Ensure the bot is active in this group and try again.',
            })
          );
        }
        const perm = await verifyAdminPermission({
          chatId,
          userId: from?.id,
          username: from?.username,
          senderChatId: params.message.sender_chat?.id,
        });
        if (!perm.allowed) {
          return await sendCard(
            formatKawaiiErrorCard({
              commandName: cmd,
              reason: 'Group Administrator rights are required to open Auto-Moderation.',
              solution: 'Ask a group admin to run /automod.',
              permission: 'Group Admin',
            })
          );
        }

        const sub = (params.args[0] || '').toLowerCase();
        if (sub === 'on' || sub === 'off') {
          const enabled = sub === 'on';
          await updateGroupProtectionConfig(chatId, {
            automodEnabled: enabled,
            updatedByTelegramId: from?.id ? String(from.id) : undefined,
            updatedByName: perm.actorLabel,
          });
          await logModerationAction({
            groupId: grp.id,
            telegramChatId: chatId,
            action: enabled ? 'automod_on' : 'automod_off',
            actorTelegramId: from?.id ? String(from.id) : null,
            actorName: perm.actorLabel,
            reason: `Auto-Moderation ${enabled ? 'enabled' : 'disabled'}`,
          });
          return await sendCard(
            formatKawaiiSuccessCard({
              title: `Auto-Moderation ${enabled ? 'Enabled' : 'Disabled'}`,
              action: enabled ? 'AUTOMOD_ON' : 'AUTOMOD_OFF',
              details: [
                `Group: <b>${escapeReplyHtml(grp.title)}</b>`,
                `Status: <b>${enabled ? 'ACTIVE ✅' : 'PAUSED 🔴'}</b>`,
              ],
              nextAction: 'Use /automod settings or /automod test <sample text> to verify.',
            })
          );
        }

        if (sub === 'settings') {
          const [cfg, settings] = await Promise.all([
            getGroupProtectionConfig(chatId),
            getOrCreateGroupSettings(grp.id),
          ]);
          return await sendCard(
            formatKawaiiCard({
              theme: 'moderation',
              title: `Auto-Mod Settings — ${grp.title}`,
              statusBadge: cfg.automodEnabled ? 'ACTIVE ✅' : 'OFF 🔴',
              lines: [
                `Auto-Mod Engine: <b>${cfg.automodEnabled ? 'ENABLED ✅' : 'DISABLED 🔴'}</b>`,
                `Bad Words Filter: <b>${cfg.badwordsEnabled ? 'ON' : 'OFF'}</b>`,
                `Anti-Spam Repeat Trigger: <b>${cfg.spamMaxRepeats}x / ${cfg.spamWindowSeconds}s</b> (<code>${cfg.spamAction}</code>)`,
                `Warn Escalation Limit: <b>${cfg.automodWarnLimit} warnings</b> → Mute <b>${cfg.automodMuteMinutes}m</b>`,
                `Anti-Link: <b>${settings.antiLinkEnabled ? 'ON' : 'OFF'}</b> (Allowlist: ${cfg.allowedDomains.length} · Blocklist: ${cfg.blockedDomains.length})`,
              ],
            })
          );
        }

        if (sub === 'logs') {
          const logs = await db
            .select()
            .from(moderationLogs)
            .where(eq(moderationLogs.telegramChatId, chatId))
            .orderBy(desc(moderationLogs.createdAt))
            .limit(10);
          return await sendCard(
            formatKawaiiCard({
              theme: 'moderation',
              title: `Auto-Moderation Logs — ${grp.title}`,
              statusBadge: `${logs.length} ENTRIES`,
              lines:
                logs.length > 0
                  ? logs.map(
                      (l, i) =>
                        `${i + 1}. <code>${escapeReplyHtml(l.action)}</code> — ${escapeReplyHtml(l.targetName || l.reason || 'event')}`
                    )
                  : ['No moderation events recorded in database yet.'],
            })
          );
        }

        if (sub === 'test') {
          const sample = params.rawArgsText.slice(params.args[0].length).trim();
          if (!sample) {
            return await sendCard(
              formatKawaiiCard({
                theme: 'moderation',
                title: 'Auto-Mod Dry-Run Test',
                lines: ['Usage: <code>/automod test &lt;sample message text&gt;</code>'],
              })
            );
          }
          const [cfg, settings, kwRows] = await Promise.all([
            getGroupProtectionConfig(chatId),
            getOrCreateGroupSettings(grp.id),
            getCachedGroupKeywords(grp.id),
          ]);
          const linkRes = evaluateMessageLinkPolicy({
            text: sample,
            antiLinkEnabled: Boolean(settings.antiLinkEnabled),
            allowedDomains: cfg.allowedDomains,
            blockedDomains: cfg.blockedDomains,
          });
          const matchedBad = kwRows
            .filter((k) => k.kind === 'badword')
            .find((k) => sample.toLowerCase().includes(k.triggerText.toLowerCase()));
          const wouldBlock = Boolean(linkRes.blocked || (cfg.badwordsEnabled && matchedBad));
          return await sendCard(
            formatKawaiiCard({
              theme: 'moderation',
              title: 'Auto-Mod Rule Evaluation',
              statusBadge: wouldBlock ? 'WOULD BLOCK 🛡️' : 'ALLOWED ✅',
              lines: [
                `Link Rule: <b>${linkRes.blocked ? `BLOCK (${linkRes.reason}: ${escapeReplyHtml(linkRes.matchedDomain || '')})` : 'PASS ✅'}</b>`,
                `Badword Rule: <b>${cfg.badwordsEnabled && matchedBad ? `BLOCK (${escapeReplyHtml(matchedBad.triggerText)})` : 'PASS ✅'}</b>`,
                `Master Protection: <b>${cfg.protectionEnabled ? 'ACTIVE' : 'PAUSED'}</b>`,
              ],
            })
          );
        }

        const panel = await buildAutomodPanelPayload(grp);
        return await sendCard(panel.text, panel.replyMarkup);
      }

      case 'time': {
        const now = new Date();
        const fmt = (tz: string) =>
          new Intl.DateTimeFormat('en-GB', {
            timeZone: tz,
            year: 'numeric',
            month: 'short',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hour12: true,
          }).format(now);
        return await sendCard(
          formatKawaiiCard({
            theme: 'utility',
            title: 'Live World Clock',
            statusBadge: 'UTC LIVE',
            lines: [
              `UTC: <code>${now.toISOString().replace('T', ' ').slice(0, 19)} UTC</code>`,
              `India (IST): <b>${fmt('Asia/Kolkata')}</b>`,
              `London (UK): <b>${fmt('Europe/London')}</b>`,
              `New York (ET): <b>${fmt('America/New_York')}</b>`,
              `Tokyo (JST): <b>${fmt('Asia/Tokyo')}</b>`,
            ],
          })
        );
      }

      default:
        return { handled: false, command: cmd, reason: 'unhandled_kawaii_command' };
    }
  } catch (err) {
    await sendCard(
      formatKawaiiErrorCard({
        commandName: cmd,
        reason: sanitizeTelegramErrorReason(err),
        solution: 'Try again shortly or check group permissions.',
      })
    );
    return { handled: true, failed: true, command: cmd, reason: 'kawaii_command_error' };
  }
}
