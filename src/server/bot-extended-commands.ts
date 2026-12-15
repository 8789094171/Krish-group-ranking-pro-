import { and, desc, eq, gte, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  achievements,
  activityEvents,
  auditLogs,
  broadcastJobs,
  broadcastRecipients,
  channels,
  connectedBots,
  dailyScores,
  featureRequests,
  groupLocks,
  groupMembers,
  groupMutes,
  groupSettings,
  groupWarnings,
  groups,
  monthlyScores,
  profiles,
  releases,
  telegramUsers,
  weeklyScores,
} from '../db/schema.ts';
import { writeAuditLog } from '../db/users.ts';
import {
  buildLeaderboardView,
  escapeHtml,
  getPeriodKeysUtc,
} from './bot-leaderboard.ts';
import {
  BOT_COMMAND_REGISTRY,
  PLATFORM_SCHEMA_VERSION,
  PLATFORM_UPDATES,
  PLATFORM_VERSION,
} from './bot-registry.ts';
import {
  getTelegramActorContext,
  isAuthorizedTelegramAdmin,
  syncChannelStatus,
} from './broadcast.ts';
import type { BroadcastCommandMessage } from './broadcast-commands.ts';
import { handleMessageToolCommand } from './message-tools.ts';
import { logModerationAction } from './message-retention.ts';
import { handleWhisperCommand } from './whisper-system.ts';
import {
  computeGroupHealth,
  computeGroupXpAndLevel,
  getMaintenanceMode,
  getOrCreateGroupSettings,
  getTrophyTier,
  updateGroupSettings,
} from './platform.ts';
import { getTelegramPollerStatus } from './telegram-poller.ts';
import {
  getIntegrationStatus,
  getPublicWebsiteUrl,
  getTelegramChatAdministrators,
  hashTelegramActorId,
  isTelegramChatAdministrator,
  restrictTelegramChatMember,
  sendTelegramMessage,
  setTelegramChatPermissions,
  verifyAndFetchTelegramGroup,
} from './telegram.ts';
import { createFeatureRequest, listPublishedReleases } from './updates.ts';

export const EXTENDED_COMMAND_NAMES = new Set([
  // Basic (6)
  'id',
  'ping',
  'status',
  'support',
  'contact',
  'feedback',
  // Ranking (3)
  'globalrank',
  'groupcompare',
  'memberstats',
  // Group Management & Moderation (14)
  'groupinfo',
  'grouphealth',
  'groupactivity',
  'groupgrowth',
  'groupadmins',
  'groupmembers',
  'setrules',
  'lock',
  'unlock',
  'mute',
  'unmute',
  'warn',
  'warnings',
  'resetwarns',
  // Channel Management (4)
  'channelinfo',
  'channelhealth',
  'channeladmins',
  'channelgrowth',
  // Rewards (4)
  'rewards',
  'streak',
  'season',
  'championship',
  // Analytics & Reports (5)
  'dailyreport',
  'weeklyreport',
  'monthlyreport',
  'systemhealth',
  'databasehealth',
  // Future Updates (2)
  'changelog',
  'suggest',
]);

export function parseMuteDurationSeconds(token: string | undefined): {
  seconds: number;
  label: string;
  consumed: boolean;
} {
  if (!token) return { seconds: 3600, label: '1 hour', consumed: false };
  const match = token.trim().match(/^(\d{1,4})(m|h|d)$/i);
  if (!match) return { seconds: 3600, label: '1 hour', consumed: false };
  const amount = Math.max(1, parseInt(match[1], 10));
  const unit = match[2].toLowerCase();
  if (unit === 'm') {
    const capped = Math.min(amount, 43200);
    return { seconds: capped * 60, label: `${capped} minute${capped === 1 ? '' : 's'}`, consumed: true };
  }
  if (unit === 'h') {
    const capped = Math.min(amount, 720);
    return { seconds: capped * 3600, label: `${capped} hour${capped === 1 ? '' : 's'}`, consumed: true };
  }
  const capped = Math.min(amount, 30);
  return { seconds: capped * 86400, label: `${capped} day${capped === 1 ? '' : 's'}`, consumed: true };
}

export async function upsertTelegramUserInteraction(params: {
  from?: {
    id: number;
    is_bot?: boolean;
    first_name?: string;
    last_name?: string;
    username?: string;
  };
  chatId: number | string;
  isPrivateChat: boolean;
}): Promise<void> {
  if (!params.from || params.from.is_bot) return;
  const tgId = String(params.from.id);
  const now = new Date();
  try {
    await db
      .insert(telegramUsers)
      .values({
        telegramUserId: tgId,
        username: params.from.username ? params.from.username.replace(/^@/, '') : null,
        firstName: params.from.first_name || '',
        lastName: params.from.last_name || null,
        canReceiveDm: params.isPrivateChat,
        lastChatId: String(params.chatId),
        lastInteractionAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: telegramUsers.telegramUserId,
        set: {
          username: params.from.username ? params.from.username.replace(/^@/, '') : undefined,
          firstName: params.from.first_name || '',
          lastName: params.from.last_name ?? null,
          ...(params.isPrivateChat ? { canReceiveDm: true } : {}),
          lastChatId: String(params.chatId),
          lastInteractionAt: now,
          updatedAt: now,
        },
      });
  } catch {
    // Non-fatal telemetry upsert
  }
}

export async function isTelegramUserBlocked(telegramUserId?: number): Promise<{
  blocked: boolean;
  reason?: string | null;
}> {
  if (!telegramUserId) return { blocked: false };
  try {
    const rows = await db
      .select({
        isBlocked: telegramUsers.isBlocked,
        blockReason: telegramUsers.blockReason,
      })
      .from(telegramUsers)
      .where(eq(telegramUsers.telegramUserId, String(telegramUserId)))
      .limit(1);
    if (rows[0]?.isBlocked) {
      return { blocked: true, reason: rows[0].blockReason };
    }
  } catch {
    // Fail open only if lookup errors transiently
  }
  return { blocked: false };
}

async function resolveGroup(params: {
  query?: string;
  chat: { id: number; type: string };
  ensureGroupRegistered: (chatId: string) => Promise<typeof groups.$inferSelect | null>;
}): Promise<typeof groups.$inferSelect | null> {
  const q = (params.query || '').trim();
  if (q) {
    if (/^-?\d{5,20}$/.test(q)) {
      const byChat = await db.select().from(groups).where(eq(groups.telegramChatId, q)).limit(1);
      if (byChat.length > 0) return byChat[0];
    }
    if (/^\d{1,6}$/.test(q)) {
      const byId = await db.select().from(groups).where(eq(groups.id, Number(q))).limit(1);
      if (byId.length > 0) return byId[0];
    }
    const norm = q.replace(/^@/, '').toLowerCase();
    const allActive = await db
      .select()
      .from(groups)
      .where(eq(groups.isActive, true))
      .orderBy(desc(groups.allTimeScore));
    const exact = allActive.find((g) => g.username?.toLowerCase() === norm);
    if (exact) return exact;
    const partial = allActive.find((g) => g.title.toLowerCase().includes(norm));
    if (partial) return partial;
    return null;
  }

  if (params.chat.type === 'group' || params.chat.type === 'supergroup') {
    return await params.ensureGroupRegistered(String(params.chat.id));
  }
  return null;
}

async function resolveChannel(query?: string): Promise<typeof channels.$inferSelect | null> {
  const all = await db
    .select()
    .from(channels)
    .orderBy(desc(channels.isActive), desc(channels.memberCount));
  const q = (query || '').trim();
  if (!q) return all[0] ?? null;
  if (/^-?\d{5,20}$/.test(q)) {
    const byChat = all.find((c) => c.telegramChatId === q);
    if (byChat) return byChat;
  }
  if (/^\d{1,6}$/.test(q)) {
    const byId = all.find((c) => c.id === Number(q));
    if (byId) return byId;
  }
  const norm = q.replace(/^@/, '').toLowerCase();
  return (
    all.find((c) => c.username?.toLowerCase() === norm) ||
    all.find((c) => c.title.toLowerCase().includes(norm)) ||
    null
  );
}

async function verifyCallerIsGroupOrPlatformAdmin(params: {
  chatId: number;
  userId?: number;
  username?: string;
  senderChatId?: number | string;
}): Promise<boolean> {
  if (!params.userId) return false;
  if (
    params.userId === 1087968824 &&
    params.senderChatId !== undefined &&
    String(params.senderChatId) === String(params.chatId)
  ) {
    return true;
  }
  const platformAdmin = await isAuthorizedTelegramAdmin(params.userId, params.username);
  if (platformAdmin.authorized) return true;
  const chatAdmin = await isTelegramChatAdministrator(params.chatId, params.userId);
  return chatAdmin.isAdmin;
}

async function resolveExtendedTargetUser(params: {
  chatId: string;
  groupId?: number | null;
  message: BroadcastCommandMessage;
  args: string[];
}): Promise<{ userId: number | null; label: string; remainingArgs: string[] }> {
  const replied = params.message.reply_to_message?.from;
  if (replied?.id) {
    const label = `${replied.first_name || 'Member'}${replied.username ? ` (@${replied.username})` : ''}`;
    return { userId: replied.id, label, remainingArgs: [...params.args] };
  }
  const first = params.args[0]?.trim() || '';
  if (/^\d{4,20}$/.test(first)) {
    return { userId: Number(first), label: `User ${first}`, remainingArgs: params.args.slice(1) };
  }
  if (first.startsWith('@') && first.length > 2) {
    const clean = first.slice(1).toLowerCase();
    if (params.groupId) {
      const members = await db
        .select()
        .from(groupMembers)
        .where(eq(groupMembers.groupId, params.groupId))
        .limit(250);
      const m = members.find((r) => r.username && r.username.toLowerCase() === clean);
      if (m) {
        return {
          userId: Number(m.telegramUserId),
          label: `${m.firstName}${m.username ? ` (@${m.username})` : ''}`,
          remainingArgs: params.args.slice(1),
        };
      }
    }
    const [tgUser] = await db
      .select()
      .from(telegramUsers)
      .where(sql`lower(${telegramUsers.username}) = ${clean}`)
      .limit(1);
    if (tgUser) {
      return {
        userId: Number(tgUser.telegramUserId),
        label: `${tgUser.firstName || clean} (@${clean})`,
        remainingArgs: params.args.slice(1),
      };
    }
  }
  return { userId: null, label: '', remainingArgs: [...params.args] };
}

