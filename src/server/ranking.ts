import { and, desc, eq, gte, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  activityEvents,
  blockedGroups,
  botChannels,
  botGroups,
  channels,
  dailyScores,
  federationBans,
  federationMembers,
  federations,
  groupMembers,
  groups,
  monthlyScores,
  rankingSnapshots,
  scoreRules,
  weeklyScores,
} from '../db/schema.ts';
import { writeAuditLog } from '../db/users.ts';
import { getActiveBotContext } from './bot-context.ts';
import {
  escapeTelegramHtml,
  handleTelegramCallbackQuery,
  handleTelegramCommandUpdate,
} from './bot-commands.ts';
import type {
  BroadcastCommandMessage,
  TelegramCallbackQuery,
  TelegramMediaPayload,
} from './broadcast-commands.ts';
import {
  handleWhisperChosenInlineResult,
  handleWhisperInlineQuery,
  type TelegramChosenInlineResultPayload,
  type TelegramInlineQueryPayload,
} from './whisper-system.ts';
import { handlePrivateDmTotpAutoDetect } from './totp-vault-pro.ts';
import {
  approveChatJoinRequest,
  banTelegramChatMember,
  clearChatMediaRestricted,
  deleteTelegramMessage,
  getVerifiedBotInfo,
  hashTelegramActorId,
  isTelegramChatAdministrator,
  sendTelegramMediaMessage,
  sendTelegramMessage,
  verifyAndFetchTelegramGroup,
  type TelegramChatInviteLink,
} from './telegram.ts';
import { getGroupWelcomePhotoConfig } from './photo-studio-pro.ts';
import { isMemberAllFree } from './free-permissions.ts';
import { isGroupAutoApproveEnabled } from './kawaii-upgrade-commands.ts';
import { getOrCreateGroupSettings, recordDetectedTelegramDestination, syncGroupXpAndAchievements } from './platform.ts';
import { enqueueAutoDeleteIfEnabled } from './auto-delete.ts';
import { maybeSendWelcomePromoForGroup } from './auto-promo-pro.ts';
import {
  handlePreCheckoutQueryUpdate,
  handleSuccessfulPaymentMessage,
  type TelegramPreCheckoutQuery,
  type TelegramSuccessfulPayment,
} from './telegram-stars.ts';
import {
  isVoiceChatServiceMessage,
  processTelegramVoiceChatUpdate,
} from './voice-invite-tracker.ts';
import {
  handlePersistentKeyboardMessage,
  matchPersistentKeyboardButton,
} from './infinite-keyboard-and-explorer.ts';
import {
  buildGroupAdminQuickSetupPayload,
  recordVerifiedGroupInstallReferral,
} from './viral-ux-engine.ts';
import {
  detectUnauthorizedInviteLinkShare,
  trackChatJoinRequestInvite,
  trackMemberInviteLinkJoin,
} from './group-link-system.ts';
import {
  handleIncomingQuizCreatorMessage,
  handleQuizInlineQuery,
  handleQuizPollAnswerUpdate,
} from './advanced-quiz-system.ts';
export async function recordObservedGroupMember(params: {
  groupId: number;
  telegramChatId: string;
  user: {
    id: number;
    is_bot?: boolean;
    first_name?: string;
    last_name?: string;
    username?: string;
  };
  status?: string;
  isAdmin?: boolean;
  incrementMessages?: boolean;
}): Promise<void> {
  if (!params.user || !params.user.id) return;
  try {
    const now = new Date();
    const userIdStr = String(params.user.id);
    const status = params.status || 'member';
    const isAdmin =
      typeof params.isAdmin === 'boolean'
        ? params.isAdmin
        : status === 'creator' || status === 'administrator';

    await db
      .insert(groupMembers)
      .values({
        groupId: params.groupId,
        telegramChatId: params.telegramChatId,
        telegramUserId: userIdStr,
        username: params.user.username || null,
        firstName: (params.user.first_name || params.user.username || 'Member').slice(0, 120),
        lastName: params.user.last_name ? params.user.last_name.slice(0, 120) : null,
        isBot: Boolean(params.user.is_bot),
        isAdmin,
        status,
        messageCount: params.incrementMessages ? 1 : 0,
        lastSeenAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [groupMembers.groupId, groupMembers.telegramUserId],
        set: {
          username: params.user.username ?? sql`${groupMembers.username}`,
          firstName: params.user.first_name
            ? params.user.first_name.slice(0, 120)
            : sql`${groupMembers.firstName}`,
          isAdmin,
          status,
          messageCount: params.incrementMessages
            ? sql`${groupMembers.messageCount} + 1`
            : sql`${groupMembers.messageCount}`,
          lastSeenAt: now,
          updatedAt: now,
        },
      });
  } catch (err) {
    console.warn('[GroupMember] Failed to record observed member:', err);
  }
}
import { enforceGroupIncomingProtections } from './group-management.ts';
import {
  enforceAdvancedAutoModeration,
  getOrCreateGroupMessagePolicy,
  handleEditedGroupMessage,
  logModerationAction,
  markRetainedMessageDeleted,
  recordRetainedMessage,
} from './message-retention.ts';
import { evaluateSecurityGuardMessage } from './krish-guard-couple-tag.ts';
import { enforceNsfwStickerGuard } from './nsfw-sticker-guard.ts';
import { observeUserIdentityForSangmata } from './sangmata-name-tracker.ts';
import { maybeAutoReactIncomingMessage } from './auto-reaction-engine.ts';
import { maybeProcessGroupCountingMessage } from './community-fun-engines.ts';
import { handleIncomingAiChatMessage } from './ai-chatbot.ts';
import {
  executeConfiguredProtectionAction,
  getGroupProtectionConfig,
  isSenderExemptFromGroupProtection,
  recordAndCheckRepeatedSpam,
} from './advanced-protection-system.ts';
import {
  handleIncomingHangmanGuess,
  recordUserActivityPoints,
} from './bot-pro-commands.ts';
import { handleIncomingUltimateGameMessage } from './bot-ultimate-games.ts';
import { handleIncomingUltimateSecurityAndAfk } from './bot-ultimate-suite.ts';
import { handleJoinRequestBioProtection } from './alexa-protection-referral.ts';
import { handleIncomingIrisWordMessage } from './iris-expansion-engine.ts';
import { recordQuotlyMessageSnapshot } from './quotly-pro.ts';
import {
  enforceSecurityProIncomingMessage,
  executeSecurityProRuleAction,
  getOrCreateSecurityProConfig,
  handleSecurityProMemberJoin,
} from './krish-security-pro.ts';
import { getActiveRankBoost } from './ranking-pro-upgrades.ts';

// Sliding-window flood tracker: Map<`${groupId}:${actorHash}`, number[]>
const recentActorMessageTimestamps = new Map<string, number[]>();
// 30s dedup tracker so welcome/goodbye/fedban never double-fire when both chat_member & service updates arrive
const recentMembershipNoticeKeys = new Map<string, number>();

function markMembershipNoticeOnce(key: string): boolean {
  const now = Date.now();
  const prev = recentMembershipNoticeKeys.get(key);
  if (prev && now - prev < 30_000) return false;
  recentMembershipNoticeKeys.set(key, now);
  if (recentMembershipNoticeKeys.size > 500) {
    for (const [k, ts] of recentMembershipNoticeKeys.entries()) {
      if (now - ts > 60_000) recentMembershipNoticeKeys.delete(k);
    }
  }
  return true;
}

interface TemplateUserInfo {
  id?: number;
  first_name?: string;
  last_name?: string;
  username?: string;
}

function formatGroupTemplate(
  template: string,
  userInfo: TemplateUserInfo | string,
  groupTitle: string,
  memberCount?: number
): string {
  const uObj: TemplateUserInfo =
    typeof userInfo === 'string' ? { first_name: userInfo } : userInfo || {};
  const firstName = uObj.first_name || (uObj.username ? `@${uObj.username}` : 'Member');
  const fullName = [uObj.first_name, uObj.last_name].filter(Boolean).join(' ').trim() || firstName;
  const userTag = uObj.username
    ? `@${uObj.username}`
    : uObj.id
      ? `<a href="tg://user?id=${uObj.id}">${escapeTelegramHtml(fullName)}</a>`
      : `<b>${escapeTelegramHtml(fullName)}</b>`;
  const usernameText = uObj.username ? `@${uObj.username}` : fullName;

  return escapeTelegramHtml(template)
    .replace(/\{user\}/gi, userTag)
    .replace(/\{first_name\}/gi, `<b>${escapeTelegramHtml(firstName)}</b>`)
    .replace(/\{username\}/gi, escapeTelegramHtml(usernameText))
    .replace(/\{id\}/gi, uObj.id ? `<code>${uObj.id}</code>` : '')
    .replace(/\{group\}/gi, `<b>${escapeTelegramHtml(groupTitle)}</b>`)
    .replace(/\{count\}/gi, memberCount !== undefined ? `<b>${memberCount}</b>` : '');
}

async function enforceFederationBanOnJoin(params: {
  group: typeof groups.$inferSelect;
  chatId: string;
  user: TemplateUserInfo & { id: number };
}): Promise<boolean> {
  try {
    const memberships = await db
      .select({ federationId: federationMembers.federationId })
      .from(federationMembers)
      .where(eq(federationMembers.telegramChatId, params.chatId));
    if (memberships.length === 0) return false;

    const userIdStr = String(params.user.id);
    for (const mem of memberships) {
      const [ban] = await db
        .select()
        .from(federationBans)
        .where(
          and(
            eq(federationBans.federationId, mem.federationId),
            eq(federationBans.telegramUserId, userIdStr)
          )
        )
        .limit(1);
      if (!ban) continue;

      const [fed] = await db
        .select()
        .from(federations)
        .where(eq(federations.id, mem.federationId))
        .limit(1);
      if (fed?.ownerUserId === userIdStr) continue;

      const tgAdmin = await isTelegramChatAdministrator(params.chatId, params.user.id).catch(() => ({
        isAdmin: false,
      }));
      if (tgAdmin.isAdmin) continue;

      if (params.group.canRestrictMembers) {
        const banRes = await banTelegramChatMember({ chatId: params.chatId, userId: params.user.id });
        if (banRes.ok && markMembershipNoticeOnce(`fedban:${params.chatId}:${userIdStr}`)) {
          const displayName =
            [params.user.first_name, params.user.last_name].filter(Boolean).join(' ').trim() ||
            params.user.username ||
            userIdStr;
          await logModerationAction({
            groupId: params.group.id,
            telegramChatId: params.chatId,
            action: 'federation_ban_enforced',
            targetTelegramId: userIdStr,
            targetName: displayName,
            reason: `Federation #${mem.federationId}: ${ban.reason || 'FedBan active'}`,
          });
          await sendTelegramMessage({
            chatId: params.chatId,
            parseMode: 'HTML',
            text: [
              `╭━━━〔 ✧ <b>FEDERATION BAN ENFORCED</b> ✧ 〕━━━╮`,
              `│`,
              `│ 🚫 <b>User:</b> ${escapeTelegramHtml(displayName)} (<code>${userIdStr}</code>)`,
              `│ 🌐 <b>Federation:</b> ${escapeTelegramHtml(fed?.name || `#${mem.federationId}`)}`,
              `│ 📝 <b>Reason:</b> ${escapeTelegramHtml(ban.reason || 'Banned across federation')}`,
              `│`,
              `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━╯`,
              `୨୧ ♡ ✧ ꒰ Auto Federation Guard ꒱ ʚɞ`,
            ].join('\n'),
          }).catch(() => {});
        }
        return banRes.ok;
      }
    }
  } catch (err) {
    console.warn('[Federation] Join check skipped:', err);
  }
  return false;
}

