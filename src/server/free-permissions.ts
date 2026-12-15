import { and, desc, eq, ilike, or, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  groupFreeLogs,
  groupFreePermissions,
  groupMembers,
  groups,
  telegramUsers,
} from '../db/schema.ts';
import { writeAuditLog } from '../db/users.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import { isAuthorizedTelegramAdmin } from './broadcast.ts';
import type { BroadcastCommandMessage } from './broadcast-commands.ts';
import { isBotOwner } from './group-removal-system.ts';
import { isMemberUnlimitedForGroupId } from './member-access-control.ts';
import {
  getTelegramChatMember,
  isTelegramChatAdministrator,
  sendTelegramMessage,
} from './telegram.ts';

export const FREE_COMMAND_NAMES = new Set(['free', 'unfree', 'freelist']);

// Short-lived in-memory cache of active ALL FREE user IDs per groupId (invalidated immediately on grant/revoke)
const activeFreeUserCache = new Map<number, { userIds: Set<string>; expiresAt: number }>();
const FREE_CACHE_TTL_MS = 15_000;

export function invalidateGroupFreeCache(groupId?: number): void {
  if (typeof groupId === 'number') {
    activeFreeUserCache.delete(groupId);
  } else {
    activeFreeUserCache.clear();
  }
}

export async function isMemberAllFree(
  groupId: number,
  telegramUserId: string | number
): Promise<boolean> {
  const uid = String(telegramUserId || '').trim();
  if (!groupId || !uid) return false;

  const now = Date.now();
  const cached = activeFreeUserCache.get(groupId);
  if (cached && cached.expiresAt > now) {
    if (cached.userIds.has(uid)) return true;
    return isMemberUnlimitedForGroupId({ groupId, userId: uid });
  }

  const rows = await db
    .select({ telegramUserId: groupFreePermissions.telegramUserId })
    .from(groupFreePermissions)
    .where(
      and(eq(groupFreePermissions.groupId, groupId), eq(groupFreePermissions.isActive, true))
    );

  const userIds = new Set(rows.map((r) => r.telegramUserId));
  activeFreeUserCache.set(groupId, { userIds, expiresAt: now + FREE_CACHE_TTL_MS });
  if (activeFreeUserCache.size > 500) {
    const oldestKey = activeFreeUserCache.keys().next().value;
    if (oldestKey !== undefined) activeFreeUserCache.delete(oldestKey);
  }
  if (userIds.has(uid)) return true;
  return isMemberUnlimitedForGroupId({ groupId, userId: uid });
}

export interface GrantAllFreeInput {
  groupId: number;
  telegramChatId: string;
  telegramUserId: string;
  firstName?: string | null;
  lastName?: string | null;
  username?: string | null;
  grantedByTelegramId?: string | null;
  grantedByUid?: string | null;
  grantedByName: string;
  source: 'telegram' | 'dashboard';
  note?: string | null;
  ipAddress?: string | null;
}