function computeConsecutiveUtcDayStreak(sortedDescDates: string[]): {
  currentStreak: number;
  longestStreak: number;
  lastActiveDate: string | null;
} {
  if (sortedDescDates.length === 0) {
    return { currentStreak: 0, longestStreak: 0, lastActiveDate: null };
  }
  const uniqueAsc = Array.from(new Set(sortedDescDates)).sort();
  let longest = 1;
  let running = 1;
  for (let i = 1; i < uniqueAsc.length; i++) {
    const prev = Date.parse(`${uniqueAsc[i - 1]}T00:00:00Z`);
    const curr = Date.parse(`${uniqueAsc[i]}T00:00:00Z`);
    if (curr - prev === 86_400_000) {
      running += 1;
      if (running > longest) longest = running;
    } else {
      running = 1;
    }
  }

  const todayUtc = new Date().toISOString().slice(0, 10);
  const yesterdayUtc = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const lastDate = uniqueAsc[uniqueAsc.length - 1];
  let current = 0;
  if (lastDate === todayUtc || lastDate === yesterdayUtc) {
    current = 1;
    for (let i = uniqueAsc.length - 2; i >= 0; i--) {
      const curr = Date.parse(`${uniqueAsc[i + 1]}T00:00:00Z`);
      const prev = Date.parse(`${uniqueAsc[i]}T00:00:00Z`);
      if (curr - prev === 86_400_000) {
        current += 1;
      } else {
        break;
      }
    }
  }

  return { currentStreak: current, longestStreak: longest, lastActiveDate: lastDate };
}

