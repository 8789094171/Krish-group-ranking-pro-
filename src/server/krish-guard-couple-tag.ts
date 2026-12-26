/**
 * KRISH GROUP RANKING PRO — Security Guard, Edit Protection, User Stats, Couple & Tag Extensions
 *
 * Implements:
 * - Edit Protection (auto-deletes edited messages adding links, swear words, decorative fonts, etc.)
 * - Security Guard (/protect on|off|status, /nolinks, /noswear, /nofont, /channelprotect)
 * - User Tools (/user_stats)
 * - Couple System (/couple 24h temp, /pcouple permanent w/ confirm, /breakup, /mycouple, /profile, /flirt)
 * - Tag System (/call, /call admin, /call-admin, /call_admin, /utag, /aitag, /atag, /speed, @all)
 *
 * Persisted in PostgreSQL (systemSettings, groupSettings, groupMembers, groupUserStats, tgUserProfiles).
 * Group admins, owners, and approved users are always exempt from auto-moderation.
 */

import crypto from 'crypto';
import { and, desc, eq, ilike } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  groupMembers,
  groupSettings,
  groupUserStats,
  groups,
  systemSettings,
  tgUserProfiles,
} from '../db/schema.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import { formatBotCard } from './bot-reply-formatter.ts';
import { isAuthorizedTelegramAdmin } from './broadcast.ts';
import type {
  BroadcastCommandMessage as TelegramMessage,
  TelegramCallbackQuery,
} from './broadcast-commands.ts';
import { isUserApprovedInGroup } from './group-approval-system.ts';
import { isBotOwner } from './group-removal-system.ts';
import { containsBlockedLink } from './group-management.ts';
import { getOrCreateGroupSettings } from './platform.ts';
import {
  answerTelegramCallbackQuery,
  deleteTelegramMessage,
  editTelegramMessageText,
  getTelegramChatAdministrators,
  getTelegramChatInfo,
  isTelegramChatAdministrator,
  restrictTelegramChatMember,
  sendTelegramMessage,
  verifyTelegramForceSubTarget,
} from './telegram.ts';

// ============================================================
// COMMAND SET
// ============================================================

export const GUARD_COUPLE_TAG_COMMANDS = new Set<string>([
  // Security Guard & Edit Protection
  'protect',
  'nolinks',
  'noswear',
  'nofont',
  'noabuse',
  'nohashtag',
  'nobotpromo',
  'nophone',
  'noforward',
  'longmode',
  'nomedia',
  'biolink',
  'channelprotect',
  // User Tools
  'user_stats',
  // Couple System
  'couple',
  'pcouple',
  'breakup',
  'mycouple',
  'profile',
  'flirt',
  // Tag System
  'call',
  'call-admin',
  'call_admin',
  'utag',
  'aitag',
  'atag',
  'speed',
]);

// ============================================================
// SECURITY GUARD CONFIG
// ============================================================

export type MediaFilterType = 'photos' | 'videos' | 'stickers' | 'gifs' | 'docs' | 'voice';
export const ALL_MEDIA_FILTER_TYPES: MediaFilterType[] = [
  'photos',
  'videos',
  'stickers',
  'gifs',
  'docs',
  'voice',
];

export interface SecurityGuardConfig {
  enabled: boolean;
  antiCheater: boolean;
  abuse: boolean;
  approvals: boolean;
  msgDelete: boolean;
  bioMode: boolean;
  editProtect: boolean;
  noLinks: boolean;
  noSwear: boolean;
  noFont: boolean;
  longMode: boolean;
  maxMessageLength: number;
  media: boolean;
  blockedMediaTypes: Record<MediaFilterType, boolean>;
  botPromo: boolean;
  forward: boolean;
  hashtags: boolean;
  maxHashtags: number;
  phone: boolean;
  autoMuteOn3Warns: boolean;
  customSwearWords: string[];
}

export const DEFAULT_BLOCKED_MEDIA_TYPES: Record<MediaFilterType, boolean> = {
  photos: false,
  videos: false,
  stickers: false,
  gifs: false,
  docs: false,
  voice: false,
};

export const DEFAULT_GUARD_CONFIG: SecurityGuardConfig = {
  enabled: false,
  antiCheater: false,
  abuse: false,
  approvals: false,
  msgDelete: false,
  bioMode: false,
  editProtect: true, // Auto-active alongside /nolinks or /noswear or /nofont
  noLinks: false,
  noSwear: false,
  noFont: false,
  longMode: false,
  maxMessageLength: 500,
  media: false,
  blockedMediaTypes: { ...DEFAULT_BLOCKED_MEDIA_TYPES },
  botPromo: false,
  forward: false,
  hashtags: false,
  maxHashtags: 4,
  phone: false,
  autoMuteOn3Warns: true,
  customSwearWords: [],
};

const DEFAULT_SWEAR_WORDS = [
  'fuck', 'fucking', 'fucker', 'shit', 'bitch', 'asshole', 'bastard', 'dick', 'pussy',
  'madarchod', 'behenchod', 'bhenchod', 'chutiya', 'bsdk', 'bhosdike', 'harami',
  'gandu', 'randi', 'kamina', 'mc', 'bc', 'lodu', 'lavda', 'chut', 'gaand',
];

// Detects decorative Unicode alphabets: Mathematical Bold/Italic/Script/Fraktur/Sans/Mono & Small Caps
const DECORATIVE_FONT_REGEX =
  /[\u{1D400}-\u{1D7FF}\u{1F100}-\u{1F1FF}\u{2460}-\u{24FF}\u{FF21}-\u{FF3A}\u{FF41}-\u{FF5A}ᴀʙᴄᴅᴇꜰɢʜɪᴊᴋʟᴍɴᴏᴘǫʀꜱᴛᴜᴠᴡxʏᴢꜱєυꝛᴧησᴘꝰ]/u;

// Matches phone candidates like +91 9876543210, 98765-43210, (098) 765-4321, +1-800-555-0199
const PHONE_CANDIDATE_REGEX =
  /(?<!\d)(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{2,5}\)|\d{2,5})(?:[\s.-]?\d{2,6}){1,3}(?!\d)/g;

const BOT_PROMO_REGEX =
  /(?:@[a-z0-9_]{3,}bot\b|t\.me\/[a-z0-9_]{3,}bot\b|t\.me\/\+[a-z0-9_-]+|\b(?:join\s+(?:my|our)\s+(?:channel|group)|dm\s+(?:for|me\s+for)\s+promo|paid\s+promo|free\s+promo|sub4sub|promote\s+(?:my|our)|channel\s+link\s+in\s+bio)\b)/i;
const HASHTAG_ANY_REGEX = /#[a-zA-Z0-9_\u0900-\u097F]+/;
const BIO_LINK_REGEX =
  /(?:https?:\/\/|www\.|t\.me\/|telegram\.me\/|bit\.ly\/|@[a-z0-9_]{4,}\b|\b[a-z0-9-]+\.(?:com|in|net|org|io|me|co|xyz|info|link|gg|ly|shop|store|online)\b)/i;

// Short-lived cache for Telegram getChat(userId) bio lookups (prevents API flooding)
const bioCache = new Map<string, { bio: string; expiresAt: number }>();
const BIO_CACHE_TTL_MS = 5 * 60_000;

export function containsPhoneNumber(text: string): boolean {
  if (!text) return false;
  PHONE_CANDIDATE_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = PHONE_CANDIDATE_REGEX.exec(text)) !== null) {
    const candidate = match[0];
    const digitsOnly = candidate.replace(/\D/g, '');
    if (digitsOnly.length >= 10 && digitsOnly.length <= 15) {
      return true;
    }
  }
  return false;
}

export async function userHasLinkInBio(userId: number): Promise<boolean> {
  const key = String(userId);
  const now = Date.now();
  const cached = bioCache.get(key);
  let bio = '';
  if (cached && cached.expiresAt > now) {
    bio = cached.bio;
  } else {
    const info = await getTelegramChatInfo(userId).catch(() => null);
    bio = info && info.ok && typeof info.chat.bio === 'string' ? info.chat.bio : '';
    if (bioCache.size > 5000) {
      const oldestKey = bioCache.keys().next().value;
      if (oldestKey) bioCache.delete(oldestKey);
    }
    bioCache.set(key, { bio, expiresAt: now + BIO_CACHE_TTL_MS });
  }
  if (!bio) return false;
  return containsBlockedLink(bio) || BIO_LINK_REGEX.test(bio);
}

export function containsDecorativeFont(text: string): boolean {
  if (!text) return false;
  return DECORATIVE_FONT_REGEX.test(text);
}

