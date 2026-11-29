import type { PoolClient } from 'pg';
import { createPool, isTransientPgError } from '../db/index.ts';
import { writeAuditLog } from '../db/users.ts';
import {
  acknowledgeTelegramUpdates,
  deleteTelegramWebhook,
  fetchPendingTelegramUpdates,
  getLiveWebhookInfo,
  isBotTokenConfigured,
  isPrivateDevPreviewUrl,
  syncTelegramBotCommands,
} from './telegram.ts';
import {
  flushDeferredRankingRecomputations,
  processTelegramWebhookUpdate,
  type DeferredRankingTarget,
  type TelegramWebhookUpdate,
} from './ranking.ts';
import { getAllAuthorizedTelegramAdminIds } from './broadcast.ts';

// Cluster-wide PostgreSQL advisory lock key so only ONE server instance polls getUpdates at a time
const TELEGRAM_POLLER_ADVISORY_LOCK_KEY = 889123451;
const NORMAL_POLL_INTERVAL_MS = 3000;
const BACKLOG_CATCHUP_INTERVAL_MS = 500;
const INITIAL_CONFLICT_BACKOFF_MS = 30000;
const MAX_CONFLICT_BACKOFF_MS = 300000;
const INITIAL_NETWORK_BACKOFF_MS = 10000;
const MAX_NETWORK_BACKOFF_MS = 60000;

export interface PollUpdateOutcome {
  updateId: number;
  handled: boolean;
  failed?: boolean;
  reason: string;
  command?: string;
  replyMessageId?: number;
}

export interface PollCycleResult {
  ok: boolean;
  skipped?: boolean;
  skipReason?: string;
  conflictType?: 'webhook_active' | 'other_poller';
  transientNetworkError?: boolean;
  fetchedCount: number;
  handledCount: number;
  failedCount: number;
  acknowledgedOffset: number | null;
  results: PollUpdateOutcome[];
}

export interface TelegramPollerStatus {
  started: boolean;
  pausedForWebhook: boolean;
  isPollingNow: boolean;
  lastPollAt: string | null;
  lastAcknowledgedOffset: number | null;
  lastSkipReason: string | null;
  lastError: string | null;
  consecutiveConflictCount: number;
  consecutiveNetworkErrorCount: number;
  deadLetteredCount: number;
}

const MAX_CONSECUTIVE_UPDATE_FAILURES = 3;
const WEBHOOK_WATCHDOG_INTERVAL_MS = 30_000;

let pollerTimer: ReturnType<typeof setTimeout> | null = null;
let webhookWatchdogTimer: ReturnType<typeof setTimeout> | null = null;
let pollerStarted = false;
let isPollingNow = false;
let pollerPausedForWebhook = false;
let lastConfirmedOffset: number | undefined = undefined;
let consecutiveConflictCount = 0;
let consecutiveNetworkErrorCount = 0;
let nextAllowedPollAt = 0;
let lastPollAt: string | null = null;
let lastSkipReason: string | null = null;
let lastError: string | null = null;
let deadLetteredCount = 0;
const consecutiveUpdateFailures = new Map<number, number>();

export function getTelegramPollerStatus(): TelegramPollerStatus {
  return {
    started: pollerStarted,
    pausedForWebhook: pollerPausedForWebhook,
    isPollingNow,
    lastPollAt,
    lastAcknowledgedOffset: lastConfirmedOffset ?? null,
    lastSkipReason,
    lastError,
    consecutiveConflictCount,
    consecutiveNetworkErrorCount,
    deadLetteredCount,
  };
}

function clearScheduledPoll() {
  if (pollerTimer) {
    clearTimeout(pollerTimer);
    pollerTimer = null;
  }
}

function clearWebhookWatchdog() {
  if (webhookWatchdogTimer) {
    clearTimeout(webhookWatchdogTimer);
    webhookWatchdogTimer = null;
  }
}

function scheduleWebhookWatchdog() {
  clearWebhookWatchdog();
  if (!pollerStarted || !pollerPausedForWebhook) {
    return;
  }
  webhookWatchdogTimer = setTimeout(() => {
    webhookWatchdogTimer = null;
    resumePollerIfNoWebhook()
      .then((resumed) => {
        if (!resumed && pollerStarted && pollerPausedForWebhook) {
          scheduleWebhookWatchdog();
        }
      })
      .catch(() => {
        if (pollerStarted && pollerPausedForWebhook) {
          scheduleWebhookWatchdog();
        }
      });
  }, WEBHOOK_WATCHDOG_INTERVAL_MS);
}

