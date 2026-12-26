/**
 * KRISH GROUP RANKING PRO — Alexa-Style Bio Link Protection, Anti-Fraud Referral System & Group Promotion Requests
 *
 * Strict Integrity Rules:
 * - Zero fake data, zero fabricated bio checks, zero unverified Telegram capabilities.
 * - Bio inspection relies strictly on Telegram Bot API `getChat(userId)` bio & `chat_join_request.bio`.
 *   When Telegram user privacy hides bio, we record `bioHiddenByPrivacy` honestly and never fabricate links.
 * - Group Owners, Group Admins, Anonymous Admins, Bot Owners, Platform Admins & Approved members are never punished.
 * - Save Settings confirms ONLY after PostgreSQL persistence succeeds.
 * - Referral attribution enforces brand-new user verification BEFORE profile auto-creation.
 * - Group Promotion Request `/done` coexists safely with Quiz Creator `/done` (checked upstream).
 */

import crypto from 'crypto';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  auditLogs,
  groupMembers,
  groupMessagePolicies,
  groupWarnings,
  groups,
  systemSettings,
  telegramUsers,
  tgUserProfiles,
} from '../db/schema.ts';
import { writeAuditLog } from '../db/users.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import { formatBotCard, KAWAII_FOOTER } from './bot-reply-formatter.ts';
import {
  awardUserCoinsAndXp,
  ensureTgUserProfile,
  goldHeader,
} from './bot-ultimate-economy.ts';
import { getAllAuthorizedTelegramAdminIds, isAuthorizedTelegramAdmin } from './broadcast.ts';
import type {
  BroadcastCommandMessage as TelegramMessage,
  TelegramCallbackQuery,
} from './broadcast-commands.ts';
import { isMemberAllFree } from './free-permissions.ts';
import { isUserApprovedInGroup } from './group-approval-system.ts';
import { isBotOwner } from './group-removal-system.ts';
import { containsBlockedLink } from './message-retention-utils.ts';
import { invalidateGroupPolicyCache, logModerationAction, updateGroupMessagePolicy } from './message-retention.ts';
import {
  answerTelegramCallbackQuery,
  banTelegramChatMember,
  declineChatJoinRequest,
  deleteTelegramMessage,
  editTelegramMessageText,
  getTelegramChatAdministrators,
  getTelegramUserBio,
  getVerifiedBotInfo,
  isTelegramChatAdministrator,
  restrictTelegramChatMember,
  sendTelegramMessage,
  verifyAndFetchTelegramGroup,
} from './telegram.ts';
import { getViralGrowthAdminConfig } from './viral-ux-engine.ts';

export const ALEXA_EXPANSION_COMMAND_NAMES = new Set<string>([
  'bioprotection',
  'biostatus',
  'biosettings',
  'referralhelp',
  'promotionstatus',
  'promotionrules',
]);

export type BioActionType = 'warn' | 'mute' | 'ban';

export interface AlexaBioProtectionConfig {
  groupId: number;
  telegramChatId: string;
  enabled: boolean;
  action: BioActionType;
  muteMinutes: number;
  deleteMessage: boolean;
  checkJoinRequests: boolean;
  protectAdmins: boolean;
  checkedCount: number;
  bioHiddenByPrivacyCount: number;
  detectedViolationCount: number;
  actionsTakenCount: number;
  lastCheckedAt: string | null;
  lastActionAt: string | null;
  updatedAt: string;
  updatedByTelegramId: string | null;
}

interface BioDraftState {
  enabled: boolean;
  action: BioActionType;
  muteMinutes: number;
  deleteMessage: boolean;
  checkJoinRequests: boolean;
  dirty: boolean;
  updatedAt: string;
}

export interface ReferralAuditEntry {
  id: string;
  referrerId: string;
  referredUserId: string;
  referredUsername: string | null;
  status: 'credited' | 'blocked_self' | 'blocked_existing_user' | 'blocked_duplicate' | 'blocked_disabled';
  reason: string;
  createdAt: string;
}

export interface GroupPromotionRequestRecord {
  id: string;
  groupId: number;
  telegramChatId: string;
  groupTitle: string;
  groupUsername: string | null;
  memberCount: number;
  requesterTelegramId: string;
  requesterName: string;
  requesterUsername: string | null;
  note: string;
  botIsAdmin: boolean;
  botCanDelete: boolean;
  botCanRestrict: boolean;
  botCanPin: boolean;
  status: 'pending' | 'approved' | 'rejected';
  reviewedByTelegramId: string | null;
  reviewedByName: string | null;
  reviewNote: string | null;
  createdAt: string;
  updatedAt: string;
}

const MUTE_DURATION_PRESETS = [
  { label: '15m', minutes: 15 },
  { label: '30m', minutes: 30 },
  { label: '1h', minutes: 60 },
  { label: '6h', minutes: 360 },
  { label: '12h', minutes: 720 },
  { label: '24h', minutes: 1440 },
] as const;

const bioConfigCache = new Map<number, { value: AlexaBioProtectionConfig; expiresAt: number }>();

function formatMuteDurationLabel(minutes: number): string {
  if (minutes < 60) return `${minutes}m`;
  const hrs = Math.round(minutes / 60);
  return `${hrs}h`;
}

async function readSystemJson<T>(key: string, fallback: T): Promise<T> {
  const [row] = await db
    .select()
    .from(systemSettings)
    .where(eq(systemSettings.settingKey, key))
    .limit(1);
  if (!row || row.settingValue === undefined || row.settingValue === null) return fallback;
  return row.settingValue as T;
}

async function writeSystemJson(key: string, value: unknown): Promise<void> {
  if (value === null || value === undefined) {
    await db.delete(systemSettings).where(eq(systemSettings.settingKey, key));
    return;
  }
  const now = new Date();
  await db
    .insert(systemSettings)
    .values({ settingKey: key, settingValue: value, updatedAt: now })
    .onConflictDoUpdate({
      target: systemSettings.settingKey,
      set: { settingValue: value, updatedAt: now },
    });
}

function bioConfigKey(groupId: number): string {
  return `alexa_bio_protection:${groupId}`;
}

function bioDraftKey(groupId: number, userId: number | string): string {
  return `alexa_bio_draft:${groupId}:${userId}`;
}

export async function getAlexaBioConfig(
  groupId: number,
  telegramChatId: string
): Promise<AlexaBioProtectionConfig> {
  const cached = bioConfigCache.get(groupId);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }

  const defaults: AlexaBioProtectionConfig = {
    groupId,
    telegramChatId,
    enabled: false,
    action: 'warn',
    muteMinutes: 60,
    deleteMessage: true,
    checkJoinRequests: true,
    protectAdmins: true,
    checkedCount: 0,
    bioHiddenByPrivacyCount: 0,
    detectedViolationCount: 0,
    actionsTakenCount: 0,
    lastCheckedAt: null,
    lastActionAt: null,
    updatedAt: new Date().toISOString(),
    updatedByTelegramId: null,
  };

  const stored = await readSystemJson<Partial<AlexaBioProtectionConfig> | null>(
    bioConfigKey(groupId),
    null
  );
  // Check existing groupMessagePolicies.cleanBio if no explicit Alexa key exists yet
  const [policy] = await db
    .select({ cleanBio: groupMessagePolicies.cleanBio })
    .from(groupMessagePolicies)
    .where(eq(groupMessagePolicies.groupId, groupId))
    .limit(1);

  const merged: AlexaBioProtectionConfig = {
    ...defaults,
    ...(stored || {}),
    groupId,
    telegramChatId,
    enabled:
      stored && typeof stored.enabled === 'boolean'
        ? stored.enabled
        : Boolean(policy?.cleanBio),
    action:
      stored?.action === 'mute' || stored?.action === 'ban' || stored?.action === 'warn'
        ? stored.action
        : 'warn',
    muteMinutes:
      typeof stored?.muteMinutes === 'number' && stored.muteMinutes > 0
        ? stored.muteMinutes
        : 60,
  };

  bioConfigCache.set(groupId, { value: merged, expiresAt: Date.now() + 10_000 });
  return merged;
}

