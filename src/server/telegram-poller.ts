import type { PoolClient } from 'pg';
import { createPool, isTransientPgError, withDbRetry } from '../db/index.ts';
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
import { getActiveBotContext } from './bot-context.ts';

// Cluster-wide PostgreSQL advisory lock key so only ONE server instance polls getUpdates at a time
const TELEGRAM_POLLER_ADVISORY_LOCK_KEY = 889123451;
const NORMAL_POLL_INTERVAL_MS = 1000;
const BACKLOG_CATCHUP_INTERVAL_MS = 100;
const INITIAL_CONFLICT_BACKOFF_MS = 30000;
const MAX_CONFLICT_BACKOFF_MS = 300000;
const INITIAL_NETWORK_BACKOFF_MS = 10000;
const MAX_NETWORK_BACKOFF_MS = 60000;
const MAX_CONCURRENT_CHAT_WORKERS = 8;
const STALE_BACKLOG_MIN_BATCH = 20;
const STALE_GROUP_MESSAGE_AGE_SEC = 180;
const STALE_GROUP_COMMAND_AGE_SEC = 600;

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
  skippedStaleBacklogCount: number;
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
let skippedStaleBacklogCount = 0;
const consecutiveUpdateFailures = new Map<number, number>();
const completedPollUpdateIds = new Set<number>();