export async function handleExtendedBotCommand(params: {
  updateId: number;
  command: string;
  rawArgsText: string;
  args: string[];
  message: BroadcastCommandMessage;
  ensureGroupRegistered: (chatId: string) => Promise<typeof groups.$inferSelect | null>;
}): Promise<{
  handled: boolean;
  failed?: boolean;
  reason: string;
  command: string;
  replyMessageId?: number;
}> {
  const { updateId, command, rawArgsText, args, message, ensureGroupRegistered } = params;
  const chat = message.chat;
  const chatId = chat.id;
  const isGroupChat = chat.type === 'group' || chat.type === 'supergroup';
  const replyToId = isGroupChat ? message.message_id : undefined;
  const webUrl = getPublicWebsiteUrl();

  let replyText = '';
  let replyMarkup: Record<string, unknown> | undefined;

  try {
    switch (command) {
      case 'reply':
      case 'quote':
      case 'msginfo':
      case 'searchmsg':
      case 'editmsg':
      case 'delmsg':
      case 'msgstats':
      case 'autoresp':
      case 'msgclean': {
        return await handleMessageToolCommand({
          command,
          args,
          rawArgsText: params.rawArgsText,
          chat,
          from: message.from || { id: 0 },
          messageId: message.message_id,
          replyToMessage: message.reply_to_message,
          isGroup: isGroupChat,
          ensureGroupRegistered: async (cid) => await ensureGroupRegistered(String(cid)),
        });
      }
      case 'create':
      case 'list':
      case 'cancel':
      case 'whispercancel':
      case 'whisperprivacy':
      case 'lang':
      case 'whisper':
      case 'whisperstats':
      case 'deletewhisper':
      case 'whispersystemaudit': {
        return await handleWhisperCommand({
          command,
          args,
          rawArgsText: params.rawArgsText,
          message,
        });
      }
      // ============================================================
      // BASIC COMMANDS (6)
      // ============================================================
      case 'id': {
        const lines = [
          '<b>Telegram Identity &amp; Chat IDs</b>',
          '',
          `• Your User ID: <code>${message.from?.id ?? 'unknown'}</code>`,
          message.from?.username
            ? `• Your Username: @${escapeHtml(message.from.username)}`
            : '• Your Username: <i>None</i>',
          `• Current Chat ID: <code>${chat.id}</code>`,
          `• Chat Type: <b>${escapeHtml(chat.type)}</b>`,
          chat.title ? `• Chat Title: <b>${escapeHtml(chat.title)}</b>` : '',
          `• Message ID: <code>${message.message_id}</code>`,
        ].filter(Boolean);

        if (message.reply_to_message?.from) {
          const rf = message.reply_to_message.from;
          lines.push(
            '',
            '<b>Replied User:</b>',
            `• User ID: <code>${rf.id}</code>`,
            `• Name: <b>${escapeHtml(rf.first_name || 'User')}</b>${rf.username ? ` (@${escapeHtml(rf.username)})` : ''}`
          );
        }
        replyText = lines.join('\n');
        break;
      }

      case 'ping': {
        const started = Date.now();
        await db.execute(sql`SELECT 1`);
        const dbMs = Date.now() - started;
        const msgLagSec = Math.max(0, Math.round(Date.now() / 1000 - (message.date || Math.floor(Date.now() / 1000))));
        replyText = [
          '<b>Pong! — KRISH GROUP RANKING PRO</b>',
          '',
          `• Database Ping: <b>${dbMs} ms</b>`,
          `• Update Delivery Lag: <b>${msgLagSec}s</b>`,
          `• Server Uptime: <b>${Math.floor(process.uptime() / 60)}m</b>`,
          `• Active Commands: <b>${BOT_COMMAND_REGISTRY.length}</b>`,
        ].join('\n');
        break;
      }

      case 'status': {
        const [integration, maintenance, [grpCnt], [chCnt], [botCnt]] = await Promise.all([
          getIntegrationStatus(false),
          getMaintenanceMode(false),
          db.select({ cnt: sql<number>`count(*)::int` }).from(groups).where(eq(groups.isActive, true)),
          db.select({ cnt: sql<number>`count(*)::int` }).from(channels).where(eq(channels.isActive, true)),
          db.select({ cnt: sql<number>`count(*)::int` }).from(connectedBots).where(eq(connectedBots.isActive, true)),
        ]);
        const poller = getTelegramPollerStatus();
        const modeLabel = integration.webhookConnected
          ? 'Webhook Active'
          : poller.started && !poller.pausedForWebhook
            ? 'Live Conflict-Safe Polling Active'
            : 'Standby';

        replyText = [
          '<b>KRISH GROUP RANKING PRO — Live Status</b>',
          '',
          `• Version: <b>v${PLATFORM_VERSION}</b> (${BOT_COMMAND_REGISTRY.length} commands)`,
          `• Bot Connection: <b>${integration.botConnected ? `Online (@${escapeHtml(integration.bot?.username || 'bot')})` : 'Offline'}</b>`,
          `• Update Mode: <b>${modeLabel}</b>`,
          `• Pending Queue: <b>${integration.webhook?.pendingUpdateCount ?? 0}</b>`,
          `• Maintenance Mode: <b>${maintenance.enabled ? 'ENABLED' : 'OFF'}</b>`,
          `• Tracked Assets: <b>${grpCnt?.cnt ?? 0}</b> groups · <b>${chCnt?.cnt ?? 0}</b> channels · <b>${botCnt?.cnt ?? 0}</b> extra bots`,
        ].join('\n');
        break;
      }

      case 'support': {
        replyText = [
          '<b>KRISH GROUP RANKING PRO — Support &amp; Setup Help</b>',
          '',
          '<b>Quick Troubleshooting:</b>',
          '1. <b>Group not ranking?</b> Add the bot to your group, promote it to <b>Administrator</b>, and disable Bot Privacy Mode in @BotFather if you run your own connected bot.',
          '2. <b>Moderation commands (/mute, /lock, /warn) not working?</b> Grant the bot <b>Delete Messages</b> and <b>Restrict Members</b> permissions.',
          '3. <b>Channel broadcast failing?</b> Ensure the bot is a Channel Admin with <b>Post Messages</b> enabled, then run <code>/verifychannel</code>.',
          '',
          '<b>Useful Commands:</b>',
          '• <code>/help</code> — Full command guide by category',
          '• <code>/health</code> — Live permission diagnostics for your group',
          '• <code>/feedback &lt;message&gt;</code> — Send feedback directly to our team',
          '• <code>/report &lt;reason&gt; &lt;details&gt;</code> — Report spam or abuse',
        ].join('\n');
        if (webUrl) {
          replyMarkup = {
            inline_keyboard: [[{ text: 'Open Help Center', url: `${webUrl}/help` }]],
          };
        }
        break;
      }

      case 'contact': {
        const adminProfiles = await db
          .select({ displayName: profiles.displayName, telegramHandle: profiles.telegramHandle })
          .from(profiles)
          .where(eq(profiles.role, 'admin'))
          .limit(5);
        const handles = adminProfiles
          .map((a) => (a.telegramHandle ? `@${escapeHtml(a.telegramHandle)}` : escapeHtml(a.displayName || 'Admin')))
          .filter(Boolean);

        replyText = [
          '<b>Contact KRISH GROUP RANKING PRO</b>',
          '',
          `• Platform Administrators: ${handles.length > 0 ? handles.join(', ') : 'Managed via Admin Panel'}`,
          '• Submit Feedback: <code>/feedback &lt;your message&gt;</code>',
          '• Submit Feature Request: <code>/feature_request &lt;idea&gt;</code> or <code>/suggest &lt;idea&gt;</code>',
          '• Report Integrity Issue: <code>/report &lt;spam|abuse|broken_bot&gt; &lt;details&gt;</code>',
        ].join('\n');
        if (webUrl) {
          replyMarkup = {
            inline_keyboard: [
              [
                { text: 'Open Web Platform', url: webUrl },
                { text: 'Feature Board', url: `${webUrl}/updates` },
              ],
            ],
          };
        }
        break;
      }

      case 'feedback': {
        if (!rawArgsText || rawArgsText.length < 5) {
          replyText =
            '<b>Send Platform Feedback</b>\nUsage: <code>/feedback &lt;your feedback message&gt;</code>\nYour message is saved directly to the platform database for administrator review.';
          break;
        }
        const actor = await getTelegramActorContext(message.from?.id, message.from?.username);
        const created = await createFeatureRequest({
          requestType: 'improvement',
          title: `[Feedback] ${rawArgsText.slice(0, 100)}`,
          description: rawArgsText,
          priority: 'normal',
          submitterUid: actor.profile?.uid ?? null,
          submitterEmail: actor.profile?.email ?? null,
          submitterTelegramId: message.from?.id ? String(message.from.id) : null,
          submitterTelegramUsername: message.from?.username ?? null,
        });
        replyText = [
          `<b>Feedback Received (#${created.id})</b>`,
          '',
          `• Status: <b>Submitted</b>`,
          `• Saved Message: <i>${escapeHtml(rawArgsText.slice(0, 220))}</i>`,
          '',
          'Thank you! Platform administrators can review and track this on the Future Updates board.',
        ].join('\n');
        break;
      }

      // ============================================================
      // RANKING COMMANDS (3)
      // ============================================================
      case 'globalrank': {
        const view = await buildLeaderboardView({
          period: 'all_time',
          limit: 10,
          page: 1,
          countryCode: '',
        });
        replyText = view.text;
        replyMarkup = view.replyMarkup;
        break;
      }

      case 'groupcompare': {
        if (args.length < 2) {
          replyText =
            '<b>Compare Two Verified Groups</b>\nUsage: <code>/groupcompare &lt;group1_id_or_@user&gt; &lt;group2_id_or_@user&gt;</code>';
          break;
        }
        const [g1, g2] = await Promise.all([
          resolveGroup({ query: args[0], chat, ensureGroupRegistered }),
          resolveGroup({ query: args[1], chat, ensureGroupRegistered }),
        ]);
        if (!g1 || !g2) {
          replyText =
            '<b>Group Not Found</b>\nOne or both groups could not be matched in verified records. Use <code>/groups</code> to see group IDs and usernames.';
          break;
        }
        const s1 = Number(g1.allTimeScore || 0);
        const s2 = Number(g2.allTimeScore || 0);
        const winner = s1 === s2 ? 'Tied' : s1 > s2 ? g1.title : g2.title;
        replyText = [
          '<b>Verified Group Comparison</b>',
          '',
          `<b>1. ${escapeHtml(g1.title)}</b>`,
          `• Rank: <b>${g1.allTimeRank ? `#${g1.allTimeRank}` : 'Unranked'}</b> · Score: <b>${s1.toFixed(1)}</b> · Members: <b>${g1.memberCount.toLocaleString()}</b>`,
          `• XP/Lv: <b>Lv.${g1.level}</b> (${g1.xp.toLocaleString()} XP) · Events: <b>${g1.totalVerifiedEvents.toLocaleString()}</b>`,
          '',
          `<b>2. ${escapeHtml(g2.title)}</b>`,
          `• Rank: <b>${g2.allTimeRank ? `#${g2.allTimeRank}` : 'Unranked'}</b> · Score: <b>${s2.toFixed(1)}</b> · Members: <b>${g2.memberCount.toLocaleString()}</b>`,
          `• XP/Lv: <b>Lv.${g2.level}</b> (${g2.xp.toLocaleString()} XP) · Events: <b>${g2.totalVerifiedEvents.toLocaleString()}</b>`,
          '',
          `🏆 <b>Leader:</b> ${escapeHtml(winner)} (Δ ${Math.abs(s1 - s2).toFixed(1)} pts)`,
        ].join('\n');
        break;
      }

      case 'memberstats': {
        const targetUser = message.reply_to_message?.from ?? message.from;
        if (!targetUser?.id) {
          replyText = '<b>Member Stats Unavailable</b>\nCould not identify your Telegram user ID.';
          break;
        }
        const actorHash = hashTelegramActorId(targetUser.id);
        const targetGroup = await resolveGroup({
          query: rawArgsText || undefined,
          chat,
          ensureGroupRegistered,
        });

        const whereClause = targetGroup
          ? and(eq(activityEvents.actorHash, actorHash), eq(activityEvents.groupId, targetGroup.id))
          : eq(activityEvents.actorHash, actorHash);

        const [agg] = await db
          .select({
            totalEvents: sql<number>`count(*)::int`,
            acceptedEvents: sql<number>`count(*) FILTER (WHERE ${activityEvents.isAccepted} = true)::int`,
            rejectedEvents: sql<number>`count(*) FILTER (WHERE ${activityEvents.isAccepted} = false)::int`,
            totalPoints: sql<number>`coalesce(sum(CASE WHEN ${activityEvents.isAccepted} THEN ${activityEvents.pointsAwarded}::numeric ELSE 0 END), 0)::float`,
            activeDays: sql<number>`count(DISTINCT ${activityEvents.eventDate})::int`,
          })
          .from(activityEvents)
          .where(whereClause);

        const dayRows = await db
          .select({ d: activityEvents.eventDate })
          .from(activityEvents)
          .where(and(whereClause, eq(activityEvents.isAccepted, true)))
          .orderBy(desc(activityEvents.eventDate))
          .limit(90);

        const streakInfo = computeConsecutiveUtcDayStreak(dayRows.map((r) => r.d));

        replyText = [
          `<b>Verified Member Stats — ${escapeHtml(targetUser.first_name || 'Member')}</b>`,
          targetGroup ? `<i>Scope: ${escapeHtml(targetGroup.title)}</i>` : '<i>Scope: All Verified Groups</i>',
          '',
          `• Accepted Verified Messages: <b>${(agg?.acceptedEvents ?? 0).toLocaleString()}</b>`,
          `• Filtered / Cooldown Events: <b>${(agg?.rejectedEvents ?? 0).toLocaleString()}</b>`,
          `• Points Contributed: <b>${Number(agg?.totalPoints ?? 0).toFixed(1)} pts</b>`,
          `• Active UTC Days: <b>${agg?.activeDays ?? 0}</b>`,
          `• Current Streak: <b>${streakInfo.currentStreak} day(s)</b> (Best: ${streakInfo.longestStreak}d)`,
        ].join('\n');
        break;
      }

      // ============================================================
      // GROUP MANAGEMENT & MODERATION COMMANDS (14)
      // ============================================================
      case 'groupinfo': {
        const g = await resolveGroup({ query: rawArgsText || undefined, chat, ensureGroupRegistered });
        if (!g) {
          replyText =
            '<b>Group Not Found</b>\nRun <code>/groupinfo</code> inside a verified group or pass a group ID / <code>@username</code>.';
          break;
        }
        const [settings, lockRow] = await Promise.all([
          getOrCreateGroupSettings(g.id),
          db.select().from(groupLocks).where(eq(groupLocks.groupId, g.id)).limit(1),
        ]);
        const trophy = getTrophyTier(g.allTimeRank);
        replyText = [
          `<b>Group Info — ${escapeHtml(g.title)}</b>`,
          '',
          `• Database ID: <code>${g.id}</code> · Chat ID: <code>${escapeHtml(g.telegramChatId)}</code>`,
          `• Username: ${g.username ? `@${escapeHtml(g.username)}` : '<i>Private Group</i>'} · Type: <b>${escapeHtml(g.chatType)}</b>`,
          `• Country / Category: <b>${escapeHtml(g.countryCode || 'Global')}</b> · <b>${escapeHtml(g.category)}</b>`,
          `• Members: <b>${g.memberCount.toLocaleString()}</b> · Rank: <b>${g.allTimeRank ? `#${g.allTimeRank}` : 'Unranked'}</b> (${trophy ? trophy.toUpperCase() : 'UNRANKED'})`,
          `• Bot Status: <b>${escapeHtml(g.botStatus)}</b> (Pin: ${g.canPinMessages ? 'Yes' : 'No'} · Delete: ${g.canDeleteMessages ? 'Yes' : 'No'} · Restrict: ${g.canRestrictMembers ? 'Yes' : 'No'})`,
          `• Protections: Anti-Spam <b>${settings.antiSpamEnabled ? 'ON' : 'OFF'}</b> · Anti-Flood <b>${settings.antiFloodEnabled ? 'ON' : 'OFF'}</b> · Chat Lock <b>${lockRow[0]?.isLocked ? `LOCKED (${lockRow[0].lockScope})` : 'OPEN'}</b>`,
        ].join('\n');
        break;
      }

      case 'grouphealth': {
        const g = await resolveGroup({ query: rawArgsText || undefined, chat, ensureGroupRegistered });
        if (!g) {
          replyText = '<b>Group Not Found</b>\nRun <code>/grouphealth</code> inside a verified group or specify a group ID.';
          break;
        }
        const health = await computeGroupHealth(g);
        const lines = [
          `<b>Group Health Diagnostics — ${escapeHtml(g.title)}</b>`,
          `• Overall Score: <b>${health.score}/100</b> (${escapeHtml(health.status.toUpperCase())})`,
          '',
        ];
        for (const c of health.checks) {
          const icon = c.status === 'pass' ? '✅' : c.status === 'warn' ? '⚠️' : '❌';
          lines.push(`${icon} <b>${escapeHtml(c.label)}</b>: ${escapeHtml(c.detail)}`);
        }
        replyText = lines.join('\n');
        break;
      }

      case 'groupactivity': {
        const g = await resolveGroup({ query: rawArgsText || undefined, chat, ensureGroupRegistered });
        if (!g) {
          replyText = '<b>Group Not Found</b>\nRun <code>/groupactivity</code> inside a verified group or specify a group ID.';
          break;
        }
        const since7d = new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 10);
        const daily = await db
          .select()
          .from(dailyScores)
          .where(and(eq(dailyScores.groupId, g.id), gte(dailyScores.scoreDate, since7d)))
          .orderBy(desc(dailyScores.scoreDate))
          .limit(7);

        const totalMsgs = daily.reduce((s, d) => s + d.messageCount, 0);
        const totalSpam = daily.reduce((s, d) => s + d.rejectedSpamCount, 0);
        const maxPart = daily.reduce((m, d) => Math.max(m, d.activeParticipants), 0);

        const lines = [
          `<b>7-Day Verified Activity — ${escapeHtml(g.title)}</b>`,
          `• Accepted Messages (7d): <b>${totalMsgs.toLocaleString()}</b>`,
          `• Peak Daily Active Participants: <b>${maxPart.toLocaleString()}</b>`,
          `• Spam / Cooldown Filtered (7d): <b>${totalSpam.toLocaleString()}</b>`,
          '',
        ];
        if (daily.length === 0) {
          lines.push('<i>No daily activity records captured in the last 7 days.</i>');
        } else {
          for (const d of daily) {
            lines.push(
              `• <code>${d.scoreDate}</code>: <b>${d.messageCount}</b> msgs · <b>${d.activeParticipants}</b> users · <b>${Number(d.totalScore).toFixed(1)}</b> pts`
            );
          }
        }
        replyText = lines.join('\n');
        break;
      }

      case 'groupgrowth': {
        const g = await resolveGroup({ query: rawArgsText || undefined, chat, ensureGroupRegistered });
        if (!g) {
          replyText = '<b>Group Not Found</b>\nRun <code>/groupgrowth</code> inside a verified group or specify a group ID.';
          break;
        }
        const since7d = new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 10);
        const daily = await db
          .select()
          .from(dailyScores)
          .where(and(eq(dailyScores.groupId, g.id), gte(dailyScores.scoreDate, since7d)))
          .orderBy(desc(dailyScores.scoreDate));
        const joins7d = daily.reduce((s, d) => s + d.verifiedJoins, 0);
        const leaves7d = daily.reduce((s, d) => s + d.verifiedLeaves, 0);
        const net7d = joins7d - leaves7d;
        const netAll = g.totalVerifiedJoins - g.totalVerifiedLeaves;

        replyText = [
          `<b>Verified Member Growth — ${escapeHtml(g.title)}</b>`,
          '',
          `• Current Members: <b>${g.memberCount.toLocaleString()}</b>`,
          `• Baseline When Connected: <b>${g.baselineMemberCount.toLocaleString()}</b>`,
          `• 7-Day Joins / Leaves: <b>+${joins7d}</b> / <b>-${leaves7d}</b> (Net: <b>${net7d >= 0 ? `+${net7d}` : net7d}</b>)`,
          `• All-Time Verified Joins / Leaves: <b>+${g.totalVerifiedJoins}</b> / <b>-${g.totalVerifiedLeaves}</b> (Net: <b>${netAll >= 0 ? `+${netAll}` : netAll}</b>)`,
        ].join('\n');
        break;
      }

      case 'groupadmins': {
        const g = await resolveGroup({ query: rawArgsText || undefined, chat, ensureGroupRegistered });
        const targetChatId = g?.telegramChatId ?? (isGroupChat ? String(chatId) : null);
        if (!targetChatId) {
          replyText = '<b>Usage:</b> Run <code>/groupadmins</code> inside a Telegram group or pass a verified group ID.';
          break;
        }
        const res = await getTelegramChatAdministrators(targetChatId);
        if (!res.ok) {
          replyText = `<b>Unable to Fetch Group Admins</b>\nTelegram API: <code>${escapeHtml(res.error)}</code>`;
          break;
        }
        const lines = [
          `<b>Live Telegram Group Administrators (${res.admins.length})</b>`,
          g ? `<i>${escapeHtml(g.title)}</i>` : '',
          '',
        ].filter(Boolean);
        for (const a of res.admins.slice(0, 30)) {
          const roleBadge = a.status === 'creator' ? '👑 Owner' : '🛡️ Admin';
          const botTag = a.user.is_bot ? ' [BOT]' : '';
          const handle = a.user.username ? ` (@${escapeHtml(a.user.username)})` : '';
          lines.push(`• ${roleBadge}: <b>${escapeHtml(a.user.first_name)}</b>${handle}${botTag}`);
        }
        replyText = lines.join('\n');
        break;
      }

      case 'groupmembers': {
        const g = await resolveGroup({ query: rawArgsText || undefined, chat, ensureGroupRegistered });
        if (!g) {
          replyText = '<b>Group Not Found</b>\nRun <code>/groupmembers</code> inside a verified group or specify a group ID.';
          break;
        }
        // Live refresh member count from Telegram when possible
        let liveCount = g.memberCount;
        const verified = await verifyAndFetchTelegramGroup(g.telegramChatId);
        if (verified.ok) {
          liveCount = verified.group.memberCount;
          await db
            .update(groups)
            .set({
              memberCount: liveCount,
              botStatus: verified.group.botStatus,
              canPinMessages: verified.group.canPinMessages,
              canDeleteMessages: verified.group.canDeleteMessages,
              canRestrictMembers: verified.group.canRestrictMembers,
              lastSyncedAt: new Date(),
              updatedAt: new Date(),
            })
            .where(eq(groups.id, g.id));
        }

        const today = getPeriodKeysUtc(new Date()).scoreDate;
        const [todayRow] = await db
          .select()
          .from(dailyScores)
          .where(and(eq(dailyScores.groupId, g.id), eq(dailyScores.scoreDate, today)))
          .limit(1);

        replyText = [
          `<b>Live Group Members — ${escapeHtml(g.title)}</b>`,
          '',
          `• Live Telegram Member Count: <b>${liveCount.toLocaleString()}</b>`,
          `• Active Participants Today (UTC): <b>${(todayRow?.activeParticipants ?? 0).toLocaleString()}</b>`,
          `• Verified Joins Today: <b>+${todayRow?.verifiedJoins ?? 0}</b> · Leaves Today: <b>-${todayRow?.verifiedLeaves ?? 0}</b>`,
        ].join('\n');
        break;
      }

      case 'setrules': {
        if (!isGroupChat) {
          replyText = '<b>Group Chat Required</b>\nRun <code>/setrules &lt;your group rules&gt;</code> inside your Telegram group as an administrator.';
          break;
        }
        const allowed = await verifyCallerIsGroupOrPlatformAdmin({
          chatId,
          userId: message.from?.id,
          username: message.from?.username,
          senderChatId: message.sender_chat?.id,
        });
        if (!allowed) {
          replyText = '<b>Group Administrator Required</b>\nOnly group administrators can update group rules.';
          break;
        }
        if (!rawArgsText) {
          replyText = '<b>Usage:</b> <code>/setrules 1. Be respectful. 2. No spam links.</code>';
          break;
        }
        const g = await ensureGroupRegistered(String(chatId));
        if (!g) {
          replyText = '<b>Group Not Verified</b>\nMake sure the bot is active in this group.';
          break;
        }
        await updateGroupSettings(g.id, { rulesText: rawArgsText.slice(0, 3000) }, null);
        await logModerationAction({
          groupId: g.id,
          telegramChatId: String(chatId),
          action: 'setrules',
          actorTelegramId: message.from?.id,
          actorName: message.from?.first_name || 'Admin',
          reason: 'Updated group rules',
          telegramMessageId: message.message_id,
        });
        replyText = `<b>Group Rules Updated</b>\nSaved rules for <b>${escapeHtml(g.title)}</b>. Members can view them anytime with <code>/rules</code>.`;
        break;
      }

      case 'lock':
      case 'unlock': {
        if (!isGroupChat) {
          replyText = `<b>Group Chat Required</b>\nRun <code>/${command}</code> inside your Telegram supergroup as an administrator.`;
          break;
        }
        const allowed = await verifyCallerIsGroupOrPlatformAdmin({
          chatId,
          userId: message.from?.id,
          username: message.from?.username,
        });
        if (!allowed) {
          replyText = `<b>Group Administrator Required</b>\nOnly group administrators can run <code>/${command}</code>.`;
          break;
        }

        const isLock = command === 'lock';
        const scope = (args[0] || 'all').toLowerCase();
        const supportedScopes = ['all', 'media', 'links', 'polls', 'stickers', 'forwards', 'photos', 'videos', 'bots'];
        if (!supportedScopes.includes(scope)) {
          replyText = `<b>Unsupported Lock Type</b>\nAvailable: <code>${supportedScopes.join('</code>, <code>')}</code>\nUse <code>/locktypes</code> to inspect current lock statuses.`;
          break;
        }
        const validScope = scope;

        let tgRes: { ok: true } | { ok: false; error: string } = { ok: true };
        if (['all', 'media', 'links', 'polls', 'stickers', 'photos', 'videos'].includes(validScope)) {
          const permissions = isLock
            ? validScope === 'media'
              ? {
                  can_send_messages: true,
                  can_send_photos: false,
                  can_send_videos: false,
                  can_send_documents: false,
                  can_send_audios: false,
                  can_send_video_notes: false,
                  can_send_voice_notes: false,
                  can_send_other_messages: false,
                }
              : validScope === 'photos'
                ? { can_send_messages: true, can_send_photos: false }
                : validScope === 'videos'
                  ? { can_send_messages: true, can_send_videos: false, can_send_video_notes: false }
                  : validScope === 'stickers'
                    ? { can_send_messages: true, can_send_other_messages: false }
                    : validScope === 'links'
                      ? { can_send_messages: true, can_add_web_page_previews: false }
                      : validScope === 'polls'
                        ? { can_send_messages: true, can_send_polls: false }
                        : {
                            can_send_messages: false,
                            can_send_photos: false,
                            can_send_videos: false,
                            can_send_documents: false,
                            can_send_audios: false,
                            can_send_polls: false,
                            can_send_other_messages: false,
                            can_add_web_page_previews: false,
                          }
            : {
                can_send_messages: true,
                can_send_audios: true,
                can_send_documents: true,
                can_send_photos: true,
                can_send_videos: true,
                can_send_video_notes: true,
                can_send_voice_notes: true,
                can_send_polls: true,
                can_send_other_messages: true,
                can_add_web_page_previews: true,
                can_invite_users: true,
              };

          tgRes = await setTelegramChatPermissions({ chatId, permissions });
          if (!tgRes.ok && validScope === 'all') {
            replyText = [
              `<b>Unable to ${isLock ? 'Lock' : 'Unlock'} Group</b>`,
              `Telegram API: <code>${escapeHtml(tgRes.error)}</code>`,
              '<i>Ensure the bot is promoted to Administrator with Restrict Members permission.</i>',
            ].join('\n');
            break;
          }
        }

        const g = await ensureGroupRegistered(String(chatId));
        if (g) {
          const currSettings = await getOrCreateGroupSettings(g.id);
          const currentLocks = { ...(currSettings.locks || {}) };
          if (validScope === 'all' && !isLock) {
            for (const k of ['media', 'links', 'polls', 'stickers', 'forwards', 'photos', 'videos', 'bots']) {
              currentLocks[k] = false;
            }
          } else {
            currentLocks[validScope] = isLock;
          }
          await db
            .update(groupSettings)
            .set({ locks: currentLocks, updatedAt: new Date() })
            .where(eq(groupSettings.groupId, g.id));

          await db
            .insert(groupLocks)
            .values({
              groupId: g.id,
              telegramChatId: String(chatId),
              isLocked: isLock,
              lockScope: validScope,
              lockedByTelegramUserId: message.from?.id ? String(message.from.id) : null,
              updatedAt: new Date(),
            })
            .onConflictDoUpdate({
              target: groupLocks.groupId,
              set: {
                isLocked: isLock,
                lockScope: validScope,
                lockedByTelegramUserId: message.from?.id ? String(message.from.id) : null,
                updatedAt: new Date(),
              },
            });
          await logModerationAction({
            groupId: g.id,
            telegramChatId: String(chatId),
            action: isLock ? `lock:${validScope}` : `unlock:${validScope}`,
            actorTelegramId: message.from?.id,
            actorName: message.from?.first_name || 'Admin',
            reason: isLock ? `Locked ${validScope}` : `Unlocked ${validScope}`,
            telegramMessageId: message.message_id,
          });
        }

        replyText = isLock
          ? `🔒 <b>Group Lock Enabled (${escapeHtml(validScope.toUpperCase())})</b>\nNon-admin messages matching <code>${escapeHtml(validScope)}</code> are now restricted &amp; enforced.${!tgRes.ok ? `\n<i>Note: Message enforcement active; Telegram permission API note: ${escapeHtml(tgRes.error)}</i>` : ''}\nUse <code>/unlock ${escapeHtml(validScope)}</code> to restore.`
          : `🔓 <b>Group Lock Lifted (${escapeHtml(validScope.toUpperCase())})</b>\nStandard member permissions for <code>${escapeHtml(validScope)}</code> have been restored.`;
        break;
      }

      case 'mute':
      case 'unmute': {
        if (!isGroupChat) {
          replyText = `<b>Group Chat Required</b>\nReply to a member's message inside a group with <code>/${command}</code>.`;
          break;
        }
        const allowed = await verifyCallerIsGroupOrPlatformAdmin({
          chatId,
          userId: message.from?.id,
          username: message.from?.username,
        });
        if (!allowed) {
          replyText = `<b>Group Administrator Required</b>\nOnly group administrators can run <code>/${command}</code>.`;
          break;
        }

        const gMute = await ensureGroupRegistered(String(chatId)).catch(() => null);
        const resolved = await resolveExtendedTargetUser({
          chatId: String(chatId),
          groupId: gMute?.id ?? null,
          message,
          args,
        });
        const targetUserId = resolved.userId;
        const targetLabel = resolved.label;
        const remainingArgs = resolved.remainingArgs;

        if (!targetUserId) {
          replyText =
            command === 'mute'
              ? '<b>Usage:</b> Reply to a member with <code>/mute [10m|1h|1d] [reason]</code> or pass <code>/mute &lt;user_id|@username&gt; [duration]</code>.'
              : '<b>Usage:</b> Reply to a member with <code>/unmute</code> or pass <code>/unmute &lt;user_id|@username&gt;</code>.';
          break;
        }

        if (command === 'mute') {
          const targetIsAdmin = await isTelegramChatAdministrator(chatId, targetUserId).catch(() => ({ isAdmin: false }));
          if (targetIsAdmin.isAdmin) {
            replyText = '<b>Action Blocked</b>\nCannot mute a verified Group Administrator or Owner.';
            break;
          }

          const dur = parseMuteDurationSeconds(remainingArgs[0]);
          const reason = (dur.consumed ? remainingArgs.slice(1) : remainingArgs).join(' ').trim();
          const untilUnix = Math.floor(Date.now() / 1000) + dur.seconds;

          const res = await restrictTelegramChatMember({
            chatId,
            userId: targetUserId,
            untilDateUnix: untilUnix,
            permissions: {
              can_send_messages: false,
              can_send_photos: false,
              can_send_videos: false,
              can_send_documents: false,
              can_send_audios: false,
              can_send_polls: false,
              can_send_other_messages: false,
              can_add_web_page_previews: false,
            },
          });

          if (!res.ok) {
            replyText = [
              '<b>Mute Failed</b>',
              `Telegram API: <code>${escapeHtml(res.error)}</code>`,
              '<i>Ensure the bot has Restrict Members admin permission and the target is not a group admin.</i>',
            ].join('\n');
            break;
          }

          if (gMute) {
            await db
              .insert(groupMutes)
              .values({
                groupId: gMute.id,
                telegramChatId: String(chatId),
                telegramUserId: String(targetUserId),
                firstName: targetLabel.slice(0, 120),
                mutedByUserId: message.from?.id ? String(message.from.id) : null,
                reason: (reason || `Muted for ${dur.label}`).slice(0, 300),
                untilTimestamp: new Date(untilUnix * 1000),
              })
              .onConflictDoUpdate({
                target: [groupMutes.groupId, groupMutes.telegramUserId],
                set: {
                  reason: (reason || `Muted for ${dur.label}`).slice(0, 300),
                  mutedByUserId: message.from?.id ? String(message.from.id) : null,
                  untilTimestamp: new Date(untilUnix * 1000),
                  createdAt: new Date(),
                },
              })
              .catch(() => {});
          }

          await logModerationAction({
            groupId: gMute?.id ?? null,
            telegramChatId: String(chatId),
            action: 'mute',
            targetTelegramId: targetUserId,
            targetName: targetLabel,
            actorTelegramId: message.from?.id,
            actorName: message.from?.first_name || 'Admin',
            reason: reason || `Muted for ${dur.label}`,
            telegramMessageId: message.message_id,
          });

          replyText = [
            `🔇 <b>Member Muted</b>`,
            `• Member: <b>${escapeHtml(targetLabel)}</b> (<code>${targetUserId}</code>)`,
            `• Duration: <b>${escapeHtml(dur.label)}</b>`,
            reason ? `• Reason: ${escapeHtml(reason)}` : '',
          ]
            .filter(Boolean)
            .join('\n');
        } else {
          const res = await restrictTelegramChatMember({
            chatId,
            userId: targetUserId,
            permissions: {
              can_send_messages: true,
              can_send_audios: true,
              can_send_documents: true,
              can_send_photos: true,
              can_send_videos: true,
              can_send_video_notes: true,
              can_send_voice_notes: true,
              can_send_polls: true,
              can_send_other_messages: true,
              can_add_web_page_previews: true,
              can_invite_users: true,
            },
          });

          if (!res.ok) {
            replyText = `<b>Unmute Failed</b>\nTelegram API: <code>${escapeHtml(res.error)}</code>`;
            break;
          }

          if (gMute) {
            await db
              .delete(groupMutes)
              .where(and(eq(groupMutes.groupId, gMute.id), eq(groupMutes.telegramUserId, String(targetUserId))))
              .catch(() => {});
          }

          await logModerationAction({
            groupId: gMute?.id ?? null,
            telegramChatId: String(chatId),
            action: 'unmute',
            targetTelegramId: targetUserId,
            targetName: targetLabel,
            actorTelegramId: message.from?.id,
            actorName: message.from?.first_name || 'Admin',
            reason: 'Permissions restored',
            telegramMessageId: message.message_id,
          });

          replyText = `🔊 <b>Member Unmuted</b>\n• Member: <b>${escapeHtml(targetLabel)}</b> (<code>${targetUserId}</code>)\nChat sending permissions restored.`;
        }
        break;
      }

      case 'warn': {
        if (!isGroupChat) {
          replyText = '<b>Group Chat Required</b>\nReply to a member inside a group with <code>/warn [reason]</code>.';
          break;
        }
        const allowed = await verifyCallerIsGroupOrPlatformAdmin({
          chatId,
          userId: message.from?.id,
          username: message.from?.username,
        });
        if (!allowed) {
          replyText = '<b>Group Administrator Required</b>\nOnly group administrators can issue warnings.';
          break;
        }
        const g = await ensureGroupRegistered(String(chatId));
        if (!g) {
          replyText = '<b>Group Not Verified</b>\nMake sure the bot is active in this group.';
          break;
        }

        const resolved = await resolveExtendedTargetUser({
          chatId: String(chatId),
          groupId: g.id,
          message,
          args,
        });
        const targetId = resolved.userId ? String(resolved.userId) : '';
        const targetName = resolved.label;
        const reasonArgs = resolved.remainingArgs;

        if (!targetId) {
          replyText = '<b>Usage:</b> Reply to a member with <code>/warn [reason]</code> or pass <code>/warn &lt;user_id|@username&gt; [reason]</code>.';
          break;
        }

        const targetIsAdmin = await isTelegramChatAdministrator(chatId, Number(targetId)).catch(() => ({ isAdmin: false }));
        if (targetIsAdmin.isAdmin) {
          replyText = '<b>Action Blocked</b>\nCannot issue warnings to a verified Group Administrator or Owner.';
          break;
        }

        const reason = reasonArgs.join(' ').trim() || 'Group rule violation';
        await db.insert(groupWarnings).values({
          groupId: g.id,
          telegramChatId: String(chatId),
          targetTelegramUserId: targetId,
          targetName,
          reason: reason.slice(0, 300),
          issuedByTelegramUserId: message.from?.id ? String(message.from.id) : null,
          issuedByName: message.from?.first_name || 'Admin',
          isActive: true,
        });

        const activeWarns = await db
          .select({ id: groupWarnings.id })
          .from(groupWarnings)
          .where(
            and(
              eq(groupWarnings.groupId, g.id),
              eq(groupWarnings.targetTelegramUserId, targetId),
              eq(groupWarnings.isActive, true)
            )
          );

        const warnCount = activeWarns.length;
        let autoActionNote = '';
        if (warnCount >= 3) {
          const muteRes = await restrictTelegramChatMember({
            chatId,
            userId: targetId,
            untilDateUnix: Math.floor(Date.now() / 1000) + 3600,
            permissions: { can_send_messages: false },
          });
          autoActionNote = muteRes.ok
            ? '\n🔇 <b>Auto-Action:</b> Reached 3 warnings — member automatically muted for 1 hour.'
            : `\n⚠️ Reached 3 warnings (auto-mute skipped: ${escapeHtml(muteRes.error)}).`;
        }

        await logModerationAction({
          groupId: g.id,
          telegramChatId: String(chatId),
          action: warnCount >= 3 ? 'warn_automute' : 'warn',
          targetTelegramId: targetId,
          targetName,
          actorTelegramId: message.from?.id,
          actorName: message.from?.first_name || 'Admin',
          reason: `${reason} (${warnCount}/3)`,
          telegramMessageId: message.message_id,
        });

        replyText = [
          `⚠️ <b>Warning Issued (${warnCount}/3)</b>`,
          `• Member: <b>${escapeHtml(targetName)}</b> (<code>${targetId}</code>)`,
          `• Reason: ${escapeHtml(reason)}`,
          autoActionNote,
        ]
          .filter(Boolean)
          .join('\n');
        break;
      }

      case 'warnings': {
        if (!isGroupChat) {
          replyText = '<b>Group Chat Required</b>\nRun <code>/warnings</code> inside a Telegram group.';
          break;
        }
        const g = await ensureGroupRegistered(String(chatId));
        if (!g) {
          replyText = '<b>Group Not Registered</b>';
          break;
        }
        const resolved = await resolveExtendedTargetUser({
          chatId: String(chatId),
          groupId: g.id,
          message,
          args,
        });
        const targetId = resolved.userId
          ? String(resolved.userId)
          : message.from?.id
            ? String(message.from.id)
            : '';

        const list = await db
          .select()
          .from(groupWarnings)
          .where(
            and(
              eq(groupWarnings.groupId, g.id),
              eq(groupWarnings.targetTelegramUserId, targetId),
              eq(groupWarnings.isActive, true)
            )
          )
          .orderBy(desc(groupWarnings.createdAt))
          .limit(10);

        if (list.length === 0) {
          replyText = `<b>Active Warnings (0/3)</b>\nUser <code>${escapeHtml(targetId)}</code> has no active warnings in <b>${escapeHtml(g.title)}</b>.`;
          break;
        }

        const lines = [
          `<b>Active Warnings (${list.length}/3) — ${escapeHtml(list[0].targetName)}</b>`,
          '',
        ];
        list.forEach((w, idx) => {
          lines.push(
            `${idx + 1}. ${escapeHtml(w.reason)} <i>(${new Date(w.createdAt).toISOString().slice(0, 10)})</i>`
          );
        });
        replyText = lines.join('\n');
        break;
      }

      case 'resetwarns': {
        if (!isGroupChat) {
          replyText = '<b>Group Chat Required</b>\nReply to a member inside a group with <code>/resetwarns</code>.';
          break;
        }
        const allowed = await verifyCallerIsGroupOrPlatformAdmin({
          chatId,
          userId: message.from?.id,
          username: message.from?.username,
        });
        if (!allowed) {
          replyText = '<b>Group Administrator Required</b>\nOnly group administrators can reset warnings.';
          break;
        }
        const g = await ensureGroupRegistered(String(chatId));
        if (!g) {
          replyText = '<b>Group Not Registered</b>';
          break;
        }
        const targetId = message.reply_to_message?.from?.id
          ? String(message.reply_to_message.from.id)
          : args[0] && /^\d{4,20}$/.test(args[0])
            ? args[0]
            : '';
        if (!targetId) {
          replyText = '<b>Usage:</b> Reply to a member with <code>/resetwarns</code> or pass <code>/resetwarns &lt;user_id&gt;</code>.';
          break;
        }

        const cleared = await db
          .update(groupWarnings)
          .set({ isActive: false })
          .where(
            and(
              eq(groupWarnings.groupId, g.id),
              eq(groupWarnings.targetTelegramUserId, targetId),
              eq(groupWarnings.isActive, true)
            )
          )
          .returning({ id: groupWarnings.id });

        await logModerationAction({
          groupId: g.id,
          telegramChatId: String(chatId),
          action: 'resetwarns',
          targetTelegramId: targetId,
          targetName: `User ${targetId}`,
          actorTelegramId: message.from?.id,
          actorName: message.from?.first_name || 'Admin',
          reason: `Cleared ${cleared.length} warning(s)`,
          telegramMessageId: message.message_id,
        });

        replyText = `✅ <b>Warnings Reset</b>\nCleared <b>${cleared.length}</b> active warning(s) for user <code>${escapeHtml(targetId)}</code>.`;
        break;
      }

      // ============================================================
      // CHANNEL MANAGEMENT COMMANDS (4)
      // ============================================================
      case 'channelinfo': {
        const ch = await resolveChannel(rawArgsText || undefined);
        if (!ch) {
          replyText = '<b>No Registered Channels Found</b>\nRegister an authorized channel with <code>/addchannel @yourchannel</code>.';
          break;
        }
        replyText = [
          `<b>Channel Info — ${escapeHtml(ch.title)}</b>`,
          '',
          `• Database ID: <code>${ch.id}</code> · Chat ID: <code>${escapeHtml(ch.telegramChatId)}</code>`,
          `• Username: ${ch.username ? `@${escapeHtml(ch.username)}` : '<i>Private Channel</i>'}`,
          `• Subscribers: <b>${ch.memberCount.toLocaleString()}</b>`,
          `• Bot Status: <b>${escapeHtml(ch.botStatus)}</b>`,
          `• Can Post Messages: <b>${ch.canPostMessages ? 'Yes' : 'No'}</b> · Can Pin: <b>${ch.canPinMessages ? 'Yes' : 'No'}</b>`,
          `• Authorized &amp; Active: <b>${ch.isAuthorized && ch.isActive ? 'Yes' : 'No'}</b>`,
        ].join('\n');
        break;
      }

      case 'channelhealth': {
        const ch = await resolveChannel(rawArgsText || undefined);
        if (!ch) {
          replyText = '<b>Channel Not Found</b>\nUse <code>/channels</code> to view registered channels.';
          break;
        }
        const sync = await syncChannelStatus(ch.id);
        const deliveries = await db
          .select({ status: broadcastRecipients.status })
          .from(broadcastRecipients)
          .where(
            and(
              eq(broadcastRecipients.destinationType, 'channel'),
              eq(broadcastRecipients.destinationId, ch.id)
            )
          );
        const sentCnt = deliveries.filter((d) => d.status === 'sent').length;
        const failCnt = deliveries.filter((d) => d.status === 'failed').length;
        const latest = sync.ok ? sync.channel : ch;
        const healthy = latest.isActive && latest.isAuthorized && latest.canPostMessages;

        replyText = [
          `<b>Channel Health — ${escapeHtml(latest.title)}</b>`,
          `• Status: <b>${healthy ? '✅ HEALTHY' : '⚠️ ATTENTION NEEDED'}</b>`,
          `• Live Bot Role: <b>${escapeHtml(latest.botStatus)}</b>`,
          `• Post Permission: <b>${latest.canPostMessages ? 'Granted' : 'Missing'}</b> · Pin Permission: <b>${latest.canPinMessages ? 'Granted' : 'Not Granted'}</b>`,
          `• Subscribers: <b>${latest.memberCount.toLocaleString()}</b>`,
          `• Broadcast Deliveries: <b>${sentCnt}</b> sent · <b>${failCnt}</b> failed`,
          !sync.ok ? `• Sync Note: <code>${escapeHtml(sync.error)}</code>` : '',
        ]
          .filter(Boolean)
          .join('\n');
        break;
      }

      case 'channeladmins': {
        const ch = await resolveChannel(rawArgsText || undefined);
        if (!ch) {
          replyText = '<b>Channel Not Found</b>\nSpecify a channel ID or <code>@username</code>.';
          break;
        }
        const res = await getTelegramChatAdministrators(ch.telegramChatId);
        if (!res.ok) {
          replyText = `<b>Unable to Fetch Channel Admins</b>\nTelegram API: <code>${escapeHtml(res.error)}</code>`;
          break;
        }
        const lines = [
          `<b>Live Channel Administrators — ${escapeHtml(ch.title)} (${res.admins.length})</b>`,
          '',
        ];
        for (const a of res.admins.slice(0, 25)) {
          const badge = a.status === 'creator' ? '👑 Owner' : '🛡️ Admin';
          const handle = a.user.username ? ` (@${escapeHtml(a.user.username)})` : '';
          lines.push(`• ${badge}: <b>${escapeHtml(a.user.first_name)}</b>${handle}${a.user.is_bot ? ' [BOT]' : ''}`);
        }
        replyText = lines.join('\n');
        break;
      }

      case 'channelgrowth': {
        const ch = await resolveChannel(rawArgsText || undefined);
        if (!ch) {
          replyText = '<b>Channel Not Found</b>\nRegister an authorized channel with <code>/addchannel</code>.';
          break;
        }
        const prevSubs = ch.memberCount;
        const sync = await syncChannelStatus(ch.id);
        const currSubs = sync.ok ? sync.channel.memberCount : prevSubs;
        const delta = currSubs - prevSubs;
        const deliveries = await db
          .select({ status: broadcastRecipients.status })
          .from(broadcastRecipients)
          .where(
            and(
              eq(broadcastRecipients.destinationType, 'channel'),
              eq(broadcastRecipients.destinationId, ch.id)
            )
          );
        const sentCnt = deliveries.filter((d) => d.status === 'sent').length;

        replyText = [
          `<b>Channel Reach &amp; Growth — ${escapeHtml(ch.title)}</b>`,
          '',
          `• Verified Subscribers: <b>${currSubs.toLocaleString()}</b> (${delta >= 0 ? `+${delta}` : delta} since last sync)`,
          `• Successful Broadcast Posts: <b>${sentCnt.toLocaleString()}</b>`,
          `• Estimated Cumulative Post Reach: <b>${(currSubs * Math.max(1, sentCnt)).toLocaleString()}</b>`,
          `• Connected Since: <code>${new Date(ch.createdAt).toISOString().slice(0, 10)}</code>`,
        ].join('\n');
        break;
      }

      // ============================================================
      // REWARDS & LEVEL COMMANDS (4)
      // ============================================================
      case 'rewards': {
        const g = await resolveGroup({ query: rawArgsText || undefined, chat, ensureGroupRegistered });
        if (!g) {
          replyText = '<b>Group Not Found</b>\nRun <code>/rewards</code> inside a verified group or pass a group ID.';
          break;
        }
        const xpInfo = computeGroupXpAndLevel({
          allTimeScore: Number(g.allTimeScore || 0),
          totalVerifiedEvents: g.totalVerifiedEvents,
          totalVerifiedJoins: g.totalVerifiedJoins,
          memberCount: g.memberCount,
        });
        const unlocked = await db
          .select()
          .from(achievements)
          .where(eq(achievements.groupId, g.id))
          .orderBy(desc(achievements.unlockedAt));
        const trophy = getTrophyTier(g.allTimeRank);

        replyText = [
          `<b>Rewards &amp; Progression — ${escapeHtml(g.title)}</b>`,
          '',
          `• Level: <b>Lv.${xpInfo.level}</b> (${xpInfo.xp.toLocaleString()} XP · ${xpInfo.levelProgressPct}% to Lv.${xpInfo.level + 1})`,
          `• Trophy Tier: <b>${trophy ? trophy.toUpperCase() : 'UNRANKED'}</b> (Global Rank: ${g.allTimeRank ? `#${g.allTimeRank}` : 'Unranked'})`,
          `• Unlocked Milestone Badges: <b>${unlocked.length}</b>`,
          unlocked.length > 0
            ? unlocked
                .slice(0, 5)
                .map((b) => `  🏅 <b>${escapeHtml(b.title)}</b> (${escapeHtml(b.tier)})`)
                .join('\n')
            : '  <i>Keep generating verified group activity to unlock your first milestone badge!</i>',
        ].join('\n');
        break;
      }

      case 'streak': {
        const g = await resolveGroup({ query: rawArgsText || undefined, chat, ensureGroupRegistered });
        if (g) {
          const rows = await db
            .select({ d: dailyScores.scoreDate })
            .from(dailyScores)
            .where(and(eq(dailyScores.groupId, g.id), gte(dailyScores.messageCount, 1)))
            .orderBy(desc(dailyScores.scoreDate))
            .limit(120);
          const s = computeConsecutiveUtcDayStreak(rows.map((r) => r.d));
          replyText = [
            `🔥 <b>Verified Activity Streak — ${escapeHtml(g.title)}</b>`,
            '',
            `• Current Consecutive Streak: <b>${s.currentStreak} day(s)</b>`,
            `• Best Recorded Streak: <b>${s.longestStreak} day(s)</b>`,
            `• Last Active UTC Date: <code>${s.lastActiveDate || 'None yet'}</code>`,
          ].join('\n');
        } else if (message.from?.id) {
          const actorHash = hashTelegramActorId(message.from.id);
          const rows = await db
            .select({ d: activityEvents.eventDate })
            .from(activityEvents)
            .where(and(eq(activityEvents.actorHash, actorHash), eq(activityEvents.isAccepted, true)))
            .orderBy(desc(activityEvents.eventDate))
            .limit(120);
          const s = computeConsecutiveUtcDayStreak(rows.map((r) => r.d));
          replyText = [
            `🔥 <b>Your Personal Activity Streak</b>`,
            '',
            `• Current Consecutive Streak: <b>${s.currentStreak} day(s)</b>`,
            `• Best Recorded Streak: <b>${s.longestStreak} day(s)</b>`,
            `• Last Active UTC Date: <code>${s.lastActiveDate || 'None yet'}</code>`,
          ].join('\n');
        } else {
          replyText = '<b>Streak Unavailable</b>\nRun <code>/streak</code> inside a verified group.';
        }
        break;
      }

      case 'season': {
        const now = new Date();
        const { scoreMonth } = getPeriodKeysUtc(now);
        const endOfMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
        const daysLeft = Math.max(0, Math.ceil((endOfMonth.getTime() - now.getTime()) / 86_400_000));

        const topSeason = await db
          .select({
            rank: monthlyScores.rank,
            totalScore: monthlyScores.totalScore,
            messageCount: monthlyScores.messageCount,
            title: groups.title,
            memberCount: groups.memberCount,
          })
          .from(monthlyScores)
          .innerJoin(groups, eq(groups.id, monthlyScores.groupId))
          .where(and(eq(monthlyScores.scoreMonth, scoreMonth), eq(groups.isActive, true)))
          .orderBy(desc(monthlyScores.totalScore))
          .limit(10);

        const lines = [
          `🏆 <b>Monthly Ranking Season — ${escapeHtml(scoreMonth)}</b>`,
          `• Days Remaining in Season: <b>${daysLeft} day(s)</b>`,
          '',
        ];
        if (topSeason.length === 0) {
          lines.push('<i>No verified seasonal scores recorded for this month yet.</i>');
        } else {
          topSeason.forEach((row, idx) => {
            lines.push(
              `<b>#${row.rank ?? idx + 1}</b> ${escapeHtml(row.title)} — <b>${Number(row.totalScore).toFixed(1)} pts</b> (${row.messageCount} msgs · ${row.memberCount.toLocaleString()} members)`
            );
          });
        }
        replyText = lines.join('\n');
        break;
      }

      case 'championship': {
        const { scoreMonth } = getPeriodKeysUtc(new Date());
        const [allTimeTop3, seasonTop1, mostActive, topGrowth] = await Promise.all([
          db
            .select()
            .from(groups)
            .where(eq(groups.isActive, true))
            .orderBy(desc(groups.allTimeScore))
            .limit(3),
          db
            .select({ title: groups.title, score: monthlyScores.totalScore })
            .from(monthlyScores)
            .innerJoin(groups, eq(groups.id, monthlyScores.groupId))
            .where(and(eq(monthlyScores.scoreMonth, scoreMonth), eq(groups.isActive, true)))
            .orderBy(desc(monthlyScores.totalScore))
            .limit(1),
          db
            .select()
            .from(groups)
            .where(eq(groups.isActive, true))
            .orderBy(desc(groups.totalVerifiedEvents))
            .limit(1),
          db
            .select()
            .from(groups)
            .where(eq(groups.isActive, true))
            .orderBy(desc(groups.totalVerifiedJoins))
            .limit(1),
        ]);

        const medals = ['🏆 #1 Champion', '🥈 #2 Runner-Up', '🥉 #3 Bronze'];
        const lines = ['<b>KRISH GROUP RANKING PRO — Championship Podium</b>', ''];
        if (allTimeTop3.length === 0) {
          lines.push('No verified groups ranked yet.');
        } else {
          allTimeTop3.forEach((g, idx) => {
            lines.push(
              `${medals[idx]}: <b>${escapeHtml(g.title)}</b> — <b>${Number(g.allTimeScore).toFixed(1)} pts</b> (Lv.${g.level})`
            );
          });
        }
        lines.push('');
        if (seasonTop1[0]) {
          lines.push(
            `• Current Season (${scoreMonth}) Leader: <b>${escapeHtml(seasonTop1[0].title)}</b> (${Number(seasonTop1[0].score).toFixed(1)} pts)`
          );
        }
        if (mostActive[0]) {
          lines.push(
            `• Most Active Group: <b>${escapeHtml(mostActive[0].title)}</b> (${mostActive[0].totalVerifiedEvents.toLocaleString()} verified events)`
          );
        }
        if (topGrowth[0]) {
          lines.push(
            `• Top Growth Leader: <b>${escapeHtml(topGrowth[0].title)}</b> (+${topGrowth[0].totalVerifiedJoins.toLocaleString()} verified joins)`
          );
        }
        replyText = lines.join('\n');
        break;
      }

      // ============================================================
      // ANALYTICS & REPORT COMMANDS (5)
      // ============================================================
      case 'dailyreport': {
        const { scoreDate } = getPeriodKeysUtc(new Date());
        const rows = await db
          .select({
            title: groups.title,
            score: dailyScores.totalScore,
            msgs: dailyScores.messageCount,
            part: dailyScores.activeParticipants,
            joins: dailyScores.verifiedJoins,
            leaves: dailyScores.verifiedLeaves,
            spam: dailyScores.rejectedSpamCount,
          })
          .from(dailyScores)
          .innerJoin(groups, eq(groups.id, dailyScores.groupId))
          .where(eq(dailyScores.scoreDate, scoreDate))
          .orderBy(desc(dailyScores.totalScore))
          .limit(10);

        const sumMsgs = rows.reduce((s, r) => s + r.msgs, 0);
        const sumSpam = rows.reduce((s, r) => s + r.spam, 0);
        const sumJoins = rows.reduce((s, r) => s + r.joins, 0);

        const lines = [
          `<b>Verified Daily Report — ${scoreDate} (UTC)</b>`,
          `• Active Groups Today: <b>${rows.length}</b> · Messages: <b>${sumMsgs.toLocaleString()}</b> · Joins: <b>+${sumJoins}</b> · Spam Blocked: <b>${sumSpam}</b>`,
          '',
        ];
        if (rows.length === 0) {
          lines.push('<i>No daily activity recorded yet for today UTC.</i>');
        } else {
          rows.slice(0, 5).forEach((r, idx) => {
            lines.push(
              `${idx + 1}. <b>${escapeHtml(r.title)}</b> — <b>${Number(r.score).toFixed(1)} pts</b> (${r.msgs} msgs · ${r.part} active)`
            );
          });
        }
        replyText = lines.join('\n');
        break;
      }

      case 'weeklyreport': {
        const { scoreWeek } = getPeriodKeysUtc(new Date());
        const rows = await db
          .select({
            title: groups.title,
            score: weeklyScores.totalScore,
            msgs: weeklyScores.messageCount,
            part: weeklyScores.activeParticipants,
            joins: weeklyScores.verifiedJoins,
          })
          .from(weeklyScores)
          .innerJoin(groups, eq(groups.id, weeklyScores.groupId))
          .where(eq(weeklyScores.scoreWeek, scoreWeek))
          .orderBy(desc(weeklyScores.totalScore))
          .limit(10);

        const sumMsgs = rows.reduce((s, r) => s + r.msgs, 0);
        const sumJoins = rows.reduce((s, r) => s + r.joins, 0);

        const lines = [
          `<b>Verified Weekly Report — ${scoreWeek}</b>`,
          `• Active Groups: <b>${rows.length}</b> · Verified Messages: <b>${sumMsgs.toLocaleString()}</b> · Verified Joins: <b>+${sumJoins}</b>`,
          '',
        ];
        if (rows.length === 0) {
          lines.push('<i>No weekly scores recorded yet for this ISO week.</i>');
        } else {
          rows.slice(0, 5).forEach((r, idx) => {
            lines.push(
              `${idx + 1}. <b>${escapeHtml(r.title)}</b> — <b>${Number(r.score).toFixed(1)} pts</b> (${r.msgs} msgs · ${r.part} users)`
            );
          });
        }
        replyText = lines.join('\n');
        break;
      }

      case 'monthlyreport': {
        const { scoreMonth } = getPeriodKeysUtc(new Date());
        const rows = await db
          .select({
            title: groups.title,
            score: monthlyScores.totalScore,
            msgs: monthlyScores.messageCount,
            part: monthlyScores.activeParticipants,
            joins: monthlyScores.verifiedJoins,
          })
          .from(monthlyScores)
          .innerJoin(groups, eq(groups.id, monthlyScores.groupId))
          .where(eq(monthlyScores.scoreMonth, scoreMonth))
          .orderBy(desc(monthlyScores.totalScore))
          .limit(10);

        const sumMsgs = rows.reduce((s, r) => s + r.msgs, 0);
        const sumJoins = rows.reduce((s, r) => s + r.joins, 0);

        const lines = [
          `<b>Verified Monthly Report — ${scoreMonth}</b>`,
          `• Active Groups: <b>${rows.length}</b> · Verified Messages: <b>${sumMsgs.toLocaleString()}</b> · Verified Joins: <b>+${sumJoins}</b>`,
          '',
        ];
        if (rows.length === 0) {
          lines.push('<i>No monthly scores recorded yet for this month.</i>');
        } else {
          rows.slice(0, 5).forEach((r, idx) => {
            lines.push(
              `${idx + 1}. <b>${escapeHtml(r.title)}</b> — <b>${Number(r.score).toFixed(1)} pts</b> (${r.msgs} msgs · ${r.part} users)`
            );
          });
        }
        replyText = lines.join('\n');
        break;
      }

      case 'systemhealth': {
        const [integration, maintenance] = await Promise.all([
          getIntegrationStatus(false),
          getMaintenanceMode(false),
        ]);
        const poller = getTelegramPollerStatus();
        const mem = process.memoryUsage();
        const uptimeSec = Math.floor(process.uptime());
        const hrs = Math.floor(uptimeSec / 3600);
        const mins = Math.floor((uptimeSec % 3600) / 60);

        replyText = [
          '<b>System Health Diagnostics</b>',
          '',
          `• Platform: <b>v${PLATFORM_VERSION}</b> (${BOT_COMMAND_REGISTRY.length} commands)`,
          `• Node Runtime: <b>${escapeHtml(process.version)}</b> · Uptime: <b>${hrs}h ${mins}m</b>`,
          `• Memory: <b>${Math.round(mem.heapUsed / 1048576)} MB</b> heap / <b>${Math.round(mem.rss / 1048576)} MB</b> RSS`,
          `• Telegram Bot: <b>${integration.botConnected ? 'Healthy' : 'Disconnected'}</b> · Poller: <b>${poller.started ? (poller.pausedForWebhook ? 'Webhook Mode' : 'Active') : 'Stopped'}</b>`,
          `• Poller Dead-Lettered: <b>${poller.deadLetteredCount}</b> · Conflicts: <b>${poller.consecutiveConflictCount}</b>`,
          `• Maintenance Mode: <b>${maintenance.enabled ? 'ENABLED' : 'OFF'}</b>`,
        ].join('\n');
        break;
      }

      case 'databasehealth': {
        const start = Date.now();
        await db.execute(sql`SELECT 1`);
        const latencyMs = Date.now() - start;

        const [[pCnt], [gCnt], [cCnt], [evCnt], [bjCnt], [botCnt], [tuCnt], [frCnt], [relCnt], [alCnt]] =
          await Promise.all([
            db.select({ cnt: sql<number>`count(*)::int` }).from(profiles),
            db.select({ cnt: sql<number>`count(*)::int` }).from(groups),
            db.select({ cnt: sql<number>`count(*)::int` }).from(channels),
            db.select({ cnt: sql<number>`count(*)::int` }).from(activityEvents),
            db.select({ cnt: sql<number>`count(*)::int` }).from(broadcastJobs),
            db.select({ cnt: sql<number>`count(*)::int` }).from(connectedBots),
            db.select({ cnt: sql<number>`count(*)::int` }).from(telegramUsers),
            db.select({ cnt: sql<number>`count(*)::int` }).from(featureRequests),
            db.select({ cnt: sql<number>`count(*)::int` }).from(releases),
            db.select({ cnt: sql<number>`count(*)::int` }).from(auditLogs),
          ]);

        replyText = [
          '<b>Cloud SQL PostgreSQL Health</b>',
          '',
          `• Connection: <b>Connected</b> (${latencyMs} ms SELECT 1 ping)`,
          `• Schema Version: <code>${PLATFORM_SCHEMA_VERSION}</code>`,
          '',
          '<b>Verified Table Row Counts:</b>',
          `• Profiles: <b>${pCnt?.cnt ?? 0}</b> · Telegram Users: <b>${tuCnt?.cnt ?? 0}</b>`,
          `• Groups: <b>${gCnt?.cnt ?? 0}</b> · Channels: <b>${cCnt?.cnt ?? 0}</b> · Connected Bots: <b>${botCnt?.cnt ?? 0}</b>`,
          `• Activity Events: <b>${(evCnt?.cnt ?? 0).toLocaleString()}</b> · Broadcast Jobs: <b>${bjCnt?.cnt ?? 0}</b>`,
          `• Releases: <b>${relCnt?.cnt ?? 0}</b> · Feature Requests: <b>${frCnt?.cnt ?? 0}</b> · Audit Logs: <b>${alCnt?.cnt ?? 0}</b>`,
        ].join('\n');
        break;
      }

      // ============================================================
      // FUTURE UPDATES COMMANDS (2)
      // ============================================================
      case 'changelog': {
        const dbReleases = (await listPublishedReleases(false)).slice(0, 6);
        const lines = ['<b>KRISH GROUP RANKING PRO — Release Changelog</b>', ''];
        if (dbReleases.length > 0) {
          for (const rel of dbReleases) {
            lines.push(`<b>v${escapeHtml(rel.version)} — ${escapeHtml(rel.title)}</b>`);
            for (const item of rel.changelogItems.slice(0, 3)) {
              lines.push(`  • ${escapeHtml(item)}`);
            }
            lines.push('');
          }
        } else {
          for (const rel of PLATFORM_UPDATES.slice(0, 4)) {
            lines.push(`<b>v${rel.version} (${rel.date}) — ${escapeHtml(rel.title)}</b>`);
            for (const h of rel.highlights.slice(0, 3)) {
              lines.push(`  • ${escapeHtml(h)}`);
            }
            lines.push('');
          }
        }
        if (webUrl) {
          replyMarkup = {
            inline_keyboard: [[{ text: 'Open Full Release History', url: `${webUrl}/updates` }]],
          };
        }
        replyText = lines.join('\n').trim();
        break;
      }

      case 'suggest': {
        if (!rawArgsText || rawArgsText.length < 6) {
          replyText =
            '<b>Submit a Platform Suggestion (/suggest)</b>\nUsage: <code>/suggest &lt;describe your feature or improvement idea&gt;</code>';
          break;
        }
        const actor = await getTelegramActorContext(message.from?.id, message.from?.username);
        const created = await createFeatureRequest({
          requestType: 'feature',
          title: rawArgsText.slice(0, 120),
          description: rawArgsText,
          priority: 'normal',
          submitterUid: actor.profile?.uid ?? null,
          submitterEmail: actor.profile?.email ?? null,
          submitterTelegramId: message.from?.id ? String(message.from.id) : null,
          submitterTelegramUsername: message.from?.username ?? null,
        });
        replyText = [
          `<b>Suggestion Submitted (#${created.id})</b>`,
          '',
          `• Status: <b>Submitted</b>`,
          `• Idea: <i>${escapeHtml(created.title)}</i>`,
          '',
          'Track status updates (Submitted → Under Review → Planned → In Development → Testing → Released) using <code>/roadmap</code> or the web dashboard.',
        ].join('\n');
        break;
      }

      default:
        return { handled: false, reason: 'unknown_extended_command', command };
    }
  } catch (err) {
    console.error(`[Extended Command Error] /${command} update_id=${updateId}:`, err);
    return {
      handled: false,
      failed: true,
      reason: 'extended_command_exception',
      command,
    };
  }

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
      failed: !sent.chatInaccessible && sent.errorCode !== 403 && sent.errorCode !== 400,
      reason: sent.chatInaccessible ? 'chat_inaccessible' : `telegram_send_failed:${sent.error}`,
      command,
    };
  }

  await writeAuditLog({
    action: `telegram_command_${command}`,
    targetType: 'telegram_update',
    targetId: String(updateId),
    status: 'success',
    details: { command, chatId: String(chatId), replyMessageId: sent.messageId },
  });

  return {
    handled: true,
    reason: `extended_command_replied:${command}`,
    command,
    replyMessageId: sent.messageId,
  };
}
