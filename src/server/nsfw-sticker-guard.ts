/**
 * KRISH GROUP RANKING PRO — NSFW & Abusive Media Guard (/nsfw or /sticker)
 *
 * Blocks ONLY explicit NSFW/pornographic, graphic gore, or severely abusive
 * stickers, photos, videos, and GIFs. Normal stickers, GIFs, photos, and videos
 * are always allowed (strict fail-open threshold >= 0.78 confidence).
 *
 * Uses Gemini Interactions API (`gemini-helium`, `store: false`, `thinking_level: "minimal"`)
 * strictly server-side with `file_unique_id` result caching so repeat stickers/GIFs
 * resolve instantaneously without redundant API calls.
 */

import { GoogleGenAI } from '@google/genai';
import { eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { groups, systemSettings } from '../db/schema.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import { formatKawaiiCard } from './bot-reply-formatter.ts';
import { isAuthorizedTelegramAdmin } from './broadcast.ts';
import type {
  BroadcastCommandMessage,
  TelegramCallbackQuery,
} from './broadcast-commands.ts';
import { isUserApprovedInGroup } from './group-approval-system.ts';
import { isBotOwner } from './group-removal-system.ts';
import {
  logModerationAction,
  markRetainedMessageDeleted,
} from './message-retention.ts';
import {
  answerTelegramCallbackQuery,
  deleteTelegramMessage,
  downloadTelegramFileBuffer,
  editTelegramMessageText,
  isTelegramChatAdministrator,
  restrictTelegramChatMember,
  sendTelegramMessage,
} from './telegram.ts';

export const NSFW_GUARD_COMMANDS = new Set<string>(['nsfw']);

export const NSFW_GUARD_STICKER_SUBCOMMANDS = new Set<string>([
  'on',
  'off',
  'enable',
  'disable',
  'status',
  'toggle',
  'nsfw',
  'guard',
  'protect',
  'shield',
  'action',
  'scan',
  'stickers',
  'sticker',
  'photos',
  'photo',
  'videos',
  'video',
  'gifs',
  'gif',
]);

export type NsfwEnforcementAction = 'delete' | 'warn' | 'mute';
export type NsfwMediaType = 'stickers' | 'photos' | 'videos' | 'gifs';
export type NsfwCategory =
  | 'safe'
  | 'explicit_nudity'
  | 'pornography'
  | 'sexual_acts'
  | 'graphic_gore'
  | 'abusive_content';

export interface NsfwStickerGuardConfig {
  telegramChatId: string;
  enabled: boolean;
  action: NsfwEnforcementAction;
  muteMinutes: number;
  stickers: boolean;
  photos: boolean;
  videos: boolean;
  gifs: boolean;
  blockedCount: number;
  lastBlockedAt: string | null;
  updatedById?: string;
  updatedAt: string;
}

export interface MediaVerdict {
  explicit: boolean;
  category: NsfwCategory;
  confidence: number;
  reason: string;
  cached: boolean;
  skippedReason?: string;
}

export interface TelegramMediaCandidate {
  fileId: string;
  fileUniqueId: string;
  mediaType: NsfwMediaType;
  fallbackMime: string;
  caption?: string;
  setName?: string;
  emoji?: string;
  maxBytes: number;
}

const SETTINGS_PREFIX = 'nsfw_sticker_guard:';
const CONFIG_TTL_MS = 10_000;
const VERDICT_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const VERDICT_CACHE_MAX = 2000;
const EXPLICIT_CONFIDENCE_THRESHOLD = 0.78;
const SCAN_TIMEOUT_MS = 7000;
const MAX_MEDIA_BYTES = 2 * 1024 * 1024;
const STICKER_PACK_EXPLICIT_HINT = /\b(?:porn|xxx|nsfw|hentai|nudes?|sexpack|fuckpack|pussy|dick|cock|boobs|tits|chut|randi|bhenchod|madarchod)\b/i;

const configCache = new Map<string, { config: NsfwStickerGuardConfig; expiresAt: number }>();
const verdictCache = new Map<string, { verdict: Omit<MediaVerdict, 'cached'>; expiresAt: number }>();

let sharedAiClient: GoogleGenAI | null = null;
let sharedAiKey = '';

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') return null;
  if (!sharedAiClient || sharedAiKey !== apiKey) {
    sharedAiClient = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
    sharedAiKey = apiKey;
  }
  return sharedAiClient;
}

export function isNsfwAiScannerAvailable(): boolean {
  return Boolean(getGeminiClient());
}

export function buildDefaultNsfwConfig(chatId: string): NsfwStickerGuardConfig {
  return {
    telegramChatId: chatId,
    enabled: false,
    action: 'delete',
    muteMinutes: 30,
    stickers: true,
    photos: true,
    videos: true,
    gifs: true,
    blockedCount: 0,
    lastBlockedAt: null,
    updatedAt: new Date().toISOString(),
  };
}

