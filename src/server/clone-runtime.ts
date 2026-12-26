import crypto from 'crypto';
import type { PoolClient } from 'pg';
import { and, desc, eq, or, sql } from 'drizzle-orm';
import { createPool, db, isTransientPgError } from '../db/index.ts';
import {
  botChannels,
  botGroups,
  botLogs,
  botOwners,
  botSettings,
  botUsers,
  connectedBots,
  groups,
} from '../db/schema.ts';
import { writeAuditLog } from '../db/users.ts';
import {
  DEFAULT_CLONE_MODULES,
  normalizeCloneModules,
  runWithBotContext,
  type BotExecutionContext,
  type CloneEnabledModules,
} from './bot-context.ts';
import {
  BOT_COMMAND_REGISTRY,
  PLATFORM_VERSION,
  getTelegramMenuCommandsForScope,
} from './bot-registry.ts';
import {
  decryptBotToken,
  encryptBotToken,
  getOrCreateBotSettings,
  verifyTelegramBotToken,
  type BotActor,
} from './multi-bot.ts';
import { processTelegramWebhookUpdate, type TelegramWebhookUpdate } from './ranking.ts';
import { applySmallCapsToTelegramPayload } from './bot-reply-formatter.ts';
import { isPrivateDevPreviewUrl, isPublicHttpsUrl } from './telegram.ts';

const TELEGRAM_API_BASE = 'https://api.telegram.org';
const CLONE_POLL_INTERVAL_MS = 3500;
const CLONE_BACKLOG_INTERVAL_MS = 600;
const CLONE_CONFLICT_INITIAL_BACKOFF_MS = 30_000;
const CLONE_CONFLICT_MAX_BACKOFF_MS = 300_000;
const CLONE_NETWORK_BACKOFF_MS = 12_000;
const CLONE_LOCK_BASE = 889200000;

interface ClonePollerState {
  botId: number;
  running: boolean;
  isPollingNow: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  lastOffset: number | undefined;
  conflictCount: number;
  networkErrorCount: number;
  nextAllowedPollAt: number;
  lastPollAt: string | null;
  lastError: string | null;
}

const activeClonePollers = new Map<number, ClonePollerState>();

interface CloneTelegramApiResp<T> {
  ok: boolean;
  result?: T;
  error_code?: number;
  description?: string;
  parameters?: { retry_after?: number };
}

function redactPossibleTokens(text: string): string {
  return text.replace(/\b\d{6,16}:[A-Za-z0-9_-]{20,80}\b/g, '[REDACTED_BOT_TOKEN]');
}

async function callCloneTelegramApi<T>(
  rawToken: string,
  method: string,
  payload?: Record<string, unknown>,
  timeoutMs = 12_000
): Promise<CloneTelegramApiResp<T> & { networkError?: boolean }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const styledPayload = payload ? applySmallCapsToTelegramPayload(method, payload) : undefined;
  try {
    const resp = await fetch(`${TELEGRAM_API_BASE}/bot${rawToken.trim()}/${method}`, {
      method: styledPayload ? 'POST' : 'GET',
      headers: styledPayload ? { 'Content-Type': 'application/json' } : undefined,
      body: styledPayload ? JSON.stringify(styledPayload) : undefined,
      signal: controller.signal,
    });
    const data = (await resp.json()) as CloneTelegramApiResp<T>;
    return data;
  } catch (err) {
    const msg = err instanceof Error ? redactPossibleTokens(err.message) : 'Network error';
    return { ok: false, description: msg, networkError: true };
  } finally {
    clearTimeout(timer);
  }
}

export async function writeBotLog(params: {
  botId: number;
  level: 'info' | 'warn' | 'error';
  event: string;
  message: string;
  details?: Record<string, unknown>;
}) {
  try {
    await db.insert(botLogs).values({
      botId: params.botId,
      level: params.level,
      event: params.event.slice(0, 80),
      message: redactPossibleTokens(params.message).slice(0, 1000),
      details: params.details ?? null,
    });
  } catch {
    // Never crash runtime on log insert failure
  }
}

export async function upsertCloneUserInteraction(params: {
  botId: number;
  from?: { id: number; username?: string; first_name?: string; last_name?: string; is_bot?: boolean };
  isPrivateChat: boolean;
}) {
  if (!params.from || params.from.is_bot) return;
  try {
    const tgId = String(params.from.id);
    const now = new Date();
    await db
      .insert(botUsers)
      .values({
        botId: params.botId,
        telegramUserId: tgId,
        username: params.from.username ?? null,
        firstName: params.from.first_name ?? null,
        lastName: params.from.last_name ?? null,
        isPrivateChatStarted: params.isPrivateChat,
        commandCount: 1,
        lastInteractionAt: now,
      })
      .onConflictDoUpdate({
        target: [botUsers.botId, botUsers.telegramUserId],
        set: {
          username: params.from.username ?? null,
          firstName: params.from.first_name ?? null,
          lastName: params.from.last_name ?? null,
          ...(params.isPrivateChat ? { isPrivateChatStarted: true } : {}),
          commandCount: sql`${botUsers.commandCount} + 1`,
          lastInteractionAt: now,
        },
      });
  } catch {
    // Non-blocking clone user tracking
  }
}

export async function linkCloneGroupMembership(params: {
  botId: number;
  groupId: number;
  botStatus?: string;
  canPinMessages?: boolean;
  canDeleteMessages?: boolean;
}) {
  try {
    const now = new Date();
    await db
      .insert(botGroups)
      .values({
        botId: params.botId,
        groupId: params.groupId,
        botStatus: params.botStatus || 'member',
        canPinMessages: Boolean(params.canPinMessages),
        canDeleteMessages: Boolean(params.canDeleteMessages),
        isAuthorized: true,
        lastSyncedAt: now,
      })
      .onConflictDoUpdate({
        target: [botGroups.botId, botGroups.groupId],
        set: {
          ...(params.botStatus ? { botStatus: params.botStatus } : {}),
          ...(params.canPinMessages !== undefined ? { canPinMessages: params.canPinMessages } : {}),
          ...(params.canDeleteMessages !== undefined
            ? { canDeleteMessages: params.canDeleteMessages }
            : {}),
          isAuthorized: true,
          lastSyncedAt: now,
        },
      });
  } catch {
    // Non-blocking group link
  }
}

export function getTrustedCloneWebhookUrl(botId: number): string | null {
  const candidates = [
    process.env.PUBLIC_WEB_URL?.trim(),
    process.env.APP_URL?.trim(),
  ];
  for (const raw of candidates) {
    if (!raw || raw === 'MY_APP_URL') continue;
    if (!isPublicHttpsUrl(raw)) continue;
    if (isPrivateDevPreviewUrl(raw)) continue;
    const normalized = raw.replace(/\/+$/, '');
    return `${normalized}/api/telegram/clone-webhook/${botId}`;
  }
  return null;
}

function hashSecret(secret: string): string {
  return crypto.createHash('sha256').update(secret).digest('hex');
}

export function verifyCloneWebhookSecretHeader(
  providedHeader: string | undefined,
  storedHash: string | null
): boolean {
  if (!providedHeader || !storedHash) return false;
  const computed = Buffer.from(hashSecret(providedHeader), 'hex');
  const expected = Buffer.from(storedHash, 'hex');
  if (computed.length !== expected.length) return false;
  return crypto.timingSafeEqual(computed, expected);
}

