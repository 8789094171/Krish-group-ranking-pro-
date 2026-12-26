/**
 * KRISH GROUP RANKING PRO — Snipe / EditSnipe & Live Anime Search
 *
 * 1. /snipe [n]        — View recently deleted messages logged in PostgreSQL (retained_messages)
 *    /snipe on|off|adminonly on|off — Group admin privacy controls
 * 2. /editsnipe [n]    — View recently edited messages with real Before -> After diff
 * 3. /anime <title>    — Real-time SFW Anime lookup via public AniList GraphQL API (+ Jikan fallback)
 *
 * Zero fake data, zero API keys required.
 */

import { and, desc, eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { groupEventLogs, retainedMessages, systemSettings } from '../db/schema.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import { formatKawaiiCard } from './bot-reply-formatter.ts';
import { isAuthorizedTelegramAdmin } from './broadcast.ts';
import type {
  BroadcastCommandMessage,
  TelegramCallbackQuery,
} from './broadcast-commands.ts';
import { isBotOwner } from './group-removal-system.ts';
import {
  answerTelegramCallbackQuery,
  editTelegramMessageText,
  isTelegramChatAdministrator,
  sendTelegramMediaMessage,
  sendTelegramMessage,
} from './telegram.ts';

export const SNIPE_ANIME_COMMANDS = new Set<string>(['snipe', 'editsnipe', 'anime']);

interface SnipeGroupConfig {
  enabled: boolean;
  adminOnly: boolean;
  updatedAt: string;
}

const SNIPE_CFG_PREFIX = 'snipe_cfg:';
const SNIPE_CACHE_TTL_MS = 10_000;
const EDIT_SNAPSHOT_EVENT_TYPE = 'message_edit_snapshot';
const snipeCfgCache = new Map<string, { cfg: SnipeGroupConfig; expiresAt: number }>();

async function isSnipeAdmin(params: {
  chatId: string;
  userId?: number;
  username?: string;
  senderChatId?: number;
}): Promise<boolean> {
  if (!params.userId) return false;
  if (params.userId === 1087968824 && params.senderChatId && String(params.senderChatId) === params.chatId) {
    return true;
  }
  if (await isBotOwner(params.userId, params.username).catch(() => false)) return true;
  const plat = await isAuthorizedTelegramAdmin(String(params.userId), params.username).catch(() => ({
    authorized: false,
  }));
  if (plat.authorized) return true;
  const tg = await isTelegramChatAdministrator(params.chatId, params.userId).catch(() => ({
    isAdmin: false,
  }));
  return tg.isAdmin === true;
}

export async function recordMessageEditSnapshot(params: {
  telegramChatId: string;
  telegramMessageId: number;
  senderTelegramId?: string | number | null;
  senderName?: string;
  senderUsername?: string | null;
  previousText: string;
  newText: string;
}): Promise<void> {
  const prev = String(params.previousText || '').trim();
  const next = String(params.newText || '').trim();
  if (!next || prev === next) return;
  try {
    const senderName = String(params.senderName || 'Member').slice(0, 128);
    const senderUsername = params.senderUsername ? String(params.senderUsername).slice(0, 64) : null;
    await db.insert(groupEventLogs).values({
      telegramChatId: String(params.telegramChatId),
      groupTitle: '',
      eventType: EDIT_SNAPSHOT_EVENT_TYPE,
      actorTelegramId: params.senderTelegramId ? String(params.senderTelegramId) : null,
      actorName: senderName,
      summary: `Edited message #${params.telegramMessageId}`,
      detailsJson: {
        telegramMessageId: params.telegramMessageId,
        senderUsername,
        previousText: prev.slice(0, 2000),
        newText: next.slice(0, 2000),
      },
    });
  } catch (err) {
    console.warn('[EditSnipe] Failed to record snapshot:', err instanceof Error ? err.message : err);
  }
}

export async function getSnipeGroupConfig(chatId: string): Promise<SnipeGroupConfig> {
  const cleanId = String(chatId).trim();
  const cached = snipeCfgCache.get(cleanId);
  if (cached && cached.expiresAt > Date.now()) return cached.cfg;
  try {
    const [row] = await db
      .select({ value: systemSettings.settingValue })
      .from(systemSettings)
      .where(eq(systemSettings.settingKey, `${SNIPE_CFG_PREFIX}${cleanId}`))
      .limit(1);
    const v = row?.value as Partial<SnipeGroupConfig> | undefined;
    const cfg: SnipeGroupConfig = {
      enabled: v?.enabled !== false,
      adminOnly: Boolean(v?.adminOnly),
      updatedAt: typeof v?.updatedAt === 'string' ? v.updatedAt : new Date().toISOString(),
    };
    snipeCfgCache.set(cleanId, { cfg, expiresAt: Date.now() + SNIPE_CACHE_TTL_MS });
    return cfg;
  } catch {
    return { enabled: true, adminOnly: false, updatedAt: new Date().toISOString() };
  }
}

export async function saveSnipeGroupConfig(
  chatId: string,
  patch: Partial<SnipeGroupConfig>
): Promise<SnipeGroupConfig> {
  const cleanId = String(chatId).trim();
  const curr = await getSnipeGroupConfig(cleanId);
  const next: SnipeGroupConfig = {
    enabled: patch.enabled !== undefined ? patch.enabled : curr.enabled,
    adminOnly: patch.adminOnly !== undefined ? patch.adminOnly : curr.adminOnly,
    updatedAt: new Date().toISOString(),
  };
  const settingKey = `${SNIPE_CFG_PREFIX}${cleanId}`;
  await db
    .insert(systemSettings)
    .values({ settingKey, settingValue: next, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: systemSettings.settingKey,
      set: { settingValue: next, updatedAt: new Date() },
    });
  snipeCfgCache.set(cleanId, { cfg: next, expiresAt: Date.now() + SNIPE_CACHE_TTL_MS });
  return next;
}

export function formatRelativeTimeCompact(dateInput: Date | string, nowMs = Date.now()): string {
  const ts = new Date(dateInput).getTime();
  if (!Number.isFinite(ts)) return 'recently';
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  const min = Math.floor(diffSec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const days = Math.floor(hr / 24);
  return `${days}d ago`;
}

async function buildDeletedSnipeView(
  chatId: string,
  offset: number
): Promise<{ text: string; replyMarkup?: Record<string, unknown> }> {
  const safeOffset = Math.max(0, Math.min(50, offset));
  const rows = await db
    .select({
      senderName: retainedMessages.senderName,
      senderUsername: retainedMessages.senderUsername,
      messageType: retainedMessages.messageType,
      textContent: retainedMessages.textContent,
      updatedAt: retainedMessages.updatedAt,
    })
    .from(retainedMessages)
    .where(and(eq(retainedMessages.telegramChatId, chatId), eq(retainedMessages.isDeleted, true)))
    .orderBy(desc(retainedMessages.updatedAt), desc(retainedMessages.id))
    .limit(2)
    .offset(safeOffset);

  if (rows.length === 0) {
    return {
      text: formatKawaiiCard({
        theme: 'group',
        title: 'SNIPE — DELETED MESSAGES',
        statusBadge: 'EMPTY',
        lines: [
          'No logged deleted messages found at this position.',
          'Note: Tracks messages deleted by /del, /purge, moderation, or auto-delete in this group.',
        ],
      }),
    };
  }

  const item = rows[0];
  const hasOlder = rows.length > 1;
  const body = item.textContent?.trim()
    ? escapeHtml(item.textContent.trim().slice(0, 1000))
    : `[${escapeHtml(item.messageType || 'media')} message]`;
  const author = item.senderUsername
    ? `${escapeHtml(item.senderName || 'Member')} (@${escapeHtml(item.senderUsername)})`
    : escapeHtml(item.senderName || 'Member');

  const navRow: Array<{ text: string; callback_data: string }> = [];
  if (hasOlder) navRow.push({ text: '⬅️ Older', callback_data: `snp:del:${safeOffset + 1}` });
  if (safeOffset > 0) navRow.push({ text: 'Newer ➡️', callback_data: `snp:del:${safeOffset - 1}` });
  navRow.push({ text: '🔄 Refresh', callback_data: 'snp:del:0' });

  return {
    text: formatKawaiiCard({
      theme: 'group',
      title: 'SNIPE — DELETED MESSAGE',
      statusBadge: `#${safeOffset + 1}`,
      lines: [
        `From: <b>${author}</b> · ${formatRelativeTimeCompact(item.updatedAt)}`,
        `Type: <b>${escapeHtml((item.messageType || 'text').toUpperCase())}</b>`,
        `Content: ${body}`,
      ],
      footer: 'Admin toggle: /snipe on|off · /snipe adminonly on|off',
    }),
    replyMarkup: { inline_keyboard: [navRow] },
  };
}

async function buildEditSnipeView(
  chatId: string,
  offset: number
): Promise<{ text: string; replyMarkup?: Record<string, unknown> }> {
  const safeOffset = Math.max(0, Math.min(50, offset));

  const snaps = await db
    .select({
      actorName: groupEventLogs.actorName,
      detailsJson: groupEventLogs.detailsJson,
      createdAt: groupEventLogs.createdAt,
    })
    .from(groupEventLogs)
    .where(
      and(
        eq(groupEventLogs.telegramChatId, chatId),
        eq(groupEventLogs.eventType, EDIT_SNAPSHOT_EVENT_TYPE)
      )
    )
    .orderBy(desc(groupEventLogs.createdAt), desc(groupEventLogs.id))
    .limit(2)
    .offset(safeOffset);

  if (snaps.length === 0) {
    // Fallback to latest edited retained message if snapshot table has none
    const [legacy] =
      safeOffset === 0
        ? await db
            .select({
              senderName: retainedMessages.senderName,
              senderUsername: retainedMessages.senderUsername,
              textContent: retainedMessages.textContent,
              updatedAt: retainedMessages.updatedAt,
            })
            .from(retainedMessages)
            .where(and(eq(retainedMessages.telegramChatId, chatId), eq(retainedMessages.isEdited, true)))
            .orderBy(desc(retainedMessages.updatedAt), desc(retainedMessages.id))
            .limit(1)
        : [];
    if (!legacy) {
      return {
        text: formatKawaiiCard({
          theme: 'group',
          title: 'EDITSNIPE — EDITED MESSAGES',
          statusBadge: 'EMPTY',
          lines: [
            'No edited message history recorded yet in this group.',
            'Edit any message in this group and run <code>/editsnipe</code> to see its diff.',
          ],
        }),
      };
    }
    const author = legacy.senderUsername
      ? `${escapeHtml(legacy.senderName || 'Member')} (@${escapeHtml(legacy.senderUsername)})`
      : escapeHtml(legacy.senderName || 'Member');
    return {
      text: formatKawaiiCard({
        theme: 'group',
        title: 'EDITSNIPE — LAST EDIT',
        statusBadge: '#1',
        lines: [
          `From: <b>${author}</b> · ${formatRelativeTimeCompact(legacy.updatedAt)}`,
          `Latest Text: ${escapeHtml((legacy.textContent || '').slice(0, 900))}`,
        ],
      }),
    };
  }

  const row = snaps[0];
  const d = (row.detailsJson || {}) as {
    senderUsername?: string | null;
    previousText?: string;
    newText?: string;
  };
  const hasOlder = snaps.length > 1;
  const author = d.senderUsername
    ? `${escapeHtml(row.actorName || 'Member')} (@${escapeHtml(d.senderUsername)})`
    : escapeHtml(row.actorName || 'Member');
  const prevTxt = d.previousText?.trim()
    ? escapeHtml(d.previousText.trim().slice(0, 600))
    : '(original text was not retained before this edit)';
  const newTxt = escapeHtml((d.newText || '').trim().slice(0, 600));

  const navRow: Array<{ text: string; callback_data: string }> = [];
  if (hasOlder) navRow.push({ text: '⬅️ Older', callback_data: `snp:edit:${safeOffset + 1}` });
  if (safeOffset > 0) navRow.push({ text: 'Newer ➡️', callback_data: `snp:edit:${safeOffset - 1}` });
  navRow.push({ text: '🔄 Refresh', callback_data: 'snp:edit:0' });

  return {
    text: formatKawaiiCard({
      theme: 'group',
      title: 'EDITSNIPE — BEFORE & AFTER',
      statusBadge: `#${safeOffset + 1}`,
      lines: [
        `From: <b>${author}</b> · ${formatRelativeTimeCompact(row.createdAt)}`,
        `Before: <s>${prevTxt}</s>`,
        `After: <b>${newTxt}</b>`,
      ],
    }),
    replyMarkup: { inline_keyboard: [navRow] },
  };
}

export interface NormalizedAnimeEntry {
  title: string;
  nativeTitle?: string | null;
  type: string;
  scoreLabel: string;
  yearLabel: string;
  episodesLabel: string;
  statusLabel: string;
  genresLabel: string;
  synopsis: string;
  posterUrl?: string | null;
  pageUrl?: string | null;
  trailerUrl?: string | null;
  sourceName: string;
}

function stripAnimeHtml(raw: string | null | undefined): string {
  return String(raw || '')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/\[Written by MAL Rewrite\]/gi, '')
    .replace(/\(Source:\s*[^)]+\)/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function formatAnimeCaptionHtml(item: NormalizedAnimeEntry, maxSynLen = 240): string {
  const title = escapeHtml(item.title || 'Unknown Anime');
  const nat = item.nativeTitle ? ` (${escapeHtml(item.nativeTitle)})` : '';
  const rawSyn = stripAnimeHtml(item.synopsis) || 'No synopsis available.';
  const synopsis = escapeHtml(
    rawSyn.length > maxSynLen ? `${rawSyn.slice(0, maxSynLen - 3).trim()}...` : rawSyn
  );

  return formatKawaiiCard({
    theme: 'utility',
    title,
    statusBadge: item.type || 'ANIME',
    lines: [
      nat ? `Title: <b>${title}</b>${nat}` : null,
      `Score: <b>⭐ ${escapeHtml(item.scoreLabel)}</b> · Year: <b>${escapeHtml(item.yearLabel)}</b>`,
      `Episodes: <b>${escapeHtml(item.episodesLabel)}</b> · Status: <b>${escapeHtml(item.statusLabel)}</b>`,
      `Genres: <b>${escapeHtml(item.genresLabel)}</b>`,
      synopsis,
    ],
    footer: `Source: ${item.sourceName} (SFW)`,
  });
}

async function fetchAnimeFromAniList(query: string): Promise<NormalizedAnimeEntry | null> {
  const gql = `
    query ($search: String) {
      Media(search: $search, type: ANIME, isAdult: false, sort: SEARCH_MATCH) {
        id
        siteUrl
        title { english romaji native }
        format
        episodes
        status
        averageScore
        seasonYear
        genres
        description(asHtml: false)
        coverImage { extraLarge large }
        trailer { id site }
      }
    }
  `;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    const resp = await fetch('https://graphql.anilist.co', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': 'KrishGroupRankingPro/1.0',
      },
      body: JSON.stringify({ query: gql, variables: { search: query } }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!resp.ok) return null;
    const json = (await resp.json()) as {
      data?: {
        Media?: {
          siteUrl?: string;
          title?: { english?: string | null; romaji?: string | null; native?: string | null };
          format?: string | null;
          episodes?: number | null;
          status?: string | null;
          averageScore?: number | null;
          seasonYear?: number | null;
          genres?: string[];
          description?: string | null;
          coverImage?: { extraLarge?: string | null; large?: string | null };
          trailer?: { id?: string | null; site?: string | null } | null;
        } | null;
      };
    };
    const m = json.data?.Media;
    if (!m) return null;
    const trailerUrl =
      m.trailer?.site?.toLowerCase() === 'youtube' && m.trailer?.id
        ? `https://www.youtube.com/watch?v=${encodeURIComponent(m.trailer.id)}`
        : m.trailer?.site?.toLowerCase() === 'dailymotion' && m.trailer?.id
          ? `https://www.dailymotion.com/video/${encodeURIComponent(m.trailer.id)}`
          : null;
    return {
      title: m.title?.english || m.title?.romaji || 'Unknown Anime',
      nativeTitle: m.title?.native || null,
      type: m.format || 'ANIME',
      scoreLabel: typeof m.averageScore === 'number' ? `${(m.averageScore / 10).toFixed(1)} / 10` : 'N/A',
      yearLabel: m.seasonYear ? String(m.seasonYear) : 'N/A',
      episodesLabel: m.episodes ? String(m.episodes) : 'Ongoing / Unknown',
      statusLabel: (m.status || 'Unknown').replace(/_/g, ' '),
      genresLabel:
        Array.isArray(m.genres) && m.genres.length > 0 ? m.genres.slice(0, 4).join(', ') : 'N/A',
      synopsis: m.description || '',
      posterUrl: m.coverImage?.extraLarge || m.coverImage?.large || null,
      pageUrl: m.siteUrl || null,
      trailerUrl,
      sourceName: 'AniList',
    };
  } catch {
    return null;
  }
}

async function fetchAnimeFromJikan(query: string): Promise<NormalizedAnimeEntry | null> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    const resp = await fetch(
      `https://api.jikan.moe/v4/anime?q=${encodeURIComponent(query)}&limit=1&sfw=true`,
      {
        headers: { 'User-Agent': 'KrishGroupRankingPro/1.0' },
        signal: controller.signal,
      }
    );
    clearTimeout(timer);
    if (!resp.ok) return null;
    const json = (await resp.json()) as {
      data?: Array<{
        title?: string;
        title_english?: string | null;
        title_japanese?: string | null;
        url?: string;
        type?: string | null;
        episodes?: number | null;
        status?: string | null;
        score?: number | null;
        year?: number | null;
        synopsis?: string | null;
        genres?: Array<{ name?: string }>;
        images?: { jpg?: { large_image_url?: string; image_url?: string } };
        trailer?: { url?: string | null };
      }>;
    };
    const item = Array.isArray(json.data) && json.data.length > 0 ? json.data[0] : null;
    if (!item) return null;
    return {
      title: item.title_english || item.title || 'Unknown Anime',
      nativeTitle: item.title_japanese || null,
      type: item.type || 'ANIME',
      scoreLabel: typeof item.score === 'number' ? `${item.score.toFixed(1)} / 10` : 'N/A',
      yearLabel: item.year ? String(item.year) : 'N/A',
      episodesLabel: item.episodes ? String(item.episodes) : 'Ongoing / Unknown',
      statusLabel: item.status || 'Unknown',
      genresLabel:
        Array.isArray(item.genres) && item.genres.length > 0
          ? item.genres
              .slice(0, 4)
              .map((g) => g.name || '')
              .filter(Boolean)
              .join(', ')
          : 'N/A',
      synopsis: item.synopsis || '',
      posterUrl: item.images?.jpg?.large_image_url || item.images?.jpg?.image_url || null,
      pageUrl: item.url || null,
      trailerUrl: item.trailer?.url || null,
      sourceName: 'MyAnimeList',
    };
  } catch {
    return null;
  }
}

