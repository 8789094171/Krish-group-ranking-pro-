import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  groupKeywords,
  groupLogConfig,
  groupMessagePolicies,
  groupSettings,
  groupWarnings,
  groups,
  moderationLogs,
  retainedMessages,
} from '../db/schema.ts';
import { getActiveBotContext } from './bot-context.ts';
import { containsBlockedLink, escapeHtmlSafe, matchesSafeKeyword } from './message-retention-utils.ts';
import {
  evaluateMessageLinkPolicy,
  getGroupProtectionConfig,
} from './advanced-protection-system.ts';
import { isUserApprovedInGroup } from './group-approval-system.ts';
import { isMemberAllFree } from './free-permissions.ts';
import { getOrCreateGroupSettings } from './platform.ts';
import {
  executeAlexaBioViolation,
  getAlexaBioConfig,
  recordBioInspectionTelemetry,
} from './alexa-protection-referral.ts';
import { evaluateSecurityGuardMessage } from './krish-guard-couple-tag.ts';
import { observeUserIdentityForSangmata } from './sangmata-name-tracker.ts';
import { recordMessageEditSnapshot } from './snipe-and-anime.ts';
import {
  deleteTelegramMessage,
  getTelegramUserBio,
  isTelegramChatAdministrator,
  restrictTelegramChatMember,
  sendTelegramMessage,
} from './telegram.ts';

// Caches to avoid unnecessary Telegram HTTP roundtrips on regular messages
const bioCache = new Map<string, { bio: string | null; hasLink: boolean; expiresAt: number }>();
const BIO_CACHE_TTL_MS = 10 * 60_000;

const keywordCooldownMap = new Map<string, number>();
const slowModeLastMessageMap = new Map<string, number>();
const policyCache = new Map<number, { policy: typeof groupMessagePolicies.$inferSelect; expiresAt: number }>();
const keywordsCache = new Map<number, { rows: Array<typeof groupKeywords.$inferSelect>; expiresAt: number }>();

export function invalidateGroupPolicyCache(groupId: number): void {
  policyCache.delete(groupId);
}

export function invalidateGroupKeywordsCache(groupId: number): void {
  keywordsCache.delete(groupId);
}

export async function getOrCreateGroupMessagePolicy(
  groupId: number,
  telegramChatId: string
): Promise<typeof groupMessagePolicies.$inferSelect> {
  const now = Date.now();
  const cached = policyCache.get(groupId);
  if (cached && cached.expiresAt > now) {
    return cached.policy;
  }

  const [existing] = await db
    .select()
    .from(groupMessagePolicies)
    .where(eq(groupMessagePolicies.groupId, groupId))
    .limit(1);

  if (existing) {
    policyCache.set(groupId, { policy: existing, expiresAt: now + 15_000 });
    return existing;
  }

  const baseSettings = await getOrCreateGroupSettings(groupId).catch(() => null);

  const [inserted] = await db
    .insert(groupMessagePolicies)
    .values({
      groupId,
      telegramChatId,
      cleanService: false,
      cleanEdited: false,
      cleanLinks: Boolean(baseSettings?.antiLinkEnabled),
      cleanBio: false,
      protectAdmins: true,
      antiSpamEnabled: baseSettings ? baseSettings.antiSpamEnabled : true,
      antiLinkEnabled: Boolean(baseSettings?.antiLinkEnabled),
      antiFloodEnabled: Boolean(baseSettings?.antiFloodEnabled),
      badwordAction: 'delete',
      messagesLocked: false,
      slowModeSeconds: 0,
      autoCleanEnabled: false,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: groupMessagePolicies.groupId,
      set: { telegramChatId, updatedAt: new Date() },
    })
    .returning();

  policyCache.set(groupId, { policy: inserted, expiresAt: now + 15_000 });
  return inserted;
}