export async function saveAlexaBioConfig(
  config: AlexaBioProtectionConfig
): Promise<AlexaBioProtectionConfig> {
  const next: AlexaBioProtectionConfig = {
    ...config,
    updatedAt: new Date().toISOString(),
  };
  await writeSystemJson(bioConfigKey(next.groupId), next);
  await updateGroupMessagePolicy({
    groupId: next.groupId,
    telegramChatId: next.telegramChatId,
    patch: { cleanBio: next.enabled },
    updatedByTelegramId: next.updatedByTelegramId,
  });
  invalidateGroupPolicyCache(next.groupId);
  bioConfigCache.set(next.groupId, { value: next, expiresAt: Date.now() + 10_000 });
  return next;
}

async function incrementBioCounters(
  config: AlexaBioProtectionConfig,
  delta: Partial<{
    checkedCount: number;
    bioHiddenByPrivacyCount: number;
    detectedViolationCount: number;
    actionsTakenCount: number;
    lastCheckedAt: string;
    lastActionAt: string;
  }>
): Promise<void> {
  const updated: AlexaBioProtectionConfig = {
    ...config,
    checkedCount: config.checkedCount + (delta.checkedCount || 0),
    bioHiddenByPrivacyCount:
      config.bioHiddenByPrivacyCount + (delta.bioHiddenByPrivacyCount || 0),
    detectedViolationCount:
      config.detectedViolationCount + (delta.detectedViolationCount || 0),
    actionsTakenCount: config.actionsTakenCount + (delta.actionsTakenCount || 0),
    lastCheckedAt: delta.lastCheckedAt || config.lastCheckedAt,
    lastActionAt: delta.lastActionAt || config.lastActionAt,
  };
  await writeSystemJson(bioConfigKey(updated.groupId), updated).catch(() => {});
  bioConfigCache.set(updated.groupId, { value: updated, expiresAt: Date.now() + 10_000 });
}

async function getBioDraft(
  groupId: number,
  userId: number | string,
  committed: AlexaBioProtectionConfig
): Promise<BioDraftState> {
  const stored = await readSystemJson<BioDraftState | null>(bioDraftKey(groupId, userId), null);
  if (stored) return stored;
  return {
    enabled: committed.enabled,
    action: committed.action,
    muteMinutes: committed.muteMinutes,
    deleteMessage: committed.deleteMessage,
    checkJoinRequests: committed.checkJoinRequests,
    dirty: false,
    updatedAt: committed.updatedAt,
  };
}

async function saveBioDraft(
  groupId: number,
  userId: number | string,
  draft: BioDraftState
): Promise<void> {
  await writeSystemJson(bioDraftKey(groupId, userId), {
    ...draft,
    updatedAt: new Date().toISOString(),
  });
}

async function verifyCallerIsGroupAdminOrOwner(params: {
  chatId: string | number;
  userId: number;
  username?: string;
  senderChatId?: number | string;
}): Promise<boolean> {
  if (
    params.userId === 1087968824 &&
    params.senderChatId !== undefined &&
    String(params.senderChatId) === String(params.chatId)
  ) {
    return true;
  }
  if (await isBotOwner(params.userId, params.username)) return true;
  const plat = await isAuthorizedTelegramAdmin(String(params.userId), params.username);
  if (plat.authorized) return true;
  const tgAdmin = await isTelegramChatAdministrator(params.chatId, params.userId);
  return tgAdmin.isAdmin;
}

function buildBioProtectionPanelPayload(params: {
  group: typeof groups.$inferSelect;
  committed: AlexaBioProtectionConfig;
  draft: BioDraftState;
  savedNotice?: string;
}): { text: string; replyMarkup: Record<string, unknown> } {
  const { group, committed, draft } = params;
  const botPermsOk = group.canRestrictMembers && group.canDeleteMessages;
  const permNotes: string[] = [];
  if (!group.canDeleteMessages) permNotes.push('Delete Messages ❌');
  if (!group.canRestrictMembers) permNotes.push('Ban/Restrict Users ❌');

  const lines = [
    `<b>Group:</b> ${escapeHtml(group.title)} (<code>${escapeHtml(group.telegramChatId)}</code>)`,
    `<b>Saved Status:</b> ${committed.enabled ? '🟢 ON' : '🔴 OFF'} | <b>Action:</b> <code>${committed.action.toUpperCase()}</code> | <b>Mute:</b> <code>${formatMuteDurationLabel(committed.muteMinutes)}</code>`,
    `<b>Draft Editor:</b> ${draft.enabled ? '🟢 ON' : '🔴 OFF'} | <b>Action:</b> <code>${draft.action.toUpperCase()}</code> | <b>Mute:</b> <code>${formatMuteDurationLabel(draft.muteMinutes)}</code>${draft.dirty ? ' <i>(unsaved)</i>' : ' <i>(synced ✅)</i>'}`,
    '',
    '<b>Detection Source (Real Telegram API):</b>',
    '• Inspects public Telegram user bio via <code>getChat</code> &amp; <code>chat_join_request.bio</code>.',
    '• <i>Note:</i> If a user hides their bio via Telegram privacy settings, Telegram omits it — the bot never guesses or fabricates bio links.',
    '• <i>Exemptions:</i> Group Owner, Admins, Anonymous Admins &amp; Approved members are always safe.',
    '',
    `<b>Bot Rights:</b> ${botPermsOk ? 'All Moderation Rights Ready ✅' : `Missing: ${permNotes.join(', ')}`}`,
    `<b>Live Stats:</b> Checked <b>${committed.checkedCount}</b> · Privacy Hidden <b>${committed.bioHiddenByPrivacyCount}</b> · Violations <b>${committed.detectedViolationCount}</b> · Actions <b>${committed.actionsTakenCount}</b>`,
  ];

  if (params.savedNotice) {
    lines.push('', `✨ <b>${escapeHtml(params.savedNotice)}</b>`);
  }

  const text = formatBotCard({
    theme: 'security',
    title: '🛡️ Alexa-Style Bio Link Protection',
    statusBadge: draft.enabled ? 'SHIELD ON' : 'SHIELD OFF',
    lines,
    footer: KAWAII_FOOTER,
  });

  const gId = group.id;
  const durationButtons = MUTE_DURATION_PRESETS.map((p) => ({
    text: `${draft.muteMinutes === p.minutes ? '✅ ' : ''}${p.label}`,
    callback_data: `alexa:bio:dur:${gId}:${p.minutes}`,
  }));

  const replyMarkup = {
    inline_keyboard: [
      [
        {
          text: draft.enabled ? '🟢 Protection: ON' : '🔴 Protection: OFF',
          callback_data: `alexa:bio:toggle:${gId}`,
        },
        {
          text: `🗑 Del Msg: ${draft.deleteMessage ? 'ON' : 'OFF'}`,
          callback_data: `alexa:bio:delmsg:${gId}`,
        },
      ],
      [
        {
          text: `${draft.action === 'warn' ? '✅ ' : ''}⚠️ Warn`,
          callback_data: `alexa:bio:act:${gId}:warn`,
        },
        {
          text: `${draft.action === 'mute' ? '✅ ' : ''}🔇 Mute`,
          callback_data: `alexa:bio:act:${gId}:mute`,
        },
        {
          text: `${draft.action === 'ban' ? '✅ ' : ''}🔨 Ban`,
          callback_data: `alexa:bio:act:${gId}:ban`,
        },
      ],
      durationButtons.slice(0, 3),
      durationButtons.slice(3, 6),
      [
        { text: '💾 Save Settings', callback_data: `alexa:bio:save:${gId}` },
        { text: '↺ Reset Settings', callback_data: `alexa:bio:reset:${gId}` },
      ],
      [
        { text: '📊 Protection Status', callback_data: `alexa:bio:status:${gId}` },
        { text: '◀️ Back', callback_data: `alexa:bio:back:${gId}` },
        { text: '✕ Close', callback_data: 'alexa:bio:close' },
      ],
    ],
  };

  return { text, replyMarkup };
}

