import { and, desc, eq, inArray } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  broadcastJobs,
  broadcastLogs,
  broadcastRecipients,
  channels,
  groups,
  telegramUsers,
} from '../db/schema.ts';
import { writeAuditLog } from '../db/users.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import {
  confirmAndStartBroadcastJob,
  createBroadcastJob,
  getBroadcastJobDetail,
  getTelegramActorContext,
  isAuthorizedTelegramAdmin,
  type BroadcastMessageType,
} from './broadcast.ts';
import {
  parseBroadcastCommandPayload,
  type BroadcastCommandMessage,
} from './broadcast-commands.ts';
import { getOrCreateUserPermissions } from './platform.ts';
import {
  getPublicWebsiteUrl,
  isTelegramEntityParseError,
  sendTelegramMediaMessage,
  sendTelegramMessage,
} from './telegram.ts';

export const EXTENDED_BROADCAST_COMMAND_NAMES = new Set([
  'ucast',
  'acast',
  'broadcastlogs',
  'broadcastreport',
  'schedulebroadcast',
  'broadcastqueue',
]);

export function parseRelativeOrIsoSchedule(input: string): Date | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  const relMatch = trimmed.match(/^\+(\d{1,4})(m|h|d)$/i);
  if (relMatch) {
    const amount = parseInt(relMatch[1], 10);
    const unit = relMatch[2].toLowerCase();
    const mult = unit === 'm' ? 60_000 : unit === 'h' ? 3_600_000 : 86_400_000;
    const target = new Date(Date.now() + amount * mult);
    if (target.getTime() > Date.now() + 30_000) return target;
    return null;
  }

  const parsed = new Date(trimmed);
  if (!Number.isNaN(parsed.getTime()) && parsed.getTime() > Date.now() + 30_000) {
    return parsed;
  }
  return null;
}

function extractInlineMedia(message: BroadcastCommandMessage): {
  messageType: BroadcastMessageType;
  mediaSource: 'file_id' | null;
  mediaRef: string | null;
  mediaFilename: string | null;
  mediaMimeType: string | null;
  fallbackText: string;
} {
  const source = message.reply_to_message ?? message;
  if (Array.isArray(source.photo) && source.photo.length > 0) {
    const largest = source.photo[source.photo.length - 1];
    return {
      messageType: 'photo',
      mediaSource: 'file_id',
      mediaRef: largest.file_id,
      mediaFilename: null,
      mediaMimeType: 'image/jpeg',
      fallbackText: (source.caption || '').trim(),
    };
  }
  if (source.video?.file_id) {
    return {
      messageType: 'video',
      mediaSource: 'file_id',
      mediaRef: source.video.file_id,
      mediaFilename: source.video.file_name || null,
      mediaMimeType: source.video.mime_type || 'video/mp4',
      fallbackText: (source.caption || '').trim(),
    };
  }
  if (source.animation?.file_id) {
    return {
      messageType: 'animation',
      mediaSource: 'file_id',
      mediaRef: source.animation.file_id,
      mediaFilename: source.animation.file_name || null,
      mediaMimeType: source.animation.mime_type || 'video/mp4',
      fallbackText: (source.caption || '').trim(),
    };
  }
  if (source.audio?.file_id) {
    return {
      messageType: 'audio',
      mediaSource: 'file_id',
      mediaRef: source.audio.file_id,
      mediaFilename: source.audio.file_name || null,
      mediaMimeType: source.audio.mime_type || 'audio/mpeg',
      fallbackText: (source.caption || '').trim(),
    };
  }
  if (source.voice?.file_id) {
    return {
      messageType: 'voice',
      mediaSource: 'file_id',
      mediaRef: source.voice.file_id,
      mediaFilename: null,
      mediaMimeType: source.voice.mime_type || 'audio/ogg',
      fallbackText: (source.caption || '').trim(),
    };
  }
  if (source.document?.file_id) {
    return {
      messageType: 'document',
      mediaSource: 'file_id',
      mediaRef: source.document.file_id,
      mediaFilename: source.document.file_name || null,
      mediaMimeType: source.document.mime_type || null,
      fallbackText: (source.caption || '').trim(),
    };
  }
  return {
    messageType: 'text',
    mediaSource: null,
    mediaRef: null,
    mediaFilename: null,
    mediaMimeType: null,
    fallbackText: (message.reply_to_message?.text || '').trim(),
  };
}

