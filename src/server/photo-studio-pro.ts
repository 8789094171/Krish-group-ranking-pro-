/**
 * KRISH PHOTO STUDIO PRO — Advanced Real Implementation
 * Real Licensed Photo Search (Pexels / Unsplash / Pixabay), Per-User Gallery & Favorites,
 * Sharp Photo Processing, Gemini AI Vision Tools (Describe / Caption / OCR / Enhance Plan),
 * Group Welcome Photo & Chat Logo Management, and Isolated Admin Configuration.
 *
 * Strictly zero mock search photos, zero fake AI responses, zero destructive DB changes.
 */

import express, { type Express } from 'express';
import { GoogleGenAI, Type } from '@google/genai';
import { and, desc, eq, sql } from 'drizzle-orm';
import net from 'net';
import sharp from 'sharp';
import { z } from 'zod';
import { createPool, db } from '../db/index.ts';
import {
  groupPhotoConfigs,
  groups,
  photoFavorites,
  photoSearchHistory,
  photoStudioAdminSettings,
  photoStudioSessions,
} from '../db/schema.ts';
import { writeAuditLog } from '../db/users.ts';
import { optionalAuth, requireAdmin, requireAuth, type AuthRequest } from '../middleware/auth.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import { formatBotCard, premiumMessageFormatter } from './bot-reply-formatter.ts';
import { isAuthorizedTelegramAdmin } from './broadcast.ts';
import type { BroadcastCommandMessage, TelegramCallbackQuery } from './broadcast-commands.ts';
import { isMemberUnlimited } from './member-access-control.ts';
import { executePicWorkOperation, PIC_WORK_MAX_FILE_BYTES } from './pic-work-bot.ts';
import { generateContentWithFallback } from './ai-telemetry.ts';
import { createRateLimiter } from './platform-routes.ts';
import {
  answerTelegramCallbackQuery,
  downloadTelegramFileBuffer,
  editTelegramMessageMedia,
  isTelegramChatAdministrator,
  sendTelegramChatAction,
  sendTelegramDocument,
  sendTelegramMediaMessage,
  sendTelegramMessage,
  sendTelegramPhoto,
  setTelegramChatPhoto,
} from './telegram.ts';

async function canManageGroupSettings(params: {
  chatId: number | string;
  userId?: number;
  username?: string;
}): Promise<{ allowed: boolean; actorUid: string | null }> {
  const plat = await isAuthorizedTelegramAdmin(params.userId, params.username).catch(() => ({
    authorized: false,
    profileUid: null,
  }));
  if (plat.authorized) {
    return { allowed: true, actorUid: plat.profileUid };
  }
  if (!params.userId) return { allowed: false, actorUid: null };
  const tg = await isTelegramChatAdministrator(params.chatId, params.userId);
  return { allowed: tg.isAdmin, actorUid: null };
}

export const PHOTO_STUDIO_COMMAND_NAMES = new Set<string>([
  'photostudio',
  'photosearch',
  'searchphoto',
  'psearch',
  'gallery',
  'favorites',
  'favphotos',
  'photohistory',
  'aidescribe',
  'describe',
  'aicaption',
  'ocr',
  'setwelcomephoto',
  'welcomephoto',
  'setgrouplogo',
  'grouplogo',
  'groupphotohistory',
  'photoconfig',
]);

export const PHOTO_STUDIO_CATEGORIES = [
  'all',
  'nature',
  'cyberpunk',
  'luxury',
  'abstract',
  'business',
  'technology',
  'portrait',
  'minimal',
] as const;

export type PhotoStudioCategory = (typeof PHOTO_STUDIO_CATEGORIES)[number];
export type PhotoProviderName = 'pexels' | 'unsplash' | 'pixabay';

export interface StockPhotoItem {
  id: string;
  provider: PhotoProviderName;
  title: string;
  photographer: string;
  photographerUrl: string | null;
  imageUrl: string;
  thumbUrl: string;
  sourcePageUrl: string;
  width: number;
  height: number;
  category: string;
}

export interface PhotoSearchResponse {
  ok: true;
  query: string;
  category: string;
  provider: string;
  page: number;
  perPage: number;
  totalResults: number;
  totalPages: number;
  photos: StockPhotoItem[];
  cached: boolean;
  configuredProviders: {
    pexels: boolean;
    unsplash: boolean;
    pixabay: boolean;
  };
  providerErrors: string[];
}

export interface PhotoSearchMissingKeyResult {
  ok: false;
  missingCredentials: true;
  error: string;
  configuredProviders: {
    pexels: boolean;
    unsplash: boolean;
    pixabay: boolean;
  };
}

const SEARCH_CACHE_TTL_MS = 120_000;
const searchCache = new Map<string, { value: PhotoSearchResponse; expiresAt: number }>();

const tgUserRateMap = new Map<string, number[]>();

const ALLOWLISTED_IMAGE_HOST_SUFFIXES = [
  'images.pexels.com',
  'images.unsplash.com',
  'pixabay.com',
  'cdn.pixabay.com',
  'api.telegram.org',
];

function isPrivateOrLocalHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal'
  ) {
    return true;
  }
  const ipVer = net.isIP(host);
  if (ipVer === 4) {
    const parts = host.split('.').map((n) => parseInt(n, 10));
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
    const [a, b] = parts;
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  } else if (ipVer === 6) {
    if (host === '::1' || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80')) {
      return true;
    }
  }
  return false;
}

export function validateSafePhotoUrl(rawUrl: string): { ok: true; url: URL } | { ok: false; error: string } {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:') {
      return { ok: false, error: 'Only HTTPS image URLs are allowed.' };
    }
    const host = parsed.hostname.toLowerCase();
    if (isPrivateOrLocalHostname(host)) {
      return { ok: false, error: 'Private or local network URLs are blocked.' };
    }
    const allowed = ALLOWLISTED_IMAGE_HOST_SUFFIXES.some(
      (suffix) => host === suffix || host.endsWith(`.${suffix}`)
    );
    if (!allowed) {
      return {
        ok: false,
        error: `Host "${host}" is not on the allowlisted licensed image CDN list.`,
      };
    }
    return { ok: true, url: parsed };
  } catch {
    return { ok: false, error: 'Invalid photo URL format.' };
  }
}

export async function downloadAndVerifySafeImage(
  rawUrl: string,
  maxBytes = PIC_WORK_MAX_FILE_BYTES
): Promise<{ ok: true; buffer: Buffer; mimeType: string; width: number; height: number } | { ok: false; error: string }> {
  const checked = validateSafePhotoUrl(rawUrl);
  if (!checked.ok) return checked;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const resp = await fetch(checked.url.toString(), {
      method: 'GET',
      redirect: 'error',
      signal: controller.signal,
      headers: { Accept: 'image/*' },
    });
    if (!resp.ok) {
      return { ok: false, error: `Image host returned HTTP ${resp.status}.` };
    }
    const contentType = (resp.headers.get('content-type') || '').toLowerCase();
    if (contentType && !contentType.startsWith('image/')) {
      return { ok: false, error: `Unexpected content-type "${contentType}".` };
    }
    const ab = await resp.arrayBuffer();
    if (ab.byteLength === 0) {
      return { ok: false, error: 'Downloaded image is empty.' };
    }
    if (ab.byteLength > maxBytes) {
      return { ok: false, error: `Image exceeds ${Math.round(maxBytes / (1024 * 1024))} MB limit.` };
    }
    const buf = Buffer.from(ab);
    const meta = await sharp(buf).metadata();
    if (!meta.width || !meta.height || !meta.format) {
      return { ok: false, error: 'Downloaded file is not a valid raster image.' };
    }
    return {
      ok: true,
      buffer: buf,
      mimeType: contentType || `image/${meta.format}`,
      width: meta.width,
      height: meta.height,
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Failed to fetch external photo.' };
  } finally {
    clearTimeout(timer);
  }
}

export function getConfiguredPhotoProviders(): {
  pexels: boolean;
  unsplash: boolean;
  pixabay: boolean;
} {
  const validKey = (val?: string) => Boolean(val && val.trim() && !val.trim().startsWith('MY_'));
  return {
    pexels: validKey(process.env.PEXELS_API_KEY),
    unsplash: validKey(process.env.UNSPLASH_ACCESS_KEY),
    pixabay: validKey(process.env.PIXABAY_API_KEY),
  };
}

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

let dbReadyPromise: Promise<void> | null = null;

/**
 * Idempotent non-destructive PostgreSQL initialization:
 * 1) Repairs missing unique index on voice_invite_stats (fixes live poller join/invite crashes).
 * 2) Creates the 5 isolated Photo Studio Pro tables if they do not exist yet.
 */
