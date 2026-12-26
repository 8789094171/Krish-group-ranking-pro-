/**
 * KRISH GROUP RANKING PRO — Viral Growth Engine, Smart Onboarding,
 * Daily Engagement, Weekly Group Battles, Verified Referrals,
 * Weekly Hall of Fame, Owner Control Panel & Live Retention Analytics.
 *
 * Strictly backed by PostgreSQL (system_settings + existing ranking,
 * group, member, profile, achievement & atomic wallet ledger tables).
 * Zero fake data, zero demo counters, zero duplicate reward claims.
 */

import { and, desc, eq, gte, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  activityEvents,
  auditLogs,
  dailyScores,
  groupMembers,
  groups,
  monthlyScores,
  systemSettings,
  tgUserProfiles,
  userAchievements,
  weeklyScores,
} from '../db/schema.ts';
import { writeAuditLog } from '../db/users.ts';
import {
  ALL_BOT_COMMAND_NAMES,
  BOT_COMMAND_REGISTRY,
} from './bot-registry.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import { KAWAII_FOOTER } from './bot-reply-formatter.ts';
import {
  awardUserCoinsAndXp,
  ensureTgUserProfile,
} from './bot-ultimate-economy.ts';
import { getTelegramActorContext } from './broadcast.ts';
import type {
  BroadcastCommandMessage,
  TelegramCallbackQuery,
} from './broadcast-commands.ts';
import { isBotOwner } from './group-removal-system.ts';
import {
  getBotInviteUrl,
  OFFICIAL_BOT_USERNAME,
  OFFICIAL_INVITE_URL,
  resolveSafeBotUsername,
} from './growth-module.ts';
import { getOrCreateGroupSettings } from './platform.ts';
import {
  answerTelegramCallbackQuery,
  deleteTelegramMessage,
  editTelegramMessageText,
  getVerifiedBotInfo,
  isTelegramChatAdministrator,
  sendTelegramMessage,
} from './telegram.ts';
import {
  buildMenuRefreshRecoveryPayload,
  deleteMenuSession,
  getMenuSession,
  popMenuSessionHistory,
  registerOrUpdateMenuSession,
} from './menu-session-manager.ts';

// ============================================================
// Registered Command Set (Zero Collisions)
// ============================================================

export const VIRAL_UX_COMMAND_NAMES = new Set<string>([
  'guide',
  'quickstart',
  'features',
  'myprogress',
  'levelinfo',
  'groupbattle',
  'joinbattle',
  'battlestats',
  'battlehistory',
  'refer',
  'refstats',
  'topreferrers',
  'weeklywinners',
  'growthpanel',
  'growthsettings',
  'notifyoff',
  'notifyon',
]);

// ============================================================
// Persistent Storage Keys (system_settings JSONB)
// ============================================================

const ONBOARDING_KEY = 'viral_ux_onboarding_v1';
const ADMIN_CONFIG_KEY = 'viral_ux_admin_config_v1';
const GROUP_BATTLES_KEY = 'viral_ux_group_battles_v1';
const GROUP_REFERRALS_KEY = 'viral_ux_group_referrals_v1';
const DAILY_PROGRESS_KEY = 'viral_ux_daily_progress_v1';
const CALLBACK_METRICS_KEY = 'viral_ux_callback_metrics_v1';

// ============================================================
// Types
// ============================================================

export interface UserOnboardingRecord {
  firstSeenAt: string;
  lastStartAt: string;
  completedGuide: boolean;
  skippedGuide: boolean;
  notificationsEnabled: boolean;
}

interface OnboardingStore {
  users: Record<string, UserOnboardingRecord>;
  updatedAt: string;
}

export interface ViralGrowthAdminConfig {
  dailyChallengesEnabled: boolean;
  dailyRewardCoins: number;
  dailyRewardXp: number;
  dailyCooldownHours: number;
  challengeRewardCoins: number;
  challengeRewardXp: number;
  groupBattleEnabled: boolean;
  referralEnabled: boolean;
  referralGroupRewardCoins: number;
  referralGroupRewardXp: number;
  referralUserRewardCoins: number;
  referralUserRewardXp: number;
  maxReferralsPerDay: number;
  weeklyAnnouncementsEnabled: boolean;
  dailyChallengeNotificationsEnabled: boolean;
  antiAbuseMinGroupMembers: number;
  groupOverrides: Record<
    string,
    {
      battleEnabled?: boolean;
      challengesEnabled?: boolean;
      announcementsEnabled?: boolean;
      updatedAt: string;
    }
  >;
  updatedAt: string;
  updatedBy: string;
}

interface BattleParticipant {
  groupId: number;
  telegramChatId: string;
  title: string;
  username: string | null;
  joinedAt: string;
  joinedByTelegramId: string;
}

interface BattleWinnerRecord {
  weekKey: string;
  winnerGroupId: number;
  winnerChatId: string;
  winnerTitle: string;
  score: number;
  activeParticipants: number;
  messagesCount: number;
  runnerUpTitle: string | null;
  runnerUpScore: number;
  recordedAt: string;
  announced: boolean;
}

interface GroupBattlesStore {
  activeWeekKey: string;
  participantsByWeek: Record<string, Record<string, BattleParticipant>>;
  history: BattleWinnerRecord[];
  updatedAt: string;
}

interface VerifiedGroupInstallRecord {
  telegramChatId: string;
  groupId: number;
  groupTitle: string;
  referrerTelegramId: string;
  memberCount: number;
  verifiedAt: string;
  rewardCoins: number;
  rewardXp: number;
  rewardPaid: boolean;
}

interface GroupReferralsStore {
  verifiedInstalls: Record<string, VerifiedGroupInstallRecord>;
  dailyCounts: Record<string, Record<string, number>>; // referrerId -> { YYYY-MM-DD: count }
  updatedAt: string;
}

interface DailyChallengeSpec {
  id: string;
  title: string;
  description: string;
  hindiHint: string;
  metric: 'messages' | 'daily_claim' | 'streak' | 'games_or_xp';
  target: number;
}

interface DailyProgressStore {
  completedChallenges: Record<string, string[]>; // YYYY-MM-DD -> [userId:challengeId]
  claimedWeeklyMissions: Record<string, string[]>; // YYYY-Www -> [userId]
  totalChallengeAttempts: number;
  totalChallengeCompletions: number;
  updatedAt: string;
}

interface CallbackMetricsStore {
  total: number;
  succeeded: number;
  failed: number;
  byPrefix: Record<string, { ok: number; fail: number }>;
  updatedAt: string;
}

// ============================================================
// Defaults & Date Helpers
// ============================================================

const DEFAULT_ADMIN_CONFIG: ViralGrowthAdminConfig = {
  dailyChallengesEnabled: true,
  dailyRewardCoins: 150,
  dailyRewardXp: 60,
  dailyCooldownHours: 24,
  challengeRewardCoins: 120,
  challengeRewardXp: 80,
  groupBattleEnabled: true,
  referralEnabled: true,
  referralGroupRewardCoins: 300,
  referralGroupRewardXp: 120,
  referralUserRewardCoins: 150,
  referralUserRewardXp: 50,
  maxReferralsPerDay: 10,
  weeklyAnnouncementsEnabled: true,
  dailyChallengeNotificationsEnabled: false,
  antiAbuseMinGroupMembers: 3,
  groupOverrides: {},
  updatedAt: new Date(0).toISOString(),
  updatedBy: 'system',
};

const ROTATING_DAILY_CHALLENGES: readonly DailyChallengeSpec[] = [
  {
    id: 'active_chatter',
    title: 'Active Community Voice',
    description: 'Send 10 genuine messages in tracked groups today.',
    hindiHint: 'Aaj kisi bhi tracked group mein 10 genuine messages bhejein.',
    metric: 'messages',
    target: 10,
  },
  {
    id: 'daily_checkin',
    title: 'Daily Check-In Streak',
    description: 'Claim your /dailyreward today and maintain your streak.',
    hindiHint: 'Aaj /dailyreward claim karein aur apni streak zinda rakhein.',
    metric: 'daily_claim',
    target: 1,
  },
  {
    id: 'conversation_starter',
    title: 'Super Contributor',
    description: 'Reach 20 tracked messages across your groups today.',
    hindiHint: 'Groups mein active rahiye aur 20 verified messages complete karein.',
    metric: 'messages',
    target: 20,
  },
  {
    id: 'streak_keeper',
    title: '3-Day Consistency Hero',
    description: 'Build or maintain a 3+ day active streak.',
    hindiHint: 'Lagataar 3 din active rehkar streak badge unlock karein.',
    metric: 'streak',
    target: 3,
  },
  {
    id: 'xp_climber',
    title: 'XP Climber Challenge',
    description: 'Reach at least 250 total XP through chatting, games, or quizzes.',
    hindiHint: 'Chat, games ya quiz khelkar kam se kam 250 XP earn karein.',
    metric: 'games_or_xp',
    target: 250,
  },
  {
    id: 'community_spark',
    title: 'Group Energy Spark',
    description: 'Send 15 genuine messages in your active Telegram groups today.',
    hindiHint: 'Group ko active rakhein — 15 verified messages complete karein.',
    metric: 'messages',
    target: 15,
  },
  {
    id: 'weekend_champion',
    title: 'Weekend Champion',
    description: 'Claim your daily check-in reward and keep growing your level.',
    hindiHint: '/dailyreward claim karein aur apna level upgrade karein.',
    metric: 'daily_claim',
    target: 1,
  },
];

