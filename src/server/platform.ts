import { and, desc, eq, gte, sql } from 'drizzle-orm';
import { db, withDbRetry } from '../db/index.ts';
import {
  achievements,
  activityEvents,
  botChannels,
  botGroups,
  botOwners,
  botSettings,
  broadcastJobs,
  broadcastRecipients,
  channels,
  connectedBots,
  dailyScores,
  featureRequests,
  groupLocks,
  groupReports,
  groupSettings,
  groupWarnings,
  groups,
  monthlyScores,
  musicGroupSettings,
  musicPlaylists,
  musicTracks,
  notifications,
  profiles,
  rankingSnapshots,
  releases,
  scoreRules,
  systemSettings,
  telegramUsers,
  userPermissions,
  weeklyScores,
} from '../db/schema.ts';

// ============================================================
// XP, Level, Trophy & Achievement Engine (100% Real Verified Data)
// ============================================================

export function computeGroupXpAndLevel(params: {
  allTimeScore: number;
  totalVerifiedEvents: number;
  totalVerifiedJoins: number;
  memberCount: number;
}): { xp: number; level: number; nextLevelXp: number; levelProgressPct: number } {
  const scorePart = Math.max(0, Math.round(params.allTimeScore * 10));
  const eventPart = Math.max(0, params.totalVerifiedEvents * 2);
  const joinPart = Math.max(0, params.totalVerifiedJoins * 5);
  const memberPart = Math.max(0, Math.min(params.memberCount, 5000));
  const xp = scorePart + eventPart + joinPart + memberPart;

  // Deterministic level curve: Level 1 = 0..199, Level 2 = 200..499, etc.
  const level = Math.max(1, Math.floor(Math.sqrt(xp / 100)) + 1);
  const currentFloor = Math.pow(level - 1, 2) * 100;
  const nextLevelXp = Math.pow(level, 2) * 100;
  const span = Math.max(1, nextLevelXp - currentFloor);
  const levelProgressPct = Math.min(
    100,
    Math.max(0, Math.round(((xp - currentFloor) / span) * 100))
  );

  return { xp, level, nextLevelXp, levelProgressPct };
}

export function getTrophyTier(rank: number | null): 'champion' | 'gold' | 'silver' | 'bronze' | 'contender' | null {
  if (!rank || rank <= 0) return null;
  if (rank === 1) return 'champion';
  if (rank <= 3) return 'gold';
  if (rank <= 10) return 'silver';
  if (rank <= 20) return 'bronze';
  return 'contender';
}

interface BadgeRule {
  badgeKey: string;
  title: string;
  description: string;
  tier: 'bronze' | 'silver' | 'gold' | 'platinum';
  check: (g: typeof groups.$inferSelect) => boolean;
}

const BADGE_RULES: BadgeRule[] = [
  {
    badgeKey: 'verified_connected',
    title: 'Verified Telegram Group',
    description: 'Confirmed active bot connection via Telegram Bot API.',
    tier: 'bronze',
    check: (g) => g.isVerified && g.isActive,
  },
  {
    badgeKey: 'admin_empowered',
    title: 'Admin Bot Enabled',
    description: 'Authorized bot has administrator privileges for full analytics & moderation.',
    tier: 'bronze',
    check: (g) => g.botStatus === 'administrator' || g.botStatus === 'creator',
  },
  {
    badgeKey: 'community_50',
    title: '50+ Verified Members',
    description: 'Reached 50 real Telegram members verified via getChatMemberCount.',
    tier: 'bronze',
    check: (g) => g.memberCount >= 50,
  },
  {
    badgeKey: 'community_100',
    title: '100+ Community Milestone',
    description: 'Reached 100 real Telegram members verified via Telegram API.',
    tier: 'silver',
    check: (g) => g.memberCount >= 100,
  },
  {
    badgeKey: 'community_500',
    title: '500+ Member Powerhouse',
    description: 'Reached 500 real Telegram members.',
    tier: 'gold',
    check: (g) => g.memberCount >= 500,
  },
  {
    badgeKey: 'active_hub',
    title: 'Verified Active Hub',
    description: 'Recorded at least 10 verified non-spam activity events.',
    tier: 'silver',
    check: (g) => g.totalVerifiedEvents >= 10,
  },
  {
    badgeKey: 'top_10_ranked',
    title: 'Global Top 10',
    description: 'Ranked inside the verified Global Top 10 leaderboard.',
    tier: 'gold',
    check: (g) => g.allTimeRank !== null && g.allTimeRank <= 10,
  },
  {
    badgeKey: 'champion_rank_1',
    title: '#1 Global Champion',
    description: 'Held the #1 rank on the KRISH GROUP RANKING PRO Global Leaderboard.',
    tier: 'platinum',
    check: (g) => g.allTimeRank === 1,
  },
];

