import crypto from 'crypto';
import { and, desc, eq, or, sql } from 'drizzle-orm';
import { FieldValue } from 'firebase-admin/firestore';
import { db, withDbRetry } from '../db/index.ts';
import {
  groupMembers,
  profiles,
  telegramUsers,
  userPreferences,
  whispers,
} from '../db/schema.ts';
import { adminFirestore, FIRESTORE_DATABASE_ID } from '../lib/firebase-admin.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import { ALL_BOT_COMMAND_NAMES } from './bot-registry.ts';
import { isAuthorizedTelegramAdmin } from './broadcast.ts';
import type { BroadcastCommandMessage, TelegramCallbackQuery } from './broadcast-commands.ts';
import { isBotOwner } from './group-removal-system.ts';
import {
  answerTelegramCallbackQuery,
  answerTelegramInlineQuery,
  deleteTelegramMessage,
  editTelegramMessageText,
  getTelegramChatMember,
  getVerifiedBotInfo,
  isExpectedTelegramChatInaccessibleError,
  sendTelegramMessage,
} from './telegram.ts';

export type WhisperLang = 'en' | 'hi';

export interface TelegramInlineQueryPayload {
  id: string;
  from: {
    id: number;
    is_bot?: boolean;
    first_name?: string;
    last_name?: string;
    username?: string;
  };
  query: string;
  offset?: string;
  chat_type?: 'sender' | 'private' | 'group' | 'supergroup' | 'channel';
}

export interface TelegramChosenInlineResultPayload {
  result_id: string;
  from: {
    id: number;
    is_bot?: boolean;
    first_name?: string;
    last_name?: string;
    username?: string;
  };
  query: string;
  inline_message_id?: string;
}

interface FirestoreSyncOutcome {
  ok: boolean;
  permissionDenied?: boolean;
  error?: string;
}

interface ResolvedRecipient {
  recipientQuery: string;
  recipientTelegramId: string;
  recipientUsername: string | null;
  recipientDisplayName: string;
  canReceiveDm: boolean;
  isBlocked: boolean;
  source: 'reply' | 'text_mention' | 'user_id' | 'telegram_users' | 'group_members';
}

interface PendingInlineDraft {
  whisperToken: string;
  senderTelegramId: string;
  senderName: string;
  recipientQuery: string;
  recipientTelegramId: string;
  recipientUsername: string | null;
  recipientDisplayName: string;
  content: string;
  readNotifications: boolean;
  createdAtMs: number;
}

const SYSTEM_TELEGRAM_IDS = new Set<string>(['1087968824', '136817688', '777000']);
const INLINE_DRAFT_TTL_MS = 30 * 60_000;
const MAX_INLINE_DRAFTS = 1000;
const MAX_WHISPER_CONTENT_LENGTH = 3800;
const pendingInlineDrafts = new Map<string, PendingInlineDraft>();

function pruneInlineDrafts(): void {
  const now = Date.now();
  for (const [k, v] of pendingInlineDrafts.entries()) {
    if (now - v.createdAtMs > INLINE_DRAFT_TTL_MS) {
      pendingInlineDrafts.delete(k);
    }
  }
  while (pendingInlineDrafts.size > MAX_INLINE_DRAFTS) {
    const oldestKey = pendingInlineDrafts.keys().next().value;
    if (!oldestKey) break;
    pendingInlineDrafts.delete(oldestKey);
  }
}

function getInlineResultToken(resultId: string): string | null {
  return /^wh_([a-f0-9]{12,32})$/i.test(resultId) ? resultId.slice(3).toLowerCase() : null;
}

function formatTelegramDisplayName(user?: {
  first_name?: string;
  last_name?: string;
  username?: string;
  id?: number;
}): string {
  if (!user) return 'User';
  const full = [user.first_name, user.last_name].filter(Boolean).join(' ').trim();
  if (full) return full;
  if (user.username) return `@${user.username.replace(/^@/, '')}`;
  return user.id ? `User ${user.id}` : 'User';
}

function normalizeUsername(raw?: string | null): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(/^@/, '');
  if (!/^[a-zA-Z][a-zA-Z0-9_]{3,31}$/.test(cleaned)) {
    return null;
  }
  return cleaned;
}

function isFirestorePermissionError(err: unknown): boolean {
  const code = (err as { code?: unknown })?.code;
  const msg = err instanceof Error ? err.message : String(err);
  return code === 7 || code === 'permission-denied' || /PERMISSION_DENIED/i.test(msg);
}

async function resolveLinkedProfileUid(telegramUserId: string | null | undefined): Promise<string> {
  if (!telegramUserId || !/^\d{1,32}$/.test(telegramUserId)) return '';
  try {
    const [row] = await withDbRetry(() =>
      db
        .select({ uid: profiles.uid })
        .from(profiles)
        .where(eq(profiles.telegramUserId, telegramUserId))
        .limit(1)
    );
    return row?.uid || '';
  } catch {
    return '';
  }
}

export async function syncWhisperToFirestore(params: {
  whisperToken: string;
  senderTelegramId: string;
  senderName: string;
  recipientQuery: string;
  recipientTelegramId?: string | null;
  recipientUsername?: string | null;
  content: string;
  status: 'pending' | 'delivered' | 'opened' | 'cancelled';
  readNotifications: boolean;
  deliveryMode: 'dm' | 'group_deeplink' | 'inline';
  openedAt?: Date | null;
  isNew?: boolean;
}): Promise<FirestoreSyncOutcome> {
  try {
    const [ownerUid, recipientUid] = await Promise.all([
      resolveLinkedProfileUid(params.senderTelegramId),
      resolveLinkedProfileUid(params.recipientTelegramId || null),
    ]);
    const ref = adminFirestore.collection('whispers').doc(params.whisperToken);
    const payload: Record<string, unknown> = {
      whisperToken: params.whisperToken,
      senderTelegramId: params.senderTelegramId,
      senderName: params.senderName.slice(0, 128) || 'Member',
      recipientQuery: params.recipientQuery.slice(0, 128),
      recipientTelegramId: (params.recipientTelegramId || '').slice(0, 32),
      recipientUsername: (params.recipientUsername || '').slice(0, 64),
      content: params.content.slice(0, 4000),
      status: params.status,
      readNotifications: Boolean(params.readNotifications),
      deliveryMode: params.deliveryMode,
      ownerUid: ownerUid.slice(0, 128),
      recipientUid: recipientUid.slice(0, 128),
      isPrivate: true,
      openedAt: params.openedAt ? params.openedAt.toISOString() : '',
      updatedAt: FieldValue.serverTimestamp(),
    };
    if (params.isNew) {
      payload.createdAt = FieldValue.serverTimestamp();
      await ref.set(payload);
    } else {
      const existingSnap = await ref.get();
      if (!existingSnap.exists) {
        payload.createdAt = FieldValue.serverTimestamp();
      }
      await ref.set(payload, { merge: true });
    }
    return { ok: true };
  } catch (err) {
    const permissionDenied = isFirestorePermissionError(err);
    const message = err instanceof Error ? err.message : String(err);
    console.warn(`[Whisper Firestore] Write failed for token=${params.whisperToken}: ${message}`);
    return { ok: false, permissionDenied, error: message };
  }
}

export async function deleteWhisperFromFirestore(token: string): Promise<FirestoreSyncOutcome> {
  try {
    await adminFirestore.collection('whispers').doc(token).delete();
    return { ok: true };
  } catch (err) {
    const permissionDenied = isFirestorePermissionError(err);
    const message = err instanceof Error ? err.message : String(err);
    console.warn(`[Whisper Firestore] Delete failed for token=${token}: ${message}`);
    return { ok: false, permissionDenied, error: message };
  }
}

export async function syncWhisperPreferenceToFirestore(params: {
  telegramUserId: string;
  readNotifications: boolean;
  language: WhisperLang;
}): Promise<FirestoreSyncOutcome> {
  try {
    const ownerUid = await resolveLinkedProfileUid(params.telegramUserId);
    const ref = adminFirestore.collection('whisper_preferences').doc(params.telegramUserId);
    const snap = await ref.get();
    const payload: Record<string, unknown> = {
      telegramUserId: params.telegramUserId,
      ownerUid: ownerUid.slice(0, 128),
      readNotifications: Boolean(params.readNotifications),
      language: params.language,
      updatedAt: FieldValue.serverTimestamp(),
    };
    if (!snap.exists) {
      payload.createdAt = FieldValue.serverTimestamp();
    }
    await ref.set(payload, { merge: true });
    return { ok: true };
  } catch (err) {
    const permissionDenied = isFirestorePermissionError(err);
    const message = err instanceof Error ? err.message : String(err);
    console.warn(`[Whisper Firestore] Preference sync failed for user=${params.telegramUserId}: ${message}`);
    return { ok: false, permissionDenied, error: message };
  }
}