async function handleAnimeLookup(params: {
  chatId: string;
  replyToId?: number;
  query: string;
}): Promise<{ handled: boolean; failed: boolean; reason: string; command: string; replyMessageId?: number }> {
  const q = params.query.trim();
  if (!q) {
    const sent = await sendTelegramMessage({
      chatId: params.chatId,
      replyToMessageId: params.replyToId,
      parseMode: 'HTML',
      text: formatKawaiiCard({
        theme: 'utility',
        title: 'ANIME SEARCH',
        statusBadge: 'USAGE',
        lines: ['Usage: <code>/anime &lt;title&gt;</code>', 'Example: <code>/anime Attack on Titan</code>'],
      }),
    });
    return {
      handled: sent.ok,
      failed: !sent.ok,
      reason: 'anime_missing_query',
      command: 'anime',
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  let item = await fetchAnimeFromAniList(q);
  if (!item) {
    item = await fetchAnimeFromJikan(q);
  }

  if (!item) {
    const sent = await sendTelegramMessage({
      chatId: params.chatId,
      replyToMessageId: params.replyToId,
      parseMode: 'HTML',
      text: formatKawaiiCard({
        theme: 'utility',
        title: 'ANIME NOT FOUND',
        statusBadge: 'SEARCH',
        lines: [`No SFW anime match found for <b>${escapeHtml(q)}</b>.`],
      }),
    });
    return {
      handled: sent.ok,
      failed: !sent.ok,
      reason: 'anime_not_found',
      command: 'anime',
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  let caption = formatAnimeCaptionHtml(item, 240);
  if (caption.length > 980) {
    caption = formatAnimeCaptionHtml(item, 120);
  }

  const buttons: Array<{ text: string; url: string }> = [];
  if (item.pageUrl && /^https:\/\//i.test(item.pageUrl)) {
    buttons.push({ text: `🔗 ${item.sourceName}`, url: item.pageUrl });
  }
  if (item.trailerUrl && /^https:\/\//i.test(item.trailerUrl)) {
    buttons.push({ text: '▶️ Trailer', url: item.trailerUrl });
  }
  const replyMarkup = buttons.length > 0 ? { inline_keyboard: [buttons] } : undefined;
  const posterUrl = item.posterUrl;

  if (posterUrl && /^https:\/\//i.test(posterUrl) && caption.length <= 1020) {
    const photoRes = await sendTelegramMediaMessage({
      chatId: params.chatId,
      mediaType: 'photo',
      mediaSource: 'url',
      mediaRef: posterUrl,
      caption,
      parseMode: 'HTML',
      replyToMessageId: params.replyToId,
      replyMarkup,
    }).catch(() => null);
    if (photoRes && photoRes.ok) {
      return {
        handled: true,
        failed: false,
        reason: 'anime_photo_ok',
        command: 'anime',
        replyMessageId: photoRes.messageId,
      };
    }
  }

  const sent = await sendTelegramMessage({
    chatId: params.chatId,
    replyToMessageId: params.replyToId,
    parseMode: 'HTML',
    text: caption,
    replyMarkup,
  });
  return {
    handled: sent.ok,
    failed: !sent.ok,
    reason: 'anime_text_ok',
    command: 'anime',
    replyMessageId: sent.ok ? sent.messageId : undefined,
  };
}

export async function handleSnipeAnimeCommand(params: {
  command: string;
  args: string[];
  rawArgsText: string;
  message: BroadcastCommandMessage;
}): Promise<{ handled: boolean; failed: boolean; reason: string; command: string; replyMessageId?: number }> {
  const chatId = String(params.message.chat.id);
  const replyToId = params.message.message_id;

  if (params.command === 'anime') {
    return await handleAnimeLookup({
      chatId,
      replyToId,
      query: params.rawArgsText || params.args.join(' '),
    });
  }

  const isGroup =
    params.message.chat.type === 'group' || params.message.chat.type === 'supergroup';
  if (!isGroup) {
    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId: replyToId,
      parseMode: 'HTML',
      text: formatKawaiiCard({
        theme: 'group',
        title: 'SNIPE / EDITSNIPE',
        statusBadge: 'GROUP ONLY',
        lines: ['Use <code>/snipe</code> or <code>/editsnipe</code> inside a Telegram group.'],
      }),
    });
    return {
      handled: sent.ok,
      failed: !sent.ok,
      reason: 'snipe_group_only',
      command: params.command,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  const fromId = params.message.from?.id;
  const sub = (params.args[0] || '').toLowerCase();
  const arg1 = (params.args[1] || '').toLowerCase();

  // Admin config subcommands on /snipe
  if (params.command === 'snipe' && (sub === 'on' || sub === 'off' || sub === 'adminonly')) {
    const isAdmin = await isSnipeAdmin({
      chatId,
      userId: fromId,
      username: params.message.from?.username,
      senderChatId: params.message.sender_chat?.id,
    });
    if (!isAdmin) {
      const sent = await sendTelegramMessage({
        chatId,
        replyToMessageId: replyToId,
        parseMode: 'HTML',
        text: formatKawaiiCard({
          theme: 'error',
          title: 'ADMIN ONLY',
          statusBadge: 'RESTRICTED',
          lines: ['Only Group Admins can configure /snipe privacy settings.'],
        }),
      });
      return {
        handled: sent.ok,
        failed: !sent.ok,
        reason: 'snipe_admin_only',
        command: params.command,
        replyMessageId: sent.ok ? sent.messageId : undefined,
      };
    }

    const updated =
      sub === 'adminonly'
        ? await saveSnipeGroupConfig(chatId, { adminOnly: arg1 !== 'off' })
        : await saveSnipeGroupConfig(chatId, { enabled: sub === 'on' });

    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId: replyToId,
      parseMode: 'HTML',
      text: formatKawaiiCard({
        theme: 'group',
        title: 'SNIPE SETTINGS UPDATED',
        statusBadge: updated.enabled ? 'ON' : 'OFF',
        lines: [
          `Snipe: <b>${updated.enabled ? '🟢 ENABLED' : '🔴 DISABLED'}</b>`,
          `Admin Only: <b>${updated.adminOnly ? '🔒 YES' : '🌐 NO (All Members)'}</b>`,
        ],
      }),
    });
    return {
      handled: sent.ok,
      failed: !sent.ok,
      reason: 'snipe_cfg_updated',
      command: params.command,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  const cfg = await getSnipeGroupConfig(chatId);
  if (!cfg.enabled) {
    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId: replyToId,
      parseMode: 'HTML',
      text: formatKawaiiCard({
        theme: 'group',
        title: 'SNIPE DISABLED',
        statusBadge: 'OFF',
        lines: ['Snipe is turned off in this group. Admins can enable it with <code>/snipe on</code>.'],
      }),
    });
    return {
      handled: sent.ok,
      failed: !sent.ok,
      reason: 'snipe_disabled',
      command: params.command,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  if (cfg.adminOnly) {
    const isAdmin = await isSnipeAdmin({
      chatId,
      userId: fromId,
      username: params.message.from?.username,
      senderChatId: params.message.sender_chat?.id,
    });
    if (!isAdmin) {
      const sent = await sendTelegramMessage({
        chatId,
        replyToMessageId: replyToId,
        parseMode: 'HTML',
        text: formatKawaiiCard({
          theme: 'error',
          title: 'ADMIN ONLY',
          statusBadge: 'RESTRICTED',
          lines: ['Only Group Admins can use /snipe and /editsnipe in this group.'],
        }),
      });
      return {
        handled: sent.ok,
        failed: !sent.ok,
        reason: 'snipe_admin_required',
        command: params.command,
        replyMessageId: sent.ok ? sent.messageId : undefined,
      };
    }
  }

  const parsedIndex = /^\d+$/.test(sub) ? Math.max(0, Number(sub) - 1) : 0;
  const view =
    params.command === 'editsnipe'
      ? await buildEditSnipeView(chatId, parsedIndex)
      : await buildDeletedSnipeView(chatId, parsedIndex);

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
    reason: params.command === 'editsnipe' ? 'editsnipe_ok' : 'snipe_ok',
    command: params.command,
    replyMessageId: sent.ok ? sent.messageId : undefined,
  };
}

export async function handleSnipeCallback(
  callback: TelegramCallbackQuery
): Promise<{ handled: boolean; failed?: boolean; reason: string }> {
  const data = String(callback.data || '');
  const chatId = callback.message?.chat?.id ? String(callback.message.chat.id) : '';
  const messageId = callback.message?.message_id;
  const userId = callback.from?.id;

  if (!chatId || !messageId) {
    await answerTelegramCallbackQuery(callback.id, 'Message unavailable.', true);
    return { handled: false, failed: true, reason: 'snp_cb_unavailable' };
  }

  const cfg = await getSnipeGroupConfig(chatId);
  if (cfg.adminOnly && userId) {
    const isAdmin = await isSnipeAdmin({
      chatId,
      userId,
      username: callback.from?.username,
    });
    if (!isAdmin) {
      await answerTelegramCallbackQuery(callback.id, 'Admin-only in this group.', true);
      return { handled: true, failed: false, reason: 'snp_cb_admin_only' };
    }
  }

  const parts = data.split(':');
  const kind = parts[1];
  const offset = Math.max(0, Number(parts[2]) || 0);
  const view =
    kind === 'edit' ? await buildEditSnipeView(chatId, offset) : await buildDeletedSnipeView(chatId, offset);

  await answerTelegramCallbackQuery(callback.id, `Entry #${offset + 1}`, false);
  await editTelegramMessageText({
    chatId,
    messageId,
    text: view.text,
    parseMode: 'HTML',
    replyMarkup: view.replyMarkup,
  }).catch(() => {});

  return { handled: true, failed: false, reason: `snp_cb_${kind}` };
}
