/**
 * KRISH GROUP RANKING PRO — Music Studio & Voice Chat Controller
 * Handles all /api/music/* endpoints for MusicPage.tsx and Telegram commands:
 * /play, /pause, /resume, /skip, /stop, /queue, /nowplaying, /volume,
 * /shuffle, /loop, /clearqueue, /remove, /musichelp, /song
 *
 * Truthful Voice Worker Integration:
 * - Connects to external PyTgCalls / NTgCalls worker if MUSIC_WORKER_URL is configured.
 * - Never fabricates live VC streaming if worker is offline or not configured.
 */

import crypto from 'crypto';
import fs from 'fs/promises';
import fsSync from 'fs';
import path from 'path';
import express, { type Express } from 'express';
import { and, asc, desc, eq, ilike, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.ts';
import {
  groups,
  musicGroupSettings,
  musicLogs,
  musicPlaybackHistory,
  musicPlaylists,
  musicPlaylistTracks,
  musicQueueItems,
  musicTracks,
  musicVoiceSessions,
} from '../db/schema.ts';
import { requireAdmin, requireAuth, type AuthRequest } from '../middleware/auth.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import { formatBotCard, formatDurationCompact } from './bot-reply-formatter.ts';
import { isAuthorizedTelegramAdmin } from './broadcast.ts';
import type { BroadcastCommandMessage } from './broadcast-commands.ts';
import { getMaintenanceMode, setMaintenanceMode } from './platform.ts';
import { getTelegramPollerStatus } from './telegram-poller.ts';
import {
  getIntegrationStatus,
  isPublicHttpsUrl,
  isTelegramChatAdministrator,
  sendTelegramAudio,
} from './telegram.ts';

export const MUSIC_COMMAND_NAMES = new Set<string>([
  'play',
  'pause',
  'resume',
  'skip',
  'stop',
  'queue',
  'nowplaying',
  'volume',
  'shuffle',
  'loop',
  'clearqueue',
  'remove',
  'musichelp',
  'song',
]);

const MUSIC_AUDIO_ROOT = path.resolve(process.cwd(), '.data', 'media', 'music', 'audio');
const MUSIC_COVER_ROOT = path.resolve(process.cwd(), '.data', 'media', 'music', 'covers');

const ALLOWED_AUDIO_MIMES: Record<string, string> = {
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/wav': 'wav',
  'audio/ogg': 'ogg',
  'audio/mp4': 'm4a',
  'audio/aac': 'aac',
  'audio/flac': 'flac',
  'audio/webm': 'webm',
};

const ALLOWED_COVER_MIMES: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

function resolveConfinedPath(rootDir: string, storageKey: string): string | null {
  const safeBase = path.basename(storageKey);
  if (!safeBase || safeBase !== storageKey) return null;
  const full = path.resolve(rootDir, safeBase);
  if (!full.startsWith(rootDir + path.sep)) return null;
  return full;
}

async function writeMusicLog(params: {
  level?: 'info' | 'warn' | 'error';
  event: string;
  message: string;
  groupId?: number | null;
  trackId?: number | null;
  actorUid?: string | null;
  actorTelegramId?: string | null;
  details?: Record<string, unknown>;
}) {
  try {
    await db.insert(musicLogs).values({
      level: params.level || 'info',
      event: params.event,
      message: params.message,
      groupId: params.groupId ?? null,
      trackId: params.trackId ?? null,
      actorUid: params.actorUid ?? null,
      actorTelegramId: params.actorTelegramId ?? null,
      details: params.details ?? null,
    });
  } catch {
    // Non-blocking audit log
  }
}

export async function probeVoiceWorkerHealth() {
  const workerUrl = process.env.MUSIC_WORKER_URL?.trim() || '';
  const workerSecret = process.env.MUSIC_WORKER_SECRET?.trim() || '';
  const mtprotoConfigured = Boolean(
    process.env.TELEGRAM_API_ID?.trim() &&
      process.env.TELEGRAM_API_HASH?.trim() &&
      process.env.PYROGRAM_SESSION_STRING?.trim()
  );

  const recentLogRows = await db
    .select()
    .from(musicLogs)
    .where(eq(musicLogs.level, 'error'))
    .orderBy(desc(musicLogs.createdAt))
    .limit(5)
    .catch(() => []);

  const recentErrors = recentLogRows.map((l) => ({
    timestamp: l.createdAt.toISOString(),
    event: l.event,
    chatId: l.groupId ? String(l.groupId) : null,
    message: l.message,
  }));

  if (!workerUrl) {
    return {
      configured: false,
      reachable: false,
      ready: false,
      assistantAuthorized: mtprotoConfigured,
      assistantUsername: null as string | null,
      ffmpegAvailable: false,
      workerStatus: 'not_configured' as const,
      engine: 'Pyrogram + PyTgCalls / NTgCalls',
      workerUrlConfigured: false,
      workerSecretConfigured: Boolean(workerSecret),
      mtprotoCredentialsConfigured: mtprotoConfigured,
      activeChats: 0,
      uptimeSeconds: 0,
      reason:
        'MUSIC_WORKER_URL is not configured. Web Music Studio and per-group queues run locally in PostgreSQL; attach a PyTgCalls voice worker URL to stream live audio into Telegram group Voice Chats.',
      recentErrors,
      deploymentStates: {
        musicBackend: 'Connected' as const,
        voiceWorkerCode: 'Implemented' as const,
        voiceWorkerService: 'Pending' as const,
        assistantAuthorization: mtprotoConfigured ? ('Deployed' as const) : ('Pending' as const),
        liveVoiceStreaming: 'Pending' as const,
      },
      checkedAt: new Date().toISOString(),
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3500);
  try {
    const resp = await fetch(`${workerUrl.replace(/\/+$/, '')}/health`, {
      headers: workerSecret ? { Authorization: `Bearer ${workerSecret}` } : {},
      signal: controller.signal,
    });
    if (!resp.ok) {
      return {
        configured: true,
        reachable: false,
        ready: false,
        assistantAuthorized: false,
        assistantUsername: null,
        ffmpegAvailable: false,
        workerStatus: 'error' as const,
        engine: 'Pyrogram + PyTgCalls / NTgCalls',
        workerUrlConfigured: true,
        workerSecretConfigured: Boolean(workerSecret),
        mtprotoCredentialsConfigured: mtprotoConfigured,
        activeChats: 0,
        uptimeSeconds: 0,
        reason: `Voice worker responded HTTP ${resp.status}.`,
        recentErrors,
        deploymentStates: {
          musicBackend: 'Connected' as const,
          voiceWorkerCode: 'Deployed' as const,
          voiceWorkerService: 'Pending' as const,
          assistantAuthorization: 'Pending' as const,
          liveVoiceStreaming: 'Pending' as const,
        },
        checkedAt: new Date().toISOString(),
      };
    }

    const data = (await resp.json()) as {
      ready?: boolean;
      assistantAuthorized?: boolean;
      assistantUsername?: string | null;
      ffmpegAvailable?: boolean;
      activeChats?: number;
      uptimeSeconds?: number;
    };

    const ready = Boolean(data.ready);
    const assistantAuth = Boolean(data.assistantAuthorized);

    return {
      configured: true,
      reachable: true,
      ready,
      assistantAuthorized: assistantAuth,
      assistantUsername: data.assistantUsername ?? null,
      ffmpegAvailable: Boolean(data.ffmpegAvailable),
      workerStatus: ready
        ? ('connected' as const)
        : assistantAuth
        ? ('error' as const)
        : ('pending_authorization' as const),
      engine: 'Pyrogram + PyTgCalls / NTgCalls',
      workerUrlConfigured: true,
      workerSecretConfigured: Boolean(workerSecret),
      mtprotoCredentialsConfigured: mtprotoConfigured || assistantAuth,
      activeChats: Number(data.activeChats ?? 0),
      uptimeSeconds: Number(data.uptimeSeconds ?? 0),
      reason: ready
        ? 'External PyTgCalls Voice Worker connected and ready for group Voice Chats.'
        : 'Voice Worker reachable but waiting for assistant Pyrogram authorization.',
      recentErrors,
      deploymentStates: {
        musicBackend: 'Connected' as const,
        voiceWorkerCode: 'Deployed' as const,
        voiceWorkerService: 'Connected' as const,
        assistantAuthorization: assistantAuth ? ('Connected' as const) : ('Pending' as const),
        liveVoiceStreaming: ready ? ('Connected' as const) : ('Pending' as const),
      },
      checkedAt: new Date().toISOString(),
    };
  } catch (err) {
    return {
      configured: true,
      reachable: false,
      ready: false,
      assistantAuthorized: false,
      assistantUsername: null,
      ffmpegAvailable: false,
      workerStatus: 'unreachable' as const,
      engine: 'Pyrogram + PyTgCalls / NTgCalls',
      workerUrlConfigured: true,
      workerSecretConfigured: Boolean(workerSecret),
      mtprotoCredentialsConfigured: mtprotoConfigured,
      activeChats: 0,
      uptimeSeconds: 0,
      reason: err instanceof Error ? err.message : 'Unable to reach external MUSIC_WORKER_URL.',
      recentErrors,
      deploymentStates: {
        musicBackend: 'Connected' as const,
        voiceWorkerCode: 'Deployed' as const,
        voiceWorkerService: 'Pending' as const,
        assistantAuthorization: 'Pending' as const,
        liveVoiceStreaming: 'Pending' as const,
      },
      checkedAt: new Date().toISOString(),
    };
  } finally {
    clearTimeout(timer);
  }
}

async function dispatchToVoiceWorker(params: {
  telegramChatId: string;
  action: string;
  streamUrl?: string | null;
  title?: string | null;
  volume?: number;
}): Promise<{ dispatched: boolean; workerLive: boolean; note?: string }> {
  const workerUrl = process.env.MUSIC_WORKER_URL?.trim();
  if (!workerUrl) {
    return {
      dispatched: false,
      workerLive: false,
      note: 'PyTgCalls worker (MUSIC_WORKER_URL) is not configured — queue/session state saved in PostgreSQL.',
    };
  }
  const workerSecret = process.env.MUSIC_WORKER_SECRET?.trim() || '';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const resp = await fetch(`${workerUrl.replace(/\/+$/, '')}/voice/control`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(workerSecret ? { Authorization: `Bearer ${workerSecret}` } : {}),
      },
      body: JSON.stringify({
        chatId: params.telegramChatId,
        action: params.action,
        streamUrl: params.streamUrl,
        title: params.title,
        volume: params.volume,
      }),
      signal: controller.signal,
    });
    if (!resp.ok) {
      const txt = await resp.text().catch(() => '');
      return {
        dispatched: false,
        workerLive: false,
        note: `Worker HTTP ${resp.status}: ${txt.slice(0, 120)}`,
      };
    }
    return { dispatched: true, workerLive: true };
  } catch (err) {
    return {
      dispatched: false,
      workerLive: false,
      note: err instanceof Error ? err.message : 'Voice worker request failed.',
    };
  } finally {
    clearTimeout(timer);
  }
}

