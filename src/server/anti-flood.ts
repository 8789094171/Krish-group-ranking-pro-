import { and, desc, eq, gt, lte, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  commandFloodBlocks,
  commandFloodEvents,
  commandFloodWindows,
  groupFloodConfigs,
  groups,
  telegramUsers,
} from '../db/schema.ts';
import { isAuthorizedTelegramAdmin } from './broadcast.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import { isBotOwner } from './group-removal-system.ts';
import { isMemberUnlimited } from './member-access-control.ts';
import { logModerationAction, updateGroupMessagePolicy } from './message-retention.ts';
import { getOrCreateGroupSettings, updateGroupSettings } from './platform.ts';
import { isTelegramChatAdministrator, sendTelegramMessage } from './telegram.ts';
import type { BroadcastCommandMessage } from './broadcast-commands.ts';
import { getGroupProtectionConfig } from './advanced-protection-system.ts';

export const ANTI_FLOOD_COMMAND_NAMES = new Set<string>([
  'antiflood',
  'setflood',
  'setfloodtime',
  'floodstatus',
  'spamusers',
  'floodstats',
  'clearspam',
]);

export const DEFAULT_FLOOD_MAX_COMMANDS = 5;
export const DEFAULT_FLOOD_WINDOW_SECONDS = 10;
export const DEFAULT_FLOOD_BLOCK_MINUTES = 20;

// Short-lived cache for Telegram getChatMember checks so rapid admin command bursts
// do not trigger redundant Telegram API calls inside the sliding window.
const groupAdminCache = new Map<string, { isAdmin: boolean; status: string; expiresAt: number }>();
const GROUP_ADMIN_CACHE_TTL_MS = 30_000;

async function isGroupAdminCached(
  chatId: number | string,
  userId: number | string
): Promise<{ isAdmin: boolean; status: string }> {
  const key = `${String(chatId)}:${String(userId)}`;
  const now = Date.now();
  const cached = groupAdminCache.get(key);
  if (cached && cached.expiresAt > now) {
    return { isAdmin: cached.isAdmin, status: cached.status };
  }
  const res = await isTelegramChatAdministrator(chatId, userId).catch(() => ({
    isAdmin: false,
    status: 'unknown',
  }));
  // Cache positive admin/creator responses for 30s and negative ones briefly (5s)
  groupAdminCache.set(key, {
    isAdmin: res.isAdmin,
    status: res.status,
    expiresAt: now + (res.isAdmin ? GROUP_ADMIN_CACHE_TTL_MS : 5_000),
  });
  return { isAdmin: res.isAdmin, status: res.status };
}

export function formatTelegramFullName(from?: {
  first_name?: string;
  last_name?: string;
  username?: string;
  id?: number;
}): string {
  if (!from) return 'Unknown User';
  const combined = [from.first_name, from.last_name].filter(Boolean).join(' ').trim();
  if (combined) return combined.slice(0, 140);
  if (from.username) return `@${from.username.replace(/^@/, '')}`;
  return from.id ? `User ${from.id}` : 'Unknown User';
}

export function formatFloodSecurityAlert(details: {
  fullName: string;
  username: string | null;
  telegramUserId: string;
  groupName: string;
  command: string;
  attempts: number;
  blockDurationMinutes: number;
}): string {
  const uname = details.username ? `@${details.username.replace(/^@/, '')}` : 'None';
  const cmdLabel = details.command.startsWith('/') ? details.command : `/${details.command}`;
  return [
    '🚨 <b>KRISH SECURITY SYSTEM</b>',
    '<b>SPAM DETECTED</b>',
    '',
    `<b>User:</b> ${escapeHtml(details.fullName)}`,
    `<b>Username:</b> ${escapeHtml(uname)}`,
    `<b>User ID:</b> <code>${escapeHtml(details.telegramUserId)}</code>`,
    `<b>Group:</b> ${escapeHtml(details.groupName)}`,
    `<b>Command:</b> <code>${escapeHtml(cmdLabel)}</code>`,
    `<b>Attempts:</b> <b>${details.attempts}</b>`,
    '<b>Reason:</b> Command Flooding',
    '<b>Status:</b> <b>BLOCKED</b>',
    `<b>Duration:</b> <b>${details.blockDurationMinutes} Minutes</b>`,
  ].join('\n');
}

export async function getOrCreateGroupFloodConfig(params: {
  telegramChatId: string | number;
  groupId?: number | null;
  groupTitle?: string | null;
}): Promise<typeof groupFloodConfigs.$inferSelect> {
  const chatIdStr = String(params.telegramChatId);
  const [existing] = await db
    .select()
    .from(groupFloodConfigs)
    .where(eq(groupFloodConfigs.telegramChatId, chatIdStr))
    .limit(1);

  if (existing) {
    if (
      (params.groupId && existing.groupId !== params.groupId) ||
      (params.groupTitle && existing.groupTitle !== params.groupTitle)
    ) {
      const [updated] = await db
        .update(groupFloodConfigs)
        .set({
          ...(params.groupId ? { groupId: params.groupId } : {}),
          ...(params.groupTitle ? { groupTitle: params.groupTitle.slice(0, 200) } : {}),
          updatedAt: new Date(),
        })
        .where(eq(groupFloodConfigs.id, existing.id))
        .returning();
      return updated;
    }
    return existing;
  }

  let initialEnabled = true;
  if (params.groupId) {
    const legacySettings = await getOrCreateGroupSettings(params.groupId).catch(() => null);
    if (legacySettings && legacySettings.antiFloodEnabled === false) {
      // Keep default command anti-flood protection ON unless explicitly disabled via /antiflood off
      initialEnabled = true;
    }
  }

  const now = new Date();
  const [inserted] = await db
    .insert(groupFloodConfigs)
    .values({
      groupId: params.groupId ?? null,
      telegramChatId: chatIdStr,
      groupTitle: (params.groupTitle || `Group ${chatIdStr}`).slice(0, 200),
      enabled: initialEnabled,
      maxCommands: DEFAULT_FLOOD_MAX_COMMANDS,
      windowSeconds: DEFAULT_FLOOD_WINDOW_SECONDS,
      blockMinutes: DEFAULT_FLOOD_BLOCK_MINUTES,
      exemptAdmins: true,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: groupFloodConfigs.telegramChatId,
      set: {
        ...(params.groupId ? { groupId: params.groupId } : {}),
        ...(params.groupTitle ? { groupTitle: params.groupTitle.slice(0, 200) } : {}),
        updatedAt: now,
      },
    })
    .returning();

  return inserted;
}