export async function checkWhisperFirebaseHealth(): Promise<{
  ok: boolean;
  databaseId: string;
  permissionDenied: boolean;
  error?: string;
}> {
  try {
    await adminFirestore.collection('whispers').limit(1).get();
    return {
      ok: true,
      databaseId: FIRESTORE_DATABASE_ID,
      permissionDenied: false,
    };
  } catch (err) {
    const permissionDenied = isFirestorePermissionError(err);
    return {
      ok: false,
      databaseId: FIRESTORE_DATABASE_ID,
      permissionDenied,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

async function getUserWhisperPrefs(telegramUserId: string): Promise<{
  readNotifications: boolean;
  language: WhisperLang;
}> {
  if (!telegramUserId || telegramUserId === '0') {
    return { readNotifications: true, language: 'en' };
  }
  try {
    const rows = await withDbRetry(() =>
      db
        .select()
        .from(userPreferences)
        .where(eq(userPreferences.telegramUserId, telegramUserId))
        .limit(1)
    );
    if (rows[0]) {
      return {
        readNotifications: rows[0].readNotifications,
        language: rows[0].language === 'hi' ? 'hi' : 'en',
      };
    }
  } catch (err) {
    console.warn('[Whisper] Preference lookup failed:', err);
  }
  return { readNotifications: true, language: 'en' };
}

export async function upsertUserWhisperPrefs(params: {
  telegramUserId: string;
  readNotifications?: boolean;
  language?: WhisperLang;
}): Promise<{
  ok: boolean;
  readNotifications: boolean;
  language: WhisperLang;
  firestore: FirestoreSyncOutcome;
  error?: string;
}> {
  const existing = await getUserWhisperPrefs(params.telegramUserId);
  const nextRead =
    typeof params.readNotifications === 'boolean'
      ? params.readNotifications
      : existing.readNotifications;
  const nextLang: WhisperLang = params.language ?? existing.language;

  try {
    await withDbRetry(() =>
      db
        .insert(userPreferences)
        .values({
          telegramUserId: params.telegramUserId,
          readNotifications: nextRead,
          language: nextLang,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: userPreferences.telegramUserId,
          set: {
            readNotifications: nextRead,
            language: nextLang,
            updatedAt: new Date(),
          },
        })
    );
  } catch (err) {
    return {
      ok: false,
      readNotifications: existing.readNotifications,
      language: existing.language,
      firestore: { ok: false, error: 'Skipped due to PostgreSQL failure' },
      error: err instanceof Error ? err.message : String(err),
    };
  }

  const fsOutcome = await syncWhisperPreferenceToFirestore({
    telegramUserId: params.telegramUserId,
    readNotifications: nextRead,
    language: nextLang,
  });

  return {
    ok: true,
    readNotifications: nextRead,
    language: nextLang,
    firestore: fsOutcome,
  };
}

function t(lang: WhisperLang, en: string, hi: string): string {
  return lang === 'hi' ? hi : en;
}

function formatWhisperCard(params: {
  commandLabel: string;
  body: string;
  status: string;
  requester: string;
}): string {
  return [
    '<blockquote>',
    '╭━━━━━━━━━━━━━━━━━━━━╮',
    '🏆 <b>KRISH GROUP RANKING PRO</b>',
    '╰━━━━━━━━━━━━━━━━━━━━╯',
    '',
    `❖ ᴄᴏᴍᴍᴀɴᴅ: <code>/${escapeHtml(params.commandLabel)}</code>`,
    `❖ ᴄᴀᴛᴇɢᴏʀʏ: <b>ADVANCED WHISPER SYSTEM</b>`,
    '',
    '❖ ʀᴇsᴜʟᴛ:',
    params.body,
    '',
    `❖ sᴛᴀᴛᴜs: <b>${escapeHtml(params.status)}</b>`,
    '━━━━━━━━━━━━━━━━━━━━',
    `👤 REQUESTED BY: <b>${escapeHtml(params.requester)}</b>`,
    '⚡ <b>POWERED BY KRISH</b>',
    '</blockquote>',
  ].join('\n');
}

function buildTargetLabel(r: {
  recipientQuery: string;
  recipientUsername?: string | null;
  recipientDisplayName?: string | null;
  recipientTelegramId?: string | null;
}): string {
  if (r.recipientUsername) {
    const clean = r.recipientUsername.replace(/^@/, '');
    return r.recipientDisplayName
      ? `${r.recipientDisplayName} (@${clean})`
      : `@${clean}`;
  }
  if (r.recipientDisplayName) {
    return r.recipientTelegramId
      ? `${r.recipientDisplayName} (<code>${r.recipientTelegramId}</code>)`
      : r.recipientDisplayName;
  }
  return r.recipientQuery;
}

function stripLeadingTargetToken(rawArgsText: string, firstToken: string): string {
  const idx = rawArgsText.indexOf(firstToken);
  if (idx === -1) return rawArgsText.trim();
  return rawArgsText.slice(idx + firstToken.length).trim();
}

async function resolveWhisperRecipient(params: {
  chatId: number | string;
  isGroup: boolean;
  senderTelegramId: string;
  senderUsername?: string | null;
  botUsername: string | null;
  rawArgsText: string;
  message?: BroadcastCommandMessage;
  lang: WhisperLang;
}): Promise<
  | {
      ok: true;
      recipient: ResolvedRecipient;
      content: string;
    }
  | {
      ok: false;
      reason: string;
      messageText: string;
    }
> {
  const { rawArgsText, message, senderTelegramId, lang } = params;
  const trimmedRaw = rawArgsText.trim();
  const botUserLower = params.botUsername?.toLowerCase() || '';
  const senderUserLower = params.senderUsername?.toLowerCase().replace(/^@/, '') || '';

  let targetUserId: string | null = null;
  let targetUsername: string | null = null;
  let targetDisplayName = '';
  let content = '';
  let source: ResolvedRecipient['source'] = 'telegram_users';

  // Priority 1: Explicit text_mention entity at start of args (user clicked someone without username)
  const msgText = message?.text ?? message?.caption ?? '';
  const entities = message?.entities ?? message?.caption_entities ?? [];
  const firstMentionEntity = entities.find(
    (e) =>
      e.type === 'text_mention' &&
      e.user &&
      typeof e.user.id === 'number' &&
      e.offset > 0
  );

  // Check leading argument token
  const firstTokenMatch = trimmedRaw.match(/^(\S+)([\s\S]*)$/);
  const firstToken = firstTokenMatch?.[1] || '';
  const restAfterFirstToken = (firstTokenMatch?.[2] || '').trim();

  // Priority 0: Explicit @username or numeric ID in firstToken
  if (/^\d{4,20}$/.test(firstToken)) {
    targetUserId = firstToken;
    content = stripLeadingTargetToken(trimmedRaw, firstToken);
    source = 'user_id';
  } else if (firstToken.startsWith('@')) {
    const validUser = normalizeUsername(firstToken);
    if (!validUser) {
      return {
        ok: false,
        reason: 'whisper_invalid_username_syntax',
        messageText: t(
          lang,
          `⚠️ Invalid Telegram username <code>${escapeHtml(firstToken)}</code>.\nUsernames must start with a letter and be 5–32 characters (letters, digits, underscore).`,
          `⚠️ अमान्य Telegram यूज़रनेम <code>${escapeHtml(firstToken)}</code>।\nयूज़रनेम अक्षर से शुरू होकर 5–32 अक्षरों का होना चाहिए।`
        ),
      };
    }
    targetUsername = validUser;
    content = stripLeadingTargetToken(trimmedRaw, firstToken);
    source = 'telegram_users';
  } else if (firstMentionEntity?.user) {
    if (firstMentionEntity.user.is_bot) {
      return {
        ok: false,
        reason: 'whisper_target_is_bot',
        messageText: t(
          lang,
          '🚫 Cannot send a private whisper to a bot account.',
          '🚫 किसी बॉट अकाउंट को प्राइवेट व्हिस्पर नहीं भेजा जा सकता।'
        ),
      };
    }
    targetUserId = String(firstMentionEntity.user.id);
    targetUsername = firstMentionEntity.user.username || null;
    targetDisplayName = formatTelegramDisplayName(firstMentionEntity.user);
    const afterEntity = msgText.slice(firstMentionEntity.offset + firstMentionEntity.length).trim();
    content = afterEntity;
    source = 'text_mention';
  } else if (message?.reply_to_message?.from) {
    const replied = message.reply_to_message.from;
    if (replied.is_bot) {
      return {
        ok: false,
        reason: 'whisper_reply_target_is_bot',
        messageText: t(
          lang,
          '🚫 You replied to a bot. Reply to a real human group member or specify <code>@username</code>.',
          '🚫 आपने किसी बॉट को रिप्लाई किया है। किसी असली मेंबर को रिप्लाई करें या <code>@username</code> लिखें।'
        ),
      };
    }
    targetUserId = String(replied.id);
    targetUsername = replied.username || null;
    targetDisplayName = formatTelegramDisplayName(replied);
    content = trimmedRaw;
    source = 'reply';
  } else if (trimmedRaw) {
    // Non-empty text without reply, numeric ID, mention entity, or @username -> reject clearly!
    return {
      ok: false,
      reason: 'whisper_missing_recipient',
      messageText: t(
        lang,
        '⚠️ <b>Recipient Required.</b>\nSpecify a real target using one of:\n• <code>/whisper @username Your secret message</code>\n• <code>/whisper 123456789 Your secret message</code>\n• Reply to any member\'s message with <code>/whisper Your secret message</code>',
        '⚠️ <b>प्राप्तकर्ता (Recipient) आवश्यक है।</b>\nइनमें से किसी एक तरीके का उपयोग करें:\n• <code>/whisper @username आपका गुप्त संदेश</code>\n• <code>/whisper 123456789 आपका गुप्त संदेश</code>\n• किसी मेंबर के मैसेज पर रिप्लाई करके <code>/whisper आपका गुप्त संदेश</code> लिखें'
      ),
    };
  }

  if (!targetUserId && !targetUsername) {
    const inlineHint = params.botUsername
      ? `\nInline: <code>@${escapeHtml(params.botUsername)} @username Your secret</code>`
      : '';
    return {
      ok: false,
      reason: 'whisper_create_usage',
      messageText: t(
        lang,
        `⚠️ <b>Usage:</b>\n• <code>/whisper @username &lt;secret message&gt;</code>\n• <code>/create @username &lt;secret message&gt;</code>\n• Reply to a member: <code>/whisper &lt;secret message&gt;</code>${inlineHint}`,
        `⚠️ <b>उपयोग:</b>\n• <code>/whisper @username &lt;गुप्त संदेश&gt;</code>\n• <code>/create @username &lt;गुप्त संदेश&gt;</code>\n• किसी मेंबर को रिप्लाई करके: <code>/whisper &lt;गुप्त संदेश&gt;</code>${inlineHint}`
      ),
    };
  }

  // If user replied to someone AND also explicitly wrote something like `/whisper @someone msg`, keep clean message
  if (source === 'reply' && !content && restAfterFirstToken) {
    content = restAfterFirstToken;
  }

  if (!content) {
    return {
      ok: false,
      reason: 'whisper_missing_content',
      messageText: t(
        lang,
        '⚠️ Please enter the private message text after the recipient.',
        '⚠️ कृपया प्राप्तकर्ता के बाद अपना गुप्त संदेश लिखें।'
      ),
    };
  }

  if (content.length > MAX_WHISPER_CONTENT_LENGTH) {
    return {
      ok: false,
      reason: 'whisper_content_too_long',
      messageText: t(
        lang,
        `⚠️ Whisper exceeds maximum allowed length (${content.length}/${MAX_WHISPER_CONTENT_LENGTH} characters).`,
        `⚠️ व्हिस्पर अधिकतम सीमा (${MAX_WHISPER_CONTENT_LENGTH} अक्षर) से अधिक लंबा है।`
      ),
    };
  }

  // Anti-self / anti-bot checks
  if (targetUserId && SYSTEM_TELEGRAM_IDS.has(targetUserId)) {
    return {
      ok: false,
      reason: 'whisper_system_account_rejected',
      messageText: t(
        lang,
        '🚫 Cannot send a whisper to an anonymous/system Telegram account.',
        '🚫 सिस्टम या अनाम Telegram अकाउंट को व्हिस्पर नहीं भेजा जा सकता।'
      ),
    };
  }
  if (targetUserId && targetUserId === senderTelegramId) {
    return {
      ok: false,
      reason: 'whisper_self_target_rejected',
      messageText: t(
        lang,
        '🚫 You cannot send a private whisper to yourself.',
        '🚫 आप स्वयं को प्राइवेट व्हिस्पर नहीं भेज सकते।'
      ),
    };
  }
  if (
    targetUsername &&
    ((senderUserLower && targetUsername.toLowerCase() === senderUserLower) ||
      (botUserLower && targetUsername.toLowerCase() === botUserLower))
  ) {
    return {
      ok: false,
      reason: 'whisper_self_or_bot_username_rejected',
      messageText: t(
        lang,
        '🚫 Cannot send a whisper to yourself or to the bot.',
        '🚫 आप स्वयं को या बॉट को व्हिस्पर नहीं भेज सकते।'
      ),
    };
  }

  // Verify target against real PostgreSQL tables (telegram_users and group_members) + Telegram Chat API
  let canReceiveDm = false;
  let isBlocked = false;

  if (targetUserId) {
    const [tgRow] = await withDbRetry(() =>
      db
        .select()
        .from(telegramUsers)
        .where(eq(telegramUsers.telegramUserId, targetUserId!))
        .limit(1)
    );
    if (tgRow) {
      canReceiveDm = Boolean(tgRow.canReceiveDm && !tgRow.isBlocked);
      isBlocked = Boolean(tgRow.isBlocked);
      targetUsername = tgRow.username || targetUsername;
      if (!targetDisplayName) {
        targetDisplayName =
          [tgRow.firstName, tgRow.lastName].filter(Boolean).join(' ').trim() ||
          (targetUsername ? `@${targetUsername}` : `User ${targetUserId}`);
      }
    }

    if (params.isGroup) {
      const memberRes = await getTelegramChatMember(params.chatId, targetUserId);
      if (memberRes.ok && memberRes.member) {
        if (memberRes.member.user.is_bot) {
          return {
            ok: false,
            reason: 'whisper_target_is_bot',
            messageText: t(
              lang,
              '🚫 Cannot send a whisper to a bot account.',
              '🚫 बॉट अकाउंट को व्हिस्पर नहीं भेजा जा सकता।'
            ),
          };
        }
        if (memberRes.member.status === 'left' || memberRes.member.status === 'kicked') {
          return {
            ok: false,
            reason: 'whisper_recipient_not_in_group',
            messageText: t(
              lang,
              '⚠️ That user is not an active member of this group.',
              '⚠️ वह यूज़र इस ग्रुप का सक्रिय सदस्य नहीं है।'
            ),
          };
        }
        targetUsername = memberRes.member.user.username || targetUsername;
        if (!targetDisplayName) {
          targetDisplayName = memberRes.member.user.first_name || `User ${targetUserId}`;
        }
      } else if (!tgRow && source === 'user_id') {
        // Also check groupMembers across DB before rejecting unknown numeric ID
        const [knownMember] = await withDbRetry(() =>
          db
            .select()
            .from(groupMembers)
            .where(eq(groupMembers.telegramUserId, targetUserId!))
            .limit(1)
        );
        if (!knownMember) {
          return {
            ok: false,
            reason: 'whisper_unknown_user_id',
            messageText: t(
              lang,
              `⚠️ Cannot verify Telegram User ID <code>${escapeHtml(targetUserId)}</code>.\nThey must be in this group or have started @${escapeHtml(params.botUsername || 'the bot')} first.`,
              `⚠️ Telegram User ID <code>${escapeHtml(targetUserId)}</code> सत्यापित नहीं हो सका।\nयूज़र को इस ग्रुप में होना चाहिए या बॉट में <code>/start</code> करना होगा।`
            ),
          };
        }
        if (knownMember.isBot) {
          return {
            ok: false,
            reason: 'whisper_target_is_bot',
            messageText: t(lang, '🚫 Cannot send a whisper to a bot.', '🚫 बॉट को व्हिस्पर नहीं भेजा जा सकता।'),
          };
        }
        targetUsername = knownMember.username || targetUsername;
        if (!targetDisplayName) {
          targetDisplayName =
            [knownMember.firstName, knownMember.lastName].filter(Boolean).join(' ').trim() ||
            `User ${targetUserId}`;
        }
      }
    } else if (!tgRow && source === 'user_id') {
      const [knownMember] = await withDbRetry(() =>
        db
          .select()
          .from(groupMembers)
          .where(eq(groupMembers.telegramUserId, targetUserId!))
          .limit(1)
      );
      if (!knownMember) {
        return {
          ok: false,
          reason: 'whisper_unknown_user_id',
          messageText: t(
            lang,
            `⚠️ Cannot verify Telegram User ID <code>${escapeHtml(targetUserId)}</code>.\nThey must share a tracked group with the bot or message <code>/start</code> to @${escapeHtml(params.botUsername || 'the bot')} first.`,
            `⚠️ User ID <code>${escapeHtml(targetUserId)}</code> सत्यापित नहीं हो सका।\nयूज़र को किसी ग्रुप में बॉट के साथ होना चाहिए या पहले <code>/start</code> करना होगा।`
          ),
        };
      }
      if (knownMember.isBot) {
        return {
          ok: false,
          reason: 'whisper_target_is_bot',
          messageText: t(lang, '🚫 Cannot send a whisper to a bot.', '🚫 बॉट को व्हिस्पर नहीं भेजा जा सकता।'),
        };
      }
      targetUsername = knownMember.username || targetUsername;
      if (!targetDisplayName) {
        targetDisplayName =
          [knownMember.firstName, knownMember.lastName].filter(Boolean).join(' ').trim() ||
          `User ${targetUserId}`;
      }
    }
  } else if (targetUsername) {
    const cleanLower = targetUsername.toLowerCase();
    const [tgRow] = await withDbRetry(() =>
      db
        .select()
        .from(telegramUsers)
        .where(sql`lower(${telegramUsers.username}) = ${cleanLower}`)
        .limit(1)
    );

    if (tgRow) {
      targetUserId = tgRow.telegramUserId;
      targetUsername = tgRow.username || targetUsername;
      targetDisplayName =
        [tgRow.firstName, tgRow.lastName].filter(Boolean).join(' ').trim() || `@${targetUsername}`;
      canReceiveDm = Boolean(tgRow.canReceiveDm && !tgRow.isBlocked);
      isBlocked = Boolean(tgRow.isBlocked);
      source = 'telegram_users';
    } else {
      // Prefer member in current group first, fallback to any observed group member
      const [groupRow] = await withDbRetry(() =>
        db
          .select()
          .from(groupMembers)
          .where(
            params.isGroup
              ? and(
                  eq(groupMembers.telegramChatId, String(params.chatId)),
                  sql`lower(${groupMembers.username}) = ${cleanLower}`
                )
              : sql`lower(${groupMembers.username}) = ${cleanLower}`
          )
          .limit(1)
      );
      const fallbackMember =
        groupRow ||
        (params.isGroup
          ? (
              await withDbRetry(() =>
                db
                  .select()
                  .from(groupMembers)
                  .where(sql`lower(${groupMembers.username}) = ${cleanLower}`)
                  .limit(1)
              )
            )[0]
          : undefined);

      if (!fallbackMember) {
        const botHandle = params.botUsername ? `@${params.botUsername}` : 'this bot';
        return {
          ok: false,
          reason: 'whisper_unverified_username',
          messageText: t(
            lang,
            `⚠️ <b>Recipient Not Verified:</b> @${escapeHtml(targetUsername)} has not interacted with ${escapeHtml(botHandle)} or sent a message in a tracked group yet.\n\n<b>How to send reliably:</b>\n• Reply directly to their message in a group with <code>/whisper &lt;msg&gt;</code>\n• Use their numeric Telegram User ID\n• Ask them to send <code>/start</code> to ${escapeHtml(botHandle)} once`,
            `⚠️ <b>प्राप्तकर्ता सत्यापित नहीं है:</b> @${escapeHtml(targetUsername)} ने अभी तक ${escapeHtml(botHandle)} के साथ इंटरैक्ट नहीं किया है।\n\n<b>सही तरीका:</b>\n• ग्रुप में उनके मैसेज पर रिप्लाई करके <code>/whisper &lt;संदेश&gt;</code> भेजें\n• या उनका न्यूमेरिक Telegram User ID डालें\n• या उन्हें ${escapeHtml(botHandle)} में <code>/start</code> करने को कहें`
          ),
        };
      }

      if (fallbackMember.isBot) {
        return {
          ok: false,
          reason: 'whisper_target_is_bot',
          messageText: t(lang, '🚫 Cannot send a whisper to a bot account.', '🚫 बॉट अकाउंट को व्हिस्पर नहीं भेजा जा सकता।'),
        };
      }

      targetUserId = fallbackMember.telegramUserId;
      targetUsername = fallbackMember.username || targetUsername;
      targetDisplayName =
        [fallbackMember.firstName, fallbackMember.lastName].filter(Boolean).join(' ').trim() ||
        `@${targetUsername}`;
      source = 'group_members';

      // Check telegramUsers by resolved numeric ID to see if they also have DM opt-in or block
      const [byId] = await withDbRetry(() =>
        db
          .select()
          .from(telegramUsers)
          .where(eq(telegramUsers.telegramUserId, targetUserId!))
          .limit(1)
      );
      if (byId) {
        canReceiveDm = Boolean(byId.canReceiveDm && !byId.isBlocked);
        isBlocked = Boolean(byId.isBlocked);
      }
    }
  }

  if (!targetUserId) {
    return {
      ok: false,
      reason: 'whisper_no_verified_target_id',
      messageText: t(
        lang,
        '⚠️ Could not resolve a verified Telegram recipient ID.',
        '⚠️ सत्यापित प्राप्तकर्ता ID नहीं मिल सकी।'
      ),
    };
  }

  if (targetUserId === senderTelegramId) {
    return {
      ok: false,
      reason: 'whisper_self_target_rejected',
      messageText: t(
        lang,
        '🚫 You cannot send a private whisper to yourself.',
        '🚫 आप स्वयं को प्राइवेट व्हिस्पर नहीं भेज सकते।'
      ),
    };
  }

  if (isBlocked) {
    return {
      ok: false,
      reason: 'whisper_recipient_blocked',
      messageText: t(
        lang,
        '🚫 Recipient account is currently restricted from bot whisper delivery.',
        '🚫 प्राप्तकर्ता अकाउंट बॉट व्हिस्पर डिलीवरी से प्रतिबंधित है।'
      ),
    };
  }

  const recipientQuery = targetUsername ? `@${targetUsername}` : targetUserId;

  return {
    ok: true,
    recipient: {
      recipientQuery,
      recipientTelegramId: targetUserId,
      recipientUsername: targetUsername,
      recipientDisplayName: targetDisplayName || recipientQuery,
      canReceiveDm,
      isBlocked,
      source,
    },
    content,
  };
}

async function deliverPrivateWhisperDm(params: {
  whisperToken: string;
  senderTelegramId: string;
  senderName: string;
  recipientTelegramId: string;
  content: string;
  readNotifications: boolean;
}): Promise<
  | { ok: true; messageId: number }
  | { ok: false; needsBotActivation: boolean; error: string }
> {
  const recipientPrefs = await getUserWhisperPrefs(params.recipientTelegramId);
  const recipientLang = recipientPrefs.language;
  const dmText = [
    '<blockquote>',
    '╭━━━━━━━━━━━━━━━━━━━━╮',
    `🤫 <b>${t(recipientLang, 'PRIVATE WHISPER RECEIVED', 'नया प्राइवेट व्हिस्पर प्राप्त हुआ')}</b>`,
    '╰━━━━━━━━━━━━━━━━━━━━╯',
    '',
    `👤 <b>${t(recipientLang, 'From', 'भेजने वाला')}:</b> ${escapeHtml(params.senderName)}`,
    `🔑 <b>Token:</b> <code>${escapeHtml(params.whisperToken)}</code>`,
    '',
    `💬 <b>${t(recipientLang, 'Secret Message', 'गुप्त संदेश')}:</b>`,
    escapeHtml(params.content),
    '',
    '━━━━━━━━━━━━━━━━━━━━',
    t(
      recipientLang,
      '🔒 <i>Delivered privately to your Telegram DM. Tap below to confirm read or delete.</i>',
      '🔒 <i>यह संदेश केवल आपके प्राइवेट DM में भेजा गया है। पढ़ने की पुष्टि करें या डिलीट करें।</i>'
    ),
    '⚡ <b>KRISH GROUP RANKING PRO</b>',
    '</blockquote>',
  ].join('\n');

  const sendRes = await sendTelegramMessage({
    chatId: params.recipientTelegramId,
    parseMode: 'HTML',
    text: dmText,
    replyMarkup: {
      inline_keyboard: [
        [
          {
            text: t(recipientLang, '✅ Confirm Read', '✅ पढ़ा हुआ चिह्नित करें'),
            callback_data: `whisper:open:${params.whisperToken}`,
          },
          {
            text: t(recipientLang, '🗑️ Delete Whisper', '🗑️ डिलीट करें'),
            callback_data: `whisper:delete:${params.whisperToken}`,
          },
        ],
      ],
    },
  });

  if (sendRes.ok) {
    // Confirm DM capability in telegramUsers
    await withDbRetry(() =>
      db
        .update(telegramUsers)
        .set({ canReceiveDm: true, updatedAt: new Date() })
        .where(eq(telegramUsers.telegramUserId, params.recipientTelegramId))
    ).catch(() => {});
    return { ok: true, messageId: sendRes.messageId };
  }

  const needsActivation = isExpectedTelegramChatInaccessibleError(
    sendRes.errorCode,
    sendRes.error
  );
  if (needsActivation) {
    await withDbRetry(() =>
      db
        .update(telegramUsers)
        .set({ canReceiveDm: false, updatedAt: new Date() })
        .where(eq(telegramUsers.telegramUserId, params.recipientTelegramId))
    ).catch(() => {});
  }

  return {
    ok: false,
    needsBotActivation: needsActivation,
    error: sendRes.error,
  };
}

async function notifySenderReadReceipt(params: {
  whisper: typeof whispers.$inferSelect;
  readerName: string;
}): Promise<boolean> {
  if (!params.whisper.readNotifications) return false;
  if (
    !params.whisper.senderTelegramId ||
    params.whisper.senderTelegramId === '0' ||
    params.whisper.senderTelegramId === params.whisper.recipientTelegramId
  ) {
    return false;
  }

  // Respect recipient's privacy preference (if recipient turned Read Notifications OFF, do NOT notify sender)
  if (params.whisper.recipientTelegramId) {
    const readerPrefs = await getUserWhisperPrefs(params.whisper.recipientTelegramId);
    if (!readerPrefs.readNotifications) {
      return false;
    }
  }

  const senderPrefs = await getUserWhisperPrefs(params.whisper.senderTelegramId);
  const receiptText = [
    '<blockquote>',
    `👁️ <b>${t(senderPrefs.language, 'WHISPER READ RECEIPT', 'व्हिस्पर रीड रसीद')}</b>`,
    '',
    t(
      senderPrefs.language,
      `• Recipient <b>${escapeHtml(params.readerName)}</b> opened your private whisper.`,
      `• <b>${escapeHtml(params.readerName)}</b> ने आपका प्राइवेट व्हिस्पर पढ़ लिया है।`
    ),
    `• Target: <b>${escapeHtml(params.whisper.recipientQuery)}</b>`,
    `• Token: <code>${escapeHtml(params.whisper.whisperToken)}</code>`,
    `• Opened At: <code>${new Date().toISOString().replace('T', ' ').slice(0, 19)} UTC</code>`,
    '</blockquote>',
  ].join('\n');

  const res = await sendTelegramMessage({
    chatId: params.whisper.senderTelegramId,
    parseMode: 'HTML',
    text: receiptText,
  });
  return res.ok;
}

function isUserAuthorizedRecipient(
  whisper: {
    recipientTelegramId: string | null;
    recipientQuery: string;
  },
  user?: { id?: number; username?: string }
): boolean {
  if (!user?.id) return false;
  if (whisper.recipientTelegramId) {
    return String(user.id) === String(whisper.recipientTelegramId);
  }
  const normalizedTarget = normalizeUsername(whisper.recipientQuery);
  const normalizedCaller = normalizeUsername(user.username);
  if (normalizedTarget && normalizedCaller) {
    return normalizedTarget.toLowerCase() === normalizedCaller.toLowerCase();
  }
  return false;
}

async function openWhisperForRecipient(params: {
  whisper: typeof whispers.$inferSelect;
  caller: {
    id: number;
    first_name?: string;
    last_name?: string;
    username?: string;
  };
}): Promise<{
  ok: boolean;
  reason: string;
  whisper?: typeof whispers.$inferSelect;
  receiptSent?: boolean;
}> {
  const { whisper, caller } = params;
  if (!isUserAuthorizedRecipient(whisper, caller)) {
    return { ok: false, reason: 'unauthorized_recipient' };
  }
  if (whisper.status === 'cancelled') {
    return { ok: false, reason: 'whisper_cancelled' };
  }

  const now = new Date();
  const isFirstOpen = whisper.status !== 'opened';
  const resolvedRecipientId = whisper.recipientTelegramId || String(caller.id);

  let updated = whisper;
  if (isFirstOpen || !whisper.recipientTelegramId) {
    const [row] = await withDbRetry(() =>
      db
        .update(whispers)
        .set({
          status: 'opened',
          recipientTelegramId: resolvedRecipientId,
          openedAt: whisper.openedAt || now,
        })
        .where(eq(whispers.whisperToken, whisper.whisperToken))
        .returning()
    );
    if (row) updated = row;

    await syncWhisperToFirestore({
      whisperToken: updated.whisperToken,
      senderTelegramId: updated.senderTelegramId,
      senderName: updated.senderName,
      recipientQuery: updated.recipientQuery,
      recipientTelegramId: updated.recipientTelegramId,
      recipientUsername: caller.username || normalizeUsername(updated.recipientQuery),
      content: updated.content,
      status: 'opened',
      readNotifications: updated.readNotifications,
      deliveryMode: 'dm',
      openedAt: updated.openedAt || now,
    });
  }

  let receiptSent = false;
  if (isFirstOpen) {
    receiptSent = await notifySenderReadReceipt({
      whisper: updated,
      readerName: formatTelegramDisplayName(caller),
    });
  }

  return { ok: true, reason: 'opened', whisper: updated, receiptSent };
}

async function sendWhisperListMessage(params: {
  chatId: number | string;
  messageId?: number;
  isGroup: boolean;
  tgUserId: string;
  requester: string;
  editMode?: boolean;
}): Promise<{ ok: boolean; error?: string }> {
  const prefs = await getUserWhisperPrefs(params.tgUserId);
  const lang = prefs.language;

  if (params.isGroup) {
    const botInfo = await getVerifiedBotInfo();
    const botUsername = botInfo?.username || 'cchatfightbot';
    const text = formatWhisperCard({
      commandLabel: 'list',
      requester: params.requester,
      status: 'PRIVACY PROTECTED',
      body: t(
        lang,
        '🔒 For privacy protection, your private whisper history and secret snippets are never shown in group chats.\n\nTap below to view your whisper list safely in Bot DM.',
        '🔒 आपकी गोपनीयता के लिए आपके प्राइवेट व्हिस्पर की सूची ग्रुप चैट में नहीं दिखाई जाती।\n\nनीचे क्लिक करके Bot DM में सुरक्षित रूप से देखें।'
      ),
    });
    const sent = await sendTelegramMessage({
      chatId: params.chatId,
      replyToMessageId: params.messageId,
      parseMode: 'HTML',
      text,
      replyMarkup: {
        inline_keyboard: [
          [
            {
              text: t(lang, '🔒 Open My Whispers in DM', '🔒 Bot DM में देखें'),
              url: `https://t.me/${botUsername}?start=whisper_list`,
            },
          ],
        ],
      },
    });
    return { ok: sent.ok, error: sent.ok ? undefined : sent.error };
  }

  let userWhispers: Array<typeof whispers.$inferSelect> = [];
  try {
    userWhispers = await withDbRetry(() =>
      db
        .select()
        .from(whispers)
        .where(eq(whispers.senderTelegramId, params.tgUserId))
        .orderBy(desc(whispers.createdAt))
        .limit(10)
    );
  } catch (err) {
    const text = formatWhisperCard({
      commandLabel: 'list',
      requester: params.requester,
      status: 'ERROR',
      body: `❌ ${escapeHtml(err instanceof Error ? err.message : 'Failed to load whispers from database.')}`,
    });
    if (params.editMode && params.messageId) {
      await editTelegramMessageText({
        chatId: params.chatId,
        messageId: params.messageId,
        parseMode: 'HTML',
        text,
      });
      return { ok: false, error: 'db_query_failed' };
    }
    const sent = await sendTelegramMessage({ chatId: params.chatId, parseMode: 'HTML', text });
    return { ok: sent.ok, error: sent.ok ? undefined : sent.error };
  }

  const lines: string[] = [
    `📋 <b>${t(lang, 'Your Created Whispers', 'आपके द्वारा बनाए गए व्हिस्पर')} (${userWhispers.length})</b>`,
    '',
  ];

  if (userWhispers.length === 0) {
    lines.push(
      t(
        lang,
        '<i>You have no whispers yet. Create one with <code>/whisper @username secret</code>.</i>',
        '<i>अभी कोई व्हिस्पर नहीं है। <code>/whisper @username संदेश</code> से नया बनाएं।</i>'
      )
    );
  } else {
    userWhispers.forEach((w, idx) => {
      const preview =
        w.content.length > 36 ? `${w.content.slice(0, 36)}…` : w.content;
      lines.push(
        `${idx + 1}. To <b>${escapeHtml(w.recipientQuery)}</b> [<code>${escapeHtml(w.status.toUpperCase())}</code>]\n   <i>"${escapeHtml(preview)}"</i>\n   Token: <code>${escapeHtml(w.whisperToken)}</code> · <code>/deletewhisper ${escapeHtml(w.whisperToken)}</code>`
      );
    });
  }

  const replyMarkup = {
    inline_keyboard: [
      [
        { text: t(lang, '🔄 Refresh', '🔄 रिफ्रेश'), callback_data: 'whisper:list:refresh' },
        { text: t(lang, '❌ Close', '❌ बंद करें'), callback_data: 'whisper:close' },
      ],
    ],
  };

  const text = formatWhisperCard({
    commandLabel: 'list',
    requester: params.requester,
    status: 'SUCCESS',
    body: lines.join('\n'),
  });

  if (params.editMode && params.messageId) {
    const edited = await editTelegramMessageText({
      chatId: params.chatId,
      messageId: params.messageId,
      parseMode: 'HTML',
      text,
      replyMarkup,
    });
    return { ok: edited };
  }

  const sent = await sendTelegramMessage({
    chatId: params.chatId,
    parseMode: 'HTML',
    text,
    replyMarkup,
  });
  return { ok: sent.ok, error: sent.ok ? undefined : sent.error };
}

export async function handleWhisperStartDeepLink(params: {
  startPayload: string;
  message: BroadcastCommandMessage;
}): Promise<{
  handled: boolean;
  failed?: boolean;
  reason: string;
  replyMessageId?: number;
}> {
  const payload = params.startPayload.trim();
  const chatId = params.message.chat.id;
  const from = params.message.from;
  const requester = formatTelegramDisplayName(from);

  if (payload === 'whisper_list') {
    const listRes = await sendWhisperListMessage({
      chatId,
      isGroup: params.message.chat.type === 'group' || params.message.chat.type === 'supergroup',
      tgUserId: from?.id ? String(from.id) : '0',
      requester,
      editMode: false,
    });
    return {
      handled: true,
      failed: !listRes.ok,
      reason: listRes.ok ? 'whisper_deeplink_list' : 'whisper_deeplink_list_failed',
    };
  }

  const token = payload.replace(/^whisper_/, '').trim();
  if (!token || !/^[a-zA-Z0-9_\-]{6,64}$/.test(token) || !from?.id) {
    const sent = await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      text: formatWhisperCard({
        commandLabel: 'start',
        requester,
        status: 'ERROR',
        body: '⚠️ Invalid or malformed whisper token.',
      }),
    });
    return {
      handled: true,
      failed: !sent.ok,
      reason: 'whisper_deeplink_invalid_token',
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  const recipientPrefs = await getUserWhisperPrefs(String(from.id));
  const lang = recipientPrefs.language;

  let whisperRow: typeof whispers.$inferSelect | undefined;
  try {
    const [row] = await withDbRetry(() =>
      db
        .select()
        .from(whispers)
        .where(eq(whispers.whisperToken, token))
        .limit(1)
    );
    whisperRow = row;
  } catch (err) {
    const sent = await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      text: formatWhisperCard({
        commandLabel: 'start',
        requester,
        status: 'ERROR',
        body: `❌ Database error loading whisper: ${escapeHtml(err instanceof Error ? err.message : String(err))}`,
      }),
    });
    return {
      handled: true,
      failed: !sent.ok,
      reason: 'whisper_deeplink_db_error',
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  if (!whisperRow) {
    // Also check in-memory pending inline draft fallback if BotFather inlinefeedback wasn't enabled
    const draft = pendingInlineDrafts.get(token);
    if (!draft) {
      const sent = await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        text: formatWhisperCard({
          commandLabel: 'start',
          requester,
          status: 'NOT FOUND',
          body: t(
            lang,
            `⚠️ Whisper <code>${escapeHtml(token)}</code> was not found or was deleted by its creator.`,
            `⚠️ व्हिस्पर <code>${escapeHtml(token)}</code> नहीं मिला या भेजने वाले द्वारा डिलीट कर दिया गया है।`
          ),
        }),
      });
      return {
        handled: true,
        failed: !sent.ok,
        reason: 'whisper_deeplink_not_found',
        replyMessageId: sent.ok ? sent.messageId : undefined,
      };
    }

    const [inserted] = await withDbRetry(() =>
      db
        .insert(whispers)
        .values({
          whisperToken: draft.whisperToken,
          senderTelegramId: draft.senderTelegramId,
          senderName: draft.senderName,
          recipientQuery: draft.recipientQuery,
          recipientTelegramId: draft.recipientTelegramId,
          content: draft.content,
          status: 'pending',
          readNotifications: draft.readNotifications,
        })
        .onConflictDoNothing()
        .returning()
    );
    whisperRow = inserted;
    if (!whisperRow) {
      const [existingRow] = await withDbRetry(() =>
        db.select().from(whispers).where(eq(whispers.whisperToken, token)).limit(1)
      );
      whisperRow = existingRow;
    }
  }

  if (!whisperRow) {
    return { handled: true, failed: true, reason: 'whisper_deeplink_not_found' };
  }

  if (whisperRow.status === 'cancelled') {
    const sent = await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      text: formatWhisperCard({
        commandLabel: 'start',
        requester,
        status: 'CANCELLED',
        body: t(
          lang,
          '🚫 This whisper was cancelled by the sender before opening.',
          '🚫 यह व्हिस्पर खोलने से पहले भेजने वाले द्वारा रद्द कर दिया गया था।'
        ),
      }),
    });
    return {
      handled: true,
      failed: !sent.ok,
      reason: 'whisper_deeplink_cancelled',
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  const openRes = await openWhisperForRecipient({
    whisper: whisperRow,
    caller: from,
  });

  if (!openRes.ok) {
    const deniedText = formatWhisperCard({
      commandLabel: 'start',
      requester,
      status: 'ACCESS DENIED',
      body: t(
        lang,
        `🔒 <b>Privacy Protected:</b> Only the intended recipient (<b>${escapeHtml(whisperRow.recipientQuery)}</b>) can unlock and read this whisper.`,
        `🔒 <b>गोपनीयता सुरक्षित:</b> यह व्हिस्पर केवल निर्धारित प्राप्तकर्ता (<b>${escapeHtml(whisperRow.recipientQuery)}</b>) ही पढ़ सकता है।`
      ),
    });
    const sent = await sendTelegramMessage({ chatId, parseMode: 'HTML', text: deniedText });
    return {
      handled: true,
      failed: !sent.ok,
      reason: 'whisper_deeplink_unauthorized',
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  const opened = openRes.whisper || whisperRow;
  const revealedText = formatWhisperCard({
    commandLabel: 'whisper',
    requester,
    status: 'UNLOCKED & OPENED',
    body: [
      `👤 <b>${t(lang, 'From', 'भेजने वाला')}:</b> ${escapeHtml(opened.senderName)}`,
      `🔑 <b>Token:</b> <code>${escapeHtml(opened.whisperToken)}</code>`,
      '',
      `💬 <b>${t(lang, 'Private Message', 'गुप्त संदेश')}:</b>`,
      escapeHtml(opened.content),
      '',
      openRes.receiptSent
        ? `👁️ <i>${t(lang, 'Read receipt sent to sender.', 'भेजने वाले को रीड रसीद भेज दी गई।')}</i>`
        : '',
    ]
      .filter(Boolean)
      .join('\n'),
  });

  const sent = await sendTelegramMessage({
    chatId,
    parseMode: 'HTML',
    text: revealedText,
    replyMarkup: {
      inline_keyboard: [
        [
          {
            text: t(lang, '🗑️ Delete from History', '🗑️ इतिहास से हटाएं'),
            callback_data: `whisper:delete:${opened.whisperToken}`,
          },
        ],
      ],
    },
  });

  return {
    handled: true,
    failed: !sent.ok,
    reason: 'whisper_deeplink_opened',
    replyMessageId: sent.ok ? sent.messageId : undefined,
  };
}

export async function handleWhisperCommand(params: {
  command: string;
  args: string[];
  rawArgsText: string;
  message: BroadcastCommandMessage;
}): Promise<{
  handled: boolean;
  failed?: boolean;
  reason: string;
  command: string;
  replyMessageId?: number;
}> {
  const { command, rawArgsText, message } = params;
  const chatId = message.chat.id;
  const messageId = message.message_id;
  const isGroup = message.chat.type === 'group' || message.chat.type === 'supergroup';
  const from = message.from;
  const tgUserId = from?.id ? String(from.id) : '0';
  const userName = formatTelegramDisplayName(from);

  const prefs = await getUserWhisperPrefs(tgUserId);
  const lang = prefs.language;

  switch (command) {
    case 'whispersystemaudit': {
      // Defense-in-depth strict admin/owner gate
      const [ownerOk, adminCheck] = await Promise.all([
        from?.id ? isBotOwner(from.id, from.username).catch(() => false) : Promise.resolve(false),
        from?.id
          ? isAuthorizedTelegramAdmin(from.id, from.username).catch(() => ({ authorized: false }))
          : Promise.resolve({ authorized: false }),
      ]);
      if (!ownerOk && !adminCheck.authorized) {
        const denied = await sendTelegramMessage({
          chatId,
          replyToMessageId: isGroup ? messageId : undefined,
          parseMode: 'HTML',
          text: formatWhisperCard({
            commandLabel: command,
            requester: userName,
            status: 'FORBIDDEN',
            body: '🚫 Administrator authorization required for <code>/whispersystemaudit</code>.',
          }),
        });
        return {
          handled: true,
          failed: !denied.ok,
          reason: 'whispersystemaudit_forbidden',
          command,
          replyMessageId: denied.ok ? denied.messageId : undefined,
        };
      }

      let pgStatus = '❌ PostgreSQL unreachable';
      let whispersTableOk = false;
      let prefsTableOk = false;
      let whisperCounts = { total: 0, pending: 0, delivered: 0, opened: 0, cancelled: 0 };

      try {
        await withDbRetry(() => db.execute(sql`SELECT 1`));
        pgStatus = '✅ PostgreSQL reachable';
        const tblRes = await withDbRetry(() =>
          db.execute(sql`
            SELECT
              EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'whispers') AS has_whispers,
              EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'user_preferences') AS has_prefs
          `)
        );
        const firstRow = tblRes.rows?.[0] as
          | { has_whispers?: boolean; has_prefs?: boolean }
          | undefined;
        whispersTableOk = Boolean(firstRow?.has_whispers);
        prefsTableOk = Boolean(firstRow?.has_prefs);

        if (whispersTableOk) {
          const statRows = await withDbRetry(() =>
            db
              .select({ status: whispers.status, cnt: sql<number>`count(*)::int` })
              .from(whispers)
              .groupBy(whispers.status)
          );
          for (const r of statRows) {
            whisperCounts.total += r.cnt;
            if (r.status === 'pending') whisperCounts.pending = r.cnt;
            if (r.status === 'delivered') whisperCounts.delivered = r.cnt;
            if (r.status === 'opened') whisperCounts.opened = r.cnt;
            if (r.status === 'cancelled') whisperCounts.cancelled = r.cnt;
          }
        }
      } catch (err) {
        pgStatus = `❌ PostgreSQL error: ${err instanceof Error ? err.message : String(err)}`;
      }

      const [fsHealth, botInfo] = await Promise.all([
        checkWhisperFirebaseHealth(),
        getVerifiedBotInfo(true),
      ]);

      const expectedCommands = [
        'create',
        'whisper',
        'list',
        'deletewhisper',
        'whisperstats',
        'whisperprivacy',
        'lang',
        'cancel',
        'whispercancel',
        'whisperhelp',
        'whispersystemaudit',
      ];
      const missingCmds = expectedCommands.filter((c) => !ALL_BOT_COMMAND_NAMES.has(c));

      const fsLine = fsHealth.ok
        ? `✅ Firestore connected (<code>${escapeHtml(fsHealth.databaseId)}</code>)`
        : fsHealth.permissionDenied
        ? `❌ Firestore blocked: <b>7 PERMISSION_DENIED</b> on <code>${escapeHtml(fsHealth.databaseId)}</code> (IAM role <code>roles/datastore.user</code> missing for server service account or Starter Tier restriction)`
        : `❌ Firestore error: ${escapeHtml(fsHealth.error || 'Unknown error')}`;

      const tgLine = botInfo
        ? `✅ Bot API connected (@${escapeHtml(botInfo.username || 'unknown')}) · Inline Mode: <b>${botInfo.supports_inline_queries ? 'ENABLED ✅' : 'DISABLED in @BotFather ⚠️'}</b>`
        : '❌ Telegram Bot API unreachable';

      const regLine =
        missingCmds.length === 0
          ? `✅ Registered Whisper commands: <b>${expectedCommands.length}/${expectedCommands.length}</b>`
          : `⚠️ Missing commands: ${missingCmds.map((c) => `<code>/${escapeHtml(c)}</code>`).join(', ')}`;

      const auditBody = [
        `• ${pgStatus}`,
        `• Tables: whispers=<b>${whispersTableOk ? '✅' : '❌'}</b> · user_preferences=<b>${prefsTableOk ? '✅' : '❌'}</b>`,
        `• Whisper Records: <b>${whisperCounts.total}</b> (pending: ${whisperCounts.pending}, delivered: ${whisperCounts.delivered}, opened: ${whisperCounts.opened}, cancelled: ${whisperCounts.cancelled})`,
        `• ${fsLine}`,
        `• ${tgLine}`,
        `• ${regLine}`,
      ].join('\n');

      const auditStatus =
        whispersTableOk && prefsTableOk && fsHealth.ok && botInfo && missingCmds.length === 0
          ? 'ALL SYSTEMS OPERATIONAL'
          : 'PARTIAL — ACTION REQUIRED';

      const sent = await sendTelegramMessage({
        chatId,
        replyToMessageId: isGroup ? messageId : undefined,
        parseMode: 'HTML',
        text: formatWhisperCard({
          commandLabel: command,
          requester: userName,
          status: auditStatus,
          body: auditBody,
        }),
      });
      return {
        handled: true,
        failed: !sent.ok,
        reason: 'whispersystemaudit_executed',
        command,
        replyMessageId: sent.ok ? sent.messageId : undefined,
      };
    }

    case 'create':
    case 'whisper': {
      const botInfo = await getVerifiedBotInfo();
      const botUsername = botInfo?.username || null;

      const resolved = await resolveWhisperRecipient({
        chatId,
        isGroup,
        senderTelegramId: tgUserId,
        senderUsername: from?.username,
        botUsername,
        rawArgsText,
        message,
        lang,
      });

      if (!resolved.ok) {
        const sent = await sendTelegramMessage({
          chatId,
          replyToMessageId: isGroup ? messageId : undefined,
          parseMode: 'HTML',
          text: formatWhisperCard({
            commandLabel: command,
            requester: userName,
            status: 'VALIDATION FAILED',
            body: resolved.messageText,
          }),
        });
        return {
          handled: true,
          failed: !sent.ok,
          reason: resolved.reason,
          command,
          replyMessageId: sent.ok ? sent.messageId : undefined,
        };
      }

      const { recipient, content } = resolved;

      // Group privacy protection: immediately attempt to wipe secret command message from group chat
      let groupDeleteNote = '';
      if (isGroup) {
        const delRes = await deleteTelegramMessage({ chatId, messageId });
        groupDeleteNote = delRes.ok
          ? t(
              lang,
              '🔒 Original command containing your secret was removed from group history.',
              '🔒 गोपनीयता के लिए आपका मूल संदेश ग्रुप से हटा दिया गया है।'
            )
          : t(
              lang,
              '⚠️ Bot lacks Delete Messages permission in this group, so your command remained visible. Grant Delete Messages admin permission or compose in Bot DM.',
              '⚠️ बॉट के पास इस ग्रुप में मैसेज डिलीट करने की अनुमति नहीं है। बेहतर गोपनीयता के लिए Bot DM से <code>/whisper</code> भेजें।'
            );
      }

      const token = crypto.randomBytes(8).toString('hex');
      const now = new Date();

      // Persist in PostgreSQL BEFORE claiming creation or attempting delivery
      let insertedRow: typeof whispers.$inferSelect;
      try {
        const [row] = await withDbRetry(() =>
          db
            .insert(whispers)
            .values({
              whisperToken: token,
              senderTelegramId: tgUserId,
              senderName: userName,
              recipientQuery: recipient.recipientQuery,
              recipientTelegramId: recipient.recipientTelegramId,
              content,
              status: 'pending',
              readNotifications: prefs.readNotifications,
            })
            .returning()
        );
        if (!row) {
          throw new Error('PostgreSQL insert did not return the created whisper record.');
        }
        insertedRow = row;
      } catch (dbErr) {
        const errMsg = dbErr instanceof Error ? dbErr.message : String(dbErr);
        console.error('[Whisper] Create DB error:', dbErr);
        const sent = await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          text: formatWhisperCard({
            commandLabel: command,
            requester: userName,
            status: 'ERROR',
            body: `❌ <b>Failed to persist whisper:</b> ${escapeHtml(errMsg)}`,
          }),
        });
        return {
          handled: true,
          failed: true,
          reason: 'whisper_create_db_failed',
          command,
          replyMessageId: sent.ok ? sent.messageId : undefined,
        };
      }

      // Attempt real private DM delivery to recipient
      const dmResult = await deliverPrivateWhisperDm({
        whisperToken: token,
        senderTelegramId: tgUserId,
        senderName: userName,
        recipientTelegramId: recipient.recipientTelegramId,
        content,
        readNotifications: prefs.readNotifications,
      });

      const finalStatus: 'pending' | 'delivered' = dmResult.ok ? 'delivered' : 'pending';
      if (dmResult.ok) {
        await withDbRetry(() =>
          db
            .update(whispers)
            .set({ status: 'delivered' })
            .where(eq(whispers.whisperToken, token))
        ).catch((err) => console.warn('[Whisper] Status update to delivered warning:', err));
      }

      // Real Firestore persistence sync
      const fsSync = await syncWhisperToFirestore({
        whisperToken: token,
        senderTelegramId: insertedRow.senderTelegramId,
        senderName: insertedRow.senderName,
        recipientQuery: insertedRow.recipientQuery,
        recipientTelegramId: insertedRow.recipientTelegramId,
        recipientUsername: recipient.recipientUsername,
        content: insertedRow.content,
        status: finalStatus,
        readNotifications: insertedRow.readNotifications,
        deliveryMode: dmResult.ok ? 'dm' : 'group_deeplink',
        openedAt: null,
        isNew: true,
      });

      const safeBotUsername = botUsername || 'cchatfightbot';
      const deepLinkUrl = `https://t.me/${safeBotUsername}?start=whisper_${token}`;
      const targetDisplay = buildTargetLabel({
        recipientQuery: recipient.recipientQuery,
        recipientUsername: recipient.recipientUsername,
        recipientDisplayName: recipient.recipientDisplayName,
        recipientTelegramId: recipient.recipientTelegramId,
      });

      const deliveryLine = dmResult.ok
        ? t(
            lang,
            '📩 <b>Private DM Delivery:</b> Sent directly to recipient\'s Telegram DM ✅',
            '📩 <b>प्राइवेट DM डिलीवरी:</b> प्राप्तकर्ता के Telegram DM में सफलतापूर्वक भेज दिया गया ✅'
          )
        : dmResult.needsBotActivation
        ? t(
            lang,
            `⏳ <b>Awaiting Recipient Activation:</b> Recipient has not started @${escapeHtml(safeBotUsername)} in DM yet. Share the secure open button below — only <b>${escapeHtml(targetDisplay)}</b> can unlock it.`,
            `⏳ <b>प्राप्तकर्ता सक्रियण बाकी:</b> प्राप्तकर्ता ने अभी @${escapeHtml(safeBotUsername)} में <code>/start</code> नहीं किया है। वे नीचे दिए गए बटन से केवल अपने अकाउंट से इसे खोल सकते हैं।`
          )
        : `⚠️ <b>DM Delivery Failed:</b> ${escapeHtml(dmResult.error)} — ${t(lang, 'recipient can still unlock via the secure link below.', 'प्राप्तकर्ता नीचे दिए लिंक से खोल सकता है।')}`;

      const fsLine = fsSync.ok
        ? '🔥 <b>Firebase Sync:</b> Synced ✅'
        : fsSync.permissionDenied
        ? '⚠️ <b>Firebase Sync:</b> Blocked by Firestore IAM (<code>7 PERMISSION_DENIED</code>)'
        : `⚠️ <b>Firebase Sync:</b> Failed (${escapeHtml(fsSync.error || 'Error')})`;

      const bodyLines = [
        `✅ <b>${t(lang, 'Whisper Saved & Secured', 'व्हिस्पर सुरक्षित रूप से सहेजा गया')}</b>`,
        `• ${t(lang, 'Recipient', 'प्राप्तकर्ता')}: <b>${escapeHtml(targetDisplay)}</b> (Verified ✅)`,
        `• Token: <code>${escapeHtml(token)}</code>`,
        `• ${deliveryLine}`,
        `• ${fsLine}`,
        groupDeleteNote ? `• ${groupDeleteNote}` : '',
      ].filter(Boolean);

      const inlineRows: Array<Array<Record<string, string>>> = [];
      if (!dmResult.ok) {
        inlineRows.push([
          {
            text: t(lang, '🔒 Open Private Whisper', '🔒 प्राइवेट व्हिस्पर खोलें'),
            url: deepLinkUrl,
          },
        ]);
      }
      inlineRows.push([
        {
          text: t(lang, '❌ Cancel Whisper', '❌ व्हिस्पर रद्द करें'),
          callback_data: `whisper:cancel:${token}`,
        },
      ]);

      const confirmationText = formatWhisperCard({
        commandLabel: command,
        requester: userName,
        status: dmResult.ok ? 'DELIVERED PRIVATELY' : 'AWAITING RECIPIENT OPEN',
        body: bodyLines.join('\n'),
      });

      const sent = await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        text: confirmationText,
        replyMarkup: { inline_keyboard: inlineRows },
      });

      return {
        handled: true,
        failed: !sent.ok,
        reason: dmResult.ok ? 'whisper_delivered_dm' : 'whisper_created_pending_activation',
        command,
        replyMessageId: sent.ok ? sent.messageId : undefined,
      };
    }

    case 'list': {
      const listRes = await sendWhisperListMessage({
        chatId,
        messageId,
        isGroup,
        tgUserId,
        requester: userName,
        editMode: false,
      });
      return {
        handled: true,
        failed: !listRes.ok,
        reason: listRes.ok ? 'whisper_list_executed' : 'whisper_list_failed',
        command,
      };
    }

    case 'deletewhisper': {
      const token = rawArgsText.trim();
      if (!token) {
        const sent = await sendTelegramMessage({
          chatId,
          replyToMessageId: isGroup ? messageId : undefined,
          parseMode: 'HTML',
          text: formatWhisperCard({
            commandLabel: command,
            requester: userName,
            status: 'ERROR',
            body: t(
              lang,
              '⚠️ <b>Usage:</b> <code>/deletewhisper &lt;token&gt;</code>',
              '⚠️ <b>उपयोग:</b> <code>/deletewhisper &lt;token&gt;</code>'
            ),
          }),
        });
        return {
          handled: true,
          failed: !sent.ok,
          reason: 'deletewhisper_usage',
          command,
          replyMessageId: sent.ok ? sent.messageId : undefined,
        };
      }

      let deleted = false;
      let dbError: string | null = null;
      try {
        const res = await withDbRetry(() =>
          db
            .delete(whispers)
            .where(
              and(
                eq(whispers.whisperToken, token),
                or(
                  eq(whispers.senderTelegramId, tgUserId),
                  eq(whispers.recipientTelegramId, tgUserId)
                )
              )
            )
            .returning({ id: whispers.id })
        );
        deleted = res.length > 0;
      } catch (err) {
        dbError = err instanceof Error ? err.message : String(err);
      }

      if (deleted) {
        await deleteWhisperFromFirestore(token);
      }

      const body = dbError
        ? `❌ Database error: ${escapeHtml(dbError)}`
        : deleted
        ? t(
            lang,
            `🗑️ Whisper token <code>${escapeHtml(token)}</code> permanently deleted.`,
            `🗑️ व्हिस्पर टोकन <code>${escapeHtml(token)}</code> स्थायी रूप से डिलीट कर दिया गया।`
          )
        : t(
            lang,
            '⚠️ Whisper not found or you are not authorized to delete it.',
            '⚠️ व्हिस्पर नहीं मिला या आपको इसे डिलीट करने की अनुमति नहीं है।'
          );

      const sent = await sendTelegramMessage({
        chatId,
        replyToMessageId: isGroup ? messageId : undefined,
        parseMode: 'HTML',
        text: formatWhisperCard({
          commandLabel: command,
          requester: userName,
          status: deleted ? 'SUCCESS' : 'ERROR',
          body,
        }),
      });
      return {
        handled: true,
        failed: !sent.ok || Boolean(dbError),
        reason: deleted ? 'deletewhisper_ok' : 'deletewhisper_not_found',
        command,
        replyMessageId: sent.ok ? sent.messageId : undefined,
      };
    }

    case 'whisperstats': {
      const stats = { total: 0, pending: 0, delivered: 0, opened: 0, cancelled: 0 };
      let dbError: string | null = null;
      try {
        const rows = await withDbRetry(() =>
          db
            .select({
              status: whispers.status,
              cnt: sql<number>`count(*)::int`,
            })
            .from(whispers)
            .where(eq(whispers.senderTelegramId, tgUserId))
            .groupBy(whispers.status)
        );
        for (const r of rows) {
          stats.total += r.cnt;
          if (r.status === 'pending') stats.pending = r.cnt;
          if (r.status === 'delivered') stats.delivered = r.cnt;
          if (r.status === 'opened') stats.opened = r.cnt;
          if (r.status === 'cancelled') stats.cancelled = r.cnt;
        }
      } catch (err) {
        dbError = err instanceof Error ? err.message : String(err);
      }

      const body = dbError
        ? `❌ Failed to query whisper stats: ${escapeHtml(dbError)}`
        : [
            `📊 <b>${t(lang, 'Your Personal Whisper Statistics', 'आपके व्हिस्पर आंकड़े')}</b>`,
            `• ${t(lang, 'Total Created', 'कुल बनाए गए')}: <b>${stats.total}</b>`,
            `• ${t(lang, 'Delivered to DM', 'DM में डिलीवर हुए')}: <b>${stats.delivered}</b>`,
            `• ${t(lang, 'Pending Activation', 'प्रतीक्षित')}: <b>${stats.pending}</b>`,
            `• ${t(lang, 'Opened / Read', 'पढ़े गए')}: <b>${stats.opened}</b>`,
            `• ${t(lang, 'Cancelled', 'रद्द किए गए')}: <b>${stats.cancelled}</b>`,
          ].join('\n');

      const sent = await sendTelegramMessage({
        chatId,
        replyToMessageId: isGroup ? messageId : undefined,
        parseMode: 'HTML',
        text: formatWhisperCard({
          commandLabel: command,
          requester: userName,
          status: dbError ? 'ERROR' : 'SUCCESS',
          body,
        }),
      });
      return {
        handled: true,
        failed: !sent.ok || Boolean(dbError),
        reason: 'whisperstats_executed',
        command,
        replyMessageId: sent.ok ? sent.messageId : undefined,
      };
    }

    case 'cancel':
    case 'whispercancel': {
      const targetToken = rawArgsText.trim();
      let cancelledRows: Array<typeof whispers.$inferSelect> = [];
      let dbError: string | null = null;
      try {
        const whereClause = targetToken
          ? and(
              eq(whispers.senderTelegramId, tgUserId),
              eq(whispers.whisperToken, targetToken),
              or(eq(whispers.status, 'pending'), eq(whispers.status, 'delivered'))
            )
          : and(eq(whispers.senderTelegramId, tgUserId), eq(whispers.status, 'pending'));

        cancelledRows = await withDbRetry(() =>
          db
            .update(whispers)
            .set({ status: 'cancelled' })
            .where(whereClause)
            .returning()
        );

        for (const row of cancelledRows) {
          await syncWhisperToFirestore({
            whisperToken: row.whisperToken,
            senderTelegramId: row.senderTelegramId,
            senderName: row.senderName,
            recipientQuery: row.recipientQuery,
            recipientTelegramId: row.recipientTelegramId,
            content: row.content,
            status: 'cancelled',
            readNotifications: row.readNotifications,
            deliveryMode: 'dm',
            openedAt: row.openedAt,
          });
        }
      } catch (err) {
        dbError = err instanceof Error ? err.message : String(err);
      }

      const body = dbError
        ? `❌ Failed to cancel whisper(s): ${escapeHtml(dbError)}`
        : cancelledRows.length > 0
        ? t(
            lang,
            `🗑️ Cancelled <b>${cancelledRows.length}</b> active whisper(s).`,
            `🗑️ <b>${cancelledRows.length}</b> सक्रिय व्हिस्पर रद्द कर दिए गए।`
          )
        : t(
            lang,
            'ℹ️ No active pending whispers found to cancel.',
            'ℹ️ रद्द करने के लिए कोई सक्रिय प्रतीक्षित व्हिस्पर नहीं मिला।'
          );

      const sent = await sendTelegramMessage({
        chatId,
        replyToMessageId: isGroup ? messageId : undefined,
        parseMode: 'HTML',
        text: formatWhisperCard({
          commandLabel: command,
          requester: userName,
          status: dbError ? 'ERROR' : 'SUCCESS',
          body,
        }),
      });
      return {
        handled: true,
        failed: !sent.ok || Boolean(dbError),
        reason: 'whisper_cancelled',
        command,
        replyMessageId: sent.ok ? sent.messageId : undefined,
      };
    }

    case 'privacy':
    case 'whisperprivacy': {
      const replyMarkup = {
        inline_keyboard: [
          [
            {
              text: prefs.readNotifications
                ? t(lang, 'Read Notifications: ON ✅', 'रीड नोटिफिकेशन: चालू ✅')
                : t(lang, 'Read Notifications: OFF ❌', 'रीड नोटिफिकेशन: बंद ❌'),
              callback_data: 'whisper:toggle:read_notif',
            },
          ],
          [{ text: t(lang, '❌ Close', '❌ बंद करें'), callback_data: 'whisper:close' }],
        ],
      };

      const body = [
        `🔐 <b>${t(lang, 'Whisper Privacy Settings', 'व्हिस्पर गोपनीयता सेटिंग्स')}</b>`,
        `• ${t(lang, 'Read Receipts', 'रीड रसीद')}: <b>${prefs.readNotifications ? t(lang, 'Enabled', 'सक्षम') : t(lang, 'Disabled', 'बंद')}</b>`,
        '',
        t(
          lang,
          'When disabled, senders will not receive notifications when you open their whispers.',
          'बंद करने पर जब आप किसी का व्हिस्पर पढ़ेंगे तो भेजने वाले को सूचना नहीं मिलेगी।'
        ),
      ].join('\n');

      const sent = await sendTelegramMessage({
        chatId,
        replyToMessageId: isGroup ? messageId : undefined,
        parseMode: 'HTML',
        text: formatWhisperCard({
          commandLabel: command,
          requester: userName,
          status: 'SUCCESS',
          body,
        }),
        replyMarkup,
      });
      return {
        handled: true,
        failed: !sent.ok,
        reason: 'whisper_privacy_executed',
        command,
        replyMessageId: sent.ok ? sent.messageId : undefined,
      };
    }

    case 'lang': {
      const replyMarkup = {
        inline_keyboard: [
          [
            {
              text: lang === 'en' ? '🇬🇧 English (EN) ✅' : '🇬🇧 English (EN)',
              callback_data: 'whisper:lang:en',
            },
            {
              text: lang === 'hi' ? '🇮🇳 हिंदी (HI) ✅' : '🇮🇳 हिंदी (HI)',
              callback_data: 'whisper:lang:hi',
            },
          ],
          [{ text: t(lang, '❌ Close', '❌ बंद करें'), callback_data: 'whisper:close' }],
        ],
      };

      const body = [
        `🌐 <b>${t(lang, 'Whisper Language Preferences', 'व्हिस्पर भाषा सेटिंग')}</b>`,
        `• ${t(lang, 'Active Language', 'वर्तमान भाषा')}: <b>${lang === 'hi' ? 'हिंदी (HI)' : 'English (EN)'}</b>`,
      ].join('\n');

      const sent = await sendTelegramMessage({
        chatId,
        replyToMessageId: isGroup ? messageId : undefined,
        parseMode: 'HTML',
        text: formatWhisperCard({
          commandLabel: command,
          requester: userName,
          status: 'SUCCESS',
          body,
        }),
        replyMarkup,
      });
      return {
        handled: true,
        failed: !sent.ok,
        reason: 'whisper_lang_executed',
        command,
        replyMessageId: sent.ok ? sent.messageId : undefined,
      };
    }

    default:
      return { handled: false, reason: 'unknown_whisper_command', command };
  }
}