export async function syncGroupXpAndAchievements(groupId: number) {
  const rows = await withDbRetry(() =>
    db.select().from(groups).where(eq(groups.id, groupId)).limit(1)
  );
  if (rows.length === 0) return;
  const group = rows[0];

  const { xp, level } = computeGroupXpAndLevel({
    allTimeScore: Number(group.allTimeScore),
    totalVerifiedEvents: group.totalVerifiedEvents,
    totalVerifiedJoins: group.totalVerifiedJoins,
    memberCount: group.memberCount,
  });

  if (xp !== group.xp || level !== group.level) {
    await withDbRetry(() =>
      db
        .update(groups)
        .set({ xp, level, updatedAt: new Date() })
        .where(eq(groups.id, groupId))
    );
  }

  let safeOwnerUid: string | null =
    group.registeredByUid && group.registeredByUid.trim() ? group.registeredByUid.trim() : null;
  if (safeOwnerUid) {
    const ownerRow = await withDbRetry(() =>
      db.select({ uid: profiles.uid }).from(profiles).where(eq(profiles.uid, safeOwnerUid!)).limit(1)
    ).catch(() => []);
    if (ownerRow.length === 0) {
      safeOwnerUid = null;
    }
  }

  for (const rule of BADGE_RULES) {
    if (!rule.check(group)) continue;
    try {
      const inserted = await withDbRetry(() =>
        db
          .insert(achievements)
          .values({
            groupId: group.id,
            ownerUid: safeOwnerUid,
            badgeKey: rule.badgeKey,
            title: rule.title,
            description: rule.description,
            tier: rule.tier,
          })
          .onConflictDoNothing({ target: [achievements.groupId, achievements.badgeKey] })
          .returning()
      );

      if (inserted.length > 0 && safeOwnerUid) {
        await createNotification({
          userUid: safeOwnerUid,
          type: 'ranking',
          title: `Achievement Unlocked: ${rule.title}`,
          message: `${group.title} unlocked "${rule.title}" (${rule.tier}).`,
          linkPath: `/groups/${group.id}`,
        });
      }
    } catch (badgeErr) {
      console.warn(
        `[Achievements] Skipped badge ${rule.badgeKey} for group ${group.id}:`,
        badgeErr instanceof Error ? badgeErr.message : badgeErr
      );
    }
  }
}

export async function syncAllGroupsXpAndAchievements() {
  const active = await db.select({ id: groups.id }).from(groups).where(eq(groups.isActive, true));
  for (const g of active) {
    await syncGroupXpAndAchievements(g.id);
  }
}

// ============================================================
// Notifications Center
// ============================================================

export async function createNotification(params: {
  userUid: string;
  type: 'broadcast' | 'ranking' | 'connection' | 'report' | 'system';
  title: string;
  message: string;
  linkPath?: string | null;
}) {
  try {
    await db.insert(notifications).values({
      userUid: params.userUid,
      type: params.type,
      title: params.title.slice(0, 140),
      message: params.message.slice(0, 500),
      linkPath: params.linkPath ?? null,
      isRead: false,
    });
  } catch (err) {
    console.warn('[Notification] Failed to insert notification:', err instanceof Error ? err.message : err);
  }
}

export async function listUserNotifications(userUid: string, limit = 30) {
  const rows = await db
    .select()
    .from(notifications)
    .where(eq(notifications.userUid, userUid))
    .orderBy(desc(notifications.createdAt))
    .limit(Math.min(Math.max(limit, 1), 100));

  const unreadCount = rows.filter((r) => !r.isRead).length;
  return { items: rows, unreadCount };
}

export async function markNotificationRead(userUid: string, notificationId: number) {
  await db
    .update(notifications)
    .set({ isRead: true })
    .where(and(eq(notifications.id, notificationId), eq(notifications.userUid, userUid)));
}

export async function markAllNotificationsRead(userUid: string) {
  await db
    .update(notifications)
    .set({ isRead: true })
    .where(and(eq(notifications.userUid, userUid), eq(notifications.isRead, false)));
}

// ============================================================
// User Account Permissions & Quotas
// ============================================================

