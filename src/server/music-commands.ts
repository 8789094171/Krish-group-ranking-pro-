import fs from 'fs';
import { and, asc, desc, eq, ilike, or, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  groups,
  musicGroupSettings,
  musicLogs,
  musicPlaybackHistory,
  musicPlaylists,
  musicQueueItems,
  musicTracks,
  musicVoiceSessions,
} from '../db/schema.ts';
import { writeAuditLog } from '../db/users.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import { createBroadcastJob, isAuthorizedTelegramAdmin } from './broadcast.ts';
import type { BroadcastCommandMessage, TelegramCallbackQuery } from './broadcast-commands.ts';
import {
  deleteStoredMusicFiles,
  formatBytes,
  formatDuration,
  resolveSafeMusicAudioPath,
  validateAuthorizedAudioUrl,
} from './music-storage.ts';
import {
  advanceVoiceQueue,
  checkVoiceWorkerHealth,
  controlVoiceSession,
  enqueueVoiceTrack,
  getMusicMaintenanceMode,
  getOrCreateMusicGroupSettings,
  getOrCreateVoiceSession,
  listActiveVoiceSessionsWithGroups,
  setMusicMaintenanceMode,
  updateMusicGroupSettings,
  writeMusicLog,
} from './music-voice-bridge.ts';
import {
  answerTelegramCallbackQuery,
  getPublicWebsiteUrl,
  isTelegramChatAdministrator,
  sendTelegramDocumentBuffer,
  sendTelegramMessage,
} from './telegram.ts';

export const MUSIC_VOICE_COMMAND_NAMES = new Set([
  'play',
  'pause',
  'resume',
  'skip',
  'stop',
  'end',
  'queue',
  'nowplaying',
  'volume',
  'replay',
  'seek',
  'shuffle',
  'loop',
  'clearqueue',
  'remove',
  'song',
  'musichelp',
  'musicsettings',
]);

export const MUSIC_ADMIN_COMMAND_NAMES = new Set([
  'musicadmin',
  'musicstats',
  'addsong',
  'editsong',
  'deletesong',
  'musiclibrary',
  'musicbroadcast',
  'musiclogs',
  'musicusers',
  'musicgroups',
  'musicmaintenance',
]);

export function parseSeekToSeconds(token: string | undefined): number | null {
  if (!token) return null;
  const trimmed = token.trim();
  if (/^\d{1,5}$/.test(trimmed)) {
    return parseInt(trimmed, 10);
  }
  const mmss = trimmed.match(/^(\d{1,3}):([0-5]\d)$/);
  if (mmss) {
    return parseInt(mmss[1], 10) * 60 + parseInt(mmss[2], 10);
  }
  const hhmmss = trimmed.match(/^(\d{1,2}):([0-5]\d):([0-5]\d)$/);
  if (hhmmss) {
    return (
      parseInt(hhmmss[1], 10) * 3600 +
      parseInt(hhmmss[2], 10) * 60 +
      parseInt(hhmmss[3], 10)
    );
  }
  return null;
}

export function parseMusicCallbackData(data: string): {
  valid: boolean;
  action?: string;
  groupId?: number;
} {
  if (!data || !data.startsWith('music:')) return { valid: false };
  const parts = data.split(':');
  if (parts.length !== 3) return { valid: false };
  const action = parts[1];
  const groupId = Number(parts[2]);
  const allowedActions = new Set([
    'pause',
    'resume',
    'skip',
    'stop',
    'replay',
    'shuffle',
    'loop',
    'mute',
    'unmute',
    'vol_up',
    'vol_down',
    'queue',
  ]);
  if (!allowedActions.has(action) || !Number.isInteger(groupId) || groupId <= 0) {
    return { valid: false };
  }
  return { valid: true, action, groupId };
}

export function buildNowPlayingKeyboard(
  groupId: number,
  session: { status: string; isMuted: boolean; loopMode: string; isShuffled: boolean }
): Record<string, unknown> {
  const webUrl = getPublicWebsiteUrl();
  const rows: Array<Array<Record<string, string>>> = [
    [
      session.status === 'paused'
        ? { text: 'Resume', callback_data: `music:resume:${groupId}` }
        : { text: 'Pause', callback_data: `music:pause:${groupId}` },
      { text: 'Skip', callback_data: `music:skip:${groupId}` },
      { text: 'Replay', callback_data: `music:replay:${groupId}` },
      { text: 'Stop', callback_data: `music:stop:${groupId}` },
    ],
    [
      session.isMuted
        ? { text: 'Unmute', callback_data: `music:unmute:${groupId}` }
        : { text: 'Mute', callback_data: `music:mute:${groupId}` },
      { text: 'Vol -', callback_data: `music:vol_down:${groupId}` },
      { text: 'Vol +', callback_data: `music:vol_up:${groupId}` },
      { text: `Loop: ${session.loopMode.toUpperCase()}`, callback_data: `music:loop:${groupId}` },
    ],
    [
      { text: `Shuffle: ${session.isShuffled ? 'ON' : 'OFF'}`, callback_data: `music:shuffle:${groupId}` },
      { text: 'View Queue', callback_data: `music:queue:${groupId}` },
    ],
  ];
  if (webUrl) {
    rows.push([{ text: 'Open Web Music Studio', url: `${webUrl}/music` }]);
  }
  return { inline_keyboard: rows };
}

async function verifyMusicControlPermission(params: {
  groupId: number;
  chatId: number;
  userId?: number;
  username?: string;
}): Promise<{ allowed: boolean; isAdmin: boolean; reason?: string }> {
  const [settings, platformAdmin] = await Promise.all([
    getOrCreateMusicGroupSettings(params.groupId),
    isAuthorizedTelegramAdmin(params.userId, params.username),
  ]);
  if (platformAdmin.authorized) {
    return { allowed: true, isAdmin: true };
  }
  if (!settings.musicEnabled) {
    return {
      allowed: false,
      isAdmin: false,
      reason: 'Music commands are currently disabled in this group (/musicsettings).',
    };
  }
  if (!settings.adminsOnlyControl) {
    return { allowed: true, isAdmin: false };
  }
  if (!params.userId) {
    return { allowed: false, isAdmin: false, reason: 'Unable to verify sender identity.' };
  }
  const chatAdmin = await isTelegramChatAdministrator(params.chatId, params.userId);
  if (chatAdmin.isAdmin) {
    return { allowed: true, isAdmin: true };
  }
  return {
    allowed: false,
    isAdmin: false,
    reason: 'This group has Admins-Only Music Control enabled. Ask a group admin to run this command.',
  };
}

