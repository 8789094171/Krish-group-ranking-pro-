/**
 * KRISH GROUP RANKING PRO — Advanced Modules (Member + Whisper + Forum Topic)
 * Unified TypeScript implementation backed by PostgreSQL, Telegram Bot API & Firestore member_records.
 */
import { and, desc, eq, gte, sql } from 'drizzle-orm';
import { FieldValue } from 'firebase-admin/firestore';
import { db } from '../db/index.ts';
import { groupMembers, groups, groupUserStats, telegramUsers } from '../db/schema.ts';
import { adminFirestore } from '../lib/firebase-admin.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import { isAuthorizedTelegramAdmin } from './broadcast.ts';
import type { BroadcastCommandMessage, TelegramCallbackQuery } from './broadcast-commands.ts';
import { isBotOwner } from './group-removal-system.ts';
import {
  answerTelegramCallbackQuery,
  closeTelegramForumTopic,
  createTelegramForumTopic,
  deleteTelegramForumTopic,
  editTelegramMessageText,
  getTelegramChatAdministrators,
  getTelegramChatInfo,
  getTelegramChatMember,
  getTelegramChatMemberCount,
  isTelegramChatAdministrator,
  reopenTelegramForumTopic,
  sendTelegramMessage,
} from './telegram.ts';
import { handleWhisperCommand } from './whisper-system.ts';

export const WHISPER_PRO_COMMAND_NAMES = new Set<string>([
  // Member Management
  'membercount',
  'memberinfo',
  'onlinecount',
  // Whisper System
  'create',
  'list',
  'whisper',
  'lang',
  'whisperstats',
  'deletewhisper',
  'whispersystemaudit',
  'whisperhelp',
  'whisperprivacy',
  'whispercancel',
  // Forum Topic Management
  'topicinfo',
  'createtopic',
  'closetopic',
  'reopentopic',
  'deletetopic',
]);

const WHISPER_SYSTEM_COMMANDS = new Set<string>([
  'create',
  'list',
  'whisper',
  'cancel',
  'whispercancel',
  'lang',
  'whisperstats',
  'deletewhisper',
  'whispersystemaudit',
]);

async function isGroupAdminOrOwner(
  chatId: number | string,
  userId?: number,
  username?: string
): Promise<boolean> {
  if (!userId) return false;
  const [ownerOk, platformAdmin] = await Promise.all([
    isBotOwner(userId, username).catch(() => false),
    isAuthorizedTelegramAdmin(userId, username).catch(() => ({ authorized: false })),
  ]);
  if (ownerOk || platformAdmin.authorized) return true;
  const tgAdmin = await isTelegramChatAdministrator(chatId, userId).catch(() => ({ isAdmin: false }));
  return tgAdmin.isAdmin;
}