export async function handleWhisperInlineQuery(
  inlineQuery: TelegramInlineQueryPayload
): Promise<{ handled: boolean; reason: string }> {
  const from = inlineQuery.from;
  if (!from?.id || from.is_bot) {
    return { handled: true, reason: 'inline_ignored_bot' };
  }

  const botInfo = await getVerifiedBotInfo();
  const botUsername = botInfo?.username || 'cchatfightbot';
  const rawQuery = (inlineQuery.query || '').trim();
  const senderId = String(from.id);
  const senderName = formatTelegramDisplayName(from);
  const prefs = await getUserWhisperPrefs(senderId);
  const lang = prefs.language;

  if (!rawQuery) {
    await answerTelegramInlineQuery({
      inlineQueryId: inlineQuery.id,
      cacheTime: 0,
      isPersonal: true,
      switchPmText: t(lang, 'Open Whisper Bot', 'व्हिस्पर बॉट खोलें'),
      switchPmParameter: 'whisper_list',
      results: [],
    });
    return { handled: true, reason: 'inline_empty_query' };
  }

  const match = rawQuery.match(/^(\S+)\s+([\s\S]+)$/);
  const targetArg = match?.[1] || '';
  const secretText = (match?.[2] || '').trim();

  if (!targetArg || !secretText) {
    await answerTelegramInlineQuery({
      inlineQueryId: inlineQuery.id,
      cacheTime: 0,
      isPersonal: true,
      switchPmText: t(lang, 'How to use: @username message', 'उपयोग: @username संदेश'),
      switchPmParameter: 'whisper_list',
      results: [],
    });
    return { handled: true, reason: 'inline_incomplete_syntax' };
  }

  const resolved = await resolveWhisperRecipient({
    chatId: senderId,
    isGroup: false,
    senderTelegramId: senderId,
    senderUsername: from.username,
    botUsername,
    rawArgsText: `${targetArg} ${secretText}`,
    lang,
  });

  if (!resolved.ok) {
    await answerTelegramInlineQuery({
      inlineQueryId: inlineQuery.id,
      cacheTime: 0,
      isPersonal: true,
      results: [
        {
          type: 'article',
          id: `wh_err_${Date.now()}`,
          title: t(lang, 'Recipient Not Verified', 'प्राप्तकर्ता सत्यापित नहीं'),
          description: resolved.messageText.replace(/<[^>]+>/g, '').slice(0, 120),
          input_message_content: {
            message_text: formatWhisperCard({
              commandLabel: 'whisper',
              requester: senderName,
              status: 'VALIDATION FAILED',
              body: resolved.messageText,
            }),
            parse_mode: 'HTML',
            disable_web_page_preview: true,
          },
        },
      ],
    });
    return { handled: true, reason: `inline_${resolved.reason}` };
  }

  pruneInlineDrafts();
  const token = crypto.randomBytes(6).toString('hex');
  pendingInlineDrafts.set(token, {
    whisperToken: token,
    senderTelegramId: senderId,
    senderName,
    recipientQuery: resolved.recipient.recipientQuery,
    recipientTelegramId: resolved.recipient.recipientTelegramId,
    recipientUsername: resolved.recipient.recipientUsername,
    recipientDisplayName: resolved.recipient.recipientDisplayName,
    content: resolved.content,
    readNotifications: prefs.readNotifications,
    createdAtMs: Date.now(),
  });

  const targetDisplay = buildTargetLabel({
    recipientQuery: resolved.recipient.recipientQuery,
    recipientUsername: resolved.recipient.recipientUsername,
    recipientDisplayName: resolved.recipient.recipientDisplayName,
    recipientTelegramId: resolved.recipient.recipientTelegramId,
  });

  await answerTelegramInlineQuery({
    inlineQueryId: inlineQuery.id,
    cacheTime: 0,
    isPersonal: true,
    results: [
      {
        type: 'article',
        id: `wh_${token}`,
        title: `🤫 ${t(lang, 'Send Private Whisper to', 'प्राइवेट व्हिस्पर भेजें')} ${resolved.recipient.recipientDisplayName}`,
        description: t(
          lang,
          `Only ${resolved.recipient.recipientQuery} can open & read this message.`,
          `केवल ${resolved.recipient.recipientQuery} ही इसे खोलकर पढ़ सकता है।`
        ),
        input_message_content: {
          message_text: [
            '<blockquote>',
            `🤫 <b>${t(lang, 'PRIVATE WHISPER', 'प्राइवेट व्हिस्पर')}</b>`,
            `• ${t(lang, 'From', 'भेजने वाला')}: <b>${escapeHtml(senderName)}</b>`,
            `• ${t(lang, 'For', 'के लिए')}: <b>${escapeHtml(targetDisplay)}</b>`,
            '',
            t(
              lang,
              '🔒 <i>Message hidden. Only the verified recipient can unlock it below.</i>',
              '🔒 <i>संदेश गुप्त है। केवल सत्यापित प्राप्तकर्ता ही इसे नीचे से पढ़ सकता है।</i>'
            ),
            '</blockquote>',
          ].join('\n'),
          parse_mode: 'HTML',
          disable_web_page_preview: true,
        },
        reply_markup: {
          inline_keyboard: [
            [
              {
                text: t(lang, '🔓 Read Secret Whisper', '🔓 गुप्त संदेश पढ़ें'),
                callback_data: `whisper:open:${token}`,
              },
            ],
          ],
        },
      },
    ],
  });

  return { handled: true, reason: 'inline_whisper_offered' };
}