async function findPublicTrackByQuery(query: string): Promise<typeof musicTracks.$inferSelect | null> {
  const q = query.trim();
  if (!q) return null;
  if (/^\d{1,7}$/.test(q)) {
    const byId = await db
      .select()
      .from(musicTracks)
      .where(and(eq(musicTracks.id, Number(q)), eq(musicTracks.isActive, true), eq(musicTracks.visibility, 'public')))
      .limit(1);
    if (byId.length > 0) return byId[0];
  }

  // Exact substring match first
  const exactPattern = `%${q}%`;
  const exactRows = await db
    .select()
    .from(musicTracks)
    .where(
      and(
        eq(musicTracks.isActive, true),
        eq(musicTracks.visibility, 'public'),
        or(
          ilike(musicTracks.title, exactPattern),
          ilike(musicTracks.artist, exactPattern),
          ilike(musicTracks.album, exactPattern),
          ilike(musicTracks.category, exactPattern)
        )
      )
    )
    .orderBy(desc(musicTracks.playCount), desc(musicTracks.createdAt))
    .limit(1);
  if (exactRows.length > 0) return exactRows[0];

  // Multi-word token search fallback (e.g. "gajab krishna" -> "Gajab ke Radha Krishna")
  const tokens = q
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2)
    .slice(0, 6);
  if (tokens.length < 2) return null;

  const tokenConditions = tokens.map((tok) => {
    const pat = `%${tok}%`;
    return or(
      ilike(musicTracks.title, pat),
      ilike(musicTracks.artist, pat),
      ilike(musicTracks.album, pat),
      ilike(musicTracks.category, pat)
    )!;
  });

  const fuzzyRows = await db
    .select()
    .from(musicTracks)
    .where(
      and(eq(musicTracks.isActive, true), eq(musicTracks.visibility, 'public'), ...tokenConditions)
    )
    .orderBy(desc(musicTracks.playCount), desc(musicTracks.createdAt))
    .limit(1);
  return fuzzyRows[0] ?? null;
}

function formatNowPlayingCard(
  groupTitle: string,
  session: typeof musicVoiceSessions.$inferSelect,
  queuedCount: number
): string {
  const statusLabel =
    session.status === 'playing'
      ? 'PLAYING (Live Voice Chat)'
      : session.status === 'paused'
      ? 'PAUSED'
      : session.status === 'worker_offline'
      ? 'VOICE WORKER OFFLINE'
      : session.status === 'error'
      ? 'PLAYBACK ERROR'
      : 'IDLE';

  const lines = [
    `<b>Now Playing — ${escapeHtml(groupTitle)}</b>`,
    '',
    `• Status: <b>${statusLabel}</b>`,
    session.currentTitle
      ? `• Track: <b>${escapeHtml(session.currentTitle)}</b>${session.currentArtist ? ` — ${escapeHtml(session.currentArtist)}` : ''}`
      : '• Track: <i>No active track loaded</i>',
    session.currentDurationSeconds > 0
      ? `• Duration: <b>${formatDuration(session.currentDurationSeconds)}</b>`
      : null,
    `• Volume: <b>${session.volume}%</b>${session.isMuted ? ' (MUTED)' : ''} · Loop: <b>${session.loopMode.toUpperCase()}</b> · Shuffle: <b>${session.isShuffled ? 'ON' : 'OFF'}</b>`,
    `• Up Next in Queue: <b>${queuedCount}</b> track${queuedCount === 1 ? '' : 's'}`,
    session.lastError ? `\n<i>Last Worker Notice: ${escapeHtml(session.lastError)}</i>` : null,
  ];
  return lines.filter(Boolean).join('\n');
}