export type GroupMessagePolicyPatch = Partial<{
  cleanService: boolean;
  cleanEdited: boolean;
  cleanLinks: boolean;
  cleanBio: boolean;
  protectAdmins: boolean;
  antiSpamEnabled: boolean;
  antiLinkEnabled: boolean;
  antiFloodEnabled: boolean;
  badwordAction: 'delete' | 'warn' | 'mute';
  messagesLocked: boolean;
  slowModeSeconds: number;
  autoCleanEnabled: boolean;
}>;

export async function updateGroupMessagePolicy(params: {
  groupId: number;
  telegramChatId: string;
  patch: GroupMessagePolicyPatch;
  updatedByUid?: string | null;
  updatedByTelegramId?: string | null;
}): Promise<typeof groupMessagePolicies.$inferSelect> {
  await getOrCreateGroupMessagePolicy(params.groupId, params.telegramChatId);

  const updateFields: Record<string, unknown> = {
    ...params.patch,
    updatedAt: new Date(),
  };
  if (params.updatedByUid !== undefined) updateFields.updatedByUid = params.updatedByUid;
  if (params.updatedByTelegramId !== undefined) {
    updateFields.updatedByTelegramId = params.updatedByTelegramId;
  }

  const [updated] = await db
    .update(groupMessagePolicies)
    .set(updateFields)
    .where(eq(groupMessagePolicies.groupId, params.groupId))
    .returning();

  // Synchronize shared toggles with legacy group_settings so both systems stay consistent
  const legacyPatch: Record<string, unknown> = {};
  if (typeof params.patch.antiSpamEnabled === 'boolean') {
    legacyPatch.antiSpamEnabled = params.patch.antiSpamEnabled;
  }
  if (typeof params.patch.antiLinkEnabled === 'boolean') {
    legacyPatch.antiLinkEnabled = params.patch.antiLinkEnabled;
  }
  if (typeof params.patch.antiFloodEnabled === 'boolean') {
    legacyPatch.antiFloodEnabled = params.patch.antiFloodEnabled;
  }
  if (Object.keys(legacyPatch).length > 0) {
    await db
      .update(groupSettings)
      .set({ ...legacyPatch, updatedAt: new Date() })
      .where(eq(groupSettings.groupId, params.groupId))
      .catch(() => {});
  }

  invalidateGroupPolicyCache(params.groupId);
  return updated;
}

export async function getCachedGroupKeywords(
  groupId: number
): Promise<Array<typeof groupKeywords.$inferSelect>> {
  const now = Date.now();
  const cached = keywordsCache.get(groupId);
  if (cached && cached.expiresAt > now) {
    return cached.rows;
  }
  const rows = await db
    .select()
    .from(groupKeywords)
    .where(eq(groupKeywords.groupId, groupId))
    .orderBy(desc(groupKeywords.id))
    .limit(200);
  keywordsCache.set(groupId, { rows, expiresAt: now + 15_000 });
  return rows;
}

export async function recordRetainedMessage(params: {
  groupId: number | null;
  telegramChatId: string;
  telegramMessageId: number;
  senderTelegramId?: string | number | null;
  senderUsername?: string | null;
  senderName?: string | null;
  senderIsAdmin?: boolean;
  sentByBot?: boolean;
  messageType?: 'text' | 'photo' | 'video' | 'document' | 'sticker' | 'service' | 'other';
  textContent?: string | null;
  isService?: boolean;
}): Promise<void> {
  if (!params.telegramMessageId || !params.telegramChatId) return;
  try {
    const cleanText = (params.textContent || '').slice(0, 4000);
    const hasLink = containsBlockedLink(cleanText);
    const now = new Date();
    await db
      .insert(retainedMessages)
      .values({
        groupId: params.groupId ?? null,
        telegramChatId: params.telegramChatId,
        telegramMessageId: params.telegramMessageId,
        senderTelegramId: params.senderTelegramId ? String(params.senderTelegramId) : null,
        senderUsername: params.senderUsername || null,
        senderName: (params.senderName || params.senderUsername || 'Member').slice(0, 120),
        senderIsAdmin: Boolean(params.senderIsAdmin),
        sentByBot: Boolean(params.sentByBot),
        messageType: params.messageType || 'text',
        textContent: cleanText,
        hasLink,
        isEdited: false,
        editCount: 0,
        isService: Boolean(params.isService),
        isDeleted: false,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [retainedMessages.telegramChatId, retainedMessages.telegramMessageId],
        set: {
          textContent: cleanText,
          hasLink,
          updatedAt: now,
        },
      });
  } catch (err) {
    console.warn('[MessageRetention] Failed to retain message:', err instanceof Error ? err.message : err);
  }
}

