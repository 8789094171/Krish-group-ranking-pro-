import { and, desc, eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  groupBans,
  groupFilters,
  groupMembers,
  groupSettings,
  groupWarnings,
  groups,
  tagOptOuts,
  telegramUsers,
} from '../db/schema.ts';
import { writeAuditLog } from '../db/users.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import { formatBotCard } from './bot-reply-formatter.ts';
import { getAllAuthorizedTelegramAdminIds, isAuthorizedTelegramAdmin } from './broadcast.ts';
import type { BroadcastCommandMessage } from './broadcast-commands.ts';
import { isMemberAllFree } from './free-permissions.ts';
import { isUserApprovedInGroup } from './group-approval-system.ts';
import {
  evaluateMessageLinkPolicy,
  executeConfiguredProtectionAction,
  getGroupProtectionConfig,
  verifyAndSyncBotGroupPermissions,
} from './advanced-protection-system.ts';
import { logModerationAction, markRetainedMessagesDeletedBatch } from './message-retention.ts';
import { getOrCreateGroupSettings } from './platform.ts';
import {
  banTelegramChatMember,
  deleteTelegramMessage,
  deleteTelegramMessagesBatch,
  getTelegramChatAdministrators,
  getTelegramChatMember,
  isTelegramChatAdministrator,
  pinTelegramChatMessage,
  promoteTelegramChatMember,
  sendTelegramMessage,
  unbanTelegramChatMember,
  unpinAllTelegramChatMessages,
  unpinTelegramChatMessage,
} from './telegram.ts';

export const GROUP_MGMT_UPGRADE_COMMAND_NAMES = new Set([
  'admins',
  'promote',
  'demote',
  'adminhelp',
  'resetwarn',
  'purge',
  'pin',
  'unpin',
  'antilink',
  'filter',
  'filters',
  'info',
]);

// Anti-spam cooldown for auto-reply filters: Map<`${groupId}:${keyword}`, lastTriggeredMs>
const filterCooldownMap = new Map<string, number>();

const LINK_DETECTION_REGEX =
  /(?:https?:\/\/|www\.|t\.me\/|telegram\.me\/|telegram\.dog\/|(?:^|\s)[a-z0-9-]+\.(?:com|net|org|io|co|in|me|gg|xyz|app|dev|tv|info|biz)(?:\/|\b))/i;

export function containsBlockedLink(text: string): boolean {
  if (!text) return false;
  return LINK_DETECTION_REGEX.test(text);
}

