import { and, desc, eq, gte, inArray, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  achievements,
  activityEvents,
  auditLogs,
  botGroups,
  broadcastJobs,
  broadcastRecipients,
  channels,
  dailyScores,
  groupFilters,
  groupReports,
  groups,
  groupUserStats,
  hangmanSessions,
  minesUserStats,
  moderationLogs,
  monthlyScores,
  rankingSnapshots,
  retainedMessages,
  scoreRules,
  systemSettings,
  tagTasks,
  tgPlayableGames,
  weeklyScores,
} from '../db/schema.ts';
import { writeAuditLog } from '../db/users.ts';
import {
  ADVANCED_MULTI_FEATURE_COMMANDS,
  handleAdvancedCommand,
} from './advanced-commands-fix.ts';
import {
  ADVANCED_GROUP_MGMT_COMMANDS,
  handleAdvancedGroupManagementCommand,
} from './advanced-group-management-module.ts';
import {
  ADVANCED_PROTECTION_COMMANDS,
  getGroupProtectionConfig,
  handleAdvancedProtectionCommand,
  verifyAndSyncBotGroupPermissions,
} from './advanced-protection-system.ts';
import {
  getActiveBotContext,
  isCloneOwnerOrCloneAdmin,
  type CloneEnabledModules,
} from './bot-context.ts';
import {
  ALL_BOT_COMMAND_NAMES,
  ADMIN_COMMAND_NAMES,
  BOT_COMMAND_REGISTRY,
  PLATFORM_BUILD_DATE,
  PLATFORM_ROADMAP,
  PLATFORM_SCHEMA_VERSION,
  PLATFORM_UPDATES,
  PLATFORM_VERSION,
} from './bot-registry.ts';
import {
  buildLeaderboardView,
  escapeHtml,
  getPeriodKeysUtc,
  handleLeaderboardCallbackQuery,
  normalizeCountryCode,
  normalizeLeaderboardLimit,
  normalizeLeaderboardPeriod,
} from './bot-leaderboard.ts';
import {
  handleWhisperCallbackQuery,
  handleWhisperStartDeepLink,
} from './whisper-system.ts';
import {
  WHISPER_PRO_COMMAND_NAMES,
  handleWhisperProCallbackQuery,
  handleWhisperProCommand,
  recordMemberRecord,
} from './whisper-pro.ts';
import { CORE_ADMIN_COMMAND_NAMES, handleTelegramAdminCommand } from './bot-admin-commands.ts';
import {
  EXTENDED_BROADCAST_COMMAND_NAMES,
  handleExtendedBroadcastCommand,
} from './bot-extended-broadcast.ts';
import {
  EXTENDED_COMMAND_NAMES,
  handleExtendedBotCommand,
  isTelegramUserBlocked,
  upsertTelegramUserInteraction,
} from './bot-extended-commands.ts';
import {
  AI_CHAT_COMMAND_NAMES,
  KRISH_WANNA_TALK_CARD,
  handleAiChatCommand,
  isKrishChatModeActive,
} from './ai-chatbot.ts';
import {
  GROUP_MGMT_UPGRADE_COMMAND_NAMES,
  handleGroupManagementUpgradeCommand,
  invalidateGroupFiltersCache,
} from './group-management.ts';
import {
  GROWTH_COMMAND_NAMES,
  getBotInviteUrl,
  handleGrowthBotCommand,
  resolveSafeBotUsername,
} from './growth-module.ts';

import { handleOwnerRemovalCommand, handleOwnerCallbackQuery } from './group-removal-system.ts';
import {
  PRO_COMMAND_NAMES,
  handleProBotCommand,
  handleProCommandCallbackQuery,
  isProCommandCallbackData,
} from './bot-pro-commands.ts';
import {
  ULTIMATE_ECONOMY_COMMAND_NAMES,
  awardUserCoinsAndXp,
  ensureTgUserProfile,
  handleUltimateEconomyCallback,
  handleUltimateEconomyCommand,
} from './bot-ultimate-economy.ts';
import {
  ULTIMATE_GAMING_ECONOMY_COMMANDS,
  handleUltimateGamingEconomyCommand,
} from './ultimate-gaming-economy.ts';
import {
  ECONOMY_COMBAT_COMMAND_NAMES,
  handleEconomyCombatCommand,
} from './bot-economy-combat.ts';
import {
  ECONOMY_REPAIR_COMMAND_NAMES,
  handleEconomyRepairCallbackQuery,
  handleEconomyRepairCommand,
} from './economy-repair-commands.ts';
import {
  COMMUNITY_PRO_COMMAND_NAMES,
  handleCommunityProCallbackQuery,
  handleCommunityProCommand,
} from './community-pro-features.ts';
import {
  computeLiveLevelProgress,
  ensureLiveEconomyProfile,
} from './economy-ledger-engine.ts';
import {
  ULTIMATE_GAME_COMMAND_NAMES,
  handleUltimateGameCallback,
  handleUltimateGameCommand,
} from './bot-ultimate-games.ts';
import {
  ULTIMATE_SUITE_COMMAND_NAMES,
  handleUltimateSuiteCallback,
  handleUltimateSuiteCommand,
} from './bot-ultimate-suite.ts';
import {
  WORD_GAMES_COMMAND_NAMES,
  handleWordGamesCommand,
} from './word-games-module.ts';
import {
  GROUP_CONTROL_COMMAND_NAMES,
  handleGroupControlCommand,
} from './group-control-commands.ts';
import {
  USER_INFO_SYSTEM_COMMANDS,
  handleUserInfoCommand,
  handleUserInfoCallback,
} from './user-info-system.ts';
import {
  CRICKET_COMMAND_NAMES,
  handleCricketCallbackQuery,
  handleCricketCommand,
} from './cricket-tournament.ts';
import {
  ANTI_FLOOD_COMMAND_NAMES,
  checkAndEnforceCommandAntiFlood,
  handleAntiFloodCommand,
} from './anti-flood.ts';
import { tgUserProfiles } from '../db/schema.ts';
import {
  PROMO_START_COMMAND_NAMES,
  handlePromoStartCommand,
  handlePromoCallbackQuery,
  getStoredStartMessage,
  sendStartWelcomeBanner,
  buildPersonalizedStartPayload,
  START_INLINE_KEYBOARD,
} from './promo-start-manager.ts';
import {
  PET_GARDEN_COMMAND_NAMES,
  handlePetGardenAndMenuCallback,
  handlePetGardenCommand,
} from './pet-garden-system.ts';
import { handleAutoPromoCallbackQuery } from './auto-promo-pro.ts';
import {
  MODERATION_COMMAND_NAMES,
  handleGroupModerationCommand,
} from './group-moderation-manager.ts';
import {
  FREE_COMMAND_NAMES,
  handleFreePermissionCommand,
} from './free-permissions.ts';
import {
  MEMBER_ACCESS_CONTROL_COMMAND_NAMES,
  checkGroupCommandMemberAllowlist,
  handleMemberAccessControlCommand,
} from './member-access-control.ts';
import {
  KRISH_EXTRA_COMMAND_NAMES,
  handleKrishExtraCallback,
  handleKrishExtraCommand,
} from './bot-krish-extra.ts';
import {
  formatBotCard,
  formatKawaiiErrorCard,
  resolveEmojiSlot,
  sanitizeTelegramErrorReason,
} from './bot-reply-formatter.ts';
import {
  buildAnimeCategoryPage,
  buildAnimeHelpOverview,
  buildCategoryPage,
  buildDirectoryOverview,
  findAnimeCategoryIndex,
  findDirectoryCategoryIndex,
  handleDirectoryAndKawaiiCallback,
} from './kawaii-command-directory.ts';
import {
  VIRAL_UX_COMMAND_NAMES,
  getViralGrowthAdminConfig,
  handleViralUxCallbackQuery,
  handleViralUxCommand,
  recordCallbackMetric,
} from './viral-ux-engine.ts';
import {
  EXPLORER_AND_COMMUNITY_COMMANDS,
  buildAddToGroupView,
  buildCommandExplorerHomeView,
  buildOwnerDiagnosticsView,
  buildOwnerInfoView,
  buildUpdatesAndSupportView,
  handleCommandExplorerCallbackQuery,
  handleExplorerAndCommunityCommand,
} from './infinite-keyboard-and-explorer.ts';
import {
  KAWAII_UPGRADE_COMMAND_NAMES,
  buildRealKawaiiProfileCard,
  handleAutomodCallbackQuery,
  handleKawaiiUpgradeCommand,
} from './kawaii-upgrade-commands.ts';
import {
  EMOJI_ADMIN_COMMAND_NAMES,
  handleEmojiSystemCallbackQuery,
  handleEmojiSystemCommand,
  isEmojiSystemCallbackData,
  isStickerPhotoConversionIntent,
} from './emoji-system.ts';
import {
  VIDEO_COMMAND_NAMES,
  handleVideoBotCommand,
} from './video-system.ts';
import {
  STICKER_COMMAND_NAMES,
  handleStickerBotCommand,
} from './sticker-kang.ts';
import {
  PIC_WORK_COMMAND_NAMES,
  handlePicWorkBotCommand,
} from './pic-work-bot.ts';
import {
  PHOTO_STUDIO_COMMAND_NAMES,
  handlePhotoStudioCallback,
  handlePhotoStudioCommand,
} from './photo-studio-pro.ts';
import {
  EXPANSION_COMMAND_NAMES,
  handleExpansionCommand,
  recordCommandActivityLog,
} from './group-systems-expansion.ts';
import {
  VOICE_INVITE_COMMAND_NAMES,
  handleVoiceInviteCallbackQuery,
  handleVoiceInviteCommand,
} from './voice-invite-tracker.ts';
import {
  LEVEL4_COMMAND_NAMES,
  handleLevel4CallbackQuery,
  handleLevel4Command,
} from './expansion-level4.ts';
import {
  SOCIAL_AND_EXP3_COMMAND_NAMES,
  handleSocialAndExp3Command,
  handleSocialExp3CallbackQuery,
} from './expansion-social-and-three.ts';
import {
  GROUP_LINK_COMMAND_NAMES,
  handleGroupLinkCallbackQuery,
  handleGroupLinkCommand,
} from './group-link-system.ts';
import {
  UTILITY_CALC_COMMAND_NAMES,
  handleUtilityCalcCommand,
} from './utility-calc.ts';
import {
  ADV_INFO_COMMAND_NAMES,
  handleAdvancedInfoCallback,
  handleAdvancedInfoCommand,
} from './advanced-info-system.ts';
import {
  STARS_COMMAND_NAMES,
  handleStarsBotCommand,
} from './telegram-stars.ts';
import {
  buildPaidPlansKeyboard,
  buildPaidUpgradePromptText,
  checkMemberPaidAccess,
  handlePaidPlanCallbackQuery,
  sendSubscriptionStarsInvoice,
} from './paid-membership.ts';
import {
  buildMenuRefreshRecoveryPayload,
  getMenuSession,
  isPersonalNavigationCallback,
  popMenuSessionHistory,
  registerOrUpdateMenuSession,
  runWithCallbackDeliveryContext,
  type CallbackDeliveryContext,
} from './menu-session-manager.ts';
import {
  AUTO_DELETE_COMMAND_NAMES,
  enqueueAutoDeleteByChatId,
  handleAutoDeleteBotCommand,
} from './auto-delete.ts';
import {
  MESSAGE_TOOL_COMMAND_NAMES,
  handleMessageToolCommand,
} from './message-tools.ts';
import {
  logModerationAction,
  recordRetainedMessage,
  updateGroupMessagePolicy,
} from './message-retention.ts';
import {
  CHALLENGE_COMMAND_NAMES,
  handleChallengeCallbackQuery,
  handleChallengeCommand,
} from './challenge-system.ts';
import {
  TAG_ALL_COMMAND_NAMES,
  handleTagAllCallbackQuery,
  handleTagAllCommand,
} from './tag-all-system.ts';
import { handleTranslationCallbackQuery } from './translate-helper.ts';
import {
  COMMUNITY_UPGRADE_COMMAND_NAMES,
  handleCommunityUpgradeCallbackQuery,
  handleCommunityUpgradeCommand,
} from './community-upgrade-system.ts';
import {
  APPROVAL_COMMAND_NAMES,
  handleApprovalCallbackQuery,
  handleApprovalCommand,
} from './group-approval-system.ts';
import {
  SECRET_EVENT_COMMAND_NAMES,
  handleSecretEventCallbackQuery,
  handleSecretEventCommand,
} from './secret-event-system.ts';
import {
  ARENA_ANALYTICS_COMMAND_NAMES,
  PHOTO_REPORT_COMMAND_NAMES,
  handleArenaAnalyticsCallbackQuery,
  handleArenaAnalyticsCommand,
  handlePhotoReportCommand,
} from './arena-analytics-system.ts';
import {
  ECOSYSTEM_PRO_COMMAND_NAMES,
  handleEcosystemBotCommand,
  handleEcosystemCallbackQuery,
} from './ecosystem-pro-engine.ts';
import {
  PROMO_CORE_COMMAND_NAMES,
  handlePromoCoreCallbackQuery,
  handlePromoCoreCommand,
} from './telegram-ads-system.ts';
import {
  PROMO_ADVANCED_COMMAND_NAMES,
  handlePromoAdvancedCallbackQuery,
  handlePromoAdvancedCommand,
} from './telegram-ads-advanced.ts';
import {
  ANIME_MEGA_COMMAND_NAMES,
  handleAnimeMegaCallbackQuery,
  handleAnimeMegaCommand,
} from './anime-mega-upgrade.ts';
import {
  QUIZ_SYSTEM_ONLY_COMMANDS,
  getActiveQuizRunnerSession,
  getUserDraftSession,
  handleAdvancedQuizCommand,
  handleQuizCallbackQuery,
} from './advanced-quiz-system.ts';
import {
  ALEXA_EXPANSION_COMMAND_NAMES,
  handleAlexaCallbackQuery,
  handleAlexaExpansionCommand,
  handleAlexaGroupPromotionDoneCommand,
  processVerifiedReferralOnStart,
} from './alexa-protection-referral.ts';
import {
  IRIS_EXPANSION_COMMAND_NAMES,
  handleIrisCallbackQuery,
  handleIrisExpansionCommand,
} from './iris-expansion-engine.ts';
import {
  KRISH_IRIS_SUITE_COMMANDS,
  handleKrishIrisSuiteCallback,
  handleKrishIrisSuiteCommand,
} from './krish-iris-suite.ts';
import {
  GUARD_COUPLE_TAG_COMMANDS,
  handleGuardCoupleTagCallback,
  handleGuardCoupleTagCommand,
} from './krish-guard-couple-tag.ts';
import {
  NSFW_GUARD_COMMANDS,
  handleNsfwGuardCallback,
  handleNsfwGuardCommand,
  isStickerGuardSubcommand,
} from './nsfw-sticker-guard.ts';
import {
  SANGMATA_COMMANDS,
  handleSangmataCallback,
  handleSangmataCommand,
} from './sangmata-name-tracker.ts';
import {
  AUTO_REACTION_COMMANDS,
  handleAutoReactionCallback,
  handleAutoReactionCommand,
} from './auto-reaction-engine.ts';
import {
  SNIPE_ANIME_COMMANDS,
  handleSnipeAnimeCommand,
  handleSnipeCallback,
} from './snipe-and-anime.ts';
import {
  COMMUNITY_FUN_COMMANDS,
  handleCommunityFunCallback,
  handleCommunityFunCommand,
} from './community-fun-engines.ts';
import {
  LIVE_DISCOVERY_COMMANDS,
  handleLiveDiscoveryCommand,
} from './live-discovery-engines.ts';
import {
  RANKING_PRO_UPGRADE_COMMANDS,
  handleRankingProUpgradeCallback,
  handleRankingProUpgradeCommand,
} from './ranking-pro-upgrades.ts';
import {
  EXPERT_SUITE_COMMANDS,
  handleExpertSuiteCallback,
  handleExpertSuiteCommand,
} from './krish-expert-suite.ts';
import {
  PHASE5_DISCOVERY_COMMAND_NAMES,
  handleCommandInventoryCallbackQuery,
  handleCommandInventoryCommand,
} from './command-inventory-audit.ts';
import {
  EXTRA_ACTIVE_COMMAND_NAMES,
  handleExtraActiveCallbackQuery,
  handleExtraActiveCommand,
} from './extra-active-commands.ts';
import {
  QUOTLY_PRO_COMMAND_NAMES,
  handleQuotlyProCallbackQuery,
  handleQuotlyProCommand,
} from './quotly-pro.ts';
import {
  TOTP_VAULT_COMMAND_NAMES,
  handleTotpVaultCallbackQuery,
  handleTotpVaultCommand,
} from './totp-vault-pro.ts';
import {
  SECURITY_PRO_COMMAND_NAMES,
  handleSecurityProCallbackQuery,
  handleSecurityProCommand,
  notifyAdminsOnGroupReport,
} from './krish-security-pro.ts';

import {
  BROADCAST_COMMAND_NAMES,
  handleAdminBroadcastCommand,
  handleBroadcastCallbackQuery,
  parseBroadcastCommandPayload,
  type BroadcastCommandMessage,
  type TelegramCallbackQuery,
} from './broadcast-commands.ts';
import {
  getAllAuthorizedTelegramAdminIds,
  getTelegramActorContext,
  isAuthorizedTelegramAdmin,
  syncChannelStatus,
} from './broadcast.ts';
import {
  computeGroupHealth,
  computeGroupXpAndLevel,
  countUserBroadcastJobsToday,
  getOrCreateGroupSettings,
  getOrCreateUserPermissions,
  getTrophyTier,
  listGroupReports,
  submitGroupReport,
  syncGroupXpAndAchievements,
  updateGroupSettings,
} from './platform.ts';
import {
  CLONE_BOT_COMMAND_NAMES,
  handleCloneBotCommand,
  sendBotScopedBroadcast,
} from './multi-bot.ts';
import {
  createFeatureRequest,
  listFeatureRequests,
  listPublishedReleases,
} from './updates.ts';
import {
  answerTelegramCallbackQuery,
  deleteTelegramMessage,
  editTelegramMessageText,
  getPublicWebsiteUrl,
  getTelegramChatAdministrators,
  getVerifiedBotInfo,
  hashTelegramActorId,
  isPermanentTelegramSendError,
  isTelegramChatAdministrator,
  logTelegramCallbackEvent,
  sendTelegramDice,
  sendTelegramDocumentBuffer,
  sendTelegramMessage,
  syncTelegramBotCommandsDetailed,
  verifyAndFetchTelegramGroup,
} from './telegram.ts';

export interface ParsedTelegramCommand {
  command: string;
  targetBotUsername: string | null;
  args: string[];
  rawArgsText?: string;
}

export function escapeTelegramHtml(input: string): string {
  return escapeHtml(input);
}

export function parseTelegramCommand(text: string | undefined): ParsedTelegramCommand | null {
  if (!text) return null;
  const trimmed = text.trim();
  if (!trimmed.startsWith('/')) return null;

  const firstWhitespaceIdx = trimmed.search(/\s/);
  const rawHead = firstWhitespaceIdx === -1 ? trimmed : trimmed.slice(0, firstWhitespaceIdx);
  const rawArgsText = firstWhitespaceIdx === -1 ? '' : trimmed.slice(firstWhitespaceIdx).trim();

  const match = rawHead.match(/^\/([a-zA-Z0-9_-]+)(?:@([a-zA-Z0-9_]+))?$/);
  if (!match) return null;

  const cmd = match[1].toLowerCase();
  if (!ALL_BOT_COMMAND_NAMES.has(cmd)) {
    return null;
  }

  return {
    command: cmd,
    targetBotUsername: match[2] ? match[2].toLowerCase() : null,
    args: rawArgsText ? rawArgsText.split(/\s+/) : [],
    ...(rawArgsText ? { rawArgsText } : {}),
  };
}

function buildWebsiteKeyboard(botUsername: string | null, includeQuickNav = false) {
  const webUrl = getPublicWebsiteUrl();
  const rows: Array<Array<Record<string, string>>> = [];

  if (includeQuickNav) {
    rows.push([
      { text: 'Global Leaderboard', callback_data: 'lb:a:10:1:' },
      { text: 'Interactive Menu', callback_data: 'menu:open' },
    ]);
  }
  if (webUrl) {
    rows.push([{ text: 'Open KRISH GROUP RANKING PRO', url: webUrl }]);
  }
  const safeUsername = resolveSafeBotUsername(botUsername);
  rows.push([
    {
      text: `Add @${safeUsername} to a Group`,
      url: getBotInviteUrl(safeUsername),
    },
  ]);

  return rows.length > 0 ? { inline_keyboard: rows } : undefined;
}

function buildProgressBar(pct: number, length = 10): string {
  const filled = Math.round((Math.min(100, Math.max(0, pct)) / 100) * length);
  return '█'.repeat(filled) + '░'.repeat(length - filled);
}

function formatTrophyLabel(tier: ReturnType<typeof getTrophyTier>): string {
  if (tier === 'champion') return '🏆 Champion (#1)';
  if (tier === 'gold') return '🥇 Gold Tier (Top 3)';
  if (tier === 'silver') return '🥈 Silver Tier (Top 10)';
  if (tier === 'bronze') return '🥉 Bronze Tier (Top 20)';
  if (tier === 'contender') return '🎖️ Contender';
  return 'Unranked';
}

