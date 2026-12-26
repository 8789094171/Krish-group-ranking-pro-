import crypto from 'crypto';
import { and, desc, eq, gt, isNull, or, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { systemSettings, telegramStarsPayments, tgUserProfiles } from '../db/schema.ts';
import { writeAuditLog } from '../db/users.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import { formatBotCard } from './bot-reply-formatter.ts';
import { ensureTgUserProfile } from './bot-ultimate-economy.ts';
import { isAuthorizedTelegramAdmin } from './broadcast.ts';
import type { TelegramCallbackQuery } from './broadcast-commands.ts';
import { isBotOwner } from './group-removal-system.ts';
import { isMemberUnlimited } from './member-access-control.ts';
import { ALL_BOT_COMMAND_NAMES } from './bot-registry.ts';
import {
  answerTelegramCallbackQuery,
  editTelegramMessageText,
  sendTelegramInvoice,
  sendTelegramMessage,
} from './telegram.ts';

export const PAID_MEMBERSHIP_SETTING_KEY = 'paid_membership_config';

export interface PaidMembershipConfig {
  memberPaidMode: boolean; // true = members require Paid VIP; Owner is always 100% Free
  monthlyStars: number;
  monthlyDays: number;
  yearlyStars: number;
  yearlyDays: number;
  updatedAt: string;
  updatedBy?: string;
}

const DEFAULT_PAID_CONFIG: PaidMembershipConfig = {
  memberPaidMode: false,
  monthlyStars: 0,
  monthlyDays: 30,
  yearlyStars: 0,
  yearlyDays: 365,
  updatedAt: new Date().toISOString(),
};

/**
 * Commands that remain accessible without a paid plan so members can discover the bot,
 * check plans/prices, complete Telegram Stars payment, and use the locked Ranking core.
 */
export const ALWAYS_OPEN_ENTRY_COMMANDS = new Set<string>([
  // Basic navigation & account check
  'start',
  'help',
  'allcommands',
  'category',
  'searchcommand',
  'vehicleinfo',
  'numinfo',
  'aihelp',
  'dailyreward',
  'myactivity',
  'mybadges',
  'mysettings',
  // Live Economy Wallet, Ledger, Opt-In Rob & Anime Duel commands
  'balance',
  'bal',
  'wallet',
  'mybalance',
  'transactions',
  'history',
  'earnings',
  'spending',
  'lasttransaction',
  'give',
  'rob',
  'robstatus',
  'robhelp',
  'robhistory',
  'duel',
  'duelaccept',
  'dueldecline',
  'duelstats',
  'duelhistory',
  'topduel',
  'level',
  'xp',
  'commands',
  'menu',
  'id',
  'ping',
  'alive',
  'version',
  // Subscription & Telegram Stars payment commands
  'plans',
  'subscribe',
  'premium',
  'myplan',
  'premiumstatus',
  'premiumfeatures',
  'plan',
  'free',
  'mystatus',
  'upgrade',
  'myexpiry',
  'premiumhelp',
  'freeusers',
  'setpremium',
  'donate',
  'stars',
  // Telegram Ads & Promotion discovery & policy commands
  'promotion',
  'packages',
  'promotionhelp',
  'promoplans',
  'adplans',
  'adpolicy',
  // Owner subscription admin controls (explicitly checked for Owner inside handler)
  'setprice',
  'setduration',
  'addpremium',
  'removepremium',
  'premiumlist',
  'premiumusers',
  'premiumstats',
  'freepremium',
  'premiumbroadcast',
  // Locked Ranking System core commands (preserved untouched)
  'ranking',
  'rankings',
  'leaderboard',
  'top',
  'top10',
  'top20',
  'top50',
  'top100',
  'daily',
  'weekly',
  'monthly',
  'dailytop',
  'weeklytop',
  'monthlytop',
  'rank',
  'myrank',
  'grouprank',
  'countrytop',
  'mytop',
  'points',
  'score',
  'rankhistory',
  'compare',
  'groupscore',
  'rankstats',
  'rankinfo',
  'xp',
  'level',
  // User Profile, Group Info & Member Activity (Section 8 Free Access Policy)
  'info',
  'profile',
  'myprofile',
  'avatar',
  'bio',
  'setbio',
  'mygroups',
  'activity',
  'userstats',
  'groupinfo',
  'groupstats',
  'groupid',
  'members',
  'adminlist',
  'groupactivity',
  'online',
  // Basic Fun & Utilities
  'coin',
  'coinflip',
  'dice',
  'roll',
  '8ball',
  'quiz',
  'trivia',
  'guess',
  'wordgame',
  'wordchain',
  'riddle',
  'tictactoe',
  'hangman',
  'dailychallenge',
  'games',
  'game',
  'compliment',
  'roast',
  'joke',
  'quote',
  'couple',
  'status',
  'about',
  'uptime',
  'feedback',
  'report',
  'calc',
  'replyinfo',
  'time',
  'qr',
  'qrcode',
  // Group Stats & Rules (Public)
  'stats',
  'activeusers',
  'growth',
  'rules',
  // Message Tools (Public)
  'msginfo',
  'searchmsg',
  'msgstats',
  // AI Assistant (Public / Free Tier)
  'ai',
  'ask',
  'translate',
  'summarize',
  'chat',
  'clearai',
  'explain',
  'rewrite',
  // Pet, Garden & Daily Rewards (Free for all members)
  'pet',
  'adopt',
  'feed',
  'playpet',
  'petprofile',
  'garden',
  'plant',
  'harvest',
  'dailybonus',
  'weeklybonus',
  'rewards',
  // Core Wallet, Balance, Kill & Give Economy (Free for all members)
  'balance',
  'bal',
  'wallet',
  'coins',
  'kill',
  'give',
  'pay',
  'transfer',
  // Group Info, Staff Discovery, Federation Read & Legal Search (Public)
  'staff',
  'locktypes',
  'welcomeformat',
  'bots',
  'fedinfo',
  'fedlist',
  'fedadmins',
  'movie',
  'series',
  'files',
  'searchfile',
  'fileinfo',
  // Quiz System Public Discovery, Practice, Words & Status
  'myquizzes',
  'leaders',
  'aspirants',
  'mykeys',
  'mybranding',
  'mywords',
  'searchbatch',
  'batch',
  'viewschedule',
  'revision',
  'hard',
  // Level 4, Social & Expansion 3 Member Access Commands
  'quizroom', 'livequiz', 'roomscore', 'voiceroom', 'vcroom', 'vcstatus',
  'mypet', 'petcare', 'petrank', 'petcard', 'dailypuzzle', 'puzzle', 'puzzletop',
  'forecast', 'activityforecast', 'magazine', 'groupmag',
  'avatarstudio', 'myavatar', 'avatarcard', 'kb', 'knowledge', 'kbsearch',
  'calendar', 'mycalendar', 'calcard', 'creatorstudio', 'draftpost',
  'ticket', 'tickets', 'newticket', 'replyticket', 'closeticket',
  'legacy', 'timeline', 'milestonecard', 'triviabattle', 'battlejoin',
  'exportdata', 'myexport', 'smartnotify', 'notifyprefs', 'notifydigest',
  'socialfeed', 'postfeed', 'feedcard', 'challengeuser', 'acceptchallenge',
  'clan', 'createclan', 'joinclan', 'leaveclan', 'clantop', 'claninfo',
  'quest', 'quests', 'claimquest', 'cards', 'mycards', 'collectcard', 'cardpack',
  'aicompanion', 'askgroup', 'eventcenter', 'newevent', 'joinevent', 'cancelevent',
  'giverep', 'reputation', 'repboard', 'heatmap', 'activityheatmap',
  'wrappedcard', 'groupwrapped', 'mywrapped',
  'memberid', 'idcard', 'digitalid', 'predictor', 'rankpredict',
  'tourney', 'arenaevents', 'tourneyjoin', 'journey', 'myjourney',
  'pollvote', 'castvote', 'networkmap', 'netmap', 'rewardstore', 'redeemreward',
  'globalmap', 'worldmap', 'personalize', 'theme', 'comparecard', 'smartcompare',
  'sendfeedback', 'feedbackbox', 'certificate', 'cert', 'healthcenter', 'servicestatus',
]);

export async function getPaidMembershipConfig(): Promise<PaidMembershipConfig> {
  try {
    const [row] = await db
      .select()
      .from(systemSettings)
      .where(eq(systemSettings.settingKey, PAID_MEMBERSHIP_SETTING_KEY))
      .limit(1);

    if (!row || !row.settingValue || typeof row.settingValue !== 'object') {
      return { ...DEFAULT_PAID_CONFIG };
    }
    const raw = row.settingValue as Partial<PaidMembershipConfig>;
    return {
      memberPaidMode: raw.memberPaidMode !== undefined ? Boolean(raw.memberPaidMode) : false,
      monthlyStars:
        typeof raw.monthlyStars === 'number' && raw.monthlyStars >= 0
          ? Math.round(raw.monthlyStars)
          : DEFAULT_PAID_CONFIG.monthlyStars,
      monthlyDays:
        typeof raw.monthlyDays === 'number' && raw.monthlyDays >= 1
          ? Math.round(raw.monthlyDays)
          : DEFAULT_PAID_CONFIG.monthlyDays,
      yearlyStars:
        typeof raw.yearlyStars === 'number' && raw.yearlyStars >= 0
          ? Math.round(raw.yearlyStars)
          : DEFAULT_PAID_CONFIG.yearlyStars,
      yearlyDays:
        typeof raw.yearlyDays === 'number' && raw.yearlyDays >= 1
          ? Math.round(raw.yearlyDays)
          : DEFAULT_PAID_CONFIG.yearlyDays,
      updatedAt: raw.updatedAt || DEFAULT_PAID_CONFIG.updatedAt,
      updatedBy: raw.updatedBy,
    };
  } catch {
    return { ...DEFAULT_PAID_CONFIG };
  }
}

export async function savePaidMembershipConfig(
  patch: Partial<PaidMembershipConfig>,
  updatedBy?: string
): Promise<PaidMembershipConfig> {
  const current = await getPaidMembershipConfig();
  const next: PaidMembershipConfig = {
    ...current,
    ...patch,
    updatedAt: new Date().toISOString(),
    updatedBy: updatedBy || current.updatedBy,
  };

  await db
    .insert(systemSettings)
    .values({
      settingKey: PAID_MEMBERSHIP_SETTING_KEY,
      settingValue: next,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: systemSettings.settingKey,
      set: {
        settingValue: next,
        updatedAt: new Date(),
      },
    });

  return next;
}

export async function isOwnerOrPlatformAdmin(
  userId?: number,
  username?: string
): Promise<boolean> {
  if (!userId) return false;
  const [ownerOk, adminCheck] = await Promise.all([
    isBotOwner(userId, username),
    isAuthorizedTelegramAdmin(userId, username),
  ]);
  return ownerOk || adminCheck.authorized;
}

export function isPaidVipTier(vipTier?: string | null): boolean {
  const tier = (vipTier || '').trim();
  if (!tier) return false;
  return /^Paid VIP\b/i.test(tier) || /^Owner Granted\b/i.test(tier);
}

export interface PaidAccessResult {
  allowed: boolean;
  isOwner: boolean;
  accessMode: 'owner_free' | 'unlimited_member' | 'paid_member' | 'open_entry' | 'free_mode' | 'payment_required';
  vipTier: string;
  expiresAt: Date | null;
  expired: boolean;
  config: PaidMembershipConfig;
}

export async function checkMemberPaidAccess(params: {
  userId?: number;
  username?: string;
  command?: string;
  chatId?: number | string;
}): Promise<PaidAccessResult> {
  const config = await getPaidMembershipConfig();
  const owner = await isOwnerOrPlatformAdmin(params.userId, params.username);

  if (owner) {
    return {
      allowed: true,
      isOwner: true,
      accessMode: 'owner_free',
      vipTier: 'Owner Lifetime Free',
      expiresAt: null,
      expired: false,
      config,
    };
  }

  if (
    params.userId &&
    (await isMemberUnlimited({ userId: params.userId, chatId: params.chatId }))
  ) {
    return {
      allowed: true,
      isOwner: false,
      accessMode: 'unlimited_member',
      vipTier: 'Unlimited All-System Member',
      expiresAt: null,
      expired: false,
      config,
    };
  }

  let vipTier = 'Standard Member';
  let expiresAt: Date | null = null;
  let hasActivePaidPlan = false;
  let expired = false;

  if (params.userId) {
    const uid = String(params.userId);
    const [profile] = await db
      .select({
        isVip: tgUserProfiles.isVip,
        vipTier: tgUserProfiles.vipTier,
        vipExpiresAt: tgUserProfiles.vipExpiresAt,
      })
      .from(tgUserProfiles)
      .where(eq(tgUserProfiles.telegramUserId, uid))
      .limit(1);

    if (profile?.isVip && isPaidVipTier(profile.vipTier)) {
      if (!profile.vipExpiresAt || profile.vipExpiresAt.getTime() > Date.now()) {
        hasActivePaidPlan = true;
        vipTier = profile.vipTier || 'Paid VIP Member';
        expiresAt = profile.vipExpiresAt ?? null;
      } else {
        expired = true;
        await db
          .update(tgUserProfiles)
          .set({ isVip: false, vipTier: 'Expired', updatedAt: new Date() })
          .where(eq(tgUserProfiles.telegramUserId, uid))
          .catch(() => {});
      }
    }
  }

  if (hasActivePaidPlan) {
    return {
      allowed: true,
      isOwner: false,
      accessMode: 'paid_member',
      vipTier,
      expiresAt,
      expired: false,
      config,
    };
  }

  if (!config.memberPaidMode) {
    return {
      allowed: true,
      isOwner: false,
      accessMode: 'free_mode',
      vipTier: 'Member Free Unlimited',
      expiresAt: null,
      expired,
      config,
    };
  }

  const cmd = params.command?.toLowerCase().trim() || '';
  if (cmd && ALWAYS_OPEN_ENTRY_COMMANDS.has(cmd)) {
    return {
      allowed: true,
      isOwner: false,
      accessMode: 'open_entry',
      vipTier,
      expiresAt: null,
      expired,
      config,
    };
  }

  return {
    allowed: false,
    isOwner: false,
    accessMode: 'payment_required',
    vipTier,
    expiresAt: null,
    expired,
    config,
  };
}

export async function activateMemberPaidSubscription(params: {
  user: { id: number; first_name?: string; last_name?: string; username?: string };
  planType: 'monthly' | 'yearly' | 'custom';
  days: number;
  tierLabel?: string;
  grantedBy?: string;
}): Promise<{ vipTier: string; expiresAt: Date }> {
  const profile = await ensureTgUserProfile(params.user);
  const nowMs = Date.now();
  const baseMs =
    profile.isVip && profile.vipExpiresAt && profile.vipExpiresAt.getTime() > nowMs
      ? profile.vipExpiresAt.getTime()
      : nowMs;
  const expiresAt = new Date(baseMs + Math.max(1, params.days) * 86_400_000);
  const vipTier =
    params.tierLabel ||
    (params.planType === 'yearly'
      ? 'Paid VIP Yearly'
      : params.planType === 'monthly'
      ? 'Paid VIP Monthly'
      : 'Paid VIP Pass');

  await db
    .update(tgUserProfiles)
    .set({
      isVip: true,
      vipTier,
      vipExpiresAt: expiresAt,
      updatedAt: new Date(),
    })
    .where(eq(tgUserProfiles.telegramUserId, String(params.user.id)));

  await writeAuditLog({
    action: 'member_paid_subscription_activated',
    targetType: 'telegram_user',
    targetId: String(params.user.id),
    status: 'success',
    details: {
      planType: params.planType,
      days: params.days,
      vipTier,
      expiresAt: expiresAt.toISOString(),
      grantedBy: params.grantedBy || 'telegram_stars_payment',
    },
  }).catch(() => {});

  return { vipTier, expiresAt };
}

export async function revokeMemberPaidSubscription(telegramUserId: string): Promise<boolean> {
  const updated = await db
    .update(tgUserProfiles)
    .set({
      isVip: false,
      vipTier: 'Standard Member',
      vipExpiresAt: null,
      updatedAt: new Date(),
    })
    .where(eq(tgUserProfiles.telegramUserId, telegramUserId))
    .returning({ id: tgUserProfiles.id });
  return updated.length > 0;
}

export async function listActivePaidMembers(limit = 25) {
  const now = new Date();
  return db
    .select()
    .from(tgUserProfiles)
    .where(
      and(
        eq(tgUserProfiles.isVip, true),
        or(
          sql`${tgUserProfiles.vipTier} ilike 'Paid VIP%'`,
          sql`${tgUserProfiles.vipTier} ilike 'Owner Granted%'`
        ),
        or(isNull(tgUserProfiles.vipExpiresAt), gt(tgUserProfiles.vipExpiresAt, now))
      )
    )
    .orderBy(desc(tgUserProfiles.vipExpiresAt))
    .limit(limit);
}

export function buildPaidPlansKeyboard(config: PaidMembershipConfig) {
  return {
    inline_keyboard: [
      [
        {
          text: `⭐ Monthly VIP (${config.monthlyStars} ⭐)`,
          callback_data: 'pay:monthly',
        },
        {
          text: `💎 Yearly VIP (${config.yearlyStars} ⭐)`,
          callback_data: 'pay:yearly',
        },
      ],
      [
        { text: '🔄 Check My Plan', callback_data: 'pay:status' },
        { text: '🏠 Main Menu', callback_data: 'home:main' },
      ],
    ],
  };
}

export function buildPaidUpgradePromptText(params: {
  command?: string;
  config: PaidMembershipConfig;
  expired?: boolean;
}): string {
  const cmdHint = params.command ? `<code>/${escapeHtml(params.command)}</code>` : 'this feature';
  return formatBotCard({
    theme: 'owner',
    title: params.expired ? 'Paid Plan Expired — Renew Access' : 'Paid Member Plan Required',
    statusBadge: 'MEMBERS PAID · OWNER FREE',
    lines: [
      params.expired
        ? `⚠️ Your paid membership has expired. Renew below to continue using ${cmdHint}.`
        : `🔒 ${cmdHint} is a <b>Paid Member</b> feature.`,
      '',
      '<b>Access Policy:</b>',
      '• 👑 <b>Bot Owner:</b> 100% Free &amp; Unlimited',
      '• ⭐ <b>Members:</b> Active Paid Subscription Required',
      '',
      '<b>Available Plans (Telegram Stars XTR):</b>',
      `• ⭐ <b>Monthly VIP:</b> <code>${params.config.monthlyStars} ⭐</code> / ${params.config.monthlyDays} days`,
      `• 💎 <b>Yearly VIP:</b> <code>${params.config.yearlyStars} ⭐</code> / ${params.config.yearlyDays} days`,
    ],
    footer: 'Tap a button below to pay securely via Telegram Stars and unlock instantly!',
  });
}

export async function sendSubscriptionStarsInvoice(params: {
  chatId: string | number;
  user: { id: number; first_name?: string; username?: string };
  plan: 'monthly' | 'yearly';
  replyToMessageId?: number;
}): Promise<{ ok: boolean; error?: string; starsAmount: number; days: number }> {
  const config = await getPaidMembershipConfig();
  const isYearly = params.plan === 'yearly';
  const starsAmount = isYearly ? config.yearlyStars : config.monthlyStars;
  const days = isYearly ? config.yearlyDays : config.monthlyDays;
  const payload = `krish_sub_${params.plan}_${params.user.id}_${Date.now()}_${crypto
    .randomBytes(4)
    .toString('hex')}`;
  const title = isYearly ? 'KRISH PRO Yearly VIP' : 'KRISH PRO Monthly VIP';

  const [created] = await db
    .insert(telegramStarsPayments)
    .values({
      invoicePayload: payload,
      telegramUserId: String(params.user.id),
      telegramUsername: params.user.username || null,
      chatId: String(params.chatId),
      starsAmount,
      currency: 'XTR',
      title,
      status: 'pending',
    })
    .returning();

  const invoiceRes = await sendTelegramInvoice({
    chatId: params.chatId,
    title,
    description: `Unlock full KRISH GROUP RANKING PRO member access for ${days} days (${starsAmount} Telegram Stars).`,
    payload,
    starsAmount,
    replyToMessageId: params.replyToMessageId,
  });

  if (!invoiceRes.ok) {
    await db
      .update(telegramStarsPayments)
      .set({ status: 'failed' })
      .where(eq(telegramStarsPayments.id, created.id))
      .catch(() => {});
    return { ok: false, error: invoiceRes.error, starsAmount, days };
  }

  return { ok: true, starsAmount, days };
}

export async function handlePaidPlanCallbackQuery(
  callback: TelegramCallbackQuery
): Promise<{ handled: boolean; reason: string }> {
  const data = callback.data || '';
  if (!data.startsWith('pay:')) {
    return { handled: false, reason: 'not_pay_callback' };
  }

  const chatId = callback.message?.chat.id;
  const messageId = callback.message?.message_id;
  const action = data.split(':')[1] || '';

  if (action === 'status') {
    const access = await checkMemberPaidAccess({
      userId: callback.from.id,
      username: callback.from.username,
    });
    const statusLine = access.isOwner
      ? '👑 Bot Owner — 100% Free & Unlimited Forever!'
      : !access.config.memberPaidMode
      ? `🎉 Free Mode Active — All ${ALL_BOT_COMMAND_NAMES.size.toLocaleString()} bot features are 100% FREE for all members!`
      : access.accessMode === 'paid_member'
      ? `✅ ${access.vipTier} active${access.expiresAt ? ` until ${access.expiresAt.toUTCString()}` : ''}`
      : '🔒 Standard Member (No active paid plan)';

    await answerTelegramCallbackQuery(callback.id, statusLine.slice(0, 190), true);
    return { handled: true, reason: 'pay_status_checked' };
  }

  if (action === 'monthly' || action === 'yearly') {
    const owner = await isOwnerOrPlatformAdmin(callback.from.id, callback.from.username);
    if (owner) {
      await answerTelegramCallbackQuery(
        callback.id,
        '👑 You are the Bot Owner — everything is already 100% FREE for you!',
        true
      );
      return { handled: true, reason: 'pay_owner_free_bypass' };
    }

    const cfg = await getPaidMembershipConfig();
    if (!cfg.memberPaidMode) {
      await answerTelegramCallbackQuery(
        callback.id,
        '🎉 Everything is already 100% FREE & Unlimited for all Members right now!',
        true
      );
      return { handled: true, reason: 'pay_member_free_mode' };
    }

    if (!chatId) {
      await answerTelegramCallbackQuery(callback.id, 'Open private chat with the bot to pay.', true);
      return { handled: true, reason: 'pay_no_chat' };
    }

    await answerTelegramCallbackQuery(callback.id, `Sending ${action} Telegram Stars invoice...`, false);

    // Prefer sending Stars invoice in current chat; if group rejects invoice, try direct DM to user
    let sent = await sendSubscriptionStarsInvoice({
      chatId,
      user: callback.from,
      plan: action,
    });

    if (!sent.ok && callback.message?.chat.type !== 'private') {
      const dmAttempt = await sendSubscriptionStarsInvoice({
        chatId: callback.from.id,
        user: callback.from,
        plan: action,
      });
      if (dmAttempt.ok) {
        sent = dmAttempt;
        await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          replyToMessageId: messageId,
          text: `⭐ <b>${escapeHtml(callback.from.first_name || 'Member')}</b>, your <b>${action.toUpperCase()} VIP</b> Telegram Stars invoice (<code>${dmAttempt.starsAmount} ⭐</code>) has been sent to your private DM!`,
        }).catch(() => {});
      }
    }

    if (!sent.ok) {
      const text = formatBotCard({
        theme: 'error',
        title: 'Telegram Stars Invoice Unavailable',
        statusBadge: 'PAYMENT SETUP',
        lines: [
          `• Plan: <b>${action === 'yearly' ? 'Yearly VIP' : 'Monthly VIP'} (${sent.starsAmount} ⭐ / ${sent.days}d)</b>`,
          `• Detail: ${escapeHtml(sent.error || 'Enable Telegram Stars in @BotFather')}`,
          '',
          '<i>Try messaging the bot directly with <code>/plans</code> or contact the Bot Owner to activate your VIP pass with <code>/addpremium</code>.</i>',
        ],
      });
      if (messageId) {
        await editTelegramMessageText({
          chatId,
          messageId,
          parseMode: 'HTML',
          text,
          replyMarkup: buildPaidPlansKeyboard(await getPaidMembershipConfig()),
        }).catch(() => {});
      } else {
        await sendTelegramMessage({ chatId, parseMode: 'HTML', text }).catch(() => {});
      }
    }

    return { handled: true, reason: `pay_invoice_${action}` };
  }

  return { handled: false, reason: 'unknown_pay_action' };
}