async function sendGroupWelcomeOrGoodbyeIfEnabled(params: {
  group: typeof groups.$inferSelect;
  chatId: string;
  kind: 'welcome' | 'goodbye';
  user: TemplateUserInfo & { id: number };
  memberCount: number;
  settings?: Awaited<ReturnType<typeof getOrCreateGroupSettings>>;
}): Promise<void> {
  if (!markMembershipNoticeOnce(`${params.kind}:${params.chatId}:${params.user.id}`)) return;
  try {
    const settings = params.settings ?? (await getOrCreateGroupSettings(params.group.id));
    if (params.kind === 'welcome' && settings.welcomeEnabled) {
      const welcomePhoto = await getGroupWelcomePhotoConfig(params.chatId);
      if (welcomePhoto?.welcomePhotoFileId) {
        const captionTemplate =
          welcomePhoto.welcomePhotoCaption ||
          settings.welcomeMessage ||
          'Welcome {user} to {group}!';
        await sendTelegramMediaMessage({
          chatId: params.chatId,
          mediaType: 'photo',
          mediaSource: 'file_id',
          mediaRef: welcomePhoto.welcomePhotoFileId,
          caption: formatGroupTemplate(captionTemplate, params.user, params.group.title, params.memberCount),
          parseMode: 'HTML',
        });
      } else if (settings.welcomeMessage) {
        await sendTelegramMessage({
          chatId: params.chatId,
          text: formatGroupTemplate(settings.welcomeMessage, params.user, params.group.title, params.memberCount),
          parseMode: 'HTML',
        });
      }
    } else if (params.kind === 'goodbye' && settings.goodbyeEnabled && settings.goodbyeMessage) {
      await sendTelegramMessage({
        chatId: params.chatId,
        text: formatGroupTemplate(settings.goodbyeMessage, params.user, params.group.title, params.memberCount),
        parseMode: 'HTML',
      });
    }
  } catch (welcomeErr) {
    console.warn('[Group Management] Welcome/goodbye message skipped:', welcomeErr);
  }
}

export interface ScoreRuleDefinition {
  ruleKey: string;
  label: string;
  description: string;
  value: string;
  unit: string;
}

export const DEFAULT_SCORE_RULES: ScoreRuleDefinition[] = [
  {
    ruleKey: 'message_points',
    label: 'Verified Message Activity',
    description: 'Points awarded per verified non-spam message collected via Telegram webhook.',
    value: '1.00',
    unit: 'points',
  },
  {
    ruleKey: 'active_participant_bonus',
    label: 'Active Participant Daily Bonus',
    description: 'Daily bonus awarded per unique non-bot member participating in a group.',
    value: '5.00',
    unit: 'points',
  },
  {
    ruleKey: 'member_join_points',
    label: 'Verified Member Join',
    description: 'Points awarded when a real member join event is received via chat_member updates.',
    value: '3.00',
    unit: 'points',
  },
  {
    ruleKey: 'member_leave_penalty',
    label: 'Member Leave Adjustment',
    description: 'Score adjustment applied when a member leaves or is removed from the group.',
    value: '-1.00',
    unit: 'points',
  },
  {
    ruleKey: 'spam_cooldown_seconds',
    label: 'Anti-Spam Cooldown Window',
    description: 'Minimum seconds required between consecutive scored messages from the same member.',
    value: '15.00',
    unit: 'seconds',
  },
  {
    ruleKey: 'daily_user_message_cap',
    label: 'Daily Scored Message Cap per Member',
    description: 'Maximum scored messages counted per member per group within a single UTC day.',
    value: '40.00',
    unit: 'messages',
  },
  {
    ruleKey: 'min_message_length',
    label: 'Minimum Message Character Length',
    description: 'Minimum text/caption characters required for a message to earn activity points.',
    value: '3.00',
    unit: 'chars',
  },
];

export interface ActiveRuleConfig {
  messagePoints: number;
  activeParticipantBonus: number;
  memberJoinPoints: number;
  memberLeavePenalty: number;
  spamCooldownSeconds: number;
  dailyUserMessageCap: number;
  minMessageLength: number;
}