export async function handleMusicVoiceCommand(params: {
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
  const senderName = [message.from?.first_name, message.from?.last_name].filter(Boolean).join(' ') || 'Telegram User';
  const senderTgId = message.from?.id ? String(message.from.id) : null;

  let replyText = '';
  let replyMarkup: Record<string, unknown> | undefined;
  let alreadySentMessageId: number | undefined;

  try {
    // Check Music Maintenance Mode (admins bypass)
    const [maintenance, adminCheck] = await Promise.all([
      getMusicMaintenanceMode(),
      isAuthorizedTelegramAdmin(message.from?.id, message.from?.username),
    ]);
    if (maintenance.enabled && !adminCheck.authorized && command !== 'musichelp') {
      const sent = await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        replyToMessageId: replyToId,
        text: `<b>Music System Maintenance Active</b>\n${escapeHtml(
          maintenance.message || 'Voice chat music playback is temporarily paused by administrators.'
        )}`,
      });
      return {
        handled: sent.ok,
        failed: !sent.ok,
        reason: 'music_maintenance_active',
        command,
        replyMessageId: sent.ok ? sent.messageId : undefined,
      };
    }

    // Commands that work in both private & group chats
    if (command === 'musichelp') {
      const worker = await checkVoiceWorkerHealth();
      replyText = [
        '<b>KRISH GROUP RANKING PRO — Ultimate Music System</b>',
        '',
        '<b>Voice Chat Playback Commands (Group Chats):</b>',
        '• <code>/play &lt;track_id | song title | https_audio_url&gt;</code> — Play or queue audio',
        '• <code>/pause</code> · <code>/resume</code> · <code>/skip</code> · <code>/stop</code> · <code>/end</code>',
        '• <code>/queue</code> · <code>/nowplaying</code> · <code>/replay</code> · <code>/seek &lt;sec|mm:ss&gt;</code>',
        '• <code>/volume &lt;1-200&gt;</code> · <code>/mute</code> · <code>/unmute</code> (voice stream when no user replied)',
        '• <code>/shuffle</code> · <code>/loop [off|track|queue]</code> · <code>/clearqueue</code> · <code>/remove &lt;pos&gt;</code>',
        '• <code>/musicsettings</code> — View or configure group music rules',
        '',
        '<b>Library &amp; Web Studio Commands:</b>',
        '• <code>/song &lt;track_id | song title&gt;</code> — Fetch authorized audio track directly in chat',
        '',
        `<b>Voice Worker Status:</b> <b>${worker.ready ? 'ONLINE (PyTgCalls Ready)' : 'OFFLINE (Worker Setup Required)'}</b>`,
        '<i>Note: Website Music Player playback and Telegram Voice Chat playback are separate sessions.</i>',
      ].join('\n');
      if (webUrl) {
        replyMarkup = {
          inline_keyboard: [[{ text: 'Open Website Music Player', url: `${webUrl}/music` }]],
        };
      }
    } else if (command === 'song') {
      if (!rawArgsText.trim()) {
        const recentPublic = await db
          .select()
          .from(musicTracks)
          .where(and(eq(musicTracks.isActive, true), eq(musicTracks.visibility, 'public')))
          .orderBy(desc(musicTracks.playCount), desc(musicTracks.createdAt))
          .limit(8);
        replyText =
          recentPublic.length === 0
            ? '<b>Music Library Is Empty</b>\nUpload authorized tracks in the Website Music Studio or via <code>/addsong</code>.'
            : [
                '<b>Authorized Music Library (/song &lt;id or title&gt;)</b>',
                '',
                ...recentPublic.map(
                  (t) =>
                    `• <b>#${t.id}</b> — ${escapeHtml(t.title)} <i>(${escapeHtml(t.artist)})</i> · ${formatDuration(t.durationSeconds)}`
                ),
                '',
                '<i>Run <code>/song &lt;id or title&gt;</code> to receive the audio track in chat.</i>',
              ].join('\n');
      } else {
        const track = await findPublicTrackByQuery(rawArgsText);
        if (!track) {
          replyText = `<b>Track Not Found</b>\nNo public track in the Music Library matched <code>${escapeHtml(rawArgsText)}</code>.`;
        } else if (track.sourceType === 'upload' && track.storageKey) {
          const safePath = resolveSafeMusicAudioPath(track.storageKey);
          if (safePath && fs.existsSync(safePath)) {
            const buf = await fs.promises.readFile(safePath);
            const ext = track.storageKey.split('.').pop() || 'mp3';
            const filename = `${track.title.replace(/[^a-zA-Z0-9._ -]/g, '_').slice(0, 60)}.${ext}`;
            const sentDoc = await sendTelegramDocumentBuffer({
              chatId,
              filename,
              mimeType: track.mimeType,
              content: buf,
              caption: `${track.title} — ${track.artist} (${formatDuration(track.durationSeconds)})`,
              replyToMessageId: replyToId,
            });
            if (sentDoc.ok) {
              alreadySentMessageId = sentDoc.messageId;
              await db.insert(musicPlaybackHistory).values({
                trackId: track.id,
                trackTitle: track.title,
                trackArtist: track.artist,
                sessionSource: 'telegram_song',
                telegramUserId: senderTgId,
                durationSeconds: track.durationSeconds,
              });
              await db
                .update(musicTracks)
                .set({ playCount: sql`${musicTracks.playCount} + 1` })
                .where(eq(musicTracks.id, track.id));
            } else {
              replyText = `<b>Unable to Send Audio File</b>\n${escapeHtml(sentDoc.error || 'Telegram rejected the file upload.')}`;
            }
          } else {
            replyText = `<b>Audio File Missing on Storage</b>\nTrack #${track.id} metadata exists, but the audio file is no longer present on disk.`;
          }
        } else if (track.externalUrl) {
          replyText = [
            `<b>${escapeHtml(track.title)}</b> — ${escapeHtml(track.artist)}`,
            `• Album: ${escapeHtml(track.album)} · Category: ${escapeHtml(track.category)}`,
            `• Duration: <b>${formatDuration(track.durationSeconds)}</b>`,
            `• Authorized Audio URL: ${escapeHtml(track.externalUrl)}`,
          ].join('\n');
          if (webUrl) {
            replyMarkup = {
              inline_keyboard: [[{ text: 'Listen in Web Music Studio', url: `${webUrl}/music` }]],
            };
          }
        } else {
          replyText = `<b>Track #${track.id} Has No Playable Source</b>`;
        }
      }
    } else {
      // Group-scoped Voice Chat commands
      if (!isGroupChat) {
        replyText = [
          `<b>/${escapeHtml(command)} Requires a Telegram Group Voice Chat</b>`,
          'Run this command inside a verified Telegram group or supergroup where the bot and voice assistant are added.',
          '',
          '<i>Tip: Use <code>/song &lt;title&gt;</code> in private chat, or open the Website Music Player for independent browser listening.</i>',
        ].join('\n');
        if (webUrl) {
          replyMarkup = {
            inline_keyboard: [[{ text: 'Open Website Music Player', url: `${webUrl}/music` }]],
          };
        }
      } else {
        const group = await ensureGroupRegistered(String(chatId));
        if (!group) {
          replyText =
            '<b>Group Not Verified Yet</b>\nAdd this bot to the group as Administrator and run <code>/addgroup</code> first.';
        } else {
          const perm = await verifyMusicControlPermission({
            groupId: group.id,
            chatId,
            userId: message.from?.id,
            username: message.from?.username,
          });

          if (!perm.allowed && command !== 'queue' && command !== 'nowplaying') {
            replyText = `<b>Permission Required</b>\n${escapeHtml(perm.reason || 'Not authorized.')}`;
          } else {
            switch (command) {
              case 'play': {
                const effectiveQuery =
                  rawArgsText.trim() ||
                  message.reply_to_message?.text?.trim() ||
                  message.reply_to_message?.caption?.trim() ||
                  '';

                if (!effectiveQuery) {
                  replyText = [
                    '<b>Usage:</b>',
                    '• <code>/play &lt;track_id&gt;</code> — Play an uploaded track from the Music Library',
                    '• <code>/play &lt;song title&gt;</code> — Search and play from the public Music Library',
                    '• <code>/play &lt;https_audio_url&gt;</code> — Stream an authorized public HTTPS audio URL',
                    '• Or reply to a message containing a track title/URL with <code>/play</code>.',
                  ].join('\n');
                  break;
                }

                const settings = await getOrCreateMusicGroupSettings(group.id);
                let resolvedTrackId: number | null = null;
                let title = '';
                let artist = 'Unknown Artist';
                let sourceType: 'upload' | 'url' = 'upload';
                let sourceRef = '';
                let durationSeconds = 0;

                if (/^https?:\/\//i.test(effectiveQuery)) {
                  if (!settings.allowExternalUrls) {
                    replyText =
                      '<b>External Audio URLs Disabled</b>\nGroup administrators have restricted playback to uploaded Music Library tracks only.';
                    break;
                  }
                  const checked = validateAuthorizedAudioUrl(effectiveQuery);
                  if (!checked.ok) {
                    replyText = `<b>Invalid Audio URL</b>\n${escapeHtml(checked.error)}`;
                    break;
                  }
                  sourceType = 'url';
                  sourceRef = checked.url;
                  try {
                    const u = new URL(checked.url);
                    const lastSeg = decodeURIComponent(u.pathname.split('/').pop() || 'Authorized Stream');
                    title = lastSeg.replace(/\.[a-z0-9]{2,5}$/i, '').slice(0, 120) || 'Authorized Audio Stream';
                  } catch {
                    title = 'Authorized Audio Stream';
                  }
                  artist = 'Authorized External URL';
                } else {
                  const found = await findPublicTrackByQuery(effectiveQuery);
                  if (!found) {
                    replyText = `<b>Track Not Found in Music Library</b>\nNo public authorized song matched <code>${escapeHtml(effectiveQuery)}</code>.\nRun <code>/song</code> to browse available library tracks, upload in Website Music Studio, or pass an authorized public <code>https://</code> audio URL.`;
                    break;
                  }
                  resolvedTrackId = found.id;
                  title = found.title;
                  artist = found.artist;
                  durationSeconds = found.durationSeconds;
                  if (found.sourceType === 'url' && found.externalUrl) {
                    sourceType = 'url';
                    sourceRef = found.externalUrl;
                  } else if (found.storageKey) {
                    sourceType = 'upload';
                    sourceRef = found.storageKey;
                  } else {
                    replyText = `<b>Track #${found.id} Has No Playable File</b>`;
                    break;
                  }
                }

                const result = await enqueueVoiceTrack({
                  groupId: group.id,
                  telegramChatId: String(chatId),
                  trackId: resolvedTrackId,
                  title,
                  artist,
                  sourceType,
                  sourceRef,
                  durationSeconds,
                  requestedByTelegramUserId: senderTgId,
                  requestedByName: senderName,
                });

                const queuedCountRows = await db
                  .select({ cnt: sql<number>`count(*)::int` })
                  .from(musicQueueItems)
                  .where(and(eq(musicQueueItems.groupId, group.id), eq(musicQueueItems.status, 'queued')));
                const queuedCount = queuedCountRows[0]?.cnt ?? 0;

                if (result.ok && result.queuedOnly) {
                  replyText = [
                    '<b>Added to Voice Chat Queue</b>',
                    `• Track: <b>${escapeHtml(title)}</b> — ${escapeHtml(artist)}`,
                    `• Queue Position: <b>#${result.queueItem.position}</b> (${queuedCount} pending)`,
                    `• Requested By: ${escapeHtml(senderName)}`,
                  ].join('\n');
                  replyMarkup = buildNowPlayingKeyboard(group.id, result.session);
                } else if (result.ok) {
                  replyText = [
                    '<b>Live Telegram Voice Chat Playback Started</b>',
                    '',
                    `• Track: <b>${escapeHtml(title)}</b> — ${escapeHtml(artist)}`,
                    durationSeconds > 0 ? `• Duration: <b>${formatDuration(durationSeconds)}</b>` : null,
                    `• Volume: <b>${result.session.volume}%</b> · Requested By: ${escapeHtml(senderName)}`,
                  ]
                    .filter(Boolean)
                    .join('\n');
                  replyMarkup = buildNowPlayingKeyboard(group.id, result.session);
                } else {
                  replyText = [
                    '<b>Voice Chat Worker Offline — Playback Not Started</b>',
                    '',
                    `• Matched Track: <b>${escapeHtml(title)}</b> — ${escapeHtml(artist)}${resolvedTrackId ? ` (#${resolvedTrackId})` : ''}`,
                    '• Real Status: <b>Not Streaming (Queue Item Not Active)</b>',
                    `• Reason: ${escapeHtml(result.error || 'PyTgCalls voice worker is not connected.')}`,
                    '',
                    resolvedTrackId
                      ? `<i>Instant Alternative: Run <code>/song ${resolvedTrackId}</code> to receive this audio file in chat, or listen in the Website Music Studio.</i>`
                      : '<i>Deploy the included <code>voice-worker/</code> PyTgCalls container with <code>TG_API_ID</code>, <code>TG_API_HASH</code>, <code>TG_ASSISTANT_SESSION</code>, <code>MUSIC_WORKER_URL</code>, and <code>MUSIC_WORKER_SECRET</code> for live Telegram Voice Chat streaming.</i>',
                  ].join('\n');
                  if (webUrl) {
                    replyMarkup = {
                      inline_keyboard: [[{ text: 'Open Website Music Player', url: `${webUrl}/music` }]],
                    };
                  }
                }
                break;
              }

              case 'pause':
              case 'resume':
              case 'mute':
              case 'unmute':
              case 'replay':
              case 'shuffle': {
                const res = await controlVoiceSession({
                  groupId: group.id,
                  telegramChatId: String(chatId),
                  action: command,
                  actorTelegramId: senderTgId,
                });
                replyText = res.ok
                  ? `<b>Voice Player Updated</b>\n${escapeHtml(res.message)}`
                  : `<b>Voice Player Notice</b>\n${escapeHtml(res.message)}`;
                replyMarkup = buildNowPlayingKeyboard(group.id, res.session);
                break;
              }

              case 'stop':
              case 'end': {
                const res = await controlVoiceSession({
                  groupId: group.id,
                  telegramChatId: String(chatId),
                  action: 'stop',
                  actorTelegramId: senderTgId,
                });
                replyText = `<b>Voice Chat Session Ended</b>\n${escapeHtml(res.message)}`;
                break;
              }

              case 'skip': {
                const res = await advanceVoiceQueue({
                  groupId: group.id,
                  telegramChatId: String(chatId),
                  reason: 'skip',
                  actorTelegramId: senderTgId,
                });
                if (res.ok && res.ended) {
                  replyText = '<b>Skipped — Queue Empty</b>\nNo remaining tracks in queue. Assistant left the voice chat.';
                } else if (res.ok) {
                  replyText = `<b>Skipped to Next Track</b>\nNow Playing: <b>${escapeHtml(res.nextTrackTitle || 'Next Track')}</b>`;
                  replyMarkup = buildNowPlayingKeyboard(group.id, res.session);
                } else {
                  replyText = `<b>Skip Failed</b>\n${escapeHtml(res.error || 'Voice worker unavailable.')}`;
                }
                break;
              }

              case 'volume': {
                const vol = Number(args[0]);
                if (!args[0] || !Number.isFinite(vol)) {
                  const session = await getOrCreateVoiceSession(group.id, String(chatId));
                  replyText = `<b>Current Voice Volume:</b> <b>${session.volume}%</b>\nUsage: <code>/volume &lt;1-200&gt;</code>`;
                  break;
                }
                const res = await controlVoiceSession({
                  groupId: group.id,
                  telegramChatId: String(chatId),
                  action: 'volume',
                  value: vol,
                  actorTelegramId: senderTgId,
                });
                replyText = res.ok
                  ? `<b>Volume Updated</b>\n${escapeHtml(res.message)}`
                  : `<b>Volume Change Failed</b>\n${escapeHtml(res.message)}`;
                replyMarkup = buildNowPlayingKeyboard(group.id, res.session);
                break;
              }

              case 'seek': {
                const sec = parseSeekToSeconds(args[0]);
                if (sec === null) {
                  replyText = '<b>Usage:</b> <code>/seek &lt;seconds | mm:ss&gt;</code> (example: <code>/seek 1:30</code> or <code>/seek 90</code>)';
                  break;
                }
                const res = await controlVoiceSession({
                  groupId: group.id,
                  telegramChatId: String(chatId),
                  action: 'seek',
                  value: sec,
                  actorTelegramId: senderTgId,
                });
                replyText = res.ok
                  ? `<b>Seeked Playback</b>\n${escapeHtml(res.message)}`
                  : `<b>Seek Unavailable</b>\n${escapeHtml(res.message)}`;
                replyMarkup = buildNowPlayingKeyboard(group.id, res.session);
                break;
              }

              case 'loop': {
                const res = await controlVoiceSession({
                  groupId: group.id,
                  telegramChatId: String(chatId),
                  action: 'loop',
                  value: args[0],
                  actorTelegramId: senderTgId,
                });
                replyText = `<b>Loop Updated</b>\n${escapeHtml(res.message)}`;
                replyMarkup = buildNowPlayingKeyboard(group.id, res.session);
                break;
              }

              case 'nowplaying': {
                const [session, queuedRows] = await Promise.all([
                  getOrCreateVoiceSession(group.id, String(chatId)),
                  db
                    .select({ cnt: sql<number>`count(*)::int` })
                    .from(musicQueueItems)
                    .where(and(eq(musicQueueItems.groupId, group.id), eq(musicQueueItems.status, 'queued'))),
                ]);
                replyText = formatNowPlayingCard(group.title, session, queuedRows[0]?.cnt ?? 0);
                replyMarkup = buildNowPlayingKeyboard(group.id, session);
                break;
              }

              case 'queue': {
                const [session, queued] = await Promise.all([
                  getOrCreateVoiceSession(group.id, String(chatId)),
                  db
                    .select()
                    .from(musicQueueItems)
                    .where(and(eq(musicQueueItems.groupId, group.id), eq(musicQueueItems.status, 'queued')))
                    .orderBy(asc(musicQueueItems.position))
                    .limit(15),
                ]);
                const lines = [
                  `<b>Voice Chat Queue — ${escapeHtml(group.title)}</b>`,
                  '',
                  session.currentTitle
                    ? `<b>Now:</b> ${escapeHtml(session.currentTitle)} <i>(${session.status.toUpperCase()})</i>`
                    : '<b>Now:</b> <i>Idle</i>',
                  '',
                  queued.length === 0
                    ? '<i>Queue is empty. Use <code>/play &lt;song&gt;</code> to add tracks.</i>'
                    : queued
                        .map(
                          (q, i) =>
                            `${i + 1}. <b>${escapeHtml(q.title)}</b> — ${escapeHtml(q.artist)}${q.durationSeconds ? ` (${formatDuration(q.durationSeconds)})` : ''}`
                        )
                        .join('\n'),
                ];
                replyText = lines.join('\n');
                replyMarkup = buildNowPlayingKeyboard(group.id, session);
                break;
              }

              case 'clearqueue': {
                const removed = await db
                  .update(musicQueueItems)
                  .set({ status: 'removed' })
                  .where(and(eq(musicQueueItems.groupId, group.id), eq(musicQueueItems.status, 'queued')))
                  .returning({ id: musicQueueItems.id });
                await writeMusicLog({
                  event: 'vc_queue_cleared',
                  message: `Cleared ${removed.length} queued track(s)`,
                  groupId: group.id,
                  actorTelegramId: senderTgId,
                });
                replyText = `<b>Queue Cleared</b>\nRemoved <b>${removed.length}</b> pending track${removed.length === 1 ? '' : 's'} from this group's queue.`;
                break;
              }

              case 'remove': {
                const idx = Number(args[0]);
                if (!Number.isInteger(idx) || idx < 1) {
                  replyText = '<b>Usage:</b> <code>/remove &lt;queue_number&gt;</code> (run <code>/queue</code> first to see positions).';
                  break;
                }
                const queued = await db
                  .select()
                  .from(musicQueueItems)
                  .where(and(eq(musicQueueItems.groupId, group.id), eq(musicQueueItems.status, 'queued')))
                  .orderBy(asc(musicQueueItems.position));
                const target = queued[idx - 1];
                if (!target) {
                  replyText = `<b>Invalid Position</b>\nThere are only ${queued.length} queued track(s).`;
                  break;
                }
                await db
                  .update(musicQueueItems)
                  .set({ status: 'removed' })
                  .where(eq(musicQueueItems.id, target.id));
                replyText = `<b>Removed From Queue</b>\nRemoved #${idx}: <b>${escapeHtml(target.title)}</b>`;
                break;
              }

              case 'musicsettings': {
                const settings = await getOrCreateMusicGroupSettings(group.id);
                if (args.length >= 2) {
                  const isGrpAdmin =
                    adminCheck.authorized ||
                    (message.from?.id
                      ? (await isTelegramChatAdministrator(chatId, message.from.id)).isAdmin
                      : false);
                  if (!isGrpAdmin) {
                    replyText = '<b>Group Admin Required</b>\nOnly group administrators can modify music settings.';
                    break;
                  }
                  const key = args[0].toLowerCase();
                  const val = args[1].toLowerCase();
                  const patch: Parameters<typeof updateMusicGroupSettings>[1] = {};
                  if (key === 'enabled') patch.musicEnabled = val === 'on' || val === 'true';
                  else if (key === 'adminsonly') patch.adminsOnlyControl = val === 'on' || val === 'true';
                  else if (key === 'urls') patch.allowExternalUrls = val === 'on' || val === 'true';
                  else if (key === 'volume' && Number.isFinite(Number(val))) patch.defaultVolume = Number(val);
                  else if (key === 'maxvolume' && Number.isFinite(Number(val))) patch.maxVolume = Number(val);
                  else if (key === 'maxqueue' && Number.isFinite(Number(val))) patch.maxQueueSize = Number(val);
                  else {
                    replyText =
                      '<b>Unknown Setting</b>\nValid keys: <code>enabled</code>, <code>adminsonly</code>, <code>urls</code>, <code>volume</code>, <code>maxvolume</code>, <code>maxqueue</code>.';
                    break;
                  }
                  const updated = await updateMusicGroupSettings(group.id, patch);
                  replyText = [
                    `<b>Group Music Settings Saved — ${escapeHtml(group.title)}</b>`,
                    `• Music Enabled: <b>${updated.musicEnabled ? 'ON' : 'OFF'}</b>`,
                    `• Admins-Only Controls: <b>${updated.adminsOnlyControl ? 'ON' : 'OFF'}</b>`,
                    `• Allow External URLs: <b>${updated.allowExternalUrls ? 'ON' : 'OFF'}</b>`,
                    `• Default / Max Volume: <b>${updated.defaultVolume}% / ${updated.maxVolume}%</b>`,
                    `• Max Queue Size: <b>${updated.maxQueueSize}</b>`,
                  ].join('\n');
                  break;
                }

                replyText = [
                  `<b>Music Settings — ${escapeHtml(group.title)}</b>`,
                  '',
                  `• Music Enabled: <b>${settings.musicEnabled ? 'ON' : 'OFF'}</b>`,
                  `• Admins-Only Controls: <b>${settings.adminsOnlyControl ? 'ON' : 'OFF'}</b>`,
                  `• Allow External HTTPS URLs: <b>${settings.allowExternalUrls ? 'ON' : 'OFF'}</b>`,
                  `• Default Volume: <b>${settings.defaultVolume}%</b> (Max: <b>${settings.maxVolume}%</b>)`,
                  `• Max Queue Size: <b>${settings.maxQueueSize}</b> tracks`,
                  `• Auto-Leave Idle: <b>${settings.autoLeaveMinutes} min</b>`,
                  '',
                  '<i>Update: <code>/musicsettings adminsonly on</code> · <code>/musicsettings maxvolume 150</code></i>',
                ].join('\n');
                break;
              }
            }
          }
        }
      }
    }
  } catch (err) {
    console.error(`[Telegram Music Command Error] /${command} update_id=${updateId}:`, err);
    replyText = `<b>Music Command Error</b>\n${escapeHtml(err instanceof Error ? err.message : 'Unexpected server error.')}`;
  }

  let finalMessageId = alreadySentMessageId;
  if (!finalMessageId && replyText) {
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
        reason: `music_send_failed:${sent.error}`,
        command,
      };
    }
    finalMessageId = sent.messageId;
  }

  return {
    handled: true,
    reason: `music_command_replied:${command}`,
    command,
    replyMessageId: finalMessageId,
  };
}