async function getOrCreateMusicGroupSettings(groupId: number) {
  const [existing] = await db
    .select()
    .from(musicGroupSettings)
    .where(eq(musicGroupSettings.groupId, groupId))
    .limit(1);
  if (existing) return existing;

  const [created] = await db
    .insert(musicGroupSettings)
    .values({ groupId })
    .onConflictDoNothing()
    .returning();
  if (created) return created;

  const [fetched] = await db
    .select()
    .from(musicGroupSettings)
    .where(eq(musicGroupSettings.groupId, groupId))
    .limit(1);
  return fetched;
}

async function getOrCreateVoiceSession(group: typeof groups.$inferSelect) {
  const [existing] = await db
    .select()
    .from(musicVoiceSessions)
    .where(eq(musicVoiceSessions.groupId, group.id))
    .limit(1);
  if (existing) return existing;

  const [created] = await db
    .insert(musicVoiceSessions)
    .values({
      groupId: group.id,
      telegramChatId: group.telegramChatId,
      status: 'idle',
    })
    .onConflictDoNothing()
    .returning();
  if (created) return created;

  const [fetched] = await db
    .select()
    .from(musicVoiceSessions)
    .where(eq(musicVoiceSessions.groupId, group.id))
    .limit(1);
  return fetched;
}

export async function hasActiveVoiceMusicSession(telegramChatId: string): Promise<boolean> {
  try {
    const [session] = await db
      .select({ status: musicVoiceSessions.status })
      .from(musicVoiceSessions)
      .where(eq(musicVoiceSessions.telegramChatId, telegramChatId))
      .limit(1);
    return session?.status === 'playing' || session?.status === 'paused';
  } catch {
    return false;
  }
}

function toMusicTrackDto(
  t: typeof musicTracks.$inferSelect,
  viewerUid?: string | null,
  isAdmin = false
) {
  return {
    id: t.id,
    title: t.title,
    artist: t.artist,
    album: t.album,
    category: t.category,
    sourceType: t.sourceType,
    storageBackend: t.storageBackend,
    mimeType: t.mimeType,
    fileSizeBytes: t.fileSizeBytes,
    durationSeconds: t.durationSeconds,
    visibility: t.visibility,
    copyrightConfirmed: t.copyrightConfirmed,
    ownerUid: t.ownerUid,
    playCount: t.playCount,
    streamUrl:
      t.sourceType === 'upload' && t.storageKey
        ? `/api/music/audio/${t.id}`
        : t.externalUrl || '',
    coverUrl: t.coverStorageKey ? `/api/music/cover/${t.id}` : t.coverUrl,
    canManage: isAdmin || Boolean(viewerUid && t.ownerUid === viewerUid),
    createdAt: t.createdAt.toISOString(),
    updatedAt: t.updatedAt.toISOString(),
  };
}

