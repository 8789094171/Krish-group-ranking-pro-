import { and, desc, eq, lt, or, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  groups,
  voiceChatSessions,
  voiceInviteAuditLogs,
  voiceInviteEvents,
  voiceInviteSettings,
  voiceInviteStats,
} from '../db/schema.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import { isAuthorizedTelegramAdmin } from './broadcast.ts';
import {
  answerTelegramCallbackQuery,
  editTelegramMessageText,
  isTelegramChatAdministrator,
  sendTelegramDocumentBuffer,
  sendTelegramMessage,
} from './telegram.ts';

// ============================================================
// KRISH GROUP RANKING PRO — VOICE CHAT INVITE TRACKER ENGINE
// ============================================================

export const VOICE_INVITE_COMMAND_LIST = [
  'voiceinvite',
  'voiceinviteon',
  'voiceinviteoff',
  'voiceinvites',
  'voiceinviteinfo',
  'voiceinvitelog',
  'voicechatstats',
  'voiceleaderboard',
  'voiceinvitetop',
  'voiceinviteexport',
  'voiceinviteclear',
  'voiceactive',
  'voicehistory',
  'voiceparticipants',
  'voiceadminstats',
  'voicechatreport',
  'voiceinvitehelp',
] as const;

export const VOICE_INVITE_COMMAND_NAMES: ReadonlySet<string> = new Set(
  VOICE_INVITE_COMMAND_LIST
);

export interface TelegramIdentityInput {
  id?: number | string | null;
  is_bot?: boolean;
  first_name?: string | null;
  last_name?: string | null;
  username?: string | null;
}

export interface TelegramVoiceChatMessage {
  message_id?: number;
  date?: number;
  from?: TelegramIdentityInput;
  chat: {
    id: number | string;
    type: string;
    title?: string;
    username?: string;
  };
  reply_to_message?: {
    message_id?: number;
    from?: TelegramIdentityInput;
  };
  video_chat_scheduled?: { start_date: number };
  video_chat_started?: Record<string, unknown>;
  video_chat_ended?: { duration: number };
  video_chat_participants_invited?: { users?: TelegramIdentityInput[] };
  voice_chat_scheduled?: { start_date: number };
  voice_chat_started?: Record<string, unknown>;
  voice_chat_ended?: { duration: number };
  voice_chat_participants_invited?: { users?: TelegramIdentityInput[] };
}

export type LeaderboardPeriodType = 'daily' | 'weekly' | 'monthly' | 'all_time';

export interface NormalizedIdentity {
  id: string;
  firstName: string;
  lastName: string;
  username: string; // without @ or 'Not Available'
  displayName: string;
  hasRealId: boolean;
}

export function normalizeTelegramIdentity(
  raw?: TelegramIdentityInput | null
): NormalizedIdentity {
  if (!raw) {
    return {
      id: 'Not Available',
      firstName: 'Unknown',
      lastName: '',
      username: 'Not Available',
      displayName: 'Unknown',
      hasRealId: false,
    };
  }

  const rawId =
    raw.id !== undefined && raw.id !== null && String(raw.id).trim() !== ''
      ? String(raw.id).trim()
      : '';
  const firstName = (raw.first_name || '').trim();
  const lastName = (raw.last_name || '').trim();
  const username = (raw.username || '').replace(/^@+/, '').trim();
  const fullName = [firstName, lastName].filter(Boolean).join(' ').trim();

  return {
    id: rawId || 'Not Available',
    firstName: firstName || (username ? `@${username}` : 'Unknown'),
    lastName,
    username: username || 'Not Available',
    displayName: fullName || (username ? `@${username}` : 'Unknown'),
    hasRealId: Boolean(rawId && /^-?\d+$/.test(rawId)),
  };
}

export function getVoicePeriodKeys(date: Date = new Date()): {
  dateKey: string;
  weekKey: string;
  monthKey: string;
} {
  const utcYear = date.getUTCFullYear();
  const utcMonth = String(date.getUTCMonth() + 1).padStart(2, '0');
  const utcDay = String(date.getUTCDate()).padStart(2, '0');
  const dateKey = `${utcYear}-${utcMonth}-${utcDay}`;
  const monthKey = `${utcYear}-${utcMonth}`;

  // ISO-8601 week key YYYY-Www
  const tmp = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())
  );
  const dayNum = tmp.getUTCDay() || 7;
  tmp.setUTCDate(tmp.getUTCDate() + 4 - dayNum);
  const weekYear = tmp.getUTCFullYear();
  const yearStart = new Date(Date.UTC(weekYear, 0, 1));
  const weekNo = Math.ceil(((tmp.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  const weekKey = `${weekYear}-W${String(weekNo).padStart(2, '0')}`;

  return { dateKey, weekKey, monthKey };
}

function formatUtcEventTime(date: Date): string {
  return date.toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
}

function formatUsernameForCard(username: string): string {
  if (!username || username === 'Not Available' || username === 'Unknown') {
    return 'Not Available';
  }
  return username.startsWith('@') ? username : `@${username}`;
}

export function formatVoiceInviteNotificationCard(params: {
  inviterName: string;
  inviterUsername: string;
  inviterId: string;
  inviteeName: string;
  inviteeUsername: string;
  inviteeId: string;
  groupName: string;
  groupId: string;
  eventTime: string;
  eventType: string;
  verificationStatus: string;
}): string {
  return [
    '╭━━━━━━━━━━━━━━━━━━━━╮',
    '🎙️ VOICE CHAT INVITE',
    '╰━━━━━━━━━━━━━━━━━━━━╯',
    '',
    '👤 INVITER INFORMATION',
    `• Name: ${params.inviterName || 'Unknown'}`,
    `• Username: ${formatUsernameForCard(params.inviterUsername)}`,
    `• User ID: ${params.inviterId || 'Not Available'}`,
    '',
    '📨 INVITED USER',
    `• Name: ${params.inviteeName || 'Unknown'}`,
    `• Username: ${formatUsernameForCard(params.inviteeUsername)}`,
    `• User ID: ${params.inviteeId || 'Not Available'}`,
    '',
    '👥 GROUP INFORMATION',
    `• Group: ${params.groupName || 'Unknown Group'}`,
    `• Group ID: ${params.groupId || 'Not Available'}`,
    '',
    `🕒 EVENT TIME: ${params.eventTime}`,
    `📌 EVENT TYPE: ${params.eventType}`,
    `🔍 VERIFICATION: ${params.verificationStatus}`,
    '',
    '╰━━━━━━━━━━━━━━━━━━━━╯',
    '♛ KRISH GROUP RANKING PRO',
  ].join('\n');
}

function escapeCsvCell(val: unknown): string {
  const raw = val === null || val === undefined ? '' : String(val);
  const neutralized = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\n\r]/.test(neutralized)) {
    return `"${neutralized.replace(/"/g, '""')}"`;
  }
  return neutralized;
}

export async function getEffectiveVoiceInviteSetting(
  telegramChatId?: string | null
): Promise<{
  scopeKey: string;
  trackingEnabled: boolean;
  notificationsEnabled: boolean;
  logLifecycleEvents: boolean;
  notifyTargetChatId: string | null;
  retentionDays: number;
  hasGroupOverride: boolean;
}> {
  const [globalRow] = await db
    .select()
    .from(voiceInviteSettings)
    .where(eq(voiceInviteSettings.scopeKey, 'global'))
    .limit(1);

  const globalDefault = {
    trackingEnabled: globalRow ? globalRow.trackingEnabled : true,
    notificationsEnabled: globalRow ? globalRow.notificationsEnabled : true,
    logLifecycleEvents: globalRow ? globalRow.logLifecycleEvents : false,
    notifyTargetChatId: globalRow?.notifyTargetChatId ?? null,
    retentionDays: globalRow ? globalRow.retentionDays : 90,
  };

  if (!telegramChatId || telegramChatId === 'global' || telegramChatId === 'GLOBAL') {
    return {
      scopeKey: 'global',
      ...globalDefault,
      hasGroupOverride: false,
    };
  }

  const [groupRow] = await db
    .select()
    .from(voiceInviteSettings)
    .where(eq(voiceInviteSettings.scopeKey, String(telegramChatId)))
    .limit(1);

  if (!groupRow) {
    return {
      scopeKey: String(telegramChatId),
      ...globalDefault,
      hasGroupOverride: false,
    };
  }

  return {
    scopeKey: groupRow.scopeKey,
    trackingEnabled: globalDefault.trackingEnabled && groupRow.trackingEnabled,
    notificationsEnabled: globalDefault.notificationsEnabled && groupRow.notificationsEnabled,
    logLifecycleEvents: groupRow.logLifecycleEvents || globalDefault.logLifecycleEvents,
    notifyTargetChatId: groupRow.notifyTargetChatId ?? globalDefault.notifyTargetChatId,
    retentionDays: groupRow.retentionDays || globalDefault.retentionDays,
    hasGroupOverride: true,
  };
}

export async function upsertVoiceInviteSetting(params: {
  scopeKey: string;
  groupId?: number | null;
  groupTitle: string;
  trackingEnabled?: boolean;
  notificationsEnabled?: boolean;
  logLifecycleEvents?: boolean;
  notifyTargetChatId?: string | null;
  retentionDays?: number;
  actorId: string;
  actorName: string;
  auditAction: string;
  auditDetails?: Record<string, unknown>;
}) {
  const [existing] = await db
    .select()
    .from(voiceInviteSettings)
    .where(eq(voiceInviteSettings.scopeKey, params.scopeKey))
    .limit(1);

  const nextRetention =
    typeof params.retentionDays === 'number'
      ? Math.max(1, Math.min(3650, Math.trunc(params.retentionDays)))
      : existing?.retentionDays ?? 90;

  const nextValues = {
    scopeKey: params.scopeKey,
    groupId: params.groupId ?? existing?.groupId ?? null,
    groupTitle: params.groupTitle || existing?.groupTitle || 'Global Default',
    trackingEnabled: params.trackingEnabled ?? existing?.trackingEnabled ?? true,
    notificationsEnabled: params.notificationsEnabled ?? existing?.notificationsEnabled ?? true,
    logLifecycleEvents: params.logLifecycleEvents ?? existing?.logLifecycleEvents ?? false,
    notifyTargetChatId:
      params.notifyTargetChatId !== undefined
        ? params.notifyTargetChatId
        : existing?.notifyTargetChatId ?? null,
    retentionDays: nextRetention,
    updatedBy: params.actorName,
    updatedAt: new Date(),
  };

  const [saved] = await db
    .insert(voiceInviteSettings)
    .values(nextValues)
    .onConflictDoUpdate({
      target: voiceInviteSettings.scopeKey,
      set: nextValues,
    })
    .returning();

  await db.insert(voiceInviteAuditLogs).values({
    telegramChatId: params.scopeKey === 'global' ? 'GLOBAL' : params.scopeKey,
    groupTitle: nextValues.groupTitle,
    action: params.auditAction,
    actorId: params.actorId,
    actorName: params.actorName,
    detailsJson: params.auditDetails || {
      trackingEnabled: nextValues.trackingEnabled,
      notificationsEnabled: nextValues.notificationsEnabled,
      logLifecycleEvents: nextValues.logLifecycleEvents,
      retentionDays: nextValues.retentionDays,
    },
  });

  return saved;
}

