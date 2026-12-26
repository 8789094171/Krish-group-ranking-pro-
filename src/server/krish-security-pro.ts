/**
 * KRISH GROUP RANKING PRO — KRISH SECURITY PRO Engine
 * Complete production moderation, protection, content/profile/emoji/sticker filters,
 * Night Mode scheduler, Join Verification & CAPTCHA, Force Subscription,
 * Recurring Messages (time-based & every-N-messages), Admin Report Alerts,
 * Moderation Log Group forwarding, and Kawaii Admin Settings UI.
 */

import { and, desc, eq, lte, sql } from 'drizzle-orm';
import { db, pool } from '../db/index.ts';
import {
  activityEvents,
  dailyScores,
  groupApprovals,
  groupBans,
  groupFloodConfigs,
  groupForceSubChannels,
  groupKeywords,
  groupLogConfig,
  groupMembers,
  groupMessagePolicies,
  groupPendingCaptchas,
  groupRecurringMessages,
  groupSecurityProConfigs,
  groupSettings,
  groupUserStats,
  groupWarnings,
  groups,
  moderationLogs,
} from '../db/schema.ts';
import { getActiveBotContext } from './bot-context.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import { formatKawaiiCard } from './bot-reply-formatter.ts';
import { isAuthorizedTelegramAdmin } from './broadcast.ts';
import type {
  BroadcastCommandMessage,
  TelegramCallbackQuery,
} from './broadcast-commands.ts';
import { isMemberAllFree } from './free-permissions.ts';
import { isUserApprovedInGroup } from './group-approval-system.ts';
import { isBotOwner } from './group-removal-system.ts';
import {
  getGroupProtectionConfig,
  updateGroupProtectionConfig,
} from './advanced-protection-system.ts';
import {
  getOrCreateGroupMessagePolicy,
  logModerationAction,
  markRetainedMessageDeleted,
  updateGroupMessagePolicy,
} from './message-retention.ts';
import { getOrCreateGroupSettings, updateGroupSettings } from './platform.ts';
import {
  answerTelegramCallbackQuery,
  banTelegramChatMember,
  deleteTelegramMessage,
  editTelegramMessageText,
  getCustomEmojiStickers,
  getTelegramChatMember,
  getTelegramUserProfilePhotoCount,
  isTelegramChatAdministrator,
  pinTelegramChatMessage,
  restrictTelegramChatMember,
  sendTelegramMessage,
  setTelegramChatPermissions,
  unbanTelegramChatMember,
  verifyTelegramForceSubTarget,
} from './telegram.ts';

export const SECURITY_PRO_COMMAND_NAMES = new Set<string>([
  'secsettings',
  'securitypro',
  'protectmenu',
  'warnlimit',
  'useractivity',
  'nightmode',
  'banstickerset',
  'unbanstickerset',
  'stickerfilter',
  'banemojiset',
  'unbanemojiset',
  'emojiprotect',
  'shortnamefilter',
  'usernamefilter',
  'photofilter',
  'fsub',
  'addfsub',
  'delfsub',
  'fsublist',
  'recurring',
  'addrecurring',
  'delrecurring',
  'togglerecurring',
]);

const HEADER = '୨୧ KRISH SECURITY PRO ୨୧';

let schemaEnsured = false;
let schemaEnsurePromise: Promise<void> | null = null;

export async function ensureSecurityProTables(): Promise<void> {
  if (schemaEnsured) return;
  if (schemaEnsurePromise) return schemaEnsurePromise;

  schemaEnsurePromise = (async () => {
    try {
      await pool.query('SELECT 1 FROM group_security_pro_configs LIMIT 1');
      await pool.query('SELECT 1 FROM group_force_sub_channels LIMIT 1');
      await pool.query('SELECT 1 FROM group_recurring_messages LIMIT 1');
      await pool.query('SELECT 1 FROM group_pending_captchas LIMIT 1');
      schemaEnsured = true;
      return;
    } catch {
      // Create missing tables idempotently
    }

    await pool.query(`
      CREATE TABLE IF NOT EXISTS group_security_pro_configs (
        id SERIAL PRIMARY KEY,
        group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
        telegram_chat_id TEXT NOT NULL UNIQUE,
        warn_threshold INTEGER NOT NULL DEFAULT 3,
        warn_action TEXT NOT NULL DEFAULT 'mute',
        warn_mute_minutes INTEGER NOT NULL DEFAULT 60,
        default_mute_minutes INTEGER NOT NULL DEFAULT 60,
        protect_admins BOOLEAN NOT NULL DEFAULT TRUE,
        mod_log_notify_admins BOOLEAN NOT NULL DEFAULT TRUE,
        flood_response TEXT NOT NULL DEFAULT 'mute',
        sticker_spam_enabled BOOLEAN NOT NULL DEFAULT FALSE,
        sticker_spam_max INTEGER NOT NULL DEFAULT 5,
        sticker_spam_window_seconds INTEGER NOT NULL DEFAULT 10,
        sticker_spam_action TEXT NOT NULL DEFAULT 'delete',
        night_mode_enabled BOOLEAN NOT NULL DEFAULT FALSE,
        night_mode_start TEXT NOT NULL DEFAULT '23:00',
        night_mode_end TEXT NOT NULL DEFAULT '07:00',
        night_mode_timezone TEXT NOT NULL DEFAULT 'UTC',
        night_mode_mode TEXT NOT NULL DEFAULT 'full_lock',
        night_mode_is_locked_now BOOLEAN NOT NULL DEFAULT FALSE,
        night_mode_last_changed_at TIMESTAMPTZ,
        banned_sticker_sets JSONB NOT NULL DEFAULT '[]'::jsonb,
        block_all_custom_emojis BOOLEAN NOT NULL DEFAULT FALSE,
        max_custom_emojis INTEGER NOT NULL DEFAULT 0,
        banned_custom_emoji_sets JSONB NOT NULL DEFAULT '[]'::jsonb,
        custom_emoji_action TEXT NOT NULL DEFAULT 'delete',
        short_name_filter_enabled BOOLEAN NOT NULL DEFAULT FALSE,
        min_name_length INTEGER NOT NULL DEFAULT 2,
        short_name_action TEXT NOT NULL DEFAULT 'delete',
        missing_username_filter_enabled BOOLEAN NOT NULL DEFAULT FALSE,
        missing_username_action TEXT NOT NULL DEFAULT 'delete',
        missing_photo_filter_enabled BOOLEAN NOT NULL DEFAULT FALSE,
        missing_photo_action TEXT NOT NULL DEFAULT 'delete',
        check_profile_on_join BOOLEAN NOT NULL DEFAULT TRUE,
        check_profile_on_message BOOLEAN NOT NULL DEFAULT TRUE,
        join_captcha_enabled BOOLEAN NOT NULL DEFAULT FALSE,
        join_captcha_mode TEXT NOT NULL DEFAULT 'button',
        join_captcha_timeout_seconds INTEGER NOT NULL DEFAULT 120,
        join_captcha_fail_action TEXT NOT NULL DEFAULT 'kick',
        force_sub_enabled BOOLEAN NOT NULL DEFAULT FALSE,
        force_sub_delete_message BOOLEAN NOT NULL DEFAULT TRUE,
        force_sub_mute_unverified BOOLEAN NOT NULL DEFAULT FALSE,
        force_sub_exempt_admins BOOLEAN NOT NULL DEFAULT TRUE,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_secpro_cfg_group ON group_security_pro_configs (group_id);
      CREATE INDEX IF NOT EXISTS idx_secpro_cfg_night ON group_security_pro_configs (night_mode_enabled);

      CREATE TABLE IF NOT EXISTS group_force_sub_channels (
        id SERIAL PRIMARY KEY,
        group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
        telegram_chat_id TEXT NOT NULL,
        channel_chat_id TEXT NOT NULL,
        channel_username TEXT,
        channel_title TEXT NOT NULL DEFAULT 'Channel',
        invite_link TEXT,
        is_private BOOLEAN NOT NULL DEFAULT FALSE,
        added_by_telegram_id TEXT NOT NULL DEFAULT 'system',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_group_fsub_chat_channel
        ON group_force_sub_channels (telegram_chat_id, channel_chat_id);
      CREATE INDEX IF NOT EXISTS idx_group_fsub_group
        ON group_force_sub_channels (group_id);

      CREATE TABLE IF NOT EXISTS group_recurring_messages (
        id SERIAL PRIMARY KEY,
        group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
        telegram_chat_id TEXT NOT NULL,
        message_text TEXT NOT NULL,
        buttons_json JSONB NOT NULL DEFAULT '[]'::jsonb,
        schedule_mode TEXT NOT NULL DEFAULT 'interval',
        interval_minutes INTEGER NOT NULL DEFAULT 60,
        every_n_messages INTEGER NOT NULL DEFAULT 0,
        messages_since_last INTEGER NOT NULL DEFAULT 0,
        pin_message BOOLEAN NOT NULL DEFAULT FALSE,
        delete_previous BOOLEAN NOT NULL DEFAULT FALSE,
        last_sent_message_id INTEGER,
        is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
        next_run_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        last_sent_at TIMESTAMPTZ,
        created_by_telegram_id TEXT NOT NULL DEFAULT 'system',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_recurring_due
        ON group_recurring_messages (is_enabled, schedule_mode, next_run_at);
      CREATE INDEX IF NOT EXISTS idx_recurring_chat
        ON group_recurring_messages (telegram_chat_id, is_enabled);

      CREATE TABLE IF NOT EXISTS group_pending_captchas (
        id SERIAL PRIMARY KEY,
        group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
        telegram_chat_id TEXT NOT NULL,
        target_telegram_user_id TEXT NOT NULL,
        target_name TEXT NOT NULL DEFAULT 'Member',
        prompt_message_id INTEGER,
        status TEXT NOT NULL DEFAULT 'pending',
        expires_at TIMESTAMPTZ NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_pending_captcha_expiry
        ON group_pending_captchas (status, expires_at);
      CREATE INDEX IF NOT EXISTS idx_pending_captcha_lookup
        ON group_pending_captchas (telegram_chat_id, target_telegram_user_id, status);
    `);

    schemaEnsured = true;
  })().finally(() => {
    schemaEnsurePromise = null;
  });

  return schemaEnsurePromise;
}

// ============================================================
// CACHES & DEDUPLICATION
// ============================================================

const secProConfigCache = new Map<
  string,
  { row: typeof groupSecurityProConfigs.$inferSelect; expiresAt: number }
>();
const fsubChannelsCache = new Map<
  string,
  { rows: Array<typeof groupForceSubChannels.$inferSelect>; expiresAt: number }
>();
const fsubMemberCache = new Map<
  string,
  { subscribed: boolean; inaccessible?: boolean; expiresAt: number }
>();
const customEmojiSetCache = new Map<string, { setName: string | null; expiresAt: number }>();
const profilePhotoCountCache = new Map<string, { count: number; expiresAt: number }>();
const stickerBurstMap = new Map<string, number[]>();
const fsubReminderCooldownMap = new Map<string, number>();
const messageRuleDedupMap = new Map<string, number>();

export function invalidateSecurityProConfigCache(chatId?: string | number): void {
  if (chatId !== undefined) {
    secProConfigCache.delete(String(chatId));
    return;
  }
  secProConfigCache.clear();
}

export function invalidateForceSubCache(chatId?: string | number): void {
  if (chatId !== undefined) {
    fsubChannelsCache.delete(String(chatId));
    return;
  }
  fsubChannelsCache.clear();
}

function markSecurityDedupOnce(key: string, ttlMs = 30_000): boolean {
  const now = Date.now();
  const prev = messageRuleDedupMap.get(key);
  if (prev && now - prev < ttlMs) return false;
  messageRuleDedupMap.set(key, now);
  if (messageRuleDedupMap.size > 1500) {
    for (const [k, ts] of messageRuleDedupMap.entries()) {
      if (now - ts > ttlMs) messageRuleDedupMap.delete(k);
    }
  }
  return true;
}

// ============================================================
// CONFIG LOAD & UPDATE HELPERS
// ============================================================

export async function getOrCreateSecurityProConfig(
  groupId: number,
  telegramChatId: string
): Promise<typeof groupSecurityProConfigs.$inferSelect> {
  await ensureSecurityProTables();
  const now = Date.now();
  const cached = secProConfigCache.get(telegramChatId);
  if (cached && cached.expiresAt > now) {
    return cached.row;
  }

  const [existing] = await db
    .select()
    .from(groupSecurityProConfigs)
    .where(eq(groupSecurityProConfigs.telegramChatId, telegramChatId))
    .limit(1);

  if (existing) {
    secProConfigCache.set(telegramChatId, { row: existing, expiresAt: now + 10_000 });
    return existing;
  }

  const [inserted] = await db
    .insert(groupSecurityProConfigs)
    .values({
      groupId,
      telegramChatId,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: groupSecurityProConfigs.telegramChatId,
      set: { groupId, updatedAt: new Date() },
    })
    .returning();

  secProConfigCache.set(telegramChatId, { row: inserted, expiresAt: now + 10_000 });
  return inserted;
}

export async function updateSecurityProConfig(
  groupId: number,
  telegramChatId: string,
  patch: Partial<typeof groupSecurityProConfigs.$inferInsert>
): Promise<typeof groupSecurityProConfigs.$inferSelect> {
  await getOrCreateSecurityProConfig(groupId, telegramChatId);
  const [updated] = await db
    .update(groupSecurityProConfigs)
    .set({
      ...patch,
      updatedAt: new Date(),
    })
    .where(eq(groupSecurityProConfigs.telegramChatId, telegramChatId))
    .returning();

  secProConfigCache.set(telegramChatId, { row: updated, expiresAt: Date.now() + 10_000 });
  return updated;
}

// ============================================================
// PERMISSION & PARSING HELPERS
// ============================================================

export async function verifySecurityProAdmin(params: {
  chatId: string | number;
  userId?: number;
  username?: string;
  senderChatId?: number | string;
}): Promise<{ allowed: boolean; role: string }> {
  if (!params.userId) return { allowed: false, role: 'Unknown' };
  if (
    params.userId === 1087968824 &&
    params.senderChatId !== undefined &&
    String(params.senderChatId) === String(params.chatId)
  ) {
    return { allowed: true, role: 'Anonymous Admin' };
  }
  if (await isBotOwner(params.userId, params.username)) {
    return { allowed: true, role: 'Bot Owner' };
  }
  const plat = await isAuthorizedTelegramAdmin(params.userId, params.username);
  if (plat.authorized) {
    return { allowed: true, role: 'Platform Admin' };
  }
  const tgAdmin = await isTelegramChatAdministrator(params.chatId, params.userId);
  if (tgAdmin.isAdmin) {
    return {
      allowed: true,
      role: tgAdmin.status === 'creator' ? 'Group Owner' : 'Group Admin',
    };
  }
  return { allowed: false, role: 'Member' };
}

export async function isSecurityProProtectedMember(
  groupId: number,
  chatId: string,
  userId: number,
  username?: string,
  senderChatId?: number | string
): Promise<boolean> {
  if (
    userId === 1087968824 &&
    senderChatId !== undefined &&
    String(senderChatId) === String(chatId)
  ) {
    return true;
  }
  if (await isBotOwner(userId, username)) return true;
  const plat = await isAuthorizedTelegramAdmin(userId, username);
  if (plat.authorized) return true;
  const [free, approved, tgAdmin] = await Promise.all([
    isMemberAllFree(groupId, userId),
    isUserApprovedInGroup(chatId, userId),
    isTelegramChatAdministrator(chatId, userId),
  ]);
  return free || approved || tgAdmin.isAdmin;
}

export type EnforcementActionType = 'delete' | 'warn' | 'mute' | 'kick' | 'ban';

export function normalizeEnforcementAction(
  raw: string | undefined,
  fallback: EnforcementActionType = 'delete'
): EnforcementActionType {
  const clean = (raw || '').trim().toLowerCase();
  if (
    clean === 'delete' ||
    clean === 'warn' ||
    clean === 'mute' ||
    clean === 'kick' ||
    clean === 'ban'
  ) {
    return clean;
  }
  return fallback;
}

/**
 * Parses durations like `30s`, `15m`, `2h`, `7d`, `1w`.
 * Returns null if token is not a duration.
 */
export function parseDurationTokenSeconds(token?: string | null): number | null {
  if (!token) return null;
  const match = token.trim().toLowerCase().match(/^(\d{1,4})(s|sec|secs|m|min|mins|h|hr|hrs|d|day|days|w|wk|wks)$/);
  if (!match) return null;
  const num = Number(match[1]);
  if (!Number.isFinite(num) || num <= 0) return null;
  const unit = match[2];
  if (unit.startsWith('s')) return Math.min(num, 365 * 86400);
  if (unit.startsWith('m')) return Math.min(num * 60, 365 * 86400);
  if (unit.startsWith('h')) return Math.min(num * 3600, 365 * 86400);
  if (unit.startsWith('d')) return Math.min(num * 86400, 365 * 86400);
  if (unit.startsWith('w')) return Math.min(num * 7 * 86400, 365 * 86400);
  return null;
}

export function formatSecondsHuman(totalSeconds: number): string {
  if (totalSeconds < 60) return `${totalSeconds}s`;
  if (totalSeconds < 3600) return `${Math.round(totalSeconds / 60)}m`;
  if (totalSeconds < 86400) return `${Math.round((totalSeconds / 3600) * 10) / 10}h`;
  return `${Math.round((totalSeconds / 86400) * 10) / 10}d`;
}

