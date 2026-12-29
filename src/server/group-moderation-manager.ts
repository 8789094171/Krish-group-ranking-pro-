import { and, desc, eq, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  auditLogs,
  groupBans,
  groupMembers,
  groupWarnings,
  groups,
  moderationLogs,
  telegramUsers,
  tgUserProfiles,
} from '../db/schema.ts';
import {
  sendTelegramMessage,
  deleteTelegramMessage,
  deleteTelegramMessagesBatch,
  pinTelegramChatMessage,
  unpinTelegramChatMessage,
  unpinAllTelegramChatMessages,
  restrictTelegramChatMember,
  setTelegramChatPermissions,
  banTelegramChatMember,
  unbanTelegramChatMember,
  isTelegramChatAdministrator,
} from './telegram.ts';
import { isBotOwner } from './group-removal-system.ts';
import { isAuthorizedTelegramAdmin } from './broadcast.ts';
import { isActiveCustomGroupModerator } from './iris-expansion-engine.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import type { BroadcastCommandMessage as TelegramMessage } from './broadcast-commands.ts';
import {
  formatSecondsHuman,
  getOrCreateSecurityProConfig,
  isSecurityProProtectedMember,
  issueWarningWithAutoAction,
  parseDurationTokenSeconds,
} from './krish-security-pro.ts';
import {
  logModerationAction,
  markRetainedMessageDeleted,
  markRetainedMessagesDeletedBatch,
} from './message-retention.ts';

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

const processedModUpdates = new Map<number, number>();

function markModUpdateOnce(updateId: number): boolean {
  if (!Number.isFinite(updateId) || updateId <= 0) return true;
  const now = Date.now();
  const prev = processedModUpdates.get(updateId);
  if (prev && now - prev < 60_000) return false;
  processedModUpdates.set(updateId, now);
  if (processedModUpdates.size > 1000) {
    for (const [k, ts] of processedModUpdates.entries()) {
      if (now - ts > 60_000) processedModUpdates.delete(k);
    }
  }
  return true;
}

function parseDurationAndReason(
  restArgs: string[],
  defaultReason: string
): { durationSeconds: number | null; reason: string } {
  if (restArgs.length === 0) {
    return { durationSeconds: null, reason: defaultReason };
  }
  const firstSec = parseDurationTokenSeconds(restArgs[0]);
  if (firstSec !== null) {
    return {
      durationSeconds: firstSec,
      reason: restArgs.slice(1).join(' ').trim() || defaultReason,
    };
  }
  return {
    durationSeconds: null,
    reason: restArgs.join(' ').trim() || defaultReason,
  };
}

async function verifyModeratorPermission(
  chatId: string | number,
  userId: number,
  username?: string,
  senderChatId?: number | string
): Promise<{ allowed: boolean; isOwnerOrAdmin: boolean; isCustomMod: boolean }> {
  if (
    userId === 1087968824 &&
    senderChatId !== undefined &&
    String(senderChatId) === String(chatId)
  ) {
    return { allowed: true, isOwnerOrAdmin: true, isCustomMod: false };
  }
  if (await isBotOwner(userId, username)) return { allowed: true, isOwnerOrAdmin: true, isCustomMod: false };
  const plat = await isAuthorizedTelegramAdmin(userId, username);
  if (plat.authorized) return { allowed: true, isOwnerOrAdmin: true, isCustomMod: false };
  const tgAdmin = await isTelegramChatAdministrator(chatId, userId);
  if (tgAdmin.isAdmin) return { allowed: true, isOwnerOrAdmin: false, isCustomMod: false };
  const customMod = await isActiveCustomGroupModerator(chatId, userId);
  return { allowed: customMod, isOwnerOrAdmin: false, isCustomMod: customMod };
}