function normalizeConfig(chatId: string, raw: unknown): NsfwStickerGuardConfig {
  const base = buildDefaultNsfwConfig(chatId);
  if (!raw || typeof raw !== 'object') return base;
  const r = raw as Partial<NsfwStickerGuardConfig>;
  const action: NsfwEnforcementAction =
    r.action === 'warn' || r.action === 'mute' ? r.action : 'delete';
  return {
    telegramChatId: chatId,
    enabled: Boolean(r.enabled),
    action,
    muteMinutes:
      typeof r.muteMinutes === 'number' && r.muteMinutes >= 1 && r.muteMinutes <= 10080
        ? Math.round(r.muteMinutes)
        : base.muteMinutes,
    stickers: r.stickers !== false,
    photos: r.photos !== false,
    videos: r.videos !== false,
    gifs: r.gifs !== false,
    blockedCount:
      typeof r.blockedCount === 'number' && Number.isFinite(r.blockedCount) && r.blockedCount >= 0
        ? Math.floor(r.blockedCount)
        : 0,
    lastBlockedAt: typeof r.lastBlockedAt === 'string' ? r.lastBlockedAt : null,
    updatedById: typeof r.updatedById === 'string' ? r.updatedById : undefined,
    updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : base.updatedAt,
  };
}

export async function getNsfwGuardConfig(chatId: string): Promise<NsfwStickerGuardConfig> {
  const cleanId = String(chatId).trim();
  const cached = configCache.get(cleanId);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.config;
  }
  try {
    const [row] = await db
      .select({ value: systemSettings.settingValue })
      .from(systemSettings)
      .where(eq(systemSettings.settingKey, `${SETTINGS_PREFIX}${cleanId}`))
      .limit(1);
    const rawVal = row?.value;
    const parsed = typeof rawVal === 'string' ? JSON.parse(rawVal) : rawVal ?? null;
    const cfg = normalizeConfig(cleanId, parsed);
    configCache.set(cleanId, { config: cfg, expiresAt: Date.now() + CONFIG_TTL_MS });
    return cfg;
  } catch {
    return buildDefaultNsfwConfig(cleanId);
  }
}

export async function saveNsfwGuardConfig(
  chatId: string,
  patch: Partial<NsfwStickerGuardConfig>
): Promise<NsfwStickerGuardConfig> {
  const cleanId = String(chatId).trim();
  const current = await getNsfwGuardConfig(cleanId);
  const next = normalizeConfig(cleanId, {
    ...current,
    ...patch,
    telegramChatId: cleanId,
    updatedAt: new Date().toISOString(),
  });
  const settingKey = `${SETTINGS_PREFIX}${cleanId}`;
  await db
    .insert(systemSettings)
    .values({ settingKey, settingValue: next, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: systemSettings.settingKey,
      set: { settingValue: next, updatedAt: new Date() },
    });
  configCache.set(cleanId, { config: next, expiresAt: Date.now() + CONFIG_TTL_MS });
  return next;
}

export function isStickerGuardSubcommand(rawArgsText: string, message: BroadcastCommandMessage): boolean {
  const trimmed = String(rawArgsText || '').trim();
  if (!trimmed) {
    // Empty `/sticker` in a group with no replied photo/media opens the NSFW/Sticker Guard panel
    const chatType = message.chat?.type;
    const isGroup = chatType === 'group' || chatType === 'supergroup';
    const reply = message.reply_to_message as Record<string, unknown> | undefined;
    const hasReplyMedia = Boolean(
      reply?.photo || reply?.sticker || reply?.document || reply?.video || reply?.animation
    );
    return isGroup && !hasReplyMedia;
  }
  const first = trimmed.split(/\s+/)[0].toLowerCase();
  return NSFW_GUARD_STICKER_SUBCOMMANDS.has(first);
}

function detectImageMimeFromBytes(buf: Buffer, fallback: string): string | null {
  if (buf.length < 12) return null;
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  // PNG: 89 50 4E 47
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  // GIF: GIF8
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return 'image/gif';
  // WEBP: RIFF....WEBP
  if (
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  ) {
    return 'image/webp';
  }
  if (fallback.startsWith('image/')) return fallback;
  return null;
}