export async function getOrCreateUserPermissions(userUid: string) {
  const existing = await db
    .select()
    .from(userPermissions)
    .where(eq(userPermissions.userUid, userUid))
    .limit(1);

  if (existing.length > 0) return existing[0];

  const inserted = await db
    .insert(userPermissions)
    .values({
      userUid,
      canBroadcastGroups: true,
      canBroadcastChannels: true,
      canConnectDestinations: true,
      dailyBroadcastLimit: 10,
      maxRecipientsPerJob: 25,
      maxDestinations: 20,
    })
    .onConflictDoNothing({ target: userPermissions.userUid })
    .returning();

  if (inserted.length > 0) return inserted[0];
  const retry = await db
    .select()
    .from(userPermissions)
    .where(eq(userPermissions.userUid, userUid))
    .limit(1);
  return retry[0];
}

export async function updateUserPermissions(
  userUid: string,
  updates: {
    canBroadcastGroups?: boolean;
    canBroadcastChannels?: boolean;
    canConnectDestinations?: boolean;
    dailyBroadcastLimit?: number;
    maxRecipientsPerJob?: number;
    maxDestinations?: number;
  },
  updatedByUid: string
) {
  await getOrCreateUserPermissions(userUid);
  const [updated] = await db
    .update(userPermissions)
    .set({
      ...(typeof updates.canBroadcastGroups === 'boolean'
        ? { canBroadcastGroups: updates.canBroadcastGroups }
        : {}),
      ...(typeof updates.canBroadcastChannels === 'boolean'
        ? { canBroadcastChannels: updates.canBroadcastChannels }
        : {}),
      ...(typeof updates.canConnectDestinations === 'boolean'
        ? { canConnectDestinations: updates.canConnectDestinations }
        : {}),
      ...(typeof updates.dailyBroadcastLimit === 'number'
        ? { dailyBroadcastLimit: Math.max(0, Math.min(500, Math.round(updates.dailyBroadcastLimit))) }
        : {}),
      ...(typeof updates.maxRecipientsPerJob === 'number'
        ? { maxRecipientsPerJob: Math.max(1, Math.min(1000, Math.round(updates.maxRecipientsPerJob))) }
        : {}),
      ...(typeof updates.maxDestinations === 'number'
        ? { maxDestinations: Math.max(1, Math.min(500, Math.round(updates.maxDestinations))) }
        : {}),
      updatedByUid,
      updatedAt: new Date(),
    })
    .where(eq(userPermissions.userUid, userUid))
    .returning();
  return updated;
}

export async function countUserBroadcastJobsToday(userUid: string): Promise<number> {
  const startOfDay = new Date();
  startOfDay.setUTCHours(0, 0, 0, 0);
  const res = await db
    .select({ cnt: sql<number>`count(*)::int` })
    .from(broadcastJobs)
    .where(
      and(
        eq(broadcastJobs.createdByUid, userUid),
        gte(broadcastJobs.createdAt, startOfDay),
        eq(broadcastJobs.dryRun, false)
      )
    );
  return Number(res[0]?.cnt || 0);
}

// ============================================================
// Group Management Settings & Real Health Checker
// ============================================================

const GROUP_SETTINGS_CACHE_TTL_MS = 30_000;
const groupSettingsCache = new Map<
  number,
  { row: typeof groupSettings.$inferSelect; expiresAt: number }
>();

export function invalidateGroupSettingsCache(groupId?: number) {
  if (typeof groupId === 'number') {
    groupSettingsCache.delete(groupId);
  } else {
    groupSettingsCache.clear();
  }
}

export async function getOrCreateGroupSettings(groupId: number) {
  const now = Date.now();
  const cached = groupSettingsCache.get(groupId);
  if (cached && now < cached.expiresAt) {
    return cached.row;
  }

  const existing = await db
    .select()
    .from(groupSettings)
    .where(eq(groupSettings.groupId, groupId))
    .limit(1);

  if (existing.length > 0) {
    groupSettingsCache.set(groupId, {
      row: existing[0],
      expiresAt: now + GROUP_SETTINGS_CACHE_TTL_MS,
    });
    return existing[0];
  }

  const inserted = await db
    .insert(groupSettings)
    .values({ groupId })
    .onConflictDoNothing({ target: groupSettings.groupId })
    .returning();

  if (inserted.length > 0) {
    groupSettingsCache.set(groupId, {
      row: inserted[0],
      expiresAt: Date.now() + GROUP_SETTINGS_CACHE_TTL_MS,
    });
    return inserted[0];
  }
  const retry = await db
    .select()
    .from(groupSettings)
    .where(eq(groupSettings.groupId, groupId))
    .limit(1);
  if (retry[0]) {
    groupSettingsCache.set(groupId, {
      row: retry[0],
      expiresAt: Date.now() + GROUP_SETTINGS_CACHE_TTL_MS,
    });
  }
  return retry[0];
}

