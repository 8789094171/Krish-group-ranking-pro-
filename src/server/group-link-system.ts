import crypto from 'crypto';
import type { Express } from 'express';
import { and, desc, eq, ilike, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.ts';
import {
  groupLinks,
  groups,
  inviteStatistics,
  inviteTracking,
  linkActivityLogs,
  referralPoints,
} from '../db/schema.ts';
import { optionalAuth, requireAuth, type AuthRequest } from '../middleware/auth.ts';
import type { GroupLinkMirrorPayload } from '../lib/firestore-group-links.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import { isAuthorizedTelegramAdmin } from './broadcast.ts';
import type { BroadcastCommandMessage, TelegramCallbackQuery } from './broadcast-commands.ts';
import { generateStyledQrCode, type QrTheme } from './group-systems-expansion.ts';
import { createRateLimiter } from './platform-routes.ts';
import { getActiveBotContext } from './bot-context.ts';
import { getGroupProtectionConfig } from './advanced-protection-system.ts';
import {
  answerTelegramCallbackQuery,
  createTelegramChatInviteLink,
  editTelegramChatInviteLink,
  editTelegramMessageText,
  exportTelegramChatInviteLink,
  getTelegramChatMember,
  revokeTelegramChatInviteLink,
  sendTelegramMessage,
  sendTelegramPhoto,
  verifyAndFetchTelegramGroup,
  type TelegramChatInviteLink,
} from './telegram.ts';

// ============================================================
// KRISH GROUP RANKING PRO — ADVANCED GROUP LINK SYSTEM
// ============================================================

export const GROUP_LINK_COMMAND_LIST = [
  'link',
  'setlink',
  'linkinfo',
  'linkrefresh',
  'linkrevoke',
  'linkstats',
  'linkqr',
  'linklist',
  'linkhelp',
] as const;

export const GROUP_LINK_COMMAND_NAMES: ReadonlySet<string> = new Set(GROUP_LINK_COMMAND_LIST);

const POINTS_PER_REFERRAL = 10;
const UNAUTHORIZED_ALERT_COOLDOWN_MS = 60_000;
const recentUnauthorizedAlertMap = new Map<string, number>();

type GroupRow = typeof groups.$inferSelect;
type GroupLinkRow = typeof groupLinks.$inferSelect;

export interface GroupLinkCommandParams {
  updateId: number;
  command: string;
  rawArgsText: string;
  args: string[];
  message: BroadcastCommandMessage;
  ensureGroupRegistered: (chatId: string) => Promise<GroupRow | null>;
}

export interface GroupLinkCommandResult {
  handled: boolean;
  failed?: boolean;
  reason: string;
  command: string;
  replyMessageId?: number;
}

function getUtcPeriodKeys(date: Date = new Date()): {
  dailyKey: string;
  weeklyKey: string;
  monthlyKey: string;
} {
  const utcYear = date.getUTCFullYear();
  const utcMonth = String(date.getUTCMonth() + 1).padStart(2, '0');
  const utcDay = String(date.getUTCDate()).padStart(2, '0');
  const dailyKey = `${utcYear}-${utcMonth}-${utcDay}`;
  const monthlyKey = `${utcYear}-${utcMonth}`;

  const tmp = new Date(Date.UTC(utcYear, date.getUTCMonth(), date.getUTCDate()));
  const dayNum = tmp.getUTCDay() || 7;
  tmp.setUTCDate(tmp.getUTCDate() + 4 - dayNum);
  const weekYear = tmp.getUTCFullYear();
  const yearStart = new Date(Date.UTC(weekYear, 0, 1));
  const weekNo = Math.ceil(((tmp.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  const weeklyKey = `${weekYear}-W${String(weekNo).padStart(2, '0')}`;

  return { dailyKey, weeklyKey, monthlyKey };
}

export function extractInviteHash(inviteUrl: string): string {
  const clean = inviteUrl.trim();
  const plusMatch = clean.match(/(?:https?:\/\/)?(?:t\.me|telegram\.me)\/\+([A-Za-z0-9_-]+)/i);
  if (plusMatch?.[1]) return plusMatch[1];

  const joinchatMatch = clean.match(
    /(?:https?:\/\/)?(?:t\.me|telegram\.me)\/joinchat\/([A-Za-z0-9_-]+)/i
  );
  if (joinchatMatch?.[1]) return joinchatMatch[1];

  const publicMatch = clean.match(/(?:https?:\/\/)?(?:t\.me|telegram\.me)\/([A-Za-z0-9_]{5,32})(?:[/?#]|$)/i);
  if (publicMatch?.[1]) return `pub_${publicMatch[1].toLowerCase()}`;

  return crypto.createHash('sha256').update(clean).digest('hex').slice(0, 16);
}

export function normalizeTelegramInviteUrl(raw: string): string | null {
  const trimmed = raw.trim();
  const fullMatch = trimmed.match(
    /^(?:https?:\/\/)?(?:t\.me|telegram\.me)\/(\+[A-Za-z0-9_-]{6,64}|joinchat\/[A-Za-z0-9_-]{6,64}|[A-Za-z][A-Za-z0-9_]{4,31})$/i
  );
  if (!fullMatch) return null;
  return `https://t.me/${fullMatch[1]}`;
}

export function maskInviteUrl(url: string): string {
  const clean = url.trim();
  const plusMatch = clean.match(/^(https?:\/\/t\.me\/\+)([A-Za-z0-9_-]+)$/i);
  if (plusMatch) {
    const hash = plusMatch[2];
    const prefix = hash.slice(0, Math.min(4, hash.length));
    return `${plusMatch[1]}${prefix}••••••`;
  }
  return 'https://t.me/+••••(Private Admin Link)';
}

function formatIsoShort(date: Date | string | null | undefined): string {
  if (!date) return 'Never';
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return 'Never';
  return `${d.toISOString().replace('T', ' ').slice(0, 16)} UTC`;
}

function formatUserLabel(user: {
  id?: number | string | null;
  first_name?: string | null;
  last_name?: string | null;
  username?: string | null;
}): string {
  const full = [user.first_name, user.last_name].filter(Boolean).join(' ').trim();
  if (user.username) {
    return full ? `${full} (@${user.username.replace(/^@+/, '')})` : `@${user.username.replace(/^@+/, '')}`;
  }
  return full || (user.id ? `User ${user.id}` : 'Unknown User');
}

async function logLinkActivity(params: {
  groupId?: number | null;
  telegramChatId: string;
  groupTitle?: string;
  action: string;
  actorTelegramId?: string | number | null;
  actorName?: string;
  targetLink?: string | null;
  details?: Record<string, unknown>;
}): Promise<void> {
  try {
    await db.insert(linkActivityLogs).values({
      groupId: params.groupId ?? null,
      telegramChatId: params.telegramChatId,
      groupTitle: params.groupTitle || '',
      action: params.action,
      actorTelegramId: params.actorTelegramId ? String(params.actorTelegramId) : null,
      actorName: params.actorName || 'System',
      targetLink: params.targetLink || null,
      detailsJson: params.details || {},
    });
  } catch (err) {
    console.warn('[GroupLinkSystem] Activity log write skipped:', err);
  }
}

async function resolveGroupForCommand(params: {
  message: BroadcastCommandMessage;
  args: string[];
  ensureGroupRegistered: (chatId: string) => Promise<GroupRow | null>;
}): Promise<{ group: GroupRow | null; error?: string }> {
  const isGroup =
    params.message.chat.type === 'group' || params.message.chat.type === 'supergroup';
  if (isGroup) {
    const chatId = String(params.message.chat.id);
    const group = await params.ensureGroupRegistered(chatId);
    if (!group) {
      return {
        group: null,
        error: 'This group is not registered yet. Promote the bot to admin or use /activate in the group.',
      };
    }
    return { group };
  }

  // Direct message lookup: explicit argument (@username / -100... / numeric id) or latest active group
  const candidate = params.args.find((a) => /^(-?\d+|@[A-Za-z0-9_]{3,})$/.test(a));
  if (candidate) {
    if (candidate.startsWith('@')) {
      const uname = candidate.slice(1).toLowerCase();
      const [found] = await db
        .select()
        .from(groups)
        .where(and(eq(groups.isActive, true), ilike(groups.username, uname)))
        .limit(1);
      if (found) return { group: found };
    } else if (/^-\d+$/.test(candidate)) {
      const [found] = await db
        .select()
        .from(groups)
        .where(and(eq(groups.isActive, true), eq(groups.telegramChatId, candidate)))
        .limit(1);
      if (found) return { group: found };
    } else if (/^\d+$/.test(candidate)) {
      const [found] = await db
        .select()
        .from(groups)
        .where(and(eq(groups.isActive, true), eq(groups.id, Number(candidate))))
        .limit(1);
      if (found) return { group: found };
    }
    return {
      group: null,
      error: `Could not find an active group matching "${candidate}".`,
    };
  }

  const [latestGroup] = await db
    .select()
    .from(groups)
    .where(eq(groups.isActive, true))
    .orderBy(desc(groups.allTimeScore), desc(groups.id))
    .limit(1);

  if (!latestGroup) {
    return {
      group: null,
      error: 'No active registered groups found yet. Add the bot as an admin to your Telegram group first.',
    };
  }
  return { group: latestGroup };
}

export async function checkGroupLinkPermission(params: {
  telegramChatId: string;
  userId?: number | string | null;
  username?: string | null;
  ownerOnly?: boolean;
}): Promise<{
  allowed: boolean;
  isOwner: boolean;
  isPlatformAdmin: boolean;
  isGroupAdmin: boolean;
  status: string;
  reason?: string;
}> {
  if (!params.userId) {
    return {
      allowed: false,
      isOwner: false,
      isPlatformAdmin: false,
      isGroupAdmin: false,
      status: 'unknown',
      reason: 'Unable to identify Telegram user.',
    };
  }

  const platformAdmin = await isAuthorizedTelegramAdmin(params.userId, params.username);
  if (platformAdmin.authorized) {
    return {
      allowed: true,
      isOwner: true,
      isPlatformAdmin: true,
      isGroupAdmin: true,
      status: 'platform_admin',
    };
  }

  const activeCtx = getActiveBotContext();
  if (activeCtx?.dryRunCapture) {
    const simulatedStatus = activeCtx.dryRunCapture.simulatedMemberStatus || 'member';
    const isOwner = simulatedStatus === 'creator';
    const isGroupAdmin = simulatedStatus === 'creator' || simulatedStatus === 'administrator';
    const allowed = params.ownerOnly ? isOwner : isGroupAdmin;
    return {
      allowed,
      isOwner,
      isPlatformAdmin: false,
      isGroupAdmin,
      status: simulatedStatus,
      reason: allowed
        ? undefined
        : params.ownerOnly
          ? 'Owner (group creator) or Platform Owner permission is required for this sensitive operation.'
          : 'Group administrator permission is required to manage group invite links.',
    };
  }

  const member = await getTelegramChatMember(params.telegramChatId, params.userId);
  if (!member.ok) {
    return {
      allowed: false,
      isOwner: false,
      isPlatformAdmin: false,
      isGroupAdmin: false,
      status: 'unknown',
      reason: member.error || 'Could not verify group administrator permissions.',
    };
  }

  const status = member.member.status;
  const isOwner = status === 'creator';
  const isGroupAdmin = status === 'creator' || status === 'administrator';

  if (params.ownerOnly) {
    return {
      allowed: isOwner,
      isOwner,
      isPlatformAdmin: false,
      isGroupAdmin,
      status,
      reason: isOwner
        ? undefined
        : 'Owner (group creator) or Platform Owner permission is required for this sensitive operation.',
    };
  }

  return {
    allowed: isGroupAdmin,
    isOwner,
    isPlatformAdmin: false,
    isGroupAdmin,
    status,
    reason: isGroupAdmin
      ? undefined
      : 'Group administrator permission is required to manage group invite links.',
  };
}

async function expireStaleLinksForGroup(telegramChatId: string): Promise<void> {
  const now = new Date();
  const activeRows = await db
    .select()
    .from(groupLinks)
    .where(and(eq(groupLinks.telegramChatId, telegramChatId), eq(groupLinks.status, 'active')));

  for (const row of activeRows) {
    const expiredByDate = row.expireDate ? row.expireDate.getTime() <= now.getTime() : false;
    const exhaustedByLimit = row.memberLimit > 0 && row.usageCount >= row.memberLimit;
    if (expiredByDate || exhaustedByLimit) {
      await db
        .update(groupLinks)
        .set({ status: 'expired', updatedAt: now })
        .where(eq(groupLinks.id, row.id));
      await logLinkActivity({
        groupId: row.groupId,
        telegramChatId,
        groupTitle: row.groupTitle,
        action: 'link_expired_detected',
        actorName: 'Security Scanner',
        targetLink: row.inviteLink,
        details: { expiredByDate, exhaustedByLimit, usageCount: row.usageCount, memberLimit: row.memberLimit },
      });
    }
  }
}

async function upsertInviteLinkRow(params: {
  group: GroupRow;
  inviteLink: string;
  name?: string;
  creatorTelegramId?: string | number | null;
  creatorUsername?: string | null;
  creatorName?: string;
  isPrimary?: boolean;
  isCustom?: boolean;
  isPrivate?: boolean;
  createsJoinRequest?: boolean;
  expireDate?: number | Date | null;
  memberLimit?: number | null;
  pendingJoinRequestCount?: number | null;
  status?: 'active' | 'revoked' | 'expired';
}): Promise<GroupLinkRow> {
  const linkHash = extractInviteHash(params.inviteLink);
  const now = new Date();
  const expireAt =
    params.expireDate instanceof Date
      ? params.expireDate
      : typeof params.expireDate === 'number' && params.expireDate > 0
        ? new Date(params.expireDate * 1000)
        : null;

  const [existing] = await db
    .select()
    .from(groupLinks)
    .where(
      and(
        eq(groupLinks.telegramChatId, params.group.telegramChatId),
        eq(groupLinks.linkHash, linkHash)
      )
    )
    .limit(1);

  if (existing) {
    const [updated] = await db
      .update(groupLinks)
      .set({
        groupId: params.group.id,
        groupTitle: params.group.title,
        inviteLink: params.inviteLink,
        name: params.name !== undefined ? params.name : existing.name,
        isPrimary: params.isPrimary !== undefined ? params.isPrimary : existing.isPrimary,
        isCustom: params.isCustom !== undefined ? params.isCustom : existing.isCustom,
        isPrivate: params.isPrivate !== undefined ? params.isPrivate : existing.isPrivate,
        createsJoinRequest:
          params.createsJoinRequest !== undefined
            ? params.createsJoinRequest
            : existing.createsJoinRequest,
        expireDate: expireAt !== null ? expireAt : existing.expireDate,
        memberLimit:
          typeof params.memberLimit === 'number' ? params.memberLimit : existing.memberLimit,
        pendingJoinRequestCount:
          typeof params.pendingJoinRequestCount === 'number'
            ? params.pendingJoinRequestCount
            : existing.pendingJoinRequestCount,
        status: params.status || existing.status,
        updatedAt: now,
      })
      .where(eq(groupLinks.id, existing.id))
      .returning();
    return updated;
  }

  const [inserted] = await db
    .insert(groupLinks)
    .values({
      groupId: params.group.id,
      telegramChatId: params.group.telegramChatId,
      groupTitle: params.group.title,
      inviteLink: params.inviteLink,
      linkHash,
      name: params.name || (params.isPrimary ? 'Primary Group Link' : 'Tracked Invite Link'),
      creatorTelegramId: params.creatorTelegramId ? String(params.creatorTelegramId) : '',
      creatorUsername: params.creatorUsername || null,
      creatorName: params.creatorName || 'Group Admin',
      isPrimary: Boolean(params.isPrimary),
      isCustom: Boolean(params.isCustom),
      isPrivate: Boolean(params.isPrivate),
      createsJoinRequest: Boolean(params.createsJoinRequest),
      expireDate: expireAt,
      memberLimit: params.memberLimit ? Math.max(0, Math.floor(params.memberLimit)) : 0,
      usageCount: 0,
      pendingJoinRequestCount: params.pendingJoinRequestCount || 0,
      status: params.status || 'active',
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  return inserted;
}

export async function createOrSyncManagedGroupLink(params: {
  group: GroupRow;
  actorTelegramId?: string | number | null;
  actorUsername?: string | null;
  actorName?: string;
  name?: string;
  expireDate?: number;
  memberLimit?: number;
  createsJoinRequest?: boolean;
  isPrivate?: boolean;
  forceNew?: boolean;
}): Promise<{ ok: true; linkRow: GroupLinkRow; createdFresh: boolean } | { ok: false; error: string }> {
  await expireStaleLinksForGroup(params.group.telegramChatId);

  if (!params.forceNew) {
    const [existingActive] = await db
      .select()
      .from(groupLinks)
      .where(
        and(
          eq(groupLinks.telegramChatId, params.group.telegramChatId),
          eq(groupLinks.status, 'active')
        )
      )
      .orderBy(desc(groupLinks.isPrimary), desc(groupLinks.createdAt))
      .limit(1);

    if (existingActive) {
      return { ok: true, linkRow: existingActive, createdFresh: false };
    }
  }

  // Generate via Telegram Bot API createChatInviteLink first
  const tgCreated = await createTelegramChatInviteLink({
    chatId: params.group.telegramChatId,
    name: params.name || 'KRISH PRO Tracked Link',
    expireDate: params.expireDate,
    memberLimit: params.memberLimit,
    createsJoinRequest: params.createsJoinRequest,
  });

  if (tgCreated.ok) {
    const il = tgCreated.inviteLink;
    const saved = await upsertInviteLinkRow({
      group: params.group,
      inviteLink: il.invite_link,
      name: il.name || params.name || 'KRISH PRO Tracked Link',
      creatorTelegramId: params.actorTelegramId || il.creator?.id,
      creatorUsername: params.actorUsername || il.creator?.username,
      creatorName: params.actorName || il.creator?.first_name || 'Bot Admin',
      isPrimary: il.is_primary,
      isCustom: false,
      isPrivate: Boolean(params.isPrivate),
      createsJoinRequest: il.creates_join_request,
      expireDate: il.expire_date ?? null,
      memberLimit: il.member_limit ?? 0,
      pendingJoinRequestCount: il.pending_join_request_count ?? 0,
      status: il.is_revoked ? 'revoked' : 'active',
    });

    await logLinkActivity({
      groupId: params.group.id,
      telegramChatId: params.group.telegramChatId,
      groupTitle: params.group.title,
      action: 'link_created',
      actorTelegramId: params.actorTelegramId,
      actorName: params.actorName || 'Admin',
      targetLink: saved.inviteLink,
      details: { linkHash: saved.linkHash, isPrivate: saved.isPrivate },
    });

    return { ok: true, linkRow: saved, createdFresh: true };
  }

  // Fallback to exportChatInviteLink or group public username if forceNew is false
  if (!params.forceNew) {
    const exported = await exportTelegramChatInviteLink({
      chatId: params.group.telegramChatId,
    });
    if (exported.ok) {
      const saved = await upsertInviteLinkRow({
        group: params.group,
        inviteLink: exported.inviteLink,
        name: 'Primary Group Link',
        creatorTelegramId: params.actorTelegramId,
        creatorUsername: params.actorUsername,
        creatorName: params.actorName || 'Group Primary',
        isPrimary: true,
        isPrivate: Boolean(params.isPrivate),
        status: 'active',
      });
      await logLinkActivity({
        groupId: params.group.id,
        telegramChatId: params.group.telegramChatId,
        groupTitle: params.group.title,
        action: 'primary_link_exported',
        actorTelegramId: params.actorTelegramId,
        actorName: params.actorName || 'Admin',
        targetLink: saved.inviteLink,
      });
      return { ok: true, linkRow: saved, createdFresh: true };
    }

    if (params.group.username) {
      const publicUrl = `https://t.me/${params.group.username.replace(/^@+/, '')}`;
      const saved = await upsertInviteLinkRow({
        group: params.group,
        inviteLink: publicUrl,
        name: 'Public Group Link',
        creatorTelegramId: params.actorTelegramId,
        creatorName: params.actorName || 'Public Username',
        isPrimary: true,
        status: 'active',
      });
      return { ok: true, linkRow: saved, createdFresh: false };
    }
  }

  return {
    ok: false,
    error: `${tgCreated.error} Make sure the bot is an administrator with "Invite Users via Link" permission.`,
  };
}

export async function getGroupInviteStatsSummary(telegramChatId: string): Promise<{
  totalInvites: number;
  today: number;
  weekly: number;
  monthly: number;
  spamBlockedCount: number;
  activeLinksCount: number;
  topInviters: Array<{
    telegramUserId: string;
    username: string | null;
    displayName: string;
    points: number;
    validInvites: number;
    dailyInvites: number;
    weeklyInvites: number;
    monthlyInvites: number;
  }>;
}> {
  const periods = getUtcPeriodKeys();

  const [statRows, linksCountRow, topRows] = await Promise.all([
    db
      .select()
      .from(inviteStatistics)
      .where(
        and(
          eq(inviteStatistics.telegramChatId, telegramChatId),
          eq(inviteStatistics.scope, 'group')
        )
      ),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(groupLinks)
      .where(and(eq(groupLinks.telegramChatId, telegramChatId), eq(groupLinks.status, 'active'))),
    db
      .select()
      .from(referralPoints)
      .where(eq(referralPoints.telegramChatId, telegramChatId))
      .orderBy(desc(referralPoints.points), desc(referralPoints.validInvites))
      .limit(10),
  ]);

  const allTimeStat = statRows.find(
    (s) => s.periodType === 'all_time' && s.periodKey === 'all_time'
  );
  const dailyStat = statRows.find(
    (s) => s.periodType === 'daily' && s.periodKey === periods.dailyKey
  );
  const weeklyStat = statRows.find(
    (s) => s.periodType === 'weekly' && s.periodKey === periods.weeklyKey
  );
  const monthlyStat = statRows.find(
    (s) => s.periodType === 'monthly' && s.periodKey === periods.monthlyKey
  );

  return {
    totalInvites: allTimeStat?.uniqueInvites ?? 0,
    today: dailyStat?.uniqueInvites ?? 0,
    weekly: weeklyStat?.uniqueInvites ?? 0,
    monthly: monthlyStat?.uniqueInvites ?? 0,
    spamBlockedCount: allTimeStat?.spamBlockedCount ?? 0,
    activeLinksCount: linksCountRow[0]?.count ?? 0,
    topInviters: topRows.map((r) => ({
      telegramUserId: r.telegramUserId,
      username: r.username,
      displayName: r.displayName || r.username || r.telegramUserId,
      points: r.points,
      validInvites: r.validInvites,
      dailyInvites: r.dailyKey === periods.dailyKey ? r.dailyInvites : 0,
      weeklyInvites: r.weeklyKey === periods.weeklyKey ? r.weeklyInvites : 0,
      monthlyInvites: r.monthlyKey === periods.monthlyKey ? r.monthlyInvites : 0,
    })),
  };
}

function buildGroupLinkInlineKeyboard(groupId: number, activeLinkId?: number | null) {
  return {
    inline_keyboard: [
      [
        { text: 'CREATE LINK', callback_data: `gl:create:${groupId}` },
        { text: 'REFRESH LINK', callback_data: `gl:refresh:${groupId}` },
      ],
      [
        { text: 'LINK INFO', callback_data: `gl:info:${groupId}` },
        { text: 'LINK QR', callback_data: `gl:qr:${groupId}` },
      ],
      [
        { text: 'INVITE STATS', callback_data: `gl:stats:${groupId}` },
        { text: 'TOP INVITERS', callback_data: `gl:top:${groupId}` },
      ],
      [
        { text: 'LINK LIST', callback_data: `gl:list:${groupId}` },
        {
          text: 'REVOKE LINK',
          callback_data: `gl:revoke:${groupId}:${activeLinkId || 0}`,
        },
      ],
    ],
  };
}

export async function renderGroupLinkDashboardMessage(params: {
  group: GroupRow;
  linkRow: GroupLinkRow | null;
  viewerIsAdmin: boolean;
}): Promise<{ text: string; replyMarkup: Record<string, unknown> }> {
  const stats = await getGroupInviteStatsSummary(params.group.telegramChatId);

  const displayLink = !params.linkRow
    ? 'No active invite link yet (Admins: tap CREATE LINK)'
    : params.linkRow.isPrivate && !params.viewerIsAdmin
      ? '🔒 Private invite link (Visible to Group Admins only)'
      : params.linkRow.inviteLink;

  const topInvitersBlock =
    stats.topInviters.length === 0
      ? 'No verified referrals recorded yet.'
      : stats.topInviters
          .slice(0, 5)
          .map((inv, idx) => {
            const medal = idx === 0 ? '🥇' : idx === 1 ? '🥈' : idx === 2 ? '🥉' : `${idx + 1}.`;
            const nameText = inv.username
              ? `${escapeHtml(inv.displayName)} (@${escapeHtml(inv.username.replace(/^@+/, ''))})`
              : escapeHtml(inv.displayName);
            return `${medal} ${nameText} — <b>${inv.validInvites}</b> invites · <b>${inv.points} pts</b>`;
          })
          .join('\n');

  const lines = [
    '╭━━━━━━━━━━━━━━━━━━━━╮',
    '🔗 <b>GROUP LINK SYSTEM</b>',
    '╰━━━━━━━━━━━━━━━━━━━━╯',
    '',
    `✦ <b>GROUP:</b> ${escapeHtml(params.group.title)}`,
    `✦ <b>MEMBERS:</b> ${params.group.memberCount.toLocaleString()}`,
    `✦ <b>TOTAL INVITES:</b> ${stats.totalInvites.toLocaleString()}`,
    '',
    '━━━━━━━━━━━━━━━━━━━━',
    '🔗 <b>YOUR GROUP INVITE LINK</b>',
    '',
    params.linkRow && !(params.linkRow.isPrivate && !params.viewerIsAdmin)
      ? `<code>${escapeHtml(displayLink)}</code>`
      : `<i>${escapeHtml(displayLink)}</i>`,
    '',
    '━━━━━━━━━━━━━━━━━━━━',
    '📊 <b>INVITE STATISTICS</b>',
    '',
    `• Today: <b>${stats.today.toLocaleString()}</b>`,
    `• Weekly: <b>${stats.weekly.toLocaleString()}</b>`,
    `• Monthly: <b>${stats.monthly.toLocaleString()}</b>`,
    '',
    '🏆 <b>TOP INVITERS</b>',
    '',
    topInvitersBlock,
    '',
    '━━━━━━━━━━━━━━━━━━━━',
    '⚙️ <b>LINK MANAGEMENT</b>',
    '',
    '[ CREATE LINK ] [ REFRESH LINK ]',
    '[ LINK INFO ] [ LINK QR ]',
    '[ INVITE STATS ] [ TOP INVITERS ]',
    '',
    '╰━━━━━━━━━━━━━━━━━━━━╯',
  ];

  return {
    text: lines.join('\n'),
    replyMarkup: buildGroupLinkInlineKeyboard(params.group.id, params.linkRow?.id ?? null),
  };
}

async function upsertInviteStatisticCounter(params: {
  scope: 'group' | 'link' | 'inviter';
  periodType: 'daily' | 'weekly' | 'monthly' | 'all_time';
  periodKey: string;
  telegramChatId: string;
  linkHash?: string;
  telegramUserId?: string;
  addTotal: number;
  addUnique: number;
  addSpam: number;
}): Promise<void> {
  const lHash = params.linkHash || '';
  const uId = params.telegramUserId || '';
  await db
    .insert(inviteStatistics)
    .values({
      scope: params.scope,
      periodType: params.periodType,
      periodKey: params.periodKey,
      telegramChatId: params.telegramChatId,
      linkHash: lHash,
      telegramUserId: uId,
      totalInvites: params.addTotal,
      uniqueInvites: params.addUnique,
      spamBlockedCount: params.addSpam,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [
        inviteStatistics.scope,
        inviteStatistics.periodType,
        inviteStatistics.periodKey,
        inviteStatistics.telegramChatId,
        inviteStatistics.linkHash,
        inviteStatistics.telegramUserId,
      ],
      set: {
        totalInvites: sql`${inviteStatistics.totalInvites} + ${params.addTotal}`,
        uniqueInvites: sql`${inviteStatistics.uniqueInvites} + ${params.addUnique}`,
        spamBlockedCount: sql`${inviteStatistics.spamBlockedCount} + ${params.addSpam}`,
        updatedAt: new Date(),
      },
    });
}

export async function trackMemberInviteLinkJoin(params: {
  group: GroupRow;
  updateId: number;
  chatMember: {
    date: number;
    from?: { id: number; is_bot?: boolean; first_name?: string; last_name?: string; username?: string };
    new_chat_member: {
      user: { id: number; is_bot?: boolean; first_name?: string; last_name?: string; username?: string };
    };
    invite_link?: TelegramChatInviteLink;
    via_chat_folder_invite_link?: boolean;
  };
}): Promise<{ tracked: boolean; isSpam: boolean; reason: string }> {
  const invitedUser = params.chatMember.new_chat_member.user;
  if (!invitedUser || invitedUser.is_bot) {
    return { tracked: false, isSpam: false, reason: 'bot_ignored' };
  }

  const tgInvite = params.chatMember.invite_link;
  if (!tgInvite?.invite_link) {
    return { tracked: false, isSpam: false, reason: 'no_invite_link_in_update' };
  }

  const eventTime = new Date((params.chatMember.date || Math.floor(Date.now() / 1000)) * 1000);
  const periods = getUtcPeriodKeys(eventTime);
  const chatId = params.group.telegramChatId;
  const invitedUserId = String(invitedUser.id);
  const invitedUsername = invitedUser.username ? invitedUser.username.replace(/^@+/, '') : null;
  const invitedName = formatUserLabel(invitedUser);

  const dedupKey = `join:${params.updateId}:${chatId}:${invitedUserId}`;
  const existingDedup = await db
    .select({ id: inviteTracking.id })
    .from(inviteTracking)
    .where(eq(inviteTracking.dedupKey, dedupKey))
    .limit(1);
  if (existingDedup.length > 0) {
    return { tracked: false, isSpam: false, reason: 'duplicate_update_deduped' };
  }

  // Detect expired or revoked link reported on join
  const nowSec = Math.floor(Date.now() / 1000);
  const isExpiredOrRevoked =
    Boolean(tgInvite.is_revoked) ||
    (typeof tgInvite.expire_date === 'number' && tgInvite.expire_date > 0 && tgInvite.expire_date <= nowSec);

  // Attribute inviter (prefer link creator, else actor `cm.from`)
  const inviterRaw = tgInvite.creator || params.chatMember.from;
  const inviterTelegramId = inviterRaw?.id ? String(inviterRaw.id) : '';
  const inviterUsername = inviterRaw?.username ? inviterRaw.username.replace(/^@+/, '') : null;
  const inviterName = inviterRaw ? formatUserLabel(inviterRaw) : 'Group Invite Link';

  const linkRow = await upsertInviteLinkRow({
    group: params.group,
    inviteLink: tgInvite.invite_link,
    name: tgInvite.name || (tgInvite.is_primary ? 'Primary Group Link' : 'Tracked Invite Link'),
    creatorTelegramId: inviterTelegramId,
    creatorUsername: inviterUsername,
    creatorName: inviterName,
    isPrimary: tgInvite.is_primary,
    createsJoinRequest: tgInvite.creates_join_request,
    expireDate: tgInvite.expire_date ?? null,
    memberLimit: tgInvite.member_limit ?? 0,
    pendingJoinRequestCount: tgInvite.pending_join_request_count ?? 0,
    status: tgInvite.is_revoked ? 'revoked' : isExpiredOrRevoked ? 'expired' : 'active',
  });

  if (isExpiredOrRevoked) {
    await logLinkActivity({
      groupId: params.group.id,
      telegramChatId: chatId,
      groupTitle: params.group.title,
      action: tgInvite.is_revoked ? 'revoked_link_detected' : 'expired_link_detected',
      actorTelegramId: inviterTelegramId || null,
      actorName: inviterName,
      targetLink: linkRow.inviteLink,
      details: { invitedUserId, linkHash: linkRow.linkHash },
    });
  }

  // Anti-spam check 1: self-invite
  const isSelfInvite = Boolean(inviterTelegramId && inviterTelegramId === invitedUserId);
  // Anti-spam check 2: duplicate referral / rejoin cycling in the same group
  const priorValidJoin = await db
    .select({ id: inviteTracking.id })
    .from(inviteTracking)
    .where(
      and(
        eq(inviteTracking.telegramChatId, chatId),
        eq(inviteTracking.invitedUserId, invitedUserId),
        eq(inviteTracking.isDuplicateOrSpam, false),
        eq(inviteTracking.eventType, 'invite_join')
      )
    )
    .limit(1);

  const isDuplicateRejoin = priorValidJoin.length > 0;
  const isSpam = isSelfInvite || isDuplicateRejoin;
  const spamReason = isSelfInvite
    ? 'self_invite_blocked'
    : isDuplicateRejoin
      ? 'rejoin_cycling_blocked'
      : null;

  const pointsAwarded = isSpam ? 0 : POINTS_PER_REFERRAL;

  await db
    .insert(inviteTracking)
    .values({
      dedupKey,
      groupId: params.group.id,
      telegramChatId: chatId,
      groupTitle: params.group.title,
      inviteLinkId: linkRow.id,
      inviteLink: linkRow.inviteLink,
      linkHash: linkRow.linkHash,
      linkName: linkRow.name,
      inviterTelegramId,
      inviterUsername,
      inviterName,
      invitedUserId,
      invitedUsername,
      invitedName,
      eventType: 'invite_join',
      isDuplicateOrSpam: isSpam,
      spamReason,
      pointsAwarded,
      eventDate: periods.dailyKey,
      eventWeek: periods.weeklyKey,
      eventMonth: periods.monthlyKey,
      joinedAt: eventTime,
    })
    .onConflictDoNothing({ target: inviteTracking.dedupKey });

  // Update group & link period statistics
  const addUnique = isSpam ? 0 : 1;
  const addSpam = isSpam ? 1 : 0;

  await Promise.all([
    upsertInviteStatisticCounter({
      scope: 'group',
      periodType: 'daily',
      periodKey: periods.dailyKey,
      telegramChatId: chatId,
      addTotal: 1,
      addUnique,
      addSpam,
    }),
    upsertInviteStatisticCounter({
      scope: 'group',
      periodType: 'weekly',
      periodKey: periods.weeklyKey,
      telegramChatId: chatId,
      addTotal: 1,
      addUnique,
      addSpam,
    }),
    upsertInviteStatisticCounter({
      scope: 'group',
      periodType: 'monthly',
      periodKey: periods.monthlyKey,
      telegramChatId: chatId,
      addTotal: 1,
      addUnique,
      addSpam,
    }),
    upsertInviteStatisticCounter({
      scope: 'group',
      periodType: 'all_time',
      periodKey: 'all_time',
      telegramChatId: chatId,
      addTotal: 1,
      addUnique,
      addSpam,
    }),
    upsertInviteStatisticCounter({
      scope: 'link',
      periodType: 'all_time',
      periodKey: 'all_time',
      telegramChatId: chatId,
      linkHash: linkRow.linkHash,
      addTotal: 1,
      addUnique,
      addSpam,
    }),
  ]);

  if (!isSpam) {
    await db
      .update(groupLinks)
      .set({
        usageCount: sql`${groupLinks.usageCount} + 1`,
        updatedAt: new Date(),
      })
      .where(eq(groupLinks.id, linkRow.id));
  }

  // Update referral_points for real human/bot inviter
  if (inviterTelegramId) {
    const [existingRef] = await db
      .select()
      .from(referralPoints)
      .where(
        and(
          eq(referralPoints.telegramChatId, chatId),
          eq(referralPoints.telegramUserId, inviterTelegramId)
        )
      )
      .limit(1);

    if (existingRef) {
      const nextDaily =
        (existingRef.dailyKey === periods.dailyKey ? existingRef.dailyInvites : 0) + addUnique;
      const nextWeekly =
        (existingRef.weeklyKey === periods.weeklyKey ? existingRef.weeklyInvites : 0) + addUnique;
      const nextMonthly =
        (existingRef.monthlyKey === periods.monthlyKey ? existingRef.monthlyInvites : 0) + addUnique;

      await db
        .update(referralPoints)
        .set({
          groupId: params.group.id,
          groupTitle: params.group.title,
          username: inviterUsername ?? existingRef.username,
          displayName: inviterName || existingRef.displayName,
          points: existingRef.points + pointsAwarded,
          validInvites: existingRef.validInvites + addUnique,
          dailyInvites: nextDaily,
          weeklyInvites: nextWeekly,
          monthlyInvites: nextMonthly,
          dailyKey: periods.dailyKey,
          weeklyKey: periods.weeklyKey,
          monthlyKey: periods.monthlyKey,
          rejoinBlockedCount: existingRef.rejoinBlockedCount + addSpam,
          lastInviteAt: isSpam ? existingRef.lastInviteAt : eventTime,
          updatedAt: new Date(),
        })
        .where(eq(referralPoints.id, existingRef.id));
    } else {
      await db.insert(referralPoints).values({
        groupId: params.group.id,
        telegramChatId: chatId,
        groupTitle: params.group.title,
        telegramUserId: inviterTelegramId,
        username: inviterUsername,
        displayName: inviterName,
        points: pointsAwarded,
        validInvites: addUnique,
        dailyInvites: addUnique,
        weeklyInvites: addUnique,
        monthlyInvites: addUnique,
        dailyKey: periods.dailyKey,
        weeklyKey: periods.weeklyKey,
        monthlyKey: periods.monthlyKey,
        rejoinBlockedCount: addSpam,
        lastInviteAt: isSpam ? null : eventTime,
        updatedAt: new Date(),
      });
    }
  }

  await logLinkActivity({
    groupId: params.group.id,
    telegramChatId: chatId,
    groupTitle: params.group.title,
    action: isSpam ? 'spam_referral_blocked' : 'invite_tracked',
    actorTelegramId: invitedUserId,
    actorName: invitedName,
    targetLink: linkRow.inviteLink,
    details: {
      linkHash: linkRow.linkHash,
      inviterTelegramId,
      inviterName,
      pointsAwarded,
      spamReason,
    },
  });

  return {
    tracked: true,
    isSpam,
    reason: isSpam ? spamReason || 'spam_blocked' : 'invite_tracked',
  };
}

export async function trackChatJoinRequestInvite(params: {
  group: GroupRow;
  updateId: number;
  joinRequest: {
    chat: { id: number; type: string; title?: string; username?: string };
    from: { id: number; is_bot?: boolean; first_name?: string; last_name?: string; username?: string };
    date: number;
    bio?: string;
    invite_link?: TelegramChatInviteLink;
  };
}): Promise<{ tracked: boolean }> {
  const tgInvite = params.joinRequest.invite_link;
  if (!tgInvite?.invite_link || params.joinRequest.from.is_bot) {
    return { tracked: false };
  }

  const eventTime = new Date((params.joinRequest.date || Math.floor(Date.now() / 1000)) * 1000);
  const periods = getUtcPeriodKeys(eventTime);
  const inviterRaw = tgInvite.creator;
  const linkRow = await upsertInviteLinkRow({
    group: params.group,
    inviteLink: tgInvite.invite_link,
    name: tgInvite.name || 'Approval Invite Link',
    creatorTelegramId: inviterRaw?.id,
    creatorUsername: inviterRaw?.username,
    creatorName: inviterRaw ? formatUserLabel(inviterRaw) : 'Group Admin',
    isPrimary: tgInvite.is_primary,
    createsJoinRequest: true,
    expireDate: tgInvite.expire_date ?? null,
    memberLimit: tgInvite.member_limit ?? 0,
    pendingJoinRequestCount: tgInvite.pending_join_request_count ?? 1,
    status: tgInvite.is_revoked ? 'revoked' : 'active',
  });

  await db
    .insert(inviteTracking)
    .values({
      dedupKey: `req:${params.updateId}:${params.group.telegramChatId}:${params.joinRequest.from.id}`,
      groupId: params.group.id,
      telegramChatId: params.group.telegramChatId,
      groupTitle: params.group.title,
      inviteLinkId: linkRow.id,
      inviteLink: linkRow.inviteLink,
      linkHash: linkRow.linkHash,
      linkName: linkRow.name,
      inviterTelegramId: inviterRaw?.id ? String(inviterRaw.id) : '',
      inviterUsername: inviterRaw?.username || null,
      inviterName: inviterRaw ? formatUserLabel(inviterRaw) : 'Group Admin',
      invitedUserId: String(params.joinRequest.from.id),
      invitedUsername: params.joinRequest.from.username || null,
      invitedName: formatUserLabel(params.joinRequest.from),
      eventType: 'join_request',
      isDuplicateOrSpam: false,
      pointsAwarded: 0,
      eventDate: periods.dailyKey,
      eventWeek: periods.weeklyKey,
      eventMonth: periods.monthlyKey,
      joinedAt: eventTime,
    })
    .onConflictDoNothing({ target: inviteTracking.dedupKey });

  await logLinkActivity({
    groupId: params.group.id,
    telegramChatId: params.group.telegramChatId,
    groupTitle: params.group.title,
    action: 'join_request_tracked',
    actorTelegramId: params.joinRequest.from.id,
    actorName: formatUserLabel(params.joinRequest.from),
    targetLink: linkRow.inviteLink,
  });

  return { tracked: true };
}

export async function detectUnauthorizedInviteLinkShare(params: {
  group: GroupRow;
  messageId: number;
  fromUser: { id: number; first_name?: string; last_name?: string; username?: string };
  text: string;
}): Promise<{ flagged: boolean }> {
  const clean = (params.text || '').trim();
  if (!clean || clean.startsWith('/')) return { flagged: false };

  const matchedUrls = clean.match(
    /(?:https?:\/\/)?(?:t\.me|telegram\.me)\/(?:\+[A-Za-z0-9_-]{6,64}|joinchat\/[A-Za-z0-9_-]{6,64})/gi
  );
  if (!matchedUrls || matchedUrls.length === 0) return { flagged: false };

  const perm = await checkGroupLinkPermission({
    telegramChatId: params.group.telegramChatId,
    userId: params.fromUser.id,
    username: params.fromUser.username,
  });
  if (perm.allowed) return { flagged: false };

  const knownLinks = await db
    .select()
    .from(groupLinks)
    .where(eq(groupLinks.telegramChatId, params.group.telegramChatId));

  const sharedPrivateHashes: string[] = [];
  const externalLinks: string[] = [];

  for (const url of matchedUrls) {
    const hash = extractInviteHash(url);
    const match = knownLinks.find((l) => l.linkHash === hash);
    if (!match) {
      externalLinks.push(url);
    } else if (match.isPrivate || match.status !== 'active') {
      sharedPrivateHashes.push(hash);
    }
  }

  if (sharedPrivateHashes.length === 0 && externalLinks.length === 0) {
    return { flagged: false };
  }

  const reasonText =
    sharedPrivateHashes.length > 0
      ? 'Unauthorized sharing of a private or revoked group invite link'
      : 'Unauthorized external Telegram invite link posted by non-admin';

  await logLinkActivity({
    groupId: params.group.id,
    telegramChatId: params.group.telegramChatId,
    groupTitle: params.group.title,
    action: 'unauthorized_link_shared',
    actorTelegramId: params.fromUser.id,
    actorName: formatUserLabel(params.fromUser),
    targetLink: matchedUrls[0],
    details: {
      messageId: params.messageId,
      sharedPrivateCount: sharedPrivateHashes.length,
      externalCount: externalLinks.length,
      reason: reasonText,
    },
  });

  const cooldownKey = `${params.group.telegramChatId}:${params.fromUser.id}`;
  const nowMs = Date.now();
  const prevMs = recentUnauthorizedAlertMap.get(cooldownKey) || 0;
  if (nowMs - prevMs >= UNAUTHORIZED_ALERT_COOLDOWN_MS) {
    recentUnauthorizedAlertMap.set(cooldownKey, nowMs);
    await sendTelegramMessage({
      chatId: params.group.telegramChatId,
      parseMode: 'HTML',
      replyToMessageId: params.messageId,
      text: [
        '🛡️ <b>LINK SECURITY ALERT</b>',
        '',
        `⚠️ ${escapeHtml(reasonText)}.`,
        `• Member: <b>${escapeHtml(formatUserLabel(params.fromUser))}</b>`,
        '• Action: Incident logged to <b>Group Link Security Logs</b>.',
      ].join('\n'),
    }).catch(() => {});
  }

  return { flagged: true };
}

async function buildLinkInfoText(params: {
  group: GroupRow;
  linkRow: GroupLinkRow;
  viewerIsAdmin: boolean;
}): Promise<string> {
  const displayUrl =
    params.linkRow.isPrivate && !params.viewerIsAdmin
      ? maskInviteUrl(params.linkRow.inviteLink)
      : params.linkRow.inviteLink;

  return [
    '╭━━━━━━━━━━━━━━━━━━━━╮',
    '🔍 <b>INVITE LINK INFORMATION</b>',
    '╰━━━━━━━━━━━━━━━━━━━━╯',
    '',
    `✦ <b>Group:</b> ${escapeHtml(params.group.title)}`,
    `✦ <b>Link Name:</b> ${escapeHtml(params.linkRow.name || 'Group Invite Link')}`,
    `✦ <b>Status:</b> <b>${params.linkRow.status.toUpperCase()}</b>`,
    `✦ <b>Invite URL:</b> ${
      params.linkRow.isPrivate && !params.viewerIsAdmin
        ? `<i>${escapeHtml(displayUrl)} (Admin Only)</i>`
        : `<code>${escapeHtml(displayUrl)}</code>`
    }`,
    `✦ <b>Link Hash:</b> <code>${escapeHtml(params.linkRow.linkHash)}</code>`,
    `✦ <b>Total Uses:</b> <b>${params.linkRow.usageCount.toLocaleString()}</b>`,
    `✦ <b>Member Limit:</b> <b>${params.linkRow.memberLimit > 0 ? params.linkRow.memberLimit.toLocaleString() : 'Unlimited'}</b>`,
    `✦ <b>Join Approval:</b> ${params.linkRow.createsJoinRequest ? 'Required' : 'Instant Join'}`,
    `✦ <b>Pending Requests:</b> ${params.linkRow.pendingJoinRequestCount}`,
    `✦ <b>Visibility:</b> ${params.linkRow.isPrivate ? '🔒 Private (Admins Only)' : '🌐 Standard'}`,
    `✦ <b>Created By:</b> ${escapeHtml(params.linkRow.creatorName || 'Admin')}`,
    `✦ <b>Expires:</b> ${escapeHtml(formatIsoShort(params.linkRow.expireDate))}`,
    `✦ <b>Created At:</b> ${escapeHtml(formatIsoShort(params.linkRow.createdAt))}`,
    params.linkRow.revokedAt
      ? `✦ <b>Revoked At:</b> ${escapeHtml(formatIsoShort(params.linkRow.revokedAt))}`
      : '',
  ]
    .filter(Boolean)
    .join('\n');
}

async function buildLinkStatsText(group: GroupRow): Promise<string> {
  const stats = await getGroupInviteStatsSummary(group.telegramChatId);
  const links = await db
    .select()
    .from(groupLinks)
    .where(eq(groupLinks.telegramChatId, group.telegramChatId))
    .orderBy(desc(groupLinks.usageCount), desc(groupLinks.createdAt))
    .limit(8);

  const linkLines =
    links.length === 0
      ? ['• No tracked invite links saved yet.']
      : links.map((l, idx) => {
          const tag = l.status === 'active' ? '🟢' : l.status === 'revoked' ? '🔴' : '🟡';
          return `${idx + 1}. ${tag} <b>${escapeHtml(l.name || l.linkHash)}</b> — <b>${l.usageCount}</b> joins (${l.status})`;
        });

  const topLines =
    stats.topInviters.length === 0
      ? ['• No referral points earned yet.']
      : stats.topInviters.slice(0, 10).map((inv, idx) => {
          const medal = idx === 0 ? '🥇' : idx === 1 ? '🥈' : idx === 2 ? '🥉' : `${idx + 1}.`;
          return `${medal} <b>${escapeHtml(inv.displayName)}</b> — <b>${inv.validInvites}</b> invites (<b>${inv.points}</b> pts)`;
        });

  return [
    '╭━━━━━━━━━━━━━━━━━━━━╮',
    '📊 <b>INVITE & REFERRAL STATISTICS</b>',
    '╰━━━━━━━━━━━━━━━━━━━━╯',
    '',
    `✦ <b>Group:</b> ${escapeHtml(group.title)}`,
    `✦ <b>Group ID:</b> <code>${escapeHtml(group.telegramChatId)}</code>`,
    `✦ <b>Members:</b> ${group.memberCount.toLocaleString()}`,
    `✦ <b>Active Links:</b> ${stats.activeLinksCount}`,
    '',
    '━━━━━━━━━━━━━━━━━━━━',
    '📈 <b>INVITE COUNTS</b>',
    `• Total Invites: <b>${stats.totalInvites.toLocaleString()}</b>`,
    `• Today: <b>${stats.today.toLocaleString()}</b>`,
    `• Weekly: <b>${stats.weekly.toLocaleString()}</b>`,
    `• Monthly: <b>${stats.monthly.toLocaleString()}</b>`,
    `• Anti-Spam / Rejoin Blocked: <b>${stats.spamBlockedCount.toLocaleString()}</b>`,
    '',
    '━━━━━━━━━━━━━━━━━━━━',
    '🏆 <b>TOP INVITERS LEADERBOARD</b>',
    ...topLines,
    '',
    '━━━━━━━━━━━━━━━━━━━━',
    '🔗 <b>PER-LINK BREAKDOWN</b>',
    ...linkLines,
  ].join('\n');
}

function buildLinkHelpText(): string {
  return [
    '╭━━━━━━━━━━━━━━━━━━━━╮',
    '📘 <b>GROUP LINK SYSTEM — HELP</b>',
    '╰━━━━━━━━━━━━━━━━━━━━╯',
    '',
    '<b>🔗 INVITE LINK COMMANDS</b>',
    '• <code>/link</code> — Get group invite link & live Link Dashboard',
    '• <code>/setlink &lt;t.me/...&gt; [private]</code> — Save custom group link (Admin)',
    '• <code>/linkinfo [hash|url]</code> — View creator, expiry, limits & uses',
    '• <code>/linkrefresh [label]</code> — Revoke old link & create new link (Admin)',
    '• <code>/linkrevoke [hash|all]</code> — Revoke selected link (Admin; <code>all</code> Owner)',
    '• <code>/linkstats</code> — Daily, weekly, monthly stats & Top Inviters',
    '• <code>/linkqr [gold|purple|dark|classic]</code> — Generate styled QR image',
    '• <code>/linklist</code> — List active, revoked & expired links',
    '• <code>/linkhelp</code> — Open this command guide',
    '',
    '<b>🛡️ SECURITY & ANTI-SPAM</b>',
    '• Deduplicates repeated Telegram updates & blocks rejoin-cycling spam.',
    '• Awards <b>10 Referral Points</b> per unique human member joined.',
    '• Redacts <code>private</code> invite links from non-administrators.',
    '• Logs every creation, refresh, revocation, QR export & alert.',
  ].join('\n');
}

export async function handleGroupLinkCommand(
  params: GroupLinkCommandParams
): Promise<GroupLinkCommandResult> {
  const { command, args, rawArgsText, message, ensureGroupRegistered } = params;
  const cmd = command.toLowerCase();
  const chatId = String(message.chat.id);
  const fromId = message.from?.id;
  const fromUsername = message.from?.username;
  const fromName = message.from ? formatUserLabel(message.from) : 'User';
  const isGroup = message.chat.type === 'group' || message.chat.type === 'supergroup';

  const replyHtml = async (text: string, replyMarkup?: Record<string, unknown>) => {
    const sent = await sendTelegramMessage({
      chatId,
      text,
      parseMode: 'HTML',
      replyToMessageId: isGroup ? message.message_id : undefined,
      replyMarkup,
    });
    return {
      handled: sent.ok,
      failed: !sent.ok,
      reason: `group_link:${cmd}`,
      command: cmd,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    } satisfies GroupLinkCommandResult;
  };

  if (cmd === 'linkhelp') {
    return await replyHtml(buildLinkHelpText());
  }

  const resolved = await resolveGroupForCommand({ message, args, ensureGroupRegistered });
  if (!resolved.group) {
    return await replyHtml(`⚠️ ${escapeHtml(resolved.error || 'Group not found.')}`);
  }
  const group = resolved.group;

  const perm = await checkGroupLinkPermission({
    telegramChatId: group.telegramChatId,
    userId: fromId,
    username: fromUsername,
  });

  // 1. /link — Group Invite Link & Dashboard
  if (cmd === 'link') {
    await expireStaleLinksForGroup(group.telegramChatId);
    let [linkRow] = await db
      .select()
      .from(groupLinks)
      .where(
        and(eq(groupLinks.telegramChatId, group.telegramChatId), eq(groupLinks.status, 'active'))
      )
      .orderBy(desc(groupLinks.isPrimary), desc(groupLinks.createdAt))
      .limit(1);

    if (!linkRow) {
      const created = await createOrSyncManagedGroupLink({
        group,
        actorTelegramId: fromId,
        actorUsername: fromUsername,
        actorName: fromName,
      });
      if (!created.ok) {
        return await replyHtml(`❌ <b>Cannot fetch or create group invite link:</b>\n${escapeHtml(created.error)}`);
      }
      linkRow = created.linkRow;
    }

    const card = await renderGroupLinkDashboardMessage({
      group,
      linkRow,
      viewerIsAdmin: perm.allowed,
    });
    return await replyHtml(card.text, card.replyMarkup);
  }

  // 2. /setlink — Admin-only custom link save
  if (cmd === 'setlink') {
    if (!perm.allowed) {
      await logLinkActivity({
        groupId: group.id,
        telegramChatId: group.telegramChatId,
        groupTitle: group.title,
        action: 'unauthorized_setlink_attempt',
        actorTelegramId: fromId,
        actorName: fromName,
      });
      return await replyHtml(`🔒 <b>Permission Denied:</b> ${escapeHtml(perm.reason || 'Admin required.')}`);
    }

    const urlToken = args.find((a) => /(?:t\.me|telegram\.me)\//i.test(a));
    const normalizedUrl = urlToken ? normalizeTelegramInviteUrl(urlToken) : null;
    if (!normalizedUrl) {
      return await replyHtml(
        '⚠️ <b>Usage:</b> <code>/setlink https://t.me/+InviteHash [private] [label]</code>\nPlease provide a valid Telegram group link.'
      );
    }

    const isPrivate = args.some((a) => a.toLowerCase() === 'private');
    const labelParts = args.filter(
      (a) => a !== urlToken && a.toLowerCase() !== 'private' && !/^(-?\d+|@[A-Za-z0-9_]{3,})$/.test(a)
    );
    const linkName = labelParts.join(' ').trim().slice(0, 48) || 'Custom Group Link';

    const saved = await upsertInviteLinkRow({
      group,
      inviteLink: normalizedUrl,
      name: linkName,
      creatorTelegramId: fromId,
      creatorUsername: fromUsername,
      creatorName: fromName,
      isCustom: true,
      isPrivate,
      status: 'active',
    });

    await logLinkActivity({
      groupId: group.id,
      telegramChatId: group.telegramChatId,
      groupTitle: group.title,
      action: 'link_saved',
      actorTelegramId: fromId,
      actorName: fromName,
      targetLink: saved.inviteLink,
      details: { isCustom: true, isPrivate, name: linkName },
    });

    const card = await renderGroupLinkDashboardMessage({
      group,
      linkRow: saved,
      viewerIsAdmin: true,
    });
    return await replyHtml(`✅ <b>Group invite link saved (${isPrivate ? 'Private' : 'Standard'}).</b>\n\n${card.text}`, card.replyMarkup);
  }

  // 3. /linkinfo — Invite Link Metadata
  if (cmd === 'linkinfo') {
    await expireStaleLinksForGroup(group.telegramChatId);
    const queryArg = args.find((a) => !/^-\d+$/.test(a) && !a.startsWith('@'));
    let linkRow: GroupLinkRow | undefined;

    if (queryArg) {
      const targetHash = /(?:t\.me|telegram\.me)\//i.test(queryArg)
        ? extractInviteHash(queryArg)
        : queryArg.replace(/^\+/, '');
      [linkRow] = await db
        .select()
        .from(groupLinks)
        .where(
          and(eq(groupLinks.telegramChatId, group.telegramChatId), eq(groupLinks.linkHash, targetHash))
        )
        .limit(1);
    } else {
      [linkRow] = await db
        .select()
        .from(groupLinks)
        .where(eq(groupLinks.telegramChatId, group.telegramChatId))
        .orderBy(desc(groupLinks.status), desc(groupLinks.createdAt))
        .limit(1);
    }

    if (!linkRow) {
      const created = await createOrSyncManagedGroupLink({
        group,
        actorTelegramId: fromId,
        actorUsername: fromUsername,
        actorName: fromName,
      });
      if (!created.ok) {
        return await replyHtml(`⚠️ No invite link found yet. ${escapeHtml(created.error)}`);
      }
      linkRow = created.linkRow;
    }

    return await replyHtml(
      await buildLinkInfoText({ group, linkRow, viewerIsAdmin: perm.allowed }),
      buildGroupLinkInlineKeyboard(group.id, linkRow.id)
    );
  }

  // 4. /linkrefresh — Revoke old bot-managed link & generate new one (Admin-only)
  if (cmd === 'linkrefresh') {
    if (!perm.allowed) {
      await logLinkActivity({
        groupId: group.id,
        telegramChatId: group.telegramChatId,
        groupTitle: group.title,
        action: 'unauthorized_refresh_attempt',
        actorTelegramId: fromId,
        actorName: fromName,
      });
      return await replyHtml(`🔒 <b>Admin Only:</b> ${escapeHtml(perm.reason || 'Administrator permission required.')}`);
    }

    const activeLinks = await db
      .select()
      .from(groupLinks)
      .where(
        and(eq(groupLinks.telegramChatId, group.telegramChatId), eq(groupLinks.status, 'active'))
      )
      .orderBy(desc(groupLinks.createdAt));

    let revokedCount = 0;
    for (const oldLink of activeLinks) {
      if (!oldLink.isCustom && /(?:t\.me|telegram\.me)\/(?:\+|joinchat\/)/i.test(oldLink.inviteLink)) {
        const rev = await revokeTelegramChatInviteLink({
          chatId: group.telegramChatId,
          inviteLink: oldLink.inviteLink,
        });
        if (rev.ok) {
          revokedCount += 1;
        }
      }
      await db
        .update(groupLinks)
        .set({
          status: 'revoked',
          revokedAt: new Date(),
          revokedBy: fromName,
          updatedAt: new Date(),
        })
        .where(eq(groupLinks.id, oldLink.id));
    }

    const label = rawArgsText
      .replace(/^(-?\d+|@[A-Za-z0-9_]{3,})\s*/i, '')
      .trim()
      .slice(0, 32);

    const created = await createOrSyncManagedGroupLink({
      group,
      actorTelegramId: fromId,
      actorUsername: fromUsername,
      actorName: fromName,
      name: label || 'KRISH PRO Refreshed Link',
      forceNew: true,
    });

    if (!created.ok) {
      return await replyHtml(`❌ <b>Link Refresh Failed:</b> ${escapeHtml(created.error)}`);
    }

    await logLinkActivity({
      groupId: group.id,
      telegramChatId: group.telegramChatId,
      groupTitle: group.title,
      action: 'link_refreshed',
      actorTelegramId: fromId,
      actorName: fromName,
      targetLink: created.linkRow.inviteLink,
      details: { previousLinksRevoked: revokedCount },
    });

    const card = await renderGroupLinkDashboardMessage({
      group,
      linkRow: created.linkRow,
      viewerIsAdmin: true,
    });
    return await replyHtml(
      `🔄 <b>Invite Link Refreshed</b> (previous links deactivated: ${revokedCount})\n\n${card.text}`,
      card.replyMarkup
    );
  }

  // 5. /linkrevoke — Revoke a selected link (or `all` for Owner-only)
  if (cmd === 'linkrevoke') {
    const wantsAll = args.some((a) => a.toLowerCase() === 'all');
    const revokePerm = await checkGroupLinkPermission({
      telegramChatId: group.telegramChatId,
      userId: fromId,
      username: fromUsername,
      ownerOnly: wantsAll,
    });

    if (!revokePerm.allowed) {
      await logLinkActivity({
        groupId: group.id,
        telegramChatId: group.telegramChatId,
        groupTitle: group.title,
        action: wantsAll ? 'unauthorized_owner_revoke_attempt' : 'unauthorized_revoke_attempt',
        actorTelegramId: fromId,
        actorName: fromName,
      });
      return await replyHtml(`🔒 <b>Permission Denied:</b> ${escapeHtml(revokePerm.reason || 'Admin required.')}`);
    }

    const activeLinks = await db
      .select()
      .from(groupLinks)
      .where(
        and(eq(groupLinks.telegramChatId, group.telegramChatId), eq(groupLinks.status, 'active'))
      )
      .orderBy(desc(groupLinks.createdAt));

    if (activeLinks.length === 0) {
      return await replyHtml('ℹ️ There are no active invite links to revoke for this group.');
    }

    let targets: GroupLinkRow[] = [];
    if (wantsAll) {
      targets = activeLinks;
    } else {
      const targetArg = args.find((a) => !/^(-?\d+|@[A-Za-z0-9_]{3,})$/.test(a));
      if (targetArg) {
        const hash = /(?:t\.me|telegram\.me)\//i.test(targetArg)
          ? extractInviteHash(targetArg)
          : targetArg.replace(/^\+/, '');
        targets = activeLinks.filter(
          (l) => l.linkHash === hash || String(l.id) === targetArg
        );
      } else {
        targets = [activeLinks[0]];
      }
    }

    if (targets.length === 0) {
      return await replyHtml('⚠️ Matching active invite link not found. Run <code>/linklist</code> to view hashes.');
    }

    let tgRevoked = 0;
    const errors: string[] = [];
    for (const target of targets) {
      if (/(?:t\.me|telegram\.me)\/(?:\+|joinchat\/)/i.test(target.inviteLink)) {
        const res = await revokeTelegramChatInviteLink({
          chatId: group.telegramChatId,
          inviteLink: target.inviteLink,
        });
        if (res.ok) tgRevoked += 1;
        else errors.push(`${target.linkHash}: ${res.error}`);
      }
      await db
        .update(groupLinks)
        .set({
          status: 'revoked',
          revokedAt: new Date(),
          revokedBy: fromName,
          updatedAt: new Date(),
        })
        .where(eq(groupLinks.id, target.id));

      await logLinkActivity({
        groupId: group.id,
        telegramChatId: group.telegramChatId,
        groupTitle: group.title,
        action: 'link_revoked',
        actorTelegramId: fromId,
        actorName: fromName,
        targetLink: target.inviteLink,
        details: { linkHash: target.linkHash, wantsAll },
      });
    }

    return await replyHtml(
      [
        `🚫 <b>Invite Link Revoked</b> (${targets.length} link${targets.length === 1 ? '' : 's'} deactivated, ${tgRevoked} via Telegram API)`,
        ...targets.map((t) => `• <code>${escapeHtml(t.linkHash)}</code> (${escapeHtml(t.name)})`),
        errors.length > 0 ? `\n⚠️ <i>Telegram API notes: ${escapeHtml(errors.join('; '))}</i>` : '',
      ]
        .filter(Boolean)
        .join('\n')
    );
  }

  // 6. /linkstats
  if (cmd === 'linkstats') {
    const statsText = await buildLinkStatsText(group);
    return await replyHtml(statsText, buildGroupLinkInlineKeyboard(group.id));
  }

  // 7. /linkqr
  if (cmd === 'linkqr') {
    await expireStaleLinksForGroup(group.telegramChatId);
    const themeArg = args.find((a) =>
      ['gold', 'purple', 'dark', 'classic'].includes(a.toLowerCase())
    )?.toLowerCase() as QrTheme | undefined;

    let [linkRow] = await db
      .select()
      .from(groupLinks)
      .where(
        and(eq(groupLinks.telegramChatId, group.telegramChatId), eq(groupLinks.status, 'active'))
      )
      .orderBy(desc(groupLinks.isPrimary), desc(groupLinks.createdAt))
      .limit(1);

    if (!linkRow) {
      const created = await createOrSyncManagedGroupLink({
        group,
        actorTelegramId: fromId,
        actorUsername: fromUsername,
        actorName: fromName,
      });
      if (!created.ok) {
        return await replyHtml(`❌ <b>Unable to generate QR:</b> ${escapeHtml(created.error)}`);
      }
      linkRow = created.linkRow;
    }

    if (linkRow.isPrivate && !perm.allowed) {
      return await replyHtml(
        '🔒 <b>Private Link Protection:</b> This group invite link is marked private and cannot be exported as a QR code by non-administrators.'
      );
    }

    const qr = await generateStyledQrCode({
      text: linkRow.inviteLink,
      theme: themeArg || 'gold',
      size: 640,
    });

    const stats = await getGroupInviteStatsSummary(group.telegramChatId);
    const caption = [
      '╭━━━━━━━━━━━━━━━━━━━━╮',
      '🔗 <b>GROUP LINK QR CODE</b>',
      '╰━━━━━━━━━━━━━━━━━━━━╯',
      `✦ <b>Group:</b> ${escapeHtml(group.title)}`,
      `✦ <b>Theme:</b> ${escapeHtml(qr.themeLabel)}`,
      `✦ <b>Invite Link:</b> <code>${escapeHtml(linkRow.inviteLink)}</code>`,
      `✦ <b>Total Invites:</b> ${stats.totalInvites.toLocaleString()} (Today: ${stats.today})`,
    ].join('\n');

    const sentPhoto = await sendTelegramPhoto({
      chatId,
      photoBuffer: qr.pngBuffer,
      filename: `krish-group-link-${group.id}.png`,
      mimeType: 'image/png',
      caption,
      replyToMessageId: isGroup ? message.message_id : undefined,
      replyMarkup: buildGroupLinkInlineKeyboard(group.id, linkRow.id),
    });

    await logLinkActivity({
      groupId: group.id,
      telegramChatId: group.telegramChatId,
      groupTitle: group.title,
      action: 'qr_generated',
      actorTelegramId: fromId,
      actorName: fromName,
      targetLink: linkRow.inviteLink,
      details: { theme: themeArg || 'gold' },
    });

    if (!sentPhoto.ok) {
      return await replyHtml(`❌ <b>QR Upload Failed:</b> ${escapeHtml(sentPhoto.error)}`);
    }

    return {
      handled: true,
      reason: 'group_link:linkqr',
      command: 'linkqr',
      replyMessageId: sentPhoto.messageId,
    };
  }

  // 8. /linklist
  if (cmd === 'linklist') {
    await expireStaleLinksForGroup(group.telegramChatId);
    const [allLinks, protCfg] = await Promise.all([
      db
        .select()
        .from(groupLinks)
        .where(eq(groupLinks.telegramChatId, group.telegramChatId))
        .orderBy(desc(groupLinks.createdAt))
        .limit(15),
      getGroupProtectionConfig(group.telegramChatId),
    ]);

    const allowedLine =
      protCfg.allowedDomains.length > 0
        ? `✅ <b>Allowed Domains:</b> ${protCfg.allowedDomains.map((d) => `<code>${escapeHtml(d)}</code>`).join(', ')}`
        : '✅ <b>Allowed Domains:</b> <i>None configured</i>';
    const blockedLine =
      protCfg.blockedDomains.length > 0
        ? `🚫 <b>Blocked Domains:</b> ${protCfg.blockedDomains.map((d) => `<code>${escapeHtml(d)}</code>`).join(', ')}`
        : '🚫 <b>Blocked Domains:</b> <i>None configured</i>';

    if (allLinks.length === 0) {
      return await replyHtml(
        [
          '╭━━━━━━━━━━━━━━━━━━━━╮',
          '🔗 <b>GROUP LINKS & DOMAIN POLICY</b>',
          '╰━━━━━━━━━━━━━━━━━━━━╯',
          `✦ <b>Group:</b> ${escapeHtml(group.title)}`,
          allowedLine,
          blockedLine,
          '',
          'ℹ️ No tracked invite links found yet. Use <code>/link</code> to generate one or <code>/allowlink</code> / <code>/blocklink</code> for domains.',
        ].join('\n')
      );
    }

    const rowsText = allLinks.map((l, idx) => {
      const badge = l.status === 'active' ? '🟢 ACTIVE' : l.status === 'revoked' ? '🔴 REVOKED' : '🟡 EXPIRED';
      const displayUrl =
        l.isPrivate && !perm.allowed ? maskInviteUrl(l.inviteLink) : l.inviteLink;
      return [
        `${idx + 1}. <b>${escapeHtml(l.name || 'Invite Link')}</b> — ${badge}`,
        `   • URL: <code>${escapeHtml(displayUrl)}</code>`,
        `   • Uses: <b>${l.usageCount}</b>${l.memberLimit > 0 ? `/${l.memberLimit}` : ''} · Hash: <code>${escapeHtml(l.linkHash)}</code>`,
      ].join('\n');
    });

    return await replyHtml(
      [
        '╭━━━━━━━━━━━━━━━━━━━━╮',
        '📋 <b>GROUP INVITE LINKS & DOMAIN LIST</b>',
        '╰━━━━━━━━━━━━━━━━━━━━╯',
        `✦ <b>Group:</b> ${escapeHtml(group.title)}`,
        allowedLine,
        blockedLine,
        '',
        ...rowsText,
      ].join('\n'),
      buildGroupLinkInlineKeyboard(group.id, allLinks.find((l) => l.status === 'active')?.id)
    );
  }

  return await replyHtml(buildLinkHelpText());
}

export async function handleGroupLinkCallbackQuery(params: {
  callback: TelegramCallbackQuery;
}): Promise<{ handled: boolean; reason: string }> {
  const { callback } = params;
  const data = callback.data || '';
  if (!data.startsWith('gl:')) {
    return { handled: false, reason: 'not_group_link_callback' };
  }

  const parts = data.split(':');
  const action = parts[1] || '';
  const groupId = Number(parts[2] || 0);
  const linkId = parts[3] ? Number(parts[3]) : 0;

  if (!Number.isInteger(groupId) || groupId <= 0) {
    await answerTelegramCallbackQuery(callback.id, 'Invalid link button.', true);
    return { handled: true, reason: 'gl_invalid_group' };
  }

  const [group] = await db.select().from(groups).where(eq(groups.id, groupId)).limit(1);
  if (!group) {
    await answerTelegramCallbackQuery(callback.id, 'Group not found.', true);
    return { handled: true, reason: 'gl_group_not_found' };
  }

  const actorId = callback.from.id;
  const actorUsername = callback.from.username;
  const actorName = formatUserLabel(callback.from);
  const perm = await checkGroupLinkPermission({
    telegramChatId: group.telegramChatId,
    userId: actorId,
    username: actorUsername,
  });

  const targetChatId = callback.message?.chat.id || group.telegramChatId;
  const targetMessageId = callback.message?.message_id;

  const isMutatingAction = ['create', 'refresh', 'revoke'].includes(action);
  if (isMutatingAction && !perm.allowed) {
    await logLinkActivity({
      groupId: group.id,
      telegramChatId: group.telegramChatId,
      groupTitle: group.title,
      action: `unauthorized_btn_${action}`,
      actorTelegramId: actorId,
      actorName,
    });
    await answerTelegramCallbackQuery(
      callback.id,
      'Group administrator permission required.',
      true
    );
    return { handled: true, reason: `gl_denied:${action}` };
  }

  if (action === 'create') {
    const res = await createOrSyncManagedGroupLink({
      group,
      actorTelegramId: actorId,
      actorUsername,
      actorName,
      name: 'KRISH PRO Tracked Link',
      forceNew: true,
    });
    if (!res.ok) {
      await answerTelegramCallbackQuery(callback.id, res.error.slice(0, 180), true);
      return { handled: true, reason: 'gl_create_failed' };
    }
    const card = await renderGroupLinkDashboardMessage({
      group,
      linkRow: res.linkRow,
      viewerIsAdmin: true,
    });
    if (targetMessageId) {
      await editTelegramMessageText({
        chatId: targetChatId,
        messageId: targetMessageId,
        parseMode: 'HTML',
        text: card.text,
        replyMarkup: card.replyMarkup,
      });
    }
    await answerTelegramCallbackQuery(callback.id, 'New tracked invite link created.');
    return { handled: true, reason: 'gl_created' };
  }

  if (action === 'refresh') {
    const activeLinks = await db
      .select()
      .from(groupLinks)
      .where(
        and(eq(groupLinks.telegramChatId, group.telegramChatId), eq(groupLinks.status, 'active'))
      );
    for (const oldLink of activeLinks) {
      if (!oldLink.isCustom && /(?:t\.me|telegram\.me)\/(?:\+|joinchat\/)/i.test(oldLink.inviteLink)) {
        await revokeTelegramChatInviteLink({
          chatId: group.telegramChatId,
          inviteLink: oldLink.inviteLink,
        });
      }
      await db
        .update(groupLinks)
        .set({
          status: 'revoked',
          revokedAt: new Date(),
          revokedBy: actorName,
          updatedAt: new Date(),
        })
        .where(eq(groupLinks.id, oldLink.id));
    }

    const res = await createOrSyncManagedGroupLink({
      group,
      actorTelegramId: actorId,
      actorUsername,
      actorName,
      name: 'KRISH PRO Refreshed Link',
      forceNew: true,
    });
    if (!res.ok) {
      await answerTelegramCallbackQuery(callback.id, res.error.slice(0, 180), true);
      return { handled: true, reason: 'gl_refresh_failed' };
    }
    await logLinkActivity({
      groupId: group.id,
      telegramChatId: group.telegramChatId,
      groupTitle: group.title,
      action: 'link_refreshed',
      actorTelegramId: actorId,
      actorName,
      targetLink: res.linkRow.inviteLink,
    });
    const card = await renderGroupLinkDashboardMessage({
      group,
      linkRow: res.linkRow,
      viewerIsAdmin: true,
    });
    if (targetMessageId) {
      await editTelegramMessageText({
        chatId: targetChatId,
        messageId: targetMessageId,
        parseMode: 'HTML',
        text: card.text,
        replyMarkup: card.replyMarkup,
      });
    }
    await answerTelegramCallbackQuery(callback.id, 'Old link revoked & new link generated.');
    return { handled: true, reason: 'gl_refreshed' };
  }

  if (action === 'revoke') {
    const targetRow =
      linkId > 0
        ? (
            await db
              .select()
              .from(groupLinks)
              .where(
                and(
                  eq(groupLinks.id, linkId),
                  eq(groupLinks.telegramChatId, group.telegramChatId),
                  eq(groupLinks.status, 'active')
                )
              )
              .limit(1)
          )[0]
        : (
            await db
              .select()
              .from(groupLinks)
              .where(
                and(
                  eq(groupLinks.telegramChatId, group.telegramChatId),
                  eq(groupLinks.status, 'active')
                )
              )
              .orderBy(desc(groupLinks.createdAt))
              .limit(1)
          )[0];

    if (!targetRow) {
      await answerTelegramCallbackQuery(callback.id, 'No active invite link to revoke.', true);
      return { handled: true, reason: 'gl_revoke_none' };
    }

    if (/(?:t\.me|telegram\.me)\/(?:\+|joinchat\/)/i.test(targetRow.inviteLink)) {
      await revokeTelegramChatInviteLink({
        chatId: group.telegramChatId,
        inviteLink: targetRow.inviteLink,
      });
    }
    await db
      .update(groupLinks)
      .set({
        status: 'revoked',
        revokedAt: new Date(),
        revokedBy: actorName,
        updatedAt: new Date(),
      })
      .where(eq(groupLinks.id, targetRow.id));

    await logLinkActivity({
      groupId: group.id,
      telegramChatId: group.telegramChatId,
      groupTitle: group.title,
      action: 'link_revoked',
      actorTelegramId: actorId,
      actorName,
      targetLink: targetRow.inviteLink,
    });

    const [nextActive] = await db
      .select()
      .from(groupLinks)
      .where(
        and(eq(groupLinks.telegramChatId, group.telegramChatId), eq(groupLinks.status, 'active'))
      )
      .limit(1);

    const card = await renderGroupLinkDashboardMessage({
      group,
      linkRow: nextActive || null,
      viewerIsAdmin: true,
    });
    if (targetMessageId) {
      await editTelegramMessageText({
        chatId: targetChatId,
        messageId: targetMessageId,
        parseMode: 'HTML',
        text: card.text,
        replyMarkup: card.replyMarkup,
      });
    }
    await answerTelegramCallbackQuery(callback.id, `Revoked link ${targetRow.linkHash}.`);
    return { handled: true, reason: 'gl_revoked' };
  }

  if (action === 'info') {
    const [linkRow] = await db
      .select()
      .from(groupLinks)
      .where(eq(groupLinks.telegramChatId, group.telegramChatId))
      .orderBy(desc(groupLinks.status), desc(groupLinks.createdAt))
      .limit(1);

    if (!linkRow) {
      await answerTelegramCallbackQuery(callback.id, 'No saved link yet.', true);
      return { handled: true, reason: 'gl_info_none' };
    }
    const infoText = await buildLinkInfoText({ group, linkRow, viewerIsAdmin: perm.allowed });
    await sendTelegramMessage({
      chatId: targetChatId,
      parseMode: 'HTML',
      text: infoText,
    });
    await answerTelegramCallbackQuery(callback.id, 'Link information sent.');
    return { handled: true, reason: 'gl_info' };
  }

  if (action === 'qr') {
    const [linkRow] = await db
      .select()
      .from(groupLinks)
      .where(
        and(eq(groupLinks.telegramChatId, group.telegramChatId), eq(groupLinks.status, 'active'))
      )
      .orderBy(desc(groupLinks.isPrimary), desc(groupLinks.createdAt))
      .limit(1);

    if (!linkRow) {
      await answerTelegramCallbackQuery(callback.id, 'Create a group link first.', true);
      return { handled: true, reason: 'gl_qr_none' };
    }
    if (linkRow.isPrivate && !perm.allowed) {
      await answerTelegramCallbackQuery(
        callback.id,
        'Private link QR is restricted to administrators.',
        true
      );
      return { handled: true, reason: 'gl_qr_private_denied' };
    }

    const qr = await generateStyledQrCode({
      text: linkRow.inviteLink,
      theme: 'gold',
      size: 640,
    });
    await sendTelegramPhoto({
      chatId: targetChatId,
      photoBuffer: qr.pngBuffer,
      filename: `krish-group-link-${group.id}.png`,
      mimeType: 'image/png',
      caption: `🔗 <b>${escapeHtml(group.title)}</b>\n<code>${escapeHtml(linkRow.inviteLink)}</code>`,
    });
    await logLinkActivity({
      groupId: group.id,
      telegramChatId: group.telegramChatId,
      groupTitle: group.title,
      action: 'qr_generated',
      actorTelegramId: actorId,
      actorName,
      targetLink: linkRow.inviteLink,
    });
    await answerTelegramCallbackQuery(callback.id, 'QR code sent.');
    return { handled: true, reason: 'gl_qr' };
  }

  if (action === 'stats' || action === 'top') {
    const statsText = await buildLinkStatsText(group);
    await sendTelegramMessage({
      chatId: targetChatId,
      parseMode: 'HTML',
      text: statsText,
    });
    await answerTelegramCallbackQuery(
      callback.id,
      action === 'top' ? 'Top inviters loaded.' : 'Invite statistics loaded.'
    );
    return { handled: true, reason: `gl_${action}` };
  }

  if (action === 'list') {
    const allLinks = await db
      .select()
      .from(groupLinks)
      .where(eq(groupLinks.telegramChatId, group.telegramChatId))
      .orderBy(desc(groupLinks.createdAt))
      .limit(15);

    const text =
      allLinks.length === 0
        ? 'ℹ️ No invite links stored for this group yet.'
        : [
            `📋 <b>Invite Links — ${escapeHtml(group.title)}</b>`,
            '',
            ...allLinks.map((l, idx) => {
              const url =
                l.isPrivate && !perm.allowed ? maskInviteUrl(l.inviteLink) : l.inviteLink;
              return `${idx + 1}. [${l.status.toUpperCase()}] <b>${escapeHtml(l.name)}</b> — ${l.usageCount} uses\n   <code>${escapeHtml(url)}</code>`;
            }),
          ].join('\n');

    await sendTelegramMessage({ chatId: targetChatId, parseMode: 'HTML', text });
    await answerTelegramCallbackQuery(callback.id, 'Link list loaded.');
    return { handled: true, reason: 'gl_list' };
  }

  await answerTelegramCallbackQuery(callback.id);
  return { handled: true, reason: 'gl_noop' };
}

// ============================================================
// Express REST API Routes (/api/group-links/*)
// ============================================================

const createLinkSchema = z.object({
  groupId: z.number().int().positive(),
  name: z.string().trim().max(32).optional(),
  expireHours: z.number().int().min(1).max(8760).optional(),
  memberLimit: z.number().int().min(1).max(99999).optional(),
  createsJoinRequest: z.boolean().optional(),
  isPrivate: z.boolean().optional(),
});

const setLinkSchema = z.object({
  groupId: z.number().int().positive(),
  inviteLink: z.string().trim().min(10).max(256),
  name: z.string().trim().max(48).optional(),
  isPrivate: z.boolean().optional(),
});

const editLinkSchema = z.object({
  groupId: z.number().int().positive(),
  linkId: z.number().int().positive(),
  name: z.string().trim().max(32).optional(),
  expireHours: z.number().int().min(0).max(8760).optional(),
  memberLimit: z.number().int().min(0).max(99999).optional(),
  createsJoinRequest: z.boolean().optional(),
  isPrivate: z.boolean().optional(),
});

const refreshOrRevokeSchema = z.object({
  groupId: z.number().int().positive(),
  linkId: z.number().int().positive().optional(),
  revokeAll: z.boolean().optional(),
  name: z.string().trim().max(32).optional(),
});

async function assertWebGroupManagePermission(req: AuthRequest, group: GroupRow): Promise<{
  allowed: boolean;
  reason?: string;
  actorName: string;
}> {
  const actorName = req.profile?.displayName || req.profile?.email || 'Web Admin';
  if (req.profile?.role === 'admin') {
    return { allowed: true, actorName };
  }
  if (group.registeredByUid && req.profile?.uid && group.registeredByUid === req.profile.uid) {
    return { allowed: true, actorName };
  }
  if (group.ownerTelegramId && req.profile?.telegramUserId && group.ownerTelegramId === req.profile.telegramUserId) {
    return { allowed: true, actorName };
  }
  if (req.profile?.telegramUserId) {
    const perm = await checkGroupLinkPermission({
      telegramChatId: group.telegramChatId,
      userId: req.profile.telegramUserId,
      username: req.profile.telegramHandle,
    });
    if (perm.allowed) {
      return { allowed: true, actorName };
    }
  }
  return {
    allowed: false,
    actorName,
    reason: 'Group owner or administrator privileges are required to modify invite links.',
  };
}

export function registerGroupLinkRoutes(app: Express): void {
  const writeLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 30,
    keyPrefix: 'group_links_write',
  });

  app.get('/api/group-links/overview', optionalAuth, async (req: AuthRequest, res) => {
    try {
      const requestedGroupId = req.query.groupId ? Number(req.query.groupId) : null;
      const allGroups = await db
        .select({
          id: groups.id,
          telegramChatId: groups.telegramChatId,
          title: groups.title,
          username: groups.username,
          memberCount: groups.memberCount,
        })
        .from(groups)
        .where(eq(groups.isActive, true))
        .orderBy(desc(groups.allTimeScore), desc(groups.memberCount), desc(groups.id))
        .limit(50);

      if (allGroups.length === 0) {
        res.json({
          groups: [],
          selectedGroup: null,
          canManage: false,
          stats: {
            totalInvites: 0,
            today: 0,
            weekly: 0,
            monthly: 0,
            spamBlockedCount: 0,
            activeLinksCount: 0,
            topInviters: [],
          },
          links: [],
          recentTracking: [],
          activityLogs: [],
        });
        return;
      }

      const selectedBase =
        (requestedGroupId ? allGroups.find((g) => g.id === requestedGroupId) : null) ||
        allGroups[0];

      const [selectedGroup] = await db
        .select()
        .from(groups)
        .where(eq(groups.id, selectedBase.id))
        .limit(1);

      if (!selectedGroup) {
        res.status(404).json({ error: 'Group not found.' });
        return;
      }

      await expireStaleLinksForGroup(selectedGroup.telegramChatId);

      const viewerManage = req.profile
        ? await assertWebGroupManagePermission(req, selectedGroup)
        : { allowed: false, actorName: 'Viewer' };

      const [stats, linkRows, recentTrackingRows, logRows] = await Promise.all([
        getGroupInviteStatsSummary(selectedGroup.telegramChatId),
        db
          .select()
          .from(groupLinks)
          .where(eq(groupLinks.telegramChatId, selectedGroup.telegramChatId))
          .orderBy(desc(groupLinks.status), desc(groupLinks.createdAt))
          .limit(30),
        db
          .select()
          .from(inviteTracking)
          .where(eq(inviteTracking.telegramChatId, selectedGroup.telegramChatId))
          .orderBy(desc(inviteTracking.joinedAt))
          .limit(30),
        db
          .select()
          .from(linkActivityLogs)
          .where(eq(linkActivityLogs.telegramChatId, selectedGroup.telegramChatId))
          .orderBy(desc(linkActivityLogs.createdAt))
          .limit(30),
      ]);

      const safeLinks = linkRows.map((l) => ({
        ...l,
        inviteLink: l.isPrivate && !viewerManage.allowed ? maskInviteUrl(l.inviteLink) : l.inviteLink,
        redacted: Boolean(l.isPrivate && !viewerManage.allowed),
      }));

      const safeTracking = recentTrackingRows.map((t) => {
        const matchedLink = linkRows.find((l) => l.id === t.inviteLinkId || l.linkHash === t.linkHash);
        const shouldRedact = Boolean(matchedLink?.isPrivate && !viewerManage.allowed);
        return {
          ...t,
          inviteLink: shouldRedact ? maskInviteUrl(t.inviteLink) : t.inviteLink,
        };
      });

      const safeLogs = logRows.map((log) => ({
        ...log,
        targetLink:
          log.targetLink && !viewerManage.allowed ? maskInviteUrl(log.targetLink) : log.targetLink,
      }));

      res.json({
        groups: allGroups.map((g) => ({
          id: g.id,
          telegramChatId: g.telegramChatId,
          title: g.title,
          username: g.username,
          memberCount: g.memberCount,
        })),
        selectedGroup: {
          id: selectedGroup.id,
          telegramChatId: selectedGroup.telegramChatId,
          title: selectedGroup.title,
          username: selectedGroup.username,
          memberCount: selectedGroup.memberCount,
        },
        canManage: viewerManage.allowed,
        stats,
        links: safeLinks,
        recentTracking: safeTracking,
        activityLogs: safeLogs,
      });
    } catch (err) {
      console.error('[GroupLinkSystem] GET /overview error:', err);
      res.status(500).json({ error: 'Unable to load group link analytics.' });
    }
  });

  app.post('/api/group-links/create', writeLimiter, requireAuth, async (req: AuthRequest, res) => {
    try {
      const parsed = createLinkSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid create link payload.', issues: parsed.error.issues });
        return;
      }

      const [group] = await db
        .select()
        .from(groups)
        .where(eq(groups.id, parsed.data.groupId))
        .limit(1);
      if (!group) {
        res.status(404).json({ error: 'Group not found.' });
        return;
      }

      const perm = await assertWebGroupManagePermission(req, group);
      if (!perm.allowed) {
        res.status(403).json({ error: perm.reason || 'Forbidden.' });
        return;
      }

      const expireDate = parsed.data.expireHours
        ? Math.floor(Date.now() / 1000) + parsed.data.expireHours * 3600
        : undefined;

      const created = await createOrSyncManagedGroupLink({
        group,
        actorTelegramId: req.profile?.telegramUserId || req.user?.uid || 'web',
        actorUsername: req.profile?.telegramHandle || null,
        actorName: perm.actorName,
        name: parsed.data.name || 'KRISH PRO Tracked Link',
        expireDate,
        memberLimit: parsed.data.memberLimit,
        createsJoinRequest: parsed.data.createsJoinRequest,
        isPrivate: parsed.data.isPrivate,
        forceNew: true,
      });

      if (!created.ok) {
        res.status(400).json({ error: created.error });
        return;
      }

      res.json({ ok: true, link: created.linkRow });
    } catch (err) {
      console.error('[GroupLinkSystem] POST /create error:', err);
      res.status(500).json({ error: 'Failed to create group invite link.' });
    }
  });

  app.post('/api/group-links/set', writeLimiter, requireAuth, async (req: AuthRequest, res) => {
    try {
      const parsed = setLinkSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid custom link payload.', issues: parsed.error.issues });
        return;
      }

      const normalizedUrl = normalizeTelegramInviteUrl(parsed.data.inviteLink);
      if (!normalizedUrl) {
        res.status(400).json({ error: 'Provide a valid https://t.me/+... or https://t.me/username invite link.' });
        return;
      }

      const [group] = await db
        .select()
        .from(groups)
        .where(eq(groups.id, parsed.data.groupId))
        .limit(1);
      if (!group) {
        res.status(404).json({ error: 'Group not found.' });
        return;
      }

      const perm = await assertWebGroupManagePermission(req, group);
      if (!perm.allowed) {
        res.status(403).json({ error: perm.reason || 'Forbidden.' });
        return;
      }

      const saved = await upsertInviteLinkRow({
        group,
        inviteLink: normalizedUrl,
        name: parsed.data.name || 'Custom Group Link',
        creatorTelegramId: req.profile?.telegramUserId || req.user?.uid || 'web',
        creatorUsername: req.profile?.telegramHandle || null,
        creatorName: perm.actorName,
        isCustom: true,
        isPrivate: Boolean(parsed.data.isPrivate),
        status: 'active',
      });

      await logLinkActivity({
        groupId: group.id,
        telegramChatId: group.telegramChatId,
        groupTitle: group.title,
        action: 'link_saved',
        actorTelegramId: req.profile?.telegramUserId || req.user?.uid,
        actorName: perm.actorName,
        targetLink: saved.inviteLink,
        details: { isCustom: true, isPrivate: saved.isPrivate },
      });

      res.json({ ok: true, link: saved });
    } catch (err) {
      console.error('[GroupLinkSystem] POST /set error:', err);
      res.status(500).json({ error: 'Failed to save custom invite link.' });
    }
  });

  app.post('/api/group-links/edit', writeLimiter, requireAuth, async (req: AuthRequest, res) => {
    try {
      const parsed = editLinkSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid edit link payload.', issues: parsed.error.issues });
        return;
      }

      const [group] = await db
        .select()
        .from(groups)
        .where(eq(groups.id, parsed.data.groupId))
        .limit(1);
      if (!group) {
        res.status(404).json({ error: 'Group not found.' });
        return;
      }

      const perm = await assertWebGroupManagePermission(req, group);
      if (!perm.allowed) {
        res.status(403).json({ error: perm.reason || 'Forbidden.' });
        return;
      }

      const [linkRow] = await db
        .select()
        .from(groupLinks)
        .where(
          and(
            eq(groupLinks.id, parsed.data.linkId),
            eq(groupLinks.telegramChatId, group.telegramChatId)
          )
        )
        .limit(1);

      if (!linkRow) {
        res.status(404).json({ error: 'Invite link record not found.' });
        return;
      }

      const expireUnix =
        parsed.data.expireHours && parsed.data.expireHours > 0
          ? Math.floor(Date.now() / 1000) + parsed.data.expireHours * 3600
          : undefined;

      if (!linkRow.isCustom && /(?:t\.me|telegram\.me)\/(?:\+|joinchat\/)/i.test(linkRow.inviteLink)) {
        const edited = await editTelegramChatInviteLink({
          chatId: group.telegramChatId,
          inviteLink: linkRow.inviteLink,
          name: parsed.data.name,
          expireDate: expireUnix,
          memberLimit: parsed.data.memberLimit && parsed.data.memberLimit > 0 ? parsed.data.memberLimit : undefined,
          createsJoinRequest: parsed.data.createsJoinRequest,
        });
        if (!edited.ok) {
          res.status(400).json({ error: edited.error });
          return;
        }
      }

      const [updated] = await db
        .update(groupLinks)
        .set({
          name: parsed.data.name !== undefined ? parsed.data.name : linkRow.name,
          expireDate:
            expireUnix !== undefined
              ? new Date(expireUnix * 1000)
              : parsed.data.expireHours === 0
                ? null
                : linkRow.expireDate,
          memberLimit:
            parsed.data.memberLimit !== undefined
              ? parsed.data.memberLimit
              : linkRow.memberLimit,
          createsJoinRequest:
            parsed.data.createsJoinRequest !== undefined
              ? parsed.data.createsJoinRequest
              : linkRow.createsJoinRequest,
          isPrivate:
            parsed.data.isPrivate !== undefined ? parsed.data.isPrivate : linkRow.isPrivate,
          updatedAt: new Date(),
        })
        .where(eq(groupLinks.id, linkRow.id))
        .returning();

      await logLinkActivity({
        groupId: group.id,
        telegramChatId: group.telegramChatId,
        groupTitle: group.title,
        action: 'link_edited',
        actorTelegramId: req.profile?.telegramUserId || req.user?.uid,
        actorName: perm.actorName,
        targetLink: updated.inviteLink,
      });

      res.json({ ok: true, link: updated });
    } catch (err) {
      console.error('[GroupLinkSystem] POST /edit error:', err);
      res.status(500).json({ error: 'Failed to update invite link.' });
    }
  });

  app.post('/api/group-links/refresh', writeLimiter, requireAuth, async (req: AuthRequest, res) => {
    try {
      const parsed = refreshOrRevokeSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid refresh payload.' });
        return;
      }

      const [group] = await db
        .select()
        .from(groups)
        .where(eq(groups.id, parsed.data.groupId))
        .limit(1);
      if (!group) {
        res.status(404).json({ error: 'Group not found.' });
        return;
      }

      const perm = await assertWebGroupManagePermission(req, group);
      if (!perm.allowed) {
        res.status(403).json({ error: perm.reason || 'Forbidden.' });
        return;
      }

      const activeLinks = await db
        .select()
        .from(groupLinks)
        .where(
          and(eq(groupLinks.telegramChatId, group.telegramChatId), eq(groupLinks.status, 'active'))
        );

      for (const oldLink of activeLinks) {
        if (!oldLink.isCustom && /(?:t\.me|telegram\.me)\/(?:\+|joinchat\/)/i.test(oldLink.inviteLink)) {
          await revokeTelegramChatInviteLink({
            chatId: group.telegramChatId,
            inviteLink: oldLink.inviteLink,
          });
        }
        await db
          .update(groupLinks)
          .set({
            status: 'revoked',
            revokedAt: new Date(),
            revokedBy: perm.actorName,
            updatedAt: new Date(),
          })
          .where(eq(groupLinks.id, oldLink.id));
      }

      const created = await createOrSyncManagedGroupLink({
        group,
        actorTelegramId: req.profile?.telegramUserId || req.user?.uid || 'web',
        actorUsername: req.profile?.telegramHandle || null,
        actorName: perm.actorName,
        name: parsed.data.name || 'KRISH PRO Refreshed Link',
        forceNew: true,
      });

      if (!created.ok) {
        res.status(400).json({ error: created.error });
        return;
      }

      await logLinkActivity({
        groupId: group.id,
        telegramChatId: group.telegramChatId,
        groupTitle: group.title,
        action: 'link_refreshed',
        actorTelegramId: req.profile?.telegramUserId || req.user?.uid,
        actorName: perm.actorName,
        targetLink: created.linkRow.inviteLink,
      });

      res.json({ ok: true, link: created.linkRow });
    } catch (err) {
      console.error('[GroupLinkSystem] POST /refresh error:', err);
      res.status(500).json({ error: 'Failed to refresh group invite link.' });
    }
  });

  app.post('/api/group-links/revoke', writeLimiter, requireAuth, async (req: AuthRequest, res) => {
    try {
      const parsed = refreshOrRevokeSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid revoke payload.' });
        return;
      }

      const [group] = await db
        .select()
        .from(groups)
        .where(eq(groups.id, parsed.data.groupId))
        .limit(1);
      if (!group) {
        res.status(404).json({ error: 'Group not found.' });
        return;
      }

      const perm = await assertWebGroupManagePermission(req, group);
      if (!perm.allowed) {
        res.status(403).json({ error: perm.reason || 'Forbidden.' });
        return;
      }

      if (
        parsed.data.revokeAll &&
        req.profile?.role !== 'admin' &&
        group.registeredByUid !== req.profile?.uid &&
        !(group.ownerTelegramId && group.ownerTelegramId === req.profile?.telegramUserId)
      ) {
        res.status(403).json({ error: 'Owner privilege is required to revoke all invite links at once.' });
        return;
      }

      const activeLinks = await db
        .select()
        .from(groupLinks)
        .where(
          and(eq(groupLinks.telegramChatId, group.telegramChatId), eq(groupLinks.status, 'active'))
        )
        .orderBy(desc(groupLinks.createdAt));

      const targets = parsed.data.revokeAll
        ? activeLinks
        : parsed.data.linkId
          ? activeLinks.filter((l) => l.id === parsed.data.linkId)
          : activeLinks.slice(0, 1);

      if (targets.length === 0) {
        res.status(404).json({ error: 'No matching active invite link found.' });
        return;
      }

      for (const target of targets) {
        if (!target.isCustom && /(?:t\.me|telegram\.me)\/(?:\+|joinchat\/)/i.test(target.inviteLink)) {
          await revokeTelegramChatInviteLink({
            chatId: group.telegramChatId,
            inviteLink: target.inviteLink,
          });
        }
        await db
          .update(groupLinks)
          .set({
            status: 'revoked',
            revokedAt: new Date(),
            revokedBy: perm.actorName,
            updatedAt: new Date(),
          })
          .where(eq(groupLinks.id, target.id));

        await logLinkActivity({
          groupId: group.id,
          telegramChatId: group.telegramChatId,
          groupTitle: group.title,
          action: 'link_revoked',
          actorTelegramId: req.profile?.telegramUserId || req.user?.uid,
          actorName: perm.actorName,
          targetLink: target.inviteLink,
        });
      }

      res.json({ ok: true, revokedCount: targets.length });
    } catch (err) {
      console.error('[GroupLinkSystem] POST /revoke error:', err);
      res.status(500).json({ error: 'Failed to revoke invite link.' });
    }
  });

  app.get('/api/group-links/qr', optionalAuth, async (req: AuthRequest, res) => {
    try {
      const groupId = Number(req.query.groupId || 0);
      const linkId = req.query.linkId ? Number(req.query.linkId) : null;
      const theme = (['gold', 'purple', 'dark', 'classic'].includes(String(req.query.theme || ''))
        ? String(req.query.theme)
        : 'gold') as QrTheme;
      const format = req.query.format === 'png' ? 'png' : 'json';

      if (!Number.isInteger(groupId) || groupId <= 0) {
        res.status(400).json({ error: 'Valid groupId query parameter is required.' });
        return;
      }

      const [group] = await db.select().from(groups).where(eq(groups.id, groupId)).limit(1);
      if (!group) {
        res.status(404).json({ error: 'Group not found.' });
        return;
      }

      const viewerManage = req.profile
        ? await assertWebGroupManagePermission(req, group)
        : { allowed: false, actorName: 'Viewer' };

      let [linkRow] = linkId
        ? await db
            .select()
            .from(groupLinks)
            .where(
              and(eq(groupLinks.id, linkId), eq(groupLinks.telegramChatId, group.telegramChatId))
            )
            .limit(1)
        : await db
            .select()
            .from(groupLinks)
            .where(
              and(eq(groupLinks.telegramChatId, group.telegramChatId), eq(groupLinks.status, 'active'))
            )
            .orderBy(desc(groupLinks.isPrimary), desc(groupLinks.createdAt))
            .limit(1);

      if (!linkRow) {
        const exported = await exportTelegramChatInviteLink({
          chatId: group.telegramChatId,
        }).catch(() => null);
        const fallbackUrl =
          (exported?.ok ? exported.inviteLink : null) ||
          (group.username ? `https://t.me/${group.username.replace(/^@+/, '')}` : null);
        if (!fallbackUrl) {
          res.status(404).json({ error: 'No active invite link available yet. Create one first.' });
          return;
        }
        linkRow = await upsertInviteLinkRow({
          group,
          inviteLink: fallbackUrl,
          name: 'Primary Group Link',
          isPrimary: true,
          status: 'active',
        });
      }

      if (linkRow.isPrivate && !viewerManage.allowed) {
        res.status(403).json({ error: 'Private invite link QR is restricted to group administrators.' });
        return;
      }

      const qr = await generateStyledQrCode({
        text: linkRow.inviteLink,
        theme,
        size: 560,
      });

      if (format === 'png') {
        res.setHeader('Content-Type', 'image/png');
        res.setHeader(
          'Content-Disposition',
          `inline; filename="group-link-qr-${group.id}.png"`
        );
        res.send(qr.pngBuffer);
        return;
      }

      res.json({
        ok: true,
        inviteLink: linkRow.inviteLink,
        theme,
        themeLabel: qr.themeLabel,
        svg: qr.svg,
        dataUrl: `data:image/png;base64,${qr.pngBuffer.toString('base64')}`,
      });
    } catch (err) {
      console.error('[GroupLinkSystem] GET /qr error:', err);
      res.status(500).json({ error: 'Failed to generate group link QR code.' });
    }
  });

  app.get('/api/group-links/firestore-mirror-bundle', requireAuth, async (req: AuthRequest, res) => {
    try {
      const groupId = Number(req.query.groupId || 0);
      if (!Number.isInteger(groupId) || groupId <= 0) {
        res.status(400).json({ error: 'Valid groupId is required.' });
        return;
      }

      const [group] = await db.select().from(groups).where(eq(groups.id, groupId)).limit(1);
      if (!group) {
        res.status(404).json({ error: 'Group not found.' });
        return;
      }

      const perm = await assertWebGroupManagePermission(req, group);
      if (!perm.allowed) {
        res.status(403).json({ error: perm.reason || 'Forbidden.' });
        return;
      }

      const [stats, linkRows, recentTrackingRows, topReferrers, logRows] = await Promise.all([
        getGroupInviteStatsSummary(group.telegramChatId),
        db
          .select()
          .from(groupLinks)
          .where(eq(groupLinks.telegramChatId, group.telegramChatId))
          .orderBy(desc(groupLinks.createdAt))
          .limit(40),
        db
          .select()
          .from(inviteTracking)
          .where(eq(inviteTracking.telegramChatId, group.telegramChatId))
          .orderBy(desc(inviteTracking.joinedAt))
          .limit(50),
        db
          .select()
          .from(referralPoints)
          .where(eq(referralPoints.telegramChatId, group.telegramChatId))
          .orderBy(desc(referralPoints.points))
          .limit(25),
        db
          .select()
          .from(linkActivityLogs)
          .where(eq(linkActivityLogs.telegramChatId, group.telegramChatId))
          .orderBy(desc(linkActivityLogs.createdAt))
          .limit(30),
      ]);

      const periods = getUtcPeriodKeys();
      const payload: GroupLinkMirrorPayload = {
        group: {
          telegramChatId: group.telegramChatId,
          title: group.title,
          username: group.username,
          chatType: group.chatType,
          memberCount: group.memberCount,
          botStatus: group.botStatus,
          isActive: group.isActive,
          isVerified: group.isVerified,
        },
        statistics: {
          telegramChatId: group.telegramChatId,
          groupTitle: group.title,
          totalMembers: group.memberCount,
          activeLinks: stats.activeLinksCount,
          totalInvites: stats.totalInvites,
          todayInvites: stats.today,
          weeklyInvites: stats.weekly,
          monthlyInvites: stats.monthly,
          spamBlocked: stats.spamBlockedCount,
        },
        links: linkRows.map((l) => ({
          linkHash: l.linkHash,
          telegramChatId: l.telegramChatId,
          groupTitle: l.groupTitle || group.title,
          inviteLink: l.inviteLink,
          name: l.name,
          creatorTelegramId: l.creatorTelegramId,
          creatorName: l.creatorName,
          isPrimary: l.isPrimary,
          isCustom: l.isCustom,
          isPrivate: l.isPrivate,
          createsJoinRequest: l.createsJoinRequest,
          memberLimit: l.memberLimit,
          usageCount: l.usageCount,
          status:
            l.status === 'revoked' || l.status === 'expired' ? l.status : 'active',
        })),
        recentTracking: recentTrackingRows.map((t) => ({
          dedupKey: t.dedupKey,
          telegramChatId: t.telegramChatId,
          inviteLinkHash: t.linkHash,
          linkName: t.linkName,
          inviterTelegramId: t.inviterTelegramId,
          inviterName: t.inviterName,
          invitedUserId: t.invitedUserId,
          invitedName: t.invitedName,
          isDuplicateOrSpam: t.isDuplicateOrSpam,
          pointsAwarded: t.pointsAwarded,
        })),
        referralPoints: topReferrers.map((r) => ({
          telegramChatId: r.telegramChatId,
          telegramUserId: r.telegramUserId,
          displayName: r.displayName,
          username: r.username || '',
          points: r.points,
          validInvites: r.validInvites,
          dailyInvites: r.dailyKey === periods.dailyKey ? r.dailyInvites : 0,
          weeklyInvites: r.weeklyKey === periods.weeklyKey ? r.weeklyInvites : 0,
          monthlyInvites: r.monthlyKey === periods.monthlyKey ? r.monthlyInvites : 0,
        })),
        recentLogs: logRows.map((lg) => ({
          id: lg.id,
          telegramChatId: lg.telegramChatId,
          action: lg.action,
          actorTelegramId: lg.actorTelegramId || '',
          actorName: lg.actorName,
          summary: `${lg.action}${lg.targetLink ? ` (${lg.targetLink})` : ''}`,
        })),
      };

      res.json(payload);
    } catch (err) {
      console.error('[GroupLinkSystem] GET /firestore-mirror-bundle error:', err);
      res.status(500).json({ error: 'Unable to prepare Firestore sync bundle.' });
    }
  });
}