export function extractMediaCandidateFromMessage(msg: unknown): TelegramMediaCandidate | null {
  if (!msg || typeof msg !== 'object') return null;
  const m = msg as Record<string, any>;
  const caption = typeof m.caption === 'string' && m.caption.trim() ? m.caption.trim().slice(0, 400) : undefined;

  // 1. Sticker (static WebP directly, animated/video via thumbnail)
  if (m.sticker && typeof m.sticker === 'object') {
    const st = m.sticker;
    const isAnimatedOrVideo = Boolean(st.is_animated || st.is_video);
    const thumb = st.thumbnail || st.thumb;
    const fileId = isAnimatedOrVideo ? thumb?.file_id : st.file_id || thumb?.file_id;
    const fileUniqueId = isAnimatedOrVideo
      ? thumb?.file_unique_id || st.file_unique_id
      : st.file_unique_id || thumb?.file_unique_id;
    if (fileId && fileUniqueId) {
      return {
        fileId: String(fileId),
        fileUniqueId: `st:${String(fileUniqueId)}`,
        mediaType: 'stickers',
        fallbackMime: isAnimatedOrVideo ? 'image/jpeg' : 'image/webp',
        caption,
        setName: typeof st.set_name === 'string' ? st.set_name : undefined,
        emoji: typeof st.emoji === 'string' ? st.emoji : undefined,
        maxBytes: MAX_MEDIA_BYTES,
      };
    }
    return null;
  }

  // 2. GIF / Animation (thumbnail preferred for speed; direct GIF only if small)
  if (m.animation && typeof m.animation === 'object') {
    const anim = m.animation;
    const thumb = anim.thumbnail || anim.thumb;
    const canUseDirectGif =
      !thumb?.file_id &&
      anim.mime_type === 'image/gif' &&
      typeof anim.file_size === 'number' &&
      anim.file_size <= 1.5 * 1024 * 1024;
    const fileId = thumb?.file_id || (canUseDirectGif ? anim.file_id : null);
    const fileUniqueId = thumb?.file_unique_id || anim.file_unique_id;
    if (fileId && fileUniqueId) {
      return {
        fileId: String(fileId),
        fileUniqueId: `gif:${String(fileUniqueId)}`,
        mediaType: 'gifs',
        fallbackMime: thumb?.file_id ? 'image/jpeg' : 'image/gif',
        caption,
        maxBytes: MAX_MEDIA_BYTES,
      };
    }
    return null;
  }

  // 3. Video / Video Note (uses thumbnail frame)
  if (m.video || m.video_note) {
    const vid = m.video || m.video_note;
    const thumb = vid?.thumbnail || vid?.thumb;
    if (thumb?.file_id && (thumb.file_unique_id || vid.file_unique_id)) {
      return {
        fileId: String(thumb.file_id),
        fileUniqueId: `vid:${String(thumb.file_unique_id || vid.file_unique_id)}`,
        mediaType: 'videos',
        fallbackMime: 'image/jpeg',
        caption,
        maxBytes: MAX_MEDIA_BYTES,
      };
    }
    return null;
  }

  // 4. Photo (choose compact medium size for low latency & bandwidth)
  if (Array.isArray(m.photo) && m.photo.length > 0) {
    const sorted = [...m.photo]
      .filter((p) => p && typeof p.file_id === 'string')
      .sort((a, b) => (Number(a.width) || 0) - (Number(b.width) || 0));
    const chosen =
      sorted.find((p) => (Number(p.width) || 0) >= 260 && (Number(p.width) || 0) <= 900) ||
      sorted[sorted.length - 1];
    if (chosen?.file_id && chosen.file_unique_id) {
      return {
        fileId: String(chosen.file_id),
        fileUniqueId: `ph:${String(chosen.file_unique_id)}`,
        mediaType: 'photos',
        fallbackMime: 'image/jpeg',
        caption,
        maxBytes: MAX_MEDIA_BYTES,
      };
    }
    return null;
  }

  // 5. Image or GIF sent as Document
  if (m.document && typeof m.document === 'object') {
    const doc = m.document;
    const mime = typeof doc.mime_type === 'string' ? doc.mime_type.toLowerCase() : '';
    const thumb = doc.thumbnail || doc.thumb;
    if (mime === 'image/gif') {
      const fileId = thumb?.file_id || (doc.file_size <= MAX_MEDIA_BYTES ? doc.file_id : null);
      if (fileId && doc.file_unique_id) {
        return {
          fileId: String(fileId),
          fileUniqueId: `gifdoc:${String(doc.file_unique_id)}`,
          mediaType: 'gifs',
          fallbackMime: thumb?.file_id ? 'image/jpeg' : 'image/gif',
          caption,
          maxBytes: MAX_MEDIA_BYTES,
        };
      }
    } else if (mime.startsWith('image/') && doc.file_size <= MAX_MEDIA_BYTES && doc.file_id) {
      return {
        fileId: String(doc.file_id),
        fileUniqueId: `phdoc:${String(doc.file_unique_id || doc.file_id)}`,
        mediaType: 'photos',
        fallbackMime: mime,
        caption,
        maxBytes: MAX_MEDIA_BYTES,
      };
    } else if (mime.startsWith('video/') && thumb?.file_id) {
      return {
        fileId: String(thumb.file_id),
        fileUniqueId: `viddoc:${String(thumb.file_unique_id || doc.file_unique_id)}`,
        mediaType: 'videos',
        fallbackMime: 'image/jpeg',
        caption,
        maxBytes: MAX_MEDIA_BYTES,
      };
    }
  }

  return null;
}

function setCachedVerdict(key: string, verdict: Omit<MediaVerdict, 'cached'>): void {
  if (verdictCache.size >= VERDICT_CACHE_MAX) {
    const oldestKey = verdictCache.keys().next().value;
    if (oldestKey) verdictCache.delete(oldestKey);
  }
  verdictCache.set(key, { verdict, expiresAt: Date.now() + VERDICT_CACHE_TTL_MS });
}

