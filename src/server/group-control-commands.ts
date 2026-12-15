import { and, eq, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { groupRemovalAudits, groupSettings, groups } from '../db/schema.ts';
import {
  leaveTelegramChat,
  sendTelegramMessage,
  isTelegramChatAdministrator,
} from './telegram.ts';
import { isBotOwner } from './group-removal-system.ts';
import { isAuthorizedTelegramAdmin } from './broadcast.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import type { BroadcastCommandMessage as TelegramMessage } from './broadcast-commands.ts';

export const GROUP_CONTROL_COMMAND_NAMES = new Set([
  'removegroup',
  'removeranking',
  'restoreranking',
  'leavegroup',
  'groupdelete',
  'rankoff',
  'rankon',
]);

async function verifyGroupAdminOrOwner(
  chatId: string | number,
  userId: number,
  username?: string
): Promise<boolean> {
  if (await isBotOwner(userId, username)) return true;
  const plat = await isAuthorizedTelegramAdmin(userId, username);
  if (plat.authorized) return true;
  const tgAdmin = await isTelegramChatAdministrator(chatId, userId);
  return tgAdmin.isAdmin;
}

export async function handleGroupControlCommand(params: {
  updateId: number;
  command: string;
  rawArgsText: string;
  args: string[];
  message: TelegramMessage;
  ensureGroupRegistered: (chatId: string) => Promise<typeof groups.$inferSelect | null>;
}): Promise<{ handled: boolean; failed?: boolean; reason: string; command: string; replyMessageId?: number }> {
  const cmd = params.command.toLowerCase();
  const chat = params.message.chat;
  const chatId = String(chat.id);
  const isGroup = chat.type === 'group' || chat.type === 'supergroup';
  const from = params.message.from;
  const userId = from?.id || 0;
  const userName = from ? `${from.first_name || 'User'}${from.username ? ` (@${from.username})` : ''}` : 'Admin';
  const messageId = params.message.message_id;

  if (!from) {
    return { handled: false, command: cmd, reason: 'missing_sender' };
  }

  // 1. /groupdelete (Bot Owner ONLY)
  if (cmd === 'groupdelete') {
    const ownerOk = await isBotOwner(userId, from.username);
    if (!ownerOk) {
      const sent = await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        replyToMessageId: isGroup ? messageId : undefined,
        text: '🚫 <b>Access Denied</b>\n<code>/groupdelete</code> is restricted exclusively to the Bot Owner.',
      });
      return { handled: true, failed: false, command: cmd, reason: 'groupdelete_unauthorized', replyMessageId: sent.ok ? sent.messageId : undefined };
    }

    const targetRef = params.args[0]?.trim() || (isGroup ? chatId : '');
    if (!targetRef) {
      const sent = await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        replyToMessageId: isGroup ? messageId : undefined,
        text: '⚠️ <b>Usage:</b> <code>/groupdelete &lt;telegram_chat_id&gt;</code> (or run inside the target group).',
      });
      return { handled: true, failed: false, command: cmd, reason: 'groupdelete_usage', replyMessageId: sent.ok ? sent.messageId : undefined };
    }

    const [grp] = await db
      .select()
      .from(groups)
      .where(sql`${groups.id}::text = ${targetRef} OR ${groups.telegramChatId} = ${targetRef}`)
      .limit(1);

    if (!grp) {
      const sent = await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        replyToMessageId: isGroup ? messageId : undefined,
        text: `⚠️ Group <code>${escapeHtml(targetRef)}</code> not found in database.`,
      });
      return { handled: true, failed: false, command: cmd, reason: 'groupdelete_not_found', replyMessageId: sent.ok ? sent.messageId : undefined };
    }

    await db.delete(groupSettings).where(eq(groupSettings.groupId, grp.id));
    await db.delete(groups).where(eq(groups.id, grp.id));

    await db.insert(groupRemovalAudits).values({
      telegramChatId: grp.telegramChatId,
      groupTitle: grp.title,
      action: 'deleted',
      actorId: String(userId),
      actorName: userName,
      notes: `Group registration permanently deleted by owner ${userName}`,
    });

    const sent = await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      replyToMessageId: isGroup ? messageId : undefined,
      text: [
        '🗑️ <b>GROUP REGISTRATION DELETED</b>',
        `• <b>Title:</b> ${escapeHtml(grp.title)}`,
        `• <b>Chat ID:</b> <code>${grp.telegramChatId}</code>`,
        `• <b>Deleted By:</b> ${escapeHtml(userName)}`,
        '',
        '✅ Active configuration and registration removed from database.',
      ].join('\n'),
    });
    return { handled: true, command: cmd, replyMessageId: sent.ok ? sent.messageId : undefined, reason: 'group_deleted' };
  }

  // All other 6 commands require group context and admin/owner permission
  if (!isGroup) {
    const sent = await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      text: `⚠️ <b>Group Context Required</b>\n<code>/${cmd}</code> must be executed directly inside the target Telegram group chat.`,
    });
    return { handled: true, failed: false, command: cmd, reason: 'not_group_chat', replyMessageId: sent.ok ? sent.messageId : undefined };
  }

  const adminOk = await verifyGroupAdminOrOwner(chatId, userId, from.username);
  if (!adminOk) {
    const sent = await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      replyToMessageId: messageId,
      text: '🚫 <b>Admin Authorization Required</b>\nOnly verified group administrators or bot owners can execute this group management command.',
    });
    return { handled: true, failed: false, command: cmd, reason: 'admin_permission_denied', replyMessageId: sent.ok ? sent.messageId : undefined };
  }

  const group = await params.ensureGroupRegistered(chatId);
  if (!group) {
    const sent = await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      replyToMessageId: messageId,
      text: '⚠️ This group is not registered in the database yet. Run <code>/start</code> or send a message to register.',
    });
    return { handled: true, failed: false, command: cmd, reason: 'group_not_registered', replyMessageId: sent.ok ? sent.messageId : undefined };
  }

  let replyText = '';

  switch (cmd) {
    case 'removegroup': {
      await db
        .update(groups)
        .set({ isActive: false, rankingEnabled: false, botStatus: 'left', updatedAt: new Date() })
        .where(eq(groups.id, group.id));

      await db
        .insert(groupRemovalAudits)
        .values({
          telegramChatId: chatId,
          groupTitle: group.title,
          action: 'removed',
          actorId: String(userId),
          actorName: userName,
          notes: `Group removed by admin ${userName}`,
        });

      replyText = [
        '🛡️ <b>GROUP REMOVED FROM BOT REGISTRY</b>',
        `• <b>Group:</b> ${escapeHtml(group.title)}`,
        `• <b>Removed By:</b> ${escapeHtml(userName)}`,
        '',
        '✅ Removed from registered groups and public group ranking. Historical records and analytics preserved.',
      ].join('\n');
      break;
    }

    case 'removeranking':
    case 'rankoff': {
      await db
        .update(groups)
        .set({ rankingEnabled: false, updatedAt: new Date() })
        .where(eq(groups.id, group.id));

      await db
        .update(groupSettings)
        .set({ rankingEnabled: false, updatedAt: new Date() })
        .where(eq(groupSettings.groupId, group.id));

      await db
        .insert(groupRemovalAudits)
        .values({
          telegramChatId: chatId,
          groupTitle: group.title,
          action: 'ranking_disabled',
          actorId: String(userId),
          actorName: userName,
          notes: `Ranking disabled by admin ${userName}`,
        });

      replyText = [
        '🏆 <b>PUBLIC RANKING DISABLED</b>',
        `• <b>Group:</b> ${escapeHtml(group.title)}`,
        `• <b>Action By:</b> ${escapeHtml(userName)}`,
        '',
        '✅ Group immediately removed from public leaderboards. Registration and historical statistics remain intact.',
      ].join('\n');
      break;
    }

    case 'restoreranking':
    case 'rankon': {
      await db
        .update(groups)
        .set({ rankingEnabled: true, isActive: true, updatedAt: new Date() })
        .where(eq(groups.id, group.id));

      await db
        .update(groupSettings)
        .set({ rankingEnabled: true, updatedAt: new Date() })
        .where(eq(groupSettings.groupId, group.id));

      await db
        .insert(groupRemovalAudits)
        .values({
          telegramChatId: chatId,
          groupTitle: group.title,
          action: 'ranking_restored',
          actorId: String(userId),
          actorName: userName,
          notes: `Ranking restored by admin ${userName}`,
        });

      replyText = [
        '🏆 <b>PUBLIC RANKING RESTORED</b>',
        `• <b>Group:</b> ${escapeHtml(group.title)}`,
        `• <b>Action By:</b> ${escapeHtml(userName)}`,
        '',
        '✅ Group public ranking visibility and activity updates have been fully restored.',
      ].join('\n');
      break;
    }

    case 'leavegroup': {
      // Send confirmation message before leaving
      await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        replyToMessageId: messageId,
        text: `🚪 <b>Leaving Group</b>\nAdministrator <b>${escapeHtml(userName)}</b> requested the bot to leave this chat. Goodbye!`,
      });

      // Call Telegram Bot API leaveChat and wait for confirmation
      const leaveRes = await leaveTelegramChat(chatId);
      if (!leaveRes.ok) {
        const errSent = await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          text: `⚠️ <b>Telegram API Leave Failed:</b> ${escapeHtml(leaveRes.error || 'Unknown error')} (Code: ${leaveRes.errorCode || 'N/A'})`,
        });
        return { handled: true, failed: false, command: cmd, reason: 'leave_chat_failed', replyMessageId: errSent.ok ? errSent.messageId : undefined };
      }

      // Update database ONLY after Telegram confirms success
      await db
        .update(groups)
        .set({ isActive: false, rankingEnabled: false, botStatus: 'left', updatedAt: new Date() })
        .where(eq(groups.id, group.id));

      await db
        .insert(groupRemovalAudits)
        .values({
          telegramChatId: chatId,
          groupTitle: group.title,
          action: 'left',
          actorId: String(userId),
          actorName: userName,
          notes: `Bot left group upon request by ${userName}`,
        });

      return { handled: true, command: cmd, reason: 'bot_left_group' };
    }

    default:
      return { handled: false, command: cmd, reason: 'unknown_group_control_command' };
  }

  const sent = await sendTelegramMessage({
    chatId,
    parseMode: 'HTML',
    replyToMessageId: messageId,
    text: replyText,
  });

  return { handled: true, command: cmd, replyMessageId: sent.ok ? sent.messageId : undefined, reason: `${cmd}_success` };
}
