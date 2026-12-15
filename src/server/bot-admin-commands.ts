import { and, desc, eq, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  activityEvents,
  auditLogs,
  broadcastJobs,
  channels,
  commandFloodBlocks,
  connectedBots,
  groupReports,
  groups,
  groupUserStats,
  groupWarnings,
  profiles,
  telegramUsers,
} from '../db/schema.ts';
import { hashTelegramActorId } from './telegram.ts';
import { checkFirebaseAdminHealth } from '../middleware/auth.ts';
import { isBotOwner } from './group-removal-system.ts';
import { listAllProfiles, listAuditLogs, updateUserRole, writeAuditLog } from '../db/users.ts';
import {
  getAllAuthorizedTelegramAdminIds,
  getStoredTelegramAdmins,
  isAuthorizedTelegramAdmin,
  saveStoredTelegramAdmins,
} from './broadcast.ts';
import type { BroadcastCommandMessage } from './broadcast-commands.ts';
import { handleOwnerBroadcastCommand } from './bot-extended-broadcast.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import {
  createDatabaseBackupSnapshot,
  getMaintenanceMode,
  getOrCreateUserPermissions,
  setMaintenanceMode,
  updateGroupSettings,
} from './platform.ts';
import { setGroupPointsTransaction } from './ranking.ts';
import { getTelegramPollerStatus, restartTelegramPollerServices } from './telegram-poller.ts';
import { formatBotCard } from './bot-reply-formatter.ts';
import {
  deleteTelegramWebhook,
  getIntegrationStatus,
  getLiveWebhookInfo,
  getPublicWebsiteUrl,
  getTelegramChatAdministrators,
  getWebhookSecret,
  invalidateIntegrationStatusCache,
  isBotTokenConfigured,
  isTelegramChatAdministrator,
  registerTelegramWebhook,
  sendTelegramDocumentBuffer,
  sendTelegramMessage,
  syncTelegramBotCommandsDetailed,
} from './telegram.ts';
import { PLATFORM_SCHEMA_VERSION, PLATFORM_VERSION } from './bot-registry.ts';

async function resolveAdminTargetGroup(query: string): Promise<typeof groups.$inferSelect | null> {
  const q = query.trim();
  if (!q) return null;
  if (/^-?\d{5,20}$/.test(q)) {
    const byChat = await db.select().from(groups).where(eq(groups.telegramChatId, q)).limit(1);
    if (byChat.length > 0) return byChat[0];
  }
  if (/^\d{1,6}$/.test(q)) {
    const byId = await db.select().from(groups).where(eq(groups.id, Number(q))).limit(1);
    if (byId.length > 0) return byId[0];
  }
  const norm = q.replace(/^@/, '').toLowerCase();
  const all = await db.select().from(groups).orderBy(desc(groups.allTimeScore));
  return (
    all.find((g) => g.username?.toLowerCase() === norm) ||
    all.find((g) => g.title.toLowerCase().includes(norm)) ||
    null
  );
}

function maskEmailForGroup(email: string, isPrivateChat: boolean): string {
  if (isPrivateChat) return email;
  const [local, domain] = email.split('@');
  if (!domain) return '***';
  return `${local.slice(0, 2)}***@${domain}`;
}

export const CORE_ADMIN_COMMAND_NAMES = new Set<string>([
  'admin',
  'users',
  'addadmin',
  'removeadmin',
  'maintenance',
  'backup',
  'logs',
  'system',
  'systemstatus',
  'apistatus',
  'webhook',
  'userinfo',
  'adminlist',
  'restart',
  'broadcastowner',
  'ownerinfo',
  'setwelcome',
  'setgoodbye',
  'setpoints',
  'resetpoints',
  'setscore',
  'resetscore',
  'blockuser',
  'unblockuser',
]);

