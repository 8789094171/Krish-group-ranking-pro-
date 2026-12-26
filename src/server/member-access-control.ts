import { and, eq, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  groupFreePermissions,
  groupMembers,
  groups,
  systemSettings,
  telegramUsers,
} from '../db/schema.ts';
import { writeAuditLog } from '../db/users.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import { formatBotCard } from './bot-reply-formatter.ts';
import { isAuthorizedTelegramAdmin } from './broadcast.ts';
import type { BroadcastCommandMessage } from './broadcast-commands.ts';
import { isBotOwner } from './group-removal-system.ts';
import {
  getTelegramChatMember,
  isTelegramChatAdministrator,
  sendTelegramMessage,
} from './telegram.ts';

export const MEMBER_ACCESS_CONTROL_SETTING_KEY = 'member_access_control_v1';

export const MEMBER_ACCESS_CONTROL_COMMAND_NAMES = new Set<string>([
  'unlimited',
  'removeunlimited',
  'unlimit',
  'unlimitedlist',
  'allowcmd',
  'disallowcmd',
  'cmdaccess',
]);

// Commands that already require Owner/Platform Admin/Group Admin privileges and must never be bypassed by member allowlists
const STRICT_PRIVILEGED_COMMANDS = new Set<string>([
  'addadmin',
  'removeadmin',
  'adminlist',
  'broadcast',
  'gbroadcast',
  'cbroadcast',
  'channelbroadcast',
  'gcast',
  'ccast',
  'ucast',
  'acast',
  'schedulebroadcast',
  'promoon',
  'promooff',
  'promonow',
  'promotime',
  'promosettings',
  'promocampaigns',
  'promoinfo',
  'promoapprove',
  'promoreject',
  'promopause',
  'promoresume',
  'promoimport',
  'promoretries',
  'setpromo',
  'delpromo',
  'ownerpanel',
  'growthpanel',
  'growthsettings',
  'groupremove',
  'groupblock',
  'groupunblock',
  'addpremium',
  'removepremium',
  'setpremium',
  'freepremium',
  'setprice',
  'setduration',
  'blockuser',
  'unblockuser',
  'unlimited',
  'removeunlimited',
  'unlimit',
  'allowcmd',
  'disallowcmd',
  'free',
  'unfree',
  'ban',
  'dban',
  'kick',
  'mute',
  'unmute',
  'promote',
  'demote',
  'purge',
]);

export interface UnlimitedMemberEntry {
  telegramUserId: string;
  firstName: string;
  lastName: string | null;
  username: string | null;
  grantedByTelegramId: string | null;
  grantedByName: string;
  note: string | null;
  grantedAt: string;
}

export interface CommandAllowlistEntry {
  command: string;
  allowedUsers: Record<
    string,
    {
      telegramUserId: string;
      firstName: string;
      username: string | null;
      addedByTelegramId: string | null;
      addedByName: string;
      addedAt: string;
    }
  >;
  updatedAt: string;
}

export interface MemberAccessControlConfig {
  globalUnlimited: Record<string, UnlimitedMemberEntry>;
  groupUnlimited: Record<string, Record<string, UnlimitedMemberEntry>>;
  groupCommandAllowlists: Record<string, Record<string, CommandAllowlistEntry>>;
  updatedAt: string;
}

const DEFAULT_CONFIG: MemberAccessControlConfig = {
  globalUnlimited: {},
  groupUnlimited: {},
  groupCommandAllowlists: {},
  updatedAt: new Date(0).toISOString(),
};

let cachedConfig: { value: MemberAccessControlConfig; expiresAt: number } | null = null;
const CONFIG_CACHE_TTL_MS = 15_000;

const groupIdToChatIdCache = new Map<number, { chatId: string; expiresAt: number }>();
const GROUP_CHAT_ID_TTL_MS = 60_000;

let writeChain: Promise<unknown> = Promise.resolve();

function normalizeConfig(raw: unknown): MemberAccessControlConfig {
  if (!raw || typeof raw !== 'object') {
    return {
      globalUnlimited: {},
      groupUnlimited: {},
      groupCommandAllowlists: {},
      updatedAt: new Date().toISOString(),
    };
  }
  const obj = raw as Partial<MemberAccessControlConfig>;
  return {
    globalUnlimited:
      obj.globalUnlimited && typeof obj.globalUnlimited === 'object' ? { ...obj.globalUnlimited } : {},
    groupUnlimited:
      obj.groupUnlimited && typeof obj.groupUnlimited === 'object' ? { ...obj.groupUnlimited } : {},
    groupCommandAllowlists:
      obj.groupCommandAllowlists && typeof obj.groupCommandAllowlists === 'object'
        ? { ...obj.groupCommandAllowlists }
        : {},
    updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : new Date().toISOString(),
  };
}

