import { and, desc, eq, sql } from 'drizzle-orm';
import { db, ensureDatabaseTables } from '../db/index.ts';
import { groupApprovals, groups } from '../db/schema.ts';
import { writeAuditLog } from '../db/users.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import { isAuthorizedTelegramAdmin } from './broadcast.ts';
import {
  approveChatJoinRequest,
  deleteTelegramMessage,
  isTelegramChatAdministrator,
  restrictTelegramChatMember,
  sendTelegramMessage,
} from './telegram.ts';
import { isBotOwner } from './group-removal-system.ts';

export const APPROVAL_COMMAND_NAMES = new Set([
  'approve',
  'unapprove',
  'approveall',
  'unapproveall',
  'approved',
  'pending',
  'approvalhelp',
]);

async function verifyAdminPermission(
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

export async function isUserApprovedInGroup(groupId: number, telegramUserId: string): Promise<boolean> {
  try {
    const [row] = await db
      .select({ isApproved: groupApprovals.isApproved })
      .from(groupApprovals)
      .where(and(eq(groupApprovals.groupId, groupId), eq(groupApprovals.telegramUserId, telegramUserId)))
      .limit(1);
    if (!row) {
      return false; // Default unapproved
    }
    return Boolean(row.isApproved);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/relation "group_approvals" does not exist/i.test(msg)) {
      try {
        await ensureDatabaseTables();
        const [row2] = await db
          .select({ isApproved: groupApprovals.isApproved })
          .from(groupApprovals)
          .where(and(eq(groupApprovals.groupId, groupId), eq(groupApprovals.telegramUserId, telegramUserId)))
          .limit(1);
        return Boolean(row2?.isApproved);
      } catch {
        return true; // Fail open if retry fails
      }
    }
    console.error('[Approval System] Failed to check user approval status:', err);
    return true; // Fail open to avoid locking out group communication if DB blips
  }
}