export async function markRetainedMessageDeleted(
  telegramChatId: string,
  telegramMessageId: number,
  fallback?: {
    groupId?: number | null;
    senderTelegramId?: string | number | null;
    senderUsername?: string | null;
    senderName?: string | null;
    messageType?: 'text' | 'photo' | 'video' | 'document' | 'sticker' | 'service' | 'other';
    textContent?: string | null;
  }
): Promise<void> {
  if (!telegramChatId || !telegramMessageId || telegramMessageId <= 0) return;
  try {
    const now = new Date();
    const updated = await db
      .update(retainedMessages)
      .set({ isDeleted: true, updatedAt: now })
      .where(
        and(
          eq(retainedMessages.telegramChatId, telegramChatId),
          eq(retainedMessages.telegramMessageId, telegramMessageId)
        )
      )
      .returning({ id: retainedMessages.id });

    if (updated.length === 0 && fallback) {
      const cleanText = (fallback.textContent || '').slice(0, 4000);
      await db
        .insert(retainedMessages)
        .values({
          groupId: fallback.groupId ?? null,
          telegramChatId,
          telegramMessageId,
          senderTelegramId: fallback.senderTelegramId ? String(fallback.senderTelegramId) : null,
          senderUsername: fallback.senderUsername || null,
          senderName: (fallback.senderName || fallback.senderUsername || 'Member').slice(0, 120),
          senderIsAdmin: false,
          sentByBot: false,
          messageType: fallback.messageType || 'text',
          textContent: cleanText || `[${fallback.messageType || 'text'}]`,
          hasLink: containsBlockedLink(cleanText),
          isEdited: false,
          editCount: 0,
          isService: false,
          isDeleted: true,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [retainedMessages.telegramChatId, retainedMessages.telegramMessageId],
          set: { isDeleted: true, updatedAt: now },
        });
    }
  } catch {
    // Non-fatal
  }
}

export async function markRetainedMessagesDeletedBatch(
  telegramChatId: string,
  telegramMessageIds: number[]
): Promise<void> {
  const validIds = telegramMessageIds.filter((id) => Number.isInteger(id) && id > 0);
  if (!telegramChatId || validIds.length === 0) return;
  try {
    await db
      .update(retainedMessages)
      .set({ isDeleted: true, updatedAt: new Date() })
      .where(
        and(
          eq(retainedMessages.telegramChatId, telegramChatId),
          inArray(retainedMessages.telegramMessageId, validIds)
        )
      );
  } catch {
    // Non-fatal
  }
}

