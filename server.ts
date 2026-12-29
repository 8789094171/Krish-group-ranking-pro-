import 'dotenv/config';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { and, desc, eq, ilike, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db, ensureDatabaseTables } from './src/db/index.ts';
import {
  activityEvents,
  auditLogs,
  channels,
  dailyScores,
  groupBans,
  groupMutes,
  groupReports,
  groups,
  monthlyScores,
  rankingSnapshots,
  scoreRules,
  tgSeasons,
  weeklyScores,
} from './src/db/schema.ts';
import {
  listAllProfiles,
  listAuditLogs,
  updateProfileDetails,
  updateUserRole,
  writeAuditLog,
} from './src/db/users.ts';
import {
  type AuthRequest,
  optionalAuth,
  requireAdmin,
  requireAuth,
} from './src/middleware/auth.ts';
import {
  captureRankingSnapshot,
  ensureDefaultScoreRules,
  getPeriodKeys,
  processTelegramWebhookUpdate,
  recalculateAllGroupScores,
  recomputePeriodRanks,
  type TelegramWebhookUpdate,
} from './src/server/ranking.ts';
import {
  deleteTelegramWebhook,
  getIntegrationStatus,
  getRegisteredTelegramCommands,
  registerTelegramWebhook,
  syncTelegramBotCommandsDetailed,
  verifyAndFetchTelegramGroup,
  verifyWebhookSecretHeader,
} from './src/server/telegram.ts';
import {
  ADMIN_COMMAND_NAMES,
  BOT_COMMAND_REGISTRY,
  getCommandImplementationStatus,
  mapCommandTo10MenuCategory,
} from './src/server/bot-registry.ts';
import {
  getTelegramPollerStatus,
  pausePollerForWebhook,
  resumePollerIfNoWebhook,
  runSingleConflictSafePollCycle,
  startConflictSafeTelegramPoller,
  stopTelegramPoller,
} from './src/server/telegram-poller.ts';
import {
  cancelBroadcastJob,
  confirmAndStartBroadcastJob,
  createBroadcastJob,
  emergencyStopAllBroadcasts,
  getAllAuthorizedTelegramAdminIds,
  getBroadcastJobDetail,
  getBroadcastStats,
  listBroadcastJobs,
  listRegisteredDestinations,
  pauseBroadcastJob,
  pinBroadcastJobMessages,
  registerAuthorizedChannel,
  resumeBroadcastJob,
  saveUploadedBroadcastMedia,
  runBroadcastSchedulerTick,
  startBroadcastScheduler,
  stopBroadcastJob,
  stopBroadcastScheduler,
  syncChannelStatus,
} from './src/server/broadcast.ts';
import {
  startAllActiveCloneRuntimes,
  stopAllCloneRuntimes,
} from './src/server/clone-runtime.ts';
import {
  claimWebhookUpdateOnce,
  ensureProductionWebhookHealthy,
  getDeploymentRuntimeSnapshot,
  releaseWebhookUpdateClaim,
  startProductionWebhookWatchdog,
  stopProductionWebhookWatchdog,
  verifyInternalCronSecret,
} from './src/server/webhook-health.ts';
import {
  listSavedActiveGroups,
  verifyAndCleanGroups,
} from './src/server/group-cleaner.ts';
import {
  startUltimateTaskScheduler,
  stopUltimateTaskScheduler,
} from './src/server/bot-ultimate-suite.ts';
import {
  createNotification,
  getMaintenanceMode,
  getOrCreateUserPermissions,
  getTrophyTier,
  syncGroupXpAndAchievements,
} from './src/server/platform.ts';
import {
  createRateLimiter,
  maintenanceMutationGuard,
  registerPlatformRoutes,
} from './src/server/platform-routes.ts';
import { registerAiStudioRoutes } from './src/server/ai-studio-routes.ts';
import { registerArenaRoutes } from './src/server/arena-routes.ts';
import { registerGrowthRoutes } from './src/server/growth-module.ts';
import { registerFreeRoutes } from './src/server/free-routes.ts';
import { registerUltraProRoutes } from './src/server/ultra-pro-routes.ts';
import { registerVideoRoutes } from './src/server/video-system.ts';
import { registerStickerRoutes } from './src/server/sticker-kang.ts';
import { registerPicWorkRoutes } from './src/server/pic-work-bot.ts';
import { registerStarsRoutes } from './src/server/telegram-stars.ts';
import {
  registerAutoDeleteRoutes,
  startAutoDeleteScheduler,
  stopAutoDeleteScheduler,
} from './src/server/auto-delete.ts';
import { registerMessageControlRoutes } from './src/server/message-control-routes.ts';
import { registerGroupSystemsExpansionRoutes } from './src/server/group-systems-expansion.ts';
import { registerVoiceInviteRoutes } from './src/server/voice-invite-routes.ts';
import { registerGroupLinkRoutes } from './src/server/group-link-system.ts';
import { loadEmojiSystemConfig } from './src/server/emoji-system.ts';
import { recordPendingMigrations } from './src/db/migrations.ts';
import {
  ensurePhotoStudioDatabaseReady,
  registerPhotoStudioRoutes,
} from './src/server/photo-studio-pro.ts';
import {
  registerAutoPromoRoutes,
  startAutoPromoScheduler,
  stopAutoPromoScheduler,
} from './src/server/auto-promo-pro.ts';
import { registerAdvancedInfoRoutes } from './src/server/advanced-info-system.ts';
import { registerTagTaskRoutes } from './src/server/tag-all-system.ts';
import {
  ensureSecretEventTables,
  startSecretEventExpiryScheduler,
  stopSecretEventExpiryScheduler,
} from './src/server/secret-event-system.ts';
import { ensureArenaAnalyticsTables } from './src/server/arena-analytics-system.ts';
import {
  ensurePromoAdsTables,
  startPromoAdsScheduler,
  stopPromoAdsScheduler,
} from './src/server/telegram-ads-system.ts';
import { registerPromoAdsRoutes } from './src/server/telegram-ads-advanced.ts';
import { registerLiveLeaderboardRoutes } from './src/server/live-leaderboard-routes.ts';
import {
  ensureSecurityProTables,
  startSecurityProScheduler,
  stopSecurityProScheduler,
} from './src/server/krish-security-pro.ts';
import {
  getAiUsageTelemetrySummary,
  getEcosystemControls,
  getUserLanguage,
  setUserLanguage,
  updateEcosystemControls,
  type SupportedLang,
} from './src/server/ecosystem-pro-engine.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT || 3000);

app.set('trust proxy', true);
const defaultJsonParser = express.json({ limit: '1mb' });
app.use((req, res, next) => {
  if (
    req.method === 'POST' &&
    (req.path === '/api/admin/broadcast/upload' ||
      req.path === '/api/broadcast/upload' ||
      req.path === '/api/videos/upload' ||
      req.path === '/api/stickers/kang-upload' ||
      req.path === '/api/picwork/process' ||
      req.path === '/api/photo-studio/ai-analyze' ||
      req.path === '/api/photo-studio/proxy-process')
  ) {
    next();
    return;
  }
  defaultJsonParser(req, res, next);
});

const globalApiLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 240,
  keyPrefix: 'api',
});

app.use('/api', (req, res, next) => {
  if (
    req.path === '/telegram/webhook' ||
    req.path === '/health' ||
    req.path === '/ready' ||
    req.path === '/internal/cron/tick'
  ) {
    next();
    return;
  }
  globalApiLimiter(req, res, next);
});

app.use('/api', optionalAuth, maintenanceMutationGuard);

// Security headers (no X-Frame-Options to preserve iframe embedding)
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

function getClientIp(req: express.Request): string | null {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string') return fwd.split(',')[0].trim();
  return req.socket.remoteAddress || null;
}