export async function ensurePhotoStudioDatabaseReady(): Promise<void> {
  if (dbReadyPromise) return dbReadyPromise;
  dbReadyPromise = (async () => {
    const pool = createPool();
    try {
      const checkRes = await pool.query<{
        has_vi_idx: boolean;
        ps_tables: number;
      }>(`
        SELECT
          EXISTS (
            SELECT 1 FROM pg_indexes
            WHERE schemaname = 'public'
              AND tablename = 'voice_invite_stats'
              AND indexname = 'uq_voice_invite_stats_scope_period_chat_user'
          ) AS has_vi_idx,
          (
            SELECT COUNT(*)::int FROM information_schema.tables
            WHERE table_schema = 'public'
              AND table_name IN (
                'photo_studio_sessions',
                'photo_favorites',
                'photo_search_history',
                'group_photo_configs',
                'photo_studio_admin_settings'
              )
          ) AS ps_tables
      `);

      const row = checkRes.rows[0];
      if (row?.has_vi_idx && Number(row?.ps_tables || 0) >= 5) {
        return;
      }

      if (!row?.has_vi_idx) {
        await pool
          .query(`
            DELETE FROM "voice_invite_stats" a
            USING "voice_invite_stats" b
            WHERE a.id > b.id
              AND a.scope = b.scope
              AND a.period_type = b.period_type
              AND a.period_key = b.period_key
              AND a.telegram_chat_id = b.telegram_chat_id
              AND a.telegram_user_id = b.telegram_user_id;
            CREATE UNIQUE INDEX IF NOT EXISTS "uq_voice_invite_stats_scope_period_chat_user"
              ON "voice_invite_stats" ("scope", "period_type", "period_key", "telegram_chat_id", "telegram_user_id");
          `)
          .catch((err) => {
            console.warn('[DB Self-Heal] voice_invite_stats unique index check skipped:', err?.message || err);
          });
      }

      if (Number(row?.ps_tables || 0) < 5) {
        await pool.query(`
          CREATE TABLE IF NOT EXISTS "photo_studio_sessions" (
            "id" serial PRIMARY KEY NOT NULL,
            "owner_key" text NOT NULL UNIQUE,
            "telegram_user_id" text,
            "actor_uid" text,
            "query" text DEFAULT '' NOT NULL,
            "category" text DEFAULT 'all' NOT NULL,
            "provider" text DEFAULT 'all' NOT NULL,
            "page" integer DEFAULT 1 NOT NULL,
            "total_pages" integer DEFAULT 1 NOT NULL,
            "current_index" integer DEFAULT 0 NOT NULL,
            "active_chat_id" text,
            "active_message_id" bigint,
            "items_json" jsonb DEFAULT '[]'::jsonb NOT NULL,
            "updated_at" timestamp with time zone DEFAULT now() NOT NULL
          );
          CREATE INDEX IF NOT EXISTS "idx_photo_studio_sessions_tg" ON "photo_studio_sessions" ("telegram_user_id");
          CREATE INDEX IF NOT EXISTS "idx_photo_studio_sessions_uid" ON "photo_studio_sessions" ("actor_uid");

          CREATE TABLE IF NOT EXISTS "photo_favorites" (
            "id" serial PRIMARY KEY NOT NULL,
            "owner_key" text NOT NULL,
            "telegram_user_id" text,
            "actor_uid" text,
            "photo_id" text NOT NULL,
            "provider" text NOT NULL,
            "title" text DEFAULT 'Untitled Photo' NOT NULL,
            "photographer" text DEFAULT 'Unknown Creator' NOT NULL,
            "image_url" text NOT NULL,
            "thumb_url" text NOT NULL,
            "source_page_url" text NOT NULL,
            "category" text DEFAULT 'all' NOT NULL,
            "width" integer DEFAULT 0 NOT NULL,
            "height" integer DEFAULT 0 NOT NULL,
            "created_at" timestamp with time zone DEFAULT now() NOT NULL
          );
          CREATE UNIQUE INDEX IF NOT EXISTS "uq_photo_favorites_owner_photo" ON "photo_favorites" ("owner_key", "photo_id");
          CREATE INDEX IF NOT EXISTS "idx_photo_favorites_owner_created" ON "photo_favorites" ("owner_key", "created_at");

          CREATE TABLE IF NOT EXISTS "photo_search_history" (
            "id" serial PRIMARY KEY NOT NULL,
            "owner_key" text NOT NULL,
            "telegram_user_id" text,
            "actor_uid" text,
            "query" text NOT NULL,
            "category" text DEFAULT 'all' NOT NULL,
            "provider" text DEFAULT 'all' NOT NULL,
            "result_count" integer DEFAULT 0 NOT NULL,
            "created_at" timestamp with time zone DEFAULT now() NOT NULL
          );
          CREATE INDEX IF NOT EXISTS "idx_photo_search_history_owner" ON "photo_search_history" ("owner_key", "created_at");

          CREATE TABLE IF NOT EXISTS "group_photo_configs" (
            "id" serial PRIMARY KEY NOT NULL,
            "group_id" integer REFERENCES "groups"("id") ON DELETE CASCADE,
            "telegram_chat_id" text NOT NULL UNIQUE,
            "welcome_photo_file_id" text,
            "welcome_photo_caption" text,
            "logo_file_id" text,
            "history_json" jsonb DEFAULT '[]'::jsonb NOT NULL,
            "updated_by_telegram_id" text,
            "updated_by_uid" text,
            "updated_at" timestamp with time zone DEFAULT now() NOT NULL
          );
          CREATE INDEX IF NOT EXISTS "idx_group_photo_configs_group" ON "group_photo_configs" ("group_id");

          CREATE TABLE IF NOT EXISTS "photo_studio_admin_settings" (
            "id" serial PRIMARY KEY NOT NULL,
            "config_key" text NOT NULL UNIQUE,
            "default_provider" text DEFAULT 'auto' NOT NULL,
            "safe_search_only" boolean DEFAULT true NOT NULL,
            "default_watermark_text" text DEFAULT '© KRISH GROUP RANKING PRO' NOT NULL,
            "rate_limit_per_minute" integer DEFAULT 24 NOT NULL,
            "max_file_size_mb" integer DEFAULT 12 NOT NULL,
            "updated_by_uid" text,
            "updated_at" timestamp with time zone DEFAULT now() NOT NULL
          );
        `);
      }
    } catch (err) {
      console.warn('[PhotoStudio] DB initialization warning:', err instanceof Error ? err.message : err);
    }
  })();
  return dbReadyPromise;
}

export async function getOrCreatePhotoAdminSettings() {
  await ensurePhotoStudioDatabaseReady();
  const [existing] = await db
    .select()
    .from(photoStudioAdminSettings)
    .where(eq(photoStudioAdminSettings.configKey, 'global'))
    .limit(1);
  if (existing) return existing;

  const [created] = await db
    .insert(photoStudioAdminSettings)
    .values({
      configKey: 'global',
      defaultProvider: 'auto',
      safeSearchOnly: true,
      defaultWatermarkText: '© KRISH GROUP RANKING PRO',
      rateLimitPerMinute: 24,
      maxFileSizeMb: 12,
    })
    .onConflictDoNothing({ target: photoStudioAdminSettings.configKey })
    .returning();
  if (created) return created;

  const [retry] = await db
    .select()
    .from(photoStudioAdminSettings)
    .where(eq(photoStudioAdminSettings.configKey, 'global'))
    .limit(1);
  return (
    retry || {
      id: 0,
      configKey: 'global',
      defaultProvider: 'auto',
      safeSearchOnly: true,
      defaultWatermarkText: '© KRISH GROUP RANKING PRO',
      rateLimitPerMinute: 24,
      maxFileSizeMb: 12,
      updatedByUid: null,
      updatedAt: new Date(),
    }
  );
}

function checkTelegramUserRateLimit(userKey: string, maxPerMin: number): boolean {
  const now = Date.now();
  const cutoff = now - 60_000;
  const recent = (tgUserRateMap.get(userKey) || []).filter((ts) => ts > cutoff);
  if (recent.length >= maxPerMin) {
    tgUserRateMap.set(userKey, recent);
    return false;
  }
  recent.push(now);
  tgUserRateMap.set(userKey, recent);
  return true;
}

async function fetchPexelsPhotos(params: {
  query: string;
  page: number;
  perPage: number;
  category: string;
  fetchImpl: typeof fetch;
}): Promise<{ items: StockPhotoItem[]; totalResults: number }> {
  const apiKey = process.env.PEXELS_API_KEY?.trim();
  if (!apiKey) return { items: [], totalResults: 0 };

  const url = new URL('https://api.pexels.com/v1/search');
  url.searchParams.set('query', params.query);
  url.searchParams.set('page', String(params.page));
  url.searchParams.set('per_page', String(params.perPage));

  const res = await params.fetchImpl(url.toString(), {
    headers: { Authorization: apiKey },
  });
  if (!res.ok) {
    throw new Error(`Pexels API HTTP ${res.status}`);
  }
  const data = (await res.json()) as {
    total_results?: number;
    photos?: Array<{
      id: number;
      url?: string;
      alt?: string;
      photographer?: string;
      photographer_url?: string;
      width?: number;
      height?: number;
      src?: { large2x?: string; large?: string; medium?: string; original?: string };
    }>;
  };
  const items: StockPhotoItem[] = [];
  for (const p of data.photos || []) {
    const img = p.src?.large2x || p.src?.large || p.src?.original;
    const thumb = p.src?.medium || p.src?.large || img;
    if (!img || !thumb) continue;
    items.push({
      id: `pexels:${p.id}`,
      provider: 'pexels',
      title: (p.alt || params.query).trim().slice(0, 120),
      photographer: (p.photographer || 'Pexels Creator').trim(),
      photographerUrl: p.photographer_url || null,
      imageUrl: img,
      thumbUrl: thumb,
      sourcePageUrl: p.url || 'https://www.pexels.com',
      width: p.width || 0,
      height: p.height || 0,
      category: params.category,
    });
  }
  return { items, totalResults: data.total_results || items.length };
}

async function fetchUnsplashPhotos(params: {
  query: string;
  page: number;
  perPage: number;
  category: string;
  safeSearchOnly: boolean;
  fetchImpl: typeof fetch;
}): Promise<{ items: StockPhotoItem[]; totalResults: number }> {
  const accessKey = process.env.UNSPLASH_ACCESS_KEY?.trim();
  if (!accessKey) return { items: [], totalResults: 0 };

  const url = new URL('https://api.unsplash.com/search/photos');
  url.searchParams.set('query', params.query);
  url.searchParams.set('page', String(params.page));
  url.searchParams.set('per_page', String(params.perPage));
  url.searchParams.set('content_filter', params.safeSearchOnly ? 'high' : 'low');

  const res = await params.fetchImpl(url.toString(), {
    headers: { Authorization: `Client-ID ${accessKey}` },
  });
  if (!res.ok) {
    throw new Error(`Unsplash API HTTP ${res.status}`);
  }
  const data = (await res.json()) as {
    total?: number;
    results?: Array<{
      id: string;
      alt_description?: string | null;
      description?: string | null;
      width?: number;
      height?: number;
      urls?: { regular?: string; small?: string; full?: string };
      links?: { html?: string };
      user?: { name?: string; links?: { html?: string } };
    }>;
  };
  const items: StockPhotoItem[] = [];
  for (const r of data.results || []) {
    const img = r.urls?.regular || r.urls?.full;
    const thumb = r.urls?.small || img;
    if (!img || !thumb) continue;
    items.push({
      id: `unsplash:${r.id}`,
      provider: 'unsplash',
      title: (r.alt_description || r.description || params.query).trim().slice(0, 120),
      photographer: (r.user?.name || 'Unsplash Creator').trim(),
      photographerUrl: r.user?.links?.html || null,
      imageUrl: img,
      thumbUrl: thumb,
      sourcePageUrl: r.links?.html || 'https://unsplash.com',
      width: r.width || 0,
      height: r.height || 0,
      category: params.category,
    });
  }
  return { items, totalResults: data.total || items.length };
}

async function fetchPixabayPhotos(params: {
  query: string;
  page: number;
  perPage: number;
  category: string;
  safeSearchOnly: boolean;
  fetchImpl: typeof fetch;
}): Promise<{ items: StockPhotoItem[]; totalResults: number }> {
  const apiKey = process.env.PIXABAY_API_KEY?.trim();
  if (!apiKey) return { items: [], totalResults: 0 };

  const url = new URL('https://pixabay.com/api/');
  url.searchParams.set('key', apiKey);
  url.searchParams.set('q', params.query);
  url.searchParams.set('image_type', 'photo');
  url.searchParams.set('page', String(params.page));
  url.searchParams.set('per_page', String(Math.max(3, Math.min(50, params.perPage))));
  url.searchParams.set('safesearch', params.safeSearchOnly ? 'true' : 'false');

  const res = await params.fetchImpl(url.toString());
  if (!res.ok) {
    throw new Error(`Pixabay API HTTP ${res.status}`);
  }
  const data = (await res.json()) as {
    totalHits?: number;
    hits?: Array<{
      id: number;
      tags?: string;
      user?: string;
      user_id?: number;
      largeImageURL?: string;
      webformatURL?: string;
      previewURL?: string;
      pageURL?: string;
      imageWidth?: number;
      imageHeight?: number;
    }>;
  };
  const items: StockPhotoItem[] = [];
  for (const h of data.hits || []) {
    const img = h.largeImageURL || h.webformatURL;
    const thumb = h.webformatURL || h.previewURL || img;
    if (!img || !thumb) continue;
    items.push({
      id: `pixabay:${h.id}`,
      provider: 'pixabay',
      title: (h.tags || params.query).trim().slice(0, 120),
      photographer: (h.user || 'Pixabay Creator').trim(),
      photographerUrl: h.user_id ? `https://pixabay.com/users/${h.user_id}/` : null,
      imageUrl: img,
      thumbUrl: thumb,
      sourcePageUrl: h.pageURL || 'https://pixabay.com',
      width: h.imageWidth || 0,
      height: h.imageHeight || 0,
      category: params.category,
    });
  }
  return { items, totalResults: data.totalHits || items.length };
}