export function invalidateMemberAccessControlCache(): void {
  cachedConfig = null;
}

export async function getMemberAccessControlConfig(): Promise<MemberAccessControlConfig> {
  const now = Date.now();
  if (cachedConfig && cachedConfig.expiresAt > now) {
    return cachedConfig.value;
  }

  try {
    const [row] = await db
      .select()
      .from(systemSettings)
      .where(eq(systemSettings.settingKey, MEMBER_ACCESS_CONTROL_SETTING_KEY))
      .limit(1);

    const cfg = row ? normalizeConfig(row.settingValue) : normalizeConfig(DEFAULT_CONFIG);
    cachedConfig = { value: cfg, expiresAt: now + CONFIG_CACHE_TTL_MS };
    return cfg;
  } catch {
    return normalizeConfig(DEFAULT_CONFIG);
  }
}

async function mutateMemberAccessConfig<T>(
  mutator: (cfg: MemberAccessControlConfig) => Promise<T> | T
): Promise<T> {
  const run = async (): Promise<T> => {
    invalidateMemberAccessControlCache();
    const current = await getMemberAccessControlConfig();
    const cloned: MemberAccessControlConfig = {
      globalUnlimited: { ...current.globalUnlimited },
      groupUnlimited: Object.fromEntries(
        Object.entries(current.groupUnlimited).map(([k, v]) => [k, { ...v }])
      ),
      groupCommandAllowlists: Object.fromEntries(
        Object.entries(current.groupCommandAllowlists).map(([chatKey, cmds]) => [
          chatKey,
          Object.fromEntries(
            Object.entries(cmds).map(([cmdKey, entry]) => [
              cmdKey,
              {
                ...entry,
                allowedUsers: { ...entry.allowedUsers },
              },
            ])
          ),
        ])
      ),
      updatedAt: current.updatedAt,
    };

    const result = await mutator(cloned);
    cloned.updatedAt = new Date().toISOString();

    await db
      .insert(systemSettings)
      .values({
        settingKey: MEMBER_ACCESS_CONTROL_SETTING_KEY,
        settingValue: cloned,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: systemSettings.settingKey,
        set: {
          settingValue: cloned,
          updatedAt: new Date(),
        },
      });

    cachedConfig = { value: cloned, expiresAt: Date.now() + CONFIG_CACHE_TTL_MS };
    return result;
  };

  const next = writeChain.then(run, run);
  writeChain = next.catch(() => {});
  return next;
}

export async function isMemberUnlimited(params: {
  userId?: number | string | null;
  chatId?: number | string | null;
}): Promise<boolean> {
  const uid = params.userId !== undefined && params.userId !== null ? String(params.userId).trim() : '';
  if (!uid || !/^\d{3,20}$/.test(uid)) return false;

  const cfg = await getMemberAccessControlConfig();
  if (cfg.globalUnlimited[uid]) {
    return true;
  }

  const cid = params.chatId !== undefined && params.chatId !== null ? String(params.chatId).trim() : '';
  if (cid && cfg.groupUnlimited[cid]?.[uid]) {
    return true;
  }

  return false;
}

export async function isMemberUnlimitedForGroupId(params: {
  groupId: number;
  userId?: number | string | null;
}): Promise<boolean> {
  const uid = params.userId !== undefined && params.userId !== null ? String(params.userId).trim() : '';
  if (!uid || !/^\d{3,20}$/.test(uid)) return false;

  const cfg = await getMemberAccessControlConfig();
  if (cfg.globalUnlimited[uid]) return true;
  if (!params.groupId) return false;

  const now = Date.now();
  let chatIdStr = '';
  const cachedChat = groupIdToChatIdCache.get(params.groupId);
  if (cachedChat && cachedChat.expiresAt > now) {
    chatIdStr = cachedChat.chatId;
  } else {
    const [grp] = await db
      .select({ telegramChatId: groups.telegramChatId })
      .from(groups)
      .where(eq(groups.id, params.groupId))
      .limit(1);
    if (grp?.telegramChatId) {
      chatIdStr = grp.telegramChatId;
      groupIdToChatIdCache.set(params.groupId, {
        chatId: chatIdStr,
        expiresAt: now + GROUP_CHAT_ID_TTL_MS,
      });
      if (groupIdToChatIdCache.size > 500) {
        const oldest = groupIdToChatIdCache.keys().next().value;
        if (oldest !== undefined) groupIdToChatIdCache.delete(oldest);
      }
    }
  }

  return Boolean(chatIdStr && cfg.groupUnlimited[chatIdStr]?.[uid]);
}

