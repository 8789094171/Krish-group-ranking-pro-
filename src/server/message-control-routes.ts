import express from 'express';
import { and, desc, eq, gte, ilike, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.ts';
import {
  autoDeleteQueue,
  autoDeleteRules,
  groupKeywords,
  groupMessagePolicies,
  groups,
  moderationLogs,
  retainedMessages,
} from '../db/schema.ts';
import { writeAuditLog } from '../db/users.ts';
import { requireAuth, type AuthRequest } from '../middleware/auth.ts';
import { createRateLimiter } from './platform-routes.ts';
import {
  getOrCreateGroupMessagePolicy,
  invalidateGroupKeywordsCache,
  logModerationAction,
  markRetainedMessageDeleted,
  recordRetainedMessage,
  updateGroupMessagePolicy,
} from './message-retention.ts';
import { escapeHtmlSafe, normalizeSafeKeyword } from './message-retention-utils.ts';
import {
  deleteTelegramMessage,
  editTelegramMessageText,
  isTelegramChatAdministrator,
  sendTelegramMessage,
  setTelegramChatPermissions,
  setTelegramChatSlowMode,
} from './telegram.ts';

const RETENTION_SCOPE_NOTICE =
  'Search and message history only cover messages observed and retained by KRISH GROUP RANKING PRO while active in this group (Telegram Bot API does not allow fetching pre-bot or deleted unretained chat history).';

function escapeHtml(text: string): string {
  return escapeHtmlSafe(text);
}

async function resolveAuthorizedGroup(
  groupId: number,
  profile: NonNullable<AuthRequest['profile']>
): Promise<
  | { ok: true; group: typeof groups.$inferSelect }
  | { ok: false; status: number; error: string }
> {
  if (!Number.isInteger(groupId) || groupId <= 0) {
    return { ok: false, status: 400, error: 'Invalid group ID.' };
  }
  const [group] = await db.select().from(groups).where(eq(groups.id, groupId)).limit(1);
  if (!group) {
    return { ok: false, status: 404, error: 'Group not found.' };
  }

  const isPlatformAdmin = profile.role === 'admin' || profile.role === 'super_admin';
  if (isPlatformAdmin || group.registeredByUid === profile.uid) {
    return { ok: true, group };
  }

  if (profile.telegramUserId) {
    const adminCheck = await isTelegramChatAdministrator(
      group.telegramChatId,
      profile.telegramUserId
    ).catch(() => ({ isAdmin: false }));
    if (adminCheck.isAdmin) {
      return { ok: true, group };
    }
  }

  return {
    ok: false,
    status: 403,
    error: 'Only the group owner, verified group admins, or platform administrators can manage this group.',
  };
}

const sendMessageSchema = z.object({
  groupId: z.number().int().positive(),
  text: z.string().trim().min(1, 'Message text cannot be empty.').max(4000),
  replyToMessageId: z.number().int().positive().optional(),
  disableWebPagePreview: z.boolean().optional(),
});

const editMessageSchema = z.object({
  groupId: z.number().int().positive(),
  telegramMessageId: z.number().int().positive(),
  newText: z.string().trim().min(1, 'Edited message text cannot be empty.').max(4000),
});

const deleteMessageSchema = z.object({
  groupId: z.number().int().positive(),
  telegramMessageId: z.number().int().positive(),
  reason: z.string().trim().max(300).optional(),
});

const updatePolicySchema = z.object({
  cleanService: z.boolean().optional(),
  cleanEdited: z.boolean().optional(),
  cleanLinks: z.boolean().optional(),
  cleanBio: z.boolean().optional(),
  protectAdmins: z.boolean().optional(),
  antiSpamEnabled: z.boolean().optional(),
  antiLinkEnabled: z.boolean().optional(),
  antiFloodEnabled: z.boolean().optional(),
  badwordAction: z.enum(['delete', 'warn', 'mute']).optional(),
  messagesLocked: z.boolean().optional(),
  slowModeSeconds: z.number().int().min(0).max(3600).optional(),
  autoCleanEnabled: z.boolean().optional(),
  autoDeleteEnabled: z.boolean().optional(),
  autoDeleteDelaySeconds: z.number().int().min(10).max(86400).optional(),
  deleteCommands: z.boolean().optional(),
  deleteBotReplies: z.boolean().optional(),
  deleteMedia: z.boolean().optional(),
});

const createKeywordSchema = z.object({
  groupId: z.number().int().positive(),
  kind: z.enum(['keyword', 'autoresp', 'badword']),
  triggerText: z.string().trim().min(1, 'Trigger keyword is required.').max(120),
  responseText: z.string().trim().max(1500).default(''),
  action: z.enum(['reply', 'delete', 'warn', 'mute']).default('reply'),
});

export function registerMessageControlRoutes(app: express.Express): void {
  const controlLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 60,
    keyPrefix: 'msg_control',
  });

  // 1. Accessible groups + policies + live counts
  app.get('/api/messages/groups', requireAuth, async (req: AuthRequest, res) => {
    try {
      const profile = req.profile!;
      const isPlatformAdmin = profile.role === 'admin' || profile.role === 'super_admin';

      const groupRows = await db
        .select()
        .from(groups)
        .where(
          isPlatformAdmin
            ? eq(groups.isActive, true)
            : and(eq(groups.isActive, true), eq(groups.registeredByUid, profile.uid))
        )
        .orderBy(desc(groups.allTimeScore), desc(groups.memberCount));

      if (groupRows.length === 0) {
        res.json({ groups: [], retentionNotice: RETENTION_SCOPE_NOTICE });
        return;
      }

      const groupIds = groupRows.map((g) => g.id);

      const [policyRows, autoDeleteRows, retainedCounts, keywordCounts, logCounts] = await Promise.all([
        db
          .select()
          .from(groupMessagePolicies)
          .where(inArray(groupMessagePolicies.groupId, groupIds)),
        db
          .select()
          .from(autoDeleteRules)
          .where(inArray(autoDeleteRules.groupId, groupIds)),
        db
          .select({
            groupId: retainedMessages.groupId,
            total: sql<number>`count(*)::int`,
            active: sql<number>`count(*) filter (where ${retainedMessages.isDeleted} = false)::int`,
          })
          .from(retainedMessages)
          .where(inArray(retainedMessages.groupId, groupIds))
          .groupBy(retainedMessages.groupId),
        db
          .select({
            groupId: groupKeywords.groupId,
            total: sql<number>`count(*)::int`,
          })
          .from(groupKeywords)
          .where(inArray(groupKeywords.groupId, groupIds))
          .groupBy(groupKeywords.groupId),
        db
          .select({
            groupId: moderationLogs.groupId,
            total: sql<number>`count(*)::int`,
          })
          .from(moderationLogs)
          .where(inArray(moderationLogs.groupId, groupIds))
          .groupBy(moderationLogs.groupId),
      ]);

      const policyMap = new Map(policyRows.map((p) => [p.groupId, p]));
      const adMap = new Map(autoDeleteRows.map((r) => [r.groupId, r]));
      const retMap = new Map(retainedCounts.map((r) => [r.groupId, r]));
      const kwMap = new Map(keywordCounts.map((k) => [k.groupId, k.total]));
      const logMap = new Map(logCounts.map((l) => [l.groupId, l.total]));

      const hydrated = await Promise.all(
        groupRows.map(async (g) => {
          const policy =
            policyMap.get(g.id) || (await getOrCreateGroupMessagePolicy(g.id, g.telegramChatId));
          const autoDel = adMap.get(g.id) || null;
          const ret = retMap.get(g.id);
          return {
            id: g.id,
            telegramChatId: g.telegramChatId,
            title: g.title,
            username: g.username,
            memberCount: g.memberCount,
            botStatus: g.botStatus,
            canDeleteMessages: g.canDeleteMessages,
            canRestrictMembers: g.canRestrictMembers,
            canPinMessages: g.canPinMessages,
            policy,
            autoDelete: autoDel
              ? {
                  enabled: autoDel.enabled,
                  delaySeconds: autoDel.delaySeconds,
                  deleteCommands: autoDel.deleteCommands,
                  deleteBotReplies: autoDel.deleteBotReplies,
                  deleteMedia: autoDel.deleteMedia,
                }
              : {
                  enabled: false,
                  delaySeconds: 300,
                  deleteCommands: true,
                  deleteBotReplies: true,
                  deleteMedia: false,
                },
            stats: {
              retainedMessages: ret?.total ?? 0,
              activeRetainedMessages: ret?.active ?? 0,
              keywordRules: kwMap.get(g.id) ?? 0,
              moderationLogs: logMap.get(g.id) ?? 0,
            },
          };
        })
      );

      res.json({ groups: hydrated, retentionNotice: RETENTION_SCOPE_NOTICE });
    } catch (err) {
      console.error('[MessageControl] List groups failed:', err);
      res.status(500).json({ error: 'Unable to load Message Control Center groups.' });
    }
  });

  // 2. Retained Message History (strictly bot-observed DB messages)
  app.get('/api/messages/history', requireAuth, async (req: AuthRequest, res) => {
    const groupId = Number(req.query.groupId);
    const limit = Math.min(100, Math.max(10, Number(req.query.limit) || 40));
    const offset = Math.max(0, Number(req.query.offset) || 0);
    const includeDeleted = req.query.includeDeleted === 'true';

    const authz = await resolveAuthorizedGroup(groupId, req.profile!);
    if (!authz.ok) {
      res.status(authz.status).json({ error: authz.error });
      return;
    }

    try {
      const conditions = [eq(retainedMessages.groupId, authz.group.id)];
      if (!includeDeleted) {
        conditions.push(eq(retainedMessages.isDeleted, false));
      }

      const [rows, countRow] = await Promise.all([
        db
          .select()
          .from(retainedMessages)
          .where(and(...conditions))
          .orderBy(desc(retainedMessages.createdAt))
          .limit(limit)
          .offset(offset),
        db
          .select({ cnt: sql<number>`count(*)::int` })
          .from(retainedMessages)
          .where(and(...conditions)),
      ]);

      res.json({
        groupId: authz.group.id,
        totalRetained: countRow[0]?.cnt ?? 0,
        messages: rows,
        retentionNotice: RETENTION_SCOPE_NOTICE,
      });
    } catch (err) {
      console.error('[MessageControl] History fetch failed:', err);
      res.status(500).json({ error: 'Unable to load retained message history.' });
    }
  });

  // 3. Retained Message Search
  app.get('/api/messages/search', requireAuth, async (req: AuthRequest, res) => {
    const groupId = Number(req.query.groupId);
    const query = typeof req.query.q === 'string' ? req.query.q.trim() : '';

    const authz = await resolveAuthorizedGroup(groupId, req.profile!);
    if (!authz.ok) {
      res.status(authz.status).json({ error: authz.error });
      return;
    }

    if (query.length < 2) {
      res.status(400).json({ error: 'Enter at least 2 characters to search retained messages.' });
      return;
    }

    try {
      const rows = await db
        .select()
        .from(retainedMessages)
        .where(
          and(
            eq(retainedMessages.groupId, authz.group.id),
            ilike(retainedMessages.textContent, `%${query}%`)
          )
        )
        .orderBy(desc(retainedMessages.createdAt))
        .limit(60);

      res.json({
        groupId: authz.group.id,
        query,
        count: rows.length,
        messages: rows,
        retentionNotice: RETENTION_SCOPE_NOTICE,
      });
    } catch (err) {
      console.error('[MessageControl] Search failed:', err);
      res.status(500).json({ error: 'Unable to search retained messages.' });
    }
  });

  // 4. Message & Moderation Analytics (live DB aggregates)
  app.get('/api/messages/analytics', requireAuth, async (req: AuthRequest, res) => {
    const groupId = Number(req.query.groupId);
    const authz = await resolveAuthorizedGroup(groupId, req.profile!);
    if (!authz.ok) {
      res.status(authz.status).json({ error: authz.error });
      return;
    }

    try {
      const since24h = new Date(Date.now() - 24 * 3600 * 1000);
      const [msgAgg, topSenders, modAgg, pendingAd, kwAgg] = await Promise.all([
        db
          .select({
            totalRetained: sql<number>`count(*)::int`,
            activeMessages: sql<number>`count(*) filter (where ${retainedMessages.isDeleted} = false)::int`,
            deletedMessages: sql<number>`count(*) filter (where ${retainedMessages.isDeleted} = true)::int`,
            editedMessages: sql<number>`count(*) filter (where ${retainedMessages.isEdited} = true)::int`,
            linksDetected: sql<number>`count(*) filter (where ${retainedMessages.hasLink} = true)::int`,
            serviceMessages: sql<number>`count(*) filter (where ${retainedMessages.isService} = true)::int`,
            botMessages: sql<number>`count(*) filter (where ${retainedMessages.sentByBot} = true and ${retainedMessages.isDeleted} = false)::int`,
            uniqueSenders: sql<number>`count(distinct ${retainedMessages.senderTelegramId})::int`,
          })
          .from(retainedMessages)
          .where(eq(retainedMessages.groupId, authz.group.id)),
        db
          .select({
            senderTelegramId: retainedMessages.senderTelegramId,
            senderName: sql<string>`max(${retainedMessages.senderName})`,
            messageCount: sql<number>`count(*)::int`,
            linkCount: sql<number>`count(*) filter (where ${retainedMessages.hasLink} = true)::int`,
          })
          .from(retainedMessages)
          .where(
            and(
              eq(retainedMessages.groupId, authz.group.id),
              eq(retainedMessages.sentByBot, false)
            )
          )
          .groupBy(retainedMessages.senderTelegramId)
          .orderBy(sql`count(*) desc`)
          .limit(8),
        db
          .select({
            totalActions: sql<number>`count(*)::int`,
            actions24h: sql<number>`count(*) filter (where ${moderationLogs.createdAt} >= ${since24h})::int`,
          })
          .from(moderationLogs)
          .where(eq(moderationLogs.groupId, authz.group.id)),
        db
          .select({ cnt: sql<number>`count(*)::int` })
          .from(autoDeleteQueue)
          .where(
            and(
              eq(autoDeleteQueue.telegramChatId, authz.group.telegramChatId),
              eq(autoDeleteQueue.status, 'pending')
            )
          ),
        db
          .select({
            totalKeywords: sql<number>`count(*) filter (where ${groupKeywords.kind} = 'keyword')::int`,
            totalAutoReplies: sql<number>`count(*) filter (where ${groupKeywords.kind} = 'autoresp')::int`,
            totalBadwords: sql<number>`count(*) filter (where ${groupKeywords.kind} = 'badword')::int`,
            totalMatches: sql<number>`coalesce(sum(${groupKeywords.matchCount}), 0)::int`,
          })
          .from(groupKeywords)
          .where(eq(groupKeywords.groupId, authz.group.id)),
      ]);

      res.json({
        groupId: authz.group.id,
        summary: {
          ...(msgAgg[0] || {
            totalRetained: 0,
            activeMessages: 0,
            deletedMessages: 0,
            editedMessages: 0,
            linksDetected: 0,
            serviceMessages: 0,
            botMessages: 0,
            uniqueSenders: 0,
          }),
          totalModActions: modAgg[0]?.totalActions ?? 0,
          modActions24h: modAgg[0]?.actions24h ?? 0,
          pendingAutoDelete: pendingAd[0]?.cnt ?? 0,
          ...(kwAgg[0] || {
            totalKeywords: 0,
            totalAutoReplies: 0,
            totalBadwords: 0,
            totalMatches: 0,
          }),
        },
        topSenders,
        retentionNotice: RETENTION_SCOPE_NOTICE,
      });
    } catch (err) {
      console.error('[MessageControl] Analytics failed:', err);
      res.status(500).json({ error: 'Unable to calculate message analytics.' });
    }
  });

  // 5. Send message via Bot & retain it for editing/auditing
  app.post('/api/messages/send', requireAuth, controlLimiter, async (req: AuthRequest, res) => {
    const parsed = sendMessageSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid message payload.' });
      return;
    }

    const authz = await resolveAuthorizedGroup(parsed.data.groupId, req.profile!);
    if (!authz.ok) {
      res.status(authz.status).json({ error: authz.error });
      return;
    }

    try {
      const sent = await sendTelegramMessage({
        chatId: authz.group.telegramChatId,
        text: escapeHtml(parsed.data.text),
        parseMode: 'HTML',
        replyToMessageId: parsed.data.replyToMessageId,
        disableWebPagePreview: parsed.data.disableWebPagePreview,
      });

      if (!sent.ok) {
        res.status(400).json({ error: sent.error || 'Telegram rejected message send.' });
        return;
      }
      if (!sent.messageId) {
        res.status(400).json({ error: 'Telegram did not return a message ID.' });
        return;
      }

      await recordRetainedMessage({
        groupId: authz.group.id,
        telegramChatId: authz.group.telegramChatId,
        telegramMessageId: sent.messageId,
        senderName: 'KRISH GROUP RANKING PRO',
        senderIsAdmin: true,
        sentByBot: true,
        messageType: 'text',
        textContent: parsed.data.text,
      });

      await logModerationAction({
        groupId: authz.group.id,
        telegramChatId: authz.group.telegramChatId,
        action: 'dashboard_send_message',
        actorTelegramId: req.profile!.telegramUserId ?? req.profile!.uid,
        actorName: req.profile!.displayName,
        reason: parsed.data.text.slice(0, 120),
        telegramMessageId: sent.messageId,
      });

      res.status(201).json({ ok: true, telegramMessageId: sent.messageId });
    } catch (err) {
      console.error('[MessageControl] Send failed:', err);
      res.status(500).json({ error: 'Unable to send message to Telegram group.' });
    }
  });

  // 6. Edit Bot-Sent Message (Strictly enforces Telegram API bot-owned rule)
  app.post('/api/messages/edit', requireAuth, controlLimiter, async (req: AuthRequest, res) => {
    const parsed = editMessageSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid edit payload.' });
      return;
    }

    const authz = await resolveAuthorizedGroup(parsed.data.groupId, req.profile!);
    if (!authz.ok) {
      res.status(authz.status).json({ error: authz.error });
      return;
    }

    try {
      const [retained] = await db
        .select()
        .from(retainedMessages)
        .where(
          and(
            eq(retainedMessages.groupId, authz.group.id),
            eq(retainedMessages.telegramMessageId, parsed.data.telegramMessageId)
          )
        )
        .limit(1);

      if (!retained) {
        res.status(404).json({
          error: 'Retained message not found. Only messages retained and sent by the bot can be edited.',
        });
        return;
      }

      if (!retained.sentByBot) {
        res.status(400).json({
          error:
            'Telegram Bot API restriction: bots can only edit their own messages and cannot modify messages sent by other users.',
        });
        return;
      }

      if (retained.isDeleted) {
        res.status(400).json({ error: 'Cannot edit a message that has already been deleted.' });
        return;
      }

      const edited = await editTelegramMessageText({
        chatId: authz.group.telegramChatId,
        messageId: parsed.data.telegramMessageId,
        text: escapeHtml(parsed.data.newText),
        parseMode: 'HTML',
      });

      if (!edited) {
        res.status(400).json({
          error: 'Telegram refused editMessageText (message may be identical, media-only without caption, or too old/deleted in chat).',
        });
        return;
      }

      const [updated] = await db
        .update(retainedMessages)
        .set({
          textContent: parsed.data.newText.slice(0, 4000),
          isEdited: true,
          editCount: retained.editCount + 1,
          updatedAt: new Date(),
        })
        .where(eq(retainedMessages.id, retained.id))
        .returning();

      await logModerationAction({
        groupId: authz.group.id,
        telegramChatId: authz.group.telegramChatId,
        action: 'dashboard_edit_message',
        actorTelegramId: req.profile!.telegramUserId ?? req.profile!.uid,
        actorName: req.profile!.displayName,
        reason: `Edited bot message #${parsed.data.telegramMessageId}`,
        telegramMessageId: parsed.data.telegramMessageId,
      });

      res.json({ ok: true, message: updated });
    } catch (err) {
      console.error('[MessageControl] Edit failed:', err);
      res.status(500).json({ error: 'Unable to edit message.' });
    }
  });

  // 7. Delete Message (Enforces canDeleteMessages admin permission)
  app.post('/api/messages/delete', requireAuth, controlLimiter, async (req: AuthRequest, res) => {
    const parsed = deleteMessageSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid delete payload.' });
      return;
    }

    const authz = await resolveAuthorizedGroup(parsed.data.groupId, req.profile!);
    if (!authz.ok) {
      res.status(authz.status).json({ error: authz.error });
      return;
    }

    if (!authz.group.canDeleteMessages) {
      res.status(400).json({
        error: 'Bot lacks the Delete Messages administrator permission in this Telegram group.',
      });
      return;
    }

    try {
      const delRes = await deleteTelegramMessage({
        chatId: authz.group.telegramChatId,
        messageId: parsed.data.telegramMessageId,
      });

      if (!delRes.ok) {
        res.status(400).json({ error: delRes.error || 'Telegram deleteMessage failed.' });
        return;
      }

      await markRetainedMessageDeleted(authz.group.telegramChatId, parsed.data.telegramMessageId);

      await logModerationAction({
        groupId: authz.group.id,
        telegramChatId: authz.group.telegramChatId,
        action: 'dashboard_delete_message',
        actorTelegramId: req.profile!.telegramUserId ?? req.profile!.uid,
        actorName: req.profile!.displayName,
        reason: parsed.data.reason || `Deleted message #${parsed.data.telegramMessageId}`,
        telegramMessageId: parsed.data.telegramMessageId,
      });

      res.json({ ok: true, telegramMessageId: parsed.data.telegramMessageId });
    } catch (err) {
      console.error('[MessageControl] Delete failed:', err);
      res.status(500).json({ error: 'Unable to delete Telegram message.' });
    }
  });

  // 8. Update Message Policies, Auto-Delete Rules, Lock State & Slow Mode
  app.put('/api/messages/policy/:groupId', requireAuth, controlLimiter, async (req: AuthRequest, res) => {
    const groupId = Number(req.params.groupId);
    const authz = await resolveAuthorizedGroup(groupId, req.profile!);
    if (!authz.ok) {
      res.status(authz.status).json({ error: authz.error });
      return;
    }

    const parsed = updatePolicySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid policy settings.' });
      return;
    }

    try {
      const d = parsed.data;
      const warnings: string[] = [];

      // Sync Telegram native slowmode when changed
      if (typeof d.slowModeSeconds === 'number') {
        const smRes = await setTelegramChatSlowMode({
          chatId: authz.group.telegramChatId,
          seconds: d.slowModeSeconds,
        });
        if (!smRes.ok) {
          warnings.push(`Telegram native slowmode skipped (${smRes.error || 'bot requires admin permissions'}). Bot enforcement remains active.`);
        }
      }

      // Sync Telegram chat permissions when lock state toggled
      if (typeof d.messagesLocked === 'boolean') {
        const unlocked = !d.messagesLocked;
        const permRes = await setTelegramChatPermissions({
          chatId: authz.group.telegramChatId,
          permissions: {
            can_send_messages: unlocked,
            can_send_audios: unlocked,
            can_send_documents: unlocked,
            can_send_photos: unlocked,
            can_send_videos: unlocked,
            can_send_other_messages: unlocked,
          },
        });
        if (!permRes.ok) {
          warnings.push(`Telegram setChatPermissions skipped (${permRes.error || 'requires Restrict Members permission'}). Policy lock remains active.`);
        }
      }

      const policy = await updateGroupMessagePolicy({
        groupId: authz.group.id,
        telegramChatId: authz.group.telegramChatId,
        patch: {
          ...(d.cleanService !== undefined ? { cleanService: d.cleanService } : {}),
          ...(d.cleanEdited !== undefined ? { cleanEdited: d.cleanEdited } : {}),
          ...(d.cleanLinks !== undefined ? { cleanLinks: d.cleanLinks } : {}),
          ...(d.cleanBio !== undefined ? { cleanBio: d.cleanBio } : {}),
          ...(d.protectAdmins !== undefined ? { protectAdmins: d.protectAdmins } : {}),
          ...(d.antiSpamEnabled !== undefined ? { antiSpamEnabled: d.antiSpamEnabled } : {}),
          ...(d.antiLinkEnabled !== undefined ? { antiLinkEnabled: d.antiLinkEnabled } : {}),
          ...(d.antiFloodEnabled !== undefined ? { antiFloodEnabled: d.antiFloodEnabled } : {}),
          ...(d.badwordAction !== undefined ? { badwordAction: d.badwordAction } : {}),
          ...(d.messagesLocked !== undefined ? { messagesLocked: d.messagesLocked } : {}),
          ...(d.slowModeSeconds !== undefined ? { slowModeSeconds: d.slowModeSeconds } : {}),
          ...(d.autoCleanEnabled !== undefined ? { autoCleanEnabled: d.autoCleanEnabled } : {}),
        },
        updatedByUid: req.profile!.uid,
        updatedByTelegramId: req.profile!.telegramUserId ?? null,
      });

      let autoDeleteState: typeof autoDeleteRules.$inferSelect | null = null;
      if (
        d.autoDeleteEnabled !== undefined ||
        d.autoDeleteDelaySeconds !== undefined ||
        d.deleteCommands !== undefined ||
        d.deleteBotReplies !== undefined ||
        d.deleteMedia !== undefined
      ) {
        const [adRow] = await db
          .insert(autoDeleteRules)
          .values({
            groupId: authz.group.id,
            telegramChatId: authz.group.telegramChatId,
            enabled: d.autoDeleteEnabled ?? false,
            delaySeconds: d.autoDeleteDelaySeconds ?? 300,
            deleteCommands: d.deleteCommands ?? true,
            deleteBotReplies: d.deleteBotReplies ?? true,
            deleteMedia: d.deleteMedia ?? false,
            updatedByUid: req.profile!.uid,
            updatedByTelegramId: req.profile!.telegramUserId ?? null,
            updatedAt: new Date(),
          })
          .onConflictDoUpdate({
            target: autoDeleteRules.groupId,
            set: {
              ...(d.autoDeleteEnabled !== undefined ? { enabled: d.autoDeleteEnabled } : {}),
              ...(d.autoDeleteDelaySeconds !== undefined
                ? { delaySeconds: d.autoDeleteDelaySeconds }
                : {}),
              ...(d.deleteCommands !== undefined ? { deleteCommands: d.deleteCommands } : {}),
              ...(d.deleteBotReplies !== undefined ? { deleteBotReplies: d.deleteBotReplies } : {}),
              ...(d.deleteMedia !== undefined ? { deleteMedia: d.deleteMedia } : {}),
              updatedByUid: req.profile!.uid,
              updatedAt: new Date(),
            },
          })
          .returning();
        autoDeleteState = adRow;
      }

      await logModerationAction({
        groupId: authz.group.id,
        telegramChatId: authz.group.telegramChatId,
        action: 'policy_updated',
        actorTelegramId: req.profile!.telegramUserId ?? req.profile!.uid,
        actorName: req.profile!.displayName,
        reason: `Updated policy via Message Control Center (${Object.keys(d).join(', ')})`,
      });

      await writeAuditLog({
        actorUid: req.profile!.uid,
        actorEmail: req.profile!.email,
        action: 'message_policy_updated',
        targetType: 'group',
        targetId: String(authz.group.id),
        status: 'success',
        details: d,
      }).catch(() => {});

      res.json({ ok: true, policy, autoDelete: autoDeleteState, warnings });
    } catch (err) {
      console.error('[MessageControl] Policy update failed:', err);
      res.status(500).json({ error: 'Unable to update message policies.' });
    }
  });

  // 9. Keyword / Auto-Reply / Word-Filter CRUD
  app.get('/api/messages/keywords', requireAuth, async (req: AuthRequest, res) => {
    const groupId = Number(req.query.groupId);
    const kind = typeof req.query.kind === 'string' ? req.query.kind : 'all';

    const authz = await resolveAuthorizedGroup(groupId, req.profile!);
    if (!authz.ok) {
      res.status(authz.status).json({ error: authz.error });
      return;
    }

    try {
      const conditions = [eq(groupKeywords.groupId, authz.group.id)];
      if (kind === 'keyword' || kind === 'autoresp' || kind === 'badword') {
        conditions.push(eq(groupKeywords.kind, kind));
      }

      const rows = await db
        .select()
        .from(groupKeywords)
        .where(and(...conditions))
        .orderBy(desc(groupKeywords.updatedAt));

      res.json({ groupId: authz.group.id, rules: rows });
    } catch (err) {
      console.error('[MessageControl] List keywords failed:', err);
      res.status(500).json({ error: 'Unable to load keyword rules.' });
    }
  });

  app.post('/api/messages/keywords', requireAuth, controlLimiter, async (req: AuthRequest, res) => {
    const parsed = createKeywordSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid keyword rule.' });
      return;
    }

    const authz = await resolveAuthorizedGroup(parsed.data.groupId, req.profile!);
    if (!authz.ok) {
      res.status(authz.status).json({ error: authz.error });
      return;
    }

    const normalized = normalizeSafeKeyword(parsed.data.triggerText);
    if (!normalized) {
      res.status(400).json({ error: 'Keyword trigger contains no searchable characters.' });
      return;
    }

    if (parsed.data.kind !== 'badword' && !parsed.data.responseText.trim()) {
      res.status(400).json({ error: 'Response text is required for keyword and auto-reply rules.' });
      return;
    }

    try {
      const action =
        parsed.data.kind === 'badword'
          ? parsed.data.action === 'reply'
            ? 'delete'
            : parsed.data.action
          : 'reply';

      const [saved] = await db
        .insert(groupKeywords)
        .values({
          groupId: authz.group.id,
          telegramChatId: authz.group.telegramChatId,
          kind: parsed.data.kind,
          triggerText: normalized,
          responseText: parsed.data.kind === 'badword' ? '' : parsed.data.responseText.trim(),
          action,
          createdByTelegramId: req.profile!.telegramUserId ?? null,
          createdByUid: req.profile!.uid,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: [groupKeywords.groupId, groupKeywords.kind, groupKeywords.triggerText],
          set: {
            responseText: parsed.data.kind === 'badword' ? '' : parsed.data.responseText.trim(),
            action,
            updatedAt: new Date(),
          },
        })
        .returning();

      invalidateGroupKeywordsCache(authz.group.id);

      await logModerationAction({
        groupId: authz.group.id,
        telegramChatId: authz.group.telegramChatId,
        action: `saved_${parsed.data.kind}`,
        actorTelegramId: req.profile!.telegramUserId ?? req.profile!.uid,
        actorName: req.profile!.displayName,
        reason: `Configured ${parsed.data.kind} "${normalized}" (${action})`,
      });

      res.status(201).json({ ok: true, rule: saved });
    } catch (err) {
      console.error('[MessageControl] Save keyword failed:', err);
      res.status(500).json({ error: 'Unable to save keyword rule.' });
    }
  });

  app.delete('/api/messages/keywords/:id', requireAuth, controlLimiter, async (req: AuthRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid rule ID.' });
      return;
    }

    try {
      const [rule] = await db.select().from(groupKeywords).where(eq(groupKeywords.id, id)).limit(1);
      if (!rule) {
        res.status(404).json({ error: 'Keyword rule not found.' });
        return;
      }

      const authz = await resolveAuthorizedGroup(rule.groupId, req.profile!);
      if (!authz.ok) {
        res.status(authz.status).json({ error: authz.error });
        return;
      }

      await db.delete(groupKeywords).where(eq(groupKeywords.id, id));
      invalidateGroupKeywordsCache(rule.groupId);

      await logModerationAction({
        groupId: rule.groupId,
        telegramChatId: rule.telegramChatId,
        action: `deleted_${rule.kind}`,
        actorTelegramId: req.profile!.telegramUserId ?? req.profile!.uid,
        actorName: req.profile!.displayName,
        reason: `Removed ${rule.kind} "${rule.triggerText}"`,
      });

      res.json({ ok: true, deletedId: id });
    } catch (err) {
      console.error('[MessageControl] Delete keyword failed:', err);
      res.status(500).json({ error: 'Unable to delete keyword rule.' });
    }
  });

  // 10. Moderation Audit Logs
  app.get('/api/messages/mod-logs', requireAuth, async (req: AuthRequest, res) => {
    const groupId = Number(req.query.groupId);
    const limit = Math.min(150, Math.max(10, Number(req.query.limit) || 60));

    const authz = await resolveAuthorizedGroup(groupId, req.profile!);
    if (!authz.ok) {
      res.status(authz.status).json({ error: authz.error });
      return;
    }

    try {
      const logs = await db
        .select()
        .from(moderationLogs)
        .where(eq(moderationLogs.groupId, authz.group.id))
        .orderBy(desc(moderationLogs.createdAt))
        .limit(limit);

      res.json({ groupId: authz.group.id, logs });
    } catch (err) {
      console.error('[MessageControl] Mod logs failed:', err);
      res.status(500).json({ error: 'Unable to load moderation logs.' });
    }
  });
}