export async function grantAllFreePermission(input: GrantAllFreeInput) {
  const cleanUserId = String(input.telegramUserId).trim();
  if (!/^\d{3,20}$/.test(cleanUserId)) {
    throw new Error('A valid numeric Telegram User ID is required.');
  }

  // Resolve stored metadata if not fully provided
  const [observedMember] = await db
    .select()
    .from(groupMembers)
    .where(
      and(eq(groupMembers.groupId, input.groupId), eq(groupMembers.telegramUserId, cleanUserId))
    )
    .limit(1);

  const [tgUser] = await db
    .select()
    .from(telegramUsers)
    .where(eq(telegramUsers.telegramUserId, cleanUserId))
    .limit(1);

  const resolvedFirstName = (
    input.firstName?.trim() ||
    observedMember?.firstName ||
    tgUser?.firstName ||
    'Member'
  ).slice(0, 120);
  const resolvedLastName =
    input.lastName !== undefined
      ? input.lastName?.trim() || null
      : observedMember?.lastName || tgUser?.lastName || null;
  const resolvedUsername =
    input.username !== undefined
      ? input.username?.replace(/^@/, '').trim() || null
      : observedMember?.username || tgUser?.username || null;
  const cleanNote = input.note ? input.note.trim().slice(0, 240) : null;
  const now = new Date();

  const [upserted] = await db
    .insert(groupFreePermissions)
    .values({
      groupId: input.groupId,
      telegramChatId: input.telegramChatId,
      telegramUserId: cleanUserId,
      firstName: resolvedFirstName,
      lastName: resolvedLastName,
      username: resolvedUsername,
      grantedByTelegramId: input.grantedByTelegramId || null,
      grantedByUid: input.grantedByUid || null,
      grantedByName: input.grantedByName.slice(0, 120),
      isActive: true,
      note: cleanNote,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [groupFreePermissions.groupId, groupFreePermissions.telegramUserId],
      set: {
        telegramChatId: input.telegramChatId,
        firstName: resolvedFirstName,
        lastName: resolvedLastName,
        username: resolvedUsername,
        grantedByTelegramId: input.grantedByTelegramId || null,
        grantedByUid: input.grantedByUid || null,
        grantedByName: input.grantedByName.slice(0, 120),
        isActive: true,
        note: cleanNote,
        updatedAt: now,
      },
    })
    .returning();

  const displayName = [resolvedFirstName, resolvedLastName].filter(Boolean).join(' ').trim() || 'Member';

  await db.insert(groupFreeLogs).values({
    groupId: input.groupId,
    telegramChatId: input.telegramChatId,
    telegramUserId: cleanUserId,
    targetName: displayName,
    targetUsername: resolvedUsername,
    action: 'grant',
    actorTelegramId: input.grantedByTelegramId || null,
    actorUid: input.grantedByUid || null,
    actorName: input.grantedByName.slice(0, 120),
    source: input.source,
    reason: cleanNote || 'Granted unified ALL FREE moderation exemption',
    createdAt: now,
  });

  await writeAuditLog({
    actorUid: input.grantedByUid || null,
    action: 'all_free_granted',
    targetType: 'group',
    targetId: String(input.groupId),
    status: 'success',
    details: {
      telegramChatId: input.telegramChatId,
      telegramUserId: cleanUserId,
      targetName: displayName,
      targetUsername: resolvedUsername,
      source: input.source,
    },
    ipAddress: input.ipAddress || null,
  });

  invalidateGroupFreeCache(input.groupId);
  return upserted;
}

export interface RevokeAllFreeInput {
  groupId: number;
  telegramChatId: string;
  telegramUserId: string;
  actorTelegramId?: string | null;
  actorUid?: string | null;
  actorName: string;
  source: 'telegram' | 'dashboard';
  reason?: string | null;
  ipAddress?: string | null;
}

export async function revokeAllFreePermission(input: RevokeAllFreeInput) {
  const cleanUserId = String(input.telegramUserId).trim();
  if (!/^\d{3,20}$/.test(cleanUserId)) {
    throw new Error('A valid numeric Telegram User ID is required.');
  }

  const [existing] = await db
    .select()
    .from(groupFreePermissions)
    .where(
      and(
        eq(groupFreePermissions.groupId, input.groupId),
        eq(groupFreePermissions.telegramUserId, cleanUserId)
      )
    )
    .limit(1);

  if (!existing || !existing.isActive) {
    invalidateGroupFreeCache(input.groupId);
    return { revoked: false, wasActive: false, record: existing || null };
  }

  const now = new Date();
  const [updated] = await db
    .update(groupFreePermissions)
    .set({
      isActive: false,
      updatedAt: now,
    })
    .where(eq(groupFreePermissions.id, existing.id))
    .returning();

  const displayName =
    [existing.firstName, existing.lastName].filter(Boolean).join(' ').trim() || 'Member';
  const cleanReason = input.reason ? input.reason.trim().slice(0, 240) : null;

  await db.insert(groupFreeLogs).values({
    groupId: input.groupId,
    telegramChatId: input.telegramChatId,
    telegramUserId: cleanUserId,
    targetName: displayName,
    targetUsername: existing.username,
    action: 'revoke',
    actorTelegramId: input.actorTelegramId || null,
    actorUid: input.actorUid || null,
    actorName: input.actorName.slice(0, 120),
    source: input.source,
    reason: cleanReason || 'Revoked ALL FREE moderation exemption',
    createdAt: now,
  });

  await writeAuditLog({
    actorUid: input.actorUid || null,
    action: 'all_free_revoked',
    targetType: 'group',
    targetId: String(input.groupId),
    status: 'success',
    details: {
      telegramChatId: input.telegramChatId,
      telegramUserId: cleanUserId,
      targetName: displayName,
      targetUsername: existing.username,
      source: input.source,
    },
    ipAddress: input.ipAddress || null,
  });

  invalidateGroupFreeCache(input.groupId);
  return { revoked: true, wasActive: true, record: updated };
}