export async function updateGroupSettings(
  groupId: number,
  updates: {
    welcomeEnabled?: boolean;
    welcomeMessage?: string;
    goodbyeEnabled?: boolean;
    goodbyeMessage?: string;
    antiSpamEnabled?: boolean;
    antiFloodEnabled?: boolean;
    floodMaxMessages?: number;
    floodWindowSeconds?: number;
    deleteFloodMessages?: boolean;
    antiLinkEnabled?: boolean;
    locks?: Record<string, boolean>;
    rulesText?: string;
    moderationLogEnabled?: boolean;
    rankingEnabled?: boolean;
    gamesEnabled?: boolean;
    pointsPerMessage?: number;
    gameRewardPoints?: number;
    adminOnlyGames?: boolean;
  },
  updatedByUid?: string | null
) {
  await getOrCreateGroupSettings(groupId);
  const safeUpdatedByUid = updatedByUid && updatedByUid.trim() ? updatedByUid.trim() : null;
  const [updated] = await db
    .update(groupSettings)
    .set({
      ...(typeof updates.welcomeEnabled === 'boolean' ? { welcomeEnabled: updates.welcomeEnabled } : {}),
      ...(typeof updates.welcomeMessage === 'string'
        ? { welcomeMessage: updates.welcomeMessage.trim().slice(0, 1000) }
        : {}),
      ...(typeof updates.goodbyeEnabled === 'boolean' ? { goodbyeEnabled: updates.goodbyeEnabled } : {}),
      ...(typeof updates.goodbyeMessage === 'string'
        ? { goodbyeMessage: updates.goodbyeMessage.trim().slice(0, 1000) }
        : {}),
      ...(typeof updates.antiSpamEnabled === 'boolean'
        ? { antiSpamEnabled: updates.antiSpamEnabled }
        : {}),
      ...(typeof updates.antiFloodEnabled === 'boolean'
        ? { antiFloodEnabled: updates.antiFloodEnabled }
        : {}),
      ...(typeof updates.floodMaxMessages === 'number'
        ? { floodMaxMessages: Math.max(2, Math.min(30, Math.round(updates.floodMaxMessages))) }
        : {}),
      ...(typeof updates.floodWindowSeconds === 'number'
        ? { floodWindowSeconds: Math.max(3, Math.min(120, Math.round(updates.floodWindowSeconds))) }
        : {}),
      ...(typeof updates.deleteFloodMessages === 'boolean'
        ? { deleteFloodMessages: updates.deleteFloodMessages }
        : {}),
      ...(typeof updates.antiLinkEnabled === 'boolean'
        ? { antiLinkEnabled: updates.antiLinkEnabled }
        : {}),
      ...(updates.locks && typeof updates.locks === 'object' ? { locks: updates.locks } : {}),
      ...(typeof updates.rulesText === 'string' ? { rulesText: updates.rulesText.trim().slice(0, 3000) } : {}),
      ...(typeof updates.moderationLogEnabled === 'boolean'
        ? { moderationLogEnabled: updates.moderationLogEnabled }
        : {}),
      ...(typeof updates.rankingEnabled === 'boolean'
        ? { rankingEnabled: updates.rankingEnabled }
        : {}),
      ...(typeof updates.gamesEnabled === 'boolean'
        ? { gamesEnabled: updates.gamesEnabled }
        : {}),
      ...(typeof updates.pointsPerMessage === 'number'
        ? { pointsPerMessage: Math.max(1, Math.min(20, Math.round(updates.pointsPerMessage))) }
        : {}),
      ...(typeof updates.gameRewardPoints === 'number'
        ? { gameRewardPoints: Math.max(5, Math.min(500, Math.round(updates.gameRewardPoints))) }
        : {}),
      ...(typeof updates.adminOnlyGames === 'boolean'
        ? { adminOnlyGames: updates.adminOnlyGames }
        : {}),
      updatedByUid: safeUpdatedByUid,
      updatedAt: new Date(),
    })
    .where(eq(groupSettings.groupId, groupId))
    .returning();
  if (updated) {
    groupSettingsCache.set(groupId, {
      row: updated,
      expiresAt: Date.now() + GROUP_SETTINGS_CACHE_TTL_MS,
    });
  } else {
    groupSettingsCache.delete(groupId);
  }
  return updated;
}