function escapeCsvCell(value: unknown): string {
  const raw = String(value ?? '');
  // Neutralize spreadsheet formula injection
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

// ============================================================
// Health & Real Telegram Integration Diagnostics
// ============================================================

app.get('/healthz', (_req, res) => {
  res.status(200).json({
    ok: true,
    status: 'alive',
    timestamp: new Date().toISOString(),
  });
});

app.get('/api/health', (_req, res) => {
  const deployment = getDeploymentRuntimeSnapshot();
  res.json({
    ok: true,
    status: 'alive',
    timestamp: new Date().toISOString(),
    uptimeSeconds: deployment.uptimeSeconds,
    memoryMb: deployment.memoryMb,
    deployment,
  });
});

app.get('/api/ready', async (_req, res) => {
  const startedAt = Date.now();
  try {
    await db.execute(sql`SELECT 1`);
    const deployment = getDeploymentRuntimeSnapshot();
    res.json({
      ok: true,
      status: 'ready',
      dbLatencyMs: Date.now() - startedAt,
      timestamp: new Date().toISOString(),
      deployment,
    });
  } catch (error) {
    console.error('[Readiness Probe] Database check failed:', error);
    res.status(503).json({
      ok: false,
      status: 'not_ready',
      error: 'Database connectivity check failed.',
      timestamp: new Date().toISOString(),
    });
  }
});

// Managed Background Job Trigger (Google Cloud Scheduler / Cloud Tasks)
app.post('/api/internal/cron/tick', async (req, res) => {
  const secretHeader = req.header('X-Cron-Secret');
  if (!verifyInternalCronSecret(secretHeader)) {
    res.status(403).json({ ok: false, error: 'Forbidden: invalid cron secret.' });
    return;
  }

  try {
    const [, webhookHealth] = await Promise.all([
      runBroadcastSchedulerTick(),
      ensureProductionWebhookHealthy(),
    ]);
    res.json({
      ok: true,
      checkedAt: new Date().toISOString(),
      webhookHealth,
      deployment: getDeploymentRuntimeSnapshot(),
    });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error('[Internal Cron Tick] Error:', error);
    res.status(500).json({ ok: false, error: msg });
  }
});

app.get('/api/integration/status', async (req, res) => {
  try {
    const force = req.query.refresh === 'true';
    const includeMenus = req.query.includeMenus === 'true';
    const status = await getIntegrationStatus(force);
    const poller = getTelegramPollerStatus();
    const deployment = getDeploymentRuntimeSnapshot();

    const truthfulStatus = { ...status };
    if (status.botConnected && !status.webhookConnected && poller.pausedForWebhook) {
      truthfulStatus.reason =
        'Bot token verified, but no webhook is registered and background polling is currently paused. Auto-recovery watchdog is active.';
    } else if (status.botConnected && !status.webhookConnected && poller.lastError) {
      truthfulStatus.reason = `Bot token verified (polling mode), last runtime notice: ${poller.lastError}`;
    }

    if (includeMenus && status.botConnected) {
      const [defaultMenu, privateMenu, groupMenu, groupAdminMenu] = await Promise.all([
        getRegisteredTelegramCommands({ type: 'default' }),
        getRegisteredTelegramCommands({ type: 'all_private_chats' }),
        getRegisteredTelegramCommands({ type: 'all_group_chats' }),
        getRegisteredTelegramCommands({ type: 'all_chat_administrators' }),
      ]);
      const publicAdminLeaks = [
        ...defaultMenu.filter((c) => ADMIN_COMMAND_NAMES.has(c.command)),
        ...privateMenu.filter((c) => ADMIN_COMMAND_NAMES.has(c.command)),
        ...groupMenu.filter((c) => ADMIN_COMMAND_NAMES.has(c.command)),
        ...groupAdminMenu.filter((c) => ADMIN_COMMAND_NAMES.has(c.command)),
      ];
      res.json({
        ...truthfulStatus,
        poller,
        deployment,
        totalImplementedCommands: BOT_COMMAND_REGISTRY.length,
        commandMenus: {
          defaultCount: defaultMenu.length,
          allPrivateChatsCount: privateMenu.length,
          allGroupChatsCount: groupMenu.length,
          allChatAdministratorsCount: groupAdminMenu.length,
          hasLeaderboardInDefault: defaultMenu.some((c) => c.command === 'leaderboard'),
          hasLeaderboardInGroups: groupMenu.some((c) => c.command === 'leaderboard'),
          publicAdminCommandLeaks: publicAdminLeaks.length,
        },
      });
      return;
    }

    res.json({
      ...truthfulStatus,
      poller,
      deployment,
      totalImplementedCommands: BOT_COMMAND_REGISTRY.length,
    });
  } catch (error) {
    console.error('Integration status check failed:', error);
    res.status(500).json({ error: 'Unable to check Telegram integration status.' });
  }
});

app.get('/api/bot/commands', (_req, res) => {
  res.json({
    total: BOT_COMMAND_REGISTRY.length,
    commands: BOT_COMMAND_REGISTRY.map((c) => ({
      command: c.command,
      category: c.category,
      menuCategory: mapCommandTo10MenuCategory(c),
      implementationStatus: getCommandImplementationStatus(c),
      description: c.description,
      usage: c.usage || `/${c.command}`,
      access: c.access,
      showInUserMenu: c.showInUserMenu,
      showInGroupMenu: c.showInGroupMenu,
      showInGroupAdminMenu: c.showInGroupAdminMenu,
      showInAdminMenu: c.showInAdminMenu,
    })),
  });
});

// Telegram Bot API Webhook Endpoint & Bot Logs API
// ============================================================

app.get('/api/telegram/logs', requireAuth, async (req: AuthRequest, res) => {
  try {
    const limit = Number(req.query.limit) || 100;
    const statusFilter = typeof req.query.status === 'string' ? req.query.status : 'all'; // 'all' | 'success' | 'failure'

    const conditions = [
      or(
        ilike(auditLogs.action, 'telegram_%'),
        eq(auditLogs.targetType, 'webhook'),
        eq(auditLogs.targetType, 'telegram_bot'),
        eq(auditLogs.targetType, 'telegram_webhook')
      )!
    ];

    if (statusFilter === 'success') {
      conditions.push(eq(auditLogs.status, 'success'));
    } else if (statusFilter === 'failure') {
      conditions.push(or(eq(auditLogs.status, 'error'), eq(auditLogs.status, 'rejected'))!);
    }

    const rows = await db
      .select()
      .from(auditLogs)
      .where(and(...conditions))
      .orderBy(desc(auditLogs.createdAt))
      .limit(limit);

    res.json({ logs: rows });
  } catch (error) {
    console.error('Telegram logs fetch failed:', error);
    res.status(500).json({ error: 'Unable to load Telegram bot logs.' });
  }
});

app.get('/api/telegram/webhook', async (_req, res) => {
  try {
    const status = await getIntegrationStatus(false);
    const poller = getTelegramPollerStatus();
    const deployment = getDeploymentRuntimeSnapshot();
    res.status(200).json({
      ok: true,
      endpoint: '/api/telegram/webhook',
      mode: status.webhookConnected ? 'webhook' : 'polling',
      botConnected: status.botConnected,
      botUsername: status.bot?.username || null,
      supportsInlineQueries: Boolean(status.bot?.supportsInlineQueries),
      webhookConnected: status.webhookConnected,
      webhookUrl: status.webhook?.url || null,
      expectedWebhookUrl: deployment.expectedWebhookUrl,
      pendingUpdateCount: status.webhook?.pendingUpdateCount ?? 0,
      lastErrorMessage: status.webhook?.lastErrorMessage || null,
      poller,
    });
  } catch (error) {
    console.error('[Telegram Webhook GET] Diagnostic error:', error);
    res.status(200).json({
      ok: false,
      endpoint: '/api/telegram/webhook',
      error: 'Unable to query Telegram webhook status.',
    });
  }
});

app.post('/api/telegram/webhook', async (req, res) => {
  const secretHeader = req.header('X-Telegram-Bot-Api-Secret-Token');
  if (!verifyWebhookSecretHeader(secretHeader)) {
    await writeAuditLog({
      action: 'telegram_webhook_rejected',
      targetType: 'webhook',
      status: 'rejected',
      details: { reason: 'invalid_or_missing_secret_token' },
      ipAddress: getClientIp(req),
    }).catch(() => {});
    res.status(403).json({ error: 'Forbidden: invalid webhook secret token.' });
    return;
  }

  const incomingUpdateId =
    req.body && typeof req.body === 'object' && typeof req.body.update_id === 'number'
      ? req.body.update_id
      : null;

  const claim = claimWebhookUpdateOnce(incomingUpdateId);
  if (!claim.claimed) {
    console.log(
      `[Telegram Webhook] Deduplicated update_id=${incomingUpdateId} (${claim.reason})`
    );
    res.status(200).json({ ok: true, deduplicated: true, reason: claim.reason });
    return;
  }

  const updateTypes =
    req.body && typeof req.body === 'object'
      ? Object.keys(req.body).filter((k) => k !== 'update_id').join(',')
      : 'invalid';
  console.log(
    `[Telegram Webhook] Received update_id=${incomingUpdateId ?? 'invalid'} types=${updateTypes}`
  );

  let succeeded = false;
  try {
    const WEBHOOK_TIMEOUT_MS = 25_000;
    const result = await Promise.race([
      processTelegramWebhookUpdate(req.body),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('Webhook update processing timed out after 25s')), WEBHOOK_TIMEOUT_MS)
      ),
    ]);
    const failed = Boolean(result.failed);
    succeeded = !failed;
    await writeAuditLog({
      action: failed ? 'telegram_webhook_failed' : 'telegram_webhook_processed',
      targetType: 'webhook',
      status: failed ? 'error' : 'success',
      details: {
        updateId: incomingUpdateId,
        handled: result.handled,
        reason: result.reason,
        command: result.command || null,
        replyMessageId: result.replyMessageId || null,
      },
      ipAddress: getClientIp(req),
    }).catch(() => {});

    const webhookLog = `[Telegram Webhook] Processed update_id=${incomingUpdateId ?? 'invalid'} status=${failed ? 'error' : 'ok'} handled=${result.handled} reason=${result.reason}${result.command ? ` command=/${result.command}` : ''}${result.replyMessageId ? ` reply_message_id=${result.replyMessageId}` : ''}`;
    if (failed) {
      console.error(webhookLog);
    } else {
      console.log(webhookLog);
    }

    // Always acknowledge HTTP 200 to Telegram after recording errors so Telegram
    // does not freeze the webhook queue with exponential retry storms.
    res.status(200).json({ ok: !failed, ...result });
  } catch (error) {
    const errMsg = error instanceof Error ? error.message : String(error);
    await writeAuditLog({
      action: 'telegram_webhook_error',
      targetType: 'webhook',
      status: 'error',
      details: { updateId: incomingUpdateId, error: errMsg },
      ipAddress: getClientIp(req),
    }).catch(() => {});
    console.error(`[Telegram Webhook] Error processing update_id=${incomingUpdateId ?? 'invalid'}:`, error);
    res.status(200).json({ ok: false, handled: false, error: 'Failed to process Telegram webhook update.' });
  } finally {
    releaseWebhookUpdateClaim(incomingUpdateId, succeeded);
  }
});

// Pull pending real Telegram updates through the cluster-locked single-flight poller
app.post('/api/telegram/sync-updates', requireAuth, async (req: AuthRequest, res) => {
  try {
    const cycle = await runSingleConflictSafePollCycle({ bypassBackoff: true });

    if (cycle.skipped && !cycle.ok) {
      res.status(cycle.conflictType === 'other_poller' ? 409 : 400).json({
        error: cycle.skipReason || 'Unable to sync pending Telegram updates.',
      });
      return;
    }

    const haltedOnError = cycle.failedCount > 0;

    await writeAuditLog({
      actorUid: req.profile!.uid,
      actorEmail: req.profile!.email,
      action: 'telegram_updates_synced',
      targetType: 'telegram_bot',
      status: haltedOnError ? 'error' : 'success',
      details: {
        skipped: Boolean(cycle.skipped),
        skipReason: cycle.skipReason,
        fetchedCount: cycle.fetchedCount,
        handledCount: cycle.handledCount,
        failedCount: cycle.failedCount,
        acknowledgedOffset: cycle.acknowledgedOffset,
      },
      ipAddress: getClientIp(req),
    });

    const integration = await getIntegrationStatus(true);
    res.status(haltedOnError ? 207 : 200).json({
      ok: !haltedOnError,
      skipped: Boolean(cycle.skipped),
      skipReason: cycle.skipReason,
      fetchedCount: cycle.fetchedCount,
      handledCount: cycle.handledCount,
      failedCount: cycle.failedCount,
      acknowledgedOffset: cycle.acknowledgedOffset,
      results: cycle.results,
      integration,
    });
  } catch (error) {
    console.error('Sync updates failed:', error);
    res.status(500).json({ error: 'Unable to sync pending Telegram updates.' });
  }
});

// ============================================================
// Current User Profile Endpoints
// ============================================================

app.get('/api/me', requireAuth, (req: AuthRequest, res) => {
  res.json({ profile: req.profile });
});

const updateMeSchema = z.object({
  displayName: z.string().trim().min(2).max(80).optional(),
  telegramHandle: z
    .string()
    .trim()
    .regex(/^@?[a-zA-Z0-9_]{3,64}$/, 'Invalid Telegram username format')
    .nullable()
    .or(z.literal(''))
    .optional(),
  telegramUserId: z
    .string()
    .trim()
    .regex(/^\d{5,20}$/, 'Telegram User ID must be a numeric ID (5-20 digits)')
    .nullable()
    .or(z.literal(''))
    .optional(),
});

app.patch('/api/me', requireAuth, async (req: AuthRequest, res) => {
  const parsed = updateMeSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid input.' });
    return;
  }

  try {
    const updated = await updateProfileDetails(req.profile!.uid, {
      displayName: parsed.data.displayName,
      telegramHandle:
        parsed.data.telegramHandle === '' ? null : parsed.data.telegramHandle,
      telegramUserId:
        parsed.data.telegramUserId === '' ? null : parsed.data.telegramUserId,
    });
    res.json({ profile: updated });
  } catch (error) {
    console.error('Profile update failed:', error);
    res.status(500).json({ error: 'Unable to update profile.' });
  }
});

// ============================================================
// Dashboard Summary (Strictly Real Database Aggregates)
// ============================================================

