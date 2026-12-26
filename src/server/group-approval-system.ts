import { and, desc, eq, ilike, sql } from 'drizzle-orm';
import { createPool, db } from '../db/index.ts';
import {
  botOwners,
  groupApprovals,
  groupMembers,
  groups,
  groupUserStats,
  profiles,
  tgUserProfiles,
} from '../db/schema.ts';
import { getActiveBotContext } from './bot-context.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import type {
  BroadcastCommandMessage as TelegramMessage,
  TelegramCallbackQuery,
} from './broadcast-commands.ts';
import {
  answerTelegramCallbackQuery,
  approveChatJoinRequest,
  editTelegramMessageText,
  isTelegramChatAdministrator,
  sendTelegramMessage,
} from './telegram.ts';

export const APPROVAL_COMMAND_NAMES = new Set<string>([
  'approve',
  'unapprove',
  'disapprove',
  'approved',
  'unapproveall',
  'approval',
]);

let approvalTableEnsured = false;

async function ensureGroupApprovalsTable(): Promise<void> {
  if (approvalTableEnsured) return;
  try {
    const pool = createPool();
    try {
      await pool.query('SELECT 1 FROM group_approvals LIMIT 1');
      approvalTableEnsured = true;
      return;
    } catch {
      // Fall through only if table does not exist yet
    }
    await pool.query(`
      CREATE TABLE IF NOT EXISTS group_approvals (
        id SERIAL PRIMARY KEY,
        group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
        telegram_chat_id TEXT NOT NULL,
        telegram_user_id TEXT NOT NULL,
        username TEXT,
        first_name TEXT NOT NULL DEFAULT 'Member',
        is_approved BOOLEAN NOT NULL DEFAULT FALSE,
        approved_by_user_id TEXT,
        approved_by_username TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_group_approvals_group_user ON group_approvals (group_id, telegram_user_id);
      CREATE INDEX IF NOT EXISTS idx_group_approvals_group_status ON group_approvals (group_id, is_approved);
      CREATE INDEX IF NOT EXISTS idx_group_approvals_chat_user ON group_approvals (telegram_chat_id, telegram_user_id);
    `);
    approvalTableEnsured = true;
  } catch (err) {
    console.warn('[GroupApproval] Table ensure warning:', err instanceof Error ? err.message : err);
  }
}

export async function isUserApprovedInGroup(
  chatId: string | number,
  telegramUserId: string | number
): Promise<boolean> {
  try {
    await ensureGroupApprovalsTable();
    const [row] = await db
      .select({ isApproved: groupApprovals.isApproved })
      .from(groupApprovals)
      .where(
        and(
          eq(groupApprovals.telegramChatId, String(chatId)),
          eq(groupApprovals.telegramUserId, String(telegramUserId)),
          eq(groupApprovals.isApproved, true)
        )
      )
      .limit(1);
    return Boolean(row?.isApproved);
  } catch {
    return false;
  }
}

/**
 * Normal members are allowed to chat without approval gates; approved members
 * receive trusted bypass privileges for anti-link, locks, and automated flood filters.
 */
export async function enforceGroupApprovalModeration(): Promise<boolean> {
  return true;
}

interface ResolvedTarget {
  userId: string;
  username: string | null;
  firstName: string;
}