async function ensureActorOwnsClone(botId: number, actor: BotActor): Promise<boolean> {
  if (actor.isAdmin) return true;
  const conds = [];
  if (actor.uid) conds.push(eq(connectedBots.ownerUid, actor.uid));
  if (actor.telegramUserId) conds.push(eq(connectedBots.ownerTelegramId, actor.telegramUserId));
  if (conds.length === 0) return false;

  const [direct] = await db
    .select({ id: connectedBots.id })
    .from(connectedBots)
    .where(and(eq(connectedBots.id, botId), or(...conds)))
    .limit(1);
  if (direct) return true;

  const ownerConds = [];
  if (actor.uid) ownerConds.push(eq(botOwners.userUid, actor.uid));
  if (actor.telegramUserId) ownerConds.push(eq(botOwners.telegramUserId, actor.telegramUserId));
  if (ownerConds.length === 0) return false;

  const [mapped] = await db
    .select({ id: botOwners.id })
    .from(botOwners)
    .where(and(eq(botOwners.botId, botId), or(...ownerConds)))
    .limit(1);
  return Boolean(mapped);
}

export async function buildCloneExecutionContext(
  botId: number,
  options?: { dryRunCapture?: { messages: Array<{ chatId: number | string; text: string }> } }
): Promise<{ ok: true; ctx: BotExecutionContext; row: typeof connectedBots.$inferSelect } | { ok: false; error: string }> {
  const [row] = await db
    .select()
    .from(connectedBots)
    .where(eq(connectedBots.id, botId))
    .limit(1);
  if (!row) {
    return { ok: false, error: 'Clone bot not found.' };
  }

  let rawToken: string;
  try {
    rawToken = decryptBotToken(row.encryptedToken);
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to decrypt clone bot token.',
    };
  }

  const settings = await getOrCreateBotSettings(row.id);
  const enabledModules: CloneEnabledModules = normalizeCloneModules(settings.enabledModules);
  const cloneAdminTelegramIds = Array.isArray(settings.cloneAdminTelegramIds)
    ? settings.cloneAdminTelegramIds.map((v) => String(v).trim()).filter(Boolean)
    : [];

  return {
    ok: true,
    row,
    ctx: {
      isClone: true,
      botId: row.id,
      telegramBotId: row.telegramBotId,
      username: row.username,
      firstName: row.firstName,
      displayName: row.displayName,
      rawToken,
      ownerUid: row.ownerUid,
      ownerTelegramId: row.ownerTelegramId,
      cloneAdminTelegramIds,
      welcomeMessage: settings.welcomeMessage,
      broadcastFooter: settings.broadcastFooter,
      allowGroupBroadcast: settings.allowGroupBroadcast,
      allowChannelBroadcast: settings.allowChannelBroadcast,
      maintenanceEnabled: settings.maintenanceEnabled,
      maintenanceMessage: settings.maintenanceMessage,
      enabledModules,
      dryRunCapture: options?.dryRunCapture,
    },
  };
}

export async function syncCloneCommandMenusRaw(
  rawToken: string,
  enabledModules: CloneEnabledModules = DEFAULT_CLONE_MODULES
): Promise<{
  ok: boolean;
  defaultCount: number;
  groupCount: number;
  adminCount: number;
  error?: string;
}> {
  const filterByModules = (cmds: Array<{ command: string; description: string }>) =>
    cmds.filter((c) => {
      if (!enabledModules.ranking && ['rank', 'myrank', 'top', 'top10', 'top20', 'top50', 'top100', 'leaderboard', 'dailytop', 'weeklytop', 'monthlytop'].includes(c.command)) {
        return false;
      }
      return true;
    });

  const userCmds = filterByModules(getTelegramMenuCommandsForScope('user'));
  const groupCmds = filterByModules(getTelegramMenuCommandsForScope('group'));
  const groupAdminCmds = filterByModules(getTelegramMenuCommandsForScope('group_admin'));

  const [r1, r2, r3] = await Promise.all([
    callCloneTelegramApi<boolean>(rawToken, 'setMyCommands', {
      commands: userCmds,
      scope: { type: 'default' },
    }),
    callCloneTelegramApi<boolean>(rawToken, 'setMyCommands', {
      commands: groupCmds,
      scope: { type: 'all_group_chats' },
    }),
    callCloneTelegramApi<boolean>(rawToken, 'setMyCommands', {
      commands: groupAdminCmds,
      scope: { type: 'all_chat_administrators' },
    }),
  ]);

  if (!r1.ok || !r2.ok || !r3.ok) {
    const firstErr = r1.description || r2.description || r3.description || 'setMyCommands failed.';
    return {
      ok: false,
      defaultCount: 0,
      groupCount: 0,
      adminCount: 0,
      error: firstErr,
    };
  }

  return {
    ok: true,
    defaultCount: userCmds.length,
    groupCount: groupCmds.length,
    adminCount: groupAdminCmds.length,
  };
}

// ============================================================
// Process a Real Telegram Update Inside an Isolated Clone Context
// ============================================================

export async function processCloneTelegramUpdate(
  botId: number,
  update: TelegramWebhookUpdate
): Promise<{
  handled: boolean;
  failed?: boolean;
  reason: string;
  command?: string;
  replyMessageId?: number;
}> {
  const built = await buildCloneExecutionContext(botId);
  if (!built.ok) {
    await writeBotLog({
      botId,
      level: 'error',
      event: 'context_load_failed',
      message: built.error,
    });
    return { handled: false, failed: true, reason: built.error };
  }

  const { ctx } = built;

  // Record isolated per-clone user interaction before command execution
  const msg = update.message;
  if (msg?.from) {
    await upsertCloneUserInteraction({
      botId,
      from: msg.from,
      isPrivateChat: msg.chat.type === 'private',
    });
  }

  const outcome = await runWithBotContext(ctx, async () => {
    return processTelegramWebhookUpdate(update, { deferAggregateRecompute: false });
  });

  const now = new Date();
  const isStartSuccess = outcome.command === 'start' && outcome.handled && !outcome.failed;

  await db
    .update(connectedBots)
    .set({
      lastUpdateId: update.update_id,
      totalUpdatesProcessed: sql`${connectedBots.totalUpdatesProcessed} + 1`,
      ...(outcome.command
        ? { totalCommandsProcessed: sql`${connectedBots.totalCommandsProcessed} + 1` }
        : {}),
      ...(isStartSuccess ? { startVerifiedAt: now } : {}),
      ...(outcome.failed ? { lastError: outcome.reason } : { lastError: null }),
      updatedAt: now,
    })
    .where(eq(connectedBots.id, botId));

  if (outcome.failed) {
    await writeBotLog({
      botId,
      level: 'error',
      event: 'update_failed',
      message: `Update ${update.update_id} failed: ${outcome.reason}`,
      details: { updateId: update.update_id, command: outcome.command ?? null },
    });
  } else if (outcome.command) {
    await writeBotLog({
      botId,
      level: 'info',
      event: 'command_handled',
      message: `Handled /${outcome.command} (update ${update.update_id})`,
      details: {
        updateId: update.update_id,
        command: outcome.command,
        replyMessageId: outcome.replyMessageId ?? null,
      },
    });
  }

  return outcome;
}

// ============================================================
// Conflict-Safe Per-Clone Polling Worker
// ============================================================

async function acquireCloneAdvisoryLock(botId: number): Promise<PoolClient | null> {
  const pool = createPool();
  let client: PoolClient | null = null;
  try {
    client = await pool.connect();
    client.setMaxListeners(30);
    const res = await client.query<{ locked: boolean }>(
      'SELECT pg_try_advisory_lock($1) AS locked',
      [CLONE_LOCK_BASE + botId]
    );
    if (res.rows[0]?.locked) {
      return client;
    }
    client.release();
    return null;
  } catch (err) {
    if (client) {
      try {
        client.release(isTransientPgError(err) ? true : undefined);
      } catch {
        // ignore release error
      }
    }
    return null;
  }
}