export async function classifyMediaForExplicitNsfw(
  candidate: TelegramMediaCandidate,
  bypassCache = false
): Promise<MediaVerdict> {
  const cacheKey = candidate.caption
    ? `${candidate.fileUniqueId}:cap:${candidate.caption.slice(0, 60)}`
    : candidate.fileUniqueId;

  if (!bypassCache) {
    const cached = verdictCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return { ...cached.verdict, cached: true };
    }
  }

  const ai = getGeminiClient();
  if (!ai) {
    return {
      explicit: false,
      category: 'safe',
      confidence: 0,
      reason: 'AI vision moderation is not configured on the server.',
      cached: false,
      skippedReason: 'ai_not_configured',
    };
  }

  let dl: { ok: true; buffer: Buffer } | { ok: false; error?: string };
  try {
    dl = await Promise.race([
      downloadTelegramFileBuffer(candidate.fileId, candidate.maxBytes),
      new Promise<{ ok: false; error: string }>((resolve) =>
        setTimeout(() => resolve({ ok: false, error: 'download_timeout' }), SCAN_TIMEOUT_MS)
      ),
    ]);
  } catch {
    return {
      explicit: false,
      category: 'safe',
      confidence: 0,
      reason: 'Could not download media for inspection.',
      cached: false,
      skippedReason: 'download_failed',
    };
  }

  if (!dl.ok || !('buffer' in dl) || !dl.buffer?.length) {
    return {
      explicit: false,
      category: 'safe',
      confidence: 0,
      reason: 'Media unavailable for inspection.',
      cached: false,
      skippedReason: 'download_failed',
    };
  }

  const mimeType = detectImageMimeFromBytes(dl.buffer, candidate.fallbackMime);
  if (!mimeType) {
    return {
      explicit: false,
      category: 'safe',
      confidence: 0,
      reason: 'Unsupported media format.',
      cached: false,
      skippedReason: 'unsupported_format',
    };
  }

  const metaHints: string[] = [`Media type: ${candidate.mediaType}`];
  if (candidate.setName && STICKER_PACK_EXPLICIT_HINT.test(candidate.setName)) {
    metaHints.push(`Sticker pack name hint: ${candidate.setName.slice(0, 60)}`);
  }
  if (candidate.caption) {
    metaHints.push(`Caption: ${candidate.caption.slice(0, 200)}`);
  }

  try {
    const interaction = await Promise.race([
      ai.interactions.create({
        model: 'gemini-helium',
        store: false,
        system_instruction:
          'You are a strict, low-false-positive Telegram group content moderator. ' +
          'ONLY flag content as explicit=true if it clearly shows: ' +
          '(1) explicit pornography or sexual acts, ' +
          '(2) explicit nudity of genitalia/explicit sexual exposure, ' +
          '(3) extreme graphic gore/mutilation, or ' +
          '(4) severely abusive hate/slur/obscene visual abuse. ' +
          'Normal cute stickers, anime characters, memes, reaction GIFs, selfies, beach/gym photos, ' +
          'gaming clips, movies, harmless jokes, and ambiguous images MUST be explicit=false and category="safe". ' +
          'When in doubt, allow it (explicit=false).',
        input: [
          {
            type: 'image',
            mime_type: mimeType,
            data: dl.buffer.toString('base64'),
          },
          {
            type: 'text',
            text: `Classify this Telegram media strictly for explicit NSFW or severely abusive content.\n${metaHints.join('\n')}`,
          },
        ],
        generation_config: {
          thinking_level: 'minimal',
        },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              explicit: {
                type: 'boolean',
                description: 'True only if clearly explicit NSFW, graphic gore, or severely abusive.',
              },
              category: {
                type: 'string',
                enum: [
                  'safe',
                  'explicit_nudity',
                  'pornography',
                  'sexual_acts',
                  'graphic_gore',
                  'abusive_content',
                ],
              },
              confidence: {
                type: 'number',
                description: 'Confidence score from 0.0 to 1.0',
              },
              reason: {
                type: 'string',
                description: 'Brief safe non-explicit summary (under 80 chars).',
              },
            },
            required: ['explicit', 'category', 'confidence', 'reason'],
          },
        },
      }),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('moderation_timeout')), SCAN_TIMEOUT_MS)
      ),
    ]);

    const rawText = interaction.output_text?.trim();
    if (!rawText) {
      return {
        explicit: false,
        category: 'safe',
        confidence: 0,
        reason: 'No classification returned.',
        cached: false,
        skippedReason: 'empty_output',
      };
    }

    const parsed = JSON.parse(rawText) as {
      explicit?: boolean;
      category?: NsfwCategory;
      confidence?: number;
      reason?: string;
    };

    const validCategories = new Set<NsfwCategory>([
      'safe',
      'explicit_nudity',
      'pornography',
      'sexual_acts',
      'graphic_gore',
      'abusive_content',
    ]);
    const category: NsfwCategory =
      parsed.category && validCategories.has(parsed.category) ? parsed.category : 'safe';
    const confidence =
      typeof parsed.confidence === 'number' && Number.isFinite(parsed.confidence)
        ? Math.max(0, Math.min(1, parsed.confidence))
        : 0;
    const isExplicit =
      parsed.explicit === true &&
      category !== 'safe' &&
      confidence >= EXPLICIT_CONFIDENCE_THRESHOLD;

    const verdict: Omit<MediaVerdict, 'cached'> = {
      explicit: isExplicit,
      category: isExplicit ? category : 'safe',
      confidence,
      reason: String(parsed.reason || (isExplicit ? 'Explicit content detected' : 'Safe media')).slice(0, 80),
    };
    setCachedVerdict(cacheKey, verdict);
    return { ...verdict, cached: false };
  } catch {
    // Fail open: never falsely block normal stickers/GIFs/photos/videos on transient errors
    return {
      explicit: false,
      category: 'safe',
      confidence: 0,
      reason: 'Scan timed out; media allowed.',
      cached: false,
      skippedReason: 'api_error',
    };
  }
}

