import express from 'express';
import fs from 'fs';
import { and, asc, desc, eq, ilike, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.ts';
import {
  groups,
  musicLogs,
  musicPlaybackHistory,
  musicPlaylists,
  musicPlaylistTracks,
  musicQueueItems,
  musicTracks,
  musicVoiceSessions,
} from '../db/schema.ts';
import { writeAuditLog } from '../db/users.ts';
import { type AuthRequest, optionalAuth, requireAdmin, requireAuth } from '../middleware/auth.ts';
import {
  createSignedStreamToken,
  deleteStoredMusicFiles,
  resolveSafeMusicAudioPath,
  resolveSafeMusicCoverPath,
  saveUploadedAudioFile,
  saveUploadedCoverImage,
  validateAuthorizedAudioUrl,
  verifySignedStreamToken,
} from './music-storage.ts';
import {
  advanceVoiceQueue,
  checkVoiceWorkerHealth,
  controlVoiceSession,
  enqueueVoiceTrack,
  fetchVoiceWorkerLogs,
  getMusicMaintenanceMode,
  getOrCreateMusicGroupSettings,
  listActiveVoiceSessionsWithGroups,
  setMusicMaintenanceMode,
  updateMusicGroupSettings,
  verifyMusicWorkerCallbackSecret,
  writeMusicLog,
} from './music-voice-bridge.ts';
import { getIntegrationStatus } from './telegram.ts';
import { getTelegramPollerStatus } from './telegram-poller.ts';

function serializeTrack(
  t: typeof musicTracks.$inferSelect,
  viewerUid?: string | null,
  viewerIsAdmin = false
) {
  const isOwner = Boolean(viewerUid && t.ownerUid === viewerUid);
  const canManage = isOwner || viewerIsAdmin;
  const sigParam =
    t.visibility === 'private' && canManage
      ? `?sig=${encodeURIComponent(createSignedStreamToken(t.id, 7200))}`
      : '';
  const streamUrl =
    t.sourceType === 'url' && t.externalUrl
      ? t.externalUrl
      : `/api/music/tracks/${t.id}/stream${sigParam}`;
  const coverUrl = t.coverStorageKey
    ? `/api/music/tracks/${t.id}/cover`
    : t.coverUrl || null;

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
    streamUrl,
    coverUrl,
    canManage,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
  };
}

