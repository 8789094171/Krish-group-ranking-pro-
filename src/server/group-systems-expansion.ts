/**
 * KRISH GROUP RANKING PRO — Additional Group Systems, Translation, QR Code & Utilities
 * Implements all 34 expansion bot commands and /api/group-systems/* REST endpoints:
 * - Welcome & Goodbye Manager
 * - Rules Manager & Rule Acceptance
 * - Group Event Logs
 * - Moderation Reports & Resolution
 * - Command Activity Logs & Analytics
 * - Group Configuration (Timezone, Welcome Card, Reset)
 * - Reminder System (tg_scheduled_tasks)
 * - Translation Tools
 * - QR Code Generator (PNG + SVG via qrcode)
 * - Cryptographic & Color Utility Tools (base64, hash, passgen, colorhex, calc)
 */

import crypto from 'crypto';
import type { Express } from 'express';
import { and, desc, eq, sql } from 'drizzle-orm';
import QRCode from 'qrcode';
import sharp from 'sharp';
import { z } from 'zod';
import { db } from '../db/index.ts';
import {
  commandActivityLogs,
  groupEventLogs,
  groupReports,
  groups,
  groupSettings,
  moderationLogs,
  tgGroupSecurityConfig,
  tgScheduledTasks,
} from '../db/schema.ts';
import { optionalAuth, requireAuth, type AuthRequest } from '../middleware/auth.ts';
import { canManageGroupSettings } from './bot-commands.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import { formatBotCard } from './bot-reply-formatter.ts';
import type { BroadcastCommandMessage } from './broadcast-commands.ts';
import { getOrCreateGroupSettings, updateGroupSettings } from './platform.ts';
import { createRateLimiter } from './platform-routes.ts';
import { sendTelegramMessage, sendTelegramPhoto, verifyAndFetchTelegramGroup } from './telegram.ts';
import {
  buildTranslationTargetKeyboard,
  extractTranslateTargetAndText,
  formatKawaiiTranslationError,
  formatKawaiiTranslationMessage,
  resolveTranslationLangCode,
  translateTextSmart,
} from './translate-helper.ts';
import { safeEvaluateMath } from './utility-calc.ts';

export const EXPANSION_COMMAND_NAMES = new Set<string>([
  'welcomeon',
  'welcomeoff',
  'goodbyeon',
  'goodbyeoff',
  'clearrules',
  'rulesstatus',
  'acceptrules',
  'groupevents',
  'eventstats',
  'clearevents',
  'modreport',
  'modreports',
  'resolvemod',
  'modsummary',
  'cmdlogs',
  'cmdstats',
  'mycmdlogs',
  'groupconfig',
  'settimezone',
  'setwelcomeimg',
  'resetconfig',
  'remind',
  'delremind',
  'clearreminders',
  'trlang',
  'detectlang',
  'trcard',
  'qr',
  'qrcode',
  'qrstyle',
  'qrgroup',
  'base64',
  'hash',
  'passgen',
  'colorhex',
]);

export type QrTheme = 'gold' | 'purple' | 'dark' | 'classic';

function getQrColors(theme: QrTheme): { dark: string; light: string; label: string } {
  switch (theme) {
    case 'gold':
      return { dark: '#F5C451', light: '#07050F', label: 'Royal Gold' };
    case 'purple':
      return { dark: '#C084FC', light: '#0A0618', label: 'Neon Purple' };
    case 'dark':
      return { dark: '#F8FAFC', light: '#0B0B14', label: 'Obsidian' };
    case 'classic':
    default:
      return { dark: '#09090F', light: '#FFFFFF', label: 'Classic Crisp' };
  }
}

export async function generateStyledQrCode(params: {
  text: string;
  theme?: QrTheme;
  size?: number;
}): Promise<{ pngBuffer: Buffer; svg: string; themeLabel: string }> {
  const cleanText = params.text.trim().slice(0, 1024);
  if (!cleanText) {
    throw new Error('QR code content cannot be empty.');
  }
  const theme = params.theme || 'gold';
  const colors = getQrColors(theme);
  const width = Math.max(240, Math.min(1024, Math.round(params.size || 512)));

  const [pngBuffer, svg] = await Promise.all([
    QRCode.toBuffer(cleanText, {
      type: 'png',
      width,
      margin: 2,
      errorCorrectionLevel: 'M',
      color: { dark: colors.dark, light: colors.light },
    }),
    QRCode.toString(cleanText, {
      type: 'svg',
      width,
      margin: 2,
      errorCorrectionLevel: 'M',
      color: { dark: colors.dark, light: colors.light },
    }),
  ]);

  return { pngBuffer, svg, themeLabel: colors.label };
}

export async function recordGroupEventLog(params: {
  groupId?: number | null;
  telegramChatId: string;
  groupTitle?: string;
  eventType:
    | 'welcome'
    | 'goodbye'
    | 'rules_update'
    | 'config_change'
    | 'moderation'
    | 'reminder'
    | 'utility'
    | 'system';
  actorTelegramId?: string | null;
  actorName?: string;
  summary: string;
  detailsJson?: Record<string, unknown>;
}) {
  try {
    await db.insert(groupEventLogs).values({
      groupId: params.groupId ?? null,
      telegramChatId: String(params.telegramChatId),
      groupTitle: params.groupTitle || 'Group',
      eventType: params.eventType,
      actorTelegramId: params.actorTelegramId ?? null,
      actorName: params.actorName || 'System',
      summary: params.summary.slice(0, 500),
      detailsJson: params.detailsJson || {},
    });
  } catch (err) {
    console.warn('[GroupEvents] Failed to record event log:', err);
  }
}

export async function recordCommandActivityLog(params: {
  telegramChatId: string | number;
  telegramUserId?: string | number | null;
  username?: string | null;
  command: string;
  category?: string;
  source?: string;
  status: 'success' | 'failed' | 'blocked';
}) {
  try {
    const chatStr = String(params.telegramChatId);
    const [grp] = await db
      .select({ id: groups.id })
      .from(groups)
      .where(eq(groups.telegramChatId, chatStr))
      .limit(1);

    await db.insert(commandActivityLogs).values({
      groupId: grp?.id ?? null,
      telegramChatId: chatStr,
      telegramUserId:
        params.telegramUserId !== undefined && params.telegramUserId !== null
          ? String(params.telegramUserId)
          : 'unknown',
      username: params.username || null,
      command: params.command.slice(0, 64),
      category: params.category || 'general',
      source: params.source || 'telegram',
      status: params.status,
    });
  } catch (err) {
    console.warn('[CommandActivity] Failed to log command:', err);
  }
}

function parseDurationMs(token?: string): number | null {
  if (!token) return null;
  const m = /^(\d{1,4})(s|sec|m|min|h|hr|d)$/i.exec(token.trim());
  if (!m) return null;
  const val = Number(m[1]);
  const unit = m[2].toLowerCase();
  if (!Number.isFinite(val) || val <= 0) return null;
  if (unit.startsWith('s')) return Math.max(15_000, val * 1000);
  if (unit.startsWith('m')) return val * 60_000;
  if (unit.startsWith('h')) return val * 3_600_000;
  if (unit.startsWith('d')) return Math.min(30, val) * 86_400_000;
  return null;
}