export function containsSwearWord(text: string, customWords: string[] = []): boolean {
  if (!text) return false;
  const lower = text.toLowerCase();
  const list = [...DEFAULT_SWEAR_WORDS, ...customWords.map((w) => w.toLowerCase().trim()).filter(Boolean)];
  for (const word of list) {
    if (!word) continue;
    const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, 'i');
    if (re.test(lower)) return true;
  }
  return false;
}

// ============================================================
// POSTGRESQL HELPERS (systemSettings)
// ============================================================

async function readSetting<T>(key: string, fallback: T): Promise<T> {
  const [row] = await db
    .select()
    .from(systemSettings)
    .where(eq(systemSettings.settingKey, key))
    .limit(1);
  if (!row || row.settingValue === undefined || row.settingValue === null) return fallback;
  return row.settingValue as T;
}

async function writeSetting(key: string, value: unknown): Promise<void> {
  if (value === null || value === undefined) {
    await db.delete(systemSettings).where(eq(systemSettings.settingKey, key));
    return;
  }
  const now = new Date();
  await db
    .insert(systemSettings)
    .values({ settingKey: key, settingValue: value, updatedAt: now })
    .onConflictDoUpdate({
      target: systemSettings.settingKey,
      set: { settingValue: value, updatedAt: now },
    });
}

export async function getSecurityGuardConfig(chatId: string | number): Promise<SecurityGuardConfig> {
  const saved = await readSetting<Partial<SecurityGuardConfig> | null>(`secguard:${chatId}`, null);
  return {
    ...DEFAULT_GUARD_CONFIG,
    ...(saved || {}),
    blockedMediaTypes: {
      ...DEFAULT_BLOCKED_MEDIA_TYPES,
      ...(saved?.blockedMediaTypes || {}),
    },
  };
}

export async function saveSecurityGuardConfig(
  chatId: string | number,
  patch: Partial<SecurityGuardConfig>
): Promise<SecurityGuardConfig> {
  const current = await getSecurityGuardConfig(chatId);
  const next: SecurityGuardConfig = {
    ...current,
    ...patch,
    blockedMediaTypes: patch.blockedMediaTypes
      ? { ...current.blockedMediaTypes, ...patch.blockedMediaTypes }
      : current.blockedMediaTypes,
  };
  await writeSetting(`secguard:${chatId}`, next);
  return next;
}

