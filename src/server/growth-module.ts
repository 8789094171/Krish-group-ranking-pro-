import express from 'express';
import { desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { auditLogs, groups } from '../db/schema.ts';
import { writeAuditLog } from '../db/users.ts';
import { requireAdmin, requireAuth, type AuthRequest } from '../middleware/auth.ts';
import { getActiveBotContext } from './bot-context.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import { getTelegramActorContext } from './broadcast.ts';
import {
  getIntegrationStatus,
  getPublicWebsiteUrl,
  getVerifiedBotInfo,
  sendTelegramMessage,
} from './telegram.ts';

export const OFFICIAL_BOT_USERNAME = 'cchatfightbot';
export const OFFICIAL_INVITE_URL = `https://t.me/${OFFICIAL_BOT_USERNAME}?startgroup=true`;

export const GROWTH_COMMAND_NAMES: ReadonlySet<string> = new Set([
  'invite',
  'growthstats',
]);

export function resolveSafeBotUsername(botUsername?: string | null): string {
  const cleaned = (botUsername || '').trim().replace(/^@/, '');
  if (/^[a-zA-Z0-9_]{3,64}$/.test(cleaned)) {
    return cleaned;
  }
  return OFFICIAL_BOT_USERNAME;
}

export function getBotInviteUrl(botUsername?: string | null): string {
  const activeCtx = getActiveBotContext();
  if (activeCtx?.isClone && activeCtx.username && /^[a-zA-Z0-9_]{3,64}$/.test(activeCtx.username)) {
    return `https://t.me/${activeCtx.username}?startgroup=true`;
  }
  return `https://t.me/${resolveSafeBotUsername(botUsername)}?startgroup=true`;
}

export function buildAddToGroupInlineKeyboard(botUsername?: string | null) {
  const safeUsername = resolveSafeBotUsername(botUsername);
  const inviteUrl = getBotInviteUrl(safeUsername);
  const webUrl = getPublicWebsiteUrl();
  const rows: Array<Array<Record<string, string>>> = [
    [
      {
        text: `Add @${safeUsername} to a Group`,
        url: inviteUrl,
      },
    ],
  ];

  if (webUrl) {
    rows.push([
      {
        text: 'Open Growth Center',
        url: `${webUrl.replace(/\/+$/, '')}/growth-center`,
      },
    ]);
  }

  return { inline_keyboard: rows };
}

export interface GrowthCommandInput {
  updateId: number;
  command: string;
  args: string[];
  message: {
    message_id: number;
    chat: { id: number; type: string; title?: string; username?: string };
    from?: { id: number; is_bot?: boolean; first_name?: string; username?: string };
  };
}

export async function handleGrowthBotCommand(input: GrowthCommandInput): Promise<{
  handled: boolean;
  failed?: boolean;
  reason: string;
  command: string;
  replyMessageId?: number;
}> {
  const { command, message, updateId } = input;
  const chatId = message.chat.id;
  const activeCtx = getActiveBotContext();
  const verifiedBot = activeCtx?.isClone
    ? { username: activeCtx.username }
    : await getVerifiedBotInfo(false).catch(() => null);
  const safeUsername = resolveSafeBotUsername(verifiedBot?.username || OFFICIAL_BOT_USERNAME);
  const inviteUrl = getBotInviteUrl(safeUsername);

  let replyText = '';
  let replyMarkup: Record<string, unknown> = buildAddToGroupInlineKeyboard(safeUsername);

  try {
    if (command === 'invite') {
      replyText = [
        '<b>KRISH GROUP RANKING PRO — Add to Group</b>',
        '',
        'Bring <b>KRISH GROUP RANKING PRO</b> to your Telegram group. Add the bot, configure the required permissions and start using its available features.',
        '',
        `<b>Invitation Link:</b> ${escapeHtml(inviteUrl)}`,
        '',
        '<b>How to add the bot:</b>',
        `1. Tap <b>Add @${escapeHtml(safeUsername)} to a Group</b> below.`,
        '2. Select a Telegram group where you are an <b>Administrator</b> and approve adding the bot.',
        '3. Promote the bot to <b>Administrator</b> so Telegram delivers group commands, member updates, and ranking events.',
        '',
        '<i>Groups are counted as verified only after Telegram confirms live bot membership.</i>',
      ].join('\n');
    } else if (command === 'growthstats') {
      const actor = await getTelegramActorContext(message.from?.id, message.from?.username);
      if (!actor.isAdmin) {
        replyText = [
          '<b>Administrator Access Required</b>',
          '',
          '<code>/growthstats</code> is restricted to authorized platform administrators.',
          'Use <code>/invite</code> to get the official Add-to-Group link, or <code>/groups</code> to view verified groups.',
        ].join('\n');

        await writeAuditLog({
          actorUid: actor.profileUid,
          actorEmail: actor.profileEmail,
          action: 'telegram_growthstats_denied',
          targetType: 'telegram_bot',
          targetId: String(message.from?.id ?? 'unknown'),
          status: 'rejected',
          details: { updateId, chatId },
        });
      } else {
        const [allGroupRows, recentEvents, integration] = await Promise.all([
          db
            .select({
              id: groups.id,
              telegramChatId: groups.telegramChatId,
              title: groups.title,
              username: groups.username,
              memberCount: groups.memberCount,
              botStatus: groups.botStatus,
              isActive: groups.isActive,
              isVerified: groups.isVerified,
              createdAt: groups.createdAt,
            })
            .from(groups)
            .orderBy(desc(groups.createdAt)),
          db
            .select({
              action: auditLogs.action,
              createdAt: auditLogs.createdAt,
            })
            .from(auditLogs)
            .where(
              inArray(auditLogs.action, [
                'telegram_group_added',
                'telegram_group_removed',
                'group_auto_registered',
              ])
            )
            .orderBy(desc(auditLogs.createdAt))
            .limit(50),
          getIntegrationStatus(false),
        ]);

        const activeGroups = allGroupRows.filter((g) => g.isActive && g.isVerified);
        const inactiveGroups = allGroupRows.filter((g) => !g.isActive);
        const adminGroups = activeGroups.filter(
          (g) => g.botStatus === 'administrator' || g.botStatus === 'creator'
        );
        const memberGroups = activeGroups.length - adminGroups.length;
        const totalMembers = activeGroups.reduce((sum, g) => sum + (g.memberCount || 0), 0);
        const addedEvents = recentEvents.filter(
          (e) => e.action === 'telegram_group_added' || e.action === 'group_auto_registered'
        ).length;
        const removedEvents = recentEvents.filter(
          (e) => e.action === 'telegram_group_removed'
        ).length;

        const lines = [
          '<b>KRISH GROUP RANKING PRO — Verified Growth Statistics</b>',
          '',
          `• Active Verified Groups: <b>${activeGroups.length.toLocaleString()}</b>`,
          `• Admin-Permitted Groups: <b>${adminGroups.length.toLocaleString()}</b>`,
          `• Standard Member Groups: <b>${memberGroups.toLocaleString()}</b>`,
          `• Removed / Inactive Groups: <b>${inactiveGroups.length.toLocaleString()}</b>`,
          `• Total Verified Members: <b>${totalMembers.toLocaleString()}</b>`,
          `• Recorded Membership Events: <b>+${addedEvents}</b> added · <b>-${removedEvents}</b> removed`,
          `• Webhook Status: <b>${integration.webhookConnected ? 'Connected' : 'Polling / Not Set'}</b>${integration.webhook?.pendingUpdateCount ? ` (${integration.webhook.pendingUpdateCount} pending)` : ''}`,
        ];

        if (activeGroups.length > 0) {
          lines.push('', '<b>Recent Verified Additions:</b>');
          for (const g of activeGroups.slice(0, 5)) {
            const uname = g.username ? ` (@${escapeHtml(g.username)})` : '';
            lines.push(
              `• <b>${escapeHtml(g.title)}</b>${uname} — ${g.memberCount.toLocaleString()} members · ${escapeHtml(g.botStatus)}`
            );
          }
        } else {
          lines.push('', '<i>No verified groups confirmed by Telegram yet.</i>');
        }

        replyText = lines.join('\n');
      }
    }

    const sendRes = await sendTelegramMessage({
      chatId,
      text: replyText,
      replyToMessageId: message.message_id,
      replyMarkup,
    });

    if (!sendRes.ok) {
      return {
        handled: false,
        failed: true,
        reason: `growth_cmd_send_failed:${sendRes.error || 'unknown'}`,
        command,
      };
    }

    return {
      handled: true,
      reason: `growth_command:${command}`,
      command,
      replyMessageId: sendRes.messageId,
    };
  } catch (error) {
    console.error(`[Growth Module] Error handling /${command}:`, error);
    return {
      handled: false,
      failed: true,
      reason: `growth_cmd_exception:${error instanceof Error ? error.message : String(error)}`,
      command,
    };
  }
}

export function registerGrowthRoutes(app: express.Express): void {
  // Public Growth Center overview — strictly real PostgreSQL & Telegram Bot API state, zero secrets
  app.get('/api/growth/overview', async (_req, res) => {
    try {
      const [allGroupRows, membershipLogs, integration] = await Promise.all([
        db
          .select({
            id: groups.id,
            title: groups.title,
            username: groups.username,
            chatType: groups.chatType,
            memberCount: groups.memberCount,
            botStatus: groups.botStatus,
            isActive: groups.isActive,
            isVerified: groups.isVerified,
            allTimeRank: groups.allTimeRank,
            createdAt: groups.createdAt,
            lastSyncedAt: groups.lastSyncedAt,
            updatedAt: groups.updatedAt,
          })
          .from(groups)
          .orderBy(desc(groups.createdAt)),
        db
          .select({
            id: auditLogs.id,
            action: auditLogs.action,
            status: auditLogs.status,
            details: auditLogs.details,
            createdAt: auditLogs.createdAt,
          })
          .from(auditLogs)
          .where(
            inArray(auditLogs.action, [
              'telegram_group_added',
              'telegram_group_removed',
              'telegram_group_status_changed',
              'group_auto_registered',
              'group_registered',
            ])
          )
          .orderBy(desc(auditLogs.createdAt))
          .limit(15),
        getIntegrationStatus(false),
      ]);

      const activeGroups = allGroupRows.filter((g) => g.isActive && g.isVerified);
      const removedOrInactiveGroups = allGroupRows.filter((g) => !g.isActive);
      const adminGroups = activeGroups.filter(
        (g) => g.botStatus === 'administrator' || g.botStatus === 'creator'
      );
      const memberGroups = activeGroups.length - adminGroups.length;
      const totalVerifiedMembers = activeGroups.reduce((sum, g) => sum + (g.memberCount || 0), 0);

      const safeUsername = resolveSafeBotUsername(integration.bot?.username || OFFICIAL_BOT_USERNAME);
      const inviteUrl = `https://t.me/${OFFICIAL_BOT_USERNAME}?startgroup=true`;

      // Sanitize audit details so zero private IDs or PII leak to public callers
      const recentMembershipEvents = membershipLogs.map((log) => {
        const d = (log.details && typeof log.details === 'object'
          ? log.details
          : {}) as Record<string, unknown>;
        return {
          id: log.id,
          action: log.action,
          title: typeof d.title === 'string' ? d.title : 'Telegram Group',
          oldStatus: typeof d.oldStatus === 'string' ? d.oldStatus : null,
          newStatus:
            typeof d.newStatus === 'string'
              ? d.newStatus
              : typeof d.botStatus === 'string'
                ? d.botStatus
                : null,
          memberCount: typeof d.memberCount === 'number' ? d.memberCount : null,
          createdAt: log.createdAt,
        };
      });

      res.json({
        ok: true,
        botUsername: OFFICIAL_BOT_USERNAME,
        liveVerifiedBotUsername: integration.botConnected ? safeUsername : null,
        inviteUrl,
        verifiedCounts: {
          totalRecordedGroups: allGroupRows.length,
          totalVerifiedGroups: activeGroups.length,
          adminGroups: adminGroups.length,
          memberGroups,
          removedOrInactiveGroups: removedOrInactiveGroups.length,
          totalVerifiedMembers,
        },
        recentAdditions: activeGroups.slice(0, 10).map((g) => ({
          id: g.id,
          title: g.title,
          username: g.username,
          chatType: g.chatType,
          memberCount: g.memberCount,
          botStatus: g.botStatus,
          rank: g.allTimeRank,
          addedAt: g.createdAt,
          lastSyncedAt: g.lastSyncedAt,
        })),
        recentMembershipEvents,
        webhookHealth: {
          botConnected: integration.botConnected,
          webhookConnected: integration.webhookConnected,
          pendingUpdateCount: integration.webhook?.pendingUpdateCount ?? 0,
          lastWebhookError: integration.webhook?.lastErrorMessage ?? null,
          reason: integration.reason,
        },
      });
    } catch (error) {
      console.error('[Growth API] Failed to load /api/growth/overview:', error);
      res.status(500).json({ error: 'Unable to load verified Growth Center statistics.' });
    }
  });

  // Admin Growth Statistics & Firestore Sync Payload (strictly admin-protected)
  app.get('/api/growth/admin-stats', requireAuth, requireAdmin, async (_req: AuthRequest, res) => {
    try {
      const [allGroups, membershipCounts] = await Promise.all([
        db
          .select({
            id: groups.id,
            telegramChatId: groups.telegramChatId,
            title: groups.title,
            username: groups.username,
            chatType: groups.chatType,
            memberCount: groups.memberCount,
            botStatus: groups.botStatus,
            isActive: groups.isActive,
            isVerified: groups.isVerified,
            createdAt: groups.createdAt,
            updatedAt: groups.updatedAt,
            lastSyncedAt: groups.lastSyncedAt,
          })
          .from(groups)
          .orderBy(desc(groups.createdAt)),
        db
          .select({
            action: auditLogs.action,
            cnt: sql<number>`count(*)::int`,
          })
          .from(auditLogs)
          .where(
            inArray(auditLogs.action, [
              'telegram_group_added',
              'telegram_group_removed',
              'telegram_group_status_changed',
              'group_auto_registered',
            ])
          )
          .groupBy(auditLogs.action),
      ]);

      res.json({
        ok: true,
        groups: allGroups,
        membershipEventTotals: membershipCounts.reduce<Record<string, number>>((acc, row) => {
          acc[row.action] = row.cnt;
          return acc;
        }, {}),
      });
    } catch (error) {
      console.error('[Growth API] Failed to load /api/growth/admin-stats:', error);
      res.status(500).json({ error: 'Unable to load admin growth statistics.' });
    }
  });
}