export async function logModerationAction(params: {
  groupId: number | null;
  telegramChatId: string;
  action: string;
  targetTelegramId?: string | number | null;
  targetName?: string | null;
  actorTelegramId?: string | number | null;
  actorName?: string | null;
  reason?: string;
  telegramMessageId?: number | null;
  details?: Record<string, unknown>;
}): Promise<void> {
  try {
    await db.insert(moderationLogs).values({
      groupId: params.groupId ?? null,
      telegramChatId: params.telegramChatId,
      action: params.action,
      targetTelegramId: params.targetTelegramId ? String(params.targetTelegramId) : null,
      targetName: (params.targetName || '').slice(0, 120),
      actorTelegramId: params.actorTelegramId ? String(params.actorTelegramId) : null,
      actorName: (params.actorName || 'KRISH AutoMod').slice(0, 120),
      reason: (params.reason || '').slice(0, 500),
      telegramMessageId: params.telegramMessageId ?? null,
      details: params.details ?? null,
      createdAt: new Date(),
    });

    // Forward moderation logs to the group's configured log channel (/setlog)
    if (
      params.action !== 'log_channel_disabled' &&
      params.action !== 'policy_updated' &&
      !getActiveBotContext()?.dryRunCapture
    ) {
      let forwardingAllowedBySetting = true;
      if (params.groupId) {
        const [grpSet] = await db
          .select({ moderationLogEnabled: groupSettings.moderationLogEnabled })
          .from(groupSettings)
          .where(eq(groupSettings.groupId, params.groupId))
          .limit(1);
        if (grpSet && grpSet.moderationLogEnabled === false) {
          forwardingAllowedBySetting = false;
        }
      }
      const [logCfg] = forwardingAllowedBySetting
        ? await db
            .select()
            .from(groupLogConfig)
            .where(eq(groupLogConfig.telegramChatId, params.telegramChatId))
            .limit(1)
        : [undefined];
      if (logCfg?.isEnabled && logCfg.logChatId) {
        const lines = [
          `╭━━━〔 ✧ <b>MODERATION LOG</b> ✧ 〕━━━╮`,
          `│`,
          `│ ⚡ <b>Action:</b> <code>${escapeHtmlSafe(params.action)}</code>`,
          `│ 🏷️ <b>Source Chat:</b> <code>${escapeHtmlSafe(params.telegramChatId)}</code>`,
          `│ 🛡️ <b>Moderator:</b> ${escapeHtmlSafe(params.actorName || 'System')}`,
          ...(params.targetName || params.targetTelegramId
            ? [
                `│ 👤 <b>Target:</b> ${escapeHtmlSafe(params.targetName || 'User')}${params.targetTelegramId ? ` (<code>${escapeHtmlSafe(String(params.targetTelegramId))}</code>)` : ''}`,
              ]
            : []),
          ...(params.reason ? [`│ 📝 <b>Reason:</b> ${escapeHtmlSafe(params.reason.slice(0, 320))}`] : []),
          `│`,
          `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━╯`,
          `୨୧ ♡ ✧ ꒰ Krish Admin Log Channel ꒱ ʚɞ`,
        ];
        void sendTelegramMessage({
          chatId: logCfg.logChatId,
          parseMode: 'HTML',
          text: lines.join('\n'),
        }).catch(() => {});
      }
    }
  } catch (err) {
    console.warn('[ModerationLogs] Failed to record moderation log:', err);
  }
}

async function isExemptFromAutoMod(params: {
  groupId: number;
  chatId: string;
  userId: number;
  protectAdmins: boolean;
}): Promise<boolean> {
  const free = await isMemberAllFree(params.groupId, params.userId);
  if (free) return true;
  if (!params.protectAdmins) return false;
  const adminCheck = await isTelegramChatAdministrator(params.chatId, params.userId);
  return adminCheck.isAdmin;
}