export async function recordMemberRecord(params: {
  chatId: number | string;
  user?: {
    id: number;
    is_bot?: boolean;
    first_name?: string;
    last_name?: string;
    username?: string;
  };
}): Promise<void> {
  const user = params.user;
  if (!user || user.is_bot) return;
  try {
    const fullName = [user.first_name, user.last_name].filter(Boolean).join(' ').trim() || 'Member';
    await adminFirestore
      .collection('member_records')
      .doc(`${params.chatId}_${user.id}`)
      .set(
        {
          chat_id: Number(params.chatId),
          user_id: user.id,
          name: fullName,
          username: user.username || '',
          last_seen: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
  } catch {
    // Non-blocking Firestore mirror; PostgreSQL remains primary source of truth
  }
}

function formatProCard(title: string, category: string, body: string, requester: string): string {
  return [
    '<blockquote>',
    '╭━━━━━━━━━━━━━━━━━━━━╮',
    `🏆 <b>${escapeHtml(title)}</b>`,
    '╰━━━━━━━━━━━━━━━━━━━━╯',
    '',
    `❖ ᴄᴀᴛᴇɢᴏʀʏ: <b>${escapeHtml(category)}</b>`,
    '',
    body,
    '',
    '━━━━━━━━━━━━━━━━━━━━',
    `👤 REQUESTED BY: <b>${escapeHtml(requester)}</b>`,
    '⚡ <b>POWERED BY KRISH</b>',
    '</blockquote>',
  ].join('\n');
}

export async function handleWhisperProCommand(params: {
  updateId: number;
  command: string;
  args: string[];
  rawArgsText: string;
  message: BroadcastCommandMessage;
  ensureGroupRegistered?: (chatId: string) => Promise<typeof groups.$inferSelect | null>;
}): Promise<{
  handled: boolean;
  failed?: boolean;
  reason: string;
  command: string;
  replyMessageId?: number;
}> {
  const cmd = params.command.toLowerCase();
  const message = params.message;
  const chatId = message.chat.id;
  const chatIdStr = String(chatId);
  const messageId = message.message_id;
  const isGroup = message.chat.type === 'group' || message.chat.type === 'supergroup';
  const replyToMessageId = isGroup ? messageId : undefined;
  const from = message.from;
  const requester =
    [from?.first_name, from?.last_name].filter(Boolean).join(' ').trim() ||
    from?.username ||
    'Member';

  if (WHISPER_SYSTEM_COMMANDS.has(cmd)) {
    return await handleWhisperCommand({
      command: cmd,
      args: params.args,
      rawArgsText: params.rawArgsText,
      message,
    });
  }

  if (cmd === 'whisperprivacy') {
    return await handleWhisperCommand({
      command: 'privacy',
      args: params.args,
      rawArgsText: params.rawArgsText,
      message,
    });
  }

  if (cmd === 'whisperhelp') {
    const text = formatProCard(
      'KRISH PRO — WHISPER, MEMBER & TOPIC GUIDE',
      'ADVANCED MODULES',
      [
        '<b>🔒 Whisper System:</b>',
        '• <code>/create @user &lt;msg&gt;</code> or <code>/whisper @user &lt;msg&gt;</code>',
        '• Reply to any member: <code>/whisper &lt;msg&gt;</code>',
        '• <code>/list</code> — View your created whispers &amp; tokens (in DM)',
        '• <code>/deletewhisper &lt;token&gt;</code> — Delete a whisper',
        '• <code>/whisperstats</code> · <code>/whisperprivacy</code> · <code>/lang</code> · <code>/whispercancel</code>',
        '',
        '<b>👥 Member Management:</b>',
        '• <code>/membercount</code> — Real Telegram total vs tracked members',
        '• <code>/members</code> — Group member summary &amp; counts',
        '• <code>/adminlist</code> — Live group owner &amp; administrators',
        '• <code>/memberinfo [reply|@user|id]</code> — Inspect real Telegram member profile',
        '• <code>/onlinecount</code> — Active members in last 15m, 24h &amp; 7d',
        '',
        '<b>🧵 Forum Topic Management:</b>',
        '• <code>/topicinfo</code> — Current forum &amp; thread metadata',
        '• <code>/createtopic &lt;name&gt;</code> · <code>/closetopic</code> · <code>/reopentopic</code> · <code>/deletetopic</code>',
      ].join('\n'),
      requester
    );
    const sent = await sendTelegramMessage({ chatId, replyToMessageId, parseMode: 'HTML', text });
    return {
      handled: true,
      failed: !sent.ok,
      reason: 'whisperhelp_shown',
      command: cmd,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  // ============================================================
  // MODULE 1 — MEMBER MANAGEMENT (/membercount, /memberinfo, /onlinecount)
  // ============================================================
  if (cmd === 'membercount') {
    if (!isGroup) {
      const sent = await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        text: formatProCard(
          'MEMBER COUNT',
          'MEMBER MANAGEMENT',
          '⚠️ Run <code>/membercount</code> inside a Telegram group or supergroup.',
          requester
        ),
      });
      return { handled: true, failed: !sent.ok, reason: 'membercount_group_required', command: cmd };
    }

    const [tgCountRes, adminsRes, groupRow] = await Promise.all([
      getTelegramChatMemberCount(chatId),
      getTelegramChatAdministrators(chatId),
      params.ensureGroupRegistered
        ? params.ensureGroupRegistered(chatIdStr).catch(() => null)
        : db
            .select()
            .from(groups)
            .where(eq(groups.telegramChatId, chatIdStr))
            .limit(1)
            .then((r) => r[0] ?? null),
    ]);

    const totalMembers = tgCountRes.ok ? tgCountRes.count : groupRow?.memberCount ?? 0;
    const adminCount = adminsRes.ok ? adminsRes.admins.length : 0;

    let knownPg = 0;
    if (groupRow) {
      const [cnt] = await db
        .select({ c: sql<number>`count(*)::int` })
        .from(groupMembers)
        .where(eq(groupMembers.groupId, groupRow.id));
      knownPg = cnt?.c ?? 0;
    }

    let knownFs = 0;
    try {
      const snap = await adminFirestore
        .collection('member_records')
        .where('chat_id', '==', Number(chatId))
        .count()
        .get();
      knownFs = snap.data().count;
    } catch {
      knownFs = 0;
    }

    const knownTotal = Math.max(knownPg, knownFs);
    const text = formatProCard(
      `MEMBER COUNT — ${message.chat.title || 'GROUP'}`,
      'MEMBER MANAGEMENT',
      [
        `📊 <b>Telegram Reports:</b> <b>${totalMembers.toLocaleString()}</b> total members`,
        `🛡️ <b>Group Administrators:</b> <b>${adminCount}</b>`,
        `🗂️ <b>Known to Bot:</b> <b>${knownTotal.toLocaleString()}</b> member${knownTotal === 1 ? '' : 's'}`,
        '',
        '<i>Telegram Bot API does not expose silent/lurking members until they message or join while the bot is present.</i>',
      ].join('\n'),
      requester
    );
    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId,
      parseMode: 'HTML',
      text,
      replyMarkup: {
        inline_keyboard: [
          [
            { text: '🔄 Refresh Count', callback_data: `wp:mc:${chatId}` },
            { text: '🟢 Online Activity', callback_data: `wp:oc:${chatId}` },
          ],
        ],
      },
    });
    return {
      handled: true,
      failed: !sent.ok,
      reason: 'membercount_shown',
      command: cmd,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  if (cmd === 'onlinecount') {
    if (!isGroup) {
      const sent = await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        text: formatProCard(
          'ONLINE ACTIVITY',
          'MEMBER MANAGEMENT',
          '⚠️ Run <code>/onlinecount</code> inside a Telegram group.',
          requester
        ),
      });
      return { handled: true, failed: !sent.ok, reason: 'onlinecount_group_required', command: cmd };
    }

    const groupRow = params.ensureGroupRegistered
      ? await params.ensureGroupRegistered(chatIdStr).catch(() => null)
      : await db
          .select()
          .from(groups)
          .where(eq(groups.telegramChatId, chatIdStr))
          .limit(1)
          .then((r) => r[0] ?? null);

    const now = Date.now();
    const min15Ago = new Date(now - 15 * 60_000);
    const dayAgo = new Date(now - 24 * 3600_000);
    const weekAgo = new Date(now - 7 * 86400_000);

    let active15m = 0;
    let active24h = 0;
    let active7d = 0;
    let totalKnown = 0;
    let recentNames: string[] = [];

    if (groupRow) {
      const [c15, c24, c7, cTotal, recentRows] = await Promise.all([
        db
          .select({ c: sql<number>`count(*)::int` })
          .from(groupUserStats)
          .where(and(eq(groupUserStats.groupId, groupRow.id), gte(groupUserStats.lastActiveAt, min15Ago))),
        db
          .select({ c: sql<number>`count(*)::int` })
          .from(groupUserStats)
          .where(and(eq(groupUserStats.groupId, groupRow.id), gte(groupUserStats.lastActiveAt, dayAgo))),
        db
          .select({ c: sql<number>`count(*)::int` })
          .from(groupUserStats)
          .where(and(eq(groupUserStats.groupId, groupRow.id), gte(groupUserStats.lastActiveAt, weekAgo))),
        db
          .select({ c: sql<number>`count(*)::int` })
          .from(groupUserStats)
          .where(eq(groupUserStats.groupId, groupRow.id)),
        db
          .select({
            firstName: groupUserStats.firstName,
            lastName: groupUserStats.lastName,
            username: groupUserStats.username,
          })
          .from(groupUserStats)
          .where(and(eq(groupUserStats.groupId, groupRow.id), gte(groupUserStats.lastActiveAt, dayAgo)))
          .orderBy(desc(groupUserStats.lastActiveAt))
          .limit(5),
      ]);
      active15m = c15[0]?.c ?? 0;
      active24h = c24[0]?.c ?? 0;
      active7d = c7[0]?.c ?? 0;
      totalKnown = cTotal[0]?.c ?? 0;
      recentNames = recentRows.map((r) => {
        const name = [r.firstName, r.lastName].filter(Boolean).join(' ').trim() || 'Member';
        return `${escapeHtml(name)}${r.username ? ` (@${escapeHtml(r.username)})` : ''}`;
      });
    }

    const lines = [
      `🟢 <b>Active (last 15 min):</b> <b>${active15m}</b>`,
      `📅 <b>Active (last 24 hours):</b> <b>${active24h}</b>`,
      `📆 <b>Active (last 7 days):</b> <b>${active7d}</b>`,
      `🗂️ <b>Total Ranked &amp; Tracked:</b> <b>${totalKnown}</b>`,
    ];
    if (recentNames.length > 0) {
      lines.push('', '<b>Recently Active Members:</b>', ...recentNames.map((n, i) => `${i + 1}. ${n}`));
    }

    const text = formatProCard(
      `ONLINE ACTIVITY — ${message.chat.title || 'GROUP'}`,
      'MEMBER MANAGEMENT',
      lines.join('\n'),
      requester
    );
    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId,
      parseMode: 'HTML',
      text,
      replyMarkup: {
        inline_keyboard: [[{ text: '🔄 Refresh Activity', callback_data: `wp:oc:${chatId}` }]],
      },
    });
    return {
      handled: true,
      failed: !sent.ok,
      reason: 'onlinecount_shown',
      command: cmd,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  if (cmd === 'memberinfo') {
    let targetUserId: string | null = null;
    let targetDisplay = '';
    let targetUsername: string | null = null;

    const replied = message.reply_to_message?.from;
    const rawArg = params.args[0]?.trim() || '';

    if (replied?.id) {
      targetUserId = String(replied.id);
      targetDisplay = [replied.first_name, replied.last_name].filter(Boolean).join(' ').trim() || 'Member';
      targetUsername = replied.username || null;
    } else if (/^\d{3,20}$/.test(rawArg)) {
      targetUserId = rawArg;
    } else if (rawArg.startsWith('@') && rawArg.length > 2) {
      const clean = rawArg.slice(1).toLowerCase();
      const [uRow] = await db
        .select()
        .from(telegramUsers)
        .where(sql`lower(${telegramUsers.username}) = ${clean}`)
        .limit(1);
      if (uRow) {
        targetUserId = uRow.telegramUserId;
        targetDisplay = [uRow.firstName, uRow.lastName].filter(Boolean).join(' ').trim() || clean;
        targetUsername = uRow.username || clean;
      } else {
        const [mRow] = await db
          .select()
          .from(groupMembers)
          .where(sql`lower(${groupMembers.username}) = ${clean}`)
          .limit(1);
        if (mRow) {
          targetUserId = mRow.telegramUserId;
          targetDisplay = [mRow.firstName, mRow.lastName].filter(Boolean).join(' ').trim() || clean;
          targetUsername = mRow.username || clean;
        }
      }
    } else if (!rawArg && from?.id) {
      targetUserId = String(from.id);
      targetDisplay = requester;
      targetUsername = from.username || null;
    }

    if (!targetUserId) {
      const sent = await sendTelegramMessage({
        chatId,
        replyToMessageId,
        parseMode: 'HTML',
        text: formatProCard(
          'MEMBER INFO',
          'MEMBER MANAGEMENT',
          '⚠️ <b>Usage:</b> Reply to a member or pass <code>/memberinfo @username</code> or <code>/memberinfo &lt;user_id&gt;</code>.',
          requester
        ),
      });
      return { handled: true, failed: !sent.ok, reason: 'memberinfo_usage', command: cmd };
    }

    let tgStatus = 'Unknown';
    if (isGroup) {
      const mRes = await getTelegramChatMember(chatId, targetUserId);
      if (mRes.ok && mRes.member) {
        tgStatus = mRes.member.status.toUpperCase();
        const u = mRes.member.user;
        targetDisplay = [u.first_name].filter(Boolean).join(' ').trim() || targetDisplay || `User ${targetUserId}`;
        targetUsername = u.username || targetUsername;
      }
    }

    const [statsRow] = await db
      .select({
        messages: sql<number>`coalesce(sum(${groupUserStats.messagesCount}), 0)::int`,
        rankPts: sql<number>`coalesce(sum(${groupUserStats.rankingPoints}), 0)::int`,
        gamePts: sql<number>`coalesce(sum(${groupUserStats.gamePoints}), 0)::int`,
        groupsCnt: sql<number>`count(distinct ${groupUserStats.groupId})::int`,
      })
      .from(groupUserStats)
      .where(eq(groupUserStats.telegramUserId, targetUserId));

    const text = formatProCard(
      'MEMBER PROFILE INSPECTOR',
      'MEMBER MANAGEMENT',
      [
        `• Name: <b>${escapeHtml(targetDisplay || `User ${targetUserId}`)}</b>`,
        targetUsername ? `• Username: @${escapeHtml(targetUsername)}` : '• Username: <i>None</i>',
        `• Telegram ID: <code>${escapeHtml(targetUserId)}</code>`,
        isGroup ? `• Group Status: <b>${escapeHtml(tgStatus)}</b>` : '',
        `• Messages Tracked: <b>${(statsRow?.messages ?? 0).toLocaleString()}</b>`,
        `• Total Points: <b>${((statsRow?.rankPts ?? 0) + (statsRow?.gamePts ?? 0)).toLocaleString()}</b> (Rank: ${statsRow?.rankPts ?? 0} · Game: ${statsRow?.gamePts ?? 0})`,
        `• Active Groups: <b>${statsRow?.groupsCnt ?? 0}</b>`,
      ]
        .filter(Boolean)
        .join('\n'),
      requester
    );
    const sent = await sendTelegramMessage({ chatId, replyToMessageId, parseMode: 'HTML', text });
    return {
      handled: true,
      failed: !sent.ok,
      reason: 'memberinfo_shown',
      command: cmd,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  // ============================================================
  // MODULE 3 — FORUM TOPIC MANAGEMENT
  // ============================================================
  const threadId = (message as { message_thread_id?: number }).message_thread_id;

  if (cmd === 'topicinfo') {
    if (!isGroup) {
      const sent = await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        text: formatProCard('FORUM TOPIC INFO', 'TOPIC MANAGEMENT', '⚠️ Run <code>/topicinfo</code> inside a forum supergroup.', requester),
      });
      return { handled: true, failed: !sent.ok, reason: 'topicinfo_group_required', command: cmd };
    }

    const chatInfo = await getTelegramChatInfo(chatId);
    const isForum = chatInfo.ok ? Boolean(chatInfo.chat.is_forum) : false;
    const text = formatProCard(
      'FORUM TOPIC INFO',
      'TOPIC MANAGEMENT',
      [
        `• Group: <b>${escapeHtml(message.chat.title || chatIdStr)}</b>`,
        `• Forum Mode Enabled: <b>${isForum ? 'YES ✅' : 'NO ❌'}</b>`,
        `• Current Thread ID: <code>${threadId ?? 'General / Main Chat'}</code>`,
        '',
        '<b>Topic Commands (Admin):</b>',
        '• <code>/createtopic &lt;name&gt;</code> — Create new forum topic',
        '• <code>/closetopic</code> · <code>/reopentopic</code> · <code>/deletetopic</code> (run inside topic)',
      ].join('\n'),
      requester
    );
    const sent = await sendTelegramMessage({ chatId, replyToMessageId, parseMode: 'HTML', text });
    return { handled: true, failed: !sent.ok, reason: 'topicinfo_shown', command: cmd };
  }

  if (['createtopic', 'closetopic', 'reopentopic', 'deletetopic'].includes(cmd)) {
    if (!isGroup) {
      const sent = await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        text: formatProCard('TOPIC MANAGEMENT', 'FORUM TOPICS', `⚠️ Run <code>/${escapeHtml(cmd)}</code> inside a forum supergroup.`, requester),
      });
      return { handled: true, failed: !sent.ok, reason: 'topic_group_required', command: cmd };
    }

    const allowed = await isGroupAdminOrOwner(chatId, from?.id, from?.username);
    if (!allowed) {
      const sent = await sendTelegramMessage({
        chatId,
        replyToMessageId,
        parseMode: 'HTML',
        text: formatProCard(
          'PERMISSION DENIED',
          'FORUM TOPICS',
          `🚫 Only <b>Group Administrators</b> (with Manage Topics permission) can run <code>/${escapeHtml(cmd)}</code>.`,
          requester
        ),
      });
      return { handled: true, failed: !sent.ok, reason: 'topic_admin_required', command: cmd };
    }

    if (cmd === 'createtopic') {
      const topicName = params.rawArgsText.trim();
      if (!topicName) {
        const sent = await sendTelegramMessage({
          chatId,
          replyToMessageId,
          parseMode: 'HTML',
          text: formatProCard('CREATE TOPIC', 'FORUM TOPICS', '⚠️ <b>Usage:</b> <code>/createtopic &lt;Topic Name&gt;</code>', requester),
        });
        return { handled: true, failed: !sent.ok, reason: 'createtopic_usage', command: cmd };
      }
      const created = await createTelegramForumTopic({ chatId, name: topicName });
      const text = created.ok
        ? formatProCard(
            'FORUM TOPIC CREATED',
            'FORUM TOPICS',
            `✅ Topic <b>${escapeHtml(created.name)}</b> created!\n• Thread ID: <code>${created.messageThreadId}</code>`,
            requester
          )
        : formatProCard(
            'TOPIC CREATION FAILED',
            'FORUM TOPICS',
            `❌ ${escapeHtml(created.error)}\n<i>Ensure Topics are enabled in Group Settings and the bot has Manage Topics permission.</i>`,
            requester
          );
      const sent = await sendTelegramMessage({ chatId, replyToMessageId, parseMode: 'HTML', text });
      return { handled: true, failed: !sent.ok, reason: created.ok ? 'createtopic_ok' : 'createtopic_failed', command: cmd };
    }

    if (!threadId) {
      const sent = await sendTelegramMessage({
        chatId,
        replyToMessageId,
        parseMode: 'HTML',
        text: formatProCard(
          'TOPIC THREAD REQUIRED',
          'FORUM TOPICS',
          `⚠️ Run <code>/${escapeHtml(cmd)}</code> directly inside the forum topic you want to modify.`,
          requester
        ),
      });
      return { handled: true, failed: !sent.ok, reason: 'topic_thread_missing', command: cmd };
    }

    const res =
      cmd === 'closetopic'
        ? await closeTelegramForumTopic({ chatId, messageThreadId: threadId })
        : cmd === 'reopentopic'
        ? await reopenTelegramForumTopic({ chatId, messageThreadId: threadId })
        : await deleteTelegramForumTopic({ chatId, messageThreadId: threadId });

    const label = cmd === 'closetopic' ? 'Closed' : cmd === 'reopentopic' ? 'Reopened' : 'Deleted';
    const text = res.ok
      ? formatProCard(`TOPIC ${label.toUpperCase()}`, 'FORUM TOPICS', `✅ Forum topic thread <code>${threadId}</code> has been <b>${label}</b>.`, requester)
      : formatProCard('TOPIC ACTION FAILED', 'FORUM TOPICS', `❌ ${escapeHtml(res.error)}`, requester);
    const sent = await sendTelegramMessage({ chatId, replyToMessageId, parseMode: 'HTML', text });
    return { handled: true, failed: !sent.ok, reason: res.ok ? `${cmd}_ok` : `${cmd}_failed`, command: cmd };
  }

  return { handled: false, reason: 'unknown_whisper_pro_command', command: cmd };
}