async function resolveApprovalTarget(
  message: TelegramMessage,
  groupId: number,
  args: string[]
): Promise<ResolvedTarget | null> {
  if (message.reply_to_message?.from && !message.reply_to_message.from.is_bot) {
    const u = message.reply_to_message.from;
    return {
      userId: String(u.id),
      username: u.username || null,
      firstName: [u.first_name, u.last_name].filter(Boolean).join(' ').trim() || u.username || `User ${u.id}`,
    };
  }

  const token = (args[0] || '').trim();
  if (!token) return null;

  if (/^\d{4,20}$/.test(token)) {
    const [stat] = await db
      .select({
        userId: groupUserStats.telegramUserId,
        username: groupUserStats.username,
        firstName: groupUserStats.firstName,
      })
      .from(groupUserStats)
      .where(and(eq(groupUserStats.groupId, groupId), eq(groupUserStats.telegramUserId, token)))
      .limit(1);
    if (stat) {
      return { userId: stat.userId, username: stat.username, firstName: stat.firstName || `User ${token}` };
    }
    const [prof] = await db
      .select({
        userId: tgUserProfiles.telegramUserId,
        username: tgUserProfiles.username,
        firstName: tgUserProfiles.firstName,
      })
      .from(tgUserProfiles)
      .where(eq(tgUserProfiles.telegramUserId, token))
      .limit(1);
    if (prof) {
      return { userId: prof.userId, username: prof.username, firstName: prof.firstName || `User ${token}` };
    }
    return { userId: token, username: null, firstName: `User ${token}` };
  }

  const cleanUsername = token.replace(/^@/, '').trim();
  if (!cleanUsername) return null;

  const [fromStats] = await db
    .select({
      userId: groupUserStats.telegramUserId,
      username: groupUserStats.username,
      firstName: groupUserStats.firstName,
    })
    .from(groupUserStats)
    .where(and(eq(groupUserStats.groupId, groupId), ilike(groupUserStats.username, cleanUsername)))
    .limit(1);
  if (fromStats) {
    return {
      userId: fromStats.userId,
      username: fromStats.username,
      firstName: fromStats.firstName || `@${cleanUsername}`,
    };
  }

  const [fromMembers] = await db
    .select({
      userId: groupMembers.telegramUserId,
      username: groupMembers.username,
      firstName: groupMembers.firstName,
    })
    .from(groupMembers)
    .where(and(eq(groupMembers.groupId, groupId), ilike(groupMembers.username, cleanUsername)))
    .limit(1);
  if (fromMembers) {
    return {
      userId: fromMembers.userId,
      username: fromMembers.username,
      firstName: fromMembers.firstName || `@${cleanUsername}`,
    };
  }

  const [fromApprovals] = await db
    .select({
      userId: groupApprovals.telegramUserId,
      username: groupApprovals.username,
      firstName: groupApprovals.firstName,
    })
    .from(groupApprovals)
    .where(and(eq(groupApprovals.groupId, groupId), ilike(groupApprovals.username, cleanUsername)))
    .limit(1);
  if (fromApprovals) {
    return {
      userId: fromApprovals.userId,
      username: fromApprovals.username,
      firstName: fromApprovals.firstName || `@${cleanUsername}`,
    };
  }

  const [fromProfiles] = await db
    .select({
      userId: tgUserProfiles.telegramUserId,
      username: tgUserProfiles.username,
      firstName: tgUserProfiles.firstName,
    })
    .from(tgUserProfiles)
    .where(ilike(tgUserProfiles.username, cleanUsername))
    .limit(1);
  if (fromProfiles) {
    return {
      userId: fromProfiles.userId,
      username: fromProfiles.username,
      firstName: fromProfiles.firstName || `@${cleanUsername}`,
    };
  }

  return null;
}

async function isStrictBotOwner(userId: number): Promise<boolean> {
  const uidStr = String(userId).trim();
  if (!uidStr) return false;

  // 1. Explicit environment bot owner IDs
  const envOwnerIds = [
    process.env.BOT_OWNER_ID?.trim(),
    process.env.TELEGRAM_OWNER_ID?.trim(),
  ].filter((v): v is string => Boolean(v));
  if (envOwnerIds.includes(uidStr)) {
    return true;
  }

  // 2. Active bot execution context owner (main or clone bot)
  const activeCtx = getActiveBotContext();
  if (activeCtx?.ownerTelegramId && activeCtx.ownerTelegramId.trim() === uidStr) {
    return true;
  }

  // 3. Verified owner record in PostgreSQL bot_owners table (role = 'owner' only)
  try {
    const ownerConditions = [
      eq(botOwners.telegramUserId, uidStr),
      eq(botOwners.role, 'owner'),
    ];
    if (activeCtx?.isClone && activeCtx.botId) {
      ownerConditions.push(eq(botOwners.botId, activeCtx.botId));
    }
    const [ownerRow] = await db
      .select({ id: botOwners.id })
      .from(botOwners)
      .where(and(...ownerConditions))
      .limit(1);
    if (ownerRow) return true;
  } catch {
    // Non-fatal fallback
  }

  // 4. Primary platform owner profile (OWNER_UID or INITIAL_ADMIN_EMAIL with role = 'admin')
  try {
    const ownerUid = process.env.OWNER_UID?.trim();
    const ownerEmail = (process.env.INITIAL_ADMIN_EMAIL || 'sp.nke21@gmail.com').trim().toLowerCase();
    const rows = await db
      .select({ uid: profiles.uid, email: profiles.email })
      .from(profiles)
      .where(and(eq(profiles.telegramUserId, uidStr), eq(profiles.role, 'admin')))
      .limit(5);
    if (
      rows.some(
        (r) =>
          (ownerUid && r.uid === ownerUid) ||
          (r.email && r.email.trim().toLowerCase() === ownerEmail)
      )
    ) {
      return true;
    }
  } catch {
    // Non-fatal fallback
  }

  return false;
}

