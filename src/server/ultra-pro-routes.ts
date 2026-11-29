import type { Express, Response } from 'express';
import { and, desc, eq, ilike, inArray, or, sql } from 'drizzle-orm';
import firebaseConfig from '../../firebase-applet-config.json';
import { db } from '../db/index.ts';
import {
  activityEvents,
  aiChatMessages,
  aiChatSessions,
  auditLogs,
  botLogs,
  broadcastJobs,
  broadcastLogs,
  channels,
  connectedBots,
  groupFilters,
  groupMembers,
  groupSettings,
  groupWarnings,
  groups,
  profiles,
  tagOptOuts,
  tagTasks,
  telegramUsers,
} from '../db/schema.ts';
import { optionalAuth, requireAuth, type AuthRequest } from '../middleware/auth.ts';
import { getIntegrationStatus } from './telegram.ts';
import { BOT_COMMAND_DEFINITIONS } from './bot-registry.ts';
import { getAiChatbotConfig } from './ai-chatbot.ts';
import { getPeriodKeys } from './ranking.ts';

function toNum(v: unknown): number {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function redactEmail(email: string | null | undefined, isAdmin: boolean): string | null {
  if (!email) return null;
  if (isAdmin) return email;
  const parts = email.split('@');
  if (parts.length !== 2) return '***';
  const local = parts[0];
  return `${local.slice(0, 2)}***@${parts[1]}`;
}

export function registerUltraProRoutes(app: Express): void {
  /**
   * 1. GET /api/dashboard/ultra-metrics
   * Real-time platform KPIs for ULTRA PRO MAX Dashboard & Home:
   * Total Members, Total Groups, Total Channels, Total Messages, Total XP,
   * Active Bots, Total Clone Bots, Online Status, Recent Activities,
   * Live Ranking, Broadcast Statistics, System Health.
   */
  app.get('/api/dashboard/ultra-metrics', optionalAuth, async (req: AuthRequest, res: Response) => {
    try {
      const dbStart = Date.now();
      const [
        groupAgg,
        channelAgg,
        eventAgg,
        botAgg,
        broadcastAgg,
        trackedMemberAgg,
        telegramUserAgg,
        tagTaskAgg,
        aiAgg,
        topGroupsRows,
        recentEventsRows,
        recentBroadcastRows,
        integration,
      ] = await Promise.all([
        db
          .select({
            totalGroups: sql<number>`count(*)::int`,
            activeGroups: sql<number>`count(*) filter (where ${groups.isActive} = true)::int`,
            totalGroupMembers: sql<number>`coalesce(sum(${groups.memberCount}), 0)::int`,
            totalXp: sql<number>`coalesce(sum(${groups.xp}), 0)::bigint`,
            totalEventsOnGroups: sql<number>`coalesce(sum(${groups.totalVerifiedEvents}), 0)::int`,
          })
          .from(groups),
        db
          .select({
            totalChannels: sql<number>`count(*)::int`,
            activeChannels: sql<number>`count(*) filter (where ${channels.isActive} = true)::int`,
            totalSubscribers: sql<number>`coalesce(sum(${channels.memberCount}), 0)::int`,
          })
          .from(channels),
        db
          .select({
            totalMessages: sql<number>`count(*) filter (where ${activityEvents.eventType} = 'message' and ${activityEvents.isAccepted} = true)::int`,
            totalEvents: sql<number>`count(*)::int`,
            rejectedSpam: sql<number>`count(*) filter (where ${activityEvents.isAccepted} = false)::int`,
          })
          .from(activityEvents),
        db
          .select({
            totalBots: sql<number>`count(*)::int`,
            activeBots: sql<number>`count(*) filter (where ${connectedBots.isActive} = true or ${connectedBots.runtimeStatus} = 'active')::int`,
            totalCloneBots: sql<number>`count(*) filter (where ${connectedBots.isPrimary} = false)::int`,
            activeCloneBots: sql<number>`count(*) filter (where ${connectedBots.isPrimary} = false and (${connectedBots.isActive} = true or ${connectedBots.runtimeStatus} = 'active'))::int`,
          })
          .from(connectedBots),
        db
          .select({
            totalJobs: sql<number>`count(*)::int`,
            runningJobs: sql<number>`count(*) filter (where ${broadcastJobs.status} = 'running')::int`,
            completedJobs: sql<number>`count(*) filter (where ${broadcastJobs.status} = 'completed')::int`,
            totalSent: sql<number>`coalesce(sum(${broadcastJobs.sentCount}), 0)::int`,
            totalFailed: sql<number>`coalesce(sum(${broadcastJobs.failedCount}), 0)::int`,
            totalSkipped: sql<number>`coalesce(sum(${broadcastJobs.skippedCount}), 0)::int`,
          })
          .from(broadcastJobs),
        db
          .select({
            trackedMembers: sql<number>`count(*)::int`,
            totalMemberMessages: sql<number>`coalesce(sum(${groupMembers.messageCount}), 0)::int`,
          })
          .from(groupMembers),
        db
          .select({
            totalTelegramUsers: sql<number>`count(*)::int`,
            dmEligibleUsers: sql<number>`count(*) filter (where ${telegramUsers.canReceiveDm} = true and ${telegramUsers.isBlocked} = false)::int`,
          })
          .from(telegramUsers),
        db
          .select({
            totalTasks: sql<number>`count(*)::int`,
            runningTasks: sql<number>`count(*) filter (where ${tagTasks.status} = 'running')::int`,
            totalTagged: sql<number>`coalesce(sum(${tagTasks.taggedCount}), 0)::int`,
          })
          .from(tagTasks),
        db
          .select({
            sessions: sql<number>`count(*)::int`,
          })
          .from(aiChatSessions),
        db
          .select({
            id: groups.id,
            title: groups.title,
            username: groups.username,
            memberCount: groups.memberCount,
            allTimeScore: groups.allTimeScore,
            allTimeRank: groups.allTimeRank,
            xp: groups.xp,
            level: groups.level,
            totalVerifiedEvents: groups.totalVerifiedEvents,
            countryCode: groups.countryCode,
            lastEventAt: groups.lastEventAt,
          })
          .from(groups)
          .where(eq(groups.isActive, true))
          .orderBy(desc(groups.allTimeScore))
          .limit(10),
        db
          .select({
            id: activityEvents.id,
            groupId: activityEvents.groupId,
            groupTitle: groups.title,
            eventType: activityEvents.eventType,
            pointsAwarded: activityEvents.pointsAwarded,
            isAccepted: activityEvents.isAccepted,
            rejectionReason: activityEvents.rejectionReason,
            eventTimestamp: activityEvents.eventTimestamp,
          })
          .from(activityEvents)
          .leftJoin(groups, eq(activityEvents.groupId, groups.id))
          .orderBy(desc(activityEvents.eventTimestamp))
          .limit(12),
        db
          .select({
            id: broadcastJobs.id,
            title: broadcastJobs.title,
            targetType: broadcastJobs.targetType,
            status: broadcastJobs.status,
            sentCount: broadcastJobs.sentCount,
            failedCount: broadcastJobs.failedCount,
            totalRecipients: broadcastJobs.totalRecipients,
            createdAt: broadcastJobs.createdAt,
          })
          .from(broadcastJobs)
          .orderBy(desc(broadcastJobs.createdAt))
          .limit(6),
        getIntegrationStatus(false),
      ]);

      const dbLatencyMs = Date.now() - dbStart;
      const g = groupAgg[0];
      const c = channelAgg[0];
      const e = eventAgg[0];
      const b = botAgg[0];
      const br = broadcastAgg[0];
      const tm = trackedMemberAgg[0];
      const tu = telegramUserAgg[0];
      const tt = tagTaskAgg[0];

      const mainBotOnline = Boolean(integration.botConnected);
      const totalActiveBots = (mainBotOnline ? 1 : 0) + toNum(b?.activeCloneBots);
      const totalMembers = Math.max(
        toNum(g?.totalGroupMembers),
        toNum(tm?.trackedMembers) + toNum(tu?.totalTelegramUsers)
      );
      const totalMessages = Math.max(
        toNum(e?.totalMessages),
        toNum(tm?.totalMemberMessages),
        toNum(g?.totalEventsOnGroups)
      );

      res.json({
        kpis: {
          totalMembers,
          trackedGroupMembers: toNum(tm?.trackedMembers),
          totalTelegramUsers: toNum(tu?.totalTelegramUsers),
          dmEligibleUsers: toNum(tu?.dmEligibleUsers),
          totalGroups: toNum(g?.totalGroups),
          activeGroups: toNum(g?.activeGroups),
          totalChannels: toNum(c?.totalChannels),
          activeChannels: toNum(c?.activeChannels),
          totalChannelSubscribers: toNum(c?.totalSubscribers),
          totalMessages,
          totalVerifiedEvents: toNum(e?.totalEvents),
          rejectedSpam: toNum(e?.rejectedSpam),
          totalXp: toNum(g?.totalXp),
          activeBots: totalActiveBots,
          totalRegisteredBots: toNum(b?.totalBots) + (mainBotOnline ? 1 : 0),
          totalCloneBots: toNum(b?.totalCloneBots),
          activeCloneBots: toNum(b?.activeCloneBots),
          activeTagTasks: toNum(tt?.runningTasks),
          totalTagTasks: toNum(tt?.totalTasks),
          totalTaggedMembers: toNum(tt?.totalTagged),
          aiChatSessions: toNum(aiAgg[0]?.sessions),
        },
        onlineStatus: {
          mainBotOnline,
          mainBotUsername: integration.bot?.username || null,
          mainBotMode: integration.webhookConnected ? 'webhook' : 'polling',
          totalCommands: BOT_COMMAND_DEFINITIONS.length,
          aiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
          firebaseConfigured: Boolean(firebaseConfig.projectId),
          databaseHealthy: true,
        },
        broadcastStats: {
          totalJobs: toNum(br?.totalJobs),
          runningJobs: toNum(br?.runningJobs),
          completedJobs: toNum(br?.completedJobs),
          totalSent: toNum(br?.totalSent),
          totalFailed: toNum(br?.totalFailed),
          totalSkipped: toNum(br?.totalSkipped),
          recentJobs: recentBroadcastRows.map((j) => ({
            id: j.id,
            title: j.title || `${j.targetType} broadcast`,
            targetType: j.targetType,
            status: j.status,
            sentCount: j.sentCount,
            failedCount: j.failedCount,
            totalRecipients: j.totalRecipients,
            createdAt: j.createdAt.toISOString(),
          })),
        },
        liveRanking: topGroupsRows.map((row, idx) => ({
          id: row.id,
          rank: row.allTimeRank ?? idx + 1,
          title: row.title,
          username: row.username,
          memberCount: row.memberCount,
          score: toNum(row.allTimeScore),
          xp: row.xp,
          level: row.level,
          events: row.totalVerifiedEvents,
          countryCode: row.countryCode,
          lastEventAt: row.lastEventAt ? row.lastEventAt.toISOString() : null,
        })),
        recentActivities: recentEventsRows.map((ev) => ({
          id: ev.id,
          groupId: ev.groupId,
          groupTitle: ev.groupTitle || `Group #${ev.groupId}`,
          eventType: ev.eventType,
          pointsAwarded: toNum(ev.pointsAwarded),
          isAccepted: ev.isAccepted,
          rejectionReason: ev.rejectionReason,
          timestamp: ev.eventTimestamp.toISOString(),
        })),
        systemHealth: {
          dbLatencyMs,
          uptimeSeconds: Math.floor(process.uptime()),
          memoryUsedMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
          nodeVersion: process.version,
          environment: process.env.K_SERVICE ? 'cloud-run' : process.env.NODE_ENV || 'development',
          firebaseProjectId: firebaseConfig.projectId,
          viewerAuthenticated: Boolean(req.user),
        },
      });
    } catch (error) {
      console.error('Ultra metrics load failed:', error);
      res.status(500).json({ error: 'Unable to load real-time dashboard metrics.' });
    }
  });

  /**
   * 2. GET /api/members/overview
   * Real member directory backed by group_members, telegram_users, tag_opt_outs, and profiles.
   */
  app.get('/api/members/overview', optionalAuth, async (req: AuthRequest, res: Response) => {
    try {
      const search = String(req.query.search || '').trim().toLowerCase();
      const groupIdParam = req.query.groupId ? Number(req.query.groupId) : null;
      const roleFilter = String(req.query.filter || 'all');
      const limit = Math.min(Math.max(Number(req.query.limit || 100), 10), 250);
      const isAdmin = req.profile?.role === 'admin';

      const [memberRows, optOutRows, allGroupsRows, tgUsersCount, webProfilesRows] = await Promise.all([
        db
          .select({
            id: groupMembers.id,
            groupId: groupMembers.groupId,
            groupTitle: groups.title,
            telegramUserId: groupMembers.telegramUserId,
            username: groupMembers.username,
            firstName: groupMembers.firstName,
            lastName: groupMembers.lastName,
            isBot: groupMembers.isBot,
            isAdmin: groupMembers.isAdmin,
            status: groupMembers.status,
            messageCount: groupMembers.messageCount,
            lastSeenAt: groupMembers.lastSeenAt,
          })
          .from(groupMembers)
          .leftJoin(groups, eq(groupMembers.groupId, groups.id))
          .orderBy(desc(groupMembers.messageCount), desc(groupMembers.lastSeenAt))
          .limit(400),
        db
          .select({
            groupId: tagOptOuts.groupId,
            telegramUserId: tagOptOuts.telegramUserId,
          })
          .from(tagOptOuts),
        db
          .select({
            id: groups.id,
            title: groups.title,
            memberCount: groups.memberCount,
          })
          .from(groups)
          .where(eq(groups.isActive, true))
          .orderBy(desc(groups.memberCount)),
        db
          .select({
            total: sql<number>`count(*)::int`,
            dmReady: sql<number>`count(*) filter (where ${telegramUsers.canReceiveDm} = true and ${telegramUsers.isBlocked} = false)::int`,
            blocked: sql<number>`count(*) filter (where ${telegramUsers.isBlocked} = true)::int`,
          })
          .from(telegramUsers),
        db
          .select({
            id: profiles.id,
            displayName: profiles.displayName,
            email: profiles.email,
            telegramHandle: profiles.telegramHandle,
            role: profiles.role,
            createdAt: profiles.createdAt,
          })
          .from(profiles)
          .orderBy(desc(profiles.createdAt))
          .limit(50),
      ]);

      const optOutSet = new Set(optOutRows.map((o) => `${o.groupId}:${o.telegramUserId}`));

      let filtered = memberRows.map((m) => {
        const optedOut = optOutSet.has(`${m.groupId}:${m.telegramUserId}`);
        const estimatedXp = m.messageCount * 10;
        const level = Math.max(1, Math.floor(Math.sqrt(estimatedXp / 50)) + 1);
        return {
          id: m.id,
          groupId: m.groupId,
          groupTitle: m.groupTitle || `Group #${m.groupId}`,
          telegramUserId: m.telegramUserId,
          username: m.username,
          fullName: [m.firstName, m.lastName].filter(Boolean).join(' ').trim() || 'Telegram Member',
          isBot: m.isBot,
          isAdmin: m.isAdmin,
          status: m.status,
          optedOut,
          messageCount: m.messageCount,
          xp: estimatedXp,
          level,
          lastSeenAt: m.lastSeenAt.toISOString(),
        };
      });

      if (groupIdParam && Number.isFinite(groupIdParam)) {
        filtered = filtered.filter((m) => m.groupId === groupIdParam);
      }
      if (roleFilter === 'admins') {
        filtered = filtered.filter((m) => m.isAdmin || m.status === 'creator' || m.status === 'administrator');
      } else if (roleFilter === 'active') {
        filtered = filtered.filter((m) => m.messageCount > 0 && !m.isBot);
      } else if (roleFilter === 'opted_out') {
        filtered = filtered.filter((m) => m.optedOut);
      }
      if (search) {
        filtered = filtered.filter(
          (m) =>
            m.fullName.toLowerCase().includes(search) ||
            (m.username || '').toLowerCase().includes(search) ||
            m.telegramUserId.includes(search) ||
            m.groupTitle.toLowerCase().includes(search)
        );
      }

      const uniqueUserIds = new Set(memberRows.map((m) => m.telegramUserId));
      const adminCount = memberRows.filter(
        (m) => m.isAdmin || m.status === 'creator' || m.status === 'administrator'
      ).length;
      const totalGroupMembersSum = allGroupsRows.reduce((acc, g) => acc + g.memberCount, 0);

      res.json({
        summary: {
          totalGroupMembersReported: totalGroupMembersSum,
          trackedRecords: memberRows.length,
          uniqueTrackedUsers: uniqueUserIds.size,
          adminRecords: adminCount,
          optedOutCount: optOutRows.length,
          telegramDmUsers: toNum(tgUsersCount[0]?.total),
          dmEligibleUsers: toNum(tgUsersCount[0]?.dmReady),
          blockedUsers: toNum(tgUsersCount[0]?.blocked),
          webProfilesCount: webProfilesRows.length,
        },
        groups: allGroupsRows,
        members: filtered.slice(0, limit),
        webProfiles: webProfilesRows.map((p) => ({
          id: p.id,
          displayName: p.displayName || 'Member',
          email: redactEmail(p.email, isAdmin),
          telegramHandle: p.telegramHandle,
          role: p.role,
          createdAt: p.createdAt.toISOString(),
        })),
      });
    } catch (error) {
      console.error('Members overview failed:', error);
      res.status(500).json({ error: 'Unable to load member directory.' });
    }
  });

  /**
   * 3. GET /api/security/overview
   * Real per-group protection rules (Anti-Link, Anti-Spam, Anti-Flood, Welcome/Goodbye, Warnings, Filters).
   */
  app.get('/api/security/overview', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
      const isAdmin = req.profile?.role === 'admin';
      const uid = req.user!.uid;

      const accessibleGroups = isAdmin
        ? await db.select().from(groups).orderBy(desc(groups.memberCount))
        : await db
            .select()
            .from(groups)
            .where(eq(groups.registeredByUid, uid))
            .orderBy(desc(groups.memberCount));

      const groupIds = accessibleGroups.map((g) => g.id);

      const [settingsRows, warningsRows, filtersRows, securityLogsRows] = await Promise.all([
        groupIds.length > 0
          ? db.select().from(groupSettings).where(inArray(groupSettings.groupId, groupIds))
          : Promise.resolve([]),
        groupIds.length > 0
          ? db
              .select({
                groupId: groupWarnings.groupId,
                activeWarnings: sql<number>`count(*) filter (where ${groupWarnings.isActive} = true)::int`,
                totalWarnings: sql<number>`count(*)::int`,
              })
              .from(groupWarnings)
              .where(inArray(groupWarnings.groupId, groupIds))
              .groupBy(groupWarnings.groupId)
          : Promise.resolve([]),
        groupIds.length > 0
          ? db
              .select({
                groupId: groupFilters.groupId,
                filterCount: sql<number>`count(*)::int`,
              })
              .from(groupFilters)
              .where(inArray(groupFilters.groupId, groupIds))
              .groupBy(groupFilters.groupId)
          : Promise.resolve([]),
        db
          .select()
          .from(auditLogs)
          .orderBy(desc(auditLogs.createdAt))
          .limit(30),
      ]);

      const settingsMap = new Map(settingsRows.map((s) => [s.groupId, s]));
      const warningsMap = new Map(warningsRows.map((w) => [w.groupId, w]));
      const filtersMap = new Map(filtersRows.map((f) => [f.groupId, f]));

      const items = accessibleGroups.map((g) => {
        const s = settingsMap.get(g.id);
        const w = warningsMap.get(g.id);
        const f = filtersMap.get(g.id);
        return {
          groupId: g.id,
          title: g.title,
          username: g.username,
          telegramChatId: g.telegramChatId,
          memberCount: g.memberCount,
          botStatus: g.botStatus,
          canDeleteMessages: g.canDeleteMessages,
          canRestrictMembers: g.canRestrictMembers,
          canPinMessages: g.canPinMessages,
          settings: {
            antiSpamEnabled: s?.antiSpamEnabled ?? true,
            antiLinkEnabled: s?.antiLinkEnabled ?? false,
            antiFloodEnabled: s?.antiFloodEnabled ?? false,
            floodMaxMessages: s?.floodMaxMessages ?? 6,
            floodWindowSeconds: s?.floodWindowSeconds ?? 10,
            deleteFloodMessages: s?.deleteFloodMessages ?? false,
            welcomeEnabled: s?.welcomeEnabled ?? false,
            welcomeMessage:
              s?.welcomeMessage ??
              'Welcome {user} to {group}! Please review the group rules with /rules.',
            goodbyeEnabled: s?.goodbyeEnabled ?? false,
            goodbyeMessage: s?.goodbyeMessage ?? '{user} has left {group}.',
            moderationLogEnabled: s?.moderationLogEnabled ?? true,
            rulesText: s?.rulesText ?? '',
          },
          activeWarnings: toNum(w?.activeWarnings),
          totalWarnings: toNum(w?.totalWarnings),
          keywordFilters: toNum(f?.filterCount),
        };
      });

      const scopedLogs = isAdmin
        ? securityLogsRows
        : securityLogsRows.filter((l) => l.actorUid === uid || l.targetType === 'group_security');

      res.json({
        summary: {
          managedGroups: items.length,
          antiSpamActive: items.filter((i) => i.settings.antiSpamEnabled).length,
          antiLinkActive: items.filter((i) => i.settings.antiLinkEnabled).length,
          antiFloodActive: items.filter((i) => i.settings.antiFloodEnabled).length,
          welcomeActive: items.filter((i) => i.settings.welcomeEnabled).length,
          totalActiveWarnings: items.reduce((a, b) => a + b.activeWarnings, 0),
          totalKeywordFilters: items.reduce((a, b) => a + b.keywordFilters, 0),
        },
        groups: items,
        recentSecurityLogs: scopedLogs.slice(0, 20).map((l) => ({
          id: l.id,
          action: l.action,
          targetType: l.targetType,
          targetId: l.targetId,
          status: l.status,
          actorEmail: redactEmail(l.actorEmail, isAdmin),
          createdAt: l.createdAt.toISOString(),
        })),
      });
    } catch (error) {
      console.error('Security overview failed:', error);
      res.status(500).json({ error: 'Unable to load group security overview.' });
    }
  });

  /**
   * 4. PATCH /api/security/groups/:id
   * Real toggle/update for per-group security rules (owner or admin only).
   */
  app.patch('/api/security/groups/:id', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
      const groupId = Number(req.params.id);
      if (!Number.isInteger(groupId) || groupId <= 0) {
        res.status(400).json({ error: 'Invalid group ID.' });
        return;
      }

      const [groupRow] = await db.select().from(groups).where(eq(groups.id, groupId)).limit(1);
      if (!groupRow) {
        res.status(404).json({ error: 'Group not found.' });
        return;
      }

      const isAdmin = req.profile?.role === 'admin';
      if (!isAdmin && groupRow.registeredByUid !== req.user!.uid) {
        res.status(403).json({ error: 'Only the group owner or platform admin can update security settings.' });
        return;
      }

      const body = req.body ?? {};
      const updates: Partial<typeof groupSettings.$inferInsert> = {
        updatedByUid: req.user!.uid,
        updatedAt: new Date(),
      };

      if (typeof body.antiSpamEnabled === 'boolean') updates.antiSpamEnabled = body.antiSpamEnabled;
      if (typeof body.antiLinkEnabled === 'boolean') updates.antiLinkEnabled = body.antiLinkEnabled;
      if (typeof body.antiFloodEnabled === 'boolean') updates.antiFloodEnabled = body.antiFloodEnabled;
      if (typeof body.deleteFloodMessages === 'boolean') updates.deleteFloodMessages = body.deleteFloodMessages;
      if (typeof body.welcomeEnabled === 'boolean') updates.welcomeEnabled = body.welcomeEnabled;
      if (typeof body.goodbyeEnabled === 'boolean') updates.goodbyeEnabled = body.goodbyeEnabled;
      if (typeof body.moderationLogEnabled === 'boolean') updates.moderationLogEnabled = body.moderationLogEnabled;
      if (typeof body.floodMaxMessages === 'number') {
        updates.floodMaxMessages = Math.min(Math.max(Math.round(body.floodMaxMessages), 2), 30);
      }
      if (typeof body.floodWindowSeconds === 'number') {
        updates.floodWindowSeconds = Math.min(Math.max(Math.round(body.floodWindowSeconds), 3), 120);
      }
      if (typeof body.welcomeMessage === 'string') updates.welcomeMessage = body.welcomeMessage.slice(0, 1000);
      if (typeof body.goodbyeMessage === 'string') updates.goodbyeMessage = body.goodbyeMessage.slice(0, 1000);
      if (typeof body.rulesText === 'string') updates.rulesText = body.rulesText.slice(0, 3000);

      const [existing] = await db
        .select()
        .from(groupSettings)
        .where(eq(groupSettings.groupId, groupId))
        .limit(1);

      let saved;
      if (existing) {
        const [updated] = await db
          .update(groupSettings)
          .set(updates)
          .where(eq(groupSettings.groupId, groupId))
          .returning();
        saved = updated;
      } else {
        const [inserted] = await db
          .insert(groupSettings)
          .values({
            groupId,
            ...updates,
          })
          .returning();
        saved = inserted;
      }

      await db.insert(auditLogs).values({
        actorUid: req.user!.uid,
        actorEmail: req.profile?.email ?? null,
        action: 'security_settings_updated',
        targetType: 'group_security',
        targetId: String(groupId),
        status: 'success',
        details: {
          groupTitle: groupRow.title,
          antiSpamEnabled: saved.antiSpamEnabled,
          antiLinkEnabled: saved.antiLinkEnabled,
          antiFloodEnabled: saved.antiFloodEnabled,
          welcomeEnabled: saved.welcomeEnabled,
        },
      });

      res.json({ ok: true, settings: saved });
    } catch (error) {
      console.error('Security settings update failed:', error);
      res.status(500).json({ error: 'Unable to save group security settings.' });
    }
  });

  /**
   * 5. GET /api/activity-logs
   * Unified real-time log explorer combining audit_logs, bot_logs, broadcast_logs, and activity_events.
   */
  app.get('/api/activity-logs', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
      const category = String(req.query.category || 'all');
      const level = String(req.query.level || 'all');
      const search = String(req.query.search || '').trim().toLowerCase();
      const limit = Math.min(Math.max(Number(req.query.limit || 100), 20), 200);
      const isAdmin = req.profile?.role === 'admin';
      const uid = req.user!.uid;

      const ownedBots = isAdmin
        ? null
        : await db
            .select({ id: connectedBots.id })
            .from(connectedBots)
            .where(eq(connectedBots.ownerUid, uid));
      const ownedBotIds = ownedBots ? ownedBots.map((b) => b.id) : null;

      const ownedGroups = isAdmin
        ? null
        : await db
            .select({ id: groups.id })
            .from(groups)
            .where(eq(groups.registeredByUid, uid));
      const ownedGroupIds = ownedGroups ? ownedGroups.map((g) => g.id) : null;

      const [audits, bots, broadcasts, events] = await Promise.all([
        category === 'all' || category === 'audit'
          ? isAdmin
            ? db.select().from(auditLogs).orderBy(desc(auditLogs.createdAt)).limit(60)
            : db
                .select()
                .from(auditLogs)
                .where(eq(auditLogs.actorUid, uid))
                .orderBy(desc(auditLogs.createdAt))
                .limit(60)
          : Promise.resolve([]),
        category === 'all' || category === 'bots'
          ? isAdmin
            ? db
                .select({
                  id: botLogs.id,
                  botId: botLogs.botId,
                  botName: connectedBots.displayName,
                  level: botLogs.level,
                  event: botLogs.event,
                  message: botLogs.message,
                  createdAt: botLogs.createdAt,
                })
                .from(botLogs)
                .leftJoin(connectedBots, eq(botLogs.botId, connectedBots.id))
                .orderBy(desc(botLogs.createdAt))
                .limit(60)
            : ownedBotIds && ownedBotIds.length > 0
              ? db
                  .select({
                    id: botLogs.id,
                    botId: botLogs.botId,
                    botName: connectedBots.displayName,
                    level: botLogs.level,
                    event: botLogs.event,
                    message: botLogs.message,
                    createdAt: botLogs.createdAt,
                  })
                  .from(botLogs)
                  .leftJoin(connectedBots, eq(botLogs.botId, connectedBots.id))
                  .where(inArray(botLogs.botId, ownedBotIds))
                  .orderBy(desc(botLogs.createdAt))
                  .limit(60)
              : Promise.resolve([])
          : Promise.resolve([]),
        category === 'all' || category === 'broadcast'
          ? db
              .select({
                id: broadcastLogs.id,
                jobId: broadcastLogs.jobId,
                level: broadcastLogs.level,
                event: broadcastLogs.event,
                message: broadcastLogs.message,
                createdAt: broadcastLogs.createdAt,
                createdByUid: broadcastJobs.createdByUid,
              })
              .from(broadcastLogs)
              .leftJoin(broadcastJobs, eq(broadcastLogs.jobId, broadcastJobs.id))
              .where(isAdmin ? undefined : eq(broadcastJobs.createdByUid, uid))
              .orderBy(desc(broadcastLogs.createdAt))
              .limit(60)
          : Promise.resolve([]),
        category === 'all' || category === 'activity'
          ? isAdmin
            ? db
                .select({
                  id: activityEvents.id,
                  groupTitle: groups.title,
                  eventType: activityEvents.eventType,
                  pointsAwarded: activityEvents.pointsAwarded,
                  isAccepted: activityEvents.isAccepted,
                  rejectionReason: activityEvents.rejectionReason,
                  eventTimestamp: activityEvents.eventTimestamp,
                })
                .from(activityEvents)
                .leftJoin(groups, eq(activityEvents.groupId, groups.id))
                .orderBy(desc(activityEvents.eventTimestamp))
                .limit(60)
            : ownedGroupIds && ownedGroupIds.length > 0
              ? db
                  .select({
                    id: activityEvents.id,
                    groupTitle: groups.title,
                    eventType: activityEvents.eventType,
                    pointsAwarded: activityEvents.pointsAwarded,
                    isAccepted: activityEvents.isAccepted,
                    rejectionReason: activityEvents.rejectionReason,
                    eventTimestamp: activityEvents.eventTimestamp,
                  })
                  .from(activityEvents)
                  .leftJoin(groups, eq(activityEvents.groupId, groups.id))
                  .where(inArray(activityEvents.groupId, ownedGroupIds))
                  .orderBy(desc(activityEvents.eventTimestamp))
                  .limit(60)
              : Promise.resolve([])
          : Promise.resolve([]),
      ]);

      type UnifiedLog = {
        id: string;
        category: 'audit' | 'bots' | 'broadcast' | 'activity';
        level: 'info' | 'warn' | 'error';
        source: string;
        event: string;
        message: string;
        timestamp: string;
      };

      const unified: UnifiedLog[] = [
        ...audits.map((a) => ({
          id: `audit-${a.id}`,
          category: 'audit' as const,
          level: (a.status === 'error' ? 'error' : a.status === 'rejected' ? 'warn' : 'info') as
            | 'info'
            | 'warn'
            | 'error',
          source: a.targetType,
          event: a.action,
          message: `${a.action} on ${a.targetType}${a.targetId ? ` #${a.targetId}` : ''} (${a.status})`,
          timestamp: a.createdAt.toISOString(),
        })),
        ...bots.map((b) => ({
          id: `bot-${b.id}`,
          category: 'bots' as const,
          level: (b.level === 'error' ? 'error' : b.level === 'warn' ? 'warn' : 'info') as
            | 'info'
            | 'warn'
            | 'error',
          source: b.botName || `Bot #${b.botId}`,
          event: b.event,
          message: b.message,
          timestamp: b.createdAt.toISOString(),
        })),
        ...broadcasts.map((br) => ({
          id: `broadcast-${br.id}`,
          category: 'broadcast' as const,
          level: (br.level === 'error' ? 'error' : br.level === 'warn' ? 'warn' : 'info') as
            | 'info'
            | 'warn'
            | 'error',
          source: `Broadcast #${br.jobId}`,
          event: br.event,
          message: br.message,
          timestamp: br.createdAt.toISOString(),
        })),
        ...events.map((ev) => ({
          id: `activity-${ev.id}`,
          category: 'activity' as const,
          level: (ev.isAccepted ? 'info' : 'warn') as 'info' | 'warn' | 'error',
          source: ev.groupTitle || 'Telegram Group',
          event: ev.eventType,
          message: ev.isAccepted
            ? `Verified ${ev.eventType} (+${toNum(ev.pointsAwarded).toFixed(2)} pts)`
            : `Filtered ${ev.eventType} (${ev.rejectionReason || 'anti-spam rule'})`,
          timestamp: ev.eventTimestamp.toISOString(),
        })),
      ].sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());

      const filtered = unified.filter((item) => {
        if (level !== 'all' && item.level !== level) return false;
        if (search) {
          return (
            item.message.toLowerCase().includes(search) ||
            item.source.toLowerCase().includes(search) ||
            item.event.toLowerCase().includes(search)
          );
        }
        return true;
      });

      res.json({
        scope: isAdmin ? 'platform' : 'personal',
        counts: {
          total: unified.length,
          audit: audits.length,
          bots: bots.length,
          broadcast: broadcasts.length,
          activity: events.length,
          errors: unified.filter((i) => i.level === 'error').length,
          warnings: unified.filter((i) => i.level === 'warn').length,
        },
        items: filtered.slice(0, limit),
      });
    } catch (error) {
      console.error('Activity logs load failed:', error);
      res.status(500).json({ error: 'Unable to load activity logs.' });
    }
  });

  /**
   * 6. GET /api/system/platform-status
   * Real Firebase Auth/Project compatibility, PostgreSQL table counts, Telegram API, Gemini AI, and Cloud Run status.
   */
  app.get('/api/system/platform-status', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
      const dbStart = Date.now();
      const [
        countsRows,
        integration,
        aiConfig,
      ] = await Promise.all([
        db.execute(sql`
          SELECT
            (SELECT count(*)::int FROM profiles) AS profiles_count,
            (SELECT count(*)::int FROM groups) AS groups_count,
            (SELECT count(*)::int FROM channels) AS channels_count,
            (SELECT count(*)::int FROM group_members) AS group_members_count,
            (SELECT count(*)::int FROM telegram_users) AS telegram_users_count,
            (SELECT count(*)::int FROM activity_events) AS activity_events_count,
            (SELECT count(*)::int FROM connected_bots) AS connected_bots_count,
            (SELECT count(*)::int FROM broadcast_jobs) AS broadcast_jobs_count,
            (SELECT count(*)::int FROM tag_tasks) AS tag_tasks_count,
            (SELECT count(*)::int FROM ai_chat_sessions) AS ai_chat_sessions_count,
            (SELECT count(*)::int FROM ai_chat_messages) AS ai_chat_messages_count,
            (SELECT count(*)::int FROM audit_logs) AS audit_logs_count
        `),
        getIntegrationStatus(false),
        getAiChatbotConfig(false),
      ]);
      const dbLatencyMs = Date.now() - dbStart;
      const row = (countsRows.rows?.[0] || {}) as Record<string, unknown>;

      res.json({
        firebase: {
          projectId: firebaseConfig.projectId,
          authDomain: firebaseConfig.authDomain,
          firestoreDatabaseId: firebaseConfig.firestoreDatabaseId || '(default)',
          storageBucket: firebaseConfig.storageBucket || null,
          adminSdkInitialized: true,
          tokenVerified: Boolean(req.user?.uid),
          verifiedUid: req.user?.uid || null,
          verifiedEmail: req.profile?.email || null,
          role: req.profile?.role || 'member',
        },
        database: {
          engine: 'Cloud SQL PostgreSQL (Drizzle ORM)',
          connected: true,
          latencyMs: dbLatencyMs,
          tables: {
            profiles: toNum(row.profiles_count),
            groups: toNum(row.groups_count),
            channels: toNum(row.channels_count),
            groupMembers: toNum(row.group_members_count),
            telegramUsers: toNum(row.telegram_users_count),
            activityEvents: toNum(row.activity_events_count),
            connectedBots: toNum(row.connected_bots_count),
            broadcastJobs: toNum(row.broadcast_jobs_count),
            tagTasks: toNum(row.tag_tasks_count),
            aiChatSessions: toNum(row.ai_chat_sessions_count),
            aiChatMessages: toNum(row.ai_chat_messages_count),
            auditLogs: toNum(row.audit_logs_count),
          },
        },
        telegram: {
          tokenConfigured: integration.telegramTokenConfigured,
          botConnected: integration.botConnected,
          botUsername: integration.bot?.username || null,
          botName: integration.bot?.firstName || null,
          webhookConnected: integration.webhookConnected,
          pollerRunning: false,
          registeredCommandsCount: BOT_COMMAND_DEFINITIONS.length,
          lastWebhookError: integration.webhook?.lastErrorMessage || null,
        },
        aiAssistant: {
          geminiApiKeyConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
          enabled: aiConfig.enabled,
          privateChatEnabled: aiConfig.replyInPrivate,
          groupMentionEnabled: aiConfig.replyInGroupsOnMentionOrReply,
          activeModel: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
          assistantName: aiConfig.botPersonaName,
        },
        cloudRun: {
          isCloudRun: Boolean(process.env.K_SERVICE),
          serviceName: process.env.K_SERVICE || 'local-dev-server',
          revision: process.env.K_REVISION || 'workspace-live',
          port: Number(process.env.PORT || 3000),
          nodeVersion: process.version,
          uptimeSeconds: Math.floor(process.uptime()),
          memoryRssMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
        },
      });
    } catch (error) {
      console.error('Platform status check failed:', error);
      res.status(500).json({ error: 'Unable to check live platform status.' });
    }
  });

  /**
   * Member Rankings & Activity Center Endpoints
   */
  app.get('/api/members/rankings', optionalAuth, async (req: AuthRequest, res: Response) => {
    try {
      const period = String(req.query.period || 'all_time'); // 'today' | 'weekly' | 'monthly' | 'all_time'
      const groupIdParam = req.query.groupId ? Number(req.query.groupId) : null;
      const search = String(req.query.search || '').trim();
      const sortParam = String(req.query.sort || 'messages'); // 'messages' | 'xp' | 'name'

      const periods = getPeriodKeys(new Date());
      const periodKey =
        period === 'today'
          ? periods.scoreDate
          : period === 'weekly'
            ? periods.scoreWeek
            : period === 'monthly'
              ? periods.scoreMonth
              : 'all_time';

      const conditions = [eq(groupMembers.isBot, false)];
      if (groupIdParam && Number.isFinite(groupIdParam)) {
        conditions.push(eq(groupMembers.groupId, groupIdParam));
      }
      if (search) {
        const pattern = `%${search}%`;
        conditions.push(
          or(
            ilike(groupMembers.firstName, pattern),
            ilike(groupMembers.lastName, pattern),
            ilike(groupMembers.username, pattern),
            ilike(groupMembers.telegramUserId, pattern),
            ilike(groups.title, pattern)
          ) as any
        );
      }

      const members = await db
        .select({
          id: groupMembers.id,
          groupId: groupMembers.groupId,
          groupTitle: groups.title,
          groupUsername: groups.username,
          telegramUserId: groupMembers.telegramUserId,
          username: groupMembers.username,
          firstName: groupMembers.firstName,
          lastName: groupMembers.lastName,
          isBot: groupMembers.isBot,
          isAdmin: groupMembers.isAdmin,
          status: groupMembers.status,
          totalMessages: groupMembers.messageCount,
          lastSeenAt: groupMembers.lastSeenAt,
        })
        .from(groupMembers)
        .leftJoin(groups, eq(groupMembers.groupId, groups.id))
        .where(and(...conditions));

      const results = await Promise.all(
        members.map(async (m) => {
          let periodMessages = m.totalMessages;
          if (period === 'today') {
            const ev = await db
              .select({ cnt: sql<number>`count(*)::int` })
              .from(activityEvents)
              .where(
                and(
                  eq(activityEvents.groupId, m.groupId),
                  eq(activityEvents.actorHash, sql`encode(digest(${m.telegramUserId}, 'sha256'), 'hex')`),
                  eq(activityEvents.eventDate, periods.scoreDate)
                )
              );
            periodMessages = ev[0]?.cnt ?? 0;
          } else if (period === 'weekly') {
            const ev = await db
              .select({ cnt: sql<number>`count(*)::int` })
              .from(activityEvents)
              .where(
                and(
                  eq(activityEvents.groupId, m.groupId),
                  eq(activityEvents.actorHash, sql`encode(digest(${m.telegramUserId}, 'sha256'), 'hex')`),
                  eq(activityEvents.eventWeek, periods.scoreWeek)
                )
              );
            periodMessages = ev[0]?.cnt ?? 0;
          } else if (period === 'monthly') {
            const ev = await db
              .select({ cnt: sql<number>`count(*)::int` })
              .from(activityEvents)
              .where(
                and(
                  eq(activityEvents.groupId, m.groupId),
                  eq(activityEvents.actorHash, sql`encode(digest(${m.telegramUserId}, 'sha256'), 'hex')`),
                  eq(activityEvents.eventMonth, periods.scoreMonth)
                )
              );
            periodMessages = ev[0]?.cnt ?? 0;
          }

          const totalXp = Math.round(m.totalMessages * 10);
          const periodXp = Math.round(periodMessages * 10);
          const level = Math.floor(totalXp / 100) + 1;

          return {
            ...m,
            periodMessages,
            periodXp,
            totalXp,
            level,
          };
        })
      );

      results.sort((a, b) => {
        if (sortParam === 'xp') return b.periodXp - a.periodXp;
        if (sortParam === 'name') return (a.firstName || '').localeCompare(b.firstName || '');
        return b.periodMessages - a.periodMessages;
      });

      const ranked = results.map((r, idx) => ({
        ...r,
        rank: idx + 1,
      }));

      res.json({
        period,
        periodKey,
        totalCount: ranked.length,
        members: ranked,
      });
    } catch (err) {
      console.error('Failed to load member rankings:', err);
      res.status(500).json({ error: 'Unable to load member activity rankings.' });
    }
  });

  app.get('/api/members/profile', optionalAuth, async (req: AuthRequest, res: Response) => {
    try {
      const telegramUserId = String(req.query.telegramUserId || '');
      const groupId = req.query.groupId ? Number(req.query.groupId) : null;
      if (!telegramUserId) {
        return res.status(400).json({ error: 'telegramUserId is required' });
      }

      const profileConditions = [eq(groupMembers.telegramUserId, telegramUserId)];
      if (groupId && Number.isFinite(groupId)) {
        profileConditions.push(eq(groupMembers.groupId, groupId));
      }

      const memberRecords = await db
        .select({
          id: groupMembers.id,
          groupId: groupMembers.groupId,
          groupTitle: groups.title,
          telegramUserId: groupMembers.telegramUserId,
          username: groupMembers.username,
          firstName: groupMembers.firstName,
          lastName: groupMembers.lastName,
          isBot: groupMembers.isBot,
          isAdmin: groupMembers.isAdmin,
          status: groupMembers.status,
          totalMessages: groupMembers.messageCount,
          lastSeenAt: groupMembers.lastSeenAt,
        })
        .from(groupMembers)
        .leftJoin(groups, eq(groupMembers.groupId, groups.id))
        .where(and(...profileConditions));
      if (memberRecords.length === 0) {
        return res.status(404).json({ error: 'Member not found' });
      }

      const primary = memberRecords[0];
      const periods = getPeriodKeys(new Date());

      const [todayEv, weekEv, monthEv] = await Promise.all([
        db
          .select({ cnt: sql<number>`count(*)::int` })
          .from(activityEvents)
          .where(
            and(
              eq(activityEvents.actorHash, sql`encode(digest(${telegramUserId}, 'sha256'), 'hex')`),
              eq(activityEvents.eventDate, periods.scoreDate)
            )
          ),
        db
          .select({ cnt: sql<number>`count(*)::int` })
          .from(activityEvents)
          .where(
            and(
              eq(activityEvents.actorHash, sql`encode(digest(${telegramUserId}, 'sha256'), 'hex')`),
              eq(activityEvents.eventWeek, periods.scoreWeek)
            )
          ),
        db
          .select({ cnt: sql<number>`count(*)::int` })
          .from(activityEvents)
          .where(
            and(
              eq(activityEvents.actorHash, sql`encode(digest(${telegramUserId}, 'sha256'), 'hex')`),
              eq(activityEvents.eventMonth, periods.scoreMonth)
            )
          ),
      ]);

      const todayMessages = todayEv[0]?.cnt ?? 0;
      const weeklyMessages = weekEv[0]?.cnt ?? 0;
      const monthlyMessages = monthEv[0]?.cnt ?? 0;
      const totalMessages = primary.totalMessages;
      const totalXp = Math.round(totalMessages * 10);
      const todayXp = Math.round(todayMessages * 10);
      const level = Math.floor(totalXp / 100) + 1;

      res.json({
        member: {
          ...primary,
          todayMessages,
          weeklyMessages,
          monthlyMessages,
          totalMessages,
          todayXp,
          totalXp,
          level,
        },
        groups: memberRecords,
      });
    } catch (err) {
      console.error('Failed to load member profile:', err);
      res.status(500).json({ error: 'Unable to load member activity profile.' });
    }
  });
}
