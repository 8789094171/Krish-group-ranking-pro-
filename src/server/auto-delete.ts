/**
 * KRISH GROUP RANKING PRO — Persistent Auto-Delete Worker & Media Storage Tools
 * Handles /autodelete, /cleanup, scheduled Telegram message deletions, and media footprint audits.
 */

import fs from 'fs/promises';
import path from 'path';
import type { Express } from 'express';
import { and, desc, eq, lte, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.ts';
import {
  autoDeleteQueue,
  autoDeleteRules,
  groups,
  videoItems,
} from '../db/schema.ts';
import { requireAuth, type AuthRequest } from '../middleware/auth.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import { formatBotCard } from './bot-reply-formatter.ts';
import { isAuthorizedTelegramAdmin } from './broadcast.ts';
import type { BroadcastCommandMessage } from './broadcast-commands.ts';
import { markRetainedMessageDeleted } from './message-retention.ts';
import { deleteTelegramMessage, isTelegramChatAdministrator } from './telegram.ts';

export const AUTO_DELETE_COMMAND_NAMES = new Set<string>(['autodelete', 'cleanup']);

let autoDeleteTimer: ReturnType<typeof setInterval> | null = null;
let autoDeleteRunning = false;

async function getDirSizeBytes(dirPath: string): Promise<number> {
  try {
    const entries = await fs.readdir(dirPath, { withFileTypes: true });
    let total = 0;
    for (const ent of entries) {
      const full = path.join(dirPath, ent.name);
      if (ent.isFile()) {
        const st = await fs.stat(full).catch(() => null);
        if (st) total += st.size;
      } else if (ent.isDirectory()) {
        total += await getDirSizeBytes(full);
      }
    }
    return total;
  } catch {
    return 0;
  }
}

export async function enqueueAutoDeleteIfEnabled(params: {
  groupId: number;
  telegramChatId: string;
  telegramMessageId: number;
  kind: 'command' | 'bot_reply' | 'media';
  botId?: number | null;
}) {
  if (!params.telegramMessageId || params.telegramMessageId <= 0) return;
  try {
    const [rule] = await db
      .select()
      .from(autoDeleteRules)
      .where(eq(autoDeleteRules.groupId, params.groupId))
      .limit(1);
    if (!rule || !rule.enabled) return;
    if (params.kind === 'command' && !rule.deleteCommands) return;
    if (params.kind === 'bot_reply' && !rule.deleteBotReplies) return;
    if (params.kind === 'media' && !rule.deleteMedia) return;

    const deleteAfter = new Date(Date.now() + Math.max(10, rule.delaySeconds) * 1000);
    await db.insert(autoDeleteQueue).values({
      telegramChatId: params.telegramChatId,
      telegramMessageId: params.telegramMessageId,
      botId: params.botId ?? null,
      deleteAfter,
      status: 'pending',
    });
  } catch (err) {
    console.warn('[AutoDelete] Enqueue skipped:', err);
  }
}

export async function enqueueAutoDeleteByChatId(params: {
  telegramChatId: string | number;
  telegramMessageId?: number | null;
  kind: 'command' | 'bot_reply' | 'media';
  botId?: number | null;
}) {
  if (!params.telegramMessageId || params.telegramMessageId <= 0) return;
  try {
    const chatStr = String(params.telegramChatId);
    const [rule] = await db
      .select()
      .from(autoDeleteRules)
      .where(eq(autoDeleteRules.telegramChatId, chatStr))
      .limit(1);
    if (!rule || !rule.enabled) return;
    if (params.kind === 'command' && !rule.deleteCommands) return;
    if (params.kind === 'bot_reply' && !rule.deleteBotReplies) return;
    if (params.kind === 'media' && !rule.deleteMedia) return;

    const deleteAfter = new Date(Date.now() + Math.max(10, rule.delaySeconds) * 1000);
    await db.insert(autoDeleteQueue).values({
      telegramChatId: chatStr,
      telegramMessageId: params.telegramMessageId,
      botId: params.botId ?? null,
      deleteAfter,
      status: 'pending',
    });
  } catch {
    // Non-blocking
  }
}

export async function runAutoDeleteCleanupTick(limit = 40): Promise<{
  processed: number;
  deleted: number;
}> {
  if (autoDeleteRunning) return { processed: 0, deleted: 0 };
  autoDeleteRunning = true;
  let processed = 0;
  let deleted = 0;

  try {
    const now = new Date();
    const due = await db
      .select()
      .from(autoDeleteQueue)
      .where(and(eq(autoDeleteQueue.status, 'pending'), lte(autoDeleteQueue.deleteAfter, now)))
      .orderBy(autoDeleteQueue.deleteAfter)
      .limit(limit);

    for (const item of due) {
      processed++;
      const delRes = await deleteTelegramMessage({
        chatId: item.telegramChatId,
        messageId: item.telegramMessageId,
      }).catch(() => ({ ok: false }));
      const ok = Boolean(delRes && typeof delRes === 'object' && delRes.ok);

      await db
        .update(autoDeleteQueue)
        .set({
          status: ok ? 'deleted' : 'failed',
          error: ok ? null : 'Message missing or bot lacks delete permission.',
        })
        .where(eq(autoDeleteQueue.id, item.id));

      if (ok) {
        deleted++;
        await markRetainedMessageDeleted(item.telegramChatId, item.telegramMessageId).catch(() => {});
      }
    }
  } catch (err) {
    console.warn('[AutoDelete] Cleanup tick error:', err);
  } finally {
    autoDeleteRunning = false;
  }

  return { processed, deleted };
}

export function startAutoDeleteScheduler() {
  if (autoDeleteTimer) return;
  autoDeleteTimer = setInterval(() => {
    runAutoDeleteCleanupTick(30).catch(() => {});
  }, 15_000);
  autoDeleteTimer.unref?.();
}

export function stopAutoDeleteScheduler() {
  if (autoDeleteTimer) {
    clearInterval(autoDeleteTimer);
    autoDeleteTimer = null;
  }
}

function parseDelaySeconds(token: string | undefined): number | null {
  if (!token) return null;
  const trimmed = token.trim().toLowerCase();
  const m = trimmed.match(/^(\d{1,5})(s|m|h)?$/);
  if (!m) return null;
  const num = parseInt(m[1], 10);
  const unit = m[2] || 's';
  const secs = unit === 'h' ? num * 3600 : unit === 'm' ? num * 60 : num;
  return Math.max(10, Math.min(86400, secs));
}

export async function handleAutoDeleteBotCommand(params: {
  command: string;
  args: string[];
  message: BroadcastCommandMessage;
  ensureGroupRegistered: (chatId: string) => Promise<typeof groups.$inferSelect | null>;
}): Promise<{ replyText: string }> {
  const chat = params.message.chat;
  const isGroup = chat.type === 'group' || chat.type === 'supergroup';
  const fromId = params.message.from?.id;

  if (!isGroup) {
    return {
      replyText: formatBotCard({
        theme: 'utility',
        title: 'Group Chat Required',
        statusBadge: 'GROUP ONLY',
        lines: [
          `<code>/${params.command}</code> must be used inside a Telegram group by a Group Administrator.`,
        ],
      }),
    };
  }

  const group = await params.ensureGroupRegistered(String(chat.id));
  if (!group) {
    return {
      replyText: formatBotCard({
        theme: 'error',
        title: 'Group Verification Pending',
        lines: ['Could not verify this Telegram group right now.'],
      }),
    };
  }

  const [platAdmin, tgAdmin] = await Promise.all([
    isAuthorizedTelegramAdmin(fromId, params.message.from?.username),
    fromId ? isTelegramChatAdministrator(chat.id, fromId) : Promise.resolve({ isAdmin: false }),
  ]);

  if (!platAdmin.authorized && !tgAdmin.isAdmin) {
    return {
      replyText: formatBotCard({
        theme: 'error',
        title: 'Admin Permission Required',
        statusBadge: '403 DENIED',
        lines: ['Only Telegram Group Administrators may configure Auto-Delete or trigger cleanup.'],
      }),
    };
  }

  if (params.command === 'cleanup') {
    const dueNow = await db
      .select()
      .from(autoDeleteQueue)
      .where(
        and(
          eq(autoDeleteQueue.telegramChatId, String(chat.id)),
          eq(autoDeleteQueue.status, 'pending')
        )
      )
      .limit(50);

    let deletedCount = 0;
    for (const item of dueNow) {
      const delRes = await deleteTelegramMessage({
        chatId: chat.id,
        messageId: item.telegramMessageId,
      }).catch(() => ({ ok: false }));
      const ok = Boolean(delRes && typeof delRes === 'object' && delRes.ok);
      await db
        .update(autoDeleteQueue)
        .set({
          status: ok ? 'deleted' : 'failed',
          error: ok ? null : 'Unable to delete queued message.',
        })
        .where(eq(autoDeleteQueue.id, item.id));
      if (ok) {
        deletedCount++;
        await markRetainedMessageDeleted(String(chat.id), item.telegramMessageId).catch(() => {});
      }
    }

    return {
      replyText: formatBotCard({
        theme: 'utility',
        title: `Manual Cleanup — ${escapeHtml(group.title)}`,
        statusBadge: 'COMPLETE',
        lines: [
          `• Queued Messages Checked: <b>${dueNow.length}</b>`,
          `• Messages Deleted: <b>${deletedCount}</b>`,
          '<i>Only messages queued for auto-deletion are processed here. Use /purge N for recent history.</i>',
        ],
      }),
    };
  }

  // /autodelete
  const sub = (params.args[0] || '').toLowerCase();
  const [existing] = await db
    .select()
    .from(autoDeleteRules)
    .where(eq(autoDeleteRules.groupId, group.id))
    .limit(1);

  if (!sub || sub === 'status') {
    const [pendingRow] = await db
      .select({ cnt: sql<number>`count(*)::int` })
      .from(autoDeleteQueue)
      .where(
        and(
          eq(autoDeleteQueue.telegramChatId, String(chat.id)),
          eq(autoDeleteQueue.status, 'pending')
        )
      );

    return {
      replyText: formatBotCard({
        theme: 'utility',
        title: `Auto-Delete Status — ${escapeHtml(group.title)}`,
        statusBadge: existing?.enabled ? 'ACTIVE' : 'OFF',
        lines: [
          `• Enabled: <b>${existing?.enabled ? 'Yes' : 'No'}</b>`,
          `• Timer Delay: <b>${existing?.delaySeconds ?? 300}s</b>`,
          `• Delete Command Triggers: <b>${existing?.deleteCommands ?? true ? 'Yes' : 'No'}</b>`,
          `• Delete Bot Replies: <b>${existing?.deleteBotReplies ?? true ? 'Yes' : 'No'}</b>`,
          `• Pending Queue Items: <b>${pendingRow?.cnt ?? 0}</b>`,
          '',
          '<b>Usage:</b> <code>/autodelete on [60s|5m|1h]</code> · <code>/autodelete off</code> · <code>/cleanup</code>',
        ],
      }),
    };
  }

  if (sub === 'off' || sub === 'disable') {
    await db
      .insert(autoDeleteRules)
      .values({
        groupId: group.id,
        telegramChatId: String(chat.id),
        enabled: false,
        delaySeconds: existing?.delaySeconds ?? 300,
        deleteCommands: existing?.deleteCommands ?? true,
        deleteBotReplies: existing?.deleteBotReplies ?? true,
        deleteMedia: existing?.deleteMedia ?? false,
        updatedByTelegramId: fromId ? String(fromId) : null,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: autoDeleteRules.groupId,
        set: {
          enabled: false,
          updatedByTelegramId: fromId ? String(fromId) : null,
          updatedAt: new Date(),
        },
      });

    return {
      replyText: formatBotCard({
        theme: 'utility',
        title: 'Auto-Delete Disabled',
        statusBadge: 'OFF',
        lines: [`Auto-delete worker has been paused for <b>${escapeHtml(group.title)}</b>.`],
      }),
    };
  }

  const parsedSeconds =
    sub === 'on' || sub === 'enable'
      ? parseDelaySeconds(params.args[1]) ?? existing?.delaySeconds ?? 300
      : parseDelaySeconds(sub);

  if (parsedSeconds === null) {
    return {
      replyText: formatBotCard({
        theme: 'error',
        title: 'Invalid Auto-Delete Arguments',
        lines: [
          '<b>Usage:</b> <code>/autodelete on [10s|5m|1h]</code> or <code>/autodelete off</code>',
        ],
      }),
    };
  }

  await db
    .insert(autoDeleteRules)
    .values({
      groupId: group.id,
      telegramChatId: String(chat.id),
      enabled: true,
      delaySeconds: parsedSeconds,
      deleteCommands: existing?.deleteCommands ?? true,
      deleteBotReplies: existing?.deleteBotReplies ?? true,
      deleteMedia: existing?.deleteMedia ?? false,
      updatedByTelegramId: fromId ? String(fromId) : null,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: autoDeleteRules.groupId,
      set: {
        enabled: true,
        delaySeconds: parsedSeconds,
        updatedByTelegramId: fromId ? String(fromId) : null,
        updatedAt: new Date(),
      },
    });

  return {
    replyText: formatBotCard({
      theme: 'utility',
      title: `Auto-Delete Enabled — ${escapeHtml(group.title)}`,
      statusBadge: `${parsedSeconds}s`,
      lines: [
        `• Timer Delay: <b>${parsedSeconds} seconds</b>`,
        `• Scope: Bot replies &amp; command triggers`,
        group.canDeleteMessages
          ? '• Delete Permission: <b>Verified</b>'
          : '• Warning: Promote the bot with <i>Delete Messages</i> permission so deletions succeed.',
      ],
    }),
  };
}

export function registerAutoDeleteRoutes(app: Express) {
  app.get('/api/auto-delete/rules', async (req: AuthRequest, res) => {
    try {
      const isAdmin = req.profile?.role === 'admin';
      const uid = req.profile?.uid;
      const allGroups = await db
        .select()
        .from(groups)
        .where(eq(groups.isActive, true))
        .orderBy(desc(groups.allTimeScore))
        .limit(100);

      const visibleGroups = isAdmin
        ? allGroups
        : uid
        ? allGroups.filter((g) => g.registeredByUid === uid)
        : allGroups.slice(0, 20);

      const [ruleRows, pendingRows] = await Promise.all([
        db.select().from(autoDeleteRules),
        db
          .select({
            chatId: autoDeleteQueue.telegramChatId,
            cnt: sql<number>`count(*)::int`,
          })
          .from(autoDeleteQueue)
          .where(eq(autoDeleteQueue.status, 'pending'))
          .groupBy(autoDeleteQueue.telegramChatId),
      ]);

      const ruleByGroup = new Map(ruleRows.map((r) => [r.groupId, r]));
      const pendingByChat = new Map(pendingRows.map((p) => [p.chatId, p.cnt]));

      res.json({
        rules: visibleGroups.map((g) => {
          const rule = ruleByGroup.get(g.id);
          return {
            groupId: g.id,
            groupTitle: g.title,
            telegramChatId: g.telegramChatId,
            enabled: rule?.enabled ?? false,
            delaySeconds: rule?.delaySeconds ?? 300,
            deleteBotReplies: rule?.deleteBotReplies ?? true,
            deleteCommandTriggers: rule?.deleteCommands ?? true,
            deleteMediaMessages: rule?.deleteMedia ?? false,
            pendingCount: pendingByChat.get(g.telegramChatId) ?? 0,
          };
        }),
      });
    } catch (error) {
      console.error('[AutoDelete] List rules error:', error);
      res.status(500).json({ error: 'Unable to load Auto-Delete rules.' });
    }
  });

  const updateRuleSchema = z.object({
    enabled: z.boolean(),
    delaySeconds: z.number().int().min(10).max(86400),
    deleteBotReplies: z.boolean(),
    deleteCommandTriggers: z.boolean(),
    deleteMediaMessages: z.boolean(),
  });

  app.put('/api/auto-delete/rules/:groupId', requireAuth, async (req: AuthRequest, res) => {
    const groupId = Number(req.params.groupId);
    const parsed = updateRuleSchema.safeParse(req.body);
    if (!Number.isInteger(groupId) || groupId <= 0 || !parsed.success) {
      res.status(400).json({ error: 'Invalid group ID or rule configuration.' });
      return;
    }

    const [group] = await db.select().from(groups).where(eq(groups.id, groupId)).limit(1);
    if (!group) {
      res.status(404).json({ error: 'Group not found.' });
      return;
    }
    if (req.profile?.role !== 'admin' && group.registeredByUid !== req.profile?.uid) {
      res.status(403).json({ error: 'Only the group owner or platform admin may update this rule.' });
      return;
    }

    await db
      .insert(autoDeleteRules)
      .values({
        groupId: group.id,
        telegramChatId: group.telegramChatId,
        enabled: parsed.data.enabled,
        delaySeconds: parsed.data.delaySeconds,
        deleteCommands: parsed.data.deleteCommandTriggers,
        deleteBotReplies: parsed.data.deleteBotReplies,
        deleteMedia: parsed.data.deleteMediaMessages,
        updatedByUid: req.profile!.uid,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: autoDeleteRules.groupId,
        set: {
          enabled: parsed.data.enabled,
          delaySeconds: parsed.data.delaySeconds,
          deleteCommands: parsed.data.deleteCommandTriggers,
          deleteBotReplies: parsed.data.deleteBotReplies,
          deleteMedia: parsed.data.deleteMediaMessages,
          updatedByUid: req.profile!.uid,
          updatedAt: new Date(),
        },
      });

    res.json({ ok: true });
  });

  app.post('/api/auto-delete/run-cleanup', requireAuth, async (req: AuthRequest, res) => {
    if (req.profile?.role !== 'admin') {
      res.status(403).json({ error: 'Platform administrator permissions required.' });
      return;
    }
    const result = await runAutoDeleteCleanupTick(100);
    res.json({ ok: true, ...result });
  });

  app.get('/api/auto-delete/media-audit', async (_req, res) => {
    try {
      const mediaBase = path.resolve(process.cwd(), '.data', 'media');
      const [
        [videoAgg],
        [pendingAgg],
        broadcastBytes,
      ] = await Promise.all([
        db
          .select({
            bytes: sql<number>`coalesce(sum(${videoItems.fileSizeBytes}), 0)::bigint`,
            cnt: sql<number>`count(*)::int`,
          })
          .from(videoItems)
          .where(eq(videoItems.isActive, true)),
        db
          .select({ cnt: sql<number>`count(*)::int` })
          .from(autoDeleteQueue)
          .where(eq(autoDeleteQueue.status, 'pending')),
        getDirSizeBytes(path.join(mediaBase, 'broadcast')),
      ]);

      res.json({
        videoBytes: Number(videoAgg?.bytes ?? 0),
        broadcastBytes,
        totalVideoCount: videoAgg?.cnt ?? 0,
        pendingAutoDeleteCount: pendingAgg?.cnt ?? 0,
      });
    } catch (error) {
      console.error('[AutoDelete] Media audit failed:', error);
      res.status(500).json({ error: 'Unable to calculate media footprint.' });
    }
  });
}