export async function updateGroupFloodConfig(params: {
  telegramChatId: string | number;
  groupId?: number | null;
  groupTitle?: string | null;
  patch: Partial<{
    enabled: boolean;
    maxCommands: number;
    windowSeconds: number;
    blockMinutes: number;
    exemptAdmins: boolean;
  }>;
  updatedByTelegramId?: string | number | null;
  updatedByName?: string | null;
}): Promise<typeof groupFloodConfigs.$inferSelect> {
  await getOrCreateGroupFloodConfig({
    telegramChatId: params.telegramChatId,
    groupId: params.groupId,
    groupTitle: params.groupTitle,
  });

  const now = new Date();
  const setFields: Record<string, unknown> = {
    updatedAt: now,
  };
  if (typeof params.patch.enabled === 'boolean') setFields.enabled = params.patch.enabled;
  if (typeof params.patch.maxCommands === 'number') {
    setFields.maxCommands = Math.max(1, Math.min(50, Math.floor(params.patch.maxCommands)));
  }
  if (typeof params.patch.windowSeconds === 'number') {
    setFields.windowSeconds = Math.max(2, Math.min(300, Math.floor(params.patch.windowSeconds)));
  }
  if (typeof params.patch.blockMinutes === 'number') {
    setFields.blockMinutes = Math.max(1, Math.min(10080, Math.floor(params.patch.blockMinutes)));
  }
  if (typeof params.patch.exemptAdmins === 'boolean') {
    setFields.exemptAdmins = params.patch.exemptAdmins;
  }
  if (params.updatedByTelegramId !== undefined) {
    setFields.updatedByTelegramId =
      params.updatedByTelegramId !== null ? String(params.updatedByTelegramId) : null;
  }
  if (params.updatedByName !== undefined) {
    setFields.updatedByName = params.updatedByName ? params.updatedByName.slice(0, 120) : null;
  }

  const [updated] = await db
    .update(groupFloodConfigs)
    .set(setFields)
    .where(eq(groupFloodConfigs.telegramChatId, String(params.telegramChatId)))
    .returning();

  return updated;
}

export async function expireStaleCommandFloodBlocks(
  telegramChatId?: string | number
): Promise<number> {
  const now = new Date();
  const condition = telegramChatId
    ? and(
        eq(commandFloodBlocks.telegramChatId, String(telegramChatId)),
        eq(commandFloodBlocks.status, 'BLOCKED'),
        lte(commandFloodBlocks.expiresAt, now)
      )
    : and(eq(commandFloodBlocks.status, 'BLOCKED'), lte(commandFloodBlocks.expiresAt, now));

  const expiredRows = await db
    .update(commandFloodBlocks)
    .set({
      status: 'EXPIRED',
      unblockedAt: now,
    })
    .where(condition)
    .returning({ id: commandFloodBlocks.id });

  return expiredRows.length;
}

export interface AntiFloodCheckResult {
  allowed: boolean;
  exempt?: 'private_chat' | 'platform_admin' | 'group_admin' | 'unlimited_member' | 'disabled';
  alreadyBlocked?: boolean;
  newlyBlocked?: boolean;
  expiresAt?: Date;
  blockRecordId?: number;
  alertMessageId?: number | null;
}

/**
 * Enforces sliding-window command flood protection in group/supergroup chats.
 * - Never blocks normal non-command Telegram chat (this runs only inside command routing).
 * - Never blocks unrelated groups (strictly scoped by telegramChatId).
 * - Preserves Owner & Authorized Platform Admin immunity at all times.
 * - Configurable Group Admin exemption (`exemptAdmins`).
 * - Persists sliding window and active restrictions in PostgreSQL across restarts.
 */