function scheduleNextPoll(delayMs: number) {
  clearScheduledPoll();
  if (!pollerStarted || pollerPausedForWebhook) {
    return;
  }
  pollerTimer = setTimeout(() => {
    pollerTimer = null;
    runSingleConflictSafePollCycle()
      .then((res) => {
        if (pollerPausedForWebhook || !pollerStarted) return;
        if (res.conflictType === 'other_poller') {
          const backoffMs = Math.min(
            INITIAL_CONFLICT_BACKOFF_MS * Math.pow(2, Math.max(0, consecutiveConflictCount - 1)),
            MAX_CONFLICT_BACKOFF_MS
          );
          nextAllowedPollAt = Date.now() + backoffMs;
          scheduleNextPoll(backoffMs);
        } else if (res.transientNetworkError) {
          const backoffMs = Math.min(
            INITIAL_NETWORK_BACKOFF_MS * Math.pow(2, Math.max(0, consecutiveNetworkErrorCount - 1)),
            MAX_NETWORK_BACKOFF_MS
          );
          scheduleNextPoll(backoffMs);
        } else if (res.fetchedCount >= 50) {
          scheduleNextPoll(BACKLOG_CATCHUP_INTERVAL_MS);
        } else {
          scheduleNextPoll(NORMAL_POLL_INTERVAL_MS);
        }
      })
      .catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(`[Telegram Poller] Cycle error: ${msg}`);
        scheduleNextPoll(NORMAL_POLL_INTERVAL_MS * 2);
      });
  }, delayMs);
}

export function pausePollerForWebhook() {
  pollerPausedForWebhook = true;
  clearScheduledPoll();
  scheduleWebhookWatchdog();
  console.log('[Telegram Poller] Paused because webhook registration is active.');
}

export async function resumePollerIfNoWebhook(): Promise<boolean> {
  if (!isBotTokenConfigured() || !pollerStarted) {
    return false;
  }
  try {
    await clearBrokenPrivateDevPreviewWebhookIfNeeded();
    const wh = await getLiveWebhookInfo();
    if (wh && !wh.url) {
      if (pollerPausedForWebhook || !pollerTimer) {
        console.log(
          '[Telegram Poller] No active webhook detected; resuming conflict-safe polling automatically.'
        );
        startConflictSafeTelegramPoller();
      }
      return true;
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`[Telegram Poller] Webhook watchdog check failed: ${msg}`);
  }
  return false;
}

export function stopTelegramPoller() {
  pollerStarted = false;
  clearScheduledPoll();
  clearWebhookWatchdog();
  console.log('[Telegram Poller] Stopped cleanly.');
}

interface PollLockHandle {
  acquired: boolean;
  client: PoolClient | null;
  broken: boolean;
  onError?: (err: Error) => void;
}

async function acquireClusterPollLock(): Promise<PollLockHandle> {
  const pool = createPool();
  const handle: PollLockHandle = { acquired: false, client: null, broken: false };
  try {
    const client = await pool.connect();
    handle.client = client;
    handle.onError = (err: Error) => {
      handle.broken = true;
      if (isTransientPgError(err)) {
        console.warn(`[Telegram Poller] Lock connection interrupted: ${err.message}`);
      } else {
        console.error(`[Telegram Poller] Lock connection error: ${err.message}`);
      }
    };
    client.on('error', handle.onError);
    const lockRes = await client.query<{ locked: boolean }>(
      'SELECT pg_try_advisory_lock($1) AS locked',
      [TELEGRAM_POLLER_ADVISORY_LOCK_KEY]
    );
    const acquired = Boolean(lockRes.rows[0]?.locked);
    if (!acquired) {
      client.off('error', handle.onError);
      client.release(handle.broken);
      return { acquired: false, client: null, broken: false };
    }
    handle.acquired = true;
    return handle;
  } catch (err) {
    handle.broken = true;
    if (handle.client) {
      if (handle.onError) handle.client.off('error', handle.onError);
      handle.client.release(true);
    }
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`[Telegram Poller] Advisory lock check unavailable, skipping cycle: ${msg}`);
    return { acquired: false, client: null, broken: true };
  }
}

async function releaseClusterPollLock(lock: PollLockHandle | null) {
  if (!lock?.client) return;
  const { client, onError } = lock;
  let shouldDestroy = lock.broken;
  try {
    if (!shouldDestroy) {
      await client.query('SELECT pg_advisory_unlock($1)', [TELEGRAM_POLLER_ADVISORY_LOCK_KEY]);
    }
  } catch {
    shouldDestroy = true;
  } finally {
    if (onError) client.off('error', onError);
    client.release(shouldDestroy);
  }
}