function markPollUpdateCompleted(updateId: number) {
  completedPollUpdateIds.add(updateId);
  if (completedPollUpdateIds.size > 3000) {
    const excess = completedPollUpdateIds.size - 2000;
    let removed = 0;
    for (const id of completedPollUpdateIds) {
      completedPollUpdateIds.delete(id);
      removed += 1;
      if (removed >= excess) break;
    }
  }
}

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
    skippedStaleBacklogCount,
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
    client.setMaxListeners(30);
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

    // Ensure PostgreSQL auto-closes this lock session if a Cloud Run container freezes/stalls
    await client.query("SET idle_session_timeout = '90s'").catch(() => {});

    let lockRes = await client.query<{ locked: boolean }>(
      'SELECT pg_try_advisory_lock($1) AS locked',
      [TELEGRAM_POLLER_ADVISORY_LOCK_KEY]
    );
    let acquired = Boolean(lockRes.rows[0]?.locked);

    // If another session holds the lock, check if it is a stale/zombie idle session (>90s idle)
    // from a previously frozen or terminated container and evict it safely.
    if (!acquired) {
      try {
        const staleHolders = await client.query<{ pid: number; idle_sec: number }>(
          `SELECT l.pid, EXTRACT(EPOCH FROM (now() - a.state_change))::int AS idle_sec
           FROM pg_locks l
           JOIN pg_stat_activity a ON a.pid = l.pid
           WHERE l.locktype = 'advisory'
             AND l.classid = 0
             AND l.objid = $1
             AND l.granted = true
             AND a.pid <> pg_backend_pid()
             AND a.usename = current_user
             AND a.state = 'idle'
             AND a.state_change < now() - interval '90 seconds'`,
          [TELEGRAM_POLLER_ADVISORY_LOCK_KEY]
        );
        if (staleHolders.rows.length > 0) {
          for (const holder of staleHolders.rows) {
            console.warn(
              `[Telegram Poller] Evicting stale zombie lock holder pid=${holder.pid} (idle ${holder.idle_sec}s).`
            );
            await client.query('SELECT pg_terminate_backend($1)', [holder.pid]).catch(() => {});
          }
          await new Promise((resolve) => setTimeout(resolve, 120));
          lockRes = await client.query<{ locked: boolean }>(
            'SELECT pg_try_advisory_lock($1) AS locked',
            [TELEGRAM_POLLER_ADVISORY_LOCK_KEY]
          );
          acquired = Boolean(lockRes.rows[0]?.locked);
        }
      } catch (staleErr) {
        console.warn(
          `[Telegram Poller] Stale lock inspection skipped: ${staleErr instanceof Error ? staleErr.message : String(staleErr)}`
        );
      }
    }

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
      await client.query('RESET idle_session_timeout').catch(() => {});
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
      lastSkipReason = 'another_instance_holding_poll_lock';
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

    const isBacklogDrainBatch = fetched.updates.length >= STALE_BACKLOG_MIN_BATCH;
    const nowEpochSec = Math.floor(Date.now() / 1000);
    const validUpdates: TelegramWebhookUpdate[] = [];
    for (const raw of fetched.updates) {
      const u = raw as unknown as TelegramWebhookUpdate;
      if (typeof u?.update_id === 'number') {
        validUpdates.push(u);
      }
    }

    // Track per-update final status by update_id so we advance Telegram's offset
    // strictly up to the highest contiguous non-retryable update_id.
    interface ProcessedSlot {
      updateId: number;
      retryNeeded: boolean;
      outcome: PollUpdateOutcome;
    }
    const slotByUpdateId = new Map<number, ProcessedSlot>();
    const deferredRecomputes: DeferredRankingTarget[] = [];
    const updatesToRun: TelegramWebhookUpdate[] = [];
    let batchSkippedStale = 0;

    for (const update of validUpdates) {
      if (completedPollUpdateIds.has(update.update_id)) {
        slotByUpdateId.set(update.update_id, {
          updateId: update.update_id,
          retryNeeded: false,
          outcome: {
            updateId: update.update_id,
            handled: false,
            reason: 'already_processed_in_prior_cycle',
          },
        });
        continue;
      }

      // NEVER skip private messages, callbacks, poll_answer, membership changes, or recent group messages/commands.
      const isCallback = Boolean(update.callback_query || (update as { poll_answer?: unknown }).poll_answer);
      const isMembership = Boolean(update.my_chat_member || update.chat_member);
      const msg = update.message;
      const isPrivateMsg = Boolean(msg && msg.chat?.type === 'private');
      const isGroupMsg = Boolean(
        msg && (msg.chat?.type === 'group' || msg.chat?.type === 'supergroup')
      );
      const cmdText = (msg?.text ?? msg?.caption ?? '').trim();
      const isCommand = cmdText.startsWith('/');
      const isGroupService = Boolean(msg?.new_chat_members?.length || msg?.left_chat_member);
      const msgAgeSec =
        typeof msg?.date === 'number' && msg.date > 0 ? nowEpochSec - msg.date : 0;

      const isStaleGroupChatter =
        isBacklogDrainBatch &&
        !isCallback &&
        !isMembership &&
        !isPrivateMsg &&
        !isCommand &&
        !isGroupService &&
        isGroupMsg &&
        msgAgeSec > STALE_GROUP_MESSAGE_AGE_SEC;

      const isStaleGroupCommand =
        isBacklogDrainBatch &&
        !isCallback &&
        !isMembership &&
        !isPrivateMsg &&
        isCommand &&
        isGroupMsg &&
        msgAgeSec > STALE_GROUP_COMMAND_AGE_SEC;

      if (isStaleGroupChatter || isStaleGroupCommand) {
        batchSkippedStale += 1;
        skippedStaleBacklogCount += 1;
        markPollUpdateCompleted(update.update_id);
        slotByUpdateId.set(update.update_id, {
          updateId: update.update_id,
          retryNeeded: false,
          outcome: {
            updateId: update.update_id,
            handled: false,
            reason: isStaleGroupCommand
              ? 'stale_backlog_command_fast_skipped'
              : 'stale_backlog_chatter_fast_skipped',
          },
        });
        continue;
      }

      updatesToRun.push(update);
    }

    if (batchSkippedStale > 0) {
      console.log(
        `[Telegram Poller] Fast-skipped ${batchSkippedStale} stale group backlog update(s) so live commands reply immediately.`
      );
    }

    // Prioritize commands (/start, etc.), callback queries, poll answers, and private messages FIRST
    // so interactive replies never wait behind plain group chatter in the same batch.
    const isPriorityUpdate = (u: TelegramWebhookUpdate): boolean => {
      if (u.callback_query || u.inline_query || u.chosen_inline_result || u.poll_answer) return true;
      if (u.message?.chat?.type === 'private') return true;
      const text = (u.message?.text ?? u.message?.caption ?? '').trim();
      return text.startsWith('/');
    };

    const priorityUpdates: TelegramWebhookUpdate[] = [];
    const standardUpdates: TelegramWebhookUpdate[] = [];
    for (const u of updatesToRun) {
      if (isPriorityUpdate(u)) {
        priorityUpdates.push(u);
      } else {
        standardUpdates.push(u);
      }
    }

    // Group updates by chat key so messages in the SAME chat stay strictly in order,
    // while up to MAX_CONCURRENT_CHAT_WORKERS distinct chats execute in parallel.
    const buildChatQueues = (items: TelegramWebhookUpdate[]): TelegramWebhookUpdate[][] => {
      const queues = new Map<string, TelegramWebhookUpdate[]>();
      for (const update of items) {
        const chatKey =
          update.callback_query?.message?.chat?.id !== undefined
            ? `chat:${update.callback_query.message.chat.id}`
            : update.message?.chat?.id !== undefined
            ? `chat:${update.message.chat.id}`
            : update.my_chat_member?.chat?.id !== undefined
            ? `chat:${update.my_chat_member.chat.id}`
            : update.chat_member?.chat?.id !== undefined
            ? `chat:${update.chat_member.chat.id}`
            : `global:${update.update_id}`;
        const list = queues.get(chatKey);
        if (list) {
          list.push(update);
        } else {
          queues.set(chatKey, [update]);
        }
      }
      return Array.from(queues.values());
    };

    const priorityQueues = buildChatQueues(priorityUpdates);
    const standardQueues = buildChatQueues(standardUpdates);

    const processSingleUpdate = async (update: TelegramWebhookUpdate): Promise<void> => {
      try {
        const outcome = await processTelegramWebhookUpdate(update, {
          deferAggregateRecompute: true,
        });
        if (outcome.deferredRecompute) {
          deferredRecomputes.push(outcome.deferredRecompute);
        }
        const isPermanentSendReason = Boolean(
          outcome.failed &&
            !outcome.handled &&
            outcome.reason &&
            /(send_failed|reply_failed|chat_inaccessible|not enough rights|have no rights|chat_write_forbidden|chat_send_|topic_closed|message to be replied not found|message_to_reply_not_found|user_is_blocked|bot was blocked|bot was kicked|group chat was deactivated|need administrator rights|forbidden|restricted|\b400\b|\b403\b|\b404\b)/i.test(
              outcome.reason
            ) &&
            !/(429|5\d\d|network|timeout)/i.test(outcome.reason)
        );
        const logLine = `[Telegram Poller] update_id=${update.update_id} status=${
          isPermanentSendReason ? 'skipped_send' : outcome.failed ? 'retry' : 'ok'
        } handled=${outcome.handled} reason=${outcome.reason}${outcome.command ? ` command=/${outcome.command}` : ''}${outcome.replyMessageId ? ` reply_message_id=${outcome.replyMessageId}` : ''}`;
        if (outcome.failed && !isPermanentSendReason) {
          console.error(logLine);
        } else {
          console.log(logLine);
        }

        if (outcome.failed && !outcome.handled) {
          if (isPermanentSendReason) {
            consecutiveUpdateFailures.delete(update.update_id);
            markPollUpdateCompleted(update.update_id);
            slotByUpdateId.set(update.update_id, {
              updateId: update.update_id,
              retryNeeded: false,
              outcome: {
                updateId: update.update_id,
                handled: outcome.handled,
                failed: false,
                reason: outcome.reason,
                command: outcome.command,
                replyMessageId: outcome.replyMessageId,
              },
            });
            return;
          }

          const attempts = (consecutiveUpdateFailures.get(update.update_id) ?? 0) + 1;
          consecutiveUpdateFailures.set(update.update_id, attempts);

          if (attempts >= MAX_CONSECUTIVE_UPDATE_FAILURES) {
            consecutiveUpdateFailures.delete(update.update_id);
            markPollUpdateCompleted(update.update_id);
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
            slotByUpdateId.set(update.update_id, {
              updateId: update.update_id,
              retryNeeded: false,
              outcome: {
                updateId: update.update_id,
                handled: outcome.handled,
                failed: true,
                reason: outcome.reason,
                command: outcome.command,
                replyMessageId: outcome.replyMessageId,
              },
            });
            return;
          }

          console.error(
            `[Telegram Poller] Retryable failure for update_id=${update.update_id} (attempt ${attempts}/${MAX_CONSECUTIVE_UPDATE_FAILURES}).`
          );
          slotByUpdateId.set(update.update_id, {
            updateId: update.update_id,
            retryNeeded: true,
            outcome: {
              updateId: update.update_id,
              handled: outcome.handled,
              failed: true,
              reason: outcome.reason,
              command: outcome.command,
              replyMessageId: outcome.replyMessageId,
            },
          });
          return;
        }

        consecutiveUpdateFailures.delete(update.update_id);
        markPollUpdateCompleted(update.update_id);
        slotByUpdateId.set(update.update_id, {
          updateId: update.update_id,
          retryNeeded: false,
          outcome: {
            updateId: update.update_id,
            handled: outcome.handled,
            failed: false,
            reason: outcome.reason,
            command: outcome.command,
            replyMessageId: outcome.replyMessageId,
          },
        });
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
          slotByUpdateId.set(update.update_id, {
            updateId: update.update_id,
            retryNeeded: false,
            outcome: {
              updateId: update.update_id,
              handled: false,
              failed: true,
              reason: 'dead_lettered_exception',
            },
          });
          return;
        }

        lastError = errMsg;
        console.error(
          `[Telegram Poller] Unhandled error processing update_id=${update.update_id} (attempt ${attempts}/${MAX_CONSECUTIVE_UPDATE_FAILURES}):`,
          err
        );
        await writeAuditLog({
          action: 'telegram_poller_update_exception',
          targetType: 'telegram_update',
          targetId: String(update.update_id),
          status: 'error',
          details: { attempts, error: errMsg },
        }).catch(() => {});
        slotByUpdateId.set(update.update_id, {
          updateId: update.update_id,
          retryNeeded: true,
          outcome: {
            updateId: update.update_id,
            handled: false,
            failed: true,
            reason: 'processing_exception',
          },
        });
      }
    };

    const runChatQueues = async (queues: TelegramWebhookUpdate[][]) => {
      if (queues.length === 0) return;
      let cursor = 0;
      const workerCount = Math.min(MAX_CONCURRENT_CHAT_WORKERS, queues.length);
      await Promise.all(
        Array.from({ length: workerCount }, async () => {
          while (true) {
            const idx = cursor;
            if (idx >= queues.length) break;
            cursor += 1;
            const chatQueue = queues[idx];
            for (const update of chatQueue) {
              await processSingleUpdate(update);
            }
          }
        })
      );
    };

    await runChatQueues(priorityQueues);
    await runChatQueues(standardQueues);

    const results: PollUpdateOutcome[] = [];
    let handledCount = 0;
    let failedCount = 0;
    let contiguousSuccessMaxId = 0;
    let haltedOffset = false;

    for (const update of validUpdates) {
      const slot = slotByUpdateId.get(update.update_id);
      if (!slot) continue;
      results.push(slot.outcome);
      if (slot.retryNeeded) {
        failedCount += 1;
        haltedOffset = true;
      } else {
        if (slot.outcome.handled) {
          handledCount += 1;
        }
        if (!haltedOffset) {
          contiguousSuccessMaxId = Math.max(contiguousSuccessMaxId, update.update_id);
        }
      }
    }

    // Flush all deferred group aggregate, rank & XP recalculations ONCE per batch
    if (deferredRecomputes.length > 0) {
      try {
        await withDbRetry(() => flushDeferredRankingRecomputations(deferredRecomputes), 3);
      } catch (aggErr) {
        if (isTransientPgError(aggErr)) {
          console.warn(
            '[Telegram Poller] Deferred ranking recompute skipped due to transient DB disconnect:',
            aggErr instanceof Error ? aggErr.message : aggErr
          );
        } else {
          console.error('[Telegram Poller] Deferred ranking recompute error:', aggErr);
        }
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
  if (getActiveBotContext()?.dryRunCapture) {
    return { restarted: true, previousOffset };
  }
  stopTelegramPoller();
  consecutiveUpdateFailures.clear();
  completedPollUpdateIds.clear();
  consecutiveConflictCount = 0;
  consecutiveNetworkErrorCount = 0;
  nextAllowedPollAt = 0;
  lastError = null;
  lastSkipReason = null;
  startConflictSafeTelegramPoller();
  return { restarted: true, previousOffset };
}