export async function checkGroupCommandMemberAllowlist(params: {
  chatId: number | string;
  userId?: number;
  username?: string;
  command: string;
}): Promise<{ allowed: boolean; restrictedCount: number }> {
  const cmd = params.command.toLowerCase().trim().replace(/^\//, '');
  if (!cmd || STRICT_PRIVILEGED_COMMANDS.has(cmd)) {
    return { allowed: true, restrictedCount: 0 };
  }

  const cid = String(params.chatId).trim();
  const cfg = await getMemberAccessControlConfig();
  const entry = cfg.groupCommandAllowlists[cid]?.[cmd];
  if (!entry || !entry.allowedUsers) {
    return { allowed: true, restrictedCount: 0 };
  }

  const allowedKeys = Object.keys(entry.allowedUsers);
  if (allowedKeys.length === 0) {
    return { allowed: true, restrictedCount: 0 };
  }

  if (!params.userId) {
    return { allowed: false, restrictedCount: allowedKeys.length };
  }

  const uidStr = String(params.userId);
  if (entry.allowedUsers[uidStr]) {
    return { allowed: true, restrictedCount: allowedKeys.length };
  }

  // Bot Owner, Platform Admins, and Telegram Group Admins are never locked out
  const [ownerOk, platformAdmin, tgAdmin] = await Promise.all([
    isBotOwner(params.userId, params.username).catch(() => false),
    isAuthorizedTelegramAdmin(params.userId, params.username).catch(() => ({ authorized: false })),
    isTelegramChatAdministrator(cid, params.userId).catch(() => ({ isAdmin: false })),
  ]);

  if (ownerOk || platformAdmin.authorized || tgAdmin.isAdmin) {
    return { allowed: true, restrictedCount: allowedKeys.length };
  }

  return { allowed: false, restrictedCount: allowedKeys.length };
}

async function resolveTargetTelegramMember(params: {
  groupId?: number | null;
  chatId: string;
  message: BroadcastCommandMessage;
  args: string[];
}): Promise<{
  userId: string | null;
  firstName: string;
  lastName: string | null;
  username: string | null;
  isBot: boolean;
  restArgs: string[];
}> {
  const replied = params.message.reply_to_message?.from;
  if (replied?.id) {
    return {
      userId: String(replied.id),
      firstName: replied.first_name || 'Member',
      lastName: null,
      username: replied.username || null,
      isBot: Boolean(replied.is_bot),
      restArgs: [...params.args],
    };
  }

  const first = (params.args[0] || '').trim();
  if (/^\d{4,20}$/.test(first)) {
    const uid = first;
    if (params.groupId) {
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
          restArgs: params.args.slice(1),
        };
      }
    }

    const [tgUser] = await db
      .select()
      .from(telegramUsers)
      .where(eq(telegramUsers.telegramUserId, uid))
      .limit(1);
    if (tgUser) {
      return {
        userId: uid,
        firstName: tgUser.firstName || `User ${uid}`,
        lastName: tgUser.lastName,
        username: tgUser.username,
        isBot: false,
        restArgs: params.args.slice(1),
      };
    }

    const tgMember = await getTelegramChatMember(params.chatId, Number(uid)).catch(() => ({
      ok: false as const,
    }));
    if (tgMember.ok && tgMember.member?.user) {
      const u = tgMember.member.user;
      return {
        userId: uid,
        firstName: u.first_name || 'Member',
        lastName: null,
        username: u.username || null,
        isBot: Boolean(u.is_bot),
        restArgs: params.args.slice(1),
      };
    }

    return {
      userId: uid,
      firstName: `User ${uid}`,
      lastName: null,
      username: null,
      isBot: false,
      restArgs: params.args.slice(1),
    };
  }

  if (first.startsWith('@') && first.length > 2) {
    const clean = first.slice(1).toLowerCase();
    if (params.groupId) {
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
          restArgs: params.args.slice(1),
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
          restArgs: params.args.slice(1),
        };
      }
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
        restArgs: params.args.slice(1),
      };
    }
  }

  return {
    userId: null,
    firstName: '',
    lastName: null,
    username: null,
    isBot: false,
    restArgs: [...params.args],
  };
}