/**
 * Strictly restricts the Member Approval System to:
 * 1. Bot Owner
 * 2. Group Owner (stored group.ownerTelegramId or Telegram 'creator')
 * 3. Group Admin (Telegram 'administrator' in this specific group)
 */
async function canManageApprovals(
  chatId: number,
  userId: number,
  groupOwnerTelegramId?: string | null
): Promise<boolean> {
  const uidStr = String(userId).trim();
  if (!uidStr) return false;

  if (await isStrictBotOwner(userId).catch(() => false)) {
    return true;
  }

  if (groupOwnerTelegramId && groupOwnerTelegramId.trim() === uidStr) {
    return true;
  }

  const tg = await isTelegramChatAdministrator(chatId, userId).catch(() => ({ isAdmin: false }));
  return Boolean(tg.isAdmin);
}

function formatUserLabel(target: { firstName: string; username?: string | null; userId: string }): string {
  const safeName = escapeHtml(target.firstName || 'Member');
  const handle = target.username ? ` (@${escapeHtml(target.username.replace(/^@/, ''))})` : '';
  return `<a href="tg://user?id=${encodeURIComponent(target.userId)}">${safeName}</a>${handle}`;
}

export async function handleApprovalCommand(params: {
  updateId: number;
  command: string;
  rawArgsText: string;
  args: string[];
  message: TelegramMessage;
  ensureGroupRegistered: (chat: TelegramMessage['chat']) => Promise<typeof groups.$inferSelect | null>;
}): Promise<{ handled: boolean; failed: boolean; reason: string; command: string; replyMessageId?: number }> {
  const { command, args, message } = params;
  const chatId = message.chat.id;
  const from = message.from;

  if (message.chat.type !== 'group' && message.chat.type !== 'supergroup') {
    const res = await sendTelegramMessage({
      chatId,
      replyToMessageId: message.message_id,
      parseMode: 'HTML',
      text:
        `🛡️ <b>KRISH GROUP APPROVAL SYSTEM</b>\n\n` +
        `This command can only be used inside a Telegram group or supergroup.\n\n` +
        `<b>Commands:</b>\n` +
        `• <code>/approve</code> (reply, @username, or user ID)\n` +
        `• <code>/unapprove</code> (reply, @username, or user ID)\n` +
        `• <code>/approved</code> — List approved members\n` +
        `• <code>/approval</code> — Check a member's approval status\n` +
        `• <code>/unapproveall</code> — Revoke all approvals in the group\n\n` +
        `<i>Available only to group admins, the group owner, and the bot owner.</i>`,
    });
    return { handled: true, failed: !res.ok, reason: 'approval_group_only', command, replyMessageId: res.ok ? res.messageId : undefined };
  }

  await ensureGroupApprovalsTable();
  const group = await params.ensureGroupRegistered(message.chat);
  if (!group) {
    const res = await sendTelegramMessage({
      chatId,
      replyToMessageId: message.message_id,
      parseMode: 'HTML',
      text: '⚠️ Unable to load this group record from the database. Please try again.',
    });
    return { handled: true, failed: true, reason: 'approval_group_not_found', command, replyMessageId: res.ok ? res.messageId : undefined };
  }

  const groupTitle = escapeHtml(group.title || message.chat.title || 'This Group');

  // Strict authorization gate for ALL approval commands:
  // Only group admins, the group owner, or the bot owner may use the approval system.
  if (!from || !(await canManageApprovals(chatId, from.id, group.ownerTelegramId))) {
    const res = await sendTelegramMessage({
      chatId,
      replyToMessageId: message.message_id,
      parseMode: 'HTML',
      text:
        '⛔ <b>Permission Denied</b>\n' +
        'Only group admins, the group owner, or the bot owner can use the approval system.',
    });
    return {
      handled: true,
      failed: !res.ok,
      reason: 'approval_admin_only',
      command,
      replyMessageId: res.ok ? res.messageId : undefined,
    };
  }

  // /approved — list all currently approved members, or check one user with `/approved @user` / ID / reply
  if (command === 'approved') {
    if (args.length > 0 || message.reply_to_message?.from) {
      const target = await resolveApprovalTarget(message, group.id, args);
      if (target) {
        const [row] = await db
          .select()
          .from(groupApprovals)
          .where(and(eq(groupApprovals.groupId, group.id), eq(groupApprovals.telegramUserId, target.userId)))
          .limit(1);
        const approved = Boolean(row?.isApproved);
        const label = formatUserLabel({ firstName: target.firstName, username: target.username, userId: target.userId });
        const res = await sendTelegramMessage({
          chatId,
          replyToMessageId: message.message_id,
          parseMode: 'HTML',
          text: approved
            ? `✅ <b>APPROVED</b>\n${label} (<code>${escapeHtml(target.userId)}</code>) is approved and exempt from all automated moderation.`
            : `⚪ <b>NOT APPROVED</b>\n${label} (<code>${escapeHtml(target.userId)}</code>) is not currently approved.`,
        });
        return { handled: true, failed: !res.ok, reason: 'approved_user_status', command, replyMessageId: res.ok ? res.messageId : undefined };
      }
    }
    const rows = await db
      .select()
      .from(groupApprovals)
      .where(and(eq(groupApprovals.groupId, group.id), eq(groupApprovals.isApproved, true)))
      .orderBy(desc(groupApprovals.updatedAt))
      .limit(100);

    if (rows.length === 0) {
      const res = await sendTelegramMessage({
        chatId,
        replyToMessageId: message.message_id,
        parseMode: 'HTML',
        text:
          `🛡️ <b>APPROVED MEMBERS — ${groupTitle}</b>\n\n` +
          `No members are currently approved in this group.\n` +
          `Group admins, the group owner, or the bot owner can reply to a user with <code>/approve</code> to grant trusted bypass status.`,
      });
      return { handled: true, failed: !res.ok, reason: 'approved_list_empty', command, replyMessageId: res.ok ? res.messageId : undefined };
    }

    const lines = rows.map(
      (r, i) =>
        `${i + 1}. ${formatUserLabel({
          firstName: r.firstName,
          username: r.username,
          userId: r.telegramUserId,
        })} — <code>${escapeHtml(r.telegramUserId)}</code>`
    );

    const res = await sendTelegramMessage({
      chatId,
      replyToMessageId: message.message_id,
      parseMode: 'HTML',
      text:
        `🛡️ <b>APPROVED MEMBERS — ${groupTitle}</b>\n` +
        `Total Approved: <b>${rows.length}</b>\n\n` +
        `${lines.join('\n')}\n\n` +
        `<i>Approved members are exempt from group locks, anti-link, and automated flood filters.</i>`,
    });
    return { handled: true, failed: !res.ok, reason: 'approved_list', command, replyMessageId: res.ok ? res.messageId : undefined };
  }

  // /approval — check status of target or self
  if (command === 'approval') {
    let target = await resolveApprovalTarget(message, group.id, args);
    if (!target && from) {
      target = {
        userId: String(from.id),
        username: from.username || null,
        firstName: [from.first_name, from.last_name].filter(Boolean).join(' ').trim() || from.username || `User ${from.id}`,
      };
    }
    if (!target) {
      const res = await sendTelegramMessage({
        chatId,
        replyToMessageId: message.message_id,
        parseMode: 'HTML',
        text: '⚠️ Reply to a user or provide <code>/approval @username</code> or <code>/approval user_id</code>.',
      });
      return { handled: true, failed: !res.ok, reason: 'approval_target_missing', command, replyMessageId: res.ok ? res.messageId : undefined };
    }

    const [row] = await db
      .select()
      .from(groupApprovals)
      .where(and(eq(groupApprovals.groupId, group.id), eq(groupApprovals.telegramUserId, target.userId)))
      .limit(1);

    const approved = Boolean(row?.isApproved);
    const byLine = row?.approvedByUsername
      ? `@${escapeHtml(row.approvedByUsername.replace(/^@/, ''))}`
      : row?.approvedByUserId
        ? `ID <code>${escapeHtml(row.approvedByUserId)}</code>`
        : 'Group Admin';

    const res = await sendTelegramMessage({
      chatId,
      replyToMessageId: message.message_id,
      parseMode: 'HTML',
      text:
        `🛡️ <b>APPROVAL STATUS — ${groupTitle}</b>\n\n` +
        `👤 Member: ${formatUserLabel(target)}\n` +
        `🆔 User ID: <code>${escapeHtml(target.userId)}</code>\n` +
        `📌 Status: ${approved ? '✅ <b>APPROVED</b>' : '⚪ <b>Not Approved</b>'}\n` +
        (approved && row
          ? `👮 Approved By: ${byLine}\n🕒 Updated: ${new Date(row.updatedAt).toUTCString()}`
          : `<i>Use /approve (group admin, group owner, or bot owner only) to grant trusted bypass privileges.</i>`),
    });
    return { handled: true, failed: !res.ok, reason: 'approval_status', command, replyMessageId: res.ok ? res.messageId : undefined };
  }

  // /unapproveall — revoke all approved members in group
  if (command === 'unapproveall') {
    const [countRow] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(groupApprovals)
      .where(and(eq(groupApprovals.groupId, group.id), eq(groupApprovals.isApproved, true)));
    const activeCount = Number(countRow?.count ?? 0);

    if (activeCount === 0) {
      const res = await sendTelegramMessage({
        chatId,
        replyToMessageId: message.message_id,
        parseMode: 'HTML',
        text: `ℹ️ There are no approved members to remove in <b>${groupTitle}</b>.`,
      });
      return { handled: true, failed: !res.ok, reason: 'unapproveall_empty', command, replyMessageId: res.ok ? res.messageId : undefined };
    }

    const forceConfirm = args.some((a) => /^(confirm|--force|-y|yes)$/i.test(a));
    if (forceConfirm) {
      await db
        .update(groupApprovals)
        .set({ isApproved: false, updatedAt: new Date() })
        .where(and(eq(groupApprovals.groupId, group.id), eq(groupApprovals.isApproved, true)));

      const res = await sendTelegramMessage({
        chatId,
        replyToMessageId: message.message_id,
        parseMode: 'HTML',
        text:
          `✅ <b>ALL APPROVALS REVOKED</b>\n\n` +
          `Group: <b>${groupTitle}</b>\n` +
          `Members Unapproved: <b>${activeCount}</b>`,
      });
      return { handled: true, failed: !res.ok, reason: 'unapproveall_done', command, replyMessageId: res.ok ? res.messageId : undefined };
    }

    const res = await sendTelegramMessage({
      chatId,
      replyToMessageId: message.message_id,
      parseMode: 'HTML',
      text:
        `⚠️ <b>CONFIRM UNAPPROVE ALL</b>\n\n` +
        `This will revoke approval status for <b>${activeCount}</b> member(s) in <b>${groupTitle}</b>.\n` +
        `Tap Confirm below or run <code>/unapproveall confirm</code>.`,
      replyMarkup: {
        inline_keyboard: [
          [
            { text: `✅ Confirm Revoke (${activeCount})`, callback_data: `appr:unapproveall:${group.id}` },
            { text: '❌ Cancel', callback_data: `appr:cancel:${group.id}` },
          ],
        ],
      },
    });
    return { handled: true, failed: !res.ok, reason: 'unapproveall_prompt', command, replyMessageId: res.ok ? res.messageId : undefined };
  }

  // /approve, /unapprove, or /disapprove
  const target = await resolveApprovalTarget(message, group.id, args);
  if (!target) {
    const usageCmd = command === 'approve' ? '/approve' : command === 'disapprove' ? '/disapprove' : '/unapprove';
    const res = await sendTelegramMessage({
      chatId,
      replyToMessageId: message.message_id,
      parseMode: 'HTML',
      text:
        `⚠️ <b>Member Not Found</b>\n\n` +
        `Reply to the member's message or specify a valid username/ID:\n` +
        `• <code>${usageCmd}</code> (reply to message)\n` +
        `• <code>${usageCmd} @username</code>\n` +
        `• <code>${usageCmd} 123456789</code>`,
    });
    return { handled: true, failed: !res.ok, reason: `${command}_target_not_found`, command, replyMessageId: res.ok ? res.messageId : undefined };
  }

  const now = new Date();
  if (command === 'approve') {
    await db
      .insert(groupApprovals)
      .values({
        groupId: group.id,
        telegramChatId: String(chatId),
        telegramUserId: target.userId,
        username: target.username,
        firstName: target.firstName,
        isApproved: true,
        approvedByUserId: String(from.id),
        approvedByUsername: from.username || from.first_name || null,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [groupApprovals.groupId, groupApprovals.telegramUserId],
        set: {
          username: target.username ?? sql`${groupApprovals.username}`,
          firstName: target.firstName,
          isApproved: true,
          approvedByUserId: String(from.id),
          approvedByUsername: from.username || from.first_name || null,
          updatedAt: now,
        },
      });

    // If user also has a pending join request, silently approve it without failing if none exists
    const numericId = Number(target.userId);
    let joinReqApproved = false;
    if (Number.isSafeInteger(numericId) && numericId > 0) {
      const jr = await approveChatJoinRequest({ chatId, userId: numericId }).catch(() => ({ ok: false }));
      joinReqApproved = Boolean(jr.ok);
    }

    const res = await sendTelegramMessage({
      chatId,
      replyToMessageId: message.message_id,
      parseMode: 'HTML',
      text:
        `✅ <b>MEMBER APPROVED</b>\n\n` +
        `👤 Member: ${formatUserLabel(target)}\n` +
        `🆔 User ID: <code>${escapeHtml(target.userId)}</code>\n` +
        `🏠 Group: <b>${groupTitle}</b>\n` +
        `🛡️ Privileges: Exempt from anti-link, locks, and automated flood filters.` +
        (joinReqApproved ? `\n🚪 Pending Telegram join request also approved.` : ''),
      replyMarkup: {
        inline_keyboard: [
          [{ text: '❌ Unapprove Member', callback_data: `appr:unapprove:${group.id}:${target.userId}` }],
        ],
      },
    });
    return { handled: true, failed: !res.ok, reason: 'member_approved', command, replyMessageId: res.ok ? res.messageId : undefined };
  }

  // /unapprove
  const existing = await db
    .select()
    .from(groupApprovals)
    .where(and(eq(groupApprovals.groupId, group.id), eq(groupApprovals.telegramUserId, target.userId)))
    .limit(1);

  if (existing.length > 0) {
    await db
      .update(groupApprovals)
      .set({ isApproved: false, updatedAt: now })
      .where(and(eq(groupApprovals.groupId, group.id), eq(groupApprovals.telegramUserId, target.userId)));
  }

  const wasApproved = Boolean(existing[0]?.isApproved);
  const res = await sendTelegramMessage({
    chatId,
    replyToMessageId: message.message_id,
    parseMode: 'HTML',
    text: wasApproved
      ? `🚫 <b>MEMBER UNAPPROVED</b>\n\n` +
        `👤 Member: ${formatUserLabel(target)}\n` +
        `🆔 User ID: <code>${escapeHtml(target.userId)}</code>\n` +
        `🏠 Group: <b>${groupTitle}</b>\n` +
        `🛡️ Standard group moderation rules now apply to this member.`
      : `ℹ️ ${formatUserLabel(target)} was not currently approved in <b>${groupTitle}</b>.`,
    replyMarkup: {
      inline_keyboard: [
        [{ text: '✅ Re-Approve Member', callback_data: `appr:approve:${group.id}:${target.userId}` }],
      ],
    },
  });
  return { handled: true, failed: !res.ok, reason: 'member_unapproved', command, replyMessageId: res.ok ? res.messageId : undefined };
}