export interface GroupHealthReport {
  status: 'healthy' | 'attention' | 'critical';
  score: number;
  checks: Array<{
    key: string;
    label: string;
    status: 'pass' | 'warn' | 'fail';
    passed: boolean;
    detail: string;
  }>;
  metrics: {
    spamRejectionRatePct: number;
    eventsLast7Days: number;
    hoursSinceLastSync: number | null;
  };
}

export async function computeGroupHealth(group: typeof groups.$inferSelect): Promise<GroupHealthReport> {
  const sevenDaysAgo = new Date(Date.now() - 7 * 86400_000);
  const recentStats = await db
    .select({
      accepted: sql<number>`coalesce(sum(case when ${activityEvents.isAccepted} = true then 1 else 0 end), 0)::int`,
      rejected: sql<number>`coalesce(sum(case when ${activityEvents.isAccepted} = false then 1 else 0 end), 0)::int`,
    })
    .from(activityEvents)
    .where(and(eq(activityEvents.groupId, group.id), gte(activityEvents.eventTimestamp, sevenDaysAgo)));

  const accepted7d = Number(recentStats[0]?.accepted || 0);
  const rejected7d = Number(recentStats[0]?.rejected || 0);
  const total7d = accepted7d + rejected7d;
  const spamRejectionRatePct = total7d > 0 ? Math.round((rejected7d / total7d) * 100) : 0;
  const hoursSinceLastSync = group.lastSyncedAt
    ? Math.round(((Date.now() - group.lastSyncedAt.getTime()) / 3600_000) * 10) / 10
    : null;

  const rawChecks: Array<{
    key: string;
    label: string;
    status: 'pass' | 'warn' | 'fail';
    detail: string;
  }> = [
    {
      key: 'bot_presence',
      label: 'Bot Presence & Connection',
      status:
        !group.isActive || group.botStatus === 'left' || group.botStatus === 'kicked'
          ? 'fail'
          : group.botStatus === 'administrator' || group.botStatus === 'creator'
            ? 'pass'
            : 'warn',
      detail:
        group.botStatus === 'administrator' || group.botStatus === 'creator'
          ? `Bot is ${group.botStatus} with full event visibility.`
          : group.botStatus === 'member'
            ? 'Bot is a regular member. Promote to Admin for member join/leave tracking and moderation.'
            : `Bot status is "${group.botStatus}". Re-add the bot and verify connection.`,
    },
    {
      key: 'permissions',
      label: 'Moderation & Pin Permissions',
      status: group.canDeleteMessages || group.canPinMessages ? 'pass' : 'warn',
      detail: `Pin: ${group.canPinMessages ? 'Enabled' : 'Disabled'} · Delete: ${group.canDeleteMessages ? 'Enabled' : 'Disabled'} · Restrict: ${group.canRestrictMembers ? 'Enabled' : 'Disabled'}`,
    },
    {
      key: 'sync_freshness',
      label: 'Telegram Metadata Sync',
      status: hoursSinceLastSync === null ? 'warn' : hoursSinceLastSync <= 48 ? 'pass' : 'warn',
      detail:
        hoursSinceLastSync === null
          ? 'Never synced yet. Run Verify Connection to refresh.'
          : `Last verified ${hoursSinceLastSync}h ago via Telegram API.`,
    },
    {
      key: 'spam_integrity',
      label: 'Anti-Spam Signal Quality (7d)',
      status: spamRejectionRatePct >= 40 ? 'warn' : 'pass',
      detail:
        total7d === 0
          ? 'No message events recorded in the last 7 days.'
          : `${accepted7d} accepted, ${rejected7d} spam/cooldown filtered (${spamRejectionRatePct}% rejection rate).`,
    },
  ];

  const checks: GroupHealthReport['checks'] = rawChecks.map((c) => ({
    ...c,
    passed: c.status === 'pass',
  }));

  const score = Math.round(
    checks.reduce((sum, c) => sum + (c.status === 'pass' ? 100 : c.status === 'warn' ? 50 : 0), 0) /
      Math.max(1, checks.length)
  );

  const hasFail = checks.some((c) => c.status === 'fail');
  const warnCount = checks.filter((c) => c.status === 'warn').length;

  return {
    status: hasFail ? 'critical' : warnCount >= 2 ? 'attention' : 'healthy',
    score,
    checks,
    metrics: {
      spamRejectionRatePct,
      eventsLast7Days: total7d,
      hoursSinceLastSync,
    },
  };
}