function validateIanaTimezone(tz: string): boolean {
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function parseHexColorRgb(hexInput: string): { hex: string; r: number; g: number; b: number; hsl: string } | null {
  const m = /^#?([0-9a-fA-F]{6}|[0-9a-fA-F]{3})$/.exec(hexInput.trim());
  if (!m) return null;
  let raw = m[1];
  if (raw.length === 3) {
    raw = raw[0] + raw[0] + raw[1] + raw[1] + raw[2] + raw[2];
  }
  const r = parseInt(raw.slice(0, 2), 16);
  const g = parseInt(raw.slice(2, 4), 16);
  const b = parseInt(raw.slice(4, 6), 16);

  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case rn:
        h = (gn - bn) / d + (gn < bn ? 6 : 0);
        break;
      case gn:
        h = (bn - rn) / d + 2;
        break;
      default:
        h = (rn - gn) / d + 4;
    }
    h /= 6;
  }

  return {
    hex: `#${raw.toUpperCase()}`,
    r,
    g,
    b,
    hsl: `hsl(${Math.round(h * 360)}, ${Math.round(s * 100)}%, ${Math.round(l * 100)}%)`,
  };
}

export async function handleExpansionCommand(params: {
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
  const chat = params.message.chat;
  const chatIdStr = String(chat.id);
  const isGroup = chat.type === 'group' || chat.type === 'supergroup';
  const sender = params.message.from;
  const senderName = sender?.first_name || 'Member';
  const replyToId = params.message.message_id;

  const reply = async (text: string, reason: string, replyMarkup?: Record<string, unknown>) => {
    const sent = await sendTelegramMessage({
      chatId: chat.id,
      text,
      parseMode: 'HTML',
      replyToMessageId: isGroup ? replyToId : undefined,
      replyMarkup,
    });
    return {
      handled: sent.ok,
      failed: !sent.ok,
      reason,
      command: params.command,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  };

  const requireAdminOrGroupAdmin = async () => {
    const perm = await canManageGroupSettings({
      chatId: chat.id,
      userId: sender?.id,
      username: sender?.username,
      senderChatId: params.message.sender_chat?.id,
    });
    if (!perm.allowed) {
      await reply(
        formatBotCard({
          theme: 'moderation',
          title: 'Permission Required',
          statusBadge: 'DENIED',
          lines: ['Administrator permission in this group is required to run this command.'],
        }),
        'expansion_permission_denied'
      );
      return { allowed: false as const, perm };
    }
    return { allowed: true as const, perm };
  };

  // =========================================================================
  // 1. Welcome & Goodbye Toggles
  // =========================================================================
  if (
    params.command === 'welcomeon' ||
    params.command === 'welcomeoff' ||
    params.command === 'goodbyeon' ||
    params.command === 'goodbyeoff'
  ) {
    if (!isGroup) return reply('Use this command inside a registered group chat.', 'group_only');
    const auth = await requireAdminOrGroupAdmin();
    if (!auth.allowed) return { handled: true, failed: false, reason: 'denied', command: params.command };

    const grp = await params.ensureGroupRegistered(chatIdStr);
    if (!grp) return reply('Could not register group in database.', 'group_not_found');

    const isWelcome = params.command.startsWith('welcome');
    const enabled = params.command.endsWith('on');
    await updateGroupSettings(
      grp.id,
      isWelcome ? { welcomeEnabled: enabled } : { goodbyeEnabled: enabled },
      auth.perm.actorUid ?? null
    );
    await recordGroupEventLog({
      groupId: grp.id,
      telegramChatId: chatIdStr,
      groupTitle: grp.title,
      eventType: 'config_change',
      actorTelegramId: sender?.id ? String(sender.id) : null,
      actorName: senderName,
      summary: `${isWelcome ? 'Welcome' : 'Goodbye'} messages turned ${enabled ? 'ON' : 'OFF'}`,
    });
    return reply(
      formatBotCard({
        theme: 'settings',
        title: `${isWelcome ? 'Welcome' : 'Goodbye'} Manager Updated`,
        statusBadge: enabled ? 'ENABLED' : 'DISABLED',
        lines: [
          `• Group: <b>${escapeHtml(grp.title)}</b>`,
          `• Status: <b>${enabled ? 'ON ✅' : 'OFF ❌'}</b>`,
          `• Customize message: <code>/${isWelcome ? 'setwelcome' : 'setgoodbye'} &lt;message&gt;</code>`,
        ],
      }),
      `updated_${params.command}`
    );
  }

  // =========================================================================
  // 2. Rules Manager Extensions
  // =========================================================================
  if (params.command === 'clearrules' || params.command === 'rulesstatus' || params.command === 'acceptrules') {
    if (!isGroup) return reply('Use this command inside a group chat.', 'group_only');
    const grp = await params.ensureGroupRegistered(chatIdStr);
    if (!grp) return reply('Group not registered.', 'group_not_found');
    const settings = await getOrCreateGroupSettings(grp.id);

    if (params.command === 'clearrules') {
      const auth = await requireAdminOrGroupAdmin();
      if (!auth.allowed) return { handled: true, failed: false, reason: 'denied', command: params.command };
      await updateGroupSettings(grp.id, { rulesText: '' }, auth.perm.actorUid ?? null);
      await recordGroupEventLog({
        groupId: grp.id,
        telegramChatId: chatIdStr,
        groupTitle: grp.title,
        eventType: 'rules_update',
        actorTelegramId: sender?.id ? String(sender.id) : null,
        actorName: senderName,
        summary: 'Custom group rules cleared by administrator',
      });
      return reply(
        formatBotCard({
          theme: 'settings',
          title: 'Group Rules Cleared',
          statusBadge: 'UPDATED',
          lines: [`• Custom rules text for <b>${escapeHtml(grp.title)}</b> has been cleared.`],
        }),
        'rules_cleared'
      );
    }

    if (params.command === 'acceptrules') {
      await recordGroupEventLog({
        groupId: grp.id,
        telegramChatId: chatIdStr,
        groupTitle: grp.title,
        eventType: 'rules_update',
        actorTelegramId: sender?.id ? String(sender.id) : null,
        actorName: senderName,
        summary: `${senderName} accepted the group rules`,
      });
      return reply(
        formatBotCard({
          theme: 'group',
          title: 'Group Rules Accepted',
          statusBadge: 'VERIFIED',
          lines: [
            `✅ <b>${escapeHtml(senderName)}</b> acknowledged the rules for <b>${escapeHtml(grp.title)}</b>.`,
          ],
        }),
        'rules_accepted'
      );
    }

    const [acceptCount] = await db
      .select({ cnt: sql<number>`count(*)::int` })
      .from(groupEventLogs)
      .where(and(eq(groupEventLogs.telegramChatId, chatIdStr), eq(groupEventLogs.eventType, 'rules_update')));

    return reply(
      formatBotCard({
        theme: 'group',
        title: `Rules Status — ${grp.title}`,
        statusBadge: settings.rulesText ? 'ACTIVE' : 'NOT SET',
        lines: [
          `• Custom Rules: <b>${settings.rulesText ? `${settings.rulesText.length} chars configured` : 'Not set (/setrules)'}</b>`,
          `• Rule Events &amp; Acceptances Logged: <b>${acceptCount?.cnt ?? 0}</b>`,
          '• Members can run <code>/rules</code> and <code>/acceptrules</code>.',
        ],
      }),
      'rules_status'
    );
  }

  // =========================================================================
  // 3. Group Event Logs
  // =========================================================================
  if (params.command === 'groupevents' || params.command === 'eventstats' || params.command === 'clearevents') {
    if (!isGroup) return reply('Use this command inside a group chat.', 'group_only');
    const grp = await params.ensureGroupRegistered(chatIdStr);
    if (!grp) return reply('Group not found.', 'group_not_found');

    if (params.command === 'clearevents') {
      const auth = await requireAdminOrGroupAdmin();
      if (!auth.allowed) return { handled: true, failed: false, reason: 'denied', command: params.command };
      if ((params.args[0] || '').toUpperCase() !== 'CONFIRM') {
        return reply('⚠️ Run <code>/clearevents CONFIRM</code> to clear group event logs.', 'confirm_required');
      }
      await db.delete(groupEventLogs).where(eq(groupEventLogs.telegramChatId, chatIdStr));
      return reply('✅ Group event logs cleared.', 'events_cleared');
    }

    if (params.command === 'eventstats') {
      const breakdown = await db
        .select({
          eventType: groupEventLogs.eventType,
          cnt: sql<number>`count(*)::int`,
        })
        .from(groupEventLogs)
        .where(eq(groupEventLogs.telegramChatId, chatIdStr))
        .groupBy(groupEventLogs.eventType);

      const lines =
        breakdown.length === 0
          ? ['No group events recorded yet. Actions like rule changes, configs, and moderation appear here automatically.']
          : breakdown.map((b) => `• <code>${escapeHtml(b.eventType)}</code>: <b>${b.cnt}</b>`);
      return reply(
        formatBotCard({
          theme: 'reports',
          title: `Group Event Statistics — ${grp.title}`,
          statusBadge: `${breakdown.reduce((s, r) => s + r.cnt, 0)} TOTAL`,
          lines,
        }),
        'event_stats'
      );
    }

    const auth = await requireAdminOrGroupAdmin();
    if (!auth.allowed) return { handled: true, failed: false, reason: 'denied', command: params.command };
    const limit = Math.min(20, Math.max(3, Number(params.args[0]) || 10));
    const logs = await db
      .select()
      .from(groupEventLogs)
      .where(eq(groupEventLogs.telegramChatId, chatIdStr))
      .orderBy(desc(groupEventLogs.createdAt))
      .limit(limit);

    const lines =
      logs.length === 0
        ? ['No group event logs recorded yet.']
        : logs.map(
            (l, i) =>
              `${i + 1}. [<code>${escapeHtml(l.eventType)}</code>] <b>${escapeHtml(l.actorName)}</b>: ${escapeHtml(l.summary)}`
          );
    return reply(
      formatBotCard({
        theme: 'reports',
        title: `Group Event Logs — ${grp.title}`,
        statusBadge: `LAST ${logs.length}`,
        lines,
      }),
      'group_events'
    );
  }

  // =========================================================================
  // 4. Moderation Reports
  // =========================================================================
  if (
    params.command === 'modreport' ||
    params.command === 'modreports' ||
    params.command === 'resolvemod' ||
    params.command === 'modsummary'
  ) {
    if (!isGroup) return reply('Use this command inside a group chat.', 'group_only');
    const grp = await params.ensureGroupRegistered(chatIdStr);
    if (!grp) return reply('Group not found.', 'group_not_found');

    if (params.command === 'modreport') {
      const reasonText = params.rawArgsText.trim();
      if (!reasonText) {
        return reply('Usage: <code>/modreport &lt;reason&gt;</code> (optionally reply to offending message).', 'missing_reason');
      }
      const repReply = params.message.reply_to_message;
      const targetInfo = repReply?.from
        ? `Target: ${repReply.from.first_name || 'User'} (ID ${repReply.from.id}) | `
        : '';
      const [created] = await db
        .insert(groupReports)
        .values({
          groupId: grp.id,
          reporterEmail: sender?.username ? `@${sender.username}` : `tg:${sender?.id || 0}`,
          reason: 'moderation',
          details: `${targetInfo}${reasonText.slice(0, 800)}`,
          status: 'open',
        })
        .returning({ id: groupReports.id });

      await recordGroupEventLog({
        groupId: grp.id,
        telegramChatId: chatIdStr,
        groupTitle: grp.title,
        eventType: 'moderation',
        actorTelegramId: sender?.id ? String(sender.id) : null,
        actorName: senderName,
        summary: `Filed moderation report #${created.id}: ${reasonText.slice(0, 120)}`,
      });

      return reply(
        formatBotCard({
          theme: 'moderation',
          title: `Moderation Report #${created.id} Submitted`,
          statusBadge: 'OPEN',
          lines: [
            `• Reporter: <b>${escapeHtml(senderName)}</b>`,
            `• Details: ${escapeHtml(reasonText.slice(0, 240))}`,
            '• Group admins can review via <code>/modreports</code> or resolve via <code>/resolvemod ' +
              created.id +
              '</code>.',
          ],
        }),
        'mod_report_created'
      );
    }

    const auth = await requireAdminOrGroupAdmin();
    if (!auth.allowed) return { handled: true, failed: false, reason: 'denied', command: params.command };

    if (params.command === 'resolvemod') {
      const id = Number(params.args[0]);
      if (!Number.isInteger(id) || id <= 0) {
        return reply('Usage: <code>/resolvemod &lt;report_id&gt; [resolution note]</code>', 'invalid_id');
      }
      const note = params.args.slice(1).join(' ').trim() || `Resolved by ${senderName}`;
      const [updated] = await db
        .update(groupReports)
        .set({
          status: 'resolved',
          resolutionNote: note.slice(0, 400),
          resolvedByUid: auth.perm.actorUid ?? null,
          updatedAt: new Date(),
        })
        .where(and(eq(groupReports.id, id), eq(groupReports.groupId, grp.id)))
        .returning();

      if (!updated) return reply(`Report #${id} not found for this group.`, 'not_found');

      await recordGroupEventLog({
        groupId: grp.id,
        telegramChatId: chatIdStr,
        groupTitle: grp.title,
        eventType: 'moderation',
        actorTelegramId: sender?.id ? String(sender.id) : null,
        actorName: senderName,
        summary: `Resolved moderation report #${id}: ${note.slice(0, 120)}`,
      });

      return reply(
        formatBotCard({
          theme: 'moderation',
          title: `Moderation Report #${id} Resolved`,
          statusBadge: 'RESOLVED',
          lines: [`• Resolution Note: ${escapeHtml(note)}`],
        }),
        'mod_report_resolved'
      );
    }

    if (params.command === 'modsummary') {
      const [repCounts] = await db
        .select({
          openCnt: sql<number>`count(*) filter (where ${groupReports.status} = 'open')::int`,
          resolvedCnt: sql<number>`count(*) filter (where ${groupReports.status} = 'resolved')::int`,
        })
        .from(groupReports)
        .where(eq(groupReports.groupId, grp.id));

      const [modActionCnt] = await db
        .select({ cnt: sql<number>`count(*)::int` })
        .from(moderationLogs)
        .where(eq(moderationLogs.groupId, grp.id));

      return reply(
        formatBotCard({
          theme: 'moderation',
          title: `Moderation Summary — ${grp.title}`,
          statusBadge: `${repCounts?.openCnt ?? 0} OPEN`,
          lines: [
            `• Open Reports: <b>${repCounts?.openCnt ?? 0}</b>`,
            `• Resolved Reports: <b>${repCounts?.resolvedCnt ?? 0}</b>`,
            `• Recorded Moderation Actions: <b>${modActionCnt?.cnt ?? 0}</b>`,
          ],
        }),
        'mod_summary'
      );
    }

    const filterStatus = (params.args[0] || 'open').toLowerCase();
    const reports = await db
      .select()
      .from(groupReports)
      .where(
        filterStatus === 'all'
          ? eq(groupReports.groupId, grp.id)
          : and(eq(groupReports.groupId, grp.id), eq(groupReports.status, filterStatus))
      )
      .orderBy(desc(groupReports.createdAt))
      .limit(10);

    const lines =
      reports.length === 0
        ? [`No "${filterStatus}" moderation reports for this group.`]
        : reports.map(
            (r) =>
              `#${r.id} [<b>${escapeHtml(r.status.toUpperCase())}</b>] ${escapeHtml(r.details.slice(0, 90))}`
          );
    return reply(
      formatBotCard({
        theme: 'moderation',
        title: `Moderation Reports — ${grp.title}`,
        statusBadge: `${reports.length} LISTED`,
        lines,
      }),
      'mod_reports'
    );
  }

  // =========================================================================
  // 5. Command Activity Logs
  // =========================================================================
  if (params.command === 'cmdlogs' || params.command === 'cmdstats' || params.command === 'mycmdlogs') {
    if (params.command === 'mycmdlogs') {
      const uid = sender?.id ? String(sender.id) : '0';
      const rows = await db
        .select()
        .from(commandActivityLogs)
        .where(eq(commandActivityLogs.telegramUserId, uid))
        .orderBy(desc(commandActivityLogs.createdAt))
        .limit(10);
      const lines =
        rows.length === 0
          ? ['No recent command activity recorded for your account yet.']
          : rows.map(
              (r, i) =>
                `${i + 1}. <code>/${escapeHtml(r.command)}</code> · <b>${escapeHtml(r.status)}</b> (${new Date(
                  r.createdAt
                )
                  .toISOString()
                  .slice(11, 19)} UTC)`
            );
      return reply(
        formatBotCard({
          theme: 'reports',
          title: `Your Command Activity — ${senderName}`,
          statusBadge: `${rows.length} LOGS`,
          lines,
        }),
        'my_cmd_logs'
      );
    }

    if (params.command === 'cmdstats') {
      const top = await db
        .select({
          command: commandActivityLogs.command,
          cnt: sql<number>`count(*)::int`,
        })
        .from(commandActivityLogs)
        .where(isGroup ? eq(commandActivityLogs.telegramChatId, chatIdStr) : sql`1=1`)
        .groupBy(commandActivityLogs.command)
        .orderBy(desc(sql`count(*)`))
        .limit(10);

      const lines =
        top.length === 0
          ? ['No command statistics logged yet.']
          : top.map((t, i) => `${i + 1}. <code>/${escapeHtml(t.command)}</code> — <b>${t.cnt}</b> runs`);
      return reply(
        formatBotCard({
          theme: 'reports',
          title: isGroup ? 'Group Command Activity Stats' : 'Platform Command Activity Stats',
          statusBadge: 'ANALYTICS',
          lines,
        }),
        'cmd_stats'
      );
    }

    const auth = await requireAdminOrGroupAdmin();
    if (!auth.allowed) return { handled: true, failed: false, reason: 'denied', command: params.command };
    const limit = Math.min(20, Math.max(3, Number(params.args[0]) || 10));
    const logs = await db
      .select()
      .from(commandActivityLogs)
      .where(isGroup ? eq(commandActivityLogs.telegramChatId, chatIdStr) : sql`1=1`)
      .orderBy(desc(commandActivityLogs.createdAt))
      .limit(limit);
    const lines =
      logs.length === 0
        ? ['No command activity logs yet.']
        : logs.map(
            (l, i) =>
              `${i + 1}. <code>/${escapeHtml(l.command)}</code> by ${escapeHtml(
                l.username ? `@${l.username}` : l.telegramUserId || 'user'
              )} [${escapeHtml(l.status)}]`
          );
    return reply(
      formatBotCard({
        theme: 'reports',
        title: 'Command Activity Logs',
        statusBadge: `LAST ${logs.length}`,
        lines,
      }),
      'cmd_logs'
    );
  }

  // =========================================================================
  // 6. Group Configuration Extensions
  // =========================================================================
  if (
    params.command === 'groupconfig' ||
    params.command === 'settimezone' ||
    params.command === 'setwelcomeimg' ||
    params.command === 'resetconfig'
  ) {
    if (!isGroup) return reply('Use this command inside a group chat.', 'group_only');
    const auth = await requireAdminOrGroupAdmin();
    if (!auth.allowed) return { handled: true, failed: false, reason: 'denied', command: params.command };
    const grp = await params.ensureGroupRegistered(chatIdStr);
    if (!grp) return reply('Group not found.', 'group_not_found');

    const settings = await getOrCreateGroupSettings(grp.id);
    const [sec] = await db
      .select()
      .from(tgGroupSecurityConfig)
      .where(eq(tgGroupSecurityConfig.chatId, chatIdStr))
      .limit(1);

    if (params.command === 'settimezone') {
      const tz = params.args[0]?.trim() || '';
      if (!tz || !validateIanaTimezone(tz)) {
        return reply(
          'Usage: <code>/settimezone &lt;IANA_timezone&gt;</code> (e.g. <code>Asia/Kolkata</code>, <code>UTC</code>, <code>America/New_York</code>).',
          'invalid_timezone'
        );
      }
      const nextTheme = `${tz}`;
      if (sec) {
        await db
          .update(tgGroupSecurityConfig)
          .set({ theme: nextTheme, updatedAt: new Date() })
          .where(eq(tgGroupSecurityConfig.id, sec.id));
      } else {
        await db.insert(tgGroupSecurityConfig).values({
          chatId: chatIdStr,
          groupId: grp.id,
          theme: nextTheme,
        });
      }
      await recordGroupEventLog({
        groupId: grp.id,
        telegramChatId: chatIdStr,
        groupTitle: grp.title,
        eventType: 'config_change',
        actorTelegramId: sender?.id ? String(sender.id) : null,
        actorName: senderName,
        summary: `Timezone updated to ${tz}`,
      });
      return reply(
        formatBotCard({
          theme: 'settings',
          title: 'Timezone Configured',
          statusBadge: 'SAVED',
          lines: [`• Group: <b>${escapeHtml(grp.title)}</b>`, `• Active Timezone: <code>${escapeHtml(tz)}</code>`],
        }),
        'timezone_updated'
      );
    }

    if (params.command === 'setwelcomeimg') {
      const mode = (params.args[0] || '').toLowerCase();
      if (mode !== 'on' && mode !== 'off') {
        return reply('Usage: <code>/setwelcomeimg on</code> or <code>/setwelcomeimg off</code>', 'invalid_arg');
      }
      const currentLocks = (settings.locks as Record<string, boolean> | null) || {};
      await db
        .update(groupSettings)
        .set({
          locks: { ...currentLocks, welcomeCard: mode === 'on' },
          updatedAt: new Date(),
        })
        .where(eq(groupSettings.groupId, grp.id));
      await recordGroupEventLog({
        groupId: grp.id,
        telegramChatId: chatIdStr,
        groupTitle: grp.title,
        eventType: 'config_change',
        actorTelegramId: sender?.id ? String(sender.id) : null,
        actorName: senderName,
        summary: `Welcome visual card toggled ${mode.toUpperCase()}`,
      });
      return reply(`✅ Welcome Visual Cards turned <b>${mode.toUpperCase()}</b> for ${escapeHtml(grp.title)}.`, 'welcome_img_updated');
    }

    if (params.command === 'resetconfig') {
      if ((params.args[0] || '').toUpperCase() !== 'CONFIRM') {
        return reply('⚠️ Run <code>/resetconfig CONFIRM</code> to reset group config defaults.', 'confirm_required');
      }
      await updateGroupSettings(
        grp.id,
        {
          welcomeEnabled: false,
          goodbyeEnabled: false,
          antiSpamEnabled: true,
          antiFloodEnabled: false,
          rankingEnabled: true,
          gamesEnabled: true,
          moderationLogEnabled: true,
        },
        auth.perm.actorUid ?? null
      );
      await recordGroupEventLog({
        groupId: grp.id,
        telegramChatId: chatIdStr,
        groupTitle: grp.title,
        eventType: 'config_change',
        actorTelegramId: sender?.id ? String(sender.id) : null,
        actorName: senderName,
        summary: 'Reset group configuration to safe defaults',
      });
      return reply('✅ Group configuration reset to safe defaults.', 'config_reset');
    }

    const locks = (settings.locks as Record<string, boolean> | null) || {};
    return reply(
      formatBotCard({
        theme: 'settings',
        title: `Group Configuration — ${grp.title}`,
        statusBadge: 'INSPECTOR',
        lines: [
          `• Welcome / Goodbye: <b>${settings.welcomeEnabled ? 'ON' : 'OFF'}</b> / <b>${settings.goodbyeEnabled ? 'ON' : 'OFF'}</b>`,
          `• Welcome Visual Card: <b>${locks.welcomeCard ? 'ON' : 'OFF'}</b>`,
          `• Anti-Spam / Anti-Flood: <b>${settings.antiSpamEnabled ? 'ON' : 'OFF'}</b> / <b>${settings.antiFloodEnabled ? 'ON' : 'OFF'}</b>`,
          `• Ranking / Games: <b>${settings.rankingEnabled ? 'ON' : 'OFF'}</b> / <b>${settings.gamesEnabled ? 'ON' : 'OFF'}</b>`,
          `• Language / Timezone: <code>${escapeHtml(sec?.language || 'en')}</code> · <code>${escapeHtml(sec?.theme || 'UTC')}</code>`,
        ],
      }),
      'group_config'
    );
  }

  // =========================================================================
  // 7. Reminder System (uses tg_scheduled_tasks)
  // =========================================================================
  if (params.command === 'remind' || params.command === 'delremind' || params.command === 'clearreminders') {
    if (params.command === 'remind') {
      const ms = parseDurationMs(params.args[0]);
      const msgText = params.args.slice(1).join(' ').trim();
      if (!ms || !msgText) {
        return reply(
          'Usage: <code>/remind &lt;10m|2h|1d&gt; &lt;reminder message&gt;</code>\nExample: <code>/remind 30m Check daily ranking leaderboard</code>',
          'invalid_remind_args'
        );
      }
      const grp = isGroup ? await params.ensureGroupRegistered(chatIdStr).catch(() => null) : null;
      const runAt = new Date(Date.now() + ms);
      const [created] = await db
        .insert(tgScheduledTasks)
        .values({
          chatId: chatIdStr,
          groupId: grp?.id ?? null,
          taskType: 'reminder',
          creatorTelegramId: sender?.id ? String(sender.id) : '0',
          creatorName: senderName,
          messageText: msgText.slice(0, 600),
          runAt,
          status: 'pending',
        })
        .returning({ id: tgScheduledTasks.id });

      if (grp) {
        await recordGroupEventLog({
          groupId: grp.id,
          telegramChatId: chatIdStr,
          groupTitle: grp.title,
          eventType: 'reminder',
          actorTelegramId: sender?.id ? String(sender.id) : null,
          actorName: senderName,
          summary: `Scheduled reminder #${created.id} for ${params.args[0]}`,
        });
      }

      return reply(
        formatBotCard({
          theme: 'utility',
          title: `Reminder #${created.id} Scheduled`,
          statusBadge: params.args[0].toUpperCase(),
          lines: [
            `⏰ Due At: <code>${runAt.toISOString().replace('T', ' ').slice(0, 19)} UTC</code>`,
            `📝 Message: ${escapeHtml(msgText.slice(0, 240))}`,
            `• Cancel: <code>/delremind ${created.id}</code>`,
          ],
        }),
        'reminder_created'
      );
    }

    if (params.command === 'delremind') {
      const id = Number(params.args[0]);
      if (!Number.isInteger(id) || id <= 0) {
        return reply('Usage: <code>/delremind &lt;reminder_id&gt;</code>', 'invalid_id');
      }
      const [task] = await db
        .select()
        .from(tgScheduledTasks)
        .where(and(eq(tgScheduledTasks.id, id), eq(tgScheduledTasks.chatId, chatIdStr)))
        .limit(1);
      if (!task) return reply(`Reminder #${id} not found in this chat.`, 'not_found');

      const isCreator = sender?.id && task.creatorTelegramId === String(sender.id);
      if (!isCreator && isGroup) {
        const auth = await requireAdminOrGroupAdmin();
        if (!auth.allowed) return { handled: true, failed: false, reason: 'denied', command: params.command };
      }

      await db
        .update(tgScheduledTasks)
        .set({ status: 'cancelled', updatedAt: new Date() })
        .where(eq(tgScheduledTasks.id, id));
      return reply(`✅ Reminder #${id} cancelled.`, 'reminder_deleted');
    }

    if (isGroup) {
      const auth = await requireAdminOrGroupAdmin();
      if (!auth.allowed) return { handled: true, failed: false, reason: 'denied', command: params.command };
    }
    await db
      .update(tgScheduledTasks)
      .set({ status: 'cancelled', updatedAt: new Date() })
      .where(and(eq(tgScheduledTasks.chatId, chatIdStr), eq(tgScheduledTasks.status, 'pending')));
    return reply('✅ All pending reminders in this chat have been cancelled.', 'reminders_cleared');
  }

  // =========================================================================
  // 8. Translation Tools
  // =========================================================================
  if (params.command === 'trlang' || params.command === 'detectlang' || params.command === 'trcard') {
    if (params.command === 'trcard') {
      return reply(
        formatBotCard({
          theme: 'utility',
          title: 'KRISH Translation Engine — Supported Languages',
          statusBadge: '100+ LANGS',
          lines: [
            '• <code>/trlang &lt;code&gt; &lt;text&gt;</code> — Translate text or replied message',
            '• <code>/detectlang [text]</code> — Auto-detect source language &amp; translate to English',
            '• Popular codes: <code>en</code> English, <code>hi</code> Hindi, <code>es</code> Spanish, <code>fr</code> French, <code>de</code> German, <code>ar</code> Arabic, <code>ja</code> Japanese, <code>ko</code> Korean, <code>ru</code> Russian, <code>zh-CN</code> Chinese, <code>pt</code> Portuguese, <code>bn</code> Bengali',
          ],
        }),
        'tr_card'
      );
    }

    const replyText = params.message.reply_to_message?.text || params.message.reply_to_message?.caption || '';
    if (params.command === 'detectlang') {
      const text = params.rawArgsText.trim() || replyText.trim();
      if (!text) return reply('Provide text or reply to a message: <code>/detectlang &lt;text&gt;</code>', 'missing_text');
      const tr = await translateTextSmart({ sourceText: text, targetLang: 'en', explicitLang: false });
      if (!tr.ok || !tr.translated) {
        return reply(formatKawaiiTranslationError(tr.error || 'Language detection unavailable.'), 'detect_failed');
      }
      return reply(
        formatKawaiiTranslationMessage({
          originalText: text,
          translatedText: tr.translated,
          detectedSourceLang: tr.detectedSourceLang,
          targetLang: tr.targetLang,
        }),
        'detect_lang_ok',
        buildTranslationTargetKeyboard({
          sourceText: text,
          currentTargetLang: tr.targetLang,
        })
      );
    }

    const extracted = extractTranslateTargetAndText({
      args: params.args,
      rawArgsText: params.rawArgsText,
      replyText,
    });
    if (!extracted.sourceText) {
      return reply('Usage: <code>/trlang &lt;lang&gt; &lt;text&gt;</code> (or reply to a message).', 'missing_text');
    }
    const res = await translateTextSmart({
      sourceText: extracted.sourceText,
      targetLang: extracted.targetLang,
      explicitLang: extracted.explicitLang,
    });
    if (!res.ok || !res.translated) {
      return reply(formatKawaiiTranslationError(res.error || 'Translation unavailable.'), 'translate_failed');
    }
    return reply(
      formatKawaiiTranslationMessage({
        originalText: extracted.sourceText,
        translatedText: res.translated,
        detectedSourceLang: res.detectedSourceLang,
        targetLang: res.targetLang,
      }),
      'trlang_ok',
      buildTranslationTargetKeyboard({
        sourceText: extracted.sourceText,
        currentTargetLang: res.targetLang,
      })
    );
  }

  // =========================================================================
  // 9. QR Code Generator (Real PNG via qrcode)
  // =========================================================================
  if (params.command === 'qr' || params.command === 'qrcode' || params.command === 'qrstyle' || params.command === 'qrgroup') {
    let qrText = '';
    let theme: QrTheme = 'gold';

    if (params.command === 'qrgroup') {
      if (!isGroup) return reply('Use <code>/qrgroup</code> inside a Telegram group chat.', 'group_only');
      const grp = await params.ensureGroupRegistered(chatIdStr);
      const grpInviteLink = (grp as (typeof grp & { inviteLink?: string | null }) | null)?.inviteLink;
      if (grpInviteLink) {
        qrText = grpInviteLink;
      } else if (grp?.username) {
        qrText = `https://t.me/${grp.username.replace(/^@/, '')}`;
      } else {
        const fetched = await verifyAndFetchTelegramGroup(chatIdStr).catch(() => null);
        const fetchedInvite = (fetched?.ok ? (fetched.group as { inviteLink?: string | null }).inviteLink : null);
        if (fetchedInvite) {
          qrText = fetchedInvite;
        } else if (fetched?.ok && fetched.group.username) {
          qrText = `https://t.me/${fetched.group.username.replace(/^@/, '')}`;
        }
      }
      if (!qrText) {
        return reply(
          'This group has no public @username or invite link stored yet. Use <code>/qrcode &lt;https://t.me/...&gt;</code>.',
          'qr_group_no_link'
        );
      }
    } else if (params.command === 'qrstyle') {
      const candidateTheme = (params.args[0] || '').toLowerCase();
      if (['gold', 'purple', 'dark', 'classic'].includes(candidateTheme)) {
        theme = candidateTheme as QrTheme;
        qrText = params.args.slice(1).join(' ').trim();
      } else {
        qrText = params.rawArgsText.trim();
      }
    } else {
      qrText = params.rawArgsText.trim();
    }

    if (!qrText) {
      return reply(
        params.command === 'qrstyle'
          ? 'Usage: <code>/qrstyle &lt;gold|purple|dark|classic&gt; &lt;text_or_url&gt;</code>'
          : 'Usage: <code>/qrcode &lt;text_or_url&gt;</code>',
        'qr_missing_text'
      );
    }

    const qr = await generateStyledQrCode({ text: qrText, theme });
    const sent = await sendTelegramPhoto({
      chatId: chat.id,
      photoBuffer: qr.pngBuffer,
      filename: `krish_qr_${theme}.png`,
      mimeType: 'image/png',
      caption: `<b>QR Code Generated (${escapeHtml(qr.themeLabel)})</b>\n<code>${escapeHtml(qrText.slice(0, 120))}</code>`,
      replyToMessageId: isGroup ? replyToId : undefined,
    });
    return {
      handled: sent.ok,
      failed: !sent.ok,
      reason: 'qr_sent',
      command: params.command,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  // =========================================================================
  // 10. Utility Tools (base64, hash, passgen, colorhex)
  // =========================================================================
  if (params.command === 'base64') {
    const mode = (params.args[0] || '').toLowerCase();
    const payload = params.args.slice(1).join(' ').trim();
    if ((mode !== 'encode' && mode !== 'decode') || !payload) {
      return reply('Usage: <code>/base64 &lt;encode|decode&gt; &lt;text&gt;</code>', 'invalid_base64_args');
    }
    const output =
      mode === 'encode'
        ? Buffer.from(payload, 'utf8').toString('base64')
        : Buffer.from(payload, 'base64').toString('utf8');
    return reply(
      formatBotCard({
        theme: 'utility',
        title: `Base64 ${mode === 'encode' ? 'Encoded' : 'Decoded'}`,
        statusBadge: 'BASE64',
        lines: [`<code>${escapeHtml(output.slice(0, 1200))}</code>`],
      }),
      'base64_ok'
    );
  }

  if (params.command === 'hash') {
    const first = (params.args[0] || '').toLowerCase();
    let algo: 'sha256' | 'sha512' | 'md5' = 'sha256';
    let text = params.rawArgsText.trim();
    if (first === 'sha256' || first === 'sha512' || first === 'md5') {
      algo = first;
      text = params.args.slice(1).join(' ').trim();
    }
    if (!text) {
      return reply('Usage: <code>/hash [sha256|sha512|md5] &lt;text&gt;</code>', 'missing_hash_text');
    }
    const digest = crypto.createHash(algo).update(text, 'utf8').digest('hex');
    return reply(
      formatBotCard({
        theme: 'utility',
        title: `Cryptographic ${algo.toUpperCase()} Digest`,
        statusBadge: algo.toUpperCase(),
        lines: [`<code>${digest}</code>`],
      }),
      'hash_ok'
    );
  }

  if (params.command === 'passgen') {
    const len = Math.max(8, Math.min(48, Math.round(Number(params.args[0]) || 16)));
    const charset = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%^&*-_';
    const bytes = crypto.randomBytes(len);
    let pw = '';
    for (let i = 0; i < len; i++) {
      pw += charset[bytes[i] % charset.length];
    }
    return reply(
      formatBotCard({
        theme: 'utility',
        title: `Secure Random Password (${len} chars)`,
        statusBadge: 'CSPRNG',
        lines: [
          `<code>${escapeHtml(pw)}</code>`,
          '<i>Generated via Node crypto.randomBytes. Do not share credentials publicly.</i>',
        ],
      }),
      'passgen_ok'
    );
  }

  if (params.command === 'colorhex') {
    const parsedColor = parseHexColorRgb(params.args[0] || '#F5C451');
    if (!parsedColor) {
      return reply('Usage: <code>/colorhex &lt;#hex&gt;</code> (e.g. <code>/colorhex #F5C451</code>)', 'invalid_hex');
    }
    const svg = Buffer.from(`
      <svg width="640" height="240" xmlns="http://www.w3.org/2000/svg">
        <rect width="640" height="240" rx="20" fill="#07050F" stroke="#F5C451" stroke-opacity="0.35" stroke-width="2" />
        <rect x="24" y="24" width="192" height="192" rx="16" fill="${parsedColor.hex}" stroke="#FFFFFF" stroke-opacity="0.25" stroke-width="2" />
        <text x="242" y="76" font-family="DejaVu Sans Mono, monospace" font-size="32" font-weight="800" fill="#F8FAFC">${parsedColor.hex}</text>
        <text x="242" y="126" font-family="DejaVu Sans Mono, monospace" font-size="20" fill="#CBD5E1">RGB: rgb(${parsedColor.r}, ${parsedColor.g}, ${parsedColor.b})</text>
        <text x="242" y="166" font-family="DejaVu Sans Mono, monospace" font-size="20" fill="#C084FC">HSL: ${parsedColor.hsl}</text>
        <text x="242" y="204" font-family="DejaVu Sans, Arial, sans-serif" font-size="13" fill="#94A3B8">KRISH GROUP RANKING PRO Color Utility</text>
      </svg>
    `);
    const swatchBuf = await sharp(svg).png().toBuffer();
    const sent = await sendTelegramPhoto({
      chatId: chat.id,
      photoBuffer: swatchBuf,
      filename: `color_${parsedColor.hex.slice(1)}.png`,
      mimeType: 'image/png',
      caption: `🎨 <b>${parsedColor.hex}</b> · <code>rgb(${parsedColor.r}, ${parsedColor.g}, ${parsedColor.b})</code> · <code>${parsedColor.hsl}</code>`,
      replyToMessageId: isGroup ? replyToId : undefined,
    });
    return {
      handled: sent.ok,
      failed: !sent.ok,
      reason: 'colorhex_ok',
      command: params.command,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  return { handled: false, failed: false, reason: 'unhandled_expansion_command', command: params.command };
}

export function registerGroupSystemsExpansionRoutes(app: Express) {
  const toolsLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 60,
    keyPrefix: 'group_systems_tools',
  });

  app.get('/api/group-systems/overview', optionalAuth, async (req: AuthRequest, res) => {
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
        .orderBy(desc(groups.allTimeScore))
        .limit(40);

      const selectedGroup =
        (requestedGroupId ? allGroups.find((g) => g.id === requestedGroupId) : null) || allGroups[0] || null;

      let settings: typeof groupSettings.$inferSelect | null = null;
      let securityConfig: typeof tgGroupSecurityConfig.$inferSelect | null = null;
      let events: Array<typeof groupEventLogs.$inferSelect> = [];
      let reports: Array<typeof groupReports.$inferSelect> = [];
      let reminders: Array<typeof tgScheduledTasks.$inferSelect> = [];
      let cmdLogs: Array<typeof commandActivityLogs.$inferSelect> = [];
      let topCommands: Array<{ command: string; count: number }> = [];

      if (selectedGroup) {
        settings = await getOrCreateGroupSettings(selectedGroup.id);
        const [sec] = await db
          .select()
          .from(tgGroupSecurityConfig)
          .where(eq(tgGroupSecurityConfig.chatId, selectedGroup.telegramChatId))
          .limit(1);
        securityConfig = sec || null;

        events = await db
          .select()
          .from(groupEventLogs)
          .where(eq(groupEventLogs.telegramChatId, selectedGroup.telegramChatId))
          .orderBy(desc(groupEventLogs.createdAt))
          .limit(40);

        reports = await db
          .select()
          .from(groupReports)
          .where(eq(groupReports.groupId, selectedGroup.id))
          .orderBy(desc(groupReports.createdAt))
          .limit(30);

        reminders = await db
          .select()
          .from(tgScheduledTasks)
          .where(eq(tgScheduledTasks.chatId, selectedGroup.telegramChatId))
          .orderBy(desc(tgScheduledTasks.createdAt))
          .limit(30);

        cmdLogs = await db
          .select()
          .from(commandActivityLogs)
          .where(eq(commandActivityLogs.telegramChatId, selectedGroup.telegramChatId))
          .orderBy(desc(commandActivityLogs.createdAt))
          .limit(40);

        topCommands = await db
          .select({
            command: commandActivityLogs.command,
            count: sql<number>`count(*)::int`,
          })
          .from(commandActivityLogs)
          .where(eq(commandActivityLogs.telegramChatId, selectedGroup.telegramChatId))
          .groupBy(commandActivityLogs.command)
          .orderBy(desc(sql`count(*)`))
          .limit(10);
      } else {
        cmdLogs = await db
          .select()
          .from(commandActivityLogs)
          .orderBy(desc(commandActivityLogs.createdAt))
          .limit(40);
        topCommands = await db
          .select({
            command: commandActivityLogs.command,
            count: sql<number>`count(*)::int`,
          })
          .from(commandActivityLogs)
          .groupBy(commandActivityLogs.command)
          .orderBy(desc(sql`count(*)`))
          .limit(10);
      }

      res.json({
        ok: true,
        groups: allGroups,
        selectedGroup,
        settings,
        securityConfig,
        events,
        reports,
        reminders,
        commandActivityLogs: cmdLogs,
        topCommands,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to load group systems.' });
    }
  });

  app.put('/api/group-systems/config/:groupId', requireAuth, async (req: AuthRequest, res) => {
    try {
      const groupId = Number(req.params.groupId);
      if (!Number.isInteger(groupId) || groupId <= 0) {
        res.status(400).json({ error: 'Invalid group ID.' });
        return;
      }
      const [grp] = await db.select().from(groups).where(eq(groups.id, groupId)).limit(1);
      if (!grp) {
        res.status(404).json({ error: 'Group not found.' });
        return;
      }

      const schema = z.object({
        welcomeEnabled: z.boolean().optional(),
        welcomeMessage: z.string().max(1000).optional(),
        goodbyeEnabled: z.boolean().optional(),
        goodbyeMessage: z.string().max(1000).optional(),
        rulesText: z.string().max(3000).optional(),
        rankingEnabled: z.boolean().optional(),
        gamesEnabled: z.boolean().optional(),
        moderationLogEnabled: z.boolean().optional(),
        welcomeCard: z.boolean().optional(),
        timezone: z.string().max(64).optional(),
        language: z.string().max(16).optional(),
      });
      const parsed = schema.safeParse(req.body || {});
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid group config payload.' });
        return;
      }

      if (parsed.data.timezone && !validateIanaTimezone(parsed.data.timezone)) {
        res.status(400).json({ error: `Invalid IANA timezone "${parsed.data.timezone}".` });
        return;
      }

      const current = await getOrCreateGroupSettings(groupId);
      const updated = await updateGroupSettings(
        groupId,
        {
          welcomeEnabled: parsed.data.welcomeEnabled,
          welcomeMessage: parsed.data.welcomeMessage,
          goodbyeEnabled: parsed.data.goodbyeEnabled,
          goodbyeMessage: parsed.data.goodbyeMessage,
          rulesText: parsed.data.rulesText,
          rankingEnabled: parsed.data.rankingEnabled,
          gamesEnabled: parsed.data.gamesEnabled,
          moderationLogEnabled: parsed.data.moderationLogEnabled,
        },
        req.user?.uid ?? null
      );

      if (typeof parsed.data.welcomeCard === 'boolean') {
        const locks = (current.locks as Record<string, boolean> | null) || {};
        await db
          .update(groupSettings)
          .set({ locks: { ...locks, welcomeCard: parsed.data.welcomeCard }, updatedAt: new Date() })
          .where(eq(groupSettings.groupId, groupId));
      }

      if (parsed.data.timezone || parsed.data.language) {
        const [sec] = await db
          .select()
          .from(tgGroupSecurityConfig)
          .where(eq(tgGroupSecurityConfig.chatId, grp.telegramChatId))
          .limit(1);
        if (sec) {
          await db
            .update(tgGroupSecurityConfig)
            .set({
              ...(parsed.data.timezone ? { theme: parsed.data.timezone } : {}),
              ...(parsed.data.language ? { language: parsed.data.language } : {}),
              updatedAt: new Date(),
            })
            .where(eq(tgGroupSecurityConfig.id, sec.id));
        } else {
          await db.insert(tgGroupSecurityConfig).values({
            chatId: grp.telegramChatId,
            groupId: grp.id,
            theme: parsed.data.timezone || 'UTC',
            language: parsed.data.language || 'en',
          });
        }
      }

      await recordGroupEventLog({
        groupId: grp.id,
        telegramChatId: grp.telegramChatId,
        groupTitle: grp.title,
        eventType: 'config_change',
        actorName: req.user?.email || 'Dashboard Admin',
        summary: 'Updated group settings & configuration via dashboard',
      });

      res.json({ ok: true, settings: updated });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to save group config.' });
    }
  });

  app.get('/api/group-systems/reminders', optionalAuth, async (req, res) => {
    try {
      const chatId = req.query.chatId ? String(req.query.chatId) : null;
      const rows = await db
        .select()
        .from(tgScheduledTasks)
        .where(
          chatId
            ? and(eq(tgScheduledTasks.taskType, 'reminder'), eq(tgScheduledTasks.chatId, chatId))
            : eq(tgScheduledTasks.taskType, 'reminder')
        )
        .orderBy(desc(tgScheduledTasks.createdAt))
        .limit(40);
      res.json({ ok: true, reminders: rows });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to list reminders.' });
    }
  });

  app.post('/api/group-systems/reminders', requireAuth, async (req: AuthRequest, res) => {
    try {
      const schema = z.object({
        groupId: z.number().int().positive(),
        delayMinutes: z.number().min(1).max(43_200),
        messageText: z.string().trim().min(1).max(600),
      });
      const parsed = schema.safeParse(req.body || {});
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid reminder request.' });
        return;
      }
      const [grp] = await db.select().from(groups).where(eq(groups.id, parsed.data.groupId)).limit(1);
      if (!grp) {
        res.status(404).json({ error: 'Group not found.' });
        return;
      }
      const runAt = new Date(Date.now() + parsed.data.delayMinutes * 60_000);
      const [created] = await db
        .insert(tgScheduledTasks)
        .values({
          chatId: grp.telegramChatId,
          groupId: grp.id,
          taskType: 'reminder',
          creatorTelegramId: req.user?.uid || 'dashboard',
          creatorName: req.user?.email || 'Dashboard',
          messageText: parsed.data.messageText,
          runAt,
          status: 'pending',
        })
        .returning();
      await recordGroupEventLog({
        groupId: grp.id,
        telegramChatId: grp.telegramChatId,
        groupTitle: grp.title,
        eventType: 'reminder',
        actorName: req.user?.email || 'Dashboard',
        summary: `Scheduled reminder #${created.id}: ${parsed.data.messageText.slice(0, 80)}`,
      });
      res.status(201).json({ ok: true, reminder: created });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to create reminder.' });
    }
  });

  app.delete('/api/group-systems/reminders/:id', requireAuth, async (req, res) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'Invalid reminder ID.' });
        return;
      }
      await db
        .update(tgScheduledTasks)
        .set({ status: 'cancelled', updatedAt: new Date() })
        .where(eq(tgScheduledTasks.id, id));
      res.json({ ok: true, cancelledId: id });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to cancel reminder.' });
    }
  });

  app.post('/api/group-systems/reports/:id/resolve', requireAuth, async (req: AuthRequest, res) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'Invalid report ID.' });
        return;
      }
      const status = req.body?.status === 'dismissed' ? 'dismissed' : 'resolved';
      const note = String(req.body?.note || `Marked ${status} from dashboard`).slice(0, 400);
      const [updated] = await db
        .update(groupReports)
        .set({
          status,
          resolutionNote: note,
          resolvedByUid: req.user?.uid ?? null,
          updatedAt: new Date(),
        })
        .where(eq(groupReports.id, id))
        .returning();
      if (!updated) {
        res.status(404).json({ error: 'Report not found.' });
        return;
      }
      res.json({ ok: true, report: updated });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to resolve report.' });
    }
  });

  app.post('/api/group-systems/tools/qr', toolsLimiter, async (req, res) => {
    try {
      const schema = z.object({
        text: z.string().trim().min(1).max(1024),
        theme: z.enum(['gold', 'purple', 'dark', 'classic']).default('gold'),
        size: z.number().min(240).max(1024).optional(),
      });
      const parsed = schema.safeParse(req.body || {});
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid QR request.' });
        return;
      }
      const qr = await generateStyledQrCode(parsed.data);
      res.json({
        ok: true,
        theme: parsed.data.theme,
        themeLabel: qr.themeLabel,
        pngDataUrl: `data:image/png;base64,${qr.pngBuffer.toString('base64')}`,
        svg: qr.svg,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'QR generation failed.' });
    }
  });

  app.post('/api/group-systems/tools/translate', toolsLimiter, async (req, res) => {
    try {
      const schema = z.object({
        text: z.string().trim().min(1).max(2000),
        targetLang: z.string().trim().min(1).max(24).default('en'),
      });
      const parsed = schema.safeParse(req.body || {});
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid translation request.' });
        return;
      }
      const code = resolveTranslationLangCode(parsed.data.targetLang) || 'en';
      const result = await translateTextSmart({
        sourceText: parsed.data.text,
        targetLang: code,
        explicitLang: true,
      });
      if (!result.ok) {
        res.status(503).json({ error: result.error || 'Translation engine unavailable.' });
        return;
      }
      res.json({
        ok: true,
        translated: result.translated,
        targetLang: result.targetLang,
        detectedSourceLang: result.detectedSourceLang || null,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Translation failed.' });
    }
  });

  app.post('/api/group-systems/tools/utility', toolsLimiter, (req, res) => {
    try {
      const schema = z.object({
        action: z.enum(['base64_encode', 'base64_decode', 'hash', 'passgen', 'colorhex', 'calc']),
        input: z.string().max(4000).optional().default(''),
        algorithm: z.enum(['sha256', 'sha512', 'md5']).optional().default('sha256'),
        length: z.number().int().min(8).max(64).optional().default(16),
      });
      const parsed = schema.safeParse(req.body || {});
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid utility payload.' });
        return;
      }
      const { action, input, algorithm, length } = parsed.data;

      switch (action) {
        case 'base64_encode':
          res.json({ ok: true, result: Buffer.from(input, 'utf8').toString('base64') });
          return;
        case 'base64_decode':
          res.json({ ok: true, result: Buffer.from(input, 'base64').toString('utf8') });
          return;
        case 'hash': {
          if (!input) {
            res.status(400).json({ error: 'Input text is required to compute cryptographic hash.' });
            return;
          }
          res.json({
            ok: true,
            algorithm,
            result: crypto.createHash(algorithm).update(input, 'utf8').digest('hex'),
          });
          return;
        }
        case 'passgen': {
          const charset = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%^&*-_';
          const bytes = crypto.randomBytes(length);
          let pw = '';
          for (let i = 0; i < length; i++) pw += charset[bytes[i] % charset.length];
          res.json({ ok: true, result: pw, length });
          return;
        }
        case 'colorhex': {
          const col = parseHexColorRgb(input || '#F5C451');
          if (!col) {
            res.status(400).json({ error: 'Invalid HEX color code (expected #RRGGBB or #RGB).' });
            return;
          }
          res.json({
            ok: true,
            color: col,
            result: `${col.hex} | rgb(${col.r}, ${col.g}, ${col.b}) | ${col.hsl}`,
          });
          return;
        }
        case 'calc': {
          const val = safeEvaluateMath(input);
          res.json({ ok: true, result: String(val), numeric: val });
          return;
        }
      }
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Utility operation failed.' });
    }
  });
}