async function incrementStatsCounters(params: {
  telegramChatId: string;
  groupTitle: string;
  inviter: NormalizedIdentity;
  eventTime: Date;
}) {
  const { dateKey, weekKey, monthKey } = getVoicePeriodKeys(params.eventTime);
  const periods: Array<{ periodType: LeaderboardPeriodType; periodKey: string }> = [
    { periodType: 'all_time', periodKey: 'all' },
    { periodType: 'daily', periodKey: dateKey },
    { periodType: 'weekly', periodKey: weekKey },
    { periodType: 'monthly', periodKey: monthKey },
  ];

  const rowsToUpsert: Array<{
    scope: 'global_user' | 'group_user' | 'group_total';
    periodType: LeaderboardPeriodType;
    periodKey: string;
    telegramChatId: string;
    groupTitle: string;
    telegramUserId: string;
    firstName: string;
    lastName: string;
    username: string;
    displayName: string;
  }> = [];

  for (const p of periods) {
    rowsToUpsert.push({
      scope: 'group_total',
      periodType: p.periodType,
      periodKey: p.periodKey,
      telegramChatId: params.telegramChatId,
      groupTitle: params.groupTitle,
      telegramUserId: 'GROUP',
      firstName: params.groupTitle,
      lastName: '',
      username: 'Not Available',
      displayName: params.groupTitle,
    });

    if (params.inviter.hasRealId) {
      rowsToUpsert.push({
        scope: 'group_user',
        periodType: p.periodType,
        periodKey: p.periodKey,
        telegramChatId: params.telegramChatId,
        groupTitle: params.groupTitle,
        telegramUserId: params.inviter.id,
        firstName: params.inviter.firstName,
        lastName: params.inviter.lastName,
        username: params.inviter.username,
        displayName: params.inviter.displayName,
      });

      rowsToUpsert.push({
        scope: 'global_user',
        periodType: p.periodType,
        periodKey: p.periodKey,
        telegramChatId: 'GLOBAL',
        groupTitle: 'All Tracked Groups',
        telegramUserId: params.inviter.id,
        firstName: params.inviter.firstName,
        lastName: params.inviter.lastName,
        username: params.inviter.username,
        displayName: params.inviter.displayName,
      });
    }
  }

  for (const row of rowsToUpsert) {
    await db
      .insert(voiceInviteStats)
      .values({
        ...row,
        inviteCount: 1,
        verifiedInviteCount: 1,
        lastInvitedAt: params.eventTime,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [
          voiceInviteStats.scope,
          voiceInviteStats.periodType,
          voiceInviteStats.periodKey,
          voiceInviteStats.telegramChatId,
          voiceInviteStats.telegramUserId,
        ],
        set: {
          groupTitle: row.groupTitle,
          firstName: row.firstName,
          lastName: row.lastName,
          username: row.username,
          displayName: row.displayName,
          inviteCount: sql`${voiceInviteStats.inviteCount} + 1`,
          verifiedInviteCount: sql`${voiceInviteStats.verifiedInviteCount} + 1`,
          lastInvitedAt: sql`GREATEST(${voiceInviteStats.lastInvitedAt}, ${params.eventTime})`,
          updatedAt: new Date(),
        },
      });
  }
}

export function isVoiceChatServiceMessage(msg?: TelegramVoiceChatMessage | null): boolean {
  if (!msg) return false;
  return Boolean(
    msg.video_chat_participants_invited ||
      msg.voice_chat_participants_invited ||
      msg.video_chat_started ||
      msg.voice_chat_started ||
      msg.video_chat_ended ||
      msg.voice_chat_ended ||
      msg.video_chat_scheduled ||
      msg.voice_chat_scheduled
  );
}

export async function processTelegramVoiceChatUpdate(params: {
  updateId: number;
  message?: TelegramVoiceChatMessage | null;
  ensureGroupRegistered?: (chatId: string) => Promise<typeof groups.$inferSelect | null>;
}): Promise<{
  handled: boolean;
  reason: string;
  eventsRecorded: number;
  notificationSent: boolean;
}> {
  const msg = params.message;
  if (!msg || !isVoiceChatServiceMessage(msg)) {
    return {
      handled: false,
      reason: 'not_voice_chat_service_message',
      eventsRecorded: 0,
      notificationSent: false,
    };
  }

  const chatId = String(msg.chat.id);
  const isGroup = msg.chat.type === 'group' || msg.chat.type === 'supergroup';
  let groupRow: typeof groups.$inferSelect | null = null;
  if (isGroup && params.ensureGroupRegistered) {
    groupRow = await params.ensureGroupRegistered(chatId).catch(() => null);
  }
  const groupTitle = groupRow?.title || msg.chat.title || `Group ${chatId}`;
  const eventTimestamp =
    typeof msg.date === 'number' && msg.date > 0 ? new Date(msg.date * 1000) : new Date();
  const { dateKey, weekKey, monthKey } = getVoicePeriodKeys(eventTimestamp);
  const settings = await getEffectiveVoiceInviteSetting(chatId);

  const invitedPayload =
    msg.video_chat_participants_invited || msg.voice_chat_participants_invited;
  const startedPayload = msg.video_chat_started || msg.voice_chat_started;
  const endedPayload = msg.video_chat_ended || msg.voice_chat_ended;
  const scheduledPayload = msg.video_chat_scheduled || msg.voice_chat_scheduled;

  // 1. Verified Voice/Video Chat Participant Invite(s)
  if (invitedPayload) {
    if (!settings.trackingEnabled) {
      return {
        handled: true,
        reason: 'voice_invite_tracking_disabled',
        eventsRecorded: 0,
        notificationSent: false,
      };
    }

    const inviter = normalizeTelegramIdentity(msg.from);
    const rawInvitees = Array.isArray(invitedPayload.users) ? invitedPayload.users : [];
    const inviteesToRecord: NormalizedIdentity[] =
      rawInvitees.length > 0
        ? rawInvitees.map((u) => normalizeTelegramIdentity(u))
        : [normalizeTelegramIdentity(null)];

    const msgIdPart = msg.message_id ? `m${msg.message_id}` : `u${params.updateId}`;
    let eventsRecorded = 0;
    let notificationSent = false;
    const insertedEventRows: Array<{
      id: number;
      invitee: NormalizedIdentity;
      verificationStatus: string;
    }> = [];

    for (let i = 0; i < inviteesToRecord.length; i += 1) {
      const invitee = inviteesToRecord[i];
      const inviteeKey = invitee.hasRealId ? invitee.id : `unknown_${i}`;
      const dedupKey = `tg_vcinv_${chatId}_${msgIdPart}_${inviteeKey}`;

      const verificationStatus =
        rawInvitees.length === 0
          ? 'Partial Identity (Telegram omitted invited user details)'
          : !inviter.hasRealId
          ? 'Partial Identity (Telegram omitted inviter details)'
          : 'Verified (Telegram Bot API)';

      const inserted = await db
        .insert(voiceInviteEvents)
        .values({
          dedupKey,
          eventType: 'video_chat_participants_invited',
          eventSource: 'telegram_bot_api',
          verificationStatus,
          groupId: groupRow?.id ?? null,
          telegramChatId: chatId,
          groupTitle,
          telegramUpdateId: params.updateId || null,
          telegramMessageId: msg.message_id ?? null,
          inviterId: inviter.id,
          inviterFirstName: inviter.firstName,
          inviterLastName: inviter.lastName,
          inviterUsername: inviter.username,
          inviterDisplayName: inviter.displayName,
          inviteeId: invitee.id,
          inviteeFirstName: invitee.firstName,
          inviteeLastName: invitee.lastName,
          inviteeUsername: invitee.username,
          inviteeDisplayName: invitee.displayName,
          isVerifiedInvite: true,
          eventDate: dateKey,
          eventWeek: weekKey,
          eventMonth: monthKey,
          notificationSent: false,
          metadataJson: {
            chatType: msg.chat.type,
            totalInBatch: inviteesToRecord.length,
          },
          eventTimestamp,
        })
        .onConflictDoNothing({ target: voiceInviteEvents.dedupKey })
        .returning({ id: voiceInviteEvents.id });

      if (inserted.length > 0) {
        eventsRecorded += 1;
        insertedEventRows.push({
          id: inserted[0].id,
          invitee,
          verificationStatus,
        });

        await incrementStatsCounters({
          telegramChatId: chatId,
          groupTitle,
          inviter,
          eventTime: eventTimestamp,
        });
      }
    }

    // Update active session invite counter if a session row exists
    if (eventsRecorded > 0) {
      await db
        .insert(voiceChatSessions)
        .values({
          telegramChatId: chatId,
          groupId: groupRow?.id ?? null,
          groupTitle,
          status: 'active',
          startedAt: eventTimestamp,
          inviteCountDuringSession: eventsRecorded,
          lastEventSource: 'telegram_bot_api',
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: voiceChatSessions.telegramChatId,
          set: {
            groupTitle,
            groupId: groupRow?.id ?? null,
            inviteCountDuringSession: sql`${voiceChatSessions.inviteCountDuringSession} + ${eventsRecorded}`,
            updatedAt: new Date(),
          },
        });
    }

    // Send exact automatic notification card(s) only for newly deduplicated records
    if (insertedEventRows.length > 0 && settings.notificationsEnabled) {
      const targetChatId = settings.notifyTargetChatId || chatId;
      const eventTimeStr = formatUtcEventTime(eventTimestamp);
      const cardsToSend = insertedEventRows.slice(0, 3);
      for (const row of cardsToSend) {
        const cardText = formatVoiceInviteNotificationCard({
          inviterName: inviter.displayName,
          inviterUsername: inviter.username,
          inviterId: inviter.id,
          inviteeName: row.invitee.displayName,
          inviteeUsername: row.invitee.username,
          inviteeId: row.invitee.id,
          groupName: groupTitle,
          groupId: chatId,
          eventTime: eventTimeStr,
          eventType: 'Voice Chat Invite',
          verificationStatus: row.verificationStatus,
        });
        const sent = await sendTelegramMessage({
          chatId: targetChatId,
          text: cardText,
        });
        if (sent.ok) {
          notificationSent = true;
          await db
            .update(voiceInviteEvents)
            .set({
              notificationSent: true,
              notificationMessageId: sent.messageId ?? null,
            })
            .where(eq(voiceInviteEvents.id, row.id));
        }
      }

      if (insertedEventRows.length > 3) {
        await sendTelegramMessage({
          chatId: targetChatId,
          text: `🎙️ +${insertedEventRows.length - 3} additional invited user(s) from ${inviter.displayName} were logged in KRISH GROUP RANKING PRO.`,
        });
      }
    }

    return {
      handled: true,
      reason:
        eventsRecorded > 0
          ? 'voice_chat_participants_invited_recorded'
          : 'voice_chat_invite_duplicate_ignored',
      eventsRecorded,
      notificationSent,
    };
  }

  // 2. Voice/Video Chat Lifecycle Events (Started / Ended / Scheduled)
  // Recorded into voice_chat_sessions (and optionally voice_invite_events), NEVER counted as invites.
  const actor = normalizeTelegramIdentity(msg.from);
  const msgIdPart = msg.message_id ? `m${msg.message_id}` : `u${params.updateId}`;

  if (startedPayload) {
    await db
      .insert(voiceChatSessions)
      .values({
        telegramChatId: chatId,
        groupId: groupRow?.id ?? null,
        groupTitle,
        status: 'active',
        startedAt: eventTimestamp,
        endedAt: null,
        durationSeconds: null,
        startedByUserId: actor.id,
        startedByName: actor.displayName,
        inviteCountDuringSession: 0,
        lastEventSource: 'telegram_bot_api',
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: voiceChatSessions.telegramChatId,
        set: {
          groupId: groupRow?.id ?? null,
          groupTitle,
          status: 'active',
          startedAt: eventTimestamp,
          endedAt: null,
          durationSeconds: null,
          startedByUserId: actor.id,
          startedByName: actor.displayName,
          inviteCountDuringSession: 0,
          lastEventSource: 'telegram_bot_api',
          updatedAt: new Date(),
        },
      });

    if (settings.trackingEnabled) {
      await db
        .insert(voiceInviteEvents)
        .values({
          dedupKey: `tg_vcstart_${chatId}_${msgIdPart}`,
          eventType: 'video_chat_started',
          eventSource: 'telegram_bot_api',
          verificationStatus: 'Session Lifecycle (Not an Invite)',
          groupId: groupRow?.id ?? null,
          telegramChatId: chatId,
          groupTitle,
          telegramUpdateId: params.updateId || null,
          telegramMessageId: msg.message_id ?? null,
          inviterId: actor.id,
          inviterFirstName: actor.firstName,
          inviterLastName: actor.lastName,
          inviterUsername: actor.username,
          inviterDisplayName: actor.displayName,
          inviteeId: 'Not Available',
          inviteeFirstName: 'Session Started',
          inviteeLastName: '',
          inviteeUsername: 'Not Available',
          inviteeDisplayName: 'Voice Chat Started',
          isVerifiedInvite: false,
          eventDate: dateKey,
          eventWeek: weekKey,
          eventMonth: monthKey,
          notificationSent: false,
          eventTimestamp,
        })
        .onConflictDoNothing({ target: voiceInviteEvents.dedupKey });
    }

    return {
      handled: true,
      reason: 'video_chat_started_recorded',
      eventsRecorded: 0,
      notificationSent: false,
    };
  }

  if (endedPayload) {
    const durationSec = Math.max(0, Math.trunc(Number(endedPayload.duration) || 0));
    await db
      .insert(voiceChatSessions)
      .values({
        telegramChatId: chatId,
        groupId: groupRow?.id ?? null,
        groupTitle,
        status: 'ended',
        endedAt: eventTimestamp,
        durationSeconds: durationSec,
        lastEventSource: 'telegram_bot_api',
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: voiceChatSessions.telegramChatId,
        set: {
          groupId: groupRow?.id ?? null,
          groupTitle,
          status: 'ended',
          endedAt: eventTimestamp,
          durationSeconds: durationSec,
          lastEventSource: 'telegram_bot_api',
          updatedAt: new Date(),
        },
      });

    if (settings.trackingEnabled) {
      await db
        .insert(voiceInviteEvents)
        .values({
          dedupKey: `tg_vcend_${chatId}_${msgIdPart}`,
          eventType: 'video_chat_ended',
          eventSource: 'telegram_bot_api',
          verificationStatus: 'Session Lifecycle (Not an Invite)',
          groupId: groupRow?.id ?? null,
          telegramChatId: chatId,
          groupTitle,
          telegramUpdateId: params.updateId || null,
          telegramMessageId: msg.message_id ?? null,
          inviterId: actor.id,
          inviterFirstName: actor.firstName,
          inviterLastName: actor.lastName,
          inviterUsername: actor.username,
          inviterDisplayName: actor.displayName,
          inviteeId: 'Not Available',
          inviteeFirstName: 'Session Ended',
          inviteeLastName: '',
          inviteeUsername: 'Not Available',
          inviteeDisplayName: `Ended (${durationSec}s)`,
          isVerifiedInvite: false,
          eventDate: dateKey,
          eventWeek: weekKey,
          eventMonth: monthKey,
          notificationSent: false,
          metadataJson: { durationSeconds: durationSec },
          eventTimestamp,
        })
        .onConflictDoNothing({ target: voiceInviteEvents.dedupKey });
    }

    return {
      handled: true,
      reason: 'video_chat_ended_recorded',
      eventsRecorded: 0,
      notificationSent: false,
    };
  }

  if (scheduledPayload) {
    const scheduledFor =
      typeof scheduledPayload.start_date === 'number' && scheduledPayload.start_date > 0
        ? new Date(scheduledPayload.start_date * 1000)
        : eventTimestamp;

    await db
      .insert(voiceChatSessions)
      .values({
        telegramChatId: chatId,
        groupId: groupRow?.id ?? null,
        groupTitle,
        status: 'scheduled',
        scheduledFor,
        startedByUserId: actor.id,
        startedByName: actor.displayName,
        lastEventSource: 'telegram_bot_api',
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: voiceChatSessions.telegramChatId,
        set: {
          groupId: groupRow?.id ?? null,
          groupTitle,
          status: 'scheduled',
          scheduledFor,
          startedByUserId: actor.id,
          startedByName: actor.displayName,
          lastEventSource: 'telegram_bot_api',
          updatedAt: new Date(),
        },
      });

    if (settings.trackingEnabled) {
      await db
        .insert(voiceInviteEvents)
        .values({
          dedupKey: `tg_vcsched_${chatId}_${msgIdPart}`,
          eventType: 'video_chat_scheduled',
          eventSource: 'telegram_bot_api',
          verificationStatus: 'Session Lifecycle (Not an Invite)',
          groupId: groupRow?.id ?? null,
          telegramChatId: chatId,
          groupTitle,
          telegramUpdateId: params.updateId || null,
          telegramMessageId: msg.message_id ?? null,
          inviterId: actor.id,
          inviterFirstName: actor.firstName,
          inviterLastName: actor.lastName,
          inviterUsername: actor.username,
          inviterDisplayName: actor.displayName,
          inviteeId: 'Not Available',
          inviteeFirstName: 'Scheduled',
          inviteeLastName: '',
          inviteeUsername: 'Not Available',
          inviteeDisplayName: `Scheduled for ${formatUtcEventTime(scheduledFor)}`,
          isVerifiedInvite: false,
          eventDate: dateKey,
          eventWeek: weekKey,
          eventMonth: monthKey,
          notificationSent: false,
          metadataJson: { scheduledFor: scheduledFor.toISOString() },
          eventTimestamp,
        })
        .onConflictDoNothing({ target: voiceInviteEvents.dedupKey });
    }

    return {
      handled: true,
      reason: 'video_chat_scheduled_recorded',
      eventsRecorded: 0,
      notificationSent: false,
    };
  }

  return {
    handled: false,
    reason: 'unhandled_voice_chat_payload',
    eventsRecorded: 0,
    notificationSent: false,
  };
}

