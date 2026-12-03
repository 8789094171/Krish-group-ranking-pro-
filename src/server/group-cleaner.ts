import { asc, eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { groupRemovalAudits, groups } from '../db/schema.ts';
import { writeAuditLog } from '../db/users.ts';
import { isBotOwner } from './group-removal-system.ts';
import { invalidateVerifiedGroupCache } from './ranking.ts';
import {
  editTelegramMessageText,
  getTelegramChatMember,
  getVerifiedBotInfo,
  sendTelegramMessage,
} from './telegram.ts';

function escapeHtml(str: string): string {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export interface CleanedGroupItem {
  id: number;
  chat_id: string;
  title: string;
  member_count?: number;
  status?: string;
}

export interface VerifyAndCleanGroupsResult {
  active_count: number;
  removed_count: number;
  active_groups: CleanedGroupItem[];
  removed_groups: CleanedGroupItem[];
}

export async function deleteInactiveGroup(params: {
  groupId: number;
  telegramChatId: string;
  title: string;
  actorId?: string;
  actorName?: string;
  reason?: string;
}): Promise<void> {
  // CASCADE foreign keys cleanly remove dependent daily_scores, weekly_scores,
  // monthly_scores, activity_events, group_user_stats, group_settings, etc.
  await db.delete(groups).where(eq(groups.id, params.groupId));
  invalidateVerifiedGroupCache(params.telegramChatId);

  await db
    .insert(groupRemovalAudits)
    .values({
      telegramChatId: params.telegramChatId,
      groupTitle: params.title,
      action: 'removed',
      actorId: params.actorId || 'system_cleaner',
      actorName: params.actorName || 'Group Cleaner',
      notes: params.reason || 'Dead/kicked/inaccessible group removed during live Telegram verification.',
    })
    .catch(() => {});
}

export async function listSavedActiveGroups(): Promise<CleanedGroupItem[]> {
  const rows = await db
    .select({
      id: groups.id,
      telegramChatId: groups.telegramChatId,
      title: groups.title,
      memberCount: groups.memberCount,
      botStatus: groups.botStatus,
    })
    .from(groups)
    .where(eq(groups.isActive, true))
    .orderBy(asc(groups.title));

  return rows.map((r) => ({
    id: r.id,
    chat_id: r.telegramChatId,
    title: r.title || 'Unknown Group',
    member_count: r.memberCount,
    status: r.botStatus,
  }));
}

export async function verifyAndCleanGroups(options?: {
  actorId?: string;
  actorName?: string;
}): Promise<VerifyAndCleanGroupsResult> {
  const botInfo = await getVerifiedBotInfo();
  if (!botInfo?.id) {
    throw new Error('Telegram bot identity could not be verified. Check TELEGRAM_BOT_TOKEN.');
  }

  const rows = await db
    .select({
      id: groups.id,
      telegramChatId: groups.telegramChatId,
      title: groups.title,
      memberCount: groups.memberCount,
    })
    .from(groups)
    .orderBy(asc(groups.title));

  const activeGroups: CleanedGroupItem[] = [];
  const removedGroups: CleanedGroupItem[] = [];

  for (const row of rows) {
    const chatId = row.telegramChatId;
    const title = row.title || 'Unknown Group';
    let isActive = false;
    let statusStr = 'unknown';

    try {
      const check = await getTelegramChatMember(chatId, botInfo.id);
      if (check.ok) {
        statusStr = check.member.status;
        if (check.member.status !== 'left' && check.member.status !== 'kicked') {
          isActive = true;
        }
      } else {
        const err = (check.error || '').toLowerCase();
        // Handle 429 Retry-After cleanly without wrongly deleting active groups
        const retryMatch = err.match(/retry after\s+(\d+)/i);
        if (retryMatch) {
          const waitSec = Math.min(10, Math.max(1, Number(retryMatch[1])));
          await new Promise((r) => setTimeout(r, waitSec * 1000));
          activeGroups.push({
            id: row.id,
            chat_id: chatId,
            title,
            member_count: row.memberCount,
            status: 'rate_limited_kept',
          });
          continue;
        }

        const definitivelyDead =
          err.includes('chat not found') ||
          err.includes('kicked') ||
          err.includes('not a member') ||
          err.includes('forbidden') ||
          err.includes('deactivated') ||
          err.includes('upgraded to a supergroup') ||
          err.includes('peer_id_invalid') ||
          err.includes('channel_private') ||
          err.includes('user_not_participant') ||
          err.includes('have no rights');

        if (!definitivelyDead) {
          // Transient network hiccup — keep group safe rather than falsely deleting
          activeGroups.push({
            id: row.id,
            chat_id: chatId,
            title,
            member_count: row.memberCount,
            status: 'unverified_kept',
          });
          continue;
        }
        isActive = false;
        statusStr = check.error || 'inaccessible';
      }
    } catch (err) {
      console.warn(`[Group Cleaner] Could not verify ${chatId}:`, err);
      activeGroups.push({
        id: row.id,
        chat_id: chatId,
        title,
        member_count: row.memberCount,
        status: 'error_kept',
      });
      continue;
    }

    if (isActive) {
      activeGroups.push({
        id: row.id,
        chat_id: chatId,
        title,
        member_count: row.memberCount,
        status: statusStr,
      });
    } else {
      await deleteInactiveGroup({
        groupId: row.id,
        telegramChatId: chatId,
        title,
        actorId: options?.actorId,
        actorName: options?.actorName,
        reason: `Verified inactive via Telegram Bot API (${statusStr})`,
      });
      removedGroups.push({
        id: row.id,
        chat_id: chatId,
        title,
        member_count: row.memberCount,
        status: statusStr,
      });
    }

    // Respect Telegram API rate limits (250ms spacing)
    await new Promise((r) => setTimeout(r, 250));
  }

  await writeAuditLog({
    action: 'groups_verify_and_clean',
    targetType: 'groups',
    status: 'success',
    details: {
      actorId: options?.actorId || 'system',
      activeCount: activeGroups.length,
      removedCount: removedGroups.length,
      removedChatIds: removedGroups.map((g) => g.chat_id),
    },
  }).catch(() => {});

  return {
    active_count: activeGroups.length,
    removed_count: removedGroups.length,
    active_groups: activeGroups,
    removed_groups: removedGroups,
  };
}

export async function handleCleanCommand(params: {
  chat: { id: number; type: string };
  from?: { id: number; first_name?: string; username?: string };
  messageId: number;
}): Promise<{ handled: boolean; reason: string; replyMessageId?: number }> {
  const userId = params.from?.id || 0;
  const userName = params.from?.first_name || 'Owner';
  const authorized = await isBotOwner(userId, params.from?.username);

  if (!authorized) {
    const denied = await sendTelegramMessage({
      chatId: params.chat.id,
      parseMode: 'HTML',
      replyToMessageId:
        params.chat.type === 'group' || params.chat.type === 'supergroup'
          ? params.messageId
          : undefined,
      text: '🚫 <b>Access Denied</b>\n<code>/clean</code> is restricted exclusively to the Bot Owner / Platform Administrator.',
    });
    return {
      handled: true,
      reason: 'clean_owner_denied',
      replyMessageId: denied.ok ? denied.messageId : undefined,
    };
  }

  const statusMsg = await sendTelegramMessage({
    chatId: params.chat.id,
    parseMode: 'HTML',
    replyToMessageId:
      params.chat.type === 'group' || params.chat.type === 'supergroup'
        ? params.messageId
        : undefined,
    text: '🧹 <b>Verifying saved group chat IDs &amp; cleaning dead groups...</b>',
  });

  try {
    const result = await verifyAndCleanGroups({
      actorId: String(userId),
      actorName: userName,
    });

    const lines = [
      '╭━━━━━━━━━━━━━━━━━━╮',
      '👑 <b>KRISH GROUP RANKING PRO</b>',
      '╰━━━━━━━━━━━━━━━━━━╯',
      '',
      '✅ <b>Group Cleanup Complete</b>',
      '',
      `🟢 <b>Verified Active Groups:</b> <code>${result.active_count}</code>`,
      `🗑️ <b>Removed Dead Group IDs:</b> <code>${result.removed_count}</code>`,
    ];

    if (result.removed_groups.length > 0) {
      lines.push('', '<b>Removed IDs:</b>');
      for (const g of result.removed_groups.slice(0, 15)) {
        lines.push(`• <code>${escapeHtml(g.chat_id)}</code> — ${escapeHtml(g.title)}`);
      }
      if (result.removed_groups.length > 15) {
        lines.push(`<i>...and ${result.removed_groups.length - 15} more.</i>`);
      }
    }

    const finalText = lines.join('\n');
    if (statusMsg.ok && statusMsg.messageId) {
      await editTelegramMessageText({
        chatId: params.chat.id,
        messageId: statusMsg.messageId,
        text: finalText,
        parseMode: 'HTML',
      });
    } else {
      await sendTelegramMessage({
        chatId: params.chat.id,
        text: finalText,
        parseMode: 'HTML',
      });
    }

    return {
      handled: true,
      reason: `clean_completed:active=${result.active_count}:removed=${result.removed_count}`,
      replyMessageId: statusMsg.ok ? statusMsg.messageId : undefined,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Cleanup failed';
    const failText = `❌ <b>Group Cleanup Failed</b>\n${escapeHtml(errMsg)}`;
    if (statusMsg.ok && statusMsg.messageId) {
      await editTelegramMessageText({
        chatId: params.chat.id,
        messageId: statusMsg.messageId,
        text: failText,
        parseMode: 'HTML',
      });
    } else {
      await sendTelegramMessage({ chatId: params.chat.id, text: failText, parseMode: 'HTML' });
    }
    return { handled: true, reason: 'clean_failed' };
  }
}
