/**
 * KRISH GROUP RANKING PRO — Real Telegram Custom Emoji, Sticker & Animation Engine
 *
 * Implements strictly real Telegram Bot API verification & delivery:
 * - getCustomEmojiStickers verification for custom_emoji_id values (never invents IDs)
 * - getStickerSet integration for emoji packs & sticker packs
 * - getFile verification for Telegram file_ids
 * - sendSticker (static .webp / animated .tgs / video .webm) and sendAnimation
 * - Automatic fallback to native Unicode emoji whenever Telegram rejects custom_emoji
 * - Preserves existing PostgreSQL ranking history & Firebase collections via dedicated settings keys
 */

import { eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { systemSettings } from '../db/schema.ts';
import { writeAuditLog } from '../db/users.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import {
  formatBotCard,
  formatTgCustomEmojiHtml,
  setReplyEmojiResolver,
  type EmojiSlotKey,
} from './bot-reply-formatter.ts';
import { getTelegramActorContext, isAuthorizedTelegramAdmin } from './broadcast.ts';
import type {
  BroadcastCommandMessage,
  TelegramCallbackQuery,
  TelegramMediaPayload,
} from './broadcast-commands.ts';
import { isBotOwner } from './group-removal-system.ts';
import {
  answerTelegramCallbackQuery,
  editTelegramMessageText,
  getCustomEmojiStickers,
  getTelegramStickerSet,
  getVerifiedBotInfo,
  sendTelegramAnimation,
  sendTelegramMessage,
  sendTelegramSticker,
  setCustomEmojiFallbackObserver,
  verifyTelegramFileId,
  type TelegramCustomEmojiSticker,
} from './telegram.ts';

export const EMOJI_SYSTEM_SETTING_KEY = 'emoji_system_config';
export const STICKER_REGISTRY_SETTING_KEY = 'sticker_media_registry';

export const EMOJI_ADMIN_COMMAND_NAMES = new Set<string>([
  'emoji',
  'emojistatus',
  'emojiset',
  'emojilist',
  'emojiremove',
  'sticker',
  'stickerlist',
]);

export const VALID_EMOJI_SLOT_KEYS: readonly EmojiSlotKey[] = [
  'crown',
  'trophy',
  'diamond',
  'spark',
  'shield',
  'bolt',
  'star',
  'chart',
  'fire',
  'settings',
] as const;

export interface EmojiSlotConfig {
  slotKey: EmojiSlotKey;
  label: string;
  fallbackEmoji: string;
  customEmojiId: string | null;
  setName: string | null;
  fileId: string | null;
  isAnimated: boolean;
  isVideo: boolean;
  verifiedByTelegramApi: boolean;
  lastVerifiedAt: string | null;
  updatedBy: string | null;
  updatedAt: string;
}

export interface EmojiSystemConfig {
  customEmojiEnabled: boolean;
  fallbackMode: 'auto' | 'always_unicode';
  lastFallbackReason: string | null;
  lastFallbackAt: string | null;
  slots: Record<EmojiSlotKey, EmojiSlotConfig>;
  updatedAt: string;
}

export type StickerMediaKind =
  | 'static_sticker'
  | 'animated_sticker'
  | 'video_sticker'
  | 'animation';