export async function checkAndEnforceCommandAntiFlood(params: {
  chat: { id: number | string; type: string; title?: string };
  from?: {
    id: number;
    first_name?: string;
    last_name?: string;
    username?: string;
  };
  command: string;
  groupId?: number | null;
  dryRunNoTelegramSend?: boolean;
}): Promise<AntiFloodCheckResult> {
  if (params.chat.type !== 'group' && params.chat.type !== 'supergroup') {
    return { allowed: true, exempt: 'private_chat' };
  }
  if (!params.from?.id) {
    return { allowed: true };
  }

  const chatIdStr = String(params.chat.id);
  const userIdStr = String(params.from.id);
  const groupTitle = (params.chat.title || `Group ${chatIdStr}`).slice(0, 200);

  // 1. Strict Owner & Platform Administrator protection (never blocked)
  const [ownerCheck, adminCheck] = await Promise.all([
    isBotOwner(params.from.id, params.from.username).catch(() => false),
    isAuthorizedTelegramAdmin(params.from.id, params.from.username).catch(() => ({
      authorized: false,
    })),
  ]);
  if (ownerCheck || adminCheck.authorized) {
    return { allowed: true, exempt: 'platform_admin' };
  }

  // 2. Load per-group config & automatically expire overdue restrictions
  const config = await getOrCreateGroupFloodConfig({
    telegramChatId: chatIdStr,
    groupId: params.groupId ?? null,
    groupTitle,
  });

  await expireStaleCommandFloodBlocks(chatIdStr).catch((err) => {
    console.warn('[AntiFlood] Failed expiring stale blocks:', err);
  });

  // 3. Configurable Group Admin exemption
  if (config.exemptAdmins) {
    const grpAdmin = await isGroupAdminCached(chatIdStr, userIdStr);
    if (grpAdmin.isAdmin) {
      return { allowed: true, exempt: 'group_admin' };
    }
  }

  // 4. Enforce any existing active restriction (including manual /blockuser blocks)
  // WITHOUT sending duplicate spam alerts.
  const now = new Date();
  const [activeBlock] = await db
    .select()
    .from(commandFloodBlocks)
    .where(
      and(
        eq(commandFloodBlocks.telegramChatId, chatIdStr),
        eq(commandFloodBlocks.telegramUserId, userIdStr),
        eq(commandFloodBlocks.status, 'BLOCKED'),
        gt(commandFloodBlocks.expiresAt, now)
      )
    )
    .orderBy(desc(commandFloodBlocks.expiresAt))
    .limit(1);

  if (activeBlock) {
    return {
      allowed: false,
      alreadyBlocked: true,
      expiresAt: activeBlock.expiresAt,
      blockRecordId: activeBlock.id,
    };
  }

  if (await isMemberUnlimited({ userId: params.from.id, chatId: chatIdStr })) {
    return { allowed: true, exempt: 'unlimited_member' };
  }

  // 5. If anti-flood detection is disabled for this group, allow command
  if (!config.enabled) {
    return { allowed: true, exempt: 'disabled' };
  }

  // 6. Atomic PostgreSQL sliding-window update & violation check
  const nowMs = now.getTime();
  const cutoffMs = nowMs - config.windowSeconds * 1000;
  const fullName = formatTelegramFullName(params.from);
  const cleanUsername = params.from.username ? params.from.username.replace(/^@/, '') : null;
  const expiresAt = new Date(nowMs + config.blockMinutes * 60_000);

  const txOutcome = await db.transaction(async (tx) => {
    // Ensure window row exists for (chat, user)
    await tx
      .insert(commandFloodWindows)
      .values({
        telegramChatId: chatIdStr,
        telegramUserId: userIdStr,
        attemptTimestamps: [],
        lastCommand: params.command,
        updatedAt: now,
      })
      .onConflictDoNothing({
        target: [commandFloodWindows.telegramChatId, commandFloodWindows.telegramUserId],
      });

    // Lock the row inside transaction so concurrent bursts serialize cleanly
    const lockedRes = await tx.execute(
      sql`SELECT id, attempt_timestamps FROM command_flood_windows WHERE telegram_chat_id = ${chatIdStr} AND telegram_user_id = ${userIdStr} FOR UPDATE`
    );
    const lockedRow = lockedRes.rows[0] as
      | { id: number; attempt_timestamps: unknown }
      | undefined;
    const rawArr = Array.isArray(lockedRow?.attempt_timestamps)
      ? lockedRow.attempt_timestamps
      : [];
    const pruned = rawArr
      .map((v) => Number(v))
      .filter((ts) => Number.isFinite(ts) && ts >= cutoffMs && ts <= nowMs + 1000);
    pruned.push(nowMs);

    if (pruned.length <= config.maxCommands) {
      await tx
        .update(commandFloodWindows)
        .set({
          attemptTimestamps: pruned,
          lastCommand: params.command,
          updatedAt: now,
        })
        .where(
          and(
            eq(commandFloodWindows.telegramChatId, chatIdStr),
            eq(commandFloodWindows.telegramUserId, userIdStr)
          )
        );
      return { violated: false as const, attemptCount: pruned.length };
    }

    // Threshold exceeded -> reset sliding window & verify no concurrent active block was just inserted
    await tx
      .update(commandFloodWindows)
      .set({
        attemptTimestamps: [],
        lastCommand: params.command,
        updatedAt: now,
      })
      .where(
        and(
          eq(commandFloodWindows.telegramChatId, chatIdStr),
          eq(commandFloodWindows.telegramUserId, userIdStr)
        )
      );

    const [concurrentBlock] = await tx
      .select()
      .from(commandFloodBlocks)
      .where(
        and(
          eq(commandFloodBlocks.telegramChatId, chatIdStr),
          eq(commandFloodBlocks.telegramUserId, userIdStr),
          eq(commandFloodBlocks.status, 'BLOCKED'),
          gt(commandFloodBlocks.expiresAt, now)
        )
      )
      .limit(1);

    if (concurrentBlock) {
      return {
        violated: true as const,
        duplicate: true as const,
        attemptCount: pruned.length,
        blockId: concurrentBlock.id,
        expiresAt: concurrentBlock.expiresAt,
      };
    }

    const [insertedBlock] = await tx
      .insert(commandFloodBlocks)
      .values({
        groupId: config.groupId ?? params.groupId ?? null,
        telegramChatId: chatIdStr,
        groupName: groupTitle,
        telegramUserId: userIdStr,
        fullName,
        username: cleanUsername,
        triggeredCommand: `/${params.command}`,
        attemptCount: pruned.length,
        reason: 'Command Flooding',
        status: 'BLOCKED',
        blockDurationMinutes: config.blockMinutes,
        violatedAt: now,
        expiresAt,
        notifiedAt: now,
      })
      .returning();

    const [insertedEvent] = await tx
      .insert(commandFloodEvents)
      .values({
        groupId: config.groupId ?? params.groupId ?? null,
        telegramChatId: chatIdStr,
        groupName: groupTitle,
        telegramUserId: userIdStr,
        fullName,
        username: cleanUsername,
        triggeredCommand: `/${params.command}`,
        attemptCount: pruned.length,
        reason: 'Command Flooding',
        blockDurationMinutes: config.blockMinutes,
        violatedAt: now,
        expiresAt,
      })
      .returning();

    return {
      violated: true as const,
      duplicate: false as const,
      attemptCount: pruned.length,
      blockId: insertedBlock.id,
      eventId: insertedEvent.id,
      expiresAt,
    };
  });

  if (!txOutcome.violated) {
    return { allowed: true };
  }

  if (txOutcome.duplicate) {
    return {
      allowed: false,
      alreadyBlocked: true,
      expiresAt: txOutcome.expiresAt,
      blockRecordId: txOutcome.blockId,
    };
  }

  // Send single clear security notification to the group (never duplicate)
  let alertMessageId: number | null = null;
  if (!params.dryRunNoTelegramSend) {
    const alertText = formatFloodSecurityAlert({
      fullName,
      username: cleanUsername,
      telegramUserId: userIdStr,
      groupName: groupTitle,
      command: params.command,
      attempts: txOutcome.attemptCount,
      blockDurationMinutes: config.blockMinutes,
    });
    const sent = await sendTelegramMessage({
      chatId: params.chat.id,
      text: alertText,
      parseMode: 'HTML',
    }).catch(() => ({ ok: false as const }));
    if (sent.ok && 'messageId' in sent && sent.messageId) {
      alertMessageId = sent.messageId;
      await db
        .update(commandFloodEvents)
        .set({ alertMessageId })
        .where(eq(commandFloodEvents.id, txOutcome.eventId))
        .catch(() => {});
    }
  }

  await logModerationAction({
    groupId: config.groupId ?? params.groupId ?? null,
    telegramChatId: chatIdStr,
    action: 'command_flood_blocked',
    targetTelegramId: userIdStr,
    targetName: fullName,
    actorTelegramId: null,
    actorName: 'KRISH SECURITY SYSTEM',
    reason: `Command Flooding: /${params.command} (${txOutcome.attemptCount} attempts in ${config.windowSeconds}s) — Blocked ${config.blockMinutes}m`,
    telegramMessageId: alertMessageId,
    details: {
      command: params.command,
      attemptCount: txOutcome.attemptCount,
      windowSeconds: config.windowSeconds,
      maxCommands: config.maxCommands,
      blockMinutes: config.blockMinutes,
      username: cleanUsername,
      expiresAt: txOutcome.expiresAt.toISOString(),
    },
  }).catch(() => {});

  return {
    allowed: false,
    newlyBlocked: true,
    expiresAt: txOutcome.expiresAt,
    blockRecordId: txOutcome.blockId,
    alertMessageId,
  };
}

export async function blockUserInGroupFlood(params: {
  telegramChatId: string | number;
  groupId?: number | null;
  groupName: string;
  targetTelegramId: string;
  fullName?: string;
  username?: string | null;
  durationMinutes?: number;
  reason?: string;
  actorTelegramId?: string | number | null;
  actorName?: string;
}): Promise<
  | { ok: true; block: typeof commandFloodBlocks.$inferSelect }
  | { ok: false; error: string }