export function getUtcDateKey(date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

export function getIsoWeekKey(date = new Date()): string {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((d.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

export function getDailyChallengeForDate(date = new Date()): DailyChallengeSpec {
  const dayIndex = Math.floor(date.getTime() / 86400000) % ROTATING_DAILY_CHALLENGES.length;
  return ROTATING_DAILY_CHALLENGES[dayIndex];
}

// ============================================================
// JSONB Setting Persistence Helpers
// ============================================================

async function readJsonSetting<T>(key: string, fallback: T): Promise<T> {
  try {
    const rows = await db
      .select({ val: systemSettings.settingValue })
      .from(systemSettings)
      .where(eq(systemSettings.settingKey, key))
      .limit(1);
    if (rows.length === 0 || rows[0].val == null) return fallback;
    return rows[0].val as T;
  } catch {
    return fallback;
  }
}

async function writeJsonSetting(key: string, value: unknown): Promise<void> {
  const now = new Date();
  await db
    .insert(systemSettings)
    .values({
      settingKey: key,
      settingValue: value,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: systemSettings.settingKey,
      set: {
        settingValue: value,
        updatedAt: now,
      },
    });
}

// ============================================================
// Live Callback Telemetry (Real Event Counter)
// ============================================================

const pendingMetricDelta = {
  total: 0,
  succeeded: 0,
  failed: 0,
  byPrefix: new Map<string, { ok: number; fail: number }>(),
  lastFlushAt: 0,
};

export function recordCallbackMetric(callbackData: string, succeeded: boolean): void {
  const prefix = (callbackData.split(':')[0] || 'other').slice(0, 20);
  pendingMetricDelta.total += 1;
  if (succeeded) pendingMetricDelta.succeeded += 1;
  else pendingMetricDelta.failed += 1;
  const entry = pendingMetricDelta.byPrefix.get(prefix) || { ok: 0, fail: 0 };
  if (succeeded) entry.ok += 1;
  else entry.fail += 1;
  pendingMetricDelta.byPrefix.set(prefix, entry);

  const now = Date.now();
  if (pendingMetricDelta.total >= 5 || now - pendingMetricDelta.lastFlushAt > 20_000) {
    pendingMetricDelta.lastFlushAt = now;
    void flushCallbackMetrics();
  }
}

async function flushCallbackMetrics(): Promise<void> {
  if (pendingMetricDelta.total === 0) return;
  const addTotal = pendingMetricDelta.total;
  const addOk = pendingMetricDelta.succeeded;
  const addFail = pendingMetricDelta.failed;
  const prefixes = Array.from(pendingMetricDelta.byPrefix.entries());
  pendingMetricDelta.total = 0;
  pendingMetricDelta.succeeded = 0;
  pendingMetricDelta.failed = 0;
  pendingMetricDelta.byPrefix.clear();

  try {
    const stored = await readJsonSetting<CallbackMetricsStore>(CALLBACK_METRICS_KEY, {
      total: 0,
      succeeded: 0,
      failed: 0,
      byPrefix: {},
      updatedAt: new Date().toISOString(),
    });
    stored.total = Number(stored.total || 0) + addTotal;
    stored.succeeded = Number(stored.succeeded || 0) + addOk;
    stored.failed = Number(stored.failed || 0) + addFail;
    stored.byPrefix = stored.byPrefix || {};
    for (const [p, counts] of prefixes) {
      const prev = stored.byPrefix[p] || { ok: 0, fail: 0 };
      stored.byPrefix[p] = { ok: prev.ok + counts.ok, fail: prev.fail + counts.fail };
    }
    stored.updatedAt = new Date().toISOString();
    await writeJsonSetting(CALLBACK_METRICS_KEY, stored);
  } catch {
    // Non-fatal metrics flush
  }
}

// ============================================================
// Admin Config & Onboarding State Accessors
// ============================================================

export async function getViralGrowthAdminConfig(): Promise<ViralGrowthAdminConfig> {
  const stored = await readJsonSetting<Partial<ViralGrowthAdminConfig> | null>(
    ADMIN_CONFIG_KEY,
    null
  );
  return {
    ...DEFAULT_ADMIN_CONFIG,
    ...(stored || {}),
    groupOverrides: stored?.groupOverrides || {},
  };
}

export async function updateViralGrowthAdminConfig(
  patch: Partial<ViralGrowthAdminConfig>,
  updatedBy: string
): Promise<ViralGrowthAdminConfig> {
  const current = await getViralGrowthAdminConfig();
  const next: ViralGrowthAdminConfig = {
    ...current,
    ...patch,
    groupOverrides: patch.groupOverrides ?? current.groupOverrides,
    updatedAt: new Date().toISOString(),
    updatedBy,
  };
  await writeJsonSetting(ADMIN_CONFIG_KEY, next);
  return next;
}

async function getOnboardingStore(): Promise<OnboardingStore> {
  const raw = await readJsonSetting<OnboardingStore | null>(ONBOARDING_KEY, null);
  return {
    users: raw?.users && typeof raw.users === 'object' ? raw.users : {},
    updatedAt: raw?.updatedAt || new Date().toISOString(),
  };
}

/**
 * Checks whether this is the user's first /start interaction and persists it.
 * Returning users will NEVER be shown the full first-time tutorial again.
 */
export async function checkAndRecordUserOnboarding(telegramUserId: number | string): Promise<{
  isFirstTime: boolean;
  record: UserOnboardingRecord;
}> {
  const uid = String(telegramUserId);
  const store = await getOnboardingStore();
  const nowIso = new Date().toISOString();
  const existing = store.users[uid];

  if (existing) {
    existing.lastStartAt = nowIso;
    store.updatedAt = nowIso;
    await writeJsonSetting(ONBOARDING_KEY, store).catch(() => {});
    return { isFirstTime: false, record: existing };
  }

  const created: UserOnboardingRecord = {
    firstSeenAt: nowIso,
    lastStartAt: nowIso,
    completedGuide: false,
    skippedGuide: false,
    notificationsEnabled: true,
  };
  store.users[uid] = created;
  store.updatedAt = nowIso;
  await writeJsonSetting(ONBOARDING_KEY, store).catch(() => {});
  return { isFirstTime: true, record: created };
}

export async function updateUserOnboardingPreference(
  telegramUserId: number | string,
  patch: Partial<Pick<UserOnboardingRecord, 'completedGuide' | 'skippedGuide' | 'notificationsEnabled'>>
): Promise<UserOnboardingRecord> {
  const uid = String(telegramUserId);
  const store = await getOnboardingStore();
  const nowIso = new Date().toISOString();
  const current: UserOnboardingRecord = store.users[uid] || {
    firstSeenAt: nowIso,
    lastStartAt: nowIso,
    completedGuide: false,
    skippedGuide: false,
    notificationsEnabled: true,
  };
  const next: UserOnboardingRecord = {
    ...current,
    ...patch,
    lastStartAt: nowIso,
  };
  store.users[uid] = next;
  store.updatedAt = nowIso;
  await writeJsonSetting(ONBOARDING_KEY, store);
  return next;
}

// ============================================================
// Verified Group Installation Referral Credit (Anti-Abuse)
// ============================================================

export async function recordVerifiedGroupInstallReferral(params: {
  telegramChatId: string;
  groupId: number;
  groupTitle: string;
  actorTelegramId: string | null;
  memberCount: number;
}): Promise<{ credited: boolean; reason: string; coins?: number; xp?: number }> {
  const chatId = String(params.telegramChatId).trim();
  if (!/^-\d+$/.test(chatId)) {
    return { credited: false, reason: 'invalid_group_chat_id' };
  }
  const referrerId = (params.actorTelegramId || '').trim();
  if (!/^\d+$/.test(referrerId)) {
    return { credited: false, reason: 'missing_actor_id' };
  }

  const cfg = await getViralGrowthAdminConfig();
  if (!cfg.referralEnabled) {
    return { credited: false, reason: 'referrals_disabled' };
  }

  const store = await readJsonSetting<GroupReferralsStore>(GROUP_REFERRALS_KEY, {
    verifiedInstalls: {},
    dailyCounts: {},
    updatedAt: new Date().toISOString(),
  });

  // Strict anti-abuse: a group chat ID can ONLY ever be credited ONCE
  if (store.verifiedInstalls[chatId]) {
    return { credited: false, reason: 'group_already_counted' };
  }

  if (params.memberCount < cfg.antiAbuseMinGroupMembers) {
    return {
      credited: false,
      reason: `below_min_members_${cfg.antiAbuseMinGroupMembers}`,
    };
  }

  const today = getUtcDateKey();
  const refDays = store.dailyCounts[referrerId] || {};
  const todayCount = Number(refDays[today] || 0);
  if (todayCount >= cfg.maxReferralsPerDay) {
    return { credited: false, reason: 'daily_referral_cap_reached' };
  }

  const reward = await awardUserCoinsAndXp({
    user: { id: Number(referrerId), first_name: 'Group Referrer' },
    coinsDelta: cfg.referralGroupRewardCoins,
    xpDelta: cfg.referralGroupRewardXp,
    txKey: `group_ref_${chatId}`,
    txType: 'group_referral',
    description: `Verified group installation: ${params.groupTitle.slice(0, 60)}`,
  });

  if (!reward.ok) {
    return { credited: false, reason: reward.errorMessage || 'ledger_error' };
  }

  store.verifiedInstalls[chatId] = {
    telegramChatId: chatId,
    groupId: params.groupId,
    groupTitle: params.groupTitle,
    referrerTelegramId: referrerId,
    memberCount: params.memberCount,
    verifiedAt: new Date().toISOString(),
    rewardCoins: cfg.referralGroupRewardCoins,
    rewardXp: cfg.referralGroupRewardXp,
    rewardPaid: !reward.duplicate,
  };
  refDays[today] = todayCount + 1;
  store.dailyCounts[referrerId] = refDays;
  store.updatedAt = new Date().toISOString();
  await writeJsonSetting(GROUP_REFERRALS_KEY, store);

  await db
    .update(tgUserProfiles)
    .set({
      referralCount: sql`${tgUserProfiles.referralCount} + 1`,
      updatedAt: new Date(),
    })
    .where(eq(tgUserProfiles.telegramUserId, referrerId))
    .catch(() => {});

  await writeAuditLog({
    action: 'verified_group_referral_credited',
    targetType: 'group',
    targetId: String(params.groupId),
    status: 'success',
    details: {
      chatId,
      groupTitle: params.groupTitle,
      referrerId,
      memberCount: params.memberCount,
      coins: cfg.referralGroupRewardCoins,
      xp: cfg.referralGroupRewardXp,
    },
  }).catch(() => {});

  return {
    credited: true,
    reason: 'verified_group_install_credited',
    coins: cfg.referralGroupRewardCoins,
    xp: cfg.referralGroupRewardXp,
  };
}

// ============================================================
// Phase 8 — Group Admin Quick Setup Card (Live Permissions)
// ============================================================

export async function buildGroupAdminQuickSetupPayload(params: {
  group: typeof groups.$inferSelect;
  botUsername?: string | null;
}): Promise<{
  text: string;
  replyMarkup: { inline_keyboard: Array<Array<Record<string, string>>> };
}> {
  const g = params.group;
  const safeUser = resolveSafeBotUsername(params.botUsername || OFFICIAL_BOT_USERNAME);
  const isAdmin = g.botStatus === 'administrator' || g.botStatus === 'creator';
  const canDelete = Boolean(g.canDeleteMessages);
  const canRestrict = Boolean(g.canRestrictMembers);
  const canPin = Boolean(g.canPinMessages);

  // Ensure group settings exist without overwriting any existing config
  await getOrCreateGroupSettings(g.id).catch(() => {});

  const missingPerms: string[] = [];
  if (!isAdmin) missingPerms.push('Promote bot to Administrator (required for moderation & full tracking)');
  if (!canDelete) missingPerms.push('Delete Messages (needed for Anti-Spam, Anti-Link, Bad Words & /purge)');
  if (!canRestrict) missingPerms.push('Ban / Restrict Users (needed for Anti-Flood, /mute, /ban & /kick)');
  if (!canPin) missingPerms.push('Pin Messages (needed for /pin & Weekly Hall of Fame announcements)');

  const text = [
    '<blockquote>',
    '╭━━━〔 ୨୧ KRISH GROUP ୨୧ 〕━━━╮',
    '✦ <b>KRISH GROUP RANKING PRO — ACTIVATED</b> ✦',
    '',
    `♡ Welcome, <b>${escapeHtml(g.title)}</b>!`,
    '✧ Live ranking tracking is now active for this group.',
    '',
    '╭─〔 ʚɞ <b>LIVE PERMISSION CHECK</b> ʚɞ 〕',
    `│ ${isAdmin ? '✅' : '⚠️'} Admin Status: <b>${escapeHtml(g.botStatus.toUpperCase())}</b>`,
    `│ ${canDelete ? '✅' : '⚠️'} Delete Messages: <b>${canDelete ? 'Ready' : 'Missing'}</b>`,
    `│ ${canRestrict ? '✅' : '⚠️'} Restrict Members: <b>${canRestrict ? 'Ready' : 'Missing'}</b>`,
    `│ ${canPin ? '✅' : '⚠️'} Pin Messages: <b>${canPin ? 'Ready' : 'Missing'}</b>`,
    '╰──────────────',
    '',
    '╭─〔 ✧ <b>READY FEATURES</b> ✧ 〕',
    '│ 🏆 Live Rankings &amp; Weekly Battles (<code>/rank</code> · <code>/groupbattle</code>)',
    '│ 🎮 Daily Games &amp; Challenges (<code>/games</code> · <code>/myprogress</code>)',
    '│ 🛡️ Anti-Spam, Anti-Flood &amp; Locks (<code>/protection</code> · <code>/settings</code>)',
    '│ 📊 Member Stats &amp; Weekly Winners (<code>/stats</code> · <code>/weeklywinners</code>)',
    '╰──────────────',
    ...(missingPerms.length > 0
      ? [
          '',
          '<b>⚡ Admin Quick Setup (Optional Perms):</b>',
          ...missingPerms.map((p) => `• ${escapeHtml(p)}`),
          `<i>Go to Group Info → Administrators → @${escapeHtml(safeUser)} to enable.</i>`,
        ]
      : ['', '✅ <b>All recommended permissions are enabled!</b>']),
    '',
    KAWAII_FOOTER,
    '</blockquote>',
  ].join('\n');

  const replyMarkup = {
    inline_keyboard: [
      [
        { text: '🛡️ Protection Guide', callback_data: 'ux:protection' },
        { text: '⚙️ Group Settings', callback_data: 'kui:settings' },
      ],
      [
        { text: '⚔️ Join Group Battle', callback_data: 'ux:battle:join' },
        { text: '📖 Admin Guide', callback_data: 'ux:guide:3' },
      ],
      [
        { text: '🏠 Main Menu', callback_data: 'home:main' },
        { text: '✕ Close', callback_data: 'kui:close' },
      ],
    ],
  };

  return { text, replyMarkup };
}

// ============================================================
// Phase 4 — First-Time Onboarding & Multi-Page Quick Guide
// ============================================================

export function buildFirstTimeWelcomeCard(params: {
  userName: string;
  botUsername?: string | null;
}): {
  text: string;
  replyMarkup: { inline_keyboard: Array<Array<Record<string, string>>> };
} {
  const inviteUrl = getBotInviteUrl(params.botUsername);
  const text = [
    '<blockquote>',
    '╭━━━〔 ୨୧ KRISH GROUP ୨୧ 〕━━━╮',
    '✦ <b>KRISH GROUP RANKING PRO</b> ✦',
    '',
    `♡ Welcome <b>${escapeHtml(params.userName)}</b>! ʚɞ`,
    '✧ <i>First-time quick intro (shown only once):</i>',
    '',
    '<b>What this bot does for you:</b>',
    '• 🏆 <b>Group Rankings</b> — Track daily, weekly &amp; monthly top members &amp; groups',
    '• 🎮 <b>Games &amp; Daily Rewards</b> — Play Wordle, Quiz, Cricket &amp; claim <code>/dailyreward</code>',
    '• 🛡️ <b>Group Protection</b> — Anti-spam, anti-flood, bad-word &amp; link shield',
    '• ⚔️ <b>Group Battles</b> — Compete with other communities every week!',
    '',
    '<b>How to use commands:</b>',
    'Type a slash command like <code>/profile</code>, <code>/rank</code>, or <code>/help</code> — or simply tap the buttons below!',
    '',
    KAWAII_FOOTER,
    '</blockquote>',
  ].join('\n');

  const replyMarkup = {
    inline_keyboard: [
      [{ text: '➕ ADD ME TO YOUR GROUP', url: inviteUrl }],
      [
        { text: '📖 Open Quick Guide', callback_data: 'ux:guide:1' },
        { text: '⏭️ Skip to Main Menu', callback_data: 'ux:skip' },
      ],
      [
        { text: '✨ Discover Features', callback_data: 'ux:features:1' },
        { text: '✕ Close', callback_data: 'kui:close' },
      ],
    ],
  };

  return { text, replyMarkup };
}

export function buildQuickGuidePage(page: number, botUsername?: string | null): {
  text: string;
  replyMarkup: { inline_keyboard: Array<Array<Record<string, string>>> };
} {
  const safePage = Math.max(1, Math.min(3, Math.floor(page) || 1));
  const inviteUrl = getBotInviteUrl(botUsername);

  const pages: Record<number, { title: string; lines: string[] }> = {
    1: {
      title: 'Step 1/3 — Getting Started (Shuru Kaise Karein)',
      lines: [
        '♡ <b>Welcome to KRISH GROUP RANKING PRO!</b>',
        'Yeh bot aapke Telegram groups ko active, safe aur entertaining banata hai.',
        '',
        '<b>Top 4 Commands to Try Right Now:</b>',
        '• <code>/profile</code> — Apna Level, XP, Coins aur Badges dekhein',
        '• <code>/dailyreward</code> — Roz free Coins aur XP streak claim karein',
        '• <code>/myprogress</code> — Aaj ka Daily Challenge aur Weekly Mission dekhein',
        '• <code>/help</code> — 20 easy categories mein saare commands explore karein',
      ],
    },
    2: {
      title: 'Step 2/3 — Daily Fun, Rankings & Rewards',
      lines: [
        '✧ <b>Earn XP, Climb Ranks &amp; Play Games Every Day:</b>',
        '',
        '• 🏆 <b>Rankings:</b> <code>/rank</code>, <code>/daily</code>, <code>/topgroups</code>, <code>/weeklywinners</code>',
        '• 🎮 <b>Games:</b> <code>/games</code>, <code>/wordle</code>, <code>/hangman</code>, <code>/quiz</code>, <code>/cricket</code>',
        '• 🎁 <b>Rewards:</b> <code>/dailyreward</code>, <code>/streak</code>, <code>/missions</code>, <code>/achievements</code>',
        '• 🔗 <b>Refer &amp; Grow:</b> <code>/refer</code> se apne doston ya groups ko invite karein!',
        '',
        '<i>Tip: Group mein genuine chat karne par automatic XP &amp; group rank badhta hai!</i>',
      ],
    },
    3: {
      title: 'Step 3/3 — Add Bot to Your Group (Admin Setup)',
      lines: [
        '🛡️ <b>Apne Group Mein Bot Kaise Setup Karein:</b>',
        '',
        '1. Neeche <b>➕ ADD ME TO YOUR GROUP</b> button par tap karein.',
        '2. Apna group select karein jahan aap <b>Admin</b> hain.',
        '3. Bot ko <b>Administrator</b> banayein (Delete + Restrict + Pin) taaki Anti-Spam, Anti-Flood aur Ranking smoothly chale.',
        '4. Group mein <code>/protection</code>, <code>/settings</code>, aur <code>/joinbattle</code> run karein!',
        '',
        '<i>Note: Telegram permissions direct Telegram app mein hi grant hoti hain.</i>',
      ],
    },
  };

  const p = pages[safePage];
  const text = [
    '<blockquote>',
    `╭━━━〔 ୨୧ QUICK GUIDE (${safePage}/3) ୨୧ 〕━━━╮`,
    `✦ <b>${p.title}</b>`,
    '',
    ...p.lines,
    '',
    KAWAII_FOOTER,
    '</blockquote>',
  ].join('\n');

  const prevGuidePage = safePage > 1 ? safePage - 1 : 3;
  const navRow: Array<Record<string, string>> = [
    {
      text: safePage > 1 ? '⬅️ Previous' : '⏮ Page 3',
      callback_data: `ux:guide:${prevGuidePage}`,
    },
    { text: `📖 ${safePage}/3`, callback_data: `ux:guide:noop:${safePage}` },
    safePage < 3
      ? { text: 'Next ➡️', callback_data: `ux:guide:${safePage + 1}` }
      : { text: '✅ Finish Guide', callback_data: 'ux:guide:done' },
  ];

  const replyMarkup = {
    inline_keyboard: [
      navRow,
      [{ text: '➕ ADD ME TO YOUR GROUP', url: inviteUrl }],
      [
        { text: '✨ Features', callback_data: 'ux:features:1' },
        { text: '📚 Help Menu', callback_data: 'ahelp:home:1' },
      ],
      [
        { text: '🏠 Main Menu', callback_data: 'home:main' },
        { text: '✕ Close', callback_data: 'kui:close' },
      ],
    ],
  };

  return { text, replyMarkup };
}

// ============================================================
// Phase 7 — Feature Discovery (Strictly Live, Verified Features)
// ============================================================

export function buildFeatureDiscoveryPage(page: number, botUsername?: string | null): {
  text: string;
  replyMarkup: { inline_keyboard: Array<Array<Record<string, string>>> };
} {
  const safePage = Math.max(1, Math.min(2, Math.floor(page) || 1));
  const inviteUrl = getBotInviteUrl(botUsername);
  const totalCmds = ALL_BOT_COMMAND_NAMES.size;

  const pageBody =
    safePage === 1
      ? [
          '╭─〔 🔥 <b>10 CORE FEATURE CATEGORIES</b> 〕',
          '│ 🏆 <b>Rankings:</b> Live Group &amp; Member Leaderboards (<code>/rank</code> · <code>/topgroups</code>)',
          '│ 🎮 <b>Games:</b> Wordle, Hangman, UNO, Mines, Cricket &amp; Quiz (<code>/games</code>)',
          '│ 👤 <b>Member Info:</b> Profiles, XP Levels, Badges &amp; Owner Info (<code>/profile</code> · <code>/owner</code>)',
          '│ 🏰 <b>Group Mgmt:</b> Welcome, Rules, Filters, Tag-All &amp; Settings (<code>/settings</code>)',
          '│ 🛡️ <b>Protection:</b> Anti-Spam, Anti-Flood, Anti-Link &amp; Shield (<code>/protection</code>)',
          '╰──────────────',
          '',
          '╭─〔 🌱 <b>QUICK START STEPS</b> 〕',
          '│ 1. Tap <b>Infinite Keyboard</b> buttons below chat anytime (<code>/keyboard</code>)',
          '│ 2. Claim <code>/dailyreward</code> &amp; inspect <code>/myprogress</code>',
          '│ 3. Run <code>/commands</code> to browse all 10 categories with Usage',
          '╰──────────────',
        ]
      : [
          '╭─〔 📊 <b>ANALYTICS, REWARDS &amp; OWNER TOOLS</b> 〕',
          '│ 📊 <b>Statistics:</b> Live Group Insights, Health &amp; Wrapped (<code>/statistics</code>)',
          '│ 🎁 <b>Rewards:</b> Daily Streaks, Challenges, Coins &amp; Referrals (<code>/refer</code>)',
          '│ ⚔️ <b>Competition:</b> Weekly Group Battles &amp; Hall of Fame (<code>/competition</code>)',
          '│ ⚙️ <b>Admin Tools:</b> Verified Broadcasts, Channels &amp; Backups (<code>/admin</code>)',
          '│ 👑 <b>Owner Tools:</b> Growth Panel, Community Links &amp; Control (<code>/ownerpanel</code>)',
          '│ 🎵 <b>Music:</b> Intentionally Disabled by Owner (no audio playback)',
          '╰──────────────',
          '',
          `<i>All ${totalCmds.toLocaleString()} commands are verified in the live registry. Tap Categories below to browse every command with Usage &amp; Permissions.</i>`,
        ];

  const text = [
    '<blockquote>',
    `╭━━━〔 ୨୧ FEATURE DISCOVERY (${safePage}/2) ୨୧ 〕━━━╮`,
    '✦ <b>KRISH GROUP RANKING PRO — REAL FEATURES</b> ✦',
    '',
    ...pageBody,
    '',
    KAWAII_FOOTER,
    '</blockquote>',
  ].join('\n');

  const replyMarkup = {
    inline_keyboard: [
      [
        {
          text: safePage === 1 ? '📊 Stats, Rewards & Owner ➡️' : '⬅️ Rankings, Games & Shield',
          callback_data: `ux:features:${safePage === 1 ? 2 : 1}`,
        },
      ],
      [
        { text: '📚 10 Command Categories', callback_data: 'cmdexp:home' },
        { text: '👑 Owner Info', callback_data: 'ux:owner' },
      ],
      [
        { text: '⚔️ Group Battle', callback_data: 'ux:battle' },
        { text: '🎁 Daily Rewards', callback_data: 'ux:rewards' },
      ],
      [{ text: '➕ ADD ME TO YOUR GROUP', url: inviteUrl }],
      [
        { text: '⬅️ Back', callback_data: 'ux:back' },
        { text: '🏠 Main Menu', callback_data: 'home:main' },
        { text: '✕ Close', callback_data: 'kui:close' },
      ],
    ],
  };

  return { text, replyMarkup };
}

// ============================================================
// Feature 1 — Daily Engagement (/myprogress, /levelinfo, Rewards)
// ============================================================

export function xpRequiredForLevel(level: number): number {
  const safe = Math.max(1, Math.floor(level));
  // Matches existing bot level progression curve cleanly
  return safe * 250;
}

async function getUserTodayActivityCount(telegramUserId: string): Promise<number> {
  try {
    const today = getUtcDateKey();
    const [row] = await db
      .select({
        totalMsgs: sql<number>`coalesce(sum(${groupMembers.messageCount}), 0)::int`,
        recentCount: sql<number>`count(*) filter (where ${groupMembers.lastSeenAt} >= ${today}::date)::int`,
      })
      .from(groupMembers)
      .where(eq(groupMembers.telegramUserId, telegramUserId));
    // Also count actual today's activity via groupMembers rows seen today
    const rows = await db
      .select({ msgs: groupMembers.messageCount, lastAt: groupMembers.lastSeenAt })
      .from(groupMembers)
      .where(eq(groupMembers.telegramUserId, telegramUserId));
    let activeTodayMsgs = 0;
    const todayStart = Date.parse(`${today}T00:00:00.000Z`);
    for (const r of rows) {
      if (r.lastAt && r.lastAt.getTime() >= todayStart) {
        activeTodayMsgs += Math.min(Number(r.msgs || 0), 100);
      }
    }
    return Math.max(activeTodayMsgs, Number(row?.recentCount || 0));
  } catch {
    return 0;
  }
}

export async function buildMyProgressView(params: {
  user: { id: number; first_name?: string; last_name?: string; username?: string };
}): Promise<{
  text: string;
  replyMarkup: { inline_keyboard: Array<Array<Record<string, string>>> };
}> {
  const uid = String(params.user.id);
  const today = getUtcDateKey();
  const weekKey = getIsoWeekKey();
  const challenge = getDailyChallengeForDate();

  const [prof, cfg, progStore, todayMsgs, achCountRow] = await Promise.all([
    ensureTgUserProfile(params.user),
    getViralGrowthAdminConfig(),
    readJsonSetting<DailyProgressStore>(DAILY_PROGRESS_KEY, {
      completedChallenges: {},
      claimedWeeklyMissions: {},
      totalChallengeAttempts: 0,
      totalChallengeCompletions: 0,
      updatedAt: new Date().toISOString(),
    }),
    getUserTodayActivityCount(uid),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(userAchievements)
      .where(eq(userAchievements.telegramUserId, uid)),
  ]);

  const dailyClaimedToday = prof.lastDailyDate === today;
  const challengeKey = `${uid}:${challenge.id}`;
  const challengeAlreadyClaimed = (progStore.completedChallenges[today] || []).includes(challengeKey);
  const weeklyMissionClaimed = (progStore.claimedWeeklyMissions[weekKey] || []).includes(uid);

  let challengeCurrent = 0;
  if (challenge.metric === 'messages') challengeCurrent = todayMsgs;
  else if (challenge.metric === 'daily_claim') challengeCurrent = dailyClaimedToday ? 1 : 0;
  else if (challenge.metric === 'streak') challengeCurrent = Number(prof.streakDays || 0);
  else challengeCurrent = Number(prof.xp || 0);

  const challengeEligible = challengeCurrent >= challenge.target;
  const weeklyTargetStreak = 3;
  const weeklyEligible = Number(prof.streakDays || 0) >= weeklyTargetStreak || Number(prof.xp || 0) >= 500;

  const curLevel = Number(prof.level || 1);
  const curXp = Number(prof.xp || 0);
  const nextLvXp = xpRequiredForLevel(curLevel);
  const progressPct = Math.min(100, Math.round((curXp % nextLvXp) / Math.max(1, nextLvXp) * 100));
  const filledBlocks = Math.round(progressPct / 10);
  const bar = '█'.repeat(filledBlocks) + '░'.repeat(10 - filledBlocks);

  const text = [
    '<blockquote>',
    '╭━━━〔 ୨୧ DAILY ENGAGEMENT &amp; PROGRESS ୨୧ 〕━━━╮',
    `♡ Player: <b>${escapeHtml(params.user.first_name || 'Member')}</b> · <b>Lv.${curLevel}</b>`,
    `✧ XP: <code>${curXp.toLocaleString()}</code> [${bar} ${progressPct}%]`,
    `💰 Coins: <b>${Number(prof.coins || 0).toLocaleString()}</b> · 🔥 Streak: <b>${Number(prof.streakDays || 0)}d</b> · 🏅 Badges: <b>${Number(achCountRow[0]?.count || 0)}</b>`,
    '',
    '╭─〔 🎁 <b>DAILY CHECK-IN REWARD</b> 〕',
    `│ Status: <b>${dailyClaimedToday ? '✅ Claimed Today' : '🟢 Ready to Claim!'}</b>`,
    `│ Reward: <b>+${cfg.dailyRewardCoins} coins</b> &amp; <b>+${cfg.dailyRewardXp} XP</b> (Cooldown: ${cfg.dailyCooldownHours}h)`,
    '╰──────────────',
    '',
    '╭─〔 🎯 <b>TODAY\'S ROTATING CHALLENGE</b> 〕',
    cfg.dailyChallengesEnabled
      ? `│ <b>${escapeHtml(challenge.title)}</b>\n│ ${escapeHtml(challenge.description)}\n│ <i>${escapeHtml(challenge.hindiHint)}</i>\n│ Progress: <b>${Math.min(challengeCurrent, challenge.target)}/${challenge.target}</b> — ${challengeAlreadyClaimed ? '✅ Claimed' : challengeEligible ? '🟢 Ready to Claim!' : '⏳ In Progress'}\n│ Reward: <b>+${cfg.challengeRewardCoins} coins</b> &amp; <b>+${cfg.challengeRewardXp} XP</b>`
      : '│ ⏸️ Daily challenges are currently paused by Owner.',
    '╰──────────────',
    '',
    `╭─〔 📅 <b>WEEKLY MISSION (${escapeHtml(weekKey)})</b> 〕`,
    `│ Goal: Reach 3-day streak or 500+ XP — <b>${weeklyMissionClaimed ? '✅ Claimed' : weeklyEligible ? '🟢 Ready (+250 coins / +100 XP)' : '⏳ Keep going!'}</b>`,
    '╰──────────────',
    '',
    KAWAII_FOOTER,
    '</blockquote>',
  ].join('\n');

  const actionRow: Array<Record<string, string>> = [];
  if (!dailyClaimedToday) {
    actionRow.push({ text: '🎁 Claim Daily Reward', callback_data: 'ux:claim:daily' });
  }
  if (cfg.dailyChallengesEnabled && challengeEligible && !challengeAlreadyClaimed) {
    actionRow.push({ text: '🎯 Claim Challenge', callback_data: 'ux:claim:challenge' });
  }
  if (weeklyEligible && !weeklyMissionClaimed) {
    actionRow.push({ text: '📅 Claim Weekly', callback_data: 'ux:claim:weekly' });
  }

  const rows: Array<Array<Record<string, string>>> = [];
  if (actionRow.length > 0) rows.push(actionRow.slice(0, 2));
  if (actionRow.length > 2) rows.push(actionRow.slice(2));
  rows.push([
    { text: '🏅 Achievements', callback_data: 'home:achievements' },
    { text: '📈 Level Info', callback_data: 'ux:levelinfo' },
  ]);
  rows.push([
    { text: '🔄 Refresh', callback_data: 'ux:rewards' },
    { text: '🏠 Main Menu', callback_data: 'home:main' },
    { text: '✕ Close', callback_data: 'kui:close' },
  ]);

  return { text, replyMarkup: { inline_keyboard: rows } };
}

export async function claimDailyOrChallengeReward(params: {
  user: { id: number; first_name?: string; last_name?: string; username?: string };
  kind: 'daily' | 'challenge' | 'weekly';
}): Promise<{ ok: boolean; message: string; unlockedBadge?: string }> {
  const uid = String(params.user.id);
  const today = getUtcDateKey();
  const weekKey = getIsoWeekKey();
  const [prof, cfg] = await Promise.all([
    ensureTgUserProfile(params.user),
    getViralGrowthAdminConfig(),
  ]);

  if (params.kind === 'daily') {
    if (prof.lastDailyDate === today) {
      return { ok: false, message: 'You already claimed today\'s Daily Reward! Come back tomorrow UTC.' };
    }
    const yesterday = getUtcDateKey(new Date(Date.now() - 86400000));
    const nextStreak = prof.lastDailyDate === yesterday ? Number(prof.streakDays || 0) + 1 : 1;
    const streakBonus = Math.min(200, (nextStreak - 1) * 15);
    const coins = cfg.dailyRewardCoins + streakBonus;
    const xp = cfg.dailyRewardXp;

    const tx = await awardUserCoinsAndXp({
      user: params.user,
      coinsDelta: coins,
      xpDelta: xp,
      txKey: `ux_daily_${uid}_${today}`,
      txType: 'daily_reward',
      description: `Daily check-in reward (${today}, streak ${nextStreak}d)`,
    });
    if (!tx.ok || tx.duplicate) {
      return { ok: false, message: tx.duplicate ? 'Daily reward already claimed today.' : (tx.errorMessage || 'Reward claim failed.') };
    }

    await db
      .update(tgUserProfiles)
      .set({
        lastDailyDate: today,
        streakDays: nextStreak,
        bestStreak: Math.max(Number(prof.bestStreak || 0), nextStreak),
        updatedAt: new Date(),
      })
      .where(eq(tgUserProfiles.telegramUserId, uid));

    let unlockedBadge: string | undefined;
    if (nextStreak === 3 || nextStreak === 7 || nextStreak === 30) {
      unlockedBadge = await grantAchievementIfNew(
        uid,
        `streak_${nextStreak}d`,
        `${nextStreak}-Day Streak Keeper`,
        '🔥'
      );
    }

    return {
      ok: true,
      message: `Claimed +${coins} coins & +${xp} XP! Streak: ${nextStreak} day(s)${unlockedBadge ? ` · New Badge: ${unlockedBadge}` : ''}`,
      unlockedBadge,
    };
  }

  const progStore = await readJsonSetting<DailyProgressStore>(DAILY_PROGRESS_KEY, {
    completedChallenges: {},
    claimedWeeklyMissions: {},
    totalChallengeAttempts: 0,
    totalChallengeCompletions: 0,
    updatedAt: new Date().toISOString(),
  });

  if (params.kind === 'challenge') {
    if (!cfg.dailyChallengesEnabled) {
      return { ok: false, message: 'Daily challenges are currently paused by the Owner.' };
    }
    const challenge = getDailyChallengeForDate();
    const list = progStore.completedChallenges[today] || [];
    const challengeKey = `${uid}:${challenge.id}`;
    if (list.includes(challengeKey)) {
      return { ok: false, message: 'You already claimed today\'s Daily Challenge reward!' };
    }

    const todayMsgs = await getUserTodayActivityCount(uid);
    let currentVal = 0;
    if (challenge.metric === 'messages') currentVal = todayMsgs;
    else if (challenge.metric === 'daily_claim') currentVal = prof.lastDailyDate === today ? 1 : 0;
    else if (challenge.metric === 'streak') currentVal = Number(prof.streakDays || 0);
    else currentVal = Number(prof.xp || 0);

    progStore.totalChallengeAttempts = Number(progStore.totalChallengeAttempts || 0) + 1;
    if (currentVal < challenge.target) {
      await writeJsonSetting(DAILY_PROGRESS_KEY, progStore).catch(() => {});
      return {
        ok: false,
        message: `Challenge not complete yet (${currentVal}/${challenge.target}). ${challenge.description}`,
      };
    }

    const tx = await awardUserCoinsAndXp({
      user: params.user,
      coinsDelta: cfg.challengeRewardCoins,
      xpDelta: cfg.challengeRewardXp,
      txKey: `ux_challenge_${uid}_${today}_${challenge.id}`,
      txType: 'daily_challenge',
      description: `Daily challenge completed: ${challenge.title}`,
    });
    if (!tx.ok || tx.duplicate) {
      return { ok: false, message: tx.duplicate ? 'Challenge already claimed today.' : (tx.errorMessage || 'Claim failed.') };
    }

    progStore.completedChallenges[today] = [...list, challengeKey];
    progStore.totalChallengeCompletions = Number(progStore.totalChallengeCompletions || 0) + 1;
    progStore.updatedAt = new Date().toISOString();
    await writeJsonSetting(DAILY_PROGRESS_KEY, progStore);

    const unlockedBadge = await grantAchievementIfNew(
      uid,
      'first_daily_challenge',
      'Daily Challenger',
      '🎯'
    );

    return {
      ok: true,
      message: `Challenge "${challenge.title}" claimed! +${cfg.challengeRewardCoins} coins & +${cfg.challengeRewardXp} XP${unlockedBadge ? ` · New Badge: ${unlockedBadge}` : ''}`,
      unlockedBadge,
    };
  }

  // Weekly mission claim
  const weekList = progStore.claimedWeeklyMissions[weekKey] || [];
  if (weekList.includes(uid)) {
    return { ok: false, message: `You already claimed your Weekly Mission reward for ${weekKey}.` };
  }
  const eligible = Number(prof.streakDays || 0) >= 3 || Number(prof.xp || 0) >= 500;
  if (!eligible) {
    return { ok: false, message: 'Reach a 3-day streak or 500+ total XP to claim this week\'s mission!' };
  }

  const tx = await awardUserCoinsAndXp({
    user: params.user,
    coinsDelta: 250,
    xpDelta: 100,
    txKey: `ux_weekly_mission_${uid}_${weekKey}`,
    txType: 'weekly_mission',
    description: `Weekly mission completed (${weekKey})`,
  });
  if (!tx.ok || tx.duplicate) {
    return { ok: false, message: tx.duplicate ? 'Weekly mission already claimed.' : (tx.errorMessage || 'Claim failed.') };
  }

  progStore.claimedWeeklyMissions[weekKey] = [...weekList, uid];
  progStore.updatedAt = new Date().toISOString();
  await writeJsonSetting(DAILY_PROGRESS_KEY, progStore);

  return {
    ok: true,
    message: `Weekly Mission (${weekKey}) claimed! +250 coins & +100 XP!`,
  };
}

async function grantAchievementIfNew(
  telegramUserId: string,
  badgeKey: string,
  badgeTitle: string,
  badgeIcon: string
): Promise<string | undefined> {
  try {
    const existing = await db
      .select({ id: userAchievements.id })
      .from(userAchievements)
      .where(
        and(
          eq(userAchievements.telegramUserId, telegramUserId),
          eq(userAchievements.badgeKey, badgeKey)
        )
      )
      .limit(1);
    if (existing.length > 0) return undefined;
    await db
      .insert(userAchievements)
      .values({
        telegramChatId: 'global',
        telegramUserId,
        badgeKey,
        badgeTitle,
        badgeIcon,
      })
      .onConflictDoNothing();
    return `${badgeIcon} ${badgeTitle}`;
  } catch {
    return undefined;
  }
}

export async function buildLevelInfoView(user: {
  id: number;
  first_name?: string;
  last_name?: string;
  username?: string;
}): Promise<{
  text: string;
  replyMarkup: { inline_keyboard: Array<Array<Record<string, string>>> };
}> {
  const uid = String(user.id);
  const [prof, higherCountRow] = await Promise.all([
    ensureTgUserProfile(user),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(tgUserProfiles)
      .where(sql`${tgUserProfiles.xp} > (select coalesce(xp, 0) from tg_user_profiles where telegram_user_id = ${uid} limit 1)`),
  ]);
  const level = Number(prof.level || 1);
  const xp = Number(prof.xp || 0);
  const globalRank = Number(higherCountRow[0]?.count || 0) + 1;
  const nextMilestone = (Math.floor(xp / 250) + 1) * 250;
  const xpRemaining = Math.max(0, nextMilestone - xp);

  const tierName =
    level >= 50
      ? '👑 Mythic Legend'
      : level >= 25
        ? '💎 Diamond Elite'
        : level >= 15
          ? '🔥 Platinum Champion'
          : level >= 8
            ? '⭐ Gold Contender'
            : level >= 3
              ? '🌸 Rising Star'
              : '🌱 New Adventurer';

  const text = [
    '<blockquote>',
    '╭━━━〔 ୨୧ LEVEL &amp; XP SYSTEM ୨୧ 〕━━━╮',
    `♡ Member: <b>${escapeHtml(user.first_name || 'Member')}</b>`,
    `✧ Current Level: <b>Lv.${level}</b> (${tierName})`,
    `✧ Total Verified XP: <b>${xp.toLocaleString()} XP</b>`,
    `✧ Global XP Rank: <b>#${globalRank}</b>`,
    `✧ Next Level Milestone: <b>${xpRemaining.toLocaleString()} XP needed</b>`,
    '',
    '<b>How to Earn Real XP:</b>',
    '• Chat actively in verified groups (anti-spam protected)',
    '• Claim <code>/dailyreward</code> &amp; complete <code>/myprogress</code> daily challenges',
    '• Play <code>/wordle</code>, <code>/hangman</code>, <code>/quiz</code> &amp; <code>/cricket</code>',
    '• Invite real groups using <code>/refer</code>',
    '',
    KAWAII_FOOTER,
    '</blockquote>',
  ].join('\n');

  return {
    text,
    replyMarkup: {
      inline_keyboard: [
        [
          { text: '🎁 Daily Progress', callback_data: 'ux:rewards' },
          { text: '👤 My Profile', callback_data: 'kui:profile' },
        ],
        [
          { text: '🏠 Main Menu', callback_data: 'home:main' },
          { text: '✕ Close', callback_data: 'kui:close' },
        ],
      ],
    },
  };
}

// ============================================================
// Feature 2 — Weekly Group vs Group Battle Engine
// ============================================================

async function getGroupBattlesStore(): Promise<GroupBattlesStore> {
  const weekKey = getIsoWeekKey();
  const raw = await readJsonSetting<GroupBattlesStore | null>(GROUP_BATTLES_KEY, null);
  const store: GroupBattlesStore = {
    activeWeekKey: raw?.activeWeekKey || weekKey,
    participantsByWeek: raw?.participantsByWeek || {},
    history: Array.isArray(raw?.history) ? raw.history : [],
    updatedAt: raw?.updatedAt || new Date().toISOString(),
  };

  // Auto-finalize previous week's battle into history when week rolls over
  if (store.activeWeekKey !== weekKey) {
    const prevWeek = store.activeWeekKey;
    const prevParticipants = store.participantsByWeek[prevWeek] || {};
    const alreadyRecorded = store.history.some((h) => h.weekKey === prevWeek);
    if (!alreadyRecorded) {
      const topPrev = await db
        .select({
          groupId: weeklyScores.groupId,
          totalScore: weeklyScores.totalScore,
          activeParticipants: weeklyScores.activeParticipants,
          messageCount: weeklyScores.messageCount,
          title: groups.title,
          chatId: groups.telegramChatId,
        })
        .from(weeklyScores)
        .innerJoin(groups, eq(weeklyScores.groupId, groups.id))
        .where(and(eq(weeklyScores.scoreWeek, prevWeek), eq(groups.isActive, true)))
        .orderBy(desc(weeklyScores.totalScore))
        .limit(5)
        .catch(() => []);

      const filtered =
        Object.keys(prevParticipants).length > 0
          ? topPrev.filter((r) => Boolean(prevParticipants[r.chatId]))
          : topPrev;
      const ranked = filtered.length > 0 ? filtered : topPrev;
      if (ranked[0]) {
        store.history = [
          {
            weekKey: prevWeek,
            winnerGroupId: ranked[0].groupId,
            winnerChatId: ranked[0].chatId,
            winnerTitle: ranked[0].title,
            score: Math.round(Number(ranked[0].totalScore || 0)),
            activeParticipants: Number(ranked[0].activeParticipants || 0),
            messagesCount: Number(ranked[0].messageCount || 0),
            runnerUpTitle: ranked[1]?.title || null,
            runnerUpScore: ranked[1] ? Math.round(Number(ranked[1].totalScore || 0)) : 0,
            recordedAt: new Date().toISOString(),
            announced: false,
          },
          ...store.history,
        ].slice(0, 25);
      }
    }
    store.activeWeekKey = weekKey;
    store.updatedAt = new Date().toISOString();
    await writeJsonSetting(GROUP_BATTLES_KEY, store).catch(() => {});
  }

  return store;
}

export async function enrollGroupInWeeklyBattle(params: {
  chatId: string | number;
  userId: number;
  username?: string;
}): Promise<{ ok: boolean; message: string }> {
  const cfg = await getViralGrowthAdminConfig();
  if (!cfg.groupBattleEnabled) {
    return { ok: false, message: 'Weekly Group Battles are currently paused by the Owner.' };
  }
  const chatIdStr = String(params.chatId);
  if (!/^-\d+$/.test(chatIdStr)) {
    return { ok: false, message: 'Run /joinbattle inside a verified Telegram group where you are an Admin.' };
  }

  const [ownerOk, actor, tgAdmin] = await Promise.all([
    isBotOwner(params.userId, params.username),
    getTelegramActorContext(params.userId, params.username),
    isTelegramChatAdministrator(chatIdStr, params.userId),
  ]);
  if (!ownerOk && !actor.isAdmin && !tgAdmin.isAdmin) {
    return { ok: false, message: 'Only a Group Administrator can enroll this group in the Weekly Battle.' };
  }

  const [grp] = await db
    .select()
    .from(groups)
    .where(and(eq(groups.telegramChatId, chatIdStr), eq(groups.isActive, true), eq(groups.isVerified, true)))
    .limit(1);
  if (!grp) {
    return { ok: false, message: 'This group is not verified yet. Ensure the bot is active and run /addgroup.' };
  }

  const store = await getGroupBattlesStore();
  const wk = store.activeWeekKey;
  const map = store.participantsByWeek[wk] || {};
  if (map[chatIdStr]) {
    return { ok: true, message: `${grp.title} is already competing in Week ${wk} Battle!` };
  }

  map[chatIdStr] = {
    groupId: grp.id,
    telegramChatId: chatIdStr,
    title: grp.title,
    username: grp.username,
    joinedAt: new Date().toISOString(),
    joinedByTelegramId: String(params.userId),
  };
  store.participantsByWeek[wk] = map;
  store.updatedAt = new Date().toISOString();
  await writeJsonSetting(GROUP_BATTLES_KEY, store);

  await writeAuditLog({
    action: 'group_battle_enrolled',
    targetType: 'group',
    targetId: String(grp.id),
    status: 'success',
    details: { weekKey: wk, chatId: chatIdStr, title: grp.title, byUser: params.userId },
  }).catch(() => {});

  return {
    ok: true,
    message: `⚔️ ${grp.title} has joined the Weekly Group Battle (${wk})! Every verified message & active member boosts your live score.`,
  };
}

export async function buildGroupBattleBoardView(params: {
  chatId?: string | number;
  isGroup?: boolean;
}): Promise<{
  text: string;
  replyMarkup: { inline_keyboard: Array<Array<Record<string, string>>> };
}> {
  const [cfg, store] = await Promise.all([
    getViralGrowthAdminConfig(),
    getGroupBattlesStore(),
  ]);
  const wk = store.activeWeekKey;
  const enrolledMap = store.participantsByWeek[wk] || {};
  const enrolledCount = Object.keys(enrolledMap).length;

  const liveWeeklyRows = await db
    .select({
      groupId: weeklyScores.groupId,
      totalScore: weeklyScores.totalScore,
      messageCount: weeklyScores.messageCount,
      activeParticipants: weeklyScores.activeParticipants,
      title: groups.title,
      chatId: groups.telegramChatId,
      memberCount: groups.memberCount,
    })
    .from(weeklyScores)
    .innerJoin(groups, eq(weeklyScores.groupId, groups.id))
    .where(and(eq(weeklyScores.scoreWeek, wk), eq(groups.isActive, true), eq(groups.isVerified, true)))
    .orderBy(desc(weeklyScores.totalScore))
    .limit(15);

  // Strictly negative valid group chat IDs only
  const validRows = liveWeeklyRows.filter((r) => /^-\d+$/.test(r.chatId));
  const medals = ['🥇', '🥈', '🥉'];
  const boardLines =
    validRows.length > 0
      ? validRows.slice(0, 8).map((r, i) => {
          const medal = medals[i] || `#${i + 1}`;
          const enrolledTag = enrolledMap[r.chatId] ? ' ⚔️' : '';
          return `│ ${medal} <b>${escapeHtml(r.title.slice(0, 26))}</b>${enrolledTag}\n│    Score: <b>${Math.round(Number(r.totalScore || 0)).toLocaleString()}</b> · 👥 ${r.activeParticipants} active · 💬 ${r.messageCount}`;
        })
      : ['│ <i>No verified weekly battle scores recorded yet for this week.</i>'];

  const isThisGroupJoined = params.isGroup && params.chatId ? Boolean(enrolledMap[String(params.chatId)]) : false;

  const text = [
    '<blockquote>',
    `╭━━━〔 ୨୧ ⚔️ GROUP VS GROUP BATTLE (${escapeHtml(wk)}) ⚔️ ୨୧ 〕━━━╮`,
    `✧ Status: <b>${cfg.groupBattleEnabled ? 'LIVE COMPETITION 🟢' : 'PAUSED ⏸️'}</b> · Enrolled Teams: <b>${enrolledCount}</b>`,
    '✧ <i>Fair anti-spam scoring from verified weekly group activity.</i>',
    '',
    '╭─〔 🏆 <b>LIVE BATTLE STANDINGS</b> 〕',
    ...boardLines,
    '╰──────────────',
    '',
    isThisGroupJoined
      ? '✅ <b>This group is enrolled in this week\'s Battle!</b>'
      : '💡 Group Admins: Tap <b>Join Battle</b> or run <code>/joinbattle</code> inside your group!',
    '',
    KAWAII_FOOTER,
    '</blockquote>',
  ].join('\n');

  const topRow: Array<Record<string, string>> = params.isGroup
    ? [
        { text: isThisGroupJoined ? '✅ Enrolled' : '⚔️ Join Battle', callback_data: 'ux:battle:join' },
        { text: '📊 Battle Stats', callback_data: 'ux:battle:stats' },
      ]
    : [
        { text: '📊 Battle Stats', callback_data: 'ux:battle:stats' },
        { text: '📜 Past Winners', callback_data: 'ux:battle:history' },
      ];

  const rows: Array<Array<Record<string, string>>> = [
    topRow,
    [
      ...(params.isGroup ? [{ text: '📜 Past Winners', callback_data: 'ux:battle:history' }] : []),
      { text: '👑 Weekly Hall of Fame', callback_data: 'ux:winners' },
    ],
    [
      { text: '🔄 Refresh', callback_data: 'ux:battle' },
      { text: '🏠 Main Menu', callback_data: 'home:main' },
      { text: '✕ Close', callback_data: 'kui:close' },
    ],
  ];

  return { text, replyMarkup: { inline_keyboard: rows } };
}

export async function buildBattleStatsView(params: {
  chatId?: string | number;
  isGroup?: boolean;
}): Promise<{
  text: string;
  replyMarkup: { inline_keyboard: Array<Array<Record<string, string>>> };
}> {
  const store = await getGroupBattlesStore();
  const wk = store.activeWeekKey;
  const allRows = (
    await db
      .select({
        groupId: weeklyScores.groupId,
        totalScore: weeklyScores.totalScore,
        messageCount: weeklyScores.messageCount,
        activeParticipants: weeklyScores.activeParticipants,
        title: groups.title,
        chatId: groups.telegramChatId,
      })
      .from(weeklyScores)
      .innerJoin(groups, eq(weeklyScores.groupId, groups.id))
      .where(and(eq(weeklyScores.scoreWeek, wk), eq(groups.isActive, true)))
      .orderBy(desc(weeklyScores.totalScore))
      .limit(50)
  ).filter((r) => /^-\d+$/.test(r.chatId));

  let lines: string[];
  if (params.isGroup && params.chatId) {
    const idx = allRows.findIndex((r) => r.chatId === String(params.chatId));
    if (idx >= 0) {
      const mine = allRows[idx];
      const leader = allRows[0];
      const gap = Math.max(0, Math.round(Number(leader.totalScore || 0) - Number(mine.totalScore || 0)));
      lines = [
        `🏰 Group: <b>${escapeHtml(mine.title)}</b>`,
        `🏆 Current Battle Rank: <b>#${idx + 1}</b> of ${allRows.length} active groups`,
        `⚡ Weekly Verified Score: <b>${Math.round(Number(mine.totalScore || 0)).toLocaleString()} pts</b>`,
        `👥 Active Contributors: <b>${mine.activeParticipants}</b> · 💬 Verified Messages: <b>${mine.messageCount.toLocaleString()}</b>`,
        idx === 0
          ? '👑 <b>Your group currently holds #1 place!</b>'
          : `🎯 Gap to #1 (${escapeHtml(leader.title.slice(0, 22))}): <b>${gap.toLocaleString()} pts</b>`,
      ];
    } else {
      lines = [
        'This group has no verified weekly activity points yet for this week.',
        'Chat genuinely in the group and run <code>/joinbattle</code> to enter the rankings!',
      ];
    }
  } else {
    const totalWeeklyScore = allRows.reduce((s, r) => s + Number(r.totalScore || 0), 0);
    const totalWeeklyMsgs = allRows.reduce((s, r) => s + Number(r.messageCount || 0), 0);
    lines = [
      `📅 Active Battle Week: <b>${escapeHtml(wk)}</b>`,
      `🏰 Competing Verified Groups: <b>${allRows.length}</b>`,
      `⚡ Combined Weekly Points: <b>${Math.round(totalWeeklyScore).toLocaleString()}</b>`,
      `💬 Combined Verified Messages: <b>${totalWeeklyMsgs.toLocaleString()}</b>`,
      allRows[0]
        ? `👑 Current Leader: <b>${escapeHtml(allRows[0].title)}</b> (${Math.round(Number(allRows[0].totalScore || 0)).toLocaleString()} pts)`
        : '<i>Awaiting first weekly score updates.</i>',
    ];
  }

  return {
    text: [
      '<blockquote>',
      '╭━━━〔 ୨୧ 📊 BATTLE STATISTICS 📊 ୨୧ 〕━━━╮',
      '',
      ...lines,
      '',
      KAWAII_FOOTER,
      '</blockquote>',
    ].join('\n'),
    replyMarkup: {
      inline_keyboard: [
        [
          { text: '⚔️ Battle Board', callback_data: 'ux:battle' },
          { text: '📜 Past Winners', callback_data: 'ux:battle:history' },
        ],
        [
          { text: '🏠 Main Menu', callback_data: 'home:main' },
          { text: '✕ Close', callback_data: 'kui:close' },
        ],
      ],
    },
  };
}

export async function buildBattleHistoryView(): Promise<{
  text: string;
  replyMarkup: { inline_keyboard: Array<Array<Record<string, string>>> };
}> {
  const store = await getGroupBattlesStore();
  // Also pull real historical weekly leaders from weekly_scores for past weeks if store.history is empty
  let historyLines: string[];
  if (store.history.length > 0) {
    historyLines = store.history.slice(0, 8).map(
      (h) =>
        `│ 🏆 <b>${escapeHtml(h.weekKey)}</b> — <b>${escapeHtml(h.winnerTitle.slice(0, 28))}</b>\n│    Score: <b>${h.score.toLocaleString()}</b> · 👥 ${h.activeParticipants} active${h.runnerUpTitle ? ` · 2nd: ${escapeHtml(h.runnerUpTitle.slice(0, 18))}` : ''}`
    );
  } else {
    const pastWeeks = await db
      .select({
        scoreWeek: weeklyScores.scoreWeek,
        totalScore: weeklyScores.totalScore,
        activeParticipants: weeklyScores.activeParticipants,
        title: groups.title,
        chatId: groups.telegramChatId,
      })
      .from(weeklyScores)
      .innerJoin(groups, eq(weeklyScores.groupId, groups.id))
      .where(eq(groups.isActive, true))
      .orderBy(desc(weeklyScores.scoreWeek), desc(weeklyScores.totalScore))
      .limit(30);

    const bestByWeek = new Map<string, (typeof pastWeeks)[number]>();
    for (const r of pastWeeks) {
      if (!/^-\d+$/.test(r.chatId)) continue;
      if (!bestByWeek.has(r.scoreWeek)) bestByWeek.set(r.scoreWeek, r);
    }
    const entries = Array.from(bestByWeek.values()).slice(0, 6);
    historyLines =
      entries.length > 0
        ? entries.map(
            (e) =>
              `│ 🏆 <b>${escapeHtml(e.scoreWeek)}</b> — <b>${escapeHtml(e.title.slice(0, 28))}</b> (${Math.round(Number(e.totalScore || 0)).toLocaleString()} pts · 👥 ${e.activeParticipants})`
          )
        : ['│ <i>No completed weekly battles recorded yet. This week is live now!</i>'];
  }

  return {
    text: [
      '<blockquote>',
      '╭━━━〔 ୨୧ 📜 GROUP BATTLE HISTORY 📜 ୨୧ 〕━━━╮',
      '',
      '╭─〔 👑 <b>VERIFIED WEEKLY CHAMPIONS</b> 〕',
      ...historyLines,
      '╰──────────────',
      '',
      KAWAII_FOOTER,
      '</blockquote>',
    ].join('\n'),
    replyMarkup: {
      inline_keyboard: [
        [
          { text: '⚔️ Current Battle', callback_data: 'ux:battle' },
          { text: '👑 Weekly Hall of Fame', callback_data: 'ux:winners' },
        ],
        [
          { text: '🏠 Main Menu', callback_data: 'home:main' },
          { text: '✕ Close', callback_data: 'kui:close' },
        ],
      ],
    },
  };
}

// ============================================================
// Feature 3 — Smart Growth & Referral System (/refer, /refstats, /topreferrers)
// ============================================================

export async function buildReferralHubView(params: {
  user: { id: number; first_name?: string; username?: string };
  botUsername?: string | null;
}): Promise<{
  text: string;
  replyMarkup: { inline_keyboard: Array<Array<Record<string, string>>> };
}> {
  const uid = String(params.user.id);
  const safeUser = resolveSafeBotUsername(params.botUsername || OFFICIAL_BOT_USERNAME);
  const personalRefLink = `https://t.me/${safeUser}?start=ref_${uid}`;
  const addGroupLink = getBotInviteUrl(safeUser);

  const [prof, cfg, refStore] = await Promise.all([
    ensureTgUserProfile(params.user),
    getViralGrowthAdminConfig(),
    readJsonSetting<GroupReferralsStore>(GROUP_REFERRALS_KEY, {
      verifiedInstalls: {},
      dailyCounts: {},
      updatedAt: new Date().toISOString(),
    }),
  ]);

  const myGroupInstalls = Object.values(refStore.verifiedInstalls).filter(
    (v) => v.referrerTelegramId === uid
  );
  const today = getUtcDateKey();
  const usedToday = Number(refStore.dailyCounts[uid]?.[today] || 0);

  const text = [
    '<blockquote>',
    '╭━━━〔 ୨୧ 🔗 SMART REFERRAL &amp; GROWTH HUB 🔗 ୨୧ 〕━━━╮',
    `♡ Member: <b>${escapeHtml(params.user.first_name || 'Member')}</b>`,
    `✧ Verified Referrals: <b>${Number(prof.referralCount || 0)}</b> · Verified Groups Added: <b>${myGroupInstalls.length}</b>`,
    `✧ Daily Anti-Abuse Quota: <b>${usedToday}/${cfg.maxReferralsPerDay}</b> today`,
    '',
    '<b>Your Official Referral Deep Link:</b>',
    `<code>${escapeHtml(personalRefLink)}</code>`,
    '',
    '<b>Verified Rewards:</b>',
    `• Invite a new user: <b>+${cfg.referralUserRewardCoins} coins</b> &amp; <b>+${cfg.referralUserRewardXp} XP</b>`,
    `• Add bot to a real group (${cfg.antiAbuseMinGroupMembers}+ members): <b>+${cfg.referralGroupRewardCoins} coins</b> &amp; <b>+${cfg.referralGroupRewardXp} XP</b>`,
    '',
    '<i>🛡️ Fair anti-abuse policy: groups are counted strictly once after Telegram verifies live installation.</i>',
    '',
    KAWAII_FOOTER,
    '</blockquote>',
  ].join('\n');

  const shareText = encodeURIComponent(
    `Join KRISH GROUP RANKING PRO — Live Group Rankings, Games, Rewards & Anti-Spam Protection!`
  );
  const shareUrl = `https://t.me/share/url?url=${encodeURIComponent(personalRefLink)}&text=${shareText}`;

  return {
    text,
    replyMarkup: {
      inline_keyboard: [
        [{ text: '➕ ADD ME TO YOUR GROUP', url: addGroupLink }],
        [{ text: '📤 Share Referral Link', url: shareUrl }],
        [
          { text: '📊 My Ref Stats', callback_data: 'ux:refstats' },
          { text: '🏆 Top Referrers', callback_data: 'ux:topref' },
        ],
        [
          { text: '🏠 Main Menu', callback_data: 'home:main' },
          { text: '✕ Close', callback_data: 'kui:close' },
        ],
      ],
    },
  };
}

export async function buildRefStatsView(user: {
  id: number;
  first_name?: string;
}): Promise<{
  text: string;
  replyMarkup: { inline_keyboard: Array<Array<Record<string, string>>> };
}> {
  const uid = String(user.id);
  const [prof, refStore] = await Promise.all([
    ensureTgUserProfile(user),
    readJsonSetting<GroupReferralsStore>(GROUP_REFERRALS_KEY, {
      verifiedInstalls: {},
      dailyCounts: {},
      updatedAt: new Date().toISOString(),
    }),
  ]);
  const installs = Object.values(refStore.verifiedInstalls).filter(
    (v) => v.referrerTelegramId === uid
  );
  const totalGroupCoins = installs.reduce((s, x) => s + Number(x.rewardCoins || 0), 0);
  const recentLines =
    installs.length > 0
      ? installs
          .slice(0, 6)
          .map(
            (i) =>
              `│ ✅ <b>${escapeHtml(i.groupTitle.slice(0, 28))}</b> (${i.memberCount} members · +${i.rewardCoins} coins)`
          )
      : ['│ <i>No verified group installations attributed to you yet. Tap Add to Group to start!</i>'];

  return {
    text: [
      '<blockquote>',
      '╭━━━〔 ୨୧ 📊 TRANSPARENT REFERRAL STATS 📊 ୨୧ 〕━━━╮',
      `♡ User: <b>${escapeHtml(user.first_name || 'Member')}</b>`,
      `✧ Total Verified Referrals: <b>${Number(prof.referralCount || 0)}</b>`,
      `✧ Verified Group Installations: <b>${installs.length}</b>`,
      `✧ Group Referral Coins Earned: <b>${totalGroupCoins.toLocaleString()} coins</b>`,
      '',
      '╭─〔 🏰 <b>VERIFIED GROUPS YOU ADDED</b> 〕',
      ...recentLines,
      '╰──────────────',
      '',
      KAWAII_FOOTER,
      '</blockquote>',
    ].join('\n'),
    replyMarkup: {
      inline_keyboard: [
        [
          { text: '🔗 My Invite Link', callback_data: 'ux:refer' },
          { text: '🏆 Top Referrers', callback_data: 'ux:topref' },
        ],
        [
          { text: '🏠 Main Menu', callback_data: 'home:main' },
          { text: '✕ Close', callback_data: 'kui:close' },
        ],
      ],
    },
  };
}

export async function buildTopReferrersView(): Promise<{
  text: string;
  replyMarkup: { inline_keyboard: Array<Array<Record<string, string>>> };
}> {
  const topUsers = await db
    .select({
      telegramUserId: tgUserProfiles.telegramUserId,
      firstName: tgUserProfiles.firstName,
      username: tgUserProfiles.username,
      referralCount: tgUserProfiles.referralCount,
    })
    .from(tgUserProfiles)
    .where(sql`${tgUserProfiles.referralCount} > 0`)
    .orderBy(desc(tgUserProfiles.referralCount))
    .limit(10);

  const medals = ['🥇', '🥈', '🥉'];
  const lines =
    topUsers.length > 0
      ? topUsers.map((u, idx) => {
          const name = u.username ? `@${u.username}` : u.firstName || 'Member';
          return `│ ${medals[idx] || `#${idx + 1}`} <b>${escapeHtml(name)}</b> — <b>${u.referralCount}</b> verified referral(s)`;
        })
      : ['│ <i>No verified referrals recorded yet — be the first with /refer!</i>'];

  return {
    text: [
      '<blockquote>',
      '╭━━━〔 ୨୧ 🏆 TOP VERIFIED REFERRERS 🏆 ୨୧ 〕━━━╮',
      '',
      '╭─〔 🌟 <b>COMMUNITY AMBASSADORS</b> 〕',
      ...lines,
      '╰──────────────',
      '',
      KAWAII_FOOTER,
      '</blockquote>',
    ].join('\n'),
    replyMarkup: {
      inline_keyboard: [
        [
          { text: '🔗 My Referral Link', callback_data: 'ux:refer' },
          { text: '📊 My Ref Stats', callback_data: 'ux:refstats' },
        ],
        [
          { text: '🏠 Main Menu', callback_data: 'home:main' },
          { text: '✕ Close', callback_data: 'kui:close' },
        ],
      ],
    },
  };
}

// ============================================================
// Feature 6 — Weekly Hall of Fame (/weeklywinners)
// ============================================================

export async function buildWeeklyHallOfFameView(): Promise<{
  text: string;
  replyMarkup: { inline_keyboard: Array<Array<Record<string, string>>> };
}> {
  const wk = getIsoWeekKey();
  const [topWeeklyGroups, topMembers] = await Promise.all([
    db
      .select({
        title: groups.title,
        chatId: groups.telegramChatId,
        totalScore: weeklyScores.totalScore,
        activeParticipants: weeklyScores.activeParticipants,
        messageCount: weeklyScores.messageCount,
      })
      .from(weeklyScores)
      .innerJoin(groups, eq(weeklyScores.groupId, groups.id))
      .where(and(eq(weeklyScores.scoreWeek, wk), eq(groups.isActive, true), eq(groups.isVerified, true)))
      .orderBy(desc(weeklyScores.totalScore))
      .limit(10),
    db
      .select({
        firstName: tgUserProfiles.firstName,
        username: tgUserProfiles.username,
        xp: tgUserProfiles.xp,
        level: tgUserProfiles.level,
        streakDays: tgUserProfiles.streakDays,
      })
      .from(tgUserProfiles)
      .orderBy(desc(tgUserProfiles.xp))
      .limit(5),
  ]);

  const validGroups = topWeeklyGroups.filter((g) => /^-\d+$/.test(g.chatId)).slice(0, 5);
  const medals = ['🥇', '🥈', '🥉', '4️⃣', '5️⃣'];

  const groupLines =
    validGroups.length > 0
      ? validGroups.map(
          (g, i) =>
            `│ ${medals[i]} <b>${escapeHtml(g.title.slice(0, 26))}</b> — <b>${Math.round(Number(g.totalScore || 0)).toLocaleString()} pts</b> (👥 ${g.activeParticipants})`
        )
      : ['│ <i>No weekly group scores recorded yet for this week.</i>'];

  const memberLines =
    topMembers.length > 0
      ? topMembers.map((m, i) => {
          const label = m.username ? `@${m.username}` : m.firstName || 'Member';
          return `│ ${medals[i]} <b>${escapeHtml(label)}</b> — Lv.${m.level} · <b>${Number(m.xp || 0).toLocaleString()} XP</b> (🔥 ${m.streakDays}d)`;
        })
      : ['│ <i>No ranked member profiles recorded yet.</i>'];

  return {
    text: [
      '<blockquote>',
      `╭━━━〔 ୨୧ 👑 WEEKLY HALL OF FAME (${escapeHtml(wk)}) 👑 ୨୧ 〕━━━╮`,
      '✧ <i>100% Verified PostgreSQL Standings — Zero Fake Numbers</i>',
      '',
      '╭─〔 🏰 <b>TOP WEEKLY GROUPS</b> 〕',
      ...groupLines,
      '╰──────────────',
      '',
      '╭─〔 🌟 <b>TOP RANKED MEMBERS</b> 〕',
      ...memberLines,
      '╰──────────────',
      '',
      KAWAII_FOOTER,
      '</blockquote>',
    ].join('\n'),
    replyMarkup: {
      inline_keyboard: [
        [
          { text: '⚔️ Group Battle', callback_data: 'ux:battle' },
          { text: '🏆 Full Rankings', callback_data: 'home:rankings' },
        ],
        [
          { text: '🔄 Refresh', callback_data: 'ux:winners' },
          { text: '🏠 Main Menu', callback_data: 'home:main' },
          { text: '✕ Close', callback_data: 'kui:close' },
        ],
      ],
    },
  };
}

// ============================================================
// Feature 7 & Feature 9 — Owner Admin Control Panel + Real Analytics
// ============================================================

export async function getRealViralAnalyticsSnapshot() {
  await flushCallbackMetrics();
  const now = new Date();
  const oneDayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

  const [
    dauRow,
    wauRow,
    mauRow,
    activeGroupsRows,
    newInstallsRow,
    returningUsersRow,
    progStore,
    refStore,
    cbMetrics,
  ] = await Promise.all([
    db
      .select({ cnt: sql<number>`count(distinct ${groupMembers.telegramUserId})::int` })
      .from(groupMembers)
      .where(gte(groupMembers.lastSeenAt, oneDayAgo)),
    db
      .select({ cnt: sql<number>`count(distinct ${groupMembers.telegramUserId})::int` })
      .from(groupMembers)
      .where(gte(groupMembers.lastSeenAt, sevenDaysAgo)),
    db
      .select({ cnt: sql<number>`count(distinct ${groupMembers.telegramUserId})::int` })
      .from(groupMembers)
      .where(gte(groupMembers.lastSeenAt, thirtyDaysAgo)),
    db
      .select({ chatId: groups.telegramChatId })
      .from(groups)
      .where(and(eq(groups.isActive, true), eq(groups.isVerified, true))),
    db
      .select({ cnt: sql<number>`count(*)::int` })
      .from(auditLogs)
      .where(
        and(
          sql`${auditLogs.action} in ('telegram_group_added', 'group_auto_registered')`,
          gte(auditLogs.createdAt, thirtyDaysAgo)
        )
      ),
    db
      .select({ cnt: sql<number>`count(*)::int` })
      .from(tgUserProfiles)
      .where(sql`${tgUserProfiles.streakDays} >= 2`),
    readJsonSetting<DailyProgressStore>(DAILY_PROGRESS_KEY, {
      completedChallenges: {},
      claimedWeeklyMissions: {},
      totalChallengeAttempts: 0,
      totalChallengeCompletions: 0,
      updatedAt: now.toISOString(),
    }),
    readJsonSetting<GroupReferralsStore>(GROUP_REFERRALS_KEY, {
      verifiedInstalls: {},
      dailyCounts: {},
      updatedAt: now.toISOString(),
    }),
    readJsonSetting<CallbackMetricsStore>(CALLBACK_METRICS_KEY, {
      total: 0,
      succeeded: 0,
      failed: 0,
      byPrefix: {},
      updatedAt: now.toISOString(),
    }),
  ]);

  const activeGroups = activeGroupsRows.filter((g) => /^-\d+$/.test(g.chatId)).length;
  const attempts = Math.max(
    Number(progStore.totalChallengeAttempts || 0),
    Number(progStore.totalChallengeCompletions || 0)
  );
  const completions = Number(progStore.totalChallengeCompletions || 0);
  const challengeRate = attempts > 0 ? Math.round((completions / attempts) * 100) : 0;

  const verifiedRefInstalls = Object.keys(refStore.verifiedInstalls || {}).length;
  const newInstalls = Number(newInstallsRow[0]?.cnt || 0);
  const refConversionRate =
    newInstalls > 0 ? Math.min(100, Math.round((verifiedRefInstalls / newInstalls) * 100)) : 0;

  const cbTotal = Number(cbMetrics.total || 0);
  const cbOk = Number(cbMetrics.succeeded || 0);
  const cbSuccessRate = cbTotal > 0 ? Math.round((cbOk / cbTotal) * 100) : 100;

  return {
    dau: Number(dauRow[0]?.cnt || 0),
    wau: Number(wauRow[0]?.cnt || 0),
    mau: Number(mauRow[0]?.cnt || 0),
    activeGroups,
    newInstalls30d: newInstalls,
    returningUsers: Number(returningUsersRow[0]?.cnt || 0),
    challengeCompletions: completions,
    challengeCompletionRate: challengeRate,
    verifiedGroupReferrals: verifiedRefInstalls,
    referralConversionRate: refConversionRate,
    callbackTotal: cbTotal,
    callbackSuccessRate: cbSuccessRate,
  };
}

export async function buildOwnerGrowthControlPanel(): Promise<{
  text: string;
  replyMarkup: { inline_keyboard: Array<Array<Record<string, string>>> };
}> {
  const [cfg, stats] = await Promise.all([
    getViralGrowthAdminConfig(),
    getRealViralAnalyticsSnapshot(),
  ]);

  const text = [
    '<blockquote>',
    '╭━━━〔 ୨୧ 👑 GROWTH &amp; ENGAGEMENT CONTROL PANEL 👑 ୨୧ 〕━━━╮',
    '',
    '╭─〔 ⚙️ <b>FEATURE CONTROLS (LIVE DB)</b> 〕',
    `│ 🎯 Daily Challenges: <b>${cfg.dailyChallengesEnabled ? 'ON 🟢' : 'OFF 🔴'}</b> (+${cfg.challengeRewardCoins}c / +${cfg.challengeRewardXp} XP)`,
    `│ 🎁 Daily Reward: <b>+${cfg.dailyRewardCoins}c / +${cfg.dailyRewardXp} XP</b> (${cfg.dailyCooldownHours}h cooldown)`,
    `│ ⚔️ Group Battles: <b>${cfg.groupBattleEnabled ? 'ON 🟢' : 'OFF 🔴'}</b>`,
    `│ 🔗 Referral System: <b>${cfg.referralEnabled ? 'ON 🟢' : 'OFF 🔴'}</b> (+${cfg.referralGroupRewardCoins}c/group · cap ${cfg.maxReferralsPerDay}/day)`,
    `│ 📢 Weekly Announcements: <b>${cfg.weeklyAnnouncementsEnabled ? 'ON 🟢' : 'OFF 🔴'}</b>`,
    `│ 🔔 Daily Challenge Alerts: <b>${cfg.dailyChallengeNotificationsEnabled ? 'ON 🟢' : 'OFF 🔴'}</b>`,
    '╰──────────────',
    '',
    '╭─〔 📊 <b>VERIFIED LIVE ANALYTICS</b> 〕',
    `│ 👥 DAU: <b>${stats.dau.toLocaleString()}</b> · WAU: <b>${stats.wau.toLocaleString()}</b> · MAU: <b>${stats.mau.toLocaleString()}</b>`,
    `│ 🏰 Active Verified Groups: <b>${stats.activeGroups}</b> · New (30d): <b>${stats.newInstalls30d}</b>`,
    `│ 🔄 Returning Streak Users: <b>${stats.returningUsers.toLocaleString()}</b>`,
    `│ 🎯 Challenge Completions: <b>${stats.challengeCompletions}</b> (${stats.challengeCompletionRate}%)`,
    `│ 🔗 Verified Group Referrals: <b>${stats.verifiedGroupReferrals}</b> (${stats.referralConversionRate}% conv.)`,
    `│ ✅ Button Callback Success: <b>${stats.callbackSuccessRate}%</b> (${stats.callbackTotal} events)`,
    '╰──────────────',
    '',
    '<i>Use /growthsettings to adjust reward coins, XP, cooldowns &amp; anti-abuse limits.</i>',
    KAWAII_FOOTER,
    '</blockquote>',
  ].join('\n');

  const replyMarkup = {
    inline_keyboard: [
      [
        {
          text: `🎯 Challenges: ${cfg.dailyChallengesEnabled ? 'ON' : 'OFF'}`,
          callback_data: 'ux:adm:challenges',
        },
        {
          text: `⚔️ Battles: ${cfg.groupBattleEnabled ? 'ON' : 'OFF'}`,
          callback_data: 'ux:adm:battle',
        },
      ],
      [
        {
          text: `🔗 Referrals: ${cfg.referralEnabled ? 'ON' : 'OFF'}`,
          callback_data: 'ux:adm:referral',
        },
        {
          text: `📢 Weekly Announce: ${cfg.weeklyAnnouncementsEnabled ? 'ON' : 'OFF'}`,
          callback_data: 'ux:adm:announce',
        },
      ],
      [
        {
          text: `🔔 Daily Alerts: ${cfg.dailyChallengeNotificationsEnabled ? 'ON' : 'OFF'}`,
          callback_data: 'ux:adm:notify',
        },
        { text: '🔄 Refresh Stats', callback_data: 'ux:adm:panel' },
      ],
      [
        { text: '🏠 Main Menu', callback_data: 'home:main' },
        { text: '✕ Close', callback_data: 'kui:close' },
      ],
    ],
  };

  return { text, replyMarkup };
}

// ============================================================
// Competition Hub, Protection Hub & Support Panel
// ============================================================

export function buildCompetitionHubView(): {
  text: string;
  replyMarkup: { inline_keyboard: Array<Array<Record<string, string>>> };
} {
  const text = [
    '<blockquote>',
    '╭━━━〔 ୨୧ ⚔️ COMPETITION ARENA ⚔️ ୨୧ 〕━━━╮',
    '✦ <b>Weekly Group Battles, Winners, Trophies &amp; Duels</b>',
    '',
    '<b>Compete &amp; Win Together:</b>',
    '• ⚔️ <b>Group Battles:</b> <code>/groupbattle</code> · <code>/joinbattle</code> · <code>/battlestats</code>',
    '• 👑 <b>Weekly Hall of Fame:</b> <code>/weeklywinners</code> · <code>/halloffame</code>',
    '• 🏅 <b>Trophies &amp; Badges:</b> <code>/achievements</code> · <code>/memberbadges</code>',
    '• ⚡ <b>1v1 Duels &amp; Aura:</b> <code>/duel @user</code> · <code>/aura</code> · <code>/auraboard</code>',
    '• 🏏 <b>Tournaments &amp; Quizzes:</b> <code>/cric</code> · <code>/quiz</code> · <code>/trivia</code>',
    '',
    KAWAII_FOOTER,
    '</blockquote>',
  ].join('\n');

  return {
    text,
    replyMarkup: {
      inline_keyboard: [
        [
          { text: '⚔️ Weekly Battle Board', callback_data: 'ux:battle' },
          { text: '🚀 Join Battle', callback_data: 'ux:battle:join' },
        ],
        [
          { text: '👑 Weekly Winners', callback_data: 'ux:winners' },
          { text: '🏅 Achievements', callback_data: 'home:achievements' },
        ],
        [
          { text: '📊 Battle Stats', callback_data: 'ux:battle:stats' },
          { text: '🔗 Refer & Earn', callback_data: 'ux:refer' },
        ],
        [
          { text: '🏠 Main Menu', callback_data: 'home:main' },
          { text: '✕ Close', callback_data: 'kui:close' },
        ],
      ],
    },
  };
}

export function buildProtectionHubView(): {
  text: string;
  replyMarkup: { inline_keyboard: Array<Array<Record<string, string>>> };
} {
  const text = [
    '<blockquote>',
    '╭━━━〔 ୨୧ 🛡️ GROUP PROTECTION SUITE 🛡️ ୨୧ 〕━━━╮',
    '✦ <b>Real-Time Moderation &amp; Anti-Abuse Shield</b>',
    '',
    '<b>Key Group Admin Protection Commands:</b>',
    '• <code>/protection</code> — Open full Group Protection dashboard',
    '• <code>/antispam on|off</code> — Repeated message &amp; spam shield',
    '• <code>/antiflood on|off</code> — Flood rate-limit &amp; auto-mute guard',
    '• <code>/antilink on|off</code> — Unwanted &amp; invite link blocker',
    '• <code>/badwords on|off</code> · <code>/blockword &lt;word&gt;</code> — Custom blocklist',
    '• <code>/antimedia on|off</code> — Media, photo, video &amp; sticker control',
    '',
    '<i>🛡️ Note: Bot must be Group Administrator (Delete + Restrict permissions) for automated protection actions.</i>',
    '',
    KAWAII_FOOTER,
    '</blockquote>',
  ].join('\n');

  return {
    text,
    replyMarkup: {
      inline_keyboard: [
        [
          { text: '🛡️ Protection Commands', callback_data: 'ahelp:cat:5:1' },
          { text: '⚙️ Group Settings', callback_data: 'kui:settings' },
        ],
        [
          { text: '➕ ADD ME TO YOUR GROUP', url: OFFICIAL_INVITE_URL },
        ],
        [
          { text: '🏠 Main Menu', callback_data: 'home:main' },
          { text: '✕ Close', callback_data: 'kui:close' },
        ],
      ],
    },
  };
}

export function buildSupportHubView(botUsername?: string | null): {
  text: string;
  replyMarkup: { inline_keyboard: Array<Array<Record<string, string>>> };
} {
  const safeUser = resolveSafeBotUsername(botUsername || OFFICIAL_BOT_USERNAME);
  const text = [
    '<blockquote>',
    '╭━━━〔 ୨୧ 💬 SUPPORT &amp; HELP DESK 💬 ୨୧ 〕━━━╮',
    '✦ <b>KRISH GROUP RANKING PRO Support Center</b>',
    '',
    '• 🆘 <b>Need Help?</b> Tap <b>Quick Guide</b> or browse <b>20 Command Categories</b>.',
    '• 🎫 <b>Support Ticket:</b> Run <code>/ticket &lt;your issue&gt;</code> to log a tracked ticket.',
    '• 🐛 <b>Report Bug:</b> Run <code>/reportbug &lt;details&gt;</code>',
    '• 💡 <b>Suggest Feature:</b> Run <code>/suggestfeature &lt;idea&gt;</code>',
    '• 🔔 <b>Notifications:</b> Run <code>/notifyoff</code> or <code>/notifyon</code> anytime.',
    `• 🤖 <b>Official Bot:</b> @${escapeHtml(safeUser)}`,
    '',
    KAWAII_FOOTER,
    '</blockquote>',
  ].join('\n');

  return {
    text,
    replyMarkup: {
      inline_keyboard: [
        [
          { text: '📖 Quick Guide', callback_data: 'ux:guide:1' },
          { text: '📚 Command Help', callback_data: 'ahelp:home:1' },
        ],
        [
          { text: '✨ Discover Features', callback_data: 'ux:features:1' },
          { text: '🔗 Refer &amp; Earn', callback_data: 'ux:refer' },
        ],
        [
          { text: '🏠 Main Menu', callback_data: 'home:main' },
          { text: '✕ Close', callback_data: 'kui:close' },
        ],
      ],
    },
  };
}

// ============================================================
// Command Handler Router for VIRAL_UX_COMMAND_NAMES
// ============================================================

export async function handleViralUxCommand(params: {
  updateId: number;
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
  const cmd = params.command.toLowerCase();
  if (!VIRAL_UX_COMMAND_NAMES.has(cmd)) {
    return { handled: false, reason: 'not_viral_ux_command', command: cmd };
  }

  const chat = params.message.chat;
  const chatId = chat.id;
  const isGroup = chat.type === 'group' || chat.type === 'supergroup';
  const from = params.message.from;
  const replyTo = isGroup ? params.message.message_id : undefined;

  if (!from) {
    return { handled: false, reason: 'missing_sender', command: cmd };
  }

  const botInfo = await getVerifiedBotInfo().catch(() => null);
  const botUsername = botInfo?.username || OFFICIAL_BOT_USERNAME;

  let text = '';
  let replyMarkup: { inline_keyboard: Array<Array<Record<string, string>>> } | undefined;

  try {
    switch (cmd) {
      case 'guide': {
        const view = buildQuickGuidePage(1, botUsername);
        text = view.text;
        replyMarkup = view.replyMarkup;
        break;
      }

      case 'quickstart': {
        const view = buildQuickGuidePage(3, botUsername);
        text = view.text;
        replyMarkup = view.replyMarkup;
        break;
      }

      case 'features': {
        const view = buildFeatureDiscoveryPage(1, botUsername);
        text = view.text;
        replyMarkup = view.replyMarkup;
        break;
      }

      case 'myprogress': {
        const view = await buildMyProgressView({ user: from });
        text = view.text;
        replyMarkup = view.replyMarkup;
        break;
      }

      case 'levelinfo': {
        const view = await buildLevelInfoView(from);
        text = view.text;
        replyMarkup = view.replyMarkup;
        break;
      }

      case 'groupbattle': {
        const view = await buildGroupBattleBoardView({ chatId, isGroup });
        text = view.text;
        replyMarkup = view.replyMarkup;
        break;
      }

      case 'joinbattle': {
        const res = await enrollGroupInWeeklyBattle({
          chatId,
          userId: from.id,
          username: from.username,
        });
        text = [
          '<blockquote>',
          `╭━━━〔 ୨୧ ${res.ok ? '⚔️ GROUP BATTLE JOINED ⚔️' : '⚠️ CANNOT JOIN BATTLE'} ୨୧ 〕━━━╮`,
          '',
          escapeHtml(res.message),
          '',
          KAWAII_FOOTER,
          '</blockquote>',
        ].join('\n');
        replyMarkup = {
          inline_keyboard: [
            [
              { text: '⚔️ View Battle Board', callback_data: 'ux:battle' },
              { text: '📊 Battle Stats', callback_data: 'ux:battle:stats' },
            ],
            [
              { text: '🏠 Main Menu', callback_data: 'home:main' },
              { text: '✕ Close', callback_data: 'kui:close' },
            ],
          ],
        };
        break;
      }

      case 'battlestats': {
        const view = await buildBattleStatsView({ chatId, isGroup });
        text = view.text;
        replyMarkup = view.replyMarkup;
        break;
      }

      case 'battlehistory': {
        const view = await buildBattleHistoryView();
        text = view.text;
        replyMarkup = view.replyMarkup;
        break;
      }

      case 'refer': {
        const view = await buildReferralHubView({ user: from, botUsername });
        text = view.text;
        replyMarkup = view.replyMarkup;
        break;
      }

      case 'refstats': {
        const view = await buildRefStatsView(from);
        text = view.text;
        replyMarkup = view.replyMarkup;
        break;
      }

      case 'topreferrers': {
        const view = await buildTopReferrersView();
        text = view.text;
        replyMarkup = view.replyMarkup;
        break;
      }

      case 'weeklywinners': {
        const view = await buildWeeklyHallOfFameView();
        text = view.text;
        replyMarkup = view.replyMarkup;
        break;
      }

      case 'notifyoff':
      case 'notifyon': {
        const enabled = cmd === 'notifyon';
        await updateUserOnboardingPreference(from.id, { notificationsEnabled: enabled });
        text = [
          '<blockquote>',
          '╭━━━〔 ୨୧ 🔔 NOTIFICATION PREFERENCE 🔔 ୨୧ 〕━━━╮',
          '',
          enabled
            ? '✅ Optional daily challenge &amp; weekly winner notifications are now <b>ENABLED</b> for your account.'
            : '🔕 Optional daily challenge &amp; weekly winner notifications are now <b>DISABLED</b> for your account.',
          '<i>Switch anytime with /notifyon or /notifyoff.</i>',
          '',
          KAWAII_FOOTER,
          '</blockquote>',
        ].join('\n');
        replyMarkup = {
          inline_keyboard: [
            [
              { text: '🏠 Main Menu', callback_data: 'home:main' },
              { text: '✕ Close', callback_data: 'kui:close' },
            ],
          ],
        };
        break;
      }

      case 'growthpanel': {
        const [ownerOk, actor] = await Promise.all([
          isBotOwner(from.id, from.username),
          getTelegramActorContext(from.id, from.username),
        ]);
        if (!ownerOk && !actor.isAdmin) {
          text = '🚫 <b>Access Denied</b>\n<code>/growthpanel</code> is restricted to the Bot Owner &amp; Platform Admins.';
          break;
        }
        const view = await buildOwnerGrowthControlPanel();
        text = view.text;
        replyMarkup = view.replyMarkup;
        break;
      }

      case 'growthsettings': {
        const ownerOk = await isBotOwner(from.id, from.username);
        if (!ownerOk) {
          text = '🚫 <b>Owner Only</b>\nOnly the Bot Owner can modify global Viral Growth reward &amp; anti-abuse settings.';
          break;
        }
        const key = (params.args[0] || '').toLowerCase();
        const val = Number(params.args[1]);
        const actorName = `${from.first_name || 'Owner'}${from.username ? ` (@${from.username})` : ''}`;

        if (!key) {
          const cfg = await getViralGrowthAdminConfig();
          text = [
            '<blockquote>',
            '╭━━━〔 ୨୧ ⚙️ GROWTH SETTINGS ⚙️ ୨୧ 〕━━━╮',
            `• <code>dailycoins</code>: <b>${cfg.dailyRewardCoins}</b>`,
            `• <code>dailyxp</code>: <b>${cfg.dailyRewardXp}</b>`,
            `• <code>challengecoins</code>: <b>${cfg.challengeRewardCoins}</b>`,
            `• <code>challengexp</code>: <b>${cfg.challengeRewardXp}</b>`,
            `• <code>refgroupcoins</code>: <b>${cfg.referralGroupRewardCoins}</b>`,
            `• <code>refgroupxp</code>: <b>${cfg.referralGroupRewardXp}</b>`,
            `• <code>maxrefday</code>: <b>${cfg.maxReferralsPerDay}</b>`,
            `• <code>minmembers</code>: <b>${cfg.antiAbuseMinGroupMembers}</b>`,
            '',
            '<b>Update Example:</b> <code>/growthsettings dailycoins 200</code>',
            KAWAII_FOOTER,
            '</blockquote>',
          ].join('\n');
          replyMarkup = {
            inline_keyboard: [
              [
                { text: '👑 Open Control Panel', callback_data: 'ux:adm:panel' },
                { text: '✕ Close', callback_data: 'kui:close' },
              ],
            ],
          };
          break;
        }

        if (!Number.isFinite(val) || val < 1 || val > 50000) {
          text = '⚠️ Please provide a valid numeric value between 1 and 50000. Example: <code>/growthsettings dailycoins 200</code>';
          break;
        }
        const patchMap: Record<string, Partial<ViralGrowthAdminConfig>> = {
          dailycoins: { dailyRewardCoins: Math.floor(val) },
          dailyxp: { dailyRewardXp: Math.floor(val) },
          challengecoins: { challengeRewardCoins: Math.floor(val) },
          challengexp: { challengeRewardXp: Math.floor(val) },
          refgroupcoins: { referralGroupRewardCoins: Math.floor(val) },
          refgroupxp: { referralGroupRewardXp: Math.floor(val) },
          maxrefday: { maxReferralsPerDay: Math.min(100, Math.floor(val)) },
          minmembers: { antiAbuseMinGroupMembers: Math.min(500, Math.floor(val)) },
        };
        const patch = patchMap[key];
        if (!patch) {
          text = '⚠️ Unknown setting key. Run <code>/growthsettings</code> with no arguments to see valid keys.';
          break;
        }
        await updateViralGrowthAdminConfig(patch, actorName);
        text = `✅ Updated <code>${escapeHtml(key)}</code> to <b>${Math.floor(val)}</b> in PostgreSQL.`;
        replyMarkup = {
          inline_keyboard: [[{ text: '👑 Open Control Panel', callback_data: 'ux:adm:panel' }]],
        };
        break;
      }
    }

    const sent = await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      replyToMessageId: replyTo,
      text,
      replyMarkup,
    });

    if (sent.ok && sent.messageId) {
      const routeMap: Record<string, string> = {
        guide: 'ux:guide:1',
        quickstart: 'ux:guide:1',
        features: 'ux:features:1',
        myprogress: 'ux:rewards',
        groupbattle: 'ux:battle',
        joinbattle: 'ux:battle',
        battlestats: 'ux:battle:stats',
        battlehistory: 'ux:battle:history',
        refer: 'ux:refer',
        refstats: 'ux:refstats',
        topreferrers: 'ux:topref',
        weeklywinners: 'ux:winners',
        growthpanel: 'ux:adm:panel',
      };
      await registerOrUpdateMenuSession({
        chatId,
        messageId: sent.messageId,
        ownerUserId: from.id,
        isGroup,
        route: routeMap[cmd] || 'ux:rewards',
        pushHistory: false,
      }).catch(() => {});
    }

    return {
      handled: sent.ok,
      failed: !sent.ok,
      reason: sent.ok ? `viral_ux_${cmd}` : `viral_ux_send_failed:${sent.error || 'unknown'}`,
      command: cmd,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  } catch (err) {
    console.error(`[ViralUX] Error handling /${cmd}:`, err);
    return {
      handled: false,
      failed: true,
      reason: `viral_ux_error:${err instanceof Error ? err.message : String(err)}`,
      command: cmd,
    };
  }
}

// ============================================================
// Helper: Edit or fallback send for callbacks
// ============================================================

async function editOrSendPanel(params: {
  chatId?: string | number;
  messageId?: number;
  inlineMessageId?: string;
  text: string;
  replyMarkup?: { inline_keyboard: Array<Array<Record<string, string>>> };
}): Promise<void> {
  if (params.inlineMessageId) {
    await editTelegramMessageText({
      inlineMessageId: params.inlineMessageId,
      parseMode: 'HTML',
      text: params.text,
      replyMarkup: params.replyMarkup,
    });
    return;
  }
  if (params.chatId === undefined) return;
  if (!params.messageId || params.messageId <= 0) {
    await sendTelegramMessage({
      chatId: params.chatId,
      parseMode: 'HTML',
      text: params.text,
      replyMarkup: params.replyMarkup,
    });
    return;
  }
  const edited = await editTelegramMessageText({
    chatId: params.chatId,
    messageId: params.messageId,
    parseMode: 'HTML',
    text: params.text,
    replyMarkup: params.replyMarkup,
  });
  if (!edited) {
    await sendTelegramMessage({
      chatId: params.chatId,
      parseMode: 'HTML',
      text: params.text,
      replyMarkup: params.replyMarkup,
    });
  }
}

// ============================================================
// Callback Query Router for all `ux:*` Inline Buttons
// ============================================================

export async function handleViralUxCallbackQuery(
  callback: TelegramCallbackQuery,
  renderMainMenu: (params: {
    chatId: string | number;
    messageId?: number;
    inlineMessageId?: string;
    user: TelegramCallbackQuery['from'];
    isGroup: boolean;
  }) => Promise<void>
): Promise<{ handled: boolean; reason: string }> {
  const data = (callback.data || '').trim();
  if (!data.startsWith('ux:')) {
    return { handled: false, reason: 'not_viral_ux_callback' };
  }

  const chatId = callback.message?.chat.id ?? callback.from?.id;
  const messageId = callback.message?.message_id;
  const inlineMessageId = callback.inline_message_id;
  const chatType = callback.message?.chat.type || 'private';
  const isGroup = chatType === 'group' || chatType === 'supergroup';

  if (!chatId && !inlineMessageId) {
    await answerTelegramCallbackQuery(callback.id, 'Could not locate chat context.', false).catch(() => {});
    return { handled: true, reason: 'ux_missing_chat' };
  }

  try {
    const botInfo = await getVerifiedBotInfo().catch(() => null);
    const botUsername = botInfo?.username || OFFICIAL_BOT_USERNAME;

    if (data === 'ux:refresh') {
      await renderMainMenu({ chatId: chatId!, messageId, inlineMessageId, user: callback.from, isGroup });
      await answerTelegramCallbackQuery(callback.id, 'Menu refreshed ✧');
      return { handled: true, reason: 'ux_refreshed' };
    }

    if (data === 'ux:back') {
      const prevRoute =
        chatId !== undefined && messageId
          ? await popMenuSessionHistory({ chatId, messageId, fallbackRoute: 'home:main' })
          : 'home:main';
      if (prevRoute === 'ux:competition') {
        const view = buildCompetitionHubView();
        await editOrSendPanel({ chatId, messageId, inlineMessageId, text: view.text, replyMarkup: view.replyMarkup });
        await answerTelegramCallbackQuery(callback.id, 'Back ✧');
        return { handled: true, reason: 'ux_back_competition' };
      }
      if (prevRoute === 'ux:rewards') {
        const view = await buildMyProgressView({ user: callback.from });
        await editOrSendPanel({ chatId, messageId, inlineMessageId, text: view.text, replyMarkup: view.replyMarkup });
        await answerTelegramCallbackQuery(callback.id, 'Back ✧');
        return { handled: true, reason: 'ux_back_rewards' };
      }
      if (prevRoute === 'ux:protection') {
        const view = buildProtectionHubView();
        await editOrSendPanel({ chatId, messageId, inlineMessageId, text: view.text, replyMarkup: view.replyMarkup });
        await answerTelegramCallbackQuery(callback.id, 'Back ✧');
        return { handled: true, reason: 'ux_back_protection' };
      }
      if (prevRoute === 'ux:support') {
        const view = buildSupportHubView(botUsername);
        await editOrSendPanel({ chatId, messageId, inlineMessageId, text: view.text, replyMarkup: view.replyMarkup });
        await answerTelegramCallbackQuery(callback.id, 'Back ✧');
        return { handled: true, reason: 'ux_back_support' };
      }
      await renderMainMenu({ chatId: chatId!, messageId, inlineMessageId, user: callback.from, isGroup });
      await answerTelegramCallbackQuery(callback.id, 'Returned to Main Menu ✧');
      return { handled: true, reason: 'ux_back_main' };
    }

    if (data === 'ux:skip' || data === 'ux:guide:done') {
      await updateUserOnboardingPreference(callback.from.id, {
        completedGuide: data === 'ux:guide:done',
        skippedGuide: data === 'ux:skip',
      });
      await renderMainMenu({ chatId: chatId!, messageId, inlineMessageId, user: callback.from, isGroup });
      await answerTelegramCallbackQuery(
        callback.id,
        data === 'ux:guide:done' ? 'Guide complete! Welcome home ✧' : 'Main Menu opened ✧'
      );
      return { handled: true, reason: data === 'ux:guide:done' ? 'ux_guide_done' : 'ux_onboarding_skipped' };
    }

    if (data.startsWith('ux:guide:noop:')) {
      const p = Math.max(1, Math.min(3, Number(data.split(':')[3] || '1') || 1));
      await answerTelegramCallbackQuery(callback.id, `Quick Guide page ${p}/3`);
      return { handled: true, reason: `ux_guide_noop_${p}` };
    }

    if (data.startsWith('ux:guide:')) {
      const page = Math.max(1, Math.min(3, Math.floor(Number(data.split(':')[2] || '1') || 1)));
      const view = buildQuickGuidePage(page, botUsername);
      await editOrSendPanel({ chatId, messageId, inlineMessageId, text: view.text, replyMarkup: view.replyMarkup });
      await answerTelegramCallbackQuery(callback.id, `Quick Guide page ${page}/3`);
      return { handled: true, reason: `ux_guide_${page}` };
    }

    if (data.startsWith('ux:features:noop:')) {
      const p = Math.max(1, Math.min(2, Number(data.split(':')[3] || '1') || 1));
      await answerTelegramCallbackQuery(callback.id, `Feature Discovery page ${p}/2`);
      return { handled: true, reason: `ux_features_noop_${p}` };
    }

    if (data.startsWith('ux:features:')) {
      const page = Math.max(1, Math.min(2, Math.floor(Number(data.split(':')[2] || '1') || 1)));
      const view = buildFeatureDiscoveryPage(page, botUsername);
      await editOrSendPanel({ chatId, messageId, inlineMessageId, text: view.text, replyMarkup: view.replyMarkup });
      await answerTelegramCallbackQuery(callback.id, 'Feature Discovery loaded ✨');
      return { handled: true, reason: `ux_features_${page}` };
    }

    if (data === 'ux:competition') {
      const view = buildCompetitionHubView();
      await editOrSendPanel({ chatId, messageId, inlineMessageId, text: view.text, replyMarkup: view.replyMarkup });
      await answerTelegramCallbackQuery(callback.id, 'Competition Arena loaded ⚔️');
      return { handled: true, reason: 'ux_competition_viewed' };
    }

    if (data === 'ux:rewards') {
      const view = await buildMyProgressView({ user: callback.from });
      await editOrSendPanel({ chatId, messageId, inlineMessageId, text: view.text, replyMarkup: view.replyMarkup });
      await answerTelegramCallbackQuery(callback.id, 'Daily Rewards & Progress loaded 🎁');
      return { handled: true, reason: 'ux_rewards_viewed' };
    }

    if (data === 'ux:claim:daily' || data === 'ux:claim:challenge' || data === 'ux:claim:weekly') {
      const kind = data.split(':')[2] as 'daily' | 'challenge' | 'weekly';
      const res = await claimDailyOrChallengeReward({ user: callback.from, kind });
      await answerTelegramCallbackQuery(callback.id, res.message.slice(0, 190), !res.ok);
      const view = await buildMyProgressView({ user: callback.from });
      await editOrSendPanel({ chatId, messageId, inlineMessageId, text: view.text, replyMarkup: view.replyMarkup });
      return { handled: true, reason: res.ok ? `ux_claimed_${kind}` : `ux_claim_rejected_${kind}` };
    }

    if (data === 'ux:levelinfo') {
      const view = await buildLevelInfoView(callback.from);
      await editOrSendPanel({ chatId, messageId, inlineMessageId, text: view.text, replyMarkup: view.replyMarkup });
      await answerTelegramCallbackQuery(callback.id, 'Level info loaded 📈');
      return { handled: true, reason: 'ux_levelinfo_viewed' };
    }

    if (data === 'ux:protection') {
      const view = buildProtectionHubView();
      await editOrSendPanel({ chatId, messageId, inlineMessageId, text: view.text, replyMarkup: view.replyMarkup });
      await answerTelegramCallbackQuery(callback.id, 'Protection Suite loaded 🛡️');
      return { handled: true, reason: 'ux_protection_viewed' };
    }

    if (data === 'ux:support') {
      const view = buildSupportHubView(botUsername);
      await editOrSendPanel({ chatId, messageId, inlineMessageId, text: view.text, replyMarkup: view.replyMarkup });
      await answerTelegramCallbackQuery(callback.id, 'Support Center loaded 💬');
      return { handled: true, reason: 'ux_support_viewed' };
    }

    if (data === 'ux:battle') {
      const view = await buildGroupBattleBoardView({ chatId: chatId!, isGroup });
      await editOrSendPanel({ chatId, messageId, inlineMessageId, text: view.text, replyMarkup: view.replyMarkup });
      await answerTelegramCallbackQuery(callback.id, 'Weekly Group Battle loaded ⚔️');
      return { handled: true, reason: 'ux_battle_viewed' };
    }

    if (data === 'ux:battle:join') {
      const res = await enrollGroupInWeeklyBattle({
        chatId: chatId!,
        userId: callback.from.id,
        username: callback.from.username,
      });
      await answerTelegramCallbackQuery(callback.id, res.message.slice(0, 190), !res.ok);
      const view = await buildGroupBattleBoardView({ chatId: chatId!, isGroup });
      await editOrSendPanel({ chatId, messageId, inlineMessageId, text: view.text, replyMarkup: view.replyMarkup });
      return { handled: true, reason: res.ok ? 'ux_battle_joined' : 'ux_battle_join_denied' };
    }

    if (data === 'ux:battle:stats') {
      const view = await buildBattleStatsView({ chatId: chatId!, isGroup });
      await editOrSendPanel({ chatId, messageId, inlineMessageId, text: view.text, replyMarkup: view.replyMarkup });
      await answerTelegramCallbackQuery(callback.id, 'Battle Stats loaded 📊');
      return { handled: true, reason: 'ux_battle_stats' };
    }

    if (data === 'ux:battle:history') {
      const view = await buildBattleHistoryView();
      await editOrSendPanel({ chatId, messageId, inlineMessageId, text: view.text, replyMarkup: view.replyMarkup });
      await answerTelegramCallbackQuery(callback.id, 'Battle History loaded 📜');
      return { handled: true, reason: 'ux_battle_history' };
    }

    if (data === 'ux:winners') {
      const view = await buildWeeklyHallOfFameView();
      await editOrSendPanel({ chatId, messageId, inlineMessageId, text: view.text, replyMarkup: view.replyMarkup });
      await answerTelegramCallbackQuery(callback.id, 'Weekly Hall of Fame loaded 👑');
      return { handled: true, reason: 'ux_winners_viewed' };
    }

    if (data === 'ux:refer') {
      const view = await buildReferralHubView({ user: callback.from, botUsername });
      await editOrSendPanel({ chatId, messageId, inlineMessageId, text: view.text, replyMarkup: view.replyMarkup });
      await answerTelegramCallbackQuery(callback.id, 'Referral Hub loaded 🔗');
      return { handled: true, reason: 'ux_refer_viewed' };
    }

    if (data === 'ux:refstats') {
      const view = await buildRefStatsView(callback.from);
      await editOrSendPanel({ chatId, messageId, inlineMessageId, text: view.text, replyMarkup: view.replyMarkup });
      await answerTelegramCallbackQuery(callback.id, 'Referral Stats loaded 📊');
      return { handled: true, reason: 'ux_refstats_viewed' };
    }

    if (data === 'ux:topref') {
      const view = await buildTopReferrersView();
      await editOrSendPanel({ chatId, messageId, inlineMessageId, text: view.text, replyMarkup: view.replyMarkup });
      await answerTelegramCallbackQuery(callback.id, 'Top Referrers loaded 🏆');
      return { handled: true, reason: 'ux_topref_viewed' };
    }

    if (data.startsWith('ux:adm:')) {
      const action = data.split(':')[2] || 'panel';
      const ownerOk = await isBotOwner(callback.from.id, callback.from.username);
      const actor = await getTelegramActorContext(callback.from.id, callback.from.username);
      if (!ownerOk && !actor.isAdmin) {
        await answerTelegramCallbackQuery(callback.id, 'Owner / Platform Admin permission required.', true);
        return { handled: true, reason: 'ux_adm_denied' };
      }

      if (action !== 'panel') {
        if (!ownerOk) {
          await answerTelegramCallbackQuery(callback.id, 'Only the Bot Owner can toggle global viral growth settings.', true);
          return { handled: true, reason: 'ux_adm_owner_only' };
        }
        const cfg = await getViralGrowthAdminConfig();
        const actorName = `${callback.from.first_name || 'Owner'}${callback.from.username ? ` (@${callback.from.username})` : ''}`;
        if (action === 'challenges') {
          await updateViralGrowthAdminConfig({ dailyChallengesEnabled: !cfg.dailyChallengesEnabled }, actorName);
        } else if (action === 'battle') {
          await updateViralGrowthAdminConfig({ groupBattleEnabled: !cfg.groupBattleEnabled }, actorName);
        } else if (action === 'referral') {
          await updateViralGrowthAdminConfig({ referralEnabled: !cfg.referralEnabled }, actorName);
        } else if (action === 'announce') {
          await updateViralGrowthAdminConfig({ weeklyAnnouncementsEnabled: !cfg.weeklyAnnouncementsEnabled }, actorName);
        } else if (action === 'notify') {
          await updateViralGrowthAdminConfig(
            { dailyChallengeNotificationsEnabled: !cfg.dailyChallengeNotificationsEnabled },
            actorName
          );
        }
      }

      const panel = await buildOwnerGrowthControlPanel();
      await editOrSendPanel({ chatId, messageId, inlineMessageId, text: panel.text, replyMarkup: panel.replyMarkup });
      await answerTelegramCallbackQuery(callback.id, action === 'panel' ? 'Control Panel refreshed 👑' : 'Setting updated ✅');
      return { handled: true, reason: `ux_adm_${action}` };
    }

    if (data === 'ux:close') {
      if (isGroup && chatId !== undefined && messageId) {
        const session = await getMenuSession(chatId, messageId);
        if (session && session.ownerUserId !== String(callback.from.id)) {
          const [ownerOk, actor, tgAdmin] = await Promise.all([
            isBotOwner(callback.from.id, callback.from.username),
            getTelegramActorContext(callback.from.id, callback.from.username),
            isTelegramChatAdministrator(chatId, callback.from.id).catch(() => ({ isAdmin: false })),
          ]);
          if (!ownerOk && !actor.isAdmin && !tgAdmin.isAdmin) {
            await answerTelegramCallbackQuery(
              callback.id,
              'Only the menu creator or an admin can close this menu.',
              true
            );
            return { handled: true, reason: 'ux_close_denied' };
          }
        }
      }
      if (chatId !== undefined && messageId) {
        await deleteTelegramMessage({ chatId, messageId }).catch(() => {});
        await deleteMenuSession(chatId, messageId).catch(() => {});
      } else {
        const rec = buildMenuRefreshRecoveryPayload('Menu closed. Tap Main Menu anytime.');
        await editOrSendPanel({ chatId, messageId, inlineMessageId, text: rec.text, replyMarkup: rec.replyMarkup });
      }
      await answerTelegramCallbackQuery(callback.id, 'Closed ♡');
      return { handled: true, reason: 'ux_closed' };
    }

    const recovery = buildMenuRefreshRecoveryPayload('Unrecognized menu button — menu refreshed below.');
    await editOrSendPanel({ chatId, messageId, inlineMessageId, text: recovery.text, replyMarkup: recovery.replyMarkup });
    await answerTelegramCallbackQuery(callback.id, 'Your menu needs refreshing — buttons updated below ♡', false);
    return { handled: true, reason: 'ux_unknown_action_recovered' };
  } catch (err) {
    console.error('[ViralUX] Callback error:', err instanceof Error ? err.stack || err.message : err);
    const recovery = buildMenuRefreshRecoveryPayload();
    await editOrSendPanel({ chatId, messageId, inlineMessageId, text: recovery.text, replyMarkup: recovery.replyMarkup }).catch(() => {});
    await answerTelegramCallbackQuery(callback.id, 'Your menu needs refreshing.', false).catch(() => {});
    return { handled: true, reason: 'ux_callback_error_recovered' };
  }
}

export function getRegisteredCommandsSummaryCount(): number {
  return BOT_COMMAND_REGISTRY.length;
}