export async function runSingleConflictSafePollCycle(options?: {
  bypassBackoff?: boolean;
}): Promise<PollCycleResult> {
  const empty = (
    overrides: Partial<PollCycleResult>
  ): PollCycleResult => ({
    ok: true,
    fetchedCount: 0,
    handledCount: 0,
    failedCount: 0,
    acknowledgedOffset: null,
    results: [],
    ...overrides,
  });

  if (pollerPausedForWebhook && !options?.bypassBackoff) {
    return empty({ skipped: true, skipReason: 'paused_for_webhook' });
  }

  if (!isBotTokenConfigured()) {
    return empty({ ok: false, skipped: true, skipReason: 'TELEGRAM_BOT_TOKEN is not configured on the server.' });
  }

  if (!options?.bypassBackoff && Date.now() < nextAllowedPollAt) {
    return empty({ skipped: true, skipReason: 'conflict_backoff_active' });
  }

  if (isPollingNow) {
    return empty({ skipped: true, skipReason: 'already_running' });
  }

  isPollingNow = true;
  let lockHandle: PollLockHandle | null = null;

  try {
    // Cluster-wide PostgreSQL advisory lock guarantees only ONE instance calls getUpdates at once
    const lock = await acquireClusterPollLock();
    if (!lock.acquired) {
      return empty({ skipped: true, skipReason: 'another_instance_holding_poll_lock' });
    }
    lockHandle = lock;

    lastPollAt = new Date().toISOString();
    const fetched = await fetchPendingTelegramUpdates(lastConfirmedOffset);
    if (!fetched.ok) {
      lastError = fetched.error || 'getUpdates failed';
      if (fetched.conflictType === 'webhook_active') {
        pollerPausedForWebhook = true;
        lastSkipReason = 'webhook_active';
        clearScheduledPoll();
        scheduleWebhookWatchdog();
        console.log(`[Telegram Poller] Stopped because webhook is active: ${fetched.error}`);
        return empty({
          ok: false,
          skipped: true,
          skipReason: fetched.error,
          conflictType: 'webhook_active',
        });
      }

      if (fetched.conflictType === 'other_poller') {
        consecutiveConflictCount += 1;
        lastSkipReason = 'other_poller_conflict';
        const backoffSec = Math.round(
          Math.min(
            INITIAL_CONFLICT_BACKOFF_MS * Math.pow(2, Math.max(0, consecutiveConflictCount - 1)),
            MAX_CONFLICT_BACKOFF_MS
          ) / 1000
        );
        console.warn(
          `[Telegram Poller] External getUpdates consumer detected (409 conflict #${consecutiveConflictCount}); backing off for ${backoffSec}s.`
        );
        return empty({
          ok: false,
          skipped: true,
          skipReason:
            'Another bot instance is currently polling Telegram getUpdates. Backing off automatically to avoid conflicts.',
          conflictType: 'other_poller',
        });
      }

      if (fetched.transientNetworkError) {
        consecutiveNetworkErrorCount += 1;
        lastSkipReason = 'transient_network_error';
        const backoffSec = Math.round(
          Math.min(
            INITIAL_NETWORK_BACKOFF_MS * Math.pow(2, Math.max(0, consecutiveNetworkErrorCount - 1)),
            MAX_NETWORK_BACKOFF_MS
          ) / 1000
        );
        console.warn(
          `[Telegram Poller] Transient network failure (#${consecutiveNetworkErrorCount}: ${fetched.error}); retrying in ${backoffSec}s.`
        );
        return empty({
          ok: false,
          skipped: true,
          skipReason: fetched.error,
          transientNetworkError: true,
        });
      }

      lastSkipReason = fetched.error || 'fetch_failed';
      console.error(`[Telegram Poller] Fetch failed: ${fetched.error}`);
      return empty({
        ok: false,
        skipped: true,
        skipReason: fetched.error,
      });
    }

    // Successful getUpdates call resets conflict and network backoff
    consecutiveConflictCount = 0;
    consecutiveNetworkErrorCount = 0;
    nextAllowedPollAt = 0;
    lastSkipReason = null;
    lastError = null;

    if (fetched.updates.length === 0) {
      return empty({ ok: true });
    }

    console.log(`[Telegram Poller] Received ${fetched.updates.length} pending update(s).`);

    const results: PollUpdateOutcome[] = [];
    const deferredRecomputes: DeferredRankingTarget[] = [];
    let handledCount = 0;
    let failedCount = 0;
    let contiguousSuccessMaxId = 0;

    for (const raw of fetched.updates) {
      const update = raw as unknown as TelegramWebhookUpdate;
      if (typeof update.update_id !== 'number') continue;

      try {
        const outcome = await processTelegramWebhookUpdate(update, {
          deferAggregateRecompute: true,
        });
        if (outcome.deferredRecompute) {
          deferredRecomputes.push(outcome.deferredRecompute);
        }
        const logLine = `[Telegram Poller] update_id=${update.update_id} status=${outcome.failed ? 'retry' : 'ok'} handled=${outcome.handled} reason=${outcome.reason}${outcome.replyMessageId ? ` reply_message_id=${outcome.replyMessageId}` : ''}`;
        if (outcome.failed) {
          console.error(logLine);
        } else {
          console.log(logLine);
        }

        results.push({
          updateId: update.update_id,
          handled: outcome.handled,
          failed: outcome.failed,
          reason: outcome.reason,
          command: outcome.command,
          replyMessageId: outcome.replyMessageId,
        });

        if (outcome.failed) {
          const attempts = (consecutiveUpdateFailures.get(update.update_id) ?? 0) + 1;
          consecutiveUpdateFailures.set(update.update_id, attempts);

          if (attempts >= MAX_CONSECUTIVE_UPDATE_FAILURES) {
            consecutiveUpdateFailures.delete(update.update_id);
            deadLetteredCount += 1;
            lastError = `Dead-lettered update_id=${update.update_id} after ${attempts} failures (${outcome.reason})`;
            console.warn(`[Telegram Poller] ${lastError}`);
            await writeAuditLog({
              action: 'telegram_update_dead_letter',
              targetType: 'telegram_update',
              targetId: String(update.update_id),
              status: 'error',
              details: { attempts, reason: outcome.reason, command: outcome.command },
            }).catch(() => {});
            contiguousSuccessMaxId = Math.max(contiguousSuccessMaxId, update.update_id);
            continue;
          }

          failedCount += 1;
          // Do NOT acknowledge this update or any subsequent update while retrying
          console.error(
            `[Telegram Poller] Halting offset acknowledgment before failed update_id=${update.update_id} (attempt ${attempts}/${MAX_CONSECUTIVE_UPDATE_FAILURES}).`
          );
          break;
        }

        consecutiveUpdateFailures.delete(update.update_id);
        if (outcome.handled) {
          handledCount += 1;
        }
        contiguousSuccessMaxId = Math.max(contiguousSuccessMaxId, update.update_id);
      } catch (err) {
        const attempts = (consecutiveUpdateFailures.get(update.update_id) ?? 0) + 1;
        consecutiveUpdateFailures.set(update.update_id, attempts);
        const errMsg = err instanceof Error ? err.message : String(err);

        if (attempts >= MAX_CONSECUTIVE_UPDATE_FAILURES) {
          consecutiveUpdateFailures.delete(update.update_id);
          deadLetteredCount += 1;
          lastError = `Dead-lettered update_id=${update.update_id} after ${attempts} exceptions: ${errMsg}`;
          console.warn(`[Telegram Poller] ${lastError}`);
          await writeAuditLog({
            action: 'telegram_update_dead_letter',
            targetType: 'telegram_update',
            targetId: String(update.update_id),
            status: 'error',
            details: { attempts, reason: 'processing_exception', error: errMsg },
          }).catch(() => {});
          results.push({
            updateId: update.update_id,
            handled: false,
            failed: true,
            reason: 'dead_lettered_exception',
          });
          contiguousSuccessMaxId = Math.max(contiguousSuccessMaxId, update.update_id);
          continue;
        }

        failedCount += 1;
        lastError = errMsg;
        console.error(
          `[Telegram Poller] Unhandled error processing update_id=${update.update_id} (attempt ${attempts}/${MAX_CONSECUTIVE_UPDATE_FAILURES}); halting acknowledgment:`,
          err
        );
        results.push({
          updateId: update.update_id,
          handled: false,
          failed: true,
          reason: 'processing_exception',
        });
        break;
      }
    }

    // Flush all deferred group aggregate, rank & XP recalculations ONCE per batch
    if (deferredRecomputes.length > 0) {
      try {
        await flushDeferredRankingRecomputations(deferredRecomputes);
      } catch (aggErr) {
        console.error('[Telegram Poller] Deferred ranking recompute error:', aggErr);
      }
    }

    let acknowledgedOffset: number | null = null;
    if (contiguousSuccessMaxId > 0) {
      const nextOffset = contiguousSuccessMaxId + 1;
      const ackOk = await acknowledgeTelegramUpdates(nextOffset);
      if (ackOk) {
        lastConfirmedOffset = nextOffset;
        acknowledgedOffset = nextOffset;
        console.log(`[Telegram Poller] Acknowledged updates up to offset=${nextOffset}.`);
      }
    }

    return {
      ok: failedCount === 0,
      fetchedCount: fetched.updates.length,
      handledCount,
      failedCount,
      acknowledgedOffset,
      results,
    };
  } finally {
    await releaseClusterPollLock(lockHandle);
    isPollingNow = false;
  }
}

