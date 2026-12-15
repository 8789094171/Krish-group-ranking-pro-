import express from 'express';
import fs from 'fs';
import path from 'path';
import { and, desc, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.ts';
import {
  achievements,
  activityEvents,
  auditLogs,
  botLogs,
  broadcastJobs,
  broadcastRecipients,
  channels,
  connectedBots,
  dailyScores,
  groupMembers,
  groupReports,
  groups,
  profiles,
  tagTasks,
  telegramUsers,
  userPermissions,
  gameSessions,
} from '../db/schema.ts';
import { writeAuditLog } from '../db/users.ts';
import { optionalAuth, requireAdmin, requireAuth, type AuthRequest } from '../middleware/auth.ts';
import { fetchLiveDatabaseAnalytics } from './live-db-analytics.ts';
import {
  cancelBroadcastJob,
  confirmAndStartBroadcastJob,
  createBroadcastJob,
  getBroadcastJobDetail,
  getBroadcastStats,
  listBroadcastJobs,
  listRegisteredDestinations,
  pauseBroadcastJob,
  pinBroadcastJobMessages,
  registerAuthorizedChannel,
  resumeBroadcastJob,
  retryFailedBroadcastRecipients,
  saveUploadedBroadcastMedia,
  stopBroadcastJob,
  syncChannelStatus,
} from './broadcast.ts';
import {
  computeGroupHealth,
  computeGroupXpAndLevel,
  countUserBroadcastJobsToday,
  createDatabaseBackupSnapshot,
  createNotification,
  getMaintenanceMode,
  getOrCreateGroupSettings,
  getOrCreateUserPermissions,
  getRecentlyDetectedDestinations,
  getTrophyTier,
  listGroupReports,
  listUserNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  setMaintenanceMode,
  submitGroupReport,
  syncAllGroupsXpAndAchievements,
  syncGroupXpAndAchievements,
  updateGroupReportStatus,
  updateGroupSettings,
  updateUserPermissions,
} from './platform.ts';
import { getIntegrationStatus } from './telegram.ts';
import {
  checkBotHealthForActor,
  connectUserBot,
  getBotDetailForActor,
  listBotsForActor,
  removeConnectedBotForActor,
  sendBotScopedBroadcast,
  setActiveBotForActor,
  syncBotDestinationsForActor,
  updateBotSettingsForActor,
  type BotActor,
} from './multi-bot.ts';
import {
  getCloneLogsForActor,
  restartCloneForActor,
  runCloneDiagnosticsTestForActor,
  startCloneForActor,
  stopCloneForActor,
  syncAllEligibleClonesFeatures,
  syncCloneCommandsForActor,
  syncCloneFeaturesForActor,
} from './clone-runtime.ts';
import {
  createFeatureRequest,
  listFeatureRequests,
  listPublishedReleases,
  publishPlatformRelease,
  updateFeatureRequestAdmin,
  upvoteFeatureRequest,
} from './updates.ts';
import { getTelegramPollerStatus } from './telegram-poller.ts';
import { BOT_COMMAND_REGISTRY, PLATFORM_VERSION } from './bot-registry.ts';
import {
  clearCustomEmojiSlot,
  importCustomEmojiPackToSlots,
  isValidEmojiSlotKey,
  loadEmojiSystemConfig,
  loadStickerMediaRegistry,
  probeBotCustomEmojiEligibility,
  removeStickerMediaEntry,
  updateEmojiSystemMode,
  verifyAndRegisterStickerMedia,
  verifyAndSetCustomEmojiSlot,
} from './emoji-system.ts';
import { sendTelegramAnimation, sendTelegramSticker } from './telegram.ts';

function escapeCsvCell(value: unknown): string {
  const raw = String(value ?? '');
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function getClientIp(req: express.Request): string | null {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string') return fwd.split(',')[0].trim();
  return req.socket.remoteAddress || null;
}

// ============================================================
// Sliding-Window API Rate Limiter (Server-Side Protection)
// ============================================================

const rateBuckets = new Map<string, number[]>();

export function createRateLimiter(options: {
  windowMs: number;
  maxRequests: number;
  keyPrefix: string;
}) {
  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const ip = getClientIp(req) || 'unknown';
    const key = `${options.keyPrefix}:${ip}`;
    const now = Date.now();
    const recent = (rateBuckets.get(key) || []).filter((ts) => now - ts < options.windowMs);
    if (recent.length >= options.maxRequests) {
      res.status(429).json({
        error: 'Rate limit exceeded. Please wait briefly before trying again.',
      });
      return;
    }
    recent.push(now);
    rateBuckets.set(key, recent);
    // Keep map bounded
    if (rateBuckets.size > 5000) {
      const oldest = rateBuckets.keys().next().value;
      if (oldest) rateBuckets.delete(oldest);
    }
    next();
  };
}

// ============================================================
// Maintenance Mode Guard (Allows Admin + Health + Telegram Webhook)
// ============================================================

export const maintenanceMutationGuard = async (
  req: AuthRequest,
  res: express.Response,
  next: express.NextFunction
) => {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
    next();
    return;
  }
  if (
    req.path === '/api/telegram/webhook' ||
    req.path === '/telegram/webhook' ||
    req.path === '/api/internal/cron/tick' ||
    req.path === '/internal/cron/tick' ||
    req.path.startsWith('/api/telegram/clone-webhook/') ||
    req.path.startsWith('/telegram/clone-webhook/') ||
    req.path.startsWith('/api/admin/') ||
    req.path.startsWith('/admin/')
  ) {
    next();
    return;
  }
  const state = await getMaintenanceMode();
  if (state.enabled && req.profile?.role !== 'admin') {
    res.status(503).json({
      error: state.message || 'Platform is currently in maintenance mode.',
      maintenanceMode: true,
    });
    return;
  }
  next();
};

const groupSettingsSchema = z.object({
  welcomeEnabled: z.boolean().optional(),
  welcomeMessage: z.string().max(1000).optional(),
  goodbyeEnabled: z.boolean().optional(),
  goodbyeMessage: z.string().max(1000).optional(),
  antiSpamEnabled: z.boolean().optional(),
  antiFloodEnabled: z.boolean().optional(),
  floodMaxMessages: z.number().int().min(2).max(30).optional(),
  floodWindowSeconds: z.number().int().min(3).max(120).optional(),
  deleteFloodMessages: z.boolean().optional(),
  rulesText: z.string().max(3000).optional(),
  moderationLogEnabled: z.boolean().optional(),
  countryCode: z
    .string()
    .trim()
    .regex(/^[A-Z]{2}$/, 'Use a 2-letter ISO country code (e.g. IN, US, GB)')
    .nullable()
    .or(z.literal(''))
    .optional(),
  category: z.string().trim().min(2).max(40).optional(),
});

const reportGroupSchema = z.object({
  reason: z.enum(['spam', 'fake_activity', 'abuse', 'broken_bot', 'other']),
  details: z.string().trim().min(10, 'Please provide at least 10 characters of detail.').max(1500),
});

const connectChannelSchema = z.object({
  channelIdentifier: z.string().trim().min(2).max(128),
  countryCode: z
    .string()
    .trim()
    .regex(/^[A-Z]{2}$/)
    .nullable()
    .or(z.literal(''))
    .optional(),
  category: z.string().trim().min(2).max(40).optional(),
});

const userBroadcastJobSchema = z.object({
  title: z.string().trim().max(160).optional(),
  targetType: z.enum(['group', 'channel', 'user']),
  selectionMode: z.enum(['all', 'selected']).default('all'),
  destinationIds: z.array(z.number().int().positive()).optional(),
  messageType: z.enum(['text', 'photo', 'video', 'document']).default('text'),
  textContent: z.string().max(4000).default(''),
  mediaSource: z.enum(['file_id', 'upload', 'url']).nullable().optional(),
  mediaRef: z.string().trim().max(1024).nullable().optional(),
  mediaFilename: z.string().trim().max(160).nullable().optional(),
  mediaMimeType: z.string().trim().max(120).nullable().optional(),
  inlineButtons: z
    .array(
      z.array(
        z.object({
          text: z.string().trim().min(1).max(64),
          url: z.string().trim().url().max(1024),
        })
      )
    )
    .optional(),
  pinMessage: z.boolean().default(false),
  dryRun: z.boolean().default(false),
  scheduledFor: z.string().datetime().nullable().optional(),
});

const uploadBroadcastMediaSchema = z.object({
  mediaType: z.enum(['photo', 'video', 'document']),
  filename: z.string().trim().min(1).max(140),
  mimeType: z.string().trim().min(3).max(120),
  base64Data: z.string().min(16),
});

const userPermsUpdateSchema = z.object({
  canBroadcastGroups: z.boolean().optional(),
  canBroadcastChannels: z.boolean().optional(),
  canConnectDestinations: z.boolean().optional(),
  dailyBroadcastLimit: z.number().int().min(0).max(500).optional(),
  maxRecipientsPerJob: z.number().int().min(1).max(1000).optional(),
  maxDestinations: z.number().int().min(1).max(500).optional(),
});

const reportResolveSchema = z.object({
  status: z.enum(['open', 'investigating', 'resolved', 'dismissed']),
  resolutionNote: z.string().max(1000).optional(),
});

const maintenanceSchema = z.object({
  enabled: z.boolean(),
  message: z.string().max(400).default(''),
});

async function assertJobAccess(
  jobId: number,
  profile: { uid: string; role: string }
): Promise<{ ok: true; job: typeof broadcastJobs.$inferSelect } | { ok: false; status: number; error: string }> {
  const rows = await db.select().from(broadcastJobs).where(eq(broadcastJobs.id, jobId)).limit(1);
  if (rows.length === 0) {
    return { ok: false, status: 404, error: 'Broadcast job not found.' };
  }
  const job = rows[0];
  if (profile.role !== 'admin' && job.createdByUid !== profile.uid) {
    return {
      ok: false,
      status: 403,
      error: 'You are not authorized to access or control another user’s broadcast job.',
    };
  }
  return { ok: true, job };
}