> {
  // Strictly protect Owner & Platform Admins from being blocked
  const [targetIsOwner, targetIsPlatformAdmin] = await Promise.all([
    isBotOwner(Number(params.targetTelegramId)).catch(() => false),
    isAuthorizedTelegramAdmin(Number(params.targetTelegramId)).catch(() => ({
      authorized: false,
    })),
  ]);
  if (targetIsOwner || targetIsPlatformAdmin.authorized) {
    return {
      ok: false,
      error: 'Action blocked: Platform Owner and authorized platform administrators cannot be restricted.',
    };
  }

  const config = await getOrCreateGroupFloodConfig({
    telegramChatId: params.telegramChatId,
    groupId: params.groupId,
    groupTitle: params.groupName,
  });

  const chatIdStr = String(params.telegramChatId);
  const now = new Date();
  const durationMinutes = Math.max(
    1,
    Math.min(10080, Math.floor(params.durationMinutes ?? config.blockMinutes))
  );
  const expiresAt = new Date(now.getTime() + durationMinutes * 60_000);
  const reason = (params.reason || 'Restricted by Group Administrator').slice(0, 280);

  // Look up known user info if not explicitly provided
  let resolvedName = params.fullName?.trim() || '';
  let resolvedUsername = params.username ?? null;
  if (!resolvedName) {
    const [knownUser] = await db
      .select()
      .from(telegramUsers)
      .where(eq(telegramUsers.telegramUserId, params.targetTelegramId))
      .limit(1);
    if (knownUser) {
      resolvedName = [knownUser.firstName, knownUser.lastName].filter(Boolean).join(' ').trim();
      resolvedUsername = knownUser.username ?? resolvedUsername;
    }
  }
  if (!resolvedName) {
    resolvedName = `User ${params.targetTelegramId}`;
  }

  // Close any previous active block rows for this user in this group before inserting the new one
  await db
    .update(commandFloodBlocks)
    .set({
      status: 'UNBLOCKED',
      unblockedByTelegramId: params.actorTelegramId ? String(params.actorTelegramId) : null,
      unblockedAt: now,
    })
    .where(
      and(
        eq(commandFloodBlocks.telegramChatId, chatIdStr),
        eq(commandFloodBlocks.telegramUserId, params.targetTelegramId),
        eq(commandFloodBlocks.status, 'BLOCKED')
      )
    );

  const [block] = await db
    .insert(commandFloodBlocks)
    .values({
      groupId: config.groupId ?? params.groupId ?? null,
      telegramChatId: chatIdStr,
      groupName: params.groupName.slice(0, 200),
      telegramUserId: params.targetTelegramId,
      fullName: resolvedName.slice(0, 140),
      username: resolvedUsername ? resolvedUsername.replace(/^@/, '') : null,
      triggeredCommand: '/blockuser',
      attemptCount: 0,
      reason,
      status: 'BLOCKED',
      blockDurationMinutes: durationMinutes,
      violatedAt: now,
      expiresAt,
      notifiedAt: now,
    })
    .returning();

  await db.insert(commandFloodEvents).values({
    groupId: config.groupId ?? params.groupId ?? null,
    telegramChatId: chatIdStr,
    groupName: params.groupName.slice(0, 200),
    telegramUserId: params.targetTelegramId,
    fullName: resolvedName.slice(0, 140),
    username: resolvedUsername ? resolvedUsername.replace(/^@/, '') : null,
    triggeredCommand: '/blockuser',
    attemptCount: 0,
    reason,
    blockDurationMinutes: durationMinutes,
    violatedAt: now,
    expiresAt,
  });

  await logModerationAction({
    groupId: config.groupId ?? params.groupId ?? null,
    telegramChatId: chatIdStr,
    action: 'manual_command_block',
    targetTelegramId: params.targetTelegramId,
    targetName: resolvedName,
    actorTelegramId: params.actorTelegramId ?? null,
    actorName: params.actorName || 'Admin',
    reason: `${reason} (${durationMinutes}m)`,
  }).catch(() => {});

  return { ok: true, block };
}

export async function unblockUserInGroupFlood(params: {
  telegramChatId: string | number;
  targetTelegramId: string;
  actorTelegramId?: string | number | null;
  actorName?: string;
}): Promise<{ unblockedCount: number }> {
  const chatIdStr = String(params.telegramChatId);
  const now = new Date();
  await expireStaleCommandFloodBlocks(chatIdStr).catch(() => {});

  const updated = await db
    .update(commandFloodBlocks)
    .set({
      status: 'UNBLOCKED',
      unblockedByTelegramId: params.actorTelegramId ? String(params.actorTelegramId) : null,
      unblockedAt: now,
    })
    .where(
      and(
        eq(commandFloodBlocks.telegramChatId, chatIdStr),
        eq(commandFloodBlocks.telegramUserId, params.targetTelegramId),
        eq(commandFloodBlocks.status, 'BLOCKED')
      )
    )
    .returning({ id: commandFloodBlocks.id });

  await db
    .update(commandFloodWindows)
    .set({ attemptTimestamps: [], updatedAt: now })
    .where(
      and(
        eq(commandFloodWindows.telegramChatId, chatIdStr),
        eq(commandFloodWindows.telegramUserId, params.targetTelegramId)
      )
    );

  if (updated.length > 0) {
    await logModerationAction({
      groupId: null,
      telegramChatId: chatIdStr,
      action: 'command_flood_unblocked',
      targetTelegramId: params.targetTelegramId,
      actorTelegramId: params.actorTelegramId ?? null,
      actorName: params.actorName || 'Admin',
      reason: `Restored bot command access in group ${chatIdStr}`,
    }).catch(() => {});
  }

  return { unblockedCount: updated.length };
}

async function resolveAdminPermissionForFloodCommand(params: {
  chatId: number | string;
  userId?: number;
  username?: string;
}): Promise<{
  allowed: boolean;
  isPlatformAdmin: boolean;
  actorUid: string | null;
}> {
  if (!params.userId) {
    return { allowed: false, isPlatformAdmin: false, actorUid: null };
  }
  const [ownerCheck, adminCheck] = await Promise.all([
    isBotOwner(params.userId, params.username).catch(() => false),
    isAuthorizedTelegramAdmin(params.userId, params.username).catch(() => ({
      authorized: false,
      profileUid: null,
    })),
  ]);
  if (ownerCheck || adminCheck.authorized) {
    return {
      allowed: true,
      isPlatformAdmin: true,
      actorUid: 'profileUid' in adminCheck ? adminCheck.profileUid : null,
    };
  }
  const grpCheck = await isGroupAdminCached(params.chatId, params.userId);
  return {
    allowed: grpCheck.isAdmin,
    isPlatformAdmin: false,
    actorUid: null,
  };
}