export async function ingestMtprotoVoiceEvent(params: {
  externalEventId: string;
  eventType?: 'mtproto_invite' | 'video_chat_participants_invited';
  telegramChatId: string;
  groupTitle?: string;
  inviter?: TelegramIdentityInput | null;
  invitee?: TelegramIdentityInput | null;
  eventTimestampIso?: string;
  verificationNote?: string;
}): Promise<{
  recorded: boolean;
  duplicate: boolean;
  notificationSent: boolean;
  eventId?: number;
}> {
  const chatId = String(params.telegramChatId).trim();
  const [groupRow] = await db
    .select()
    .from(groups)
    .where(eq(groups.telegramChatId, chatId))
    .limit(1);
  const groupTitle =
    groupRow?.title || (params.groupTitle || '').trim() || `Group ${chatId}`;
  const settings = await getEffectiveVoiceInviteSetting(chatId);
  if (!settings.trackingEnabled) {
    return { recorded: false, duplicate: false, notificationSent: false };
  }

  const inviter = normalizeTelegramIdentity(params.inviter);
  const invitee = normalizeTelegramIdentity(params.invitee);
  const parsedTs = params.eventTimestampIso ? Date.parse(params.eventTimestampIso) : NaN;
  const eventTimestamp = Number.isFinite(parsedTs) ? new Date(parsedTs) : new Date();
  const { dateKey, weekKey, monthKey } = getVoicePeriodKeys(eventTimestamp);
  const cleanExternal = params.externalEventId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
  const dedupKey = `mtproto_${chatId}_${cleanExternal}`;
  const verificationStatus =
    (params.verificationNote || '').trim() || 'Verified (MTProto Bridge)';

  const inserted = await db
    .insert(voiceInviteEvents)
    .values({
      dedupKey,
      eventType: params.eventType || 'mtproto_invite',
      eventSource: 'mtproto_bridge',
      verificationStatus,
      groupId: groupRow?.id ?? null,
      telegramChatId: chatId,
      groupTitle,
      inviterId: inviter.id,
      inviterFirstName: inviter.firstName,
      inviterLastName: inviter.lastName,
      inviterUsername: inviter.username,
      inviterDisplayName: inviter.displayName,
      inviteeId: invitee.id,
      inviteeFirstName: invitee.firstName,
      inviteeLastName: invitee.lastName,
      inviteeUsername: invitee.username,
      inviteeDisplayName: invitee.displayName,
      isVerifiedInvite: true,
      eventDate: dateKey,
      eventWeek: weekKey,
      eventMonth: monthKey,
      notificationSent: false,
      eventTimestamp,
    })
    .onConflictDoNothing({ target: voiceInviteEvents.dedupKey })
    .returning({ id: voiceInviteEvents.id });

  if (inserted.length === 0) {
    return { recorded: false, duplicate: true, notificationSent: false };
  }

  await incrementStatsCounters({
    telegramChatId: chatId,
    groupTitle,
    inviter,
    eventTime: eventTimestamp,
  });

  let notificationSent = false;
  if (settings.notificationsEnabled) {
    const targetChatId = settings.notifyTargetChatId || chatId;
    const sent = await sendTelegramMessage({
      chatId: targetChatId,
      text: formatVoiceInviteNotificationCard({
        inviterName: inviter.displayName,
        inviterUsername: inviter.username,
        inviterId: inviter.id,
        inviteeName: invitee.displayName,
        inviteeUsername: invitee.username,
        inviteeId: invitee.id,
        groupName: groupTitle,
        groupId: chatId,
        eventTime: formatUtcEventTime(eventTimestamp),
        eventType: 'Voice Chat Invite (MTProto)',
        verificationStatus,
      }),
    });
    if (sent.ok) {
      notificationSent = true;
      await db
        .update(voiceInviteEvents)
        .set({ notificationSent: true, notificationMessageId: sent.messageId ?? null })
        .where(eq(voiceInviteEvents.id, inserted[0].id));
    }
  }

  return {
    recorded: true,
    duplicate: false,
    notificationSent,
    eventId: inserted[0].id,
  };
}

// ============================================================
// QUERIES, LEADERBOARD, EXPORT & RETENTION CLEANUP
// ============================================================

export function getPeriodKeyForType(
  periodType: LeaderboardPeriodType,
  date: Date = new Date()
): string {
  if (periodType === 'all_time') return 'all';
  const keys = getVoicePeriodKeys(date);
  if (periodType === 'daily') return keys.dateKey;
  if (periodType === 'weekly') return keys.weekKey;
  return keys.monthKey;
}

