import crypto from 'crypto';
import { and, desc, eq, inArray, or, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  botChannels,
  botGroups,
  botLogs,
  botOwners,
  botSettings,
  botUsers,
  broadcastJobs,
  broadcastLogs,
  broadcastRecipients,
  channels,
  connectedBots,
  groups,
} from '../db/schema.ts';
import { writeAuditLog } from '../db/users.ts';
import { normalizeCloneModules, type CloneEnabledModules } from './bot-context.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import { PLATFORM_VERSION, getTelegramMenuCommandsForScope } from './bot-registry.ts';
import { applySmallCapsToTelegramPayload } from './bot-reply-formatter.ts';
import {
  getTelegramActorContext,
  validateInlineButtons,
  type InlineUrlButton,
} from './broadcast.ts';
import {
  parseBroadcastCommandPayload,
  type BroadcastCommandMessage,
} from './broadcast-commands.ts';
import {
  deleteTelegramMessage,
  getPublicWebsiteUrl,
  sendTelegramMessage,
} from './telegram.ts';

const TELEGRAM_API_BASE = 'https://api.telegram.org';
const TOKEN_FORMAT_REGEX = /^\d{6,16}:[A-Za-z0-9_-]{25,80}$/;

export const CLONE_BOT_COMMAND_NAMES = new Set([
  'addbot',
  'clonebot',
  'deploy',
  'mybots',
  'clones',
  'cloneinfo',
  'clonestatus',
  'setclone',
  'removeclone',
  'clonehelp',
  'clonestats',
  'clonerank',
  'clonebroadcast',
  'clonegbroadcast',
  'clonecbroadcast',
]);

// ============================================================
// Server-Side AES-256-GCM Token Encryption (Zero Exposure)
// ============================================================

let ephemeralFallbackSecret: string | null = null;

function deriveEncryptionKey(): Buffer {
  const configured =
    process.env.BOT_TOKEN_ENCRYPTION_KEY?.trim() ||
    process.env.TELEGRAM_WEBHOOK_SECRET?.trim() ||
    process.env.SQL_PASSWORD?.trim();
  const material =
    configured ||
    (ephemeralFallbackSecret ??= crypto.randomBytes(32).toString('hex'));
  return crypto.createHash('sha256').update(`krish-rank-pro-v3:${material}`).digest();
}

export function encryptBotToken(rawToken: string): string {
  const key = deriveEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(rawToken, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `v1:${iv.toString('base64')}:${authTag.toString('base64')}:${encrypted.toString('base64')}`;
}

export function decryptBotToken(encryptedPayload: string): string {
  const parts = encryptedPayload.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('Stored bot token format is invalid.');
  }
  const key = deriveEncryptionKey();
  const iv = Buffer.from(parts[1], 'base64');
  const authTag = Buffer.from(parts[2], 'base64');
  const ciphertext = Buffer.from(parts[3], 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

export function computeTokenFingerprint(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex').slice(0, 16);
}

export function isValidTelegramTokenFormat(rawToken: string): boolean {
  return TOKEN_FORMAT_REGEX.test(rawToken.trim());
}

// ============================================================
// Direct Telegram Bot API Client (Using Specific Connected Bot Token)
// ============================================================

interface CustomBotApiResponse<T> {
  ok: boolean;
  result?: T;
  error_code?: number;
  description?: string;
  parameters?: { retry_after?: number };
}

async function callCustomBotApi<T>(
  rawToken: string,
  method: string,
  payload?: Record<string, unknown>
): Promise<CustomBotApiResponse<T>> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12_000);
  const styledPayload = payload ? applySmallCapsToTelegramPayload(method, payload) : undefined;
  try {
    const resp = await fetch(`${TELEGRAM_API_BASE}/bot${rawToken}/${method}`, {
      method: styledPayload ? 'POST' : 'GET',
      headers: styledPayload ? { 'Content-Type': 'application/json' } : undefined,
      body: styledPayload ? JSON.stringify(styledPayload) : undefined,
      signal: controller.signal,
    });
    const data = (await resp.json()) as CustomBotApiResponse<T>;
    return data;
  } catch (err) {
    return {
      ok: false,
      description: err instanceof Error ? err.message : 'Telegram Bot API request failed.',
    };
  } finally {
    clearTimeout(timeout);
  }
}

export interface VerifiedBotIdentity {
  id: number;
  username: string | null;
  firstName: string;
  canJoinGroups: boolean;
  canReadAllGroupMessages: boolean;
}

export async function verifyTelegramBotToken(
  rawToken: string
): Promise<{ ok: true; bot: VerifiedBotIdentity } | { ok: false; error: string }> {
  const trimmed = rawToken.trim();
  if (!isValidTelegramTokenFormat(trimmed)) {
    return {
      ok: false,
      error:
        'Invalid Telegram bot token format. Obtain a valid token for your own bot from @BotFather.',
    };
  }

  const res = await callCustomBotApi<{
    id: number;
    is_bot: boolean;
    first_name: string;
    username?: string;
    can_join_groups?: boolean;
    can_read_all_group_messages?: boolean;
  }>(trimmed, 'getMe');

  if (!res.ok || !res.result || !res.result.is_bot) {
    return {
      ok: false,
      error: res.description || 'Telegram getMe rejected this token. Verify it in @BotFather.',
    };
  }

  return {
    ok: true,
    bot: {
      id: res.result.id,
      username: res.result.username || null,
      firstName: res.result.first_name || 'Telegram Bot',
      canJoinGroups: Boolean(res.result.can_join_groups ?? true),
      canReadAllGroupMessages: Boolean(res.result.can_read_all_group_messages ?? false),
    },
  };
}

// ============================================================
// Safe Actor & Ownership Helpers (Zero Token Exposure in DTOs)
// ============================================================

export interface BotActor {
  uid?: string | null;
  email?: string | null;
  telegramUserId?: string | null;
  isAdmin: boolean;
}

