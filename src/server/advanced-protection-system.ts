/**
 * KRISH GROUP RANKING PRO — Advanced Protection System
 * Persistent per-group protection rules, repeated-spam detection, domain allow/block enforcement,
 * granular media protection, admin/bot Telegram rights diagnostics, trusted member exemptions,
 * and database-backed violation/moderation analytics in Anime/Kawaii style.
 */

import { and, desc, eq, gte, ilike, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  groupApprovals,
  groupFloodConfigs,
  groupKeywords,
  groupLogConfig,
  groupMessagePolicies,
  groupSettings,
  groupUserStats,
  groupWarnings,
  groups,
  moderationLogs,
  retainedMessages,
  systemSettings,
  tgGroupSecurityConfig,
  tgUserProfiles,
} from '../db/schema.ts';
import { getActiveBotContext } from './bot-context.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import { isAuthorizedTelegramAdmin } from './broadcast.ts';
import type { BroadcastCommandMessage } from './broadcast-commands.ts';
import { isUserApprovedInGroup } from './group-approval-system.ts';
import {
  invalidateGroupKeywordsCache,
  logModerationAction,
  markRetainedMessageDeleted,
  updateGroupMessagePolicy,
} from './message-retention.ts';
import { getOrCreateGroupSettings, updateGroupSettings } from './platform.ts';
import {
  deleteTelegramMessage,
  deleteTelegramMessagesBatch,
  getTelegramChatMember,
  getVerifiedBotInfo,
  isTelegramChatAdministrator,
  restrictTelegramChatMember,
  sendTelegramMessage,
} from './telegram.ts';

export const ADVANCED_PROTECTION_COMMANDS = new Set<string>([
  'protection',
  'spamaction',
  'spamclean',
  'floodaction',
  'blockword',
  'unblockword',
  'blocklist',
  'badwords',
  'allowlink',
  'blocklink',
  'linkstatus',
  'antimedia',
  'antiphoto',
  'antivideo',
  'antidocument',
  'antisticker',
  'mediaaction',
  'admincheck',
  'trusted',
  'untrusted',
  'trustedlist',
  'protectionstats',
  'modstats',
  'violations',
  'mywarnings',
  'topviolations',
]);

export type ProtectionEnforcementAction = 'delete' | 'warn' | 'mute';

export interface GroupProtectionConfig {
  telegramChatId: string;
  protectionEnabled: boolean;
  spamAction: ProtectionEnforcementAction;
  spamMaxRepeats: number;
  spamWindowSeconds: number;
  floodAction: ProtectionEnforcementAction;
  badwordsEnabled: boolean;
  antiMedia: boolean;
  antiPhoto: boolean;
  antiVideo: boolean;
  antiDocument: boolean;
  antiSticker: boolean;
  mediaAction: ProtectionEnforcementAction;
  automodEnabled: boolean;
  automodWarnLimit: number;
  automodMuteMinutes: number;
  allowedDomains: string[];
  blockedDomains: string[];
  updatedByTelegramId?: string;
  updatedByName?: string;
  updatedAt: string;
}

const PROTECTION_KEY_PREFIX = 'group_protection_config:';
const CONFIG_CACHE_TTL_MS = 10_000;
const protectionConfigCache = new Map<string, { config: GroupProtectionConfig; expiresAt: number }>();

// Sliding repeated-message tracker: `${groupId}:${userId}:${normalizedTextHash}` -> timestamps (ms)
const repeatedMessageWindowMap = new Map<string, number[]>();

export function clearGroupProtectionCaches(): void {
  protectionConfigCache.clear();
  repeatedMessageWindowMap.clear();
}

export function buildDefaultProtectionConfig(chatId: string): GroupProtectionConfig {
  return {
    telegramChatId: chatId,
    protectionEnabled: true,
    spamAction: 'delete',
    spamMaxRepeats: 3,
    spamWindowSeconds: 30,
    floodAction: 'mute',
    badwordsEnabled: true,
    antiMedia: false,
    antiPhoto: false,
    antiVideo: false,
    antiDocument: false,
    antiSticker: false,
    mediaAction: 'delete',
    automodEnabled: true,
    automodWarnLimit: 3,
    automodMuteMinutes: 30,
    allowedDomains: [],
    blockedDomains: [],
    updatedAt: new Date().toISOString(),
  };
}

function normalizeActionValue(
  raw: unknown,
  fallback: ProtectionEnforcementAction
): ProtectionEnforcementAction {
  const val = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (val === 'delete' || val === 'warn' || val === 'mute') return val;
  return fallback;
}

function normalizeDomainArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const norm = normalizeDomainToken(item);
    if (norm && !seen.has(norm)) {
      seen.add(norm);
      out.push(norm);
    }
  }
  return out.slice(0, 100);
}

function sanitizeProtectionConfig(chatId: string, raw: unknown): GroupProtectionConfig {
  const def = buildDefaultProtectionConfig(chatId);
  if (!raw || typeof raw !== 'object') return def;
  const src = raw as Record<string, unknown>;
  const spamMaxRepeats =
    typeof src.spamMaxRepeats === 'number' && Number.isFinite(src.spamMaxRepeats)
      ? Math.max(2, Math.min(20, Math.round(src.spamMaxRepeats)))
      : def.spamMaxRepeats;
  const spamWindowSeconds =
    typeof src.spamWindowSeconds === 'number' && Number.isFinite(src.spamWindowSeconds)
      ? Math.max(5, Math.min(300, Math.round(src.spamWindowSeconds)))
      : def.spamWindowSeconds;
  const automodWarnLimit =
    typeof src.automodWarnLimit === 'number' && Number.isFinite(src.automodWarnLimit)
      ? Math.max(1, Math.min(20, Math.round(src.automodWarnLimit)))
      : def.automodWarnLimit;
  const automodMuteMinutes =
    typeof src.automodMuteMinutes === 'number' && Number.isFinite(src.automodMuteMinutes)
      ? Math.max(1, Math.min(10080, Math.round(src.automodMuteMinutes)))
      : def.automodMuteMinutes;

  return {
    telegramChatId: chatId,
    protectionEnabled:
      typeof src.protectionEnabled === 'boolean' ? src.protectionEnabled : def.protectionEnabled,
    spamAction: normalizeActionValue(src.spamAction, def.spamAction),
    spamMaxRepeats,
    spamWindowSeconds,
    floodAction: normalizeActionValue(src.floodAction, def.floodAction),
    badwordsEnabled:
      typeof src.badwordsEnabled === 'boolean' ? src.badwordsEnabled : def.badwordsEnabled,
    antiMedia: typeof src.antiMedia === 'boolean' ? src.antiMedia : def.antiMedia,
    antiPhoto: typeof src.antiPhoto === 'boolean' ? src.antiPhoto : def.antiPhoto,
    antiVideo: typeof src.antiVideo === 'boolean' ? src.antiVideo : def.antiVideo,
    antiDocument: typeof src.antiDocument === 'boolean' ? src.antiDocument : def.antiDocument,
    antiSticker: typeof src.antiSticker === 'boolean' ? src.antiSticker : def.antiSticker,
    mediaAction: normalizeActionValue(src.mediaAction, def.mediaAction),
    automodEnabled:
      typeof src.automodEnabled === 'boolean' ? src.automodEnabled : def.automodEnabled,
    automodWarnLimit,
    automodMuteMinutes,
    allowedDomains: normalizeDomainArray(src.allowedDomains),
    blockedDomains: normalizeDomainArray(src.blockedDomains),
    updatedByTelegramId:
      typeof src.updatedByTelegramId === 'string' ? src.updatedByTelegramId : undefined,
    updatedByName: typeof src.updatedByName === 'string' ? src.updatedByName : undefined,
    updatedAt: typeof src.updatedAt === 'string' ? src.updatedAt : def.updatedAt,
  };
}

export function invalidateGroupProtectionConfigCache(chatId?: string | number): void {
  if (chatId !== undefined) {
    protectionConfigCache.delete(String(chatId));
    return;
  }
  protectionConfigCache.clear();
}

export function clearProtectionRuntimeCaches(): void {
  protectionConfigCache.clear();
  repeatedMessageWindowMap.clear();
}

export async function getGroupProtectionConfig(
  chatId: string | number
): Promise<GroupProtectionConfig> {
  const chatIdStr = String(chatId);
  const now = Date.now();
  const cached = protectionConfigCache.get(chatIdStr);
  if (cached && cached.expiresAt > now) {
    return cached.config;
  }

  const settingKey = `${PROTECTION_KEY_PREFIX}${chatIdStr}`;
  const [row] = await db
    .select()
    .from(systemSettings)
    .where(eq(systemSettings.settingKey, settingKey))
    .limit(1);

  let cfg: GroupProtectionConfig;
  if (row?.settingValue) {
    cfg = sanitizeProtectionConfig(chatIdStr, row.settingValue);
  } else {
    cfg = buildDefaultProtectionConfig(chatIdStr);
    // Hydrate any legacy whitelist domains if present
    const [sec] = await db
      .select({ whitelistDomainsJson: tgGroupSecurityConfig.whitelistDomainsJson })
      .from(tgGroupSecurityConfig)
      .where(eq(tgGroupSecurityConfig.chatId, chatIdStr))
      .limit(1);
    if (sec?.whitelistDomainsJson?.length) {
      cfg.allowedDomains = normalizeDomainArray(sec.whitelistDomainsJson);
    }
  }

  protectionConfigCache.set(chatIdStr, { config: cfg, expiresAt: now + CONFIG_CACHE_TTL_MS });
  if (protectionConfigCache.size > 500) {
    const oldest = protectionConfigCache.keys().next().value;
    if (oldest !== undefined) protectionConfigCache.delete(oldest);
  }
  return cfg;
}

export async function updateGroupProtectionConfig(
  chatId: string | number,
  patch: Partial<GroupProtectionConfig>
): Promise<GroupProtectionConfig> {
  const chatIdStr = String(chatId);
  const current = await getGroupProtectionConfig(chatIdStr);
  const next = sanitizeProtectionConfig(chatIdStr, {
    ...current,
    ...patch,
    telegramChatId: chatIdStr,
    updatedAt: new Date().toISOString(),
  });
  const settingKey = `${PROTECTION_KEY_PREFIX}${chatIdStr}`;
  await db
    .insert(systemSettings)
    .values({
      settingKey,
      settingValue: next as unknown as Record<string, unknown>,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: systemSettings.settingKey,
      set: {
        settingValue: next as unknown as Record<string, unknown>,
        updatedAt: new Date(),
      },
    });

  protectionConfigCache.set(chatIdStr, {
    config: next,
    expiresAt: Date.now() + CONFIG_CACHE_TTL_MS,
  });
  return next;
}