export async function handleEditedGroupMessage(params: {
  editedMessage: {
    message_id: number;
    date: number;
    text?: string;
    caption?: string;
    from?: { id: number; is_bot?: boolean; first_name?: string; username?: string };
    chat: { id: number; type: string; title?: string };
  };
  ensureGroupRegistered: (chatId: string) => Promise<typeof groups.$inferSelect | null>;
}): Promise<{ handled: boolean; reason: string }> {
  const msg = params.editedMessage;
  if (!msg || !msg.chat || (msg.chat.type !== 'group' && msg.chat.type !== 'supergroup')) {
    return { handled: false, reason: 'edited_non_group' };
  }
  const chatId = String(msg.chat.id);
  const group = await params.ensureGroupRegistered(chatId);
  if (!group) {
    return { handled: false, reason: 'edited_unregistered_group' };
  }

  const newText = (msg.text || msg.caption || '').trim();
  const hasLink = containsBlockedLink(newText);

  if (msg.from && !msg.from.is_bot) {
    void observeUserIdentityForSangmata({
      userId: msg.from.id,
      firstName: msg.from.first_name,
      lastName: (msg.from as { last_name?: string }).last_name,
      username: msg.from.username,
      chatId,
      isBot: msg.from.is_bot,
    }).catch(() => {});
  }

  // Update retained message record if present, or insert edited snapshot
  const [existing] = await db
    .select()
    .from(retainedMessages)
    .where(
      and(
        eq(retainedMessages.telegramChatId, chatId),
        eq(retainedMessages.telegramMessageId, msg.message_id)
      )
    )
    .limit(1);

  if (existing) {
    await recordMessageEditSnapshot({
      telegramChatId: chatId,
      telegramMessageId: msg.message_id,
      senderTelegramId: msg.from?.id ?? existing.senderTelegramId,
      senderName: msg.from?.first_name || existing.senderName || 'Member',
      senderUsername: msg.from?.username ?? existing.senderUsername,
      previousText: existing.textContent || '',
      newText,
    }).catch(() => {});
    await db
      .update(retainedMessages)
      .set({
        isEdited: true,
        editCount: existing.editCount + 1,
        textContent: newText.slice(0, 4000),
        hasLink,
        updatedAt: new Date(),
      })
      .where(eq(retainedMessages.id, existing.id));
  } else if (msg.from && !msg.from.is_bot) {
    await recordRetainedMessage({
      groupId: group.id,
      telegramChatId: chatId,
      telegramMessageId: msg.message_id,
      senderTelegramId: msg.from.id,
      senderUsername: msg.from.username,
      senderName: msg.from.first_name || msg.from.username || 'Member',
      messageType: 'text',
      textContent: newText,
    });
    if (newText) {
      await recordMessageEditSnapshot({
        telegramChatId: chatId,
        telegramMessageId: msg.message_id,
        senderTelegramId: msg.from.id,
        senderName: msg.from.first_name || msg.from.username || 'Member',
        senderUsername: msg.from.username,
        previousText: '',
        newText,
      }).catch(() => {});
    }
    await db
      .update(retainedMessages)
      .set({ isEdited: true, editCount: 1, updatedAt: new Date() })
      .where(
        and(
          eq(retainedMessages.telegramChatId, chatId),
          eq(retainedMessages.telegramMessageId, msg.message_id)
        )
      );
  }

  if (!msg.from || msg.from.is_bot) {
    return { handled: true, reason: 'edited_message_recorded' };
  }

  const policy = await getOrCreateGroupMessagePolicy(group.id, chatId);
  const shouldCleanEdited = policy.cleanEdited;
  const shouldCleanEditedLink = (policy.cleanLinks || policy.antiLinkEnabled) && hasLink;

  if (shouldCleanEdited || shouldCleanEditedLink) {
    const exempt = await isExemptFromAutoMod({
      groupId: group.id,
      chatId,
      userId: msg.from.id,
      protectAdmins: policy.protectAdmins,
    });
    if (!exempt && group.canDeleteMessages && msg.message_id) {
      const delRes = await deleteTelegramMessage({ chatId, messageId: msg.message_id });
      if (delRes.ok) {
        await markRetainedMessageDeleted(chatId, msg.message_id);
        await logModerationAction({
          groupId: group.id,
          telegramChatId: chatId,
          action: shouldCleanEditedLink ? 'clean_edited_link' : 'clean_edited',
          targetTelegramId: msg.from.id,
          targetName: msg.from.first_name || msg.from.username || 'Member',
          reason: shouldCleanEditedLink
            ? 'Edited message introduced a link while anti-link is active'
            : 'Edited message removed by /cleanedited policy',
          telegramMessageId: msg.message_id,
        });
        return { handled: true, reason: 'edited_message_cleaned' };
      }
    }
  }

  const guardEdited = await evaluateSecurityGuardMessage({
    group,
    chatId,
    messageId: msg.message_id,
    fromUser: msg.from,
    text: newText,
    isEdited: true,
  }).catch(() => ({ blocked: false as const }));
  if (guardEdited.blocked) {
    await markRetainedMessageDeleted(chatId, msg.message_id).catch(() => {});
    return { handled: true, reason: guardEdited.reason || 'edit_protect_deleted' };
  }

  return { handled: true, reason: 'edited_message_tracked' };
}