export async function handleAntiFloodCommand(params: {
  updateId: number;
  command: string;
  rawArgsText: string;
  args: string[];
  message: BroadcastCommandMessage;
  ensureGroupRegistered: (chatId: string) => Promise<typeof groups.$inferSelect | null>;
}): Promise<{
  handled: boolean;
  failed?: boolean;
  reason: string;
  command: string;
  replyMessageId?: number;
}> {
  const cmd = params.command.toLowerCase();
  const chat = params.message.chat;
  const isGroupChat = chat.type === 'group' || chat.type === 'supergroup';
  const replyToId = isGroupChat ? params.message.message_id : undefined;

  if (!ANTI_FLOOD_COMMAND_NAMES.has(cmd) && cmd !== 'blockuser' && cmd !== 'unblockuser') {
    return { handled: false, reason: 'not_antiflood_command', command: cmd };
  }

  if (!isGroupChat) {
    const sent = await sendTelegramMessage({
      chatId: chat.id,
      parseMode: 'HTML',
      text: [
        '🛡️ <b>KRISH SECURITY SYSTEM — ANTI-FLOOD</b>',
        '',
        'Run these security commands inside your verified Telegram group:',
        '• <code>/antiflood on</code> | <code>/antiflood off</code>',
        '• <code>/antiflood admins on|off</code>',
        '• <code>/setflood 5</code> · <code>/setfloodtime 20</code>',
        '• <code>/floodstatus</code> · <code>/spamusers</code> · <code>/floodstats</code>',
        '• <code>/blockuser &lt;user_id&gt;</code> · <code>/unblockuser &lt;user_id&gt;</code> · <code>/clearspam</code>',
      ].join('\n'),
    });
    return {
      handled: sent.ok,
      failed: !sent.ok,
      reason: 'antiflood_dm_guide',
      command: cmd,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  const chatIdStr = String(chat.id);
  const group = await params.ensureGroupRegistered(chatIdStr).catch(() => null);
  const groupTitle = group?.title || chat.title || `Group ${chatIdStr}`;

  const perm = await resolveAdminPermissionForFloodCommand({
    chatId: chat.id,
    userId: params.message.from?.id,
    username: params.message.from?.username,
  });

  if (!perm.allowed) {
    const denied = await sendTelegramMessage({
      chatId: chat.id,
      parseMode: 'HTML',
      replyToMessageId: replyToId,
      text: `<b>Permission Denied</b>\nOnly group administrators or platform admins can manage <code>/${escapeHtml(cmd)}</code>.`,
    });
    return {
      handled: denied.ok,
      failed: !denied.ok,
      reason: 'antiflood_permission_denied',
      command: cmd,
      replyMessageId: denied.ok ? denied.messageId : undefined,
    };
  }

  await expireStaleCommandFloodBlocks(chatIdStr).catch(() => {});
  const currentConfig = await getOrCreateGroupFloodConfig({
    telegramChatId: chatIdStr,
    groupId: group?.id ?? null,
    groupTitle,
  });

  let replyText = '';
  const args = params.args;
  const actorId = params.message.from?.id ? String(params.message.from.id) : null;
  const actorName = formatTelegramFullName(params.message.from);

  switch (cmd) {
    case 'antiflood': {
      const sub = (args[0] || '').toLowerCase();
      if (!sub || sub === 'status') {
        const [legacy, protCfg, [{ activeCount }]] = await Promise.all([
          group ? getOrCreateGroupSettings(group.id).catch(() => null) : Promise.resolve(null),
          getGroupProtectionConfig(chatIdStr),
          db
            .select({ activeCount: sql<number>`count(*)::int` })
            .from(commandFloodBlocks)
            .where(
              and(
                eq(commandFloodBlocks.telegramChatId, chatIdStr),
                eq(commandFloodBlocks.status, 'BLOCKED'),
                gt(commandFloodBlocks.expiresAt, new Date())
              )
            ),
        ]);
        replyText = [
          `🛡️ <b>KRISH SECURITY SYSTEM — ${escapeHtml(groupTitle)}</b>`,
          '',
          `• Master Shield (/protection): <b>${protCfg.protectionEnabled ? 'ACTIVE ✅' : 'PAUSED 🔴'}</b>`,
          `• Command Anti-Flood: <b>${currentConfig.enabled ? 'ENABLED ✅' : 'DISABLED ❌'}</b>`,
          `• Message Burst Flood: <b>${legacy?.antiFloodEnabled ? 'ENABLED ✅' : 'DISABLED ❌'}</b> · Action: <code>${protCfg.floodAction}</code>`,
          `• Rate Limit: <b>${currentConfig.maxCommands} commands</b> / <b>${currentConfig.windowSeconds} seconds</b>`,
          `• Block Duration: <b>${currentConfig.blockMinutes} minutes</b>`,
          `• Admin Exemption: <b>${currentConfig.exemptAdmins ? 'ON (Admins Exempt)' : 'OFF (Admins Checked; Owner Always Exempt)'}</b>`,
          `• Currently Blocked Users: <b>${activeCount}</b>`,
          legacy
            ? `• Message Auto-Delete Flood: <b>${legacy.deleteFloodMessages ? 'ON' : 'OFF'}</b>`
            : '',
          '',
          '<i>Usage:</i> <code>/antiflood on</code> · <code>/antiflood off</code> · <code>/floodaction delete|warn|mute</code> · <code>/floodlimit 5 10</code>',
        ]
          .filter(Boolean)
          .join('\n');
        break;
      }

      if (sub === 'admins' || sub === 'exemptadmins') {
        const mode = (args[1] || '').toLowerCase();
        if (mode !== 'on' && mode !== 'off') {
          replyText = '<b>Usage:</b> <code>/antiflood admins on</code> or <code>/antiflood admins off</code>';
          break;
        }
        const updated = await updateGroupFloodConfig({
          telegramChatId: chatIdStr,
          groupId: group?.id ?? null,
          groupTitle,
          patch: { exemptAdmins: mode === 'on' },
          updatedByTelegramId: actorId,
          updatedByName: actorName,
        });
        replyText = [
          '🛡️ <b>Administrator Exemption Updated</b>',
          `• Group: <b>${escapeHtml(groupTitle)}</b>`,
          `• Group Admin Exemption: <b>${updated.exemptAdmins ? 'ENABLED (Admins Exempt)' : 'DISABLED (Owner remains protected)'}</b>`,
        ].join('\n');
        break;
      }

      if (sub === 'delete' && group) {
        const mode = (args[1] || '').toLowerCase();
        if (mode !== 'on' && mode !== 'off') {
          replyText = '<b>Usage:</b> <code>/antiflood delete on</code> or <code>/antiflood delete off</code>';
          break;
        }
        await updateGroupSettings(
          group.id,
          { deleteFloodMessages: mode === 'on' },
          perm.actorUid ?? null
        );
        replyText = `<b>Anti-Flood Auto-Delete ${mode === 'on' ? 'ENABLED' : 'DISABLED'}</b> for <b>${escapeHtml(groupTitle)}</b>.`;
        break;
      }

      if (sub === 'on' || sub === 'off') {
        const maxCmdsArg = args[1] ? parseInt(args[1], 10) : undefined;
        const winSecArg = args[2] ? parseInt(args[2], 10) : undefined;
        const patch: Parameters<typeof updateGroupFloodConfig>[0]['patch'] = {
          enabled: sub === 'on',
        };
        if (Number.isFinite(maxCmdsArg) && maxCmdsArg! >= 1) patch.maxCommands = maxCmdsArg;
        if (Number.isFinite(winSecArg) && winSecArg! >= 2) patch.windowSeconds = winSecArg;

        const updated = await updateGroupFloodConfig({
          telegramChatId: chatIdStr,
          groupId: group?.id ?? null,
          groupTitle,
          patch,
          updatedByTelegramId: actorId,
          updatedByName: actorName,
        });

        if (group) {
          await updateGroupSettings(
            group.id,
            {
              antiFloodEnabled: sub === 'on',
              ...(patch.maxCommands ? { floodMaxMessages: patch.maxCommands } : {}),
              ...(patch.windowSeconds ? { floodWindowSeconds: patch.windowSeconds } : {}),
            },
            perm.actorUid ?? null
          ).catch(() => {});
          await updateGroupMessagePolicy({
            groupId: group.id,
            telegramChatId: chatIdStr,
            patch: { antiFloodEnabled: sub === 'on' },
            updatedByUid: perm.actorUid ?? null,
            updatedByTelegramId: actorId,
          }).catch(() => {});
        }

        await logModerationAction({
          groupId: group?.id ?? null,
          telegramChatId: chatIdStr,
          action: sub === 'on' ? 'antiflood_on' : 'antiflood_off',
          actorTelegramId: actorId,
          actorName,
          reason: `Telegram /antiflood ${sub} (${updated.maxCommands} cmds / ${updated.windowSeconds}s, block ${updated.blockMinutes}m)`,
        }).catch(() => {});

        replyText = [
          `🛡️ <b>KRISH SECURITY SYSTEM — Anti-Flood ${updated.enabled ? 'ENABLED ✅' : 'DISABLED ❌'}</b>`,
          `• Group: <b>${escapeHtml(groupTitle)}</b>`,
          `• Limit: <b>${updated.maxCommands}</b> commands per <b>${updated.windowSeconds}</b> seconds`,
          `• Block Duration: <b>${updated.blockMinutes} Minutes</b>`,
          `• Admin Exemption: <b>${updated.exemptAdmins ? 'ON' : 'OFF'}</b>`,
        ].join('\n');
        break;
      }

      replyText =
        '<b>Usage:</b> <code>/antiflood [on|off] [max_commands] [window_seconds]</code> or <code>/antiflood admins on|off</code>';
      break;
    }

    case 'setflood': {
      const count = parseInt(args[0] || '', 10);
      const optionalWindow = args[1] ? parseInt(args[1], 10) : undefined;
      if (!Number.isFinite(count) || count < 1 || count > 50) {
        replyText =
          '<b>Usage:</b> <code>/setflood &lt;1-50&gt; [window_seconds]</code>\nExample: <code>/setflood 5</code> or <code>/setflood 5 10</code>';
        break;
      }
      const patch: Parameters<typeof updateGroupFloodConfig>[0]['patch'] = {
        maxCommands: count,
      };
      if (Number.isFinite(optionalWindow) && optionalWindow! >= 2 && optionalWindow! <= 300) {
        patch.windowSeconds = optionalWindow;
      }
      const updated = await updateGroupFloodConfig({
        telegramChatId: chatIdStr,
        groupId: group?.id ?? null,
        groupTitle,
        patch,
        updatedByTelegramId: actorId,
        updatedByName: actorName,
      });
      if (group) {
        await updateGroupSettings(
          group.id,
          {
            floodMaxMessages: updated.maxCommands,
            floodWindowSeconds: updated.windowSeconds,
          },
          perm.actorUid ?? null
        ).catch(() => {});
      }
      replyText = [
        '🛡️ <b>Command Flood Limit Updated</b>',
        `• Group: <b>${escapeHtml(groupTitle)}</b>`,
        `• Max Commands: <b>${updated.maxCommands} commands</b> within <b>${updated.windowSeconds} seconds</b>`,
        `• Block Duration: <b>${updated.blockMinutes} minutes</b>`,
      ].join('\n');
      break;
    }

    case 'setfloodtime': {
      const rawFirst = (args[0] || '').trim().toLowerCase();
      if (!rawFirst) {
        replyText = [
          '<b>Usage:</b>',
          '• <code>/setfloodtime &lt;block_minutes&gt;</code> (e.g. <code>/setfloodtime 20</code>)',
          '• <code>/setfloodtime &lt;block_minutes&gt; &lt;window_seconds&gt;</code> (e.g. <code>/setfloodtime 20 10</code>)',
          '• <code>/setfloodtime &lt;window_seconds&gt;s</code> (e.g. <code>/setfloodtime 10s</code> to adjust window)',
        ].join('\n');
        break;
      }

      const patch: Parameters<typeof updateGroupFloodConfig>[0]['patch'] = {};
      if (/^\d+s$/.test(rawFirst)) {
        const winSec = parseInt(rawFirst.slice(0, -1), 10);
        if (!Number.isFinite(winSec) || winSec < 2 || winSec > 300) {
          replyText = '<b>Invalid Window:</b> Provide between <code>2s</code> and <code>300s</code>.';
          break;
        }
        patch.windowSeconds = winSec;
      } else {
        const minutes = parseInt(rawFirst, 10);
        if (!Number.isFinite(minutes) || minutes < 1 || minutes > 10080) {
          replyText = '<b>Invalid Duration:</b> Block duration must be between <code>1</code> and <code>10080</code> minutes.';
          break;
        }
        patch.blockMinutes = minutes;
        if (args[1]) {
          const winSec = parseInt(args[1].replace(/s$/i, ''), 10);
          if (Number.isFinite(winSec) && winSec >= 2 && winSec <= 300) {
            patch.windowSeconds = winSec;
          }
        }
      }

      const updated = await updateGroupFloodConfig({
        telegramChatId: chatIdStr,
        groupId: group?.id ?? null,
        groupTitle,
        patch,
        updatedByTelegramId: actorId,
        updatedByName: actorName,
      });
      replyText = [
        '⏱️ <b>Anti-Flood Timing Updated</b>',
        `• Group: <b>${escapeHtml(groupTitle)}</b>`,
        `• Restriction Duration: <b>${updated.blockMinutes} Minutes</b>`,
        `• Sliding Window: <b>${updated.windowSeconds} Seconds</b> (max ${updated.maxCommands} cmds)`,
      ].join('\n');
      break;
    }

    case 'floodstatus': {
      const now = new Date();
      const since24h = new Date(now.getTime() - 24 * 3600_000);
      const [protCfg, [activeAgg], [todayAgg], [totalAgg]] = await Promise.all([
        getGroupProtectionConfig(chatIdStr),
        db
          .select({ cnt: sql<number>`count(*)::int` })
          .from(commandFloodBlocks)
          .where(
            and(
              eq(commandFloodBlocks.telegramChatId, chatIdStr),
              eq(commandFloodBlocks.status, 'BLOCKED'),
              gt(commandFloodBlocks.expiresAt, now)
            )
          ),
        db
          .select({ cnt: sql<number>`count(*)::int` })
          .from(commandFloodEvents)
          .where(
            and(
              eq(commandFloodEvents.telegramChatId, chatIdStr),
              gt(commandFloodEvents.violatedAt, since24h)
            )
          ),
        db
          .select({ cnt: sql<number>`count(*)::int` })
          .from(commandFloodEvents)
          .where(eq(commandFloodEvents.telegramChatId, chatIdStr)),
      ]);

      replyText = [
        `🛡️ <b>KRISH SECURITY SYSTEM — FLOOD STATUS</b>`,
        `• Group: <b>${escapeHtml(groupTitle)}</b> (<code>${escapeHtml(chatIdStr)}</code>)`,
        `• Master Shield (/protection): <b>${protCfg.protectionEnabled ? 'ACTIVE ✅' : 'PAUSED 🔴'}</b>`,
        `• Command Protection: <b>${currentConfig.enabled ? 'ACTIVE ✅' : 'OFF ❌'}</b>`,
        `• Flood Action: <code>${protCfg.floodAction}</code> (<code>/floodaction delete|warn|mute</code>)`,
        `• Rate Limit: <b>${currentConfig.maxCommands} commands</b> / <b>${currentConfig.windowSeconds}s</b>`,
        `• Block Duration: <b>${currentConfig.blockMinutes} Minutes</b>`,
        `• Group Admin Exemption: <b>${currentConfig.exemptAdmins ? 'EXEMPT ✅' : 'CHECKED'}</b>`,
        `• Owner Protection: <b>ALWAYS PROTECTED 👑</b>`,
        `• Active Blocked Users: <b>${activeAgg?.cnt ?? 0}</b>`,
        `• Violations (24h / All-Time): <b>${todayAgg?.cnt ?? 0}</b> / <b>${totalAgg?.cnt ?? 0}</b>`,
      ].join('\n');
      break;
    }

    case 'spamusers': {
      const now = new Date();
      const activeBlocks = await db
        .select()
        .from(commandFloodBlocks)
        .where(
          and(
            eq(commandFloodBlocks.telegramChatId, chatIdStr),
            eq(commandFloodBlocks.status, 'BLOCKED'),
            gt(commandFloodBlocks.expiresAt, now)
          )
        )
        .orderBy(desc(commandFloodBlocks.violatedAt))
        .limit(20);

      const recentEvents = await db
        .select()
        .from(commandFloodEvents)
        .where(eq(commandFloodEvents.telegramChatId, chatIdStr))
        .orderBy(desc(commandFloodEvents.violatedAt))
        .limit(5);

      const lines: string[] = [
        `🚫 <b>SPAM &amp; RESTRICTED USERS — ${escapeHtml(groupTitle)}</b>`,
        '',
      ];

      if (activeBlocks.length === 0) {
        lines.push('✅ <i>No users are currently blocked in this group.</i>');
      } else {
        lines.push(`<b>Currently Blocked (${activeBlocks.length}):</b>`);
        for (const b of activeBlocks) {
          const minsLeft = Math.max(1, Math.ceil((new Date(b.expiresAt).getTime() - now.getTime()) / 60_000));
          const uname = b.username ? `@${escapeHtml(b.username)}` : 'No username';
          lines.push(
            `• <b>${escapeHtml(b.fullName)}</b> (${uname}) · ID: <code>${escapeHtml(b.telegramUserId)}</code>\n  Cmd: <code>${escapeHtml(b.triggeredCommand)}</code> · Attempts: <b>${b.attemptCount}</b> · Remaining: <b>${minsLeft}m</b>`
          );
        }
      }

      if (recentEvents.length > 0) {
        lines.push('', '<b>Recent Security Alerts:</b>');
        for (const ev of recentEvents) {
          lines.push(
            `• <code>${escapeHtml(ev.telegramUserId)}</code> (${escapeHtml(ev.fullName)}) — <code>${escapeHtml(ev.triggeredCommand)}</code> (${ev.attemptCount} cmds)`
          );
        }
      }

      lines.push('', '<i>Use <code>/unblockuser &lt;user_id&gt;</code> or <code>/clearspam</code> to restore access.</i>');
      replyText = lines.join('\n');
      break;
    }

    case 'floodstats': {
      const now = new Date();
      const since24h = new Date(now.getTime() - 24 * 3600_000);
      const since7d = new Date(now.getTime() - 7 * 86400_000);

      const [[groupAgg], [activeAgg], topCmds, topOffenders] = await Promise.all([
        db
          .select({
            total: sql<number>`count(*)::int`,
            last24h: sql<number>`count(*) filter (where ${commandFloodEvents.violatedAt} >= ${since24h})::int`,
            last7d: sql<number>`count(*) filter (where ${commandFloodEvents.violatedAt} >= ${since7d})::int`,
            uniqueUsers: sql<number>`count(distinct ${commandFloodEvents.telegramUserId})::int`,
          })
          .from(commandFloodEvents)
          .where(eq(commandFloodEvents.telegramChatId, chatIdStr)),
        db
          .select({ active: sql<number>`count(*)::int` })
          .from(commandFloodBlocks)
          .where(
            and(
              eq(commandFloodBlocks.telegramChatId, chatIdStr),
              eq(commandFloodBlocks.status, 'BLOCKED'),
              gt(commandFloodBlocks.expiresAt, now)
            )
          ),
        db
          .select({
            cmd: commandFloodEvents.triggeredCommand,
            cnt: sql<number>`count(*)::int`,
          })
          .from(commandFloodEvents)
          .where(eq(commandFloodEvents.telegramChatId, chatIdStr))
          .groupBy(commandFloodEvents.triggeredCommand)
          .orderBy(desc(sql`count(*)`))
          .limit(5),
        db
          .select({
            uid: commandFloodEvents.telegramUserId,
            name: sql<string>`max(${commandFloodEvents.fullName})`,
            cnt: sql<number>`count(*)::int`,
          })
          .from(commandFloodEvents)
          .where(eq(commandFloodEvents.telegramChatId, chatIdStr))
          .groupBy(commandFloodEvents.telegramUserId)
          .orderBy(desc(sql`count(*)`))
          .limit(5),
      ]);

      const lines = [
        `📊 <b>KRISH SECURITY SYSTEM — FLOOD ANALYTICS</b>`,
        `• Group: <b>${escapeHtml(groupTitle)}</b>`,
        `• Active Blocks: <b>${activeAgg?.active ?? 0}</b>`,
        `• Violations (24h / 7d / All-Time): <b>${groupAgg?.last24h ?? 0}</b> / <b>${groupAgg?.last7d ?? 0}</b> / <b>${groupAgg?.total ?? 0}</b>`,
        `• Distinct Violators: <b>${groupAgg?.uniqueUsers ?? 0}</b>`,
      ];

      if (topCmds.length > 0) {
        lines.push('', '<b>Top Flooded Commands:</b>');
        for (const r of topCmds) {
          lines.push(`• <code>${escapeHtml(r.cmd)}</code> — <b>${r.cnt}</b> event(s)`);
        }
      }

      if (topOffenders.length > 0) {
        lines.push('', '<b>Repeat Offenders:</b>');
        for (const u of topOffenders) {
          lines.push(`• <b>${escapeHtml(u.name || u.uid)}</b> (<code>${escapeHtml(u.uid)}</code>) — <b>${u.cnt}</b> block(s)`);
        }
      }

      replyText = lines.join('\n');
      break;
    }

    case 'clearspam': {
      const now = new Date();
      const cleared = await db
        .update(commandFloodBlocks)
        .set({
          status: 'CLEARED',
          unblockedByTelegramId: actorId,
          unblockedAt: now,
        })
        .where(
          and(
            eq(commandFloodBlocks.telegramChatId, chatIdStr),
            eq(commandFloodBlocks.status, 'BLOCKED')
          )
        )
        .returning({ id: commandFloodBlocks.id });

      await db
        .update(commandFloodWindows)
        .set({ attemptTimestamps: [], updatedAt: now })
        .where(eq(commandFloodWindows.telegramChatId, chatIdStr));

      await logModerationAction({
        groupId: group?.id ?? null,
        telegramChatId: chatIdStr,
        action: 'command_flood_clearspam',
        actorTelegramId: actorId,
        actorName,
        reason: `Cleared ${cleared.length} active command flood block(s)`,
      }).catch(() => {});

      replyText = [
        '🧹 <b>SPAM RESTRICTIONS CLEARED</b>',
        `• Group: <b>${escapeHtml(groupTitle)}</b>`,
        `• Active Blocks Cleared: <b>${cleared.length}</b>`,
        '• Sliding-Window Counters: <b>Reset</b>',
      ].join('\n');
      break;
    }

    case 'blockuser': {
      const replyTarget = params.message.reply_to_message?.from;
      const targetId =
        args[0] && /^\d{5,20}$/.test(args[0])
          ? args[0]
          : replyTarget?.id
          ? String(replyTarget.id)
          : '';
      if (!targetId) {
        replyText =
          '<b>Usage:</b> <code>/blockuser &lt;telegram_user_id&gt; [minutes] [reason]</code> (or reply to a user message).';
        break;
      }

      const remainingArgs = args[0] === targetId ? args.slice(1) : args;
      let durationMinutes = currentConfig.blockMinutes;
      let reasonParts = remainingArgs;
      if (remainingArgs[0] && /^\d{1,5}$/.test(remainingArgs[0])) {
        durationMinutes = Math.max(1, Math.min(10080, parseInt(remainingArgs[0], 10)));
        reasonParts = remainingArgs.slice(1);
      }
      const reasonText =
        reasonParts.join(' ').trim() || 'Blocked from bot commands by administrator';

      // Check if non-platform admin tried blocking a Group Admin
      if (!perm.isPlatformAdmin) {
        const targetGrpCheck = await isGroupAdminCached(chat.id, targetId);
        if (targetGrpCheck.isAdmin) {
          replyText = '<b>Action Blocked</b>\nYou cannot restrict a fellow group administrator.';
          break;
        }
      }

      const res = await blockUserInGroupFlood({
        telegramChatId: chatIdStr,
        groupId: group?.id ?? null,
        groupName: groupTitle,
        targetTelegramId: targetId,
        fullName:
          replyTarget && String(replyTarget.id) === targetId
            ? formatTelegramFullName(replyTarget)
            : undefined,
        username:
          replyTarget && String(replyTarget.id) === targetId ? replyTarget.username : undefined,
        durationMinutes,
        reason: reasonText,
        actorTelegramId: actorId,
        actorName,
      });

      if (!res.ok) {
        replyText = `<b>Action Blocked</b>\n${escapeHtml(res.error)}`;
        break;
      }

      replyText = [
        '🚫 <b>USER BLOCKED FROM BOT COMMANDS</b>',
        `• User: <b>${escapeHtml(res.block.fullName)}</b> (<code>${escapeHtml(targetId)}</code>)`,
        `• Group: <b>${escapeHtml(groupTitle)}</b>`,
        `• Duration: <b>${durationMinutes} Minutes</b>`,
        `• Reason: ${escapeHtml(reasonText)}`,
      ].join('\n');
      break;
    }

    case 'unblockuser': {
      const replyTarget = params.message.reply_to_message?.from;
      const targetId =
        args[0] && /^\d{5,20}$/.test(args[0])
          ? args[0]
          : replyTarget?.id
          ? String(replyTarget.id)
          : '';
      if (!targetId) {
        replyText =
          '<b>Usage:</b> <code>/unblockuser &lt;telegram_user_id&gt;</code> (or reply to a user message).';
        break;
      }

      const groupUnblock = await unblockUserInGroupFlood({
        telegramChatId: chatIdStr,
        targetTelegramId: targetId,
        actorTelegramId: actorId,
        actorName,
      });

      let globalCleared = 0;
      if (perm.isPlatformAdmin) {
        const updatedGlobal = await db
          .update(telegramUsers)
          .set({
            isBlocked: false,
            blockReason: null,
            blockedByUid: null,
            blockedAt: null,
            updatedAt: new Date(),
          })
          .where(and(eq(telegramUsers.telegramUserId, targetId), eq(telegramUsers.isBlocked, true)))
          .returning({ id: telegramUsers.id });
        globalCleared = updatedGlobal.length;
      }

      if (groupUnblock.unblockedCount > 0 || globalCleared > 0) {
        replyText = [
          '✅ <b>USER UNBLOCKED</b>',
          `• Telegram User ID: <code>${escapeHtml(targetId)}</code>`,
          `• Group Restrictions Cleared: <b>${groupUnblock.unblockedCount}</b>`,
          ...(perm.isPlatformAdmin && globalCleared > 0
            ? [`• Global Restrictions Cleared: <b>${globalCleared}</b>`]
            : []),
          '<i>Bot command access has been restored.</i>',
        ].join('\n');
      } else {
        replyText = `ℹ️ <b>No Active Restriction Found</b>\nTelegram User ID <code>${escapeHtml(targetId)}</code> is not currently blocked in <b>${escapeHtml(groupTitle)}</b>.`;
      }
      break;
    }
  }

  const sent = await sendTelegramMessage({
    chatId: chat.id,
    text: replyText,
    parseMode: 'HTML',
    replyToMessageId: replyToId,
  });

  return {
    handled: sent.ok,
    failed: !sent.ok,
    reason: `antiflood_${cmd}`,
    command: cmd,
    replyMessageId: sent.ok ? sent.messageId : undefined,
  };
}