export interface StickerMediaEntry {
  mediaKey: string;
  mediaKind: StickerMediaKind;
  fileId: string;
  emoji: string;
  setName: string | null;
  isAnimated: boolean;
  isVideo: boolean;
  verifiedByTelegramApi: boolean;
  addedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StickerMediaRegistry {
  entries: Record<string, StickerMediaEntry>;
  updatedAt: string;
}

export interface BotEmojiEligibilityReport {
  botConnected: boolean;
  botId: number | null;
  botUsername: string | null;
  botFirstName: string | null;
  customEmojiEnabled: boolean;
  fallbackMode: 'auto' | 'always_unicode';
  configuredCustomEmojiCount: number;
  verifiedCustomEmojiCount: number;
  unverifiedSlots: string[];
  telegramApiCheckOk: boolean;
  telegramApiCheckError: string | null;
  eligibleForVerifiedCustomEmojis: boolean;
  lastFallbackReason: string | null;
  lastFallbackAt: string | null;
  checkedAt: string;
}

const DEFAULT_SLOT_META: Record<EmojiSlotKey, { label: string; fallbackEmoji: string }> = {
  crown: { label: 'Royal Brand Header', fallbackEmoji: '👑' },
  trophy: { label: 'Leaderboard & Rank', fallbackEmoji: '🏆' },
  diamond: { label: 'VIP & Premium Studio', fallbackEmoji: '💎' },
  spark: { label: 'Section & Accent Spark', fallbackEmoji: '✦' },
  shield: { label: 'Security & Moderation', fallbackEmoji: '🛡️' },
  bolt: { label: 'Admin & Power Engine', fallbackEmoji: '⚡' },
  star: { label: 'Telegram Stars & Rewards', fallbackEmoji: '⭐' },
  chart: { label: 'Analytics & Activity', fallbackEmoji: '📊' },
  fire: { label: 'Games & Hot Streak', fallbackEmoji: '🔥' },
  settings: { label: 'System & Settings', fallbackEmoji: '⚙️' },
};

function createDefaultEmojiConfig(): EmojiSystemConfig {
  const now = new Date().toISOString();
  const slots = {} as Record<EmojiSlotKey, EmojiSlotConfig>;
  for (const key of VALID_EMOJI_SLOT_KEYS) {
    slots[key] = {
      slotKey: key,
      label: DEFAULT_SLOT_META[key].label,
      fallbackEmoji: DEFAULT_SLOT_META[key].fallbackEmoji,
      customEmojiId: null,
      setName: null,
      fileId: null,
      isAnimated: false,
      isVideo: false,
      verifiedByTelegramApi: false,
      lastVerifiedAt: null,
      updatedBy: null,
      updatedAt: now,
    };
  }
  return {
    customEmojiEnabled: true,
    fallbackMode: 'auto',
    lastFallbackReason: null,
    lastFallbackAt: null,
    slots,
    updatedAt: now,
  };
}

function createDefaultStickerRegistry(): StickerMediaRegistry {
  return {
    entries: {},
    updatedAt: new Date().toISOString(),
  };
}

let cachedEmojiConfig: EmojiSystemConfig = createDefaultEmojiConfig();
let emojiConfigLoadedAt = 0;
let cachedStickerRegistry: StickerMediaRegistry = createDefaultStickerRegistry();
let stickerRegistryLoadedAt = 0;
let fallbackPersistPending = false;
const CACHE_TTL_MS = 30_000;

function applyEmojiConfigToFormatter(config: EmojiSystemConfig): void {
  cachedEmojiConfig = config;
  setReplyEmojiResolver((slot, defaultFallback) => {
    const entry = config.slots[slot];
    const fallback = entry?.fallbackEmoji || defaultFallback;
    if (
      config.customEmojiEnabled &&
      config.fallbackMode !== 'always_unicode' &&
      entry?.customEmojiId &&
      entry.verifiedByTelegramApi &&
      /^\d{5,32}$/.test(entry.customEmojiId)
    ) {
      return formatTgCustomEmojiHtml(entry.customEmojiId, fallback);
    }
    return fallback;
  });
}

applyEmojiConfigToFormatter(cachedEmojiConfig);

setCustomEmojiFallbackObserver((reason: string) => {
  const now = new Date().toISOString();
  cachedEmojiConfig = {
    ...cachedEmojiConfig,
    lastFallbackReason: reason.slice(0, 260),
    lastFallbackAt: now,
    updatedAt: now,
  };
  applyEmojiConfigToFormatter(cachedEmojiConfig);
  if (!fallbackPersistPending) {
    fallbackPersistPending = true;
    void saveEmojiSystemConfig(cachedEmojiConfig, null).finally(() => {
      fallbackPersistPending = false;
    });
  }
});

function normalizeEmojiSystemConfig(raw: unknown): EmojiSystemConfig {
  const base = createDefaultEmojiConfig();
  if (!raw || typeof raw !== 'object') return base;
  const obj = raw as Partial<EmojiSystemConfig>;
  const mergedSlots = { ...base.slots };
  if (obj.slots && typeof obj.slots === 'object') {
    for (const key of VALID_EMOJI_SLOT_KEYS) {
      const candidate = (obj.slots as Record<string, Partial<EmojiSlotConfig>>)[key];
      if (!candidate) continue;
      const cleanId =
        typeof candidate.customEmojiId === 'string' && /^\d{5,32}$/.test(candidate.customEmojiId.trim())
          ? candidate.customEmojiId.trim()
          : null;
      mergedSlots[key] = {
        slotKey: key,
        label:
          typeof candidate.label === 'string' && candidate.label.trim()
            ? candidate.label.trim().slice(0, 80)
            : base.slots[key].label,
        fallbackEmoji:
          typeof candidate.fallbackEmoji === 'string' && candidate.fallbackEmoji.trim()
            ? candidate.fallbackEmoji.trim().slice(0, 16)
            : base.slots[key].fallbackEmoji,
        customEmojiId: cleanId,
        setName: typeof candidate.setName === 'string' && candidate.setName.trim() ? candidate.setName.trim() : null,
        fileId: typeof candidate.fileId === 'string' && candidate.fileId.trim() ? candidate.fileId.trim() : null,
        isAnimated: Boolean(candidate.isAnimated),
        isVideo: Boolean(candidate.isVideo),
        verifiedByTelegramApi: Boolean(cleanId && candidate.verifiedByTelegramApi),
        lastVerifiedAt: typeof candidate.lastVerifiedAt === 'string' ? candidate.lastVerifiedAt : null,
        updatedBy: typeof candidate.updatedBy === 'string' ? candidate.updatedBy : null,
        updatedAt: typeof candidate.updatedAt === 'string' ? candidate.updatedAt : base.updatedAt,
      };
    }
  }
  return {
    customEmojiEnabled: obj.customEmojiEnabled !== false,
    fallbackMode: obj.fallbackMode === 'always_unicode' ? 'always_unicode' : 'auto',
    lastFallbackReason: typeof obj.lastFallbackReason === 'string' ? obj.lastFallbackReason : null,
    lastFallbackAt: typeof obj.lastFallbackAt === 'string' ? obj.lastFallbackAt : null,
    slots: mergedSlots,
    updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : base.updatedAt,
  };
}

function normalizeStickerRegistry(raw: unknown): StickerMediaRegistry {
  const base = createDefaultStickerRegistry();
  if (!raw || typeof raw !== 'object') return base;
  const obj = raw as Partial<StickerMediaRegistry>;
  const entries: Record<string, StickerMediaEntry> = {};
  if (obj.entries && typeof obj.entries === 'object') {
    for (const [k, v] of Object.entries(obj.entries)) {
      if (!v || typeof v !== 'object') continue;
      const item = v as Partial<StickerMediaEntry>;
      const cleanKey = sanitizeMediaKey(item.mediaKey || k);
      const fileId = typeof item.fileId === 'string' ? item.fileId.trim() : '';
      if (!cleanKey || fileId.length < 8) continue;
      const kind: StickerMediaKind =
        item.mediaKind === 'animated_sticker' ||
        item.mediaKind === 'video_sticker' ||
        item.mediaKind === 'animation'
          ? item.mediaKind
          : 'static_sticker';
      entries[cleanKey] = {
        mediaKey: cleanKey,
        mediaKind: kind,
        fileId,
        emoji: typeof item.emoji === 'string' && item.emoji.trim() ? item.emoji.trim().slice(0, 16) : '✨',
        setName: typeof item.setName === 'string' && item.setName.trim() ? item.setName.trim() : null,
        isAnimated: Boolean(item.isAnimated || kind === 'animated_sticker'),
        isVideo: Boolean(item.isVideo || kind === 'video_sticker'),
        verifiedByTelegramApi: Boolean(item.verifiedByTelegramApi),
        addedBy: typeof item.addedBy === 'string' ? item.addedBy : null,
        createdAt: typeof item.createdAt === 'string' ? item.createdAt : base.updatedAt,
        updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : base.updatedAt,
      };
    }
  }
  return {
    entries,
    updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : base.updatedAt,
  };
}

export function sanitizeMediaKey(input: string): string {
  return String(input || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32);
}

export function isValidEmojiSlotKey(value: string): value is EmojiSlotKey {
  return (VALID_EMOJI_SLOT_KEYS as readonly string[]).includes(value);
}

export async function loadEmojiSystemConfig(force = false): Promise<EmojiSystemConfig> {
  if (!force && Date.now() - emojiConfigLoadedAt < CACHE_TTL_MS) {
    return cachedEmojiConfig;
  }
  try {
    const [row] = await db
      .select()
      .from(systemSettings)
      .where(eq(systemSettings.settingKey, EMOJI_SYSTEM_SETTING_KEY))
      .limit(1);
    const normalized = row ? normalizeEmojiSystemConfig(row.settingValue) : cachedEmojiConfig;
    emojiConfigLoadedAt = Date.now();
    applyEmojiConfigToFormatter(normalized);
    return normalized;
  } catch (err) {
    console.warn('[EmojiSystem] Failed to load emoji config from DB:', err);
    return cachedEmojiConfig;
  }
}

export async function saveEmojiSystemConfig(
  config: EmojiSystemConfig,
  updatedByUid?: string | null
): Promise<EmojiSystemConfig> {
  const normalized = normalizeEmojiSystemConfig({
    ...config,
    updatedAt: new Date().toISOString(),
  });
  applyEmojiConfigToFormatter(normalized);
  emojiConfigLoadedAt = Date.now();
  try {
    await db
      .insert(systemSettings)
      .values({
        settingKey: EMOJI_SYSTEM_SETTING_KEY,
        settingValue: normalized,
        updatedByUid: updatedByUid || null,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: systemSettings.settingKey,
        set: {
          settingValue: normalized,
          updatedByUid: updatedByUid || null,
          updatedAt: new Date(),
        },
      });
  } catch (err) {
    console.error('[EmojiSystem] Failed to persist emoji config:', err);
  }
  return normalized;
}

export async function loadStickerMediaRegistry(force = false): Promise<StickerMediaRegistry> {
  if (!force && Date.now() - stickerRegistryLoadedAt < CACHE_TTL_MS) {
    return cachedStickerRegistry;
  }
  try {
    const [row] = await db
      .select()
      .from(systemSettings)
      .where(eq(systemSettings.settingKey, STICKER_REGISTRY_SETTING_KEY))
      .limit(1);
    const normalized = row ? normalizeStickerRegistry(row.settingValue) : cachedStickerRegistry;
    cachedStickerRegistry = normalized;
    stickerRegistryLoadedAt = Date.now();
    return normalized;
  } catch (err) {
    console.warn('[EmojiSystem] Failed to load sticker registry from DB:', err);
    return cachedStickerRegistry;
  }
}

export async function saveStickerMediaRegistry(
  registry: StickerMediaRegistry,
  updatedByUid?: string | null
): Promise<StickerMediaRegistry> {
  const normalized = normalizeStickerRegistry({
    ...registry,
    updatedAt: new Date().toISOString(),
  });
  cachedStickerRegistry = normalized;
  stickerRegistryLoadedAt = Date.now();
  try {
    await db
      .insert(systemSettings)
      .values({
        settingKey: STICKER_REGISTRY_SETTING_KEY,
        settingValue: normalized,
        updatedByUid: updatedByUid || null,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: systemSettings.settingKey,
        set: {
          settingValue: normalized,
          updatedByUid: updatedByUid || null,
          updatedAt: new Date(),
        },
      });
  } catch (err) {
    console.error('[EmojiSystem] Failed to persist sticker registry:', err);
  }
  return normalized;
}

export interface ExtractedCustomEmojiEntity {
  customEmojiId: string;
  fallbackEmoji: string;
  source: 'message' | 'reply';
}

function collectEntitiesFromPayload(
  payload: TelegramMediaPayload | undefined,
  source: 'message' | 'reply'
): ExtractedCustomEmojiEntity[] {
  if (!payload) return [];
  const results: ExtractedCustomEmojiEntity[] = [];
  const text = payload.text || '';
  if (Array.isArray(payload.entities)) {
    for (const ent of payload.entities) {
      if (ent.type === 'custom_emoji' && ent.custom_emoji_id && /^\d{5,32}$/.test(ent.custom_emoji_id)) {
        const slice = text.slice(ent.offset, ent.offset + ent.length).trim();
        results.push({
          customEmojiId: ent.custom_emoji_id,
          fallbackEmoji: slice || '✨',
          source,
        });
      }
    }
  }
  const caption = payload.caption || '';
  if (Array.isArray(payload.caption_entities)) {
    for (const ent of payload.caption_entities) {
      if (ent.type === 'custom_emoji' && ent.custom_emoji_id && /^\d{5,32}$/.test(ent.custom_emoji_id)) {
        const slice = caption.slice(ent.offset, ent.offset + ent.length).trim();
        results.push({
          customEmojiId: ent.custom_emoji_id,
          fallbackEmoji: slice || '✨',
          source,
        });
      }
    }
  }
  return results;
}

export function extractCustomEmojiEntitiesFromMessage(
  message: BroadcastCommandMessage
): ExtractedCustomEmojiEntity[] {
  return [
    ...collectEntitiesFromPayload(message, 'message'),
    ...collectEntitiesFromPayload(message.reply_to_message, 'reply'),
  ];
}

export function extractEmojiPackNameFromInput(input: string): string | null {
  const trimmed = String(input || '').trim();
  if (!trimmed) return null;
  const linkMatch = trimmed.match(/(?:https?:\/\/)?(?:t\.me|telegram\.me)\/(?:addemoji|addstickers)\/([a-zA-Z0-9_]{3,64})/i);
  if (linkMatch?.[1]) return linkMatch[1];
  if (/^[a-zA-Z][a-zA-Z0-9_]{2,63}$/.test(trimmed)) return trimmed;
  return null;
}

export async function verifyAndSetCustomEmojiSlot(params: {
  slotKey: EmojiSlotKey;
  customEmojiId: string;
  fallbackEmoji?: string;
  actorLabel?: string | null;
  actorUid?: string | null;
}): Promise<
  | { ok: true; slot: EmojiSlotConfig; sticker: TelegramCustomEmojiSticker; config: EmojiSystemConfig }
  | { ok: false; error: string }
> {
  const cleanId = String(params.customEmojiId || '').trim();
  if (!/^\d{5,32}$/.test(cleanId)) {
    return {
      ok: false,
      error:
        'Invalid custom_emoji_id. Telegram Custom Emoji IDs must be numeric (for example from a replied custom emoji or getCustomEmojiStickers).',
    };
  }

  const verify = await getCustomEmojiStickers([cleanId]);
  if (!verify.ok) {
    return {
      ok: false,
      error: `Telegram API rejected custom_emoji_id verification: ${verify.error}`,
    };
  }

  const sticker = verify.stickers.find((s) => s.custom_emoji_id === cleanId) || verify.stickers[0];
  if (!sticker || !sticker.custom_emoji_id) {
    return {
      ok: false,
      error: `Telegram did not return a valid custom emoji sticker for ID ${cleanId}. Fallback Unicode remains active.`,
    };
  }

  const current = await loadEmojiSystemConfig(true);
  const existing = current.slots[params.slotKey];
  const now = new Date().toISOString();
  const nextSlot: EmojiSlotConfig = {
    ...existing,
    fallbackEmoji: (params.fallbackEmoji || sticker.emoji || existing.fallbackEmoji).trim().slice(0, 16),
    customEmojiId: sticker.custom_emoji_id,
    setName: sticker.set_name || null,
    fileId: sticker.file_id || null,
    isAnimated: Boolean(sticker.is_animated),
    isVideo: Boolean(sticker.is_video),
    verifiedByTelegramApi: true,
    lastVerifiedAt: now,
    updatedBy: params.actorLabel || null,
    updatedAt: now,
  };

  const saved = await saveEmojiSystemConfig(
    {
      ...current,
      slots: {
        ...current.slots,
        [params.slotKey]: nextSlot,
      },
    },
    params.actorUid
  );

  return { ok: true, slot: nextSlot, sticker, config: saved };
}

export async function clearCustomEmojiSlot(params: {
  slotKey: EmojiSlotKey | 'all';
  actorLabel?: string | null;
  actorUid?: string | null;
}): Promise<EmojiSystemConfig> {
  const current = await loadEmojiSystemConfig(true);
  const now = new Date().toISOString();
  const nextSlots = { ...current.slots };

  const keys = params.slotKey === 'all' ? VALID_EMOJI_SLOT_KEYS : [params.slotKey];
  for (const key of keys) {
    nextSlots[key] = {
      ...nextSlots[key],
      customEmojiId: null,
      setName: null,
      fileId: null,
      isAnimated: false,
      isVideo: false,
      verifiedByTelegramApi: false,
      lastVerifiedAt: null,
      updatedBy: params.actorLabel || null,
      updatedAt: now,
    };
  }

  return saveEmojiSystemConfig({ ...current, slots: nextSlots }, params.actorUid);
}

export async function updateEmojiSystemMode(params: {
  customEmojiEnabled?: boolean;
  fallbackMode?: 'auto' | 'always_unicode';
  actorUid?: string | null;
}): Promise<EmojiSystemConfig> {
  const current = await loadEmojiSystemConfig(true);
  return saveEmojiSystemConfig(
    {
      ...current,
      customEmojiEnabled:
        typeof params.customEmojiEnabled === 'boolean'
          ? params.customEmojiEnabled
          : current.customEmojiEnabled,
      fallbackMode: params.fallbackMode ?? current.fallbackMode,
    },
    params.actorUid
  );
}

export async function importCustomEmojiPackToSlots(params: {
  setNameOrUrl: string;
  actorLabel?: string | null;
  actorUid?: string | null;
}): Promise<
  | {
      ok: true;
      setTitle: string;
      setName: string;
      stickerType: string;
      totalStickers: number;
      mappedSlots: EmojiSlotKey[];
      importedStickersCount: number;
    }
  | { ok: false; error: string }
> {
  const setName = extractEmojiPackNameFromInput(params.setNameOrUrl);
  if (!setName) {
    return { ok: false, error: 'Provide a valid Telegram emoji/sticker pack shortname or t.me link.' };
  }

  const packRes = await getTelegramStickerSet(setName);
  if (!packRes.ok) {
    return { ok: false, error: packRes.error };
  }

  const pack = packRes.stickerSet;
  const stickers = pack.stickers || [];
  if (stickers.length === 0) {
    return { ok: false, error: `Pack "${pack.name}" has no stickers.` };
  }

  const customEmojis = stickers.filter(
    (s) => s.type === 'custom_emoji' || Boolean(s.custom_emoji_id && /^\d{5,32}$/.test(s.custom_emoji_id))
  );

  if (customEmojis.length > 0) {
    const config = await loadEmojiSystemConfig(true);
    const nextSlots = { ...config.slots };
    const mappedSlots: EmojiSlotKey[] = [];
    const now = new Date().toISOString();

    for (const slotKey of VALID_EMOJI_SLOT_KEYS) {
      const targetFallback = nextSlots[slotKey].fallbackEmoji;
      const exactMatch = customEmojis.find((s) => s.emoji === targetFallback);
      if (exactMatch?.custom_emoji_id) {
        nextSlots[slotKey] = {
          ...nextSlots[slotKey],
          customEmojiId: exactMatch.custom_emoji_id,
          setName: pack.name,
          fileId: exactMatch.file_id,
          isAnimated: Boolean(exactMatch.is_animated),
          isVideo: Boolean(exactMatch.is_video),
          verifiedByTelegramApi: true,
          lastVerifiedAt: now,
          updatedBy: params.actorLabel || null,
          updatedAt: now,
        };
        mappedSlots.push(slotKey);
      }
    }

    if (mappedSlots.length === 0) {
      // Assign up to first N custom emojis in pack sequentially only when pack doesn't share exact fallbacks
      for (let i = 0; i < Math.min(VALID_EMOJI_SLOT_KEYS.length, customEmojis.length); i++) {
        const slotKey = VALID_EMOJI_SLOT_KEYS[i];
        const s = customEmojis[i];
        if (!s.custom_emoji_id) continue;
        nextSlots[slotKey] = {
          ...nextSlots[slotKey],
          fallbackEmoji: s.emoji || nextSlots[slotKey].fallbackEmoji,
          customEmojiId: s.custom_emoji_id,
          setName: pack.name,
          fileId: s.file_id,
          isAnimated: Boolean(s.is_animated),
          isVideo: Boolean(s.is_video),
          verifiedByTelegramApi: true,
          lastVerifiedAt: now,
          updatedBy: params.actorLabel || null,
          updatedAt: now,
        };
        mappedSlots.push(slotKey);
      }
    }

    await saveEmojiSystemConfig({ ...config, slots: nextSlots }, params.actorUid);
    return {
      ok: true,
      setTitle: pack.title,
      setName: pack.name,
      stickerType: pack.sticker_type || 'custom_emoji',
      totalStickers: stickers.length,
      mappedSlots,
      importedStickersCount: customEmojis.length,
    };
  }

  // Regular sticker pack: import up to 10 stickers into sticker_media_registry
  const registry = await loadStickerMediaRegistry(true);
  const nextEntries = { ...registry.entries };
  const now = new Date().toISOString();
  const limit = Math.min(10, stickers.length);
  for (let i = 0; i < limit; i++) {
    const s = stickers[i];
    const key = sanitizeMediaKey(`${pack.name}_${i + 1}`);
    const kind: StickerMediaKind = s.is_animated
      ? 'animated_sticker'
      : s.is_video
      ? 'video_sticker'
      : 'static_sticker';
    nextEntries[key] = {
      mediaKey: key,
      mediaKind: kind,
      fileId: s.file_id,
      emoji: s.emoji || '✨',
      setName: pack.name,
      isAnimated: Boolean(s.is_animated),
      isVideo: Boolean(s.is_video),
      verifiedByTelegramApi: true,
      addedBy: params.actorLabel || null,
      createdAt: nextEntries[key]?.createdAt || now,
      updatedAt: now,
    };
  }
  await saveStickerMediaRegistry({ ...registry, entries: nextEntries }, params.actorUid);
  return {
    ok: true,
    setTitle: pack.title,
    setName: pack.name,
    stickerType: pack.sticker_type || 'regular',
    totalStickers: stickers.length,
    mappedSlots: [],
    importedStickersCount: limit,
  };
}

export async function verifyAndRegisterStickerMedia(params: {
  mediaKey: string;
  mediaKind: StickerMediaKind;
  fileId: string;
  emoji?: string;
  setName?: string | null;
  isAnimated?: boolean;
  isVideo?: boolean;
  actorLabel?: string | null;
  actorUid?: string | null;
}): Promise<{ ok: true; entry: StickerMediaEntry } | { ok: false; error: string }> {
  const cleanKey = sanitizeMediaKey(params.mediaKey);
  if (!cleanKey) {
    return { ok: false, error: 'Media key must contain alphanumeric characters (e.g. rank_trophy).' };
  }

  const fileRes = await verifyTelegramFileId(params.fileId);
  if (!fileRes.ok) {
    return {
      ok: false,
      error: `Telegram getFile verification failed: ${fileRes.error}`,
    };
  }

  const registry = await loadStickerMediaRegistry(true);
  const now = new Date().toISOString();
  const entry: StickerMediaEntry = {
    mediaKey: cleanKey,
    mediaKind: params.mediaKind,
    fileId: fileRes.file.file_id,
    emoji: (params.emoji || '✨').trim().slice(0, 16),
    setName: params.setName?.trim() || null,
    isAnimated: Boolean(params.isAnimated || params.mediaKind === 'animated_sticker'),
    isVideo: Boolean(params.isVideo || params.mediaKind === 'video_sticker'),
    verifiedByTelegramApi: true,
    addedBy: params.actorLabel || null,
    createdAt: registry.entries[cleanKey]?.createdAt || now,
    updatedAt: now,
  };

  await saveStickerMediaRegistry(
    {
      ...registry,
      entries: {
        ...registry.entries,
        [cleanKey]: entry,
      },
    },
    params.actorUid
  );

  return { ok: true, entry };
}

export async function removeStickerMediaEntry(params: {
  mediaKey: string;
  actorUid?: string | null;
}): Promise<{ ok: true; removedKey: string } | { ok: false; error: string }> {
  const cleanKey = sanitizeMediaKey(params.mediaKey);
  const registry = await loadStickerMediaRegistry(true);
  if (!cleanKey || !registry.entries[cleanKey]) {
    return { ok: false, error: `Sticker/animation key "${params.mediaKey}" was not found.` };
  }
  const nextEntries = { ...registry.entries };
  delete nextEntries[cleanKey];
  await saveStickerMediaRegistry({ ...registry, entries: nextEntries }, params.actorUid);
  return { ok: true, removedKey: cleanKey };
}

export async function probeBotCustomEmojiEligibility(
  _chatId?: number | string
): Promise<BotEmojiEligibilityReport> {
  const config = await loadEmojiSystemConfig(true);
  const me = await getVerifiedBotInfo();

  const configuredSlots = VALID_EMOJI_SLOT_KEYS.filter(
    (k) => Boolean(config.slots[k]?.customEmojiId)
  );
  const configuredIds = configuredSlots
    .map((k) => config.slots[k].customEmojiId!)
    .filter(Boolean);

  let telegramApiCheckOk = false;
  let telegramApiCheckError: string | null = null;
  const verifiedSet = new Set<string>();

  if (!me) {
    telegramApiCheckError = 'TELEGRAM_BOT_TOKEN is not connected or getMe failed.';
  } else if (configuredIds.length > 0) {
    const check = await getCustomEmojiStickers(configuredIds);
    if (check.ok) {
      telegramApiCheckOk = true;
      for (const st of check.stickers) {
        if (st.custom_emoji_id) verifiedSet.add(st.custom_emoji_id);
      }
    } else {
      telegramApiCheckError = check.error;
    }
  } else {
    telegramApiCheckOk = true;
  }

  const unverifiedSlots: string[] = [];
  for (const key of configuredSlots) {
    const id = config.slots[key].customEmojiId;
    if (!id || (configuredIds.length > 0 && me && !verifiedSet.has(id))) {
      unverifiedSlots.push(key);
    }
  }

  const verifiedCount =
    me && configuredIds.length > 0
      ? configuredSlots.filter((k) => {
          const id = config.slots[k].customEmojiId;
          return Boolean(id && verifiedSet.has(id));
        }).length
      : configuredSlots.filter((k) => config.slots[k].verifiedByTelegramApi).length;

  const fallbackBlockedCustom =
    typeof config.lastFallbackReason === 'string' &&
    /premium_account_required|custom_emoji|emoji_invalid/i.test(config.lastFallbackReason);

  const eligibleForVerifiedCustomEmojis = Boolean(
    me &&
      config.customEmojiEnabled &&
      config.fallbackMode !== 'always_unicode' &&
      telegramApiCheckOk &&
      verifiedCount > 0 &&
      !fallbackBlockedCustom
  );

  return {
    botConnected: Boolean(me),
    botId: me?.id ?? null,
    botUsername: me?.username ?? null,
    botFirstName: me?.first_name ?? null,
    customEmojiEnabled: config.customEmojiEnabled,
    fallbackMode: config.fallbackMode,
    configuredCustomEmojiCount: configuredSlots.length,
    verifiedCustomEmojiCount: verifiedCount,
    unverifiedSlots,
    telegramApiCheckOk,
    telegramApiCheckError,
    eligibleForVerifiedCustomEmojis,
    lastFallbackReason: config.lastFallbackReason,
    lastFallbackAt: config.lastFallbackAt,
    checkedAt: new Date().toISOString(),
  };
}

/**
 * Resolves collision between PIC WORK BOT photo->sticker conversion (/sticker)
 * and the Admin Real Sticker & Animation Studio (/sticker <subcommand>).
 */
export function isStickerPhotoConversionIntent(
  message: BroadcastCommandMessage,
  rawArgsText: string
): boolean {
  const firstToken = String(rawArgsText || '').trim().split(/\s+/)[0]?.toLowerCase() || '';
  const adminSubcommands = new Set([
    'add',
    'set',
    'send',
    'anim',
    'animation',
    'pack',
    'remove',
    'del',
    'delete',
    'list',
    'status',
    'test',
    'help',
    'panel',
  ]);
  if (firstToken && adminSubcommands.has(firstToken)) {
    return false;
  }

  const hasPhoto = (m?: TelegramMediaPayload): boolean => {
    if (!m) return false;
    if (Array.isArray(m.photo) && m.photo.length > 0) return true;
    if (m.document?.mime_type?.startsWith('image/')) return true;
    if (m.sticker && !m.sticker.is_animated && !m.sticker.is_video) return true;
    return false;
  };

  return hasPhoto(message) || hasPhoto(message.reply_to_message);
}

async function checkAdminAccess(
  userId: number | undefined,
  username?: string
): Promise<{ allowed: boolean; actorUid: string | null; actorLabel: string }> {
  const actor = await getTelegramActorContext(userId, username);
  const label = actor.profile?.email || actor.profile?.displayName || (username ? `@${username}` : String(userId || 'unknown'));
  if (!userId) return { allowed: false, actorUid: null, actorLabel: label };
  if (await isBotOwner(userId, username)) {
    return { allowed: true, actorUid: actor.profile?.uid ?? null, actorLabel: label };
  }
  const auth = await isAuthorizedTelegramAdmin(userId, username);
  return {
    allowed: auth.authorized,
    actorUid: auth.profileUid ?? actor.profile?.uid ?? null,
    actorLabel: label,
  };
}

function formatEligibilityText(report: BotEmojiEligibilityReport): string {
  const botLine = report.botConnected
    ? `<code>@${escapeHtml(report.botUsername || String(report.botId))}</code> (ID <code>${report.botId}</code>)`
    : 'Not Connected (<code>TELEGRAM_BOT_TOKEN</code> unavailable)';

  const eligibilityLabel = !report.botConnected
    ? 'UNVERIFIED — Bot Token Offline (Unicode Fallback Active)'
    : report.eligibleForVerifiedCustomEmojis
    ? 'ELIGIBLE — Verified Custom Emojis Active (Auto Unicode Fallback Ready)'
    : report.fallbackMode === 'always_unicode' || !report.customEmojiEnabled
    ? 'UNICODE MODE — Custom Emojis Paused (Native Unicode Active)'
    : 'UNICODE FALLBACK — No Verified Custom Emoji IDs Active or Restricted by Telegram';

  return formatBotCard({
    theme: 'sticker',
    title: 'Emoji & Custom Emoji Eligibility Status',
    statusBadge: report.eligibleForVerifiedCustomEmojis ? 'CUSTOM+FALLBACK' : 'UNICODE SAFE',
    lines: [
      `<b>Bot Identity:</b> ${botLine}`,
      `<b>Eligibility State:</b> <b>${escapeHtml(eligibilityLabel)}</b>`,
      `<b>Custom Emoji Toggle:</b> ${report.customEmojiEnabled ? 'ENABLED' : 'DISABLED'}`,
      `<b>Fallback Policy:</b> <code>${escapeHtml(report.fallbackMode)}</code>`,
      `<b>Verified Slots:</b> <b>${report.verifiedCustomEmojiCount}</b> / ${VALID_EMOJI_SLOT_KEYS.length} (${report.configuredCustomEmojiCount} configured)`,
      report.unverifiedSlots.length > 0
        ? `<b>Unverified Slots:</b> <code>${escapeHtml(report.unverifiedSlots.join(', '))}</code>`
        : null,
      report.telegramApiCheckError
        ? `<b>Telegram API Note:</b> <code>${escapeHtml(report.telegramApiCheckError)}</code>`
        : '<b>Telegram API Check:</b> Passed (<code>getCustomEmojiStickers</code>)',
      report.lastFallbackReason
        ? `<b>Last Auto-Fallback:</b> <code>${escapeHtml(report.lastFallbackReason)}</code> (${escapeHtml(report.lastFallbackAt || '')})`
        : '<b>Last Auto-Fallback:</b> None recorded',
    ],
    footer: 'Bot never fakes Premium access — unavailable custom emojis automatically revert to Unicode.',
  });
}

function formatEmojiSlotsText(config: EmojiSystemConfig): string {
  const lines = VALID_EMOJI_SLOT_KEYS.map((key) => {
    const slot = config.slots[key];
    const rendered =
      config.customEmojiEnabled &&
      config.fallbackMode !== 'always_unicode' &&
      slot.customEmojiId &&
      slot.verifiedByTelegramApi
        ? `${formatTgCustomEmojiHtml(slot.customEmojiId, slot.fallbackEmoji)} (<code>${escapeHtml(slot.customEmojiId)}</code>)`
        : `${escapeHtml(slot.fallbackEmoji)} <i>(Unicode active)</i>`;
    const badge = slot.verifiedByTelegramApi ? '✅' : '▫️';
    const mediaTag = slot.isAnimated ? ' [TGS]' : slot.isVideo ? ' [WEBM]' : '';
    return `${badge} <b>${escapeHtml(key)}</b> → ${rendered}${mediaTag}${slot.setName ? ` · pack: <code>${escapeHtml(slot.setName)}</code>` : ''}`;
  });

  return formatBotCard({
    theme: 'sticker',
    title: 'Premium Emoji Slot Configuration',
    statusBadge: config.fallbackMode === 'always_unicode' ? 'UNICODE' : 'AUTO FALLBACK',
    lines: [
      ...lines,
      '',
      '<b>Assign Custom Emoji:</b> <code>/emojiset &lt;slot&gt; &lt;custom_emoji_id&gt; [fallback]</code>',
      '<b>Import Pack:</b> <code>/emojiset pack t.me/addemoji/PackName</code>',
      '<b>Clear Slot:</b> <code>/emojiremove &lt;slot|all&gt;</code>',
    ],
    footer: 'Valid slots: crown, trophy, diamond, spark, shield, bolt, star, chart, fire, settings',
  });
}

function buildEmojiPanelKeyboard(config: EmojiSystemConfig): { inline_keyboard: Array<Array<{ text: string; callback_data: string }>> } {
  const modeToggle =
    config.fallbackMode === 'always_unicode'
      ? { text: '✨ Enable Auto Custom Emoji', callback_data: 'emj:mode:auto' }
      : { text: '🔄 Force Unicode Fallback', callback_data: 'emj:mode:unicode' };

  return {
    inline_keyboard: [
      [
        { text: '📡 Eligibility Status', callback_data: 'emj:status' },
        { text: '💎 Emoji Slots', callback_data: 'emj:slots' },
      ],
      [
        { text: '🎭 Stickers & GIFs', callback_data: 'emj:stickers:1' },
        modeToggle,
      ],
      [
        { text: '🔄 Refresh Panel', callback_data: 'emj:menu' },
      ],
    ],
  };
}

function formatStickerRegistryPage(
  registry: StickerMediaRegistry,
  page = 1,
  includeDeleteButtons = true
): {
  text: string;
  replyMarkup: { inline_keyboard: Array<Array<{ text: string; callback_data: string }>> };
} {
  const items = Object.values(registry.entries).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const pageSize = 6;
  const totalPages = Math.max(1, Math.ceil(items.length / pageSize));
  const safePage = Math.max(1, Math.min(totalPages, page));
  const slice = items.slice((safePage - 1) * pageSize, safePage * pageSize);

  const lines: string[] =
    slice.length === 0
      ? [
          'No custom stickers or animations are registered yet.',
          'Reply to a Telegram sticker (static .webp / animated .tgs / video .webm) or GIF/animation with:',
          '<code>/sticker add &lt;key&gt;</code> or <code>/sticker anim &lt;key&gt;</code>',
        ]
      : slice.map((item, idx) => {
          const rankNum = (safePage - 1) * pageSize + idx + 1;
          const kindLabel =
            item.mediaKind === 'animation'
              ? 'GIF/Animation'
              : item.isAnimated
              ? 'Animated (.tgs)'
              : item.isVideo
              ? 'Video (.webm)'
              : 'Static (.webp)';
          return `${rankNum}. ${escapeHtml(item.emoji)} <b>${escapeHtml(item.mediaKey)}</b> — <code>${escapeHtml(kindLabel)}</code>\n    file_id: <code>${escapeHtml(item.fileId.slice(0, 26))}…</code>`;
        });

  const rows: Array<Array<{ text: string; callback_data: string }>> = [];
  for (const item of slice) {
    const row: Array<{ text: string; callback_data: string }> = [
      { text: `${item.emoji} Send ${item.mediaKey}`, callback_data: `emj:send:${item.mediaKey}` },
    ];
    if (includeDeleteButtons) {
      row.push({ text: '🗑 Remove', callback_data: `emj:delsticker:${item.mediaKey}` });
    }
    rows.push(row);
  }

  const navRow: Array<{ text: string; callback_data: string }> = [];
  if (safePage > 1) {
    navRow.push({ text: '◀️ Prev', callback_data: `emj:stickers:${safePage - 1}` });
  }
  navRow.push({ text: '⬅️ Emoji Studio', callback_data: 'emj:menu' });
  if (safePage < totalPages) {
    navRow.push({ text: 'Next ▶️', callback_data: `emj:stickers:${safePage + 1}` });
  }
  rows.push(navRow);

  const text = formatBotCard({
    theme: 'sticker',
    title: `Sticker & Animation Registry (Page ${safePage}/${totalPages})`,
    statusBadge: `${items.length} ITEMS`,
    lines,
    footer: 'Admins can send via /sticker send <key> or tap any Send button above.',
  });

  return { text, replyMarkup: { inline_keyboard: rows } };
}

export async function handleEmojiSystemCommand(params: {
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
  const { command, rawArgsText, args, message } = params;
  const chatId = message.chat.id;
  const fromUser = message.from;
  const fullActorName = [fromUser?.first_name || '', fromUser?.last_name || ''].join(' ').trim();
  const actorName =
    fullActorName ||
    (fromUser?.username ? `@${fromUser.username.replace(/^@/, '')}` : fromUser ? `User ${fromUser.id}` : 'User');

  // Strict admin/owner gate across ALL emoji & sticker admin commands
  const access = await checkAdminAccess(fromUser?.id, fromUser?.username);
  if (!access.allowed) {
    const deniedText = formatBotCard({
      theme: 'security',
      title: 'Admin Permission Required',
      statusBadge: '403 DENIED',
      lines: [
        `Command <code>/${escapeHtml(command)}</code> is restricted to authorized <b>Bot Administrators &amp; Owners</b>.`,
        command === 'sticker'
          ? 'Regular members can convert photos/images into stickers by replying to a photo with <code>/sticker</code>.'
          : 'Normal members continue seeing verified Unicode or configured emojis automatically.',
      ],
    });
    const sent = await sendTelegramMessage({
      chatId,
      text: deniedText,
      parseMode: 'HTML',
      replyToMessageId: message.message_id,
    });
    return {
      handled: true,
      failed: !sent.ok,
      reason: `emoji_admin_denied:${command}`,
      command,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  let replyText = '';
  let replyMarkup: Record<string, unknown> | undefined;

  if (command === 'emoji') {
    const config = await loadEmojiSystemConfig();
    const report = await probeBotCustomEmojiEligibility(chatId);
    replyText = formatBotCard({
      theme: 'sticker',
      title: `KRISH Premium Emoji & Sticker Control`,
      statusBadge: report.eligibleForVerifiedCustomEmojis ? 'CUSTOM READY' : 'UNICODE ACTIVE',
      lines: [
        `Operator: <b>${escapeHtml(actorName)}</b>`,
        `Verified Custom Slots: <b>${report.verifiedCustomEmojiCount}</b> / ${VALID_EMOJI_SLOT_KEYS.length}`,
        `Fallback Mode: <code>${escapeHtml(config.fallbackMode)}</code> (Enabled: <b>${config.customEmojiEnabled ? 'Yes' : 'No'}</b>)`,
        '',
        '<b>Available Admin Commands:</b>',
        '• <code>/emojistatus</code> — Verify Telegram API eligibility & fallback telemetry',
        '• <code>/emojiset &lt;slot&gt; &lt;id&gt; [fallback]</code> — Verify & bind custom emoji',
        '• <code>/emojiset pack &lt;pack_url_or_name&gt;</code> — Import emoji/sticker pack',
        '• <code>/emojilist</code> — View all 10 branding emoji slots',
        '• <code>/emojiremove &lt;slot|all&gt;</code> — Revert slot to native Unicode',
        '• <code>/sticker add|send|anim|remove|list</code> — Real sticker & animation delivery',
        '• <code>/stickerlist</code> — Paginated verified sticker/GIF list',
      ],
      footer: 'Reply to any message containing a custom emoji when running /emojiset <slot> to auto-read its custom_emoji_id.',
    });
    replyMarkup = buildEmojiPanelKeyboard(config);
  } else if (command === 'emojistatus') {
    const report = await probeBotCustomEmojiEligibility(chatId);
    const config = await loadEmojiSystemConfig();
    replyText = formatEligibilityText(report);
    replyMarkup = buildEmojiPanelKeyboard(config);
  } else if (command === 'emojilist') {
    const config = await loadEmojiSystemConfig(true);
    replyText = formatEmojiSlotsText(config);
    replyMarkup = buildEmojiPanelKeyboard(config);
  } else if (command === 'emojiset') {
    const firstArg = (args[0] || '').toLowerCase();
    if (!firstArg) {
      replyText = formatBotCard({
        theme: 'sticker',
        title: 'Usage: /emojiset',
        lines: [
          '1️⃣ <b>By ID:</b> <code>/emojiset trophy 5368324170671202286 🏆</code>',
          '2️⃣ <b>By Reply/Paste:</b> Reply to a custom-emoji message with <code>/emojiset crown</code>',
          '3️⃣ <b>By Pack:</b> <code>/emojiset pack t.me/addemoji/PackName</code>',
          '4️⃣ <b>Fallback Mode:</b> <code>/emojiset mode auto</code> or <code>/emojiset mode unicode</code>',
          `Valid slots: <code>${VALID_EMOJI_SLOT_KEYS.join(', ')}</code>`,
        ],
      });
    } else if (firstArg === 'mode') {
      const modeArg = (args[1] || '').toLowerCase();
      if (modeArg !== 'auto' && modeArg !== 'unicode' && modeArg !== 'off' && modeArg !== 'on') {
        replyText = formatBotCard({
          theme: 'error',
          title: 'Invalid Mode Argument',
          lines: ['Use <code>/emojiset mode auto</code> or <code>/emojiset mode unicode</code>.'],
        });
      } else {
        const nextMode = modeArg === 'unicode' || modeArg === 'off' ? 'always_unicode' : 'auto';
        const saved = await updateEmojiSystemMode({
          customEmojiEnabled: modeArg !== 'off',
          fallbackMode: nextMode,
          actorUid: access.actorUid,
        });
        await writeAuditLog({
          actorUid: access.actorUid,
          action: 'telegram_emoji_mode_updated',
          targetType: 'emoji_system',
          targetId: 'global',
          details: { mode: saved.fallbackMode, enabled: saved.customEmojiEnabled },
        });
        replyText = formatBotCard({
          theme: 'sticker',
          title: 'Emoji Fallback Mode Updated',
          statusBadge: saved.fallbackMode.toUpperCase(),
          lines: [
            `Custom Emoji Engine: <b>${saved.customEmojiEnabled ? 'Enabled' : 'Disabled'}</b>`,
            `Fallback Mode: <code>${escapeHtml(saved.fallbackMode)}</code>`,
          ],
        });
        replyMarkup = buildEmojiPanelKeyboard(saved);
      }
    } else if (firstArg === 'pack') {
      const targetPack = args[1] || '';
      const imported = await importCustomEmojiPackToSlots({
        setNameOrUrl: targetPack,
        actorLabel: access.actorLabel,
        actorUid: access.actorUid,
      });
      if (!imported.ok) {
        replyText = formatBotCard({
          theme: 'error',
          title: 'Emoji/Sticker Pack Import Failed',
          lines: [escapeHtml(imported.error)],
        });
      } else {
        await writeAuditLog({
          actorUid: access.actorUid,
          action: 'telegram_emoji_pack_imported',
          targetType: 'emoji_system',
          targetId: imported.setName,
          details: imported,
        });
        replyText = formatBotCard({
          theme: 'sticker',
          title: `Pack Imported: ${imported.setTitle}`,
          statusBadge: imported.stickerType.toUpperCase(),
          lines: [
            `Set Shortname: <code>${escapeHtml(imported.setName)}</code>`,
            `Pack Type: <code>${escapeHtml(imported.stickerType)}</code> (${imported.totalStickers} stickers)`,
            imported.mappedSlots.length > 0
              ? `Mapped Custom Emoji Slots: <code>${escapeHtml(imported.mappedSlots.join(', '))}</code>`
              : `Imported ${imported.importedStickersCount} stickers into <code>/stickerlist</code>.`,
          ],
        });
      }
    } else if (!isValidEmojiSlotKey(firstArg)) {
      replyText = formatBotCard({
        theme: 'error',
        title: 'Unknown Emoji Slot',
        lines: [
          `Slot <code>${escapeHtml(firstArg)}</code> is not recognized.`,
          `Valid slots: <code>${VALID_EMOJI_SLOT_KEYS.join(', ')}</code>`,
        ],
      });
    } else {
      const slotKey = firstArg;
      const entities = extractCustomEmojiEntitiesFromMessage(message);
      const explicitId = args[1] && /^\d{5,32}$/.test(args[1].trim()) ? args[1].trim() : null;
      const matchedEntity = entities[0];
      const customEmojiId = explicitId || matchedEntity?.customEmojiId || '';
      const fallbackEmoji = explicitId
        ? args[2]?.trim() || matchedEntity?.fallbackEmoji
        : args[1]?.trim() || matchedEntity?.fallbackEmoji;

      if (!customEmojiId) {
        replyText = formatBotCard({
          theme: 'error',
          title: 'Missing Custom Emoji ID',
          lines: [
            `Provide a real numeric Telegram <code>custom_emoji_id</code> or paste/reply to a custom emoji.`,
            `Example: <code>/emojiset ${escapeHtml(slotKey)} 5368324170671202286 ${escapeHtml(DEFAULT_SLOT_META[slotKey].fallbackEmoji)}</code>`,
          ],
        });
      } else {
        const res = await verifyAndSetCustomEmojiSlot({
          slotKey,
          customEmojiId,
          fallbackEmoji,
          actorLabel: access.actorLabel,
          actorUid: access.actorUid,
        });
        if (!res.ok) {
          replyText = formatBotCard({
            theme: 'error',
            title: 'Custom Emoji Verification Failed',
            statusBadge: 'FALLBACK KEPT',
            lines: [
              escapeHtml(res.error),
              `Slot <code>${escapeHtml(slotKey)}</code> keeps native Unicode fallback safely.`,
            ],
          });
        } else {
          await writeAuditLog({
            actorUid: access.actorUid,
            action: 'telegram_custom_emoji_set',
            targetType: 'emoji_slot',
            targetId: slotKey,
            details: {
              customEmojiId: res.slot.customEmojiId,
              fallbackEmoji: res.slot.fallbackEmoji,
              setName: res.slot.setName,
            },
          });
          replyText = formatBotCard({
            theme: 'sticker',
            title: `Custom Emoji Verified for "${slotKey}"`,
            statusBadge: 'TELEGRAM VERIFIED',
            lines: [
              `Preview: ${formatTgCustomEmojiHtml(res.slot.customEmojiId!, res.slot.fallbackEmoji)} (Fallback: ${escapeHtml(res.slot.fallbackEmoji)})`,
              `Custom Emoji ID: <code>${escapeHtml(res.slot.customEmojiId || '')}</code>`,
              res.slot.setName ? `Sticker Set: <code>${escapeHtml(res.slot.setName)}</code>` : null,
              `Format: <code>${res.slot.isAnimated ? 'Animated (.tgs)' : res.slot.isVideo ? 'Video (.webm)' : 'Static (.webp)'}</code>`,
            ],
            footer: 'If Telegram denies custom emojis in any chat, native Unicode fallback applies automatically.',
          });
          replyMarkup = buildEmojiPanelKeyboard(res.config);
        }
      }
    }
  } else if (command === 'emojiremove') {
    const target = (args[0] || '').toLowerCase();
    if (!target || (target !== 'all' && !isValidEmojiSlotKey(target))) {
      replyText = formatBotCard({
        theme: 'error',
        title: 'Usage: /emojiremove <slot|all>',
        lines: [`Valid slots: <code>${VALID_EMOJI_SLOT_KEYS.join(', ')}, all</code>`],
      });
    } else {
      const updated = await clearCustomEmojiSlot({
        slotKey: target === 'all' ? 'all' : target,
        actorLabel: access.actorLabel,
        actorUid: access.actorUid,
      });
      await writeAuditLog({
        actorUid: access.actorUid,
        action: 'telegram_custom_emoji_removed',
        targetType: 'emoji_slot',
        targetId: target,
        details: { target },
      });
      replyText = formatBotCard({
        theme: 'sticker',
        title: target === 'all' ? 'All Custom Emoji Slots Cleared' : `Slot "${target}" Reverted to Unicode`,
        statusBadge: 'UNICODE ACTIVE',
        lines: [
          target === 'all'
            ? 'All 10 slots now render crisp native Telegram Unicode emojis.'
            : `Slot <code>${escapeHtml(target)}</code> now renders <b>${escapeHtml(updated.slots[target].fallbackEmoji)}</b>.`,
        ],
      });
      replyMarkup = buildEmojiPanelKeyboard(updated);
    }
  } else if (command === 'stickerlist') {
    const page = Math.max(1, Number(args[0]) || 1);
    const registry = await loadStickerMediaRegistry(true);
    const view = formatStickerRegistryPage(registry, page, true);
    replyText = view.text;
    replyMarkup = view.replyMarkup;
  } else if (command === 'sticker') {
    const sub = (args[0] || '').toLowerCase();

    if (!sub || sub === 'help' || sub === 'panel') {
      const registry = await loadStickerMediaRegistry();
      replyText = formatBotCard({
        theme: 'sticker',
        title: 'Real Sticker & Animation Delivery System',
        statusBadge: `${Object.keys(registry.entries).length} REGISTERED`,
        lines: [
          '<b>1. Register Sticker (reply to sticker or pass file_id):</b>',
          '<code>/sticker add &lt;key&gt; [emoji_or_file_id]</code>',
          '<b>2. Register GIF / Animation (reply to GIF or pass file_id):</b>',
          '<code>/sticker anim &lt;key&gt; [emoji_or_file_id]</code>',
          '<b>3. Send Sticker or Animation via Telegram Bot API:</b>',
          '<code>/sticker send &lt;key&gt;</code>',
          '<b>4. Import Regular Sticker Pack:</b>',
          '<code>/sticker pack t.me/addstickers/PackName</code>',
          '<b>5. List / Remove:</b>',
          '<code>/stickerlist</code> · <code>/sticker remove &lt;key&gt;</code>',
          '<i>Photo-to-sticker creator remains active when replying to any photo with bare /sticker.</i>',
        ],
      });
    } else if (sub === 'list') {
      const page = Math.max(1, Number(args[1]) || 1);
      const registry = await loadStickerMediaRegistry(true);
      const view = formatStickerRegistryPage(registry, page, true);
      replyText = view.text;
      replyMarkup = view.replyMarkup;
    } else if (sub === 'status') {
      const registry = await loadStickerMediaRegistry(true);
      const all = Object.values(registry.entries);
      const animCount = all.filter((e) => e.mediaKind === 'animation').length;
      const tgsCount = all.filter((e) => e.isAnimated).length;
      const webmCount = all.filter((e) => e.isVideo).length;
      replyText = formatBotCard({
        theme: 'sticker',
        title: 'Sticker & Animation System Status',
        lines: [
          `Total Verified Media Items: <b>${all.length}</b>`,
          `Static Stickers (.webp): <b>${all.length - animCount - tgsCount - webmCount}</b>`,
          `Animated Stickers (.tgs): <b>${tgsCount}</b>`,
          `Video Stickers (.webm): <b>${webmCount}</b>`,
          `Animations / GIFs: <b>${animCount}</b>`,
        ],
      });
    } else if (sub === 'add' || sub === 'set' || sub === 'anim' || sub === 'animation') {
      const key = sanitizeMediaKey(args[1] || '');
      const replySticker = message.reply_to_message?.sticker;
      const replyAnim = message.reply_to_message?.animation || message.reply_to_message?.document;
      const explicitFileId =
        args[2] && args[2].trim().length >= 8 ? args[2].trim() : undefined;

      const isAnimCmd = sub === 'anim' || sub === 'animation';
      const fileId = explicitFileId || (isAnimCmd ? replyAnim?.file_id : replySticker?.file_id || replyAnim?.file_id);

      if (!key || !fileId) {
        replyText = formatBotCard({
          theme: 'error',
          title: 'Sticker/Animation Registration Usage',
          lines: [
            `Reply to a Telegram ${isAnimCmd ? 'GIF/animation' : 'sticker (.webp/.tgs/.webm)'} with <code>/sticker ${escapeHtml(sub)} my_key</code>`,
            `Or pass an explicit Telegram file_id: <code>/sticker ${escapeHtml(sub)} my_key &lt;file_id&gt;</code>`,
          ],
        });
      } else {
        const detectedKind: StickerMediaKind =
          isAnimCmd || (!replySticker && Boolean(replyAnim))
            ? 'animation'
            : replySticker?.is_animated
            ? 'animated_sticker'
            : replySticker?.is_video
            ? 'video_sticker'
            : 'static_sticker';

        const saved = await verifyAndRegisterStickerMedia({
          mediaKey: key,
          mediaKind: detectedKind,
          fileId,
          emoji: replySticker?.emoji || (args[2] && args[2].length <= 8 ? args[2] : '✨'),
          setName: replySticker?.set_name || null,
          isAnimated: replySticker?.is_animated,
          isVideo: replySticker?.is_video,
          actorLabel: access.actorLabel,
          actorUid: access.actorUid,
        });

        if (!saved.ok) {
          replyText = formatBotCard({
            theme: 'error',
            title: 'Telegram file_id Verification Failed',
            lines: [escapeHtml(saved.error)],
          });
        } else {
          await writeAuditLog({
            actorUid: access.actorUid,
            action: 'telegram_sticker_media_registered',
            targetType: 'sticker_media',
            targetId: saved.entry.mediaKey,
            details: { mediaKind: saved.entry.mediaKind, fileId: saved.entry.fileId },
          });
          replyText = formatBotCard({
            theme: 'sticker',
            title: `Media Registered: "${saved.entry.mediaKey}"`,
            statusBadge: saved.entry.mediaKind.toUpperCase(),
            lines: [
              `Emoji Tag: ${escapeHtml(saved.entry.emoji)}`,
              `Verified file_id: <code>${escapeHtml(saved.entry.fileId)}</code>`,
              saved.entry.setName ? `Sticker Set: <code>${escapeHtml(saved.entry.setName)}</code>` : null,
              `Deliver anytime via <code>/sticker send ${escapeHtml(saved.entry.mediaKey)}</code>`,
            ],
          });
          replyMarkup = {
            inline_keyboard: [
              [{ text: `🚀 Test Send "${saved.entry.mediaKey}"`, callback_data: `emj:send:${saved.entry.mediaKey}` }],
            ],
          };
        }
      }
    } else if (sub === 'pack') {
      const targetPack = args[1] || '';
      const imported = await importCustomEmojiPackToSlots({
        setNameOrUrl: targetPack,
        actorLabel: access.actorLabel,
        actorUid: access.actorUid,
      });
      replyText = !imported.ok
        ? formatBotCard({
            theme: 'error',
            title: 'Pack Import Failed',
            lines: [escapeHtml(imported.error)],
          })
        : formatBotCard({
            theme: 'sticker',
            title: `Pack Imported: ${imported.setTitle}`,
            statusBadge: imported.stickerType.toUpperCase(),
            lines: [
              `Pack: <code>${escapeHtml(imported.setName)}</code>`,
              `Items Processed: <b>${imported.importedStickersCount}</b> / ${imported.totalStickers}`,
              imported.mappedSlots.length > 0
                ? `Mapped Emoji Slots: <code>${escapeHtml(imported.mappedSlots.join(', '))}</code>`
                : 'Saved stickers are ready in <code>/stickerlist</code>.',
            ],
          });
    } else if (sub === 'remove' || sub === 'del' || sub === 'delete') {
      const key = args[1] || '';
      const removed = await removeStickerMediaEntry({ mediaKey: key, actorUid: access.actorUid });
      if (!removed.ok) {
        replyText = formatBotCard({
          theme: 'error',
          title: 'Remove Failed',
          lines: [escapeHtml(removed.error)],
        });
      } else {
        await writeAuditLog({
          actorUid: access.actorUid,
          action: 'telegram_sticker_media_removed',
          targetType: 'sticker_media',
          targetId: removed.removedKey,
          details: {},
        });
        replyText = formatBotCard({
          theme: 'sticker',
          title: `Removed Media "${removed.removedKey}"`,
          lines: ['Entry deleted from the verified sticker/animation registry.'],
        });
      }
    } else if (sub === 'send' || sub === 'test') {
      const key = sanitizeMediaKey(args[1] || '');
      const registry = await loadStickerMediaRegistry(true);
      const entry = key ? registry.entries[key] : undefined;
      if (!entry) {
        replyText = formatBotCard({
          theme: 'error',
          title: 'Sticker/Animation Key Not Found',
          lines: [
            `No registered media matches <code>${escapeHtml(args[1] || '')}</code>.`,
            'Run <code>/stickerlist</code> to inspect registered keys.',
          ],
        });
      } else {
        const delivery =
          entry.mediaKind === 'animation'
            ? await sendTelegramAnimation({
                chatId,
                animationUrlOrFileId: entry.fileId,
                caption: formatBotCard({
                  theme: 'sticker',
                  title: `Animation: ${entry.mediaKey}`,
                  lines: [`Delivered via real Telegram <code>sendAnimation</code>.`],
                }),
                parseMode: 'HTML',
                replyToMessageId: message.message_id,
              })
            : await sendTelegramSticker({
                chatId,
                stickerUrlOrFileId: entry.fileId,
                emoji: entry.emoji,
                replyToMessageId: message.message_id,
              });

        if (delivery.ok) {
          return {
            handled: true,
            failed: false,
            reason: `sticker_media_sent:${entry.mediaKey}`,
            command,
            replyMessageId: delivery.messageId,
          };
        }
        replyText = formatBotCard({
          theme: 'error',
          title: 'Media Delivery Failed',
          lines: [
            `Telegram API error: <code>${escapeHtml(delivery.error)}</code>`,
            'Verify that the file_id belongs to this bot and is not expired.',
          ],
        });
      }
    } else {
      replyText = formatBotCard({
        theme: 'error',
        title: 'Unknown /sticker Subcommand',
        lines: [
          `Unrecognized option <code>${escapeHtml(sub)}</code>.`,
          'Use <code>add</code>, <code>anim</code>, <code>send</code>, <code>pack</code>, <code>remove</code>, <code>list</code>, or reply to a photo with bare <code>/sticker</code>.',
        ],
      });
    }
  } else {
    return { handled: false, reason: 'not_emoji_command', command };
  }

  const sent = await sendTelegramMessage({
    chatId,
    text: replyText,
    parseMode: 'HTML',
    replyMarkup,
    replyToMessageId: message.message_id,
  });

  return {
    handled: true,
    failed: !sent.ok,
    reason: sent.ok ? `emoji_cmd_ok:${command}` : `emoji_cmd_failed:${command}`,
    command,
    replyMessageId: sent.ok ? sent.messageId : undefined,
  };
}

export function isEmojiSystemCallbackData(data: string): boolean {
  return data.startsWith('emj:');
}

export async function handleEmojiSystemCallbackQuery(
  callback: TelegramCallbackQuery
): Promise<{ handled: boolean; failed?: boolean; reason: string }> {
  const data = callback.data || '';
  if (!isEmojiSystemCallbackData(data)) {
    return { handled: false, reason: 'not_emoji_callback' };
  }

  const chatId = callback.message?.chat.id;
  const messageId = callback.message?.message_id;
  const access = await checkAdminAccess(callback.from.id, callback.from.username);
  if (!access.allowed) {
    await answerTelegramCallbackQuery(
      callback.id,
      '🔒 Only authorized Bot Administrators can manage emojis & stickers.',
      true
    );
    return { handled: true, reason: 'emoji_cb_denied' };
  }

  if (!chatId || !messageId) {
    await answerTelegramCallbackQuery(callback.id, 'Invalid message context.', true);
    return { handled: true, reason: 'emoji_cb_missing_context' };
  }

  const parts = data.split(':');
  const action = parts[1];

  try {
    if (action === 'menu') {
      const config = await loadEmojiSystemConfig(true);
      const report = await probeBotCustomEmojiEligibility(chatId);
      const text = formatBotCard({
        theme: 'sticker',
        title: 'KRISH Premium Emoji & Sticker Control',
        statusBadge: report.eligibleForVerifiedCustomEmojis ? 'CUSTOM READY' : 'UNICODE ACTIVE',
        lines: [
          `Verified Custom Slots: <b>${report.verifiedCustomEmojiCount}</b> / ${VALID_EMOJI_SLOT_KEYS.length}`,
          `Fallback Mode: <code>${escapeHtml(config.fallbackMode)}</code> (Enabled: <b>${config.customEmojiEnabled ? 'Yes' : 'No'}</b>)`,
          `Bot: ${report.botConnected ? `@${escapeHtml(report.botUsername || String(report.botId))}` : 'Offline / Token Unset'}`,
          'Use <code>/emojiset</code>, <code>/emojistatus</code>, <code>/sticker</code>, or buttons below.',
        ],
      });
      await editTelegramMessageText({
        chatId,
        messageId,
        text,
        parseMode: 'HTML',
        replyMarkup: buildEmojiPanelKeyboard(config),
      });
      await answerTelegramCallbackQuery(callback.id, 'Refreshed');
      return { handled: true, reason: 'emj_menu' };
    }

    if (action === 'status') {
      const report = await probeBotCustomEmojiEligibility(chatId);
      const config = await loadEmojiSystemConfig();
      await editTelegramMessageText({
        chatId,
        messageId,
        text: formatEligibilityText(report),
        parseMode: 'HTML',
        replyMarkup: buildEmojiPanelKeyboard(config),
      });
      await answerTelegramCallbackQuery(callback.id, 'Eligibility checked');
      return { handled: true, reason: 'emj_status' };
    }

    if (action === 'slots') {
      const config = await loadEmojiSystemConfig(true);
      await editTelegramMessageText({
        chatId,
        messageId,
        text: formatEmojiSlotsText(config),
        parseMode: 'HTML',
        replyMarkup: buildEmojiPanelKeyboard(config),
      });
      await answerTelegramCallbackQuery(callback.id, 'Slots loaded');
      return { handled: true, reason: 'emj_slots' };
    }

    if (action === 'mode') {
      const nextMode = parts[2] === 'unicode' ? 'always_unicode' : 'auto';
      const saved = await updateEmojiSystemMode({
        customEmojiEnabled: true,
        fallbackMode: nextMode,
        actorUid: access.actorUid,
      });
      const report = await probeBotCustomEmojiEligibility(chatId);
      await editTelegramMessageText({
        chatId,
        messageId,
        text: formatEligibilityText(report),
        parseMode: 'HTML',
        replyMarkup: buildEmojiPanelKeyboard(saved),
      });
      await answerTelegramCallbackQuery(
        callback.id,
        nextMode === 'always_unicode' ? 'Switched to Unicode fallback' : 'Auto Custom Emoji enabled'
      );
      return { handled: true, reason: `emj_mode:${nextMode}` };
    }

    if (action === 'stickers') {
      const page = Math.max(1, Number(parts[2]) || 1);
      const registry = await loadStickerMediaRegistry(true);
      const view = formatStickerRegistryPage(registry, page, true);
      await editTelegramMessageText({
        chatId,
        messageId,
        text: view.text,
        parseMode: 'HTML',
        replyMarkup: view.replyMarkup,
      });
      await answerTelegramCallbackQuery(callback.id, `Stickers · Page ${page}`);
      return { handled: true, reason: `emj_stickers:${page}` };
    }

    if (action === 'send') {
      const key = sanitizeMediaKey(parts[2] || '');
      const registry = await loadStickerMediaRegistry(true);
      const entry = registry.entries[key];
      if (!entry) {
        await answerTelegramCallbackQuery(callback.id, 'Sticker/animation not found.', true);
        return { handled: true, reason: 'emj_send_missing' };
      }
      const delivery =
        entry.mediaKind === 'animation'
          ? await sendTelegramAnimation({
              chatId,
              animationUrlOrFileId: entry.fileId,
              caption: `✨ <b>${escapeHtml(entry.mediaKey)}</b>`,
              parseMode: 'HTML',
            })
          : await sendTelegramSticker({
              chatId,
              stickerUrlOrFileId: entry.fileId,
              emoji: entry.emoji,
            });
      if (!delivery.ok) {
        await answerTelegramCallbackQuery(callback.id, delivery.error.slice(0, 180), true);
        return { handled: true, failed: true, reason: 'emj_send_failed' };
      }
      await answerTelegramCallbackQuery(callback.id, `Sent "${entry.mediaKey}"`);
      return { handled: true, reason: `emj_sent:${entry.mediaKey}` };
    }

    if (action === 'delsticker') {
      const key = parts[2] || '';
      const res = await removeStickerMediaEntry({ mediaKey: key, actorUid: access.actorUid });
      if (!res.ok) {
        await answerTelegramCallbackQuery(callback.id, res.error.slice(0, 180), true);
        return { handled: true, reason: 'emj_del_missing' };
      }
      const registry = await loadStickerMediaRegistry(true);
      const view = formatStickerRegistryPage(registry, 1, true);
      await editTelegramMessageText({
        chatId,
        messageId,
        text: view.text,
        parseMode: 'HTML',
        replyMarkup: view.replyMarkup,
      });
      await answerTelegramCallbackQuery(callback.id, `Removed "${res.removedKey}"`);
      return { handled: true, reason: `emj_deleted:${res.removedKey}` };
    }
  } catch (err) {
    console.error('[EmojiSystem] Callback error:', err);
    await answerTelegramCallbackQuery(callback.id, 'Action failed. Try again.', true);
    return { handled: true, failed: true, reason: 'emj_cb_error' };
  }

  await answerTelegramCallbackQuery(callback.id);
  return { handled: false, reason: 'emj_cb_unhandled' };
}