app.get('/api/dashboard', optionalAuth, async (_req, res) => {
  try {
    const periods = getPeriodKeys(new Date());
    const [
      integration,
      allGroups,
      activeChannels,
      todayStats,
      latestSnapshot,
      rules,
      broadcastStats,
      maintenanceMode,
      bannedCountRes,
      mutedCountRes,
      approvedCountRes,
      pendingCountRes,
      reportsCountRes,
    ] = await Promise.all([
      getIntegrationStatus(false),
      db
        .select()
        .from(groups)
        .where(eq(groups.isActive, true))
        .orderBy(desc(groups.allTimeScore), desc(groups.memberCount), groups.id),
      db
        .select()
        .from(channels)
        .where(eq(channels.isActive, true))
        .orderBy(desc(channels.memberCount), channels.id),
      db
        .select({
          totalMessages: sql<number>`coalesce(sum(${dailyScores.messageCount}), 0)::int`,
          totalParticipants: sql<number>`coalesce(sum(${dailyScores.activeParticipants}), 0)::int`,
          totalJoins: sql<number>`coalesce(sum(${dailyScores.verifiedJoins}), 0)::int`,
          totalLeaves: sql<number>`coalesce(sum(${dailyScores.verifiedLeaves}), 0)::int`,
          totalSpamBlocked: sql<number>`coalesce(sum(${dailyScores.rejectedSpamCount}), 0)::int`,
        })
        .from(dailyScores)
        .where(eq(dailyScores.scoreDate, periods.scoreDate)),
      db
        .select({ capturedAt: rankingSnapshots.capturedAt, periodType: rankingSnapshots.periodType })
        .from(rankingSnapshots)
        .orderBy(desc(rankingSnapshots.capturedAt))
        .limit(1),
      ensureDefaultScoreRules(),
      getBroadcastStats(),
      getMaintenanceMode(),
      db.select({ cnt: sql<number>`count(*)::int` }).from(groupBans).catch(() => [{ cnt: 0 }]),
      db.select({ cnt: sql<number>`count(*)::int` }).from(groupMutes).catch(() => [{ cnt: 0 }]),
      Promise.resolve([{ cnt: 0 }]),
      Promise.resolve([{ cnt: 0 }]),
      db.select({ cnt: sql<number>`count(*)::int` }).from(groupReports).catch(() => [{ cnt: 0 }]),
    ]);

    const totalGroupMembers = allGroups.reduce((sum, g) => sum + g.memberCount, 0);
    const totalChannelSubscribers = activeChannels.reduce((sum, c) => sum + c.memberCount, 0);
    const totalVerifiedEventsAllTime = allGroups.reduce((sum, g) => sum + g.totalVerifiedEvents, 0);

    const mappedGroups = allGroups.map((g, index) => {
      const rank = g.allTimeRank ?? index + 1;
      const rankDelta =
        g.previousAllTimeRank !== null && g.allTimeRank !== null
          ? g.previousAllTimeRank - g.allTimeRank
          : 0;
      return {
        id: g.id,
        telegramChatId: g.telegramChatId,
        title: g.title,
        username: g.username,
        chatType: g.chatType,
        countryCode: g.countryCode,
        category: g.category,
        memberCount: g.memberCount,
        botStatus: g.botStatus,
        isVerified: g.isVerified,
        rank,
        previousRank: g.previousAllTimeRank,
        rankDelta,
        totalScore: Number(g.allTimeScore),
        xp: g.xp,
        level: g.level,
        trophyTier: getTrophyTier(rank),
        totalVerifiedEvents: g.totalVerifiedEvents,
        totalVerifiedJoins: g.totalVerifiedJoins,
        totalVerifiedLeaves: g.totalVerifiedLeaves,
        netGrowth: g.totalVerifiedJoins - g.totalVerifiedLeaves,
        lastSyncedAt: g.lastSyncedAt,
        lastEventAt: g.lastEventAt,
      };
    });

    const risingGroups = [...mappedGroups]
      .sort((a, b) => b.rankDelta - a.rankDelta || b.netGrowth - a.netGrowth || b.totalScore - a.totalScore)
      .slice(0, 5);

    const mostActiveGroups = [...mappedGroups]
      .sort((a, b) => b.totalVerifiedEvents - a.totalVerifiedEvents || b.totalScore - a.totalScore)
      .slice(0, 5);

    res.json({
      integration,
      maintenanceMode,
      periods,
      kpis: {
        registeredGroups: allGroups.length,
        registeredChannels: activeChannels.length,
        totalMembers: totalGroupMembers + totalChannelSubscribers,
        totalGroupMembers,
        totalChannelSubscribers,
        todayMessages: todayStats[0]?.totalMessages ?? 0,
        todayActiveParticipants: todayStats[0]?.totalParticipants ?? 0,
        todayNetGrowth: (todayStats[0]?.totalJoins ?? 0) - (todayStats[0]?.totalLeaves ?? 0),
        todaySpamBlocked: todayStats[0]?.totalSpamBlocked ?? 0,
        totalVerifiedEventsAllTime,
        totalBroadcastsSent: broadcastStats.overall.sentDeliveries,
        totalBroadcastJobs: broadcastStats.overall.totalJobs,
        bannedMembers: bannedCountRes[0]?.cnt ?? 0,
        mutedMembers: mutedCountRes[0]?.cnt ?? 0,
        approvedMembers: approvedCountRes[0]?.cnt ?? 0,
        pendingMembers: pendingCountRes[0]?.cnt ?? 0,
        totalReports: reportsCountRes[0]?.cnt ?? 0,
        botStatus: integration.botConnected ? 'ONLINE' : 'OFFLINE',
        latestSnapshotAt: latestSnapshot[0]?.capturedAt ?? null,
      },
      top3: mappedGroups.slice(0, 3),
      top10: mappedGroups.slice(0, 10),
      risingGroups,
      mostActiveGroups,
      activeRuleCount: rules.filter((r) => r.isActive).length,
    });
  } catch (error) {
    console.error('Dashboard fetch failed:', error);
    res.status(500).json({ error: 'Unable to load dashboard data.' });
  }
});

// ============================================================
// Leaderboard & Groups Directory (All-Time / Daily / Weekly / Monthly)
// ============================================================

const leaderboardQuerySchema = z.object({
  period: z.enum(['all_time', 'daily', 'weekly', 'monthly']).default('all_time'),
  tier: z.enum(['all', 'top3', 'top10', 'top20', 'top50', 'top100']).default('all'),
  sort: z.enum(['score', 'growth', 'activity', 'rising']).default('score'),
  country: z.string().trim().max(4).optional(),
  search: z.string().trim().max(100).optional(),
  periodKey: z.string().trim().max(20).optional(),
});

app.get('/api/leaderboard', async (req, res) => {
  const parsed = leaderboardQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid leaderboard query parameters.' });
    return;
  }

  const { period, tier, sort, search, periodKey } = parsed.data;
  const country = parsed.data.country ? parsed.data.country.toUpperCase() : undefined;
  const nowPeriods = getPeriodKeys(new Date());

  try {
    let entries: Array<{
      id: number;
      telegramChatId: string;
      title: string;
      username: string | null;
      chatType: string;
      countryCode: string | null;
      category: string;
      memberCount: number;
      botStatus: string;
      isVerified: boolean;
      rank: number;
      previousRank: number | null;
      rankDelta: number;
      totalScore: number;
      xp: number;
      level: number;
      trophyTier: string | null;
      activityPoints: number;
      participationPoints: number;
      growthPoints: number;
      messageCount: number;
      activeParticipants: number;
      verifiedJoins: number;
      verifiedLeaves: number;
      netGrowth: number;
      lastSyncedAt: Date | null;
      lastEventAt: Date | null;
    }> = [];

    let resolvedPeriodKey = 'all_time';

    const countryRows = await db
      .select({ countryCode: groups.countryCode })
      .from(groups)
      .where(eq(groups.isActive, true));
    const availableCountries = Array.from(
      new Set(countryRows.map((c) => c.countryCode).filter((c): c is string => Boolean(c)))
    ).sort();

    if (period === 'all_time') {
      const conditions = [eq(groups.isActive, true)];
      if (country) conditions.push(eq(groups.countryCode, country));
      if (search) {
        conditions.push(
          or(
            ilike(groups.title, `%${search}%`),
            ilike(groups.username, `%${search}%`),
            ilike(groups.telegramChatId, `%${search}%`),
            ilike(groups.category, `%${search}%`)
          )!
        );
      }

      const groupRows = await db
        .select()
        .from(groups)
        .where(and(...conditions))
        .orderBy(desc(groups.allTimeScore), desc(groups.memberCount), groups.id);

      entries = groupRows.map((g, idx) => {
        const rank = g.allTimeRank ?? idx + 1;
        const rankDelta =
          g.previousAllTimeRank !== null && g.allTimeRank !== null
            ? g.previousAllTimeRank - g.allTimeRank
            : 0;
        return {
          id: g.id,
          telegramChatId: g.telegramChatId,
          title: g.title,
          username: g.username,
          chatType: g.chatType,
          countryCode: g.countryCode,
          category: g.category,
          memberCount: g.memberCount,
          botStatus: g.botStatus,
          isVerified: g.isVerified,
          rank,
          previousRank: g.previousAllTimeRank,
          rankDelta,
          totalScore: Number(g.allTimeScore),
          xp: g.xp,
          level: g.level,
          trophyTier: getTrophyTier(rank),
          activityPoints: 0,
          participationPoints: 0,
          growthPoints: 0,
          messageCount: g.totalVerifiedEvents,
          activeParticipants: 0,
          verifiedJoins: g.totalVerifiedJoins,
          verifiedLeaves: g.totalVerifiedLeaves,
          netGrowth: g.totalVerifiedJoins - g.totalVerifiedLeaves,
          lastSyncedAt: g.lastSyncedAt,
          lastEventAt: g.lastEventAt,
        };
      });
    } else if (period === 'daily') {
      resolvedPeriodKey = periodKey || nowPeriods.scoreDate;
      const conditions = [eq(dailyScores.scoreDate, resolvedPeriodKey), eq(groups.isActive, true)];
      if (country) conditions.push(eq(groups.countryCode, country));
      if (search) {
        conditions.push(
          or(
            ilike(groups.title, `%${search}%`),
            ilike(groups.username, `%${search}%`),
            ilike(groups.telegramChatId, `%${search}%`)
          )!
        );
      }

      const rows = await db
        .select({
          group: groups,
          score: dailyScores,
        })
        .from(dailyScores)
        .innerJoin(groups, eq(dailyScores.groupId, groups.id))
        .where(and(...conditions))
        .orderBy(desc(dailyScores.totalScore), desc(dailyScores.activeParticipants), groups.id);

      entries = rows.map((r, idx) => {
        const rank = r.score.rank ?? idx + 1;
        return {
          id: r.group.id,
          telegramChatId: r.group.telegramChatId,
          title: r.group.title,
          username: r.group.username,
          chatType: r.group.chatType,
          countryCode: r.group.countryCode,
          category: r.group.category,
          memberCount: r.group.memberCount,
          botStatus: r.group.botStatus,
          isVerified: r.group.isVerified,
          rank,
          previousRank: r.group.previousAllTimeRank,
          rankDelta:
            r.group.previousAllTimeRank !== null && r.group.allTimeRank !== null
              ? r.group.previousAllTimeRank - r.group.allTimeRank
              : 0,
          totalScore: Number(r.score.totalScore),
          xp: r.group.xp,
          level: r.group.level,
          trophyTier: getTrophyTier(rank),
          activityPoints: Number(r.score.activityPoints),
          participationPoints: Number(r.score.participationPoints),
          growthPoints: Number(r.score.growthPoints),
          messageCount: r.score.messageCount,
          activeParticipants: r.score.activeParticipants,
          verifiedJoins: r.score.verifiedJoins,
          verifiedLeaves: r.score.verifiedLeaves,
          netGrowth: r.score.verifiedJoins - r.score.verifiedLeaves,
          lastSyncedAt: r.group.lastSyncedAt,
          lastEventAt: r.group.lastEventAt,
        };
      });
    } else if (period === 'weekly') {
      resolvedPeriodKey = periodKey || nowPeriods.scoreWeek;
      const conditions = [eq(weeklyScores.scoreWeek, resolvedPeriodKey), eq(groups.isActive, true)];
      if (country) conditions.push(eq(groups.countryCode, country));
      if (search) {
        conditions.push(
          or(
            ilike(groups.title, `%${search}%`),
            ilike(groups.username, `%${search}%`),
            ilike(groups.telegramChatId, `%${search}%`)
          )!
        );
      }

      const rows = await db
        .select({
          group: groups,
          score: weeklyScores,
        })
        .from(weeklyScores)
        .innerJoin(groups, eq(weeklyScores.groupId, groups.id))
        .where(and(...conditions))
        .orderBy(desc(weeklyScores.totalScore), desc(weeklyScores.activeParticipants), groups.id);

      entries = rows.map((r, idx) => {
        const rank = r.score.rank ?? idx + 1;
        return {
          id: r.group.id,
          telegramChatId: r.group.telegramChatId,
          title: r.group.title,
          username: r.group.username,
          chatType: r.group.chatType,
          countryCode: r.group.countryCode,
          category: r.group.category,
          memberCount: r.group.memberCount,
          botStatus: r.group.botStatus,
          isVerified: r.group.isVerified,
          rank,
          previousRank: r.group.previousAllTimeRank,
          rankDelta:
            r.group.previousAllTimeRank !== null && r.group.allTimeRank !== null
              ? r.group.previousAllTimeRank - r.group.allTimeRank
              : 0,
          totalScore: Number(r.score.totalScore),
          xp: r.group.xp,
          level: r.group.level,
          trophyTier: getTrophyTier(rank),
          activityPoints: Number(r.score.activityPoints),
          participationPoints: Number(r.score.participationPoints),
          growthPoints: Number(r.score.growthPoints),
          messageCount: r.score.messageCount,
          activeParticipants: r.score.activeParticipants,
          verifiedJoins: r.score.verifiedJoins,
          verifiedLeaves: r.score.verifiedLeaves,
          netGrowth: r.score.verifiedJoins - r.score.verifiedLeaves,
          lastSyncedAt: r.group.lastSyncedAt,
          lastEventAt: r.group.lastEventAt,
        };
      });
    } else {
      resolvedPeriodKey = periodKey || nowPeriods.scoreMonth;
      const conditions = [eq(monthlyScores.scoreMonth, resolvedPeriodKey), eq(groups.isActive, true)];
      if (country) conditions.push(eq(groups.countryCode, country));
      if (search) {
        conditions.push(
          or(
            ilike(groups.title, `%${search}%`),
            ilike(groups.username, `%${search}%`),
            ilike(groups.telegramChatId, `%${search}%`)
          )!
        );
      }

      const rows = await db
        .select({
          group: groups,
          score: monthlyScores,
        })
        .from(monthlyScores)
        .innerJoin(groups, eq(monthlyScores.groupId, groups.id))
        .where(and(...conditions))
        .orderBy(
          desc(monthlyScores.totalScore),
          desc(monthlyScores.activeParticipants),
          groups.id
        );

      entries = rows.map((r, idx) => {
        const rank = r.score.rank ?? idx + 1;
        return {
          id: r.group.id,
          telegramChatId: r.group.telegramChatId,
          title: r.group.title,
          username: r.group.username,
          chatType: r.group.chatType,
          countryCode: r.group.countryCode,
          category: r.group.category,
          memberCount: r.group.memberCount,
          botStatus: r.group.botStatus,
          isVerified: r.group.isVerified,
          rank,
          previousRank: r.group.previousAllTimeRank,
          rankDelta:
            r.group.previousAllTimeRank !== null && r.group.allTimeRank !== null
              ? r.group.previousAllTimeRank - r.group.allTimeRank
              : 0,
          totalScore: Number(r.score.totalScore),
          xp: r.group.xp,
          level: r.group.level,
          trophyTier: getTrophyTier(rank),
          activityPoints: Number(r.score.activityPoints),
          participationPoints: Number(r.score.participationPoints),
          growthPoints: Number(r.score.growthPoints),
          messageCount: r.score.messageCount,
          activeParticipants: r.score.activeParticipants,
          verifiedJoins: r.score.verifiedJoins,
          verifiedLeaves: r.score.verifiedLeaves,
          netGrowth: r.score.verifiedJoins - r.score.verifiedLeaves,
          lastSyncedAt: r.group.lastSyncedAt,
          lastEventAt: r.group.lastEventAt,
        };
      });
    }

    if (sort === 'growth') {
      entries.sort((a, b) => b.netGrowth - a.netGrowth || b.memberCount - a.memberCount || b.totalScore - a.totalScore);
    } else if (sort === 'activity') {
      entries.sort((a, b) => b.messageCount - a.messageCount || b.activeParticipants - a.activeParticipants || b.totalScore - a.totalScore);
    } else if (sort === 'rising') {
      entries.sort((a, b) => b.rankDelta - a.rankDelta || b.netGrowth - a.netGrowth || b.totalScore - a.totalScore);
    }

    const tierLimits: Record<string, number> = {
      top3: 3,
      top10: 10,
      top20: 20,
      top50: 50,
      top100: 100,
      all: entries.length,
    };
    const limit = tierLimits[tier] ?? entries.length;

    res.json({
      period,
      periodKey: resolvedPeriodKey,
      tier,
      sort,
      country: country || null,
      availableCountries,
      totalCount: entries.length,
      entries: entries.slice(0, limit),
    });
  } catch (error) {
    console.error('Leaderboard fetch failed:', error);
    res.status(500).json({ error: 'Unable to load leaderboard.' });
  }
});