function validateSafeHttpUrl(rawUrl: string): string | null {
  const clean = rawUrl.trim();
  if (!clean) return null;
  try {
    const parsed = new URL(clean);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

// ============================================================
// SHARED VIOLATION / WARNING PUNISHMENT EXECUTOR
// ============================================================

export async function issueWarningWithAutoAction(params: {
  group: typeof groups.$inferSelect;
  chatId: string;
  targetUserId: number;
  targetName: string;
  targetUsername?: string | null;
  actorTelegramId: string;
  actorName: string;
  reason: string;
  messageId?: number;
}): Promise<{
  warnCount: number;
  warnThreshold: number;
  autoActionExecuted: string | null;
  autoActionError?: string;
}> {
  const cfg = await getOrCreateSecurityProConfig(params.group.id, params.chatId);
  const threshold = Math.max(1, Math.min(20, cfg.warnThreshold || 3));

  await db.insert(groupWarnings).values({
    groupId: params.group.id,
    telegramChatId: params.chatId,
    targetTelegramUserId: String(params.targetUserId),
    targetName: params.targetName.slice(0, 120),
    reason: params.reason.slice(0, 300),
    issuedByTelegramUserId: params.actorTelegramId,
    issuedByName: params.actorName.slice(0, 120),
    isActive: true,
    createdAt: new Date(),
  });

  const [cntRow] = await db
    .select({ cnt: sql<number>`count(*)::int` })
    .from(groupWarnings)
    .where(
      and(
        eq(groupWarnings.groupId, params.group.id),
        eq(groupWarnings.targetTelegramUserId, String(params.targetUserId)),
        eq(groupWarnings.isActive, true)
      )
    );
  const warnCount = cntRow?.cnt ?? 1;

  let autoActionExecuted: string | null = null;
  let autoActionError: string | undefined;

  if (warnCount >= threshold) {
    const action = normalizeEnforcementAction(cfg.warnAction, 'mute');
    if (action === 'mute') {
      const durSec = Math.max(60, (cfg.warnMuteMinutes || 60) * 60);
      const res = await restrictTelegramChatMember({
        chatId: params.chatId,
        userId: params.targetUserId,
        permissions: { can_send_messages: false },
        untilDateUnix: Math.floor(Date.now() / 1000) + durSec,
      });
      if (res.ok) {
        autoActionExecuted = `muted for ${formatSecondsHuman(durSec)}`;
      } else {
        autoActionError = res.error;
      }
    } else if (action === 'kick') {
      const banRes = await banTelegramChatMember({
        chatId: params.chatId,
        userId: params.targetUserId,
      });
      if (banRes.ok) {
        await unbanTelegramChatMember({
          chatId: params.chatId,
          userId: params.targetUserId,
          onlyIfBanned: true,
        }).catch(() => {});
        autoActionExecuted = 'kicked from group';
      } else {
        autoActionError = banRes.error;
      }
    } else if (action === 'ban') {
      const banRes = await banTelegramChatMember({
        chatId: params.chatId,
        userId: params.targetUserId,
      });
      if (banRes.ok) {
        await db
          .insert(groupBans)
          .values({
            groupId: params.group.id,
            telegramChatId: params.chatId,
            telegramUserId: String(params.targetUserId),
            firstName: params.targetName.slice(0, 120),
            username: params.targetUsername || null,
            bannedByUserId: params.actorTelegramId,
            reason: `Warn threshold (${warnCount}/${threshold}): ${params.reason}`.slice(0, 300),
          })
          .onConflictDoUpdate({
            target: [groupBans.groupId, groupBans.telegramUserId],
            set: {
              firstName: params.targetName.slice(0, 120),
              username: params.targetUsername || null,
              bannedByUserId: params.actorTelegramId,
              reason: `Warn threshold (${warnCount}/${threshold}): ${params.reason}`.slice(0, 300),
            },
          })
          .catch(() => {});
        autoActionExecuted = 'banned permanently';
      } else {
        autoActionError = banRes.error;
      }
    } else if (action === 'delete' && params.messageId) {
      const del = await deleteTelegramMessage({
        chatId: params.chatId,
        messageId: params.messageId,
      });
      if (del.ok) autoActionExecuted = 'message deleted';
    }

    if (autoActionExecuted) {
      // Reset active warnings after threshold punishment triggers
      await db
        .update(groupWarnings)
        .set({ isActive: false })
        .where(
          and(
            eq(groupWarnings.groupId, params.group.id),
            eq(groupWarnings.targetTelegramUserId, String(params.targetUserId)),
            eq(groupWarnings.isActive, true)
          )
        );
      await logModerationAction({
        groupId: params.group.id,
        telegramChatId: params.chatId,
        action: `warn_threshold_${action}`,
        targetTelegramId: params.targetUserId,
        targetName: params.targetName,
        actorTelegramId: params.actorTelegramId,
        actorName: params.actorName,
        reason: `Reached ${warnCount}/${threshold} warnings -> ${autoActionExecuted}`,
        telegramMessageId: params.messageId ?? null,
      });
    }
  }

  return { warnCount, warnThreshold: threshold, autoActionExecuted, autoActionError };
}

export async function executeSecurityProRuleAction(params: {
  group: typeof groups.$inferSelect;
  chatId: string;
  messageId?: number;
  userId: number;
  firstName?: string;
  username?: string;
  action: EnforcementActionType;
  ruleKey: string;
  reason: string;
}): Promise<void> {
  const dedupKey = params.messageId
    ? `${params.chatId}:${params.messageId}:${params.ruleKey}`
    : `${params.chatId}:u${params.userId}:${params.ruleKey}`;
  if (!markSecurityDedupOnce(dedupKey, 20_000)) return;

  const targetName =
    params.firstName || (params.username ? `@${params.username}` : `User ${params.userId}`);

  if (params.messageId && params.group.canDeleteMessages) {
    const del = await deleteTelegramMessage({
      chatId: params.chatId,
      messageId: params.messageId,
    }).catch(() => ({ ok: false }));
    if (del.ok) {
      await markRetainedMessageDeleted(params.chatId, params.messageId).catch(() => {});
    }
  }

  if (params.action === 'warn') {
    const res = await issueWarningWithAutoAction({
      group: params.group,
      chatId: params.chatId,
      targetUserId: params.userId,
      targetName,
      targetUsername: params.username,
      actorTelegramId: 'security_pro',
      actorName: 'KRISH SECURITY PRO',
      reason: params.reason,
      messageId: params.messageId,
    });
    await sendTelegramMessage({
      chatId: params.chatId,
      parseMode: 'HTML',
      text: formatKawaiiCard({
        theme: 'security',
        headerLabel: HEADER,
        title: 'SECURITY WARNING ISSUED',
        statusBadge: `WARN ${res.warnCount}/${res.warnThreshold}`,
        lines: [
          `❖ <b>Member:</b> ${escapeHtml(targetName)} (<code>${params.userId}</code>)`,
          `❖ <b>Reason:</b> ${escapeHtml(params.reason)}`,
          ...(res.autoActionExecuted
            ? [`❖ <b>Threshold Reached:</b> <b>${escapeHtml(res.autoActionExecuted.toUpperCase())}</b>`]
            : []),
        ],
      }),
    }).catch(() => {});
  } else if (params.action === 'mute' && params.group.canRestrictMembers) {
    const cfg = await getOrCreateSecurityProConfig(params.group.id, params.chatId);
    const durSec = Math.max(60, (cfg.defaultMuteMinutes || 60) * 60);
    await restrictTelegramChatMember({
      chatId: params.chatId,
      userId: params.userId,
      permissions: { can_send_messages: false },
      untilDateUnix: Math.floor(Date.now() / 1000) + durSec,
    }).catch(() => {});
  } else if (params.action === 'kick' && params.group.canRestrictMembers) {
    const banRes = await banTelegramChatMember({
      chatId: params.chatId,
      userId: params.userId,
    }).catch(() => ({ ok: false }));
    if (banRes.ok) {
      await unbanTelegramChatMember({
        chatId: params.chatId,
        userId: params.userId,
        onlyIfBanned: true,
      }).catch(() => {});
    }
  } else if (params.action === 'ban' && params.group.canRestrictMembers) {
    await banTelegramChatMember({
      chatId: params.chatId,
      userId: params.userId,
    }).catch(() => {});
  }

  await logModerationAction({
    groupId: params.group.id,
    telegramChatId: params.chatId,
    action: `${params.ruleKey}_${params.action}`,
    targetTelegramId: params.userId,
    targetName,
    actorTelegramId: 'security_pro',
    actorName: 'KRISH SECURITY PRO',
    reason: params.reason,
    telegramMessageId: params.messageId ?? null,
  });
}

// ============================================================
// NIGHT MODE HELPERS
// ============================================================

function parseHhMmToMinutes(raw: string): number | null {
  const m = raw.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

function getCurrentMinutesInTimezone(tz: string): number {
  let safeTz = tz || 'UTC';
  try {
    const formatted = new Intl.DateTimeFormat('en-GB', {
      timeZone: safeTz,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date());
    const [hStr, mStr] = formatted.split(':');
    const h = Number(hStr) % 24;
    const m = Number(mStr);
    if (Number.isFinite(h) && Number.isFinite(m)) {
      return h * 60 + m;
    }
  } catch {
    safeTz = 'UTC';
  }
  const now = new Date();
  return now.getUTCHours() * 60 + now.getUTCMinutes();
}

export function isTimeWithinNightWindow(
  currentMin: number,
  startHhMm: string,
  endHhMm: string
): boolean {
  const start = parseHhMmToMinutes(startHhMm);
  const end = parseHhMmToMinutes(endHhMm);
  if (start === null || end === null || start === end) return false;
  if (start < end) {
    return currentMin >= start && currentMin < end;
  }
  // Overnight window e.g. 23:00 -> 07:00
  return currentMin >= start || currentMin < end;
}

function isValidTimeZoneName(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export async function applyNightModeChatPermissions(params: {
  chatId: string;
  lock: boolean;
  mode: string;
}): Promise<{ ok: boolean; error?: string }> {
  if (params.lock) {
    if (params.mode === 'media_lock') {
      return await setTelegramChatPermissions({
        chatId: params.chatId,
        permissions: {
          can_send_messages: true,
          can_send_audios: false,
          can_send_documents: false,
          can_send_photos: false,
          can_send_videos: false,
          can_send_polls: false,
          can_send_other_messages: false,
          can_add_web_page_previews: false,
        },
      });
    }
    return await setTelegramChatPermissions({
      chatId: params.chatId,
      permissions: {
        can_send_messages: false,
        can_send_other_messages: false,
      },
    });
  }

  return await setTelegramChatPermissions({
    chatId: params.chatId,
    permissions: {
      can_send_messages: true,
      can_send_audios: true,
      can_send_documents: true,
      can_send_photos: true,
      can_send_videos: true,
      can_send_polls: true,
      can_send_other_messages: true,
      can_add_web_page_previews: true,
    },
  });
}

// ============================================================
// FORCE SUBSCRIBE HELPERS
// ============================================================

export async function getCachedForceSubChannels(
  chatId: string
): Promise<Array<typeof groupForceSubChannels.$inferSelect>> {
  await ensureSecurityProTables();
  const now = Date.now();
  const cached = fsubChannelsCache.get(chatId);
  if (cached && cached.expiresAt > now) {
    return cached.rows;
  }
  const rows = await db
    .select()
    .from(groupForceSubChannels)
    .where(eq(groupForceSubChannels.telegramChatId, chatId))
    .orderBy(groupForceSubChannels.id);
  fsubChannelsCache.set(chatId, { rows, expiresAt: now + 20_000 });
  return rows;
}

export async function checkUserForceSubStatus(params: {
  chatId: string;
  userId: number;
}): Promise<{
  ok: boolean;
  missingChannels: Array<typeof groupForceSubChannels.$inferSelect>;
  inaccessibleChannels: Array<typeof groupForceSubChannels.$inferSelect>;
}> {
  const channels = await getCachedForceSubChannels(params.chatId);
  if (channels.length === 0) {
    return { ok: true, missingChannels: [], inaccessibleChannels: [] };
  }

  const missingChannels: Array<typeof groupForceSubChannels.$inferSelect> = [];
  const inaccessibleChannels: Array<typeof groupForceSubChannels.$inferSelect> = [];
  const now = Date.now();

  for (const ch of channels) {
    const cacheKey = `${ch.channelChatId}:${params.userId}`;
    const cached = fsubMemberCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      if (cached.inaccessible) {
        inaccessibleChannels.push(ch);
      } else if (!cached.subscribed) {
        missingChannels.push(ch);
      }
      continue;
    }

    const memberRes = await getTelegramChatMember(ch.channelChatId, params.userId);
    if (!memberRes.ok) {
      const desc = (memberRes.error || '').toLowerCase();
      if (
        desc.includes('member list is inaccessible') ||
        desc.includes('chat not found') ||
        desc.includes('not enough rights')
      ) {
        fsubMemberCache.set(cacheKey, {
          subscribed: true,
          inaccessible: true,
          expiresAt: now + 60_000,
        });
        inaccessibleChannels.push(ch);
        continue;
      }
      missingChannels.push(ch);
      continue;
    }

    const status = memberRes.member.status;
    const isSubscribed =
      status === 'creator' ||
      status === 'administrator' ||
      status === 'member' ||
      (status === 'restricted' && memberRes.member.is_member === true);

    fsubMemberCache.set(cacheKey, {
      subscribed: isSubscribed,
      expiresAt: now + (isSubscribed ? 60_000 : 8_000),
    });

    if (!isSubscribed) {
      missingChannels.push(ch);
    }
  }

  return {
    ok: missingChannels.length === 0,
    missingChannels,
    inaccessibleChannels,
  };
}

function buildForceSubChannelUrl(
  ch: typeof groupForceSubChannels.$inferSelect
): string | null {
  if (ch.inviteLink) {
    const valid = validateSafeHttpUrl(ch.inviteLink);
    if (valid) return valid;
  }
  if (ch.channelUsername) {
    const clean = ch.channelUsername.replace(/^@/, '');
    return `https://t.me/${clean}`;
  }
  return null;
}

// ============================================================
// CUSTOM EMOJI & STICKER METADATA HELPERS
// ============================================================

async function resolveCustomEmojiSetNames(customEmojiIds: string[]): Promise<Map<string, string | null>> {
  const result = new Map<string, string | null>();
  const toFetch: string[] = [];
  const now = Date.now();

  for (const id of customEmojiIds) {
    const cached = customEmojiSetCache.get(id);
    if (cached && cached.expiresAt > now) {
      result.set(id, cached.setName);
    } else {
      toFetch.push(id);
    }
  }

  if (toFetch.length > 0) {
    const apiRes = await getCustomEmojiStickers(toFetch.slice(0, 50));
    if (apiRes.ok) {
      for (const st of apiRes.stickers) {
        const setName = st.set_name ? st.set_name.toLowerCase() : null;
        if (st.custom_emoji_id) {
          customEmojiSetCache.set(st.custom_emoji_id, { setName, expiresAt: now + 30 * 60_000 });
          result.set(st.custom_emoji_id, setName);
        }
      }
    }
  }

  return result;
}

async function getCachedProfilePhotoCount(userId: number): Promise<number | null> {
  const key = String(userId);
  const now = Date.now();
  const cached = profilePhotoCountCache.get(key);
  if (cached && cached.expiresAt > now) {
    return cached.count;
  }
  const res = await getTelegramUserProfilePhotoCount(userId);
  if (!res.ok) return null;
  profilePhotoCountCache.set(key, { count: res.totalCount, expiresAt: now + 10 * 60_000 });
  if (profilePhotoCountCache.size > 1000) {
    const first = profilePhotoCountCache.keys().next().value;
    if (first !== undefined) profilePhotoCountCache.delete(first);
  }
  return res.totalCount;
}

// ============================================================
// RECURRING MESSAGE DISPATCHER
// ============================================================

export async function dispatchRecurringMessageItem(
  item: typeof groupRecurringMessages.$inferSelect
): Promise<{ ok: boolean; messageId?: number }> {
  const buttons = Array.isArray(item.buttonsJson)
    ? item.buttonsJson
        .map((b) => {
          const url = validateSafeHttpUrl(b.url || '');
          return url ? { text: String(b.text || 'Open').slice(0, 48), url } : null;
        })
        .filter((b): b is { text: string; url: string } => Boolean(b))
    : [];

  if (item.deletePrevious && item.lastSentMessageId) {
    await deleteTelegramMessage({
      chatId: item.telegramChatId,
      messageId: item.lastSentMessageId,
    }).catch(() => {});
  }

  const cardText = formatKawaiiCard({
    theme: 'group',
    headerLabel: HEADER,
    title: 'RECURRING GROUP NOTICE',
    lines: [escapeHtml(item.messageText)],
    footer:
      item.scheduleMode === 'every_n_messages'
        ? `Posted every ${item.everyNMessages} messages`
        : `Scheduled every ${item.intervalMinutes} minutes`,
  });

  const sent = await sendTelegramMessage({
    chatId: item.telegramChatId,
    parseMode: 'HTML',
    text: cardText,
    replyMarkup:
      buttons.length > 0
        ? { inline_keyboard: buttons.map((b) => [b]) }
        : undefined,
  });

  if (!sent.ok) {
    return { ok: false };
  }

  if (item.pinMessage) {
    await pinTelegramChatMessage(item.telegramChatId, sent.messageId, true).catch(() => {});
  }

  await db
    .update(groupRecurringMessages)
    .set({
      lastSentMessageId: sent.messageId,
      lastSentAt: new Date(),
      messagesSinceLast: 0,
      updatedAt: new Date(),
    })
    .where(eq(groupRecurringMessages.id, item.id))
    .catch(() => {});

  return { ok: true, messageId: sent.messageId };
}

// ============================================================
// INCOMING MESSAGE ENFORCEMENT ENGINE (Ranking Pipeline Hook)
// ============================================================

export async function enforceSecurityProIncomingMessage(params: {
  group: typeof groups.$inferSelect;
  chatId: string;
  msg: BroadcastCommandMessage;
}): Promise<{ blocked: boolean; reason?: string }> {
  await ensureSecurityProTables();
  const from = params.msg.from;
  if (!from || from.is_bot) return { blocked: false };

  const cfg = await getOrCreateSecurityProConfig(params.group.id, params.chatId);
  const msgAny = params.msg as BroadcastCommandMessage & {
    entities?: Array<{ type?: string; custom_emoji_id?: string }>;
    caption_entities?: Array<{ type?: string; custom_emoji_id?: string }>;
    sticker?: { set_name?: string; is_animated?: boolean; is_video?: boolean; emoji?: string };
    voice?: unknown;
    animation?: unknown;
  };

  const isExempt = await isSecurityProProtectedMember(
    params.group.id,
    params.chatId,
    from.id,
    from.username,
    params.msg.sender_chat?.id
  );

  if (!isExempt) {
    // 1. Night Mode enforcement
    if (cfg.nightModeEnabled && cfg.nightModeIsLockedNow) {
      const hasMediaOrSticker = Boolean(
        params.msg.photo?.length ||
          params.msg.video ||
          params.msg.document ||
          msgAny.sticker ||
          msgAny.voice ||
          msgAny.animation
      );
      if (cfg.nightModeMode === 'full_lock' || hasMediaOrSticker) {
        if (params.group.canDeleteMessages && params.msg.message_id) {
          await deleteTelegramMessage({
            chatId: params.chatId,
            messageId: params.msg.message_id,
          }).catch(() => {});
          await markRetainedMessageDeleted(params.chatId, params.msg.message_id).catch(() => {});
        }
        return { blocked: true, reason: 'night_mode_active' };
      }
    }

    // 2. Force Subscription Verification
    if (cfg.forceSubEnabled) {
      const fsubCheck = await checkUserForceSubStatus({
        chatId: params.chatId,
        userId: from.id,
      });
      if (!fsubCheck.ok && fsubCheck.missingChannels.length > 0) {
        if (cfg.forceSubDeleteMessage && params.group.canDeleteMessages && params.msg.message_id) {
          await deleteTelegramMessage({
            chatId: params.chatId,
            messageId: params.msg.message_id,
          }).catch(() => {});
          await markRetainedMessageDeleted(params.chatId, params.msg.message_id).catch(() => {});
        }
        if (cfg.forceSubMuteUnverified && params.group.canRestrictMembers) {
          await restrictTelegramChatMember({
            chatId: params.chatId,
            userId: from.id,
            permissions: { can_send_messages: false },
          }).catch(() => {});
        }

        const cdKey = `${params.chatId}:${from.id}`;
        const lastReminder = fsubReminderCooldownMap.get(cdKey) ?? 0;
        if (Date.now() - lastReminder >= 25_000) {
          fsubReminderCooldownMap.set(cdKey, Date.now());
          const userLabel = from.username
            ? `@${escapeHtml(from.username)}`
            : `<a href="tg://user?id=${from.id}">${escapeHtml(from.first_name || 'Member')}</a>`;

          const urlButtons: Array<Array<{ text: string; url?: string; callback_data?: string }>> = [];
          for (const ch of fsubCheck.missingChannels.slice(0, 5)) {
            const url = buildForceSubChannelUrl(ch);
            if (url) {
              urlButtons.push([{ text: `📢 Join ${ch.channelTitle.slice(0, 24)}`, url }]);
            }
          }
          urlButtons.push([
            {
              text: '✅ I Subscribed — Verify',
              callback_data: `secpro:fsubverify:${params.group.id}:${from.id}`,
            },
          ]);

          await sendTelegramMessage({
            chatId: params.chatId,
            parseMode: 'HTML',
            text: formatKawaiiCard({
              theme: 'security',
              headerLabel: HEADER,
              title: 'CHANNEL SUBSCRIPTION REQUIRED',
              statusBadge: `${fsubCheck.missingChannels.length} REQUIRED`,
              lines: [
                `❖ ${userLabel}, please join the required channel(s) below before chatting in <b>${escapeHtml(params.group.title)}</b>:`,
                ...fsubCheck.missingChannels
                  .slice(0, 5)
                  .map(
                    (c) =>
                      `• <b>${escapeHtml(c.channelTitle)}</b>${c.channelUsername ? ` (@${escapeHtml(c.channelUsername)})` : ''}`
                  ),
              ],
              footer: 'Tap Join above, then tap Verify to unlock messaging immediately.',
            }),
            replyMarkup: { inline_keyboard: urlButtons },
          }).catch(() => {});
        }

        await logModerationAction({
          groupId: params.group.id,
          telegramChatId: params.chatId,
          action: 'force_subscribe_blocked',
          targetTelegramId: from.id,
          targetName: from.first_name || from.username || 'Member',
          reason: `Not subscribed to ${fsubCheck.missingChannels.map((c) => c.channelTitle).join(', ')}`,
          telegramMessageId: params.msg.message_id,
        });
        return { blocked: true, reason: 'force_subscribe_required' };
      }
    }

    // 3. Profile Checks on Message
    if (cfg.checkProfileOnMessage) {
      if (cfg.shortNameFilterEnabled) {
        const fullName = [from.first_name || '', from.last_name || ''].join('').trim();
        if (fullName.length < cfg.minNameLength) {
          await executeSecurityProRuleAction({
            group: params.group,
            chatId: params.chatId,
            messageId: params.msg.message_id,
            userId: from.id,
            firstName: from.first_name,
            username: from.username,
            action: normalizeEnforcementAction(cfg.shortNameAction, 'delete'),
            ruleKey: 'short_name_filter',
            reason: `Display name length (${fullName.length}) below minimum (${cfg.minNameLength})`,
          });
          return { blocked: true, reason: 'short_name_filter' };
        }
      }

      if (cfg.missingUsernameFilterEnabled && !from.username) {
        await executeSecurityProRuleAction({
          group: params.group,
          chatId: params.chatId,
          messageId: params.msg.message_id,
          userId: from.id,
          firstName: from.first_name,
          username: from.username,
          action: normalizeEnforcementAction(cfg.missingUsernameAction, 'delete'),
          ruleKey: 'missing_username_filter',
          reason: 'Account has no public Telegram @username',
        });
        return { blocked: true, reason: 'missing_username_filter' };
      }

      if (cfg.missingPhotoFilterEnabled) {
        const photoCount = await getCachedProfilePhotoCount(from.id);
        if (photoCount === 0) {
          await executeSecurityProRuleAction({
            group: params.group,
            chatId: params.chatId,
            messageId: params.msg.message_id,
            userId: from.id,
            firstName: from.first_name,
            username: from.username,
            action: normalizeEnforcementAction(cfg.missingPhotoAction, 'delete'),
            ruleKey: 'missing_photo_filter',
            reason: 'Account has no profile photo',
          });
          return { blocked: true, reason: 'missing_photo_filter' };
        }
      }
    }

    // 4. Sticker Set Filter & Sticker Spam Protection
    if (msgAny.sticker) {
      const setName = (msgAny.sticker.set_name || '').trim().toLowerCase();
      if (setName && Array.isArray(cfg.bannedStickerSets) && cfg.bannedStickerSets.includes(setName)) {
        await executeSecurityProRuleAction({
          group: params.group,
          chatId: params.chatId,
          messageId: params.msg.message_id,
          userId: from.id,
          firstName: from.first_name,
          username: from.username,
          action: normalizeEnforcementAction(cfg.stickerSpamAction, 'delete'),
          ruleKey: 'banned_sticker_set',
          reason: `Banned sticker pack "${setName}"`,
        });
        return { blocked: true, reason: 'banned_sticker_set' };
      }

      if (cfg.stickerSpamEnabled) {
        const burstKey = `${params.group.id}:${from.id}`;
        const nowMs = Date.now();
        const winMs = Math.max(3, cfg.stickerSpamWindowSeconds) * 1000;
        const arr = (stickerBurstMap.get(burstKey) || []).filter((ts) => nowMs - ts <= winMs);
        arr.push(nowMs);
        stickerBurstMap.set(burstKey, arr);

        if (arr.length > cfg.stickerSpamMax) {
          await executeSecurityProRuleAction({
            group: params.group,
            chatId: params.chatId,
            messageId: params.msg.message_id,
            userId: from.id,
            firstName: from.first_name,
            username: from.username,
            action: normalizeEnforcementAction(cfg.stickerSpamAction, 'delete'),
            ruleKey: 'sticker_spam',
            reason: `Sticker burst exceeded ${cfg.stickerSpamMax} in ${cfg.stickerSpamWindowSeconds}s`,
          });
          return { blocked: true, reason: 'sticker_spam' };
        }
      }
    }

    // 5. Custom Emoji Protection (uses Telegram message entities & getCustomEmojiStickers set_name metadata only)
    const allEntities = [...(msgAny.entities || []), ...(msgAny.caption_entities || [])];
    const customEmojiIds = allEntities
      .filter((e) => e.type === 'custom_emoji' && e.custom_emoji_id)
      .map((e) => String(e.custom_emoji_id));

    if (customEmojiIds.length > 0) {
      const emojiAction = normalizeEnforcementAction(cfg.customEmojiAction, 'delete');
      if (cfg.blockAllCustomEmojis) {
        await executeSecurityProRuleAction({
          group: params.group,
          chatId: params.chatId,
          messageId: params.msg.message_id,
          userId: from.id,
          firstName: from.first_name,
          username: from.username,
          action: emojiAction,
          ruleKey: 'custom_emoji_blocked',
          reason: 'Custom/Premium emojis are disabled in this group',
        });
        return { blocked: true, reason: 'custom_emoji_blocked' };
      }

      if (cfg.maxCustomEmojis > 0 && customEmojiIds.length > cfg.maxCustomEmojis) {
        await executeSecurityProRuleAction({
          group: params.group,
          chatId: params.chatId,
          messageId: params.msg.message_id,
          userId: from.id,
          firstName: from.first_name,
          username: from.username,
          action: emojiAction,
          ruleKey: 'custom_emoji_limit',
          reason: `Custom emojis (${customEmojiIds.length}) exceeded max allowed (${cfg.maxCustomEmojis})`,
        });
        return { blocked: true, reason: 'custom_emoji_limit' };
      }

      if (Array.isArray(cfg.bannedCustomEmojiSets) && cfg.bannedCustomEmojiSets.length > 0) {
        const setMap = await resolveCustomEmojiSetNames(customEmojiIds);
        const bannedLower = new Set(cfg.bannedCustomEmojiSets.map((s) => s.toLowerCase()));
        let matchedBannedSet: string | null = null;
        for (const id of customEmojiIds) {
          const sn = setMap.get(id);
          if (sn && bannedLower.has(sn.toLowerCase())) {
            matchedBannedSet = sn;
            break;
          }
        }
        if (matchedBannedSet) {
          await executeSecurityProRuleAction({
            group: params.group,
            chatId: params.chatId,
            messageId: params.msg.message_id,
            userId: from.id,
            firstName: from.first_name,
            username: from.username,
            action: emojiAction,
            ruleKey: 'banned_custom_emoji_set',
            reason: `Banned custom emoji set "${matchedBannedSet}"`,
          });
          return { blocked: true, reason: 'banned_custom_emoji_set' };
        }
      }
    }
  }

  // 6. Recurring every-N-messages trigger (runs only on non-blocked messages)
  try {
    const everyNRules = await db
      .select()
      .from(groupRecurringMessages)
      .where(
        and(
          eq(groupRecurringMessages.telegramChatId, params.chatId),
          eq(groupRecurringMessages.isEnabled, true),
          eq(groupRecurringMessages.scheduleMode, 'every_n_messages')
        )
      );

    for (const rule of everyNRules) {
      if (rule.everyNMessages <= 0) continue;
      const [bumped] = await db
        .update(groupRecurringMessages)
        .set({
          messagesSinceLast: sql`${groupRecurringMessages.messagesSinceLast} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(groupRecurringMessages.id, rule.id))
        .returning();
      if (bumped && bumped.messagesSinceLast >= bumped.everyNMessages) {
        await dispatchRecurringMessageItem(bumped);
      }
    }
  } catch (err) {
    console.warn('[RecurringMessages] every_n_messages tick skipped:', err);
  }

  return { blocked: false };
}

// (Member join guard is defined right after handleSecurityProCommand)

// ============================================================
// KAWAII INTERACTIVE ADMIN SETTINGS MENU (10 SECTIONS)
// ============================================================

export type SecProSection =
  | 'main'
  | 'mod'
  | 'flood'
  | 'night'
  | 'welcome'
  | 'filters'
  | 'emoji'
  | 'fsub'
  | 'recurring'
  | 'activity'
  | 'logs';

export async function renderSecurityProSettingsPayload(
  group: typeof groups.$inferSelect,
  section: SecProSection = 'main'
): Promise<{ text: string; replyMarkup: Record<string, unknown> }> {
  await ensureSecurityProTables();
  const [cfg, settings, protCfg, fsubRows, recRows, logCfg] = await Promise.all([
    getOrCreateSecurityProConfig(group.id, group.telegramChatId),
    getOrCreateGroupSettings(group.id),
    getGroupProtectionConfig(group.telegramChatId),
    getCachedForceSubChannels(group.telegramChatId),
    db
      .select()
      .from(groupRecurringMessages)
      .where(eq(groupRecurringMessages.telegramChatId, group.telegramChatId))
      .orderBy(desc(groupRecurringMessages.id))
      .limit(6),
    db
      .select()
      .from(groupLogConfig)
      .where(eq(groupLogConfig.telegramChatId, group.telegramChatId))
      .limit(1)
      .then((r) => r[0] ?? null),
  ]);

  const gid = group.id;
  const backRow = [{ text: '« Back to Security Pro Hub', callback_data: `secpro:nav:${gid}:main` }];

  if (section === 'mod') {
    return {
      text: formatKawaiiCard({
        theme: 'security',
        headerLabel: HEADER,
        title: `MODERATION SETTINGS — ${group.title}`,
        statusBadge: `WARN ${cfg.warnThreshold} → ${cfg.warnAction.toUpperCase()}`,
        lines: [
          `❖ <b>Warn Threshold:</b> <b>${cfg.warnThreshold}</b> warnings`,
          `❖ <b>Auto-Action at Limit:</b> <code>${escapeHtml(cfg.warnAction)}</code> (${cfg.warnMuteMinutes}m mute)`,
          `❖ <b>Default Mute Duration:</b> <b>${cfg.defaultMuteMinutes}m</b>`,
          `❖ <b>Protect Group Admins/Owner:</b> <b>${cfg.protectAdmins ? 'ON ✅' : 'OFF'}</b>`,
          `❖ <b>Admin Report Alerts:</b> <b>${cfg.modLogNotifyAdmins ? 'ON ✅' : 'OFF'}</b>`,
          '',
          '<i>Commands: /ban, /unban, /kick, /mute 2h reason, /unmute, /warn, /unwarn, /del, /warnlimit</i>',
        ],
      }),
      replyMarkup: {
        inline_keyboard: [
          [
            { text: `Warn Limit: ${cfg.warnThreshold} (Cycle)`, callback_data: `secpro:act:${gid}:mod_warn_limit` },
            { text: `Warn Action: ${cfg.warnAction.toUpperCase()}`, callback_data: `secpro:act:${gid}:mod_warn_action` },
          ],
          [
            { text: `Mute Default: ${cfg.defaultMuteMinutes}m`, callback_data: `secpro:act:${gid}:mod_mute_dur` },
            { text: `Report Alerts: ${cfg.modLogNotifyAdmins ? 'ON' : 'OFF'}`, callback_data: `secpro:act:${gid}:mod_report_notify` },
          ],
          backRow,
        ],
      },
    };
  }

  if (section === 'flood') {
    return {
      text: formatKawaiiCard({
        theme: 'security',
        headerLabel: HEADER,
        title: `ANTI-FLOOD & SPAM — ${group.title}`,
        statusBadge: settings.antiFloodEnabled ? 'ACTIVE' : 'PAUSED',
        lines: [
          `❖ <b>Anti-Flood:</b> <b>${settings.antiFloodEnabled ? 'ON ✅' : 'OFF ❌'}</b>`,
          `❖ <b>Limit / Window:</b> <b>${settings.floodMaxMessages}</b> msgs in <b>${settings.floodWindowSeconds}s</b>`,
          `❖ <b>Flood Response:</b> <code>${escapeHtml(cfg.floodResponse)}</code>`,
          `❖ <b>Sticker Spam Guard:</b> <b>${cfg.stickerSpamEnabled ? `ON (${cfg.stickerSpamMax}/${cfg.stickerSpamWindowSeconds}s)` : 'OFF'}</b>`,
          `❖ <b>Sticker Action:</b> <code>${escapeHtml(cfg.stickerSpamAction)}</code>`,
        ],
      }),
      replyMarkup: {
        inline_keyboard: [
          [
            { text: `Anti-Flood: ${settings.antiFloodEnabled ? '✅ ON' : '❌ OFF'}`, callback_data: `secpro:act:${gid}:flood_toggle` },
            { text: `Action: ${cfg.floodResponse.toUpperCase()}`, callback_data: `secpro:act:${gid}:flood_action` },
          ],
          [
            { text: `Msg Limit: ${settings.floodMaxMessages}`, callback_data: `secpro:act:${gid}:flood_limit` },
            { text: `Window: ${settings.floodWindowSeconds}s`, callback_data: `secpro:act:${gid}:flood_win` },
          ],
          [
            { text: `Sticker Spam: ${cfg.stickerSpamEnabled ? '✅ ON' : '❌ OFF'}`, callback_data: `secpro:act:${gid}:sticker_spam_toggle` },
            { text: `Sticker Limit: ${cfg.stickerSpamMax}`, callback_data: `secpro:act:${gid}:sticker_spam_limit` },
          ],
          backRow,
        ],
      },
    };
  }

  if (section === 'night') {
    return {
      text: formatKawaiiCard({
        theme: 'security',
        headerLabel: HEADER,
        title: `NIGHT MODE — ${group.title}`,
        statusBadge: cfg.nightModeEnabled ? (cfg.nightModeIsLockedNow ? 'LOCKED NOW 🌙' : 'ARMED 🌙') : 'OFF',
        lines: [
          `❖ <b>Night Mode:</b> <b>${cfg.nightModeEnabled ? 'ON ✅' : 'OFF ❌'}</b>`,
          `❖ <b>Schedule Window:</b> <code>${escapeHtml(cfg.nightModeStart)} → ${escapeHtml(cfg.nightModeEnd)}</code> (${escapeHtml(cfg.nightModeTimezone)})`,
          `❖ <b>Lock Type:</b> <code>${escapeHtml(cfg.nightModeMode)}</code>`,
          `❖ <b>Current Lock State:</b> <b>${cfg.nightModeIsLockedNow ? 'LOCKED 🔒' : 'OPEN 🔓'}</b>`,
          '',
          '<i>Use /nightmode set 23:00 07:00 Asia/Kolkata to customize schedule & timezone.</i>',
        ],
      }),
      replyMarkup: {
        inline_keyboard: [
          [
            { text: `Night Mode: ${cfg.nightModeEnabled ? '✅ ON' : '❌ OFF'}`, callback_data: `secpro:act:${gid}:night_toggle` },
            { text: `Mode: ${cfg.nightModeMode === 'full_lock' ? 'Full Lock' : 'Media Lock'}`, callback_data: `secpro:act:${gid}:night_mode` },
          ],
          [
            { text: cfg.nightModeIsLockedNow ? '🔓 Unlock Now' : '🔒 Lock Now', callback_data: `secpro:act:${gid}:night_manual` },
            { text: `TZ: ${cfg.nightModeTimezone}`, callback_data: `secpro:act:${gid}:night_tz` },
          ],
          backRow,
        ],
      },
    };
  }

  if (section === 'welcome') {
    return {
      text: formatKawaiiCard({
        theme: 'security',
        headerLabel: HEADER,
        title: `WELCOME & JOIN CAPTCHA — ${group.title}`,
        statusBadge: cfg.joinCaptchaEnabled ? 'CAPTCHA ON' : 'OPEN JOIN',
        lines: [
          `❖ <b>Welcome Message:</b> <b>${settings.welcomeEnabled ? 'ON ✅' : 'OFF ❌'}</b>`,
          `❖ <b>Goodbye Message:</b> <b>${settings.goodbyeEnabled ? 'ON ✅' : 'OFF ❌'}</b>`,
          `❖ <b>Join CAPTCHA:</b> <b>${cfg.joinCaptchaEnabled ? 'ON ✅' : 'OFF ❌'}</b>`,
          `❖ <b>CAPTCHA Timeout:</b> <b>${cfg.joinCaptchaTimeoutSeconds}s</b> → <code>${escapeHtml(cfg.joinCaptchaFailAction)}</code>`,
          '',
          '<i>Use /welcome set ... and /goodbye set ... to customize messages with {user}, {group}, {count}.</i>',
        ],
      }),
      replyMarkup: {
        inline_keyboard: [
          [
            { text: `Welcome: ${settings.welcomeEnabled ? '✅ ON' : '❌ OFF'}`, callback_data: `secpro:act:${gid}:wel_toggle` },
            { text: `Goodbye: ${settings.goodbyeEnabled ? '✅ ON' : '❌ OFF'}`, callback_data: `secpro:act:${gid}:bye_toggle` },
          ],
          [
            { text: `Join CAPTCHA: ${cfg.joinCaptchaEnabled ? '✅ ON' : '❌ OFF'}`, callback_data: `secpro:act:${gid}:cap_toggle` },
            { text: `Fail Action: ${cfg.joinCaptchaFailAction.toUpperCase()}`, callback_data: `secpro:act:${gid}:cap_action` },
          ],
          [
            { text: `Timeout: ${cfg.joinCaptchaTimeoutSeconds}s (Cycle)`, callback_data: `secpro:act:${gid}:cap_timeout` },
          ],
          backRow,
        ],
      },
    };
  }

  if (section === 'filters') {
    const [bwCountRow] = await db
      .select({ cnt: sql<number>`count(*)::int` })
      .from(groupKeywords)
      .where(and(eq(groupKeywords.groupId, gid), eq(groupKeywords.kind, 'badword')));
    return {
      text: formatKawaiiCard({
        theme: 'security',
        headerLabel: HEADER,
        title: `CONTENT & PROFILE FILTERS — ${group.title}`,
        statusBadge: `${bwCountRow?.cnt ?? 0} WORDS · ${cfg.bannedStickerSets.length} PACKS`,
        lines: [
          `❖ <b>Banned Words Guard:</b> <b>${protCfg.badwordsEnabled ? 'ON ✅' : 'OFF'}</b> (${bwCountRow?.cnt ?? 0} words via /blockword)`,
          `❖ <b>Banned Sticker Sets:</b> <b>${cfg.bannedStickerSets.length}</b> (${cfg.bannedStickerSets.slice(0, 5).join(', ') || 'none'})`,
          `❖ <b>Short-Name Filter:</b> <b>${cfg.shortNameFilterEnabled ? `ON (&lt;${cfg.minNameLength} chars → ${cfg.shortNameAction})` : 'OFF'}</b>`,
          `❖ <b>Missing @Username Filter:</b> <b>${cfg.missingUsernameFilterEnabled ? `ON (${cfg.missingUsernameAction})` : 'OFF'}</b>`,
          `❖ <b>Missing Photo Filter:</b> <b>${cfg.missingPhotoFilterEnabled ? `ON (${cfg.missingPhotoAction})` : 'OFF'}</b>`,
          `❖ <b>Check Profile On:</b> Join <b>${cfg.checkProfileOnJoin ? 'ON' : 'OFF'}</b> · Msg <b>${cfg.checkProfileOnMessage ? 'ON' : 'OFF'}</b>`,
        ],
      }),
      replyMarkup: {
        inline_keyboard: [
          [
            { text: `Short Name: ${cfg.shortNameFilterEnabled ? '✅ ON' : '❌ OFF'}`, callback_data: `secpro:act:${gid}:flt_shortname` },
            { text: `No @Username: ${cfg.missingUsernameFilterEnabled ? '✅ ON' : '❌ OFF'}`, callback_data: `secpro:act:${gid}:flt_username` },
          ],
          [
            { text: `No Photo: ${cfg.missingPhotoFilterEnabled ? '✅ ON' : '❌ OFF'}`, callback_data: `secpro:act:${gid}:flt_photo` },
            { text: `Badwords: ${protCfg.badwordsEnabled ? '✅ ON' : '❌ OFF'}`, callback_data: `secpro:act:${gid}:flt_badwords` },
          ],
          [
            { text: `Join Check: ${cfg.checkProfileOnJoin ? 'ON' : 'OFF'}`, callback_data: `secpro:act:${gid}:flt_onjoin` },
            { text: `Msg Check: ${cfg.checkProfileOnMessage ? 'ON' : 'OFF'}`, callback_data: `secpro:act:${gid}:flt_onmsg` },
          ],
          ...(cfg.bannedStickerSets.length > 0
            ? [[{ text: `🗑️ Clear Banned Sticker Sets (${cfg.bannedStickerSets.length})`, callback_data: `secpro:act:${gid}:flt_clear_stickers` }]]
            : []),
          backRow,
        ],
      },
    };
  }

  if (section === 'emoji') {
    return {
      text: formatKawaiiCard({
        theme: 'security',
        headerLabel: HEADER,
        title: `PREMIUM EMOJI PROTECTION — ${group.title}`,
        statusBadge: cfg.blockAllCustomEmojis ? 'BLOCK ALL' : `${cfg.bannedCustomEmojiSets.length} SETS BANNED`,
        lines: [
          `❖ <b>Block ALL Custom Emojis:</b> <b>${cfg.blockAllCustomEmojis ? 'ON ✅' : 'OFF'}</b>`,
          `❖ <b>Max Custom Emojis / Msg:</b> <b>${cfg.maxCustomEmojis > 0 ? cfg.maxCustomEmojis : 'Unlimited'}</b>`,
          `❖ <b>Violation Action:</b> <code>${escapeHtml(cfg.customEmojiAction)}</code>`,
          `❖ <b>Banned Emoji Sets (${cfg.bannedCustomEmojiSets.length}):</b> ${cfg.bannedCustomEmojiSets.slice(0, 6).map((s) => `<code>${escapeHtml(s)}</code>`).join(', ') || '<i>None</i>'}`,
          '',
          '<i>Reply to a message with custom emojis using /banemojiset to ban its official pack set_name.</i>',
        ],
      }),
      replyMarkup: {
        inline_keyboard: [
          [
            { text: `Block All: ${cfg.blockAllCustomEmojis ? '✅ ON' : '❌ OFF'}`, callback_data: `secpro:act:${gid}:emj_blockall` },
            { text: `Max/Msg: ${cfg.maxCustomEmojis || '∞'}`, callback_data: `secpro:act:${gid}:emj_max` },
          ],
          [
            { text: `Action: ${cfg.customEmojiAction.toUpperCase()}`, callback_data: `secpro:act:${gid}:emj_action` },
            ...(cfg.bannedCustomEmojiSets.length > 0
              ? [{ text: '🗑️ Clear Banned Sets', callback_data: `secpro:act:${gid}:emj_clear` }]
              : []),
          ],
          backRow,
        ],
      },
    };
  }

  if (section === 'fsub') {
    const channelLines =
      fsubRows.length > 0
        ? fsubRows.map(
            (c) =>
              `• <code>#${c.id}</code> <b>${escapeHtml(c.channelTitle)}</b> (${c.channelUsername ? `@${escapeHtml(c.channelUsername)}` : `<code>${escapeHtml(c.channelChatId)}</code>`})`
          )
        : ['<i>No required channels configured yet. Use /addfsub @channel [invite_link]</i>'];
    return {
      text: formatKawaiiCard({
        theme: 'security',
        headerLabel: HEADER,
        title: `FORCE SUBSCRIBE — ${group.title}`,
        statusBadge: cfg.forceSubEnabled ? `ON (${fsubRows.length})` : 'OFF',
        lines: [
          `❖ <b>Force Subscribe:</b> <b>${cfg.forceSubEnabled ? 'ON ✅' : 'OFF ❌'}</b>`,
          `❖ <b>Delete Unverified Msg:</b> <b>${cfg.forceSubDeleteMessage ? 'ON ✅' : 'OFF'}</b>`,
          `❖ <b>Mute Until Subscribed:</b> <b>${cfg.forceSubMuteUnverified ? 'ON ✅' : 'OFF'}</b>`,
          `✦ <b>Required Channels:</b>`,
          ...channelLines,
        ],
      }),
      replyMarkup: {
        inline_keyboard: [
          [
            { text: `ForceSub: ${cfg.forceSubEnabled ? '✅ ON' : '❌ OFF'}`, callback_data: `secpro:act:${gid}:fsub_toggle` },
            { text: `Del Msg: ${cfg.forceSubDeleteMessage ? 'ON' : 'OFF'}`, callback_data: `secpro:act:${gid}:fsub_del` },
          ],
          [
            { text: `Mute Unverified: ${cfg.forceSubMuteUnverified ? 'ON' : 'OFF'}`, callback_data: `secpro:act:${gid}:fsub_mute` },
          ],
          ...fsubRows.slice(0, 4).map((c) => [
            { text: `🗑️ Remove ${c.channelTitle.slice(0, 22)}`, callback_data: `secpro:act:${gid}:fsub_rm_${c.id}` },
          ]),
          backRow,
        ],
      },
    };
  }

  if (section === 'recurring') {
    const recLines =
      recRows.length > 0
        ? recRows.map((r) => {
            const cadence =
              r.scheduleMode === 'every_n_messages'
                ? `every ${r.everyNMessages} msgs (${r.messagesSinceLast}/${r.everyNMessages})`
                : `every ${r.intervalMinutes}m`;
            return `• <code>#${r.id}</code> [${r.isEnabled ? 'ON' : 'PAUSED'}] ${cadence} — ${escapeHtml(r.messageText.slice(0, 38))}`;
          })
        : ['<i>No recurring messages configured. Use /addrecurring every 60m Hello! | Visit :: https://... --pin --delprev</i>'];
    return {
      text: formatKawaiiCard({
        theme: 'group',
        headerLabel: HEADER,
        title: `RECURRING MESSAGES — ${group.title}`,
        statusBadge: `${recRows.filter((r) => r.isEnabled).length} ACTIVE`,
        lines: recLines,
      }),
      replyMarkup: {
        inline_keyboard: [
          ...recRows.slice(0, 4).map((r) => [
            { text: `${r.isEnabled ? '⏸️ Pause' : '▶️ Resume'} #${r.id}`, callback_data: `secpro:act:${gid}:rec_tog_${r.id}` },
            { text: `🗑️ Del #${r.id}`, callback_data: `secpro:act:${gid}:rec_del_${r.id}` },
          ]),
          backRow,
        ],
      },
    };
  }

  if (section === 'activity') {
    const todayDate = new Date().toISOString().slice(0, 10);
    const [[todayRow], topMembers, topWarned] = await Promise.all([
      db
        .select()
        .from(dailyScores)
        .where(and(eq(dailyScores.groupId, gid), eq(dailyScores.scoreDate, todayDate)))
        .limit(1),
      db
        .select()
        .from(groupMembers)
        .where(and(eq(groupMembers.groupId, gid), eq(groupMembers.isBot, false)))
        .orderBy(desc(groupMembers.messageCount))
        .limit(5),
      db
        .select({
          name: groupWarnings.targetName,
          cnt: sql<number>`count(*)::int`,
        })
        .from(groupWarnings)
        .where(and(eq(groupWarnings.groupId, gid), eq(groupWarnings.isActive, true)))
        .groupBy(groupWarnings.targetTelegramUserId, groupWarnings.targetName)
        .orderBy(desc(sql`count(*)`))
        .limit(3),
    ]);

    return {
      text: formatKawaiiCard({
        theme: 'statistics',
        headerLabel: HEADER,
        title: `USER ACTIVITY — ${group.title}`,
        statusBadge: `TODAY ${todayRow?.messageCount ?? 0} MSGS`,
        lines: [
          `❖ <b>Today (${todayDate}):</b> <b>${todayRow?.messageCount ?? 0}</b> msgs · <b>${todayRow?.activeParticipants ?? 0}</b> active members`,
          `✦ <b>Top Active Members:</b>`,
          ...(topMembers.length > 0
            ? topMembers.map(
                (m, i) =>
                  `${i + 1}. <b>${escapeHtml(m.firstName)}</b>${m.username ? ` (@${escapeHtml(m.username)})` : ''} — <b>${m.messageCount}</b> msgs`
              )
            : ['<i>No member messages recorded yet.</i>']),
          ...(topWarned.length > 0
            ? [
                '✦ <b>Active Warnings:</b>',
                ...topWarned.map((w) => `• ${escapeHtml(w.name)}: <b>${w.cnt}/${cfg.warnThreshold}</b>`),
              ]
            : []),
          '',
          '<i>Use /useractivity @username or reply with /useractivity for full member detail.</i>',
        ],
      }),
      replyMarkup: {
        inline_keyboard: [
          [{ text: '🔄 Refresh Activity', callback_data: `secpro:nav:${gid}:activity` }],
          backRow,
        ],
      },
    };
  }

  if (section === 'logs') {
    const recentLogs = await db
      .select()
      .from(moderationLogs)
      .where(eq(moderationLogs.telegramChatId, group.telegramChatId))
      .orderBy(desc(moderationLogs.createdAt))
      .limit(6);

    return {
      text: formatKawaiiCard({
        theme: 'security',
        headerLabel: HEADER,
        title: `MODERATION LOGS — ${group.title}`,
        statusBadge: logCfg?.isEnabled ? 'FORWARDING ON' : 'DB LOGS ONLY',
        lines: [
          `❖ <b>Log Forwarding:</b> <b>${settings.moderationLogEnabled ? 'ON ✅' : 'OFF'}</b>`,
          `❖ <b>Log Destination Chat:</b> <code>${logCfg?.isEnabled && logCfg.logChatId ? escapeHtml(logCfg.logChatId) : 'Not set (/setlog)'}</code>`,
          `✦ <b>Latest Actions:</b>`,
          ...(recentLogs.length > 0
            ? recentLogs.map(
                (l) =>
                  `• [<code>${l.createdAt.toISOString().slice(11, 16)}</code>] <b>${escapeHtml(l.action)}</b> → ${escapeHtml(l.targetName || 'chat')}`
              )
            : ['<i>No moderation logs recorded yet.</i>']),
          '',
          '<i>Run /setlog &lt;-100channel_or_group_id&gt; (or /setlog here in your log group).</i>',
        ],
      }),
      replyMarkup: {
        inline_keyboard: [
          [
            { text: `DB Mod Logs: ${settings.moderationLogEnabled ? '✅ ON' : '❌ OFF'}`, callback_data: `secpro:act:${gid}:log_toggle` },
            ...(logCfg ? [{ text: `Fwd: ${logCfg.isEnabled ? '✅ ON' : '❌ OFF'}`, callback_data: `secpro:act:${gid}:log_fwd_toggle` }] : []),
          ],
          backRow,
        ],
      },
    };
  }

  // Main 10-Button Kawaii Admin Settings Menu
  return {
    text: formatKawaiiCard({
      theme: 'settings',
      headerLabel: HEADER,
      title: `SECURITY PRO PANEL — ${group.title}`,
      statusBadge: '10 MODULES',
      lines: [
        `🛡️ <b>Moderation:</b> Warn Limit <b>${cfg.warnThreshold}</b> → <code>${cfg.warnAction}</code>`,
        `🚨 <b>Anti-Flood:</b> ${settings.antiFloodEnabled ? `ON (${settings.floodMaxMessages}/${settings.floodWindowSeconds}s → ${cfg.floodResponse})` : 'OFF'}`,
        `🌙 <b>Night Mode:</b> ${cfg.nightModeEnabled ? `${cfg.nightModeStart}-${cfg.nightModeEnd} (${cfg.nightModeIsLockedNow ? 'LOCKED' : 'ARMED'})` : 'OFF'}`,
        `👋 <b>Welcome / Captcha:</b> Wel ${settings.welcomeEnabled ? 'ON' : 'OFF'} · Captcha ${cfg.joinCaptchaEnabled ? 'ON' : 'OFF'}`,
        `🔍 <b>Profile & Sticker Filters:</b> Name:${cfg.shortNameFilterEnabled ? 'ON' : 'OFF'} · User:${cfg.missingUsernameFilterEnabled ? 'ON' : 'OFF'} · Photo:${cfg.missingPhotoFilterEnabled ? 'ON' : 'OFF'}`,
        `💎 <b>Premium Emoji Guard:</b> ${cfg.blockAllCustomEmojis ? 'BLOCK ALL' : `${cfg.bannedCustomEmojiSets.length} sets banned`}`,
        `📢 <b>Force Subscribe:</b> ${cfg.forceSubEnabled ? `ON (${fsubRows.length} channels)` : 'OFF'}`,
        `📋 <b>Recurring Messages:</b> ${recRows.filter((r) => r.isEnabled).length} active`,
      ],
      footer: 'Select any security module below (Group Admins only).',
    }),
    replyMarkup: {
      inline_keyboard: [
        [
          { text: '🛡️ Moderation', callback_data: `secpro:nav:${gid}:mod` },
          { text: '🚨 Anti-Flood', callback_data: `secpro:nav:${gid}:flood` },
        ],
        [
          { text: '🌙 Night Mode', callback_data: `secpro:nav:${gid}:night` },
          { text: '👋 Welcome Settings', callback_data: `secpro:nav:${gid}:welcome` },
        ],
        [
          { text: '🔍 Content Filters', callback_data: `secpro:nav:${gid}:filters` },
          { text: '💎 Premium Emoji Protection', callback_data: `secpro:nav:${gid}:emoji` },
        ],
        [
          { text: '📢 Force Subscribe', callback_data: `secpro:nav:${gid}:fsub` },
          { text: '📋 Recurring Messages', callback_data: `secpro:nav:${gid}:recurring` },
        ],
        [
          { text: '📊 User Activity', callback_data: `secpro:nav:${gid}:activity` },
          { text: '📝 Moderation Logs', callback_data: `secpro:nav:${gid}:logs` },
        ],
        [{ text: '🔄 Refresh Panel', callback_data: `secpro:nav:${gid}:main` }],
      ],
    },
  };
}

// ============================================================
// CALLBACK HANDLER (secpro:*)
// ============================================================

export async function handleSecurityProCallbackQuery(
  query: TelegramCallbackQuery
): Promise<{ handled: boolean; reason: string }> {
  const data = query.data || '';
  if (!data.startsWith('secpro:')) {
    return { handled: false, reason: 'not_secpro_callback' };
  }

  await ensureSecurityProTables();
  const parts = data.split(':');
  const kind = parts[1];
  const groupId = Number(parts[2] || 0);
  const param3 = parts[3] || '';
  const chatId = query.message?.chat.id ? String(query.message.chat.id) : '';
  const userId = query.from?.id;

  // 1. Public User Callback: CAPTCHA Verify
  if (kind === 'captcha') {
    const targetUserId = param3;
    if (!userId || String(userId) !== targetUserId) {
      await answerTelegramCallbackQuery(
        query.id,
        '⚠️ Only the newly joined user can tap their own verification button.',
        true
      );
      return { handled: true, reason: 'secpro_captcha_wrong_user' };
    }

    const [group] = await db.select().from(groups).where(eq(groups.id, groupId)).limit(1);
    if (!group) {
      await answerTelegramCallbackQuery(query.id, 'Group not found.', true);
      return { handled: true, reason: 'secpro_captcha_group_missing' };
    }

    await db
      .update(groupPendingCaptchas)
      .set({ status: 'verified' })
      .where(
        and(
          eq(groupPendingCaptchas.groupId, groupId),
          eq(groupPendingCaptchas.targetTelegramUserId, targetUserId),
          eq(groupPendingCaptchas.status, 'pending')
        )
      );

    await restrictTelegramChatMember({
      chatId: group.telegramChatId,
      userId: Number(targetUserId),
      permissions: {
        can_send_messages: true,
        can_send_audios: true,
        can_send_documents: true,
        can_send_photos: true,
        can_send_videos: true,
        can_send_polls: true,
        can_send_other_messages: true,
        can_add_web_page_previews: true,
      },
    }).catch(() => {});

    if (query.message?.message_id) {
      await editTelegramMessageText({
        chatId: group.telegramChatId,
        messageId: query.message.message_id,
        parseMode: 'HTML',
        text: formatKawaiiCard({
          theme: 'security',
          headerLabel: HEADER,
          title: 'VERIFICATION COMPLETE',
          lines: [
            `❖ <b>${escapeHtml(query.from?.first_name || 'Member')}</b> passed Join CAPTCHA and can now chat!`,
          ],
        }),
      }).catch(() => {});
    }

    await answerTelegramCallbackQuery(query.id, '✅ Verified! You can chat now.', false);
    return { handled: true, reason: 'secpro_captcha_verified' };
  }

  // 2. Public User Callback: Force Subscribe Verify
  if (kind === 'fsubverify') {
    const targetUserId = param3;
    if (!userId || String(userId) !== targetUserId) {
      await answerTelegramCallbackQuery(
        query.id,
        '⚠️ Tap your own verification card or send a message to check your subscription.',
        true
      );
      return { handled: true, reason: 'secpro_fsub_wrong_user' };
    }

    const [group] = await db.select().from(groups).where(eq(groups.id, groupId)).limit(1);
    if (!group) {
      await answerTelegramCallbackQuery(query.id, 'Group not found.', true);
      return { handled: true, reason: 'secpro_fsub_group_missing' };
    }

    // Clear short cache so check hits Telegram API live
    const channels = await getCachedForceSubChannels(group.telegramChatId);
    for (const ch of channels) {
      fsubMemberCache.delete(`${ch.channelChatId}:${userId}`);
    }

    const check = await checkUserForceSubStatus({
      chatId: group.telegramChatId,
      userId,
    });
    if (!check.ok && check.missingChannels.length > 0) {
      await answerTelegramCallbackQuery(
        query.id,
        `❌ Still missing: ${check.missingChannels.map((c) => c.channelTitle).join(', ').slice(0, 120)}`,
        true
      );
      return { handled: true, reason: 'secpro_fsub_still_missing' };
    }

    await restrictTelegramChatMember({
      chatId: group.telegramChatId,
      userId,
      permissions: {
        can_send_messages: true,
        can_send_audios: true,
        can_send_documents: true,
        can_send_photos: true,
        can_send_videos: true,
        can_send_polls: true,
        can_send_other_messages: true,
        can_add_web_page_previews: true,
      },
    }).catch(() => {});

    if (query.message?.message_id) {
      await editTelegramMessageText({
        chatId: group.telegramChatId,
        messageId: query.message.message_id,
        parseMode: 'HTML',
        text: formatKawaiiCard({
          theme: 'security',
          headerLabel: HEADER,
          title: 'SUBSCRIPTION VERIFIED',
          lines: [
            `❖ <b>${escapeHtml(query.from?.first_name || 'Member')}</b> is subscribed to all required channels!`,
          ],
        }),
      }).catch(() => {});
    }

    await answerTelegramCallbackQuery(query.id, '✅ Subscription verified! Welcome.', false);
    return { handled: true, reason: 'secpro_fsub_verified' };
  }

  // 3. Admin-Only Callbacks (Navigation, Settings Mutations, Report Quick Actions)
  const [group] = await db.select().from(groups).where(eq(groups.id, groupId)).limit(1);
  if (!group) {
    await answerTelegramCallbackQuery(query.id, 'Group not found.', true);
    return { handled: true, reason: 'secpro_group_missing' };
  }

  const perm = await verifySecurityProAdmin({
    chatId: group.telegramChatId,
    userId,
    username: query.from?.username,
  });
  if (!perm.allowed) {
    await answerTelegramCallbackQuery(
      query.id,
      '🚫 Group Administrator permission required.',
      true
    );
    return { handled: true, reason: 'secpro_admin_denied' };
  }

  // Report Alert Quick Moderation Buttons (works in log chat or source group)
  if (kind.startsWith('rep_')) {
    const targetParam = param3;
    if (kind === 'rep_del') {
      const targetMsgId = Number(targetParam || 0);
      if (targetMsgId > 0) {
        const res = await deleteTelegramMessage({
          chatId: group.telegramChatId,
          messageId: targetMsgId,
        });
        await answerTelegramCallbackQuery(
          query.id,
          res.ok ? '🗑️ Reported message deleted.' : `⚠️ ${res.error || 'Cannot delete message.'}`,
          !res.ok
        );
        return { handled: true, reason: 'secpro_rep_del' };
      }
    }
    const targetUid = Number(targetParam || 0);
    if (targetUid > 0) {
      const protectedTarget = await isSecurityProProtectedMember(
        group.id,
        group.telegramChatId,
        targetUid
      );
      if (protectedTarget) {
        await answerTelegramCallbackQuery(
          query.id,
          '🛡️ Cannot moderate an Administrator or protected user.',
          true
        );
        return { handled: true, reason: 'secpro_rep_protected' };
      }
      if (kind === 'rep_warn') {
        const res = await issueWarningWithAutoAction({
          group,
          chatId: group.telegramChatId,
          targetUserId: targetUid,
          targetName: `User ${targetUid}`,
          actorTelegramId: String(userId || 'admin'),
          actorName: query.from?.first_name || 'Admin',
          reason: 'Report action by admin',
        });
        await answerTelegramCallbackQuery(
          query.id,
          `⚠️ Warned (${res.warnCount}/${res.warnThreshold})${res.autoActionExecuted ? ` → ${res.autoActionExecuted}` : ''}`,
          false
        );
        return { handled: true, reason: 'secpro_rep_warn' };
      }
      if (kind === 'rep_mute') {
        const res = await restrictTelegramChatMember({
          chatId: group.telegramChatId,
          userId: targetUid,
          permissions: { can_send_messages: false },
          untilDateUnix: Math.floor(Date.now() / 1000) + 3600,
        });
        await answerTelegramCallbackQuery(
          query.id,
          res.ok ? '🔇 User muted for 1 hour.' : `⚠️ ${res.error || 'Mute failed'}`,
          !res.ok
        );
        return { handled: true, reason: 'secpro_rep_mute' };
      }
      if (kind === 'rep_ban') {
        const res = await banTelegramChatMember({
          chatId: group.telegramChatId,
          userId: targetUid,
        });
        await answerTelegramCallbackQuery(
          query.id,
          res.ok ? '🔨 User banned from group.' : `⚠️ ${res.error || 'Ban failed'}`,
          !res.ok
        );
        return { handled: true, reason: 'secpro_rep_ban' };
      }
    }
    await answerTelegramCallbackQuery(query.id, 'Action completed.', false);
    return { handled: true, reason: 'secpro_rep_noop' };
  }

  // Settings Navigation & Mutations
  let targetSection: SecProSection = 'main';
  let toast = 'Updated';

  if (kind === 'nav') {
    targetSection = (param3 as SecProSection) || 'main';
    toast = 'Opened panel';
  } else if (kind === 'act') {
    const cfg = await getOrCreateSecurityProConfig(group.id, group.telegramChatId);
    const settings = await getOrCreateGroupSettings(group.id);
    const protCfg = await getGroupProtectionConfig(group.telegramChatId);

    if (param3 === 'mod_warn_limit') {
      const cycle = [2, 3, 5, 7, 10];
      const next = cycle[(cycle.indexOf(cfg.warnThreshold) + 1) % cycle.length];
      await updateSecurityProConfig(group.id, group.telegramChatId, { warnThreshold: next });
      targetSection = 'mod';
      toast = `Warn threshold: ${next}`;
    } else if (param3 === 'mod_warn_action') {
      const cycle: Array<'mute' | 'kick' | 'ban' | 'delete'> = ['mute', 'kick', 'ban', 'delete'];
      const next = cycle[(cycle.indexOf(cfg.warnAction as 'mute') + 1) % cycle.length];
      await updateSecurityProConfig(group.id, group.telegramChatId, { warnAction: next });
      targetSection = 'mod';
      toast = `Warn action: ${next}`;
    } else if (param3 === 'mod_mute_dur') {
      const cycle = [15, 30, 60, 360, 1440];
      const next = cycle[(cycle.indexOf(cfg.defaultMuteMinutes) + 1) % cycle.length];
      await updateSecurityProConfig(group.id, group.telegramChatId, { defaultMuteMinutes: next });
      targetSection = 'mod';
      toast = `Default mute: ${next}m`;
    } else if (param3 === 'mod_report_notify') {
      await updateSecurityProConfig(group.id, group.telegramChatId, {
        modLogNotifyAdmins: !cfg.modLogNotifyAdmins,
      });
      targetSection = 'mod';
      toast = `Report alerts: ${!cfg.modLogNotifyAdmins ? 'ON' : 'OFF'}`;
    } else if (param3 === 'flood_toggle') {
      await updateGroupSettings(group.id, { antiFloodEnabled: !settings.antiFloodEnabled });
      await updateGroupMessagePolicy({
        groupId: group.id,
        telegramChatId: group.telegramChatId,
        patch: { antiFloodEnabled: !settings.antiFloodEnabled },
      });
      targetSection = 'flood';
      toast = `Anti-Flood: ${!settings.antiFloodEnabled ? 'ON' : 'OFF'}`;
    } else if (param3 === 'flood_action') {
      const cycle: Array<'delete' | 'mute' | 'kick' | 'warn'> = ['delete', 'mute', 'kick', 'warn'];
      const next = cycle[(cycle.indexOf(cfg.floodResponse as 'mute') + 1) % cycle.length];
      await updateSecurityProConfig(group.id, group.telegramChatId, { floodResponse: next });
      if (next === 'delete' || next === 'mute' || next === 'warn') {
        await updateGroupProtectionConfig(group.telegramChatId, { floodAction: next });
      }
      targetSection = 'flood';
      toast = `Flood action: ${next}`;
    } else if (param3 === 'flood_limit') {
      const cycle = [3, 5, 6, 8, 12];
      const next = cycle[(cycle.indexOf(settings.floodMaxMessages) + 1) % cycle.length];
      await updateGroupSettings(group.id, { floodMaxMessages: next });
      targetSection = 'flood';
      toast = `Flood limit: ${next} msgs`;
    } else if (param3 === 'flood_win') {
      const cycle = [5, 10, 15, 30];
      const next = cycle[(cycle.indexOf(settings.floodWindowSeconds) + 1) % cycle.length];
      await updateGroupSettings(group.id, { floodWindowSeconds: next });
      targetSection = 'flood';
      toast = `Flood window: ${next}s`;
    } else if (param3 === 'sticker_spam_toggle') {
      await updateSecurityProConfig(group.id, group.telegramChatId, {
        stickerSpamEnabled: !cfg.stickerSpamEnabled,
      });
      targetSection = 'flood';
      toast = `Sticker spam guard: ${!cfg.stickerSpamEnabled ? 'ON' : 'OFF'}`;
    } else if (param3 === 'sticker_spam_limit') {
      const cycle = [2, 3, 5, 8];
      const next = cycle[(cycle.indexOf(cfg.stickerSpamMax) + 1) % cycle.length];
      await updateSecurityProConfig(group.id, group.telegramChatId, { stickerSpamMax: next });
      targetSection = 'flood';
      toast = `Sticker limit: ${next}`;
    } else if (param3 === 'night_toggle') {
      const nextOn = !cfg.nightModeEnabled;
      await updateSecurityProConfig(group.id, group.telegramChatId, {
        nightModeEnabled: nextOn,
        ...(nextOn ? {} : { nightModeIsLockedNow: false }),
      });
      if (!nextOn && cfg.nightModeIsLockedNow) {
        await applyNightModeChatPermissions({
          chatId: group.telegramChatId,
          lock: false,
          mode: cfg.nightModeMode,
        }).catch(() => {});
      }
      targetSection = 'night';
      toast = `Night Mode: ${nextOn ? 'ON' : 'OFF'}`;
    } else if (param3 === 'night_mode') {
      const next = cfg.nightModeMode === 'full_lock' ? 'media_lock' : 'full_lock';
      await updateSecurityProConfig(group.id, group.telegramChatId, { nightModeMode: next });
      targetSection = 'night';
      toast = `Mode: ${next}`;
    } else if (param3 === 'night_manual') {
      const nextLock = !cfg.nightModeIsLockedNow;
      const permRes = await applyNightModeChatPermissions({
        chatId: group.telegramChatId,
        lock: nextLock,
        mode: cfg.nightModeMode,
      });
      if (permRes.ok) {
        await updateSecurityProConfig(group.id, group.telegramChatId, {
          nightModeIsLockedNow: nextLock,
          nightModeLastChangedAt: new Date(),
        });
        toast = nextLock ? '🔒 Group locked' : '🔓 Group unlocked';
      } else {
        toast = `⚠️ ${permRes.error || 'Missing Restrict permissions'}`;
      }
      targetSection = 'night';
    } else if (param3 === 'night_tz') {
      const tzs = ['UTC', 'Asia/Kolkata', 'Europe/London', 'America/New_York', 'Asia/Dubai'];
      const next = tzs[(tzs.indexOf(cfg.nightModeTimezone) + 1) % tzs.length];
      await updateSecurityProConfig(group.id, group.telegramChatId, { nightModeTimezone: next });
      targetSection = 'night';
      toast = `Timezone: ${next}`;
    } else if (param3 === 'wel_toggle') {
      await updateGroupSettings(group.id, { welcomeEnabled: !settings.welcomeEnabled });
      targetSection = 'welcome';
      toast = `Welcome: ${!settings.welcomeEnabled ? 'ON' : 'OFF'}`;
    } else if (param3 === 'bye_toggle') {
      await updateGroupSettings(group.id, { goodbyeEnabled: !settings.goodbyeEnabled });
      targetSection = 'welcome';
      toast = `Goodbye: ${!settings.goodbyeEnabled ? 'ON' : 'OFF'}`;
    } else if (param3 === 'cap_toggle') {
      await updateSecurityProConfig(group.id, group.telegramChatId, {
        joinCaptchaEnabled: !cfg.joinCaptchaEnabled,
      });
      targetSection = 'welcome';
      toast = `Join CAPTCHA: ${!cfg.joinCaptchaEnabled ? 'ON' : 'OFF'}`;
    } else if (param3 === 'cap_action') {
      const next = cfg.joinCaptchaFailAction === 'kick' ? 'mute' : 'kick';
      await updateSecurityProConfig(group.id, group.telegramChatId, { joinCaptchaFailAction: next });
      targetSection = 'welcome';
      toast = `Timeout action: ${next}`;
    } else if (param3 === 'cap_timeout') {
      const cycle = [60, 120, 180, 300];
      const next = cycle[(cycle.indexOf(cfg.joinCaptchaTimeoutSeconds) + 1) % cycle.length];
      await updateSecurityProConfig(group.id, group.telegramChatId, {
        joinCaptchaTimeoutSeconds: next,
      });
      targetSection = 'welcome';
      toast = `Timeout: ${next}s`;
    } else if (param3 === 'flt_shortname') {
      await updateSecurityProConfig(group.id, group.telegramChatId, {
        shortNameFilterEnabled: !cfg.shortNameFilterEnabled,
      });
      targetSection = 'filters';
      toast = `Short-Name Filter: ${!cfg.shortNameFilterEnabled ? 'ON' : 'OFF'}`;
    } else if (param3 === 'flt_username') {
      await updateSecurityProConfig(group.id, group.telegramChatId, {
        missingUsernameFilterEnabled: !cfg.missingUsernameFilterEnabled,
      });
      targetSection = 'filters';
      toast = `Missing Username Filter: ${!cfg.missingUsernameFilterEnabled ? 'ON' : 'OFF'}`;
    } else if (param3 === 'flt_photo') {
      await updateSecurityProConfig(group.id, group.telegramChatId, {
        missingPhotoFilterEnabled: !cfg.missingPhotoFilterEnabled,
      });
      targetSection = 'filters';
      toast = `Missing Photo Filter: ${!cfg.missingPhotoFilterEnabled ? 'ON' : 'OFF'}`;
    } else if (param3 === 'flt_badwords') {
      await updateGroupProtectionConfig(group.telegramChatId, {
        badwordsEnabled: !protCfg.badwordsEnabled,
      });
      targetSection = 'filters';
      toast = `Badwords: ${!protCfg.badwordsEnabled ? 'ON' : 'OFF'}`;
    } else if (param3 === 'flt_onjoin') {
      await updateSecurityProConfig(group.id, group.telegramChatId, {
        checkProfileOnJoin: !cfg.checkProfileOnJoin,
      });
      targetSection = 'filters';
      toast = `Join check: ${!cfg.checkProfileOnJoin ? 'ON' : 'OFF'}`;
    } else if (param3 === 'flt_onmsg') {
      await updateSecurityProConfig(group.id, group.telegramChatId, {
        checkProfileOnMessage: !cfg.checkProfileOnMessage,
      });
      targetSection = 'filters';
      toast = `Message check: ${!cfg.checkProfileOnMessage ? 'ON' : 'OFF'}`;
    } else if (param3 === 'flt_clear_stickers') {
      await updateSecurityProConfig(group.id, group.telegramChatId, { bannedStickerSets: [] });
      targetSection = 'filters';
      toast = 'Cleared banned sticker sets';
    } else if (param3 === 'emj_blockall') {
      await updateSecurityProConfig(group.id, group.telegramChatId, {
        blockAllCustomEmojis: !cfg.blockAllCustomEmojis,
      });
      targetSection = 'emoji';
      toast = `Block All Custom Emojis: ${!cfg.blockAllCustomEmojis ? 'ON' : 'OFF'}`;
    } else if (param3 === 'emj_max') {
      const cycle = [0, 1, 3, 5, 10];
      const next = cycle[(cycle.indexOf(cfg.maxCustomEmojis) + 1) % cycle.length];
      await updateSecurityProConfig(group.id, group.telegramChatId, { maxCustomEmojis: next });
      targetSection = 'emoji';
      toast = `Max custom emojis: ${next === 0 ? 'Unlimited' : next}`;
    } else if (param3 === 'emj_action') {
      const cycle: Array<'delete' | 'warn' | 'mute' | 'kick'> = ['delete', 'warn', 'mute', 'kick'];
      const next = cycle[(cycle.indexOf(cfg.customEmojiAction as 'delete') + 1) % cycle.length];
      await updateSecurityProConfig(group.id, group.telegramChatId, { customEmojiAction: next });
      targetSection = 'emoji';
      toast = `Emoji action: ${next}`;
    } else if (param3 === 'emj_clear') {
      await updateSecurityProConfig(group.id, group.telegramChatId, {
        bannedCustomEmojiSets: [],
      });
      targetSection = 'emoji';
      toast = 'Cleared banned custom emoji sets';
    } else if (param3 === 'fsub_toggle') {
      await updateSecurityProConfig(group.id, group.telegramChatId, {
        forceSubEnabled: !cfg.forceSubEnabled,
      });
      targetSection = 'fsub';
      toast = `Force Subscribe: ${!cfg.forceSubEnabled ? 'ON' : 'OFF'}`;
    } else if (param3 === 'fsub_del') {
      await updateSecurityProConfig(group.id, group.telegramChatId, {
        forceSubDeleteMessage: !cfg.forceSubDeleteMessage,
      });
      targetSection = 'fsub';
      toast = `Delete unverified: ${!cfg.forceSubDeleteMessage ? 'ON' : 'OFF'}`;
    } else if (param3 === 'fsub_mute') {
      await updateSecurityProConfig(group.id, group.telegramChatId, {
        forceSubMuteUnverified: !cfg.forceSubMuteUnverified,
      });
      targetSection = 'fsub';
      toast = `Mute unverified: ${!cfg.forceSubMuteUnverified ? 'ON' : 'OFF'}`;
    } else if (param3.startsWith('fsub_rm_')) {
      const cid = Number(param3.replace('fsub_rm_', ''));
      if (cid > 0) {
        await db
          .delete(groupForceSubChannels)
          .where(and(eq(groupForceSubChannels.id, cid), eq(groupForceSubChannels.groupId, group.id)));
        invalidateForceSubCache(group.telegramChatId);
      }
      targetSection = 'fsub';
      toast = 'Channel removed';
    } else if (param3.startsWith('rec_tog_')) {
      const rid = Number(param3.replace('rec_tog_', ''));
      const [rec] = await db
        .select()
        .from(groupRecurringMessages)
        .where(and(eq(groupRecurringMessages.id, rid), eq(groupRecurringMessages.groupId, group.id)))
        .limit(1);
      if (rec) {
        await db
          .update(groupRecurringMessages)
          .set({ isEnabled: !rec.isEnabled, updatedAt: new Date() })
          .where(eq(groupRecurringMessages.id, rid));
        toast = rec.isEnabled ? `Paused #${rid}` : `Resumed #${rid}`;
      }
      targetSection = 'recurring';
    } else if (param3.startsWith('rec_del_')) {
      const rid = Number(param3.replace('rec_del_', ''));
      await db
        .delete(groupRecurringMessages)
        .where(and(eq(groupRecurringMessages.id, rid), eq(groupRecurringMessages.groupId, group.id)));
      targetSection = 'recurring';
      toast = `Deleted recurring #${rid}`;
    } else if (param3 === 'log_toggle') {
      await updateGroupSettings(group.id, { moderationLogEnabled: !settings.moderationLogEnabled });
      targetSection = 'logs';
      toast = `Mod logs: ${!settings.moderationLogEnabled ? 'ON' : 'OFF'}`;
    } else if (param3 === 'log_fwd_toggle') {
      const [lc] = await db
        .select()
        .from(groupLogConfig)
        .where(eq(groupLogConfig.telegramChatId, group.telegramChatId))
        .limit(1);
      if (lc) {
        await db
          .update(groupLogConfig)
          .set({ isEnabled: !lc.isEnabled, updatedAt: new Date() })
          .where(eq(groupLogConfig.id, lc.id));
        toast = `Forwarding: ${!lc.isEnabled ? 'ON' : 'OFF'}`;
      }
      targetSection = 'logs';
    }
  }

  const nextPayload = await renderSecurityProSettingsPayload(group, targetSection);
  if (query.message?.message_id && chatId) {
    await editTelegramMessageText({
      chatId,
      messageId: query.message.message_id,
      parseMode: 'HTML',
      text: nextPayload.text,
      replyMarkup: nextPayload.replyMarkup,
    }).catch(() => {});
  }
  await answerTelegramCallbackQuery(query.id, toast, false);
  return { handled: true, reason: `secpro_cb:${kind}:${targetSection}` };
}

// ============================================================
// BOT COMMAND HANDLER FOR SECURITY PRO
// ============================================================

export async function handleSecurityProCommand(params: {
  updateId: number;
  command: string;
  args: string[];
  rawArgsText: string;
  message: BroadcastCommandMessage;
  ensureGroupRegistered: (chatId: string) => Promise<typeof groups.$inferSelect | null>;
}): Promise<{ handled: boolean; failed?: boolean; reason: string; command: string; replyMessageId?: number }> {
  const cmd = params.command.toLowerCase();
  if (!SECURITY_PRO_COMMAND_NAMES.has(cmd)) {
    return { handled: false, command: cmd, reason: 'not_secpro_command' };
  }

  await ensureSecurityProTables();
  const chat = params.message.chat;
  const chatIdStr = String(chat.id);
  const isGroup = chat.type === 'group' || chat.type === 'supergroup';
  const msgId = params.message.message_id;

  const sendCard = async (text: string, reason: string, replyMarkup?: Record<string, unknown>) => {
    const sent = await sendTelegramMessage({
      chatId: chat.id,
      parseMode: 'HTML',
      replyToMessageId: isGroup ? msgId : undefined,
      text,
      replyMarkup,
    });
    return {
      handled: true,
      failed: !sent.ok,
      reason,
      command: cmd,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  };

  if (!isGroup) {
    return await sendCard(
      formatKawaiiCard({
        theme: 'security',
        headerLabel: HEADER,
        title: 'GROUP CHAT REQUIRED',
        lines: [
          `❖ Run <code>/${escapeHtml(cmd)}</code> inside a Telegram group where this bot is added.`,
        ],
      }),
      'secpro_group_required'
    );
  }

  const group = await params.ensureGroupRegistered(chatIdStr);
  if (!group) {
    return await sendCard(
      formatKawaiiCard({
        theme: 'error',
        headerLabel: HEADER,
        title: 'GROUP NOT REGISTERED',
        lines: ['❖ Could not register this group. Ensure the bot is active inside the group.'],
      }),
      'secpro_group_missing'
    );
  }

  // User-accessible commands: /fsublist, /useractivity
  if (cmd === 'fsublist') {
    const cfg = await getOrCreateSecurityProConfig(group.id, chatIdStr);
    const channels = await getCachedForceSubChannels(chatIdStr);
    return await sendCard(
      formatKawaiiCard({
        theme: 'security',
        headerLabel: HEADER,
        title: `FORCE SUBSCRIBE CHANNELS — ${group.title}`,
        statusBadge: cfg.forceSubEnabled ? 'ENABLED' : 'DISABLED',
        lines:
          channels.length > 0
            ? channels.map(
                (c, i) =>
                  `${i + 1}. <b>${escapeHtml(c.channelTitle)}</b> ${c.channelUsername ? `(@${escapeHtml(c.channelUsername)})` : `<code>${escapeHtml(c.channelChatId)}</code>`}`
              )
            : ['<i>No required channels configured yet.</i>'],
      }),
      'secpro_fsublist'
    );
  }

  if (cmd === 'useractivity') {
    let targetId = params.message.reply_to_message?.from?.id;
    let targetName =
      params.message.reply_to_message?.from?.first_name ||
      params.message.reply_to_message?.from?.username ||
      '';
    if (!targetId && params.args[0]) {
      const tok = params.args[0].trim();
      if (/^\d{4,20}$/.test(tok)) {
        targetId = Number(tok);
      } else if (tok.startsWith('@')) {
        const clean = tok.slice(1).toLowerCase();
        const [m] = await db
          .select()
          .from(groupMembers)
          .where(and(eq(groupMembers.groupId, group.id), sql`lower(${groupMembers.username}) = ${clean}`))
          .limit(1);
        if (m) {
          targetId = Number(m.telegramUserId);
          targetName = m.firstName;
        }
      }
    }
    if (!targetId && params.message.from?.id) {
      targetId = params.message.from.id;
      targetName = params.message.from.first_name || params.message.from.username || 'Member';
    }
    if (!targetId) {
      return await sendCard(
        formatKawaiiCard({
          theme: 'error',
          headerLabel: HEADER,
          title: 'USER NOT FOUND',
          lines: ['❖ Reply to a member or pass <code>/useractivity @username</code>.'],
        }),
        'secpro_useractivity_not_found'
      );
    }

    const [[gm], [stats], [warnAgg]] = await Promise.all([
      db
        .select()
        .from(groupMembers)
        .where(and(eq(groupMembers.groupId, group.id), eq(groupMembers.telegramUserId, String(targetId))))
        .limit(1),
      db
        .select()
        .from(groupUserStats)
        .where(and(eq(groupUserStats.groupId, group.id), eq(groupUserStats.telegramUserId, String(targetId))))
        .limit(1),
      db
        .select({ cnt: sql<number>`count(*)::int` })
        .from(groupWarnings)
        .where(
          and(
            eq(groupWarnings.groupId, group.id),
            eq(groupWarnings.targetTelegramUserId, String(targetId)),
            eq(groupWarnings.isActive, true)
          )
        ),
    ]);
    const cfg = await getOrCreateSecurityProConfig(group.id, chatIdStr);
    const label = gm?.firstName || targetName || `User ${targetId}`;
    const totalPoints = (stats?.rankingPoints ?? 0) + (stats?.gamePoints ?? 0);
    const userLevel = Math.max(1, Math.floor(totalPoints / 100) + 1);
    return await sendCard(
      formatKawaiiCard({
        theme: 'statistics',
        headerLabel: HEADER,
        title: `MEMBER ACTIVITY — ${label}`,
        statusBadge: stats ? `LVL ${userLevel}` : 'TRACKED',
        lines: [
          `❖ <b>User ID:</b> <code>${targetId}</code>${gm?.username ? ` (@${escapeHtml(gm.username)})` : ''}`,
          `❖ <b>Total Messages:</b> <b>${gm?.messageCount ?? stats?.messagesCount ?? 0}</b>`,
          `❖ <b>Ranking / Game Points:</b> <b>${stats?.rankingPoints ?? 0}</b> rank · <b>${stats?.gamePoints ?? 0}</b> game`,
          `❖ <b>Active Warnings:</b> <b>${warnAgg?.cnt ?? 0}/${cfg.warnThreshold}</b>`,
          `❖ <b>Last Active:</b> ${gm?.lastSeenAt ? `<code>${gm.lastSeenAt.toISOString().slice(0, 19).replace('T', ' ')} UTC</code>` : '<i>N/A</i>'}`,
        ],
      }),
      'secpro_useractivity'
    );
  }

  // All remaining commands require Group Admin / Owner / Platform Admin
  const perm = await verifySecurityProAdmin({
    chatId: chatIdStr,
    userId: params.message.from?.id,
    username: params.message.from?.username,
    senderChatId: params.message.sender_chat?.id,
  });
  if (!perm.allowed) {
    return await sendCard(
      formatKawaiiCard({
        theme: 'error',
        headerLabel: HEADER,
        title: 'GROUP ADMIN REQUIRED',
        lines: [`🚫 Only Group Administrators or Bot Owner can run <code>/${escapeHtml(cmd)}</code>.`],
      }),
      'secpro_admin_denied'
    );
  }

  const actorId = params.message.from?.id ? String(params.message.from.id) : 'admin';
  const actorName = params.message.from?.first_name || 'Admin';

  if (cmd === 'secsettings' || cmd === 'securitypro' || cmd === 'protectmenu') {
    const payload = await renderSecurityProSettingsPayload(group, 'main');
    return await sendCard(payload.text, 'secpro_settings_opened', payload.replyMarkup);
  }

  if (cmd === 'warnlimit') {
    const limit = Number(params.args[0] || 0);
    if (!Number.isInteger(limit) || limit < 1 || limit > 20) {
      const cfg = await getOrCreateSecurityProConfig(group.id, chatIdStr);
      return await sendCard(
        formatKawaiiCard({
          theme: 'security',
          headerLabel: HEADER,
          title: 'WARNING THRESHOLD SETTINGS',
          lines: [
            `❖ Current: <b>${cfg.warnThreshold}</b> warnings → <code>${escapeHtml(cfg.warnAction)}</code> (${cfg.warnMuteMinutes}m)`,
            '❖ Usage: <code>/warnlimit &lt;1-20&gt; [mute|kick|ban|delete] [minutes]</code>',
          ],
        }),
        'secpro_warnlimit_usage'
      );
    }
    const action = normalizeEnforcementAction(params.args[1], 'mute');
    const mins = params.args[2] ? Math.max(1, Math.min(10080, Number(params.args[2]) || 60)) : 60;
    await updateSecurityProConfig(group.id, chatIdStr, {
      warnThreshold: limit,
      warnAction: action,
      warnMuteMinutes: mins,
    });
    return await sendCard(
      formatKawaiiCard({
        theme: 'security',
        headerLabel: HEADER,
        title: 'WARN THRESHOLD UPDATED',
        lines: [
          `❖ <b>Threshold:</b> <b>${limit}</b> warnings`,
          `❖ <b>Auto-Action:</b> <code>${escapeHtml(action)}</code>${action === 'mute' ? ` (${mins}m)` : ''}`,
        ],
      }),
      'secpro_warnlimit_saved'
    );
  }

  if (cmd === 'nightmode') {
    const sub = (params.args[0] || 'status').toLowerCase();
    const cfg = await getOrCreateSecurityProConfig(group.id, chatIdStr);

    if (sub === 'on' || sub === 'off') {
      const on = sub === 'on';
      await updateSecurityProConfig(group.id, chatIdStr, {
        nightModeEnabled: on,
        ...(on ? {} : { nightModeIsLockedNow: false }),
      });
      if (!on && cfg.nightModeIsLockedNow) {
        await applyNightModeChatPermissions({
          chatId: chatIdStr,
          lock: false,
          mode: cfg.nightModeMode,
        }).catch(() => {});
      }
      return await sendCard(
        formatKawaiiCard({
          theme: 'security',
          headerLabel: HEADER,
          title: `NIGHT MODE ${on ? 'ENABLED' : 'DISABLED'}`,
          lines: [
            `❖ Schedule: <code>${escapeHtml(cfg.nightModeStart)} → ${escapeHtml(cfg.nightModeEnd)}</code> (${escapeHtml(cfg.nightModeTimezone)})`,
          ],
        }),
        `secpro_nightmode_${sub}`
      );
    }

    if (sub === 'set' && params.args[1] && params.args[2]) {
      const startOk = parseHhMmToMinutes(params.args[1]) !== null;
      const endOk = parseHhMmToMinutes(params.args[2]) !== null;
      const tz = params.args[3] || cfg.nightModeTimezone;
      if (!startOk || !endOk || !isValidTimeZoneName(tz)) {
        return await sendCard(
          formatKawaiiCard({
            theme: 'error',
            headerLabel: HEADER,
            title: 'INVALID NIGHT MODE SCHEDULE',
            lines: [
              '❖ Format: <code>/nightmode set 23:00 07:00 Asia/Kolkata</code>',
            ],
          }),
          'secpro_nightmode_invalid'
        );
      }
      await updateSecurityProConfig(group.id, chatIdStr, {
        nightModeEnabled: true,
        nightModeStart: params.args[1],
        nightModeEnd: params.args[2],
        nightModeTimezone: tz,
      });
      return await sendCard(
        formatKawaiiCard({
          theme: 'security',
          headerLabel: HEADER,
          title: 'NIGHT MODE SCHEDULE SAVED',
          lines: [
            `❖ Active daily: <code>${escapeHtml(params.args[1])} → ${escapeHtml(params.args[2])}</code> (${escapeHtml(tz)})`,
            `❖ Mode: <code>${escapeHtml(cfg.nightModeMode)}</code>`,
          ],
        }),
        'secpro_nightmode_set'
      );
    }

    if (sub === 'mode' && (params.args[1] === 'full_lock' || params.args[1] === 'media_lock')) {
      await updateSecurityProConfig(group.id, chatIdStr, { nightModeMode: params.args[1] });
      return await sendCard(
        formatKawaiiCard({
          theme: 'security',
          headerLabel: HEADER,
          title: 'NIGHT MODE LOCK TYPE UPDATED',
          lines: [`❖ Mode set to <code>${escapeHtml(params.args[1])}</code>`],
        }),
        'secpro_nightmode_mode'
      );
    }

    return await sendCard(
      formatKawaiiCard({
        theme: 'security',
        headerLabel: HEADER,
        title: 'NIGHT MODE STATUS',
        lines: [
          `❖ Enabled: <b>${cfg.nightModeEnabled ? 'YES ✅' : 'NO ❌'}</b>`,
          `❖ Schedule: <code>${escapeHtml(cfg.nightModeStart)} → ${escapeHtml(cfg.nightModeEnd)}</code> (${escapeHtml(cfg.nightModeTimezone)})`,
          `❖ Mode: <code>${escapeHtml(cfg.nightModeMode)}</code> · Locked Now: <b>${cfg.nightModeIsLockedNow ? 'YES' : 'NO'}</b>`,
          '❖ Usage: <code>/nightmode on|off|set 23:00 07:00 UTC|mode full_lock|media_lock</code>',
        ],
      }),
      'secpro_nightmode_status'
    );
  }

  if (cmd === 'banstickerset' || cmd === 'unbanstickerset') {
    const replyAny = params.message.reply_to_message as
      | (BroadcastCommandMessage & { sticker?: { set_name?: string } })
      | undefined;
    const rawSet = (replyAny?.sticker?.set_name || params.args[0] || '').trim().toLowerCase();
    if (!rawSet) {
      return await sendCard(
        formatKawaiiCard({
          theme: 'security',
          headerLabel: HEADER,
          title: 'STICKER SET FILTER USAGE',
          lines: [
            `❖ Reply to any sticker with <code>/${escapeHtml(cmd)}</code> or pass <code>/${escapeHtml(cmd)} PackShortName</code>.`,
          ],
        }),
        'secpro_stickerset_usage'
      );
    }
    const cfg = await getOrCreateSecurityProConfig(group.id, chatIdStr);
    const current = new Set((cfg.bannedStickerSets || []).map((s) => s.toLowerCase()));
    if (cmd === 'banstickerset') {
      current.add(rawSet);
    } else {
      current.delete(rawSet);
    }
    await updateSecurityProConfig(group.id, chatIdStr, { bannedStickerSets: Array.from(current) });
    return await sendCard(
      formatKawaiiCard({
        theme: 'security',
        headerLabel: HEADER,
        title: cmd === 'banstickerset' ? 'STICKER SET BANNED' : 'STICKER SET UNBANNED',
        lines: [
          `❖ Pack: <code>${escapeHtml(rawSet)}</code>`,
          `❖ Total Banned Sticker Sets: <b>${current.size}</b>`,
        ],
      }),
      `secpro_${cmd}`
    );
  }

  if (cmd === 'stickerfilter') {
    const sub = (params.args[0] || 'status').toLowerCase();
    const cfg = await getOrCreateSecurityProConfig(group.id, chatIdStr);
    if (sub === 'on' || sub === 'off') {
      await updateSecurityProConfig(group.id, chatIdStr, { stickerSpamEnabled: sub === 'on' });
      return await sendCard(
        formatKawaiiCard({
          theme: 'security',
          headerLabel: HEADER,
          title: `STICKER SPAM GUARD ${sub.toUpperCase()}`,
          lines: [`❖ Limit: <b>${cfg.stickerSpamMax}</b> stickers / <b>${cfg.stickerSpamWindowSeconds}s</b>`],
        }),
        'secpro_stickerfilter_toggle'
      );
    }
    if (sub === 'max' && Number(params.args[1]) >= 1) {
      const max = Math.max(1, Math.min(30, Number(params.args[1])));
      const win = params.args[2] ? Math.max(3, Math.min(120, Number(params.args[2]) || 10)) : cfg.stickerSpamWindowSeconds;
      await updateSecurityProConfig(group.id, chatIdStr, {
        stickerSpamEnabled: true,
        stickerSpamMax: max,
        stickerSpamWindowSeconds: win,
      });
      return await sendCard(
        formatKawaiiCard({
          theme: 'security',
          headerLabel: HEADER,
          title: 'STICKER SPAM LIMIT SAVED',
          lines: [`❖ Max <b>${max}</b> stickers in <b>${win}s</b> → <code>${escapeHtml(cfg.stickerSpamAction)}</code>`],
        }),
        'secpro_stickerfilter_max'
      );
    }
    if (sub === 'action' && params.args[1]) {
      const act = normalizeEnforcementAction(params.args[1], 'delete');
      await updateSecurityProConfig(group.id, chatIdStr, { stickerSpamAction: act });
      return await sendCard(
        formatKawaiiCard({
          theme: 'security',
          headerLabel: HEADER,
          title: 'STICKER SPAM ACTION SAVED',
          lines: [`❖ Action: <code>${escapeHtml(act)}</code>`],
        }),
        'secpro_stickerfilter_action'
      );
    }
    return await sendCard(
      formatKawaiiCard({
        theme: 'security',
        headerLabel: HEADER,
        title: 'STICKER PROTECTION STATUS',
        lines: [
          `❖ Sticker Spam: <b>${cfg.stickerSpamEnabled ? `ON (${cfg.stickerSpamMax}/${cfg.stickerSpamWindowSeconds}s)` : 'OFF'}</b>`,
          `❖ Action: <code>${escapeHtml(cfg.stickerSpamAction)}</code>`,
          `❖ Banned Sets (${cfg.bannedStickerSets.length}): ${cfg.bannedStickerSets.join(', ') || 'none'}`,
          '❖ Usage: <code>/stickerfilter on|off|max 4 10|action delete|warn|mute|kick</code>',
        ],
      }),
      'secpro_stickerfilter_status'
    );
  }

  if (cmd === 'banemojiset' || cmd === 'unbanemojiset') {
    const replyAny = params.message.reply_to_message as
      | (BroadcastCommandMessage & {
          entities?: Array<{ type?: string; custom_emoji_id?: string }>;
          caption_entities?: Array<{ type?: string; custom_emoji_id?: string }>;
        })
      | undefined;

    const extractedSets: string[] = [];
    if (replyAny) {
      const ents = [...(replyAny.entities || []), ...(replyAny.caption_entities || [])];
      const ids = ents
        .filter((e) => e.type === 'custom_emoji' && e.custom_emoji_id)
        .map((e) => String(e.custom_emoji_id));
      if (ids.length > 0) {
        const resolved = await resolveCustomEmojiSetNames(ids);
        for (const sn of resolved.values()) {
          if (sn && !extractedSets.includes(sn)) extractedSets.push(sn);
        }
      }
    }
    if (extractedSets.length === 0 && params.args[0]) {
      extractedSets.push(params.args[0].trim().toLowerCase());
    }

    if (extractedSets.length === 0) {
      return await sendCard(
        formatKawaiiCard({
          theme: 'security',
          headerLabel: HEADER,
          title: 'CUSTOM EMOJI SET FILTER',
          lines: [
            `❖ Reply to a message containing custom emojis with <code>/${escapeHtml(cmd)}</code>, or pass <code>/${escapeHtml(cmd)} PackSetName</code>.`,
          ],
        }),
        'secpro_emojiset_usage'
      );
    }

    const cfg = await getOrCreateSecurityProConfig(group.id, chatIdStr);
    const current = new Set((cfg.bannedCustomEmojiSets || []).map((s) => s.toLowerCase()));
    for (const s of extractedSets) {
      if (cmd === 'banemojiset') current.add(s);
      else current.delete(s);
    }
    await updateSecurityProConfig(group.id, chatIdStr, { bannedCustomEmojiSets: Array.from(current) });
    return await sendCard(
      formatKawaiiCard({
        theme: 'security',
        headerLabel: HEADER,
        title: cmd === 'banemojiset' ? 'CUSTOM EMOJI SET BANNED' : 'CUSTOM EMOJI SET UNBANNED',
        lines: [
          `❖ Set(s): ${extractedSets.map((s) => `<code>${escapeHtml(s)}</code>`).join(', ')}`,
          `❖ Total Banned Custom Emoji Sets: <b>${current.size}</b>`,
        ],
      }),
      `secpro_${cmd}`
    );
  }

  if (cmd === 'emojiprotect') {
    const sub = (params.args[0] || 'status').toLowerCase();
    const cfg = await getOrCreateSecurityProConfig(group.id, chatIdStr);
    if (sub === 'blockall' || sub === 'on') {
      await updateSecurityProConfig(group.id, chatIdStr, { blockAllCustomEmojis: true });
      return await sendCard(
        formatKawaiiCard({
          theme: 'security',
          headerLabel: HEADER,
          title: 'CUSTOM EMOJIS BLOCKED',
          lines: ['❖ All custom/premium emojis are now blocked for non-admin members.'],
        }),
        'secpro_emojiprotect_blockall'
      );
    }
    if (sub === 'allowall' || sub === 'off') {
      await updateSecurityProConfig(group.id, chatIdStr, {
        blockAllCustomEmojis: false,
        maxCustomEmojis: 0,
      });
      return await sendCard(
        formatKawaiiCard({
          theme: 'security',
          headerLabel: HEADER,
          title: 'CUSTOM EMOJIS ALLOWED',
          lines: ['❖ Blanket custom-emoji block disabled (per-set bans still apply if configured).'],
        }),
        'secpro_emojiprotect_allowall'
      );
    }
    if (sub === 'max') {
      const n = Math.max(0, Math.min(50, Number(params.args[1] || 0)));
      await updateSecurityProConfig(group.id, chatIdStr, { maxCustomEmojis: n });
      return await sendCard(
        formatKawaiiCard({
          theme: 'security',
          headerLabel: HEADER,
          title: 'CUSTOM EMOJI LIMIT UPDATED',
          lines: [`❖ Max custom emojis per message: <b>${n === 0 ? 'Unlimited' : n}</b>`],
        }),
        'secpro_emojiprotect_max'
      );
    }
    if (sub === 'action' && params.args[1]) {
      const act = normalizeEnforcementAction(params.args[1], 'delete');
      await updateSecurityProConfig(group.id, chatIdStr, { customEmojiAction: act });
      return await sendCard(
        formatKawaiiCard({
          theme: 'security',
          headerLabel: HEADER,
          title: 'EMOJI PROTECTION ACTION UPDATED',
          lines: [`❖ Action: <code>${escapeHtml(act)}</code>`],
        }),
        'secpro_emojiprotect_action'
      );
    }
    return await sendCard(
      formatKawaiiCard({
        theme: 'security',
        headerLabel: HEADER,
        title: 'PREMIUM EMOJI PROTECTION',
        lines: [
          `❖ Block All: <b>${cfg.blockAllCustomEmojis ? 'ON' : 'OFF'}</b> · Max/Msg: <b>${cfg.maxCustomEmojis || '∞'}</b>`,
          `❖ Action: <code>${escapeHtml(cfg.customEmojiAction)}</code>`,
          `❖ Banned Sets (${cfg.bannedCustomEmojiSets.length}): ${cfg.bannedCustomEmojiSets.join(', ') || 'none'}`,
          '❖ Usage: <code>/emojiprotect blockall|allowall|max N|action delete|warn|mute|kick</code>',
        ],
      }),
      'secpro_emojiprotect_status'
    );
  }

  if (cmd === 'shortnamefilter' || cmd === 'usernamefilter' || cmd === 'photofilter') {
    const sub = (params.args[0] || 'status').toLowerCase();
    const cfg = await getOrCreateSecurityProConfig(group.id, chatIdStr);

    if (cmd === 'shortnamefilter') {
      if (sub === 'on' || sub === 'off') {
        await updateSecurityProConfig(group.id, chatIdStr, { shortNameFilterEnabled: sub === 'on' });
      } else if (sub === 'min' && Number(params.args[1]) >= 1) {
        const minLen = Math.max(1, Math.min(12, Number(params.args[1])));
        await updateSecurityProConfig(group.id, chatIdStr, {
          shortNameFilterEnabled: true,
          minNameLength: minLen,
        });
      } else if (sub === 'action' && params.args[1]) {
        await updateSecurityProConfig(group.id, chatIdStr, {
          shortNameAction: normalizeEnforcementAction(params.args[1], 'delete'),
        });
      }
      const next = await getOrCreateSecurityProConfig(group.id, chatIdStr);
      return await sendCard(
        formatKawaiiCard({
          theme: 'security',
          headerLabel: HEADER,
          title: 'SHORT-NAME FILTER',
          lines: [
            `❖ Status: <b>${next.shortNameFilterEnabled ? 'ON ✅' : 'OFF ❌'}</b>`,
            `❖ Minimum Characters: <b>${next.minNameLength}</b> · Action: <code>${escapeHtml(next.shortNameAction)}</code>`,
            '❖ Usage: <code>/shortnamefilter on|off|min 3|action delete|warn|mute|kick</code>',
          ],
        }),
        'secpro_shortnamefilter'
      );
    }

    if (cmd === 'usernamefilter') {
      if (sub === 'on' || sub === 'off') {
        await updateSecurityProConfig(group.id, chatIdStr, { missingUsernameFilterEnabled: sub === 'on' });
      } else if (sub === 'action' && params.args[1]) {
        await updateSecurityProConfig(group.id, chatIdStr, {
          missingUsernameAction: normalizeEnforcementAction(params.args[1], 'delete'),
        });
      }
      const next = await getOrCreateSecurityProConfig(group.id, chatIdStr);
      return await sendCard(
        formatKawaiiCard({
          theme: 'security',
          headerLabel: HEADER,
          title: 'MISSING @USERNAME FILTER',
          lines: [
            `❖ Status: <b>${next.missingUsernameFilterEnabled ? 'ON ✅' : 'OFF ❌'}</b>`,
            `❖ Action: <code>${escapeHtml(next.missingUsernameAction)}</code>`,
            '❖ Usage: <code>/usernamefilter on|off|action delete|warn|mute|kick</code>',
          ],
        }),
        'secpro_usernamefilter'
      );
    }

    // photofilter
    if (sub === 'on' || sub === 'off') {
      await updateSecurityProConfig(group.id, chatIdStr, { missingPhotoFilterEnabled: sub === 'on' });
    } else if (sub === 'action' && params.args[1]) {
      await updateSecurityProConfig(group.id, chatIdStr, {
        missingPhotoAction: normalizeEnforcementAction(params.args[1], 'delete'),
      });
    }
    const next = await getOrCreateSecurityProConfig(group.id, chatIdStr);
    return await sendCard(
      formatKawaiiCard({
        theme: 'security',
        headerLabel: HEADER,
        title: 'MISSING PROFILE PHOTO FILTER',
        lines: [
          `❖ Status: <b>${next.missingPhotoFilterEnabled ? 'ON ✅' : 'OFF ❌'}</b>`,
          `❖ Action: <code>${escapeHtml(next.missingPhotoAction)}</code>`,
          '❖ Usage: <code>/photofilter on|off|action delete|warn|mute|kick</code>',
        ],
      }),
      'secpro_photofilter'
    );
  }

  if (cmd === 'fsub') {
    const sub = (params.args[0] || 'status').toLowerCase();
    const cfg = await getOrCreateSecurityProConfig(group.id, chatIdStr);
    if (sub === 'on' || sub === 'off') {
      await updateSecurityProConfig(group.id, chatIdStr, { forceSubEnabled: sub === 'on' });
    } else if (sub === 'mute' && (params.args[1] === 'on' || params.args[1] === 'off')) {
      await updateSecurityProConfig(group.id, chatIdStr, {
        forceSubMuteUnverified: params.args[1] === 'on',
      });
    } else if (sub === 'del' && (params.args[1] === 'on' || params.args[1] === 'off')) {
      await updateSecurityProConfig(group.id, chatIdStr, {
        forceSubDeleteMessage: params.args[1] === 'on',
      });
    }
    const next = await getOrCreateSecurityProConfig(group.id, chatIdStr);
    const chans = await getCachedForceSubChannels(chatIdStr);
    return await sendCard(
      formatKawaiiCard({
        theme: 'security',
        headerLabel: HEADER,
        title: 'FORCE SUBSCRIBE SETTINGS',
        lines: [
          `❖ Enabled: <b>${next.forceSubEnabled ? 'ON ✅' : 'OFF ❌'}</b> · Channels: <b>${chans.length}</b>`,
          `❖ Delete Msg: <b>${next.forceSubDeleteMessage ? 'ON' : 'OFF'}</b> · Mute Unverified: <b>${next.forceSubMuteUnverified ? 'ON' : 'OFF'}</b>`,
          '❖ Usage: <code>/fsub on|off|mute on|del on</code> · <code>/addfsub @channel [invite_link]</code> · <code>/delfsub @channel</code>',
        ],
      }),
      'secpro_fsub'
    );
  }

  if (cmd === 'addfsub') {
    const targetRef = (params.args[0] || '').trim();
    const inviteArg = (params.args[1] || '').trim();
    if (!targetRef) {
      return await sendCard(
        formatKawaiiCard({
          theme: 'security',
          headerLabel: HEADER,
          title: 'ADD FORCE SUBSCRIBE CHANNEL',
          lines: [
            '❖ Public channel: <code>/addfsub @mychannel</code>',
            '❖ Private channel: <code>/addfsub -1001234567890 https://t.me/+InviteCode</code>',
            '<i>Note: Add this bot as Administrator in the channel so Telegram allows membership verification.</i>',
          ],
        }),
        'secpro_addfsub_usage'
      );
    }

    const validInvite = inviteArg ? validateSafeHttpUrl(inviteArg) : null;
    if (inviteArg && !validInvite) {
      return await sendCard(
        formatKawaiiCard({
          theme: 'error',
          headerLabel: HEADER,
          title: 'INVALID INVITE LINK',
          lines: ['❖ Invite link must start with <code>https://t.me/...</code> or <code>https://...</code>.'],
        }),
        'secpro_addfsub_bad_url'
      );
    }

    const verified = await verifyTelegramForceSubTarget(targetRef);
    if (!verified.ok) {
      return await sendCard(
        formatKawaiiCard({
          theme: 'error',
          headerLabel: HEADER,
          title: 'UNABLE TO VERIFY CHANNEL',
          lines: [
            `❖ Telegram API: <code>${escapeHtml(verified.error)}</code>`,
            '❖ Make sure the channel exists and the bot has been added to it as an admin.',
          ],
        }),
        'secpro_addfsub_failed'
      );
    }

    const channelChatId = String(verified.chat.id);
    const channelUsername = verified.chat.username || null;
    const finalInvite = validInvite || verified.chat.inviteLink || null;
    const isPrivate = !channelUsername;

    await db
      .insert(groupForceSubChannels)
      .values({
        groupId: group.id,
        telegramChatId: chatIdStr,
        channelChatId,
        channelUsername,
        channelTitle: (verified.chat.title || targetRef).slice(0, 120),
        inviteLink: finalInvite,
        isPrivate,
        addedByTelegramId: actorId,
      })
      .onConflictDoUpdate({
        target: [groupForceSubChannels.telegramChatId, groupForceSubChannels.channelChatId],
        set: {
          channelUsername,
          channelTitle: (verified.chat.title || targetRef).slice(0, 120),
          inviteLink: finalInvite,
          isPrivate,
        },
      });
    await updateSecurityProConfig(group.id, chatIdStr, { forceSubEnabled: true });
    invalidateForceSubCache(chatIdStr);

    return await sendCard(
      formatKawaiiCard({
        theme: 'security',
        headerLabel: HEADER,
        title: 'FORCE SUBSCRIBE CHANNEL ADDED',
        lines: [
          `❖ <b>Channel:</b> ${escapeHtml(verified.chat.title || targetRef)} (<code>${channelChatId}</code>)`,
          `❖ <b>Type:</b> ${isPrivate ? 'Private Channel' : `Public (@${escapeHtml(channelUsername || '')})`}`,
          `❖ <b>Force Subscribe:</b> <b>ENABLED ✅</b>`,
          ...(!verified.canManageInviteLinks
            ? ['<i>Tip: Promote the bot as admin inside that channel if you have not already, so Telegram allows live subscriber checks.</i>']
            : []),
        ],
      }),
      'secpro_addfsub_success'
    );
  }

  if (cmd === 'delfsub') {
    const target = (params.args[0] || '').trim().toLowerCase();
    if (!target) {
      return await sendCard(
        formatKawaiiCard({
          theme: 'security',
          headerLabel: HEADER,
          title: 'REMOVE FORCE SUBSCRIBE CHANNEL',
          lines: ['❖ Usage: <code>/delfsub @channel|-100channel_id|all</code>'],
        }),
        'secpro_delfsub_usage'
      );
    }
    if (target === 'all') {
      await db.delete(groupForceSubChannels).where(eq(groupForceSubChannels.telegramChatId, chatIdStr));
      await updateSecurityProConfig(group.id, chatIdStr, { forceSubEnabled: false });
      invalidateForceSubCache(chatIdStr);
      return await sendCard(
        formatKawaiiCard({
          theme: 'security',
          headerLabel: HEADER,
          title: 'ALL FORCE SUBSCRIBE CHANNELS REMOVED',
          lines: ['❖ Force Subscribe has been disabled for this group.'],
        }),
        'secpro_delfsub_all'
      );
    }
    const cleanTarget = target.replace(/^@/, '');
    const deleted = await db
      .delete(groupForceSubChannels)
      .where(
        and(
          eq(groupForceSubChannels.telegramChatId, chatIdStr),
          sql`(lower(${groupForceSubChannels.channelChatId}) = ${target} OR lower(coalesce(${groupForceSubChannels.channelUsername}, '')) = ${cleanTarget})`
        )
      )
      .returning({ id: groupForceSubChannels.id });
    invalidateForceSubCache(chatIdStr);
    return await sendCard(
      formatKawaiiCard({
        theme: deleted.length > 0 ? 'security' : 'error',
        headerLabel: HEADER,
        title: deleted.length > 0 ? 'CHANNEL REMOVED' : 'CHANNEL NOT FOUND',
        lines: [
          deleted.length > 0
            ? `❖ Removed channel matching <code>${escapeHtml(target)}</code>.`
            : `❖ No ForceSub channel matched <code>${escapeHtml(target)}</code>.`,
        ],
      }),
      'secpro_delfsub_done'
    );
  }

  if (cmd === 'recurring') {
    const rows = await db
      .select()
      .from(groupRecurringMessages)
      .where(eq(groupRecurringMessages.telegramChatId, chatIdStr))
      .orderBy(desc(groupRecurringMessages.id))
      .limit(10);
    return await sendCard(
      formatKawaiiCard({
        theme: 'group',
        headerLabel: HEADER,
        title: `RECURRING MESSAGES — ${group.title}`,
        lines: [
          ...(rows.length > 0
            ? rows.map(
                (r) =>
                  `• <code>#${r.id}</code> [${r.isEnabled ? 'ACTIVE' : 'PAUSED'}] ${
                    r.scheduleMode === 'every_n_messages'
                      ? `every ${r.everyNMessages} msgs`
                      : `every ${r.intervalMinutes}m`
                  }${r.pinMessage ? ' 📌' : ''}${r.deletePrevious ? ' 🧹' : ''} — ${escapeHtml(r.messageText.slice(0, 45))}`
              )
            : ['<i>No recurring messages configured yet.</i>']),
          '',
          '❖ Timed: <code>/addrecurring 60m Join rules! | Rules :: https://t.me/... --pin --delprev</code>',
          '❖ Message Count: <code>/addrecurring 25msgs Follow updates! --delprev</code>',
          '❖ Manage: <code>/delrecurring &lt;id&gt;</code> · <code>/togglerecurring &lt;id&gt;</code>',
        ],
      }),
      'secpro_recurring_list'
    );
  }

  if (cmd === 'addrecurring') {
    const raw = params.rawArgsText.trim();
    const firstSpace = raw.search(/\s/);
    if (!raw || firstSpace === -1) {
      return await sendCard(
        formatKawaiiCard({
          theme: 'group',
          headerLabel: HEADER,
          title: 'ADD RECURRING MESSAGE',
          lines: [
            '❖ Timed: <code>/addrecurring 60m Welcome! [| Button :: https://url] [--pin] [--delprev]</code>',
            '❖ Every N Messages: <code>/addrecurring 20msgs Stay active! [--pin] [--delprev]</code>',
          ],
        }),
        'secpro_addrecurring_usage'
      );
    }

    const cadenceToken = raw.slice(0, firstSpace).trim().toLowerCase();
    let body = raw.slice(firstSpace + 1).trim();

    const pinMessage = /(?:^|\s)--pin(?:\s|$)/i.test(body);
    const deletePrevious = /(?:^|\s)--delprev(?:\s|$)/i.test(body);
    body = body
      .replace(/(?:^|\s)--pin(?:\s|$)/gi, ' ')
      .replace(/(?:^|\s)--delprev(?:\s|$)/gi, ' ')
      .trim();

    const buttons: Array<{ text: string; url: string }> = [];
    const segments = body.split('|').map((s) => s.trim());
    const messageText = segments[0] || '';
    for (const seg of segments.slice(1)) {
      const sep = seg.indexOf('::');
      if (sep > 0) {
        const label = seg.slice(0, sep).trim();
        const url = validateSafeHttpUrl(seg.slice(sep + 2).trim());
        if (label && url) {
          buttons.push({ text: label.slice(0, 48), url });
        }
      }
    }

    if (!messageText) {
      return await sendCard(
        formatKawaiiCard({
          theme: 'error',
          headerLabel: HEADER,
          title: 'EMPTY MESSAGE',
          lines: ['❖ Provide message text after the interval or message count.'],
        }),
        'secpro_addrecurring_empty'
      );
    }

    let scheduleMode: 'interval' | 'every_n_messages' = 'interval';
    let intervalMinutes = 60;
    let everyNMessages = 0;

    const msgMatch = cadenceToken.match(/^(\d{1,5})(?:msg|msgs|messages)$/);
    if (msgMatch) {
      scheduleMode = 'every_n_messages';
      everyNMessages = Math.max(3, Math.min(10000, Number(msgMatch[1])));
    } else {
      const sec = parseDurationTokenSeconds(cadenceToken);
      if (!sec) {
        return await sendCard(
          formatKawaiiCard({
            theme: 'error',
            headerLabel: HEADER,
            title: 'INVALID SCHEDULE CADENCE',
            lines: [
              '❖ Use e.g. <code>15m</code>, <code>2h</code>, <code>1d</code>, or <code>25msgs</code>.',
            ],
          }),
          'secpro_addrecurring_bad_cadence'
        );
      }
      intervalMinutes = Math.max(5, Math.min(43200, Math.round(sec / 60)));
    }

    const [created] = await db
      .insert(groupRecurringMessages)
      .values({
        groupId: group.id,
        telegramChatId: chatIdStr,
        messageText: messageText.slice(0, 1500),
        buttonsJson: buttons,
        scheduleMode,
        intervalMinutes,
        everyNMessages,
        pinMessage,
        deletePrevious,
        isEnabled: true,
        nextRunAt: new Date(Date.now() + intervalMinutes * 60_000),
        createdByTelegramId: actorId,
      })
      .returning();

    return await sendCard(
      formatKawaiiCard({
        theme: 'security',
        headerLabel: HEADER,
        title: `RECURRING MESSAGE #${created.id} SAVED`,
        lines: [
          `❖ <b>Cadence:</b> ${
            scheduleMode === 'every_n_messages'
              ? `Every <b>${everyNMessages}</b> messages`
              : `Every <b>${intervalMinutes}</b> minutes`
          }`,
          `❖ <b>Options:</b> Pin ${pinMessage ? 'ON 📌' : 'OFF'} · Delete Previous ${deletePrevious ? 'ON 🧹' : 'OFF'} · Buttons ${buttons.length}`,
          `❖ <b>Preview:</b> ${escapeHtml(messageText.slice(0, 120))}`,
        ],
      }),
      'secpro_addrecurring_saved'
    );
  }

  if (cmd === 'delrecurring' || cmd === 'togglerecurring') {
    const rid = Number(params.args[0] || 0);
    if (!Number.isInteger(rid) || rid <= 0) {
      return await sendCard(
        formatKawaiiCard({
          theme: 'error',
          headerLabel: HEADER,
          title: 'INVALID RECURRING ID',
          lines: [`❖ Usage: <code>/${escapeHtml(cmd)} &lt;id&gt;</code>`],
        }),
        'secpro_rec_bad_id'
      );
    }

    if (cmd === 'delrecurring') {
      const deleted = await db
        .delete(groupRecurringMessages)
        .where(and(eq(groupRecurringMessages.id, rid), eq(groupRecurringMessages.groupId, group.id)))
        .returning({ id: groupRecurringMessages.id });
      return await sendCard(
        formatKawaiiCard({
          theme: deleted.length > 0 ? 'security' : 'error',
          headerLabel: HEADER,
          title: deleted.length > 0 ? `RECURRING #${rid} DELETED` : 'RECURRING ID NOT FOUND',
          lines: [
            deleted.length > 0
              ? `❖ Recurring job <code>#${rid}</code> was removed.`
              : `❖ No recurring message <code>#${rid}</code> found in this group.`,
          ],
        }),
        'secpro_delrecurring'
      );
    }

    const [existing] = await db
      .select()
      .from(groupRecurringMessages)
      .where(and(eq(groupRecurringMessages.id, rid), eq(groupRecurringMessages.groupId, group.id)))
      .limit(1);
    if (!existing) {
      return await sendCard(
        formatKawaiiCard({
          theme: 'error',
          headerLabel: HEADER,
          title: 'RECURRING ID NOT FOUND',
          lines: [`❖ No recurring message <code>#${rid}</code> found in this group.`],
        }),
        'secpro_togglerecurring_missing'
      );
    }
    const nextEnabled = !existing.isEnabled;
    await db
      .update(groupRecurringMessages)
      .set({ isEnabled: nextEnabled, updatedAt: new Date() })
      .where(eq(groupRecurringMessages.id, rid));

    return await sendCard(
      formatKawaiiCard({
        theme: 'security',
        headerLabel: HEADER,
        title: `RECURRING #${rid} ${nextEnabled ? 'RESUMED' : 'PAUSED'}`,
        lines: [`❖ Status is now <b>${nextEnabled ? 'ACTIVE ✅' : 'PAUSED ⏸️'}</b>.`],
      }),
      'secpro_togglerecurring'
    );
  }

  return { handled: false, command: cmd, reason: 'unhandled_secpro_command' };
}

// ============================================================
// MEMBER JOIN ENFORCEMENT (Profile Checks + Join CAPTCHA)
// ============================================================

export async function handleSecurityProMemberJoin(params: {
  group: typeof groups.$inferSelect;
  chatId: string;
  user: {
    id: number;
    is_bot?: boolean;
    first_name?: string;
    last_name?: string;
    username?: string;
  };
}): Promise<{ skipWelcome: boolean; blocked: boolean; captchaPending: boolean }> {
  await ensureSecurityProTables();
  if (params.user.is_bot) {
    return { skipWelcome: false, blocked: false, captchaPending: false };
  }

  if (!markSecurityDedupOnce(`secjoin:${params.chatId}:${params.user.id}`, 30_000)) {
    return { skipWelcome: false, blocked: false, captchaPending: false };
  }

  const isExempt = await isSecurityProProtectedMember(
    params.group.id,
    params.chatId,
    params.user.id,
    params.user.username
  );
  if (isExempt) {
    return { skipWelcome: false, blocked: false, captchaPending: false };
  }

  const cfg = await getOrCreateSecurityProConfig(params.group.id, params.chatId);
  const fullName = [params.user.first_name || '', params.user.last_name || ''].join('').trim();
  const displayLabel =
    [params.user.first_name, params.user.last_name].filter(Boolean).join(' ').trim() ||
    (params.user.username ? `@${params.user.username}` : `User ${params.user.id}`);

  // 1. Join Profile Checks
  if (cfg.checkProfileOnJoin) {
    let profileViolationReason: string | null = null;
    let action: EnforcementActionType = 'delete';

    if (cfg.shortNameFilterEnabled && fullName.length < cfg.minNameLength) {
      profileViolationReason = `Join short-name check (${fullName.length} < ${cfg.minNameLength} chars)`;
      action = normalizeEnforcementAction(cfg.shortNameAction, 'kick');
    } else if (cfg.missingUsernameFilterEnabled && !params.user.username) {
      profileViolationReason = 'Join check: missing Telegram @username';
      action = normalizeEnforcementAction(cfg.missingUsernameAction, 'mute');
    } else if (cfg.missingPhotoFilterEnabled) {
      const cnt = await getCachedProfilePhotoCount(params.user.id);
      if (cnt === 0) {
        profileViolationReason = 'Join check: missing profile photo';
        action = normalizeEnforcementAction(cfg.missingPhotoAction, 'mute');
      }
    }

    if (profileViolationReason && (action === 'kick' || action === 'ban' || action === 'mute')) {
      await executeSecurityProRuleAction({
        group: params.group,
        chatId: params.chatId,
        userId: params.user.id,
        firstName: params.user.first_name,
        username: params.user.username,
        action,
        ruleKey: 'join_profile_check',
        reason: profileViolationReason,
      });
      if (action === 'kick' || action === 'ban') {
        return { skipWelcome: true, blocked: true, captchaPending: false };
      }
    }
  }

  // 2. Join Verification & CAPTCHA
  if (cfg.joinCaptchaEnabled) {
    if (params.group.canRestrictMembers) {
      await restrictTelegramChatMember({
        chatId: params.chatId,
        userId: params.user.id,
        permissions: { can_send_messages: false },
      }).catch(() => {});
    }

    const timeoutSec = Math.max(30, Math.min(600, cfg.joinCaptchaTimeoutSeconds || 120));
    const expiresAt = new Date(Date.now() + timeoutSec * 1000);

    const [pending] = await db
      .insert(groupPendingCaptchas)
      .values({
        groupId: params.group.id,
        telegramChatId: params.chatId,
        targetTelegramUserId: String(params.user.id),
        targetName: displayLabel.slice(0, 120),
        status: 'pending',
        expiresAt,
      })
      .returning();

    const userTag = params.user.username
      ? `@${escapeHtml(params.user.username)}`
      : `<a href="tg://user?id=${params.user.id}">${escapeHtml(displayLabel)}</a>`;

    const sent = await sendTelegramMessage({
      chatId: params.chatId,
      parseMode: 'HTML',
      text: formatKawaiiCard({
        theme: 'security',
        headerLabel: HEADER,
        title: 'JOIN VERIFICATION (CAPTCHA)',
        statusBadge: `${timeoutSec}s LIMIT`,
        lines: [
          `❖ Welcome ${userTag}! Messaging is paused until you verify you are human.`,
          `❖ <b>Timeout Action:</b> <code>${escapeHtml(cfg.joinCaptchaFailAction)}</code> after ${timeoutSec}s`,
        ],
        footer: 'Tap the verification button below to unlock chat access.',
      }),
      replyMarkup: {
        inline_keyboard: [
          [
            {
              text: '✅ I Am Human — Verify Access',
              callback_data: `secpro:captcha:${params.group.id}:${params.user.id}`,
            },
          ],
        ],
      },
    });

    if (sent.ok && pending) {
      await db
        .update(groupPendingCaptchas)
        .set({ promptMessageId: sent.messageId })
        .where(eq(groupPendingCaptchas.id, pending.id))
        .catch(() => {});
    }

    return { skipWelcome: false, blocked: false, captchaPending: true };
  }

  return { skipWelcome: false, blocked: false, captchaPending: false };
}

export async function notifyAdminsOnGroupReport(params: {
  group: typeof groups.$inferSelect;
  reportId: number;
  reason: string;
  details: string;
  reporterLabel: string;
  reportedUserId?: number | null;
  reportedUserName?: string | null;
  reportedMessageId?: number | null;
}): Promise<{ quickActionKeyboard?: Record<string, unknown>; forwardedToLogChat: boolean }> {
  await ensureSecurityProTables();
  const gid = params.group.id;
  const rows: Array<Array<{ text: string; callback_data: string }>> = [];
  const topRow: Array<{ text: string; callback_data: string }> = [];
  if (params.reportedMessageId) {
    topRow.push({
      text: '🗑️ Del Msg',
      callback_data: `secpro:rep_del:${gid}:${params.reportedMessageId}`,
    });
  }
  if (params.reportedUserId) {
    topRow.push({
      text: '⚠️ Warn',
      callback_data: `secpro:rep_warn:${gid}:${params.reportedUserId}`,
    });
  }
  if (topRow.length > 0) rows.push(topRow);
  if (params.reportedUserId) {
    rows.push([
      { text: '🔇 Mute 1h', callback_data: `secpro:rep_mute:${gid}:${params.reportedUserId}` },
      { text: '🔨 Ban', callback_data: `secpro:rep_ban:${gid}:${params.reportedUserId}` },
    ]);
  }
  const quickActionKeyboard = rows.length > 0 ? { inline_keyboard: rows } : undefined;

  const [cfg, [logCfg]] = await Promise.all([
    getOrCreateSecurityProConfig(gid, params.group.telegramChatId),
    db
      .select()
      .from(groupLogConfig)
      .where(eq(groupLogConfig.telegramChatId, params.group.telegramChatId))
      .limit(1),
  ]);

  let forwardedToLogChat = false;
  if (cfg.modLogNotifyAdmins && logCfg?.isEnabled && logCfg.logChatId) {
    const alertText = formatKawaiiCard({
      theme: 'security',
      headerLabel: HEADER,
      title: `ADMIN REPORT ALERT #${params.reportId}`,
      statusBadge: params.reason.toUpperCase(),
      lines: [
        `❖ <b>Group:</b> ${escapeHtml(params.group.title)} (<code>${escapeHtml(params.group.telegramChatId)}</code>)`,
        `❖ <b>Reporter:</b> ${escapeHtml(params.reporterLabel)}`,
        ...(params.reportedUserId
          ? [
              `❖ <b>Target User:</b> ${escapeHtml(params.reportedUserName || 'Member')} (<code>${params.reportedUserId}</code>)`,
            ]
          : []),
        ...(params.reportedMessageId
          ? [`❖ <b>Message ID:</b> <code>#${params.reportedMessageId}</code>`]
          : []),
        `❖ <b>Details:</b> ${escapeHtml(params.details.slice(0, 260))}`,
      ],
      footer: 'Group Admins can take instant moderation action using the buttons below.',
    });
    const sent = await sendTelegramMessage({
      chatId: logCfg.logChatId,
      parseMode: 'HTML',
      text: alertText,
      replyMarkup: quickActionKeyboard,
    }).catch(() => ({ ok: false }));
    forwardedToLogChat = Boolean(sent.ok);
  }

  return { quickActionKeyboard, forwardedToLogChat };
}

// ============================================================
// BACKGROUND SCHEDULER (Night Mode, Captcha Timeouts, Interval Recurring)
// ============================================================

let secProTimer: NodeJS.Timeout | null = null;
let secProTickRunning = false;

export async function tickSecurityProBackground(): Promise<{
  nightTransitions: number;
  captchasTimedOut: number;
  recurringDispatched: number;
}> {
  if (secProTickRunning) {
    return { nightTransitions: 0, captchasTimedOut: 0, recurringDispatched: 0 };
  }
  secProTickRunning = true;
  let nightTransitions = 0;
  let captchasTimedOut = 0;
  let recurringDispatched = 0;

  try {
    await ensureSecurityProTables();
    const now = new Date();

    // 1. Night Mode Transitions
    const nightConfigs = await db
      .select()
      .from(groupSecurityProConfigs)
      .where(eq(groupSecurityProConfigs.nightModeEnabled, true));

    for (const cfg of nightConfigs) {
      const currentMin = getCurrentMinutesInTimezone(cfg.nightModeTimezone);
      const shouldBeLocked = isTimeWithinNightWindow(
        currentMin,
        cfg.nightModeStart,
        cfg.nightModeEnd
      );
      if (shouldBeLocked !== cfg.nightModeIsLockedNow) {
        const permRes = await applyNightModeChatPermissions({
          chatId: cfg.telegramChatId,
          lock: shouldBeLocked,
          mode: cfg.nightModeMode,
        });
        if (permRes.ok) {
          nightTransitions++;
          await db
            .update(groupSecurityProConfigs)
            .set({
              nightModeIsLockedNow: shouldBeLocked,
              nightModeLastChangedAt: now,
              updatedAt: now,
            })
            .where(eq(groupSecurityProConfigs.id, cfg.id));
          invalidateSecurityProConfigCache(cfg.telegramChatId);

          await sendTelegramMessage({
            chatId: cfg.telegramChatId,
            parseMode: 'HTML',
            text: formatKawaiiCard({
              theme: 'security',
              headerLabel: HEADER,
              title: shouldBeLocked ? 'NIGHT MODE ACTIVATED 🌙' : 'NIGHT MODE ENDED ☀️',
              lines: [
                shouldBeLocked
                  ? `❖ Group permissions locked (${escapeHtml(cfg.nightModeMode)}) until <code>${escapeHtml(cfg.nightModeEnd)}</code> (${escapeHtml(cfg.nightModeTimezone)}).`
                  : `❖ Morning! Group messaging permissions restored.`,
              ],
            }),
          }).catch(() => {});

          await logModerationAction({
            groupId: cfg.groupId,
            telegramChatId: cfg.telegramChatId,
            action: shouldBeLocked ? 'night_mode_locked' : 'night_mode_unlocked',
            actorName: 'KRISH Night Mode Scheduler',
            reason: `Schedule ${cfg.nightModeStart}-${cfg.nightModeEnd} (${cfg.nightModeTimezone})`,
          });
        }
      }
    }

    // 2. CAPTCHA Expirations
    const expiredCaptchas = await db
      .select()
      .from(groupPendingCaptchas)
      .where(and(eq(groupPendingCaptchas.status, 'pending'), lte(groupPendingCaptchas.expiresAt, now)))
      .limit(20);

    for (const row of expiredCaptchas) {
      const [claimed] = await db
        .update(groupPendingCaptchas)
        .set({ status: 'timed_out' })
        .where(and(eq(groupPendingCaptchas.id, row.id), eq(groupPendingCaptchas.status, 'pending')))
        .returning();
      if (!claimed) continue;

      captchasTimedOut++;
      if (claimed.promptMessageId) {
        await deleteTelegramMessage({
          chatId: claimed.telegramChatId,
          messageId: claimed.promptMessageId,
        }).catch(() => {});
      }

      const [cfg] = await db
        .select()
        .from(groupSecurityProConfigs)
        .where(eq(groupSecurityProConfigs.telegramChatId, claimed.telegramChatId))
        .limit(1);

      const failAction = cfg?.joinCaptchaFailAction || 'kick';
      const targetId = Number(claimed.targetTelegramUserId);
      if (Number.isFinite(targetId) && targetId > 0) {
        const tgAdmin = await isTelegramChatAdministrator(claimed.telegramChatId, targetId).catch(() => ({
          isAdmin: false,
        }));
        if (!tgAdmin.isAdmin && failAction === 'kick') {
          const bRes = await banTelegramChatMember({
            chatId: claimed.telegramChatId,
            userId: targetId,
          }).catch(() => ({ ok: false }));
          if (bRes.ok) {
            await unbanTelegramChatMember({
              chatId: claimed.telegramChatId,
              userId: targetId,
              onlyIfBanned: true,
            }).catch(() => {});
          }
        }
      }

      await logModerationAction({
        groupId: claimed.groupId,
        telegramChatId: claimed.telegramChatId,
        action: `captcha_timeout_${failAction}`,
        targetTelegramId: claimed.targetTelegramUserId,
        targetName: claimed.targetName,
        actorName: 'KRISH Captcha Guard',
        reason: `Did not complete join CAPTCHA in time`,
      });
    }

    // 3. Interval Recurring Messages
    const dueRecurring = await db
      .select()
      .from(groupRecurringMessages)
      .where(
        and(
          eq(groupRecurringMessages.isEnabled, true),
          eq(groupRecurringMessages.scheduleMode, 'interval'),
          lte(groupRecurringMessages.nextRunAt, now)
        )
      )
      .limit(12);

    for (const item of dueRecurring) {
      const nextAt = new Date(Date.now() + Math.max(5, item.intervalMinutes) * 60_000);
      const [claimed] = await db
        .update(groupRecurringMessages)
        .set({ nextRunAt: nextAt, updatedAt: now })
        .where(
          and(
            eq(groupRecurringMessages.id, item.id),
            eq(groupRecurringMessages.isEnabled, true),
            lte(groupRecurringMessages.nextRunAt, now)
          )
        )
        .returning();
      if (!claimed) continue;

      const sent = await dispatchRecurringMessageItem(claimed);
      if (sent.ok) recurringDispatched++;
    }
  } catch (err) {
    console.warn('[SecurityPro] background tick error:', err);
  } finally {
    secProTickRunning = false;
  }

  return { nightTransitions, captchasTimedOut, recurringDispatched };
}

export function startSecurityProScheduler(): void {
  if (secProTimer) return;
  void ensureSecurityProTables().catch(() => {});
  secProTimer = setInterval(() => {
    void tickSecurityProBackground();
  }, 30_000);
}

export function stopSecurityProScheduler(): void {
  if (secProTimer) {
    clearInterval(secProTimer);
    secProTimer = null;
  }
}