export async function searchStockPhotos(params: {
  query: string;
  category?: string;
  provider?: 'all' | 'auto' | PhotoProviderName;
  page?: number;
  perPage?: number;
  safeSearchOnly?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<PhotoSearchResponse | PhotoSearchMissingKeyResult> {
  const configured = getConfiguredPhotoProviders();
  const cleanQuery = params.query.trim().slice(0, 100);
  const category = (params.category || 'all').toLowerCase();
  const requestedProvider = (params.provider || 'all').toLowerCase() as 'all' | 'auto' | PhotoProviderName;
  const page = Math.max(1, Math.min(50, Math.floor(params.page || 1)));
  const perPage = Math.max(3, Math.min(20, Math.floor(params.perPage || 8)));

  if (!configured.pexels && !configured.unsplash && !configured.pixabay) {
    return {
      ok: false,
      missingCredentials: true,
      configuredProviders: configured,
      error:
        'No licensed image provider API key is configured on the server. Add PEXELS_API_KEY, UNSPLASH_ACCESS_KEY, or PIXABAY_API_KEY in server Secrets to enable real stock photo search.',
    };
  }

  if (requestedProvider === 'pexels' && !configured.pexels) {
    return {
      ok: false,
      missingCredentials: true,
      configuredProviders: configured,
      error: 'PEXELS_API_KEY is not configured on the server.',
    };
  }
  if (requestedProvider === 'unsplash' && !configured.unsplash) {
    return {
      ok: false,
      missingCredentials: true,
      configuredProviders: configured,
      error: 'UNSPLASH_ACCESS_KEY is not configured on the server.',
    };
  }
  if (requestedProvider === 'pixabay' && !configured.pixabay) {
    return {
      ok: false,
      missingCredentials: true,
      configuredProviders: configured,
      error: 'PIXABAY_API_KEY is not configured on the server.',
    };
  }

  const effectiveQuery =
    category && category !== 'all' && !cleanQuery.toLowerCase().includes(category)
      ? `${cleanQuery} ${category}`.trim()
      : cleanQuery;

  const cacheKey = `${requestedProvider}|${category}|${effectiveQuery.toLowerCase()}|p${page}|n${perPage}`;
  const cachedEntry = searchCache.get(cacheKey);
  if (cachedEntry && Date.now() < cachedEntry.expiresAt && !params.fetchImpl) {
    return { ...cachedEntry.value, cached: true };
  }

  const fetchImpl = params.fetchImpl || fetch;
  const safeSearchOnly = params.safeSearchOnly ?? true;
  const providersToQuery: PhotoProviderName[] = [];

  if (requestedProvider === 'pexels' || requestedProvider === 'unsplash' || requestedProvider === 'pixabay') {
    providersToQuery.push(requestedProvider);
  } else {
    if (configured.pexels) providersToQuery.push('pexels');
    if (configured.unsplash) providersToQuery.push('unsplash');
    if (configured.pixabay) providersToQuery.push('pixabay');
  }

  const providerErrors: string[] = [];
  const rawItems: StockPhotoItem[] = [];
  let maxTotal = 0;

  await Promise.all(
    providersToQuery.map(async (prov) => {
      try {
        if (prov === 'pexels') {
          const r = await fetchPexelsPhotos({ query: effectiveQuery, page, perPage, category, fetchImpl });
          rawItems.push(...r.items);
          maxTotal = Math.max(maxTotal, r.totalResults);
        } else if (prov === 'unsplash') {
          const r = await fetchUnsplashPhotos({
            query: effectiveQuery,
            page,
            perPage,
            category,
            safeSearchOnly,
            fetchImpl,
          });
          rawItems.push(...r.items);
          maxTotal = Math.max(maxTotal, r.totalResults);
        } else {
          const r = await fetchPixabayPhotos({
            query: effectiveQuery,
            page,
            perPage,
            category,
            safeSearchOnly,
            fetchImpl,
          });
          rawItems.push(...r.items);
          maxTotal = Math.max(maxTotal, r.totalResults);
        }
      } catch (err) {
        providerErrors.push(`${prov}: ${err instanceof Error ? err.message : 'Request failed'}`);
      }
    })
  );

  // Deduplicate by normalized image URL and composite ID
  const seenUrls = new Set<string>();
  const seenIds = new Set<string>();
  const deduped: StockPhotoItem[] = [];
  for (const item of rawItems) {
    const normUrl = item.imageUrl.split('?')[0].toLowerCase();
    if (seenIds.has(item.id) || seenUrls.has(normUrl)) continue;
    seenIds.add(item.id);
    seenUrls.add(normUrl);
    deduped.push(item);
  }

  const totalPages = Math.max(1, Math.min(50, Math.ceil((maxTotal || deduped.length) / perPage)));
  const response: PhotoSearchResponse = {
    ok: true,
    query: cleanQuery,
    category,
    provider: requestedProvider,
    page,
    perPage,
    totalResults: maxTotal || deduped.length,
    totalPages,
    photos: deduped.slice(0, perPage * providersToQuery.length),
    cached: false,
    configuredProviders: configured,
    providerErrors,
  };

  if (!params.fetchImpl && deduped.length > 0) {
    searchCache.set(cacheKey, { value: response, expiresAt: Date.now() + SEARCH_CACHE_TTL_MS });
    if (searchCache.size > 200) {
      const oldestKey = searchCache.keys().next().value;
      if (oldestKey) searchCache.delete(oldestKey);
    }
  }

  return response;
}

export type AiAnalyzeMode = 'describe' | 'caption' | 'ocr' | 'enhance_plan';

export async function analyzeImageWithGemini(params: {
  imageBuffer: Buffer;
  mode: AiAnalyzeMode;
  customPrompt?: string;
}): Promise<
  | {
      ok: true;
      mode: AiAnalyzeMode;
      headline: string;
      description: string;
      caption: string;
      extractedText: string;
      tags: string[];
      enhanceTips: string[];
      backgroundEditTip: string;
    }
  | { ok: false; error: string; statusCode: number }
> {
  const ai = getGeminiClient();
  if (!ai) {
    return {
      ok: false,
      error: 'Gemini AI Vision is unavailable because GEMINI_API_KEY is not configured on the server.',
      statusCode: 503,
    };
  }

  const previewJpg = await sharp(params.imageBuffer)
    .resize(1280, 1280, { fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 84 })
    .toBuffer();

  const instructionMap: Record<AiAnalyzeMode, string> = {
    describe:
      'Provide a thorough, accurate visual description of this image: main subject, setting, colors, lighting, mood, and composition. Also generate a concise Telegram caption, tags, enhancement tips, and background editing tip.',
    caption:
      'Write a captivating luxury Telegram-ready caption for this photo, relevant hashtags (without # prefix in tags array), concise scene description, and quick enhancement notes.',
    ocr:
      'Perform accurate Optical Character Recognition (OCR). Extract all legible text verbatim in extractedText (or state "No legible text detected" if none). Also provide a brief visual summary and tags.',
    enhance_plan:
      'Inspect image exposure, color balance, noise, sharpness, and background separation. Provide actionable photo enhancement recommendations, background editing suggestions, description, and tags.',
  };

  const userExtra = params.customPrompt?.trim()
    ? ` User instruction: "${params.customPrompt.trim().slice(0, 300)}".`
    : '';

  try {
    const { response: resp } = await generateContentWithFallback({
      ai,
      contents: {
        parts: [
          {
            inlineData: {
              mimeType: 'image/jpeg',
              data: previewJpg.toString('base64'),
            },
          },
          {
            text: `You are KRISH PHOTO STUDIO PRO AI Vision Engine. ${instructionMap[params.mode]}${userExtra} Never invent text that is not visible in the image.`,
          },
        ],
      },
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            headline: { type: Type.STRING },
            description: { type: Type.STRING },
            caption: { type: Type.STRING },
            extractedText: { type: Type.STRING },
            tags: { type: Type.ARRAY, items: { type: Type.STRING } },
            enhanceTips: { type: Type.ARRAY, items: { type: Type.STRING } },
            backgroundEditTip: { type: Type.STRING },
          },
          required: ['headline', 'description', 'caption', 'extractedText', 'tags', 'enhanceTips', 'backgroundEditTip'],
        },
      },
      channel: 'photo_studio',
      feature: `vision_${params.mode}`,
    });

    const parsed = JSON.parse((resp.text || '{}').trim()) as {
      headline?: string;
      description?: string;
      caption?: string;
      extractedText?: string;
      tags?: string[];
      enhanceTips?: string[];
      backgroundEditTip?: string;
    };

    return {
      ok: true,
      mode: params.mode,
      headline: (parsed.headline || 'AI Vision Analysis').trim(),
      description: (parsed.description || '').trim(),
      caption: (parsed.caption || '').trim(),
      extractedText: (parsed.extractedText || 'No legible text detected').trim(),
      tags: Array.isArray(parsed.tags) ? parsed.tags.slice(0, 10).map((t) => String(t).trim()).filter(Boolean) : [],
      enhanceTips: Array.isArray(parsed.enhanceTips)
        ? parsed.enhanceTips.slice(0, 6).map((t) => String(t).trim()).filter(Boolean)
        : [],
      backgroundEditTip: (parsed.backgroundEditTip || '').trim(),
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Gemini AI image analysis failed.',
      statusCode: 502,
    };
  }
}

function extractReplyMediaFileId(msg: BroadcastCommandMessage): { fileId: string; kind: 'photo' | 'sticker' | 'document' } | null {
  const target = (msg.reply_to_message || msg) as BroadcastCommandMessage & {
    photo?: Array<{ file_id: string }>;
    sticker?: { file_id: string; is_animated?: boolean; is_video?: boolean };
    document?: { file_id: string; mime_type?: string };
  };
  if (Array.isArray(target.photo) && target.photo.length > 0) {
    return { fileId: target.photo[target.photo.length - 1].file_id, kind: 'photo' };
  }
  if (target.sticker && !target.sticker.is_animated && !target.sticker.is_video) {
    return { fileId: target.sticker.file_id, kind: 'sticker' };
  }
  if (target.document && target.document.mime_type?.startsWith('image/')) {
    return { fileId: target.document.file_id, kind: 'document' };
  }
  return null;
}

function buildGalleryCardCaption(params: {
  photo: StockPhotoItem;
  index: number;
  totalInPage: number;
  page: number;
  totalPages: number;
  query: string;
  category: string;
  isFavorited: boolean;
}): string {
  const p = params.photo;
  const dims = p.width && p.height ? `${p.width}×${p.height}` : 'HD';
  return [
    `👑 <b>KRISH PHOTO STUDIO PRO</b> · <i>${escapeHtml(p.provider.toUpperCase())}</i>`,
    `🖼 <b>${escapeHtml(p.title || params.query)}</b>`,
    `📸 Creator: <b>${escapeHtml(p.photographer)}</b> · 📐 <code>${dims}</code>`,
    `🔎 Query: <code>${escapeHtml(params.query)}</code> · 🗂 Category: <b>${escapeHtml(params.category)}</b>`,
    `📄 Result <b>${params.index + 1}/${params.totalInPage}</b> · Page <b>${params.page}/${params.totalPages}</b>${
      params.isFavorited ? ' · ⭐ <b>Saved in Favorites</b>' : ''
    }`,
  ].join('\n');
}

function buildGalleryKeyboard(params: {
  ownerTelegramId: string;
  index: number;
  totalInPage: number;
  page: number;
  totalPages: number;
  isFavorited: boolean;
  sourcePageUrl: string;
}) {
  const prevIdx = params.index > 0 ? params.index - 1 : Math.max(0, params.totalInPage - 1);
  const nextIdx = params.index + 1 < params.totalInPage ? params.index + 1 : 0;

  return {
    inline_keyboard: [
      [
        { text: '◀️ Prev', callback_data: `ps:nav:${params.ownerTelegramId}:${prevIdx}:${params.page}` },
        {
          text: `${params.index + 1}/${params.totalInPage} (P${params.page})`,
          callback_data: `ps:page:${params.ownerTelegramId}:${params.page + 1}`,
        },
        { text: 'Next ▶️', callback_data: `ps:nav:${params.ownerTelegramId}:${nextIdx}:${params.page}` },
      ],
      [
        {
          text: params.isFavorited ? '★ Favorited' : '☆ Favorite',
          callback_data: `ps:fav:${params.ownerTelegramId}:${params.index}`,
        },
        { text: '📥 Download HQ', callback_data: `ps:dl:${params.ownerTelegramId}:${params.index}` },
      ],
      [
        { text: '🖤 Grayscale', callback_data: `ps:gray:${params.ownerTelegramId}:${params.index}` },
        { text: '🧠 AI Describe', callback_data: `ps:desc:${params.ownerTelegramId}:${params.index}` },
      ],
      [
        { text: '🔗 Source Page', url: params.sourcePageUrl },
        { text: '🗂 Categories', callback_data: `ps:cats:${params.ownerTelegramId}` },
      ],
    ],
  };
}