async function releaseCloneAdvisoryLock(botId: number, client: PoolClient | null) {
  if (!client) return;
  try {
    await client.query('SELECT pg_advisory_unlock($1)', [CLONE_LOCK_BASE + botId]);
  } catch {
    // ignore unlock error
  } finally {
    try {
      client.release();
    } catch {
      // ignore release error
    }
  }
}

async function runSingleClonePollCycle(state: ClonePollerState): Promise<{
  ok: boolean;
  fetchedCount: number;
  conflict?: boolean;
  error?: string;
}> {
  if (!state.running || state.isPollingNow) {
    return { ok: true, fetchedCount: 0 };
  }
  if (Date.now() < state.nextAllowedPollAt) {
    return { ok: true, fetchedCount: 0 };
  }

  state.isPollingNow = true;
  let lockClient: PoolClient | null = null;

  try {
    const [botRow] = await db
      .select()
      .from(connectedBots)
      .where(eq(connectedBots.id, state.botId))
      .limit(1);

    if (!botRow || !botRow.isActive || botRow.runtimeMode !== 'polling') {
      stopLocalClonePoller(state.botId);
      return { ok: true, fetchedCount: 0 };
    }

    lockClient = await acquireCloneAdvisoryLock(state.botId);
    if (!lockClient) {
      return { ok: true, fetchedCount: 0 };
    }

    let rawToken: string;
    try {
      rawToken = decryptBotToken(botRow.encryptedToken);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to decrypt clone token.';
      state.lastError = msg;
      await db
        .update(connectedBots)
        .set({ runtimeStatus: 'error', healthStatus: 'error', lastError: msg, updatedAt: new Date() })
        .where(eq(connectedBots.id, state.botId));
      stopLocalClonePoller(state.botId);
      return { ok: false, fetchedCount: 0, error: msg };
    }

    const offset =
      state.lastOffset !== undefined
        ? state.lastOffset
        : botRow.lastUpdateId !== null
        ? Number(botRow.lastUpdateId) + 1
        : undefined;

    const res = await callCloneTelegramApi<TelegramWebhookUpdate[]>(
      rawToken,
      'getUpdates',
      {
        ...(offset !== undefined ? { offset } : {}),
        limit: 25,
        timeout: 0,
        allowed_updates: ['message', 'callback_query', 'my_chat_member', 'chat_member'],
      },
      12_000
    );

    const now = new Date();
    state.lastPollAt = now.toISOString();

    if (!res.ok) {
      const errMsg = res.description || 'getUpdates failed.';
      state.lastError = errMsg;

      if (res.error_code === 409) {
        state.conflictCount += 1;
        const backoff = Math.min(
          CLONE_CONFLICT_MAX_BACKOFF_MS,
          CLONE_CONFLICT_INITIAL_BACKOFF_MS * Math.pow(2, state.conflictCount - 1)
        );
        state.nextAllowedPollAt = Date.now() + backoff;

        await db
          .update(connectedBots)
          .set({
            runtimeStatus: 'conflict',
            healthStatus: 'degraded',
            lastError: `Telegram 409 Conflict: ${errMsg}`,
            lastPollAt: now,
            updatedAt: now,
          })
          .where(eq(connectedBots.id, state.botId));

        await writeBotLog({
          botId: state.botId,
          level: 'warn',
          event: 'polling_conflict_409',
          message: `Telegram 409 conflict detected (${errMsg}). Backing off ${Math.round(backoff / 1000)}s.`,
        });
        return { ok: false, fetchedCount: 0, conflict: true, error: errMsg };
      }

      if (res.error_code === 401) {
        await db
          .update(connectedBots)
          .set({
            isActive: false,
            runtimeStatus: 'error',
            healthStatus: 'error',
            lastError: `Bot token unauthorized (401): ${errMsg}`,
            lastPollAt: now,
            updatedAt: now,
          })
          .where(eq(connectedBots.id, state.botId));
        await writeBotLog({
          botId: state.botId,
          level: 'error',
          event: 'token_revoked_401',
          message: `Bot token was revoked or rejected by Telegram: ${errMsg}`,
        });
        stopLocalClonePoller(state.botId);
        return { ok: false, fetchedCount: 0, error: errMsg };
      }

      state.networkErrorCount += 1;
      state.nextAllowedPollAt = Date.now() + CLONE_NETWORK_BACKOFF_MS;
      return { ok: false, fetchedCount: 0, error: errMsg };
    }

    // Success: reset backoff & clear prior transient error
    state.conflictCount = 0;
    state.networkErrorCount = 0;
    state.lastError = null;

    const updates = res.result ?? [];
    let lastAckedUpdateId: number | null = null;

    for (const upd of updates) {
      const outcome = await processCloneTelegramUpdate(state.botId, upd);
      if (outcome.failed) {
        // Halt acknowledging further updates so Telegram can retry on next cycle
        break;
      }
      lastAckedUpdateId = upd.update_id;
    }

    if (lastAckedUpdateId !== null) {
      state.lastOffset = lastAckedUpdateId + 1;
      // Acknowledge offset immediately with Telegram so processed updates aren't re-fetched
      await callCloneTelegramApi(rawToken, 'getUpdates', {
        offset: state.lastOffset,
        limit: 1,
        timeout: 0,
      }).catch(() => {});
    }

    await db
      .update(connectedBots)
      .set({
        runtimeStatus: 'active',
        healthStatus: 'healthy',
        lastPollAt: now,
        ...(lastAckedUpdateId !== null ? { lastUpdateId: lastAckedUpdateId } : {}),
        ...(botRow.runtimeStatus !== 'active' ? { lastError: null } : {}),
        updatedAt: now,
      })
      .where(eq(connectedBots.id, state.botId));

    return { ok: true, fetchedCount: updates.length };
  } finally {
    state.isPollingNow = false;
    await releaseCloneAdvisoryLock(state.botId, lockClient);
  }
}

function scheduleNextClonePoll(state: ClonePollerState, delayMs: number) {
  if (!state.running) return;
  if (state.timer) clearTimeout(state.timer);
  state.timer = setTimeout(async () => {
    if (!state.running) return;
    const cycle = await runSingleClonePollCycle(state);
    if (!state.running) return;
    const nextDelay =
      state.nextAllowedPollAt > Date.now()
        ? Math.max(1000, state.nextAllowedPollAt - Date.now())
        : cycle.fetchedCount >= 20
        ? CLONE_BACKLOG_INTERVAL_MS
        : CLONE_POLL_INTERVAL_MS;
    scheduleNextClonePoll(state, nextDelay);
  }, delayMs);
}

function startLocalClonePoller(botId: number, initialOffset?: number) {
  stopLocalClonePoller(botId);
  const state: ClonePollerState = {
    botId,
    running: true,
    isPollingNow: false,
    timer: null,
    lastOffset: initialOffset,
    conflictCount: 0,
    networkErrorCount: 0,
    nextAllowedPollAt: 0,
    lastPollAt: null,
    lastError: null,
  };
  activeClonePollers.set(botId, state);
  scheduleNextClonePoll(state, 400);
}

export function stopLocalClonePoller(botId: number) {
  const existing = activeClonePollers.get(botId);
  if (existing) {
    existing.running = false;
    if (existing.timer) clearTimeout(existing.timer);
    existing.timer = null;
    activeClonePollers.delete(botId);
  }
}

