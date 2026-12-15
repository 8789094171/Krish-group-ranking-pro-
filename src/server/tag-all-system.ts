/**
 * KRISH GROUP RANKING PRO — Rebuilt Advanced Tag All System
 *
 * Strict Integrity Rules:
 * - Tag actual eligible Telegram members & admins individually (strictly 1 member per mention message)
 * - Zero fake members, zero fabricated counts, zero extra usernames
 * - Deduplicated per session (same member never tagged twice in one session)
 * - No artificial application-side member count cap
 * - Persistent session tracking in `tag_tasks` & `tag_task_logs`
 * - Honest `/tagcount` comparing real Telegram `getChatMemberCount` vs accessible observed members
 * - Safe FloodWait handling (`retryAfter`) and DB-synced pause/resume/stop controls
 */

import type { Express, Response } from 'express';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.ts';
import { groupMembers, groups, tagOptOuts, tagTaskLogs, tagTasks } from '../db/schema.ts';
import { requireAuth, type AuthRequest } from '../middleware/auth.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import type {
  BroadcastCommandMessage as TelegramMessage,
  TelegramCallbackQuery,
} from './broadcast-commands.ts';
import { isAuthorizedTelegramAdmin } from './broadcast.ts';
import {
  answerTelegramCallbackQuery,
  getTelegramChatAdministrators,
  getTelegramChatMemberCount,
  isTelegramChatAdministrator,
  sendTelegramMessage,
} from './telegram.ts';
import { goldHeader } from './bot-ultimate-economy.ts';

export const TAG_ALL_COMMAND_NAMES = new Set<string>([
  'tagall',
  'tagadmins',
  'admintag',
  'ownertag',
  'tagowner',
  'tagonline',
  'memtag',
  'tagpause',
  'tagresume',
  'tagstop',
  'tagstatus',
  'tagcount',
  'tagoptout',
  'tagoptin',
  'taghelp',
  'hitag',
  'entag',
  'gmtag',
  'gntag',
  'jtag',
  'all',
  'pause',
  'resume',
  'stop',
  'tagcancel',
  'cancel',
]);

export interface TagAllCommandResult {
  handled: boolean;
  failed?: boolean;
  reason?: string;
  command: string;
  replyMessageId?: number;
}

interface TagTarget {
  telegramUserId: string;
  username: string | null;
  firstName: string;
}

const activeTagLoops = new Map<string, { taskId: number }>();