export function registerPlatformRoutes(app: express.Express) {
  const mutationLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 45,
    keyPrefix: 'mutation',
  });

  // ============================================================
  // System Status (Maintenance Mode)
  // ============================================================
  app.get('/api/system/status', async (_req, res) => {
    const maintenanceMode = await getMaintenanceMode();
    res.json({ ok: true, maintenanceMode });
  });

  // ============================================================
  // Group Comparison (Side-by-Side Real Verified Data)
  // ============================================================
  app.get('/api/groups/compare', async (req, res) => {
    const rawIds = typeof req.query.ids === 'string' ? req.query.ids : '';
    const ids = rawIds
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isInteger(n) && n > 0)
      .slice(0, 4);

    if (ids.length < 2) {
      res.status(400).json({ error: 'Select at least 2 verified group IDs to compare.' });
      return;
    }

    try {
      const groupRows = await db
        .select()
        .from(groups)
        .where(and(inArray(groups.id, ids), eq(groups.isActive, true)));

      const badgeCounts = await db
        .select({
          groupId: achievements.groupId,
          cnt: sql<number>`count(*)::int`,
        })
        .from(achievements)
        .where(inArray(achievements.groupId, ids))
        .groupBy(achievements.groupId);

      const badgeMap = new Map(badgeCounts.map((b) => [b.groupId, b.cnt]));

      const compared = groupRows.map((g) => {
        const xpInfo = computeGroupXpAndLevel({
          allTimeScore: Number(g.allTimeScore),
          totalVerifiedEvents: g.totalVerifiedEvents,
          totalVerifiedJoins: g.totalVerifiedJoins,
          memberCount: g.memberCount,
        });
        return {
          id: g.id,
          title: g.title,
          username: g.username,
          telegramChatId: g.telegramChatId,
          countryCode: g.countryCode,
          category: g.category,
          memberCount: g.memberCount,
          baselineMemberCount: g.baselineMemberCount,
          netGrowth: g.totalVerifiedJoins - g.totalVerifiedLeaves,
          allTimeScore: Number(g.allTimeScore),
          allTimeRank: g.allTimeRank,
          previousAllTimeRank: g.previousAllTimeRank,
          trophyTier: getTrophyTier(g.allTimeRank),
          xp: xpInfo.xp,
          level: xpInfo.level,
          levelProgressPct: xpInfo.levelProgressPct,
          totalVerifiedEvents: g.totalVerifiedEvents,
          totalVerifiedJoins: g.totalVerifiedJoins,
          totalVerifiedLeaves: g.totalVerifiedLeaves,
          botStatus: g.botStatus,
          achievementsCount: badgeMap.get(g.id) ?? 0,
          lastEventAt: g.lastEventAt,
        };
      });

      res.json({ groups: compared });
    } catch (err) {
      console.error('Group compare failed:', err);
      res.status(500).json({ error: 'Unable to compare groups.' });
    }
  });

  // ============================================================
  // Group Management, Health Checker, Settings, Disconnect & Reports
  // ============================================================
  app.get('/api/groups/:id/management', optionalAuth, async (req: AuthRequest, res) => {
    const groupId = Number(req.params.id);
    if (!Number.isInteger(groupId) || groupId <= 0) {
      res.status(400).json({ error: 'Invalid group ID.' });
      return;
    }

    try {
      const groupRows = await db.select().from(groups).where(eq(groups.id, groupId)).limit(1);
      if (groupRows.length === 0) {
        res.status(404).json({ error: 'Group not found.' });
        return;
      }
      const group = groupRows[0];
      await syncGroupXpAndAchievements(group.id);

      const [settings, health, badgeRows, modLogs] = await Promise.all([
        getOrCreateGroupSettings(group.id),
        computeGroupHealth(group),
        db
          .select()
          .from(achievements)
          .where(eq(achievements.groupId, group.id))
          .orderBy(desc(achievements.unlockedAt)),
        db
          .select()
          .from(auditLogs)
          .where(and(eq(auditLogs.targetType, 'group'), eq(auditLogs.targetId, String(group.id))))
          .orderBy(desc(auditLogs.createdAt))
          .limit(30),
      ]);

      const canManage = Boolean(
        req.profile &&
          (req.profile.role === 'admin' || group.registeredByUid === req.profile.uid)
      );

      const xpInfo = computeGroupXpAndLevel({
        allTimeScore: Number(group.allTimeScore),
        totalVerifiedEvents: group.totalVerifiedEvents,
        totalVerifiedJoins: group.totalVerifiedJoins,
        memberCount: group.memberCount,
      });

      res.json({
        canManage,
        xpInfo,
        trophyTier: getTrophyTier(group.allTimeRank),
        countryCode: group.countryCode,
        category: group.category,
        permissions: {
          canPinMessages: group.canPinMessages,
          canDeleteMessages: group.canDeleteMessages,
          canRestrictMembers: group.canRestrictMembers,
        },
        settings,
        health,
        achievements: badgeRows,
        adminLogs: canManage ? modLogs : [],
      });
    } catch (err) {
      console.error('Group management load failed:', err);
      res.status(500).json({ error: 'Unable to load group management data.' });
    }
  });

  app.patch(
    '/api/groups/:id/settings',
    requireAuth,
    mutationLimiter,
    async (req: AuthRequest, res) => {
      const groupId = Number(req.params.id);
      if (!Number.isInteger(groupId) || groupId <= 0) {
        res.status(400).json({ error: 'Invalid group ID.' });
        return;
      }

      const parsed = groupSettingsSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid settings.' });
        return;
      }

      try {
        const rows = await db.select().from(groups).where(eq(groups.id, groupId)).limit(1);
        if (rows.length === 0) {
          res.status(404).json({ error: 'Group not found.' });
          return;
        }
        const group = rows[0];
        if (req.profile!.role !== 'admin' && group.registeredByUid !== req.profile!.uid) {
          res.status(403).json({
            error: 'Only the group owner or a platform administrator can modify group settings.',
          });
          return;
        }

        const { countryCode, category, ...modSettings } = parsed.data;
        if (countryCode !== undefined || category !== undefined) {
          await db
            .update(groups)
            .set({
              ...(countryCode !== undefined
                ? { countryCode: countryCode === '' ? null : countryCode }
                : {}),
              ...(category !== undefined ? { category } : {}),
              updatedAt: new Date(),
            })
            .where(eq(groups.id, groupId));
        }

        const updatedSettings = await updateGroupSettings(groupId, modSettings, req.profile!.uid);

        await writeAuditLog({
          actorUid: req.profile!.uid,
          actorEmail: req.profile!.email,
          action: 'group_settings_updated',
          targetType: 'group',
          targetId: String(groupId),
          status: 'success',
          details: { countryCode, category, ...modSettings },
          ipAddress: getClientIp(req),
        });

        res.json({ ok: true, settings: updatedSettings });
      } catch (err) {
        console.error('Update group settings failed:', err);
        res.status(500).json({ error: 'Unable to save group settings.' });
      }
    }
  );

  app.post(
    '/api/groups/:id/disconnect',
    requireAuth,
    mutationLimiter,
    async (req: AuthRequest, res) => {
      const groupId = Number(req.params.id);
      if (!Number.isInteger(groupId) || groupId <= 0) {
        res.status(400).json({ error: 'Invalid group ID.' });
        return;
      }

      try {
        const rows = await db.select().from(groups).where(eq(groups.id, groupId)).limit(1);
        if (rows.length === 0) {
          res.status(404).json({ error: 'Group not found.' });
          return;
        }
        const group = rows[0];
        if (req.profile!.role !== 'admin' && group.registeredByUid !== req.profile!.uid) {
          res.status(403).json({
            error: 'Only the group owner or a platform administrator can disconnect this group.',
          });
          return;
        }

        const [updated] = await db
          .update(groups)
          .set({ isActive: false, updatedAt: new Date() })
          .where(eq(groups.id, groupId))
          .returning();

        await writeAuditLog({
          actorUid: req.profile!.uid,
          actorEmail: req.profile!.email,
          action: 'group_disconnected',
          targetType: 'group',
          targetId: String(groupId),
          status: 'success',
          details: { telegramChatId: group.telegramChatId, title: group.title },
          ipAddress: getClientIp(req),
        });

        res.json({ ok: true, group: updated });
      } catch (err) {
        console.error('Disconnect group failed:', err);
        res.status(500).json({ error: 'Unable to disconnect group.' });
      }
    }
  );

  app.post(
    '/api/groups/:id/report',
    requireAuth,
    mutationLimiter,
    async (req: AuthRequest, res) => {
      const groupId = Number(req.params.id);
      if (!Number.isInteger(groupId) || groupId <= 0) {
        res.status(400).json({ error: 'Invalid group ID.' });
        return;
      }
      const parsed = reportGroupSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid report payload.' });
        return;
      }

      try {
        const exists = await db.select({ id: groups.id, title: groups.title }).from(groups).where(eq(groups.id, groupId)).limit(1);
        if (exists.length === 0) {
          res.status(404).json({ error: 'Group not found.' });
          return;
        }

        const report = await submitGroupReport({
          groupId,
          reporterUid: req.profile!.uid,
          reporterEmail: req.profile!.email,
          reason: parsed.data.reason,
          details: parsed.data.details,
        });

        await writeAuditLog({
          actorUid: req.profile!.uid,
          actorEmail: req.profile!.email,
          action: 'group_reported',
          targetType: 'group',
          targetId: String(groupId),
          status: 'success',
          details: { reportId: report.id, reason: parsed.data.reason },
          ipAddress: getClientIp(req),
        });

        res.status(201).json({ ok: true, report });
      } catch (err) {
        console.error('Submit group report failed:', err);
        res.status(500).json({ error: 'Unable to submit report.' });
      }
    }
  );

  // ============================================================
  // Direct Channel Connection, Directory, Details, Verify & Disconnect
  // ============================================================
  app.get('/api/channels', optionalAuth, async (req: AuthRequest, res) => {
    try {
      const mineOnly = req.query.mine === 'true';
      if (mineOnly && !req.profile) {
        res.status(401).json({ error: 'Sign in to view your connected channels.' });
        return;
      }
      const rows = await db
        .select()
        .from(channels)
        .where(
          mineOnly
            ? req.profile!.role === 'admin'
              ? undefined
              : eq(channels.registeredByUid, req.profile!.uid)
            : eq(channels.isActive, true)
        )
        .orderBy(desc(channels.isActive), desc(channels.memberCount), channels.id);

      res.json({ channels: rows });
    } catch (err) {
      console.error('List channels failed:', err);
      res.status(500).json({ error: 'Unable to load channels.' });
    }
  });

  app.get('/api/channels/:id', optionalAuth, async (req: AuthRequest, res) => {
    const channelId = Number(req.params.id);
    if (!Number.isInteger(channelId) || channelId <= 0) {
      res.status(400).json({ error: 'Invalid channel ID.' });
      return;
    }

    try {
      const rows = await db.select().from(channels).where(eq(channels.id, channelId)).limit(1);
      if (rows.length === 0) {
        res.status(404).json({ error: 'Channel not found.' });
        return;
      }
      const channel = rows[0];
      const canManage = Boolean(
        req.profile &&
          (req.profile.role === 'admin' || channel.registeredByUid === req.profile.uid)
      );

      const recentDeliveries = canManage
        ? await db
            .select({
              id: broadcastRecipients.id,
              jobId: broadcastRecipients.jobId,
              status: broadcastRecipients.status,
              telegramMessageId: broadcastRecipients.telegramMessageId,
              pinned: broadcastRecipients.pinned,
              errorMessage: broadcastRecipients.errorMessage,
              sentAt: broadcastRecipients.sentAt,
              createdAt: broadcastRecipients.createdAt,
              jobTitle: broadcastJobs.title,
              dryRun: broadcastJobs.dryRun,
              messageType: broadcastJobs.messageType,
            })
            .from(broadcastRecipients)
            .innerJoin(broadcastJobs, eq(broadcastRecipients.jobId, broadcastJobs.id))
            .where(
              and(
                eq(broadcastRecipients.destinationType, 'channel'),
                eq(broadcastRecipients.telegramChatId, channel.telegramChatId)
              )
            )
            .orderBy(desc(broadcastRecipients.createdAt))
            .limit(30)
        : [];

      res.json({ channel, canManage, recentDeliveries });
    } catch (err) {
      console.error('Channel detail load failed:', err);
      res.status(500).json({ error: 'Unable to load channel details.' });
    }
  });

  app.post(
    '/api/channels/connect',
    requireAuth,
    mutationLimiter,
    async (req: AuthRequest, res) => {
      const parsed = connectChannelSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid channel ID or @username.' });
        return;
      }

      try {
        if (req.profile!.role !== 'admin') {
          const perms = await getOrCreateUserPermissions(req.profile!.uid);
          if (!perms.canConnectDestinations) {
            res.status(403).json({ error: 'Connecting new destinations is disabled for your account.' });
            return;
          }
          const ownedCount = await db
            .select({ cnt: sql<number>`count(*)::int` })
            .from(channels)
            .where(eq(channels.registeredByUid, req.profile!.uid));
          if (Number(ownedCount[0]?.cnt || 0) >= perms.maxDestinations) {
            res.status(403).json({
              error: `Destination limit reached (${perms.maxDestinations}). Disconnect an unused channel first.`,
            });
            return;
          }
        }

        const result = await registerAuthorizedChannel(
          parsed.data.channelIdentifier,
          req.profile!.uid
        );
        if (!result.ok) {
          res.status(400).json({ error: result.error });
          return;
        }

        if (parsed.data.countryCode !== undefined || parsed.data.category !== undefined) {
          await db
            .update(channels)
            .set({
              ...(parsed.data.countryCode !== undefined
                ? { countryCode: parsed.data.countryCode === '' ? null : parsed.data.countryCode }
                : {}),
              ...(parsed.data.category !== undefined ? { category: parsed.data.category } : {}),
              updatedAt: new Date(),
            })
            .where(eq(channels.id, result.channel.id));
        }

        await createNotification({
          userUid: req.profile!.uid,
          type: 'connection',
          title: 'Channel Verified & Connected',
          message: `"${result.channel.title}" verified with Post Messages permission (${result.channel.memberCount} subscribers).`,
          linkPath: `/channels/${result.channel.id}`,
        });

        res.status(201).json({ ok: true, channel: result.channel });
      } catch (err) {
        console.error('Connect channel failed:', err);
        res.status(500).json({ error: 'Unable to verify and connect channel.' });
      }
    }
  );

  app.post(
    '/api/channels/:id/verify',
    requireAuth,
    mutationLimiter,
    async (req: AuthRequest, res) => {
      const channelId = Number(req.params.id);
      if (!Number.isInteger(channelId) || channelId <= 0) {
        res.status(400).json({ error: 'Invalid channel ID.' });
        return;
      }

      const rows = await db.select().from(channels).where(eq(channels.id, channelId)).limit(1);
      if (rows.length === 0) {
        res.status(404).json({ error: 'Channel not found.' });
        return;
      }
      if (req.profile!.role !== 'admin' && rows[0].registeredByUid !== req.profile!.uid) {
        res.status(403).json({ error: 'Only the channel owner or an admin can verify this channel.' });
        return;
      }

      const result = await syncChannelStatus(channelId);
      if (!result.ok) {
        res.status(400).json({ error: result.error });
        return;
      }
      res.json(result);
    }
  );

  app.patch(
    '/api/channels/:id/settings',
    requireAuth,
    mutationLimiter,
    async (req: AuthRequest, res) => {
      const channelId = Number(req.params.id);
      if (!Number.isInteger(channelId) || channelId <= 0) {
        res.status(400).json({ error: 'Invalid channel ID.' });
        return;
      }
      const schema = z.object({
        countryCode: z.string().trim().regex(/^[A-Z]{2}$/).nullable().or(z.literal('')).optional(),
        category: z.string().trim().min(2).max(40).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid channel settings.' });
        return;
      }

      const rows = await db.select().from(channels).where(eq(channels.id, channelId)).limit(1);
      if (rows.length === 0) {
        res.status(404).json({ error: 'Channel not found.' });
        return;
      }
      if (req.profile!.role !== 'admin' && rows[0].registeredByUid !== req.profile!.uid) {
        res.status(403).json({ error: 'Not authorized to modify this channel.' });
        return;
      }

      const [updated] = await db
        .update(channels)
        .set({
          ...(parsed.data.countryCode !== undefined
            ? { countryCode: parsed.data.countryCode === '' ? null : parsed.data.countryCode }
            : {}),
          ...(parsed.data.category !== undefined ? { category: parsed.data.category } : {}),
          updatedAt: new Date(),
        })
        .where(eq(channels.id, channelId))
        .returning();

      res.json({ ok: true, channel: updated });
    }
  );

  app.post(
    '/api/channels/:id/disconnect',
    requireAuth,
    mutationLimiter,
    async (req: AuthRequest, res) => {
      const channelId = Number(req.params.id);
      if (!Number.isInteger(channelId) || channelId <= 0) {
        res.status(400).json({ error: 'Invalid channel ID.' });
        return;
      }

      const rows = await db.select().from(channels).where(eq(channels.id, channelId)).limit(1);
      if (rows.length === 0) {
        res.status(404).json({ error: 'Channel not found.' });
        return;
      }
      if (req.profile!.role !== 'admin' && rows[0].registeredByUid !== req.profile!.uid) {
        res.status(403).json({ error: 'Only the channel owner or an admin can disconnect this channel.' });
        return;
      }

      const [updated] = await db
        .update(channels)
        .set({ isActive: false, isAuthorized: false, updatedAt: new Date() })
        .where(eq(channels.id, channelId))
        .returning();

      await writeAuditLog({
        actorUid: req.profile!.uid,
        actorEmail: req.profile!.email,
        action: 'channel_disconnected',
        targetType: 'channel',
        targetId: String(channelId),
        status: 'success',
        details: { telegramChatId: rows[0].telegramChatId, title: rows[0].title },
        ipAddress: getClientIp(req),
      });

      res.json({ ok: true, channel: updated });
    }
  );

  // Live detected destinations from recent my_chat_member updates
  app.get('/api/telegram/detected-destinations', requireAuth, async (req, res) => {
    const type =
      req.query.type === 'group' || req.query.type === 'channel' ? req.query.type : undefined;
    res.json({ destinations: getRecentlyDetectedDestinations(type) });
  });

  // ============================================================
  // User-Scoped Broadcast Center API (Eligible Users & Admins)
  // ============================================================
  app.get('/api/broadcast/overview', requireAuth, async (req: AuthRequest, res) => {
    try {
      const isAdmin = req.profile!.role === 'admin';
      const ownerScope = isAdmin ? undefined : req.profile!.uid;
      const [stats, destinations, jobs, permissions, usedToday, usersCountRows] = await Promise.all([
        getBroadcastStats(ownerScope),
        listRegisteredDestinations(ownerScope),
        listBroadcastJobs(50, ownerScope),
        getOrCreateUserPermissions(req.profile!.uid),
        countUserBroadcastJobsToday(req.profile!.uid),
        isAdmin
          ? db
              .select({ count: sql<number>`count(*)::int` })
              .from(telegramUsers)
              .where(eq(telegramUsers.isBlocked, false))
          : Promise.resolve([{ count: 0 }]),
      ]);

      res.json({
        scope: isAdmin ? 'platform_admin' : 'user_owned',
        permissions,
        usedToday,
        stats,
        groups: destinations.groups,
        channels: destinations.channels,
        usersCount: usersCountRows[0]?.count ?? 0,
        jobs,
      });
    } catch (err) {
      console.error('User broadcast overview failed:', err);
      res.status(500).json({ error: 'Unable to load Broadcast Center.' });
    }
  });

  app.post(
    '/api/broadcast/upload',
    requireAuth,
    mutationLimiter,
    express.json({ limit: '22mb' }),
    async (req: AuthRequest, res) => {
      const parsed = uploadBroadcastMediaSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid media upload payload.' });
        return;
      }
      try {
        const saved = await saveUploadedBroadcastMedia(parsed.data);
        if (!saved.ok) {
          res.status(400).json({ error: saved.error });
          return;
        }
        res.status(201).json({
          mediaSource: 'upload',
          mediaRef: saved.mediaRef,
          filename: saved.filename,
          mimeType: saved.mimeType,
          byteLength: saved.byteLength,
        });
      } catch (err) {
        console.error('User broadcast upload failed:', err);
        res.status(500).json({ error: 'Unable to store uploaded media.' });
      }
    }
  );

  app.get('/api/broadcast/jobs', requireAuth, async (req: AuthRequest, res) => {
    try {
      const isAdmin = req.profile!.role === 'admin';
      const ownerScope = isAdmin ? undefined : req.profile!.uid;
      const rawLimit = Number(req.query.limit);
      const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 100) : 50;
      const jobs = await listBroadcastJobs(limit, ownerScope);
      res.json({ jobs });
    } catch (err) {
      console.error('List user broadcast jobs failed:', err);
      res.status(500).json({ error: 'Unable to load broadcast jobs.' });
    }
  });

  app.post(
    '/api/broadcast/jobs',
    requireAuth,
    mutationLimiter,
    async (req: AuthRequest, res) => {
      const parsed = userBroadcastJobSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid broadcast payload.' });
        return;
      }

      const isAdmin = req.profile!.role === 'admin';
      if (parsed.data.targetType === 'user' && !isAdmin) {
        res.status(403).json({ error: 'Only platform administrators can create User Broadcasts.' });
        return;
      }
      const scheduledFor = parsed.data.scheduledFor ? new Date(parsed.data.scheduledFor) : null;
      if (scheduledFor && Number.isNaN(scheduledFor.getTime())) {
        res.status(400).json({ error: 'Invalid scheduledFor date.' });
        return;
      }

      const created = await createBroadcastJob({
        title: parsed.data.title,
        targetType: parsed.data.targetType,
        selectionMode: parsed.data.selectionMode,
        destinationIds: parsed.data.destinationIds,
        messageType: parsed.data.messageType,
        textContent: parsed.data.textContent,
        mediaSource: parsed.data.mediaSource ?? null,
        mediaRef: parsed.data.mediaRef ?? null,
        mediaFilename: parsed.data.mediaFilename ?? null,
        mediaMimeType: parsed.data.mediaMimeType ?? null,
        inlineButtons: parsed.data.inlineButtons,
        pinMessage: parsed.data.pinMessage,
        dryRun: parsed.data.dryRun,
        scheduledFor,
        createdByUid: req.profile!.uid,
        enforceOwnerScopeUid: isAdmin ? null : req.profile!.uid,
        source: 'dashboard',
      });

      if (!created.ok) {
        res.status(400).json({ error: created.error });
        return;
      }

      res.status(201).json(created);
    }
  );

  app.get('/api/broadcast/jobs/:id', requireAuth, async (req: AuthRequest, res) => {
    const jobId = Number(req.params.id);
    if (!Number.isInteger(jobId) || jobId <= 0) {
      res.status(400).json({ error: 'Invalid job ID.' });
      return;
    }
    const check = await assertJobAccess(jobId, req.profile!);
    if (!check.ok) {
      res.status(check.status).json({ error: check.error });
      return;
    }
    const detail = await getBroadcastJobDetail(jobId);
    res.json(detail);
  });

  app.post(
    '/api/broadcast/jobs/:id/confirm',
    requireAuth,
    mutationLimiter,
    async (req: AuthRequest, res) => {
      const jobId = Number(req.params.id);
      if (!Number.isInteger(jobId) || jobId <= 0) {
        res.status(400).json({ error: 'Invalid job ID.' });
        return;
      }
      const check = await assertJobAccess(jobId, req.profile!);
      if (!check.ok) {
        res.status(check.status).json({ error: check.error });
        return;
      }

      const dryRunOverride =
        typeof req.body?.dryRun === 'boolean' ? req.body.dryRun : undefined;

      const result = await confirmAndStartBroadcastJob(jobId, {
        dryRunOverride,
        actorUid: req.profile!.uid,
        actorEmail: req.profile!.email,
      });
      if (!result.ok) {
        res.status(400).json({ error: result.error });
        return;
      }
      res.json({ ok: true, job: result.job });
    }
  );

  app.post('/api/broadcast/jobs/:id/pause', requireAuth, async (req: AuthRequest, res) => {
    const jobId = Number(req.params.id);
    const check = await assertJobAccess(jobId, req.profile!);
    if (!check.ok) {
      res.status(check.status).json({ error: check.error });
      return;
    }
    const result = await pauseBroadcastJob(jobId);
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    res.json({ ok: true, job: result.job });
  });

  app.post('/api/broadcast/jobs/:id/resume', requireAuth, async (req: AuthRequest, res) => {
    const jobId = Number(req.params.id);
    const check = await assertJobAccess(jobId, req.profile!);
    if (!check.ok) {
      res.status(check.status).json({ error: check.error });
      return;
    }
    const result = await resumeBroadcastJob(jobId);
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    res.json({ ok: true, job: result.job });
  });

  app.post('/api/broadcast/jobs/:id/stop', requireAuth, async (req: AuthRequest, res) => {
    const jobId = Number(req.params.id);
    const check = await assertJobAccess(jobId, req.profile!);
    if (!check.ok) {
      res.status(check.status).json({ error: check.error });
      return;
    }
    const result = await stopBroadcastJob(jobId);
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    res.json({ ok: true, job: result.job });
  });

  app.post('/api/broadcast/jobs/:id/cancel', requireAuth, async (req: AuthRequest, res) => {
    const jobId = Number(req.params.id);
    const check = await assertJobAccess(jobId, req.profile!);
    if (!check.ok) {
      res.status(check.status).json({ error: check.error });
      return;
    }
    const result = await cancelBroadcastJob(jobId);
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    res.json({ ok: true, job: result.job });
  });

  app.post('/api/broadcast/jobs/:id/pin', requireAuth, async (req: AuthRequest, res) => {
    const jobId = Number(req.params.id);
    const check = await assertJobAccess(jobId, req.profile!);
    if (!check.ok) {
      res.status(check.status).json({ error: check.error });
      return;
    }
    const result = await pinBroadcastJobMessages(jobId);
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    res.json(result);
  });

  app.post('/api/broadcast/jobs/:id/retry', requireAuth, mutationLimiter, async (req: AuthRequest, res) => {
    const jobId = Number(req.params.id);
    const check = await assertJobAccess(jobId, req.profile!);
    if (!check.ok) {
      res.status(check.status).json({ error: check.error });
      return;
    }
    const result = await retryFailedBroadcastRecipients(jobId, {
      uid: req.profile!.uid,
      email: req.profile!.email,
    });
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    res.json(result);
  });

  app.get('/api/broadcast/jobs/:id/export', requireAuth, async (req: AuthRequest, res) => {
    const jobId = Number(req.params.id);
    if (!Number.isInteger(jobId) || jobId <= 0) {
      res.status(400).json({ error: 'Invalid job ID.' });
      return;
    }
    const check = await assertJobAccess(jobId, req.profile!);
    if (!check.ok) {
      res.status(check.status).json({ error: check.error });
      return;
    }
    const detail = await getBroadcastJobDetail(jobId);
    if (!detail) {
      res.status(404).json({ error: 'Broadcast job not found.' });
      return;
    }

    const header = [
      'job_id',
      'target_type',
      'dry_run',
      'destination_title',
      'telegram_chat_id',
      'status',
      'telegram_message_id',
      'pinned',
      'pin_error',
      'error_code',
      'error_message',
      'retry_count',
      'sent_at',
    ].join(',');

    const lines = detail.recipients.map((r) =>
      [
        detail.job.id,
        detail.job.targetType,
        detail.job.dryRun,
        r.destinationTitle,
        r.telegramChatId,
        r.status,
        r.telegramMessageId ?? '',
        r.pinned,
        r.pinError ?? '',
        r.errorCode ?? '',
        r.errorMessage ?? '',
        r.retryCount,
        r.sentAt ? new Date(r.sentAt).toISOString() : '',
      ]
        .map(escapeCsvCell)
        .join(',')
    );

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="broadcast-job-${detail.job.id}-report.csv"`
    );
    res.send([header, ...lines].join('\n'));
  });

  // ============================================================
  // User Dashboard & Notification Center
  // ============================================================
  app.get('/api/user/dashboard', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.profile!.uid;
      const isAdmin = req.profile!.role === 'admin';

      const botActor: BotActor = {
        uid,
        email: req.profile!.email,
        telegramUserId: req.profile!.telegramUserId ?? null,
        isAdmin,
      };

      const [myGroups, myChannels, myJobs, myPermissions, usedToday, notifData, myBots] =
        await Promise.all([
          db
            .select()
            .from(groups)
            .where(isAdmin ? undefined : eq(groups.registeredByUid, uid))
            .orderBy(desc(groups.allTimeScore), desc(groups.memberCount)),
          db
            .select()
            .from(channels)
            .where(isAdmin ? undefined : eq(channels.registeredByUid, uid))
            .orderBy(desc(channels.memberCount)),
          listBroadcastJobs(20, isAdmin ? undefined : uid),
          getOrCreateUserPermissions(uid),
          countUserBroadcastJobsToday(uid),
          listUserNotifications(uid, 20),
          listBotsForActor(botActor),
        ]);

      const groupIds = myGroups.map((g) => g.id);
      const myAchievements =
        groupIds.length > 0
          ? await db
              .select({
                id: achievements.id,
                groupId: achievements.groupId,
                groupTitle: groups.title,
                badgeKey: achievements.badgeKey,
                title: achievements.title,
                description: achievements.description,
                tier: achievements.tier,
                unlockedAt: achievements.unlockedAt,
              })
              .from(achievements)
              .innerJoin(groups, eq(achievements.groupId, groups.id))
              .where(inArray(achievements.groupId, groupIds))
              .orderBy(desc(achievements.unlockedAt))
          : [];

      const totalPoints = myGroups.reduce((s, g) => s + Number(g.allTimeScore), 0);
      const totalXp = myGroups.reduce((s, g) => s + g.xp, 0);
      const totalMembers =
        myGroups.reduce((s, g) => s + g.memberCount, 0) +
        myChannels.reduce((s, c) => s + c.memberCount, 0);
      const rankedGroups = myGroups.filter((g) => g.allTimeRank !== null);
      const bestRank =
        rankedGroups.length > 0
          ? Math.min(...rankedGroups.map((g) => g.allTimeRank as number))
          : null;

      res.json({
        profile: req.profile,
        summary: {
          myGroupsCount: myGroups.length,
          myChannelsCount: myChannels.length,
          connectedBotsCount: myBots.length,
          totalPoints: Math.round(totalPoints * 100) / 100,
          totalXp,
          bestRank,
          trophyTier: getTrophyTier(bestRank),
          totalMembers,
          totalBroadcasts: myJobs.length,
          achievementsCount: myAchievements.length,
        },
        permissions: myPermissions,
        usedToday,
        groups: myGroups.map((g) => ({
          ...g,
          allTimeScore: Number(g.allTimeScore),
          trophyTier: getTrophyTier(g.allTimeRank),
        })),
        channels: myChannels,
        connectedBots: myBots,
        achievements: myAchievements,
        recentBroadcasts: myJobs,
        notifications: notifData,
      });
    } catch (err) {
      console.error('User dashboard load failed:', err);
      res.status(500).json({ error: 'Unable to load user dashboard.' });
    }
  });

  app.get('/api/notifications', requireAuth, async (req: AuthRequest, res) => {
    try {
      const data = await listUserNotifications(req.profile!.uid, 50);
      res.json(data);
    } catch (err) {
      console.error('Notifications fetch failed:', err);
      res.status(500).json({ error: 'Unable to load notifications.' });
    }
  });

  app.post('/api/notifications/:id/read', requireAuth, async (req: AuthRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid notification ID.' });
      return;
    }
    await markNotificationRead(req.profile!.uid, id);
    res.json({ ok: true });
  });

  app.post('/api/notifications/read-all', requireAuth, async (req: AuthRequest, res) => {
    await markAllNotificationsRead(req.profile!.uid);
    res.json({ ok: true });
  });

  // ============================================================
  // Comprehensive Analytics Summary (Date Filtered, DB-Backed)
  // ============================================================
  app.get('/api/analytics/summary', async (req, res) => {
    const fromDate =
      typeof req.query.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.from)
        ? req.query.from
        : null;
    const toDate =
      typeof req.query.to === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.to)
        ? req.query.to
        : null;

    try {
      const dateConditions = [];
      if (fromDate) dateConditions.push(gte(dailyScores.scoreDate, fromDate));
      if (toDate) dateConditions.push(lte(dailyScores.scoreDate, toDate));

      const [
        groupRows,
        channelRows,
        broadcastStats,
        dailySeries,
        userCountRes,
        botStatsRes,
      ] = await Promise.all([
        db
          .select()
          .from(groups)
          .where(eq(groups.isActive, true))
          .orderBy(desc(groups.allTimeScore), desc(groups.memberCount)),
        db.select().from(channels).where(eq(channels.isActive, true)),
        getBroadcastStats(),
        db
          .select({
            date: dailyScores.scoreDate,
            totalScore: sql<string>`coalesce(sum(${dailyScores.totalScore}), 0)`,
            messages: sql<number>`coalesce(sum(${dailyScores.messageCount}), 0)::int`,
            activeParticipants: sql<number>`coalesce(sum(${dailyScores.activeParticipants}), 0)::int`,
            joins: sql<number>`coalesce(sum(${dailyScores.verifiedJoins}), 0)::int`,
            leaves: sql<number>`coalesce(sum(${dailyScores.verifiedLeaves}), 0)::int`,
            spamBlocked: sql<number>`coalesce(sum(${dailyScores.rejectedSpamCount}), 0)::int`,
          })
          .from(dailyScores)
          .where(dateConditions.length > 0 ? and(...dateConditions) : undefined)
          .groupBy(dailyScores.scoreDate)
          .orderBy(desc(dailyScores.scoreDate))
          .limit(90),
        db.select({ cnt: sql<number>`count(*)::int` }).from(profiles),
        db
          .select({
            cnt: sql<number>`count(*)::int`,
            deliveries: sql<number>`coalesce(sum(${connectedBots.totalDeliveries}), 0)::int`,
          })
          .from(connectedBots)
          .where(eq(connectedBots.isActive, true)),
      ]);

      const verifiedGroupMembers = groupRows.reduce((s, g) => s + g.memberCount, 0);
      const verifiedChannelSubscribers = channelRows.reduce((s, c) => s + c.memberCount, 0);

      res.json({
        filters: { from: fromDate, to: toDate },
        kpis: {
          totalVerifiedGroups: groupRows.length,
          totalVerifiedChannels: channelRows.length,
          connectedBotsCount: botStatsRes[0]?.cnt ?? 0,
          botBroadcastDeliveries: botStatsRes[0]?.deliveries ?? 0,
          verifiedMembers: verifiedGroupMembers + verifiedChannelSubscribers,
          verifiedGroupMembers,
          verifiedChannelSubscribers,
          registeredUsers: userCountRes[0]?.cnt ?? 0,
          broadcastSent: broadcastStats.overall.sentDeliveries,
          broadcastFailed: broadcastStats.overall.failedDeliveries,
          broadcastJobsTotal: broadcastStats.overall.totalJobs,
        },
        broadcastStats,
        dailySeries: dailySeries.reverse().map((d) => ({
          date: d.date,
          totalScore: Number(d.totalScore),
          messages: d.messages,
          activeParticipants: d.activeParticipants,
          joins: d.joins,
          leaves: d.leaves,
          netGrowth: d.joins - d.leaves,
          spamBlocked: d.spamBlocked,
        })),
        groupPerformance: groupRows.slice(0, 25).map((g) => ({
          id: g.id,
          title: g.title,
          username: g.username,
          countryCode: g.countryCode,
          rank: g.allTimeRank,
          previousRank: g.previousAllTimeRank,
          rankDelta:
            g.allTimeRank !== null && g.previousAllTimeRank !== null
              ? g.previousAllTimeRank - g.allTimeRank
              : 0,
          memberCount: g.memberCount,
          allTimeScore: Number(g.allTimeScore),
          xp: g.xp,
          level: g.level,
          totalVerifiedEvents: g.totalVerifiedEvents,
          netGrowth: g.totalVerifiedJoins - g.totalVerifiedLeaves,
          botStatus: g.botStatus,
        })),
      });
    } catch (err) {
      console.error('Analytics summary failed:', err);
      res.status(500).json({ error: 'Unable to load analytics summary.' });
    }
  });

  // ============================================================
  // Enhanced Admin Panel APIs (Strictly Protected by requireAuth + requireAdmin)
  // ============================================================
  app.get('/api/admin/overview', requireAuth, requireAdmin, async (_req, res) => {
    try {
      const dbStart = Date.now();
      const [
        usersCnt,
        groupsCnt,
        channelsCnt,
        botsCnt,
        openReportsCnt,
        bStats,
        maintenanceMode,
        integration,
      ] = await Promise.all([
        db.select({ cnt: sql<number>`count(*)::int` }).from(profiles),
        db.select({ cnt: sql<number>`count(*)::int` }).from(groups),
        db.select({ cnt: sql<number>`count(*)::int` }).from(channels),
        db.select({ cnt: sql<number>`count(*)::int` }).from(connectedBots),
        db
          .select({ cnt: sql<number>`count(*)::int` })
          .from(groupReports)
          .where(inArray(groupReports.status, ['open', 'investigating'])),
        getBroadcastStats(),
        getMaintenanceMode(true),
        getIntegrationStatus(false),
      ]);
      const dbLatencyMs = Date.now() - dbStart;

      res.json({
        counts: {
          users: usersCnt[0]?.cnt ?? 0,
          groups: groupsCnt[0]?.cnt ?? 0,
          channels: channelsCnt[0]?.cnt ?? 0,
          connectedBots: botsCnt[0]?.cnt ?? 0,
          openReports: openReportsCnt[0]?.cnt ?? 0,
          broadcastJobs: bStats.overall.totalJobs,
          broadcastSent: bStats.overall.sentDeliveries,
          broadcastFailed: bStats.overall.failedDeliveries,
        },
        systemHealth: {
          databaseOk: true,
          dbLatencyMs,
          uptimeSeconds: Math.round(process.uptime()),
          memoryMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
          nodeVersion: process.version,
        },
        maintenanceMode,
        integration: {
          ...integration,
          poller: getTelegramPollerStatus(),
        },
      });
    } catch (err) {
      console.error('Admin overview failed:', err);
      res.status(500).json({ error: 'Unable to load admin overview.' });
    }
  });

  app.get('/api/admin/users-permissions', requireAuth, requireAdmin, async (_req, res) => {
    try {
      const allUsers = await db.select().from(profiles).orderBy(desc(profiles.createdAt));
      const allPerms = await db.select().from(userPermissions);
      const permMap = new Map(allPerms.map((p) => [p.userUid, p]));

      const enriched = allUsers.map((u) => ({
        ...u,
        permissions: permMap.get(u.uid) || {
          userUid: u.uid,
          canBroadcastGroups: true,
          canBroadcastChannels: true,
          canConnectDestinations: true,
          dailyBroadcastLimit: 10,
          maxRecipientsPerJob: 25,
          maxDestinations: 20,
        },
      }));
      res.json({ users: enriched });
    } catch (err) {
      console.error('List users with permissions failed:', err);
      res.status(500).json({ error: 'Unable to load user permissions.' });
    }
  });

  app.patch('/api/admin/users/:uid/permissions', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    const parsed = userPermsUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid permissions payload.' });
      return;
    }
    try {
      const updated = await updateUserPermissions(req.params.uid, parsed.data, req.profile!.uid);
      await writeAuditLog({
        actorUid: req.profile!.uid,
        actorEmail: req.profile!.email,
        action: 'user_permissions_updated',
        targetType: 'profile',
        targetId: req.params.uid,
        status: 'success',
        details: parsed.data,
        ipAddress: getClientIp(req),
      });
      res.json({ ok: true, permissions: updated });
    } catch (err) {
      console.error('Update user permissions failed:', err);
      res.status(500).json({ error: 'Unable to update user permissions.' });
    }
  });

  app.get('/api/admin/reports', requireAuth, requireAdmin, async (req, res) => {
    try {
      const status = typeof req.query.status === 'string' ? req.query.status : 'all';
      const reports = await listGroupReports(status, 150);
      res.json({ reports });
    } catch (err) {
      console.error('Load group reports failed:', err);
      res.status(500).json({ error: 'Unable to load group reports.' });
    }
  });

  app.patch('/api/admin/reports/:id', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    const reportId = Number(req.params.id);
    if (!Number.isInteger(reportId) || reportId <= 0) {
      res.status(400).json({ error: 'Invalid report ID.' });
      return;
    }
    const parsed = reportResolveSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid report status payload.' });
      return;
    }
    try {
      const updated = await updateGroupReportStatus({
        reportId,
        status: parsed.data.status,
        resolutionNote: parsed.data.resolutionNote,
        resolvedByUid: req.profile!.uid,
      });
      if (!updated) {
        res.status(404).json({ error: 'Report not found.' });
        return;
      }
      if (updated.reporterUid) {
        await createNotification({
          userUid: updated.reporterUid,
          type: 'report',
          title: `Report #${updated.id} Updated`,
          message: `Status changed to ${updated.status}${updated.resolutionNote ? `: ${updated.resolutionNote}` : ''}.`,
          linkPath: `/groups/${updated.groupId}`,
        });
      }
      await writeAuditLog({
        actorUid: req.profile!.uid,
        actorEmail: req.profile!.email,
        action: 'group_report_updated',
        targetType: 'group_report',
        targetId: String(reportId),
        status: 'success',
        details: parsed.data,
        ipAddress: getClientIp(req),
      });
      res.json({ ok: true, report: updated });
    } catch (err) {
      console.error('Resolve report failed:', err);
      res.status(500).json({ error: 'Unable to update report.' });
    }
  });

  app.get('/api/admin/system/maintenance', requireAuth, requireAdmin, async (_req, res) => {
    const state = await getMaintenanceMode(true);
    res.json(state);
  });

  app.put('/api/admin/system/maintenance', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    const parsed = maintenanceSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid maintenance mode payload.' });
      return;
    }
    try {
      const state = await setMaintenanceMode({
        enabled: parsed.data.enabled,
        message: parsed.data.message,
        updatedByUid: req.profile!.uid,
      });
      await writeAuditLog({
        actorUid: req.profile!.uid,
        actorEmail: req.profile!.email,
        action: 'maintenance_mode_updated',
        targetType: 'system',
        status: 'success',
        details: { enabled: state.enabled, message: state.message },
        ipAddress: getClientIp(req),
      });
      res.json({ ok: true, maintenanceMode: state });
    } catch (err) {
      console.error('Maintenance mode update failed:', err);
      res.status(500).json({ error: 'Unable to update maintenance mode.' });
    }
  });

  app.get('/api/admin/backup', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    try {
      const snapshot = await createDatabaseBackupSnapshot();
      await writeAuditLog({
        actorUid: req.profile!.uid,
        actorEmail: req.profile!.email,
        action: 'database_backup_exported',
        targetType: 'system',
        status: 'success',
        details: snapshot.counts,
        ipAddress: getClientIp(req),
      });
      const dateSlug = new Date().toISOString().slice(0, 10);
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="krish-ranking-pro-backup-${dateSlug}.json"`
      );
      res.send(JSON.stringify(snapshot, null, 2));
    } catch (err) {
      console.error('Database backup export failed:', err);
      res.status(500).json({ error: 'Unable to export database backup.' });
    }
  });

  app.post('/api/admin/achievements/sync', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    try {
      await syncAllGroupsXpAndAchievements();
      await writeAuditLog({
        actorUid: req.profile!.uid,
        actorEmail: req.profile!.email,
        action: 'achievements_synced',
        targetType: 'system',
        status: 'success',
        ipAddress: getClientIp(req),
      });
      res.json({ ok: true });
    } catch (err) {
      console.error('Sync achievements failed:', err);
      res.status(500).json({ error: 'Unable to sync XP & achievements.' });
    }
  });

  // ============================================================
  // MODULE 4 — Multi-Bot Clone Manager REST API (Zero Token Exposure)
  // ============================================================

  function buildBotActor(req: AuthRequest): BotActor {
    return {
      uid: req.profile!.uid,
      email: req.profile!.email,
      telegramUserId: req.profile!.telegramUserId ?? null,
      isAdmin: req.profile!.role === 'admin',
    };
  }

  const connectBotSchema = z.object({
    botToken: z.string().trim().min(20, 'Enter a valid Telegram bot token from @BotFather.').max(150),
    displayName: z.string().trim().max(80).optional(),
    preferredMode: z.enum(['auto', 'polling', 'webhook']).optional(),
  });

  const botSettingsSchema = z.object({
    displayName: z.string().trim().min(1).max(80).optional(),
    welcomeMessage: z.string().max(1000).optional(),
    broadcastFooter: z.string().max(300).optional(),
    autoSyncCommands: z.boolean().optional(),
    rateLimitPerSec: z.number().int().min(1).max(25).optional(),
    allowGroupBroadcast: z.boolean().optional(),
    allowChannelBroadcast: z.boolean().optional(),
    maintenanceEnabled: z.boolean().optional(),
    maintenanceMessage: z.string().max(500).optional(),
    enabledModules: z
      .object({
        ranking: z.boolean().optional(),
        groupManagement: z.boolean().optional(),
        broadcast: z.boolean().optional(),
        rewards: z.boolean().optional(),
        analytics: z.boolean().optional(),
      })
      .optional(),
    cloneAdminTelegramIds: z.array(z.string().trim().regex(/^\d{5,20}$/)).max(50).optional(),
  });

  const botBroadcastSchema = z.object({
    targetType: z.enum(['group', 'channel']),
    text: z.string().trim().min(1, 'Broadcast message text is required.').max(3800),
    inlineButtons: z
      .array(
        z.array(
          z.object({
            text: z.string().trim().min(1).max(64),
            url: z.string().trim().url().max(1024),
          })
        )
      )
      .optional(),
    pinMessage: z.boolean().default(false),
    dryRun: z.boolean().default(false),
  });

  app.get('/api/bots', requireAuth, async (req: AuthRequest, res) => {
    try {
      const bots = await listBotsForActor(buildBotActor(req));
      res.json({ bots });
    } catch (err) {
      console.error('List connected bots failed:', err);
      res.status(500).json({ error: 'Unable to load connected bots.' });
    }
  });

  app.get('/api/admin/bots', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    try {
      const bots = await listBotsForActor({
        uid: req.profile!.uid,
        email: req.profile!.email,
        isAdmin: true,
      });
      res.json({ bots });
    } catch (err) {
      console.error('Admin list bots failed:', err);
      res.status(500).json({ error: 'Unable to load connected bots.' });
    }
  });

  app.post('/api/bots/connect', requireAuth, mutationLimiter, async (req: AuthRequest, res) => {
    const parsed = connectBotSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid bot token payload.' });
      return;
    }

    try {
      const result = await connectUserBot({
        rawToken: parsed.data.botToken,
        displayName: parsed.data.displayName,
        preferredMode: parsed.data.preferredMode,
        actor: buildBotActor(req),
      });
      if (!result.ok) {
        res.status(400).json({ error: result.error });
        return;
      }
      await createNotification({
        userUid: req.profile!.uid,
        type: 'connection',
        title: result.activation.active
          ? `Clone Activated: ${result.bot.displayName}`
          : `Clone Registered (Pending): ${result.bot.displayName}`,
        message: result.activation.active
          ? `${result.bot.username ? `@${result.bot.username}` : result.bot.telegramBotId} passed automatic activation and is live via ${result.activation.mode}.`
          : `Saved ${result.bot.displayName}, but activation reported: ${result.activation.error || 'Connection not yet confirmed.'}`,
        linkPath: '/bots',
      });
      res.status(201).json({ ok: true, bot: result.bot, activation: result.activation });
    } catch (err) {
      console.error('Connect bot failed:', err);
      res.status(500).json({ error: 'Unable to connect Telegram bot.' });
    }
  });

  app.post(
    '/api/bots/sync-all-features',
    requireAuth,
    mutationLimiter,
    async (req: AuthRequest, res) => {
      try {
        const result = await syncAllEligibleClonesFeatures(buildBotActor(req));
        res.json(result);
      } catch (err) {
        console.error('Sync all clone features failed:', err);
        res.status(500).json({ error: 'Unable to synchronize clone features.' });
      }
    }
  );

  app.get('/api/bots/:id', requireAuth, async (req: AuthRequest, res) => {
    const botId = Number(req.params.id);
    if (!Number.isInteger(botId) || botId <= 0) {
      res.status(400).json({ error: 'Invalid bot ID.' });
      return;
    }
    try {
      const detail = await getBotDetailForActor(botId, buildBotActor(req));
      if (!detail) {
        res.status(404).json({ error: 'Connected bot not found or access denied.' });
        return;
      }
      res.json(detail);
    } catch (err) {
      console.error('Load bot detail failed:', err);
      res.status(500).json({ error: 'Unable to load connected bot details.' });
    }
  });

  app.post('/api/bots/:id/activate', requireAuth, mutationLimiter, async (req: AuthRequest, res) => {
    const botId = Number(req.params.id);
    if (!Number.isInteger(botId) || botId <= 0) {
      res.status(400).json({ error: 'Invalid bot ID.' });
      return;
    }
    const result = await setActiveBotForActor(botId, buildBotActor(req));
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    res.json({ ok: true, bot: result.bot });
  });

  app.post('/api/bots/:id/health', requireAuth, mutationLimiter, async (req: AuthRequest, res) => {
    const botId = Number(req.params.id);
    if (!Number.isInteger(botId) || botId <= 0) {
      res.status(400).json({ error: 'Invalid bot ID.' });
      return;
    }
    const result = await checkBotHealthForActor(botId, buildBotActor(req));
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    res.json(result);
  });

  app.patch('/api/bots/:id/settings', requireAuth, mutationLimiter, async (req: AuthRequest, res) => {
    const botId = Number(req.params.id);
    if (!Number.isInteger(botId) || botId <= 0) {
      res.status(400).json({ error: 'Invalid bot ID.' });
      return;
    }
    const parsed = botSettingsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid bot settings.' });
      return;
    }
    const result = await updateBotSettingsForActor(botId, parsed.data, buildBotActor(req));
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    res.json({ ok: true, settings: result.settings });
  });

  app.post(
    '/api/bots/:id/sync-destinations',
    requireAuth,
    mutationLimiter,
    async (req: AuthRequest, res) => {
      const botId = Number(req.params.id);
      if (!Number.isInteger(botId) || botId <= 0) {
        res.status(400).json({ error: 'Invalid bot ID.' });
        return;
      }
      const result = await syncBotDestinationsForActor(botId, buildBotActor(req));
      if (!result.ok) {
        res.status(400).json({ error: result.error });
        return;
      }
      res.json(result);
    }
  );

  app.post(
    '/api/bots/:id/broadcast',
    requireAuth,
    mutationLimiter,
    async (req: AuthRequest, res) => {
      const botId = Number(req.params.id);
      if (!Number.isInteger(botId) || botId <= 0) {
        res.status(400).json({ error: 'Invalid bot ID.' });
        return;
      }
      const parsed = botBroadcastSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid broadcast payload.' });
        return;
      }
      const result = await sendBotScopedBroadcast({
        botId,
        targetType: parsed.data.targetType,
        text: parsed.data.text,
        inlineButtons: parsed.data.inlineButtons,
        pinMessage: parsed.data.pinMessage,
        dryRun: parsed.data.dryRun,
        actor: buildBotActor(req),
        source: 'dashboard',
      });
      if (!result.ok) {
        res.status(400).json({ error: result.error });
        return;
      }
      res.status(201).json(result);
    }
  );

  app.post('/api/bots/:id/start', requireAuth, mutationLimiter, async (req: AuthRequest, res) => {
    const botId = Number(req.params.id);
    if (!Number.isInteger(botId) || botId <= 0) {
      res.status(400).json({ error: 'Invalid bot ID.' });
      return;
    }
    const mode =
      req.body && ['auto', 'polling', 'webhook'].includes(req.body.mode)
        ? (req.body.mode as 'auto' | 'polling' | 'webhook')
        : 'auto';
    const result = await startCloneForActor(botId, buildBotActor(req), mode);
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }
    res.json(result);
  });

  app.post('/api/bots/:id/stop', requireAuth, mutationLimiter, async (req: AuthRequest, res) => {
    const botId = Number(req.params.id);
    if (!Number.isInteger(botId) || botId <= 0) {
      res.status(400).json({ error: 'Invalid bot ID.' });
      return;
    }
    const result = await stopCloneForActor(botId, buildBotActor(req));
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }
    res.json(result);
  });

  app.post('/api/bots/:id/restart', requireAuth, mutationLimiter, async (req: AuthRequest, res) => {
    const botId = Number(req.params.id);
    if (!Number.isInteger(botId) || botId <= 0) {
      res.status(400).json({ error: 'Invalid bot ID.' });
      return;
    }
    const result = await restartCloneForActor(botId, buildBotActor(req));
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }
    res.json(result);
  });

  app.post(
    '/api/bots/:id/sync-commands',
    requireAuth,
    mutationLimiter,
    async (req: AuthRequest, res) => {
      const botId = Number(req.params.id);
      if (!Number.isInteger(botId) || botId <= 0) {
        res.status(400).json({ error: 'Invalid bot ID.' });
        return;
      }
      const result = await syncCloneCommandsForActor(botId, buildBotActor(req));
      if (!result.ok) {
        res.status(400).json(result);
        return;
      }
      res.json(result);
    }
  );

  app.post(
    '/api/bots/:id/sync-features',
    requireAuth,
    mutationLimiter,
    async (req: AuthRequest, res) => {
      const botId = Number(req.params.id);
      if (!Number.isInteger(botId) || botId <= 0) {
        res.status(400).json({ error: 'Invalid bot ID.' });
        return;
      }
      const result = await syncCloneFeaturesForActor(botId, buildBotActor(req));
      if (!result.ok) {
        res.status(400).json(result);
        return;
      }
      res.json(result);
    }
  );

  app.post('/api/bots/:id/test', requireAuth, mutationLimiter, async (req: AuthRequest, res) => {
    const botId = Number(req.params.id);
    if (!Number.isInteger(botId) || botId <= 0) {
      res.status(400).json({ error: 'Invalid bot ID.' });
      return;
    }
    const result = await runCloneDiagnosticsTestForActor(botId, buildBotActor(req));
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }
    res.json(result);
  });

  app.get('/api/bots/:id/logs', requireAuth, async (req: AuthRequest, res) => {
    const botId = Number(req.params.id);
    if (!Number.isInteger(botId) || botId <= 0) {
      res.status(400).json({ error: 'Invalid bot ID.' });
      return;
    }
    const limit = Math.min(100, Math.max(10, Number(req.query.limit) || 60));
    const result = await getCloneLogsForActor(botId, buildBotActor(req), limit);
    if (!result.ok) {
      res.status(403).json(result);
      return;
    }
    res.json(result);
  });

  app.delete('/api/bots/:id', requireAuth, mutationLimiter, async (req: AuthRequest, res) => {
    const botId = Number(req.params.id);
    if (!Number.isInteger(botId) || botId <= 0) {
      res.status(400).json({ error: 'Invalid bot ID.' });
      return;
    }
    const result = await removeConnectedBotForActor(botId, buildBotActor(req));
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    res.json(result);
  });

  // ============================================================
  // MODULE 11 — Permanent Future Updates System REST API
  // ============================================================

  const createFeatureRequestSchema = z.object({
    requestType: z.enum(['feature', 'bug', 'improvement']).default('feature'),
    title: z.string().trim().min(4, 'Title must be at least 4 characters.').max(140),
    description: z.string().trim().min(6, 'Description must be at least 6 characters.').max(2000),
    priority: z.enum(['low', 'normal', 'high']).default('normal'),
  });

  const adminUpdateRequestSchema = z.object({
    status: z
      .enum([
        'submitted',
        'under_review',
        'planned',
        'in_development',
        'testing',
        'released',
        'rejected',
      ])
      .optional(),
    priority: z.enum(['low', 'normal', 'high']).optional(),
    adminNotes: z.string().max(1000).optional(),
    targetVersion: z.string().max(32).optional(),
  });

  const publishReleaseSchema = z.object({
    version: z.string().trim().min(3).max(32),
    title: z.string().trim().min(3).max(140),
    summary: z.string().trim().min(6).max(1200),
    releaseType: z.enum(['major', 'minor', 'patch', 'maintenance']).default('minor'),
    changelogItems: z.array(z.string().trim().min(2).max(300)).min(1).max(25),
    isPublished: z.boolean().default(true),
    isMaintenanceNotice: z.boolean().default(false),
    notifyUsers: z.boolean().default(true),
  });

  app.get('/api/updates', optionalAuth, async (req: AuthRequest, res) => {
    try {
      const isAdmin = req.profile?.role === 'admin';
      const status = typeof req.query.status === 'string' ? req.query.status : 'all';
      const requestType = typeof req.query.type === 'string' ? req.query.type : 'all';
      const [releaseList, requestList, maintenanceMode] = await Promise.all([
        listPublishedReleases(isAdmin),
        listFeatureRequests({ status, requestType, limit: 150 }),
        getMaintenanceMode(),
      ]);
      res.json({
        releases: releaseList,
        requests: requestList,
        maintenanceMode,
      });
    } catch (err) {
      console.error('Load updates overview failed:', err);
      res.status(500).json({ error: 'Unable to load platform updates and requests.' });
    }
  });

  app.post('/api/updates/requests', requireAuth, mutationLimiter, async (req: AuthRequest, res) => {
    const parsed = createFeatureRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid request payload.' });
      return;
    }
    try {
      const created = await createFeatureRequest({
        requestType: parsed.data.requestType,
        title: parsed.data.title,
        description: parsed.data.description,
        priority: parsed.data.priority,
        submitterUid: req.profile!.uid,
        submitterEmail: req.profile!.email,
        submitterTelegramId: req.profile!.telegramUserId ?? null,
        submitterTelegramUsername: req.profile!.telegramHandle ?? null,
      });
      res.status(201).json({ ok: true, request: created });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to submit request.',
      });
    }
  });

  app.post(
    '/api/updates/requests/:id/vote',
    requireAuth,
    mutationLimiter,
    async (req: AuthRequest, res) => {
      const requestId = Number(req.params.id);
      if (!Number.isInteger(requestId) || requestId <= 0) {
        res.status(400).json({ error: 'Invalid request ID.' });
        return;
      }
      const updated = await upvoteFeatureRequest(requestId);
      if (!updated) {
        res.status(404).json({ error: 'Feature request not found.' });
        return;
      }
      res.json({ ok: true, request: updated });
    }
  );

  app.post('/api/admin/releases', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    const parsed = publishReleaseSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid release payload.' });
      return;
    }
    try {
      const saved = await publishPlatformRelease({
        ...parsed.data,
        actorUid: req.profile!.uid,
        actorEmail: req.profile!.email,
      });
      res.status(201).json({ ok: true, release: saved });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to publish release.',
      });
    }
  });

  app.patch('/api/admin/requests/:id', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    const requestId = Number(req.params.id);
    if (!Number.isInteger(requestId) || requestId <= 0) {
      res.status(400).json({ error: 'Invalid request ID.' });
      return;
    }
    const parsed = adminUpdateRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid request update payload.' });
      return;
    }
    const updated = await updateFeatureRequestAdmin({
      requestId,
      ...parsed.data,
      actorUid: req.profile!.uid,
      actorEmail: req.profile!.email,
    });
    if (!updated) {
      res.status(404).json({ error: 'Feature request not found.' });
      return;
    }
    res.json({ ok: true, request: updated });
  });

  // ============================================================
  // Operations Dashboard Real-Time System Overview & Tag Controls
  // ============================================================
  app.get('/api/dashboard/system-overview', requireAuth, async (req: AuthRequest, res) => {
    try {
      const isAdmin = req.profile!.role === 'admin';
      const [
        integration,
        allGroupsRows,
        allClonesRows,
        broadcastStats,
        recentBroadcastRows,
        profileCountRow,
        tgUserCountRow,
        trackedMemberCountRow,
        channelCountRow,
        recentAuditRows,
        recentBotLogRows,
      ] = await Promise.all([
        getIntegrationStatus(false),
        db
          .select({
            id: groups.id,
            title: groups.title,
            username: groups.username,
            telegramChatId: groups.telegramChatId,
            memberCount: groups.memberCount,
            allTimeScore: groups.allTimeScore,
            allTimeRank: groups.allTimeRank,
            totalVerifiedEvents: groups.totalVerifiedEvents,
            level: groups.level,
            isActive: groups.isActive,
            botStatus: groups.botStatus,
          })
          .from(groups)
          .orderBy(desc(groups.allTimeScore)),
        db
          .select({
            id: connectedBots.id,
            displayName: connectedBots.displayName,
            username: connectedBots.username,
            telegramBotId: connectedBots.telegramBotId,
            isActive: connectedBots.isActive,
            healthStatus: connectedBots.healthStatus,
            runtimeMode: connectedBots.runtimeMode,
            runtimeStatus: connectedBots.runtimeStatus,
            totalCommandsProcessed: connectedBots.totalCommandsProcessed,
            lastError: connectedBots.lastError,
            ownerUid: connectedBots.ownerUid,
          })
          .from(connectedBots)
          .orderBy(desc(connectedBots.updatedAt)),
        getBroadcastStats(),
        db
          .select({
            id: broadcastJobs.id,
            title: broadcastJobs.title,
            targetType: broadcastJobs.targetType,
            status: broadcastJobs.status,
            totalRecipients: broadcastJobs.totalRecipients,
            sentCount: broadcastJobs.sentCount,
            failedCount: broadcastJobs.failedCount,
            lastError: broadcastJobs.lastError,
            createdAt: broadcastJobs.createdAt,
          })
          .from(broadcastJobs)
          .orderBy(desc(broadcastJobs.createdAt))
          .limit(8),
        db.select({ count: sql<number>`count(*)::int` }).from(profiles),
        db.select({ count: sql<number>`count(*)::int` }).from(telegramUsers),
        db
          .select({ count: sql<number>`count(*)::int` })
          .from(groupMembers)
          .where(eq(groupMembers.isBot, false)),
        db.select({ count: sql<number>`count(*)::int` }).from(channels),
        db.select().from(auditLogs).orderBy(desc(auditLogs.createdAt)).limit(20),
        db.select().from(botLogs).orderBy(desc(botLogs.createdAt)).limit(15),
      ]);

      const poller = getTelegramPollerStatus();
      const activeGroups = allGroupsRows.filter((g) => g.isActive);
      const totalVerifiedEvents = activeGroups.reduce((acc, g) => acc + (g.totalVerifiedEvents || 0), 0);
      const totalPoints = activeGroups.reduce((acc, g) => acc + Number(g.allTimeScore || 0), 0);

      const visibleClones = isAdmin
        ? allClonesRows
        : allClonesRows.filter((c) => c.ownerUid === req.profile!.uid);

      const activeClonesCount = visibleClones.filter(
        (c) => c.isActive && c.runtimeStatus === 'active'
      ).length;
      const errorClonesCount = visibleClones.filter(
        (c) => c.runtimeStatus === 'error' || c.runtimeStatus === 'conflict' || c.healthStatus === 'error'
      ).length;
      const stoppedClonesCount = Math.max(0, visibleClones.length - activeClonesCount - errorClonesCount);

      const recentLogs = [
        ...recentAuditRows.map((a) => ({
          id: `audit-${a.id}`,
          source: 'system' as const,
          level: (a.status === 'error' || a.status === 'rejected' ? 'error' : 'info') as
            | 'info'
            | 'warn'
            | 'error',
          event: a.action,
          message: `${a.action} (${a.targetType}${a.targetId ? ` #${a.targetId}` : ''}) — ${a.status}`,
          createdAt: a.createdAt.toISOString(),
        })),
        ...recentBotLogRows.map((b) => ({
          id: `bot-${b.id}`,
          source: 'clone' as const,
          level: (b.level === 'error' ? 'error' : b.level === 'warn' ? 'warn' : 'info') as
            | 'info'
            | 'warn'
            | 'error',
          event: b.event,
          message: b.message,
          createdAt: b.createdAt.toISOString(),
        })),
      ]
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
        .slice(0, 15);

      const errorLogs = recentLogs
        .filter((l) => l.level === 'error')
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
        .slice(0, 12);

      res.json({
        ok: true,
        generatedAt: new Date().toISOString(),
        platformVersion: PLATFORM_VERSION,
        mainBot: {
          connected: integration.botConnected,
          status: integration.status,
          username: integration.bot?.username ?? null,
          firstName: integration.bot?.firstName ?? null,
          webhookConnected: integration.webhookConnected,
          pollerRunning: Boolean(poller.started && !poller.pausedForWebhook),
          pollerProcessedUpdates: poller.lastAcknowledgedOffset ?? 0,
          totalCommands: BOT_COMMAND_REGISTRY.length,
          reason: integration.reason,
        },
        clones: {
          total: visibleClones.length,
          active: activeClonesCount,
          stopped: stoppedClonesCount,
          error: errorClonesCount,
          items: visibleClones.slice(0, 8).map((c) => ({
            id: c.id,
            displayName: c.displayName,
            username: c.username,
            isActive: c.isActive,
            healthStatus: c.healthStatus,
            runtimeMode: c.runtimeMode,
            runtimeStatus: c.runtimeStatus,
            totalCommandsProcessed: c.totalCommandsProcessed,
            lastError: c.lastError,
          })),
        },
        totals: {
          totalGroups: allGroupsRows.length,
          activeGroups: activeGroups.length,
          totalChannels: channelCountRow[0]?.count ?? 0,
          totalWebUsers: profileCountRow[0]?.count ?? 0,
          totalTelegramUsers: tgUserCountRow[0]?.count ?? 0,
          trackedGroupMembers: trackedMemberCountRow[0]?.count ?? 0,
          totalClones: visibleClones.length,
          totalVerifiedEvents,
          totalPoints: Number(totalPoints.toFixed(2)),
        },
        broadcast: {
          totalJobs: broadcastStats.overall.totalJobs,
          runningJobs: broadcastStats.overall.runningJobs,
          totalSent: broadcastStats.overall.sentDeliveries,
          totalFailed: broadcastStats.overall.failedDeliveries,
          recentJobs: recentBroadcastRows.map((j) => ({
            ...j,
            createdAt: j.createdAt.toISOString(),
          })),
        },
        ranking: {
          topGroups: activeGroups.slice(0, 6).map((g) => ({
            id: g.id,
            title: g.title,
            username: g.username,
            memberCount: g.memberCount,
            allTimeRank: g.allTimeRank,
            allTimeScore: Number(g.allTimeScore || 0),
            totalVerifiedEvents: g.totalVerifiedEvents,
            level: g.level,
          })),
        },
        recentLogs,
        errorLogs,
      });
    } catch (err) {
      console.error('[System Overview Error]', err);
      res.status(500).json({ error: 'Unable to load system overview telemetry.' });
    }
  });

  app.get('/api/admin/database-health', requireAuth, requireAdmin, async (_req: AuthRequest, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      const dbPath = path.resolve(process.cwd(), 'mines_stats.db');
      const exists = fs.existsSync(dbPath);
      let fileSize = 0;
      if (exists) {
        try {
          const stats = fs.statSync(dbPath);
          fileSize = stats.size;
        } catch {}
      }

      const [liveDb, gamesCountRow] = await Promise.all([
        fetchLiveDatabaseAnalytics(),
        db
          .select({ count: sql<number>`COUNT(*)::int` })
          .from(gameSessions),
      ]);
      const registeredUsers = liveDb.users.totalWebProfiles;
      const totalGamesPlayed = gamesCountRow[0]?.count || 0;

      res.json({
        ok: true,
        dbFileName: 'mines_stats.db',
        exists,
        filePath: dbPath,
        fileSize,
        registeredUsers,
        totalGamesPlayed,
        liveDb,
        databaseStatus: liveDb.storage.pgStorageSupported
          ? `Healthy (Cloud SQL PostgreSQL: ${liveDb.storage.pgDatabasePretty}, ${liveDb.storage.totalStoredDatabaseRecords.toLocaleString()} records)`
          : `Healthy (Cloud SQL PostgreSQL: ${liveDb.storage.totalStoredDatabaseRecords.toLocaleString()} records)`,
      });
    } catch (err) {
      console.error('Database health check failed:', err);
      res.status(500).json({ error: 'Unable to check database health.' });
    }
  });

  // ============================================================
  // REAL TELEGRAM EMOJI, STICKER & ANIMATION SYSTEM (ADMIN ONLY)
  // ============================================================

  app.get('/api/admin/emoji-system', requireAuth, requireAdmin, async (_req: AuthRequest, res) => {
    try {
      const [config, registry, eligibility] = await Promise.all([
        loadEmojiSystemConfig(true),
        loadStickerMediaRegistry(true),
        probeBotCustomEmojiEligibility(),
      ]);
      res.json({
        ok: true,
        config,
        stickers: Object.values(registry.entries),
        eligibility,
      });
    } catch (err) {
      console.error('[Admin Emoji GET Error]', err);
      res.status(500).json({ error: 'Unable to load emoji & sticker system configuration.' });
    }
  });

  app.put('/api/admin/emoji-system/settings', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    try {
      const schema = z.object({
        customEmojiEnabled: z.boolean().optional(),
        fallbackMode: z.enum(['auto', 'always_unicode']).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Invalid emoji system settings payload.' });
      }
      const config = await updateEmojiSystemMode({
        customEmojiEnabled: parsed.data.customEmojiEnabled,
        fallbackMode: parsed.data.fallbackMode,
        actorUid: req.profile!.uid,
      });
      await writeAuditLog({
        actorUid: req.profile!.uid,
        action: 'admin_emoji_settings_updated',
        targetType: 'emoji_system',
        targetId: 'global',
        status: 'success',
        details: parsed.data,
      });
      const eligibility = await probeBotCustomEmojiEligibility();
      res.json({ ok: true, config, eligibility });
    } catch (err) {
      console.error('[Admin Emoji Settings PUT Error]', err);
      res.status(500).json({ error: 'Unable to update emoji system settings.' });
    }
  });

  app.post('/api/admin/emoji-system/emoji', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    try {
      const packSchema = z.object({
        packUrlOrName: z.string().min(3).max(160),
      });
      if (req.body && typeof req.body.packUrlOrName === 'string' && req.body.packUrlOrName.trim()) {
        const parsedPack = packSchema.safeParse(req.body);
        if (!parsedPack.success) {
          return res.status(400).json({ error: 'Invalid emoji pack name or link.' });
        }
        const imported = await importCustomEmojiPackToSlots({
          setNameOrUrl: parsedPack.data.packUrlOrName,
          actorLabel: req.profile!.email,
          actorUid: req.profile!.uid,
        });
        if (!imported.ok) {
          return res.status(400).json({ error: imported.error });
        }
        await writeAuditLog({
          actorUid: req.profile!.uid,
          action: 'admin_emoji_pack_imported',
          targetType: 'emoji_system',
          targetId: imported.setName,
          status: 'success',
          details: imported,
        });
        const [config, registry, eligibility] = await Promise.all([
          loadEmojiSystemConfig(true),
          loadStickerMediaRegistry(true),
          probeBotCustomEmojiEligibility(),
        ]);
        return res.json({ ok: true, imported, config, stickers: Object.values(registry.entries), eligibility });
      }

      const slotSchema = z.object({
        slotKey: z.string().min(2).max(32),
        customEmojiId: z.string().min(5).max(32),
        fallbackEmoji: z.string().max(16).optional(),
      });
      const parsed = slotSchema.safeParse(req.body);
      if (!parsed.success || !isValidEmojiSlotKey(parsed.data.slotKey)) {
        return res.status(400).json({ error: 'Valid slotKey and numeric customEmojiId are required.' });
      }

      const result = await verifyAndSetCustomEmojiSlot({
        slotKey: parsed.data.slotKey,
        customEmojiId: parsed.data.customEmojiId,
        fallbackEmoji: parsed.data.fallbackEmoji,
        actorLabel: req.profile!.email,
        actorUid: req.profile!.uid,
      });
      if (!result.ok) {
        return res.status(400).json({ error: result.error });
      }
      await writeAuditLog({
        actorUid: req.profile!.uid,
        action: 'admin_custom_emoji_verified_set',
        targetType: 'emoji_slot',
        targetId: result.slot.slotKey,
        status: 'success',
        details: {
          customEmojiId: result.slot.customEmojiId,
          fallbackEmoji: result.slot.fallbackEmoji,
          setName: result.slot.setName,
        },
      });
      const eligibility = await probeBotCustomEmojiEligibility();
      res.json({ ok: true, slot: result.slot, config: result.config, eligibility });
    } catch (err) {
      console.error('[Admin Emoji Set POST Error]', err);
      res.status(500).json({ error: 'Unable to verify and save custom emoji.' });
    }
  });

  app.delete('/api/admin/emoji-system/emoji/:slotKey', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    try {
      const slotKey = String(req.params.slotKey || '').toLowerCase();
      if (slotKey !== 'all' && !isValidEmojiSlotKey(slotKey)) {
        return res.status(400).json({ error: 'Invalid emoji slot key.' });
      }
      const config = await clearCustomEmojiSlot({
        slotKey: slotKey === 'all' ? 'all' : slotKey,
        actorLabel: req.profile!.email,
        actorUid: req.profile!.uid,
      });
      await writeAuditLog({
        actorUid: req.profile!.uid,
        action: 'admin_custom_emoji_cleared',
        targetType: 'emoji_slot',
        targetId: slotKey,
        status: 'success',
      });
      const eligibility = await probeBotCustomEmojiEligibility();
      res.json({ ok: true, config, eligibility });
    } catch (err) {
      console.error('[Admin Emoji DELETE Error]', err);
      res.status(500).json({ error: 'Unable to remove custom emoji.' });
    }
  });

  app.post('/api/admin/emoji-system/sticker', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    try {
      const schema = z.object({
        mediaKey: z.string().min(2).max(32),
        mediaKind: z.enum(['static_sticker', 'animated_sticker', 'video_sticker', 'animation']),
        fileId: z.string().min(8).max(256),
        emoji: z.string().max(16).optional(),
        setName: z.string().max(64).nullable().optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Valid mediaKey, mediaKind, and Telegram fileId are required.' });
      }
      const saved = await verifyAndRegisterStickerMedia({
        ...parsed.data,
        actorLabel: req.profile!.email,
        actorUid: req.profile!.uid,
      });
      if (!saved.ok) {
        return res.status(400).json({ error: saved.error });
      }
      await writeAuditLog({
        actorUid: req.profile!.uid,
        action: 'admin_sticker_media_registered',
        targetType: 'sticker_media',
        targetId: saved.entry.mediaKey,
        status: 'success',
        details: { mediaKind: saved.entry.mediaKind, fileId: saved.entry.fileId },
      });
      const registry = await loadStickerMediaRegistry(true);
      res.json({ ok: true, entry: saved.entry, stickers: Object.values(registry.entries) });
    } catch (err) {
      console.error('[Admin Sticker POST Error]', err);
      res.status(500).json({ error: 'Unable to verify and register sticker media.' });
    }
  });

  app.delete('/api/admin/emoji-system/sticker/:mediaKey', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    try {
      const removed = await removeStickerMediaEntry({
        mediaKey: String(req.params.mediaKey || ''),
        actorUid: req.profile!.uid,
      });
      if (!removed.ok) {
        return res.status(404).json({ error: removed.error });
      }
      await writeAuditLog({
        actorUid: req.profile!.uid,
        action: 'admin_sticker_media_removed',
        targetType: 'sticker_media',
        targetId: removed.removedKey,
        status: 'success',
      });
      const registry = await loadStickerMediaRegistry(true);
      res.json({ ok: true, removedKey: removed.removedKey, stickers: Object.values(registry.entries) });
    } catch (err) {
      console.error('[Admin Sticker DELETE Error]', err);
      res.status(500).json({ error: 'Unable to remove sticker media entry.' });
    }
  });

  app.post('/api/admin/emoji-system/probe', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    try {
      const body = (req.body || {}) as { testMediaKey?: string; chatId?: string | number };
      const eligibility = await probeBotCustomEmojiEligibility(body.chatId);
      let deliveryResult: { ok: boolean; error?: string; messageId?: number } | null = null;

      if (body.testMediaKey && body.chatId) {
        const registry = await loadStickerMediaRegistry(true);
        const entry = registry.entries[String(body.testMediaKey).toLowerCase()];
        if (!entry) {
          return res.status(404).json({ error: `Media key "${body.testMediaKey}" not found.` });
        }
        deliveryResult =
          entry.mediaKind === 'animation'
            ? await sendTelegramAnimation({
                chatId: body.chatId,
                animationUrlOrFileId: entry.fileId,
                caption: `✨ <b>${entry.mediaKey}</b>`,
                parseMode: 'HTML',
              })
            : await sendTelegramSticker({
                chatId: body.chatId,
                stickerUrlOrFileId: entry.fileId,
                emoji: entry.emoji,
              });
      }

      res.json({ ok: true, eligibility, deliveryResult });
    } catch (err) {
      console.error('[Admin Emoji Probe POST Error]', err);
      res.status(500).json({ error: 'Unable to probe Telegram emoji eligibility.' });
    }
  });
}