export function getPeriodKeys(date: Date = new Date()) {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  const scoreDate = `${year}-${month}-${day}`;
  const scoreMonth = `${year}-${month}`;

  // Compute ISO 8601 week (UTC)
  const target = new Date(Date.UTC(year, date.getUTCMonth(), date.getUTCDate()));
  const dayNum = target.getUTCDay() || 7;
  target.setUTCDate(target.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(target.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((target.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  const scoreWeek = `${target.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;

  return { scoreDate, scoreWeek, scoreMonth };
}

let scoreRulesSeeded = false;
let cachedScoreRuleRows: (typeof scoreRules.$inferSelect)[] | null = null;
let cachedScoreRulesExpiresAt = 0;
const SCORE_RULES_CACHE_TTL_MS = 30_000;

export function invalidateScoreRulesCache() {
  cachedScoreRuleRows = null;
  cachedScoreRulesExpiresAt = 0;
}

export async function ensureDefaultScoreRules(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && cachedScoreRuleRows && now < cachedScoreRulesExpiresAt) {
    return cachedScoreRuleRows;
  }

  try {
    let rows = await db.select().from(scoreRules).orderBy(scoreRules.id);
    if (!scoreRulesSeeded || rows.length < DEFAULT_SCORE_RULES.length) {
      await db
        .insert(scoreRules)
        .values(
          DEFAULT_SCORE_RULES.map((rule) => ({
            ruleKey: rule.ruleKey,
            label: rule.label,
            description: rule.description,
            value: rule.value,
            unit: rule.unit,
            isActive: true,
          }))
        )
        .onConflictDoNothing({ target: scoreRules.ruleKey });
      scoreRulesSeeded = true;
      rows = await db.select().from(scoreRules).orderBy(scoreRules.id);
    }

    cachedScoreRuleRows = rows;
    cachedScoreRulesExpiresAt = Date.now() + SCORE_RULES_CACHE_TTL_MS;
    return rows;
  } catch (error) {
    // If we have a recent cached copy and Cloud SQL briefly hiccupped, serve it rather than dropping a live Telegram update
    if (cachedScoreRuleRows && cachedScoreRuleRows.length > 0) {
      console.warn('Transient score rules refresh failure; serving cached score rules:', error);
      return cachedScoreRuleRows;
    }
    console.error('Failed to load score rules:', error);
    throw new Error('Unable to load scoring rules.', { cause: error });
  }
}

export async function getActiveRuleConfig(): Promise<ActiveRuleConfig> {
  const rows = await ensureDefaultScoreRules();
  const map = new Map<string, number>();
  for (const r of rows) {
    if (r.isActive) {
      map.set(r.ruleKey, Number(r.value));
    }
  }

  return {
    messagePoints: map.get('message_points') ?? 1,
    activeParticipantBonus: map.get('active_participant_bonus') ?? 5,
    memberJoinPoints: map.get('member_join_points') ?? 3,
    memberLeavePenalty: map.get('member_leave_penalty') ?? -1,
    spamCooldownSeconds: Math.max(0, map.get('spam_cooldown_seconds') ?? 15),
    dailyUserMessageCap: Math.max(1, map.get('daily_user_message_cap') ?? 40),
    minMessageLength: Math.max(0, map.get('min_message_length') ?? 3),
  };
}

export async function recomputeGroupAggregates(
  groupId: number,
  periods: { scoreDate: string; scoreWeek: string; scoreMonth: string },
  rules: ActiveRuleConfig
) {
  // 1. Daily aggregate for groupId + scoreDate
  const dailyEvents = await db
    .select({
      eventType: activityEvents.eventType,
      isAccepted: activityEvents.isAccepted,
      actorHash: activityEvents.actorHash,
      pointsAwarded: activityEvents.pointsAwarded,
    })
    .from(activityEvents)
    .where(
      and(
        eq(activityEvents.groupId, groupId),
        eq(activityEvents.eventDate, periods.scoreDate)
      )
    );

  let dMsg = 0;
  let dJoins = 0;
  let dLeaves = 0;
  let dSpam = 0;
  let dActivityPts = 0;
  let dGrowthPts = 0;
  const dailyActors = new Set<string>();

  for (const ev of dailyEvents) {
    if (!ev.isAccepted) {
      if (ev.eventType === 'message') dSpam += 1;
      continue;
    }
    if (ev.eventType === 'message') {
      dMsg += 1;
      dActivityPts += Number(ev.pointsAwarded);
      dailyActors.add(ev.actorHash);
    } else if (ev.eventType === 'member_join') {
      dJoins += 1;
      dGrowthPts += Number(ev.pointsAwarded);
    } else if (ev.eventType === 'member_leave') {
      dLeaves += 1;
      dGrowthPts += Number(ev.pointsAwarded);
    }
  }

  const dActiveParticipants = dailyActors.size;
  const dParticipationPts = dActiveParticipants * rules.activeParticipantBonus;
  const dTotal = Math.max(0, dActivityPts + dParticipationPts + dGrowthPts);

  await db
    .insert(dailyScores)
    .values({
      groupId,
      scoreDate: periods.scoreDate,
      messageCount: dMsg,
      activeParticipants: dActiveParticipants,
      verifiedJoins: dJoins,
      verifiedLeaves: dLeaves,
      rejectedSpamCount: dSpam,
      activityPoints: dActivityPts.toFixed(2),
      participationPoints: dParticipationPts.toFixed(2),
      growthPoints: dGrowthPts.toFixed(2),
      totalScore: dTotal.toFixed(2),
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [dailyScores.groupId, dailyScores.scoreDate],
      set: {
        messageCount: dMsg,
        activeParticipants: dActiveParticipants,
        verifiedJoins: dJoins,
        verifiedLeaves: dLeaves,
        rejectedSpamCount: dSpam,
        activityPoints: dActivityPts.toFixed(2),
        participationPoints: dParticipationPts.toFixed(2),
        growthPoints: dGrowthPts.toFixed(2),
        totalScore: dTotal.toFixed(2),
        updatedAt: new Date(),
      },
    });

  // 2. Weekly aggregate for groupId + scoreWeek
  const weekEvents = await db
    .select({
      eventType: activityEvents.eventType,
      isAccepted: activityEvents.isAccepted,
      actorHash: activityEvents.actorHash,
      eventDate: activityEvents.eventDate,
      pointsAwarded: activityEvents.pointsAwarded,
    })
    .from(activityEvents)
    .where(
      and(
        eq(activityEvents.groupId, groupId),
        eq(activityEvents.eventWeek, periods.scoreWeek),
        eq(activityEvents.isAccepted, true)
      )
    );

  let wMsg = 0;
  let wJoins = 0;
  let wLeaves = 0;
  let wActivityPts = 0;
  let wGrowthPts = 0;
  const wUniqueActors = new Set<string>();
  const wDailyActorPairs = new Set<string>();

  for (const ev of weekEvents) {
    if (ev.eventType === 'message') {
      wMsg += 1;
      wActivityPts += Number(ev.pointsAwarded);
      wUniqueActors.add(ev.actorHash);
      wDailyActorPairs.add(`${ev.eventDate}:${ev.actorHash}`);
    } else if (ev.eventType === 'member_join') {
      wJoins += 1;
      wGrowthPts += Number(ev.pointsAwarded);
    } else if (ev.eventType === 'member_leave') {
      wLeaves += 1;
      wGrowthPts += Number(ev.pointsAwarded);
    }
  }

  const wParticipationPts = wDailyActorPairs.size * rules.activeParticipantBonus;
  const wTotal = Math.max(0, wActivityPts + wParticipationPts + wGrowthPts);

  await db
    .insert(weeklyScores)
    .values({
      groupId,
      scoreWeek: periods.scoreWeek,
      messageCount: wMsg,
      activeParticipants: wUniqueActors.size,
      verifiedJoins: wJoins,
      verifiedLeaves: wLeaves,
      activityPoints: wActivityPts.toFixed(2),
      participationPoints: wParticipationPts.toFixed(2),
      growthPoints: wGrowthPts.toFixed(2),
      totalScore: wTotal.toFixed(2),
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [weeklyScores.groupId, weeklyScores.scoreWeek],
      set: {
        messageCount: wMsg,
        activeParticipants: wUniqueActors.size,
        verifiedJoins: wJoins,
        verifiedLeaves: wLeaves,
        activityPoints: wActivityPts.toFixed(2),
        participationPoints: wParticipationPts.toFixed(2),
        growthPoints: wGrowthPts.toFixed(2),
        totalScore: wTotal.toFixed(2),
        updatedAt: new Date(),
      },
    });

  // 3. Monthly aggregate for groupId + scoreMonth
  const monthEvents = await db
    .select({
      eventType: activityEvents.eventType,
      isAccepted: activityEvents.isAccepted,
      actorHash: activityEvents.actorHash,
      eventDate: activityEvents.eventDate,
      pointsAwarded: activityEvents.pointsAwarded,
    })
    .from(activityEvents)
    .where(
      and(
        eq(activityEvents.groupId, groupId),
        eq(activityEvents.eventMonth, periods.scoreMonth),
        eq(activityEvents.isAccepted, true)
      )
    );

  let mMsg = 0;
  let mJoins = 0;
  let mLeaves = 0;
  let mActivityPts = 0;
  let mGrowthPts = 0;
  const mUniqueActors = new Set<string>();
  const mDailyActorPairs = new Set<string>();

  for (const ev of monthEvents) {
    if (ev.eventType === 'message') {
      mMsg += 1;
      mActivityPts += Number(ev.pointsAwarded);
      mUniqueActors.add(ev.actorHash);
      mDailyActorPairs.add(`${ev.eventDate}:${ev.actorHash}`);
    } else if (ev.eventType === 'member_join') {
      mJoins += 1;
      mGrowthPts += Number(ev.pointsAwarded);
    } else if (ev.eventType === 'member_leave') {
      mLeaves += 1;
      mGrowthPts += Number(ev.pointsAwarded);
    }
  }

  const mParticipationPts = mDailyActorPairs.size * rules.activeParticipantBonus;
  const mTotal = Math.max(0, mActivityPts + mParticipationPts + mGrowthPts);

  await db
    .insert(monthlyScores)
    .values({
      groupId,
      scoreMonth: periods.scoreMonth,
      messageCount: mMsg,
      activeParticipants: mUniqueActors.size,
      verifiedJoins: mJoins,
      verifiedLeaves: mLeaves,
      activityPoints: mActivityPts.toFixed(2),
      participationPoints: mParticipationPts.toFixed(2),
      growthPoints: mGrowthPts.toFixed(2),
      totalScore: mTotal.toFixed(2),
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [monthlyScores.groupId, monthlyScores.scoreMonth],
      set: {
        messageCount: mMsg,
        activeParticipants: mUniqueActors.size,
        verifiedJoins: mJoins,
        verifiedLeaves: mLeaves,
        activityPoints: mActivityPts.toFixed(2),
        participationPoints: mParticipationPts.toFixed(2),
        growthPoints: mGrowthPts.toFixed(2),
        totalScore: mTotal.toFixed(2),
        updatedAt: new Date(),
      },
    });

  // 4. Recompute group's all-time totals from daily_scores
  const allDaily = await db
    .select({
      totalScore: dailyScores.totalScore,
      messageCount: dailyScores.messageCount,
      verifiedJoins: dailyScores.verifiedJoins,
      verifiedLeaves: dailyScores.verifiedLeaves,
    })
    .from(dailyScores)
    .where(eq(dailyScores.groupId, groupId));

  let allTimeScore = 0;
  let totalVerifiedEvents = 0;
  let totalVerifiedJoins = 0;
  let totalVerifiedLeaves = 0;

  for (const row of allDaily) {
    allTimeScore += Number(row.totalScore);
    totalVerifiedEvents += row.messageCount + row.verifiedJoins + row.verifiedLeaves;
    totalVerifiedJoins += row.verifiedJoins;
    totalVerifiedLeaves += row.verifiedLeaves;
  }

  await db
    .update(groups)
    .set({
      allTimeScore: allTimeScore.toFixed(2),
      totalVerifiedEvents,
      totalVerifiedJoins,
      totalVerifiedLeaves,
      lastEventAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(groups.id, groupId));
}

export async function recomputePeriodRanks(periods: {
  scoreDate: string;
  scoreWeek: string;
  scoreMonth: string;
}) {
  // Single-statement SQL window-function rank updates (replaces 300+ sequential N+1 UPDATE queries per poll batch)
  await Promise.all([
    db.execute(sql`
      UPDATE daily_scores ds
      SET rank = ranked.new_rank
      FROM (
        SELECT ds2.id,
               ROW_NUMBER() OVER (
                 ORDER BY ds2.total_score DESC, ds2.active_participants DESC, ds2.id ASC
               )::int AS new_rank
        FROM daily_scores ds2
        INNER JOIN groups g ON g.id = ds2.group_id
        WHERE ds2.score_date = ${periods.scoreDate} AND g.is_active = true
      ) ranked
      WHERE ds.id = ranked.id AND ds.rank IS DISTINCT FROM ranked.new_rank
    `),
    db.execute(sql`
      UPDATE weekly_scores ws
      SET rank = ranked.new_rank
      FROM (
        SELECT ws2.id,
               ROW_NUMBER() OVER (
                 ORDER BY ws2.total_score DESC, ws2.active_participants DESC, ws2.id ASC
               )::int AS new_rank
        FROM weekly_scores ws2
        INNER JOIN groups g ON g.id = ws2.group_id
        WHERE ws2.score_week = ${periods.scoreWeek} AND g.is_active = true
      ) ranked
      WHERE ws.id = ranked.id AND ws.rank IS DISTINCT FROM ranked.new_rank
    `),
    db.execute(sql`
      UPDATE monthly_scores ms
      SET rank = ranked.new_rank
      FROM (
        SELECT ms2.id,
               ROW_NUMBER() OVER (
                 ORDER BY ms2.total_score DESC, ms2.active_participants DESC, ms2.id ASC
               )::int AS new_rank
        FROM monthly_scores ms2
        INNER JOIN groups g ON g.id = ms2.group_id
        WHERE ms2.score_month = ${periods.scoreMonth} AND g.is_active = true
      ) ranked
      WHERE ms.id = ranked.id AND ms.rank IS DISTINCT FROM ranked.new_rank
    `),
    db.execute(sql`
      UPDATE groups g
      SET previous_all_time_rank = CASE
            WHEN g.all_time_rank IS NOT NULL AND g.all_time_rank <> ranked.new_rank
              THEN g.all_time_rank
            ELSE g.all_time_rank
          END,
          all_time_rank = ranked.new_rank
      FROM (
        SELECT id,
               ROW_NUMBER() OVER (
                 ORDER BY all_time_score DESC, member_count DESC, id ASC
               )::int AS new_rank
        FROM groups
        WHERE is_active = true
      ) ranked
      WHERE g.id = ranked.id AND g.all_time_rank IS DISTINCT FROM ranked.new_rank
    `),
  ]);
}

export async function captureRankingSnapshot(
  periodType: 'daily' | 'weekly' | 'monthly' | 'all_time'
) {
  const periods = getPeriodKeys(new Date());
  let periodKey = 'all_time';
  const rowsToInsert: Array<{
    groupId: number;
    periodType: string;
    periodKey: string;
    rank: number;
    previousRank: number | null;
    totalScore: string;
    memberCount: number;
    activeParticipants: number;
  }> = [];

  if (periodType === 'all_time') {
    await recomputePeriodRanks(periods);
    const ranked = await db
      .select()
      .from(groups)
      .where(eq(groups.isActive, true))
      .orderBy(desc(groups.allTimeScore), desc(groups.memberCount), groups.id);

    for (let i = 0; i < ranked.length; i++) {
      const g = ranked[i];
      rowsToInsert.push({
        groupId: g.id,
        periodType: 'all_time',
        periodKey: 'all_time',
        rank: i + 1,
        previousRank: g.previousAllTimeRank,
        totalScore: g.allTimeScore,
        memberCount: g.memberCount,
        activeParticipants: 0,
      });
    }
  } else if (periodType === 'daily') {
    periodKey = periods.scoreDate;
    await recomputePeriodRanks(periods);
    const ranked = await db
      .select({
        groupId: dailyScores.groupId,
        rank: dailyScores.rank,
        totalScore: dailyScores.totalScore,
        activeParticipants: dailyScores.activeParticipants,
        memberCount: groups.memberCount,
      })
      .from(dailyScores)
      .innerJoin(groups, eq(dailyScores.groupId, groups.id))
      .where(and(eq(dailyScores.scoreDate, periodKey), eq(groups.isActive, true)))
      .orderBy(desc(dailyScores.totalScore), desc(dailyScores.activeParticipants));

    for (let i = 0; i < ranked.length; i++) {
      const r = ranked[i];
      rowsToInsert.push({
        groupId: r.groupId,
        periodType: 'daily',
        periodKey,
        rank: i + 1,
        previousRank: null,
        totalScore: r.totalScore,
        memberCount: r.memberCount,
        activeParticipants: r.activeParticipants,
      });
    }
  } else if (periodType === 'weekly') {
    periodKey = periods.scoreWeek;
    await recomputePeriodRanks(periods);
    const ranked = await db
      .select({
        groupId: weeklyScores.groupId,
        totalScore: weeklyScores.totalScore,
        activeParticipants: weeklyScores.activeParticipants,
        memberCount: groups.memberCount,
      })
      .from(weeklyScores)
      .innerJoin(groups, eq(weeklyScores.groupId, groups.id))
      .where(and(eq(weeklyScores.scoreWeek, periodKey), eq(groups.isActive, true)))
      .orderBy(desc(weeklyScores.totalScore), desc(weeklyScores.activeParticipants));

    for (let i = 0; i < ranked.length; i++) {
      const r = ranked[i];
      rowsToInsert.push({
        groupId: r.groupId,
        periodType: 'weekly',
        periodKey,
        rank: i + 1,
        previousRank: null,
        totalScore: r.totalScore,
        memberCount: r.memberCount,
        activeParticipants: r.activeParticipants,
      });
    }
  } else {
    periodKey = periods.scoreMonth;
    await recomputePeriodRanks(periods);
    const ranked = await db
      .select({
        groupId: monthlyScores.groupId,
        totalScore: monthlyScores.totalScore,
        activeParticipants: monthlyScores.activeParticipants,
        memberCount: groups.memberCount,
      })
      .from(monthlyScores)
      .innerJoin(groups, eq(monthlyScores.groupId, groups.id))
      .where(and(eq(monthlyScores.scoreMonth, periodKey), eq(groups.isActive, true)))
      .orderBy(desc(monthlyScores.totalScore), desc(monthlyScores.activeParticipants));

    for (let i = 0; i < ranked.length; i++) {
      const r = ranked[i];
      rowsToInsert.push({
        groupId: r.groupId,
        periodType: 'monthly',
        periodKey,
        rank: i + 1,
        previousRank: null,
        totalScore: r.totalScore,
        memberCount: r.memberCount,
        activeParticipants: r.activeParticipants,
      });
    }
  }

  if (rowsToInsert.length > 0) {
    await db.insert(rankingSnapshots).values(rowsToInsert);
  }

  return { capturedCount: rowsToInsert.length, periodType, periodKey };
}

export async function recalculateAllGroupScores() {
  const rules = await getActiveRuleConfig();
  const allGroups = await db.select({ id: groups.id }).from(groups);
  const distinctPeriods = await db
    .selectDistinct({
      groupId: activityEvents.groupId,
      eventDate: activityEvents.eventDate,
      eventWeek: activityEvents.eventWeek,
      eventMonth: activityEvents.eventMonth,
    })
    .from(activityEvents);

  // Re-score each accepted activity event based on current rules
  await db
    .update(activityEvents)
    .set({ pointsAwarded: rules.messagePoints.toFixed(2) })
    .where(and(eq(activityEvents.eventType, 'message'), eq(activityEvents.isAccepted, true)));

  await db
    .update(activityEvents)
    .set({ pointsAwarded: rules.memberJoinPoints.toFixed(2) })
    .where(and(eq(activityEvents.eventType, 'member_join'), eq(activityEvents.isAccepted, true)));

  await db
    .update(activityEvents)
    .set({ pointsAwarded: rules.memberLeavePenalty.toFixed(2) })
    .where(and(eq(activityEvents.eventType, 'member_leave'), eq(activityEvents.isAccepted, true)));

  const affectedDates = new Set<string>();
  const affectedWeeks = new Set<string>();
  const affectedMonths = new Set<string>();

  for (const p of distinctPeriods) {
    await recomputeGroupAggregates(
      p.groupId,
      {
        scoreDate: p.eventDate,
        scoreWeek: p.eventWeek,
        scoreMonth: p.eventMonth,
      },
      rules
    );
    affectedDates.add(p.eventDate);
    affectedWeeks.add(p.eventWeek);
    affectedMonths.add(p.eventMonth);
  }

  const nowPeriods = getPeriodKeys(new Date());
  affectedDates.add(nowPeriods.scoreDate);
  affectedWeeks.add(nowPeriods.scoreWeek);
  affectedMonths.add(nowPeriods.scoreMonth);

  for (const d of affectedDates) {
    await recomputePeriodRanks({
      scoreDate: d,
      scoreWeek: nowPeriods.scoreWeek,
      scoreMonth: nowPeriods.scoreMonth,
    });
  }
  for (const w of affectedWeeks) {
    await recomputePeriodRanks({
      scoreDate: nowPeriods.scoreDate,
      scoreWeek: w,
      scoreMonth: nowPeriods.scoreMonth,
    });
  }
  for (const m of affectedMonths) {
    await recomputePeriodRanks({
      scoreDate: nowPeriods.scoreDate,
      scoreWeek: nowPeriods.scoreWeek,
      scoreMonth: m,
    });
  }

  return {
    groupsProcessed: allGroups.length,
    periodsRecalculated: distinctPeriods.length,
  };
}

export interface TelegramWebhookUpdate {
  update_id: number;
  callback_query?: TelegramCallbackQuery;
  inline_query?: TelegramInlineQueryPayload;
  chosen_inline_result?: TelegramChosenInlineResultPayload;
  pre_checkout_query?: TelegramPreCheckoutQuery;
  poll_answer?: {
    poll_id: string;
    user?: { id: number; first_name?: string; last_name?: string; username?: string };
    voter_chat?: { id: number; title?: string };
    option_ids: number[];
  };
  edited_message?: TelegramWebhookUpdate['message'];
  message?: {
    message_id: number;
    date: number;
    text?: string;
    caption?: string;
    entities?: BroadcastCommandMessage['entities'];
    caption_entities?: BroadcastCommandMessage['caption_entities'];
    photo?: Array<{ file_id: string; width?: number; height?: number }>;
    video?: { file_id: string; file_name?: string; mime_type?: string };
    document?: { file_id: string; file_name?: string; mime_type?: string };
    sticker?: { file_id: string };
    poll?: { id: string; question?: string };
    successful_payment?: TelegramSuccessfulPayment;
    forward_from?: { id: number };
    forward_from_chat?: { id: number };
    forward_origin?: Record<string, unknown>;
    reply_to_message?: TelegramMediaPayload;
    sender_chat?: { id: number; type?: string; title?: string; username?: string };
    from?: { id: number; is_bot?: boolean; first_name?: string; last_name?: string; username?: string };
    chat: { id: number; type: string; title?: string; username?: string };
    new_chat_members?: Array<{ id: number; is_bot?: boolean; first_name?: string; last_name?: string; username?: string }>;
    left_chat_member?: { id: number; is_bot?: boolean; first_name?: string; last_name?: string; username?: string };
    pinned_message?: { message_id: number };
  };
  chat_join_request?: {
    chat: { id: number; type: string; title?: string; username?: string };
    from: { id: number; is_bot?: boolean; first_name?: string; last_name?: string; username?: string };
    date: number;
    bio?: string;
    invite_link?: TelegramChatInviteLink;
  };
  chat_member?: {
    date: number;
    from?: { id: number; is_bot?: boolean; first_name?: string; username?: string };
    chat: { id: number; type: string; title?: string; username?: string };
    old_chat_member: {
      status: string;
      user: { id: number; is_bot?: boolean; first_name?: string; username?: string };
    };
    new_chat_member: {
      status: string;
      user: { id: number; is_bot?: boolean; first_name?: string; username?: string };
    };
    invite_link?: TelegramChatInviteLink;
    via_chat_folder_invite_link?: boolean;
  };
  my_chat_member?: {
    date: number;
    from?: { id: number; is_bot?: boolean; first_name?: string; username?: string };
    chat: { id: number; type: string; title?: string; username?: string };
    old_chat_member?: {
      status: string;
      user?: { id: number; is_bot?: boolean; first_name?: string; username?: string };
    };
    new_chat_member: {
      status: string;
      can_post_messages?: boolean;
      can_pin_messages?: boolean;
      can_delete_messages?: boolean;
      can_restrict_members?: boolean;
      user: { id: number; is_bot?: boolean; first_name?: string; username?: string };
    };
  };
}

const VERIFIED_GROUP_CACHE_TTL_MS = 30_000;
const verifiedGroupCache = new Map<
  string,
  { group: typeof groups.$inferSelect | null; expiresAt: number }
>();

export function invalidateVerifiedGroupCache(chatId?: string) {
  if (chatId) {
    verifiedGroupCache.delete(String(chatId));
  } else {
    verifiedGroupCache.clear();
  }
}

const GROUP_ACTIVATION_WELCOME_TEXT = [
  '✅ Group Successfully Activated!',
  '🏆 KRISH GROUP RANKING PRO',
  'Your group is now active.',
  'Ranking tracking has started!',
].join('\n');

const activationWelcomeSentAt = new Map<string, number>();
const ACTIVATION_WELCOME_COOLDOWN_MS = 5 * 60 * 1000;

async function sendGroupActivationWelcome(
  chatId: string,
  groupRow?: typeof groups.$inferSelect | null
): Promise<void> {
  const now = Date.now();
  const lastSent = activationWelcomeSentAt.get(chatId);
  if (lastSent && now - lastSent < ACTIVATION_WELCOME_COOLDOWN_MS) {
    return;
  }
  activationWelcomeSentAt.set(chatId, now);
  if (activationWelcomeSentAt.size > 500) {
    const oldest = activationWelcomeSentAt.keys().next().value;
    if (oldest) activationWelcomeSentAt.delete(oldest);
  }

  let resolvedGroup = groupRow ?? null;
  if (!resolvedGroup) {
    const [found] = await db
      .select()
      .from(groups)
      .where(eq(groups.telegramChatId, chatId))
      .limit(1)
      .catch(() => []);
    resolvedGroup = found ?? null;
  }

  let res: { ok: boolean } = { ok: false };
  if (resolvedGroup) {
    const botInfo = await getVerifiedBotInfo().catch(() => null);
    const setupPayload = await buildGroupAdminQuickSetupPayload({
      group: resolvedGroup,
      botUsername: botInfo?.username || null,
    });
    res = await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      text: setupPayload.text,
      replyMarkup: setupPayload.replyMarkup,
    }).catch(() => ({ ok: false }));
  } else {
    res = await sendTelegramMessage({
      chatId,
      text: GROUP_ACTIVATION_WELCOME_TEXT,
    }).catch(() => ({ ok: false }));
  }

  if (!res?.ok) {
    activationWelcomeSentAt.delete(chatId);
  }
}

async function isGroupBlockedInRegistry(chatId: string): Promise<boolean> {
  const blocked = await db
    .select({ id: blockedGroups.id })
    .from(blockedGroups)
    .where(eq(blockedGroups.telegramChatId, chatId))
    .limit(1)
    .catch(() => []);
  return blocked.length > 0;
}

async function ensureVerifiedGroupRegistered(chatId: string) {
  const nowMs = Date.now();
  const cached = verifiedGroupCache.get(chatId);
  if (cached && nowMs < cached.expiresAt) {
    return cached.group;
  }

  if (await isGroupBlockedInRegistry(chatId)) {
    verifiedGroupCache.set(chatId, {
      group: null,
      expiresAt: nowMs + VERIFIED_GROUP_CACHE_TTL_MS,
    });
    return null;
  }

  const existing = await db
    .select()
    .from(groups)
    .where(eq(groups.telegramChatId, chatId))
    .limit(1);

  if (existing.length > 0 && existing[0].isActive) {
    verifiedGroupCache.set(chatId, {
      group: existing[0],
      expiresAt: nowMs + VERIFIED_GROUP_CACHE_TTL_MS,
    });
    return existing[0];
  }

  const verification = await verifyAndFetchTelegramGroup(chatId);
  if (!verification.ok) {
    verifiedGroupCache.set(chatId, {
      group: null,
      expiresAt: nowMs + 10_000,
    });
    return null;
  }

  const g = verification.group;
  const now = new Date();
  const upserted = await db
    .insert(groups)
    .values({
      telegramChatId: g.telegramChatId,
      title: g.title,
      username: g.username,
      chatType: g.chatType,
      description: g.description,
      memberCount: g.memberCount,
      baselineMemberCount: g.memberCount,
      botStatus: g.botStatus,
      canPinMessages: g.canPinMessages,
      canDeleteMessages: g.canDeleteMessages,
      canRestrictMembers: g.canRestrictMembers,
      isVerified: true,
      isActive: true,
      lastSyncedAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: groups.telegramChatId,
      set: {
        title: g.title,
        username: g.username,
        chatType: g.chatType,
        description: g.description,
        memberCount: g.memberCount,
        botStatus: g.botStatus,
        canPinMessages: g.canPinMessages,
        canDeleteMessages: g.canDeleteMessages,
        canRestrictMembers: g.canRestrictMembers,
        isVerified: true,
        isActive: true,
        lastSyncedAt: now,
        updatedAt: now,
      },
    })
    .returning();

  await getOrCreateGroupSettings(upserted[0].id);
  await recomputePeriodRanks(getPeriodKeys(now));
  await syncGroupXpAndAchievements(upserted[0].id);

  await writeAuditLog({
    action: existing.length > 0 ? 'group_auto_reactivated' : 'group_auto_activated',
    targetType: 'group',
    targetId: String(upserted[0].id),
    status: 'success',
    details: {
      telegramChatId: g.telegramChatId,
      title: g.title,
      memberCount: g.memberCount,
      botStatus: g.botStatus,
    },
  });

  verifiedGroupCache.set(chatId, {
    group: upserted[0],
    expiresAt: Date.now() + VERIFIED_GROUP_CACHE_TTL_MS,
  });

  return upserted[0];
}

export interface DeferredRankingTarget {
  groupId: number;
  periods: { scoreDate: string; scoreWeek: string; scoreMonth: string };
}

export async function flushDeferredRankingRecomputations(
  targets: DeferredRankingTarget[]
): Promise<void> {
  if (targets.length === 0) return;
  const rules = await getActiveRuleConfig();

  const seenGroupPeriod = new Set<string>();
  const uniqueGroupIds = new Set<number>();
  const uniquePeriods = new Map<
    string,
    { scoreDate: string; scoreWeek: string; scoreMonth: string }
  >();

  for (const t of targets) {
    uniqueGroupIds.add(t.groupId);
    const gpKey = `${t.groupId}:${t.periods.scoreDate}:${t.periods.scoreWeek}:${t.periods.scoreMonth}`;
    if (!seenGroupPeriod.has(gpKey)) {
      seenGroupPeriod.add(gpKey);
      await recomputeGroupAggregates(t.groupId, t.periods, rules);
    }
    const pKey = `${t.periods.scoreDate}:${t.periods.scoreWeek}:${t.periods.scoreMonth}`;
    if (!uniquePeriods.has(pKey)) {
      uniquePeriods.set(pKey, t.periods);
    }
  }

  for (const periods of uniquePeriods.values()) {
    await recomputePeriodRanks(periods);
  }

  for (const groupId of uniqueGroupIds) {
    await syncGroupXpAndAchievements(groupId);
  }
}

export async function setGroupPointsTransaction(params: {
  groupId: number;
  points: number;
  actorUid: string | null;
  actorEmail?: string | null;
  reason?: string;
}): Promise<{ previousScore: number; newScore: number; newRank: number | null }> {
  const safePoints = Math.max(0, Math.min(10_000_000, Number(params.points)));
  const result = await db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(groups)
      .where(eq(groups.id, params.groupId))
      .limit(1);
    if (rows.length === 0) {
      throw new Error('Group not found.');
    }
    const previousScore = Number(rows[0].allTimeScore || 0);
    await tx
      .update(groups)
      .set({
        allTimeScore: safePoints.toFixed(2),
        updatedAt: new Date(),
      })
      .where(eq(groups.id, params.groupId));
    return { previousScore };
  });

  await recomputePeriodRanks(getPeriodKeys(new Date()));
  await syncGroupXpAndAchievements(params.groupId);

  const updated = await db
    .select({ allTimeScore: groups.allTimeScore, allTimeRank: groups.allTimeRank })
    .from(groups)
    .where(eq(groups.id, params.groupId))
    .limit(1);

  await writeAuditLog({
    actorUid: params.actorUid,
    actorEmail: params.actorEmail ?? null,
    action: safePoints === 0 ? 'admin_reset_group_points' : 'admin_set_group_points',
    targetType: 'group',
    targetId: String(params.groupId),
    status: 'success',
    details: {
      previousScore: result.previousScore,
      newScore: safePoints,
      reason: params.reason || null,
    },
  });

  return {
    previousScore: result.previousScore,
    newScore: Number(updated[0]?.allTimeScore ?? safePoints),
    newRank: updated[0]?.allTimeRank ?? null,
  };
}

export async function processTelegramWebhookUpdate(
  update: TelegramWebhookUpdate,
  options?: { deferAggregateRecompute?: boolean }
): Promise<{
  handled: boolean;
  failed?: boolean;
  reason: string;
  command?: string;
  replyMessageId?: number;
  deferredRecompute?: DeferredRankingTarget;
}> {
  if (!update || typeof update.update_id !== 'number') {
    return { handled: false, reason: 'invalid_update_id' };
  }

  console.log(
    `[Telegram Update] Incoming update_id=${update.update_id} keys=${Object.keys(update).filter((k) => k !== 'update_id').join(',')}`
  );

  if (update.pre_checkout_query) {
    return await handlePreCheckoutQueryUpdate(update.pre_checkout_query);
  }

  if (update.message?.successful_payment) {
    return await handleSuccessfulPaymentMessage({
      chatId: update.message.chat.id,
      from: update.message.from,
      payment: update.message.successful_payment,
    });
  }

  // Route all interactive inline button callbacks (leaderboard pagination, broadcast controls, group settings, menus)
  if (update.callback_query) {
    if (update.callback_query.from?.id && !update.callback_query.from.is_bot) {
      const cbChatId = update.callback_query.message?.chat?.id
        ? String(update.callback_query.message.chat.id)
        : undefined;
      void observeUserIdentityForSangmata({
        userId: update.callback_query.from.id,
        firstName: update.callback_query.from.first_name,
        lastName: (update.callback_query.from as { last_name?: string }).last_name,
        username: update.callback_query.from.username,
        chatId: cbChatId,
        isBot: update.callback_query.from.is_bot,
      }).catch(() => {});
    }
    const cbRes = await handleTelegramCallbackQuery(update.update_id, update.callback_query);
    return {
      handled: cbRes.handled,
      failed: cbRes.failed,
      reason: cbRes.reason,
    };
  }

  // Route Telegram native Poll / Quiz Poll answers (poll_answer)
  if (update.poll_answer) {
    const paRes = await handleQuizPollAnswerUpdate(update.poll_answer);
    return {
      handled: paRes.handled,
      reason: paRes.reason,
    };
  }

  // Route real Telegram inline mode queries (Quiz share @bot quiz <id|term>, else Secret Whisper)
  if (update.inline_query) {
    const qzInline = await handleQuizInlineQuery(update.inline_query);
    if (qzInline.handled) {
      return {
        handled: true,
        reason: qzInline.reason,
      };
    }
    const iqRes = await handleWhisperInlineQuery(update.inline_query);
    return {
      handled: iqRes.handled,
      reason: iqRes.reason,
    };
  }

  if (update.chosen_inline_result) {
    const chosenRes = await handleWhisperChosenInlineResult(update.chosen_inline_result);
    return {
      handled: chosenRes.handled,
      reason: chosenRes.reason,
    };
  }

  // Route all bot commands + @all shortcut (acts like /utag for group admins)
  const msgCmdText = update.message?.text ?? update.message?.caption;
  const isAtAllTrigger =
    Boolean(update.message) &&
    (update.message?.chat?.type === 'group' || update.message?.chat?.type === 'supergroup') &&
    typeof msgCmdText === 'string' &&
    /^@all(?:\s|$)/i.test(msgCmdText.trim());
  if (update.message && ((typeof msgCmdText === 'string' && msgCmdText.trim().startsWith('/')) || isAtAllTrigger)) {
    const isGroupCmdChat =
      update.message.chat?.type === 'group' || update.message.chat?.type === 'supergroup';
    const cmdChatIdStr = String(update.message.chat.id);
    if (update.message.from?.id && !update.message.from.is_bot) {
      void observeUserIdentityForSangmata({
        userId: update.message.from.id,
        firstName: update.message.from.first_name,
        lastName: (update.message.from as { last_name?: string }).last_name,
        username: update.message.from.username,
        chatId: isGroupCmdChat ? cmdChatIdStr : undefined,
        isBot: update.message.from.is_bot,
      }).catch(() => {});
    }

    const commandMsg = isAtAllTrigger
      ? {
          ...update.message,
          text: `/utag${msgCmdText!.trim().slice(4)}`,
        }
      : update.message;
    const cmdOutcome = await handleTelegramCommandUpdate({
      updateId: update.update_id,
      message: commandMsg,
      ensureGroupRegistered: ensureVerifiedGroupRegistered,
      refreshPlatformRanks: () => captureRankingSnapshot('all_time'),
    });
    if (cmdOutcome.isCommand) {
      if (
        isGroupCmdChat &&
        update.message.message_id &&
        cmdOutcome.command !== 'react' &&
        !update.message.from?.is_bot
      ) {
        const msgAnyCmd = update.message as Record<string, unknown>;
        const cmdHasMedia = Boolean(
          update.message.photo?.length ||
            update.message.video ||
            update.message.sticker ||
            update.message.document ||
            msgAnyCmd.animation ||
            msgAnyCmd.video_note
        );
        void maybeAutoReactIncomingMessage({
          chatId: cmdChatIdStr,
          messageId: update.message.message_id,
          hasMedia: cmdHasMedia,
          text: msgCmdText || '',
        }).catch(() => {});
      }
      return {
        handled: cmdOutcome.handled,
        failed: cmdOutcome.failed,
        reason: cmdOutcome.reason,
        command: cmdOutcome.command,
        replyMessageId: cmdOutcome.replyMessageId,
      };
    }
  }

  // Track Telegram Voice Chat / Video Chat invitation & lifecycle service messages
  if (update.message && isVoiceChatServiceMessage(update.message as never)) {
    const vcRes = await processTelegramVoiceChatUpdate({
      updateId: update.update_id,
      message: update.message as never,
      ensureGroupRegistered: ensureVerifiedGroupRegistered,
    });
    return {
      handled: vcRes.handled,
      reason: vcRes.reason,
    };
  }

  // Handle edited_message updates for message retention & /cleanedited / anti-link protection
  if (update.edited_message && !update.message && !update.my_chat_member && !update.chat_member) {
    return await handleEditedGroupMessage({
      editedMessage: update.edited_message,
      ensureGroupRegistered: ensureVerifiedGroupRegistered,
    });
  }

  // Handle chat_join_request updates: verify group, track invite, check Alexa Bio Protection, and auto-approve if enabled
  if (update.chat_join_request) {
    const chatId = String(update.chat_join_request.chat.id);
    const grp = await ensureVerifiedGroupRegistered(chatId);
    if (grp && update.chat_join_request.invite_link) {
      await trackChatJoinRequestInvite({
        group: grp,
        updateId: update.update_id,
        joinRequest: update.chat_join_request,
      }).catch((err) => console.warn('[GroupLinkSystem] Join request tracking skipped:', err));
    }
    let bioBlocked = false;
    if (grp && update.chat_join_request.from?.id) {
      const bioRes = await handleJoinRequestBioProtection({
        group: grp,
        chatId,
        user: update.chat_join_request.from,
        joinRequestBio: (update.chat_join_request as { bio?: string }).bio,
      }).catch(() => ({ blocked: false }));
      bioBlocked = bioRes.blocked;
    }
    if (!bioBlocked && update.chat_join_request.from?.id && (await isGroupAutoApproveEnabled(chatId))) {
      await approveChatJoinRequest({
        chatId,
        userId: update.chat_join_request.from.id,
      }).catch((err) => console.warn('[AutoApprove] Join request approval failed:', err));
    }
    return {
      handled: true,
      reason: bioBlocked ? 'chat_join_request_bio_blocked' : 'chat_join_request_group_verified',
    };
  }

  // Deduplication check for group activity events
  const duplicate = await db
    .select({ id: activityEvents.id })
    .from(activityEvents)
    .where(eq(activityEvents.telegramUpdateId, update.update_id))
    .limit(1);

  if (duplicate.length > 0) {
    console.log(`[Telegram Update] Duplicate activity update_id=${update.update_id} ignored.`);
    return { handled: false, reason: 'duplicate_update_id' };
  }

  // Handle bot's own membership changes (groups and registered channels)
  if (update.my_chat_member) {
    const chat = update.my_chat_member.chat;
    const member = update.my_chat_member.new_chat_member;
    clearChatMediaRestricted(chat.id);

    if (chat.type === 'channel' || chat.type === 'group' || chat.type === 'supergroup') {
      recordDetectedTelegramDestination({
        telegramChatId: String(chat.id),
        title: chat.title || `${chat.type} ${chat.id}`,
        username: chat.username || null,
        chatType: chat.type,
        botStatus: member.status,
        detectedByTelegramUserId: update.my_chat_member.from?.id
          ? String(update.my_chat_member.from.id)
          : null,
        detectedAt: new Date().toISOString(),
      });
    }

    if (chat.type === 'channel') {
      const chatId = String(chat.id);
      const canPost =
        member.status === 'creator' ||
        (member.status === 'administrator' && member.can_post_messages === true);
      const canPin =
        member.status === 'creator' ||
        (member.status === 'administrator' && member.can_pin_messages === true);

      const existingChannel = await db
        .select()
        .from(channels)
        .where(eq(channels.telegramChatId, chatId))
        .limit(1);

      if (existingChannel.length > 0) {
        const activeCtx = getActiveBotContext();
        if (activeCtx?.isClone && activeCtx.botId) {
          if (member.status === 'administrator' || member.status === 'creator') {
            await db
              .insert(botChannels)
              .values({
                botId: activeCtx.botId,
                channelId: existingChannel[0].id,
                botStatus: member.status,
                canPostMessages: canPost,
                canPinMessages: canPin,
                isAuthorized: canPost,
                lastSyncedAt: new Date(),
              })
              .onConflictDoUpdate({
                target: [botChannels.botId, botChannels.channelId],
                set: {
                  botStatus: member.status,
                  canPostMessages: canPost,
                  canPinMessages: canPin,
                  isAuthorized: canPost,
                  lastSyncedAt: new Date(),
                },
              });
          } else {
            await db
              .delete(botChannels)
              .where(
                and(
                  eq(botChannels.botId, activeCtx.botId),
                  eq(botChannels.channelId, existingChannel[0].id)
                )
              );
          }
          return { handled: true, reason: `clone_channel_bot_status_updated:${member.status}` };
        }

        await db
          .update(channels)
          .set({
            title: chat.title || existingChannel[0].title,
            username: chat.username ?? existingChannel[0].username,
            botStatus: member.status,
            canPostMessages: canPost,
            canPinMessages: canPin,
            isActive: canPost,
            lastSyncedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(channels.id, existingChannel[0].id));
        return { handled: true, reason: `channel_bot_status_updated:${member.status}` };
      }
      return { handled: true, reason: 'channel_detected_pending_connect' };
    }

    if (chat.type !== 'group' && chat.type !== 'supergroup') {
      return { handled: false, reason: 'non_group_my_chat_member' };
    }

    const chatId = String(chat.id);
    const oldStatus = update.my_chat_member.old_chat_member?.status || null;
    const newStatus = member.status;
    const isActive = newStatus === 'administrator' || newStatus === 'member' || newStatus === 'creator';
    const activeCtx = getActiveBotContext();
    const actorTelegramId = update.my_chat_member.from?.id
      ? String(update.my_chat_member.from.id)
      : null;

    const existingGroup = await db
      .select()
      .from(groups)
      .where(eq(groups.telegramChatId, chatId))
      .limit(1);

    if (existingGroup.length > 0) {
      if (activeCtx?.isClone && activeCtx.botId) {
        if (isActive) {
          await db
            .insert(botGroups)
            .values({
              botId: activeCtx.botId,
              groupId: existingGroup[0].id,
              botStatus: newStatus,
              canPinMessages:
                newStatus === 'creator' ||
                (newStatus === 'administrator' && member.can_pin_messages === true),
              isAuthorized: true,
              lastSyncedAt: new Date(),
            })
            .onConflictDoUpdate({
              target: [botGroups.botId, botGroups.groupId],
              set: {
                botStatus: newStatus,
                canPinMessages:
                  newStatus === 'creator' ||
                  (newStatus === 'administrator' && member.can_pin_messages === true),
                isAuthorized: true,
                lastSyncedAt: new Date(),
              },
            });
        } else {
          await db
            .delete(botGroups)
            .where(
              and(
                eq(botGroups.botId, activeCtx.botId),
                eq(botGroups.groupId, existingGroup[0].id)
              )
            );
        }
        return { handled: true, reason: `clone_group_status_updated:${newStatus}` };
      }

      const wasActive = existingGroup[0].isActive;
      const now = new Date();
      let verifiedMemberCount = existingGroup[0].memberCount;
      let verifiedTitle = chat.title || existingGroup[0].title;
      let verifiedUsername = chat.username ?? existingGroup[0].username;
      let canPin =
        newStatus === 'creator' ||
        (newStatus === 'administrator' && member.can_pin_messages === true);
      let canDelete =
        newStatus === 'creator' ||
        (newStatus === 'administrator' && member.can_delete_messages === true);
      let canRestrict =
        newStatus === 'creator' ||
        (newStatus === 'administrator' && member.can_restrict_members === true);

      // Re-verify live metadata & member count when an inactive group re-adds the bot
      if (isActive && !wasActive) {
        const recheck = await verifyAndFetchTelegramGroup(chatId).catch(() => null);
        if (recheck && recheck.ok) {
          verifiedMemberCount = recheck.group.memberCount;
          verifiedTitle = recheck.group.title;
          verifiedUsername = recheck.group.username;
          canPin = recheck.group.canPinMessages;
          canDelete = recheck.group.canDeleteMessages;
          canRestrict = recheck.group.canRestrictMembers;
        }
      }

      await db
        .update(groups)
        .set({
          botStatus: newStatus,
          isActive,
          isVerified: isActive ? true : existingGroup[0].isVerified,
          title: verifiedTitle,
          username: verifiedUsername,
          memberCount: verifiedMemberCount,
          canPinMessages: canPin,
          canDeleteMessages: canDelete,
          canRestrictMembers: canRestrict,
          lastSyncedAt: now,
          updatedAt: now,
        })
        .where(eq(groups.id, existingGroup[0].id));

      const membershipAction = !isActive
        ? 'telegram_group_removed'
        : !wasActive
          ? 'telegram_group_added'
          : 'telegram_group_status_changed';

      await writeAuditLog({
        action: membershipAction,
        targetType: 'group',
        targetId: String(existingGroup[0].id),
        status: 'success',
        details: {
          telegramChatId: chatId,
          title: verifiedTitle,
          oldStatus: oldStatus || existingGroup[0].botStatus,
          newStatus,
          actorTelegramId,
          memberCount: verifiedMemberCount,
        },
      });

      await recomputePeriodRanks(getPeriodKeys(now));
      await syncGroupXpAndAchievements(existingGroup[0].id);
      invalidateVerifiedGroupCache(chatId);

      if (isActive && !wasActive) {
        await getOrCreateGroupSettings(existingGroup[0].id);
        await sendGroupActivationWelcome(chatId);
        void recordVerifiedGroupInstallReferral({
          telegramChatId: chatId,
          groupId: existingGroup[0].id,
          groupTitle: verifiedTitle,
          actorTelegramId,
          memberCount: verifiedMemberCount,
        }).catch(() => {});
        void maybeSendWelcomePromoForGroup(chatId);
      }
      return { handled: true, reason: `bot_status_updated:${newStatus}` };
    }

    if (isActive) {
      invalidateVerifiedGroupCache(chatId);
      const registered = await ensureVerifiedGroupRegistered(chatId);
      if (registered) {
        await writeAuditLog({
          action: 'telegram_group_added',
          targetType: 'group',
          targetId: String(registered.id),
          status: 'success',
          details: {
            telegramChatId: chatId,
            title: registered.title,
            oldStatus: oldStatus || 'left',
            newStatus,
            actorTelegramId,
            memberCount: registered.memberCount,
          },
        });

        if (activeCtx?.isClone && activeCtx.botId) {
          await db
            .insert(botGroups)
            .values({
              botId: activeCtx.botId,
              groupId: registered.id,
              botStatus: newStatus,
              canPinMessages:
                newStatus === 'creator' ||
                (newStatus === 'administrator' && member.can_pin_messages === true),
              isAuthorized: true,
              lastSyncedAt: new Date(),
            })
            .onConflictDoUpdate({
              target: [botGroups.botId, botGroups.groupId],
              set: {
                botStatus: newStatus,
                isAuthorized: true,
                lastSyncedAt: new Date(),
              },
            });
        }

        // Send Group Admin Quick Setup welcome ONLY after live verification and DB persistence succeeded
        await sendGroupActivationWelcome(chatId, registered);
        void recordVerifiedGroupInstallReferral({
          telegramChatId: chatId,
          groupId: registered.id,
          groupTitle: registered.title,
          actorTelegramId,
          memberCount: registered.memberCount,
        }).catch(() => {});
        void maybeSendWelcomePromoForGroup(chatId);
        return { handled: true, reason: `group_auto_activated:${registered.title}` };
      }
    }

    return { handled: false, reason: 'unregistered_group_my_chat_member' };
  }

  const rules = await getActiveRuleConfig();

  // Handle verified chat_member join/leave events
  if (update.chat_member) {
    const cm = update.chat_member;
    if (cm.chat.type !== 'group' && cm.chat.type !== 'supergroup') {
      return { handled: false, reason: 'non_group_chat_member' };
    }

    const chatId = String(cm.chat.id);
    const group = await ensureVerifiedGroupRegistered(chatId);
    if (!group) {
      return { handled: false, reason: 'unregistered_or_inactive_group' };
    }

    if (cm.new_chat_member.user.is_bot) {
      return { handled: false, reason: 'bot_member_ignored' };
    }

    const oldStatus = cm.old_chat_member.status;
    const newStatus = cm.new_chat_member.status;
    const wasIn = ['member', 'administrator', 'creator', 'restricted'].includes(oldStatus);
    const isNowIn = ['member', 'administrator', 'creator', 'restricted'].includes(newStatus);

    if (wasIn === isNowIn) {
      return { handled: false, reason: 'no_membership_transition' };
    }

    const eventType = isNowIn ? 'member_join' : 'member_leave';
    const points = isNowIn ? rules.memberJoinPoints : rules.memberLeavePenalty;
    const eventTime = new Date(cm.date * 1000);
    const periods = getPeriodKeys(eventTime);
    const actorHash = hashTelegramActorId(cm.new_chat_member.user.id);

    await db
      .insert(activityEvents)
      .values({
        groupId: group.id,
        telegramChatId: chatId,
        telegramUpdateId: update.update_id,
        telegramMessageId: null,
        actorHash,
        eventType,
        contentLength: 0,
        pointsAwarded: points.toFixed(2),
        isAccepted: true,
        rejectionReason: null,
        eventDate: periods.scoreDate,
        eventWeek: periods.scoreWeek,
        eventMonth: periods.scoreMonth,
        eventTimestamp: eventTime,
      })
      .onConflictDoNothing({ target: activityEvents.telegramUpdateId });

    const nextMemberCount = Math.max(0, group.memberCount + (isNowIn ? 1 : -1));
    await db
      .update(groups)
      .set({
        memberCount: nextMemberCount,
        title: cm.chat.title || group.title,
        username: cm.chat.username ?? group.username,
        updatedAt: new Date(),
      })
      .where(eq(groups.id, group.id));

    if (!options?.deferAggregateRecompute) {
      await recomputeGroupAggregates(group.id, periods, rules);
      await recomputePeriodRanks(periods);
      await syncGroupXpAndAchievements(group.id);
    }

    // Keep group_members roster & SangMata identity log synced with real Telegram join/leave status
    await recordObservedGroupMember({
      groupId: group.id,
      telegramChatId: chatId,
      user: cm.new_chat_member.user,
      status: newStatus,
      isAdmin: newStatus === 'creator' || newStatus === 'administrator',
      incrementMessages: false,
    });
    void observeUserIdentityForSangmata({
      userId: cm.new_chat_member.user.id,
      firstName: cm.new_chat_member.user.first_name,
      lastName: (cm.new_chat_member.user as { last_name?: string }).last_name,
      username: cm.new_chat_member.user.username,
      chatId,
      isBot: cm.new_chat_member.user.is_bot,
    }).catch(() => {});

    // Enforce Federation Bans before welcoming newly joined members
    if (isNowIn) {
      const fedBanned = await enforceFederationBanOnJoin({
        group,
        chatId,
        user: cm.new_chat_member.user,
      });
      if (fedBanned) {
        return {
          handled: true,
          reason: 'federation_ban_enforced',
        };
      }

      const secJoin = await handleSecurityProMemberJoin({
        group,
        chatId,
        user: cm.new_chat_member.user,
      });
      if (secJoin.blocked) {
        return {
          handled: true,
          reason: 'security_pro_join_blocked',
        };
      }
    }

    // Track real Telegram invite_link join attribution, referral points & anti-spam guards
    if (isNowIn && cm.invite_link) {
      await trackMemberInviteLinkJoin({
        group,
        updateId: update.update_id,
        chatMember: cm,
      }).catch((err) => console.warn('[GroupLinkSystem] Invite join tracking skipped:', err));
    }

    // Send configured Welcome or Goodbye message if enabled in group settings
    await sendGroupWelcomeOrGoodbyeIfEnabled({
      group,
      chatId,
      kind: isNowIn ? 'welcome' : 'goodbye',
      user: cm.new_chat_member.user,
      memberCount: nextMemberCount,
    });

    return {
      handled: true,
      reason: eventType,
      deferredRecompute: options?.deferAggregateRecompute
        ? { groupId: group.id, periods }
        : undefined,
    };
  }

  // Handle verified group message activity & join/leave service messages
  if (update.message) {
    const msg = update.message;
    if (msg.chat.type === 'private') {
      if (msg.text && matchPersistentKeyboardButton(msg.text)) {
        const botInfo = await getVerifiedBotInfo().catch(() => null);
        const kbRes = await handlePersistentKeyboardMessage(msg, botInfo?.username || null);
        if (kbRes.handled) {
          return {
            handled: true,
            reason: kbRes.reason,
            replyMessageId: kbRes.replyMessageId,
          };
        }
      }
      const qzDraftRes = await handleIncomingQuizCreatorMessage(msg);
      if (qzDraftRes.handled) {
        return {
          handled: true,
          reason: qzDraftRes.reason,
          replyMessageId: qzDraftRes.replyMessageId,
        };
      }
      const dmTotpRes = await handlePrivateDmTotpAutoDetect(msg);
      if (dmTotpRes.handled) {
        return {
          handled: true,
          reason: dmTotpRes.reason,
          replyMessageId: dmTotpRes.replyMessageId,
        };
      }
      const aiRes = await handleIncomingAiChatMessage(msg);
      if (aiRes.handled) {
        return {
          handled: true,
          reason: aiRes.reason,
          replyMessageId: aiRes.replyMessageId,
        };
      }
      return { handled: false, reason: 'non_group_chat' };
    }
    if (msg.chat.type !== 'group' && msg.chat.type !== 'supergroup') {
      return { handled: false, reason: 'non_group_chat' };
    }

    const chatId = String(msg.chat.id);
    const group = await ensureVerifiedGroupRegistered(chatId);
    if (!group) {
      if (msg.text && matchPersistentKeyboardButton(msg.text)) {
        const botInfo = await getVerifiedBotInfo().catch(() => null);
        const kbRes = await handlePersistentKeyboardMessage(msg, botInfo?.username || null);
        if (kbRes.handled) {
          return {
            handled: true,
            reason: kbRes.reason,
            replyMessageId: kbRes.replyMessageId,
          };
        }
      }
      if (msg.text && !msg.text.trim().startsWith('/')) {
        const aiRes = await handleIncomingAiChatMessage(msg);
        if (aiRes.handled) {
          return {
            handled: true,
            reason: aiRes.reason,
            replyMessageId: aiRes.replyMessageId,
          };
        }
      }
      return { handled: false, reason: 'unregistered_or_inactive_group' };
    }

    const eventTime =
      typeof msg.date === 'number' && Number.isFinite(msg.date) && msg.date > 0
        ? new Date(msg.date * 1000)
        : new Date();
    const periods = getPeriodKeys(eventTime);

    // Handle service message: new_chat_members
    if (Array.isArray(msg.new_chat_members) && msg.new_chat_members.length > 0) {
      await recordRetainedMessage({
        groupId: group.id,
        telegramChatId: chatId,
        telegramMessageId: msg.message_id,
        senderTelegramId: msg.from?.id,
        senderUsername: msg.from?.username,
        senderName: msg.from?.first_name || 'Service',
        messageType: 'service',
        textContent: `Joined: ${msg.new_chat_members.map((u) => u.first_name || u.username || u.id).join(', ')}`,
        isService: true,
      });

      const policy = await getOrCreateGroupMessagePolicy(group.id, chatId);
      if (policy.cleanService && group.canDeleteMessages && msg.message_id) {
        const del = await deleteTelegramMessage({ chatId, messageId: msg.message_id });
        if (del.ok) {
          await markRetainedMessageDeleted(chatId, msg.message_id);
          await logModerationAction({
            groupId: group.id,
            telegramChatId: chatId,
            action: 'clean_service_join',
            reason: 'Service join message removed by /cleanservice policy',
            telegramMessageId: msg.message_id,
          });
        }
      }

      const botInfo = await getVerifiedBotInfo().catch(() => null);
      const botWasAdded = Boolean(
        botInfo && msg.new_chat_members.some((u) => u.id === botInfo.id)
      );
      if (botWasAdded) {
        await sendGroupActivationWelcome(chatId);
      }

      const joinSettings = await getOrCreateGroupSettings(group.id);
      const joinLocks = (joinSettings.locks && typeof joinSettings.locks === 'object'
        ? joinSettings.locks
        : {}) as Record<string, boolean>;
      if (joinLocks.bots && group.canRestrictMembers) {
        const addedOtherBots = msg.new_chat_members.filter(
          (u) => u.is_bot && (!botInfo || u.id !== botInfo.id)
        );
        if (addedOtherBots.length > 0 && msg.from?.id) {
          const adderIsAdmin = await isTelegramChatAdministrator(chatId, msg.from.id).catch(() => ({
            isAdmin: false,
          }));
          if (!adderIsAdmin.isAdmin) {
            for (const addedBot of addedOtherBots) {
              const bRes = await banTelegramChatMember({ chatId, userId: addedBot.id });
              if (bRes.ok) {
                await logModerationAction({
                  groupId: group.id,
                  telegramChatId: chatId,
                  action: 'lock_bots_kick',
                  targetTelegramId: String(addedBot.id),
                  targetName: addedBot.first_name || addedBot.username || 'Bot',
                  actorTelegramId: String(msg.from.id),
                  actorName: msg.from.first_name || 'Member',
                  reason: 'Unauthorized bot removed by /lock bots policy',
                });
              }
            }
          }
        }
      }

      const humanJoins = msg.new_chat_members.filter((u) => !u.is_bot);
      if (humanJoins.length === 0) {
        return {
          handled: true,
          reason: botWasAdded ? 'bot_added_service_message_activated' : 'bot_added_service_message_verified',
        };
      }

      const allowedHumanJoins: typeof humanJoins = [];
      for (const joinedUser of humanJoins) {
        const fedBanned = await enforceFederationBanOnJoin({
          group,
          chatId,
          user: joinedUser,
        });
        if (!fedBanned) {
          allowedHumanJoins.push(joinedUser);
        }
      }

      if (allowedHumanJoins.length === 0) {
        return { handled: true, reason: 'federation_ban_enforced' };
      }

      const permittedHumans: typeof allowedHumanJoins = [];
      for (const joinedUser of allowedHumanJoins) {
        const secJoin = await handleSecurityProMemberJoin({
          group,
          chatId,
          user: joinedUser,
        });
        if (!secJoin.blocked) {
          permittedHumans.push(joinedUser);
        }
      }

      if (permittedHumans.length === 0) {
        return { handled: true, reason: 'security_pro_join_blocked' };
      }

      const firstHuman = permittedHumans[0];
      const totalPoints = rules.memberJoinPoints * permittedHumans.length;

      for (const joinedUser of permittedHumans) {
        await recordObservedGroupMember({
          groupId: group.id,
          telegramChatId: chatId,
          user: joinedUser,
          status: 'member',
          incrementMessages: false,
        });
      }

      await sendGroupWelcomeOrGoodbyeIfEnabled({
        group,
        chatId,
        kind: 'welcome',
        user: firstHuman,
        memberCount: group.memberCount + permittedHumans.length,
        settings: joinSettings,
      });

      await db
        .insert(activityEvents)
        .values({
          groupId: group.id,
          telegramChatId: chatId,
          telegramUpdateId: update.update_id,
          telegramMessageId: msg.message_id,
          actorHash: hashTelegramActorId(firstHuman.id),
          eventType: 'member_join',
          contentLength: 0,
          pointsAwarded: totalPoints.toFixed(2),
          isAccepted: true,
          rejectionReason: null,
          eventDate: periods.scoreDate,
          eventWeek: periods.scoreWeek,
          eventMonth: periods.scoreMonth,
          eventTimestamp: eventTime,
        })
        .onConflictDoNothing({ target: activityEvents.telegramUpdateId });

      if (!options?.deferAggregateRecompute) {
        await recomputeGroupAggregates(group.id, periods, rules);
        await recomputePeriodRanks(periods);
      }
      return {
        handled: true,
        reason: 'member_join_service_message',
        deferredRecompute: options?.deferAggregateRecompute
          ? { groupId: group.id, periods }
          : undefined,
      };
    }

    // Handle service message: left_chat_member
    if (msg.left_chat_member) {
      await recordRetainedMessage({
        groupId: group.id,
        telegramChatId: chatId,
        telegramMessageId: msg.message_id,
        senderTelegramId: msg.left_chat_member.id,
        senderUsername: msg.left_chat_member.username,
        senderName: msg.left_chat_member.first_name || 'Service',
        messageType: 'service',
        textContent: `Left: ${msg.left_chat_member.first_name || msg.left_chat_member.username || msg.left_chat_member.id}`,
        isService: true,
      });

      const policy = await getOrCreateGroupMessagePolicy(group.id, chatId);
      if (policy.cleanService && group.canDeleteMessages && msg.message_id) {
        const del = await deleteTelegramMessage({ chatId, messageId: msg.message_id });
        if (del.ok) {
          await markRetainedMessageDeleted(chatId, msg.message_id);
          await logModerationAction({
            groupId: group.id,
            telegramChatId: chatId,
            action: 'clean_service_leave',
            reason: 'Service leave message removed by /cleanservice policy',
            telegramMessageId: msg.message_id,
          });
        }
      }

      if (msg.left_chat_member.is_bot) {
        return { handled: false, reason: 'bot_left_ignored' };
      }

      await recordObservedGroupMember({
        groupId: group.id,
        telegramChatId: chatId,
        user: msg.left_chat_member,
        status: 'left',
        isAdmin: false,
        incrementMessages: false,
      });

      await sendGroupWelcomeOrGoodbyeIfEnabled({
        group,
        chatId,
        kind: 'goodbye',
        user: msg.left_chat_member,
        memberCount: Math.max(0, group.memberCount - 1),
      });

      await db
        .insert(activityEvents)
        .values({
          groupId: group.id,
          telegramChatId: chatId,
          telegramUpdateId: update.update_id,
          telegramMessageId: msg.message_id,
          actorHash: hashTelegramActorId(msg.left_chat_member.id),
          eventType: 'member_leave',
          contentLength: 0,
          pointsAwarded: rules.memberLeavePenalty.toFixed(2),
          isAccepted: true,
          rejectionReason: null,
          eventDate: periods.scoreDate,
          eventWeek: periods.scoreWeek,
          eventMonth: periods.scoreMonth,
          eventTimestamp: eventTime,
        })
        .onConflictDoNothing({ target: activityEvents.telegramUpdateId });

      if (!options?.deferAggregateRecompute) {
        await recomputeGroupAggregates(group.id, periods, rules);
        await recomputePeriodRanks(periods);
      }
      return {
        handled: true,
        reason: 'member_leave_service_message',
        deferredRecompute: options?.deferAggregateRecompute
          ? { groupId: group.id, periods }
          : undefined,
      };
    }

    // Handle service message: pinned_message
    if (msg.pinned_message) {
      await recordRetainedMessage({
        groupId: group.id,
        telegramChatId: chatId,
        telegramMessageId: msg.message_id,
        senderTelegramId: msg.from?.id,
        senderUsername: msg.from?.username,
        senderName: msg.from?.first_name || 'Service',
        messageType: 'service',
        textContent: `Pinned message #${msg.pinned_message.message_id}`,
        isService: true,
      });
      const policy = await getOrCreateGroupMessagePolicy(group.id, chatId);
      if (policy.cleanService && group.canDeleteMessages && msg.message_id) {
        const del = await deleteTelegramMessage({ chatId, messageId: msg.message_id });
        if (del.ok) {
          await markRetainedMessageDeleted(chatId, msg.message_id);
          await logModerationAction({
            groupId: group.id,
            telegramChatId: chatId,
            action: 'clean_service_pin',
            reason: 'Pinned service message removed by /cleanservice policy',
            telegramMessageId: msg.message_id,
          });
        }
      }
      return { handled: true, reason: 'pinned_service_message' };
    }

    if (!msg.from || msg.from.is_bot) {
      return { handled: false, reason: 'bot_or_anonymous_sender' };
    }

    const actorHash = hashTelegramActorId(msg.from.id);
    const textContent = (msg.text || msg.caption || '').trim();
    const contentLength = textContent.length;
    const settings = await getOrCreateGroupSettings(group.id);

    // Track real active group member for /tagall, /tagonline, and /info
    await recordObservedGroupMember({
      groupId: group.id,
      telegramChatId: chatId,
      user: msg.from,
      incrementMessages: true,
    });

    // Record retained message so history/search/audit tools query real observed messages
    const msgKind: 'text' | 'photo' | 'video' | 'document' | 'sticker' | 'other' = msg.photo?.length
      ? 'photo'
      : msg.video
        ? 'video'
        : msg.document
          ? 'document'
          : msg.sticker
            ? 'sticker'
            : textContent
              ? 'text'
              : 'other';

    await recordRetainedMessage({
      groupId: group.id,
      telegramChatId: chatId,
      telegramMessageId: msg.message_id,
      senderTelegramId: msg.from.id,
      senderUsername: msg.from.username,
      senderName: msg.from.first_name || msg.from.username || 'Member',
      messageType: msgKind,
      textContent: textContent || `[${msgKind}]`,
    });

    void recordQuotlyMessageSnapshot(msg);

    if (textContent && !textContent.startsWith('/')) {
      await detectUnauthorizedInviteLinkShare({
        group,
        messageId: msg.message_id,
        fromUser: msg.from,
        text: textContent,
      }).catch((err) => console.warn('[GroupLinkSystem] Security check skipped:', err));
    }

    // Enforce anti-link, locks (stickers/forwards/media/photos/videos/documents/polls), and custom keyword /filter replies
    const protectionCfg = await getGroupProtectionConfig(chatId);
    const protection = await enforceGroupIncomingProtections({
      group,
      chatId,
      messageId: msg.message_id,
      fromUserId: msg.from.id,
      fromUsername: msg.from.username,
      fromFirstName: msg.from.first_name,
      senderChatId: msg.sender_chat?.id,
      text: textContent,
      hasMedia: Boolean(msg.photo?.length || msg.video || msg.document),
      hasPhoto: Boolean(msg.photo?.length),
      hasVideo: Boolean(msg.video || (msg as { video_note?: unknown }).video_note),
      hasDocument: Boolean(msg.document),
      hasSticker: Boolean(msg.sticker),
      isForwarded: Boolean(msg.forward_from || msg.forward_from_chat || msg.forward_origin),
      hasPoll: Boolean(msg.poll),
      preloadedSettings: settings,
    });

    let isAccepted = true;
    let rejectionReason: string | null = null;
    if (protection.blocked) {
      isAccepted = false;
      rejectionReason = protection.reason || 'moderation_blocked';
      await markRetainedMessageDeleted(chatId, msg.message_id);
      await logModerationAction({
        groupId: group.id,
        telegramChatId: chatId,
        action: protection.reason || 'moderation_blocked',
        targetTelegramId: msg.from.id,
        targetName: msg.from.first_name || msg.from.username || 'Member',
        reason: `Blocked by group protection rule: ${protection.reason}`,
        telegramMessageId: msg.message_id,
      });
    } else {
      const advMod = await enforceAdvancedAutoModeration({
        group,
        chatId,
        messageId: msg.message_id,
        fromUser: msg.from,
        senderChatId: msg.sender_chat?.id,
        text: textContent,
      });
      if (advMod.blocked) {
        isAccepted = false;
        rejectionReason = advMod.reason || 'advanced_automod';
      } else {
        const secProMsg = await enforceSecurityProIncomingMessage({
          group,
          chatId,
          msg: msg as unknown as BroadcastCommandMessage,
        });
        if (secProMsg.blocked) {
          isAccepted = false;
          rejectionReason = secProMsg.reason || 'security_pro_blocked';
        } else {
          const msgAny = msg as {
            forward_from?: unknown;
            forward_from_chat?: unknown;
            forward_date?: number;
            forward_origin?: unknown;
            animation?: unknown;
            voice?: unknown;
            audio?: unknown;
            video_note?: unknown;
          };
          const mediaTypes: Array<'photos' | 'videos' | 'stickers' | 'gifs' | 'docs' | 'voice'> = [];
          if (msg.photo?.length) mediaTypes.push('photos');
          if (msg.video || msgAny.video_note) mediaTypes.push('videos');
          if (msg.sticker) mediaTypes.push('stickers');
          if (msgAny.animation) mediaTypes.push('gifs');
          if (msg.document && !msgAny.animation) mediaTypes.push('docs');
          if (msgAny.voice || msgAny.audio) mediaTypes.push('voice');
          const guardRes = await evaluateSecurityGuardMessage({
            group,
            chatId,
            messageId: msg.message_id,
            fromUser: msg.from,
            senderChatId: msg.sender_chat?.id,
            text: textContent,
            hasForward: Boolean(
              msgAny.forward_from ||
                msgAny.forward_from_chat ||
                msgAny.forward_date ||
                msgAny.forward_origin
            ),
            hasMedia: mediaTypes.length > 0,
            mediaTypes,
          }).catch(() => ({ blocked: false as const }));
          if (guardRes.blocked) {
            isAccepted = false;
            rejectionReason = guardRes.reason || 'security_guard_blocked';
          } else {
            const hasScannableMedia = Boolean(
              msg.sticker || msg.photo?.length || msg.video || msgAny.video_note || msgAny.animation || msg.document
            );
            const nsfwRes = hasScannableMedia
              ? await enforceNsfwStickerGuard({
                  group,
                  chatId,
                  msg: msg as Record<string, any>,
                  fromUser: msg.from,
                  senderChatId: msg.sender_chat?.id,
                }).catch(() => ({ blocked: false as const }))
              : { blocked: false as const };
            if (nsfwRes.blocked) {
              isAccepted = false;
              rejectionReason = nsfwRes.reason || 'nsfw_explicit_blocked';
            } else {
              // Non-blocking SangMata name/username tracking & optional Auto-Reaction
              void observeUserIdentityForSangmata({
                userId: msg.from.id,
                firstName: msg.from.first_name,
                lastName: (msg.from as { last_name?: string }).last_name,
                username: msg.from.username,
                chatId,
                isBot: msg.from.is_bot,
              }).catch(() => {});

              if (msg.message_id) {
                void maybeAutoReactIncomingMessage({
                  chatId,
                  messageId: msg.message_id,
                  hasMedia: hasScannableMedia,
                  text: textContent,
                }).catch(() => {});

                if (textContent && !textContent.startsWith('/')) {
                  void maybeProcessGroupCountingMessage({
                    chatId,
                    messageId: msg.message_id,
                    userId: msg.from.id,
                    firstName: msg.from.first_name,
                    username: msg.from.username,
                    isBot: msg.from.is_bot,
                    text: textContent,
                  }).catch(() => {});
                }
              }

              if (
                msg.message_id &&
                Boolean(msg.photo?.length || msg.video || msg.document || msg.sticker)
              ) {
                const ctx = getActiveBotContext();
                await enqueueAutoDeleteIfEnabled({
                  groupId: group.id,
                  telegramChatId: chatId,
                  telegramMessageId: msg.message_id,
                  kind: 'media',
                  botId: ctx?.isClone ? ctx.botId : null,
                });
              }
            }
          }
        }
      }
    }

    // Check shared exemption status (Admins, Trusted/Approved, Bot Owners, Anonymous Admin, ALL FREE)
    const senderAllFree = await isMemberAllFree(group.id, msg.from.id);
    const senderProtectedExempt =
      senderAllFree ||
      (await isSenderExemptFromGroupProtection({
        groupId: group.id,
        chatId,
        userId: msg.from.id,
        senderChatId: msg.sender_chat?.id,
      }));

    // Repeated-message Anti-Spam enforcement (only when Master Shield & Anti-Spam enabled for non-exempt senders)
    if (
      isAccepted &&
      protectionCfg.protectionEnabled &&
      settings.antiSpamEnabled &&
      !senderProtectedExempt &&
      textContent &&
      !textContent.startsWith('/')
    ) {
      const rep = recordAndCheckRepeatedSpam({
        groupId: group.id,
        userId: msg.from.id,
        text: textContent,
        config: protectionCfg,
      });
      if (rep.isRepeatedSpam) {
        isAccepted = false;
        rejectionReason = 'repeated_spam';
        await executeConfiguredProtectionAction({
          group,
          chatId,
          messageId: msg.message_id,
          userId: msg.from.id,
          firstName: msg.from.first_name,
          username: msg.from.username,
          action: protectionCfg.spamAction,
          logAction: 'antispam_repeat_action',
          reason: `Repeated message spam (${rep.repeatCount}x within ${protectionCfg.spamWindowSeconds}s)`,
          muteMinutes: protectionCfg.automodMuteMinutes,
          warnLimit: protectionCfg.automodWarnLimit,
        });
      }
    }

    // Group-level Anti-Flood protection (sliding burst window)
    if (isAccepted && settings.antiFloodEnabled && protectionCfg.protectionEnabled && !senderProtectedExempt) {
      const floodKey = `${group.id}:${actorHash}`;
      const nowMs = eventTime.getTime();
      const windowMs = Math.max(3, settings.floodWindowSeconds) * 1000;
      const existingTimestamps = (recentActorMessageTimestamps.get(floodKey) || []).filter(
        (ts) => nowMs - ts <= windowMs
      );
      existingTimestamps.push(nowMs);
      recentActorMessageTimestamps.set(floodKey, existingTimestamps);

      if (existingTimestamps.length > settings.floodMaxMessages) {
        isAccepted = false;
        rejectionReason = 'anti_flood';
        const secProCfg = await getOrCreateSecurityProConfig(group.id, chatId).catch(() => null);
        const rawFloodResp = (secProCfg?.floodResponse || protectionCfg.floodAction || 'mute').toLowerCase();
        if (rawFloodResp === 'kick') {
          await executeSecurityProRuleAction({
            group,
            chatId,
            messageId: msg.message_id,
            userId: msg.from.id,
            firstName: msg.from.first_name,
            username: msg.from.username,
            action: 'kick',
            ruleKey: 'anti_flood_kick',
            reason: `Message burst exceeded ${settings.floodMaxMessages} msgs/${settings.floodWindowSeconds}s`,
          });
        } else {
          const normalizedAction =
            rawFloodResp === 'delete' || rawFloodResp === 'warn' || rawFloodResp === 'mute'
              ? rawFloodResp
              : protectionCfg.floodAction;
          await executeConfiguredProtectionAction({
            group,
            chatId,
            messageId: msg.message_id,
            userId: msg.from.id,
            firstName: msg.from.first_name,
            username: msg.from.username,
            action: normalizedAction,
            logAction: 'anti_flood_action',
            reason: `Message burst exceeded ${settings.floodMaxMessages} msgs/${settings.floodWindowSeconds}s`,
            muteMinutes: protectionCfg.automodMuteMinutes,
            warnLimit: protectionCfg.automodWarnLimit,
          });
        }
      }
    }

    if (isAccepted && contentLength < rules.minMessageLength) {
      isAccepted = false;
      rejectionReason = 'too_short';
    }

    // Anti-spam cooldown check (respects group antiSpamEnabled)
    if (isAccepted && settings.antiSpamEnabled && rules.spamCooldownSeconds > 0 && !senderProtectedExempt) {
      const windowStart = new Date(eventTime.getTime() - rules.spamCooldownSeconds * 1000);
      const recentFromActor = await db
        .select({ id: activityEvents.id })
        .from(activityEvents)
        .where(
          and(
            eq(activityEvents.groupId, group.id),
            eq(activityEvents.actorHash, actorHash),
            eq(activityEvents.eventType, 'message'),
            eq(activityEvents.isAccepted, true),
            gte(activityEvents.eventTimestamp, windowStart)
          )
        )
        .limit(1);

      if (recentFromActor.length > 0) {
        isAccepted = false;
        rejectionReason = 'cooldown_spam';
      }
    }

    // Daily per-user cap check
    if (isAccepted && rules.dailyUserMessageCap > 0) {
      const dailyCountRes = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(activityEvents)
        .where(
          and(
            eq(activityEvents.groupId, group.id),
            eq(activityEvents.actorHash, actorHash),
            eq(activityEvents.eventType, 'message'),
            eq(activityEvents.isAccepted, true),
            eq(activityEvents.eventDate, periods.scoreDate)
          )
        );

      const userDailyCount = dailyCountRes[0]?.count ?? 0;
      if (userDailyCount >= rules.dailyUserMessageCap) {
        isAccepted = false;
        rejectionReason = 'daily_user_cap';
      }
    }

    const activeBoost = isAccepted
      ? await getActiveRankBoost(chatId).catch(() => ({ active: false, multiplier: 1 }))
      : { active: false, multiplier: 1 };
    const pointsAwarded = isAccepted
      ? Number((rules.messagePoints * activeBoost.multiplier).toFixed(2))
      : 0;

    await db
      .insert(activityEvents)
      .values({
        groupId: group.id,
        telegramChatId: chatId,
        telegramUpdateId: update.update_id,
        telegramMessageId: msg.message_id,
        actorHash,
        eventType: 'message',
        contentLength,
        pointsAwarded: pointsAwarded.toFixed(2),
        isAccepted,
        rejectionReason,
        eventDate: periods.scoreDate,
        eventWeek: periods.scoreWeek,
        eventMonth: periods.scoreMonth,
        eventTimestamp: eventTime,
      })
      .onConflictDoNothing({ target: activityEvents.telegramUpdateId });

    if (msg.chat.title && msg.chat.title !== group.title) {
      await db
        .update(groups)
        .set({
          title: msg.chat.title,
          username: msg.chat.username ?? group.username,
          updatedAt: new Date(),
        })
        .where(eq(groups.id, group.id));
      invalidateVerifiedGroupCache(chatId);
    }

    // Only recompute rankings & XP when message was accepted (rejected spam/short messages award 0 points)
    let deferredRecompute: DeferredRankingTarget | undefined;
    if (isAccepted) {
      await recordUserActivityPoints({
        groupId: group.id,
        telegramChatId: chatId,
        user: msg.from,
        rankingEnabled: settings.rankingEnabled,
        pointsPerMessage: settings.pointsPerMessage,
        boostMultiplier: activeBoost.multiplier,
      });

      if (options?.deferAggregateRecompute) {
        deferredRecompute = { groupId: group.id, periods };
      } else {
        await recomputeGroupAggregates(group.id, periods, rules);
        await recomputePeriodRanks(periods);
        await syncGroupXpAndAchievements(group.id);
      }
    }

    // Ultimate v5.0 AFK & Security enforcement + live chat playable text games
    try {
      const secRes = await handleIncomingUltimateSecurityAndAfk(msg);
      if (secRes.blocked) {
        return {
          handled: true,
          reason: 'ultimate_security_blocked',
          deferredRecompute,
        };
      }
    } catch (secErr) {
      console.warn('[UltimateSuite] Group security/AFK handler skipped:', secErr);
    }

    // Execute Infinite Bottom Keyboard buttons cleanly in groups before draft/game/AI fallbacks
    if (msg.text && matchPersistentKeyboardButton(msg.text)) {
      const botInfo = await getVerifiedBotInfo().catch(() => null);
      const kbRes = await handlePersistentKeyboardMessage(msg, botInfo?.username || null);
      if (kbRes.handled) {
        return {
          handled: true,
          reason: kbRes.reason,
          replyMessageId: kbRes.replyMessageId,
          deferredRecompute,
        };
      }
    }

    // Check active quiz creator/edit draft session before Hangman/Games/AI fallback
    if ((msg.text || msg.caption) && !(msg.text || msg.caption || '').trim().startsWith('/')) {
      try {
        const qzGroupDraft = await handleIncomingQuizCreatorMessage(msg);
        if (qzGroupDraft.handled) {
          return {
            handled: true,
            reason: qzGroupDraft.reason,
            replyMessageId: qzGroupDraft.replyMessageId,
            deferredRecompute,
          };
        }
      } catch (qzErr) {
        console.warn('[QuizSystem] Group draft message handler skipped:', qzErr);
      }
    }

    // Check active per-group Hangman game letter/word guess before AI mention fallback (skip blocked messages)
    if (isAccepted && msg.text && !msg.text.trim().startsWith('/')) {
      let hangmanHandled = false;
      try {
        hangmanHandled = await handleIncomingHangmanGuess(msg);
      } catch (hmErr) {
        console.warn('[Hangman] Group text guess handler skipped:', hmErr);
      }

      let ultimateGameHandled = false;
      if (!hangmanHandled) {
        try {
          ultimateGameHandled = await handleIncomingUltimateGameMessage(msg);
        } catch (ugErr) {
          console.warn('[UltimateGames] Group text answer handler skipped:', ugErr);
        }
      }

      let irisWordHandled = false;
      if (!hangmanHandled && !ultimateGameHandled) {
        try {
          irisWordHandled = await handleIncomingIrisWordMessage(msg);
        } catch (irisErr) {
          console.warn('[IrisWordGames] Group text answer handler skipped:', irisErr);
        }
      }

      if (!hangmanHandled && !ultimateGameHandled && !irisWordHandled) {
        // Optional AI reply in groups ONLY when a member directly replies to the bot or @mentions it
        try {
          await handleIncomingAiChatMessage(msg);
        } catch (aiErr) {
          console.warn('[AI Chatbot] Group mention/reply handler skipped:', aiErr);
        }
      }
    }

    return {
      handled: true,
      reason: isAccepted ? 'message_scored' : `message_filtered:${rejectionReason}`,
      deferredRecompute,
    };
  }

  return { handled: false, reason: 'unsupported_update_type' };
}
