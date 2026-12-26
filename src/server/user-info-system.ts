import { and, desc, eq, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  groupMembers,
  groupWarnings,
  groupBans,
  groupMutes,
  telegramUsers,
  tgUserProfiles,
  tgPlayableGames,
  tgGroupEvents,
} from '../db/schema.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import {
  answerTelegramCallbackQuery,
  editTelegramMessageText,
  sendTelegramMessage,
} from './telegram.ts';
import type { BroadcastCommandMessage as TelegramMessage, TelegramCallbackQuery } from './broadcast-commands.ts';
import { isAuthorizedTelegramAdmin } from './broadcast.ts';
import { isBotOwner } from './group-removal-system.ts';

export const USER_INFO_SYSTEM_COMMANDS = new Set(['info', 'userinfo']);

export async function handleUserInfoCommand(params: {
  updateId: number;
  command: string;
  rawArgsText: string;
  args: string[];
  message: TelegramMessage;
}): Promise<{ handled: boolean; reason: string; command: string }> {
  const cmd = params.command.toLowerCase();
  const chatId = String(params.message.chat.id);
  const messageId = params.message.message_id;
  const from = params.message.from;
  const requesterId = String(from?.id || '0');
  const isGroup = params.message.chat.type !== 'private';

  let targetUserId = from?.id ? String(from.id) : '';
  let targetQuery = params.rawArgsText.trim();

  if (params.message.reply_to_message?.from?.id) {
    targetUserId = String(params.message.reply_to_message.from.id);
  } else if (targetQuery) {
    const cleanQuery = targetQuery.replace(/^@/, '');
    if (/^\d{5,20}$/.test(cleanQuery)) {
      targetUserId = cleanQuery;
    } else {
      const [uRow] = await db
        .select()
        .from(telegramUsers)
        .where(sql`lower(${telegramUsers.username}) = lower(${cleanQuery})`)
        .limit(1);
      if (uRow) {
        targetUserId = uRow.telegramUserId;
      }
    }
  }

  if (!targetUserId) {
    await sendTelegramMessage({
      chatId,
      replyToMessageId: messageId,
      parseMode: 'HTML',
      text: '<blockquote><b>Usage:</b> Reply to a user with <code>/info</code> or pass <code>/userinfo &lt;user_id | @username&gt;</code>.</blockquote>',
    });
    return { handled: true, reason: 'missing_target', command: cmd };
  }

  const card = await buildUserDashboardCard({
    targetUserId,
    chatId,
    requesterId,
    isGroup,
    tab: 'overview',
    page: 1,
  });

  await sendTelegramMessage({
    chatId,
    replyToMessageId: messageId,
    parseMode: 'HTML',
    text: card.text,
    replyMarkup: card.replyMarkup,
  });

  return { handled: true, reason: 'user_info_displayed', command: cmd };
}

export async function handleUserInfoCallback(callback: TelegramCallbackQuery): Promise<{ handled: boolean; reason: string }> {
  const data = callback.data || '';
  if (!data.startsWith('uinfo:')) {
    return { handled: false, reason: 'not_uinfo_callback' };
  }

  const parts = data.split(':');
  if (parts[1] === 'noop') {
    const cur = parts[2] || '1';
    const tot = parts[3] || '1';
    await answerTelegramCallbackQuery(callback.id, `Page ${cur}/${tot}`);
    return { handled: true, reason: 'uinfo_noop' };
  }

  const tab = parts[1] || 'overview';
  const targetUserId = parts[2] || String(callback.from?.id || '');
  const page = parseInt(parts[3] || '1', 10) || 1;
  const chatId = String(callback.message?.chat.id ?? callback.from?.id ?? '');
  const messageId = callback.message?.message_id ?? 0;
  const inlineMessageId = callback.inline_message_id;
  const requesterId = String(callback.from?.id || '0');
  const isGroup = callback.message?.chat.type === 'group' || callback.message?.chat.type === 'supergroup';

  if (!targetUserId || (!chatId && !inlineMessageId)) {
    await answerTelegramCallbackQuery(callback.id, 'Could not locate user context.', false);
    return { handled: true, reason: 'invalid_callback_data' };
  }

  const card = await buildUserDashboardCard({
    targetUserId,
    chatId,
    requesterId,
    isGroup,
    tab,
    page,
  });

  const edited = await editTelegramMessageText({
    chatId,
    messageId,
    inlineMessageId,
    parseMode: 'HTML',
    text: card.text,
    replyMarkup: card.replyMarkup,
  });
  if (!edited && chatId) {
    await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      text: card.text,
      replyMarkup: card.replyMarkup,
    });
  }

  await answerTelegramCallbackQuery(callback.id, `Loaded ${tab.toUpperCase()} (Page ${card.currentPage}/${card.totalPages})`);
  return { handled: true, reason: 'uinfo_callback_handled' };
}