async function isExemptFromNsfwGuard(params: {
  groupId: number;
  chatId: string;
  userId: number;
  username?: string;
  senderChatId?: number;
}): Promise<boolean> {
  if (params.userId === 1087968824 && params.senderChatId && String(params.senderChatId) === params.chatId) {
    return true;
  }
  if (params.senderChatId && String(params.senderChatId) === params.chatId) return true;
  if (await isBotOwner(params.userId, params.username).catch(() => false)) return true;
  const plat = await isAuthorizedTelegramAdmin(String(params.userId), params.username).catch(() => ({
    authorized: false,
  }));
  if (plat.authorized) return true;
  if (await isUserApprovedInGroup(params.groupId, params.userId).catch(() => false)) return true;
  const tgAdmin = await isTelegramChatAdministrator(params.chatId, params.userId).catch(() => ({
    isAdmin: false,
  }));
  return tgAdmin.isAdmin === true;
}

function formatCategoryLabel(cat: NsfwCategory): string {
  switch (cat) {
    case 'explicit_nudity':
      return 'Explicit Nudity';
    case 'pornography':
      return 'Pornography';
    case 'sexual_acts':
      return 'Explicit Sexual Content';
    case 'graphic_gore':
      return 'Graphic Gore';
    case 'abusive_content':
      return 'Abusive Content';
    default:
      return 'Safe';
  }
}

function scheduleAutoDelete(chatId: string, messageId: number, delayMs = 8000): void {
  setTimeout(() => {
    void deleteTelegramMessage({ chatId, messageId }).catch(() => {});
  }, delayMs).unref?.();
}

export async function enforceNsfwStickerGuard(params: {
  group: { id: number; telegramChatId: string; title: string };
  chatId: string;
  msg: Record<string, any>;
  fromUser: { id: number; first_name?: string; username?: string };
  senderChatId?: number;
}): Promise<{ blocked: boolean; reason?: string }> {
  const cfg = await getNsfwGuardConfig(params.chatId);
  if (!cfg.enabled) return { blocked: false };

  const candidate = extractMediaCandidateFromMessage(params.msg);
  if (!candidate) return { blocked: false };

  // Respect per-media-type toggle
  if (!cfg[candidate.mediaType]) return { blocked: false };

  // Fast exemption check BEFORE downloading/scanning
  const exempt = await isExemptFromNsfwGuard({
    groupId: params.group.id,
    chatId: params.chatId,
    userId: params.fromUser.id,
    username: params.fromUser.username,
    senderChatId: params.senderChatId,
  });
  if (exempt) return { blocked: false };

  const verdict = await classifyMediaForExplicitNsfw(candidate, false);
  if (!verdict.explicit) return { blocked: false };

  const messageId = Number(params.msg.message_id) || 0;
  if (messageId > 0) {
    await deleteTelegramMessage({ chatId: params.chatId, messageId }).catch(() => {});
    await markRetainedMessageDeleted(params.chatId, messageId).catch(() => {});
  }

  // Optional mute action
  if (cfg.action === 'mute') {
    const untilDate = Math.floor(Date.now() / 1000) + Math.max(1, cfg.muteMinutes) * 60;
    await restrictTelegramChatMember({
      chatId: params.chatId,
      userId: params.fromUser.id,
      untilDateUnix: untilDate,
      permissions: { can_send_messages: false },
    }).catch(() => {});
  }

  await saveNsfwGuardConfig(params.chatId, {
    blockedCount: (cfg.blockedCount || 0) + 1,
    lastBlockedAt: new Date().toISOString(),
  }).catch(() => {});

  await logModerationAction({
    groupId: params.group.id,
    telegramChatId: params.chatId,
    action: `nsfw_${candidate.mediaType}_blocked`,
    targetTelegramId: params.fromUser.id,
    targetName: params.fromUser.first_name || params.fromUser.username || 'Member',
    reason: `NSFW/Sticker Guard: ${formatCategoryLabel(verdict.category)} (${Math.round(verdict.confidence * 100)}%)`,
    telegramMessageId: messageId || undefined,
  }).catch(() => {});

  const userName = escapeHtml(params.fromUser.first_name || params.fromUser.username || 'Member');
  const actionLine =
    cfg.action === 'mute'
      ? `Action: Deleted & muted for ${cfg.muteMinutes}m`
      : cfg.action === 'warn'
        ? 'Action: Deleted & warning issued'
        : 'Action: Message deleted';

  const notice = await sendTelegramMessage({
    chatId: params.chatId,
    parseMode: 'HTML',
    text: formatKawaiiCard({
      theme: 'security',
      title: '🔞 NSFW / STICKER GUARD',
      statusBadge: 'BLOCKED',
      lines: [
        `User: <b>${userName}</b>`,
        `Type: <b>${candidate.mediaType.toUpperCase()}</b> · ${formatCategoryLabel(verdict.category)}`,
        actionLine,
        'Normal GIFs, videos, stickers & photos are allowed.',
      ],
    }),
  }).catch(() => null);

  if (notice && notice.ok && notice.messageId) {
    scheduleAutoDelete(params.chatId, notice.messageId, 8000);
  }

  return { blocked: true, reason: `nsfw_${verdict.category}` };
}