export async function handleApprovalCallbackQuery(
  callback: TelegramCallbackQuery
): Promise<{ handled: boolean; failed?: boolean; reason: string }> {
  const data = callback.data || '';
  if (!data.startsWith('appr:')) {
    return { handled: false, reason: 'not_approval_callback' };
  }

  const chatId = callback.message?.chat.id;
  const messageId = callback.message?.message_id;
  if (!chatId || !messageId) {
    await answerTelegramCallbackQuery(callback.id, 'Approval panel expired.', true);
    return { handled: true, reason: 'appr_missing_message' };
  }

  const [group] = await db
    .select({ id: groups.id, ownerTelegramId: groups.ownerTelegramId })
    .from(groups)
    .where(eq(groups.telegramChatId, String(chatId)))
    .limit(1);

  const authorized = await canManageApprovals(chatId, callback.from.id, group?.ownerTelegramId);
  if (!authorized) {
    await answerTelegramCallbackQuery(
      callback.id,
      'Only group admins, the group owner, or the bot owner can manage approvals.',
      true
    );
    return { handled: true, reason: 'appr_admin_only' };
  }

  await ensureGroupApprovalsTable();
  const parts = data.split(':');
  const action = parts[1];
  const groupId = Number(parts[2]);
  const targetUserId = parts[3];

  if (!group || !Number.isInteger(groupId) || group.id !== groupId) {
    await answerTelegramCallbackQuery(callback.id, 'Invalid group for this approval panel.', true);
    return { handled: true, reason: 'appr_group_mismatch' };
  }

  if (action === 'cancel') {
    await editTelegramMessageText({
      chatId,
      messageId,
      parseMode: 'HTML',
      text: 'ℹ️ Action cancelled. No approvals were changed.',
    });
    await answerTelegramCallbackQuery(callback.id, 'Cancelled.', false);
    return { handled: true, reason: 'appr_cancelled' };
  }

  if (action === 'unapproveall') {
    const [countRow] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(groupApprovals)
      .where(and(eq(groupApprovals.groupId, groupId), eq(groupApprovals.isApproved, true)));
    const count = Number(countRow?.count ?? 0);

    await db
      .update(groupApprovals)
      .set({ isApproved: false, updatedAt: new Date() })
      .where(and(eq(groupApprovals.groupId, groupId), eq(groupApprovals.isApproved, true)));

    await editTelegramMessageText({
      chatId,
      messageId,
      parseMode: 'HTML',
      text: `✅ <b>ALL APPROVALS REVOKED</b>\n\nRevoked approval status for <b>${count}</b> member(s).`,
    });
    await answerTelegramCallbackQuery(callback.id, `Revoked ${count} approval(s).`, false);
    return { handled: true, reason: 'appr_unapproveall_done' };
  }

  if ((action === 'approve' || action === 'unapprove') && targetUserId) {
    const now = new Date();
    const isApproved = action === 'approve';
    await db
      .insert(groupApprovals)
      .values({
        groupId,
        telegramChatId: String(chatId),
        telegramUserId: targetUserId,
        firstName: `User ${targetUserId}`,
        isApproved,
        approvedByUserId: String(callback.from.id),
        approvedByUsername: callback.from.username || callback.from.first_name || null,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [groupApprovals.groupId, groupApprovals.telegramUserId],
        set: {
          isApproved,
          approvedByUserId: String(callback.from.id),
          approvedByUsername: callback.from.username || callback.from.first_name || null,
          updatedAt: now,
        },
      });

    await editTelegramMessageText({
      chatId,
      messageId,
      parseMode: 'HTML',
      text: isApproved
        ? `✅ <b>MEMBER APPROVED</b>\n\nUser ID <code>${escapeHtml(targetUserId)}</code> is now approved in this group.`
        : `🚫 <b>MEMBER UNAPPROVED</b>\n\nUser ID <code>${escapeHtml(targetUserId)}</code> has been unapproved in this group.`,
      replyMarkup: {
        inline_keyboard: [
          [
            isApproved
              ? { text: '❌ Unapprove Member', callback_data: `appr:unapprove:${groupId}:${targetUserId}` }
              : { text: '✅ Re-Approve Member', callback_data: `appr:approve:${groupId}:${targetUserId}` },
          ],
        ],
      },
    });
    await answerTelegramCallbackQuery(callback.id, isApproved ? 'Member approved.' : 'Member unapproved.', false);
    return { handled: true, reason: `appr_${action}` };
  }

  await answerTelegramCallbackQuery(callback.id, 'Invalid approval action.', true);
  return { handled: true, reason: 'appr_invalid' };
}