export function registerMusicRoutes(app: express.Express) {
  const uploadJsonParser = express.json({ limit: '40mb' });

  // 1. Music Dashboard Overview (KPIs, Worker Health, Recently Played, Storage Usage)
  app.get('/api/music/dashboard', optionalAuth, async (req: AuthRequest, res) => {
    try {
      const viewerUid = req.user?.uid ?? null;
      const isAdmin = req.user?.role === 'admin';

      const trackVisibilityFilter = isAdmin
        ? eq(musicTracks.isActive, true)
        : viewerUid
        ? and(
            eq(musicTracks.isActive, true),
            or(eq(musicTracks.visibility, 'public'), eq(musicTracks.ownerUid, viewerUid))
          )
        : and(eq(musicTracks.isActive, true), eq(musicTracks.visibility, 'public'));

      const [
        [trackSummary],
        [playlistCount],
        [groupCount],
        recentHistory,
        voiceSessions,
        workerHealth,
        maintenance,
        integrationStatus,
      ] = await Promise.all([
        db
          .select({
            totalTracks: sql<number>`count(*)::int`,
            totalBytes: sql<number>`coalesce(sum(${musicTracks.fileSizeBytes}), 0)::bigint`,
            totalPlays: sql<number>`coalesce(sum(${musicTracks.playCount}), 0)::int`,
          })
          .from(musicTracks)
          .where(trackVisibilityFilter),
        db
          .select({ cnt: sql<number>`count(*)::int` })
          .from(musicPlaylists)
          .where(
            isAdmin
              ? undefined
              : viewerUid
              ? or(eq(musicPlaylists.isPublic, true), eq(musicPlaylists.ownerUid, viewerUid))
              : eq(musicPlaylists.isPublic, true)
          ),
        db
          .select({ cnt: sql<number>`count(*)::int` })
          .from(groups)
          .where(eq(groups.isActive, true)),
        db
          .select()
          .from(musicPlaybackHistory)
          .where(
            viewerUid && !isAdmin
              ? or(
                  eq(musicPlaybackHistory.userUid, viewerUid),
                  eq(musicPlaybackHistory.sessionSource, 'telegram_vc')
                )
              : undefined
          )
          .orderBy(desc(musicPlaybackHistory.playedAt))
          .limit(20),
        listActiveVoiceSessionsWithGroups(),
        checkVoiceWorkerHealth(),
        getMusicMaintenanceMode(),
        getIntegrationStatus(false),
      ]);

      const pollerStatus = getTelegramPollerStatus();
      const activeVoiceCount = voiceSessions.filter(
        (s) => s.status === 'playing' || s.status === 'paused'
      ).length;

      res.json({
        stats: {
          totalTracks: trackSummary?.totalTracks ?? 0,
          totalPlaylists: playlistCount?.cnt ?? 0,
          totalPlays: trackSummary?.totalPlays ?? 0,
          activeVoiceSessions: activeVoiceCount,
          connectedGroupsCount: groupCount?.cnt ?? 0,
          storageUsedBytes: Number(trackSummary?.totalBytes ?? 0),
        },
        telegramBot: {
          connected: integrationStatus.botConnected,
          status: integrationStatus.status,
          username: integrationStatus.bot?.username ?? null,
          firstName: integrationStatus.bot?.firstName ?? null,
          webhookConnected: integrationStatus.webhookConnected,
          pollerActive: pollerStatus.started && !pollerStatus.pausedForWebhook,
          reason: integrationStatus.reason,
          checkedAt: integrationStatus.checkedAt,
        },
        workerHealth,
        maintenance,
        voiceSessions,
        recentHistory,
      });
    } catch (err) {
      console.error('[Music Dashboard Error]', err);
      res.status(500).json({ error: 'Unable to load music dashboard.' });
    }
  });

  // 2. List & Search Music Tracks (Strictly filters private tracks to owner/admin)
  app.get('/api/music/tracks', optionalAuth, async (req: AuthRequest, res) => {
    try {
      const viewerUid = req.user?.uid ?? null;
      const isAdmin = req.user?.role === 'admin';
      const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
      const category = typeof req.query.category === 'string' ? req.query.category.trim() : '';
      const scope = typeof req.query.scope === 'string' ? req.query.scope.trim() : 'all';

      const conditions = [eq(musicTracks.isActive, true)];
      if (scope === 'mine' && viewerUid) {
        conditions.push(eq(musicTracks.ownerUid, viewerUid));
      } else if (!isAdmin) {
        if (viewerUid) {
          conditions.push(
            or(eq(musicTracks.visibility, 'public'), eq(musicTracks.ownerUid, viewerUid))!
          );
        } else {
          conditions.push(eq(musicTracks.visibility, 'public'));
        }
      }

      if (category && category !== 'All') {
        conditions.push(eq(musicTracks.category, category));
      }
      if (search) {
        const pattern = `%${search}%`;
        conditions.push(
          or(
            ilike(musicTracks.title, pattern),
            ilike(musicTracks.artist, pattern),
            ilike(musicTracks.album, pattern),
            ilike(musicTracks.category, pattern)
          )!
        );
      }

      const rows = await db
        .select()
        .from(musicTracks)
        .where(and(...conditions))
        .orderBy(desc(musicTracks.createdAt))
        .limit(200);

      const categoriesSet = new Set<string>(['General', 'Electronic', 'Lo-Fi', 'Hip-Hop', 'Pop', 'Classical', 'Podcast', 'Ambient']);
      for (const r of rows) {
        if (r.category) categoriesSet.add(r.category);
      }

      res.json({
        tracks: rows.map((t) => serializeTrack(t, viewerUid, isAdmin)),
        categories: Array.from(categoriesSet),
      });
    } catch (err) {
      console.error('[Music Tracks List Error]', err);
      res.status(500).json({ error: 'Unable to load music library.' });
    }
  });

  // 3. Upload Audio Track OR Register Authorized Audio URL + Optional Album Cover
  const uploadTrackSchema = z.object({
    title: z.string().trim().min(1).max(140),
    artist: z.string().trim().min(1).max(100).default('Unknown Artist'),
    album: z.string().trim().max(100).optional().default('Single'),
    category: z.string().trim().max(50).optional().default('General'),
    visibility: z.enum(['public', 'private']).default('public'),
    copyrightConfirmed: z.literal(true),
    sourceType: z.enum(['upload', 'url']).default('upload'),
    externalUrl: z.string().trim().optional(),
    audioBase64: z.string().optional(),
    audioMimeType: z.string().optional(),
    durationSeconds: z.number().int().min(0).max(86400).optional(),
    coverBase64: z.string().optional(),
    coverMimeType: z.string().optional(),
  });

  app.post('/api/music/tracks/upload', uploadJsonParser, requireAuth, async (req: AuthRequest, res) => {
    try {
      const parsed = uploadTrackSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error:
            'Please provide a valid song title, confirm copyright ownership/authorization, and attach a valid audio file or public HTTPS audio URL.',
        });
        return;
      }

      const data = parsed.data;
      let storageKey: string | null = null;
      let storageBackend: 'local_disk' | 'external_url' = 'local_disk';
      let externalUrl: string | null = null;
      let mimeType = 'audio/mpeg';
      let fileSizeBytes = 0;
      let durationSeconds = data.durationSeconds || 0;

      if (data.sourceType === 'url') {
        const checked = validateAuthorizedAudioUrl(data.externalUrl || '');
        if (!checked.ok) {
          res.status(400).json({ error: checked.error });
          return;
        }
        storageBackend = 'external_url';
        externalUrl = checked.url;
      } else {
        if (!data.audioBase64 || !data.audioMimeType) {
          res.status(400).json({ error: 'Audio file data and MIME type are required.' });
          return;
        }
        const saved = await saveUploadedAudioFile({
          base64Data: data.audioBase64,
          mimeType: data.audioMimeType,
          declaredDurationSeconds: data.durationSeconds,
        });
        if (!saved.ok) {
          res.status(400).json({ error: saved.error });
          return;
        }
        storageKey = saved.storageKey;
        storageBackend = saved.storageBackend;
        mimeType = saved.mimeType;
        fileSizeBytes = saved.fileSizeBytes;
        durationSeconds = saved.durationSeconds;
      }

      let coverStorageKey: string | null = null;
      if (data.coverBase64 && data.coverMimeType) {
        const savedCover = await saveUploadedCoverImage({
          base64Data: data.coverBase64,
          mimeType: data.coverMimeType,
        });
        if (!savedCover.ok) {
          await deleteStoredMusicFiles({ storageKey });
          res.status(400).json({ error: savedCover.error });
          return;
        }
        coverStorageKey = savedCover.coverStorageKey;
        fileSizeBytes += savedCover.fileSizeBytes;
      }

      const [inserted] = await db
        .insert(musicTracks)
        .values({
          title: data.title,
          artist: data.artist,
          album: data.album || 'Single',
          category: data.category || 'General',
          sourceType: data.sourceType,
          storageBackend,
          storageKey,
          externalUrl,
          coverStorageKey,
          mimeType,
          fileSizeBytes,
          durationSeconds,
          visibility: data.visibility,
          copyrightConfirmed: true,
          ownerUid: req.user!.uid,
          isActive: true,
        })
        .returning();

      await writeMusicLog({
        event: 'track_uploaded',
        message: `Uploaded "${inserted.title}" (${inserted.visibility}, ${inserted.sourceType})`,
        trackId: inserted.id,
        actorUid: req.user!.uid,
      });

      res.status(201).json({
        track: serializeTrack(inserted, req.user!.uid, req.user!.role === 'admin'),
      });
    } catch (err) {
      console.error('[Music Upload Error]', err);
      res.status(500).json({ error: 'Unable to save music track.' });
    }
  });

  // 4. Edit Track Metadata (Owner or Admin only)
  const editTrackSchema = z.object({
    title: z.string().trim().min(1).max(140).optional(),
    artist: z.string().trim().min(1).max(100).optional(),
    album: z.string().trim().min(1).max(100).optional(),
    category: z.string().trim().min(1).max(50).optional(),
    visibility: z.enum(['public', 'private']).optional(),
  });

  app.patch('/api/music/tracks/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const trackId = Number(req.params.id);
      if (!Number.isInteger(trackId) || trackId <= 0) {
        res.status(400).json({ error: 'Invalid track ID.' });
        return;
      }
      const existingRows = await db
        .select()
        .from(musicTracks)
        .where(eq(musicTracks.id, trackId))
        .limit(1);
      const track = existingRows[0];
      if (!track) {
        res.status(404).json({ error: 'Track not found.' });
        return;
      }
      if (track.ownerUid !== req.user!.uid && req.user!.role !== 'admin') {
        res.status(403).json({ error: 'You are not authorized to edit this track.' });
        return;
      }

      const parsed = editTrackSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid track details.' });
        return;
      }

      const [updated] = await db
        .update(musicTracks)
        .set({ ...parsed.data, updatedAt: new Date() })
        .where(eq(musicTracks.id, trackId))
        .returning();

      res.json({
        track: serializeTrack(updated, req.user!.uid, req.user!.role === 'admin'),
      });
    } catch (err) {
      console.error('[Music Edit Track Error]', err);
      res.status(500).json({ error: 'Unable to update track.' });
    }
  });

  // 5. Delete Authorized Track + Stored Files (Owner or Admin only)
  app.delete('/api/music/tracks/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const trackId = Number(req.params.id);
      if (!Number.isInteger(trackId) || trackId <= 0) {
        res.status(400).json({ error: 'Invalid track ID.' });
        return;
      }
      const existingRows = await db
        .select()
        .from(musicTracks)
        .where(eq(musicTracks.id, trackId))
        .limit(1);
      const track = existingRows[0];
      if (!track) {
        res.status(404).json({ error: 'Track not found.' });
        return;
      }
      if (track.ownerUid !== req.user!.uid && req.user!.role !== 'admin') {
        res.status(403).json({ error: 'You are not authorized to delete this track.' });
        return;
      }

      await db.delete(musicTracks).where(eq(musicTracks.id, trackId));
      await deleteStoredMusicFiles({
        storageKey: track.storageKey,
        coverStorageKey: track.coverStorageKey,
      });

      await writeMusicLog({
        event: 'track_deleted',
        message: `Deleted track #${track.id}: ${track.title}`,
        actorUid: req.user!.uid,
      });

      res.json({ ok: true, deletedId: trackId });
    } catch (err) {
      console.error('[Music Delete Track Error]', err);
      res.status(500).json({ error: 'Unable to delete track.' });
    }
  });

  // 6. Real HTTP Range Audio Streaming Endpoint (206 Partial Content + Private Track Protection)
  app.get('/api/music/tracks/:id/stream', optionalAuth, async (req: AuthRequest, res) => {
    try {
      const trackId = Number(req.params.id);
      if (!Number.isInteger(trackId) || trackId <= 0) {
        res.status(400).json({ error: 'Invalid track ID.' });
        return;
      }

      const rows = await db
        .select()
        .from(musicTracks)
        .where(and(eq(musicTracks.id, trackId), eq(musicTracks.isActive, true)))
        .limit(1);
      const track = rows[0];
      if (!track) {
        res.status(404).json({ error: 'Audio track not found.' });
        return;
      }

      // Strict privacy enforcement for private user uploads
      if (track.visibility === 'private') {
        const sig = typeof req.query.sig === 'string' ? req.query.sig : undefined;
        const hasValidSig = verifySignedStreamToken(sig, track.id);
        const isOwnerOrAdmin = Boolean(
          req.user && (req.user.uid === track.ownerUid || req.user.role === 'admin')
        );
        if (!hasValidSig && !isOwnerOrAdmin) {
          res.status(403).json({ error: 'Private audio track access denied.' });
          return;
        }
      }

      if (track.sourceType === 'url' && track.externalUrl) {
        res.redirect(302, track.externalUrl);
        return;
      }

      if (!track.storageKey) {
        res.status(404).json({ error: 'No stored audio file for this track.' });
        return;
      }

      const audioPath = resolveSafeMusicAudioPath(track.storageKey);
      if (!audioPath || !fs.existsSync(audioPath)) {
        res.status(404).json({ error: 'Stored audio file not found.' });
        return;
      }

      const stat = await fs.promises.stat(audioPath);
      const fileSize = stat.size;
      const range = req.headers.range;

      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Content-Type', track.mimeType || 'audio/mpeg');
      res.setHeader(
        'Cache-Control',
        track.visibility === 'private' ? 'private, max-age=300' : 'public, max-age=3600'
      );

      if (range) {
        const match = range.match(/bytes=(\d*)-(\d*)/);
        if (!match) {
          res.status(416).setHeader('Content-Range', `bytes */${fileSize}`).end();
          return;
        }
        const start = match[1] ? parseInt(match[1], 10) : 0;
        const end = match[2] ? Math.min(parseInt(match[2], 10), fileSize - 1) : fileSize - 1;
        if (start >= fileSize || start > end) {
          res.status(416).setHeader('Content-Range', `bytes */${fileSize}`).end();
          return;
        }
        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${fileSize}`);
        res.setHeader('Content-Length', String(end - start + 1));
        fs.createReadStream(audioPath, { start, end }).pipe(res);
        return;
      }

      res.status(200);
      res.setHeader('Content-Length', String(fileSize));
      fs.createReadStream(audioPath).pipe(res);
    } catch (err) {
      console.error('[Music Stream Error]', err);
      res.status(500).json({ error: 'Unable to stream audio.' });
    }
  });

  // 7. Serve Uploaded Album Cover Artwork
  app.get('/api/music/tracks/:id/cover', optionalAuth, async (req: AuthRequest, res) => {
    try {
      const trackId = Number(req.params.id);
      if (!Number.isInteger(trackId) || trackId <= 0) {
        res.status(400).end();
        return;
      }
      const rows = await db
        .select()
        .from(musicTracks)
        .where(eq(musicTracks.id, trackId))
        .limit(1);
      const track = rows[0];
      if (!track || !track.coverStorageKey) {
        res.status(404).end();
        return;
      }
      if (
        track.visibility === 'private' &&
        (!req.user || (req.user.uid !== track.ownerUid && req.user.role !== 'admin'))
      ) {
        res.status(403).end();
        return;
      }
      const coverPath = resolveSafeMusicCoverPath(track.coverStorageKey);
      if (!coverPath || !fs.existsSync(coverPath)) {
        res.status(404).end();
        return;
      }
      const ext = track.coverStorageKey.split('.').pop()?.toLowerCase();
      const contentType =
        ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'public, max-age=86400');
      fs.createReadStream(coverPath).pipe(res);
    } catch {
      res.status(500).end();
    }
  });

  // 8. Record Website Playback History Event (Separate Session From Telegram VC)
  app.post('/api/music/tracks/:id/play-event', optionalAuth, async (req: AuthRequest, res) => {
    try {
      const trackId = Number(req.params.id);
      if (!Number.isInteger(trackId) || trackId <= 0) {
        res.status(400).json({ error: 'Invalid track ID.' });
        return;
      }
      const rows = await db
        .select()
        .from(musicTracks)
        .where(and(eq(musicTracks.id, trackId), eq(musicTracks.isActive, true)))
        .limit(1);
      const track = rows[0];
      if (!track) {
        res.status(404).json({ error: 'Track not found.' });
        return;
      }
      if (
        track.visibility === 'private' &&
        (!req.user || (req.user.uid !== track.ownerUid && req.user.role !== 'admin'))
      ) {
        res.status(403).json({ error: 'Private track access denied.' });
        return;
      }

      await Promise.all([
        db
          .update(musicTracks)
          .set({ playCount: sql`${musicTracks.playCount} + 1` })
          .where(eq(musicTracks.id, track.id)),
        db.insert(musicPlaybackHistory).values({
          trackId: track.id,
          trackTitle: track.title,
          trackArtist: track.artist,
          sessionSource: 'web',
          userUid: req.user?.uid ?? null,
          durationSeconds: track.durationSeconds,
        }),
      ]);

      res.json({ ok: true });
    } catch (err) {
      console.error('[Music Play Event Error]', err);
      res.status(500).json({ error: 'Unable to record playback.' });
    }
  });

  // 9. Playlists CRUD & Track Membership
  app.get('/api/music/playlists', optionalAuth, async (req: AuthRequest, res) => {
    try {
      const viewerUid = req.user?.uid ?? null;
      const isAdmin = req.user?.role === 'admin';

      const playlists = await db
        .select()
        .from(musicPlaylists)
        .where(
          isAdmin
            ? undefined
            : viewerUid
            ? or(eq(musicPlaylists.isPublic, true), eq(musicPlaylists.ownerUid, viewerUid))
            : eq(musicPlaylists.isPublic, true)
        )
        .orderBy(desc(musicPlaylists.updatedAt))
        .limit(100);

      const allMappings = await db
        .select({
          playlistId: musicPlaylistTracks.playlistId,
          position: musicPlaylistTracks.position,
          track: musicTracks,
        })
        .from(musicPlaylistTracks)
        .innerJoin(musicTracks, eq(musicPlaylistTracks.trackId, musicTracks.id))
        .where(eq(musicTracks.isActive, true))
        .orderBy(asc(musicPlaylistTracks.position));

      const mapByPlaylist = new Map<number, ReturnType<typeof serializeTrack>[]>();
      for (const row of allMappings) {
        if (
          row.track.visibility === 'private' &&
          !isAdmin &&
          row.track.ownerUid !== viewerUid
        ) {
          continue;
        }
        const list = mapByPlaylist.get(row.playlistId) || [];
        list.push(serializeTrack(row.track, viewerUid, isAdmin));
        mapByPlaylist.set(row.playlistId, list);
      }

      res.json({
        playlists: playlists.map((p) => ({
          ...p,
          canManage: Boolean(isAdmin || (viewerUid && p.ownerUid === viewerUid)),
          tracks: mapByPlaylist.get(p.id) || [],
        })),
      });
    } catch (err) {
      console.error('[Music Playlists Error]', err);
      res.status(500).json({ error: 'Unable to load playlists.' });
    }
  });

  app.post('/api/music/playlists', requireAuth, async (req: AuthRequest, res) => {
    try {
      const schema = z.object({
        name: z.string().trim().min(1).max(100),
        description: z.string().trim().max(400).optional().default(''),
        isPublic: z.boolean().default(true),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Provide a valid playlist name.' });
        return;
      }
      const [created] = await db
        .insert(musicPlaylists)
        .values({
          name: parsed.data.name,
          description: parsed.data.description || null,
          isPublic: parsed.data.isPublic,
          ownerUid: req.user!.uid,
        })
        .returning();

      res.status(201).json({ playlist: { ...created, canManage: true, tracks: [] } });
    } catch (err) {
      console.error('[Create Playlist Error]', err);
      res.status(500).json({ error: 'Unable to create playlist.' });
    }
  });

  app.delete('/api/music/playlists/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const playlistId = Number(req.params.id);
      const rows = await db
        .select()
        .from(musicPlaylists)
        .where(eq(musicPlaylists.id, playlistId))
        .limit(1);
      if (!rows[0]) {
        res.status(404).json({ error: 'Playlist not found.' });
        return;
      }
      if (rows[0].ownerUid !== req.user!.uid && req.user!.role !== 'admin') {
        res.status(403).json({ error: 'Not authorized to delete this playlist.' });
        return;
      }
      await db.delete(musicPlaylists).where(eq(musicPlaylists.id, playlistId));
      res.json({ ok: true });
    } catch {
      res.status(500).json({ error: 'Unable to delete playlist.' });
    }
  });

  app.post('/api/music/playlists/:id/tracks', requireAuth, async (req: AuthRequest, res) => {
    try {
      const playlistId = Number(req.params.id);
      const trackId = Number(req.body?.trackId);
      if (!Number.isInteger(playlistId) || !Number.isInteger(trackId)) {
        res.status(400).json({ error: 'Valid playlistId and trackId required.' });
        return;
      }
      const plRows = await db
        .select()
        .from(musicPlaylists)
        .where(eq(musicPlaylists.id, playlistId))
        .limit(1);
      if (!plRows[0]) {
        res.status(404).json({ error: 'Playlist not found.' });
        return;
      }
      if (plRows[0].ownerUid !== req.user!.uid && req.user!.role !== 'admin') {
        res.status(403).json({ error: 'Not authorized to modify this playlist.' });
        return;
      }

      const [maxRow] = await db
        .select({ maxPos: sql<number>`coalesce(max(${musicPlaylistTracks.position}), 0)::int` })
        .from(musicPlaylistTracks)
        .where(eq(musicPlaylistTracks.playlistId, playlistId));

      await db
        .insert(musicPlaylistTracks)
        .values({
          playlistId,
          trackId,
          position: (maxRow?.maxPos ?? 0) + 1,
          addedByUid: req.user!.uid,
        })
        .onConflictDoNothing();

      await db
        .update(musicPlaylists)
        .set({ updatedAt: new Date() })
        .where(eq(musicPlaylists.id, playlistId));

      res.json({ ok: true });
    } catch {
      res.status(500).json({ error: 'Unable to add track to playlist.' });
    }
  });

  app.delete('/api/music/playlists/:id/tracks/:trackId', requireAuth, async (req: AuthRequest, res) => {
    try {
      const playlistId = Number(req.params.id);
      const trackId = Number(req.params.trackId);
      const plRows = await db
        .select()
        .from(musicPlaylists)
        .where(eq(musicPlaylists.id, playlistId))
        .limit(1);
      if (!plRows[0]) {
        res.status(404).json({ error: 'Playlist not found.' });
        return;
      }
      if (plRows[0].ownerUid !== req.user!.uid && req.user!.role !== 'admin') {
        res.status(403).json({ error: 'Not authorized to modify this playlist.' });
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
    } catch {
      res.status(500).json({ error: 'Unable to remove track from playlist.' });
    }
  });

  // 10a. Dedicated Real Worker Health & Assistant Authorization Endpoint
  app.get('/api/music/voice/health', optionalAuth, async (req: AuthRequest, res) => {
    try {
      const isAdmin = req.user?.role === 'admin';
      const [workerHealth, workerLogs] = await Promise.all([
        checkVoiceWorkerHealth(),
        isAdmin ? fetchVoiceWorkerLogs() : Promise.resolve([]),
      ]);
      res.json({
        ok: workerHealth.ready,
        workerHealth,
        ...(isAdmin ? { workerLogs } : {}),
      });
    } catch (err) {
      console.error('[Music Voice Health Error]', err);
      res.status(500).json({ ok: false, error: 'Unable to query voice worker health.' });
    }
  });

  // 10. Telegram Voice Chat Status, Authorized Groups, Remote Controls & Group Music Settings
  app.get('/api/music/voice/status', optionalAuth, async (req: AuthRequest, res) => {
    try {
      const viewerUid = req.user?.uid ?? null;
      const isAdmin = req.user?.role === 'admin';

      const [workerHealth, sessions, authorizedGroups, allActiveGroups] = await Promise.all([
        checkVoiceWorkerHealth(),
        listActiveVoiceSessionsWithGroups(),
        viewerUid
          ? db
              .select()
              .from(groups)
              .where(
                isAdmin
                  ? eq(groups.isActive, true)
                  : and(eq(groups.isActive, true), eq(groups.registeredByUid, viewerUid))
              )
              .orderBy(desc(groups.allTimeScore))
              .limit(50)
          : Promise.resolve([]),
        db
          .select({
            groupId: groups.id,
            title: groups.title,
            username: groups.username,
            memberCount: groups.memberCount,
            category: groups.category,
          })
          .from(groups)
          .where(eq(groups.isActive, true))
          .orderBy(desc(groups.allTimeScore))
          .limit(25),
      ]);

      const groupConfigs = await Promise.all(
        authorizedGroups.map(async (g) => {
          const [settings, queue] = await Promise.all([
            getOrCreateMusicGroupSettings(g.id),
            db
              .select()
              .from(musicQueueItems)
              .where(and(eq(musicQueueItems.groupId, g.id), eq(musicQueueItems.status, 'queued')))
              .orderBy(asc(musicQueueItems.position))
              .limit(20),
          ]);
          const session = sessions.find((s) => s.groupId === g.id) || null;
          return {
            groupId: g.id,
            title: g.title,
            username: g.username,
            telegramChatId: g.telegramChatId,
            memberCount: g.memberCount,
            settings,
            session,
            queue,
          };
        })
      );

      res.json({
        workerHealth,
        sessions,
        authorizedGroups: groupConfigs,
        connectedGroupsSummary: allActiveGroups,
      });
    } catch (err) {
      console.error('[Music Voice Status Error]', err);
      res.status(500).json({ error: 'Unable to fetch voice chat status.' });
    }
  });

  app.post('/api/music/voice/:groupId/control', requireAuth, async (req: AuthRequest, res) => {
    try {
      const groupId = Number(req.params.groupId);
      const groupRows = await db.select().from(groups).where(eq(groups.id, groupId)).limit(1);
      const group = groupRows[0];
      if (!group) {
        res.status(404).json({ error: 'Group not found.' });
        return;
      }
      if (group.registeredByUid !== req.user!.uid && req.user!.role !== 'admin') {
        res.status(403).json({ error: 'Only the group owner or platform admin can control this group voice chat.' });
        return;
      }

      const action = String(req.body?.action || '').toLowerCase();
      if (action === 'play') {
        const trackId = Number(req.body?.trackId);
        const trackRows = await db
          .select()
          .from(musicTracks)
          .where(and(eq(musicTracks.id, trackId), eq(musicTracks.isActive, true)))
          .limit(1);
        const track = trackRows[0];
        if (!track) {
          res.status(404).json({ error: 'Selected track not found.' });
          return;
        }
        if (
          track.visibility === 'private' &&
          track.ownerUid !== req.user!.uid &&
          req.user!.role !== 'admin'
        ) {
          res.status(403).json({ error: 'Cannot play another user private track.' });
          return;
        }

        const result = await enqueueVoiceTrack({
          groupId: group.id,
          telegramChatId: group.telegramChatId,
          trackId: track.id,
          title: track.title,
          artist: track.artist,
          sourceType: track.sourceType === 'url' ? 'url' : 'upload',
          sourceRef: track.sourceType === 'url' ? track.externalUrl || '' : track.storageKey || '',
          durationSeconds: track.durationSeconds,
          requestedByName: req.user!.displayName || req.user!.email,
          actorUid: req.user!.uid,
        });
        res.json(result);
        return;
      }

      if (action === 'skip') {
        const result = await advanceVoiceQueue({
          groupId: group.id,
          telegramChatId: group.telegramChatId,
          reason: 'skip',
          actorUid: req.user!.uid,
        });
        res.json(result);
        return;
      }

      if (action === 'clearqueue') {
        const removed = await db
          .update(musicQueueItems)
          .set({ status: 'removed' })
          .where(and(eq(musicQueueItems.groupId, group.id), eq(musicQueueItems.status, 'queued')))
          .returning({ id: musicQueueItems.id });
        await writeMusicLog({
          event: 'vc_queue_cleared',
          message: `Cleared ${removed.length} queued track(s) from web studio.`,
          groupId: group.id,
          actorUid: req.user!.uid,
        });
        res.json({ ok: true, clearedCount: removed.length });
        return;
      }

      if (action === 'remove') {
        const queueItemId = Number(req.body?.queueItemId);
        if (!Number.isInteger(queueItemId) || queueItemId <= 0) {
          res.status(400).json({ error: 'Valid queueItemId is required.' });
          return;
        }
        const [removedItem] = await db
          .update(musicQueueItems)
          .set({ status: 'removed' })
          .where(
            and(
              eq(musicQueueItems.id, queueItemId),
              eq(musicQueueItems.groupId, group.id),
              eq(musicQueueItems.status, 'queued')
            )
          )
          .returning();
        if (!removedItem) {
          res.status(404).json({ error: 'Queued track not found.' });
          return;
        }
        await writeMusicLog({
          event: 'vc_queue_item_removed',
          message: `Removed queued track "${removedItem.title}" from group queue.`,
          groupId: group.id,
          trackId: removedItem.trackId,
          actorUid: req.user!.uid,
        });
        res.json({ ok: true, removedId: removedItem.id });
        return;
      }

      const validActions = new Set([
        'pause',
        'resume',
        'stop',
        'mute',
        'unmute',
        'volume',
        'replay',
        'seek',
        'shuffle',
        'loop',
      ]);
      if (!validActions.has(action)) {
        res.status(400).json({ error: `Unsupported voice action: ${action}` });
        return;
      }

      const result = await controlVoiceSession({
        groupId: group.id,
        telegramChatId: group.telegramChatId,
        action: action as Parameters<typeof controlVoiceSession>[0]['action'],
        value: req.body?.value,
        actorUid: req.user!.uid,
      });
      res.json(result);
    } catch (err) {
      console.error('[Music Voice Control Error]', err);
      res.status(500).json({ error: err instanceof Error ? err.message : 'Voice control failed.' });
    }
  });

  app.patch('/api/music/voice/:groupId/settings', requireAuth, async (req: AuthRequest, res) => {
    try {
      const groupId = Number(req.params.groupId);
      const groupRows = await db.select().from(groups).where(eq(groups.id, groupId)).limit(1);
      const group = groupRows[0];
      if (!group) {
        res.status(404).json({ error: 'Group not found.' });
        return;
      }
      if (group.registeredByUid !== req.user!.uid && req.user!.role !== 'admin') {
        res.status(403).json({ error: 'Not authorized to update group music settings.' });
        return;
      }
      const updated = await updateMusicGroupSettings(group.id, req.body || {});
      res.json({ settings: updated });
    } catch {
      res.status(500).json({ error: 'Unable to save group music settings.' });
    }
  });

  // 11. Authenticated Callback Endpoint from Persistent Python PyTgCalls Voice Worker
  app.post('/api/music/worker/callback', async (req, res) => {
    const provided = req.header('X-Music-Worker-Secret');
    if (!verifyMusicWorkerCallbackSecret(provided)) {
      res.status(403).json({ error: 'Invalid voice worker secret.' });
      return;
    }

    const event = String(req.body?.event || '');
    const telegramChatId = String(req.body?.telegramChatId || '').trim();
    if (!telegramChatId) {
      res.status(400).json({ error: 'Missing telegramChatId.' });
      return;
    }

    try {
      const sessionRows = await db
        .select()
        .from(musicVoiceSessions)
        .where(eq(musicVoiceSessions.telegramChatId, telegramChatId))
        .limit(1);
      const session = sessionRows[0];
      if (!session) {
        res.json({ ok: true, ignored: true });
        return;
      }

      if (event === 'track_ended') {
        const result = await advanceVoiceQueue({
          groupId: session.groupId,
          telegramChatId,
          reason: 'track_ended',
        });
        res.json({ ok: true, result });
        return;
      }

      if (event === 'call_ended') {
        await db
          .update(musicVoiceSessions)
          .set({
            status: 'idle',
            currentTrackId: null,
            currentTitle: null,
            currentArtist: null,
            currentSourceUrl: null,
            workerSessionId: null,
            updatedAt: new Date(),
          })
          .where(eq(musicVoiceSessions.id, session.id));
        res.json({ ok: true });
        return;
      }

      res.json({ ok: true });
    } catch (err) {
      console.error('[Music Worker Callback Error]', err);
      res.status(500).json({ error: 'Worker callback processing failed.' });
    }
  });

  // 12. Admin Music Endpoints (Logs + Maintenance Toggle)
  app.get('/api/music/admin/logs', requireAuth, requireAdmin, async (_req: AuthRequest, res) => {
    try {
      const logs = await db
        .select()
        .from(musicLogs)
        .orderBy(desc(musicLogs.createdAt))
        .limit(100);
      res.json({ logs });
    } catch {
      res.status(500).json({ error: 'Unable to load music logs.' });
    }
  });

  app.post('/api/music/admin/maintenance', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    try {
      const enabled = Boolean(req.body?.enabled);
      const message = typeof req.body?.message === 'string' ? req.body.message : '';
      const state = await setMusicMaintenanceMode({
        enabled,
        message,
        updatedByUid: req.user!.uid,
      });
      await writeAuditLog({
        actorUid: req.user!.uid,
        actorEmail: req.user!.email,
        action: 'music_maintenance_updated',
        targetType: 'music_system',
        status: 'success',
        details: { enabled, message },
      });
      res.json({ maintenance: state });
    } catch {
      res.status(500).json({ error: 'Unable to update music maintenance mode.' });
    }
  });
}
