import { and, desc, eq, ilike, inArray, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.ts';
import {
  federationAdmins,
  federationBans,
  federationMembers,
  federations,
  groupFiles,
  groupFilters,
  groupFloodConfigs,
  groupFreePermissions,
  groupLinks,
  groupLocks,
  groupLogConfig,
  groupMembers,
  groupMessagePolicies,
  groups,
  groupSettings,
  telegramUsers,
  tgGroupSecurityConfig,
} from '../db/schema.ts';
import { writeAuditLog } from '../db/users.ts';
import { getActiveBotContext } from './bot-context.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import { isAuthorizedTelegramAdmin } from './broadcast.ts';
import type { BroadcastCommandMessage } from './broadcast-commands.ts';
import { invalidateGroupFiltersCache } from './group-management.ts';
import { isBotOwner } from './group-removal-system.ts';
import {
  getOrCreateGroupMessagePolicy,
  logModerationAction,
  updateGroupMessagePolicy,
} from './message-retention.ts';
import { getGroupWelcomePhotoConfig } from './photo-studio-pro.ts';
import { getOrCreateGroupSettings, updateGroupSettings } from './platform.ts';
import { invalidateVerifiedGroupCache } from './ranking.ts';
import {
  banTelegramChatMember,
  downloadTelegramFileBuffer,
  exportTelegramChatInviteLink,
  getTelegramChatAdministrators,
  getTelegramChatInfo,
  getVerifiedBotInfo,
  isTelegramChatAdministrator,
  sendTelegramChatAction,
  sendTelegramDocumentBuffer,
  sendTelegramMediaMessage,
  sendTelegramMessage,
  setTelegramChatDescription,
  unbanTelegramChatMember,
  verifyAndFetchTelegramGroup,
} from './telegram.ts';

/**
 * Non-overlapping Advanced Group Management, Federation, Config & Legal Media Search commands.
 * Existing commands (/warn, /mute, /ban, /lock, /filter, /rules, /welcome, /del, /purge,
 * /groupinfo, /movie, etc.) remain handled by their dedicated modules cleanly.
 */
export const ADVANCED_GROUP_MGMT_COMMANDS = new Set<string>([
  'staff',
  'floodlimit',
  'spamlimit',
  'locktypes',
  'stopall',
  'autofilter',
  'welcomeformat',
  'previewwelcome',
  'bots',
  'invitelink',
  'admincache',
  'newfed',
  'delfed',
  'fedinfo',
  'fedlist',
  'joinfed',
  'leavefed',
  'fban',
  'unfban',
  'fedadmins',
  'setlang',
  'setlog',
  'logchannel',
  'setdescription',
  'configexport',
  'configimport',
  'series',
  'files',
  'searchfile',
  'fileinfo',
]);

const GROUP_ADMIN_REQUIRED_COMMANDS = new Set<string>([
  'floodlimit',
  'spamlimit',
  'stopall',
  'autofilter',
  'invitelink',
  'admincache',
  'joinfed',
  'leavefed',
  'setlang',
  'setlog',
  'logchannel',
  'setdescription',
  'configexport',
  'configimport',
]);

function formatKawaiiBox(title: string, lines: string[], footer = 'Krish Admin Protection'): string {
  const formattedLines = lines.map((line) => (line === '' ? '│' : `│ ${line}`));
  return [
    `╭━━━〔 ✧ <b>${escapeHtml(title.toUpperCase())}</b> ✧ 〕━━━╮`,
    `│`,
    ...formattedLines,
    `│`,
    `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━╯`,
    `୨୧ ♡ ✧ ꒰ ${escapeHtml(footer)} ꒱ ʚɞ`,
  ].join('\n');
}

async function replyBox(
  msg: BroadcastCommandMessage,
  title: string,
  lines: string[],
  footer?: string
): Promise<boolean> {
  await sendTelegramMessage({
    chatId: msg.chat.id,
    replyToMessageId: msg.chat.type === 'group' || msg.chat.type === 'supergroup' ? msg.message_id : undefined,
    parseMode: 'HTML',
    text: formatKawaiiBox(title, lines, footer),
  });
  return true;
}

async function verifyCallerGroupAdmin(
  chatId: string | number,
  userId: number,
  username?: string,
  senderChatId?: number
): Promise<{ allowed: boolean; isOwnerOrPlatformAdmin: boolean; tgStatus: string }> {
  if (await isBotOwner(userId, username)) {
    return { allowed: true, isOwnerOrPlatformAdmin: true, tgStatus: 'bot_owner' };
  }
  const plat = await isAuthorizedTelegramAdmin(userId, username);
  if (plat.authorized) {
    return { allowed: true, isOwnerOrPlatformAdmin: true, tgStatus: 'platform_admin' };
  }
  if (
    userId === 1087968824 &&
    senderChatId !== undefined &&
    String(senderChatId) === String(chatId)
  ) {
    return { allowed: true, isOwnerOrPlatformAdmin: false, tgStatus: 'anonymous_admin' };
  }
  const res = await isTelegramChatAdministrator(chatId, userId).catch(() => ({
    isAdmin: false,
    status: 'member',
  }));
  return { allowed: res.isAdmin, isOwnerOrPlatformAdmin: false, tgStatus: res.status };
}

async function ensureGroupRow(chatIdStr: string, title?: string, username?: string): Promise<typeof groups.$inferSelect> {
  const [existing] = await db
    .select()
    .from(groups)
    .where(eq(groups.telegramChatId, chatIdStr))
    .limit(1);
  if (existing) return existing;

  const verified = await verifyAndFetchTelegramGroup(chatIdStr).catch(() => null);
  const vg = verified && verified.ok ? verified.group : null;
  const resolvedTitle = (vg ? vg.title : title) || `Group ${chatIdStr}`;
  const [inserted] = await db
    .insert(groups)
    .values({
      telegramChatId: chatIdStr,
      title: resolvedTitle.slice(0, 200),
      username: vg ? vg.username ?? null : username ?? null,
      memberCount: vg ? vg.memberCount : 0,
      botStatus: vg ? vg.botStatus : 'member',
      canDeleteMessages: vg ? vg.canDeleteMessages : false,
      canRestrictMembers: vg ? vg.canRestrictMembers : false,
      canPinMessages: vg ? vg.canPinMessages : false,
      isActive: true,
    })
    .onConflictDoUpdate({
      target: groups.telegramChatId,
      set: {
        title: resolvedTitle.slice(0, 200),
        updatedAt: new Date(),
      },
    })
    .returning();
  return inserted;
}

async function resolveTargetUserForFedOrAdmin(params: {
  chatIdStr: string;
  groupId?: number;
  message: BroadcastCommandMessage;
  args: string[];
}): Promise<{ userId: string; label: string; remainingArgs: string[] } | null> {
  const replied = params.message.reply_to_message?.from;
  if (replied?.id) {
    const label = `${replied.first_name || 'Member'}${replied.username ? ` (@${replied.username})` : ''}`;
    return { userId: String(replied.id), label, remainingArgs: [...params.args] };
  }
  const first = (params.args[0] || '').trim();
  if (/^\d{4,20}$/.test(first)) {
    const [tu] = await db
      .select()
      .from(telegramUsers)
      .where(eq(telegramUsers.telegramUserId, first))
      .limit(1);
    const label = tu
      ? `${tu.firstName || 'User'}${tu.username ? ` (@${tu.username})` : ''}`
      : `User ${first}`;
    return { userId: first, label, remainingArgs: params.args.slice(1) };
  }
  if (first.startsWith('@') && first.length > 2) {
    const clean = first.slice(1).toLowerCase();
    if (params.groupId) {
      const members = await db
        .select()
        .from(groupMembers)
        .where(eq(groupMembers.groupId, params.groupId))
        .limit(300);
      const gm = members.find((m) => m.username && m.username.toLowerCase() === clean);
      if (gm) {
        return {
          userId: gm.telegramUserId,
          label: `${gm.firstName}${gm.username ? ` (@${gm.username})` : ''}`,
          remainingArgs: params.args.slice(1),
        };
      }
    }
    const [tu] = await db
      .select()
      .from(telegramUsers)
      .where(ilike(telegramUsers.username, clean))
      .limit(1);
    if (tu) {
      return {
        userId: tu.telegramUserId,
        label: `${tu.firstName || clean} (@${clean})`,
        remainingArgs: params.args.slice(1),
      };
    }
  }
  return null;
}

function cleanFedArg(raw?: string): string {
  return (raw || '').trim().replace(/^[<#\s]+|[>\s]+$/g, '');
}

async function resolveFederationContext(params: {
  chatIdStr: string;
  userIdStr: string;
  explicitFedArg?: string;
}): Promise<typeof federations.$inferSelect | null> {
  const cleanedArg = cleanFedArg(params.explicitFedArg);
  if (cleanedArg) {
    if (/^\d+$/.test(cleanedArg)) {
      const [byId] = await db
        .select()
        .from(federations)
        .where(eq(federations.id, Number(cleanedArg)))
        .limit(1);
      if (byId) return byId;
    }
    const [byName] = await db
      .select()
      .from(federations)
      .where(ilike(federations.name, cleanedArg))
      .orderBy(desc(federations.id))
      .limit(1);
    if (byName) return byName;
  }
  const [linked] = await db
    .select()
    .from(federationMembers)
    .where(eq(federationMembers.telegramChatId, params.chatIdStr))
    .limit(1);
  if (linked) {
    const [fed] = await db
      .select()
      .from(federations)
      .where(eq(federations.id, linked.federationId))
      .limit(1);
    if (fed) return fed;
  }
  const owned = await db
    .select()
    .from(federations)
    .where(eq(federations.ownerUserId, params.userIdStr))
    .orderBy(desc(federations.id))
    .limit(1);
  if (owned[0]) return owned[0];

  const adminRows = await db
    .select()
    .from(federationAdmins)
    .where(eq(federationAdmins.telegramUserId, params.userIdStr))
    .limit(1);
  if (adminRows[0]) {
    const [fed] = await db
      .select()
      .from(federations)
      .where(eq(federations.id, adminRows[0].federationId))
      .limit(1);
    if (fed) return fed;
  }
  return null;
}

const configImportSchema = z.object({
  schemaVersion: z.number().int().optional(),
  settings: z
    .object({
      antiSpamEnabled: z.boolean().optional(),
      antiFloodEnabled: z.boolean().optional(),
      antiLinkEnabled: z.boolean().optional(),
      floodMaxMessages: z.number().int().min(2).max(100).optional(),
      floodWindowSeconds: z.number().int().min(3).max(300).optional(),
      deleteFloodMessages: z.boolean().optional(),
      welcomeEnabled: z.boolean().optional(),
      welcomeMessage: z.string().max(1500).optional(),
      goodbyeEnabled: z.boolean().optional(),
      goodbyeMessage: z.string().max(1500).optional(),
      rulesText: z.string().max(3500).optional(),
      locks: z.record(z.string(), z.boolean()).optional(),
    })
    .optional(),
  messagePolicy: z
    .object({
      cleanService: z.boolean().optional(),
      cleanEdited: z.boolean().optional(),
      cleanLinks: z.boolean().optional(),
      protectAdmins: z.boolean().optional(),
      antiSpamEnabled: z.boolean().optional(),
      antiLinkEnabled: z.boolean().optional(),
      antiFloodEnabled: z.boolean().optional(),
      slowModeSeconds: z.number().int().min(0).max(3600).optional(),
      autoCleanEnabled: z.boolean().optional(),
    })
    .optional(),
  floodConfig: z
    .object({
      enabled: z.boolean().optional(),
      maxCommands: z.number().int().min(2).max(100).optional(),
      windowSeconds: z.number().int().min(3).max(300).optional(),
      blockMinutes: z.number().int().min(1).max(1440).optional(),
    })
    .optional(),
  securityConfig: z
    .object({
      language: z.string().min(2).max(16).optional(),
      slowmodeSeconds: z.number().int().min(0).max(3600).optional(),
      antiBot: z.boolean().optional(),
      antiForward: z.boolean().optional(),
    })
    .optional(),
  filters: z
    .array(
      z.object({
        keyword: z.string().min(1).max(64),
        responseText: z.string().min(1).max(2000),
      })
    )
    .max(50)
    .optional(),
});

function extractTelegramAttachmentMeta(
  target: (BroadcastCommandMessage | BroadcastCommandMessage['reply_to_message']) & {
    voice?: { file_id: string; file_unique_id?: string; mime_type?: string; file_size?: number };
    animation?: { file_id: string; file_unique_id?: string; file_name?: string; mime_type?: string; file_size?: number };
    video_note?: { file_id: string; file_unique_id?: string; file_size?: number };
  } | undefined
) {
  if (!target) return null;
  if (target.document) {
    return {
      fileId: target.document.file_id,
      fileType: 'document' as const,
      fileUniqueId: (target.document as { file_unique_id?: string }).file_unique_id ?? null,
      fileName: target.document.file_name || 'Document',
      mimeType: target.document.mime_type || 'application/octet-stream',
      fileSize: (target.document as { file_size?: number }).file_size ?? null,
      caption: target.caption || null,
    };
  }
  if (target.video) {
    return {
      fileId: target.video.file_id,
      fileType: 'video' as const,
      fileUniqueId: (target.video as { file_unique_id?: string }).file_unique_id ?? null,
      fileName: target.video.file_name || 'Video',
      mimeType: target.video.mime_type || 'video/mp4',
      fileSize: (target.video as { file_size?: number }).file_size ?? null,
      caption: target.caption || null,
    };
  }
  if (target.audio) {
    return {
      fileId: target.audio.file_id,
      fileType: 'audio' as const,
      fileUniqueId: (target.audio as { file_unique_id?: string }).file_unique_id ?? null,
      fileName: target.audio.file_name || 'Audio',
      mimeType: target.audio.mime_type || 'audio/mpeg',
      fileSize: (target.audio as { file_size?: number }).file_size ?? null,
      caption: target.caption || null,
    };
  }
  if (target.animation) {
    return {
      fileId: target.animation.file_id,
      fileType: 'video' as const,
      fileUniqueId: target.animation.file_unique_id ?? null,
      fileName: target.animation.file_name || 'Animation.mp4',
      mimeType: target.animation.mime_type || 'video/mp4',
      fileSize: target.animation.file_size ?? null,
      caption: target.caption || null,
    };
  }
  if (target.voice) {
    return {
      fileId: target.voice.file_id,
      fileType: 'audio' as const,
      fileUniqueId: target.voice.file_unique_id ?? null,
      fileName: 'VoiceNote.ogg',
      mimeType: target.voice.mime_type || 'audio/ogg',
      fileSize: target.voice.file_size ?? null,
      caption: target.caption || null,
    };
  }
  if (target.video_note) {
    return {
      fileId: target.video_note.file_id,
      fileType: 'video' as const,
      fileUniqueId: target.video_note.file_unique_id ?? null,
      fileName: 'VideoNote.mp4',
      mimeType: 'video/mp4',
      fileSize: target.video_note.file_size ?? null,
      caption: target.caption || null,
    };
  }
  if (Array.isArray(target.photo) && target.photo.length > 0) {
    const largest = target.photo[target.photo.length - 1] as {
      file_id: string;
      file_unique_id?: string;
      file_size?: number;
    };
    return {
      fileId: largest.file_id,
      fileType: 'document' as const,
      fileUniqueId: largest.file_unique_id ?? null,
      fileName: 'Photo.jpg',
      mimeType: 'image/jpeg',
      fileSize: largest.file_size ?? null,
      caption: target.caption || null,
    };
  }
  return null;
}

export async function handleAdvancedGroupManagementCommand(
  msg: BroadcastCommandMessage,
  cmd: string,
  args: string[]
): Promise<boolean> {
  const command = cmd.toLowerCase();
  if (!ADVANCED_GROUP_MGMT_COMMANDS.has(command)) return false;

  const chatId = msg.chat.id;
  const chatIdStr = String(chatId);
  const userId = msg.from?.id;
  const username = msg.from?.username;
  const senderChatId = msg.sender_chat?.id;
  const userIdStr = userId ? String(userId) : '';
  const actorName = msg.from?.first_name || username || 'Member';
  const isGroup = msg.chat.type === 'group' || msg.chat.type === 'supergroup';
  const rawArgs = args.join(' ').trim();

  if (!userId) return false;

  const groupOnlyCommands = new Set([
    'staff',
    'floodlimit',
    'spamlimit',
    'locktypes',
    'stopall',
    'autofilter',
    'welcomeformat',
    'previewwelcome',
    'bots',
    'invitelink',
    'admincache',
    'joinfed',
    'leavefed',
    'setlang',
    'setlog',
    'logchannel',
    'setdescription',
    'configexport',
    'configimport',
  ]);

  if (groupOnlyCommands.has(command) && !isGroup) {
    return await replyBox(msg, 'Group Command Only', [
      `⚠️ <code>/${escapeHtml(command)}</code> must be used inside a verified Telegram group.`,
    ]);
  }

  let callerPerm: { allowed: boolean; isOwnerOrPlatformAdmin: boolean; tgStatus: string } = {
    allowed: false,
    isOwnerOrPlatformAdmin: false,
    tgStatus: 'member',
  };

  if (GROUP_ADMIN_REQUIRED_COMMANDS.has(command)) {
    callerPerm = await verifyCallerGroupAdmin(chatId, userId, username, senderChatId);
    if (!callerPerm.allowed) {
      return await replyBox(msg, 'Admin Permission Required', [
        `🔒 Only verified <b>Group Administrators</b> or the <b>Bot Owner</b> can run <code>/${escapeHtml(command)}</code>.`,
        `👤 Your Role: <i>${escapeHtml(callerPerm.tgStatus)}</i>`,
      ]);
    }
  }

  const group = isGroup ? await ensureGroupRow(chatIdStr, msg.chat.title, msg.chat.username) : null;

  try {
    switch (command) {
      // ================================================================
      // 1. STAFF & BOTS & ADMIN CACHE & INVITE LINK
      // ================================================================
      case 'staff': {
        if (!group) return false;
        const [adminRes, freeStaff, fedLink] = await Promise.all([
          getTelegramChatAdministrators(chatId).catch(() => ({ ok: false as const, admins: [] })),
          db
            .select()
            .from(groupFreePermissions)
            .where(and(eq(groupFreePermissions.groupId, group.id), eq(groupFreePermissions.isActive, true)))
            .limit(20),
          db
            .select()
            .from(federationMembers)
            .where(eq(federationMembers.telegramChatId, chatIdStr))
            .limit(1),
        ]);

        const admins = adminRes.ok ? adminRes.admins : [];
        const owners = admins.filter((a) => a.status === 'creator');
        const mods = admins.filter((a) => a.status !== 'creator' && !a.user.is_bot);
        const botAdmins = admins.filter((a) => a.user.is_bot);

        const lines: string[] = [
          `🏷️ <b>Group:</b> ${escapeHtml(group.title)}`,
          '',
          `👑 <b>Group Owner (${owners.length}):</b>`,
          ...(owners.length > 0
            ? owners.map(
                (o) =>
                  `• ${escapeHtml(o.user.first_name || 'Owner')}${o.user.username ? ` (@${escapeHtml(o.user.username)})` : ''} [<code>${o.user.id}</code>]`
              )
            : ['• <i>Hidden / Anonymous Creator</i>']),
          '',
          `🛡️ <b>Telegram Admins (${mods.length}):</b>`,
          ...(mods.length > 0
            ? mods.slice(0, 15).map((m) => {
                const perms = [
                  m.can_restrict_members ? 'Restrict' : '',
                  m.can_delete_messages ? 'Del' : '',
                  (m as { can_promote_members?: boolean }).can_promote_members ? 'Promote' : '',
                ]
                  .filter(Boolean)
                  .join('/');
                return `• ${escapeHtml(m.user.first_name || 'Admin')}${m.user.username ? ` (@${escapeHtml(m.user.username)})` : ''} ${perms ? `[${perms}]` : ''}`;
              })
            : ['• <i>None visible</i>']),
        ];

        if (freeStaff.length > 0) {
          lines.push('', `🌟 <b>Trusted ALL-FREE Members (${freeStaff.length}):</b>`);
          for (const fs of freeStaff.slice(0, 8)) {
            lines.push(`• ${escapeHtml(fs.firstName)}${fs.username ? ` (@${escapeHtml(fs.username)})` : ''}`);
          }
        }
        if (botAdmins.length > 0) {
          lines.push('', `🤖 <b>Admin Bots (${botAdmins.length}):</b> ${botAdmins.map((b) => `@${escapeHtml(b.user.username || b.user.first_name || 'bot')}`).join(', ')}`);
        }
        if (fedLink[0]) {
          lines.push('', `🌐 <b>Linked Federation ID:</b> <code>#${fedLink[0].federationId}</code>`);
        }

        return await replyBox(msg, 'Group Staff Directory', lines, `Admin Verification: ${adminRes.ok ? 'Live Telegram' : 'Cached'}`);
      }

      case 'bots': {
        if (!group) return false;
        const [adminRes, memberBots] = await Promise.all([
          getTelegramChatAdministrators(chatId).catch(() => ({ ok: false as const, admins: [] })),
          db
            .select()
            .from(groupMembers)
            .where(and(eq(groupMembers.groupId, group.id), eq(groupMembers.isBot, true)))
            .limit(30),
        ]);
        const botMap = new Map<string, { name: string; username: string | null; isAdmin: boolean }>();
        if (adminRes.ok) {
          for (const a of adminRes.admins) {
            if (a.user.is_bot) {
              botMap.set(String(a.user.id), {
                name: a.user.first_name || 'Bot',
                username: a.user.username || null,
                isAdmin: true,
              });
            }
          }
        }
        for (const mb of memberBots) {
          if (!botMap.has(mb.telegramUserId)) {
            botMap.set(mb.telegramUserId, {
              name: mb.firstName,
              username: mb.username || null,
              isAdmin: mb.isAdmin,
            });
          }
        }
        const entries = Array.from(botMap.entries());
        const lines: string[] = [
          `🤖 <b>Verified Bots in ${escapeHtml(group.title)}:</b> <b>${entries.length}</b>`,
          '',
        ];
        if (entries.length === 0) {
          lines.push('<i>No bots detected in admin roster or observed member history yet.</i>');
        } else {
          for (const [bid, info] of entries.slice(0, 20)) {
            lines.push(
              `• ${info.isAdmin ? '🛡️' : '🤖'} <b>${escapeHtml(info.name)}</b>${info.username ? ` (@${escapeHtml(info.username)})` : ''} [<code>${bid}</code>]`
            );
          }
        }
        return await replyBox(msg, 'Group Bots Roster', lines);
      }

      case 'invitelink': {
        if (!group) return false;
        const exp = await exportTelegramChatInviteLink({ chatId });
        if (exp.ok) {
          await logModerationAction({
            groupId: group.id,
            telegramChatId: chatIdStr,
            action: 'invite_link_exported',
            actorTelegramId: userIdStr,
            actorName,
            reason: 'Exported primary Telegram chat invite link via /invitelink',
          });
          return await replyBox(msg, 'Group Invite Link', [
            `🏷️ <b>Group:</b> ${escapeHtml(group.title)}`,
            `🔗 <b>Invite Link:</b> ${escapeHtml(exp.inviteLink)}`,
            `👑 <b>Requested By:</b> ${escapeHtml(actorName)}`,
          ]);
        }

        if (group.username) {
          return await replyBox(msg, 'Public Group Link', [
            `🏷️ <b>Group:</b> ${escapeHtml(group.title)}`,
            `🔗 <b>Public Link:</b> https://t.me/${escapeHtml(group.username)}`,
            `ℹ️ <i>Note: Private invite link export failed (${escapeHtml(exp.error)}).</i>`,
          ]);
        }

        const [savedLink] = await db
          .select()
          .from(groupLinks)
          .where(and(eq(groupLinks.groupId, group.id), eq(groupLinks.status, 'active')))
          .orderBy(desc(groupLinks.createdAt))
          .limit(1);

        if (savedLink) {
          return await replyBox(msg, 'Saved Active Invite Link', [
            `🏷️ <b>Group:</b> ${escapeHtml(group.title)}`,
            `🔗 <b>Invite Link:</b> ${escapeHtml(savedLink.inviteLink)}`,
            `ℹ️ <i>Bot lacks <code>can_invite_users</code> to mint a new primary link; showing saved link.</i>`,
          ]);
        }

        return await replyBox(msg, 'Invite Link Unavailable', [
          `❌ Could not export invite link from Telegram.`,
          `🔒 <b>Required Bot Permission:</b> <code>Invite Users via Link</code>`,
          `📝 <b>Telegram Error:</b> ${escapeHtml(exp.error)}`,
        ]);
      }

      case 'admincache': {
        if (!group) return false;
        const [verified, adminRes] = await Promise.all([
          verifyAndFetchTelegramGroup(chatIdStr).catch(() => null),
          getTelegramChatAdministrators(chatIdStr).catch(() => ({ ok: false as const, admins: [] })),
        ]);
        const botInfo = await getVerifiedBotInfo(true).catch(() => null);

        const vg = verified && verified.ok ? verified.group : null;
        if (vg) {
          await db
            .update(groups)
            .set({
              title: vg.title,
              username: vg.username ?? group.username,
              memberCount: vg.memberCount,
              botStatus: vg.botStatus,
              canDeleteMessages: vg.canDeleteMessages,
              canRestrictMembers: vg.canRestrictMembers,
              canPinMessages: vg.canPinMessages,
              updatedAt: new Date(),
            })
            .where(eq(groups.id, group.id));
          invalidateVerifiedGroupCache(chatIdStr);
        }

        let syncedAdmins = 0;
        if (adminRes.ok) {
          // Demote stale admin flags for this group before upserting live admins
          await db
            .update(groupMembers)
            .set({ isAdmin: false, status: 'member', updatedAt: new Date() })
            .where(and(eq(groupMembers.groupId, group.id), eq(groupMembers.isAdmin, true)));

          for (const adm of adminRes.admins) {
            await db
              .insert(groupMembers)
              .values({
                groupId: group.id,
                telegramChatId: chatIdStr,
                telegramUserId: String(adm.user.id),
                username: adm.user.username || null,
                firstName: (adm.user.first_name || adm.user.username || 'Admin').slice(0, 120),
                isBot: Boolean(adm.user.is_bot),
                isAdmin: true,
                status: adm.status,
                lastSeenAt: new Date(),
                updatedAt: new Date(),
              })
              .onConflictDoUpdate({
                target: [groupMembers.groupId, groupMembers.telegramUserId],
                set: {
                  username: adm.user.username ?? sql`${groupMembers.username}`,
                  firstName: (adm.user.first_name || adm.user.username || 'Admin').slice(0, 120),
                  isAdmin: true,
                  status: adm.status,
                  updatedAt: new Date(),
                },
              });
            syncedAdmins += 1;
          }
        }

        await logModerationAction({
          groupId: group.id,
          telegramChatId: chatIdStr,
          action: 'admin_cache_refreshed',
          actorTelegramId: userIdStr,
          actorName,
          reason: `Refreshed ${syncedAdmins} live admins & bot permissions`,
        });

        const delOk = vg ? vg.canDeleteMessages : group.canDeleteMessages;
        const banOk = vg ? vg.canRestrictMembers : group.canRestrictMembers;
        const pinOk = vg ? vg.canPinMessages : group.canPinMessages;

        return await replyBox(msg, 'Admin Cache Refreshed', [
          `🏷️ <b>Group:</b> ${escapeHtml(vg ? vg.title : group.title)}`,
          `👑 <b>Live Admins Synced:</b> <b>${syncedAdmins}</b>`,
          `🤖 <b>Bot (${escapeHtml(botInfo?.username ? `@${botInfo.username}` : 'Bot')}):</b> <code>${escapeHtml(vg ? vg.botStatus : group.botStatus)}</code>`,
          `🧹 <b>Delete Messages:</b> ${delOk ? '✅' : '❌'} | 🔨 <b>Ban/Mute:</b> ${banOk ? '✅' : '❌'} | 📌 <b>Pin:</b> ${pinOk ? '✅' : '❌'}`,
        ]);
      }

      // ================================================================
      // 2. ANTI-SPAM / FLOOD / LOCKS / AUTO-FILTER / WELCOME TOOLS
      // ================================================================
      case 'floodlimit': {
        if (!group) return false;
        const [settings, floodCfg] = await Promise.all([
          getOrCreateGroupSettings(group.id),
          db
            .select()
            .from(groupFloodConfigs)
            .where(eq(groupFloodConfigs.telegramChatId, chatIdStr))
            .limit(1)
            .then((r) => r[0] ?? null),
        ]);

        if (args.length === 0) {
          return await replyBox(msg, 'Anti-Flood Limits', [
            `🌊 <b>Anti-Flood Status:</b> ${settings.antiFloodEnabled ? 'ENABLED ✅' : 'DISABLED ❌'}`,
            `📊 <b>Message Burst Limit:</b> <b>${settings.floodMaxMessages}</b> msgs / <b>${settings.floodWindowSeconds}s</b>`,
            `⚡ <b>Command Flood Limit:</b> <b>${floodCfg?.maxCommands ?? 5}</b> cmds / <b>${floodCfg?.windowSeconds ?? 10}s</b> (Block: <b>${floodCfg?.blockMinutes ?? 20}m</b>)`,
            `💡 <b>Usage:</b> <code>/floodlimit &lt;max_count&gt; [window_sec] [block_min]</code>`,
          ]);
        }

        const maxCount = Number.parseInt(args[0], 10);
        const windowSec = args[1] ? Number.parseInt(args[1], 10) : settings.floodWindowSeconds || 10;
        const blockMin = args[2] ? Number.parseInt(args[2], 10) : floodCfg?.blockMinutes ?? 20;

        if (
          !Number.isFinite(maxCount) ||
          maxCount < 2 ||
          maxCount > 100 ||
          !Number.isFinite(windowSec) ||
          windowSec < 3 ||
          windowSec > 300 ||
          !Number.isFinite(blockMin) ||
          blockMin < 1 ||
          blockMin > 1440
        ) {
          return await replyBox(msg, 'Invalid Flood Limit', [
            `⚠️ <b>Valid Ranges:</b>`,
            `• <code>max_count</code>: <b>2 – 100</b>`,
            `• <code>window_sec</code>: <b>3 – 300</b>`,
            `• <code>block_min</code>: <b>1 – 1440</b>`,
          ]);
        }

        await updateGroupSettings(group.id, {
          antiFloodEnabled: true,
          floodMaxMessages: maxCount,
          floodWindowSeconds: windowSec,
        });
        await db
          .insert(groupFloodConfigs)
          .values({
            groupId: group.id,
            telegramChatId: chatIdStr,
            groupTitle: group.title,
            enabled: true,
            maxCommands: maxCount,
            windowSeconds: windowSec,
            blockMinutes: blockMin,
            exemptAdmins: true,
            updatedByTelegramId: userIdStr,
            updatedByName: actorName,
            updatedAt: new Date(),
          })
          .onConflictDoUpdate({
            target: groupFloodConfigs.telegramChatId,
            set: {
              groupId: group.id,
              groupTitle: group.title,
              maxCommands: maxCount,
              windowSeconds: windowSec,
              blockMinutes: blockMin,
              updatedByTelegramId: userIdStr,
              updatedByName: actorName,
              updatedAt: new Date(),
            },
          });

        await logModerationAction({
          groupId: group.id,
          telegramChatId: chatIdStr,
          action: 'floodlimit_updated',
          actorTelegramId: userIdStr,
          actorName,
          reason: `Set flood limit: ${maxCount} / ${windowSec}s (block ${blockMin}m)`,
        });

        return await replyBox(msg, 'Flood Limit Updated', [
          `🌊 <b>Max Burst:</b> <b>${maxCount}</b> messages/commands`,
          `⏱️ <b>Window:</b> <b>${windowSec}s</b>`,
          `⏳ <b>Block Duration:</b> <b>${blockMin}m</b>`,
          `👑 <b>Updated By:</b> ${escapeHtml(actorName)}`,
        ]);
      }

      case 'spamlimit': {
        if (!group) return false;
        const policy = await getOrCreateGroupMessagePolicy(group.id, chatIdStr);
        if (args.length === 0) {
          return await replyBox(msg, 'Anti-Spam Cooldown', [
            `🛡️ <b>Anti-Spam Cooldown:</b> <b>${policy.slowModeSeconds}s</b> per member message`,
            `🛡️ <b>Anti-Spam Policy:</b> ${policy.antiSpamEnabled ? 'ENABLED ✅' : 'DISABLED ❌'}`,
            `💡 <b>Usage:</b> <code>/spamlimit &lt;seconds|off&gt;</code> (0–3600s)`,
          ]);
        }

        const rawSec = args[0].toLowerCase();
        const seconds = rawSec === 'off' || rawSec === '0' ? 0 : Number.parseInt(rawSec, 10);
        if (!Number.isFinite(seconds) || seconds < 0 || seconds > 3600) {
          return await replyBox(msg, 'Invalid Spam Limit', [
            `⚠️ Specify cooldown seconds between <code>0</code> and <code>3600</code> (or <code>off</code>).`,
          ]);
        }

        await updateGroupMessagePolicy({
          groupId: group.id,
          telegramChatId: chatIdStr,
          patch: { slowModeSeconds: seconds, antiSpamEnabled: seconds > 0 || policy.antiSpamEnabled },
          updatedByTelegramId: userIdStr,
        });
        await db
          .insert(tgGroupSecurityConfig)
          .values({
            chatId: chatIdStr,
            groupId: group.id,
            slowmodeSeconds: seconds,
            updatedAt: new Date(),
          })
          .onConflictDoUpdate({
            target: tgGroupSecurityConfig.chatId,
            set: { groupId: group.id, slowmodeSeconds: seconds, updatedAt: new Date() },
          });

        await logModerationAction({
          groupId: group.id,
          telegramChatId: chatIdStr,
          action: 'spamlimit_updated',
          actorTelegramId: userIdStr,
          actorName,
          reason: `Set slowmode/spam cooldown to ${seconds}s`,
        });

        return await replyBox(msg, 'Spam Cooldown Updated', [
          `⏱️ <b>Member Cooldown:</b> ${seconds > 0 ? `<b>${seconds} seconds</b>` : '<b>OFF (0s)</b>'}`,
          `🛡️ <b>Protected Admins:</b> Exempt automatically`,
          `👑 <b>Updated By:</b> ${escapeHtml(actorName)}`,
        ]);
      }

      case 'locktypes': {
        if (!group) return false;
        const [settings, chatLock] = await Promise.all([
          getOrCreateGroupSettings(group.id),
          db.select().from(groupLocks).where(eq(groupLocks.groupId, group.id)).limit(1).then((r) => r[0] ?? null),
        ]);
        const locks = (settings.locks && typeof settings.locks === 'object' ? settings.locks : {}) as Record<
          string,
          boolean
        >;
        const lockDefs: Array<{ key: string; desc: string; active: boolean }> = [
          { key: 'all', desc: 'Mute non-admin chat sending', active: Boolean(chatLock?.isLocked) },
          { key: 'media', desc: 'Photos, videos & documents', active: Boolean(locks.media) },
          { key: 'links', desc: 'URLs, domains & invite links', active: Boolean(locks.links || settings.antiLinkEnabled) },
          { key: 'stickers', desc: 'Telegram stickers & packs', active: Boolean(locks.stickers) },
          { key: 'forwards', desc: 'Forwarded messages', active: Boolean(locks.forwards) },
          { key: 'polls', desc: 'Polls & quizzes', active: Boolean(locks.polls) },
          { key: 'photos', desc: 'Images & photos only', active: Boolean(locks.photos) },
          { key: 'videos', desc: 'Video & video note files', active: Boolean(locks.videos) },
          { key: 'bots', desc: 'Block unauthorized bot additions', active: Boolean(locks.bots) },
        ];
        const lines = lockDefs.map(
          (l) => `${l.active ? '🔒' : '🔓'} <code>${l.key}</code> — <b>${l.active ? 'LOCKED' : 'OPEN'}</b> <i>(${l.desc})</i>`
        );
        lines.push('', `💡 <b>Usage:</b> <code>/lock &lt;type&gt;</code> · <code>/unlock &lt;type&gt;</code>`);
        return await replyBox(msg, `Lock Types — ${group.title}`, lines);
      }

      case 'stopall': {
        if (!group) return false;
        const existing = await db
          .select({ id: groupFilters.id })
          .from(groupFilters)
          .where(eq(groupFilters.groupId, group.id));
        if (existing.length === 0) {
          return await replyBox(msg, 'Auto Filters Empty', [
            `📋 <b>${escapeHtml(group.title)}</b> has no saved auto-filters to delete.`,
          ]);
        }
        await db.delete(groupFilters).where(eq(groupFilters.groupId, group.id));
        invalidateGroupFiltersCache(group.id);
        await logModerationAction({
          groupId: group.id,
          telegramChatId: chatIdStr,
          action: 'filters_cleared_all',
          actorTelegramId: userIdStr,
          actorName,
          reason: `Cleared all ${existing.length} group filters via /stopall`,
        });
        return await replyBox(msg, 'All Filters Removed', [
          `🗑️ Deleted <b>${existing.length}</b> auto-filters in <b>${escapeHtml(group.title)}</b>.`,
          `👑 <b>Cleared By:</b> ${escapeHtml(actorName)}`,
        ]);
      }

      case 'autofilter': {
        if (!group) return false;
        const [settings, filterCountRows] = await Promise.all([
          getOrCreateGroupSettings(group.id),
          db
            .select({ count: sql<number>`count(*)::int` })
            .from(groupFilters)
            .where(eq(groupFilters.groupId, group.id)),
        ]);
        const locks = (settings.locks && typeof settings.locks === 'object' ? settings.locks : {}) as Record<
          string,
          boolean
        >;
        const currentlyEnabled = locks.autoFilterDisabled !== true;
        const sub = (args[0] || '').toLowerCase();

        if (!sub) {
          return await replyBox(msg, 'Auto-Filter Status', [
            `🤖 <b>Auto-Filter Triggering:</b> ${currentlyEnabled ? 'ENABLED ✅' : 'DISABLED ❌'}`,
            `📋 <b>Saved Keywords:</b> <b>${filterCountRows[0]?.count ?? 0}</b>`,
            `💡 <b>Usage:</b> <code>/autofilter on</code> · <code>/autofilter off</code>`,
          ]);
        }
        if (sub !== 'on' && sub !== 'off') {
          return await replyBox(msg, 'Auto-Filter Usage', [
            `⚠️ Usage: <code>/autofilter on</code> or <code>/autofilter off</code>`,
          ]);
        }
        const nextLocks = { ...locks, autoFilterDisabled: sub === 'off' };
        await updateGroupSettings(group.id, { locks: nextLocks });
        await logModerationAction({
          groupId: group.id,
          telegramChatId: chatIdStr,
          action: `autofilter_${sub}`,
          actorTelegramId: userIdStr,
          actorName,
          reason: `Turned group auto-filters ${sub.toUpperCase()}`,
        });
        return await replyBox(msg, `Auto-Filter ${sub === 'on' ? 'Enabled' : 'Disabled'}`, [
          `🤖 <b>Auto-Filter:</b> ${sub === 'on' ? 'ENABLED ✅' : 'DISABLED ❌'} for <b>${escapeHtml(group.title)}</b>`,
          `📋 <b>Saved Keywords:</b> <b>${filterCountRows[0]?.count ?? 0}</b> (preserved)`,
        ]);
      }

      case 'welcomeformat': {
        if (!group) return false;
        const settings = await getOrCreateGroupSettings(group.id);
        return await replyBox(msg, 'Welcome & Goodbye Format Guide', [
          `✨ <b>Supported Real Variables:</b>`,
          `• <code>{user}</code> — Mentions @username or clickable profile link`,
          `• <code>{first_name}</code> — Member's Telegram first name`,
          `• <code>{username}</code> — @username (or first name if none)`,
          `• <code>{id}</code> — Member's Telegram numeric ID`,
          `• <code>{group}</code> — Group title (${escapeHtml(group.title)})`,
          `• <code>{count}</code> — Verified member count (${group.memberCount})`,
          '',
          `🔔 <b>Welcome:</b> ${settings.welcomeEnabled ? 'ON ✅' : 'OFF ❌'}`,
          `📝 <code>${escapeHtml((settings.welcomeMessage || '').slice(0, 180))}</code>`,
          `👋 <b>Goodbye:</b> ${settings.goodbyeEnabled ? 'ON ✅' : 'OFF ❌'}`,
          `📝 <code>${escapeHtml((settings.goodbyeMessage || '').slice(0, 180))}</code>`,
          '',
          `💡 Test with <code>/previewwelcome</code> or edit via <code>/setwelcome &lt;text&gt;</code>`,
        ]);
      }

      case 'previewwelcome': {
        if (!group || !msg.from) return false;
        const [settings, welcomePhoto] = await Promise.all([
          getOrCreateGroupSettings(group.id),
          getGroupWelcomePhotoConfig(chatIdStr),
        ]);
        const fullName =
          [msg.from.first_name, msg.from.last_name].filter(Boolean).join(' ').trim() ||
          msg.from.username ||
          'Member';
        const userTag = msg.from.username
          ? `@${msg.from.username}`
          : `<a href="tg://user?id=${msg.from.id}">${escapeHtml(fullName)}</a>`;
        const template =
          (welcomePhoto?.welcomePhotoFileId && welcomePhoto.welcomePhotoCaption) ||
          settings.welcomeMessage ||
          'Welcome {user} to {group}!';
        const rendered = escapeHtml(template)
          .replace(/\{user\}/gi, userTag)
          .replace(/\{first_name\}/gi, `<b>${escapeHtml(msg.from.first_name || 'Member')}</b>`)
          .replace(/\{username\}/gi, escapeHtml(msg.from.username ? `@${msg.from.username}` : fullName))
          .replace(/\{id\}/gi, `<code>${msg.from.id}</code>`)
          .replace(/\{group\}/gi, `<b>${escapeHtml(group.title)}</b>`)
          .replace(/\{count\}/gi, `<b>${group.memberCount}</b>`);

        if (welcomePhoto?.welcomePhotoFileId) {
          await sendTelegramMediaMessage({
            chatId,
            mediaType: 'photo',
            mediaSource: 'file_id',
            mediaRef: welcomePhoto.welcomePhotoFileId,
            caption: `<b>[WELCOME PREVIEW — ${settings.welcomeEnabled ? 'ON' : 'OFF'}]</b>\n\n${rendered}`,
            parseMode: 'HTML',
            replyToMessageId: msg.message_id,
          });
          return true;
        }
        return await replyBox(
          msg,
          `Welcome Preview (${settings.welcomeEnabled ? 'ENABLED' : 'DISABLED'})`,
          [rendered],
          `Group: ${group.title}`
        );
      }

      // ================================================================
      // 3. FEDERATION SYSTEM (9 REAL DATABASE-BACKED COMMANDS)
      // ================================================================
      case 'newfed': {
        if (!rawArgs || rawArgs.length < 2 || rawArgs.length > 64) {
          return await replyBox(msg, 'Create Federation', [
            `⚠️ <b>Usage:</b> <code>/newfed &lt;federation name&gt;</code> (2–64 chars)`,
          ]);
        }
        if (isGroup) {
          const perm = await verifyCallerGroupAdmin(chatId, userId, username, senderChatId);
          if (!perm.allowed) {
            return await replyBox(msg, 'Permission Denied', [
              `🔒 Only <b>Group Admins</b> or <b>Bot Owners</b> can create a federation in a group.`,
            ]);
          }
        }
        const [fed] = await db
          .insert(federations)
          .values({
            name: rawArgs,
            ownerUserId: userIdStr,
            ownerName: actorName,
            description: 'Federated Group Moderation Network',
          })
          .returning();

        await writeAuditLog({
          action: 'federation_created',
          targetType: 'federation',
          targetId: String(fed.id),
          status: 'success',
          details: { fedId: fed.id, name: fed.name, ownerUserId: userIdStr, ownerName: actorName },
        }).catch(() => {});

        return await replyBox(msg, 'Federation Created', [
          `🌐 <b>Name:</b> ${escapeHtml(fed.name)}`,
          `🆔 <b>Federation ID:</b> <code>${fed.id}</code>`,
          `👑 <b>Owner:</b> ${escapeHtml(actorName)} (<code>${userIdStr}</code>)`,
          '',
          `💡 Link a group using <code>/joinfed ${fed.id}</code> inside the target group.`,
        ]);
      }

      case 'delfed': {
        const fedIdArg = args[0]?.replace(/^#/, '');
        const fed = await resolveFederationContext({ chatIdStr, userIdStr, explicitFedArg: fedIdArg });
        if (!fed) {
          return await replyBox(msg, 'Federation Not Found', [
            `🔍 Provide a valid Federation ID: <code>/delfed &lt;fed_id&gt;</code>`,
          ]);
        }
        const isBotOwn = await isBotOwner(userId, username);
        if (fed.ownerUserId !== userIdStr && !isBotOwn) {
          return await replyBox(msg, 'Owner Only', [
            `🔒 Only the Federation Owner (<code>${escapeHtml(fed.ownerUserId)}</code>) can delete <b>${escapeHtml(fed.name)}</b>.`,
          ]);
        }

        await db.delete(federationMembers).where(eq(federationMembers.federationId, fed.id));
        await db.delete(federationAdmins).where(eq(federationAdmins.federationId, fed.id));
        await db.delete(federationBans).where(eq(federationBans.federationId, fed.id));
        await db.delete(federations).where(eq(federations.id, fed.id));

        await writeAuditLog({
          action: 'federation_deleted',
          targetType: 'federation',
          targetId: String(fed.id),
          status: 'success',
          details: { fedId: fed.id, name: fed.name, deletedBy: userIdStr },
        }).catch(() => {});

        return await replyBox(msg, 'Federation Deleted', [
          `🗑️ Deleted Federation <b>${escapeHtml(fed.name)}</b> (<code>#${fed.id}</code>) and its memberships/bans.`,
        ]);
      }

      case 'fedinfo': {
        const fedIdArg = args[0]?.replace(/^#/, '');
        const fed = await resolveFederationContext({ chatIdStr, userIdStr, explicitFedArg: fedIdArg });
        if (!fed) {
          return await replyBox(msg, 'No Federation Linked', [
            `🔍 This chat is not joined to a federation.`,
            `💡 Run <code>/fedlist</code> or <code>/fedinfo &lt;fed_id&gt;</code>.`,
          ]);
        }
        const [members, admins, bans] = await Promise.all([
          db.select().from(federationMembers).where(eq(federationMembers.federationId, fed.id)),
          db.select().from(federationAdmins).where(eq(federationAdmins.federationId, fed.id)),
          db.select().from(federationBans).where(eq(federationBans.federationId, fed.id)),
        ]);
        const groupList =
          members.length > 0
            ? members
                .slice(0, 8)
                .map((m) => `• ${escapeHtml(m.groupTitle || m.telegramChatId)} (<code>${escapeHtml(m.telegramChatId)}</code>)`)
            : ['• <i>No groups joined yet</i>'];
        return await replyBox(msg, `Federation #${fed.id}`, [
          `🌐 <b>Name:</b> ${escapeHtml(fed.name)}`,
          `👑 <b>Owner:</b> ${escapeHtml(fed.ownerName || 'Owner')} (<code>${escapeHtml(fed.ownerUserId)}</code>)`,
          `🛡️ <b>Fed Admins:</b> <b>${admins.length}</b> | 🚫 <b>Active FedBans:</b> <b>${bans.length}</b>`,
          `🏘️ <b>Connected Groups (${members.length}):</b>`,
          ...groupList,
        ]);
      }

      case 'fedlist': {
        const allFeds = await db.select().from(federations).orderBy(desc(federations.id)).limit(15);
        if (allFeds.length === 0) {
          return await replyBox(msg, 'Federation Directory', [
            `📭 No federations created yet.`,
            `💡 Create one with <code>/newfed &lt;name&gt;</code>`,
          ]);
        }
        const fedIds = allFeds.map((f) => f.id);
        const [memCounts, banCounts] = await Promise.all([
          db
            .select({ federationId: federationMembers.federationId, count: sql<number>`count(*)::int` })
            .from(federationMembers)
            .where(inArray(federationMembers.federationId, fedIds))
            .groupBy(federationMembers.federationId),
          db
            .select({ federationId: federationBans.federationId, count: sql<number>`count(*)::int` })
            .from(federationBans)
            .where(inArray(federationBans.federationId, fedIds))
            .groupBy(federationBans.federationId),
        ]);
        const memMap = new Map(memCounts.map((r) => [r.federationId, r.count]));
        const banMap = new Map(banCounts.map((r) => [r.federationId, r.count]));

        const lines = allFeds.map(
          (f) =>
            `• <code>#${f.id}</code> <b>${escapeHtml(f.name)}</b> — ${memMap.get(f.id) ?? 0} groups · ${banMap.get(f.id) ?? 0} bans`
        );
        return await replyBox(msg, 'Registered Federations', lines);
      }

      case 'joinfed': {
        if (!group) return false;
        const cleanedTarget = cleanFedArg(rawArgs);
        let fed: typeof federations.$inferSelect | undefined;

        if (!cleanedTarget) {
          const myFeds = await db
            .select()
            .from(federations)
            .where(eq(federations.ownerUserId, userIdStr))
            .orderBy(desc(federations.id))
            .limit(10);
          if (myFeds.length === 1) {
            fed = myFeds[0];
          } else if (myFeds.length > 1) {
            return await replyBox(msg, 'Select Federation To Join', [
              `⚠️ You own multiple federations. Pass the ID or name:`,
              ...myFeds.map((f) => `• <code>/joinfed ${f.id}</code> — <b>${escapeHtml(f.name)}</b>`),
            ]);
          } else {
            return await replyBox(msg, 'Join Federation', [
              `⚠️ <b>Usage:</b> <code>/joinfed &lt;fed_id_or_name&gt;</code>`,
              `💡 Create one with <code>/newfed &lt;name&gt;</code> or check <code>/fedlist</code>.`,
            ]);
          }
        } else if (/^\d+$/.test(cleanedTarget)) {
          const fedIdNum = Number.parseInt(cleanedTarget, 10);
          [fed] = await db.select().from(federations).where(eq(federations.id, fedIdNum)).limit(1);
        } else {
          const matches = await db
            .select()
            .from(federations)
            .where(ilike(federations.name, cleanedTarget))
            .orderBy(desc(federations.id))
            .limit(5);
          fed = matches.find((f) => f.ownerUserId === userIdStr) || matches[0];
        }

        if (!fed) {
          return await replyBox(msg, 'Federation Not Found', [
            `❌ Federation <code>${escapeHtml(cleanedTarget)}</code> was not found.`,
            `💡 Run <code>/fedlist</code> to see valid Federation IDs.`,
          ]);
        }
        // Extra safety: require Group Creator, Anonymous Admin, Admin with restrict/promote, or Bot Owner
        if (
          !callerPerm.isOwnerOrPlatformAdmin &&
          callerPerm.tgStatus !== 'creator' &&
          callerPerm.tgStatus !== 'anonymous_admin'
        ) {
          const adminRes = await getTelegramChatAdministrators(chatId).catch(() => ({ ok: false as const, admins: [] }));
          const meAdmin = adminRes.ok ? adminRes.admins.find((a) => a.user.id === userId) : undefined;
          if (!meAdmin || (!meAdmin.can_restrict_members && !(meAdmin as { can_promote_members?: boolean }).can_promote_members)) {
            return await replyBox(msg, 'Higher Admin Rights Needed', [
              `🔒 Only the <b>Group Creator</b> or an Admin with <b>Ban/Promote rights</b> can join a federation.`,
            ]);
          }
        }

        const [existingLink] = await db
          .select()
          .from(federationMembers)
          .where(eq(federationMembers.telegramChatId, chatIdStr))
          .limit(1);
        if (existingLink && existingLink.federationId !== fed.id) {
          return await replyBox(msg, 'Already In A Federation', [
            `⚠️ This group is already linked to Federation <code>#${existingLink.federationId}</code>.`,
            `💡 Run <code>/leavefed</code> first before joining <b>${escapeHtml(fed.name)}</b>.`,
          ]);
        }

        await db
          .insert(federationMembers)
          .values({
            federationId: fed.id,
            groupId: group.id,
            telegramChatId: chatIdStr,
            groupTitle: group.title,
            joinedByUserId: userIdStr,
          })
          .onConflictDoUpdate({
            target: [federationMembers.federationId, federationMembers.telegramChatId],
            set: { groupId: group.id, groupTitle: group.title, joinedByUserId: userIdStr },
          });

        await logModerationAction({
          groupId: group.id,
          telegramChatId: chatIdStr,
          action: 'federation_joined',
          actorTelegramId: userIdStr,
          actorName,
          reason: `Joined Federation #${fed.id} (${fed.name})`,
        });

        return await replyBox(msg, 'Joined Federation', [
          `🏘️ <b>Group:</b> ${escapeHtml(group.title)}`,
          `🌐 <b>Federation:</b> ${escapeHtml(fed.name)} (<code>#${fed.id}</code>)`,
          `👑 <b>Authorized By:</b> ${escapeHtml(actorName)}`,
        ]);
      }

      case 'leavefed': {
        if (!group) return false;
        const [existingLink] = await db
          .select()
          .from(federationMembers)
          .where(eq(federationMembers.telegramChatId, chatIdStr))
          .limit(1);
        if (!existingLink) {
          return await replyBox(msg, 'No Federation Linked', [
            `ℹ️ <b>${escapeHtml(group.title)}</b> is not currently part of any federation.`,
          ]);
        }
        await db.delete(federationMembers).where(eq(federationMembers.telegramChatId, chatIdStr));
        await logModerationAction({
          groupId: group.id,
          telegramChatId: chatIdStr,
          action: 'federation_left',
          actorTelegramId: userIdStr,
          actorName,
          reason: `Left Federation #${existingLink.federationId}`,
        });
        return await replyBox(msg, 'Left Federation', [
          `👋 <b>${escapeHtml(group.title)}</b> disconnected from Federation <code>#${existingLink.federationId}</code>.`,
        ]);
      }

      case 'fedadmins': {
        const sub = (args[0] || '').toLowerCase();
        const isMutate = sub === 'add' || sub === 'remove' || sub === 'del';
        const fedIdArg = !isMutate ? args[0]?.replace(/^#/, '') : undefined;
        const fed = await resolveFederationContext({ chatIdStr, userIdStr, explicitFedArg: fedIdArg });
        if (!fed) {
          return await replyBox(msg, 'Federation Not Found', [
            `🔍 Link a group with <code>/joinfed &lt;id&gt;</code> or pass <code>/fedadmins &lt;fed_id&gt;</code>.`,
          ]);
        }

        if (!isMutate) {
          const admins = await db
            .select()
            .from(federationAdmins)
            .where(eq(federationAdmins.federationId, fed.id));
          const lines = [
            `🌐 <b>Federation:</b> ${escapeHtml(fed.name)} (<code>#${fed.id}</code>)`,
            `👑 <b>Owner:</b> ${escapeHtml(fed.ownerName || 'Owner')} (<code>${escapeHtml(fed.ownerUserId)}</code>)`,
            '',
            `🛡️ <b>Fed Admins (${admins.length}):</b>`,
            ...(admins.length > 0
              ? admins.map(
                  (a) => `• ${escapeHtml(a.displayName || 'FedAdmin')} (<code>${escapeHtml(a.telegramUserId)}</code>)`
                )
              : ['• <i>No extra federation admins assigned</i>']),
            '',
            `💡 Owner usage: <code>/fedadmins add &lt;@user|id|reply&gt;</code> · <code>/fedadmins remove &lt;@user|id&gt;</code>`,
          ];
          return await replyBox(msg, 'Federation Admins', lines);
        }

        const isBotOwn = await isBotOwner(userId, username);
        if (fed.ownerUserId !== userIdStr && !isBotOwn) {
          return await replyBox(msg, 'Fed Owner Required', [
            `🔒 Only the Federation Owner can add or remove Federation Admins.`,
          ]);
        }

        const target = await resolveTargetUserForFedOrAdmin({
          chatIdStr,
          groupId: group?.id,
          message: msg,
          args: args.slice(1),
        });
        if (!target) {
          return await replyBox(msg, 'Target Required', [
            `⚠️ Reply to a user or provide <code>@username</code> / user ID.`,
          ]);
        }
        if (target.userId === fed.ownerUserId) {
          return await replyBox(msg, 'Invalid Target', [`ℹ️ That user is already the Federation Owner.`]);
        }

        if (sub === 'add') {
          await db
            .insert(federationAdmins)
            .values({
              federationId: fed.id,
              telegramUserId: target.userId,
              displayName: target.label,
              addedByUserId: userIdStr,
            })
            .onConflictDoUpdate({
              target: [federationAdmins.federationId, federationAdmins.telegramUserId],
              set: { displayName: target.label, addedByUserId: userIdStr },
            });
          await writeAuditLog({
            action: 'federation_admin_added',
            targetType: 'federation',
            targetId: String(fed.id),
            status: 'success',
            details: { fedId: fed.id, targetUserId: target.userId, actorUserId: userIdStr },
          }).catch(() => {});
          return await replyBox(msg, 'Fed Admin Promoted', [
            `🛡️ <b>${escapeHtml(target.label)}</b> (<code>${target.userId}</code>) added as Admin in <b>${escapeHtml(fed.name)}</b>.`,
          ]);
        }

        await db
          .delete(federationAdmins)
          .where(
            and(
              eq(federationAdmins.federationId, fed.id),
              eq(federationAdmins.telegramUserId, target.userId)
            )
          );
        await writeAuditLog({
          action: 'federation_admin_removed',
          targetType: 'federation',
          targetId: String(fed.id),
          status: 'success',
          details: { fedId: fed.id, targetUserId: target.userId, actorUserId: userIdStr },
        }).catch(() => {});
        return await replyBox(msg, 'Fed Admin Demoted', [
          `🗑️ Removed <b>${escapeHtml(target.label)}</b> from <b>${escapeHtml(fed.name)}</b> admins.`,
        ]);
      }

      case 'fban':
      case 'unfban': {
        const fed = await resolveFederationContext({ chatIdStr, userIdStr });
        if (!fed) {
          return await replyBox(msg, 'No Active Federation', [
            `🔍 Link this group first via <code>/joinfed &lt;fed_id&gt;</code> or create one with <code>/newfed &lt;name&gt;</code>.`,
          ]);
        }

        const isBotOwn = await isBotOwner(userId, username);
        const [isFedAdm] = await db
          .select()
          .from(federationAdmins)
          .where(
            and(eq(federationAdmins.federationId, fed.id), eq(federationAdmins.telegramUserId, userIdStr))
          )
          .limit(1);
        if (fed.ownerUserId !== userIdStr && !isFedAdm && !isBotOwn) {
          return await replyBox(msg, 'Fed Admin Required', [
            `🔒 Only the Federation Owner or verified Fed Admins of <b>${escapeHtml(fed.name)}</b> can execute <code>/${command}</code>.`,
          ]);
        }

        const target = await resolveTargetUserForFedOrAdmin({
          chatIdStr,
          groupId: group?.id,
          message: msg,
          args,
        });
        if (!target) {
          return await replyBox(msg, 'Target User Required', [
            `⚠️ Reply to a user or specify <code>@username</code> / numeric Telegram ID.`,
          ]);
        }

        if (command === 'fban') {
          const botInfo = await getVerifiedBotInfo().catch(() => null);
          if (target.userId === userIdStr) {
            return await replyBox(msg, 'Action Blocked', [`❌ You cannot federation-ban yourself.`]);
          }
          if (target.userId === fed.ownerUserId) {
            return await replyBox(msg, 'Action Blocked', [`❌ Cannot federation-ban the Federation Owner.`]);
          }
          if (botInfo && target.userId === String(botInfo.id)) {
            return await replyBox(msg, 'Action Blocked', [`❌ Cannot federation-ban the bot itself.`]);
          }

          const reason = target.remainingArgs.join(' ').trim() || 'Federation moderation ban';
          await db
            .insert(federationBans)
            .values({
              federationId: fed.id,
              telegramUserId: target.userId,
              targetName: target.label,
              reason,
              bannedBy: userIdStr,
              bannedByName: actorName,
            })
            .onConflictDoUpdate({
              target: [federationBans.federationId, federationBans.telegramUserId],
              set: { targetName: target.label, reason, bannedBy: userIdStr, bannedByName: actorName },
            });

          const fedGroups = await db
            .select()
            .from(federationMembers)
            .where(eq(federationMembers.federationId, fed.id));
          let enforcedCount = 0;
          let skippedCount = 0;

          for (const fg of fedGroups) {
            const [grpRow] = await db
              .select()
              .from(groups)
              .where(eq(groups.telegramChatId, fg.telegramChatId))
              .limit(1);
            if (!grpRow?.canRestrictMembers) {
              skippedCount += 1;
              continue;
            }
            const targetIsAdmin = await isTelegramChatAdministrator(fg.telegramChatId, Number(target.userId))
              .then((r) => r.isAdmin)
              .catch(() => false);
            if (targetIsAdmin) {
              skippedCount += 1;
              continue;
            }
            const bRes = await banTelegramChatMember({
              chatId: fg.telegramChatId,
              userId: Number(target.userId),
            });
            if (bRes.ok) {
              enforcedCount += 1;
              await logModerationAction({
                groupId: grpRow.id,
                telegramChatId: fg.telegramChatId,
                action: 'federation_ban',
                targetTelegramId: target.userId,
                targetName: target.label,
                actorTelegramId: userIdStr,
                actorName,
                reason: `[Fed #${fed.id}] ${reason}`,
              });
            } else {
              skippedCount += 1;
            }
          }

          await writeAuditLog({
            action: 'federation_ban_issued',
            targetType: 'federation',
            targetId: String(fed.id),
            status: 'success',
            details: {
              fedId: fed.id,
              targetUserId: target.userId,
              reason,
              enforcedCount,
              skippedCount,
              actorUserId: userIdStr,
            },
          }).catch(() => {});

          return await replyBox(msg, 'Federation Ban Issued', [
            `🔨 <b>User:</b> ${escapeHtml(target.label)} (<code>${target.userId}</code>)`,
            `🌐 <b>Federation:</b> ${escapeHtml(fed.name)} (<code>#${fed.id}</code>)`,
            `📝 <b>Reason:</b> ${escapeHtml(reason)}`,
            `✅ <b>Enforced In:</b> <b>${enforcedCount}</b> groups (Skipped/No-Rights: ${skippedCount})`,
          ]);
        }

        // /unfban
        const existingBans = await db
          .select()
          .from(federationBans)
          .where(and(eq(federationBans.federationId, fed.id), eq(federationBans.telegramUserId, target.userId)));
        if (existingBans.length === 0) {
          return await replyBox(msg, 'Not Federation Banned', [
            `ℹ️ <code>${target.userId}</code> has no active ban in <b>${escapeHtml(fed.name)}</b>.`,
          ]);
        }

        await db
          .delete(federationBans)
          .where(and(eq(federationBans.federationId, fed.id), eq(federationBans.telegramUserId, target.userId)));

        const fedGroups = await db
          .select()
          .from(federationMembers)
          .where(eq(federationMembers.federationId, fed.id));
        let unbannedCount = 0;
        for (const fg of fedGroups) {
          const [grpRow] = await db
            .select()
            .from(groups)
            .where(eq(groups.telegramChatId, fg.telegramChatId))
            .limit(1);
          if (!grpRow?.canRestrictMembers) continue;
          const ubRes = await unbanTelegramChatMember({
            chatId: fg.telegramChatId,
            userId: Number(target.userId),
          });
          if (ubRes.ok) {
            unbannedCount += 1;
            await logModerationAction({
              groupId: grpRow.id,
              telegramChatId: fg.telegramChatId,
              action: 'federation_unban',
              targetTelegramId: target.userId,
              targetName: target.label,
              actorTelegramId: userIdStr,
              actorName,
              reason: `Removed FedBan from Fed #${fed.id}`,
            });
          }
        }

        await writeAuditLog({
          action: 'federation_ban_removed',
          targetType: 'federation',
          targetId: String(fed.id),
          status: 'success',
          details: { fedId: fed.id, targetUserId: target.userId, unbannedCount, actorUserId: userIdStr },
        }).catch(() => {});

        return await replyBox(msg, 'Federation Ban Lifted', [
          `🔓 <b>User:</b> ${escapeHtml(target.label)} (<code>${target.userId}</code>)`,
          `🌐 <b>Federation:</b> ${escapeHtml(fed.name)} (<code>#${fed.id}</code>)`,
          `✅ <b>Unbanned Across:</b> <b>${unbannedCount}</b> connected groups`,
        ]);
      }

      // ================================================================
      // 4. ADVANCED GROUP CONFIG (/setlang, /setlog, /logchannel, /setdescription, /configexport, /configimport)
      // ================================================================
      case 'setlang': {
        if (!group) return false;
        const lang = (args[0] || '').toLowerCase().replace(/[^a-z-]/g, '').slice(0, 16);
        if (!lang) {
          const [cur] = await db
            .select()
            .from(tgGroupSecurityConfig)
            .where(eq(tgGroupSecurityConfig.chatId, chatIdStr))
            .limit(1);
          return await replyBox(msg, 'Group Language', [
            `🌐 <b>Current Language:</b> <code>${escapeHtml(cur?.language || 'en')}</code>`,
            `💡 <b>Usage:</b> <code>/setlang &lt;en|hi|hinglish|es|id|ar&gt;</code>`,
          ]);
        }
        await db
          .insert(tgGroupSecurityConfig)
          .values({ chatId: chatIdStr, groupId: group.id, language: lang, updatedAt: new Date() })
          .onConflictDoUpdate({
            target: tgGroupSecurityConfig.chatId,
            set: { groupId: group.id, language: lang, updatedAt: new Date() },
          });
        await logModerationAction({
          groupId: group.id,
          telegramChatId: chatIdStr,
          action: 'setlang',
          actorTelegramId: userIdStr,
          actorName,
          reason: `Language set to ${lang}`,
        });
        return await replyBox(msg, 'Language Updated', [
          `🌐 <b>Group:</b> ${escapeHtml(group.title)}`,
          `✨ <b>Preferred Language:</b> <code>${escapeHtml(lang)}</code>`,
        ]);
      }

      case 'setlog':
      case 'logchannel': {
        if (!group) return false;
        const [existing] = await db
          .select()
          .from(groupLogConfig)
          .where(eq(groupLogConfig.telegramChatId, chatIdStr))
          .limit(1);

        if (command === 'logchannel' || args.length === 0) {
          return await replyBox(msg, 'Moderation Log Channel', [
            `🏷️ <b>Group:</b> ${escapeHtml(group.title)}`,
            `🪵 <b>Status:</b> ${existing?.isEnabled ? 'ENABLED ✅' : 'DISABLED ❌'}`,
            `🆔 <b>Target Log Chat:</b> <code>${escapeHtml(existing?.logChatId || 'Not configured')}</code>`,
            '',
            `💡 <b>Admin Usage:</b> <code>/setlog here</code> · <code>/setlog &lt;-100chatId&gt;</code> · <code>/setlog off</code>`,
          ]);
        }

        const sub = args[0].toLowerCase();
        if (sub === 'off' || sub === 'disable' || sub === 'clear') {
          if (existing) {
            await db
              .update(groupLogConfig)
              .set({ isEnabled: false, updatedAt: new Date() })
              .where(eq(groupLogConfig.telegramChatId, chatIdStr));
          }
          await logModerationAction({
            groupId: group.id,
            telegramChatId: chatIdStr,
            action: 'log_channel_disabled',
            actorTelegramId: userIdStr,
            actorName,
            reason: 'Moderation log channel disabled via /setlog off',
          });
          return await replyBox(msg, 'Log Channel Disabled', [
            `🪵 External moderation log forwarding disabled for <b>${escapeHtml(group.title)}</b>.`,
          ]);
        }

        const targetLogChatId = sub === 'here' ? chatIdStr : args[0].trim();
        if (!/^-\d{5,20}$/.test(targetLogChatId) && !targetLogChatId.startsWith('@')) {
          return await replyBox(msg, 'Invalid Log Target', [
            `⚠️ Provide <code>here</code>, <code>off</code>, a group/channel ID (<code>-100...</code>), or public <code>@channel</code>.`,
          ]);
        }

        if (targetLogChatId !== chatIdStr) {
          const check = await getTelegramChatInfo(targetLogChatId).catch(() => null);
          const ctx = getActiveBotContext();
          if (!ctx?.dryRunCapture && (!check || !check.ok)) {
            return await replyBox(msg, 'Target Chat Unreachable', [
              `❌ Bot cannot access <code>${escapeHtml(targetLogChatId)}</code>. Add the bot as Admin there first.`,
            ]);
          }
        }

        await db
          .insert(groupLogConfig)
          .values({
            groupId: group.id,
            telegramChatId: chatIdStr,
            logChatId: targetLogChatId,
            isEnabled: true,
            updatedAt: new Date(),
          })
          .onConflictDoUpdate({
            target: groupLogConfig.telegramChatId,
            set: { groupId: group.id, logChatId: targetLogChatId, isEnabled: true, updatedAt: new Date() },
          });

        await logModerationAction({
          groupId: group.id,
          telegramChatId: chatIdStr,
          action: 'log_channel_updated',
          actorTelegramId: userIdStr,
          actorName,
          reason: `Log channel configured to ${targetLogChatId}`,
        });

        return await replyBox(msg, 'Log Channel Configured', [
          `🏷️ <b>Group:</b> ${escapeHtml(group.title)}`,
          `🪵 <b>Log Destination:</b> <code>${escapeHtml(targetLogChatId)}</code>`,
          `✨ Status: <b>ENABLED ✅</b>`,
        ]);
      }

      case 'setdescription': {
        if (!group) return false;
        if (!rawArgs) {
          const chatInfo = await getTelegramChatInfo(chatId).catch(() => null);
          return await replyBox(msg, 'Group Description', [
            `🏷️ <b>Group:</b> ${escapeHtml(group.title)}`,
            `📝 <b>Current Telegram Bio:</b> ${chatInfo && chatInfo.ok && chatInfo.chat.description ? escapeHtml(chatInfo.chat.description) : '<i>Not set or unavailable</i>'}`,
            `💡 <b>Usage:</b> <code>/setdescription &lt;new description (max 255 chars)&gt;</code>`,
          ]);
        }
        const descRes = await setTelegramChatDescription({ chatId, description: rawArgs });
        if (!descRes.ok) {
          return await replyBox(msg, 'Description Update Failed', [
            `❌ Telegram rejected the description change: <i>${escapeHtml(descRes.error)}</i>`,
            `🔒 Make sure the bot has <b>Change Group Info</b> admin permission.`,
          ]);
        }
        await logModerationAction({
          groupId: group.id,
          telegramChatId: chatIdStr,
          action: 'setdescription',
          actorTelegramId: userIdStr,
          actorName,
          reason: `Updated group description (${rawArgs.slice(0, 80)})`,
        });
        return await replyBox(msg, 'Group Description Updated', [
          `🏷️ <b>Group:</b> ${escapeHtml(group.title)}`,
          `📝 <b>New Bio:</b> ${escapeHtml(rawArgs.slice(0, 255))}`,
          `👑 <b>Updated By:</b> ${escapeHtml(actorName)}`,
        ]);
      }

      case 'configexport': {
        if (!group) return false;
        const [settings, policy, floodCfg, secCfg, filters] = await Promise.all([
          getOrCreateGroupSettings(group.id),
          getOrCreateGroupMessagePolicy(group.id, chatIdStr),
          db.select().from(groupFloodConfigs).where(eq(groupFloodConfigs.telegramChatId, chatIdStr)).limit(1).then((r) => r[0] ?? null),
          db.select().from(tgGroupSecurityConfig).where(eq(tgGroupSecurityConfig.chatId, chatIdStr)).limit(1).then((r) => r[0] ?? null),
          db.select().from(groupFilters).where(eq(groupFilters.groupId, group.id)),
        ]);

        const exportPayload = {
          schemaVersion: 1,
          exportedAt: new Date().toISOString(),
          telegramChatId: chatIdStr,
          groupTitle: group.title,
          settings: {
            antiSpamEnabled: settings.antiSpamEnabled,
            antiFloodEnabled: settings.antiFloodEnabled,
            antiLinkEnabled: settings.antiLinkEnabled,
            floodMaxMessages: settings.floodMaxMessages,
            floodWindowSeconds: settings.floodWindowSeconds,
            deleteFloodMessages: settings.deleteFloodMessages,
            welcomeEnabled: settings.welcomeEnabled,
            welcomeMessage: settings.welcomeMessage,
            goodbyeEnabled: settings.goodbyeEnabled,
            goodbyeMessage: settings.goodbyeMessage,
            rulesText: settings.rulesText,
            locks: settings.locks,
          },
          messagePolicy: {
            cleanService: policy.cleanService,
            cleanEdited: policy.cleanEdited,
            cleanLinks: policy.cleanLinks,
            protectAdmins: policy.protectAdmins,
            antiSpamEnabled: policy.antiSpamEnabled,
            antiLinkEnabled: policy.antiLinkEnabled,
            antiFloodEnabled: policy.antiFloodEnabled,
            slowModeSeconds: policy.slowModeSeconds,
            autoCleanEnabled: policy.autoCleanEnabled,
          },
          floodConfig: floodCfg
            ? {
                enabled: floodCfg.enabled,
                maxCommands: floodCfg.maxCommands,
                windowSeconds: floodCfg.windowSeconds,
                blockMinutes: floodCfg.blockMinutes,
              }
            : undefined,
          securityConfig: secCfg
            ? {
                language: secCfg.language,
                slowmodeSeconds: secCfg.slowmodeSeconds,
                antiBot: secCfg.antiBot,
                antiForward: secCfg.antiForward,
              }
            : undefined,
          filters: filters.map((f) => ({ keyword: f.keyword, responseText: f.responseText })),
        };

        const jsonStr = JSON.stringify(exportPayload, null, 2);
        const filename = `krish-config-${chatIdStr.replace(/[^a-z0-9-]/gi, '')}.json`;
        const docRes = await sendTelegramDocumentBuffer({
          chatId,
          filename,
          mimeType: 'application/json',
          content: jsonStr,
          caption: `⚙️ Group config export for <b>${escapeHtml(group.title)}</b> (${filters.length} filters). Import safely with <code>/configimport --confirm</code>.`,
          parseMode: 'HTML',
          replyToMessageId: msg.message_id,
        });

        await logModerationAction({
          groupId: group.id,
          telegramChatId: chatIdStr,
          action: 'config_exported',
          actorTelegramId: userIdStr,
          actorName,
          reason: `Exported group config (${filters.length} filters)`,
        });

        if (!docRes.ok) {
          return await replyBox(msg, 'Config Export Failed', [
            `❌ Could not send export document: ${escapeHtml(docRes.error)}`,
          ]);
        }
        return true;
      }

      case 'configimport': {
        if (!group) return false;
        const confirmed = args.some((a) => a === '--confirm');
        const cleanedArgs = args.filter((a) => a !== '--confirm').join(' ').trim();
        let rawJson = '';

        const attachedDoc = msg.document || msg.reply_to_message?.document;
        if (attachedDoc?.file_id) {
          const dl = await downloadTelegramFileBuffer(attachedDoc.file_id, 256 * 1024);
          if (!dl.ok) {
            return await replyBox(msg, 'Import Read Failed', [
              `❌ Unable to download attached config file: ${escapeHtml(dl.error)}`,
            ]);
          }
          rawJson = dl.buffer.toString('utf8');
        } else if (cleanedArgs.startsWith('{')) {
          rawJson = cleanedArgs;
        } else if (msg.reply_to_message?.text?.trim().startsWith('{')) {
          rawJson = msg.reply_to_message.text.trim();
        }

        if (!rawJson) {
          return await replyBox(msg, 'Config Import Guide', [
            `📥 Reply to a <code>.json</code> export file (or JSON message) with:`,
            `• Preview changes: <code>/configimport</code>`,
            `• Apply changes: <code>/configimport --confirm</code>`,
            `🔒 Only group protection/filter/welcome config is imported — ranking & economy data are untouched.`,
          ]);
        }

        let parsedJson: unknown;
        try {
          parsedJson = JSON.parse(rawJson);
        } catch {
          return await replyBox(msg, 'Invalid JSON', [
            `❌ The provided config file or text is not valid JSON.`,
          ]);
        }

        const validated = configImportSchema.safeParse(parsedJson);
        if (!validated.success) {
          return await replyBox(msg, 'Config Validation Failed', [
            `❌ Schema check rejected this config:`,
            `• <code>${escapeHtml(validated.error.issues[0]?.message || 'Malformed fields')}</code>`,
          ]);
        }

        const cfg = validated.data;
        const filterCount = cfg.filters?.length ?? 0;

        if (!confirmed) {
          return await replyBox(msg, 'Config Import Preview', [
            `🏷️ <b>Target Group:</b> ${escapeHtml(group.title)} (<code>${chatIdStr}</code>)`,
            `📦 <b>Sections Ready:</b>`,
            `• Group Settings: ${cfg.settings ? 'Yes ✅' : 'No'}`,
            `• Message Policy: ${cfg.messagePolicy ? 'Yes ✅' : 'No'}`,
            `• Flood Config: ${cfg.floodConfig ? 'Yes ✅' : 'No'}`,
            `• Security/Lang: ${cfg.securityConfig ? 'Yes ✅' : 'No'}`,
            `• Auto Filters: <b>${filterCount}</b>`,
            '',
            `⚠️ Run again with <code>/configimport --confirm</code> (replying to the JSON/file) to apply.`,
          ]);
        }

        if (cfg.settings) {
          await updateGroupSettings(group.id, {
            ...(cfg.settings.antiSpamEnabled !== undefined ? { antiSpamEnabled: cfg.settings.antiSpamEnabled } : {}),
            ...(cfg.settings.antiFloodEnabled !== undefined ? { antiFloodEnabled: cfg.settings.antiFloodEnabled } : {}),
            ...(cfg.settings.antiLinkEnabled !== undefined ? { antiLinkEnabled: cfg.settings.antiLinkEnabled } : {}),
            ...(cfg.settings.floodMaxMessages !== undefined ? { floodMaxMessages: cfg.settings.floodMaxMessages } : {}),
            ...(cfg.settings.floodWindowSeconds !== undefined ? { floodWindowSeconds: cfg.settings.floodWindowSeconds } : {}),
            ...(cfg.settings.deleteFloodMessages !== undefined ? { deleteFloodMessages: cfg.settings.deleteFloodMessages } : {}),
            ...(cfg.settings.welcomeEnabled !== undefined ? { welcomeEnabled: cfg.settings.welcomeEnabled } : {}),
            ...(cfg.settings.welcomeMessage !== undefined ? { welcomeMessage: cfg.settings.welcomeMessage } : {}),
            ...(cfg.settings.goodbyeEnabled !== undefined ? { goodbyeEnabled: cfg.settings.goodbyeEnabled } : {}),
            ...(cfg.settings.goodbyeMessage !== undefined ? { goodbyeMessage: cfg.settings.goodbyeMessage } : {}),
            ...(cfg.settings.rulesText !== undefined ? { rulesText: cfg.settings.rulesText } : {}),
            ...(cfg.settings.locks !== undefined ? { locks: cfg.settings.locks } : {}),
          });
        }
        if (cfg.messagePolicy) {
          await updateGroupMessagePolicy({
            groupId: group.id,
            telegramChatId: chatIdStr,
            patch: cfg.messagePolicy,
            updatedByTelegramId: userIdStr,
          });
        }
        if (cfg.floodConfig) {
          await db
            .insert(groupFloodConfigs)
            .values({
              groupId: group.id,
              telegramChatId: chatIdStr,
              groupTitle: group.title,
              enabled: cfg.floodConfig.enabled ?? true,
              maxCommands: cfg.floodConfig.maxCommands ?? 5,
              windowSeconds: cfg.floodConfig.windowSeconds ?? 10,
              blockMinutes: cfg.floodConfig.blockMinutes ?? 20,
              updatedByTelegramId: userIdStr,
              updatedByName: actorName,
              updatedAt: new Date(),
            })
            .onConflictDoUpdate({
              target: groupFloodConfigs.telegramChatId,
              set: {
                ...(cfg.floodConfig.enabled !== undefined ? { enabled: cfg.floodConfig.enabled } : {}),
                ...(cfg.floodConfig.maxCommands !== undefined ? { maxCommands: cfg.floodConfig.maxCommands } : {}),
                ...(cfg.floodConfig.windowSeconds !== undefined ? { windowSeconds: cfg.floodConfig.windowSeconds } : {}),
                ...(cfg.floodConfig.blockMinutes !== undefined ? { blockMinutes: cfg.floodConfig.blockMinutes } : {}),
                updatedByTelegramId: userIdStr,
                updatedByName: actorName,
                updatedAt: new Date(),
              },
            });
        }
        if (cfg.securityConfig) {
          await db
            .insert(tgGroupSecurityConfig)
            .values({
              chatId: chatIdStr,
              groupId: group.id,
              ...(cfg.securityConfig.language ? { language: cfg.securityConfig.language } : {}),
              ...(cfg.securityConfig.slowmodeSeconds !== undefined
                ? { slowmodeSeconds: cfg.securityConfig.slowmodeSeconds }
                : {}),
              ...(cfg.securityConfig.antiBot !== undefined ? { antiBot: cfg.securityConfig.antiBot } : {}),
              ...(cfg.securityConfig.antiForward !== undefined ? { antiForward: cfg.securityConfig.antiForward } : {}),
              updatedAt: new Date(),
            })
            .onConflictDoUpdate({
              target: tgGroupSecurityConfig.chatId,
              set: {
                ...(cfg.securityConfig.language ? { language: cfg.securityConfig.language } : {}),
                ...(cfg.securityConfig.slowmodeSeconds !== undefined
                  ? { slowmodeSeconds: cfg.securityConfig.slowmodeSeconds }
                  : {}),
                ...(cfg.securityConfig.antiBot !== undefined ? { antiBot: cfg.securityConfig.antiBot } : {}),
                ...(cfg.securityConfig.antiForward !== undefined ? { antiForward: cfg.securityConfig.antiForward } : {}),
                updatedAt: new Date(),
              },
            });
        }
        if (cfg.filters && cfg.filters.length > 0) {
          for (const f of cfg.filters) {
            const kw = f.keyword.trim().toLowerCase().slice(0, 64);
            if (!kw) continue;
            await db
              .insert(groupFilters)
              .values({
                groupId: group.id,
                keyword: kw,
                responseText: f.responseText,
                createdByTelegramId: userIdStr,
              })
              .onConflictDoUpdate({
                target: [groupFilters.groupId, groupFilters.keyword],
                set: { responseText: f.responseText, updatedAt: new Date() },
              });
          }
          invalidateGroupFiltersCache(group.id);
        }

        await logModerationAction({
          groupId: group.id,
          telegramChatId: chatIdStr,
          action: 'config_imported',
          actorTelegramId: userIdStr,
          actorName,
          reason: `Confirmed config import (${filterCount} filters)`,
        });
        await writeAuditLog({
          action: 'group_config_imported',
          targetType: 'group',
          targetId: chatIdStr,
          status: 'success',
          details: { groupId: group.id, filterCount, actorUserId: userIdStr },
        }).catch(() => {});

        return await replyBox(msg, 'Config Imported Successfully', [
          `🏷️ <b>Group:</b> ${escapeHtml(group.title)}`,
          `✅ Applied settings, policies, flood rules & <b>${filterCount}</b> filters.`,
          `👑 <b>Imported By:</b> ${escapeHtml(actorName)}`,
        ]);
      }

      // ================================================================
      // 5. LEGAL MOVIE & SERIES METADATA + GROUP-AUTHORIZED FILE SEARCH
      // ================================================================
      case 'series': {
        if (!rawArgs) {
          return await replyBox(msg, 'Legal Series Search', [
            `📺 <b>Usage:</b> <code>/series &lt;series or anime title&gt;</code>`,
            `✧ Fetches verified public series metadata (zero piracy links).`,
          ]);
        }
        await sendTelegramChatAction({ chatId, action: 'typing' }).catch(() => {});

        const [localMatches, tvRes] = await Promise.all([
          db
            .select()
            .from(groupFiles)
            .where(
              and(
                eq(groupFiles.telegramChatId, chatIdStr),
                or(ilike(groupFiles.title, `%${rawArgs}%`), ilike(groupFiles.caption, `%${rawArgs}%`))
              )
            )
            .limit(5),
          fetch(`https://api.tvmaze.com/search/shows?q=${encodeURIComponent(rawArgs)}`, {
            signal: AbortSignal.timeout(8000),
          })
            .then((r) => r.json())
            .catch(() => null) as Promise<
            Array<{
              show?: {
                name?: string;
                language?: string;
                genres?: string[];
                status?: string;
                premiered?: string;
                rating?: { average?: number | null };
                summary?: string | null;
                url?: string;
              };
            }> | null
          >,
        ]);

        const shows = Array.isArray(tvRes) ? tvRes : [];
        const lines: string[] = [];

        if (shows.length > 0 && shows[0]?.show) {
          const s = shows[0].show;
          const cleanSummary = (s.summary || '')
            .replace(/<[^>]+>/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 280);
          lines.push(`📺 <b>Title:</b> ${escapeHtml(s.name || rawArgs)}`);
          lines.push(
            `🗓️ <b>Premiered:</b> ${escapeHtml(s.premiered || 'N/A')} | 📡 <b>Status:</b> ${escapeHtml(s.status || 'Unknown')}`
          );
          lines.push(
            `🌐 <b>Language:</b> ${escapeHtml(s.language || 'N/A')} | ⭐ <b>Rating:</b> ${s.rating?.average ?? 'N/A'}`
          );
          if (s.genres && s.genres.length > 0) {
            lines.push(`🏷️ <b>Genres:</b> ${escapeHtml(s.genres.join(', '))}`);
          }
          if (cleanSummary) lines.push(`📖 <b>Summary:</b> ${escapeHtml(cleanSummary)}`);
          if (s.url) lines.push(`🔗 <a href="${escapeHtml(s.url)}">Official TVMaze Page</a>`);
          if (shows.length > 1) {
            lines.push('', `✧ <b>Other Matches:</b>`);
            for (const item of shows.slice(1, 4)) {
              if (item.show?.name) {
                lines.push(
                  `• ${escapeHtml(item.show.name)} (${escapeHtml(item.show.premiered?.slice(0, 4) || '?')}) — ${escapeHtml(item.show.language || '')}`
                );
              }
            }
          }
        } else {
          // Fallback to public Wikipedia summary for regional/anime/web series
          const wikiSearch = (await fetch(
            `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(`${rawArgs} television series`)}&format=json&srlimit=3`,
            { signal: AbortSignal.timeout(8000), headers: { 'User-Agent': 'KrishGroupRankingPro/1.0' } }
          )
            .then((r) => r.json())
            .catch(() => null)) as { query?: { search?: Array<{ title?: string }> } } | null;
          const topTitle = wikiSearch?.query?.search?.[0]?.title;
          const wikiSummary = topTitle
            ? ((await fetch(
                `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(topTitle)}`,
                { signal: AbortSignal.timeout(8000), headers: { 'User-Agent': 'KrishGroupRankingPro/1.0' } }
              )
                .then((r) => r.json())
                .catch(() => null)) as {
                title?: string;
                description?: string;
                extract?: string;
                content_urls?: { desktop?: { page?: string } };
              } | null)
            : null;
          if (wikiSummary?.extract) {
            lines.push(`📺 <b>Title:</b> ${escapeHtml(wikiSummary.title || rawArgs)}`);
            if (wikiSummary.description) lines.push(`🏷️ <b>Info:</b> ${escapeHtml(wikiSummary.description)}`);
            lines.push(`📖 <b>Summary:</b> ${escapeHtml(wikiSummary.extract.slice(0, 320))}`);
            if (wikiSummary.content_urls?.desktop?.page) {
              lines.push(`🔗 <a href="${escapeHtml(wikiSummary.content_urls.desktop.page)}">Wikipedia Reference</a>`);
            }
          } else {
            lines.push(`🔍 No public series metadata found for <b>${escapeHtml(rawArgs)}</b>.`);
          }
        }

        if (localMatches.length > 0) {
          lines.push('', `📁 <b>Group Authorized Files (${localMatches.length}):</b>`);
          for (const f of localMatches) {
            lines.push(`• <code>#${f.id}</code> ${escapeHtml(f.title)} [${escapeHtml(f.fileType)}] — <code>/fileinfo ${f.id}</code>`);
          }
        }

        return await replyBox(msg, 'Series Metadata', lines, 'Legal Public Search Only');
      }

      case 'files':
      case 'searchfile': {
        const sub = (args[0] || '').toLowerCase();
        // Admin subcommand: /files add [movie|series|document|video|audio] <title> (replying to file OR directly attaching with caption)
        if (command === 'files' && sub === 'add') {
          if (!isGroup) {
            return await replyBox(msg, 'Group Only', [`⚠️ Index files inside a group by replying to an attachment.`]);
          }
          const perm = await verifyCallerGroupAdmin(chatId, userId, username, senderChatId);
          if (!perm.allowed) {
            return await replyBox(msg, 'Admin Required', [
              `🔒 Only <b>Group Admins</b> can index authorized files with <code>/files add</code>.`,
            ]);
          }
          const meta =
            extractTelegramAttachmentMeta(msg.reply_to_message) ||
            extractTelegramAttachmentMeta(msg);
          if (!meta) {
            return await replyBox(msg, 'Attachment Required', [
              `⚠️ Reply to a Telegram document, video, audio, or photo with:`,
              `<code>/files add [movie|series|document|video|audio] &lt;title&gt;</code>`,
            ]);
          }
          const allowedTypes = new Set(['movie', 'series', 'document', 'video', 'audio']);
          const maybeType = (args[1] || '').toLowerCase();
          const hasExplicitType = allowedTypes.has(maybeType);
          const fileType = hasExplicitType ? maybeType : meta.fileType;
          const title = (hasExplicitType ? args.slice(2) : args.slice(1)).join(' ').trim() || meta.fileName;
          const combinedCaption = [meta.fileName, meta.caption].filter(Boolean).join(' · ').slice(0, 500) || null;

          const [saved] = await db
            .insert(groupFiles)
            .values({
              groupId: group?.id ?? null,
              telegramChatId: chatIdStr,
              title: title.slice(0, 200),
              fileId: meta.fileId,
              fileType,
              fileUniqueId: meta.fileUniqueId,
              mimeType: meta.mimeType,
              fileSize: meta.fileSize,
              caption: combinedCaption,
              uploadedBy: userIdStr,
              uploadedByName: actorName,
            })
            .returning();

          await logModerationAction({
            groupId: group?.id ?? null,
            telegramChatId: chatIdStr,
            action: 'group_file_indexed',
            actorTelegramId: userIdStr,
            actorName,
            reason: `Indexed authorized file #${saved.id}: ${saved.title}`,
          });

          return await replyBox(msg, 'Authorized File Indexed', [
            `📁 <b>File ID:</b> <code>#${saved.id}</code>`,
            `🏷️ <b>Title:</b> ${escapeHtml(saved.title)}`,
            `📄 <b>Original Name:</b> ${escapeHtml(meta.fileName)}`,
            `📦 <b>Type:</b> <code>${escapeHtml(saved.fileType)}</code>`,
            `💡 Members can inspect with <code>/fileinfo ${saved.id}</code> or <code>/searchfile ${escapeHtml(saved.title.split(' ')[0] || '')}</code>.`,
          ]);
        }

        if (command === 'files' && (sub === 'remove' || sub === 'del') && args[1]) {
          const perm = await verifyCallerGroupAdmin(chatId, userId, username, senderChatId);
          if (!perm.allowed) {
            return await replyBox(msg, 'Admin Required', [`🔒 Only <b>Group Admins</b> can remove indexed files.`]);
          }
          const targetId = Number.parseInt(args[1].replace(/^#/, ''), 10);
          if (!Number.isFinite(targetId) || targetId <= 0) {
            return await replyBox(msg, 'Invalid ID', [`⚠️ Usage: <code>/files remove &lt;file_id&gt;</code>`]);
          }
          const deletedRows = await db
            .delete(groupFiles)
            .where(and(eq(groupFiles.id, targetId), eq(groupFiles.telegramChatId, chatIdStr)))
            .returning({ id: groupFiles.id, title: groupFiles.title });
          if (deletedRows.length === 0) {
            return await replyBox(msg, 'File Not Found', [
              `🔍 No file <code>#${targetId}</code> found in this group's index.`,
            ]);
          }
          return await replyBox(msg, 'Indexed File Removed', [
            `🗑️ Removed <code>#${deletedRows[0].id}</code> (<b>${escapeHtml(deletedRows[0].title)}</b>) from this chat's index.`,
          ]);
        }

        const query = rawArgs;
        if (!query && command === 'searchfile') {
          return await replyBox(msg, 'File Search Usage', [
            `🔍 <b>Usage:</b> <code>/searchfile &lt;keyword&gt;</code>`,
            `💡 Or list all authorized files in this group with <code>/files</code>.`,
          ]);
        }

        const rows = query
          ? await db
              .select()
              .from(groupFiles)
              .where(
                and(
                  eq(groupFiles.telegramChatId, chatIdStr),
                  or(
                    ilike(groupFiles.title, `%${query}%`),
                    ilike(groupFiles.caption, `%${query}%`),
                    ilike(groupFiles.fileType, `%${query}%`)
                  )
                )
              )
              .orderBy(desc(groupFiles.createdAt))
              .limit(15)
          : await db
              .select()
              .from(groupFiles)
              .where(eq(groupFiles.telegramChatId, chatIdStr))
              .orderBy(desc(groupFiles.createdAt))
              .limit(15);

        if (rows.length === 0) {
          return await replyBox(msg, 'Group File Search', [
            query
              ? `🔍 No authorized group files matched <b>${escapeHtml(query)}</b> in this chat.`
              : `📭 No authorized files indexed in this chat yet.`,
            `🔒 Only admin-indexed files in THIS chat are searchable (private cross-group files are isolated).`,
            `💡 Admins can reply to a legal file with <code>/files add &lt;title&gt;</code>.`,
          ]);
        }

        const lines = [
          query
            ? `📁 <b>Matches for "${escapeHtml(query)}" (${rows.length}):</b>`
            : `📁 <b>Authorized Group Files (${rows.length}):</b>`,
          '',
          ...rows.map((r) => {
            const sizeMb = r.fileSize ? ` · ${(r.fileSize / (1024 * 1024)).toFixed(2)} MB` : '';
            return `• <code>#${r.id}</code> <b>${escapeHtml(r.title)}</b> [<code>${escapeHtml(r.fileType)}</code>${sizeMb}]`;
          }),
          '',
          `💡 Run <code>/fileinfo &lt;id&gt;</code> for full metadata.`,
        ];
        return await replyBox(msg, 'Group Authorized Files', lines);
      }

      case 'fileinfo': {
        const meta = extractTelegramAttachmentMeta(msg.reply_to_message);
        if (meta) {
          const sizeStr = meta.fileSize
            ? meta.fileSize > 1024 * 1024
              ? `${(meta.fileSize / (1024 * 1024)).toFixed(2)} MB`
              : `${(meta.fileSize / 1024).toFixed(1)} KB`
            : 'Unknown';
          return await replyBox(msg, 'Telegram Attachment Info', [
            `📄 <b>Name:</b> ${escapeHtml(meta.fileName)}`,
            `📦 <b>Type:</b> <code>${escapeHtml(meta.fileType)}</code> (${escapeHtml(meta.mimeType)})`,
            `⚖️ <b>Size:</b> <b>${sizeStr}</b>`,
            `🆔 <b>File Unique ID:</b> <code>${escapeHtml(meta.fileUniqueId || 'N/A')}</code>`,
            `🔑 <b>Telegram File ID:</b> <code>${escapeHtml(meta.fileId.slice(0, 42))}...</code>`,
          ]);
        }

        const idArg = Number.parseInt((args[0] || '').replace(/^#/, ''), 10);
        if (!Number.isFinite(idArg) || idArg <= 0) {
          return await replyBox(msg, 'File Info Usage', [
            `📄 <b>Reply to any file/media</b> with <code>/fileinfo</code>`,
            `🔍 Or pass an indexed ID from this chat: <code>/fileinfo &lt;id&gt;</code>`,
          ]);
        }

        const [record] = await db
          .select()
          .from(groupFiles)
          .where(and(eq(groupFiles.id, idArg), eq(groupFiles.telegramChatId, chatIdStr)))
          .limit(1);

        if (!record) {
          return await replyBox(msg, 'File Not Found', [
            `🔍 File <code>#${idArg}</code> does not exist in this chat's authorized index.`,
            `🔒 Files from other groups cannot be accessed.`,
          ]);
        }

        const sizeStr = record.fileSize
          ? record.fileSize > 1024 * 1024
            ? `${(record.fileSize / (1024 * 1024)).toFixed(2)} MB`
            : `${(record.fileSize / 1024).toFixed(1)} KB`
          : 'Unknown';

        return await replyBox(msg, `Indexed File #${record.id}`, [
          `🏷️ <b>Title:</b> ${escapeHtml(record.title)}`,
          `📦 <b>Category:</b> <code>${escapeHtml(record.fileType)}</code> (${escapeHtml(record.mimeType || 'unknown')})`,
          `⚖️ <b>Size:</b> <b>${sizeStr}</b>`,
          `🆔 <b>Unique ID:</b> <code>${escapeHtml(record.fileUniqueId || 'N/A')}</code>`,
          `👤 <b>Indexed By:</b> ${escapeHtml(record.uploadedByName || record.uploadedBy || 'Admin')}`,
          `📅 <b>Indexed At:</b> ${new Date(record.createdAt).toISOString().slice(0, 10)}`,
        ]);
      }

      default:
        return false;
    }
  } catch (err) {
    console.error(`[AdvancedGroupMgmt] Error executing /${command}:`, err);
    await replyBox(msg, 'Command Error', [
      `❌ Failed to execute <code>/${escapeHtml(command)}</code>. Please verify permissions and try again.`,
    ]).catch(() => {});
    return true;
  }
}