export async function handleMusicAdminCommand(params: {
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

  const authCheck = await isAuthorizedTelegramAdmin(message.from?.id, message.from?.username);
  if (!authCheck.authorized) {
    await writeAuditLog({
      action: `telegram_music_admin_denied_${command}`,
      targetType: 'telegram_update',
      targetId: String(updateId),
      status: 'rejected',
      details: { command, telegramUserId: message.from?.id ?? null },
    });
    const denied = await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      replyToMessageId: replyToId,
      text: '<b>Administrator Privileges Required</b>\nThis music administration command is restricted to authorized KRISH GROUP RANKING PRO administrators.',
    });
    return {
      handled: denied.ok,
      failed: !denied.ok,
      reason: 'unauthorized_music_admin',
      command,
      replyMessageId: denied.ok ? denied.messageId : undefined,
    };
  }

  let replyText = '';
  let replyMarkup: Record<string, unknown> | undefined;

  try {
    switch (command) {
      case 'musicadmin': {
        const [worker, maintenance, [trk], [pl], [activeVc]] = await Promise.all([
          checkVoiceWorkerHealth(),
          getMusicMaintenanceMode(),
          db.select({ cnt: sql<number>`count(*)::int` }).from(musicTracks).where(eq(musicTracks.isActive, true)),
          db.select({ cnt: sql<number>`count(*)::int` }).from(musicPlaylists),
          db
            .select({ cnt: sql<number>`count(*)::int` })
            .from(musicVoiceSessions)
            .where(sql`${musicVoiceSessions.status} IN ('playing', 'paused')`),
        ]);
        replyText = [
          '<b>KRISH GROUP RANKING PRO — Music Admin Console</b>',
          '',
          `• Voice Worker: <b>${worker.ready ? 'ONLINE (PyTgCalls)' : 'OFFLINE'}</b>`,
          `• Music Maintenance: <b>${maintenance.enabled ? 'ENABLED' : 'OFF'}</b>`,
          `• Library Tracks: <b>${trk?.cnt ?? 0}</b> · Playlists: <b>${pl?.cnt ?? 0}</b> · Active VCs: <b>${activeVc?.cnt ?? 0}</b>`,
          '',
          '<b>Admin Music Commands:</b>',
          '<code>/musicstats</code> · <code>/musiclibrary</code> · <code>/addsong</code> · <code>/editsong</code> · <code>/deletesong</code>',
          '<code>/musicbroadcast</code> · <code>/musiclogs</code> · <code>/musicusers</code> · <code>/musicgroups</code> · <code>/musicmaintenance</code>',
        ].join('\n');
        break;
      }

      case 'musicstats': {
        const [[trkStats], [plCnt], [histCnt], [vcActive], worker] = await Promise.all([
          db
            .select({
              totalTracks: sql<number>`count(*)::int`,
              totalBytes: sql<number>`coalesce(sum(${musicTracks.fileSizeBytes}), 0)::bigint`,
              totalPlays: sql<number>`coalesce(sum(${musicTracks.playCount}), 0)::int`,
            })
            .from(musicTracks)
            .where(eq(musicTracks.isActive, true)),
          db.select({ cnt: sql<number>`count(*)::int` }).from(musicPlaylists),
          db.select({ cnt: sql<number>`count(*)::int` }).from(musicPlaybackHistory),
          db
            .select({ cnt: sql<number>`count(*)::int` })
            .from(musicVoiceSessions)
            .where(sql`${musicVoiceSessions.status} IN ('playing', 'paused')`),
          checkVoiceWorkerHealth(),
        ]);
        replyText = [
          '<b>Music System Real-Time Statistics</b>',
          '',
          `• Total Tracks: <b>${trkStats?.totalTracks ?? 0}</b>`,
          `• Total Playlists: <b>${plCnt?.cnt ?? 0}</b>`,
          `• Total Plays Recorded: <b>${(trkStats?.totalPlays ?? 0).toLocaleString()}</b> (${(histCnt?.cnt ?? 0).toLocaleString()} history entries)`,
          `• Active Voice Chat Sessions: <b>${vcActive?.cnt ?? 0}</b>`,
          `• Audio Storage Used: <b>${formatBytes(Number(trkStats?.totalBytes ?? 0))}</b>`,
          `• Voice Worker Engine: <b>${worker.ready ? `${worker.engine} (Online, ${worker.activeChats} live calls)` : 'Offline'}</b>`,
        ].join('\n');
        break;
      }

      case 'addsong': {
        // Format: /addsong <https_url> | <Title> | <Artist> | <Category>
        const parts = rawArgsText.split('|').map((s) => s.trim());
        const urlCandidate = parts[0] || '';
        const title = parts[1] || '';
        const artist = parts[2] || 'Unknown Artist';
        const category = parts[3] || 'General';
        if (!urlCandidate || !title) {
          replyText =
            '<b>Usage:</b> <code>/addsong &lt;https_audio_url&gt; | &lt;Title&gt; | [Artist] | [Category]</code>\nOnly add audio URLs that you own or are authorized to stream.';
          break;
        }
        const checked = validateAuthorizedAudioUrl(urlCandidate);
        if (!checked.ok) {
          replyText = `<b>Invalid Audio URL</b>\n${escapeHtml(checked.error)}`;
          break;
        }
        const [inserted] = await db
          .insert(musicTracks)
          .values({
            title: title.slice(0, 140),
            artist: artist.slice(0, 100),
            album: 'Single',
            category: category.slice(0, 50),
            sourceType: 'url',
            storageBackend: 'external_url',
            externalUrl: checked.url,
            visibility: 'public',
            copyrightConfirmed: true,
            ownerUid: authCheck.profileUid,
            ownerTelegramId: message.from?.id ? String(message.from.id) : null,
          })
          .returning();
        await writeMusicLog({
          event: 'admin_track_added',
          message: `Added authorized URL track #${inserted.id}: ${inserted.title}`,
          trackId: inserted.id,
          actorUid: authCheck.profileUid,
          actorTelegramId: message.from?.id ? String(message.from.id) : null,
        });
        replyText = `<b>Song Added to Music Library</b>\n• Track ID: <b>#${inserted.id}</b>\n• Title: <b>${escapeHtml(inserted.title)}</b> — ${escapeHtml(inserted.artist)}\n• Category: ${escapeHtml(inserted.category)}`;
        break;
      }

      case 'editsong': {
        // Format: /editsong <id> | <title> | [artist] | [category]
        const parts = rawArgsText.split('|').map((s) => s.trim());
        const trackId = Number(parts[0]);
        if (!Number.isInteger(trackId) || trackId <= 0 || parts.length < 2) {
          replyText =
            '<b>Usage:</b> <code>/editsong &lt;track_id&gt; | &lt;New Title&gt; | [New Artist] | [New Category]</code>';
          break;
        }
        const patch: Record<string, unknown> = { updatedAt: new Date() };
        if (parts[1]) patch.title = parts[1].slice(0, 140);
        if (parts[2]) patch.artist = parts[2].slice(0, 100);
        if (parts[3]) patch.category = parts[3].slice(0, 50);

        const [updated] = await db
          .update(musicTracks)
          .set(patch)
          .where(eq(musicTracks.id, trackId))
          .returning();
        if (!updated) {
          replyText = `<b>Track #${trackId} Not Found</b>`;
          break;
        }
        replyText = `<b>Track #${updated.id} Updated</b>\n• Title: <b>${escapeHtml(updated.title)}</b>\n• Artist: ${escapeHtml(updated.artist)} · Category: ${escapeHtml(updated.category)}`;
        break;
      }

      case 'deletesong': {
        const trackId = Number(args[0]);
        if (!Number.isInteger(trackId) || trackId <= 0) {
          replyText = '<b>Usage:</b> <code>/deletesong &lt;track_id&gt;</code>';
          break;
        }
        const [deleted] = await db
          .delete(musicTracks)
          .where(eq(musicTracks.id, trackId))
          .returning();
        if (!deleted) {
          replyText = `<b>Track #${trackId} Not Found</b>`;
          break;
        }
        await deleteStoredMusicFiles({
          storageKey: deleted.storageKey,
          coverStorageKey: deleted.coverStorageKey,
        });
        await writeMusicLog({
          event: 'admin_track_deleted',
          message: `Deleted track #${deleted.id}: ${deleted.title}`,
          actorUid: authCheck.profileUid,
          actorTelegramId: message.from?.id ? String(message.from.id) : null,
        });
        replyText = `<b>Track Deleted Permanently</b>\nRemoved #${deleted.id} — <b>${escapeHtml(deleted.title)}</b> and cleaned up stored files.`;
        break;
      }

      case 'musiclibrary': {
        const rows = await db
          .select()
          .from(musicTracks)
          .where(eq(musicTracks.isActive, true))
          .orderBy(desc(musicTracks.createdAt))
          .limit(20);
        replyText =
          rows.length === 0
            ? '<b>Music Library Empty</b>\nNo tracks uploaded or added yet.'
            : [
                `<b>Music Library (Latest ${rows.length} Tracks)</b>`,
                '',
                ...rows.map(
                  (t) =>
                    `• <b>#${t.id}</b> ${escapeHtml(t.title)} — ${escapeHtml(t.artist)} [${escapeHtml(t.visibility)}] · ${t.playCount} plays`
                ),
              ].join('\n');
        break;
      }

      case 'musicbroadcast': {
        const trackId = Number(args[0]);
        const note = args.slice(1).join(' ').trim();
        if (!Number.isInteger(trackId) || trackId <= 0) {
          replyText =
            '<b>Usage:</b> <code>/musicbroadcast &lt;track_id&gt; [announcement note]</code>\nCreates an interactive confirmation-protected broadcast announcing a Music Library track to verified groups.';
          break;
        }
        const rows = await db
          .select()
          .from(musicTracks)
          .where(and(eq(musicTracks.id, trackId), eq(musicTracks.isActive, true)))
          .limit(1);
        const track = rows[0];
        if (!track) {
          replyText = `<b>Track #${trackId} Not Found</b>`;
          break;
        }
        const webUrl = getPublicWebsiteUrl();
        const textBody = [
          `<b>Featured Music Release — ${escapeHtml(track.title)}</b>`,
          `Artist: <b>${escapeHtml(track.artist)}</b> · Album: ${escapeHtml(track.album)}`,
          note ? `\n${escapeHtml(note)}` : '',
          `\nRun <code>/play ${track.id}</code> in your group or <code>/song ${track.id}</code> to listen.`,
        ]
          .filter(Boolean)
          .join('\n');

        const created = await createBroadcastJob({
          title: `Music Announcement: ${track.title}`,
          targetType: 'group',
          selectionMode: 'all',
          messageType: 'text',
          textContent: textBody,
          inlineButtons: webUrl
            ? [[{ text: 'Listen in Web Music Studio', url: `${webUrl}/music` }]]
            : undefined,
          dryRun: false,
          createdByUid: authCheck.profileUid,
          createdByTelegramId: message.from?.id ? String(message.from.id) : null,
          source: 'telegram',
        });

        if (!created.ok) {
          replyText = `<b>Music Broadcast Rejected</b>\n${escapeHtml(created.error)}`;
          break;
        }

        replyText = [
          `<b>Music Broadcast Draft #${created.job.id} Ready</b>`,
          `• Track: <b>${escapeHtml(track.title)}</b> (#${track.id})`,
          `• Targets: <b>${created.job.totalRecipients}</b> verified group(s)`,
          '',
          '<i>Confirm below to deliver.</i>',
        ].join('\n');
        replyMarkup = {
          inline_keyboard: [
            [
              { text: 'Confirm & Send Now', callback_data: `bc:confirm:${created.job.id}` },
              { text: 'Cancel Draft', callback_data: `bc:cancel:${created.job.id}` },
            ],
          ],
        };
        break;
      }

      case 'musiclogs': {
        const logs = await db
          .select()
          .from(musicLogs)
          .orderBy(desc(musicLogs.createdAt))
          .limit(15);
        replyText =
          logs.length === 0
            ? '<b>No Music System Logs Yet</b>'
            : [
                '<b>Recent Music System Logs</b>',
                '',
                ...logs.map(
                  (l) =>
                    `• [${escapeHtml(l.level.toUpperCase())}] <code>${escapeHtml(l.event)}</code> — ${escapeHtml(l.message.slice(0, 120))}`
                ),
              ].join('\n');
        break;
      }

      case 'musicusers': {
        const topListeners = await db
          .select({
            userUid: musicPlaybackHistory.userUid,
            telegramUserId: musicPlaybackHistory.telegramUserId,
            plays: sql<number>`count(*)::int`,
          })
          .from(musicPlaybackHistory)
          .groupBy(musicPlaybackHistory.userUid, musicPlaybackHistory.telegramUserId)
          .orderBy(desc(sql`count(*)`))
          .limit(12);
        replyText =
          topListeners.length === 0
            ? '<b>No Music Listener Activity Yet</b>'
            : [
                '<b>Top Active Music Users</b>',
                '',
                ...topListeners.map(
                  (u, i) =>
                    `${i + 1}. ${u.telegramUserId ? `TG <code>${escapeHtml(u.telegramUserId)}</code>` : u.userUid ? `UID <code>${escapeHtml(u.userUid.slice(0, 14))}</code>` : 'Guest'} — <b>${u.plays}</b> play(s)`
                ),
              ].join('\n');
        break;
      }

      case 'musicgroups': {
        const sessions = await listActiveVoiceSessionsWithGroups();
        replyText =
          sessions.length === 0
            ? '<b>No Group Voice Chat Sessions Recorded Yet</b>'
            : [
                '<b>Group Music Voice Sessions</b>',
                '',
                ...sessions.slice(0, 15).map(
                  (s) =>
                    `• <b>${escapeHtml(s.groupTitle)}</b> — <b>${escapeHtml(s.status.toUpperCase())}</b>${s.currentTitle ? ` · ${escapeHtml(s.currentTitle)}` : ''} (Vol ${s.volume}%)`
                ),
              ].join('\n');
        break;
      }

      case 'musicmaintenance': {
        const sub = (args[0] || '').toLowerCase();
        if (sub === 'on' || sub === 'off') {
          const msg = args.slice(1).join(' ').trim();
          const state = await setMusicMaintenanceMode({
            enabled: sub === 'on',
            message: msg,
            updatedByUid: authCheck.profileUid,
          });
          await writeMusicLog({
            level: 'warn',
            event: 'music_maintenance_toggled',
            message: `Music maintenance turned ${state.enabled ? 'ON' : 'OFF'}`,
            actorUid: authCheck.profileUid,
            actorTelegramId: message.from?.id ? String(message.from.id) : null,
          });
          replyText = `<b>Music Maintenance ${state.enabled ? 'ENABLED' : 'DISABLED'}</b>${state.message ? `\nNotice: ${escapeHtml(state.message)}` : ''}`;
        } else {
          const current = await getMusicMaintenanceMode();
          replyText = [
            `<b>Music Maintenance Status:</b> <b>${current.enabled ? 'ENABLED' : 'OFF'}</b>`,
            current.message ? `Notice: ${escapeHtml(current.message)}` : '',
            'Usage: <code>/musicmaintenance on [reason]</code> or <code>/musicmaintenance off</code>',
          ]
            .filter(Boolean)
            .join('\n');
        }
        break;
      }
    }
  } catch (err) {
    console.error(`[Telegram Music Admin Error] /${command}:`, err);
    replyText = `<b>Music Admin Error</b>\n${escapeHtml(err instanceof Error ? err.message : 'Unexpected server error.')}`;
  }

  const sent = await sendTelegramMessage({
    chatId,
    text: replyText,
    parseMode: 'HTML',
    replyToMessageId: replyToId,
    replyMarkup,
  });

  await writeAuditLog({
    actorUid: authCheck.profileUid,
    actorEmail: authCheck.profileEmail,
    action: `telegram_music_admin_${command}`,
    targetType: 'telegram_update',
    targetId: String(updateId),
    status: sent.ok ? 'success' : 'error',
    details: { command, chatId: String(chatId) },
  });

  return {
    handled: sent.ok,
    failed: !sent.ok,
    reason: `music_admin_replied:${command}`,
    command,
    replyMessageId: sent.ok ? sent.messageId : undefined,
  };
}

