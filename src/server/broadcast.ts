import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { and, desc, eq, inArray, lte, or, sql } from 'drizzle-orm';
import type { PoolClient } from 'pg';
import { createPool, db, isTransientPgError, withDbRetry } from '../db/index.ts';
import {
  broadcastJobs,
  broadcastLogs,
  broadcastRecipients,
  channels,
  groups,
  profiles,
  systemSettings,
  telegramUsers,
} from '../db/schema.ts';
import { writeAuditLog } from '../db/users.ts';
import { getActiveBotContext, runWithBotContext } from './bot-context.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import {
  checkBotDestinationPermissions,
  isPublicHttpsUrl,
  isTelegramEntityParseError,
  pinTelegramChatMessage,
  sendTelegramMediaMessage,
  sendTelegramMessage,
  verifyAndFetchTelegramChannel,
  verifyAndFetchTelegramGroup,
} from './telegram.ts';
import {
  countUserBroadcastJobsToday,
  createNotification,
  getOrCreateUserPermissions,
} from './platform.ts';

export type BroadcastTargetType = 'group' | 'channel' | 'user';
export type BroadcastMessageType =
  | 'text'
  | 'photo'
  | 'video'
  | 'document'
  | 'audio'
  | 'voice'
  | 'animation';
export type BroadcastMediaSource = 'file_id' | 'upload' | 'url';

export interface InlineUrlButton {
  text: string;
  url: string;
}

export const BROADCAST_MEDIA_DIR = path.resolve('/tmp/krish-broadcast-media');
export const MAX_BROADCAST_MEDIA_BYTES = 15 * 1024 * 1024; // 15 MB

const ALLOWED_MEDIA_MIME_TYPES: Record<'photo' | 'video' | 'document', Set<string>> = {
  photo: new Set(['image/jpeg', 'image/png', 'image/webp']),
  video: new Set(['video/mp4', 'video/quicktime', 'video/webm']),
  document: new Set([
    'application/pdf',
    'text/plain',
    'text/csv',
    'application/zip',
    'application/x-zip-compressed',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'image/jpeg',
    'image/png',
  ]),
};

const MIME_TO_EXT: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'video/mp4': '.mp4',
  'video/quicktime': '.mov',
  'video/webm': '.webm',
  'application/pdf': '.pdf',
  'text/plain': '.txt',
  'text/csv': '.csv',
  'application/zip': '.zip',
  'application/x-zip-compressed': '.zip',
  'application/msword': '.doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'application/vnd.ms-excel': '.xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
};

const BROADCAST_SCHEDULER_LOCK_KEY = 889123452;
const activeRunningJobs = new Set<number>();
let emergencyStopRequested = false;
let schedulerTimer: ReturnType<typeof setInterval> | null = null;

export function validateInlineButtons(
  input: unknown
): { ok: true; buttons: InlineUrlButton[][] } | { ok: false; error: string } {
  if (!input) return { ok: true, buttons: [] };
  if (!Array.isArray(input)) {
    return { ok: false, error: 'Inline buttons must be an array of button rows.' };
  }

  const rows: InlineUrlButton[][] = [];
  for (const rawRow of input) {
    const rowItems = Array.isArray(rawRow) ? rawRow : [rawRow];
    const cleanRow: InlineUrlButton[] = [];
    for (const item of rowItems) {
      if (!item || typeof item !== 'object') {
        return { ok: false, error: 'Invalid inline button item.' };
      }
      const btn = item as { text?: unknown; url?: unknown };
      const text = typeof btn.text === 'string' ? btn.text.trim() : '';
      const url = typeof btn.url === 'string' ? btn.url.trim() : '';
      if (!text || text.length > 64) {
        return { ok: false, error: 'Button label must be 1 to 64 characters.' };
      }
      if (!url || !isPublicHttpsUrl(url)) {
        return {
          ok: false,
          error: `Button URL "${url}" must be a valid public https:// URL.`,
        };
      }
      cleanRow.push({ text, url });
    }
    if (cleanRow.length > 0) {
      rows.push(cleanRow);
    }
  }

  if (rows.length > 8) {
    return { ok: false, error: 'Maximum 8 inline button rows allowed per broadcast.' };
  }
  return { ok: true, buttons: rows };
}

export function resolveSafeUploadPath(mediaRef: string): string | null {
  if (!mediaRef || !/^[a-zA-Z0-9._-]{8,120}$/.test(mediaRef)) {
    return null;
  }
  const safeBase = path.basename(mediaRef);
  const resolved = path.resolve(BROADCAST_MEDIA_DIR, safeBase);
  if (!resolved.startsWith(BROADCAST_MEDIA_DIR + path.sep)) {
    return null;
  }
  return resolved;
}

export async function saveUploadedBroadcastMedia(params: {
  mediaType: 'photo' | 'video' | 'document';
  filename: string;
  mimeType: string;
  base64Data: string;
}): Promise<
  | { ok: true; mediaRef: string; filename: string; mimeType: string; byteLength: number }
  | { ok: false; error: string }
> {
  const allowed = ALLOWED_MEDIA_MIME_TYPES[params.mediaType];
  const normalizedMime = params.mimeType.trim().toLowerCase();
  if (!allowed || !allowed.has(normalizedMime)) {
    return {
      ok: false,
      error: `Unsupported MIME type "${normalizedMime}" for ${params.mediaType}.`,
    };
  }

  const cleanedBase64 = params.base64Data.replace(/^data:[^;]+;base64,/, '').trim();
  const buffer = Buffer.from(cleanedBase64, 'base64');
  if (buffer.length === 0) {
    return { ok: false, error: 'Uploaded file is empty.' };
  }
  if (buffer.length > MAX_BROADCAST_MEDIA_BYTES) {
    return { ok: false, error: 'Media file exceeds the 15 MB upload limit.' };
  }

  await fs.promises.mkdir(BROADCAST_MEDIA_DIR, { recursive: true });
  const ext = MIME_TO_EXT[normalizedMime] || '.bin';
  const mediaRef = `${crypto.randomUUID()}${ext}`;
  const targetPath = resolveSafeUploadPath(mediaRef);
  if (!targetPath) {
    return { ok: false, error: 'Failed to allocate safe media path.' };
  }

  await fs.promises.writeFile(targetPath, buffer);
  const safeFilename = params.filename
    .replace(/[^a-zA-Z0-9._ -]/g, '_')
    .slice(0, 100) || `media${ext}`;

  return {
    ok: true,
    mediaRef,
    filename: safeFilename,
    mimeType: normalizedMime,
    byteLength: buffer.length,
  };
}

export async function writeBroadcastLog(params: {
  jobId: number;
  recipientId?: number | null;
  telegramChatId?: string | null;
  level?: 'info' | 'warn' | 'error';
  event: string;
  message: string;
  details?: Record<string, unknown> | null;
}) {
  try {
    await db.insert(broadcastLogs).values({
      jobId: params.jobId,
      recipientId: params.recipientId ?? null,
      telegramChatId: params.telegramChatId ?? null,
      level: params.level || 'info',
      event: params.event,
      message: params.message,
      details: params.details ?? null,
    });
  } catch (err) {
    console.error('[Broadcast Log Error]', err);
  }
}

export interface StoredTelegramAdmins {
  userIds: string[];
  handles: string[];
}

export async function getStoredTelegramAdmins(): Promise<StoredTelegramAdmins> {
  try {
    const rows = await db
      .select()
      .from(systemSettings)
      .where(eq(systemSettings.settingKey, 'telegram_admin_ids'))
      .limit(1);

    if (rows.length === 0) {
      return { userIds: [], handles: [] };
    }
    const raw = rows[0].settingValue as { userIds?: unknown; handles?: unknown } | null;
    const userIds = Array.isArray(raw?.userIds)
      ? raw.userIds.map((v) => String(v).trim()).filter((v) => /^\d+$/.test(v))
      : [];
    const handles = Array.isArray(raw?.handles)
      ? raw.handles
          .map((v) => String(v).replace(/^@/, '').trim().toLowerCase())
          .filter(Boolean)
      : [];
    return { userIds, handles };
  } catch {
    return { userIds: [], handles: [] };
  }
}

export async function saveStoredTelegramAdmins(
  next: StoredTelegramAdmins,
  updatedByUid?: string | null
): Promise<StoredTelegramAdmins> {
  const cleaned: StoredTelegramAdmins = {
    userIds: Array.from(new Set(next.userIds.map((v) => v.trim()).filter((v) => /^\d+$/.test(v)))),
    handles: Array.from(
      new Set(
        next.handles
          .map((v) => v.replace(/^@/, '').trim().toLowerCase())
          .filter((v) => /^[a-z0-9_]{3,64}$/.test(v))
      )
    ),
  };

  const now = new Date();
  await db
    .insert(systemSettings)
    .values({
      settingKey: 'telegram_admin_ids',
      settingValue: cleaned,
      updatedByUid: updatedByUid ?? null,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: systemSettings.settingKey,
      set: {
        settingValue: cleaned,
        updatedByUid: updatedByUid ?? null,
        updatedAt: now,
      },
    });

  return cleaned;
}

