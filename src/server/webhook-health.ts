import crypto from 'crypto';
import { writeAuditLog } from '../db/users.ts';
import {
  getExpectedWebhookUrl,
  getLiveWebhookInfo,
  getWebhookSecret,
  isBotTokenConfigured,
  isPrivateDevPreviewUrl,
  isPublicHttpsUrl,
  registerTelegramWebhook,
} from './telegram.ts';
import { pausePollerForWebhook, resumePollerIfNoWebhook } from './telegram-poller.ts';

// ============================================================
// Bounded Webhook Update Deduplication (Prevents Double-Execution)
// ============================================================

const MAX_PROCESSED_UPDATE_IDS = 5000;
const processedUpdateIds = new Map<number, number>(); // update_id -> timestampMs
const inFlightUpdateIds = new Set<number>();

let duplicateUpdatesBlocked = 0;
let lastWebhookCheckAt: string | null = null;
let lastWebhookRecoveryAt: string | null = null;
let lastWebhookRecoveryError: string | null = null;
let webhookWatchdogTimer: ReturnType<typeof setInterval> | null = null;

function pruneProcessedUpdateIds() {
  if (processedUpdateIds.size <= MAX_PROCESSED_UPDATE_IDS) return;
  const excess = processedUpdateIds.size - Math.floor(MAX_PROCESSED_UPDATE_IDS * 0.8);
  let removed = 0;
  for (const key of processedUpdateIds.keys()) {
    processedUpdateIds.delete(key);
    removed += 1;
    if (removed >= excess) break;
  }
}

export function claimWebhookUpdateOnce(updateId: number | null): {
  claimed: boolean;
  reason?: 'in_flight' | 'already_processed';
} {
  if (updateId === null || !Number.isInteger(updateId)) {
    return { claimed: true };
  }
  if (inFlightUpdateIds.has(updateId)) {
    duplicateUpdatesBlocked += 1;
    return { claimed: false, reason: 'in_flight' };
  }
  if (processedUpdateIds.has(updateId)) {
    duplicateUpdatesBlocked += 1;
    return { claimed: false, reason: 'already_processed' };
  }
  inFlightUpdateIds.add(updateId);
  return { claimed: true };
}

export function releaseWebhookUpdateClaim(updateId: number | null, succeeded: boolean) {
  if (updateId === null || !Number.isInteger(updateId)) return;
  inFlightUpdateIds.delete(updateId);
  if (succeeded) {
    processedUpdateIds.set(updateId, Date.now());
    pruneProcessedUpdateIds();
  }
}

// ============================================================
// Timing-Safe Internal Cron / Cloud Scheduler Secret Verification
// ============================================================