export function normalizeFilterKeyword(raw: string): string {
  return raw.trim().toLowerCase().replace(/^["']|["']$/g, '').slice(0, 64);
}

export function matchesFilterKeyword(messageText: string, keyword: string): boolean {
  const normText = messageText.trim().toLowerCase();
  const normKey = normalizeFilterKeyword(keyword);
  if (!normText || !normKey) return false;
  if (normText === normKey) return true;
  // Escape regex metacharacters safely
  const escaped = normKey.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`(^|\\s|[^\\p{L}\\p{N}_])${escaped}($|\\s|[^\\p{L}\\p{N}_])`, 'iu');
  return pattern.test(normText);
}

const groupFiltersCache = new Map<
  number,
  { filters: Array<typeof groupFilters.$inferSelect>; expiresAt: number }
>();
const GROUP_FILTERS_CACHE_TTL_MS = 15_000;

async function getCachedGroupFilters(groupId: number): Promise<Array<typeof groupFilters.$inferSelect>> {
  const now = Date.now();
  const cached = groupFiltersCache.get(groupId);
  if (cached && cached.expiresAt > now) {
    return cached.filters;
  }
  const filters = await db
    .select()
    .from(groupFilters)
    .where(eq(groupFilters.groupId, groupId))
    .limit(50);
  groupFiltersCache.set(groupId, { filters, expiresAt: now + GROUP_FILTERS_CACHE_TTL_MS });
  if (groupFiltersCache.size > 500) {
    const oldest = groupFiltersCache.keys().next().value;
    if (oldest !== undefined) groupFiltersCache.delete(oldest);
  }
  return filters;
}

export function invalidateGroupFiltersCache(groupId: number): void {
  groupFiltersCache.delete(groupId);
}

export async function enforceGroupIncomingProtections(params: {
  group: typeof groups.$inferSelect;
  chatId: string;
  messageId: number;
  fromUserId: number;
  fromUsername?: string;
  fromFirstName?: string;
  senderChatId?: number | string;
  text: string;
  hasMedia?: boolean;
  hasPhoto?: boolean;
  hasVideo?: boolean;
  hasDocument?: boolean;
  hasSticker?: boolean;
  isForwarded?: boolean;
  hasPoll?: boolean;
  preloadedSettings?: Awaited<ReturnType<typeof getOrCreateGroupSettings>>;
}): Promise<{ blocked: boolean; reason?: string }> {
  try {
    const [settings, protectionCfg] = await Promise.all([
      params.preloadedSettings ?? getOrCreateGroupSettings(params.group.id),
      getGroupProtectionConfig(params.chatId),
    ]);
    const locks = (settings.locks && typeof settings.locks === 'object' ? settings.locks : {}) as Record<
      string,
      boolean
    >;

    if (protectionCfg.protectionEnabled) {
      const linkEval = evaluateMessageLinkPolicy({
        text: params.text,
        antiLinkEnabled: Boolean(settings.antiLinkEnabled || locks.links),
        allowedDomains: protectionCfg.allowedDomains,
        blockedDomains: protectionCfg.blockedDomains,
      });

      let candidateViolation: string | null = null;
      let isMediaViolation = false;
      if (linkEval.blocked && linkEval.reason) {
        candidateViolation = linkEval.reason;
      } else if ((locks.stickers || protectionCfg.antiSticker) && params.hasSticker) {
        candidateViolation = 'lock_stickers';
        isMediaViolation = true;
      } else if (locks.forwards && params.isForwarded) {
        candidateViolation = 'lock_forwards';
      } else if ((locks.photos || protectionCfg.antiPhoto) && params.hasPhoto) {
        candidateViolation = 'lock_photos';
        isMediaViolation = true;
      } else if ((locks.videos || protectionCfg.antiVideo) && params.hasVideo) {
        candidateViolation = 'lock_videos';
        isMediaViolation = true;
      } else if ((locks.documents || protectionCfg.antiDocument) && params.hasDocument) {
        candidateViolation = 'lock_documents';
        isMediaViolation = true;
      } else if ((locks.media || protectionCfg.antiMedia) && params.hasMedia) {
        candidateViolation = 'lock_media';
        isMediaViolation = true;
      } else if (locks.polls && params.hasPoll) {
        candidateViolation = 'lock_polls';
      }

      if (candidateViolation) {
        const isAnonAdmin =
          params.fromUserId === 1087968824 &&
          params.senderChatId !== undefined &&
          String(params.senderChatId) === String(params.chatId);
        const [memberAllFree, memberApproved] = await Promise.all([
          isMemberAllFree(params.group.id, params.fromUserId),
          isUserApprovedInGroup(params.chatId, params.fromUserId),
        ]);
        if (!isAnonAdmin && !memberAllFree && !memberApproved) {
          const adminCheck = await isTelegramChatAdministrator(params.chatId, params.fromUserId);
          if (!adminCheck.isAdmin) {
            if (isMediaViolation) {
              await executeConfiguredProtectionAction({
                group: params.group,
                chatId: params.chatId,
                messageId: params.messageId,
                userId: params.fromUserId,
                firstName: params.fromFirstName,
                username: params.fromUsername,
                action: protectionCfg.mediaAction,
                logAction: candidateViolation,
                reason: `Media rule (${candidateViolation}) enforced`,
                muteMinutes: protectionCfg.automodMuteMinutes,
                warnLimit: protectionCfg.automodWarnLimit,
              });
            } else if (params.group.canDeleteMessages && params.messageId) {
              await deleteTelegramMessage({ chatId: params.chatId, messageId: params.messageId });
            }
            return { blocked: true, reason: candidateViolation };
          }
        }
      }
    }

    // 3. Custom Keyword Auto-Reply Filters (/filter, toggleable via /autofilter on|off)
    if (params.text.trim().length > 0 && locks.autoFilterDisabled !== true) {
      const filters = await getCachedGroupFilters(params.group.id);

      for (const f of filters) {
        if (matchesFilterKeyword(params.text, f.keyword)) {
          const cdKey = `${params.group.id}:${f.keyword}`;
          const lastFired = filterCooldownMap.get(cdKey) ?? 0;
          if (Date.now() - lastFired >= 8_000) {
            filterCooldownMap.set(cdKey, Date.now());
            await sendTelegramMessage({
              chatId: params.chatId,
              replyToMessageId: params.messageId,
              parseMode: 'HTML',
              text: escapeHtml(f.responseText),
            });
          }
          break;
        }
      }
    }
  } catch (err) {
    console.warn(
      '[GroupMgmt] Incoming protection check warning:',
      err instanceof Error ? err.message : err
    );
  }

  return { blocked: false };
}

async function resolveTargetUser(params: {
  groupId: number;
  message: BroadcastCommandMessage;
  args: string[];
}): Promise<{
  userId: number | null;
  label: string;
  remainingArgs: string[];
}> {
  const replied = params.message.reply_to_message?.from;
  if (replied?.id) {
    const label = `${replied.first_name || 'Member'}${replied.username ? ` (@${replied.username})` : ''}`;
    return { userId: replied.id, label, remainingArgs: [...params.args] };
  }

  const first = params.args[0]?.trim() || '';
  if (/^\d{4,20}$/.test(first)) {
    return {
      userId: Number(first),
      label: `User ${first}`,
      remainingArgs: params.args.slice(1),
    };
  }

  if (first.startsWith('@') && first.length > 2) {
    const clean = first.slice(1).toLowerCase();
    const [memberMatch] = await db
      .select()
      .from(groupMembers)
      .where(eq(groupMembers.groupId, params.groupId))
      .limit(200)
      .then((rows) => rows.filter((r) => r.username && r.username.toLowerCase() === clean));

    if (memberMatch) {
      return {
        userId: Number(memberMatch.telegramUserId),
        label: `${memberMatch.firstName}${memberMatch.username ? ` (@${memberMatch.username})` : ''}`,
        remainingArgs: params.args.slice(1),
      };
    }

    const [tgUserMatch] = await db
      .select()
      .from(telegramUsers)
      .where(eq(telegramUsers.username, clean))
      .limit(1);
    if (tgUserMatch) {
      return {
        userId: Number(tgUserMatch.telegramUserId),
        label: `${tgUserMatch.firstName || clean} (@${clean})`,
        remainingArgs: params.args.slice(1),
      };
    }
  }

  return { userId: null, label: '', remainingArgs: [...params.args] };
}

async function verifyGroupAdminOrPlatformAdmin(params: {
  chatId: string;
  userId?: number;
  username?: string;
  senderChatId?: number | string;
}): Promise<{ allowed: boolean; isCreator: boolean; isPlatformAdmin: boolean }> {
  const platform = await isAuthorizedTelegramAdmin(params.userId, params.username);
  if (
    params.userId === 1087968824 &&
    params.senderChatId !== undefined &&
    String(params.senderChatId) === String(params.chatId)
  ) {
    return { allowed: true, isCreator: false, isPlatformAdmin: platform.authorized };
  }
  if (!params.userId) {
    return { allowed: platform.authorized, isCreator: false, isPlatformAdmin: platform.authorized };
  }
  const tg = await isTelegramChatAdministrator(params.chatId, params.userId);
  return {
    allowed: platform.authorized || tg.isAdmin,
    isCreator: tg.status === 'creator',
    isPlatformAdmin: platform.authorized,
  };
}

export async function handleGroupManagementUpgradeCommand(params: {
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
  const { command, args, rawArgsText, message, ensureGroupRegistered } = params;
  const chatId = String(message.chat.id);
  const isGroupChat = message.chat.type === 'group' || message.chat.type === 'supergroup';
  const replyToMessageId = isGroupChat ? message.message_id : undefined;

  let replyText = '';

  try {
    switch (command) {
      case 'adminhelp': {
        replyText = [
          '<b>KRISH GROUP RANKING PRO — Admin &amp; Group Moderation Guide</b>',
          '',
          '<b>Group Admin &amp; Owner Commands:</b>',
          '• <code>/admins</code> — Live list of Group Owner &amp; Administrators',
          '• <code>/promote [full]</code> / <code>/demote</code> — Promote or demote a member (reply or ID)',
          '• <code>/ban [reason]</code> / <code>/unban &lt;id&gt;</code> / <code>/kick [reason]</code>',
          '• <code>/mute [10m|1h|1d]</code> / <code>/unmute</code>',
          '• <code>/warn [reason]</code> / <code>/warnings</code> / <code>/resetwarn</code>',
          '• <code>/lock [all|media|links|polls]</code> / <code>/unlock</code>',
          '• <code>/antilink [on|off]</code> · <code>/antiflood [on|off]</code>',
          '• <code>/pin [silent]</code> / <code>/unpin [all]</code> / <code>/purge</code>',
          '• <code>/filter &lt;keyword&gt; &lt;reply&gt;</code> · <code>/filter del &lt;keyword&gt;</code> · <code>/filters</code>',
          '• <code>/setrules &lt;text&gt;</code> · <code>/rules</code> · <code>/welcome</code> · <code>/goodbye</code>',
          '• <code>/info</code> · <code>/id</code> · <code>/groupstats</code> · <code>/taghelp</code>',
          '',
          '<b>Platform Owner &amp; Bot Admin Commands:</b>',
          '• <code>/addadmin</code> · <code>/removeadmin</code> · <code>/adminlist</code> · <code>/admin</code>',
          '• <code>/broadcast</code> · <code>/gcast</code> · <code>/ccast</code> · <code>/ucast</code> · <code>/acast</code> · <code>/broadcastpin</code> · <code>/stopcast</code>',
        ].join('\n');
        break;
      }

      case 'admins': {
        if (!isGroupChat) {
          const auth = await isAuthorizedTelegramAdmin(message.from?.id, message.from?.username);
          if (!auth.authorized) {
            replyText =
              '<b>Group Chat Required</b>\nRun <code>/admins</code> inside a Telegram group to view its live administrators.';
            break;
          }
          const platformAdmins = await getAllAuthorizedTelegramAdminIds();
          replyText = [
            '<b>Authorized Platform Administrators</b>',
            '',
            platformAdmins.length > 0
              ? platformAdmins.map((id, i) => `${i + 1}. Telegram ID <code>${escapeHtml(id)}</code>`).join('\n')
              : '<i>No Telegram admin IDs linked yet.</i>',
          ].join('\n');
          break;
        }

        const adminsRes = await getTelegramChatAdministrators(chatId);
        if (!adminsRes.ok) {
          replyText = `<b>Unable to Fetch Group Admins</b>\nTelegram API: <code>${escapeHtml(adminsRes.error)}</code>`;
          break;
        }
        const owners = adminsRes.admins.filter((a) => a.status === 'creator');
        const regularAdmins = adminsRes.admins.filter((a) => a.status === 'administrator');

        const lines: string[] = [
          `<b>Verified Group Administrators — ${escapeHtml(message.chat.title || 'Group')}</b>`,
          '',
        ];
        if (owners.length > 0) {
          lines.push('<b>Owner:</b>');
          for (const o of owners) {
            lines.push(
              `👑 ${escapeHtml(o.user.first_name)}${o.user.username ? ` (@${escapeHtml(o.user.username)})` : ''} · <code>${o.user.id}</code>`
            );
          }
          lines.push('');
        }
        lines.push(`<b>Administrators (${regularAdmins.length}):</b>`);
        if (regularAdmins.length === 0) {
          lines.push('<i>No additional administrators.</i>');
        } else {
          for (const a of regularAdmins) {
            lines.push(
              `• ${escapeHtml(a.user.first_name)}${a.user.username ? ` (@${escapeHtml(a.user.username)})` : ''}${a.user.is_bot ? ' [Bot]' : ''} · <code>${a.user.id}</code>`
            );
          }
        }
        replyText = lines.join('\n');
        break;
      }

      case 'promote':
      case 'demote': {
        if (!isGroupChat) {
          replyText = `<b>Group Chat Required</b>\nReply to a member inside a group with <code>/${command}</code>.`;
          break;
        }
        const perm = await verifyGroupAdminOrPlatformAdmin({
          chatId,
          userId: message.from?.id,
          username: message.from?.username,
        });
        if (!perm.allowed) {
          replyText = `<b>Administrator Permission Required</b>\nOnly the Group Owner or authorized Group Admins can run <code>/${command}</code>.`;
          break;
        }
        const group = await ensureGroupRegistered(chatId);
        const target = await resolveTargetUser({
          groupId: group?.id ?? 0,
          message,
          args,
        });
        if (!target.userId) {
          replyText = `<b>Usage:</b> Reply to a member with <code>/${command}</code> or pass <code>/${command} &lt;user_id|@username&gt;</code>.`;
          break;
        }
        const fullRights = command === 'promote' && target.remainingArgs.some((a) => a.toLowerCase() === 'full');
        const res = await promoteTelegramChatMember({
          chatId,
          userId: target.userId,
          promote: command === 'promote',
          fullRights,
        });
        if (!res.ok) {
          replyText = [
            `<b>${command === 'promote' ? 'Promote' : 'Demote'} Failed</b>`,
            `Telegram API: <code>${escapeHtml(res.error)}</code>`,
            '<i>Ensure the bot is promoted with the "Add New Admins" (can_promote_members) right and the target is eligible.</i>',
          ].join('\n');
          break;
        }
        await writeAuditLog({
          action: `group_${command}`,
          targetType: 'group',
          targetId: group ? String(group.id) : chatId,
          status: 'success',
          details: {
            targetUserId: target.userId,
            actorTelegramId: message.from?.id ?? null,
            fullRights,
          },
        });
        replyText =
          command === 'promote'
            ? `✅ <b>Member Promoted to Administrator</b>\n• Member: <b>${escapeHtml(target.label)}</b> (<code>${target.userId}</code>)\n• Scope: <b>${fullRights ? 'Full Admin Rights' : 'Standard Moderation Rights'}</b>`
            : `✅ <b>Administrator Demoted</b>\n• Member: <b>${escapeHtml(target.label)}</b> (<code>${target.userId}</code>)\nAdmin rights have been revoked via Telegram API.`;
        break;
      }

      case 'kick':
      case 'ban':
      case 'unban': {
        if (!isGroupChat) {
          replyText = `<b>Group Chat Required</b>\nRun <code>/${command}</code> inside a Telegram group.`;
          break;
        }
        const perm = await verifyGroupAdminOrPlatformAdmin({
          chatId,
          userId: message.from?.id,
          username: message.from?.username,
        });
        if (!perm.allowed) {
          replyText = `<b>Group Administrator Required</b>\nOnly group administrators can run <code>/${command}</code>.`;
          break;
        }
        const group = await ensureGroupRegistered(chatId);
        const target = await resolveTargetUser({
          groupId: group?.id ?? 0,
          message,
          args,
        });
        if (!target.userId) {
          replyText = `<b>Usage:</b> Reply to a member with <code>/${command} [reason]</code> or pass <code>/${command} &lt;user_id|@username&gt;</code>.`;
          break;
        }

        if (command === 'kick' || command === 'ban') {
          // Never ban/kick another verified group admin
          const targetAdmin = await isTelegramChatAdministrator(chatId, target.userId);
          if (targetAdmin.isAdmin) {
            replyText = '<b>Action Blocked</b>\nCannot kick or ban a verified Group Administrator or Owner.';
            break;
          }

          const banRes = await banTelegramChatMember({
            chatId,
            userId: target.userId,
          });
          if (!banRes.ok) {
            replyText = [
              `<b>${command === 'kick' ? 'Kick' : 'Ban'} Failed</b>`,
              `Telegram API: <code>${escapeHtml(banRes.error)}</code>`,
              '<i>Ensure the bot has Ban Users (can_restrict_members) permission.</i>',
            ].join('\n');
            break;
          }

          if (command === 'kick') {
            // Immediately unban so user can rejoin later if invited (standard Telegram kick)
            await unbanTelegramChatMember({
              chatId,
              userId: target.userId,
              onlyIfBanned: true,
            });
          }

          const reason = target.remainingArgs.join(' ').trim();
          if (group && command === 'ban') {
            await db
              .insert(groupBans)
              .values({
                groupId: group.id,
                telegramChatId: chatId,
                telegramUserId: String(target.userId),
                firstName: target.label.slice(0, 120),
                bannedByUserId: message.from?.id ? String(message.from.id) : null,
                reason: (reason || 'Banned by group admin').slice(0, 300),
              })
              .onConflictDoUpdate({
                target: [groupBans.groupId, groupBans.telegramUserId],
                set: {
                  reason: (reason || 'Banned by group admin').slice(0, 300),
                  bannedByUserId: message.from?.id ? String(message.from.id) : null,
                  createdAt: new Date(),
                },
              })
              .catch(() => {});
          }
          await logModerationAction({
            groupId: group?.id ?? null,
            telegramChatId: chatId,
            action: command,
            targetTelegramId: target.userId,
            targetName: target.label,
            actorTelegramId: message.from?.id,
            actorName: message.from?.first_name || 'Admin',
            reason: reason || (command === 'kick' ? 'Kicked by admin' : 'Banned by admin'),
            telegramMessageId: message.message_id,
          });
          await writeAuditLog({
            action: `group_${command}`,
            targetType: 'group',
            targetId: group ? String(group.id) : chatId,
            status: 'success',
            details: { targetUserId: target.userId, reason: reason || null },
          });

          replyText = [
            command === 'kick' ? '👢 <b>Member Kicked</b>' : '🚫 <b>Member Banned</b>',
            `• Member: <b>${escapeHtml(target.label)}</b> (<code>${target.userId}</code>)`,
            reason ? `• Reason: ${escapeHtml(reason)}` : '',
          ]
            .filter(Boolean)
            .join('\n');
        } else {
          const unbanRes = await unbanTelegramChatMember({
            chatId,
            userId: target.userId,
            onlyIfBanned: true,
          });
          if (!unbanRes.ok) {
            replyText = `<b>Unban Failed</b>\nTelegram API: <code>${escapeHtml(unbanRes.error)}</code>`;
            break;
          }
          if (group) {
            await db
              .delete(groupBans)
              .where(and(eq(groupBans.groupId, group.id), eq(groupBans.telegramUserId, String(target.userId))))
              .catch(() => {});
          }
          await logModerationAction({
            groupId: group?.id ?? null,
            telegramChatId: chatId,
            action: 'unban',
            targetTelegramId: target.userId,
            targetName: target.label,
            actorTelegramId: message.from?.id,
            actorName: message.from?.first_name || 'Admin',
            reason: 'Unbanned by admin',
            telegramMessageId: message.message_id,
          });
          await writeAuditLog({
            action: 'group_unban',
            targetType: 'group',
            targetId: group ? String(group.id) : chatId,
            status: 'success',
            details: { targetUserId: target.userId },
          });
          replyText = `✅ <b>Member Unbanned</b>\n• Member: <b>${escapeHtml(target.label)}</b> (<code>${target.userId}</code>)\nThey may now rejoin this group.`;
        }
        break;
      }

      case 'resetwarn': {
        if (!isGroupChat) {
          replyText = '<b>Group Chat Required</b>\nReply to a member inside a group with <code>/resetwarn</code>.';
          break;
        }
        const perm = await verifyGroupAdminOrPlatformAdmin({
          chatId,
          userId: message.from?.id,
          username: message.from?.username,
        });
        if (!perm.allowed) {
          replyText = '<b>Group Administrator Required</b>\nOnly group administrators can reset warnings.';
          break;
        }
        const group = await ensureGroupRegistered(chatId);
        if (!group) {
          replyText = '<b>Group Not Registered</b>';
          break;
        }
        const target = await resolveTargetUser({ groupId: group.id, message, args });
        if (!target.userId) {
          replyText = '<b>Usage:</b> Reply to a member with <code>/resetwarn</code> or pass <code>/resetwarn &lt;user_id|@username&gt;</code>.';
          break;
        }
        const cleared = await db
          .update(groupWarnings)
          .set({ isActive: false })
          .where(
            and(
              eq(groupWarnings.groupId, group.id),
              eq(groupWarnings.targetTelegramUserId, String(target.userId)),
              eq(groupWarnings.isActive, true)
            )
          )
          .returning({ id: groupWarnings.id });

        await logModerationAction({
          groupId: group.id,
          telegramChatId: chatId,
          action: 'resetwarn',
          targetTelegramId: target.userId,
          targetName: target.label,
          actorTelegramId: message.from?.id,
          actorName: message.from?.first_name || 'Admin',
          reason: `Cleared ${cleared.length} active warning(s)`,
          telegramMessageId: message.message_id,
        });

        replyText = `✅ <b>Warnings Reset</b>\nCleared <b>${cleared.length}</b> active warning(s) for <b>${escapeHtml(target.label)}</b> (<code>${target.userId}</code>).`;
        break;
      }

      case 'purge': {
        if (!isGroupChat) {
          replyText = '<b>Group Chat Required</b>\nReply to the first message to purge and send <code>/purge</code>, or pass <code>/purge 20</code>.';
          break;
        }
        const perm = await verifyGroupAdminOrPlatformAdmin({
          chatId,
          userId: message.from?.id,
          username: message.from?.username,
        });
        if (!perm.allowed) {
          replyText = '<b>Group Administrator Required</b>\nOnly group administrators can purge messages.';
          break;
        }
        const startId = message.reply_to_message?.message_id;
        const numericCount = args[0] && /^\d{1,3}$/.test(args[0].trim()) ? parseInt(args[0].trim(), 10) : null;
        if (!startId && (!numericCount || numericCount <= 0)) {
          replyText =
            '<b>Usage:</b> Reply to an older message and send <code>/purge</code>, or pass a count like <code>/purge 20</code> (max 100 messages per run).';
          break;
        }
        const endId = message.message_id;
        const idsToDelete: number[] = [];
        if (startId) {
          const rawSpan = Math.max(1, endId - startId + 1);
          const cappedSpan = Math.min(100, rawSpan);
          for (let id = startId; id < startId + cappedSpan; id++) {
            idsToDelete.push(id);
          }
          if (!idsToDelete.includes(endId) && idsToDelete.length < 100) {
            idsToDelete.push(endId);
          }
        } else if (numericCount) {
          const capped = Math.min(100, Math.max(1, numericCount));
          for (let offset = 0; offset < capped; offset++) {
            const candidate = endId - offset;
            if (candidate > 0) idsToDelete.push(candidate);
          }
        }

        const delRes = await deleteTelegramMessagesBatch({
          chatId,
          messageIds: idsToDelete,
        });
        if (!delRes.ok) {
          replyText = [
            '<b>Purge Failed</b>',
            `Telegram API: <code>${escapeHtml(delRes.error)}</code>`,
            '<i>Ensure the bot has Delete Messages admin permission and messages are under 48 hours old.</i>',
          ].join('\n');
          break;
        }
        await markRetainedMessagesDeletedBatch(chatId, idsToDelete).catch(() => {});
        await logModerationAction({
          groupId: (await ensureGroupRegistered(chatId))?.id ?? null,
          telegramChatId: chatId,
          action: 'purge',
          actorTelegramId: message.from?.id,
          actorName: message.from?.first_name || 'Admin',
          reason: `Purged ${delRes.deletedCount} message(s)`,
          telegramMessageId: message.message_id,
        });
        replyText = `🧹 <b>Purge Complete</b>\nDeleted <b>${delRes.deletedCount}</b> message(s).`;
        break;
      }

      case 'pin':
      case 'unpin': {
        if (!isGroupChat) {
          replyText = `<b>Group Chat Required</b>\nRun <code>/${command}</code> inside a Telegram group.`;
          break;
        }
        const perm = await verifyGroupAdminOrPlatformAdmin({
          chatId,
          userId: message.from?.id,
          username: message.from?.username,
        });
        if (!perm.allowed) {
          replyText = `<b>Group Administrator Required</b>\nOnly group administrators can run <code>/${command}</code>.`;
          break;
        }

        if (command === 'pin') {
          const targetMsgId = message.reply_to_message?.message_id;
          if (!targetMsgId) {
            replyText = '<b>Usage:</b> Reply to a message with <code>/pin</code> or <code>/pin silent</code>.';
            break;
          }
          const silent = args.some((a) => ['silent', 'quiet', 'nomention'].includes(a.toLowerCase()));
          const res = await pinTelegramChatMessage(chatId, targetMsgId, silent);
          replyText = res.ok
            ? `📌 <b>Message Pinned</b>${silent ? ' (Silent)' : ''}.`
            : `<b>Pin Failed</b>\nTelegram API: <code>${escapeHtml(res.error)}</code>\n<i>Ensure the bot has Pin Messages admin permission.</i>`;
        } else {
          if (args[0]?.toLowerCase() === 'all') {
            const res = await unpinAllTelegramChatMessages(chatId);
            replyText = res.ok
              ? '📌 <b>All Pinned Messages Removed</b>.'
              : `<b>Unpin All Failed</b>\nTelegram API: <code>${escapeHtml(res.error)}</code>`;
          } else {
            const targetMsgId = message.reply_to_message?.message_id;
            const res = await unpinTelegramChatMessage(chatId, targetMsgId);
            replyText = res.ok
              ? '📌 <b>Message Unpinned</b>.'
              : `<b>Unpin Failed</b>\nTelegram API: <code>${escapeHtml(res.error)}</code>`;
          }
        }
        break;
      }

      case 'antilink': {
        if (!isGroupChat) {
          replyText = '<b>Group Chat Required</b>\nRun <code>/antilink on</code> or <code>/antilink off</code> inside a group.';
          break;
        }
        const group = await ensureGroupRegistered(chatId);
        if (!group) {
          replyText = '<b>Group Not Verified</b>\nMake sure the bot is active in this group.';
          break;
        }
        const [settings, protCfg, botAudit] = await Promise.all([
          getOrCreateGroupSettings(group.id),
          getGroupProtectionConfig(chatId),
          verifyAndSyncBotGroupPermissions(group, chatId),
        ]);
        const mode = (args[0] || '').toLowerCase();
        if (!mode || mode === 'status') {
          replyText = [
            `╭━━〔 ୨୧ <b>ANTI-LINK PROTECTION</b> ୨୧ 〕━━╮`,
            `🏷️ <b>Group:</b> ${escapeHtml(group.title)}`,
            `🔗 <b>Status:</b> <b>${settings.antiLinkEnabled ? 'ENABLED ✅' : 'DISABLED 🔴'}</b>`,
            `🗑️ <b>Bot Delete Permission:</b> <b>${botAudit.canDeleteMessages ? 'Granted ✅' : 'Missing ⚠️'}</b>`,
            `✅ <b>Allowed Domains:</b> <b>${protCfg.allowedDomains.length}</b> · 🚫 <b>Blocked:</b> <b>${protCfg.blockedDomains.length}</b>`,
            `💡 <b>Controls:</b> <code>/antilink on|off</code> · <code>/allowlink &lt;domain&gt;</code> · <code>/blocklink &lt;domain&gt;</code>`,
            `╰━━〔 ✧ KRISH GROUP RANKING PRO ✧ 〕━━╯`,
          ].join('\n');
          break;
        }
        const perm = await verifyGroupAdminOrPlatformAdmin({
          chatId,
          userId: message.from?.id,
          username: message.from?.username,
          senderChatId: message.sender_chat?.id,
        });
        if (!perm.allowed) {
          replyText = '<b>Group Administrator Required</b>\nOnly group administrators can change Anti-Link settings.';
          break;
        }
        if (mode !== 'on' && mode !== 'off') {
          replyText = '<b>Usage:</b> <code>/antilink on</code> · <code>/antilink off</code> · <code>/antilink status</code>';
          break;
        }
        const enabled = mode === 'on';
        await db
          .update(groupSettings)
          .set({ antiLinkEnabled: enabled, updatedAt: new Date() })
          .where(eq(groupSettings.groupId, group.id));
        const { updateGroupMessagePolicy, logModerationAction } = await import('./message-retention.ts');
        await updateGroupMessagePolicy({
          groupId: group.id,
          telegramChatId: String(chatId),
          patch: { antiLinkEnabled: enabled, cleanLinks: enabled },
          updatedByTelegramId: message.from?.id ? String(message.from.id) : null,
        });
        await logModerationAction({
          groupId: group.id,
          telegramChatId: String(chatId),
          action: enabled ? 'antilink_on' : 'antilink_off',
          actorTelegramId: message.from?.id ? String(message.from.id) : null,
          actorName: message.from?.first_name || 'Admin',
          reason: `Telegram /antilink ${enabled ? 'on' : 'off'}`,
        });

        replyText = enabled
          ? [
              `╭━━〔 ୨୧ <b>ANTI-LINK ENABLED ✅</b> ୨୧ 〕━━╮`,
              `🛡️ Unapproved links from non-admin/non-trusted members will be deleted automatically.`,
              `✅ Allowed exceptions: <b>${protCfg.allowedDomains.length}</b> domain(s)`,
              !botAudit.canDeleteMessages
                ? `⚠️ <b>Warning:</b> Bot lacks <b>Delete Messages</b> admin permission. Grant it in group Admin Rights.`
                : '',
              `╰━━〔 ✧ KRISH GROUP RANKING PRO ✧ 〕━━╯`,
            ]
              .filter(Boolean)
              .join('\n')
          : '🔓 <b>Anti-Link Disabled</b>\nMembers can post links again.';
        break;
      }

      case 'filter': {
        if (!isGroupChat) {
          replyText = '<b>Group Chat Required</b>\nRun <code>/filter &lt;keyword&gt; &lt;reply&gt;</code> inside a group.';
          break;
        }
        const perm = await verifyGroupAdminOrPlatformAdmin({
          chatId,
          userId: message.from?.id,
          username: message.from?.username,
        });
        if (!perm.allowed) {
          replyText = '<b>Group Administrator Required</b>\nOnly group administrators can configure group filters.';
          break;
        }
        const group = await ensureGroupRegistered(chatId);
        if (!group) {
          replyText = '<b>Group Not Registered</b>';
          break;
        }

        const firstArg = (args[0] || '').toLowerCase();
        if (firstArg === 'del' || firstArg === 'delete' || firstArg === 'remove') {
          const keyword = normalizeFilterKeyword(args[1] || '');
          if (!keyword) {
            replyText = '<b>Usage:</b> <code>/filter del &lt;keyword&gt;</code>';
            break;
          }
          const deleted = await db
            .delete(groupFilters)
            .where(and(eq(groupFilters.groupId, group.id), eq(groupFilters.keyword, keyword)))
            .returning({ id: groupFilters.id });
          invalidateGroupFiltersCache(group.id);
          replyText =
            deleted.length > 0
              ? `🗑️ <b>Filter Deleted</b>\nRemoved auto-reply filter for <code>${escapeHtml(keyword)}</code>.`
              : `<b>Filter Not Found</b>\nNo active filter matched <code>${escapeHtml(keyword)}</code>.`;
          break;
        }

        const keyword = normalizeFilterKeyword(args[0] || '');
        const responseText = rawArgsText
          .replace(/^\S+\s*/, '')
          .trim()
          .slice(0, 1500);

        if (!keyword || !responseText) {
          replyText = [
            '<b>Custom Group Filter Usage</b>',
            '• Add/Update: <code>/filter &lt;keyword&gt; &lt;auto-reply message&gt;</code>',
            '• Remove: <code>/filter del &lt;keyword&gt;</code>',
            '• View All: <code>/filters</code>',
          ].join('\n');
          break;
        }

        const now = new Date();
        await db
          .insert(groupFilters)
          .values({
            groupId: group.id,
            keyword,
            responseText,
            createdByTelegramId: message.from?.id ? String(message.from.id) : null,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: [groupFilters.groupId, groupFilters.keyword],
            set: {
              responseText,
              createdByTelegramId: message.from?.id ? String(message.from.id) : null,
              updatedAt: now,
            },
          });
        invalidateGroupFiltersCache(group.id);

        replyText = `✅ <b>Filter Saved</b>\nKeyword: <code>${escapeHtml(keyword)}</code>\nReply: ${escapeHtml(responseText.slice(0, 200))}`;
        break;
      }

      case 'filters': {
        if (!isGroupChat) {
          replyText = '<b>Group Chat Required</b>\nRun <code>/filters</code> inside a group to list its active keyword filters.';
          break;
        }
        const group = await ensureGroupRegistered(chatId);
        if (!group) {
          replyText = '<b>Group Not Registered</b>';
          break;
        }
        const rows = await db
          .select()
          .from(groupFilters)
          .where(eq(groupFilters.groupId, group.id))
          .orderBy(desc(groupFilters.updatedAt))
          .limit(50);

        if (rows.length === 0) {
          replyText = `<b>Group Filters — ${escapeHtml(group.title)}</b>\n<i>No custom filters configured yet. Admins can add one with <code>/filter &lt;keyword&gt; &lt;reply&gt;</code>.</i>`;
          break;
        }
        const lines = [`<b>Active Group Filters (${rows.length}) — ${escapeHtml(group.title)}</b>`, ''];
        rows.forEach((f, idx) => {
          lines.push(
            `${idx + 1}. <code>${escapeHtml(f.keyword)}</code> → ${escapeHtml(f.responseText.slice(0, 80))}${f.responseText.length > 80 ? '…' : ''}`
          );
        });
        lines.push('', '<i>Remove a filter with <code>/filter del &lt;keyword&gt;</code>.</i>');
        replyText = lines.join('\n');
        break;
      }

      case 'info': {
        const group = isGroupChat ? await ensureGroupRegistered(chatId) : null;
        let targetUserId = message.from?.id ?? null;
        let targetLabel = message.from
          ? `${message.from.first_name || 'User'}${message.from.username ? ` (@${message.from.username})` : ''}`
          : 'User';

        if (message.reply_to_message?.from?.id || args.length > 0) {
          const resolved = await resolveTargetUser({
            groupId: group?.id ?? 0,
            message,
            args,
          });
          if (resolved.userId) {
            targetUserId = resolved.userId;
            targetLabel = resolved.label;
          }
        }

        if (!targetUserId) {
          replyText = '<b>Usage:</b> Reply to a member with <code>/info</code> or pass <code>/info &lt;user_id|@username&gt;</code>.';
          break;
        }

        let liveStatus = 'private_chat';
        let liveName = targetLabel;
        if (isGroupChat) {
          const memberRes = await getTelegramChatMember(chatId, targetUserId);
          if (memberRes.ok) {
            liveStatus = memberRes.member.status;
            const u = memberRes.member.user;
            liveName = `${u.first_name}${u.username ? ` (@${u.username})` : ''}`;
          } else {
            liveStatus = 'unknown';
          }
        }

        let trackedMessages = 0;
        let lastSeenText = 'Not yet recorded';
        let activeWarnsCount = 0;
        let optedOut = false;

        if (group) {
          const [mRow] = await db
            .select()
            .from(groupMembers)
            .where(
              and(
                eq(groupMembers.groupId, group.id),
                eq(groupMembers.telegramUserId, String(targetUserId))
              )
            )
            .limit(1);
          if (mRow) {
            trackedMessages = mRow.messageCount;
            lastSeenText = `${new Date(mRow.lastSeenAt).toISOString().replace('T', ' ').slice(0, 19)} UTC`;
          }

          const warnRows = await db
            .select({ id: groupWarnings.id })
            .from(groupWarnings)
            .where(
              and(
                eq(groupWarnings.groupId, group.id),
                eq(groupWarnings.targetTelegramUserId, String(targetUserId)),
                eq(groupWarnings.isActive, true)
              )
            );
          activeWarnsCount = warnRows.length;

          const [optRow] = await db
            .select({ id: tagOptOuts.id })
            .from(tagOptOuts)
            .where(
              and(
                eq(tagOptOuts.groupId, group.id),
                eq(tagOptOuts.telegramUserId, String(targetUserId))
              )
            )
            .limit(1);
          optedOut = Boolean(optRow);
        }

        replyText = formatBotCard({
          theme: 'group',
          title: `Member Info — ${liveName}`,
          statusBadge: isGroupChat ? liveStatus.toUpperCase() : 'PRIVATE',
          lines: [
            `Name: <b>${escapeHtml(liveName)}</b>`,
            `Telegram ID: <code>${targetUserId}</code>`,
            isGroupChat ? `Group Role: <b>${escapeHtml(liveStatus.toUpperCase())}</b>` : null,
            group ? `Group Messages Tracked: <b>${trackedMessages.toLocaleString()}</b>` : null,
            group ? `Active Warnings: <b>${activeWarnsCount}/3</b>` : null,
            group ? `Tag Mentions: <b>${optedOut ? 'Opted Out' : 'Eligible'}</b>` : null,
            group ? `Last Seen: <code>${escapeHtml(lastSeenText)}</code>` : null,
          ],
        });
        break;
      }

      default:
        replyText = '<b>Unknown Group Management Command</b>';
    }
  } catch (err) {
    console.error(`[GroupMgmt] Error handling /${command}:`, err);
    replyText = `<b>Group Management Error</b>\n${escapeHtml(err instanceof Error ? err.message : 'Unexpected error.')}`;
  }

  const sent = await sendTelegramMessage({
    chatId,
    parseMode: 'HTML',
    replyToMessageId,
    text: replyText || '<b>Command Completed</b>',
  });

  const permanentTelegramError =
    !sent.ok && (Boolean(sent.chatInaccessible) || sent.errorCode === 403 || sent.errorCode === 400);

  return {
    handled: sent.ok,
    failed: !sent.ok && !permanentTelegramError,
    reason: sent.ok
      ? `group_mgmt_${command}`
      : sent.chatInaccessible
      ? 'chat_inaccessible'
      : `telegram_send_failed:${sent.error}`,
    command,
    replyMessageId: sent.ok ? sent.messageId : undefined,
  };
}