export async function queryVoiceInviteLeaderboard(params: {
  periodType: LeaderboardPeriodType;
  telegramChatId?: string | null;
  limit?: number;
}) {
  const periodKey = getPeriodKeyForType(params.periodType);
  const limit = Math.max(1, Math.min(100, params.limit ?? 20));
  const isGroupScope =
    Boolean(params.telegramChatId) &&
    params.telegramChatId !== 'GLOBAL' &&
    params.telegramChatId !== 'global';

  const rows = await db
    .select()
    .from(voiceInviteStats)
    .where(
      and(
        eq(voiceInviteStats.scope, isGroupScope ? 'group_user' : 'global_user'),
        eq(voiceInviteStats.periodType, params.periodType),
        eq(voiceInviteStats.periodKey, periodKey),
        eq(
          voiceInviteStats.telegramChatId,
          isGroupScope ? String(params.telegramChatId) : 'GLOBAL'
        )
      )
    )
    .orderBy(desc(voiceInviteStats.verifiedInviteCount), desc(voiceInviteStats.lastInvitedAt))
    .limit(limit);

  const topGroups = isGroupScope
    ? []
    : await db
        .select()
        .from(voiceInviteStats)
        .where(
          and(
            eq(voiceInviteStats.scope, 'group_total'),
            eq(voiceInviteStats.periodType, params.periodType),
            eq(voiceInviteStats.periodKey, periodKey)
          )
        )
        .orderBy(desc(voiceInviteStats.verifiedInviteCount), desc(voiceInviteStats.lastInvitedAt))
        .limit(10);

  return { periodType: params.periodType, periodKey, leaders: rows, topGroups };
}

export async function queryInviterProfile(params: {
  inviterId: string;
  telegramChatId?: string | null;
}) {
  const keys = getVoicePeriodKeys();
  const isGroupScope =
    Boolean(params.telegramChatId) &&
    params.telegramChatId !== 'GLOBAL' &&
    params.telegramChatId !== 'global';
  const targetChat = isGroupScope ? String(params.telegramChatId) : 'GLOBAL';
  const targetScope = isGroupScope ? 'group_user' : 'global_user';

  const statRows = await db
    .select()
    .from(voiceInviteStats)
    .where(
      and(
        eq(voiceInviteStats.scope, targetScope),
        eq(voiceInviteStats.telegramChatId, targetChat),
        eq(voiceInviteStats.telegramUserId, params.inviterId)
      )
    );

  const countFor = (periodType: LeaderboardPeriodType, periodKey: string) =>
    statRows.find((r) => r.periodType === periodType && r.periodKey === periodKey)
      ?.verifiedInviteCount ?? 0;

  const recentEvents = await db
    .select()
    .from(voiceInviteEvents)
    .where(
      isGroupScope
        ? and(
            eq(voiceInviteEvents.inviterId, params.inviterId),
            eq(voiceInviteEvents.telegramChatId, String(params.telegramChatId)),
            eq(voiceInviteEvents.isVerifiedInvite, true)
          )
        : and(
            eq(voiceInviteEvents.inviterId, params.inviterId),
            eq(voiceInviteEvents.isVerifiedInvite, true)
          )
    )
    .orderBy(desc(voiceInviteEvents.eventTimestamp))
    .limit(20);

  const groupBreakdown = await db
    .select({
      telegramChatId: voiceInviteStats.telegramChatId,
      groupTitle: voiceInviteStats.groupTitle,
      verifiedInviteCount: voiceInviteStats.verifiedInviteCount,
      lastInvitedAt: voiceInviteStats.lastInvitedAt,
    })
    .from(voiceInviteStats)
    .where(
      and(
        eq(voiceInviteStats.scope, 'group_user'),
        eq(voiceInviteStats.periodType, 'all_time'),
        eq(voiceInviteStats.periodKey, 'all'),
        eq(voiceInviteStats.telegramUserId, params.inviterId)
      )
    )
    .orderBy(desc(voiceInviteStats.verifiedInviteCount))
    .limit(15);

  const latestStat = statRows[0];
  const latestEvent = recentEvents[0];

  return {
    inviterId: params.inviterId,
    displayName:
      latestStat?.displayName || latestEvent?.inviterDisplayName || 'Unknown',
    username: latestStat?.username || latestEvent?.inviterUsername || 'Not Available',
    dailyCount: countFor('daily', keys.dateKey),
    weeklyCount: countFor('weekly', keys.weekKey),
    monthlyCount: countFor('monthly', keys.monthKey),
    allTimeCount: countFor('all_time', 'all'),
    lastInvitedAt: latestStat?.lastInvitedAt || latestEvent?.eventTimestamp || null,
    groupBreakdown,
    recentEvents,
  };
}

export async function generateVoiceInvitesCsv(params: {
  telegramChatId?: string | null;
  limit?: number;
}): Promise<{ csv: string; rowCount: number; filename: string }> {
  const limit = Math.max(1, Math.min(5000, params.limit ?? 2000));
  const isGroupScope =
    Boolean(params.telegramChatId) &&
    params.telegramChatId !== 'GLOBAL' &&
    params.telegramChatId !== 'global';

  const rows = await db
    .select()
    .from(voiceInviteEvents)
    .where(
      isGroupScope
        ? eq(voiceInviteEvents.telegramChatId, String(params.telegramChatId))
        : undefined
    )
    .orderBy(desc(voiceInviteEvents.eventTimestamp))
    .limit(limit);

  const headers = [
    'ID',
    'Event Type',
    'Verification Status',
    'Event Source',
    'Is Verified Invite',
    'Group Name',
    'Group ID',
    'Inviter Name',
    'Inviter Username',
    'Inviter ID',
    'Invitee Name',
    'Invitee Username',
    'Invitee ID',
    'Notification Sent',
    'Event Timestamp (UTC)',
  ];

  const lines = rows.map((r) =>
    [
      r.id,
      r.eventType,
      r.verificationStatus,
      r.eventSource,
      r.isVerifiedInvite ? 'YES' : 'NO',
      r.groupTitle,
      r.telegramChatId,
      r.inviterDisplayName,
      r.inviterUsername,
      r.inviterId,
      r.inviteeDisplayName,
      r.inviteeUsername,
      r.inviteeId,
      r.notificationSent ? 'YES' : 'NO',
      r.eventTimestamp.toISOString(),
    ]
      .map(escapeCsvCell)
      .join(',')
  );

  const dateTag = new Date().toISOString().slice(0, 10);
  const scopeSlug = isGroupScope
    ? String(params.telegramChatId).replace(/[^0-9-]/g, '')
    : 'global';
  return {
    csv: [headers.map(escapeCsvCell).join(','), ...lines].join('\n'),
    rowCount: rows.length,
    filename: `krish-voice-invites-${scopeSlug}-${dateTag}.csv`,
  };
}

export async function clearVoiceInviteHistory(params: {
  telegramChatId?: string | null;
  actorId: string;
  actorName: string;
}): Promise<{ deletedEvents: number; deletedStats: number }> {
  const isGroupScope =
    Boolean(params.telegramChatId) &&
    params.telegramChatId !== 'GLOBAL' &&
    params.telegramChatId !== 'global';

  const deletedEventsRows = await db
    .delete(voiceInviteEvents)
    .where(
      isGroupScope
        ? eq(voiceInviteEvents.telegramChatId, String(params.telegramChatId))
        : undefined
    )
    .returning({ id: voiceInviteEvents.id });

  const deletedStatsRows = isGroupScope
    ? await db
        .delete(voiceInviteStats)
        .where(eq(voiceInviteStats.telegramChatId, String(params.telegramChatId)))
        .returning({ id: voiceInviteStats.id })
    : await db.delete(voiceInviteStats).returning({ id: voiceInviteStats.id });

  await db.insert(voiceInviteAuditLogs).values({
    telegramChatId: isGroupScope ? String(params.telegramChatId) : 'GLOBAL',
    groupTitle: isGroupScope ? `Group ${params.telegramChatId}` : 'All Groups (Global)',
    action: 'history_cleared',
    actorId: params.actorId,
    actorName: params.actorName,
    detailsJson: {
      deletedEvents: deletedEventsRows.length,
      deletedStats: deletedStatsRows.length,
    },
  });

  return {
    deletedEvents: deletedEventsRows.length,
    deletedStats: deletedStatsRows.length,
  };
}

export async function purgeExpiredVoiceInviteData(): Promise<{
  purgedEvents: number;
  retentionDays: number;
}> {
  const globalCfg = await getEffectiveVoiceInviteSetting('global');
  const retentionDays = Math.max(1, Math.min(3650, globalCfg.retentionDays || 90));
  const cutoff = new Date(Date.now() - retentionDays * 86400 * 1000);

  const deleted = await db
    .delete(voiceInviteEvents)
    .where(lt(voiceInviteEvents.eventTimestamp, cutoff))
    .returning({ id: voiceInviteEvents.id });

  if (deleted.length > 0) {
    await db.insert(voiceInviteAuditLogs).values({
      telegramChatId: 'GLOBAL',
      groupTitle: 'Global Retention Job',
      action: 'retention_purge',
      actorId: 'system',
      actorName: 'Automated Retention Worker',
      detailsJson: {
        retentionDays,
        purgedEvents: deleted.length,
        cutoff: cutoff.toISOString(),
      },
    });
  }

  return { purgedEvents: deleted.length, retentionDays };
}

// ============================================================
// TELEGRAM BOT COMMANDS (ALL 17 COMMANDS + INLINE CALLBACKS)
// ============================================================

async function checkVoiceCommandPermission(params: {
  chatId: number | string;
  chatType: string;
  userId?: number | string;
  username?: string;
}): Promise<{
  isPlatformAdmin: boolean;
  isGroupAdmin: boolean;
  canManageGroup: boolean;
}> {
  const plat = params.userId
    ? await isAuthorizedTelegramAdmin(params.userId, params.username).catch(() => ({
        authorized: false,
      }))
    : { authorized: false };
  const isGroup = params.chatType === 'group' || params.chatType === 'supergroup';
  const groupAdminCheck =
    isGroup && params.userId
      ? await isTelegramChatAdministrator(params.chatId, params.userId).catch(() => ({
          isAdmin: false,
        }))
      : { isAdmin: false };
  return {
    isPlatformAdmin: Boolean(plat.authorized),
    isGroupAdmin: Boolean(groupAdminCheck.isAdmin),
    canManageGroup: Boolean(plat.authorized || groupAdminCheck.isAdmin),
  };
}

function buildLeaderboardInlineKeyboard(
  activePeriod: LeaderboardPeriodType,
  chatIdStr: string
): Record<string, unknown> {
  const scopeToken = chatIdStr;
  const label = (p: LeaderboardPeriodType, text: string) =>
    p === activePeriod ? `• ${text} •` : text;
  return {
    inline_keyboard: [
      [
        { text: label('daily', 'Daily'), callback_data: `vi:lb:daily:${scopeToken}` },
        { text: label('weekly', 'Weekly'), callback_data: `vi:lb:weekly:${scopeToken}` },
        { text: label('monthly', 'Monthly'), callback_data: `vi:lb:monthly:${scopeToken}` },
      ],
      [
        { text: label('all_time', 'All-Time'), callback_data: `vi:lb:all_time:${scopeToken}` },
        { text: 'Recent Log', callback_data: `vi:log:0:${scopeToken}` },
        { text: 'Active VC', callback_data: `vi:active:${scopeToken}` },
      ],
    ],
  };
}