// ============================================================
// Direct Group Connection & Verification (via Live Telegram Bot API)
// ============================================================

const registerGroupSchema = z.object({
  chatIdentifier: z
    .string()
    .trim()
    .min(2, 'Enter a valid Telegram group ID (e.g. -1001234567890) or public @username.')
    .max(100),
  countryCode: z
    .string()
    .trim()
    .regex(/^[A-Z]{2}$/, 'Use a 2-letter ISO country code (e.g. IN, US)')
    .nullable()
    .or(z.literal(''))
    .optional(),
  category: z.string().trim().min(2).max(40).optional(),
});

app.post('/api/groups/register', requireAuth, async (req: AuthRequest, res) => {
  const parsed = registerGroupSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid group identifier.' });
    return;
  }

  try {
    if (req.profile!.role !== 'admin') {
      const perms = await getOrCreateUserPermissions(req.profile!.uid);
      if (!perms.canConnectDestinations) {
        res.status(403).json({
          error: 'Connecting new Telegram destinations is disabled for your account.',
        });
        return;
      }
      const ownedRows = await db
        .select({ cnt: sql<number>`count(*)::int` })
        .from(groups)
        .where(and(eq(groups.registeredByUid, req.profile!.uid), eq(groups.isActive, true)));
      if ((ownedRows[0]?.cnt ?? 0) >= perms.maxDestinations) {
        res.status(400).json({
          error: `Destination limit reached (${perms.maxDestinations} connected groups). Contact an admin to increase your quota.`,
        });
        return;
      }
    }

    const verification = await verifyAndFetchTelegramGroup(parsed.data.chatIdentifier);
    if (!verification.ok) {
      await writeAuditLog({
        actorUid: req.profile!.uid,
        actorEmail: req.profile!.email,
        action: 'group_register_rejected',
        targetType: 'group',
        targetId: parsed.data.chatIdentifier,
        status: 'rejected',
        details: { error: verification.error },
        ipAddress: getClientIp(req),
      });
      res.status(400).json({ error: verification.error });
      return;
    }

    const g = verification.group;
    const now = new Date();
    const countryCode =
      parsed.data.countryCode === '' ? null : parsed.data.countryCode ?? undefined;

    const upserted = await db
      .insert(groups)
      .values({
        telegramChatId: g.telegramChatId,
        title: g.title,
        username: g.username,
        chatType: g.chatType,
        description: g.description,
        countryCode: countryCode ?? null,
        category: parsed.data.category || 'General',
        memberCount: g.memberCount,
        baselineMemberCount: g.memberCount,
        botStatus: g.botStatus,
        canPinMessages: g.canPinMessages,
        canDeleteMessages: g.canDeleteMessages,
        canRestrictMembers: g.canRestrictMembers,
        isVerified: true,
        isActive: true,
        registeredByUid: req.profile!.uid,
        lastSyncedAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: groups.telegramChatId,
        set: {
          title: g.title,
          username: g.username,
          chatType: g.chatType,
          description: g.description,
          ...(countryCode !== undefined ? { countryCode } : {}),
          ...(parsed.data.category ? { category: parsed.data.category } : {}),
          memberCount: g.memberCount,
          botStatus: g.botStatus,
          canPinMessages: g.canPinMessages,
          canDeleteMessages: g.canDeleteMessages,
          canRestrictMembers: g.canRestrictMembers,
          isVerified: true,
          isActive: true,
          lastSyncedAt: now,
          updatedAt: now,
        },
      })
      .returning();

    const periods = getPeriodKeys(now);
    await recomputePeriodRanks(periods);
    await syncGroupXpAndAchievements(upserted[0].id);

    await createNotification({
      userUid: req.profile!.uid,
      type: 'connection',
      title: `Group Connected: ${g.title}`,
      message: `Verified via Telegram Bot API (${g.memberCount} members, bot status: ${g.botStatus}).`,
      linkPath: `/groups/${upserted[0].id}`,
    });

    await writeAuditLog({
      actorUid: req.profile!.uid,
      actorEmail: req.profile!.email,
      action: 'group_registered',
      targetType: 'group',
      targetId: String(upserted[0].id),
      status: 'success',
      details: {
        telegramChatId: g.telegramChatId,
        title: g.title,
        memberCount: g.memberCount,
        botStatus: g.botStatus,
      },
      ipAddress: getClientIp(req),
    });

    res.status(201).json({ group: upserted[0] });
  } catch (error) {
    console.error('Group verification failed:', error);
    res.status(500).json({ error: 'Unable to activate Telegram group.' });
  }
});

// Sync real group metadata from Telegram API
app.post('/api/groups/:id/sync', requireAuth, async (req: AuthRequest, res) => {
  const groupId = Number(req.params.id);
  if (!Number.isInteger(groupId) || groupId <= 0) {
    res.status(400).json({ error: 'Invalid group ID.' });
    return;
  }

  try {
    const existing = await db
      .select()
      .from(groups)
      .where(eq(groups.id, groupId))
      .limit(1);

    if (existing.length === 0) {
      res.status(404).json({ error: 'Group not found.' });
      return;
    }

    const verification = await verifyAndFetchTelegramGroup(existing[0].telegramChatId);
    if (!verification.ok) {
      res.status(400).json({ error: verification.error });
      return;
    }

    const g = verification.group;
    const now = new Date();
    const updated = await db
      .update(groups)
      .set({
        title: g.title,
        username: g.username,
        description: g.description,
        memberCount: g.memberCount,
        botStatus: g.botStatus,
        canPinMessages: g.canPinMessages,
        canDeleteMessages: g.canDeleteMessages,
        canRestrictMembers: g.canRestrictMembers,
        isActive: g.botStatus === 'administrator' || g.botStatus === 'member',
        lastSyncedAt: now,
        updatedAt: now,
      })
      .where(eq(groups.id, groupId))
      .returning();

    await syncGroupXpAndAchievements(groupId);

    await writeAuditLog({
      actorUid: req.profile!.uid,
      actorEmail: req.profile!.email,
      action: 'group_synced',
      targetType: 'group',
      targetId: String(groupId),
      status: 'success',
      details: { memberCount: g.memberCount, botStatus: g.botStatus },
      ipAddress: getClientIp(req),
    });

    res.json({ group: updated[0] });
  } catch (error) {
    console.error('Group sync failed:', error);
    res.status(500).json({ error: 'Unable to sync group with Telegram API.' });
  }
});

// Active Verified Groups API + Live Dead-Group Cleaner (CORS-enabled)
app.options(['/api/active-groups', '/api/clean-groups'], (_req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.sendStatus(204);
});

