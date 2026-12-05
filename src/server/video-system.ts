/**
 * KRISH GROUP RANKING PRO — Video Center & Per-Group Video Queue Engine
 * Handles /vplay, /vsearch, /vinfo, /vqueue, /vstop, /vhelp and /api/videos/*
 * Includes HTTP 206 Range streaming, path.resolve confinement, and SSRF protection.
 */

import crypto from 'crypto';
import fs from 'fs/promises';
import fsSync from 'fs';
import path from 'path';
import express, { type Express } from 'express';
import { and, desc, eq, ilike, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.ts';
import { groups, videoItems, videoQueueItems } from '../db/schema.ts';
import { requireAuth, type AuthRequest } from '../middleware/auth.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import { formatBotCard, formatDurationCompact } from './bot-reply-formatter.ts';
import type { BroadcastCommandMessage } from './broadcast-commands.ts';
import { isPublicHttpsUrl, sendTelegramVideo } from './telegram.ts';

export const VIDEO_COMMAND_NAMES = new Set<string>([
  'vplay',
  'vsearch',
  'vinfo',
  'vqueue',
  'vstop',
  'vhelp',
]);

const VIDEO_STORAGE_ROOT = path.resolve(process.cwd(), '.data', 'media', 'videos');

const ALLOWED_VIDEO_MIMES: Record<string, string> = {
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
};

function resolveConfinedVideoPath(storageKey: string): string | null {
  const safeKey = path.basename(storageKey);
  if (!safeKey || safeKey !== storageKey) return null;
  const full = path.resolve(VIDEO_STORAGE_ROOT, safeKey);
  if (!full.startsWith(VIDEO_STORAGE_ROOT + path.sep)) {
    return null;
  }
  return full;
}

function toVideoDto(item: typeof videoItems.$inferSelect, viewerUid?: string | null, isAdmin = false) {
  const streamUrl =
    item.sourceType === 'upload' && item.storageKey
      ? `/api/videos/stream/${item.id}`
      : item.externalUrl || '';
  return {
    id: item.id,
    title: item.title,
    description: item.description,
    category: item.category,
    sourceType: item.sourceType,
    mimeType: item.mimeType,
    fileSizeBytes: item.fileSizeBytes,
    durationSeconds: item.durationSeconds,
    visibility: item.visibility,
    playCount: item.playCount,
    streamUrl,
    thumbnailUrl: item.thumbnailUrl,
    canManage: isAdmin || Boolean(viewerUid && item.ownerUid === viewerUid),
    createdAt: item.createdAt.toISOString(),
  };
}

export async function handleVideoBotCommand(params: {
  command: string;
  rawArgsText: string;
  args: string[];
  message: BroadcastCommandMessage;
  ensureGroupRegistered: (chatId: string) => Promise<typeof groups.$inferSelect | null>;
}): Promise<{ replyText?: string; alreadySentMessageId?: number }> {
  const chat = params.message.chat;
  const isGroup = chat.type === 'group' || chat.type === 'supergroup';
  const query = params.rawArgsText.trim();

  if (params.command === 'vhelp') {
    return {
      replyText: formatBotCard({
        theme: 'video',
        title: 'Video Center Command Guide',
        statusBadge: '6 COMMANDS',
        lines: [
          '• <code>/vsearch &lt;query&gt;</code> — Search videos in the Video Center library',
          '• <code>/vplay &lt;title | ID | https://mp4-url&gt;</code> — Send playable video &amp; enqueue for group',
          '• <code>/vinfo &lt;id | title&gt;</code> — Show video duration, format, plays &amp; source details',
          '• <code>/vqueue</code> — View active video queue for this group',
          '• <code>/vstop</code> — Clear active video queue for this group',
        ],
        footer: 'Full HTML5 Video Center available on the web dashboard.',
      }),
    };
  }

  if (params.command === 'vsearch') {
    const matches = query
      ? await db
          .select()
          .from(videoItems)
          .where(
            and(
              eq(videoItems.isActive, true),
              eq(videoItems.visibility, 'public'),
              or(
                ilike(videoItems.title, `%${query}%`),
                ilike(videoItems.category, `%${query}%`)
              )
            )
          )
          .orderBy(desc(videoItems.playCount))
          .limit(8)
      : await db
          .select()
          .from(videoItems)
          .where(and(eq(videoItems.isActive, true), eq(videoItems.visibility, 'public')))
          .orderBy(desc(videoItems.createdAt))
          .limit(8);

    if (matches.length === 0) {
      return {
        replyText: formatBotCard({
          theme: 'video',
          title: 'Video Library Search',
          statusBadge: '0 RESULTS',
          lines: [
            query
              ? `No videos matched <code>${escapeHtml(query)}</code>.`
              : 'No public videos have been uploaded to Video Center yet.',
            'Upload MP4/WebM videos or register direct HTTPS streams from the Video Center page.',
          ],
        }),
      };
    }

    return {
      replyText: formatBotCard({
        theme: 'video',
        title: query ? `Video Search: ${query}` : 'Latest Video Library',
        statusBadge: `${matches.length} FOUND`,
        lines: matches.map(
          (v, idx) =>
            `${idx + 1}. <b>#${v.id} ${escapeHtml(v.title)}</b> · ${formatDurationCompact(v.durationSeconds)} · <i>${escapeHtml(v.category)}</i>`
        ),
        footer: 'Run /vplay <id or title> to play & enqueue.',
      }),
    };
  }

  if (params.command === 'vinfo') {
    if (!query) {
      return {
        replyText: formatBotCard({
          theme: 'error',
          title: 'Video Query Required',
          lines: ['<b>Usage:</b> <code>/vinfo &lt;video_id or title&gt;</code>'],
        }),
      };
    }
    const byId = /^\d+$/.test(query)
      ? await db.select().from(videoItems).where(eq(videoItems.id, Number(query))).limit(1)
      : await db
          .select()
          .from(videoItems)
          .where(and(eq(videoItems.isActive, true), ilike(videoItems.title, `%${query}%`)))
          .limit(1);

    const v = byId[0];
    if (!v) {
      return {
        replyText: formatBotCard({
          theme: 'error',
          title: 'Video Not Found',
          lines: [`No active video matched <code>${escapeHtml(query)}</code>.`],
        }),
      };
    }
    return {
      replyText: formatBotCard({
        theme: 'video',
        title: v.title,
        statusBadge: v.sourceType.toUpperCase(),
        lines: [
          `• ID: <code>#${v.id}</code> · Category: <b>${escapeHtml(v.category)}</b>`,
          `• Duration: <b>${formatDurationCompact(v.durationSeconds)}</b> · Plays: <b>${v.playCount}</b>`,
          `• Format: <code>${escapeHtml(v.mimeType)}</code>`,
          v.description ? `• Details: ${escapeHtml(v.description.slice(0, 180))}` : '',
        ],
      }),
    };
  }

  if (params.command === 'vqueue') {
    if (!isGroup) {
      return {
        replyText: formatBotCard({
          theme: 'video',
          title: 'Group Chat Required',
          lines: ['Run <code>/vqueue</code> inside a Telegram group to inspect its video queue.'],
        }),
      };
    }
    const group = await params.ensureGroupRegistered(String(chat.id));
    if (!group) {
      return {
        replyText: formatBotCard({
          theme: 'error',
          title: 'Group Not Verified',
          lines: ['Unable to verify this group.'],
        }),
      };
    }
    const items = await db
      .select()
      .from(videoQueueItems)
      .where(
        and(
          eq(videoQueueItems.groupId, group.id),
          or(eq(videoQueueItems.status, 'playing'), eq(videoQueueItems.status, 'queued'))
        )
      )
      .orderBy(videoQueueItems.position)
      .limit(20);

    return {
      replyText: formatBotCard({
        theme: 'video',
        title: `Video Queue — ${group.title}`,
        statusBadge: `${items.length} ITEMS`,
        lines:
          items.length === 0
            ? ['Queue is currently empty. Add videos with <code>/vplay &lt;title|id|https_url&gt;</code>.']
            : items.map(
                (q, idx) =>
                  `${idx === 0 ? '▶️' : `${idx + 1}.`} <b>${escapeHtml(q.title)}</b> (${formatDurationCompact(q.durationSeconds)})`
              ),
      }),
    };
  }

  if (params.command === 'vstop') {
    if (!isGroup) {
      return {
        replyText: formatBotCard({
          theme: 'video',
          title: 'Group Chat Required',
          lines: ['Run <code>/vstop</code> inside a Telegram group to clear its video queue.'],
        }),
      };
    }
    const group = await params.ensureGroupRegistered(String(chat.id));
    if (!group) {
      return {
        replyText: formatBotCard({
          theme: 'error',
          title: 'Group Not Verified',
          lines: ['Unable to verify this group.'],
        }),
      };
    }
    await db
      .update(videoQueueItems)
      .set({ status: 'stopped' })
      .where(
        and(
          eq(videoQueueItems.groupId, group.id),
          or(eq(videoQueueItems.status, 'playing'), eq(videoQueueItems.status, 'queued'))
        )
      );
    return {
      replyText: formatBotCard({
        theme: 'video',
        title: 'Group Video Queue Cleared',
        statusBadge: 'STOPPED',
        lines: [`Stopped and cleared active video queue for <b>${escapeHtml(group.title)}</b>.`],
      }),
    };
  }

  // /vplay
  if (!query) {
    return {
      replyText: formatBotCard({
        theme: 'error',
        title: 'Video Input Required',
        lines: [
          '<b>Usage:</b> <code>/vplay &lt;video_id | title | https://direct-mp4-url&gt;</code>',
          '<i>Note: YouTube links are not scraped; use uploaded Video Center items or direct HTTPS MP4 URLs.</i>',
        ],
      }),
    };
  }

  let matchedVideo: typeof videoItems.$inferSelect | null = null;
  let directExternalUrl: string | null = null;
  let videoTitle = query;

  if (/^https?:\/\//i.test(query)) {
    if (!isPublicHttpsUrl(query)) {
      return {
        replyText: formatBotCard({
          theme: 'error',
          title: 'Invalid Video URL',
          lines: ['Only public <code>https://</code> direct video URLs are permitted.'],
        }),
      };
    }
    if (/(?:youtube\.com|youtu\.be|spotify\.com|music\.apple\.com)/i.test(query)) {
      return {
        replyText: formatBotCard({
          theme: 'error',
          title: 'Unsupported Third-Party Link',
          statusBadge: 'POLICY',
          lines: [
            'Third-party YouTube/Spotify links are not scraped or transcoded by this bot.',
            'Upload MP4/WebM files in the <b>Video Center</b> or provide a direct <code>.mp4</code> HTTPS URL.',
          ],
        }),
      };
    }
    directExternalUrl = query;
    videoTitle = query.split('/').pop()?.slice(0, 64) || 'External HTTPS Video';
  } else if (/^\d+$/.test(query)) {
    const rows = await db
      .select()
      .from(videoItems)
      .where(and(eq(videoItems.id, Number(query)), eq(videoItems.isActive, true)))
      .limit(1);
    matchedVideo = rows[0] ?? null;
  } else {
    const rows = await db
      .select()
      .from(videoItems)
      .where(
        and(
          eq(videoItems.isActive, true),
          eq(videoItems.visibility, 'public'),
          ilike(videoItems.title, `%${query}%`)
        )
      )
      .orderBy(desc(videoItems.playCount))
      .limit(1);
    matchedVideo = rows[0] ?? null;
  }

  if (!matchedVideo && !directExternalUrl) {
    return {
      replyText: formatBotCard({
        theme: 'error',
        title: 'Video Not Found',
        lines: [
          `No video matched <code>${escapeHtml(query)}</code> in the Video Center library.`,
          'Upload a video on the web dashboard or provide a direct <code>https://...mp4</code> URL.',
        ],
      }),
    };
  }

  if (matchedVideo) {
    videoTitle = matchedVideo.title;
  }

  // Enqueue for group if in a group chat
  if (isGroup) {
    const group = await params.ensureGroupRegistered(String(chat.id));
    if (group) {
      const [maxPosRow] = await db
        .select({ maxPos: sql<number>`coalesce(max(${videoQueueItems.position}), 0)::int` })
        .from(videoQueueItems)
        .where(eq(videoQueueItems.groupId, group.id));

      await db.insert(videoQueueItems).values({
        groupId: group.id,
        telegramChatId: String(chat.id),
        videoId: matchedVideo?.id ?? null,
        title: videoTitle,
        sourceType: matchedVideo?.sourceType || 'url',
        sourceRef: matchedVideo
          ? matchedVideo.externalUrl || `/api/videos/stream/${matchedVideo.id}`
          : directExternalUrl!,
        durationSeconds: matchedVideo?.durationSeconds ?? 0,
        position: (maxPosRow?.maxPos ?? 0) + 1,
        requestedByTelegramId: params.message.from?.id ? String(params.message.from.id) : null,
        requestedByName: params.message.from?.first_name || 'Member',
        status: 'playing',
      });
    }
  }

  // Actually deliver video in Telegram chat if uploaded on disk (<= 45MB) or Telegram file_id or HTTPS URL
  const caption = formatBotCard({
    theme: 'video',
    title: videoTitle,
    statusBadge: 'NOW PLAYING',
    lines: [
      matchedVideo ? `• Library ID: <code>#${matchedVideo.id}</code>` : '• Source: Direct HTTPS',
      `• Requested By: <b>${escapeHtml(params.message.from?.first_name || 'Member')}</b>`,
    ],
  });

  if (matchedVideo?.telegramFileId) {
    const sendRes = await sendTelegramVideo({
      chatId: chat.id,
      videoUrlOrFileId: matchedVideo.telegramFileId,
      caption,
      duration: matchedVideo.durationSeconds,
      replyToMessageId: isGroup ? params.message.message_id : undefined,
    });
    if (sendRes.ok) {
      await db
        .update(videoItems)
        .set({ playCount: sql`${videoItems.playCount} + 1` })
        .where(eq(videoItems.id, matchedVideo.id));
      return { alreadySentMessageId: sendRes.messageId };
    }
  } else if (matchedVideo?.sourceType === 'upload' && matchedVideo.storageKey) {
    const diskPath = resolveConfinedVideoPath(matchedVideo.storageKey);
    if (diskPath && fsSync.existsSync(diskPath)) {
      const buf = await fs.readFile(diskPath);
      if (buf.byteLength <= 45 * 1024 * 1024) {
        const sendRes = await sendTelegramVideo({
          chatId: chat.id,
          videoBuffer: buf,
          filename: matchedVideo.storageKey,
          mimeType: matchedVideo.mimeType,
          caption,
          duration: matchedVideo.durationSeconds,
          replyToMessageId: isGroup ? params.message.message_id : undefined,
        });
        if (sendRes.ok) {
          await db
            .update(videoItems)
            .set({
              playCount: sql`${videoItems.playCount} + 1`,
              ...(sendRes.fileId ? { telegramFileId: sendRes.fileId } : {}),
            })
            .where(eq(videoItems.id, matchedVideo.id));
          return { alreadySentMessageId: sendRes.messageId };
        }
      }
    }
  } else if (directExternalUrl || matchedVideo?.externalUrl) {
    const targetUrl = directExternalUrl || matchedVideo!.externalUrl!;
    const sendRes = await sendTelegramVideo({
      chatId: chat.id,
      videoUrlOrFileId: targetUrl,
      caption,
      replyToMessageId: isGroup ? params.message.message_id : undefined,
    });
    if (sendRes.ok) {
      if (matchedVideo) {
        await db
          .update(videoItems)
          .set({ playCount: sql`${videoItems.playCount} + 1` })
          .where(eq(videoItems.id, matchedVideo.id));
      }
      return { alreadySentMessageId: sendRes.messageId };
    }
  }

  return {
    replyText: formatBotCard({
      theme: 'video',
      title: `Queued: ${videoTitle}`,
      statusBadge: 'WEB & QUEUE READY',
      lines: [
        `• Tracked in Video Center queue for this chat.`,
        '<i>Note: Telegram Bot API could not attach the raw media stream directly; play smoothly inside the Video Center dashboard player.</i>',
      ],
    }),
  };
}

export function registerVideoRoutes(app: Express) {
  app.get('/api/videos', async (req: AuthRequest, res) => {
    try {
      const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
      const isAdmin = req.profile?.role === 'admin';
      const uid = req.profile?.uid ?? null;

      const allVideos = await db
        .select()
        .from(videoItems)
        .where(
          search
            ? and(
                eq(videoItems.isActive, true),
                or(ilike(videoItems.title, `%${search}%`), ilike(videoItems.category, `%${search}%`))
              )
            : eq(videoItems.isActive, true)
        )
        .orderBy(desc(videoItems.createdAt))
        .limit(80);

      const visibleVideos = allVideos.filter(
        (v) => v.visibility === 'public' || isAdmin || (uid && v.ownerUid === uid)
      );

      const [queueRows, groupRows] = await Promise.all([
        db
          .select()
          .from(videoQueueItems)
          .where(or(eq(videoQueueItems.status, 'playing'), eq(videoQueueItems.status, 'queued')))
          .orderBy(videoQueueItems.position)
          .limit(50),
        db
          .select({
            id: groups.id,
            title: groups.title,
            telegramChatId: groups.telegramChatId,
            registeredByUid: groups.registeredByUid,
          })
          .from(groups)
          .where(eq(groups.isActive, true))
          .orderBy(desc(groups.allTimeScore))
          .limit(50),
      ]);

      const groupMap = new Map(groupRows.map((g) => [g.id, g.title]));
      const managedGroups = isAdmin
        ? groupRows
        : uid
        ? groupRows.filter((g) => g.registeredByUid === uid)
        : groupRows.slice(0, 15);

      res.json({
        videos: visibleVideos.map((v) => toVideoDto(v, uid, isAdmin)),
        queue: queueRows.map((q) => ({
          id: q.id,
          groupId: q.groupId,
          groupTitle: groupMap.get(q.groupId) || `Group #${q.groupId}`,
          telegramChatId: q.telegramChatId,
          videoId: q.videoId,
          title: q.title,
          sourceType: q.sourceType,
          sourceRef: q.sourceRef,
          durationSeconds: q.durationSeconds,
          position: q.position,
          requestedByName: q.requestedByName,
          status: q.status,
          createdAt: q.createdAt.toISOString(),
        })),
        groups: managedGroups.map((g) => ({
          id: g.id,
          title: g.title,
          telegramChatId: g.telegramChatId,
        })),
      });
    } catch (err) {
      console.error('[Videos] List error:', err);
      res.status(500).json({ error: 'Unable to load Video Center.' });
    }
  });

  // HTTP 206 Byte-Range streaming with path confinement
  app.get('/api/videos/stream/:id', async (req: AuthRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid video ID.' });
      return;
    }

    const [item] = await db.select().from(videoItems).where(eq(videoItems.id, id)).limit(1);
    if (!item || !item.isActive || !item.storageKey) {
      res.status(404).json({ error: 'Video stream not found.' });
      return;
    }
    if (
      item.visibility === 'private' &&
      req.profile?.role !== 'admin' &&
      item.ownerUid !== req.profile?.uid
    ) {
      res.status(403).json({ error: 'Private video access denied.' });
      return;
    }

    const diskPath = resolveConfinedVideoPath(item.storageKey);
    if (!diskPath || !fsSync.existsSync(diskPath)) {
      res.status(404).json({ error: 'Video file missing on storage disk.' });
      return;
    }

    const stat = await fs.stat(diskPath);
    const fileSize = stat.size;
    const range = req.headers.range;

    if (range) {
      const parts = range.replace(/bytes=/, '').split('-');
      const start = parseInt(parts[0], 10);
      const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;
      if (Number.isNaN(start) || start >= fileSize || end >= fileSize || start > end) {
        res.status(416).setHeader('Content-Range', `bytes */${fileSize}`).end();
        return;
      }
      const chunkSize = end - start + 1;
      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${fileSize}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': chunkSize,
        'Content-Type': item.mimeType || 'video/mp4',
      });
      fsSync.createReadStream(diskPath, { start, end }).pipe(res);
      return;
    }

    res.writeHead(200, {
      'Content-Length': fileSize,
      'Content-Type': item.mimeType || 'video/mp4',
      'Accept-Ranges': 'bytes',
    });
    fsSync.createReadStream(diskPath).pipe(res);
  });

  const uploadVideoSchema = z.object({
    title: z.string().trim().min(1).max(120),
    description: z.string().trim().max(500).optional(),
    category: z.string().trim().max(60).optional(),
    sourceType: z.enum(['upload', 'url']),
    externalUrl: z.string().trim().max(1024).optional(),
    videoBase64: z.string().optional(),
    mimeType: z.string().trim().max(80).optional(),
    durationSeconds: z.number().int().min(0).max(36000).optional(),
  });

  app.post(
    '/api/videos/upload',
    requireAuth,
    express.json({ limit: '45mb' }),
    async (req: AuthRequest, res) => {
      const parsed = uploadVideoSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid video payload.' });
        return;
      }

      try {
        let storageKey: string | null = null;
        let externalUrl: string | null = null;
        let fileSizeBytes = 0;
        let mimeType = parsed.data.mimeType || 'video/mp4';

        if (parsed.data.sourceType === 'upload') {
          if (!parsed.data.videoBase64) {
            res.status(400).json({ error: 'Video file base64 data is required for direct upload.' });
            return;
          }
          const ext = ALLOWED_VIDEO_MIMES[mimeType] || 'mp4';
          mimeType = ALLOWED_VIDEO_MIMES[mimeType] ? mimeType : 'video/mp4';
          const rawB64 = parsed.data.videoBase64.replace(/^data:[^;]+;base64,/, '');
          const buf = Buffer.from(rawB64, 'base64');
          if (buf.byteLength === 0 || buf.byteLength > 30 * 1024 * 1024) {
            res.status(400).json({ error: 'Video file must be non-empty and under 30 MB.' });
            return;
          }
          await fs.mkdir(VIDEO_STORAGE_ROOT, { recursive: true });
          const safeFilename = `vid_${Date.now()}_${crypto.randomBytes(6).toString('hex')}.${ext}`;
          const targetPath = resolveConfinedVideoPath(safeFilename);
          if (!targetPath) {
            res.status(400).json({ error: 'Invalid storage filename generated.' });
            return;
          }
          await fs.writeFile(targetPath, buf);
          storageKey = safeFilename;
          fileSizeBytes = buf.byteLength;
        } else {
          if (!parsed.data.externalUrl || !isPublicHttpsUrl(parsed.data.externalUrl)) {
            res.status(400).json({ error: 'Provide a valid public HTTPS video stream URL.' });
            return;
          }
          externalUrl = parsed.data.externalUrl;
        }

        const [created] = await db
          .insert(videoItems)
          .values({
            title: parsed.data.title,
            description: parsed.data.description || '',
            category: parsed.data.category || 'General',
            sourceType: parsed.data.sourceType,
            storageKey,
            externalUrl,
            mimeType,
            fileSizeBytes,
            durationSeconds: parsed.data.durationSeconds ?? 0,
            visibility: 'public',
            ownerUid: req.profile!.uid,
          })
          .returning();

        res.status(201).json({
          video: toVideoDto(created, req.profile!.uid, req.profile!.role === 'admin'),
        });
      } catch (err) {
        console.error('[Videos] Upload error:', err);
        res.status(500).json({ error: 'Unable to store video item.' });
      }
    }
  );

  app.post('/api/videos/:id/play-event', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid video ID.' });
      return;
    }
    await db
      .update(videoItems)
      .set({ playCount: sql`${videoItems.playCount} + 1` })
      .where(eq(videoItems.id, id));
    res.json({ ok: true });
  });

  app.delete('/api/videos/:id', requireAuth, async (req: AuthRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid video ID.' });
      return;
    }
    const [existing] = await db.select().from(videoItems).where(eq(videoItems.id, id)).limit(1);
    if (!existing) {
      res.status(404).json({ error: 'Video not found.' });
      return;
    }
    if (req.profile?.role !== 'admin' && existing.ownerUid !== req.profile?.uid) {
      res.status(403).json({ error: 'Permission denied.' });
      return;
    }

    if (existing.storageKey) {
      const diskPath = resolveConfinedVideoPath(existing.storageKey);
      if (diskPath) {
        await fs.unlink(diskPath).catch(() => {});
      }
    }

    await db.delete(videoItems).where(eq(videoItems.id, id));
    res.json({ ok: true });
  });

  app.post('/api/videos/queue/:groupId', requireAuth, async (req: AuthRequest, res) => {
    const groupId = Number(req.params.groupId);
    const videoId = Number(req.body?.videoId);
    if (!Number.isInteger(groupId) || !Number.isInteger(videoId)) {
      res.status(400).json({ error: 'Valid groupId and videoId are required.' });
      return;
    }

    const [[group], [video]] = await Promise.all([
      db.select().from(groups).where(eq(groups.id, groupId)).limit(1),
      db.select().from(videoItems).where(eq(videoItems.id, videoId)).limit(1),
    ]);

    if (!group || !video) {
      res.status(404).json({ error: 'Group or video not found.' });
      return;
    }
    if (req.profile?.role !== 'admin' && group.registeredByUid !== req.profile?.uid) {
      res.status(403).json({ error: 'Only the group owner or admin may modify this queue.' });
      return;
    }

    const [maxPos] = await db
      .select({ m: sql<number>`coalesce(max(${videoQueueItems.position}), 0)::int` })
      .from(videoQueueItems)
      .where(eq(videoQueueItems.groupId, group.id));

    const [queued] = await db
      .insert(videoQueueItems)
      .values({
        groupId: group.id,
        telegramChatId: group.telegramChatId,
        videoId: video.id,
        title: video.title,
        sourceType: video.sourceType,
        sourceRef: video.externalUrl || `/api/videos/stream/${video.id}`,
        durationSeconds: video.durationSeconds,
        position: (maxPos?.m ?? 0) + 1,
        requestedByName: req.profile?.displayName || req.profile?.email || 'Dashboard',
        status: 'queued',
      })
      .returning();

    res.status(201).json({ queueItem: queued });
  });

  app.post('/api/videos/queue/:groupId/stop', requireAuth, async (req: AuthRequest, res) => {
    const groupId = Number(req.params.groupId);
    if (!Number.isInteger(groupId)) {
      res.status(400).json({ error: 'Invalid group ID.' });
      return;
    }
    const [group] = await db.select().from(groups).where(eq(groups.id, groupId)).limit(1);
    if (!group) {
      res.status(404).json({ error: 'Group not found.' });
      return;
    }
    if (req.profile?.role !== 'admin' && group.registeredByUid !== req.profile?.uid) {
      res.status(403).json({ error: 'Only the group owner or admin may clear this queue.' });
      return;
    }

    await db
      .update(videoQueueItems)
      .set({ status: 'stopped' })
      .where(
        and(
          eq(videoQueueItems.groupId, group.id),
          or(eq(videoQueueItems.status, 'playing'), eq(videoQueueItems.status, 'queued'))
        )
      );

    res.json({ ok: true });
  });
}
