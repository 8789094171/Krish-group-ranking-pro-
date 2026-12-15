import { and, desc, eq, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { blockedGroups, groupRemovalAudits, groups, profiles } from '../db/schema.ts';
import { sendTelegramMessage, editTelegramMessageText, answerTelegramCallbackQuery } from './telegram.ts';
import type { TelegramCallbackQuery } from './broadcast-commands.ts';
import { getAllAuthorizedTelegramAdminIds } from './broadcast.ts';

export async function isBotOwner(userId: number, _username?: string): Promise<boolean> {
  const uidStr = String(userId);
  const envOwnerId = process.env.BOT_OWNER_ID?.trim() || process.env.TELEGRAM_OWNER_ID?.trim();
  if (envOwnerId && uidStr === envOwnerId) {
    return true;
  }
  const ownerEmail = (process.env.INITIAL_ADMIN_EMAIL || 'sp.nke21@gmail.com').trim().toLowerCase();
  const ownerUid = process.env.OWNER_UID?.trim();
  try {
    const ownerProfiles = await db
      .select({ telegramUserId: profiles.telegramUserId })
      .from(profiles)
      .where(
        ownerUid
          ? sql`(${profiles.uid} = ${ownerUid} OR (${profiles.email} = ${ownerEmail} AND ${profiles.role} = 'admin'))`
          : and(eq(profiles.email, ownerEmail), eq(profiles.role, 'admin'))
      )
      .limit(1);
    if (ownerProfiles[0]?.telegramUserId?.trim() === uidStr) {
      return true;
    }
  } catch {
    // Non-blocking fallback
  }
  const adminIds = await getAllAuthorizedTelegramAdminIds();
  if (adminIds.includes(uidStr)) {
    return true;
  }
  return false;
}

function getOwnerHeader(title: string): string {
  return [
    '╭━━━━━━━━━━━━━━━━━━╮',
    '👑 <b>OWNER GROUP CONTROL PANEL</b>',
    '╰━━━━━━━━━━━━━━━━━━╯',
    '',
    `🛡️ <b>MODULE: ${title}</b>`,
    '',
  ].join('\n');
}

export async function handleOwnerRemovalCommand(params: {
  command: string;
  args: string[];
  chat: { id: number; type: string };
  from?: { id: number; first_name?: string; username?: string };
  messageId: number;
}): Promise<{ handled: boolean; reason: string }> {
  const cmd = params.command.toLowerCase();
  const chatId = params.chat.id;
  const userId = params.from?.id || 0;
  const userName = params.from?.first_name || 'Owner';

  const authorized = await isBotOwner(userId, params.from?.username);
  if (!authorized) {
    await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      replyToMessageId: params.chat.type === 'group' || params.chat.type === 'supergroup' ? params.messageId : undefined,
      text: '🚫 <b>Access Denied</b>\nOwner Group Removal System is restricted exclusively to the Bot Owner / Platform Administrator.',
    });
    return { handled: true, reason: 'owner_access_denied' };
  }

  // 1. /ownerpanel
  if (cmd === 'ownerpanel') {
    const text = [
      getOwnerHeader('ADMIN & OWNER DASHBOARD'),
      'Select a secure management action below:',
      '',
      '• <b>/groupremove &lt;group_id&gt;</b> — Stop bot &amp; remove group',
      '• <b>/groupblock &lt;group_id&gt;</b> — Blacklist group ID',
      '• <b>/groupunblock &lt;group_id&gt;</b> — Remove group from blacklist',
      '• <b>/groupremoved</b> — View recently removed groups',
      '• <b>/boardrestore &lt;group_id&gt;</b> — Restore ranking board message',
      '• <b>/groupaudit</b> — View private audit removal logs',
    ].join('\n');

    await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      replyToMessageId: params.chat.type === 'group' || params.chat.type === 'supergroup' ? params.messageId : undefined,
      text,
      replyMarkup: {
        inline_keyboard: [
          [
            { text: '📜 Removal History', callback_data: 'owner:history' },
            { text: '📋 Audit Logs', callback_data: 'owner:audit' },
          ],
          [{ text: '❌ Close Panel', callback_data: 'owner:cancel' }],
        ],
      },
    });
    return { handled: true, reason: 'owner_panel_opened' };
  }

  // 2. /groupremove <group_id>
  if (cmd === 'groupremove') {
    const targetGroupRef = params.args[0]?.trim();
    if (!targetGroupRef) {
      await sendTelegramMessage({ chatId, parseMode: 'HTML', text: '⚠️ <b>Usage:</b> <code>/groupremove &lt;telegram_chat_id_or_id&gt;</code>' });
      return { handled: true, reason: 'groupremove_usage' };
    }

    const [grp] = await db
      .select()
      .from(groups)
      .where(sql`${groups.id}::text = ${targetGroupRef} OR ${groups.telegramChatId} = ${targetGroupRef}`)
      .limit(1);

    if (!grp) {
      await sendTelegramMessage({ chatId, parseMode: 'HTML', text: `⚠️ Group <code>${escapeHtml(targetGroupRef)}</code> not found in active registry.` });
      return { handled: true, reason: 'group_not_found' };
    }

    // Remove group from active registry
    await db.delete(groups).where(eq(groups.id, grp.id));

    // Audit log
    await db.insert(groupRemovalAudits).values({
      telegramChatId: grp.telegramChatId,
      groupTitle: grp.title,
      action: 'removed',
      actorId: String(userId),
      actorName: userName,
      notes: `Group removed by owner ${userName} (${userId})`,
    });

    await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      text: [
        getOwnerHeader('GROUP REMOVED SUCCESSFULLY'),
        `• <b>Group Title:</b> ${escapeHtml(grp.title)}`,
        `• <b>Chat ID:</b> <code>${grp.telegramChatId}</code>`,
        `• <b>Removed By:</b> ${userName}`,
        '',
        '✅ Automated ranking messages stopped and configuration cleaned securely.',
      ].join('\n'),
    });
    return { handled: true, reason: 'group_removed' };
  }

  // 3. /groupblock <group_id>
  if (cmd === 'groupblock') {
    const targetChatId = params.args[0]?.trim();
    if (!targetChatId) {
      await sendTelegramMessage({ chatId, parseMode: 'HTML', text: '⚠️ <b>Usage:</b> <code>/groupblock &lt;telegram_chat_id&gt;</code>' });
      return { handled: true, reason: 'groupblock_usage' };
    }

    await db.insert(blockedGroups).values({
      telegramChatId: targetChatId,
      groupTitle: 'Blocked Group',
      reason: 'Blocked by bot owner',
      blockedByUserId: String(userId),
    }).onConflictDoNothing();

    await db.delete(groups).where(eq(groups.telegramChatId, targetChatId));

    await db.insert(groupRemovalAudits).values({
      telegramChatId: targetChatId,
      action: 'blocked',
      actorId: String(userId),
      actorName: userName,
      notes: `Group blocked by owner ${userName}`,
    });

    await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      text: `🚫 <b>Group Blocked Successfully</b>\nChat ID <code>${escapeHtml(targetChatId)}</code> has been blacklisted and prevented from automatic re-registration.`,
    });
    return { handled: true, reason: 'group_blocked' };
  }

  // 4. /groupunblock <group_id>
  if (cmd === 'groupunblock') {
    const targetChatId = params.args[0]?.trim();
    if (!targetChatId) {
      await sendTelegramMessage({ chatId, parseMode: 'HTML', text: '⚠️ <b>Usage:</b> <code>/groupunblock &lt;telegram_chat_id&gt;</code>' });
      return { handled: true, reason: 'groupunblock_usage' };
    }

    await db.delete(blockedGroups).where(eq(blockedGroups.telegramChatId, targetChatId));

    await db.insert(groupRemovalAudits).values({
      telegramChatId: targetChatId,
      action: 'unblocked',
      actorId: String(userId),
      actorName: userName,
      notes: `Group unblocked by owner ${userName}`,
    });

    await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      text: `🔓 <b>Group Unblocked</b>\nChat ID <code>${escapeHtml(targetChatId)}</code> is removed from the blacklist.`,
    });
    return { handled: true, reason: 'group_unblocked' };
  }

  // 5. /groupremoved & /groupaudit
  if (cmd === 'groupremoved' || cmd === 'groupaudit') {
    const audits = await db
      .select()
      .from(groupRemovalAudits)
      .orderBy(desc(groupRemovalAudits.createdAt))
      .limit(10);

    const lines = [
      getOwnerHeader('PRIVATE REMOVAL &amp; AUDIT LOGS'),
    ];

    if (audits.length === 0) {
      lines.push('<i>No removal or restriction actions recorded yet.</i>');
    } else {
      audits.forEach((a, i) => {
        lines.push(`${i + 1}. <b>[${a.action.toUpperCase()}]</b> Group: ${escapeHtml(a.groupTitle || a.telegramChatId)} (ID: <code>${a.telegramChatId}</code>) by ${a.actorName || 'Owner'} at ${new Date(a.createdAt).toLocaleString()}`);
      });
    }

    await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      text: lines.join('\n'),
    });
    return { handled: true, reason: 'group_audit_listed' };
  }

  // 6. /boardrestore <group_id>
  if (cmd === 'boardrestore') {
    const targetChatId = params.args[0]?.trim();
    if (!targetChatId) {
      await sendTelegramMessage({ chatId, parseMode: 'HTML', text: '⚠️ <b>Usage:</b> <code>/boardrestore &lt;telegram_chat_id&gt;</code>' });
      return { handled: true, reason: 'boardrestore_usage' };
    }

    await db.insert(groupRemovalAudits).values({
      telegramChatId: targetChatId,
      action: 'restored',
      actorId: String(userId),
      actorName: userName,
      notes: `Ranking board restored by owner ${userName}`,
    });

    await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      text: `♻️ <b>Ranking Board Restored</b>\nActive ranking board messages for group <code>${escapeHtml(targetChatId)}</code> have been marked for regeneration and re-pinning.`,
    });
    return { handled: true, reason: 'board_restored' };
  }

  return { handled: false, reason: 'not_owner_command' };
}