function csvEscape(val: unknown): string {
  const str = String(val ?? '');
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function getScopedUpdateDedupId(updateId: number): string {
  const ctx = getActiveBotContext();
  if (ctx?.isClone && ctx.botId) {
    return `bot:${ctx.botId}:${updateId}`;
  }
  return String(updateId);
}

function getCloneModuleForCommand(command: string): keyof CloneEnabledModules | null {
  if (
    BROADCAST_COMMAND_NAMES.has(command) ||
    EXTENDED_BROADCAST_COMMAND_NAMES.has(command) ||
    command === 'clonebroadcast' ||
    command === 'clonegbroadcast' ||
    command === 'clonecbroadcast'
  ) {
    return 'broadcast';
  }
  if (ADMIN_COMMAND_NAMES.has(command)) {
    return null;
  }
  if (
    [
      'rank',
      'myrank',
      'leaderboard',
      'top',
      'top10',
      'top20',
      'top50',
      'top100',
      'daily',
      'weekly',
      'monthly',
      'alltime',
      'countryrank',
      'categoryrank',
      'grouprank',
      'compare',
      'clonerank',
    ].includes(command)
  ) {
    return 'ranking';
  }
  if (
    ['report', 'reports', 'export', 'analytics', 'insights', 'growth', 'activity', 'dailyreport'].includes(
      command
    )
  ) {
    return 'analytics';
  }
  if (['rewards', 'badges', 'achievements', 'xp', 'level', 'trophies', 'streak'].includes(command)) {
    return 'rewards';
  }
  if (
    GROUP_MGMT_UPGRADE_COMMAND_NAMES.has(command) ||
    ADVANCED_GROUP_MGMT_COMMANDS.has(command) ||
    ADVANCED_PROTECTION_COMMANDS.has(command) ||
    SECURITY_PRO_COMMAND_NAMES.has(command) ||
    NSFW_GUARD_COMMANDS.has(command) ||
    SANGMATA_COMMANDS.has(command) ||
    AUTO_REACTION_COMMANDS.has(command) ||
    SNIPE_ANIME_COMMANDS.has(command) ||
    [
      'addgroup',
      'removegroup',
      'mygroups',
      'groupinfo',
      'groupsettings',
      'welcome',
      'goodbye',
      'antispam',
      'antiflood',
      'rules',
      'setrules',
      'lock',
      'unlock',
      'warn',
      'unwarn',
      'warnings',
      'resetwarns',
      'ban',
      'unban',
      'kick',
      'pin',
      'unpin',
    ].includes(command)
  ) {
    return 'groupManagement';
  }
  return null;
}

async function linkGroupToCloneIfActive(group: typeof groups.$inferSelect | null) {
  const ctx = getActiveBotContext();
  if (!ctx?.isClone || !ctx.botId || !group || ctx.dryRunCapture) return;
  try {
    const now = new Date();
    await db
      .insert(botGroups)
      .values({
        botId: ctx.botId,
        groupId: group.id,
        botStatus: group.botStatus || 'member',
        isAuthorized: true,
        lastSyncedAt: now,
      })
      .onConflictDoUpdate({
        target: [botGroups.botId, botGroups.groupId],
        set: {
          isAuthorized: true,
          lastSyncedAt: now,
        },
      });
  } catch {
    // Non-blocking clone group link
  }
}

async function isCommandUpdateAlreadyProcessed(updateId: number): Promise<boolean> {
  const ctx = getActiveBotContext();
  if (ctx?.dryRunCapture) return false;
  const rows = await db
    .select({ id: auditLogs.id })
    .from(auditLogs)
    .where(
      and(
        eq(auditLogs.targetType, 'telegram_update'),
        eq(auditLogs.targetId, getScopedUpdateDedupId(updateId)),
        eq(auditLogs.status, 'success')
      )
    )
    .limit(1);
  return rows.length > 0;
}

async function resolveGroupFromArgOrContext(params: {
  query?: string;
  chat: { id: number; type: string };
  ensureGroupRegistered: (chatId: string) => Promise<typeof groups.$inferSelect | null>;
}): Promise<typeof groups.$inferSelect | null> {
  const q = (params.query || '').trim();
  if (q) {
    // 1. Exact telegramChatId
    if (/^-?\d{5,20}$/.test(q)) {
      const byChat = await db
        .select()
        .from(groups)
        .where(eq(groups.telegramChatId, q))
        .limit(1);
      if (byChat.length > 0) return byChat[0];
    }
    // 2. Exact DB ID
    if (/^\d{1,6}$/.test(q)) {
      const byId = await db
        .select()
        .from(groups)
        .where(eq(groups.id, Number(q)))
        .limit(1);
      if (byId.length > 0) return byId[0];
    }
    // 3. Username or title substring match (case-insensitive)
    const normalizedHandle = q.replace(/^@/, '').toLowerCase();
    const allActive = await db
      .select()
      .from(groups)
      .where(eq(groups.isActive, true))
      .orderBy(desc(groups.allTimeScore));

    const exactHandle = allActive.find(
      (g) => g.username && g.username.toLowerCase() === normalizedHandle
    );
    if (exactHandle) return exactHandle;

    const titleMatch = allActive.find((g) => g.title.toLowerCase().includes(normalizedHandle));
    if (titleMatch) return titleMatch;
    return null;
  }

  if (params.chat.type === 'group' || params.chat.type === 'supergroup') {
    return await params.ensureGroupRegistered(String(params.chat.id));
  }

  return null;
}

async function resolveChannelFromArg(query?: string): Promise<typeof channels.$inferSelect | null> {
  const q = (query || '').trim();
  const allChannels = await db
    .select()
    .from(channels)
    .orderBy(desc(channels.isActive), desc(channels.memberCount));

  if (!q) {
    return allChannels[0] ?? null;
  }

  if (/^-?\d{5,20}$/.test(q)) {
    const byChat = allChannels.find((c) => c.telegramChatId === q);
    if (byChat) return byChat;
  }
  if (/^\d{1,6}$/.test(q)) {
    const byId = allChannels.find((c) => c.id === Number(q));
    if (byId) return byId;
  }
  const normalized = q.replace(/^@/, '').toLowerCase();
  return (
    allChannels.find((c) => c.username && c.username.toLowerCase() === normalized) ??
    allChannels.find((c) => c.title.toLowerCase().includes(normalized)) ??
    null
  );
}

export function isAnonymousGroupAdminMessage(msg: {
  from?: { id?: number; is_bot?: boolean };
  sender_chat?: { id?: number };
  chat?: { id?: number; type?: string };
}): boolean {
  const isGroup = msg.chat?.type === 'group' || msg.chat?.type === 'supergroup';
  return Boolean(
    isGroup &&
      msg.from?.id === 1087968824 &&
      msg.sender_chat?.id !== undefined &&
      msg.chat?.id !== undefined &&
      msg.sender_chat.id === msg.chat.id
  );
}

export async function canManageGroupSettings(params: {
  chatId: number | string;
  userId?: number;
  username?: string;
  senderChatId?: number;
}): Promise<{ allowed: boolean; actorUid: string | null; reason: string }> {
  const actor = await getTelegramActorContext(params.userId, params.username);
  if (actor.isAdmin) {
    return { allowed: true, actorUid: actor.profileUid, reason: 'platform_admin' };
  }
  if (
    params.userId === 1087968824 &&
    params.senderChatId !== undefined &&
    String(params.senderChatId) === String(params.chatId)
  ) {
    return { allowed: true, actorUid: null, reason: 'group_anonymous_admin' };
  }
  if (!params.userId) {
    return { allowed: false, actorUid: null, reason: 'missing_user' };
  }
  const tgCheck = await isTelegramChatAdministrator(params.chatId, params.userId);
  if (tgCheck.isAdmin) {
    return { allowed: true, actorUid: actor.profileUid, reason: `group_${tgCheck.status}` };
  }
  return {
    allowed: false,
    actorUid: actor.profileUid,
    reason: tgCheck.error || `not_group_admin:${tgCheck.status}`,
  };
}

function buildHelpCategoryText(category: string, isAdmin: boolean, botUsername: string | null): string {
  const botLabel = botUsername ? `@${escapeHtml(botUsername)}` : 'this bot';
  const cat = category.toLowerCase();

  if (cat === 'ranking') {
    return formatBotCard({
      theme: 'ranking',
      title: '1. Ranking System (Locked Core)',
      statusBadge: 'RANKING',
      lines: [
        '• <code>/leaderboard</code> · <code>/rankings</code> — Live global podium with pagination',
        '• <code>/ranking</code> · <code>/top</code> · <code>/top10</code> · <code>/top20</code> · <code>/top50</code> · <code>/top100</code>',
        '• <code>/daily</code> · <code>/weekly</code> · <code>/monthly</code> · <code>/dailytop</code> · <code>/weeklytop</code> · <code>/monthlytop</code>',
        '• <code>/rank</code> · <code>/myrank</code> · <code>/grouprank</code> · <code>/countrytop</code> · <code>/mytop</code>',
        '• <code>/points</code> · <code>/score</code> · <code>/rankhistory</code> · <code>/compare &lt;g1&gt; &lt;g2&gt;</code>',
      ],
      footer: 'Original ranking points, math & history preserved 100% untouched',
    });
  }
  if (cat === 'challenges' || cat === 'challenge') {
    return formatBotCard({
      theme: 'ranking',
      title: '2. Group Challenge System',
      statusBadge: '7 COMMANDS',
      lines: [
        '• <code>/challenge [title | target | reward]</code> — Launch or join group challenge',
        '• <code>/dailychallenge</code> — Daily community challenge with live target bar',
        '• <code>/weeklychallenge</code> — Weekly group competition &amp; prize pool',
        '• <code>/challengeinfo</code> — View active challenge progress &amp; buttons',
        '• <code>/challengeleaderboard</code> — Top challenge scorers (separate score pool)',
        '• <code>/challengehistory</code> · <code>/challengeend</code> — Archive &amp; winner control',
      ],
      footer: 'Separate challenge scores · Passive message & game-win tracking',
    });
  }
  if (cat === 'tag' || cat === 'tagall') {
    return formatBotCard({
      theme: 'group',
      title: '3. Advanced Tag All System',
      statusBadge: '9 COMMANDS',
      lines: [
        '• <code>/tagall [message]</code> — Mention eligible real members 1-by-1',
        '• <code>/tagadmins</code> · <code>/admintag</code> — Tag real group administrators',
        '• <code>/ownertag</code> · <code>/tagowner</code> — Tag verified group creator',
        '• <code>/tagpause</code> · <code>/tagresume</code> · <code>/tagstop</code> — Live session controls',
        '• <code>/tagstatus</code> — Inspect active task progress &amp; FloodWait state',
        '• <code>/tagcount</code> — Telegram total member count vs reachable members',
      ],
      footer: '1 member per message · No duplicates · No artificial member cap',
    });
  }
  if (cat === 'achievements' || cat === 'achievement') {
    return formatBotCard({
      theme: 'ranking',
      title: '6. Achievements & Badges',
      statusBadge: '7 BADGES',
      lines: [
        '• <code>/myachievements</code> — Inspect unlocked &amp; upcoming milestone badges',
        '• <code>/groupachievements</code> — Recent member achievements in this group',
        '• <code>/achievementleaderboard</code> — Members ranked by badge count',
        '• <b>Milestones:</b> First Message · Active Member · Quiz Champion · Challenge Winner · Weekly Champion · Helpful Member · Group Veteran',
      ],
    });
  }
  if (cat === 'analytics' || cat === 'activity') {
    return formatBotCard({
      theme: 'utility',
      title: '7. Group Analytics & Insights',
      statusBadge: '5 COMMANDS',
      lines: [
        '• <code>/dailyactivity</code> — Real 24-hour message &amp; active member breakdown',
        '• <code>/weeklyactivity</code> — Real 7-day group activity timeline &amp; peaks',
        '• <code>/monthlyactivity</code> — Real 30-day growth &amp; participation summary',
        '• <code>/topchatters</code> — Most active message senders in this group',
        '• <code>/messagecount [@user]</code> — Verified group &amp; member message totals',
      ],
      footer: '100% live PostgreSQL telemetry — zero fabricated numbers',
    });
  }
  if (cat === 'tools' || cat === 'smarttools') {
    return formatBotCard({
      theme: 'utility',
      title: '10. Smart Group Tools',
      statusBadge: '8 COMMANDS',
      lines: [
        '• <code>/keywords</code> · <code>/addkeyword</code> · <code>/delkeyword</code> — Auto-reply triggers',
        '• <code>/save &lt;key&gt; &lt;text&gt;</code> · <code>/get &lt;key&gt;</code> · <code>/groupnotes</code> — Shared group notes',
        '• <code>/quickpoll &lt;question&gt;</code> — Instant Yes/No/Maybe Telegram group poll',
        '• <code>/groupvote &lt;question | opt1 | opt2 ...&gt;</code> — Custom multi-option poll',
        '• <code>/eventcreate &lt;title | date | details&gt;</code> · <code>/eventlist</code> — Group events',
      ],
    });
  }
  if (cat === 'rewards') {
    return formatBotCard({
      theme: 'ranking',
      title: '5. Daily Rewards & Streaks',
      statusBadge: 'REWARDS',
      lines: [
        '• <code>/myrewards</code> — Claim daily bonus, inspect streak &amp; claim history',
        '• <code>/streak</code> — Consecutive active UTC day streak tracker',
        '• <code>/rewards</code> — Group reward progression &amp; unlocked milestones',
        '• <code>/rewardleaderboard</code> — Separate daily reward &amp; streak rankings',
        '• <code>/level</code> · <code>/xp</code> · <code>/badges</code> · <code>/trophy</code> — Bonus tiers',
      ],
      footer: 'Protected by daily duplicate-claim guard (rewards != ranking points)',
    });
  }
  if (cat === 'video') {
    return formatBotCard({
      theme: 'video',
      title: 'Video Center Commands',
      statusBadge: '6 COMMANDS',
      lines: [
        '• <code>/vplay &lt;title or MP4 URL&gt;</code> — Play / send video from verified library',
        '• <code>/vsearch &lt;query&gt;</code> — Search uploaded &amp; indexed MP4 videos',
        '• <code>/vinfo &lt;id or query&gt;</code> — View resolution, duration &amp; format metadata',
        '• <code>/vqueue</code> — View group video playback queue',
        '• <code>/vstop</code> — Stop video playback &amp; clear group video queue',
        '• <code>/vhelp</code> — Open Video Center usage guide',
      ],
    });
  }
  if (cat === 'sticker') {
    return formatBotCard({
      theme: 'sticker',
      title: 'Sticker, Custom Emoji & Animation Studio',
      statusBadge: '15 COMMANDS',
      lines: [
        '• <code>/sticker [round]</code> — Convert replied photo into 512x512 WebP sticker',
        '• <code>/kang [emoji]</code> · <code>/addsticker [pack] [emoji]</code> — Add to sticker pack',
        '• <code>/stickerid</code> · <code>/packinfo &lt;pack&gt;</code> · <code>/packclone &lt;pack&gt;</code>',
        '• <code>/delsticker</code> · <code>/renamepack &lt;pack&gt; &lt;title&gt;</code> · <code>/kanghelp</code>',
        '• <b>[Admin Emoji Studio]:</b> <code>/emoji</code> · <code>/emojistatus</code> · <code>/emojiset</code> · <code>/emojilist</code> · <code>/emojiremove</code> · <code>/stickerlist</code>',
      ],
    });
  }
  if (cat === 'group' || cat === 'channel' || cat === 'broadcast') {
    return formatBotCard({
      theme: 'group',
      title: '8. Group Security & Moderation',
      statusBadge: 'SECURITY',
      lines: [
        '<b>Admins &amp; Locks:</b> <code>/admins</code> · <code>/promote</code> · <code>/demote</code> · <code>/lock</code> · <code>/unlock</code> · <code>/antilink</code> · <code>/antiflood</code>',
        '<b>Moderation:</b> <code>/ban</code> · <code>/unban</code> · <code>/kick</code> · <code>/mute</code> · <code>/unmute</code> · <code>/warn</code> · <code>/warnings</code> · <code>/resetwarns</code> · <code>/purge</code>',
        '<b>Rules &amp; Audit Logs:</b> <code>/rules</code> · <code>/setrules</code> · <code>/adminlog</code> · <code>/modreport</code> · <code>/modreports</code>',
        '<b>Tag All &amp; Broadcast:</b> <code>/tagall</code> · <code>/tagadmins</code> · <code>/tagcount</code> · <code>/broadcast</code> · <code>/gbroadcast</code> · <code>/cbroadcast</code>',
      ],
    });
  }
  if (cat === 'voice' || cat === 'voiceinvite' || cat === 'voiceinvites' || cat === 'vc') {
    return formatBotCard({
      theme: 'utility',
      title: 'Voice Chat & Video Chat Invite Tracker',
      statusBadge: '17 COMMANDS',
      lines: [
        '• <code>/voiceinvite</code> · <code>/voiceinviteon</code> · <code>/voiceinviteoff</code> — Enable &amp; inspect live VC invite tracking',
        '• <code>/voiceinvites</code> · <code>/voiceinviteinfo</code> · <code>/voiceinvitelog</code> — View recent invites &amp; log toggle',
        '• <code>/voicechatstats</code> · <code>/voiceleaderboard</code> · <code>/voiceinvitetop</code> — Top inviters &amp; group VC stats',
        '• <code>/voiceactive</code> · <code>/voicehistory</code> · <code>/voiceparticipants</code> — Active calls &amp; verified join history',
        '• <code>/voiceinviteexport</code> · <code>/voiceinviteclear</code> · <code>/voiceadminstats</code> · <code>/voicechatreport</code>',
        '• <code>/voiceinvitehelp</code> — Detailed Voice Invite verification &amp; permissions guide',
      ],
      footer: 'Zero fake attribution — Telegram identity & verification status shown live',
    });
  }
  if (cat === 'links' || cat === 'link' || cat === 'grouplinks') {
    return formatBotCard({
      theme: 'group',
      title: '9. Group Link Management & Referral System',
      statusBadge: '9 COMMANDS',
      lines: [
        '• <code>/link</code> · <code>/setlink &lt;url&gt;</code> — Get or set group invite links',
        '• <code>/linkinfo [hash]</code> · <code>/linklist</code> — Inspect link metadata &amp; status',
        '• <code>/linkrefresh</code> · <code>/linkrevoke [hash|all]</code> — Rotate or revoke links (Admin/Owner)',
        '• <code>/linkstats</code> — Daily/weekly/monthly invite stats &amp; Top Inviters',
        '• <code>/linkqr [gold|purple|dark|classic]</code> — Styled group QR code',
        '• <code>/linkhelp</code> — Security rules &amp; anti-spam referral details',
      ],
      footer: 'Tracked via Telegram ChatMemberUpdated & Bot API invite links',
    });
  }
  if (cat === 'admin') {
    return formatBotCard({
      theme: 'admin',
      title: 'Admin Controls Guide',
      statusBadge: isAdmin ? 'AUTHORIZED' : 'RESTRICTED',
      lines: [
        '• <code>/admin</code> · <code>/adminlist</code> · <code>/users</code> · <code>/userinfo</code>',
        '• <code>/emoji</code> · <code>/emojistatus</code> · <code>/emojiset</code> · <code>/emojilist</code> · <code>/emojiremove</code> · <code>/stickerlist</code>',
        '• <code>/addadmin</code> · <code>/removeadmin</code> · <code>/blockuser</code> · <code>/unblockuser</code>',
        '• <code>/antiflood</code> · <code>/setflood</code> · <code>/setfloodtime</code> · <code>/floodstatus</code> · <code>/spamusers</code> · <code>/clearspam</code>',
        '• <code>/system</code> · <code>/webhook</code> · <code>/logs</code> · <code>/backup</code> · <code>/maintenance</code>',
        '• <code>/restart</code> · <code>/syncmenus</code> · <code>/growthstats</code> · <code>/cleanup</code>',
      ],
    });
  }
  if (cat === 'owner') {
    return formatBotCard({
      theme: 'owner',
      title: 'Owner & Multi-Bot Clone Control',
      statusBadge: 'OWNER',
      lines: [
        '• <code>/ownerpanel</code> · <code>/ownerinfo</code> · <code>/broadcastowner</code>',
        '• <code>/groupremove</code> · <code>/groupblock</code> · <code>/groupunblock</code> · <code>/groupremoved</code>',
        '• <code>/boardrestore</code> · <code>/groupaudit</code> · <code>/setpoints</code> · <code>/resetpoints</code>',
        '• <b>Multi-Bot Clones:</b> <code>/addbot</code> · <code>/mybots</code> · <code>/clones</code> · <code>/clonebroadcast</code>',
      ],
    });
  }
  if (cat === 'ai' || cat === 'krish') {
    return formatBotCard({
      theme: 'ai',
      title: 'Krish AI Assistant (Hindi & English)',
      statusBadge: 'GEMINI AI',
      lines: [
        KRISH_WANNA_TALK_CARD,
        '',
        '• Type <code>Krish</code> — Start AI Chat Mode (or <code>Krish &lt;question&gt;</code>)',
        '• <code>/ai &lt;question&gt;</code> or <code>/ask &lt;question&gt;</code> — Ask directly',
        '• <code>/translate</code> · <code>/trlang</code> · <code>/detectlang</code> · <code>/trcard</code> — Smart translation',
        '• <code>/summarize</code> · <code>/grammar</code> · <code>/code</code> · <code>/wiki</code>',
        '• <code>/reset</code> · <code>/clearai</code> · <code>/stop</code> — Manage AI chat session',
      ],
    });
  }
  if (cat === 'utility' || cat === 'reports' || cat === 'expansion') {
    return formatBotCard({
      theme: 'utility',
      title: 'Utility, QR, Reminders & Reports',
      statusBadge: 'UTILITY',
      lines: [
        '• <code>/calc &lt;expr&gt;</code> · <code>/scientific &lt;expr&gt;</code> — Safe precision calculator',
        '• <code>/qrcode &lt;text&gt;</code> · <code>/qrstyle</code> · <code>/qrgroup</code> — QR code generator',
        '• <code>/remind &lt;time&gt; &lt;msg&gt;</code> · <code>/delremind</code> · <code>/clearreminders</code> — Reminders',
        '• <code>/base64</code> · <code>/hash</code> · <code>/passgen</code> · <code>/colorhex</code> — Developer &amp; color utilities',
        '• <code>/dailyactivity</code> · <code>/weeklyactivity</code> · <code>/monthlyactivity</code> · <code>/topchatters</code>',
        '• <code>/alive</code> · <code>/donate [stars]</code> · <code>/id</code> · <code>/info</code> · <code>/stats</code> · <code>/version</code>',
      ],
    });
  }
  if (cat === 'settings') {
    return formatBotCard({
      theme: 'settings',
      title: 'Group & Auto-Delete Settings',
      statusBadge: 'SETTINGS',
      lines: [
        '• <code>/settings</code> · <code>/groupsettings</code> · <code>/groupconfig</code> — Group configuration',
        '• <code>/autodelete [on|off|30s|5m]</code> · <code>/cleanup</code> — Auto-delete queue &amp; cleanup',
        '• <code>/welcomeon</code> · <code>/welcomeoff</code> · <code>/goodbyeon</code> · <code>/goodbyeoff</code> · <code>/setwelcomeimg</code>',
        '• <code>/rules</code> · <code>/setrules</code> · <code>/clearrules</code> · <code>/settimezone</code> · <code>/resetconfig</code>',
        '• <code>/antispam</code> · <code>/antiflood</code> · <code>/antilink</code> · <code>/setlanguage</code>',
      ],
    });
  }
  if (cat === 'bots') {
    return formatBotCard({
      theme: 'owner',
      title: 'Multi-Bot Clone Manager Commands (12)',
      statusBadge: 'MULTI-BOT',
      lines: [
        '• <code>/addbot &lt;token&gt;</code> — Connect your own @BotFather bot (DM only)',
        '• <code>/mybots</code> · <code>/clones</code> — List connected bots',
        '• <code>/setclone &lt;id|@user&gt;</code> · <code>/removeclone &lt;id|@user&gt;</code>',
        '• <code>/cloneinfo</code> · <code>/clonestats</code> · <code>/clonerank</code> · <code>/clonehelp</code>',
        '• <code>/clonebroadcast</code> · <code>/clonegbroadcast</code> · <code>/clonecbroadcast</code>',
      ],
    });
  }
  if (cat === 'picwork' || cat === 'pic') {
    return formatBotCard({
      theme: 'picwork',
      title: 'PIC WORK BOT — AI Photo Studio',
      statusBadge: '39 COMMANDS',
      lines: [
        'Reply to any photo, image file, or static sticker with:',
        '• <code>/picwork</code> · <code>/pic</code> · <code>/piclimits</code> · <code>/pichistory</code> · <code>/picprojects</code>',
        '• <b>Background &amp; AI:</b> <code>/removebg</code> · <code>/bgblur</code> · <code>/bgcolor</code> · <code>/upscale</code> · <code>/denoise</code> · <code>/sharpen</code> · <code>/restore</code> · <code>/colorize</code> · <code>/cartoon</code> · <code>/aiimg</code>',
        '• <b>Creators:</b> <code>/avatar</code> · <code>/logo</code> · <code>/thumbnail</code> · <code>/collage</code> · <code>/memegen</code> · <code>/watermark</code> · <code>/textonpic</code>',
        '• <b>Adjust &amp; Frame:</b> <code>/enhance</code> · <code>/picfilter</code> · <code>/brightness</code> · <code>/contrast</code> · <code>/saturation</code> · <code>/border</code> · <code>/frame</code> · <code>/shadow</code>',
        '• <b>Transform &amp; Info:</b> <code>/crop</code> · <code>/resize</code> · <code>/rotate</code> · <code>/flipimg</code> · <code>/compress</code> · <code>/convertimg</code> · <code>/imgtosticker</code> · <code>/palette</code> · <code>/imginfo</code>',
      ],
      footer: 'Synced live with Web & Android PIC WORK BOT Studio',
    });
  }
  if (cat === 'games' || cat === 'game') {
    return formatBotCard({
      theme: 'ranking',
      title: '4. Premium Group Games',
      statusBadge: 'GAMES',
      lines: [
        '• <code>/game</code> · <code>/games</code> — Interactive group game arcade hub',
        '• <code>/quiz</code> · <code>/trivia</code> — Multiplayer quiz &amp; trivia battles',
        '• <code>/guess [num]</code> · <code>/wordgame</code> · <code>/riddle</code> — Guessing &amp; puzzle games',
        '• <code>/gameleaderboard</code> · <code>/gamestats</code> — Separate game score &amp; win stats',
        '• <code>/hangman</code> · <code>/cricket</code> · <code>/mines</code> · <code>/dice</code> · <code>/chess</code> · <code>/uno</code>',
      ],
      footer: 'Game wins update separate game stats & active challenges',
    });
  }

  if (cat === 'messagetools' || cat === 'messages' || cat === 'msg') {
    return formatBotCard({
      theme: 'utility',
      title: 'Advanced Message Tools & Auto-Moderation',
      statusBadge: '46 COMMANDS',
      lines: [
        '<b>Manage &amp; Inspect:</b> <code>/reply</code> · <code>/quote</code> · <code>/msginfo</code> · <code>/searchmsg</code> · <code>/msghistory</code> · <code>/msgstats</code> · <code>/msgcount</code>',
        '<b>Edit &amp; Clean:</b> <code>/editmsg</code> · <code>/delmsg</code> · <code>/msgclean</code> · <code>/forwardmsg</code> · <code>/copymessage</code>',
        '<b>Auto-Clean Rules:</b> <code>/autodelete</code> · <code>/setdeletetime</code> · <code>/autoclean</code> · <code>/cleanservice</code> · <code>/cleanedited</code> · <code>/cleanlinks</code> · <code>/cleanbio</code>',
        '<b>Keywords &amp; Replies:</b> <code>/keyword</code> · <code>/addkeyword</code> · <code>/delkeyword</code> · <code>/keywordlist</code> · <code>/autoresp</code> · <code>/badword</code> · <code>/wordfilter</code>',
        '<b>Formatting:</b> <code>/bold</code> · <code>/italic</code> · <code>/underline</code> · <code>/strike</code> · <code>/mono</code> · <code>/spoiler</code> · <code>/code</code> · <code>/linktext</code> · <code>/textstyle</code>',
        '<b>Protection:</b> <code>/antispam</code> · <code>/antilink</code> · <code>/antiflood</code> · <code>/slowmode</code> · <code>/lockmessages</code> · <code>/unlockmessages</code> · <code>/messageaudit</code>',
      ],
    });
  }

  const lines = [
    '<b>1. 🏆 Ranking System:</b> <code>/ranking</code> · <code>/leaderboard</code> · <code>/daily</code> · <code>/weekly</code> · <code>/monthly</code> · <code>/rank</code>',
    '<b>2. 🎯 Group Challenges:</b> <code>/challenge</code> · <code>/dailychallenge</code> · <code>/weeklychallenge</code> · <code>/challengeleaderboard</code>',
    '<b>3. 👑 Tag All System:</b> <code>/tagall</code> · <code>/tagadmins</code> · <code>/ownertag</code> · <code>/tagpause</code> · <code>/tagstatus</code> · <code>/tagcount</code>',
    '<b>4. 🎮 Group Games:</b> <code>/game</code> · <code>/quiz</code> · <code>/trivia</code> · <code>/guess</code> · <code>/wordgame</code> · <code>/riddle</code> · <code>/gameleaderboard</code>',
    '<b>5. 🎁 Daily Rewards:</b> <code>/myrewards</code> · <code>/rewards</code> · <code>/streak</code> · <code>/rewardleaderboard</code>',
    '<b>6. 🏅 Achievements:</b> <code>/myachievements</code> · <code>/groupachievements</code> · <code>/achievementleaderboard</code>',
    '<b>7. 📈 Group Analytics:</b> <code>/dailyactivity</code> · <code>/weeklyactivity</code> · <code>/monthlyactivity</code> · <code>/topchatters</code> · <code>/messagecount</code>',
    '<b>8. 🛡️ Security &amp; Mod:</b> <code>/warn</code> · <code>/mute</code> · <code>/ban</code> · <code>/lock</code> · <code>/unlock</code> · <code>/setrules</code> · <code>/adminlog</code>',
    '<b>9. 🔗 Group Links:</b> <code>/link</code> · <code>/setlink</code> · <code>/linkinfo</code> · <code>/linkrefresh</code> · <code>/linkstats</code> · <code>/linkqr</code>',
    '<b>10. 🧰 Smart Tools:</b> <code>/keywords</code> · <code>/save</code> · <code>/get</code> · <code>/groupnotes</code> · <code>/quickpoll</code> · <code>/groupvote</code> · <code>/eventcreate</code>',
  ];

  if (!isAdmin) {
    lines.push('', `<i>Verified Bot: ${botLabel} · Black &amp; Gold Community Engine.</i>`);
  }

  return formatBotCard({
    theme: 'owner',
    title: 'KRISH GROUP RANKING PRO — 20-Category Command Hub',
    statusBadge: `${BOT_COMMAND_REGISTRY.length} CMDS`,
    lines,
    footer: 'Tap any category below or run /help <challenges|tag|games|rewards|achievements|analytics|tools>',
  });
}

function buildHelpKeyboard(_botUsername?: string | null) {
  return {
    inline_keyboard: [
      [
        { text: '🏆 Ranking System', callback_data: 'menu:help:ranking' },
        { text: '🎯 Group Challenges', callback_data: 'menu:help:challenges' },
      ],
      [
        { text: '👑 Tag All System', callback_data: 'menu:help:tag' },
        { text: '🎮 Group Games', callback_data: 'menu:help:games' },
      ],
      [
        { text: '🎁 Daily Rewards', callback_data: 'menu:help:rewards' },
        { text: '🏅 Achievements', callback_data: 'menu:help:achievements' },
      ],
      [
        { text: '📈 Group Analytics', callback_data: 'menu:help:analytics' },
        { text: '🛡️ Group Security', callback_data: 'menu:help:group' },
      ],
      [
        { text: '🔗 Group Links', callback_data: 'menu:help:links' },
        { text: '🧰 Smart Tools', callback_data: 'menu:help:tools' },
      ],
      [
        { text: '🎨 PIC WORK BOT', callback_data: 'menu:help:picwork' },
        { text: '🤖 Krish AI', callback_data: 'menu:help:ai' },
      ],
      [
        { text: '🏠 Main Menu', callback_data: 'home:main' },
        { text: '📖 All 20 Categories', callback_data: 'ahelp:home:1' },
      ],
    ],
  };
}

function buildMainMenuKeyboard(isAdmin: boolean) {
  const webUrl = getPublicWebsiteUrl();
  const rows: Array<Array<Record<string, string>>> = [
    [
      { text: '🏆 Ranking System', callback_data: 'menu:help:ranking' },
      { text: '🎯 Group Challenges', callback_data: 'menu:help:challenges' },
    ],
    [
      { text: '👑 Tag All System', callback_data: 'menu:help:tag' },
      { text: '🎮 Group Games', callback_data: 'menu:help:games' },
    ],
    [
      { text: '🎁 Daily Rewards', callback_data: 'menu:help:rewards' },
      { text: '🏅 Achievements', callback_data: 'menu:help:achievements' },
    ],
    [
      { text: '📈 Group Analytics', callback_data: 'menu:help:analytics' },
      { text: '🛡️ Group Security', callback_data: 'menu:help:group' },
    ],
    [
      { text: '🔗 Group Links', callback_data: 'menu:help:links' },
      { text: '🧰 Smart Tools', callback_data: 'menu:help:tools' },
    ],
    [
      { text: '📊 Global Leaderboard', callback_data: 'lb:a:10:1:' },
      { text: '🎨 PIC WORK BOT', callback_data: 'menu:help:picwork' },
    ],
  ];
  if (isAdmin) {
    rows.push([{ text: '👑 Owner & Admin Panel', callback_data: 'menu:admin:overview' }]);
  }
  if (webUrl) {
    rows.push([{ text: '🌐 Open KRISH GROUP RANKING PRO', url: webUrl }]);
  }
  return { inline_keyboard: rows };
}

const COMMAND_CATEGORY_BY_NAME = new Map<string, string>(
  BOT_COMMAND_REGISTRY.map((spec) => [spec.command, spec.category])
);

const USER_CMD_RATE_WINDOW_MS = 10_000;
const USER_CMD_RATE_MAX = 15;
const userCommandTimestamps = new Map<number, number[]>();

export function resetUserCommandRateLimit(userId?: number): void {
  if (typeof userId === 'number') {
    userCommandTimestamps.delete(userId);
  } else {
    userCommandTimestamps.clear();
  }
}

export function checkUserCommandRateLimit(
  userId?: number
): { allowed: boolean; retryAfterSeconds: number } {
  if (!userId || userId <= 0) return { allowed: true, retryAfterSeconds: 0 };
  const now = Date.now();
  const cutoff = now - USER_CMD_RATE_WINDOW_MS;
  const recent = (userCommandTimestamps.get(userId) || []).filter((ts) => ts > cutoff);
  if (recent.length >= USER_CMD_RATE_MAX) {
    const oldest = recent[0] || now;
    const retryAfterSeconds = Math.max(1, Math.ceil((oldest + USER_CMD_RATE_WINDOW_MS - now) / 1000));
    userCommandTimestamps.set(userId, recent);
    return { allowed: false, retryAfterSeconds };
  }
  recent.push(now);
  userCommandTimestamps.set(userId, recent);
  if (userCommandTimestamps.size > 5000) {
    for (const [uid, arr] of userCommandTimestamps.entries()) {
      if (arr.length === 0 || arr[arr.length - 1] < cutoff) {
        userCommandTimestamps.delete(uid);
      }
    }
  }
  return { allowed: true, retryAfterSeconds: 0 };
}

export type CommandUpdateMessage = BroadcastCommandMessage;

export async function handleTelegramCommandUpdate(params: {
  updateId: number;
  message: CommandUpdateMessage;
  ensureGroupRegistered: (chatId: string) => Promise<typeof groups.$inferSelect | null>;
  refreshPlatformRanks?: () => Promise<{ capturedCount: number }>;
}): Promise<{
  isCommand: boolean;
  handled: boolean;
  failed?: boolean;
  reason: string;
  command?: string;
  replyMessageId?: number;
}> {
  const commandSourceText = params.message.text ?? params.message.caption;
  const parsed = parseTelegramCommand(commandSourceText);
  if (!parsed) {
    return { isCommand: false, handled: false, reason: 'not_a_command' };
  }

  if (params.message.from?.is_bot && !isAnonymousGroupAdminMessage(params.message)) {
    return { isCommand: true, handled: false, reason: 'ignored_bot_command_sender' };
  }

  const botInfo = await getVerifiedBotInfo();
  const botUsername = botInfo?.username || null;

  // In groups, ignore commands explicitly addressed to another bot (e.g. /start@otherbot)
  if (
    parsed.targetBotUsername &&
    botUsername &&
    parsed.targetBotUsername !== botUsername.toLowerCase()
  ) {
    return { isCommand: true, handled: false, reason: 'command_for_other_bot' };
  }

  // Persistent deduplication check so retried webhook updates never send duplicate replies
  try {
    if (await isCommandUpdateAlreadyProcessed(params.updateId)) {
      console.log(
        `[Telegram Command] Duplicate update_id=${params.updateId} command=/${parsed.command} skipped.`
      );
      return {
        isCommand: true,
        handled: false,
        reason: 'duplicate_command_update_id',
        command: parsed.command,
      };
    }
  } catch (dedupErr) {
    console.error(
      `[Telegram Command] Deduplication check failed for update_id=${params.updateId} command=/${parsed.command}; proceeding safely:`,
      dedupErr
    );
  }

  // Record real Telegram user interaction for /userinfo & opted-in /ucast direct messaging
  try {
    await upsertTelegramUserInteraction({
      from: params.message.from,
      chatId: params.message.chat.id,
      isPrivateChat: params.message.chat.type === 'private',
    });
    if (params.message.chat.type === 'group' || params.message.chat.type === 'supergroup') {
      void recordMemberRecord({ chatId: params.message.chat.id, user: params.message.from });
    }
  } catch (interactionErr) {
    console.error(
      `[Telegram Command] Failed to record user interaction for update_id=${params.updateId} command=/${parsed.command}:`,
      interactionErr
    );
  }

  const activeBotCtx = getActiveBotContext();
  const baseEnsureGroupRegistered = params.ensureGroupRegistered;
  const ensureGroupRegisteredWithCloneLink = async (chatIdStr: string) => {
    const grp = await baseEnsureGroupRegistered(chatIdStr);
    if (grp && activeBotCtx?.isClone) {
      await linkGroupToCloneIfActive(grp);
    }
    return grp;
  };
  params = { ...params, ensureGroupRegistered: ensureGroupRegisteredWithCloneLink };

  const executeCommandBody = async (): Promise<{
    isCommand: boolean;
    handled: boolean;
    failed?: boolean;
    reason: string;
    command?: string;
    replyMessageId?: number;
  }> => {
  // Enforce /blockuser restriction (authorized platform administrators are never locked out)
  let blockCheck: { blocked: boolean; reason?: string | null } = { blocked: false };
  try {
    blockCheck = await isTelegramUserBlocked(params.message.from?.id);
  } catch (blockErr) {
    console.error(
      `[Telegram Command] Block check failed for update_id=${params.updateId} command=/${parsed.command}:`,
      blockErr
    );
  }
  if (blockCheck.blocked) {
    const adminBypass = await isAuthorizedTelegramAdmin(
      params.message.from?.id,
      params.message.from?.username
    ).catch(() => ({ authorized: false }));
    if (!adminBypass.authorized) {
      const denied = await sendTelegramMessage({
        chatId: params.message.chat.id,
        parseMode: 'HTML',
        replyToMessageId:
          params.message.chat.type === 'group' || params.message.chat.type === 'supergroup'
            ? params.message.message_id
            : undefined,
        text: `<b>Access Restricted</b>\nYour Telegram account is currently restricted from running KRISH GROUP RANKING PRO commands.${blockCheck.reason ? `\nReason: ${escapeHtml(blockCheck.reason)}` : ''}`,
      });
      return {
        isCommand: true,
        handled: denied.ok,
        failed: !denied.ok && !isPermanentTelegramSendError(denied),
        reason: 'blocked_telegram_user',
        command: parsed.command,
        replyMessageId: denied.ok ? denied.messageId : undefined,
      };
    }
  }

  // Centralized per-user command rate limiter (Platform Admins, Bot Owners & automated batch dry-run tests are exempt)
  if (params.message.from?.id && (!activeBotCtx?.dryRunCapture || process.env.FORCE_RATE_LIMIT_TEST === '1')) {
    const rateCheck = checkUserCommandRateLimit(params.message.from.id);
    if (!rateCheck.allowed) {
      const adminBypass = await isAuthorizedTelegramAdmin(
        params.message.from.id,
        params.message.from.username
      ).catch(() => ({ authorized: false }));
      if (!adminBypass.authorized) {
        const rateSent = await sendTelegramMessage({
          chatId: params.message.chat.id,
          parseMode: 'HTML',
          replyToMessageId:
            params.message.chat.type === 'group' || params.message.chat.type === 'supergroup'
              ? params.message.message_id
              : undefined,
          text: formatKawaiiErrorCard({
            commandName: parsed.command,
            reason: `Command rate limit reached. Too many commands in a short burst.`,
            solution: `Wait ${rateCheck.retryAfterSeconds}s before running another command.`,
            permission: 'Rate Limit Guard (15 cmds / 10s)',
          }),
        });
        return {
          isCommand: true,
          handled: rateSent.ok,
          failed: !rateSent.ok && !isPermanentTelegramSendError(rateSent),
          reason: 'user_rate_limit_exceeded',
          command: parsed.command,
          replyMessageId: rateSent.ok ? rateSent.messageId : undefined,
        };
      }
    }
  }

  // Enforce persistent per-group KRISH SECURITY SYSTEM Command Anti-Flood protection
  // (Normal conversations & inline callback buttons are never blocked; Owner & authorized platform admins always exempt)
  if (
    params.message.chat.type === 'group' ||
    params.message.chat.type === 'supergroup'
  ) {
    try {
      const floodCheck = await checkAndEnforceCommandAntiFlood({
        chat: params.message.chat,
        from: params.message.from,
        command: parsed.command,
      });
      if (!floodCheck.allowed) {
        return {
          isCommand: true,
          handled: true,
          command: parsed.command,
          reason: floodCheck.newlyBlocked
            ? 'command_antiflood_triggered'
            : 'command_antiflood_blocked',
          replyMessageId: floodCheck.alertMessageId ?? undefined,
        };
      }
    } catch (floodErr) {
      console.error(
        `[Telegram Command] Anti-flood check failed for update_id=${params.updateId} command=/${parsed.command}; proceeding safely:`,
        floodErr
      );
    }
  }

  // Per-clone isolation guards: maintenance mode, module toggles, group auto-link & clone-scoped broadcast
  if (activeBotCtx?.isClone) {
    const cloneDisplayName = activeBotCtx.displayName || activeBotCtx.firstName || 'Clone Bot';
    const cloneActor = await getTelegramActorContext(
      params.message.from?.id,
      params.message.from?.username
    );
    const isCloneManager = isCloneOwnerOrCloneAdmin({
      ctx: activeBotCtx,
      telegramUserId: params.message.from?.id,
      profileUid: cloneActor.profileUid,
      isPlatformAdmin: cloneActor.isAdmin,
    });

    if (activeBotCtx.maintenanceEnabled && !isCloneManager) {
      const maintMsg =
        activeBotCtx.maintenanceMessage?.trim() ||
        `${cloneDisplayName} is currently in maintenance mode. Please try again shortly.`;
      const sentMaint = await sendTelegramMessage({
        chatId: params.message.chat.id,
        parseMode: 'HTML',
        replyToMessageId:
          params.message.chat.type === 'group' || params.message.chat.type === 'supergroup'
            ? params.message.message_id
            : undefined,
        text: `<b>Maintenance Mode — ${escapeHtml(cloneDisplayName)}</b>\n\n${escapeHtml(maintMsg)}`,
      });
      return {
        isCommand: true,
        handled: sentMaint.ok,
        failed: !sentMaint.ok && !isPermanentTelegramSendError(sentMaint),
        reason: 'clone_maintenance_active',
        command: parsed.command,
        replyMessageId: sentMaint.ok ? sentMaint.messageId : undefined,
      };
    }

    const requiredModule = getCloneModuleForCommand(parsed.command);
    if (requiredModule && !activeBotCtx.enabledModules[requiredModule]) {
      const sentDisabled = await sendTelegramMessage({
        chatId: params.message.chat.id,
        parseMode: 'HTML',
        replyToMessageId:
          params.message.chat.type === 'group' || params.message.chat.type === 'supergroup'
            ? params.message.message_id
            : undefined,
        text: `<b>Module Disabled</b>\nThe <b>${escapeHtml(requiredModule)}</b> module is currently disabled in <b>${escapeHtml(cloneDisplayName)}</b>’s clone settings.`,
      });
      return {
        isCommand: true,
        handled: sentDisabled.ok,
        failed: !sentDisabled.ok && !isPermanentTelegramSendError(sentDisabled),
        reason: `clone_module_disabled:${requiredModule}`,
        command: parsed.command,
        replyMessageId: sentDisabled.ok ? sentDisabled.messageId : undefined,
      };
    }

    // Isolate clone broadcasts so a clone bot NEVER broadcasts to Main Bot or another clone's chats
    if (
      ['broadcast', 'gbroadcast', 'cbroadcast', 'channelbroadcast', 'gcast', 'ccast'].includes(
        parsed.command
      )
    ) {
      if (!isCloneManager) {
        const denied = await sendTelegramMessage({
          chatId: params.message.chat.id,
          parseMode: 'HTML',
          replyToMessageId:
            params.message.chat.type === 'group' || params.message.chat.type === 'supergroup'
              ? params.message.message_id
              : undefined,
          text: `<b>Broadcast Permission Denied</b>\nOnly the registered owner or authorized clone admins of <b>${escapeHtml(cloneDisplayName)}</b> can send broadcasts from this bot.`,
        });
        return {
          isCommand: true,
          handled: denied.ok,
          failed: !denied.ok && !isPermanentTelegramSendError(denied),
          reason: 'clone_broadcast_unauthorized',
          command: parsed.command,
          replyMessageId: denied.ok ? denied.messageId : undefined,
        };
      }

      const targetType: 'group' | 'channel' =
        parsed.command === 'cbroadcast' ||
        parsed.command === 'channelbroadcast' ||
        parsed.command === 'ccast'
          ? 'channel'
          : 'group';
      const parsedPayload = parseBroadcastCommandPayload(parsed.rawArgsText || '');

      let cloneBroadcastReply = '';
      if (parsedPayload.parseError) {
        cloneBroadcastReply = `<b>Broadcast Syntax Error</b>\n${escapeHtml(parsedPayload.parseError)}`;
      } else if (!parsedPayload.text) {
        cloneBroadcastReply = [
          `<b>${escapeHtml(cloneDisplayName)} — Isolated Clone Broadcast</b>`,
          '',
          `Usage: <code>/${parsed.command} &lt;message&gt; [--dry-run] [--pin] [| Button :: https://url]</code>`,
          '<i>This clone only delivers to groups/channels explicitly authorized for THIS bot.</i>',
        ].join('\n');
      } else if (activeBotCtx.dryRunCapture) {
        cloneBroadcastReply = `<b>Clone Broadcast Authorization Verified</b>\nBot: <b>${escapeHtml(cloneDisplayName)}</b> · Target: <b>${targetType}</b> · Dry-run diagnostic passed.`;
      } else {
        const bRes = await sendBotScopedBroadcast({
          botId: activeBotCtx.botId!,
          targetType,
          text: parsedPayload.text,
          inlineButtons: parsedPayload.buttons,
          pinMessage: parsedPayload.pinMessage,
          dryRun: parsedPayload.dryRun,
          actor: {
            uid: cloneActor.profileUid ?? activeBotCtx.ownerUid,
            email: cloneActor.profileEmail,
            telegramUserId: params.message.from?.id ? String(params.message.from.id) : null,
            isAdmin: cloneActor.isAdmin || isCloneManager,
          },
          source: 'telegram',
        });
        cloneBroadcastReply = bRes.ok
          ? [
              `<b>${escapeHtml(cloneDisplayName)} — ${targetType === 'channel' ? 'Channel' : 'Group'} Broadcast ${bRes.dryRun ? '(Dry Run)' : 'Completed'}</b>`,
              '',
              `• Job ID: <b>#${bRes.jobId}</b>`,
              `• Recipients: <b>${bRes.totalRecipients}</b> · Delivered/Validated: <b>${bRes.sentCount}</b> · Failed: <b>${bRes.failedCount}</b>`,
            ].join('\n')
          : `<b>Clone Broadcast Failed</b>\n${escapeHtml(bRes.error)}`;
      }

      const sentCast = await sendTelegramMessage({
        chatId: params.message.chat.id,
        parseMode: 'HTML',
        replyToMessageId:
          params.message.chat.type === 'group' || params.message.chat.type === 'supergroup'
            ? params.message.message_id
            : undefined,
        text: cloneBroadcastReply,
      });
      return {
        isCommand: true,
        handled: sentCast.ok,
        failed: !sentCast.ok && !isPermanentTelegramSendError(sentCast),
        reason: `clone_broadcast_${parsed.command}`,
        command: parsed.command,
        replyMessageId: sentCast.ok ? sentCast.messageId : undefined,
      };
    }
  }


  // 1.0 Owner 100% Free Unlimited · Members Paid Access Gate
  const paidAccess = await checkMemberPaidAccess({
    userId: params.message.from?.id,
    username: params.message.from?.username,
    command: parsed.command,
    chatId: params.message.chat.id,
  });
  if (!paidAccess.allowed) {
    const sentGate = await sendTelegramMessage({
      chatId: params.message.chat.id,
      parseMode: 'HTML',
      replyToMessageId:
        params.message.chat.type === 'group' || params.message.chat.type === 'supergroup'
          ? params.message.message_id
          : undefined,
      text: buildPaidUpgradePromptText({
        command: parsed.command,
        config: paidAccess.config,
        expired: paidAccess.expired,
      }),
      replyMarkup: buildPaidPlansKeyboard(paidAccess.config),
    });
    return {
      isCommand: true,
      handled: sentGate.ok,
      failed: !sentGate.ok && !isPermanentTelegramSendError(sentGate),
      reason: 'paid_membership_required',
      command: parsed.command,
      replyMessageId: sentGate.ok ? sentGate.messageId : undefined,
    };
  }

  // 1a. Route KRISH SECURITY SYSTEM Command Anti-Flood commands (and group-scoped /blockuser & /unblockuser)
  const isGroupMessageCtx =
    params.message.chat.type === 'group' || params.message.chat.type === 'supergroup';

  // 1.0b Enforce Per-Group Selected-Member Command Allowlist (/allowcmd) if configured
  if (isGroupMessageCtx) {
    const allowCheck = await checkGroupCommandMemberAllowlist({
      chatId: params.message.chat.id,
      userId: params.message.from?.id,
      username: params.message.from?.username,
      command: parsed.command,
    });
    if (!allowCheck.allowed) {
      const sentAllowDenied = await sendTelegramMessage({
        chatId: params.message.chat.id,
        parseMode: 'HTML',
        replyToMessageId: params.message.message_id,
        text: `🔒 <b>Selected-Member Command</b>\n<code>/${escapeHtml(parsed.command)}</code> is currently restricted to <b>${allowCheck.restrictedCount}</b> selected member(s) &amp; Group Admins in this group.`,
      });
      return {
        isCommand: true,
        handled: sentAllowDenied.ok,
        failed: !sentAllowDenied.ok && !isPermanentTelegramSendError(sentAllowDenied),
        reason: 'command_member_allowlist_denied',
        command: parsed.command,
        replyMessageId: sentAllowDenied.ok ? sentAllowDenied.messageId : undefined,
      };
    }
  }
  const isExplicitGlobalBlock =
    parsed.command === 'blockuser' &&
    /^\s*\d+\s+global\b/i.test(parsed.rawArgsText || '');
  if (
    ANTI_FLOOD_COMMAND_NAMES.has(parsed.command) ||
    ((parsed.command === 'blockuser' || parsed.command === 'unblockuser') &&
      isGroupMessageCtx &&
      !isExplicitGlobalBlock)
  ) {
    const afRes = await handleAntiFloodCommand({
      updateId: params.updateId,
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
      ensureGroupRegistered: params.ensureGroupRegistered,
    });
    if (afRes.handled || afRes.failed) {
      return {
        isCommand: true,
        handled: afRes.handled,
        failed: afRes.failed,
        reason: afRes.reason,
        command: afRes.command,
        replyMessageId: afRes.replyMessageId,
      };
    }
  }

  // 1a-approve. Member Approve / Unapprove System (/approve, /unapprove, /approved, /unapproveall, /approval)
  const ensureGroupFromChat = (chat: { id: number }) => params.ensureGroupRegistered(String(chat.id));

  if (APPROVAL_COMMAND_NAMES.has(parsed.command)) {
    const apprRes = await handleApprovalCommand({
      updateId: params.updateId,
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
      ensureGroupRegistered: ensureGroupFromChat,
    });
    if (apprRes.handled || apprRes.failed) {
      return {
        isCommand: true,
        handled: apprRes.handled,
        failed: apprRes.failed,
        reason: apprRes.reason,
        command: apprRes.command,
        replyMessageId: apprRes.replyMessageId,
      };
    }
  }

  // 1a-secret-event. Secret Number Guessing Event System (/g, /guess, /event, /eventinfo, /eventstatus, /eventhistory, /eventleaderboard, /startevent, /stopevent, /cancelled)
  if (SECRET_EVENT_COMMAND_NAMES.has(parsed.command)) {
    const evRes = await handleSecretEventCommand({
      updateId: params.updateId,
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
      ensureGroupRegistered: ensureGroupFromChat,
    });
    if (evRes.handled || evRes.failed) {
      return {
        isCommand: true,
        handled: evRes.handled,
        failed: evRes.failed,
        reason: evRes.reason,
        command: evRes.command,
        replyMessageId: evRes.replyMessageId,
      };
    }
  }

  // 1a-promo-ads. Telegram Ads & Promotion System + Advanced Features
  // Preserve group admin /promote when used inside a group without '|' ad campaign syntax
  const isGroupAdminPromoteTarget =
    parsed.command === 'promote' &&
    isGroupMessageCtx &&
    !parsed.rawArgsText?.includes('|') &&
    !/^https?:\/\//i.test((parsed.args[0] || '').trim());

  if (PROMO_CORE_COMMAND_NAMES.has(parsed.command) && !isGroupAdminPromoteTarget) {
    const adsRes = await handlePromoCoreCommand({
      updateId: params.updateId,
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
    });
    if (adsRes.handled || adsRes.failed) {
      return {
        isCommand: true,
        handled: adsRes.handled,
        failed: adsRes.failed,
        reason: adsRes.reason,
        command: adsRes.command,
        replyMessageId: adsRes.replyMessageId,
      };
    }
  }

  if (PROMO_ADVANCED_COMMAND_NAMES.has(parsed.command)) {
    const advAdsRes = await handlePromoAdvancedCommand({
      updateId: params.updateId,
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
    });
    if (advAdsRes.handled || advAdsRes.failed) {
      return {
        isCommand: true,
        handled: advAdsRes.handled,
        failed: advAdsRes.failed,
        reason: advAdsRes.reason,
        command: advAdsRes.command,
        replyMessageId: advAdsRes.replyMessageId,
      };
    }
  }

  // Smart /done: prioritize active Quiz Creator / Edit draft; otherwise route to Group Promotion Request
  if (parsed.command === 'done') {
    const activeQuizDraft = params.message.from?.id
      ? await getUserDraftSession(String(params.message.from.id), String(params.message.chat.id))
      : null;
    if (activeQuizDraft) {
      const qzDoneRes = await handleAdvancedQuizCommand({
        updateId: params.updateId,
        command: 'done',
        rawArgsText: parsed.rawArgsText || '',
        args: parsed.args,
        message: params.message,
        ensureGroupRegistered: params.ensureGroupRegistered,
      });
      if (qzDoneRes.handled || qzDoneRes.failed) {
        return {
          isCommand: true,
          handled: qzDoneRes.handled,
          failed: qzDoneRes.failed,
          reason: qzDoneRes.reason,
          command: qzDoneRes.command,
          replyMessageId: qzDoneRes.replyMessageId,
        };
      }
    } else {
      const promoDoneRes = await handleAlexaGroupPromotionDoneCommand({
        command: 'done',
        rawArgsText: parsed.rawArgsText || '',
        args: parsed.args,
        message: params.message,
        ensureGroupRegistered: params.ensureGroupRegistered,
      });
      if (promoDoneRes.handled || promoDoneRes.failed) {
        return {
          isCommand: true,
          handled: promoDoneRes.handled,
          failed: promoDoneRes.failed,
          reason: promoDoneRes.reason,
          command: promoDoneRes.command,
        };
      }
    }
  }

  // Alexa Bio Link Protection, Referral Review & Group Promotion Status
  if (
    ALEXA_EXPANSION_COMMAND_NAMES.has(parsed.command) ||
    (parsed.command === 'referral' && (parsed.args[0] || '').toLowerCase() === 'review')
  ) {
    const alexaRes = await handleAlexaExpansionCommand({
      updateId: params.updateId,
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
      ensureGroupRegistered: params.ensureGroupRegistered,
    });
    if (alexaRes.handled || alexaRes.failed) {
      return {
        isCommand: true,
        handled: alexaRes.handled,
        failed: alexaRes.failed,
        reason: alexaRes.reason,
        command: alexaRes.command,
      };
    }
  }

  // Community Pro Interactive Features (/rain, /mysterybox, /boxes, /bounty, /bounties, /claimbounty, /luckynumber, /confess)
  if (COMMUNITY_PRO_COMMAND_NAMES.has(parsed.command)) {
    const cproRes = await handleCommunityProCommand({
      updateId: params.updateId,
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
    });
    if (cproRes.handled || cproRes.failed) {
      return {
        isCommand: true,
        handled: cproRes.handled,
        failed: cproRes.failed,
        reason: cproRes.reason,
        command: cproRes.command,
        replyMessageId: cproRes.replyMessageId,
      };
    }
  }

  // KRISH QuotLy Pro Engine (/q, /qrate, /qrand, /qtop, /qfind, /qsettings, /qs, /qd, /qpos, /lang)
  if (QUOTLY_PRO_COMMAND_NAMES.has(parsed.command)) {
    const qRes = await handleQuotlyProCommand({
      updateId: params.updateId,
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
      ensureGroupRegistered: params.ensureGroupRegistered,
    });
    if (qRes.handled || qRes.failed) {
      return {
        isCommand: true,
        handled: qRes.handled,
        failed: qRes.failed,
        reason: qRes.reason,
        command: qRes.command,
        replyMessageId: qRes.replyMessageId,
      };
    }
  }

  // KRISH 2FA Vault Pro Engine (/2fa, /add2fa, /2faqr, /otp, /2fakeys, /share2fa, /revoke2fa, /2fadel, /set2fapass, /web2fa)
  if (TOTP_VAULT_COMMAND_NAMES.has(parsed.command)) {
    const vaultRes = await handleTotpVaultCommand({
      command: parsed.command,
      argsText: parsed.rawArgsText || '',
      msg: params.message as BroadcastCommandMessage,
    });
    if (vaultRes.handled) {
      return {
        isCommand: true,
        handled: vaultRes.handled,
        failed: false,
        reason: vaultRes.reason,
        command: parsed.command,
        replyMessageId: vaultRes.replyMessageId,
      };
    }
  }

  // KRISH SECURITY PRO Engine (/secsettings, /nightmode, /fsub, /recurring, /banemojiset, etc.)
  if (SECURITY_PRO_COMMAND_NAMES.has(parsed.command)) {
    const secProRes = await handleSecurityProCommand({
      updateId: params.updateId,
      command: parsed.command,
      args: parsed.args,
      rawArgsText: parsed.rawArgsText || '',
      message: params.message as BroadcastCommandMessage,
      ensureGroupRegistered: params.ensureGroupRegistered,
    });
    if (secProRes.handled || secProRes.failed) {
      return {
        isCommand: true,
        handled: secProRes.handled,
        failed: Boolean(secProRes.failed),
        reason: secProRes.reason,
        command: secProRes.command,
        replyMessageId: secProRes.replyMessageId,
      };
    }
  }

  // KRISH Iris Suite (Realm Limits, Bonds, Streaks, Tools, Werewolf, Chomp, Order & Chaos, Ghost, Trapword, Keynes, /pass, /scores & Events)
  if (KRISH_IRIS_SUITE_COMMANDS.has(parsed.command)) {
    const irissRes = await handleKrishIrisSuiteCommand({
      updateId: params.updateId,
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
      ensureGroupRegistered: params.ensureGroupRegistered,
    });
    if (irissRes.handled || irissRes.failed) {
      return {
        isCommand: true,
        handled: irissRes.handled,
        failed: irissRes.failed,
        reason: irissRes.reason,
        command: irissRes.command,
        replyMessageId: irissRes.replyMessageId,
      };
    }
  }

  // Advanced, Basic & Expert Group Management Suite
  if (EXPERT_SUITE_COMMANDS.has(parsed.command)) {
    const expRes = await handleExpertSuiteCommand({
      updateId: params.updateId,
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
      ensureGroupRegistered: params.ensureGroupRegistered,
    });
    if (expRes.handled || expRes.failed) {
      return {
        isCommand: true,
        handled: expRes.handled,
        failed: expRes.failed,
        reason: expRes.reason,
        command: expRes.command,
        replyMessageId: expRes.replyMessageId,
      };
    }
  }

  // Security Guard, Edit Protection, User Stats, Couple & Tag Extensions
  if (GUARD_COUPLE_TAG_COMMANDS.has(parsed.command)) {
    const gctRes = await handleGuardCoupleTagCommand({
      updateId: params.updateId,
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
      ensureGroupRegistered: params.ensureGroupRegistered,
    });
    if (gctRes.handled || gctRes.failed) {
      return {
        isCommand: true,
        handled: gctRes.handled,
        failed: gctRes.failed,
        reason: gctRes.reason,
        command: gctRes.command,
        replyMessageId: gctRes.replyMessageId,
      };
    }
  }

  // Iris-Style Command Expansion Engine
  if (IRIS_EXPANSION_COMMAND_NAMES.has(parsed.command)) {
    const irisRes = await handleIrisExpansionCommand({
      updateId: params.updateId,
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
      ensureGroupRegistered: params.ensureGroupRegistered,
    });
    if (irisRes.handled || irisRes.failed) {
      return {
        isCommand: true,
        handled: irisRes.handled,
        failed: irisRes.failed,
        reason: irisRes.reason,
        command: irisRes.command,
      };
    }
  }

  // 1a-quiz-system. KRISH Advanced Quiz Creator, Runner, Test Series PDF, AI Quiz & Scheduling Engine
  if (
    QUIZ_SYSTEM_ONLY_COMMANDS.has(parsed.command) ||
    parsed.command === 'aiquiz' ||
    parsed.command === 'quiz'
  ) {
    const qzRes = await handleAdvancedQuizCommand({
      updateId: params.updateId,
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
      ensureGroupRegistered: params.ensureGroupRegistered,
    });
    if (qzRes.handled || qzRes.failed) {
      return {
        isCommand: true,
        handled: qzRes.handled,
        failed: qzRes.failed,
        reason: qzRes.reason,
        command: qzRes.command,
        replyMessageId: qzRes.replyMessageId,
      };
    }
  }

  // Smart /cancel during active Quiz Creator or Edit session
  if (parsed.command === 'cancel' && params.message.from?.id) {
    const activeDraft = await getUserDraftSession(params.message.from.id, params.message.chat.id);
    if (activeDraft) {
      const qzCancelRes = await handleAdvancedQuizCommand({
        updateId: params.updateId,
        command: 'cancel',
        rawArgsText: parsed.rawArgsText || '',
        args: parsed.args,
        message: params.message,
        ensureGroupRegistered: params.ensureGroupRegistered,
      });
      if (qzCancelRes.handled || qzCancelRes.failed) {
        return {
          isCommand: true,
          handled: qzCancelRes.handled,
          failed: qzCancelRes.failed,
          reason: qzCancelRes.reason,
          command: qzCancelRes.command,
          replyMessageId: qzCancelRes.replyMessageId,
        };
      }
    }
  }

  // Smart /search: route "/search quiz ..." or matching public quiz searches cleanly, else fall through to Global Search
  if (parsed.command === 'search') {
    const qzSearchRes = await handleAdvancedQuizCommand({
      updateId: params.updateId,
      command: 'search',
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
      ensureGroupRegistered: params.ensureGroupRegistered,
    });
    if (qzSearchRes.handled || qzSearchRes.failed) {
      return {
        isCommand: true,
        handled: qzSearchRes.handled,
        failed: qzSearchRes.failed,
        reason: qzSearchRes.reason,
        command: qzSearchRes.command,
        replyMessageId: qzSearchRes.replyMessageId,
      };
    }
  }

  // Smart /pause, /resume, /stop when an active Quiz Runner session is live in this chat
  if (['pause', 'resume', 'stop'].includes(parsed.command)) {
    const activeQuiz = await getActiveQuizRunnerSession(String(params.message.chat.id));
    if (activeQuiz) {
      const qzCtrlRes = await handleAdvancedQuizCommand({
        updateId: params.updateId,
        command: parsed.command,
        rawArgsText: parsed.rawArgsText || '',
        args: parsed.args,
        message: params.message,
        ensureGroupRegistered: params.ensureGroupRegistered,
      });
      if (qzCtrlRes.handled || qzCtrlRes.failed) {
        return {
          isCommand: true,
          handled: qzCtrlRes.handled,
          failed: qzCtrlRes.failed,
          reason: qzCtrlRes.reason,
          command: qzCtrlRes.command,
          replyMessageId: qzCtrlRes.replyMessageId,
        };
      }
    }
  }

  // 1a-discovery. Phase-5 Command Discovery, Inventory, Live Audit & Export Interface (8 commands)
  if (PHASE5_DISCOVERY_COMMAND_NAMES.has(parsed.command)) {
    const invRes = await handleCommandInventoryCommand({
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
    });
    if (invRes.handled || invRes.failed) {
      return {
        isCommand: true,
        handled: invRes.handled,
        failed: invRes.failed,
        reason: invRes.reason,
        command: invRes.command,
        replyMessageId: invRes.replyMessageId,
      };
    }
  }

  // 1a-extra-active. Activated Party, Reaction GIF, Knowledge, FX/Utility & Ranking Shortcut Commands (47 commands)
  if (EXTRA_ACTIVE_COMMAND_NAMES.has(parsed.command)) {
    const extraRes = await handleExtraActiveCommand({
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
    });
    if (extraRes.handled || extraRes.failed) {
      return {
        isCommand: true,
        handled: extraRes.handled,
        failed: extraRes.failed,
        reason: extraRes.reason,
        command: extraRes.command,
        replyMessageId: extraRes.replyMessageId,
      };
    }
  }

  // 1a-anime-mega. Kawaii Anime Mega Upgrade Suite (27 new real commands)
  if (ANIME_MEGA_COMMAND_NAMES.has(parsed.command)) {
    const animeRes = await handleAnimeMegaCommand({
      updateId: params.updateId,
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
    });
    if (animeRes.handled || animeRes.failed) {
      return {
        isCommand: true,
        handled: animeRes.handled,
        failed: animeRes.failed,
        reason: animeRes.reason,
        command: animeRes.command,
        replyMessageId: animeRes.replyMessageId,
      };
    }
  }

  // 1a-info. Route 15 Advanced AI, Member, User, Group & Growth Info Commands
  // (preserve web UID/email admin lookup via CORE_ADMIN_COMMAND_NAMES for /userinfo <email|uid>)
  const firstUserInfoArg = parsed.args[0]?.trim() || '';
  const isWebAdminUserinfoLookup =
    parsed.command === 'userinfo' &&
    Boolean(firstUserInfoArg) &&
    ((firstUserInfoArg.includes('@') && firstUserInfoArg.includes('.') && !firstUserInfoArg.startsWith('@')) ||
      /^[a-zA-Z0-9]{20,}$/.test(firstUserInfoArg));

  // 1a-visual. Real sharp PNG visual report cards for /rankings, /today, /userinfo, /groupinfo, /compare, /groupcompare
  if (PHOTO_REPORT_COMMAND_NAMES.has(parsed.command) && !isWebAdminUserinfoLookup) {
    const photoRes = await handlePhotoReportCommand({
      updateId: params.updateId,
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
      ensureGroupRegistered: ensureGroupFromChat,
    });
    if (photoRes.handled || photoRes.failed) {
      return {
        isCommand: true,
        handled: photoRes.handled,
        failed: photoRes.failed,
        reason: photoRes.reason,
        command: photoRes.command,
        replyMessageId: photoRes.replyMessageId,
      };
    }
  }

  // 1a-ecosystem. Global Ecosystem Pro Commands (/lang, /guide, /dailydrop, /mywrapped, /myanalysis)
  if (ECOSYSTEM_PRO_COMMAND_NAMES.has(parsed.command)) {
    const ecoRes = await handleEcosystemBotCommand({
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
      ensureGroupRegistered: ensureGroupFromChat,
    });
    if (ecoRes.handled || ecoRes.failed) {
      return {
        isCommand: true,
        handled: ecoRes.handled,
        failed: ecoRes.failed,
        reason: ecoRes.reason,
        command: ecoRes.command,
        replyMessageId: ecoRes.replyMessageId,
      };
    }
  }

  // 1a-arena. Ultimate Arena, Wrapped (1080x1920), Directory, Missions, Streaks, AI Recaps/Insights, Studio, Explorer & Passes
  if (ARENA_ANALYTICS_COMMAND_NAMES.has(parsed.command)) {
    const aaRes = await handleArenaAnalyticsCommand({
      updateId: params.updateId,
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
      ensureGroupRegistered: ensureGroupFromChat,
    });
    if (aaRes.handled || aaRes.failed) {
      return {
        isCommand: true,
        handled: aaRes.handled,
        failed: aaRes.failed,
        reason: aaRes.reason,
        command: aaRes.command,
        replyMessageId: aaRes.replyMessageId,
      };
    }
  }

  if (ADV_INFO_COMMAND_NAMES.has(parsed.command) && !isWebAdminUserinfoLookup) {
    const advRes = await handleAdvancedInfoCommand({
      updateId: params.updateId,
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
      ensureGroupRegistered: params.ensureGroupRegistered,
    });
    return {
      isCommand: true,
      handled: advRes.handled,
      failed: advRes.failed,
      reason: advRes.reason,
      command: advRes.command,
      replyMessageId: advRes.replyMessageId,
    };
  }

  // 1a-explorer. Complete 10-Category Explorer, /help, /commands, /owner, /ownerinfo, /updates, /support, /statistics, /competition, /music, /keyboard, /setlinks
  if (EXPLORER_AND_COMMUNITY_COMMANDS.has(parsed.command)) {
    const expCommRes = await handleExplorerAndCommunityCommand({
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
      botUsername,
    });
    return {
      isCommand: true,
      handled: expCommRes.handled,
      failed: expCommRes.failed,
      reason: expCommRes.reason,
      command: expCommRes.command,
      replyMessageId: expCommRes.replyMessageId,
    };
  }

  // 1b. Route strictly protected Core Administrator & Owner commands
  if (CORE_ADMIN_COMMAND_NAMES.has(parsed.command)) {
    const res = await handleTelegramAdminCommand({
      updateId: params.updateId,
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
    });
    if (res.handled || res.failed) {
      return {
        isCommand: true,
        handled: res.handled,
        failed: res.failed,
        reason: res.reason,
        command: res.command,
        replyMessageId: res.replyMessageId,
      };
    }
  }

  // 1b-nsfw. NSFW / Sticker Guard (/nsfw or /sticker on|off|status|action|scan|stickers|photos|videos|gifs)
  if (
    NSFW_GUARD_COMMANDS.has(parsed.command) ||
    (parsed.command === 'sticker' &&
      isStickerGuardSubcommand(parsed.rawArgsText || '', params.message as BroadcastCommandMessage))
  ) {
    const nsfwRes = await handleNsfwGuardCommand({
      command: parsed.command,
      args: parsed.args,
      rawArgsText: parsed.rawArgsText || '',
      message: params.message as BroadcastCommandMessage,
      ensureGroupRegistered: params.ensureGroupRegistered,
    });
    if (nsfwRes.handled || nsfwRes.failed) {
      return {
        isCommand: true,
        handled: nsfwRes.handled,
        failed: nsfwRes.failed,
        reason: nsfwRes.reason || 'nsfw_guard',
        command: nsfwRes.command,
        replyMessageId: nsfwRes.replyMessageId,
      };
    }
  }

  // 1b-smg. SangMata Name & Username History (/sg, /sangmata, /namehistory)
  if (SANGMATA_COMMANDS.has(parsed.command)) {
    const smgRes = await handleSangmataCommand({
      command: parsed.command,
      args: parsed.args,
      message: params.message as BroadcastCommandMessage,
    });
    if (smgRes.handled || smgRes.failed) {
      return {
        isCommand: true,
        handled: smgRes.handled,
        failed: smgRes.failed,
        reason: smgRes.reason,
        command: smgRes.command,
        replyMessageId: smgRes.replyMessageId,
      };
    }
  }

  // 1b-arx. Real Auto-Reaction Engine (/autoreact, /react)
  if (AUTO_REACTION_COMMANDS.has(parsed.command)) {
    const arxRes = await handleAutoReactionCommand({
      command: parsed.command,
      args: parsed.args,
      message: params.message as BroadcastCommandMessage,
    });
    if (arxRes.handled || arxRes.failed) {
      return {
        isCommand: true,
        handled: arxRes.handled,
        failed: arxRes.failed,
        reason: arxRes.reason,
        command: arxRes.command,
        replyMessageId: arxRes.replyMessageId,
      };
    }
  }

  // 1b-snp. Snipe, EditSnipe & Live Anime Search (/snipe, /editsnipe, /anime)
  if (SNIPE_ANIME_COMMANDS.has(parsed.command)) {
    const snpRes = await handleSnipeAnimeCommand({
      command: parsed.command,
      args: parsed.args,
      rawArgsText: parsed.rawArgsText || '',
      message: params.message as BroadcastCommandMessage,
    });
    if (snpRes.handled || snpRes.failed) {
      return {
        isCommand: true,
        handled: snpRes.handled,
        failed: snpRes.failed,
        reason: snpRes.reason,
        command: snpRes.command,
        replyMessageId: snpRes.replyMessageId,
      };
    }
  }

  // 1b-cfun. Starboard, Group Counting & Versus Polls (/star, /starboard, /counting, /vs, /versus)
  if (COMMUNITY_FUN_COMMANDS.has(parsed.command)) {
    const cfunRes = await handleCommunityFunCommand({
      command: parsed.command,
      args: parsed.args,
      rawArgsText: parsed.rawArgsText || '',
      message: params.message as BroadcastCommandMessage,
    });
    if (cfunRes.handled || cfunRes.failed) {
      return {
        isCommand: true,
        handled: cfunRes.handled,
        failed: cfunRes.failed,
        reason: cfunRes.reason,
        command: cfunRes.command,
        replyMessageId: cfunRes.replyMessageId,
      };
    }
  }

  // 1b-disc. Live Manga, Character & GitHub Search (/manga, /character, /github)
  if (LIVE_DISCOVERY_COMMANDS.has(parsed.command)) {
    const discRes = await handleLiveDiscoveryCommand({
      command: parsed.command,
      args: parsed.args,
      rawArgsText: parsed.rawArgsText || '',
      message: params.message as BroadcastCommandMessage,
    });
    if (discRes.handled || discRes.failed) {
      return {
        isCommand: true,
        handled: discRes.handled,
        failed: discRes.failed,
        reason: discRes.reason,
        command: discRes.command,
        replyMessageId: discRes.replyMessageId,
      };
    }
  }

  // 1b-rankpro. Ranking System Upgrades (/rankboost, /tier, /tiers, /rankpulse, /givepoints, /takepoints, /rankduel, /ranksetup)
  if (RANKING_PRO_UPGRADE_COMMANDS.has(parsed.command)) {
    const rproRes = await handleRankingProUpgradeCommand({
      command: parsed.command,
      args: parsed.args,
      rawArgsText: parsed.rawArgsText || '',
      message: params.message as BroadcastCommandMessage,
    });
    if (rproRes.handled || rproRes.failed) {
      return {
        isCommand: true,
        handled: rproRes.handled,
        failed: rproRes.failed,
        reason: rproRes.reason,
        command: rproRes.command,
        replyMessageId: rproRes.replyMessageId,
      };
    }
  }

  // 1c. Route Admin Real Emoji, Sticker & Animation commands (preserving /sticker photo-to-sticker intent)
  if (
    EMOJI_ADMIN_COMMAND_NAMES.has(parsed.command) &&
    !(
      parsed.command === 'sticker' &&
      isStickerPhotoConversionIntent(params.message, parsed.rawArgsText || '')
    )
  ) {
    const emjRes = await handleEmojiSystemCommand({
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
    });
    if (emjRes.handled || emjRes.failed) {
      return {
        isCommand: true,
        handled: emjRes.handled,
        failed: emjRes.failed,
        reason: emjRes.reason,
        command: emjRes.command,
        replyMessageId: emjRes.replyMessageId,
      };
    }
  }

  // 2. Route Broadcast & Core Destination commands (17)
  if (BROADCAST_COMMAND_NAMES.has(parsed.command)) {
    const res = await handleAdminBroadcastCommand({
      updateId: params.updateId,
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
    });
    return {
      isCommand: true,
      handled: res.handled,
      failed: res.failed,
      reason: res.reason,
      command: res.command,
      replyMessageId: res.replyMessageId,
    };
  }

  // 2b. Route Extended Broadcast commands (6: /ucast, /acast, /broadcastlogs, /broadcastreport, /schedulebroadcast, /broadcastqueue)
  if (EXTENDED_BROADCAST_COMMAND_NAMES.has(parsed.command)) {
    const res = await handleExtendedBroadcastCommand({
      updateId: params.updateId,
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
    });
    return {
      isCommand: true,
      handled: res.handled,
      failed: res.failed,
      reason: res.reason,
      command: res.command,
      replyMessageId: res.replyMessageId,
    };
  }

  // 3. Route Multi-Bot Clone Manager commands (12)
  if (CLONE_BOT_COMMAND_NAMES.has(parsed.command)) {
    const res = await handleCloneBotCommand({
      updateId: params.updateId,
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
    });
    return {
      isCommand: true,
      handled: res.handled,
      failed: res.failed,
      reason: res.reason,
      command: res.command,
      replyMessageId: res.replyMessageId,
    };
  }

  // 3a. Smart /stop routing:
  // - /stop <keyword> in a group (when no active tag session) removes a custom /filter entry
  // - /stop (no args) in private or active AI chat stops Krish AI Chat Mode, else falls through to Tag-All / Quiz
  if (parsed.command === 'stop') {
    const isPrivateStop = params.message.chat.type === 'private';
    let routeStopToKrishChat = isPrivateStop;
    if (!isPrivateStop && params.message.from?.id) {
      if (parsed.args.length > 0) {
        const [activeTag] = await db
          .select({ id: tagTasks.id })
          .from(tagTasks)
          .where(
            and(
              eq(tagTasks.telegramChatId, String(params.message.chat.id)),
              inArray(tagTasks.status, ['running', 'paused'])
            )
          )
          .limit(1);
        if (!activeTag) {
          const group = await params.ensureGroupRegistered(String(params.message.chat.id));
          if (group) {
            const perm = await canManageGroupSettings({
              chatId: params.message.chat.id,
              userId: params.message.from.id,
              username: params.message.from.username,
              senderChatId: params.message.sender_chat?.id,
            });
            if (!perm.allowed) {
              await sendTelegramMessage({
                chatId: params.message.chat.id,
                replyToMessageId: params.message.message_id,
                parseMode: 'HTML',
                text: [
                  `╭━━━〔 ✧ <b>FILTER PERMISSION</b> ✧ 〕━━━╮`,
                  `│`,
                  `│ 🔒 Only <b>Group Admins</b> can delete filters with <code>/stop &lt;keyword&gt;</code>.`,
                  `│`,
                  `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━╯`,
                  `୨୧ ♡ ✧ ꒰ Admin Protection ꒱ ʚɞ`,
                ].join('\n'),
              });
              return { isCommand: true, handled: true, reason: 'stop_filter_permission_denied', command: 'stop' };
            }
            const keyword = parsed.args.join(' ').trim().toLowerCase().replace(/^["']|["']$/g, '').slice(0, 64);
            const [existingFilter] = await db
              .select()
              .from(groupFilters)
              .where(and(eq(groupFilters.groupId, group.id), eq(groupFilters.keyword, keyword)))
              .limit(1);
            if (existingFilter) {
              await db
                .delete(groupFilters)
                .where(and(eq(groupFilters.groupId, group.id), eq(groupFilters.keyword, keyword)));
              invalidateGroupFiltersCache(group.id);
              await logModerationAction({
                groupId: group.id,
                telegramChatId: String(params.message.chat.id),
                action: 'filter_remove',
                actorTelegramId: String(params.message.from.id),
                actorName: params.message.from.first_name || 'Admin',
                reason: `Removed auto-filter "${keyword}" via /stop`,
              });
              await sendTelegramMessage({
                chatId: params.message.chat.id,
                replyToMessageId: params.message.message_id,
                parseMode: 'HTML',
                text: [
                  `╭━━━〔 ✧ <b>FILTER REMOVED</b> ✧ 〕━━━╮`,
                  `│`,
                  `│ 🗑️ <b>Keyword:</b> <code>${escapeHtml(keyword)}</code>`,
                  `│ 🏷️ <b>Group:</b> ${escapeHtml(group.title)}`,
                  `│ ✨ Status: Removed from Auto-Filters`,
                  `│`,
                  `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━╯`,
                  `୨୧ ♡ ✧ ꒰ Auto Filter System ꒱ ʚɞ`,
                ].join('\n'),
              });
              return { isCommand: true, handled: true, reason: 'stop_filter_removed', command: 'stop' };
            }
            await sendTelegramMessage({
              chatId: params.message.chat.id,
              replyToMessageId: params.message.message_id,
              parseMode: 'HTML',
              text: [
                `╭━━━〔 ✧ <b>FILTER NOT FOUND</b> ✧ 〕━━━╮`,
                `│`,
                `│ 🔍 No active filter found for <code>${escapeHtml(keyword)}</code>.`,
                `│ 📋 Use <code>/filters</code> to view all saved filters or <code>/stopall</code> to clear all.`,
                `│`,
                `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━╯`,
                `୨୧ ♡ ✧ ꒰ Auto Filter System ꒱ ʚɞ`,
              ].join('\n'),
            });
            return { isCommand: true, handled: true, reason: 'stop_filter_not_found', command: 'stop' };
          }
        }
      }
      const botId = activeBotCtx?.isClone ? activeBotCtx.botId : null;
      routeStopToKrishChat = await isKrishChatModeActive(
        botId,
        params.message.chat.id,
        params.message.from.id,
        true
      );
    }
    if (routeStopToKrishChat) {
      const res = await handleAiChatCommand({
        updateId: params.updateId,
        command: parsed.command,
        rawArgsText: parsed.rawArgsText || '',
        args: parsed.args,
        message: params.message,
      });
      return {
        isCommand: true,
        handled: res.handled,
        failed: res.failed,
        reason: res.reason,
        command: res.command,
        replyMessageId: res.replyMessageId,
      };
    }
  }


  // 3b-ai. Route AI Chatbot & Persona commands (/ai, /ask, /clearai, /aichat, /setpersona; /stop handled cleanly by 3a above)
  if (parsed.command !== 'stop' && AI_CHAT_COMMAND_NAMES.has(parsed.command)) {
    const res = await handleAiChatCommand({
      updateId: params.updateId,
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
    });
    return {
      isCommand: true,
      handled: res.handled,
      failed: res.failed,
      reason: res.reason,
      command: res.command,
      replyMessageId: res.replyMessageId,
    };
  }

  // 3b-growth. Route Add-to-Group & Growth Center commands (/invite, /growthstats)
  if (GROWTH_COMMAND_NAMES.has(parsed.command)) {
    const res = await handleGrowthBotCommand({
      updateId: params.updateId,
      command: parsed.command,
      args: parsed.args,
      message: params.message,
    });
    return {
      isCommand: true,
      handled: res.handled,
      failed: res.failed,
      reason: res.reason,
      command: res.command,
      replyMessageId: res.replyMessageId,
    };
  }

  // 3c-free. Route ALL FREE Permission commands (/free <target>, /unfree, /freelist — strict Group Admin security)
  // Bare `/free` (no target/reply), `/free plan`, or DM `/free` falls through to Free Plan Details
  const isBareFreePlanQuery =
    parsed.command === 'free' &&
    (!isGroupMessageCtx ||
      parsed.args[0]?.toLowerCase() === 'plan' ||
      (parsed.args.length === 0 && !params.message.reply_to_message));
  if (FREE_COMMAND_NAMES.has(parsed.command) && !isBareFreePlanQuery) {
    const freeRes = await handleFreePermissionCommand({
      updateId: params.updateId,
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
      ensureGroupRegistered: params.ensureGroupRegistered,
    });
    return {
      isCommand: true,
      handled: freeRes.handled,
      failed: freeRes.failed,
      reason: freeRes.reason,
      command: freeRes.command,
      replyMessageId: freeRes.replyMessageId,
    };
  }

  // 3c-member-access. Route Selected-Member All-System Unlimited & Per-Command Allowlist commands
  if (MEMBER_ACCESS_CONTROL_COMMAND_NAMES.has(parsed.command)) {
    const macRes = await handleMemberAccessControlCommand({
      updateId: params.updateId,
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
      ensureGroupRegistered: params.ensureGroupRegistered,
    });
    return {
      isCommand: true,
      handled: macRes.handled,
      failed: macRes.failed,
      reason: macRes.reason,
      command: macRes.command,
      replyMessageId: macRes.replyMessageId,
    };
  }

  // Smart /create routing: Whisper uses @user | numeric_user_id | reply_to_message; Quiz uses title/no-target
  if (parsed.command === 'create') {
    const firstTok = (parsed.args[0] || '').trim();
    const looksLikeWhisperTarget =
      firstTok.startsWith('@') ||
      /^\d{5,}$/.test(firstTok) ||
      Boolean(params.message.reply_to_message);
    if (!looksLikeWhisperTarget) {
      const qzCreateRes = await handleAdvancedQuizCommand({
        updateId: params.updateId,
        command: 'create',
        rawArgsText: parsed.rawArgsText || '',
        args: parsed.args,
        message: params.message,
        ensureGroupRegistered: params.ensureGroupRegistered,
      });
      if (qzCreateRes.handled || qzCreateRes.failed) {
        return {
          isCommand: true,
          handled: qzCreateRes.handled,
          failed: qzCreateRes.failed,
          reason: qzCreateRes.reason,
          command: qzCreateRes.command,
          replyMessageId: qzCreateRes.replyMessageId,
        };
      }
    }
  }

  // 3c-whisper-pro. Route Advanced Member Management, Whisper System & Forum Topic commands
  if (WHISPER_PRO_COMMAND_NAMES.has(parsed.command)) {
    const wpRes = await handleWhisperProCommand({
      updateId: params.updateId,
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
      ensureGroupRegistered: params.ensureGroupRegistered,
    });
    return {
      isCommand: true,
      handled: wpRes.handled,
      failed: wpRes.failed,
      reason: wpRes.reason,
      command: wpRes.command,
      replyMessageId: wpRes.replyMessageId,
    };
  }

  // 3c-picfilter. Zero-collision /filter resolver:
  // Only route /filter to PIC WORK BOT when there is image context AND the args match photo-filter intent
  // (private chat with 0 args, or 1 arg matching a known PicWork filter preset).
  // Group keyword commands like `/filter <word> <reply>`, `/filter del <word>`, or `/filter <custom-word>`
  // always go to group keyword filter management even when replying to a photo/sticker.
  if (parsed.command === 'filter') {
    const reply = params.message.reply_to_message as
      | { photo?: unknown[]; sticker?: { is_animated?: boolean; is_video?: boolean }; document?: { mime_type?: string } }
      | undefined;
    const msgAny = params.message as { photo?: unknown[]; document?: { mime_type?: string } };
    const hasImageContext = Boolean(
      (msgAny.photo && msgAny.photo.length > 0) ||
        msgAny.document?.mime_type?.startsWith('image/') ||
        (reply?.photo && reply.photo.length > 0) ||
        (reply?.sticker && !reply.sticker.is_animated && !reply.sticker.is_video) ||
        reply?.document?.mime_type?.startsWith('image/')
    );
    const isGroupChat =
      params.message.chat.type === 'group' || params.message.chat.type === 'supergroup';
    const firstFilterArg = (parsed.args[0] || '').trim().toLowerCase();
    const picWorkFilterPresets = new Set([
      'none',
      'royal_gold',
      'neon_purple',
      'cyber_blue',
      'noir',
      'vivid',
      'warm_sunset',
      'vintage',
      'cool_ice',
    ]);
    const isPicWorkFilterIntent =
      hasImageContext &&
      parsed.args.length <= 1 &&
      !['del', 'delete', 'remove'].includes(firstFilterArg) &&
      (parsed.args.length === 0 ? !isGroupChat : picWorkFilterPresets.has(firstFilterArg));
    if (isPicWorkFilterIntent) {
      const picRes = await handlePicWorkBotCommand({
        updateId: params.updateId,
        command: 'filter',
        rawArgsText: parsed.rawArgsText || '',
        args: parsed.args,
        message: params.message,
      });
      return {
        isCommand: true,
        handled: picRes.handled,
        failed: picRes.failed,
        reason: picRes.reason,
        command: picRes.command,
        replyMessageId: picRes.replyMessageId,
      };
    }
  }

  // Smart /info <Quiz_ID> routing before group /info
  if (parsed.command === 'info' && /^#?(?:qz_)?\d{1,7}$/i.test((parsed.args[0] || '').trim())) {
    const qzInfoRes = await handleAdvancedQuizCommand({
      updateId: params.updateId,
      command: 'info',
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
      ensureGroupRegistered: params.ensureGroupRegistered,
    });
    if (qzInfoRes.handled || qzInfoRes.failed) {
      return {
        isCommand: true,
        handled: qzInfoRes.handled,
        failed: qzInfoRes.failed,
        reason: qzInfoRes.reason,
        command: qzInfoRes.command,
        replyMessageId: qzInfoRes.replyMessageId,
      };
    }
  }

  // 3c. Route Upgraded Admin & Group Management commands (15: /admins, /promote, /demote, /adminhelp, /kick, /ban, /unban, /resetwarn, /purge, /pin, /unpin, /antilink, /filter, /filters, /info)
  if (GROUP_MGMT_UPGRADE_COMMAND_NAMES.has(parsed.command)) {
    const res = await handleGroupManagementUpgradeCommand({
      updateId: params.updateId,
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
      ensureGroupRegistered: params.ensureGroupRegistered,
    });
    return {
      isCommand: true,
      handled: res.handled,
      failed: res.failed,
      reason: res.reason,
      command: res.command,
      replyMessageId: res.replyMessageId,
    };
  }

  // 3d. Route Extended v3.1 All-in-One commands (38: Basic, Ranking, Group Moderation, Channels, Rewards, Reports, Updates)
  if (EXTENDED_COMMAND_NAMES.has(parsed.command)) {
    const res = await handleExtendedBotCommand({
      updateId: params.updateId,
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
      ensureGroupRegistered: params.ensureGroupRegistered,
    });
    return {
      isCommand: true,
      handled: res.handled,
      failed: res.failed,
      reason: res.reason,
      command: res.command,
      replyMessageId: res.replyMessageId,
    };
  }



  // 3d3. Route Owner Group Removal System Commands
  if (
    [
      'ownerpanel',
      'groupremove',
      'groupblock',
      'groupunblock',
      'groupremoved',
      'boardrestore',
      'groupaudit',
    ].includes(parsed.command)
  ) {
    const oRes = await handleOwnerRemovalCommand({
      command: parsed.command,
      args: parsed.args,
      chat: params.message.chat,
      from: params.message.from,
      messageId: params.message.message_id,
    });
    return {
      isCommand: true,
      handled: oRes.handled,
      reason: oRes.reason,
      command: parsed.command,
    };
  }

  // 3d4. Route 11 KRISH GROUP RANKING PRO Commands (/rankings, /topgame, /topusers, /topgroups, /profile, /mygifts, /mytop, /groupstats, /hangman, /stophangman, /settings)
  if (PRO_COMMAND_NAMES.has(parsed.command)) {
    const proRes = await handleProBotCommand({
      updateId: params.updateId,
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
      ensureGroupRegistered: params.ensureGroupRegistered,
    });
    return {
      isCommand: true,
      handled: proRes.handled,
      failed: proRes.failed,
      reason: proRes.reason,
      command: proRes.command,
      replyMessageId: proRes.replyMessageId,
    };
  }

  if (PET_GARDEN_COMMAND_NAMES.has(parsed.command)) {
    const petRes = await handlePetGardenCommand({
      updateId: params.updateId,
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
    });
    if (petRes.handled || petRes.failed) {
      return {
        isCommand: true,
        handled: petRes.handled,
        failed: petRes.failed,
        reason: petRes.reason,
        command: petRes.command,
        replyMessageId: petRes.replyMessageId,
      };
    }
  }

  // 3d5. Route Ultimate v5.0 Playable Games (20), Economy/Social/Growth (64), and AI/Security/Events/Owner/Clean/Support (61)
  // Zero overlap with any existing commands — all old commands remain 100% unchanged!
  if (WORD_GAMES_COMMAND_NAMES.has(parsed.command)) {
    const wordRes = await handleWordGamesCommand({
      updateId: params.updateId,
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
    });
    if (wordRes.handled || wordRes.failed) {
      return {
        isCommand: true,
        handled: wordRes.handled,
        failed: wordRes.failed,
        reason: wordRes.reason || `word_game:${wordRes.command}`,
        command: wordRes.command,
      };
    }
  }

  if (USER_INFO_SYSTEM_COMMANDS.has(parsed.command)) {
    const infoRes = await handleUserInfoCommand({
      updateId: params.updateId,
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
    });
    return {
      isCommand: true,
      handled: infoRes.handled,
      reason: infoRes.reason || `user_info:${infoRes.command}`,
      command: infoRes.command,
    };
  }

  if (CRICKET_COMMAND_NAMES.has(parsed.command)) {
    const cricketRes = await handleCricketCommand({
      updateId: params.updateId,
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
    });
    return {
      isCommand: true,
      handled: cricketRes.handled,
      reason: cricketRes.reason || `cricket:${cricketRes.command}`,
      command: cricketRes.command,
    };
  }

  if (ULTIMATE_GAME_COMMAND_NAMES.has(parsed.command)) {
    const gameRes = await handleUltimateGameCommand({
      updateId: params.updateId,
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
      ensureGroupRegistered: params.ensureGroupRegistered,
    });
    return {
      isCommand: true,
      handled: gameRes.handled,
      failed: gameRes.failed,
      reason: gameRes.reason || `ultimate_game:${gameRes.command}`,
      command: gameRes.command,
      replyMessageId: gameRes.replyMessageId,
    };
  }

  if (ECONOMY_REPAIR_COMMAND_NAMES.has(parsed.command)) {
    const repairRes = await handleEconomyRepairCommand({
      updateId: params.updateId,
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
    });
    return {
      isCommand: true,
      handled: repairRes.handled,
      failed: repairRes.failed,
      reason: repairRes.reason || `economy_repair:${repairRes.command}`,
      command: repairRes.command,
      replyMessageId: repairRes.replyMessageId,
    };
  }

  if (ECONOMY_COMBAT_COMMAND_NAMES.has(parsed.command)) {
    const ecRes = await handleEconomyCombatCommand({
      updateId: params.updateId,
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
    });
    return {
      isCommand: true,
      handled: ecRes.handled,
      failed: ecRes.failed,
      reason: ecRes.reason || `economy_combat:${ecRes.command}`,
      command: ecRes.command,
      replyMessageId: ecRes.replyMessageId,
    };
  }

  if (ULTIMATE_GAMING_ECONOMY_COMMANDS.has(parsed.command)) {
    const gamingRes = await handleUltimateGamingEconomyCommand({
      updateId: params.updateId,
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
    });
    return {
      isCommand: true,
      handled: gamingRes.handled,
      failed: gamingRes.failed,
      reason: gamingRes.reason || `gaming_economy:${gamingRes.command}`,
      command: gamingRes.command,
    };
  }

  if (ULTIMATE_ECONOMY_COMMAND_NAMES.has(parsed.command)) {
    const econRes = await handleUltimateEconomyCommand({
      updateId: params.updateId,
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
      ensureGroupRegistered: params.ensureGroupRegistered,
    });
    return {
      isCommand: true,
      handled: econRes.handled,
      failed: econRes.failed,
      reason: econRes.reason || `ultimate_economy:${econRes.command}`,
      command: econRes.command,
      replyMessageId: econRes.replyMessageId,
    };
  }

  // Zero-collision /code resolver: if args are plain text or replying to text (not an AI coding prompt), format monospace code block; else route to AI suite
  if (parsed.command === 'code') {
    const raw = (parsed.rawArgsText || '').trim().toLowerCase();
    const looksLikeAiPrompt = /^(write|create|build|generate|explain|fix|debug|refactor|convert|python|javascript|typescript|java|c\+\+|html|css|sql|how|make)\b/.test(
      raw
    );
    if (!looksLikeAiPrompt) {
      const msgToolRes = await handleMessageToolCommand({
        command: 'code',
        args: parsed.args,
        rawArgsText: parsed.rawArgsText || '',
        chat: params.message.chat,
        from: params.message.from || { id: 0 },
        messageId: params.message.message_id,
        replyToMessage: params.message.reply_to_message,
        isGroup: params.message.chat.type === 'group' || params.message.chat.type === 'supergroup',
        ensureGroupRegistered: (cid) => params.ensureGroupRegistered(cid),
      });
      if (msgToolRes.handled) {
        return {
          isCommand: true,
          handled: true,
          reason: msgToolRes.reason,
          command: msgToolRes.command,
          replyMessageId: msgToolRes.replyMessageId,
        };
      }
    }
  }

  // Smart /schedule <Quiz_ID> <HH:MM> routing before general /schedule <delay> <text>
  if (
    parsed.command === 'schedule' &&
    parsed.args.length >= 2 &&
    /^\d+$/.test((parsed.args[0] || '').replace(/^#|^qz_/i, '')) &&
    /^\d{1,2}:\d{2}$/.test((parsed.args[1] || '').trim())
  ) {
    const qzSchedRes = await handleAdvancedQuizCommand({
      updateId: params.updateId,
      command: 'schedule',
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
      ensureGroupRegistered: params.ensureGroupRegistered,
    });
    if (qzSchedRes.handled || qzSchedRes.failed) {
      return {
        isCommand: true,
        handled: qzSchedRes.handled,
        failed: qzSchedRes.failed,
        reason: qzSchedRes.reason,
        command: qzSchedRes.command,
        replyMessageId: qzSchedRes.replyMessageId,
      };
    }
  }

  if (ULTIMATE_SUITE_COMMAND_NAMES.has(parsed.command)) {
    const suiteRes = await handleUltimateSuiteCommand({
      updateId: params.updateId,
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
      ensureGroupRegistered: params.ensureGroupRegistered,
    });
    return {
      isCommand: true,
      handled: suiteRes.handled,
      failed: suiteRes.failed,
      reason: suiteRes.reason || `ultimate_suite:${suiteRes.command}`,
      command: suiteRes.command,
      replyMessageId: suiteRes.replyMessageId,
    };
  }

  if (ADVANCED_PROTECTION_COMMANDS.has(parsed.command)) {
    const protRes = await handleAdvancedProtectionCommand({
      updateId: params.updateId,
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
      ensureGroupRegistered: params.ensureGroupRegistered,
    });
    if (protRes.handled || protRes.failed) {
      return {
        isCommand: true,
        handled: protRes.handled,
        failed: protRes.failed,
        reason: protRes.reason,
        command: protRes.command,
        replyMessageId: protRes.replyMessageId,
      };
    }
  }

  if (GROUP_CONTROL_COMMAND_NAMES.has(parsed.command)) {
    const ctrlRes = await handleGroupControlCommand({
      updateId: params.updateId,
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
      ensureGroupRegistered: params.ensureGroupRegistered,
    });
    return {
      isCommand: true,
      handled: ctrlRes.handled,
      failed: ctrlRes.failed,
      reason: ctrlRes.reason || `group_control:${ctrlRes.command}`,
      command: ctrlRes.command,
      replyMessageId: ctrlRes.replyMessageId,
    };
  }

  // 3d6. Route Music VC, Video Center, Sticker Kang, Utility Calc, Telegram Stars, and Auto-Delete commands
  const isGroupCtx = params.message.chat.type === 'group' || params.message.chat.type === 'supergroup';
  const sendModularReply = async (res: {
    replyText?: string;
    alreadySentMessageId?: number;
    replyMarkup?: Record<string, unknown>;
  }) => {
    let replyMsgId = res.alreadySentMessageId;
    let sentOk = Boolean(replyMsgId);
    let permanentTelegramError = false;
    let sendErrorReason: string | null = null;
    if (!replyMsgId) {
      const safeModularReply =
        (res.replyText || '').trim() ||
        formatBotCard({
          theme: 'help',
          title: `COMMAND /${parsed.command.toUpperCase()}`,
          statusBadge: 'COMPLETED',
          lines: [
            `Command <code>/${parsed.command}</code> finished executing.`,
            'Use <code>/help</code> or <code>/commandlist</code> for full usage details.',
          ],
        });
      const sent = await sendTelegramMessage({
        chatId: params.message.chat.id,
        text: safeModularReply,
        parseMode: 'HTML',
        replyToMessageId: isGroupCtx ? params.message.message_id : undefined,
        replyMarkup: res.replyMarkup,
      });
      sentOk = sent.ok;
      replyMsgId = sent.ok ? sent.messageId : undefined;
      if (!sent.ok) {
        permanentTelegramError =
          Boolean(sent.chatInaccessible) || sent.errorCode === 403 || sent.errorCode === 400;
        sendErrorReason = sent.chatInaccessible
          ? 'chat_inaccessible'
          : `telegram_send_failed:${sent.errorCode ?? 'unknown'}`;
        if (!activeBotCtx?.dryRunCapture) {
          await writeAuditLog({
            action: 'telegram_command_reply_failed',
            targetType: 'telegram_update',
            targetId: getScopedUpdateDedupId(params.updateId),
            status: sent.chatInaccessible ? 'rejected' : 'error',
            details: {
              botId: activeBotCtx?.botId ?? null,
              command: parsed.command,
              chatId: String(params.message.chat.id),
              errorCode: sent.errorCode ?? null,
              error: sent.error,
            },
          }).catch(() => {});
        }
      }
    }
    if (isGroupCtx) {
      if (replyMsgId && res.replyText) {
        const grp = await params.ensureGroupRegistered(String(params.message.chat.id)).catch(() => null);
        await recordRetainedMessage({
          groupId: grp?.id ?? null,
          telegramChatId: String(params.message.chat.id),
          telegramMessageId: replyMsgId,
          sentByBot: true,
          senderIsAdmin: true,
          senderName: 'KRISH GROUP RANKING PRO',
          messageType: 'text',
          textContent: res.replyText.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
        });
      }
      const activeBotId = activeBotCtx?.isClone ? activeBotCtx.botId : null;
      await enqueueAutoDeleteByChatId({
        telegramChatId: params.message.chat.id,
        telegramMessageId: params.message.message_id,
        kind: 'command',
        botId: activeBotId,
      });
      if (replyMsgId) {
        await enqueueAutoDeleteByChatId({
          telegramChatId: params.message.chat.id,
          telegramMessageId: replyMsgId,
          kind: 'bot_reply',
          botId: activeBotId,
        });
      }
    }
    return {
      isCommand: true,
      handled: sentOk,
      failed: !sentOk && !permanentTelegramError,
      reason: sentOk ? `command_replied:${parsed.command}` : sendErrorReason || `telegram_send_failed:${parsed.command}`,
      command: parsed.command,
      replyMessageId: replyMsgId,
    };
  };

  // 3d6. Route Video Center, Sticker Kang, Utility Calc, Telegram Stars, and Auto-Delete commands
  if (parsed.command === 'remove') {
    const qzRemRes = await handleAdvancedQuizCommand({
      updateId: params.updateId,
      command: 'remove',
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
      ensureGroupRegistered: params.ensureGroupRegistered,
    });
    if (qzRemRes.handled || qzRemRes.failed) {
      return {
        isCommand: true,
        handled: qzRemRes.handled,
        failed: qzRemRes.failed,
        reason: qzRemRes.reason,
        command: qzRemRes.command,
        replyMessageId: qzRemRes.replyMessageId,
      };
    }
  }

  if (VIDEO_COMMAND_NAMES.has(parsed.command)) {
    const videoRes = await handleVideoBotCommand({
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
      ensureGroupRegistered: params.ensureGroupRegistered,
    });
    return await sendModularReply(videoRes);
  }

  if (STICKER_COMMAND_NAMES.has(parsed.command)) {
    const stickerRes = await handleStickerBotCommand({
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
    });
    return await sendModularReply(stickerRes);
  }

  if (PIC_WORK_COMMAND_NAMES.has(parsed.command)) {
    const picRes = await handlePicWorkBotCommand({
      updateId: params.updateId,
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
    });
    return {
      isCommand: true,
      handled: picRes.handled,
      failed: picRes.failed,
      reason: picRes.reason,
      command: picRes.command,
      replyMessageId: picRes.replyMessageId,
    };
  }

  if (PHOTO_STUDIO_COMMAND_NAMES.has(parsed.command)) {
    const psRes = await handlePhotoStudioCommand({
      updateId: params.updateId,
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
      ensureGroupRegistered: params.ensureGroupRegistered,
    });
    return {
      isCommand: true,
      handled: psRes.handled,
      failed: psRes.failed,
      reason: psRes.reason,
      command: psRes.command,
      replyMessageId: psRes.replyMessageId,
    };
  }

  if (VOICE_INVITE_COMMAND_NAMES.has(parsed.command)) {
    const viRes = await handleVoiceInviteCommand({
      updateId: params.updateId,
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message as never,
      ensureGroupRegistered: params.ensureGroupRegistered,
    });
    return {
      isCommand: true,
      handled: viRes.handled,
      failed: viRes.failed,
      reason: viRes.reason,
      command: viRes.command,
      replyMessageId: viRes.alreadySentMessageId,
    };
  }

  if (VIRAL_UX_COMMAND_NAMES.has(parsed.command)) {
    const uxRes = await handleViralUxCommand({
      updateId: params.updateId,
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
    });
    return {
      isCommand: true,
      handled: uxRes.handled,
      failed: uxRes.failed,
      reason: uxRes.reason,
      command: uxRes.command,
      replyMessageId: uxRes.replyMessageId,
    };
  }

  if (LEVEL4_COMMAND_NAMES.has(parsed.command)) {
    const l4Res = await handleLevel4Command({
      updateId: params.updateId,
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
    });
    return {
      isCommand: true,
      handled: l4Res.handled,
      failed: l4Res.failed,
      reason: l4Res.reason,
      command: l4Res.command,
      replyMessageId: l4Res.replyMessageId,
    };
  }

  if (SOCIAL_AND_EXP3_COMMAND_NAMES.has(parsed.command)) {
    const sRes = await handleSocialAndExp3Command({
      updateId: params.updateId,
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
    });
    return {
      isCommand: true,
      handled: sRes.handled,
      failed: sRes.failed,
      reason: sRes.reason,
      command: sRes.command,
      replyMessageId: sRes.replyMessageId,
    };
  }

  if (GROUP_LINK_COMMAND_NAMES.has(parsed.command)) {
    const glRes = await handleGroupLinkCommand({
      updateId: params.updateId,
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
      ensureGroupRegistered: params.ensureGroupRegistered,
    });
    return {
      isCommand: true,
      handled: glRes.handled,
      failed: glRes.failed,
      reason: glRes.reason,
      command: glRes.command,
      replyMessageId: glRes.replyMessageId,
    };
  }

  if (EXPANSION_COMMAND_NAMES.has(parsed.command)) {
    const expRes = await handleExpansionCommand({
      updateId: params.updateId,
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
      ensureGroupRegistered: params.ensureGroupRegistered,
    });
    return {
      isCommand: true,
      handled: expRes.handled,
      failed: expRes.failed,
      reason: expRes.reason,
      command: expRes.command,
      replyMessageId: expRes.replyMessageId,
    };
  }

  if (UTILITY_CALC_COMMAND_NAMES.has(parsed.command)) {
    const utilRes = await handleUtilityCalcCommand({
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      message: params.message,
    });
    return await sendModularReply(utilRes);
  }

  if (STARS_COMMAND_NAMES.has(parsed.command)) {
    const starsRes = await handleStarsBotCommand({
      command: parsed.command,
      args: parsed.args,
      message: params.message,
    });
    return await sendModularReply(starsRes);
  }

  if (AUTO_DELETE_COMMAND_NAMES.has(parsed.command)) {
    const adRes = await handleAutoDeleteBotCommand({
      command: parsed.command,
      args: parsed.args,
      message: params.message,
      ensureGroupRegistered: params.ensureGroupRegistered,
    });
    return await sendModularReply(adRes);
  }

  if (MESSAGE_TOOL_COMMAND_NAMES.has(parsed.command)) {
    const mtRes = await handleMessageToolCommand({
      command: parsed.command,
      args: parsed.args,
      rawArgsText: parsed.rawArgsText || '',
      chat: params.message.chat,
      from: params.message.from || { id: 0 },
      messageId: params.message.message_id,
      replyToMessage: params.message.reply_to_message,
      isGroup: isGroupCtx,
      ensureGroupRegistered: (cid) => params.ensureGroupRegistered(cid),
    });
    if (mtRes.handled) {
      return {
        isCommand: true,
        handled: true,
        reason: mtRes.reason,
        command: mtRes.command,
        replyMessageId: mtRes.replyMessageId,
      };
    }
  }

  if (CHALLENGE_COMMAND_NAMES.has(parsed.command)) {
    const chRes = await handleChallengeCommand({
      updateId: params.updateId,
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
      ensureGroupRegistered: params.ensureGroupRegistered,
    });
    if (chRes.handled || chRes.failed) {
      return {
        isCommand: true,
        handled: chRes.handled,
        failed: chRes.failed,
        reason: chRes.reason || `challenge:${chRes.command}`,
        command: chRes.command,
        replyMessageId: chRes.replyMessageId,
      };
    }
  }

  if (TAG_ALL_COMMAND_NAMES.has(parsed.command)) {
    let routeCancelToWhisper = false;
    if (parsed.command === 'cancel') {
      if (!isGroupCtx) {
        routeCancelToWhisper = true;
      } else {
        const [activeTag] = await db
          .select({ id: tagTasks.id })
          .from(tagTasks)
          .where(
            and(
              eq(tagTasks.telegramChatId, String(params.message.chat.id)),
              inArray(tagTasks.status, ['running', 'paused'])
            )
          )
          .limit(1);
        if (!activeTag) {
          routeCancelToWhisper = true;
        }
      }
    }
    if (routeCancelToWhisper) {
      const wpCancelRes = await handleWhisperProCommand({
        updateId: params.updateId,
        command: 'cancel',
        rawArgsText: parsed.rawArgsText || '',
        args: parsed.args,
        message: params.message,
        ensureGroupRegistered: params.ensureGroupRegistered,
      });
      return {
        isCommand: true,
        handled: wpCancelRes.handled,
        failed: wpCancelRes.failed,
        reason: wpCancelRes.reason,
        command: wpCancelRes.command,
        replyMessageId: wpCancelRes.replyMessageId,
      };
    }

    const tagRes = await handleTagAllCommand({
      updateId: params.updateId,
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
      ensureGroupRegistered: params.ensureGroupRegistered,
    });
    if (tagRes.handled || tagRes.failed) {
      return {
        isCommand: true,
        handled: tagRes.handled,
        failed: tagRes.failed,
        reason: tagRes.reason || `tag:${tagRes.command}`,
        command: tagRes.command,
        replyMessageId: tagRes.replyMessageId,
      };
    }
  }

  if (
    COMMUNITY_UPGRADE_COMMAND_NAMES.has(parsed.command) ||
    (parsed.command === 'save' && isGroupCtx)
  ) {
    const cuRes = await handleCommunityUpgradeCommand({
      updateId: params.updateId,
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
      ensureGroupRegistered: params.ensureGroupRegistered,
    });
    if (cuRes.handled || cuRes.failed) {
      return {
        isCommand: true,
        handled: cuRes.handled,
        failed: cuRes.failed,
        reason: cuRes.reason || `community:${cuRes.command}`,
        command: cuRes.command,
        replyMessageId: cuRes.replyMessageId,
      };
    }
  }

  if (KRISH_EXTRA_COMMAND_NAMES.has(parsed.command)) {
    const extraRes = await handleKrishExtraCommand({
      updateId: params.updateId,
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
      ensureGroupRegistered: params.ensureGroupRegistered,
    });
    return {
      isCommand: true,
      handled: extraRes.handled,
      failed: extraRes.failed,
      reason: extraRes.reason || `krish_extra:${extraRes.command}`,
      command: extraRes.command,
      replyMessageId: extraRes.replyMessageId,
    };
  }

  // Smart /setpromo <Quiz_ID> <text> routing before platform owner promo manager
  if (parsed.command === 'setpromo' && /^#?(?:qz_)?\d{1,7}$/i.test((parsed.args[0] || '').trim())) {
    const qzPromoRes = await handleAdvancedQuizCommand({
      updateId: params.updateId,
      command: 'setpromo',
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
      ensureGroupRegistered: params.ensureGroupRegistered,
    });
    if (qzPromoRes.handled || qzPromoRes.failed) {
      return {
        isCommand: true,
        handled: qzPromoRes.handled,
        failed: qzPromoRes.failed,
        reason: qzPromoRes.reason,
        command: qzPromoRes.command,
        replyMessageId: qzPromoRes.replyMessageId,
      };
    }
  }

  if (PROMO_START_COMMAND_NAMES.has(parsed.command)) {
    const promoRes = await handlePromoStartCommand({
      updateId: params.updateId,
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
    });
    return {
      isCommand: true,
      handled: promoRes.handled,
      failed: promoRes.failed,
      reason: promoRes.reason || `promo_start:${promoRes.command}`,
      command: promoRes.command,
    };
  }

  // Smart /del <Quiz_ID> routing before group moderation message /del
  if (parsed.command === 'del' && parsed.args.length > 0 && !params.message.reply_to_message) {
    const qzDelRes = await handleAdvancedQuizCommand({
      updateId: params.updateId,
      command: 'del',
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
      ensureGroupRegistered: params.ensureGroupRegistered,
    });
    if (qzDelRes.handled || qzDelRes.failed) {
      return {
        isCommand: true,
        handled: qzDelRes.handled,
        failed: qzDelRes.failed,
        reason: qzDelRes.reason,
        command: qzDelRes.command,
        replyMessageId: qzDelRes.replyMessageId,
      };
    }
  }

  if (MODERATION_COMMAND_NAMES.has(parsed.command)) {
    const modRes = await handleGroupModerationCommand({
      updateId: params.updateId,
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
    });
    return {
      isCommand: true,
      handled: modRes.handled,
      failed: modRes.failed,
      reason: modRes.reason || `moderation:${modRes.command}`,
      command: modRes.command,
    };
  }

  if (KAWAII_UPGRADE_COMMAND_NAMES.has(parsed.command)) {
    const kRes = await handleKawaiiUpgradeCommand({
      updateId: params.updateId,
      command: parsed.command,
      rawArgsText: parsed.rawArgsText || '',
      args: parsed.args,
      message: params.message,
      ensureGroupRegistered: params.ensureGroupRegistered,
    });
    if (kRes.handled || kRes.failed) {
      return {
        isCommand: true,
        handled: kRes.handled,
        failed: kRes.failed,
        reason: kRes.reason || `kawaii:${kRes.command}`,
        command: kRes.command,
        replyMessageId: kRes.replyMessageId,
      };
    }
  }

  // 4. Handle all remaining 49 Basic, Ranking, Group Mgmt, Channel Mgmt, Rewards, Reports & Updates commands
  const chat = params.message.chat;
  const isGroupChat = chat.type === 'group' || chat.type === 'supergroup';
  const senderName = escapeHtml(params.message.from?.first_name || 'there');
  const rawArgsText = parsed.rawArgsText || '';
  const args = parsed.args;

  console.log(
    `[Telegram Command] Processing update_id=${params.updateId} command=/${parsed.command} chat_id=${chat.id} chat_type=${chat.type}`
  );

  let replyText = '';
  let replyMarkup: Record<string, unknown> | undefined = buildWebsiteKeyboard(botUsername);
  let alreadySentMessageId: number | undefined;
  let mediaAlreadySent = false;

  try {
    if (ADVANCED_MULTI_FEATURE_COMMANDS.has(parsed.command)) {
      const advRes = await handleAdvancedCommand({
        command: parsed.command,
        rawArgsText,
        args,
        message: params.message,
        ensureGroupRegistered: params.ensureGroupRegistered,
      });
      if (advRes.handled) {
        replyText = advRes.replyText || '';
        if (advRes.replyMarkup !== undefined) {
          replyMarkup = advRes.replyMarkup;
        }
        if (advRes.alreadySent || advRes.alreadySentMessageId !== undefined) {
          mediaAlreadySent = true;
          alreadySentMessageId = advRes.alreadySentMessageId;
        }
      } else {
        return { isCommand: false, handled: false, reason: 'unhandled_command' };
      }
    } else if (ADVANCED_GROUP_MGMT_COMMANDS.has(parsed.command)) {
      const mgmtHandled = await handleAdvancedGroupManagementCommand(
        params.message,
        parsed.command,
        args
      );
      if (mgmtHandled) {
        return {
          isCommand: true,
          handled: true,
          reason: `advanced_group_management:${parsed.command}`,
          command: parsed.command,
        };
      }
      return { isCommand: false, handled: false, reason: 'unhandled_command' };
    } else {
    switch (parsed.command) {
      // ============================================================
      // 1. BASIC COMMANDS
      // ============================================================
      case 'start': {
        // Real /start deploy deep link → open live Clone Bot Deploy Center
        if (args[0] && args[0].toLowerCase() === 'deploy') {
          const depRes = await handleCloneBotCommand({
            updateId: params.updateId,
            command: 'deploy',
            rawArgsText: '',
            args: [],
            message: params.message,
          });
          return {
            isCommand: true,
            handled: depRes.handled,
            failed: depRes.failed,
            reason: depRes.reason,
            command: 'deploy',
            replyMessageId: depRes.replyMessageId,
          };
        }

        // Quiz Runner launch via /start <Quiz_ID> or /start qz_<Quiz_ID>
        if (args[0] && /^#?(?:qz_)?\d{1,7}$/i.test(args[0])) {
          const qzStartRes = await handleAdvancedQuizCommand({
            updateId: params.updateId,
            command: 'start',
            rawArgsText: parsed.rawArgsText || '',
            args: parsed.args,
            message: params.message,
            ensureGroupRegistered: params.ensureGroupRegistered,
          });
          if (qzStartRes.handled || qzStartRes.failed) {
            return {
              isCommand: true,
              handled: qzStartRes.handled,
              failed: qzStartRes.failed,
              reason: qzStartRes.reason,
              command: 'start',
              replyMessageId: qzStartRes.replyMessageId,
            };
          }
        }

        // Real Private Whisper deep-link unlock: /start whisper_<token> or /start whisper_list
        if (args[0] && args[0].startsWith('whisper_') && params.message.from?.id) {
          const dlRes = await handleWhisperStartDeepLink({
            startPayload: args[0],
            message: params.message,
          });
          return {
            isCommand: true,
            handled: dlRes.handled,
            failed: dlRes.failed,
            reason: dlRes.reason,
            command: 'start',
            replyMessageId: dlRes.replyMessageId,
          };
        }

        // Verified anti-fraud deep-link referral credit: /start ref_<referrerTelegramId>
        if (args[0] && /^ref_\d+$/.test(args[0]) && params.message.from?.id) {
          const referrerId = args[0].slice(4);
          try {
            await processVerifiedReferralOnStart({
              referrerId,
              user: params.message.from,
            });
          } catch (refErr) {
            console.warn('[Telegram Command /start] Referral attribution skipped:', refErr);
          }
        }
        if (
          (args[0] === 'subscribe_monthly' || args[0] === 'subscribe_yearly') &&
          params.message.from?.id
        ) {
          const plan = args[0] === 'subscribe_yearly' ? 'yearly' : 'monthly';
          const access = await checkMemberPaidAccess({
            userId: params.message.from.id,
            username: params.message.from.username,
            command: 'subscribe',
          });
          if (access.isOwner || !access.config.memberPaidMode) {
            replyText = formatBotCard({
              theme: 'owner',
              title: access.isOwner
                ? 'Bot Owner — 100% Free Unlimited Access'
                : '100% Free Unlimited Access Active',
              statusBadge: 'FREE FOR ALL',
              lines: access.isOwner
                ? [
                    '👑 <b>You are the Bot Owner!</b>',
                    '• Every command, AI Studio tool, and group suite is <b>100% FREE forever</b> for you.',
                    '• Member access is also currently <b>100% FREE</b> (0 ⭐).',
                  ]
                : [
                    '🎉 <b>All features are 100% FREE for Owner &amp; Members!</b>',
                    `• No paid plan or Stars payment is required — enjoy all ${ALL_BOT_COMMAND_NAMES.size} live commands right away.`,
                  ],
            });
            replyMarkup = START_INLINE_KEYBOARD;
            break;
          }
          const inv = await sendSubscriptionStarsInvoice({
            chatId: params.message.chat.id,
            user: params.message.from,
            plan,
            replyToMessageId:
              params.message.chat.type === 'group' || params.message.chat.type === 'supergroup'
                ? params.message.message_id
                : undefined,
          });
          if (inv.ok) {
            return {
              isCommand: true,
              handled: true,
              reason: `start_subscribe_${plan}`,
              command: parsed.command,
            };
          }
          replyText = buildPaidUpgradePromptText({
            command: 'subscribe',
            config: access.config,
            expired: access.expired,
          });
          replyMarkup = buildPaidPlansKeyboard(access.config);
          break;
        }
        if (activeBotCtx?.isClone) {
          const cloneTitle = escapeHtml(
            activeBotCtx.displayName || activeBotCtx.firstName || 'Clone Bot'
          );
          const cloneWelcome = escapeHtml(
            activeBotCtx.welcomeMessage?.trim() ||
              `Welcome to ${activeBotCtx.displayName || 'this bot'}!`
          );
          const cloneHandle = botUsername ? `@${escapeHtml(botUsername)}` : 'Clone Bot';
          replyMarkup = buildWebsiteKeyboard(botUsername);
          replyText = formatBotCard({
            theme: 'start',
            title: cloneTitle,
            statusBadge: cloneHandle,
            lines: [
              `🤖 <b>${cloneTitle}</b>`,
              cloneWelcome,
              '',
              '• Use <code>/help</code> or <code>/menu</code> to view active commands.',
              '• Use <code>/leaderboard</code> and <code>/rank</code> to track group rankings.',
            ],
          });
          break;
        }
        const bannerRes = await sendStartWelcomeBanner({
          chatId: chat.id,
          replyToMessageId: isGroupChat ? params.message.message_id : undefined,
          user: params.message.from,
          isGroup: isGroupChat,
        });
        if (bannerRes.ok) {
          mediaAlreadySent = true;
          alreadySentMessageId = bannerRes.messageId;
          replyText = bannerRes.fallbackText;
        } else {
          replyMarkup = START_INLINE_KEYBOARD;
          replyText = bannerRes.fallbackText || (await getStoredStartMessage());
        }
        break;
      }

      case 'menu': {
        const actor = await getTelegramActorContext(
          params.message.from?.id,
          params.message.from?.username
        );
        const overview = buildCommandExplorerHomeView({
          botUsername,
          isOwnerOrAdmin: actor.isAdmin,
        });
        replyText = overview.text;
        replyMarkup = overview.replyMarkup;
        break;
      }

      case 'profile': {
        const tgUser = params.message.from;
        if (!tgUser) {
          replyText = formatKawaiiErrorCard({
            commandName: 'profile',
            reason: 'Could not identify your Telegram profile.',
            solution: 'Send /profile from a regular user account.',
          });
          break;
        }
        replyText = await buildRealKawaiiProfileCard({
          targetUser: tgUser,
          chatId: chat.id,
          isGroup: isGroupChat,
        });
        replyMarkup = {
          inline_keyboard: [
            [
              { text: '🎁 Daily Progress', callback_data: 'ux:rewards' },
              { text: '⭐ Level Info', callback_data: 'ux:levelinfo' },
            ],
            [
              { text: '🏆 Rankings', callback_data: 'home:rankings' },
              { text: '📚 20 Categories', callback_data: 'ahelp:home:1' },
            ],
            [
              { text: '✧ Refresh', callback_data: 'kui:profile' },
              { text: '🏠 Main Menu', callback_data: 'home:main' },
              { text: '✕ Close', callback_data: 'kui:close' },
            ],
          ],
        };
        break;
      }

      case 'settings': {
        if (isGroupChat) {
          const group = await params.ensureGroupRegistered(String(chat.id));
          if (!group) {
            replyText =
              '<b>Group Settings Unavailable</b>\n\nThis group could not be verified with Telegram right now. Make sure the bot is active in this group.';
            break;
          }
          const settings = await getOrCreateGroupSettings(group.id);
          replyText = [
            `<b>Group Settings — ${escapeHtml(group.title)}</b>`,
            '',
            `• Welcome Messages: <b>${settings.welcomeEnabled ? 'ON' : 'OFF'}</b>`,
            `• Goodbye Messages: <b>${settings.goodbyeEnabled ? 'ON' : 'OFF'}</b>`,
            `• Anti-Spam Protection: <b>${settings.antiSpamEnabled ? 'ON' : 'OFF'}</b>`,
            `• Anti-Flood Protection: <b>${settings.antiFloodEnabled ? `ON (${settings.floodMaxMessages} msgs / ${settings.floodWindowSeconds}s)` : 'OFF'}</b>`,
            `• Custom Rules: <b>${settings.rulesText ? 'Configured' : 'Not set'}</b>`,
            '',
            '<i>Group admins can toggle settings below or use <code>/welcome</code>, <code>/goodbye</code>, <code>/antispam</code>, <code>/antiflood</code>, <code>/rules set ...</code>.</i>',
          ].join('\n');
          replyMarkup = {
            inline_keyboard: [
              [
                {
                  text: `Welcome: ${settings.welcomeEnabled ? 'ON' : 'OFF'}`,
                  callback_data: `cfg:${group.id}:welcome`,
                },
                {
                  text: `Goodbye: ${settings.goodbyeEnabled ? 'ON' : 'OFF'}`,
                  callback_data: `cfg:${group.id}:goodbye`,
                },
              ],
              [
                {
                  text: `Anti-Spam: ${settings.antiSpamEnabled ? 'ON' : 'OFF'}`,
                  callback_data: `cfg:${group.id}:antispam`,
                },
                {
                  text: `Anti-Flood: ${settings.antiFloodEnabled ? 'ON' : 'OFF'}`,
                  callback_data: `cfg:${group.id}:antiflood`,
                },
              ],
              [
                {
                  text: '🛡️ Security Pro Panel',
                  callback_data: `secpro:nav:${group.id}:main`,
                },
              ],
            ],
          };
        } else {
          const actor = await getTelegramActorContext(
            params.message.from?.id,
            params.message.from?.username
          );
          if (!actor.profile) {
            replyText = [
              '<b>Account Settings</b>',
              '',
              'Your Telegram account is not yet linked to a web profile.',
              `• Your Telegram User ID: <code>${params.message.from?.id ?? 'unknown'}</code>`,
              '• Run <code>/settings</code> inside a verified group to manage group moderation settings, or sign in on the web platform to link your Telegram ID.',
            ].join('\n');
          } else {
            const perms = await getOrCreateUserPermissions(actor.profile.uid);
            replyText = [
              '<b>Account Settings &amp; Limits</b>',
              '',
              `• Account: <b>${escapeHtml(actor.profile.displayName || actor.profile.email)}</b> (${escapeHtml(actor.profile.role)})`,
              `• Group Broadcast Enabled: <b>${perms.canBroadcastGroups ? 'Yes' : 'No'}</b>`,
              `• Channel Broadcast Enabled: <b>${perms.canBroadcastChannels ? 'Yes' : 'No'}</b>`,
              `• Daily Live Broadcast Cap: <b>${perms.dailyBroadcastLimit}</b>`,
              `• Max Recipients per Broadcast: <b>${perms.maxRecipientsPerJob}</b>`,
              `• Max Connected Destinations: <b>${perms.maxDestinations}</b>`,
              '',
              '<i>Run <code>/settings</code> inside a group to manage that group’s Welcome, Goodbye, Anti-Spam, and Anti-Flood settings.</i>',
            ].join('\n');
          }
        }
        break;
      }

      // ============================================================
      // 2. RANKING COMMANDS (18)
      // ============================================================
      case 'ranking':
      case 'leaderboard':
      case 'top':
      case 'daily':
      case 'weekly':
      case 'monthly':
      case 'top10':
      case 'top20':
      case 'top50':
      case 'top100':
      case 'dailytop':
      case 'weeklytop':
      case 'monthlytop': {
        if (parsed.command === 'leaderboard') {
          const qzLbRes = await handleAdvancedQuizCommand({
            updateId: params.updateId,
            command: 'leaderboard',
            rawArgsText: parsed.rawArgsText || '',
            args: parsed.args,
            message: params.message,
            ensureGroupRegistered: params.ensureGroupRegistered,
          });
          if (qzLbRes.handled || qzLbRes.failed) {
            return {
              isCommand: true,
              handled: qzLbRes.handled,
              failed: qzLbRes.failed,
              reason: qzLbRes.reason,
              command: 'leaderboard',
              replyMessageId: qzLbRes.replyMessageId,
            };
          }
        }

        let period = normalizeLeaderboardPeriod('all_time');
        let limit = normalizeLeaderboardLimit(10);
        let page = 1;

        if (parsed.command === 'top10') {
          limit = 10;
          period = normalizeLeaderboardPeriod(args[0]);
        } else if (parsed.command === 'top20') {
          limit = 20;
          period = normalizeLeaderboardPeriod(args[0]);
        } else if (parsed.command === 'top50') {
          limit = 50;
          period = normalizeLeaderboardPeriod(args[0]);
        } else if (parsed.command === 'top100') {
          limit = 100;
          period = normalizeLeaderboardPeriod(args[0]);
        } else if (parsed.command === 'daily' || parsed.command === 'dailytop') {
          period = 'daily';
          limit = normalizeLeaderboardLimit(args[0] || 10);
        } else if (parsed.command === 'weekly' || parsed.command === 'weeklytop') {
          period = 'weekly';
          limit = normalizeLeaderboardLimit(args[0] || 10);
        } else if (parsed.command === 'monthly' || parsed.command === 'monthlytop') {
          period = 'monthly';
          limit = normalizeLeaderboardLimit(args[0] || 10);
        } else {
          // /leaderboard [period|limit] [limit|page] [page] or /top [period]
          for (const a of args) {
            if (/^(10|20|50|100)$/.test(a)) {
              limit = normalizeLeaderboardLimit(a);
            } else if (/^p(\d+)$/i.test(a)) {
              page = Math.max(1, parseInt(a.slice(1), 10) || 1);
            } else if (['daily', 'today', 'weekly', 'week', 'monthly', 'month', 'all_time', 'all'].includes(a.toLowerCase())) {
              period = normalizeLeaderboardPeriod(a);
            }
          }
        }

        const view = await buildLeaderboardView({ period, limit, page });
        replyText = view.text;
        replyMarkup = view.replyMarkup;
        break;
      }

      case 'countrytop': {
        const cc = normalizeCountryCode(args[0]);
        if (!cc) {
          const countryRows = await db
            .select({
              countryCode: groups.countryCode,
              cnt: sql<number>`count(*)::int`,
            })
            .from(groups)
            .where(eq(groups.isActive, true))
            .groupBy(groups.countryCode);

          const tagged = countryRows.filter((r) => Boolean(r.countryCode));
          if (tagged.length === 0) {
            replyText = [
              '<b>Country-Wise Leaderboard</b>',
              '',
              'No verified groups have set a country code yet.',
              'Usage: <code>/countrytop IN</code>, <code>/countrytop US</code>, <code>/countrytop GB</code>.',
              '<i>Group owners can assign their ISO-2 country code from the web Group Management page.</i>',
            ].join('\n');
          } else {
            replyText = [
              '<b>Country-Wise Leaderboards</b>',
              '',
              'Available verified countries:',
              ...tagged.map(
                (r) => `• <code>/countrytop ${escapeHtml(r.countryCode!)}</code> — <b>${r.cnt}</b> group${r.cnt === 1 ? '' : 's'}`
              ),
            ].join('\n');
          }
        } else {
          const view = await buildLeaderboardView({
            period: normalizeLeaderboardPeriod(args[1]),
            limit: 10,
            page: 1,
            countryCode: cc,
          });
          replyText = view.text;
          replyMarkup = view.replyMarkup;
        }
        break;
      }

      case 'rank':
      case 'grouprank': {
        const targetGroup = await resolveGroupFromArgOrContext({
          query: rawArgsText,
          chat,
          ensureGroupRegistered: params.ensureGroupRegistered,
        });

        if (!targetGroup) {
          if (rawArgsText) {
            replyText = `<b>Group Not Found</b>\nNo active verified group matched <code>${escapeHtml(rawArgsText)}</code>. Use <code>/groups</code> or <code>/leaderboard</code> to see verified groups.`;
          } else {
            const [{ count }] = await db
              .select({ count: sql<number>`count(*)::int` })
              .from(groups)
              .where(eq(groups.isActive, true));
            replyText = [
              '<b>Group Rank Lookup</b>',
              '',
              `Run <code>/${parsed.command}</code> inside a connected group, or pass a group name/username: <code>/grouprank @groupusername</code>.`,
              '',
              `Currently tracking <b>${count.toLocaleString()}</b> verified Telegram group${count === 1 ? '' : 's'}. Use <code>/leaderboard</code> to view live rankings.`,
            ].join('\n');
          }
          break;
        }

        const periods = getPeriodKeysUtc(new Date());
        const [dRow, wRow, mRow] = await Promise.all([
          db
            .select()
            .from(dailyScores)
            .where(and(eq(dailyScores.groupId, targetGroup.id), eq(dailyScores.scoreDate, periods.scoreDate)))
            .limit(1),
          db
            .select()
            .from(weeklyScores)
            .where(and(eq(weeklyScores.groupId, targetGroup.id), eq(weeklyScores.scoreWeek, periods.scoreWeek)))
            .limit(1),
          db
            .select()
            .from(monthlyScores)
            .where(and(eq(monthlyScores.groupId, targetGroup.id), eq(monthlyScores.scoreMonth, periods.scoreMonth)))
            .limit(1),
        ]);

        const xpInfo = computeGroupXpAndLevel({
          allTimeScore: Number(targetGroup.allTimeScore),
          totalVerifiedEvents: targetGroup.totalVerifiedEvents,
          totalVerifiedJoins: targetGroup.totalVerifiedJoins,
          memberCount: targetGroup.memberCount,
        });
        const trophy = formatTrophyLabel(getTrophyTier(targetGroup.allTimeRank));

        replyText = formatBotCard({
          theme: 'ranking',
          title: `${targetGroup.title} — Verified Group Rank`,
          statusBadge: targetGroup.allTimeRank ? `RANK #${targetGroup.allTimeRank}` : 'UNRANKED',
          lines: [
            targetGroup.username
              ? `@${escapeHtml(targetGroup.username)}`
              : `Chat ID: <code>${escapeHtml(targetGroup.telegramChatId)}</code>`,
            `All-Time Rank: <b>${targetGroup.allTimeRank ? `#${targetGroup.allTimeRank}` : 'Unranked'}</b> (${Number(targetGroup.allTimeScore).toFixed(2)} pts)`,
            `Daily (${periods.scoreDate}): <b>${dRow[0]?.rank ? `#${dRow[0].rank}` : '—'}</b> (${Number(dRow[0]?.totalScore ?? 0).toFixed(2)} pts)`,
            `Weekly (${periods.scoreWeek}): <b>${wRow[0]?.rank ? `#${wRow[0].rank}` : '—'}</b> (${Number(wRow[0]?.totalScore ?? 0).toFixed(2)} pts)`,
            `Monthly (${periods.scoreMonth}): <b>${mRow[0]?.rank ? `#${mRow[0].rank}` : '—'}</b> (${Number(mRow[0]?.totalScore ?? 0).toFixed(2)} pts)`,
            `Trophy: ${trophy} · Level <b>${xpInfo.level}</b> (${xpInfo.xp.toLocaleString()} XP)`,
            `Members: <b>${targetGroup.memberCount.toLocaleString()}</b> · Verified Events: <b>${targetGroup.totalVerifiedEvents.toLocaleString()}</b>`,
            `Today Active Users: <b>${(dRow[0]?.activeParticipants ?? 0).toLocaleString()}</b> · Bot Role: <b>${escapeHtml(targetGroup.botStatus)}</b>`,
          ],
        });
        break;
      }

      case 'myrank': {
        const tgUser = params.message.from;
        if (isGroupChat) {
          const group = await params.ensureGroupRegistered(String(chat.id));
          if (!group) {
            replyText = '<b>Group Not Verified Yet</b>\nAdd the bot to this group and try again.';
            break;
          }
          const actorHash = tgUser ? hashTelegramActorId(tgUser.id) : null;
          const userActivity = actorHash
            ? await db
                .select({
                  acceptedMsgs: sql<number>`count(*) filter (where ${activityEvents.isAccepted} = true and ${activityEvents.eventType} = 'message')::int`,
                  pointsContributed: sql<string>`coalesce(sum(case when ${activityEvents.isAccepted} = true then ${activityEvents.pointsAwarded} else 0 end), 0)::text`,
                })
                .from(activityEvents)
                .where(
                  and(
                    eq(activityEvents.groupId, group.id),
                    eq(activityEvents.actorHash, actorHash)
                  )
                )
            : [];

          replyText = formatBotCard({
            theme: 'ranking',
            title: `My Rank — ${group.title}`,
            statusBadge: group.allTimeRank ? `#${group.allTimeRank}` : 'ACTIVE',
            lines: [
              `Group Global Rank: <b>${group.allTimeRank ? `#${group.allTimeRank}` : 'Unranked'}</b> (${Number(group.allTimeScore).toFixed(2)} pts)`,
              `Your Verified Messages Here: <b>${userActivity[0]?.acceptedMsgs ?? 0}</b>`,
              `Points Contributed by You: <b>${Number(userActivity[0]?.pointsContributed ?? 0).toFixed(2)} pts</b>`,
              `Group Level: <b>Lv.${group.level}</b> (${group.xp.toLocaleString()} XP)`,
            ],
          });
        } else {
          const actor = await getTelegramActorContext(tgUser?.id, tgUser?.username);
          const owned = actor.profileUid
            ? await db
                .select()
                .from(groups)
                .where(eq(groups.registeredByUid, actor.profileUid))
                .orderBy(desc(groups.allTimeScore))
            : [];

          if (owned.length === 0) {
            replyText = formatBotCard({
              theme: 'ranking',
              title: 'My Group Rankings',
              lines: [
                'You do not have any verified Telegram groups linked to your account yet.',
                'Run <code>/myrank</code> inside any tracked group to see your personal activity &amp; that group’s rank.',
                'Or link your Telegram ID in Profile Settings on the web dashboard and register your group.',
              ],
            });
          } else {
            replyText = formatBotCard({
              theme: 'ranking',
              title: `My Connected Groups (${owned.length})`,
              lines: owned.slice(0, 15).map(
                (g) =>
                  `<b>${g.allTimeRank ? `#${g.allTimeRank}` : 'Unranked'}</b> — <b>${escapeHtml(g.title)}</b> (${Number(g.allTimeScore).toFixed(2)} pts · ${g.memberCount.toLocaleString()} members · Lv.${g.level})`
              ),
            });
          }
        }
        break;
      }

      case 'points': {
        const targetGroup = await resolveGroupFromArgOrContext({
          query: rawArgsText,
          chat,
          ensureGroupRegistered: params.ensureGroupRegistered,
        });
        const activeRules = await db
          .select()
          .from(scoreRules)
          .where(eq(scoreRules.isActive, true))
          .orderBy(scoreRules.id);

        const periods = getPeriodKeysUtc(new Date());
        const lines: string[] = [];

        if (targetGroup) {
          const [todayRow] = await db
            .select()
            .from(dailyScores)
            .where(and(eq(dailyScores.groupId, targetGroup.id), eq(dailyScores.scoreDate, periods.scoreDate)))
            .limit(1);

          lines.push(
            `<b>Verified Points Breakdown — ${escapeHtml(targetGroup.title)}</b>`,
            '',
            `• All-Time Total Points: <code>${Number(targetGroup.allTimeScore).toFixed(2)}</code> pts`,
            `• Today Activity Points: <code>${Number(todayRow?.activityPoints ?? 0).toFixed(2)}</code> pts`,
            `• Today Participation Bonus: <code>${Number(todayRow?.participationPoints ?? 0).toFixed(2)}</code> pts`,
            `• Today Growth Points: <code>${Number(todayRow?.growthPoints ?? 0).toFixed(2)}</code> pts`,
            ''
          );
        } else {
          lines.push('<b>KRISH GROUP RANKING PRO — Verified Scoring Rules</b>', '');
        }

        lines.push('<b>Active Server-Side Rules:</b>');
        for (const r of activeRules) {
          lines.push(`• ${escapeHtml(r.label)}: <b>${Number(r.value)}</b> ${escapeHtml(r.unit)}`);
        }
        replyText = lines.join('\n');
        break;
      }

      case 'score':
      case 'groupscore': {
        const targetGroup = await resolveGroupFromArgOrContext({
          query: rawArgsText,
          chat,
          ensureGroupRegistered: params.ensureGroupRegistered,
        });
        if (!targetGroup) {
          replyText =
            `<b>Group Score Lookup</b>\nRun <code>/${parsed.command}</code> inside a verified group or pass a group identifier: <code>/${parsed.command} @groupusername</code>.`;
          break;
        }
        const periods = getPeriodKeysUtc(new Date());
        const [dRow, wRow, mRow] = await Promise.all([
          db
            .select()
            .from(dailyScores)
            .where(and(eq(dailyScores.groupId, targetGroup.id), eq(dailyScores.scoreDate, periods.scoreDate)))
            .limit(1),
          db
            .select()
            .from(weeklyScores)
            .where(and(eq(weeklyScores.groupId, targetGroup.id), eq(weeklyScores.scoreWeek, periods.scoreWeek)))
            .limit(1),
          db
            .select()
            .from(monthlyScores)
            .where(and(eq(monthlyScores.groupId, targetGroup.id), eq(monthlyScores.scoreMonth, periods.scoreMonth)))
            .limit(1),
        ]);

        replyText = [
          `<b>Score Summary — ${escapeHtml(targetGroup.title)}</b>`,
          '',
          `• All-Time Score: <code>${Number(targetGroup.allTimeScore).toFixed(2)}</code> pts (Rank ${targetGroup.allTimeRank ? `#${targetGroup.allTimeRank}` : 'Unranked'})`,
          `• Daily (${periods.scoreDate}): <code>${Number(dRow[0]?.totalScore ?? 0).toFixed(2)}</code> pts (${dRow[0]?.messageCount ?? 0} msgs)`,
          `• Weekly (${periods.scoreWeek}): <code>${Number(wRow[0]?.totalScore ?? 0).toFixed(2)}</code> pts (${wRow[0]?.messageCount ?? 0} msgs)`,
          `• Monthly (${periods.scoreMonth}): <code>${Number(mRow[0]?.totalScore ?? 0).toFixed(2)}</code> pts (${mRow[0]?.messageCount ?? 0} msgs)`,
          `• Spam Filtered Today: <b>${dRow[0]?.rejectedSpamCount ?? 0}</b>`,
        ].join('\n');
        break;
      }

      case 'rankstats': {
        const targetGroup = await resolveGroupFromArgOrContext({
          query: rawArgsText,
          chat,
          ensureGroupRegistered: params.ensureGroupRegistered,
        });
        if (!targetGroup) {
          const [agg] = await db
            .select({
              totalGroups: sql<number>`count(*)::int`,
              totalEvents: sql<number>`coalesce(sum(${groups.totalVerifiedEvents}), 0)::int`,
              totalScore: sql<string>`coalesce(sum(${groups.allTimeScore}), 0)::text`,
            })
            .from(groups)
            .where(eq(groups.isActive, true));
          replyText = formatBotCard({
            theme: 'ranking',
            title: 'Global Ranking Engine Statistics',
            lines: [
              `• Active Ranked Groups: <b>${(agg?.totalGroups ?? 0).toLocaleString()}</b>`,
              `• Total Verified Events: <b>${(agg?.totalEvents ?? 0).toLocaleString()}</b>`,
              `• Cumulative Platform Score: <b>${Number(agg?.totalScore ?? 0).toFixed(2)} pts</b>`,
              '<i>Run /rankstats inside a group for group-specific ranking analytics.</i>',
            ],
          });
          break;
        }
        const periods = getPeriodKeysUtc(new Date());
        const [dRow, wRow, mRow, snaps] = await Promise.all([
          db
            .select()
            .from(dailyScores)
            .where(and(eq(dailyScores.groupId, targetGroup.id), eq(dailyScores.scoreDate, periods.scoreDate)))
            .limit(1),
          db
            .select()
            .from(weeklyScores)
            .where(and(eq(weeklyScores.groupId, targetGroup.id), eq(weeklyScores.scoreWeek, periods.scoreWeek)))
            .limit(1),
          db
            .select()
            .from(monthlyScores)
            .where(and(eq(monthlyScores.groupId, targetGroup.id), eq(monthlyScores.scoreMonth, periods.scoreMonth)))
            .limit(1),
          db
            .select()
            .from(rankingSnapshots)
            .where(eq(rankingSnapshots.groupId, targetGroup.id))
            .orderBy(desc(rankingSnapshots.capturedAt))
            .limit(2),
        ]);
        const prevSnap = snaps[1] || snaps[0];
        replyText = formatBotCard({
          theme: 'ranking',
          title: `Rank Stats — ${targetGroup.title}`,
          lines: [
            `• Global Rank: <b>${targetGroup.allTimeRank ? `#${targetGroup.allTimeRank}` : 'Unranked'}</b> (${Number(targetGroup.allTimeScore).toFixed(2)} pts)`,
            `• Daily Rank (${periods.scoreDate}): <b>${dRow[0]?.rank ? `#${dRow[0].rank}` : '—'}</b> · ${Number(dRow[0]?.totalScore ?? 0).toFixed(2)} pts · ${dRow[0]?.activeParticipants ?? 0} active`,
            `• Weekly Rank (${periods.scoreWeek}): <b>${wRow[0]?.rank ? `#${wRow[0].rank}` : '—'}</b> · ${Number(wRow[0]?.totalScore ?? 0).toFixed(2)} pts`,
            `• Monthly Rank (${periods.scoreMonth}): <b>${mRow[0]?.rank ? `#${mRow[0].rank}` : '—'}</b> · ${Number(mRow[0]?.totalScore ?? 0).toFixed(2)} pts`,
            `• Level &amp; XP: <b>Lv.${targetGroup.level}</b> (${targetGroup.xp.toLocaleString()} XP) · Spam Rejected Today: <b>${dRow[0]?.rejectedSpamCount ?? 0}</b>`,
            prevSnap
              ? `• Last Snapshot: Rank <b>#${prevSnap.rank}</b> at <code>${prevSnap.capturedAt.toISOString().slice(0, 16).replace('T', ' ')}</code>`
              : '',
          ].filter(Boolean),
        });
        break;
      }

      case 'groupdaily':
      case 'groupweekly':
      case 'groupmonthly': {
        const targetGroup = await resolveGroupFromArgOrContext({
          query: rawArgsText,
          chat,
          ensureGroupRegistered: params.ensureGroupRegistered,
        });
        if (!targetGroup) {
          replyText = `<b>Group Period Stats</b>\nRun <code>/${parsed.command}</code> inside a verified group or pass a group name.`;
          break;
        }
        const periods = getPeriodKeysUtc(new Date());
        if (parsed.command === 'groupdaily') {
          const [dRow] = await db
            .select()
            .from(dailyScores)
            .where(and(eq(dailyScores.groupId, targetGroup.id), eq(dailyScores.scoreDate, periods.scoreDate)))
            .limit(1);
          replyText = formatBotCard({
            theme: 'ranking',
            title: `Daily Group Score — ${targetGroup.title}`,
            lines: [
              `• Date: <code>${periods.scoreDate}</code>`,
              `• Rank: <b>${dRow?.rank ? `#${dRow.rank}` : 'Unranked'}</b>`,
              `• Score: <b>${Number(dRow?.totalScore ?? 0).toFixed(2)} pts</b>`,
              `• Messages: <b>${(dRow?.messageCount ?? 0).toLocaleString()}</b> · Active Users: <b>${(dRow?.activeParticipants ?? 0).toLocaleString()}</b>`,
              `• Joins: <b>+${dRow?.verifiedJoins ?? 0}</b> · Leaves: <b>-${dRow?.verifiedLeaves ?? 0}</b>`,
            ],
          });
        } else if (parsed.command === 'groupweekly') {
          const [wRow] = await db
            .select()
            .from(weeklyScores)
            .where(and(eq(weeklyScores.groupId, targetGroup.id), eq(weeklyScores.scoreWeek, periods.scoreWeek)))
            .limit(1);
          replyText = formatBotCard({
            theme: 'ranking',
            title: `Weekly Group Score — ${targetGroup.title}`,
            lines: [
              `• Week: <code>${periods.scoreWeek}</code>`,
              `• Rank: <b>${wRow?.rank ? `#${wRow.rank}` : 'Unranked'}</b>`,
              `• Score: <b>${Number(wRow?.totalScore ?? 0).toFixed(2)} pts</b>`,
              `• Messages: <b>${(wRow?.messageCount ?? 0).toLocaleString()}</b> · Active Users: <b>${(wRow?.activeParticipants ?? 0).toLocaleString()}</b>`,
            ],
          });
        } else {
          const [mRow] = await db
            .select()
            .from(monthlyScores)
            .where(and(eq(monthlyScores.groupId, targetGroup.id), eq(monthlyScores.scoreMonth, periods.scoreMonth)))
            .limit(1);
          replyText = formatBotCard({
            theme: 'ranking',
            title: `Monthly Group Score — ${targetGroup.title}`,
            lines: [
              `• Month: <code>${periods.scoreMonth}</code>`,
              `• Rank: <b>${mRow?.rank ? `#${mRow.rank}` : 'Unranked'}</b>`,
              `• Score: <b>${Number(mRow?.totalScore ?? 0).toFixed(2)} pts</b>`,
              `• Messages: <b>${(mRow?.messageCount ?? 0).toLocaleString()}</b> · Active Users: <b>${(mRow?.activeParticipants ?? 0).toLocaleString()}</b>`,
            ],
          });
        }
        break;
      }

      case 'mystats':
      case 'myscore':
      case 'userhistory': {
        const tgUser = params.message.from;
        if (!tgUser) {
          replyText = 'Unable to identify your Telegram account.';
          break;
        }
        const actorHash = hashTelegramActorId(tgUser.id);
        const walletProf = await ensureTgUserProfile(tgUser);

        if (parsed.command === 'userhistory') {
          const recentEvents = await db
            .select()
            .from(activityEvents)
            .where(eq(activityEvents.actorHash, actorHash))
            .orderBy(desc(activityEvents.createdAt))
            .limit(10);
          if (recentEvents.length === 0) {
            replyText = formatBotCard({
              theme: 'utility',
              title: `User Activity History — ${tgUser.first_name}`,
              lines: [
                'No verified ranking activity events have been recorded for your account yet.',
                '<i>Send helpful messages inside any tracked KRISH GROUP RANKING PRO group to build history.</i>',
              ],
            });
          } else {
            replyText = formatBotCard({
              theme: 'utility',
              title: `Recent Activity History — ${tgUser.first_name}`,
              lines: recentEvents.map((ev) => {
                const ts = ev.createdAt.toISOString().slice(5, 16).replace('T', ' ');
                const pts = Number(ev.pointsAwarded).toFixed(2);
                return `• <code>${ts}</code> [${escapeHtml(ev.eventType)}] — <b>+${pts} pts</b> (${ev.isAccepted ? 'Accepted' : 'Filtered'})`;
              }),
            });
          }
          break;
        }

        const [totals] = await db
          .select({
            events: sql<number>`count(*) filter (where ${activityEvents.isAccepted} = true)::int`,
            points: sql<string>`coalesce(sum(case when ${activityEvents.isAccepted} = true then ${activityEvents.pointsAwarded} else 0 end), 0)::text`,
          })
          .from(activityEvents)
          .where(eq(activityEvents.actorHash, actorHash));

        let thisGroupPts = 0;
        let thisGroupMsgs = 0;
        if (isGroupChat) {
          const grp = await params.ensureGroupRegistered(String(chat.id));
          if (grp) {
            const [uStat] = await db
              .select()
              .from(groupUserStats)
              .where(and(eq(groupUserStats.groupId, grp.id), eq(groupUserStats.telegramUserId, String(tgUser.id))))
              .limit(1);
            thisGroupPts = Number((uStat?.rankingPoints ?? 0) + (uStat?.gamePoints ?? 0));
            thisGroupMsgs = uStat?.messagesCount ?? 0;
          }
        }

        replyText = formatBotCard({
          theme: 'ranking',
          title: `${parsed.command === 'myscore' ? 'My Score' : 'My Verified Stats'} — ${tgUser.first_name}`,
          lines: [
            `• Global Verified Ranking Points: <b>${Number(totals?.points ?? 0).toFixed(2)} pts</b>`,
            `• Verified Ranking Events: <b>${(totals?.events ?? 0).toLocaleString()}</b>`,
            isGroupChat
              ? `• This Group Score: <b>${thisGroupPts.toFixed(2)} pts</b> (${thisGroupMsgs} tracked msgs)`
              : '',
            `• Wallet Level &amp; XP: <b>Lv.${walletProf.level}</b> (${walletProf.xp.toLocaleString()} XP · ${walletProf.coins.toLocaleString()} 🪙)`,
          ].filter(Boolean),
        });
        break;
      }

      case 'rankhistory': {
        const targetGroup = await resolveGroupFromArgOrContext({
          query: rawArgsText,
          chat,
          ensureGroupRegistered: params.ensureGroupRegistered,
        });
        if (!targetGroup) {
          replyText =
            '<b>Rank History</b>\nRun <code>/rankhistory</code> inside a verified group or pass a group name: <code>/rankhistory @groupusername</code>.';
          break;
        }

        const snaps = await db
          .select()
          .from(rankingSnapshots)
          .where(eq(rankingSnapshots.groupId, targetGroup.id))
          .orderBy(desc(rankingSnapshots.capturedAt))
          .limit(10);

        if (snaps.length === 0) {
          replyText = [
            `<b>Rank History — ${escapeHtml(targetGroup.title)}</b>`,
            '',
            'No historical ranking snapshots have been captured for this group yet.',
            `Current Verified Rank: <b>${targetGroup.allTimeRank ? `#${targetGroup.allTimeRank}` : 'Unranked'}</b> (${Number(targetGroup.allTimeScore).toFixed(2)} pts).`,
            '<i>Admins can capture a fresh snapshot anytime using <code>/refreshrank</code>.</i>',
          ].join('\n');
        } else {
          const lines = [`<b>Verified Rank History — ${escapeHtml(targetGroup.title)}</b>`, ''];
          for (const s of snaps) {
            const ts = s.capturedAt.toISOString().replace('T', ' ').slice(0, 16);
            const delta =
              s.previousRank && s.previousRank !== s.rank
                ? s.rank < s.previousRank
                  ? ` ▲${s.previousRank - s.rank}`
                  : ` ▼${s.rank - s.previousRank}`
                : '';
            lines.push(
              `• <code>${ts}</code> [${escapeHtml(s.periodType)}] — <b>#${s.rank}</b>${delta} · <code>${Number(s.totalScore).toFixed(2)}</code> pts (${s.memberCount} members)`
            );
          }
          replyText = lines.join('\n');
        }
        break;
      }

      case 'compare': {
        let g1: typeof groups.$inferSelect | null = null;
        let g2: typeof groups.$inferSelect | null = null;

        if (args.length >= 2) {
          g1 = await resolveGroupFromArgOrContext({
            query: args[0],
            chat,
            ensureGroupRegistered: params.ensureGroupRegistered,
          });
          g2 = await resolveGroupFromArgOrContext({
            query: args.slice(1).join(' '),
            chat,
            ensureGroupRegistered: params.ensureGroupRegistered,
          });
        } else {
          const top2 = await db
            .select()
            .from(groups)
            .where(eq(groups.isActive, true))
            .orderBy(desc(groups.allTimeScore), desc(groups.memberCount))
            .limit(2);
          g1 = top2[0] ?? null;
          g2 = top2[1] ?? null;
        }

        if (!g1 || !g2) {
          replyText =
            '<b>Group Comparison</b>\nAt least two verified groups are required to compare.\nUsage: <code>/compare &lt;group1_id_or_@user&gt; &lt;group2_id_or_@user&gt;</code>';
          break;
        }

        const g1Net = g1.totalVerifiedJoins - g1.totalVerifiedLeaves;
        const g2Net = g2.totalVerifiedJoins - g2.totalVerifiedLeaves;

        replyText = [
          '<b>Verified Group Comparison</b>',
          '',
          `<b>A: ${escapeHtml(g1.title)}</b>`,
          `• Rank: <b>${g1.allTimeRank ? `#${g1.allTimeRank}` : 'Unranked'}</b> · Score: <code>${Number(g1.allTimeScore).toFixed(2)}</code> pts`,
          `• Members: <b>${g1.memberCount.toLocaleString()}</b> · Net Growth: <b>${g1Net >= 0 ? `+${g1Net}` : g1Net}</b>`,
          `• Events: <b>${g1.totalVerifiedEvents.toLocaleString()}</b> · Level: <b>Lv.${g1.level}</b> (${g1.xp.toLocaleString()} XP)`,
          '',
          `<b>B: ${escapeHtml(g2.title)}</b>`,
          `• Rank: <b>${g2.allTimeRank ? `#${g2.allTimeRank}` : 'Unranked'}</b> · Score: <code>${Number(g2.allTimeScore).toFixed(2)}</code> pts`,
          `• Members: <b>${g2.memberCount.toLocaleString()}</b> · Net Growth: <b>${g2Net >= 0 ? `+${g2Net}` : g2Net}</b>`,
          `• Events: <b>${g2.totalVerifiedEvents.toLocaleString()}</b> · Level: <b>Lv.${g2.level}</b> (${g2.xp.toLocaleString()} XP)`,
          '',
          `<i>Score Difference:</i> <b>${Math.abs(Number(g1.allTimeScore) - Number(g2.allTimeScore)).toFixed(2)} pts</b> · <i>Member Difference:</i> <b>${Math.abs(g1.memberCount - g2.memberCount).toLocaleString()}</b>`,
        ].join('\n');
        break;
      }

      case 'refreshrank': {
        const actor = await getTelegramActorContext(
          params.message.from?.id,
          params.message.from?.username
        );
        let authorized = actor.isAdmin;
        if (!authorized && isGroupChat && params.message.from?.id) {
          const check = await isTelegramChatAdministrator(chat.id, params.message.from.id);
          authorized = check.isAdmin;
        }

        if (!authorized) {
          replyText =
            '<b>Administrator Access Required</b>\nOnly group administrators or platform administrators may run <code>/refreshrank</code>.';
          break;
        }

        let syncedGroupTitle: string | null = null;
        if (isGroupChat) {
          const verified = await verifyAndFetchTelegramGroup(String(chat.id));
          if (verified.ok) {
            const g = verified.group;
            const now = new Date();
            const existing = await db
              .select({ id: groups.id })
              .from(groups)
              .where(eq(groups.telegramChatId, g.telegramChatId))
              .limit(1);
            if (existing.length > 0) {
              await db
                .update(groups)
                .set({
                  title: g.title,
                  username: g.username,
                  memberCount: g.memberCount,
                  botStatus: g.botStatus,
                  canPinMessages: g.canPinMessages,
                  canDeleteMessages: g.canDeleteMessages,
                  canRestrictMembers: g.canRestrictMembers,
                  isActive: true,
                  lastSyncedAt: now,
                  updatedAt: now,
                })
                .where(eq(groups.id, existing[0].id));
              await syncGroupXpAndAchievements(existing[0].id);
              syncedGroupTitle = g.title;
            }
          }
        }

        let capturedCount = 0;
        if (params.refreshPlatformRanks) {
          const snap = await params.refreshPlatformRanks();
          capturedCount = snap.capturedCount;
        }

        replyText = [
          '<b>Rankings Refreshed (Live Database)</b>',
          '',
          syncedGroupTitle
            ? `• Synced Telegram API metadata for <b>${escapeHtml(syncedGroupTitle)}</b>.`
            : '• Recalculated live ranks across all active verified groups.',
          `• Ranking Snapshot Recorded: <b>${capturedCount}</b> group(s).`,
          'Use <code>/leaderboard</code> or <code>/rank</code> to inspect updated standings.',
        ].join('\n');
        break;
      }

      // ============================================================
      // 3. GROUP MANAGEMENT COMMANDS (9 remaining; addgroup/groups in broadcast-commands)
      // ============================================================
      case 'groupstats': {
        const targetGroup = await resolveGroupFromArgOrContext({
          query: rawArgsText,
          chat,
          ensureGroupRegistered: params.ensureGroupRegistered,
        });
        if (!targetGroup) {
          replyText =
            '<b>Group Stats</b>\nRun <code>/groupstats</code> inside a verified group or pass a group name/username: <code>/groupstats @groupusername</code>.';
          break;
        }
        const periods = getPeriodKeysUtc(new Date());
        const [[todayRow], [integrityRow]] = await Promise.all([
          db
            .select()
            .from(dailyScores)
            .where(and(eq(dailyScores.groupId, targetGroup.id), eq(dailyScores.scoreDate, periods.scoreDate)))
            .limit(1),
          db
            .select({
              accepted: sql<number>`count(*) filter (where ${activityEvents.isAccepted} = true)::int`,
              rejected: sql<number>`count(*) filter (where ${activityEvents.isAccepted} = false)::int`,
            })
            .from(activityEvents)
            .where(eq(activityEvents.groupId, targetGroup.id)),
        ]);

        const netGrowth = targetGroup.memberCount - targetGroup.baselineMemberCount;
        replyText = [
          `<b>Group Statistics — ${escapeHtml(targetGroup.title)}</b>`,
          '',
          `• Global Rank: <b>${targetGroup.allTimeRank ? `#${targetGroup.allTimeRank}` : 'Unranked'}</b> · Score: <code>${Number(targetGroup.allTimeScore).toFixed(2)}</code> pts`,
          `• Members: <b>${targetGroup.memberCount.toLocaleString()}</b> (Baseline: ${targetGroup.baselineMemberCount.toLocaleString()}, Net: ${netGrowth >= 0 ? `+${netGrowth}` : netGrowth})`,
          `• Verified Joins / Leaves: <b>+${targetGroup.totalVerifiedJoins}</b> / <b>-${targetGroup.totalVerifiedLeaves}</b>`,
          `• Today (${periods.scoreDate} UTC): <b>${todayRow?.messageCount ?? 0}</b> msgs · <b>${todayRow?.activeParticipants ?? 0}</b> active · <b>${todayRow?.rejectedSpamCount ?? 0}</b> spam blocked`,
          `• Integrity: <b>${integrityRow?.accepted ?? 0}</b> accepted · <b>${integrityRow?.rejected ?? 0}</b> filtered`,
          `• Bot Role: <b>${escapeHtml(targetGroup.botStatus)}</b> · Pin=${targetGroup.canPinMessages ? 'Yes' : 'No'} · Delete=${targetGroup.canDeleteMessages ? 'Yes' : 'No'}`,
        ].join('\n');
        break;
      }

      case 'growth': {
        const targetGroup = await resolveGroupFromArgOrContext({
          query: rawArgsText,
          chat,
          ensureGroupRegistered: params.ensureGroupRegistered,
        });
        if (!targetGroup) {
          replyText =
            '<b>Member Growth</b>\nRun <code>/growth</code> inside a verified group or pass a group name: <code>/growth @groupusername</code>.';
          break;
        }
        const recentDaily = await db
          .select()
          .from(dailyScores)
          .where(eq(dailyScores.groupId, targetGroup.id))
          .orderBy(desc(dailyScores.scoreDate))
          .limit(7);

        const netFromBaseline = targetGroup.memberCount - targetGroup.baselineMemberCount;
        const lines = [
          `<b>Verified Growth — ${escapeHtml(targetGroup.title)}</b>`,
          '',
          `• Current Members (Telegram API): <b>${targetGroup.memberCount.toLocaleString()}</b>`,
          `• Baseline Members: <b>${targetGroup.baselineMemberCount.toLocaleString()}</b> (${netFromBaseline >= 0 ? `+${netFromBaseline}` : netFromBaseline})`,
          `• Verified Joins / Leaves (All-Time): <b>+${targetGroup.totalVerifiedJoins}</b> / <b>-${targetGroup.totalVerifiedLeaves}</b>`,
        ];

        if (recentDaily.length > 0) {
          lines.push('', '<b>Recent Daily Join/Leave Log:</b>');
          for (const d of recentDaily) {
            lines.push(
              `• <code>${d.scoreDate}</code>: +${d.verifiedJoins} joins / -${d.verifiedLeaves} leaves (${Number(d.growthPoints).toFixed(1)} growth pts)`
            );
          }
        } else {
          lines.push('', '<i>No daily growth events recorded yet. Ensure the bot is a Group Admin to receive chat_member join/leave updates.</i>');
        }
        replyText = lines.join('\n');
        break;
      }

      case 'activity': {
        if (isGroupChat) {
          const arg0 = (args[0] || '').trim();
          const hasReplyUser = Boolean(params.message.reply_to_message?.from?.id);
          const isNumericUserArg = /^\d{4,20}$/.test(arg0);
          let isAtUsernameMember = false;
          if (/^@[a-z0-9_]{3,64}$/i.test(arg0)) {
            const cleanUsername = arg0.slice(1).toLowerCase();
            const [matchedGroup] = await db
              .select({ id: groups.id })
              .from(groups)
              .where(sql`lower(${groups.username}) = ${cleanUsername}`)
              .limit(1);
            if (!matchedGroup) {
              isAtUsernameMember = true;
            }
          }
          if (hasReplyUser || isNumericUserArg || isAtUsernameMember) {
            const actRes = await handleSecurityProCommand({
              updateId: params.updateId,
              command: 'useractivity',
              args,
              rawArgsText,
              message: params.message as BroadcastCommandMessage,
              ensureGroupRegistered: params.ensureGroupRegistered,
            });
            if (actRes.handled) {
              return {
                isCommand: true,
                handled: true,
                failed: Boolean(actRes.failed),
                reason: actRes.reason,
                command: 'activity',
                replyMessageId: actRes.replyMessageId,
              };
            }
          }
        }
        const targetGroup = await resolveGroupFromArgOrContext({
          query: rawArgsText,
          chat,
          ensureGroupRegistered: params.ensureGroupRegistered,
        });
        if (!targetGroup) {
          replyText =
            '<b>Group Activity</b>\nRun <code>/activity</code> inside a verified group or pass a group name: <code>/activity @groupusername</code>.';
          break;
        }
        const periods = getPeriodKeysUtc(new Date());
        const [dRow, wRow, mRow] = await Promise.all([
          db
            .select()
            .from(dailyScores)
            .where(and(eq(dailyScores.groupId, targetGroup.id), eq(dailyScores.scoreDate, periods.scoreDate)))
            .limit(1),
          db
            .select()
            .from(weeklyScores)
            .where(and(eq(weeklyScores.groupId, targetGroup.id), eq(weeklyScores.scoreWeek, periods.scoreWeek)))
            .limit(1),
          db
            .select()
            .from(monthlyScores)
            .where(and(eq(monthlyScores.groupId, targetGroup.id), eq(monthlyScores.scoreMonth, periods.scoreMonth)))
            .limit(1),
        ]);

        replyText = [
          `<b>Verified Activity — ${escapeHtml(targetGroup.title)}</b>`,
          '',
          `• Today (${periods.scoreDate}): <b>${dRow[0]?.messageCount ?? 0}</b> messages · <b>${dRow[0]?.activeParticipants ?? 0}</b> active users`,
          `• This Week (${periods.scoreWeek}): <b>${wRow[0]?.messageCount ?? 0}</b> messages · <b>${wRow[0]?.activeParticipants ?? 0}</b> unique active users`,
          `• This Month (${periods.scoreMonth}): <b>${mRow[0]?.messageCount ?? 0}</b> messages · <b>${mRow[0]?.activeParticipants ?? 0}</b> unique active users`,
          `• All-Time Verified Events: <b>${targetGroup.totalVerifiedEvents.toLocaleString()}</b>`,
          `• Last Verified Event: ${targetGroup.lastEventAt ? `<code>${targetGroup.lastEventAt.toISOString().replace('T', ' ').slice(0, 19)} UTC</code>` : '<i>None recorded yet</i>'}`,
        ].join('\n');
        break;
      }

      case 'health': {
        const targetGroup = await resolveGroupFromArgOrContext({
          query: rawArgsText,
          chat,
          ensureGroupRegistered: params.ensureGroupRegistered,
        });
        if (!targetGroup) {
          replyText =
            '<b>Group Health Diagnostics</b>\nRun <code>/health</code> inside a verified group or pass a group name: <code>/health @groupusername</code>.';
          break;
        }

        const report = await computeGroupHealth(targetGroup);
        const statusIcon =
          report.status === 'healthy' ? '✅' : report.status === 'attention' ? '⚠️' : '❌';
        const lines = [
          `<b>Group Health Check — ${escapeHtml(targetGroup.title)}</b>`,
          `Overall Status: ${statusIcon} <b>${report.status.toUpperCase()}</b>`,
          '',
        ];
        for (const chk of report.checks) {
          const icon = chk.status === 'pass' ? '✅' : chk.status === 'warn' ? '⚠️' : '❌';
          lines.push(`${icon} <b>${escapeHtml(chk.label)}:</b> ${escapeHtml(chk.detail)}`);
        }
        lines.push(
          '',
          `<i>7-Day Metrics:</i> ${report.metrics.eventsLast7Days} events · ${report.metrics.spamRejectionRatePct}% spam filtered`
        );
        replyText = lines.join('\n');
        break;
      }

      case 'rules': {
        if (!isGroupChat) {
          replyText =
            '<b>Group Rules</b>\n\nSend <code>/rules</code> inside a verified Telegram group to view that group’s configured rules.\nGroup admins can set rules with <code>/rules set &lt;rules text&gt;</code>.';
          break;
        }
        const group = await params.ensureGroupRegistered(String(chat.id));
        if (!group) {
          replyText = 'This group is not yet verified in KRISH GROUP RANKING PRO.';
          break;
        }
        if (args[0]?.toLowerCase() === 'set') {
          const perm = await canManageGroupSettings({
            chatId: chat.id,
            userId: params.message.from?.id,
            username: params.message.from?.username,
            senderChatId: params.message.sender_chat?.id,
          });
          if (!perm.allowed) {
            replyText =
              '<b>Group Admin Required</b>\nOnly group administrators or platform admins may update group rules.';
            break;
          }
          const newRules = rawArgsText.replace(/^set\s*/i, '').trim();
          if (!newRules) {
            replyText = '<b>Usage:</b> <code>/rules set 1. Be respectful. 2. No spam.</code>';
            break;
          }
          await updateGroupSettings(group.id, { rulesText: newRules }, perm.actorUid ?? null);
          replyText = `<b>Group Rules Updated for ${escapeHtml(group.title)}</b>\n\n${escapeHtml(newRules)}`;
        } else {
          const settings = await getOrCreateGroupSettings(group.id);
          replyText = settings.rulesText
            ? `<b>Rules for ${escapeHtml(group.title)}</b>\n\n${escapeHtml(settings.rulesText)}`
            : `<b>Rules for ${escapeHtml(group.title)}</b>\n\nNo custom rules configured yet. Group admins can set rules using <code>/rules set &lt;rules text&gt;</code> or from the web dashboard.`;
        }
        break;
      }

      case 'welcome':
      case 'goodbye': {
        if (!isGroupChat) {
          replyText = `<b>Group ${parsed.command === 'welcome' ? 'Welcome' : 'Goodbye'} Automation</b>\n\nRun <code>/${parsed.command}</code> inside a verified Telegram group.\nUsage: <code>/${parsed.command} [on|off|set &lt;message with {user} and {group}&gt;]</code>`;
          break;
        }
        const group = await params.ensureGroupRegistered(String(chat.id));
        if (!group) {
          replyText = 'This group is not yet verified in KRISH GROUP RANKING PRO.';
          break;
        }
        const current = await getOrCreateGroupSettings(group.id);
        const sub = (args[0] || '').toLowerCase();

        if (!sub) {
          const isWelcome = parsed.command === 'welcome';
          replyText = [
            `<b>${isWelcome ? 'Welcome' : 'Goodbye'} Settings — ${escapeHtml(group.title)}</b>`,
            '',
            `• Status: <b>${(isWelcome ? current.welcomeEnabled : current.goodbyeEnabled) ? 'ENABLED' : 'OFF'}</b>`,
            `• Template: <code>${escapeHtml(isWelcome ? current.welcomeMessage : current.goodbyeMessage)}</code>`,
            '',
            `<i>Admin Usage:</i> <code>/${parsed.command} on</code> · <code>/${parsed.command} off</code> · <code>/${parsed.command} set Welcome {user} to {group}!</code>`,
          ].join('\n');
          break;
        }

        const perm = await canManageGroupSettings({
          chatId: chat.id,
          userId: params.message.from?.id,
          username: params.message.from?.username,
          senderChatId: params.message.sender_chat?.id,
        });
        if (!perm.allowed) {
          replyText = `<b>Group Admin Required</b>\nOnly group administrators or platform admins may modify <code>/${parsed.command}</code> settings.`;
          break;
        }

        if (sub === 'on' || sub === 'off') {
          const enabled = sub === 'on';
          const updated = await updateGroupSettings(
            group.id,
            parsed.command === 'welcome'
              ? { welcomeEnabled: enabled }
              : { goodbyeEnabled: enabled },
            perm.actorUid ?? null
          );
          replyText = `<b>${parsed.command === 'welcome' ? 'Welcome' : 'Goodbye'} Messages ${enabled ? 'ENABLED' : 'DISABLED'}</b> for <b>${escapeHtml(group.title)}</b>.\nTemplate: <code>${escapeHtml(parsed.command === 'welcome' ? updated.welcomeMessage : updated.goodbyeMessage)}</code>`;
        } else if (sub === 'set') {
          const template = rawArgsText.replace(/^set\s*/i, '').trim();
          if (!template) {
            replyText = `<b>Usage:</b> <code>/${parsed.command} set Hello {user}, welcome to {group}!</code>`;
            break;
          }
          const updated = await updateGroupSettings(
            group.id,
            parsed.command === 'welcome'
              ? { welcomeEnabled: true, welcomeMessage: template }
              : { goodbyeEnabled: true, goodbyeMessage: template },
            perm.actorUid ?? null
          );
          replyText = `<b>${parsed.command === 'welcome' ? 'Welcome' : 'Goodbye'} Message Saved &amp; Enabled</b>\nNew Template: <code>${escapeHtml(parsed.command === 'welcome' ? updated.welcomeMessage : updated.goodbyeMessage)}</code>`;
        } else {
          replyText = `<b>Usage:</b> <code>/${parsed.command} [on|off|set &lt;template&gt;]</code>`;
        }
        break;
      }

      case 'antispam': {
        if (!isGroupChat) {
          replyText = [
            `╭━━〔 ୨୧ <b>ANTI-SPAM PROTECTION</b> ୨୧ 〕━━╮`,
            `🫧 Run <code>/antispam [on|off|status]</code> inside a verified Telegram group.`,
            `💡 Also configure <code>/spamlimit</code> &amp; <code>/spamaction delete|warn|mute</code>.`,
            `╰━━〔 ✧ KRISH GROUP RANKING PRO ✧ 〕━━╯`,
          ].join('\n');
          break;
        }
        const group = await params.ensureGroupRegistered(String(chat.id));
        if (!group) {
          replyText = 'This group is not yet verified in KRISH GROUP RANKING PRO.';
          break;
        }
        const [current, protCfg, botAudit] = await Promise.all([
          getOrCreateGroupSettings(group.id),
          getGroupProtectionConfig(String(chat.id)),
          verifyAndSyncBotGroupPermissions(group, String(chat.id)),
        ]);
        const sub = (args[0] || '').toLowerCase();

        if (!sub || sub === 'status') {
          const warnNote =
            !botAudit.canDeleteMessages || !botAudit.canRestrictMembers
              ? `⚠️ <b>Bot Perm Note:</b> Delete=${botAudit.canDeleteMessages ? '✅' : '❌'} · Restrict=${botAudit.canRestrictMembers ? '✅' : '❌'}`
              : '';
          replyText = [
            `╭━━〔 ୨୧ <b>ANTI-SPAM STATUS</b> ୨୧ 〕━━╮`,
            `🏷️ <b>Group:</b> ${escapeHtml(group.title)}`,
            `🛡️ <b>Master Shield (/protection):</b> <b>${protCfg.protectionEnabled ? 'ACTIVE ✅' : 'PAUSED 🔴'}</b>`,
            `🫧 <b>Anti-Spam Engine:</b> <b>${current.antiSpamEnabled ? 'ENABLED ✅' : 'DISABLED ❌'}</b>`,
            `🔁 <b>Repeat Trigger:</b> ≥ <b>${protCfg.spamMaxRepeats}x</b> within <b>${protCfg.spamWindowSeconds}s</b>`,
            `⚡ <b>Configured Action:</b> <code>${protCfg.spamAction}</code>`,
            warnNote,
            '',
            `💡 <code>/antispam on|off|status</code> · <code>/spamaction delete|warn|mute</code> · <code>/spamlimit</code>`,
            `╰━━〔 ✧ KRISH GROUP RANKING PRO ✧ 〕━━╯`,
          ]
            .filter(Boolean)
            .join('\n');
          break;
        }

        const perm = await canManageGroupSettings({
          chatId: chat.id,
          userId: params.message.from?.id,
          username: params.message.from?.username,
          senderChatId: params.message.sender_chat?.id,
        });
        if (!perm.allowed) {
          replyText = [
            `╭━━〔 ୨୧ <b>ADMIN ACCESS REQUIRED</b> ୨୧ 〕━━╮`,
            `🔒 Only Group Administrators or Platform Admins may toggle <code>/antispam</code>.`,
            `╰━━〔 ✧ KRISH GROUP RANKING PRO ✧ 〕━━╯`,
          ].join('\n');
          break;
        }
        if (sub !== 'on' && sub !== 'off') {
          replyText = '<b>Usage:</b> <code>/antispam [on|off|status]</code>';
          break;
        }
        await updateGroupSettings(group.id, { antiSpamEnabled: sub === 'on' }, perm.actorUid ?? null);
        await updateGroupMessagePolicy({
          groupId: group.id,
          telegramChatId: String(chat.id),
          patch: { antiSpamEnabled: sub === 'on' },
          updatedByUid: perm.actorUid ?? null,
          updatedByTelegramId: params.message.from?.id ? String(params.message.from.id) : null,
        });
        await logModerationAction({
          groupId: group.id,
          telegramChatId: String(chat.id),
          action: sub === 'on' ? 'antispam_on' : 'antispam_off',
          actorTelegramId: params.message.from?.id ? String(params.message.from.id) : null,
          actorName: params.message.from?.first_name || 'Admin',
          reason: `Telegram /antispam ${sub}`,
        });
        const warnLine =
          sub === 'on' && !botAudit.canDeleteMessages
            ? `⚠️ <i>Promote the bot with Delete Messages right so spam is removed automatically.</i>`
            : '';
        replyText = [
          `╭━━〔 ୨୧ <b>ANTI-SPAM ${sub === 'on' ? 'ENABLED ✅' : 'DISABLED ❌'}</b> ୨୧ 〕━━╮`,
          `🏷️ <b>Group:</b> ${escapeHtml(group.title)}`,
          `🫧 <b>Anti-Spam:</b> <b>${sub === 'on' ? 'ON' : 'OFF'}</b> · Action: <code>${protCfg.spamAction}</code>`,
          warnLine,
          `╰━━〔 ✧ KRISH GROUP RANKING PRO ✧ 〕━━╯`,
        ]
          .filter(Boolean)
          .join('\n');
        break;
      }

      // ============================================================
      // 4. CHANNEL MANAGEMENT (2 remaining; addchannel/channels in broadcast-commands)
      // ============================================================
      case 'channelstats': {
        const ch = await resolveChannelFromArg(rawArgsText);
        if (!ch) {
          replyText =
            '<b>Channel Statistics</b>\nNo registered Telegram channel matched your query. Use <code>/channels</code> to view registered channels or <code>/addchannel @yourchannel</code> to connect one.';
          break;
        }
        const [deliveryAgg] = await db
          .select({
            sent: sql<number>`count(*) filter (where ${broadcastRecipients.status} = 'sent')::int`,
            failed: sql<number>`count(*) filter (where ${broadcastRecipients.status} = 'failed')::int`,
            pinned: sql<number>`count(*) filter (where ${broadcastRecipients.pinned} = true)::int`,
          })
          .from(broadcastRecipients)
          .where(
            and(
              eq(broadcastRecipients.destinationType, 'channel'),
              eq(broadcastRecipients.telegramChatId, ch.telegramChatId)
            )
          );

        replyText = [
          `<b>Channel Statistics — ${escapeHtml(ch.title)}</b>`,
          ch.username ? `@${escapeHtml(ch.username)}` : `Chat ID: <code>${escapeHtml(ch.telegramChatId)}</code>`,
          '',
          `• Subscribers (Telegram API): <b>${ch.memberCount.toLocaleString()}</b>`,
          `• Bot Role: <b>${escapeHtml(ch.botStatus)}</b> · Active: <b>${ch.isActive ? 'Yes' : 'No'}</b>`,
          `• Permissions: Post=<b>${ch.canPostMessages ? 'Verified' : 'Missing'}</b> · Pin=<b>${ch.canPinMessages ? 'Verified' : 'No'}</b>`,
          `• Channel Broadcasts: <b>${deliveryAgg?.sent ?? 0}</b> sent · <b>${deliveryAgg?.failed ?? 0}</b> failed · <b>${deliveryAgg?.pinned ?? 0}</b> pinned`,
          `• Last Synced: ${ch.lastSyncedAt ? `<code>${ch.lastSyncedAt.toISOString().replace('T', ' ').slice(0, 19)} UTC</code>` : '<i>Never</i>'}`,
        ].join('\n');
        break;
      }

      case 'verifychannel': {
        const actor = await getTelegramActorContext(
          params.message.from?.id,
          params.message.from?.username
        );
        if (!actor.isAdmin && !actor.profile) {
          replyText =
            '<b>Authorization Required</b>\nOnly verified administrators or linked channel owners may run <code>/verifychannel</code>.';
          break;
        }
        const ch = await resolveChannelFromArg(rawArgsText);
        if (!ch) {
          replyText =
            '<b>Channel Not Found</b>\nSpecify a registered channel ID or @username: <code>/verifychannel @yourchannel</code>. To add a new channel, use <code>/addchannel @yourchannel</code>.';
          break;
        }
        if (!actor.isAdmin && ch.registeredByUid !== actor.profileUid) {
          replyText =
            '<b>Access Denied</b>\nYou may only verify channels owned by your account.';
          break;
        }

        const synced = await syncChannelStatus(ch.id);
        if (!synced.ok) {
          replyText = `<b>Channel Verification Failed</b>\n${escapeHtml(synced.error)}`;
        } else {
          const p = synced.permissionCheck;
          replyText = [
            `<b>Live Channel Verification — ${escapeHtml(synced.channel.title)}</b>`,
            '',
            `• Accessible via Telegram API: <b>${p.ok ? 'Yes' : 'No'}</b>`,
            `• Bot Status: <b>${escapeHtml(synced.channel.botStatus)}</b>`,
            `• Can Post Messages: <b>${synced.channel.canPostMessages ? '✅ Verified' : '❌ Missing'}</b>`,
            `• Can Pin Messages: <b>${synced.channel.canPinMessages ? '✅ Verified' : '⚠️ Not granted'}</b>`,
            p.error ? `• Diagnostic Note: <i>${escapeHtml(p.error)}</i>` : '',
          ]
            .filter(Boolean)
            .join('\n');
        }
        break;
      }

      // ============================================================
      // 6. REWARDS COMMANDS (5)
      // ============================================================
      case 'level': {
        const msgFrom = params.message.from;
        const userProf = msgFrom?.id
          ? await ensureLiveEconomyProfile({
              id: msgFrom.id,
              first_name: msgFrom.first_name,
              last_name: msgFrom.last_name,
              username: msgFrom.username,
            })
          : null;
        const userLv = userProf ? computeLiveLevelProgress(userProf.xp) : null;
        const targetGroup = await resolveGroupFromArgOrContext({
          query: rawArgsText,
          chat,
          ensureGroupRegistered: params.ensureGroupRegistered,
        });

        const sections: string[] = [];
        if (userProf && userLv) {
          sections.push(
            `<b>Personal Level — ${escapeHtml(userProf.nickname || userProf.firstName)}</b>`,
            `• Current Level: <b>Level ${userLv.level}</b>`,
            `• Live Stored XP: <b>${userLv.xp.toLocaleString()} XP</b>`,
            `• Progress: <code>${userLv.progressBar}</code> <b>${userLv.progressPct}%</b>`,
            `• Next Level (${userLv.level + 1}): <b>${userLv.xpRequiredForNext.toLocaleString()} XP</b> remaining (target ${userLv.nextLevelXp.toLocaleString()} XP)`
          );
        }

        if (targetGroup) {
          await syncGroupXpAndAchievements(targetGroup.id);
          const info = computeGroupXpAndLevel({
            allTimeScore: Number(targetGroup.allTimeScore),
            totalVerifiedEvents: targetGroup.totalVerifiedEvents,
            totalVerifiedJoins: targetGroup.totalVerifiedJoins,
            memberCount: targetGroup.memberCount,
          });
          const remaining = Math.max(0, info.nextLevelXp - info.xp);
          if (sections.length > 0) sections.push('');
          sections.push(
            `<b>Group Level — ${escapeHtml(targetGroup.title)}</b>`,
            `• Group Level: <b>Level ${info.level}</b> (${info.xp.toLocaleString()} XP)`,
            `• Progress: <code>[${buildProgressBar(info.levelProgressPct)}]</code> <b>${info.levelProgressPct}%</b> (${remaining.toLocaleString()} XP to Lv.${info.level + 1})`,
            `• Trophy Tier: <b>${formatTrophyLabel(getTrophyTier(targetGroup.allTimeRank))}</b>`
          );
        }

        replyText =
          sections.length > 0
            ? sections.join('\n')
            : '<b>Level Progress</b>\nRun <code>/level</code> inside a verified group or DM to view your live level &amp; XP.';
        break;
      }

      case 'xp': {
        const msgFrom = params.message.from;
        const userProf = msgFrom?.id
          ? await ensureLiveEconomyProfile({
              id: msgFrom.id,
              first_name: msgFrom.first_name,
              last_name: msgFrom.last_name,
              username: msgFrom.username,
            })
          : null;
        const userLv = userProf ? computeLiveLevelProgress(userProf.xp) : null;
        const targetGroup = await resolveGroupFromArgOrContext({
          query: rawArgsText,
          chat,
          ensureGroupRegistered: params.ensureGroupRegistered,
        });

        const sections: string[] = [];
        if (userProf && userLv) {
          sections.push(
            `<b>Personal Live XP — ${escapeHtml(userProf.nickname || userProf.firstName)}</b>`,
            `• Live XP: <b>${userLv.xp.toLocaleString()} XP</b> (<b>Level ${userLv.level}</b>)`,
            `• Next Level (${userLv.level + 1}) Target: <b>${userLv.nextLevelXp.toLocaleString()} XP</b> (<code>${userLv.xpRequiredForNext.toLocaleString()} XP</code> remaining · <b>${userLv.progressPct}%</b>)`,
            `• Formula: <code>Level = floor(sqrt(XP / 50)) + 1</code>`
          );
        }

        if (targetGroup) {
          const scorePart = Math.max(0, Math.round(Number(targetGroup.allTimeScore) * 10));
          const eventPart = Math.max(0, targetGroup.totalVerifiedEvents * 2);
          const joinPart = Math.max(0, targetGroup.totalVerifiedJoins * 5);
          const memberPart = Math.max(0, Math.min(targetGroup.memberCount, 5000));
          const info = computeGroupXpAndLevel({
            allTimeScore: Number(targetGroup.allTimeScore),
            totalVerifiedEvents: targetGroup.totalVerifiedEvents,
            totalVerifiedJoins: targetGroup.totalVerifiedJoins,
            memberCount: targetGroup.memberCount,
          });
          if (sections.length > 0) sections.push('');
          sections.push(
            `<b>Verified Group XP — ${escapeHtml(targetGroup.title)}</b>`,
            `• Total Group XP: <b>${info.xp.toLocaleString()} XP</b> (<b>Level ${info.level}</b>)`,
            `• Score (×10): <b>${scorePart.toLocaleString()}</b> · Events (×2): <b>${eventPart.toLocaleString()}</b> · Joins (×5): <b>${joinPart.toLocaleString()}</b> · Members: <b>${memberPart.toLocaleString()}</b>`
          );
        }

        replyText =
          sections.length > 0
            ? sections.join('\n')
            : '<b>XP Breakdown</b>\nRun <code>/xp</code> inside a verified group or DM to inspect your live XP.';
        break;
      }

      case 'badges':
      case 'achievements': {
        const targetGroup = await resolveGroupFromArgOrContext({
          query: rawArgsText,
          chat,
          ensureGroupRegistered: params.ensureGroupRegistered,
        });

        if (!targetGroup) {
          const allUnlocked = await db
            .select({
              title: achievements.title,
              tier: achievements.tier,
              unlockedAt: achievements.unlockedAt,
              groupTitle: groups.title,
            })
            .from(achievements)
            .innerJoin(groups, eq(achievements.groupId, groups.id))
            .orderBy(desc(achievements.unlockedAt))
            .limit(12);

          if (allUnlocked.length === 0) {
            replyText =
              '<b>Verified Badges &amp; Achievements</b>\n\nNo group achievements unlocked yet. Run inside a connected group or pass a group name: <code>/badges @groupusername</code>.';
          } else {
            const lines = ['<b>Latest Platform Achievements</b>', ''];
            for (const a of allUnlocked) {
              const icon =
                a.tier === 'platinum' ? '💎' : a.tier === 'gold' ? '🥇' : a.tier === 'silver' ? '🥈' : '🥉';
              lines.push(
                `${icon} <b>${escapeHtml(a.title)}</b> — ${escapeHtml(a.groupTitle)} (${escapeHtml(a.tier)})`
              );
            }
            replyText = lines.join('\n');
          }
          break;
        }

        await syncGroupXpAndAchievements(targetGroup.id);
        const unlocked = await db
          .select()
          .from(achievements)
          .where(eq(achievements.groupId, targetGroup.id))
          .orderBy(desc(achievements.unlockedAt));

        const lines = [
          `<b>${parsed.command === 'badges' ? 'Badges' : 'Achievements'} — ${escapeHtml(targetGroup.title)} (${unlocked.length})</b>`,
          '',
        ];
        if (unlocked.length === 0) {
          lines.push('No milestone badges unlocked yet. Keep building verified group activity!');
        } else {
          for (const a of unlocked) {
            const icon =
              a.tier === 'platinum' ? '💎' : a.tier === 'gold' ? '🥇' : a.tier === 'silver' ? '🥈' : '🥉';
            const dt = a.unlockedAt.toISOString().slice(0, 10);
            lines.push(
              `${icon} <b>${escapeHtml(a.title)}</b> [${escapeHtml(a.tier.toUpperCase())}] — <i>${escapeHtml(a.description)}</i> (${dt})`
            );
          }
        }
        replyText = lines.join('\n');
        break;
      }

      case 'trophy': {
        const targetGroup = await resolveGroupFromArgOrContext({
          query: rawArgsText,
          chat,
          ensureGroupRegistered: params.ensureGroupRegistered,
        });

        const top3 = await db
          .select()
          .from(groups)
          .where(eq(groups.isActive, true))
          .orderBy(desc(groups.allTimeScore), desc(groups.memberCount), groups.id)
          .limit(3);

        const lines: string[] = ['<b>KRISH GROUP RANKING PRO — Trophy Hall</b>', ''];
        if (targetGroup) {
          lines.push(
            `<b>Current Group:</b> ${escapeHtml(targetGroup.title)}`,
            `• Trophy Standing: <b>${formatTrophyLabel(getTrophyTier(targetGroup.allTimeRank))}</b>`,
            `• Global Rank: <b>${targetGroup.allTimeRank ? `#${targetGroup.allTimeRank}` : 'Unranked'}</b> (${Number(targetGroup.allTimeScore).toFixed(2)} pts)`,
            ''
          );
        }

        lines.push('<b>Live Global Trophy Podium (Top 3):</b>');
        if (top3.length === 0) {
          lines.push('No verified groups ranked yet.');
        } else {
          const medals = ['🏆 #1 Champion', '🥈 #2 Gold', '🥉 #3 Gold'];
          top3.forEach((g, idx) => {
            lines.push(
              `${medals[idx]} — <b>${escapeHtml(g.title)}</b> (<code>${Number(g.allTimeScore).toFixed(2)}</code> pts · ${g.memberCount.toLocaleString()} members)`
            );
          });
        }
        replyText = lines.join('\n');
        break;
      }

      // ============================================================
      // 7. REPORTS AND ANALYTICS COMMANDS (5)
      // ============================================================
      case 'stats': {
        const periods = getPeriodKeysUtc(new Date());
        const targetGroup = await resolveGroupFromArgOrContext({
          query: rawArgsText,
          chat,
          ensureGroupRegistered: params.ensureGroupRegistered,
        });

        if (targetGroup) {
          const [todayRow] = await db
            .select()
            .from(dailyScores)
            .where(and(eq(dailyScores.groupId, targetGroup.id), eq(dailyScores.scoreDate, periods.scoreDate)))
            .limit(1);

          const [integrityRow] = await db
            .select({
              accepted: sql<number>`count(*) filter (where ${activityEvents.isAccepted} = true)::int`,
              rejected: sql<number>`count(*) filter (where ${activityEvents.isAccepted} = false)::int`,
            })
            .from(activityEvents)
            .where(eq(activityEvents.groupId, targetGroup.id));

          replyText = [
            `<b>${escapeHtml(targetGroup.title)} — Verified Stats</b>`,
            '',
            `<b>Members (Telegram API):</b> ${targetGroup.memberCount.toLocaleString()} (baseline: ${targetGroup.baselineMemberCount.toLocaleString()})`,
            `<b>All-Time Score:</b> <code>${Number(targetGroup.allTimeScore).toFixed(2)}</code> pts`,
            `<b>Verified Joins / Leaves:</b> +${targetGroup.totalVerifiedJoins} / -${targetGroup.totalVerifiedLeaves}`,
            '',
            `<b>Today (${periods.scoreDate} UTC):</b>`,
            `• Verified Messages: ${(todayRow?.messageCount ?? 0).toLocaleString()}`,
            `• Active Participants: ${(todayRow?.activeParticipants ?? 0).toLocaleString()}`,
            `• Spam Filtered Today: ${(todayRow?.rejectedSpamCount ?? 0).toLocaleString()}`,
            '',
            `<b>All-Time Integrity:</b> ${(integrityRow?.accepted ?? 0).toLocaleString()} accepted · ${(integrityRow?.rejected ?? 0).toLocaleString()} filtered`,
          ].join('\n');
        } else {
          const [groupTotals, channelTotals, todayTotals, integrityTotals, rulesCount] =
            await Promise.all([
              db
                .select({
                  groupCount: sql<number>`count(*)::int`,
                  totalMembers: sql<number>`coalesce(sum(${groups.memberCount}), 0)::int`,
                  totalEvents: sql<number>`coalesce(sum(${groups.totalVerifiedEvents}), 0)::int`,
                })
                .from(groups)
                .where(eq(groups.isActive, true)),
              db
                .select({
                  channelCount: sql<number>`count(*)::int`,
                  totalSubs: sql<number>`coalesce(sum(${channels.memberCount}), 0)::int`,
                })
                .from(channels)
                .where(eq(channels.isActive, true)),
              db
                .select({
                  messages: sql<number>`coalesce(sum(${dailyScores.messageCount}), 0)::int`,
                  participants: sql<number>`coalesce(sum(${dailyScores.activeParticipants}), 0)::int`,
                  spamBlocked: sql<number>`coalesce(sum(${dailyScores.rejectedSpamCount}), 0)::int`,
                })
                .from(dailyScores)
                .where(eq(dailyScores.scoreDate, periods.scoreDate)),
              db
                .select({
                  accepted: sql<number>`count(*) filter (where ${activityEvents.isAccepted} = true)::int`,
                  rejected: sql<number>`count(*) filter (where ${activityEvents.isAccepted} = false)::int`,
                })
                .from(activityEvents),
              db
                .select({ count: sql<number>`count(*)::int` })
                .from(scoreRules)
                .where(eq(scoreRules.isActive, true)),
            ]);

          replyText = [
            '<b>KRISH GROUP RANKING PRO — Platform Stats</b>',
            '',
            `<b>Verified Groups:</b> ${(groupTotals[0]?.groupCount ?? 0).toLocaleString()} (${(groupTotals[0]?.totalMembers ?? 0).toLocaleString()} members)`,
            `<b>Verified Channels:</b> ${(channelTotals[0]?.channelCount ?? 0).toLocaleString()} (${(channelTotals[0]?.totalSubs ?? 0).toLocaleString()} subscribers)`,
            `<b>All-Time Verified Events:</b> ${(groupTotals[0]?.totalEvents ?? 0).toLocaleString()}`,
            '',
            `<b>Today (${periods.scoreDate} UTC):</b>`,
            `• Verified Messages: ${(todayTotals[0]?.messages ?? 0).toLocaleString()}`,
            `• Active Participants: ${(todayTotals[0]?.participants ?? 0).toLocaleString()}`,
            `• Anti-Spam Filtered: ${(todayTotals[0]?.spamBlocked ?? 0).toLocaleString()}`,
            '',
            `<b>Event Integrity:</b> ${(integrityTotals[0]?.accepted ?? 0).toLocaleString()} accepted · ${(integrityTotals[0]?.rejected ?? 0).toLocaleString()} filtered`,
            `<b>Active Scoring Rules:</b> ${rulesCount[0]?.count ?? 0}`,
          ].join('\n');
        }
        break;
      }

      case 'reports': {
        const actor = await getTelegramActorContext(
          params.message.from?.id,
          params.message.from?.username
        );
        const allReports = await listGroupReports(undefined, 25);
        const visible = actor.isAdmin
          ? allReports
          : actor.profileUid
            ? allReports.filter((r) => r.reporterUid === actor.profileUid)
            : [];

        if (!actor.isAdmin && !actor.profileUid) {
          const openCount = allReports.filter((r) => r.status === 'open').length;
          replyText = [
            '<b>Moderation &amp; Integrity Reports</b>',
            '',
            `• Currently Open Platform Reports: <b>${openCount}</b>`,
            '• Submit a new report inside a group using: <code>/report &lt;spam|fake_activity|abuse|broken_bot|other&gt; &lt;details&gt;</code>',
          ].join('\n');
        } else if (visible.length === 0) {
          replyText =
            '<b>Moderation &amp; Integrity Reports</b>\n\nNo reports found. Submit one with <code>/report &lt;reason&gt; &lt;details&gt;</code>.';
        } else {
          const lines = [
            `<b>${actor.isAdmin ? 'All Recent Integrity Reports' : 'Your Submitted Reports'} (${visible.length})</b>`,
            '',
          ];
          for (const r of visible.slice(0, 12)) {
            lines.push(
              `• <b>#${r.id}</b> [${escapeHtml(r.status.toUpperCase())}] <b>${escapeHtml(r.groupTitle)}</b> — <code>${escapeHtml(r.reason)}</code>\n  ${escapeHtml(r.details.slice(0, 120))}`
            );
          }
          replyText = lines.join('\n');
        }
        break;
      }

      case 'report': {
        const validReasons = new Set(['spam', 'fake_activity', 'abuse', 'broken_bot', 'other']);
        let targetGroup: typeof groups.$inferSelect | null = null;
        let reason = '';
        let details = '';
        const repliedUser = params.message.reply_to_message?.from;
        const repliedMsgId = params.message.reply_to_message?.message_id;

        if (isGroupChat) {
          targetGroup = await params.ensureGroupRegistered(String(chat.id));
          const firstArgLower = (args[0] || '').toLowerCase();
          if (validReasons.has(firstArgLower) && args.length >= 2) {
            reason = firstArgLower;
            details = args.slice(1).join(' ').trim();
          } else if (repliedMsgId) {
            reason = validReasons.has(firstArgLower) ? firstArgLower : 'abuse';
            const customNote = validReasons.has(firstArgLower)
              ? args.slice(1).join(' ').trim()
              : rawArgsText.trim();
            const reportedLabel = repliedUser
              ? `${repliedUser.first_name || 'Member'}${repliedUser.username ? ` (@${repliedUser.username})` : ''} [${repliedUser.id}]`
              : `Message #${repliedMsgId}`;
            details = customNote
              ? `Reported ${reportedLabel} (msg #${repliedMsgId}): ${customNote}`
              : `Reported ${reportedLabel} (msg #${repliedMsgId})`;
          } else if (rawArgsText.trim().length >= 3) {
            reason = 'other';
            details = rawArgsText.trim();
          }
        } else {
          // Private chat: /report <group_id_or_@user> <reason> <details>
          if (args.length >= 3) {
            targetGroup = await resolveGroupFromArgOrContext({
              query: args[0],
              chat,
              ensureGroupRegistered: params.ensureGroupRegistered,
            });
            reason = (args[1] || '').toLowerCase();
            details = args.slice(2).join(' ').trim();
          }
        }

        if (!targetGroup || !validReasons.has(reason) || details.length < 3) {
          replyText = [
            `╭━━━〔 ✧ <b>GROUP REPORT GUIDE</b> ✧ 〕━━━╮`,
            `│`,
            isGroupChat
              ? `│ 🛡️ <b>Reply to any message</b> with <code>/report [reason]</code>`
              : `│ 🛡️ <b>Usage:</b> <code>/report &lt;group_id_or_@user&gt; &lt;reason&gt; &lt;details&gt;</code>`,
            isGroupChat
              ? `│ 📝 Or send: <code>/report &lt;reason&gt; &lt;details&gt;</code>`
              : `│ 📋 <b>Reasons:</b> <code>spam</code>, <code>fake_activity</code>, <code>abuse</code>, <code>broken_bot</code>, <code>other</code>`,
            `│`,
            `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━╯`,
            `୨୧ ♡ ✧ ꒰ Admin Alert System ꒱ ʚɞ`,
          ].join('\n');
          break;
        }

        const actor = await getTelegramActorContext(
          params.message.from?.id,
          params.message.from?.username
        );
        const reporterLabel =
          actor.profileEmail ||
          (params.message.from?.username
            ? `@${params.message.from.username}`
            : `tg:${params.message.from?.id ?? 'unknown'}`);

        const inserted = await submitGroupReport({
          groupId: targetGroup.id,
          reporterUid: actor.profileUid ?? null,
          reporterEmail: reporterLabel,
          reason,
          details,
        });

        await logModerationAction({
          groupId: targetGroup.id,
          telegramChatId: targetGroup.telegramChatId,
          action: 'member_report',
          targetTelegramId: repliedUser?.id ? String(repliedUser.id) : null,
          targetName: repliedUser?.first_name || (repliedMsgId ? `Message #${repliedMsgId}` : targetGroup.title),
          actorTelegramId: params.message.from?.id ? String(params.message.from.id) : null,
          actorName: params.message.from?.first_name || 'Member',
          reason: `[${reason}] ${details}`.slice(0, 240),
          telegramMessageId: repliedMsgId ?? params.message.message_id,
        });

        let adminMentions = '';
        if (isGroupChat) {
          const adminRes = await getTelegramChatAdministrators(chat.id).catch(() => ({
            ok: false as const,
            admins: [] as Array<{ user: { id: number; is_bot?: boolean; username?: string; first_name?: string } }>,
          }));
          if (adminRes.ok) {
            const tags = adminRes.admins
              .filter((a) => !a.user.is_bot)
              .slice(0, 8)
              .map((a) =>
                a.user.username
                  ? `@${escapeHtml(a.user.username)}`
                  : `<a href="tg://user?id=${a.user.id}">${escapeHtml(a.user.first_name || 'Admin')}</a>`
              );
            if (tags.length > 0) {
              adminMentions = `\n│ 👑 <b>Notified Admins:</b> ${tags.join(', ')}`;
            }
          }
        }

        const repNotify = await notifyAdminsOnGroupReport({
          group: targetGroup,
          reportId: inserted.id,
          reason,
          details,
          reporterLabel,
          reportedUserId: repliedUser?.id ?? null,
          reportedUserName: repliedUser?.first_name ?? null,
          reportedMessageId: repliedMsgId ?? null,
        });
        if (repNotify.quickActionKeyboard) {
          replyMarkup = repNotify.quickActionKeyboard as typeof replyMarkup;
        }

        if (isGroupChat) {
          // 1. Delete reporter's /report command message
          if (params.message.message_id) {
            await deleteTelegramMessage({ chatId: chat.id, messageId: params.message.message_id }).catch(() => {});
          }

          // 2. Send private PM alerts to ALL non-bot group admins
          const adminResPm = await getTelegramChatAdministrators(chat.id).catch(() => ({
            ok: false as const,
            admins: [] as Array<{ user: { id: number; is_bot?: boolean; username?: string; first_name?: string } }>,
          }));
          if (adminResPm.ok) {
            const alertText = [
              `🚨 <b>ABUSE REPORT #${inserted.id}</b>`,
              `<b>Group:</b> ${escapeHtml(targetGroup.title)}`,
              `<b>Reporter:</b> ${escapeHtml(reporterLabel)}`,
              repliedUser
                ? `<b>Reported User:</b> ${escapeHtml(repliedUser.first_name || 'Member')} (<code>${repliedUser.id}</code>)`
                : '',
              `<b>Reason:</b> <code>${escapeHtml(reason)}</code>`,
              `<b>Details:</b> ${escapeHtml(details.slice(0, 300))}`,
            ]
              .filter(Boolean)
              .join('\n');
            for (const adm of adminResPm.admins) {
              if (adm.user.is_bot) continue;
              await sendTelegramMessage({
                chatId: adm.user.id,
                parseMode: 'HTML',
                text: alertText,
              }).catch(() => {});
            }
          }

          // 3. Send 5-second auto-delete confirmation notice in group
          const confirmSent = await sendTelegramMessage({
            chatId: chat.id,
            parseMode: 'HTML',
            text: `✅ <b>Report #${inserted.id} submitted</b> — all group admins have been alerted privately.`,
          }).catch(() => null);
          if (confirmSent && confirmSent.ok && confirmSent.messageId) {
            const confirmMsgId = confirmSent.messageId;
            setTimeout(() => {
              deleteTelegramMessage({ chatId: chat.id, messageId: confirmMsgId }).catch(() => {});
            }, 5000);
          }
          return {
            isCommand: true,
            handled: true,
            failed: false,
            reason: 'report_submitted_auto_clean',
            command: 'report',
            replyMessageId: confirmSent && confirmSent.ok ? confirmSent.messageId : undefined,
          };
        }

        replyText = [
          `╭━━━〔 ✧ <b>REPORT SUBMITTED #${inserted.id}</b> ✧ 〕━━━╮`,
          `│`,
          `│ 🏷️ <b>Group:</b> ${escapeHtml(targetGroup.title)}`,
          `│ 🚨 <b>Category:</b> <code>${escapeHtml(reason)}</code>`,
          `│ 📝 <b>Details:</b> ${escapeHtml(details.slice(0, 180))}`,
          `│ 📊 <b>Status:</b> OPEN (logged for review)${adminMentions}`,
          ...(repNotify.forwardedToLogChat ? ['│ 📝 <b>Mod Log Group:</b> Notified with admin quick actions'] : []),
          `│`,
          `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━╯`,
          `୨୧ ♡ ✧ ꒰ Krish Admin Protection ꒱ ʚɞ`,
        ].join('\n');
        break;
      }

      case 'analytics': {
        const targetGroup = await resolveGroupFromArgOrContext({
          query: rawArgsText,
          chat,
          ensureGroupRegistered: params.ensureGroupRegistered,
        });
        const sevenDaysAgo = new Date(Date.now() - 7 * 86400_000);
        const sevenDaysDate = sevenDaysAgo.toISOString().slice(0, 10);

        if (targetGroup) {
          const [daily7, [ev7]] = await Promise.all([
            db
              .select()
              .from(dailyScores)
              .where(
                and(
                  eq(dailyScores.groupId, targetGroup.id),
                  gte(dailyScores.scoreDate, sevenDaysDate)
                )
              )
              .orderBy(desc(dailyScores.scoreDate)),
            db
              .select({
                accepted: sql<number>`count(*) filter (where ${activityEvents.isAccepted} = true)::int`,
                rejected: sql<number>`count(*) filter (where ${activityEvents.isAccepted} = false)::int`,
              })
              .from(activityEvents)
              .where(
                and(
                  eq(activityEvents.groupId, targetGroup.id),
                  gte(activityEvents.eventTimestamp, sevenDaysAgo)
                )
              ),
          ]);

          const msgs7d = daily7.reduce((s, r) => s + r.messageCount, 0);
          const score7d = daily7.reduce((s, r) => s + Number(r.totalScore), 0);
          const joins7d = daily7.reduce((s, r) => s + r.verifiedJoins, 0);
          const leaves7d = daily7.reduce((s, r) => s + r.verifiedLeaves, 0);
          const totalEv = (ev7?.accepted ?? 0) + (ev7?.rejected ?? 0);
          const spamPct = totalEv > 0 ? Math.round(((ev7?.rejected ?? 0) / totalEv) * 100) : 0;
          const bestDay = [...daily7].sort((a, b) => Number(b.totalScore) - Number(a.totalScore))[0];

          replyText = [
            `<b>7-Day Analytics — ${escapeHtml(targetGroup.title)}</b>`,
            '',
            `• 7-Day Verified Score: <code>${score7d.toFixed(2)}</code> pts`,
            `• 7-Day Verified Messages: <b>${msgs7d.toLocaleString()}</b>`,
            `• 7-Day Member Flow: <b>+${joins7d}</b> joins / <b>-${leaves7d}</b> leaves`,
            `• Anti-Spam Filter Rate: <b>${spamPct}%</b> (${ev7?.accepted ?? 0} accepted, ${ev7?.rejected ?? 0} filtered)`,
            bestDay
              ? `• Peak Activity Day: <code>${bestDay.scoreDate}</code> (${Number(bestDay.totalScore).toFixed(2)} pts, ${bestDay.activeParticipants} active)`
              : '• Peak Activity Day: <i>No daily records in the last 7 days</i>',
          ].join('\n');
        } else {
          const [daily7, [ev7]] = await Promise.all([
            db
              .select({
                scoreDate: dailyScores.scoreDate,
                msgs: sql<number>`coalesce(sum(${dailyScores.messageCount}), 0)::int`,
                active: sql<number>`coalesce(sum(${dailyScores.activeParticipants}), 0)::int`,
                score: sql<string>`coalesce(sum(${dailyScores.totalScore}), 0)::text`,
              })
              .from(dailyScores)
              .where(gte(dailyScores.scoreDate, sevenDaysDate))
              .groupBy(dailyScores.scoreDate)
              .orderBy(desc(dailyScores.scoreDate)),
            db
              .select({
                accepted: sql<number>`count(*) filter (where ${activityEvents.isAccepted} = true)::int`,
                rejected: sql<number>`count(*) filter (where ${activityEvents.isAccepted} = false)::int`,
              })
              .from(activityEvents)
              .where(gte(activityEvents.eventTimestamp, sevenDaysAgo)),
          ]);

          const totalMsgs = daily7.reduce((s, r) => s + r.msgs, 0);
          const totalScore = daily7.reduce((s, r) => s + Number(r.score), 0);
          const totalEv = (ev7?.accepted ?? 0) + (ev7?.rejected ?? 0);
          const spamPct = totalEv > 0 ? Math.round(((ev7?.rejected ?? 0) / totalEv) * 100) : 0;

          replyText = [
            '<b>KRISH GROUP RANKING PRO — 7-Day Platform Analytics</b>',
            '',
            `• 7-Day Total Verified Score: <code>${totalScore.toFixed(2)}</code> pts`,
            `• 7-Day Verified Messages: <b>${totalMsgs.toLocaleString()}</b>`,
            `• Signal Integrity (7d): <b>${ev7?.accepted ?? 0}</b> accepted · <b>${ev7?.rejected ?? 0}</b> filtered (${spamPct}% spam rate)`,
            '',
            ...(daily7.length > 0
              ? [
                  '<b>Daily Breakdown:</b>',
                  ...daily7
                    .slice(0, 7)
                    .map(
                      (d) =>
                        `• <code>${d.scoreDate}</code>: ${d.msgs} msgs · ${d.active} active · ${Number(d.score).toFixed(1)} pts`
                    ),
                ]
              : ['<i>No daily activity recorded in the last 7 days yet.</i>']),
          ].join('\n');
        }
        break;
      }

      case 'export': {
        const mode = (args[0] || (isGroupChat ? 'group' : 'leaderboard')).toLowerCase();
        const stamp = new Date().toISOString().slice(0, 10);

        if (mode === 'broadcast') {
          const actor = await getTelegramActorContext(
            params.message.from?.id,
            params.message.from?.username
          );
          if (!actor.isAdmin && !actor.profileUid) {
            replyText =
              '<b>Authorization Required</b>\nOnly administrators or linked account owners can export broadcast reports.';
            break;
          }
          const jobs = await db
            .select()
            .from(broadcastJobs)
            .where(
              actor.isAdmin
                ? undefined
                : eq(broadcastJobs.createdByUid, actor.profileUid!)
            )
            .orderBy(desc(broadcastJobs.id))
            .limit(100);

          const csvLines = [
            'job_id,target_type,status,dry_run,total_recipients,sent_count,failed_count,skipped_count,created_at',
            ...jobs.map((j) =>
              [
                j.id,
                j.targetType,
                j.status,
                j.dryRun,
                j.totalRecipients,
                j.sentCount,
                j.failedCount,
                j.skippedCount,
                j.createdAt.toISOString(),
              ]
                .map(csvEscape)
                .join(',')
            ),
          ];

          const docRes = await sendTelegramDocumentBuffer({
            chatId: chat.id,
            filename: `krish-broadcast-report-${stamp}.csv`,
            mimeType: 'text/csv',
            content: csvLines.join('\n'),
            caption: `<b>Broadcast Report Export</b>\nExported <b>${jobs.length}</b> broadcast job(s) from PostgreSQL.`,
            parseMode: 'HTML',
            replyToMessageId: isGroupChat ? params.message.message_id : undefined,
          });
          if (docRes.ok) {
            alreadySentMessageId = docRes.messageId;
          } else {
            replyText = `<b>Export Failed</b>\n${escapeHtml(docRes.error)}`;
          }
          break;
        }

        if (mode === 'group' && isGroupChat) {
          const group = await params.ensureGroupRegistered(String(chat.id));
          if (!group) {
            replyText = 'This group is not verified yet.';
            break;
          }
          const dRows = await db
            .select()
            .from(dailyScores)
            .where(eq(dailyScores.groupId, group.id))
            .orderBy(desc(dailyScores.scoreDate))
            .limit(60);

          const csvLines = [
            'date,rank,total_score,messages,active_participants,verified_joins,verified_leaves,spam_filtered',
            ...dRows.map((d) =>
              [
                d.scoreDate,
                d.rank ?? '',
                d.totalScore,
                d.messageCount,
                d.activeParticipants,
                d.verifiedJoins,
                d.verifiedLeaves,
                d.rejectedSpamCount,
              ]
                .map(csvEscape)
                .join(',')
            ),
          ];

          const docRes = await sendTelegramDocumentBuffer({
            chatId: chat.id,
            filename: `krish-group-${group.id}-stats-${stamp}.csv`,
            mimeType: 'text/csv',
            content: csvLines.join('\n'),
            caption: `<b>Group CSV Export — ${escapeHtml(group.title)}</b>\n${dRows.length} daily record(s) exported.`,
            parseMode: 'HTML',
            replyToMessageId: params.message.message_id,
          });
          if (docRes.ok) {
            alreadySentMessageId = docRes.messageId;
          } else {
            replyText = `<b>Export Failed</b>\n${escapeHtml(docRes.error)}`;
          }
          break;
        }

        // Default: Global Leaderboard CSV export
        const ranked = await db
          .select()
          .from(groups)
          .where(eq(groups.isActive, true))
          .orderBy(desc(groups.allTimeScore), desc(groups.memberCount), groups.id)
          .limit(100);

        const csvLines = [
          'rank,title,username,country,all_time_score,member_count,verified_events,level,xp,bot_status',
          ...ranked.map((g, idx) =>
            [
              g.allTimeRank ?? idx + 1,
              g.title,
              g.username ?? '',
              g.countryCode ?? '',
              g.allTimeScore,
              g.memberCount,
              g.totalVerifiedEvents,
              g.level,
              g.xp,
              g.botStatus,
            ]
              .map(csvEscape)
              .join(',')
          ),
        ];

        const docRes = await sendTelegramDocumentBuffer({
          chatId: chat.id,
          filename: `krish-leaderboard-${stamp}.csv`,
          mimeType: 'text/csv',
          content: csvLines.join('\n'),
          caption: `<b>KRISH GROUP RANKING PRO — Leaderboard CSV Export</b>\nExported <b>${ranked.length}</b> verified group(s).`,
          parseMode: 'HTML',
          replyToMessageId: isGroupChat ? params.message.message_id : undefined,
        });
        if (docRes.ok) {
          alreadySentMessageId = docRes.messageId;
        } else {
          replyText = `<b>Export Failed</b>\n${escapeHtml(docRes.error)}`;
        }
        break;
      }

      // ============================================================
      // 9. FUTURE UPDATE COMMANDS (5 — PostgreSQL Backed)
      // ============================================================
      case 'updates': {
        const dbReleases = await listPublishedReleases(false);
        const latestDb = dbReleases[0];
        if (latestDb) {
          const dt = latestDb.publishedAt.slice(0, 10);
          replyText = [
            `<b>Latest Platform Update — v${escapeHtml(latestDb.version)} (${dt})</b>`,
            `<b>${escapeHtml(latestDb.title)}</b>`,
            escapeHtml(latestDb.summary),
            '',
            ...latestDb.changelogItems.slice(0, 8).map((h) => `• ${escapeHtml(h)}`),
            '',
            'Use <code>/releasenotes</code> for full version history, <code>/roadmap</code> for upcoming items, or <code>/feature_request &lt;idea&gt;</code> to submit suggestions.',
          ].join('\n');
        } else {
          const latest = PLATFORM_UPDATES[0];
          replyText = [
            `<b>Latest Platform Update — v${latest.version} (${latest.date})</b>`,
            `<b>${escapeHtml(latest.title)}</b>`,
            '',
            ...latest.highlights.map((h) => `• ${escapeHtml(h)}`),
            '',
            'Use <code>/releasenotes</code> for full version history, <code>/roadmap</code> for upcoming features, or <code>/feature_request &lt;idea&gt;</code> to suggest improvements.',
          ].join('\n');
        }
        break;
      }

      case 'roadmap': {
        const requests = await listFeatureRequests({ limit: 12 });
        const planned = requests.filter((r) =>
          ['planned', 'in_development', 'testing', 'under_review'].includes(r.status)
        );
        const lines = ['<b>KRISH GROUP RANKING PRO — Live Product Roadmap</b>', ''];
        if (planned.length > 0) {
          lines.push('<b>Active Community &amp; Platform Roadmap:</b>');
          planned.slice(0, 8).forEach((item, idx) => {
            lines.push(
              `${idx + 1}. <b>${escapeHtml(item.title)}</b> [${escapeHtml(item.status.replace('_', ' '))}] (${item.votesCount} vote${item.votesCount === 1 ? '' : 's'})`
            );
          });
          lines.push('');
        }
        lines.push('<b>Upcoming Milestones:</b>');
        PLATFORM_ROADMAP.forEach((item, idx) => {
          lines.push(`${idx + 1}. ${escapeHtml(item)}`);
        });
        lines.push('');
        lines.push(
          'Have an idea? Submit it directly to PostgreSQL with <code>/feature_request &lt;your suggestion&gt;</code>.'
        );
        replyText = lines.join('\n');
        break;
      }

      case 'feature_request': {
        const idea = rawArgsText.trim();
        const existingReqs = await listFeatureRequests({ limit: 200 });

        if (!idea || idea.length < 6) {
          replyText = [
            '<b>Submit a Feature Request</b>',
            '',
            '<b>Usage:</b> <code>/feature_request &lt;describe your feature idea&gt;</code>',
            'Example: <code>/feature_request Add weekly PDF digest reports for group owners</code>',
            '',
            `Total community requests tracked in PostgreSQL: <b>${existingReqs.length}</b>`,
          ].join('\n');
          break;
        }

        const actor = await getTelegramActorContext(
          params.message.from?.id,
          params.message.from?.username
        );
        const titleCandidate = idea.length > 90 ? `${idea.slice(0, 87)}...` : idea;
        const saved = await createFeatureRequest({
          requestType: 'feature',
          title: titleCandidate,
          description: idea,
          priority: 'normal',
          submitterUid: actor.profileUid,
          submitterEmail: actor.profileEmail,
          submitterTelegramId: params.message.from ? String(params.message.from.id) : null,
          submitterTelegramUsername: params.message.from?.username || null,
        });

        replyText = [
          `<b>Feature Request Saved (#${saved.id})</b>`,
          '',
          `“${escapeHtml(saved.description)}”`,
          `• Status: <b>${escapeHtml(saved.status)}</b> · Votes: <b>${saved.votesCount}</b>`,
          '',
          'Thank you! Your suggestion is now live on the Future Updates page for voting and roadmap tracking.',
        ].join('\n');
        break;
      }

      case 'version': {
        const dbReleases = await listPublishedReleases(false);
        const activeVer = dbReleases[0]?.version || PLATFORM_VERSION;
        replyText = [
          '<b>KRISH GROUP RANKING PRO — Version Info</b>',
          '',
          `• Platform Version: <b>v${escapeHtml(activeVer)}</b>`,
          `• Build Date: <code>${PLATFORM_BUILD_DATE}</code>`,
          `• Database Schema: <code>${PLATFORM_SCHEMA_VERSION}</code>`,
          `• Registered Bot Commands: <b>${BOT_COMMAND_REGISTRY.length}</b> active commands`,
          `• Bot Account: <b>${botUsername ? `@${escapeHtml(botUsername)}` : 'Verified Bot'}</b>`,
        ].join('\n');
        break;
      }

      case 'releasenotes': {
        const dbReleases = await listPublishedReleases(false);
        const lines = ['<b>KRISH GROUP RANKING PRO — Release Notes</b>', ''];
        if (dbReleases.length > 0) {
          for (const rel of dbReleases.slice(0, 5)) {
            const dt = rel.publishedAt.slice(0, 10);
            lines.push(`<b>v${escapeHtml(rel.version)}</b> (${dt}) — <b>${escapeHtml(rel.title)}</b>`);
            for (const h of rel.changelogItems.slice(0, 6)) {
              lines.push(`  • ${escapeHtml(h)}`);
            }
            lines.push('');
          }
        } else {
          for (const rel of PLATFORM_UPDATES) {
            lines.push(`<b>v${rel.version}</b> (${rel.date}) — <b>${escapeHtml(rel.title)}</b>`);
            for (const h of rel.highlights) {
              lines.push(`  • ${escapeHtml(h)}`);
            }
            lines.push('');
          }
        }
        replyText = lines.join('\n').trim();
        break;
      }

      case 'game': {
        replyText = formatBotCard({
          theme: 'ranking',
          title: 'KRISH GROUP RANKING PRO — Game Arcade',
          statusBadge: 'LIVE GAMES',
          lines: [
            'Play real interactive multiplayer &amp; solo games right in chat:',
            '• <code>/mines</code> — Gold &amp; Purple interactive Mines grid',
            '• <code>/quiz</code> · <code>/trivia</code> — Timed Trivia Battles',
            '• <code>/wordgame</code> · <code>/hangman</code> · <code>/wordle</code> — Word Challenges',
            '• <code>/dice [🎲|🎯|🏀|⚽|🎳|🎰]</code> — Telegram animated Dice roll',
            '• <code>/rps [rock|paper|scissors]</code> — Rock Paper Scissors',
            '• <code>/chess</code> · <code>/ludo</code> · <code>/uno</code> · <code>/cricket</code>',
            '• <code>/gamestats</code> — View your real persisted wins &amp; stats',
          ],
        });
        replyMarkup = {
          inline_keyboard: [
            [
              { text: '🧠 Quiz', callback_data: 'ug:new:quiz' },
              { text: '💣 Mines', callback_data: 'ug:new:mines' },
            ],
            [
              { text: '✂️ RPS', callback_data: 'ug:new:rps' },
              { text: '📝 Trivia', callback_data: 'ug:new:trivia' },
            ],
          ],
        };
        break;
      }

      case 'dice': {
        const argEmoji = (args[0] || '').trim();
        const allowedDice = ['🎲', '🎯', '🏀', '⚽', '🎳', '🎰'] as const;
        const chosenEmoji = (allowedDice.find((e) => e === argEmoji) || '🎲') as (typeof allowedDice)[number];
        const diceRes = await sendTelegramDice({
          chatId: chat.id,
          emoji: chosenEmoji,
          replyToMessageId: isGroupChat ? params.message.message_id : undefined,
        });
        if (!diceRes.ok) {
          replyText = `<b>Dice Roll Failed</b>\n${escapeHtml(diceRes.error)}`;
        } else {
          alreadySentMessageId = diceRes.messageId;
          if (params.message.from) {
            const xpBonus = diceRes.value >= 5 ? 25 : 10;
            const coinBonus = diceRes.value >= 5 ? 100 : 25;
            await awardUserCoinsAndXp({
              user: params.message.from,
              coinsDelta: coinBonus,
              xpDelta: xpBonus,
              txKey: `dice_${chat.id}_${diceRes.messageId}`,
              txType: 'game_dice',
              description: `Rolled ${diceRes.emoji} (${diceRes.value})`,
            }).catch(() => {});
          }
        }
        break;
      }

      case 'gamestats': {
        const tgUser = params.message.from;
        if (!tgUser) {
          replyText = 'Unable to identify player.';
          break;
        }
        const uid = String(tgUser.id);
        const numericUid = Number.isSafeInteger(tgUser.id) && tgUser.id <= 2147483647 ? tgUser.id : null;
        const [minesRow] = numericUid !== null
          ? await db
              .select()
              .from(minesUserStats)
              .where(eq(minesUserStats.userId, numericUid))
              .limit(1)
          : [];
        const [playableCnt] = await db
          .select({ cnt: sql<number>`count(*)::int` })
          .from(tgPlayableGames);
        const [hangmanCnt] = await db
          .select({ cnt: sql<number>`count(*)::int` })
          .from(hangmanSessions)
          .where(eq(hangmanSessions.startedByTelegramId, uid));
        const wallet = await ensureTgUserProfile(tgUser);

        replyText = formatBotCard({
          theme: 'ranking',
          title: `Game Statistics — ${tgUser.first_name}`,
          lines: [
            `• Player Level &amp; XP: <b>Lv.${wallet.level}</b> (${wallet.xp.toLocaleString()} XP · ${wallet.coins.toLocaleString()} 🪙)`,
            `• Mines Games: <b>${minesRow?.played ?? 0}</b> played · <b>${minesRow?.won ?? 0}</b> won (Best Score: ${(minesRow?.bestScore ?? 0).toLocaleString()})`,
            `• Hangman Sessions Started: <b>${hangmanCnt?.cnt ?? 0}</b>`,
            `• Active Matchmaking Games on Platform: <b>${playableCnt?.cnt ?? 0}</b>`,
          ],
        });
        break;
      }

      default:
        return { isCommand: false, handled: false, reason: 'unhandled_command' };
    }
    }
  } catch (dbError) {
    console.error(
      `[Telegram Command DB Error] update_id=${params.updateId} command=/${parsed.command}:`,
      dbError
    );
    const safeReason = sanitizeTelegramErrorReason(dbError, 'Database or external request failed.');
    await sendTelegramMessage({
      chatId: chat.id,
      parseMode: 'HTML',
      replyToMessageId: isGroupChat ? params.message.message_id : undefined,
      text: formatKawaiiErrorCard({
        commandName: parsed.command,
        reason: safeReason,
        solution: 'Please verify your arguments or permissions and try again shortly.',
      }),
    }).catch(() => {});
    if (!activeBotCtx?.dryRunCapture) {
      await writeAuditLog({
        action: 'telegram_command_db_error',
        targetType: 'telegram_update',
        targetId: getScopedUpdateDedupId(params.updateId),
        status: 'error',
        details: {
          botId: activeBotCtx?.botId ?? null,
          command: parsed.command,
          chatId: String(chat.id),
          error: safeReason,
        },
      }).catch(() => {});
    }
    return {
      isCommand: true,
      handled: false,
      failed: true,
      command: parsed.command,
      reason: 'database_error',
    };
  }

  let finalReplyMessageId = alreadySentMessageId;

  if (!mediaAlreadySent && !finalReplyMessageId) {
    const safeReplyText =
      (replyText || '').trim() ||
      formatBotCard({
        theme: 'help',
        title: `COMMAND /${parsed.command.toUpperCase()}`,
        statusBadge: 'PROCESSED',
        lines: [
          `Command <code>/${parsed.command}</code> processed cleanly.`,
          'Run <code>/help</code> or <code>/commandsearch &lt;word&gt;</code> for interactive help.',
        ],
      });
    const sendRes = await sendTelegramMessage({
      chatId: chat.id,
      text: safeReplyText,
      parseMode: 'HTML',
      replyToMessageId: isGroupChat ? params.message.message_id : undefined,
      replyMarkup,
    });

    if (!sendRes.ok) {
      const permanentTelegramError =
        Boolean(sendRes.chatInaccessible) || sendRes.errorCode === 403 || sendRes.errorCode === 400;
      if (sendRes.chatInaccessible) {
        console.warn(
          `[Telegram Command Reply Skipped] update_id=${params.updateId} command=/${parsed.command} chat_id=${chat.id} reason=${sendRes.error}`
        );
      } else {
        console.error(
          `[Telegram Command Reply Failed] update_id=${params.updateId} command=/${parsed.command} chat_id=${chat.id} error=${sendRes.error}`
        );
      }
      if (!activeBotCtx?.dryRunCapture) {
        await writeAuditLog({
          action: 'telegram_command_reply_failed',
          targetType: 'telegram_update',
          targetId: getScopedUpdateDedupId(params.updateId),
          status: sendRes.chatInaccessible ? 'rejected' : 'error',
          details: {
            botId: activeBotCtx?.botId ?? null,
            command: parsed.command,
            chatId: String(chat.id),
            errorCode: sendRes.errorCode ?? null,
            error: sendRes.error,
          },
        }).catch((auditErr) => {
          console.warn('[Telegram Command] Audit log write failed:', auditErr);
        });
      }

      return {
        isCommand: true,
        handled: false,
        failed: !permanentTelegramError,
        command: parsed.command,
        reason: sendRes.chatInaccessible
          ? 'chat_inaccessible'
          : `telegram_send_failed:${sendRes.errorCode ?? 'unknown'}`,
      };
    }
    finalReplyMessageId = sendRes.messageId;
  }

  const menuCmdRouteMap: Record<string, string> = {
    start: 'home:main',
    help: 'cmdexp:home',
    commands: 'cmdexp:home',
    menu: 'cmdexp:home',
    profile: 'kui:profile',
    owner: 'ux:owner',
    ownerinfo: 'ux:owner',
    updates: 'ux:updates_hub',
    support: 'ux:updates_hub',
  };
  const initialMenuRoute = menuCmdRouteMap[parsed.command];
  if (initialMenuRoute && finalReplyMessageId && params.message.from?.id) {
    await registerOrUpdateMenuSession({
      chatId: chat.id,
      messageId: finalReplyMessageId,
      ownerUserId: params.message.from.id,
      isGroup: isGroupChat,
      route: initialMenuRoute,
      pushHistory: false,
    }).catch(() => {});
  }

  if (isGroupChat) {
    if (finalReplyMessageId && replyText) {
      const grp = await params.ensureGroupRegistered(String(chat.id)).catch(() => null);
      await recordRetainedMessage({
        groupId: grp?.id ?? null,
        telegramChatId: String(chat.id),
        telegramMessageId: finalReplyMessageId,
        sentByBot: true,
        senderIsAdmin: true,
        senderName: 'KRISH GROUP RANKING PRO',
        messageType: 'text',
        textContent: replyText.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
      });
    }
    const activeBotId = activeBotCtx?.isClone ? activeBotCtx.botId : null;
    await enqueueAutoDeleteByChatId({
      telegramChatId: chat.id,
      telegramMessageId: params.message.message_id,
      kind: 'command',
      botId: activeBotId,
    });
    if (finalReplyMessageId) {
      await enqueueAutoDeleteByChatId({
        telegramChatId: chat.id,
        telegramMessageId: finalReplyMessageId,
        kind: 'bot_reply',
        botId: activeBotId,
      });
    }
  }

  return {
    isCommand: true,
    handled: true,
    command: parsed.command,
    replyMessageId: finalReplyMessageId,
    reason: `command_replied:${parsed.command}`,
  };
  };

  const outcome = await executeCommandBody();
  const effectiveCmd = outcome.command || parsed.command;

  if (!activeBotCtx?.dryRunCapture) {
    if (outcome.handled && !outcome.failed) {
      await writeAuditLog({
        action: `telegram_command_${effectiveCmd}`,
        targetType: 'telegram_update',
        targetId: getScopedUpdateDedupId(params.updateId),
        status: 'success',
        details: {
          botId: activeBotCtx?.botId ?? null,
          command: effectiveCmd,
          chatId: String(params.message.chat.id),
          chatType: params.message.chat.type,
          replyMessageId: outcome.replyMessageId,
          reason: outcome.reason,
        },
      }).catch((auditErr) => {
        console.warn('[Telegram Command] Audit log write failed:', auditErr);
      });
    }

    if (outcome.isCommand && (outcome.handled || outcome.failed)) {
      const activityStatus: 'success' | 'failed' | 'blocked' =
        outcome.reason === 'blocked_telegram_user' ||
        outcome.reason === 'command_antiflood_triggered' ||
        outcome.reason === 'command_antiflood_blocked'
          ? 'blocked'
          : outcome.failed
          ? 'failed'
          : 'success';

      await recordCommandActivityLog({
        telegramChatId: params.message.chat.id,
        telegramUserId: params.message.from?.id ?? null,
        username: params.message.from?.username ?? null,
        command: effectiveCmd,
        category: COMMAND_CATEGORY_BY_NAME.get(effectiveCmd) || 'general',
        source: activeBotCtx?.isClone ? 'clone_bot' : 'telegram',
        status: activityStatus,
      }).catch(() => {});
    }
  }

  return outcome;
}

// ============================================================
// Unified Callback Query Dispatcher (Zero Duplicate Handlers)
// Handles: lb:* (Leaderboard), bc:* (Broadcast), menu:* (Navigation), cfg:* (Group Settings)
// ============================================================

const recentCallbackIds = new Map<string, number>();
const recentCallbackTapKeys = new Map<string, number>();

function isDuplicateCallbackTap(callback: TelegramCallbackQuery): boolean {
  const now = Date.now();
  // Keep in-memory caches tightly bounded
  if (recentCallbackIds.size > 500) {
    for (const [k, ts] of recentCallbackIds) {
      if (now - ts > 60_000) recentCallbackIds.delete(k);
    }
  }
  if (recentCallbackTapKeys.size > 500) {
    for (const [k, ts] of recentCallbackTapKeys) {
      if (now - ts > 5_000) recentCallbackTapKeys.delete(k);
    }
  }

  if (callback.id) {
    const prevIdTs = recentCallbackIds.get(callback.id);
    if (prevIdTs && now - prevIdTs < 60_000) {
      return true;
    }
    recentCallbackIds.set(callback.id, now);
  }

  const tapKey = `${callback.from?.id || 0}:${callback.message?.chat.id || 0}:${callback.message?.message_id || 0}:${callback.data || ''}`;
  const prevTapTs = recentCallbackTapKeys.get(tapKey);
  if (prevTapTs && now - prevTapTs < 200) {
    return true;
  }
  recentCallbackTapKeys.set(tapKey, now);
  return false;
}

export async function handleTelegramCallbackQuery(
  updateId: number,
  callback: TelegramCallbackQuery
): Promise<{
  handled: boolean;
  failed?: boolean;
  reason: string;
}> {
  const data = callback.data || '';
  const res = await dispatchTelegramCallbackQuery(updateId, callback);
  if (res.reason !== 'duplicate_callback_ignored') {
    recordCallbackMetric(data, Boolean(res.handled && !res.failed));
    logTelegramCallbackEvent({
      updateId,
      callbackData: data,
      userId: callback.from?.id,
      chatId: callback.message?.chat.id,
      handled: res.handled,
      reason: res.reason,
    });
  }
  return res;
}

async function dispatchTelegramCallbackQuery(
  updateId: number,
  callback: TelegramCallbackQuery
): Promise<{
  handled: boolean;
  failed?: boolean;
  reason: string;
}> {
  if (isDuplicateCallbackTap(callback)) {
    await answerTelegramCallbackQuery(callback.id, 'Already processing...', false).catch(() => {});
    return { handled: true, reason: 'duplicate_callback_ignored' };
  }

  const rawData = (callback.data || '').trim();
  const cbChatId = callback.message?.chat.id ?? callback.from?.id;
  const cbMessageId = callback.message?.message_id;
  const cbInlineMessageId = callback.inline_message_id;
  const cbChatType = callback.message?.chat.type || 'private';
  const cbIsGroup = cbChatType === 'group' || cbChatType === 'supergroup';

  let spawnNewForOriginalMessage = false;
  let effectiveData = rawData;
  let pushHistoryOnSuccess = true;

  if (rawData === 'menu:refresh') {
    effectiveData = 'home:main';
    pushHistoryOnSuccess = false;
  }

  if (cbIsGroup && cbChatId !== undefined && cbMessageId && isPersonalNavigationCallback(effectiveData)) {
    const existingSession = await getMenuSession(cbChatId, cbMessageId).catch(() => null);
    if (existingSession && existingSession.ownerUserId !== String(callback.from.id)) {
      spawnNewForOriginalMessage = true;
    }
  }

  if (
    rawData === 'menu:back' ||
    rawData === 'kui:back' ||
    rawData === 'ux:back' ||
    rawData === 'cmdexp:back'
  ) {
    pushHistoryOnSuccess = false;
    const defaultBack = rawData === 'cmdexp:back' ? 'cmdexp:home' : 'home:main';
    if (spawnNewForOriginalMessage || cbChatId === undefined || !cbMessageId) {
      effectiveData = defaultBack;
    } else {
      effectiveData = await popMenuSessionHistory({
        chatId: cbChatId,
        messageId: cbMessageId,
        fallbackRoute: defaultBack,
      });
    }
  }

  const deliveryCtx: CallbackDeliveryContext = {
    chatId: String(cbChatId ?? ''),
    originalMessageId: cbMessageId,
    actingUserId: String(callback.from.id),
    isGroup: cbIsGroup,
    spawnNewForOriginalMessage,
    activeRoute: effectiveData || rawData || 'home:main',
  };

  const routedCallback: TelegramCallbackQuery =
    effectiveData === rawData ? callback : { ...callback, data: effectiveData };

  return await runWithCallbackDeliveryContext(deliveryCtx, async () => {
    const res = await dispatchTelegramCallbackQueryInner(updateId, routedCallback, deliveryCtx);

    if (
      res.handled &&
      !res.failed &&
      !spawnNewForOriginalMessage &&
      cbChatId !== undefined &&
      cbMessageId &&
      cbMessageId > 0 &&
      callback.from?.id &&
      isPersonalNavigationCallback(effectiveData) &&
      effectiveData !== 'ux:close' &&
      effectiveData !== 'kui:close' &&
      !effectiveData.includes(':noop:')
    ) {
      await registerOrUpdateMenuSession({
        chatId: cbChatId,
        messageId: cbMessageId,
        ownerUserId: callback.from.id,
        isGroup: cbIsGroup,
        route: effectiveData,
        pushHistory: pushHistoryOnSuccess,
      }).catch(() => {});
    }

    return res;
  });
}

async function dispatchTelegramCallbackQueryInner(
  updateId: number,
  callback: TelegramCallbackQuery,
  deliveryCtx: CallbackDeliveryContext
): Promise<{
  handled: boolean;
  failed?: boolean;
  reason: string;
}> {
  const data = callback.data || '';

  try {
  // Phase-5 Command Discovery & Inventory Audit callbacks (cmdinv:*)
  if (data.startsWith('cmdinv:')) {
    return await handleCommandInventoryCallbackQuery(callback);
  }

  // Extra Active Party/Poll/Respect callbacks (xact:*)
  if (data.startsWith('xact:')) {
    return await handleExtraActiveCallbackQuery(callback);
  }

  // KRISH QuotLy Pro callbacks (ql:*, qlcfg:*, qlang:*)
  if (data.startsWith('ql:') || data.startsWith('qlcfg:') || data.startsWith('qlang:')) {
    return await handleQuotlyProCallbackQuery(callback);
  }

  // KRISH 2FA Vault Pro callbacks (2fa:*)
  if (data.startsWith('2fa:')) {
    return await handleTotpVaultCallbackQuery(callback);
  }

  // KRISH SECURITY PRO callbacks (secpro:*)
  if (data.startsWith('secpro:')) {
    return await handleSecurityProCallbackQuery(callback);
  }

  // 10-Category Command Explorer callbacks (cmdexp:*)
  if (data.startsWith('cmdexp:')) {
    return await handleCommandExplorerCallbackQuery(callback);
  }

  // Community Pro Interactive Features callbacks (cpro:*)
  if (data.startsWith('cpro:')) {
    return await handleCommunityProCallbackQuery(callback);
  }

  // Real Owner Info, Updates Channel / Support Group & Add-to-Group callbacks
  if (
    data === 'ux:owner' ||
    data === 'ux:owner:diag' ||
    data === 'ux:updates_hub' ||
    data === 'ux:addgroup' ||
    data === 'ux:support'
  ) {
    const botInfo = await getVerifiedBotInfo().catch(() => null);
    const botUsername = botInfo?.username || 'cchatfightbot';
    const cbChatId = callback.message?.chat.id ?? callback.from.id;
    const cbMsgId = callback.message?.message_id;
    const cbInlineId = callback.inline_message_id;
    let view: { text: string; replyMarkup: Record<string, unknown> };
    let toast = 'Loaded ✨';

    if (data === 'ux:owner') {
      view = await buildOwnerInfoView({
        requesterId: callback.from.id,
        requesterUsername: callback.from.username,
        botUsername,
      });
      toast = 'Owner Info loaded 👑';
    } else if (data === 'ux:owner:diag') {
      view = await buildOwnerDiagnosticsView({
        requesterId: callback.from.id,
        requesterUsername: callback.from.username,
        botUsername,
      });
      toast = 'Diagnostics loaded 📊';
    } else if (data === 'ux:addgroup') {
      view = buildAddToGroupView(botUsername);
      toast = 'Add to Group guide ➕';
    } else {
      view = await buildUpdatesAndSupportView({
        mode: data === 'ux:support' ? 'support' : 'hub',
        botUsername,
        requesterId: callback.from.id,
        requesterUsername: callback.from.username,
      });
      toast = data === 'ux:support' ? 'Support Desk loaded 💬' : 'Updates & Support loaded 📢';
    }

    if (cbInlineId) {
      await editTelegramMessageText({
        inlineMessageId: cbInlineId,
        parseMode: 'HTML',
        text: view.text,
        replyMarkup: view.replyMarkup,
      });
    } else if (cbMsgId && cbMsgId > 0) {
      const ok = await editTelegramMessageText({
        chatId: cbChatId,
        messageId: cbMsgId,
        parseMode: 'HTML',
        text: view.text,
        replyMarkup: view.replyMarkup,
      });
      if (!ok) {
        await sendTelegramMessage({
          chatId: cbChatId,
          parseMode: 'HTML',
          text: view.text,
          replyMarkup: view.replyMarkup,
        });
      }
    } else {
      await sendTelegramMessage({
        chatId: cbChatId,
        parseMode: 'HTML',
        text: view.text,
        replyMarkup: view.replyMarkup,
      });
    }
    await answerTelegramCallbackQuery(callback.id, toast);
    return { handled: true, reason: `explorer_${data.replace(/:/g, '_')}` };
  }

  // Viral UX, Smart Onboarding, Daily Engagement, Group Battles, Referrals, Protection Hub & Owner Growth Panel (ux:*)
  if (data.startsWith('ux:')) {
    return await handleViralUxCallbackQuery(callback, async ({ chatId, messageId, inlineMessageId, user, isGroup }) => {
      const personalized = await buildPersonalizedStartPayload({
        user,
        chatId,
        isGroup,
      });
      if (inlineMessageId) {
        await editTelegramMessageText({
          inlineMessageId,
          parseMode: 'HTML',
          text: personalized.caption,
          replyMarkup: personalized.replyMarkup,
        });
        return;
      }
      if (!messageId || messageId <= 0) {
        await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          text: personalized.caption,
          replyMarkup: personalized.replyMarkup,
        });
        return;
      }
      const edited = await editTelegramMessageText({
        chatId,
        messageId,
        parseMode: 'HTML',
        text: personalized.caption,
        replyMarkup: personalized.replyMarkup,
      });
      if (!edited) {
        await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          text: personalized.caption,
          replyMarkup: personalized.replyMarkup,
        });
      }
    });
  }

  // Pet, Garden & /start 8-button category hubs (pet:*, garden:*, menu_cat:*)
  if (data.startsWith('pet:') || data.startsWith('garden:') || data.startsWith('menu_cat:')) {
    return await handlePetGardenAndMenuCallback(callback);
  }

  // Directory (dir:*), Interactive Kawaii UI (kui:*), Anime Home (home:*), Anime Help (ahelp:*), All Commands (allcmd:*)
  if (
    data.startsWith('dir:') ||
    data.startsWith('kui:') ||
    data.startsWith('home:') ||
    data.startsWith('ahelp:') ||
    data.startsWith('allcmd:')
  ) {
    const botInfo = await getVerifiedBotInfo().catch(() => null);
    return await handleDirectoryAndKawaiiCallback(callback, botInfo?.username || null);
  }
  if (data.startsWith('alexa:')) {
    return await handleAlexaCallbackQuery(callback);
  }
  if (data.startsWith('iris:')) {
    return await handleIrisCallbackQuery(callback);
  }
  if (data.startsWith('iriss:')) {
    return await handleKrishIrisSuiteCallback(callback);
  }
  if (data.startsWith('sg:')) {
    return await handleGuardCoupleTagCallback(callback);
  }
  if (data.startsWith('nsfwg:')) {
    return await handleNsfwGuardCallback(callback);
  }
  if (data.startsWith('smg:')) {
    return await handleSangmataCallback(callback);
  }
  if (data.startsWith('arx:')) {
    return await handleAutoReactionCallback(callback);
  }
  if (data.startsWith('snp:')) {
    return await handleSnipeCallback(callback);
  }
  if (data.startsWith('stb:') || data.startsWith('cnt:') || data.startsWith('vsb:')) {
    return await handleCommunityFunCallback(callback);
  }
  if (
    data.startsWith('rbst:') ||
    data.startsWith('rtier:') ||
    data.startsWith('rduel:') ||
    data.startsWith('rset:')
  ) {
    return await handleRankingProUpgradeCallback(callback);
  }
  if (data.startsWith('exp:')) {
    return await handleExpertSuiteCallback(callback);
  }
  if (data.startsWith('qz:')) {
    return await handleQuizCallbackQuery(callback);
  }
  if (data.startsWith('aiquiz:') || data.startsWith('myset:') || data.startsWith('adm:')) {
    return await handleAnimeMegaCallbackQuery(callback);
  }
  if (data.startsWith('kmod:')) {
    return await handleAutomodCallbackQuery(callback);
  }

  // 0. Real Emoji & Sticker Studio admin callbacks (emj:*)
  if (isEmojiSystemCallbackData(data)) {
    return await handleEmojiSystemCallbackQuery(callback);
  }

  // 0. Real Member Approval (appr:*), Secret Number Event (snev:*), and Ultimate Arena (aa:*) callbacks
  if (data.startsWith('appr:')) {
    return await handleApprovalCallbackQuery(callback);
  }
  if (data.startsWith('snev:')) {
    return await handleSecretEventCallbackQuery(callback);
  }
  if (data.startsWith('aa:')) {
    return await handleArenaAnalyticsCallbackQuery(callback);
  }
  if (data.startsWith('eco:')) {
    return await handleEcosystemCallbackQuery(callback);
  }
  if (data.startsWith('ads:')) {
    const coreRes = await handlePromoCoreCallbackQuery(callback);
    if (coreRes.handled) return coreRes;
    return await handlePromoAdvancedCallbackQuery(callback);
  }

  // 0b. Ultimate v5.0 interactive callbacks (Games ug:*, Economy/Shop ue:*/us:*, Events/Security/Support uev:*/usec:*/usup:*)
  if (data.startsWith('advinfo:')) {
    return await handleAdvancedInfoCallback(callback);
  }
  if (data.startsWith('uinfo:')) {
    return await handleUserInfoCallback(callback);
  }
  if (data.startsWith('ug:')) {
    return await handleUltimateGameCallback(callback);
  }
  if (data.startsWith('econ:')) {
    return await handleEconomyRepairCallbackQuery(callback);
  }
  if (data.startsWith('ue:') || data.startsWith('us:')) {
    return await handleUltimateEconomyCallback(callback);
  }
  if (data.startsWith('uev:') || data.startsWith('usec:') || data.startsWith('usup:')) {
    return await handleUltimateSuiteCallback(callback);
  }
  if (data.startsWith('krx:')) {
    const ok = await handleKrishExtraCallback(callback);
    return { handled: ok, reason: 'krish_extra_callback' };
  }
  if (data.startsWith('tr:')) {
    return await handleTranslationCallbackQuery(callback);
  }
  if (data.startsWith('ps:')) {
    const ok = await handlePhotoStudioCallback(callback);
    return { handled: ok, reason: 'photo_studio_callback' };
  }
  if (data.startsWith('vi:')) {
    if (!callback.message?.chat) {
      await answerTelegramCallbackQuery(callback.id, 'Voice invite panel unavailable.', true);
      return { handled: true, reason: 'vi_missing_chat' };
    }
    return await handleVoiceInviteCallbackQuery({
      callbackId: callback.id,
      data,
      chatId: callback.message.chat.id,
      chatType: callback.message.chat.type,
      messageId: callback.message.message_id,
      from: callback.from,
    });
  }
  if (data.startsWith('gl:')) {
    return await handleGroupLinkCallbackQuery({ callback });
  }
  if (data.startsWith('xl4:')) {
    return await handleLevel4CallbackQuery(callback);
  }
  if (data.startsWith('xsg:') || data.startsWith('xe3:')) {
    return await handleSocialExp3CallbackQuery(callback);
  }
  if (data.startsWith('ch:')) {
    return await handleChallengeCallbackQuery(callback);
  }
  if (data.startsWith('tag:')) {
    return await handleTagAllCallbackQuery(callback);
  }
  if (data.startsWith('rew:') || data.startsWith('ach:')) {
    return await handleCommunityUpgradeCallbackQuery(callback);
  }
  if (data.startsWith('pay:')) {
    return await handlePaidPlanCallbackQuery(callback);
  }

  // 1. Leaderboard pagination & Top 10/20/50/100 / Period switcher / Arena
  if (data.startsWith('lb:') || data === 'arena:home' || data === 'ai:summary:leaderboard') {
    return await handleLeaderboardCallbackQuery(callback);
  }

  // 1b. Cricket tournament interactive buttons (cricket:start, cricket:score, cricket:top)
  if (data.startsWith('cricket:')) {
    return await handleCricketCallbackQuery(callback);
  }

  // 2. Broadcast confirmations, dry-run, progress, retry, pause/resume/stop
  if (data.startsWith('bc:')) {
    return await handleBroadcastCallbackQuery(updateId, callback);
  }

  // 2e. Owner Control Panel callbacks
  if (data.startsWith('owner:')) {
    return await handleOwnerCallbackQuery(callback);
  }

  if (data.startsWith('whisper:')) {
    return await handleWhisperCallbackQuery(callback);
  }
  if (data.startsWith('wp:')) {
    return await handleWhisperProCallbackQuery(callback);
  }


  // 2c. Pro Commands interactive pagination, Hangman game, and Group Settings panel (rk:, tg:, tu:, tgrp:, hm:, gset:)
  if (isProCommandCallbackData(data)) {
    return await handleProCommandCallbackQuery(callback);
  }


  if (data.startsWith('ap:')) {
    return await handleAutoPromoCallbackQuery(callback);
  }

  // Premium promotion, subscription plans & start callbacks
  if (
    data === 'promo_view' ||
    data === 'start_view' ||
    data === 'sub_plans' ||
    data === 'sub_free' ||
    data === 'sub_mine' ||
    data === 'sub_history'
  ) {
    return await handlePromoCallbackQuery(callback);
  }



  const chatId = callback.message?.chat.id ?? callback.from?.id;
  const messageId = callback.message?.message_id;
  const inlineMessageId = callback.inline_message_id;

  // 3. Interactive Group Settings toggles (cfg:<groupId>:<field>)
  if (data.startsWith('cfg:')) {
    const parts = data.split(':');
    const groupId = Number(parts[1]);
    const field = parts[2];

    if (!chatId || !Number.isInteger(groupId)) {
      await answerTelegramCallbackQuery(callback.id, 'Invalid settings button.', true);
      return { handled: true, reason: 'invalid_cfg_callback' };
    }

    const perm = await canManageGroupSettings({
      chatId,
      userId: callback.from.id,
      username: callback.from.username,
    });
    if (!perm.allowed) {
      await answerTelegramCallbackQuery(
        callback.id,
        'Group administrator permission required to change settings.',
        true
      );
      return { handled: true, reason: 'cfg_permission_denied' };
    }

    const [group] = await db.select().from(groups).where(eq(groups.id, groupId)).limit(1);
    if (!group) {
      await answerTelegramCallbackQuery(callback.id, 'Group not found.', true);
      return { handled: true, reason: 'cfg_group_not_found' };
    }

    if (String(group.telegramChatId) !== String(chatId)) {
      const platformAdmin = await isAuthorizedTelegramAdmin(
        callback.from.id,
        callback.from.username
      );
      if (!platformAdmin.authorized) {
        await answerTelegramCallbackQuery(
          callback.id,
          'You can only modify settings inside the matching group chat.',
          true
        );
        return { handled: true, reason: 'cfg_cross_group_denied' };
      }
    }

    const current = await getOrCreateGroupSettings(group.id);
    const updated = await updateGroupSettings(
      group.id,
      field === 'welcome'
        ? { welcomeEnabled: !current.welcomeEnabled }
        : field === 'goodbye'
        ? { goodbyeEnabled: !current.goodbyeEnabled }
        : field === 'antispam'
        ? { antiSpamEnabled: !current.antiSpamEnabled }
        : { antiFloodEnabled: !current.antiFloodEnabled },
      perm.actorUid ?? null
    );

    await editTelegramMessageText({
      chatId,
      messageId,
      inlineMessageId,
      parseMode: 'HTML',
      text: [
        `<b>Group Settings — ${escapeHtml(group.title)}</b>`,
        '',
        `• Welcome Messages: <b>${updated.welcomeEnabled ? 'ON' : 'OFF'}</b>`,
        `• Goodbye Messages: <b>${updated.goodbyeEnabled ? 'ON' : 'OFF'}</b>`,
        `• Anti-Spam Protection: <b>${updated.antiSpamEnabled ? 'ON' : 'OFF'}</b>`,
        `• Anti-Flood Protection: <b>${updated.antiFloodEnabled ? `ON (${updated.floodMaxMessages} msgs / ${updated.floodWindowSeconds}s)` : 'OFF'}</b>`,
        `• Custom Rules: <b>${updated.rulesText ? 'Configured' : 'Not set'}</b>`,
      ].join('\n'),
      replyMarkup: {
        inline_keyboard: [
          [
            {
              text: `Welcome: ${updated.welcomeEnabled ? 'ON' : 'OFF'}`,
              callback_data: `cfg:${group.id}:welcome`,
            },
            {
              text: `Goodbye: ${updated.goodbyeEnabled ? 'ON' : 'OFF'}`,
              callback_data: `cfg:${group.id}:goodbye`,
            },
          ],
          [
            {
              text: `Anti-Spam: ${updated.antiSpamEnabled ? 'ON' : 'OFF'}`,
              callback_data: `cfg:${group.id}:antispam`,
            },
            {
              text: `Anti-Flood: ${updated.antiFloodEnabled ? 'ON' : 'OFF'}`,
              callback_data: `cfg:${group.id}:antiflood`,
            },
          ],
        ],
      },
    });

    await answerTelegramCallbackQuery(callback.id, `Updated ${field} setting.`);
    return { handled: true, reason: `cfg_toggled:${field}` };
  }

  // 4. Interactive Menu & Help navigation (menu:*)
  if (data.startsWith('menu:')) {
    const parts = data.split(':');
    const section = parts[1];
    const sub = parts[2] || 'all';
    const actor = await getTelegramActorContext(callback.from.id, callback.from.username);
    const botInfo = await getVerifiedBotInfo();

    if (chatId === undefined && !inlineMessageId) {
      await answerTelegramCallbackQuery(callback.id, 'Could not locate chat context.', false);
      return { handled: true, reason: 'menu_no_chat' };
    }

    if (section === 'open') {
      const isGroup =
        callback.message?.chat.type === 'group' || callback.message?.chat.type === 'supergroup';
      const personalized = await buildPersonalizedStartPayload({
        user: callback.from,
        chatId: chatId!,
        isGroup,
      });
      await editTelegramMessageText({
        chatId,
        messageId,
        inlineMessageId,
        parseMode: 'HTML',
        text: personalized.caption,
        replyMarkup: personalized.replyMarkup,
      });
      await answerTelegramCallbackQuery(callback.id, 'Main Menu');
      return { handled: true, reason: 'menu_open' };
    }

    if (section === 'help') {
      await editTelegramMessageText({
        chatId,
        messageId,
        inlineMessageId,
        parseMode: 'HTML',
        text: buildHelpCategoryText(sub, actor.isAdmin, botInfo?.username || null),
        replyMarkup: buildHelpKeyboard(botInfo?.username || null),
      });
      await answerTelegramCallbackQuery(callback.id, `Help: ${sub}`);
      return { handled: true, reason: `menu_help:${sub}` };
    }

    if (section === 'stats') {
      const [gTotals] = await db
        .select({
          cnt: sql<number>`count(*)::int`,
          members: sql<number>`coalesce(sum(${groups.memberCount}), 0)::int`,
          events: sql<number>`coalesce(sum(${groups.totalVerifiedEvents}), 0)::int`,
        })
        .from(groups)
        .where(eq(groups.isActive, true));
      await answerTelegramCallbackQuery(callback.id, 'Platform stats loaded');
      await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        text: [
          '<b>Live Platform Stats</b>',
          `• Verified Groups: <b>${gTotals?.cnt ?? 0}</b>`,
          `• Tracked Members: <b>${(gTotals?.members ?? 0).toLocaleString()}</b>`,
          `• Verified Events: <b>${(gTotals?.events ?? 0).toLocaleString()}</b>`,
        ].join('\n'),
      });
      return { handled: true, reason: 'menu_stats' };
    }

    if (section === 'trophy') {
      const top3 = await db
        .select()
        .from(groups)
        .where(eq(groups.isActive, true))
        .orderBy(desc(groups.allTimeScore), desc(groups.memberCount))
        .limit(3);
      const medals = ['🏆 #1', '🥈 #2', '🥉 #3'];
      const text =
        top3.length === 0
          ? '<b>Trophy Podium</b>\nNo verified groups ranked yet.'
          : [
              '<b>Live Global Trophy Podium</b>',
              '',
              ...top3.map(
                (g, i) =>
                  `${medals[i]} <b>${escapeHtml(g.title)}</b> — <code>${Number(g.allTimeScore).toFixed(2)}</code> pts`
              ),
            ].join('\n');
      await answerTelegramCallbackQuery(callback.id, 'Trophy Podium');
      await sendTelegramMessage({ chatId, parseMode: 'HTML', text });
      return { handled: true, reason: 'menu_trophy' };
    }

    if (section === 'updates') {
      const dbReleases = await listPublishedReleases(false);
      const latestDb = dbReleases[0];
      if (latestDb) {
        await answerTelegramCallbackQuery(callback.id, `v${latestDb.version}`);
        await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          text: [
            `<b>KRISH GROUP RANKING PRO v${escapeHtml(latestDb.version)}</b>`,
            `<i>${escapeHtml(latestDb.title)}</i>`,
            '',
            ...latestDb.changelogItems.slice(0, 6).map((h) => `• ${escapeHtml(h)}`),
          ].join('\n'),
        });
      } else {
        const latest = PLATFORM_UPDATES[0];
        await answerTelegramCallbackQuery(callback.id, `v${latest.version}`);
        await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          text: [
            `<b>KRISH GROUP RANKING PRO v${latest.version}</b>`,
            ...latest.highlights.map((h) => `• ${escapeHtml(h)}`),
          ].join('\n'),
        });
      }
      return { handled: true, reason: 'menu_updates' };
    }

    if (section === 'admin') {
      if (!actor.isAdmin) {
        await answerTelegramCallbackQuery(
          callback.id,
          'Administrator authorization required.',
          true
        );
        return { handled: true, reason: 'menu_admin_denied' };
      }

      if (sub === 'syncmenus') {
        const adminIds = await getAllAuthorizedTelegramAdminIds();
        const rep = await syncTelegramBotCommandsDetailed(adminIds);
        await answerTelegramCallbackQuery(
          callback.id,
          rep.ok
            ? `Synced menus: user=${rep.defaultCount}, group=${rep.groupCount}, admins=${rep.adminChatMenusSynced}`
            : 'Menu sync had warnings',
          true
        );
        return { handled: true, reason: 'menu_admin_syncmenus' };
      }

      const mappedCmd =
        sub === 'overview'
          ? 'admin'
          : sub === 'system'
          ? 'system'
          : sub === 'webhook'
          ? 'webhook'
          : sub === 'logs'
          ? 'logs'
          : sub === 'users'
          ? 'users'
          : 'admin';

      await answerTelegramCallbackQuery(callback.id, `Loading /${mappedCmd}...`);
      await handleTelegramAdminCommand({
        updateId,
        command: mappedCmd,
        rawArgsText: '',
        args: [],
        message: {
          message_id: messageId || 0,
          date: Math.floor(Date.now() / 1000),
          from: callback.from,
          chat: callback.message?.chat || { id: chatId, type: 'private' },
        },
      });
      return { handled: true, reason: `menu_admin:${mappedCmd}` };
    }
  }

  const recovery = buildMenuRefreshRecoveryPayload('This menu button was updated — tap Refresh Menu or Main Menu below.');
  await editTelegramMessageText({
    chatId,
    messageId,
    inlineMessageId,
    parseMode: 'HTML',
    text: recovery.text,
    replyMarkup: recovery.replyMarkup,
  }).catch(() => {});
  await answerTelegramCallbackQuery(callback.id, 'Your menu needs refreshing.', false).catch(() => {});
  return { handled: true, reason: 'unrecognized_callback_recovered' };
  } catch (err) {
    const safeReason = sanitizeTelegramErrorReason(err, 'Your menu needs refreshing.');
    console.error(
      `[Telegram Callback Error] data=${data} route=${deliveryCtx.activeRoute}:`,
      err instanceof Error ? err.stack || err.message : err
    );
    const recovery = buildMenuRefreshRecoveryPayload();
    await editTelegramMessageText({
      chatId: callback.message?.chat.id ?? callback.from?.id,
      messageId: callback.message?.message_id,
      inlineMessageId: callback.inline_message_id,
      parseMode: 'HTML',
      text: recovery.text,
      replyMarkup: recovery.replyMarkup,
    }).catch(() => {});
    await answerTelegramCallbackQuery(callback.id, safeReason, false).catch(() => {});
    return { handled: true, failed: false, reason: 'callback_error_recovered' };
  }
}