export function getCloneLiveRuntimeSnapshot(botId: number) {
  const poller = activeClonePollers.get(botId);
  return {
    pollerRunning: Boolean(poller?.running),
    isPollingNow: Boolean(poller?.isPollingNow),
    lastPollAt: poller?.lastPollAt ?? null,
    conflictCount: poller?.conflictCount ?? 0,
    lastPollerError: poller?.lastError ?? null,
  };
}

export async function startAllActiveCloneRuntimes(): Promise<void> {
  try {
    const activeBots = await db
      .select()
      .from(connectedBots)
      .where(and(eq(connectedBots.isActive, true)));

    let startedPolling = 0;
    let webhookActive = 0;
    for (const bot of activeBots) {
      if (bot.runtimeMode === 'polling') {
        startLocalClonePoller(
          bot.id,
          bot.lastUpdateId !== null ? Number(bot.lastUpdateId) + 1 : undefined
        );
        startedPolling += 1;
      } else if (bot.runtimeMode === 'webhook') {
        webhookActive += 1;
      } else {
        // Legacy bot rows created before Auto Clone Network had runtimeMode='stopped' with isActive=true:
        // Auto-upgrade them to conflict-safe polling so existing created clone bots immediately respond!
        const res = await activateRuntimeTransportForBot(bot.id, 'auto');
        if (res.ok && res.mode === 'polling') startedPolling += 1;
        else if (res.ok && res.mode === 'webhook') webhookActive += 1;
      }
    }
    if (activeBots.length > 0) {
      console.log(
        `[Auto Clone Network] Booted ${activeBots.length} active clone(s): polling=${startedPolling}, webhook=${webhookActive}`
      );
    }
  } catch (err) {
    console.error('[Auto Clone Network] Startup boot error:', err);
  }
}

export function stopAllCloneRuntimes() {
  for (const botId of Array.from(activeClonePollers.keys())) {
    stopLocalClonePoller(botId);
  }
}

// ============================================================
// Transport Activation (Webhook vs Conflict-Safe Polling)
// ============================================================

async function activateRuntimeTransportForBot(
  botId: number,
  preferredMode: 'auto' | 'polling' | 'webhook' = 'auto'
): Promise<
  | { ok: true; mode: 'polling' | 'webhook'; webhookUrl: string | null }
  | { ok: false; error: string; conflict?: boolean }
> {
  const [botRow] = await db
    .select()
    .from(connectedBots)
    .where(eq(connectedBots.id, botId))
    .limit(1);
  if (!botRow) return { ok: false, error: 'Clone bot not found.' };

  let rawToken: string;
  try {
    rawToken = decryptBotToken(botRow.encryptedToken);
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to decrypt clone bot token.',
    };
  }

  const trustedWebhookUrl = getTrustedCloneWebhookUrl(botId);
  const useWebhook =
    preferredMode === 'webhook'
      ? Boolean(trustedWebhookUrl)
      : preferredMode === 'auto' && Boolean(trustedWebhookUrl);

  if (preferredMode === 'webhook' && !trustedWebhookUrl) {
    return {
      ok: false,
      error:
        'Public production HTTPS APP_URL is not configured (private preview URLs are blocked for webhooks). Use Polling mode until deployed to a public HTTPS domain.',
    };
  }

  if (useWebhook && trustedWebhookUrl) {
    stopLocalClonePoller(botId);
    const webhookSecret = crypto.randomBytes(32).toString('hex');
    const webhookSecretHash = hashSecret(webhookSecret);
    const encryptedWebhookSecret = encryptBotToken(webhookSecret);

    const setRes = await callCloneTelegramApi<boolean>(rawToken, 'setWebhook', {
      url: trustedWebhookUrl,
      secret_token: webhookSecret,
      drop_pending_updates: false,
      allowed_updates: ['message', 'callback_query', 'my_chat_member', 'chat_member'],
    });

    if (!setRes.ok) {
      const errMsg = setRes.description || 'Telegram setWebhook failed.';
      await db
        .update(connectedBots)
        .set({
          isActive: false,
          runtimeMode: 'stopped',
          runtimeStatus: 'error',
          healthStatus: 'error',
          lastError: errMsg,
          updatedAt: new Date(),
        })
        .where(eq(connectedBots.id, botId));
      await writeBotLog({ botId, level: 'error', event: 'webhook_setup_failed', message: errMsg });
      return { ok: false, error: errMsg };
    }

    const now = new Date();
    await db
      .update(connectedBots)
      .set({
        isActive: true,
        runtimeMode: 'webhook',
        runtimeStatus: 'active',
        healthStatus: 'healthy',
        webhookUrl: trustedWebhookUrl,
        webhookSecretHash,
        encryptedWebhookSecret,
        lastVerifiedAt: now,
        lastError: null,
        updatedAt: now,
      })
      .where(eq(connectedBots.id, botId));

    await writeBotLog({
      botId,
      level: 'info',
      event: 'webhook_activated',
      message: `Webhook verified and active at ${trustedWebhookUrl}`,
    });

    return { ok: true, mode: 'webhook', webhookUrl: trustedWebhookUrl };
  }

  // Polling mode: delete any stale webhook first so Telegram never returns 409 webhook conflict
  const delRes = await callCloneTelegramApi<boolean>(rawToken, 'deleteWebhook', {
    drop_pending_updates: false,
  });
  if (!delRes.ok) {
    const errMsg = delRes.description || 'Failed to clear existing webhook before starting polling.';
    await db
      .update(connectedBots)
      .set({
        isActive: false,
        runtimeMode: 'stopped',
        runtimeStatus: 'error',
        healthStatus: 'error',
        lastError: errMsg,
        updatedAt: new Date(),
      })
      .where(eq(connectedBots.id, botId));
    await writeBotLog({ botId, level: 'error', event: 'delete_webhook_failed', message: errMsg });
    return { ok: false, error: errMsg };
  }

  // Verify live getUpdates probe BEFORE marking Active!
  const probeOffset =
    botRow.lastUpdateId !== null ? Number(botRow.lastUpdateId) + 1 : undefined;
  const probe = await callCloneTelegramApi<TelegramWebhookUpdate[]>(rawToken, 'getUpdates', {
    ...(probeOffset !== undefined ? { offset: probeOffset } : {}),
    limit: 1,
    timeout: 0,
  });

  if (!probe.ok) {
    const isConflict = probe.error_code === 409;
    const errMsg = probe.description || 'Telegram getUpdates verification failed.';
    await db
      .update(connectedBots)
      .set({
        isActive: false,
        runtimeMode: 'stopped',
        runtimeStatus: isConflict ? 'conflict' : 'error',
        healthStatus: isConflict ? 'degraded' : 'error',
        lastError: errMsg,
        updatedAt: new Date(),
      })
      .where(eq(connectedBots.id, botId));
    await writeBotLog({
      botId,
      level: 'error',
      event: isConflict ? 'polling_conflict_409' : 'polling_probe_failed',
      message: errMsg,
    });
    return { ok: false, error: errMsg, conflict: isConflict };
  }

  const now = new Date();
  await db
    .update(connectedBots)
    .set({
      isActive: true,
      runtimeMode: 'polling',
      runtimeStatus: 'active',
      healthStatus: 'healthy',
      webhookUrl: null,
      lastVerifiedAt: now,
      lastPollAt: now,
      lastError: null,
      updatedAt: now,
    })
    .where(eq(connectedBots.id, botId));

  startLocalClonePoller(botId, probeOffset);

  await writeBotLog({
    botId,
    level: 'info',
    event: 'polling_started',
    message: 'Conflict-safe Telegram polling runtime confirmed and started.',
  });

  return { ok: true, mode: 'polling', webhookUrl: null };
}