export async function enforceAdvancedAutoModeration(params: {
  group: typeof groups.$inferSelect;
  chatId: string;
  messageId: number;
  fromUser: { id: number; first_name?: string; username?: string };
  senderChatId?: number | string;
  text: string;
}): Promise<{ blocked: boolean; reason?: string; isAdmin?: boolean }> {
  const [policy, protectionCfg] = await Promise.all([
    getOrCreateGroupMessagePolicy(params.group.id, params.chatId),
    getGroupProtectionConfig(params.chatId),
  ]);
  const text = params.text.trim();
  const keywords = await getCachedGroupKeywords(params.group.id);

  const badwords =
    protectionCfg.protectionEnabled && protectionCfg.badwordsEnabled
      ? keywords.filter((k) => k.kind === 'badword')
      : [];
  const autoReplies = keywords.filter((k) => k.kind === 'keyword' || k.kind === 'autoresp');

  let matchedBadword: typeof groupKeywords.$inferSelect | null = null;
  if (text.length > 0 && badwords.length > 0) {
    for (const bw of badwords) {
      if (matchesSafeKeyword(text, bw.triggerText)) {
        matchedBadword = bw;
        break;
      }
    }
  }

  const linkEval = protectionCfg.protectionEnabled
    ? evaluateMessageLinkPolicy({
        text,
        antiLinkEnabled: Boolean(policy.cleanLinks || policy.antiLinkEnabled),
        allowedDomains: protectionCfg.allowedDomains,
        blockedDomains: protectionCfg.blockedDomains,
      })
    : { blocked: false, reason: null };

  let hasBioLink = false;
  let detectedBioText = '';
  const alexaBioCfg = await getAlexaBioConfig(params.group.id, params.chatId).catch(() => null);
  const bioCheckEnabled =
    protectionCfg.protectionEnabled && Boolean(policy.cleanBio || alexaBioCfg?.enabled);

  if (bioCheckEnabled) {
    const cacheKey = String(params.fromUser.id);
    const cached = bioCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      hasBioLink = cached.hasLink;
      detectedBioText = cached.bio || '';
    } else {
      const bioRes = await getTelegramUserBio(params.fromUser.id);
      const bioAvailable = Boolean(bioRes.ok && bioRes.bio);
      const bioHasLink = Boolean(bioAvailable && bioRes.bio && containsBlockedLink(bioRes.bio));
      detectedBioText = bioRes.bio || '';
      bioCache.set(cacheKey, {
        bio: bioRes.bio,
        hasLink: bioHasLink,
        expiresAt: Date.now() + BIO_CACHE_TTL_MS,
      });
      if (bioCache.size > 1000) {
        const oldest = bioCache.keys().next().value;
        if (oldest !== undefined) bioCache.delete(oldest);
      }
      hasBioLink = bioHasLink;
      await recordBioInspectionTelemetry({
        groupId: params.group.id,
        chatId: params.chatId,
        bioAvailable,
      }).catch(() => {});
    }
  }

  const candidateViolation = !protectionCfg.protectionEnabled
    ? null
    : policy.messagesLocked
      ? 'messages_locked'
      : linkEval.blocked
        ? linkEval.reason === 'blocked_domain'
          ? 'blocked_domain'
          : 'clean_links'
        : matchedBadword
          ? 'badword_filter'
          : hasBioLink
            ? 'clean_bio'
            : null;

  let isSenderAdmin: boolean | undefined;

  if (candidateViolation) {
    const isAnonAdmin =
      params.fromUser.id === 1087968824 &&
      params.senderChatId !== undefined &&
      String(params.senderChatId) === String(params.chatId);
    const [adminCheck, free, trusted] = await Promise.all([
      isTelegramChatAdministrator(params.chatId, params.fromUser.id),
      isMemberAllFree(params.group.id, params.fromUser.id),
      isUserApprovedInGroup(params.chatId, params.fromUser.id),
    ]);
    isSenderAdmin = isAnonAdmin || adminCheck.isAdmin;
    const exempt = isAnonAdmin || free || trusted || (policy.protectAdmins && adminCheck.isAdmin);

    if (!exempt) {
      if (candidateViolation === 'clean_bio') {
        await executeAlexaBioViolation({
          group: params.group,
          chatId: params.chatId,
          messageId: params.messageId,
          userId: params.fromUser.id,
          username: params.fromUser.username,
          firstName: params.fromUser.first_name,
          source: 'message',
          bioText: detectedBioText,
        });
        if (params.messageId) {
          await markRetainedMessageDeleted(params.chatId, params.messageId).catch(() => {});
        }
        return { blocked: true, reason: 'clean_bio', isAdmin: isSenderAdmin };
      }

      if (params.group.canDeleteMessages && params.messageId) {
        await deleteTelegramMessage({ chatId: params.chatId, messageId: params.messageId });
        await markRetainedMessageDeleted(params.chatId, params.messageId);
      }

      if (candidateViolation === 'badword_filter' && matchedBadword && protectionCfg.automodEnabled) {
        await db
          .update(groupKeywords)
          .set({ matchCount: sql`${groupKeywords.matchCount} + 1`, updatedAt: new Date() })
          .where(eq(groupKeywords.id, matchedBadword.id))
          .catch(() => {});

        const action = matchedBadword.action === 'reply' ? policy.badwordAction : matchedBadword.action;
        if (action === 'warn') {
          await db
            .insert(groupWarnings)
            .values({
              groupId: params.group.id,
              telegramChatId: params.chatId,
              targetTelegramUserId: String(params.fromUser.id),
              targetName: params.fromUser.first_name || params.fromUser.username || 'Member',
              issuedByTelegramUserId: 'system',
              issuedByName: 'Auto Moderation',
              reason: `Blocked keyword: ${matchedBadword.triggerText}`,
              isActive: true,
              createdAt: new Date(),
            })
            .catch(() => {});

          const [warnAgg] = await db
            .select({ cnt: sql<number>`count(*)::int` })
            .from(groupWarnings)
            .where(
              and(
                eq(groupWarnings.groupId, params.group.id),
                eq(groupWarnings.targetTelegramUserId, String(params.fromUser.id)),
                eq(groupWarnings.isActive, true)
              )
            );
          if ((warnAgg?.cnt ?? 0) >= protectionCfg.automodWarnLimit && params.group.canRestrictMembers) {
            await restrictTelegramChatMember({
              chatId: params.chatId,
              userId: params.fromUser.id,
              permissions: { can_send_messages: false },
              untilDateUnix: Math.floor(Date.now() / 1000) + protectionCfg.automodMuteMinutes * 60,
            }).catch(() => {});
          }
        } else if (action === 'mute' && params.group.canRestrictMembers) {
          await restrictTelegramChatMember({
            chatId: params.chatId,
            userId: params.fromUser.id,
            permissions: { can_send_messages: false },
            untilDateUnix: Math.floor(Date.now() / 1000) + protectionCfg.automodMuteMinutes * 60,
          }).catch(() => {});
        }
      }

      await logModerationAction({
        groupId: params.group.id,
        telegramChatId: params.chatId,
        action: candidateViolation,
        targetTelegramId: params.fromUser.id,
        targetName: params.fromUser.first_name || params.fromUser.username || 'Member',
        reason:
          candidateViolation === 'badword_filter' && matchedBadword
            ? `Matched blocked word "${matchedBadword.triggerText}"`
            : candidateViolation === 'messages_locked'
              ? 'Messages are currently locked in this group'
              : candidateViolation === 'blocked_domain'
                ? `Blocked domain link (${linkEval.matchedDomain || 'link'}) detected`
                : 'Blocked link detected in message',
        telegramMessageId: params.messageId,
      });

      return { blocked: true, reason: candidateViolation, isAdmin: isSenderAdmin };
    }
  }

  // Bot-enforced slow mode guard if enabled via /slowmode and sender isn't exempt
  if (policy.slowModeSeconds > 0) {
    const key = `${params.group.id}:${params.fromUser.id}`;
    const lastMs = slowModeLastMessageMap.get(key) ?? 0;
    const nowMs = Date.now();
    if (nowMs - lastMs < policy.slowModeSeconds * 1000) {
      const adminCheck =
        isSenderAdmin !== undefined
          ? { isAdmin: isSenderAdmin }
          : await isTelegramChatAdministrator(params.chatId, params.fromUser.id);
      isSenderAdmin = adminCheck.isAdmin;
      const free = await isMemberAllFree(params.group.id, params.fromUser.id);
      if (!free && !(policy.protectAdmins && adminCheck.isAdmin)) {
        if (params.group.canDeleteMessages && params.messageId) {
          await deleteTelegramMessage({ chatId: params.chatId, messageId: params.messageId });
          await markRetainedMessageDeleted(params.chatId, params.messageId);
        }
        await logModerationAction({
          groupId: params.group.id,
          telegramChatId: params.chatId,
          action: 'slowmode_enforced',
          targetTelegramId: params.fromUser.id,
          targetName: params.fromUser.first_name || params.fromUser.username || 'Member',
          reason: `Message exceeded ${policy.slowModeSeconds}s slowmode interval`,
          telegramMessageId: params.messageId,
        });
        return { blocked: true, reason: 'slowmode', isAdmin: isSenderAdmin };
      }
    }
    slowModeLastMessageMap.set(key, nowMs);
  }

  // Auto-replies and keywords (with 8s per-keyword cooldown to stop spam loops)
  if (text.length > 0 && !text.startsWith('/') && autoReplies.length > 0) {
    for (const rule of autoReplies) {
      if (matchesSafeKeyword(text, rule.triggerText) && rule.responseText.trim()) {
        const cdKey = `${params.group.id}:${rule.kind}:${rule.triggerText}`;
        const lastAt = keywordCooldownMap.get(cdKey) ?? 0;
        if (Date.now() - lastAt >= 8_000) {
          keywordCooldownMap.set(cdKey, Date.now());
          const sent = await sendTelegramMessage({
            chatId: params.chatId,
            replyToMessageId: params.messageId,
            parseMode: 'HTML',
            text: escapeHtmlSafe(rule.responseText),
          });
          if (sent.ok && sent.messageId) {
            await recordRetainedMessage({
              groupId: params.group.id,
              telegramChatId: params.chatId,
              telegramMessageId: sent.messageId,
              senderName: 'KRISH GROUP RANKING PRO',
              senderIsAdmin: true,
              sentByBot: true,
              messageType: 'text',
              textContent: rule.responseText,
            });
          }
          await db
            .update(groupKeywords)
            .set({ matchCount: sql`${groupKeywords.matchCount} + 1`, updatedAt: new Date() })
            .where(eq(groupKeywords.id, rule.id))
            .catch(() => {});
        }
        break;
      }
    }
  }

  return { blocked: false, isAdmin: isSenderAdmin };
}
