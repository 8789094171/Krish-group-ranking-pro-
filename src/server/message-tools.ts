import { and, desc, eq, ilike, ne, sql } from 'drizzle-orm';
import { db, withDbRetry } from '../db/index.ts';
import {
  activityEvents,
  autoDeleteRules,
  groupKeywords,
  groups,
  moderationLogs,
  retainedMessages,
} from '../db/schema.ts';
import { formatUniversalBlockquoteReply, escapeReplyHtml } from './bot-reply-formatter.ts';
import { isAuthorizedTelegramAdmin } from './broadcast.ts';
import {
  getCachedGroupKeywords,
  getOrCreateGroupMessagePolicy,
  invalidateGroupKeywordsCache,
  logModerationAction,
  markRetainedMessageDeleted,
  recordRetainedMessage,
  updateGroupMessagePolicy,
} from './message-retention.ts';
import { normalizeSafeKeyword } from './message-retention-utils.ts';
import {
  copyTelegramMessage,
  deleteTelegramMessage,
  editTelegramMessageText,
  forwardTelegramMessage,
  getVerifiedBotInfo,
  isTelegramChatAdministrator,
  sendTelegramMessage,
  setTelegramChatPermissions,
} from './telegram.ts';

export const MESSAGE_TOOL_COMMAND_NAMES = new Set<string>([
  // Message Management (12)
  'reply',
  'quote',
  'msginfo',
  'searchmsg',
  'editmsg',
  'delmsg',
  'msgstats',
  'msgcount',
  'msgclean',
  'msghistory',
  'forwardmsg',
  'copymessage',
  // Auto Message System (7 - autodelete also in auto-delete.ts; these 6 live here + autoclean alias)
  'setdeletetime',
  'autoclean',
  'cleanservice',
  'cleanedited',
  'cleanlinks',
  'cleanbio',
  // Keyword System (10)
  'keyword',
  'addkeyword',
  'delkeyword',
  'keywordlist',
  'keywordsearch',
  'autoresp',
  'delautoresp',
  'autoresplist',
  'wordfilter',
  'badword',
  // Message Formatting (10)
  'bold',
  'italic',
  'underline',
  'strike',
  'mono',
  'spoiler',
  'code',
  'linktext',
  'markdown',
  'textstyle',
  // Message Moderation (3 here + antispam/antilink/antiflood/slowmode synced)
  'lockmessages',
  'unlockmessages',
  'messageaudit',
]);

async function canAdminModerateGroup(params: {
  chatId: number;
  userId?: number;
  username?: string;
}): Promise<{ allowed: boolean; isPlatformAdmin: boolean }> {
  const plat = await isAuthorizedTelegramAdmin(params.userId, params.username);
  if (plat.authorized) return { allowed: true, isPlatformAdmin: true };
  if (!params.userId) return { allowed: false, isPlatformAdmin: false };
  const tgAdmin = await isTelegramChatAdministrator(params.chatId, params.userId);
  return { allowed: tgAdmin.isAdmin, isPlatformAdmin: false };
}

function parseDurationSeconds(input: string): number | null {
  const clean = input.trim().toLowerCase();
  if (!clean) return null;
  if (clean === 'off' || clean === '0') return 0;
  const m = clean.match(/^(\d+)(s|m|h)?$/);
  if (!m) return null;
  const val = parseInt(m[1], 10);
  if (!Number.isFinite(val) || val < 0) return null;
  const unit = m[2] || 's';
  if (unit === 'h') return val * 3600;
  if (unit === 'm') return val * 60;
  return val;
}