async function isGroupAdminOrOwner(params: {
  chatId: string | number;
  userId?: number;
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
  if (!params.userId) return false;
  if (await isBotOwner(params.userId, params.username).catch(() => false)) return true;
  const plat = await isAuthorizedTelegramAdmin(String(params.userId), params.username).catch(() => ({
    authorized: false,
  }));
  if (plat.authorized) return true;
  const tg = await isTelegramChatAdministrator(params.chatId, params.userId).catch(() => ({
    isAdmin: false,
  }));
  return tg.isAdmin;
}

async function isExemptUser(params: {
  groupId: number;
  chatId: string;
  userId?: number;
  username?: string;
  senderChatId?: number | string;
}): Promise<boolean> {
  if (await isGroupAdminOrOwner(params)) return true;
  if (!params.userId) return false;
  return await isUserApprovedInGroup(params.chatId, params.userId);
}

// ============================================================
// EDIT & INCOMING MESSAGE ENFORCEMENT
// ============================================================

export interface GuardCheckResult {
  blocked: boolean;
  reason?: string;
  rule?: string;
}

export async function evaluateSecurityGuardMessage(params: {
  group: typeof groups.$inferSelect;
  chatId: string;
  messageId: number;
  fromUser: { id: number; is_bot?: boolean; first_name?: string; username?: string };
  senderChatId?: number | string;
  text: string;
  isEdited?: boolean;
  hasForward?: boolean;
  hasMedia?: boolean;
  mediaTypes?: MediaFilterType[];
}): Promise<GuardCheckResult> {
  if (!params.fromUser || params.fromUser.is_bot) return { blocked: false };
  const cfg = await getSecurityGuardConfig(params.chatId);

  const anyMediaBlocked =
    cfg.media || ALL_MEDIA_FILTER_TYPES.some((t) => Boolean(cfg.blockedMediaTypes?.[t]));

  const anyFilterActive =
    cfg.enabled ||
    cfg.noLinks ||
    cfg.noSwear ||
    cfg.abuse ||
    cfg.noFont ||
    cfg.hashtags ||
    cfg.botPromo ||
    cfg.forward ||
    cfg.phone ||
    cfg.longMode ||
    anyMediaBlocked ||
    cfg.bioMode;

  if (!anyFilterActive) return { blocked: false };
  if (params.isEdited && !cfg.editProtect && !anyFilterActive) return { blocked: false };

  const text = params.text || '';
  let violatedRule: string | null = null;
  let violatedLabel = '';

  if (cfg.noLinks && containsBlockedLink(text)) {
    violatedRule = params.isEdited ? 'edit_protect_link' : 'nolinks';
    violatedLabel = params.isEdited ? 'Edited message added a link' : 'Unauthorized link blocked';
  } else if ((cfg.noSwear || cfg.abuse) && containsSwearWord(text, cfg.customSwearWords)) {
    violatedRule = params.isEdited ? 'edit_protect_swear' : cfg.abuse ? 'noabuse' : 'noswear';
    violatedLabel = params.isEdited ? 'Edited message added abuse/swear word' : 'Abuse/swear word blocked';
  } else if (cfg.noFont && containsDecorativeFont(text)) {
    violatedRule = params.isEdited ? 'edit_protect_font' : 'nofont';
    violatedLabel = params.isEdited ? 'Edited message used decorative font' : 'Decorative font blocked';
  } else if (cfg.hashtags && HASHTAG_ANY_REGEX.test(text)) {
    violatedRule = params.isEdited ? 'edit_protect_hashtag' : 'nohashtag';
    violatedLabel = params.isEdited ? 'Edited message added a #hashtag' : '#Hashtags are not allowed in this group';
  } else if (cfg.botPromo && BOT_PROMO_REGEX.test(text)) {
    violatedRule = params.isEdited ? 'edit_protect_botpromo' : 'nobotpromo';
    violatedLabel = params.isEdited ? 'Edited message added bot/promo spam' : 'Bot or channel promotion blocked';
  } else if (cfg.phone && containsPhoneNumber(text)) {
    violatedRule = params.isEdited ? 'edit_protect_phone' : 'nophone';
    violatedLabel = params.isEdited ? 'Edited message added a phone number' : 'Phone numbers are not allowed in this group';
  } else if (!params.isEdited && cfg.forward && params.hasForward) {
    violatedRule = 'noforward';
    violatedLabel = 'Forwarded messages are blocked in this group';
  } else if (cfg.longMode && text.length > (cfg.maxMessageLength || 500)) {
    violatedRule = params.isEdited ? 'edit_protect_longmode' : 'longmode';
    violatedLabel = `Message exceeds ${cfg.maxMessageLength || 500} character limit`;
  } else if (!params.isEdited && anyMediaBlocked && params.hasMedia) {
    const matchedTypes = (params.mediaTypes || []).filter((t) => cfg.blockedMediaTypes?.[t]);
    if (cfg.media || matchedTypes.length > 0) {
      violatedRule = 'nomedia';
      violatedLabel =
        matchedTypes.length > 0
          ? `Blocked media type: ${matchedTypes.join(', ')}`
          : 'Restricted media blocked';
    }
  }

  // Fast exemption check BEFORE calling Telegram getChat for BioLink Guard
  if (!violatedRule && cfg.bioMode && !params.isEdited) {
    const exemptPre = await isExemptUser({
      groupId: params.group.id,
      chatId: params.chatId,
      userId: params.fromUser.id,
      username: params.fromUser.username,
      senderChatId: params.senderChatId,
    });
    if (exemptPre) return { blocked: false };
    const hasBioLink = await userHasLinkInBio(params.fromUser.id);
    if (hasBioLink) {
      violatedRule = 'biolink';
      violatedLabel = 'Your Telegram bio contains a URL/link';
    }
  }

  if (!violatedRule) return { blocked: false };

  if (violatedRule !== 'biolink') {
    const exempt = await isExemptUser({
      groupId: params.group.id,
      chatId: params.chatId,
      userId: params.fromUser.id,
      username: params.fromUser.username,
      senderChatId: params.senderChatId,
    });
    if (exempt) return { blocked: false };
  }

  // Delete offending message
  if (params.messageId) {
    await deleteTelegramMessage({ chatId: params.chatId, messageId: params.messageId }).catch(() => {});
  }

  // Auto-delete 8s warning notice for #hashtag, phone number & BioLink Guard violations
  const autoWarnText =
    !params.isEdited && violatedRule === 'nohashtag'
      ? `#️⃣ <b>${escapeHtml(params.fromUser.first_name || 'Member')}</b>, hashtags are blocked in this group.`
      : !params.isEdited && violatedRule === 'nophone'
        ? `📞 <b>${escapeHtml(params.fromUser.first_name || 'Member')}</b>, phone numbers are blocked in this group to protect member privacy.`
        : !params.isEdited && violatedRule === 'biolink'
          ? `🛡️ <b>BioLink Guard:</b> <b>${escapeHtml(params.fromUser.first_name || 'Member')}</b>, please remove the URL/link from your Telegram bio to send messages in this group.`
          : null;

  if (autoWarnText) {
    const warnSent = await sendTelegramMessage({
      chatId: params.chatId,
      parseMode: 'HTML',
      text: autoWarnText,
    }).catch(() => null);
    if (warnSent && warnSent.ok && warnSent.messageId) {
      const mid = warnSent.messageId;
      setTimeout(() => {
        deleteTelegramMessage({ chatId: params.chatId, messageId: mid }).catch(() => {});
      }, 8000);
    }
  }

  // Track Security Guard warns and auto-mute on 3 warns
  if (cfg.autoMuteOn3Warns && !params.isEdited) {
    const warnKey = `sg_warns:${params.chatId}:${params.fromUser.id}`;
    const warns = (await readSetting<number>(warnKey, 0)) + 1;
    if (warns >= 3) {
      await writeSetting(warnKey, 0);
      await restrictTelegramChatMember({
        chatId: params.chatId,
        userId: params.fromUser.id,
        untilDateUnix: Math.floor(Date.now() / 1000) + 3600,
        permissions: { can_send_messages: false },
      }).catch(() => {});
      await sendTelegramMessage({
        chatId: params.chatId,
        parseMode: 'HTML',
        text: `🔇 <b>${escapeHtml(params.fromUser.first_name || 'Member')}</b> muted for 1h (3/3 Security Guard warns — ${escapeHtml(violatedLabel)}).`,
      }).catch(() => {});
    } else {
      await writeSetting(warnKey, warns);
    }
  } else if (params.isEdited) {
    await sendTelegramMessage({
      chatId: params.chatId,
      parseMode: 'HTML',
      text: `✏️ <b>Edit Protection:</b> Deleted edited message from <b>${escapeHtml(params.fromUser.first_name || 'Member')}</b> — ${escapeHtml(violatedLabel)}.`,
    }).catch(() => {});
  }

  return { blocked: true, reason: violatedRule, rule: violatedLabel };
}

// ============================================================
// SECURITY GUARD PANEL RENDERER
// ============================================================

const MODULE_INFO: Record<string, { title: string; desc: string; key?: keyof SecurityGuardConfig }> = {
  anticheater: { title: '🚨 Anti-Cheater', desc: 'Monitors suspicious spam & abusive admin activity.', key: 'antiCheater' },
  abuse: { title: '🚫 Abuse Filter', desc: 'Blocks abusive/swear words and applies auto-actions.', key: 'noSwear' },
  approvals: { title: '✅ Approvals', desc: 'Exempts approved users and manages join requests.', key: 'approvals' },
  msgdelete: { title: '🗑 Msg Delete', desc: 'Auto-deletes policy-violating messages cleanly.', key: 'msgDelete' },
  biomode: { title: '🙈 Bio Mode', desc: 'Flags suspicious links/spam in member bios.', key: 'bioMode' },
  editprotect: { title: '✏️ Edit Protect', desc: 'Watches edited messages! Auto-active with /nolinks, /noswear & /nofont. Admins & approved users are exempt.', key: 'editProtect' },
  links: { title: '🔗 Links', desc: 'Blocks unauthorized URLs & invites (/nolinks on|off).', key: 'noLinks' },
  nofont: { title: '🔤 Decorative Fonts', desc: 'Blocks fancy Unicode fonts (/nofont on|off).', key: 'noFont' },
  longmode: { title: '📜 Long Mode', desc: 'Deletes oversized wall-of-text spam (>900 chars).', key: 'longMode' },
  media: { title: '📸 Media Filter', desc: 'Blocks restricted media messages from non-admins.', key: 'media' },
  botpromo: { title: '📢 Bot Promo', desc: 'Blocks @xxxbot promotion links in chat.', key: 'botPromo' },
  forward: { title: '↩️ Forward Block', desc: 'Blocks forwarded messages from external chats.', key: 'forward' },
  hashtags: { title: '# Hashtags', desc: 'Blocks messages with excessive hashtag spam (>4).', key: 'hashtags' },
  phone: { title: '📞 Phone Block', desc: 'Blocks phone numbers posted in public chat.', key: 'phone' },
  mute: { title: '🔇 Auto-Mute', desc: 'Automatically mutes members for 1h on 3 warns.', key: 'autoMuteOn3Warns' },
};

function renderSecurityGuardPanel(chatId: string, cfg: SecurityGuardConfig) {
  const b = (v: boolean) => (v ? '✅' : '⚪');
  const text = formatBotCard({
    theme: 'moderation',
    title: '⚠️ SECURITY GUARD ⚠️',
    statusBadge: cfg.enabled ? 'ACTIVE' : 'STANDBY',
    lines: [
      '🛡️ <b>Group and Channel Protection</b>',
      '• <code>/protect on|off|status</code> — Configure group',
      '• <code>/nolinks on|off</code> · <code>/noswear on|off</code> · <code>/nofont on|off</code>',
      '• <code>/channelprotect @channel on|off|status</code> — DM for channels',
      '',
      '<b>── ACTIVE MODULES ──</b>',
      `${b(cfg.antiCheater)} Anti-Cheater · ${b(cfg.noSwear)} Abuse · ${b(cfg.approvals)} Approvals`,
      `${b(cfg.msgDelete)} Msg Delete · ${b(cfg.bioMode)} Bio Mode · ${b(cfg.editProtect || cfg.noLinks || cfg.noSwear)} Edit Protect`,
      `${b(cfg.noLinks)} Links · ${b(cfg.noFont)} NoFont · ${b(cfg.longMode)} Long Mode`,
      `${b(cfg.media)} Media · ${b(cfg.botPromo)} Bot Promo · ${b(cfg.forward)} Forward`,
      `${b(cfg.hashtags)} Hashtags · ${b(cfg.phone)} Phone · ${b(cfg.autoMuteOn3Warns)} Mute (3w)`,
      '',
      '<i>Tap any module below to inspect or toggle:</i>',
    ],
  });

  const replyMarkup = {
    inline_keyboard: [
      [
        { text: `${b(cfg.noLinks)} Links`, callback_data: `sg:info:${chatId}:links` },
        { text: `${b(cfg.noSwear)} Abuse`, callback_data: `sg:info:${chatId}:abuse` },
        { text: `${b(cfg.editProtect)} Edit`, callback_data: `sg:info:${chatId}:editprotect` },
      ],
      [
        { text: `${b(cfg.noFont)} NoFont`, callback_data: `sg:info:${chatId}:nofont` },
        { text: `${b(cfg.longMode)} Long`, callback_data: `sg:info:${chatId}:longmode` },
        { text: `${b(cfg.media)} Media`, callback_data: `sg:info:${chatId}:media` },
      ],
      [
        { text: `${b(cfg.botPromo)} BotPromo`, callback_data: `sg:info:${chatId}:botpromo` },
        { text: `${b(cfg.forward)} Forward`, callback_data: `sg:info:${chatId}:forward` },
        { text: `${b(cfg.hashtags)} Hashtags`, callback_data: `sg:info:${chatId}:hashtags` },
      ],
      [
        { text: `${b(cfg.phone)} Phone`, callback_data: `sg:info:${chatId}:phone` },
        { text: `${b(cfg.autoMuteOn3Warns)} Mute(3w)`, callback_data: `sg:info:${chatId}:mute` },
        { text: `${b(cfg.enabled)} Master`, callback_data: `sg:toggle:${chatId}:enabled` },
      ],
    ],
  };

  return { text, replyMarkup };
}

// ============================================================
// COUPLE & FLIRT DATA
// ============================================================

interface CoupleRecord {
  userAId: string;
  userAName: string;
  userBId: string;
  userBName: string;
  type: 'temp' | 'permanent';
  setById: string;
  createdAt: number;
  expiresAt: number | null; // 24h for temp, null for permanent
}

interface PendingPCouple {
  id: string;
  chatId: string;
  adminId: string;
  userAId: string;
  userAName: string;
  userBId: string;
  userBName: string;
  createdAt: number;
}

const FLIRT_LINES = [
  'Are you Wi-Fi? Because I’m seriously feeling a strong connection right now! 💗',
  'If smiles were stars, you’d light up the whole Telegram galaxy. ✨',
  'Do you have a map? I just got completely lost in your messages. 💫',
  'I’m not a photographer, but I can definitely picture us as the cutest couple in this group. 📸',
  'Is it hot in here, or is it just your charm breaking the chat rules? 🔥',
  'You’re officially my favorite notification of the day. 📱💕',
  'Even on slow days, one text from you upgrades my mood instantly. 🌸',
  'If being adorable were a crime, you’d be muted for life! 😌💗',
  'Cupid called — said he accidentally used his best arrow on you. 💘',
  'Roses are red, Telegram is blue, this whole group is lucky to have someone like you! 🌹',
];

const SINGLE_TAUNTS = [
  'Status: 100% Single — Wi-Fi se hi relationship chal raha hai 😂',
  'Status: Single Pro Max — koi reply tak nahi karta 🥲',
  'Status: Dil khali hai, inbox bhi khali hai 🤣',
  'Status: Single & Proud (thoda thoda emotional damage ke saath) 😂',
];

function userDisplay(u?: { first_name?: string; last_name?: string; username?: string; id?: number | string }): string {
  if (!u) return 'Member';
  const name = [u.first_name, u.last_name].filter(Boolean).join(' ').trim();
  return name || (u.username ? `@${u.username}` : `User ${u.id || ''}`);
}

async function resolveMentionedOrRepliedUser(params: {
  message: TelegramMessage;
  args: string[];
}): Promise<{ userId: string; firstName: string; username: string | null } | null> {
  const replied = params.message.reply_to_message?.from;
  if (replied?.id && !replied.is_bot) {
    return { userId: String(replied.id), firstName: userDisplay(replied), username: replied.username || null };
  }
  for (const tokRaw of params.args) {
    const tok = tokRaw.trim();
    if (!tok) continue;
    if (/^\d{5,16}$/.test(tok)) {
      const [row] = await db
        .select({ id: tgUserProfiles.telegramUserId, fn: tgUserProfiles.firstName, un: tgUserProfiles.username })
        .from(tgUserProfiles)
        .where(eq(tgUserProfiles.telegramUserId, tok))
        .limit(1);
      return { userId: tok, firstName: row?.fn || row?.un || `User ${tok}`, username: row?.un || null };
    }
    if (tok.startsWith('@') && tok.length >= 3) {
      const uname = tok.slice(1);
      const [row] = await db
        .select({ id: tgUserProfiles.telegramUserId, fn: tgUserProfiles.firstName, un: tgUserProfiles.username })
        .from(tgUserProfiles)
        .where(ilike(tgUserProfiles.username, uname))
        .limit(1);
      if (row) return { userId: row.id, firstName: row.fn || `@${row.un || uname}`, username: row.un || uname };
      return null;
    }
  }
  return null;
}

async function getActiveCouple(chatId: string): Promise<CoupleRecord | null> {
  const rec = await readSetting<CoupleRecord | null>(`couple:${chatId}`, null);
  if (!rec) return null;
  if (rec.type === 'temp' && rec.expiresAt && Date.now() > rec.expiresAt) {
    await writeSetting(`couple:${chatId}`, null);
    return null;
  }
  return rec;
}

function formatRemaining(expiresAt: number | null): string {
  if (!expiresAt) return 'Permanent 👑';
  const diff = Math.max(0, expiresAt - Date.now());
  const hrs = Math.floor(diff / 3_600_000);
  const mins = Math.floor((diff % 3_600_000) / 60_000);
  return `${hrs}h ${mins}m remaining`;
}

// ============================================================
// TAG HELPER (/call, /call admin, /utag, /atag, /speed, @all)
// ============================================================

const CALL_EMOJIS = ['✨', '👑', '💫', '🔥', '💗', '⭐', '🌸', '🎀', '💎', '🦋'];

export async function runFastTagBatch(params: {
  chatId: string | number;
  groupId: number;
  adminsOnly: boolean;
  labelText: string;
  replyToMessageId?: number;
  initiatorName: string;
}): Promise<{ ok: boolean; count: number; error?: string }> {
  let targets: Array<{ id: string; name: string }> = [];

  if (params.adminsOnly) {
    const res = await getTelegramChatAdministrators(params.chatId).catch(() => null);
    if (res && res.ok) {
      targets = res.admins
        .filter((a) => !a.user.is_bot)
        .map((a) => ({
          id: String(a.user.id),
          name: a.user.first_name || a.user.username || 'Admin',
        }));
    }
  } else {
    const rows = await db
      .select({
        id: groupMembers.telegramUserId,
        fn: groupMembers.firstName,
        un: groupMembers.username,
      })
      .from(groupMembers)
      .where(and(eq(groupMembers.groupId, params.groupId), eq(groupMembers.isBot, false)))
      .orderBy(desc(groupMembers.lastSeenAt))
      .limit(40);
    targets = rows.map((r) => ({
      id: r.id,
      name: r.fn || r.un || 'Member',
    }));
  }

  if (targets.length === 0) {
    await sendTelegramMessage({
      chatId: params.chatId,
      replyToMessageId: params.replyToMessageId,
      parseMode: 'HTML',
      text: params.adminsOnly
        ? '⚠️ Could not fetch group admins right now.'
        : '⚠️ No tracked active members yet in this group.',
    });
    return { ok: true, count: 0 };
  }

  const header = params.labelText
    ? `<b>${escapeHtml(params.labelText)}</b>\n\n`
    : params.adminsOnly
      ? `<b>👑 Calling Group Admins!</b>\n\n`
      : `<b>📣 Calling All Members!</b>\n\n`;

  const chunkSize = 5;
  for (let i = 0; i < targets.length; i += chunkSize) {
    const slice = targets.slice(i, i + chunkSize);
    const mentions = slice
      .map((t, idx) => `${CALL_EMOJIS[(i + idx) % CALL_EMOJIS.length]} <a href="tg://user?id=${t.id}">${escapeHtml(t.name)}</a>`)
      .join('  ');
    await sendTelegramMessage({
      chatId: params.chatId,
      parseMode: 'HTML',
      replyToMessageId: i === 0 ? params.replyToMessageId : undefined,
      text: i === 0 ? `${header}${mentions}` : mentions,
    }).catch(() => {});
  }

  return { ok: true, count: targets.length };
}

// ============================================================
// MAIN COMMAND HANDLER
// ============================================================

export async function handleGuardCoupleTagCommand(params: {
  updateId: number;
  command: string;
  rawArgsText: string;
  args: string[];
  message: TelegramMessage;
  ensureGroupRegistered: (chatId: string) => Promise<typeof groups.$inferSelect | null>;
}): Promise<{ handled: boolean; failed: boolean; reason: string; command: string; replyMessageId?: number }> {
  const cmd = params.command.toLowerCase();
  const chat = params.message.chat;
  const from = params.message.from;
  if (!from?.id) return { handled: false, failed: false, reason: 'no_sender', command: cmd };

  const isGroup = chat.type === 'group' || chat.type === 'supergroup';
  const chatIdStr = String(chat.id);
  const userIdStr = String(from.id);
  const displayName = userDisplay(from);
  const replyToId = params.message.message_id;

  const sendCard = async (
    text: string,
    replyMarkup?: { inline_keyboard: Array<Array<{ text: string; callback_data?: string; url?: string }>> },
    reason = `gct_ok:${cmd}`
  ) => {
    const sent = await sendTelegramMessage({
      chatId: chat.id,
      text,
      parseMode: 'HTML',
      replyToMessageId: replyToId,
      replyMarkup,
    });
    return {
      handled: sent.ok,
      failed: !sent.ok,
      reason: sent.ok ? reason : `send_failed:${reason}:${sent.error || 'unknown'}`,
      command: cmd,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  };

  try {
    // ── /nolinks, /noswear, /nofont, /noabuse, /nohashtag, /nobotpromo, /nophone, /noforward, /biolink ──
    if (
      [
        'nolinks',
        'noswear',
        'nofont',
        'noabuse',
        'nohashtag',
        'nobotpromo',
        'nophone',
        'noforward',
        'biolink',
      ].includes(cmd)
    ) {
      if (!isGroup) return await sendCard(`🛡️ Use <code>/${cmd} on|off|status</code> inside a group.`);
      const isAdmin = await isGroupAdminOrOwner({
        chatId: chat.id,
        userId: from.id,
        username: from.username,
        senderChatId: params.message.sender_chat?.id,
      });
      if (!isAdmin) return await sendCard('🔒 <b>Group Admins Only!</b>');
      const mode = (params.args[0] || 'status').toLowerCase();
      const fieldMap: Record<string, keyof SecurityGuardConfig> = {
        nolinks: 'noLinks',
        noswear: 'noSwear',
        nofont: 'noFont',
        noabuse: 'abuse',
        nohashtag: 'hashtags',
        nobotpromo: 'botPromo',
        nophone: 'phone',
        noforward: 'forward',
        biolink: 'bioMode',
      };
      const labelMap: Record<string, string> = {
        nolinks: '🔗 Anti-Links + Edit Protection',
        noswear: '🚫 Anti-Swear + Edit Protection',
        nofont: '🔤 Decorative Font Filter + Edit Protection',
        noabuse: '🚫 Abuse Detection + Edit Protection',
        nohashtag: '#️⃣ Hashtag Block',
        nobotpromo: '📢 Bot & Channel Promo Block',
        nophone: '📞 Phone Number Block',
        noforward: '↩️ Forward Block',
        biolink: '🛡️ BioLink Guard',
      };
      const descMap: Record<string, string> = {
        nohashtag: 'Deletes any message with a #hashtag + shows an 8s warning. Admins &amp; approved users stay exempt.',
        nobotpromo: 'Detects @...bot usernames, t.me/...bot links, and promo spam keywords. Admins &amp; approved users stay exempt.',
        nophone: 'Detects all phone formats (+91 9876543210, 98765-43210, (098) 765-4321). Admins &amp; approved users stay exempt.',
        noforward: 'Deletes forwarded messages from external chats. Admins &amp; approved users stay exempt.',
        biolink: 'Silently scans public user bios via Telegram getChat — if a URL/link is found, deletes the message and warns the user. Admins &amp; approved users stay exempt.',
      };
      const field = fieldMap[cmd];
      const cur = await getSecurityGuardConfig(chatIdStr);
      if (mode === 'on' || mode === 'off') {
        const nextVal = mode === 'on';
        const patch: Partial<SecurityGuardConfig> = { [field]: nextVal, editProtect: true };
        if (cmd === 'noabuse') patch.noSwear = nextVal;
        await saveSecurityGuardConfig(chatIdStr, patch);
        return await sendCard(
          formatBotCard({
            theme: 'moderation',
            title: labelMap[cmd],
            statusBadge: nextVal ? 'ENABLED' : 'DISABLED',
            lines: [
              nextVal
                ? `✅ <b>${labelMap[cmd]}</b> is now <b>ON</b>.`
                : `⚪ <b>${labelMap[cmd]}</b> is now <b>OFF</b>.`,
              descMap[cmd] ||
                '✏️ <b>Edit Protection</b> automatically deletes sneaky edits too! Admins &amp; approved users stay exempt.',
            ],
          })
        );
      }
      return await sendCard(
        formatBotCard({
          theme: 'moderation',
          title: labelMap[cmd],
          statusBadge: cur[field] ? 'ON' : 'OFF',
          lines: [
            `Status: <b>${cur[field] ? 'ENABLED' : 'DISABLED'}</b>`,
            descMap[cmd] || 'Edit Protection: <b>ACTIVE</b>',
            `Toggle: <code>/${cmd} on</code> · <code>/${cmd} off</code>`,
          ],
        })
      );
    }

    // ── /longmode on|off [limit] ──────────────────────────────
    if (cmd === 'longmode') {
      if (!isGroup) return await sendCard('📜 Use <code>/longmode on|off [500]</code> inside a group.');
      const isAdmin = await isGroupAdminOrOwner({
        chatId: chat.id,
        userId: from.id,
        username: from.username,
        senderChatId: params.message.sender_chat?.id,
      });
      if (!isAdmin) return await sendCard('🔒 <b>Group Admins Only!</b>');
      const cur = await getSecurityGuardConfig(chatIdStr);
      const a0 = (params.args[0] || 'status').toLowerCase();
      const a1 = params.args[1] || '';
      const parseLimit = (raw: string): number | null => {
        if (!/^\d{2,4}$/.test(raw)) return null;
        return Math.max(50, Math.min(4096, Number(raw)));
      };

      if (a0 === 'on' || a0 === 'off') {
        const nextVal = a0 === 'on';
        const parsed = parseLimit(a1);
        const maxLen = parsed ?? cur.maxMessageLength ?? 500;
        await saveSecurityGuardConfig(chatIdStr, { longMode: nextVal, maxMessageLength: maxLen });
        return await sendCard(
          formatBotCard({
            theme: 'moderation',
            title: '📜 Long Message Mode',
            statusBadge: nextVal ? `ON (${maxLen})` : 'OFF',
            lines: [
              nextVal
                ? `✅ Messages over <b>${maxLen}</b> characters will be deleted.`
                : `⚪ Long Message Mode is now <b>OFF</b>.`,
              'Admins &amp; approved users are exempt. Also blocks sneaky edits over the limit.',
            ],
          })
        );
      }

      const directLimit = parseLimit(a0);
      if (directLimit !== null) {
        await saveSecurityGuardConfig(chatIdStr, { longMode: true, maxMessageLength: directLimit });
        return await sendCard(
          formatBotCard({
            theme: 'moderation',
            title: '📜 Long Message Mode',
            statusBadge: `ON (${directLimit})`,
            lines: [
              `✅ Enabled! Messages over <b>${directLimit}</b> characters will be deleted.`,
              'Admins &amp; approved users are exempt.',
            ],
          })
        );
      }

      return await sendCard(
        formatBotCard({
          theme: 'moderation',
          title: '📜 Long Message Mode',
          statusBadge: cur.longMode ? `ON (${cur.maxMessageLength || 500})` : 'OFF',
          lines: [
            `Status: <b>${cur.longMode ? 'ENABLED' : 'DISABLED'}</b>`,
            `Current Limit: <b>${cur.maxMessageLength || 500}</b> chars`,
            'Usage: <code>/longmode on [500]</code> · <code>/longmode off</code>',
          ],
        })
      );
    }

    // ── /nomedia all|photos|videos|stickers|gifs|docs|voice on|off ──
    if (cmd === 'nomedia') {
      if (!isGroup) {
        return await sendCard('📸 Use <code>/nomedia all|photos|videos|stickers|gifs|docs|voice on|off</code> inside a group.');
      }
      const isAdmin = await isGroupAdminOrOwner({
        chatId: chat.id,
        userId: from.id,
        username: from.username,
        senderChatId: params.message.sender_chat?.id,
      });
      if (!isAdmin) return await sendCard('🔒 <b>Group Admins Only!</b>');

      const cur = await getSecurityGuardConfig(chatIdStr);
      const a0 = (params.args[0] || '').toLowerCase();
      const a1 = (params.args[1] || '').toLowerCase();

      const aliasMap: Record<string, MediaFilterType | 'all'> = {
        all: 'all',
        photo: 'photos',
        photos: 'photos',
        video: 'videos',
        videos: 'videos',
        sticker: 'stickers',
        stickers: 'stickers',
        gif: 'gifs',
        gifs: 'gifs',
        doc: 'docs',
        docs: 'docs',
        document: 'docs',
        documents: 'docs',
        voice: 'voice',
        audio: 'voice',
      };

      const targetType = aliasMap[a0];
      if (targetType && (a1 === 'on' || a1 === 'off')) {
        const nextVal = a1 === 'on';
        if (targetType === 'all') {
          const allMap: Record<MediaFilterType, boolean> = {
            photos: nextVal,
            videos: nextVal,
            stickers: nextVal,
            gifs: nextVal,
            docs: nextVal,
            voice: nextVal,
          };
          await saveSecurityGuardConfig(chatIdStr, { media: nextVal, blockedMediaTypes: allMap });
          return await sendCard(
            formatBotCard({
              theme: 'moderation',
              title: '📸 Media Filter — ALL',
              statusBadge: nextVal ? 'BLOCKED' : 'ALLOWED',
              lines: [
                nextVal
                  ? '✅ All media types (photos, videos, stickers, gifs, docs, voice) are now <b>BLOCKED</b>.'
                  : '⚪ All media types are now <b>ALLOWED</b>.',
                'Admins &amp; approved users stay exempt.',
              ],
            })
          );
        }
        const updatedMap = { ...cur.blockedMediaTypes, [targetType]: nextVal };
        await saveSecurityGuardConfig(chatIdStr, {
          media: false,
          blockedMediaTypes: updatedMap,
        });
        return await sendCard(
          formatBotCard({
            theme: 'moderation',
            title: `📸 Media Filter — ${targetType.toUpperCase()}`,
            statusBadge: nextVal ? 'BLOCKED' : 'ALLOWED',
            lines: [
              nextVal
                ? `✅ <b>${targetType}</b> messages will now be automatically deleted.`
                : `⚪ <b>${targetType}</b> messages are now allowed again.`,
              'Admins &amp; approved users stay exempt.',
            ],
          })
        );
      }

      if (a0 === 'on' || a0 === 'off') {
        const nextVal = a0 === 'on';
        const allMap: Record<MediaFilterType, boolean> = {
          photos: nextVal,
          videos: nextVal,
          stickers: nextVal,
          gifs: nextVal,
          docs: nextVal,
          voice: nextVal,
        };
        await saveSecurityGuardConfig(chatIdStr, { media: nextVal, blockedMediaTypes: allMap });
      }

      const fresh = await getSecurityGuardConfig(chatIdStr);
      const b = (v: boolean) => (v ? '🚫 Blocked' : '✅ Allowed');
      return await sendCard(
        formatBotCard({
          theme: 'moderation',
          title: '📸 Media Filter Status',
          statusBadge: fresh.media || ALL_MEDIA_FILTER_TYPES.some((t) => fresh.blockedMediaTypes[t]) ? 'ACTIVE' : 'OFF',
          lines: [
            `Photos: <b>${b(fresh.media || fresh.blockedMediaTypes.photos)}</b>`,
            `Videos: <b>${b(fresh.media || fresh.blockedMediaTypes.videos)}</b>`,
            `Stickers: <b>${b(fresh.media || fresh.blockedMediaTypes.stickers)}</b>`,
            `GIFs: <b>${b(fresh.media || fresh.blockedMediaTypes.gifs)}</b>`,
            `Docs: <b>${b(fresh.media || fresh.blockedMediaTypes.docs)}</b>`,
            `Voice: <b>${b(fresh.media || fresh.blockedMediaTypes.voice)}</b>`,
            '',
            'Usage: <code>/nomedia all|photos|videos|stickers|gifs|docs|voice on|off</code>',
          ],
        })
      );
    }

    // ── /protect on|off|status ────────────────────────────────
    if (cmd === 'protect') {
      if (!isGroup) return await sendCard('🛡️ Run <code>/protect on|off|status</code> inside a group!');
      const mode = (params.args[0] || '').toLowerCase();
      if (!['on', 'off', 'status', ''].includes(mode)) {
        return { handled: false, failed: false, reason: 'protect_passthrough', command: cmd };
      }
      const isAdmin = await isGroupAdminOrOwner({
        chatId: chat.id,
        userId: from.id,
        username: from.username,
        senderChatId: params.message.sender_chat?.id,
      });
      if (!isAdmin && (mode === 'on' || mode === 'off')) {
        return await sendCard('🔒 Only <b>Group Admins</b> can turn Security Guard ON/OFF.');
      }
      let cfg = await getSecurityGuardConfig(chatIdStr);
      if (mode === 'on' || mode === 'off') {
        cfg = await saveSecurityGuardConfig(chatIdStr, {
          enabled: mode === 'on',
          editProtect: mode === 'on' ? true : cfg.editProtect,
        });
      }
      const panel = renderSecurityGuardPanel(chatIdStr, cfg);
      return await sendCard(panel.text, panel.replyMarkup);
    }

    // ── /channelprotect @channel on|off|status (DM) ───────────
    if (cmd === 'channelprotect') {
      if (isGroup) {
        return await sendCard('🛡️ Channel admins should run <code>/channelprotect @channel on|off|status</code> in my <b>private DM</b>.');
      }
      const chRaw = (params.args[0] || '').trim();
      const mode = (params.args[1] || 'status').toLowerCase();
      if (!chRaw) {
        return await sendCard('🛡️ <b>Usage:</b> <code>/channelprotect @channel on|off|status</code>');
      }
      const verify = await verifyTelegramForceSubTarget(chRaw);
      if (!verify.ok) {
        return await sendCard(`⚠️ Could not verify channel <code>${escapeHtml(chRaw)}</code>: ${escapeHtml(verify.error || 'Not found')}`);
      }
      const chId = String(verify.chat.id);
      const adm = await isTelegramChatAdministrator(chId, from.id).catch(() => ({ isAdmin: false }));
      if (!adm.isAdmin && !(await isBotOwner(from.id, from.username).catch(() => false))) {
        return await sendCard('🔒 You must be an administrator of that channel to configure protection.');
      }
      const key = `channelprotect:${chId}`;
      let enabled = await readSetting<boolean>(key, false);
      if (mode === 'on' || mode === 'off') {
        enabled = mode === 'on';
        await writeSetting(key, enabled);
      }
      return await sendCard(
        formatBotCard({
          theme: 'moderation',
          title: `🛡️ Channel Protection — ${escapeHtml(verify.chat.title || chRaw)}`,
          statusBadge: enabled ? 'ON' : 'OFF',
          lines: [
            `Channel ID: <code>${chId}</code>`,
            `Status: <b>${enabled ? 'ENABLED' : 'DISABLED'}</b>`,
          ],
        })
      );
    }

    // ── /user_stats ───────────────────────────────────────────
    if (cmd === 'user_stats') {
      const target = (await resolveMentionedOrRepliedUser({ message: params.message, args: params.args })) || {
        userId: userIdStr,
        firstName: displayName,
        username: from.username || null,
      };
      const [profile] = await db
        .select()
        .from(tgUserProfiles)
        .where(eq(tgUserProfiles.telegramUserId, target.userId))
        .limit(1);
      let groupMsgs = 0;
      let groupPts = 0;
      if (isGroup) {
        const grp = await params.ensureGroupRegistered(chatIdStr);
        if (grp) {
          const [st] = await db
            .select()
            .from(groupUserStats)
            .where(and(eq(groupUserStats.groupId, grp.id), eq(groupUserStats.telegramUserId, target.userId)))
            .limit(1);
          groupMsgs = Number(st?.messagesCount || 0);
          groupPts = Number(st?.rankingPoints || 0);
        }
      }
      const couple = isGroup ? await getActiveCouple(chatIdStr) : null;
      const inCouple = couple && (couple.userAId === target.userId || couple.userBId === target.userId);
      const partnerName = inCouple
        ? couple.userAId === target.userId
          ? couple.userBName
          : couple.userAName
        : null;

      return await sendCard(
        formatBotCard({
          theme: 'ranking',
          title: `📊 Personal Stats — ${escapeHtml(target.firstName)}`,
          statusBadge: `LV.${profile?.level || 1}`,
          lines: [
            `🆔 <b>ID:</b> <code>${target.userId}</code>`,
            `🪙 <b>Coins / Aura:</b> <b>${Number(profile?.coins || 0).toLocaleString('en-US')}</b>`,
            `✨ <b>XP / Level:</b> <b>${Number(profile?.xp || 0).toLocaleString('en-US')}</b> (Lv.${profile?.level || 1})`,
            ...(isGroup ? [`💬 <b>Group Messages:</b> <b>${groupMsgs}</b> · <b>${groupPts}</b> pts`] : []),
            `💗 <b>Couple Status:</b> ${partnerName ? `Bonded with <b>${escapeHtml(partnerName)}</b>` : 'Single 😂'}`,
          ],
        })
      );
    }

    // ── /couple (24h temp, Admin only) ────────────────────────
    if (cmd === 'couple') {
      if (!isGroup) return await sendCard('💗 Run <code>/couple @user</code> inside a group!');
      const target = await resolveMentionedOrRepliedUser({ message: params.message, args: params.args });
      if (!target) {
        // Fallback to existing daily random couple if no target passed
        return { handled: false, failed: false, reason: 'couple_random_passthrough', command: cmd };
      }
      const isAdmin = await isGroupAdminOrOwner({
        chatId: chat.id,
        userId: from.id,
        username: from.username,
        senderChatId: params.message.sender_chat?.id,
      });
      if (!isAdmin) return await sendCard('🔒 Only <b>Group Admins</b> can set a 24h temp couple.');
      if (target.userId === userIdStr) return await sendCard('💗 You can’t couple with yourself! Mention or reply to someone else.');

      const rec: CoupleRecord = {
        userAId: userIdStr,
        userAName: displayName,
        userBId: target.userId,
        userBName: target.firstName,
        type: 'temp',
        setById: userIdStr,
        createdAt: Date.now(),
        expiresAt: Date.now() + 24 * 3_600_000,
      };
      await writeSetting(`couple:${chatIdStr}`, rec);
      return await sendCard(
        formatBotCard({
          theme: 'group',
          title: '💗 24h Temp Couple Set!',
          statusBadge: '24 HOURS',
          lines: [
            `<b>${escapeHtml(displayName)}</b> 💞 <b>${escapeHtml(target.firstName)}</b>`,
            'Auto-resets after 24 hours. Use <code>/mycouple</code> to check anytime!',
          ],
        })
      );
    }

    // ── /pcouple (Permanent couple w/ confirm, Admin only) ────
    if (cmd === 'pcouple') {
      if (!isGroup) return await sendCard('👑 Run <code>/pcouple @user</code> inside a group!');
      const isAdmin = await isGroupAdminOrOwner({
        chatId: chat.id,
        userId: from.id,
        username: from.username,
        senderChatId: params.message.sender_chat?.id,
      });
      if (!isAdmin) return await sendCard('🔒 Only <b>Group Admins</b> can propose a permanent couple.');
      const target = await resolveMentionedOrRepliedUser({ message: params.message, args: params.args });
      if (!target || target.userId === userIdStr) {
        return await sendCard('👑 <b>Usage:</b> Reply to someone or use <code>/pcouple @user</code>');
      }
      const pid = crypto.randomBytes(4).toString('hex');
      const pending: PendingPCouple = {
        id: pid,
        chatId: chatIdStr,
        adminId: userIdStr,
        userAId: userIdStr,
        userAName: displayName,
        userBId: target.userId,
        userBName: target.firstName,
        createdAt: Date.now(),
      };
      await writeSetting(`pcouple_inv:${pid}`, pending);
      return await sendCard(
        formatBotCard({
          theme: 'group',
          title: '👑 Permanent Couple Proposal!',
          statusBadge: 'CONFIRM',
          lines: [
            `<b>${escapeHtml(target.firstName)}</b>, do you confirm becoming a permanent couple with <b>${escapeHtml(displayName)}</b>?`,
          ],
        }),
        {
          inline_keyboard: [
            [
              { text: '💍 Confirm Permanent Couple', callback_data: `sg:pcouple:yes:${pid}` },
              { text: '❌ Decline', callback_data: `sg:pcouple:no:${pid}` },
            ],
          ],
        }
      );
    }

    // ── /breakup ──────────────────────────────────────────────
    if (cmd === 'breakup') {
      if (!isGroup) return await sendCard('🌙 Run <code>/breakup</code> inside the group.');
      const cur = await getActiveCouple(chatIdStr);
      if (!cur) return await sendCard('🌸 There is no active couple in this group right now.');
      const isMember = userIdStr === cur.userAId || userIdStr === cur.userBId;
      const isAdmin = await isGroupAdminOrOwner({
        chatId: chat.id,
        userId: from.id,
        username: from.username,
        senderChatId: params.message.sender_chat?.id,
      });
      if (!isMember && !isAdmin) {
        return await sendCard('🔒 Only the couple members, group admins, or bot owner can trigger <code>/breakup</code>.');
      }
      await writeSetting(`couple:${chatIdStr}`, null);
      return await sendCard(
        `🌙 <b>Couple Broken Up!</b>\n<b>${escapeHtml(cur.userAName)}</b> &amp; <b>${escapeHtml(cur.userBName)}</b> are now single again.`
      );
    }

    // ── /mycouple ─────────────────────────────────────────────
    if (cmd === 'mycouple') {
      if (!isGroup) return await sendCard('🌸 Run <code>/mycouple</code> inside a group.');
      const cur = await getActiveCouple(chatIdStr);
      if (!cur) {
        return await sendCard('🌸 No active couple in this group yet. Admins can set one with <code>/couple @user</code>!');
      }
      return await sendCard(
        formatBotCard({
          theme: 'group',
          title: '🌸 Current Group Couple',
          statusBadge: cur.type === 'permanent' ? 'PERMANENT' : 'TEMP 24H',
          lines: [
            `<b>${escapeHtml(cur.userAName)}</b> 💗 <b>${escapeHtml(cur.userBName)}</b>`,
            `Duration: <i>${formatRemaining(cur.expiresAt)}</i>`,
          ],
        })
      );
    }

    // ── /profile (with couple status + funny single taunt) ────
    if (cmd === 'profile' && isGroup && (params.message.reply_to_message?.from || params.args.length === 0)) {
      const target = (await resolveMentionedOrRepliedUser({ message: params.message, args: params.args })) || {
        userId: userIdStr,
        firstName: displayName,
        username: from.username || null,
      };
      const [profile] = await db
        .select()
        .from(tgUserProfiles)
        .where(eq(tgUserProfiles.telegramUserId, target.userId))
        .limit(1);
      const couple = await getActiveCouple(chatIdStr);
      const isPartner = couple && (couple.userAId === target.userId || couple.userBId === target.userId);
      const partnerName = isPartner
        ? couple.userAId === target.userId
          ? couple.userBName
          : couple.userAName
        : null;
      const taunt = SINGLE_TAUNTS[crypto.randomInt(0, SINGLE_TAUNTS.length)];
      return await sendCard(
        formatBotCard({
          theme: 'group',
          title: `👑 Profile — ${escapeHtml(target.firstName)}`,
          statusBadge: `LV.${profile?.level || 1}`,
          lines: [
            `🆔 <b>ID:</b> <code>${target.userId}</code>`,
            target.username ? `👤 <b>Username:</b> @${escapeHtml(target.username)}` : '👤 <b>Username:</b> None',
            `🪙 <b>Coins / Aura:</b> <b>${Number(profile?.coins || 0).toLocaleString('en-US')}</b>`,
            `✨ <b>XP:</b> <b>${Number(profile?.xp || 0).toLocaleString('en-US')}</b>`,
            partnerName
              ? `💗 <b>Couple:</b> ${escapeHtml(partnerName)} (${couple!.type === 'permanent' ? 'Permanent 👑' : '24h Temp'})`
              : `💗 <b>Couple:</b> ${escapeHtml(taunt)}`,
          ],
        })
      );
    }

    // ── /flirt @user (or reply) ───────────────────────────────
    if (cmd === 'flirt') {
      const target = await resolveMentionedOrRepliedUser({ message: params.message, args: params.args });
      const line = FLIRT_LINES[crypto.randomInt(0, FLIRT_LINES.length)];
      if (!target) {
        return await sendCard(`💗 ${escapeHtml(line)}\n<i>Tip: Reply to someone or use <code>/flirt @username</code>!</i>`);
      }
      return await sendCard(
        `💗 <b>${escapeHtml(displayName)}</b> → <a href="tg://user?id=${target.userId}"><b>${escapeHtml(target.firstName)}</b></a>:\n\n<i>“${escapeHtml(line)}”</i>`
      );
    }

    // ── /call, /call admin, /call-admin, /call_admin, /utag, /aitag, /atag ──
    if (['call', 'call-admin', 'call_admin', 'utag', 'aitag', 'atag'].includes(cmd)) {
      if (!isGroup) return await sendCard('💫 Tag commands work inside Telegram groups!');
      const grp = await params.ensureGroupRegistered(chatIdStr);
      if (!grp) return await sendCard('⚠️ Group not registered yet.');

      const firstArg = (params.args[0] || '').toLowerCase();
      const isCallAdmin =
        cmd === 'call-admin' ||
        cmd === 'call_admin' ||
        cmd === 'atag' ||
        (cmd === 'call' && firstArg === 'admin');

      if (!isCallAdmin) {
        const isAdmin = await isGroupAdminOrOwner({
          chatId: chat.id,
          userId: from.id,
          username: from.username,
          senderChatId: params.message.sender_chat?.id,
        });
        if (!isAdmin) return await sendCard('🔒 Only <b>Group Admins</b> can tag all members!');
      }

      const labelText =
        cmd === 'call' && firstArg === 'admin'
          ? params.args.slice(1).join(' ').trim()
          : params.rawArgsText.trim();

      const res = await runFastTagBatch({
        chatId: chat.id,
        groupId: grp.id,
        adminsOnly: isCallAdmin,
        labelText,
        replyToMessageId: replyToId,
        initiatorName: displayName,
      });
      return {
        handled: res.ok,
        failed: !res.ok,
        reason: isCallAdmin ? `tag_admins:${res.count}` : `tag_all:${res.count}`,
        command: cmd,
      };
    }

    // ── /speed [turbo|fast|normal|slow|1-10|reset] ────────────
    if (cmd === 'speed') {
      if (!isGroup) return await sendCard('⚡ Run <code>/speed</code> inside a group.');
      const isAdmin = await isGroupAdminOrOwner({
        chatId: chat.id,
        userId: from.id,
        username: from.username,
        senderChatId: params.message.sender_chat?.id,
      });
      if (!isAdmin) return await sendCard('🔒 Only <b>Group Admins</b> can change tag speed!');
      const grp = await params.ensureGroupRegistered(chatIdStr);
      if (!grp) return await sendCard('⚠️ Group not registered yet.');
      const arg = (params.args[0] || '').toLowerCase();
      const presetMap: Record<string, number> = {
        turbo: 1000,
        fast: 2000,
        normal: 3000,
        slow: 5000,
        reset: 3000,
      };
      let newMs: number | null = null;
      if (arg in presetMap) newMs = presetMap[arg];
      else if (/^\d{1,2}$/.test(arg)) {
        const s = Math.max(1, Math.min(10, Number(arg)));
        newMs = s * 1000;
      }
      if (newMs !== null) {
        await getOrCreateGroupSettings(grp.id);
        await db.update(groupSettings).set({ tagDelayMs: newMs, updatedAt: new Date() }).where(eq(groupSettings.groupId, grp.id));
      }
      const settings = await getOrCreateGroupSettings(grp.id);
      const sec = Math.round((settings.tagDelayMs || 3000) / 1000);
      return await sendCard(
        formatBotCard({
          theme: 'settings',
          title: '⚡ Tag Speed Control Panel',
          statusBadge: `${sec}s DELAY`,
          lines: [
            `Current tagging speed: <b>${sec}s</b> between batches`,
            '• <b>turbo</b> 1s · <b>fast</b> 2s · <b>normal</b> 3s · <b>slow</b> 5s',
            '• Custom: <code>/speed 1-10</code> · <code>/speed reset</code>',
          ],
        }),
        {
          inline_keyboard: [
            [
              { text: '⚡ Turbo (1s)', callback_data: `sg:speed:${grp.id}:1` },
              { text: '🔥 Fast (2s)', callback_data: `sg:speed:${grp.id}:2` },
            ],
            [
              { text: '✨ Normal (3s)', callback_data: `sg:speed:${grp.id}:3` },
              { text: '🐢 Slow (5s)', callback_data: `sg:speed:${grp.id}:5` },
            ],
          ],
        }
      );
    }

    return { handled: false, failed: false, reason: 'gct_passthrough', command: cmd };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[GuardCoupleTag] /${cmd} error:`, msg);
    return { handled: false, failed: true, reason: `gct_error:${cmd}:${msg}`, command: cmd };
  }
}

// ============================================================
// CALLBACK QUERY HANDLER (`sg:*`)
// ============================================================

export async function handleGuardCoupleTagCallback(
  callback: TelegramCallbackQuery
): Promise<{ handled: boolean; reason: string }> {
  const data = callback.data || '';
  if (!data.startsWith('sg:')) return { handled: false, reason: 'not_sg' };
  const parts = data.split(':');
  const action = parts[1];
  const from = callback.from;
  const userIdStr = String(from.id);
  const msg = callback.message;

  try {
    // ── Security Guard info / toggle ──────────────────────────
    if (action === 'info' || action === 'toggle') {
      const chatId = parts[2];
      const modKey = parts[3];
      const isAdmin = await isGroupAdminOrOwner({
        chatId,
        userId: from.id,
        username: from.username,
      });
      if (!isAdmin) {
        await answerTelegramCallbackQuery(callback.id, 'Group Admins Only!', true);
        return { handled: true, reason: 'sg_not_admin' };
      }
      if (action === 'toggle') {
        const cur = await getSecurityGuardConfig(chatId);
        const cfgField =
          modKey === 'enabled' ? 'enabled' : MODULE_INFO[modKey]?.key;
        if (cfgField) {
          const next = await saveSecurityGuardConfig(chatId, { [cfgField]: !cur[cfgField] });
          const panel = renderSecurityGuardPanel(chatId, next);
          if (msg) {
            await editTelegramMessageText({
              chatId: msg.chat.id,
              messageId: msg.message_id,
              parseMode: 'HTML',
              text: panel.text,
              replyMarkup: panel.replyMarkup,
            }).catch(() => {});
          }
          await answerTelegramCallbackQuery(callback.id, `Toggled ${modKey}!`);
        }
        return { handled: true, reason: 'sg_toggled' };
      }

      const info = MODULE_INFO[modKey];
      if (!info) {
        await answerTelegramCallbackQuery(callback.id, 'Module info unavailable.');
        return { handled: true, reason: 'sg_unknown_mod' };
      }
      const cur = await getSecurityGuardConfig(chatId);
      const isOn = info.key ? Boolean(cur[info.key]) : false;
      if (msg) {
        await editTelegramMessageText({
          chatId: msg.chat.id,
          messageId: msg.message_id,
          parseMode: 'HTML',
          text: formatBotCard({
            theme: 'moderation',
            title: info.title,
            statusBadge: isOn ? 'ON' : 'OFF',
            lines: [info.desc],
          }),
          replyMarkup: {
            inline_keyboard: [
              [
                { text: isOn ? '⚪ Turn OFF' : '✅ Turn ON', callback_data: `sg:toggle:${chatId}:${modKey}` },
                { text: '⬅️ Back', callback_data: `sg:back:${chatId}` },
              ],
            ],
          },
        }).catch(() => {});
      }
      await answerTelegramCallbackQuery(callback.id);
      return { handled: true, reason: 'sg_info' };
    }

    if (action === 'back') {
      const chatId = parts[2];
      const cfg = await getSecurityGuardConfig(chatId);
      const panel = renderSecurityGuardPanel(chatId, cfg);
      if (msg) {
        await editTelegramMessageText({
          chatId: msg.chat.id,
          messageId: msg.message_id,
          parseMode: 'HTML',
          text: panel.text,
          replyMarkup: panel.replyMarkup,
        }).catch(() => {});
      }
      await answerTelegramCallbackQuery(callback.id);
      return { handled: true, reason: 'sg_back' };
    }

    // ── Permanent Couple Confirm / Decline ────────────────────
    if (action === 'pcouple') {
      const choice = parts[2];
      const pid = parts[3];
      const inv = await readSetting<PendingPCouple | null>(`pcouple_inv:${pid}`, null);
      if (!inv) {
        await answerTelegramCallbackQuery(callback.id, 'Proposal expired.', true);
        return { handled: true, reason: 'pcouple_missing' };
      }
      if (userIdStr !== inv.userBId) {
        await answerTelegramCallbackQuery(callback.id, 'Only the proposed partner can confirm!', true);
        return { handled: true, reason: 'pcouple_wrong_user' };
      }
      await writeSetting(`pcouple_inv:${pid}`, null);
      if (choice === 'no') {
        await answerTelegramCallbackQuery(callback.id, 'Proposal declined.');
        if (msg) {
          await editTelegramMessageText({
            chatId: msg.chat.id,
            messageId: msg.message_id,
            parseMode: 'HTML',
            text: `🌙 <b>${escapeHtml(inv.userBName)}</b> declined the permanent couple proposal.`,
          }).catch(() => {});
        }
        return { handled: true, reason: 'pcouple_declined' };
      }
      const rec: CoupleRecord = {
        userAId: inv.userAId,
        userAName: inv.userAName,
        userBId: inv.userBId,
        userBName: inv.userBName,
        type: 'permanent',
        setById: inv.adminId,
        createdAt: Date.now(),
        expiresAt: null,
      };
      await writeSetting(`couple:${inv.chatId}`, rec);
      await answerTelegramCallbackQuery(callback.id, 'Permanent Couple Confirmed! 👑');
      if (msg) {
        await editTelegramMessageText({
          chatId: msg.chat.id,
          messageId: msg.message_id,
          parseMode: 'HTML',
          text: `👑 <b>Permanent Couple Confirmed!</b>\n<b>${escapeHtml(inv.userAName)}</b> 💗 <b>${escapeHtml(inv.userBName)}</b>`,
        }).catch(() => {});
      }
      return { handled: true, reason: 'pcouple_accepted' };
    }

    // ── Tag Speed Quick Buttons ───────────────────────────────
    if (action === 'speed') {
      const groupId = Number(parts[2]);
      const sec = Math.max(1, Math.min(10, Number(parts[3]) || 3));
      const chatId = msg?.chat?.id;
      if (chatId) {
        const isAdmin = await isGroupAdminOrOwner({
          chatId,
          userId: from.id,
          username: from.username,
        });
        if (!isAdmin) {
          await answerTelegramCallbackQuery(callback.id, 'Group Admins Only!', true);
          return { handled: true, reason: 'speed_not_admin' };
        }
      }
      await getOrCreateGroupSettings(groupId);
      await db.update(groupSettings).set({ tagDelayMs: sec * 1000, updatedAt: new Date() }).where(eq(groupSettings.groupId, groupId));
      await answerTelegramCallbackQuery(callback.id, `Tag speed set to ${sec}s! ⚡`);
      return { handled: true, reason: 'speed_updated' };
    }

    await answerTelegramCallbackQuery(callback.id);
    return { handled: true, reason: 'sg_noop' };
  } catch (err) {
    console.error('[GuardCoupleTag] Callback error:', err);
    await answerTelegramCallbackQuery(callback.id, 'Error handling action.').catch(() => {});
    return { handled: true, reason: 'sg_cb_error' };
  }
}