export async function listActiveAllFreeMembers(groupId: number, search?: string) {
  const q = search?.trim().toLowerCase() || '';
  const rows = await db
    .select()
    .from(groupFreePermissions)
    .where(
      and(eq(groupFreePermissions.groupId, groupId), eq(groupFreePermissions.isActive, true))
    )
    .orderBy(desc(groupFreePermissions.updatedAt));

  if (!q) return rows;
  return rows.filter((r) => {
    const fullName = `${r.firstName} ${r.lastName || ''}`.toLowerCase();
    return (
      fullName.includes(q) ||
      (r.username || '').toLowerCase().includes(q) ||
      r.telegramUserId.includes(q)
    );
  });
}

export async function listAllFreeLogs(groupId: number, limit = 50) {
  return db
    .select()
    .from(groupFreeLogs)
    .where(eq(groupFreeLogs.groupId, groupId))
    .orderBy(desc(groupFreeLogs.createdAt))
    .limit(Math.min(100, Math.max(1, limit)));
}

export async function getAllFreeGroupSnapshot(groupId: number, search?: string) {
  const [group] = await db.select().from(groups).where(eq(groups.id, groupId)).limit(1);
  if (!group) {
    return null;
  }

  const q = search?.trim() || '';
  const [allActiveRows, memberRows, logs] = await Promise.all([
    db
      .select()
      .from(groupFreePermissions)
      .where(
        and(eq(groupFreePermissions.groupId, groupId), eq(groupFreePermissions.isActive, true))
      )
      .orderBy(desc(groupFreePermissions.updatedAt)),
    q
      ? db
          .select()
          .from(groupMembers)
          .where(
            and(
              eq(groupMembers.groupId, groupId),
              eq(groupMembers.isBot, false),
              or(
                ilike(groupMembers.firstName, `%${q}%`),
                ilike(groupMembers.lastName, `%${q}%`),
                ilike(groupMembers.username, `%${q}%`),
                ilike(groupMembers.telegramUserId, `%${q}%`)
              )
            )
          )
          .orderBy(desc(groupMembers.lastSeenAt))
          .limit(60)
      : db
          .select()
          .from(groupMembers)
          .where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.isBot, false)))
          .orderBy(desc(groupMembers.lastSeenAt))
          .limit(60),
    listAllFreeLogs(groupId, 40),
  ]);

  const activeSet = new Set(allActiveRows.map((r) => r.telegramUserId));
  const qLower = q.toLowerCase();
  const filteredActiveMembers = qLower
    ? allActiveRows.filter((r) => {
        const fullName = `${r.firstName} ${r.lastName || ''}`.toLowerCase();
        return (
          fullName.includes(qLower) ||
          (r.username || '').toLowerCase().includes(qLower) ||
          r.telegramUserId.includes(qLower)
        );
      })
    : allActiveRows;

  // Include active FREE members that may not yet appear in the top 60 group_members rows
  const memberMap = new Map<
    string,
    {
      telegramUserId: string;
      firstName: string;
      lastName: string | null;
      username: string | null;
      isAdmin: boolean;
      status: string;
      messageCount: number;
      lastSeenAt: string;
      isAllFree: boolean;
      permissionStatus: 'ALL FREE Active' | 'Standard Member';
    }
  >();

  for (const m of memberRows) {
    const isFree = activeSet.has(m.telegramUserId);
    memberMap.set(m.telegramUserId, {
      telegramUserId: m.telegramUserId,
      firstName: m.firstName,
      lastName: m.lastName,
      username: m.username,
      isAdmin: m.isAdmin,
      status: m.status,
      messageCount: m.messageCount,
      lastSeenAt: m.lastSeenAt.toISOString(),
      isAllFree: isFree,
      permissionStatus: isFree ? 'ALL FREE Active' : 'Standard Member',
    });
  }

  for (const freeRow of filteredActiveMembers) {
    if (!memberMap.has(freeRow.telegramUserId)) {
      memberMap.set(freeRow.telegramUserId, {
        telegramUserId: freeRow.telegramUserId,
        firstName: freeRow.firstName,
        lastName: freeRow.lastName,
        username: freeRow.username,
        isAdmin: false,
        status: 'member',
        messageCount: 0,
        lastSeenAt: freeRow.updatedAt.toISOString(),
        isAllFree: true,
        permissionStatus: 'ALL FREE Active',
      });
    }
  }

  return {
    group: {
      id: group.id,
      title: group.title,
      telegramChatId: group.telegramChatId,
      username: group.username,
      memberCount: group.memberCount,
      botStatus: group.botStatus,
      isActive: group.isActive,
    },
    activeFreeCount: allActiveRows.length,
    activeFreeMembers: filteredActiveMembers.map((r) => ({
      id: r.id,
      telegramUserId: r.telegramUserId,
      firstName: r.firstName,
      lastName: r.lastName,
      username: r.username,
      fullName: [r.firstName, r.lastName].filter(Boolean).join(' ').trim() || 'Member',
      grantedByTelegramId: r.grantedByTelegramId,
      grantedByName: r.grantedByName,
      note: r.note,
      isActive: r.isActive,
      permissionStatus: 'ALL FREE Active' as const,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    })),
    searchableMembers: Array.from(memberMap.values()),
    activityLogs: logs.map((l) => ({
      id: l.id,
      telegramUserId: l.telegramUserId,
      targetName: l.targetName,
      targetUsername: l.targetUsername,
      action: l.action as 'grant' | 'revoke',
      actorName: l.actorName,
      actorTelegramId: l.actorTelegramId,
      source: l.source as 'telegram' | 'dashboard',
      reason: l.reason,
      createdAt: l.createdAt.toISOString(),
    })),
  };
}