function buildBioStatusText(
  group: typeof groups.$inferSelect,
  cfg: AlexaBioProtectionConfig
): string {
  return formatBotCard({
    theme: 'security',
    title: '📊 Bio Link Protection Status',
    statusBadge: cfg.enabled ? 'ACTIVE 🟢' : 'DISABLED 🔴',
    lines: [
      `<b>Group:</b> ${escapeHtml(group.title)}`,
      `<b>Chat ID:</b> <code>${escapeHtml(group.telegramChatId)}</code>`,
      `<b>Protection:</b> ${cfg.enabled ? '🟢 Enabled' : '🔴 Disabled'}`,
      `<b>Configured Action:</b> <code>${cfg.action.toUpperCase()}</code>`,
      `<b>Mute Duration:</b> <code>${formatMuteDurationLabel(cfg.muteMinutes)}</code>`,
      `<b>Delete Message on Violation:</b> ${cfg.deleteMessage ? 'ON' : 'OFF'}`,
      `<b>Join Request Bio Check:</b> ${cfg.checkJoinRequests ? 'ON' : 'OFF'}`,
      `<b>Protect Group Admins:</b> ${cfg.protectAdmins ? 'ON' : 'OFF'}`,
      '',
      '<b>Real Execution Counters:</b>',
      `• Bios Checked: <b>${cfg.checkedCount}</b>`,
      `• Hidden by Telegram Privacy: <b>${cfg.bioHiddenByPrivacyCount}</b>`,
      `• Bio Links Detected: <b>${cfg.detectedViolationCount}</b>`,
      `• Enforcement Actions Executed: <b>${cfg.actionsTakenCount}</b>`,
      `• Last Checked: <code>${cfg.lastCheckedAt || 'Never'}</code>`,
      `• Last Action: <code>${cfg.lastActionAt || 'None yet'}</code>`,
      '',
      `<b>Bot Admin Capabilities:</b> Delete ${group.canDeleteMessages ? '✅' : '❌'} · Restrict/Ban ${group.canRestrictMembers ? '✅' : '❌'}`,
    ],
    footer: KAWAII_FOOTER,
  });
}

/**
 * Executed by `message-retention.ts` when a non-exempt member triggers `cleanBio` OR called directly.
 * Enforces configured Alexa Bio Protection action (`warn` | `mute` | `ban`) safely.
 */
export async function executeAlexaBioViolation(params: {
  group: typeof groups.$inferSelect;
  chatId: string;
  messageId?: number;
  userId: number;
  username?: string;
  firstName?: string;
  source: 'message' | 'join_request';
  bioText: string;
}): Promise<{ acted: boolean; actionTaken: string; detail: string }> {
  const cfg = await getAlexaBioConfig(params.group.id, params.chatId);
  const nowIso = new Date().toISOString();

  if (params.messageId && cfg.deleteMessage && params.group.canDeleteMessages) {
    await deleteTelegramMessage({ chatId: params.chatId, messageId: params.messageId }).catch(() => {});
  }

  let actionTaken = 'delete_only';
  let detail = 'Detected prohibited link in Telegram bio.';

  if (cfg.action === 'ban') {
    if (!params.group.canRestrictMembers) {
      detail = 'Bio link detected, but bot lacks Ban/Restrict Users admin permission.';
      actionTaken = 'permission_missing_ban';
    } else {
      const res = await banTelegramChatMember({ chatId: params.chatId, userId: params.userId });
      if (res.ok) {
        actionTaken = 'ban';
        detail = `Banned user (bio link detected via ${params.source}).`;
      } else {
        actionTaken = 'ban_failed';
        detail = res.error || 'Telegram rejected ban request.';
      }
    }
  } else if (cfg.action === 'mute') {
    if (!params.group.canRestrictMembers) {
      detail = 'Bio link detected, but bot lacks Restrict Users admin permission to mute.';
      actionTaken = 'permission_missing_mute';
    } else {
      const untilUnix = Math.floor(Date.now() / 1000) + cfg.muteMinutes * 60;
      const res = await restrictTelegramChatMember({
        chatId: params.chatId,
        userId: params.userId,
        permissions: { can_send_messages: false },
        untilDateUnix: untilUnix,
      });
      if (res.ok) {
        actionTaken = `mute_${formatMuteDurationLabel(cfg.muteMinutes)}`;
        detail = `Muted for ${formatMuteDurationLabel(cfg.muteMinutes)} (bio link detected via ${params.source}).`;
      } else {
        actionTaken = 'mute_failed';
        detail = res.error || 'Telegram rejected mute request.';
      }
    }
  } else {
    // WARN action (DB-backed warning)
    await db
      .insert(groupWarnings)
      .values({
        groupId: params.group.id,
        telegramChatId: params.chatId,
        targetTelegramUserId: String(params.userId),
        targetName: params.firstName || params.username || 'Member',
        issuedByTelegramUserId: 'alexa_bio_shield',
        issuedByName: 'Bio Link Protection',
        reason: `Prohibited link in Telegram bio (${params.source})`,
        isActive: true,
        createdAt: new Date(),
      })
      .catch(() => {});

    const [warnCountRow] = await db
      .select({ cnt: sql<number>`count(*)::int` })
      .from(groupWarnings)
      .where(
        and(
          eq(groupWarnings.groupId, params.group.id),
          eq(groupWarnings.targetTelegramUserId, String(params.userId)),
          eq(groupWarnings.isActive, true)
        )
      );
    const totalWarns = warnCountRow?.cnt ?? 1;
    actionTaken = 'warn';
    detail = `Warning #${totalWarns}/3 issued for bio link.`;
    if (totalWarns >= 3 && params.group.canRestrictMembers) {
      const mRes = await restrictTelegramChatMember({
        chatId: params.chatId,
        userId: params.userId,
        permissions: { can_send_messages: false },
        untilDateUnix: Math.floor(Date.now() / 1000) + cfg.muteMinutes * 60,
      });
      if (mRes.ok) {
        actionTaken = `warn_auto_mute_${formatMuteDurationLabel(cfg.muteMinutes)}`;
        detail = `Warning #${totalWarns}/3 reached — auto-muted for ${formatMuteDurationLabel(cfg.muteMinutes)}.`;
      }
    }
  }

  await incrementBioCounters(cfg, {
    detectedViolationCount: 1,
    actionsTakenCount: actionTaken.includes('failed') || actionTaken.includes('missing') ? 0 : 1,
    lastActionAt: nowIso,
    lastCheckedAt: nowIso,
  });

  await logModerationAction({
    groupId: params.group.id,
    telegramChatId: params.chatId,
    action: `alexa_bio_${actionTaken}`,
    targetTelegramId: params.userId,
    targetName: params.firstName || params.username || 'Member',
    reason: detail,
    telegramMessageId: params.messageId,
  });

  const actorLabel = escapeHtml(params.firstName || (params.username ? `@${params.username}` : `User ${params.userId}`));
  await sendTelegramMessage({
    chatId: params.chatId,
    parseMode: 'HTML',
    text:
      `🛡️ <b>Bio Link Protection</b>\n` +
      `• Member: <b>${actorLabel}</b> (<code>${params.userId}</code>)\n` +
      `• Violation: Prohibited link detected in Telegram bio\n` +
      `• Action: <b>${escapeHtml(detail)}</b>\n` +
      `<i>Remove links from your Telegram bio to participate without restrictions.</i>`,
  }).catch(() => {});

  return {
    acted: !actionTaken.includes('failed') && !actionTaken.includes('missing'),
    actionTaken,
    detail,
  };
}

/**
 * Records a clean bio inspection stat (checked vs hidden by Telegram privacy).
 */
export async function recordBioInspectionTelemetry(params: {
  groupId: number;
  chatId: string;
  bioAvailable: boolean;
}): Promise<void> {
  const cfg = await getAlexaBioConfig(params.groupId, params.chatId);
  if (!cfg.enabled) return;
  await incrementBioCounters(cfg, {
    checkedCount: 1,
    bioHiddenByPrivacyCount: params.bioAvailable ? 0 : 1,
    lastCheckedAt: new Date().toISOString(),
  });
}

/**
 * Inspects `chat_join_request.bio` and optional `getTelegramUserBio` when enabled.
 */