async function renderLeaderboardMessageHtml(params: {
  periodType: LeaderboardPeriodType;
  telegramChatId?: string | null;
  groupTitle?: string;
  limit?: number;
}): Promise<string> {
  const lb = await queryVoiceInviteLeaderboard({
    periodType: params.periodType,
    telegramChatId: params.telegramChatId,
    limit: params.limit ?? 10,
  });

  const periodTitle =
    params.periodType === 'daily'
      ? `Daily (${lb.periodKey})`
      : params.periodType === 'weekly'
      ? `Weekly (${lb.periodKey})`
      : params.periodType === 'monthly'
      ? `Monthly (${lb.periodKey})`
      : 'All-Time';

  const scopeTitle =
    params.telegramChatId && params.telegramChatId !== 'GLOBAL'
      ? params.groupTitle || `Group ${params.telegramChatId}`
      : 'Global (All Tracked Groups)';

  const medals = ['🥇', '🥈', '🥉'];
  const lines = [
    `🎙️ <b>VOICE CHAT INVITE LEADERBOARD</b>`,
    `• <b>Scope:</b> ${escapeHtml(scopeTitle)}`,
    `• <b>Period:</b> ${escapeHtml(periodTitle)}`,
    '',
  ];

  if (lb.leaders.length === 0) {
    lines.push(
      '<i>No verified Voice/Video Chat invitations recorded for this period yet.</i>'
    );
  } else {
    lb.leaders.forEach((row, idx) => {
      const rankIcon = medals[idx] || `#${idx + 1}`;
      const uname =
        row.username && row.username !== 'Not Available'
          ? ` (@${escapeHtml(row.username)})`
          : '';
      lines.push(
        `${rankIcon} <b>${escapeHtml(row.displayName)}</b>${uname} — <b>${row.verifiedInviteCount}</b> invite${row.verifiedInviteCount === 1 ? '' : 's'}`
      );
    });
  }

  if (lb.topGroups.length > 0) {
    lines.push('', '<b>Top Groups (Voice Invites)</b>');
    lb.topGroups.slice(0, 5).forEach((g, idx) => {
      lines.push(
        `${idx + 1}. <b>${escapeHtml(g.groupTitle)}</b> — <b>${g.verifiedInviteCount}</b>`
      );
    });
  }

  return lines.join('\n');
}

async function renderVoiceLogMessageHtml(params: {
  telegramChatId?: string | null;
  page: number;
}): Promise<{ text: string; hasMore: boolean }> {
  const pageSize = 8;
  const safePage = Math.max(0, params.page);
  const isGroupScope =
    Boolean(params.telegramChatId) &&
    params.telegramChatId !== 'GLOBAL' &&
    params.telegramChatId !== 'global';

  const rows = await db
    .select()
    .from(voiceInviteEvents)
    .where(
      isGroupScope
        ? eq(voiceInviteEvents.telegramChatId, String(params.telegramChatId))
        : undefined
    )
    .orderBy(desc(voiceInviteEvents.eventTimestamp))
    .limit(pageSize + 1)
    .offset(safePage * pageSize);

  const hasMore = rows.length > pageSize;
  const pageRows = rows.slice(0, pageSize);

  const lines = [
    `📜 <b>VOICE INVITE EVENT LOG</b> (Page ${safePage + 1})`,
    `• <b>Scope:</b> ${isGroupScope ? `Group <code>${escapeHtml(String(params.telegramChatId))}</code>` : 'Global'}`,
    '',
  ];

  if (pageRows.length === 0) {
    lines.push('<i>No voice chat invite or session events recorded yet.</i>');
  } else {
    for (const ev of pageRows) {
      const icon = ev.isVerifiedInvite ? '🎙️' : '📌';
      const inviterLabel =
        ev.inviterUsername !== 'Not Available'
          ? `${ev.inviterDisplayName} (@${ev.inviterUsername})`
          : ev.inviterDisplayName;
      const inviteeLabel =
        ev.inviteeUsername !== 'Not Available'
          ? `${ev.inviteeDisplayName} (@${ev.inviteeUsername})`
          : ev.inviteeDisplayName;
      lines.push(
        `${icon} <b>${escapeHtml(inviterLabel)}</b> → <b>${escapeHtml(inviteeLabel)}</b>\n   <i>${escapeHtml(ev.groupTitle)}</i> · ${escapeHtml(ev.verificationStatus)} · <code>${ev.eventTimestamp.toISOString().slice(0, 16).replace('T', ' ')} UTC</code>`
      );
    }
  }

  return { text: lines.join('\n'), hasMore };
}

