import { writeAuditLog } from '../db/users.ts';
import {
  cancelBroadcastJob,
  confirmAndStartBroadcastJob,
  createBroadcastJob,
  emergencyStopAllBroadcasts,
  getBroadcastJobDetail,
  getBroadcastStats,
  getTelegramActorContext,
  isAuthorizedTelegramAdmin,
  listBroadcastJobs,
  listRegisteredDestinations,
  pauseBroadcastJob,
  pinBroadcastJobMessages,
  registerAuthorizedChannel,
  registerAuthorizedGroupViaCommand,
  resumeBroadcastJob,
  retryFailedBroadcastRecipients,
  stopBroadcastJob,
  validateInlineButtons,
  type BroadcastMessageType,
  type BroadcastTargetType,
  type InlineUrlButton,
} from './broadcast.ts';
import { escapeHtml as escapeTelegramHtml } from './bot-leaderboard.ts';
import {
  answerTelegramCallbackQuery,
  editTelegramMessageText,
  getPublicWebsiteUrl,
  sendTelegramMessage,
} from './telegram.ts';
import { OFFICIAL_BOT_USERNAME, OFFICIAL_INVITE_URL } from './growth-module.ts';

export const BROADCAST_COMMAND_NAMES = new Set([
  'broadcast',
  'broadcaststats',
  'broadcastpause',
  'broadcastresume',
  'broadcaststop',
  'stopcast',
  'broadcastcancel',
  'broadcastpin',
  'gbroadcast',
  'gcast',
  'gstats',
  'cbroadcast',
  'channelbroadcast',
  'ccast',
  'cstats',
  'groups',
  'channels',
  'addgroup',
  'addchannel',
]);

export interface TelegramMediaPayload {
  message_id?: number;
  photo?: Array<{ file_id: string; width?: number; height?: number }>;
  video?: { file_id: string; file_name?: string; mime_type?: string };
  document?: { file_id: string; file_name?: string; mime_type?: string };
  audio?: { file_id: string; file_name?: string; mime_type?: string };
  voice?: { file_id: string; mime_type?: string };
  animation?: { file_id: string; file_name?: string; mime_type?: string };
  sticker?: {
    file_id: string;
    file_unique_id?: string;
    emoji?: string;
    set_name?: string;
    is_animated?: boolean;
    is_video?: boolean;
  };
  text?: string;
  caption?: string;
  entities?: Array<{
    type: string;
    offset: number;
    length: number;
    url?: string;
    language?: string;
    custom_emoji_id?: string;
    user?: {
      id: number;
      is_bot?: boolean;
      first_name?: string;
      last_name?: string;
      username?: string;
    };
  }>;
  caption_entities?: Array<{
    type: string;
    offset: number;
    length: number;
    url?: string;
    language?: string;
    custom_emoji_id?: string;
    user?: {
      id: number;
      is_bot?: boolean;
      first_name?: string;
      last_name?: string;
      username?: string;
    };
  }>;
  from?: {
    id: number;
    is_bot?: boolean;
    first_name?: string;
    last_name?: string;
    username?: string;
  };
}

export interface BroadcastCommandMessage extends TelegramMediaPayload {
  message_id: number;
  date: number;
  from?: {
    id: number;
    is_bot?: boolean;
    first_name?: string;
    last_name?: string;
    username?: string;
  };
  sender_chat?: {
    id: number;
    type?: string;
    title?: string;
    username?: string;
  };
  chat: { id: number; type: string; title?: string; username?: string };
  reply_to_message?: TelegramMediaPayload;
}

export interface TelegramCallbackQuery {
  id: string;
  from: { id: number; is_bot?: boolean; first_name?: string; last_name?: string; username?: string };
  message?: {
    message_id: number;
    chat: { id: number; type: string; title?: string };
  };
  inline_message_id?: string;
  data?: string;
}

export interface ParsedBroadcastDraftInput {
  text: string;
  buttons: InlineUrlButton[][];
  pinMessage: boolean;
  dryRun: boolean;
  selectedChatIds: string[];
  scheduledFor: Date | null;
  parseError?: string;
}

/**
 * Parse inline broadcast arguments from Telegram commands:
 * Supports flags: --pin, --dry-run, --select=-1001,-1002, --schedule=2026-11-26T20:00Z
 * Supports inline URL buttons separated by `|`:
 *   /gbroadcast Hello groups! --pin | Open Site :: https://example.com
 */
export function parseBroadcastCommandPayload(rawBody: string): ParsedBroadcastDraftInput {
  // Split only trailing `| Label :: URL` button definitions while preserving normal pipes in text (e.g. `on|off`)
  const rawSegments = rawBody.split('|');
  const textParts: string[] = [];
  const rawButtons: InlineUrlButton[][] = [];
  let inButtonSection = false;

  for (let i = 0; i < rawSegments.length; i += 1) {
    const rawSeg = rawSegments[i];
    const trimmed = rawSeg.trim();
    if (i === 0) {
      textParts.push(rawSeg);
      continue;
    }

    if (trimmed.includes('::')) {
      inButtonSection = true;
      const sepIdx = trimmed.indexOf('::');
      const label = trimmed.slice(0, sepIdx).trim();
      const url = trimmed.slice(sepIdx + 2).trim();
      if (!label || !url) {
        return {
          text: '',
          buttons: [],
          pinMessage: false,
          dryRun: false,
          selectedChatIds: [],
          scheduledFor: null,
          parseError: `Invalid button format "${trimmed}". Use: | Button Label :: https://example.com`,
        };
      }
      rawButtons.push([{ text: label, url }]);
    } else if (inButtonSection && trimmed) {
      return {
        text: '',
        buttons: [],
        pinMessage: false,
        dryRun: false,
        selectedChatIds: [],
        scheduledFor: null,
        parseError: `Invalid button format "${trimmed}". Use: | Button Label :: https://example.com`,
      };
    } else {
      // Preserve literal pipe character inside message text (e.g. `/aichat on|off` or `A | B`)
      textParts.push(rawSeg);
    }
  }

  let textPart = textParts.join('|').trim();

  let pinMessage = false;
  let dryRun = false;
  let selectedChatIds: string[] = [];
  let scheduledFor: Date | null = null;

  textPart = textPart.replace(/(?:^|\s)--pin(?=\s|$)/gi, () => {
    pinMessage = true;
    return ' ';
  });
  textPart = textPart.replace(/(?:^|\s)--dry-run(?=\s|$)/gi, () => {
    dryRun = true;
    return ' ';
  });
  textPart = textPart.replace(/(?:^|\s)--select=([^\s]+)/gi, (_m, list: string) => {
    selectedChatIds = list
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    return ' ';
  });

  let scheduleError: string | undefined;
  textPart = textPart.replace(/(?:^|\s)--schedule=([^\s]+)/gi, (_m, iso: string) => {
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) {
      scheduleError = `Invalid --schedule timestamp "${iso}". Use ISO-8601 format like 2026-11-26T20:00:00Z.`;
    } else {
      scheduledFor = dt;
    }
    return ' ';
  });

  if (scheduleError) {
    return {
      text: '',
      buttons: [],
      pinMessage,
      dryRun,
      selectedChatIds,
      scheduledFor: null,
      parseError: scheduleError,
    };
  }

  const btnValidation = validateInlineButtons(rawButtons);
  if (!btnValidation.ok) {
    return {
      text: '',
      buttons: [],
      pinMessage,
      dryRun,
      selectedChatIds,
      scheduledFor,
      parseError: btnValidation.error,
    };
  }

  return {
    text: textPart.trim(),
    buttons: btnValidation.buttons,
    pinMessage,
    dryRun,
    selectedChatIds,
    scheduledFor,
  };
}