export async function handleApprovalCommand(params: {
  updateId: number;
  command: string;
  rawArgsText: string;
  args: string[];
  message: any;
  ensureGroupRegistered: (chat: any) => Promise<any>;
}): Promise<{ handled: boolean; failed: boolean; reason: string; command?: string }> {
  const { command, args, message, ensureGroupRegistered } = params;
  const chat = message.chat;
  const chatId = String(chat.id);
  const isGroup = chat.type === 'group' || chat.type === 'supergroup';
  const user = message.from;
  const userId = user ? user.id : 0;
  const username = user?.username;
  const messageId = message.message_id;

  console.log(
    `[Approval System Debug] updateId=${params.updateId} command=/${command} chatId=${chatId} userId=${userId} username=${username || 'none'}`
  );

  if (!isGroup) {
    await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      text: '⚠️ Approval commands can only be executed inside Telegram groups.',
    }).catch(() => {});
    return { handled: true, failed: false, reason: 'private_chat', command };
  }

  const groupRow = await ensureGroupRegistered(chat);
  const groupId = groupRow && typeof groupRow === 'object' && 'id' in groupRow ? groupRow.id : null;
  if (!groupId) {
    await sendTelegramMessage({
      chatId,
      text: '⚠️ Group registration failed. Please try again.',
    }).catch(() => {});
    return { handled: true, failed: true, reason: 'group_not_registered', command };
  }

  // 1. /approvalhelp command
  if (command === 'approvalhelp') {
    const helpCard = [
      '╭━━━ ✦ KRISH APPROVAL SYSTEM ✦ ━━━╮',
      '│',
      '│  🛡️ <b>JOIN & MEMBER APPROVAL COMMANDS</b>',
      '│',
      '│  • <code>/approve</code> (reply to user or @username / ID)',
      '│  • <code>/unapprove</code> (reply to user or @username / ID)',
      '│  • <code>/approveall</code> — Approve all pending',
      '│  • <code>/unapproveall</code> — Reset all approvals',
      '│  • <code>/approved</code> — List approved members',
      '│  • <code>/pending</code> — List pending members & join requests',
      '│',
      '│  <i>Unapproved members cannot send messages.</i>',
      '│',
      '╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━╯',
    ].join('\n');

    await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      text: helpCard,
    }).catch(() => {});
    return { handled: true, failed: false, reason: 'approval_help', command };
  }

  // Verify Admin Permissions
  const isAdmin = await verifyAdminPermission(chatId, userId, username);
  console.log(`[Approval System Debug] Permission check for userId=${userId} in chatId=${chatId}: isAdmin=${isAdmin}`);

  if (!isAdmin) {
    await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      replyToMessageId: messageId,
      text: '🚫 <b>Permission Denied</b>\nOnly Group Admins and Owners can use this command.',
    }).catch(() => {});
    return { handled: true, failed: false, reason: 'permission_denied', command };
  }

  const adminName = `${user?.first_name || 'Admin'}${username ? ` (@${username})` : ''}`;

  // 2. /approved command
  if (command === 'approved') {
    const approvedRows = await db
      .select()
      .from(groupApprovals)
      .where(and(eq(groupApprovals.groupId, groupId), eq(groupApprovals.isApproved, true)))
      .limit(30);

    if (approvedRows.length === 0) {
      await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        text: 'ℹ️ <b>Approved Members</b>\nNo members are currently approved in this group.',
      }).catch(() => {});
      return { handled: true, failed: false, reason: 'no_approved', command };
    }

    const listText = approvedRows
      .map((r, i) => `${i + 1}. <b>${escapeHtml(r.firstName || 'Member')}</b> (<code>${r.telegramUserId}</code>)${r.username ? ` @${escapeHtml(r.username)}` : ''}`)
      .join('\n');

    await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      text: `✅ <b>Approved Members (${approvedRows.length}):</b>\n\n${listText}`,
    }).catch(() => {});
    return { handled: true, failed: false, reason: 'approved_list', command };
  }

  // 3. /pending command
  if (command === 'pending') {
    const pendingRows = await db
      .select()
      .from(groupApprovals)
      .where(and(eq(groupApprovals.groupId, groupId), eq(groupApprovals.isApproved, false)))
      .limit(30);

    if (pendingRows.length === 0) {
      await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        text: 'ℹ️ <b>Pending Members & Join Requests</b>\nNo pending unapproved members or join requests found.',
      }).catch(() => {});
      return { handled: true, failed: false, reason: 'no_pending', command };
    }

    const listText = pendingRows
      .map((r, i) => `${i + 1}. ⏳ <b>${escapeHtml(r.firstName || 'Member')}</b> (<code>${r.telegramUserId}</code>)${r.username ? ` @${escapeHtml(r.username)}` : ''}`)
      .join('\n');

    await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      text: `⏳ <b>Pending Approvals (${pendingRows.length}):</b>\n\n${listText}`,
    }).catch(() => {});
    return { handled: true, failed: false, reason: 'pending_list', command };
  }

  // 4. /approveall command
  if (command === 'approveall') {
    const pendingRows = await db
      .select()
      .from(groupApprovals)
      .where(and(eq(groupApprovals.groupId, groupId), eq(groupApprovals.isApproved, false)));

    const now = new Date();
    for (const p of pendingRows) {
      // Approve join request if pending
      await approveChatJoinRequest({ chatId, userId: p.telegramUserId }).catch(() => {});
      // Restore messaging permissions
      await restrictTelegramChatMember({
        chatId,
        userId: p.telegramUserId,
        permissions: {
          can_send_messages: true,
          can_send_media_messages: true,
          can_send_other_messages: true,
          can_add_web_page_previews: true,
          can_send_polls: true,
        },
      }).catch(() => {});
    }

    await db
      .update(groupApprovals)
      .set({
        isApproved: true,
        approvedByUserId: String(userId),
        approvedByUsername: username || null,
        updatedAt: now,
      })
      .where(and(eq(groupApprovals.groupId, groupId), eq(groupApprovals.isApproved, false)));

    await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      text: `✅ <b>All Pending Members & Join Requests Approved</b>\nApproved by <b>${escapeHtml(adminName)}</b> (${pendingRows.length} users).`,
    }).catch(() => {});

    writeAuditLog({
      actorUid: String(userId),
      actorEmail: username ? `@${username}` : String(userId),
      action: 'approve_all_members',
      targetType: 'group',
      targetId: chatId,
      status: 'success',
      details: { chatId, adminName, count: pendingRows.length },
    }).catch(() => {});

    return { handled: true, failed: false, reason: 'approve_all', command };
  }

  // 5. /unapproveall command
  if (command === 'unapproveall') {
    const approvedRows = await db
      .select()
      .from(groupApprovals)
      .where(and(eq(groupApprovals.groupId, groupId), eq(groupApprovals.isApproved, true)));

    const now = new Date();
    for (const a of approvedRows) {
      await restrictTelegramChatMember({
        chatId,
        userId: a.telegramUserId,
        permissions: {
          can_send_messages: false,
          can_send_media_messages: false,
          can_send_other_messages: false,
          can_add_web_page_previews: false,
          can_send_polls: false,
        },
      }).catch(() => {});
    }

    await db
      .update(groupApprovals)
      .set({
        isApproved: false,
        approvedByUserId: String(userId),
        approvedByUsername: username || null,
        updatedAt: now,
      })
      .where(and(eq(groupApprovals.groupId, groupId), eq(groupApprovals.isApproved, true)));

    await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      text: `⚠️ <b>All Approvals Revoked</b>\nRevoked by <b>${escapeHtml(adminName)}</b>. Unapproved members cannot send messages.`,
    }).catch(() => {});

    writeAuditLog({
      actorUid: String(userId),
      actorEmail: username ? `@${username}` : String(userId),
      action: 'unapprove_all_members',
      targetType: 'group',
      targetId: chatId,
      status: 'success',
      details: { chatId, adminName },
    }).catch(() => {});

    return { handled: true, failed: false, reason: 'unapprove_all', command };
  }

  // Target User determination for /approve and /unapprove (Reply, User ID, or @username)
  const repliedUser = message.reply_to_message?.from;
  let targetUserId = repliedUser ? String(repliedUser.id) : '';
  let targetFirstName = repliedUser?.first_name || 'Member';
  let targetUsername = repliedUser?.username || null;

  if (!targetUserId && args[0]) {
    const rawArg = args[0].trim();
    if (rawArg.startsWith('@')) {
      const searchUsername = rawArg.replace('@', '').toLowerCase();
      const matchedRow = await db
        .select()
        .from(groupApprovals)
        .where(and(eq(groupApprovals.groupId, groupId), sql`lower(${groupApprovals.username}) = ${searchUsername}`))
        .limit(1);
      if (matchedRow[0]) {
        targetUserId = matchedRow[0].telegramUserId;
        targetFirstName = matchedRow[0].firstName;
        targetUsername = matchedRow[0].username;
      } else {
        targetUsername = searchUsername;
      }
    } else {
      targetUserId = rawArg.replace(/[^\d]/g, '');
    }
  }

  console.log(`[Approval System Debug] Target User ID determined: ${targetUserId || 'none'} Username: ${targetUsername || 'none'}`);

  if (!targetUserId && !targetUsername) {
    await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      replyToMessageId: messageId,
      text: `⚠️ <b>Usage:</b> Reply to a user's message with <code>/${command}</code> or provide their Telegram User ID or @username.`,
    }).catch(() => {});
    return { handled: true, failed: true, reason: 'missing_target_user', command };
  }

  // If we have username but not ID, try looking up from DB again
  if (!targetUserId && targetUsername) {
    const matchedRow = await db
      .select()
      .from(groupApprovals)
      .where(and(eq(groupApprovals.groupId, groupId), sql`lower(${groupApprovals.username}) = ${targetUsername.toLowerCase()}`))
      .limit(1);
    if (matchedRow[0]) {
      targetUserId = matchedRow[0].telegramUserId;
      targetFirstName = matchedRow[0].firstName;
    }
  }

  if (!targetUserId) {
    await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      replyToMessageId: messageId,
      text: `⚠️ Could not resolve target user <code>${targetUsername ? `@${targetUsername}` : ''}</code>. Please reply directly to their message or provide their numeric User ID.`,
    }).catch(() => {});
    return { handled: true, failed: true, reason: 'user_not_resolved', command };
  }

  const now = new Date();

  // 6. /approve command
  if (command === 'approve') {
    // 1. Approve chat join request if pending
    await approveChatJoinRequest({ chatId, userId: targetUserId }).catch(() => {});

    // 2. Restore messaging permissions on member
    const restrictRes = await restrictTelegramChatMember({
      chatId,
      userId: targetUserId,
      permissions: {
        can_send_messages: true,
        can_send_media_messages: true,
        can_send_other_messages: true,
        can_add_web_page_previews: true,
        can_send_polls: true,
      },
    });

    if (!restrictRes.ok) {
      console.warn(`[Approval System] restrictTelegramChatMember restore warning for user ${targetUserId}: ${restrictRes.error}`);
    }

    await db
      .insert(groupApprovals)
      .values({
        groupId,
        telegramChatId: chatId,
        telegramUserId: targetUserId,
        username: targetUsername,
        firstName: targetFirstName.slice(0, 120),
        isApproved: true,
        approvedByUserId: String(userId),
        approvedByUsername: username || null,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [groupApprovals.groupId, groupApprovals.telegramUserId],
        set: {
          isApproved: true,
          approvedByUserId: String(userId),
          approvedByUsername: username || null,
          updatedAt: now,
        },
      });

    await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      text: `✅ <b>Member Approved & Join Request Accepted</b>\nUser <code>${targetUserId}</code> ${targetUsername ? `(@${targetUsername}) ` : ''}has been approved by <b>${escapeHtml(adminName)}</b>.`,
    }).catch(() => {});

    writeAuditLog({
      actorUid: String(userId),
      actorEmail: username ? `@${username}` : String(userId),
      action: 'approve_member',
      targetType: 'user',
      targetId: targetUserId,
      status: 'success',
      details: { chatId, targetUserId, adminName },
    }).catch(() => {});

    return { handled: true, failed: false, reason: 'approve_success', command };
  }

  // 7. /unapprove command
  if (command === 'unapprove') {
    // Restrict member messaging
    const restrictRes = await restrictTelegramChatMember({
      chatId,
      userId: targetUserId,
      permissions: {
        can_send_messages: false,
        can_send_media_messages: false,
        can_send_other_messages: false,
        can_add_web_page_previews: false,
        can_send_polls: false,
      },
    });

    if (!restrictRes.ok) {
      console.warn(`[Approval System] restrictTelegramChatMember ban warning for user ${targetUserId}: ${restrictRes.error}`);
    }

    await db
      .insert(groupApprovals)
      .values({
        groupId,
        telegramChatId: chatId,
        telegramUserId: targetUserId,
        username: targetUsername,
        firstName: targetFirstName.slice(0, 120),
        isApproved: false,
        approvedByUserId: String(userId),
        approvedByUsername: username || null,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [groupApprovals.groupId, groupApprovals.telegramUserId],
        set: {
          isApproved: false,
          approvedByUserId: String(userId),
          approvedByUsername: username || null,
          updatedAt: now,
        },
      });

    await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      text: `⚠️ <b>Approval Revoked</b>\nUser <code>${targetUserId}</code> ${targetUsername ? `(@${targetUsername}) ` : ''}has been unapproved and restricted by <b>${escapeHtml(adminName)}</b>.`,
    }).catch(() => {});

    writeAuditLog({
      actorUid: String(userId),
      actorEmail: username ? `@${username}` : String(userId),
      action: 'unapprove_member',
      targetType: 'user',
      targetId: targetUserId,
      status: 'success',
      details: { chatId, targetUserId, adminName },
    }).catch(() => {});

    return { handled: true, failed: false, reason: 'unapprove_success', command };
  }

  return { handled: false, failed: true, reason: 'unknown_approval_command', command };
}

export async function enforceGroupApprovalModeration(params: {
  groupId: number;
  telegramChatId: string;
  message: any;
}): Promise<boolean> {
  const { groupId, telegramChatId, message } = params;
  if (!message || !message.from || message.from.is_bot) return true;

  const senderId = String(message.from.id);
  const isSenderAdmin =
    message.from.id === Number(process.env.BOT_OWNER_ID || 0) ||
    (await isTelegramChatAdministrator(telegramChatId, message.from.id)).isAdmin;

  if (isSenderAdmin) {
    return true; // Admins and owners are exempt
  }

  const approved = await isUserApprovedInGroup(groupId, senderId);
  if (!approved) {
    console.warn(
      `[Approval System] Deleting message from unapproved user senderId=${senderId} in chatId=${telegramChatId}`
    );
    const del = await deleteTelegramMessage({
      chatId: telegramChatId,
      messageId: message.message_id,
    });
    if (!del.ok) {
      console.error(`[Approval System] Failed to delete message for unapproved user: ${del.error}`);
    }
    return false; // Message deleted
  }

  return true; // Approved
}
