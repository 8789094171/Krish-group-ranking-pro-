import crypto from 'crypto';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  groups,
  musicGroupSettings,
  musicLogs,
  musicPlaybackHistory,
  musicQueueItems,
  musicTracks,
  musicVoiceSessions,
  systemSettings,
} from '../db/schema.ts';
import { createSignedStreamToken } from './music-storage.ts';
import { getPublicWebsiteUrl } from './telegram.ts';

export type DeploymentStageStatus = 'Implemented' | 'Deployed' | 'Connected' | 'Pending';

export interface VoiceWorkerErrorEntry {
  timestamp: string;
  event: string;
  chatId: string | null;
  message: string;
}

export interface VoiceWorkerHealth {
  configured: boolean;
  reachable: boolean;
  ready: boolean;
  assistantAuthorized: boolean;
  assistantUsername: string | null;
  ffmpegAvailable: boolean;
  workerStatus: 'connected' | 'pending_authorization' | 'unreachable' | 'not_configured' | 'error';
  engine: string;
  workerUrlConfigured: boolean;
  workerSecretConfigured: boolean;
  mtprotoCredentialsConfigured: boolean;
  activeChats: number;
  uptimeSeconds: number;
  reason: string;
  recentErrors: VoiceWorkerErrorEntry[];
  deploymentStates: {
    musicBackend: DeploymentStageStatus;
    voiceWorkerCode: DeploymentStageStatus;
    voiceWorkerService: DeploymentStageStatus;
    assistantAuthorization: DeploymentStageStatus;
    liveVoiceStreaming: DeploymentStageStatus;
  };
  checkedAt: string;
}

export interface MusicMaintenanceState {
  enabled: boolean;
  message: string;
  updatedAt: string | null;
}

function getWorkerConfig(): { url: string | null; secret: string | null } {
  const url = process.env.MUSIC_WORKER_URL?.trim().replace(/\/+$/, '') || null;
  const secret = process.env.MUSIC_WORKER_SECRET?.trim() || null;
  return { url, secret };
}