function extractTelegramMediaFromMessage(msg: BroadcastCommandMessage): {
  messageType: BroadcastMessageType;
  fileId: string | null;
  filename: string | null;
  mimeType: string | null;
  fallbackText: string;
} {
  const sources: TelegramMediaPayload[] = [msg];
  if (msg.reply_to_message) {
    sources.push(msg.reply_to_message);
  }

  for (const src of sources) {
    if (Array.isArray(src.photo) && src.photo.length > 0) {
      const largest = src.photo[src.photo.length - 1];
      return {
        messageType: 'photo',
        fileId: largest.file_id,
        filename: null,
        mimeType: 'image/jpeg',
        fallbackText: (src.caption || '').trim(),
      };
    }
    if (src.video?.file_id) {
      return {
        messageType: 'video',
        fileId: src.video.file_id,
        filename: src.video.file_name || null,
        mimeType: src.video.mime_type || 'video/mp4',
        fallbackText: (src.caption || '').trim(),
      };
    }
    if (src.animation?.file_id) {
      return {
        messageType: 'animation',
        fileId: src.animation.file_id,
        filename: src.animation.file_name || null,
        mimeType: src.animation.mime_type || 'video/mp4',
        fallbackText: (src.caption || '').trim(),
      };
    }
    if (src.audio?.file_id) {
      return {
        messageType: 'audio',
        fileId: src.audio.file_id,
        filename: src.audio.file_name || null,
        mimeType: src.audio.mime_type || 'audio/mpeg',
        fallbackText: (src.caption || '').trim(),
      };
    }
    if (src.voice?.file_id) {
      return {
        messageType: 'voice',
        fileId: src.voice.file_id,
        filename: null,
        mimeType: src.voice.mime_type || 'audio/ogg',
        fallbackText: (src.caption || '').trim(),
      };
    }
    if (src.document?.file_id) {
      return {
        messageType: 'document',
        fileId: src.document.file_id,
        filename: src.document.file_name || null,
        mimeType: src.document.mime_type || 'application/octet-stream',
        fallbackText: (src.caption || '').trim(),
      };
    }
  }

  return {
    messageType: 'text',
    fileId: null,
    filename: null,
    mimeType: null,
    fallbackText: (msg.reply_to_message?.text || '').trim(),
  };
}

function buildBroadcastDashboardButton() {
  const webUrl = getPublicWebsiteUrl();
  if (!webUrl) return null;
  return { text: 'Open Broadcast Dashboard', url: `${webUrl}/broadcast` };
}