export async function verifyTelegramGroupAdminAccess(params: {
  chatId: string;
  userId?: number;
  username?: string;
}): Promise<{ allowed: boolean; isCreator: boolean; isPlatformAdmin: boolean }> {
  if (!params.userId) {
    return { allowed: false, isCreator: false, isPlatformAdmin: false };
  }
  const [ownerOk, platform] = await Promise.all([
    isBotOwner(params.userId, params.username),
    isAuthorizedTelegramAdmin(params.userId, params.username),
  ]);
  if (ownerOk || platform.authorized) {
    return { allowed: true, isCreator: false, isPlatformAdmin: true };
  }
  const tg = await isTelegramChatAdministrator(params.chatId, params.userId);
  return {
    allowed: tg.isAdmin,
    isCreator: tg.status === 'creator',
    isPlatformAdmin: false,
  };
}

async function resolveFreeTargetUser(params: {
  groupId: number;
  chatId: string;
  message: BroadcastCommandMessage;
  args: string[];
}): Promise<{
  userId: string | null;
  firstName: string;
  lastName: string | null;
  username: string | null;
  isBot: boolean;
  noteArgs: string[];
}> {
  const replied = params.message.reply_to_message?.from;
  if (replied?.id) {
    return {
      userId: String(replied.id),
      firstName: replied.first_name || 'Member',
      lastName: null,
      username: replied.username || null,
      isBot: Boolean(replied.is_bot),
      noteArgs: [...params.args],
    };
  }

  const first = params.args[0]?.trim() || '';
  if (/^\d{4,20}$/.test(first)) {
    const uid = first;
    // Try DB first, then live Telegram getChatMember lookup for display details
    const [member] = await db
      .select()
      .from(groupMembers)
      .where(and(eq(groupMembers.groupId, params.groupId), eq(groupMembers.telegramUserId, uid)))
      .limit(1);
    if (member) {
      return {
        userId: uid,
        firstName: member.firstName,
        lastName: member.lastName,
        username: member.username,
        isBot: member.isBot,
        noteArgs: params.args.slice(1),
      };
    }

    const [freeRow] = await db
      .select()
      .from(groupFreePermissions)
      .where(
        and(
          eq(groupFreePermissions.groupId, params.groupId),
          eq(groupFreePermissions.telegramUserId, uid)
        )
      )
      .limit(1);
    if (freeRow) {
      return {
        userId: uid,
        firstName: freeRow.firstName,
        lastName: freeRow.lastName,
        username: freeRow.username,
        isBot: false,
        noteArgs: params.args.slice(1),
      };
    }

    const tgMember = await getTelegramChatMember(params.chatId, Number(uid));
    if (tgMember.ok && tgMember.member?.user) {
      const u = tgMember.member.user;
      return {
        userId: uid,
        firstName: u.first_name || 'Member',
        lastName: null,
        username: u.username || null,
        isBot: Boolean(u.is_bot),
        noteArgs: params.args.slice(1),
      };
    }

    return {
      userId: uid,
      firstName: `User ${uid}`,
      lastName: null,
      username: null,
      isBot: false,
      noteArgs: params.args.slice(1),
    };
  }

  if (first.startsWith('@') && first.length > 2) {
    const clean = first.slice(1).toLowerCase();
    const [memberMatch] = await db
      .select()
      .from(groupMembers)
      .where(
        and(
          eq(groupMembers.groupId, params.groupId),
          sql`lower(${groupMembers.username}) = ${clean}`
        )
      )
      .limit(1);
    if (memberMatch) {
      return {
        userId: memberMatch.telegramUserId,
        firstName: memberMatch.firstName,
        lastName: memberMatch.lastName,
        username: memberMatch.username,
        isBot: memberMatch.isBot,
        noteArgs: params.args.slice(1),
      };
    }

    const [freeMatch] = await db
      .select()
      .from(groupFreePermissions)
      .where(
        and(
          eq(groupFreePermissions.groupId, params.groupId),
          sql`lower(${groupFreePermissions.username}) = ${clean}`
        )
      )
      .limit(1);
    if (freeMatch) {
      return {
        userId: freeMatch.telegramUserId,
        firstName: freeMatch.firstName,
        lastName: freeMatch.lastName,
        username: freeMatch.username,
        isBot: false,
        noteArgs: params.args.slice(1),
      };
    }

    const [tgUserMatch] = await db
      .select()
      .from(telegramUsers)
      .where(sql`lower(${telegramUsers.username}) = ${clean}`)
      .limit(1);
    if (tgUserMatch) {
      return {
        userId: tgUserMatch.telegramUserId,
        firstName: tgUserMatch.firstName || clean,
        lastName: tgUserMatch.lastName,
        username: tgUserMatch.username || clean,
        isBot: false,
        noteArgs: params.args.slice(1),
      };
    }
  }

  return {
    userId: null,
    firstName: '',
    lastName: null,
    username: null,
    isBot: false,
    noteArgs: [...params.args],
  };
}

