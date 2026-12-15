import fs from 'fs';
import path from 'path';
import { and, desc, eq, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { groupMembers, groups, systemSettings, tgUserProfiles } from '../db/schema.ts';
import {
  sendTelegramMessage,
  sendTelegramPhoto,
  editTelegramMessageText,
  answerTelegramCallbackQuery,
} from './telegram.ts';
import { isAuthorizedTelegramAdmin } from './broadcast.ts';
import { ensureTgUserProfile } from './bot-ultimate-economy.ts';
import { isBotOwner } from './group-removal-system.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import { resolveEmojiSlot } from './bot-reply-formatter.ts';
import {
  buildPaidPlansKeyboard,
  checkMemberPaidAccess,
  getPaidMembershipConfig,
  isPaidVipTier,
} from './paid-membership.ts';
import {
  AUTO_PROMO_PRO_COMMANDS,
  getAutoPromoDashboardState,
  handleAutoPromoTelegramCommand,
} from './auto-promo-pro.ts';
import type { BroadcastCommandMessage as TelegramMessage, TelegramCallbackQuery } from './broadcast-commands.ts';

export const PROMO_START_COMMAND_NAMES = new Set([
  'setpromo',
  'getpromo',
  'delpromo',
  'setstart',
  'getstart',
  'promoon',
  'promooff',
  'promostats',
  'promohelp',
  'campaign',
  'campaignlist',
  'campaignpause',
  'campaignresume',
  'promo',
  'promostatus',
  'promonow',
  'promotime',
  'promogroups',
  'promosettings',
  'promologs',
  'promooptout',
  'promooptin',
]);

function buildDefaultStartMessage(): string {
  const crown = resolveEmojiSlot('crown', '୨୧');
  const trophy = resolveEmojiSlot('trophy', '🏆');
  const spark = resolveEmojiSlot('spark', '✧');
  const chart = resolveEmojiSlot('chart', '📊');
  return [
    '<blockquote>',
    `╭━━━〔 ${crown} KRISH GROUP ${crown} 〕━━━╮`,
    '',
    '♡ <b>WELCOME TO KRISH GROUP RANKING PRO</b> ♡',
    '',
    '╭─〔 ✧ CORE SUITES ACTIVE ✧ 〕',
    `│ ${trophy} <b>Ranking &amp; Leaderboard</b> — Global, Daily, Weekly &amp; Monthly`,
    `│ ${spark} <b>Profiles &amp; Group Analytics</b> — XP, Levels, Bio &amp; Activity`,
    '│ 🛡️ <b>Moderation &amp; Security</b> — Locks, Anti-Flood, Anti-Spam &amp; Auto-Approve',
    '│ 🎮 <b>Games, Challenges &amp; Fun</b> — Wordle, Hangman, Cricket &amp; Trivia',
    `│ ${chart} <b>AI Assistant &amp; Smart Tools</b> — Vision, Image, Voice &amp; Utilities`,
    '╰──────────────',
    '',
    '♡ <i>Your group journey starts here — basic features are 100% FREE for all members!</i>',
    '✧ <i>Tap a button below or type</i> <code>/help</code> <i>to explore all 15 categories.</i>',
    '',
    '╰━━━━━━━━━━━━━━━━━━━━╯',
    '꒰ঌ ♡ KRISH GROUP RANKING PRO ♡ ໒꒱',
    '</blockquote>',
  ].join('\n');
}

const DEFAULT_PROMO_MESSAGE = [
  '💎 <b>KRISH GROUP RANKING PRO — PREMIUM DIGITAL SOLUTIONS</b>',
  '',
  '<b>⭐ PREMIUM SERVICES &amp; SOLUTIONS</b>',
  'Unlock enterprise-grade Telegram automation, custom bot architecture, and scalable group management tools.',
  '',
  '<b>📋 SERVICE DETAILS:</b>',
  '• <b>Custom Telegram Bots:</b> Tailored bots built for your community, business, or gaming network.',
  '• <b>Group Management:</b> Advanced anti-spam, verification, levels, and ranking engines.',
  '• <b>API Integration:</b> Seamless webhook synchronization, database persistence, and external connectors.',
  '• <b>Deployment &amp; Setup:</b> Turnkey Cloud Run &amp; VPS deployment with 24/7 uptime guarantee.',
  '',
  '<b>💰 PRICING &amp; PACKAGES:</b>',
  '• Starter Bot Setup: Custom configuration &amp; support',
  '• Enterprise Ranking Pro: Full source code, custom commands &amp; priority updates',
  '• Contact for bespoke custom feature development',
  '',
  '<b>📩 CONTACT &amp; SUPPORT:</b>',
  '• Support Bot: @cchatfightbot',
  '• Official Channel &amp; Updates: Connect via our network',
  '',
  '🛡 <i>Professional, Reliable &amp; Fast Support Guaranteed.</i>',
].join('\n');

export interface PromoSettings {
  text: string;
  enabled: boolean;
  stats: {
    views: number;
    clicks: number;
  };
  campaigns?: Array<{
    id: string;
    title: string;
    status: 'active' | 'paused';
    conversions: number;
  }>;
  updatedAt: string;
  updatedBy?: string;
}

export async function getStoredStartMessage(): Promise<string> {
  try {
    const rows = await db
      .select()
      .from(systemSettings)
      .where(eq(systemSettings.settingKey, 'custom_start_message'))
      .limit(1);

    if (rows.length === 0) {
      return buildDefaultStartMessage();
    }
    const val = rows[0].settingValue as { text?: string } | null;
    return val?.text?.trim() ? val.text : buildDefaultStartMessage();
  } catch {
    return buildDefaultStartMessage();
  }
}

export async function saveStoredStartMessage(text: string, updatedBy?: string): Promise<void> {
  const now = new Date().toISOString();
  await db
    .insert(systemSettings)
    .values({
      settingKey: 'custom_start_message',
      settingValue: { text, updatedAt: now, updatedBy: updatedBy || 'system' },
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: systemSettings.settingKey,
      set: {
        settingValue: { text, updatedAt: now, updatedBy: updatedBy || 'system' },
        updatedAt: new Date(),
      },
    });
}

export async function getStoredPromoSettings(): Promise<PromoSettings> {
  try {
    const rows = await db
      .select()
      .from(systemSettings)
      .where(eq(systemSettings.settingKey, 'custom_promo_message'))
      .limit(1);

    if (rows.length === 0) {
      return {
        text: DEFAULT_PROMO_MESSAGE,
        enabled: false,
        stats: { views: 0, clicks: 0 },
        campaigns: [],
        updatedAt: new Date().toISOString(),
      };
    }
    const val = rows[0].settingValue as Partial<PromoSettings> | null;
    return {
      text: val?.text?.trim() ? val.text : DEFAULT_PROMO_MESSAGE,
      enabled: val?.enabled !== undefined ? val.enabled : false,
      stats: {
        views: val?.stats?.views ?? 0,
        clicks: val?.stats?.clicks ?? 0,
      },
      campaigns: Array.isArray(val?.campaigns) ? val.campaigns : [],
      updatedAt: val?.updatedAt || new Date().toISOString(),
      updatedBy: val?.updatedBy,
    };
  } catch {
    return {
      text: DEFAULT_PROMO_MESSAGE,
      enabled: false,
      stats: { views: 0, clicks: 0 },
      campaigns: [],
      updatedAt: new Date().toISOString(),
    };
  }
}

export async function saveStoredPromoSettings(partial: Partial<PromoSettings>, updatedBy?: string): Promise<PromoSettings> {
  const current = await getStoredPromoSettings();
  const next: PromoSettings = {
    text: partial.text !== undefined ? partial.text : current.text,
    enabled: partial.enabled !== undefined ? partial.enabled : current.enabled,
    stats: partial.stats !== undefined ? partial.stats : current.stats,
    campaigns: partial.campaigns !== undefined ? partial.campaigns : current.campaigns,
    updatedAt: new Date().toISOString(),
    updatedBy: updatedBy || current.updatedBy,
  };

  await db
    .insert(systemSettings)
    .values({
      settingKey: 'custom_promo_message',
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

export async function incrementPromoStat(type: 'views' | 'clicks'): Promise<void> {
  const current = await getStoredPromoSettings();
  current.stats[type] += 1;
  await saveStoredPromoSettings(current);
}

export const START_INLINE_KEYBOARD = {
  inline_keyboard: [
    [
      { text: '🏆 Rankings', callback_data: 'home:rankings' },
      { text: '👥 Members', callback_data: 'home:members' },
    ],
    [
      { text: '🎮 Games', callback_data: 'home:games' },
      { text: '💰 Economy', callback_data: 'home:economy' },
    ],
    [
      { text: '🤖 AI Center', callback_data: 'home:ai' },
      { text: '🔍 Search', callback_data: 'home:search' },
    ],
    [
      { text: '📢 Promotion', callback_data: 'home:promotion' },
      { text: '📊 Analytics', callback_data: 'home:analytics' },
    ],
    [
      { text: '🌸 Achievements', callback_data: 'home:achievements' },
      { text: '⚙️ Settings', callback_data: 'home:settings' },
    ],
    [
      { text: '📚 All Commands', callback_data: 'home:allcommands' },
      { text: '🆘 Help', callback_data: 'home:help' },
    ],
  ],
};

let cachedWelcomeBannerBuffer: Buffer | null | undefined = undefined;

async function getWelcomeBannerBuffer(): Promise<Buffer | null> {
  if (cachedWelcomeBannerBuffer !== undefined) {
    return cachedWelcomeBannerBuffer;
  }
  const candidates = [
    'src/assets/images/anime_welcome_hero_1797222235850.jpg',
    'src/assets/images/krish_welcome_banner_1797154909580.jpg',
  ];
  for (const rel of candidates) {
    try {
      const bannerPath = path.resolve(process.cwd(), rel);
      if (fs.existsSync(bannerPath)) {
        cachedWelcomeBannerBuffer = await fs.promises.readFile(bannerPath);
        return cachedWelcomeBannerBuffer;
      }
    } catch {
      // Try next banner candidate
    }
  }
  cachedWelcomeBannerBuffer = null;
  return null;
}

export async function buildPersonalizedStartPayload(params: {
  user?: {
    id: number;
    first_name?: string;
    last_name?: string;
    username?: string;
  };
  chatId: string | number;
  isGroup: boolean;
}): Promise<{
  caption: string;
  replyMarkup: typeof START_INLINE_KEYBOARD;
  memberName: string;
  memberStatus: string;
  subscriptionStatus: string;
  groupRankLabel: string;
  currentGroupName: string | null;
  level: number;
  xp: number;
  funVersePoints: number;
}> {
  const crown = resolveEmojiSlot('crown', '୨୧');
  const spark = resolveEmojiSlot('spark', '✧');
  const rawName = params.user
    ? [params.user.first_name, params.user.last_name].filter(Boolean).join(' ').trim() ||
      (params.user.username ? `@${params.user.username}` : 'Member')
    : 'Member';
  const memberName = rawName.slice(0, 44);
  const userIdText = params.user?.id ? String(params.user.id) : 'Guest';

  let level = 1;
  let xp = 0;
  let coins = 0;
  let memberStatus = '🌸 Standard Member';
  let subscriptionStatus = 'Free Plan (All Core Open)';
  let groupRankLabel = 'Unranked';
  let currentGroupName: string | null = null;
  let customHeaderNote = '';

  try {
    const [customRow] = await db
      .select()
      .from(systemSettings)
      .where(eq(systemSettings.settingKey, 'custom_start_message'))
      .limit(1);
    const customVal = customRow?.settingValue as { text?: string } | null;
    if (customVal?.text?.trim()) {
      const stripped = customVal.text
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 110);
      if (stripped) {
        customHeaderNote = `✿ <i>${escapeHtml(stripped)}</i>`;
      }
    }
  } catch {
    // Non-fatal custom start read fallback
  }

  if (params.user?.id) {
    const uid = String(params.user.id);
    try {
      const [prof, ownerOk, adminCheck, paidAccess] = await Promise.all([
        ensureTgUserProfile(params.user),
        isBotOwner(params.user.id, params.user.username),
        isAuthorizedTelegramAdmin(params.user.id, params.user.username),
        checkMemberPaidAccess({ userId: params.user.id, username: params.user.username }).catch(() => null),
      ]);
      level = Number(prof.level) || 1;
      xp = Number(prof.xp) || 0;
      coins = Number(prof.coins) || 0;

      if (ownerOk) {
        memberStatus = '👑 Bot Owner';
        subscriptionStatus = 'Owner Lifetime Unlimited';
      } else if (adminCheck.authorized) {
        memberStatus = '⚡ Authorized Admin';
        subscriptionStatus = 'Admin Priority Access';
      } else if (prof.isVip && isPaidVipTier(prof.vipTier)) {
        memberStatus = `💎 ${prof.vipTier || 'VIP Member'}`;
        subscriptionStatus = `${prof.vipTier || 'VIP'} Active`;
      } else if (paidAccess?.config?.memberPaidMode && paidAccess.accessMode !== 'paid_member') {
        subscriptionStatus = 'Standard (Upgrade Available)';
      }

      if (params.isGroup) {
        const [grp] = await db
          .select({ title: groups.title, rank: groups.allTimeRank })
          .from(groups)
          .where(eq(groups.telegramChatId, String(params.chatId)))
          .limit(1);
        if (grp) {
          currentGroupName = grp.title.slice(0, 32);
          groupRankLabel = grp.rank ? `#${grp.rank}` : 'Active Group';
        }
      } else {
        const topMemberGroup = await db
          .select({ title: groups.title, rank: groups.allTimeRank })
          .from(groupMembers)
          .innerJoin(groups, eq(groupMembers.groupId, groups.id))
          .where(eq(groupMembers.telegramUserId, uid))
          .orderBy(desc(groupMembers.messageCount))
          .limit(1);
        if (topMemberGroup[0]) {
          currentGroupName = topMemberGroup[0].title.slice(0, 32);
          groupRankLabel = topMemberGroup[0].rank ? `#${topMemberGroup[0].rank}` : 'Tracked';
        }
      }
    } catch {
      // Fallback safely with default member profile values
    }
  }

  const funVersePoints = Math.max(0, coins + xp);

  const lines = [
    '<blockquote>',
    `╭━━〔 ${crown} <b>WELCOME TO KRISH WORLD</b> ${crown} 〕━━╮`,
    '✦ <b>KRISH GROUP RANKING PRO</b> ✦',
    `♡ Hello <b>${escapeHtml(memberName)}</b>  ·  ID: <code>${escapeHtml(userIdText)}</code>`,
    ...(customHeaderNote ? [customHeaderNote] : []),
    '',
    '╭─〔 ʚɞ <b>YOUR ANIME PROFILE</b> ʚɞ 〕',
    `│ ${spark} Account: <b>${escapeHtml(memberStatus)}</b>`,
    `│ 💎 Plan: <b>${escapeHtml(subscriptionStatus)}</b>`,
    ...(currentGroupName
      ? [`│ 🏰 Group: <b>${escapeHtml(currentGroupName)}</b> (<code>${escapeHtml(groupRankLabel)}</code>)`]
      : [`│ 🏆 Group Rank: <b>${escapeHtml(groupRankLabel)}</b>`]),
    `│ ★ Level &amp; XP: <b>Lv.${level}</b> (<code>${xp.toLocaleString()} XP</code>)`,
    `│ ✿ FunVerse Points: <b>${funVersePoints.toLocaleString()} pts</b>`,
    '╰──────────────',
    '',
    '❀ <i>Select any Anime Suite below — Rankings, AI, Search, Games &amp; More!</i>',
    '꒰ঌ ♡ KRISH GROUP RANKING PRO ♡ ໒꒱',
    '</blockquote>',
  ];

  let caption = lines.join('\n');
  if (caption.length > 980) {
    caption = [
      '<blockquote>',
      `╭━━〔 ${crown} <b>WELCOME TO KRISH WORLD</b> ${crown} 〕━━╮`,
      '✦ <b>KRISH GROUP RANKING PRO</b> ✦',
      `♡ <b>${escapeHtml(memberName)}</b> · ID: <code>${escapeHtml(userIdText)}</code>`,
      `• Account: <b>${escapeHtml(memberStatus)}</b> · Plan: <b>${escapeHtml(subscriptionStatus)}</b>`,
      `• Rank: <b>${escapeHtml(groupRankLabel)}</b> · <b>Lv.${level}</b> (<code>${xp.toLocaleString()} XP</code>)`,
      `• FunVerse: <b>${funVersePoints.toLocaleString()} pts</b>`,
      '꒰ঌ ♡ KRISH GROUP RANKING PRO ♡ ໒꒱',
      '</blockquote>',
    ].join('\n');
  }

  return {
    caption,
    replyMarkup: START_INLINE_KEYBOARD,
    memberName,
    memberStatus,
    subscriptionStatus,
    groupRankLabel,
    currentGroupName,
    level,
    xp,
    funVersePoints,
  };
}

export async function sendStartWelcomeBanner(params: {
  chatId: string | number;
  replyToMessageId?: number;
  user?: {
    id: number;
    first_name?: string;
    last_name?: string;
    username?: string;
  };
  isGroup: boolean;
}): Promise<{ ok: boolean; messageId?: number; fallbackText: string; usedPhoto: boolean }> {
  const payload = await buildPersonalizedStartPayload({
    user: params.user,
    chatId: params.chatId,
    isGroup: params.isGroup,
  });

  const bannerBuffer = await getWelcomeBannerBuffer();
  if (bannerBuffer) {
    const sentPhoto = await sendTelegramPhoto({
      chatId: params.chatId,
      photoBuffer: bannerBuffer,
      filename: 'krish_anime_welcome.jpg',
      mimeType: 'image/jpeg',
      caption: payload.caption,
      replyToMessageId: params.replyToMessageId,
      replyMarkup: payload.replyMarkup,
    });
    if (sentPhoto.ok) {
      return {
        ok: true,
        messageId: sentPhoto.messageId,
        fallbackText: payload.caption,
        usedPhoto: true,
      };
    }
  }

  const sentText = await sendTelegramMessage({
    chatId: params.chatId,
    parseMode: 'HTML',
    replyToMessageId: params.replyToMessageId,
    text: payload.caption,
    replyMarkup: payload.replyMarkup,
  });
  return {
    ok: sentText.ok,
    messageId: sentText.ok ? sentText.messageId : undefined,
    fallbackText: payload.caption,
    usedPhoto: false,
  };
}

export const PROMO_INLINE_KEYBOARD = {
  inline_keyboard: [
    [
      { text: '🚀 Start Bot', url: 'https://t.me/cchatfightbot' },
      { text: '📩 Contact Support', url: 'https://t.me/cchatfightbot' },
    ],
    [
      { text: '« Back to Start', callback_data: 'start_view' },
    ],
  ],
};

export async function handlePromoStartCommand(params: {
  updateId: number;
  command: string;
  rawArgsText: string;
  args: string[];
  message: TelegramMessage;
}): Promise<{ handled: boolean; failed?: boolean; reason: string; command: string }> {
  const cmd = params.command.toLowerCase();
  const chat = params.message.chat;
  const chatId = String(chat.id);
  const isGroup = chat.type === 'group' || chat.type === 'supergroup';
  const from = params.message.from;
  const userId = from?.id || 0;
  const username = from?.username;
  const messageId = params.message.message_id;

  if (!from) {
    return { handled: false, command: cmd, reason: 'missing_sender' };
  }

  // Real Auto Promotion Pro Commands (/promoon, /promooff, /promostatus, /promonow, /promotime, /promogroups, /promosettings, /promologs, /promooptout, /promooptin)
  if (AUTO_PROMO_PRO_COMMANDS.has(cmd)) {
    return handleAutoPromoTelegramCommand({
      command: cmd,
      rawArgsText: params.rawArgsText,
      args: params.args,
      chatId,
      chatType: chat.type,
      messageId,
      from,
    });
  }

  // 1. /promo (Public promotional showcase)
  if (cmd === 'promo') {
    const promo = await getStoredPromoSettings();
    if (!promo.enabled) {
      await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        replyToMessageId: isGroup ? messageId : undefined,
        text: '💎 <b>Promotional section is currently offline.</b>',
      });
      return { handled: true, command: cmd, reason: 'promo_disabled' };
    }
    await incrementPromoStat('views');
    await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      replyToMessageId: isGroup ? messageId : undefined,
      text: promo.text,
      replyMarkup: PROMO_INLINE_KEYBOARD,
    });
    return { handled: true, command: cmd, reason: 'promo_viewed' };
  }

  // 2. /promohelp (Public help on promotion commands)
  if (cmd === 'promohelp') {
    await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      replyToMessageId: isGroup ? messageId : undefined,
      text: [
        '💎 <b>KRISH GROUP RANKING PRO — AUTO PROMOTION PRO GUIDE</b>',
        '',
        '<b>Public &amp; Group Admin Commands:</b>',
        '• <code>/promo</code> — View current promotional showcase',
        '• <code>/promooptout</code> · <code>/promooptin</code> — Group admin opt-out/opt-in for auto promotions',
        '• <code>/promohelp</code> — Display this guide',
        '',
        '<b>Owner Auto Promotion Pro Controls:</b>',
        '• <code>/promoon</code> · <code>/promooff</code> — Enable/disable persistent auto-promotion scheduler',
        '• <code>/promostatus</code> — Live scheduler, eligible groups &amp; delivery metrics',
        '• <code>/promonow</code> — Execute real delivery cycle immediately',
        '• <code>/promotime &lt;30m|4h&gt; [timezone]</code> — Set schedule interval &amp; timezone',
        '• <code>/promogroups [verify]</code> — List eligible, opted-out &amp; permission-checked groups',
        '• <code>/promosettings</code> — Interactive inline control panel (Quiet Hours, Welcome, E-Stop)',
        '• <code>/promologs</code> — Recent delivery history &amp; flood retry statuses',
        '',
        '<b>Legacy Promo Templates:</b>',
        '• <code>/setpromo &lt;text&gt;</code> · <code>/getpromo</code> · <code>/delpromo</code> · <code>/setstart &lt;text&gt;</code> · <code>/getstart</code>',
        '• <code>/promostats</code> · <code>/campaign &lt;title&gt;</code> · <code>/campaignlist</code> · <code>/campaignpause</code> · <code>/campaignresume</code>',
      ].join('\n'),
    });
    return { handled: true, command: cmd, reason: 'promohelp_success' };
  }

  // Owner Commands Check
  const ownerOk = await isBotOwner(userId, username);
  if (!ownerOk) {
    await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      replyToMessageId: isGroup ? messageId : undefined,
      text: '🚫 <b>Access Denied</b>\nThis promotional command is restricted exclusively to the Bot Owner.',
    });
    return { handled: true, failed: false, command: cmd, reason: 'owner_unauthorized' };
  }

  const actorName = `${from.first_name || 'Owner'}${username ? ` (@${username})` : ''}`;

  switch (cmd) {
    case 'setpromo': {
      const textArg = params.rawArgsText.trim() || (params.message.reply_to_message?.text || '').trim();
      if (!textArg) {
        await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          replyToMessageId: isGroup ? messageId : undefined,
          text: '⚠️ <b>Usage:</b> <code>/setpromo &lt;promotional message text&gt;</code> (or reply to a message).',
        });
        return { handled: true, failed: false, command: cmd, reason: 'setpromo_usage' };
      }
      await saveStoredPromoSettings({ text: textArg, enabled: true }, actorName);
      await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        replyToMessageId: isGroup ? messageId : undefined,
        text: '✅ <b>Promotional message updated successfully!</b>',
      });
      return { handled: true, command: cmd, reason: 'setpromo_success' };
    }

    case 'getpromo': {
      const promo = await getStoredPromoSettings();
      await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        replyToMessageId: isGroup ? messageId : undefined,
        text: [
          '💎 <b>Current Promotional Message</b>',
          `• Status: <b>${promo.enabled ? 'ENABLED 🟢' : 'DISABLED 🔴'}</b>`,
          `• Last Updated: <code>${promo.updatedAt}</code>`,
          `• Updated By: <b>${escapeHtml(promo.updatedBy || 'Owner')}</b>`,
          '',
          '<b>Preview:</b>',
          promo.text,
        ].join('\n'),
      });
      return { handled: true, command: cmd, reason: 'getpromo_success' };
    }

    case 'delpromo': {
      await saveStoredPromoSettings({ text: DEFAULT_PROMO_MESSAGE, enabled: false }, actorName);
      await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        replyToMessageId: isGroup ? messageId : undefined,
        text: '🗑️ <b>Promotional message deleted and reset to default. Promotion status set to disabled.</b>',
      });
      return { handled: true, command: cmd, reason: 'delpromo_success' };
    }

    case 'setstart': {
      const textArg = params.rawArgsText.trim() || (params.message.reply_to_message?.text || '').trim();
      if (!textArg) {
        await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          replyToMessageId: isGroup ? messageId : undefined,
          text: '⚠️ <b>Usage:</b> <code>/setstart &lt;start message text&gt;</code> (or reply to a message).',
        });
        return { handled: true, failed: false, command: cmd, reason: 'setstart_usage' };
      }
      await saveStoredStartMessage(textArg, actorName);
      await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        replyToMessageId: isGroup ? messageId : undefined,
        text: '✅ <b>Start message updated successfully!</b>',
      });
      return { handled: true, command: cmd, reason: 'setstart_success' };
    }

    case 'getstart': {
      const startText = await getStoredStartMessage();
      await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        replyToMessageId: isGroup ? messageId : undefined,
        text: [
          '🚀 <b>Current /start Message</b>',
          '',
          '<b>Preview:</b>',
          startText,
        ].join('\n'),
      });
      return { handled: true, command: cmd, reason: 'getstart_success' };
    }

    case 'promostats': {
      const [promo, autoState] = await Promise.all([
        getStoredPromoSettings(),
        getAutoPromoDashboardState(false),
      ]);
      const a = autoState.analytics;
      await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        replyToMessageId: isGroup ? messageId : undefined,
        text: [
          '📊 <b>Promotion Statistics &amp; Analytics</b>',
          '',
          `• Auto Promotion Pro: <b>${autoState.config.emergencyStop ? '🛑 EMERGENCY STOP' : autoState.config.enabled ? 'Active 🟢' : 'Inactive 🔴'}</b>`,
          `• Active Approved Campaigns: <b>${a.activeCampaigns}</b> / ${a.totalCampaigns}`,
          `• Eligible Connected Groups: <b>${a.eligibleGroups}</b> / ${a.totalConnectedGroups}`,
          `• Verified Sent Deliveries: <b>${a.sentDeliveries.toLocaleString()}</b>`,
          `• Failed: <b>${a.failedDeliveries.toLocaleString()}</b> · Skipped: <b>${a.skippedDeliveries.toLocaleString()}</b> · Pending Retry: <b>${a.pendingRetries.toLocaleString()}</b>`,
          `• Command Showcase Views / Clicks: <b>${promo.stats.views.toLocaleString()}</b> / <b>${promo.stats.clicks.toLocaleString()}</b>`,
          `• Updated By: <b>${escapeHtml(autoState.config.updatedBy || 'Owner')}</b>`,
        ].join('\n'),
      });
      return { handled: true, command: cmd, reason: 'promostats_success' };
    }

    case 'campaign': {
      const title = params.rawArgsText.trim();
      if (!title) {
        await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          replyToMessageId: isGroup ? messageId : undefined,
          text: '⚠️ <b>Usage:</b> <code>/campaign &lt;campaign title&gt;</code>',
        });
        return { handled: true, failed: false, command: cmd, reason: 'campaign_usage' };
      }
      const promo = await getStoredPromoSettings();
      const newCamp = { id: `cmp_${Date.now()}`, title, status: 'active' as const, conversions: 0 };
      promo.campaigns = [newCamp, ...(promo.campaigns || [])];
      await saveStoredPromoSettings(promo, actorName);

      await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        replyToMessageId: isGroup ? messageId : undefined,
        text: `✅ Campaign <b>"${escapeHtml(title)}"</b> (ID: <code>${newCamp.id}</code>) created and activated successfully!`,
      });
      return { handled: true, command: cmd, reason: 'campaign_success' };
    }

    case 'campaignlist': {
      const promo = await getStoredPromoSettings();
      const camps = promo.campaigns || [];
      const lines = camps.map((c) => `• <b>${escapeHtml(c.title)}</b> (ID: <code>${c.id}</code>) — Status: <b>${c.status.toUpperCase()}</b> · Conversions: ${c.conversions}`);
      await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        replyToMessageId: isGroup ? messageId : undefined,
        text: [
          '📢 <b>Active Promotional Campaigns</b>',
          '',
          lines.length > 0 ? lines.join('\n') : '<i>No campaigns created yet.</i>',
        ].join('\n'),
      });
      return { handled: true, command: cmd, reason: 'campaignlist_success' };
    }

    case 'campaignpause':
    case 'campaignresume': {
      const campId = params.args[0]?.trim();
      if (!campId) {
        await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          replyToMessageId: messageId,
          text: `⚠️ <b>Usage:</b> <code>/${cmd} &lt;campaign_id&gt;</code>`,
        });
        return { handled: true, failed: false, command: cmd, reason: 'campaign_toggle_usage' };
      }

      const promo = await getStoredPromoSettings();
      let found = false;
      const targetStatus = cmd === 'campaignpause' ? 'paused' : 'active';
      promo.campaigns = (promo.campaigns || []).map((c) => {
        if (c.id === campId) {
          found = true;
          return { ...c, status: targetStatus };
        }
        return c;
      });

      if (!found) {
        await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          text: `⚠️ Campaign ID <code>${escapeHtml(campId)}</code> not found.`,
        });
        return { handled: true, failed: false, command: cmd, reason: 'campaign_not_found' };
      }

      await saveStoredPromoSettings(promo, actorName);
      await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        text: `✅ Campaign <code>${escapeHtml(campId)}</code> status updated to <b>${targetStatus.toUpperCase()}</b>.`,
      });
      return { handled: true, command: cmd, reason: 'campaign_toggle_success' };
    }

    default:
      return { handled: false, command: cmd, reason: 'unknown_promo_command' };
  }
}