export async function handleJoinRequestBioProtection(params: {
  group: typeof groups.$inferSelect;
  chatId: string;
  user: { id: number; first_name?: string; username?: string };
  joinRequestBio?: string;
}): Promise<{ blocked: boolean; reason?: string }> {
  const cfg = await getAlexaBioConfig(params.group.id, params.chatId);
  if (!cfg.enabled || !cfg.checkJoinRequests) {
    return { blocked: false };
  }

  let bioText = (params.joinRequestBio || '').trim();
  let bioAvailable = bioText.length > 0;
  if (!bioAvailable) {
    const bioRes = await getTelegramUserBio(params.user.id);
    if (bioRes.ok && bioRes.bio) {
      bioText = bioRes.bio;
      bioAvailable = true;
    }
  }

  await incrementBioCounters(cfg, {
    checkedCount: 1,
    bioHiddenByPrivacyCount: bioAvailable ? 0 : 1,
    lastCheckedAt: new Date().toISOString(),
  });

  if (!bioAvailable || !containsBlockedLink(bioText)) {
    return { blocked: false };
  }

  const [adminCheck, free, trusted, owner] = await Promise.all([
    isTelegramChatAdministrator(params.chatId, params.user.id),
    isMemberAllFree(params.group.id, params.user.id),
    isUserApprovedInGroup(params.chatId, params.user.id),
    isBotOwner(params.user.id, params.user.username),
  ]);
  if (owner || free || trusted || (cfg.protectAdmins && adminCheck.isAdmin)) {
    return { blocked: false, reason: 'exempt' };
  }

  await declineChatJoinRequest({ chatId: params.chatId, userId: params.user.id }).catch(() => {});
  await executeAlexaBioViolation({
    group: params.group,
    chatId: params.chatId,
    userId: params.user.id,
    username: params.user.username,
    firstName: params.user.first_name,
    source: 'join_request',
    bioText,
  });

  return { blocked: true, reason: 'join_request_bio_link_blocked' };
}

// ============================================================
// ANTI-FRAUD REFERRAL ATTRIBUTION (/start ref_<uid>)
// ============================================================

const REFERRAL_AUDIT_LOG_KEY = 'alexa_referral_audit_log';

async function appendReferralAudit(entry: ReferralAuditEntry): Promise<void> {
  const list = await readSystemJson<ReferralAuditEntry[]>(REFERRAL_AUDIT_LOG_KEY, []);
  const next = [entry, ...list].slice(0, 150);
  await writeSystemJson(REFERRAL_AUDIT_LOG_KEY, next).catch(() => {});
}