export async function handleAdminBroadcastCommand(params: {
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
  const replyToId =
    message.chat.type === 'group' || message.chat.type === 'supergroup'
      ? message.message_id
      : undefined;

  const actor = await getTelegramActorContext(
    message.from?.id,
    message.from?.username
  );
  const isPublicDirectoryCmd = command === 'groups' || command === 'channels';
  const isEligibleBroadcastUser = actor.isAdmin || Boolean(actor.profile);

  if (!isPublicDirectoryCmd && !isEligibleBroadcastUser) {
    await writeAuditLog({
      action: `telegram_broadcast_denied_${command}`,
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
      text:
        '<b>Authorization Required</b>\nOnly verified KRISH GROUP RANKING PRO administrators or linked account owners (for their own connected groups &amp; channels) may use this command.\n\n<i>Link your Telegram User ID (<code>' +
        String(message.from?.id ?? '') +
        '</code>) in your Profile on the web dashboard to manage your own connected destinations.</i>',
    });

    return {
      handled: denied.ok,
      failed: !denied.ok,
      reason: 'unauthorized_broadcast_command',
      command,
      replyMessageId: denied.ok ? denied.messageId : undefined,
    };
  }

  const ownerScopeUid = actor.isAdmin ? undefined : actor.profileUid || undefined;
  const authCheck = {
    authorized: isEligibleBroadcastUser,
    profileUid: actor.profileUid,
    profileEmail: actor.profileEmail,
  };

  let responseText = '';
  let replyMarkup: Record<string, unknown> | undefined;

  try {
    switch (command) {
      case 'broadcast': {
        const media = extractTelegramMediaFromMessage(message);
        const hasBroadcastPayload = Boolean(
          rawArgsText.trim() || media.messageType !== 'text' || media.fallbackText
        );

        // When arguments or a replied/attached message are provided, compose a Direct Registered Users Broadcast
        if (hasBroadcastPayload) {
          if (!actor.isAdmin) {
            responseText =
              '<b>Administrator Privileges Required</b>\nDirect user broadcasts (<code>/broadcast &lt;text&gt;</code>) are restricted to platform administrators. Linked owners can use <code>/gbroadcast</code> or <code>/cbroadcast</code> for their own destinations.';
            break;
          }

          const parsedPayload = parseBroadcastCommandPayload(rawArgsText);
          if (parsedPayload.parseError) {
            responseText = `<b>Broadcast Draft Error</b>\n${escapeTelegramHtml(parsedPayload.parseError)}`;
            break;
          }

          const finalText = parsedPayload.text || media.fallbackText;
          if (media.messageType === 'text' && !finalText) {
            responseText =
              '<b>Usage:</b> <code>/broadcast Your message to eligible registered users</code>\n• Reply to any text, photo, video, audio, voice, GIF, or document with <code>/broadcast</code>.';
            break;
          }

          const created = await createBroadcastJob({
            targetType: 'user',
            selectionMode: parsedPayload.selectedChatIds.length > 0 ? 'selected' : 'all',
            telegramChatIds: parsedPayload.selectedChatIds,
            messageType: media.messageType,
            textContent: finalText,
            mediaSource: media.fileId ? 'file_id' : null,
            mediaRef: media.fileId,
            mediaFilename: media.filename,
            mediaMimeType: media.mimeType,
            inlineButtons: parsedPayload.buttons,
            pinMessage: false,
            dryRun: parsedPayload.dryRun,
            scheduledFor: parsedPayload.scheduledFor,
            createdByUid: authCheck.profileUid,
            createdByTelegramId: message.from ? String(message.from.id) : null,
            enforceOwnerScopeUid: null,
            source: 'telegram',
          });

          if (!created.ok) {
            responseText = `<b>Cannot Create User Broadcast</b>\n${escapeTelegramHtml(created.error)}`;
            break;
          }

          const started = await confirmAndStartBroadcastJob(created.job.id, {
            dryRunOverride: parsedPayload.dryRun,
            actorUid: authCheck.profileUid,
            actorEmail: authCheck.profileEmail,
            actorTelegramId: message.from ? String(message.from.id) : null,
            awaitCompletion: parsedPayload.dryRun,
          });

          if (!started.ok) {
            responseText = `<b>Cannot Start User Broadcast</b>\n${escapeTelegramHtml(started.error)}`;
            break;
          }

          const job = started.job;
          if (parsedPayload.dryRun) {
            responseText = [
              `<b>Dry-Run Complete — Job #${job.id} (Registered Users)</b>`,
              `• Validated Ready: <b>${job.sentCount}</b>`,
              `• Errors / Unreachable: <b>${job.failedCount}</b>`,
              `• Total Targets: <b>${job.totalRecipients}</b>`,
            ].join('\n');
            break;
          }

          const isScheduled = job.status === 'scheduled';
          responseText = [
            isScheduled
              ? `⏰ <b>Broadcast #${job.id} Scheduled (Registered Users)</b>`
              : `🚀 <b>Broadcast #${job.id} Started Directly (Registered Users)</b>`,
            '',
            `• Eligible Registered Users: <b>${created.recipients.length}</b>`,
            `• Type: <b>${job.messageType.toUpperCase()}</b>`,
            `• Buttons: <b>${parsedPayload.buttons.length}</b>`,
            isScheduled && job.scheduledFor
              ? `• Scheduled (UTC): <b>${job.scheduledFor.toISOString()}</b>`
              : '• Delivery: <b>Running now (rate-limit safe batching)</b>',
            '',
            '<b>Message Preview:</b>',
            finalText ? escapeTelegramHtml(finalText.slice(0, 700)) : '<i>(media with no caption)</i>',
          ].join('\n');
          replyMarkup = {
            inline_keyboard: [
              [{ text: '❌ Cancel Broadcast', callback_data: `bc:cancel:${job.id}` }],
            ],
          };
          break;
        }

        const stats = await getBroadcastStats(ownerScopeUid);
        const dashBtn = buildBroadcastDashboardButton();
        const keyboard: Array<Array<Record<string, string>>> = [
          [
            { text: 'Overall Stats', callback_data: 'bc:stats:all' },
            { text: 'Group Stats', callback_data: 'bc:stats:group' },
            { text: 'Channel Stats', callback_data: 'bc:stats:channel' },
          ],
          [
            { text: 'List Groups', callback_data: 'bc:list:groups' },
            { text: 'List Channels', callback_data: 'bc:list:channels' },
          ],
          [
            { text: 'Pause Active', callback_data: 'bc:ctrl:pause' },
            { text: 'Resume Paused', callback_data: 'bc:ctrl:resume' },
            { text: 'Emergency Stop', callback_data: 'bc:ctrl:estop' },
          ],
        ];
        if (dashBtn) {
          keyboard.push([dashBtn]);
        }
        replyMarkup = { inline_keyboard: keyboard };

        responseText = [
          '<b>KRISH GROUP RANKING PRO — Broadcast Control Center</b>',
          actor.isAdmin
            ? '<i>Scope: Platform Administrator (all authorized destinations)</i>'
            : '<i>Scope: Your connected &amp; authorized groups/channels</i>',
          '',
          actor.isAdmin ? `• Eligible Registered DM Users: <b>${stats.registeredUsers}</b>` : '',
          `• Authorized Groups: <b>${stats.registeredGroups}</b>`,
          `• Authorized Channels: <b>${stats.registeredChannels}</b>`,
          `• Active / Paused / Scheduled Jobs: <b>${stats.overall.runningJobs}</b> / <b>${stats.overall.pausedJobs}</b> / <b>${stats.overall.scheduledJobs}</b>`,
          `• Verified Deliveries: <b>${stats.overall.sentDeliveries}</b> sent, <b>${stats.overall.failedDeliveries}</b> failed`,
          '',
          '<b>Broadcast Commands (Text, Photo, Video, Audio, Document):</b>',
          '• <code>/broadcast &lt;text&gt;</code> — Broadcast to eligible registered users (or reply to media)',
          '• <code>/gbroadcast &lt;text&gt;</code> (alias <code>/gcast</code>) — Broadcast to eligible groups',
          '• <code>/cbroadcast &lt;text&gt;</code> (alias <code>/ccast</code>) — Broadcast to configured channels',
          '• Add buttons: <code>| Button Label :: https://your-url</code>',
          '• Optional flags: <code>--pin</code>, <code>--dry-run</code>, <code>--select=-1001,-1002</code>, <code>--schedule=ISO_UTC</code>',
          '',
          '<b>Controls &amp; Registry:</b>',
          '• <code>/broadcaststats</code>, <code>/gstats</code>, <code>/cstats</code>',
          '• <code>/broadcastpause</code>, <code>/broadcastresume</code>, <code>/stopcast</code>, <code>/broadcastcancel</code>, <code>/broadcastpin</code>',
          '• <code>/groups</code>, <code>/channels</code>, <code>/addchannel &lt;id/@user&gt;</code>',
        ]
          .filter((line) => line !== '' || true)
          .filter((line, idx, arr) => !(line === '' && arr[idx - 1] === ''))
          .join('\n');
        break;
      }

      case 'broadcaststats': {
        const [s, recentJobs] = await Promise.all([
          getBroadcastStats(ownerScopeUid),
          listBroadcastJobs(5, ownerScopeUid),
        ]);
        const lines = [
          '<b>Overall Broadcast Statistics (Live Database)</b>',
          '',
          `• Total Broadcast Jobs: <b>${s.overall.totalJobs}</b> (${s.overall.liveJobs} live, ${s.overall.dryRunJobs} dry-run)`,
          `• Running: <b>${s.overall.runningJobs}</b> · Paused: <b>${s.overall.pausedJobs}</b> · Scheduled: <b>${s.overall.scheduledJobs}</b> · Completed: <b>${s.overall.completedJobs}</b>`,
          `• Total Delivered: <b>${s.overall.sentDeliveries}</b>`,
          `• Total Failed: <b>${s.overall.failedDeliveries}</b>`,
          `• Dry-Run Validated: <b>${s.overall.dryRunValidated}</b>`,
          '',
          actor.isAdmin
            ? `<b>Users:</b> ${s.registeredUsers} eligible · ${s.users.sentDeliveries} sent · ${s.users.failedDeliveries} failed`
            : '',
          `<b>Groups:</b> ${s.registeredGroups} registered · ${s.groups.sentDeliveries} sent · ${s.groups.failedDeliveries} failed`,
          `<b>Channels:</b> ${s.registeredChannels} registered · ${s.channels.sentDeliveries} sent · ${s.channels.failedDeliveries} failed`,
        ].filter(Boolean);

        const retryRows: Array<Array<Record<string, string>>> = [];
        if (recentJobs.length > 0) {
          lines.push('', '<b>Recent Broadcast History:</b>');
          for (const j of recentJobs) {
            lines.push(
              `• <b>#${j.id}</b> [${j.targetType.toUpperCase()}${j.dryRun ? ' DRY' : ''}] <b>${j.status}</b> — ${j.sentCount}/${j.totalRecipients} sent (${j.failedCount} failed)`
            );
            if (j.failedCount > 0 && j.status !== 'running' && retryRows.length < 3) {
              retryRows.push([
                { text: `Retry Failed Deliveries (#${j.id})`, callback_data: `bc:retry:${j.id}` },
              ]);
            }
          }
        }
        if (retryRows.length > 0) {
          replyMarkup = { inline_keyboard: retryRows };
        }
        responseText = lines.join('\n');
        break;
      }

      case 'gstats': {
        const s = await getBroadcastStats(ownerScopeUid);
        responseText = [
          '<b>Group Broadcast Delivery Statistics</b>',
          '',
          `• Authorized Active Groups: <b>${s.registeredGroups}</b>`,
          `• Group Broadcast Jobs: <b>${s.groups.totalJobs}</b>`,
          `• Successful Deliveries: <b>${s.groups.sentDeliveries}</b>`,
          `• Failed Deliveries: <b>${s.groups.failedDeliveries}</b>`,
          `• Skipped Deliveries: <b>${s.groups.skippedDeliveries}</b>`,
          `• Dry-Run Validated: <b>${s.groups.dryRunValidated}</b>`,
        ].join('\n');
        break;
      }

      case 'cstats': {
        const s = await getBroadcastStats(ownerScopeUid);
        responseText = [
          '<b>Channel Broadcast Delivery Statistics</b>',
          '',
          `• Authorized Channels (can_post): <b>${s.registeredChannels}</b>`,
          `• Channel Broadcast Jobs: <b>${s.channels.totalJobs}</b>`,
          `• Successful Deliveries: <b>${s.channels.sentDeliveries}</b>`,
          `• Failed Deliveries: <b>${s.channels.failedDeliveries}</b>`,
          `• Skipped Deliveries: <b>${s.channels.skippedDeliveries}</b>`,
          `• Dry-Run Validated: <b>${s.channels.dryRunValidated}</b>`,
        ].join('\n');
        break;
      }

      case 'groups': {
        const { groups: allGroupList } = await listRegisteredDestinations();
        const groupList = actor.isAdmin
          ? allGroupList
          : allGroupList.filter((g) => g.isActive && g.isVerified);
        if (groupList.length === 0) {
          responseText = '<b>Active Groups (0)</b>\n\nNo active groups detected yet. Add the bot to any Telegram group and it will activate automatically.';
        } else {
          const lines = [`<b>Verified Telegram Groups (${groupList.length})</b>`, ''];
          for (const g of groupList.slice(0, 30)) {
            const uname = g.username ? ` (@${escapeTelegramHtml(g.username)})` : '';
            const status = g.isActive ? g.botStatus : `inactive:${g.botStatus}`;
            const idPart = actor.isAdmin ? `ID: <code>${g.telegramChatId}</code> · ` : '';
            lines.push(
              `• <b>${escapeTelegramHtml(g.title)}</b>${uname}\n  ${idPart}${g.memberCount.toLocaleString()} members · ${escapeTelegramHtml(status)}`
            );
          }
          responseText = lines.join('\n');
        }
        break;
      }

      case 'channels': {
        const { channels: allChannelList } = await listRegisteredDestinations();
        const channelList = actor.isAdmin
          ? allChannelList
          : allChannelList.filter((c) => c.isActive && c.isAuthorized);
        if (channelList.length === 0) {
          responseText =
            '<b>Registered Channels (0)</b>\n\nNo channels registered yet. Add the bot as a channel administrator with Post Messages permission, then run <code>/addchannel @yourchannel</code> or <code>/addchannel -100...</code>.';
        } else {
          const lines = [`<b>Verified Telegram Channels (${channelList.length})</b>`, ''];
          for (const c of channelList.slice(0, 30)) {
            const uname = c.username ? ` (@${escapeTelegramHtml(c.username)})` : '';
            const idPart = actor.isAdmin ? `ID: <code>${c.telegramChatId}</code> · ` : '';
            lines.push(
              `• <b>${escapeTelegramHtml(c.title)}</b>${uname}\n  ${idPart}${c.memberCount.toLocaleString()} subscribers · post=${c.canPostMessages ? 'yes' : 'no'} · pin=${c.canPinMessages ? 'yes' : 'no'}`
            );
          }
          responseText = lines.join('\n');
        }
        break;
      }

      case 'addgroup': {
        const identifier =
          args[0] ||
          (message.chat.type === 'group' || message.chat.type === 'supergroup'
            ? String(message.chat.id)
            : '');
        if (!identifier) {
          responseText = [
            '<b>Automatic Group Activation</b>',
            'Manual registration is not required — simply add the bot to any Telegram group and it activates automatically.',
            '',
            `<b>Add-to-Group Link:</b> ${OFFICIAL_INVITE_URL}`,
            '<i>Tap the button below to add the bot to a Telegram group.</i>',
          ].join('\n');
          replyMarkup = {
            inline_keyboard: [
              [
                {
                  text: `Add @${OFFICIAL_BOT_USERNAME} to a Group`,
                  url: OFFICIAL_INVITE_URL,
                },
              ],
            ],
          };
          break;
        }
        const reg = await registerAuthorizedGroupViaCommand(identifier, authCheck.profileUid);
        if (!reg.ok) {
          responseText = `<b>Group Verification Unavailable</b>\n${escapeTelegramHtml(reg.error)}`;
        } else {
          responseText = [
            '✅ <b>Group Successfully Activated!</b>',
            `• Title: <b>${escapeTelegramHtml(reg.group.title)}</b>`,
            `• Chat ID: <code>${reg.group.telegramChatId}</code>`,
            `• Bot Status: <b>${escapeTelegramHtml(reg.group.botStatus)}</b>`,
            `• Members: <b>${reg.group.memberCount}</b>`,
          ].join('\n');
        }
        break;
      }

      case 'addchannel': {
        const identifier = args[0] || '';
        if (!identifier) {
          responseText =
            '<b>Usage:</b> <code>/addchannel &lt;@channel_username_or_-100chat_id&gt;</code>\nMake sure the bot is already added as an administrator with <b>Post Messages</b> permission.';
          break;
        }
        const reg = await registerAuthorizedChannel(identifier, authCheck.profileUid);
        if (!reg.ok) {
          responseText = `<b>Channel Registration Failed</b>\n${escapeTelegramHtml(reg.error)}`;
        } else {
          responseText = [
            '<b>Authorized Channel Registered</b>',
            `• Title: <b>${escapeTelegramHtml(reg.channel.title)}</b>`,
            `• Chat ID: <code>${reg.channel.telegramChatId}</code>`,
            `• Subscribers: <b>${reg.channel.memberCount}</b>`,
            `• Post Permission: <b>${reg.channel.canPostMessages ? 'Verified' : 'Missing'}</b>`,
            `• Pin Permission: <b>${reg.channel.canPinMessages ? 'Verified' : 'Not granted'}</b>`,
          ].join('\n');
        }
        break;
      }

      case 'broadcastpause':
      case 'broadcastresume':
      case 'broadcaststop':
      case 'stopcast':
      case 'broadcastcancel':
      case 'broadcastpin': {
        const isStopCmd = command === 'broadcaststop' || command === 'stopcast';
        if (isStopCmd && args[0]?.toLowerCase() === 'all') {
          if (!actor.isAdmin) {
            responseText = '<b>Administrator Access Required</b>\nGlobal emergency stop (<code>/stopcast all</code> or <code>/broadcaststop all</code>) is restricted to platform administrators. Pass your own Job ID to stop your job.';
            break;
          }
          const stopped = await emergencyStopAllBroadcasts(authCheck.profileUid, authCheck.profileEmail);
          responseText = `<b>Emergency Stop Triggered</b>\nHalted <b>${stopped.stoppedCount}</b> active/scheduled broadcast job(s).`;
          break;
        }

        let targetJobId = args[0] ? Number(args[0]) : undefined;
        if (!Number.isInteger(targetJobId)) {
          targetJobId = undefined;
        }

        if (!actor.isAdmin) {
          if (targetJobId !== undefined) {
            const detail = await getBroadcastJobDetail(targetJobId);
            if (!detail || detail.job.createdByUid !== actor.profileUid) {
              responseText = '<b>Access Denied</b>\nYou may only control broadcast jobs created by your own account.';
              break;
            }
          } else {
            const ownedJobs = await listBroadcastJobs(20, actor.profileUid || undefined);
            const match =
              command === 'broadcastpause'
                ? ownedJobs.find((j) => j.status === 'running')
                : command === 'broadcastresume'
                ? ownedJobs.find((j) => j.status === 'paused')
                : isStopCmd
                ? ownedJobs.find((j) => j.status === 'running' || j.status === 'paused')
                : command === 'broadcastcancel'
                ? ownedJobs.find((j) =>
                    ['running', 'paused', 'scheduled', 'awaiting_confirmation', 'draft'].includes(
                      j.status
                    )
                  )
                : ownedJobs.find(
                    (j) =>
                      !j.dryRun &&
                      ['completed', 'running', 'paused', 'stopped'].includes(j.status)
                  );
            if (!match) {
              responseText = '<b>No Matching Job Found</b>\nYou do not have an eligible broadcast job in that state.';
              break;
            }
            targetJobId = match.id;
          }
        }

        if (command === 'broadcastpause') {
          const res = await pauseBroadcastJob(targetJobId);
          responseText =
            res.ok && res.job
              ? `<b>Broadcast #${res.job.id} Paused</b>\nProgress: ${res.job.sentCount}/${res.job.totalRecipients} sent (${res.job.failedCount} failed).\nUse <code>/broadcastresume ${res.job.id}</code> to resume.`
              : `<b>Pause Unavailable</b>\n${escapeTelegramHtml(res.error || 'No running broadcast.')}`;
        } else if (command === 'broadcastresume') {
          const res = await resumeBroadcastJob(targetJobId);
          responseText =
            res.ok && res.job
              ? `<b>Broadcast #${res.job.id} Resumed</b>\nContinuing delivery for remaining pending recipients.`
              : `<b>Resume Unavailable</b>\n${escapeTelegramHtml(res.error || 'No paused broadcast.')}`;
        } else if (isStopCmd) {
          const res = await stopBroadcastJob(targetJobId);
          responseText =
            res.ok && res.job
              ? `<b>Broadcast #${res.job.id} Stopped</b>\nFinal tally: ${res.job.sentCount} sent, ${res.job.failedCount} failed, ${res.job.skippedCount} skipped.`
              : `<b>Stop Unavailable</b>\n${escapeTelegramHtml(res.error || 'No active broadcast.')}`;
        } else if (command === 'broadcastcancel') {
          const res = await cancelBroadcastJob(targetJobId);
          responseText =
            res.ok && res.job
              ? `❌ <b>Broadcast #${res.job.id} Cancelled</b>\nFinal tally: ${res.job.sentCount} sent · ${res.job.failedCount} failed · ${res.job.skippedCount} cancelled/skipped.`
              : `<b>Cancel Unavailable</b>\n${escapeTelegramHtml(res.error || 'No active or pending broadcast.')}`;
        } else {
          const res = await pinBroadcastJobMessages(targetJobId);
          if (!res.ok) {
            responseText = `<b>Broadcast Pin Failed</b>\n${escapeTelegramHtml(res.error || 'Unable to pin.')}`;
          } else {
            const failureNotes = res.details
              .filter((d) => !d.pinned && d.error)
              .slice(0, 5)
              .map((d) => `  - ${escapeTelegramHtml(d.title)}: ${escapeTelegramHtml(d.error || '')}`);
            responseText = [
              `<b>Broadcast #${res.jobId} Pin Result</b>`,
              `• Pinned: <b>${res.pinnedCount}</b>`,
              `• Already pinned / skipped: <b>${res.skippedCount}</b>`,
              `• Failed (missing permission): <b>${res.failedCount}</b>`,
              ...(failureNotes.length > 0 ? ['', '<b>Pin Notes:</b>', ...failureNotes] : []),
            ].join('\n');
          }
        }
        break;
      }

      case 'gbroadcast':
      case 'gcast':
      case 'cbroadcast':
      case 'channelbroadcast':
      case 'ccast': {
        const targetType: BroadcastTargetType =
          command === 'cbroadcast' || command === 'channelbroadcast' || command === 'ccast'
            ? 'channel'
            : 'group';

        const parsedPayload = parseBroadcastCommandPayload(rawArgsText);
        if (parsedPayload.parseError) {
          responseText = `<b>Broadcast Draft Error</b>\n${escapeTelegramHtml(parsedPayload.parseError)}`;
          break;
        }

        const media = extractTelegramMediaFromMessage(message);
        const finalText = parsedPayload.text || media.fallbackText;

        if (media.messageType === 'text' && !finalText) {
          const cmdName = targetType === 'group' ? '/gbroadcast' : '/cbroadcast';
          responseText = [
            `<b>Usage:</b> <code>${cmdName} Your announcement text</code>`,
            '• You can also <b>reply to a photo, video, document, or text message</b> with <code>' + cmdName + '</code>.',
            '• Add inline URL buttons: <code>| Open Site :: https://example.com</code>',
            '• Optional flags: <code>--pin</code>, <code>--dry-run</code>, <code>--select=-100123</code>, <code>--schedule=2026-11-26T20:00Z</code>',
          ].join('\n');
          break;
        }

        const created = await createBroadcastJob({
          targetType,
          selectionMode: parsedPayload.selectedChatIds.length > 0 ? 'selected' : 'all',
          telegramChatIds: parsedPayload.selectedChatIds,
          messageType: media.messageType,
          textContent: finalText,
          mediaSource: media.fileId ? 'file_id' : null,
          mediaRef: media.fileId,
          mediaFilename: media.filename,
          mediaMimeType: media.mimeType,
          inlineButtons: parsedPayload.buttons,
          pinMessage: parsedPayload.pinMessage,
          dryRun: parsedPayload.dryRun,
          scheduledFor: parsedPayload.scheduledFor,
          createdByUid: authCheck.profileUid,
          createdByTelegramId: message.from ? String(message.from.id) : null,
          enforceOwnerScopeUid: ownerScopeUid ?? null,
          source: 'telegram',
        });

        if (!created.ok) {
          responseText = `<b>Cannot Create Broadcast</b>\n${escapeTelegramHtml(created.error)}`;
          break;
        }

        const started = await confirmAndStartBroadcastJob(created.job.id, {
          dryRunOverride: parsedPayload.dryRun,
          actorUid: authCheck.profileUid,
          actorEmail: authCheck.profileEmail,
          actorTelegramId: message.from ? String(message.from.id) : null,
          awaitCompletion: parsedPayload.dryRun,
        });

        if (!started.ok) {
          responseText = `<b>Cannot Start Broadcast</b>\n${escapeTelegramHtml(started.error)}`;
          break;
        }

        const job = started.job;
        const targetLabel = targetType === 'group' ? 'Group' : 'Channel';
        if (parsedPayload.dryRun) {
          responseText = [
            `<b>Dry-Run Complete — Job #${job.id} (${targetLabel} Broadcast)</b>`,
            `• Validated Ready: <b>${job.sentCount}</b>`,
            `• Permission/Access Errors: <b>${job.failedCount}</b>`,
            `• Total Targets: <b>${job.totalRecipients}</b>`,
          ].join('\n');
          break;
        }

        const isScheduled = job.status === 'scheduled';
        const previewLines = [
          isScheduled
            ? `⏰ <b>Broadcast #${job.id} Scheduled (${targetLabel} Broadcast)</b>`
            : `🚀 <b>Broadcast #${job.id} Started Directly (${targetLabel} Broadcast)</b>`,
          '',
          `• Destinations: <b>${created.recipients.length}</b> (${created.recipients.slice(0, 5).map((r) => escapeTelegramHtml(r.destinationTitle)).join(', ')}${created.recipients.length > 5 ? `, +${created.recipients.length - 5} more` : ''})`,
          `• Type: <b>${job.messageType.toUpperCase()}</b>`,
          `• Pin Message: <b>${job.pinMessage ? 'Yes (where permitted)' : 'No'}</b>`,
          `• Buttons: <b>${parsedPayload.buttons.length}</b>`,
          isScheduled && job.scheduledFor
            ? `• Scheduled (UTC): <b>${job.scheduledFor.toISOString()}</b>`
            : '• Delivery: <b>Running now (rate-limit safe batching)</b>',
          '',
          '<b>Message Preview:</b>',
          finalText ? escapeTelegramHtml(finalText.slice(0, 700)) : '<i>(media with no caption)</i>',
        ];

        responseText = previewLines.join('\n');
        replyMarkup = {
          inline_keyboard: [
            [{ text: '❌ Cancel Broadcast', callback_data: `bc:cancel:${job.id}` }],
          ],
        };
        break;
      }

      default:
        return { handled: false, reason: 'unknown_broadcast_command', command };
    }
  } catch (err) {
    console.error(`[Telegram Broadcast Command Error] /${command} update_id=${updateId}:`, err);
    return {
      handled: false,
      failed: true,
      reason: 'broadcast_command_exception',
      command,
    };
  }

  const sent = await sendTelegramMessage({
    chatId,
    text: responseText,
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
    actorUid: authCheck.profileUid,
    actorEmail: authCheck.profileEmail,
    action: `telegram_command_${command}`,
    targetType: 'telegram_update',
    targetId: String(updateId),
    status: 'success',
    details: {
      command,
      chatId: String(chatId),
      replyMessageId: sent.messageId,
    },
  });

  return {
    handled: true,
    reason: `broadcast_command_replied:${command}`,
    command,
    replyMessageId: sent.messageId,
  };
}

export async function handleBroadcastCallbackQuery(
  updateId: number,
  callback: TelegramCallbackQuery
): Promise<{
  handled: boolean;
  failed?: boolean;
  reason: string;
}> {
  const data = callback.data || '';
  if (!data.startsWith('bc:')) {
    return { handled: false, reason: 'non_broadcast_callback' };
  }

  const actor = await getTelegramActorContext(
    callback.from.id,
    callback.from.username
  );

  if (!actor.isAdmin && !actor.profile) {
    await answerTelegramCallbackQuery(
      callback.id,
      'Access denied: administrator or linked account owner required.',
      true
    );
    return { handled: true, reason: 'unauthorized_broadcast_callback' };
  }

  const authCheck = {
    authorized: true,
    profileUid: actor.profileUid,
    profileEmail: actor.profileEmail,
  };

  const parts = data.split(':');
  const action = parts[1];
  const arg = parts[2];
  const chatId = callback.message?.chat.id;
  const messageId = callback.message?.message_id;

  // Enforce ownership on job-specific callbacks for non-admin linked users
  if (
    !actor.isAdmin &&
    ['confirm', 'dryrun', 'cancel', 'progress', 'pause', 'resume', 'stop', 'retry'].includes(action)
  ) {
    const targetJobId = Number(arg);
    const detail = Number.isInteger(targetJobId) ? await getBroadcastJobDetail(targetJobId) : null;
    if (!detail || detail.job.createdByUid !== actor.profileUid) {
      await answerTelegramCallbackQuery(
        callback.id,
        'Access denied: you can only control your own broadcast jobs.',
        true
      );
      return { handled: true, reason: 'broadcast_job_ownership_denied' };
    }
  }

  if (action === 'confirm' || action === 'dryrun') {
    const jobId = Number(arg);
    const isDryRun = action === 'dryrun';
    const res = await confirmAndStartBroadcastJob(jobId, {
      dryRunOverride: isDryRun,
      actorUid: authCheck.profileUid,
      actorEmail: authCheck.profileEmail,
      actorTelegramId: String(callback.from.id),
      awaitCompletion: isDryRun,
    });

    if (!res.ok) {
      await answerTelegramCallbackQuery(callback.id, res.error.slice(0, 180), true);
      return { handled: true, reason: 'broadcast_confirm_rejected' };
    }

    await answerTelegramCallbackQuery(
      callback.id,
      isDryRun ? `Dry-run completed for job #${jobId}` : `Broadcast #${jobId} confirmed!`,
      false
    );

    if (chatId && messageId) {
      const detail = await getBroadcastJobDetail(jobId);
      const j = detail?.job || res.job;
      const summary = isDryRun
        ? [
            `<b>Dry-Run Complete — Job #${j.id} (No Messages Sent)</b>`,
            `• Validated Ready: <b>${j.sentCount}</b>`,
            `• Permission/Access Errors: <b>${j.failedCount}</b>`,
            `• Total Targets: <b>${j.totalRecipients}</b>`,
          ].join('\n')
        : [
            `<b>Broadcast #${j.id} ${j.status === 'scheduled' ? 'Scheduled' : 'Started'}</b>`,
            `• Targets: <b>${j.totalRecipients}</b>`,
            `• Progress: <b>${j.sentCount}</b> sent · <b>${j.failedCount}</b> failed`,
            `Use <code>/broadcastpause ${j.id}</code> or <code>/broadcaststop ${j.id}</code> to control delivery.`,
          ].join('\n');

      await editTelegramMessageText({
        chatId,
        messageId,
        text: summary,
        parseMode: 'HTML',
        replyMarkup:
          j.status === 'running' || j.status === 'scheduled'
            ? {
                inline_keyboard: [
                  [{ text: '❌ Cancel Broadcast', callback_data: `bc:cancel:${j.id}` }],
                ],
              }
            : { inline_keyboard: [] },
      });
    }
    return { handled: true, reason: `broadcast_${action}:${jobId}` };
  }

  if (action === 'cancel') {
    const jobId = Number(arg);
    const res = await cancelBroadcastJob(jobId);
    if (!res.ok) {
      const detail = Number.isInteger(jobId) ? await getBroadcastJobDetail(jobId) : null;
      const j = detail?.job;
      await answerTelegramCallbackQuery(
        callback.id,
        res.error || 'Unable to cancel.',
        true
      );
      if (j && ['completed', 'cancelled', 'stopped', 'failed'].includes(j.status) && chatId && messageId) {
        await editTelegramMessageText({
          chatId,
          messageId,
          text: [
            `<b>Broadcast #${j.id} — ${escapeTelegramHtml(j.status.toUpperCase())}</b>`,
            `• Sent: <b>${j.sentCount}</b> / <b>${j.totalRecipients}</b>`,
            `• Failed: <b>${j.failedCount}</b> · Skipped: <b>${j.skippedCount}</b>`,
          ].join('\n'),
          parseMode: 'HTML',
          replyMarkup: { inline_keyboard: [] },
        });
      }
      return { handled: true, reason: `broadcast_cancel_rejected:${jobId}` };
    }

    const cancelledJob = res.job;
    await answerTelegramCallbackQuery(callback.id, `Broadcast #${jobId} cancelled.`, false);
    if (chatId && messageId) {
      const tallyLine = cancelledJob
        ? `• Sent: <b>${cancelledJob.sentCount}</b> · Failed: <b>${cancelledJob.failedCount}</b> · Cancelled/Skipped: <b>${cancelledJob.skippedCount}</b>`
        : 'No further messages will be sent.';
      await editTelegramMessageText({
        chatId,
        messageId,
        text: [`❌ <b>Broadcast #${jobId} Cancelled</b>`, tallyLine].join('\n'),
        parseMode: 'HTML',
        replyMarkup: { inline_keyboard: [] },
      });
    }
    return { handled: true, reason: `broadcast_cancelled:${jobId}` };
  }

  if (action === 'progress' && chatId && messageId) {
    const jobId = Number(arg);
    const detail = await getBroadcastJobDetail(jobId);
    if (!detail) {
      await answerTelegramCallbackQuery(callback.id, 'Job not found.', true);
      return { handled: true, reason: 'broadcast_progress_missing' };
    }
    const j = detail.job;
    await answerTelegramCallbackQuery(callback.id, `Status: ${j.status}`, false);
    await editTelegramMessageText({
      chatId,
      messageId,
      text: [
        `<b>Broadcast #${j.id} — Status: ${j.status.toUpperCase()}</b>`,
        `• Sent: <b>${j.sentCount}</b> / <b>${j.totalRecipients}</b>`,
        `• Failed: <b>${j.failedCount}</b> · Skipped: <b>${j.skippedCount}</b>`,
      ].join('\n'),
      parseMode: 'HTML',
      replyMarkup:
        j.status === 'running' || j.status === 'paused'
          ? {
              inline_keyboard: [
                [
                  { text: 'Refresh', callback_data: `bc:progress:${j.id}` },
                  j.status === 'running'
                    ? { text: 'Pause', callback_data: `bc:pause:${j.id}` }
                    : { text: 'Resume', callback_data: `bc:resume:${j.id}` },
                  { text: 'Stop', callback_data: `bc:stop:${j.id}` },
                ],
              ],
            }
          : undefined,
    });
    return { handled: true, reason: `broadcast_progress:${jobId}` };
  }

  if (action === 'pause' || action === 'resume' || action === 'stop') {
    const jobId = Number(arg);
    const res =
      action === 'pause'
        ? await pauseBroadcastJob(jobId)
        : action === 'resume'
        ? await resumeBroadcastJob(jobId)
        : await stopBroadcastJob(jobId);
    await answerTelegramCallbackQuery(
      callback.id,
      res.ok ? `Broadcast #${jobId} ${action}d.` : res.error || 'Action failed.',
      !res.ok
    );
    return { handled: true, reason: `broadcast_${action}:${jobId}` };
  }

  if (action === 'retry') {
    const jobId = Number(arg);
    const res = await retryFailedBroadcastRecipients(jobId, {
      uid: authCheck.profileUid,
      email: authCheck.profileEmail,
    });
    await answerTelegramCallbackQuery(
      callback.id,
      res.ok
        ? `Retrying ${res.retriedCount} failed delivery(s) for #${jobId}.`
        : res.error || 'Retry unavailable.',
      !res.ok
    );
    if (res.ok && chatId) {
      await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        text: `<b>Broadcast #${jobId} Retry Started</b>\nRetrying <b>${res.retriedCount}</b> failed recipient(s). Already delivered recipients are skipped automatically.`,
      });
    }
    return { handled: true, reason: `broadcast_retry:${jobId}` };
  }

  if (action === 'stats' && chatId) {
    const scopeUid = actor.isAdmin ? undefined : actor.profileUid || undefined;
    const s = await getBroadcastStats(scopeUid);
    const text =
      arg === 'group'
        ? `<b>Group Broadcast Stats</b>\nGroups: ${s.registeredGroups} · Jobs: ${s.groups.totalJobs} · Sent: ${s.groups.sentDeliveries} · Failed: ${s.groups.failedDeliveries}`
        : arg === 'channel'
        ? `<b>Channel Broadcast Stats</b>\nChannels: ${s.registeredChannels} · Jobs: ${s.channels.totalJobs} · Sent: ${s.channels.sentDeliveries} · Failed: ${s.channels.failedDeliveries}`
        : `<b>Overall Broadcast Stats</b>\nJobs: ${s.overall.totalJobs} · Sent: ${s.overall.sentDeliveries} · Failed: ${s.overall.failedDeliveries} · Dry-Run: ${s.overall.dryRunValidated}`;
    await answerTelegramCallbackQuery(callback.id, 'Stats loaded');
    await sendTelegramMessage({ chatId, text, parseMode: 'HTML' });
    return { handled: true, reason: `broadcast_stats_cb:${arg}` };
  }

  if (action === 'list' && chatId) {
    const scopeUid = actor.isAdmin ? undefined : actor.profileUid || undefined;
    const dests = await listRegisteredDestinations(scopeUid);
    const text =
      arg === 'channels'
        ? dests.channels.length === 0
          ? '<b>Registered Channels (0)</b>\nUse <code>/addchannel @yourchannel</code>.'
          : ['<b>Registered Channels</b>', ...dests.channels.slice(0, 20).map((c) => `• ${escapeTelegramHtml(c.title)} (<code>${c.telegramChatId}</code>)`)].join('\n')
        : dests.groups.length === 0
        ? '<b>Active Groups (0)</b>\nAdd the bot to any Telegram group to auto-activate.'
        : ['<b>Registered Groups</b>', ...dests.groups.slice(0, 20).map((g) => `• ${escapeTelegramHtml(g.title)} (<code>${g.telegramChatId}</code>)`)].join('\n');
    await answerTelegramCallbackQuery(callback.id, 'Loaded');
    await sendTelegramMessage({ chatId, text, parseMode: 'HTML' });
    return { handled: true, reason: `broadcast_list_cb:${arg}` };
  }

  if (action === 'ctrl' && chatId) {
    if (!actor.isAdmin) {
      await answerTelegramCallbackQuery(
        callback.id,
        'Global broadcast controls require platform admin access.',
        true
      );
      return { handled: true, reason: 'broadcast_ctrl_denied' };
    }
    if (arg === 'pause') {
      const r = await pauseBroadcastJob();
      await answerTelegramCallbackQuery(callback.id, r.ok ? `Paused #${r.job?.id}` : r.error || 'None running', !r.ok);
    } else if (arg === 'resume') {
      const r = await resumeBroadcastJob();
      await answerTelegramCallbackQuery(callback.id, r.ok ? `Resumed #${r.job?.id}` : r.error || 'None paused', !r.ok);
    } else if (arg === 'estop') {
      const r = await emergencyStopAllBroadcasts(authCheck.profileUid, authCheck.profileEmail);
      await answerTelegramCallbackQuery(callback.id, `Emergency stop halted ${r.stoppedCount} job(s).`, true);
    }
    return { handled: true, reason: `broadcast_ctrl_cb:${arg}` };
  }

  await answerTelegramCallbackQuery(callback.id, 'Unknown action.');
  return { handled: true, reason: `broadcast_unknown_cb:${updateId}` };
}