async function resolveModTargetUser(params: {
  chatId: string;
  message: TelegramMessage;
  args: string[];
}): Promise<{ id: number; firstName: string; username?: string | null; restArgs: string[] } | null> {
  const replied = params.message.reply_to_message?.from;
  if (replied?.id) {
    return {
      id: replied.id,
      firstName: replied.first_name || replied.username || 'User',
      username: replied.username || null,
      restArgs: [...params.args],
    };
  }
  const tok = (params.args[0] || '').trim();
  if (/^\d{4,20}$/.test(tok)) {
    const [prof] = await db
      .select({ firstName: tgUserProfiles.firstName, username: tgUserProfiles.username })
      .from(tgUserProfiles)
      .where(eq(tgUserProfiles.telegramUserId, tok))
      .limit(1);
    return {
      id: Number(tok),
      firstName: prof?.firstName || `User ${tok}`,
      username: prof?.username || null,
      restArgs: params.args.slice(1),
    };
  }
  if (tok.startsWith('@') && tok.length > 2) {
    const clean = tok.slice(1).toLowerCase();
    const [prof] = await db
      .select()
      .from(tgUserProfiles)
      .where(sql`lower(${tgUserProfiles.username}) = ${clean}`)
      .limit(1);
    if (prof) {
      return {
        id: Number(prof.telegramUserId),
        firstName: prof.firstName || clean,
        username: prof.username || clean,
        restArgs: params.args.slice(1),
      };
    }
    const [tgu] = await db
      .select()
      .from(telegramUsers)
      .where(sql`lower(${telegramUsers.username}) = ${clean}`)
      .limit(1);
    if (tgu) {
      return {
        id: Number(tgu.telegramUserId),
        firstName: tgu.firstName || clean,
        username: tgu.username || clean,
        restArgs: params.args.slice(1),
      };
    }
    const [grp] = await db
      .select({ id: groups.id })
      .from(groups)
      .where(eq(groups.telegramChatId, params.chatId))
      .limit(1);
    if (grp) {
      const [gm] = await db
        .select()
        .from(groupMembers)
        .where(and(eq(groupMembers.groupId, grp.id), sql`lower(${groupMembers.username}) = ${clean}`))
        .limit(1);
      if (gm) {
        return {
          id: Number(gm.telegramUserId),
          firstName: gm.firstName || clean,
          username: gm.username || clean,
          restArgs: params.args.slice(1),
        };
      }
    }
  }
  return null;
}