export async function handleMusicCallbackQuery(
  query: TelegramCallbackQuery
): Promise<{ handled: boolean; failed?: boolean; reason: string }> {
  const parsed = parseMusicCallbackData(query.data || '');
  if (!parsed.valid || !parsed.action || !parsed.groupId) {
    return { handled: false, reason: 'not_a_music_callback' };
  }

  const groupRows = await db
    .select()
    .from(groups)
    .where(eq(groups.id, parsed.groupId))
    .limit(1);
  const group = groupRows[0];
  if (!group) {
    await answerTelegramCallbackQuery(query.id, 'Group not found.', true);
    return { handled: true, reason: 'music_callback_group_missing' };
  }

  const perm = await verifyMusicControlPermission({
    groupId: group.id,
    chatId: Number(group.telegramChatId),
    userId: query.from?.id,
    username: query.from?.username,
  });

  if (!perm.allowed && parsed.action !== 'queue') {
    await answerTelegramCallbackQuery(query.id, perm.reason || 'Permission denied.', true);
    return { handled: true, reason: 'music_callback_unauthorized' };
  }

  const actorTgId = query.from?.id ? String(query.from.id) : null;

  if (parsed.action === 'queue') {
    const queued = await db
      .select()
      .from(musicQueueItems)
      .where(and(eq(musicQueueItems.groupId, group.id), eq(musicQueueItems.status, 'queued')))
      .orderBy(asc(musicQueueItems.position))
      .limit(8);
    const preview =
      queued.length === 0
        ? 'Queue is empty.'
        : queued.map((q, i) => `${i + 1}. ${q.title}`).join('\n').slice(0, 190);
    await answerTelegramCallbackQuery(query.id, preview, true);
    return { handled: true, reason: 'music_callback_queue' };
  }

  if (parsed.action === 'skip') {
    const res = await advanceVoiceQueue({
      groupId: group.id,
      telegramChatId: group.telegramChatId,
      reason: 'skip',
      actorTelegramId: actorTgId,
    });
    await answerTelegramCallbackQuery(
      query.id,
      res.ok
        ? res.ended
          ? 'Queue ended.'
          : `Skipped to: ${res.nextTrackTitle || 'next track'}`
        : res.error || 'Voice worker offline.',
      !res.ok
    );
    return { handled: true, reason: 'music_callback_skip' };
  }

  if (parsed.action === 'vol_up' || parsed.action === 'vol_down') {
    const session = await getOrCreateVoiceSession(group.id, group.telegramChatId);
    const delta = parsed.action === 'vol_up' ? 15 : -15;
    const nextVol = Math.max(5, Math.min(200, session.volume + delta));
    const res = await controlVoiceSession({
      groupId: group.id,
      telegramChatId: group.telegramChatId,
      action: 'volume',
      value: nextVol,
      actorTelegramId: actorTgId,
    });
    await answerTelegramCallbackQuery(query.id, res.message.slice(0, 190), !res.ok);
    return { handled: true, reason: `music_callback_${parsed.action}` };
  }

  const res = await controlVoiceSession({
    groupId: group.id,
    telegramChatId: group.telegramChatId,
    action: parsed.action as
      | 'pause'
      | 'resume'
      | 'stop'
      | 'mute'
      | 'unmute'
      | 'replay'
      | 'shuffle'
      | 'loop',
    actorTelegramId: actorTgId,
  });

  await answerTelegramCallbackQuery(query.id, res.message.slice(0, 190), !res.ok);

  return { handled: true, reason: `music_callback_${parsed.action}` };
}