const PRESETS: Record<string, string> = {
  hitag: 'Namaste! Group mein active ho jao!',
  entag: 'Hello! Check out the latest group update!',
  gmtag: 'Good Morning! Have a great day ahead!',
  gntag: 'Good Night! See you tomorrow!',
  jtag: 'Quick group ping — drop in and say hello!',
  tagadmins: 'Attention Group Administrators!',
  admintag: 'Attention Group Administrators!',
  tagowner: 'Attention Group Owner!',
  ownertag: 'Attention Group Owner!',
  tagonline: 'Calling recently active members!',
  memtag: 'Calling group members!',
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function isCallerAdminOrOwner(
  chatId: number | string,
  userId: number,
  username?: string
): Promise<boolean> {
  const auth = await isAuthorizedTelegramAdmin(String(userId), username).catch(() => ({ authorized: false }));
  if (auth.authorized) return true;
  const check = await isTelegramChatAdministrator(chatId, userId).catch(() => ({ isAdmin: false }));
  return check.isAdmin;
}

async function resolveGroupId(
  chatIdStr: string,
  ensureGroupRegistered?: (chatId: string) => Promise<{ id: number; title: string } | null>
): Promise<number | null> {
  if (ensureGroupRegistered) {
    const ensured = await ensureGroupRegistered(chatIdStr).catch(() => null);
    if (ensured) return ensured.id;
  }
  const [row] = await db
    .select({ id: groups.id })
    .from(groups)
    .where(eq(groups.telegramChatId, chatIdStr))
    .limit(1);
  return row?.id ?? null;
}

async function appendTagLog(params: {
  taskId: number;
  groupId: number;
  telegramChatId: string;
  action: string;
  actorTelegramId?: string | null;
  details: string;
}): Promise<void> {
  await db
    .insert(tagTaskLogs)
    .values({
      taskId: params.taskId,
      groupId: params.groupId,
      level: 'info',
      event: params.action,
      message: params.details.slice(0, 500),
      details: {
        actorTelegramId: params.actorTelegramId ?? null,
        telegramChatId: params.telegramChatId,
      },
    })
    .catch(() => {});
}

function buildTagControlsKeyboard(taskId: number, chatIdStr: string) {
  return {
    inline_keyboard: [
      [
        { text: '⏸️ Pause', callback_data: `tag:pause:${taskId}` },
        { text: '▶️ Resume', callback_data: `tag:resume:${taskId}` },
        { text: '⏹ Stop', callback_data: `tag:stop:${taskId}` },
      ],
      [{ text: '📊 Refresh Status', callback_data: `tag:status:${chatIdStr}` }],
    ],
  };
}

/**
 * Queries real eligible members without any artificial cap, deduplicated by telegramUserId.
 */
async function collectRealTagTargets(params: {
  chatId: number | string;
  groupId: number;
  command: string;
}): Promise<{
  targets: TagTarget[];
  telegramMemberCount: number | null;
  adminCount: number;
  observedCount: number;
  optOutCount: number;
}> {
  const [adminsRes, countRes, optOutRows] = await Promise.all([
    getTelegramChatAdministrators(params.chatId),
    getTelegramChatMemberCount(params.chatId),
    db
      .select({ telegramUserId: tagOptOuts.telegramUserId })
      .from(tagOptOuts)
      .where(eq(tagOptOuts.groupId, params.groupId)),
  ]);

  const adminsList = adminsRes.ok ? adminsRes.admins : [];
  const humanAdmins = adminsList.filter((a) => !a.user.is_bot);
  const adminIds = new Set(humanAdmins.map((a) => String(a.user.id)));
  const optedOut = new Set(optOutRows.map((o) => o.telegramUserId));
  const telegramMemberCount = countRes.ok ? countRes.count : null;

  // Query ALL observed real human members in this group (no arbitrary limit cap)
  const observedRows = await db
    .select({
      telegramUserId: groupMembers.telegramUserId,
      username: groupMembers.username,
      firstName: groupMembers.firstName,
      lastSeenAt: groupMembers.lastSeenAt,
    })
    .from(groupMembers)
    .where(and(eq(groupMembers.groupId, params.groupId), eq(groupMembers.isBot, false)))
    .orderBy(desc(groupMembers.lastSeenAt));

  const deduped = new Map<string, TagTarget>();

  if (params.command === 'tagowner' || params.command === 'ownertag') {
    for (const a of humanAdmins) {
      if (a.status !== 'creator') continue;
      const uid = String(a.user.id);
      if (!deduped.has(uid)) {
        deduped.set(uid, {
          telegramUserId: uid,
          username: a.user.username ?? null,
          firstName: a.user.first_name || 'Owner',
        });
      }
    }
  } else if (params.command === 'tagadmins' || params.command === 'admintag') {
    for (const a of humanAdmins) {
      const uid = String(a.user.id);
      if (!deduped.has(uid)) {
        deduped.set(uid, {
          telegramUserId: uid,
          username: a.user.username ?? null,
          firstName: a.user.first_name || 'Admin',
        });
      }
    }
  } else {
    if (params.command !== 'memtag') {
      for (const a of humanAdmins) {
        const uid = String(a.user.id);
        if (optedOut.has(uid)) continue;
        if (!deduped.has(uid)) {
          deduped.set(uid, {
            telegramUserId: uid,
            username: a.user.username ?? null,
            firstName: a.user.first_name || 'Admin',
          });
        }
      }
    }

    const onlineCutoff = Date.now() - 24 * 3600 * 1000;
    for (const m of observedRows) {
      if (optedOut.has(m.telegramUserId)) continue;
      if (params.command === 'memtag' && adminIds.has(m.telegramUserId)) continue;
      if (params.command === 'tagonline' && m.lastSeenAt.getTime() < onlineCutoff) continue;
      if (!deduped.has(m.telegramUserId)) {
        deduped.set(m.telegramUserId, {
          telegramUserId: m.telegramUserId,
          username: m.username,
          firstName: m.firstName || 'Member',
        });
      }
    }
  }

  return {
    targets: Array.from(deduped.values()),
    telegramMemberCount,
    adminCount: humanAdmins.length,
    observedCount: observedRows.length,
    optOutCount: optedOut.size,
  };
}

/**
 * Executes the persistent DB-driven tag worker loop (1 member per message).
 * Reads `tag_tasks.status` on every step so pause/resume/stop persist across server restarts.
 */
function launchTagWorker(params: {
  taskId: number;
  groupId: number;
  chatId: number | string;
  chatIdStr: string;
  banner: string;
  targets: TagTarget[];
  startIndex?: number;
}): void {
  if (activeTagLoops.has(params.chatIdStr)) return;
  activeTagLoops.set(params.chatIdStr, { taskId: params.taskId });

  void (async () => {
    const mentionedInSession = new Set<string>();
    let idx = params.startIndex ?? 0;
    let consecutiveFailures = 0;

    try {
      while (idx < params.targets.length) {
        const [taskState] = await db
          .select({
            status: tagTasks.status,
            taggedCount: tagTasks.taggedCount,
            failedCount: tagTasks.failedCount,
          })
          .from(tagTasks)
          .where(eq(tagTasks.id, params.taskId))
          .limit(1);

        if (!taskState || taskState.status === 'stopped' || taskState.status === 'completed') {
          break;
        }

        if (taskState.status === 'paused') {
          await sleep(1500);
          continue;
        }

        const target = params.targets[idx];
        idx += 1;

        // Guarantee zero duplicate tagging in a single session
        if (!target || mentionedInSession.has(target.telegramUserId)) {
          continue;
        }
        mentionedInSession.add(target.telegramUserId);

        const mentionHtml = `<a href="tg://user?id=${target.telegramUserId}">${escapeHtml(target.firstName)}</a>`;
        const text = `${escapeHtml(params.banner)}\n\n${mentionHtml}`;

        let sendRes = await sendTelegramMessage({
          chatId: params.chatId,
          text,
          parseMode: 'HTML',
        });

        // Respect Telegram FloodWait (HTTP 429 retry_after) without ever bypassing rate limits
        if (!sendRes.ok && sendRes.errorCode === 429 && sendRes.retryAfter) {
          const waitSeconds = Math.min(Math.max(sendRes.retryAfter, 2), 90);
          await appendTagLog({
            taskId: params.taskId,
            groupId: params.groupId,
            telegramChatId: params.chatIdStr,
            action: 'floodwait',
            details: `Telegram requested FloodWait retry_after=${waitSeconds}s at index ${idx}/${params.targets.length}`,
          });
          await sleep((waitSeconds + 1) * 1000);

          const [recheck] = await db
            .select({ status: tagTasks.status })
            .from(tagTasks)
            .where(eq(tagTasks.id, params.taskId))
            .limit(1);
          if (!recheck || recheck.status === 'stopped') break;
          if (recheck.status === 'paused') {
            idx -= 1; // retry this member on resume
            mentionedInSession.delete(target.telegramUserId);
            continue;
          }

          sendRes = await sendTelegramMessage({
            chatId: params.chatId,
            text,
            parseMode: 'HTML',
          });
        }

        if (sendRes.ok) {
          consecutiveFailures = 0;
          await db
            .update(tagTasks)
            .set({
              taggedCount: sql`${tagTasks.taggedCount} + 1`,
              cursorIndex: idx,
              updatedAt: new Date(),
            })
            .where(eq(tagTasks.id, params.taskId));
        } else {
          consecutiveFailures += 1;
          await db
            .update(tagTasks)
            .set({
              failedCount: sql`${tagTasks.failedCount} + 1`,
              cursorIndex: idx,
              lastError: sendRes.error.slice(0, 300),
              updatedAt: new Date(),
            })
            .where(eq(tagTasks.id, params.taskId));

          if (sendRes.chatInaccessible || consecutiveFailures >= 5) {
            await db
              .update(tagTasks)
              .set({
                status: 'stopped',
                lastError: sendRes.error.slice(0, 300),
                completedAt: new Date(),
                updatedAt: new Date(),
              })
              .where(eq(tagTasks.id, params.taskId));
            await appendTagLog({
              taskId: params.taskId,
              groupId: params.groupId,
              telegramChatId: params.chatIdStr,
              action: 'aborted',
              details: `Tagging stopped due to Telegram API error: ${sendRes.error}`,
            });
            break;
          }
        }

        // Safe single-mention rate-limit pacing
        await sleep(1600);
      }

      const [finalRow] = await db
        .select()
        .from(tagTasks)
        .where(eq(tagTasks.id, params.taskId))
        .limit(1);

      if (finalRow && finalRow.status === 'running') {
        await db
          .update(tagTasks)
          .set({
            status: 'completed',
            completedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(tagTasks.id, params.taskId));

        await appendTagLog({
          taskId: params.taskId,
          groupId: params.groupId,
          telegramChatId: params.chatIdStr,
          action: 'completed',
          details: `Completed ${finalRow.taggedCount}/${finalRow.totalTargets} individual mentions (${finalRow.failedCount} failed).`,
        });

        await sendTelegramMessage({
          chatId: params.chatId,
          parseMode: 'HTML',
          text:
            `${goldHeader('👑 TAG SESSION COMPLETED', `Task #${params.taskId}`)}\n\n` +
            `• Mentions Delivered: <b>${finalRow.taggedCount}/${finalRow.totalTargets}</b>\n` +
            `• Failed: <b>${finalRow.failedCount}</b>`,
        }).catch(() => {});
      }
    } finally {
      activeTagLoops.delete(params.chatIdStr);
    }
  })();
}

export async function handleTagAllCommand(params: {
  updateId: number;
  command: string;
  rawArgsText: string;
  args: string[];
  message: TelegramMessage;
  ensureGroupRegistered?: (chatId: string) => Promise<{ id: number; title: string } | null>;
}): Promise<TagAllCommandResult> {
  const { command, rawArgsText, message } = params;
  if (!TAG_ALL_COMMAND_NAMES.has(command)) {
    return { handled: false, command };
  }

  const chatId = message.chat.id;
  const chatIdStr = String(chatId);
  const isGroup = message.chat.type === 'group' || message.chat.type === 'supergroup';
  const from = message.from || { id: 0, first_name: 'Member' };
  const userIdStr = String(from.id);
  const displayName = [from.first_name, from.last_name].filter(Boolean).join(' ').trim() || 'Admin';

  const reply = async (
    text: string,
    replyMarkup?: Record<string, unknown>
  ): Promise<TagAllCommandResult> => {
    const sent = await sendTelegramMessage({
      chatId,
      text,
      parseMode: 'HTML',
      replyToMessageId: isGroup ? message.message_id : undefined,
      replyMarkup,
    });
    return {
      handled: true,
      command,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  };

  if (command === 'taghelp') {
    return reply(
      `${goldHeader('👑 ADVANCED TAG ALL SYSTEM')}\n\n` +
        `<b>Start Individual Tagging (Admins Only):</b>\n` +
        `• <code>/tagall [message]</code> — Mention eligible members (1 per message)\n` +
        `• <code>/tagadmins</code> · <code>/admintag</code> — Mention group admins\n` +
        `• <code>/ownertag</code> · <code>/tagowner</code> — Mention group owner\n` +
        `• <code>/tagonline</code> · <code>/memtag</code> — Active / non-admin members\n` +
        `• <code>/hitag</code> · <code>/entag</code> · <code>/gmtag</code> · <code>/gntag</code> · <code>/jtag</code>\n\n` +
        `<b>Session Controls:</b>\n` +
        `• <code>/tagpause</code> · <code>/tagresume</code> · <code>/tagstop</code>\n` +
        `• <code>/tagstatus</code> · <code>/tagcount</code>\n\n` +
        `<b>Privacy:</b> <code>/tagoptout</code> · <code>/tagoptin</code>`
    );
  }

  if (!isGroup) {
    return reply('Tag All commands work inside Telegram groups where KRISH GROUP RANKING PRO is added.');
  }

  const groupId = await resolveGroupId(chatIdStr, params.ensureGroupRegistered);
  if (!groupId) {
    return reply('This group is not activated yet. Send a regular message or check bot permissions.');
  }

  if (command === 'tagoptout' || command === 'tagoptin') {
    if (command === 'tagoptout') {
      await db.insert(tagOptOuts).values({ groupId, telegramUserId: userIdStr }).onConflictDoNothing();
      return reply('You have opted out of group tag mentions in this chat.');
    }
    await db
      .delete(tagOptOuts)
      .where(and(eq(tagOptOuts.groupId, groupId), eq(tagOptOuts.telegramUserId, userIdStr)));
    return reply('You have opted back in to group tag mentions.');
  }

  if (command === 'tagcount') {
    const info = await collectRealTagTargets({ chatId, groupId, command: 'tagall' });
    const telegramCount = info.telegramMemberCount;
    const limitationNote =
      telegramCount !== null && info.targets.length < telegramCount
        ? `\n\nℹ️ <i>Telegram Bot API does not expose full offline member rosters for privacy. Only admins (${info.adminCount}) and members observed interacting in this chat (${info.observedCount} tracked, ${info.optOutCount} opted out) can be tagged individually.</i>`
        : '';

    return reply(
      `${goldHeader('👥 GROUP TAG MEMBER COUNT')}\n\n` +
        `• Total Group Members (Telegram): <b>${telegramCount !== null ? telegramCount.toLocaleString() : 'Unavailable'}</b>\n` +
        `• Accessible Eligible Targets: <b>${info.targets.length.toLocaleString()}</b>\n` +
        `• Group Admins: <b>${info.adminCount}</b>\n` +
        `• Observed Active Members: <b>${info.observedCount}</b>\n` +
        `• Opted-Out Members: <b>${info.optOutCount}</b>` +
        limitationNote
    );
  }

  if (command === 'tagstatus') {
    const [latest] = await db
      .select()
      .from(tagTasks)
      .where(eq(tagTasks.telegramChatId, chatIdStr))
      .orderBy(desc(tagTasks.startedAt))
      .limit(1);
    if (!latest) {
      return reply('No tagging sessions have been run in this group yet.');
    }
    return reply(
      `${goldHeader(`📊 TAG SESSION #${latest.id}`)}\n\n` +
        `• Mode: <code>/${escapeHtml(latest.tagType)}</code>\n` +
        `• Status: <b>${latest.status.toUpperCase()}</b>\n` +
        `• Progress: <b>${latest.taggedCount}/${latest.totalTargets}</b> individually mentioned\n` +
        `• Failed: <b>${latest.failedCount}</b>`,
      latest.status === 'running' || latest.status === 'paused'
        ? buildTagControlsKeyboard(latest.id, chatIdStr)
        : undefined
    );
  }

  if (
    command === 'tagpause' ||
    command === 'pause' ||
    command === 'tagresume' ||
    command === 'resume' ||
    command === 'tagstop' ||
    command === 'stop' ||
    command === 'tagcancel' ||
    command === 'cancel'
  ) {
    if (!(await isCallerAdminOrOwner(chatId, from.id, from.username))) {
      return reply('⛔ Missing permission: only group administrators can pause, resume, or stop tagging.');
    }

    const [activeTask] = await db
      .select()
      .from(tagTasks)
      .where(
        and(
          eq(tagTasks.telegramChatId, chatIdStr),
          inArray(tagTasks.status, ['running', 'paused'])
        )
      )
      .orderBy(desc(tagTasks.startedAt))
      .limit(1);

    if (!activeTask) {
      return reply('No running or paused tagging session found in this group.');
    }

    if (command === 'tagpause' || command === 'pause') {
      await db
        .update(tagTasks)
        .set({ status: 'paused', pausedAt: new Date(), updatedAt: new Date() })
        .where(eq(tagTasks.id, activeTask.id));
      await appendTagLog({
        taskId: activeTask.id,
        groupId,
        telegramChatId: chatIdStr,
        action: 'paused',
        actorTelegramId: userIdStr,
        details: `Paused by ${displayName} at ${activeTask.taggedCount}/${activeTask.totalTargets}`,
      });
      return reply(
        `⏸️ Tagging Task #${activeTask.id} <b>PAUSED</b> (${activeTask.taggedCount}/${activeTask.totalTargets}). Use <code>/tagresume</code> to continue.`,
        buildTagControlsKeyboard(activeTask.id, chatIdStr)
      );
    }

    if (command === 'tagresume' || command === 'resume') {
      await db
        .update(tagTasks)
        .set({ status: 'running', pausedAt: null, updatedAt: new Date() })
        .where(eq(tagTasks.id, activeTask.id));
      await appendTagLog({
        taskId: activeTask.id,
        groupId,
        telegramChatId: chatIdStr,
        action: 'resumed',
        actorTelegramId: userIdStr,
        details: `Resumed by ${displayName} from cursor ${activeTask.cursorIndex}`,
      });

      // Re-attach worker if server restarted while task was paused
      const snapshot = Array.isArray(activeTask.targetSnapshot)
        ? (activeTask.targetSnapshot as TagTarget[])
        : [];
      if (!activeTagLoops.has(chatIdStr) && snapshot.length > activeTask.cursorIndex) {
        launchTagWorker({
          taskId: activeTask.id,
          groupId,
          chatId,
          chatIdStr,
          banner: activeTask.reasonMessage || 'Attention everyone!',
          targets: snapshot,
          startIndex: activeTask.cursorIndex,
        });
      }

      return reply(
        `▶️ Tagging Task #${activeTask.id} <b>RESUMED</b> (${activeTask.taggedCount}/${activeTask.totalTargets}).`,
        buildTagControlsKeyboard(activeTask.id, chatIdStr)
      );
    }

    // Stop / Cancel
    await db
      .update(tagTasks)
      .set({ status: 'stopped', completedAt: new Date(), updatedAt: new Date() })
      .where(eq(tagTasks.id, activeTask.id));
    await appendTagLog({
      taskId: activeTask.id,
      groupId,
      telegramChatId: chatIdStr,
      action: 'stopped',
      actorTelegramId: userIdStr,
      details: `Stopped by ${displayName} at ${activeTask.taggedCount}/${activeTask.totalTargets}`,
    });
    return reply(
      `⏹ Tagging Task #${activeTask.id} <b>STOPPED</b> (${activeTask.taggedCount}/${activeTask.totalTargets} mentioned).`
    );
  }

  // Start Tagging commands
  if (!(await isCallerAdminOrOwner(chatId, from.id, from.username))) {
    return reply('⛔ Missing permission: only group administrators can start tagging.');
  }

  const [existingActive] = await db
    .select()
    .from(tagTasks)
    .where(
      and(
        eq(tagTasks.telegramChatId, chatIdStr),
        inArray(tagTasks.status, ['running', 'paused'])
      )
    )
    .orderBy(desc(tagTasks.startedAt))
    .limit(1);

  if (existingActive) {
    return reply(
      `Tag Session #${existingActive.id} is currently <b>${existingActive.status.toUpperCase()}</b> (${existingActive.taggedCount}/${existingActive.totalTargets}). Use <code>/tagpause</code>, <code>/tagresume</code>, or <code>/tagstop</code>.`,
      buildTagControlsKeyboard(existingActive.id, chatIdStr)
    );
  }

  const banner = rawArgsText.trim() || PRESETS[command] || 'Attention everyone!';
  const collected = await collectRealTagTargets({ chatId, groupId, command });

  if (collected.targets.length === 0) {
    return reply(
      'No eligible observed members or admins found to mention yet. Telegram only exposes admins and members who have sent messages after the bot joined.'
    );
  }

  const [taskRow] = await db
    .insert(tagTasks)
    .values({
      groupId,
      telegramChatId: chatIdStr,
      tagType: command,
      status: 'running',
      source: 'telegram',
      startedByTelegramId: userIdStr,
      startedByName: displayName,
      reasonMessage: banner.slice(0, 300),
      totalTargets: collected.targets.length,
      batchSize: 1, // Strictly ONE member per mention message
      batchDelayMs: 1600,
      targetSnapshot: collected.targets,
    })
    .returning();

  await appendTagLog({
    taskId: taskRow.id,
    groupId,
    telegramChatId: chatIdStr,
    action: 'started',
    actorTelegramId: userIdStr,
    details: `Started /${command} for ${collected.targets.length} real targets (1 member per message)`,
  });

  const telegramCountLine =
    collected.telegramMemberCount !== null
      ? `\n• Total Chat Members: <b>${collected.telegramMemberCount.toLocaleString()}</b>`
      : '';
  const limitationLine =
    collected.telegramMemberCount !== null && collected.targets.length < collected.telegramMemberCount
      ? `\n<i>ℹ️ Telegram exposes admins + observed active members (${collected.targets.length} eligible).</i>`
      : '';

  const replyRes = await reply(
    `${goldHeader('👑 STARTING INDIVIDUAL TAGGER', `Task #${taskRow.id}`)}\n\n` +
      `• Mode: <code>/${command}</code> (1 member per mention)\n` +
      `• Eligible Targets: <b>${collected.targets.length}</b>` +
      telegramCountLine +
      limitationLine,
    buildTagControlsKeyboard(taskRow.id, chatIdStr)
  );

  launchTagWorker({
    taskId: taskRow.id,
    groupId,
    chatId,
    chatIdStr,
    banner,
    targets: collected.targets,
    startIndex: 0,
  });

  return replyRes;
}

export async function handleTagAllCallbackQuery(
  callback: TelegramCallbackQuery
): Promise<{ handled: boolean; reason: string }> {
  const data = callback.data || '';
  if (!data.startsWith('tag:')) return { handled: false, reason: 'not_tag_cb' };

  const [, action, arg] = data.split(':');
  const chatId = callback.message?.chat.id;
  if (!chatId) {
    await answerTelegramCallbackQuery(callback.id);
    return { handled: true, reason: 'tag_cb_no_chat' };
  }

  if (action === 'status') {
    const [latest] = await db
      .select()
      .from(tagTasks)
      .where(eq(tagTasks.telegramChatId, String(chatId)))
      .orderBy(desc(tagTasks.startedAt))
      .limit(1);
    if (!latest) {
      await answerTelegramCallbackQuery(callback.id, 'No tag sessions found.', true);
    } else {
      await answerTelegramCallbackQuery(
        callback.id,
        `Task #${latest.id}: ${latest.status.toUpperCase()} (${latest.taggedCount}/${latest.totalTargets})`,
        true
      );
    }
    return { handled: true, reason: 'tag_cb_status' };
  }

  const isAdmin = await isCallerAdminOrOwner(chatId, callback.from.id, callback.from.username);
  if (!isAdmin) {
    await answerTelegramCallbackQuery(callback.id, 'Only group admins can control tagging.', true);
    return { handled: true, reason: 'tag_cb_denied' };
  }

  const taskId = Number(arg);
  const [task] = await db.select().from(tagTasks).where(eq(tagTasks.id, taskId)).limit(1);
  if (!task) {
    await answerTelegramCallbackQuery(callback.id, 'Tag task not found.', true);
    return { handled: true, reason: 'tag_cb_missing' };
  }

  if (action === 'pause') {
    await db
      .update(tagTasks)
      .set({ status: 'paused', pausedAt: new Date(), updatedAt: new Date() })
      .where(eq(tagTasks.id, taskId));
    await answerTelegramCallbackQuery(callback.id, `Task #${taskId} paused.`, false);
    return { handled: true, reason: 'tag_cb_paused' };
  }

  if (action === 'resume') {
    await db
      .update(tagTasks)
      .set({ status: 'running', pausedAt: null, updatedAt: new Date() })
      .where(eq(tagTasks.id, taskId));
    const snapshot = Array.isArray(task.targetSnapshot) ? (task.targetSnapshot as TagTarget[]) : [];
    if (!activeTagLoops.has(task.telegramChatId) && snapshot.length > task.cursorIndex) {
      launchTagWorker({
        taskId: task.id,
        groupId: task.groupId,
        chatId,
        chatIdStr: task.telegramChatId,
        banner: task.reasonMessage || 'Attention everyone!',
        targets: snapshot,
        startIndex: task.cursorIndex,
      });
    }
    await answerTelegramCallbackQuery(callback.id, `Task #${taskId} resumed.`, false);
    return { handled: true, reason: 'tag_cb_resumed' };
  }

  if (action === 'stop') {
    await db
      .update(tagTasks)
      .set({ status: 'stopped', completedAt: new Date(), updatedAt: new Date() })
      .where(eq(tagTasks.id, taskId));
    await answerTelegramCallbackQuery(callback.id, `Task #${taskId} stopped.`, false);
    return { handled: true, reason: 'tag_cb_stopped' };
  }

  await answerTelegramCallbackQuery(callback.id);
  return { handled: true, reason: 'tag_cb_noop' };
}

const startTagTaskBodySchema = z.object({
  groupId: z.number().int().positive(),
  tagType: z.enum(['all', 'admins', 'owner', 'online']).default('all'),
  message: z.string().trim().max(300).optional(),
});

export function registerTagTaskRoutes(app: Express) {
  app.get('/api/tag-tasks', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
      const uid = req.profile!.uid;
      const isAdmin = req.profile!.role === 'admin';

      const accessibleGroups = await db
        .select({
          id: groups.id,
          title: groups.title,
          username: groups.username,
          telegramChatId: groups.telegramChatId,
          memberCount: groups.memberCount,
        })
        .from(groups)
        .where(
          isAdmin
            ? eq(groups.isActive, true)
            : and(eq(groups.isActive, true), eq(groups.registeredByUid, uid))
        )
        .orderBy(desc(groups.memberCount));

      const groupIds = accessibleGroups.map((g) => g.id);
      const groupTitleMap = new Map(accessibleGroups.map((g) => [g.id, g.title]));

      const rawTasks =
        isAdmin || groupIds.length > 0
          ? await db
              .select({
                id: tagTasks.id,
                groupId: tagTasks.groupId,
                telegramChatId: tagTasks.telegramChatId,
                botId: tagTasks.botId,
                tagType: tagTasks.tagType,
                status: tagTasks.status,
                source: tagTasks.source,
                startedByTelegramId: tagTasks.startedByTelegramId,
                startedByName: tagTasks.startedByName,
                reasonMessage: tagTasks.reasonMessage,
                totalTargets: tagTasks.totalTargets,
                taggedCount: tagTasks.taggedCount,
                skippedCount: tagTasks.skippedCount,
                failedCount: tagTasks.failedCount,
                cursorIndex: tagTasks.cursorIndex,
                batchSize: tagTasks.batchSize,
                batchDelayMs: tagTasks.batchDelayMs,
                lastError: tagTasks.lastError,
                startedAt: tagTasks.startedAt,
                pausedAt: tagTasks.pausedAt,
                completedAt: tagTasks.completedAt,
              })
              .from(tagTasks)
              .where(isAdmin ? undefined : inArray(tagTasks.groupId, groupIds))
              .orderBy(desc(tagTasks.startedAt))
              .limit(40)
          : [];

      const tasks = rawTasks.map((t) => ({
        ...t,
        groupTitle: groupTitleMap.get(t.groupId) ?? null,
        startedAt: t.startedAt.toISOString(),
        pausedAt: t.pausedAt ? t.pausedAt.toISOString() : null,
        completedAt: t.completedAt ? t.completedAt.toISOString() : null,
      }));

      const activeCount = tasks.filter((t) => t.status === 'running' || t.status === 'paused').length;

      res.json({
        activeCount,
        tasks,
        groups: accessibleGroups,
      });
    } catch (err) {
      console.error('[Tag Tasks API] GET /api/tag-tasks failed:', err);
      res.status(500).json({ error: 'Unable to load Member Tag tasks.' });
    }
  });

  app.post('/api/tag-tasks/start', requireAuth, async (req: AuthRequest, res: Response) => {
    const parsed = startTagTaskBodySchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid tag task request.' });
      return;
    }

    try {
      const uid = req.profile!.uid;
      const isAdmin = req.profile!.role === 'admin';
      const [group] = await db
        .select()
        .from(groups)
        .where(and(eq(groups.id, parsed.data.groupId), eq(groups.isActive, true)))
        .limit(1);

      if (!group) {
        res.status(404).json({ error: 'Active group not found.' });
        return;
      }

      if (!isAdmin && group.registeredByUid !== uid) {
        res.status(403).json({ error: 'You do not have permission to tag members in this group.' });
        return;
      }

      const [existingActive] = await db
        .select({ id: tagTasks.id, status: tagTasks.status })
        .from(tagTasks)
        .where(
          and(
            eq(tagTasks.telegramChatId, group.telegramChatId),
            inArray(tagTasks.status, ['running', 'paused'])
          )
        )
        .limit(1);

      if (existingActive) {
        res.status(409).json({
          error: `Tag task #${existingActive.id} is already ${existingActive.status} in ${group.title}.`,
        });
        return;
      }

      const commandMap: Record<typeof parsed.data.tagType, string> = {
        all: 'tagall',
        admins: 'tagadmins',
        owner: 'tagowner',
        online: 'tagonline',
      };
      const cmd = commandMap[parsed.data.tagType];
      const collected = await collectRealTagTargets({
        chatId: group.telegramChatId,
        groupId: group.id,
        command: cmd,
      });

      if (collected.targets.length === 0) {
        res.status(400).json({
          error:
            'No eligible observed members or admins found in this group yet. Telegram only exposes admins and members who have interacted since the bot joined.',
        });
        return;
      }

      const banner = parsed.data.message || PRESETS[cmd] || 'Attention everyone!';
      const actorName = req.profile!.displayName || req.profile!.email || 'Dashboard Operator';
      const actorTgId = req.profile!.telegramUserId || uid;

      const [taskRow] = await db
        .insert(tagTasks)
        .values({
          groupId: group.id,
          telegramChatId: group.telegramChatId,
          tagType: cmd,
          status: 'running',
          source: 'dashboard',
          startedByTelegramId: String(actorTgId),
          startedByName: actorName,
          reasonMessage: banner.slice(0, 300),
          totalTargets: collected.targets.length,
          batchSize: 1,
          batchDelayMs: 1600,
          targetSnapshot: collected.targets,
        })
        .returning();

      await appendTagLog({
        taskId: taskRow.id,
        groupId: group.id,
        telegramChatId: group.telegramChatId,
        action: 'started',
        actorTelegramId: String(actorTgId),
        details: `Started from web dashboard (${cmd}) for ${collected.targets.length} real targets`,
      });

      launchTagWorker({
        taskId: taskRow.id,
        groupId: group.id,
        chatId: group.telegramChatId,
        chatIdStr: group.telegramChatId,
        banner,
        targets: collected.targets,
        startIndex: 0,
      });

      res.json({
        ok: true,
        task: {
          ...taskRow,
          groupTitle: group.title,
          startedAt: taskRow.startedAt.toISOString(),
          pausedAt: taskRow.pausedAt ? taskRow.pausedAt.toISOString() : null,
          completedAt: taskRow.completedAt ? taskRow.completedAt.toISOString() : null,
        },
      });
    } catch (err) {
      console.error('[Tag Tasks API] POST /api/tag-tasks/start failed:', err);
      res.status(500).json({ error: 'Unable to start Member Tag task.' });
    }
  });

  app.post('/api/tag-tasks/:id/:action', requireAuth, async (req: AuthRequest, res: Response) => {
    const taskId = Number(req.params.id);
    const action = req.params.action;
    if (!Number.isInteger(taskId) || taskId <= 0 || !['pause', 'resume', 'stop', 'cancel'].includes(action)) {
      res.status(400).json({ error: 'Invalid tag task action.' });
      return;
    }

    try {
      const uid = req.profile!.uid;
      const isAdmin = req.profile!.role === 'admin';

      const [task] = await db.select().from(tagTasks).where(eq(tagTasks.id, taskId)).limit(1);
      if (!task) {
        res.status(404).json({ error: 'Tag task not found.' });
        return;
      }

      if (!isAdmin) {
        const [grp] = await db
          .select({ registeredByUid: groups.registeredByUid })
          .from(groups)
          .where(eq(groups.id, task.groupId))
          .limit(1);
        if (!grp || grp.registeredByUid !== uid) {
          res.status(403).json({ error: 'You do not have permission to control this tag task.' });
          return;
        }
      }

      const actorName = req.profile!.displayName || req.profile!.email || 'Dashboard Operator';
      const actorTgId = req.profile!.telegramUserId || uid;
      const now = new Date();

      if (action === 'pause') {
        await db
          .update(tagTasks)
          .set({ status: 'paused', pausedAt: now, updatedAt: now })
          .where(eq(tagTasks.id, taskId));
        await appendTagLog({
          taskId,
          groupId: task.groupId,
          telegramChatId: task.telegramChatId,
          action: 'paused',
          actorTelegramId: String(actorTgId),
          details: `Paused from dashboard by ${actorName}`,
        });
      } else if (action === 'resume') {
        await db
          .update(tagTasks)
          .set({ status: 'running', pausedAt: null, updatedAt: now })
          .where(eq(tagTasks.id, taskId));
        await appendTagLog({
          taskId,
          groupId: task.groupId,
          telegramChatId: task.telegramChatId,
          action: 'resumed',
          actorTelegramId: String(actorTgId),
          details: `Resumed from dashboard by ${actorName}`,
        });
        const snapshot = Array.isArray(task.targetSnapshot) ? (task.targetSnapshot as TagTarget[]) : [];
        if (!activeTagLoops.has(task.telegramChatId) && snapshot.length > task.cursorIndex) {
          launchTagWorker({
            taskId: task.id,
            groupId: task.groupId,
            chatId: task.telegramChatId,
            chatIdStr: task.telegramChatId,
            banner: task.reasonMessage || 'Attention everyone!',
            targets: snapshot,
            startIndex: task.cursorIndex,
          });
        }
      } else {
        await db
          .update(tagTasks)
          .set({ status: 'stopped', completedAt: now, updatedAt: now })
          .where(eq(tagTasks.id, taskId));
        await appendTagLog({
          taskId,
          groupId: task.groupId,
          telegramChatId: task.telegramChatId,
          action: 'stopped',
          actorTelegramId: String(actorTgId),
          details: `Stopped from dashboard by ${actorName}`,
        });
      }

      res.json({ ok: true, taskId, action });
    } catch (err) {
      console.error(`[Tag Tasks API] POST /api/tag-tasks/${taskId}/${action} failed:`, err);
      res.status(500).json({ error: `Unable to ${action} tag task.` });
    }
  });
}
