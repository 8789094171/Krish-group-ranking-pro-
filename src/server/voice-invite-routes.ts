import crypto from 'node:crypto';
import express from 'express';
import { and, desc, eq, ilike, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.ts';
import {
  voiceInviteAuditLogs,
  voiceInviteEvents,
  voiceInviteSettings,
  voiceInviteStats,
} from '../db/schema.ts';
import { requireAdmin, requireAuth, type AuthRequest } from '../middleware/auth.ts';
import { createRateLimiter } from './platform-routes.ts';
import {
  clearVoiceInviteHistory,
  generateVoiceInvitesCsv,
  getVoiceInviteOverview,
  ingestMtprotoVoiceEvent,
  type LeaderboardPeriodType,
  purgeExpiredVoiceInviteData,
  queryInviterProfile,
  queryVoiceInviteLeaderboard,
  upsertVoiceInviteSetting,
} from './voice-invite-tracker.ts';

function verifyMtprotoSecret(headerSecret: string | undefined): boolean {
  const configured =
    process.env.MUSIC_WORKER_SECRET?.trim() ||
    process.env.TELEGRAM_WEBHOOK_SECRET?.trim() ||
    '';
  if (!configured || !headerSecret) return false;
  const a = Buffer.from(configured, 'utf8');
  const b = Buffer.from(headerSecret.trim(), 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function registerVoiceInviteRoutes(app: express.Express) {
  const readLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 120, keyPrefix: 'vi_read' });
  const adminLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 45, keyPrefix: 'vi_admin' });

  app.get('/api/voice-invites/overview', readLimiter, async (req, res) => {
    try {
      const chatId =
        typeof req.query.chatId === 'string' && req.query.chatId.trim()
          ? req.query.chatId.trim()
          : null;
      const data = await getVoiceInviteOverview({ telegramChatId: chatId });
      res.json(data);
    } catch (error) {
      console.error('[VoiceInvites API] overview failed:', error);
      res.status(500).json({ error: 'Unable to load Voice Chat Invite overview.' });
    }
  });

  app.get('/api/voice-invites/leaderboard', readLimiter, async (req, res) => {
    try {
      const rawPeriod = String(req.query.period || 'all_time').toLowerCase();
      const periodType: LeaderboardPeriodType =
        rawPeriod === 'daily' ||
        rawPeriod === 'weekly' ||
        rawPeriod === 'monthly' ||
        rawPeriod === 'all_time'
          ? rawPeriod
          : 'all_time';
      const chatId =
        typeof req.query.chatId === 'string' && req.query.chatId.trim()
          ? req.query.chatId.trim()
          : null;
      const limit = Math.max(
        1,
        Math.min(100, Number.parseInt(String(req.query.limit || '25'), 10) || 25)
      );
      const result = await queryVoiceInviteLeaderboard({
        periodType,
        telegramChatId: chatId,
        limit,
      });
      res.json(result);
    } catch (error) {
      console.error('[VoiceInvites API] leaderboard failed:', error);
      res.status(500).json({ error: 'Unable to load Voice Chat Invite leaderboard.' });
    }
  });

  app.get('/api/voice-invites/events', readLimiter, async (req, res) => {
    try {
      const chatId =
        typeof req.query.chatId === 'string' && req.query.chatId.trim()
          ? req.query.chatId.trim()
          : null;
      const search =
        typeof req.query.search === 'string' && req.query.search.trim()
          ? req.query.search.trim()
          : null;
      const onlyVerified = req.query.verifiedOnly === 'true';
      const limit = Math.max(
        1,
        Math.min(100, Number.parseInt(String(req.query.limit || '30'), 10) || 30)
      );
      const offset = Math.max(
        0,
        Number.parseInt(String(req.query.offset || '0'), 10) || 0
      );

      const conditions = [];
      if (chatId && chatId !== 'GLOBAL' && chatId !== 'global') {
        conditions.push(eq(voiceInviteEvents.telegramChatId, chatId));
      }
      if (onlyVerified) {
        conditions.push(eq(voiceInviteEvents.isVerifiedInvite, true));
      }
      if (search) {
        const pattern = `%${search}%`;
        conditions.push(
          or(
            ilike(voiceInviteEvents.inviterDisplayName, pattern),
            ilike(voiceInviteEvents.inviterUsername, pattern),
            ilike(voiceInviteEvents.inviterId, pattern),
            ilike(voiceInviteEvents.inviteeDisplayName, pattern),
            ilike(voiceInviteEvents.inviteeUsername, pattern),
            ilike(voiceInviteEvents.groupTitle, pattern)
          )
        );
      }

      const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

      const [rows, [totalRow]] = await Promise.all([
        db
          .select()
          .from(voiceInviteEvents)
          .where(whereClause)
          .orderBy(desc(voiceInviteEvents.eventTimestamp))
          .limit(limit)
          .offset(offset),
        db
          .select({ total: sql<number>`count(*)::int` })
          .from(voiceInviteEvents)
          .where(whereClause),
      ]);

      res.json({
        events: rows,
        total: totalRow?.total ?? 0,
        limit,
        offset,
      });
    } catch (error) {
      console.error('[VoiceInvites API] events failed:', error);
      res.status(500).json({ error: 'Unable to load Voice Chat Invite events.' });
    }
  });

  app.get('/api/voice-invites/inviter/:inviterId', readLimiter, async (req, res) => {
    try {
      const inviterId = String(req.params.inviterId || '').trim();
      if (!inviterId || inviterId.length > 64) {
        res.status(400).json({ error: 'Invalid inviter ID.' });
        return;
      }
      const chatId =
        typeof req.query.chatId === 'string' && req.query.chatId.trim()
          ? req.query.chatId.trim()
          : null;
      const profile = await queryInviterProfile({ inviterId, telegramChatId: chatId });
      res.json(profile);
    } catch (error) {
      console.error('[VoiceInvites API] inviter profile failed:', error);
      res.status(500).json({ error: 'Unable to load inviter profile.' });
    }
  });

  app.get('/api/voice-invites/export.csv', requireAuth, readLimiter, async (req, res) => {
    try {
      const chatId =
        typeof req.query.chatId === 'string' && req.query.chatId.trim()
          ? req.query.chatId.trim()
          : null;
      const exported = await generateVoiceInvitesCsv({
        telegramChatId: chatId,
        limit: 5000,
      });
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${exported.filename}"`
      );
      res.send(exported.csv);
    } catch (error) {
      console.error('[VoiceInvites API] export CSV failed:', error);
      res.status(500).json({ error: 'Unable to export Voice Chat Invite CSV.' });
    }
  });

  app.get(
    '/api/voice-invites/audit-logs',
    requireAuth,
    requireAdmin,
    adminLimiter,
    async (req, res) => {
      try {
        const limit = Math.max(
          1,
          Math.min(100, Number.parseInt(String(req.query.limit || '40'), 10) || 40)
        );
        const logs = await db
          .select()
          .from(voiceInviteAuditLogs)
          .orderBy(desc(voiceInviteAuditLogs.createdAt))
          .limit(limit);
        res.json({ logs });
      } catch (error) {
        console.error('[VoiceInvites API] audit logs failed:', error);
        res.status(500).json({ error: 'Unable to fetch audit logs.' });
      }
    }
  );

  app.get(
    '/api/voice-invites/firestore-mirror-bundle',
    requireAuth,
    requireAdmin,
    adminLimiter,
    async (_req, res) => {
      try {
        const [events, stats, settings, auditLogs] = await Promise.all([
          db
            .select()
            .from(voiceInviteEvents)
            .orderBy(desc(voiceInviteEvents.eventTimestamp))
            .limit(40),
          db
            .select()
            .from(voiceInviteStats)
            .orderBy(desc(voiceInviteStats.verifiedInviteCount))
            .limit(50),
          db
            .select()
            .from(voiceInviteSettings)
            .orderBy(desc(voiceInviteSettings.updatedAt))
            .limit(30),
          db
            .select()
            .from(voiceInviteAuditLogs)
            .orderBy(desc(voiceInviteAuditLogs.createdAt))
            .limit(25),
        ]);

        res.json({
          events: events.map((e) => ({
            dedupKey: e.dedupKey,
            eventType: e.eventType,
            eventSource:
              e.eventSource === 'mtproto_bridge' ? 'mtproto_bridge' : 'telegram_bot_api',
            verificationStatus: e.verificationStatus,
            telegramChatId: e.telegramChatId,
            groupName: e.groupTitle,
            inviterId: e.inviterId,
            inviterName: e.inviterDisplayName,
            inviterUsername: e.inviterUsername,
            inviteeId: e.inviteeId,
            inviteeName: e.inviteeDisplayName,
            inviteeUsername: e.inviteeUsername,
            isVerifiedInvite: e.isVerifiedInvite,
            eventDate: e.eventDate,
            eventTimestamp: e.eventTimestamp.toISOString(),
          })),
          stats: stats.map((s) => ({
            scope: s.scope,
            periodType: s.periodType,
            periodKey: s.periodKey,
            telegramChatId: s.telegramChatId,
            groupTitle: s.groupTitle,
            telegramUserId: s.telegramUserId,
            displayName: s.displayName,
            username: s.username,
            inviteCount: s.inviteCount,
            verifiedInviteCount: s.verifiedInviteCount,
          })),
          settings: settings.map((cfg) => ({
            scopeKey: cfg.scopeKey,
            groupTitle: cfg.groupTitle,
            trackingEnabled: cfg.trackingEnabled,
            notificationsEnabled: cfg.notificationsEnabled,
            logLifecycleEvents: cfg.logLifecycleEvents,
            retentionDays: cfg.retentionDays,
          })),
          auditLogs: auditLogs.map((a) => ({
            id: a.id,
            telegramChatId: a.telegramChatId,
            groupTitle: a.groupTitle,
            action: a.action,
            actorId: a.actorId,
            actorName: a.actorName,
          })),
        });
      } catch (error) {
        console.error('[VoiceInvites API] firestore mirror bundle failed:', error);
        res.status(500).json({ error: 'Unable to prepare Firestore mirror bundle.' });
      }
    }
  );

  const settingsBodySchema = z.object({
    scopeKey: z.string().min(1).max(64).default('global'),
    groupTitle: z.string().min(1).max(256).optional(),
    trackingEnabled: z.boolean().optional(),
    notificationsEnabled: z.boolean().optional(),
    logLifecycleEvents: z.boolean().optional(),
    notifyTargetChatId: z.string().max(64).nullable().optional(),
    retentionDays: z.number().int().min(1).max(3650).optional(),
  });

  app.patch(
    '/api/voice-invites/settings',
    requireAuth,
    requireAdmin,
    adminLimiter,
    async (req: AuthRequest, res) => {
      try {
        const parsed = settingsBodySchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: 'Invalid settings payload.', issues: parsed.error.issues });
          return;
        }
        const actorName =
          req.profile?.displayName || req.user?.email || req.user?.uid || 'Admin';
        const saved = await upsertVoiceInviteSetting({
          scopeKey: parsed.data.scopeKey,
          groupTitle:
            parsed.data.groupTitle ||
            (parsed.data.scopeKey === 'global'
              ? 'Global Default'
              : `Group ${parsed.data.scopeKey}`),
          trackingEnabled: parsed.data.trackingEnabled,
          notificationsEnabled: parsed.data.notificationsEnabled,
          logLifecycleEvents: parsed.data.logLifecycleEvents,
          notifyTargetChatId: parsed.data.notifyTargetChatId,
          retentionDays: parsed.data.retentionDays,
          actorId: req.user?.uid || 'admin',
          actorName,
          auditAction: 'settings_updated_via_dashboard',
        });
        res.json({ setting: saved });
      } catch (error) {
        console.error('[VoiceInvites API] update settings failed:', error);
        res.status(500).json({ error: 'Unable to update Voice Invite settings.' });
      }
    }
  );

  app.post(
    '/api/voice-invites/purge-retention',
    requireAuth,
    requireAdmin,
    adminLimiter,
    async (_req, res) => {
      try {
        const result = await purgeExpiredVoiceInviteData();
        res.json(result);
      } catch (error) {
        console.error('[VoiceInvites API] purge retention failed:', error);
        res.status(500).json({ error: 'Unable to run retention cleanup.' });
      }
    }
  );

  const clearBodySchema = z.object({
    confirm: z.literal(true),
    telegramChatId: z.string().max(64).optional(),
  });

  app.delete(
    '/api/voice-invites/history',
    requireAuth,
    requireAdmin,
    adminLimiter,
    async (req: AuthRequest, res) => {
      try {
        const parsed = clearBodySchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({
            error: 'Explicit confirmation { confirm: true } is required to clear history.',
          });
          return;
        }
        const actorName =
          req.profile?.displayName || req.user?.email || req.user?.uid || 'Admin';
        const cleared = await clearVoiceInviteHistory({
          telegramChatId: parsed.data.telegramChatId || 'GLOBAL',
          actorId: req.user?.uid || 'admin',
          actorName,
        });
        res.json(cleared);
      } catch (error) {
        console.error('[VoiceInvites API] clear history failed:', error);
        res.status(500).json({ error: 'Unable to clear Voice Invite history.' });
      }
    }
  );

  const mtprotoSchema = z.object({
    externalEventId: z.string().min(1).max(64),
    eventType: z
      .enum(['mtproto_invite', 'video_chat_participants_invited'])
      .optional(),
    telegramChatId: z.string().min(1).max(64),
    groupTitle: z.string().max(256).optional(),
    inviter: z
      .object({
        id: z.union([z.number(), z.string()]).nullable().optional(),
        first_name: z.string().nullable().optional(),
        last_name: z.string().nullable().optional(),
        username: z.string().nullable().optional(),
      })
      .nullable()
      .optional(),
    invitee: z
      .object({
        id: z.union([z.number(), z.string()]).nullable().optional(),
        first_name: z.string().nullable().optional(),
        last_name: z.string().nullable().optional(),
        username: z.string().nullable().optional(),
      })
      .nullable()
      .optional(),
    eventTimestampIso: z.string().optional(),
    verificationNote: z.string().max(128).optional(),
  });

  app.post('/api/voice-invites/mtproto-event', adminLimiter, async (req, res) => {
    const authHeader = req.headers.authorization;
    const bearer = authHeader?.startsWith('Bearer ')
      ? authHeader.slice(7).trim()
      : undefined;
    const headerSecret =
      (typeof req.headers['x-worker-secret'] === 'string'
        ? req.headers['x-worker-secret']
        : undefined) || bearer;

    if (!verifyMtprotoSecret(headerSecret)) {
      res.status(401).json({ error: 'Unauthorized MTProto bridge secret.' });
      return;
    }

    const parsed = mtprotoSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid MTProto event payload.', issues: parsed.error.issues });
      return;
    }

    try {
      const outcome = await ingestMtprotoVoiceEvent(parsed.data);
      res.json(outcome);
    } catch (error) {
      console.error('[VoiceInvites API] mtproto-event failed:', error);
      res.status(500).json({ error: 'Unable to record MTProto voice invite event.' });
    }
  });
}