export async function handleWhisperChosenInlineResult(
  chosen: TelegramChosenInlineResultPayload
): Promise<{ handled: boolean; reason: string }> {
  const token = getInlineResultToken(chosen.result_id);
  if (!token) {
    return { handled: false, reason: 'not_whisper_inline_result' };
  }

  const draft = pendingInlineDrafts.get(token);
  if (!draft) {
    return { handled: true, reason: 'inline_draft_expired' };
  }

  try {
    await withDbRetry(() =>
      db
        .insert(whispers)
        .values({
          whisperToken: draft.whisperToken,
          senderTelegramId: draft.senderTelegramId,
          senderName: draft.senderName,
          recipientQuery: draft.recipientQuery,
          recipientTelegramId: draft.recipientTelegramId,
          content: draft.content,
          status: 'pending',
          readNotifications: draft.readNotifications,
        })
        .onConflictDoNothing()
    );

    await syncWhisperToFirestore({
      whisperToken: draft.whisperToken,
      senderTelegramId: draft.senderTelegramId,
      senderName: draft.senderName,
      recipientQuery: draft.recipientQuery,
      recipientTelegramId: draft.recipientTelegramId,
      recipientUsername: draft.recipientUsername,
      content: draft.content,
      status: 'pending',
      readNotifications: draft.readNotifications,
      deliveryMode: 'inline',
      openedAt: null,
      isNew: true,
    });
  } catch (err) {
    console.error('[Whisper Inline] Failed to persist chosen inline whisper:', err);
  }

  return { handled: true, reason: 'inline_whisper_persisted' };
}