// ============================================================
// 9-Step Automatic Clone Activation Pipeline
// ============================================================

export interface ActivationStepResult {
  step: string;
  label: string;
  status: 'passed' | 'failed' | 'pending';
  detail: string;
}

export async function runFullCloneActivationPipeline(
  botId: number,
  preferredMode: 'auto' | 'polling' | 'webhook' = 'auto'
): Promise<{
  ok: boolean;
  runtimeMode: 'polling' | 'webhook' | 'stopped';
  runtimeStatus: string;
  steps: ActivationStepResult[];
  error?: string;
}> {
  const steps: ActivationStepResult[] = [];

  const [botRow] = await db
    .select()
    .from(connectedBots)
    .where(eq(connectedBots.id, botId))
    .limit(1);
  if (!botRow) {
    return {
      ok: false,
      runtimeMode: 'stopped',
      runtimeStatus: 'error',
      steps: [{ step: 'config', label: 'Load Clone Config', status: 'failed', detail: 'Clone bot not found.' }],
      error: 'Clone bot not found.',
    };
  }

  steps.push({
    step: 'config',
    label: 'Register Bot Configuration & Unique ID',
    status: 'passed',
    detail: `Assigned internal Bot ID #${botRow.id} (Telegram ID ${botRow.telegramBotId})`,
  });

  // Step 2: Validate token with Telegram getMe
  let rawToken: string;
  try {
    rawToken = decryptBotToken(botRow.encryptedToken);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Unable to decrypt bot token.';
    steps.push({ step: 'getMe', label: 'Validate BotFather Token (getMe)', status: 'failed', detail: msg });
    return { ok: false, runtimeMode: 'stopped', runtimeStatus: 'error', steps, error: msg };
  }

  const verification = await verifyTelegramBotToken(rawToken);
  if (!verification.ok) {
    await db
      .update(connectedBots)
      .set({
        isActive: false,
        runtimeStatus: 'error',
        healthStatus: 'error',
        lastError: verification.error,
        updatedAt: new Date(),
      })
      .where(eq(connectedBots.id, botId));
    await writeBotLog({ botId, level: 'error', event: 'activation_getme_failed', message: verification.error });
    steps.push({
      step: 'getMe',
      label: 'Validate BotFather Token (getMe)',
      status: 'failed',
      detail: verification.error,
    });
    return { ok: false, runtimeMode: 'stopped', runtimeStatus: 'error', steps, error: verification.error };
  }

  steps.push({
    step: 'getMe',
    label: 'Validate BotFather Token (getMe)',
    status: 'passed',
    detail: `Telegram confirmed @${verification.bot.username || verification.bot.firstName}`,
  });

  // Step 3: Initialize shared Central Bot Engine context
  const settings = await getOrCreateBotSettings(botId);
  const enabledModules = normalizeCloneModules(settings.enabledModules);
  steps.push({
    step: 'engine',
    label: 'Initialize Shared Central Bot Engine',
    status: 'passed',
    detail: `Attached ${BOT_COMMAND_REGISTRY.length} maintained command handlers (v${PLATFORM_VERSION})`,
  });

  // Step 4: Register Telegram command menus via setMyCommands
  const menuSync = await syncCloneCommandMenusRaw(rawToken, enabledModules);
  if (!menuSync.ok) {
    await db
      .update(connectedBots)
      .set({
        isActive: false,
        runtimeStatus: 'error',
        healthStatus: 'error',
        lastError: `setMyCommands failed: ${menuSync.error}`,
        updatedAt: new Date(),
      })
      .where(eq(connectedBots.id, botId));
    await writeBotLog({
      botId,
      level: 'error',
      event: 'activation_commands_failed',
      message: menuSync.error || 'setMyCommands failed.',
    });
    steps.push({
      step: 'commands',
      label: 'Register Telegram Commands (setMyCommands)',
      status: 'failed',
      detail: menuSync.error || 'setMyCommands rejected by Telegram.',
    });
    return {
      ok: false,
      runtimeMode: 'stopped',
      runtimeStatus: 'error',
      steps,
      error: menuSync.error || 'setMyCommands failed.',
    };
  }

  const syncedAt = new Date();
  await db
    .update(connectedBots)
    .set({
      commandsSyncedAt: syncedAt,
      featuresSyncedAt: syncedAt,
      featureVersion: PLATFORM_VERSION,
      updatedAt: syncedAt,
    })
    .where(eq(connectedBots.id, botId));

  steps.push({
    step: 'commands',
    label: 'Register Telegram Commands (setMyCommands)',
    status: 'passed',
    detail: `Registered default (${menuSync.defaultCount}), group (${menuSync.groupCount}), and admin (${menuSync.adminCount}) menus`,
  });

  // Step 5 & 6: Configure safe webhook or polling worker and start runtime
  const transport = await activateRuntimeTransportForBot(botId, preferredMode);
  if (!transport.ok) {
    steps.push({
      step: 'runtime',
      label: 'Configure Transport & Start Runtime',
      status: 'failed',
      detail: transport.error,
    });
    return {
      ok: false,
      runtimeMode: 'stopped',
      runtimeStatus: transport.conflict ? 'conflict' : 'error',
      steps,
      error: transport.error,
    };
  }

  steps.push({
    step: 'runtime',
    label: 'Configure Transport & Start Runtime',
    status: 'passed',
    detail:
      transport.mode === 'webhook'
        ? `Webhook confirmed at ${transport.webhookUrl}`
        : 'Conflict-safe Polling Worker confirmed via live Telegram getUpdates',
  });

  // Step 7: Verify Central Bot Engine /start handler execution for this clone
  const startCheck = await verifyCloneStartHandlerInEngine(botId);
  steps.push({
    step: 'start_handler',
    label: 'Verify /start Response Handler',
    status: startCheck.ok ? 'passed' : 'failed',
    detail: startCheck.detail,
  });

  if (!startCheck.ok) {
    await writeBotLog({
      botId,
      level: 'error',
      event: 'activation_start_check_failed',
      message: startCheck.detail,
    });
    return {
      ok: false,
      runtimeMode: transport.mode,
      runtimeStatus: 'error',
      steps,
      error: startCheck.detail,
    };
  }

  await writeBotLog({
    botId,
    level: 'info',
    event: 'clone_activated',
    message: `Auto-activation complete (${transport.mode}). Clone is live and ready to respond to /start.`,
  });

  return {
    ok: true,
    runtimeMode: transport.mode,
    runtimeStatus: 'active',
    steps,
  };
}