function buildStatusCardAndMarkup(cfg: NsfwStickerGuardConfig): {
  text: string;
  replyMarkup: Record<string, unknown>;
} {
  const aiReady = isNsfwAiScannerAvailable();
  const state = (v: boolean) => (v ? '✅ ON' : '⭕ OFF');

  const text = formatKawaiiCard({
    theme: 'security',
    title: '🔞 NSFW / STICKER GUARD',
    statusBadge: cfg.enabled ? 'ACTIVE' : 'OFF',
    lines: [
      'Blocks only explicit NSFW/abusive stickers, photos, videos & GIFs.',
      'Normal GIFs, videos, stickers & photos are allowed.',
      `Status: <b>${cfg.enabled ? '🟢 ENABLED' : '🔴 DISABLED'}</b>`,
      `Action: <b>${cfg.action.toUpperCase()}</b>${cfg.action === 'mute' ? ` (${cfg.muteMinutes}m)` : ''}`,
      `Stickers: <b>${state(cfg.stickers)}</b> · Photos: <b>${state(cfg.photos)}</b>`,
      `Videos: <b>${state(cfg.videos)}</b> · GIFs: <b>${state(cfg.gifs)}</b>`,
      `Blocked Total: <b>${cfg.blockedCount}</b>`,
      `Scanner: <b>${aiReady ? '🟢 Live Vision Ready' : '⚠️ AI Key Missing (Fail-Open)'}</b>`,
      'Commands: <code>/nsfw on|off</code> · <code>/nsfw action delete|warn|mute</code> · <code>/nsfw scan</code> (reply)',
      'Shortcut: <code>/sticker on|off|status</code> (reply to photo to make a sticker)',
    ],
    footer: 'Admins, owners & approved members are exempt.',
  });

  const replyMarkup = {
    inline_keyboard: [
      [
        {
          text: cfg.enabled ? '🔴 Turn OFF' : '🟢 Turn ON',
          callback_data: `nsfwg:toggle:${cfg.enabled ? 'off' : 'on'}`,
        },
        {
          text: `⚡ Action: ${cfg.action.toUpperCase()}`,
          callback_data: `nsfwg:action:${cfg.action === 'delete' ? 'warn' : cfg.action === 'warn' ? 'mute' : 'delete'}`,
        },
      ],
      [
        { text: `${cfg.stickers ? '✅' : '⭕'} Stickers`, callback_data: `nsfwg:mt:stickers` },
        { text: `${cfg.photos ? '✅' : '⭕'} Photos`, callback_data: `nsfwg:mt:photos` },
      ],
      [
        { text: `${cfg.videos ? '✅' : '⭕'} Videos`, callback_data: `nsfwg:mt:videos` },
        { text: `${cfg.gifs ? '✅' : '⭕'} GIFs`, callback_data: `nsfwg:mt:gifs` },
      ],
      [{ text: '🔄 Refresh', callback_data: 'nsfwg:refresh' }],
    ],
  };

  return { text, replyMarkup };
}

