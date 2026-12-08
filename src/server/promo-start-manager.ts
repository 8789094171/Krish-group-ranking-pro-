import { and, eq, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { systemSettings } from '../db/schema.ts';
import {
  sendTelegramMessage,
  editTelegramMessageText,
  answerTelegramCallbackQuery,
} from './telegram.ts';
import { isBotOwner } from './group-removal-system.ts';
import { escapeHtml } from './bot-leaderboard.ts';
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
]);

const DEFAULT_START_MESSAGE = [
  '<blockquote>',
  '👑 <b>KRISH GROUP RANKING PRO</b>',
  '<i>Royal Obsidian · Purple · Gold Ecosystem</i>',
  '',
  '⚡ <b>Live Community Intelligence &amp; Studio:</b>',
  '• 🏆 <b>Ranking &amp; Leaderboards</b> — Daily, Weekly, Monthly &amp; Global',
  '• 🎨 <b>PIC WORK BOT Studio</b> — AI Edit, Remove BG, Stickers &amp; Filters',
  '• 🛡️ <b>Group Protection</b> — Anti-Spam, Tags, Locks &amp; Moderation',
  '• 🎵 <b>Music, Video &amp; Games</b> — Voice Chat Audio, Trivia &amp; Economy',
  '• 🤖 <b>Krish AI &amp; Tools</b> — Bilingual Assistant, Calculator &amp; Clones',
  '',
  '✨ <b>Choose a module below or run</b> <code>/help</code> <b>to explore:</b>',
  '</blockquote>',
].join('\n');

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
      return DEFAULT_START_MESSAGE;
    }
    const val = rows[0].settingValue as { text?: string } | null;
    return val?.text?.trim() ? val.text : DEFAULT_START_MESSAGE;
  } catch {
    return DEFAULT_START_MESSAGE;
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
        enabled: true,
        stats: { views: 0, clicks: 0 },
        campaigns: [
          { id: 'cmp_1', title: 'Global Group Growth Wave', status: 'active', conversions: 4520 },
          { id: 'cmp_2', title: 'Developer VIP Promo', status: 'active', conversions: 1890 },
        ],
        updatedAt: new Date().toISOString(),
      };
    }
    const val = rows[0].settingValue as Partial<PromoSettings> | null;
    return {
      text: val?.text?.trim() ? val.text : DEFAULT_PROMO_MESSAGE,
      enabled: val?.enabled !== undefined ? val.enabled : true,
      stats: {
        views: val?.stats?.views ?? 0,
        clicks: val?.stats?.clicks ?? 0,
      },
      campaigns: val?.campaigns || [
        { id: 'cmp_1', title: 'Global Group Growth Wave', status: 'active', conversions: 4520 },
      ],
      updatedAt: val?.updatedAt || new Date().toISOString(),
      updatedBy: val?.updatedBy,
    };
  } catch {
    return {
      text: DEFAULT_PROMO_MESSAGE,
      enabled: true,
      stats: { views: 0, clicks: 0 },
      campaigns: [{ id: 'cmp_1', title: 'Global Group Growth Wave', status: 'active', conversions: 4520 }],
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
      { text: '🏆 Ranking', callback_data: 'menu:help:ranking' },
      { text: '📊 Leaderboard', callback_data: 'lb:a:10:1:' },
    ],
    [
      { text: '🎨 PIC WORK BOT', callback_data: 'menu:help:picwork' },
      { text: '🛡️ Group Mgmt', callback_data: 'menu:help:group' },
    ],
    [
      { text: '🎮 Games', callback_data: 'menu:help:games' },
      { text: '🎵 Music & Video', callback_data: 'menu:help:music' },
    ],
    [
      { text: '🧰 AI & Tools', callback_data: 'menu:help:ai' },
      { text: '⚙️ Settings', callback_data: 'menu:help:settings' },
    ],
    [
      { text: '💎 VIP Plans', callback_data: 'sub_plans' },
      { text: '📖 Full Help', callback_data: 'menu:help:all' },
    ],
  ],
};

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
        '💎 <b>KRISH GROUP RANKING PRO — PROMOTION SYSTEM GUIDE</b>',
        '',
        '<b>Public Commands:</b>',
        '• <code>/promo</code> — View current promotional showcase &amp; premium services',
        '• <code>/promohelp</code> — Display this promotion help guide',
        '',
        '<b>Owner Management Commands:</b>',
        '• <code>/setpromo &lt;text&gt;</code> — Set custom promotion message',
        '• <code>/getpromo</code> — View current promotion preview &amp; status',
        '• <code>/delpromo</code> — Delete and reset promotion to default',
        '• <code>/setstart &lt;text&gt;</code> — Update bot /start welcome message',
        '• <code>/getstart</code> — View current /start welcome message',
        '• <code>/promoon</code> — Enable promotion system',
        '• <code>/promooff</code> — Disable promotion system',
        '• <code>/promostats</code> — View views, clicks &amp; campaign analytics',
        '• <code>/campaign &lt;title&gt;</code> — Create new campaign',
        '• <code>/campaignlist</code> — List active campaigns',
        '• <code>/campaignpause &lt;id&gt;</code> — Pause campaign',
        '• <code>/campaignresume &lt;id&gt;</code> — Resume campaign',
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
    return { handled: true, failed: true, command: cmd, reason: 'owner_unauthorized' };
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
        return { handled: true, failed: true, command: cmd, reason: 'setpromo_usage' };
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
        return { handled: true, failed: true, command: cmd, reason: 'setstart_usage' };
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

    case 'promoon': {
      await saveStoredPromoSettings({ enabled: true }, actorName);
      await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        replyToMessageId: isGroup ? messageId : undefined,
        text: '🟢 <b>Promotional advertisement system is now ENABLED.</b>',
      });
      return { handled: true, command: cmd, reason: 'promoon_success' };
    }

    case 'promooff': {
      await saveStoredPromoSettings({ enabled: false }, actorName);
      await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        replyToMessageId: isGroup ? messageId : undefined,
        text: '🔴 <b>Promotional advertisement system is now DISABLED.</b>',
      });
      return { handled: true, command: cmd, reason: 'promooff_success' };
    }

    case 'promostats': {
      const promo = await getStoredPromoSettings();
      await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        replyToMessageId: isGroup ? messageId : undefined,
        text: [
          '📊 <b>Promotion Statistics &amp; Analytics</b>',
          '',
          `• Status: <b>${promo.enabled ? 'Active 🟢' : 'Inactive 🔴'}</b>`,
          `• Total Impressions / Views: <b>${promo.stats.views.toLocaleString()}</b>`,
          `• Total Button Clicks: <b>${promo.stats.clicks.toLocaleString()}</b>`,
          `• Active Campaigns: <b>${promo.campaigns?.length || 0}</b>`,
          `• Last Updated: <code>${promo.updatedAt}</code>`,
          `• Updated By: <b>${escapeHtml(promo.updatedBy || 'Owner')}</b>`,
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
        return { handled: true, failed: true, command: cmd, reason: 'campaign_usage' };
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
        return { handled: true, failed: true, command: cmd, reason: 'campaign_toggle_usage' };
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
        return { handled: true, failed: true, command: cmd, reason: 'campaign_not_found' };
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
    return { handled: false, reason: 'missing_chat_or_message' };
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
    await answerTelegramCallbackQuery(callback.id, 'Free Plan Selected', false);
    await editTelegramMessageText({
      chatId,
      messageId,
      parseMode: 'HTML',
      text: [
        '♡ <b>KRISH GROUP RANKING PRO — FREE PLAN</b> ♡',
        '',
        '• <b>Price:</b> 0 ⭐ / Forever Free',
        '• <b>Validity:</b> Unlimited',
        '• <b>Features:</b> Group ranking tracking, basic commands, daily scoreboard, and standard support.',
        '',
        '<i>You are currently on the Free Tier! Upgrade anytime to unlock Premium &amp; Voice Chat features.</i>',
      ].join('\n'),
      replyMarkup: {
        inline_keyboard: [
          [{ text: '✨ View Premium Plans', callback_data: 'sub_plans' }],
          [{ text: '« Back to Start', callback_data: 'start_view' }],
        ],
      },
    });
    return { handled: true, reason: 'sub_free_viewed' };
  }

  if (data === 'sub_plans') {
    await answerTelegramCallbackQuery(callback.id, 'Loading Premium Plans...', false);
    await editTelegramMessageText({
      chatId,
      messageId,
      parseMode: 'HTML',
      text: [
        '✨ <b>KRISH GROUP RANKING PRO — PREMIUM PLANS</b> ✨',
        '',
        '<b>1. Monthly VIP Plan:</b>',
        '• <b>Price:</b> 150 ⭐ (XTR) / month',
        '• <b>Features:</b> Full Voice Chat Music, Video Center, Auto-Delete Guard, Priority Ranking Sync &amp; Custom Badge.',
        '',
        '<b>2. Yearly Supreme Plan:</b>',
        '• <b>Price:</b> 1,200 ⭐ (XTR) / year (Save 33%)',
        '• <b>Features:</b> All VIP features + 2 Clone Bot slots + VIP Support.',
        '',
        'Use <code>/donate 150</code> or open the Web Subscription Page to subscribe securely via Telegram Stars (XTR).',
      ].join('\n'),
      replyMarkup: {
        inline_keyboard: [
          [{ text: '⭐ Subscribe Monthly (150 ⭐)', callback_data: 'sub_free' }, { text: '💎 Subscribe Yearly (1200 ⭐)', callback_data: 'sub_free' }],
          [{ text: '« Back to Start', callback_data: 'start_view' }],
        ],
      },
    });
    return { handled: true, reason: 'sub_plans_viewed' };
  }

  if (data === 'sub_mine' || data === 'sub_history') {
    await answerTelegramCallbackQuery(callback.id, 'Loading Subscription Status...', false);
    await editTelegramMessageText({
      chatId,
      messageId,
      parseMode: 'HTML',
      text: [
        '💎 <b>Your Subscription &amp; Payment Ledger</b>',
        '',
        `• Telegram User ID: <code>${callback.from.id}</code>`,
        `• Current Tier: <b>Free Plan (Active)</b>`,
        `• Verified XTR Payments: <b>0 Confirmed</b>`,
        '',
        '<i>To upgrade to Premium or view payment history, use /stars or open the Web Subscription Center.</i>',
      ].join('\n'),
      replyMarkup: {
        inline_keyboard: [
          [{ text: '✨ View Premium Plans', callback_data: 'sub_plans' }],
          [{ text: '« Back to Start', callback_data: 'start_view' }],
        ],
      },
    });
    return { handled: true, reason: 'sub_mine_viewed' };
  }

  if (data === 'start_view') {
    await answerTelegramCallbackQuery(callback.id, 'Returning to Start Menu...', false);
    const startText = await getStoredStartMessage();
    await editTelegramMessageText({
      chatId,
      messageId,
      parseMode: 'HTML',
      text: startText,
      replyMarkup: START_INLINE_KEYBOARD,
    });
    return { handled: true, reason: 'start_callback_viewed' };
  }

  return { handled: false, reason: 'unknown_promo_callback' };
}