async function verifyCloneStartHandlerInEngine(
  botId: number
): Promise<{ ok: boolean; detail: string; sampleText?: string }> {
  const capture = { messages: [] as Array<{ chatId: number | string; text: string }> };
  const built = await buildCloneExecutionContext(botId, { dryRunCapture: capture });
  if (!built.ok) {
    return { ok: false, detail: built.error };
  }

  const syntheticUpdate: TelegramWebhookUpdate = {
    update_id: -Math.floor(Date.now() / 1000) - botId,
    message: {
      message_id: 1,
      date: Math.floor(Date.now() / 1000),
      chat: { id: 999000000 + botId, type: 'private' },
      from: {
        id: Number(built.ctx.ownerTelegramId) || 999000000 + botId,
        is_bot: false,
        first_name: 'Owner',
      },
      text: '/start',
    },
  };

  try {
    const res = await runWithBotContext(built.ctx, () =>
      processTelegramWebhookUpdate(syntheticUpdate, { deferAggregateRecompute: true })
    );
    const rendered = capture.messages[0]?.text || '';
    if (!res.handled || !rendered) {
      return {
        ok: false,
        detail: `Shared engine did not produce a /start reply (${res.reason}).`,
      };
    }
    return {
      ok: true,
      detail: `Verified /start reply (${rendered.length} chars) for @${built.ctx.username || built.ctx.displayName}. Open Telegram and send /start to interact live.`,
      sampleText: rendered.slice(0, 220),
    };
  } catch (err) {
    return {
      ok: false,
      detail: err instanceof Error ? err.message : 'Engine /start verification threw an error.',
    };
  }
}

// ============================================================
// Real Clone Manager Actions (Start / Stop / Restart / Sync / Test / Logs / Delete)
// ============================================================

export async function startCloneForActor(
  botId: number,
  actor: BotActor,
  preferredMode: 'auto' | 'polling' | 'webhook' = 'auto'
) {
  if (!(await ensureActorOwnsClone(botId, actor))) {
    return { ok: false as const, error: 'Permission denied for this clone bot.' };
  }
  const result = await runFullCloneActivationPipeline(botId, preferredMode);
  await writeAuditLog({
    actorUid: actor.uid ?? null,
    actorEmail: actor.email ?? null,
    action: 'clone_runtime_started',
    targetType: 'connected_bot',
    targetId: String(botId),
    status: result.ok ? 'success' : 'error',
    details: { runtimeMode: result.runtimeMode, runtimeStatus: result.runtimeStatus, error: result.error ?? null },
  });
  return result;
}

export async function stopCloneForActor(botId: number, actor: BotActor) {
  if (!(await ensureActorOwnsClone(botId, actor))) {
    return { ok: false as const, error: 'Permission denied for this clone bot.' };
  }
  const [botRow] = await db
    .select()
    .from(connectedBots)
    .where(eq(connectedBots.id, botId))
    .limit(1);
  if (!botRow) return { ok: false as const, error: 'Clone bot not found.' };

  stopLocalClonePoller(botId);

  // If a webhook was configured for this clone, cleanly remove it on Telegram so updates stop arriving
  if (botRow.runtimeMode === 'webhook' || botRow.webhookUrl) {
    try {
      const rawToken = decryptBotToken(botRow.encryptedToken);
      await callCloneTelegramApi(rawToken, 'deleteWebhook', { drop_pending_updates: false });
    } catch {
      // Proceed with DB stop even if token is revoked
    }
  }

  const now = new Date();
  await db
    .update(connectedBots)
    .set({
      isActive: false,
      runtimeMode: 'stopped',
      runtimeStatus: 'stopped',
      webhookUrl: null,
      updatedAt: now,
    })
    .where(eq(connectedBots.id, botId));

  await writeBotLog({
    botId,
    level: 'info',
    event: 'runtime_stopped',
    message: 'Clone runtime stopped by owner.',
  });

  await writeAuditLog({
    actorUid: actor.uid ?? null,
    actorEmail: actor.email ?? null,
    action: 'clone_runtime_stopped',
    targetType: 'connected_bot',
    targetId: String(botId),
    status: 'success',
  });

  return { ok: true as const, runtimeMode: 'stopped' as const, runtimeStatus: 'stopped' };
}

export async function restartCloneForActor(botId: number, actor: BotActor) {
  if (!(await ensureActorOwnsClone(botId, actor))) {
    return { ok: false as const, error: 'Permission denied for this clone bot.' };
  }
  stopLocalClonePoller(botId);
  await writeBotLog({
    botId,
    level: 'info',
    event: 'runtime_restarting',
    message: 'Restarting clone runtime and re-verifying Telegram connection…',
  });
  return runFullCloneActivationPipeline(botId, 'auto');
}

export async function syncCloneCommandsForActor(botId: number, actor: BotActor) {
  if (!(await ensureActorOwnsClone(botId, actor))) {
    return { ok: false as const, error: 'Permission denied for this clone bot.' };
  }
  const [botRow] = await db
    .select()
    .from(connectedBots)
    .where(eq(connectedBots.id, botId))
    .limit(1);
  if (!botRow) return { ok: false as const, error: 'Clone bot not found.' };

  let rawToken: string;
  try {
    rawToken = decryptBotToken(botRow.encryptedToken);
  } catch (err) {
    return { ok: false as const, error: err instanceof Error ? err.message : 'Decrypt failed.' };
  }

  const settings = await getOrCreateBotSettings(botId);
  const res = await syncCloneCommandMenusRaw(rawToken, normalizeCloneModules(settings.enabledModules));
  const now = new Date();

  if (!res.ok) {
    await writeBotLog({
      botId,
      level: 'error',
      event: 'commands_sync_failed',
      message: res.error || 'setMyCommands failed.',
    });
    return { ok: false as const, error: res.error || 'setMyCommands failed.' };
  }

  await db
    .update(connectedBots)
    .set({ commandsSyncedAt: now, updatedAt: now })
    .where(eq(connectedBots.id, botId));

  await writeBotLog({
    botId,
    level: 'info',
    event: 'commands_synced',
    message: `Synced Telegram command menus: default=${res.defaultCount}, groups=${res.groupCount}, admins=${res.adminCount}.`,
  });

  return { ...res, ok: true as const, syncedAt: now.toISOString() };
}

export async function syncCloneFeaturesForActor(botId: number, actor: BotActor) {
  if (!(await ensureActorOwnsClone(botId, actor))) {
    return { ok: false as const, error: 'Permission denied for this clone bot.' };
  }
  const [botRow] = await db
    .select()
    .from(connectedBots)
    .where(eq(connectedBots.id, botId))
    .limit(1);
  if (!botRow) return { ok: false as const, error: 'Clone bot not found.' };

  let rawToken: string;
  try {
    rawToken = decryptBotToken(botRow.encryptedToken);
  } catch (err) {
    return { ok: false as const, error: err instanceof Error ? err.message : 'Decrypt failed.' };
  }

  // Verify live Telegram token first
  const me = await verifyTelegramBotToken(rawToken);
  if (!me.ok) {
    await db
      .update(connectedBots)
      .set({ healthStatus: 'error', lastError: me.error, updatedAt: new Date() })
      .where(eq(connectedBots.id, botId));
    await writeBotLog({
      botId,
      level: 'error',
      event: 'feature_sync_failed',
      message: `Feature sync aborted: ${me.error}`,
    });
    return { ok: false as const, error: me.error };
  }

  // Preserve clone-specific settings & module permissions while updating command menus & engine version
  const settings = await getOrCreateBotSettings(botId);
  const enabledModules = normalizeCloneModules(settings.enabledModules);
  const cmdSync = await syncCloneCommandMenusRaw(rawToken, enabledModules);
  if (!cmdSync.ok) {
    await writeBotLog({
      botId,
      level: 'error',
      event: 'feature_sync_failed',
      message: cmdSync.error || 'Command menu sync failed.',
    });
    return { ok: false as const, error: cmdSync.error || 'Command menu sync failed.' };
  }

  const now = new Date();
  await db
    .update(connectedBots)
    .set({
      username: me.bot.username,
      firstName: me.bot.firstName,
      featureVersion: PLATFORM_VERSION,
      commandsSyncedAt: now,
      featuresSyncedAt: now,
      lastVerifiedAt: now,
      healthStatus: 'healthy',
      lastError: null,
      updatedAt: now,
    })
    .where(eq(connectedBots.id, botId));

  await writeBotLog({
    botId,
    level: 'info',
    event: 'features_synced',
    message: `Synced shared Bot Engine v${PLATFORM_VERSION} (${BOT_COMMAND_REGISTRY.length} commands) while preserving clone permissions.`,
  });

  return {
    ok: true as const,
    botId,
    username: me.bot.username,
    featureVersion: PLATFORM_VERSION,
    totalEngineCommands: BOT_COMMAND_REGISTRY.length,
    menus: cmdSync,
    syncedAt: now.toISOString(),
  };
}

