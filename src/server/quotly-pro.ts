/**
 * KRISH GROUP RANKING PRO — QUOTELY PRO ENGINE
 * Real PostgreSQL + sharp SVG->PNG/WebP QuotLy-style Quote Generator,
 * Community Voting, Group Settings, Official Telegram Sticker Pack Manager,
 * Hindi/English Bilingual Support, and Blockquote Front Style cards.
 */

import crypto from 'node:crypto';
import { and, desc, eq, gte, ilike, lte, or, sql } from 'drizzle-orm';
import sharp from 'sharp';
import { createPool, db } from '../db/index.ts';
import {
  groups,
  quotlyGroupSettings,
  quotlyMessageBuffer,
  quotlyQuotes,
  quotlyUserPrefs,
  quotlyVotes,
  retainedMessages,
  stickerPacks,
} from '../db/schema.ts';
import { getActiveBotContext } from './bot-context.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import { formatKawaiiCard } from './bot-reply-formatter.ts';
import { isAuthorizedTelegramAdmin } from './broadcast.ts';
import type { TelegramCallbackQuery } from './broadcast-commands.ts';
import { isBotOwner } from './group-removal-system.ts';
import {
  addTelegramStickerToSet,
  answerTelegramCallbackQuery,
  createTelegramNewStickerSet,
  deleteTelegramStickerFromSet,
  downloadTelegramFileBuffer,
  editTelegramMessageText,
  getTelegramStickerSet,
  getTelegramUserProfilePhotoBuffer,
  getVerifiedBotInfo,
  isTelegramChatAdministrator,
  sendTelegramMessage,
  sendTelegramPhoto,
  sendTelegramSticker,
  setTelegramStickerPositionInSet,
  uploadTelegramStickerFile,
} from './telegram.ts';
import { upsertUserWhisperPrefs } from './whisper-system.ts';

export interface QuotlyTelegramUser {
  id: number;
  is_bot?: boolean;
  first_name?: string;
  last_name?: string;
  username?: string;
}

export interface QuotlyTelegramMediaNode {
  message_id?: number;
  date?: number;
  text?: string;
  caption?: string;
  photo?: Array<{ file_id: string; width?: number; height?: number }>;
  video?: { file_id: string; file_name?: string; mime_type?: string; thumbnail?: { file_id?: string }; thumb?: { file_id?: string } };
  document?: { file_id: string; file_name?: string; mime_type?: string; thumbnail?: { file_id?: string }; thumb?: { file_id?: string } };
  audio?: { file_id: string; file_name?: string; mime_type?: string };
  voice?: { file_id: string; mime_type?: string };
  animation?: { file_id: string; file_name?: string; mime_type?: string; thumbnail?: { file_id?: string }; thumb?: { file_id?: string } };
  sticker?: {
    file_id: string;
    file_unique_id?: string;
    emoji?: string;
    set_name?: string;
    is_animated?: boolean;
    is_video?: boolean;
    thumbnail?: { file_id?: string };
    thumb?: { file_id?: string };
  };
  from?: QuotlyTelegramUser;
  sender_chat?: { id: number; type?: string; title?: string; username?: string };
  reply_to_message?: QuotlyTelegramMediaNode;
}

export interface TelegramMessage extends QuotlyTelegramMediaNode {
  message_id: number;
  date: number;
  chat: { id: number; type: string; title?: string; username?: string };
}

async function isGroupAdminOrOwner(params: {
  chatId: string | number;
  userId: number;
  username?: string;
  senderChatId?: number | string;
}): Promise<boolean> {
  if (
    params.userId === 1087968824 &&
    params.senderChatId !== undefined &&
    String(params.senderChatId) === String(params.chatId)
  ) {
    return true;
  }
  if (await isBotOwner(params.userId, params.username)) return true;
  const plat = await isAuthorizedTelegramAdmin(String(params.userId), params.username);
  if (plat.authorized) return true;
  const tgAdmin = await isTelegramChatAdministrator(params.chatId, params.userId);
  return tgAdmin.isAdmin;
}

export const QUOTLY_PRO_COMMAND_NAMES = new Set<string>([
  'q',
  'qrate',
  'qrand',
  'qtop',
  'qfind',
  'qsettings',
  'qs',
  'qd',
  'qpos',
  'lang',
]);

export type QuotlyLang = 'en' | 'hi';

export interface QuoteThemePalette {
  key: string;
  label: string;
  bg: string;
  cardBg: string;
  border: string;
  accent: string;
  text: string;
  subText: string;
  replyBg: string;
  isLight: boolean;
}

const NAMED_THEMES: Record<string, QuoteThemePalette> = {
  dark: {
    key: 'dark',
    label: 'Dark',
    bg: '#130F23',
    cardBg: '#1E1736',
    border: '#8B5CF6',
    accent: '#FBBF24',
    text: '#F8FAFC',
    subText: '#C4B5FD',
    replyBg: '#2B214A',
    isLight: false,
  },
  red: {
    key: 'red',
    label: 'Red',
    bg: '#260A10',
    cardBg: '#3D101B',
    border: '#F43F5E',
    accent: '#FDA4AF',
    text: '#FFF1F2',
    subText: '#FECDD3',
    replyBg: '#541727',
    isLight: false,
  },
  blue: {
    key: 'blue',
    label: 'Blue',
    bg: '#081833',
    cardBg: '#10274D',
    border: '#38BDF8',
    accent: '#7DD3FC',
    text: '#F0F9FF',
    subText: '#BAE6FD',
    replyBg: '#17386B',
    isLight: false,
  },
  green: {
    key: 'green',
    label: 'Green',
    bg: '#082015',
    cardBg: '#103524',
    border: '#34D399',
    accent: '#6EE7B7',
    text: '#ECFDF5',
    subText: '#A7F3D0',
    replyBg: '#174A33',
    isLight: false,
  },
  white: {
    key: 'white',
    label: 'White',
    bg: '#E2E8F0',
    cardBg: '#FFFFFF',
    border: '#6366F1',
    accent: '#4F46E5',
    text: '#0F172A',
    subText: '#475569',
    replyBg: '#F1F5F9',
    isLight: true,
  },
  black: {
    key: 'black',
    label: 'Black',
    bg: '#050507',
    cardBg: '#121218',
    border: '#F59E0B',
    accent: '#FBBF24',
    text: '#FAFAFA',
    subText: '#A1A1AA',
    replyBg: '#1E1E28',
    isLight: false,
  },
  purple: {
    key: 'purple',
    label: 'Purple',
    bg: '#1A0C30',
    cardBg: '#2A164B',
    border: '#C084FC',
    accent: '#E879F9',
    text: '#FAF5FF',
    subText: '#E9D5FF',
    replyBg: '#3A1E66',
    isLight: false,
  },
};

const RANDOM_HEX_POOL = [
  '#cbafff',
  '#1d3557',
  '#2b193d',
  '#183a37',
  '#591f0a',
  '#3c1642',
  '#0f4c5c',
  '#fcefb4',
  '#ffd6e0',
  '#231942',
];

function normalizeHex(hexRaw: string): string | null {
  const m = hexRaw.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (!m) return null;
  const digits = m[1];
  if (digits.length === 3) {
    return `#${digits[0]}${digits[0]}${digits[1]}${digits[1]}${digits[2]}${digits[2]}`.toLowerCase();
  }
  return `#${digits.toLowerCase()}`;
}

function buildPaletteFromHex(hex: string, labelOverride?: string): QuoteThemePalette {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  const isLight = luminance > 0.45;

  const mix = (base: number, target: number, ratio: number) =>
    Math.max(0, Math.min(255, Math.round(base + (target - base) * ratio)));
  const toHex = (rr: number, gg: number, bb: number) =>
    `#${[rr, gg, bb].map((n) => n.toString(16).padStart(2, '0')).join('')}`;

  const bg = toHex(mix(r, isLight ? 18 : 0, 0.25), mix(g, isLight ? 18 : 0, 0.25), mix(b, isLight ? 30 : 0, 0.25));
  const replyBg = toHex(
    mix(r, isLight ? 255 : 255, isLight ? 0.35 : 0.14),
    mix(g, isLight ? 255 : 255, isLight ? 0.35 : 0.14),
    mix(b, isLight ? 255 : 255, isLight ? 0.35 : 0.14)
  );
  const border = isLight
    ? toHex(mix(r, 30, 0.45), mix(g, 25, 0.45), mix(b, 80, 0.45))
    : toHex(mix(r, 255, 0.4), mix(g, 255, 0.4), mix(b, 255, 0.4));

  return {
    key: hex,
    label: labelOverride || hex.toUpperCase(),
    bg,
    cardBg: hex,
    border,
    accent: isLight ? '#4338CA' : '#FDE047',
    text: isLight ? '#111827' : '#F8FAFC',
    subText: isLight ? '#374151' : '#E2E8F0',
    replyBg,
    isLight,
  };
}

export function resolveQuoteTheme(colorToken: string): QuoteThemePalette | null {
  const clean = colorToken.trim().toLowerCase();
  if (!clean) return NAMED_THEMES.dark;
  if (NAMED_THEMES[clean]) return NAMED_THEMES[clean];
  if (clean === 'random' || clean === 'randcolor') {
    const pickKeys = ['red', 'blue', 'green', 'purple', 'white', 'black', ...RANDOM_HEX_POOL];
    const picked = pickKeys[crypto.randomInt(0, pickKeys.length)];
    if (NAMED_THEMES[picked]) {
      return { ...NAMED_THEMES[picked], label: `Random (${NAMED_THEMES[picked].label})` };
    }
    return buildPaletteFromHex(picked, `Random (${picked.toUpperCase()})`);
  }
  if (clean.startsWith('#')) {
    const hex = normalizeHex(clean);
    if (!hex) return null;
    return buildPaletteFromHex(hex);
  }
  return null;
}

// ============================================================
// IDEMPOTENT POSTGRESQL TABLE INITIALIZATION
// ============================================================

let quotlyTablesPromise: Promise<void> | null = null;

export async function ensureQuotlyTables(): Promise<void> {
  if (!quotlyTablesPromise) {
    quotlyTablesPromise = (async () => {
      const pool = createPool();
      try {
        await pool.query('SELECT 1 FROM quotly_quotes LIMIT 1');
        await pool.query('SELECT 1 FROM quotly_votes LIMIT 1');
        await pool.query('SELECT 1 FROM quotly_group_settings LIMIT 1');
        await pool.query('SELECT 1 FROM quotly_user_prefs LIMIT 1');
        await pool.query('SELECT 1 FROM quotly_message_buffer LIMIT 1');
        return;
      } catch {
        // Provision tables cleanly only if missing
      }

      await pool.query(`
        CREATE TABLE IF NOT EXISTS quotly_quotes (
          id SERIAL PRIMARY KEY,
          group_id INTEGER REFERENCES groups(id) ON DELETE SET NULL,
          telegram_chat_id TEXT NOT NULL,
          chat_title TEXT,
          original_message_id BIGINT,
          author_telegram_id TEXT,
          author_name TEXT NOT NULL,
          author_username TEXT,
          requested_by_telegram_id TEXT NOT NULL,
          quote_text TEXT NOT NULL,
          message_count INTEGER NOT NULL DEFAULT 1,
          messages_json JSONB NOT NULL DEFAULT '[]'::jsonb,
          theme_color TEXT NOT NULL DEFAULT '#1b1429',
          theme_label TEXT NOT NULL DEFAULT 'Dark',
          output_format TEXT NOT NULL DEFAULT 'webp',
          include_media BOOLEAN NOT NULL DEFAULT TRUE,
          include_reply BOOLEAN NOT NULL DEFAULT TRUE,
          crop_media BOOLEAN NOT NULL DEFAULT FALSE,
          media_file_id TEXT,
          media_type TEXT,
          sticker_file_id TEXT,
          language TEXT NOT NULL DEFAULT 'en',
          upvotes INTEGER NOT NULL DEFAULT 0,
          downvotes INTEGER NOT NULL DEFAULT 0,
          rating_score INTEGER NOT NULL DEFAULT 0,
          is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS idx_quotly_quotes_chat_created
          ON quotly_quotes (telegram_chat_id, created_at);
        CREATE INDEX IF NOT EXISTS idx_quotly_quotes_chat_rating
          ON quotly_quotes (telegram_chat_id, rating_score);
        CREATE INDEX IF NOT EXISTS idx_quotly_quotes_rating
          ON quotly_quotes (rating_score, upvotes);
        CREATE INDEX IF NOT EXISTS idx_quotly_quotes_author
          ON quotly_quotes (author_telegram_id);

        CREATE TABLE IF NOT EXISTS quotly_votes (
          id SERIAL PRIMARY KEY,
          quote_id INTEGER NOT NULL REFERENCES quotly_quotes(id) ON DELETE CASCADE,
          voter_telegram_id TEXT NOT NULL,
          vote_value INTEGER NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE UNIQUE INDEX IF NOT EXISTS uq_quotly_votes_quote_voter
          ON quotly_votes (quote_id, voter_telegram_id);
        CREATE INDEX IF NOT EXISTS idx_quotly_votes_voter
          ON quotly_votes (voter_telegram_id);

        CREATE TABLE IF NOT EXISTS quotly_group_settings (
          telegram_chat_id TEXT PRIMARY KEY,
          group_id INTEGER REFERENCES groups(id) ON DELETE SET NULL,
          quotes_enabled BOOLEAN NOT NULL DEFAULT TRUE,
          default_color TEXT NOT NULL DEFAULT 'dark',
          media_enabled BOOLEAN NOT NULL DEFAULT TRUE,
          crop_by_default BOOLEAN NOT NULL DEFAULT FALSE,
          privacy_enabled BOOLEAN NOT NULL DEFAULT FALSE,
          rating_enabled BOOLEAN NOT NULL DEFAULT TRUE,
          reply_context_enabled BOOLEAN NOT NULL DEFAULT TRUE,
          default_format TEXT NOT NULL DEFAULT 'webp',
          language TEXT NOT NULL DEFAULT 'en',
          group_pack_name TEXT,
          group_pack_title TEXT,
          updated_by_telegram_id TEXT,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS quotly_user_prefs (
          telegram_user_id TEXT PRIMARY KEY,
          language TEXT NOT NULL DEFAULT 'en',
          personal_pack_name TEXT,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS quotly_message_buffer (
          id SERIAL PRIMARY KEY,
          telegram_chat_id TEXT NOT NULL,
          telegram_message_id BIGINT NOT NULL,
          sender_telegram_id TEXT,
          sender_name TEXT NOT NULL DEFAULT 'Member',
          sender_username TEXT,
          text_content TEXT NOT NULL DEFAULT '',
          reply_author_name TEXT,
          reply_snippet TEXT,
          media_file_id TEXT,
          media_type TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE UNIQUE INDEX IF NOT EXISTS uq_quotly_msg_buf_chat_msg
          ON quotly_message_buffer (telegram_chat_id, telegram_message_id);
        CREATE INDEX IF NOT EXISTS idx_quotly_msg_buf_chat_msgid
          ON quotly_message_buffer (telegram_chat_id, telegram_message_id);
      `);
    })().catch((err) => {
      quotlyTablesPromise = null;
      throw err;
    });
  }
  await quotlyTablesPromise;
}

// ============================================================
// BILINGUAL COPY HELPER (ENGLISH + HINDI)
// ============================================================

function qt(lang: QuotlyLang, en: string, hi: string): string {
  return lang === 'hi' ? hi : en;
}