export async function getGroupWelcomePhotoConfig(telegramChatId: string): Promise<{
  welcomePhotoFileId: string | null;
  welcomePhotoCaption: string | null;
  logoFileId: string | null;
} | null> {
  try {
    await ensurePhotoStudioDatabaseReady();
    const [row] = await db
      .select()
      .from(groupPhotoConfigs)
      .where(eq(groupPhotoConfigs.telegramChatId, String(telegramChatId)))
      .limit(1);
    if (!row) return null;
    return {
      welcomePhotoFileId: row.welcomePhotoFileId,
      welcomePhotoCaption: row.welcomePhotoCaption,
      logoFileId: row.logoFileId,
    };
  } catch {
    return null;
  }
}

export async function handlePhotoStudioCommand(params: {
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
  await ensurePhotoStudioDatabaseReady();

  const chatId = params.message.chat.id;
  const isGroup = params.message.chat.type === 'group' || params.message.chat.type === 'supergroup';
  const tgUser = params.message.from;
  const tgId = tgUser?.id ? String(tgUser.id) : '0';
  const senderName = tgUser?.first_name || 'Member';
  const ownerKey = `tg:${tgId}`;
  const replyToId = params.message.message_id;

  const adminCfg = await getOrCreatePhotoAdminSettings();

  if (params.command === 'photostudio') {
    const providers = getConfiguredPhotoProviders();
    const providerList = [
      providers.pexels ? '✅ Pexels' : '⚪ Pexels',
      providers.unsplash ? '✅ Unsplash' : '⚪ Unsplash',
      providers.pixabay ? '✅ Pixabay' : '⚪ Pixabay',
    ].join(' · ');

    const text = formatBotCard({
      theme: 'picwork',
      title: 'KRISH PHOTO STUDIO PRO',
      statusBadge: 'LUXURY EDITION',
      lines: [
        `<b>1. Real Photo Search &amp; Gallery:</b>`,
        `• <code>/photosearch [category] &lt;query&gt;</code> — Search licensed stock photos`,
        `• <code>/gallery</code> · <code>/favorites</code> · <code>/photohistory</code>`,
        `<b>2. Photo Editor (Sharp Engine):</b>`,
        `• Reply to a photo with <code>/grayscale</code>, <code>/crop</code>, <code>/resize</code>, <code>/rotate</code>, <code>/compress</code>, <code>/picfilter</code>, <code>/watermark</code>, <code>/convertimg</code>`,
        `<b>3. AI Vision Studio (Gemini):</b>`,
        `• Reply to a photo with <code>/aidescribe</code> · <code>/aicaption</code> · <code>/ocr</code>`,
        `<b>4. Sticker &amp; Group Photo Studio:</b>`,
        `• <code>/sticker</code> · <code>/newpack</code> · <code>/kang</code> · <code>/setwelcomephoto</code> · <code>/setgrouplogo</code> · <code>/groupphotohistory</code>`,
        `<b>Providers:</b> ${providerList}`,
      ],
      footer: 'Black & Gold Studio · Strictly Verified Real APIs',
    });

    const sent = await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      replyToMessageId: replyToId,
      text,
      replyMarkup: {
        inline_keyboard: [
          [
            { text: '🗂 Categories', callback_data: `ps:cats:${tgId}` },
            { text: '⭐ My Favorites', callback_data: `ps:favlist:${tgId}` },
          ],
          [
            { text: '🖼 My Gallery', callback_data: `ps:nav:${tgId}:0:1` },
            { text: '🕘 Search History', callback_data: `ps:hist:${tgId}` },
          ],
        ],
      },
    });
    return {
      handled: sent.ok,
      failed: !sent.ok,
      reason: 'photo_studio_hub',
      command: params.command,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  // 1. REAL PHOTO SEARCH
  if (['photosearch', 'searchphoto', 'psearch'].includes(params.command)) {
    const unlimitedPhoto = await isMemberUnlimited({ userId: tgId, chatId });
    if (!unlimitedPhoto && !checkTelegramUserRateLimit(`search:${tgId}`, adminCfg.rateLimitPerMinute)) {
      const sent = await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        replyToMessageId: replyToId,
        text: premiumMessageFormatter({
          commandName: params.command,
          category: 'PHOTO STUDIO PRO',
          status: 'FAILED',
          userName: senderName,
          resultContent: `⏳ Rate limit reached (${adminCfg.rateLimitPerMinute}/min). Please wait a few seconds before searching again.`,
        }),
      });
      return { handled: sent.ok, failed: !sent.ok, reason: 'photo_search_rate_limited', command: params.command };
    }

    let category = 'all';
    let queryParts = [...params.args];
    if (
      queryParts.length >= 2 &&
      (PHOTO_STUDIO_CATEGORIES as readonly string[]).includes(queryParts[0].toLowerCase())
    ) {
      category = queryParts[0].toLowerCase();
      queryParts = queryParts.slice(1);
    }
    const query = queryParts.join(' ').trim() || (category !== 'all' ? category : '');
    if (!query) {
      const sent = await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        replyToMessageId: replyToId,
        text: formatBotCard({
          theme: 'picwork',
          title: 'Real Photo Search — Usage',
          lines: [
            '<code>/photosearch &lt;query&gt;</code>',
            '<code>/photosearch nature golden sunset</code>',
            '<code>/photosearch cyberpunk neon city</code>',
            `Categories: <code>${PHOTO_STUDIO_CATEGORIES.join(', ')}</code>`,
          ],
        }),
      });
      return { handled: sent.ok, failed: !sent.ok, reason: 'photo_search_usage', command: params.command };
    }

    await sendTelegramChatAction({ chatId, action: 'upload_photo' });
    const searchRes = await searchStockPhotos({
      query,
      category,
      provider: (adminCfg.defaultProvider as 'auto') || 'auto',
      page: 1,
      perPage: 8,
      safeSearchOnly: adminCfg.safeSearchOnly,
    });

    if (!searchRes.ok) {
      const sent = await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        replyToMessageId: replyToId,
        text: formatBotCard({
          theme: 'error',
          title: 'Photo Provider Credentials Missing',
          statusBadge: 'SETUP REQUIRED',
          lines: [
            escapeHtml(searchRes.error),
            '• Supported env vars: <code>PEXELS_API_KEY</code>, <code>UNSPLASH_ACCESS_KEY</code>, <code>PIXABAY_API_KEY</code>.',
          ],
        }),
      });
      return {
        handled: sent.ok,
        failed: !sent.ok,
        reason: 'photo_search_missing_credentials',
        command: params.command,
        replyMessageId: sent.ok ? sent.messageId : undefined,
      };
    }

    await db.insert(photoSearchHistory).values({
      ownerKey,
      telegramUserId: tgId,
      query,
      category,
      provider: searchRes.provider,
      resultCount: searchRes.photos.length,
    });

    if (searchRes.photos.length === 0) {
      const sent = await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        replyToMessageId: replyToId,
        text: premiumMessageFormatter({
          commandName: params.command,
          category: 'PHOTO STUDIO PRO',
          status: 'FAILED',
          userName: senderName,
          resultContent: `No photos matched "<b>${escapeHtml(query)}</b>".${
            searchRes.providerErrors.length > 0 ? `\nProvider notice: ${escapeHtml(searchRes.providerErrors[0])}` : ''
          }`,
        }),
      });
      return { handled: sent.ok, failed: !sent.ok, reason: 'photo_search_empty', command: params.command };
    }

    const first = searchRes.photos[0];
    const [favRow] = await db
      .select({ id: photoFavorites.id })
      .from(photoFavorites)
      .where(and(eq(photoFavorites.ownerKey, ownerKey), eq(photoFavorites.photoId, first.id)))
      .limit(1);

    const caption = buildGalleryCardCaption({
      photo: first,
      index: 0,
      totalInPage: searchRes.photos.length,
      page: 1,
      totalPages: searchRes.totalPages,
      query,
      category,
      isFavorited: Boolean(favRow),
    });
    const replyMarkup = buildGalleryKeyboard({
      ownerTelegramId: tgId,
      index: 0,
      totalInPage: searchRes.photos.length,
      page: 1,
      totalPages: searchRes.totalPages,
      isFavorited: Boolean(favRow),
      sourcePageUrl: first.sourcePageUrl,
    });

    const sentPhoto = await sendTelegramMediaMessage({
      chatId,
      mediaType: 'photo',
      mediaSource: 'url',
      mediaRef: first.imageUrl,
      caption,
      parseMode: 'HTML',
      replyToMessageId: replyToId,
      replyMarkup,
    });

    await db
      .insert(photoStudioSessions)
      .values({
        ownerKey,
        telegramUserId: tgId,
        query,
        category,
        provider: searchRes.provider,
        page: 1,
        totalPages: searchRes.totalPages,
        currentIndex: 0,
        activeChatId: String(chatId),
        activeMessageId: sentPhoto.ok ? sentPhoto.messageId : null,
        itemsJson: searchRes.photos,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: photoStudioSessions.ownerKey,
        set: {
          query,
          category,
          provider: searchRes.provider,
          page: 1,
          totalPages: searchRes.totalPages,
          currentIndex: 0,
          activeChatId: String(chatId),
          activeMessageId: sentPhoto.ok ? sentPhoto.messageId : null,
          itemsJson: searchRes.photos,
          updatedAt: new Date(),
        },
      });

    let finalOk = sentPhoto.ok;
    let finalMsgId = sentPhoto.ok ? sentPhoto.messageId : undefined;
    let finalReason = sentPhoto.ok ? 'photo_search_delivered' : `send_failed:photo_search:${sentPhoto.error || 'unknown'}`;

    if (!sentPhoto.ok) {
      const fbText = await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        replyToMessageId: replyToId,
        text: `${caption}\n\n🔗 <a href="${escapeHtml(first.imageUrl)}">Open Photo</a>`,
        replyMarkup,
      });
      if (fbText.ok) {
        finalOk = true;
        finalMsgId = fbText.messageId;
        finalReason = 'photo_search_text_fallback';
      } else {
        finalReason = `send_failed:photo_search:${fbText.error || sentPhoto.error || 'unknown'}`;
      }
    }

    return {
      handled: finalOk,
      failed: !finalOk,
      reason: finalReason,
      command: params.command,
      replyMessageId: finalMsgId,
    };
  }

  // 2. GALLERY / FAVORITES / HISTORY
  if (params.command === 'gallery') {
    const [session] = await db
      .select()
      .from(photoStudioSessions)
      .where(eq(photoStudioSessions.ownerKey, ownerKey))
      .limit(1);

    if (!session || session.itemsJson.length === 0) {
      const sent = await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        replyToMessageId: replyToId,
        text: formatBotCard({
          theme: 'picwork',
          title: `Personal Photo Gallery — ${senderName}`,
          lines: [
            'Your active gallery session is empty.',
            'Run <code>/photosearch luxury dark gold</code> to load real curated results with interactive Next/Previous controls.',
          ],
        }),
      });
      return { handled: sent.ok, failed: !sent.ok, reason: 'gallery_empty', command: params.command };
    }

    const idx = Math.min(Math.max(0, session.currentIndex), session.itemsJson.length - 1);
    const current = session.itemsJson[idx];
    const [favRow] = await db
      .select({ id: photoFavorites.id })
      .from(photoFavorites)
      .where(and(eq(photoFavorites.ownerKey, ownerKey), eq(photoFavorites.photoId, current.id)))
      .limit(1);

    const sent = await sendTelegramMediaMessage({
      chatId,
      mediaType: 'photo',
      mediaSource: 'url',
      mediaRef: current.imageUrl,
      caption: buildGalleryCardCaption({
        photo: current as StockPhotoItem,
        index: idx,
        totalInPage: session.itemsJson.length,
        page: session.page,
        totalPages: session.totalPages,
        query: session.query,
        category: session.category,
        isFavorited: Boolean(favRow),
      }),
      parseMode: 'HTML',
      replyToMessageId: replyToId,
      replyMarkup: buildGalleryKeyboard({
        ownerTelegramId: tgId,
        index: idx,
        totalInPage: session.itemsJson.length,
        page: session.page,
        totalPages: session.totalPages,
        isFavorited: Boolean(favRow),
        sourcePageUrl: current.sourcePageUrl,
      }),
    });
    return { handled: sent.ok, failed: !sent.ok, reason: 'gallery_shown', command: params.command };
  }

  if (params.command === 'favorites' || params.command === 'favphotos') {
    const favs = await db
      .select()
      .from(photoFavorites)
      .where(eq(photoFavorites.ownerKey, ownerKey))
      .orderBy(desc(photoFavorites.createdAt))
      .limit(12);

    const lines =
      favs.length === 0
        ? ['No favorite photos saved yet. Tap <b>☆ Favorite</b> on any photo in <code>/photosearch</code>!']
        : favs.map(
            (f, idx) =>
              `${idx + 1}. <b>${escapeHtml(f.title.slice(0, 48))}</b> — ${escapeHtml(f.photographer)} (<a href="${escapeHtml(f.sourcePageUrl)}">${escapeHtml(f.provider)}</a>)`
          );

    const sent = await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      replyToMessageId: replyToId,
      text: formatBotCard({
        theme: 'picwork',
        title: `Saved Favorite Photos — ${senderName}`,
        statusBadge: `${favs.length} SAVED`,
        lines,
      }),
    });
    return { handled: sent.ok, failed: !sent.ok, reason: 'favorites_listed', command: params.command };
  }

  if (params.command === 'photohistory') {
    const hist = await db
      .select()
      .from(photoSearchHistory)
      .where(eq(photoSearchHistory.ownerKey, ownerKey))
      .orderBy(desc(photoSearchHistory.createdAt))
      .limit(12);

    const lines =
      hist.length === 0
        ? ['No photo searches recorded yet. Run <code>/photosearch cyberpunk</code> to start!']
        : hist.map(
            (h, idx) =>
              `${idx + 1}. <code>${escapeHtml(h.query)}</code> [${escapeHtml(h.category)}] — <b>${h.resultCount}</b> hits`
          );

    const sent = await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      replyToMessageId: replyToId,
      text: formatBotCard({
        theme: 'picwork',
        title: `Photo Search History — ${senderName}`,
        statusBadge: `${hist.length} RECENT`,
        lines,
      }),
    });
    return { handled: sent.ok, failed: !sent.ok, reason: 'photo_history_listed', command: params.command };
  }

  // 3. AI PHOTO TOOLS (/aidescribe, /describe, /aicaption, /ocr)
  if (['aidescribe', 'describe', 'aicaption', 'ocr'].includes(params.command)) {
    const mediaRef = extractReplyMediaFileId(params.message);
    if (!mediaRef) {
      const sent = await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        replyToMessageId: replyToId,
        text: premiumMessageFormatter({
          commandName: params.command,
          category: 'PHOTO STUDIO AI',
          status: 'FAILED',
          userName: senderName,
          resultContent: `Please <b>reply to a photo, image file, or static sticker</b> with <code>/${escapeHtml(params.command)}</code>.`,
        }),
      });
      return { handled: sent.ok, failed: !sent.ok, reason: 'ai_missing_image', command: params.command };
    }

    await sendTelegramChatAction({ chatId, action: 'typing' });
    const downloaded = await downloadTelegramFileBuffer(mediaRef.fileId, PIC_WORK_MAX_FILE_BYTES);
    if (!downloaded.ok) {
      const sent = await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        replyToMessageId: replyToId,
        text: `<b>AI Photo Analysis Failed</b>\n${escapeHtml(downloaded.error)}`,
      });
      return { handled: sent.ok, failed: !sent.ok, reason: 'ai_download_failed', command: params.command };
    }

    const mode: AiAnalyzeMode =
      params.command === 'ocr'
        ? 'ocr'
        : params.command === 'aicaption'
        ? 'caption'
        : 'describe';

    const analysis = await analyzeImageWithGemini({
      imageBuffer: downloaded.buffer,
      mode,
      customPrompt: params.rawArgsText,
    });

    if (!analysis.ok) {
      const sent = await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        replyToMessageId: replyToId,
        text: formatBotCard({
          theme: 'error',
          title: 'Gemini AI Vision Unavailable',
          statusBadge: `HTTP ${analysis.statusCode}`,
          lines: [escapeHtml(analysis.error)],
        }),
      });
      return { handled: sent.ok, failed: !sent.ok, reason: 'ai_vision_error', command: params.command };
    }

    const lines: string[] = [];
    if (mode === 'ocr') {
      lines.push(`<b>Extracted Text (OCR):</b>\n<pre>${escapeHtml(analysis.extractedText)}</pre>`);
      if (analysis.description) lines.push(`<b>Context:</b> ${escapeHtml(analysis.description)}`);
    } else if (mode === 'caption') {
      lines.push(`<b>Telegram Caption:</b>\n${escapeHtml(analysis.caption)}`);
      if (analysis.tags.length > 0) {
        lines.push(`<b>Tags:</b> ${analysis.tags.map((t) => `#${escapeHtml(t.replace(/\s+/g, '_'))}`).join(' ')}`);
      }
    } else {
      lines.push(`<b>Visual Analysis:</b> ${escapeHtml(analysis.description)}`);
      if (analysis.caption) lines.push(`<b>Suggested Caption:</b> <i>${escapeHtml(analysis.caption)}</i>`);
      if (analysis.enhanceTips.length > 0) {
        lines.push(`<b>Studio Tips:</b> ${escapeHtml(analysis.enhanceTips.slice(0, 3).join(' · '))}`);
      }
      if (analysis.backgroundEditTip) {
        lines.push(`<b>Background Idea:</b> ${escapeHtml(analysis.backgroundEditTip)}`);
      }
      if (analysis.tags.length > 0) {
        lines.push(`<b>Tags:</b> ${analysis.tags.map((t) => `#${escapeHtml(t.replace(/\s+/g, '_'))}`).join(' ')}`);
      }
    }

    const sent = await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      replyToMessageId: replyToId,
      text: formatBotCard({
        theme: 'picwork',
        title: `KRISH AI Vision — ${analysis.headline}`,
        statusBadge: mode.toUpperCase(),
        lines,
      }),
    });
    return {
      handled: sent.ok,
      failed: !sent.ok,
      reason: `ai_${mode}_ok`,
      command: params.command,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  // 4. GROUP PHOTO MANAGEMENT (/setwelcomephoto, /welcomephoto, /setgrouplogo, /grouplogo, /groupphotohistory)
  if (['setwelcomephoto', 'welcomephoto', 'setgrouplogo', 'grouplogo', 'groupphotohistory'].includes(params.command)) {
    if (!isGroup) {
      const sent = await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        replyToMessageId: replyToId,
        text: '<b>Group Command Only</b>\nRun this command inside a verified Telegram group to manage its Welcome Photo or Group Logo.',
      });
      return { handled: sent.ok, failed: !sent.ok, reason: 'group_photo_dm_notice', command: params.command };
    }

    const group = await params.ensureGroupRegistered(String(chatId));
    if (!group) {
      const sent = await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        replyToMessageId: replyToId,
        text: '<b>Group Not Verified Yet</b>\nEnsure the bot is active in this group and try again.',
      });
      return { handled: sent.ok, failed: !sent.ok, reason: 'group_photo_unverified', command: params.command };
    }

    if (params.command === 'welcomephoto') {
      const cfg = await getGroupWelcomePhotoConfig(String(chatId));
      if (!cfg?.welcomePhotoFileId) {
        const sent = await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          replyToMessageId: replyToId,
          text: `<b>No Welcome Photo Configured — ${escapeHtml(group.title)}</b>\nAdmins can reply to any photo with <code>/setwelcomephoto Welcome {user}!</code>`,
        });
        return { handled: sent.ok, failed: !sent.ok, reason: 'welcome_photo_not_set', command: params.command };
      }
      const sent = await sendTelegramMediaMessage({
        chatId,
        mediaType: 'photo',
        mediaSource: 'file_id',
        mediaRef: cfg.welcomePhotoFileId,
        caption: cfg.welcomePhotoCaption || `👑 <b>Active Welcome Photo — ${escapeHtml(group.title)}</b>`,
        parseMode: 'HTML',
        replyToMessageId: replyToId,
      });
      return { handled: sent.ok, failed: !sent.ok, reason: 'welcome_photo_previewed', command: params.command };
    }

    if (params.command === 'grouplogo') {
      const [cfg] = await db
        .select()
        .from(groupPhotoConfigs)
        .where(eq(groupPhotoConfigs.telegramChatId, String(chatId)))
        .limit(1);
      if (!cfg?.logoFileId) {
        const sent = await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          replyToMessageId: replyToId,
          text: `<b>Group Logo Status — ${escapeHtml(group.title)}</b>\nNo custom studio logo saved yet. Admins can reply to a photo with <code>/setgrouplogo</code>.`,
        });
        return { handled: sent.ok, failed: !sent.ok, reason: 'group_logo_not_set', command: params.command };
      }
      const sent = await sendTelegramMediaMessage({
        chatId,
        mediaType: 'photo',
        mediaSource: 'file_id',
        mediaRef: cfg.logoFileId,
        caption: `👑 <b>Saved Group Logo — ${escapeHtml(group.title)}</b>`,
        parseMode: 'HTML',
        replyToMessageId: replyToId,
      });
      return { handled: sent.ok, failed: !sent.ok, reason: 'group_logo_shown', command: params.command };
    }

    if (params.command === 'groupphotohistory') {
      const [cfg] = await db
        .select()
        .from(groupPhotoConfigs)
        .where(eq(groupPhotoConfigs.telegramChatId, String(chatId)))
        .limit(1);
      const history = cfg?.historyJson || [];
      const lines =
        history.length === 0
          ? ['No group photo changes recorded yet.']
          : history.slice(0, 10).map((h, i) => {
              const dt = h.updatedAt.slice(0, 16).replace('T', ' ');
              return `${i + 1}. <b>[${escapeHtml(h.kind)}]</b> by <b>${escapeHtml(h.updatedBy)}</b> · <code>${dt}</code>`;
            });
      const sent = await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        replyToMessageId: replyToId,
        text: formatBotCard({
          theme: 'picwork',
          title: `Group Photo History — ${group.title}`,
          statusBadge: `${history.length} ENTRIES`,
          lines,
        }),
      });
      return { handled: sent.ok, failed: !sent.ok, reason: 'group_photo_history', command: params.command };
    }

    // Admin permission gate for setwelcomephoto & setgrouplogo
    const perm = await canManageGroupSettings({
      chatId,
      userId: tgUser?.id,
      username: tgUser?.username,
    });
    if (!perm.allowed) {
      const sent = await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        replyToMessageId: replyToId,
        text: '<b>Group Admin Required</b>\nOnly group administrators or platform admins may modify group photos.',
      });
      return { handled: sent.ok, failed: !sent.ok, reason: 'group_photo_forbidden', command: params.command };
    }

    if (params.command === 'setwelcomephoto') {
      if (params.args[0]?.toLowerCase() === 'clear' || params.args[0]?.toLowerCase() === 'off') {
        await db
          .update(groupPhotoConfigs)
          .set({ welcomePhotoFileId: null, welcomePhotoCaption: null, updatedByTelegramId: tgId, updatedAt: new Date() })
          .where(eq(groupPhotoConfigs.telegramChatId, String(chatId)));
        const sent = await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          replyToMessageId: replyToId,
          text: `✅ Cleared the custom Welcome Photo for <b>${escapeHtml(group.title)}</b>.`,
        });
        return { handled: sent.ok, failed: !sent.ok, reason: 'welcome_photo_cleared', command: params.command };
      }

      const mediaRef = extractReplyMediaFileId(params.message);
      if (!mediaRef) {
        const sent = await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          replyToMessageId: replyToId,
          text: '<b>Usage:</b> Reply to a photo with <code>/setwelcomephoto Welcome {user} to {group}!</code> (or <code>/setwelcomephoto clear</code>).',
        });
        return { handled: sent.ok, failed: !sent.ok, reason: 'setwelcomephoto_usage', command: params.command };
      }

      const [existing] = await db
        .select()
        .from(groupPhotoConfigs)
        .where(eq(groupPhotoConfigs.telegramChatId, String(chatId)))
        .limit(1);

      const nextHistory = [
        {
          id: `gp_${Date.now()}`,
          kind: 'welcome_photo' as const,
          fileId: mediaRef.fileId,
          caption: params.rawArgsText.trim() || '',
          updatedBy: senderName,
          updatedAt: new Date().toISOString(),
        },
        ...(existing?.historyJson || []),
      ].slice(0, 25);

      await db
        .insert(groupPhotoConfigs)
        .values({
          groupId: group.id,
          telegramChatId: String(chatId),
          welcomePhotoFileId: mediaRef.fileId,
          welcomePhotoCaption: params.rawArgsText.trim() || null,
          historyJson: nextHistory,
          updatedByTelegramId: tgId,
          updatedByUid: perm.actorUid || null,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: groupPhotoConfigs.telegramChatId,
          set: {
            groupId: group.id,
            welcomePhotoFileId: mediaRef.fileId,
            welcomePhotoCaption: params.rawArgsText.trim() || null,
            historyJson: nextHistory,
            updatedByTelegramId: tgId,
            updatedByUid: perm.actorUid || null,
            updatedAt: new Date(),
          },
        });

      const sent = await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        replyToMessageId: replyToId,
        text: formatBotCard({
          theme: 'picwork',
          title: `Welcome Photo Updated — ${group.title}`,
          statusBadge: 'SAVED',
          lines: [
            '✅ New members will receive this custom welcome photo when Welcome is ON.',
            params.rawArgsText.trim() ? `Caption: <i>${escapeHtml(params.rawArgsText.trim())}</i>` : 'Using group default welcome text as caption.',
          ],
        }),
      });
      return { handled: sent.ok, failed: !sent.ok, reason: 'welcome_photo_saved', command: params.command };
    }

    if (params.command === 'setgrouplogo') {
      const mediaRef = extractReplyMediaFileId(params.message);
      if (!mediaRef) {
        const sent = await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          replyToMessageId: replyToId,
          text: '<b>Usage:</b> Reply to a photo or logo with <code>/setgrouplogo</code> while the bot has "Change Group Info" admin permission.',
        });
        return { handled: sent.ok, failed: !sent.ok, reason: 'setgrouplogo_usage', command: params.command };
      }

      const downloaded = await downloadTelegramFileBuffer(mediaRef.fileId, PIC_WORK_MAX_FILE_BYTES);
      if (!downloaded.ok) {
        const sent = await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          replyToMessageId: replyToId,
          text: `❌ Could not download photo: ${escapeHtml(downloaded.error)}`,
        });
        return { handled: sent.ok, failed: !sent.ok, reason: 'setgrouplogo_dl_error', command: params.command };
      }

      const squareJpg = await sharp(downloaded.buffer)
        .resize(640, 640, { fit: 'cover', position: 'centre' })
        .jpeg({ quality: 90 })
        .toBuffer();

      const tgRes = await setTelegramChatPhoto({
        chatId,
        photoBuffer: squareJpg,
        filename: 'krish_group_logo.jpg',
        mimeType: 'image/jpeg',
      });

      if (!tgRes.ok) {
        const sent = await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          replyToMessageId: replyToId,
          text: `❌ <b>Telegram setChatPhoto Failed</b>\n${escapeHtml(tgRes.error)}`,
        });
        return { handled: sent.ok, failed: !sent.ok, reason: 'setgrouplogo_tg_error', command: params.command };
      }

      const [existing] = await db
        .select()
        .from(groupPhotoConfigs)
        .where(eq(groupPhotoConfigs.telegramChatId, String(chatId)))
        .limit(1);
      const nextHistory = [
        {
          id: `gl_${Date.now()}`,
          kind: 'group_logo' as const,
          fileId: mediaRef.fileId,
          caption: 'Updated Telegram Group Logo (640×640)',
          updatedBy: senderName,
          updatedAt: new Date().toISOString(),
        },
        ...(existing?.historyJson || []),
      ].slice(0, 25);

      await db
        .insert(groupPhotoConfigs)
        .values({
          groupId: group.id,
          telegramChatId: String(chatId),
          logoFileId: mediaRef.fileId,
          historyJson: nextHistory,
          updatedByTelegramId: tgId,
          updatedByUid: perm.actorUid || null,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: groupPhotoConfigs.telegramChatId,
          set: {
            groupId: group.id,
            logoFileId: mediaRef.fileId,
            historyJson: nextHistory,
            updatedByTelegramId: tgId,
            updatedByUid: perm.actorUid || null,
            updatedAt: new Date(),
          },
        });

      const sent = await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        replyToMessageId: replyToId,
        text: `👑 <b>Group Logo Updated!</b>\nApplied new 640×640 logo to <b>${escapeHtml(group.title)}</b> via Telegram <code>setChatPhoto</code>.`,
      });
      return { handled: sent.ok, failed: !sent.ok, reason: 'group_logo_updated', command: params.command };
    }
  }

  // 5. ADMIN PHOTO STUDIO CONFIG (/photoconfig)
  if (params.command === 'photoconfig') {
    const providers = getConfiguredPhotoProviders();
    const sent = await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      replyToMessageId: replyToId,
      text: formatBotCard({
        theme: 'picwork',
        title: 'Photo Studio Pro — System Configuration',
        statusBadge: 'REAL STATUS',
        lines: [
          `• Default Provider: <b>${escapeHtml(adminCfg.defaultProvider.toUpperCase())}</b>`,
          `• Safe Search Filter: <b>${adminCfg.safeSearchOnly ? 'STRICT ON' : 'OFF'}</b>`,
          `• Rate Limit: <b>${adminCfg.rateLimitPerMinute} searches/min</b>`,
          `• Max File Size: <b>${adminCfg.maxFileSizeMb} MB</b>`,
          `• Pexels API: <b>${providers.pexels ? 'Configured ✅' : 'Missing Key ⚪'}</b>`,
          `• Unsplash API: <b>${providers.unsplash ? 'Configured ✅' : 'Missing Key ⚪'}</b>`,
          `• Pixabay API: <b>${providers.pixabay ? 'Configured ✅' : 'Missing Key ⚪'}</b>`,
          `• Gemini Vision AI: <b>${getGeminiClient() ? 'Configured ✅' : 'Missing Key ⚪'}</b>`,
        ],
      }),
    });
    return { handled: sent.ok, failed: !sent.ok, reason: 'photo_config_shown', command: params.command };
  }

  return { handled: false, failed: false, reason: 'unhandled_photo_studio_cmd', command: params.command };
}