export async function syncAllEligibleClonesFeatures(actor: BotActor) {
  const botRows = actor.isAdmin
    ? await db.select().from(connectedBots).orderBy(desc(connectedBots.createdAt))
    : await db
        .select()
        .from(connectedBots)
        .where(
          or(
            ...(actor.uid ? [eq(connectedBots.ownerUid, actor.uid)] : []),
            ...(actor.telegramUserId ? [eq(connectedBots.ownerTelegramId, actor.telegramUserId)] : [])
          )
        )
        .orderBy(desc(connectedBots.createdAt));

  const results: Array<{
    botId: number;
    displayName: string;
    username: string | null;
    ok: boolean;
    featureVersion?: string;
    error?: string;
  }> = [];

  for (const bot of botRows) {
    const res = await syncCloneFeaturesForActor(bot.id, actor);
    if (res.ok) {
      results.push({
        botId: bot.id,
        displayName: bot.displayName,
        username: res.username,
        ok: true,
        featureVersion: res.featureVersion,
      });
    } else {
      results.push({
        botId: bot.id,
        displayName: bot.displayName,
        username: bot.username,
        ok: false,
        error: res.error,
      });
    }
  }

  return {
    ok: true as const,
    engineVersion: PLATFORM_VERSION,
    totalClones: results.length,
    syncedCount: results.filter((r) => r.ok).length,
    failedCount: results.filter((r) => !r.ok).length,
    results,
  };
}

export async function getCloneLogsForActor(botId: number, actor: BotActor, limit = 60) {
  if (!(await ensureActorOwnsClone(botId, actor))) {
    return { ok: false as const, error: 'Permission denied for this clone bot.' };
  }
  const rows = await db
    .select()
    .from(botLogs)
    .where(eq(botLogs.botId, botId))
    .orderBy(desc(botLogs.createdAt))
    .limit(Math.max(1, Math.min(200, limit)));

  return {
    ok: true as const,
    logs: rows.map((r) => ({
      id: r.id,
      level: r.level,
      event: r.event,
      message: r.message,
      details: r.details,
      createdAt: r.createdAt.toISOString(),
    })),
  };
}

// ============================================================
// Real Independent 9-Point Clone Verification Test Suite
// ============================================================

export interface CloneTestCheck {
  key: string;
  name: string;
  status: 'passed' | 'failed' | 'warning';
  detail: string;
}