export async function handleVoiceInviteCommand(params: {
  updateId: number;
  command: string;
  rawArgsText: string;
  args: string[];
  message: TelegramVoiceChatMessage;
  ensureGroupRegistered?: (chatId: string) => Promise<typeof groups.$inferSelect | null>;
}): Promise<{
  handled: boolean;
  failed?: boolean;
  reason: string;
  command: string;
  alreadySentMessageId?: number;
}> {
  const cmd = params.command.toLowerCase();
  const chat = params.message.chat;
  const chatIdStr = String(chat.id);
  const isGroup = chat.type === 'group' || chat.type === 'supergroup';
  const actor = normalizeTelegramIdentity(params.message.from);
  const perms = await checkVoiceCommandPermission({
    chatId: chat.id,
    chatType: chat.type,
    userId: params.message.from?.id ?? undefined,
    username: params.message.from?.username ?? undefined,
  });

  if (isGroup && params.ensureGroupRegistered) {
    await params.ensureGroupRegistered(chatIdStr).catch(() => null);
  }

  let groupTitle = chat.title || `Group ${chatIdStr}`;
  let groupDbId: number | null = null;
  if (isGroup) {
    const [gRow] = await db
      .select({ id: groups.id, title: groups.title })
      .from(groups)
      .where(eq(groups.telegramChatId, chatIdStr))
      .limit(1);
    if (gRow) {
      groupDbId = gRow.id;
      groupTitle = gRow.title;
    }
  }

  const scopeForQuery = isGroup ? chatIdStr : 'GLOBAL';
  let replyText = '';
  let replyMarkup: Record<string, unknown> | undefined;

  switch (cmd) {
    case 'voiceinvite': {
      const cfg = await getEffectiveVoiceInviteSetting(scopeForQuery);
      const [activeVc] = await db
        .select()
        .from(voiceChatSessions)
        .where(
          isGroup
            ? eq(voiceChatSessions.telegramChatId, chatIdStr)
            : eq(voiceChatSessions.status, 'active')
        )
        .orderBy(desc(voiceChatSessions.updatedAt))
        .limit(1);
      const myProfile = actor.hasRealId
        ? await queryInviterProfile({ inviterId: actor.id, telegramChatId: scopeForQuery })
        : null;

      replyText = [
        `👑 <b>KRISH GROUP RANKING PRO — VOICE INVITE TRACKER</b>`,
        `• <b>Scope:</b> ${isGroup ? escapeHtml(groupTitle) : 'Global Overview'}`,
        `• <b>Tracking:</b> ${cfg.trackingEnabled ? '🟢 ENABLED' : '🔴 DISABLED'}`,
        `• <b>Auto Notifications:</b> ${cfg.notificationsEnabled ? '🟢 ON' : '🟡 OFF'}`,
        `• <b>Voice Chat Status:</b> ${activeVc ? escapeHtml(activeVc.status.toUpperCase()) : 'No active session observed'}`,
        myProfile
          ? `• <b>Your Invites (${isGroup ? 'Group' : 'Global'}):</b> <b>${myProfile.allTimeCount}</b> total (<b>${myProfile.dailyCount}</b> today)`
          : '',
        '',
        'Use /voiceleaderboard, /voiceinvites, /voiceinvitelog, or /voiceinvitehelp.',
      ]
        .filter(Boolean)
        .join('\n');

      replyMarkup = {
        inline_keyboard: [
          [
            { text: '🏆 Leaderboard', callback_data: `vi:lb:all_time:${scopeForQuery}` },
            { text: '📜 Recent Log', callback_data: `vi:log:0:${scopeForQuery}` },
          ],
          [
            { text: '🎙️ Active VC', callback_data: `vi:active:${scopeForQuery}` },
            { text: 'ℹ️ Help', callback_data: `vi:help:${scopeForQuery}` },
          ],
        ],
      };
      break;
    }

    case 'voiceinviteon':
    case 'voiceinviteoff': {
      const enable = cmd === 'voiceinviteon';
      if (isGroup && !perms.canManageGroup) {
        replyText =
          '🚫 <b>Permission Denied</b>\nOnly verified <b>Group Administrators</b> or platform admins can toggle Voice Invite Tracker settings.';
        break;
      }
      if (!isGroup && !perms.isPlatformAdmin) {
        replyText =
          '🚫 <b>Permission Denied</b>\nGlobal tracker controls require an authorized platform administrator. Run this inside your group if you are a group admin.';
        break;
      }

      const subArg = (params.args[0] || '').toLowerCase();
      const targetScope = isGroup ? chatIdStr : 'global';
      const targetTitle = isGroup ? groupTitle : 'Global Default';
      const notifyOnly = subArg === 'notify' || subArg === 'notifications';

      const saved = await upsertVoiceInviteSetting({
        scopeKey: targetScope,
        groupId: groupDbId,
        groupTitle: targetTitle,
        trackingEnabled: notifyOnly ? undefined : enable,
        notificationsEnabled: notifyOnly ? enable : enable ? true : undefined,
        actorId: actor.id,
        actorName: actor.displayName,
        auditAction: notifyOnly
          ? `notifications_${enable ? 'enabled' : 'disabled'}`
          : `tracking_${enable ? 'enabled' : 'disabled'}`,
      });

      replyText = [
        `⚙️ <b>VOICE INVITE TRACKER UPDATED</b>`,
        `• <b>Scope:</b> ${escapeHtml(targetTitle)}`,
        `• <b>Tracking:</b> ${saved.trackingEnabled ? '🟢 ENABLED' : '🔴 DISABLED'}`,
        `• <b>Auto Notifications:</b> ${saved.notificationsEnabled ? '🟢 ON' : '🟡 OFF'}`,
        `• <b>Updated By:</b> ${escapeHtml(actor.displayName)}`,
      ].join('\n');
      break;
    }

    case 'voiceinvites': {
      const replyTarget = params.message.reply_to_message?.from;
      let targetId = actor.id;
      if (replyTarget?.id) {
        targetId = String(replyTarget.id);
      } else if (params.args[0]) {
        const argClean = params.args[0].replace(/^@+/, '').trim();
        if (/^-?\d+$/.test(argClean)) {
          targetId = argClean;
        } else {
          const [matched] = await db
            .select({ id: voiceInviteStats.telegramUserId })
            .from(voiceInviteStats)
            .where(sql`LOWER(${voiceInviteStats.username}) = LOWER(${argClean})`)
            .limit(1);
          if (matched) targetId = matched.id;
        }
      }

      if (!targetId || targetId === 'Not Available') {
        replyText =
          'ℹ️ Reply to a user or provide a Telegram User ID / @username: <code>/voiceinvites 123456789</code>';
        break;
      }

      const prof = await queryInviterProfile({
        inviterId: targetId,
        telegramChatId: isGroup ? chatIdStr : 'GLOBAL',
      });

      replyText = [
        `👤 <b>VOICE INVITER PROFILE</b>`,
        `• <b>Name:</b> ${escapeHtml(prof.displayName)}`,
        `• <b>Username:</b> ${escapeHtml(formatUsernameForCard(prof.username))}`,
        `• <b>User ID:</b> <code>${escapeHtml(prof.inviterId)}</code>`,
        '',
        `📊 <b>INVITE COUNTS (${isGroup ? escapeHtml(groupTitle) : 'Global'})</b>`,
        `• Today: <b>${prof.dailyCount}</b>`,
        `• This Week: <b>${prof.weeklyCount}</b>`,
        `• This Month: <b>${prof.monthlyCount}</b>`,
        `• All-Time Verified: <b>${prof.allTimeCount}</b>`,
        prof.lastInvitedAt
          ? `• Last Invite: <code>${formatUtcEventTime(new Date(prof.lastInvitedAt))}</code>`
          : '',
      ]
        .filter(Boolean)
        .join('\n');

      if (prof.recentEvents.length > 0) {
        replyText +=
          '\n\n<b>Recent Invited Users</b>\n' +
          prof.recentEvents
            .slice(0, 5)
            .map(
              (ev) =>
                `• ${escapeHtml(ev.inviteeDisplayName)} (${escapeHtml(formatUsernameForCard(ev.inviteeUsername ?? ''))}) — <i>${escapeHtml(ev.groupTitle)}</i>`
            )
            .join('\n');
      }
      break;
    }

    case 'voiceinviteinfo': {
      const cfg = await getEffectiveVoiceInviteSetting(scopeForQuery);
      const mtprotoConfigured = Boolean(process.env.MUSIC_WORKER_URL?.trim());
      replyText = [
        `🔍 <b>VOICE CHAT INVITE TRACKER — SYSTEM CAPABILITIES</b>`,
        `• <b>Scope:</b> ${isGroup ? escapeHtml(groupTitle) : 'Global Platform'}`,
        `• <b>Tracking Enabled:</b> ${cfg.trackingEnabled ? 'Yes' : 'No'}`,
        `• <b>Auto Notifications:</b> ${cfg.notificationsEnabled ? 'Yes' : 'No'}`,
        `• <b>Retention Policy:</b> <b>${cfg.retentionDays}</b> days`,
        '',
        '<b>Native Telegram Bot API Events Tracked:</b>',
        '• <code>video_chat_participants_invited</code> (Verified Invite + Inviter + Invitees)',
        '• <code>video_chat_started</code>, <code>video_chat_ended</code>, <code>video_chat_scheduled</code> (Session lifecycle)',
        '',
        `<b>Optional MTProto Worker Bridge:</b> ${mtprotoConfigured ? '🟢 Configured' : '⚪ Not Configured (Bot API mode only)'}`,
        '<i>Note: If Telegram omits an inviter or invitee field, this system records "Unknown" or "Not Available" and never invents data.</i>',
      ].join('\n');
      break;
    }

    case 'voiceinvitelog': {
      const pageArg = Number.parseInt(params.args[0] || '1', 10);
      const pageIdx = Number.isFinite(pageArg) && pageArg >= 1 ? pageArg - 1 : 0;
      const logRes = await renderVoiceLogMessageHtml({
        telegramChatId: scopeForQuery,
        page: pageIdx,
      });
      replyText = logRes.text;
      const buttons: Array<{ text: string; callback_data: string }> = [];
      if (pageIdx > 0) {
        buttons.push({
          text: '◀ Prev',
          callback_data: `vi:log:${pageIdx - 1}:${scopeForQuery}`,
        });
      }
      if (logRes.hasMore) {
        buttons.push({
          text: 'Next ▶',
          callback_data: `vi:log:${pageIdx + 1}:${scopeForQuery}`,
        });
      }
      if (buttons.length > 0) {
        replyMarkup = { inline_keyboard: [buttons] };
      }
      break;
    }

    case 'voicechatstats': {
      const keys = getVoicePeriodKeys();
      const whereScope = isGroup
        ? eq(voiceInviteEvents.telegramChatId, chatIdStr)
        : undefined;

      const [counts] = await db
        .select({
          totalVerified: sql<number>`coalesce(sum(case when ${voiceInviteEvents.isVerifiedInvite} then 1 else 0 end), 0)::int`,
          todayVerified: sql<number>`coalesce(sum(case when ${voiceInviteEvents.isVerifiedInvite} and ${voiceInviteEvents.eventDate} = ${keys.dateKey} then 1 else 0 end), 0)::int`,
          weekVerified: sql<number>`coalesce(sum(case when ${voiceInviteEvents.isVerifiedInvite} and ${voiceInviteEvents.eventWeek} = ${keys.weekKey} then 1 else 0 end), 0)::int`,
          monthVerified: sql<number>`coalesce(sum(case when ${voiceInviteEvents.isVerifiedInvite} and ${voiceInviteEvents.eventMonth} = ${keys.monthKey} then 1 else 0 end), 0)::int`,
          uniqueInviters: sql<number>`count(distinct case when ${voiceInviteEvents.isVerifiedInvite} and ${voiceInviteEvents.inviterId} <> 'Not Available' then ${voiceInviteEvents.inviterId} end)::int`,
          uniqueInvitees: sql<number>`count(distinct case when ${voiceInviteEvents.isVerifiedInvite} and ${voiceInviteEvents.inviteeId} <> 'Not Available' then ${voiceInviteEvents.inviteeId} end)::int`,
        })
        .from(voiceInviteEvents)
        .where(whereScope);

      const [sessionCounts] = await db
        .select({
          activeCount: sql<number>`coalesce(sum(case when ${voiceChatSessions.status} = 'active' then 1 else 0 end), 0)::int`,
          totalSessions: sql<number>`count(*)::int`,
        })
        .from(voiceChatSessions)
        .where(isGroup ? eq(voiceChatSessions.telegramChatId, chatIdStr) : undefined);

      replyText = [
        `📊 <b>VOICE CHAT STATISTICS</b>`,
        `• <b>Scope:</b> ${isGroup ? escapeHtml(groupTitle) : 'Global Network'}`,
        '',
        `• Verified Invites (All-Time): <b>${counts?.totalVerified ?? 0}</b>`,
        `• Verified Invites (Today): <b>${counts?.todayVerified ?? 0}</b>`,
        `• Verified Invites (This Week): <b>${counts?.weekVerified ?? 0}</b>`,
        `• Verified Invites (This Month): <b>${counts?.monthVerified ?? 0}</b>`,
        `• Unique Verified Inviters: <b>${counts?.uniqueInviters ?? 0}</b>`,
        `• Unique Invited Users: <b>${counts?.uniqueInvitees ?? 0}</b>`,
        `• Active Voice Chats Now: <b>${sessionCounts?.activeCount ?? 0}</b>`,
        `• Tracked Group Sessions: <b>${sessionCounts?.totalSessions ?? 0}</b>`,
      ].join('\n');
      break;
    }

    case 'voiceleaderboard':
    case 'voiceinvitetop': {
      const arg0 = (params.args[0] || '').toLowerCase();
      const periodType: LeaderboardPeriodType =
        arg0 === 'daily' || arg0 === 'today'
          ? 'daily'
          : arg0 === 'weekly' || arg0 === 'week'
          ? 'weekly'
          : arg0 === 'monthly' || arg0 === 'month'
          ? 'monthly'
          : 'all_time';
      const forceGlobal = arg0 === 'global' || params.args[1]?.toLowerCase() === 'global';
      const lbScope = forceGlobal ? 'GLOBAL' : scopeForQuery;

      replyText = await renderLeaderboardMessageHtml({
        periodType,
        telegramChatId: lbScope,
        groupTitle,
        limit: cmd === 'voiceinvitetop' ? 10 : 15,
      });
      replyMarkup = buildLeaderboardInlineKeyboard(periodType, lbScope);
      break;
    }

    case 'voiceinviteexport': {
      if (isGroup && !perms.canManageGroup) {
        replyText =
          '🚫 <b>Permission Denied</b>\nOnly Group Administrators or platform admins can export group Voice Invite CSV reports.';
        break;
      }
      if (!isGroup && !perms.isPlatformAdmin) {
        replyText =
          '🚫 <b>Permission Denied</b>\nGlobal CSV export requires platform administrator authorization.';
        break;
      }

      const exported = await generateVoiceInvitesCsv({
        telegramChatId: scopeForQuery,
        limit: 2500,
      });

      const docSent = await sendTelegramDocumentBuffer({
        chatId: chat.id,
        filename: exported.filename,
        mimeType: 'text/csv; charset=utf-8',
        content: Buffer.from(exported.csv, 'utf8'),
        caption: `📁 Voice Chat Invite CSV Export (${exported.rowCount} record${exported.rowCount === 1 ? '' : 's'})`,
      });

      if (docSent.ok) {
        return {
          handled: true,
          reason: 'voice_invite_csv_exported',
          command: cmd,
          alreadySentMessageId: docSent.messageId,
        };
      }
      replyText = `❌ <b>Export Failed</b>\n${escapeHtml(docSent.error || 'Unable to upload CSV document to Telegram.')}`;
      break;
    }

    case 'voiceinviteclear': {
      if (isGroup && !perms.canManageGroup) {
        replyText =
          '🚫 <b>Permission Denied</b>\nOnly Group Administrators or platform admins can clear voice invite history.';
        break;
      }
      if (!isGroup && !perms.isPlatformAdmin) {
        replyText =
          '🚫 <b>Permission Denied</b>\nGlobal history clearing requires platform administrator authorization.';
        break;
      }

      const confirmToken = (params.args[0] || '').trim().toUpperCase();
      if (confirmToken !== 'CONFIRM') {
        replyText = [
          `⚠️ <b>CONFIRM DESTRUCTIVE ACTION</b>`,
          `This will permanently delete Voice Chat Invite logs and leaderboard counters for <b>${isGroup ? escapeHtml(groupTitle) : 'ALL GROUPS (GLOBAL)'}</b>.`,
          '',
          `Run <code>/voiceinviteclear CONFIRM</code> or tap below to proceed.`,
        ].join('\n');
        replyMarkup = {
          inline_keyboard: [
            [
              {
                text: '🗑️ Confirm Clear History',
                callback_data: `vi:clear_confirm:${scopeForQuery}`,
              },
              { text: 'Cancel', callback_data: `vi:clear_cancel:${scopeForQuery}` },
            ],
          ],
        };
        break;
      }

      const cleared = await clearVoiceInviteHistory({
        telegramChatId: scopeForQuery,
        actorId: actor.id,
        actorName: actor.displayName,
      });

      replyText = [
        `🗑️ <b>VOICE INVITE HISTORY CLEARED</b>`,
        `• <b>Scope:</b> ${isGroup ? escapeHtml(groupTitle) : 'Global'}`,
        `• <b>Events Deleted:</b> <b>${cleared.deletedEvents}</b>`,
        `• <b>Leaderboard Rows Deleted:</b> <b>${cleared.deletedStats}</b>`,
        `• <b>Action Logged By:</b> ${escapeHtml(actor.displayName)}`,
      ].join('\n');
      break;
    }

    case 'voiceactive': {
      const sessions = await db
        .select()
        .from(voiceChatSessions)
        .where(
          isGroup
            ? eq(voiceChatSessions.telegramChatId, chatIdStr)
            : or(
                eq(voiceChatSessions.status, 'active'),
                eq(voiceChatSessions.status, 'scheduled')
              )
        )
        .orderBy(desc(voiceChatSessions.updatedAt))
        .limit(15);

      const lines = [
        `🎙️ <b>ACTIVE &amp; SCHEDULED VOICE CHATS</b>`,
        `• <b>Scope:</b> ${isGroup ? escapeHtml(groupTitle) : 'All Tracked Groups'}`,
        '',
      ];

      if (sessions.length === 0) {
        lines.push(
          '<i>No active or scheduled Telegram Video Chat session has been observed yet.</i>'
        );
      } else {
        for (const s of sessions) {
          const badge =
            s.status === 'active' ? '🟢 LIVE' : s.status === 'scheduled' ? '🟡 SCHEDULED' : '⚫ ENDED';
          lines.push(
            `${badge} <b>${escapeHtml(s.groupTitle)}</b> (<code>${escapeHtml(s.telegramChatId)}</code>)`
          );
          if (s.status === 'active' && s.startedAt) {
            const elapsedMin = Math.max(
              0,
              Math.floor((Date.now() - s.startedAt.getTime()) / 60000)
            );
            lines.push(
              `   Started by: ${escapeHtml(s.startedByName || 'Unknown')} · Elapsed: <b>${elapsedMin}m</b> · Invites in session: <b>${s.inviteCountDuringSession}</b>`
            );
          } else if (s.status === 'scheduled' && s.scheduledFor) {
            lines.push(
              `   Scheduled for: <code>${formatUtcEventTime(s.scheduledFor)}</code>`
            );
          } else if (s.endedAt) {
            lines.push(
              `   Last ended: <code>${formatUtcEventTime(s.endedAt)}</code> · Duration: <b>${s.durationSeconds ?? 0}s</b>`
            );
          }
        }
      }
      replyText = lines.join('\n');
      break;
    }

    case 'voicehistory': {
      const historyRows = await db
        .select()
        .from(voiceInviteEvents)
        .where(
          isGroup
            ? eq(voiceInviteEvents.telegramChatId, chatIdStr)
            : undefined
        )
        .orderBy(desc(voiceInviteEvents.eventTimestamp))
        .limit(12);

      const lines = [
        `🕒 <b>VOICE CHAT ACTIVITY HISTORY</b>`,
        `• <b>Scope:</b> ${isGroup ? escapeHtml(groupTitle) : 'Global'}`,
        '',
      ];

      if (historyRows.length === 0) {
        lines.push('<i>No voice chat session or invitation history recorded yet.</i>');
      } else {
        for (const r of historyRows) {
          lines.push(
            `• [<code>${r.eventTimestamp.toISOString().slice(0, 16).replace('T', ' ')} UTC</code>] <b>${escapeHtml(r.eventType)}</b> — ${escapeHtml(r.inviterDisplayName)} → ${escapeHtml(r.inviteeDisplayName)} (${escapeHtml(r.groupTitle)})`
          );
        }
      }
      replyText = lines.join('\n');
      break;
    }

    case 'voiceparticipants': {
      const recentEvents = await db
        .select()
        .from(voiceInviteEvents)
        .where(
          isGroup
            ? eq(voiceInviteEvents.telegramChatId, chatIdStr)
            : undefined
        )
        .orderBy(desc(voiceInviteEvents.eventTimestamp))
        .limit(20);

      const seen = new Map<
        string,
        { name: string; username: string; role: string; at: Date }
      >();
      for (const ev of recentEvents) {
        if (ev.inviterId !== 'Not Available' && !seen.has(`u_${ev.inviterId}`)) {
          seen.set(`u_${ev.inviterId}`, {
            name: ev.inviterDisplayName,
            username: ev.inviterUsername ?? '',
            role: ev.isVerifiedInvite ? 'Inviter' : 'Session Host',
            at: ev.eventTimestamp,
          });
        }
        if (ev.inviteeId !== 'Not Available' && !seen.has(`u_${ev.inviteeId}`)) {
          seen.set(`u_${ev.inviteeId}`, {
            name: ev.inviteeDisplayName,
            username: ev.inviteeUsername ?? '',
            role: 'Invited to VC',
            at: ev.eventTimestamp,
          });
        }
      }

      const lines = [
        `👥 <b>OBSERVED VOICE CHAT PARTICIPANTS &amp; INVITEES</b>`,
        `• <b>Scope:</b> ${isGroup ? escapeHtml(groupTitle) : 'Global'}`,
        '<i>Note: Standard Telegram Bot API reports invited users and session starters, not real-time silent listener rosters (which require an external MTProto userbot bridge).</i>',
        '',
      ];

      if (seen.size === 0) {
        lines.push('<i>No verified participants observed in Telegram updates yet.</i>');
      } else {
        Array.from(seen.entries())
          .slice(0, 15)
          .forEach(([key, p]) => {
            const uid = key.replace(/^u_/, '');
            lines.push(
              `• <b>${escapeHtml(p.name)}</b> (${escapeHtml(formatUsernameForCard(p.username))}) · <code>${escapeHtml(uid)}</code> — <i>${escapeHtml(p.role)}</i>`
            );
          });
      }
      replyText = lines.join('\n');
      break;
    }

    case 'voiceadminstats': {
      if (!perms.isPlatformAdmin && !(isGroup && perms.isGroupAdmin)) {
        replyText =
          '🚫 <b>Permission Denied</b>\nOnly authorized administrators can view Voice Tracker admin diagnostics.';
        break;
      }

      const [totals] = await db
        .select({
          totalRows: sql<number>`count(*)::int`,
          verifiedInvites: sql<number>`coalesce(sum(case when ${voiceInviteEvents.isVerifiedInvite} then 1 else 0 end), 0)::int`,
          notificationsSent: sql<number>`coalesce(sum(case when ${voiceInviteEvents.notificationSent} then 1 else 0 end), 0)::int`,
          lifecycleEvents: sql<number>`coalesce(sum(case when not ${voiceInviteEvents.isVerifiedInvite} then 1 else 0 end), 0)::int`,
        })
        .from(voiceInviteEvents)
        .where(
          !perms.isPlatformAdmin && isGroup
            ? eq(voiceInviteEvents.telegramChatId, chatIdStr)
            : undefined
        );

      const recentAudits = await db
        .select()
        .from(voiceInviteAuditLogs)
        .where(
          !perms.isPlatformAdmin && isGroup
            ? eq(voiceInviteAuditLogs.telegramChatId, chatIdStr)
            : undefined
        )
        .orderBy(desc(voiceInviteAuditLogs.createdAt))
        .limit(5);

      const cfg = await getEffectiveVoiceInviteSetting(scopeForQuery);

      replyText = [
        `🛡️ <b>VOICE TRACKER ADMIN DIAGNOSTICS</b>`,
        `• <b>Scope:</b> ${perms.isPlatformAdmin && !isGroup ? 'Platform-Wide' : escapeHtml(groupTitle)}`,
        `• <b>Total Logged Events:</b> <b>${totals?.totalRows ?? 0}</b>`,
        `• <b>Verified Invite Events:</b> <b>${totals?.verifiedInvites ?? 0}</b>`,
        `• <b>Session Lifecycle Events:</b> <b>${totals?.lifecycleEvents ?? 0}</b>`,
        `• <b>Notifications Delivered:</b> <b>${totals?.notificationsSent ?? 0}</b>`,
        `• <b>Retention Window:</b> <b>${cfg.retentionDays}</b> days`,
        `• <b>MTProto Worker Bridge:</b> ${process.env.MUSIC_WORKER_URL?.trim() ? '🟢 Configured' : '⚪ Not Configured'}`,
        '',
        '<b>Recent Audit Actions</b>',
        recentAudits.length === 0
          ? '• <i>No admin audit actions logged yet.</i>'
          : recentAudits
              .map(
                (a) =>
                  `• <code>${a.createdAt.toISOString().slice(0, 16).replace('T', ' ')}</code> <b>${escapeHtml(a.action)}</b> by ${escapeHtml(a.actorName)}`
              )
              .join('\n'),
      ].join('\n');
      break;
    }

    case 'voicechatreport': {
      if (isGroup && !perms.canManageGroup) {
        replyText =
          '🚫 <b>Permission Denied</b>\nOnly Group Administrators or platform admins can generate Voice Chat reports.';
        break;
      }
      if (!isGroup && !perms.isPlatformAdmin) {
        replyText =
          '🚫 <b>Permission Denied</b>\nGlobal reports require platform administrator authorization.';
        break;
      }

      const arg0 = (params.args[0] || 'weekly').toLowerCase();
      const periodType: LeaderboardPeriodType =
        arg0 === 'daily' ? 'daily' : arg0 === 'monthly' ? 'monthly' : 'weekly';
      const lb = await queryVoiceInviteLeaderboard({
        periodType,
        telegramChatId: scopeForQuery,
        limit: 10,
      });
      const totalPeriodInvites = lb.leaders.reduce(
        (acc, r) => acc + Number(r.verifiedInviteCount || 0),
        0
      );

      replyText = [
        `📋 <b>VOICE CHAT INVITE REPORT (${periodType.toUpperCase()} — ${escapeHtml(lb.periodKey)})</b>`,
        `• <b>Scope:</b> ${isGroup ? escapeHtml(groupTitle) : 'Global Network'}`,
        `• <b>Total Verified Invites:</b> <b>${totalPeriodInvites}</b>`,
        `• <b>Active Inviters:</b> <b>${lb.leaders.length}</b>`,
        '',
        ...(lb.leaders.length === 0
          ? ['<i>No verified invites recorded during this report window.</i>']
          : lb.leaders.map(
              (r, i) =>
                `${i + 1}. <b>${escapeHtml(r.displayName)}</b> — <b>${r.verifiedInviteCount}</b>`
            )),
      ].join('\n');
      break;
    }

    case 'voiceinvitehelp':
    default: {
      replyText = [
        `🎙️ <b>KRISH GROUP RANKING PRO — VOICE INVITE HELP</b>`,
        '',
        '<b>Member &amp; Overview Commands</b>',
        '• <code>/voiceinvite</code> — Tracker status &amp; quick dashboard',
        '• <code>/voiceinvites [@user|id]</code> — Inviter profile &amp; counts',
        '• <code>/voiceleaderboard [daily|weekly|monthly]</code> — Interactive rankings',
        '• <code>/voiceinvitetop</code> — Top 10 inviters leaderboard',
        '• <code>/voicechatstats</code> — Group &amp; global voice invite metrics',
        '• <code>/voiceinvitelog</code> — Chronological invitation audit log',
        '• <code>/voiceactive</code> — Active &amp; scheduled Voice Chats',
        '• <code>/voicehistory</code> — Session &amp; invite timeline',
        '• <code>/voiceparticipants</code> — Observed inviters &amp; invitees',
        '• <code>/voiceinviteinfo</code> — Telegram Bot API vs MTProto capability info',
        '',
        '<b>Admin &amp; Owner Controls</b>',
        '• <code>/voiceinviteon</code> / <code>/voiceinviteoff</code> — Toggle tracker',
        '• <code>/voicechatreport [daily|weekly|monthly]</code> — Generate summary report',
        '• <code>/voiceinviteexport</code> — Export CSV report file',
        '• <code>/voiceinviteclear CONFIRM</code> — Clear group/global invite history',
        '• <code>/voiceadminstats</code> — System diagnostics &amp; audit trail',
      ].join('\n');
      break;
    }
  }

  const sent = await sendTelegramMessage({
    chatId: chat.id,
    text: replyText,
    parseMode: 'HTML',
    replyToMessageId:
      isGroup && typeof params.message.message_id === 'number'
        ? params.message.message_id
        : undefined,
    replyMarkup,
  });

  return {
    handled: sent.ok,
    failed: !sent.ok,
    reason: `voice_invite:${cmd}`,
    command: cmd,
    alreadySentMessageId: sent.ok ? sent.messageId : undefined,
  };
}