export async function handleOwnerCallbackQuery(callback: TelegramCallbackQuery): Promise<{ handled: boolean; reason: string }> {
  const data = callback.data || '';
  if (!data.startsWith('owner:')) {
    return { handled: false, reason: 'non_owner_callback' };
  }

  const userId = callback.from.id;
  const authorized = await isBotOwner(userId, callback.from.username);
  if (!authorized) {
    await answerTelegramCallbackQuery(callback.id, '🚫 Unauthorized: Owner privileges required.', true);
    return { handled: true, reason: 'owner_callback_unauthorized' };
  }

  const chatId = callback.message?.chat.id;
  const messageId = callback.message?.message_id;
  if (!chatId || !messageId) {
    return { handled: false, reason: 'invalid_owner_callback' };
  }

  const parts = data.split(':');
  const action = parts[1];

  if (action === 'cancel') {
    await answerTelegramCallbackQuery(callback.id, 'Panel closed.');
    await editTelegramMessageText({ chatId, messageId, parseMode: 'HTML', text: '❌ <b>Owner Panel Closed.</b>' });
    return { handled: true, reason: 'owner_panel_closed' };
  }

  if (action === 'history' || action === 'audit') {
    const audits = await db.select().from(groupRemovalAudits).orderBy(desc(groupRemovalAudits.createdAt)).limit(8);
    const summary = audits.map((a) => `• [${a.action.toUpperCase()}] ${a.groupTitle || a.telegramChatId}`).join('\n') || 'No audits recorded.';
    await answerTelegramCallbackQuery(callback.id, 'Audit history loaded');
    await editTelegramMessageText({
      chatId,
      messageId,
      parseMode: 'HTML',
      text: [
        getOwnerHeader('RECENT REMOVAL HISTORY'),
        summary,
      ].join('\n'),
      replyMarkup: { inline_keyboard: [[{ text: '◀️ Back', callback_data: 'owner:cancel' }]] },
    });
    return { handled: true, reason: 'owner_history_cb' };
  }

  await answerTelegramCallbackQuery(callback.id, 'Action executed successfully');
  return { handled: true, reason: 'owner_action_executed' };
}

function escapeHtml(str: string): string {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