export async function runCloneDiagnosticsTestForActor(botId: number, actor: BotActor) {
  if (!(await ensureActorOwnsClone(botId, actor))) {
    return { ok: false as const, error: 'Permission denied for this clone bot.' };
  }

  const [botRow] = await db
    .select()
    .from(connectedBots)
    .where(eq(connectedBots.id, botId))
    .limit(1);
  if (!botRow) return { ok: false as const, error: 'Clone bot not found.' };

  const checks: CloneTestCheck[] = [];

  let rawToken = '';
  try {
    rawToken = decryptBotToken(botRow.encryptedToken);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Unable to decrypt bot token.';
    return {
      ok: true as const,
      botId,
      passedCount: 0,
      failedCount: 1,
      warningCount: 0,
      checks: [{ key: 'token', name: 'Server Token Decryption', status: 'failed', detail: msg }],
    };
  }

  // 1. Live Telegram getMe
  const me = await verifyTelegramBotToken(rawToken);
  checks.push({
    key: 'getMe',
    name: 'Telegram getMe Identity',
    status: me.ok ? 'passed' : 'failed',
    detail: me.ok
      ? `Confirmed @${me.bot.username || me.bot.firstName} (ID ${me.bot.id})`
      : me.error,
  });

  // 2. Live Command Menu verification (getMyCommands)
  const [defaultMenu, groupMenu] = await Promise.all([
    callCloneTelegramApi<Array<{ command: string; description: string }>>(rawToken, 'getMyCommands', {
      scope: { type: 'default' },
    }),
    callCloneTelegramApi<Array<{ command: string; description: string }>>(rawToken, 'getMyCommands', {
      scope: { type: 'all_group_chats' },
    }),
  ]);
  const defCount = defaultMenu.ok ? defaultMenu.result?.length ?? 0 : 0;
  const grpCount = groupMenu.ok ? groupMenu.result?.length ?? 0 : 0;
  checks.push({
    key: 'command_menu',
    name: 'Telegram Command Menu (getMyCommands)',
    status: defaultMenu.ok && defCount > 0 && grpCount > 0 ? 'passed' : 'failed',
    detail:
      defaultMenu.ok && groupMenu.ok
        ? `Default menu: ${defCount} commands · Group menu: ${grpCount} commands`
        : defaultMenu.description || groupMenu.description || 'Unable to verify command menu.',
  });

  // 3. Transport & Runtime Status
  const whInfo = await callCloneTelegramApi<{
    url?: string;
    pending_update_count?: number;
    last_error_message?: string;
  }>(rawToken, 'getWebhookInfo');
  const livePoller = getCloneLiveRuntimeSnapshot(botId);
  const transportHealthy =
    (botRow.runtimeMode === 'polling' && livePoller.pollerRunning && !whInfo.result?.url) ||
    (botRow.runtimeMode === 'webhook' && Boolean(whInfo.result?.url) && !whInfo.result?.last_error_message);
  checks.push({
    key: 'runtime_transport',
    name: 'Live Runtime & Webhook/Polling Transport',
    status: transportHealthy ? 'passed' : botRow.runtimeStatus === 'stopped' ? 'warning' : 'failed',
    detail:
      botRow.runtimeMode === 'polling'
        ? `Mode: Polling · Worker running: ${livePoller.pollerRunning ? 'Yes' : 'No'} · Pending updates: ${whInfo.result?.pending_update_count ?? 0}${livePoller.lastPollerError ? ` · Error: ${livePoller.lastPollerError}` : ''}`
        : botRow.runtimeMode === 'webhook'
        ? `Mode: Webhook · URL: ${whInfo.result?.url || 'None'} · Pending: ${whInfo.result?.pending_update_count ?? 0}${whInfo.result?.last_error_message ? ` · Error: ${whInfo.result.last_error_message}` : ''}`
        : 'Clone runtime is currently stopped. Click Start Clone to activate.',
  });

  // 4. Shared Engine /start Verification
  const startTest = await verifyCloneStartHandlerInEngine(botId);
  checks.push({
    key: 'start_command',
    name: 'Shared Engine /start Handler',
    status: startTest.ok ? 'passed' : 'failed',
    detail: startTest.detail,
  });

  // 5. Shared Engine /help Verification
  const helpCapture = { messages: [] as Array<{ chatId: number | string; text: string }> };
  const builtHelp = await buildCloneExecutionContext(botId, { dryRunCapture: helpCapture });
  if (builtHelp.ok) {
    const helpRes = await runWithBotContext(builtHelp.ctx, () =>
      processTelegramWebhookUpdate(
        {
          update_id: -Math.floor(Date.now() / 1000) - 1000 - botId,
          message: {
            message_id: 2,
            date: Math.floor(Date.now() / 1000),
            chat: { id: 999100000 + botId, type: 'private' },
            from: { id: 999100000 + botId, is_bot: false, first_name: 'Tester' },
            text: '/help',
          },
        },
        { deferAggregateRecompute: true }
      )
    );
    const helpMsg = helpCapture.messages[0]?.text || '';
    checks.push({
      key: 'help_command',
      name: 'Shared Engine /help Handler',
      status: helpRes.handled && helpMsg.length > 0 ? 'passed' : 'failed',
      detail:
        helpRes.handled && helpMsg.length > 0
          ? `Rendered help guide (${helpMsg.length} chars) from shared ${BOT_COMMAND_REGISTRY.length}-command engine`
          : `Failed to handle /help (${helpRes.reason})`,
    });
  }

  // 6. Group Command Routing & Mention Targeting
  const grpCapture = { messages: [] as Array<{ chatId: number | string; text: string }> };
  const builtGrp = await buildCloneExecutionContext(botId, { dryRunCapture: grpCapture });
  if (builtGrp.ok) {
    const targetCmd = builtGrp.ctx.username ? `/ping@${builtGrp.ctx.username}` : '/ping';
    const grpRes = await runWithBotContext(builtGrp.ctx, () =>
      processTelegramWebhookUpdate(
        {
          update_id: -Math.floor(Date.now() / 1000) - 2000 - botId,
          message: {
            message_id: 3,
            date: Math.floor(Date.now() / 1000),
            chat: { id: -1009990000 - botId, type: 'supergroup', title: 'Clone Diagnostic Group' },
            from: { id: 999200000 + botId, is_bot: false, first_name: 'GroupMember' },
            text: targetCmd,
          },
        },
        { deferAggregateRecompute: true }
      )
    );
    checks.push({
      key: 'group_handling',
      name: 'Group Command Routing',
      status: grpRes.handled && grpCapture.messages.length > 0 ? 'passed' : 'failed',
      detail:
        grpRes.handled && grpCapture.messages.length > 0
          ? `Processed ${targetCmd} cleanly in supergroup context`
          : `Group routing failed (${grpRes.reason})`,
    });
  }

  // 7. Admin & Ownership Permission Isolation
  const unauthCapture = { messages: [] as Array<{ chatId: number | string; text: string }> };
  const builtAuth = await buildCloneExecutionContext(botId, { dryRunCapture: unauthCapture });
  if (builtAuth.ok) {
    await runWithBotContext(builtAuth.ctx, () =>
      processTelegramWebhookUpdate(
        {
          update_id: -Math.floor(Date.now() / 1000) - 3000 - botId,
          message: {
            message_id: 4,
            date: Math.floor(Date.now() / 1000),
            chat: { id: 999300000 + botId, type: 'private' },
            from: { id: 999300000 + botId, is_bot: false, first_name: 'Unauthorized' },
            text: '/broadcast Unauthorized test',
          },
        },
        { deferAggregateRecompute: true }
      )
    );
    const denialText = unauthCapture.messages[0]?.text || '';
    const properlyBlocked =
      /denied|restricted|owner|admin|authorized/i.test(denialText) &&
      !/broadcast started|sent/i.test(denialText);
    checks.push({
      key: 'admin_permissions',
      name: 'Admin & Broadcast Authorization Guard',
      status: properlyBlocked ? 'passed' : 'failed',
      detail: properlyBlocked
        ? 'Unauthorized Telegram user was strictly blocked from clone broadcast commands'
        : `Unexpected response to unauthorized /broadcast: ${denialText.slice(0, 120)}`,
    });
  }

  // 8. Isolated Clone Destinations & Broadcast Readiness
  const [groupLinkCount, channelLinkCount] = await Promise.all([
    db
      .select({ cnt: sql<number>`count(*)::int` })
      .from(botGroups)
      .where(and(eq(botGroups.botId, botId), eq(botGroups.isAuthorized, true))),
    db
      .select({ cnt: sql<number>`count(*)::int` })
      .from(botChannels)
      .where(and(eq(botChannels.botId, botId), eq(botChannels.isAuthorized, true))),
  ]);
  const gCnt = groupLinkCount[0]?.cnt ?? 0;
  const cCnt = channelLinkCount[0]?.cnt ?? 0;
  checks.push({
    key: 'broadcast_isolation',
    name: 'Isolated Broadcast Destinations',
    status: gCnt + cCnt > 0 ? 'passed' : 'warning',
    detail:
      gCnt + cCnt > 0
        ? `Isolated scope verified: ${gCnt} group(s), ${cCnt} channel(s) linked exclusively to this clone`
        : '0 groups/channels linked to this clone yet. Add this bot to your groups and click Sync Destinations.',
  });

  // 9. Feature Synchronization Status
  const upToDate = botRow.featureVersion === PLATFORM_VERSION;
  checks.push({
    key: 'feature_sync',
    name: 'Shared Engine Feature Sync',
    status: upToDate ? 'passed' : 'warning',
    detail: upToDate
      ? `Synced to latest engine v${PLATFORM_VERSION} (${BOT_COMMAND_REGISTRY.length} commands)`
      : `Clone is on ${botRow.featureVersion || 'unversioned'}; click Sync Features to update to v${PLATFORM_VERSION}`,
  });

  const passedCount = checks.filter((c) => c.status === 'passed').length;
  const failedCount = checks.filter((c) => c.status === 'failed').length;
  const warningCount = checks.filter((c) => c.status === 'warning').length;

  await writeBotLog({
    botId,
    level: failedCount > 0 ? 'warn' : 'info',
    event: 'diagnostics_test_run',
    message: `Independent clone test finished: ${passedCount} passed, ${warningCount} warnings, ${failedCount} failed.`,
  });

  return {
    ok: true as const,
    botId,
    username: botRow.username,
    passedCount,
    failedCount,
    warningCount,
    totalChecks: checks.length,
    allPassed: failedCount === 0,
    checks,
    checkedAt: new Date().toISOString(),
  };
}

// ============================================================
// Incoming Per-Clone Webhook Handler (POST /api/telegram/clone-webhook/:botId)
// ============================================================

export async function handleIncomingCloneWebhook(params: {
  botId: number;
  secretHeader: string | undefined;
  update: TelegramWebhookUpdate;
}): Promise<{ statusCode: number; body: Record<string, unknown> }> {
  const [botRow] = await db
    .select()
    .from(connectedBots)
    .where(eq(connectedBots.id, params.botId))
    .limit(1);

  if (!botRow) {
    return { statusCode: 404, body: { error: 'Clone bot not found.' } };
  }

  if (!verifyCloneWebhookSecretHeader(params.secretHeader, botRow.webhookSecretHash)) {
    await writeBotLog({
      botId: botRow.id,
      level: 'warn',
      event: 'webhook_rejected',
      message: 'Rejected clone webhook request due to invalid or missing secret token.',
    });
    return { statusCode: 403, body: { error: 'Forbidden: invalid clone webhook secret token.' } };
  }

  if (!botRow.isActive || botRow.runtimeMode !== 'webhook') {
    return { statusCode: 200, body: { ok: true, ignored: true, reason: 'clone_not_in_webhook_mode' } };
  }

  const result = await processCloneTelegramUpdate(botRow.id, params.update);
  if (result.failed) {
    return { statusCode: 500, body: { ok: false, ...result } };
  }
  return { statusCode: 200, body: { ok: true, ...result } };
}