async function clearBrokenPrivateDevPreviewWebhookIfNeeded(): Promise<void> {
  const wh = await getLiveWebhookInfo();
  if (!wh || !wh.url) {
    return;
  }

  const isDevPreviewUrl = isPrivateDevPreviewUrl(wh.url);
  const hasRedirectError = Boolean(
    wh.last_error_message && /302\s+Found/i.test(wh.last_error_message)
  );

  // ONLY clear a webhook if it points to a private ais-dev-* preview host AND Telegram
  // confirms it is failing with 302 Found. Never touch a healthy or custom production webhook.
  if (isDevPreviewUrl && hasRedirectError) {
    console.warn(
      `[Telegram Poller] Detected blocked private dev-preview webhook (${wh.url}) failing with "${wh.last_error_message}" (${wh.pending_update_count} pending update(s)). Clearing webhook with drop_pending_updates=false to preserve and process pending updates.`
    );
    const del = await deleteTelegramWebhook(false);
    await writeAuditLog({
      action: 'telegram_broken_dev_webhook_cleared',
      targetType: 'telegram_webhook',
      status: del.ok ? 'success' : 'error',
      details: {
        previousUrl: wh.url,
        lastErrorMessage: wh.last_error_message,
        pendingUpdateCount: wh.pending_update_count,
        dropPendingUpdates: false,
        error: del.ok ? undefined : del.error,
      },
    });
  }
}