app.get('/api/active-groups', optionalAuth, async (req: AuthRequest, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  try {
    const verifyLive = String(req.query.verify || '').toLowerCase() === 'true';
    if (verifyLive) {
      const cronHeader = req.headers['x-cron-secret'];
      const isAdmin =
        req.profile?.role === 'admin' ||
        req.profile?.role === 'super_admin' ||
        verifyInternalCronSecret(typeof cronHeader === 'string' ? cronHeader : undefined);
      if (!isAdmin) {
        res.status(403).json({
          status: 'error',
          error: 'Administrator authorization required for live Telegram verification (?verify=true).',
        });
        return;
      }
      const report = await verifyAndCleanGroups({
        actorId: req.profile?.uid || 'api_admin',
        actorName: req.profile?.email || 'API Admin',
      });
      res.json({
        status: 'ok',
        verified: true,
        active_count: report.active_count,
        removed_count: report.removed_count,
        groups: report.active_groups,
        removed_groups: report.removed_groups,
      });
      return;
    }

    const active = await listSavedActiveGroups();
    res.json({
      status: 'ok',
      verified: false,
      active_count: active.length,
      groups: active,
    });
  } catch (error) {
    console.error('Active groups API failed:', error);
    res.status(500).json({ status: 'error', error: 'Unable to load active groups.' });
  }
});

app.post('/api/clean-groups', optionalAuth, async (req: AuthRequest, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  try {
    const cronHeader = req.headers['x-cron-secret'];
    const isAdmin =
      req.profile?.role === 'admin' ||
      req.profile?.role === 'super_admin' ||
      verifyInternalCronSecret(typeof cronHeader === 'string' ? cronHeader : undefined);
    if (!isAdmin) {
      res.status(403).json({ status: 'error', error: 'Administrator authorization required.' });
      return;
    }
    const report = await verifyAndCleanGroups({
      actorId: req.profile?.uid || 'api_admin',
      actorName: req.profile?.email || 'API Admin',
    });
    res.json({
      status: 'ok',
      active_count: report.active_count,
      removed_count: report.removed_count,
      groups: report.active_groups,
      removed_groups: report.removed_groups,
    });
  } catch (error) {
    console.error('Clean groups API failed:', error);
    res.status(500).json({ status: 'error', error: 'Unable to verify and clean groups.' });
  }
});

// Group Detail Page Data
app.get('/api/groups/:id', async (req, res, next) => {
  if (req.params.id === 'compare') {
    next();
    return;
  }
  const groupId = Number(req.params.id);
  if (!Number.isInteger(groupId) || groupId <= 0) {
    res.status(400).json({ error: 'Invalid group ID.' });
    return;
  }

  try {
    const groupRows = await db
      .select()
      .from(groups)
      .where(eq(groups.id, groupId))
      .limit(1);

    if (groupRows.length === 0) {
      res.status(404).json({ error: 'Group not found.' });
      return;
    }

    const group = groupRows[0];
    const periods = getPeriodKeys(new Date());

    const [
      todayScore,
      weekScore,
      monthScore,
      dailyHistory,
      snapshotHistory,
      recentEvents,
    ] = await Promise.all([
      db
        .select()
        .from(dailyScores)
        .where(and(eq(dailyScores.groupId, groupId), eq(dailyScores.scoreDate, periods.scoreDate)))
        .limit(1),
      db
        .select()
        .from(weeklyScores)
        .where(
          and(eq(weeklyScores.groupId, groupId), eq(weeklyScores.scoreWeek, periods.scoreWeek))
        )
        .limit(1),
      db
        .select()
        .from(monthlyScores)
        .where(
          and(
            eq(monthlyScores.groupId, groupId),
            eq(monthlyScores.scoreMonth, periods.scoreMonth)
          )
        )
        .limit(1),
      db
        .select()
        .from(dailyScores)
        .where(eq(dailyScores.groupId, groupId))
        .orderBy(desc(dailyScores.scoreDate))
        .limit(30),
      db
        .select()
        .from(rankingSnapshots)
        .where(eq(rankingSnapshots.groupId, groupId))
        .orderBy(desc(rankingSnapshots.capturedAt))
        .limit(40),
      db
        .select({
          id: activityEvents.id,
          eventType: activityEvents.eventType,
          contentLength: activityEvents.contentLength,
          pointsAwarded: activityEvents.pointsAwarded,
          isAccepted: activityEvents.isAccepted,
          rejectionReason: activityEvents.rejectionReason,
          eventTimestamp: activityEvents.eventTimestamp,
        })
        .from(activityEvents)
        .where(eq(activityEvents.groupId, groupId))
        .orderBy(desc(activityEvents.eventTimestamp))
        .limit(30),
    ]);

    res.json({
      group: {
        ...group,
        allTimeScore: Number(group.allTimeScore),
      },
      currentRanks: {
        allTime: group.allTimeRank,
        daily: todayScore[0]?.rank ?? null,
        weekly: weekScore[0]?.rank ?? null,
        monthly: monthScore[0]?.rank ?? null,
      },
      periodScores: {
        daily: todayScore[0]
          ? {
              totalScore: Number(todayScore[0].totalScore),
              activityPoints: Number(todayScore[0].activityPoints),
              participationPoints: Number(todayScore[0].participationPoints),
              growthPoints: Number(todayScore[0].growthPoints),
              messageCount: todayScore[0].messageCount,
              activeParticipants: todayScore[0].activeParticipants,
              verifiedJoins: todayScore[0].verifiedJoins,
              verifiedLeaves: todayScore[0].verifiedLeaves,
              rejectedSpamCount: todayScore[0].rejectedSpamCount,
            }
          : null,
        weekly: weekScore[0]
          ? {
              totalScore: Number(weekScore[0].totalScore),
              messageCount: weekScore[0].messageCount,
              activeParticipants: weekScore[0].activeParticipants,
              verifiedJoins: weekScore[0].verifiedJoins,
              verifiedLeaves: weekScore[0].verifiedLeaves,
            }
          : null,
        monthly: monthScore[0]
          ? {
              totalScore: Number(monthScore[0].totalScore),
              messageCount: monthScore[0].messageCount,
              activeParticipants: monthScore[0].activeParticipants,
              verifiedJoins: monthScore[0].verifiedJoins,
              verifiedLeaves: monthScore[0].verifiedLeaves,
            }
          : null,
      },
      dailyHistory: dailyHistory.reverse().map((d) => ({
        date: d.scoreDate,
        totalScore: Number(d.totalScore),
        activityPoints: Number(d.activityPoints),
        participationPoints: Number(d.participationPoints),
        growthPoints: Number(d.growthPoints),
        messages: d.messageCount,
        participants: d.activeParticipants,
        joins: d.verifiedJoins,
        leaves: d.verifiedLeaves,
        rank: d.rank,
      })),
      rankHistory: snapshotHistory.reverse().map((s) => ({
        id: s.id,
        periodType: s.periodType,
        periodKey: s.periodKey,
        rank: s.rank,
        totalScore: Number(s.totalScore),
        memberCount: s.memberCount,
        capturedAt: s.capturedAt,
      })),
      recentEvents: recentEvents.map((e) => ({
        ...e,
        pointsAwarded: Number(e.pointsAwarded),
      })),
    });
  } catch (error) {
    console.error('Group detail fetch failed:', error);
    res.status(500).json({ error: 'Unable to load group details.' });
  }
});

// ============================================================
// Analytics & Verified Reports
// ============================================================

app.get('/api/analytics', async (req, res) => {
  const timeframe =
    req.query.timeframe === 'weekly' || req.query.timeframe === 'monthly'
      ? req.query.timeframe
      : 'daily';

  try {
    let series: Array<{
      periodKey: string;
      totalScore: number;
      messages: number;
      activeParticipants: number;
      verifiedJoins: number;
      verifiedLeaves: number;
      spamBlocked: number;
    }> = [];

    if (timeframe === 'daily') {
      const rows = await db
        .select({
          periodKey: dailyScores.scoreDate,
          totalScore: sql<string>`coalesce(sum(${dailyScores.totalScore}), 0)`,
          messages: sql<number>`coalesce(sum(${dailyScores.messageCount}), 0)::int`,
          activeParticipants: sql<number>`coalesce(sum(${dailyScores.activeParticipants}), 0)::int`,
          verifiedJoins: sql<number>`coalesce(sum(${dailyScores.verifiedJoins}), 0)::int`,
          verifiedLeaves: sql<number>`coalesce(sum(${dailyScores.verifiedLeaves}), 0)::int`,
          spamBlocked: sql<number>`coalesce(sum(${dailyScores.rejectedSpamCount}), 0)::int`,
        })
        .from(dailyScores)
        .groupBy(dailyScores.scoreDate)
        .orderBy(desc(dailyScores.scoreDate))
        .limit(30);

      series = rows.reverse().map((r) => ({
        periodKey: r.periodKey,
        totalScore: Number(r.totalScore),
        messages: r.messages,
        activeParticipants: r.activeParticipants,
        verifiedJoins: r.verifiedJoins,
        verifiedLeaves: r.verifiedLeaves,
        spamBlocked: r.spamBlocked,
      }));
    } else if (timeframe === 'weekly') {
      const rows = await db
        .select({
          periodKey: weeklyScores.scoreWeek,
          totalScore: sql<string>`coalesce(sum(${weeklyScores.totalScore}), 0)`,
          messages: sql<number>`coalesce(sum(${weeklyScores.messageCount}), 0)::int`,
          activeParticipants: sql<number>`coalesce(sum(${weeklyScores.activeParticipants}), 0)::int`,
          verifiedJoins: sql<number>`coalesce(sum(${weeklyScores.verifiedJoins}), 0)::int`,
          verifiedLeaves: sql<number>`coalesce(sum(${weeklyScores.verifiedLeaves}), 0)::int`,
        })
        .from(weeklyScores)
        .groupBy(weeklyScores.scoreWeek)
        .orderBy(desc(weeklyScores.scoreWeek))
        .limit(16);

      series = rows.reverse().map((r) => ({
        periodKey: r.periodKey,
        totalScore: Number(r.totalScore),
        messages: r.messages,
        activeParticipants: r.activeParticipants,
        verifiedJoins: r.verifiedJoins,
        verifiedLeaves: r.verifiedLeaves,
        spamBlocked: 0,
      }));
    } else {
      const rows = await db
        .select({
          periodKey: monthlyScores.scoreMonth,
          totalScore: sql<string>`coalesce(sum(${monthlyScores.totalScore}), 0)`,
          messages: sql<number>`coalesce(sum(${monthlyScores.messageCount}), 0)::int`,
          activeParticipants: sql<number>`coalesce(sum(${monthlyScores.activeParticipants}), 0)::int`,
          verifiedJoins: sql<number>`coalesce(sum(${monthlyScores.verifiedJoins}), 0)::int`,
          verifiedLeaves: sql<number>`coalesce(sum(${monthlyScores.verifiedLeaves}), 0)::int`,
        })
        .from(monthlyScores)
        .groupBy(monthlyScores.scoreMonth)
        .orderBy(desc(monthlyScores.scoreMonth))
        .limit(12);

      series = rows.reverse().map((r) => ({
        periodKey: r.periodKey,
        totalScore: Number(r.totalScore),
        messages: r.messages,
        activeParticipants: r.activeParticipants,
        verifiedJoins: r.verifiedJoins,
        verifiedLeaves: r.verifiedLeaves,
        spamBlocked: 0,
      }));
    }

    const integrityStats = await db
      .select({
        acceptedEvents: sql<number>`count(*) filter (where ${activityEvents.isAccepted} = true)::int`,
        rejectedEvents: sql<number>`count(*) filter (where ${activityEvents.isAccepted} = false)::int`,
      })
      .from(activityEvents);

    const rejectionBreakdown = await db
      .select({
        reason: activityEvents.rejectionReason,
        count: sql<number>`count(*)::int`,
      })
      .from(activityEvents)
      .where(eq(activityEvents.isAccepted, false))
      .groupBy(activityEvents.rejectionReason);

    res.json({
      timeframe,
      series,
      integrity: {
        acceptedEvents: integrityStats[0]?.acceptedEvents ?? 0,
        rejectedEvents: integrityStats[0]?.rejectedEvents ?? 0,
        rejectionBreakdown: rejectionBreakdown.map((r) => ({
          reason: r.reason || 'unspecified',
          count: r.count,
        })),
      },
    });
  } catch (error) {
    console.error('Analytics query failed:', error);
    res.status(500).json({ error: 'Unable to load analytics.' });
  }
});