export function verifyMusicWorkerCallbackSecret(provided: string | undefined): boolean {
  const { secret } = getWorkerConfig();
  if (!secret || !provided) return false;
  const a = Buffer.from(provided.trim());
  const b = Buffer.from(secret);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export async function writeMusicLog(params: {
  level?: 'info' | 'warn' | 'error';
  event: string;
  message: string;
  groupId?: number | null;
  trackId?: number | null;
  actorUid?: string | null;
  actorTelegramId?: string | null;
  details?: Record<string, unknown> | null;
}): Promise<void> {
  try {
    await db.insert(musicLogs).values({
      level: params.level || 'info',
      event: params.event,
      message: params.message.slice(0, 1000),
      groupId: params.groupId ?? null,
      trackId: params.trackId ?? null,
      actorUid: params.actorUid ?? null,
      actorTelegramId: params.actorTelegramId ?? null,
      details: params.details ?? null,
    });
  } catch (err) {
    console.error('[Music Log Error]', err);
  }
}

export async function getMusicMaintenanceMode(): Promise<MusicMaintenanceState> {
  try {
    const rows = await db
      .select()
      .from(systemSettings)
      .where(eq(systemSettings.settingKey, 'music_maintenance_mode'))
      .limit(1);
    if (rows.length === 0) {
      return { enabled: false, message: '', updatedAt: null };
    }
    const raw = rows[0].settingValue as { enabled?: boolean; message?: string } | null;
    return {
      enabled: Boolean(raw?.enabled),
      message: typeof raw?.message === 'string' ? raw.message : '',
      updatedAt: rows[0].updatedAt?.toISOString() ?? null,
    };
  } catch {
    return { enabled: false, message: '', updatedAt: null };
  }
}

export async function setMusicMaintenanceMode(params: {
  enabled: boolean;
  message?: string;
  updatedByUid?: string | null;
}): Promise<MusicMaintenanceState> {
  const payload = {
    enabled: params.enabled,
    message: (params.message || '').trim().slice(0, 500),
  };
  const now = new Date();
  await db
    .insert(systemSettings)
    .values({
      settingKey: 'music_maintenance_mode',
      settingValue: payload,
      updatedByUid: params.updatedByUid ?? null,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: systemSettings.settingKey,
      set: {
        settingValue: payload,
        updatedByUid: params.updatedByUid ?? null,
        updatedAt: now,
      },
    });
  return { ...payload, updatedAt: now.toISOString() };
}

export async function getOrCreateMusicGroupSettings(groupId: number) {
  const existing = await db
    .select()
    .from(musicGroupSettings)
    .where(eq(musicGroupSettings.groupId, groupId))
    .limit(1);
  if (existing.length > 0) return existing[0];
  const [inserted] = await db
    .insert(musicGroupSettings)
    .values({ groupId })
    .onConflictDoNothing()
    .returning();
  if (inserted) return inserted;
  const retry = await db
    .select()
    .from(musicGroupSettings)
    .where(eq(musicGroupSettings.groupId, groupId))
    .limit(1);
  return retry[0];
}

export async function updateMusicGroupSettings(
  groupId: number,
  patch: Partial<{
    musicEnabled: boolean;
    adminsOnlyControl: boolean;
    allowExternalUrls: boolean;
    defaultVolume: number;
    maxVolume: number;
    maxQueueSize: number;
    autoLeaveMinutes: number;
  }>
) {
  await getOrCreateMusicGroupSettings(groupId);
  const safePatch: Record<string, unknown> = { updatedAt: new Date() };
  if (typeof patch.musicEnabled === 'boolean') safePatch.musicEnabled = patch.musicEnabled;
  if (typeof patch.adminsOnlyControl === 'boolean') safePatch.adminsOnlyControl = patch.adminsOnlyControl;
  if (typeof patch.allowExternalUrls === 'boolean') safePatch.allowExternalUrls = patch.allowExternalUrls;
  if (typeof patch.defaultVolume === 'number') {
    safePatch.defaultVolume = Math.max(1, Math.min(200, Math.round(patch.defaultVolume)));
  }
  if (typeof patch.maxVolume === 'number') {
    safePatch.maxVolume = Math.max(10, Math.min(200, Math.round(patch.maxVolume)));
  }
  if (typeof patch.maxQueueSize === 'number') {
    safePatch.maxQueueSize = Math.max(5, Math.min(200, Math.round(patch.maxQueueSize)));
  }
  if (typeof patch.autoLeaveMinutes === 'number') {
    safePatch.autoLeaveMinutes = Math.max(1, Math.min(60, Math.round(patch.autoLeaveMinutes)));
  }

  const [updated] = await db
    .update(musicGroupSettings)
    .set(safePatch)
    .where(eq(musicGroupSettings.groupId, groupId))
    .returning();
  return updated;
}

export async function checkVoiceWorkerHealth(): Promise<VoiceWorkerHealth> {
  const { url, secret } = getWorkerConfig();
  const checkedAt = new Date().toISOString();

  if (!url || !secret) {
    return {
      configured: false,
      reachable: false,
      ready: false,
      assistantAuthorized: false,
      assistantUsername: null,
      ffmpegAvailable: false,
      workerStatus: 'not_configured',
      engine: 'pytgcalls-ntgcalls',
      workerUrlConfigured: Boolean(url),
      workerSecretConfigured: Boolean(secret),
      mtprotoCredentialsConfigured: false,
      activeChats: 0,
      uptimeSeconds: 0,
      reason:
        'Persistent PyTgCalls voice worker is not connected yet. Deploy voice-worker/ (Cloud Run min-instances=1 or VPS) and configure real MUSIC_WORKER_URL + MUSIC_WORKER_SECRET.',
      recentErrors: [],
      deploymentStates: {
        musicBackend: 'Implemented',
        voiceWorkerCode: 'Implemented',
        voiceWorkerService: 'Pending',
        assistantAuthorization: 'Pending',
        liveVoiceStreaming: 'Pending',
      },
      checkedAt,
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const resp = await fetch(`${url}/health`, {
      method: 'GET',
      signal: controller.signal,
    });
    const body = (await resp.json().catch(() => ({}))) as {
      ok?: boolean;
      status?: string;
      engine?: string;
      assistantAuthorized?: boolean;
      assistantUser?: { id?: number; username?: string | null; firstName?: string } | null;
      ffmpegAvailable?: boolean;
      activeChats?: number;
      uptimeSeconds?: number;
      credentialsConfigured?: boolean;
      error?: string | null;
      recentErrors?: VoiceWorkerErrorEntry[];
    };

    // Strict honesty gate: NEVER report ready/connected unless the worker explicitly verifies
    // real Telegram MTProto assistant authorization (get_me() succeeded).
    const assistantAuthorized = body.assistantAuthorized === true;
    const ready = resp.ok && body.ok === true && assistantAuthorized;
    const workerStatus: VoiceWorkerHealth['workerStatus'] = ready
      ? 'connected'
      : body.status === 'pending_authorization' || !body.credentialsConfigured
      ? 'pending_authorization'
      : 'error';

    return {
      configured: true,
      reachable: true,
      ready,
      assistantAuthorized,
      assistantUsername: body.assistantUser?.username ?? null,
      ffmpegAvailable: Boolean(body.ffmpegAvailable),
      workerStatus,
      engine: body.engine || 'pytgcalls-ntgcalls',
      workerUrlConfigured: true,
      workerSecretConfigured: true,
      mtprotoCredentialsConfigured: Boolean(body.credentialsConfigured),
      activeChats: Number(body.activeChats || 0),
      uptimeSeconds: Number(body.uptimeSeconds || 0),
      reason: ready
        ? `PyTgCalls MTProto worker connected as @${body.assistantUser?.username || 'authorized_assistant'} and ready for live group voice chats.`
        : body.error ||
          'Voice worker is deployed and reachable, but Telegram Assistant MTProto authorization is pending.',
      recentErrors: Array.isArray(body.recentErrors) ? body.recentErrors.slice(0, 10) : [],
      deploymentStates: {
        musicBackend: 'Implemented',
        voiceWorkerCode: 'Implemented',
        voiceWorkerService: 'Deployed',
        assistantAuthorization: assistantAuthorized ? 'Connected' : 'Pending',
        liveVoiceStreaming: ready ? 'Connected' : 'Pending',
      },
      checkedAt,
    };
  } catch (err) {
    return {
      configured: true,
      reachable: false,
      ready: false,
      assistantAuthorized: false,
      assistantUsername: null,
      ffmpegAvailable: false,
      workerStatus: 'unreachable',
      engine: 'pytgcalls-ntgcalls',
      workerUrlConfigured: true,
      workerSecretConfigured: true,
      mtprotoCredentialsConfigured: false,
      activeChats: 0,
      uptimeSeconds: 0,
      reason: `Voice worker unreachable at configured MUSIC_WORKER_URL: ${
        err instanceof Error ? err.message : 'connection failed'
      }`,
      recentErrors: [],
      deploymentStates: {
        musicBackend: 'Implemented',
        voiceWorkerCode: 'Implemented',
        voiceWorkerService: 'Pending',
        assistantAuthorization: 'Pending',
        liveVoiceStreaming: 'Pending',
      },
      checkedAt,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchVoiceWorkerLogs(): Promise<VoiceWorkerErrorEntry[]> {
  const { url, secret } = getWorkerConfig();
  if (!url || !secret) return [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const resp = await fetch(`${url}/voice/logs`, {
      method: 'GET',
      headers: { 'X-Music-Worker-Secret': secret },
      signal: controller.signal,
    });
    if (!resp.ok) return [];
    const data = (await resp.json().catch(() => ({}))) as { logs?: VoiceWorkerErrorEntry[] };
    return Array.isArray(data.logs) ? data.logs : [];
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

async function callVoiceWorker<T = Record<string, unknown>>(
  endpoint: string,
  payload: Record<string, unknown>
): Promise<{ ok: true; data: T } | { ok: false; workerOffline?: boolean; error: string }> {
  const { url, secret } = getWorkerConfig();
  if (!url || !secret) {
    return {
      ok: false,
      workerOffline: true,
      error:
        'Telegram Voice Chat worker is not connected (MUSIC_WORKER_URL and MUSIC_WORKER_SECRET required on a persistent PyTgCalls host). Ordinary Bot API tokens cannot join voice chats.',
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const resp = await fetch(`${url}${endpoint}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Music-Worker-Secret': secret,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const data = (await resp.json().catch(() => ({}))) as T & { ok?: boolean; error?: string };
    if (!resp.ok || data.ok === false) {
      return {
        ok: false,
        workerOffline: resp.status === 503,
        error: data.error || `Voice worker returned HTTP ${resp.status}.`,
      };
    }
    return { ok: true, data };
  } catch (err) {
    return {
      ok: false,
      workerOffline: true,
      error: `Unable to reach PyTgCalls voice worker: ${err instanceof Error ? err.message : 'network error'}`,
    };
  } finally {
    clearTimeout(timer);
  }
}

export function resolvePlayableStreamUrlForWorker(params: {
  trackId?: number | null;
  sourceType: string;
  externalUrl?: string | null;
}): string | null {
  if (params.sourceType === 'url' && params.externalUrl) {
    return params.externalUrl;
  }
  if (params.trackId) {
    const baseUrl = getPublicWebsiteUrl() || process.env.APP_URL?.trim().replace(/\/+$/, '');
    if (!baseUrl) return null;
    const token = createSignedStreamToken(params.trackId, 14400);
    return `${baseUrl}/api/music/tracks/${params.trackId}/stream?sig=${encodeURIComponent(token)}`;
  }
  return null;
}

export async function getOrCreateVoiceSession(groupId: number, telegramChatId: string) {
  const existing = await db
    .select()
    .from(musicVoiceSessions)
    .where(eq(musicVoiceSessions.groupId, groupId))
    .limit(1);
  if (existing.length > 0) return existing[0];
  const settings = await getOrCreateMusicGroupSettings(groupId);
  const [inserted] = await db
    .insert(musicVoiceSessions)
    .values({
      groupId,
      telegramChatId,
      status: 'idle',
      volume: settings.defaultVolume,
    })
    .onConflictDoNothing()
    .returning();
  if (inserted) return inserted;
  const retry = await db
    .select()
    .from(musicVoiceSessions)
    .where(eq(musicVoiceSessions.groupId, groupId))
    .limit(1);
  return retry[0];
}

export async function enqueueVoiceTrack(params: {
  groupId: number;
  telegramChatId: string;
  trackId?: number | null;
  title: string;
  artist: string;
  sourceType: 'upload' | 'url';
  sourceRef: string;
  durationSeconds: number;
  requestedByTelegramUserId?: string | null;
  requestedByName?: string | null;
  actorUid?: string | null;
}): Promise<{
  ok: boolean;
  queuedOnly?: boolean;
  workerOffline?: boolean;
  session: typeof musicVoiceSessions.$inferSelect;
  queueItem: typeof musicQueueItems.$inferSelect;
  error?: string;
}> {
  const [settings, session] = await Promise.all([
    getOrCreateMusicGroupSettings(params.groupId),
    getOrCreateVoiceSession(params.groupId, params.telegramChatId),
  ]);

  const queuedRows = await db
    .select({ id: musicQueueItems.id, position: musicQueueItems.position })
    .from(musicQueueItems)
    .where(and(eq(musicQueueItems.groupId, params.groupId), eq(musicQueueItems.status, 'queued')))
    .orderBy(asc(musicQueueItems.position));

  if (queuedRows.length >= settings.maxQueueSize) {
    throw new Error(`Queue is full (${settings.maxQueueSize} tracks maximum for this group).`);
  }

  const nextPos = queuedRows.length > 0 ? queuedRows[queuedRows.length - 1].position + 1 : 1;

  // If voice chat is already actively playing or paused, append to queue
  if (session.status === 'playing' || session.status === 'paused') {
    const [item] = await db
      .insert(musicQueueItems)
      .values({
        groupId: params.groupId,
        telegramChatId: params.telegramChatId,
        trackId: params.trackId ?? null,
        title: params.title,
        artist: params.artist,
        sourceType: params.sourceType,
        sourceRef: params.sourceRef,
        durationSeconds: params.durationSeconds,
        position: nextPos,
        requestedByTelegramUserId: params.requestedByTelegramUserId ?? null,
        requestedByName: params.requestedByName ?? null,
        status: 'queued',
      })
      .returning();

    await writeMusicLog({
      event: 'vc_track_queued',
      message: `Queued "${params.title}" at position #${nextPos}`,
      groupId: params.groupId,
      trackId: params.trackId ?? null,
      actorUid: params.actorUid ?? null,
      actorTelegramId: params.requestedByTelegramUserId ?? null,
    });

    return { ok: true, queuedOnly: true, session, queueItem: item };
  }

  // Otherwise attempt to start real voice chat playback via PyTgCalls worker
  const [item] = await db
    .insert(musicQueueItems)
    .values({
      groupId: params.groupId,
      telegramChatId: params.telegramChatId,
      trackId: params.trackId ?? null,
      title: params.title,
      artist: params.artist,
      sourceType: params.sourceType,
      sourceRef: params.sourceRef,
      durationSeconds: params.durationSeconds,
      position: nextPos,
      requestedByTelegramUserId: params.requestedByTelegramUserId ?? null,
      requestedByName: params.requestedByName ?? null,
      status: 'queued',
    })
    .returning();

  const streamUrl =
    params.sourceType === 'url'
      ? params.sourceRef
      : resolvePlayableStreamUrlForWorker({
          trackId: params.trackId,
          sourceType: params.sourceType,
          externalUrl: null,
        });

  if (!streamUrl) {
    const [updatedSession] = await db
      .update(musicVoiceSessions)
      .set({
        status: 'error',
        lastError: 'Public HTTPS stream URL is required so the voice worker can fetch uploaded audio.',
        updatedAt: new Date(),
      })
      .where(eq(musicVoiceSessions.groupId, params.groupId))
      .returning();
    return {
      ok: false,
      session: updatedSession,
      queueItem: item,
      error: 'Public HTTPS APP_URL / PUBLIC_WEB_URL is required for the voice worker to stream uploaded audio.',
    };
  }

  const workerRes = await callVoiceWorker<{ workerSessionId?: string; volume?: number }>(
    '/voice/play',
    {
      telegramChatId: params.telegramChatId,
      streamUrl,
      title: params.title,
      volume: Math.min(session.volume || settings.defaultVolume, settings.maxVolume),
      seekSeconds: 0,
    }
  );

  if (!workerRes.ok) {
    // Mark this attempt failed so /queue does not accumulate phantom unplayed items
    await db
      .update(musicQueueItems)
      .set({ status: 'failed' })
      .where(eq(musicQueueItems.id, item.id));

    const nextStatus = workerRes.workerOffline ? 'worker_offline' : 'error';
    const [updatedSession] = await db
      .update(musicVoiceSessions)
      .set({
        status: nextStatus,
        lastError: workerRes.error,
        updatedAt: new Date(),
      })
      .where(eq(musicVoiceSessions.groupId, params.groupId))
      .returning();

    await writeMusicLog({
      level: 'warn',
      event: workerRes.workerOffline ? 'vc_worker_offline' : 'vc_play_failed',
      message: workerRes.error,
      groupId: params.groupId,
      trackId: params.trackId ?? null,
      actorUid: params.actorUid ?? null,
      actorTelegramId: params.requestedByTelegramUserId ?? null,
    });

    return {
      ok: false,
      workerOffline: workerRes.workerOffline,
      session: updatedSession,
      queueItem: { ...item, status: 'failed' },
      error: workerRes.error,
    };
  }

  // Real playback started on PyTgCalls worker!
  await db
    .update(musicQueueItems)
    .set({ status: 'playing' })
    .where(eq(musicQueueItems.id, item.id));

  const [updatedSession] = await db
    .update(musicVoiceSessions)
    .set({
      status: 'playing',
      currentTrackId: params.trackId ?? null,
      currentTitle: params.title,
      currentArtist: params.artist,
      currentSourceUrl: streamUrl,
      currentDurationSeconds: params.durationSeconds,
      positionSeconds: 0,
      isMuted: false,
      startedByTelegramUserId: params.requestedByTelegramUserId ?? null,
      startedByName: params.requestedByName ?? null,
      workerSessionId: workerRes.data.workerSessionId ?? null,
      lastError: null,
      startedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(musicVoiceSessions.groupId, params.groupId))
    .returning();

  await db.insert(musicPlaybackHistory).values({
    trackId: params.trackId ?? null,
    trackTitle: params.title,
    trackArtist: params.artist,
    sessionSource: 'telegram_vc',
    userUid: params.actorUid ?? null,
    telegramUserId: params.requestedByTelegramUserId ?? null,
    groupId: params.groupId,
    durationSeconds: params.durationSeconds,
  });

  if (params.trackId) {
    await db
      .update(musicTracks)
      .set({ playCount: sql`${musicTracks.playCount} + 1`, updatedAt: new Date() })
      .where(eq(musicTracks.id, params.trackId));
  }

  await writeMusicLog({
    event: 'vc_play_started',
    message: `Started voice playback of "${params.title}"`,
    groupId: params.groupId,
    trackId: params.trackId ?? null,
    actorUid: params.actorUid ?? null,
    actorTelegramId: params.requestedByTelegramUserId ?? null,
  });

  return { ok: true, queuedOnly: false, session: updatedSession, queueItem: { ...item, status: 'playing' } };
}

export async function advanceVoiceQueue(params: {
  groupId: number;
  telegramChatId: string;
  reason: 'skip' | 'track_ended';
  actorUid?: string | null;
  actorTelegramId?: string | null;
}): Promise<{
  ok: boolean;
  ended?: boolean;
  workerOffline?: boolean;
  session: typeof musicVoiceSessions.$inferSelect;
  nextTrackTitle?: string;
  error?: string;
}> {
  const session = await getOrCreateVoiceSession(params.groupId, params.telegramChatId);

  // Mark currently playing queue item completed/skipped
  const finishedItems = await db
    .update(musicQueueItems)
    .set({ status: params.reason === 'skip' ? 'skipped' : 'played' })
    .where(and(eq(musicQueueItems.groupId, params.groupId), eq(musicQueueItems.status, 'playing')))
    .returning();

  // Handle single-track loop on natural track end
  if (params.reason === 'track_ended' && session.loopMode === 'track' && session.currentSourceUrl && session.currentTitle) {
    const replayRes = await callVoiceWorker<{ workerSessionId?: string }>('/voice/play', {
      telegramChatId: params.telegramChatId,
      streamUrl: session.currentSourceUrl,
      title: session.currentTitle,
      volume: session.volume,
      seekSeconds: 0,
    });
    if (replayRes.ok) {
      const [replayed] = await db
        .update(musicVoiceSessions)
        .set({ status: 'playing', positionSeconds: 0, startedAt: new Date(), updatedAt: new Date() })
        .where(eq(musicVoiceSessions.groupId, params.groupId))
        .returning();
      return { ok: true, session: replayed, nextTrackTitle: session.currentTitle };
    }
  }

  // Handle full-queue loop: append the just-finished item to the end of the queue
  if (params.reason === 'track_ended' && session.loopMode === 'queue' && finishedItems[0]) {
    const prev = finishedItems[0];
    const [maxRow] = await db
      .select({ maxPos: sql<number>`coalesce(max(${musicQueueItems.position}), 0)::int` })
      .from(musicQueueItems)
      .where(and(eq(musicQueueItems.groupId, params.groupId), eq(musicQueueItems.status, 'queued')));
    await db.insert(musicQueueItems).values({
      groupId: prev.groupId,
      telegramChatId: prev.telegramChatId,
      trackId: prev.trackId,
      title: prev.title,
      artist: prev.artist,
      sourceType: prev.sourceType,
      sourceRef: prev.sourceRef,
      durationSeconds: prev.durationSeconds,
      position: (maxRow?.maxPos ?? 0) + 1,
      requestedByTelegramUserId: prev.requestedByTelegramUserId,
      requestedByName: prev.requestedByName,
      status: 'queued',
    });
  }

  // Pick next queued item
  const queued = await db
    .select()
    .from(musicQueueItems)
    .where(and(eq(musicQueueItems.groupId, params.groupId), eq(musicQueueItems.status, 'queued')))
    .orderBy(asc(musicQueueItems.position));

  if (queued.length === 0) {
    // Cleanly stop voice chat when queue finishes
    await callVoiceWorker('/voice/stop', { telegramChatId: params.telegramChatId });
    const [stopped] = await db
      .update(musicVoiceSessions)
      .set({
        status: 'idle',
        currentTrackId: null,
        currentTitle: null,
        currentArtist: null,
        currentSourceUrl: null,
        currentDurationSeconds: 0,
        positionSeconds: 0,
        workerSessionId: null,
        lastError: null,
        updatedAt: new Date(),
      })
      .where(eq(musicVoiceSessions.groupId, params.groupId))
      .returning();

    await writeMusicLog({
      event: 'vc_queue_completed',
      message: 'Voice queue completed and assistant left voice chat cleanly.',
      groupId: params.groupId,
      actorUid: params.actorUid ?? null,
      actorTelegramId: params.actorTelegramId ?? null,
    });

    return { ok: true, ended: true, session: stopped };
  }

  const nextItem = session.isShuffled
    ? queued[Math.floor(Math.random() * queued.length)]
    : queued[0];

  const streamUrl =
    nextItem.sourceType === 'url'
      ? nextItem.sourceRef
      : resolvePlayableStreamUrlForWorker({
          trackId: nextItem.trackId,
          sourceType: nextItem.sourceType,
        });

  if (!streamUrl) {
    return { ok: false, session, error: 'Next track stream URL could not be resolved.' };
  }

  const workerRes = await callVoiceWorker<{ workerSessionId?: string }>('/voice/play', {
    telegramChatId: params.telegramChatId,
    streamUrl,
    title: nextItem.title,
    volume: session.volume,
    seekSeconds: 0,
  });

  if (!workerRes.ok) {
    const [errSession] = await db
      .update(musicVoiceSessions)
      .set({
        status: workerRes.workerOffline ? 'worker_offline' : 'error',
        lastError: workerRes.error,
        updatedAt: new Date(),
      })
      .where(eq(musicVoiceSessions.groupId, params.groupId))
      .returning();
    return {
      ok: false,
      workerOffline: workerRes.workerOffline,
      session: errSession,
      error: workerRes.error,
    };
  }

  await db
    .update(musicQueueItems)
    .set({ status: 'playing' })
    .where(eq(musicQueueItems.id, nextItem.id));

  const [updated] = await db
    .update(musicVoiceSessions)
    .set({
      status: 'playing',
      currentTrackId: nextItem.trackId,
      currentTitle: nextItem.title,
      currentArtist: nextItem.artist,
      currentSourceUrl: streamUrl,
      currentDurationSeconds: nextItem.durationSeconds,
      positionSeconds: 0,
      isMuted: false,
      workerSessionId: workerRes.data.workerSessionId ?? session.workerSessionId,
      lastError: null,
      startedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(musicVoiceSessions.groupId, params.groupId))
    .returning();

  await db.insert(musicPlaybackHistory).values({
    trackId: nextItem.trackId,
    trackTitle: nextItem.title,
    trackArtist: nextItem.artist,
    sessionSource: 'telegram_vc',
    userUid: params.actorUid ?? null,
    telegramUserId: params.actorTelegramId ?? null,
    groupId: params.groupId,
    durationSeconds: nextItem.durationSeconds,
  });

  return { ok: true, session: updated, nextTrackTitle: nextItem.title };
}

export async function controlVoiceSession(params: {
  groupId: number;
  telegramChatId: string;
  action: 'pause' | 'resume' | 'stop' | 'mute' | 'unmute' | 'volume' | 'replay' | 'seek' | 'shuffle' | 'loop';
  value?: number | string;
  actorUid?: string | null;
  actorTelegramId?: string | null;
}): Promise<{
  ok: boolean;
  workerOffline?: boolean;
  session: typeof musicVoiceSessions.$inferSelect;
  message: string;
}> {
  const [settings, session] = await Promise.all([
    getOrCreateMusicGroupSettings(params.groupId),
    getOrCreateVoiceSession(params.groupId, params.telegramChatId),
  ]);

  // Queue-level toggles work directly on persistent PostgreSQL state
  if (params.action === 'shuffle') {
    const nextShuffled = !session.isShuffled;
    const [updated] = await db
      .update(musicVoiceSessions)
      .set({ isShuffled: nextShuffled, updatedAt: new Date() })
      .where(eq(musicVoiceSessions.groupId, params.groupId))
      .returning();
    return {
      ok: true,
      session: updated,
      message: `Queue shuffle ${nextShuffled ? 'ENABLED' : 'DISABLED'}.`,
    };
  }

  if (params.action === 'loop') {
    const requested = typeof params.value === 'string' ? params.value.toLowerCase() : '';
    const nextMode =
      requested === 'off' || requested === 'track' || requested === 'queue'
        ? requested
        : session.loopMode === 'off'
        ? 'track'
        : session.loopMode === 'track'
        ? 'queue'
        : 'off';
    const [updated] = await db
      .update(musicVoiceSessions)
      .set({ loopMode: nextMode, updatedAt: new Date() })
      .where(eq(musicVoiceSessions.groupId, params.groupId))
      .returning();
    return {
      ok: true,
      session: updated,
      message: `Loop mode set to ${nextMode.toUpperCase()}.`,
    };
  }

  if (params.action === 'stop') {
    const workerRes = await callVoiceWorker('/voice/stop', { telegramChatId: params.telegramChatId });
    await db
      .update(musicQueueItems)
      .set({ status: 'removed' })
      .where(
        and(
          eq(musicQueueItems.groupId, params.groupId),
          sql`${musicQueueItems.status} IN ('queued', 'playing')`
        )
      );
    const [updated] = await db
      .update(musicVoiceSessions)
      .set({
        status: 'idle',
        currentTrackId: null,
        currentTitle: null,
        currentArtist: null,
        currentSourceUrl: null,
        currentDurationSeconds: 0,
        positionSeconds: 0,
        isMuted: false,
        workerSessionId: null,
        lastError: workerRes.ok ? null : workerRes.error,
        updatedAt: new Date(),
      })
      .where(eq(musicVoiceSessions.groupId, params.groupId))
      .returning();

    await writeMusicLog({
      event: 'vc_stopped',
      message: 'Voice session stopped and queue cleared.',
      groupId: params.groupId,
      actorUid: params.actorUid ?? null,
      actorTelegramId: params.actorTelegramId ?? null,
    });

    return {
      ok: true,
      workerOffline: !workerRes.ok && workerRes.workerOffline,
      session: updated,
      message: workerRes.ok
        ? 'Voice chat playback stopped, queue cleared, and assistant disconnected.'
        : 'Voice queue cleared and local session reset (voice worker was offline).',
    };
  }

  if (params.action === 'replay' || params.action === 'seek') {
    if (!session.currentSourceUrl || !session.currentTitle) {
      return { ok: false, session, message: 'No active track is loaded in this group voice chat.' };
    }
    const targetSec =
      params.action === 'replay' ? 0 : Math.max(0, Math.round(Number(params.value || 0)));
    const workerRes = await callVoiceWorker<{ workerSessionId?: string }>('/voice/play', {
      telegramChatId: params.telegramChatId,
      streamUrl: session.currentSourceUrl,
      title: session.currentTitle,
      volume: session.volume,
      seekSeconds: targetSec,
    });
    if (!workerRes.ok) {
      return {
        ok: false,
        workerOffline: workerRes.workerOffline,
        session,
        message: workerRes.error,
      };
    }
    const [updated] = await db
      .update(musicVoiceSessions)
      .set({
        status: 'playing',
        positionSeconds: targetSec,
        startedAt: new Date(Date.now() - targetSec * 1000),
        lastError: null,
        updatedAt: new Date(),
      })
      .where(eq(musicVoiceSessions.groupId, params.groupId))
      .returning();
    return {
      ok: true,
      session: updated,
      message:
        params.action === 'replay'
          ? `Replaying "${session.currentTitle}" from 0:00.`
          : `Seeked "${session.currentTitle}" to ${targetSec}s.`,
    };
  }

  if (params.action === 'volume') {
    const requestedVol = Math.round(Number(params.value ?? 100));
    if (!Number.isFinite(requestedVol) || requestedVol < 1 || requestedVol > settings.maxVolume) {
      return {
        ok: false,
        session,
        message: `Volume must be between 1 and ${settings.maxVolume} for this group.`,
      };
    }
    const workerRes = await callVoiceWorker('/voice/volume', {
      telegramChatId: params.telegramChatId,
      volume: requestedVol,
    });
    if (!workerRes.ok) {
      return {
        ok: false,
        workerOffline: workerRes.workerOffline,
        session,
        message: workerRes.error,
      };
    }
    const [updated] = await db
      .update(musicVoiceSessions)
      .set({ volume: requestedVol, updatedAt: new Date() })
      .where(eq(musicVoiceSessions.groupId, params.groupId))
      .returning();
    return { ok: true, session: updated, message: `Voice chat volume set to ${requestedVol}%.` };
  }

  // pause | resume | mute | unmute
  const workerRes = await callVoiceWorker(`/voice/${params.action}`, {
    telegramChatId: params.telegramChatId,
  });
  if (!workerRes.ok) {
    return {
      ok: false,
      workerOffline: workerRes.workerOffline,
      session,
      message: workerRes.error,
    };
  }

  const patch: Record<string, unknown> = { lastError: null, updatedAt: new Date() };
  if (params.action === 'pause') patch.status = 'paused';
  if (params.action === 'resume') patch.status = 'playing';
  if (params.action === 'mute') patch.isMuted = true;
  if (params.action === 'unmute') patch.isMuted = false;

  const [updated] = await db
    .update(musicVoiceSessions)
    .set(patch)
    .where(eq(musicVoiceSessions.groupId, params.groupId))
    .returning();

  const labelMap: Record<string, string> = {
    pause: 'Voice chat playback paused.',
    resume: 'Voice chat playback resumed.',
    mute: 'Voice chat stream muted.',
    unmute: 'Voice chat stream unmuted.',
  };

  return { ok: true, session: updated, message: labelMap[params.action] };
}

export async function listActiveVoiceSessionsWithGroups() {
  const rows = await db
    .select({
      session: musicVoiceSessions,
      groupTitle: groups.title,
      groupUsername: groups.username,
    })
    .from(musicVoiceSessions)
    .innerJoin(groups, eq(musicVoiceSessions.groupId, groups.id))
    .orderBy(desc(musicVoiceSessions.updatedAt))
    .limit(50);

  return rows.map((r) => ({
    ...r.session,
    groupTitle: r.groupTitle,
    groupUsername: r.groupUsername,
  }));
}