export async function runDirectUsersBroadcast(params: {
  text: string;
  messageType?: BroadcastMessageType;
  mediaSource?: 'file_id' | 'url' | 'upload' | null;
  mediaRef?: string | null;
  mediaFilename?: string | null;
  mediaMimeType?: string | null;
  inlineButtons?: Array<Array<{ text: string; url: string }>>;
  dryRun: boolean;
  actorUid: string | null;
  actorTelegramId: string | null;
}): Promise<{
  totalOptedIn: number;
  sentCount: number;
  failedCount: number;
  blockedMarkedCount: number;
}> {
  const rawOptedInUsers = await db
    .select()
    .from(telegramUsers)
    .where(and(eq(telegramUsers.canReceiveDm, true), eq(telegramUsers.isBlocked, false)))
    .orderBy(desc(telegramUsers.lastInteractionAt))
    .limit(500);

  // Deduplicate by telegramUserId to prevent any duplicate deliveries
  const seenIds = new Set<string>();
  const optedInUsers = rawOptedInUsers.filter((u) => {
    const key = String(u.telegramUserId || '').trim();
    if (!key || seenIds.has(key)) return false;
    seenIds.add(key);
    return true;
  });

  if (params.dryRun || optedInUsers.length === 0) {
    return {
      totalOptedIn: optedInUsers.length,
      sentCount: 0,
      failedCount: 0,
      blockedMarkedCount: 0,
    };
  }

  let sentCount = 0;
  let failedCount = 0;
  let blockedMarkedCount = 0;
  const replyMarkup =
    params.inlineButtons && params.inlineButtons.length > 0
      ? { inline_keyboard: params.inlineButtons }
      : undefined;
  const effectiveMediaType = params.messageType ?? 'text';

  for (let idx = 0; idx < optedInUsers.length; idx += 1) {
    const recipient = optedInUsers[idx];
    let attempt = 0;
    let useHtml = true;
    let htmlFallbackUsed = false;
    let delivered = false;
    let lastErrorCode: number | undefined;
    let lastErrorText = '';

    while (attempt < 3) {
      attempt += 1;
      const res:
        | { ok: true; messageId: number }
        | { ok: false; error: string; errorCode?: number; retryAfter?: number } =
        effectiveMediaType === 'text' || !params.mediaRef
          ? await sendTelegramMessage({
              chatId: recipient.telegramUserId,
              text: params.text,
              parseMode: useHtml ? 'HTML' : undefined,
              replyMarkup,
            })
          : await sendTelegramMediaMessage({
              chatId: recipient.telegramUserId,
              mediaType: effectiveMediaType,
              caption: params.text || undefined,
              parseMode: useHtml ? 'HTML' : undefined,
              replyMarkup,
              mediaSource: params.mediaSource || 'file_id',
              mediaRef: params.mediaRef,
              filename: params.mediaFilename || undefined,
              mimeType: params.mediaMimeType || undefined,
            });

      if (res.ok) {
        delivered = true;
        break;
      }

      lastErrorCode = res.errorCode;
      lastErrorText = res.error;

      if (useHtml && !htmlFallbackUsed && isTelegramEntityParseError(res.errorCode, res.error)) {
        useHtml = false;
        htmlFallbackUsed = true;
        attempt -= 1;
        continue;
      }

      if (res.errorCode === 429 && res.retryAfter && attempt < 3) {
        const waitSec = Math.min(Math.max(res.retryAfter, 1), 60) + 1;
        await new Promise((r) => setTimeout(r, waitSec * 1000));
        continue;
      }

      break;
    }

    if (delivered) {
      sentCount += 1;
    } else {
      failedCount += 1;
      // Respect recipient privacy: if user blocked the bot (403) or deactivated, stop sending future DMs
      if (
        lastErrorCode === 403 ||
        lastErrorText.toLowerCase().includes('blocked by the user') ||
        lastErrorText.toLowerCase().includes('user is deactivated') ||
        lastErrorText.toLowerCase().includes('chat not found')
      ) {
        blockedMarkedCount += 1;
        await db
          .update(telegramUsers)
          .set({ canReceiveDm: false, updatedAt: new Date() })
          .where(eq(telegramUsers.id, recipient.id));
      }
    }

    // Batch cooldown every 20 deliveries + gentle per-message pacing
    if ((idx + 1) % 20 === 0) {
      await new Promise((r) => setTimeout(r, 1000));
    } else {
      await new Promise((r) => setTimeout(r, 80));
    }
  }

  await writeAuditLog({
    actorUid: params.actorUid,
    action: 'telegram_user_broadcast_completed',
    targetType: 'telegram_users',
    status: 'success',
    details: {
      actorTelegramId: params.actorTelegramId,
      messageType: effectiveMediaType,
      totalOptedIn: optedInUsers.length,
      sentCount,
      failedCount,
      blockedMarkedCount,
    },
  });

  return {
    totalOptedIn: optedInUsers.length,
    sentCount,
    failedCount,
    blockedMarkedCount,
  };
}