export async function handleNsfwGuardCommand(params: {
  command: string;
  args: string[];
  rawArgsText: string;
  message: BroadcastCommandMessage;
  ensureGroupRegistered?: (chat: any) => Promise<any>;
}): Promise<{ handled: boolean; failed: boolean; reason?: string; command: string; replyMessageId?: number }> {
  const chatId = String(params.message.chat.id);
  const chatType = params.message.chat.type;
  const isGroup = chatType === 'group' || chatType === 'supergroup';
  const from = params.message.from;
  const replyToId = params.message.message_id;

  if (!isGroup) {
    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId: replyToId,
      parseMode: 'HTML',
      text: formatKawaiiCard({
        theme: 'security',
        title: '🔞 NSFW / STICKER GUARD',
        statusBadge: 'GROUP ONLY',
        lines: [
          'Blocks only explicit NSFW/abusive stickers, photos, videos & GIFs.',
          'Normal GIFs, videos, stickers & photos are allowed.',
          'Add @cchatfightbot to a group as Admin and run:',
          '<code>/nsfw on</code> or <code>/sticker on</code>',
        ],
      }),
    });
    return {
      handled: sent.ok,
      failed: !sent.ok,
      reason: 'nsfw_dm_guide',
      command: params.command,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  const sub = (params.args[0] || 'status').toLowerCase();
  const arg1 = (params.args[1] || '').toLowerCase();

  // Admin permission check for mutations & manual scan
  const isStatusOnly = sub === 'status' || sub === 'help' || sub === 'info';
  if (!isStatusOnly) {
    const platCheck = from?.id
      ? await isAuthorizedTelegramAdmin(String(from.id), from.username).catch(() => ({ authorized: false }))
      : { authorized: false };
    const tgCheck = from?.id
      ? await isTelegramChatAdministrator(chatId, from.id).catch(() => ({ isAdmin: false }))
      : { isAdmin: false };
    const isAnonAdmin =
      from?.id === 1087968824 &&
      params.message.sender_chat?.id !== undefined &&
      String(params.message.sender_chat.id) === chatId;
    const allowed =
      isAnonAdmin ||
      (from?.id ? await isBotOwner(from.id, from.username).catch(() => false) : false) ||
      platCheck.authorized ||
      tgCheck.isAdmin === true;
    if (!allowed) {
      const sent = await sendTelegramMessage({
        chatId,
        replyToMessageId: replyToId,
        parseMode: 'HTML',
        text: formatKawaiiCard({
          theme: 'error',
          title: 'ADMIN ONLY',
          statusBadge: 'RESTRICTED',
          lines: ['Only Group Admins or Bot Owners can configure /nsfw or /sticker protection.'],
        }),
      });
      return {
        handled: sent.ok,
        failed: !sent.ok,
        reason: 'nsfw_admin_only',
        command: params.command,
        replyMessageId: sent.ok ? sent.messageId : undefined,
      };
    }
  }

  // Ensure group record exists
  if (params.ensureGroupRegistered) {
    await params.ensureGroupRegistered(params.message.chat).catch(() => {});
  } else {
    await db
      .select({ id: groups.id })
      .from(groups)
      .where(eq(groups.telegramChatId, chatId))
      .limit(1)
      .catch(() => []);
  }

  // Manual diagnostic scan on replied media
  if (sub === 'scan') {
    const replied = params.message.reply_to_message;
    const candidate = extractMediaCandidateFromMessage(replied);
    if (!candidate) {
      const sent = await sendTelegramMessage({
        chatId,
        replyToMessageId: replyToId,
        parseMode: 'HTML',
        text: formatKawaiiCard({
          theme: 'security',
          title: '🔞 NSFW / STICKER SCAN',
          statusBadge: 'USAGE',
          lines: ['Reply to any sticker, photo, video, or GIF with <code>/nsfw scan</code>.'],
        }),
      });
      return {
        handled: sent.ok,
        failed: !sent.ok,
        reason: 'nsfw_scan_no_media',
        command: params.command,
        replyMessageId: sent.ok ? sent.messageId : undefined,
      };
    }

    const verdict = await classifyMediaForExplicitNsfw(candidate, true);
    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId: replyToId,
      parseMode: 'HTML',
      text: formatKawaiiCard({
        theme: 'security',
        title: '🔞 MEDIA SCAN RESULT',
        statusBadge: verdict.explicit ? 'EXPLICIT BLOCK' : 'ALLOWED',
        lines: [
          `Media Type: <b>${candidate.mediaType.toUpperCase()}</b>`,
          `Verdict: <b>${verdict.explicit ? '🚫 Explicit / Abusive' : '✅ Safe (Allowed)'}</b>`,
          `Category: <b>${formatCategoryLabel(verdict.category)}</b>`,
          `Confidence: <b>${Math.round(verdict.confidence * 100)}%</b>`,
          `Note: ${escapeHtml(verdict.reason)}`,
          verdict.skippedReason ? `Status: <code>${escapeHtml(verdict.skippedReason)}</code>` : null,
        ],
      }),
    });
    return {
      handled: sent.ok,
      failed: !sent.ok,
      reason: 'nsfw_scan_done',
      command: params.command,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  let cfg = await getNsfwGuardConfig(chatId);

  if (sub === 'on' || sub === 'enable') {
    cfg = await saveNsfwGuardConfig(chatId, {
      enabled: true,
      updatedById: from?.id ? String(from.id) : undefined,
    });
  } else if (sub === 'off' || sub === 'disable') {
    cfg = await saveNsfwGuardConfig(chatId, {
      enabled: false,
      updatedById: from?.id ? String(from.id) : undefined,
    });
  } else if (sub === 'toggle') {
    cfg = await saveNsfwGuardConfig(chatId, {
      enabled: !cfg.enabled,
      updatedById: from?.id ? String(from.id) : undefined,
    });
  } else if (sub === 'action') {
    const nextAction: NsfwEnforcementAction =
      arg1 === 'warn' || arg1 === 'mute' ? arg1 : 'delete';
    cfg = await saveNsfwGuardConfig(chatId, {
      action: nextAction,
      updatedById: from?.id ? String(from.id) : undefined,
    });
  } else if (
    sub === 'stickers' ||
    sub === 'sticker' ||
    sub === 'photos' ||
    sub === 'photo' ||
    sub === 'videos' ||
    sub === 'video' ||
    sub === 'gifs' ||
    sub === 'gif'
  ) {
    const key: NsfwMediaType = sub.startsWith('sticker')
      ? 'stickers'
      : sub.startsWith('photo')
        ? 'photos'
        : sub.startsWith('video')
          ? 'videos'
          : 'gifs';
    const nextVal = arg1 === 'off' || arg1 === 'disable' ? false : arg1 === 'on' || arg1 === 'enable' ? true : !cfg[key];
    cfg = await saveNsfwGuardConfig(chatId, {
      [key]: nextVal,
      updatedById: from?.id ? String(from.id) : undefined,
    });
  }

  const view = buildStatusCardAndMarkup(cfg);
  const sent = await sendTelegramMessage({
    chatId,
    replyToMessageId: replyToId,
    parseMode: 'HTML',
    text: view.text,
    replyMarkup: view.replyMarkup,
  });

  return {
    handled: sent.ok,
    failed: !sent.ok,
    reason: `nsfw_${sub}`,
    command: params.command,
    replyMessageId: sent.ok ? sent.messageId : undefined,
  };
}