export async function handleVoiceInviteCallbackQuery(params: {
  callbackId: string;
  data: string;
  chatId: number | string;
  chatType: string;
  messageId?: number;
  from: TelegramIdentityInput;
}): Promise<{ handled: boolean; reason: string }> {
  if (!params.data.startsWith('vi:')) {
    return { handled: false, reason: 'not_voice_invite_callback' };
  }

  const parts = params.data.split(':');
  const action = parts[1];
  const arg1 = parts[2] || '';
  const arg2 = parts[3] || String(params.chatId);

  if (action === 'lb') {
    const period: LeaderboardPeriodType =
      arg1 === 'daily' || arg1 === 'weekly' || arg1 === 'monthly'
        ? arg1
        : 'all_time';
    const text = await renderLeaderboardMessageHtml({
      periodType: period,
      telegramChatId: arg2,
      limit: 10,
    });
    const markup = buildLeaderboardInlineKeyboard(period, arg2);
    if (params.messageId) {
      await editTelegramMessageText({
        chatId: params.chatId,
        messageId: params.messageId,
        text,
        parseMode: 'HTML',
        replyMarkup: markup,
      });
    } else {
      await sendTelegramMessage({
        chatId: params.chatId,
        text,
        parseMode: 'HTML',
        replyMarkup: markup,
      });
    }
    await answerTelegramCallbackQuery(params.callbackId, `Loaded ${period}`);
    return { handled: true, reason: `vi_lb:${period}` };
  }

  if (action === 'log') {
    if (arg1 === 'noop') {
      const pg = parts[3] || '1';
      await answerTelegramCallbackQuery(params.callbackId, `Voice Log Page ${pg}`);
      return { handled: true, reason: 'vi_log_noop' };
    }
    const pageIdx = Math.max(0, Number.parseInt(arg1 || '0', 10) || 0);
    const logRes = await renderVoiceLogMessageHtml({
      telegramChatId: arg2,
      page: pageIdx,
    });
    const navBtns: Array<{ text: string; callback_data: string }> = [];
    if (pageIdx > 0) {
      navBtns.push({ text: '⏮ 1', callback_data: `vi:log:0:${arg2}` });
      navBtns.push({ text: '◀ Prev', callback_data: `vi:log:${pageIdx - 1}:${arg2}` });
    }
    navBtns.push({ text: `📄 Page ${pageIdx + 1}`, callback_data: `vi:log:noop:${pageIdx + 1}` });
    if (logRes.hasMore) {
      navBtns.push({ text: 'Next ▶', callback_data: `vi:log:${pageIdx + 1}:${arg2}` });
    }
    const markup = {
      inline_keyboard: [
        navBtns,
        [
          { text: '🏠 Main Menu', callback_data: 'home:main' },
          { text: '✕ Close', callback_data: 'kui:close' },
        ],
      ],
    };
    let updated = false;
    if (params.messageId) {
      updated = await editTelegramMessageText({
        chatId: params.chatId,
        messageId: params.messageId,
        text: logRes.text,
        parseMode: 'HTML',
        replyMarkup: markup,
      });
    }
    if (!updated) {
      await sendTelegramMessage({
        chatId: params.chatId,
        text: logRes.text,
        parseMode: 'HTML',
        replyMarkup: markup,
      });
    }
    await answerTelegramCallbackQuery(params.callbackId, `Page ${pageIdx + 1}`);
    return { handled: true, reason: `vi_log:${pageIdx}` };
  }

  if (action === 'active') {
    const isGroup = params.chatType === 'group' || params.chatType === 'supergroup';
    const sessions = await db
      .select()
      .from(voiceChatSessions)
      .where(
        isGroup
          ? eq(voiceChatSessions.telegramChatId, String(params.chatId))
          : eq(voiceChatSessions.status, 'active')
      )
      .orderBy(desc(voiceChatSessions.updatedAt))
      .limit(10);
    const lines = ['🎙️ <b>ACTIVE VOICE CHATS</b>', ''];
    if (sessions.length === 0) {
      lines.push('<i>No active Telegram Voice Chat detected right now.</i>');
    } else {
      for (const s of sessions) {
        lines.push(
          `• <b>${escapeHtml(s.groupTitle)}</b> — <b>${escapeHtml(s.status.toUpperCase())}</b> (Invites: ${s.inviteCountDuringSession})`
        );
      }
    }
    await answerTelegramCallbackQuery(params.callbackId, 'Refreshed active voice chats');
    await sendTelegramMessage({
      chatId: params.chatId,
      text: lines.join('\n'),
      parseMode: 'HTML',
    });
    return { handled: true, reason: 'vi_active' };
  }

  if (action === 'help') {
    await answerTelegramCallbackQuery(params.callbackId, 'Voice Invite Help');
    await handleVoiceInviteCommand({
      updateId: 0,
      command: 'voiceinvitehelp',
      rawArgsText: '',
      args: [],
      message: {
        chat: { id: params.chatId, type: params.chatType },
        from: params.from,
      },
    });
    return { handled: true, reason: 'vi_help' };
  }

  if (action === 'clear_confirm' || action === 'clear_cancel') {
    const scopeTarget = arg1 || String(params.chatId);
    const perms = await checkVoiceCommandPermission({
      chatId: params.chatId,
      chatType: params.chatType,
      userId: typeof params.from.id === 'number' ? params.from.id : Number(params.from.id),
      username: params.from.username ?? undefined,
    });
    const isGlobal = scopeTarget === 'GLOBAL';
    const allowed = isGlobal ? perms.isPlatformAdmin : perms.canManageGroup;
    if (!allowed) {
      await answerTelegramCallbackQuery(
        params.callbackId,
        'Administrator permission required.',
        true
      );
      return { handled: true, reason: 'vi_clear_denied' };
    }

    if (action === 'clear_cancel') {
      if (params.messageId) {
        await editTelegramMessageText({
          chatId: params.chatId,
          messageId: params.messageId,
          text: '❎ Voice Chat Invite history clear cancelled.',
          parseMode: 'HTML',
        });
      }
      await answerTelegramCallbackQuery(params.callbackId, 'Cancelled');
      return { handled: true, reason: 'vi_clear_cancelled' };
    }

    const actor = normalizeTelegramIdentity(params.from);
    const cleared = await clearVoiceInviteHistory({
      telegramChatId: scopeTarget,
      actorId: actor.id,
      actorName: actor.displayName,
    });
    if (params.messageId) {
      await editTelegramMessageText({
        chatId: params.chatId,
        messageId: params.messageId,
        text: `🗑️ <b>VOICE INVITE HISTORY CLEARED</b>\n• Events Deleted: <b>${cleared.deletedEvents}</b>\n• Stats Deleted: <b>${cleared.deletedStats}</b>`,
        parseMode: 'HTML',
      });
    }
    await answerTelegramCallbackQuery(params.callbackId, 'Cleared');
    return { handled: true, reason: 'vi_clear_confirmed' };
  }

  await answerTelegramCallbackQuery(params.callbackId);
  return { handled: false, reason: 'vi_unknown_callback' };
}