export async function handleWhisperCallbackQuery(
  callback: TelegramCallbackQuery
): Promise<{ handled: boolean; reason: string }> {
  const data = callback.data || '';
  if (!data.startsWith('whisper:')) {
    return { handled: false, reason: 'not_whisper_callback' };
  }

  const chatId = callback.message?.chat.id;
  const messageId = callback.message?.message_id;
  const inlineMessageId = callback.inline_message_id;
  const isGroup =
    callback.message?.chat.type === 'group' || callback.message?.chat.type === 'supergroup';
  const caller = callback.from;
  const tgUserId = caller?.id ? String(caller.id) : '0';
  const requester = formatTelegramDisplayName(caller);
  const prefs = await getUserWhisperPrefs(tgUserId);
  const lang = prefs.language;

  const parts = data.split(':');
  const action = parts[1];

  // 1. Open / Reveal / Confirm Read Whisper
  if (action === 'open' && parts[2]) {
    const token = parts[2].trim();
    let whisperRow: typeof whispers.$inferSelect | undefined;
    try {
      const [row] = await withDbRetry(() =>
        db.select().from(whispers).where(eq(whispers.whisperToken, token)).limit(1)
      );
      whisperRow = row;
    } catch (err) {
      await answerTelegramCallbackQuery(
        callback.id,
        `Database error: ${err instanceof Error ? err.message : 'Unable to read whisper'}`,
        true
      );
      return { handled: true, reason: 'whisper_open_db_error' };
    }

    if (!whisperRow) {
      const draft = pendingInlineDrafts.get(token);
      if (draft) {
        try {
          const [inserted] = await withDbRetry(() =>
            db
              .insert(whispers)
              .values({
                whisperToken: draft.whisperToken,
                senderTelegramId: draft.senderTelegramId,
                senderName: draft.senderName,
                recipientQuery: draft.recipientQuery,
                recipientTelegramId: draft.recipientTelegramId,
                content: draft.content,
                status: 'pending',
                readNotifications: draft.readNotifications,
              })
              .onConflictDoNothing()
              .returning()
          );
          whisperRow =
            inserted ||
            (
              await withDbRetry(() =>
                db.select().from(whispers).where(eq(whispers.whisperToken, token)).limit(1)
              )
            )[0];
        } catch (err) {
          console.warn('[Whisper] Draft materialize error:', err);
        }
      }
    }

    if (!whisperRow) {
      await answerTelegramCallbackQuery(
        callback.id,
        t(lang, 'Whisper not found or already deleted.', 'व्हिस्पर नहीं मिला या डिलीट हो चुका है।'),
        true
      );
      return { handled: true, reason: 'whisper_open_not_found' };
    }

    if (whisperRow.status === 'cancelled') {
      await answerTelegramCallbackQuery(
        callback.id,
        t(lang, 'This whisper was cancelled by the sender.', 'यह व्हिस्पर भेजने वाले ने रद्द कर दिया है।'),
        true
      );
      return { handled: true, reason: 'whisper_open_cancelled' };
    }

    if (!isUserAuthorizedRecipient(whisperRow, caller)) {
      await answerTelegramCallbackQuery(
        callback.id,
        t(
          lang,
          `🔒 Privacy Protected: Only ${whisperRow.recipientQuery} can read this whisper.`,
          `🔒 गोपनीयता सुरक्षित: केवल ${whisperRow.recipientQuery} इसे पढ़ सकता है।`
        ),
        true
      );
      return { handled: true, reason: 'whisper_open_denied' };
    }

    const openRes = await openWhisperForRecipient({ whisper: whisperRow, caller });
    const opened = openRes.whisper || whisperRow;

    if (inlineMessageId) {
      // Inline whisper in chat: show secret in private alert popup if <= 190 chars,
      // or deliver via DM / deep-link if longer than Telegram's 200-char alert limit!
      if (opened.content.length <= 185) {
        await answerTelegramCallbackQuery(callback.id, `🤫 ${opened.content}`, true);
      } else {
        const dmAttempt = await deliverPrivateWhisperDm({
          whisperToken: opened.whisperToken,
          senderTelegramId: opened.senderTelegramId,
          senderName: opened.senderName,
          recipientTelegramId: tgUserId,
          content: opened.content,
          readNotifications: opened.readNotifications,
        });
        const botInfo = await getVerifiedBotInfo();
        const botUsername = botInfo?.username || 'cchatfightbot';
        await answerTelegramCallbackQuery(
          callback.id,
          dmAttempt.ok
            ? t(lang, `Sent full whisper to your DM with @${botUsername}!`, `पूरा व्हिस्पर आपके @${botUsername} DM में भेज दिया गया है!`)
            : t(lang, `Message is long (${opened.content.length} chars). Start @${botUsername} in DM to read full text!`, `संदेश लंबा है — पूरा पढ़ने के लिए @${botUsername} में /start दबाएं!`),
          true
        );
      }

      await editTelegramMessageText({
        inlineMessageId,
        parseMode: 'HTML',
        text: [
          '<blockquote>',
          `🔓 <b>${t(lang, 'PRIVATE WHISPER OPENED', 'प्राइवेट व्हिस्पर पढ़ा गया')}</b>`,
          `• ${t(lang, 'From', 'भेजने वाला')}: <b>${escapeHtml(opened.senderName)}</b>`,
          `• ${t(lang, 'For', 'के लिए')}: <b>${escapeHtml(opened.recipientQuery)}</b>`,
          `• Status: <b>OPENED ✅</b>`,
          '</blockquote>',
        ].join('\n'),
        replyMarkup: {
          inline_keyboard: [
            [
              {
                text: t(lang, '🔓 Read Again', '🔓 फिर से पढ़ें'),
                callback_data: `whisper:open:${opened.whisperToken}`,
              },
            ],
          ],
        },
      });
      return { handled: true, reason: 'whisper_inline_opened' };
    }

    // DM message callback ("✅ Confirm Read")
    if (chatId && messageId) {
      await editTelegramMessageText({
        chatId,
        messageId,
        parseMode: 'HTML',
        text: [
          '<blockquote>',
          '╭━━━━━━━━━━━━━━━━━━━━╮',
          `✅ <b>${t(lang, 'PRIVATE WHISPER OPENED', 'प्राइवेट व्हिस्पर पढ़ा गया')}</b>`,
          '╰━━━━━━━━━━━━━━━━━━━━╯',
          '',
          `👤 <b>${t(lang, 'From', 'भेजने वाला')}:</b> ${escapeHtml(opened.senderName)}`,
          `🔑 <b>Token:</b> <code>${escapeHtml(opened.whisperToken)}</code>`,
          '',
          `💬 <b>${t(lang, 'Secret Message', 'गुप्त संदेश')}:</b>`,
          escapeHtml(opened.content),
          '',
          '━━━━━━━━━━━━━━━━━━━━',
          openRes.receiptSent
            ? `👁️ <i>${t(lang, 'Read receipt sent to sender.', 'भेजने वाले को रीड रसीद भेजी गई।')}</i>`
            : `🔒 <i>${t(lang, 'Marked as opened privately.', 'निजी तौर पर पढ़ा हुआ चिह्नित।')}</i>`,
          '</blockquote>',
        ].join('\n'),
        replyMarkup: {
          inline_keyboard: [
            [
              {
                text: t(lang, '🗑️ Delete Whisper', '🗑️ डिलीट करें'),
                callback_data: `whisper:delete:${opened.whisperToken}`,
              },
            ],
          ],
        },
      });
    }

    await answerTelegramCallbackQuery(
      callback.id,
      openRes.receiptSent
        ? t(lang, 'Opened & read receipt sent to sender.', 'पढ़ा गया और भेजने वाले को सूचना दी गई।')
        : t(lang, 'Whisper marked as read.', 'व्हिस्पर पढ़ा हुआ चिह्नित।'),
      false
    );
    return { handled: true, reason: 'whisper_dm_opened' };
  }

  // 2. Cancel pending/delivered whisper by sender
  if (action === 'cancel' && parts[2]) {
    const token = parts[2].trim();
    const [row] = await withDbRetry(() =>
      db.select().from(whispers).where(eq(whispers.whisperToken, token)).limit(1)
    ).catch(() => []);

    if (!row) {
      await answerTelegramCallbackQuery(callback.id, 'Whisper not found.', true);
      return { handled: true, reason: 'whisper_cancel_not_found' };
    }
    if (String(caller.id) !== String(row.senderTelegramId)) {
      await answerTelegramCallbackQuery(
        callback.id,
        t(lang, '🚫 Only the whisper creator can cancel it.', '🚫 केवल बनाने वाला ही इसे रद्द कर सकता है।'),
        true
      );
      return { handled: true, reason: 'whisper_cancel_denied' };
    }
    if (row.status === 'opened') {
      await answerTelegramCallbackQuery(
        callback.id,
        t(lang, 'Cannot cancel: recipient already opened this whisper.', 'रद्द नहीं किया जा सकता: प्राप्तकर्ता इसे पढ़ चुका है।'),
        true
      );
      return { handled: true, reason: 'whisper_cancel_already_opened' };
    }

    await withDbRetry(() =>
      db
        .update(whispers)
        .set({ status: 'cancelled' })
        .where(eq(whispers.whisperToken, token))
    );
    await syncWhisperToFirestore({
      whisperToken: row.whisperToken,
      senderTelegramId: row.senderTelegramId,
      senderName: row.senderName,
      recipientQuery: row.recipientQuery,
      recipientTelegramId: row.recipientTelegramId,
      content: row.content,
      status: 'cancelled',
      readNotifications: row.readNotifications,
      deliveryMode: 'dm',
      openedAt: row.openedAt,
    });

    if (chatId && messageId) {
      await editTelegramMessageText({
        chatId,
        messageId,
        parseMode: 'HTML',
        text: formatWhisperCard({
          commandLabel: 'cancel',
          requester,
          status: 'CANCELLED',
          body: t(
            lang,
            `🗑️ Whisper <code>${escapeHtml(token)}</code> for <b>${escapeHtml(row.recipientQuery)}</b> was cancelled.`,
            `🗑️ <b>${escapeHtml(row.recipientQuery)}</b> के लिए व्हिस्पर <code>${escapeHtml(token)}</code> रद्द कर दिया गया।`
          ),
        }),
        replyMarkup: { inline_keyboard: [] },
      });
    }
    await answerTelegramCallbackQuery(callback.id, 'Whisper cancelled.');
    return { handled: true, reason: 'whisper_cancelled_cb' };
  }

  // 3. Delete whisper by sender or recipient
  if (action === 'delete' && parts[2]) {
    const token = parts[2].trim();
    const res = await withDbRetry(() =>
      db
        .delete(whispers)
        .where(
          and(
            eq(whispers.whisperToken, token),
            or(
              eq(whispers.senderTelegramId, tgUserId),
              eq(whispers.recipientTelegramId, tgUserId)
            )
          )
        )
        .returning({ id: whispers.id })
    ).catch(() => []);

    if (res.length === 0) {
      await answerTelegramCallbackQuery(
        callback.id,
        'Whisper not found or unauthorized.',
        true
      );
      return { handled: true, reason: 'whisper_delete_denied' };
    }

    await deleteWhisperFromFirestore(token);
    if (chatId && messageId) {
      await editTelegramMessageText({
        chatId,
        messageId,
        parseMode: 'HTML',
        text: formatWhisperCard({
          commandLabel: 'deletewhisper',
          requester,
          status: 'DELETED',
          body: t(
            lang,
            `🗑️ Whisper <code>${escapeHtml(token)}</code> permanently deleted.`,
            `🗑️ व्हिस्पर <code>${escapeHtml(token)}</code> स्थायी रूप से हटा दिया गया।`
          ),
        }),
        replyMarkup: { inline_keyboard: [] },
      });
    }
    await answerTelegramCallbackQuery(callback.id, 'Whisper deleted.');
    return { handled: true, reason: 'whisper_deleted_cb' };
  }

  // 4. Refresh whisper list
  if (action === 'list' && parts[2] === 'refresh') {
    if (chatId && messageId) {
      await sendWhisperListMessage({
        chatId,
        messageId,
        isGroup,
        tgUserId,
        requester,
        editMode: true,
      });
    }
    await answerTelegramCallbackQuery(callback.id, t(lang, 'List refreshed.', 'सूची अपडेट की गई।'));
    return { handled: true, reason: 'whisper_list_refreshed' };
  }

  // 5. Close panel
  if (action === 'close') {
    if (chatId && messageId) {
      await editTelegramMessageText({
        chatId,
        messageId,
        parseMode: 'HTML',
        text: `<blockquote>🔒 <b>${t(lang, 'Whisper panel closed.', 'व्हिस्पर पैनल बंद किया गया।')}</b></blockquote>`,
        replyMarkup: { inline_keyboard: [] },
      });
    }
    await answerTelegramCallbackQuery(callback.id, t(lang, 'Panel closed.', 'बंद किया गया।'));
    return { handled: true, reason: 'whisper_panel_closed' };
  }

  // 6. Toggle read notifications privacy preference & live edit UI
  if (action === 'toggle' && parts[2] === 'read_notif') {
    const nextVal = !prefs.readNotifications;
    const saved = await upsertUserWhisperPrefs({
      telegramUserId: tgUserId,
      readNotifications: nextVal,
    });
    if (!saved.ok) {
      await answerTelegramCallbackQuery(
        callback.id,
        `Error saving preference: ${saved.error || 'Unknown error'}`,
        true
      );
      return { handled: true, reason: 'whisper_toggle_privacy_error' };
    }

    if (chatId && messageId) {
      await editTelegramMessageText({
        chatId,
        messageId,
        parseMode: 'HTML',
        text: formatWhisperCard({
          commandLabel: 'whisperprivacy',
          requester,
          status: 'SUCCESS',
          body: [
            `🔐 <b>${t(lang, 'Whisper Privacy Settings', 'व्हिस्पर गोपनीयता सेटिंग्स')}</b>`,
            `• ${t(lang, 'Read Receipts', 'रीड रसीद')}: <b>${nextVal ? t(lang, 'Enabled', 'सक्षम') : t(lang, 'Disabled', 'बंद')}</b>`,
            '',
            t(
              lang,
              'When disabled, senders will not receive notifications when you open their whispers.',
              'बंद करने पर जब आप किसी का व्हिस्पर पढ़ेंगे तो भेजने वाले को सूचना नहीं मिलेगी।'
            ),
          ].join('\n'),
        }),
        replyMarkup: {
          inline_keyboard: [
            [
              {
                text: nextVal
                  ? t(lang, 'Read Notifications: ON ✅', 'रीड नोटिफिकेशन: चालू ✅')
                  : t(lang, 'Read Notifications: OFF ❌', 'रीड नोटिफिकेशन: बंद ❌'),
                callback_data: 'whisper:toggle:read_notif',
              },
            ],
            [{ text: t(lang, '❌ Close', '❌ बंद करें'), callback_data: 'whisper:close' }],
          ],
        },
      });
    }

    await answerTelegramCallbackQuery(
      callback.id,
      `Read notifications set to ${nextVal ? 'ON' : 'OFF'}`
    );
    return { handled: true, reason: 'whisper_toggle_privacy' };
  }

  // 7. Language switcher (en / hi) & live edit UI
  if (action === 'lang' && (parts[2] === 'en' || parts[2] === 'hi')) {
    const nextLang: WhisperLang = parts[2];
    const saved = await upsertUserWhisperPrefs({
      telegramUserId: tgUserId,
      language: nextLang,
    });
    if (!saved.ok) {
      await answerTelegramCallbackQuery(
        callback.id,
        `Error saving language: ${saved.error || 'Unknown error'}`,
        true
      );
      return { handled: true, reason: 'whisper_lang_error' };
    }

    if (chatId && messageId) {
      await editTelegramMessageText({
        chatId,
        messageId,
        parseMode: 'HTML',
        text: formatWhisperCard({
          commandLabel: 'lang',
          requester,
          status: 'SUCCESS',
          body: [
            `🌐 <b>${t(nextLang, 'Whisper Language Preferences', 'व्हिस्पर भाषा सेटिंग')}</b>`,
            `• ${t(nextLang, 'Active Language', 'वर्तमान भाषा')}: <b>${nextLang === 'hi' ? 'हिंदी (HI)' : 'English (EN)'}</b>`,
          ].join('\n'),
        }),
        replyMarkup: {
          inline_keyboard: [
            [
              {
                text: nextLang === 'en' ? '🇬🇧 English (EN) ✅' : '🇬🇧 English (EN)',
                callback_data: 'whisper:lang:en',
              },
              {
                text: nextLang === 'hi' ? '🇮🇳 हिंदी (HI) ✅' : '🇮🇳 हिंदी (HI)',
                callback_data: 'whisper:lang:hi',
              },
            ],
            [{ text: t(nextLang, '❌ Close', '❌ बंद करें'), callback_data: 'whisper:close' }],
          ],
        },
      });
    }

    await answerTelegramCallbackQuery(
      callback.id,
      nextLang === 'hi' ? 'भाषा हिंदी (HI) सेट की गई।' : 'Language set to English (EN).'
    );
    return { handled: true, reason: `whisper_lang_${nextLang}` };
  }

  await answerTelegramCallbackQuery(callback.id, 'Unknown whisper action.', true);
  return { handled: true, reason: `whisper_callback_unknown_${action}` };
}