export async function handleOwnerBroadcastCommand(params: {
  rawArgsText: string;
  message: BroadcastCommandMessage;
  actorUid: string | null;
}): Promise<{
  replyText: string;
  replyMarkup?: Record<string, unknown>;
}> {
  const parsed = parseBroadcastCommandPayload(params.rawArgsText);
  if (parsed.parseError) {
    return {
      replyText: `<b>Invalid Owner Broadcast Syntax</b>\n${escapeHtml(parsed.parseError)}`,
    };
  }
  const media = extractInlineMedia(params.message);
  if (!parsed.text && media.messageType === 'text') {
    return {
      replyText: [
        '<b>Usage:</b> <code>/broadcastowner &lt;announcement text&gt; [--dry-run] [--pin] [| Button :: https://url]</code>',
        'Creates an official Owner Announcement broadcast to all active verified groups with interactive preview &amp; confirmation.',
      ].join('\n'),
    };
  }

  const formattedText = `<b>Official Platform Announcement</b>\n\n${escapeHtml(parsed.text)}`;
  const created = await createBroadcastJob({
    title: 'Owner Announcement',
    targetType: 'group',
    selectionMode: 'all',
    messageType: media.messageType,
    textContent: formattedText,
    mediaSource: media.mediaSource,
    mediaRef: media.mediaRef,
    mediaFilename: media.mediaFilename,
    mediaMimeType: media.mediaMimeType,
    inlineButtons: parsed.buttons.length > 0 ? parsed.buttons : undefined,
    pinMessage: parsed.pinMessage,
    dryRun: parsed.dryRun,
    scheduledFor: parsed.scheduledFor ?? null,
    createdByUid: params.actorUid,
    createdByTelegramId: params.message.from?.id ? String(params.message.from.id) : null,
    source: 'telegram',
  });

  if (!created.ok) {
    return {
      replyText: `<b>Owner Broadcast Rejected</b>\n${escapeHtml(created.error)}`,
    };
  }

  const started = await confirmAndStartBroadcastJob(created.job.id, {
    dryRunOverride: parsed.dryRun,
    actorUid: params.actorUid,
    actorTelegramId: params.message.from?.id ? String(params.message.from.id) : null,
    awaitCompletion: parsed.dryRun,
  });

  if (!started.ok) {
    return {
      replyText: `<b>Owner Broadcast Failed to Start</b>\n${escapeHtml(started.error)}`,
    };
  }

  const job = started.job;
  if (parsed.dryRun) {
    return {
      replyText: [
        `<b>Owner Broadcast Dry-Run Complete — Job #${job.id}</b>`,
        `• Validated Ready: <b>${job.sentCount}</b>`,
        `• Errors / Inaccessible: <b>${job.failedCount}</b>`,
        `• Total Targets: <b>${job.totalRecipients}</b>`,
      ].join('\n'),
    };
  }

  const isScheduled = job.status === 'scheduled';
  return {
    replyText: [
      isScheduled
        ? `⏰ <b>Owner Broadcast #${job.id} Scheduled</b>`
        : `🚀 <b>Owner Broadcast #${job.id} Started Directly</b>`,
      `• Target: <b>${job.totalRecipients}</b> verified group(s)${parsed.pinMessage ? ' · Pin Enabled' : ''}`,
      isScheduled && job.scheduledFor
        ? `• Scheduled For: <code>${job.scheduledFor.toISOString().replace('T', ' ').slice(0, 19)} UTC</code>`
        : '• Delivery: <b>Running now</b>',
      '',
      '<b>Preview:</b>',
      formattedText.slice(0, 800),
    ].join('\n'),
    replyMarkup: {
      inline_keyboard: [
        [{ text: '❌ Cancel Broadcast', callback_data: `bc:cancel:${job.id}` }],
      ],
    },
  };
}