// ============================================================
// DASHBOARD OVERVIEW QUERY FOR REST API
// ============================================================

export async function getVoiceInviteOverview(params: {
  telegramChatId?: string | null;
}) {
  const keys = getVoicePeriodKeys();
  const isGroupScope =
    Boolean(params.telegramChatId) &&
    params.telegramChatId !== 'GLOBAL' &&
    params.telegramChatId !== 'global';
  const whereScope = isGroupScope
    ? eq(voiceInviteEvents.telegramChatId, String(params.telegramChatId))
    : undefined;

  const [kpiRow] = await db
    .select({
      totalEvents: sql<number>`count(*)::int`,
      verifiedInvitesAllTime: sql<number>`coalesce(sum(case when ${voiceInviteEvents.isVerifiedInvite} then 1 else 0 end), 0)::int`,
      verifiedInvitesToday: sql<number>`coalesce(sum(case when ${voiceInviteEvents.isVerifiedInvite} and ${voiceInviteEvents.eventDate} = ${keys.dateKey} then 1 else 0 end), 0)::int`,
      verifiedInvitesWeek: sql<number>`coalesce(sum(case when ${voiceInviteEvents.isVerifiedInvite} and ${voiceInviteEvents.eventWeek} = ${keys.weekKey} then 1 else 0 end), 0)::int`,
      verifiedInvitesMonth: sql<number>`coalesce(sum(case when ${voiceInviteEvents.isVerifiedInvite} and ${voiceInviteEvents.eventMonth} = ${keys.monthKey} then 1 else 0 end), 0)::int`,
      uniqueInviters: sql<number>`count(distinct case when ${voiceInviteEvents.isVerifiedInvite} and ${voiceInviteEvents.inviterId} <> 'Not Available' then ${voiceInviteEvents.inviterId} end)::int`,
      uniqueInvitees: sql<number>`count(distinct case when ${voiceInviteEvents.isVerifiedInvite} and ${voiceInviteEvents.inviteeId} <> 'Not Available' then ${voiceInviteEvents.inviteeId} end)::int`,
      notificationsSent: sql<number>`coalesce(sum(case when ${voiceInviteEvents.notificationSent} then 1 else 0 end), 0)::int`,
      mtprotoEvents: sql<number>`coalesce(sum(case when ${voiceInviteEvents.eventSource} = 'mtproto_bridge' then 1 else 0 end), 0)::int`,
    })
    .from(voiceInviteEvents)
    .where(whereScope);

  const sessions = await db
    .select()
    .from(voiceChatSessions)
    .where(
      isGroupScope
        ? eq(voiceChatSessions.telegramChatId, String(params.telegramChatId))
        : undefined
    )
    .orderBy(desc(voiceChatSessions.updatedAt))
    .limit(25);

  const trackedGroups = await db
    .select({
      id: groups.id,
      telegramChatId: groups.telegramChatId,
      title: groups.title,
      memberCount: groups.memberCount,
      isActive: groups.isActive,
    })
    .from(groups)
    .where(eq(groups.isActive, true))
    .orderBy(desc(groups.allTimeScore))
    .limit(100);

  const settingsRows = await db
    .select()
    .from(voiceInviteSettings)
    .orderBy(desc(voiceInviteSettings.updatedAt))
    .limit(50);

  const effectiveSetting = await getEffectiveVoiceInviteSetting(
    isGroupScope ? String(params.telegramChatId) : 'global'
  );

  return {
    kpis: {
      totalEvents: kpiRow?.totalEvents ?? 0,
      verifiedInvitesAllTime: kpiRow?.verifiedInvitesAllTime ?? 0,
      verifiedInvitesToday: kpiRow?.verifiedInvitesToday ?? 0,
      verifiedInvitesWeek: kpiRow?.verifiedInvitesWeek ?? 0,
      verifiedInvitesMonth: kpiRow?.verifiedInvitesMonth ?? 0,
      uniqueInviters: kpiRow?.uniqueInviters ?? 0,
      uniqueInvitees: kpiRow?.uniqueInvitees ?? 0,
      notificationsSent: kpiRow?.notificationsSent ?? 0,
      mtprotoEvents: kpiRow?.mtprotoEvents ?? 0,
      activeSessionsCount: sessions.filter((s) => s.status === 'active').length,
      scheduledSessionsCount: sessions.filter((s) => s.status === 'scheduled').length,
    },
    effectiveSetting,
    settingsList: settingsRows,
    sessions,
    trackedGroups,
    capabilities: {
      botApiSupportedEvents: [
        'video_chat_participants_invited',
        'video_chat_started',
        'video_chat_ended',
        'video_chat_scheduled',
      ],
      mtprotoBridgeConfigured: Boolean(process.env.MUSIC_WORKER_URL?.trim()),
      mtprotoEndpoint: '/api/voice-invites/mtproto-event',
      honestyPolicy:
        'Unprovided Telegram identity fields are always recorded as Unknown or Not Available.',
    },
    periodKeys: keys,
  };
}