async function resolveEffectiveLanguage(
  userId: string,
  chatId: string,
  isGroup: boolean
): Promise<QuotlyLang> {
  try {
    await ensureQuotlyTables();
    const [uRow] = await db
      .select({ language: quotlyUserPrefs.language })
      .from(quotlyUserPrefs)
      .where(eq(quotlyUserPrefs.telegramUserId, userId))
      .limit(1);
    if (uRow?.language === 'hi' || uRow?.language === 'en') {
      return uRow.language;
    }
    if (isGroup) {
      const [gRow] = await db
        .select({ language: quotlyGroupSettings.language })
        .from(quotlyGroupSettings)
        .where(eq(quotlyGroupSettings.telegramChatId, chatId))
        .limit(1);
      if (gRow?.language === 'hi' || gRow?.language === 'en') {
        return gRow.language;
      }
    }
  } catch {
    // fallback safely
  }
  return 'en';
}

async function getOrCreateQuotlyGroupSettings(
  chatId: string,
  groupId?: number | null
): Promise<typeof quotlyGroupSettings.$inferSelect> {
  await ensureQuotlyTables();
  const [existing] = await db
    .select()
    .from(quotlyGroupSettings)
    .where(eq(quotlyGroupSettings.telegramChatId, chatId))
    .limit(1);
  if (existing) return existing;

  const [created] = await db
    .insert(quotlyGroupSettings)
    .values({
      telegramChatId: chatId,
      groupId: groupId ?? null,
      quotesEnabled: true,
      defaultColor: 'dark',
      mediaEnabled: true,
      cropByDefault: false,
      privacyEnabled: false,
      ratingEnabled: true,
      replyContextEnabled: true,
      defaultFormat: 'webp',
      language: 'en',
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: quotlyGroupSettings.telegramChatId,
      set: { updatedAt: new Date() },
    })
    .returning();
  return created;
}

// ============================================================
// PASSIVE MESSAGE BUFFERING (REAL MULTI-MESSAGE /q 2, /q 3, /q 5)
// ============================================================

function extractMessageMediaInfo(msg: QuotlyTelegramMediaNode): {
  mediaFileId: string | null;
  mediaType: 'photo' | 'sticker' | 'document' | 'unsupported' | null;
  unsupportedReason?: string;
} {
  if (Array.isArray(msg.photo) && msg.photo.length > 0) {
    const largest = msg.photo[msg.photo.length - 1];
    return { mediaFileId: largest.file_id, mediaType: 'photo' };
  }
  const st = (msg as { sticker?: { file_id?: string; is_animated?: boolean; is_video?: boolean; thumbnail?: { file_id?: string }; thumb?: { file_id?: string } } }).sticker;
  if (st?.file_id) {
    if (st.is_animated || st.is_video) {
      const thumbId = st.thumbnail?.file_id || st.thumb?.file_id;
      if (thumbId) return { mediaFileId: thumbId, mediaType: 'sticker' };
      return {
        mediaFileId: null,
        mediaType: 'unsupported',
        unsupportedReason: 'Animated/Video TGS/WEBM stickers without static thumbnail cannot be embedded directly inside static quote images.',
      };
    }
    return { mediaFileId: st.file_id, mediaType: 'sticker' };
  }
  if (msg.document?.file_id) {
    const mime = (msg.document.mime_type || '').toLowerCase();
    if (mime.startsWith('image/')) {
      return { mediaFileId: msg.document.file_id, mediaType: 'document' };
    }
    const thumbId = msg.document.thumbnail?.file_id || msg.document.thumb?.file_id;
    if (thumbId) return { mediaFileId: thumbId, mediaType: 'document' };
    return {
      mediaFileId: null,
      mediaType: 'unsupported',
      unsupportedReason: `Document type (${mime || 'binary'}) does not contain an image preview.`,
    };
  }
  const anyMsg = msg as Record<string, unknown>;
  if (anyMsg.voice || anyMsg.audio || anyMsg.video_note || anyMsg.video || anyMsg.animation) {
    const mediaObj = (anyMsg.video || anyMsg.animation) as
      | { thumbnail?: { file_id?: string }; thumb?: { file_id?: string } }
      | undefined;
    const thumbId = mediaObj?.thumbnail?.file_id || mediaObj?.thumb?.file_id;
    if (thumbId) {
      return { mediaFileId: thumbId, mediaType: 'photo' };
    }
    return {
      mediaFileId: null,
      mediaType: 'unsupported',
      unsupportedReason: 'Voice/audio/video messages without a text caption or image thumbnail cannot be rendered as static image media.',
    };
  }
  return { mediaFileId: null, mediaType: null };
}

export async function recordQuotlyMessageSnapshot(msg: TelegramMessage): Promise<void> {
  if (!msg?.chat?.id || !msg.message_id || msg.from?.is_bot) return;
  const textContent = (msg.text || msg.caption || '').trim();
  const media = extractMessageMediaInfo(msg);
  if (!textContent && !media.mediaFileId) return;
  if (textContent.startsWith('/')) return;

  try {
    await ensureQuotlyTables();
    const senderName =
      [msg.from?.first_name, msg.from?.last_name].filter(Boolean).join(' ').trim() ||
      msg.from?.username ||
      msg.sender_chat?.title ||
      'Member';
    const replyFrom = msg.reply_to_message?.from;
    const replyAuthorName = replyFrom
      ? [replyFrom.first_name, replyFrom.last_name].filter(Boolean).join(' ').trim() || replyFrom.username || 'Member'
      : msg.reply_to_message?.sender_chat?.title || null;
    const replySnippet = msg.reply_to_message
      ? (msg.reply_to_message.text || msg.reply_to_message.caption || '[Media]').trim().slice(0, 140)
      : null;

    await db
      .insert(quotlyMessageBuffer)
      .values({
        telegramChatId: String(msg.chat.id),
        telegramMessageId: msg.message_id,
        senderTelegramId: msg.from?.id ? String(msg.from.id) : null,
        senderName: senderName.slice(0, 120),
        senderUsername: msg.from?.username || null,
        textContent: textContent.slice(0, 3500),
        replyAuthorName: replyAuthorName ? replyAuthorName.slice(0, 80) : null,
        replySnippet,
        mediaFileId: media.mediaFileId,
        mediaType: media.mediaType && media.mediaType !== 'unsupported' ? media.mediaType : null,
        createdAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [quotlyMessageBuffer.telegramChatId, quotlyMessageBuffer.telegramMessageId],
        set: {
          textContent: textContent.slice(0, 3500),
          mediaFileId: media.mediaFileId,
        },
      });
  } catch {
    // Passive snapshot failures must never block normal update processing
  }
}

// ============================================================
// BLOCKQUOTE RESPONSE FORMATTER (SECTION 11 EXACT TEMPLATE)
// ============================================================

function formatQuotlyBlockquoteCard(params: {
  title: string;
  lines: Array<string | false | null | undefined>;
  statusBadge?: string;
  footer?: string;
  theme?: 'sticker' | 'help' | 'settings' | 'ranking' | 'error';
}): string {
  return formatKawaiiCard({
    theme: params.theme || 'sticker',
    headerLabel: '୨୧ KRISH QUOTELY PRO ୨୧',
    title: params.title,
    statusBadge: params.statusBadge,
    lines: params.lines,
    footer: params.footer,
  });
}

// ============================================================
// QUOTELY PRO REAL PNG + WEBP RENDERER (HINDI / ENGLISH / UNICODE)
// ============================================================

interface QuoteMessageItem {
  authorId: string | null;
  authorName: string;
  authorUsername: string | null;
  text: string;
  replyAuthor: string | null;
  replySnippet: string | null;
  mediaBuffer: Buffer | null;
  mediaFileId: string | null;
  mediaType: string | null;
  timestampLabel: string;
}

function xmlSafeText(input: string): string {
  return String(input || '')
    // Keep all Unicode including Hindi Devanagari, punctuation & symbols; strip only invalid XML control chars
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function wrapUnicodeLines(text: string, maxUnitsPerLine: number, maxLines: number): string[] {
  const clean = String(text || '').replace(/\r\n/g, '\n').trim();
  if (!clean) return [];
  const paragraphs = clean.split('\n');
  const lines: string[] = [];

  for (const para of paragraphs) {
    if (lines.length >= maxLines) break;
    const trimmed = para.trim();
    if (!trimmed) {
      if (lines.length > 0 && lines[lines.length - 1] !== '') {
        lines.push('');
      }
      continue;
    }
    const words = trimmed.split(/\s+/);
    let current = '';
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (Array.from(candidate).length <= maxUnitsPerLine) {
        current = candidate;
      } else {
        if (current) {
          lines.push(current);
          if (lines.length >= maxLines) {
            current = '';
            break;
          }
        }
        const chars = Array.from(word);
        if (chars.length > maxUnitsPerLine) {
          lines.push(chars.slice(0, maxUnitsPerLine - 1).join('') + '…');
          current = '';
          if (lines.length >= maxLines) break;
        } else {
          current = word;
        }
      }
    }
    if (current && lines.length < maxLines) {
      lines.push(current);
    }
  }

  if (lines.length >= maxLines && clean.length > lines.join(' ').length + 8) {
    const last = lines[lines.length - 1] || '';
    const chars = Array.from(last);
    lines[lines.length - 1] =
      chars.slice(0, Math.max(1, maxUnitsPerLine - 1)).join('').trimEnd() + '…';
  }
  return lines;
}

async function makeCircularAvatarBuffer(rawImg: Buffer, size = 64): Promise<Buffer | null> {
  try {
    const mask = Buffer.from(
      `<svg width="${size}" height="${size}" xmlns="http://www.w3.org/2000/svg"><circle cx="${size / 2}" cy="${size / 2}" r="${size / 2}" fill="#fff"/></svg>`
    );
    return await sharp(rawImg)
      .resize(size, size, { fit: 'cover', position: 'centre' })
      .composite([{ input: mask, blend: 'dest-in' }])
      .png()
      .toBuffer();
  } catch {
    return null;
  }
}

async function prepareEmbeddedMediaBuffer(
  rawImg: Buffer,
  maxWidth: number,
  cropMedia: boolean
): Promise<{ buf: Buffer; width: number; height: number } | null> {
  try {
    const targetH = cropMedia ? Math.round(maxWidth * 0.54) : Math.round(maxWidth * 0.68);
    const resized = await sharp(rawImg)
      .resize(maxWidth, targetH, {
        fit: cropMedia ? 'cover' : 'inside',
        position: 'centre',
        withoutEnlargement: false,
      })
      .png()
      .toBuffer({ resolveWithObject: true });

    const w = resized.info.width || maxWidth;
    const h = resized.info.height || targetH;
    const radius = 16;
    const mask = Buffer.from(
      `<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg"><rect x="0" y="0" width="${w}" height="${h}" rx="${radius}" ry="${radius}" fill="#fff"/></svg>`
    );
    const rounded = await sharp(resized.data)
      .composite([{ input: mask, blend: 'dest-in' }])
      .png()
      .toBuffer();

    return { buf: rounded, width: w, height: h };
  } catch {
    return null;
  }
}

const FONT_STACK =
  'Noto Sans Devanagari, Noto Sans, DejaVu Sans, Noto Color Emoji, Liberation Sans, sans-serif';