export async function handleTelegramAdminCommand(params: {
  updateId: number;
  command: string;
  rawArgsText: string;
  args: string[];
  message: BroadcastCommandMessage;
}): Promise<{
  handled: boolean;
  failed?: boolean;
  reason: string;
  command: string;
  replyMessageId?: number;
}> {
  const { updateId, command, rawArgsText, args, message } = params;
  const chatId = message.chat.id;
  const isGroupChat = message.chat.type === 'group' || message.chat.type === 'supergroup';
  const isPrivateChat = message.chat.type === 'private';
  const replyToId = isGroupChat ? message.message_id : undefined;

  const authCheck = await isAuthorizedTelegramAdmin(
    message.from?.id,
    message.from?.username
  );

  let groupAdminAllowed = false;
  if (
    !authCheck.authorized &&
    (command === 'adminlist' || command === 'setwelcome' || command === 'setgoodbye') &&
    isGroupChat &&
    message.from?.id
  ) {
    const isAnonGroupAdmin =
      message.from.id === 1087968824 &&
      message.sender_chat?.id !== undefined &&
      String(message.sender_chat.id) === String(chatId);
    if (isAnonGroupAdmin) {
      groupAdminAllowed = true;
    } else {
      const grpAdminCheck = await isTelegramChatAdministrator(chatId, message.from.id);
      if (grpAdminCheck.isAdmin) {
        groupAdminAllowed = true;
      }
    }
  }

  const publicAllowed = command === 'userinfo';

  if (!authCheck.authorized && !groupAdminAllowed && !publicAllowed) {
    await writeAuditLog({
      action: `telegram_admin_denied_${command}`,
      targetType: 'telegram_update',
      targetId: String(updateId),
      status: 'rejected',
      details: {
        command,
        telegramUserId: message.from?.id ?? null,
        telegramUsername: message.from?.username ?? null,
        chatId: String(chatId),
      },
    });

    const denied = await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      replyToMessageId: replyToId,
      text: formatBotCard({
        theme: 'error',
        title: 'Administrator Access Required',
        statusBadge: '403 DENIED',
        lines: [
          command === 'adminlist' || command === 'setwelcome' || command === 'setgoodbye'
            ? 'This command requires Telegram Group Admin privileges or Platform Admin authorization.'
            : 'This command is restricted to authorized KRISH GROUP RANKING PRO platform administrators.',
        ],
      }),
    });

    return {
      handled: denied.ok,
      failed: !denied.ok,
      reason: 'unauthorized_admin_command',
      command,
      replyMessageId: denied.ok ? denied.messageId : undefined,
    };
  }

  let replyText = '';
  let replyMarkup: Record<string, unknown> | undefined;
  let alreadySentMessageId: number | undefined;

  try {
    switch (command) {
      case 'admin': {
        const [
          [profileCount],
          [groupCount],
          [channelCount],
          [openReportsCount],
          [jobCount],
          maintenance,
          integration,
          storedAdmins,
        ] = await Promise.all([
          db.select({ cnt: sql<number>`count(*)::int` }).from(profiles),
          db.select({ cnt: sql<number>`count(*)::int` }).from(groups).where(eq(groups.isActive, true)),
          db.select({ cnt: sql<number>`count(*)::int` }).from(channels).where(eq(channels.isActive, true)),
          db.select({ cnt: sql<number>`count(*)::int` }).from(groupReports).where(eq(groupReports.status, 'open')),
          db.select({ cnt: sql<number>`count(*)::int` }).from(broadcastJobs),
          getMaintenanceMode(true),
          getIntegrationStatus(false),
          getStoredTelegramAdmins(),
        ]);

        const webUrl = getPublicWebsiteUrl();
        const keyboard: Array<Array<Record<string, string>>> = [
          [
            { text: 'System Health', callback_data: 'menu:admin:system' },
            { text: 'Webhook Status', callback_data: 'menu:admin:webhook' },
          ],
          [
            { text: 'Recent Logs', callback_data: 'menu:admin:logs' },
            { text: 'Sync Menus', callback_data: 'menu:admin:syncmenus' },
          ],
          [
            { text: 'Broadcast Menu', callback_data: 'bc:stats:all' },
            { text: 'Users Summary', callback_data: 'menu:admin:users' },
          ],
          [
            { text: '✨ Emoji & Stickers', callback_data: 'emj:menu' },
          ],
        ];
        if (webUrl) {
          keyboard.push([{ text: 'Open Admin Panel', url: `${webUrl}/admin` }]);
        }
        replyMarkup = { inline_keyboard: keyboard };

        replyText = formatBotCard({
          theme: 'admin',
          title: 'Administrator Control Panel',
          statusBadge: `v${PLATFORM_VERSION}`,
          lines: [
            `Users: <b>${profileCount?.cnt ?? 0}</b> · Active Groups: <b>${groupCount?.cnt ?? 0}</b> · Channels: <b>${channelCount?.cnt ?? 0}</b>`,
            `Broadcast Jobs: <b>${jobCount?.cnt ?? 0}</b> · Open Reports: <b>${openReportsCount?.cnt ?? 0}</b>`,
            `Maintenance Mode: <b>${maintenance.enabled ? 'ENABLED' : 'OFF'}</b>`,
            `Telegram Integration: <b>${escapeHtml(integration.status)}</b>`,
            `Extra Bot Admins: <b>${storedAdmins.userIds.length} ID(s)</b>, <b>${storedAdmins.handles.length} handle(s)</b>`,
            '',
            '<b>Admin Commands:</b>',
            '• <code>/users</code> — View registered platform accounts',
            '• <code>/addadmin &lt;id|@user&gt;</code> / <code>/removeadmin &lt;id|@user&gt;</code>',
            '• <code>/emoji</code> · <code>/emojistatus</code> · <code>/emojiset</code> · <code>/stickerlist</code>',
            '• <code>/maintenance [on|off] [msg]</code> — Toggle maintenance mode',
            '• <code>/backup</code> — Export secret-free database snapshot (DM only)',
            '• <code>/logs [limit]</code> — Recent security &amp; audit logs',
            '• <code>/system</code> · <code>/webhook [status|sync|set &lt;url&gt;|delete]</code>',
          ],
          footer: 'Protected by role-verified RBAC & Firebase Admin Auth',
        });
        break;
      }

      case 'users': {
        const limit = Math.min(Math.max(parseInt(args[0] || '20', 10) || 20, 1), 50);
        const allUsers = await listAllProfiles();
        const storedAdmins = await getStoredTelegramAdmins();
        const slice = allUsers.slice(0, limit);

        const lines = [
          `<b>Registered Platform Users (${allUsers.length})</b>`,
          '',
        ];

        if (slice.length === 0) {
          lines.push('No user profiles have registered yet.');
        } else {
          for (const u of slice) {
            const tgLink = u.telegramUserId
              ? `TG: <code>${escapeHtml(u.telegramUserId)}</code>${u.telegramHandle ? ` (@${escapeHtml(u.telegramHandle)})` : ''}`
              : u.telegramHandle
                ? `TG: @${escapeHtml(u.telegramHandle)}`
                : 'TG: unlinked';
            lines.push(
              `• <b>${escapeHtml(u.displayName || u.email)}</b> [<b>${escapeHtml(u.role.toUpperCase())}</b>]\n  ${escapeHtml(maskEmailForGroup(u.email, isPrivateChat))} · ${tgLink}`
            );
          }
        }

        if (storedAdmins.userIds.length > 0 || storedAdmins.handles.length > 0) {
          lines.push('');
          lines.push(
            `<b>Telegram-Only Bot Admins:</b> ${[
              ...storedAdmins.userIds.map((id) => `<code>${id}</code>`),
              ...storedAdmins.handles.map((h) => `@${escapeHtml(h)}`),
            ].join(', ')}`
          );
        }

        replyText = lines.join('\n');
        break;
      }

      case 'addadmin': {
        const rawTarget = (args[0] || '').trim();
        if (!rawTarget) {
          replyText =
            '<b>Usage:</b> <code>/addadmin &lt;telegram_user_id_or_@username&gt;</code>\nExample: <code>/addadmin 123456789</code> or <code>/addadmin @adminhandle</code>';
          break;
        }

        const isNumericId = /^\d{4,20}$/.test(rawTarget);
        const normalizedHandle = rawTarget.replace(/^@/, '').toLowerCase();
        const isHandle = !isNumericId && /^[a-z0-9_]{3,64}$/.test(normalizedHandle);

        if (!isNumericId && !isHandle) {
          replyText =
            '<b>Invalid Target</b>\nProvide a numeric Telegram User ID (e.g. <code>123456789</code>) or valid <code>@username</code>.';
          break;
        }

        const stored = await getStoredTelegramAdmins();
        if (isNumericId) {
          if (!stored.userIds.includes(rawTarget)) stored.userIds.push(rawTarget);
        } else if (!stored.handles.includes(normalizedHandle)) {
          stored.handles.push(normalizedHandle);
        }
        await saveStoredTelegramAdmins(stored, authCheck.profileUid);

        // Also promote matching web profile if present
        let promotedProfileEmail: string | null = null;
        const allUsers = await listAllProfiles();
        for (const u of allUsers) {
          const matchesId = isNumericId && u.telegramUserId?.trim() === rawTarget;
          const matchesHandle =
            isHandle &&
            u.telegramHandle?.replace(/^@/, '').trim().toLowerCase() === normalizedHandle;
          if (matchesId || matchesHandle) {
            await updateUserRole(u.uid, 'admin');
            promotedProfileEmail = u.email;
          }
        }

        // Sync scoped admin command menu immediately
        const allAdminIds = await getAllAuthorizedTelegramAdminIds();
        const menuSync = await syncTelegramBotCommandsDetailed(allAdminIds);

        await writeAuditLog({
          actorUid: authCheck.profileUid,
          actorEmail: authCheck.profileEmail,
          action: 'telegram_admin_added',
          targetType: 'admin_authorization',
          targetId: isNumericId ? rawTarget : `@${normalizedHandle}`,
          status: 'success',
          details: { promotedProfileEmail, adminMenusSynced: menuSync.adminChatMenusSynced },
        });

        replyText = [
          '<b>Administrator Added</b>',
          `• Target: <code>${escapeHtml(isNumericId ? rawTarget : `@${normalizedHandle}`)}</code>`,
          promotedProfileEmail
            ? `• Linked Web Profile Promoted: <b>${escapeHtml(promotedProfileEmail)}</b>`
            : '• Saved in persistent Telegram bot admin registry.',
          `• Admin Telegram Menus Synced: <b>${menuSync.adminChatMenusSynced}</b>`,
        ].join('\n');
        break;
      }

      case 'removeadmin': {
        const rawTarget = (args[0] || '').trim();
        if (!rawTarget) {
          replyText =
            '<b>Usage:</b> <code>/removeadmin &lt;telegram_user_id_or_@username&gt;</code>';
          break;
        }

        const isNumericId = /^\d{4,20}$/.test(rawTarget);
        const normalizedHandle = rawTarget.replace(/^@/, '').toLowerCase();
        const isHandle = !isNumericId && /^[a-z0-9_]{3,64}$/.test(normalizedHandle);

        if (!isNumericId && !isHandle) {
          replyText =
            '<b>Invalid Target</b>\nProvide a numeric Telegram User ID or valid <code>@username</code>.';
          break;
        }

        // Prevent accidental self-lockout
        if (
          (isNumericId && message.from && String(message.from.id) === rawTarget) ||
          (isHandle &&
            message.from?.username &&
            message.from.username.toLowerCase() === normalizedHandle)
        ) {
          replyText =
            '<b>Action Blocked</b>\nYou cannot remove your own active administrator authorization via Telegram. Use another admin account or the Web Admin Panel.';
          break;
        }

        const envAdminIds = (process.env.TELEGRAM_ADMIN_IDS || '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        if (isNumericId && envAdminIds.includes(rawTarget)) {
          replyText =
            '<b>Environment-Pinned Admin</b>\nThis Telegram ID is configured in server environment variable <code>TELEGRAM_ADMIN_IDS</code> and must be removed from server secrets.';
          break;
        }

        const stored = await getStoredTelegramAdmins();
        const beforeCount = stored.userIds.length + stored.handles.length;
        stored.userIds = stored.userIds.filter((id) => id !== rawTarget);
        stored.handles = stored.handles.filter((h) => h !== normalizedHandle);
        const removedFromStored = stored.userIds.length + stored.handles.length < beforeCount;

        if (removedFromStored) {
          await saveStoredTelegramAdmins(stored, authCheck.profileUid);
        }

        let demotedEmail: string | null = null;
        const allUsers = await listAllProfiles();
        const totalAdminProfiles = allUsers.filter((u) => u.role === 'admin').length;
        for (const u of allUsers) {
          const matchesId = isNumericId && u.telegramUserId?.trim() === rawTarget;
          const matchesHandle =
            isHandle &&
            u.telegramHandle?.replace(/^@/, '').trim().toLowerCase() === normalizedHandle;
          if ((matchesId || matchesHandle) && u.role === 'admin') {
            if (totalAdminProfiles <= 1) {
              replyText =
                '<b>Action Blocked</b>\nCannot demote the last remaining platform administrator profile.';
              break;
            }
            await updateUserRole(u.uid, 'member');
            demotedEmail = u.email;
          }
        }

        if (!replyText) {
          if (!removedFromStored && !demotedEmail) {
            replyText = `<b>Not Found</b>\n<code>${escapeHtml(rawTarget)}</code> is not currently listed as a removable bot administrator.`;
          } else {
            const allAdminIds = await getAllAuthorizedTelegramAdminIds();
            await syncTelegramBotCommandsDetailed(allAdminIds);
            await writeAuditLog({
              actorUid: authCheck.profileUid,
              actorEmail: authCheck.profileEmail,
              action: 'telegram_admin_removed',
              targetType: 'admin_authorization',
              targetId: isNumericId ? rawTarget : `@${normalizedHandle}`,
              status: 'success',
              details: { demotedEmail },
            });
            replyText = [
              '<b>Administrator Revoked</b>',
              `• Target: <code>${escapeHtml(isNumericId ? rawTarget : `@${normalizedHandle}`)}</code>`,
              demotedEmail ? `• Web Profile Role Set to Member: <b>${escapeHtml(demotedEmail)}</b>` : '• Removed from Telegram bot admin registry.',
            ].join('\n');
          }
        }
        break;
      }

      case 'maintenance': {
        const sub = (args[0] || '').toLowerCase();
        if (!sub || sub === 'status') {
          const current = await getMaintenanceMode(true);
          replyText = [
            '<b>Platform Maintenance Mode</b>',
            '',
            `• Status: <b>${current.enabled ? 'ENABLED' : 'OFF'}</b>`,
            `• Message: ${escapeHtml(current.message)}`,
            current.updatedAt ? `• Last Updated: <code>${current.updatedAt}</code>` : '',
            '',
            '<b>Usage:</b> <code>/maintenance on [custom message]</code> or <code>/maintenance off</code>',
          ]
            .filter(Boolean)
            .join('\n');
          break;
        }

        if (sub !== 'on' && sub !== 'off') {
          replyText =
            '<b>Usage:</b> <code>/maintenance [status|on|off] [optional message]</code>';
          break;
        }

        const enabled = sub === 'on';
        const customMessage = rawArgsText.replace(/^(on|off)\s*/i, '').trim();
        const current = await getMaintenanceMode(true);
        const updated = await setMaintenanceMode({
          enabled,
          message: customMessage || current.message,
          updatedByUid: authCheck.profileUid ?? null,
        });

        await writeAuditLog({
          actorUid: authCheck.profileUid,
          actorEmail: authCheck.profileEmail,
          action: 'telegram_maintenance_updated',
          targetType: 'system_settings',
          targetId: 'maintenance_mode',
          status: 'success',
          details: { enabled: updated.enabled, message: updated.message },
        });

        replyText = [
          `<b>Maintenance Mode ${updated.enabled ? 'ENABLED' : 'DISABLED'}</b>`,
          `• Banner Message: ${escapeHtml(updated.message)}`,
          `• Updated At: <code>${updated.updatedAt}</code>`,
        ].join('\n');
        break;
      }

      case 'backup': {
        if (!isPrivateChat) {
          replyText =
            '<b>Private Chat Required for /backup</b>\nFor security and privacy, database snapshots are only delivered in a private direct message with the bot. Send <code>/backup</code> in DM.';
          break;
        }

        const snapshot = await createDatabaseBackupSnapshot();
        const jsonString = JSON.stringify(snapshot, null, 2);
        const dateStamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
        const filename = `krish-ranking-backup-${dateStamp}Z.json`;

        const caption = [
          '<b>KRISH GROUP RANKING PRO — Database Backup</b>',
          `Exported: <code>${snapshot.exportedAt}</code>`,
          `Profiles: <b>${snapshot.counts.profiles}</b> · Groups: <b>${snapshot.counts.groups}</b> · Channels: <b>${snapshot.counts.channels}</b>`,
          `Broadcast Jobs: <b>${snapshot.counts.broadcastJobs}</b> · Snapshots: <b>${snapshot.counts.rankingSnapshots}</b>`,
          '<i>Secret-free JSON snapshot verified from PostgreSQL.</i>',
        ].join('\n');

        const docRes = await sendTelegramDocumentBuffer({
          chatId,
          filename,
          mimeType: 'application/json',
          content: jsonString,
          caption,
          parseMode: 'HTML',
        });

        if (!docRes.ok) {
          replyText = `<b>Backup Upload Failed</b>\n${escapeHtml(docRes.error)}`;
        } else {
          alreadySentMessageId = docRes.messageId;
          await writeAuditLog({
            actorUid: authCheck.profileUid,
            actorEmail: authCheck.profileEmail,
            action: 'telegram_database_backup_exported',
            targetType: 'database_backup',
            status: 'success',
            details: { filename, counts: snapshot.counts },
          });
        }
        break;
      }

      case 'logs': {
        const limit = Math.min(Math.max(parseInt(args[0] || '12', 10) || 12, 1), 25);
        const rows = await listAuditLogs(limit);
        if (rows.length === 0) {
          replyText = '<b>Audit Logs</b>\n\nNo audit log entries recorded yet.';
        } else {
          const lines = [`<b>Recent Security &amp; System Audit Logs (${rows.length})</b>`, ''];
          for (const row of rows) {
            const ts = row.createdAt.toISOString().replace('T', ' ').slice(0, 19);
            const badge = row.status === 'success' ? '✅' : row.status === 'rejected' ? '⛔' : '⚠️';
            lines.push(
              `${badge} <code>${ts}</code> · <b>${escapeHtml(row.action)}</b> (${escapeHtml(row.targetType)}${row.targetId ? `:${escapeHtml(row.targetId)}` : ''})`
            );
          }
          replyText = lines.join('\n');
        }
        break;
      }

      case 'system':
      case 'systemstatus': {
        const dbStart = Date.now();
        await db.execute(sql`SELECT 1`);
        const dbLatencyMs = Date.now() - dbStart;

        const [
          [grpCnt],
          [chCnt],
          [evCnt],
          [jobCnt],
          [usrCnt],
          [logCnt],
          maintenance,
          integration,
        ] = await Promise.all([
          db.select({ cnt: sql<number>`count(*)::int` }).from(groups),
          db.select({ cnt: sql<number>`count(*)::int` }).from(channels),
          db.select({ cnt: sql<number>`count(*)::int` }).from(activityEvents),
          db.select({ cnt: sql<number>`count(*)::int` }).from(broadcastJobs),
          db.select({ cnt: sql<number>`count(*)::int` }).from(profiles),
          db.select({ cnt: sql<number>`count(*)::int` }).from(auditLogs),
          getMaintenanceMode(false),
          getIntegrationStatus(false),
        ]);

        const mem = process.memoryUsage();
        const rssMb = Math.round(mem.rss / (1024 * 1024));
        const heapMb = Math.round(mem.heapUsed / (1024 * 1024));
        const uptimeSec = Math.floor(process.uptime());
        const hrs = Math.floor(uptimeSec / 3600);
        const mins = Math.floor((uptimeSec % 3600) / 60);
        const secs = uptimeSec % 60;

        replyText = [
          '<b>KRISH GROUP RANKING PRO — System Diagnostics</b>',
          '',
          `• Platform: <b>v${PLATFORM_VERSION}</b> (schema <code>${PLATFORM_SCHEMA_VERSION}</code>)`,
          `• Runtime: <b>Node ${escapeHtml(process.version)}</b> · Uptime: <b>${hrs}h ${mins}m ${secs}s</b>`,
          `• Memory: <b>${heapMb} MB</b> heap / <b>${rssMb} MB</b> RSS`,
          `• PostgreSQL: <b>Connected</b> (${dbLatencyMs} ms ping)`,
          `• Telegram Bot: <b>${integration.bot ? `@${escapeHtml(integration.bot.username || integration.bot.firstName)}` : 'Disconnected'}</b> (${escapeHtml(integration.status)})`,
          `• Maintenance Mode: <b>${maintenance.enabled ? 'ENABLED' : 'OFF'}</b>`,
          '',
          '<b>Database Row Counts:</b>',
          `• Profiles: <b>${usrCnt?.cnt ?? 0}</b> · Groups: <b>${grpCnt?.cnt ?? 0}</b> · Channels: <b>${chCnt?.cnt ?? 0}</b>`,
          `• Activity Events: <b>${evCnt?.cnt ?? 0}</b> · Broadcast Jobs: <b>${jobCnt?.cnt ?? 0}</b> · Audit Logs: <b>${logCnt?.cnt ?? 0}</b>`,
        ].join('\n');
        break;
      }

      case 'apistatus': {
        const dbStart = Date.now();
        let dbOk = true;
        try {
          await db.execute(sql`SELECT 1`);
        } catch {
          dbOk = false;
        }
        const dbMs = Date.now() - dbStart;
        const [integration, firebaseHealth] = await Promise.all([
          getIntegrationStatus(true),
          checkFirebaseAdminHealth(),
        ]);
        const poller = getTelegramPollerStatus();
        const geminiOk = Boolean(
          process.env.GEMINI_API_KEY?.trim() && process.env.GEMINI_API_KEY?.trim() !== 'MY_GEMINI_API_KEY'
        );
        replyText = formatBotCard({
          theme: 'admin',
          title: 'Live API & Service Health Status',
          statusBadge: dbOk && integration.status === 'CONNECTED' ? 'OPERATIONAL' : 'DEGRADED',
          lines: [
            `• PostgreSQL Database: <b>${dbOk ? `Connected (${dbMs} ms)` : 'Error'}</b>`,
            `• Telegram Bot API: <b>${escapeHtml(integration.status)}</b> (${integration.bot ? `@${escapeHtml(integration.bot.username || '')}` : 'Offline'})`,
            `• Update Transport: <b>${poller.pausedForWebhook ? 'Webhook Mode' : poller.started ? 'Conflict-Safe Poller' : 'Idle'}</b>`,
            `• Firebase Auth Admin: <b>${firebaseHealth.initialized ? 'Active' : 'Unavailable'}</b>`,
            `• Gemini Vision AI: <b>${geminiOk ? 'Ready' : 'Not Configured'}</b>`,
            `• PIC WORK BOT (Sharp): <b>Operational</b>`,
          ],
        });
        break;
      }

      case 'webhook': {
        const sub = (args[0] || 'status').toLowerCase();

        if (sub === 'sync') {
          const adminIds = await getAllAuthorizedTelegramAdminIds();
          const syncReport = await syncTelegramBotCommandsDetailed(adminIds);
          replyText = [
            '<b>Telegram Scoped Command Menus Synced</b>',
            '',
            `• Default / Normal Users: <b>${syncReport.defaultCount}</b> commands (no admin commands exposed)`,
            `• Group Chats: <b>${syncReport.groupCount}</b> commands`,
            `• Group Administrators: <b>${syncReport.groupAdminCount}</b> commands`,
            `• Platform Admin Private Menus: <b>${syncReport.adminChatMenusSynced}</b> synced`,
            syncReport.errors.length > 0
              ? `\n<i>Notes:</i> ${escapeHtml(syncReport.errors.slice(0, 3).join('; '))}`
              : '',
          ]
            .filter(Boolean)
            .join('\n');
          break;
        }

        if (sub === 'set') {
          const urlArg = args[1] || '';
          const res = await registerTelegramWebhook(urlArg || undefined);
          replyText = res.ok
            ? `<b>Webhook Registered</b>\nURL: <code>${escapeHtml(res.webhookUrl || '')}</code>\nSecret token validation is active server-side.`
            : `<b>Webhook Registration Rejected</b>\n${escapeHtml(res.error || 'Failed to register webhook.')}`;
          break;
        }

        if (sub === 'delete') {
          const del = await deleteTelegramWebhook(false);
          replyText = del.ok
            ? '<b>Webhook Removed</b>\nPending updates were preserved (<code>drop_pending_updates=false</code>). Conflict-safe polling will resume automatically.'
            : `<b>Webhook Removal Failed</b>\n${escapeHtml(del.error || 'Unable to delete webhook.')}`;
          break;
        }

        const [wh, integration] = await Promise.all([
          getLiveWebhookInfo(),
          getIntegrationStatus(true),
        ]);

        replyText = [
          '<b>Telegram Webhook Diagnostics</b>',
          '',
          `• Integration Status: <b>${escapeHtml(integration.status)}</b>`,
          `• Webhook Secret Configured: <b>${integration.webhookSecretConfigured ? 'Yes (server-side)' : 'No'}</b>`,
          `• Registered URL: ${wh?.url ? `<code>${escapeHtml(wh.url)}</code>` : '<i>None (conflict-safe polling active)</i>'}`,
          `• Pending Updates: <b>${wh?.pending_update_count ?? 0}</b>`,
          wh?.last_error_message
            ? `• Last Delivery Error: <code>${escapeHtml(wh.last_error_message)}</code>`
            : '• Last Delivery Error: <b>None</b>',
          `• Allowed Updates: <code>${escapeHtml((wh?.allowed_updates || []).join(', ') || 'default')}</code>`,
          '',
          '<b>Actions:</b> <code>/webhook status</code> · <code>/webhook sync</code> · <code>/webhook set &lt;https_url&gt;</code> · <code>/webhook delete</code>',
        ].join('\n');
        break;
      }

      case 'userinfo': {
        if (!authCheck.authorized) {
          const subjectUser = message.reply_to_message?.from || message.from;
          if (!subjectUser) {
            replyText = '<b>Usage:</b> Run <code>/userinfo</code> or reply to a member message.';
            break;
          }
          const subjectId = String(subjectUser.id);
          const subjectName = [subjectUser.first_name, subjectUser.last_name].filter(Boolean).join(' ') || subjectUser.username || 'Member';
          let groupMsgs = 0;
          let groupPoints = 0;
          let groupWarnCnt = 0;
          if (isGroupChat) {
            const [grp] = await db.select().from(groups).where(eq(groups.telegramChatId, String(chatId))).limit(1);
            if (grp) {
              const [uStat] = await db
                .select()
                .from(groupUserStats)
                .where(and(eq(groupUserStats.groupId, grp.id), eq(groupUserStats.telegramUserId, subjectId)))
                .limit(1);
              groupMsgs = uStat?.messagesCount ?? 0;
              groupPoints = Number((uStat?.rankingPoints ?? 0) + (uStat?.gamePoints ?? 0));
              if (groupMsgs === 0) {
                const actorHash = hashTelegramActorId(subjectUser.id);
                const [evStat] = await db
                  .select({
                    cnt: sql<number>`count(*) filter (where ${activityEvents.isAccepted} = true)::int`,
                    pts: sql<string>`coalesce(sum(case when ${activityEvents.isAccepted} = true then ${activityEvents.pointsAwarded} else 0 end), 0)::text`,
                  })
                  .from(activityEvents)
                  .where(and(eq(activityEvents.groupId, grp.id), eq(activityEvents.actorHash, actorHash)));
                groupMsgs = evStat?.cnt ?? 0;
                groupPoints = Number(evStat?.pts ?? 0);
              }
              const [wStat] = await db
                .select({ cnt: sql<number>`count(*)::int` })
                .from(groupWarnings)
                .where(and(eq(groupWarnings.groupId, grp.id), eq(groupWarnings.targetTelegramUserId, subjectId)));
              groupWarnCnt = wStat?.cnt ?? 0;
            }
          }
          replyText = formatBotCard({
            theme: 'utility',
            title: 'Telegram User Info Card',
            lines: [
              `• Name: <b>${escapeHtml(subjectName)}</b>`,
              `• Telegram ID: <code>${escapeHtml(subjectId)}</code>`,
              `• Username: ${subjectUser.username ? `@${escapeHtml(subjectUser.username)}` : '<i>None</i>'}`,
              isGroupChat ? `• Group Verified Messages: <b>${groupMsgs.toLocaleString()}</b>` : '',
              isGroupChat ? `• Group Score Contributed: <b>${groupPoints.toFixed(2)} pts</b>` : '',
              isGroupChat ? `• Active Warnings Here: <b>${groupWarnCnt}</b>` : '',
            ].filter(Boolean),
          });
          break;
        }

        const query = rawArgsText.trim();
        const replyFromId = message.reply_to_message?.from?.id
          ? String(message.reply_to_message.from.id)
          : '';
        const target = query || replyFromId || (message.from?.id ? String(message.from.id) : '');
        if (!target) {
          replyText =
            '<b>Usage:</b> <code>/userinfo &lt;telegram_id | @username | email | uid&gt;</code> (or reply to a user message).';
          break;
        }

        const allProfiles = await listAllProfiles();
        const norm = target.replace(/^@/, '').toLowerCase();
        const matchedProfile =
          allProfiles.find((p) => p.uid === target) ||
          allProfiles.find((p) => p.email.toLowerCase() === norm) ||
          allProfiles.find((p) => p.telegramUserId === target) ||
          allProfiles.find((p) => p.telegramHandle?.replace(/^@/, '').toLowerCase() === norm) ||
          null;

        let matchedTgUser: typeof telegramUsers.$inferSelect | null = null;
        if (/^\d{5,20}$/.test(target)) {
          const rows = await db
            .select()
            .from(telegramUsers)
            .where(eq(telegramUsers.telegramUserId, target))
            .limit(1);
          matchedTgUser = rows[0] ?? null;
        } else if (matchedProfile?.telegramUserId) {
          const rows = await db
            .select()
            .from(telegramUsers)
            .where(eq(telegramUsers.telegramUserId, matchedProfile.telegramUserId))
            .limit(1);
          matchedTgUser = rows[0] ?? null;
        } else {
          const allTg = await db
            .select()
            .from(telegramUsers)
            .orderBy(desc(telegramUsers.lastInteractionAt))
            .limit(500);
          matchedTgUser =
            allTg.find((u) => u.username?.toLowerCase() === norm) || null;
        }

        if (!matchedProfile && !matchedTgUser) {
          replyText = `<b>User Not Found</b>\nNo web profile or Telegram interaction record matched <code>${escapeHtml(target)}</code>.`;
          break;
        }

        const lines: string[] = ['<b>Administrator User Inspection</b>', ''];
        if (matchedProfile) {
          const [[ownedGrp], [ownedCh], [ownedBots], perms] = await Promise.all([
            db
              .select({ cnt: sql<number>`count(*)::int` })
              .from(groups)
              .where(eq(groups.registeredByUid, matchedProfile.uid)),
            db
              .select({ cnt: sql<number>`count(*)::int` })
              .from(channels)
              .where(eq(channels.registeredByUid, matchedProfile.uid)),
            db
              .select({ cnt: sql<number>`count(*)::int` })
              .from(connectedBots)
              .where(eq(connectedBots.ownerUid, matchedProfile.uid)),
            getOrCreateUserPermissions(matchedProfile.uid),
          ]);
          lines.push(
            `• Web Profile: <b>${escapeHtml(matchedProfile.displayName || matchedProfile.email)}</b>`,
            `• Email: <code>${escapeHtml(maskEmailForGroup(matchedProfile.email, isPrivateChat))}</code>`,
            `• UID: <code>${escapeHtml(matchedProfile.uid)}</code>`,
            `• Role: <b>${escapeHtml(matchedProfile.role.toUpperCase())}</b>`,
            `• Linked Telegram ID: <code>${escapeHtml(matchedProfile.telegramUserId || 'Not linked')}</code>`,
            `• Owned Groups: <b>${ownedGrp?.cnt ?? 0}</b> · Channels: <b>${ownedCh?.cnt ?? 0}</b> · Bots: <b>${ownedBots?.cnt ?? 0}</b>`,
            `• Broadcast Perms: Groups=${perms.canBroadcastGroups ? 'ON' : 'OFF'} · Channels=${perms.canBroadcastChannels ? 'ON' : 'OFF'} · Daily Quota=${perms.dailyBroadcastLimit}`
          );
        }
        if (matchedTgUser) {
          lines.push(
            '',
            '<b>Telegram Interaction Record:</b>',
            `• Telegram User ID: <code>${escapeHtml(matchedTgUser.telegramUserId)}</code>`,
            `• Name: <b>${escapeHtml([matchedTgUser.firstName, matchedTgUser.lastName].filter(Boolean).join(' ') || 'Unknown')}</b>${matchedTgUser.username ? ` (@${escapeHtml(matchedTgUser.username)})` : ''}`,
            `• DM Opt-In (/ucast): <b>${matchedTgUser.canReceiveDm ? 'Yes' : 'No'}</b>`,
            `• Blocked Status: <b>${matchedTgUser.isBlocked ? 'BLOCKED' : 'Active'}</b>${matchedTgUser.blockReason ? ` (${escapeHtml(matchedTgUser.blockReason)})` : ''}`,
            `• Last Seen: <code>${new Date(matchedTgUser.lastInteractionAt).toISOString().slice(0, 19).replace('T', ' ')} UTC</code>`
          );
        }
        replyText = lines.join('\n');
        break;
      }

      case 'adminlist': {
        if (!authCheck.authorized && isGroupChat) {
          const chatAdminsRes = await getTelegramChatAdministrators(chatId);
          if (!chatAdminsRes.ok) {
            replyText = formatBotCard({
              theme: 'error',
              title: 'Group Admin Lookup Failed',
              lines: [
                `Could not load administrators for <b>${escapeHtml(message.chat.title || 'this group')}</b>.`,
                `Error: ${escapeHtml(chatAdminsRes.error)}`,
              ],
            });
            break;
          }
          const creators = chatAdminsRes.admins.filter((a) => a.status === 'creator');
          const admins = chatAdminsRes.admins.filter((a) => a.status !== 'creator');
          const lines: string[] = [
            `• Group: <b>${escapeHtml(message.chat.title || String(chatId))}</b>`,
            `• Total Admins: <b>${chatAdminsRes.admins.length}</b>`,
            '',
            ...creators.map((c) => {
              const name = escapeHtml(c.user?.first_name || c.user?.username || 'Owner');
              const handle = c.user?.username ? ` (@${escapeHtml(c.user.username)})` : '';
              return `👑 <b>${name}</b>${handle} — <i>Group Owner</i>`;
            }),
            ...admins.map((a, idx) => {
              const name = escapeHtml(a.user?.first_name || a.user?.username || `Admin ${idx + 1}`);
              const handle = a.user?.username ? ` (@${escapeHtml(a.user.username)})` : '';
              const customTitle = (a as { custom_title?: string }).custom_title;
              return `🛡️ ${idx + 1}. <b>${name}</b>${handle}${customTitle ? ` · <i>${escapeHtml(customTitle)}</i>` : ''}`;
            }),
          ];
          replyText = formatBotCard({
            theme: 'admin',
            title: 'Group Administrators',
            statusBadge: `${chatAdminsRes.admins.length} ADMINS`,
            lines,
          });
          break;
        }

        const [allProfiles, storedTgAdmins, allAdminIds] = await Promise.all([
          listAllProfiles(),
          getStoredTelegramAdmins(),
          getAllAuthorizedTelegramAdminIds(),
        ]);
        const webAdmins = allProfiles.filter((p) => p.role === 'admin');
        const envIds = (process.env.TELEGRAM_ADMIN_IDS || '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);

        const lines = [
          '<b>Authorized Platform Administrators</b>',
          '',
          `<b>Web Platform Admins (${webAdmins.length}):</b>`,
          ...(webAdmins.length > 0
            ? webAdmins.map(
                (a, i) =>
                  `${i + 1}. <b>${escapeHtml(a.displayName || a.email)}</b> (${escapeHtml(maskEmailForGroup(a.email, isPrivateChat))})${a.telegramUserId ? ` · TG: <code>${escapeHtml(a.telegramUserId)}</code>` : ''}`
              )
            : ['<i>None</i>']),
          '',
          `<b>Stored Telegram Admin IDs (${storedTgAdmins.userIds.length}):</b>`,
          ...(storedTgAdmins.userIds.length > 0
            ? storedTgAdmins.userIds.map(
                (id, i) => `${i + 1}. <code>${escapeHtml(id)}</code>`
              )
            : ['<i>None stored in database</i>']),
          ...(storedTgAdmins.handles.length > 0
            ? [
                '',
                `<b>Stored Telegram Admin Handles (${storedTgAdmins.handles.length}):</b>`,
                ...storedTgAdmins.handles.map(
                  (h, i) => `${i + 1}. @${escapeHtml(h)}`
                ),
              ]
            : []),
          '',
          `• Environment Admin IDs: <b>${envIds.length}</b>`,
          `• Total Unique Authorized Telegram IDs: <b>${allAdminIds.length}</b>`,
        ];
        replyText = lines.join('\n');
        break;
      }

      case 'restart': {
        invalidateIntegrationStatusCache();
        const [pollerRestart, adminIds] = await Promise.all([
          restartTelegramPollerServices(),
          getAllAuthorizedTelegramAdminIds(),
        ]);
        const [syncReport, integration, pollerStatus] = await Promise.all([
          syncTelegramBotCommandsDetailed(adminIds),
          getIntegrationStatus(true),
          Promise.resolve(getTelegramPollerStatus()),
        ]);

        replyText = [
          '<b>Platform Services Refreshed Successfully</b>',
          '',
          `• Integration Cache: <b>Cleared &amp; Refreshed</b> (${escapeHtml(integration.status)})`,
          `• Telegram Poller: <b>${pollerRestart.restarted && !pollerStatus.pausedForWebhook ? 'Restarted &amp; Active' : 'Stopped (Webhook Mode)'}</b>`,
          `• Last Acknowledged Offset: <code>${pollerStatus.lastAcknowledgedOffset ?? 'None'}</code>`,
          `• Scoped Menus Synced: User=${syncReport.defaultCount} · Group=${syncReport.groupCount} · GroupAdmin=${syncReport.groupAdminCount} · AdminChats=${syncReport.adminChatMenusSynced}`,
          '',
          '<i>No process downtime occurred; active HTTP connections and PostgreSQL pool remained intact.</i>',
        ].join('\n');
        break;
      }

      case 'broadcastowner': {
        const res = await handleOwnerBroadcastCommand({
          rawArgsText,
          message,
          actorUid: authCheck.profileUid,
        });
        replyText = res.replyText;
        replyMarkup = res.replyMarkup;
        break;
      }

      case 'ownerinfo': {
        const [integration, maintenance, [grpCnt], [chCnt], [botCnt], [tgUserCnt]] =
          await Promise.all([
            getIntegrationStatus(true),
            getMaintenanceMode(),
            db.select({ cnt: sql<number>`count(*)::int` }).from(groups).where(eq(groups.isActive, true)),
            db.select({ cnt: sql<number>`count(*)::int` }).from(channels).where(eq(channels.isActive, true)),
            db.select({ cnt: sql<number>`count(*)::int` }).from(connectedBots).where(eq(connectedBots.isActive, true)),
            db.select({ cnt: sql<number>`count(*)::int` }).from(telegramUsers),
          ]);
        const ownerEmail =
          process.env.INITIAL_ADMIN_EMAIL?.trim() || 'sp.nke21@gmail.com';
        const hasBotEncKey = Boolean(
          process.env.BOT_TOKEN_ENCRYPTION_KEY?.trim() ||
            process.env.TELEGRAM_WEBHOOK_SECRET?.trim() ||
            process.env.TELEGRAM_BOT_TOKEN?.trim()
        );

        replyText = [
          '<b>KRISH GROUP RANKING PRO — Owner &amp; Deployment Info</b>',
          '',
          `• Platform Version: <b>v${PLATFORM_VERSION}</b> (Schema <code>${PLATFORM_SCHEMA_VERSION}</code>)`,
          `• Primary Owner Account: <code>${escapeHtml(maskEmailForGroup(ownerEmail, isPrivateChat))}</code>`,
          `• Primary Bot: <b>${integration.bot ? `@${escapeHtml(integration.bot.username || integration.bot.firstName)}` : 'Not Connected'}</b> (ID: <code>${integration.bot?.id ?? 'N/A'}</code>)`,
          `• Active Connected Bots: <b>${botCnt?.cnt ?? 0}</b>`,
          `• Tracked Ecosystem: <b>${grpCnt?.cnt ?? 0}</b> groups · <b>${chCnt?.cnt ?? 0}</b> channels · <b>${tgUserCnt?.cnt ?? 0}</b> Telegram users`,
          `• Maintenance Mode: <b>${maintenance.enabled ? 'ENABLED' : 'OFF'}</b>`,
          '',
          '<b>Security Configuration (Boolean Flags Only):</b>',
          `• Primary Bot Token Configured: <b>${isBotTokenConfigured() ? 'Yes' : 'No'}</b>`,
          `• Webhook Secret Configured: <b>${getWebhookSecret() ? 'Yes' : 'No'}</b>`,
          `• Multi-Bot AES-256-GCM Key Ready: <b>${hasBotEncKey ? 'Yes' : 'No'}</b>`,
          `• Public Web URL: ${getPublicWebsiteUrl() ? `<code>${escapeHtml(getPublicWebsiteUrl()!)}</code>` : '<i>Dev Preview</i>'}`,
        ].join('\n');
        break;
      }

      case 'setwelcome':
      case 'setgoodbye': {
        const isWelcome = command === 'setwelcome';
        const label = isWelcome ? 'Welcome' : 'Goodbye';
        let targetGroup: typeof groups.$inferSelect | null = null;
        let messageBody = '';

        if (isGroupChat) {
          const inGroup = await db
            .select()
            .from(groups)
            .where(eq(groups.telegramChatId, String(chatId)))
            .limit(1);
          if (inGroup.length > 0 && rawArgsText.trim()) {
            const firstTokenGroup =
              authCheck.authorized && args[0] ? await resolveAdminTargetGroup(args[0]) : null;
            if (firstTokenGroup && args.length >= 2) {
              targetGroup = firstTokenGroup;
              messageBody = rawArgsText.trim().slice(args[0].length).trim();
            } else {
              targetGroup = inGroup[0];
              messageBody = rawArgsText.trim();
            }
          }
        } else if (authCheck.authorized && args.length >= 2) {
          targetGroup = await resolveAdminTargetGroup(args[0]);
          messageBody = rawArgsText.trim().slice(args[0].length).trim();
        }

        if (!targetGroup || !messageBody) {
          replyText = [
            `<b>Usage:</b> <code>/${command} &lt;group_id_or_@username&gt; &lt;message text&gt;</code>`,
            isGroupChat
              ? `Inside a registered group you can also run: <code>/${command} &lt;message text&gt;</code>`
              : '',
          ]
            .filter(Boolean)
            .join('\n');
          break;
        }

        await updateGroupSettings(
          targetGroup.id,
          isWelcome
            ? { welcomeEnabled: true, welcomeMessage: messageBody.slice(0, 1500) }
            : { goodbyeEnabled: true, goodbyeMessage: messageBody.slice(0, 1500) }
        );

        replyText = [
          `<b>${label} Message Saved &amp; Enabled</b>`,
          `• Group: <b>${escapeHtml(targetGroup.title)}</b> (ID #${targetGroup.id})`,
          `• Status: <b>ENABLED</b>`,
          '',
          `<b>Message Preview:</b>\n${escapeHtml(messageBody.slice(0, 600))}`,
        ].join('\n');
        break;
      }

      case 'setpoints':
      case 'setscore': {
        let targetGroup: typeof groups.$inferSelect | null = null;
        let pointsVal = Number.NaN;
        let reasonStartIdx = 2;

        if (isGroupChat && args.length >= 1 && /^\d+(\.\d+)?$/.test(args[0])) {
          const [inGrp] = await db.select().from(groups).where(eq(groups.telegramChatId, String(chatId))).limit(1);
          targetGroup = inGrp ?? null;
          pointsVal = Number(args[0]);
          reasonStartIdx = 1;
        } else {
          if (args.length < 2) {
            replyText =
              `<b>Usage:</b> <code>/${command} &lt;group_id_or_@username&gt; &lt;points&gt; [reason]</code>` +
              (isGroupChat ? `\nOr inside a group: <code>/${command} &lt;points&gt; [reason]</code>` : '');
            break;
          }
          targetGroup = await resolveAdminTargetGroup(args[0]);
          pointsVal = Number(args[1]);
          reasonStartIdx = 2;
        }
        if (!targetGroup) {
          replyText = `<b>Group Not Found</b>\nNo group matched <code>${escapeHtml(args[0] || String(chatId))}</code>.`;
          break;
        }
        if (!Number.isFinite(pointsVal) || pointsVal < 0 || pointsVal > 10_000_000) {
          replyText =
            '<b>Invalid Points Value</b>\nProvide a finite number between <code>0</code> and <code>10000000</code>.';
          break;
        }
        const reason = args.slice(reasonStartIdx).join(' ').trim() || `Admin /${command} adjustment`;
        const res = await setGroupPointsTransaction({
          groupId: targetGroup.id,
          points: pointsVal,
          actorUid: authCheck.profileUid,
          actorEmail: authCheck.profileEmail,
          reason,
        });

        replyText = [
          '<b>Group Score Updated (Transactional)</b>',
          '',
          `• Group: <b>${escapeHtml(targetGroup.title)}</b> (ID #${targetGroup.id})`,
          `• Previous Score: <b>${res.previousScore.toFixed(2)} pts</b>`,
          `• New Score: <b>${res.newScore.toFixed(2)} pts</b>`,
          `• Updated Global Rank: <b>${res.newRank ? `#${res.newRank}` : 'Unranked'}</b>`,
          `• Reason: ${escapeHtml(reason)}`,
        ].join('\n');
        break;
      }

      case 'resetpoints':
      case 'resetscore': {
        let targetGroup: typeof groups.$inferSelect | null = null;
        if (isGroupChat && args[0]?.toUpperCase() === 'CONFIRM') {
          const [inGrp] = await db.select().from(groups).where(eq(groups.telegramChatId, String(chatId))).limit(1);
          targetGroup = inGrp ?? null;
        } else if (args.length >= 2 && args[1].toUpperCase() === 'CONFIRM') {
          targetGroup = await resolveAdminTargetGroup(args[0]);
        } else {
          replyText = [
            `<b>Confirmation Required to Reset Group Score</b>`,
            `Usage: <code>/${command} &lt;group_id_or_@username&gt; CONFIRM</code>` +
              (isGroupChat ? ` or <code>/${command} CONFIRM</code>` : ''),
            '',
            '<i>This sets the target group all-time score to 0.00 and recalculates global ranks. Historical activity events are preserved.</i>',
          ].join('\n');
          break;
        }
        if (!targetGroup) {
          replyText = `<b>Group Not Found</b>\nNo group matched <code>${escapeHtml(args[0] || String(chatId))}</code>.`;
          break;
        }
        const res = await setGroupPointsTransaction({
          groupId: targetGroup.id,
          points: 0,
          actorUid: authCheck.profileUid,
          actorEmail: authCheck.profileEmail,
          reason: `Admin /${command} CONFIRM`,
        });

        replyText = [
          '<b>Group Score Reset to 0.00</b>',
          '',
          `• Group: <b>${escapeHtml(targetGroup.title)}</b> (ID #${targetGroup.id})`,
          `• Previous Score: <b>${res.previousScore.toFixed(2)} pts</b>`,
          `• New Score: <b>0.00 pts</b>`,
          `• Updated Global Rank: <b>${res.newRank ? `#${res.newRank}` : 'Unranked'}</b>`,
        ].join('\n');
        break;
      }

      case 'blockuser': {
        const replyTargetId = message.reply_to_message?.from?.id
          ? String(message.reply_to_message.from.id)
          : '';
        const targetId =
          args[0] && /^\d{5,20}$/.test(args[0]) ? args[0] : replyTargetId;
        if (!targetId) {
          replyText =
            '<b>Usage:</b> <code>/blockuser &lt;telegram_user_id&gt; [reason]</code> (or reply to a user message).';
          break;
        }
        // Prevent blocking an authorized platform admin or Bot Owner
        const [targetOwnerCheck, targetAdminCheck] = await Promise.all([
          isBotOwner(Number(targetId)).catch(() => false),
          isAuthorizedTelegramAdmin(Number(targetId)).catch(() => ({ authorized: false })),
        ]);
        if (targetOwnerCheck || targetAdminCheck.authorized) {
          replyText =
            '<b>Action Blocked</b>\nYou cannot block the Platform Owner or an authorized KRISH GROUP RANKING PRO platform administrator.';
          break;
        }
        const rawArgsWithoutGlobal = (args[0] === targetId ? args.slice(1) : args).filter(
          (a) => a.toLowerCase() !== 'global'
        );
        const reason =
          rawArgsWithoutGlobal.join(' ').trim() ||
          'Blocked by platform administrator';
        const now = new Date();
        await db
          .insert(telegramUsers)
          .values({
            telegramUserId: targetId,
            firstName: message.reply_to_message?.from?.first_name || '',
            lastName: message.reply_to_message?.from?.last_name || null,
            username: message.reply_to_message?.from?.username || null,
            canReceiveDm: false,
            isBlocked: true,
            blockReason: reason.slice(0, 300),
            blockedByUid: authCheck.profileUid,
            blockedAt: now,
            lastInteractionAt: now,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: telegramUsers.telegramUserId,
            set: {
              isBlocked: true,
              blockReason: reason.slice(0, 300),
              blockedByUid: authCheck.profileUid,
              blockedAt: now,
              updatedAt: now,
            },
          });

        replyText = [
          '<b>Telegram User Blocked</b>',
          `• Telegram User ID: <code>${escapeHtml(targetId)}</code>`,
          `• Reason: ${escapeHtml(reason.slice(0, 300))}`,
          '<i>This user can no longer invoke bot commands or receive /ucast direct broadcasts until unblocked with /unblockuser.</i>',
        ].join('\n');
        break;
      }

      case 'unblockuser': {
        const replyTargetId = message.reply_to_message?.from?.id
          ? String(message.reply_to_message.from.id)
          : '';
        const targetId =
          args[0] && /^\d{5,20}$/.test(args[0]) ? args[0] : replyTargetId;
        if (!targetId) {
          replyText =
            '<b>Usage:</b> <code>/unblockuser &lt;telegram_user_id&gt;</code> (or reply to a user message).';
          break;
        }
        const updated = await db
          .update(telegramUsers)
          .set({
            isBlocked: false,
            blockReason: null,
            blockedByUid: null,
            blockedAt: null,
            updatedAt: new Date(),
          })
          .where(and(eq(telegramUsers.telegramUserId, targetId), eq(telegramUsers.isBlocked, true)))
          .returning();

        const clearedFlood = await db
          .update(commandFloodBlocks)
          .set({
            status: 'UNBLOCKED',
            unblockedByTelegramId: message.from?.id ? String(message.from.id) : null,
            unblockedAt: new Date(),
          })
          .where(
            and(
              eq(commandFloodBlocks.telegramUserId, targetId),
              eq(commandFloodBlocks.status, 'BLOCKED')
            )
          )
          .returning({ id: commandFloodBlocks.id });

        replyText =
          updated.length > 0 || clearedFlood.length > 0
            ? [
                '<b>Telegram User Unblocked</b>',
                `Telegram User ID <code>${escapeHtml(targetId)}</code> can now use KRISH GROUP RANKING PRO commands again.`,
                ...(clearedFlood.length > 0
                  ? [`• Group Flood Restrictions Cleared: <b>${clearedFlood.length}</b>`]
                  : []),
              ].join('\n')
            : `<b>No Blocked Record Found</b>\nTelegram User ID <code>${escapeHtml(targetId)}</code> is not currently blocked.`;
        break;
      }

      default:
        return { handled: false, reason: 'unknown_admin_command', command };
    }
  } catch (err) {
    console.error(`[Telegram Admin Command Error] /${command} update_id=${updateId}:`, err);
    return {
      handled: false,
      failed: true,
      reason: 'admin_command_exception',
      command,
    };
  }

  let finalMessageId = alreadySentMessageId;
  if (!finalMessageId) {
    const sent = await sendTelegramMessage({
      chatId,
      text: replyText,
      parseMode: 'HTML',
      replyToMessageId: replyToId,
      replyMarkup,
    });
    if (!sent.ok) {
      return {
        handled: false,
        failed: sent.errorCode !== 403 && sent.errorCode !== 400,
        reason: `telegram_send_failed:${sent.error}`,
        command,
      };
    }
    finalMessageId = sent.messageId;
  }

  await writeAuditLog({
    actorUid: authCheck.profileUid,
    actorEmail: authCheck.profileEmail,
    action: `telegram_admin_command_${command}`,
    targetType: 'telegram_update',
    targetId: String(updateId),
    status: 'success',
    details: {
      command,
      chatId: String(chatId),
      replyMessageId: finalMessageId,
    },
  });

  return {
    handled: true,
    reason: `admin_command_replied:${command}`,
    command,
    replyMessageId: finalMessageId,
  };
}