export async function getAllAuthorizedTelegramAdminIds(): Promise<string[]> {
  const ids = new Set<string>();
  const envAdminIds = (process.env.TELEGRAM_ADMIN_IDS || '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^\d+$/.test(s));
  for (const id of envAdminIds) ids.add(id);

  const stored = await getStoredTelegramAdmins();
  for (const id of stored.userIds) ids.add(id);

  try {
    const adminProfiles = await db
      .select({ telegramUserId: profiles.telegramUserId })
      .from(profiles)
      .where(eq(profiles.role, 'admin'));
    for (const p of adminProfiles) {
      if (p.telegramUserId && /^\d+$/.test(p.telegramUserId.trim())) {
        ids.add(p.telegramUserId.trim());
      }
    }
  } catch {
    // Ignore transient errors during startup menu sync
  }

  return Array.from(ids);
}

export async function isAuthorizedTelegramAdmin(
  telegramUserId: number | string | undefined,
  telegramUsername?: string | null
): Promise<{
  authorized: boolean;
  profileUid: string | null;
  profileEmail: string | null;
}> {
  if (!telegramUserId) {
    return { authorized: false, profileUid: null, profileEmail: null };
  }

  const userIdStr = String(telegramUserId).trim();
  const envAdminIds = (process.env.TELEGRAM_ADMIN_IDS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  if (envAdminIds.includes(userIdStr)) {
    const matched = await db
      .select({ uid: profiles.uid, email: profiles.email })
      .from(profiles)
      .where(and(eq(profiles.role, 'admin'), eq(profiles.telegramUserId, userIdStr)))
      .limit(1);
    return {
      authorized: true,
      profileUid: matched[0]?.uid ?? null,
      profileEmail: matched[0]?.email ?? 'env-telegram-admin',
    };
  }

  const normalizedHandle = telegramUsername
    ? telegramUsername.replace(/^@/, '').trim().toLowerCase()
    : null;

  const [adminProfiles, storedAdmins] = await Promise.all([
    db
      .select({
        uid: profiles.uid,
        email: profiles.email,
        telegramUserId: profiles.telegramUserId,
        telegramHandle: profiles.telegramHandle,
      })
      .from(profiles)
      .where(eq(profiles.role, 'admin')),
    getStoredTelegramAdmins(),
  ]);

  for (const p of adminProfiles) {
    if (p.telegramUserId && p.telegramUserId.trim() === userIdStr) {
      return { authorized: true, profileUid: p.uid, profileEmail: p.email };
    }
    if (
      normalizedHandle &&
      p.telegramHandle &&
      p.telegramHandle.replace(/^@/, '').trim().toLowerCase() === normalizedHandle
    ) {
      return { authorized: true, profileUid: p.uid, profileEmail: p.email };
    }
  }

  if (
    storedAdmins.userIds.includes(userIdStr) ||
    (normalizedHandle && storedAdmins.handles.includes(normalizedHandle))
  ) {
    return {
      authorized: true,
      profileUid: null,
      profileEmail: normalizedHandle ? `@${normalizedHandle}` : `tg:${userIdStr}`,
    };
  }

  return { authorized: false, profileUid: null, profileEmail: null };
}

export interface TelegramActorContext {
  isAdmin: boolean;
  profile: typeof profiles.$inferSelect | null;
  profileUid: string | null;
  profileEmail: string | null;
}

export async function getTelegramActorContext(
  telegramUserId: number | string | undefined,
  telegramUsername?: string | null
): Promise<TelegramActorContext> {
  const adminCheck = await isAuthorizedTelegramAdmin(telegramUserId, telegramUsername);
  if (!telegramUserId) {
    return { isAdmin: false, profile: null, profileUid: null, profileEmail: null };
  }

  const userIdStr = String(telegramUserId).trim();
  const normalizedHandle = telegramUsername
    ? telegramUsername.replace(/^@/, '').trim().toLowerCase()
    : null;

  const allProfiles = await db.select().from(profiles);
  const matched =
    allProfiles.find(
      (p) =>
        (p.telegramUserId && p.telegramUserId.trim() === userIdStr) ||
        (normalizedHandle &&
          p.telegramHandle &&
          p.telegramHandle.replace(/^@/, '').trim().toLowerCase() === normalizedHandle)
    ) ?? null;

  return {
    isAdmin: adminCheck.authorized || matched?.role === 'admin',
    profile: matched,
    profileUid: adminCheck.profileUid ?? matched?.uid ?? null,
    profileEmail: adminCheck.profileEmail ?? matched?.email ?? null,
  };
}

export async function registerAuthorizedChannel(
  chatIdentifier: string,
  registeredByUid: string | null
): Promise<
  | { ok: true; channel: typeof channels.$inferSelect }
  | { ok: false; error: string }
> {
  const verified = await verifyAndFetchTelegramChannel(chatIdentifier);
  if (!verified.ok) {
    return { ok: false, error: verified.error };
  }

  const c = verified.channel;
  const now = new Date();
  const upserted = await db
    .insert(channels)
    .values({
      telegramChatId: c.telegramChatId,
      title: c.title,
      username: c.username,
      description: c.description,
      memberCount: c.memberCount,
      botStatus: c.botStatus,
      canPostMessages: c.canPostMessages,
      canPinMessages: c.canPinMessages,
      isAuthorized: true,
      isActive: true,
      registeredByUid,
      lastSyncedAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: channels.telegramChatId,
      set: {
        title: c.title,
        username: c.username,
        description: c.description,
        memberCount: c.memberCount,
        botStatus: c.botStatus,
        canPostMessages: c.canPostMessages,
        canPinMessages: c.canPinMessages,
        isAuthorized: true,
        isActive: true,
        lastSyncedAt: now,
        updatedAt: now,
      },
    })
    .returning();

  await writeAuditLog({
    actorUid: registeredByUid,
    action: 'channel_registered',
    targetType: 'channel',
    targetId: String(upserted[0].id),
    status: 'success',
    details: {
      telegramChatId: c.telegramChatId,
      title: c.title,
      username: c.username,
      memberCount: c.memberCount,
      canPostMessages: c.canPostMessages,
      canPinMessages: c.canPinMessages,
    },
  });

  return { ok: true, channel: upserted[0] };
}

export async function registerAuthorizedGroupViaCommand(
  chatIdentifier: string,
  registeredByUid: string | null
): Promise<
  | { ok: true; group: typeof groups.$inferSelect }
  | { ok: false; error: string }
> {
  const verified = await verifyAndFetchTelegramGroup(chatIdentifier);
  if (!verified.ok) {
    return { ok: false, error: verified.error };
  }

  const g = verified.group;
  const now = new Date();
  const upserted = await db
    .insert(groups)
    .values({
      telegramChatId: g.telegramChatId,
      title: g.title,
      username: g.username,
      chatType: g.chatType,
      description: g.description,
      memberCount: g.memberCount,
      baselineMemberCount: g.memberCount,
      botStatus: g.botStatus,
      isVerified: true,
      isActive: true,
      registeredByUid,
      lastSyncedAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: groups.telegramChatId,
      set: {
        title: g.title,
        username: g.username,
        chatType: g.chatType,
        description: g.description,
        memberCount: g.memberCount,
        botStatus: g.botStatus,
        isVerified: true,
        isActive: true,
        lastSyncedAt: now,
        updatedAt: now,
      },
    })
    .returning();

  await writeAuditLog({
    actorUid: registeredByUid,
    action: 'group_registered',
    targetType: 'group',
    targetId: String(upserted[0].id),
    status: 'success',
    details: {
      telegramChatId: g.telegramChatId,
      title: g.title,
      memberCount: g.memberCount,
      botStatus: g.botStatus,
    },
  });

  return { ok: true, group: upserted[0] };
}

export async function listRegisteredDestinations(ownerUid?: string) {
  const [groupRows, channelRows] = await Promise.all([
    db
      .select({
        id: groups.id,
        telegramChatId: groups.telegramChatId,
        title: groups.title,
        username: groups.username,
        chatType: groups.chatType,
        memberCount: groups.memberCount,
        botStatus: groups.botStatus,
        isVerified: groups.isVerified,
        isActive: groups.isActive,
        registeredByUid: groups.registeredByUid,
        lastSyncedAt: groups.lastSyncedAt,
      })
      .from(groups)
      .where(ownerUid ? eq(groups.registeredByUid, ownerUid) : undefined)
      .orderBy(desc(groups.isActive), desc(groups.memberCount)),
    db
      .select()
      .from(channels)
      .where(ownerUid ? eq(channels.registeredByUid, ownerUid) : undefined)
      .orderBy(desc(channels.isActive), desc(channels.memberCount)),
  ]);

  return { groups: groupRows, channels: channelRows };
}

export async function syncChannelStatus(channelId: number) {
  const rows = await db.select().from(channels).where(eq(channels.id, channelId)).limit(1);
  if (rows.length === 0) return { ok: false as const, error: 'Channel not found.' };

  const target = rows[0];
  const perm = await checkBotDestinationPermissions(target.telegramChatId, 'channel');
  const now = new Date();

  const updated = await db
    .update(channels)
    .set({
      title: perm.title || target.title,
      botStatus: perm.botStatus,
      canPostMessages: perm.canSend,
      canPinMessages: perm.canPin,
      isActive: perm.ok && perm.canSend,
      lastSyncedAt: now,
      updatedAt: now,
    })
    .where(eq(channels.id, channelId))
    .returning();

  return { ok: true as const, channel: updated[0], permissionCheck: perm };
}

export async function createBroadcastJob(params: {
  title?: string;
  targetType: BroadcastTargetType;
  selectionMode: 'all' | 'selected';
  destinationIds?: number[];
  telegramChatIds?: string[];
  messageType: BroadcastMessageType;
  textContent: string;
  mediaSource?: BroadcastMediaSource | null;
  mediaRef?: string | null;
  mediaFilename?: string | null;
  mediaMimeType?: string | null;
  inlineButtons?: InlineUrlButton[][];
  pinMessage?: boolean;
  dryRun?: boolean;
  scheduledFor?: Date | null;
  createdByUid?: string | null;
  createdByTelegramId?: string | null;
  enforceOwnerScopeUid?: string | null; // When set (non-admin user), restricts strictly to owned destinations + quotas
  source: 'dashboard' | 'telegram';
}): Promise<
  | {
      ok: true;
      job: typeof broadcastJobs.$inferSelect;
      recipients: Array<typeof broadcastRecipients.$inferSelect>;
    }
  | { ok: false; error: string }
> {
  const textContent = (params.textContent || '').trim();
  if (params.messageType === 'text' && !textContent) {
    return { ok: false, error: 'Broadcast text message cannot be empty.' };
  }
  if (params.messageType !== 'text') {
    if (!params.mediaRef || !params.mediaSource) {
      return { ok: false, error: `A ${params.messageType} file, URL, or Telegram file_id is required.` };
    }
    if (params.mediaSource === 'url' && !isPublicHttpsUrl(params.mediaRef)) {
      return { ok: false, error: 'Media URL must be a valid public https:// URL.' };
    }
    if (params.mediaSource === 'upload' && !resolveSafeUploadPath(params.mediaRef)) {
      return { ok: false, error: 'Invalid uploaded media reference.' };
    }
  }

  const buttonCheck = validateInlineButtons(params.inlineButtons || []);
  if (!buttonCheck.ok) {
    return { ok: false, error: buttonCheck.error };
  }

  // Enforce account-level broadcast permissions and quotas for non-admin users
  let maxRecipientsAllowed: number | null = null;
  if (params.enforceOwnerScopeUid) {
    if (params.targetType === 'user') {
      return {
        ok: false,
        error: 'Direct user broadcast (/broadcast) is restricted to platform administrators.',
      };
    }
    const perms = await getOrCreateUserPermissions(params.enforceOwnerScopeUid);
    if (params.targetType === 'group' && !perms.canBroadcastGroups) {
      return {
        ok: false,
        error: 'Group Broadcast is currently disabled for your account. Contact an administrator.',
      };
    }
    if (params.targetType === 'channel' && !perms.canBroadcastChannels) {
      return {
        ok: false,
        error: 'Channel Broadcast is currently disabled for your account. Contact an administrator.',
      };
    }
    if (!params.dryRun) {
      const todayJobs = await countUserBroadcastJobsToday(params.enforceOwnerScopeUid);
      if (todayJobs >= perms.dailyBroadcastLimit) {
        return {
          ok: false,
          error: `Daily live broadcast limit reached (${todayJobs}/${perms.dailyBroadcastLimit}). You can still run Dry-Run checks or wait until UTC midnight.`,
        };
      }
    }
    maxRecipientsAllowed = perms.maxRecipientsPerJob;
  }

  // Resolve ONLY eligible registered recipients (groups, channels, or opted-in DM users)
  let destinations: Array<{ id: number; telegramChatId: string; title: string }> = [];

  if (params.targetType === 'user') {
    const eligibleUsers = await db
      .select({
        id: telegramUsers.id,
        telegramUserId: telegramUsers.telegramUserId,
        firstName: telegramUsers.firstName,
        lastName: telegramUsers.lastName,
        username: telegramUsers.username,
      })
      .from(telegramUsers)
      .where(and(eq(telegramUsers.canReceiveDm, true), eq(telegramUsers.isBlocked, false)))
      .orderBy(desc(telegramUsers.lastInteractionAt));

    const mapped = eligibleUsers.map((u) => {
      const fullName = [u.firstName, u.lastName].filter(Boolean).join(' ').trim();
      const label = fullName || (u.username ? `@${u.username}` : `User ${u.telegramUserId}`);
      return {
        id: u.id,
        telegramChatId: u.telegramUserId.trim(),
        title: label,
      };
    });

    if (params.selectionMode === 'selected') {
      const idSet = new Set(params.destinationIds || []);
      const chatSet = new Set((params.telegramChatIds || []).map((c) => c.trim()));
      destinations = mapped.filter(
        (u) => idSet.has(u.id) || chatSet.has(u.telegramChatId)
      );
    } else {
      destinations = mapped;
    }
  } else if (params.targetType === 'group') {
    const allActiveGroups = await db
      .select({
        id: groups.id,
        telegramChatId: groups.telegramChatId,
        title: groups.title,
      })
      .from(groups)
      .where(
        params.enforceOwnerScopeUid
          ? and(
              eq(groups.isActive, true),
              eq(groups.isVerified, true),
              eq(groups.registeredByUid, params.enforceOwnerScopeUid)
            )
          : and(eq(groups.isActive, true), eq(groups.isVerified, true))
      );

    if (params.selectionMode === 'selected') {
      const idSet = new Set(params.destinationIds || []);
      const chatSet = new Set((params.telegramChatIds || []).map((c) => c.trim()));
      destinations = allActiveGroups.filter(
        (g) => idSet.has(g.id) || chatSet.has(g.telegramChatId)
      );
    } else {
      destinations = allActiveGroups;
    }
  } else {
    let allActiveChannels = await db
      .select({
        id: channels.id,
        telegramChatId: channels.telegramChatId,
        title: channels.title,
      })
      .from(channels)
      .where(
        params.enforceOwnerScopeUid
          ? and(
              eq(channels.isActive, true),
              eq(channels.isAuthorized, true),
              eq(channels.canPostMessages, true),
              eq(channels.registeredByUid, params.enforceOwnerScopeUid)
            )
          : and(
              eq(channels.isActive, true),
              eq(channels.isAuthorized, true),
              eq(channels.canPostMessages, true)
            )
      );

    // If no channel currently shows canPostMessages=true, re-sync authorized channels live via Telegram API
    if (allActiveChannels.length === 0) {
      const candidateChannels = await db
        .select({ id: channels.id, title: channels.title, telegramChatId: channels.telegramChatId })
        .from(channels)
        .where(
          params.enforceOwnerScopeUid
            ? and(
                eq(channels.isAuthorized, true),
                eq(channels.registeredByUid, params.enforceOwnerScopeUid)
              )
            : eq(channels.isAuthorized, true)
        )
        .limit(5);

      const permissionFailureNotes: string[] = [];
      for (const cand of candidateChannels) {
        const synced = await syncChannelStatus(cand.id);
        if (synced.ok && synced.channel.isActive && synced.channel.canPostMessages) {
          allActiveChannels.push({
            id: synced.channel.id,
            telegramChatId: synced.channel.telegramChatId,
            title: synced.channel.title,
          });
        } else if (synced.ok && synced.permissionCheck.error) {
          permissionFailureNotes.push(`${cand.title}: ${synced.permissionCheck.error}`);
        }
      }

      if (allActiveChannels.length === 0 && permissionFailureNotes.length > 0) {
        return {
          ok: false,
          error: `Registered channel(s) failed live Telegram permission verification — ${permissionFailureNotes.join('; ')}`,
        };
      }
    }

    if (params.selectionMode === 'selected') {
      const idSet = new Set(params.destinationIds || []);
      const chatSet = new Set((params.telegramChatIds || []).map((c) => c.trim()));
      destinations = allActiveChannels.filter(
        (c) => idSet.has(c.id) || chatSet.has(c.telegramChatId)
      );
    } else {
      destinations = allActiveChannels;
    }
  }

  // Deduplicate destinations by normalized telegramChatId so counts and deliveries never duplicate
  const seenChatIds = new Set<string>();
  destinations = destinations.filter((d) => {
    const key = String(d.telegramChatId || '').trim();
    if (!key || seenChatIds.has(key)) return false;
    seenChatIds.add(key);
    return true;
  });

  if (destinations.length === 0) {
    return {
      ok: false,
      error:
        params.targetType === 'user'
          ? 'No eligible registered users found. Users become eligible when they start a private chat (/start) with the bot and have not blocked it.'
          : params.targetType === 'group'
          ? params.enforceOwnerScopeUid
            ? 'No active authorized groups owned by your account matched your selection. Connect your group first.'
            : 'No active authorized groups matched your selection. Register at least one group first.'
          : params.enforceOwnerScopeUid
            ? 'No active authorized channels owned by your account with Post Messages permission matched your selection. Connect your channel first.'
            : 'No active authorized channels with posting permissions matched your selection. Add the bot as channel admin with Post Messages permission and run /addchannel.',
    };
  }

  if (maxRecipientsAllowed !== null && destinations.length > maxRecipientsAllowed) {
    return {
      ok: false,
      error: `Selected ${destinations.length} destinations exceeds your account limit of ${maxRecipientsAllowed} recipients per broadcast.`,
    };
  }

  const targetLabel =
    params.targetType === 'user'
      ? 'User'
      : params.targetType === 'channel'
      ? 'Channel'
      : 'Group';
  const derivedTitle =
    (params.title || '').trim() ||
    `${targetLabel} Broadcast (${textContent.slice(0, 40) || params.messageType})`;

  const insertedJobs = await db
    .insert(broadcastJobs)
    .values({
      title: derivedTitle,
      targetType: params.targetType,
      selectionMode: params.selectionMode,
      messageType: params.messageType,
      textContent,
      mediaSource: params.mediaSource ?? null,
      mediaRef: params.mediaRef ?? null,
      mediaFilename: params.mediaFilename ?? null,
      mediaMimeType: params.mediaMimeType ?? null,
      inlineButtons: buttonCheck.buttons,
      pinMessage: Boolean(params.pinMessage),
      dryRun: Boolean(params.dryRun),
      status: 'awaiting_confirmation',
      totalRecipients: destinations.length,
      scheduledFor: params.scheduledFor ?? null,
      createdByUid: params.createdByUid ?? null,
      createdByTelegramId: params.createdByTelegramId ?? null,
      source: params.source,
    })
    .returning();

  const job = insertedJobs[0];

  // Unique index uq_broadcast_recipients_job_chat prevents duplicate recipients per job
  const insertedRecipients = await db
    .insert(broadcastRecipients)
    .values(
      destinations.map((d) => ({
        jobId: job.id,
        destinationType: params.targetType,
        destinationId: d.id,
        telegramChatId: d.telegramChatId,
        destinationTitle: d.title,
        status: 'pending',
      }))
    )
    .onConflictDoNothing({
      target: [broadcastRecipients.jobId, broadcastRecipients.telegramChatId],
    })
    .returning();

  await writeBroadcastLog({
    jobId: job.id,
    event: 'job_created',
    message: `Created ${params.targetType} broadcast job #${job.id} (${insertedRecipients.length} recipient(s), dryRun=${Boolean(params.dryRun)}).`,
    details: {
      targetType: params.targetType,
      messageType: params.messageType,
      recipientCount: insertedRecipients.length,
      pinMessage: Boolean(params.pinMessage),
      dryRun: Boolean(params.dryRun),
      scheduledFor: params.scheduledFor?.toISOString() ?? null,
      source: params.source,
    },
  });

  return { ok: true, job, recipients: insertedRecipients };
}

async function sleepMs(ms: number) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function refreshJobCounters(jobId: number) {
  const counts = await db
    .select({
      status: broadcastRecipients.status,
      cnt: sql<number>`count(*)::int`,
    })
    .from(broadcastRecipients)
    .where(eq(broadcastRecipients.jobId, jobId))
    .groupBy(broadcastRecipients.status);

  let sent = 0;
  let failed = 0;
  let skipped = 0;
  let total = 0;
  for (const row of counts) {
    total += row.cnt;
    if (row.status === 'sent' || row.status === 'dry_run_ok') sent += row.cnt;
    else if (row.status === 'failed') failed += row.cnt;
    else if (row.status === 'skipped') skipped += row.cnt;
  }

  await db
    .update(broadcastJobs)
    .set({
      totalRecipients: total,
      sentCount: sent,
      failedCount: failed,
      skippedCount: skipped,
      updatedAt: new Date(),
    })
    .where(eq(broadcastJobs.id, jobId));

  return { total, sent, failed, skipped };
}

export async function confirmAndStartBroadcastJob(
  jobId: number,
  options?: {
    dryRunOverride?: boolean;
    actorUid?: string | null;
    actorEmail?: string | null;
    actorTelegramId?: string | null;
    awaitCompletion?: boolean;
  }
): Promise<
  | { ok: true; job: typeof broadcastJobs.$inferSelect }
  | { ok: false; error: string }
> {
  const rows = await db
    .select()
    .from(broadcastJobs)
    .where(eq(broadcastJobs.id, jobId))
    .limit(1);

  if (rows.length === 0) {
    return { ok: false, error: `Broadcast job #${jobId} not found.` };
  }

  const job = rows[0];
  if (job.status !== 'awaiting_confirmation' && job.status !== 'draft') {
    return {
      ok: false,
      error: `Broadcast job #${jobId} cannot be confirmed from status "${job.status}".`,
    };
  }

  const effectiveDryRun =
    typeof options?.dryRunOverride === 'boolean' ? options.dryRunOverride : job.dryRun;
  const now = new Date();
  const isFutureSchedule = Boolean(
    !effectiveDryRun && job.scheduledFor && job.scheduledFor.getTime() > now.getTime() + 5000
  );

  const nextStatus = isFutureSchedule ? 'scheduled' : 'running';
  emergencyStopRequested = false;

  const updated = await db
    .update(broadcastJobs)
    .set({
      dryRun: effectiveDryRun,
      status: nextStatus,
      startedAt: nextStatus === 'running' ? now : null,
      updatedAt: now,
    })
    .where(
      and(
        eq(broadcastJobs.id, jobId),
        inArray(broadcastJobs.status, ['awaiting_confirmation', 'draft'])
      )
    )
    .returning();

  if (updated.length === 0) {
    return {
      ok: false,
      error: `Broadcast job #${jobId} was already confirmed or is no longer awaiting confirmation.`,
    };
  }

  await writeBroadcastLog({
    jobId,
    event: isFutureSchedule ? 'scheduled' : 'confirmed',
    message: isFutureSchedule
      ? `Admin confirmed job #${jobId}; scheduled for ${job.scheduledFor!.toISOString()}.`
      : `Admin confirmed job #${jobId} (dryRun=${effectiveDryRun}); execution started.`,
    details: {
      actorUid: options?.actorUid ?? null,
      actorTelegramId: options?.actorTelegramId ?? null,
      dryRun: effectiveDryRun,
    },
  });

  await writeAuditLog({
    actorUid: options?.actorUid ?? null,
    actorEmail: options?.actorEmail ?? null,
    action: effectiveDryRun ? 'broadcast_dry_run_started' : 'broadcast_confirmed',
    targetType: 'broadcast_job',
    targetId: String(jobId),
    status: 'success',
    details: {
      targetType: job.targetType,
      totalRecipients: job.totalRecipients,
      dryRun: effectiveDryRun,
      scheduledFor: job.scheduledFor?.toISOString() ?? null,
    },
  });

  if (nextStatus === 'running') {
    const activeCtx = getActiveBotContext();
    const runPromise = executeBroadcastJob(jobId, activeCtx).catch((err) => {
      console.error(`[Broadcast Worker] Unhandled error in job #${jobId}:`, err);
    });
    if (options?.awaitCompletion) {
      await runPromise;
      const latest = await db
        .select()
        .from(broadcastJobs)
        .where(eq(broadcastJobs.id, jobId))
        .limit(1);
      return { ok: true, job: latest[0] || updated[0] };
    }
  }

  return { ok: true, job: updated[0] };
}

async function sendTelegramBroadcastCompletionReport(jobId: number): Promise<void> {
  try {
    const detail = await getBroadcastJobDetail(jobId);
    if (!detail) return;
    const { job, recipients } = detail;
    if (job.source !== 'telegram' || !job.createdByTelegramId) return;
    if (job.status === 'cancelled' || job.status === 'stopped') return;

    const pinnedCount = recipients.filter((r) => r.pinned).length;
    const failedRows = recipients.filter((r) => r.status === 'failed');
    const errorCounts = new Map<string, number>();
    for (const r of failedRows) {
      const key = (r.errorMessage || 'Unknown Telegram API error').slice(0, 120);
      errorCounts.set(key, (errorCounts.get(key) ?? 0) + 1);
    }

    const scopeLabel =
      job.targetType === 'user'
        ? 'Registered Users'
        : job.targetType === 'channel'
        ? 'Channels'
        : 'Groups';

    const lines = [
      `<b>${job.dryRun ? 'Dry-Run' : 'Broadcast'} #${job.id} Completion Report</b>`,
      `• Target: <b>${scopeLabel}</b> (${job.messageType.toUpperCase()})`,
      `• Status: <b>${job.status.toUpperCase()}</b>`,
      `• Total Recipients: <b>${job.totalRecipients}</b>`,
      `• ${job.dryRun ? 'Validated Ready' : 'Delivered'}: <b>${job.sentCount}</b>`,
      `• Failed: <b>${job.failedCount}</b>`,
      `• Skipped: <b>${job.skippedCount}</b>`,
    ];

    if (job.pinMessage && !job.dryRun) {
      lines.push(`• Pinned: <b>${pinnedCount}</b>`);
    }

    if (errorCounts.size > 0) {
      lines.push('', '<b>Failure Reasons:</b>');
      const topErrors = Array.from(errorCounts.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5);
      for (const [reason, count] of topErrors) {
        lines.push(`• (${count}x) ${escapeHtml(reason)}`);
      }
    }

    const replyMarkup =
      job.failedCount > 0 && !job.dryRun
        ? {
            inline_keyboard: [
              [
                {
                  text: `Retry Failed (${job.failedCount})`,
                  callback_data: `bc:retry:${job.id}`,
                },
              ],
            ],
          }
        : undefined;

    await sendTelegramMessage({
      chatId: job.createdByTelegramId,
      text: lines.join('\n'),
      parseMode: 'HTML',
      replyMarkup,
    });
  } catch (err) {
    console.warn(`[Broadcast Worker] Failed to send Telegram completion report for #${jobId}:`, err);
  }
}

export async function executeBroadcastJob(
  jobId: number,
  botContext?: ReturnType<typeof getActiveBotContext>
): Promise<void> {
  if (activeRunningJobs.has(jobId)) {
    return;
  }
  activeRunningJobs.add(jobId);

  const runWorker = async () => {
    let cachedUploadedFileId: string | null = null;
    let processedInBatch = 0;

    try {
      while (true) {
        if (emergencyStopRequested) {
          await db
            .update(broadcastJobs)
            .set({ status: 'stopped', updatedAt: new Date() })
            .where(and(eq(broadcastJobs.id, jobId), eq(broadcastJobs.status, 'running')));
          break;
        }

        const jobRows = await db
          .select()
          .from(broadcastJobs)
          .where(eq(broadcastJobs.id, jobId))
          .limit(1);

        if (jobRows.length === 0) break;
        const job = jobRows[0];

        // Respect pause / stop / cancel immediately between deliveries
        if (job.status !== 'running') {
          break;
        }

        // Fetch next pending recipient strictly in order
        const pendingRows = await db
          .select()
          .from(broadcastRecipients)
          .where(
            and(
              eq(broadcastRecipients.jobId, jobId),
              eq(broadcastRecipients.status, 'pending')
            )
          )
          .orderBy(broadcastRecipients.id)
          .limit(1);

        if (pendingRows.length === 0) {
          await refreshJobCounters(jobId);
          const completedRows = await db
            .update(broadcastJobs)
            .set({
              status: 'completed',
              completedAt: new Date(),
              updatedAt: new Date(),
            })
            .where(and(eq(broadcastJobs.id, jobId), eq(broadcastJobs.status, 'running')))
            .returning({ id: broadcastJobs.id });

          if (completedRows.length === 0) {
            break;
          }

          await writeBroadcastLog({
            jobId,
            event: 'completed',
            message: `Broadcast job #${jobId} completed (dryRun=${job.dryRun}).`,
          });

          if (job.createdByUid) {
            const finalJobRows = await db
              .select({
                sentCount: broadcastJobs.sentCount,
                failedCount: broadcastJobs.failedCount,
                skippedCount: broadcastJobs.skippedCount,
              })
              .from(broadcastJobs)
              .where(eq(broadcastJobs.id, jobId))
              .limit(1);
            const sent = finalJobRows[0]?.sentCount ?? 0;
            const failed = finalJobRows[0]?.failedCount ?? 0;
            const skipped = finalJobRows[0]?.skippedCount ?? 0;
            await createNotification({
              userUid: job.createdByUid,
              type: 'broadcast',
              title: `${job.dryRun ? 'Dry-Run' : 'Broadcast'} #${jobId} Completed`,
              message: `${job.title}: ${sent} delivered, ${failed} failed, ${skipped} skipped.`,
              linkPath: '/broadcast',
            }).catch(() => {});
          }

          // Send honest Telegram completion report back to initiating admin
          await sendTelegramBroadcastCompletionReport(jobId);
          break;
        }

        const recipient = pendingRows[0];

        // Atomic claim: prevents duplicate delivery even across concurrent restarts
        const claimed = await db
          .update(broadcastRecipients)
          .set({ status: 'sending', updatedAt: new Date() })
          .where(
            and(
              eq(broadcastRecipients.id, recipient.id),
              eq(broadcastRecipients.status, 'pending')
            )
          )
          .returning();

        if (claimed.length === 0) {
          continue;
        }

        let canPinDestination = false;

        if (job.targetType === 'user') {
          // Verify live user eligibility (never send to blocked or opted-out users)
          const [userRow] = await db
            .select({
              id: telegramUsers.id,
              canReceiveDm: telegramUsers.canReceiveDm,
              isBlocked: telegramUsers.isBlocked,
            })
            .from(telegramUsers)
            .where(eq(telegramUsers.telegramUserId, recipient.telegramChatId))
            .limit(1);

          if (!userRow || !userRow.canReceiveDm || userRow.isBlocked) {
            await db
              .update(broadcastRecipients)
              .set({
                status: 'skipped',
                errorMessage: 'User is blocked or not opted in for bot DMs.',
                updatedAt: new Date(),
              })
              .where(eq(broadcastRecipients.id, recipient.id));

            await writeBroadcastLog({
              jobId,
              recipientId: recipient.id,
              telegramChatId: recipient.telegramChatId,
              level: 'warn',
              event: 'recipient_skipped',
              message: `Skipped ${recipient.destinationTitle} (${recipient.telegramChatId}): blocked or DM disabled.`,
            });
            await refreshJobCounters(jobId);
            continue;
          }
        } else {
          // 1. Live destination permission check (handles removed bot, missing permissions, inaccessible channels)
          const perm = await checkBotDestinationPermissions(
            recipient.telegramChatId,
            job.targetType as 'group' | 'channel'
          );
          canPinDestination = perm.canPin;

          // Sync live channel permissions back to DB so channel registry stays 100% accurate
          if (job.targetType === 'channel' && perm.botStatus !== 'unknown') {
            await db
              .update(channels)
              .set({
                ...(perm.title ? { title: perm.title } : {}),
                botStatus: perm.botStatus,
                canPostMessages: perm.ok && perm.canSend,
                canPinMessages: perm.canPin,
                isActive: perm.ok && perm.canSend,
                lastSyncedAt: new Date(),
                updatedAt: new Date(),
              })
              .where(eq(channels.telegramChatId, recipient.telegramChatId))
              .catch(() => {});
          }

          if (!perm.ok || !perm.canSend) {
            const errMsg = perm.error || 'Bot lacks permission to send messages to this destination.';
            await db
              .update(broadcastRecipients)
              .set({
                status: 'failed',
                errorCode: perm.errorCode ?? 403,
                errorMessage: errMsg,
                updatedAt: new Date(),
              })
              .where(eq(broadcastRecipients.id, recipient.id));

            // Sync revoked status back to destination table if bot was kicked/left
            if (perm.botStatus === 'left' || perm.botStatus === 'kicked') {
              if (job.targetType === 'group') {
                await db
                  .update(groups)
                  .set({ botStatus: perm.botStatus, isActive: false, updatedAt: new Date() })
                  .where(eq(groups.telegramChatId, recipient.telegramChatId));
              } else {
                await db
                  .update(channels)
                  .set({
                    botStatus: perm.botStatus,
                    canPostMessages: false,
                    canPinMessages: false,
                    isActive: false,
                    updatedAt: new Date(),
                  })
                  .where(eq(channels.telegramChatId, recipient.telegramChatId));
              }
            }

            await writeBroadcastLog({
              jobId,
              recipientId: recipient.id,
              telegramChatId: recipient.telegramChatId,
              level: 'error',
              event: 'permission_denied',
              message: `Blocked delivery to ${recipient.destinationTitle} (${recipient.telegramChatId}): ${errMsg}`,
              details: { botStatus: perm.botStatus, errorCode: perm.errorCode },
            });
            await refreshJobCounters(jobId);
            await sleepMs(100);
            continue;
          }
        }

        // Re-check job state right before delivery so concurrent Cancel/Pause/Stop halts immediately
        const [preSendJobState] = await db
          .select({ status: broadcastJobs.status })
          .from(broadcastJobs)
          .where(eq(broadcastJobs.id, jobId))
          .limit(1);
        if (!preSendJobState || preSendJobState.status !== 'running' || emergencyStopRequested) {
          await db
            .update(broadcastRecipients)
            .set({
              status: preSendJobState?.status === 'cancelled' ? 'skipped' : 'pending',
              errorMessage:
                preSendJobState?.status === 'cancelled'
                  ? 'Cancelled during delivery by administrator'
                  : null,
              updatedAt: new Date(),
            })
            .where(
              and(
                eq(broadcastRecipients.id, recipient.id),
                eq(broadcastRecipients.status, 'sending')
              )
            );
          await refreshJobCounters(jobId);
          break;
        }

        // 2. Dry-Run Mode: validate permissions & payload WITHOUT calling Telegram send API
        if (job.dryRun) {
          await db
            .update(broadcastRecipients)
            .set({
              status: 'dry_run_ok',
              pinError:
                job.pinMessage && !canPinDestination
                  ? job.targetType === 'user'
                    ? 'Private user messages are not pinned in mass broadcast.'
                    : 'Bot lacks can_pin_messages permission.'
                  : null,
              sentAt: new Date(),
              updatedAt: new Date(),
            })
            .where(eq(broadcastRecipients.id, recipient.id));

          await writeBroadcastLog({
            jobId,
            recipientId: recipient.id,
            telegramChatId: recipient.telegramChatId,
            level: 'info',
            event: 'dry_run_validated',
            message: `Dry-run validated ${recipient.destinationTitle} (${recipient.telegramChatId}): canSend=true, canPin=${canPinDestination}. No message sent.`,
            details: { canPin: canPinDestination, targetType: job.targetType },
          });
          await refreshJobCounters(jobId);
          await sleepMs(60);
          continue;
        }

        // 3. Real Telegram Delivery with HTML-to-plain-text fallback & FloodWait retry_after handling
        const buttonRows = Array.isArray(job.inlineButtons)
          ? (job.inlineButtons as InlineUrlButton[][])
          : [];
        const replyMarkup =
          buttonRows.length > 0 ? { inline_keyboard: buttonRows } : undefined;

        let attempt = 0;
        let useHtmlParseMode = true;
        let htmlFallbackTriggered = false;
        let deliveredMessageId: number | null = null;
        let lastErrorMsg = '';
        let lastErrorCode: number | undefined;

        while (attempt < 3) {
          attempt += 1;
          let sendResult:
            | { ok: true; messageId: number; fileId?: string }
            | { ok: false; error: string; errorCode?: number; retryAfter?: number };

          if (job.messageType === 'text') {
            sendResult = await sendTelegramMessage({
              chatId: recipient.telegramChatId,
              text: job.textContent,
              parseMode: useHtmlParseMode ? 'HTML' : undefined,
              replyMarkup,
            });
          } else {
            const mediaSource = (cachedUploadedFileId ? 'file_id' : job.mediaSource) as BroadcastMediaSource;
            const mediaRef = cachedUploadedFileId || job.mediaRef || '';
            const localFilePath =
              mediaSource === 'upload' ? resolveSafeUploadPath(mediaRef) || undefined : undefined;

            sendResult = await sendTelegramMediaMessage({
              chatId: recipient.telegramChatId,
              mediaType: job.messageType as
                | 'photo'
                | 'video'
                | 'document'
                | 'audio'
                | 'voice'
                | 'animation',
              caption: job.textContent || undefined,
              parseMode: useHtmlParseMode ? 'HTML' : undefined,
              replyMarkup,
              mediaSource,
              mediaRef,
              localFilePath,
              filename: job.mediaFilename || undefined,
              mimeType: job.mediaMimeType || undefined,
            });
          }

          if (sendResult.ok) {
            deliveredMessageId = sendResult.messageId;
            if (!cachedUploadedFileId && sendResult.fileId) {
              cachedUploadedFileId = sendResult.fileId;
            }
            break;
          }

          lastErrorMsg = sendResult.error;
          lastErrorCode = sendResult.errorCode;

          // Automatic safe plain-text retry when message contains raw <tags> (e.g. <token>, <your prompt>)
          if (
            useHtmlParseMode &&
            !htmlFallbackTriggered &&
            isTelegramEntityParseError(sendResult.errorCode, sendResult.error)
          ) {
            useHtmlParseMode = false;
            htmlFallbackTriggered = true;
            attempt -= 1; // Do not consume FloodWait retry budget for HTML parse fallback
            await writeBroadcastLog({
              jobId,
              recipientId: recipient.id,
              telegramChatId: recipient.telegramChatId,
              level: 'warn',
              event: 'html_fallback_plain',
              message: `Retrying ${recipient.destinationTitle} as plain text after Telegram HTML parse error: ${sendResult.error}`,
            });
            continue;
          }

          // Respect Telegram 429 Too Many Requests retry_after
          if (sendResult.errorCode === 429 && sendResult.retryAfter && attempt < 3) {
            const waitSeconds = Math.min(Math.max(sendResult.retryAfter, 1), 180) + 2;
            await db
              .update(broadcastRecipients)
              .set({ retryCount: attempt, updatedAt: new Date() })
              .where(eq(broadcastRecipients.id, recipient.id));

            await writeBroadcastLog({
              jobId,
              recipientId: recipient.id,
              telegramChatId: recipient.telegramChatId,
              level: 'warn',
              event: 'rate_limited',
              message: `Telegram 429 rate limit for ${recipient.destinationTitle}; waiting ${waitSeconds}s before retry #${attempt}.`,
              details: { retryAfter: sendResult.retryAfter },
            });

            await sleepMs(waitSeconds * 1000);
            if (emergencyStopRequested) {
              await db
                .update(broadcastRecipients)
                .set({ status: 'pending', updatedAt: new Date() })
                .where(eq(broadcastRecipients.id, recipient.id));
              break;
            }
            const [latestJobState] = await db
              .select({ status: broadcastJobs.status })
              .from(broadcastJobs)
              .where(eq(broadcastJobs.id, jobId))
              .limit(1);
            if (!latestJobState || latestJobState.status !== 'running') {
              await db
                .update(broadcastRecipients)
                .set({ status: 'pending', updatedAt: new Date() })
                .where(eq(broadcastRecipients.id, recipient.id));
              break;
            }
            continue;
          }

          break;
        }

        if (deliveredMessageId !== null) {
          let pinned = false;
          let pinError: string | null = null;

          if (job.pinMessage) {
            if (job.targetType === 'user') {
              pinError = 'Skipped pin: private user messages are not pinned in mass broadcast.';
            } else if (!canPinDestination) {
              pinError = 'Skipped pin: bot lacks can_pin_messages permission.';
            } else {
              const pinRes = await pinTelegramChatMessage(
                recipient.telegramChatId,
                deliveredMessageId,
                false
              );
              if (pinRes.ok) {
                pinned = true;
              } else {
                pinError = pinRes.error;
              }
            }
          }

          await db
            .update(broadcastRecipients)
            .set({
              status: 'sent',
              telegramMessageId: deliveredMessageId,
              pinned,
              pinError,
              sentAt: new Date(),
              updatedAt: new Date(),
            })
            .where(eq(broadcastRecipients.id, recipient.id));

          await writeBroadcastLog({
            jobId,
            recipientId: recipient.id,
            telegramChatId: recipient.telegramChatId,
            level: 'info',
            event: 'delivery_sent',
            message: `Delivered to ${recipient.destinationTitle} (${recipient.telegramChatId}), message_id=${deliveredMessageId}${pinned ? ' [pinned]' : ''}${htmlFallbackTriggered ? ' [plain-text fallback]' : ''}.`,
            details: { telegramMessageId: deliveredMessageId, pinned, pinError, htmlFallbackTriggered },
          });
        } else {
          // Auto-mark blocked/deactivated private users so future broadcasts never waste calls
          if (
            job.targetType === 'user' &&
            (lastErrorCode === 403 ||
              lastErrorMsg.toLowerCase().includes('blocked by the user') ||
              lastErrorMsg.toLowerCase().includes('user is deactivated') ||
              lastErrorMsg.toLowerCase().includes('chat not found'))
          ) {
            await db
              .update(telegramUsers)
              .set({ canReceiveDm: false, updatedAt: new Date() })
              .where(eq(telegramUsers.telegramUserId, recipient.telegramChatId))
              .catch(() => {});
          }

          await db
            .update(broadcastRecipients)
            .set({
              status: 'failed',
              errorCode: lastErrorCode ?? 500,
              errorMessage: lastErrorMsg || 'Telegram delivery failed.',
              retryCount: attempt,
              updatedAt: new Date(),
            })
            .where(eq(broadcastRecipients.id, recipient.id));

          await writeBroadcastLog({
            jobId,
            recipientId: recipient.id,
            telegramChatId: recipient.telegramChatId,
            level: 'error',
            event: 'delivery_failed',
            message: `Failed delivery to ${recipient.destinationTitle} (${recipient.telegramChatId}): ${lastErrorMsg}`,
            details: { errorCode: lastErrorCode, attempts: attempt },
          });
        }

        await refreshJobCounters(jobId);
        processedInBatch += 1;

        // Safe batching & cooldown for large broadcasts: pause 1s every 20 deliveries + 120ms pacing
        if (processedInBatch % 20 === 0) {
          await sleepMs(1000);
        } else {
          await sleepMs(120);
        }
      }
    } finally {
      activeRunningJobs.delete(jobId);
    }
  };

  if (botContext) {
    await runWithBotContext(botContext, runWorker);
  } else {
    await runWorker();
  }
}

export async function pauseBroadcastJob(jobId?: number): Promise<{
  ok: boolean;
  job?: typeof broadcastJobs.$inferSelect;
  error?: string;
}> {
  const target = jobId
    ? await db.select().from(broadcastJobs).where(eq(broadcastJobs.id, jobId)).limit(1)
    : await db
        .select()
        .from(broadcastJobs)
        .where(eq(broadcastJobs.status, 'running'))
        .orderBy(desc(broadcastJobs.id))
        .limit(1);

  if (target.length === 0) {
    return { ok: false, error: 'No active running broadcast found to pause.' };
  }
  if (target[0].status !== 'running') {
    return { ok: false, error: `Broadcast #${target[0].id} is "${target[0].status}", not running.` };
  }

  const updated = await db
    .update(broadcastJobs)
    .set({ status: 'paused', updatedAt: new Date() })
    .where(eq(broadcastJobs.id, target[0].id))
    .returning();

  await writeBroadcastLog({
    jobId: target[0].id,
    event: 'paused',
    message: `Broadcast job #${target[0].id} paused by administrator.`,
  });
  return { ok: true, job: updated[0] };
}

export async function resumeBroadcastJob(jobId?: number): Promise<{
  ok: boolean;
  job?: typeof broadcastJobs.$inferSelect;
  error?: string;
}> {
  const target = jobId
    ? await db.select().from(broadcastJobs).where(eq(broadcastJobs.id, jobId)).limit(1)
    : await db
        .select()
        .from(broadcastJobs)
        .where(eq(broadcastJobs.status, 'paused'))
        .orderBy(desc(broadcastJobs.id))
        .limit(1);

  if (target.length === 0) {
    return { ok: false, error: 'No paused broadcast found to resume.' };
  }
  if (target[0].status !== 'paused') {
    return { ok: false, error: `Broadcast #${target[0].id} is "${target[0].status}", not paused.` };
  }

  emergencyStopRequested = false;
  const updated = await db
    .update(broadcastJobs)
    .set({ status: 'running', updatedAt: new Date() })
    .where(eq(broadcastJobs.id, target[0].id))
    .returning();

  await writeBroadcastLog({
    jobId: target[0].id,
    event: 'resumed',
    message: `Broadcast job #${target[0].id} resumed by administrator.`,
  });

  executeBroadcastJob(target[0].id, getActiveBotContext()).catch((err) => {
    console.error(`[Broadcast Worker] Resume error for job #${target[0].id}:`, err);
  });

  return { ok: true, job: updated[0] };
}

export async function stopBroadcastJob(jobId?: number): Promise<{
  ok: boolean;
  job?: typeof broadcastJobs.$inferSelect;
  error?: string;
}> {
  const target = jobId
    ? await db.select().from(broadcastJobs).where(eq(broadcastJobs.id, jobId)).limit(1)
    : await db
        .select()
        .from(broadcastJobs)
        .where(inArray(broadcastJobs.status, ['running', 'paused', 'scheduled']))
        .orderBy(desc(broadcastJobs.id))
        .limit(1);

  if (target.length === 0) {
    return { ok: false, error: 'No active, paused, or scheduled broadcast found to stop.' };
  }

  if (!['running', 'paused', 'scheduled'].includes(target[0].status)) {
    return { ok: false, error: `Broadcast #${target[0].id} is already "${target[0].status}".` };
  }

  await db
    .update(broadcastRecipients)
    .set({ status: 'skipped', errorMessage: 'Stopped by administrator', updatedAt: new Date() })
    .where(
      and(
        eq(broadcastRecipients.jobId, target[0].id),
        eq(broadcastRecipients.status, 'pending')
      )
    );

  await refreshJobCounters(target[0].id);
  const updated = await db
    .update(broadcastJobs)
    .set({ status: 'stopped', completedAt: new Date(), updatedAt: new Date() })
    .where(eq(broadcastJobs.id, target[0].id))
    .returning();

  await writeBroadcastLog({
    jobId: target[0].id,
    level: 'warn',
    event: 'stopped',
    message: `Broadcast job #${target[0].id} stopped by administrator.`,
  });

  return { ok: true, job: updated[0] };
}

export async function cancelBroadcastJob(jobId?: number): Promise<{
  ok: boolean;
  job?: typeof broadcastJobs.$inferSelect;
  error?: string;
}> {
  const cancellableStatuses = [
    'running',
    'paused',
    'scheduled',
    'awaiting_confirmation',
    'draft',
  ];

  const target = jobId
    ? await db.select().from(broadcastJobs).where(eq(broadcastJobs.id, jobId)).limit(1)
    : await db
        .select()
        .from(broadcastJobs)
        .where(inArray(broadcastJobs.status, cancellableStatuses))
        .orderBy(desc(broadcastJobs.id))
        .limit(1);

  if (target.length === 0) {
    return { ok: false, error: 'No active, paused, scheduled, or pending broadcast found to cancel.' };
  }

  const prevStatus = target[0].status;
  if (!cancellableStatuses.includes(prevStatus)) {
    return {
      ok: false,
      error: `Broadcast #${target[0].id} is already "${prevStatus}".`,
    };
  }

  const now = new Date();
  const updatedJobRows = await db
    .update(broadcastJobs)
    .set({ status: 'cancelled', completedAt: now, updatedAt: now })
    .where(
      and(
        eq(broadcastJobs.id, target[0].id),
        inArray(broadcastJobs.status, cancellableStatuses)
      )
    )
    .returning();

  if (updatedJobRows.length === 0) {
    const [latest] = await db
      .select()
      .from(broadcastJobs)
      .where(eq(broadcastJobs.id, target[0].id))
      .limit(1);
    return {
      ok: false,
      error: `Broadcast #${target[0].id} is already "${latest?.status ?? 'finished'}".`,
    };
  }

  await db
    .update(broadcastRecipients)
    .set({
      status: 'skipped',
      errorMessage:
        prevStatus === 'running' || prevStatus === 'paused'
          ? 'Cancelled during delivery by administrator'
          : 'Cancelled by administrator',
      updatedAt: now,
    })
    .where(
      and(
        eq(broadcastRecipients.jobId, target[0].id),
        or(
          eq(broadcastRecipients.status, 'pending'),
          and(
            eq(broadcastRecipients.status, 'sending'),
            sql`${broadcastRecipients.telegramMessageId} IS NULL`
          )
        )
      )
    );

  await refreshJobCounters(target[0].id);
  const [finalJob] = await db
    .select()
    .from(broadcastJobs)
    .where(eq(broadcastJobs.id, target[0].id))
    .limit(1);

  await writeBroadcastLog({
    jobId: target[0].id,
    level: 'warn',
    event: 'cancelled',
    message: `Broadcast job #${target[0].id} cancelled by administrator (was ${prevStatus}).`,
  });

  return { ok: true, job: finalJob || updatedJobRows[0] };
}

export async function emergencyStopAllBroadcasts(actorUid?: string | null, actorEmail?: string | null) {
  emergencyStopRequested = true;
  const activeJobs = await db
    .select({ id: broadcastJobs.id })
    .from(broadcastJobs)
    .where(
      inArray(broadcastJobs.status, [
        'running',
        'paused',
        'scheduled',
        'awaiting_confirmation',
      ])
    );

  const stoppedIds: number[] = [];
  for (const j of activeJobs) {
    await db
      .update(broadcastRecipients)
      .set({ status: 'skipped', errorMessage: 'Emergency stop triggered', updatedAt: new Date() })
      .where(
        and(
          eq(broadcastRecipients.jobId, j.id),
          eq(broadcastRecipients.status, 'pending')
        )
      );
    await refreshJobCounters(j.id);
    await db
      .update(broadcastJobs)
      .set({ status: 'stopped', completedAt: new Date(), updatedAt: new Date() })
      .where(eq(broadcastJobs.id, j.id));

    await writeBroadcastLog({
      jobId: j.id,
      level: 'warn',
      event: 'emergency_stop',
      message: `Emergency stop halted broadcast job #${j.id}.`,
    });
    stoppedIds.push(j.id);
  }

  await writeAuditLog({
    actorUid: actorUid ?? null,
    actorEmail: actorEmail ?? null,
    action: 'broadcast_emergency_stop',
    targetType: 'broadcast_job',
    status: 'success',
    details: { stoppedJobIds: stoppedIds },
  });

  return { stoppedCount: stoppedIds.length, stoppedJobIds: stoppedIds };
}

export async function pinBroadcastJobMessages(jobId?: number): Promise<{
  ok: boolean;
  jobId?: number;
  pinnedCount: number;
  failedCount: number;
  skippedCount: number;
  details: Array<{ chatId: string; title: string; pinned: boolean; error?: string }>;
  error?: string;
}> {
  const jobRows = jobId
    ? await db.select().from(broadcastJobs).where(eq(broadcastJobs.id, jobId)).limit(1)
    : await db
        .select()
        .from(broadcastJobs)
        .where(and(eq(broadcastJobs.dryRun, false), inArray(broadcastJobs.status, ['completed', 'running', 'paused', 'stopped'])))
        .orderBy(desc(broadcastJobs.id))
        .limit(1);

  if (jobRows.length === 0) {
    return {
      ok: false,
      pinnedCount: 0,
      failedCount: 0,
      skippedCount: 0,
      details: [],
      error: 'No delivered broadcast job found to pin.',
    };
  }

  const job = jobRows[0];
  const delivered = await db
    .select()
    .from(broadcastRecipients)
    .where(
      and(
        eq(broadcastRecipients.jobId, job.id),
        eq(broadcastRecipients.status, 'sent')
      )
    );

  if (delivered.length === 0) {
    return {
      ok: false,
      jobId: job.id,
      pinnedCount: 0,
      failedCount: 0,
      skippedCount: 0,
      details: [],
      error: `Broadcast #${job.id} has no delivered messages to pin.`,
    };
  }

  let pinnedCount = 0;
  let failedCount = 0;
  let skippedCount = 0;
  const details: Array<{ chatId: string; title: string; pinned: boolean; error?: string }> = [];

  for (const r of delivered) {
    if (!r.telegramMessageId) {
      skippedCount += 1;
      continue;
    }
    if (r.pinned) {
      skippedCount += 1;
      details.push({ chatId: r.telegramChatId, title: r.destinationTitle, pinned: true });
      continue;
    }

    if (r.destinationType === 'user') {
      skippedCount += 1;
      details.push({
        chatId: r.telegramChatId,
        title: r.destinationTitle,
        pinned: false,
        error: 'Private user messages are not pinned in mass broadcast.',
      });
      continue;
    }

    const perm = await checkBotDestinationPermissions(
      r.telegramChatId,
      r.destinationType as 'group' | 'channel'
    );
    if (r.destinationType === 'channel' && perm.botStatus !== 'unknown') {
      await db
        .update(channels)
        .set({
          canPinMessages: perm.canPin,
          canPostMessages: perm.ok && perm.canSend,
          botStatus: perm.botStatus,
          lastSyncedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(channels.telegramChatId, r.telegramChatId))
        .catch(() => {});
    }
    if (!perm.canPin) {
      failedCount += 1;
      const err = perm.error || 'Bot lacks can_pin_messages permission in this destination.';
      await db
        .update(broadcastRecipients)
        .set({ pinError: err, updatedAt: new Date() })
        .where(eq(broadcastRecipients.id, r.id));
      details.push({ chatId: r.telegramChatId, title: r.destinationTitle, pinned: false, error: err });
      continue;
    }

    const pinRes = await pinTelegramChatMessage(r.telegramChatId, r.telegramMessageId, false);
    if (pinRes.ok) {
      pinnedCount += 1;
      await db
        .update(broadcastRecipients)
        .set({ pinned: true, pinError: null, updatedAt: new Date() })
        .where(eq(broadcastRecipients.id, r.id));
      await writeBroadcastLog({
        jobId: job.id,
        recipientId: r.id,
        telegramChatId: r.telegramChatId,
        event: 'message_pinned',
        message: `Pinned message ${r.telegramMessageId} in ${r.destinationTitle}.`,
      });
      details.push({ chatId: r.telegramChatId, title: r.destinationTitle, pinned: true });
    } else {
      failedCount += 1;
      await db
        .update(broadcastRecipients)
        .set({ pinError: pinRes.error, updatedAt: new Date() })
        .where(eq(broadcastRecipients.id, r.id));
      details.push({
        chatId: r.telegramChatId,
        title: r.destinationTitle,
        pinned: false,
        error: pinRes.error,
      });
    }
  }

  return {
    ok: true,
    jobId: job.id,
    pinnedCount,
    failedCount,
    skippedCount,
    details,
  };
}

export async function retryFailedBroadcastRecipients(
  jobId: number,
  actor?: { uid?: string | null; email?: string | null }
): Promise<{
  ok: boolean;
  retriedCount?: number;
  job?: typeof broadcastJobs.$inferSelect;
  error?: string;
}> {
  const jobRows = await db
    .select()
    .from(broadcastJobs)
    .where(eq(broadcastJobs.id, jobId))
    .limit(1);

  if (jobRows.length === 0) {
    return { ok: false, error: `Broadcast job #${jobId} not found.` };
  }

  const job = jobRows[0];
  if (job.status === 'running') {
    return { ok: false, error: `Broadcast job #${jobId} is currently running.` };
  }

  const failedRows = await db
    .select({ id: broadcastRecipients.id })
    .from(broadcastRecipients)
    .where(
      and(
        eq(broadcastRecipients.jobId, jobId),
        eq(broadcastRecipients.status, 'failed')
      )
    );

  if (failedRows.length === 0) {
    return { ok: false, error: `Broadcast job #${jobId} has no failed recipients to retry.` };
  }

  emergencyStopRequested = false;

  // Reset ONLY failed recipients back to pending; never re-send already sent recipients!
  await db
    .update(broadcastRecipients)
    .set({
      status: 'pending',
      errorCode: null,
      errorMessage: null,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(broadcastRecipients.jobId, jobId),
        eq(broadcastRecipients.status, 'failed')
      )
    );

  const [updatedJob] = await db
    .update(broadcastJobs)
    .set({
      status: 'running',
      completedAt: null,
      updatedAt: new Date(),
    })
    .where(eq(broadcastJobs.id, jobId))
    .returning();

  await refreshJobCounters(jobId);

  await writeBroadcastLog({
    jobId,
    event: 'retry_failed_started',
    message: `Retrying ${failedRows.length} failed recipient(s) for broadcast job #${jobId}.`,
    details: { retriedCount: failedRows.length },
  });

  await writeAuditLog({
    actorUid: actor?.uid ?? null,
    actorEmail: actor?.email ?? null,
    action: 'broadcast_retry_failed',
    targetType: 'broadcast_job',
    targetId: String(jobId),
    status: 'success',
    details: { retriedCount: failedRows.length },
  });

  executeBroadcastJob(jobId, getActiveBotContext()).catch((err) => {
    console.error(`[Broadcast Worker] Retry error for job #${jobId}:`, err);
  });

  return { ok: true, retriedCount: failedRows.length, job: updatedJob };
}

export async function getBroadcastStats(ownerUid?: string) {
  const [jobAgg, recipientAgg, groupCountRes, channelCountRes, userCountRes] = await Promise.all([
    db
      .select({
        targetType: broadcastJobs.targetType,
        status: broadcastJobs.status,
        dryRun: broadcastJobs.dryRun,
        cnt: sql<number>`count(*)::int`,
      })
      .from(broadcastJobs)
      .where(ownerUid ? eq(broadcastJobs.createdByUid, ownerUid) : undefined)
      .groupBy(broadcastJobs.targetType, broadcastJobs.status, broadcastJobs.dryRun),
    ownerUid
      ? db
          .select({
            destinationType: broadcastRecipients.destinationType,
            status: broadcastRecipients.status,
            cnt: sql<number>`count(*)::int`,
          })
          .from(broadcastRecipients)
          .innerJoin(broadcastJobs, eq(broadcastRecipients.jobId, broadcastJobs.id))
          .where(eq(broadcastJobs.createdByUid, ownerUid))
          .groupBy(broadcastRecipients.destinationType, broadcastRecipients.status)
      : db
          .select({
            destinationType: broadcastRecipients.destinationType,
            status: broadcastRecipients.status,
            cnt: sql<number>`count(*)::int`,
          })
          .from(broadcastRecipients)
          .groupBy(broadcastRecipients.destinationType, broadcastRecipients.status),
    db
      .select({ cnt: sql<number>`count(*)::int` })
      .from(groups)
      .where(
        ownerUid
          ? and(
              eq(groups.isActive, true),
              eq(groups.isVerified, true),
              eq(groups.registeredByUid, ownerUid)
            )
          : and(eq(groups.isActive, true), eq(groups.isVerified, true))
      ),
    db
      .select({ cnt: sql<number>`count(*)::int` })
      .from(channels)
      .where(
        ownerUid
          ? and(
              eq(channels.isActive, true),
              eq(channels.canPostMessages, true),
              eq(channels.registeredByUid, ownerUid)
            )
          : and(eq(channels.isActive, true), eq(channels.canPostMessages, true))
      ),
    ownerUid
      ? Promise.resolve([{ cnt: 0 }])
      : db
          .select({ cnt: sql<number>`count(*)::int` })
          .from(telegramUsers)
          .where(and(eq(telegramUsers.canReceiveDm, true), eq(telegramUsers.isBlocked, false))),
  ]);

  const stats = {
    registeredGroups: groupCountRes[0]?.cnt ?? 0,
    registeredChannels: channelCountRes[0]?.cnt ?? 0,
    registeredUsers: userCountRes[0]?.cnt ?? 0,
    overall: {
      totalJobs: 0,
      liveJobs: 0,
      dryRunJobs: 0,
      runningJobs: 0,
      pausedJobs: 0,
      scheduledJobs: 0,
      completedJobs: 0,
      sentDeliveries: 0,
      failedDeliveries: 0,
      dryRunValidated: 0,
    },
    groups: {
      totalJobs: 0,
      sentDeliveries: 0,
      failedDeliveries: 0,
      skippedDeliveries: 0,
      dryRunValidated: 0,
    },
    channels: {
      totalJobs: 0,
      sentDeliveries: 0,
      failedDeliveries: 0,
      skippedDeliveries: 0,
      dryRunValidated: 0,
    },
    users: {
      totalJobs: 0,
      sentDeliveries: 0,
      failedDeliveries: 0,
      skippedDeliveries: 0,
      dryRunValidated: 0,
    },
  };

  for (const row of jobAgg) {
    stats.overall.totalJobs += row.cnt;
    if (row.dryRun) stats.overall.dryRunJobs += row.cnt;
    else stats.overall.liveJobs += row.cnt;
    if (row.status === 'running') stats.overall.runningJobs += row.cnt;
    if (row.status === 'paused') stats.overall.pausedJobs += row.cnt;
    if (row.status === 'scheduled') stats.overall.scheduledJobs += row.cnt;
    if (row.status === 'completed') stats.overall.completedJobs += row.cnt;
    if (row.targetType === 'group') stats.groups.totalJobs += row.cnt;
    if (row.targetType === 'channel') stats.channels.totalJobs += row.cnt;
    if (row.targetType === 'user') stats.users.totalJobs += row.cnt;
  }

  for (const row of recipientAgg) {
    const bucket =
      row.destinationType === 'channel'
        ? stats.channels
        : row.destinationType === 'user'
        ? stats.users
        : stats.groups;
    if (row.status === 'sent') {
      bucket.sentDeliveries += row.cnt;
      stats.overall.sentDeliveries += row.cnt;
    } else if (row.status === 'failed') {
      bucket.failedDeliveries += row.cnt;
      stats.overall.failedDeliveries += row.cnt;
    } else if (row.status === 'skipped') {
      bucket.skippedDeliveries += row.cnt;
    } else if (row.status === 'dry_run_ok') {
      bucket.dryRunValidated += row.cnt;
      stats.overall.dryRunValidated += row.cnt;
    }
  }

  return stats;
}

export async function listBroadcastJobs(limit = 50, ownerUid?: string) {
  return await db
    .select()
    .from(broadcastJobs)
    .where(ownerUid ? eq(broadcastJobs.createdByUid, ownerUid) : undefined)
    .orderBy(desc(broadcastJobs.createdAt))
    .limit(Math.min(Math.max(limit, 1), 200));
}

export async function getBroadcastJobDetail(jobId: number) {
  const jobs = await db
    .select()
    .from(broadcastJobs)
    .where(eq(broadcastJobs.id, jobId))
    .limit(1);

  if (jobs.length === 0) return null;

  const [recipients, logs] = await Promise.all([
    db
      .select()
      .from(broadcastRecipients)
      .where(eq(broadcastRecipients.jobId, jobId))
      .orderBy(broadcastRecipients.id),
    db
      .select()
      .from(broadcastLogs)
      .where(eq(broadcastLogs.jobId, jobId))
      .orderBy(desc(broadcastLogs.createdAt))
      .limit(200),
  ]);

  return { job: jobs[0], recipients, logs };
}

export async function runBroadcastSchedulerTick() {
  const pool = createPool();
  let lockClient: import('pg').PoolClient | null = null;
  let lockBroken = false;
  let lockAcquired = false;
  try {
    lockClient = await pool.connect();
    lockClient.setMaxListeners(30);
    lockClient.on('error', () => {
      lockBroken = true;
    });
    const lockRes = await lockClient.query<{ locked: boolean }>(
      'SELECT pg_try_advisory_lock($1) AS locked',
      [BROADCAST_SCHEDULER_LOCK_KEY]
    );
    if (!lockRes.rows[0]?.locked) {
      return;
    }
    lockAcquired = true;

    const now = new Date();
    // 1. Promote due scheduled jobs to running
    const dueJobs = await withDbRetry(() =>
      db
        .select({ id: broadcastJobs.id })
        .from(broadcastJobs)
        .where(
          and(
            eq(broadcastJobs.status, 'scheduled'),
            lte(broadcastJobs.scheduledFor, now)
          )
        )
        .limit(5)
    );

    for (const due of dueJobs) {
      const claimedDue = await withDbRetry(() =>
        db
          .update(broadcastJobs)
          .set({ status: 'running', startedAt: now, updatedAt: now })
          .where(
            and(
              eq(broadcastJobs.id, due.id),
              eq(broadcastJobs.status, 'scheduled'),
              lte(broadcastJobs.scheduledFor, now)
            )
          )
          .returning({ id: broadcastJobs.id })
      );
      if (claimedDue.length === 0) {
        continue;
      }

      emergencyStopRequested = false;

      await writeBroadcastLog({
        jobId: due.id,
        event: 'schedule_triggered',
        message: `Scheduled broadcast job #${due.id} started automatically at ${now.toISOString()}.`,
      });
      executeBroadcastJob(due.id).catch((err) => {
        console.error(`[Broadcast Scheduler] Error running scheduled job #${due.id}:`, err);
      });
    }

    // 2. Resume any interrupted 'running' jobs (e.g., after container restart)
    const runningJobs = await withDbRetry(() =>
      db
        .select({ id: broadcastJobs.id })
        .from(broadcastJobs)
        .where(eq(broadcastJobs.status, 'running'))
        .limit(5)
    );

    const staleCutoff = new Date(Date.now() - 2 * 60 * 1000);
    for (const r of runningJobs) {
      if (!activeRunningJobs.has(r.id)) {
        // Safely recover any orphaned 'sending' rows (never sent, no messageId) back to 'pending'
        await withDbRetry(() =>
          db
            .update(broadcastRecipients)
            .set({ status: 'pending', updatedAt: now })
            .where(
              and(
                eq(broadcastRecipients.jobId, r.id),
                eq(broadcastRecipients.status, 'sending'),
                sql`${broadcastRecipients.telegramMessageId} IS NULL`,
                lte(broadcastRecipients.updatedAt, staleCutoff)
              )
            )
        );
        executeBroadcastJob(r.id).catch((err) => {
          console.error(`[Broadcast Scheduler] Error resuming job #${r.id}:`, err);
        });
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (isTransientPgError(err)) {
      console.warn(`[Broadcast Scheduler] Tick skipped (transient DB): ${msg}`);
    } else {
      console.warn(`[Broadcast Scheduler] Tick skipped: ${msg}`);
    }
  } finally {
    if (lockClient) {
      if (lockAcquired && !lockBroken) {
        try {
          await lockClient.query('SELECT pg_advisory_unlock($1)', [BROADCAST_SCHEDULER_LOCK_KEY]);
        } catch {
          lockBroken = true;
        }
      }
      lockClient.release(lockBroken);
    }
  }
}

export function startBroadcastScheduler() {
  if (schedulerTimer) clearInterval(schedulerTimer);
  runBroadcastSchedulerTick().catch((err) => {
    console.error('[Broadcast Scheduler] Startup tick error:', err);
  });
  schedulerTimer = setInterval(() => {
    runBroadcastSchedulerTick().catch((err) => {
      console.error('[Broadcast Scheduler] Interval tick error:', err);
    });
  }, 5000);
}

export function stopBroadcastScheduler() {
  if (schedulerTimer) {
    clearInterval(schedulerTimer);
    schedulerTimer = null;
  }
}