export function normalizeDomainToken(raw: string): string | null {
  let clean = raw.trim().toLowerCase();
  if (!clean) return null;
  clean = clean.replace(/^<|>$/g, '');
  clean = clean.replace(/^https?:\/\//i, '');
  clean = clean.split(/[/?#\s]/)[0] || '';
  clean = clean.replace(/:\d+$/, '');
  clean = clean.replace(/^www\./, '');
  clean = clean.replace(/\.+$/, '');
  if (!clean || clean.length > 180) return null;
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(clean)) {
    return null;
  }
  const tld = clean.split('.').pop() || '';
  if (!/^[a-z]{2,15}$/.test(tld)) return null;
  return clean;
}

const URL_EXTRACT_REGEX =
  /(?:https?:\/\/[^\s<>"']+|www\.[^\s<>"']+|(?:t\.me|telegram\.me|telegram\.dog)\/[^\s<>"']+|(?:^|[\s(])([a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.(?:com|net|org|io|co|in|me|gg|xyz|app|dev|tv|info|biz|ai|ly|cc|to|ru|uk|de|fr|jp|top|site|online|club|vip|store|shop)(?:\/[^\s<>"']*)?))/gi;

export function extractDomainsFromText(text: string): string[] {
  if (!text || text.trim().length < 4) return [];
  const domains: string[] = [];
  const seen = new Set<string>();
  URL_EXTRACT_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = URL_EXTRACT_REGEX.exec(text)) !== null) {
    const token = (match[1] || match[0] || '').trim();
    const dom = normalizeDomainToken(token);
    if (dom && !seen.has(dom)) {
      seen.add(dom);
      domains.push(dom);
    }
  }
  return domains;
}

function domainMatchesRule(domain: string, rule: string): boolean {
  return domain === rule || domain.endsWith(`.${rule}`);
}

export function evaluateMessageLinkPolicy(params: {
  text: string;
  antiLinkEnabled: boolean;
  allowedDomains: string[];
  blockedDomains: string[];
}): { blocked: boolean; reason: 'blocked_domain' | 'anti_link' | null; matchedDomain?: string } {
  const domains = extractDomainsFromText(params.text);
  if (domains.length === 0) {
    return { blocked: false, reason: null };
  }

  const allowed = normalizeDomainArray(params.allowedDomains);
  const blocked = normalizeDomainArray(params.blockedDomains);

  // Explicit blocked domains always apply for non-exempt members
  for (const dom of domains) {
    if (blocked.some((rule) => domainMatchesRule(dom, rule))) {
      return { blocked: true, reason: 'blocked_domain', matchedDomain: dom };
    }
  }

  if (!params.antiLinkEnabled) {
    return { blocked: false, reason: null };
  }

  for (const dom of domains) {
    const isAllowed = allowed.some((rule) => domainMatchesRule(dom, rule));
    if (!isAllowed) {
      return { blocked: true, reason: 'anti_link', matchedDomain: dom };
    }
  }

  return { blocked: false, reason: null };
}

export function recordAndCheckRepeatedSpam(params: {
  groupId: number;
  userId: number;
  text: string;
  config: GroupProtectionConfig;
}): { isRepeatedSpam: boolean; repeatCount: number } {
  const normalized = params.text
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
  if (normalized.length < 2 || normalized.startsWith('/')) {
    return { isRepeatedSpam: false, repeatCount: 0 };
  }

  const key = `${params.groupId}:${params.userId}:${normalized.slice(0, 140)}`;
  const now = Date.now();
  const windowMs = Math.max(5, params.config.spamWindowSeconds) * 1000;
  const recent = (repeatedMessageWindowMap.get(key) || []).filter((ts) => now - ts <= windowMs);
  recent.push(now);
  repeatedMessageWindowMap.set(key, recent);

  if (repeatedMessageWindowMap.size > 2500) {
    const oldest = repeatedMessageWindowMap.keys().next().value;
    if (oldest !== undefined) repeatedMessageWindowMap.delete(oldest);
  }

  if (recent.length >= Math.max(2, params.config.spamMaxRepeats)) {
    return { isRepeatedSpam: true, repeatCount: recent.length };
  }
  return { isRepeatedSpam: false, repeatCount: recent.length };
}

export async function executeConfiguredProtectionAction(params: {
  group: typeof groups.$inferSelect;
  chatId: string;
  messageId: number;
  userId: number;
  firstName?: string;
  username?: string;
  action: ProtectionEnforcementAction;
  logAction: string;
  reason: string;
  muteMinutes?: number;
  warnLimit?: number;
}): Promise<{
  deleted: boolean;
  warned: boolean;
  muted: boolean;
  activeWarnings: number;
  missingPermission?: string;
}> {
  let deleted = false;
  let warned = false;
  let muted = false;
  let activeWarnings = 0;
  let missingPermission: string | undefined;
  const targetLabel = params.firstName || params.username || `User ${params.userId}`;

  if (params.messageId) {
    if (params.group.canDeleteMessages) {
      const delRes = await deleteTelegramMessage({
        chatId: params.chatId,
        messageId: params.messageId,
      });
      if (delRes.ok) {
        deleted = true;
        await markRetainedMessageDeleted(params.chatId, params.messageId).catch(() => {});
      }
    } else {
      missingPermission = 'canDeleteMessages';
    }
  }

  if (params.action === 'warn') {
    await db
      .insert(groupWarnings)
      .values({
        groupId: params.group.id,
        telegramChatId: params.chatId,
        targetTelegramUserId: String(params.userId),
        targetName: targetLabel,
        reason: params.reason.slice(0, 240),
        issuedByTelegramUserId: 'system',
        issuedByName: 'KRISH Protection',
        isActive: true,
        createdAt: new Date(),
      })
      .catch(() => {});
    warned = true;

    const [warnAgg] = await db
      .select({ cnt: sql<number>`count(*)::int` })
      .from(groupWarnings)
      .where(
        and(
          eq(groupWarnings.groupId, params.group.id),
          eq(groupWarnings.targetTelegramUserId, String(params.userId)),
          eq(groupWarnings.isActive, true)
        )
      );
    activeWarnings = warnAgg?.cnt ?? 1;

    if (params.warnLimit && activeWarnings >= params.warnLimit) {
      if (params.group.canRestrictMembers) {
        const res = await restrictTelegramChatMember({
          chatId: params.chatId,
          userId: params.userId,
          permissions: { can_send_messages: false },
          untilDateUnix: Math.floor(Date.now() / 1000) + (params.muteMinutes ?? 30) * 60,
        });
        muted = res.ok;
      } else if (!missingPermission) {
        missingPermission = 'canRestrictMembers';
      }
    }
  } else if (params.action === 'mute') {
    if (params.group.canRestrictMembers) {
      const res = await restrictTelegramChatMember({
        chatId: params.chatId,
        userId: params.userId,
        permissions: { can_send_messages: false },
        untilDateUnix: Math.floor(Date.now() / 1000) + (params.muteMinutes ?? 30) * 60,
      });
      muted = res.ok;
    } else if (!missingPermission) {
      missingPermission = 'canRestrictMembers';
    }
  }

  await logModerationAction({
    groupId: params.group.id,
    telegramChatId: params.chatId,
    action: params.logAction,
    targetTelegramId: String(params.userId),
    targetName: targetLabel,
    actorTelegramId: 'system',
    actorName: 'KRISH Protection',
    reason: missingPermission
      ? `${params.reason} [Bot missing ${missingPermission}]`
      : params.reason,
    telegramMessageId: params.messageId,
  }).catch(() => {});

  return { deleted, warned, muted, activeWarnings, missingPermission };
}

export interface BotPermissionAudit {
  checkedLive: boolean;
  isAdmin: boolean;
  canDeleteMessages: boolean;
  canRestrictMembers: boolean;
  canInviteUsers: boolean;
  canPinMessages: boolean;
  canPromoteMembers: boolean;
  error?: string;
}

export async function verifyAndSyncBotGroupPermissions(
  group: typeof groups.$inferSelect,
  chatId: string
): Promise<BotPermissionAudit> {
  const activeCtx = getActiveBotContext();
  if (activeCtx?.dryRunCapture) {
    return {
      checkedLive: false,
      isAdmin: group.botStatus === 'administrator' || group.canDeleteMessages || group.canRestrictMembers,
      canDeleteMessages: group.canDeleteMessages,
      canRestrictMembers: group.canRestrictMembers,
      canInviteUsers: false,
      canPinMessages: group.canPinMessages,
      canPromoteMembers: false,
    };
  }

  try {
    const botInfo = await getVerifiedBotInfo();
    if (!botInfo?.id) {
      return {
        checkedLive: false,
        isAdmin: group.botStatus === 'administrator',
        canDeleteMessages: group.canDeleteMessages,
        canRestrictMembers: group.canRestrictMembers,
        canInviteUsers: false,
        canPinMessages: group.canPinMessages,
        canPromoteMembers: false,
        error: 'Bot identity unavailable.',
      };
    }

    const res = await getTelegramChatMember(chatId, botInfo.id);
    if (!res.ok) {
      return {
        checkedLive: false,
        isAdmin: group.botStatus === 'administrator',
        canDeleteMessages: group.canDeleteMessages,
        canRestrictMembers: group.canRestrictMembers,
        canInviteUsers: false,
        canPinMessages: group.canPinMessages,
        canPromoteMembers: false,
        error: res.error,
      };
    }

    const m = res.member;
    const isAdmin = m.status === 'creator' || m.status === 'administrator';
    const isCreator = m.status === 'creator';
    const audit: BotPermissionAudit = {
      checkedLive: true,
      isAdmin,
      canDeleteMessages: isCreator || Boolean(m.can_delete_messages),
      canRestrictMembers: isCreator || Boolean(m.can_restrict_members),
      canInviteUsers: isCreator || Boolean(m.can_invite_users),
      canPinMessages: isCreator || Boolean(m.can_pin_messages),
      canPromoteMembers: isCreator || Boolean(m.can_promote_members),
    };

    await db
      .update(groups)
      .set({
        botStatus: m.status,
        canDeleteMessages: audit.canDeleteMessages,
        canRestrictMembers: audit.canRestrictMembers,
        canPinMessages: audit.canPinMessages,
        updatedAt: new Date(),
      })
      .where(eq(groups.id, group.id))
      .catch(() => {});

    return audit;
  } catch (err) {
    return {
      checkedLive: false,
      isAdmin: group.botStatus === 'administrator',
      canDeleteMessages: group.canDeleteMessages,
      canRestrictMembers: group.canRestrictMembers,
      canInviteUsers: false,
      canPinMessages: group.canPinMessages,
      canPromoteMembers: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function verifyProtectionAdmin(params: {
  chatId: string | number;
  userId?: number;
  username?: string;
  senderChatId?: number | string;
}): Promise<{ allowed: boolean; role: string }> {
  const authCheck = await isAuthorizedTelegramAdmin(params.userId, params.username);
  if (authCheck.authorized) {
    return { allowed: true, role: 'Platform Admin' };
  }

  if (
    params.userId === 1087968824 &&
    params.senderChatId !== undefined &&
    String(params.senderChatId) === String(params.chatId)
  ) {
    return { allowed: true, role: 'Anonymous Group Admin' };
  }

  if (params.userId) {
    const grpAdmin = await isTelegramChatAdministrator(params.chatId, params.userId);
    if (grpAdmin.isAdmin) {
      return {
        allowed: true,
        role: grpAdmin.status === 'creator' ? 'Group Owner' : 'Group Admin',
      };
    }
  }

  return { allowed: false, role: 'Member' };
}

function formatKawaiiBox(title: string, lines: Array<string | false | null | undefined>, badge?: string): string {
  const clean = lines.filter((l): l is string => typeof l === 'string' && l.trim().length > 0);
  return [
    `╭━━〔 ୨୧ <b>${escapeHtml(title)}</b> ୨୧ 〕━━╮`,
    badge ? `✧ <b>Status:</b> ${badge}` : '',
    ...clean,
    `╰━━〔 ✧ KRISH GROUP RANKING PRO ✧ 〕━━╯`,
  ]
    .filter(Boolean)
    .join('\n');
}

function buildBotPermWarningLine(audit: BotPermissionAudit, requireRestrict = false): string | null {
  const missing: string[] = [];
  if (!audit.isAdmin) missing.push('Group Admin status');
  if (!audit.canDeleteMessages) missing.push('Delete Messages');
  if (requireRestrict && !audit.canRestrictMembers) missing.push('Ban/Mute Members');
  if (missing.length === 0) return null;
  return `⚠️ <b>Bot Permission Warning:</b> Telegram reports bot lacks <b>${missing.join(', ')}</b>. Promote bot admin rights so enforcement executes live!`;
}

async function resolveTargetMember(params: {
  message: BroadcastCommandMessage;
  groupId: number;
  args: string[];
}): Promise<{ userId: string; username: string | null; firstName: string } | null> {
  const replied = params.message.reply_to_message?.from;
  if (replied?.id && !replied.is_bot) {
    return {
      userId: String(replied.id),
      username: replied.username || null,
      firstName:
        [replied.first_name, replied.last_name].filter(Boolean).join(' ').trim() ||
        replied.username ||
        `User ${replied.id}`,
    };
  }

  const raw = (params.args[0] || '').trim();
  if (!raw) return null;
  if (/^\d{4,20}$/.test(raw)) {
    const [stat] = await db
      .select({
        userId: groupUserStats.telegramUserId,
        username: groupUserStats.username,
        firstName: groupUserStats.firstName,
      })
      .from(groupUserStats)
      .where(and(eq(groupUserStats.groupId, params.groupId), eq(groupUserStats.telegramUserId, raw)))
      .limit(1);
    if (stat) {
      return { userId: stat.userId, username: stat.username, firstName: stat.firstName || `User ${raw}` };
    }
    const [prof] = await db
      .select({
        userId: tgUserProfiles.telegramUserId,
        username: tgUserProfiles.username,
        firstName: tgUserProfiles.firstName,
      })
      .from(tgUserProfiles)
      .where(eq(tgUserProfiles.telegramUserId, raw))
      .limit(1);
    if (prof) {
      return { userId: prof.userId, username: prof.username, firstName: prof.firstName || `User ${raw}` };
    }
    return { userId: raw, username: null, firstName: `User ${raw}` };
  }

  const cleanUser = raw.replace(/^@/, '').toLowerCase();
  if (!cleanUser) return null;
  const [stat] = await db
    .select({
      userId: groupUserStats.telegramUserId,
      username: groupUserStats.username,
      firstName: groupUserStats.firstName,
    })
    .from(groupUserStats)
    .where(and(eq(groupUserStats.groupId, params.groupId), ilike(groupUserStats.username, cleanUser)))
    .limit(1);
  if (stat) {
    return { userId: stat.userId, username: stat.username, firstName: stat.firstName || `@${cleanUser}` };
  }
  const [prof] = await db
    .select({
      userId: tgUserProfiles.telegramUserId,
      username: tgUserProfiles.username,
      firstName: tgUserProfiles.firstName,
    })
    .from(tgUserProfiles)
    .where(ilike(tgUserProfiles.username, cleanUser))
    .limit(1);
  if (prof) {
    return { userId: prof.userId, username: prof.username, firstName: prof.firstName || `@${cleanUser}` };
  }
  return null;
}

export async function handleAdvancedProtectionCommand(params: {
  updateId: number;
  command: string;
  rawArgsText: string;
  args: string[];
  message: BroadcastCommandMessage;
  ensureGroupRegistered: (chatId: string) => Promise<typeof groups.$inferSelect | null>;
}): Promise<{
  handled: boolean;
  failed: boolean;
  reason: string;
  command: string;
  replyMessageId?: number;
}> {
  const cmd = params.command.toLowerCase();
  const msg = params.message;
  const chat = msg.chat;
  const chatIdStr = String(chat.id);
  const isGroup = chat.type === 'group' || chat.type === 'supergroup';
  const replyToId = msg.message_id;
  const actorIdStr = msg.from?.id ? String(msg.from.id) : null;
  const actorName =
    [msg.from?.first_name, msg.from?.last_name].filter(Boolean).join(' ').trim() ||
    msg.from?.username ||
    'Admin';

  const replyCard = async (text: string, reason: string) => {
    const sent = await sendTelegramMessage({
      chatId: chat.id,
      parseMode: 'HTML',
      replyToMessageId: replyToId,
      text,
    });
    return {
      handled: sent.ok,
      failed: !sent.ok,
      reason,
      command: cmd,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  };

  if (!isGroup) {
    return await replyCard(
      formatKawaiiBox(
        'GROUP CONTEXT REQUIRED',
        [
          `🌸 <code>/${escapeHtml(cmd)}</code> works inside a Telegram Group or Supergroup.`,
          `✨ Add me to your group, grant Admin rights, and run <code>/${escapeHtml(cmd)}</code> there!`,
        ],
        'GROUP ONLY'
      ),
      `protection_group_required:${cmd}`
    );
  }

  const group = await params.ensureGroupRegistered(chatIdStr);
  if (!group) {
    return await replyCard(
      formatKawaiiBox(
        'GROUP NOT VERIFIED',
        [
          `⚠️ Unable to register or verify group <b>${escapeHtml(chat.title || chatIdStr)}</b>.`,
          `💡 Ensure the bot is an active member/administrator in this group and try again.`,
        ],
        'ERROR'
      ),
      `protection_group_unverified:${cmd}`
    );
  }

  const requireAdminCheck = async (): Promise<
    { ok: true; role: string } | { ok: false; result: Awaited<ReturnType<typeof replyCard>> }
  > => {
    const perm = await verifyProtectionAdmin({
      chatId: chat.id,
      userId: msg.from?.id,
      username: msg.from?.username,
      senderChatId: msg.sender_chat?.id,
    });
    if (!perm.allowed) {
      const denied = await replyCard(
        formatKawaiiBox(
          'ADMIN ACCESS REQUIRED',
          [
            `🔒 Only <b>Group Administrators</b> can run <code>/${escapeHtml(cmd)}</code>.`,
            `👤 Your Role: <b>${escapeHtml(perm.role)}</b>`,
            `💡 Ask a Group Admin to modify protection rules.`,
          ],
          '403 DENIED'
        ),
        `protection_denied:${cmd}`
      );
      return { ok: false, result: denied };
    }
    return { ok: true, role: perm.role };
  };

  // ================================================================
  // 1. /protection [on|off|status|settings|reset]
  // ================================================================
  if (cmd === 'protection') {
    const sub = (params.args[0] || '').toLowerCase();
    const [cfg, settings, policy, floodCfg, secCfg, botAudit] = await Promise.all([
      getGroupProtectionConfig(chatIdStr),
      getOrCreateGroupSettings(group.id),
      db
        .select()
        .from(groupMessagePolicies)
        .where(eq(groupMessagePolicies.groupId, group.id))
        .limit(1)
        .then((r) => r[0] ?? null),
      db
        .select()
        .from(groupFloodConfigs)
        .where(eq(groupFloodConfigs.telegramChatId, chatIdStr))
        .limit(1)
        .then((r) => r[0] ?? null),
      db
        .select()
        .from(tgGroupSecurityConfig)
        .where(eq(tgGroupSecurityConfig.chatId, chatIdStr))
        .limit(1)
        .then((r) => r[0] ?? null),
      verifyAndSyncBotGroupPermissions(group, chatIdStr),
    ]);

    if (!sub || sub === 'status' || sub === 'settings') {
      const [[badwordRow], [trustedRow]] = await Promise.all([
        db
          .select({ badwordCount: sql<number>`count(*)::int` })
          .from(groupKeywords)
          .where(and(eq(groupKeywords.groupId, group.id), eq(groupKeywords.kind, 'badword'))),
        db
          .select({ trustedCount: sql<number>`count(*)::int` })
          .from(groupApprovals)
          .where(and(eq(groupApprovals.groupId, group.id), eq(groupApprovals.isApproved, true))),
      ]);
      const badwordCount = badwordRow?.badwordCount ?? 0;
      const trustedCount = trustedRow?.trustedCount ?? 0;

      const locks = (settings.locks && typeof settings.locks === 'object' ? settings.locks : {}) as Record<
        string,
        boolean
      >;
      const permWarn = buildBotPermWarningLine(botAudit, true);

      return await replyCard(
        formatKawaiiBox(
          sub === 'settings' ? 'PROTECTION SETTINGS' : 'ADVANCED PROTECTION DASHBOARD',
          [
            `🏷️ <b>Group:</b> ${escapeHtml(group.title)}`,
            `🛡️ <b>Master Shield:</b> <b>${cfg.protectionEnabled ? 'ACTIVE ✅' : 'PAUSED 🔴'}</b>`,
            `🤖 <b>Bot Permissions:</b> Delete ${botAudit.canDeleteMessages ? '✅' : '❌'} · Restrict ${botAudit.canRestrictMembers ? '✅' : '❌'}`,
            `🫧 <b>Anti-Spam:</b> ${settings.antiSpamEnabled ? 'ON ✅' : 'OFF ❌'} (Repeat ≥ <b>${cfg.spamMaxRepeats}</b>/${cfg.spamWindowSeconds}s · Action: <code>${cfg.spamAction}</code>)`,
            `🌊 <b>Anti-Flood:</b> ${settings.antiFloodEnabled ? 'ON ✅' : 'OFF ❌'} (Max <b>${floodCfg?.maxCommands ?? settings.floodMaxMessages}</b>/${floodCfg?.windowSeconds ?? settings.floodWindowSeconds}s · Action: <code>${cfg.floodAction}</code>)`,
            `🔗 <b>Anti-Link:</b> ${settings.antiLinkEnabled ? 'ON ✅' : 'OFF ❌'} (Allowed: <b>${cfg.allowedDomains.length}</b> · Blocked: <b>${cfg.blockedDomains.length}</b>)`,
            `🤬 <b>Bad Words:</b> ${cfg.badwordsEnabled ? 'ON ✅' : 'OFF ❌'} (<b>${badwordCount}</b> blocked · Action: <code>${policy?.badwordAction ?? 'delete'}</code>)`,
            `🖼️ <b>Media Shield:</b> Media:${cfg.antiMedia || locks.media ? 'ON' : 'OFF'} · Photo:${cfg.antiPhoto || locks.photos ? 'ON' : 'OFF'} · Video:${cfg.antiVideo || locks.videos ? 'ON' : 'OFF'} · Doc:${cfg.antiDocument ? 'ON' : 'OFF'} · Sticker:${cfg.antiSticker || locks.stickers ? 'ON' : 'OFF'} (Action: <code>${cfg.mediaAction}</code>)`,
            `⚡ <b>Auto-Moderation:</b> ${cfg.automodEnabled ? 'ON ✅' : 'OFF ❌'} (Warn Limit: <b>${cfg.automodWarnLimit}</b> → Mute ${cfg.automodMuteMinutes}m)`,
            `🌸 <b>Welcome / Goodbye / Captcha:</b> ${settings.welcomeEnabled ? 'ON' : 'OFF'} / ${settings.goodbyeEnabled ? 'ON' : 'OFF'} / ${secCfg?.captchaEnabled ? 'ON' : 'OFF'}`,
            `💎 <b>Trusted Exempt Users:</b> <b>${trustedCount}</b>`,
            permWarn,
            '',
            `💡 <b>Controls:</b> <code>/protection on|off|status|settings|reset</code>`,
          ],
          cfg.protectionEnabled ? 'ACTIVE SHIELD 🛡️' : 'PAUSED ⏸️'
        ),
        `protection_${sub || 'dashboard'}`
      );
    }

    const perm = await requireAdminCheck();
    if (!perm.ok) return perm.result;

    if (sub === 'on' || sub === 'off') {
      const enabled = sub === 'on';
      await updateGroupProtectionConfig(chatIdStr, {
        protectionEnabled: enabled,
        updatedByTelegramId: actorIdStr ?? undefined,
        updatedByName: actorName,
      });

      if (enabled) {
        await updateGroupSettings(group.id, { antiSpamEnabled: true });
        await updateGroupMessagePolicy({
          groupId: group.id,
          telegramChatId: chatIdStr,
          patch: { antiSpamEnabled: true },
          updatedByTelegramId: actorIdStr,
        });
      }

      await logModerationAction({
        groupId: group.id,
        telegramChatId: chatIdStr,
        action: enabled ? 'protection_on' : 'protection_off',
        actorTelegramId: actorIdStr,
        actorName,
        reason: `Master Protection ${enabled ? 'ENABLED' : 'DISABLED'}`,
        telegramMessageId: replyToId,
      });

      const permWarn = enabled ? buildBotPermWarningLine(botAudit, true) : null;
      return await replyCard(
        formatKawaiiBox(
          enabled ? 'PROTECTION ACTIVATED' : 'PROTECTION PAUSED',
          [
            `🏷️ <b>Group:</b> ${escapeHtml(group.title)}`,
            `🛡️ <b>Master Protection:</b> <b>${enabled ? 'ENABLED ✅' : 'DISABLED 🔴'}</b>`,
            enabled
              ? `✨ All configured Anti-Spam, Anti-Flood, Badword, Link, Media & Auto-Mod rules are now enforcing live.`
              : `⏸️ Automated message enforcement is temporarily paused while saved settings remain preserved.`,
            `👑 <b>Updated By:</b> ${escapeHtml(actorName)}`,
            permWarn,
          ],
          enabled ? 'SHIELD ON 🛡️' : 'SHIELD OFF 🔴'
        ),
        `protection_${sub}`
      );
    }

    if (sub === 'reset') {
      const confirmArg = (params.args[1] || '').toLowerCase();
      if (confirmArg !== 'confirm' && confirmArg !== '--confirm' && confirmArg !== 'yes') {
        return await replyCard(
          formatKawaiiBox(
            'CONFIRM PROTECTION RESET',
            [
              `⚠️ This will reset <b>${escapeHtml(group.title)}</b> protection toggles, domain allow/block lists, media locks, and auto-mod thresholds to safe defaults.`,
              `💡 To confirm, run:`,
              `<code>/protection reset confirm</code>`,
            ],
            'CONFIRMATION REQUIRED ⚠️'
          ),
          'protection_reset_confirm_needed'
        );
      }

      const fresh = buildDefaultProtectionConfig(chatIdStr);
      fresh.updatedByTelegramId = actorIdStr ?? undefined;
      fresh.updatedByName = actorName;
      await updateGroupProtectionConfig(chatIdStr, fresh);
      await updateGroupSettings(group.id, {
        antiSpamEnabled: true,
        antiFloodEnabled: false,
        antiLinkEnabled: false,
        deleteFloodMessages: false,
        locks: {},
      });
      await updateGroupMessagePolicy({
        groupId: group.id,
        telegramChatId: chatIdStr,
        patch: {
          antiSpamEnabled: true,
          antiFloodEnabled: false,
          antiLinkEnabled: false,
          cleanLinks: false,
          badwordAction: 'delete',
          messagesLocked: false,
        },
        updatedByTelegramId: actorIdStr,
      });
      await db
        .update(tgGroupSecurityConfig)
        .set({ whitelistDomainsJson: [], updatedAt: new Date() })
        .where(eq(tgGroupSecurityConfig.chatId, chatIdStr))
        .catch(() => {});

      await logModerationAction({
        groupId: group.id,
        telegramChatId: chatIdStr,
        action: 'protection_reset',
        actorTelegramId: actorIdStr,
        actorName,
        reason: 'Protection settings reset to default after confirmation',
        telegramMessageId: replyToId,
      });

      return await replyCard(
        formatKawaiiBox(
          'PROTECTION SETTINGS RESET',
          [
            `🏷️ <b>Group:</b> ${escapeHtml(group.title)}`,
            `🔄 All protection toggles, domain lists, and media shields have been reset to defaults.`,
            `👑 <b>Confirmed By:</b> ${escapeHtml(actorName)}`,
          ],
          'RESET COMPLETE ✨'
        ),
        'protection_reset_done'
      );
    }

    return await replyCard(
      formatKawaiiBox('PROTECTION COMMANDS', [
        `💡 <b>Usage:</b>`,
        `• <code>/protection on</code> · <code>/protection off</code>`,
        `• <code>/protection status</code> · <code>/protection settings</code>`,
        `• <code>/protection reset confirm</code>`,
      ]),
      'protection_usage'
    );
  }

  // ================================================================
  // 2. /spamaction & /spamclean
  // ================================================================
  if (cmd === 'spamaction') {
    const cfg = await getGroupProtectionConfig(chatIdStr);
    const nextAction = (params.args[0] || '').toLowerCase();
    if (!nextAction) {
      return await replyCard(
        formatKawaiiBox('ANTI-SPAM ACTION', [
          `🫧 <b>Current Spam Action:</b> <code>${escapeHtml(cfg.spamAction)}</code>`,
          `🔁 <b>Repeat Trigger:</b> <b>${cfg.spamMaxRepeats}</b> identical messages in <b>${cfg.spamWindowSeconds}s</b>`,
          `💡 <b>Change Action:</b> <code>/spamaction &lt;delete|warn|mute&gt;</code>`,
        ]),
        'spamaction_status'
      );
    }

    const perm = await requireAdminCheck();
    if (!perm.ok) return perm.result;

    if (nextAction !== 'delete' && nextAction !== 'warn' && nextAction !== 'mute') {
      return await replyCard(
        formatKawaiiBox('INVALID SPAM ACTION', [
          `⚠️ Choose one of: <code>delete</code>, <code>warn</code>, or <code>mute</code>.`,
          `💡 Example: <code>/spamaction warn</code>`,
        ]),
        'spamaction_invalid'
      );
    }

    const botAudit = await verifyAndSyncBotGroupPermissions(group, chatIdStr);
    if (!botAudit.canDeleteMessages || (nextAction === 'mute' && !botAudit.canRestrictMembers)) {
      const warn = buildBotPermWarningLine(botAudit, nextAction === 'mute');
      if (!botAudit.isAdmin) {
        return await replyCard(
          formatKawaiiBox('BOT PERMISSIONS MISSING', [
            warn || '⚠️ Bot is not a Group Admin yet.',
            `💡 Promote the bot with Delete Messages / Ban Users rights first.`,
          ]),
          'spamaction_missing_bot_perms'
        );
      }
    }

    await updateGroupProtectionConfig(chatIdStr, {
      spamAction: nextAction,
      updatedByTelegramId: actorIdStr ?? undefined,
      updatedByName: actorName,
    });
    await logModerationAction({
      groupId: group.id,
      telegramChatId: chatIdStr,
      action: 'spamaction_updated',
      actorTelegramId: actorIdStr,
      actorName,
      reason: `Spam action set to ${nextAction}`,
    });

    return await replyCard(
      formatKawaiiBox(
        'SPAM ACTION UPDATED',
        [
          `🫧 <b>Anti-Spam Action:</b> <code>${escapeHtml(nextAction.toUpperCase())}</code>`,
          `🔁 <b>Repeat Threshold:</b> <b>${cfg.spamMaxRepeats}</b> messages / <b>${cfg.spamWindowSeconds}s</b>`,
          buildBotPermWarningLine(botAudit, nextAction === 'mute'),
        ],
        'SAVED ✨'
      ),
      'spamaction_updated'
    );
  }

  if (cmd === 'spamclean') {
    const perm = await requireAdminCheck();
    if (!perm.ok) return perm.result;

    const botAudit = await verifyAndSyncBotGroupPermissions(group, chatIdStr);
    if (!botAudit.canDeleteMessages) {
      return await replyCard(
        formatKawaiiBox(
          'CANNOT CLEAN SPAM',
          [
            `❌ Bot does not have <b>Delete Messages</b> permission in <b>${escapeHtml(group.title)}</b>.`,
            `💡 Grant the bot <b>Delete Messages</b> admin permission and run <code>/spamclean</code> again.`,
          ],
          'PERMISSION MISSING ⚠️'
        ),
        'spamclean_no_delete_perm'
      );
    }

    const rawLimit = Number.parseInt(params.args[0] || '50', 10);
    const scanLimit = Number.isFinite(rawLimit) ? Math.max(10, Math.min(100, rawLimit)) : 50;

    const recentMessages = await db
      .select()
      .from(retainedMessages)
      .where(
        and(
          eq(retainedMessages.telegramChatId, chatIdStr),
          eq(retainedMessages.isDeleted, false),
          eq(retainedMessages.sentByBot, false),
          eq(retainedMessages.senderIsAdmin, false)
        )
      )
      .orderBy(desc(retainedMessages.createdAt))
      .limit(scanLimit);

    // Identify duplicate spam messages or links posted recently by the same user
    const seenBySenderText = new Map<string, number>();
    const spamMessageIds: number[] = [];
    for (const row of recentMessages) {
      const txt = (row.textContent || '').trim().toLowerCase();
      if (!txt || txt.startsWith('[')) continue;
      const key = `${row.senderTelegramId || 'anon'}:${txt.slice(0, 120)}`;
      const count = (seenBySenderText.get(key) ?? 0) + 1;
      seenBySenderText.set(key, count);
      if (count >= 2 && row.telegramMessageId) {
        spamMessageIds.push(Number(row.telegramMessageId));
      }
    }

    let deletedCount = 0;
    if (spamMessageIds.length > 0) {
      const delRes = await deleteTelegramMessagesBatch({
        chatId: chat.id,
        messageIds: spamMessageIds,
      });
      if (delRes.ok) {
        deletedCount = delRes.deletedCount;
        for (const msgId of spamMessageIds) {
          await markRetainedMessageDeleted(chatIdStr, msgId).catch(() => {});
        }
      } else {
        return await replyCard(
          formatKawaiiBox(
            'SPAM CLEAN FAILED',
            [`❌ Telegram API Error: <code>${escapeHtml(delRes.error)}</code>`],
            'ERROR'
          ),
          'spamclean_telegram_error'
        );
      }
    }

    await logModerationAction({
      groupId: group.id,
      telegramChatId: chatIdStr,
      action: 'spamclean',
      actorTelegramId: actorIdStr,
      actorName,
      reason: `Scanned ${recentMessages.length} recent messages, cleaned ${deletedCount} duplicate spam messages`,
      telegramMessageId: replyToId,
    });

    return await replyCard(
      formatKawaiiBox(
        'SPAM CLEAN COMPLETE',
        [
          `🧹 <b>Scanned Messages:</b> ${recentMessages.length}`,
          `🗑️ <b>Duplicate Spam Deleted:</b> <b>${deletedCount}</b>`,
          deletedCount === 0
            ? `✨ No repeated non-admin spam duplicates were found in recent history.`
            : `✅ Recent spam duplicates removed safely from <b>${escapeHtml(group.title)}</b>.`,
        ],
        'CLEANED ✨'
      ),
      'spamclean_done'
    );
  }

  // ================================================================
  // 3. /floodaction
  // ================================================================
  if (cmd === 'floodaction') {
    const cfg = await getGroupProtectionConfig(chatIdStr);
    const nextAction = (params.args[0] || '').toLowerCase();
    if (!nextAction) {
      return await replyCard(
        formatKawaiiBox('ANTI-FLOOD ACTION', [
          `🌊 <b>Current Flood Action:</b> <code>${escapeHtml(cfg.floodAction)}</code>`,
          `💡 <b>Change Action:</b> <code>/floodaction &lt;delete|warn|mute&gt;</code>`,
        ]),
        'floodaction_status'
      );
    }

    const perm = await requireAdminCheck();
    if (!perm.ok) return perm.result;

    if (nextAction !== 'delete' && nextAction !== 'warn' && nextAction !== 'mute') {
      return await replyCard(
        formatKawaiiBox('INVALID FLOOD ACTION', [
          `⚠️ Choose one of: <code>delete</code>, <code>warn</code>, or <code>mute</code>.`,
        ]),
        'floodaction_invalid'
      );
    }

    const botAudit = await verifyAndSyncBotGroupPermissions(group, chatIdStr);
    await updateGroupProtectionConfig(chatIdStr, {
      floodAction: nextAction,
      updatedByTelegramId: actorIdStr ?? undefined,
      updatedByName: actorName,
    });
    await updateGroupSettings(group.id, {
      deleteFloodMessages: nextAction === 'delete' || nextAction === 'mute',
    });
    await logModerationAction({
      groupId: group.id,
      telegramChatId: chatIdStr,
      action: 'floodaction_updated',
      actorTelegramId: actorIdStr,
      actorName,
      reason: `Flood action set to ${nextAction}`,
    });

    return await replyCard(
      formatKawaiiBox(
        'FLOOD ACTION UPDATED',
        [
          `🌊 <b>Anti-Flood Action:</b> <code>${escapeHtml(nextAction.toUpperCase())}</code>`,
          buildBotPermWarningLine(botAudit, nextAction === 'mute'),
        ],
        'SAVED ✨'
      ),
      'floodaction_updated'
    );
  }

  // ================================================================
  // 4. BAD WORDS & BLOCKLIST (/blockword, /unblockword, /blocklist, /badwords)
  // ================================================================
  if (cmd === 'blockword') {
    const perm = await requireAdminCheck();
    if (!perm.ok) return perm.result;

    const word = params.rawArgsText.trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 64);
    if (!word) {
      return await replyCard(
        formatKawaiiBox('BLOCKWORD USAGE', [
          `💡 <b>Usage:</b> <code>/blockword &lt;word or phrase&gt;</code>`,
          `Example: <code>/blockword scamcoin</code>`,
        ]),
        'blockword_usage'
      );
    }

    await db
      .insert(groupKeywords)
      .values({
        groupId: group.id,
        telegramChatId: chatIdStr,
        kind: 'badword',
        triggerText: word,
        responseText: '',
        action: 'delete',
        createdByTelegramId: actorIdStr,
      })
      .onConflictDoUpdate({
        target: [groupKeywords.groupId, groupKeywords.kind, groupKeywords.triggerText],
        set: { updatedAt: new Date() },
      });

    // Sync blacklistWordsJson
    const allBad = await db
      .select({ triggerText: groupKeywords.triggerText })
      .from(groupKeywords)
      .where(and(eq(groupKeywords.groupId, group.id), eq(groupKeywords.kind, 'badword')));
    const wordList = allBad.map((r) => r.triggerText);
    await db
      .insert(tgGroupSecurityConfig)
      .values({
        chatId: chatIdStr,
        groupId: group.id,
        blacklistWordsJson: wordList,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: tgGroupSecurityConfig.chatId,
        set: { blacklistWordsJson: wordList, updatedAt: new Date() },
      })
      .catch(() => {});

    invalidateGroupKeywordsCache(group.id);
    await updateGroupProtectionConfig(chatIdStr, { badwordsEnabled: true });
    await logModerationAction({
      groupId: group.id,
      telegramChatId: chatIdStr,
      action: 'blockword_added',
      actorTelegramId: actorIdStr,
      actorName,
      reason: `Added blocked word: ${word}`,
    });

    return await replyCard(
      formatKawaiiBox(
        'WORD BLOCKED',
        [
          `🤬 <b>Blocked Word Added:</b> <code>${escapeHtml(word)}</code>`,
          `📋 <b>Total Blocked Words:</b> <b>${wordList.length}</b>`,
          `🛡️ <b>Status:</b> Bad Words Filter ENABLED ✅`,
        ],
        'ADDED ✨'
      ),
      'blockword_added'
    );
  }

  if (cmd === 'unblockword') {
    const perm = await requireAdminCheck();
    if (!perm.ok) return perm.result;

    const word = params.rawArgsText.trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 64);
    if (!word) {
      return await replyCard(
        formatKawaiiBox('UNBLOCKWORD USAGE', [
          `💡 <b>Usage:</b> <code>/unblockword &lt;word&gt;</code>`,
        ]),
        'unblockword_usage'
      );
    }

    const deleted = await db
      .delete(groupKeywords)
      .where(
        and(
          eq(groupKeywords.groupId, group.id),
          eq(groupKeywords.kind, 'badword'),
          eq(groupKeywords.triggerText, word)
        )
      )
      .returning({ id: groupKeywords.id });

    if (deleted.length === 0) {
      return await replyCard(
        formatKawaiiBox('WORD NOT FOUND', [
          `ℹ️ <code>${escapeHtml(word)}</code> is not in <b>${escapeHtml(group.title)}</b>'s blocklist.`,
        ]),
        'unblockword_not_found'
      );
    }

    const remaining = await db
      .select({ triggerText: groupKeywords.triggerText })
      .from(groupKeywords)
      .where(and(eq(groupKeywords.groupId, group.id), eq(groupKeywords.kind, 'badword')));
    const wordList = remaining.map((r) => r.triggerText);
    await db
      .update(tgGroupSecurityConfig)
      .set({ blacklistWordsJson: wordList, updatedAt: new Date() })
      .where(eq(tgGroupSecurityConfig.chatId, chatIdStr))
      .catch(() => {});

    invalidateGroupKeywordsCache(group.id);
    await logModerationAction({
      groupId: group.id,
      telegramChatId: chatIdStr,
      action: 'blockword_removed',
      actorTelegramId: actorIdStr,
      actorName,
      reason: `Removed blocked word: ${word}`,
    });

    return await replyCard(
      formatKawaiiBox(
        'WORD UNBLOCKED',
        [
          `🔓 <b>Removed Word:</b> <code>${escapeHtml(word)}</code>`,
          `📋 <b>Remaining Blocked Words:</b> <b>${wordList.length}</b>`,
        ],
        'REMOVED ✨'
      ),
      'unblockword_removed'
    );
  }

  if (cmd === 'blocklist') {
    const sub = (params.args[0] || '').toLowerCase();
    if (sub === 'clear') {
      const perm = await requireAdminCheck();
      if (!perm.ok) return perm.result;

      const removed = await db
        .delete(groupKeywords)
        .where(and(eq(groupKeywords.groupId, group.id), eq(groupKeywords.kind, 'badword')))
        .returning({ id: groupKeywords.id });
      await db
        .update(tgGroupSecurityConfig)
        .set({ blacklistWordsJson: [], updatedAt: new Date() })
        .where(eq(tgGroupSecurityConfig.chatId, chatIdStr))
        .catch(() => {});
      invalidateGroupKeywordsCache(group.id);
      await logModerationAction({
        groupId: group.id,
        telegramChatId: chatIdStr,
        action: 'blocklist_cleared',
        actorTelegramId: actorIdStr,
        actorName,
        reason: `Cleared ${removed.length} blocked words`,
      });
      return await replyCard(
        formatKawaiiBox(
          'BLOCKLIST CLEARED',
          [`🧹 Removed <b>${removed.length}</b> blocked word(s) from <b>${escapeHtml(group.title)}</b>.`],
          'CLEARED ✨'
        ),
        'blocklist_cleared'
      );
    }

    const [cfg, words] = await Promise.all([
      getGroupProtectionConfig(chatIdStr),
      db
        .select()
        .from(groupKeywords)
        .where(and(eq(groupKeywords.groupId, group.id), eq(groupKeywords.kind, 'badword')))
        .orderBy(desc(groupKeywords.createdAt))
        .limit(60),
    ]);

    return await replyCard(
      formatKawaiiBox(
        'BLOCKED WORDS LIST',
        [
          `🏷️ <b>Group:</b> ${escapeHtml(group.title)}`,
          `🛡️ <b>Filter Status:</b> <b>${cfg.badwordsEnabled ? 'ENABLED ✅' : 'DISABLED 🔴'}</b>`,
          words.length === 0
            ? `ℹ️ No blocked words configured. Admins can add via <code>/blockword &lt;word&gt;</code>.`
            : words
                .map(
                  (w, i) =>
                    `${i + 1}. <code>${escapeHtml(w.triggerText)}</code> (matched: ${w.matchCount})`
                )
                .join('\n'),
          words.length > 0 ? `💡 Clear all: <code>/blocklist clear</code>` : null,
        ],
        `${words.length} WORDS`
      ),
      'blocklist_viewed'
    );
  }

  if (cmd === 'badwords') {
    const [cfg, policy, words] = await Promise.all([
      getGroupProtectionConfig(chatIdStr),
      db
        .select()
        .from(groupMessagePolicies)
        .where(eq(groupMessagePolicies.groupId, group.id))
        .limit(1)
        .then((r) => r[0] ?? null),
      db
        .select({ cnt: sql<number>`count(*)::int` })
        .from(groupKeywords)
        .where(and(eq(groupKeywords.groupId, group.id), eq(groupKeywords.kind, 'badword')))
        .then((r) => r[0]?.cnt ?? 0),
    ]);

    const sub = (params.args[0] || '').toLowerCase();
    if (!sub || sub === 'status') {
      return await replyCard(
        formatKawaiiBox(
          'BAD WORDS FILTER',
          [
            `🤬 <b>Status:</b> <b>${cfg.badwordsEnabled ? 'ENABLED ✅' : 'DISABLED 🔴'}</b>`,
            `⚡ <b>Action:</b> <code>${escapeHtml(policy?.badwordAction || 'delete')}</code>`,
            `📋 <b>Blocked Words:</b> <b>${words}</b>`,
            `💡 <b>Controls:</b> <code>/badwords on</code> · <code>/badwords off</code> · <code>/badwords &lt;delete|warn|mute&gt;</code>`,
          ],
          cfg.badwordsEnabled ? 'ACTIVE ✅' : 'OFF 🔴'
        ),
        'badwords_status'
      );
    }

    const perm = await requireAdminCheck();
    if (!perm.ok) return perm.result;

    if (sub === 'on' || sub === 'off') {
      const enabled = sub === 'on';
      await updateGroupProtectionConfig(chatIdStr, {
        badwordsEnabled: enabled,
        updatedByTelegramId: actorIdStr ?? undefined,
        updatedByName: actorName,
      });
      await logModerationAction({
        groupId: group.id,
        telegramChatId: chatIdStr,
        action: enabled ? 'badwords_on' : 'badwords_off',
        actorTelegramId: actorIdStr,
        actorName,
        reason: `Badwords filter ${enabled ? 'enabled' : 'disabled'}`,
      });
      return await replyCard(
        formatKawaiiBox(
          `BAD WORDS FILTER ${enabled ? 'ENABLED' : 'DISABLED'}`,
          [
            `🤬 <b>Filter:</b> <b>${enabled ? 'ENABLED ✅' : 'DISABLED 🔴'}</b>`,
            `📋 <b>Configured Words:</b> <b>${words}</b>`,
          ],
          enabled ? 'ON ✅' : 'OFF 🔴'
        ),
        `badwords_${sub}`
      );
    }

    if (sub === 'delete' || sub === 'warn' || sub === 'mute') {
      await updateGroupMessagePolicy({
        groupId: group.id,
        telegramChatId: chatIdStr,
        patch: { badwordAction: sub },
        updatedByTelegramId: actorIdStr,
      });
      await logModerationAction({
        groupId: group.id,
        telegramChatId: chatIdStr,
        action: 'badwords_action_updated',
        actorTelegramId: actorIdStr,
        actorName,
        reason: `Badword action set to ${sub}`,
      });
      return await replyCard(
        formatKawaiiBox('BAD WORD ACTION UPDATED', [
          `⚡ <b>Action on Match:</b> <code>${escapeHtml(sub.toUpperCase())}</code>`,
        ]),
        'badwords_action_updated'
      );
    }

    return await replyCard(
      formatKawaiiBox('BADWORDS USAGE', [
        `💡 <code>/badwords on|off|status|delete|warn|mute</code>`,
      ]),
      'badwords_usage'
    );
  }

  // ================================================================
  // 5. LINK PROTECTION (/allowlink, /blocklink, /linkstatus)
  // ================================================================
  if (cmd === 'allowlink') {
    const perm = await requireAdminCheck();
    if (!perm.ok) return perm.result;

    const domain = normalizeDomainToken(params.args[0] || '');
    if (!domain) {
      return await replyCard(
        formatKawaiiBox('ALLOWLINK USAGE', [
          `💡 <b>Usage:</b> <code>/allowlink &lt;domain&gt;</code>`,
          `Example: <code>/allowlink youtube.com</code>`,
        ]),
        'allowlink_usage'
      );
    }

    const cfg = await getGroupProtectionConfig(chatIdStr);
    const nextAllowed = Array.from(new Set([...cfg.allowedDomains, domain])).slice(0, 100);
    const nextBlocked = cfg.blockedDomains.filter((d) => d !== domain);
    await updateGroupProtectionConfig(chatIdStr, {
      allowedDomains: nextAllowed,
      blockedDomains: nextBlocked,
      updatedByTelegramId: actorIdStr ?? undefined,
      updatedByName: actorName,
    });
    await db
      .insert(tgGroupSecurityConfig)
      .values({
        chatId: chatIdStr,
        groupId: group.id,
        whitelistDomainsJson: nextAllowed,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: tgGroupSecurityConfig.chatId,
        set: { whitelistDomainsJson: nextAllowed, updatedAt: new Date() },
      })
      .catch(() => {});

    await logModerationAction({
      groupId: group.id,
      telegramChatId: chatIdStr,
      action: 'allowlink_added',
      actorTelegramId: actorIdStr,
      actorName,
      reason: `Allowed domain: ${domain}`,
    });

    return await replyCard(
      formatKawaiiBox(
        'DOMAIN ALLOWED',
        [
          `✅ <b>Whitelisted Domain:</b> <code>${escapeHtml(domain)}</code>`,
          `🔗 <b>Allowed Domains Count:</b> <b>${nextAllowed.length}</b>`,
          `✨ Links from <code>${escapeHtml(domain)}</code> (and subdomains) are now permitted even when Anti-Link is ON.`,
        ],
        'ALLOWED ✅'
      ),
      'allowlink_added'
    );
  }

  if (cmd === 'blocklink') {
    const perm = await requireAdminCheck();
    if (!perm.ok) return perm.result;

    const domain = normalizeDomainToken(params.args[0] || '');
    if (!domain) {
      return await replyCard(
        formatKawaiiBox('BLOCKLINK USAGE', [
          `💡 <b>Usage:</b> <code>/blocklink &lt;domain&gt;</code>`,
          `Example: <code>/blocklink scam-site.xyz</code>`,
        ]),
        'blocklink_usage'
      );
    }

    const cfg = await getGroupProtectionConfig(chatIdStr);
    const nextBlocked = Array.from(new Set([...cfg.blockedDomains, domain])).slice(0, 100);
    const nextAllowed = cfg.allowedDomains.filter((d) => d !== domain);
    await updateGroupProtectionConfig(chatIdStr, {
      blockedDomains: nextBlocked,
      allowedDomains: nextAllowed,
      updatedByTelegramId: actorIdStr ?? undefined,
      updatedByName: actorName,
    });
    await db
      .update(tgGroupSecurityConfig)
      .set({ whitelistDomainsJson: nextAllowed, updatedAt: new Date() })
      .where(eq(tgGroupSecurityConfig.chatId, chatIdStr))
      .catch(() => {});

    await logModerationAction({
      groupId: group.id,
      telegramChatId: chatIdStr,
      action: 'blocklink_added',
      actorTelegramId: actorIdStr,
      actorName,
      reason: `Blocked domain: ${domain}`,
    });

    return await replyCard(
      formatKawaiiBox(
        'DOMAIN BLOCKED',
        [
          `🚫 <b>Blocked Domain:</b> <code>${escapeHtml(domain)}</code>`,
          `📋 <b>Blocked Domains Count:</b> <b>${nextBlocked.length}</b>`,
          `🛡️ Links matching <code>${escapeHtml(domain)}</code> will be deleted for non-admin/non-trusted members.`,
        ],
        'BLOCKED 🚫'
      ),
      'blocklink_added'
    );
  }

  if (cmd === 'linkstatus') {
    const [cfg, settings, botAudit] = await Promise.all([
      getGroupProtectionConfig(chatIdStr),
      getOrCreateGroupSettings(group.id),
      verifyAndSyncBotGroupPermissions(group, chatIdStr),
    ]);

    return await replyCard(
      formatKawaiiBox(
        'LINK PROTECTION STATUS',
        [
          `🏷️ <b>Group:</b> ${escapeHtml(group.title)}`,
          `🔗 <b>Anti-Link Mode:</b> <b>${settings.antiLinkEnabled ? 'ENABLED ✅' : 'DISABLED 🔴'}</b>`,
          `✅ <b>Allowed Domains (${cfg.allowedDomains.length}):</b> ${
            cfg.allowedDomains.length > 0
              ? cfg.allowedDomains.slice(0, 10).map((d) => `<code>${escapeHtml(d)}</code>`).join(', ')
              : '<i>None</i>'
          }`,
          `🚫 <b>Blocked Domains (${cfg.blockedDomains.length}):</b> ${
            cfg.blockedDomains.length > 0
              ? cfg.blockedDomains.slice(0, 10).map((d) => `<code>${escapeHtml(d)}</code>`).join(', ')
              : '<i>None</i>'
          }`,
          `🛡️ <b>Exemptions:</b> Group Admins &amp; Trusted Members`,
          buildBotPermWarningLine(botAudit, false),
          `💡 <b>Commands:</b> <code>/antilink on|off</code> · <code>/allowlink &lt;domain&gt;</code> · <code>/blocklink &lt;domain&gt;</code>`,
        ],
        settings.antiLinkEnabled ? 'PROTECTED 🔗' : 'OPEN 🔓'
      ),
      'linkstatus_viewed'
    );
  }

  // ================================================================
  // 6. MEDIA PROTECTION (/antimedia, /antiphoto, /antivideo, /antidocument, /antisticker, /mediaaction)
  // ================================================================
  if (
    cmd === 'antimedia' ||
    cmd === 'antiphoto' ||
    cmd === 'antivideo' ||
    cmd === 'antidocument' ||
    cmd === 'antisticker'
  ) {
    const [cfg, settings] = await Promise.all([
      getGroupProtectionConfig(chatIdStr),
      getOrCreateGroupSettings(group.id),
    ]);

    const fieldMap: Record<
      string,
      {
        label: string;
        cfgKey: 'antiMedia' | 'antiPhoto' | 'antiVideo' | 'antiDocument' | 'antiSticker';
        lockKey?: string;
      }
    > = {
      antimedia: { label: 'All Media Shield', cfgKey: 'antiMedia', lockKey: 'media' },
      antiphoto: { label: 'Anti-Photo Shield', cfgKey: 'antiPhoto', lockKey: 'photos' },
      antivideo: { label: 'Anti-Video Shield', cfgKey: 'antiVideo', lockKey: 'videos' },
      antidocument: { label: 'Anti-Document Shield', cfgKey: 'antiDocument', lockKey: 'documents' },
      antisticker: { label: 'Anti-Sticker Shield', cfgKey: 'antiSticker', lockKey: 'stickers' },
    };

    const meta = fieldMap[cmd];
    const sub = (params.args[0] || '').toLowerCase();

    if (!sub || sub === 'status') {
      const enabledNow = Boolean(cfg[meta.cfgKey]);
      return await replyCard(
        formatKawaiiBox(
          meta.label.toUpperCase(),
          [
            `🏷️ <b>Group:</b> ${escapeHtml(group.title)}`,
            `🖼️ <b>Status:</b> <b>${enabledNow ? 'ENABLED ✅' : 'DISABLED 🔴'}</b>`,
            `⚡ <b>Action:</b> <code>${escapeHtml(cfg.mediaAction)}</code>`,
            `💡 <b>Toggle:</b> <code>/${escapeHtml(cmd)} on</code> · <code>/${escapeHtml(cmd)} off</code>`,
          ],
          enabledNow ? 'ON ✅' : 'OFF 🔴'
        ),
        `${cmd}_status`
      );
    }

    const perm = await requireAdminCheck();
    if (!perm.ok) return perm.result;

    if (sub !== 'on' && sub !== 'off') {
      return await replyCard(
        formatKawaiiBox('USAGE', [`💡 <code>/${escapeHtml(cmd)} &lt;on|off|status&gt;</code>`]),
        `${cmd}_usage`
      );
    }

    const enabled = sub === 'on';
    const botAudit = await verifyAndSyncBotGroupPermissions(group, chatIdStr);
    if (enabled && !botAudit.canDeleteMessages) {
      return await replyCard(
        formatKawaiiBox(
          'BOT PERMISSIONS MISSING',
          [
            `❌ Cannot enforce <b>${escapeHtml(meta.label)}</b> cleanly because bot lacks <b>Delete Messages</b> permission.`,
            `💡 Promote the bot as Group Admin with <b>Delete Messages</b> permission and try again.`,
          ],
          'PERMISSION ERROR ⚠️'
        ),
        `${cmd}_missing_bot_perms`
      );
    }

    await updateGroupProtectionConfig(chatIdStr, {
      [meta.cfgKey]: enabled,
      updatedByTelegramId: actorIdStr ?? undefined,
      updatedByName: actorName,
    });

    if (meta.lockKey) {
      const locks = {
        ...((settings.locks && typeof settings.locks === 'object' ? settings.locks : {}) as Record<
          string,
          boolean
        >),
        [meta.lockKey]: enabled,
      };
      await updateGroupSettings(group.id, { locks });
    }

    await logModerationAction({
      groupId: group.id,
      telegramChatId: chatIdStr,
      action: `${cmd}_${sub}`,
      actorTelegramId: actorIdStr,
      actorName,
      reason: `${meta.label} ${enabled ? 'enabled' : 'disabled'}`,
    });

    return await replyCard(
      formatKawaiiBox(
        `${meta.label.toUpperCase()} ${enabled ? 'ENABLED' : 'DISABLED'}`,
        [
          `🖼️ <b>Rule:</b> ${escapeHtml(meta.label)} → <b>${enabled ? 'ENABLED ✅' : 'DISABLED 🔴'}</b>`,
          `⚡ <b>Action:</b> <code>${escapeHtml(cfg.mediaAction)}</code>`,
          `🛡️ Admins &amp; Trusted members are automatically exempt.`,
        ],
        enabled ? 'ON ✅' : 'OFF 🔴'
      ),
      `${cmd}_${sub}`
    );
  }

  if (cmd === 'mediaaction') {
    const cfg = await getGroupProtectionConfig(chatIdStr);
    const nextAction = (params.args[0] || '').toLowerCase();
    if (!nextAction) {
      return await replyCard(
        formatKawaiiBox('MEDIA MODERATION ACTION', [
          `⚡ <b>Current Media Action:</b> <code>${escapeHtml(cfg.mediaAction)}</code>`,
          `💡 <b>Usage:</b> <code>/mediaaction &lt;delete|warn|mute&gt;</code>`,
        ]),
        'mediaaction_status'
      );
    }

    const perm = await requireAdminCheck();
    if (!perm.ok) return perm.result;

    if (nextAction !== 'delete' && nextAction !== 'warn' && nextAction !== 'mute') {
      return await replyCard(
        formatKawaiiBox('INVALID MEDIA ACTION', [
          `⚠️ Valid options: <code>delete</code>, <code>warn</code>, or <code>mute</code>.`,
        ]),
        'mediaaction_invalid'
      );
    }

    await updateGroupProtectionConfig(chatIdStr, {
      mediaAction: nextAction,
      updatedByTelegramId: actorIdStr ?? undefined,
      updatedByName: actorName,
    });
    await logModerationAction({
      groupId: group.id,
      telegramChatId: chatIdStr,
      action: 'mediaaction_updated',
      actorTelegramId: actorIdStr,
      actorName,
      reason: `Media action set to ${nextAction}`,
    });

    return await replyCard(
      formatKawaiiBox('MEDIA ACTION UPDATED', [
        `⚡ <b>Media Moderation Action:</b> <code>${escapeHtml(nextAction.toUpperCase())}</code>`,
      ]),
      'mediaaction_updated'
    );
  }

  // ================================================================
  // 7. ADMIN PROTECTION (/admincheck, /trusted, /untrusted, /trustedlist)
  // ================================================================
  if (cmd === 'admincheck') {
    const [callerPerm, botAudit, logCfg] = await Promise.all([
      verifyProtectionAdmin({
        chatId: chat.id,
        userId: msg.from?.id,
        username: msg.from?.username,
        senderChatId: msg.sender_chat?.id,
      }),
      verifyAndSyncBotGroupPermissions(group, chatIdStr),
      db
        .select()
        .from(groupLogConfig)
        .where(eq(groupLogConfig.telegramChatId, chatIdStr))
        .limit(1)
        .then((r) => r[0] ?? null),
    ]);

    return await replyCard(
      formatKawaiiBox(
        'ADMIN & BOT PERMISSIONS AUDIT',
        [
          `🏷️ <b>Group:</b> ${escapeHtml(group.title)} (<code>${escapeHtml(chatIdStr)}</code>)`,
          `👤 <b>Your Role:</b> <b>${escapeHtml(callerPerm.role)}</b> (${callerPerm.allowed ? 'Authorized ✅' : 'Member 🔒'})`,
          `🤖 <b>Bot Admin Status:</b> <b>${botAudit.isAdmin ? 'ADMIN ✅' : 'NOT ADMIN ❌'}</b>${botAudit.checkedLive ? ' (Live Telegram API)' : ''}`,
          `🗑️ <b>Delete Messages:</b> ${botAudit.canDeleteMessages ? 'Granted ✅' : 'Missing ❌'}`,
          `🔇 <b>Restrict / Ban Members:</b> ${botAudit.canRestrictMembers ? 'Granted ✅' : 'Missing ❌'}`,
          `📌 <b>Pin Messages:</b> ${botAudit.canPinMessages ? 'Granted ✅' : 'Missing ❌'}`,
          `🔗 <b>Invite Users:</b> ${botAudit.canInviteUsers ? 'Granted ✅' : 'Missing ❌'}`,
          `🪵 <b>Moderation Log Channel:</b> ${logCfg?.isEnabled && logCfg.logChatId ? `<code>${escapeHtml(logCfg.logChatId)}</code> ✅` : 'Not configured'}`,
          botAudit.error ? `⚠️ <i>Live API Note: ${escapeHtml(botAudit.error)}</i>` : null,
        ],
        botAudit.isAdmin ? 'VERIFIED 🛡️' : 'NEEDS BOT ADMIN ⚠️'
      ),
      'admincheck_done'
    );
  }

  if (cmd === 'trusted') {
    const perm = await requireAdminCheck();
    if (!perm.ok) return perm.result;

    const target = await resolveTargetMember({
      message: msg,
      groupId: group.id,
      args: params.args,
    });
    if (!target) {
      return await replyCard(
        formatKawaiiBox('TRUSTED USAGE', [
          `💡 Reply to a member with <code>/trusted</code> or pass <code>/trusted &lt;user_id|@username&gt;</code>.`,
        ]),
        'trusted_usage'
      );
    }

    await db
      .insert(groupApprovals)
      .values({
        groupId: group.id,
        telegramChatId: chatIdStr,
        telegramUserId: target.userId,
        username: target.username,
        firstName: target.firstName,
        isApproved: true,
        approvedByUserId: actorIdStr,
        approvedByUsername: msg.from?.username || null,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [groupApprovals.groupId, groupApprovals.telegramUserId],
        set: {
          isApproved: true,
          username: target.username,
          firstName: target.firstName,
          approvedByUserId: actorIdStr,
          approvedByUsername: msg.from?.username || null,
          updatedAt: new Date(),
        },
      });

    await logModerationAction({
      groupId: group.id,
      telegramChatId: chatIdStr,
      action: 'trusted_added',
      targetTelegramId: target.userId,
      targetName: target.firstName,
      actorTelegramId: actorIdStr,
      actorName,
      reason: 'Granted trusted protection exemption',
    });

    return await replyCard(
      formatKawaiiBox(
        'TRUSTED MEMBER ADDED',
        [
          `💎 <b>Member:</b> ${escapeHtml(target.firstName)} (<code>${escapeHtml(target.userId)}</code>)`,
          `🛡️ <b>Status:</b> Exempt from Anti-Spam, Anti-Link, Media Shield &amp; Auto-Mod`,
          `👑 <b>Granted By:</b> ${escapeHtml(actorName)}`,
        ],
        'TRUSTED 💎'
      ),
      'trusted_added'
    );
  }

  if (cmd === 'untrusted') {
    const perm = await requireAdminCheck();
    if (!perm.ok) return perm.result;

    const target = await resolveTargetMember({
      message: msg,
      groupId: group.id,
      args: params.args,
    });
    if (!target) {
      return await replyCard(
        formatKawaiiBox('UNTRUSTED USAGE', [
          `💡 Reply to a member with <code>/untrusted</code> or pass <code>/untrusted &lt;user_id|@username&gt;</code>.`,
        ]),
        'untrusted_usage'
      );
    }

    await db
      .update(groupApprovals)
      .set({ isApproved: false, updatedAt: new Date() })
      .where(and(eq(groupApprovals.groupId, group.id), eq(groupApprovals.telegramUserId, target.userId)));

    await logModerationAction({
      groupId: group.id,
      telegramChatId: chatIdStr,
      action: 'trusted_removed',
      targetTelegramId: target.userId,
      targetName: target.firstName,
      actorTelegramId: actorIdStr,
      actorName,
      reason: 'Revoked trusted protection exemption',
    });

    return await replyCard(
      formatKawaiiBox(
        'TRUSTED STATUS REVOKED',
        [
          `👤 <b>Member:</b> ${escapeHtml(target.firstName)} (<code>${escapeHtml(target.userId)}</code>)`,
          `🛡️ <b>Status:</b> Standard protection rules now apply.`,
        ],
        'REVOKED'
      ),
      'trusted_removed'
    );
  }

  if (cmd === 'trustedlist') {
    const rows = await db
      .select()
      .from(groupApprovals)
      .where(and(eq(groupApprovals.groupId, group.id), eq(groupApprovals.isApproved, true)))
      .orderBy(desc(groupApprovals.updatedAt))
      .limit(50);

    return await replyCard(
      formatKawaiiBox(
        'TRUSTED MEMBERS LIST',
        [
          `🏷️ <b>Group:</b> ${escapeHtml(group.title)}`,
          rows.length === 0
            ? `ℹ️ No trusted members yet. Admins can add via <code>/trusted (reply|user_id)</code>.`
            : rows
                .map(
                  (r, i) =>
                    `${i + 1}. <b>${escapeHtml(r.firstName)}</b>${r.username ? ` (@${escapeHtml(r.username)})` : ''} — <code>${escapeHtml(r.telegramUserId)}</code>`
                )
                .join('\n'),
        ],
        `${rows.length} TRUSTED 💎`
      ),
      'trustedlist_viewed'
    );
  }

  // ================================================================
  // 8. REAL DB-BACKED PROTECTION STATISTICS
  // (/protectionstats, /modstats, /violations, /mywarnings, /topviolations)
  // ================================================================
  if (cmd === 'protectionstats' || cmd === 'modstats') {
    const since24h = new Date(Date.now() - 24 * 3600_000);
    const since7d = new Date(Date.now() - 7 * 24 * 3600_000);

    const [[totalLogs], [logs24h], [logs7d], [activeWarns], [totalWarns], byAction] =
      await Promise.all([
        db
          .select({ cnt: sql<number>`count(*)::int` })
          .from(moderationLogs)
          .where(eq(moderationLogs.telegramChatId, chatIdStr)),
        db
          .select({ cnt: sql<number>`count(*)::int` })
          .from(moderationLogs)
          .where(and(eq(moderationLogs.telegramChatId, chatIdStr), gte(moderationLogs.createdAt, since24h))),
        db
          .select({ cnt: sql<number>`count(*)::int` })
          .from(moderationLogs)
          .where(and(eq(moderationLogs.telegramChatId, chatIdStr), gte(moderationLogs.createdAt, since7d))),
        db
          .select({ cnt: sql<number>`count(*)::int` })
          .from(groupWarnings)
          .where(and(eq(groupWarnings.groupId, group.id), eq(groupWarnings.isActive, true))),
        db
          .select({ cnt: sql<number>`count(*)::int` })
          .from(groupWarnings)
          .where(eq(groupWarnings.groupId, group.id)),
        db
          .select({
            action: moderationLogs.action,
            cnt: sql<number>`count(*)::int`,
          })
          .from(moderationLogs)
          .where(eq(moderationLogs.telegramChatId, chatIdStr))
          .groupBy(moderationLogs.action)
          .orderBy(desc(sql`count(*)`))
          .limit(8),
      ]);

    const breakdownLines =
      byAction.length > 0
        ? byAction.map((b) => `• <code>${escapeHtml(b.action)}</code>: <b>${b.cnt}</b>`)
        : ['<i>No recorded actions in database yet.</i>'];

    return await replyCard(
      formatKawaiiBox(
        cmd === 'protectionstats' ? 'PROTECTION STATISTICS' : 'MODERATION STATISTICS',
        [
          `🏷️ <b>Group:</b> ${escapeHtml(group.title)}`,
          `📊 <b>Actions (24h / 7d / All-Time):</b> <b>${logs24h?.cnt ?? 0}</b> / <b>${logs7d?.cnt ?? 0}</b> / <b>${totalLogs?.cnt ?? 0}</b>`,
          `⚠️ <b>Warnings (Active / Historical):</b> <b>${activeWarns?.cnt ?? 0}</b> / <b>${totalWarns?.cnt ?? 0}</b>`,
          '',
          `📌 <b>Top Recorded Events (Live DB):</b>`,
          ...breakdownLines,
        ],
        'LIVE POSTGRESQL STATS 📊'
      ),
      `${cmd}_viewed`
    );
  }

  if (cmd === 'violations') {
    const recent = await db
      .select()
      .from(moderationLogs)
      .where(
        and(
          eq(moderationLogs.telegramChatId, chatIdStr),
          sql`${moderationLogs.targetTelegramId} IS NOT NULL`
        )
      )
      .orderBy(desc(moderationLogs.createdAt))
      .limit(12);

    return await replyCard(
      formatKawaiiBox(
        'RECENT GROUP VIOLATIONS',
        [
          `🏷️ <b>Group:</b> ${escapeHtml(group.title)}`,
          recent.length === 0
            ? `✨ No member violations recorded in the database for this group yet.`
            : recent
                .map((r, i) => {
                  const ts = r.createdAt.toISOString().replace('T', ' ').slice(5, 16);
                  return `${i + 1}. <b>${escapeHtml(r.targetName || r.targetTelegramId || 'Member')}</b> — <code>${escapeHtml(r.action)}</code> (${ts})`;
                })
                .join('\n'),
        ],
        `${recent.length} EVENTS`
      ),
      'violations_viewed'
    );
  }

  if (cmd === 'mywarnings') {
    if (!actorIdStr) {
      return await replyCard(
        formatKawaiiBox('MY WARNINGS', [`⚠️ Could not identify your Telegram user ID.`]),
        'mywarnings_no_user'
      );
    }

    const [warns, cfg] = await Promise.all([
      db
        .select()
        .from(groupWarnings)
        .where(
          and(
            eq(groupWarnings.groupId, group.id),
            eq(groupWarnings.targetTelegramUserId, actorIdStr),
            eq(groupWarnings.isActive, true)
          )
        )
        .orderBy(desc(groupWarnings.createdAt))
        .limit(10),
      getGroupProtectionConfig(chatIdStr),
    ]);

    return await replyCard(
      formatKawaiiBox(
        'YOUR ACTIVE WARNINGS',
        [
          `👤 <b>Member:</b> ${escapeHtml(actorName)}`,
          `🏷️ <b>Group:</b> ${escapeHtml(group.title)}`,
          `⚠️ <b>Active Warnings:</b> <b>${warns.length}</b> / <b>${cfg.automodWarnLimit}</b>`,
          warns.length === 0
            ? `✨ Clean record! You have 0 active warnings in this group.`
            : warns
                .map(
                  (w, i) =>
                    `${i + 1}. ${escapeHtml(w.reason)} <i>(${w.createdAt.toISOString().slice(0, 10)})</i>`
                )
                .join('\n'),
        ],
        warns.length === 0 ? 'CLEAN ✨' : `${warns.length} WARNS ⚠️`
      ),
      'mywarnings_viewed'
    );
  }

  if (cmd === 'topviolations') {
    const topUsers = await db
      .select({
        targetTelegramId: moderationLogs.targetTelegramId,
        targetName: sql<string>`MAX(${moderationLogs.targetName})`,
        cnt: sql<number>`count(*)::int`,
      })
      .from(moderationLogs)
      .where(
        and(
          eq(moderationLogs.telegramChatId, chatIdStr),
          sql`${moderationLogs.targetTelegramId} IS NOT NULL`,
          sql`${moderationLogs.action} IN ('anti_spam_repeat', 'anti_flood', 'anti_flood_delete', 'clean_links', 'anti_link', 'blocked_domain', 'badword_filter', 'lock_media', 'lock_photos', 'lock_videos', 'lock_documents', 'lock_stickers', 'warn', 'mute', 'ban')`
        )
      )
      .groupBy(moderationLogs.targetTelegramId)
      .orderBy(desc(sql`count(*)`))
      .limit(10);

    return await replyCard(
      formatKawaiiBox(
        'TOP VIOLATIONS LEADERBOARD',
        [
          `🏷️ <b>Group:</b> ${escapeHtml(group.title)}`,
          topUsers.length === 0
            ? `✨ Zero violation records found in the database for this group.`
            : topUsers
                .map(
                  (u, i) =>
                    `${i + 1}. <b>${escapeHtml(u.targetName || u.targetTelegramId || 'Member')}</b> (<code>${escapeHtml(u.targetTelegramId || '')}</code>) — <b>${u.cnt}</b> violation(s)`
                )
                .join('\n'),
        ],
        'LIVE DB RANKING 📊'
      ),
      'topviolations_viewed'
    );
  }

  return { handled: false, failed: false, reason: 'unhandled_protection_command', command: cmd };
}

export async function isSenderExemptFromGroupProtection(params: {
  groupId: number;
  chatId: string;
  userId: number;
  senderChatId?: number | string;
}): Promise<boolean> {
  if (
    params.userId === 1087968824 &&
    params.senderChatId !== undefined &&
    String(params.senderChatId) === params.chatId
  ) {
    return true;
  }
  const auth = await isAuthorizedTelegramAdmin(params.userId);
  if (auth.authorized) return true;

  const approved = await isUserApprovedInGroup(params.chatId, params.userId);
  if (approved) return true;

  const adminCheck = await isTelegramChatAdministrator(params.chatId, params.userId);
  return adminCheck.isAdmin;
}