// ============================================================
// Group Reports System
// ============================================================

export async function submitGroupReport(params: {
  groupId: number;
  reporterUid?: string | null;
  reporterEmail: string;
  reason: string;
  details: string;
}) {
  const safeReporterUid =
    params.reporterUid && params.reporterUid.trim() ? params.reporterUid.trim() : null;
  const [inserted] = await db
    .insert(groupReports)
    .values({
      groupId: params.groupId,
      reporterUid: safeReporterUid,
      reporterEmail: params.reporterEmail,
      reason: params.reason,
      details: params.details.trim().slice(0, 1500),
      status: 'open',
    })
    .returning();
  return inserted;
}

export async function listGroupReports(statusFilter?: string, limit = 100) {
  const rows = await db
    .select({
      id: groupReports.id,
      groupId: groupReports.groupId,
      groupTitle: groups.title,
      groupUsername: groups.username,
      reporterUid: groupReports.reporterUid,
      reporterEmail: groupReports.reporterEmail,
      reason: groupReports.reason,
      details: groupReports.details,
      status: groupReports.status,
      resolutionNote: groupReports.resolutionNote,
      resolvedByUid: groupReports.resolvedByUid,
      createdAt: groupReports.createdAt,
      updatedAt: groupReports.updatedAt,
    })
    .from(groupReports)
    .innerJoin(groups, eq(groupReports.groupId, groups.id))
    .where(statusFilter && statusFilter !== 'all' ? eq(groupReports.status, statusFilter) : undefined)
    .orderBy(desc(groupReports.createdAt))
    .limit(Math.min(Math.max(limit, 1), 200));

  return rows;
}

export async function updateGroupReportStatus(params: {
  reportId: number;
  status: 'open' | 'investigating' | 'resolved' | 'dismissed';
  resolutionNote?: string;
  resolvedByUid: string;
}) {
  const [updated] = await db
    .update(groupReports)
    .set({
      status: params.status,
      resolutionNote: params.resolutionNote?.trim().slice(0, 1000) ?? null,
      resolvedByUid: params.resolvedByUid,
      updatedAt: new Date(),
    })
    .where(eq(groupReports.id, params.reportId))
    .returning();
  return updated ?? null;
}

// ============================================================
// System Maintenance Mode
// ============================================================

export interface MaintenanceModeState {
  enabled: boolean;
  message: string;
  updatedAt: string | null;
}

let cachedMaintenance: { value: MaintenanceModeState; expiresAt: number } | null = null;

export async function getMaintenanceMode(force = false): Promise<MaintenanceModeState> {
  if (!force && cachedMaintenance && Date.now() < cachedMaintenance.expiresAt) {
    return cachedMaintenance.value;
  }
  try {
    const rows = await db
      .select()
      .from(systemSettings)
      .where(eq(systemSettings.settingKey, 'maintenance_mode'))
      .limit(1);

    if (rows.length === 0) {
      const def: MaintenanceModeState = {
        enabled: false,
        message: 'Platform is temporarily undergoing scheduled maintenance. Please check back shortly.',
        updatedAt: null,
      };
      cachedMaintenance = { value: def, expiresAt: Date.now() + 15_000 };
      return def;
    }

    const raw = rows[0].settingValue as { enabled?: boolean; message?: string };
    const state: MaintenanceModeState = {
      enabled: Boolean(raw?.enabled),
      message:
        typeof raw?.message === 'string' && raw.message.trim()
          ? raw.message.trim()
          : 'Platform is temporarily undergoing scheduled maintenance.',
      updatedAt: rows[0].updatedAt.toISOString(),
    };
    cachedMaintenance = { value: state, expiresAt: Date.now() + 15_000 };
    return state;
  } catch {
    return {
      enabled: false,
      message: '',
      updatedAt: null,
    };
  }
}