export async function handlePromoCallbackQuery(callback: TelegramCallbackQuery): Promise<{ handled: boolean; reason: string }> {
  const data = callback.data || '';
  const chatId = callback.message?.chat.id;
  const messageId = callback.message?.message_id;

  if (!chatId || !messageId) {
    await answerTelegramCallbackQuery(callback.id, 'Please run /start to open a fresh menu.', true).catch(() => {});
    return { handled: true, reason: 'missing_chat_or_message' };
  }

  if (data === 'promo_view') {
    await answerTelegramCallbackQuery(callback.id, 'Loading Premium Services & Promo...', false);
    await incrementPromoStat('views');
    await incrementPromoStat('clicks');
    const promo = await getStoredPromoSettings();
    await editTelegramMessageText({
      chatId,
      messageId,
      parseMode: 'HTML',
      text: promo.text,
      replyMarkup: PROMO_INLINE_KEYBOARD,
    });
    return { handled: true, reason: 'promo_callback_viewed' };
  }

  if (data === 'sub_free') {
    await answerTelegramCallbackQuery(callback.id, 'Access Policy Loaded', false);
    const config = await getPaidMembershipConfig();
    const isOwner = await isBotOwner(callback.from.id, callback.from.username);
    await editTelegramMessageText({
      chatId,
      messageId,
      parseMode: 'HTML',
      text: !config.memberPaidMode
        ? [
            '🎉 <b>KRISH GROUP RANKING PRO — 100% FREE FOR EVERYONE</b>',
            '',
            '• 👑 <b>Bot Owner:</b> <code>0 ⭐</code> (100% Free &amp; Unlimited)',
            '• ✨ <b>All Members:</b> <code>0 ⭐</code> (100% Free &amp; Unlimited)',
            '',
            '<i>All 775+ commands, AI Studio, Games, Tag All, Challenges, Analytics &amp; Links are completely free!</i>',
          ].join('\n')
        : isOwner
        ? [
            '👑 <b>BOT OWNER — 100% FREE LIFETIME ACCESS</b>',
            '',
            '• <b>Price for Owner:</b> 0 ⭐ / Always Free',
            '• <b>Status:</b> All features &amp; unlimited quotas unlocked!',
            '',
            '<i>Regular members require an active Paid VIP plan.</i>',
          ].join('\n')
        : [
            '🔒 <b>KRISH GROUP RANKING PRO — ACCESS POLICY</b>',
            '',
            '• 👑 <b>Bot Owner:</b> 100% Free &amp; Unlimited',
            `• ⭐ <b>Members:</b> Paid Plan Required (${config.monthlyStars} ⭐/mo or ${config.yearlyStars} ⭐/yr)`,
            '',
            '<i>Select Monthly or Yearly VIP below to unlock all bot features!</i>',
          ].join('\n'),
      replyMarkup: {
        inline_keyboard: !config.memberPaidMode
          ? [[{ text: '« Back to Start', callback_data: 'start_view' }]]
          : [
              ...buildPaidPlansKeyboard(config).inline_keyboard.slice(0, 1),
              [{ text: '« Back to Start', callback_data: 'start_view' }],
            ],
      },
    });
    return { handled: true, reason: 'sub_free_viewed' };
  }

  if (data === 'sub_plans') {
    await answerTelegramCallbackQuery(callback.id, 'Loading Membership Info...', false);
    const config = await getPaidMembershipConfig();
    await editTelegramMessageText({
      chatId,
      messageId,
      parseMode: 'HTML',
      text: !config.memberPaidMode
        ? [
            '✨ <b>KRISH GROUP RANKING PRO — 100% FREE ACCESS</b> ✨',
            '',
            '👑 <b>Bot Owner:</b> <code>0 ⭐</code> — <b>100% Free &amp; Unlimited Forever</b>',
            '🎉 <b>Group Members:</b> <code>0 ⭐</code> — <b>100% Free &amp; Unlimited</b>',
            '',
            '• All 775+ commands, AI Chat, PIC WORK Studio, Tag All, Challenges, Games, Analytics, Video, Links &amp; Smart Tools are open for everyone!',
          ].join('\n')
        : [
            '✨ <b>KRISH GROUP RANKING PRO — MEMBERSHIP PLANS</b> ✨',
            '',
            '👑 <b>Bot Owner:</b> <code>0 ⭐</code> — <b>100% Free &amp; Unlimited Forever</b>',
            '',
            '<b>1. ⭐ Monthly Member Plan:</b>',
            `• <b>Price:</b> <code>${config.monthlyStars} ⭐</code> (XTR) / ${config.monthlyDays} days`,
            '• <b>Unlocks:</b> All Bot Features, AI Chat, PIC WORK Studio, Tag All, Challenges, Games, Analytics, Links &amp; Tools.',
            '',
            '<b>2. 💎 Yearly Member Plan:</b>',
            `• <b>Price:</b> <code>${config.yearlyStars} ⭐</code> (XTR) / ${config.yearlyDays} days`,
            '• <b>Unlocks:</b> All Paid Features + Clone Bot Support + Priority Ranking Sync.',
            '',
            'Tap a button below to pay directly via Telegram Stars (XTR):',
          ].join('\n'),
      replyMarkup: {
        inline_keyboard: !config.memberPaidMode
          ? [[{ text: '« Back to Start', callback_data: 'start_view' }]]
          : [
              [
                { text: `⭐ Subscribe Monthly (${config.monthlyStars} ⭐)`, callback_data: 'pay:monthly' },
                { text: `💎 Subscribe Yearly (${config.yearlyStars} ⭐)`, callback_data: 'pay:yearly' },
              ],
              [{ text: '« Back to Start', callback_data: 'start_view' }],
            ],
      },
    });
    return { handled: true, reason: 'sub_plans_viewed' };
  }

  if (data === 'sub_mine' || data === 'sub_history') {
    await answerTelegramCallbackQuery(callback.id, 'Loading Membership Status...', false);
    const access = await checkMemberPaidAccess({
      userId: callback.from.id,
      username: callback.from.username,
    });
    await editTelegramMessageText({
      chatId,
      messageId,
      parseMode: 'HTML',
      text: [
        '💎 <b>Your Membership Status</b>',
        '',
        `• Telegram User ID: <code>${callback.from.id}</code>`,
        `• Current Tier: <b>${escapeHtml(access.vipTier)}</b>`,
        access.isOwner
          ? '• Validity: <b>👑 Owner Lifetime Free (Unlimited)</b>'
          : !access.config.memberPaidMode
          ? '• Validity: <b>🎉 Free Unlimited Access (0 ⭐ for Members)</b>'
          : access.accessMode === 'paid_member'
          ? `• Valid Until: <b>${access.expiresAt ? access.expiresAt.toUTCString() : 'Active'}</b>`
          : '• Status: <b>🔒 Payment Required for Full Features</b>',
      ].join('\n'),
      replyMarkup: {
        inline_keyboard: [
          [{ text: access.config.memberPaidMode ? '✨ View Paid Plans' : '✨ View Free Access Info', callback_data: 'sub_plans' }],
          [{ text: '« Back to Start', callback_data: 'start_view' }],
        ],
      },
    });
    return { handled: true, reason: 'sub_mine_viewed' };
  }

  if (data === 'start_view') {
    await answerTelegramCallbackQuery(callback.id, 'Returning to Start Menu...', false);
    const isGroup = callback.message?.chat.type === 'group' || callback.message?.chat.type === 'supergroup';
    const personalized = await buildPersonalizedStartPayload({
      user: callback.from,
      chatId,
      isGroup,
    });
    await editTelegramMessageText({
      chatId,
      messageId,
      parseMode: 'HTML',
      text: personalized.caption,
      replyMarkup: personalized.replyMarkup,
    });
    return { handled: true, reason: 'start_callback_viewed' };
  }

  return { handled: false, reason: 'unknown_promo_callback' };
}