async function buildUserDashboardCard(params: {
  targetUserId: string;
  chatId: string;
  requesterId: string;
  isGroup: boolean;
  tab: string;
  page: number;
}): Promise<{
  text: string;
  currentPage: number;
  totalPages: number;
  replyMarkup: { inline_keyboard: Array<Array<{ text: string; callback_data: string }>> };
}> {
  const { targetUserId, chatId, requesterId, isGroup, tab, page } = params;

  const [tgUser] = await db
    .select()
    .from(telegramUsers)
    .where(eq(telegramUsers.telegramUserId, targetUserId))
    .limit(1);

  const [profile] = await db
    .select()
    .from(tgUserProfiles)
    .where(eq(tgUserProfiles.telegramUserId, targetUserId))
    .limit(1);

  const memberRows = await db
    .select()
    .from(groupMembers)
    .where(eq(groupMembers.telegramUserId, targetUserId));

  const warnings = await db
    .select()
    .from(groupWarnings)
    .where(eq(groupWarnings.targetTelegramUserId, targetUserId));

  const bans = await db
    .select()
    .from(groupBans)
    .where(eq(groupBans.telegramUserId, targetUserId));

  const mutes = await db
    .select()
    .from(groupMutes)
    .where(eq(groupMutes.telegramUserId, targetUserId));

  const gamesPlayed = await db
    .select()
    .from(tgPlayableGames)
    .where(eq(tgPlayableGames.ownerTelegramId, targetUserId));

  const groupEvents = await db
    .select()
    .from(tgGroupEvents)
    .where(eq(tgGroupEvents.creatorTelegramId, targetUserId))
    .orderBy(desc(tgGroupEvents.createdAt))
    .limit(50);

  const isOwner = await isBotOwner(Number(requesterId));
  const isAdmin = isGroup ? await isAuthorizedTelegramAdmin(chatId, requesterId) : isOwner;

  const fullName = [tgUser?.firstName || profile?.firstName || 'User', tgUser?.lastName || profile?.lastName || ''].filter(Boolean).join(' ');
  const username = tgUser?.username || profile?.username || null;
  const displayName = fullName || (username ? `@${username}` : `User ${targetUserId}`);

  const totalMessages = memberRows.reduce((acc, m) => acc + (m.messageCount || 0), 0);
  const totalWins = gamesPlayed.length; // all recorded completed games
  const totalLosses = 0;
  const totalXp = profile?.xp || 0;
  const level = profile?.level || 1;
  const coins = profile?.coins || 0;

  const lines: string[] = [];

  let totalPages = 1;
  if (tab === 'activity') {
    totalPages = Math.max(1, Math.ceil(groupEvents.length / 5));
  } else if (tab === 'ranking') {
    totalPages = Math.max(1, Math.ceil(memberRows.length / 5));
  } else if (tab === 'games') {
    totalPages = Math.max(1, Math.ceil(gamesPlayed.length / 5));
  } else if (tab === 'mod') {
    totalPages = Math.max(1, Math.ceil(Math.max(warnings.length, bans.length, mutes.length) / 5));
  } else if (tab === 'groups') {
    totalPages = Math.max(1, Math.ceil(memberRows.length / 4));
  }
  const safePage = Math.max(1, Math.min(totalPages, Math.floor(page) || 1));

  lines.push('<blockquote>');
  lines.push(`👑 <b>USER DOSSIER &amp; HISTORY INSPECTOR</b>`);
  lines.push(`👤 <b>${escapeHtml(displayName)}</b> (<code>${targetUserId}</code>)`);
  lines.push(`📂 Tab: <b>${tab.toUpperCase()}</b> · Page <b>${safePage}/${totalPages}</b>`);
  lines.push('────────────────────────');

  if (tab === 'overview') {
    lines.push('<b>📋 General Information:</b>');
    lines.push(`• Telegram ID: <code>${targetUserId}</code>`);
    lines.push(`• First Name: <b>${escapeHtml(tgUser?.firstName || profile?.firstName || 'Unknown')}</b>`);
    lines.push(`• Last Name: <b>${escapeHtml(tgUser?.lastName || profile?.lastName || 'None')}</b>`);
    lines.push(`• Username: <b>${username ? `@${escapeHtml(username)}` : 'None'}</b>`);
    lines.push(`• Verified Profile: <b>${profile ? 'Yes (Web Linked)' : 'Telegram Only'}</b>`);
    lines.push(`• Total Coins: <b>${coins.toLocaleString()} 🪙</b>`);
    lines.push(`• Level &amp; XP: <b>Level ${level}</b> (<b>${totalXp.toLocaleString()} XP</b>)`);
    lines.push(`• Active Groups Recorded: <b>${memberRows.length} groups</b>`);
    lines.push(`• Bot Interaction Status: <b>${tgUser ? 'Active' : 'Unrecorded'}</b>`);
    lines.push(`• First Seen: <code>${tgUser ? new Date(tgUser.lastInteractionAt).toISOString().slice(0, 19).replace('T', ' ') + ' UTC' : 'N/A'}</code>`);
    lines.push(`• DM Opt-In (/ucast): <b>${tgUser?.canReceiveDm ? 'Yes' : 'No'}</b>`);
  } else if (tab === 'activity') {
    lines.push('<b>📊 Activity &amp; Message History:</b>');
    lines.push(`• Total Messages Tracked: <b>${totalMessages.toLocaleString()}</b>`);
    lines.push(`• Recorded Group Sessions: <b>${memberRows.length}</b>`);
    lines.push(`• Total Game Matches: <b>${gamesPlayed.length}</b>`);
    lines.push('');
    lines.push('<b>Recent Activity Events:</b>');
    if (groupEvents.length === 0) {
      lines.push('<i>• No recorded activity events yet.</i>');
    } else {
      const pageSize = 5;
      const start = (safePage - 1) * pageSize;
      const slice = groupEvents.slice(start, start + pageSize);
      for (const ev of slice) {
        const timeStr = new Date(ev.createdAt).toISOString().slice(0, 19).replace('T', ' ');
        lines.push(`• [${timeStr}] <code>${escapeHtml(ev.eventType)}</code>: ${escapeHtml(ev.title || 'Recorded event')} (${ev.creatorName || 'Admin'})`);
      }
    }
  } else if (tab === 'ranking') {
    lines.push('<b>📈 Ranking &amp; Progression History:</b>');
    lines.push(`• Current Level: <b>Level ${level}</b>`);
    lines.push(`• Total XP Earned: <b>${totalXp.toLocaleString()} XP</b>`);
    lines.push(`• Wallet Balance: <b>${coins.toLocaleString()} Coins 🪙</b>`);
    lines.push(`• Badges &amp; Achievements: ${Array.isArray(profile?.badgesJson) ? profile.badgesJson.map((b) => `<code>${escapeHtml(String(b))}</code>`).join(', ') : '<code>✨ Member</code>'}`);
    lines.push('');
    lines.push('<b>Group Ranking Breakdowns:</b>');
    if (memberRows.length === 0) {
      lines.push('<i>• No ranking scores recorded in groups yet.</i>');
    } else {
      const start = (safePage - 1) * 5;
      for (const m of memberRows.slice(start, start + 5)) {
        lines.push(`• Group <code>${m.groupId}</code>: <b>${m.messageCount} messages</b> · Last seen: <code>${new Date(m.lastSeenAt).toISOString().slice(0, 10)}</code>`);
      }
    }
  } else if (tab === 'games') {
    lines.push('<b>🎮 Game Participation &amp; Results:</b>');
    lines.push(`• Total Games Played: <b>${gamesPlayed.length}</b>`);
    lines.push('');
    lines.push('<b>Recent Game Sessions:</b>');
    if (gamesPlayed.length === 0) {
      lines.push('<i>• No game sessions recorded yet. Play Word Games or Rob/Kill!</i>');
    } else {
      const pageSize = 5;
      const start = (safePage - 1) * pageSize;
      const slice = gamesPlayed.slice(start, start + pageSize);
      for (const g of slice) {
        lines.push(`• 🏆 <b>${escapeHtml(g.gameType.toUpperCase())}</b> — Reward: <code>+${g.rewardCoins} coins</code>`);
      }
    }
  } else if (tab === 'mod') {
    lines.push('<b>🛡️ Moderation &amp; Sanction History:</b>');
    lines.push(`• Total Warnings: <b>${warnings.length}</b>`);
    lines.push(`• Recorded Bans: <b>${bans.length}</b>`);
    lines.push(`• Recorded Mutes: <b>${mutes.length}</b>`);
    lines.push('');
    if (!isAdmin && !isOwner) {
      lines.push('<i>🔒 Detailed moderation logs and admin reasons are restricted to authorized group administrators.</i>');
    } else {
      const start = (safePage - 1) * 5;
      lines.push('<b>Warnings Record:</b>');
      if (warnings.length === 0) {
        lines.push('• No warnings received.');
      } else {
        for (const w of warnings.slice(start, start + 5)) {
          lines.push(`• [Group ${w.groupId}] Reason: <b>${escapeHtml(w.reason || 'Violation')}</b> · Active: ${w.isActive ? 'Yes' : 'Cleared'}`);
        }
      }
      lines.push('');
      lines.push('<b>Bans &amp; Mutes Record:</b>');
      if (bans.length === 0 && mutes.length === 0) {
        lines.push('• No active or past bans/mutes recorded.');
      } else {
        for (const b of bans.slice(start, start + 3)) {
          lines.push(`• <b>BAN</b> in Group ${b.groupId}: ${escapeHtml(b.reason || 'No reason')}`);
        }
        for (const m of mutes.slice(start, start + 3)) {
          lines.push(`• <b>MUTE</b> in Group ${m.groupId}: ${escapeHtml(m.reason || 'No reason')}`);
        }
      }
    }
  } else if (tab === 'groups') {
    lines.push('<b>🌐 Group-Wise Activity History:</b>');
    if (memberRows.length === 0) {
      lines.push('<i>• No group interaction records found for this user.</i>');
    } else {
      const pageSize = 4;
      const start = (safePage - 1) * pageSize;
      const slice = memberRows.slice(start, start + pageSize);
      for (const m of slice) {
        lines.push(`• Group ID: <code>${m.groupId}</code>`);
        lines.push(`  - Messages Tracked: <b>${m.messageCount.toLocaleString()}</b>`);
        lines.push(`  - First Joined: <code>${new Date(m.createdAt).toISOString().slice(0, 10)}</code>`);
        lines.push(`  - Last Seen: <code>${new Date(m.lastSeenAt).toISOString().slice(0, 19).replace('T', ' ')} UTC</code>`);
      }
    }
  }

  lines.push('</blockquote>');

  const prevPage = safePage > 1 ? safePage - 1 : totalPages;
  const nextPage = safePage < totalPages ? safePage + 1 : 1;
  const pagerRow: Array<{ text: string; callback_data: string }> =
    totalPages > 1
      ? [
          { text: '⏮ 1', callback_data: `uinfo:${tab}:${targetUserId}:1` },
          { text: `◀️ ${prevPage}`, callback_data: `uinfo:${tab}:${targetUserId}:${prevPage}` },
          { text: `📄 ${safePage}/${totalPages}`, callback_data: `uinfo:noop:${safePage}:${totalPages}` },
          { text: `${nextPage} ▶️`, callback_data: `uinfo:${tab}:${targetUserId}:${nextPage}` },
          { text: `${totalPages} ⏭`, callback_data: `uinfo:${tab}:${targetUserId}:${totalPages}` },
        ]
      : [
          { text: `📄 ${safePage}/${totalPages}`, callback_data: `uinfo:noop:${safePage}:${totalPages}` },
          { text: '🔄 Refresh', callback_data: `uinfo:${tab}:${targetUserId}:${safePage}` },
        ];

  const kb = [
    [
      { text: tab === 'overview' ? '【 Overview 】' : 'Overview', callback_data: `uinfo:overview:${targetUserId}:1` },
      { text: tab === 'activity' ? '【 Activity 】' : 'Activity', callback_data: `uinfo:activity:${targetUserId}:1` },
      { text: tab === 'ranking' ? '【 Ranking 】' : 'Ranking', callback_data: `uinfo:ranking:${targetUserId}:1` },
    ],
    [
      { text: tab === 'games' ? '【 Games 】' : 'Games', callback_data: `uinfo:games:${targetUserId}:1` },
      { text: tab === 'mod' ? '【 Mod History 】' : 'Mod History', callback_data: `uinfo:mod:${targetUserId}:1` },
      { text: tab === 'groups' ? '【 Groups 】' : 'Groups', callback_data: `uinfo:groups:${targetUserId}:1` },
    ],
    pagerRow,
    [
      { text: '🔄 Refresh', callback_data: `uinfo:${tab}:${targetUserId}:${safePage}` },
      { text: '🏠 Main Menu', callback_data: 'home:main' },
      { text: '✕ Close', callback_data: 'kui:close' },
    ],
  ];

  return { text: lines.join('\n'), currentPage: safePage, totalPages, replyMarkup: { inline_keyboard: kb } };
}