export function startConflictSafeTelegramPoller() {
  if (!isBotTokenConfigured()) {
    console.log('[Telegram Poller] Skipped: TELEGRAM_BOT_TOKEN not set.');
    return;
  }

  pollerStarted = true;
  pollerPausedForWebhook = false;
  consecutiveConflictCount = 0;
  consecutiveNetworkErrorCount = 0;
  nextAllowedPollAt = 0;
  clearScheduledPoll();
  clearWebhookWatchdog();

  // Register role-scoped command menus with Telegram once at startup (non-blocking)
  getAllAuthorizedTelegramAdminIds()
    .then((adminIds) => syncTelegramBotCommands(adminIds))
    .catch((err) => {
      console.warn(
        '[Telegram Bot] setMyCommands skipped:',
        err instanceof Error ? err.message : String(err)
      );
    });

  // Sequentially check broken dev-preview webhook, run initial cycle, then chain next timeout
  // (never overlaps startup poll with interval timer)
  clearBrokenPrivateDevPreviewWebhookIfNeeded()
    .then(() => runSingleConflictSafePollCycle())
    .then((res) => {
      if (!pollerStarted || pollerPausedForWebhook) return;
      if (res.conflictType === 'other_poller') {
        nextAllowedPollAt = Date.now() + INITIAL_CONFLICT_BACKOFF_MS;
        scheduleNextPoll(INITIAL_CONFLICT_BACKOFF_MS);
      } else if (res.transientNetworkError) {
        scheduleNextPoll(INITIAL_NETWORK_BACKOFF_MS);
      } else if (res.fetchedCount >= 50) {
        scheduleNextPoll(BACKLOG_CATCHUP_INTERVAL_MS);
      } else {
        scheduleNextPoll(NORMAL_POLL_INTERVAL_MS);
      }
    })
    .catch((err) => {
      console.warn(
        '[Telegram Poller] Initial cycle warning:',
        err instanceof Error ? err.message : String(err)
      );
      scheduleNextPoll(INITIAL_NETWORK_BACKOFF_MS);
    });
}

export function restartTelegramPollerServices(): {
  restarted: boolean;
  previousOffset: number | null;
} {
  const previousOffset = lastConfirmedOffset ?? null;
  stopTelegramPoller();
  consecutiveUpdateFailures.clear();
  consecutiveConflictCount = 0;
  consecutiveNetworkErrorCount = 0;
  nextAllowedPollAt = 0;
  lastError = null;
  lastSkipReason = null;
  startConflictSafeTelegramPoller();
  return { restarted: true, previousOffset };
}