export async function handleNsfwGuardCallback(
  callback: TelegramCallbackQuery
): Promise<{ handled: boolean; failed?: boolean; reason: string }> {
  const data = String(callback.data || '');
  const chatId = callback.message?.chat?.id ? String(callback.message.chat.id) : '';
  const messageId = callback.message?.message_id;
  const userId = callback.from?.id;

  if (!chatId || !userId) {
    await answerTelegramCallbackQuery(callback.id, 'Chat unavailable.', true);
    return { handled: false, failed: true, reason: 'nsfw_cb_chat_unavailable' };
  }

  const [ownerOk, platCheck, tgCheck] = await Promise.all([
    isBotOwner(userId, callback.from?.username).catch(() => false),
    isAuthorizedTelegramAdmin(String(userId), callback.from?.username).catch(() => ({ authorized: false })),
    isTelegramChatAdministrator(chatId, userId).catch(() => ({ isAdmin: false })),
  ]);
  const allowed = ownerOk || platCheck.authorized || tgCheck.isAdmin === true;
  if (!allowed) {
    await answerTelegramCallbackQuery(
      callback.id,
      'Only Group Admins can change NSFW / Sticker Guard settings.',
      true
    );
    return { handled: true, failed: false, reason: 'nsfw_cb_admin_only' };
  }

  let cfg = await getNsfwGuardConfig(chatId);
  let toast = 'Updated';

  if (data === 'nsfwg:toggle:on') {
    cfg = await saveNsfwGuardConfig(chatId, { enabled: true, updatedById: String(userId) });
    toast = 'NSFW / Sticker Guard enabled';
  } else if (data === 'nsfwg:toggle:off') {
    cfg = await saveNsfwGuardConfig(chatId, { enabled: false, updatedById: String(userId) });
    toast = 'NSFW / Sticker Guard disabled';
  } else if (data.startsWith('nsfwg:action:')) {
    const rawAct = data.slice('nsfwg:action:'.length);
    const nextAction: NsfwEnforcementAction =
      rawAct === 'warn' || rawAct === 'mute' ? rawAct : 'delete';
    cfg = await saveNsfwGuardConfig(chatId, { action: nextAction, updatedById: String(userId) });
    toast = `Action set to ${nextAction.toUpperCase()}`;
  } else if (data.startsWith('nsfwg:mt:')) {
    const rawKey = data.slice('nsfwg:mt:'.length) as NsfwMediaType;
    if (rawKey === 'stickers' || rawKey === 'photos' || rawKey === 'videos' || rawKey === 'gifs') {
      cfg = await saveNsfwGuardConfig(chatId, {
        [rawKey]: !cfg[rawKey],
        updatedById: String(userId),
      });
      toast = `${rawKey.toUpperCase()}: ${cfg[rawKey] ? 'ON' : 'OFF'}`;
    }
  } else {
    toast = 'Refreshed';
  }

  await answerTelegramCallbackQuery(callback.id, toast, false);

  if (messageId) {
    const view = buildStatusCardAndMarkup(cfg);
    await editTelegramMessageText({
      chatId,
      messageId,
      text: view.text,
      parseMode: 'HTML',
      replyMarkup: view.replyMarkup,
    }).catch(() => {});
  }
  return { handled: true, failed: false, reason: `nsfw_cb:${data}` };
}