export async function handleExtendedBroadcastCommand(params: {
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
  const replyToId = isGroupChat ? message.message_id : undefined;

  const [adminCheck, actorCtx] = await Promise.all([
    isAuthorizedTelegramAdmin(message.from?.id, message.from?.username),
    getTelegramActorContext(message.from?.id, message.from?.username),
  ]);

  const userPerms = actorCtx.profile
    ? await getOrCreateUserPermissions(actorCtx.profile.uid)
    : null;
  const canBroadcast =
    adminCheck.authorized ||
    Boolean(userPerms && (userPerms.canBroadcastGroups || userPerms.canBroadcastChannels));

  // /ucast and /acast require platform admin privileges to prevent spam
  const requiresStrictAdmin = command === 'ucast' || command === 'acast';
  if ((requiresStrictAdmin && !adminCheck.authorized) || (!requiresStrictAdmin && !canBroadcast)) {
    const denied = await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      replyToMessageId: replyToId,
      text: requiresStrictAdmin
        ? '<b>Administrator Privileges Required</b>\nDirect-user (/ucast) and all-destination (/acast) broadcasts are restricted to platform administrators.'
        : '<b>Broadcast Authorization Required</b>\nLink your account on KRISH GROUP RANKING PRO or contact an administrator to enable broadcast permissions.',
    });
    return {
      handled: denied.ok,
      failed: !denied.ok,
      reason: 'unauthorized_extended_broadcast',
      command,
      replyMessageId: denied.ok ? denied.messageId : undefined,
    };
  }

  let replyText = '';
  let replyMarkup: Record<string, unknown> | undefined;
  const webUrl = getPublicWebsiteUrl();

  try {
    switch (command) {
      case 'ucast': {
        const parsed = parseBroadcastCommandPayload(rawArgsText);
        if (parsed.parseError) {
          replyText = `<b>Invalid /ucast Syntax</b>\n${escapeHtml(parsed.parseError)}`;
          break;
        }
        const media = extractInlineMedia(message);
        const finalText = parsed.text || media.fallbackText;
        if (!finalText && media.messageType === 'text') {
          const optedIn = await db
            .select({ id: telegramUsers.id })
            .from(telegramUsers)
            .where(and(eq(telegramUsers.canReceiveDm, true), eq(telegramUsers.isBlocked, false)));
          replyText = [
            '<b>Direct User Broadcast (/ucast)</b>',
            '',
            `• Verified Opted-In DM Users: <b>${optedIn.length}</b>`,
            '• Privacy Policy: Only sends to users who started a private chat with this bot and have not blocked it.',
            '',
            '<b>Usage:</b>',
            '<code>/ucast Your message [--dry-run] [| Button :: https://url]</code>',
            '<i>Tip: Reply to a photo, video, audio, or document with <code>/ucast</code> to broadcast media.</i>',
          ].join('\n');
          break;
        }

        const result = await runDirectUsersBroadcast({
          text: finalText,
          messageType: media.messageType,
          mediaSource: media.mediaSource,
          mediaRef: media.mediaRef,
          mediaFilename: media.mediaFilename,
          mediaMimeType: media.mediaMimeType,
          inlineButtons: parsed.buttons,
          dryRun: parsed.dryRun,
          actorUid: adminCheck.profileUid,
          actorTelegramId: message.from?.id ? String(message.from.id) : null,
        });

        replyText = parsed.dryRun
          ? [
              '<b>/ucast Dry-Run Preview</b>',
              `• Eligible Opted-In DM Recipients: <b>${result.totalOptedIn}</b>`,
              `• Media Type: <b>${media.messageType.toUpperCase()}</b>`,
              `• Inline Buttons: <b>${parsed.buttons.flat().length}</b>`,
              '',
              '<b>Message Preview:</b>',
              finalText ? escapeHtml(finalText).slice(0, 700) : '<i>(media with no caption)</i>',
              '',
              '<i>Remove --dry-run to deliver live messages.</i>',
            ].join('\n')
          : [
              '<b>/ucast Direct User Broadcast Complete</b>',
              `• Total Opted-In Users: <b>${result.totalOptedIn}</b>`,
              `• Delivered: <b>${result.sentCount}</b> · Failed: <b>${result.failedCount}</b>`,
              result.blockedMarkedCount > 0
                ? `• Auto-Opted-Out (blocked bot): <b>${result.blockedMarkedCount}</b>`
                : '',
            ]
              .filter(Boolean)
              .join('\n');
        break;
      }

      case 'acast': {
        const parsed = parseBroadcastCommandPayload(rawArgsText);
        if (parsed.parseError) {
          replyText = `<b>Invalid /acast Syntax</b>\n${escapeHtml(parsed.parseError)}`;
          break;
        }
        const media = extractInlineMedia(message);
        if (!parsed.text && media.messageType === 'text') {
          const [activeGroups, activeChannels, dmUsers] = await Promise.all([
            db.select({ id: groups.id }).from(groups).where(eq(groups.isActive, true)),
            db
              .select({ id: channels.id })
              .from(channels)
              .where(and(eq(channels.isActive, true), eq(channels.isAuthorized, true))),
            db
              .select({ id: telegramUsers.id })
              .from(telegramUsers)
              .where(and(eq(telegramUsers.canReceiveDm, true), eq(telegramUsers.isBlocked, false))),
          ]);
          replyText = [
            '<b>All-Destinations Broadcast (/acast)</b>',
            '',
            `• Verified Groups: <b>${activeGroups.length}</b>`,
            `• Verified Channels: <b>${activeChannels.length}</b>`,
            `• Opted-In DM Users: <b>${dmUsers.length}</b>`,
            '',
            '<b>Usage:</b>',
            '<code>/acast Announcement text [--dry-run] [--pin] [| Open :: https://url]</code>',
            '<i>Starts Group &amp; Channel broadcast jobs directly (with cancel button) and previews DM count.</i>',
          ].join('\n');
          break;
        }

        const actorTelegramId = message.from?.id ? String(message.from.id) : null;
        const [groupJob, channelJob, dmResult] = await Promise.all([
          createBroadcastJob({
            title: 'All-Cast (Groups)',
            targetType: 'group',
            selectionMode: 'all',
            messageType: media.messageType,
            textContent: parsed.text,
            mediaSource: media.mediaSource,
            mediaRef: media.mediaRef,
            mediaFilename: media.mediaFilename,
            mediaMimeType: media.mediaMimeType,
            inlineButtons: parsed.buttons.length > 0 ? parsed.buttons : undefined,
            pinMessage: parsed.pinMessage,
            dryRun: parsed.dryRun,
            scheduledFor: parsed.scheduledFor ?? null,
            createdByUid: adminCheck.profileUid,
            createdByTelegramId: actorTelegramId,
            source: 'telegram',
          }),
          createBroadcastJob({
            title: 'All-Cast (Channels)',
            targetType: 'channel',
            selectionMode: 'all',
            messageType: media.messageType,
            textContent: parsed.text,
            mediaSource: media.mediaSource,
            mediaRef: media.mediaRef,
            mediaFilename: media.mediaFilename,
            mediaMimeType: media.mediaMimeType,
            inlineButtons: parsed.buttons.length > 0 ? parsed.buttons : undefined,
            pinMessage: parsed.pinMessage,
            dryRun: parsed.dryRun,
            scheduledFor: parsed.scheduledFor ?? null,
            createdByUid: adminCheck.profileUid,
            createdByTelegramId: actorTelegramId,
            source: 'telegram',
          }),
          runDirectUsersBroadcast({
            text: escapeHtml(parsed.text || '(Media announcement)'),
            inlineButtons: parsed.buttons,
            dryRun: true, // Always preview DM count safely before sending
            actorUid: adminCheck.profileUid,
            actorTelegramId,
          }),
        ]);

        const [startedGroups, startedChannels] = await Promise.all([
          groupJob.ok
            ? confirmAndStartBroadcastJob(groupJob.job.id, {
                dryRunOverride: parsed.dryRun,
                actorUid: adminCheck.profileUid,
                actorTelegramId,
                awaitCompletion: parsed.dryRun,
              })
            : Promise.resolve(null),
          channelJob.ok
            ? confirmAndStartBroadcastJob(channelJob.job.id, {
                dryRunOverride: parsed.dryRun,
                actorUid: adminCheck.profileUid,
                actorTelegramId,
                awaitCompletion: parsed.dryRun,
              })
            : Promise.resolve(null),
        ]);

        const keyboard: Array<Array<Record<string, string>>> = [];
        const lines = [
          parsed.dryRun
            ? '<b>All-Destinations Broadcast Dry-Run Complete</b>'
            : '🚀 <b>All-Destinations Broadcast Started Directly</b>',
          '',
        ];

        if (groupJob.ok && startedGroups?.ok) {
          const gj = startedGroups.job;
          lines.push(
            parsed.dryRun
              ? `• Groups Job <b>#${gj.id}</b>: <b>${gj.sentCount}/${gj.totalRecipients}</b> ready (${gj.failedCount} failed)`
              : `• Groups Job <b>#${gj.id}</b>: <b>${gj.status === 'scheduled' ? 'scheduled' : 'running'}</b> across <b>${gj.totalRecipients}</b> group(s)`
          );
          if (!parsed.dryRun) {
            keyboard.push([
              { text: `❌ Cancel Groups (#${gj.id})`, callback_data: `bc:cancel:${gj.id}` },
            ]);
          }
        } else {
          const err = !groupJob.ok ? groupJob.error : startedGroups?.ok === false ? startedGroups.error : 'Failed to start.';
          lines.push(`• Groups: <i>${escapeHtml(err)}</i>`);
        }

        if (channelJob.ok && startedChannels?.ok) {
          const cj = startedChannels.job;
          lines.push(
            parsed.dryRun
              ? `• Channels Job <b>#${cj.id}</b>: <b>${cj.sentCount}/${cj.totalRecipients}</b> ready (${cj.failedCount} failed)`
              : `• Channels Job <b>#${cj.id}</b>: <b>${cj.status === 'scheduled' ? 'scheduled' : 'running'}</b> across <b>${cj.totalRecipients}</b> channel(s)`
          );
          if (!parsed.dryRun) {
            keyboard.push([
              { text: `❌ Cancel Channels (#${cj.id})`, callback_data: `bc:cancel:${cj.id}` },
            ]);
          }
        } else {
          const err = !channelJob.ok ? channelJob.error : startedChannels?.ok === false ? startedChannels.error : 'Failed to start.';
          lines.push(`• Channels: <i>${escapeHtml(err)}</i>`);
        }

        lines.push(
          `• Opted-In DM Users Available: <b>${dmResult.totalOptedIn}</b> (use <code>/ucast</code> for DM-only delivery)`
        );

        replyText = lines.join('\n');
        if (keyboard.length > 0) {
          replyMarkup = { inline_keyboard: keyboard };
        }
        break;
      }

      case 'broadcastlogs': {
        let jobId = args[0] ? parseInt(args[0], 10) : NaN;
        if (!Number.isInteger(jobId) || jobId <= 0) {
          const latest = await db
            .select({ id: broadcastJobs.id })
            .from(broadcastJobs)
            .where(
              adminCheck.authorized
                ? undefined
                : actorCtx.profile
                  ? eq(broadcastJobs.createdByUid, actorCtx.profile.uid)
                  : undefined
            )
            .orderBy(desc(broadcastJobs.createdAt))
            .limit(1);
          if (latest.length === 0) {
            replyText = '<b>Broadcast Logs</b>\nNo broadcast jobs have been recorded yet.';
            break;
          }
          jobId = latest[0].id;
        }

        const logs = await db
          .select()
          .from(broadcastLogs)
          .where(eq(broadcastLogs.jobId, jobId))
          .orderBy(desc(broadcastLogs.createdAt))
          .limit(15);

        if (logs.length === 0) {
          replyText = `<b>Broadcast Logs — Job #${jobId}</b>\nNo log entries found for this job.`;
          break;
        }

        const lines = [`<b>Broadcast Logs — Job #${jobId} (Latest ${logs.length})</b>`, ''];
        for (const l of logs) {
          const ts = new Date(l.createdAt).toISOString().slice(11, 19);
          lines.push(
            `• <code>${ts}</code> [<b>${escapeHtml(l.level.toUpperCase())}</b>] <code>${escapeHtml(l.event)}</code> — ${escapeHtml(l.message.slice(0, 120))}`
          );
        }
        replyText = lines.join('\n');
        break;
      }

      case 'broadcastreport': {
        let jobId = args[0] ? parseInt(args[0], 10) : NaN;
        if (!Number.isInteger(jobId) || jobId <= 0) {
          const latest = await db
            .select({ id: broadcastJobs.id })
            .from(broadcastJobs)
            .where(
              adminCheck.authorized
                ? undefined
                : actorCtx.profile
                  ? eq(broadcastJobs.createdByUid, actorCtx.profile.uid)
                  : undefined
            )
            .orderBy(desc(broadcastJobs.createdAt))
            .limit(1);
          if (latest.length === 0) {
            replyText = '<b>Broadcast Report</b>\nNo broadcast jobs exist yet.';
            break;
          }
          jobId = latest[0].id;
        }

        const detail = await getBroadcastJobDetail(jobId);
        if (!detail) {
          replyText = `<b>Broadcast Job #${jobId} Not Found</b>`;
          break;
        }
        if (
          !adminCheck.authorized &&
          actorCtx.profile &&
          detail.job.createdByUid !== actorCtx.profile.uid
        ) {
          replyText = '<b>Access Denied</b>\nYou can only view delivery reports for your own broadcast jobs.';
          break;
        }

        const pinnedCount = detail.recipients.filter((r) => r.pinned).length;
        const failedRecipients = detail.recipients.filter((r) => r.status === 'failed').slice(0, 5);
        const successRate =
          detail.job.totalRecipients > 0
            ? Math.round((detail.job.sentCount / detail.job.totalRecipients) * 100)
            : 0;

        const lines = [
          `<b>Broadcast Delivery Report — Job #${detail.job.id}</b>`,
          '',
          `• Title: <b>${escapeHtml(detail.job.title || `${detail.job.targetType} broadcast`)}</b>`,
          `• Target: <b>${escapeHtml(detail.job.targetType.toUpperCase())}</b> · Type: <b>${escapeHtml(detail.job.messageType)}</b>`,
          `• Status: <b>${escapeHtml(detail.job.status.toUpperCase())}</b>${detail.job.dryRun ? ' (DRY-RUN)' : ''}`,
          `• Recipients: <b>${detail.job.totalRecipients}</b> · Sent: <b>${detail.job.sentCount}</b> (${successRate}%) · Failed: <b>${detail.job.failedCount}</b> · Skipped: <b>${detail.job.skippedCount}</b>`,
          `• Pinned Deliveries: <b>${pinnedCount}</b>`,
          `• Created: <code>${new Date(detail.job.createdAt).toISOString().replace('T', ' ').slice(0, 19)} UTC</code>`,
        ];

        if (failedRecipients.length > 0) {
          lines.push('', '<b>Failed Delivery Diagnostics:</b>');
          for (const fr of failedRecipients) {
            lines.push(
              `• ${escapeHtml(fr.destinationTitle)}: <code>${escapeHtml(fr.errorMessage || 'Unknown error')}</code>`
            );
          }
        }

        if (webUrl) {
          replyMarkup = {
            inline_keyboard: [[{ text: 'Open Broadcast Center', url: `${webUrl}/broadcast` }]],
          };
        }
        replyText = lines.join('\n');
        break;
      }

      case 'schedulebroadcast': {
        const targetRaw = (args[0] || '').toLowerCase();
        const timeRaw = args[1] || '';
        const bodyText = rawArgsText.split(/\s+/).slice(2).join(' ').trim();

        if (!['group', 'groups', 'channel', 'channels'].includes(targetRaw) || !timeRaw) {
          replyText = [
            '<b>Schedule a Broadcast (/schedulebroadcast)</b>',
            '',
            '<b>Usage:</b>',
            '<code>/schedulebroadcast &lt;group|channel&gt; &lt;+30m|+2h|+1d|2026-12-01T15:00Z&gt; &lt;message&gt; [| Btn :: https://url]</code>',
            '',
            '<i>Example:</i> <code>/schedulebroadcast group +30m Weekly leaderboard resets in 30 minutes!</code>',
          ].join('\n');
          break;
        }

        const scheduledFor = parseRelativeOrIsoSchedule(timeRaw);
        if (!scheduledFor) {
          replyText =
            '<b>Invalid Schedule Time</b>\nProvide a future relative offset like <code>+15m</code>, <code>+2h</code>, <code>+1d</code> or an ISO UTC timestamp (e.g. <code>2026-12-01T18:00:00Z</code>).';
          break;
        }

        const parsed = parseBroadcastCommandPayload(bodyText);
        if (parsed.parseError) {
          replyText = `<b>Invalid Broadcast Payload</b>\n${escapeHtml(parsed.parseError)}`;
          break;
        }
        const media = extractInlineMedia(message);
        if (!parsed.text && media.messageType === 'text') {
          replyText = '<b>Missing Message</b>\nInclude broadcast text or reply to a photo/video/document.';
          break;
        }

        const targetType = targetRaw.startsWith('channel') ? 'channel' : 'group';
        const created = await createBroadcastJob({
          title: `Scheduled ${targetType} broadcast`,
          targetType,
          selectionMode: 'all',
          messageType: media.messageType,
          textContent: parsed.text,
          mediaSource: media.mediaSource,
          mediaRef: media.mediaRef,
          mediaFilename: media.mediaFilename,
          mediaMimeType: media.mediaMimeType,
          inlineButtons: parsed.buttons.length > 0 ? parsed.buttons : undefined,
          pinMessage: parsed.pinMessage,
          dryRun: parsed.dryRun,
          scheduledFor,
          createdByUid: actorCtx.profile?.uid ?? adminCheck.profileUid,
          createdByTelegramId: message.from?.id ? String(message.from.id) : null,
          enforceOwnerScopeUid: adminCheck.authorized ? undefined : actorCtx.profile?.uid,
          source: 'telegram',
        });

        if (!created.ok) {
          replyText = `<b>Unable to Schedule Broadcast</b>\n${escapeHtml(created.error)}`;
          break;
        }

        const armed = await confirmAndStartBroadcastJob(created.job.id, {
          dryRunOverride: parsed.dryRun,
          actorUid: actorCtx.profile?.uid ?? adminCheck.profileUid,
          actorTelegramId: message.from?.id ? String(message.from.id) : null,
          awaitCompletion: parsed.dryRun,
        });

        if (!armed.ok) {
          replyText = `<b>Unable to Arm Scheduled Broadcast</b>\n${escapeHtml(armed.error)}`;
          break;
        }

        replyText = [
          `⏰ <b>Broadcast #${armed.job.id} Scheduled Directly</b>`,
          `• Target: <b>${targetType.toUpperCase()}</b> (${armed.job.totalRecipients} destination(s))`,
          `• Scheduled For: <code>${scheduledFor.toISOString().replace('T', ' ').slice(0, 19)} UTC</code>`,
        ].join('\n');
        replyMarkup = {
          inline_keyboard: [
            [{ text: '❌ Cancel Broadcast', callback_data: `bc:cancel:${armed.job.id}` }],
          ],
        };
        break;
      }

      case 'broadcastqueue': {
        const queued = await db
          .select()
          .from(broadcastJobs)
          .where(
            and(
              inArray(broadcastJobs.status, [
                'running',
                'paused',
                'scheduled',
                'awaiting_confirmation',
              ]),
              adminCheck.authorized
                ? undefined
                : actorCtx.profile
                  ? eq(broadcastJobs.createdByUid, actorCtx.profile.uid)
                  : undefined
            )
          )
          .orderBy(desc(broadcastJobs.createdAt))
          .limit(15);

        if (queued.length === 0) {
          replyText = [
            '<b>Broadcast Queue (Empty)</b>',
            'There are no running, paused, pending, or scheduled broadcast jobs right now.',
            'Use <code>/gbroadcast</code>, <code>/cbroadcast</code>, or <code>/schedulebroadcast</code> to create one.',
          ].join('\n');
          break;
        }

        const lines = [`<b>Active &amp; Scheduled Broadcast Queue (${queued.length})</b>`, ''];
        for (const j of queued) {
          const sched = j.scheduledFor
            ? ` · Due: <code>${new Date(j.scheduledFor).toISOString().slice(0, 16).replace('T', ' ')}Z</code>`
            : '';
          lines.push(
            `• <b>#${j.id}</b> [<b>${escapeHtml(j.status.toUpperCase())}</b>] ${escapeHtml(j.targetType.toUpperCase())} · ${j.sentCount}/${j.totalRecipients} sent${sched}`
          );
        }
        lines.push(
          '',
          '<i>Controls:</i> <code>/broadcastpause [id]</code> · <code>/broadcastresume [id]</code> · <code>/broadcaststop [id]</code> · <code>/broadcastcancel [id]</code>'
        );
        replyText = lines.join('\n');
        break;
      }

      default:
        return { handled: false, reason: 'unknown_extended_broadcast_command', command };
    }
  } catch (err) {
    console.error(`[Extended Broadcast Error] /${command} update_id=${updateId}:`, err);
    return {
      handled: false,
      failed: true,
      reason: 'extended_broadcast_exception',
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
      failed: sent.errorCode !== 403 && sent.errorCode !== 400,
      reason: `telegram_send_failed:${sent.error}`,
      command,
    };
  }

  await writeAuditLog({
    actorUid: actorCtx.profile?.uid ?? adminCheck.profileUid,
    action: `telegram_command_${command}`,
    targetType: 'telegram_update',
    targetId: String(updateId),
    status: 'success',
    details: { command, chatId: String(chatId), replyMessageId: sent.messageId },
  });

  return {
    handled: true,
    reason: `extended_broadcast_replied:${command}`,
    command,
    replyMessageId: sent.messageId,
  };
}
