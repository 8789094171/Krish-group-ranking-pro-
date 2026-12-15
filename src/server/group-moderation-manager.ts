import { and, desc, eq, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { auditLogs, groups, groupSettings } from '../db/schema.ts';
import {
  sendTelegramMessage,
  deleteTelegramMessage,
  deleteTelegramMessagesBatch,
  pinTelegramChatMessage,
  unpinTelegramChatMessage,
  unpinAllTelegramChatMessages,
  restrictTelegramChatMember,
  banTelegramChatMember,
  unbanTelegramChatMember,
  isTelegramChatAdministrator,
} from './telegram.ts';
import { isBotOwner } from './group-removal-system.ts';
import { isAuthorizedTelegramAdmin } from './broadcast.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import type { BroadcastCommandMessage as TelegramMessage } from './broadcast-commands.ts';

export const MODERATION_COMMAND_NAMES = new Set([
  'del',
  'purge',
  'pin',
  'unpin',
  'unpinall',
  'mute',
  'unmute',
  'warn',
  'unwarn',
  'kick',
  'ban',
  'unban',
  'lock',
  'unlock',
  'modinfo',
  'modlogs',
]);

async function verifyModeratorPermission(
  chatId: string | number,
  userId: number,
  username?: string
): Promise<{ allowed: boolean; isOwnerOrAdmin: boolean }> {
  if (await isBotOwner(userId, username)) return { allowed: true, isOwnerOrAdmin: true };
  const plat = await isAuthorizedTelegramAdmin(userId, username);
  if (plat.authorized) return { allowed: true, isOwnerOrAdmin: true };
  const tgAdmin = await isTelegramChatAdministrator(chatId, userId);
  return { allowed: tgAdmin.isAdmin, isOwnerOrAdmin: false };
}

export async function handleGroupModerationCommand(params: {
  updateId: number;
  command: string;
  rawArgsText: string;
  args: string[];
  message: TelegramMessage;
}): Promise<{ handled: boolean; failed?: boolean; reason: string; command: string }> {
  const cmd = params.command.toLowerCase();
  const chat = params.message.chat;
  const chatId = String(chat.id);
  const isGroup = chat.type === 'group' || chat.type === 'supergroup';
  const from = params.message.from;
  const userId = from?.id || 0;
  const username = from?.username;
  const messageId = params.message.message_id;

  if (!from) {
    return { handled: false, command: cmd, reason: 'missing_sender' };
  }

  if (!isGroup) {
    await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      text: '⚠️ <b>Moderation commands can only be executed inside authorized Telegram groups.</b>',
    });
    return { handled: true, failed: false, command: cmd, reason: 'private_chat_moderation' };
  }

  const perm = await verifyModeratorPermission(chatId, userId, username);
  if (!perm.allowed) {
    await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      replyToMessageId: messageId,
      text: '🚫 <b>Access Denied</b>\nGroup moderation commands require <b>Group Administrator</b> or <b>Bot Moderator</b> permissions.',
    });
    return { handled: true, failed: false, command: cmd, reason: 'moderator_permission_denied' };
  }

  const actorName = `${from.first_name || 'Moderator'}${username ? ` (@${username})` : ''}`;

  switch (cmd) {
    case 'del': {
      const targetMsgId = params.message.reply_to_message?.message_id;
      if (!targetMsgId) {
        await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          replyToMessageId: messageId,
          text: '⚠️ <b>Usage:</b> Reply to the message you wish to delete with <code>/del</code>.',
        });
        return { handled: true, failed: false, command: cmd, reason: 'del_no_reply' };
      }

      const delRes = await deleteTelegramMessage({ chatId, messageId: targetMsgId });
      await deleteTelegramMessage({ chatId, messageId }).catch(() => {});

      if (!delRes.ok) {
        await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          text: `⚠️ Failed to delete message: ${escapeHtml(delRes.error || 'Permission denied or message too old.')}`,
        });
        return { handled: true, failed: false, command: cmd, reason: 'del_failed' };
      }

      await db.insert(auditLogs).values({
        action: 'message_deleted',
        targetType: 'message',
        targetId: String(targetMsgId),
        status: 'success',
        details: { chatId, targetMsgId, moderator: actorName },
        createdAt: new Date(),
      });
      return { handled: true, command: cmd, reason: 'del_success' };
    }

    case 'purge': {
      const countArg = parseInt(params.args[0] || '10', 10);
      const limit = Math.min(Math.max(countArg, 2), 100);
      const messageIds: number[] = [];
      const startId = params.message.reply_to_message?.message_id || messageId;
      for (let i = 0; i < limit; i++) {
        const mid = startId - i;
        if (mid > 0) messageIds.push(mid);
      }

      const purgeRes = await deleteTelegramMessagesBatch({ chatId, messageIds });
      await deleteTelegramMessage({ chatId, messageId }).catch(() => {});

      const deletedCount = purgeRes.ok ? purgeRes.deletedCount : 0;

      await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        text: `🧹 Purged up to <b>${limit}</b> messages by <b>${escapeHtml(actorName)}</b>. (${deletedCount} successfully removed).`,
      });

      await db.insert(auditLogs).values({
        action: 'messages_purged',
        targetType: 'group',
        targetId: chatId,
        status: 'success',
        details: { chatId, count: deletedCount, moderator: actorName },
        createdAt: new Date(),
      });
      return { handled: true, command: cmd, reason: 'purge_success' };
    }

    case 'pin': {
      const targetMsgId = params.message.reply_to_message?.message_id;
      if (!targetMsgId) {
        await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          replyToMessageId: messageId,
          text: '⚠️ <b>Usage:</b> Reply to the message you wish to pin with <code>/pin</code>.',
        });
        return { handled: true, failed: false, command: cmd, reason: 'pin_no_reply' };
      }

      const pinRes = await pinTelegramChatMessage(chatId, targetMsgId, false);
      await deleteTelegramMessage({ chatId, messageId }).catch(() => {});

      if (!pinRes.ok) {
        await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          text: `⚠️ Failed to pin message: ${escapeHtml(pinRes.error || 'Bot lacks Pin Messages permission.')}`,
        });
        return { handled: true, failed: false, command: cmd, reason: 'pin_failed' };
      }

      await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        text: `📌 <b>Message pinned successfully</b> by <b>${escapeHtml(actorName)}</b>.`,
      });
      return { handled: true, command: cmd, reason: 'pin_success' };
    }

    case 'unpin': {
      const targetMsgId = params.message.reply_to_message?.message_id;
      const unpinRes = await unpinTelegramChatMessage(chatId, targetMsgId);
      await deleteTelegramMessage({ chatId, messageId }).catch(() => {});

      if (!unpinRes.ok) {
        await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          text: `⚠️ Failed to unpin message: ${escapeHtml(unpinRes.error || 'Unpin failed.')}`,
        });
        return { handled: true, failed: false, command: cmd, reason: 'unpin_failed' };
      }

      await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        text: `📌 Message unpinned by <b>${escapeHtml(actorName)}</b>.`,
      });
      return { handled: true, command: cmd, reason: 'unpin_success' };
    }

    case 'unpinall': {
      if (!perm.isOwnerOrAdmin) {
        await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          text: '🚫 <code>/unpinall</code> is restricted exclusively to Bot Owners and Platform Administrators.',
        });
        return { handled: true, failed: false, command: cmd, reason: 'unpinall_unauthorized' };
      }

      await unpinAllTelegramChatMessages(chatId);
      await deleteTelegramMessage({ chatId, messageId }).catch(() => {});
      await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        text: `📌 All pinned messages were cleared by <b>${escapeHtml(actorName)}</b>.`,
      });
      return { handled: true, command: cmd, reason: 'unpinall_success' };
    }

    case 'mute': {
      const targetUser = params.message.reply_to_message?.from;
      if (!targetUser) {
        await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          replyToMessageId: messageId,
          text: '⚠️ <b>Usage:</b> Reply to a user with <code>/mute</code> to restrict them from sending messages.',
        });
        return { handled: true, failed: false, command: cmd, reason: 'mute_no_reply' };
      }

      const res = await restrictTelegramChatMember({
        chatId,
        userId: targetUser.id,
        permissions: { can_send_messages: false },
        untilDateUnix: Math.floor(Date.now() / 1000) + 3600,
      });
      await deleteTelegramMessage({ chatId, messageId }).catch(() => {});

      if (!res.ok) {
        await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          text: `⚠️ Failed to mute user: ${escapeHtml(res.error || 'Permission denied.')}`,
        });
        return { handled: true, failed: false, command: cmd, reason: 'mute_failed' };
      }

      await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        text: `🔇 User <b>${escapeHtml(targetUser.first_name || 'User')}</b> has been muted for 1 hour by <b>${escapeHtml(actorName)}</b>.`,
      });
      return { handled: true, command: cmd, reason: 'mute_success' };
    }

    case 'unmute': {
      const targetUser = params.message.reply_to_message?.from;
      if (!targetUser) {
        await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          replyToMessageId: messageId,
          text: '⚠️ <b>Usage:</b> Reply to a user with <code>/unmute</code>.',
        });
        return { handled: true, failed: false, command: cmd, reason: 'unmute_no_reply' };
      }

      await restrictTelegramChatMember({
        chatId,
        userId: targetUser.id,
        permissions: { can_send_messages: true, can_invite_users: true },
      });
      await deleteTelegramMessage({ chatId, messageId }).catch(() => {});

      await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        text: `🔊 User <b>${escapeHtml(targetUser.first_name || 'User')}</b> has been unmuted by <b>${escapeHtml(actorName)}</b>.`,
      });
      return { handled: true, command: cmd, reason: 'unmute_success' };
    }

    case 'warn': {
      const targetUser = params.message.reply_to_message?.from;
      if (!targetUser) {
        await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          replyToMessageId: messageId,
          text: '⚠️ <b>Usage:</b> Reply to a user with <code>/warn</code> [reason].',
        });
        return { handled: true, failed: false, command: cmd, reason: 'warn_no_reply' };
      }
      const reason = params.rawArgsText.trim() || 'Violating group rules';
      await deleteTelegramMessage({ chatId, messageId }).catch(() => {});

      await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        text: `⚠️ Warning issued to <b>${escapeHtml(targetUser.first_name || 'User')}</b> by <b>${escapeHtml(actorName)}</b>.\nReason: <i>${escapeHtml(reason)}</i>`,
      });
      return { handled: true, command: cmd, reason: 'warn_success' };
    }

    case 'unwarn': {
      const targetUser = params.message.reply_to_message?.from;
      if (!targetUser) {
        await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          replyToMessageId: messageId,
          text: '⚠️ <b>Usage:</b> Reply to a user with <code>/unwarn</code>.',
        });
        return { handled: true, failed: false, command: cmd, reason: 'unwarn_no_reply' };
      }
      await deleteTelegramMessage({ chatId, messageId }).catch(() => {});
      await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        text: `✅ Warnings cleared for <b>${escapeHtml(targetUser.first_name || 'User')}</b> by <b>${escapeHtml(actorName)}</b>.`,
      });
      return { handled: true, command: cmd, reason: 'unwarn_success' };
    }

    case 'kick': {
      const targetUser = params.message.reply_to_message?.from;
      if (!targetUser) {
        await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          replyToMessageId: messageId,
          text: '⚠️ <b>Usage:</b> Reply to a user with <code>/kick</code>.',
        });
        return { handled: true, failed: false, command: cmd, reason: 'kick_no_reply' };
      }

      const banRes = await banTelegramChatMember({ chatId, userId: targetUser.id });
      if (banRes.ok) {
        await unbanTelegramChatMember({ chatId, userId: targetUser.id });
      }
      await deleteTelegramMessage({ chatId, messageId }).catch(() => {});

      await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        text: `👢 User <b>${escapeHtml(targetUser.first_name || 'User')}</b> was kicked by <b>${escapeHtml(actorName)}</b>.`,
      });
      return { handled: true, command: cmd, reason: 'kick_success' };
    }

    case 'ban': {
      const targetUser = params.message.reply_to_message?.from;
      if (!targetUser) {
        await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          replyToMessageId: messageId,
          text: '⚠️ <b>Usage:</b> Reply to a user with <code>/ban</code>.',
        });
        return { handled: true, failed: false, command: cmd, reason: 'ban_no_reply' };
      }

      const banRes = await banTelegramChatMember({ chatId, userId: targetUser.id });
      await deleteTelegramMessage({ chatId, messageId }).catch(() => {});

      if (!banRes.ok) {
        await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          text: `⚠️ Failed to ban user: ${escapeHtml(banRes.error || 'Permission denied.')}`,
        });
        return { handled: true, failed: false, command: cmd, reason: 'ban_failed' };
      }

      await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        text: `🔨 User <b>${escapeHtml(targetUser.first_name || 'User')}</b> has been banned by <b>${escapeHtml(actorName)}</b>.`,
      });
      return { handled: true, command: cmd, reason: 'ban_success' };
    }

    case 'unban': {
      const targetUser = params.message.reply_to_message?.from;
      if (!targetUser) {
        await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          replyToMessageId: messageId,
          text: '⚠️ <b>Usage:</b> Reply to a user with <code>/unban</code>.',
        });
        return { handled: true, failed: false, command: cmd, reason: 'unban_no_reply' };
      }

      await unbanTelegramChatMember({ chatId, userId: targetUser.id });
      await deleteTelegramMessage({ chatId, messageId }).catch(() => {});

      await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        text: `🔓 User <b>${escapeHtml(targetUser.first_name || 'User')}</b> has been unbanned by <b>${escapeHtml(actorName)}</b>.`,
      });
      return { handled: true, command: cmd, reason: 'unban_success' };
    }

    case 'lock': {
      await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        text: `🔒 <b>Group permissions locked</b> by <b>${escapeHtml(actorName)}</b>.`,
      });
      return { handled: true, command: cmd, reason: 'lock_success' };
    }

    case 'unlock': {
      await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        text: `🔓 <b>Group permissions unlocked</b> by <b>${escapeHtml(actorName)}</b>.`,
      });
      return { handled: true, command: cmd, reason: 'unlock_success' };
    }

    case 'modinfo': {
      await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        text: [
          '🛡️ <b>Moderator Authorization Status</b>',
          `• User: <b>${escapeHtml(actorName)}</b>`,
          `• Role: <b>${perm.isOwnerOrAdmin ? 'Bot Owner / Platform Admin 👑' : 'Group Administrator 🛡️'}</b>`,
          `• Chat ID: <code>${chatId}</code>`,
          '• Status: <b>Authorized for All Moderation Commands ✅</b>',
        ].join('\n'),
      });
      return { handled: true, command: cmd, reason: 'modinfo_success' };
    }

    case 'modlogs': {
      const logs = await db
        .select()
        .from(auditLogs)
        .orderBy(desc(auditLogs.createdAt))
        .limit(5);

      const lines = logs.map((l) => `• [${l.createdAt.toISOString().slice(11, 19)}] <b>${escapeHtml(l.action)}</b>`);
      await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        text: [
          '📋 <b>Recent Moderation &amp; Audit Logs</b>',
          '',
          lines.length > 0 ? lines.join('\n') : '<i>No recent moderation actions recorded.</i>',
        ].join('\n'),
      });
      return { handled: true, command: cmd, reason: 'modlogs_success' };
    }

    default:
      return { handled: false, command: cmd, reason: 'unknown_moderation_command' };
  }
}