async function renderQuotlyCardImages(params: {
  items: QuoteMessageItem[];
  palette: QuoteThemePalette;
  privacyEnabled: boolean;
  includeReply: boolean;
  cropMedia: boolean;
  quoteIdLabel?: string;
}): Promise<{ webp: Buffer; png: Buffer; width: number; height: number }> {
  const isHighResOnly = params.items.length > 3;
  const canvasW = isHighResOnly ? 740 : 620;
  const padX = 20;
  const avatarSize = 58;
  const bubbleX = padX + avatarSize + 14;
  const bubbleW = canvasW - bubbleX - padX;
  const innerPadX = 22;
  const maxCharsPerLine = canvasW >= 700 ? 40 : 32;
  const maxLinesPerMsg = params.items.length > 1 ? 6 : 12;

  const avatarCache = new Map<string, Buffer | null>();
  if (!params.privacyEnabled) {
    const uniqueAuthorIds = Array.from(
      new Set(params.items.map((x) => x.authorId).filter((x): x is string => Boolean(x)))
    ).slice(0, 5);
    await Promise.all(
      uniqueAuthorIds.map(async (uid) => {
        const res = await getTelegramUserProfilePhotoBuffer(uid).catch(() => null);
        if (res && res.ok) {
          const circ = await makeCircularAvatarBuffer(res.buffer, avatarSize);
          avatarCache.set(uid, circ);
        } else {
          avatarCache.set(uid, null);
        }
      })
    );
  }

  // Compute vertical layout per bubble cleanly
  const layouts: Array<{
    item: QuoteMessageItem;
    y: number;
    h: number;
    lines: string[];
    replyLines: string[];
    preparedMedia: { buf: Buffer; width: number; height: number } | null;
    avatarBuf: Buffer | null;
    showAuthorHeader: boolean;
    authorLabel: string;
    handleLabel: string;
  }> = [];

  let cursorY = 18;
  for (let i = 0; i < params.items.length; i++) {
    const item = params.items[i];
    const prev = i > 0 ? params.items[i - 1] : null;
    const sameSenderAsPrev = Boolean(
      prev &&
        ((prev.authorId && item.authorId && prev.authorId === item.authorId) ||
          prev.authorName === item.authorName)
    );
    const showAuthorHeader = !sameSenderAsPrev;
    const authorLabel = params.privacyEnabled
      ? `Member #${i + 1}`
      : Array.from(item.authorName).slice(0, 26).join('');
    const handleLabel =
      !params.privacyEnabled && item.authorUsername ? `@${item.authorUsername.slice(0, 20)}` : '';

    const preparedMedia =
      item.mediaBuffer ? await prepareEmbeddedMediaBuffer(item.mediaBuffer, bubbleW - innerPadX * 2, params.cropMedia) : null;

    const replyLines =
      params.includeReply && item.replyAuthor && item.replySnippet
        ? wrapUnicodeLines(`${item.replyAuthor}: ${item.replySnippet}`, maxCharsPerLine + 4, 2)
        : [];

    const textLines = item.text ? wrapUnicodeLines(item.text, maxCharsPerLine, maxLinesPerMsg) : [];

    let boxH = 22;
    if (showAuthorHeader) boxH += 32;
    if (replyLines.length > 0) boxH += 20 + replyLines.length * 20 + 10;
    if (preparedMedia) boxH += preparedMedia.height + 12;
    if (textLines.length > 0) boxH += textLines.length * 30 + 6;
    if (!preparedMedia && textLines.length === 0) boxH += 30;
    boxH += 16;

    const avatarBuf =
      !params.privacyEnabled && item.authorId ? avatarCache.get(item.authorId) ?? null : null;

    layouts.push({
      item,
      y: cursorY,
      h: boxH,
      lines: textLines.length > 0 ? textLines : preparedMedia ? [] : ['(empty message)'],
      replyLines,
      preparedMedia,
      avatarBuf,
      showAuthorHeader,
      authorLabel,
      handleLabel,
    });

    cursorY += boxH + 12;
  }

  const footerH = 28;
  const totalHeight = Math.max(170, cursorY + footerH + 8);
  const p = params.palette;

  const svgParts: string[] = [
    `<svg width="${canvasW}" height="${totalHeight}" xmlns="http://www.w3.org/2000/svg">`,
    `<defs>`,
    `  <linearGradient id="bgGrad" x1="0" y1="0" x2="1" y2="1">`,
    `    <stop offset="0%" stop-color="${p.bg}"/>`,
    `    <stop offset="100%" stop-color="${p.cardBg}"/>`,
    `  </linearGradient>`,
    `  <linearGradient id="avGrad" x1="0" y1="0" x2="1" y2="1">`,
    `    <stop offset="0%" stop-color="${p.border}"/>`,
    `    <stop offset="100%" stop-color="${p.accent}"/>`,
    `  </linearGradient>`,
    `</defs>`,
    `<rect x="0" y="0" width="${canvasW}" height="${totalHeight}" rx="28" fill="url(#bgGrad)"/>`,
  ];

  const composites: Array<{ input: Buffer; left: number; top: number }> = [];

  for (let i = 0; i < layouts.length; i++) {
    const L = layouts[i];
    const nextIsSame =
      i + 1 < layouts.length &&
      ((layouts[i + 1].item.authorId && L.item.authorId && layouts[i + 1].item.authorId === L.item.authorId) ||
        layouts[i + 1].item.authorName === L.item.authorName);

    // Bubble Card
    svgParts.push(
      `<rect x="${bubbleX}" y="${L.y}" width="${bubbleW}" height="${L.h}" rx="22" fill="${p.cardBg}" stroke="${p.border}" stroke-width="2.2"/>`
    );

    // Draw avatar at bottom of sender's last consecutive bubble
    if (!nextIsSame) {
      const avX = padX;
      const avY = L.y + L.h - avatarSize;
      if (L.avatarBuf) {
        composites.push({ input: L.avatarBuf, left: avX, top: avY });
        svgParts.push(
          `<circle cx="${avX + avatarSize / 2}" cy="${avY + avatarSize / 2}" r="${avatarSize / 2 + 1.5}" fill="none" stroke="${p.border}" stroke-width="2.5"/>`
        );
      } else {
        const initials = (Array.from(L.authorLabel).slice(0, 2).join('') || 'KR').toUpperCase();
        svgParts.push(
          `<circle cx="${avX + avatarSize / 2}" cy="${avY + avatarSize / 2}" r="${avatarSize / 2}" fill="url(#avGrad)"/>`,
          `<text x="${avX + avatarSize / 2}" y="${avY + avatarSize / 2 + 7}" text-anchor="middle" font-family="${FONT_STACK}" font-size="21" font-weight="bold" fill="#FFFFFF">${xmlSafeText(initials)}</text>`
        );
      }
    }

    let innerY = L.y + 24;
    if (L.showAuthorHeader) {
      svgParts.push(
        `<text x="${bubbleX + innerPadX}" y="${innerY + 6}" font-family="${FONT_STACK}" font-size="21" font-weight="bold" fill="${p.accent}">${xmlSafeText(L.authorLabel)}</text>`
      );
      if (L.handleLabel) {
        svgParts.push(
          `<text x="${bubbleX + bubbleW - innerPadX}" y="${innerY + 5}" text-anchor="end" font-family="${FONT_STACK}" font-size="15" fill="${p.subText}">${xmlSafeText(L.handleLabel)}</text>`
        );
      }
      innerY += 32;
    }

    if (L.replyLines.length > 0) {
      const repBoxH = 14 + L.replyLines.length * 20;
      svgParts.push(
        `<rect x="${bubbleX + innerPadX}" y="${innerY - 12}" width="${bubbleW - innerPadX * 2}" height="${repBoxH}" rx="10" fill="${p.replyBg}"/>`,
        `<rect x="${bubbleX + innerPadX}" y="${innerY - 12}" width="5" height="${repBoxH}" rx="2" fill="${p.border}"/>`
      );
      L.replyLines.forEach((rl, rIdx) => {
        svgParts.push(
          `<text x="${bubbleX + innerPadX + 14}" y="${innerY + 6 + rIdx * 20}" font-family="${FONT_STACK}" font-size="14" font-weight="${rIdx === 0 ? 'bold' : 'normal'}" fill="${p.subText}">${xmlSafeText(rl)}</text>`
        );
      });
      innerY += repBoxH + 10;
    }

    if (L.preparedMedia) {
      const mediaTop = Math.max(0, innerY - 10);
      composites.push({
        input: L.preparedMedia.buf,
        left: bubbleX + innerPadX,
        top: mediaTop,
      });
      innerY = mediaTop + L.preparedMedia.height + 24;
    }

    L.lines.forEach((line, lIdx) => {
      svgParts.push(
        `<text x="${bubbleX + innerPadX}" y="${innerY + 6 + lIdx * 30}" font-family="${FONT_STACK}" font-size="22" fill="${p.text}">${xmlSafeText(line)}</text>`
      );
    });

    // Subtle timestamp bottom-right of bubble
    svgParts.push(
      `<text x="${bubbleX + bubbleW - 18}" y="${L.y + L.h - 10}" text-anchor="end" font-family="${FONT_STACK}" font-size="12" fill="${p.subText}">${xmlSafeText(L.item.timestampLabel)}</text>`
    );
  }

  // Subtle KRISH QUOTELY PRO watermark footer
  const watermark = params.quoteIdLabel
    ? `KRISH QUOTELY PRO · ${params.quoteIdLabel}`
    : 'KRISH QUOTELY PRO · @cchatfightbot';
  svgParts.push(
    `<text x="${canvasW - padX}" y="${totalHeight - 12}" text-anchor="end" font-family="${FONT_STACK}" font-size="13" font-weight="bold" fill="${p.subText}">${xmlSafeText(watermark)}</text>`,
    `</svg>`
  );

  const svgBuf = Buffer.from(svgParts.join('\n'), 'utf8');
  let baseImg = sharp({
    create: {
      width: canvasW,
      height: totalHeight,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  });

  const allLayers: Array<{ input: Buffer; left?: number; top?: number }> = [
    { input: svgBuf, left: 0, top: 0 },
    ...composites,
  ];

  const fullPng = await baseImg.composite(allLayers).png({ compressionLevel: 7 }).toBuffer();

  // Sticker requires <= 512x512 max dimension + <= 512KB
  let quality = 92;
  let webp = await sharp(fullPng)
    .resize(512, 512, { fit: 'inside', withoutEnlargement: false })
    .webp({ quality })
    .toBuffer();
  while (webp.byteLength > 495 * 1024 && quality > 35) {
    quality -= 15;
    webp = await sharp(fullPng)
      .resize(512, 512, { fit: 'inside', withoutEnlargement: false })
      .webp({ quality })
      .toBuffer();
  }

  return {
    webp,
    png: fullPng,
    width: canvasW,
    height: totalHeight,
  };
}

// ============================================================
// PARSE /q ARGUMENTS (MULTI-OPTION COMBINATIONS)
// ============================================================

interface ParsedQuoteArgs {
  subAction: 'quote' | 'rate' | 'rand' | 'top' | 'find';
  subQuery: string;
  count: number;
  palette: QuoteThemePalette | null;
  explicitColorToken: string | null;
  includeMedia: boolean | null; // null = follow group default
  cropMedia: boolean | null;
  textOnly: boolean;
  includeReply: boolean | null;
  outputFormat: 'webp' | 'png' | null;
  invalidReason?: string;
}

function parseQuoteCommandArgs(args: string[], defaultColorKey: string): ParsedQuoteArgs {
  const tokens = args.map((a) => a.trim()).filter(Boolean);
  if (tokens.length > 0) {
    const first = tokens[0].toLowerCase();
    if (first === 'rate') {
      return {
        subAction: 'rate',
        subQuery: tokens.slice(1).join(' '),
        count: 1,
        palette: null,
        explicitColorToken: null,
        includeMedia: null,
        cropMedia: null,
        textOnly: false,
        includeReply: null,
        outputFormat: null,
      };
    }
    if (first === 'rand' || first === 'randomquote') {
      return {
        subAction: 'rand',
        subQuery: '',
        count: 1,
        palette: null,
        explicitColorToken: null,
        includeMedia: null,
        cropMedia: null,
        textOnly: false,
        includeReply: null,
        outputFormat: null,
      };
    }
    if (first === 'top') {
      return {
        subAction: 'top',
        subQuery: tokens.slice(1).join(' '),
        count: 1,
        palette: null,
        explicitColorToken: null,
        includeMedia: null,
        cropMedia: null,
        textOnly: false,
        includeReply: null,
        outputFormat: null,
      };
    }
    if (first === 'find' || first === 'search') {
      return {
        subAction: 'find',
        subQuery: tokens.slice(1).join(' '),
        count: 1,
        palette: null,
        explicitColorToken: null,
        includeMedia: null,
        cropMedia: null,
        textOnly: false,
        includeReply: null,
        outputFormat: null,
      };
    }
  }

  let count = 1;
  let explicitColorToken: string | null = null;
  let palette: QuoteThemePalette | null = resolveQuoteTheme(defaultColorKey) || NAMED_THEMES.dark;
  let includeMedia: boolean | null = null;
  let cropMedia: boolean | null = null;
  let textOnly = false;
  let includeReply: boolean | null = null;
  let outputFormat: 'webp' | 'png' | null = null;

  for (const rawTok of tokens) {
    const t = rawTok.toLowerCase();
    if (/^-?\d+$/.test(t)) {
      const n = Number(t);
      if (!Number.isInteger(n) || n < 1 || n > 10) {
        return {
          subAction: 'quote',
          subQuery: '',
          count: 1,
          palette: null,
          explicitColorToken: null,
          includeMedia,
          cropMedia,
          textOnly,
          includeReply,
          outputFormat,
          invalidReason: `Invalid message count "${rawTok}". Choose between 1 and 10 messages (e.g. /q 2, /q 3, /q 5).`,
        };
      }
      count = n;
      continue;
    }

    if (t === 'm' || t === 'media') {
      includeMedia = true;
      textOnly = false;
      continue;
    }
    if (t === 'crop' || t === 'c') {
      includeMedia = true;
      cropMedia = true;
      textOnly = false;
      continue;
    }
    if (t === 'text' || t === 'txt') {
      includeMedia = false;
      textOnly = true;
      continue;
    }
    if (t === 'r' || t === 'rp' || t === 'reply') {
      includeReply = true;
      continue;
    }
    if (t === 'nr' || t === 'noreply') {
      includeReply = false;
      continue;
    }
    if (t === 'i' || t === 'img' || t === 'png') {
      outputFormat = 'png';
      continue;
    }
    if (t === 'webp' || t === 's' || t === 'sticker') {
      outputFormat = 'webp';
      continue;
    }

    const maybeColor = resolveQuoteTheme(t);
    if (maybeColor) {
      palette = maybeColor;
      explicitColorToken = rawTok;
      continue;
    }

    return {
      subAction: 'quote',
      subQuery: '',
      count,
      palette: null,
      explicitColorToken: rawTok,
      includeMedia,
      cropMedia,
      textOnly,
      includeReply,
      outputFormat,
      invalidReason: t.startsWith('#')
        ? `Invalid HEX color "${rawTok}". Use 3 or 6 hex digits like #cbafff or #ff4d6d.`
        : `Invalid quote option/color "${rawTok}". Valid colors: red, blue, green, white, black, purple, random, #HEX. Flags: 1-10, m/media, crop, text, r/rp/reply, i/img/png.`,
    };
  }

  return {
    subAction: 'quote',
    subQuery: '',
    count,
    palette,
    explicitColorToken,
    includeMedia,
    cropMedia,
    textOnly,
    includeReply,
    outputFormat,
  };
}

// ============================================================
// COLLECT SINGLE OR MULTIPLE ELIGIBLE MESSAGES
// ============================================================

async function collectQuoteMessages(params: {
  chatId: string;
  replied: QuotlyTelegramMediaNode;
  count: number;
  includeMedia: boolean;
  includeReply: boolean;
  lang: QuotlyLang;
}): Promise<{ ok: true; items: QuoteMessageItem[] } | { ok: false; errorTitle: string; errorDetail: string }> {
  const { replied, count, chatId, includeMedia, includeReply, lang } = params;
  const media = extractMessageMediaInfo(replied);

  // Explicit check if user passed /q m or /q crop on unsupported or missing media
  if (includeMedia && media.mediaType === 'unsupported' && !(replied.text || replied.caption)) {
    return {
      ok: false,
      errorTitle: qt(lang, 'UNSUPPORTED MEDIA TYPE', 'असमर्थित मीडिया प्रकार'),
      errorDetail:
        media.unsupportedReason ||
        qt(
          lang,
          'This message media format cannot be converted into a static quote image.',
          'इस संदेश के मीडिया फ़ॉर्मेट को कोट इमेज में बदला नहीं जा सकता।'
        ),
    };
  }

  const buildItemFromLiveMsg = async (msg: QuotlyTelegramMediaNode): Promise<QuoteMessageItem> => {
    const mInfo = extractMessageMediaInfo(msg);
    let mediaBuffer: Buffer | null = null;
    if (includeMedia && mInfo.mediaFileId) {
      const dl = await downloadTelegramFileBuffer(mInfo.mediaFileId, 6 * 1024 * 1024).catch(() => null);
      if (dl && dl.ok) mediaBuffer = dl.buffer;
    }
    const authorName =
      [msg.from?.first_name, msg.from?.last_name].filter(Boolean).join(' ').trim() ||
      msg.from?.username ||
      msg.sender_chat?.title ||
      'Member';
    const replyFrom = msg.reply_to_message?.from;
    const replyAuthor =
      includeReply && msg.reply_to_message
        ? replyFrom
          ? [replyFrom.first_name, replyFrom.last_name].filter(Boolean).join(' ').trim() || replyFrom.username || 'Member'
          : msg.reply_to_message.sender_chat?.title || 'Member'
        : null;
    const replySnippet =
      includeReply && msg.reply_to_message
        ? (msg.reply_to_message.text || msg.reply_to_message.caption || '[Media]').trim().slice(0, 120)
        : null;

    const dt = msg.date ? new Date(msg.date * 1000) : new Date();
    const timestampLabel = dt.toISOString().slice(11, 16) + ' UTC';
    return {
      authorId: msg.from?.id ? String(msg.from.id) : null,
      authorName,
      authorUsername: msg.from?.username || null,
      text: (msg.text || msg.caption || '').trim(),
      replyAuthor,
      replySnippet,
      mediaBuffer,
      mediaFileId: mInfo.mediaFileId,
      mediaType: mInfo.mediaType && mInfo.mediaType !== 'unsupported' ? mInfo.mediaType : null,
      timestampLabel,
    };
  };

  const firstItem = await buildItemFromLiveMsg(replied);

  if (count <= 1) {
    if (!firstItem.text && !firstItem.mediaBuffer) {
      return {
        ok: false,
        errorTitle: qt(lang, 'EMPTY OR UNSUPPORTED MESSAGE', 'खाली या असमर्थित संदेश'),
        errorDetail: qt(
          lang,
          'The replied message has no text caption or downloadable image media to quote.',
          'रिप्लाई किए गए संदेश में कोट करने के लिए कोई टेक्स्ट या इमेज नहीं है।'
        ),
      };
    }
    return { ok: true, items: [firstItem] };
  }

  const anchorMsgId = typeof replied.message_id === 'number' ? replied.message_id : 0;

  // Multi-message quote (/q 2, /q 3, /q 5): collect consecutive messages from buffer starting at anchorMsgId
  const bufferedForward =
    anchorMsgId > 0
      ? await db
          .select()
          .from(quotlyMessageBuffer)
          .where(
            and(
              eq(quotlyMessageBuffer.telegramChatId, chatId),
              gte(quotlyMessageBuffer.telegramMessageId, anchorMsgId)
            )
          )
          .orderBy(quotlyMessageBuffer.telegramMessageId)
          .limit(count + 2)
      : [];

  // If few forward messages exist (e.g., user replied to the latest message), also inspect preceding retained/buffered history
  let selectedRows = bufferedForward.filter((r) => r.telegramMessageId !== anchorMsgId);

  if (selectedRows.length + 1 < count) {
    const needed = count - 1 - selectedRows.length;
    const bufferedBefore =
      anchorMsgId > 0
        ? await db
            .select()
            .from(quotlyMessageBuffer)
            .where(
              and(
                eq(quotlyMessageBuffer.telegramChatId, chatId),
                lte(quotlyMessageBuffer.telegramMessageId, anchorMsgId - 1)
              )
            )
            .orderBy(desc(quotlyMessageBuffer.telegramMessageId))
            .limit(needed)
        : [];

    if (bufferedBefore.length > 0) {
      selectedRows = [...bufferedBefore.reverse(), ...selectedRows];
    } else {
      // Fallback to existing retained_messages table in the group
      const retainedBefore = await db
        .select()
        .from(retainedMessages)
        .where(
          and(
            eq(retainedMessages.telegramChatId, chatId),
            eq(retainedMessages.isDeleted, false),
            eq(retainedMessages.sentByBot, false),
            eq(retainedMessages.isService, false)
          )
        )
        .orderBy(desc(retainedMessages.telegramMessageId))
        .limit(needed + 2);

      const fallbackBefore = retainedBefore
        .filter((r) => r.telegramMessageId !== replied.message_id && (r.textContent || '').trim().length > 0 && !(r.textContent || '').trim().startsWith('/'))
        .slice(0, needed)
        .reverse()
        .map((r) => ({
          id: r.id,
          telegramChatId: r.telegramChatId,
          telegramMessageId: r.telegramMessageId,
          senderTelegramId: r.senderTelegramId,
          senderName: r.senderName,
          senderUsername: r.senderUsername,
          textContent: r.textContent || '',
          replyAuthorName: null as string | null,
          replySnippet: null as string | null,
          mediaFileId: null as string | null,
          mediaType: null as string | null,
          createdAt: r.createdAt,
        }));
      selectedRows = [...fallbackBefore, ...selectedRows];
    }
  }

  const combinedRows: Array<{ msgId: number; item?: QuoteMessageItem; row?: typeof quotlyMessageBuffer.$inferSelect }> = [
    { msgId: anchorMsgId, item: firstItem },
    ...selectedRows.slice(0, count - 1).map((r) => ({ msgId: r.telegramMessageId, row: r })),
  ];
  combinedRows.sort((a, b) => a.msgId - b.msgId);

  const items: QuoteMessageItem[] = [];
  for (const entry of combinedRows.slice(0, count)) {
    if (entry.item) {
      items.push(entry.item);
      continue;
    }
    const r = entry.row!;
    let mBuf: Buffer | null = null;
    if (includeMedia && r.mediaFileId) {
      const dl = await downloadTelegramFileBuffer(r.mediaFileId, 4 * 1024 * 1024).catch(() => null);
      if (dl && dl.ok) mBuf = dl.buffer;
    }
    items.push({
      authorId: r.senderTelegramId || null,
      authorName: r.senderName || 'Member',
      authorUsername: r.senderUsername || null,
      text: r.textContent || '',
      replyAuthor: includeReply ? r.replyAuthorName : null,
      replySnippet: includeReply ? r.replySnippet : null,
      mediaBuffer: mBuf,
      mediaFileId: r.mediaFileId,
      mediaType: r.mediaType,
      timestampLabel: r.createdAt.toISOString().slice(11, 16) + ' UTC',
    });
  }

  const nonEmpty = items.filter((it) => Boolean(it.text || it.mediaBuffer));
  if (nonEmpty.length === 0) {
    return {
      ok: false,
      errorTitle: qt(lang, 'NO ELIGIBLE MESSAGES FOUND', 'कोई योग्य संदेश नहीं मिला'),
      errorDetail: qt(
        lang,
        'Could not collect eligible messages for this quote.',
        'इस कोट के लिए कोई योग्य संदेश नहीं मिल सका।'
      ),
    };
  }
  return { ok: true, items: nonEmpty };
}

// ============================================================
// VOTING & QUOTE COMMUNITY VIEWS (/q rate, /qrand, /qtop, /qfind)
// ============================================================

function formatQuoteInlineKeyboard(quoteId: number, upvotes: number, downvotes: number, includeNextRand = false) {
  const row1 = [
    { text: `👍 ${upvotes}`, callback_data: `ql:vote:up:${quoteId}` },
    { text: `👎 ${downvotes}`, callback_data: `ql:vote:down:${quoteId}` },
    { text: `🏆 Top Quotes`, callback_data: `ql:top:0` },
  ];
  if (includeNextRand) {
    return { inline_keyboard: [row1, [{ text: '🔀 Next Random Quote', callback_data: 'ql:rand' }]] };
  }
  return { inline_keyboard: [row1] };
}

function buildQuoteSummaryCard(quote: typeof quotlyQuotes.$inferSelect, lang: QuotlyLang, headerTitle?: string): string {
  const authorDisplay = quote.authorUsername
    ? `@${quote.authorUsername}`
    : quote.authorName;
  const scoreSign = quote.ratingScore > 0 ? `+${quote.ratingScore}` : String(quote.ratingScore);
  return formatQuotlyBlockquoteCard({
    theme: 'sticker',
    title: headerTitle || qt(lang, 'QUOTE GENERATED SUCCESSFULLY', 'कोट सफलतापूर्वक बन गया'),
    statusBadge: `#${quote.id}`,
    lines: [
      `${qt(lang, 'Original Author', 'मूल लेखक')}: <b>${escapeHtml(authorDisplay)}</b>`,
      `${qt(lang, 'Quote ID', 'कोट आईडी')}: <code>#${quote.id}</code>`,
      `${qt(lang, 'Theme', 'थीम')}: <b>${escapeHtml(quote.themeLabel)}</b> (<code>${escapeHtml(quote.themeColor)}</code>)`,
      `${qt(lang, 'Rating', 'रेटिंग')}: <b>${scoreSign}</b> (👍 ${quote.upvotes} · 👎 ${quote.downvotes})`,
      `❝ <i>${escapeHtml(quote.quoteText.slice(0, 260))}${quote.quoteText.length > 260 ? '…' : ''}</i> ❞`,
    ],
  });
}

async function renderTopQuotesPage(
  chatId: string,
  isGroup: boolean,
  page: number,
  lang: QuotlyLang
): Promise<{ text: string; replyMarkup: Record<string, unknown> }> {
  const pageSize = 8;
  const safePage = Math.max(0, page);

  const scopeRows = isGroup
    ? await db
        .select()
        .from(quotlyQuotes)
        .where(and(eq(quotlyQuotes.telegramChatId, chatId), eq(quotlyQuotes.isDeleted, false)))
        .orderBy(desc(quotlyQuotes.ratingScore), desc(quotlyQuotes.upvotes), desc(quotlyQuotes.id))
        .limit(pageSize + 1)
        .offset(safePage * pageSize)
    : await db
        .select()
        .from(quotlyQuotes)
        .where(eq(quotlyQuotes.isDeleted, false))
        .orderBy(desc(quotlyQuotes.ratingScore), desc(quotlyQuotes.upvotes), desc(quotlyQuotes.id))
        .limit(pageSize + 1)
        .offset(safePage * pageSize);

  const hasMore = scopeRows.length > pageSize;
  const items = scopeRows.slice(0, pageSize);

  const lines =
    items.length > 0
      ? items.map((q, idx) => {
          const rank = safePage * pageSize + idx + 1;
          const medal = rank === 1 ? '🥇' : rank === 2 ? '🥈' : rank === 3 ? '🥉' : `<b>#${rank}</b>`;
          const author = q.authorUsername ? `@${q.authorUsername}` : q.authorName;
          const snippet = q.quoteText.replace(/\s+/g, ' ').slice(0, 62);
          return `${medal} [<code>#${q.id}</code>] <b>${escapeHtml(author)}</b> (⭐ ${q.ratingScore >= 0 ? `+${q.ratingScore}` : q.ratingScore} · 👍${q.upvotes}/👎${q.downvotes}): <i>${escapeHtml(snippet)}${q.quoteText.length > 62 ? '…' : ''}</i>`;
        })
      : [
          qt(
            lang,
            'No saved quotes found yet. Reply to any message with /q to save and rate quotes!',
            'अभी तक कोई कोट सेव नहीं हुआ है। किसी संदेश पर /q से रिप्लाई करें!'
          ),
        ];

  const navRow: Array<Record<string, string>> = [];
  if (safePage > 0) navRow.push({ text: '⬅ Prev', callback_data: `ql:top:${safePage - 1}` });
  navRow.push({ text: '🔀 Random Quote', callback_data: 'ql:rand' });
  if (hasMore) navRow.push({ text: 'Next ➡', callback_data: `ql:top:${safePage + 1}` });

  return {
    text: formatQuotlyBlockquoteCard({
      theme: 'ranking',
      title: qt(
        lang,
        isGroup ? 'TOP GROUP QUOTES LEADERBOARD' : 'GLOBAL TOP QUOTES LEADERBOARD',
        isGroup ? 'ग्रुप टॉप कोट्स लीडरबोर्ड' : 'ग्लोबल टॉप कोट्स लीडरबोर्ड'
      ),
      statusBadge: `PAGE ${safePage + 1}`,
      lines,
      footer: qt(lang, 'Use /q rate <id> or /qfind <keyword> to vote & search', 'वोट करने के लिए /q rate <id> या /qfind <शब्द> का उपयोग करें'),
    }),
    replyMarkup: { inline_keyboard: [navRow] },
  };
}

// ============================================================
// INTERACTIVE /qsettings KEYBOARD (ALL 9 CONTROLS REAL)
// ============================================================

async function buildGroupSettingsView(
  settings: typeof quotlyGroupSettings.$inferSelect,
  langOverride?: QuotlyLang
): Promise<{ text: string; replyMarkup: Record<string, unknown> }> {
  const lang = langOverride || (settings.language === 'hi' ? 'hi' : 'en');
  const text = formatQuotlyBlockquoteCard({
    theme: 'settings',
    title: qt(lang, 'QUOTELY PRO GROUP SETTINGS', 'कोटली प्रो ग्रुप सेटिंग्स'),
    statusBadge: settings.quotesEnabled ? 'ACTIVE' : 'PAUSED',
    lines: [
      `${qt(lang, 'Quotes Status', 'कोट्स स्थिति')}: <b>${settings.quotesEnabled ? qt(lang, 'Enabled', 'चालू') : qt(lang, 'Disabled', 'बंद')}</b>`,
      `${qt(lang, 'Default Theme Color', 'डिफ़ॉल्ट रंग')}: <b>${escapeHtml(settings.defaultColor.toUpperCase())}</b>`,
      `${qt(lang, 'Media & Cropping', 'मीडिया और क्रॉप')}: <b>${settings.mediaEnabled ? 'ON' : 'OFF'}</b> · Crop Default: <b>${settings.cropByDefault ? 'ON' : 'OFF'}</b>`,
      `${qt(lang, 'Privacy Mode (Hide IDs/@)', 'प्राइवेसी मोड')}: <b>${settings.privacyEnabled ? 'ON' : 'OFF'}</b>`,
      `${qt(lang, 'Community Rating', 'रेटिंग सिस्टम')}: <b>${settings.ratingEnabled ? 'ON' : 'OFF'}</b>`,
      `${qt(lang, 'Reply Context Snippet', 'रिप्लाई प्रिव्यू')}: <b>${settings.replyContextEnabled ? 'ON' : 'OFF'}</b>`,
      `${qt(lang, 'Language', 'भाषा')}: <b>${settings.language === 'hi' ? 'हिंदी (HI)' : 'English (EN)'}</b>`,
      ...(settings.groupPackName ? [`Group Sticker Pack: <code>${escapeHtml(settings.groupPackName)}</code>`] : []),
    ],
    footer: qt(lang, 'Only authorized Group Admins can change these settings.', 'केवल अधिकृत ग्रुप एडमिन ही सेटिंग्स बदल सकते हैं।'),
  });

  const replyMarkup = {
    inline_keyboard: [
      [
        {
          text: settings.quotesEnabled ? '✅ Enable Quotes (ON)' : '✅ Enable Quotes',
          callback_data: 'qlcfg:enable',
        },
        {
          text: !settings.quotesEnabled ? '⛔ Disable Quotes (OFF)' : '⛔ Disable Quotes',
          callback_data: 'qlcfg:disable',
        },
      ],
      [
        { text: `🎨 Default Color: ${settings.defaultColor.toUpperCase()}`, callback_data: 'qlcfg:color_menu' },
        {
          text: `🖼️ Media: ${settings.mediaEnabled ? 'ON' : 'OFF'}`,
          callback_data: 'qlcfg:media_menu',
        },
      ],
      [
        {
          text: `🕵️ Privacy: ${settings.privacyEnabled ? 'ON' : 'OFF'}`,
          callback_data: 'qlcfg:toggle_privacy',
        },
        {
          text: `⭐ Ratings: ${settings.ratingEnabled ? 'ON' : 'OFF'}`,
          callback_data: 'qlcfg:toggle_rating',
        },
      ],
      [
        {
          text: `💬 Reply Box: ${settings.replyContextEnabled ? 'ON' : 'OFF'}`,
          callback_data: 'qlcfg:toggle_reply',
        },
        {
          text: `🌐 Lang: ${settings.language === 'hi' ? 'HI 🇮🇳' : 'EN 🇬🇧'}`,
          callback_data: 'qlcfg:toggle_lang',
        },
      ],
      [{ text: '♻️ Reset Settings to Default', callback_data: 'qlcfg:reset' }],
    ],
  };

  return { text, replyMarkup };
}

// ============================================================
// STICKER PACK MANAGEMENT (/qs [emoji], /qd, /qpos <n>)
// ============================================================

async function resolveTargetStickerPack(params: {
  isGroup: boolean;
  chatId: string;
  chatTitle?: string;
  userId: string;
  firstName: string;
  botUsername: string;
}): Promise<{ packName: string; packTitle: string; ownerTelegramId: string }> {
  const cleanBot = params.botUsername.replace(/^@/, '');
  if (params.isGroup) {
    const absChat = String(params.chatId).replace(/[^0-9]/g, '').slice(-12) || 'grp';
    const settings = await getOrCreateQuotlyGroupSettings(params.chatId);
    const packName = settings.groupPackName || `kq_${absChat}_by_${cleanBot}`.slice(0, 64);
    const packTitle =
      settings.groupPackTitle ||
      `${(params.chatTitle || 'KRISH Group').slice(0, 32)} Quotes · KRISH`;
    return { packName, packTitle: packTitle.slice(0, 64), ownerTelegramId: params.userId };
  }
  const [uPref] = await db
    .select()
    .from(quotlyUserPrefs)
    .where(eq(quotlyUserPrefs.telegramUserId, params.userId))
    .limit(1);
  const packName = uPref?.personalPackName || `kqu_${params.userId}_by_${cleanBot}`.slice(0, 64);
  const packTitle = `${params.firstName.slice(0, 28)} Quotes · KRISH`;
  return { packName, packTitle: packTitle.slice(0, 64), ownerTelegramId: params.userId };
}

function extractSingleEmoji(input: string): string {
  const clean = input.trim();
  if (!clean) return '💬';
  const match = clean.match(/(\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*)/u);
  return match ? match[1] : '💬';
}

// ============================================================
// MAIN COMMAND HANDLER
// ============================================================

export async function handleQuotlyProCommand(params: {
  updateId: number;
  command: string;
  rawArgsText: string;
  args: string[];
  message: TelegramMessage;
  ensureGroupRegistered: (chatId: string) => Promise<typeof groups.$inferSelect | null>;
}): Promise<{
  handled: boolean;
  failed?: boolean;
  reason: string;
  command: string;
  replyMessageId?: number;
}> {
  const cmd = params.command.toLowerCase();
  if (!QUOTLY_PRO_COMMAND_NAMES.has(cmd)) {
    return { handled: false, command: cmd, reason: 'not_quotly_command' };
  }

  const chat = params.message.chat;
  const from = params.message.from;
  if (!from) {
    return { handled: false, command: cmd, reason: 'missing_sender' };
  }

  const chatId = String(chat.id);
  const userId = String(from.id);
  const isGroup = chat.type === 'group' || chat.type === 'supergroup';
  const replyToId = isGroup ? params.message.message_id : undefined;
  const actorName = [from.first_name, from.last_name].filter(Boolean).join(' ').trim() || from.username || `User ${userId}`;

  await ensureQuotlyTables();
  const lang = await resolveEffectiveLanguage(userId, chatId, isGroup);

  const sendCard = async (
    text: string,
    replyMarkup?: Record<string, unknown>,
    reason = `quotly:${cmd}`
  ) => {
    const sent = await sendTelegramMessage({
      chatId: chat.id,
      replyToMessageId: replyToId,
      parseMode: 'HTML',
      text,
      replyMarkup,
    });
    return {
      handled: true,
      failed: !sent.ok,
      command: cmd,
      reason: sent.ok ? reason : `quotly_send_failed:${sent.error}`,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  };

  try {
    // --------------------------------------------------------
    // 1. /lang — HINDI & ENGLISH PREFERENCE (QUOTLY + WHISPER SYNCED)
    // --------------------------------------------------------
    if (cmd === 'lang') {
      const requested = (params.args[0] || '').trim().toLowerCase();
      if (requested === 'en' || requested === 'english' || requested === 'hi' || requested === 'hindi') {
        const nextLang: QuotlyLang = requested.startsWith('hi') ? 'hi' : 'en';
        await db
          .insert(quotlyUserPrefs)
          .values({ telegramUserId: userId, language: nextLang, updatedAt: new Date() })
          .onConflictDoUpdate({
            target: quotlyUserPrefs.telegramUserId,
            set: { language: nextLang, updatedAt: new Date() },
          });
        await upsertUserWhisperPrefs({ telegramUserId: userId, language: nextLang }).catch(() => {});
        if (isGroup) {
          const isAdmin = await isGroupAdminOrOwner({
            chatId: chat.id,
            userId: from.id,
            username: from.username,
            senderChatId: params.message.sender_chat?.id,
          }).catch(() => false);
          if (isAdmin) {
            await getOrCreateQuotlyGroupSettings(chatId);
            await db
              .update(quotlyGroupSettings)
              .set({ language: nextLang, updatedByTelegramId: userId, updatedAt: new Date() })
              .where(eq(quotlyGroupSettings.telegramChatId, chatId));
          }
        }
        return await sendCard(
          formatQuotlyBlockquoteCard({
            theme: 'settings',
            title: qt(nextLang, 'LANGUAGE UPDATED SUCCESSFULLY', 'भाषा सफलतापूर्वक अपडेट हो गई'),
            statusBadge: nextLang.toUpperCase(),
            lines: [
              `User: <b>${escapeHtml(actorName)}</b>`,
              `${qt(nextLang, 'Active Bot Language', 'सक्रिय बॉट भाषा')}: <b>${nextLang === 'hi' ? '🇮🇳 हिंदी (HI)' : '🇬🇧 English (EN)'}</b>`,
              qt(
                nextLang,
                'Applies to QuotLy Pro & Whisper messages automatically.',
                'यह सेटिंग QuotLy Pro और Whisper संदेशों पर तुरंत लागू हो गई है।'
              ),
            ],
          }),
          {
            inline_keyboard: [
              [
                { text: nextLang === 'en' ? '🇬🇧 English (EN) ✅' : '🇬🇧 English (EN)', callback_data: 'qlang:en' },
                { text: nextLang === 'hi' ? '🇮🇳 हिंदी (HI) ✅' : '🇮🇳 हिंदी (HI)', callback_data: 'qlang:hi' },
              ],
            ],
          },
          `quotly_lang_${nextLang}`
        );
      }

      if (requested) {
        return await sendCard(
          formatQuotlyBlockquoteCard({
            theme: 'error',
            title: qt(lang, 'UNSUPPORTED LANGUAGE', 'असमर्थित भाषा'),
            statusBadge: 'INVALID ARG',
            lines: [
              `<code>${escapeHtml(requested)}</code> is not supported yet.`,
              'Supported languages: <code>en</code> (English) and <code>hi</code> (Hindi / हिंदी).',
              'Usage: <code>/lang en</code> or <code>/lang hi</code>',
            ],
          })
        );
      }

      return await sendCard(
        formatQuotlyBlockquoteCard({
          theme: 'settings',
          title: qt(lang, 'LANGUAGE SETTINGS (EN / HI)', 'भाषा सेटिंग्स (अंग्रेज़ी / हिंदी)'),
          statusBadge: lang.toUpperCase(),
          lines: [
            `User: <b>${escapeHtml(actorName)}</b>`,
            `${qt(lang, 'Active Language', 'वर्तमान भाषा')}: <b>${lang === 'hi' ? '🇮🇳 हिंदी (HI)' : '🇬🇧 English (EN)'}</b>`,
            qt(
              lang,
              'Choose your preferred language below or run /lang en | /lang hi.',
              'नीचे अपनी पसंदीदा भाषा चुनें या /lang en | /lang hi का उपयोग करें।'
            ),
          ],
        }),
        {
          inline_keyboard: [
            [
              { text: lang === 'en' ? '🇬🇧 English (EN) ✅' : '🇬🇧 English (EN)', callback_data: 'qlang:en' },
              { text: lang === 'hi' ? '🇮🇳 हिंदी (HI) ✅' : '🇮🇳 हिंदी (HI)', callback_data: 'qlang:hi' },
            ],
          ],
        }
      );
    }

    // --------------------------------------------------------
    // 2. /qsettings — ADMIN-ONLY INTERACTIVE GROUP SETTINGS
    // --------------------------------------------------------
    if (cmd === 'qsettings') {
      if (isGroup) {
        const isAdmin = await isGroupAdminOrOwner({
          chatId: chat.id,
          userId: from.id,
          username: from.username,
          senderChatId: params.message.sender_chat?.id,
        });
        if (!isAdmin) {
          return await sendCard(
            formatQuotlyBlockquoteCard({
              theme: 'error',
              title: qt(lang, 'PERMISSION DENIED', 'अनुमति अस्वीकृत'),
              statusBadge: 'ADMIN ONLY',
              lines: [
                qt(
                  lang,
                  'Only authorized Group Admins or Owner can configure QuotLy Pro group settings.',
                  'केवल अधिकृत ग्रुप एडमिन ही QuotLy Pro ग्रुप सेटिंग्स बदल सकते हैं।'
                ),
              ],
            })
          );
        }
      }
      const grp = isGroup ? await params.ensureGroupRegistered(chatId).catch(() => null) : null;
      const settings = await getOrCreateQuotlyGroupSettings(chatId, grp?.id ?? null);
      const view = await buildGroupSettingsView(settings, lang);
      return await sendCard(view.text, view.replyMarkup);
    }

    // --------------------------------------------------------
    // 3. /qrand — RANDOM SAVED QUOTE
    // --------------------------------------------------------
    if (cmd === 'qrand') {
      let rows = isGroup
        ? await db
            .select()
            .from(quotlyQuotes)
            .where(and(eq(quotlyQuotes.telegramChatId, chatId), eq(quotlyQuotes.isDeleted, false)))
            .orderBy(sql`RANDOM()`)
            .limit(1)
        : [];
      if (rows.length === 0) {
        rows = await db
          .select()
          .from(quotlyQuotes)
          .where(eq(quotlyQuotes.isDeleted, false))
          .orderBy(sql`RANDOM()`)
          .limit(1);
      }
      const q = rows[0];
      if (!q) {
        return await sendCard(
          formatQuotlyBlockquoteCard({
            theme: 'help',
            title: qt(lang, 'NO SAVED QUOTES YET', 'अभी कोई कोट सेव नहीं है'),
            statusBadge: 'EMPTY',
            lines: [
              qt(
                lang,
                'Reply to any message in this chat with /q to generate and save the first quote!',
                'पहला कोट बनाने और सेव करने के लिए किसी संदेश पर /q लिखकर रिप्लाई करें!'
              ),
            ],
          })
        );
      }
      return await sendCard(
        buildQuoteSummaryCard(q, lang, qt(lang, 'RANDOM COMMUNITY QUOTE', 'रैंडम कम्युनिटी कोट')),
        formatQuoteInlineKeyboard(q.id, q.upvotes, q.downvotes, true)
      );
    }

    // --------------------------------------------------------
    // 4. /qtop — TOP-RATED QUOTE LEADERBOARD
    // --------------------------------------------------------
    if (cmd === 'qtop') {
      const pageArg = Number(params.args[0] || 1);
      const pageIdx = Number.isFinite(pageArg) && pageArg >= 1 ? Math.trunc(pageArg) - 1 : 0;
      const view = await renderTopQuotesPage(chatId, isGroup, pageIdx, lang);
      return await sendCard(view.text, view.replyMarkup);
    }

    // --------------------------------------------------------
    // 5. /qfind <query> — SEARCH SAVED QUOTES
    // --------------------------------------------------------
    if (cmd === 'qfind') {
      const query = params.rawArgsText.trim();
      if (!query) {
        return await sendCard(
          formatQuotlyBlockquoteCard({
            theme: 'help',
            title: qt(lang, 'QUOTE SEARCH USAGE', 'कोट सर्च का उपयोग'),
            statusBadge: 'USAGE',
            lines: [
              'Usage: <code>/qfind &lt;keyword | @username | quote_id&gt;</code>',
              'Example: <code>/qfind krish</code> or <code>/qfind #1</code>',
            ],
          })
        );
      }

      const idQuery = query.replace(/^#/, '');
      const numericId = /^\d+$/.test(idQuery) ? Number(idQuery) : null;

      const results = await db
        .select()
        .from(quotlyQuotes)
        .where(
          and(
            eq(quotlyQuotes.isDeleted, false),
            numericId
              ? eq(quotlyQuotes.id, numericId)
              : or(
                  ilike(quotlyQuotes.quoteText, `%${query}%`),
                  ilike(quotlyQuotes.authorName, `%${query}%`),
                  ilike(quotlyQuotes.authorUsername, `%${query.replace(/^@/, '')}%`)
                )
          )
        )
        .orderBy(desc(quotlyQuotes.ratingScore), desc(quotlyQuotes.id))
        .limit(8);

      if (results.length === 0) {
        return await sendCard(
          formatQuotlyBlockquoteCard({
            theme: 'help',
            title: qt(lang, 'NO QUOTES MATCHED', 'कोई कोट नहीं मिला'),
            statusBadge: '0 RESULTS',
            lines: [
              `${qt(lang, 'No saved quotes matched', 'कोई सेव किया गया कोट नहीं मिला')}: <code>${escapeHtml(query)}</code>`,
            ],
          })
        );
      }

      if (results.length === 1) {
        const q = results[0];
        return await sendCard(
          buildQuoteSummaryCard(q, lang, qt(lang, 'QUOTE SEARCH RESULT', 'कोट सर्च परिणाम')),
          formatQuoteInlineKeyboard(q.id, q.upvotes, q.downvotes)
        );
      }

      return await sendCard(
        formatQuotlyBlockquoteCard({
          theme: 'ranking',
          title: `${qt(lang, 'QUOTE SEARCH RESULTS', 'कोट सर्च परिणाम')} · ${query}`,
          statusBadge: `${results.length} FOUND`,
          lines: results.map((q) => {
            const author = q.authorUsername ? `@${q.authorUsername}` : q.authorName;
            const snippet = q.quoteText.replace(/\s+/g, ' ').slice(0, 58);
            return `<code>#${q.id}</code> <b>${escapeHtml(author)}</b> (⭐ ${q.ratingScore}): <i>${escapeHtml(snippet)}${q.quoteText.length > 58 ? '…' : ''}</i>`;
          }),
          footer: qt(lang, 'Use /q rate <id> to vote on any result.', 'किसी भी कोट पर वोट देने के लिए /q rate <id> लिखें।'),
        })
      );
    }

    // --------------------------------------------------------
    // 6. /qrate — STANDALONE SHORTCUT TO /q rate
    // --------------------------------------------------------
    if (cmd === 'qrate') {
      const idTok = (params.args[0] || '').replace(/^#/, '');
      if (/^\d+$/.test(idTok)) {
        const [q] = await db
          .select()
          .from(quotlyQuotes)
          .where(and(eq(quotlyQuotes.id, Number(idTok)), eq(quotlyQuotes.isDeleted, false)))
          .limit(1);
        if (!q) {
          return await sendCard(
            formatQuotlyBlockquoteCard({
              theme: 'error',
              title: qt(lang, 'QUOTE NOT FOUND', 'कोट नहीं मिला'),
              lines: [`Quote <code>#${idTok}</code> does not exist or was deleted.`],
            })
          );
        }
        return await sendCard(
          buildQuoteSummaryCard(q, lang, qt(lang, 'RATE THIS QUOTE', 'इस कोट को रेट करें')),
          formatQuoteInlineKeyboard(q.id, q.upvotes, q.downvotes)
        );
      }
      // Otherwise fall through to /q rate handling below if replied
    }

    // --------------------------------------------------------
    // 7. STICKER MANAGEMENT (/qs [emoji], /qd, /qpos <n>)
    // --------------------------------------------------------
    if (cmd === 'qs' || cmd === 'qd' || cmd === 'qpos') {
      if (isGroup) {
        const isAdmin = await isGroupAdminOrOwner({
          chatId: chat.id,
          userId: from.id,
          username: from.username,
          senderChatId: params.message.sender_chat?.id,
        });
        if (!isAdmin) {
          return await sendCard(
            formatQuotlyBlockquoteCard({
              theme: 'error',
              title: qt(lang, 'PERMISSION DENIED', 'अनुमति अस्वीकृत'),
              statusBadge: 'ADMIN ONLY',
              lines: [
                qt(
                  lang,
                  `Only authorized Group Admins can manage the group sticker pack with /${cmd}.`,
                  `केवल अधिकृत ग्रुप एडमिन ही /${cmd} से ग्रुप स्टिकर पैक प्रबंधित कर सकते हैं।`
                ),
              ],
            })
          );
        }
      }

      const replied = params.message.reply_to_message;
      if (!replied) {
        return await sendCard(
          formatQuotlyBlockquoteCard({
            theme: 'error',
            title: qt(lang, 'NO REPLIED STICKER OR IMAGE', 'स्टिकर या इमेज पर रिप्लाई नहीं है'),
            statusBadge: 'REPLY REQUIRED',
            lines: [
              cmd === 'qs'
                ? qt(lang, 'Reply to a sticker or quote image with /qs [emoji] to save it into the pack.', 'पैक में जोड़ने के लिए किसी स्टिकर या कोट इमेज पर /qs [इमोजी] से रिप्लाई करें।')
                : cmd === 'qd'
                  ? qt(lang, 'Reply to a sticker from this pack with /qd to remove it.', 'पैक से हटाने के लिए स्टिकर पर /qd से रिप्लाई करें।')
                  : qt(lang, 'Reply to a sticker from this pack with /qpos <position> (e.g. /qpos 1).', 'स्थान बदलने के लिए स्टिकर पर /qpos <नंबर> (जैसे /qpos 1) से रिप्लाई करें।'),
            ],
          })
        );
      }

      const botInfo = await getVerifiedBotInfo().catch(() => null);
      const botUsername = botInfo?.username || getActiveBotContext()?.username || 'cchatfightbot';
      const targetPack = await resolveTargetStickerPack({
        isGroup,
        chatId,
        chatTitle: chat.title,
        userId,
        firstName: from.first_name || 'Member',
        botUsername,
      });

      const repliedSticker = (replied as {
        sticker?: { file_id?: string; set_name?: string; emoji?: string; is_animated?: boolean; is_video?: boolean };
      }).sticker;

      if (cmd === 'qs') {
        const emoji = extractSingleEmoji(params.rawArgsText);
        let uploadFormat: 'static' | 'animated' | 'video' = 'static';
        let stickerBuf: Buffer | null = null;

        if (repliedSticker?.file_id) {
          if (repliedSticker.is_animated) uploadFormat = 'animated';
          else if (repliedSticker.is_video) uploadFormat = 'video';
          const dl = await downloadTelegramFileBuffer(repliedSticker.file_id, 6 * 1024 * 1024);
          if (!dl.ok) {
            return await sendCard(
              formatQuotlyBlockquoteCard({
                theme: 'error',
                title: 'STICKER DOWNLOAD FAILED',
                lines: [escapeHtml(dl.error)],
              })
            );
          }
          stickerBuf =
            uploadFormat === 'static'
              ? await sharp(dl.buffer)
                  .resize(512, 512, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
                  .webp({ quality: 90 })
                  .toBuffer()
              : dl.buffer;
        } else if (Array.isArray(replied.photo) && replied.photo.length > 0) {
          const largest = replied.photo[replied.photo.length - 1];
          const dl = await downloadTelegramFileBuffer(largest.file_id, 6 * 1024 * 1024);
          if (!dl.ok) {
            return await sendCard(
              formatQuotlyBlockquoteCard({
                theme: 'error',
                title: 'MEDIA DOWNLOAD FAILED',
                lines: [escapeHtml(dl.error)],
              })
            );
          }
          stickerBuf = await sharp(dl.buffer)
            .resize(512, 512, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
            .webp({ quality: 90 })
            .toBuffer();
        } else if ((replied.text || replied.caption || '').trim()) {
          // If user replies to a plain text message with /qs, render it directly as a QuotLy sticker and save to pack!
          const textToRender = (replied.text || replied.caption || '').trim();
          const authorN =
            [replied.from?.first_name, replied.from?.last_name].filter(Boolean).join(' ').trim() ||
            replied.from?.username ||
            'Member';
          const rendered = await renderQuotlyCardImages({
            items: [
              {
                authorId: replied.from?.id ? String(replied.from.id) : null,
                authorName: authorN,
                authorUsername: replied.from?.username || null,
                text: textToRender,
                replyAuthor: null,
                replySnippet: null,
                mediaBuffer: null,
                mediaFileId: null,
                mediaType: null,
                timestampLabel: new Date().toISOString().slice(11, 16) + ' UTC',
              },
            ],
            palette: NAMED_THEMES.dark,
            privacyEnabled: false,
            includeReply: false,
            cropMedia: false,
          });
          stickerBuf = rendered.webp;
        } else {
          return await sendCard(
            formatQuotlyBlockquoteCard({
              theme: 'error',
              title: qt(lang, 'UNSUPPORTED MEDIA FOR PACK', 'पैक के लिए असमर्थित मीडिया'),
              lines: [
                qt(
                  lang,
                  'Reply to a sticker, photo, or text message with /qs [emoji].',
                  '/qs [इमोजी] के साथ किसी स्टिकर, फ़ोटो या टेक्स्ट संदेश पर रिप्लाई करें।'
                ),
              ],
            })
          );
        }

        const up = await uploadTelegramStickerFile({
          userId: from.id,
          stickerBuffer: stickerBuf,
          stickerFormat: uploadFormat,
          filename: uploadFormat === 'static' ? 'quote.webp' : undefined,
        });
        if (!up.ok) {
          return await sendCard(
            formatQuotlyBlockquoteCard({
              theme: 'error',
              title: 'TELEGRAM STICKER UPLOAD FAILED',
              statusBadge: 'API ERROR',
              lines: [
                escapeHtml(up.error),
                'Note: Telegram requires the pack owner to have started a private chat with the bot first.',
              ],
            })
          );
        }

        const existingSet = await getTelegramStickerSet(targetPack.packName);
        let finalCount = 1;
        if (existingSet.ok) {
          const added = await addTelegramStickerToSet({
            userId: from.id,
            name: targetPack.packName,
            sticker: { sticker: up.fileId, format: uploadFormat, emoji_list: [emoji] },
          });
          if (!added.ok) {
            return await sendCard(
              formatQuotlyBlockquoteCard({
                theme: 'error',
                title: 'FAILED TO ADD STICKER TO PACK',
                statusBadge: 'API ERROR',
                lines: [escapeHtml(added.error)],
              })
            );
          }
          finalCount = (existingSet.stickerSet.stickers?.length || 0) + 1;
        } else {
          const created = await createTelegramNewStickerSet({
            userId: from.id,
            name: targetPack.packName,
            title: targetPack.packTitle,
            stickers: [{ sticker: up.fileId, format: uploadFormat, emoji_list: [emoji] }],
          });
          if (!created.ok) {
            return await sendCard(
              formatQuotlyBlockquoteCard({
                theme: 'error',
                title: 'FAILED TO CREATE STICKER PACK',
                statusBadge: 'API ERROR',
                lines: [escapeHtml(created.error)],
              })
            );
          }
        }

        if (isGroup) {
          await db
            .update(quotlyGroupSettings)
            .set({
              groupPackName: targetPack.packName,
              groupPackTitle: targetPack.packTitle,
              updatedAt: new Date(),
            })
            .where(eq(quotlyGroupSettings.telegramChatId, chatId));
        } else {
          await db
            .insert(quotlyUserPrefs)
            .values({
              telegramUserId: userId,
              language: lang,
              personalPackName: targetPack.packName,
              updatedAt: new Date(),
            })
            .onConflictDoUpdate({
              target: quotlyUserPrefs.telegramUserId,
              set: { personalPackName: targetPack.packName, updatedAt: new Date() },
            });
        }

        await db
          .insert(stickerPacks)
          .values({
            packName: targetPack.packName,
            packTitle: targetPack.packTitle,
            packType: uploadFormat,
            ownerTelegramId: userId,
            botUsername,
            stickerCount: finalCount,
            updatedAt: new Date(),
          })
          .onConflictDoUpdate({
            target: stickerPacks.packName,
            set: { stickerCount: finalCount, updatedAt: new Date() },
          });

        return await sendCard(
          formatQuotlyBlockquoteCard({
            theme: 'sticker',
            title: qt(lang, 'STICKER SAVED TO PACK', 'स्टिकर पैक में सेव हो गया'),
            statusBadge: `${finalCount} STICKERS`,
            lines: [
              `Pack Name: <code>${escapeHtml(targetPack.packName)}</code>`,
              `Emoji Tag: ${emoji}`,
              `Pack URL: https://t.me/addstickers/${escapeHtml(targetPack.packName)}`,
            ],
          }),
          {
            inline_keyboard: [
              [{ text: '✨ Open Sticker Pack', url: `https://t.me/addstickers/${targetPack.packName}` }],
            ],
          }
        );
      }

      if (cmd === 'qd') {
        if (!repliedSticker?.file_id) {
          return await sendCard(
            formatQuotlyBlockquoteCard({
              theme: 'error',
              title: qt(lang, 'STICKER REPLY REQUIRED', 'स्टिकर पर रिप्लाई आवश्यक है'),
              lines: [
                qt(
                  lang,
                  'Reply directly to a sticker inside your quote sticker pack with /qd.',
                  '/qd के लिए अपने कोट स्टिकर पैक के किसी स्टिकर पर रिप्लाई करें।'
                ),
              ],
            })
          );
        }

        if (repliedSticker.set_name && !repliedSticker.set_name.toLowerCase().endsWith(`_by_${botUsername.toLowerCase()}`)) {
          return await sendCard(
            formatQuotlyBlockquoteCard({
              theme: 'error',
              title: qt(lang, 'PACK OWNERSHIP MISMATCH', 'पैक स्वामित्व मेल नहीं खाता'),
              statusBadge: 'FORBIDDEN',
              lines: [
                `Telegram only allows bots to delete stickers from packs created by @${escapeHtml(botUsername)}.`,
                `Replied sticker belongs to: <code>${escapeHtml(repliedSticker.set_name)}</code>`,
              ],
            })
          );
        }

        const delRes = await deleteTelegramStickerFromSet(repliedSticker.file_id);
        if (!delRes.ok) {
          return await sendCard(
            formatQuotlyBlockquoteCard({
              theme: 'error',
              title: 'STICKER DELETE FAILED',
              statusBadge: 'API ERROR',
              lines: [escapeHtml(delRes.error)],
            })
          );
        }

        return await sendCard(
          formatQuotlyBlockquoteCard({
            theme: 'sticker',
            title: qt(lang, 'STICKER REMOVED FROM PACK', 'स्टिकर पैक से हटाया गया'),
            statusBadge: 'DELETED',
            lines: [
              `Pack: <code>${escapeHtml(repliedSticker.set_name || targetPack.packName)}</code>`,
              `Removed File ID: <code>${escapeHtml(repliedSticker.file_id.slice(0, 22))}…</code>`,
            ],
          })
        );
      }

      if (cmd === 'qpos') {
        const posNum = Number(params.args[0]);
        if (!repliedSticker?.file_id) {
          return await sendCard(
            formatQuotlyBlockquoteCard({
              theme: 'error',
              title: qt(lang, 'STICKER REPLY REQUIRED', 'स्टिकर पर रिप्लाई आवश्यक है'),
              lines: ['Reply to a sticker in your bot-owned pack with <code>/qpos &lt;position&gt;</code> (e.g. <code>/qpos 1</code>).'],
            })
          );
        }
        if (!Number.isInteger(posNum) || posNum < 1 || posNum > 120) {
          return await sendCard(
            formatQuotlyBlockquoteCard({
              theme: 'error',
              title: 'INVALID STICKER POSITION',
              statusBadge: 'USAGE',
              lines: ['Usage: <code>/qpos &lt;1..120&gt;</code> (replying to a sticker). Example: <code>/qpos 1</code>'],
            })
          );
        }
        if (repliedSticker.set_name && !repliedSticker.set_name.toLowerCase().endsWith(`_by_${botUsername.toLowerCase()}`)) {
          return await sendCard(
            formatQuotlyBlockquoteCard({
              theme: 'error',
              title: 'PACK OWNERSHIP MISMATCH',
              statusBadge: 'FORBIDDEN',
              lines: [`Sticker must belong to a pack created by @${escapeHtml(botUsername)}.`],
            })
          );
        }

        // Convert 1-based position to Telegram Bot API 0-based index
        const zeroIdx = posNum - 1;
        const posRes = await setTelegramStickerPositionInSet(repliedSticker.file_id, zeroIdx);
        if (!posRes.ok) {
          return await sendCard(
            formatQuotlyBlockquoteCard({
              theme: 'error',
              title: 'STICKER REORDER FAILED',
              statusBadge: 'API ERROR',
              lines: [escapeHtml(posRes.error)],
            })
          );
        }

        return await sendCard(
          formatQuotlyBlockquoteCard({
            theme: 'sticker',
            title: qt(lang, 'STICKER POSITION UPDATED', 'स्टिकर स्थिति अपडेट हुई'),
            statusBadge: `POS #${posNum}`,
            lines: [
              `Pack: <code>${escapeHtml(repliedSticker.set_name || targetPack.packName)}</code>`,
              `New Position: <b>#${posNum}</b> (API index <code>${zeroIdx}</code>)`,
            ],
          })
        );
      }
    }

    // --------------------------------------------------------
    // 8. /q — QUOTELY PRO QUOTE GENERATOR (+ MULTI-MSG, COLORS, MEDIA, RATE)
    // --------------------------------------------------------
    const grp = isGroup ? await params.ensureGroupRegistered(chatId).catch(() => null) : null;
    const settings = await getOrCreateQuotlyGroupSettings(chatId, grp?.id ?? null);

    const parsedFlags = parseQuoteCommandArgs(params.args, settings.defaultColor);

    // Handle space-separated subcommands (/q rand, /q top, /q find ...)
    if (parsedFlags.subAction === 'rand') {
      return await handleQuotlyProCommand({ ...params, command: 'qrand', args: [], rawArgsText: '' });
    }
    if (parsedFlags.subAction === 'top') {
      return await handleQuotlyProCommand({
        ...params,
        command: 'qtop',
        args: parsedFlags.subQuery ? parsedFlags.subQuery.split(/\s+/) : [],
        rawArgsText: parsedFlags.subQuery,
      });
    }
    if (parsedFlags.subAction === 'find') {
      return await handleQuotlyProCommand({
        ...params,
        command: 'qfind',
        args: parsedFlags.subQuery ? parsedFlags.subQuery.split(/\s+/) : [],
        rawArgsText: parsedFlags.subQuery,
      });
    }
    if (parsedFlags.subAction === 'rate' && parsedFlags.subQuery) {
      return await handleQuotlyProCommand({
        ...params,
        command: 'qrate',
        args: parsedFlags.subQuery.split(/\s+/),
        rawArgsText: parsedFlags.subQuery,
      });
    }

    if (isGroup && !settings.quotesEnabled) {
      return await sendCard(
        formatQuotlyBlockquoteCard({
          theme: 'error',
          title: qt(lang, 'QUOTES DISABLED IN GROUP', 'इस ग्रुप में कोट्स बंद हैं'),
          statusBadge: 'DISABLED',
          lines: [
            qt(
              lang,
              'QuotLy Pro is currently disabled in this group by an administrator.',
              'एक एडमिन द्वारा इस ग्रुप में QuotLy Pro को फिलहाल बंद किया गया है।'
            ),
            qt(lang, 'Group admins can re-enable it via /qsettings.', 'ग्रुप एडमिन /qsettings से इसे फिर से चालू कर सकते हैं।'),
          ],
        })
      );
    }

    if (parsedFlags.invalidReason || !parsedFlags.palette) {
      return await sendCard(
        formatQuotlyBlockquoteCard({
          theme: 'error',
          title: qt(lang, 'INVALID QUOTE COLOR OR ARGUMENT', 'अमान्य रंग या विकल्प'),
          statusBadge: 'INVALID INPUT',
          lines: [
            escapeHtml(parsedFlags.invalidReason || 'Invalid quote arguments provided.'),
            'Examples: <code>/q red</code> · <code>/q #cbafff m</code> · <code>/q white rp</code> · <code>/q 3 blue</code> · <code>/q i green</code>',
          ],
        })
      );
    }

    const replied = params.message.reply_to_message;
    if (!replied) {
      return await sendCard(
        formatQuotlyBlockquoteCard({
          theme: 'error',
          title: qt(lang, 'NO REPLIED MESSAGE', 'किसी संदेश पर रिप्लाई नहीं है'),
          statusBadge: 'REPLY REQUIRED',
          lines: [
            qt(
              lang,
              'Reply to any Telegram message and send /q to generate a quote card.',
              'कोट कार्ड बनाने के लिए किसी टेलीग्राम संदेश पर रिप्लाई करके /q भेजें।'
            ),
            'Options: <code>/q 3</code> · <code>/q red</code> · <code>/q #cbafff</code> · <code>/q random</code> · <code>/q m</code> · <code>/q crop</code> · <code>/q text</code> · <code>/q r</code> · <code>/q i</code>',
            'Community: <code>/q rate</code> · <code>/qrand</code> · <code>/qtop</code> · <code>/qfind &lt;query&gt;</code>',
          ],
        })
      );
    }

    // Handle explicit /q rate or /qrate on a replied message (find existing saved quote by chat+msgId or save cleanly then show rating card)
    const isRateMode = cmd === 'qrate' || parsedFlags.subAction === 'rate';
    if (isRateMode && !settings.ratingEnabled) {
      return await sendCard(
        formatQuotlyBlockquoteCard({
          theme: 'error',
          title: qt(lang, 'RATINGS DISABLED', 'रेटिंग बंद है'),
          statusBadge: 'DISABLED',
          lines: [qt(lang, 'Quote ratings are disabled by group settings (/qsettings).', 'ग्रुप एडमिन सेटिंग्स द्वारा कोट रेटिंग बंद है।')],
        })
      );
    }

    const effectiveMedia =
      parsedFlags.textOnly
        ? false
        : parsedFlags.includeMedia !== null
          ? parsedFlags.includeMedia
          : settings.mediaEnabled;
    const effectiveCrop =
      parsedFlags.cropMedia !== null ? parsedFlags.cropMedia : settings.cropByDefault;
    const effectiveReply =
      parsedFlags.includeReply !== null ? parsedFlags.includeReply : settings.replyContextEnabled;
    const effectiveFormat: 'webp' | 'png' =
      parsedFlags.outputFormat || (parsedFlags.count > 3 ? 'png' : settings.defaultFormat === 'png' ? 'png' : 'webp');

    // Verify media if user explicitly demanded /q m or /q crop
    if (parsedFlags.includeMedia === true) {
      const mCheck = extractMessageMediaInfo(replied);
      if (mCheck.mediaType === 'unsupported') {
        return await sendCard(
          formatQuotlyBlockquoteCard({
            theme: 'error',
            title: qt(lang, 'UNSUPPORTED MEDIA', 'असमर्थित मीडिया'),
            lines: [escapeHtml(mCheck.unsupportedReason || 'This media cannot be embedded in a static quote image.')],
          })
        );
      }
      if (!mCheck.mediaFileId) {
        return await sendCard(
          formatQuotlyBlockquoteCard({
            theme: 'error',
            title: qt(lang, 'MISSING MEDIA', 'संदेश में मीडिया नहीं है'),
            statusBadge: 'NO MEDIA',
            lines: [
              qt(
                lang,
                'You requested media mode (/q m or /q crop), but the replied message contains no photo, image, or sticker.',
                'आपने मीडिया मोड (/q m या /q crop) माँगा है, लेकिन रिप्लाई किए गए संदेश में कोई फ़ोटो या स्टिकर नहीं है।'
              ),
            ],
          })
        );
      }
    }

    if (isRateMode && typeof replied.message_id === 'number') {
      const [existingQuote] = await db
        .select()
        .from(quotlyQuotes)
        .where(
          and(
            eq(quotlyQuotes.telegramChatId, chatId),
            eq(quotlyQuotes.originalMessageId, replied.message_id),
            eq(quotlyQuotes.isDeleted, false)
          )
        )
        .orderBy(desc(quotlyQuotes.id))
        .limit(1);

      if (existingQuote) {
        return await sendCard(
          buildQuoteSummaryCard(existingQuote, lang, qt(lang, 'RATE SAVED QUOTE', 'सेव किए गए कोट को रेट करें')),
          formatQuoteInlineKeyboard(existingQuote.id, existingQuote.upvotes, existingQuote.downvotes)
        );
      }
    }

    const collected = await collectQuoteMessages({
      chatId,
      replied,
      count: parsedFlags.count,
      includeMedia: effectiveMedia,
      includeReply: effectiveReply,
      lang,
    });

    if (!collected.ok) {
      return await sendCard(
        formatQuotlyBlockquoteCard({
          theme: 'error',
          title: collected.errorTitle,
          statusBadge: 'QUOTE ERROR',
          lines: [escapeHtml(collected.errorDetail)],
        })
      );
    }

    const primary = collected.items[0];
    const combinedQuoteText = collected.items
      .map((it) => (collected.items.length > 1 ? `${it.authorName}: ${it.text || '[Media]'}` : it.text || '[Media]'))
      .join('\n')
      .slice(0, 3500);

    // Save real quote row first to get authentic Quote ID for card + Blockquote card
    const [savedQuote] = await db
      .insert(quotlyQuotes)
      .values({
        groupId: grp?.id ?? null,
        telegramChatId: chatId,
        chatTitle: chat.title || null,
        originalMessageId: replied.message_id,
        authorTelegramId: primary.authorId,
        authorName: settings.privacyEnabled ? 'Anonymous Member' : primary.authorName,
        authorUsername: settings.privacyEnabled ? null : primary.authorUsername,
        requestedByTelegramId: userId,
        quoteText: combinedQuoteText,
        messageCount: collected.items.length,
        messagesJson: collected.items.map((it) => ({
          authorId: settings.privacyEnabled ? null : it.authorId,
          authorName: settings.privacyEnabled ? 'Member' : it.authorName,
          authorUsername: settings.privacyEnabled ? null : it.authorUsername,
          text: it.text,
          replyAuthor: it.replyAuthor,
          replySnippet: it.replySnippet,
          mediaFileId: it.mediaFileId,
          mediaType: it.mediaType,
        })),
        themeColor: parsedFlags.palette.cardBg,
        themeLabel: parsedFlags.palette.label,
        outputFormat: effectiveFormat,
        includeMedia: effectiveMedia,
        includeReply: effectiveReply,
        cropMedia: effectiveCrop,
        mediaFileId: primary.mediaFileId,
        mediaType: primary.mediaType,
        language: lang,
        upvotes: 0,
        downvotes: 0,
        ratingScore: 0,
        isDeleted: false,
        createdAt: new Date(),
      })
      .returning();

    if (isRateMode) {
      return await sendCard(
        buildQuoteSummaryCard(savedQuote, lang, qt(lang, 'QUOTE SAVED FOR VOTING', 'वोटिंग के लिए कोट सेव हुआ')),
        formatQuoteInlineKeyboard(savedQuote.id, savedQuote.upvotes, savedQuote.downvotes)
      );
    }

    const rendered = await renderQuotlyCardImages({
      items: collected.items,
      palette: parsedFlags.palette,
      privacyEnabled: settings.privacyEnabled,
      includeReply: effectiveReply,
      cropMedia: effectiveCrop,
      quoteIdLabel: `#${savedQuote.id}`,
    });

    const authorDisplay = settings.privacyEnabled
      ? 'Protected Member'
      : primary.authorUsername
        ? `@${primary.authorUsername}`
        : primary.authorName;

    const infoCardHtml = formatQuotlyBlockquoteCard({
      theme: 'sticker',
      title: qt(lang, 'QUOTE GENERATED SUCCESSFULLY', 'कोट सफलतापूर्वक बन गया'),
      statusBadge: `#${savedQuote.id}`,
      lines: [
        `${qt(lang, 'Original Author', 'मूल लेखक')}: <b>${escapeHtml(authorDisplay)}</b>`,
        `${qt(lang, 'Quote ID', 'कोट आईडी')}: <code>#${savedQuote.id}</code>`,
        `${qt(lang, 'Theme', 'थीम')}: <b>${escapeHtml(parsedFlags.palette.label)}</b> (<code>${escapeHtml(parsedFlags.palette.cardBg)}</code>)`,
        ...(collected.items.length > 1
          ? [`${qt(lang, 'Messages Included', 'शामिल संदेश')}: <b>${collected.items.length}</b>`]
          : []),
      ],
    });

    const voteMarkup = settings.ratingEnabled
      ? formatQuoteInlineKeyboard(savedQuote.id, 0, 0)
      : undefined;

    if (effectiveFormat === 'png') {
      const photoRes = await sendTelegramPhoto({
        chatId: chat.id,
        replyToMessageId: replyToId,
        photoBuffer: rendered.png,
        filename: `krish_quote_${savedQuote.id}.png`,
        caption: infoCardHtml,
        replyMarkup: voteMarkup,
      });
      if (photoRes.ok) {
        if (photoRes.fileId) {
          await db
            .update(quotlyQuotes)
            .set({ stickerFileId: photoRes.fileId })
            .where(eq(quotlyQuotes.id, savedQuote.id));
        }
        return {
          handled: true,
          command: cmd,
          reason: 'quotly_png_sent',
          replyMessageId: photoRes.messageId,
        };
      }
      // Fallback safely to Blockquote text card if group restricts photos
      return await sendCard(
        formatQuotlyBlockquoteCard({
          theme: 'sticker',
          title: qt(lang, 'QUOTE SAVED (PHOTO RESTRICTED)', 'कोट सेव हुआ (फ़ोटो प्रतिबंधित)'),
          statusBadge: `#${savedQuote.id}`,
          lines: [
            `${qt(lang, 'Original Author', 'मूल लेखक')}: <b>${escapeHtml(authorDisplay)}</b>`,
            `${qt(lang, 'Quote ID', 'कोट आईडी')}: <code>#${savedQuote.id}</code>`,
            `${qt(lang, 'Theme', 'थीम')}: <b>${escapeHtml(parsedFlags.palette.label)}</b>`,
            `❝ <i>${escapeHtml(combinedQuoteText.slice(0, 260))}</i> ❞`,
            `⚠️ <i>${escapeHtml(photoRes.error)}</i>`,
          ],
        }),
        voteMarkup
      );
    }

    // Default Sticker WebP delivery + Blockquote metadata card
    const stickerRes = await sendTelegramSticker({
      chatId: chat.id,
      replyToMessageId: replyToId,
      stickerBuffer: rendered.webp,
      filename: `krish_quote_${savedQuote.id}.webp`,
      emoji: '💬',
    });

    if (stickerRes.ok) {
      if (stickerRes.fileId) {
        await db
          .update(quotlyQuotes)
          .set({ stickerFileId: stickerRes.fileId })
          .where(eq(quotlyQuotes.id, savedQuote.id));
      }
      return await sendCard(infoCardHtml, voteMarkup, 'quotly_sticker_sent');
    }

    // Automatic fallback to PNG Photo if stickers are restricted in this chat
    const fallbackPhoto = await sendTelegramPhoto({
      chatId: chat.id,
      replyToMessageId: replyToId,
      photoBuffer: rendered.png,
      filename: `krish_quote_${savedQuote.id}.png`,
      caption: infoCardHtml,
      replyMarkup: voteMarkup,
    });
    if (fallbackPhoto.ok) {
      return {
        handled: true,
        command: cmd,
        reason: 'quotly_photo_fallback_sent',
        replyMessageId: fallbackPhoto.messageId,
      };
    }

    return await sendCard(
      buildQuoteSummaryCard(savedQuote, lang, qt(lang, 'QUOTE SAVED (MEDIA RESTRICTED)', 'कोट सेव हुआ (मीडिया प्रतिबंधित)')),
      voteMarkup,
      'quotly_text_fallback_sent'
    );
  } catch (err) {
    console.error(`[QuotlyPro] Error in /${cmd}:`, err);
    return await sendCard(
      formatQuotlyBlockquoteCard({
        theme: 'error',
        title: qt(lang, 'QUOTE ENGINE ERROR', 'कोट इंजन त्रुटि'),
        statusBadge: 'ERROR',
        lines: [
          escapeHtml(err instanceof Error ? err.message : 'Unexpected QuotLy Pro error.'),
          qt(lang, 'Please try again cleanly.', 'कृपया पुनः प्रयास करें।'),
        ],
      }),
      undefined,
      `quotly_error:${cmd}`
    );
  }
}

// ============================================================
// CALLBACK ROUTER (ql:*, qlcfg:*, qlang:*)
// ============================================================

export async function handleQuotlyProCallbackQuery(
  callback: TelegramCallbackQuery
): Promise<{ handled: boolean; failed?: boolean; reason: string }> {
  const data = (callback.data || '').trim();
  if (!data.startsWith('ql:') && !data.startsWith('qlcfg:') && !data.startsWith('qlang:')) {
    return { handled: false, reason: 'not_quotly_callback' };
  }

  await ensureQuotlyTables();
  const chat = callback.message?.chat;
  const chatId = String(chat?.id ?? callback.from.id);
  const messageId = callback.message?.message_id;
  const inlineMessageId = callback.inline_message_id;
  const isGroup = chat?.type === 'group' || chat?.type === 'supergroup';
  const userId = String(callback.from.id);
  const actorName =
    [callback.from.first_name, callback.from.last_name].filter(Boolean).join(' ').trim() ||
    callback.from.username ||
    'Member';
  const lang = await resolveEffectiveLanguage(userId, chatId, isGroup);

  // 1. /lang inline buttons (qlang:en | qlang:hi)
  if (data === 'qlang:en' || data === 'qlang:hi') {
    const nextLang: QuotlyLang = data === 'qlang:hi' ? 'hi' : 'en';
    await db
      .insert(quotlyUserPrefs)
      .values({ telegramUserId: userId, language: nextLang, updatedAt: new Date() })
      .onConflictDoUpdate({
        target: quotlyUserPrefs.telegramUserId,
        set: { language: nextLang, updatedAt: new Date() },
      });
    await upsertUserWhisperPrefs({ telegramUserId: userId, language: nextLang }).catch(() => {});

    if (isGroup) {
      const isAdmin = await isGroupAdminOrOwner({
        chatId: chat!.id,
        userId: callback.from.id,
        username: callback.from.username,
      }).catch(() => false);
      if (isAdmin) {
        await getOrCreateQuotlyGroupSettings(chatId);
        await db
          .update(quotlyGroupSettings)
          .set({ language: nextLang, updatedByTelegramId: userId, updatedAt: new Date() })
          .where(eq(quotlyGroupSettings.telegramChatId, chatId));
      }
    }

    const updatedHtml = formatQuotlyBlockquoteCard({
      theme: 'settings',
      title: qt(nextLang, 'LANGUAGE SETTINGS (EN / HI)', 'भाषा सेटिंग्स (अंग्रेज़ी / हिंदी)'),
      statusBadge: nextLang.toUpperCase(),
      lines: [
        `User: <b>${escapeHtml(actorName)}</b>`,
        `${qt(nextLang, 'Active Language', 'वर्तमान भाषा')}: <b>${nextLang === 'hi' ? '🇮🇳 हिंदी (HI)' : '🇬🇧 English (EN)'}</b>`,
        qt(
          nextLang,
          'Saved to PostgreSQL. Active across QuotLy Pro & Whisper!',
          'PostgreSQL में सेव किया गया। QuotLy Pro और Whisper पर लागू!'
        ),
      ],
    });
    await editTelegramMessageText({
      chatId: chat?.id,
      messageId,
      inlineMessageId,
      parseMode: 'HTML',
      text: updatedHtml,
      replyMarkup: {
        inline_keyboard: [
          [
            { text: nextLang === 'en' ? '🇬🇧 English (EN) ✅' : '🇬🇧 English (EN)', callback_data: 'qlang:en' },
            { text: nextLang === 'hi' ? '🇮🇳 हिंदी (HI) ✅' : '🇮🇳 हिंदी (HI)', callback_data: 'qlang:hi' },
          ],
        ],
      },
    });
    await answerTelegramCallbackQuery(
      callback.id,
      nextLang === 'hi' ? 'भाषा हिंदी में बदली गई 🇮🇳' : 'Language switched to English 🇬🇧'
    );
    return { handled: true, reason: `qlang_${nextLang}` };
  }

  // 2. Voting & Random & Leaderboard callbacks (ql:vote:up:<id>, ql:vote:down:<id>, ql:rand, ql:top:<page>)
  if (data.startsWith('ql:vote:')) {
    const [, , dir, rawId] = data.split(':');
    const quoteId = Number(rawId);
    const voteVal = dir === 'up' ? 1 : -1;
    if (!Number.isInteger(quoteId) || quoteId <= 0) {
      await answerTelegramCallbackQuery(callback.id, 'Invalid Quote ID.', true);
      return { handled: true, reason: 'ql_vote_invalid_id' };
    }

    const [quote] = await db
      .select()
      .from(quotlyQuotes)
      .where(and(eq(quotlyQuotes.id, quoteId), eq(quotlyQuotes.isDeleted, false)))
      .limit(1);
    if (!quote) {
      await answerTelegramCallbackQuery(callback.id, 'Quote not found.', true);
      return { handled: true, reason: 'ql_vote_not_found' };
    }

    const [existingVote] = await db
      .select()
      .from(quotlyVotes)
      .where(and(eq(quotlyVotes.quoteId, quoteId), eq(quotlyVotes.voterTelegramId, userId)))
      .limit(1);

    if (existingVote) {
      await answerTelegramCallbackQuery(
        callback.id,
        qt(
          lang,
          `Duplicate vote blocked — you already rated Quote #${quoteId}!`,
          `डुप्लिकेट वोट रोका गया — आप पहले ही कोट #${quoteId} को रेट कर चुके हैं!`
        ),
        true
      );
      return { handled: true, reason: 'ql_vote_duplicate_prevented' };
    }

    await db.insert(quotlyVotes).values({
      quoteId,
      voterTelegramId: userId,
      voteValue: voteVal,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const newUp = quote.upvotes + (voteVal === 1 ? 1 : 0);
    const newDown = quote.downvotes + (voteVal === -1 ? 1 : 0);
    const newScore = newUp - newDown;

    const [updatedQuote] = await db
      .update(quotlyQuotes)
      .set({ upvotes: newUp, downvotes: newDown, ratingScore: newScore })
      .where(eq(quotlyQuotes.id, quoteId))
      .returning();

    if (messageId || inlineMessageId) {
      const hasPhotoCaption = Boolean((callback.message as { photo?: unknown[] } | undefined)?.photo?.length);
      if (hasPhotoCaption && chat?.id && messageId) {
        // Photo caption update or markup update via editTelegramMessageText isn't valid on photo messages; update text messages cleanly:
        await editTelegramMessageText({
          chatId: chat.id,
          messageId,
          parseMode: 'HTML',
          text: buildQuoteSummaryCard(updatedQuote, lang),
          replyMarkup: formatQuoteInlineKeyboard(quoteId, newUp, newDown),
        }).catch(() => {});
      } else {
        await editTelegramMessageText({
          chatId: chat?.id,
          messageId,
          inlineMessageId,
          parseMode: 'HTML',
          text: buildQuoteSummaryCard(updatedQuote, lang),
          replyMarkup: formatQuoteInlineKeyboard(quoteId, newUp, newDown),
        });
      }
    }

    await answerTelegramCallbackQuery(
      callback.id,
      voteVal === 1
        ? qt(lang, `Upvoted Quote #${quoteId}! 👍`, `कोट #${quoteId} को अपवोट मिला! 👍`)
        : qt(lang, `Downvoted Quote #${quoteId}! 👎`, `कोट #${quoteId} को डाउनवोट मिला! 👎`)
    );
    return { handled: true, reason: `ql_vote_${dir}_ok` };
  }

  if (data === 'ql:rand') {
    let rows = isGroup
      ? await db
          .select()
          .from(quotlyQuotes)
          .where(and(eq(quotlyQuotes.telegramChatId, chatId), eq(quotlyQuotes.isDeleted, false)))
          .orderBy(sql`RANDOM()`)
          .limit(1)
      : [];
    if (rows.length === 0) {
      rows = await db
        .select()
        .from(quotlyQuotes)
        .where(eq(quotlyQuotes.isDeleted, false))
        .orderBy(sql`RANDOM()`)
        .limit(1);
    }
    const q = rows[0];
    if (!q) {
      await answerTelegramCallbackQuery(callback.id, 'No saved quotes yet.', true);
      return { handled: true, reason: 'ql_rand_empty' };
    }
    await editTelegramMessageText({
      chatId: chat?.id,
      messageId,
      inlineMessageId,
      parseMode: 'HTML',
      text: buildQuoteSummaryCard(q, lang, qt(lang, 'RANDOM COMMUNITY QUOTE', 'रैंडम कम्युनिटी कोट')),
      replyMarkup: formatQuoteInlineKeyboard(q.id, q.upvotes, q.downvotes, true),
    });
    await answerTelegramCallbackQuery(callback.id, `Quote #${q.id} 🔀`);
    return { handled: true, reason: 'ql_rand_ok' };
  }

  if (data.startsWith('ql:top:')) {
    const page = Math.max(0, Number(data.split(':')[2] || 0));
    const view = await renderTopQuotesPage(chatId, isGroup, page, lang);
    await editTelegramMessageText({
      chatId: chat?.id,
      messageId,
      inlineMessageId,
      parseMode: 'HTML',
      text: view.text,
      replyMarkup: view.replyMarkup,
    });
    await answerTelegramCallbackQuery(callback.id, `Top Quotes Page ${page + 1}`);
    return { handled: true, reason: 'ql_top_page' };
  }

  // 3. /qsettings Admin Callbacks (qlcfg:*)
  if (data.startsWith('qlcfg:')) {
    if (isGroup && chat?.id) {
      const isAdmin = await isGroupAdminOrOwner({
        chatId: chat.id,
        userId: callback.from.id,
        username: callback.from.username,
      });
      if (!isAdmin) {
        await answerTelegramCallbackQuery(
          callback.id,
          qt(lang, 'Only Group Admins can modify quote settings.', 'केवल ग्रुप एडमिन सेटिंग्स बदल सकते हैं।'),
          true
        );
        return { handled: true, reason: 'qlcfg_permission_denied' };
      }
    }

    const action = data.slice('qlcfg:'.length);
    const current = await getOrCreateQuotlyGroupSettings(chatId);

    if (action === 'color_menu') {
      await editTelegramMessageText({
        chatId: chat?.id,
        messageId,
        inlineMessageId,
        parseMode: 'HTML',
        text: formatQuotlyBlockquoteCard({
          theme: 'settings',
          title: qt(lang, 'SELECT DEFAULT QUOTE THEME', 'डिफ़ॉल्ट कोट रंग चुनें'),
          statusBadge: current.defaultColor.toUpperCase(),
          lines: [qt(lang, 'Pick a default theme palette for this chat:', 'इस चैट के लिए डिफ़ॉल्ट रंग चुनें:')],
        }),
        replyMarkup: {
          inline_keyboard: [
            [
              { text: 'Dark', callback_data: 'qlcfg:setcolor:dark' },
              { text: 'Red', callback_data: 'qlcfg:setcolor:red' },
              { text: 'Blue', callback_data: 'qlcfg:setcolor:blue' },
              { text: 'Green', callback_data: 'qlcfg:setcolor:green' },
            ],
            [
              { text: 'White', callback_data: 'qlcfg:setcolor:white' },
              { text: 'Black', callback_data: 'qlcfg:setcolor:black' },
              { text: 'Purple', callback_data: 'qlcfg:setcolor:purple' },
              { text: 'Random', callback_data: 'qlcfg:setcolor:random' },
            ],
            [{ text: '⬅ Back to Settings', callback_data: 'qlcfg:back' }],
          ],
        },
      });
      await answerTelegramCallbackQuery(callback.id, 'Choose Default Color');
      return { handled: true, reason: 'qlcfg_color_menu' };
    }

    if (action === 'media_menu') {
      await editTelegramMessageText({
        chatId: chat?.id,
        messageId,
        inlineMessageId,
        parseMode: 'HTML',
        text: formatQuotlyBlockquoteCard({
          theme: 'settings',
          title: qt(lang, 'MEDIA & OUTPUT FORMAT SETTINGS', 'मीडिया और फ़ॉर्मेट सेटिंग्स'),
          statusBadge: current.mediaEnabled ? 'MEDIA ON' : 'MEDIA OFF',
          lines: [
            `Include Replied Media: <b>${current.mediaEnabled ? 'ON' : 'OFF'}</b>`,
            `Auto-Crop Embedded Media: <b>${current.cropByDefault ? 'ON' : 'OFF'}</b>`,
            `Default Output Format: <b>${current.defaultFormat.toUpperCase()}</b>`,
          ],
        }),
        replyMarkup: {
          inline_keyboard: [
            [
              { text: `🖼️ Media: ${current.mediaEnabled ? 'ON ✅' : 'OFF ❌'}`, callback_data: 'qlcfg:toggle_media' },
              { text: `✂️ Crop: ${current.cropByDefault ? 'ON ✅' : 'OFF ❌'}`, callback_data: 'qlcfg:toggle_crop' },
            ],
            [
              { text: `Sticker (WebP)${current.defaultFormat === 'webp' ? ' ✅' : ''}`, callback_data: 'qlcfg:setfmt:webp' },
              { text: `Image (PNG)${current.defaultFormat === 'png' ? ' ✅' : ''}`, callback_data: 'qlcfg:setfmt:png' },
            ],
            [{ text: '⬅ Back to Settings', callback_data: 'qlcfg:back' }],
          ],
        },
      });
      await answerTelegramCallbackQuery(callback.id, 'Media Settings');
      return { handled: true, reason: 'qlcfg_media_menu' };
    }

    const patch: Partial<typeof quotlyGroupSettings.$inferInsert> = {
      updatedByTelegramId: userId,
      updatedAt: new Date(),
    };
    let toast = 'Settings updated';

    if (action === 'enable') {
      patch.quotesEnabled = true;
      toast = 'Quotes Enabled ✅';
    } else if (action === 'disable') {
      patch.quotesEnabled = false;
      toast = 'Quotes Disabled ⛔';
    } else if (action.startsWith('setcolor:')) {
      const col = action.split(':')[1] || 'dark';
      patch.defaultColor = col;
      toast = `Default color: ${col.toUpperCase()}`;
    } else if (action === 'toggle_media') {
      patch.mediaEnabled = !current.mediaEnabled;
      toast = `Media ${patch.mediaEnabled ? 'Enabled' : 'Disabled'}`;
    } else if (action === 'toggle_crop') {
      patch.cropByDefault = !current.cropByDefault;
      toast = `Crop ${patch.cropByDefault ? 'Enabled' : 'Disabled'}`;
    } else if (action.startsWith('setfmt:')) {
      const fmt = action.split(':')[1] === 'png' ? 'png' : 'webp';
      patch.defaultFormat = fmt;
      toast = `Default format: ${fmt.toUpperCase()}`;
    } else if (action === 'toggle_privacy') {
      patch.privacyEnabled = !current.privacyEnabled;
      toast = `Privacy Mode ${patch.privacyEnabled ? 'ON' : 'OFF'}`;
    } else if (action === 'toggle_rating') {
      patch.ratingEnabled = !current.ratingEnabled;
      toast = `Rating System ${patch.ratingEnabled ? 'ON' : 'OFF'}`;
    } else if (action === 'toggle_reply') {
      patch.replyContextEnabled = !current.replyContextEnabled;
      toast = `Reply Context ${patch.replyContextEnabled ? 'ON' : 'OFF'}`;
    } else if (action === 'toggle_lang') {
      const nextL: QuotlyLang = current.language === 'hi' ? 'en' : 'hi';
      patch.language = nextL;
      toast = nextL === 'hi' ? 'Group Language: हिंदी 🇮🇳' : 'Group Language: English 🇬🇧';
    } else if (action === 'reset') {
      patch.quotesEnabled = true;
      patch.defaultColor = 'dark';
      patch.mediaEnabled = true;
      patch.cropByDefault = false;
      patch.privacyEnabled = false;
      patch.ratingEnabled = true;
      patch.replyContextEnabled = true;
      patch.defaultFormat = 'webp';
      patch.language = 'en';
      toast = 'QuotLy settings reset to defaults ♻️';
    }

    const [updated] =
      action === 'back'
        ? [current]
        : await db
            .update(quotlyGroupSettings)
            .set(patch)
            .where(eq(quotlyGroupSettings.telegramChatId, chatId))
            .returning();

    if (action === 'toggle_media' || action === 'toggle_crop' || action.startsWith('setfmt:')) {
      // Keep user smoothly on media submenu after toggling inside media menu
      const nextView = updated || current;
      await editTelegramMessageText({
        chatId: chat?.id,
        messageId,
        inlineMessageId,
        parseMode: 'HTML',
        text: formatQuotlyBlockquoteCard({
          theme: 'settings',
          title: qt(lang, 'MEDIA & OUTPUT FORMAT SETTINGS', 'मीडिया और फ़ॉर्मेट सेटिंग्स'),
          statusBadge: nextView.mediaEnabled ? 'MEDIA ON' : 'MEDIA OFF',
          lines: [
            `Include Replied Media: <b>${nextView.mediaEnabled ? 'ON' : 'OFF'}</b>`,
            `Auto-Crop Embedded Media: <b>${nextView.cropByDefault ? 'ON' : 'OFF'}</b>`,
            `Default Output Format: <b>${nextView.defaultFormat.toUpperCase()}</b>`,
          ],
        }),
        replyMarkup: {
          inline_keyboard: [
            [
              { text: `🖼️ Media: ${nextView.mediaEnabled ? 'ON ✅' : 'OFF ❌'}`, callback_data: 'qlcfg:toggle_media' },
              { text: `✂️ Crop: ${nextView.cropByDefault ? 'ON ✅' : 'OFF ❌'}`, callback_data: 'qlcfg:toggle_crop' },
            ],
            [
              { text: `Sticker (WebP)${nextView.defaultFormat === 'webp' ? ' ✅' : ''}`, callback_data: 'qlcfg:setfmt:webp' },
              { text: `Image (PNG)${nextView.defaultFormat === 'png' ? ' ✅' : ''}`, callback_data: 'qlcfg:setfmt:png' },
            ],
            [{ text: '⬅ Back to Settings', callback_data: 'qlcfg:back' }],
          ],
        },
      });
      await answerTelegramCallbackQuery(callback.id, toast);
      return { handled: true, reason: `qlcfg_${action}` };
    }

    const view = await buildGroupSettingsView(updated || current);
    await editTelegramMessageText({
      chatId: chat?.id,
      messageId,
      inlineMessageId,
      parseMode: 'HTML',
      text: view.text,
      replyMarkup: view.replyMarkup,
    });
    await answerTelegramCallbackQuery(callback.id, toast);
    return { handled: true, reason: `qlcfg_${action}` };
  }

  return { handled: false, reason: 'unhandled_quotly_callback' };
}