export async function handleMemberAccessControlCommand(params: {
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
  const cmd = params.command.toLowerCase();
  const chatId = String(params.message.chat.id);
  const isGroup = params.message.chat.type === 'group' || params.message.chat.type === 'supergroup';
  const replyToMessageId = isGroup ? params.message.message_id : undefined;
  const from = params.message.from;

  const [ownerOk, platformAdmin, tgAdmin] = await Promise.all([
    from?.id ? isBotOwner(from.id, from.username).catch(() => false) : Promise.resolve(false),
    from?.id
      ? isAuthorizedTelegramAdmin(from.id, from.username).catch(() => ({ authorized: false }))
      : Promise.resolve({ authorized: false }),
    isGroup && from?.id
      ? isTelegramChatAdministrator(chatId, from.id).catch(() => ({ isAdmin: false }))
      : Promise.resolve({ isAdmin: false }),
  ]);

  const isGlobalManager = ownerOk || platformAdmin.authorized;
  const isGroupManager = isGlobalManager || tgAdmin.isAdmin;

  const actorName = from
    ? `${from.first_name || 'Admin'}${from.username ? ` (@${from.username})` : ''}`
    : 'Admin';
  const actorTelegramId = from?.id ? String(from.id) : null;

  // 1. /unlimitedlist
  if (cmd === 'unlimitedlist') {
    if (!isGroup && !isGlobalManager) {
      const sent = await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        text: '🚫 Only the <b>Bot Owner</b> or <b>Group Administrators</b> can view the Unlimited Members list.',
      });
      return {
        handled: true,
        failed: !sent.ok,
        reason: 'unlimitedlist_denied',
        command: cmd,
        replyMessageId: sent.ok ? sent.messageId : undefined,
      };
    }
    if (isGroup && !isGroupManager) {
      const sent = await sendTelegramMessage({
        chatId,
        replyToMessageId,
        parseMode: 'HTML',
        text: '🚫 Only <b>Group Administrators</b> or the <b>Bot Owner</b> can run <code>/unlimitedlist</code>.',
      });
      return {
        handled: true,
        failed: !sent.ok,
        reason: 'unlimitedlist_group_denied',
        command: cmd,
        replyMessageId: sent.ok ? sent.messageId : undefined,
      };
    }

    const cfg = await getMemberAccessControlConfig();
    const globalEntries = Object.values(cfg.globalUnlimited);
    const groupEntries = isGroup ? Object.values(cfg.groupUnlimited[chatId] || {}) : [];

    const lines: string[] = [
      '♾️ <b>ALL-SYSTEM UNLIMITED MEMBERS</b>',
      '',
      `<b>Global Unlimited (All Groups &amp; DM):</b> ${globalEntries.length}`,
    ];

    if (globalEntries.length === 0) {
      lines.push('<i>None configured.</i>');
    } else {
      globalEntries.slice(0, 25).forEach((e, idx) => {
        const name = [e.firstName, e.lastName].filter(Boolean).join(' ').trim() || 'Member';
        const handle = e.username ? ` (@${escapeHtml(e.username)})` : '';
        lines.push(`${idx + 1}. <b>${escapeHtml(name)}</b>${handle} · <code>${escapeHtml(e.telegramUserId)}</code>`);
      });
    }

    if (isGroup) {
      lines.push('');
      lines.push(`<b>This Group Unlimited Members:</b> ${groupEntries.length}`);
      if (groupEntries.length === 0) {
        lines.push('<i>None configured for this group yet. Use /unlimited (reply or @username/ID).</i>');
      } else {
        groupEntries.slice(0, 30).forEach((e, idx) => {
          const name = [e.firstName, e.lastName].filter(Boolean).join(' ').trim() || 'Member';
          const handle = e.username ? ` (@${escapeHtml(e.username)})` : '';
          lines.push(`${idx + 1}. <b>${escapeHtml(name)}</b>${handle} · <code>${escapeHtml(e.telegramUserId)}</code>`);
        });
      }
    }

    lines.push('');
    lines.push(
      '<i>Unlimited Scope: Paid VIP bypass, Zero Command Anti-Flood, Moderation/Locks exempt, AI Chat &amp; PIC Studio unlimited, Economy work/beg zero cooldown.</i>'
    );

    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId,
      parseMode: 'HTML',
      text: lines.join('\n'),
    });
    return {
      handled: true,
      failed: !sent.ok,
      reason: 'unlimitedlist_shown',
      command: cmd,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  // 2. /unlimited & /removeunlimited & /unlimit
  if (cmd === 'unlimited' || cmd === 'removeunlimited' || cmd === 'unlimit') {
    const wantsGlobal =
      !isGroup || params.args.some((a) => a.toLowerCase() === 'global');

    if (wantsGlobal && !isGlobalManager) {
      const sent = await sendTelegramMessage({
        chatId,
        replyToMessageId,
        parseMode: 'HTML',
        text: isGroup
          ? '🚫 Only the <b>Bot Owner</b> or <b>Platform Admins</b> can grant/revoke <b>Global Unlimited</b> access. Group Admins can omit <code>global</code> to manage this group only.'
          : '🚫 Only the <b>Bot Owner</b> or <b>Platform Admins</b> can grant/revoke Global Unlimited access in DM.',
      });
      return {
        handled: true,
        failed: !sent.ok,
        reason: `${cmd}_global_denied`,
        command: cmd,
        replyMessageId: sent.ok ? sent.messageId : undefined,
      };
    }

    if (!wantsGlobal && !isGroupManager) {
      const sent = await sendTelegramMessage({
        chatId,
        replyToMessageId,
        parseMode: 'HTML',
        text: `🚫 Only <b>Group Administrators</b> or the <b>Bot Owner</b> can use <code>/${escapeHtml(cmd)}</code> in this group.`,
      });
      return {
        handled: true,
        failed: !sent.ok,
        reason: `${cmd}_group_denied`,
        command: cmd,
        replyMessageId: sent.ok ? sent.messageId : undefined,
      };
    }

    const group = isGroup ? await params.ensureGroupRegistered(chatId) : null;
    const filteredArgs = params.args.filter((a) => a.toLowerCase() !== 'global');
    const target = await resolveTargetTelegramMember({
      groupId: group?.id ?? null,
      chatId,
      message: params.message,
      args: filteredArgs,
    });

    if (!target.userId) {
      const sent = await sendTelegramMessage({
        chatId,
        replyToMessageId,
        parseMode: 'HTML',
        text: [
          `⚠️ <b>Usage:</b> Reply to a member with <code>/${escapeHtml(cmd)}</code> or pass an ID / @username:`,
          `• <code>/${escapeHtml(cmd)} 123456789</code>`,
          `• <code>/${escapeHtml(cmd)} @username</code>`,
          isGlobalManager ? `• <code>/${escapeHtml(cmd)} 123456789 global</code> (all groups &amp; DM)` : '',
        ]
          .filter(Boolean)
          .join('\n'),
      });
      return {
        handled: true,
        failed: !sent.ok,
        reason: `${cmd}_missing_target`,
        command: cmd,
        replyMessageId: sent.ok ? sent.messageId : undefined,
      };
    }

    if (target.isBot) {
      const sent = await sendTelegramMessage({
        chatId,
        replyToMessageId,
        parseMode: 'HTML',
        text: '⚠️ Bots cannot be assigned member Unlimited permissions.',
      });
      return {
        handled: true,
        failed: !sent.ok,
        reason: `${cmd}_bot_target`,
        command: cmd,
        replyMessageId: sent.ok ? sent.messageId : undefined,
      };
    }

    const targetFullName = [target.firstName, target.lastName].filter(Boolean).join(' ').trim() || 'Member';
    const targetHandle = target.username ? ` (@${escapeHtml(target.username)})` : '';
    const noteText = target.restArgs.join(' ').trim().slice(0, 200) || null;

    if (cmd === 'unlimited') {
      const entry: UnlimitedMemberEntry = {
        telegramUserId: target.userId,
        firstName: target.firstName,
        lastName: target.lastName,
        username: target.username,
        grantedByTelegramId: actorTelegramId,
        grantedByName: actorName,
        note: noteText,
        grantedAt: new Date().toISOString(),
      };

      await mutateMemberAccessConfig((cfg) => {
        if (wantsGlobal) {
          cfg.globalUnlimited[target.userId!] = entry;
        } else {
          if (!cfg.groupUnlimited[chatId]) cfg.groupUnlimited[chatId] = {};
          cfg.groupUnlimited[chatId][target.userId!] = entry;
        }
      });

      await writeAuditLog({
        action: wantsGlobal ? 'global_unlimited_granted' : 'group_unlimited_granted',
        targetType: wantsGlobal ? 'telegram_user' : 'group',
        targetId: wantsGlobal ? target.userId : String(group?.id || chatId),
        status: 'success',
        details: {
          telegramChatId: chatId,
          telegramUserId: target.userId,
          targetName: targetFullName,
          grantedBy: actorName,
        },
      }).catch(() => {});

      const sent = await sendTelegramMessage({
        chatId,
        replyToMessageId,
        parseMode: 'HTML',
        text: formatBotCard({
          theme: 'owner',
          title: wantsGlobal ? 'GLOBAL ALL-SYSTEM UNLIMITED GRANTED' : 'GROUP ALL-SYSTEM UNLIMITED GRANTED',
          statusBadge: 'UNLIMITED ACTIVE',
          lines: [
            `• <b>Member:</b> ${escapeHtml(targetFullName)}${targetHandle}`,
            `• <b>Telegram ID:</b> <code>${escapeHtml(target.userId)}</code>`,
            `• <b>Scope:</b> ${wantsGlobal ? '🌍 All Groups &amp; Private DM' : `🏛️ ${escapeHtml(group?.title || chatId)}`}`,
            '',
            '<b>Unlocked Unlimited Systems:</b>',
            '• 💎 Paid / VIP Feature Gate Bypass (100% Free)',
            '• ⚡ Command Anti-Flood Exempt (Zero Rate Throttle)',
            '• 🛡️ Group Moderation Locks, Anti-Link &amp; Slowmode Exempt',
            '• 🤖 Krish AI Chat &amp; PIC Work / Photo Studio Unlimited',
            '• 💰 Economy /work &amp; /beg Zero Cooldown',
            '',
            '<i>Admin/Owner security commands remain restricted to authorized admins.</i>',
          ],
        }),
      });
      return {
        handled: true,
        failed: !sent.ok,
        reason: 'unlimited_granted',
        command: cmd,
        replyMessageId: sent.ok ? sent.messageId : undefined,
      };
    }

    // Revoke (/removeunlimited or /unlimit)
    const removed = await mutateMemberAccessConfig((cfg) => {
      if (wantsGlobal) {
        const existed = Boolean(cfg.globalUnlimited[target.userId!]);
        delete cfg.globalUnlimited[target.userId!];
        return existed;
      }
      const existed = Boolean(cfg.groupUnlimited[chatId]?.[target.userId!]);
      if (cfg.groupUnlimited[chatId]) {
        delete cfg.groupUnlimited[chatId][target.userId!];
        if (Object.keys(cfg.groupUnlimited[chatId]).length === 0) {
          delete cfg.groupUnlimited[chatId];
        }
      }
      return existed;
    });

    await writeAuditLog({
      action: wantsGlobal ? 'global_unlimited_revoked' : 'group_unlimited_revoked',
      targetType: wantsGlobal ? 'telegram_user' : 'group',
      targetId: wantsGlobal ? target.userId : String(group?.id || chatId),
      status: 'success',
      details: {
        telegramChatId: chatId,
        telegramUserId: target.userId,
        removed,
        actorName,
      },
    }).catch(() => {});

    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId,
      parseMode: 'HTML',
      text: removed
        ? `🛑 <b>Unlimited Access Revoked</b>\n<b>${escapeHtml(targetFullName)}</b> (<code>${escapeHtml(target.userId)}</code>) no longer has ${wantsGlobal ? 'Global' : 'this group’s'} All-System Unlimited access.`
        : `ℹ️ <b>${escapeHtml(targetFullName)}</b> (<code>${escapeHtml(target.userId)}</code>) did not have active ${wantsGlobal ? 'Global' : 'group'} Unlimited access.`,
    });
    return {
      handled: true,
      failed: !sent.ok,
      reason: removed ? 'unlimited_revoked' : 'unlimited_not_active',
      command: cmd,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  // 3. Per-Command Selected-Member Access (/allowcmd, /disallowcmd, /cmdaccess)
  if (!isGroup) {
    const sent = await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      text: `🛡️ Run <code>/${escapeHtml(cmd)}</code> inside a Telegram group to manage selected-member command permissions for that group.`,
    });
    return {
      handled: true,
      failed: !sent.ok,
      reason: `${cmd}_group_required`,
      command: cmd,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  if (!isGroupManager) {
    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId,
      parseMode: 'HTML',
      text: `🚫 Only <b>Group Administrators</b> or the <b>Bot Owner</b> can use <code>/${escapeHtml(cmd)}</code>.`,
    });
    return {
      handled: true,
      failed: !sent.ok,
      reason: `${cmd}_admin_only`,
      command: cmd,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  if (cmd === 'cmdaccess') {
    const requestedCmd = (params.args[0] || '').toLowerCase().replace(/^\//, '').trim();
    const cfg = await getMemberAccessControlConfig();
    const groupCmds = cfg.groupCommandAllowlists[chatId] || {};

    if (requestedCmd) {
      const entry = groupCmds[requestedCmd];
      const users = entry ? Object.values(entry.allowedUsers) : [];
      const lines = [
        `🔐 <b>COMMAND ACCESS — /${escapeHtml(requestedCmd)}</b>`,
        '',
        users.length === 0
          ? `• <b>Status:</b> Open to all group members (unless admin-only)`
          : `• <b>Status:</b> Restricted to <b>${users.length}</b> selected member(s) + Group Admins`,
      ];
      users.forEach((u, idx) => {
        const handle = u.username ? ` (@${escapeHtml(u.username)})` : '';
        lines.push(`${idx + 1}. <b>${escapeHtml(u.firstName)}</b>${handle} · <code>${escapeHtml(u.telegramUserId)}</code>`);
      });
      const sent = await sendTelegramMessage({
        chatId,
        replyToMessageId,
        parseMode: 'HTML',
        text: lines.join('\n'),
      });
      return {
        handled: true,
        failed: !sent.ok,
        reason: 'cmdaccess_single',
        command: cmd,
        replyMessageId: sent.ok ? sent.messageId : undefined,
      };
    }

    const restrictedEntries = Object.values(groupCmds).filter(
      (e) => Object.keys(e.allowedUsers).length > 0
    );
    const lines = [
      '🔐 <b>GROUP SELECTED-MEMBER COMMAND RESTRICTIONS</b>',
      '',
    ];
    if (restrictedEntries.length === 0) {
      lines.push('<i>No commands are restricted to specific members in this group.</i>');
      lines.push('');
      lines.push('Example: <code>/allowcmd play @username</code> or reply to a member with <code>/allowcmd ai</code>');
    } else {
      for (const e of restrictedEntries) {
        const list = Object.values(e.allowedUsers)
          .map((u) => (u.username ? `@${escapeHtml(u.username)}` : `<code>${escapeHtml(u.telegramUserId)}</code>`))
          .join(', ');
        lines.push(`• <code>/${escapeHtml(e.command)}</code> → ${list}`);
      }
    }
    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId,
      parseMode: 'HTML',
      text: lines.join('\n'),
    });
    return {
      handled: true,
      failed: !sent.ok,
      reason: 'cmdaccess_list',
      command: cmd,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  // /allowcmd <command> ... or /disallowcmd <command> ...
  const targetCmdRaw = (params.args[0] || '').toLowerCase().replace(/^\//, '').replace(/@.+$/, '').trim();
  if (!targetCmdRaw || !/^[a-z0-9_]{1,32}$/.test(targetCmdRaw)) {
    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId,
      parseMode: 'HTML',
      text: [
        `⚠️ <b>Usage:</b>`,
        `• <code>/allowcmd play</code> (reply to member) or <code>/allowcmd play @username</code>`,
        `• <code>/disallowcmd play @username</code> or <code>/disallowcmd play clear</code>`,
        `• <code>/cmdaccess</code>`,
      ].join('\n'),
    });
    return {
      handled: true,
      failed: !sent.ok,
      reason: `${cmd}_usage`,
      command: cmd,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  if (STRICT_PRIVILEGED_COMMANDS.has(targetCmdRaw)) {
    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId,
      parseMode: 'HTML',
      text: `🔒 <code>/${escapeHtml(targetCmdRaw)}</code> is a protected Admin/Owner command and cannot be managed via member allowlists.`,
    });
    return {
      handled: true,
      failed: !sent.ok,
      reason: `${cmd}_privileged_command`,
      command: cmd,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  if (cmd === 'disallowcmd' && (params.args[1] || '').toLowerCase() === 'clear') {
    await mutateMemberAccessConfig((cfg) => {
      if (cfg.groupCommandAllowlists[chatId]) {
        delete cfg.groupCommandAllowlists[chatId][targetCmdRaw];
        if (Object.keys(cfg.groupCommandAllowlists[chatId]).length === 0) {
          delete cfg.groupCommandAllowlists[chatId];
        }
      }
    });
    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId,
      parseMode: 'HTML',
      text: `🔓 <b>Restriction Cleared:</b> <code>/${escapeHtml(targetCmdRaw)}</code> is now open to all group members again.`,
    });
    return {
      handled: true,
      failed: !sent.ok,
      reason: 'disallowcmd_cleared',
      command: cmd,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  const group = await params.ensureGroupRegistered(chatId);
  const target = await resolveTargetTelegramMember({
    groupId: group?.id ?? null,
    chatId,
    message: params.message,
    args: params.args.slice(1),
  });

  if (!target.userId) {
    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId,
      parseMode: 'HTML',
      text: `⚠️ Reply to a member with <code>/${escapeHtml(cmd)} ${escapeHtml(targetCmdRaw)}</code> or pass <code>@username</code> / numeric <code>user_id</code>.`,
    });
    return {
      handled: true,
      failed: !sent.ok,
      reason: `${cmd}_missing_target`,
      command: cmd,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  if (target.isBot) {
    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId,
      parseMode: 'HTML',
      text: '⚠️ Bots cannot be added to command member allowlists.',
    });
    return {
      handled: true,
      failed: !sent.ok,
      reason: `${cmd}_bot_target`,
      command: cmd,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  const targetFullName = [target.firstName, target.lastName].filter(Boolean).join(' ').trim() || 'Member';
  const targetHandle = target.username ? ` (@${escapeHtml(target.username)})` : '';

  if (cmd === 'allowcmd') {
    const totalAllowed = await mutateMemberAccessConfig((cfg) => {
      if (!cfg.groupCommandAllowlists[chatId]) cfg.groupCommandAllowlists[chatId] = {};
      if (!cfg.groupCommandAllowlists[chatId][targetCmdRaw]) {
        cfg.groupCommandAllowlists[chatId][targetCmdRaw] = {
          command: targetCmdRaw,
          allowedUsers: {},
          updatedAt: new Date().toISOString(),
        };
      }
      cfg.groupCommandAllowlists[chatId][targetCmdRaw].allowedUsers[target.userId!] = {
        telegramUserId: target.userId!,
        firstName: targetFullName,
        username: target.username,
        addedByTelegramId: actorTelegramId,
        addedByName: actorName,
        addedAt: new Date().toISOString(),
      };
      cfg.groupCommandAllowlists[chatId][targetCmdRaw].updatedAt = new Date().toISOString();
      return Object.keys(cfg.groupCommandAllowlists[chatId][targetCmdRaw].allowedUsers).length;
    });

    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId,
      parseMode: 'HTML',
      text: [
        `✅ <b>SELECTED-MEMBER ACCESS UPDATED</b>`,
        `• <b>Command:</b> <code>/${escapeHtml(targetCmdRaw)}</code>`,
        `• <b>Added Member:</b> ${escapeHtml(targetFullName)}${targetHandle} (<code>${escapeHtml(target.userId)}</code>)`,
        `• <b>Total Selected Members:</b> <b>${totalAllowed}</b> (+ Group Admins)`,
        `• <i>Other regular members in this group cannot use /${escapeHtml(targetCmdRaw)} until added or cleared.</i>`,
      ].join('\n'),
    });
    return {
      handled: true,
      failed: !sent.ok,
      reason: 'allowcmd_added',
      command: cmd,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  // /disallowcmd <command> <target>
  const outcome = await mutateMemberAccessConfig((cfg) => {
    const entry = cfg.groupCommandAllowlists[chatId]?.[targetCmdRaw];
    if (!entry || !entry.allowedUsers[target.userId!]) {
      return { removed: false, remaining: entry ? Object.keys(entry.allowedUsers).length : 0 };
    }
    delete entry.allowedUsers[target.userId!];
    const remaining = Object.keys(entry.allowedUsers).length;
    if (remaining === 0) {
      delete cfg.groupCommandAllowlists[chatId][targetCmdRaw];
      if (Object.keys(cfg.groupCommandAllowlists[chatId]).length === 0) {
        delete cfg.groupCommandAllowlists[chatId];
      }
    } else {
      entry.updatedAt = new Date().toISOString();
    }
    return { removed: true, remaining };
  });

  const sent = await sendTelegramMessage({
    chatId,
    replyToMessageId,
    parseMode: 'HTML',
    text: !outcome.removed
      ? `ℹ️ <b>${escapeHtml(targetFullName)}</b> was not on the selected list for <code>/${escapeHtml(targetCmdRaw)}</code>.`
      : outcome.remaining === 0
      ? `🔓 Removed <b>${escapeHtml(targetFullName)}</b>. List is now empty, so <code>/${escapeHtml(targetCmdRaw)}</code> is open to all group members again.`
      : `🛑 Removed <b>${escapeHtml(targetFullName)}</b> from <code>/${escapeHtml(targetCmdRaw)}</code>. Remaining selected members: <b>${outcome.remaining}</b>.`,
  });
  return {
    handled: true,
    failed: !sent.ok,
    reason: outcome.removed ? 'disallowcmd_removed' : 'disallowcmd_not_found',
    command: cmd,
    replyMessageId: sent.ok ? sent.messageId : undefined,
  };
}