export async function setMaintenanceMode(params: {
  enabled: boolean;
  message: string;
  updatedByUid?: string | null;
}): Promise<MaintenanceModeState> {
  const payload = {
    enabled: params.enabled,
    message:
      params.message.trim().slice(0, 400) ||
      'Platform is temporarily undergoing scheduled maintenance. Please check back shortly.',
  };

  const safeUpdatedByUid =
    params.updatedByUid && params.updatedByUid.trim() ? params.updatedByUid.trim() : null;
  const now = new Date();
  await db
    .insert(systemSettings)
    .values({
      settingKey: 'maintenance_mode',
      settingValue: payload,
      updatedByUid: safeUpdatedByUid,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: systemSettings.settingKey,
      set: {
        settingValue: payload,
        updatedByUid: safeUpdatedByUid,
        updatedAt: now,
      },
    });

  const state: MaintenanceModeState = {
    enabled: payload.enabled,
    message: payload.message,
    updatedAt: now.toISOString(),
  };
  cachedMaintenance = { value: state, expiresAt: Date.now() + 15_000 };
  return state;
}

// ============================================================
// Real Database Backup Export (Admin-Only, Secret-Free)
// ============================================================

export async function createDatabaseBackupSnapshot() {
  const [
    profileRows,
    groupRows,
    channelRows,
    groupSettingRows,
    scoreRuleRows,
    dailyRows,
    weeklyRows,
    monthlyRows,
    snapshotRows,
    achievementRows,
    jobRows,
    recipientRows,
    reportRows,
    permRows,
    sysRows,
    botRows,
    botSettingRows,
    botOwnerRows,
    botGroupRows,
    botChannelRows,
    featureRequestRows,
    releaseRows,
    telegramUserRows,
    groupWarningRows,
    groupLockRows,
    musicTrackRows,
    musicPlaylistRows,
    musicGroupSettingRows,
  ] = await Promise.all([
    db
      .select({
        id: profiles.id,
        uid: profiles.uid,
        email: profiles.email,
        displayName: profiles.displayName,
        telegramHandle: profiles.telegramHandle,
        telegramUserId: profiles.telegramUserId,
        role: profiles.role,
        createdAt: profiles.createdAt,
      })
      .from(profiles)
      .orderBy(profiles.id),
    db.select().from(groups).orderBy(groups.id),
    db.select().from(channels).orderBy(channels.id),
    db.select().from(groupSettings).orderBy(groupSettings.id),
    db.select().from(scoreRules).orderBy(scoreRules.id),
    db.select().from(dailyScores).orderBy(desc(dailyScores.scoreDate)).limit(1000),
    db.select().from(weeklyScores).orderBy(desc(weeklyScores.scoreWeek)).limit(500),
    db.select().from(monthlyScores).orderBy(desc(monthlyScores.scoreMonth)).limit(500),
    db.select().from(rankingSnapshots).orderBy(desc(rankingSnapshots.capturedAt)).limit(1000),
    db.select().from(achievements).orderBy(achievements.id),
    db.select().from(broadcastJobs).orderBy(desc(broadcastJobs.id)).limit(500),
    db.select().from(broadcastRecipients).orderBy(desc(broadcastRecipients.id)).limit(2000),
    db.select().from(groupReports).orderBy(desc(groupReports.id)).limit(500),
    db.select().from(userPermissions).orderBy(userPermissions.id),
    db.select().from(systemSettings).orderBy(systemSettings.id),
    // Explicitly project ONLY non-secret metadata columns — NEVER export encryptedToken
    db
      .select({
        id: connectedBots.id,
        telegramBotId: connectedBots.telegramBotId,
        username: connectedBots.username,
        firstName: connectedBots.firstName,
        displayName: connectedBots.displayName,
        tokenFingerprint: connectedBots.tokenFingerprint,
        isPrimary: connectedBots.isPrimary,
        isActive: connectedBots.isActive,
        healthStatus: connectedBots.healthStatus,
        canJoinGroups: connectedBots.canJoinGroups,
        canReadAllGroupMessages: connectedBots.canReadAllGroupMessages,
        webhookUrl: connectedBots.webhookUrl,
        ownerUid: connectedBots.ownerUid,
        ownerTelegramId: connectedBots.ownerTelegramId,
        totalBroadcasts: connectedBots.totalBroadcasts,
        totalDeliveries: connectedBots.totalDeliveries,
        lastVerifiedAt: connectedBots.lastVerifiedAt,
        createdAt: connectedBots.createdAt,
      })
      .from(connectedBots)
      .orderBy(connectedBots.id),
    db.select().from(botSettings).orderBy(botSettings.id),
    db.select().from(botOwners).orderBy(botOwners.id),
    db.select().from(botGroups).orderBy(botGroups.id),
    db.select().from(botChannels).orderBy(botChannels.id),
    db.select().from(featureRequests).orderBy(desc(featureRequests.id)).limit(500),
    db.select().from(releases).orderBy(desc(releases.publishedAt)).limit(200),
    db.select().from(telegramUsers).orderBy(desc(telegramUsers.lastInteractionAt)).limit(2000),
    db.select().from(groupWarnings).orderBy(desc(groupWarnings.createdAt)).limit(1000),
    db.select().from(groupLocks).orderBy(groupLocks.id),
    db.select().from(musicTracks).orderBy(desc(musicTracks.createdAt)).limit(1000),
    db.select().from(musicPlaylists).orderBy(desc(musicPlaylists.createdAt)).limit(500),
    db.select().from(musicGroupSettings).orderBy(musicGroupSettings.id),
  ]);

  return {
    platform: 'KRISH GROUP RANKING PRO',
    exportedAt: new Date().toISOString(),
    schemaVersion: '007_v32_ultimate_music_system',
    counts: {
      profiles: profileRows.length,
      groups: groupRows.length,
      channels: channelRows.length,
      groupSettings: groupSettingRows.length,
      scoreRules: scoreRuleRows.length,
      dailyScores: dailyRows.length,
      weeklyScores: weeklyRows.length,
      monthlyScores: monthlyRows.length,
      rankingSnapshots: snapshotRows.length,
      achievements: achievementRows.length,
      broadcastJobs: jobRows.length,
      broadcastRecipients: recipientRows.length,
      groupReports: reportRows.length,
      userPermissions: permRows.length,
      systemSettings: sysRows.length,
      connectedBots: botRows.length,
      botSettings: botSettingRows.length,
      botOwners: botOwnerRows.length,
      botGroups: botGroupRows.length,
      botChannels: botChannelRows.length,
      featureRequests: featureRequestRows.length,
      releases: releaseRows.length,
      telegramUsers: telegramUserRows.length,
      groupWarnings: groupWarningRows.length,
      groupLocks: groupLockRows.length,
      musicTracks: musicTrackRows.length,
      musicPlaylists: musicPlaylistRows.length,
      musicGroupSettings: musicGroupSettingRows.length,
    },
    tables: {
      profiles: profileRows,
      groups: groupRows,
      channels: channelRows,
      group_settings: groupSettingRows,
      score_rules: scoreRuleRows,
      daily_scores: dailyRows,
      weekly_scores: weeklyRows,
      monthly_scores: monthlyRows,
      ranking_snapshots: snapshotRows,
      achievements: achievementRows,
      broadcast_jobs: jobRows,
      broadcast_recipients: recipientRows,
      group_reports: reportRows,
      user_permissions: permRows,
      system_settings: sysRows,
      connected_bots: botRows,
      bot_settings: botSettingRows,
      bot_owners: botOwnerRows,
      bot_groups: botGroupRows,
      bot_channels: botChannelRows,
      feature_requests: featureRequestRows,
      releases: releaseRows,
      telegram_users: telegramUserRows,
      group_warnings: groupWarningRows,
      group_locks: groupLockRows,
      music_tracks: musicTrackRows,
      music_playlists: musicPlaylistRows,
      music_group_settings: musicGroupSettingRows,
    },
  };
}