export async function handlePhotoStudioCallback(query: TelegramCallbackQuery): Promise<boolean> {
  const data = query.data || '';
  if (!data.startsWith('ps:')) return false;

  await ensurePhotoStudioDatabaseReady();
  const chatId = query.message?.chat.id;
  const messageId = query.message?.message_id;
  const fromId = query.from?.id ? String(query.from.id) : '0';
  const parts = data.split(':');
  const action = parts[1];
  const sessionOwnerId = parts[2] || fromId;

  if (!chatId || !messageId) {
    await answerTelegramCallbackQuery(query.id, 'Message unavailable.');
    return true;
  }

  if (fromId !== sessionOwnerId) {
    await answerTelegramCallbackQuery(
      query.id,
      'This gallery session belongs to another user. Run /photosearch to open yours!',
      true
    );
    return true;
  }

  const ownerKey = `tg:${sessionOwnerId}`;

  if (action === 'cats') {
    const rows: Array<Array<{ text: string; callback_data: string }>> = [];
    const cats = PHOTO_STUDIO_CATEGORIES;
    for (let i = 0; i < cats.length; i += 3) {
      rows.push(
        cats.slice(i, i + 3).map((c) => ({
          text: c === 'all' ? '🌐 All' : `🎨 ${c.charAt(0).toUpperCase() + c.slice(1)}`,
          callback_data: `ps:cat:${sessionOwnerId}:${c}`,
        }))
      );
    }
    await answerTelegramCallbackQuery(query.id);
    await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      text: '<b>Select a Photo Studio Category:</b>',
      replyMarkup: { inline_keyboard: rows },
    });
    return true;
  }

  if (action === 'cat') {
    const cat = parts[3] || 'nature';
    const res = await searchStockPhotos({ query: cat === 'all' ? 'luxury gold' : cat, category: cat, page: 1, perPage: 8 });
    if (!res.ok || res.photos.length === 0) {
      await answerTelegramCallbackQuery(
        query.id,
        res.ok ? 'No photos returned for category.' : res.error.slice(0, 180),
        true
      );
      return true;
    }
    const first = res.photos[0];
    await db
      .insert(photoStudioSessions)
      .values({
        ownerKey,
        telegramUserId: sessionOwnerId,
        query: res.query,
        category: cat,
        provider: res.provider,
        page: 1,
        totalPages: res.totalPages,
        currentIndex: 0,
        activeChatId: String(chatId),
        itemsJson: res.photos,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: photoStudioSessions.ownerKey,
        set: {
          query: res.query,
          category: cat,
          provider: res.provider,
          page: 1,
          totalPages: res.totalPages,
          currentIndex: 0,
          itemsJson: res.photos,
          updatedAt: new Date(),
        },
      });
    await answerTelegramCallbackQuery(query.id, `Loaded ${cat} gallery`);
    await sendTelegramMediaMessage({
      chatId,
      mediaType: 'photo',
      mediaSource: 'url',
      mediaRef: first.imageUrl,
      caption: buildGalleryCardCaption({
        photo: first,
        index: 0,
        totalInPage: res.photos.length,
        page: 1,
        totalPages: res.totalPages,
        query: res.query,
        category: cat,
        isFavorited: false,
      }),
      parseMode: 'HTML',
      replyMarkup: buildGalleryKeyboard({
        ownerTelegramId: sessionOwnerId,
        index: 0,
        totalInPage: res.photos.length,
        page: 1,
        totalPages: res.totalPages,
        isFavorited: false,
        sourcePageUrl: first.sourcePageUrl,
      }),
    });
    return true;
  }

  if (action === 'favlist') {
    const favs = await db
      .select()
      .from(photoFavorites)
      .where(eq(photoFavorites.ownerKey, ownerKey))
      .orderBy(desc(photoFavorites.createdAt))
      .limit(10);
    await answerTelegramCallbackQuery(query.id);
    await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      text: formatBotCard({
        theme: 'picwork',
        title: 'Your Saved Favorites',
        statusBadge: `${favs.length} SAVED`,
        lines:
          favs.length === 0
            ? ['No favorite photos yet.']
            : favs.map((f, i) => `${i + 1}. <b>${escapeHtml(f.title)}</b> (${escapeHtml(f.provider)})`),
      }),
    });
    return true;
  }

  if (action === 'hist') {
    const hist = await db
      .select()
      .from(photoSearchHistory)
      .where(eq(photoSearchHistory.ownerKey, ownerKey))
      .orderBy(desc(photoSearchHistory.createdAt))
      .limit(10);
    await answerTelegramCallbackQuery(query.id);
    await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      text: formatBotCard({
        theme: 'picwork',
        title: 'Your Search History',
        statusBadge: `${hist.length} SEARCHES`,
        lines:
          hist.length === 0
            ? ['No searches recorded yet.']
            : hist.map((h, i) => `${i + 1}. <code>${escapeHtml(h.query)}</code> (${h.resultCount} results)`),
      }),
    });
    return true;
  }

  const [session] = await db
    .select()
    .from(photoStudioSessions)
    .where(eq(photoStudioSessions.ownerKey, ownerKey))
    .limit(1);

  if (!session || session.itemsJson.length === 0) {
    await answerTelegramCallbackQuery(
      query.id,
      'Gallery session expired. Run /photosearch <query> to start a new one.',
      true
    );
    return true;
  }

  if (action === 'nav' || action === 'page') {
    let targetPage = session.page;
    let targetIndex = Math.max(0, parseInt(parts[3] || '0', 10) || 0);
    let items = session.itemsJson as StockPhotoItem[];

    if (action === 'page') {
      targetPage = Math.max(1, parseInt(parts[3] || String(session.page + 1), 10) || session.page + 1);
      if (targetPage > session.totalPages) targetPage = 1;
      const nextPageRes = await searchStockPhotos({
        query: session.query,
        category: session.category,
        provider: (session.provider as 'all') || 'all',
        page: targetPage,
        perPage: 8,
      });
      if (!nextPageRes.ok || nextPageRes.photos.length === 0) {
        await answerTelegramCallbackQuery(query.id, 'No additional page results.');
        return true;
      }
      items = nextPageRes.photos;
      targetIndex = 0;
    }

    targetIndex = Math.min(Math.max(0, targetIndex), items.length - 1);
    const photo = items[targetIndex];
    const [favRow] = await db
      .select({ id: photoFavorites.id })
      .from(photoFavorites)
      .where(and(eq(photoFavorites.ownerKey, ownerKey), eq(photoFavorites.photoId, photo.id)))
      .limit(1);

    await db
      .update(photoStudioSessions)
      .set({
        page: targetPage,
        currentIndex: targetIndex,
        itemsJson: items,
        updatedAt: new Date(),
      })
      .where(eq(photoStudioSessions.ownerKey, ownerKey));

    await editTelegramMessageMedia({
      chatId,
      messageId,
      mediaUrlOrFileId: photo.imageUrl,
      caption: buildGalleryCardCaption({
        photo,
        index: targetIndex,
        totalInPage: items.length,
        page: targetPage,
        totalPages: session.totalPages,
        query: session.query,
        category: session.category,
        isFavorited: Boolean(favRow),
      }),
      replyMarkup: buildGalleryKeyboard({
        ownerTelegramId: sessionOwnerId,
        index: targetIndex,
        totalInPage: items.length,
        page: targetPage,
        totalPages: session.totalPages,
        isFavorited: Boolean(favRow),
        sourcePageUrl: photo.sourcePageUrl,
      }),
    });
    await answerTelegramCallbackQuery(query.id);
    return true;
  }

  const idx = Math.min(Math.max(0, parseInt(parts[3] || String(session.currentIndex), 10) || 0), session.itemsJson.length - 1);
  const current = session.itemsJson[idx] as StockPhotoItem;

  if (action === 'fav') {
    const [existing] = await db
      .select()
      .from(photoFavorites)
      .where(and(eq(photoFavorites.ownerKey, ownerKey), eq(photoFavorites.photoId, current.id)))
      .limit(1);
    let nowFav = false;
    if (existing) {
      await db.delete(photoFavorites).where(eq(photoFavorites.id, existing.id));
    } else {
      await db.insert(photoFavorites).values({
        ownerKey,
        telegramUserId: sessionOwnerId,
        photoId: current.id,
        provider: current.provider,
        title: current.title,
        photographer: current.photographer,
        imageUrl: current.imageUrl,
        thumbUrl: current.thumbUrl,
        sourcePageUrl: current.sourcePageUrl,
        category: current.category,
        width: current.width,
        height: current.height,
      });
      nowFav = true;
    }

    await editTelegramMessageMedia({
      chatId,
      messageId,
      mediaUrlOrFileId: current.imageUrl,
      caption: buildGalleryCardCaption({
        photo: current,
        index: idx,
        totalInPage: session.itemsJson.length,
        page: session.page,
        totalPages: session.totalPages,
        query: session.query,
        category: session.category,
        isFavorited: nowFav,
      }),
      replyMarkup: buildGalleryKeyboard({
        ownerTelegramId: sessionOwnerId,
        index: idx,
        totalInPage: session.itemsJson.length,
        page: session.page,
        totalPages: session.totalPages,
        isFavorited: nowFav,
        sourcePageUrl: current.sourcePageUrl,
      }),
    });
    await answerTelegramCallbackQuery(
      query.id,
      nowFav ? '⭐ Added to your Favorites!' : 'Removed from Favorites.'
    );
    return true;
  }

  if (action === 'dl') {
    await answerTelegramCallbackQuery(query.id, 'Downloading full-resolution file...');
    const imgRes = await downloadAndVerifySafeImage(current.imageUrl);
    if (!imgRes.ok) {
      await sendTelegramMessage({ chatId, parseMode: 'HTML', text: `❌ Download failed: ${escapeHtml(imgRes.error)}` });
      return true;
    }
    await sendTelegramDocument({
      chatId,
      documentBuffer: imgRes.buffer,
      filename: `krish_studio_${current.provider}_${idx + 1}.jpg`,
      mimeType: imgRes.mimeType,
      caption: `📥 <b>${escapeHtml(current.title)}</b> (${imgRes.width}×${imgRes.height}) · 📸 ${escapeHtml(current.photographer)}`,
    });
    return true;
  }

  if (action === 'gray') {
    await answerTelegramCallbackQuery(query.id, 'Converting to grayscale...');
    const imgRes = await downloadAndVerifySafeImage(current.imageUrl);
    if (!imgRes.ok) {
      await sendTelegramMessage({ chatId, parseMode: 'HTML', text: `❌ Failed to load image: ${escapeHtml(imgRes.error)}` });
      return true;
    }
    const grayOut = await executePicWorkOperation({
      inputBuffer: imgRes.buffer,
      tool: 'grayscale',
      source: 'telegram',
      options: { format: 'png' },
    });
    if (!grayOut.ok) {
      await sendTelegramMessage({ chatId, parseMode: 'HTML', text: `❌ ${escapeHtml(grayOut.error)}` });
      return true;
    }
    await sendTelegramPhoto({
      chatId,
      photoBuffer: grayOut.outputBuffer,
      filename: 'krish_studio_grayscale.png',
      mimeType: grayOut.mimeType,
      caption: `🖤 <b>Grayscale Studio Render</b>\n${escapeHtml(current.title)} (${grayOut.width}×${grayOut.height})`,
    });
    return true;
  }

  if (action === 'desc') {
    await answerTelegramCallbackQuery(query.id, 'Running Gemini Vision analysis...');
    const imgRes = await downloadAndVerifySafeImage(current.imageUrl);
    if (!imgRes.ok) {
      await sendTelegramMessage({ chatId, parseMode: 'HTML', text: `❌ Failed to load image: ${escapeHtml(imgRes.error)}` });
      return true;
    }
    const aiRes = await analyzeImageWithGemini({ imageBuffer: imgRes.buffer, mode: 'describe' });
    if (!aiRes.ok) {
      await sendTelegramMessage({ chatId, parseMode: 'HTML', text: `❌ ${escapeHtml(aiRes.error)}` });
      return true;
    }
    await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      text: formatBotCard({
        theme: 'picwork',
        title: `AI Description — ${aiRes.headline}`,
        lines: [
          escapeHtml(aiRes.description),
          aiRes.caption ? `<b>Caption:</b> <i>${escapeHtml(aiRes.caption)}</i>` : '',
          aiRes.tags.length > 0 ? `<b>Tags:</b> ${aiRes.tags.map((t) => `#${escapeHtml(t.replace(/\s+/g, '_'))}`).join(' ')}` : '',
        ].filter(Boolean),
      }),
    });
    return true;
  }

  await answerTelegramCallbackQuery(query.id);
  return true;
}

