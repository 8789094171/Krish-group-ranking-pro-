/**
 * KRISH GROUP RANKING PRO — Group Challenge System
 *
 * Replaces the legacy Magic concept with a real DB-backed Daily/Weekly Group Challenge engine.
 * Challenge points are stored strictly in `challenge_scores` & `challenge_participants`
 * and NEVER mixed with existing Ranking System points or leaderboards.
 */

import { and, desc, eq, gte, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  challengeParticipants,
  challengeScores,
  groupChallenges,
  groups,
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
import { goldHeader } from './bot-ultimate-economy.ts';

export const CHALLENGE_COMMAND_NAMES = new Set<string>([
  'challenge',
  'dailychallenge',
  'weeklychallenge',
  'challengeinfo',
  'challengeleaderboard',
  'challengehistory',
  'challengeend',
]);

export interface ChallengeCommandResult {
  handled: boolean;
  failed?: boolean;
  reason?: string;
  command: string;
  replyMessageId?: number;
}

const DAILY_PRESETS = [
  { title: 'Daily Active Chatters Sprint', metric: 'messages', target: 15, reward: 100 },
  { title: 'Daily Brain & Quiz Blitz', metric: 'games', target: 2, reward: 120 },
  { title: 'Community Conversation Marathon', metric: 'messages', target: 25, reward: 150 },
  { title: 'Daily Trivia & Riddle Dash', metric: 'games', target: 3, reward: 150 },
] as const;

const WEEKLY_PRESETS = [
  { title: 'Weekly Gold Arena Marathon', metric: 'messages', target: 100, reward: 500 },
  { title: 'Weekly Group Game Championship', metric: 'games', target: 10, reward: 600 },
] as const;

function displayNameOf(user?: { first_name?: string; last_name?: string; username?: string }): string {
  if (!user) return 'Member';
  const full = [user.first_name, user.last_name].filter(Boolean).join(' ').trim();
  return full || (user.username ? `@${user.username}` : 'Member');
}

function progressBar(current: number, target: number): string {
  const safeTarget = Math.max(1, target);
  const ratio = Math.min(1, Math.max(0, current / safeTarget));
  const filled = Math.round(ratio * 10);
  return `${'█'.repeat(filled)}${'░'.repeat(10 - filled)} ${Math.round(ratio * 100)}%`;
}

async function isChallengeAdmin(chatId: number | string, userId: number, username?: string): Promise<boolean> {
  const auth = await isAuthorizedTelegramAdmin(String(userId), username).catch(() => ({ authorized: false }));
  if (auth.authorized) return true;
  const adminCheck = await isTelegramChatAdministrator(chatId, userId).catch(() => ({ isAdmin: false }));
  return adminCheck.isAdmin;
}

async function resolveGroupRow(
  chatId: string,
  ensureGroupRegistered?: (chatId: string) => Promise<{ id: number; title: string } | null>
): Promise<{ id: number; title: string } | null> {
  if (ensureGroupRegistered) {
    const ensured = await ensureGroupRegistered(chatId).catch(() => null);
    if (ensured) return ensured;
  }
  const [row] = await db
    .select({ id: groups.id, title: groups.title })
    .from(groups)
    .where(eq(groups.telegramChatId, chatId))
    .limit(1);
  return row ?? null;
}

function renderChallengeKeyboard(challenge: typeof groupChallenges.$inferSelect) {
  const rows: Array<Array<{ text: string; callback_data: string }>> = [];
  if (challenge.status === 'active') {
    rows.push([
      { text: '🎯 Join Challenge', callback_data: `ch:join:${challenge.id}` },
      { text: '📊 My Progress', callback_data: `ch:progress:${challenge.id}` },
    ]);
  }
  rows.push([
    { text: '🏆 Challenge Board', callback_data: `ch:board:${challenge.telegramChatId}` },
    { text: '📜 History', callback_data: `ch:history:${challenge.telegramChatId}` },
  ]);
  if (challenge.status === 'active') {
    rows.push([{ text: '🛑 End Challenge (Admin)', callback_data: `ch:end:${challenge.id}` }]);
  }
  return { inline_keyboard: rows };
}

async function buildChallengeCardText(challenge: typeof groupChallenges.$inferSelect): Promise<string> {
  const participants = await db
    .select()
    .from(challengeParticipants)
    .where(eq(challengeParticipants.challengeId, challenge.id))
    .orderBy(desc(challengeParticipants.score), desc(challengeParticipants.progress))
    .limit(5);

  const metricLabel =
    challenge.targetMetric === 'games'
      ? 'Game Wins'
      : challenge.targetMetric === 'messages'
      ? 'Messages'
      : 'Points';

  const statusBadge = challenge.status === 'active' ? '🟢 ACTIVE' : '🏁 ENDED';
  const endsLabel = challenge.endsAt
    ? challenge.endsAt.toISOString().replace('T', ' ').slice(0, 16) + ' UTC'
    : 'Manual Admin Close';

  const lines = [
    goldHeader(`🎯 ${challenge.challengeType.toUpperCase()} CHALLENGE`, escapeHtml(challenge.groupTitle)),
    '',
    `✦ <b>${escapeHtml(challenge.title)}</b> (${statusBadge})`,
    challenge.description ? `📝 ${escapeHtml(challenge.description)}` : '',
    `🎯 Goal: <b>${challenge.targetCount} ${metricLabel}</b>`,
    `🏅 Reward Pool: <b>+${challenge.rewardPoints}</b> Challenge Points`,
    `⏳ Window: <code>${endsLabel}</code>`,
    `🆔 Challenge ID: <code>#${challenge.id}</code>`,
    '',
    '🏆 <b>TOP PARTICIPANTS</b>',
  ].filter(Boolean);

  if (participants.length === 0) {
    lines.push('<i>No participants yet — tap Join Challenge below!</i>');
  } else {
    participants.forEach((p, idx) => {
      const medal = idx === 0 ? '🥇' : idx === 1 ? '🥈' : idx === 2 ? '🥉' : `${idx + 1}.`;
      const doneMark = p.completed ? ' ✅' : '';
      lines.push(
        `${medal} <b>${escapeHtml(p.firstName)}</b> — ${p.progress}/${challenge.targetCount} (${p.score} pts)${doneMark}`
      );
    });
  }

  if (challenge.status === 'ended' && challenge.winnerName) {
    lines.push('', `👑 <b>Winner:</b> ${escapeHtml(challenge.winnerName)}`);
  }

  return lines.join('\n');
}

async function joinChallengeParticipant(params: {
  challenge: typeof groupChallenges.$inferSelect;
  user: { id: number; first_name?: string; last_name?: string; username?: string };
}): Promise<{ joinedNow: boolean; participant: typeof challengeParticipants.$inferSelect }> {
  const tgUserId = String(params.user.id);
  const name = displayNameOf(params.user);
  const [existing] = await db
    .select()
    .from(challengeParticipants)
    .where(
      and(
        eq(challengeParticipants.challengeId, params.challenge.id),
        eq(challengeParticipants.telegramUserId, tgUserId)
      )
    )
    .limit(1);

  if (existing) {
    return { joinedNow: false, participant: existing };
  }

  const [inserted] = await db
    .insert(challengeParticipants)
    .values({
      challengeId: params.challenge.id,
      groupId: params.challenge.groupId,
      telegramChatId: params.challenge.telegramChatId,
      telegramUserId: tgUserId,
      username: params.user.username || null,
      firstName: name.slice(0, 120),
      progress: 0,
      score: 0,
      completed: false,
    })
    .returning();

  return { joinedNow: true, participant: inserted };
}

async function addChallengeScore(params: {
  groupId: number | null;
  chatId: string;
  user: { id: string; username?: string | null; firstName: string };
  pointsDelta: number;
  completedDelta: number;
  wonDelta: number;
}): Promise<void> {
  await db
    .insert(challengeScores)
    .values({
      groupId: params.groupId,
      telegramChatId: params.chatId,
      telegramUserId: params.user.id,
      username: params.user.username || null,
      firstName: params.user.firstName.slice(0, 120),
      totalScore: params.pointsDelta,
      completedCount: params.completedDelta,
      challengesWon: params.wonDelta,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [challengeScores.telegramChatId, challengeScores.telegramUserId],
      set: {
        username: params.user.username || null,
        firstName: params.user.firstName.slice(0, 120),
        totalScore: sql`${challengeScores.totalScore} + ${params.pointsDelta}`,
        completedCount: sql`${challengeScores.completedCount} + ${params.completedDelta}`,
        challengesWon: sql`${challengeScores.challengesWon} + ${params.wonDelta}`,
        updatedAt: new Date(),
      },
    });
}

export async function finishGroupChallenge(params: {
  challenge: typeof groupChallenges.$inferSelect;
  announceInChat?: boolean;
}): Promise<{
  endedChallenge: typeof groupChallenges.$inferSelect;
  winnerName: string | null;
  participantCount: number;
}> {
  const rows = await db
    .select()
    .from(challengeParticipants)
    .where(eq(challengeParticipants.challengeId, params.challenge.id))
    .orderBy(desc(challengeParticipants.score), desc(challengeParticipants.progress));

  const winner = rows.find((r) => r.progress > 0 || r.score > 0) ?? null;

  const [updated] = await db
    .update(groupChallenges)
    .set({
      status: 'ended',
      winnerUserId: winner?.telegramUserId ?? null,
      winnerName: winner?.firstName ?? null,
      endedAt: new Date(),
    })
    .where(eq(groupChallenges.id, params.challenge.id))
    .returning();

  if (winner) {
    await addChallengeScore({
      groupId: params.challenge.groupId,
      chatId: params.challenge.telegramChatId,
      user: {
        id: winner.telegramUserId,
        username: winner.username,
        firstName: winner.firstName,
      },
      pointsDelta: 50, // Winner trophy bonus in separate challenge score table
      completedDelta: 0,
      wonDelta: 1,
    });
  }

  if (params.announceInChat) {
    const announcement = winner
      ? `${goldHeader('🏁 CHALLENGE COMPLETED', escapeHtml(params.challenge.title))}\n\n👑 <b>Winner:</b> ${escapeHtml(winner.firstName)}\n🎯 Progress: <b>${winner.progress}/${params.challenge.targetCount}</b>\n🏅 Challenge Score: <b>${winner.score}</b> (+50 Winner Bonus)\n👥 Total Participants: <b>${rows.length}</b>`
      : `${goldHeader('🏁 CHALLENGE ENDED', escapeHtml(params.challenge.title))}\n\nChallenge #${params.challenge.id} closed with <b>${rows.length}</b> participants.`;

    await sendTelegramMessage({
      chatId: params.challenge.telegramChatId,
      parseMode: 'HTML',
      text: announcement,
      replyMarkup: {
        inline_keyboard: [
          [
            { text: '🏆 Challenge Leaderboard', callback_data: `ch:board:${params.challenge.telegramChatId}` },
            { text: '📜 Challenge History', callback_data: `ch:history:${params.challenge.telegramChatId}` },
          ],
        ],
      },
    }).catch(() => {});
  }

  return {
    endedChallenge: updated,
    winnerName: winner?.firstName ?? null,
    participantCount: rows.length,
  };
}

/**
 * Passive tracker called on valid group messages or game victories.
 * Updates ONLY `challenge_participants` and `challenge_scores` (zero impact on rankingPoints).
 */
export async function trackChallengeActivity(params: {
  chatId: string;
  metric: 'messages' | 'games';
  user: { id: number; first_name?: string; last_name?: string; username?: string };
  increment?: number;
}): Promise<void> {
  const delta = Math.max(1, params.increment ?? 1);
  const tgUserId = String(params.user.id);
  const name = displayNameOf(params.user);

  const activeChallenges = await db
    .select()
    .from(groupChallenges)
    .where(
      and(
        eq(groupChallenges.telegramChatId, params.chatId),
        eq(groupChallenges.status, 'active'),
        eq(groupChallenges.targetMetric, params.metric)
      )
    )
    .limit(5);

  if (activeChallenges.length === 0) return;

  const now = new Date();
  for (const ch of activeChallenges) {
    if (ch.endsAt && ch.endsAt.getTime() < now.getTime()) {
      await finishGroupChallenge({ challenge: ch, announceInChat: true }).catch(() => {});
      continue;
    }

    const [participant] = await db
      .select()
      .from(challengeParticipants)
      .where(
        and(
          eq(challengeParticipants.challengeId, ch.id),
          eq(challengeParticipants.telegramUserId, tgUserId)
        )
      )
      .limit(1);

    // For 'games' challenges auto-enroll winners; for 'messages' track joined participants
    let currentRow = participant;
    if (!currentRow && params.metric === 'games') {
      const joined = await joinChallengeParticipant({ challenge: ch, user: params.user });
      currentRow = joined.participant;
    }
    if (!currentRow) continue;

    const newProgress = currentRow.progress + delta;
    const scoreGain = params.metric === 'games' ? 25 * delta : 2 * delta;
    const justCompleted = !currentRow.completed && newProgress >= ch.targetCount;
    const bonusPoints = justCompleted ? ch.rewardPoints : 0;

    await db
      .update(challengeParticipants)
      .set({
        progress: newProgress,
        score: sql`${challengeParticipants.score} + ${scoreGain + bonusPoints}`,
        completed: justCompleted ? true : currentRow.completed,
        completedAt: justCompleted ? now : currentRow.completedAt,
        updatedAt: now,
      })
      .where(eq(challengeParticipants.id, currentRow.id));

    await addChallengeScore({
      groupId: ch.groupId,
      chatId: ch.telegramChatId,
      user: {
        id: tgUserId,
        username: params.user.username || null,
        firstName: name,
      },
      pointsDelta: scoreGain + bonusPoints,
      completedDelta: justCompleted ? 1 : 0,
      wonDelta: 0,
    });

    if (justCompleted) {
      await sendTelegramMessage({
        chatId: ch.telegramChatId,
        parseMode: 'HTML',
        text: `🎉 <b>${escapeHtml(name)}</b> completed challenge <b>${escapeHtml(ch.title)}</b> (${newProgress}/${ch.targetCount}) and earned <b>+${ch.rewardPoints} Challenge Points</b>!`,
      }).catch(() => {});
    }
  }
}

async function buildChallengeLeaderboardText(chatId: string, groupTitle: string): Promise<string> {
  const rows = await db
    .select()
    .from(challengeScores)
    .where(eq(challengeScores.telegramChatId, chatId))
    .orderBy(desc(challengeScores.totalScore), desc(challengeScores.challengesWon))
    .limit(15);

  const lines = [
    goldHeader('🏆 CHALLENGE LEADERBOARD', escapeHtml(groupTitle)),
    '<i>Separate from Group Ranking points</i>',
    '',
  ];

  if (rows.length === 0) {
    lines.push('<i>No challenge scores recorded in this group yet. Start with /dailychallenge or /challenge!</i>');
  } else {
    rows.forEach((r, idx) => {
      const medal = idx === 0 ? '🥇' : idx === 1 ? '🥈' : idx === 2 ? '🥉' : `${idx + 1}.`;
      lines.push(
        `${medal} <b>${escapeHtml(r.firstName)}</b> — <b>${r.totalScore.toLocaleString()}</b> pts · ✅ ${r.completedCount} done · 👑 ${r.challengesWon} wins`
      );
    });
  }
  return lines.join('\n');
}

async function buildChallengeHistoryText(chatId: string, groupTitle: string): Promise<string> {
  const rows = await db
    .select()
    .from(groupChallenges)
    .where(and(eq(groupChallenges.telegramChatId, chatId), eq(groupChallenges.status, 'ended')))
    .orderBy(desc(groupChallenges.endedAt), desc(groupChallenges.id))
    .limit(10);

  const lines = [goldHeader('📜 CHALLENGE HISTORY', escapeHtml(groupTitle)), ''];
  if (rows.length === 0) {
    lines.push('<i>No completed challenges in this group yet.</i>');
  } else {
    for (const r of rows) {
      const dateStr = (r.endedAt || r.startedAt).toISOString().slice(0, 10);
      const winnerLabel = r.winnerName ? `👑 ${escapeHtml(r.winnerName)}` : 'No winner';
      lines.push(
        `• <b>#${r.id} ${escapeHtml(r.title)}</b> (<code>${r.challengeType}</code> · ${dateStr})\n  ${winnerLabel} · Reward: ${r.rewardPoints} pts`
      );
    }
  }
  return lines.join('\n');
}

export async function handleChallengeCommand(params: {
  updateId: number;
  command: string;
  rawArgsText: string;
  args: string[];
  message: TelegramMessage;
  ensureGroupRegistered?: (chatId: string) => Promise<{ id: number; title: string } | null>;
}): Promise<ChallengeCommandResult> {
  const { command, rawArgsText, message } = params;
  if (!CHALLENGE_COMMAND_NAMES.has(command)) {
    return { handled: false, command };
  }

  const chatIdStr = String(message.chat.id);
  const isGroup = message.chat.type === 'group' || message.chat.type === 'supergroup';
  const from = message.from || { id: 0, first_name: 'Member' };
  const senderName = displayNameOf(from);
  const groupTitle = message.chat.title || 'Telegram Group';

  const sendReply = async (
    text: string,
    replyMarkup?: Record<string, unknown>
  ): Promise<ChallengeCommandResult> => {
    const sent = await sendTelegramMessage({
      chatId: message.chat.id,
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

  if (!isGroup) {
    return sendReply(
      `${goldHeader('🎯 GROUP CHALLENGE SYSTEM')}\n\nChallenge commands work inside Telegram groups where KRISH GROUP RANKING PRO is active.`
    );
  }

  const grp = await resolveGroupRow(chatIdStr, params.ensureGroupRegistered);

  if (command === 'challengeleaderboard') {
    const text = await buildChallengeLeaderboardText(chatIdStr, grp?.title || groupTitle);
    return sendReply(text, {
      inline_keyboard: [
        [
          { text: '🎯 Active Challenge', callback_data: `ch:active:${chatIdStr}` },
          { text: '📜 History', callback_data: `ch:history:${chatIdStr}` },
        ],
      ],
    });
  }

  if (command === 'challengehistory') {
    const text = await buildChallengeHistoryText(chatIdStr, grp?.title || groupTitle);
    return sendReply(text, {
      inline_keyboard: [
        [
          { text: '🏆 Challenge Board', callback_data: `ch:board:${chatIdStr}` },
          { text: '🎯 Active Challenge', callback_data: `ch:active:${chatIdStr}` },
        ],
      ],
    });
  }

  if (command === 'challengeinfo') {
    const explicitId = Number(params.args[0]);
    const [targetChallenge] = Number.isInteger(explicitId) && explicitId > 0
      ? await db
          .select()
          .from(groupChallenges)
          .where(and(eq(groupChallenges.id, explicitId), eq(groupChallenges.telegramChatId, chatIdStr)))
          .limit(1)
      : await db
          .select()
          .from(groupChallenges)
          .where(and(eq(groupChallenges.telegramChatId, chatIdStr), eq(groupChallenges.status, 'active')))
          .orderBy(desc(groupChallenges.startedAt))
          .limit(1);

    if (!targetChallenge) {
      return sendReply(
        `${goldHeader('🎯 CHALLENGE INFO')}\n\nNo active challenge in this group right now.\nAdmins can launch one with <code>/dailychallenge</code> or <code>/weeklychallenge</code>.`
      );
    }

    const card = await buildChallengeCardText(targetChallenge);
    return sendReply(card, renderChallengeKeyboard(targetChallenge));
  }

  if (command === 'challengeend') {
    const allowed = await isChallengeAdmin(message.chat.id, from.id, from.username);
    if (!allowed) {
      return sendReply('⛔ Only group administrators can end an active challenge.');
    }

    const explicitId = Number(params.args[0]);
    const [active] = Number.isInteger(explicitId) && explicitId > 0
      ? await db
          .select()
          .from(groupChallenges)
          .where(
            and(
              eq(groupChallenges.id, explicitId),
              eq(groupChallenges.telegramChatId, chatIdStr),
              eq(groupChallenges.status, 'active')
            )
          )
          .limit(1)
      : await db
          .select()
          .from(groupChallenges)
          .where(and(eq(groupChallenges.telegramChatId, chatIdStr), eq(groupChallenges.status, 'active')))
          .orderBy(desc(groupChallenges.startedAt))
          .limit(1);

    if (!active) {
      return sendReply('No active challenge found in this group to end.');
    }

    const res = await finishGroupChallenge({ challenge: active, announceInChat: false });
    const winnerText = res.winnerName
      ? `👑 Winner: <b>${escapeHtml(res.winnerName)}</b> (+50 Bonus Challenge Pts)`
      : 'No scored participants yet.';
    return sendReply(
      `${goldHeader('🏁 CHALLENGE ENDED', escapeHtml(active.title))}\n\n${winnerText}\n👥 Participants: <b>${res.participantCount}</b>`,
      {
        inline_keyboard: [
          [
            { text: '🏆 Challenge Board', callback_data: `ch:board:${chatIdStr}` },
            { text: '📜 History', callback_data: `ch:history:${chatIdStr}` },
          ],
        ],
      }
    );
  }

  // /challenge, /dailychallenge, /weeklychallenge
  const raw = rawArgsText.trim();
  const isAdmin = await isChallengeAdmin(message.chat.id, from.id, from.username);

  if (command === 'dailychallenge' || command === 'weeklychallenge') {
    const typeKey = command === 'weeklychallenge' ? 'weekly' : 'daily';
    const since = new Date(Date.now() - (typeKey === 'weekly' ? 7 : 1) * 86_400_000);

    // If no custom args, return current active challenge of that type or auto-create today's/week's preset
    if (!raw) {
      const [existing] = await db
        .select()
        .from(groupChallenges)
        .where(
          and(
            eq(groupChallenges.telegramChatId, chatIdStr),
            eq(groupChallenges.challengeType, typeKey),
            eq(groupChallenges.status, 'active'),
            gte(groupChallenges.startedAt, since)
          )
        )
        .orderBy(desc(groupChallenges.startedAt))
        .limit(1);

      if (existing) {
        const card = await buildChallengeCardText(existing);
        return sendReply(card, renderChallengeKeyboard(existing));
      }

      if (!isAdmin) {
        return sendReply(
          `No active <b>${typeKey}</b> challenge is running yet. Ask a group admin to run <code>/${command}</code>!`
        );
      }

      const presetList = typeKey === 'weekly' ? WEEKLY_PRESETS : DAILY_PRESETS;
      const preset = presetList[new Date().getUTCDate() % presetList.length];
      const endsAt = new Date(Date.now() + (typeKey === 'weekly' ? 7 : 1) * 86_400_000);

      const [created] = await db
        .insert(groupChallenges)
        .values({
          groupId: grp?.id ?? null,
          telegramChatId: chatIdStr,
          groupTitle: grp?.title || groupTitle,
          challengeType: typeKey,
          title: preset.title,
          description:
            preset.metric === 'games'
              ? `Win ${preset.target} group games (/quiz, /trivia, /guess, /wordgame, /riddle) before the window closes.`
              : `Tap Join Challenge and send ${preset.target} active messages in this group.`,
          targetMetric: preset.metric,
          targetCount: preset.target,
          rewardPoints: preset.reward,
          status: 'active',
          createdByTelegramId: String(from.id),
          createdByName: senderName,
          endsAt,
        })
        .returning();

      const card = await buildChallengeCardText(created);
      return sendReply(card, renderChallengeKeyboard(created));
    }

    if (!isAdmin) {
      return sendReply('⛔ Only group administrators can create custom challenges.');
    }

    const parts = raw.split('|').map((s) => s.trim()).filter(Boolean);
    const title = (parts[0] || `${typeKey} Group Challenge`).slice(0, 140);
    const targetCount = Math.min(10_000, Math.max(1, Number(parts[1]) || (typeKey === 'weekly' ? 100 : 20)));
    const rewardPoints = Math.min(10_000, Math.max(10, Number(parts[2]) || (typeKey === 'weekly' ? 500 : 120)));
    const metric = /game|quiz|trivia|guess|riddle/i.test(title) ? 'games' : 'messages';
    const endsAt = new Date(Date.now() + (typeKey === 'weekly' ? 7 : 1) * 86_400_000);

    const [created] = await db
      .insert(groupChallenges)
      .values({
        groupId: grp?.id ?? null,
        telegramChatId: chatIdStr,
        groupTitle: grp?.title || groupTitle,
        challengeType: typeKey,
        title,
        description: `Tap Join Challenge and complete ${targetCount} ${metric}!`,
        targetMetric: metric,
        targetCount,
        rewardPoints,
        status: 'active',
        createdByTelegramId: String(from.id),
        createdByName: senderName,
        endsAt,
      })
      .returning();

    const card = await buildChallengeCardText(created);
    return sendReply(card, renderChallengeKeyboard(created));
  }

  // /challenge
  if (!raw) {
    const [active] = await db
      .select()
      .from(groupChallenges)
      .where(and(eq(groupChallenges.telegramChatId, chatIdStr), eq(groupChallenges.status, 'active')))
      .orderBy(desc(groupChallenges.startedAt))
      .limit(1);

    if (active) {
      const card = await buildChallengeCardText(active);
      return sendReply(card, renderChallengeKeyboard(active));
    }

    return sendReply(
      `${goldHeader('🎯 GROUP CHALLENGE SYSTEM')}\n\n` +
        `• <code>/dailychallenge</code> — Start/view today's challenge\n` +
        `• <code>/weeklychallenge</code> — Start/view weekly competition\n` +
        `• <code>/challenge &lt;Title | Target | Reward&gt;</code> — Create custom challenge (Admin)\n` +
        `• <code>/challengeinfo</code> · <code>/challengeleaderboard</code>\n` +
        `• <code>/challengehistory</code> · <code>/challengeend</code>`
    );
  }

  if (!isAdmin) {
    return sendReply('⛔ Only group administrators can create a new group challenge.');
  }

  const parts = raw.split('|').map((s) => s.trim()).filter(Boolean);
  const title = (parts[0] || 'Group Community Challenge').slice(0, 140);
  const targetCount = Math.min(10_000, Math.max(1, Number(parts[1]) || 15));
  const rewardPoints = Math.min(10_000, Math.max(10, Number(parts[2]) || 150));
  const metric = /game|quiz|trivia|guess|riddle/i.test(title) ? 'games' : 'messages';

  const [created] = await db
    .insert(groupChallenges)
    .values({
      groupId: grp?.id ?? null,
      telegramChatId: chatIdStr,
      groupTitle: grp?.title || groupTitle,
      challengeType: 'custom',
      title,
      description: `Complete ${targetCount} ${metric} to claim +${rewardPoints} Challenge Points.`,
      targetMetric: metric,
      targetCount,
      rewardPoints,
      status: 'active',
      createdByTelegramId: String(from.id),
      createdByName: senderName,
      endsAt: new Date(Date.now() + 86_400_000),
    })
    .returning();

  const card = await buildChallengeCardText(created);
  return sendReply(card, renderChallengeKeyboard(created));
}

export async function handleChallengeCallbackQuery(
  callback: TelegramCallbackQuery
): Promise<{ handled: boolean; reason: string }> {
  const data = callback.data || '';
  if (!data.startsWith('ch:')) return { handled: false, reason: 'not_challenge_cb' };

  const [, action, arg] = data.split(':');
  const chatId = callback.message?.chat.id;
  const messageId = callback.message?.message_id;
  const chatTitle =
    (callback.message?.chat as { title?: string } | undefined)?.title || 'Telegram Group';

  if (action === 'join') {
    const chId = Number(arg);
    const [ch] = await db.select().from(groupChallenges).where(eq(groupChallenges.id, chId)).limit(1);
    if (!ch || ch.status !== 'active') {
      await answerTelegramCallbackQuery(callback.id, 'This challenge has already ended.', true);
      return { handled: true, reason: 'challenge_closed' };
    }

    const joined = await joinChallengeParticipant({ challenge: ch, user: callback.from });
    await answerTelegramCallbackQuery(
      callback.id,
      joined.joinedNow
        ? `Joined "${ch.title}"! Goal: ${ch.targetCount}.`
        : `Already participating! Progress: ${joined.participant.progress}/${ch.targetCount}.`,
      false
    );

    if (chatId && messageId) {
      const card = await buildChallengeCardText(ch);
      await editTelegramMessageText({
        chatId,
        messageId,
        text: card,
        parseMode: 'HTML',
        replyMarkup: renderChallengeKeyboard(ch),
      }).catch(() => {});
    }
    return { handled: true, reason: 'challenge_joined' };
  }

  if (action === 'progress') {
    const chId = Number(arg);
    const [ch] = await db.select().from(groupChallenges).where(eq(groupChallenges.id, chId)).limit(1);
    if (!ch) {
      await answerTelegramCallbackQuery(callback.id, 'Challenge not found.', true);
      return { handled: true, reason: 'challenge_missing' };
    }
    const [p] = await db
      .select()
      .from(challengeParticipants)
      .where(
        and(
          eq(challengeParticipants.challengeId, chId),
          eq(challengeParticipants.telegramUserId, String(callback.from.id))
        )
      )
      .limit(1);

    if (!p) {
      await answerTelegramCallbackQuery(
        callback.id,
        'You have not joined this challenge yet. Tap Join Challenge first!',
        true
      );
    } else {
      await answerTelegramCallbackQuery(
        callback.id,
        `${p.progress}/${ch.targetCount} (${progressBar(p.progress, ch.targetCount)}) · ${p.score} pts`,
        true
      );
    }
    return { handled: true, reason: 'challenge_progress' };
  }

  if (action === 'end') {
    const chId = Number(arg);
    const [ch] = await db.select().from(groupChallenges).where(eq(groupChallenges.id, chId)).limit(1);
    if (!ch) {
      await answerTelegramCallbackQuery(callback.id, 'Challenge not found.', true);
      return { handled: true, reason: 'challenge_missing' };
    }
    const isAdmin = await isChallengeAdmin(ch.telegramChatId, callback.from.id, callback.from.username);
    if (!isAdmin) {
      await answerTelegramCallbackQuery(callback.id, 'Only group admins can end challenges.', true);
      return { handled: true, reason: 'challenge_end_denied' };
    }
    if (ch.status !== 'active') {
      await answerTelegramCallbackQuery(callback.id, 'Challenge is already ended.', true);
      return { handled: true, reason: 'challenge_already_ended' };
    }
    const res = await finishGroupChallenge({ challenge: ch, announceInChat: false });
    await answerTelegramCallbackQuery(
      callback.id,
      res.winnerName ? `Ended! Winner: ${res.winnerName}` : 'Challenge ended.',
      false
    );
    if (chatId && messageId) {
      const card = await buildChallengeCardText(res.endedChallenge);
      await editTelegramMessageText({
        chatId,
        messageId,
        text: card,
        parseMode: 'HTML',
        replyMarkup: renderChallengeKeyboard(res.endedChallenge),
      }).catch(() => {});
    }
    return { handled: true, reason: 'challenge_ended' };
  }

  if (action === 'board' && chatId && messageId) {
    const targetChat = arg || String(chatId);
    const text = await buildChallengeLeaderboardText(targetChat, chatTitle);
    await answerTelegramCallbackQuery(callback.id);
    await editTelegramMessageText({
      chatId,
      messageId,
      text,
      parseMode: 'HTML',
      replyMarkup: {
        inline_keyboard: [
          [
            { text: '🎯 Active Challenge', callback_data: `ch:active:${targetChat}` },
            { text: '📜 History', callback_data: `ch:history:${targetChat}` },
          ],
        ],
      },
    }).catch(() => {});
    return { handled: true, reason: 'challenge_board' };
  }

  if (action === 'history' && chatId && messageId) {
    const targetChat = arg || String(chatId);
    const text = await buildChallengeHistoryText(targetChat, chatTitle);
    await answerTelegramCallbackQuery(callback.id);
    await editTelegramMessageText({
      chatId,
      messageId,
      text,
      parseMode: 'HTML',
      replyMarkup: {
        inline_keyboard: [
          [
            { text: '🏆 Challenge Board', callback_data: `ch:board:${targetChat}` },
            { text: '🎯 Active Challenge', callback_data: `ch:active:${targetChat}` },
          ],
        ],
      },
    }).catch(() => {});
    return { handled: true, reason: 'challenge_history' };
  }

  if (action === 'active' && chatId && messageId) {
    const targetChat = arg || String(chatId);
    const [active] = await db
      .select()
      .from(groupChallenges)
      .where(and(eq(groupChallenges.telegramChatId, targetChat), eq(groupChallenges.status, 'active')))
      .orderBy(desc(groupChallenges.startedAt))
      .limit(1);
    await answerTelegramCallbackQuery(callback.id);
    if (!active) {
      await editTelegramMessageText({
        chatId,
        messageId,
        text: `${goldHeader('🎯 ACTIVE CHALLENGE')}\n\nNo active challenge running right now. Admins can use <code>/dailychallenge</code> or <code>/weeklychallenge</code>.`,
        parseMode: 'HTML',
        replyMarkup: {
          inline_keyboard: [[{ text: '🏆 Challenge Board', callback_data: `ch:board:${targetChat}` }]],
        },
      }).catch(() => {});
    } else {
      const card = await buildChallengeCardText(active);
      await editTelegramMessageText({
        chatId,
        messageId,
        text: card,
        parseMode: 'HTML',
        replyMarkup: renderChallengeKeyboard(active),
      }).catch(() => {});
    }
    return { handled: true, reason: 'challenge_active' };
  }

  await answerTelegramCallbackQuery(callback.id);
  return { handled: true, reason: 'challenge_cb_noop' };
}