app.get('/api/reports', async (req, res) => {
  const period =
    req.query.period === 'daily' ||
    req.query.period === 'weekly' ||
    req.query.period === 'monthly'
      ? req.query.period
      : 'all_time';

  try {
    const snapshots = await db
      .select({
        id: rankingSnapshots.id,
        groupId: rankingSnapshots.groupId,
        groupTitle: groups.title,
        groupUsername: groups.username,
        telegramChatId: groups.telegramChatId,
        periodType: rankingSnapshots.periodType,
        periodKey: rankingSnapshots.periodKey,
        rank: rankingSnapshots.rank,
        previousRank: rankingSnapshots.previousRank,
        totalScore: rankingSnapshots.totalScore,
        memberCount: rankingSnapshots.memberCount,
        activeParticipants: rankingSnapshots.activeParticipants,
        capturedAt: rankingSnapshots.capturedAt,
      })
      .from(rankingSnapshots)
      .innerJoin(groups, eq(rankingSnapshots.groupId, groups.id))
      .where(eq(rankingSnapshots.periodType, period))
      .orderBy(desc(rankingSnapshots.capturedAt), rankingSnapshots.rank)
      .limit(200);

    res.json({
      period,
      snapshots: snapshots.map((s) => ({
        ...s,
        totalScore: Number(s.totalScore),
      })),
    });
  } catch (error) {
    console.error('Reports fetch failed:', error);
    res.status(500).json({ error: 'Unable to load ranking reports.' });
  }
});