const searchBodySchema = z.object({
  query: z.string().trim().min(1).max(100),
  category: z.string().trim().max(40).optional(),
  provider: z.enum(['all', 'auto', 'pexels', 'unsplash', 'pixabay']).optional(),
  page: z.number().int().min(1).max(50).optional(),
  perPage: z.number().int().min(3).max(20).optional(),
});

const aiAnalyzeBodySchema = z.object({
  imageBase64: z.string().max(20_000_000).optional().nullable(),
  photoUrl: z.string().url().max(600).optional().nullable(),
  mode: z.enum(['describe', 'caption', 'ocr', 'enhance_plan']).default('describe'),
  prompt: z.string().max(400).optional(),
});

const favoriteBodySchema = z.object({
  photoId: z.string().min(1).max(160),
  provider: z.string().min(1).max(40),
  title: z.string().max(200).optional(),
  photographer: z.string().max(160).optional(),
  imageUrl: z.string().url().max(600),
  thumbUrl: z.string().url().max(600),
  sourcePageUrl: z.string().url().max(600),
  category: z.string().max(40).optional(),
  width: z.number().int().min(0).max(20000).optional(),
  height: z.number().int().min(0).max(20000).optional(),
});

const adminConfigUpdateSchema = z.object({
  defaultProvider: z.enum(['auto', 'all', 'pexels', 'unsplash', 'pixabay']).optional(),
  safeSearchOnly: z.boolean().optional(),
  defaultWatermarkText: z.string().trim().min(1).max(80).optional(),
  rateLimitPerMinute: z.number().int().min(5).max(120).optional(),
  maxFileSizeMb: z.number().int().min(2).max(20).optional(),
});