export function verifyInternalCronSecret(providedHeader: string | undefined): boolean {
  const configured =
    process.env.INTERNAL_CRON_SECRET?.trim() || process.env.TELEGRAM_WEBHOOK_SECRET?.trim();
  if (!configured || !providedHeader) return false;
  const a = Buffer.from(configured);
  const b = Buffer.from(providedHeader.trim());
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

// ============================================================
// Truthful Cloud Run & Environment Runtime Telemetry
// ============================================================

export interface DeploymentRuntimeSnapshot {
  nodeEnv: string;
  isCloudRun: boolean;
  kService: string | null;
  kRevision: string | null;
  isPreviewEnvironment: boolean;
  publicWebhookEligible: boolean;
  expectedWebhookUrl: string | null;
  uptimeSeconds: number;
  memoryMb: number;
  duplicateUpdatesBlocked: number;
  lastWebhookCheckAt: string | null;
  lastWebhookRecoveryAt: string | null;
  lastWebhookRecoveryError: string | null;
  alwaysOnVerified: boolean;
}

export function getDeploymentRuntimeSnapshot(): DeploymentRuntimeSnapshot {
  const nodeEnv = process.env.NODE_ENV || 'development';
  const kService = process.env.K_SERVICE?.trim() || null;
  const kRevision = process.env.K_REVISION?.trim() || null;
  const isCloudRun = Boolean(kService);
  const expectedWebhookUrl = getExpectedWebhookUrl();
  const appUrl = process.env.APP_URL?.trim() || '';
  const isPreviewEnvironment =
    nodeEnv !== 'production' ||
    isPrivateDevPreviewUrl(appUrl) ||
    Boolean(kService && /^ais-(dev|pre)-/i.test(kService));

  const publicWebhookEligible = Boolean(
    expectedWebhookUrl &&
      isPublicHttpsUrl(expectedWebhookUrl) &&
      !isPrivateDevPreviewUrl(expectedWebhookUrl) &&
      isBotTokenConfigured() &&
      Boolean(getWebhookSecret())
  );

  return {
    nodeEnv,
    isCloudRun,
    kService,
    kRevision,
    isPreviewEnvironment,
    publicWebhookEligible,
    expectedWebhookUrl,
    uptimeSeconds: Math.floor(process.uptime()),
    memoryMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
    duplicateUpdatesBlocked,
    lastWebhookCheckAt,
    lastWebhookRecoveryAt,
    lastWebhookRecoveryError,
    alwaysOnVerified: Boolean(
      isCloudRun && !isPreviewEnvironment && nodeEnv === 'production' && publicWebhookEligible
    ),
  };
}

// ============================================================
// Production Webhook Self-Healing Watchdog
// ============================================================

export async function ensureProductionWebhookHealthy(options?: {
  forceRegister?: boolean;
}): Promise<{
  ok: boolean;
  mode: 'webhook' | 'polling_preview' | 'not_configured' | 'error';
  recovered?: boolean;
  webhookUrl?: string | null;
  pendingUpdateCount?: number;
  lastErrorMessage?: string | null;
  reason: string;
}> {
  lastWebhookCheckAt = new Date().toISOString();

  if (!isBotTokenConfigured()) {
    return {
      ok: false,
      mode: 'not_configured',
      reason: 'TELEGRAM_BOT_TOKEN is not configured.',
    };
  }

  const runtime = getDeploymentRuntimeSnapshot();
  if (!runtime.publicWebhookEligible || runtime.isPreviewEnvironment) {
    // Preview / non-production environment: never register an ais-dev-* 302 webhook.
    await resumePollerIfNoWebhook();
    return {
      ok: true,
      mode: 'polling_preview',
      webhookUrl: null,
      reason:
        'Running in AI Studio preview / non-production mode (public HTTPS webhook host without auth redirect not active). Conflict-safe polling is used.',
    };
  }

  const expectedUrl = runtime.expectedWebhookUrl!;
  const live = await getLiveWebhookInfo();
  if (!live) {
    lastWebhookRecoveryError = 'Failed to inspect Telegram getWebhookInfo.';
    return {
      ok: false,
      mode: 'error',
      reason: lastWebhookRecoveryError,
    };
  }

  const currentUrl = live.url || '';
  const pendingCount = live.pending_update_count ?? 0;
  const lastErrMsg = live.last_error_message ?? null;
  const lastErrDateMs =
    typeof live.last_error_date === 'number' ? live.last_error_date * 1000 : null;
  const urlMatches = currentUrl === expectedUrl;
  const hasRecentDeliveryError = Boolean(
    lastErrMsg &&
      lastErrDateMs &&
      Date.now() - lastErrDateMs < 15 * 60 * 1000 &&
      pendingCount > 0
  );

  if (urlMatches && !hasRecentDeliveryError && !options?.forceRegister) {
    pausePollerForWebhook();
    lastWebhookRecoveryError = null;
    return {
      ok: true,
      mode: 'webhook',
      recovered: false,
      webhookUrl: currentUrl,
      pendingUpdateCount: pendingCount,
      lastErrorMessage: lastErrMsg,
      reason: 'Production Telegram webhook verified healthy.',
    };
  }

  // Self-heal: re-register the single valid production webhook without dropping pending updates
  pausePollerForWebhook();
  const reg = await registerTelegramWebhook(expectedUrl);
  if (!reg.ok) {
    lastWebhookRecoveryError = reg.error || 'Auto-recovery setWebhook failed.';
    await writeAuditLog({
      action: 'telegram_webhook_auto_recovery',
      targetType: 'webhook',
      status: 'error',
      details: {
        expectedUrl,
        previousUrl: currentUrl || null,
        error: lastWebhookRecoveryError,
      },
    }).catch(() => undefined);
    await resumePollerIfNoWebhook();
    return {
      ok: false,
      mode: 'error',
      webhookUrl: currentUrl || null,
      reason: lastWebhookRecoveryError,
    };
  }

  lastWebhookRecoveryAt = new Date().toISOString();
  lastWebhookRecoveryError = null;
  await writeAuditLog({
    action: 'telegram_webhook_auto_recovery',
    targetType: 'webhook',
    status: 'success',
    details: {
      webhookUrl: expectedUrl,
      previousUrl: currentUrl || null,
      previousError: lastErrMsg,
      pendingUpdateCount: pendingCount,
    },
  }).catch(() => undefined);

  return {
    ok: true,
    mode: 'webhook',
    recovered: true,
    webhookUrl: expectedUrl,
    pendingUpdateCount: pendingCount,
    lastErrorMessage: null,
    reason: 'Production Telegram webhook registered/recovered successfully.',
  };
}

export function startProductionWebhookWatchdog() {
  if (webhookWatchdogTimer) {
    clearInterval(webhookWatchdogTimer);
    webhookWatchdogTimer = null;
  }

  const runtime = getDeploymentRuntimeSnapshot();
  if (!runtime.publicWebhookEligible || runtime.isPreviewEnvironment) {
    return;
  }

  // Verify immediately on boot (5s after listen so HTTP endpoint is accepting traffic)
  setTimeout(() => {
    ensureProductionWebhookHealthy().catch((err) => {
      console.error('[Webhook Watchdog] Startup check error:', err);
    });
  }, 5_000);

  // Re-check every 5 minutes in production
  webhookWatchdogTimer = setInterval(() => {
    ensureProductionWebhookHealthy().catch((err) => {
      console.error('[Webhook Watchdog] Periodic check error:', err);
    });
  }, 5 * 60 * 1000);
}

export function stopProductionWebhookWatchdog() {
  if (webhookWatchdogTimer) {
    clearInterval(webhookWatchdogTimer);
    webhookWatchdogTimer = null;
  }
}