export async function handleFreePermissionCommand(params: {
  updateId: number;
  command: string;
  args: string[];
  rawArgsText: string;
  message: BroadcastCommandMessage;
  ensureGroupRegistered: (chatId: string) => Promise<typeof groups.$inferSelect | null>;
}): Promise<{
  handled: boolean;
  failed?: boolean;
  reason: string;
  command: string;
  replyMessageId?: number;
}> {
  const { command, args, message, ensureGroupRegistered } = params;
  const chatId = String(message.chat.id);
  const isGroupChat = message.chat.type === 'group' || message.chat.type === 'supergroup';
  const replyToMessageId = isGroupChat ? message.message_id : undefined;

  if (!isGroupChat) {
    const sent = await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      text: [
        '🛡️ <b>ALL FREE Manager — Group Chat Required</b>',
        `Run <code>/${escapeHtml(command)}</code> inside your Telegram group to manage per-group ALL FREE moderation permissions.`,
        '',
        '• <code>/free</code> (reply, @username, or user ID)',
        '• <code>/unfree</code> (reply, @username, or user ID)',
        '• <code>/freelist</code> (Group Admins only)',
      ].join('\n'),
    });
    return {
      handled: true,
      failed: !sent.ok,
      reason: 'free_group_required',
      command,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  const perm = await verifyTelegramGroupAdminAccess({
    chatId,
    userId: message.from?.id,
    username: message.from?.username,
  });

  if (!perm.allowed) {
    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId,
      parseMode: 'HTML',
      text: `🚫 <b>Access Denied</b>\nOnly verified <b>Group Administrators</b> or authorized <b>Group Owners</b> can use <code>/${escapeHtml(command)}</code>.`,
    });
    return {
      handled: true,
      failed: !sent.ok,
      reason: 'free_admin_only',
      command,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  const group = await ensureGroupRegistered(chatId);
  if (!group) {
    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId,
      parseMode: 'HTML',
      text: '⚠️ Group is still activating. Please try again in a moment.',
    });
    return {
      handled: true,
      failed: !sent.ok,
      reason: 'free_group_unavailable',
      command,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  const actorName = message.from
    ? `${message.from.first_name || 'Admin'}${message.from.username ? ` (@${message.from.username})` : ''}`
    : 'Group Admin';
  const actorTelegramId = message.from?.id ? String(message.from.id) : null;

  if (command === 'freelist') {
    const activeRows = await listActiveAllFreeMembers(group.id);
    const lines = [
      `👑 <b>ALL FREE MEMBERS — ${escapeHtml(group.title)}</b>`,
      `• <b>Group ID:</b> <code>${group.id}</code> · <b>Telegram ID:</b> <code>${escapeHtml(group.telegramChatId)}</code>`,
      `• <b>Active ALL FREE Count:</b> <b>${activeRows.length}</b>`,
      '',
    ];

    if (activeRows.length === 0) {
      lines.push('<i>No members currently have ALL FREE enabled in this group.</i>');
      lines.push('Use <code>/free</code> (reply or user ID) to grant ALL FREE.');
    } else {
      for (const [idx, row] of activeRows.slice(0, 40).entries()) {
        const fullName = [row.firstName, row.lastName].filter(Boolean).join(' ').trim() || 'Member';
        const handle = row.username ? ` (@${escapeHtml(row.username)})` : '';
        lines.push(
          `${idx + 1}. <b>${escapeHtml(fullName)}</b>${handle} · <code>${row.telegramUserId}</code> · <i>Granted by ${escapeHtml(row.grantedByName)}</i>`
        );
      }
      if (activeRows.length > 40) {
        lines.push(`\n<i>Showing 40 of ${activeRows.length} active ALL FREE members. View full table on the web dashboard.</i>`);
      }
    }

    lines.push('');
    lines.push('<i>Scope: Message moderation exemption only (Anti-Link, Locks, Flood). Ranking, XP &amp; Roles remain standard.</i>');

    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId,
      parseMode: 'HTML',
      text: lines.join('\n'),
    });
    return {
      handled: true,
      failed: !sent.ok,
      reason: 'freelist_shown',
      command,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  const target = await resolveFreeTargetUser({
    groupId: group.id,
    chatId,
    message,
    args,
  });

  if (!target.userId) {
    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId,
      parseMode: 'HTML',
      text: [
        `⚠️ <b>Usage:</b> Reply to a member with <code>/${escapeHtml(command)}</code> or pass a numeric ID / @username:`,
        `<code>/${escapeHtml(command)} 123456789</code> or <code>/${escapeHtml(command)} @username</code>`,
      ].join('\n'),
    });
    return {
      handled: true,
      failed: !sent.ok,
      reason: `${command}_missing_target`,
      command,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  if (target.isBot) {
    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId,
      parseMode: 'HTML',
      text: '⚠️ Bots cannot be assigned member ALL FREE permissions.',
    });
    return {
      handled: true,
      failed: !sent.ok,
      reason: `${command}_bot_target`,
      command,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  const targetFullName = [target.firstName, target.lastName].filter(Boolean).join(' ').trim() || 'Member';
  const targetHandle = target.username ? ` (@${escapeHtml(target.username)})` : '';
  const optionalNote = target.noteArgs.join(' ').trim() || null;

  if (command === 'free') {
    await grantAllFreePermission({
      groupId: group.id,
      telegramChatId: group.telegramChatId,
      telegramUserId: target.userId,
      firstName: target.firstName,
      lastName: target.lastName,
      username: target.username,
      grantedByTelegramId: actorTelegramId,
      grantedByName: actorName,
      source: 'telegram',
      note: optionalNote,
    });

    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId,
      parseMode: 'HTML',
      text: [
        '✅ <b>ALL FREE GRANTED</b>',
        `• <b>Member:</b> ${escapeHtml(targetFullName)}${targetHandle}`,
        `• <b>Telegram ID:</b> <code>${escapeHtml(target.userId)}</code>`,
        `• <b>Group:</b> ${escapeHtml(group.title)} (<code>${escapeHtml(group.telegramChatId)}</code>)`,
        '• <b>Status:</b> ALL FREE Active (Message moderation locks, anti-link &amp; flood exempt)',
        '• <b>Note:</b> Does not grant Ranking Free, Role Free, or Admin privileges.',
      ].join('\n'),
    });
    return {
      handled: true,
      failed: !sent.ok,
      reason: 'free_granted',
      command,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  // /unfree
  const res = await revokeAllFreePermission({
    groupId: group.id,
    telegramChatId: group.telegramChatId,
    telegramUserId: target.userId,
    actorTelegramId,
    actorName,
    source: 'telegram',
    reason: optionalNote,
  });

  const sent = await sendTelegramMessage({
    chatId,
    replyToMessageId,
    parseMode: 'HTML',
    text: res.wasActive
      ? [
          '🛑 <b>ALL FREE REVOKED</b>',
          `• <b>Member:</b> ${escapeHtml(targetFullName)}${targetHandle}`,
          `• <b>Telegram ID:</b> <code>${escapeHtml(target.userId)}</code>`,
          `• <b>Group:</b> ${escapeHtml(group.title)} (<code>${escapeHtml(group.telegramChatId)}</code>)`,
          '• <b>Status:</b> Standard Member (Normal group moderation rules now apply)',
        ].join('\n')
      : [
          'ℹ️ <b>No Active ALL FREE Found</b>',
          `<b>${escapeHtml(targetFullName)}</b> (<code>${escapeHtml(target.userId)}</code>) did not have ALL FREE active in <b>${escapeHtml(group.title)}</b>.`,
        ].join('\n'),
  });
  return {
    handled: true,
    failed: !sent.ok,
    reason: res.wasActive ? 'free_revoked' : 'free_not_active',
    command,
    replyMessageId: sent.ok ? sent.messageId : undefined,
  };
}