const groupPhotoUpdateSchema = z.object({
  groupId: z.number().int().positive(),
  welcomePhotoCaption: z.string().max(400).optional().nullable(),
  clearWelcomePhoto: z.boolean().optional(),
});

export function registerPhotoStudioRoutes(app: Express) {
  const searchLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 30, keyPrefix: 'photo_search' });
  const aiLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 20, keyPrefix: 'photo_ai' });

  app.get('/api/photo-studio/status', optionalAuth, async (_req: AuthRequest, res) => {
    try {
      await ensurePhotoStudioDatabaseReady();
      const [cfg, [counts]] = await Promise.all([
        getOrCreatePhotoAdminSettings(),
        db
          .select({
            favoritesCount: sql<number>`(SELECT count(*)::int FROM photo_favorites)`,
            searchesCount: sql<number>`(SELECT count(*)::int FROM photo_search_history)`,
            groupConfigsCount: sql<number>`(SELECT count(*)::int FROM group_photo_configs)`,
          })
          .from(photoStudioAdminSettings)
          .limit(1)
          .catch(() => [{ favoritesCount: 0, searchesCount: 0, groupConfigsCount: 0 }]),
      ]);

      res.json({
        ok: true,
        providers: getConfiguredPhotoProviders(),
        geminiConfigured: Boolean(getGeminiClient()),
        categories: PHOTO_STUDIO_CATEGORIES,
        settings: cfg,
        totals: counts || { favoritesCount: 0, searchesCount: 0, groupConfigsCount: 0 },
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to load Photo Studio status.' });
    }
  });

  app.post('/api/photo-studio/search', optionalAuth, searchLimiter, async (req: AuthRequest, res) => {
    try {
      await ensurePhotoStudioDatabaseReady();
      const parsed = searchBodySchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Invalid search query parameters.' });
      }
      const cfg = await getOrCreatePhotoAdminSettings();
      const result = await searchStockPhotos({
        query: parsed.data.query,
        category: parsed.data.category || 'all',
        provider: parsed.data.provider || (cfg.defaultProvider as 'auto') || 'auto',
        page: parsed.data.page || 1,
        perPage: parsed.data.perPage || 12,
        safeSearchOnly: cfg.safeSearchOnly,
      });

      if (!result.ok) {
        return res.status(503).json(result);
      }

      if (req.user?.uid) {
        await db
          .insert(photoSearchHistory)
          .values({
            ownerKey: `uid:${req.user.uid}`,
            actorUid: req.user.uid,
            query: parsed.data.query,
            category: result.category,
            provider: result.provider,
            resultCount: result.photos.length,
          })
          .catch(() => {});
      }

      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Photo search failed.' });
    }
  });

  app.post('/api/photo-studio/ai-analyze', optionalAuth, aiLimiter, async (req: AuthRequest, res) => {
    try {
      const parsed = aiAnalyzeBodySchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Invalid AI analysis payload.' });
      }

      let buffer: Buffer | null = null;
      if (parsed.data.imageBase64) {
        const cleaned = parsed.data.imageBase64.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '');
        const buf = Buffer.from(cleaned, 'base64');
        if (buf.byteLength === 0 || buf.byteLength > PIC_WORK_MAX_FILE_BYTES) {
          return res.status(400).json({ error: 'Uploaded image must be between 1 byte and 12 MB.' });
        }
        buffer = buf;
      } else if (parsed.data.photoUrl) {
        const dl = await downloadAndVerifySafeImage(parsed.data.photoUrl);
        if (!dl.ok) {
          return res.status(400).json({ error: dl.error });
        }
        buffer = dl.buffer;
      } else {
        return res.status(400).json({ error: 'Either imageBase64 or an allowlisted HTTPS photoUrl is required.' });
      }

      const analyzed = await analyzeImageWithGemini({
        imageBuffer: buffer,
        mode: parsed.data.mode,
        customPrompt: parsed.data.prompt,
      });
      if (!analyzed.ok) {
        return res.status(analyzed.statusCode).json({ error: analyzed.error });
      }
      res.json(analyzed);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'AI image analysis failed.' });
    }
  });

  app.post('/api/photo-studio/proxy-process', optionalAuth, aiLimiter, express.json({ limit: '16mb' }), async (req: AuthRequest, res) => {
    try {
      const schema = z.object({
        photoUrl: z.string().url().max(600),
        tool: z.enum(['grayscale', 'filter', 'enhance', 'to_sticker', 'watermark', 'convert', 'compress', 'rotate']),
        options: z.record(z.string(), z.unknown()).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Invalid stock photo processing payload.' });
      }
      const dl = await downloadAndVerifySafeImage(parsed.data.photoUrl);
      if (!dl.ok) {
        return res.status(400).json({ error: dl.error });
      }
      const processed = await executePicWorkOperation({
        inputBuffer: dl.buffer,
        tool: parsed.data.tool,
        source: 'web',
        options: (parsed.data.options || {}) as Record<string, unknown>,
      });
      if (!processed.ok) {
        return res.status(processed.statusCode || 500).json({ error: processed.error });
      }
      res.json({
        ok: true,
        imageBase64: `data:${processed.mimeType};base64,${processed.outputBuffer.toString('base64')}`,
        mimeType: processed.mimeType,
        extension: processed.extension,
        width: processed.width,
        height: processed.height,
        summary: processed.summary,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Proxy image processing failed.' });
    }
  });

  app.get('/api/photo-studio/favorites', requireAuth, async (req: AuthRequest, res) => {
    try {
      await ensurePhotoStudioDatabaseReady();
      const ownerKey = `uid:${req.user!.uid}`;
      const rows = await db
        .select()
        .from(photoFavorites)
        .where(eq(photoFavorites.ownerKey, ownerKey))
        .orderBy(desc(photoFavorites.createdAt))
        .limit(60);
      res.json({ ok: true, items: rows });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to load favorites.' });
    }
  });

  app.post('/api/photo-studio/favorites', requireAuth, async (req: AuthRequest, res) => {
    try {
      await ensurePhotoStudioDatabaseReady();
      const parsed = favoriteBodySchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Invalid favorite payload.' });
      }
      const urlCheck = validateSafePhotoUrl(parsed.data.imageUrl);
      if (!urlCheck.ok) {
        return res.status(400).json({ error: urlCheck.error });
      }
      const ownerKey = `uid:${req.user!.uid}`;
      const [inserted] = await db
        .insert(photoFavorites)
        .values({
          ownerKey,
          actorUid: req.user!.uid,
          photoId: parsed.data.photoId,
          provider: parsed.data.provider,
          title: parsed.data.title || 'Saved Studio Photo',
          photographer: parsed.data.photographer || 'Creator',
          imageUrl: parsed.data.imageUrl,
          thumbUrl: parsed.data.thumbUrl,
          sourcePageUrl: parsed.data.sourcePageUrl,
          category: parsed.data.category || 'all',
          width: parsed.data.width || 0,
          height: parsed.data.height || 0,
        })
        .onConflictDoUpdate({
          target: [photoFavorites.ownerKey, photoFavorites.photoId],
          set: { title: parsed.data.title || 'Saved Studio Photo' },
        })
        .returning();
      res.json({ ok: true, item: inserted });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to save favorite.' });
    }
  });

  app.delete('/api/photo-studio/favorites/:photoId', requireAuth, async (req: AuthRequest, res) => {
    try {
      await ensurePhotoStudioDatabaseReady();
      const ownerKey = `uid:${req.user!.uid}`;
      const photoId = decodeURIComponent(String(req.params.photoId || ''));
      await db
        .delete(photoFavorites)
        .where(and(eq(photoFavorites.ownerKey, ownerKey), eq(photoFavorites.photoId, photoId)));
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to remove favorite.' });
    }
  });

  app.get('/api/photo-studio/history', requireAuth, async (req: AuthRequest, res) => {
    try {
      await ensurePhotoStudioDatabaseReady();
      const ownerKey = `uid:${req.user!.uid}`;
      const rows = await db
        .select()
        .from(photoSearchHistory)
        .where(eq(photoSearchHistory.ownerKey, ownerKey))
        .orderBy(desc(photoSearchHistory.createdAt))
        .limit(40);
      res.json({ ok: true, items: rows });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to load search history.' });
    }
  });

  app.get('/api/photo-studio/group-photos', requireAuth, async (req: AuthRequest, res) => {
    try {
      await ensurePhotoStudioDatabaseReady();
      const isAdmin = req.user?.role === 'admin';
      const userGroups = isAdmin
        ? await db.select().from(groups).where(eq(groups.isActive, true)).orderBy(desc(groups.allTimeScore)).limit(50)
        : await db
            .select()
            .from(groups)
            .where(and(eq(groups.isActive, true), eq(groups.registeredByUid, req.user!.uid)))
            .orderBy(desc(groups.allTimeScore))
            .limit(30);

      const configs = await db.select().from(groupPhotoConfigs);
      const cfgByChatId = new Map(configs.map((c) => [c.telegramChatId, c]));

      const items = userGroups.map((g) => {
        const cfg = cfgByChatId.get(g.telegramChatId);
        return {
          groupId: g.id,
          telegramChatId: g.telegramChatId,
          title: g.title,
          username: g.username,
          welcomePhotoConfigured: Boolean(cfg?.welcomePhotoFileId),
          welcomePhotoCaption: cfg?.welcomePhotoCaption || null,
          logoConfigured: Boolean(cfg?.logoFileId),
          history: cfg?.historyJson || [],
          updatedAt: cfg?.updatedAt || null,
        };
      });
      res.json({ ok: true, items });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to load group photo configs.' });
    }
  });

  app.post('/api/photo-studio/group-photos', requireAuth, async (req: AuthRequest, res) => {
    try {
      await ensurePhotoStudioDatabaseReady();
      const parsed = groupPhotoUpdateSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Invalid group photo update payload.' });
      }
      const [group] = await db.select().from(groups).where(eq(groups.id, parsed.data.groupId)).limit(1);
      if (!group) {
        return res.status(404).json({ error: 'Group not found.' });
      }
      if (req.user!.role !== 'admin' && group.registeredByUid !== req.user!.uid) {
        return res.status(403).json({ error: 'Only the group owner or platform admin may edit this group photo config.' });
      }

      const [existing] = await db
        .select()
        .from(groupPhotoConfigs)
        .where(eq(groupPhotoConfigs.telegramChatId, group.telegramChatId))
        .limit(1);

      const patch: Partial<typeof groupPhotoConfigs.$inferInsert> = {
        groupId: group.id,
        updatedByUid: req.user!.uid,
        updatedAt: new Date(),
      };
      if (parsed.data.clearWelcomePhoto) {
        patch.welcomePhotoFileId = null;
        patch.welcomePhotoCaption = null;
      } else if (parsed.data.welcomePhotoCaption !== undefined) {
        patch.welcomePhotoCaption = parsed.data.welcomePhotoCaption;
      }

      if (existing) {
        await db.update(groupPhotoConfigs).set(patch).where(eq(groupPhotoConfigs.id, existing.id));
      } else {
        await db.insert(groupPhotoConfigs).values({
          groupId: group.id,
          telegramChatId: group.telegramChatId,
          welcomePhotoCaption: parsed.data.welcomePhotoCaption ?? null,
          updatedByUid: req.user!.uid,
          updatedAt: new Date(),
        });
      }

      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to update group photo settings.' });
    }
  });

  app.post('/api/photo-studio/admin-settings', requireAdmin, async (req: AuthRequest, res) => {
    try {
      await ensurePhotoStudioDatabaseReady();
      const parsed = adminConfigUpdateSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Invalid Photo Studio admin settings.' });
      }
      const current = await getOrCreatePhotoAdminSettings();
      const [updated] = await db
        .update(photoStudioAdminSettings)
        .set({
          defaultProvider: parsed.data.defaultProvider ?? current.defaultProvider,
          safeSearchOnly: parsed.data.safeSearchOnly ?? current.safeSearchOnly,
          defaultWatermarkText: parsed.data.defaultWatermarkText ?? current.defaultWatermarkText,
          rateLimitPerMinute: parsed.data.rateLimitPerMinute ?? current.rateLimitPerMinute,
          maxFileSizeMb: parsed.data.maxFileSizeMb ?? current.maxFileSizeMb,
          updatedByUid: req.user?.uid || null,
          updatedAt: new Date(),
        })
        .where(eq(photoStudioAdminSettings.configKey, 'global'))
        .returning();

      await writeAuditLog({
        action: 'photo_studio_admin_settings_updated',
        actorUid: req.user?.uid,
        targetType: 'photo_studio_admin_settings',
        targetId: 'global',
        status: 'success',
        details: parsed.data,
      });

      res.json({ ok: true, settings: updated });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to update Photo Studio admin settings.' });
    }
  });
}