async function isTargetProtectedAdmin(
  groupId: number | null,
  chatId: string,
  targetUserId: number,
  targetUsername?: string | null
): Promise<boolean> {
  if (groupId) {
    return await isSecurityProProtectedMember(
      groupId,
      chatId,
      targetUserId,
      targetUsername || undefined
    );
  }
  if (await isBotOwner(targetUserId, targetUsername || undefined)) return true;
  const plat = await isAuthorizedTelegramAdmin(String(targetUserId), targetUsername || undefined);
  if (plat.authorized) return true;
  const tgAdmin = await isTelegramChatAdministrator(chatId, targetUserId);
  return tgAdmin.isAdmin;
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

  if (!markModUpdateOnce(params.updateId)) {
    return { handled: true, command: cmd, reason: 'duplicate_moderation_update_ignored' };
  }

  const perm = await verifyModeratorPermission(chatId, userId, username, params.message.sender_chat?.id);
  if (!perm.allowed) {
    await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      replyToMessageId: messageId,
      text: '🚫 <b>Access Denied</b>\nGroup moderation commands require <b>Group Administrator</b> or <b>Bot Moderator</b> permissions.',
    });
    return { handled: true, failed: false, command: cmd, reason: 'moderator_permission_denied' };
  }

  const [grpRow] = await db
    .select()
    .from(groups)
    .where(eq(groups.telegramChatId, chatId))
    .limit(1);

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

      const repliedMsg = params.message.reply_to_message as
        | (TelegramMessage['reply_to_message'] & {
            caption?: string;
            photo?: unknown[];
            video?: unknown;
            document?: unknown;
            sticker?: unknown;
          })
        | undefined;
      const repliedText = (repliedMsg?.text || repliedMsg?.caption || '').trim();
      const repliedKind: 'text' | 'photo' | 'video' | 'document' | 'sticker' | 'other' = repliedMsg?.photo?.length
        ? 'photo'
        : repliedMsg?.video
          ? 'video'
          : repliedMsg?.document
            ? 'document'
            : repliedMsg?.sticker
              ? 'sticker'
              : repliedText
                ? 'text'
                : 'other';

      await markRetainedMessageDeleted(chatId, targetMsgId, {
        groupId: grpRow?.id ?? null,
        senderTelegramId: repliedMsg?.from?.id ?? null,
        senderUsername: repliedMsg?.from?.username ?? null,
        senderName: repliedMsg?.from?.first_name || repliedMsg?.from?.username || 'Member',
        messageType: repliedKind,
        textContent: repliedText || `[${repliedKind}]`,
      }).catch(() => {});
      await logModerationAction({
        groupId: grpRow?.id ?? null,
        telegramChatId: chatId,
        action: 'del',
        targetTelegramId: params.message.reply_to_message?.from?.id ?? null,
        targetName: params.message.reply_to_message?.from?.first_name || `Message #${targetMsgId}`,
        actorTelegramId: userId,
        actorName,
        reason: params.rawArgsText.trim() || `Deleted message #${targetMsgId}`,
        telegramMessageId: targetMsgId,
      });
      await db.insert(auditLogs).values({
        action: 'message_deleted',
        targetType: 'message',
        targetId: String(targetMsgId),
        status: 'success',
        details: { chatId, targetMsgId, moderator: actorName },
        createdAt: new Date(),
      }).catch(() => {});
      return { handled: true, command: cmd, reason: 'del_success' };
    }

    case 'purge': {
      const countArg = parseInt(params.args[0] || '10', 10);
      const limit = Math.min(Math.max(Number.isFinite(countArg) ? countArg : 10, 2), 100);
      const messageIds: number[] = [];
      const startId = params.message.reply_to_message?.message_id || messageId;
      for (let i = 0; i < limit; i++) {
        const mid = startId - i;
        if (mid > 0) messageIds.push(mid);
      }

      const purgeRes = await deleteTelegramMessagesBatch({ chatId, messageIds });
      await deleteTelegramMessage({ chatId, messageId }).catch(() => {});
      if (purgeRes.ok) {
        await markRetainedMessagesDeletedBatch(chatId, messageIds).catch(() => {});
      }

      const deletedCount = purgeRes.ok ? purgeRes.deletedCount : 0;

      await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        text: `🧹 Purged up to <b>${limit}</b> messages by <b>${escapeHtml(actorName)}</b>. (${deletedCount} successfully removed).`,
      });

      await logModerationAction({
        groupId: grpRow?.id ?? null,
        telegramChatId: chatId,
        action: 'purge',
        actorTelegramId: userId,
        actorName,
        reason: `Purged ${deletedCount}/${limit} messages`,
      });
      await db.insert(auditLogs).values({
        action: 'messages_purged',
        targetType: 'group',
        targetId: chatId,
        status: 'success',
        details: { chatId, count: deletedCount, moderator: actorName },
        createdAt: new Date(),
      }).catch(() => {});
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
      if (!perm.allowed || perm.isCustomMod) {
        await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          text: '🚫 <code>/unpinall</code> requires Telegram Group Administrator or Bot Owner privileges.',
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
      const targetUser = await resolveModTargetUser({ chatId, message: params.message, args: params.args });
      if (!targetUser) {
        await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          replyToMessageId: messageId,
          text: '⚠️ <b>Usage:</b> Reply to a user or pass <code>/mute [@user] [2h|30m|1d] [reason]</code>.',
        });
        return { handled: true, failed: false, command: cmd, reason: 'mute_no_target' };
      }
      if (await isTargetProtectedAdmin(grpRow?.id ?? null, chatId, targetUser.id, targetUser.username)) {
        await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          replyToMessageId: messageId,
          text: '🛡️ <b>Protected Member:</b> Group Administrators and Owners cannot be muted.',
        });
        return { handled: true, failed: false, command: cmd, reason: 'mute_protected_target' };
      }

      const secCfg = grpRow ? await getOrCreateSecurityProConfig(grpRow.id, chatId) : null;
      const defaultDurSec = Math.max(60, (secCfg?.defaultMuteMinutes || 60) * 60);
      const { durationSeconds, reason } = parseDurationAndReason(
        targetUser.restArgs,
        'Muted by group moderator'
      );
      const effectiveDurSec = Math.max(60, durationSeconds ?? defaultDurSec);
      const untilUnix = Math.floor(Date.now() / 1000) + effectiveDurSec;

      const res = await restrictTelegramChatMember({
        chatId,
        userId: targetUser.id,
        permissions: { can_send_messages: false },
        untilDateUnix: untilUnix,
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

      await logModerationAction({
        groupId: grpRow?.id ?? null,
        telegramChatId: chatId,
        action: 'mute',
        targetTelegramId: targetUser.id,
        targetName: targetUser.firstName,
        actorTelegramId: userId,
        actorName,
        reason: `[${formatSecondsHuman(effectiveDurSec)}] ${reason}`,
      });

      await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        text: `🔇 User <b>${escapeHtml(targetUser.firstName)}</b> has been muted for <b>${formatSecondsHuman(effectiveDurSec)}</b> by <b>${escapeHtml(actorName)}</b>.\n📝 Reason: <i>${escapeHtml(reason)}</i>`,
      });
      return { handled: true, command: cmd, reason: 'mute_success' };
    }

    case 'unmute': {
      const targetUser = await resolveModTargetUser({ chatId, message: params.message, args: params.args });
      if (!targetUser) {
        await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          replyToMessageId: messageId,
          text: '⚠️ <b>Usage:</b> Reply to a user or pass <code>/unmute @user</code>.',
        });
        return { handled: true, failed: false, command: cmd, reason: 'unmute_no_target' };
      }

      const res = await restrictTelegramChatMember({
        chatId,
        userId: targetUser.id,
        permissions: {
          can_send_messages: true,
          can_send_audios: true,
          can_send_documents: true,
          can_send_photos: true,
          can_send_videos: true,
          can_send_polls: true,
          can_send_other_messages: true,
          can_add_web_page_previews: true,
          can_invite_users: true,
        },
      });
      if (!res.ok) {
        await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          text: `⚠️ Failed to unmute user: ${escapeHtml(res.error || 'Permission denied.')}`,
        });
        return { handled: true, failed: false, command: cmd, reason: 'unmute_failed' };
      }
      await deleteTelegramMessage({ chatId, messageId }).catch(() => {});

      await logModerationAction({
        groupId: grpRow?.id ?? null,
        telegramChatId: chatId,
        action: 'unmute',
        targetTelegramId: targetUser.id,
        targetName: targetUser.firstName,
        actorTelegramId: userId,
        actorName,
        reason: targetUser.restArgs.join(' ').trim() || 'Permissions restored by moderator',
      });

      await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        text: `🔊 User <b>${escapeHtml(targetUser.firstName)}</b> has been unmuted by <b>${escapeHtml(actorName)}</b>.`,
      });
      return { handled: true, command: cmd, reason: 'unmute_success' };
    }

    case 'warn': {
      const targetUser = await resolveModTargetUser({ chatId, message: params.message, args: params.args });
      if (!targetUser) {
        await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          replyToMessageId: messageId,
          text: '⚠️ <b>Usage:</b> Reply to a user or pass <code>/warn @user [reason]</code>.',
        });
        return { handled: true, failed: false, command: cmd, reason: 'warn_no_target' };
      }
      if (await isTargetProtectedAdmin(grpRow?.id ?? null, chatId, targetUser.id, targetUser.username)) {
        await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          replyToMessageId: messageId,
          text: '🛡️ <b>Protected Member:</b> Group Administrators and Owners cannot be warned.',
        });
        return { handled: true, failed: false, command: cmd, reason: 'warn_protected_target' };
      }
      const reason = targetUser.restArgs.join(' ').trim() || 'Violating group rules';
      let warnCount = 1;
      let warnThreshold = 3;
      let autoActionExecuted: string | null = null;

      if (grpRow) {
        const warnRes = await issueWarningWithAutoAction({
          group: grpRow,
          chatId,
          targetUserId: targetUser.id,
          targetName: targetUser.firstName,
          targetUsername: targetUser.username,
          actorTelegramId: String(userId),
          actorName,
          reason,
          messageId: params.message.reply_to_message?.message_id,
        });
        warnCount = warnRes.warnCount;
        warnThreshold = warnRes.warnThreshold;
        autoActionExecuted = warnRes.autoActionExecuted;
      }

      await logModerationAction({
        groupId: grpRow?.id ?? null,
        telegramChatId: chatId,
        action: 'warn',
        targetTelegramId: targetUser.id,
        targetName: targetUser.firstName,
        actorTelegramId: userId,
        actorName,
        reason: `[${warnCount}/${warnThreshold}] ${reason}`,
        telegramMessageId: params.message.reply_to_message?.message_id ?? null,
      });

      await deleteTelegramMessage({ chatId, messageId }).catch(() => {});

      await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        text: [
          `⚠️ Warning <b>${warnCount}/${warnThreshold}</b> issued to <b>${escapeHtml(targetUser.firstName)}</b> by <b>${escapeHtml(actorName)}</b>.`,
          `📝 Reason: <i>${escapeHtml(reason)}</i>`,
          ...(autoActionExecuted
            ? [`⚡ <b>Auto-Action Triggered:</b> User was <b>${escapeHtml(autoActionExecuted)}</b>!`]
            : []),
        ].join('\n'),
      });
      return { handled: true, command: cmd, reason: 'warn_success' };
    }

    case 'unwarn': {
      const targetUser = await resolveModTargetUser({ chatId, message: params.message, args: params.args });
      if (!targetUser) {
        await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          replyToMessageId: messageId,
          text: '⚠️ <b>Usage:</b> Reply to a user or pass <code>/unwarn @user</code> (or user ID) to clear their warnings.',
        });
        return { handled: true, failed: false, command: cmd, reason: 'unwarn_no_target' };
      }
      if (!grpRow) {
        await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          replyToMessageId: messageId,
          text: '⚠️ Group is not registered in the database yet.',
        });
        return { handled: true, failed: false, command: cmd, reason: 'unwarn_group_missing' };
      }
      const cleared = await db
        .update(groupWarnings)
        .set({ isActive: false })
        .where(
          and(
            eq(groupWarnings.groupId, grpRow.id),
            eq(groupWarnings.targetTelegramUserId, String(targetUser.id)),
            eq(groupWarnings.isActive, true)
          )
        )
        .returning({ id: groupWarnings.id });

      await logModerationAction({
        groupId: grpRow.id,
        telegramChatId: chatId,
        action: 'unwarn',
        targetTelegramId: targetUser.id,
        targetName: targetUser.firstName,
        actorTelegramId: userId,
        actorName,
        reason: `Cleared ${cleared.length} active warning(s) by ${actorName}`,
      });

      await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        text:
          cleared.length > 0
            ? `✅ Cleared <b>${cleared.length}</b> active warning(s) for <b>${escapeHtml(targetUser.firstName)}</b> (<code>${targetUser.id}</code>) by <b>${escapeHtml(actorName)}</b>.`
            : `ℹ️ <b>${escapeHtml(targetUser.firstName)}</b> had <b>0 active warnings</b> in this group.`,
      });
      return { handled: true, command: cmd, reason: 'unwarn_success' };
    }

    case 'kick': {
      const targetUser = await resolveModTargetUser({ chatId, message: params.message, args: params.args });
      if (!targetUser) {
        await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          replyToMessageId: messageId,
          text: '⚠️ <b>Usage:</b> Reply to a user or pass <code>/kick @user [reason]</code>.',
        });
        return { handled: true, failed: false, command: cmd, reason: 'kick_no_target' };
      }
      if (await isTargetProtectedAdmin(grpRow?.id ?? null, chatId, targetUser.id, targetUser.username)) {
        await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          replyToMessageId: messageId,
          text: '🛡️ <b>Protected Member:</b> Group Administrators and Owners cannot be kicked.',
        });
        return { handled: true, failed: false, command: cmd, reason: 'kick_protected_target' };
      }

      const reason = targetUser.restArgs.join(' ').trim() || 'Removed by group moderator';
      const banRes = await banTelegramChatMember({ chatId, userId: targetUser.id });
      if (!banRes.ok) {
        await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          text: `⚠️ Failed to kick user: ${escapeHtml(banRes.error || 'Bot lacks Restrict/Ban permission.')}`,
        });
        return { handled: true, failed: false, command: cmd, reason: 'kick_failed' };
      }
      await unbanTelegramChatMember({ chatId, userId: targetUser.id, onlyIfBanned: true });
      await deleteTelegramMessage({ chatId, messageId }).catch(() => {});

      await logModerationAction({
        groupId: grpRow?.id ?? null,
        telegramChatId: chatId,
        action: 'kick',
        targetTelegramId: targetUser.id,
        targetName: targetUser.firstName,
        actorTelegramId: userId,
        actorName,
        reason,
      });

      await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        text: `👢 User <b>${escapeHtml(targetUser.firstName)}</b> was kicked by <b>${escapeHtml(actorName)}</b>.\n📝 Reason: <i>${escapeHtml(reason)}</i>`,
      });
      return { handled: true, command: cmd, reason: 'kick_success' };
    }

    case 'ban': {
      const targetUser = await resolveModTargetUser({ chatId, message: params.message, args: params.args });
      if (!targetUser) {
        await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          replyToMessageId: messageId,
          text: '⚠️ <b>Usage:</b> Reply to a user or pass <code>/ban [@user] [2h|1d|7d] [reason]</code>.',
        });
        return { handled: true, failed: false, command: cmd, reason: 'ban_no_target' };
      }
      if (await isTargetProtectedAdmin(grpRow?.id ?? null, chatId, targetUser.id, targetUser.username)) {
        await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          replyToMessageId: messageId,
          text: '🛡️ <b>Protected Member:</b> Group Administrators and Owners cannot be banned.',
        });
        return { handled: true, failed: false, command: cmd, reason: 'ban_protected_target' };
      }

      const { durationSeconds, reason } = parseDurationAndReason(
        targetUser.restArgs,
        'Banned by group moderator'
      );
      const untilDateUnix = durationSeconds
        ? Math.floor(Date.now() / 1000) + Math.max(60, durationSeconds)
        : undefined;

      const banRes = await banTelegramChatMember({
        chatId,
        userId: targetUser.id,
        untilDateUnix,
      });
      await deleteTelegramMessage({ chatId, messageId }).catch(() => {});

      if (!banRes.ok) {
        await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          text: `⚠️ Failed to ban user: ${escapeHtml(banRes.error || 'Permission denied.')}`,
        });
        return { handled: true, failed: false, command: cmd, reason: 'ban_failed' };
      }

      if (grpRow) {
        await db
          .insert(groupBans)
          .values({
            groupId: grpRow.id,
            telegramChatId: chatId,
            telegramUserId: String(targetUser.id),
            firstName: targetUser.firstName.slice(0, 120),
            username: targetUser.username || null,
            bannedByUserId: String(userId),
            reason: (durationSeconds ? `[${formatSecondsHuman(durationSeconds)}] ${reason}` : reason).slice(0, 300),
          })
          .onConflictDoUpdate({
            target: [groupBans.groupId, groupBans.telegramUserId],
            set: {
              firstName: targetUser.firstName.slice(0, 120),
              username: targetUser.username || null,
              bannedByUserId: String(userId),
              reason: (durationSeconds ? `[${formatSecondsHuman(durationSeconds)}] ${reason}` : reason).slice(0, 300),
            },
          })
          .catch(() => {});
      }

      const durBadge = durationSeconds ? ` for <b>${formatSecondsHuman(durationSeconds)}</b>` : ' permanently';
      await logModerationAction({
        groupId: grpRow?.id ?? null,
        telegramChatId: chatId,
        action: 'ban',
        targetTelegramId: targetUser.id,
        targetName: targetUser.firstName,
        actorTelegramId: userId,
        actorName,
        reason: `${durationSeconds ? `[${formatSecondsHuman(durationSeconds)}] ` : '[permanent] '}${reason}`,
      });

      await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        text: `🔨 User <b>${escapeHtml(targetUser.firstName)}</b> has been banned${durBadge} by <b>${escapeHtml(actorName)}</b>.\n📝 Reason: <i>${escapeHtml(reason)}</i>`,
      });
      return { handled: true, command: cmd, reason: 'ban_success' };
    }

    case 'unban': {
      const targetUser = await resolveModTargetUser({ chatId, message: params.message, args: params.args });
      if (!targetUser) {
        await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          replyToMessageId: messageId,
          text: '⚠️ <b>Usage:</b> Reply to a user or pass <code>/unban @user</code>.',
        });
        return { handled: true, failed: false, command: cmd, reason: 'unban_no_target' };
      }

      const res = await unbanTelegramChatMember({ chatId, userId: targetUser.id, onlyIfBanned: true });
      if (!res.ok) {
        await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          text: `⚠️ Failed to unban user: ${escapeHtml(res.error || 'Permission denied.')}`,
        });
        return { handled: true, failed: false, command: cmd, reason: 'unban_failed' };
      }

      if (grpRow) {
        await db
          .delete(groupBans)
          .where(
            and(
              eq(groupBans.groupId, grpRow.id),
              eq(groupBans.telegramUserId, String(targetUser.id))
            )
          )
          .catch(() => {});
      }

      await deleteTelegramMessage({ chatId, messageId }).catch(() => {});

      await logModerationAction({
        groupId: grpRow?.id ?? null,
        telegramChatId: chatId,
        action: 'unban',
        targetTelegramId: targetUser.id,
        targetName: targetUser.firstName,
        actorTelegramId: userId,
        actorName,
        reason: targetUser.restArgs.join(' ').trim() || 'Unbanned by group moderator',
      });

      await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        text: `🔓 User <b>${escapeHtml(targetUser.firstName)}</b> has been unbanned by <b>${escapeHtml(actorName)}</b>.`,
      });
      return { handled: true, command: cmd, reason: 'unban_success' };
    }

    case 'lock': {
      const res = await setTelegramChatPermissions({
        chatId,
        permissions: { can_send_messages: false, can_send_other_messages: false },
      });
      if (!res.ok) {
        await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          text: `⚠️ Failed to lock chat: ${escapeHtml(res.error || 'Bot lacks Restrict Users admin permission.')}`,
        });
        return { handled: true, failed: false, command: cmd, reason: 'lock_failed' };
      }
      await logModerationAction({
        groupId: grpRow?.id ?? null,
        telegramChatId: chatId,
        action: 'lock',
        actorTelegramId: userId,
        actorName,
        reason: 'Chat permissions locked by moderator',
      });
      await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        text: `🔒 <b>Group permissions locked</b> by <b>${escapeHtml(actorName)}</b>.`,
      });
      return { handled: true, command: cmd, reason: 'lock_success' };
    }

    case 'unlock': {
      const res = await setTelegramChatPermissions({
        chatId,
        permissions: {
          can_send_messages: true,
          can_send_audios: true,
          can_send_documents: true,
          can_send_photos: true,
          can_send_videos: true,
          can_send_polls: true,
          can_send_other_messages: true,
          can_add_web_page_previews: true,
        },
      });
      if (!res.ok) {
        await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          text: `⚠️ Failed to unlock chat: ${escapeHtml(res.error || 'Bot lacks Restrict Users admin permission.')}`,
        });
        return { handled: true, failed: false, command: cmd, reason: 'unlock_failed' };
      }
      await logModerationAction({
        groupId: grpRow?.id ?? null,
        telegramChatId: chatId,
        action: 'unlock',
        actorTelegramId: userId,
        actorName,
        reason: 'Chat permissions unlocked by moderator',
      });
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
          `• Role: <b>${perm.isOwnerOrAdmin ? 'Bot Owner / Platform Admin 👑' : perm.isCustomMod ? 'Custom Group Moderator 🛡️' : 'Group Administrator ⚡'}</b>`,
          `• Chat ID: <code>${chatId}</code>`,
          '• Status: <b>Authorized for Moderation Commands ✅</b>',
        ].join('\n'),
      });
      return { handled: true, command: cmd, reason: 'modinfo_success' };
    }

    case 'modlogs': {
      const logs = await db
        .select()
        .from(moderationLogs)
        .where(eq(moderationLogs.telegramChatId, chatId))
        .orderBy(desc(moderationLogs.createdAt))
        .limit(8);

      const lines = logs.map(
        (l) =>
          `• [${l.createdAt.toISOString().slice(11, 19)}] <b>${escapeHtml(l.action)}</b>${l.targetName ? ` → ${escapeHtml(l.targetName)}` : ''}`
      );
      await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        text: [
          '📋 <b>Recent Group Moderation Logs</b>',
          '',
          lines.length > 0 ? lines.join('\n') : '<i>No recent moderation actions recorded for this group.</i>',
        ].join('\n'),
      });
      return { handled: true, command: cmd, reason: 'modlogs_success' };
    }

    default:
      return { handled: false, command: cmd, reason: 'unknown_moderation_command' };
  }
}