app.get('/api/reports/export.csv', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ranked = await db
      .select()
      .from(groups)
      .where(eq(groups.isActive, true))
      .orderBy(desc(groups.allTimeScore), desc(groups.memberCount), groups.id);

    const header = [
      'Rank',
      'Telegram Chat ID',
      'Group Title',
      'Username',
      'Members',
      'All-Time Score',
      'Verified Events',
      'Verified Joins',
      'Verified Leaves',
      'Bot Status',
      'Last Synced (UTC)',
    ].join(',');

    const lines = ranked.map((g, idx) =>
      [
        g.allTimeRank ?? idx + 1,
        g.telegramChatId,
        g.title,
        g.username ? `@${g.username}` : '',
        g.memberCount,
        Number(g.allTimeScore).toFixed(2),
        g.totalVerifiedEvents,
        g.totalVerifiedJoins,
        g.totalVerifiedLeaves,
        g.botStatus,
        g.lastSyncedAt ? g.lastSyncedAt.toISOString() : '',
      ]
        .map(escapeCsvCell)
        .join(',')
    );

    await writeAuditLog({
      actorUid: req.profile!.uid,
      actorEmail: req.profile!.email,
      action: 'report_csv_exported',
      targetType: 'report',
      status: 'success',
      details: { rowCount: ranked.length },
      ipAddress: getClientIp(req),
    });

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="krish-group-ranking-report-${new Date().toISOString().slice(0, 10)}.csv"`
    );
    res.send([header, ...lines].join('\n'));
  } catch (error) {
    console.error('CSV export failed:', error);
    res.status(500).json({ error: 'Unable to export CSV report.' });
  }
});

// ============================================================
// Admin Panel Endpoints (Strictly Admin Role + Audit Logged)
// ============================================================

app.get('/api/admin/score-rules', requireAuth, requireAdmin, async (_req, res) => {
  try {
    const rules = await ensureDefaultScoreRules();
    res.json({
      rules: rules.map((r) => ({
        ...r,
        value: Number(r.value),
      })),
    });
  } catch (error) {
    console.error('Admin score rules fetch failed:', error);
    res.status(500).json({ error: 'Unable to load scoring rules.' });
  }
});

const updateRuleSchema = z.object({
  value: z.number().min(-1000).max(10000),
  isActive: z.boolean().optional(),
});

app.put('/api/admin/score-rules/:ruleKey', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
  const ruleKey = String(req.params.ruleKey || '').trim();
  const parsed = updateRuleSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid scoring rule value.' });
    return;
  }

  try {
    await ensureDefaultScoreRules();
    const updated = await db
      .update(scoreRules)
      .set({
        value: parsed.data.value.toFixed(2),
        isActive: parsed.data.isActive ?? true,
        updatedByUid: req.profile!.uid,
        updatedAt: new Date(),
      })
      .where(eq(scoreRules.ruleKey, ruleKey))
      .returning();

    if (updated.length === 0) {
      res.status(404).json({ error: 'Scoring rule not found.' });
      return;
    }

    await writeAuditLog({
      actorUid: req.profile!.uid,
      actorEmail: req.profile!.email,
      action: 'score_rule_updated',
      targetType: 'score_rule',
      targetId: ruleKey,
      status: 'success',
      details: { value: parsed.data.value, isActive: parsed.data.isActive ?? true },
      ipAddress: getClientIp(req),
    });

    res.json({
      rule: {
        ...updated[0],
        value: Number(updated[0].value),
      },
    });
  } catch (error) {
    console.error('Score rule update failed:', error);
    res.status(500).json({ error: 'Unable to update scoring rule.' });
  }
});

app.post('/api/admin/rankings/recalculate', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
  try {
    const result = await recalculateAllGroupScores();
    await writeAuditLog({
      actorUid: req.profile!.uid,
      actorEmail: req.profile!.email,
      action: 'rankings_recalculated',
      targetType: 'ranking',
      status: 'success',
      details: result,
      ipAddress: getClientIp(req),
    });
    res.json({ ok: true, ...result });
  } catch (error) {
    console.error('Recalculate rankings failed:', error);
    res.status(500).json({ error: 'Unable to recalculate rankings.' });
  }
});

const captureSnapshotSchema = z.object({
  periodType: z.enum(['all_time', 'daily', 'weekly', 'monthly']).default('all_time'),
});

app.post('/api/admin/snapshots/capture', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
  const parsed = captureSnapshotSchema.safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid snapshot period type.' });
    return;
  }

  try {
    const result = await captureRankingSnapshot(parsed.data.periodType);
    await writeAuditLog({
      actorUid: req.profile!.uid,
      actorEmail: req.profile!.email,
      action: 'ranking_snapshot_captured',
      targetType: 'ranking_snapshot',
      targetId: result.periodKey,
      status: 'success',
      details: result,
      ipAddress: getClientIp(req),
    });
    res.json({ ok: true, ...result });
  } catch (error) {
    console.error('Snapshot capture failed:', error);
    res.status(500).json({ error: 'Unable to capture ranking snapshot.' });
  }
});

const setWebhookSchema = z.object({
  webhookUrl: z.string().trim().url().optional().or(z.literal('')),
});

app.post('/api/admin/telegram/set-webhook', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
  const parsed = setWebhookSchema.safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid webhook URL format.' });
    return;
  }

  try {
    pausePollerForWebhook();
    const customUrl = parsed.data.webhookUrl ? parsed.data.webhookUrl : undefined;
    const result = await registerTelegramWebhook(customUrl);
    await writeAuditLog({
      actorUid: req.profile!.uid,
      actorEmail: req.profile!.email,
      action: 'telegram_webhook_configured',
      targetType: 'telegram_webhook',
      status: result.ok ? 'success' : 'error',
      details: result.ok ? { webhookUrl: result.webhookUrl } : { error: result.error },
      ipAddress: getClientIp(req),
    });

    if (!result.ok) {
      await resumePollerIfNoWebhook();
      res.status(400).json({ error: result.error });
      return;
    }

    const status = await getIntegrationStatus(true);
    res.json({ ok: true, webhookUrl: result.webhookUrl, integration: status });
  } catch (error) {
    await resumePollerIfNoWebhook();
    console.error('Set webhook failed:', error);
    res.status(500).json({ error: 'Unable to register Telegram webhook.' });
  }
});

app.post('/api/admin/telegram/delete-webhook', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
  try {
    const result = await deleteTelegramWebhook(false);
    await writeAuditLog({
      actorUid: req.profile!.uid,
      actorEmail: req.profile!.email,
      action: 'telegram_webhook_deleted',
      targetType: 'telegram_webhook',
      status: result.ok ? 'success' : 'error',
      details: result.ok ? { dropPendingUpdates: false } : { error: result.error },
      ipAddress: getClientIp(req),
    });

    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }

    startConflictSafeTelegramPoller();
    const status = await getIntegrationStatus(true);
    res.json({ ok: true, integration: status });
  } catch (error) {
    console.error('Delete webhook failed:', error);
    res.status(500).json({ error: 'Unable to delete Telegram webhook.' });
  }
});

app.post('/api/admin/telegram/sync-commands', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
  try {
    const adminIds = await getAllAuthorizedTelegramAdminIds();
    const report = await syncTelegramBotCommandsDetailed(adminIds);
    await writeAuditLog({
      actorUid: req.profile!.uid,
      actorEmail: req.profile!.email,
      action: 'telegram_commands_synced',
      targetType: 'telegram_bot',
      status: report.ok ? 'success' : 'error',
      details: {
        defaultCount: report.defaultCount,
        privateUserCount: report.privateUserCount,
        groupCount: report.groupCount,
        groupAdminCount: report.groupAdminCount,
        adminChatMenusSynced: report.adminChatMenusSynced,
        errors: report.errors,
      },
      ipAddress: getClientIp(req),
    });
    res.json({ ok: report.ok, report });
  } catch (error) {
    console.error('Sync commands failed:', error);
    res.status(500).json({ error: 'Unable to sync Telegram command menus.' });
  }
});

app.get('/api/admin/users', requireAuth, requireAdmin, async (_req, res) => {
  try {
    const users = await listAllProfiles();
    res.json({ users });
  } catch (error) {
    console.error('Admin users fetch failed:', error);
    res.status(500).json({ error: 'Unable to load users.' });
  }
});

const updateRoleSchema = z.object({
  role: z.enum(['admin', 'moderator', 'member']),
});

app.patch('/api/admin/users/:uid/role', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
  const targetUid = String(req.params.uid || '').trim();
  const parsed = updateRoleSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid role value.' });
    return;
  }

  if (targetUid === req.profile!.uid && parsed.data.role !== 'admin') {
    res.status(400).json({ error: 'You cannot demote your own administrator account.' });
    return;
  }

  try {
    const updated = await updateUserRole(targetUid, parsed.data.role);
    if (!updated) {
      res.status(404).json({ error: 'User profile not found.' });
      return;
    }

    await writeAuditLog({
      actorUid: req.profile!.uid,
      actorEmail: req.profile!.email,
      action: 'user_role_updated',
      targetType: 'profile',
      targetId: targetUid,
      status: 'success',
      details: { targetEmail: updated.email, newRole: parsed.data.role },
      ipAddress: getClientIp(req),
    });

    res.json({ user: updated });
  } catch (error) {
    console.error('Role update failed:', error);
    res.status(500).json({ error: 'Unable to update user role.' });
  }
});

app.get('/api/admin/audit-logs', requireAuth, requireAdmin, async (req, res) => {
  try {
    const limit = Number(req.query.limit || 100);
    const logs = await listAuditLogs(Number.isFinite(limit) ? limit : 100);
    res.json({ logs });
  } catch (error) {
    console.error('Audit logs fetch failed:', error);
    res.status(500).json({ error: 'Unable to load audit logs.' });
  }
});

const groupStatusSchema = z.object({
  isActive: z.boolean(),
});

app.patch('/api/admin/groups/:id/status', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
  const groupId = Number(req.params.id);
  const parsed = groupStatusSchema.safeParse(req.body);
  if (!Number.isInteger(groupId) || groupId <= 0 || !parsed.success) {
    res.status(400).json({ error: 'Invalid group ID or status.' });
    return;
  }

  try {
    const updated = await db
      .update(groups)
      .set({ isActive: parsed.data.isActive, updatedAt: new Date() })
      .where(eq(groups.id, groupId))
      .returning();

    if (updated.length === 0) {
      res.status(404).json({ error: 'Group not found.' });
      return;
    }

    await recomputePeriodRanks(getPeriodKeys(new Date()));

    await writeAuditLog({
      actorUid: req.profile!.uid,
      actorEmail: req.profile!.email,
      action: parsed.data.isActive ? 'group_activated' : 'group_suspended',
      targetType: 'group',
      targetId: String(groupId),
      status: 'success',
      details: { title: updated[0].title, isActive: parsed.data.isActive },
      ipAddress: getClientIp(req),
    });

    res.json({ group: updated[0] });
  } catch (error) {
    console.error('Group status update failed:', error);
    res.status(500).json({ error: 'Unable to update group status.' });
  }
});

// ============================================================
// Admin Broadcast & Channel Management Endpoints (Admin Only)
// ============================================================

app.get('/api/admin/broadcast/overview', requireAuth, requireAdmin, async (_req, res) => {
  try {
    const [stats, destinations, jobs] = await Promise.all([
      getBroadcastStats(),
      listRegisteredDestinations(),
      listBroadcastJobs(50),
    ]);
    res.json({
      stats,
      groups: destinations.groups,
      channels: destinations.channels,
      jobs,
    });
  } catch (error) {
    console.error('Broadcast overview fetch failed:', error);
    res.status(500).json({ error: 'Unable to load broadcast overview.' });
  }
});

const registerChannelSchema = z.object({
  chatIdentifier: z.string().trim().min(2).max(128),
});

app.post('/api/admin/channels/register', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
  const parsed = registerChannelSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Provide a valid Telegram channel @username or -100... chat ID.' });
    return;
  }

  try {
    const result = await registerAuthorizedChannel(parsed.data.chatIdentifier, req.profile!.uid);
    if (!result.ok) {
      await writeAuditLog({
        actorUid: req.profile!.uid,
        actorEmail: req.profile!.email,
        action: 'channel_register_rejected',
        targetType: 'channel',
        targetId: parsed.data.chatIdentifier,
        status: 'rejected',
        details: { error: result.error },
        ipAddress: getClientIp(req),
      });
      res.status(400).json({ error: result.error });
      return;
    }
    res.status(201).json({ channel: result.channel });
  } catch (error) {
    console.error('Channel registration failed:', error);
    res.status(500).json({ error: 'Unable to register Telegram channel.' });
  }
});

app.post('/api/admin/channels/:id/sync', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
  const channelId = Number(req.params.id);
  if (!Number.isInteger(channelId) || channelId <= 0) {
    res.status(400).json({ error: 'Invalid channel ID.' });
    return;
  }
  try {
    const result = await syncChannelStatus(channelId);
    if (!result.ok) {
      res.status(404).json({ error: result.error });
      return;
    }
    res.json({ channel: result.channel, permissionCheck: result.permissionCheck });
  } catch (error) {
    console.error('Channel sync failed:', error);
    res.status(500).json({ error: 'Unable to verify channel permissions.' });
  }
});

app.patch('/api/admin/channels/:id/status', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
  const channelId = Number(req.params.id);
  const parsed = groupStatusSchema.safeParse(req.body);
  if (!Number.isInteger(channelId) || channelId <= 0 || !parsed.success) {
    res.status(400).json({ error: 'Invalid channel ID or status.' });
    return;
  }
  try {
    const updated = await db
      .update(channels)
      .set({ isActive: parsed.data.isActive, updatedAt: new Date() })
      .where(eq(channels.id, channelId))
      .returning();
    if (updated.length === 0) {
      res.status(404).json({ error: 'Channel not found.' });
      return;
    }
    res.json({ channel: updated[0] });
  } catch (error) {
    console.error('Channel status update failed:', error);
    res.status(500).json({ error: 'Unable to update channel status.' });
  }
});

const uploadMediaSchema = z.object({
  mediaType: z.enum(['photo', 'video', 'document']),
  filename: z.string().trim().min(1).max(160),
  mimeType: z.string().trim().min(3).max(120),
  base64Data: z.string().min(4),
});

app.post(
  '/api/admin/broadcast/upload',
  requireAuth,
  requireAdmin,
  express.json({ limit: '22mb' }),
  async (req: AuthRequest, res) => {
    const parsed = uploadMediaSchema.safeParse(req.body);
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
    } catch (error) {
      console.error('Broadcast media upload failed:', error);
      res.status(500).json({ error: 'Unable to store uploaded media.' });
    }
  }
);

const createBroadcastJobSchema = z.object({
  title: z.string().trim().max(160).optional(),
  targetType: z.enum(['group', 'channel']),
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

app.post('/api/admin/broadcast/jobs', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
  const parsed = createBroadcastJobSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid broadcast payload.' });
    return;
  }

  try {
    const scheduledDate = parsed.data.scheduledFor ? new Date(parsed.data.scheduledFor) : null;
    const created = await createBroadcastJob({
      ...parsed.data,
      scheduledFor: scheduledDate,
      createdByUid: req.profile!.uid,
      source: 'dashboard',
    });

    if (!created.ok) {
      res.status(400).json({ error: created.error });
      return;
    }

    res.status(201).json({ job: created.job, recipients: created.recipients });
  } catch (error) {
    console.error('Create broadcast job failed:', error);
    res.status(500).json({ error: 'Unable to create broadcast job.' });
  }
});

app.get('/api/admin/broadcast/jobs/:id', requireAuth, requireAdmin, async (req, res) => {
  const jobId = Number(req.params.id);
  if (!Number.isInteger(jobId) || jobId <= 0) {
    res.status(400).json({ error: 'Invalid job ID.' });
    return;
  }
  try {
    const detail = await getBroadcastJobDetail(jobId);
    if (!detail) {
      res.status(404).json({ error: 'Broadcast job not found.' });
      return;
    }
    res.json(detail);
  } catch (error) {
    console.error('Broadcast job detail failed:', error);
    res.status(500).json({ error: 'Unable to load broadcast job details.' });
  }
});

const confirmBroadcastSchema = z.object({
  dryRunOverride: z.boolean().optional(),
});

app.post('/api/admin/broadcast/jobs/:id/confirm', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
  const jobId = Number(req.params.id);
  const parsed = confirmBroadcastSchema.safeParse(req.body || {});
  if (!Number.isInteger(jobId) || jobId <= 0 || !parsed.success) {
    res.status(400).json({ error: 'Invalid broadcast confirmation payload.' });
    return;
  }

  try {
    const result = await confirmAndStartBroadcastJob(jobId, {
      dryRunOverride: parsed.data.dryRunOverride,
      actorUid: req.profile!.uid,
      actorEmail: req.profile!.email,
    });
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    res.json({ ok: true, job: result.job });
  } catch (error) {
    console.error('Confirm broadcast failed:', error);
    res.status(500).json({ error: 'Unable to confirm broadcast.' });
  }
});

app.post('/api/admin/broadcast/jobs/:id/pause', requireAuth, requireAdmin, async (req, res) => {
  const jobId = Number(req.params.id);
  const result = await pauseBroadcastJob(Number.isInteger(jobId) ? jobId : undefined);
  if (!result.ok) {
    res.status(400).json({ error: result.error });
    return;
  }
  res.json({ ok: true, job: result.job });
});

app.post('/api/admin/broadcast/jobs/:id/resume', requireAuth, requireAdmin, async (req, res) => {
  const jobId = Number(req.params.id);
  const result = await resumeBroadcastJob(Number.isInteger(jobId) ? jobId : undefined);
  if (!result.ok) {
    res.status(400).json({ error: result.error });
    return;
  }
  res.json({ ok: true, job: result.job });
});

app.post('/api/admin/broadcast/jobs/:id/stop', requireAuth, requireAdmin, async (req, res) => {
  const jobId = Number(req.params.id);
  const result = await stopBroadcastJob(Number.isInteger(jobId) ? jobId : undefined);
  if (!result.ok) {
    res.status(400).json({ error: result.error });
    return;
  }
  res.json({ ok: true, job: result.job });
});

app.post('/api/admin/broadcast/jobs/:id/cancel', requireAuth, requireAdmin, async (req, res) => {
  const jobId = Number(req.params.id);
  const result = await cancelBroadcastJob(Number.isInteger(jobId) ? jobId : undefined);
  if (!result.ok) {
    res.status(400).json({ error: result.error });
    return;
  }
  res.json({ ok: true, job: result.job });
});

app.post('/api/admin/broadcast/jobs/:id/pin', requireAuth, requireAdmin, async (req, res) => {
  const jobId = Number(req.params.id);
  const result = await pinBroadcastJobMessages(Number.isInteger(jobId) ? jobId : undefined);
  if (!result.ok) {
    res.status(400).json({ error: result.error });
    return;
  }
  res.json(result);
});

app.post('/api/admin/broadcast/emergency-stop', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
  try {
    const result = await emergencyStopAllBroadcasts(req.profile!.uid, req.profile!.email);
    res.json({ ok: true, ...result });
  } catch (error) {
    console.error('Emergency stop failed:', error);
    res.status(500).json({ error: 'Unable to execute emergency stop.' });
  }
});

app.get('/api/admin/broadcast/jobs/:id/export', requireAuth, requireAdmin, async (req, res) => {
  const jobId = Number(req.params.id);
  if (!Number.isInteger(jobId) || jobId <= 0) {
    res.status(400).json({ error: 'Invalid job ID.' });
    return;
  }
  try {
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

    const csv = [header, ...lines].join('\n');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="broadcast-job-${detail.job.id}-report.csv"`
    );
    res.send(csv);
  } catch (error) {
    console.error('Export broadcast CSV failed:', error);
    res.status(500).json({ error: 'Unable to export broadcast report.' });
  }
});

// ============================================================
// Ecosystem Pro Controls, Language Sync & Season Management
// ============================================================
app.get('/api/ecosystem/public-config', async (_req, res) => {
  try {
    const controls = await getEcosystemControls();
    res.json({
      ok: true,
      features: controls.features,
      aiEnabled: controls.ai.enabled,
      streakFreezeCoinCost: controls.rewards.streakFreezeCoinCost,
      supportedLanguages: ['en', 'hi'],
    });
  } catch (error) {
    console.error('Public ecosystem config failed:', error);
    res.status(500).json({ ok: false, error: 'Unable to load ecosystem configuration.' });
  }
});

app.get('/api/user/language', requireAuth, async (req: AuthRequest, res) => {
  try {
    const tgId = req.profile?.telegramUserId;
    const language: SupportedLang = tgId ? await getUserLanguage(tgId) : 'en';
    res.json({ ok: true, language, linkedTelegramUserId: tgId ?? null });
  } catch (error) {
    console.error('Load user language failed:', error);
    res.status(500).json({ ok: false, error: 'Unable to load language preference.' });
  }
});

app.patch('/api/user/language', requireAuth, async (req: AuthRequest, res) => {
  const langRaw = String(req.body?.language || '').toLowerCase();
  if (langRaw !== 'en' && langRaw !== 'hi') {
    res.status(400).json({ ok: false, error: 'Language must be en or hi.' });
    return;
  }
  try {
    const tgId = req.profile?.telegramUserId;
    if (tgId) {
      await setUserLanguage(tgId, langRaw);
    }
    res.json({ ok: true, language: langRaw, persistedToTelegram: Boolean(tgId) });
  } catch (error) {
    console.error('Save user language failed:', error);
    res.status(500).json({ ok: false, error: 'Unable to update language preference.' });
  }
});