export async function handleMessageToolCommand(params: {
  command: string;
  args: string[];
  rawArgsText: string;
  chat: { id: number; type: string; title?: string };
  from: { id: number; first_name?: string; last_name?: string; username?: string };
  messageId: number;
  replyToMessage?: {
    message_id?: number;
    from?: { id: number; is_bot?: boolean; first_name?: string; last_name?: string; username?: string };
    text?: string;
    caption?: string;
    date?: number;
  };
  isGroup: boolean;
  ensureGroupRegistered: (chatId: string) => Promise<typeof groups.$inferSelect | null>;
}): Promise<{ handled: boolean; reason: string; command: string; replyMessageId?: number }> {
  const { command, args, rawArgsText, chat, from, messageId, replyToMessage, isGroup, ensureGroupRegistered } =
    params;
  const chatId = chat.id;
  const chatIdStr = String(chatId);
  const userName = [from.first_name, from.last_name].filter(Boolean).join(' ') || from.username || 'User';
  const groupName = chat.title || (isGroup ? 'Group Chat' : 'Private Chat');

  const wrapReply = (
    resultContent: string,
    status = 'SUCCESS',
    theme: 'utility' | 'group' | 'error' | 'statistics' | 'settings' = 'utility'
  ) =>
    formatUniversalBlockquoteReply({
      commandName: command,
      userName,
      groupName,
      resultContent,
      status,
      theme,
    });

  const sendTracked = async (
    text: string,
    replyTo?: number
  ): Promise<{ ok: boolean; messageId?: number }> => {
    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId: replyTo ?? messageId,
      parseMode: 'HTML',
      text,
    });
    if (sent.ok && isGroup) {
      const grp = await ensureGroupRegistered(chatIdStr).catch(() => null);
      await recordRetainedMessage({
        groupId: grp?.id ?? null,
        telegramChatId: chatIdStr,
        telegramMessageId: sent.messageId,
        sentByBot: true,
        senderIsAdmin: true,
        senderName: 'KRISH GROUP RANKING PRO',
        messageType: 'text',
        textContent: text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
      });
    }
    return sent.ok ? { ok: true, messageId: sent.messageId } : { ok: false };
  };

  switch (command) {
    // ============================================================
    // 1. MESSAGE MANAGEMENT
    // ============================================================
    case 'reply': {
      const text = rawArgsText.trim();
      const targetText = replyToMessage?.text || replyToMessage?.caption || '';
      if (!text && !targetText) {
        await sendTracked(
          wrapReply('⚠️ <b>Usage:</b> Reply to a message or provide text: <code>/reply &lt;text&gt;</code>', 'USAGE', 'utility')
        );
        return { handled: true, reason: 'reply_usage', command };
      }
      const content = [
        text ? `💬 <b>Reply:</b> ${escapeReplyHtml(text)}` : '',
        targetText ? `📌 <b>Quoted:</b> <i>${escapeReplyHtml(targetText.slice(0, 300))}</i>` : '',
        replyToMessage?.from
          ? `👤 <b>Original Sender:</b> ${escapeReplyHtml(replyToMessage.from.first_name || 'Member')}`
          : '',
      ]
        .filter(Boolean)
        .join('\n');
      const sent = await sendTracked(wrapReply(content, 'SUCCESS', 'utility'), replyToMessage?.message_id || messageId);
      return { handled: true, reason: 'reply_executed', command, replyMessageId: sent.messageId };
    }

    case 'quote': {
      const text = rawArgsText.trim() || replyToMessage?.text || replyToMessage?.caption || '';
      if (!text) {
        await sendTracked(
          wrapReply('⚠️ <b>Usage:</b> Reply to a message with <code>/quote</code> or pass <code>/quote &lt;text&gt;</code>.', 'USAGE', 'utility')
        );
        return { handled: true, reason: 'quote_usage', command };
      }
      const author = replyToMessage?.from
        ? [replyToMessage.from.first_name, replyToMessage.from.last_name].filter(Boolean).join(' ') || 'Member'
        : userName;
      const content = [
        `💬 <i>“${escapeReplyHtml(text.slice(0, 1200))}”</i>`,
        `— <b>${escapeReplyHtml(author)}</b>`,
      ].join('\n');
      const sent = await sendTracked(wrapReply(content, 'QUOTED', 'utility'));
      return { handled: true, reason: 'quote_executed', command, replyMessageId: sent.messageId };
    }

    case 'msginfo': {
      const targetMsgId = replyToMessage?.message_id || messageId;
      const targetSender = replyToMessage?.from || from;
      const senderName = [targetSender.first_name, targetSender.last_name].filter(Boolean).join(' ') || 'Unknown';
      const senderId = targetSender.id ? String(targetSender.id) : String(from.id);
      const dateEpoch = replyToMessage?.date || Math.floor(Date.now() / 1000);
      const dateStr = new Date(dateEpoch * 1000).toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
      const [retained] = await db
        .select()
        .from(retainedMessages)
        .where(and(eq(retainedMessages.telegramChatId, chatIdStr), eq(retainedMessages.telegramMessageId, targetMsgId)))
        .limit(1);

      const content = [
        `🆔 <b>Message ID:</b> <code>${targetMsgId}</code>`,
        `💬 <b>Chat ID:</b> <code>${chatId}</code> (${escapeReplyHtml(chat.type)})`,
        `👤 <b>Sender:</b> <b>${escapeReplyHtml(senderName)}</b> (<code>${senderId}</code>)${targetSender.username ? ` @${escapeReplyHtml(targetSender.username)}` : ''}`,
        `📅 <b>Timestamp:</b> <code>${dateStr}</code>`,
        `🤖 <b>Bot Sent:</b> <b>${retained?.sentByBot || replyToMessage?.from?.is_bot ? 'Yes (Editable by Bot)' : 'No (User message)'}</b>`,
        `📦 <b>Retained in DB:</b> <b>${retained ? `Yes (Edited ${retained.editCount}×)` : 'Observed live'}</b>`,
      ].join('\n');
      const sent = await sendTracked(wrapReply(content, 'INFO', 'utility'));
      return { handled: true, reason: 'msginfo_executed', command, replyMessageId: sent.messageId };
    }

    case 'searchmsg': {
      const keyword = rawArgsText.trim();
      if (!keyword) {
        await sendTracked(
          wrapReply('⚠️ <b>Usage:</b> <code>/searchmsg &lt;keyword&gt;</code>\n<i>Searches only messages collected and retained by KRISH GROUP RANKING PRO while active in this chat.</i>', 'USAGE', 'utility')
        );
        return { handled: true, reason: 'searchmsg_usage', command };
      }

      const matches = await withDbRetry(() =>
        db
          .select()
          .from(retainedMessages)
          .where(
            and(
              eq(retainedMessages.telegramChatId, chatIdStr),
              eq(retainedMessages.isDeleted, false),
              ilike(retainedMessages.textContent, `%${keyword}%`)
            )
          )
          .orderBy(desc(retainedMessages.createdAt))
          .limit(8)
      );

      const content =
        matches.length === 0
          ? [
              `🔍 <b>Retained Message Search:</b> <code>${escapeReplyHtml(keyword)}</code>`,
              '• <b>0</b> matching retained messages found in this chat.',
              '<i>Scope: Searches only messages observed and retained while the bot was active here.</i>',
            ].join('\n')
          : [
              `🔍 <b>Retained Message Search (${matches.length} match${matches.length === 1 ? '' : 'es'}):</b> <code>${escapeReplyHtml(keyword)}</code>`,
              '',
              ...matches.map((m) => {
                const ts = new Date(m.createdAt).toISOString().slice(5, 16).replace('T', ' ');
                const snippet = (m.textContent || '').replace(/\s+/g, ' ').slice(0, 70);
                return `• <code>#${m.telegramMessageId}</code> [${ts}] <b>${escapeReplyHtml(m.senderName || 'Member')}</b>: ${escapeReplyHtml(snippet)}`;
              }),
              '',
              '<i>Scope: Retained bot-observed messages only.</i>',
            ].join('\n');

      const sent = await sendTracked(wrapReply(content, 'SEARCH', 'statistics'));
      return { handled: true, reason: 'searchmsg_executed', command, replyMessageId: sent.messageId };
    }

    case 'editmsg': {
      const newText = rawArgsText.trim();
      const targetMsgId = replyToMessage?.message_id;
      if (!newText || !targetMsgId) {
        await sendTracked(
          wrapReply('⚠️ <b>Usage:</b> Reply to a <b>bot-sent message</b> with <code>/editmsg &lt;new text&gt;</code>.\n<i>Telegram Bot API only allows bots to edit their own messages.</i>', 'USAGE', 'error')
        );
        return { handled: true, reason: 'editmsg_usage', command };
      }

      const botInfo = await getVerifiedBotInfo();
      const [retained] = await db
        .select()
        .from(retainedMessages)
        .where(and(eq(retainedMessages.telegramChatId, chatIdStr), eq(retainedMessages.telegramMessageId, targetMsgId)))
        .limit(1);

      const isBotSender =
        Boolean(retained?.sentByBot) ||
        Boolean(replyToMessage?.from?.is_bot && (!botInfo?.id || replyToMessage.from.id === botInfo.id));

      if (!isBotSender) {
        await sendTracked(
          wrapReply(
            `⛔ <b>Telegram API Restriction:</b> Message <code>#${targetMsgId}</code> was sent by a user or another bot. Telegram only permits bots to edit their own messages.`,
            'RESTRICTED',
            'error'
          )
        );
        return { handled: true, reason: 'editmsg_not_bot_message', command };
      }

      const formattedBody = formatUniversalBlockquoteReply({
        commandName: 'editmsg',
        userName,
        groupName,
        resultContent: escapeReplyHtml(newText),
        status: 'EDITED',
        theme: 'utility',
      });

      const ok = await editTelegramMessageText({
        chatId,
        messageId: targetMsgId,
        parseMode: 'HTML',
        text: formattedBody,
      });

      if (ok) {
        await db
          .update(retainedMessages)
          .set({
            textContent: newText.slice(0, 4000),
            isEdited: true,
            editCount: sql`${retainedMessages.editCount} + 1`,
            updatedAt: new Date(),
          })
          .where(and(eq(retainedMessages.telegramChatId, chatIdStr), eq(retainedMessages.telegramMessageId, targetMsgId)));
      }

      const sent = await sendTracked(
        wrapReply(
          ok
            ? `✅ Updated bot message <code>#${targetMsgId}</code>.`
            : `⚠️ Telegram rejected editing message <code>#${targetMsgId}</code>.`,
          ok ? 'SUCCESS' : 'FAILED',
          ok ? 'utility' : 'error'
        )
      );
      return { handled: true, reason: 'editmsg_executed', command, replyMessageId: sent.messageId };
    }

    case 'delmsg': {
      if (isGroup) {
        const perm = await canAdminModerateGroup({ chatId, userId: from.id, username: from.username });
        if (!perm.allowed) {
          await sendTracked(wrapReply('⛔ Group administrator permission is required to use <code>/delmsg</code>.', 'DENIED', 'error'));
          return { handled: true, reason: 'delmsg_denied', command };
        }
      }
      const targetId = replyToMessage?.message_id;
      if (!targetId) {
        await sendTracked(wrapReply('⚠️ Reply to the message you want to delete with <code>/delmsg</code>.', 'USAGE', 'utility'));
        return { handled: true, reason: 'delmsg_usage', command };
      }
      const grp = isGroup ? await ensureGroupRegistered(chatIdStr) : null;
      if (isGroup && grp && !grp.canDeleteMessages) {
        await sendTracked(wrapReply('⚠️ Grant this bot the <b>Delete Messages</b> admin permission first.', 'PERMISSION', 'error'));
        return { handled: true, reason: 'delmsg_no_bot_perm', command };
      }
      const delRes = await deleteTelegramMessage({ chatId, messageId: targetId });
      if (delRes.ok) {
        await markRetainedMessageDeleted(chatIdStr, targetId);
        await logModerationAction({
          groupId: grp?.id ?? null,
          telegramChatId: chatIdStr,
          action: 'delmsg',
          telegramMessageId: targetId,
          actorTelegramId: String(from.id),
          actorName: userName,
          reason: 'Manual /delmsg deletion',
        });
      }
      const sent = await sendTracked(
        wrapReply(
          delRes.ok
            ? `🗑️ Deleted message <code>#${targetId}</code>.`
            : `⚠️ Deletion failed: ${escapeReplyHtml(delRes.error)}`,
          delRes.ok ? 'DELETED' : 'FAILED',
          delRes.ok ? 'utility' : 'error'
        )
      );
      return { handled: true, reason: 'delmsg_executed', command, replyMessageId: sent.messageId };
    }

    case 'msgstats':
    case 'msgcount': {
      const [retCounts] = await db
        .select({
          totalRetained: sql<number>`count(*)::int`,
          activeMessages: sql<number>`count(*) filter (where ${retainedMessages.isDeleted} = false)::int`,
          deletedMessages: sql<number>`count(*) filter (where ${retainedMessages.isDeleted} = true)::int`,
          editedMessages: sql<number>`count(*) filter (where ${retainedMessages.isEdited} = true)::int`,
          linksDetected: sql<number>`count(*) filter (where ${retainedMessages.hasLink} = true)::int`,
          uniqueSenders: sql<number>`count(distinct ${retainedMessages.senderTelegramId})::int`,
        })
        .from(retainedMessages)
        .where(eq(retainedMessages.telegramChatId, chatIdStr));

      const [evCounts] = await db
        .select({
          verifiedEvents: sql<number>`count(*) filter (where ${activityEvents.isAccepted} = true)::int`,
          rejectedEvents: sql<number>`count(*) filter (where ${activityEvents.isAccepted} = false)::int`,
        })
        .from(activityEvents)
        .where(eq(activityEvents.telegramChatId, chatIdStr));

      const content =
        command === 'msgcount'
          ? [
              `🔢 <b>Retained Message Count — ${escapeReplyHtml(groupName)}</b>`,
              `• Active Retained Messages: <b>${(retCounts?.activeMessages ?? 0).toLocaleString()}</b>`,
              `• Total Observed Messages: <b>${(retCounts?.totalRetained ?? 0).toLocaleString()}</b>`,
              `• Deleted / Cleaned: <b>${(retCounts?.deletedMessages ?? 0).toLocaleString()}</b>`,
              `• Verified Scoring Events: <b>${(evCounts?.verifiedEvents ?? 0).toLocaleString()}</b>`,
            ].join('\n')
          : [
              `📊 <b>Live Message Analytics — ${escapeReplyHtml(groupName)}</b>`,
              `• Retained Messages: <b>${(retCounts?.totalRetained ?? 0).toLocaleString()}</b> (${retCounts?.activeMessages ?? 0} active · ${retCounts?.deletedMessages ?? 0} deleted)`,
              `• Unique Retained Senders: <b>${(retCounts?.uniqueSenders ?? 0).toLocaleString()}</b>`,
              `• Edited Messages Flagged: <b>${(retCounts?.editedMessages ?? 0).toLocaleString()}</b>`,
              `• Messages with Links: <b>${(retCounts?.linksDetected ?? 0).toLocaleString()}</b>`,
              `• Verified Activity Events: <b>${(evCounts?.verifiedEvents ?? 0).toLocaleString()}</b> (Spam Rejected: ${evCounts?.rejectedEvents ?? 0})`,
              '<i>Metrics come directly from retained bot-observed PostgreSQL records.</i>',
            ].join('\n');

      const sent = await sendTracked(wrapReply(content, 'ANALYTICS', 'statistics'));
      return { handled: true, reason: `${command}_executed`, command, replyMessageId: sent.messageId };
    }

    case 'msghistory': {
      const limit = Math.min(Math.max(parseInt(args[0] || '8', 10) || 8, 1), 20);
      const rows = await db
        .select()
        .from(retainedMessages)
        .where(and(eq(retainedMessages.telegramChatId, chatIdStr), eq(retainedMessages.isDeleted, false)))
        .orderBy(desc(retainedMessages.createdAt))
        .limit(limit);

      const content =
        rows.length === 0
          ? [
              `📜 <b>Retained Message History — ${escapeReplyHtml(groupName)}</b>`,
              'No messages have been retained in this chat yet since retention tracking started.',
              '<i>Note: Telegram bots can only inspect messages received while active in the chat.</i>',
            ].join('\n')
          : [
              `📜 <b>Recent Retained Messages (${rows.length})</b>`,
              '',
              ...rows.map((m) => {
                const ts = new Date(m.createdAt).toISOString().slice(11, 16);
                const snippet = (m.textContent || `[${m.messageType}]`).replace(/\s+/g, ' ').slice(0, 65);
                return `• <code>#${m.telegramMessageId}</code> [${ts}] <b>${escapeReplyHtml(m.senderName || 'Member')}</b>: ${escapeReplyHtml(snippet)}`;
              }),
              '',
              '<i>Retained bot-observed messages only.</i>',
            ].join('\n');
      const sent = await sendTracked(wrapReply(content, 'HISTORY', 'statistics'));
      return { handled: true, reason: 'msghistory_executed', command, replyMessageId: sent.messageId };
    }

    case 'msgclean': {
      if (isGroup) {
        const perm = await canAdminModerateGroup({ chatId, userId: from.id, username: from.username });
        if (!perm.allowed) {
          await sendTracked(wrapReply('⛔ Group administrator permission is required to clean bot messages.', 'DENIED', 'error'));
          return { handled: true, reason: 'msgclean_denied', command };
        }
      }
      const grp = isGroup ? await ensureGroupRegistered(chatIdStr) : null;
      if (isGroup && grp && !grp.canDeleteMessages) {
        await sendTracked(wrapReply('⚠️ Grant the bot <b>Delete Messages</b> permission first.', 'PERMISSION', 'error'));
        return { handled: true, reason: 'msgclean_no_perm', command };
      }
      const countLimit = Math.min(Math.max(parseInt(args[0] || '10', 10) || 10, 1), 25);
      const botMsgs = await db
        .select()
        .from(retainedMessages)
        .where(
          and(
            eq(retainedMessages.telegramChatId, chatIdStr),
            eq(retainedMessages.sentByBot, true),
            eq(retainedMessages.isDeleted, false)
          )
        )
        .orderBy(desc(retainedMessages.createdAt))
        .limit(countLimit);

      let deletedCount = 0;
      for (const m of botMsgs) {
        const r = await deleteTelegramMessage({ chatId, messageId: m.telegramMessageId });
        if (r.ok) {
          deletedCount += 1;
          await markRetainedMessageDeleted(chatIdStr, m.telegramMessageId);
        }
      }
      await logModerationAction({
        groupId: grp?.id ?? null,
        telegramChatId: chatIdStr,
        action: 'msgclean',
        actorTelegramId: String(from.id),
        actorName: userName,
        reason: `Cleaned ${deletedCount} recent bot message(s)`,
      });
      const sent = await sendTracked(
        wrapReply(
          `🧹 Cleaned <b>${deletedCount}</b> retained bot message(s) out of ${botMsgs.length} checked.`,
          'CLEANED',
          'settings'
        )
      );
      return { handled: true, reason: 'msgclean_executed', command, replyMessageId: sent.messageId };
    }

    case 'forwardmsg':
    case 'copymessage': {
      const sourceMsgId = replyToMessage?.message_id;
      const targetChatArg = args[0]?.trim();
      if (!sourceMsgId) {
        await sendTracked(
          wrapReply(`⚠️ Reply to a message with <code>/${command} [target_chat_id]</code>.`, 'USAGE', 'utility')
        );
        return { handled: true, reason: `${command}_usage`, command };
      }
      if (targetChatArg && targetChatArg !== chatIdStr) {
        const plat = await isAuthorizedTelegramAdmin(from.id, from.username);
        if (!plat.authorized) {
          await sendTracked(
            wrapReply('⛔ Cross-chat forwarding/copying is restricted to platform admins. Omit chat ID to forward/copy in this chat.', 'DENIED', 'error')
          );
          return { handled: true, reason: `${command}_denied`, command };
        }
      }
      const destChatId = targetChatArg || chatIdStr;
      const apiRes =
        command === 'forwardmsg'
          ? await forwardTelegramMessage({ chatId: destChatId, fromChatId: chatIdStr, messageId: sourceMsgId })
          : await copyTelegramMessage({ chatId: destChatId, fromChatId: chatIdStr, messageId: sourceMsgId });

      const sent = await sendTracked(
        wrapReply(
          apiRes.ok
            ? `✅ ${command === 'forwardmsg' ? 'Forwarded' : 'Copied'} message <code>#${sourceMsgId}</code> → chat <code>${escapeReplyHtml(destChatId)}</code> (new ID <code>#${apiRes.messageId}</code>).`
            : `⚠️ ${command === 'forwardmsg' ? 'Forward' : 'Copy'} failed: ${escapeReplyHtml(apiRes.error)}`,
          apiRes.ok ? 'SUCCESS' : 'FAILED',
          apiRes.ok ? 'utility' : 'error'
        )
      );
      return { handled: true, reason: `${command}_executed`, command, replyMessageId: sent.messageId };
    }

    // ============================================================
    // 2. AUTO MESSAGE SYSTEM
    // ============================================================
    case 'setdeletetime': {
      if (!isGroup) {
        await sendTracked(wrapReply('⚠️ Run <code>/setdeletetime &lt;10s-24h|off&gt;</code> inside a group.', 'USAGE', 'settings'));
        return { handled: true, reason: 'setdeletetime_group_only', command };
      }
      const perm = await canAdminModerateGroup({ chatId, userId: from.id, username: from.username });
      if (!perm.allowed) {
        await sendTracked(wrapReply('⛔ Only group administrators can change auto-delete delay.', 'DENIED', 'error'));
        return { handled: true, reason: 'setdeletetime_denied', command };
      }
      const secs = parseDurationSeconds(args[0] || '');
      if (secs === null || (secs !== 0 && (secs < 10 || secs > 86400))) {
        await sendTracked(wrapReply('⚠️ <b>Usage:</b> <code>/setdeletetime &lt;10s|60s|5m|1h|off&gt;</code>', 'USAGE', 'settings'));
        return { handled: true, reason: 'setdeletetime_usage', command };
      }
      const grp = await ensureGroupRegistered(chatIdStr);
      if (!grp) {
        await sendTracked(wrapReply('⚠️ Group is not registered yet.', 'ERROR', 'error'));
        return { handled: true, reason: 'setdeletetime_no_group', command };
      }
      const enabled = secs > 0;
      await db
        .insert(autoDeleteRules)
        .values({
          groupId: grp.id,
          telegramChatId: chatIdStr,
          enabled,
          delaySeconds: enabled ? secs : 300,
          deleteCommands: true,
          deleteBotReplies: true,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: autoDeleteRules.groupId,
          set: {
            enabled,
            ...(enabled ? { delaySeconds: secs } : {}),
            updatedAt: new Date(),
          },
        });

      await logModerationAction({
        groupId: grp.id,
        telegramChatId: chatIdStr,
        action: 'setdeletetime',
        actorTelegramId: String(from.id),
        actorName: userName,
        reason: enabled ? `Auto-delete delay set to ${secs}s` : 'Auto-delete disabled',
      });

      const sent = await sendTracked(
        wrapReply(
          enabled
            ? `⏱️ Auto-Delete timer set to <b>${secs}s</b> and <b>ENABLED</b> for <b>${escapeReplyHtml(grp.title)}</b>.`
            : `🔕 Auto-Delete turned <b>OFF</b> for <b>${escapeReplyHtml(grp.title)}</b>.`,
          'UPDATED',
          'settings'
        )
      );
      return { handled: true, reason: 'setdeletetime_executed', command, replyMessageId: sent.messageId };
    }

    case 'autoclean':
    case 'cleanservice':
    case 'cleanedited':
    case 'cleanlinks':
    case 'cleanbio':
    case 'lockmessages':
    case 'unlockmessages': {
      if (!isGroup) {
        await sendTracked(wrapReply(`⚠️ Run <code>/${command} [on|off]</code> inside a verified group.`, 'USAGE', 'settings'));
        return { handled: true, reason: `${command}_group_only`, command };
      }
      const grp = await ensureGroupRegistered(chatIdStr);
      if (!grp) {
        await sendTracked(wrapReply('⚠️ Group could not be verified.', 'ERROR', 'error'));
        return { handled: true, reason: `${command}_no_group`, command };
      }
      const policy = await getOrCreateGroupMessagePolicy(grp.id, chatIdStr);
      const mode = (args[0] || '').toLowerCase();

      if (command !== 'lockmessages' && command !== 'unlockmessages' && (!mode || mode === 'status')) {
        const isEnabled =
          command === 'autoclean'
            ? policy.autoCleanEnabled
            : command === 'cleanservice'
            ? policy.cleanService
            : command === 'cleanedited'
            ? policy.cleanEdited
            : command === 'cleanlinks'
            ? policy.cleanLinks
            : policy.cleanBio;
        const sent = await sendTracked(
          wrapReply(
            [
              `🛡️ <b>/${command} Status — ${escapeReplyHtml(grp.title)}</b>`,
              `• Enabled: <b>${isEnabled ? 'ON' : 'OFF'}</b>`,
              `• Admin Protection: <b>${policy.protectAdmins ? 'ON (Admins Exempt)' : 'OFF'}</b>`,
              `• Bot Delete Permission: <b>${grp.canDeleteMessages ? 'Granted' : 'Missing'}</b>`,
              `• Usage: <code>/${command} on</code> or <code>/${command} off</code>`,
            ].join('\n'),
            'STATUS',
            'settings'
          )
        );
        return { handled: true, reason: `${command}_status`, command, replyMessageId: sent.messageId };
      }

      const perm = await canAdminModerateGroup({ chatId, userId: from.id, username: from.username });
      if (!perm.allowed) {
        await sendTracked(wrapReply(`⛔ Group administrator permission is required for <code>/${command}</code>.`, 'DENIED', 'error'));
        return { handled: true, reason: `${command}_denied`, command };
      }

      const targetEnabled =
        command === 'lockmessages'
          ? true
          : command === 'unlockmessages'
          ? false
          : mode === 'on'
          ? true
          : mode === 'off'
          ? false
          : null;

      if (targetEnabled === null) {
        await sendTracked(wrapReply(`⚠️ <b>Usage:</b> <code>/${command} on|off</code>`, 'USAGE', 'settings'));
        return { handled: true, reason: `${command}_usage`, command };
      }

      const patch =
        command === 'autoclean'
          ? { autoCleanEnabled: targetEnabled }
          : command === 'cleanservice'
          ? { cleanService: targetEnabled }
          : command === 'cleanedited'
          ? { cleanEdited: targetEnabled }
          : command === 'cleanlinks'
          ? { cleanLinks: targetEnabled, antiLinkEnabled: targetEnabled }
          : command === 'cleanbio'
          ? { cleanBio: targetEnabled }
          : { messagesLocked: targetEnabled };

      await updateGroupMessagePolicy({
        groupId: grp.id,
        telegramChatId: chatIdStr,
        patch,
        updatedByTelegramId: String(from.id),
      });

      let tgLockSyncNote = '';
      if (command === 'lockmessages' || command === 'unlockmessages') {
        const permRes = await setTelegramChatPermissions({
          chatId,
          permissions: {
            can_send_messages: command === 'unlockmessages',
            can_send_audios: command === 'unlockmessages',
            can_send_documents: command === 'unlockmessages',
            can_send_photos: command === 'unlockmessages',
            can_send_videos: command === 'unlockmessages',
            can_send_polls: command === 'unlockmessages',
            can_send_other_messages: command === 'unlockmessages',
            can_add_web_page_previews: command === 'unlockmessages',
          },
        });
        tgLockSyncNote = permRes.ok
          ? '\n• Telegram Chat Permissions synced.'
          : `\n• Bot message-lock active (Telegram API note: ${escapeReplyHtml(permRes.error)}).`;
      }

      await logModerationAction({
        groupId: grp.id,
        telegramChatId: chatIdStr,
        action: command,
        actorTelegramId: String(from.id),
        actorName: userName,
        reason: `Set ${command}=${String(targetEnabled)}`,
      });

      const sent = await sendTracked(
        wrapReply(
          `✅ <b>/${command}</b> is now <b>${targetEnabled ? 'ENABLED' : 'DISABLED'}</b> in <b>${escapeReplyHtml(grp.title)}</b>.${tgLockSyncNote}`,
          'UPDATED',
          'group'
        )
      );
      return { handled: true, reason: `${command}_updated`, command, replyMessageId: sent.messageId };
    }

    // ============================================================
    // 3. KEYWORD & AUTO-REPLY & WORD FILTER SYSTEM
    // ============================================================
    case 'keyword':
    case 'addkeyword':
    case 'autoresp': {
      if (!isGroup) {
        await sendTracked(wrapReply(`⚠️ Run <code>/${command} trigger | response</code> inside a verified group.`, 'USAGE', 'group'));
        return { handled: true, reason: `${command}_group_only`, command };
      }
      const perm = await canAdminModerateGroup({ chatId, userId: from.id, username: from.username });
      if (!perm.allowed) {
        await sendTracked(wrapReply('⛔ Only group administrators can manage group keywords and auto-replies.', 'DENIED', 'error'));
        return { handled: true, reason: `${command}_denied`, command };
      }
      const grp = await ensureGroupRegistered(chatIdStr);
      if (!grp) {
        await sendTracked(wrapReply('⚠️ Group could not be verified.', 'ERROR', 'error'));
        return { handled: true, reason: `${command}_no_group`, command };
      }

      let rawKeyword = '';
      let rawResponse = '';
      if (rawArgsText.includes('|')) {
        const [k, ...rest] = rawArgsText.split('|');
        rawKeyword = k || '';
        rawResponse = rest.join('|').trim();
      } else if (args.length >= 2) {
        rawKeyword = args[0];
        rawResponse = rawArgsText.slice(args[0].length).trim();
      }

      const normKey = normalizeSafeKeyword(rawKeyword);
      if (!normKey || !rawResponse) {
        await sendTracked(
          wrapReply(`⚠️ <b>Usage:</b> <code>/${command} keyword | auto-reply response</code>`, 'USAGE', 'group')
        );
        return { handled: true, reason: `${command}_usage`, command };
      }

      const ruleKind: 'autoresp' | 'keyword' = command === 'autoresp' ? 'autoresp' : 'keyword';
      const existing = await db
        .select()
        .from(groupKeywords)
        .where(
          and(
            eq(groupKeywords.groupId, grp.id),
            eq(groupKeywords.kind, ruleKind),
            eq(groupKeywords.triggerText, normKey)
          )
        )
        .limit(1);

      if (existing.length > 0) {
        await db
          .update(groupKeywords)
          .set({
            responseText: rawResponse.slice(0, 1500),
            updatedAt: new Date(),
          })
          .where(eq(groupKeywords.id, existing[0].id));
      } else {
        await db.insert(groupKeywords).values({
          groupId: grp.id,
          telegramChatId: chatIdStr,
          kind: ruleKind,
          triggerText: normKey,
          action: 'reply',
          responseText: rawResponse.slice(0, 1500),
          createdByTelegramId: String(from.id),
        });
      }
      invalidateGroupKeywordsCache(grp.id);
      await logModerationAction({
        groupId: grp.id,
        telegramChatId: chatIdStr,
        action: 'add_keyword',
        actorTelegramId: String(from.id),
        actorName: userName,
        reason: `Added ${ruleKind} "${normKey}"`,
      });

      const sent = await sendTracked(
        wrapReply(
          `✅ Saved <b>${ruleKind}</b> rule:\n• Trigger: <code>${escapeReplyHtml(normKey)}</code>\n• Reply: ${escapeReplyHtml(rawResponse.slice(0, 200))}`,
          'SAVED',
          'group'
        )
      );
      return { handled: true, reason: `${command}_saved`, command, replyMessageId: sent.messageId };
    }

    case 'wordfilter':
    case 'badword': {
      if (!isGroup) {
        await sendTracked(wrapReply(`⚠️ Run <code>/${command} &lt;word|list|remove word&gt;</code> inside a group.`, 'USAGE', 'group'));
        return { handled: true, reason: `${command}_group_only`, command };
      }
      const perm = await canAdminModerateGroup({ chatId, userId: from.id, username: from.username });
      if (!perm.allowed) {
        await sendTracked(wrapReply('⛔ Only group administrators can configure badword filters.', 'DENIED', 'error'));
        return { handled: true, reason: `${command}_denied`, command };
      }
      const grp = await ensureGroupRegistered(chatIdStr);
      if (!grp) {
        await sendTracked(wrapReply('⚠️ Group could not be verified.', 'ERROR', 'error'));
        return { handled: true, reason: `${command}_no_group`, command };
      }

      const sub = (args[0] || '').toLowerCase();
      if (!sub || sub === 'list') {
        const rows = (await getCachedGroupKeywords(grp.id)).filter((r) => r.kind === 'badword');
        const sent = await sendTracked(
          wrapReply(
            rows.length === 0
              ? `🛡️ <b>Blocked Words (0)</b>\nAdd one via <code>/${command} &lt;word&gt; [delete|warn|mute]</code>.`
              : [
                  `🛡️ <b>Blocked Words (${rows.length})</b>`,
                  ...rows.slice(0, 25).map((r) => `• <code>${escapeReplyHtml(r.triggerText)}</code> → <b>${r.action.toUpperCase()}</b>`),
                ].join('\n'),
            'FILTER',
            'settings'
          )
        );
        return { handled: true, reason: `${command}_list`, command, replyMessageId: sent.messageId };
      }

      if (sub === 'remove' || sub === 'del') {
        const w = normalizeSafeKeyword(args.slice(1).join(' '));
        if (!w) {
          await sendTracked(wrapReply(`⚠️ <b>Usage:</b> <code>/${command} remove &lt;word&gt;</code>`, 'USAGE', 'error'));
          return { handled: true, reason: `${command}_remove_usage`, command };
        }
        const deleted = await db
          .delete(groupKeywords)
          .where(
            and(
              eq(groupKeywords.groupId, grp.id),
              eq(groupKeywords.kind, 'badword'),
              eq(groupKeywords.triggerText, w)
            )
          )
          .returning({ id: groupKeywords.id });
        invalidateGroupKeywordsCache(grp.id);
        const sent = await sendTracked(
          wrapReply(
            deleted.length > 0 ? `🗑️ Removed <code>${escapeReplyHtml(w)}</code> from word filter.` : `⚠️ Word <code>${escapeReplyHtml(w)}</code> was not found.`,
            deleted.length > 0 ? 'REMOVED' : 'NOT FOUND',
            'group'
          )
        );
        return { handled: true, reason: `${command}_removed`, command, replyMessageId: sent.messageId };
      }

      const lastToken = args[args.length - 1]?.toLowerCase();
      const action = lastToken === 'warn' || lastToken === 'mute' || lastToken === 'delete' ? lastToken : 'delete';
      const wordRaw =
        action !== 'delete' || lastToken === 'delete' ? args.slice(0, -1).join(' ') : rawArgsText;
      const normWord = normalizeSafeKeyword(wordRaw);
      if (!normWord) {
        await sendTracked(wrapReply(`⚠️ <b>Usage:</b> <code>/${command} &lt;word&gt; [delete|warn|mute]</code>`, 'USAGE', 'error'));
        return { handled: true, reason: `${command}_usage`, command };
      }

      await db
        .insert(groupKeywords)
        .values({
          groupId: grp.id,
          telegramChatId: chatIdStr,
          kind: 'badword',
          triggerText: normWord,
          action,
          responseText: '',
          createdByTelegramId: String(from.id),
        })
        .onConflictDoNothing();
      invalidateGroupKeywordsCache(grp.id);
      await logModerationAction({
        groupId: grp.id,
        telegramChatId: chatIdStr,
        action: 'add_badword',
        actorTelegramId: String(from.id),
        actorName: userName,
        reason: `Added badword "${normWord}" (${action})`,
      });
      const sent = await sendTracked(
        wrapReply(`🛡️ Blocked word <code>${escapeReplyHtml(normWord)}</code> saved with action <b>${action.toUpperCase()}</b>.`, 'SAVED', 'group')
      );
      return { handled: true, reason: `${command}_added`, command, replyMessageId: sent.messageId };
    }

    case 'delkeyword':
    case 'delautoresp': {
      if (!isGroup) {
        await sendTracked(wrapReply(`⚠️ Run <code>/${command} &lt;keyword&gt;</code> inside a group.`, 'USAGE', 'group'));
        return { handled: true, reason: `${command}_group_only`, command };
      }
      const perm = await canAdminModerateGroup({ chatId, userId: from.id, username: from.username });
      if (!perm.allowed) {
        await sendTracked(wrapReply('⛔ Only group administrators can remove keywords.', 'DENIED', 'error'));
        return { handled: true, reason: `${command}_denied`, command };
      }
      const grp = await ensureGroupRegistered(chatIdStr);
      const normKey = normalizeSafeKeyword(rawArgsText);
      if (!grp || !normKey) {
        await sendTracked(wrapReply(`⚠️ <b>Usage:</b> <code>/${command} &lt;keyword&gt;</code>`, 'USAGE', 'error'));
        return { handled: true, reason: `${command}_usage`, command };
      }
      const deleted = await db
        .delete(groupKeywords)
        .where(and(eq(groupKeywords.groupId, grp.id), eq(groupKeywords.triggerText, normKey)))
        .returning({ id: groupKeywords.id });
      invalidateGroupKeywordsCache(grp.id);
      const sent = await sendTracked(
        wrapReply(
          deleted.length > 0
            ? `🗑️ Removed keyword <code>${escapeReplyHtml(normKey)}</code>.`
            : `⚠️ No rule matched keyword <code>${escapeReplyHtml(normKey)}</code>.`,
          deleted.length > 0 ? 'DELETED' : 'NOT FOUND',
          'group'
        )
      );
      return { handled: true, reason: `${command}_executed`, command, replyMessageId: sent.messageId };
    }

    case 'keywordlist':
    case 'autoresplist': {
      if (!isGroup) {
        await sendTracked(wrapReply(`⚠️ Run <code>/${command}</code> inside a group.`, 'USAGE', 'group'));
        return { handled: true, reason: `${command}_group_only`, command };
      }
      const grp = await ensureGroupRegistered(chatIdStr);
      if (!grp) {
        await sendTracked(wrapReply('⚠️ Group is not registered yet.', 'ERROR', 'error'));
        return { handled: true, reason: `${command}_no_group`, command };
      }
      const rows = await getCachedGroupKeywords(grp.id);
      const filtered =
        command === 'autoresplist'
          ? rows.filter((r) => r.kind === 'autoresp' || r.kind === 'keyword')
          : rows;
      const sent = await sendTracked(
        wrapReply(
          filtered.length === 0
            ? `📋 <b>${command === 'autoresplist' ? 'Auto-Replies' : 'Keywords'} (0)</b>\nNo rules configured in this group yet.`
            : [
                `📋 <b>${command === 'autoresplist' ? 'Auto-Replies' : 'Keyword Rules'} (${filtered.length})</b>`,
                ...filtered
                  .slice(0, 25)
                  .map(
                    (r) =>
                      `• [<b>${r.kind.toUpperCase()}</b>] <code>${escapeReplyHtml(r.triggerText)}</code> → ${
                        r.kind === 'badword' ? `Action: ${r.action.toUpperCase()}` : escapeReplyHtml(r.responseText.slice(0, 60))
                      }`
                  ),
              ].join('\n'),
          'LIST',
          'group'
        )
      );
      return { handled: true, reason: `${command}_listed`, command, replyMessageId: sent.messageId };
    }

    case 'keywordsearch': {
      if (!isGroup) {
        await sendTracked(wrapReply('⚠️ Run <code>/keywordsearch &lt;query&gt;</code> inside a group.', 'USAGE', 'group'));
        return { handled: true, reason: 'keywordsearch_group_only', command };
      }
      const grp = await ensureGroupRegistered(chatIdStr);
      const q = rawArgsText.trim().toLowerCase();
      if (!grp || !q) {
        await sendTracked(wrapReply('⚠️ <b>Usage:</b> <code>/keywordsearch &lt;query&gt;</code>', 'USAGE', 'error'));
        return { handled: true, reason: 'keywordsearch_usage', command };
      }
      const matches = (await getCachedGroupKeywords(grp.id)).filter(
        (r) => r.triggerText.includes(q) || r.responseText.toLowerCase().includes(q)
      );
      const sent = await sendTracked(
        wrapReply(
          matches.length === 0
            ? `🔍 No keyword rules matched <code>${escapeReplyHtml(q)}</code>.`
            : [
                `🔍 <b>Keyword Search (${matches.length})</b>`,
                ...matches.slice(0, 15).map((r) => `• <code>${escapeReplyHtml(r.triggerText)}</code> [${r.kind}]`),
              ].join('\n'),
          'SEARCH',
          'statistics'
        )
      );
      return { handled: true, reason: 'keywordsearch_executed', command, replyMessageId: sent.messageId };
    }

    // ============================================================
    // 4. MESSAGE FORMATTING (10)
    // ============================================================
    case 'bold':
    case 'italic':
    case 'underline':
    case 'strike':
    case 'mono':
    case 'spoiler':
    case 'code':
    case 'linktext':
    case 'markdown':
    case 'textstyle': {
      const sourceText = rawArgsText.trim() || replyToMessage?.text || replyToMessage?.caption || '';
      if (!sourceText) {
        await sendTracked(
          wrapReply(
            command === 'linktext'
              ? '⚠️ <b>Usage:</b> <code>/linktext https://example.com Link Label</code>'
              : `⚠️ <b>Usage:</b> <code>/${command} &lt;your text&gt;</code> (or reply to a message).`,
            'USAGE',
            'utility'
          )
        );
        return { handled: true, reason: `${command}_usage`, command };
      }

      let formatted = '';
      if (command === 'bold') formatted = `<b>${escapeReplyHtml(sourceText)}</b>`;
      else if (command === 'italic') formatted = `<i>${escapeReplyHtml(sourceText)}</i>`;
      else if (command === 'underline') formatted = `<u>${escapeReplyHtml(sourceText)}</u>`;
      else if (command === 'strike') formatted = `<s>${escapeReplyHtml(sourceText)}</s>`;
      else if (command === 'mono') formatted = `<code>${escapeReplyHtml(sourceText)}</code>`;
      else if (command === 'spoiler') formatted = `<tg-spoiler>${escapeReplyHtml(sourceText)}</tg-spoiler>`;
      else if (command === 'code') formatted = `<pre><code>${escapeReplyHtml(sourceText)}</code></pre>`;
      else if (command === 'linktext') {
        const [urlPart, ...labelParts] = sourceText.split(/\s+/);
        const safeUrl = /^https?:\/\//i.test(urlPart) ? urlPart : `https://${urlPart}`;
        const label = labelParts.join(' ').trim() || safeUrl;
        formatted = `<a href="${escapeReplyHtml(safeUrl)}">${escapeReplyHtml(label)}</a>`;
      } else if (command === 'markdown') {
        formatted = [
          `<b>HTML / Markdown Preview:</b>`,
          escapeReplyHtml(sourceText),
          '',
          `<code>*bold*  _italic_  __underline__  ~strike~  \`mono\`</code>`,
        ].join('\n');
      } else {
        // textstyle: Fancy Unicode Mathematical Bold Fraktur / Sans Serif
        const mapChar = (ch: string) => {
          const code = ch.charCodeAt(0);
          if (code >= 65 && code <= 90) return String.fromCodePoint(0x1d400 + (code - 65));
          if (code >= 97 && code <= 122) return String.fromCodePoint(0x1d41a + (code - 97));
          if (code >= 48 && code <= 57) return String.fromCodePoint(0x1d7ce + (code - 48));
          return ch;
        };
        const fancy = [...sourceText].map(mapChar).join('');
        formatted = `✨ <b>Styled Text:</b>\n${escapeReplyHtml(fancy)}`;
      }

      const sent = await sendTracked(wrapReply(formatted, 'FORMATTED', 'utility'));
      return { handled: true, reason: `${command}_formatted`, command, replyMessageId: sent.messageId };
    }

    // ============================================================
    // 5. MESSAGE AUDIT LOGS
    // ============================================================
    case 'messageaudit': {
      if (isGroup) {
        const perm = await canAdminModerateGroup({ chatId, userId: from.id, username: from.username });
        if (!perm.allowed) {
          await sendTracked(wrapReply('⛔ Group administrator permission is required to view moderation audit logs.', 'DENIED', 'error'));
          return { handled: true, reason: 'messageaudit_denied', command };
        }
      }
      const logs = await db
        .select()
        .from(moderationLogs)
        .where(eq(moderationLogs.telegramChatId, chatIdStr))
        .orderBy(desc(moderationLogs.createdAt))
        .limit(12);

      const content =
        logs.length === 0
          ? '📋 <b>Moderation Audit Log (0)</b>\nNo automated or manual moderation events recorded in this chat yet.'
          : [
              `📋 <b>Moderation Audit Log (${logs.length} recent)</b>`,
              '',
              ...logs.map((l) => {
                const ts = new Date(l.createdAt).toISOString().slice(5, 16).replace('T', ' ');
                return `• <code>${ts}</code> <b>${escapeReplyHtml(l.action)}</b> — ${escapeReplyHtml(l.reason || '')}${l.targetName ? ` (${escapeReplyHtml(l.targetName)})` : ''}`;
              }),
            ].join('\n');

      const sent = await sendTracked(wrapReply(content, 'AUDIT', 'statistics'));
      return { handled: true, reason: 'messageaudit_executed', command, replyMessageId: sent.messageId };
    }

    default:
      return { handled: false, reason: 'unknown_message_tool', command };
  }
}