// ============================================================
// Live Detected Destinations Buffer (From Real Telegram my_chat_member Events)
// ============================================================

export interface DetectedTelegramDestination {
  telegramChatId: string;
  title: string;
  username: string | null;
  chatType: 'group' | 'supergroup' | 'channel';
  botStatus: string;
  detectedByTelegramUserId: string | null;
  detectedAt: string;
}

const detectedDestinationsMap = new Map<string, DetectedTelegramDestination>();

export function recordDetectedTelegramDestination(dest: DetectedTelegramDestination) {
  detectedDestinationsMap.set(dest.telegramChatId, dest);
  if (detectedDestinationsMap.size > 50) {
    const oldestKey = detectedDestinationsMap.keys().next().value;
    if (oldestKey) detectedDestinationsMap.delete(oldestKey);
  }
}

export function getRecentlyDetectedDestinations(filterType?: 'group' | 'channel'): DetectedTelegramDestination[] {
  const list = Array.from(detectedDestinationsMap.values()).sort((a, b) =>
    b.detectedAt.localeCompare(a.detectedAt)
  );
  if (!filterType) return list;
  if (filterType === 'channel') return list.filter((d) => d.chatType === 'channel');
  return list.filter((d) => d.chatType === 'group' || d.chatType === 'supergroup');
}