export async function processVerifiedReferralOnStart(params: {
  referrerId: string;
  user: {
    id: number;
    first_name?: string;
    last_name?: string;
    username?: string;
  };
}): Promise<{
  status: ReferralAuditEntry['status'];
  messageNote?: string;
}> {
  const myId = String(params.user.id);
  const referrerId = String(params.referrerId).trim();

  if (!referrerId || !/^\d+$/.test(referrerId)) {
    return { status: 'blocked_disabled' };
  }

  if (referrerId === myId) {
    await appendReferralAudit({
      id: `ref_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      referrerId,
      referredUserId: myId,
      referredUsername: params.user.username || null,
      status: 'blocked_self',
      reason: 'Self-referral attempt blocked',
      createdAt: new Date().toISOString(),
    });
    return {
      status: 'blocked_self',
      messageNote: '⚠️ Self-referrals are not eligible for referral rewards.',
    };
  }

  const growthCfg = await getViralGrowthAdminConfig();
  if (!growthCfg.referralEnabled) {
    return { status: 'blocked_disabled' };
  }

  // CRITICAL: Check BEFORE ensureTgUserProfile creates a profile row whether user ALREADY existed!
  const [existingProf, existingTgUser, existingMember] = await Promise.all([
    db
      .select({
        id: tgUserProfiles.id,
        referredByTelegramId: tgUserProfiles.referredByTelegramId,
      })
      .from(tgUserProfiles)
      .where(eq(tgUserProfiles.telegramUserId, myId))
      .limit(1),
    db
      .select({ id: telegramUsers.id })
      .from(telegramUsers)
      .where(eq(telegramUsers.telegramUserId, myId))
      .limit(1),
    db
      .select({ id: groupMembers.id })
      .from(groupMembers)
      .where(eq(groupMembers.telegramUserId, myId))
      .limit(1),
  ]);

  if (existingProf[0]?.referredByTelegramId) {
    await appendReferralAudit({
      id: `ref_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      referrerId,
      referredUserId: myId,
      referredUsername: params.user.username || null,
      status: 'blocked_duplicate',
      reason: `Duplicate referral click (already attributed to ${existingProf[0].referredByTelegramId})`,
      createdAt: new Date().toISOString(),
    });
    return { status: 'blocked_duplicate' };
  }

  if (existingProf.length > 0 || existingTgUser.length > 0 || existingMember.length > 0) {
    await appendReferralAudit({
      id: `ref_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      referrerId,
      referredUserId: myId,
      referredUsername: params.user.username || null,
      status: 'blocked_existing_user',
      reason: 'User had prior bot/group activity — only brand-new users qualify for referral credit',
      createdAt: new Date().toISOString(),
    });
    return { status: 'blocked_existing_user' };
  }

  // Ensure referrer profile exists only if referrer already exists or create safely
  const [referrerExists] = await db
    .select({ telegramUserId: tgUserProfiles.telegramUserId })
    .from(tgUserProfiles)
    .where(eq(tgUserProfiles.telegramUserId, referrerId))
    .limit(1);

  if (!referrerExists) {
    await ensureTgUserProfile({ id: Number(referrerId), first_name: 'Referrer' });
  }

  await ensureTgUserProfile(params.user);
  await db
    .update(tgUserProfiles)
    .set({ referredByTelegramId: referrerId, updatedAt: new Date() })
    .where(eq(tgUserProfiles.telegramUserId, myId));

  await db
    .update(tgUserProfiles)
    .set({
      referralCount: sql`${tgUserProfiles.referralCount} + 1`,
      updatedAt: new Date(),
    })
    .where(eq(tgUserProfiles.telegramUserId, referrerId));

  await awardUserCoinsAndXp({
    user: params.user,
    coinsDelta: growthCfg.referralUserRewardCoins,
    xpDelta: growthCfg.referralUserRewardXp,
    txKey: `ref_welcome_${myId}`,
    txType: 'referral',
    description: `Verified new-user referral bonus (invited by ${referrerId})`,
  });

  await awardUserCoinsAndXp({
    user: { id: Number(referrerId), first_name: 'Referrer' },
    coinsDelta: growthCfg.referralUserRewardCoins,
    xpDelta: growthCfg.referralUserRewardXp,
    txKey: `ref_reward_${referrerId}_${myId}`,
    txType: 'referral',
    description: `Verified referral reward for inviting brand-new user ${myId}`,
  });

  await appendReferralAudit({
    id: `ref_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
    referrerId,
    referredUserId: myId,
    referredUsername: params.user.username || null,
    status: 'credited',
    reason: `Brand-new user credited (+${growthCfg.referralUserRewardCoins} coins, +${growthCfg.referralUserRewardXp} XP)`,
    createdAt: new Date().toISOString(),
  });

  await writeAuditLog({
    action: 'verified_referral_credited',
    targetType: 'telegram_user',
    targetId: myId,
    status: 'success',
    details: { referrerId, referredUserId: myId },
  }).catch(() => {});

  return {
    status: 'credited',
    messageNote: `🎁 Verified referral bonus unlocked! (+${growthCfg.referralUserRewardCoins} Coins & +${growthCfg.referralUserRewardXp} XP)`,
  };
}

// ============================================================
// GROUP PROMOTION REQUESTS (/done, /promotionstatus, /promotionrules)
// ============================================================

const PROMO_REQUESTS_KEY = 'alexa_group_promotion_requests';

async function loadPromotionRequests(): Promise<GroupPromotionRequestRecord[]> {
  return await readSystemJson<GroupPromotionRequestRecord[]>(PROMO_REQUESTS_KEY, []);
}

async function savePromotionRequests(rows: GroupPromotionRequestRecord[]): Promise<void> {
  await writeSystemJson(PROMO_REQUESTS_KEY, rows.slice(0, 150));
}

export async function handleAlexaGroupPromotionDoneCommand(params: {
  command: string;
  rawArgsText: string;
  args: string[];
  message: TelegramMessage;
  ensureGroupRegistered: (chatId: string) => Promise<typeof groups.$inferSelect | null>;
}): Promise<{ handled: boolean; failed?: boolean; reason: string; command: string }> {
  const chat = params.message.chat;
  const from = params.message.from;
  const isGroup = chat.type === 'group' || chat.type === 'supergroup';
  const replyToId = isGroup ? params.message.message_id : undefined;

  if (!from) {
    return { handled: false, command: params.command, reason: 'missing_sender' };
  }

  let targetIdent = isGroup ? String(chat.id) : (params.args[0] || '').trim();
  const noteText = (
    isGroup ? params.rawArgsText : params.args.slice(1).join(' ')
  ).trim().slice(0, 260);

  if (!targetIdent) {
    await sendTelegramMessage({
      chatId: chat.id,
      replyToMessageId: replyToId,
      parseMode: 'HTML',
      text: formatBotCard({
        theme: 'broadcast',
        title: '📢 Group Promotion Request (/done)',
        statusBadge: 'USAGE',
        lines: [
          'Submit a verified group for manual admin review in Promotion Center:',
          '• <b>Inside your group:</b> Run <code>/done [optional note]</code>',
          '• <b>In Private DM:</b> Run <code>/done &lt;@group_or_chat_id&gt; [optional note]</code>',
          '',
          'Check <code>/promotionrules</code> before submitting and track status via <code>/promotionstatus</code>.',
        ],
      }),
    });
    return { handled: true, command: params.command, reason: 'promo_done_usage' };
  }

  if (targetIdent === String(chat.id) && isGroup) {
    await params.ensureGroupRegistered(String(chat.id)).catch(() => null);
  }

  const verified = await verifyAndFetchTelegramGroup(targetIdent);
  if (!verified.ok) {
    await sendTelegramMessage({
      chatId: chat.id,
      replyToMessageId: replyToId,
      parseMode: 'HTML',
      text: formatBotCard({
        theme: 'error',
        title: 'Group Verification Failed',
        statusBadge: 'REJECTED',
        lines: [
          `<b>Target:</b> <code>${escapeHtml(targetIdent)}</code>`,
          `<b>Reason:</b> ${escapeHtml(verified.error)}`,
          '',
          'Make sure the bot has been added to that group with Administrator permissions, then try <code>/done</code> again.',
        ],
      }),
    });
    return { handled: true, command: params.command, reason: 'promo_done_group_unverified' };
  }

  const targetChatIdStr = String(verified.group.telegramChatId);
  const [groupRow] = await db
    .select()
    .from(groups)
    .where(eq(groups.telegramChatId, targetChatIdStr))
    .limit(1);

  if (!groupRow) {
    await sendTelegramMessage({
      chatId: chat.id,
      replyToMessageId: replyToId,
      parseMode: 'HTML',
      text: '⚠️ Group is not yet registered in the bot database. Send a message or run <code>/start</code> inside that group first.',
    });
    return { handled: true, command: params.command, reason: 'promo_done_group_not_registered' };
  }

  const isCallerAllowed = await verifyCallerIsGroupAdminOrOwner({
    chatId: targetChatIdStr,
    userId: from.id,
    username: from.username,
    senderChatId: params.message.sender_chat?.id,
  });

  if (!isCallerAllowed) {
    await sendTelegramMessage({
      chatId: chat.id,
      replyToMessageId: replyToId,
      parseMode: 'HTML',
      text: '🚫 Only an Administrator or Owner of that group (or Platform Admin) can submit a promotion request.',
    });
    return { handled: true, command: params.command, reason: 'promo_done_unauthorized' };
  }

  const botIsAdmin =
    verified.group.botStatus === 'administrator' || verified.group.botStatus === 'creator';
  if (!botIsAdmin) {
    await sendTelegramMessage({
      chatId: chat.id,
      replyToMessageId: replyToId,
      parseMode: 'HTML',
      text: formatBotCard({
        theme: 'moderation',
        title: 'Bot Admin Permission Required',
        statusBadge: 'INELIGIBLE',
        lines: [
          `<b>Group:</b> ${escapeHtml(verified.group.title)}`,
          `<b>Bot Status:</b> ${escapeHtml(verified.group.botStatus)}`,
          '',
          'Promote the bot as Administrator in your group (with message/moderation rights) before submitting <code>/done</code>.',
        ],
      }),
    });
    return { handled: true, command: params.command, reason: 'promo_done_bot_not_admin' };
  }

  const allReqs = await loadPromotionRequests();
  const duplicatePending = allReqs.find(
    (r) => r.telegramChatId === targetChatIdStr && r.status === 'pending'
  );
  if (duplicatePending) {
    await sendTelegramMessage({
      chatId: chat.id,
      replyToMessageId: replyToId,
      parseMode: 'HTML',
      text: `⏳ A promotion request (<code>${escapeHtml(duplicatePending.id)}</code>) for <b>${escapeHtml(verified.group.title)}</b> is already pending admin review.\nUse <code>/promotionstatus</code> to view updates.`,
    });
    return { handled: true, command: params.command, reason: 'promo_done_already_pending' };
  }

  const reqId = `pr_${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`;
  const nowIso = new Date().toISOString();
  const record: GroupPromotionRequestRecord = {
    id: reqId,
    groupId: groupRow.id,
    telegramChatId: targetChatIdStr,
    groupTitle: verified.group.title,
    groupUsername: verified.group.username || null,
    memberCount: verified.group.memberCount,
    requesterTelegramId: String(from.id),
    requesterName: from.first_name || from.username || 'Member',
    requesterUsername: from.username || null,
    note: noteText || 'Group setup complete — requesting promotion review.',
    botIsAdmin,
    botCanDelete: verified.group.canDeleteMessages,
    botCanRestrict: verified.group.canRestrictMembers,
    botCanPin: verified.group.canPinMessages,
    status: 'pending',
    reviewedByTelegramId: null,
    reviewedByName: null,
    reviewNote: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  allReqs.unshift(record);
  await savePromotionRequests(allReqs);

  // Notify Platform Owner / Authorized Admins with real Approve / Reject buttons
  const adminIds = await getAllAuthorizedTelegramAdminIds().catch(() => []);
  const adminCard = formatBotCard({
    theme: 'broadcast',
    title: '📥 New Group Promotion Request',
    statusBadge: 'PENDING REVIEW',
    lines: [
      `<b>Request ID:</b> <code>${escapeHtml(reqId)}</code>`,
      `<b>Group:</b> ${escapeHtml(record.groupTitle)} (<code>${escapeHtml(record.telegramChatId)}</code>)`,
      `<b>Members (Live API):</b> <b>${record.memberCount.toLocaleString()}</b>`,
      `<b>Bot Admin Rights:</b> Del ${record.botCanDelete ? '✅' : '❌'} · Restrict ${record.botCanRestrict ? '✅' : '❌'} · Pin ${record.botCanPin ? '✅' : '❌'}`,
      `<b>Submitted By:</b> ${escapeHtml(record.requesterName)}${record.requesterUsername ? ` (@${escapeHtml(record.requesterUsername)})` : ''} (<code>${record.requesterTelegramId}</code>)`,
      `<b>Note:</b> ${escapeHtml(record.note)}`,
    ],
  });
  const reviewMarkup = {
    inline_keyboard: [
      [
        { text: '✅ Approve Request', callback_data: `alexa:promo:approve:${reqId}` },
        { text: '❌ Reject Request', callback_data: `alexa:promo:reject:${reqId}` },
      ],
    ],
  };
  for (const adminId of adminIds.slice(0, 5)) {
    if (String(adminId) === String(chat.id)) continue;
    await sendTelegramMessage({
      chatId: adminId,
      parseMode: 'HTML',
      text: adminCard,
      replyMarkup: reviewMarkup,
    }).catch(() => {});
  }

  await sendTelegramMessage({
    chatId: chat.id,
    replyToMessageId: replyToId,
    parseMode: 'HTML',
    text: formatBotCard({
      theme: 'broadcast',
      title: '✅ Promotion Request Submitted',
      statusBadge: 'PENDING',
      lines: [
        `<b>Request ID:</b> <code>${escapeHtml(reqId)}</code>`,
        `<b>Group:</b> ${escapeHtml(record.groupTitle)}`,
        `<b>Members Verified:</b> <b>${record.memberCount.toLocaleString()}</b>`,
        `<b>Bot Admin Verified:</b> ✅ Active`,
        '',
        'Your request has been saved to PostgreSQL and forwarded to Bot Admins for review.',
        'Track status anytime with <code>/promotionstatus</code>.',
      ],
    }),
  });

  await writeAuditLog({
    action: 'alexa_group_promo_submitted',
    targetType: 'group',
    targetId: targetChatIdStr,
    status: 'success',
    details: { reqId, requesterTelegramId: String(from.id) },
  }).catch(() => {});

  return { handled: true, command: params.command, reason: 'promo_done_submitted' };
}

// ============================================================
// MAIN COMMAND ROUTER
// ============================================================

export async function handleAlexaExpansionCommand(params: {
  updateId: number;
  command: string;
  rawArgsText: string;
  args: string[];
  message: TelegramMessage;
  ensureGroupRegistered: (chatId: string) => Promise<typeof groups.$inferSelect | null>;
}): Promise<{ handled: boolean; failed?: boolean; reason: string; command: string }> {
  const cmd = params.command.toLowerCase();
  const chat = params.message.chat;
  const from = params.message.from;
  const isGroup = chat.type === 'group' || chat.type === 'supergroup';
  const replyToId = isGroup ? params.message.message_id : undefined;

  if (!from) {
    return { handled: false, command: cmd, reason: 'missing_sender' };
  }

  // ------------------------------------------------------------
  // 1. BIO LINK PROTECTION (/bioprotection, /biostatus, /biosettings)
  // ------------------------------------------------------------
  if (cmd === 'bioprotection' || cmd === 'biostatus' || cmd === 'biosettings') {
    let targetGroup: typeof groups.$inferSelect | null = null;
    const explicitTarget =
      !isGroup && params.args[0] && !/^(on|off|warn|mute|ban|reset|status)$/i.test(params.args[0])
        ? params.args[0]
        : null;

    if (isGroup) {
      targetGroup = await params.ensureGroupRegistered(String(chat.id)).catch(() => null);
    } else if (explicitTarget) {
      const cleaned = explicitTarget.trim();
      const [found] = await db
        .select()
        .from(groups)
        .where(
          /^-?\d+$/.test(cleaned)
            ? eq(groups.telegramChatId, cleaned)
            : sql`lower(${groups.username}) = ${cleaned.replace(/^@/, '').toLowerCase()}`
        )
        .limit(1);
      targetGroup = found || null;
    }

    if (!targetGroup) {
      await sendTelegramMessage({
        chatId: chat.id,
        replyToMessageId: replyToId,
        parseMode: 'HTML',
        text: formatBotCard({
          theme: 'security',
          title: '🛡️ Bio Link Protection',
          statusBadge: 'GROUP REQUIRED',
          lines: [
            `Run <code>/${cmd}</code> directly inside your Telegram group, or specify a group in DM:`,
            `• <code>/${cmd} @groupusername</code>`,
            `• <code>/${cmd} -1001234567890</code>`,
          ],
        }),
      });
      return { handled: true, command: cmd, reason: 'bio_group_required' };
    }

    const isAdmin = await verifyCallerIsGroupAdminOrOwner({
      chatId: targetGroup.telegramChatId,
      userId: from.id,
      username: from.username,
      senderChatId: params.message.sender_chat?.id,
    });

    if (!isAdmin) {
      await sendTelegramMessage({
        chatId: chat.id,
        replyToMessageId: replyToId,
        parseMode: 'HTML',
        text: '🚫 <b>Access Denied</b>\nBio Link Protection settings require <b>Group Administrator</b> permission.',
      });
      return { handled: true, command: cmd, reason: 'bio_permission_denied' };
    }

    const committed = await getAlexaBioConfig(targetGroup.id, targetGroup.telegramChatId);

    // Quick CLI subcommands: /bioprotection on|off|warn|mute|ban
    const quickArg = (params.args[0] || '').toLowerCase();
    if (cmd === 'bioprotection' && (quickArg === 'on' || quickArg === 'off')) {
      const updated = await saveAlexaBioConfig({
        ...committed,
        enabled: quickArg === 'on',
        updatedByTelegramId: String(from.id),
      });
      await saveBioDraft(targetGroup.id, from.id, {
        enabled: updated.enabled,
        action: updated.action,
        muteMinutes: updated.muteMinutes,
        deleteMessage: updated.deleteMessage,
        checkJoinRequests: updated.checkJoinRequests,
        dirty: false,
        updatedAt: updated.updatedAt,
      });
      const panel = buildBioProtectionPanelPayload({
        group: targetGroup,
        committed: updated,
        draft: await getBioDraft(targetGroup.id, from.id, updated),
        savedNotice: `Bio Link Protection turned ${updated.enabled ? 'ON' : 'OFF'} and saved to database.`,
      });
      await sendTelegramMessage({
        chatId: chat.id,
        replyToMessageId: replyToId,
        parseMode: 'HTML',
        text: panel.text,
        replyMarkup: panel.replyMarkup,
      });
      return { handled: true, command: cmd, reason: `bio_quick_${quickArg}` };
    }

    if (cmd === 'biostatus') {
      await sendTelegramMessage({
        chatId: chat.id,
        replyToMessageId: replyToId,
        parseMode: 'HTML',
        text: buildBioStatusText(targetGroup, committed),
        replyMarkup: {
          inline_keyboard: [
            [{ text: '⚙️ Open Bio Settings Panel', callback_data: `alexa:bio:back:${targetGroup.id}` }],
          ],
        },
      });
      return { handled: true, command: cmd, reason: 'bio_status_viewed' };
    }

    const draft = await getBioDraft(targetGroup.id, from.id, committed);
    const panel = buildBioProtectionPanelPayload({
      group: targetGroup,
      committed,
      draft,
    });
    await sendTelegramMessage({
      chatId: chat.id,
      replyToMessageId: replyToId,
      parseMode: 'HTML',
      text: panel.text,
      replyMarkup: panel.replyMarkup,
    });
    return { handled: true, command: cmd, reason: 'bio_panel_opened' };
  }

  // ------------------------------------------------------------
  // 2. REFERRAL ANTI-FRAUD INSPECTOR & HELP (/referral review, /referralhelp)
  // ------------------------------------------------------------
  if (cmd === 'referralhelp') {
    const growthCfg = await getViralGrowthAdminConfig();
    const botInfo = await getVerifiedBotInfo().catch(() => null);
    const botUser = botInfo?.username || 'cchatfightbot';
    const myLink = `https://t.me/${botUser}?start=ref_${from.id}`;

    await sendTelegramMessage({
      chatId: chat.id,
      replyToMessageId: replyToId,
      parseMode: 'HTML',
      text: formatBotCard({
        theme: 'broadcast',
        title: '🤝 Verified Referral Rules & Guide',
        statusBadge: growthCfg.referralEnabled ? 'ACTIVE' : 'PAUSED',
        lines: [
          `<b>Your Link:</b> <code>${escapeHtml(myLink)}</code>`,
          `<b>Verified Reward:</b> <code>+${growthCfg.referralUserRewardCoins}</code> Coins &amp; <code>+${growthCfg.referralUserRewardXp}</code> XP each`,
          '',
          '<b>How Verification Works (Zero Fake Invites):</b>',
          '1️⃣ Only <b>brand-new Telegram users</b> who have never started the bot or interacted in tracked groups qualify.',
          '2️⃣ Self-referrals (clicking your own link) are automatically blocked.',
          '3️⃣ Repeat clicks or previously registered users are blocked &amp; flagged.',
          '4️⃣ Group Promotion Approval does <b>not</b> require fake referral quotas — submit via <code>/done</code>.',
          '',
          '• <code>/referral</code> — Get your share link',
          '• <code>/myreferrals</code> — View your verified invited users',
          '• <code>/referralleaderboard</code> — View top verified ambassadors',
        ],
      }),
    });
    return { handled: true, command: cmd, reason: 'referral_help_viewed' };
  }

  if (cmd === 'referral' && (params.args[0] || '').toLowerCase() === 'review') {
    const isAdmin =
      (await isBotOwner(from.id, from.username)) ||
      (await isAuthorizedTelegramAdmin(String(from.id), from.username)).authorized;
    if (!isAdmin) {
      await sendTelegramMessage({
        chatId: chat.id,
        replyToMessageId: replyToId,
        parseMode: 'HTML',
        text: '🚫 <code>/referral review</code> is restricted to Bot Owner and Platform Administrators.',
      });
      return { handled: true, command: cmd, reason: 'referral_review_denied' };
    }

    const auditEntries = await readSystemJson<ReferralAuditEntry[]>(REFERRAL_AUDIT_LOG_KEY, []);
    const blocked = auditEntries.filter((e) => e.status !== 'credited').slice(0, 12);
    const credited = auditEntries.filter((e) => e.status === 'credited').slice(0, 8);

    const lines = [
      `<b>Total Logged Events:</b> ${auditEntries.length} (Credited: ${auditEntries.filter((e) => e.status === 'credited').length} | Blocked: ${auditEntries.filter((e) => e.status !== 'credited').length})`,
      '',
      '<b>Recent Blocked / Suspicious Attempts:</b>',
      ...(blocked.length === 0
        ? ['<i>No blocked referral attempts logged yet.</i>']
        : blocked.map(
            (b) =>
              `• <code>${escapeHtml(b.status)}</code> ref=<code>${escapeHtml(b.referrerId)}</code> user=<code>${escapeHtml(b.referredUserId)}</code> — ${escapeHtml(b.reason)}`
          )),
      '',
      '<b>Recent Verified Referrals:</b>',
      ...(credited.length === 0
        ? ['<i>No recent verified referral credits logged yet.</i>']
        : credited.map(
            (c) =>
              `• ✅ ref=<code>${escapeHtml(c.referrerId)}</code> → user=<code>${escapeHtml(c.referredUserId)}</code>`
          )),
    ];

    await sendTelegramMessage({
      chatId: chat.id,
      replyToMessageId: replyToId,
      parseMode: 'HTML',
      text: formatBotCard({
        theme: 'admin',
        title: '🕵️ Referral Anti-Fraud Audit Log',
        statusBadge: 'ADMIN REVIEW',
        lines,
      }),
    });
    return { handled: true, command: cmd, reason: 'referral_review_viewed' };
  }

  // ------------------------------------------------------------
  // 3. GROUP PROMOTION STATUS & RULES (/promotionstatus, /promotionrules)
  // ------------------------------------------------------------
  if (cmd === 'promotionrules') {
    await sendTelegramMessage({
      chatId: chat.id,
      replyToMessageId: replyToId,
      parseMode: 'HTML',
      text: formatBotCard({
        theme: 'broadcast',
        title: '📜 Group Promotion Rules & Eligibility',
        statusBadge: 'OFFICIAL RULES',
        lines: [
          '<b>1. Bot Must Be Active &amp; Admin:</b> Add the bot to your group and grant Administrator rights (Delete &amp; Restrict/Pin).',
          '<b>2. Verified Group Identity:</b> Send at least one message in the group so live telemetry registers.',
          '<b>3. Submit via /done:</b> Run <code>/done [optional note]</code> inside your group (or <code>/done @group [note]</code> in DM) when no quiz draft is active.',
          '<b>4. Honest Review:</b> Requests are reviewed by Bot Admins. Approval cannot be bypassed via spam or fake referrals.',
          '<b>5. No Unbacked Claims:</b> Submitting a promotion request does not promise automatic Telegram Stars or Telegram Premium grants.',
        ],
      }),
    });
    return { handled: true, command: cmd, reason: 'promotion_rules_viewed' };
  }

  if (cmd === 'promotionstatus') {
    const isAdmin =
      (await isBotOwner(from.id, from.username)) ||
      (await isAuthorizedTelegramAdmin(String(from.id), from.username)).authorized;
    const allReqs = await loadPromotionRequests();
    const myReqs = isAdmin && (params.args[0] || '').toLowerCase() === 'all'
      ? allReqs.slice(0, 12)
      : isAdmin && (params.args[0] || '').toLowerCase() === 'pending'
        ? allReqs.filter((r) => r.status === 'pending').slice(0, 12)
        : allReqs.filter(
            (r) =>
              r.requesterTelegramId === String(from.id) ||
              (isGroup && r.telegramChatId === String(chat.id))
          ).slice(0, 10);

    const lines =
      myReqs.length === 0
        ? [
            '<i>No group promotion requests found for your account or this chat.</i>',
            '• Submit a request inside an admin-verified group using <code>/done</code>.',
            '• View eligibility guidelines with <code>/promotionrules</code>.',
          ]
        : myReqs.map(
            (r) =>
              `• <code>${escapeHtml(r.id)}</code> — <b>${escapeHtml(r.groupTitle)}</b> | Status: <b>${r.status.toUpperCase()}</b>` +
              (r.reviewNote ? ` (${escapeHtml(r.reviewNote)})` : '')
          );

    await sendTelegramMessage({
      chatId: chat.id,
      replyToMessageId: replyToId,
      parseMode: 'HTML',
      text: formatBotCard({
        theme: 'broadcast',
        title: '📢 Group Promotion Request Status',
        statusBadge: `${myReqs.length} FOUND`,
        lines,
      }),
    });
    return { handled: true, command: cmd, reason: 'promotion_status_viewed' };
  }

  return { handled: false, command: cmd, reason: 'not_alexa_command' };
}

// ============================================================
// CALLBACK ROUTER (alexa:*)
// ============================================================

export async function handleAlexaCallbackQuery(
  callback: TelegramCallbackQuery
): Promise<{ handled: boolean; reason: string }> {
  const data = callback.data || '';
  if (!data.startsWith('alexa:')) {
    return { handled: false, reason: 'not_alexa_callback' };
  }

  const parts = data.split(':');
  const scope = parts[1];
  const action = parts[2];
  const chatId = callback.message?.chat.id;
  const messageId = callback.message?.message_id;

  // 1. BIO PROTECTION CALLBACKS (alexa:bio:...)
  if (scope === 'bio') {
    if (action === 'close') {
      if (chatId && messageId) {
        await deleteTelegramMessage({ chatId, messageId }).catch(() => {});
      }
      await answerTelegramCallbackQuery(callback.id, 'Panel closed.');
      return { handled: true, reason: 'alexa_bio_closed' };
    }

    const groupId = Number(parts[3]);
    if (!Number.isInteger(groupId) || !chatId || !messageId) {
      await answerTelegramCallbackQuery(callback.id, 'Invalid group protection panel.', true);
      return { handled: true, reason: 'alexa_bio_invalid' };
    }

    const [group] = await db.select().from(groups).where(eq(groups.id, groupId)).limit(1);
    if (!group) {
      await answerTelegramCallbackQuery(callback.id, 'Group not found.', true);
      return { handled: true, reason: 'alexa_bio_group_not_found' };
    }

    const isAdmin = await verifyCallerIsGroupAdminOrOwner({
      chatId: group.telegramChatId,
      userId: callback.from.id,
      username: callback.from.username,
    });
    if (!isAdmin) {
      await answerTelegramCallbackQuery(
        callback.id,
        'Group Administrator permission required.',
        true
      );
      return { handled: true, reason: 'alexa_bio_unauthorized' };
    }

    const committed = await getAlexaBioConfig(group.id, group.telegramChatId);
    const draft = await getBioDraft(group.id, callback.from.id, committed);

    if (action === 'status') {
      await editTelegramMessageText({
        chatId,
        messageId,
        parseMode: 'HTML',
        text: buildBioStatusText(group, committed),
        replyMarkup: {
          inline_keyboard: [
            [
              { text: '◀️ Back', callback_data: `alexa:bio:back:${group.id}` },
              { text: '✕ Close', callback_data: 'alexa:bio:close' },
            ],
          ],
        },
      });
      await answerTelegramCallbackQuery(callback.id, 'Protection Status loaded');
      return { handled: true, reason: 'alexa_bio_status' };
    }

    if (action === 'toggle') {
      draft.enabled = !draft.enabled;
      draft.dirty = true;
      await saveBioDraft(group.id, callback.from.id, draft);
      const panel = buildBioProtectionPanelPayload({ group, committed, draft });
      await editTelegramMessageText({
        chatId,
        messageId,
        parseMode: 'HTML',
        text: panel.text,
        replyMarkup: panel.replyMarkup,
      });
      await answerTelegramCallbackQuery(
        callback.id,
        `Draft set to ${draft.enabled ? 'ON' : 'OFF'} — tap Save Settings to apply.`
      );
      return { handled: true, reason: 'alexa_bio_toggled' };
    }

    if (action === 'delmsg') {
      draft.deleteMessage = !draft.deleteMessage;
      draft.dirty = true;
      await saveBioDraft(group.id, callback.from.id, draft);
      const panel = buildBioProtectionPanelPayload({ group, committed, draft });
      await editTelegramMessageText({
        chatId,
        messageId,
        parseMode: 'HTML',
        text: panel.text,
        replyMarkup: panel.replyMarkup,
      });
      await answerTelegramCallbackQuery(callback.id, 'Draft updated — tap Save Settings.');
      return { handled: true, reason: 'alexa_bio_delmsg' };
    }

    if (action === 'act') {
      const nextAct = parts[4];
      if (nextAct === 'warn' || nextAct === 'mute' || nextAct === 'ban') {
        draft.action = nextAct;
        draft.dirty = true;
        await saveBioDraft(group.id, callback.from.id, draft);
      }
      const panel = buildBioProtectionPanelPayload({ group, committed, draft });
      await editTelegramMessageText({
        chatId,
        messageId,
        parseMode: 'HTML',
        text: panel.text,
        replyMarkup: panel.replyMarkup,
      });
      await answerTelegramCallbackQuery(callback.id, `Action selected: ${draft.action.toUpperCase()}`);
      return { handled: true, reason: `alexa_bio_act_${draft.action}` };
    }

    if (action === 'dur') {
      const mins = Number(parts[4]);
      if (Number.isFinite(mins) && mins >= 1 && mins <= 10080) {
        draft.muteMinutes = mins;
        draft.dirty = true;
        await saveBioDraft(group.id, callback.from.id, draft);
      }
      const panel = buildBioProtectionPanelPayload({ group, committed, draft });
      await editTelegramMessageText({
        chatId,
        messageId,
        parseMode: 'HTML',
        text: panel.text,
        replyMarkup: panel.replyMarkup,
      });
      await answerTelegramCallbackQuery(
        callback.id,
        `Mute duration selected: ${formatMuteDurationLabel(draft.muteMinutes)}`
      );
      return { handled: true, reason: `alexa_bio_dur_${draft.muteMinutes}` };
    }

    if (action === 'save') {
      try {
        const saved = await saveAlexaBioConfig({
          ...committed,
          enabled: draft.enabled,
          action: draft.action,
          muteMinutes: draft.muteMinutes,
          deleteMessage: draft.deleteMessage,
          checkJoinRequests: draft.checkJoinRequests,
          updatedByTelegramId: String(callback.from.id),
        });
        const cleanDraft: BioDraftState = {
          enabled: saved.enabled,
          action: saved.action,
          muteMinutes: saved.muteMinutes,
          deleteMessage: saved.deleteMessage,
          checkJoinRequests: saved.checkJoinRequests,
          dirty: false,
          updatedAt: saved.updatedAt,
        };
        await saveBioDraft(group.id, callback.from.id, cleanDraft);
        const panel = buildBioProtectionPanelPayload({
          group,
          committed: saved,
          draft: cleanDraft,
          savedNotice: 'Settings saved to PostgreSQL successfully!',
        });
        await editTelegramMessageText({
          chatId,
          messageId,
          parseMode: 'HTML',
          text: panel.text,
          replyMarkup: panel.replyMarkup,
        });
        await answerTelegramCallbackQuery(callback.id, 'Settings saved to database ✅');
        return { handled: true, reason: 'alexa_bio_saved' };
      } catch (err) {
        await answerTelegramCallbackQuery(
          callback.id,
          `Save failed: ${err instanceof Error ? err.message : 'Database error'}`,
          true
        );
        return { handled: true, reason: 'alexa_bio_save_failed' };
      }
    }

    if (action === 'reset') {
      const resetCfg = await saveAlexaBioConfig({
        ...committed,
        enabled: false,
        action: 'warn',
        muteMinutes: 60,
        deleteMessage: true,
        checkJoinRequests: true,
        updatedByTelegramId: String(callback.from.id),
      });
      const resetDraft: BioDraftState = {
        enabled: false,
        action: 'warn',
        muteMinutes: 60,
        deleteMessage: true,
        checkJoinRequests: true,
        dirty: false,
        updatedAt: resetCfg.updatedAt,
      };
      await saveBioDraft(group.id, callback.from.id, resetDraft);
      const panel = buildBioProtectionPanelPayload({
        group,
        committed: resetCfg,
        draft: resetDraft,
        savedNotice: 'Bio Link Protection reset to default settings.',
      });
      await editTelegramMessageText({
        chatId,
        messageId,
        parseMode: 'HTML',
        text: panel.text,
        replyMarkup: panel.replyMarkup,
      });
      await answerTelegramCallbackQuery(callback.id, 'Reset to defaults ✅');
      return { handled: true, reason: 'alexa_bio_reset' };
    }

    if (action === 'back') {
      const panel = buildBioProtectionPanelPayload({ group, committed, draft });
      await editTelegramMessageText({
        chatId,
        messageId,
        parseMode: 'HTML',
        text: panel.text,
        replyMarkup: panel.replyMarkup,
      });
      await answerTelegramCallbackQuery(callback.id, 'Bio settings panel');
      return { handled: true, reason: 'alexa_bio_back' };
    }
  }

  // 2. GROUP PROMOTION REQUEST REVIEW CALLBACKS (alexa:promo:approve|reject:<reqId>)
  if (scope === 'promo' && (action === 'approve' || action === 'reject')) {
    const reqId = parts[3] || '';
    const isAdmin =
      (await isBotOwner(callback.from.id, callback.from.username)) ||
      (await isAuthorizedTelegramAdmin(String(callback.from.id), callback.from.username)).authorized;
    if (!isAdmin) {
      await answerTelegramCallbackQuery(
        callback.id,
        'Only Bot Owner / Platform Admins can review group promotion requests.',
        true
      );
      return { handled: true, reason: 'alexa_promo_unauthorized' };
    }

    const allReqs = await loadPromotionRequests();
    const idx = allReqs.findIndex((r) => r.id === reqId);
    if (idx < 0) {
      await answerTelegramCallbackQuery(callback.id, 'Promotion request not found.', true);
      return { handled: true, reason: 'alexa_promo_not_found' };
    }

    const target = allReqs[idx];
    target.status = action === 'approve' ? 'approved' : 'rejected';
    target.reviewedByTelegramId = String(callback.from.id);
    target.reviewedByName = callback.from.first_name || callback.from.username || 'Admin';
    target.reviewNote =
      action === 'approve' ? 'Verified & Approved by Admin' : 'Did not meet promotion criteria';
    target.updatedAt = new Date().toISOString();
    allReqs[idx] = target;
    await savePromotionRequests(allReqs);

    if (chatId && messageId) {
      await editTelegramMessageText({
        chatId,
        messageId,
        parseMode: 'HTML',
        text: formatBotCard({
          theme: action === 'approve' ? 'broadcast' : 'error',
          title: `Group Promotion Request — ${target.status.toUpperCase()}`,
          statusBadge: target.status.toUpperCase(),
          lines: [
            `<b>Request ID:</b> <code>${escapeHtml(target.id)}</code>`,
            `<b>Group:</b> ${escapeHtml(target.groupTitle)} (<code>${escapeHtml(target.telegramChatId)}</code>)`,
            `<b>Reviewed By:</b> ${escapeHtml(target.reviewedByName || 'Admin')}`,
            `<b>Updated At:</b> <code>${target.updatedAt}</code>`,
          ],
        }),
      }).catch(() => {});
    }

    await sendTelegramMessage({
      chatId: target.requesterTelegramId,
      parseMode: 'HTML',
      text:
        action === 'approve'
          ? `✅ <b>Group Promotion Request Approved!</b>\n• Group: <b>${escapeHtml(target.groupTitle)}</b>\n• Request ID: <code>${escapeHtml(target.id)}</code>\n• Reviewed by: ${escapeHtml(target.reviewedByName || 'Admin')}`
          : `❌ <b>Group Promotion Request Rejected</b>\n• Group: <b>${escapeHtml(target.groupTitle)}</b>\n• Request ID: <code>${escapeHtml(target.id)}</code>\n• Check <code>/promotionrules</code> before reapplying.`,
    }).catch(() => {});

    await answerTelegramCallbackQuery(callback.id, `Request ${target.status} ✅`);
    return { handled: true, reason: `alexa_promo_${target.status}` };
  }

  await answerTelegramCallbackQuery(callback.id);
  return { handled: false, reason: 'unknown_alexa_callback' };
}