app.get('/api/admin/ecosystem-controls', requireAuth, requireAdmin, async (_req, res) => {
  try {
    const [controls, aiTelemetry, recentAuditLogs] = await Promise.all([
      getEcosystemControls(true),
      getAiUsageTelemetrySummary(),
      listAuditLogs(25),
    ]);
    res.json({ ok: true, controls, aiTelemetry, recentAuditLogs });
  } catch (error) {
    console.error('Load admin ecosystem controls failed:', error);
    res.status(500).json({ ok: false, error: 'Unable to load ecosystem controls.' });
  }
});

app.put('/api/admin/ecosystem-controls', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
  try {
    const patch = req.body && typeof req.body === 'object' ? req.body : {};
    const updated = await updateEcosystemControls(patch, req.profile!.uid);
    await writeAuditLog({
      actorUid: req.profile!.uid,
      actorEmail: req.profile!.email,
      action: 'update_ecosystem_controls',
      targetType: 'system',
      targetId: 'ecosystem_controls',
      status: 'success',
      details: {
        features: updated.features,
        ai: updated.ai,
        rewards: updated.rewards,
        missionCount: updated.missions.length,
      },
      ipAddress: getClientIp(req),
    });
    res.json({ ok: true, controls: updated });
  } catch (error) {
    console.error('Update admin ecosystem controls failed:', error);
    res.status(500).json({ ok: false, error: 'Unable to save ecosystem controls.' });
  }
});

app.get('/api/admin/seasons', requireAuth, requireAdmin, async (_req, res) => {
  try {
    const rows = await db
      .select()
      .from(tgSeasons)
      .orderBy(desc(tgSeasons.seasonNumber))
      .limit(50);
    res.json({ ok: true, seasons: rows });
  } catch (error) {
    console.error('Load admin seasons failed:', error);
    res.status(500).json({ ok: false, error: 'Unable to load competitive seasons.' });
  }
});

app.post('/api/admin/seasons', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
  const titleRaw = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
  const closePrevious = req.body?.closePrevious !== false;

  try {
    const maxRes = await db
      .select({ seasonNumber: tgSeasons.seasonNumber })
      .from(tgSeasons)
      .orderBy(desc(tgSeasons.seasonNumber))
      .limit(1);
    const nextNumber = (maxRes[0]?.seasonNumber ?? 0) + 1;
    const seasonTitle = titleRaw || `KRISH Arena Season ${nextNumber}`;

    if (closePrevious) {
      const topGroups = await db
        .select()
        .from(groups)
        .where(eq(groups.isActive, true))
        .orderBy(desc(groups.allTimeScore))
        .limit(10);

      const hof = topGroups.map((g, idx) => ({
        rank: g.allTimeRank ?? idx + 1,
        groupTitle: g.title,
        telegramChatId: g.telegramChatId,
        score: Number(g.allTimeScore ?? 0),
      }));

      await db
        .update(tgSeasons)
        .set({ status: 'ended', endedAt: new Date(), hallOfFameJson: hof })
        .where(eq(tgSeasons.status, 'active'));
    }

    const [created] = await db
      .insert(tgSeasons)
      .values({
        seasonNumber: nextNumber,
        title: seasonTitle,
        status: 'active',
        startedByTelegramId: req.profile?.telegramUserId ?? req.profile?.uid ?? null,
        startedAt: new Date(),
        hallOfFameJson: [],
      })
      .returning();

    await writeAuditLog({
      actorUid: req.profile!.uid,
      actorEmail: req.profile!.email,
      action: 'create_arena_season',
      targetType: 'season',
      targetId: String(created.id),
      status: 'success',
      details: { seasonNumber: nextNumber, title: seasonTitle, closePrevious },
      ipAddress: getClientIp(req),
    });

    res.status(201).json({ ok: true, season: created });
  } catch (error) {
    console.error('Create admin season failed:', error);
    res.status(500).json({ ok: false, error: 'Unable to start new season.' });
  }
});

app.patch('/api/admin/seasons/:id', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
  const id = Number(req.params.id);
  const statusRaw = String(req.body?.status || '').toLowerCase();
  const titleRaw = typeof req.body?.title === 'string' ? req.body.title.trim() : undefined;
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ ok: false, error: 'Invalid season ID.' });
    return;
  }

  try {
    const updatePayload: Record<string, unknown> = {};
    if (titleRaw) updatePayload.title = titleRaw.slice(0, 120);

    if (statusRaw === 'active') {
      await db.update(tgSeasons).set({ status: 'ended', endedAt: new Date() }).where(eq(tgSeasons.status, 'active'));
      updatePayload.status = 'active';
      updatePayload.endedAt = null;
    } else if (statusRaw === 'ended') {
      const topGroups = await db
        .select()
        .from(groups)
        .where(eq(groups.isActive, true))
        .orderBy(desc(groups.allTimeScore))
        .limit(10);
      updatePayload.status = 'ended';
      updatePayload.endedAt = new Date();
      updatePayload.hallOfFameJson = topGroups.map((g, idx) => ({
        rank: g.allTimeRank ?? idx + 1,
        groupTitle: g.title,
        telegramChatId: g.telegramChatId,
        score: Number(g.allTimeScore ?? 0),
      }));
    }

    if (Object.keys(updatePayload).length === 0) {
      res.status(400).json({ ok: false, error: 'Provide status or title to update.' });
      return;
    }

    const [updated] = await db.update(tgSeasons).set(updatePayload).where(eq(tgSeasons.id, id)).returning();
    if (!updated) {
      res.status(404).json({ ok: false, error: 'Season not found.' });
      return;
    }

    await writeAuditLog({
      actorUid: req.profile!.uid,
      actorEmail: req.profile!.email,
      action: 'update_arena_season',
      targetType: 'season',
      targetId: String(id),
      status: 'success',
      details: { status: updated.status, title: updated.title },
      ipAddress: getClientIp(req),
    });

    res.json({ ok: true, season: updated });
  } catch (error) {
    console.error('Update admin season failed:', error);
    res.status(500).json({ ok: false, error: 'Unable to update season.' });
  }
});

// ============================================================
// All-in-One Platform Routes (Management, Channels, User Broadcast,
// Notifications, Analytics Summary, Admin Controls & Backup)
// ============================================================
registerPlatformRoutes(app);
registerAiStudioRoutes(app);
registerArenaRoutes(app);
registerGrowthRoutes(app);
registerFreeRoutes(app);
registerUltraProRoutes(app);
registerVideoRoutes(app);
registerStickerRoutes(app);
registerPicWorkRoutes(app);
registerStarsRoutes(app);
registerAutoDeleteRoutes(app);
registerMessageControlRoutes(app);
registerGroupSystemsExpansionRoutes(app);
registerVoiceInviteRoutes(app);
registerGroupLinkRoutes(app);
registerPhotoStudioRoutes(app);
registerAutoPromoRoutes(app);
registerAdvancedInfoRoutes(app);
registerTagTaskRoutes(app);
registerPromoAdsRoutes(app);
registerLiveLeaderboardRoutes(app);

app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

// ============================================================
// Static Assets / Vite Dev Server Middleware
// ============================================================

async function startServer() {
  await ensureDatabaseTables();
  await ensurePhotoStudioDatabaseReady();
  await recordPendingMigrations().catch(() => {});
  void loadEmojiSystemConfig(true).catch(() => {});
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
      },
      appType: 'spa',
    });

    // HMR WebSockets are disabled in this proxied dev environment; provide a clean
    // WebSocket-free /@vite/client module so Vite CSS injection & module transforms
    // work with zero console WebSocket errors.
    app.get('/@vite/client', (_req, res) => {
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache');
      res.send(`
const sheetsMap = new Map();
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    document.head.appendChild(style);
  } else if (style.textContent !== content) {
    style.textContent = content;
  }
  sheetsMap.set(id, style);
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    document.head.removeChild(style);
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  return {
    data: {},
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    decline() {},
    invalidate() {},
    on() {},
    off() {},
    send() {},
  };
}
export function injectQuery(url, queryToInject) {
  if (url[0] !== '.' && url[0] !== '/') return url;
  const pathname = url.replace(/[?#].*$/, '');
  const { search, hash } = new URL(url, 'http://vite.dev');
  return pathname + '?' + queryToInject + (search ? '&' + search.slice(1) : '') + (hash || '');
}
export class ErrorOverlay extends HTMLElement {}
`);
    });

    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    const runtime = getDeploymentRuntimeSnapshot();
    console.log(
      `KRISH GROUP RANKING PRO server running on http://0.0.0.0:${PORT} (env=${runtime.nodeEnv}, cloudRun=${runtime.isCloudRun}, preview=${runtime.isPreviewEnvironment})`
    );
    if (runtime.publicWebhookEligible && !runtime.isPreviewEnvironment) {
      // Production Cloud Run with valid public HTTPS webhook host: register/verify webhook first
      // so we never trigger a spurious getUpdates 409 conflict during startup.
      startProductionWebhookWatchdog();
      ensureProductionWebhookHealthy()
        .then((wh) => {
          if (!wh.ok || wh.mode !== 'webhook') {
            console.warn(
              `[Telegram Startup] Webhook not active (${wh.reason}); falling back to conflict-safe polling.`
            );
            startConflictSafeTelegramPoller();
          }
        })
        .catch((err) => {
          console.error('[Telegram Startup] Webhook check failed; falling back to poller:', err);
          startConflictSafeTelegramPoller();
        });
    } else {
      startConflictSafeTelegramPoller();
      startProductionWebhookWatchdog();
    }
    startBroadcastScheduler();
    startUltimateTaskScheduler();
    startAutoDeleteScheduler();
    startAutoPromoScheduler();
    startSecretEventExpiryScheduler();
    startPromoAdsScheduler();
    startSecurityProScheduler();
    void ensureSecretEventTables().catch((err) => {
      console.warn('[SecretEvent] Table init warning:', err instanceof Error ? err.message : err);
    });
    void ensureArenaAnalyticsTables().catch((err) => {
      console.warn('[ArenaAnalytics] Table init warning:', err instanceof Error ? err.message : err);
    });
    void ensurePromoAdsTables().catch((err) => {
      console.warn('[PromoAds] Table init warning:', err instanceof Error ? err.message : err);
    });
    void ensureSecurityProTables().catch((err) => {
      console.warn('[SecurityPro] Table init warning:', err instanceof Error ? err.message : err);
    });
    startAllActiveCloneRuntimes().catch((err) => {
      console.error('[Clone Runtime] Startup restore error:', err);
    });
  });

  process.on('unhandledRejection', (reason) => {
    console.error('[Process] Unhandled promise rejection:', reason);
  });

  process.on('uncaughtException', (err) => {
    console.error('[Process] Uncaught exception:', err);
  });

  let shuttingDown = false;
  const handleShutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[Process] Received ${signal}; draining gracefully...`);
    stopTelegramPoller();
    stopProductionWebhookWatchdog();
    stopBroadcastScheduler();
    stopUltimateTaskScheduler();
    stopAutoDeleteScheduler();
    stopAutoPromoScheduler();
    stopSecretEventExpiryScheduler();
    stopPromoAdsScheduler();
    stopSecurityProScheduler();
    stopAllCloneRuntimes();
    const forceTimer = setTimeout(() => {
      console.warn('[Process] Forced exit after 10s drain timeout.');
      process.exit(0);
    }, 10_000);
    forceTimer.unref();
    server.close(() => {
      clearTimeout(forceTimer);
      process.exit(0);
    });
  };
  process.once('SIGTERM', () => handleShutdown('SIGTERM'));
  process.once('SIGINT', () => handleShutdown('SIGINT'));
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