export async function handleWhisperProCallbackQuery(
  callback: TelegramCallbackQuery
): Promise<{ handled: boolean; reason: string }> {
  const data = callback.data || '';
  if (!data.startsWith('wp:')) {
    return { handled: false, reason: 'not_wp_callback' };
  }
  const chatId = callback.message?.chat.id;
  const messageId = callback.message?.message_id;
  if (!chatId || !messageId) {
    await answerTelegramCallbackQuery(callback.id, 'Invalid context.', true);
    return { handled: true, reason: 'wp_no_context' };
  }

  const parts = data.split(':');
  const action = parts[1];

  if (action === 'mc') {
    const [tgCountRes, adminsRes] = await Promise.all([
      getTelegramChatMemberCount(chatId),
      getTelegramChatAdministrators(chatId),
    ]);
    const totalMembers = tgCountRes.ok ? tgCountRes.count : 0;
    const adminCount = adminsRes.ok ? adminsRes.admins.length : 0;
    const requester = callback.from.first_name || callback.from.username || 'Member';
    const chatTitle = (callback.message?.chat as { title?: string } | undefined)?.title || 'GROUP';
    const text = formatProCard(
      `MEMBER COUNT — ${chatTitle}`,
      'MEMBER MANAGEMENT',
      [
        `📊 <b>Telegram Reports:</b> <b>${totalMembers.toLocaleString()}</b> total members`,
        `🛡️ <b>Group Administrators:</b> <b>${adminCount}</b>`,
        `🔄 <b>Refreshed:</b> <code>${new Date().toISOString().slice(11, 19)} UTC</code>`,
      ].join('\n'),
      requester
    );
    await editTelegramMessageText({
      chatId,
      messageId,
      parseMode: 'HTML',
      text,
      replyMarkup: {
        inline_keyboard: [
          [
            { text: '🔄 Refresh Count', callback_data: `wp:mc:${chatId}` },
            { text: '🟢 Online Activity', callback_data: `wp:oc:${chatId}` },
          ],
        ],
      },
    });
    await answerTelegramCallbackQuery(callback.id, 'Member count refreshed!');
    return { handled: true, reason: 'wp_mc_refreshed' };
  }

  if (action === 'oc') {
    const chatIdStr = String(chatId);
    const [groupRow] = await db.select().from(groups).where(eq(groups.telegramChatId, chatIdStr)).limit(1);
    const now = Date.now();
    let active15m = 0;
    let active24h = 0;
    let active7d = 0;
    if (groupRow) {
      const [c15, c24, c7] = await Promise.all([
        db.select({ c: sql<number>`count(*)::int` }).from(groupUserStats).where(and(eq(groupUserStats.groupId, groupRow.id), gte(groupUserStats.lastActiveAt, new Date(now - 15 * 60_000)))),
        db.select({ c: sql<number>`count(*)::int` }).from(groupUserStats).where(and(eq(groupUserStats.groupId, groupRow.id), gte(groupUserStats.lastActiveAt, new Date(now - 24 * 3600_000)))),
        db.select({ c: sql<number>`count(*)::int` }).from(groupUserStats).where(and(eq(groupUserStats.groupId, groupRow.id), gte(groupUserStats.lastActiveAt, new Date(now - 7 * 86400_000)))),
      ]);
      active15m = c15[0]?.c ?? 0;
      active24h = c24[0]?.c ?? 0;
      active7d = c7[0]?.c ?? 0;
    }
    const requester = callback.from.first_name || callback.from.username || 'Member';
    const chatTitle = (callback.message?.chat as { title?: string } | undefined)?.title || 'GROUP';
    const text = formatProCard(
      `ONLINE ACTIVITY — ${chatTitle}`,
      'MEMBER MANAGEMENT',
      [
        `🟢 <b>Active (last 15 min):</b> <b>${active15m}</b>`,
        `📅 <b>Active (last 24 hours):</b> <b>${active24h}</b>`,
        `📆 <b>Active (last 7 days):</b> <b>${active7d}</b>`,
        `🔄 <b>Refreshed:</b> <code>${new Date().toISOString().slice(11, 19)} UTC</code>`,
      ].join('\n'),
      requester
    );
    await editTelegramMessageText({
      chatId,
      messageId,
      parseMode: 'HTML',
      text,
      replyMarkup: {
        inline_keyboard: [[{ text: '🔄 Refresh Activity', callback_data: `wp:oc:${chatId}` }]],
      },
    });
    await answerTelegramCallbackQuery(callback.id, 'Online activity refreshed!');
    return { handled: true, reason: 'wp_oc_refreshed' };
  }

  await answerTelegramCallbackQuery(callback.id);
  return { handled: true, reason: 'wp_handled' };
}