async function executeGroupVoiceControl(params: {
  group: typeof groups.$inferSelect;
  action: string;
  trackId?: number;
  externalQuery?: string;
  value?: number | string;
  actorName: string;
  actorTelegramId?: string | null;
  actorUid?: string | null;
}): Promise<{
  ok: boolean;
  message: string;
  workerLive: boolean;
  session: typeof musicVoiceSessions.$inferSelect;
}> {
  const settings = await getOrCreateMusicGroupSettings(params.group.id);
  const session = await getOrCreateVoiceSession(params.group);
  const action = params.action.toLowerCase();

  if (!settings.musicEnabled && action !== 'stop' && action !== 'clear') {
    return {
      ok: false,
      workerLive: false,
      session,
      message: `Music controls are currently disabled for ${params.group.title}.`,
    };
  }

  if (action === 'play') {
    let track: typeof musicTracks.$inferSelect | null = null;
    if (params.trackId) {
      const [found] = await db
        .select()
        .from(musicTracks)
        .where(and(eq(musicTracks.id, params.trackId), eq(musicTracks.isActive, true)))
        .limit(1);
      track = found ?? null;
    } else if (params.externalQuery) {
      const q = params.externalQuery.trim();
      if (/^\d+$/.test(q)) {
        const [found] = await db
          .select()
          .from(musicTracks)
          .where(and(eq(musicTracks.id, Number(q)), eq(musicTracks.isActive, true)))
          .limit(1);
        track = found ?? null;
      } else {
        const [found] = await db
          .select()
          .from(musicTracks)
          .where(
            and(
              eq(musicTracks.isActive, true),
              eq(musicTracks.visibility, 'public'),
              or(ilike(musicTracks.title, `%${q}%`), ilike(musicTracks.artist, `%${q}%`))
            )
          )
          .orderBy(desc(musicTracks.playCount))
          .limit(1);
        track = found ?? null;
      }
    }

    let resolvedTitle = track?.title || params.externalQuery?.trim() || '';
    let resolvedArtist = track?.artist || 'External Stream';
    let resolvedRef = track
      ? track.sourceType === 'upload' && track.storageKey
        ? `/api/music/audio/${track.id}`
        : track.externalUrl || ''
      : '';
    let resolvedType = track?.sourceType || 'url';
    let resolvedDuration = track?.durationSeconds || 0;

    if (!track && params.externalQuery && /^https?:\/\//i.test(params.externalQuery.trim())) {
      const url = params.externalQuery.trim();
      if (!isPublicHttpsUrl(url)) {
        return {
          ok: false,
          workerLive: false,
          session,
          message: 'Only public HTTPS audio URLs are permitted.',
        };
      }
      if (!settings.allowExternalUrls) {
        return {
          ok: false,
          workerLive: false,
          session,
          message: 'External URLs are disabled in this group’s music settings.',
        };
      }
      if (/(?:youtube\.com|youtu\.be|spotify\.com|music\.apple\.com|soundcloud\.com)/i.test(url)) {
        return {
          ok: false,
          workerLive: false,
          session,
          message:
            'YouTube/Spotify/Apple Music/SoundCloud links cannot be streamed without a configured legal stream resolver in MUSIC_WORKER_URL. Select a track from the library or provide a direct HTTPS MP3/OGG stream.',
        };
      }
      resolvedRef = url;
      resolvedTitle = url.split('/').pop()?.slice(0, 64) || 'Direct HTTPS Stream';
    }

    if (!resolvedRef) {
      return {
        ok: false,
        workerLive: false,
        session,
        message: 'Track not found in Music Studio library. Upload a track or provide a direct HTTPS audio URL.',
      };
    }

    const [maxPosRow] = await db
      .select({ m: sql<number>`coalesce(max(${musicQueueItems.position}), 0)::int` })
      .from(musicQueueItems)
      .where(eq(musicQueueItems.groupId, params.group.id));

    const isCurrentlyPlaying = session.status === 'playing' || session.status === 'paused';

    const [queued] = await db
      .insert(musicQueueItems)
      .values({
        groupId: params.group.id,
        telegramChatId: params.group.telegramChatId,
        trackId: track?.id ?? null,
        title: resolvedTitle,
        artist: resolvedArtist,
        sourceType: resolvedType,
        sourceRef: resolvedRef,
        durationSeconds: resolvedDuration,
        position: (maxPosRow?.m ?? 0) + 1,
        requestedByTelegramUserId: params.actorTelegramId ?? null,
        requestedByName: params.actorName,
        status: isCurrentlyPlaying ? 'queued' : 'playing',
      })
      .returning();

    if (isCurrentlyPlaying) {
      return {
        ok: true,
        workerLive: Boolean(process.env.MUSIC_WORKER_URL?.trim()),
        session,
        message: `Added "${queued.title}" to queue at position #${queued.position}.`,
      };
    }

    const dispatch = await dispatchToVoiceWorker({
      telegramChatId: params.group.telegramChatId,
      action: 'play',
      streamUrl: resolvedRef,
      title: resolvedTitle,
      volume: session.volume,
    });

    const [updatedSession] = await db
      .update(musicVoiceSessions)
      .set({
        status: dispatch.workerLive ? 'playing' : 'worker_offline',
        currentTrackId: track?.id ?? null,
        currentTitle: resolvedTitle,
        currentArtist: resolvedArtist,
        currentSourceUrl: resolvedRef,
        currentDurationSeconds: resolvedDuration,
        startedByTelegramUserId: params.actorTelegramId ?? null,
        startedByName: params.actorName,
        lastError: dispatch.workerLive ? null : dispatch.note || 'Voice worker offline',
        startedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(musicVoiceSessions.id, session.id))
      .returning();

    if (track) {
      await db
        .update(musicTracks)
        .set({ playCount: sql`${musicTracks.playCount} + 1` })
        .where(eq(musicTracks.id, track.id));
    }

    await db.insert(musicPlaybackHistory).values({
      trackId: track?.id ?? null,
      trackTitle: resolvedTitle,
      trackArtist: resolvedArtist,
      sessionSource: dispatch.workerLive ? 'telegram_vc' : 'web',
      userUid: params.actorUid ?? null,
      telegramUserId: params.actorTelegramId ?? null,
      groupId: params.group.id,
      durationSeconds: resolvedDuration,
    });

    await writeMusicLog({
      level: dispatch.workerLive ? 'info' : 'warn',
      event: 'voice_play',
      message: dispatch.workerLive
        ? `Started Voice Chat playback: ${resolvedTitle}`
        : `Queued "${resolvedTitle}" (Voice worker offline: ${dispatch.note})`,
      groupId: params.group.id,
      trackId: track?.id ?? null,
      actorUid: params.actorUid,
      actorTelegramId: params.actorTelegramId,
    });

    return {
      ok: true,
      workerLive: dispatch.workerLive,
      session: updatedSession,
      message: dispatch.workerLive
        ? `Now playing "${resolvedTitle}" in ${params.group.title} Voice Chat.`
        : `Track "${resolvedTitle}" is active in queue, but PyTgCalls Voice Worker (MUSIC_WORKER_URL) is not connected — stream live audio in the Web Music Studio.`,
    };
  }

  if (action === 'pause' || action === 'resume') {
    const nextStatus = action === 'pause' ? 'paused' : 'playing';
    const dispatch = await dispatchToVoiceWorker({
      telegramChatId: params.group.telegramChatId,
      action,
    });
    const [updated] = await db
      .update(musicVoiceSessions)
      .set({
        status: session.status === 'worker_offline' && !dispatch.workerLive ? 'worker_offline' : nextStatus,
        updatedAt: new Date(),
      })
      .where(eq(musicVoiceSessions.id, session.id))
      .returning();
    return {
      ok: true,
      workerLive: dispatch.workerLive,
      session: updated,
      message:
        action === 'pause'
          ? `Paused playback state for ${params.group.title}.`
          : `Resumed playback state for ${params.group.title}.`,
    };
  }

  if (action === 'skip') {
    // Mark current playing item as skipped
    await db
      .update(musicQueueItems)
      .set({ status: 'skipped' })
      .where(and(eq(musicQueueItems.groupId, params.group.id), eq(musicQueueItems.status, 'playing')));

    const pending = await db
      .select()
      .from(musicQueueItems)
      .where(and(eq(musicQueueItems.groupId, params.group.id), eq(musicQueueItems.status, 'queued')))
      .orderBy(asc(musicQueueItems.position))
      .limit(25);

    const nextItem =
      pending.length > 0
        ? session.isShuffled
          ? pending[Math.floor(Math.random() * pending.length)]
          : pending[0]
        : null;

    if (!nextItem) {
      await dispatchToVoiceWorker({ telegramChatId: params.group.telegramChatId, action: 'stop' });
      const [stopped] = await db
        .update(musicVoiceSessions)
        .set({
          status: 'stopped',
          currentTrackId: null,
          currentTitle: null,
          currentArtist: null,
          currentSourceUrl: null,
          updatedAt: new Date(),
        })
        .where(eq(musicVoiceSessions.id, session.id))
        .returning();
      return {
        ok: true,
        workerLive: false,
        session: stopped,
        message: 'Skipped current track. Queue is now empty.',
      };
    }

    await db
      .update(musicQueueItems)
      .set({ status: 'playing' })
      .where(eq(musicQueueItems.id, nextItem.id));

    const dispatch = await dispatchToVoiceWorker({
      telegramChatId: params.group.telegramChatId,
      action: 'play',
      streamUrl: nextItem.sourceRef,
      title: nextItem.title,
      volume: session.volume,
    });

    const [updated] = await db
      .update(musicVoiceSessions)
      .set({
        status: dispatch.workerLive ? 'playing' : 'worker_offline',
        currentTrackId: nextItem.trackId,
        currentTitle: nextItem.title,
        currentArtist: nextItem.artist,
        currentSourceUrl: nextItem.sourceRef,
        currentDurationSeconds: nextItem.durationSeconds,
        updatedAt: new Date(),
      })
      .where(eq(musicVoiceSessions.id, session.id))
      .returning();

    return {
      ok: true,
      workerLive: dispatch.workerLive,
      session: updated,
      message: `Skipped to next track: "${nextItem.title}".`,
    };
  }

  if (action === 'stop') {
    await db
      .update(musicQueueItems)
      .set({ status: 'removed' })
      .where(
        and(
          eq(musicQueueItems.groupId, params.group.id),
          or(eq(musicQueueItems.status, 'playing'), eq(musicQueueItems.status, 'queued'))
        )
      );
    await dispatchToVoiceWorker({ telegramChatId: params.group.telegramChatId, action: 'stop' });
    const [stopped] = await db
      .update(musicVoiceSessions)
      .set({
        status: 'stopped',
        currentTrackId: null,
        currentTitle: null,
        currentArtist: null,
        currentSourceUrl: null,
        currentDurationSeconds: 0,
        updatedAt: new Date(),
      })
      .where(eq(musicVoiceSessions.id, session.id))
      .returning();
    return {
      ok: true,
      workerLive: false,
      session: stopped,
      message: `Stopped voice session & cleared queue for ${params.group.title}.`,
    };
  }

  if (action === 'clear' || action === 'clearqueue') {
    await db
      .update(musicQueueItems)
      .set({ status: 'removed' })
      .where(and(eq(musicQueueItems.groupId, params.group.id), eq(musicQueueItems.status, 'queued')));
    return {
      ok: true,
      workerLive: false,
      session,
      message: `Cleared upcoming tracks from ${params.group.title} queue.`,
    };
  }

  if (action === 'volume') {
    const vol = Math.max(1, Math.min(settings.maxVolume || 200, Number(params.value ?? 100) || 100));
    await dispatchToVoiceWorker({
      telegramChatId: params.group.telegramChatId,
      action: 'volume',
      volume: vol,
    });
    const [updated] = await db
      .update(musicVoiceSessions)
      .set({ volume: vol, updatedAt: new Date() })
      .where(eq(musicVoiceSessions.id, session.id))
      .returning();
    return {
      ok: true,
      workerLive: false,
      session: updated,
      message: `Set Voice Chat volume to ${vol}%.`,
    };
  }

  if (action === 'mute' || action === 'unmute') {
    const isMuted = action === 'mute';
    const [updated] = await db
      .update(musicVoiceSessions)
      .set({ isMuted, updatedAt: new Date() })
      .where(eq(musicVoiceSessions.id, session.id))
      .returning();
    return {
      ok: true,
      workerLive: false,
      session: updated,
      message: isMuted ? 'Muted group Voice Chat audio.' : 'Unmuted group Voice Chat audio.',
    };
  }

  if (action === 'shuffle') {
    const nextShuf = !session.isShuffled;
    const [updated] = await db
      .update(musicVoiceSessions)
      .set({ isShuffled: nextShuf, updatedAt: new Date() })
      .where(eq(musicVoiceSessions.id, session.id))
      .returning();
    return {
      ok: true,
      workerLive: false,
      session: updated,
      message: `Queue shuffle ${nextShuf ? 'ENABLED' : 'DISABLED'}.`,
    };
  }

  if (action === 'loop') {
    const requested = typeof params.value === 'string' ? params.value.toLowerCase() : '';
    const nextLoop =
      requested === 'off' || requested === 'track' || requested === 'queue'
        ? requested
        : session.loopMode === 'off'
        ? 'track'
        : session.loopMode === 'track'
        ? 'queue'
        : 'off';
    const [updated] = await db
      .update(musicVoiceSessions)
      .set({ loopMode: nextLoop, updatedAt: new Date() })
      .where(eq(musicVoiceSessions.id, session.id))
      .returning();
    return {
      ok: true,
      workerLive: false,
      session: updated,
      message: `Loop mode set to: ${nextLoop.toUpperCase()}.`,
    };
  }

  return {
    ok: false,
    workerLive: false,
    session,
    message: `Unknown voice control action "${action}".`,
  };
}

export async function handleMusicBotCommand(params: {
  command: string;
  rawArgsText: string;
  args: string[];
  message: BroadcastCommandMessage;
  ensureGroupRegistered: (chatId: string) => Promise<typeof groups.$inferSelect | null>;
}): Promise<{ replyText?: string; alreadySentMessageId?: number }> {
  const chat = params.message.chat;
  const isGroup = chat.type === 'group' || chat.type === 'supergroup';
  const fromName = params.message.from?.first_name || 'Member';
  const fromId = params.message.from?.id ? String(params.message.from.id) : null;

  if (params.command === 'musichelp') {
    const worker = await probeVoiceWorkerHealth();
    return {
      replyText: formatBotCard({
        theme: 'music',
        title: 'Music & Voice Chat Commands',
        statusBadge: worker.ready ? 'VC READY' : 'QUEUE + WEB READY',
        lines: [
          '• <code>/play &lt;title | track_id | https_mp3_url&gt;</code> — Play/enqueue track in group queue',
          '• <code>/song &lt;title | track_id&gt;</code> — Send playable MP3/audio file directly to chat',
          '• <code>/pause</code> · <code>/resume</code> · <code>/skip</code> · <code>/stop</code> — Playback controls',
          '• <code>/queue</code> · <code>/nowplaying</code> — Inspect active queue &amp; track',
          '• <code>/volume &lt;1-200&gt;</code> · <code>/shuffle</code> · <code>/loop [off|track|queue]</code>',
          '• <code>/clearqueue</code> · <code>/remove &lt;position&gt;</code>',
          '',
          `• Voice Worker Status: <b>${escapeHtml(worker.workerStatus.toUpperCase())}</b>`,
        ],
      }),
    };
  }

  if (params.command === 'song') {
    const q = params.rawArgsText.trim();
    const [track] = q
      ? /^\d+$/.test(q)
        ? await db.select().from(musicTracks).where(eq(musicTracks.id, Number(q))).limit(1)
        : await db
            .select()
            .from(musicTracks)
            .where(
              and(
                eq(musicTracks.isActive, true),
                eq(musicTracks.visibility, 'public'),
                or(ilike(musicTracks.title, `%${q}%`), ilike(musicTracks.artist, `%${q}%`))
              )
            )
            .orderBy(desc(musicTracks.playCount))
            .limit(1)
      : await db
          .select()
          .from(musicTracks)
          .where(and(eq(musicTracks.isActive, true), eq(musicTracks.visibility, 'public')))
          .orderBy(desc(musicTracks.playCount))
          .limit(1);

    if (!track) {
      return {
        replyText: formatBotCard({
          theme: 'error',
          title: 'Track Not Found',
          lines: ['Upload authorized audio tracks in the Web Music Studio first.'],
        }),
      };
    }

    let sendRes: { ok: true; messageId: number; fileId?: string } | { ok: false; error: string } = {
      ok: false,
      error: 'No audio source',
    };
    const caption = formatBotCard({
      theme: 'music',
      title: track.title,
      statusBadge: formatDurationCompact(track.durationSeconds),
      lines: [
        `• Artist: <b>${escapeHtml(track.artist)}</b>`,
        `• Album: <b>${escapeHtml(track.album)}</b>`,
      ],
    });

    if (track.telegramFileId) {
      sendRes = await sendTelegramAudio({
        chatId: chat.id,
        audioUrlOrFileId: track.telegramFileId,
        title: track.title,
        performer: track.artist,
        duration: track.durationSeconds,
        caption,
        replyToMessageId: isGroup ? params.message.message_id : undefined,
      });
    } else if (track.sourceType === 'upload' && track.storageKey) {
      const disk = resolveConfinedPath(MUSIC_AUDIO_ROOT, track.storageKey);
      if (disk && fsSync.existsSync(disk)) {
        const buf = await fs.readFile(disk);
        sendRes = await sendTelegramAudio({
          chatId: chat.id,
          audioBuffer: buf,
          filename: track.storageKey,
          mimeType: track.mimeType,
          title: track.title,
          performer: track.artist,
          duration: track.durationSeconds,
          caption,
          replyToMessageId: isGroup ? params.message.message_id : undefined,
        });
      }
    } else if (track.externalUrl) {
      sendRes = await sendTelegramAudio({
        chatId: chat.id,
        audioUrlOrFileId: track.externalUrl,
        title: track.title,
        performer: track.artist,
        duration: track.durationSeconds,
        caption,
        replyToMessageId: isGroup ? params.message.message_id : undefined,
      });
    }

    if (sendRes.ok) {
      await db
        .update(musicTracks)
        .set({
          playCount: sql`${musicTracks.playCount} + 1`,
          ...(sendRes.fileId ? { telegramFileId: sendRes.fileId } : {}),
        })
        .where(eq(musicTracks.id, track.id));
      return { alreadySentMessageId: sendRes.messageId };
    }

    return {
      replyText: formatBotCard({
        theme: 'error',
        title: 'Audio Delivery Failed',
        lines: [`• Track: <b>${escapeHtml(track.title)}</b>`, `• Reason: ${escapeHtml(sendRes.error)}`],
      }),
    };
  }

  if (!isGroup) {
    return {
      replyText: formatBotCard({
        theme: 'music',
        title: 'Group Voice Chat Required',
        statusBadge: 'GROUP COMMAND',
        lines: [
          `<code>/${params.command}</code> controls per-group queues and Voice Chats inside a Telegram group.`,
          'Use <code>/song [title]</code> in private DM to receive downloadable audio tracks, or open Music Studio on the dashboard.',
        ],
      }),
    };
  }

  const group = await params.ensureGroupRegistered(String(chat.id));
  if (!group) {
    return {
      replyText: formatBotCard({
        theme: 'error',
        title: 'Group Not Verified',
        lines: ['This group could not be verified with Telegram.'],
      }),
    };
  }

  const settings = await getOrCreateMusicGroupSettings(group.id);
  if (
    settings.adminsOnlyControl &&
    !['queue', 'nowplaying'].includes(params.command) &&
    params.message.from?.id
  ) {
    const [platAdmin, tgAdmin] = await Promise.all([
      isAuthorizedTelegramAdmin(params.message.from.id, params.message.from.username),
      isTelegramChatAdministrator(chat.id, params.message.from.id),
    ]);
    if (!platAdmin.authorized && !tgAdmin.isAdmin) {
      return {
        replyText: formatBotCard({
          theme: 'error',
          title: 'Admin-Only Music Controls',
          statusBadge: '403 DENIED',
          lines: ['Only Telegram Group Admins can control music playback in this group.'],
        }),
      };
    }
  }

  if (params.command === 'queue') {
    const items = await db
      .select()
      .from(musicQueueItems)
      .where(
        and(
          eq(musicQueueItems.groupId, group.id),
          or(eq(musicQueueItems.status, 'playing'), eq(musicQueueItems.status, 'queued'))
        )
      )
      .orderBy(asc(musicQueueItems.position))
      .limit(20);

    return {
      replyText: formatBotCard({
        theme: 'music',
        title: `Music Queue — ${group.title}`,
        statusBadge: `${items.length} TRACKS`,
        lines:
          items.length === 0
            ? ['Queue is empty. Run <code>/play &lt;title | id | https_url&gt;</code> to start.']
            : items.map(
                (q, idx) =>
                  `${q.status === 'playing' ? '▶️' : `${idx + 1}.`} <b>${escapeHtml(q.title)}</b> — ${escapeHtml(q.artist)} (${formatDurationCompact(q.durationSeconds)})`
              ),
      }),
    };
  }

  if (params.command === 'nowplaying') {
    const session = await getOrCreateVoiceSession(group);
    return {
      replyText: formatBotCard({
        theme: 'music',
        title: `Now Playing — ${group.title}`,
        statusBadge: session.status.toUpperCase(),
        lines: session.currentTitle
          ? [
              `• Track: <b>${escapeHtml(session.currentTitle)}</b>`,
              `• Artist: <b>${escapeHtml(session.currentArtist || 'Unknown')}</b>`,
              `• Duration: <b>${formatDurationCompact(session.currentDurationSeconds)}</b>`,
              `• Volume: <b>${session.volume}%</b>${session.isMuted ? ' (Muted)' : ''} · Loop: <b>${session.loopMode}</b> · Shuffle: <b>${session.isShuffled ? 'ON' : 'OFF'}</b>`,
              session.lastError ? `• Worker Note: <i>${escapeHtml(session.lastError)}</i>` : '',
            ]
          : ['Nothing is currently loaded in this group’s Voice Chat session.'],
      }),
    };
  }

  if (params.command === 'remove') {
    const pos = Number(params.args[0]);
    if (!Number.isInteger(pos) || pos <= 0) {
      return {
        replyText: formatBotCard({
          theme: 'error',
          title: 'Queue Position Required',
          lines: ['<b>Usage:</b> <code>/remove &lt;queue_number&gt;</code>'],
        }),
      };
    }
    const items = await db
      .select()
      .from(musicQueueItems)
      .where(and(eq(musicQueueItems.groupId, group.id), eq(musicQueueItems.status, 'queued')))
      .orderBy(asc(musicQueueItems.position))
      .limit(50);

    const target = items[pos - 1];
    if (!target) {
      return {
        replyText: formatBotCard({
          theme: 'error',
          title: 'Queue Item Not Found',
          lines: [`No queued track at index #${pos}.`],
        }),
      };
    }
    await db
      .update(musicQueueItems)
      .set({ status: 'removed' })
      .where(eq(musicQueueItems.id, target.id));
    return {
      replyText: formatBotCard({
        theme: 'music',
        title: 'Removed Track from Queue',
        statusBadge: 'REMOVED',
        lines: [`Removed <b>${escapeHtml(target.title)}</b> from the upcoming queue.`],
      }),
    };
  }

  if (params.command === 'play' && !params.rawArgsText.trim()) {
    return {
      replyText: formatBotCard({
        theme: 'error',
        title: 'Track Name or URL Required',
        lines: [
          '<b>Usage:</b> <code>/play &lt;library track title | ID | https://direct-mp3-url&gt;</code>',
        ],
      }),
    };
  }

  const ctrl = await executeGroupVoiceControl({
    group,
    action: params.command,
    externalQuery: params.command === 'play' ? params.rawArgsText.trim() : undefined,
    value: params.args[0],
    actorName: fromName,
    actorTelegramId: fromId,
  });

  return {
    replyText: formatBotCard({
      theme: ctrl.ok ? 'music' : 'error',
      title: `Voice Control: /${params.command}`,
      statusBadge: ctrl.workerLive ? 'VC LIVE' : ctrl.session.status.toUpperCase(),
      lines: [escapeHtml(ctrl.message)],
    }),
  };
}

export function registerMusicRoutes(app: Express) {
  app.get('/api/music/dashboard', async (_req, res) => {
    try {
      const [
        tracksRows,
        [plCount],
        sessionsRows,
        [grpCount],
        historyRows,
        workerHealth,
        maintenance,
        integration,
      ] = await Promise.all([
        db.select().from(musicTracks).where(eq(musicTracks.isActive, true)),
        db.select({ cnt: sql<number>`count(*)::int` }).from(musicPlaylists),
        db.select().from(musicVoiceSessions).orderBy(desc(musicVoiceSessions.updatedAt)).limit(25),
        db
          .select({ cnt: sql<number>`count(*)::int` })
          .from(groups)
          .where(eq(groups.isActive, true)),
        db
          .select()
          .from(musicPlaybackHistory)
          .orderBy(desc(musicPlaybackHistory.playedAt))
          .limit(30),
        probeVoiceWorkerHealth(),
        getMaintenanceMode(false),
        getIntegrationStatus(false).catch(() => null),
      ]);

      const totalPlays = tracksRows.reduce((s, t) => s + t.playCount, 0);
      const storageUsedBytes = tracksRows.reduce((s, t) => s + t.fileSizeBytes, 0);
      const activeVoiceSessions = sessionsRows.filter((s) => s.status === 'playing').length;

      const allGroups = await db.select({ id: groups.id, title: groups.title }).from(groups);
      const gNameMap = new Map(allGroups.map((g) => [g.id, g.title]));
      const poller = getTelegramPollerStatus();

      res.json({
        stats: {
          totalTracks: tracksRows.length,
          totalPlaylists: plCount?.cnt ?? 0,
          totalPlays,
          activeVoiceSessions,
          connectedGroupsCount: grpCount?.cnt ?? 0,
          storageUsedBytes,
        },
        telegramBot: integration
          ? {
              connected: integration.botConnected,
              status: integration.status,
              username: integration.bot?.username || null,
              firstName: integration.bot?.firstName || null,
              webhookConnected: integration.webhookConnected,
              pollerActive: !poller.pausedForWebhook,
              reason: integration.reason,
              checkedAt: new Date().toISOString(),
            }
          : undefined,
        workerHealth,
        maintenance,
        voiceSessions: sessionsRows.map((s) => ({
          id: s.id,
          groupId: s.groupId,
          groupTitle: gNameMap.get(s.groupId) || `Group #${s.groupId}`,
          telegramChatId: s.telegramChatId,
          status: s.status,
          currentTrackId: s.currentTrackId,
          currentTitle: s.currentTitle,
          currentArtist: s.currentArtist,
          currentDurationSeconds: s.currentDurationSeconds,
          volume: s.volume,
          isMuted: s.isMuted,
          isShuffled: s.isShuffled,
          loopMode: s.loopMode,
          startedByName: s.startedByName,
          lastError: s.lastError,
          updatedAt: s.updatedAt.toISOString(),
        })),
        recentHistory: historyRows.map((h) => ({
          id: h.id,
          trackId: h.trackId,
          trackTitle: h.trackTitle,
          trackArtist: h.trackArtist,
          sessionSource: h.sessionSource,
          groupId: h.groupId,
          userUid: h.userUid,
          durationSeconds: h.durationSeconds,
          playedAt: h.playedAt.toISOString(),
        })),
      });
    } catch (err) {
      console.error('[Music] Dashboard error:', err);
      res.status(500).json({ error: 'Unable to load Music Studio dashboard.' });
    }
  });

  app.get('/api/music/tracks', async (req: AuthRequest, res) => {
    try {
      const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
      const category = typeof req.query.category === 'string' ? req.query.category.trim() : '';
      const scope = typeof req.query.scope === 'string' ? req.query.scope : '';
      const isAdmin = req.profile?.role === 'admin';
      const uid = req.profile?.uid ?? null;

      const allRows = await db
        .select()
        .from(musicTracks)
        .where(eq(musicTracks.isActive, true))
        .orderBy(desc(musicTracks.createdAt))
        .limit(200);

      const categoriesSet = new Set<string>(['All']);
      for (const r of allRows) {
        if (r.category) categoriesSet.add(r.category);
      }

      const filtered = allRows.filter((r) => {
        const canSee = r.visibility === 'public' || isAdmin || (uid && r.ownerUid === uid);
        if (!canSee) return false;
        if (scope === 'mine' && (!uid || r.ownerUid !== uid)) return false;
        if (category && category !== 'All' && r.category !== category) return false;
        if (
          search &&
          !r.title.toLowerCase().includes(search) &&
          !r.artist.toLowerCase().includes(search) &&
          !r.album.toLowerCase().includes(search)
        ) {
          return false;
        }
        return true;
      });

      res.json({
        tracks: filtered.map((t) => toMusicTrackDto(t, uid, isAdmin)),
        categories: Array.from(categoriesSet),
      });
    } catch (err) {
      console.error('[Music] Tracks query error:', err);
      res.status(500).json({ error: 'Unable to load audio tracks.' });
    }
  });

  app.get('/api/music/audio/:id', async (req: AuthRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid track ID.' });
      return;
    }
    const [track] = await db.select().from(musicTracks).where(eq(musicTracks.id, id)).limit(1);
    if (!track || !track.isActive || !track.storageKey) {
      res.status(404).json({ error: 'Track audio not found.' });
      return;
    }
    if (
      track.visibility === 'private' &&
      req.profile?.role !== 'admin' &&
      track.ownerUid !== req.profile?.uid
    ) {
      res.status(403).json({ error: 'Private track access denied.' });
      return;
    }

    const diskPath = resolveConfinedPath(MUSIC_AUDIO_ROOT, track.storageKey);
    if (!diskPath || !fsSync.existsSync(diskPath)) {
      res.status(404).json({ error: 'Audio file missing from server storage.' });
      return;
    }

    const stat = await fs.stat(diskPath);
    const total = stat.size;
    const range = req.headers.range;
    if (range) {
      const parts = range.replace(/bytes=/, '').split('-');
      const start = parseInt(parts[0], 10);
      const end = parts[1] ? parseInt(parts[1], 10) : total - 1;
      if (Number.isNaN(start) || start >= total || end >= total || start > end) {
        res.status(416).setHeader('Content-Range', `bytes */${total}`).end();
        return;
      }
      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${total}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': end - start + 1,
        'Content-Type': track.mimeType || 'audio/mpeg',
      });
      fsSync.createReadStream(diskPath, { start, end }).pipe(res);
      return;
    }

    res.writeHead(200, {
      'Content-Length': total,
      'Content-Type': track.mimeType || 'audio/mpeg',
      'Accept-Ranges': 'bytes',
    });
    fsSync.createReadStream(diskPath).pipe(res);
  });

  app.get('/api/music/cover/:id', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(404).end();
      return;
    }
    const [track] = await db.select().from(musicTracks).where(eq(musicTracks.id, id)).limit(1);
    if (!track?.coverStorageKey) {
      res.status(404).end();
      return;
    }
    const disk = resolveConfinedPath(MUSIC_COVER_ROOT, track.coverStorageKey);
    if (!disk || !fsSync.existsSync(disk)) {
      res.status(404).end();
      return;
    }
    res.sendFile(disk);
  });

  const uploadTrackSchema = z.object({
    title: z.string().trim().min(1).max(120),
    artist: z.string().trim().max(120).optional(),
    album: z.string().trim().max(120).optional(),
    category: z.string().trim().max(60).optional(),
    visibility: z.enum(['public', 'private']).default('public'),
    copyrightConfirmed: z.literal(true),
    sourceType: z.enum(['upload', 'url']),
    externalUrl: z.string().trim().max(1024).optional(),
    audioBase64: z.string().optional(),
    audioMimeType: z.string().trim().max(80).optional(),
    durationSeconds: z.number().int().min(0).max(36000).optional(),
    coverBase64: z.string().optional(),
    coverMimeType: z.string().trim().max(80).optional(),
  });

  app.post(
    '/api/music/tracks/upload',
    requireAuth,
    express.json({ limit: '45mb' }),
    async (req: AuthRequest, res) => {
      const parsed = uploadTrackSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid track upload payload.' });
        return;
      }

      try {
        let storageKey: string | null = null;
        let storageBackend = 'local_disk';
        let externalUrl: string | null = null;
        let fileSizeBytes = 0;
        let mimeType = parsed.data.audioMimeType || 'audio/mpeg';

        if (parsed.data.sourceType === 'upload') {
          if (!parsed.data.audioBase64) {
            res.status(400).json({ error: 'Audio base64 data is required.' });
            return;
          }
          const ext = ALLOWED_AUDIO_MIMES[mimeType] || 'mp3';
          mimeType = ALLOWED_AUDIO_MIMES[mimeType] ? mimeType : 'audio/mpeg';
          const buf = Buffer.from(
            parsed.data.audioBase64.replace(/^data:[^;]+;base64,/, ''),
            'base64'
          );
          if (buf.byteLength === 0 || buf.byteLength > 25 * 1024 * 1024) {
            res.status(400).json({ error: 'Audio file must be non-empty and <= 25 MB.' });
            return;
          }
          await fs.mkdir(MUSIC_AUDIO_ROOT, { recursive: true });
          const filename = `trk_${Date.now()}_${crypto.randomBytes(6).toString('hex')}.${ext}`;
          const target = resolveConfinedPath(MUSIC_AUDIO_ROOT, filename);
          if (!target) {
            res.status(400).json({ error: 'Invalid filename.' });
            return;
          }
          await fs.writeFile(target, buf);
          storageKey = filename;
          fileSizeBytes = buf.byteLength;
        } else {
          if (!parsed.data.externalUrl || !isPublicHttpsUrl(parsed.data.externalUrl)) {
            res.status(400).json({ error: 'Provide a valid public HTTPS audio URL.' });
            return;
          }
          storageBackend = 'external_url';
          externalUrl = parsed.data.externalUrl;
        }

        let coverStorageKey: string | null = null;
        if (parsed.data.coverBase64) {
          const coverMime = parsed.data.coverMimeType || 'image/jpeg';
          const cExt = ALLOWED_COVER_MIMES[coverMime] || 'jpg';
          const cBuf = Buffer.from(
            parsed.data.coverBase64.replace(/^data:[^;]+;base64,/, ''),
            'base64'
          );
          if (cBuf.byteLength > 0 && cBuf.byteLength <= 5 * 1024 * 1024) {
            await fs.mkdir(MUSIC_COVER_ROOT, { recursive: true });
            const cName = `cov_${Date.now()}_${crypto.randomBytes(6).toString('hex')}.${cExt}`;
            const cPath = resolveConfinedPath(MUSIC_COVER_ROOT, cName);
            if (cPath) {
              await fs.writeFile(cPath, cBuf);
              coverStorageKey = cName;
            }
          }
        }

        const [created] = await db
          .insert(musicTracks)
          .values({
            title: parsed.data.title,
            artist: parsed.data.artist || 'Unknown Artist',
            album: parsed.data.album || 'Single',
            category: parsed.data.category || 'General',
            sourceType: parsed.data.sourceType,
            storageBackend,
            storageKey,
            externalUrl,
            coverStorageKey,
            mimeType,
            fileSizeBytes,
            durationSeconds: parsed.data.durationSeconds ?? 0,
            visibility: parsed.data.visibility,
            copyrightConfirmed: true,
            ownerUid: req.profile!.uid,
          })
          .returning();

        res.status(201).json({
          track: toMusicTrackDto(created, req.profile!.uid, req.profile!.role === 'admin'),
        });
      } catch (err) {
        console.error('[Music] Track upload failed:', err);
        res.status(500).json({ error: 'Unable to store audio track.' });
      }
    }
  );

  app.patch('/api/music/tracks/:id', requireAuth, async (req: AuthRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid track ID.' });
      return;
    }
    const [existing] = await db.select().from(musicTracks).where(eq(musicTracks.id, id)).limit(1);
    if (!existing) {
      res.status(404).json({ error: 'Track not found.' });
      return;
    }
    if (req.profile?.role !== 'admin' && existing.ownerUid !== req.profile?.uid) {
      res.status(403).json({ error: 'Permission denied.' });
      return;
    }
    const [updated] = await db
      .update(musicTracks)
      .set({
        title: typeof req.body?.title === 'string' && req.body.title.trim() ? req.body.title.trim().slice(0, 120) : existing.title,
        artist: typeof req.body?.artist === 'string' && req.body.artist.trim() ? req.body.artist.trim().slice(0, 120) : existing.artist,
        album: typeof req.body?.album === 'string' && req.body.album.trim() ? req.body.album.trim().slice(0, 120) : existing.album,
        category: typeof req.body?.category === 'string' && req.body.category.trim() ? req.body.category.trim().slice(0, 60) : existing.category,
        visibility: req.body?.visibility === 'private' ? 'private' : 'public',
        updatedAt: new Date(),
      })
      .where(eq(musicTracks.id, id))
      .returning();

    res.json({ track: toMusicTrackDto(updated, req.profile!.uid, req.profile!.role === 'admin') });
  });

  app.delete('/api/music/tracks/:id', requireAuth, async (req: AuthRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid track ID.' });
      return;
    }
    const [existing] = await db.select().from(musicTracks).where(eq(musicTracks.id, id)).limit(1);
    if (!existing) {
      res.status(404).json({ error: 'Track not found.' });
      return;
    }
    if (req.profile?.role !== 'admin' && existing.ownerUid !== req.profile?.uid) {
      res.status(403).json({ error: 'Permission denied.' });
      return;
    }
    if (existing.storageKey) {
      const p = resolveConfinedPath(MUSIC_AUDIO_ROOT, existing.storageKey);
      if (p) await fs.unlink(p).catch(() => {});
    }
    if (existing.coverStorageKey) {
      const p = resolveConfinedPath(MUSIC_COVER_ROOT, existing.coverStorageKey);
      if (p) await fs.unlink(p).catch(() => {});
    }
    await db.delete(musicTracks).where(eq(musicTracks.id, id));
    res.json({ ok: true });
  });

  app.post('/api/music/tracks/:id/play-event', async (req: AuthRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid track ID.' });
      return;
    }
    const [track] = await db.select().from(musicTracks).where(eq(musicTracks.id, id)).limit(1);
    if (!track) {
      res.status(404).json({ error: 'Track not found.' });
      return;
    }
    await db
      .update(musicTracks)
      .set({ playCount: sql`${musicTracks.playCount} + 1` })
      .where(eq(musicTracks.id, id));
    await db.insert(musicPlaybackHistory).values({
      trackId: track.id,
      trackTitle: track.title,
      trackArtist: track.artist,
      sessionSource: 'web',
      userUid: req.profile?.uid ?? null,
      durationSeconds: track.durationSeconds,
    });
    res.json({ ok: true });
  });

  app.get('/api/music/playlists', async (req: AuthRequest, res) => {
    try {
      const isAdmin = req.profile?.role === 'admin';
      const uid = req.profile?.uid ?? null;
      const [pls, joinRows, tracksRows] = await Promise.all([
        db.select().from(musicPlaylists).orderBy(desc(musicPlaylists.createdAt)).limit(50),
        db.select().from(musicPlaylistTracks).orderBy(asc(musicPlaylistTracks.position)),
        db.select().from(musicTracks).where(eq(musicTracks.isActive, true)),
      ]);

      const trackMap = new Map(tracksRows.map((t) => [t.id, toMusicTrackDto(t, uid, isAdmin)]));
      const visible = pls.filter((p) => p.isPublic || isAdmin || (uid && p.ownerUid === uid));

      res.json({
        playlists: visible.map((p) => {
          const plTracks = joinRows
            .filter((j) => j.playlistId === p.id)
            .map((j) => trackMap.get(j.trackId))
            .filter((t): t is ReturnType<typeof toMusicTrackDto> => Boolean(t));
          return {
            id: p.id,
            name: p.name,
            description: p.description,
            isPublic: p.isPublic,
            ownerUid: p.ownerUid || '',
            canManage: isAdmin || Boolean(uid && p.ownerUid === uid),
            createdAt: p.createdAt.toISOString(),
            updatedAt: p.updatedAt.toISOString(),
            tracks: plTracks,
          };
        }),
      });
    } catch (err) {
      console.error('[Music] Playlists error:', err);
      res.status(500).json({ error: 'Unable to load playlists.' });
    }
  });

  app.post('/api/music/playlists', requireAuth, async (req: AuthRequest, res) => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 80) : '';
    if (!name) {
      res.status(400).json({ error: 'Playlist name is required.' });
      return;
    }
    const [created] = await db
      .insert(musicPlaylists)
      .values({
        name,
        description: typeof req.body?.description === 'string' ? req.body.description.trim().slice(0, 240) : null,
        isPublic: req.body?.isPublic !== false,
        ownerUid: req.profile!.uid,
      })
      .returning();
    res.status(201).json({ playlist: created });
  });

  app.delete('/api/music/playlists/:id', requireAuth, async (req: AuthRequest, res) => {
    const id = Number(req.params.id);
    const [pl] = await db.select().from(musicPlaylists).where(eq(musicPlaylists.id, id)).limit(1);
    if (!pl) {
      res.status(404).json({ error: 'Playlist not found.' });
      return;
    }
    if (req.profile?.role !== 'admin' && pl.ownerUid !== req.profile?.uid) {
      res.status(403).json({ error: 'Permission denied.' });
      return;
    }
    await db.delete(musicPlaylists).where(eq(musicPlaylists.id, id));
    res.json({ ok: true });
  });

  app.post('/api/music/playlists/:id/tracks', requireAuth, async (req: AuthRequest, res) => {
    const playlistId = Number(req.params.id);
    const trackId = Number(req.body?.trackId);
    const [pl] = await db.select().from(musicPlaylists).where(eq(musicPlaylists.id, playlistId)).limit(1);
    if (!pl) {
      res.status(404).json({ error: 'Playlist not found.' });
      return;
    }
    if (req.profile?.role !== 'admin' && pl.ownerUid !== req.profile?.uid) {
      res.status(403).json({ error: 'Permission denied.' });
      return;
    }
    const [maxPos] = await db
      .select({ m: sql<number>`coalesce(max(${musicPlaylistTracks.position}), 0)::int` })
      .from(musicPlaylistTracks)
      .where(eq(musicPlaylistTracks.playlistId, playlistId));
    await db
      .insert(musicPlaylistTracks)
      .values({
        playlistId,
        trackId,
        position: (maxPos?.m ?? 0) + 1,
        addedByUid: req.profile!.uid,
      })
      .onConflictDoNothing();
    res.json({ ok: true });
  });

  app.delete('/api/music/playlists/:id/tracks/:trackId', requireAuth, async (req: AuthRequest, res) => {
    const playlistId = Number(req.params.id);
    const trackId = Number(req.params.trackId);
    const [pl] = await db.select().from(musicPlaylists).where(eq(musicPlaylists.id, playlistId)).limit(1);
    if (!pl) {
      res.status(404).json({ error: 'Playlist not found.' });
      return;
    }
    if (req.profile?.role !== 'admin' && pl.ownerUid !== req.profile?.uid) {
      res.status(403).json({ error: 'Permission denied.' });
      return;
    }
    await db
      .delete(musicPlaylistTracks)
      .where(
        and(
          eq(musicPlaylistTracks.playlistId, playlistId),
          eq(musicPlaylistTracks.trackId, trackId)
        )
      );
    res.json({ ok: true });
  });

  app.get('/api/music/voice/status', async (req: AuthRequest, res) => {
    try {
      const isAdmin = req.profile?.role === 'admin';
      const uid = req.profile?.uid ?? null;
      const [workerHealth, allGroups, settingsRows, sessionRows, queueRows] = await Promise.all([
        probeVoiceWorkerHealth(),
        db
          .select()
          .from(groups)
          .where(eq(groups.isActive, true))
          .orderBy(desc(groups.allTimeScore))
          .limit(60),
        db.select().from(musicGroupSettings),
        db.select().from(musicVoiceSessions),
        db
          .select()
          .from(musicQueueItems)
          .where(or(eq(musicQueueItems.status, 'playing'), eq(musicQueueItems.status, 'queued')))
          .orderBy(asc(musicQueueItems.position)),
      ]);

      const settingsMap = new Map(settingsRows.map((s) => [s.groupId, s]));
      const sessionMap = new Map(sessionRows.map((s) => [s.groupId, s]));

      const managedGroups = isAdmin
        ? allGroups
        : uid
        ? allGroups.filter((g) => g.registeredByUid === uid)
        : [];

      const authorizedGroups = managedGroups.map((g) => {
        const st = settingsMap.get(g.id) || {
          id: 0,
          groupId: g.id,
          musicEnabled: true,
          adminsOnlyControl: false,
          allowExternalUrls: true,
          defaultVolume: 100,
          maxVolume: 200,
          maxQueueSize: 50,
          autoLeaveMinutes: 5,
        };
        const ss = sessionMap.get(g.id) || null;
        const q = queueRows
          .filter((item) => item.groupId === g.id)
          .map((item) => ({
            id: item.id,
            position: item.position,
            title: item.title,
            artist: item.artist,
            durationSeconds: item.durationSeconds,
            requestedByName: item.requestedByName,
            status: item.status,
          }));

        return {
          groupId: g.id,
          title: g.title,
          username: g.username,
          telegramChatId: g.telegramChatId,
          memberCount: g.memberCount,
          settings: st,
          session: ss
            ? {
                id: ss.id,
                groupId: ss.groupId,
                groupTitle: g.title,
                telegramChatId: ss.telegramChatId,
                status: ss.status,
                currentTrackId: ss.currentTrackId,
                currentTitle: ss.currentTitle,
                currentArtist: ss.currentArtist,
                currentDurationSeconds: ss.currentDurationSeconds,
                volume: ss.volume,
                isMuted: ss.isMuted,
                isShuffled: ss.isShuffled,
                loopMode: ss.loopMode,
                startedByName: ss.startedByName,
                lastError: ss.lastError,
                updatedAt: ss.updatedAt.toISOString(),
              }
            : null,
          queue: q,
        };
      });

      res.json({
        workerHealth,
        sessions: sessionRows.map((s) => ({
          id: s.id,
          groupId: s.groupId,
          telegramChatId: s.telegramChatId,
          status: s.status,
          currentTrackId: s.currentTrackId,
          currentTitle: s.currentTitle,
          currentArtist: s.currentArtist,
          currentDurationSeconds: s.currentDurationSeconds,
          volume: s.volume,
          isMuted: s.isMuted,
          isShuffled: s.isShuffled,
          loopMode: s.loopMode,
          startedByName: s.startedByName,
          lastError: s.lastError,
          updatedAt: s.updatedAt.toISOString(),
        })),
        authorizedGroups,
        connectedGroupsSummary: allGroups.slice(0, 12).map((g) => ({
          groupId: g.id,
          title: g.title,
          username: g.username,
          memberCount: g.memberCount,
          category: g.category,
        })),
      });
    } catch (err) {
      console.error('[Music] Voice status error:', err);
      res.status(500).json({ error: 'Unable to load Voice Chat status.' });
    }
  });

  app.post('/api/music/voice/:groupId/control', requireAuth, async (req: AuthRequest, res) => {
    const groupId = Number(req.params.groupId);
    const action = typeof req.body?.action === 'string' ? req.body.action : '';
    if (!Number.isInteger(groupId) || !action) {
      res.status(400).json({ error: 'Valid groupId and action are required.' });
      return;
    }

    const [group] = await db.select().from(groups).where(eq(groups.id, groupId)).limit(1);
    if (!group) {
      res.status(404).json({ error: 'Group not found.' });
      return;
    }
    if (req.profile?.role !== 'admin' && group.registeredByUid !== req.profile?.uid) {
      res.status(403).json({ error: 'Only the group owner or admin may control voice playback.' });
      return;
    }

    const result = await executeGroupVoiceControl({
      group,
      action,
      trackId: req.body?.trackId ? Number(req.body.trackId) : undefined,
      value: req.body?.value,
      actorName: req.profile?.displayName || req.profile?.email || 'Dashboard',
      actorUid: req.profile?.uid || null,
      actorTelegramId: req.profile?.telegramUserId || null,
    });

    res.json({
      ok: result.ok,
      message: result.message,
      workerLive: result.workerLive,
      session: result.session,
    });
  });

  app.patch('/api/music/voice/:groupId/settings', requireAuth, async (req: AuthRequest, res) => {
    const groupId = Number(req.params.groupId);
    const [group] = await db.select().from(groups).where(eq(groups.id, groupId)).limit(1);
    if (!group) {
      res.status(404).json({ error: 'Group not found.' });
      return;
    }
    if (req.profile?.role !== 'admin' && group.registeredByUid !== req.profile?.uid) {
      res.status(403).json({ error: 'Permission denied.' });
      return;
    }
    await getOrCreateMusicGroupSettings(groupId);
    const [updated] = await db
      .update(musicGroupSettings)
      .set({
        musicEnabled: typeof req.body?.musicEnabled === 'boolean' ? req.body.musicEnabled : true,
        adminsOnlyControl: Boolean(req.body?.adminsOnlyControl),
        allowExternalUrls: req.body?.allowExternalUrls !== false,
        defaultVolume: Math.max(1, Math.min(200, Number(req.body?.defaultVolume ?? 100))),
        maxVolume: Math.max(10, Math.min(200, Number(req.body?.maxVolume ?? 200))),
        maxQueueSize: Math.max(5, Math.min(200, Number(req.body?.maxQueueSize ?? 50))),
        autoLeaveMinutes: Math.max(1, Math.min(120, Number(req.body?.autoLeaveMinutes ?? 5))),
        updatedAt: new Date(),
      })
      .where(eq(musicGroupSettings.groupId, groupId))
      .returning();

    res.json({ settings: updated });
  });

  app.get('/api/music/admin/logs', requireAuth, requireAdmin, async (_req, res) => {
    const rows = await db.select().from(musicLogs).orderBy(desc(musicLogs.createdAt)).limit(50);
    res.json({
      logs: rows.map((r) => ({
        id: r.id,
        level: r.level,
        event: r.event,
        message: r.message,
        groupId: r.groupId,
        trackId: r.trackId,
        createdAt: r.createdAt.toISOString(),
      })),
    });
  });

  app.post('/api/music/admin/maintenance', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    const enabled = Boolean(req.body?.enabled);
    const message =
      typeof req.body?.message === 'string' && req.body.message.trim()
        ? req.body.message.trim()
        : 'Music Studio is undergoing scheduled maintenance.';
    const updated = await setMaintenanceMode({
      enabled,
      message,
      updatedByUid: req.profile!.uid,
    });
    res.json({ ok: true, maintenance: updated });
  });
}