export interface SafeConnectedBotDto {
  id: number;
  telegramBotId: string;
  username: string | null;
  firstName: string;
  displayName: string;
  tokenFingerprint: string;
  isPrimary: boolean;
  isActive: boolean;
  isSelectedActive: boolean;
  healthStatus: string;
  runtimeMode: string;
  runtimeStatus: string;
  pollerRunning: boolean;
  featureVersion: string;
  canJoinGroups: boolean;
  canReadAllGroupMessages: boolean;
  webhookUrl: string | null;
  ownerUid: string | null;
  ownerTelegramId: string | null;
  totalBroadcasts: number;
  totalDeliveries: number;
  totalUpdatesProcessed: number;
  totalCommandsProcessed: number;
  groupsCount: number;
  channelsCount: number;
  usersCount: number;
  commandsSyncedAt: string | null;
  featuresSyncedAt: string | null;
  lastPollAt: string | null;
  startVerifiedAt: string | null;
  lastVerifiedAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export function toSafeBotDto(
  row: typeof connectedBots.$inferSelect,
  extras: {
    isSelectedActive?: boolean;
    groupsCount?: number;
    channelsCount?: number;
    usersCount?: number;
    pollerRunning?: boolean;
  } = {}
): SafeConnectedBotDto {
  return {
    id: row.id,
    telegramBotId: row.telegramBotId,
    username: row.username,
    firstName: row.firstName,
    displayName: row.displayName,
    tokenFingerprint: row.tokenFingerprint,
    isPrimary: row.isPrimary,
    isActive: row.isActive,
    isSelectedActive: Boolean(extras.isSelectedActive),
    healthStatus: row.healthStatus,
    runtimeMode: row.runtimeMode || 'polling',
    runtimeStatus: row.runtimeStatus || 'stopped',
    pollerRunning: Boolean(extras.pollerRunning),
    featureVersion: row.featureVersion || PLATFORM_VERSION,
    canJoinGroups: row.canJoinGroups,
    canReadAllGroupMessages: row.canReadAllGroupMessages,
    webhookUrl: row.webhookUrl,
    ownerUid: row.ownerUid,
    ownerTelegramId: row.ownerTelegramId,
    totalBroadcasts: row.totalBroadcasts,
    totalDeliveries: row.totalDeliveries,
    totalUpdatesProcessed: row.totalUpdatesProcessed ?? 0,
    totalCommandsProcessed: row.totalCommandsProcessed ?? 0,
    groupsCount: extras.groupsCount ?? 0,
    channelsCount: extras.channelsCount ?? 0,
    usersCount: extras.usersCount ?? 0,
    commandsSyncedAt: row.commandsSyncedAt ? row.commandsSyncedAt.toISOString() : null,
    featuresSyncedAt: row.featuresSyncedAt ? row.featuresSyncedAt.toISOString() : null,
    lastPollAt: row.lastPollAt ? row.lastPollAt.toISOString() : null,
    startVerifiedAt: row.startVerifiedAt ? row.startVerifiedAt.toISOString() : null,
    lastVerifiedAt: row.lastVerifiedAt ? row.lastVerifiedAt.toISOString() : null,
    lastError: row.lastError,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function actorOwnsBot(botId: number, actor: BotActor): Promise<boolean> {
  if (actor.isAdmin) return true;
  const conditions = [];
  if (actor.uid) conditions.push(eq(connectedBots.ownerUid, actor.uid));
  if (actor.telegramUserId) conditions.push(eq(connectedBots.ownerTelegramId, actor.telegramUserId));
  if (conditions.length === 0) return false;

  const [direct] = await db
    .select({ id: connectedBots.id })
    .from(connectedBots)
    .where(and(eq(connectedBots.id, botId), or(...conditions)))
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

export async function getOrCreateBotSettings(botId: number) {
  const existing = await db
    .select()
    .from(botSettings)
    .where(eq(botSettings.botId, botId))
    .limit(1);
  if (existing.length > 0) return existing[0];

  const inserted = await db
    .insert(botSettings)
    .values({ botId })
    .onConflictDoNothing({ target: botSettings.botId })
    .returning();
  if (inserted.length > 0) return inserted[0];

  const retry = await db
    .select()
    .from(botSettings)
    .where(eq(botSettings.botId, botId))
    .limit(1);
  return retry[0];
}

// ============================================================
// Core Multi-Bot CRUD, Health, Sync, Ranking & Broadcast
// ============================================================

export async function listBotsForActor(actor: BotActor): Promise<SafeConnectedBotDto[]> {
  let botRows: Array<typeof connectedBots.$inferSelect> = [];

  if (actor.isAdmin) {
    botRows = await db.select().from(connectedBots).orderBy(desc(connectedBots.createdAt));
  } else {
    const ownerConds = [];
    if (actor.uid) ownerConds.push(eq(connectedBots.ownerUid, actor.uid));
    if (actor.telegramUserId) ownerConds.push(eq(connectedBots.ownerTelegramId, actor.telegramUserId));
    if (ownerConds.length === 0) return [];
    botRows = await db
      .select()
      .from(connectedBots)
      .where(or(...ownerConds))
      .orderBy(desc(connectedBots.createdAt));
  }

  if (botRows.length === 0) return [];

  const botIds = botRows.map((b) => b.id);
  const [groupCounts, channelCounts, userCounts, ownerRows, runtimeMod] = await Promise.all([
    db
      .select({ botId: botGroups.botId, cnt: sql<number>`count(*)::int` })
      .from(botGroups)
      .where(inArray(botGroups.botId, botIds))
      .groupBy(botGroups.botId),
    db
      .select({ botId: botChannels.botId, cnt: sql<number>`count(*)::int` })
      .from(botChannels)
      .where(inArray(botChannels.botId, botIds))
      .groupBy(botChannels.botId),
    db
      .select({ botId: botUsers.botId, cnt: sql<number>`count(*)::int` })
      .from(botUsers)
      .where(inArray(botUsers.botId, botIds))
      .groupBy(botUsers.botId),
    (() => {
      const conds = [];
      if (actor.uid) conds.push(eq(botOwners.userUid, actor.uid));
      if (actor.telegramUserId) conds.push(eq(botOwners.telegramUserId, actor.telegramUserId));
      if (conds.length === 0) return Promise.resolve([]);
      return db
        .select()
        .from(botOwners)
        .where(and(inArray(botOwners.botId, botIds), or(...conds)));
    })(),
    import('./clone-runtime.ts').catch(() => null),
  ]);

  const gMap = new Map(groupCounts.map((r) => [r.botId, Number(r.cnt)]));
  const cMap = new Map(channelCounts.map((r) => [r.botId, Number(r.cnt)]));
  const uMap = new Map(userCounts.map((r) => [r.botId, Number(r.cnt)]));
  const activeSet = new Set(
    ownerRows.filter((o) => o.isActiveSelection).map((o) => o.botId)
  );

  return botRows.map((row) => {
    const live = runtimeMod?.getCloneLiveRuntimeSnapshot(row.id);
    return toSafeBotDto(row, {
      isSelectedActive: activeSet.has(row.id),
      groupsCount: gMap.get(row.id) ?? 0,
      channelsCount: cMap.get(row.id) ?? 0,
      usersCount: uMap.get(row.id) ?? 0,
      pollerRunning: Boolean(live?.pollerRunning),
    });
  });
}

export async function getActiveSelectedBotForActor(
  actor: BotActor
): Promise<SafeConnectedBotDto | null> {
  const bots = await listBotsForActor(actor);
  if (bots.length === 0) return null;
  return bots.find((b) => b.isSelectedActive) || bots[0];
}

export async function connectUserBot(params: {
  rawToken: string;
  displayName?: string;
  preferredMode?: 'auto' | 'polling' | 'webhook';
  actor: BotActor;
}): Promise<
  | {
      ok: true;
      bot: SafeConnectedBotDto;
      activation: {
        ok: boolean;
        active: boolean;
        mode: 'polling' | 'webhook';
        steps: Array<{
          step: string;
          label: string;
          status: 'passed' | 'failed' | 'pending';
          detail: string;
        }>;
        error?: string;
      };
    }
  | { ok: false; error: string }
> {
  const trimmedToken = params.rawToken.trim();
  const verification = await verifyTelegramBotToken(trimmedToken);
  if (!verification.ok) {
    return verification;
  }

  const tgBot = verification.bot;
  const tgBotIdStr = String(tgBot.id);
  const encryptedToken = encryptBotToken(trimmedToken);
  const tokenFingerprint = computeTokenFingerprint(trimmedToken);
  const displayName =
    params.displayName?.trim().slice(0, 80) ||
    tgBot.firstName ||
    (tgBot.username ? `@${tgBot.username}` : `Bot ${tgBotIdStr}`);

  // Check if this bot is already registered by another owner
  const existing = await db
    .select()
    .from(connectedBots)
    .where(eq(connectedBots.telegramBotId, tgBotIdStr))
    .limit(1);

  if (existing.length > 0) {
    const owned = await actorOwnsBot(existing[0].id, params.actor);
    if (!owned) {
      return {
        ok: false,
        error:
          'This Telegram bot is already connected to another account. Only the registered owner or an admin can update it.',
      };
    }
  }

  const now = new Date();

  // Save with pending/starting state first — NEVER mark active until the 9-step activation confirms Telegram transport!
  let savedRow: typeof connectedBots.$inferSelect;
  if (existing.length > 0) {
    const [updated] = await db
      .update(connectedBots)
      .set({
        username: tgBot.username,
        firstName: tgBot.firstName,
        displayName,
        encryptedToken,
        tokenFingerprint,
        isActive: false,
        runtimeStatus: 'starting',
        healthStatus: 'pending',
        featureVersion: PLATFORM_VERSION,
        canJoinGroups: tgBot.canJoinGroups,
        canReadAllGroupMessages: tgBot.canReadAllGroupMessages,
        lastVerifiedAt: now,
        lastError: null,
        updatedAt: now,
      })
      .where(eq(connectedBots.id, existing[0].id))
      .returning();
    savedRow = updated;
  } else {
    const [inserted] = await db
      .insert(connectedBots)
      .values({
        telegramBotId: tgBotIdStr,
        username: tgBot.username,
        firstName: tgBot.firstName,
        displayName,
        encryptedToken,
        tokenFingerprint,
        isPrimary: false,
        isActive: false,
        runtimeMode: 'polling',
        runtimeStatus: 'starting',
        healthStatus: 'pending',
        featureVersion: PLATFORM_VERSION,
        canJoinGroups: tgBot.canJoinGroups,
        canReadAllGroupMessages: tgBot.canReadAllGroupMessages,
        ownerUid: params.actor.uid ?? null,
        ownerTelegramId: params.actor.telegramUserId ?? null,
        lastVerifiedAt: now,
      })
      .returning();
    savedRow = inserted;
  }

  await getOrCreateBotSettings(savedRow.id);

  // Ensure owner record exists and set active selection if actor has no active bot selected yet
  const actorBots = await listBotsForActor(params.actor);
  const hasActiveAlready = actorBots.some((b) => b.isSelectedActive && b.id !== savedRow.id);

  const ownerConds = [];
  if (params.actor.uid) ownerConds.push(eq(botOwners.userUid, params.actor.uid));
  if (params.actor.telegramUserId) {
    ownerConds.push(eq(botOwners.telegramUserId, params.actor.telegramUserId));
  }

  if (ownerConds.length > 0) {
    const existingOwner = await db
      .select()
      .from(botOwners)
      .where(and(eq(botOwners.botId, savedRow.id), or(...ownerConds)))
      .limit(1);

    if (existingOwner.length === 0) {
      await db.insert(botOwners).values({
        botId: savedRow.id,
        userUid: params.actor.uid ?? null,
        telegramUserId: params.actor.telegramUserId ?? null,
        role: 'owner',
        isActiveSelection: !hasActiveAlready,
      });
    } else if (!hasActiveAlready && !existingOwner[0].isActiveSelection) {
      await db
        .update(botOwners)
        .set({ isActiveSelection: true })
        .where(eq(botOwners.id, existingOwner[0].id));
    }
  }

  // Execute the full 9-step Automatic Clone Activation Pipeline (getMe, setMyCommands, webhook/polling, runtime start, /start verify)
  const runtimeMod = await import('./clone-runtime.ts');
  const rawActivation = await runtimeMod.runFullCloneActivationPipeline(
    savedRow.id,
    params.preferredMode || 'auto'
  );
  const activation = {
    ok: rawActivation.ok,
    active: rawActivation.ok && rawActivation.runtimeStatus === 'active',
    mode: (rawActivation.runtimeMode === 'webhook' ? 'webhook' : 'polling') as
      | 'polling'
      | 'webhook',
    steps: rawActivation.steps,
    error: rawActivation.error,
  };

  // Reload the final verified DB record (with true isActive, runtimeMode, runtimeStatus, healthStatus)
  const [finalRow] = await db
    .select()
    .from(connectedBots)
    .where(eq(connectedBots.id, savedRow.id))
    .limit(1);

  const liveSnap = runtimeMod.getCloneLiveRuntimeSnapshot(savedRow.id);

  await writeAuditLog({
    actorUid: params.actor.uid ?? null,
    actorEmail: params.actor.email ?? null,
    action: 'connected_bot_saved',
    targetType: 'connected_bot',
    targetId: String(savedRow.id),
    status: activation.active ? 'success' : 'error',
    details: {
      telegramBotId: tgBotIdStr,
      username: tgBot.username,
      tokenFingerprint,
      runtimeMode: activation.mode,
      active: activation.active,
      error: activation.error ?? null,
    },
  });

  return {
    ok: true,
    bot: toSafeBotDto(finalRow || savedRow, {
      isSelectedActive: !hasActiveAlready,
      pollerRunning: liveSnap.pollerRunning,
    }),
    activation,
  };
}

export async function syncConnectedBotCommandsRaw(rawToken: string): Promise<boolean> {
  const userCmds = getTelegramMenuCommandsForScope('user');
  const groupCmds = getTelegramMenuCommandsForScope('group');
  const groupAdminCmds = getTelegramMenuCommandsForScope('group_admin');
  const [r1, r2, r3] = await Promise.all([
    callCustomBotApi(rawToken, 'setMyCommands', {
      commands: userCmds,
      scope: { type: 'default' },
    }),
    callCustomBotApi(rawToken, 'setMyCommands', {
      commands: groupCmds,
      scope: { type: 'all_group_chats' },
    }),
    callCustomBotApi(rawToken, 'setMyCommands', {
      commands: groupAdminCmds,
      scope: { type: 'all_chat_administrators' },
    }),
  ]);
  return Boolean(r1.ok && r2.ok && r3.ok);
}

export async function setActiveBotForActor(
  botId: number,
  actor: BotActor
): Promise<{ ok: true; bot: SafeConnectedBotDto } | { ok: false; error: string }> {
  const allowed = await actorOwnsBot(botId, actor);
  if (!allowed) {
    return { ok: false, error: 'Bot not found or you do not have permission to select it.' };
  }

  const [botRow] = await db
    .select()
    .from(connectedBots)
    .where(eq(connectedBots.id, botId))
    .limit(1);
  if (!botRow) return { ok: false, error: 'Connected bot not found.' };

  const ownerConds = [];
  if (actor.uid) ownerConds.push(eq(botOwners.userUid, actor.uid));
  if (actor.telegramUserId) ownerConds.push(eq(botOwners.telegramUserId, actor.telegramUserId));

  if (ownerConds.length > 0) {
    await db
      .update(botOwners)
      .set({ isActiveSelection: false })
      .where(or(...ownerConds));

    const existing = await db
      .select()
      .from(botOwners)
      .where(and(eq(botOwners.botId, botId), or(...ownerConds)))
      .limit(1);

    if (existing.length > 0) {
      await db
        .update(botOwners)
        .set({ isActiveSelection: true })
        .where(eq(botOwners.id, existing[0].id));
    } else {
      await db.insert(botOwners).values({
        botId,
        userUid: actor.uid ?? null,
        telegramUserId: actor.telegramUserId ?? null,
        role: actor.isAdmin ? 'manager' : 'owner',
        isActiveSelection: true,
      });
    }
  }

  return { ok: true, bot: toSafeBotDto(botRow, { isSelectedActive: true }) };
}

export async function removeConnectedBotForActor(
  botId: number,
  actor: BotActor
): Promise<{ ok: true; removedUsername: string | null } | { ok: false; error: string }> {
  const allowed = await actorOwnsBot(botId, actor);
  if (!allowed) {
    return { ok: false, error: 'Bot not found or you do not have permission to remove it.' };
  }

  const [botRow] = await db
    .select()
    .from(connectedBots)
    .where(eq(connectedBots.id, botId))
    .limit(1);
  if (!botRow) return { ok: false, error: 'Connected bot not found.' };

  // Stop local polling runtime & clear Telegram webhook before removing DB row
  try {
    const runtimeMod = await import('./clone-runtime.ts');
    runtimeMod.stopLocalClonePoller(botId);
  } catch {
    // Ignore runtime stop error on delete
  }
  try {
    const rawToken = decryptBotToken(botRow.encryptedToken);
    await callCustomBotApi(rawToken, 'deleteWebhook', { drop_pending_updates: false });
  } catch {
    // Ignore webhook cleanup failure if token was already revoked
  }

  await db.delete(connectedBots).where(eq(connectedBots.id, botId));

  await writeAuditLog({
    actorUid: actor.uid ?? null,
    actorEmail: actor.email ?? null,
    action: 'connected_bot_removed',
    targetType: 'connected_bot',
    targetId: String(botId),
    status: 'success',
    details: { telegramBotId: botRow.telegramBotId, username: botRow.username },
  });

  return { ok: true, removedUsername: botRow.username };
}

export async function getBotDetailForActor(botId: number, actor: BotActor) {
  const allowed = await actorOwnsBot(botId, actor);
  if (!allowed) return null;

  const [botRow] = await db
    .select()
    .from(connectedBots)
    .where(eq(connectedBots.id, botId))
    .limit(1);
  if (!botRow) return null;

  const [settings, linkedGroups, linkedChannels, ownerSelection, userCountRows, recentLogs, runtimeMod] =
    await Promise.all([
      getOrCreateBotSettings(botId),
      db
        .select({
          linkId: botGroups.id,
          groupId: groups.id,
          telegramChatId: groups.telegramChatId,
          title: groups.title,
          username: groups.username,
          memberCount: groups.memberCount,
          allTimeScore: groups.allTimeScore,
          allTimeRank: groups.allTimeRank,
          botStatus: botGroups.botStatus,
          canPinMessages: botGroups.canPinMessages,
          canDeleteMessages: botGroups.canDeleteMessages,
          isAuthorized: botGroups.isAuthorized,
          lastSyncedAt: botGroups.lastSyncedAt,
        })
        .from(botGroups)
        .innerJoin(groups, eq(botGroups.groupId, groups.id))
        .where(eq(botGroups.botId, botId))
        .orderBy(desc(groups.allTimeScore)),
      db
        .select({
          linkId: botChannels.id,
          channelId: channels.id,
          telegramChatId: channels.telegramChatId,
          title: channels.title,
          username: channels.username,
          memberCount: channels.memberCount,
          botStatus: botChannels.botStatus,
          canPostMessages: botChannels.canPostMessages,
          canPinMessages: botChannels.canPinMessages,
          isAuthorized: botChannels.isAuthorized,
          lastSyncedAt: botChannels.lastSyncedAt,
        })
        .from(botChannels)
        .innerJoin(channels, eq(botChannels.channelId, channels.id))
        .where(eq(botChannels.botId, botId))
        .orderBy(desc(channels.memberCount)),
      (() => {
        const conds = [];
        if (actor.uid) conds.push(eq(botOwners.userUid, actor.uid));
        if (actor.telegramUserId) conds.push(eq(botOwners.telegramUserId, actor.telegramUserId));
        if (conds.length === 0) return Promise.resolve([]);
        return db
          .select()
          .from(botOwners)
          .where(and(eq(botOwners.botId, botId), or(...conds)))
          .limit(1);
      })(),
      db
        .select({ cnt: sql<number>`count(*)::int` })
        .from(botUsers)
        .where(eq(botUsers.botId, botId)),
      db
        .select()
        .from(botLogs)
        .where(eq(botLogs.botId, botId))
        .orderBy(desc(botLogs.createdAt))
        .limit(40),
      import('./clone-runtime.ts').catch(() => null),
    ]);

  const usersCount = Number(userCountRows[0]?.cnt ?? 0);
  const liveRuntime = runtimeMod?.getCloneLiveRuntimeSnapshot(botId) ?? {
    pollerRunning: false,
    isPollingNow: false,
    conflictCount: 0,
    networkErrorCount: 0,
    lastPollAt: null,
    lastError: null,
  };

  return {
    bot: toSafeBotDto(botRow, {
      isSelectedActive: Boolean(ownerSelection[0]?.isActiveSelection),
      groupsCount: linkedGroups.length,
      channelsCount: linkedChannels.length,
      usersCount,
      pollerRunning: liveRuntime.pollerRunning,
    }),
    liveRuntime,
    settings: {
      welcomeMessage: settings.welcomeMessage,
      broadcastFooter: settings.broadcastFooter,
      autoSyncCommands: settings.autoSyncCommands,
      rateLimitPerSec: settings.rateLimitPerSec,
      allowGroupBroadcast: settings.allowGroupBroadcast,
      allowChannelBroadcast: settings.allowChannelBroadcast,
      maintenanceEnabled: Boolean(settings.maintenanceEnabled),
      maintenanceMessage: settings.maintenanceMessage || '',
      enabledModules: normalizeCloneModules(settings.enabledModules),
      cloneAdminTelegramIds: Array.isArray(settings.cloneAdminTelegramIds)
        ? settings.cloneAdminTelegramIds.map((v) => String(v))
        : [],
      updatedAt: settings.updatedAt.toISOString(),
    },
    groups: linkedGroups.map((g) => ({
      ...g,
      allTimeScore: Number(g.allTimeScore),
      lastSyncedAt: g.lastSyncedAt ? g.lastSyncedAt.toISOString() : null,
    })),
    channels: linkedChannels.map((c) => ({
      ...c,
      lastSyncedAt: c.lastSyncedAt ? c.lastSyncedAt.toISOString() : null,
    })),
    logs: recentLogs.map((l) => ({
      id: l.id,
      level: l.level,
      event: l.event,
      message: l.message,
      details: l.details,
      createdAt: l.createdAt.toISOString(),
    })),
  };
}

export async function updateBotSettingsForActor(
  botId: number,
  updates: {
    displayName?: string;
    welcomeMessage?: string;
    broadcastFooter?: string;
    autoSyncCommands?: boolean;
    rateLimitPerSec?: number;
    allowGroupBroadcast?: boolean;
    allowChannelBroadcast?: boolean;
    maintenanceEnabled?: boolean;
    maintenanceMessage?: string;
    enabledModules?: Partial<CloneEnabledModules>;
    cloneAdminTelegramIds?: string[];
  },
  actor: BotActor
) {
  const allowed = await actorOwnsBot(botId, actor);
  if (!allowed) {
    return { ok: false as const, error: 'Permission denied for this connected bot.' };
  }

  const current = await getOrCreateBotSettings(botId);

  if (typeof updates.displayName === 'string' && updates.displayName.trim()) {
    await db
      .update(connectedBots)
      .set({ displayName: updates.displayName.trim().slice(0, 80), updatedAt: new Date() })
      .where(eq(connectedBots.id, botId));
  }

  const nextModules = updates.enabledModules
    ? normalizeCloneModules({
        ...normalizeCloneModules(current.enabledModules),
        ...updates.enabledModules,
      })
    : undefined;

  const nextAdminIds = Array.isArray(updates.cloneAdminTelegramIds)
    ? Array.from(
        new Set(
          updates.cloneAdminTelegramIds
            .map((id) => String(id).trim())
            .filter((id) => /^\d{5,20}$/.test(id))
        )
      ).slice(0, 50)
    : undefined;

  const [updated] = await db
    .update(botSettings)
    .set({
      ...(typeof updates.welcomeMessage === 'string'
        ? { welcomeMessage: updates.welcomeMessage.trim().slice(0, 1000) }
        : {}),
      ...(typeof updates.broadcastFooter === 'string'
        ? { broadcastFooter: updates.broadcastFooter.trim().slice(0, 300) }
        : {}),
      ...(typeof updates.autoSyncCommands === 'boolean'
        ? { autoSyncCommands: updates.autoSyncCommands }
        : {}),
      ...(typeof updates.rateLimitPerSec === 'number'
        ? { rateLimitPerSec: Math.max(1, Math.min(25, Math.round(updates.rateLimitPerSec))) }
        : {}),
      ...(typeof updates.allowGroupBroadcast === 'boolean'
        ? { allowGroupBroadcast: updates.allowGroupBroadcast }
        : {}),
      ...(typeof updates.allowChannelBroadcast === 'boolean'
        ? { allowChannelBroadcast: updates.allowChannelBroadcast }
        : {}),
      ...(typeof updates.maintenanceEnabled === 'boolean'
        ? { maintenanceEnabled: updates.maintenanceEnabled }
        : {}),
      ...(typeof updates.maintenanceMessage === 'string'
        ? { maintenanceMessage: updates.maintenanceMessage.trim().slice(0, 500) }
        : {}),
      ...(nextModules ? { enabledModules: nextModules } : {}),
      ...(nextAdminIds !== undefined ? { cloneAdminTelegramIds: nextAdminIds } : {}),
      updatedByUid: actor.uid && actor.uid.trim() ? actor.uid.trim() : null,
      updatedAt: new Date(),
    })
    .where(eq(botSettings.botId, botId))
    .returning();

  return { ok: true as const, settings: updated };
}

export async function checkBotHealthForActor(botId: number, actor: BotActor) {
  const allowed = await actorOwnsBot(botId, actor);
  if (!allowed) {
    return { ok: false as const, error: 'Permission denied for this connected bot.' };
  }

  const [botRow] = await db
    .select()
    .from(connectedBots)
    .where(eq(connectedBots.id, botId))
    .limit(1);
  if (!botRow) return { ok: false as const, error: 'Connected bot not found.' };

  let rawToken: string;
  try {
    rawToken = decryptBotToken(botRow.encryptedToken);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Unable to decrypt bot token.';
    await db
      .update(connectedBots)
      .set({ healthStatus: 'error', lastError: msg, updatedAt: new Date() })
      .where(eq(connectedBots.id, botId));
    return { ok: false as const, error: msg };
  }

  const [meRes, whRes] = await Promise.all([
    callCustomBotApi<{
      id: number;
      username?: string;
      first_name?: string;
      can_join_groups?: boolean;
      can_read_all_group_messages?: boolean;
    }>(rawToken, 'getMe'),
    callCustomBotApi<{
      url?: string;
      pending_update_count?: number;
      last_error_message?: string;
    }>(rawToken, 'getWebhookInfo'),
  ]);

  const now = new Date();
  if (!meRes.ok || !meRes.result) {
    const errText = meRes.description || 'Telegram getMe failed. Token may have been revoked.';
    await db
      .update(connectedBots)
      .set({
        healthStatus: 'error',
        lastError: errText,
        lastVerifiedAt: now,
        updatedAt: now,
      })
      .where(eq(connectedBots.id, botId));
    return { ok: false as const, error: errText };
  }

  const whUrl = whRes.ok && whRes.result?.url ? whRes.result.url : null;
  const whErr = whRes.ok && whRes.result?.last_error_message ? whRes.result.last_error_message : null;
  const healthStatus = whErr ? 'degraded' : 'healthy';

  const [updated] = await db
    .update(connectedBots)
    .set({
      username: meRes.result.username || botRow.username,
      firstName: meRes.result.first_name || botRow.firstName,
      canJoinGroups: Boolean(meRes.result.can_join_groups ?? botRow.canJoinGroups),
      canReadAllGroupMessages: Boolean(
        meRes.result.can_read_all_group_messages ?? botRow.canReadAllGroupMessages
      ),
      webhookUrl: whUrl,
      healthStatus,
      lastError: whErr,
      lastVerifiedAt: now,
      updatedAt: now,
    })
    .where(eq(connectedBots.id, botId))
    .returning();

  return {
    ok: true as const,
    bot: toSafeBotDto(updated),
    webhook: {
      url: whUrl,
      pendingUpdateCount: whRes.result?.pending_update_count ?? 0,
      lastErrorMessage: whErr,
    },
  };
}

export async function syncBotDestinationsForActor(botId: number, actor: BotActor) {
  const allowed = await actorOwnsBot(botId, actor);
  if (!allowed) {
    return { ok: false as const, error: 'Permission denied for this connected bot.' };
  }

  const [botRow] = await db
    .select()
    .from(connectedBots)
    .where(eq(connectedBots.id, botId))
    .limit(1);
  if (!botRow) return { ok: false as const, error: 'Connected bot not found.' };

  let rawToken: string;
  try {
    rawToken = decryptBotToken(botRow.encryptedToken);
  } catch (err) {
    return {
      ok: false as const,
      error: err instanceof Error ? err.message : 'Unable to decrypt bot token.',
    };
  }

  const botNumericId = Number(botRow.telegramBotId);
  if (!Number.isSafeInteger(botNumericId) || botNumericId <= 0) {
    return { ok: false as const, error: 'Connected bot Telegram ID is invalid.' };
  }

  // Check active groups & channels owned by actor (or all active if admin)
  const candidateGroups = actor.isAdmin
    ? await db.select().from(groups).where(eq(groups.isActive, true))
    : actor.uid
    ? await db
        .select()
        .from(groups)
        .where(and(eq(groups.isActive, true), eq(groups.registeredByUid, actor.uid)))
    : [];

  const candidateChannels = actor.isAdmin
    ? await db.select().from(channels).where(eq(channels.isActive, true))
    : actor.uid
    ? await db
        .select()
        .from(channels)
        .where(and(eq(channels.isActive, true), eq(channels.registeredByUid, actor.uid)))
    : [];

  let syncedGroups = 0;
  let syncedChannels = 0;
  const now = new Date();

  for (const g of candidateGroups) {
    const memberRes = await callCustomBotApi<{
      status?: string;
      can_pin_messages?: boolean;
      can_delete_messages?: boolean;
    }>(rawToken, 'getChatMember', {
      chat_id: g.telegramChatId,
      user_id: botNumericId,
    });

    const status = memberRes.ok ? memberRes.result?.status || 'left' : 'left';
    if (status === 'member' || status === 'administrator' || status === 'creator') {
      const canPin =
        status === 'creator' ||
        (status === 'administrator' && Boolean(memberRes.result?.can_pin_messages));
      const canDel =
        status === 'creator' ||
        (status === 'administrator' && Boolean(memberRes.result?.can_delete_messages));

      await db
        .insert(botGroups)
        .values({
          botId,
          groupId: g.id,
          botStatus: status,
          canPinMessages: canPin,
          canDeleteMessages: canDel,
          isAuthorized: true,
          lastSyncedAt: now,
        })
        .onConflictDoUpdate({
          target: [botGroups.botId, botGroups.groupId],
          set: {
            botStatus: status,
            canPinMessages: canPin,
            canDeleteMessages: canDel,
            isAuthorized: true,
            lastSyncedAt: now,
          },
        });
      syncedGroups += 1;
    } else {
      await db
        .delete(botGroups)
        .where(and(eq(botGroups.botId, botId), eq(botGroups.groupId, g.id)));
    }
  }

  for (const ch of candidateChannels) {
    const memberRes = await callCustomBotApi<{
      status?: string;
      can_post_messages?: boolean;
      can_pin_messages?: boolean;
    }>(rawToken, 'getChatMember', {
      chat_id: ch.telegramChatId,
      user_id: botNumericId,
    });

    const status = memberRes.ok ? memberRes.result?.status || 'left' : 'left';
    const canPost =
      status === 'creator' ||
      (status === 'administrator' && Boolean(memberRes.result?.can_post_messages));
    const canPin =
      status === 'creator' ||
      (status === 'administrator' && Boolean(memberRes.result?.can_pin_messages));

    if (status === 'administrator' || status === 'creator') {
      await db
        .insert(botChannels)
        .values({
          botId,
          channelId: ch.id,
          botStatus: status,
          canPostMessages: canPost,
          canPinMessages: canPin,
          isAuthorized: canPost,
          lastSyncedAt: now,
        })
        .onConflictDoUpdate({
          target: [botChannels.botId, botChannels.channelId],
          set: {
            botStatus: status,
            canPostMessages: canPost,
            canPinMessages: canPin,
            isAuthorized: canPost,
            lastSyncedAt: now,
          },
        });
      syncedChannels += 1;
    } else {
      await db
        .delete(botChannels)
        .where(and(eq(botChannels.botId, botId), eq(botChannels.channelId, ch.id)));
    }
  }

  return {
    ok: true as const,
    checkedGroups: candidateGroups.length,
    syncedGroups,
    checkedChannels: candidateChannels.length,
    syncedChannels,
  };
}

export async function sendBotScopedBroadcast(params: {
  botId: number;
  targetType: 'group' | 'channel';
  text: string;
  inlineButtons?: InlineUrlButton[][] | null;
  pinMessage?: boolean;
  dryRun?: boolean;
  actor: BotActor;
  source?: 'dashboard' | 'telegram';
}): Promise<
  | {
      ok: true;
      jobId: number;
      botUsername: string | null;
      totalRecipients: number;
      sentCount: number;
      failedCount: number;
      dryRun: boolean;
      results: Array<{
        title: string;
        chatId: string;
        status: string;
        messageId?: number;
        error?: string;
      }>;
    }
  | { ok: false; error: string }
> {
  const allowed = await actorOwnsBot(params.botId, params.actor);
  if (!allowed) {
    return { ok: false, error: 'You do not have permission to broadcast with this connected bot.' };
  }

  const trimmedText = params.text.trim();
  if (!trimmedText) {
    return { ok: false, error: 'Broadcast message text is required.' };
  }

  const btnCheck = validateInlineButtons(params.inlineButtons ?? null);
  if (!btnCheck.ok) {
    return { ok: false, error: btnCheck.error };
  }

  const [botRow] = await db
    .select()
    .from(connectedBots)
    .where(eq(connectedBots.id, params.botId))
    .limit(1);
  if (!botRow || !botRow.isActive) {
    return { ok: false, error: 'Connected bot is not active.' };
  }

  const settings = await getOrCreateBotSettings(botRow.id);
  if (params.targetType === 'group' && !settings.allowGroupBroadcast) {
    return { ok: false, error: 'Group broadcasts are disabled in this bot’s settings.' };
  }
  if (params.targetType === 'channel' && !settings.allowChannelBroadcast) {
    return { ok: false, error: 'Channel broadcasts are disabled in this bot’s settings.' };
  }

  let rawToken: string;
  try {
    rawToken = decryptBotToken(botRow.encryptedToken);
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to decrypt stored bot token.',
    };
  }

  // Load verified destinations for this bot
  const destinations: Array<{
    destinationId: number;
    telegramChatId: string;
    title: string;
    canPin: boolean;
    canPost: boolean;
  }> = [];

  if (params.targetType === 'group') {
    const rows = await db
      .select({
        destinationId: groups.id,
        telegramChatId: groups.telegramChatId,
        title: groups.title,
        canPin: botGroups.canPinMessages,
      })
      .from(botGroups)
      .innerJoin(groups, eq(botGroups.groupId, groups.id))
      .where(
        and(
          eq(botGroups.botId, botRow.id),
          eq(botGroups.isAuthorized, true),
          eq(groups.isActive, true)
        )
      );
    for (const r of rows) {
      destinations.push({ ...r, canPost: true });
    }
  } else {
    const rows = await db
      .select({
        destinationId: channels.id,
        telegramChatId: channels.telegramChatId,
        title: channels.title,
        canPin: botChannels.canPinMessages,
        canPost: botChannels.canPostMessages,
      })
      .from(botChannels)
      .innerJoin(channels, eq(botChannels.channelId, channels.id))
      .where(
        and(
          eq(botChannels.botId, botRow.id),
          eq(botChannels.isAuthorized, true),
          eq(botChannels.canPostMessages, true),
          eq(channels.isActive, true)
        )
      );
    for (const r of rows) {
      destinations.push(r);
    }
  }

  if (destinations.length === 0) {
    return {
      ok: false,
      error: `No verified ${params.targetType}s are authorized for @${botRow.username || botRow.displayName} yet. Add the bot to your ${params.targetType}s and run Sync Destinations first.`,
    };
  }

  const finalBody = settings.broadcastFooter
    ? `${trimmedText}\n\n${settings.broadcastFooter}`
    : trimmedText;

  const isDryRun = Boolean(params.dryRun);
  const now = new Date();

  // Persist job record in broadcast_jobs
  const [job] = await db
    .insert(broadcastJobs)
    .values({
      title: `[Bot @${botRow.username || botRow.displayName}] ${params.targetType === 'group' ? 'Group' : 'Channel'} Broadcast`,
      targetType: params.targetType,
      selectionMode: 'all',
      messageType: 'text',
      textContent: finalBody,
      inlineButtons: btnCheck.buttons ?? null,
      pinMessage: Boolean(params.pinMessage),
      dryRun: isDryRun,
      status: 'running',
      totalRecipients: destinations.length,
      startedAt: now,
      createdByUid: params.actor.uid && params.actor.uid.trim() ? params.actor.uid.trim() : null,
      createdByTelegramId: params.actor.telegramUserId ?? null,
      source: params.source ?? 'dashboard',
    })
    .returning();

  const replyMarkup =
    btnCheck.buttons && btnCheck.buttons.length > 0
      ? { inline_keyboard: btnCheck.buttons }
      : undefined;

  let sentCount = 0;
  let failedCount = 0;
  const results: Array<{
    title: string;
    chatId: string;
    status: string;
    messageId?: number;
    error?: string;
  }> = [];

  const minDelayMs = Math.max(50, Math.ceil(1000 / Math.max(1, settings.rateLimitPerSec)));

  for (let i = 0; i < destinations.length; i++) {
    const dest = destinations[i];
    const [rec] = await db
      .insert(broadcastRecipients)
      .values({
        jobId: job.id,
        destinationType: params.targetType,
        destinationId: dest.destinationId,
        telegramChatId: dest.telegramChatId,
        destinationTitle: dest.title,
        status: isDryRun ? 'dry_run_ok' : 'sending',
      })
      .returning();

    if (isDryRun) {
      sentCount += 1;
      results.push({
        title: dest.title,
        chatId: dest.telegramChatId,
        status: 'dry_run_ok',
      });
      continue;
    }

    let sendRes = await callCustomBotApi<{ message_id?: number }>(rawToken, 'sendMessage', {
      chat_id: dest.telegramChatId,
      text: finalBody,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
      ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
    });

    // Respect Telegram 429 retry_after once
    if (!sendRes.ok && sendRes.error_code === 429 && sendRes.parameters?.retry_after) {
      const waitSec = Math.min(sendRes.parameters.retry_after, 15);
      await new Promise((resolve) => setTimeout(resolve, waitSec * 1000));
      sendRes = await callCustomBotApi<{ message_id?: number }>(rawToken, 'sendMessage', {
        chat_id: dest.telegramChatId,
        text: finalBody,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
        ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
      });
    }

    if (sendRes.ok && typeof sendRes.result?.message_id === 'number') {
      sentCount += 1;
      let pinned = false;
      let pinError: string | null = null;
      if (params.pinMessage && dest.canPin) {
        const pinRes = await callCustomBotApi(rawToken, 'pinChatMessage', {
          chat_id: dest.telegramChatId,
          message_id: sendRes.result.message_id,
          disable_notification: true,
        });
        pinned = Boolean(pinRes.ok);
        if (!pinRes.ok) pinError = pinRes.description || 'Pin rejected by Telegram.';
      }
      await db
        .update(broadcastRecipients)
        .set({
          status: 'sent',
          telegramMessageId: sendRes.result.message_id,
          pinned,
          pinError,
          sentAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(broadcastRecipients.id, rec.id));

      results.push({
        title: dest.title,
        chatId: dest.telegramChatId,
        status: 'sent',
        messageId: sendRes.result.message_id,
      });
    } else {
      failedCount += 1;
      const errMsg = sendRes.description || 'Telegram delivery failed.';
      await db
        .update(broadcastRecipients)
        .set({
          status: 'failed',
          errorCode: sendRes.error_code ?? null,
          errorMessage: errMsg,
          updatedAt: new Date(),
        })
        .where(eq(broadcastRecipients.id, rec.id));

      await db.insert(broadcastLogs).values({
        jobId: job.id,
        recipientId: rec.id,
        telegramChatId: dest.telegramChatId,
        level: 'error',
        event: 'bot_delivery_failed',
        message: errMsg,
        details: { botId: botRow.id, errorCode: sendRes.error_code ?? null },
      });

      results.push({
        title: dest.title,
        chatId: dest.telegramChatId,
        status: 'failed',
        error: errMsg,
      });
    }

    if (i < destinations.length - 1) {
      await new Promise((resolve) => setTimeout(resolve, minDelayMs));
    }
  }

  await db
    .update(broadcastJobs)
    .set({
      status: failedCount === destinations.length && !isDryRun ? 'failed' : 'completed',
      sentCount,
      failedCount,
      completedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(broadcastJobs.id, job.id));

  if (!isDryRun) {
    await db
      .update(connectedBots)
      .set({
        totalBroadcasts: sql`${connectedBots.totalBroadcasts} + 1`,
        totalDeliveries: sql`${connectedBots.totalDeliveries} + ${sentCount}`,
        updatedAt: new Date(),
      })
      .where(eq(connectedBots.id, botRow.id));
  }

  return {
    ok: true,
    jobId: job.id,
    botUsername: botRow.username,
    totalRecipients: destinations.length,
    sentCount,
    failedCount,
    dryRun: isDryRun,
    results,
  };
}

// ============================================================
// 12 Multi-Bot Clone Telegram Commands Handler
// /addbot /mybots /clones /cloneinfo /setclone /removeclone
// /clonehelp /clonestats /clonerank /clonebroadcast
// /clonegbroadcast /clonecbroadcast
// ============================================================

export async function handleCloneBotCommand(params: {
  updateId: number;
  command: string;
  rawArgsText: string;
  args: string[];
  message: BroadcastCommandMessage;
}): Promise<{
  handled: boolean;
  failed?: boolean;
  reason: string;
  command: string;
  replyMessageId?: number;
}> {
  const { updateId, command, rawArgsText, args, message } = params;
  const chatId = message.chat.id;
  const isPrivateChat = message.chat.type === 'private';
  const replyToId = !isPrivateChat ? message.message_id : undefined;

  const actorCtx = await getTelegramActorContext(message.from?.id, message.from?.username);
  const botActor: BotActor = {
    uid: actorCtx.profileUid,
    email: actorCtx.profileEmail,
    telegramUserId: message.from?.id ? String(message.from.id) : null,
    isAdmin: actorCtx.isAdmin,
  };

  let replyText = '';
  let replyMarkup: Record<string, unknown> | undefined;
  const webUrl = getPublicWebsiteUrl();

  try {
    switch (command) {
      case 'clonehelp': {
        replyText = [
          '<b>Multi-Bot Clone Manager — Guide &amp; Commands</b>',
          '',
          '<i>Important:</i> Telegram does not allow automatically cloning third-party bots. Create your own bot through <b>@BotFather</b> (<code>/newbot</code>), copy its token, and connect it securely in a <b>private DM</b>.',
          '',
          '<b>Available Multi-Bot Commands:</b>',
          '• <code>/addbot &lt;bot_token&gt;</code> — Verify via getMe &amp; securely connect your bot (DM only)',
          '• <code>/mybots</code> or <code>/clones</code> — List your connected bots &amp; active selection',
          '• <code>/setclone &lt;id_or_@username&gt;</code> — Switch your active connected bot',
          '• <code>/cloneinfo [id_or_@username]</code> — Inspect bot health, permissions &amp; counts',
          '• <code>/clonestats [id_or_@username]</code> — View broadcasts, deliveries &amp; destinations',
          '• <code>/clonerank [id_or_@username]</code> — View leaderboard for groups managed by this bot',
          '• <code>/clonebroadcast</code> — Open clone broadcast usage &amp; status',
          '• <code>/clonegbroadcast &lt;text&gt; [--dry-run] [--pin]</code> — Broadcast to active bot’s groups',
          '• <code>/clonecbroadcast &lt;text&gt; [--dry-run] [--pin]</code> — Broadcast to active bot’s channels',
          '• <code>/removeclone &lt;id_or_@username&gt;</code> — Disconnect &amp; delete stored encrypted token',
        ].join('\n');
        if (webUrl) {
          replyMarkup = {
            inline_keyboard: [[{ text: 'Open Multi-Bot Manager', url: `${webUrl}/bots` }]],
          };
        }
        break;
      }

      case 'deploy': {
        if (!isPrivateChat) {
          if (args[0] && TOKEN_FORMAT_REGEX.test(args[0].trim())) {
            await deleteTelegramMessage({ chatId, messageId: message.message_id }).catch(() => {});
          }
          const botHandle = (process.env.BOT_USERNAME || 'cchatfightbot').replace(/^@/, '');
          replyText = [
            '<b>˹ᴅᴇᴘʟᴏʏ ʏᴏᴜʀ ᴏᴡɴ ʙᴏᴛ˼</b>',
            '━━━━━━━━━━━━━━━━━━━━',
            '❖ <i>ɴᴇᴠᴇʀ sᴇɴᴅ ᴀ ʙᴏᴛ ᴛᴏᴋᴇɴ ɪɴ ᴀ ᴘᴜʙʟɪᴄ ɢʀᴏᴜᴘ.</i>',
            '❖ ᴏᴘᴇɴ ᴘʀɪᴠᴀᴛᴇ ᴅᴍ ᴀɴᴅ sᴇɴᴅ <code>/deploy &lt;bot_token&gt;</code> ᴛᴏ ᴠᴇʀɪғʏ &amp; ʟᴀᴜɴᴄʜ ʏᴏᴜʀ ʀᴇᴀʟ ᴄʟᴏɴᴇ ʙᴏᴛ.',
            '❖ ᴀʟʟ ᴛᴏᴋᴇɴs ᴀʀᴇ ᴠᴇʀɪғɪᴇᴅ ᴠɪᴀ ᴛᴇʟᴇɢʀᴀᴍ <code>getMe</code> &amp; ᴇɴᴄʀʏᴘᴛᴇᴅ sᴇʀᴠᴇʀ-sɪᴅᴇ (AES-256-GCM).',
          ].join('\n');
          replyMarkup = {
            inline_keyboard: [
              [{ text: '⚔️ Deploy in Private DM', url: `https://t.me/${botHandle}?start=deploy` }],
              ...(webUrl ? [[{ text: 'Open Clone Manager', url: `${webUrl}/bots` }]] : []),
            ],
          };
          break;
        }
        if (!rawArgsText.trim()) {
          const existingBots = await listBotsForActor(botActor).catch(() => []);
          replyText = [
            '<b>˹ᴋʀɪsʜ ʙᴏᴛ ᴅᴇᴘʟᴏʏ &amp; ʜᴏsᴛɪɴɢ˼</b>',
            '━━━━━━━━━━━━━━━━━━━━',
            `❖ ʏᴏᴜʀ ʟɪᴠᴇ ᴄʟᴏɴᴇ ʙᴏᴛs: <b>${existingBots.length}</b>`,
            '',
            '<b>ʜᴏᴡ ᴛᴏ ᴅᴇᴘʟᴏʏ ʏᴏᴜʀ ᴏᴡɴ ʀᴇᴀʟ ʙᴏᴛ:</b>',
            '1. Open <b>@BotFather</b> → send <code>/newbot</code>',
            '2. Copy your HTTP API bot token',
            '3. Send here in DM: <code>/deploy &lt;bot_token&gt;</code>',
            '',
            '❖ <code>/mybots</code> — ʟɪsᴛ &amp; ᴍᴀɴᴀɢᴇ ʏᴏᴜʀ ᴄʟᴏɴᴇ ʙᴏᴛs',
            '❖ <code>/clonestatus</code> — ʟɪᴠᴇ ʀᴜɴᴛɪᴍᴇ &amp; ʜᴇᴀʟᴛʜ',
            '❖ <code>/removeclone &lt;id&gt;</code> — ᴅɪsᴄᴏɴɴᴇᴄᴛ &amp; ᴡɪᴘᴇ ᴛᴏᴋᴇɴ',
            '',
            '<i>Real Telegram Bot API hosting — zero fake or demo bots. Tokens are encrypted with AES-256-GCM.</i>',
          ].join('\n');
          if (webUrl) {
            replyMarkup = {
              inline_keyboard: [[{ text: 'Open Clone Manager', url: `${webUrl}/bots` }]],
            };
          }
          break;
        }
        // Real token provided in private DM → falls through to real addbot verification & activation
      }
      // falls through to clonebot/addbot when token provided
      case 'clonebot':
        if (!rawArgsText.trim()) {
          replyText = [
            '<b>KRISH GROUP RANKING PRO — Clone Bot Studio</b>',
            '',
            '• <code>/deploy &lt;bot_token&gt;</code> / <code>/addbot &lt;bot_token&gt;</code> — Connect a new @BotFather bot (Private DM only)',
            '• <code>/clonestatus [bot_id]</code> — Check live runtime, health &amp; delivery status',
            '• <code>/mybots</code> · <code>/clones</code> — List all connected bots',
            '• <code>/setclone &lt;id|@user&gt;</code> · <code>/removeclone &lt;id|@user&gt;</code>',
          ].join('\n');
          break;
        }
      // falls through to addbot when token provided
      case 'addbot': {
        // Security: NEVER accept bot tokens in public group chats
        if (!isPrivateChat) {
          await deleteTelegramMessage({ chatId, messageId: message.message_id }).catch(() => {});
          replyText = [
            '<b>Security Notice — Private DM Required</b>',
            'Never paste a Telegram bot token inside a group chat. Send <code>/addbot &lt;your_bot_token&gt;</code> in a <b>private direct message</b> with this bot (or connect it on the web dashboard).',
            '<i>If you pasted a live token publicly, regenerate it immediately in @BotFather using /revoke.</i>',
          ].join('\n');
          break;
        }

        const rawToken = (args[0] || '').trim();
        if (!rawToken) {
          replyText = [
            '<b>Connect Your Own Telegram Bot</b>',
            '',
            '1. Open <b>@BotFather</b> and run <code>/newbot</code> (or pick an existing bot you own).',
            '2. Copy the HTTP API token provided by @BotFather.',
            '3. Send: <code>/addbot 123456789:ABCdef...</code> in this private chat.',
            '',
            '<i>Tokens are verified with Telegram getMe and encrypted server-side (AES-256-GCM). They are never displayed or shared.</i>',
          ].join('\n');
          break;
        }

        const customName = args.slice(1).join(' ').trim() || undefined;
        const result = await connectUserBot({
          rawToken,
          displayName: customName,
          actor: botActor,
        });

        if (!result.ok) {
          replyText = `<b>Bot Verification Failed</b>\n${escapeHtml(result.error)}`;
        } else {
          const b = result.bot;
          const act = result.activation;
          const passedSteps = act.steps.filter((s) => s.status === 'passed').length;
          replyText = [
            act.active
              ? '<b>Clone Bot Activated &amp; Live on Telegram</b>'
              : '<b>Clone Registered — Activation Needs Attention</b>',
            '',
            `• Bot ID: <b>#${b.id}</b> (Telegram ID: <code>${escapeHtml(b.telegramBotId)}</code>)`,
            `• Name: <b>${escapeHtml(b.displayName)}</b>${b.username ? ` (@${escapeHtml(b.username)})` : ''}`,
            `• Runtime: <b>${escapeHtml(b.runtimeMode.toUpperCase())}</b> · Status: <b>${escapeHtml(b.runtimeStatus.toUpperCase())}</b>`,
            `• Activation Checks: <b>${passedSteps}/${act.steps.length} passed</b> · Engine: <b>v${escapeHtml(b.featureVersion)}</b>`,
            act.error ? `• Error: <code>${escapeHtml(act.error)}</code>` : '',
            '',
            act.active
              ? `<i>Ready!</i> Open ${b.username ? `@${escapeHtml(b.username)}` : 'your clone bot'} and send <code>/start</code> — it runs the full shared KRISH GROUP RANKING PRO engine automatically.`
              : '<i>This clone was NOT marked Active because Telegram connection verification did not complete. Check the Clone Manager for step details and retry Start Clone.</i>',
          ]
            .filter(Boolean)
            .join('\n');
          if (webUrl) {
            replyMarkup = {
              inline_keyboard: [[{ text: 'Open Clone Manager', url: `${webUrl}/bots` }]],
            };
          }
        }
        break;
      }

      case 'mybots':
      case 'clones': {
        const bots = await listBotsForActor(botActor);
        if (bots.length === 0) {
          replyText = [
            '<b>Connected Bots (0)</b>',
            '',
            'You have not connected any custom Telegram bots yet.',
            'Create a bot in <b>@BotFather</b> and connect it in private DM with <code>/addbot &lt;token&gt;</code> or via the Multi-Bot Manager page.',
          ].join('\n');
        } else {
          const lines = [`<b>Your Connected Telegram Bots (${bots.length})</b>`, ''];
          for (const b of bots) {
            const activeBadge = b.isSelectedActive ? ' [ACTIVE]' : '';
            const handle = b.username ? `@${escapeHtml(b.username)}` : `ID ${b.telegramBotId}`;
            lines.push(
              `• <b>#${b.id}</b> ${escapeHtml(b.displayName)} (${handle})${activeBadge}\n  Health: <b>${escapeHtml(b.healthStatus)}</b> · Groups: <b>${b.groupsCount}</b> · Channels: <b>${b.channelsCount}</b> · Deliveries: <b>${b.totalDeliveries}</b>`
            );
          }
          lines.push('');
          lines.push('Use <code>/setclone &lt;id_or_@user&gt;</code> to switch active bot or <code>/cloneinfo</code>.');
          replyText = lines.join('\n');
        }
        if (webUrl) {
          replyMarkup = {
            inline_keyboard: [[{ text: 'Open Multi-Bot Manager', url: `${webUrl}/bots` }]],
          };
        }
        break;
      }

      case 'setclone': {
        const query = (args[0] || '').trim().replace(/^@/, '').toLowerCase();
        if (!query) {
          replyText =
            '<b>Usage:</b> <code>/setclone &lt;bot_id_or_@username&gt;</code>\nRun <code>/mybots</code> to list your connected bots.';
          break;
        }
        const bots = await listBotsForActor(botActor);
        const match = bots.find(
          (b) =>
            String(b.id) === query ||
            b.telegramBotId === query ||
            (b.username && b.username.toLowerCase() === query)
        );
        if (!match) {
          replyText = `<b>Bot Not Found</b>\nNo connected bot owned by your account matched <code>${escapeHtml(args[0])}</code>.`;
          break;
        }
        const res = await setActiveBotForActor(match.id, botActor);
        replyText = res.ok
          ? `<b>Active Bot Updated</b>\n<b>#${res.bot.id} ${escapeHtml(res.bot.displayName)}</b>${res.bot.username ? ` (@${escapeHtml(res.bot.username)})` : ''} is now your active bot for <code>/clonestats</code>, <code>/clonerank</code>, and clone broadcasts.`
          : `<b>Unable to Switch Bot</b>\n${escapeHtml(res.error)}`;
        break;
      }

      case 'removeclone': {
        const query = (args[0] || '').trim().replace(/^@/, '').toLowerCase();
        if (!query) {
          replyText =
            '<b>Usage:</b> <code>/removeclone &lt;bot_id_or_@username&gt;</code>\nDisconnects your bot and permanently deletes its encrypted token from the server.';
          break;
        }
        const bots = await listBotsForActor(botActor);
        const match = bots.find(
          (b) =>
            String(b.id) === query ||
            b.telegramBotId === query ||
            (b.username && b.username.toLowerCase() === query)
        );
        if (!match) {
          replyText = `<b>Bot Not Found</b>\nNo connected bot owned by your account matched <code>${escapeHtml(args[0])}</code>.`;
          break;
        }
        const res = await removeConnectedBotForActor(match.id, botActor);
        replyText = res.ok
          ? `<b>Connected Bot Removed</b>\nBot <b>#${match.id}</b>${res.removedUsername ? ` (@${escapeHtml(res.removedUsername)})` : ''} and its encrypted token have been permanently deleted.`
          : `<b>Removal Failed</b>\n${escapeHtml(res.error)}`;
        break;
      }

      case 'cloneinfo':
      case 'clonestatus':
      case 'clonestats': {
        const bots = await listBotsForActor(botActor);
        const query = (args[0] || '').trim().replace(/^@/, '').toLowerCase();
        const target = query
          ? bots.find(
              (b) =>
                String(b.id) === query ||
                b.telegramBotId === query ||
                (b.username && b.username.toLowerCase() === query)
            )
          : bots.find((b) => b.isSelectedActive) || bots[0];

        if (!target) {
          replyText =
            '<b>No Connected Bot Selected</b>\nConnect your first bot via <code>/addbot &lt;token&gt;</code> in private DM or open the Multi-Bot Manager on the website.';
          break;
        }

        const detail = await getBotDetailForActor(target.id, botActor);
        if (!detail) {
          replyText = '<b>Bot Details Unavailable</b>';
          break;
        }

        if (command === 'cloneinfo' || command === 'clonestatus') {
          replyText = [
            `<b>Bot Profile — ${escapeHtml(detail.bot.displayName)}</b>`,
            '',
            `• Internal ID: <b>#${detail.bot.id}</b> · Telegram ID: <code>${escapeHtml(detail.bot.telegramBotId)}</code>`,
            `• Username: ${detail.bot.username ? `@${escapeHtml(detail.bot.username)}` : '<i>None</i>'}`,
            `• Health Status: <b>${escapeHtml(detail.bot.healthStatus.toUpperCase())}</b>`,
            `• Can Join Groups: <b>${detail.bot.canJoinGroups ? 'Yes' : 'No'}</b> · Read All Messages: <b>${detail.bot.canReadAllGroupMessages ? 'Yes' : 'Privacy Mode On'}</b>`,
            `• Group Broadcast: <b>${detail.settings.allowGroupBroadcast ? 'Enabled' : 'Disabled'}</b> · Channel Broadcast: <b>${detail.settings.allowChannelBroadcast ? 'Enabled' : 'Disabled'}</b>`,
            `• Rate Limit: <b>${detail.settings.rateLimitPerSec} msg/sec</b>`,
            `• Token Fingerprint: <code>${escapeHtml(detail.bot.tokenFingerprint)}</code> (token encrypted server-side)`,
            detail.bot.lastVerifiedAt
              ? `• Last Verified: <code>${detail.bot.lastVerifiedAt.replace('T', ' ').slice(0, 19)} UTC</code>`
              : '',
          ]
            .filter(Boolean)
            .join('\n');
        } else {
          const totalGroupMembers = detail.groups.reduce((s, g) => s + g.memberCount, 0);
          const totalChannelSubs = detail.channels.reduce((s, c) => s + c.memberCount, 0);
          replyText = [
            `<b>Bot Statistics — ${escapeHtml(detail.bot.displayName)}</b>`,
            '',
            `• Verified Bot Groups: <b>${detail.groups.length}</b> (${totalGroupMembers.toLocaleString()} members)`,
            `• Verified Bot Channels: <b>${detail.channels.length}</b> (${totalChannelSubs.toLocaleString()} subscribers)`,
            `• Total Broadcast Runs: <b>${detail.bot.totalBroadcasts}</b>`,
            `• Successful Deliveries: <b>${detail.bot.totalDeliveries}</b>`,
            `• Health: <b>${escapeHtml(detail.bot.healthStatus.toUpperCase())}</b>`,
          ].join('\n');
        }
        break;
      }

      case 'clonerank': {
        const bots = await listBotsForActor(botActor);
        const query = (args[0] || '').trim().replace(/^@/, '').toLowerCase();
        const target = query
          ? bots.find(
              (b) =>
                String(b.id) === query ||
                b.telegramBotId === query ||
                (b.username && b.username.toLowerCase() === query)
            )
          : bots.find((b) => b.isSelectedActive) || bots[0];

        if (!target) {
          replyText =
            '<b>Bot-Specific Ranking</b>\nNo connected bot found. Use <code>/addbot &lt;token&gt;</code> in private DM to connect your bot.';
          break;
        }

        const detail = await getBotDetailForActor(target.id, botActor);
        if (!detail || detail.groups.length === 0) {
          replyText = [
            `<b>Bot Ranking — ${escapeHtml(target.displayName)}</b>`,
            '',
            'No verified groups are linked to this bot yet. Add the bot to your groups and run <b>Sync Destinations</b> in the Multi-Bot Manager.',
          ].join('\n');
          break;
        }

        const lines = [
          `<b>Bot-Specific Group Ranking — ${escapeHtml(detail.bot.displayName)}</b>`,
          '',
        ];
        detail.groups.slice(0, 10).forEach((g, idx) => {
          const globalLabel = g.allTimeRank ? `Global #${g.allTimeRank}` : 'Unranked';
          lines.push(
            `<b>#${idx + 1}</b> ${escapeHtml(g.title)} — <b>${g.allTimeScore.toFixed(1)} pts</b> (${g.memberCount.toLocaleString()} members · ${globalLabel})`
          );
        });
        replyText = lines.join('\n');
        break;
      }

      case 'clonebroadcast': {
        const activeBot = await getActiveSelectedBotForActor(botActor);
        if (!activeBot) {
          replyText =
            '<b>Clone Broadcast</b>\nNo connected bot selected yet. Connect a bot with <code>/addbot &lt;token&gt;</code> in private DM first.';
          break;
        }
        replyText = [
          `<b>Clone Broadcast — Active Bot: ${escapeHtml(activeBot.displayName)}</b>`,
          '',
          `• Authorized Groups: <b>${activeBot.groupsCount}</b>`,
          `• Authorized Channels: <b>${activeBot.channelsCount}</b>`,
          '',
          '<b>Commands:</b>',
          '• <code>/clonegbroadcast &lt;message&gt; [--dry-run] [--pin] [| Button :: https://url]</code>',
          '• <code>/clonecbroadcast &lt;message&gt; [--dry-run] [--pin] [| Button :: https://url]</code>',
          '',
          '<i>Only verified authorized groups and channels connected to this bot will receive messages. Bulk unsolicited DMs are blocked.</i>',
        ].join('\n');
        if (webUrl) {
          replyMarkup = {
            inline_keyboard: [[{ text: 'Open Multi-Bot Broadcast UI', url: `${webUrl}/bots` }]],
          };
        }
        break;
      }

      case 'clonegbroadcast':
      case 'clonecbroadcast': {
        const activeBot = await getActiveSelectedBotForActor(botActor);
        if (!activeBot) {
          replyText =
            '<b>No Active Connected Bot</b>\nConnect a bot via <code>/addbot &lt;token&gt;</code> in private DM and select it with <code>/setclone</code>.';
          break;
        }

        const targetType = command === 'clonegbroadcast' ? 'group' : 'channel';
        const parsedPayload = parseBroadcastCommandPayload(rawArgsText);
        if (parsedPayload.parseError) {
          replyText = `<b>Broadcast Syntax Error</b>\n${escapeHtml(parsedPayload.parseError)}`;
          break;
        }
        if (!parsedPayload.text) {
          replyText = `<b>Usage:</b> <code>/${command} &lt;message&gt; [--dry-run] [--pin] [| Button :: https://example.com]</code>`;
          break;
        }

        const result = await sendBotScopedBroadcast({
          botId: activeBot.id,
          targetType,
          text: parsedPayload.text,
          inlineButtons: parsedPayload.buttons,
          pinMessage: parsedPayload.pinMessage,
          dryRun: parsedPayload.dryRun,
          actor: botActor,
          source: 'telegram',
        });

        if (!result.ok) {
          replyText = `<b>Clone Broadcast Failed</b>\n${escapeHtml(result.error)}`;
        } else {
          replyText = [
            `<b>Clone ${targetType === 'group' ? 'Group' : 'Channel'} Broadcast ${result.dryRun ? '(Dry Run)' : 'Completed'}</b>`,
            '',
            `• Bot: <b>${escapeHtml(activeBot.displayName)}</b>${result.botUsername ? ` (@${escapeHtml(result.botUsername)})` : ''}`,
            `• Job ID: <b>#${result.jobId}</b>`,
            `• Recipients: <b>${result.totalRecipients}</b> · Delivered/Validated: <b>${result.sentCount}</b> · Failed: <b>${result.failedCount}</b>`,
          ].join('\n');
        }
        break;
      }

      default:
        return { handled: false, reason: 'unknown_clone_command', command };
    }
  } catch (err) {
    console.error(`[Multi-Bot Command Error] /${command} update_id=${updateId}:`, err);
    return {
      handled: false,
      failed: true,
      reason: 'clone_command_exception',
      command,
    };
  }

  const sent = await sendTelegramMessage({
    chatId,
    text: replyText,
    parseMode: 'HTML',
    replyToMessageId: replyToId,
    replyMarkup,
  });

  if (!sent.ok) {
    return {
      handled: false,
      failed: sent.errorCode !== 403 && sent.errorCode !== 400,
      reason: `telegram_send_failed:${sent.error}`,
      command,
    };
  }

  await writeAuditLog({
    actorUid: actorCtx.profileUid ?? null,
    actorEmail: actorCtx.profileEmail ?? null,
    action: `telegram_clone_command_${command}`,
    targetType: 'telegram_update',
    targetId: String(updateId),
    status: 'success',
    details: {
      command,
      chatId: String(chatId),
      replyMessageId: sent.messageId,
    },
  });

  return {
    handled: true,
    reason: `clone_command_replied:${command}`,
    command,
    replyMessageId: sent.messageId,
  };
}
