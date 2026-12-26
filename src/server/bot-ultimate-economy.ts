import crypto from 'crypto';
import { and, desc, eq, gte, or, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  activityEvents,
  groupUserStats,
  groups,
  telegramUsers,
  tgCoupons,
  tgEconomyTransactions,
  tgGroupSocial,
  tgSeasons,
  tgUserProfiles,
  userGifts,
} from '../db/schema.ts';
import { writeAuditLog } from '../db/users.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import type { BroadcastCommandMessage, TelegramCallbackQuery } from './broadcast-commands.ts';
import { isAuthorizedTelegramAdmin } from './broadcast.ts';
import { isBotOwner } from './group-removal-system.ts';
import { isMemberUnlimited } from './member-access-control.ts';
import {
  answerTelegramCallbackQuery,
  editTelegramMessageText,
  getVerifiedBotInfo,
  isPermanentTelegramSendError,
  sendTelegramMessage,
} from './telegram.ts';
import {
  computeLiveLevelProgress,
  executeAtomicTransfer,
  executeAtomicWalletChange,
  formatTransactionCompletedCard,
  formatWalletProfileCard,
  getLiveWalletSnapshot,
} from './economy-ledger-engine.ts';

// ============================================================
// PREMIUM BLACK & GOLD DESIGN SYSTEM HELPERS
// ============================================================

export function goldHeader(moduleTitle: string, subtitle?: string): string {
  const lines = [
    '╭━━━━━━━━━━━━━━━━━━━━╮',
    '👑 <b>KRISH GROUP RANKING PRO</b>',
    `✦ <b>${escapeHtml(moduleTitle)}</b>`,
    '╰━━━━━━━━━━━━━━━━━━━━╯',
  ];
  if (subtitle) lines.push(`<i>${escapeHtml(subtitle)}</i>`);
  return lines.join('\n');
}

export function calcLevelFromXp(xp: number): { level: number; currentXp: number; nextLevelXp: number; progressBar: string } {
  const safeXp = Math.max(0, Math.floor(xp));
  const level = Math.floor(Math.sqrt(safeXp / 50)) + 1;
  const curBase = (level - 1) * (level - 1) * 50;
  const nextBase = level * level * 50;
  const intoLevel = safeXp - curBase;
  const span = Math.max(1, nextBase - curBase);
  const pct = Math.min(10, Math.max(0, Math.round((intoLevel / span) * 10)));
  const progressBar = '🟨'.repeat(pct) + '⬛'.repeat(10 - pct);
  return { level, currentXp: safeXp, nextLevelXp: nextBase, progressBar };
}

export function formatUserLabel(u?: {
  id?: number | string;
  first_name?: string;
  firstName?: string;
  last_name?: string | null;
  lastName?: string | null;
  username?: string | null;
}): string {
  if (!u) return 'Member';
  const fn = (u.first_name ?? u.firstName ?? '').trim();
  const ln = (u.last_name ?? u.lastName ?? '').trim();
  const full = `${fn} ${ln}`.trim();
  if (full) return full;
  if (u.username) return `@${u.username}`;
  return `User ${u.id ?? ''}`.trim();
}

export async function ensureTgUserProfile(user: {
  id: number | string;
  first_name?: string;
  last_name?: string;
  username?: string;
}): Promise<typeof tgUserProfiles.$inferSelect> {
  const tgId = String(user.id);
  const now = new Date();
  const hasExplicitFirst = Boolean(user.first_name && user.first_name.trim().length > 0);
  const firstName = (hasExplicitFirst ? user.first_name!.trim() : 'Player').slice(0, 100);
  const lastName = user.last_name ? user.last_name.slice(0, 100) : null;
  const username = user.username ? user.username.replace(/^@/, '').slice(0, 64) : null;

  await db
    .insert(tgUserProfiles)
    .values({
      telegramUserId: tgId,
      firstName,
      lastName,
      username,
      coins: 1000000,
      xp: 0,
      level: 1,
      badgesJson: ['✨ Member'],
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: tgUserProfiles.telegramUserId,
      set: {
        firstName: hasExplicitFirst ? firstName : sql`${tgUserProfiles.firstName}`,
        lastName: user.last_name !== undefined ? lastName : sql`${tgUserProfiles.lastName}`,
        username: user.username !== undefined ? username : sql`${tgUserProfiles.username}`,
        updatedAt: now,
      },
    });

  const [row] = await db
    .select()
    .from(tgUserProfiles)
    .where(eq(tgUserProfiles.telegramUserId, tgId))
    .limit(1);
  return row;
}

/**
 * Atomic, idempotent coin + XP credit/debit used by Economy, Rewards, and all 20 Playable Games.
 * Backed by the permanent double-entry `wallet_ledger_entries` engine (SELECT ... FOR UPDATE).
 */
export async function awardUserCoinsAndXp(params: {
  user: { id: number | string; first_name?: string; last_name?: string; username?: string };
  coinsDelta: number;
  xpDelta: number;
  txType: string;
  description: string;
  txKey?: string;
  fromTelegramId?: string | null;
}): Promise<{
  ok: boolean;
  duplicate?: boolean;
  errorMessage?: string;
  previousBalance?: number;
  newBalance?: number;
  txId?: number;
  leveledUp?: boolean;
  newLevel?: number;
  levelUpBonusCoins?: number;
  profile: typeof tgUserProfiles.$inferSelect;
}> {
  const res = await executeAtomicWalletChange({
    user: params.user,
    coinsDelta: params.coinsDelta,
    xpDelta: params.xpDelta,
    txType: params.txType,
    description: params.description,
    txKey: params.txKey,
    fromTelegramId: params.fromTelegramId ?? null,
    command: params.txType,
    allowZeroCoinTx: params.coinsDelta === 0,
  });

  const profile = res.profile ?? (await ensureTgUserProfile(params.user));
  return {
    ok: res.ok,
    duplicate: res.duplicate,
    errorMessage: res.errorMessage,
    previousBalance: res.previousBalance,
    newBalance: res.newBalance,
    txId: res.txId,
    leveledUp: res.leveledUp,
    newLevel: res.newLevel,
    levelUpBonusCoins: res.levelUpBonusCoins,
    profile,
  };
}

// ============================================================
// SHOP CATALOG (REAL VIRTUAL ITEMS — NO REAL-MONEY GAMBLING)
// ============================================================

export interface ShopItemSpec {
  key: string;
  name: string;
  emoji: string;
  price: number;
  sellPrice: number;
  description: string;
  grantsBadge?: string;
  grantsVipDays?: number;
}

export const SHOP_CATALOG: readonly ShopItemSpec[] = [
  { key: 'gold_crown', name: 'Gold Crown', emoji: '👑', price: 500, sellPrice: 300, description: 'Royal Black & Gold profile crown', grantsBadge: '👑 Crown Holder' },
  { key: 'diamond_ring', name: 'Diamond Ring', emoji: '💍', price: 750, sellPrice: 450, description: 'Luxury diamond ring collectible', grantsBadge: '💍 Diamond Elite' },
  { key: 'lucky_charm', name: 'Lucky Charm', emoji: '🍀', price: 300, sellPrice: 180, description: 'Boosts fun profile prestige', grantsBadge: '🍀 Lucky Star' },
  { key: 'obsidian_shield', name: 'Obsidian Shield', emoji: '🛡️', price: 450, sellPrice: 270, description: 'Guardian shield for your inventory', grantsBadge: '🛡️ Obsidian Guard' },
  { key: 'royal_trophy', name: 'Royal Trophy', emoji: '🏆', price: 1200, sellPrice: 750, description: 'Prestigious championship trophy', grantsBadge: '🏆 Trophy Collector' },
  { key: 'vip_pass_7d', name: 'VIP Gold Pass (7d)', emoji: '🌟', price: 1500, sellPrice: 0, description: 'Unlocks 7 days of VIP Gold status & 2x Daily Bonus', grantsBadge: '🌟 VIP Gold', grantsVipDays: 7 },
];

// ============================================================
// FUN & SOCIAL CURATED BANKS
// ============================================================

const TRUTHS = [
  'What is the funniest thing you have ever sent to the wrong Telegram group?',
  'Who in this group would you trust to survive a zombie apocalypse with?',
  'What is a secret talent you have that nobody here knows about?',
  'What was the last message you typed and then deleted before sending?',
  'If you could swap lives with anyone in this chat for 24 hours, who would it be?',
  'What is the longest streak you have gone without checking your phone?',
  'What is one habit you want to improve this month?',
  'Which member of this group always makes you laugh the most?',
  'What is the boldest goal on your bucket list right now?',
  'Have you ever pretended to be offline to avoid replying to someone?',
];

const DARES = [
  'Send a voice note or message praising the person who messaged right before you!',
  'Change your /nickname using this bot to something funny for the next 10 minutes!',
  'Type a 1-sentence motivational quote in ALL CAPS right now.',
  'Challenge someone in this group to a /tictactoe or /connect4 match right now!',
  'Give /rep to the most helpful member in this group!',
  'Drop your favorite emoji combo that describes your mood today.',
  'Start a /wordchain or /quiz round and beat everyone in this chat!',
  'Write a 2-line poem about this Telegram group!',
];

const ROASTS = [
  '{target}, your Wi-Fi signal has stronger commitment than your alarm clock! ⚡',
  '{target}, even a 404 page shows up faster than you reply to messages! 📶',
  '{target}, you bring so much suspense to this chat — everyone wonders if you are typing a novel or just "ok"! 💬',
  '{target}, your battery percentage is permanently living on the edge at 4%! 🔋',
  '{target}, you are proof that Ctrl+Z should exist in real life! 😄',
  '{target}, even a sloth checks its watch waiting for your next move! 🦥',
];

const JOKES = [
  'Why do programmers prefer dark mode? Because light attracts bugs! 🐛',
  'Why did the database administrator leave their partner? They had a one-to-many relationship! 💾',
  'What do you call 8 hobbits? A hobbyte! 💻',
  'Why was the JavaScript developer sad? Because they did not Node how to Express themselves! 😂',
  'Why do Telegram bots never get tired? They always stay on their webhook! 🤖',
  'Parallel lines have so much in common — it is a shame they will never meet! 📐',
  'I told my computer I needed a break, and now it will not stop sending me Kit-Kat ads! 🍫',
];

const FACTS = [
  'Octopuses have three hearts, nine brains, and blue blood! 🐙',
  'Honey found in ancient Egyptian tombs over 3,000 years old is still perfectly edible! 🍯',
  'A single bolt of lightning contains enough energy to toast over 100,000 slices of bread! ⚡',
  'Bananas are botanically classified as berries, while strawberries are not! 🍌',
  'Venus rotates so slowly that a single day on Venus is longer than a full Venusian year! 🪐',
  'Sharks existed on Earth before trees — over 400 million years ago! 🦈',
  'The Eiffel Tower grows up to 15 centimeters taller during hot summer days due to thermal expansion! 🗼',
];

const COMPLIMENTS = [
  '{target}, your positive energy makes this entire group way better! ✨',
  '{target}, you have top-tier vibes and sharp instincts — keep shining! 🌟',
  '{target}, people genuinely smile when your name pops up in the chat! 👑',
  '{target}, your creativity and kindness are truly rare gems! 💎',
  '{target}, you bring championship energy wherever you go! 🏆',
];

const FORTUNES = [
  '🔮 A surprise win is heading your way — try your luck in a group game today!',
  '🌟 Consistency beats luck: keep your /dailybonus streak alive for golden rewards!',
  '💎 An unexpected friendship in this group will bring great conversations this week.',
  '⚡ Bold ideas pay off soon — take the initiative on something you postponed.',
  '🏆 Your leaderboard rank is destined to climb higher than you expect!',
  '🍀 Good fortune follows generosity — share /rep or /pay with a friend today.',
];

const MEME_CAPTIONS = [
  '😂 <b>Group Chat Reality Check</b>\n\nMe: "I will sleep early tonight."\nAlso me at 3:14 AM playing /mines and /2048 in this group: 👁️👄👁️',
  '😂 <b>Admin Life</b>\n\nGroup Member: "Where are the rules?"\nAdmin who pinned /rules 12 times: 🗿',
  '😂 <b>Leaderboard Grind</b>\n\n"I am not competitive."\n*Loses #1 rank by 2 points*\n*Types 47 messages in 3 minutes* 🔥',
  '😂 <b>Developer Mood</b>\n\nCode works on the first try → Immediately suspicious and checks logs twice. 🧐',
  '😂 <b>AFK Classic</b>\n\nSets /afk "Studying"\nReplies 12 seconds later when someone starts a /giveaway. 🎁',
];

function deterministicShipScore(idA: string, idB: string): number {
  const sorted = [idA, idB].sort().join(':');
  const hash = crypto.createHash('sha256').update(sorted).digest();
  return (hash[0] * 256 + hash[1]) % 101;
}

function shipMeter(score: number): string {
  const filled = Math.round(score / 10);
  const bar = '❤️'.repeat(Math.min(5, Math.ceil(filled / 2))) + '🖤'.repeat(Math.max(0, 5 - Math.ceil(filled / 2)));
  const verdict =
    score >= 90 ? 'Soulmates Forever! 💍✨'
    : score >= 75 ? 'Golden Power Couple! 👑💛'
    : score >= 55 ? 'Strong Spark! 🔥'
    : score >= 35 ? 'Cute Potential! 🌸'
    : 'Better as Chaotic Besties! 😂';
  return `${bar} <b>${score}%</b> — <i>${verdict}</i>`;
}

function getUtcDateStr(d = new Date()): string {
  return d.toISOString().slice(0, 10);
}

function getUtcWeekKey(d = new Date()): string {
  const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dayNum = target.getUTCDay() || 7;
  target.setUTCDate(target.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(target.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((target.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${target.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

// ============================================================
// EXPORTED COMMAND SET
// ============================================================

export const ULTIMATE_ECONOMY_COMMAND_NAMES = new Set([
  // Ranking Extras (7)
  'alltime',
  'rankcompare',
  'rankrewards',
  'halloffame',
  'seasonstart',
  'seasonend',
  'streaktop',
  // User Profile Extras (10 — balance handled by unified bot-economy-combat)
  'inventory',
  'claim',
  'wallet',
  'rep',
  'karma',
  'aboutme',
  'nickname',
  'birthday',
  'birthdays',
  // Economy & Rewards (17)
  'pay',
  'transfer',
  'shop',
  'buy',
  'sell',
  'work',
  'beg',
  'richlist',
  'coinflip',
  'dailybonus',
  'weeklybonus',
  'rewardhistory',
  'coupon',
  'redeem',
  'premium',
  'vip',
  'viplist',
  // Fun & Social (16)
  'truth',
  'dare',
  'love',
  'ship',
  'roast',
  'joke',
  'fact',
  'meme',
  'compliment',
  'fortune',
  'friend',
  'friendlist',
  'addfriend',
  'removefriend',
  'couple',
  'shipleaderboard',
  // Monthly User Growth & Referrals (14)
  'monthlyusers',
  'dailyusers',
  'weeklyusers',
  'activeusers',
  'newusers',
  'returningusers',
  'inactiveusers',
  'usergrowth',
  'engagement',
  'activitychart',
  'referral',
  'myreferral',
  'topreferrals',
  'sharebot',
]);

// ============================================================
// HELPER: RENDER SHOP VIEW
// ============================================================

function buildShopView(coins: number): {
  text: string;
  replyMarkup: { inline_keyboard: Array<Array<{ text: string; callback_data: string }>> };
} {
  const lines = [
    goldHeader('ROYAL GOLD SHOP', 'Spend virtual coins on badges, collectibles & VIP passes'),
    '',
    `💰 <b>Your Balance:</b> <code>${coins.toLocaleString()}</code> coins`,
    '',
  ];
  for (const item of SHOP_CATALOG) {
    lines.push(
      `${item.emoji} <b>${escapeHtml(item.name)}</b> — <code>${item.price.toLocaleString()}</code> coins\n   <i>${escapeHtml(item.description)}</i> (<code>/buy ${item.key}</code>)`
    );
  }
  lines.push('', '<i>Use buttons below to buy instantly or <code>/sell &lt;item_key&gt;</code> to sell back.</i>');

  const keyboard: Array<Array<{ text: string; callback_data: string }>> = [];
  for (let i = 0; i < SHOP_CATALOG.length; i += 2) {
    const row = SHOP_CATALOG.slice(i, i + 2).map((item) => ({
      text: `${item.emoji} Buy ${item.name.split(' ')[0]} (${item.price})`,
      callback_data: `ue:buy:${item.key}`,
    }));
    keyboard.push(row);
  }
  keyboard.push([
    { text: '🎒 My Inventory', callback_data: 'ue:inv' },
    { text: '💰 My Wallet', callback_data: 'ue:bal' },
  ]);

  return { text: lines.join('\n'), replyMarkup: { inline_keyboard: keyboard } };
}

// ============================================================
// MAIN COMMAND HANDLER
// ============================================================

export async function handleUltimateEconomyCommand(params: {
  updateId: number;
  command: string;
  rawArgsText: string;
  args: string[];
  message: BroadcastCommandMessage;
  ensureGroupRegistered: (chatId: string) => Promise<typeof groups.$inferSelect | null>;
}): Promise<{
  handled: boolean;
  failed?: boolean;
  reason: string;
  command: string;
  replyMessageId?: number;
}> {
  const cmd = params.command.toLowerCase();
  const chat = params.message.chat;
  const chatId = String(chat.id);
  const isGroup = chat.type === 'group' || chat.type === 'supergroup';
  const from = params.message.from;
  if (!from) {
    return { handled: false, reason: 'missing_sender', command: cmd };
  }

  const profile = await ensureTgUserProfile(from);
  const userId = String(from.id);
  const userLabel = profile.nickname || formatUserLabel(from);
  const replyTarget = params.message.reply_to_message?.from;
  let replyText = '';
  let replyMarkup:
    | { inline_keyboard: Array<Array<{ text: string; callback_data?: string; url?: string }>> }
    | undefined;

  try {
    switch (cmd) {
      // ============================================================
      // RANKING EXTRAS
      // ============================================================
      case 'alltime': {
        const top = await db
          .select()
          .from(groups)
          .where(eq(groups.isActive, true))
          .orderBy(desc(groups.allTimeScore), desc(groups.memberCount))
          .limit(15);
        const lines = [goldHeader('ALL-TIME GLOBAL HALL OF RANKINGS'), ''];
        if (top.length === 0) {
          lines.push('<i>No verified active groups ranked yet.</i>');
        } else {
          const medals = ['🥇', '🥈', '🥉'];
          top.forEach((g, idx) => {
            lines.push(
              `${medals[idx] || `<b>#${idx + 1}</b>`} <b>${escapeHtml(g.title)}</b> — <code>${Number(g.allTimeScore).toFixed(1)}</code> pts · 👥 ${g.memberCount.toLocaleString()}`
            );
          });
        }
        replyText = lines.join('\n');
        replyMarkup = {
          inline_keyboard: [[{ text: '🏆 Hall of Fame', callback_data: 'ue:hof' }, { text: '🔥 Streak Top', callback_data: 'ue:streaktop' }]],
        };
        break;
      }

      case 'rankcompare': {
        if (!replyTarget && params.args.length === 0) {
          replyText = `${goldHeader('RANK COMPARE')}\n\nReply to another member with <code>/rankcompare</code> or pass two group IDs/names: <code>/rankcompare @group1 @group2</code>.`;
          break;
        }
        if (replyTarget && !replyTarget.is_bot) {
          const targetProf = await ensureTgUserProfile(replyTarget);
          const [myStats] = await db
            .select({
              pts: sql<number>`coalesce(sum(${groupUserStats.rankingPoints}), 0)::int`,
              gpts: sql<number>`coalesce(sum(${groupUserStats.gamePoints}), 0)::int`,
              wins: sql<number>`coalesce(sum(${groupUserStats.gamesWon}), 0)::int`,
            })
            .from(groupUserStats)
            .where(eq(groupUserStats.telegramUserId, userId));
          const [tStats] = await db
            .select({
              pts: sql<number>`coalesce(sum(${groupUserStats.rankingPoints}), 0)::int`,
              gpts: sql<number>`coalesce(sum(${groupUserStats.gamePoints}), 0)::int`,
              wins: sql<number>`coalesce(sum(${groupUserStats.gamesWon}), 0)::int`,
            })
            .from(groupUserStats)
            .where(eq(groupUserStats.telegramUserId, String(replyTarget.id)));

          const myTotal = (myStats?.pts ?? 0) + (myStats?.gpts ?? 0) + profile.xp;
          const tTotal = (tStats?.pts ?? 0) + (tStats?.gpts ?? 0) + targetProf.xp;
          const leader = myTotal >= tTotal ? userLabel : formatUserLabel(replyTarget);

          replyText = [
            goldHeader('HEAD-TO-HEAD RANK COMPARISON'),
            '',
            `👤 <b>${escapeHtml(userLabel)}</b>`,
            `   • Level <b>${profile.level}</b> (${profile.xp} XP) · 💰 ${profile.coins.toLocaleString()} coins`,
            `   • Rank Pts: <code>${myStats?.pts ?? 0}</code> · Game Pts: <code>${myStats?.gpts ?? 0}</code> · Wins: <b>${myStats?.wins ?? 0}</b>`,
            '',
            `🆚 <b>${escapeHtml(formatUserLabel(replyTarget))}</b>`,
            `   • Level <b>${targetProf.level}</b> (${targetProf.xp} XP) · 💰 ${targetProf.coins.toLocaleString()} coins`,
            `   • Rank Pts: <code>${tStats?.pts ?? 0}</code> · Game Pts: <code>${tStats?.gpts ?? 0}</code> · Wins: <b>${tStats?.wins ?? 0}</b>`,
            '',
            `🏆 <b>Current Leader:</b> <b>${escapeHtml(leader)}</b>`,
          ].join('\n');
        } else {
          const allG = await db
            .select()
            .from(groups)
            .where(eq(groups.isActive, true))
            .orderBy(desc(groups.allTimeScore))
            .limit(25);
          const q1 = (params.args[0] || '').replace(/^@/, '').toLowerCase();
          const q2 = (params.args[1] || '').replace(/^@/, '').toLowerCase();
          const g1 = allG.find((g) => g.telegramChatId === q1 || (g.username || '').toLowerCase() === q1 || g.title.toLowerCase().includes(q1)) || allG[0];
          const g2 = allG.find((g) => g.id !== g1?.id && (g.telegramChatId === q2 || (g.username || '').toLowerCase() === q2 || (q2 && g.title.toLowerCase().includes(q2)))) || allG[1];
          if (!g1 || !g2) {
            replyText = `${goldHeader('RANK COMPARE')}\n\nNeed at least 2 active tracked groups or reply to a user to compare ranks.`;
          } else {
            const diff = Math.abs(Number(g1.allTimeScore) - Number(g2.allTimeScore)).toFixed(1);
            const winner = Number(g1.allTimeScore) >= Number(g2.allTimeScore) ? g1.title : g2.title;
            replyText = [
              goldHeader('GROUP RANK COMPARISON'),
              '',
              `1️⃣ <b>${escapeHtml(g1.title)}</b> — Rank <b>#${g1.allTimeRank ?? '-'}</b> · <code>${Number(g1.allTimeScore).toFixed(1)}</code> pts · 👥 ${g1.memberCount}`,
              `2️⃣ <b>${escapeHtml(g2.title)}</b> — Rank <b>#${g2.allTimeRank ?? '-'}</b> · <code>${Number(g2.allTimeScore).toFixed(1)}</code> pts · 👥 ${g2.memberCount}`,
              '',
              `👑 <b>Ahead:</b> <b>${escapeHtml(winner)}</b> by <code>${diff}</code> pts`,
            ].join('\n');
          }
        }
        break;
      }

      case 'rankrewards': {
        replyText = [
          goldHeader('RANK & MILESTONE REWARDS'),
          '',
          '🥇 <b>Rank #1 Champion:</b> <code>+1,000</code> Coins · <code>+500</code> XP · 👑 Champion Trophy',
          '🥈 <b>Rank #2 Runner-Up:</b> <code>+600</code> Coins · <code>+300</code> XP · 🥈 Silver Crest',
          '🥉 <b>Rank #3 Podium:</b> <code>+350</code> Coins · <code>+200</code> XP · 🥉 Bronze Crest',
          '🔥 <b>7-Day Daily Streak:</b> <code>+350</code> Bonus Coins &amp; Streak Badge',
          '🎮 <b>Game Victory:</b> <code>+30 to +150</code> Coins &amp; <code>+20 to +75</code> XP per win',
          '🤝 <b>Referral Bonus:</b> <code>+200</code> Coins for both referrer &amp; invited friend',
          '',
          `<i>Your Level: <b>Lv.${profile.level}</b> · Balance: <code>${profile.coins.toLocaleString()}</code> coins</i>`,
        ].join('\n');
        replyMarkup = {
          inline_keyboard: [[{ text: '🎁 Claim Daily', callback_data: 'ue:daily' }, { text: '🛒 Open Shop', callback_data: 'ue:shop' }]],
        };
        break;
      }

      case 'halloffame': {
        const pastSeasons = await db.select().from(tgSeasons).orderBy(desc(tgSeasons.seasonNumber)).limit(5);
        const topGroups = await db
          .select()
          .from(groups)
          .where(eq(groups.isActive, true))
          .orderBy(desc(groups.allTimeScore))
          .limit(5);
        const topUsers = await db
          .select()
          .from(tgUserProfiles)
          .orderBy(desc(tgUserProfiles.xp), desc(tgUserProfiles.coins))
          .limit(5);

        const lines = [goldHeader('HALL OF FAME — ALL-TIME LEGENDS'), '', '🏛️ <b>Top Legendary Groups:</b>'];
        if (topGroups.length === 0) lines.push('<i>No groups recorded yet.</i>');
        topGroups.forEach((g, i) => {
          lines.push(`${i === 0 ? '👑' : `#${i + 1}`} <b>${escapeHtml(g.title)}</b> — <code>${Number(g.allTimeScore).toFixed(1)}</code> pts`);
        });
        lines.push('', '⭐ <b>Top Elite Players:</b>');
        if (topUsers.length === 0) lines.push('<i>No players recorded yet.</i>');
        topUsers.forEach((u, i) => {
          lines.push(`${i === 0 ? '👑' : `#${i + 1}`} <b>${escapeHtml(u.nickname || u.firstName)}</b> — Lv.${u.level} · <code>${u.xp.toLocaleString()}</code> XP`);
        });
        if (pastSeasons.length > 0) {
          lines.push('', '📜 <b>Season Champions:</b>');
          for (const s of pastSeasons) {
            const champ = Array.isArray(s.hallOfFameJson) ? s.hallOfFameJson[0] : null;
            lines.push(`• <b>Season #${s.seasonNumber} (${escapeHtml(s.title)})</b> [${s.status.toUpperCase()}]${champ ? ` — 🏆 ${escapeHtml(champ.groupTitle)}` : ''}`);
          }
        }
        replyText = lines.join('\n');
        break;
      }

      case 'seasonstart': {
        const isOwner = await isBotOwner(from.id, from.username);
        const isAdmin = isOwner || (await isAuthorizedTelegramAdmin(from.id, from.username)).authorized;
        if (!isAdmin) {
          replyText = '🚫 <b>Admin Required</b>\nOnly Bot Owner or Platform Administrators can start a new ranking season.';
          break;
        }
        const [latest] = await db.select().from(tgSeasons).orderBy(desc(tgSeasons.seasonNumber)).limit(1);
        const nextNum = (latest?.seasonNumber ?? 0) + 1;
        const seasonTitle = params.rawArgsText.trim() || `Golden Season ${nextNum}`;

        // End any currently active season cleanly
        await db
          .update(tgSeasons)
          .set({ status: 'ended', endedAt: new Date() })
          .where(eq(tgSeasons.status, 'active'));

        const [created] = await db
          .insert(tgSeasons)
          .values({
            seasonNumber: nextNum,
            title: seasonTitle.slice(0, 120),
            status: 'active',
            startedByTelegramId: userId,
          })
          .returning();

        replyText = [
          goldHeader('NEW RANKING SEASON LAUNCHED'),
          '',
          `🏆 <b>Season #${created.seasonNumber}:</b> ${escapeHtml(created.title)}`,
          `👤 <b>Started By:</b> ${escapeHtml(userLabel)}`,
          '✅ Live rankings, games, and XP milestones are now active for this season!',
        ].join('\n');
        break;
      }

      case 'seasonend': {
        const isOwner = await isBotOwner(from.id, from.username);
        const isAdmin = isOwner || (await isAuthorizedTelegramAdmin(from.id, from.username)).authorized;
        if (!isAdmin) {
          replyText = '🚫 <b>Admin Required</b>\nOnly Bot Owner or Platform Administrators can conclude a ranking season.';
          break;
        }
        const [active] = await db
          .select()
          .from(tgSeasons)
          .where(eq(tgSeasons.status, 'active'))
          .orderBy(desc(tgSeasons.seasonNumber))
          .limit(1);

        if (!active) {
          replyText = 'ℹ️ No active custom season is running right now. Start one with <code>/seasonstart &lt;title&gt;</code>.';
          break;
        }

        const top3 = await db
          .select()
          .from(groups)
          .where(eq(groups.isActive, true))
          .orderBy(desc(groups.allTimeScore))
          .limit(3);

        const hof = top3.map((g, i) => ({
          rank: i + 1,
          groupTitle: g.title,
          telegramChatId: g.telegramChatId,
          score: Number(g.allTimeScore),
        }));

        await db
          .update(tgSeasons)
          .set({ status: 'ended', endedAt: new Date(), hallOfFameJson: hof })
          .where(eq(tgSeasons.id, active.id));

        const lines = [
          goldHeader(`SEASON #${active.seasonNumber} CONCLUDED`),
          '',
          `🏁 <b>${escapeHtml(active.title)}</b> has been archived into the <code>/halloffame</code>!`,
          '',
          '🏆 <b>Final Podium:</b>',
          ...(hof.length > 0
            ? hof.map((h) => `${h.rank === 1 ? '🥇' : h.rank === 2 ? '🥈' : '🥉'} <b>${escapeHtml(h.groupTitle)}</b> — <code>${h.score.toFixed(1)}</code> pts`)
            : ['<i>No ranked groups recorded.</i>']),
        ];
        replyText = lines.join('\n');
        break;
      }

      case 'streaktop': {
        const leaders = await db
          .select()
          .from(tgUserProfiles)
          .orderBy(desc(tgUserProfiles.streakDays), desc(tgUserProfiles.bestStreak))
          .limit(15);
        const lines = [goldHeader('TOP DAILY STREAK CHAMPIONS'), ''];
        if (leaders.length === 0) {
          lines.push('<i>No daily streaks recorded yet. Run <code>/dailybonus</code> to start yours!</i>');
        } else {
          leaders.forEach((u, idx) => {
            lines.push(
              `${idx === 0 ? '🔥' : idx === 1 ? '⚡' : idx === 2 ? '✨' : `<b>#${idx + 1}</b>`} <b>${escapeHtml(u.nickname || u.firstName)}</b> — <b>${u.streakDays}d</b> streak (Best: ${u.bestStreak}d)`
            );
          });
        }
        replyText = lines.join('\n');
        break;
      }

      // ============================================================
      // USER PROFILE EXTRAS
      // ============================================================
      case 'level':
      case 'xp': {
        const target = replyTarget && !replyTarget.is_bot ? await ensureTgUserProfile(replyTarget) : profile;
        const lv = calcLevelFromXp(target.xp);
        replyText = [
          goldHeader('LEVEL & XP CARD'),
          '',
          `👤 <b>Player:</b> ${escapeHtml(target.nickname || target.firstName)}`,
          `🎖️ <b>Level:</b> <code>Lv.${lv.level}</code> (${target.isVip ? `🌟 ${escapeHtml(target.vipTier)}` : 'Standard'})`,
          `⚡ <b>Total XP:</b> <code>${lv.currentXp.toLocaleString()}</code> / <code>${lv.nextLevelXp.toLocaleString()}</code>`,
          `📊 <b>Progress:</b> ${lv.progressBar}`,
          `🔥 <b>Daily Streak:</b> <code>${target.streakDays}</code> days (Best: ${target.bestStreak})`,
        ].join('\n');
        break;
      }

      case 'inventory': {
        const inv = Array.isArray(profile.inventoryJson) ? profile.inventoryJson : [];
        const lines = [goldHeader('PERSONAL INVENTORY', userLabel), ''];
        if (inv.length === 0) {
          lines.push('🎒 Your inventory is empty.', '', 'Visit <code>/shop</code> to buy luxury crowns, shields, trophies, and VIP passes!');
        } else {
          for (const item of inv) {
            lines.push(`${item.emoji} <b>${escapeHtml(item.name)}</b> × <code>${item.qty}</code> (key: <code>${escapeHtml(item.itemKey)}</code>)`);
          }
          lines.push('', '<i>Sell any item back with <code>/sell &lt;item_key&gt;</code>.</i>');
        }
        replyText = lines.join('\n');
        replyMarkup = {
          inline_keyboard: [[{ text: '🛒 Visit Shop', callback_data: 'ue:shop' }, { text: '💰 Wallet', callback_data: 'ue:bal' }]],
        };
        break;
      }

      case 'badges':
      case 'achievements': {
        const target = replyTarget && !replyTarget.is_bot ? await ensureTgUserProfile(replyTarget) : profile;
        const badges = Array.isArray(target.badgesJson) ? target.badgesJson : ['✨ Member'];
        const gifts = await db.select().from(userGifts).where(eq(userGifts.telegramUserId, target.telegramUserId)).limit(10);
        const [stats] = await db
          .select({
            wins: sql<number>`coalesce(sum(${groupUserStats.gamesWon}), 0)::int`,
            msgs: sql<number>`coalesce(sum(${groupUserStats.messagesCount}), 0)::int`,
          })
          .from(groupUserStats)
          .where(eq(groupUserStats.telegramUserId, target.telegramUserId));

        const unlocked: string[] = [...badges];
        if ((stats?.wins ?? 0) >= 1 && !unlocked.includes('🎮 First Victory')) unlocked.push('🎮 First Victory');
        if ((stats?.wins ?? 0) >= 10 && !unlocked.includes('🏆 Arena Champion')) unlocked.push('🏆 Arena Champion');
        if ((stats?.msgs ?? 0) >= 100 && !unlocked.includes('💬 Chatterbox 100')) unlocked.push('💬 Chatterbox 100');
        if (target.streakDays >= 7 && !unlocked.includes('🔥 7-Day Flame')) unlocked.push('🔥 7-Day Flame');
        if (target.referralCount >= 3 && !unlocked.includes('🤝 Growth Ambassador')) unlocked.push('🤝 Growth Ambassador');

        const lines = [
          goldHeader('BADGES & ACHIEVEMENTS', target.nickname || target.firstName),
          '',
          `🏅 <b>Unlocked (${unlocked.length}):</b>`,
          ...unlocked.map((b) => `• ${escapeHtml(b)}`),
        ];
        if (gifts.length > 0) {
          lines.push('', '🎁 <b>Special Trophies &amp; Gifts:</b>');
          for (const g of gifts) {
            lines.push(`• ${g.giftEmoji} <b>${escapeHtml(g.giftName)}</b> × ${g.quantity}`);
          }
        }
        replyText = lines.join('\n');
        break;
      }

      case 'balance':
      case 'wallet': {
        const targetUser = replyTarget && !replyTarget.is_bot ? replyTarget : from;
        const snap = await getLiveWalletSnapshot(targetUser);
        replyText = formatWalletProfileCard(snap);
        replyMarkup = {
          inline_keyboard: [
            [
              { text: '🔄 Refresh Live', callback_data: 'econ:wallet' },
              { text: '📜 Transactions', callback_data: 'econ:tx:all:1' },
            ],
            [
              { text: '🎁 Daily Bonus', callback_data: 'ue:daily' },
              { text: '🛒 Royal Shop', callback_data: 'ue:shop' },
            ],
          ],
        };
        break;
      }

      case 'claim':
      case 'dailybonus': {
        const today = getUtcDateStr();
        if (profile.lastDailyDate === today) {
          replyText = `${goldHeader('DAILY BONUS')}\n\n⏳ You already claimed today's daily reward!\n🔥 Current Streak: <b>${profile.streakDays}</b> day(s). Come back tomorrow (UTC) to keep growing it!`;
          break;
        }
        const yesterday = getUtcDateStr(new Date(Date.now() - 86400_000));
        const nextStreak = profile.lastDailyDate === yesterday ? profile.streakDays + 1 : 1;
        const bestStreak = Math.max(profile.bestStreak, nextStreak);
        const streakBonus = Math.min(250, (nextStreak - 1) * 25);
        const vipMultiplier = profile.isVip ? 2 : 1;
        const rewardCoins = (150 + streakBonus) * vipMultiplier;
        const rewardXp = 40 + Math.min(60, nextStreak * 5);

        const credited = await executeAtomicWalletChange({
          user: from,
          coinsDelta: rewardCoins,
          xpDelta: rewardXp,
          txType: 'Daily Reward',
          description: `Daily check-in reward (Day ${nextStreak})`,
          txKey: `daily:${userId}:${today}`,
          command: cmd,
          extraProfilePatch: {
            lastDailyDate: today,
            streakDays: nextStreak,
            bestStreak,
          },
        });

        if (credited.duplicate) {
          replyText = `${goldHeader('DAILY BONUS')}\n\n⏳ You already claimed today's daily reward!`;
          break;
        }
        if (!credited.ok) {
          replyText = `❌ <b>Daily Bonus Failed</b>\n${escapeHtml(credited.errorMessage || 'Database transaction failed.')}`;
          break;
        }

        replyText = formatTransactionCompletedCard({
          title: 'DAILY BONUS CLAIMED',
          previousBalance: credited.previousBalance,
          earned: credited.earned,
          spent: credited.spent,
          newBalance: credited.newBalance,
          txId: credited.txId,
          xpGained: credited.xpGained,
          leveledUp: credited.leveledUp,
          newLevel: credited.newLevel,
          levelUpBonusCoins: credited.levelUpBonusCoins,
          extraLines: [
            `🔥 Active Streak: <b>${nextStreak} day(s)</b> (Best: ${bestStreak}${profile.isVip ? ' · 🌟 2x VIP Boost' : ''})`,
          ],
        });
        break;
      }

      case 'weeklybonus': {
        const weekKey = getUtcWeekKey();
        if (profile.lastWeeklyKey === weekKey) {
          replyText = `${goldHeader('WEEKLY BONUS')}\n\n⏳ You already claimed your weekly bonus for <code>${weekKey}</code>! Come back next Monday (UTC).`;
          break;
        }
        const rewardCoins = profile.isVip ? 1200 : 600;
        const rewardXp = profile.isVip ? 250 : 150;

        const credited = await executeAtomicWalletChange({
          user: from,
          coinsDelta: rewardCoins,
          xpDelta: rewardXp,
          txType: 'Daily Reward',
          description: `Weekly bonus (${weekKey})`,
          txKey: `weekly:${userId}:${weekKey}`,
          command: 'weeklybonus',
          extraProfilePatch: { lastWeeklyKey: weekKey },
        });

        if (credited.duplicate) {
          replyText = `${goldHeader('WEEKLY BONUS')}\n\n⏳ You already claimed your weekly bonus for <code>${weekKey}</code>!`;
          break;
        }
        if (!credited.ok) {
          replyText = `❌ <b>Weekly Bonus Failed</b>\n${escapeHtml(credited.errorMessage || 'Database transaction failed.')}`;
          break;
        }

        replyText = formatTransactionCompletedCard({
          title: 'WEEKLY CHEST UNLOCKED',
          previousBalance: credited.previousBalance,
          earned: credited.earned,
          spent: credited.spent,
          newBalance: credited.newBalance,
          txId: credited.txId,
          xpGained: credited.xpGained,
          leveledUp: credited.leveledUp,
          newLevel: credited.newLevel,
          levelUpBonusCoins: credited.levelUpBonusCoins,
          extraLines: [`📅 Week Period: <code>${weekKey}</code>`],
        });
        break;
      }

      case 'rep':
      case 'karma': {
        if (!replyTarget || replyTarget.is_bot) {
          replyText = [
            goldHeader('REPUTATION & KARMA'),
            '',
            `👤 <b>${escapeHtml(userLabel)}</b>`,
            `⭐ <b>Reputation:</b> <code>${profile.repPoints}</code>`,
            `✨ <b>Karma:</b> <code>${profile.karmaPoints}</code>`,
            '',
            `<i>Reply to any group member's message with <code>/${cmd}</code> to award +1 Reputation &amp; +1 Karma!</i>`,
          ].join('\n');
          break;
        }
        if (String(replyTarget.id) === userId) {
          replyText = '⚠️ You cannot give reputation/karma to yourself! Reply to a friend instead.';
          break;
        }
        if (profile.lastRepAt && Date.now() - new Date(profile.lastRepAt).getTime() < 60 * 60 * 1000) {
          const minsLeft = Math.ceil((60 * 60 * 1000 - (Date.now() - new Date(profile.lastRepAt).getTime())) / 60000);
          replyText = `⏳ You can award reputation again in <b>${minsLeft} minute(s)</b>.`;
          break;
        }

        const targetProf = await ensureTgUserProfile(replyTarget);
        const nextRepXp = targetProf.xp + 15;
        const nextRepLevel = computeLiveLevelProgress(nextRepXp).level;
        await db
          .update(tgUserProfiles)
          .set({
            repPoints: targetProf.repPoints + 1,
            karmaPoints: targetProf.karmaPoints + 1,
            xp: nextRepXp,
            level: nextRepLevel,
            updatedAt: new Date(),
          })
          .where(eq(tgUserProfiles.telegramUserId, String(replyTarget.id)));
        await db
          .update(tgUserProfiles)
          .set({ lastRepAt: new Date(), updatedAt: new Date() })
          .where(eq(tgUserProfiles.telegramUserId, userId));

        replyText = [
          goldHeader('REPUTATION AWARDED'),
          '',
          `⭐ <b>${escapeHtml(userLabel)}</b> gave <b>+1 Rep &amp; +1 Karma</b> to <b>${escapeHtml(formatUserLabel(replyTarget))}</b>!`,
          `🏅 New Score: <code>${targetProf.repPoints + 1}</code> Rep · <code>${targetProf.karmaPoints + 1}</code> Karma · Lv.${nextRepLevel}`,
        ].join('\n');
        break;
      }

      case 'aboutme': {
        const bioText = params.rawArgsText.trim();
        if (!bioText) {
          replyText = [
            goldHeader('ABOUT ME BIO'),
            '',
            `📝 <b>Current Bio:</b> ${profile.bio ? escapeHtml(profile.bio) : '<i>Not set yet.</i>'}`,
            '',
            'Update anytime: <code>/aboutme I love Telegram games and group rankings!</code>',
          ].join('\n');
          break;
        }
        const safeBio = bioText.slice(0, 220);
        await db
          .update(tgUserProfiles)
          .set({ bio: safeBio, updatedAt: new Date() })
          .where(eq(tgUserProfiles.telegramUserId, userId));
        replyText = `✅ <b>Profile Bio Saved!</b>\n📝 ${escapeHtml(safeBio)}`;
        break;
      }

      case 'nickname': {
        const nick = params.rawArgsText.trim();
        if (!nick) {
          replyText = `${goldHeader('NICKNAME')}\n\n🏷️ <b>Current Nickname:</b> ${profile.nickname ? escapeHtml(profile.nickname) : '<i>None set</i>'}\n\nSet yours: <code>/nickname KingKrish</code> (or <code>/nickname reset</code>)`;
          break;
        }
        if (nick.toLowerCase() === 'reset' || nick.toLowerCase() === 'clear') {
          await db
            .update(tgUserProfiles)
            .set({ nickname: null, updatedAt: new Date() })
            .where(eq(tgUserProfiles.telegramUserId, userId));
          replyText = '✅ Your custom nickname has been cleared.';
          break;
        }
        const safeNick = nick.slice(0, 40);
        await db
          .update(tgUserProfiles)
          .set({ nickname: safeNick, updatedAt: new Date() })
          .where(eq(tgUserProfiles.telegramUserId, userId));
        replyText = `✅ <b>Nickname Updated!</b>\n🏷️ You are now known as <b>${escapeHtml(safeNick)}</b> across leaderboards &amp; games.`;
        break;
      }

      case 'birthday': {
        const input = params.args[0]?.trim();
        if (!input) {
          replyText = `${goldHeader('BIRTHDAY PROFILE')}\n\n🎂 <b>Your Saved Birthday:</b> ${profile.birthday ? `<code>${escapeHtml(profile.birthday)}</code>` : '<i>Not set</i>'}\n\nSet yours in <code>MM-DD</code> format: <code>/birthday 08-15</code>`;
          break;
        }
        const m = input.match(/^(0?[1-9]|1[0-2])[-/](0?[1-9]|[12]\d|3[01])$/);
        if (!m) {
          replyText = '⚠️ Please provide your birthday in <code>MM-DD</code> format (example: <code>/birthday 08-15</code>).';
          break;
        }
        const normalized = `${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
        await db
          .update(tgUserProfiles)
          .set({ birthday: normalized, updatedAt: new Date() })
          .where(eq(tgUserProfiles.telegramUserId, userId));
        replyText = `🎂 <b>Birthday Saved!</b>\nYour birthday is set to <code>${normalized}</code>. View upcoming birthdays with <code>/birthdays</code>.`;
        break;
      }

      case 'birthdays': {
        const rows = await db
          .select()
          .from(tgUserProfiles)
          .where(sql`${tgUserProfiles.birthday} IS NOT NULL`)
          .orderBy(tgUserProfiles.birthday)
          .limit(20);
        const lines = [goldHeader('COMMUNITY BIRTHDAYS'), ''];
        if (rows.length === 0) {
          lines.push('<i>No birthdays saved yet. Add yours with <code>/birthday MM-DD</code>!</i>');
        } else {
          for (const r of rows) {
            lines.push(`🎂 <code>${escapeHtml(r.birthday || '')}</code> — <b>${escapeHtml(r.nickname || r.firstName)}</b>`);
          }
        }
        replyText = lines.join('\n');
        break;
      }

      // ============================================================
      // ECONOMY & REWARDS
      // ============================================================
      case 'pay':
      case 'transfer': {
        let targetUser: { id: string; first_name?: string; username?: string } | null = null;
        let targetName = 'Member';
        let amountStr = params.args[0];

        if (replyTarget && !replyTarget.is_bot) {
          targetUser = {
            id: String(replyTarget.id),
            first_name: replyTarget.first_name,
            username: replyTarget.username,
          };
          targetName = formatUserLabel(replyTarget);
          amountStr = params.args[0];
        } else if (params.args.length >= 2) {
          const rawTarget = params.args[0].replace(/^@/, '').trim();
          amountStr = params.args[1];
          const [found] = await db
            .select()
            .from(tgUserProfiles)
            .where(or(eq(tgUserProfiles.telegramUserId, rawTarget), sql`lower(${tgUserProfiles.username}) = ${rawTarget.toLowerCase()}`))
            .limit(1);
          if (found) {
            targetUser = {
              id: found.telegramUserId,
              first_name: found.firstName,
              username: found.username || undefined,
            };
            targetName = found.nickname || found.firstName;
          }
        }

        const amount = Math.floor(Number(amountStr));
        if (!targetUser || !Number.isFinite(amount) || amount <= 0) {
          replyText = `${goldHeader('COIN TRANSFER')}\n\n⚠️ <b>Usage:</b>\n• Reply to a member: <code>/${cmd} 100</code>\n• Or by username/ID: <code>/${cmd} @username 100</code>`;
          break;
        }
        if (targetUser.id === userId) {
          replyText = '⚠️ You cannot transfer coins to yourself.';
          break;
        }
        if (amount > 1_000_000) {
          replyText = '⚠️ Maximum single transfer limit is <code>1,000,000</code> coins.';
          break;
        }

        const transferRes = await executeAtomicTransfer({
          sender: from,
          recipient: targetUser,
          amount,
          baseTxKey: `transfer:${params.updateId}:${userId}:${targetUser.id}`,
          senderTxType: 'Give',
          recipientTxType: 'Receive',
          senderDescription: `Sent $${amount.toLocaleString()} to ${targetName}`,
          recipientDescription: `Received $${amount.toLocaleString()} from ${userLabel}`,
          command: cmd,
        });

        if (!transferRes.ok) {
          replyText = `❌ <b>Transfer Failed</b>\n${escapeHtml(transferRes.errorMessage || 'Transaction could not be completed.')}`;
        } else {
          replyText = formatTransactionCompletedCard({
            title: 'TRANSFER COMPLETED',
            previousBalance: transferRes.sender.previousBalance,
            earned: 0,
            spent: amount,
            newBalance: transferRes.sender.newBalance,
            txId: transferRes.senderTxId,
            relatedId: transferRes.relatedId,
            extraLines: [
              `👤 From: <b>${escapeHtml(userLabel)}</b> → New Balance: <b>$${transferRes.sender.newBalance.toLocaleString()}</b>`,
              `🎯 To: <b>${escapeHtml(targetName)}</b> → New Balance: <b>$${transferRes.recipient.newBalance.toLocaleString()}</b>`,
            ],
          });
        }
        break;
      }

      case 'shop': {
        const view = buildShopView(profile.coins);
        replyText = view.text;
        replyMarkup = view.replyMarkup;
        break;
      }

      case 'buy': {
        const key = (params.args[0] || '').toLowerCase().trim();
        const item = SHOP_CATALOG.find((i) => i.key === key);
        if (!item) {
          replyText = `⚠️ Unknown shop item. Run <code>/shop</code> to see available items (e.g. <code>/buy gold_crown</code>).`;
          break;
        }

        const updated = await executeAtomicWalletChange({
          user: from,
          coinsDelta: -item.price,
          xpDelta: 25,
          txType: 'Spend',
          description: `Purchased ${item.name}`,
          txKey: `buy:${params.updateId}:${userId}:${item.key}`,
          command: 'buy',
          beforeCommitHook: async (tx, locked) => {
            const inv = Array.isArray(locked.inventoryJson) ? [...locked.inventoryJson] : [];
            const existing = inv.find((i) => i.itemKey === item.key);
            if (existing) existing.qty += 1;
            else inv.push({ itemKey: item.key, name: item.name, emoji: item.emoji, qty: 1, price: item.price });

            const badges = Array.isArray(locked.badgesJson) ? [...locked.badgesJson] : ['✨ Member'];
            if (item.grantsBadge && !badges.includes(item.grantsBadge)) badges.push(item.grantsBadge);

            const hasPaidVip = /^(Paid VIP|Owner Granted)\b/i.test(locked.vipTier || '');
            const vipPatch =
              item.grantsVipDays && !hasPaidVip
                ? {
                    isVip: true,
                    vipTier: 'VIP Gold',
                    vipExpiresAt: new Date(Date.now() + item.grantsVipDays * 86400_000),
                  }
                : {};

            await tx
              .update(tgUserProfiles)
              .set({
                inventoryJson: inv,
                badgesJson: badges,
                ...vipPatch,
                updatedAt: new Date(),
              })
              .where(eq(tgUserProfiles.telegramUserId, userId));
          },
        });

        if (!updated.ok) {
          replyText = `❌ <b>Purchase Failed</b>\n${item.emoji} <b>${escapeHtml(item.name)}</b> costs <code>$${item.price.toLocaleString()}</code>.\n${escapeHtml(updated.errorMessage || 'Insufficient balance.')}`;
          break;
        }

        replyText = formatTransactionCompletedCard({
          title: 'SHOP PURCHASE CONFIRMED',
          previousBalance: updated.previousBalance,
          earned: updated.earned,
          spent: updated.spent,
          newBalance: updated.newBalance,
          txId: updated.txId,
          xpGained: updated.xpGained,
          leveledUp: updated.leveledUp,
          newLevel: updated.newLevel,
          levelUpBonusCoins: updated.levelUpBonusCoins,
          extraLines: [`${item.emoji} Item Added to Inventory: <b>${escapeHtml(item.name)}</b>`],
        });
        break;
      }

      case 'sell': {
        const key = (params.args[0] || '').toLowerCase().trim();
        const catalogItem = SHOP_CATALOG.find((i) => i.key === key);
        if (!catalogItem) {
          replyText = '⚠️ Unknown item. Check your items with <code>/inventory</code>.';
          break;
        }
        if (catalogItem.sellPrice <= 0) {
          replyText = `⚠️ <b>${escapeHtml(catalogItem.name)}</b> is a consumable pass and cannot be sold back.`;
          break;
        }

        let missingItem = false;
        const updated = await executeAtomicWalletChange({
          user: from,
          coinsDelta: catalogItem.sellPrice,
          xpDelta: 0,
          txType: 'Refund',
          description: `Sold ${catalogItem.name}`,
          txKey: `sell:${params.updateId}:${userId}:${key}`,
          command: 'sell',
          beforeCommitHook: async (tx, locked) => {
            const inv = Array.isArray(locked.inventoryJson) ? [...locked.inventoryJson] : [];
            const idx = inv.findIndex((i) => i.itemKey === key && i.qty > 0);
            if (idx === -1) {
              missingItem = true;
              throw new Error('ITEM_NOT_OWNED');
            }
            inv[idx].qty -= 1;
            if (inv[idx].qty <= 0) inv.splice(idx, 1);
            await tx
              .update(tgUserProfiles)
              .set({ inventoryJson: inv, updatedAt: new Date() })
              .where(eq(tgUserProfiles.telegramUserId, userId));
          },
        });

        if (missingItem) {
          replyText = '⚠️ You do not own that item. Check your items with <code>/inventory</code>.';
          break;
        }
        if (!updated.ok) {
          replyText = `❌ <b>Sale Failed</b>\n${escapeHtml(updated.errorMessage || 'Database transaction failed.')}`;
          break;
        }

        replyText = formatTransactionCompletedCard({
          title: 'ITEM SOLD',
          previousBalance: updated.previousBalance,
          earned: updated.earned,
          spent: updated.spent,
          newBalance: updated.newBalance,
          txId: updated.txId,
          extraLines: [`${catalogItem.emoji} Sold: <b>${escapeHtml(catalogItem.name)}</b>`],
        });
        break;
      }

      case 'work': {
        const unlimitedEcon = await isMemberUnlimited({ userId, chatId });
        const cooldownMs = 30 * 60 * 1000;
        if (!unlimitedEcon && profile.lastWorkAt && Date.now() - new Date(profile.lastWorkAt).getTime() < cooldownMs) {
          const mins = Math.ceil((cooldownMs - (Date.now() - new Date(profile.lastWorkAt).getTime())) / 60000);
          replyText = `⏳ You just finished a shift! Rest for <b>${mins} minute(s)</b> before running <code>/work</code> again.`;
          break;
        }
        const jobs = ['Community Moderator', 'Bot Architect', 'Leaderboard Analyst', 'Event Host', 'Arena Referee', 'Gold Vault Keeper'];
        const job = jobs[Math.floor(Math.random() * jobs.length)];
        const earned = (45 + Math.floor(Math.random() * 65)) * (profile.isVip ? 2 : 1);
        const res = await executeAtomicWalletChange({
          user: from,
          coinsDelta: earned,
          xpDelta: 20,
          txType: 'Earn',
          description: `Worked as ${job}`,
          txKey: `work:${params.updateId}:${userId}`,
          command: 'work',
          extraProfilePatch: { lastWorkAt: new Date() },
        });
        if (!res.ok) {
          replyText = `❌ <b>Work Shift Failed</b>\n${escapeHtml(res.errorMessage || 'Database error.')}`;
          break;
        }
        replyText = formatTransactionCompletedCard({
          title: 'WORK SHIFT COMPLETE',
          previousBalance: res.previousBalance,
          earned: res.earned,
          spent: res.spent,
          newBalance: res.newBalance,
          txId: res.txId,
          xpGained: res.xpGained,
          leveledUp: res.leveledUp,
          newLevel: res.newLevel,
          levelUpBonusCoins: res.levelUpBonusCoins,
          extraLines: [`💼 Role: <b>${escapeHtml(job)}</b>`],
        });
        break;
      }

      case 'beg': {
        const unlimitedBeg = await isMemberUnlimited({ userId, chatId });
        const cooldownMs = 15 * 60 * 1000;
        if (!unlimitedBeg && profile.lastBegAt && Date.now() - new Date(profile.lastBegAt).getTime() < cooldownMs) {
          const mins = Math.ceil((cooldownMs - (Date.now() - new Date(profile.lastBegAt).getTime())) / 60000);
          replyText = `⏳ Slow down! Try <code>/beg</code> again in <b>${mins} minute(s)</b>.`;
          break;
        }
        const luck = Math.random();
        if (luck < 0.25) {
          await db
            .update(tgUserProfiles)
            .set({ lastBegAt: new Date(), updatedAt: new Date() })
            .where(eq(tgUserProfiles.telegramUserId, userId));
          replyText = '😅 Nobody dropped coins this time — try <code>/work</code> or win a game for guaranteed gold!';
        } else {
          const amount = 10 + Math.floor(Math.random() * 36);
          const res = await executeAtomicWalletChange({
            user: from,
            coinsDelta: amount,
            xpDelta: 5,
            txType: 'Earn',
            description: 'Kind stranger tip',
            txKey: `beg:${params.updateId}:${userId}`,
            command: 'beg',
            extraProfilePatch: { lastBegAt: new Date() },
          });
          if (!res.ok) {
            replyText = `❌ <b>Action Failed</b>\n${escapeHtml(res.errorMessage || 'Database error.')}`;
            break;
          }
          replyText = formatTransactionCompletedCard({
            title: 'KIND STRANGER TIP',
            previousBalance: res.previousBalance,
            earned: res.earned,
            spent: res.spent,
            newBalance: res.newBalance,
            txId: res.txId,
            xpGained: res.xpGained,
            leveledUp: res.leveledUp,
            newLevel: res.newLevel,
            levelUpBonusCoins: res.levelUpBonusCoins,
          });
        }
        break;
      }

      case 'richlist': {
        const richest = await db
          .select()
          .from(tgUserProfiles)
          .orderBy(desc(tgUserProfiles.coins), desc(tgUserProfiles.xp))
          .limit(15);
        const lines = [goldHeader('GLOBAL RICH LIST — VIRTUAL COINS'), ''];
        if (richest.length === 0) {
          lines.push('<i>No wallets active yet. Run <code>/dailybonus</code> or <code>/work</code>!</i>');
        } else {
          richest.forEach((u, idx) => {
            const lv = computeLiveLevelProgress(u.xp).level;
            const medal = idx === 0 ? '👑' : idx === 1 ? '🥈' : idx === 2 ? '🥉' : `<b>#${idx + 1}</b>`;
            lines.push(`${medal} <b>${escapeHtml(u.nickname || u.firstName)}</b>${u.isVip ? ' 🌟' : ''} — <code>$${u.coins.toLocaleString()}</code> (Lv.${lv})`);
          });
        }
        replyText = lines.join('\n');
        break;
      }

      case 'coinflip': {
        const choice = (params.args[0] || '').toLowerCase();
        const bet = Math.floor(Number(params.args[1] || '50'));
        if (!['heads', 'tails', 'h', 't'].includes(choice)) {
          replyText = [
            goldHeader('VIRTUAL COINFLIP'),
            '',
            'Flip a virtual coin using your free virtual coins!',
            '<b>Usage:</b> <code>/coinflip heads 50</code> or tap a button below:',
            `<i>Max virtual wager: 500 coins · Balance: $${profile.coins.toLocaleString()}</i>`,
          ].join('\n');
          replyMarkup = {
            inline_keyboard: [
              [
                { text: '🪙 Heads (50)', callback_data: 'ue:cf:heads:50' },
                { text: '🪙 Tails (50)', callback_data: 'ue:cf:tails:50' },
              ],
              [
                { text: '👑 Heads (150)', callback_data: 'ue:cf:heads:150' },
                { text: '👑 Tails (150)', callback_data: 'ue:cf:tails:150' },
              ],
            ],
          };
          break;
        }
        const safeBet = Math.max(10, Math.min(500, Number.isFinite(bet) ? bet : 50));
        if (profile.coins < safeBet) {
          replyText = `❌ Insufficient virtual coins! You have <code>$${profile.coins.toLocaleString()}</code>.`;
          break;
        }
        const pick = choice.startsWith('h') ? 'heads' : 'tails';
        const outcome = crypto.randomInt(0, 2) === 0 ? 'heads' : 'tails';
        const won = pick === outcome;
        const delta = won ? safeBet : -safeBet;
        const res = await executeAtomicWalletChange({
          user: from,
          coinsDelta: delta,
          xpDelta: won ? 15 : 5,
          txType: won ? 'Game Reward' : 'Game Loss',
          description: `Coinflip ${pick} -> ${outcome} (${won ? 'WON' : 'LOST'})`,
          txKey: `cf:${params.updateId}:${userId}`,
          command: 'coinflip',
        });
        if (!res.ok) {
          replyText = `❌ <b>Coinflip Failed</b>\n${escapeHtml(res.errorMessage || 'Transaction failed.')}`;
          break;
        }
        replyText = formatTransactionCompletedCard({
          title: won ? 'COINFLIP WON' : 'COINFLIP LOST',
          previousBalance: res.previousBalance,
          earned: res.earned,
          spent: res.spent,
          newBalance: res.newBalance,
          txId: res.txId,
          xpGained: res.xpGained,
          leveledUp: res.leveledUp,
          newLevel: res.newLevel,
          levelUpBonusCoins: res.levelUpBonusCoins,
          extraLines: [
            `🪙 Landed On: <b>${outcome.toUpperCase()}</b> · Your Pick: <b>${pick.toUpperCase()}</b>`,
          ],
        });
        break;
      }

      case 'rewardhistory': {
        const txs = await db
          .select()
          .from(tgEconomyTransactions)
          .where(or(eq(tgEconomyTransactions.toTelegramId, userId), eq(tgEconomyTransactions.fromTelegramId, userId)))
          .orderBy(desc(tgEconomyTransactions.createdAt))
          .limit(12);
        const lines = [goldHeader('REWARD & TRANSACTION HISTORY', userLabel), ''];
        if (txs.length === 0) {
          lines.push('<i>No transactions yet. Try <code>/dailybonus</code> or <code>/work</code>!</i>');
        } else {
          for (const t of txs) {
            const sign = t.fromTelegramId === userId && t.txType === 'transfer' ? '-' : t.amount >= 0 ? '+' : '';
            const amt = t.fromTelegramId === userId && t.txType === 'transfer' ? Math.abs(t.amount) : t.amount;
            lines.push(`• <code>${sign}${amt}</code> [${escapeHtml(t.txType)}] — ${escapeHtml(t.description)}`);
          }
        }
        replyText = lines.join('\n');
        break;
      }

      case 'coupon': {
        const isAdmin = (await isBotOwner(from.id, from.username)) || (await isAuthorizedTelegramAdmin(from.id, from.username)).authorized;
        if (!isAdmin) {
          replyText = '🎟️ Have a coupon code? Redeem it using <code>/redeem &lt;CODE&gt;</code>!\n<i>(Only Admins/Owner can create new coupons.)</i>';
          break;
        }
        const code = (params.args[0] || '').toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 24);
        const rewardCoins = Math.max(10, Math.min(100_000, Math.floor(Number(params.args[1] || '250'))));
        const maxUses = Math.max(1, Math.min(5000, Math.floor(Number(params.args[2] || '50'))));
        if (!code) {
          const active = await db.select().from(tgCoupons).where(eq(tgCoupons.isActive, true)).orderBy(desc(tgCoupons.createdAt)).limit(8);
          replyText = [
            goldHeader('COUPON MANAGER (ADMIN)'),
            '',
            '<b>Create Coupon:</b> <code>/coupon CODE [coins] [max_uses]</code>',
            'Example: <code>/coupon GOLD2026 500 100</code>',
            '',
            '<b>Active Coupons:</b>',
            ...(active.length > 0
              ? active.map((c) => `• <code>${escapeHtml(c.code)}</code> — ${c.rewardCoins} coins (${c.usedCount}/${c.maxUses} used)`)
              : ['<i>No active coupons yet.</i>']),
          ].join('\n');
          break;
        }
        await db
          .insert(tgCoupons)
          .values({
            code,
            rewardCoins,
            rewardXp: Math.min(500, Math.round(rewardCoins / 5)),
            maxUses,
            createdByTelegramId: userId,
            isActive: true,
          })
          .onConflictDoUpdate({
            target: tgCoupons.code,
            set: { rewardCoins, maxUses, isActive: true },
          });
        replyText = `✅ <b>Coupon Created!</b>\n🎟️ Code: <code>${escapeHtml(code)}</code>\n💰 Reward: <code>${rewardCoins}</code> coins · Max Uses: <code>${maxUses}</code>\nUsers can redeem via <code>/redeem ${escapeHtml(code)}</code>.`;
        break;
      }

      case 'redeem': {
        const code = (params.args[0] || '').toUpperCase().trim();
        if (!code) {
          replyText = '⚠️ <b>Usage:</b> <code>/redeem &lt;COUPON_CODE&gt;</code>';
          break;
        }
        const [coupon] = await db.select().from(tgCoupons).where(eq(tgCoupons.code, code)).limit(1);
        if (!coupon || !coupon.isActive) {
          replyText = `❌ Coupon <code>${escapeHtml(code)}</code> is invalid or expired.`;
          break;
        }
        const redeemedBy = Array.isArray(coupon.redeemedByJson) ? coupon.redeemedByJson : [];
        if (redeemedBy.includes(userId)) {
          replyText = `⚠️ You have already redeemed coupon <code>${escapeHtml(code)}</code>!`;
          break;
        }
        if (coupon.usedCount >= coupon.maxUses) {
          replyText = `❌ Coupon <code>${escapeHtml(code)}</code> has reached its maximum redemptions.`;
          break;
        }
        await db
          .update(tgCoupons)
          .set({
            usedCount: coupon.usedCount + 1,
            redeemedByJson: [...redeemedBy, userId],
          })
          .where(eq(tgCoupons.id, coupon.id));

        const res = await awardUserCoinsAndXp({
          user: from,
          coinsDelta: coupon.rewardCoins,
          xpDelta: coupon.rewardXp,
          txType: 'coupon',
          description: `Redeemed coupon ${code}`,
          txKey: `coupon:${code}:${userId}`,
        });
        replyText = [
          goldHeader('COUPON REDEEMED!'),
          '',
          `🎟️ <b>Code:</b> <code>${escapeHtml(code)}</code>`,
          `💰 <b>Received:</b> <code>+${coupon.rewardCoins.toLocaleString()}</code> coins · <code>+${coupon.rewardXp}</code> XP`,
          `🏦 <b>New Balance:</b> <code>${res.profile.coins.toLocaleString()}</code> coins`,
        ].join('\n');
        break;
      }

      case 'premium':
      case 'vip': {
        replyText = [
          goldHeader('VIP GOLD MEMBERSHIP (VIRTUAL)'),
          '',
          `👤 <b>Your Status:</b> <b>${profile.isVip ? `🌟 ${escapeHtml(profile.vipTier)}` : 'Standard Member'}</b>`,
          profile.vipExpiresAt ? `📅 <b>Valid Until:</b> ${new Date(profile.vipExpiresAt).toUTCString()}` : '',
          '',
          '<b>VIP Gold Perks (Earned with Free Virtual Coins):</b>',
          '• 🌟 <b>2× Daily &amp; Weekly Bonus Coins</b>',
          '• 💼 <b>2× Work Shift Payouts</b>',
          '• 👑 <b>VIP Gold Badge on Rich List &amp; Profiles</b>',
          '',
          'Unlock for <code>1,500</code> virtual coins using <code>/buy vip_pass_7d</code> or tap below!',
        ]
          .filter(Boolean)
          .join('\n');
        replyMarkup = {
          inline_keyboard: [[{ text: '🌟 Unlock 7d VIP (1,500 coins)', callback_data: 'ue:buy:vip_pass_7d' }, { text: '👑 VIP List', callback_data: 'ue:viplist' }]],
        };
        break;
      }

      case 'viplist': {
        const vips = await db
          .select()
          .from(tgUserProfiles)
          .where(eq(tgUserProfiles.isVip, true))
          .orderBy(desc(tgUserProfiles.xp))
          .limit(20);
        const lines = [goldHeader('ROYAL VIP GOLD MEMBERS'), ''];
        if (vips.length === 0) {
          lines.push('<i>No VIP Gold members yet. Earn virtual coins and unlock via <code>/vip</code>!</i>');
        } else {
          vips.forEach((v, i) => {
            lines.push(`${i + 1}. 🌟 <b>${escapeHtml(v.nickname || v.firstName)}</b> — Lv.${v.level} · <code>${v.coins.toLocaleString()}</code> coins`);
          });
        }
        replyText = lines.join('\n');
        break;
      }

      // ============================================================
      // FUN & SOCIAL
      // ============================================================
      case 'truth': {
        const pick = TRUTHS[crypto.randomInt(0, TRUTHS.length)];
        replyText = `${goldHeader('TRUTH CHALLENGE')}\n\n🎯 <b>For ${escapeHtml(userLabel)}:</b>\n<i>"${escapeHtml(pick)}"</i>`;
        replyMarkup = { inline_keyboard: [[{ text: '🔄 Another Truth', callback_data: 'us:truth' }, { text: '🔥 Switch to Dare', callback_data: 'us:dare' }]] };
        break;
      }

      case 'dare': {
        const pick = DARES[crypto.randomInt(0, DARES.length)];
        replyText = `${goldHeader('DARE CHALLENGE')}\n\n🔥 <b>For ${escapeHtml(userLabel)}:</b>\n<i>"${escapeHtml(pick)}"</i>`;
        replyMarkup = { inline_keyboard: [[{ text: '🔄 Another Dare', callback_data: 'us:dare' }, { text: '🎯 Switch to Truth', callback_data: 'us:truth' }]] };
        break;
      }

      case 'joke': {
        const pick = JOKES[crypto.randomInt(0, JOKES.length)];
        replyText = `${goldHeader('ROYAL COMEDY CLUB')}\n\n😂 ${escapeHtml(pick)}`;
        replyMarkup = { inline_keyboard: [[{ text: '😂 Next Joke', callback_data: 'us:joke' }, { text: '🧠 Random Fact', callback_data: 'us:fact' }]] };
        break;
      }

      case 'fact': {
        const pick = FACTS[crypto.randomInt(0, FACTS.length)];
        replyText = `${goldHeader('DID YOU KNOW?')}\n\n🧠 ${escapeHtml(pick)}`;
        replyMarkup = { inline_keyboard: [[{ text: '🧠 Next Fact', callback_data: 'us:fact' }, { text: '😂 Random Joke', callback_data: 'us:joke' }]] };
        break;
      }

      case 'meme': {
        const pick = MEME_CAPTIONS[crypto.randomInt(0, MEME_CAPTIONS.length)];
        replyText = `${goldHeader('GROUP MEME DROP')}\n\n${pick}`;
        replyMarkup = { inline_keyboard: [[{ text: '😂 Next Meme', callback_data: 'us:meme' }]] };
        break;
      }

      case 'fortune': {
        const pick = FORTUNES[crypto.randomInt(0, FORTUNES.length)];
        replyText = `${goldHeader('DAILY FORTUNE COOKIE', userLabel)}\n\n${escapeHtml(pick)}`;
        replyMarkup = { inline_keyboard: [[{ text: '🔮 Another Fortune', callback_data: 'us:fortune' }]] };
        break;
      }

      case 'roast': {
        const targetName = replyTarget ? formatUserLabel(replyTarget) : params.rawArgsText.trim() || userLabel;
        const tpl = ROASTS[crypto.randomInt(0, ROASTS.length)];
        replyText = `${goldHeader('FRIENDLY ROAST')}\n\n🔥 ${escapeHtml(tpl.replace('{target}', targetName))}`;
        break;
      }

      case 'compliment': {
        const targetName = replyTarget ? formatUserLabel(replyTarget) : params.rawArgsText.trim() || userLabel;
        const tpl = COMPLIMENTS[crypto.randomInt(0, COMPLIMENTS.length)];
        replyText = `${goldHeader('GOLDEN COMPLIMENT')}\n\n✨ ${escapeHtml(tpl.replace('{target}', targetName))}`;
        break;
      }

      case 'love':
      case 'ship': {
        let nameA = userLabel;
        let idA = userId;
        let nameB = '';
        let idB = '';

        if (replyTarget && !replyTarget.is_bot) {
          nameB = formatUserLabel(replyTarget);
          idB = String(replyTarget.id);
        } else if (params.args.length >= 2) {
          nameA = params.args[0];
          idA = params.args[0].toLowerCase();
          nameB = params.args[1];
          idB = params.args[1].toLowerCase();
        } else if (params.args.length === 1) {
          nameB = params.args[0];
          idB = params.args[0].toLowerCase();
        } else {
          replyText = `💘 <b>Usage:</b> Reply to someone with <code>/${cmd}</code> or type <code>/${cmd} Name1 Name2</code>!`;
          break;
        }

        const score = deterministicShipScore(idA, idB);
        const [aId, aName, bId, bName] = idA <= idB ? [idA, nameA, idB, nameB] : [idB, nameB, idA, nameA];
        await db
          .insert(tgGroupSocial)
          .values({
            recordType: 'ship',
            chatId,
            userAId: aId,
            userAName: aName.slice(0, 80),
            userBId: bId,
            userBName: bName.slice(0, 80),
            score,
          })
          .onConflictDoUpdate({
            target: [tgGroupSocial.recordType, tgGroupSocial.chatId, tgGroupSocial.userAId, tgGroupSocial.userBId],
            set: { userAName: aName.slice(0, 80), userBName: bName.slice(0, 80), score, updatedAt: new Date() },
          });

        replyText = [
          goldHeader('LOVE & SHIP METER'),
          '',
          `💘 <b>${escapeHtml(nameA)}</b>  +  <b>${escapeHtml(nameB)}</b>`,
          '',
          shipMeter(score),
          '',
          '<i>Saved to this group\'s <code>/shipleaderboard</code>!</i>',
        ].join('\n');
        break;
      }

      case 'couple': {
        if (!isGroup) {
          replyText = '💘 Run <code>/couple</code> inside a Telegram group to crown the Couple of the Day from real active members!';
          break;
        }
        const activeMembers = await db
          .select({
            userId: groupUserStats.telegramUserId,
            firstName: groupUserStats.firstName,
            username: groupUserStats.username,
          })
          .from(groupUserStats)
          .where(eq(groupUserStats.telegramChatId, chatId))
          .orderBy(desc(groupUserStats.lastActiveAt))
          .limit(30);

        if (activeMembers.length < 2) {
          replyText = '💘 Need at least 2 active group members recorded first! Chat a little or use <code>/ship @user1 @user2</code>.';
          break;
        }
        const idx1 = crypto.randomInt(0, activeMembers.length);
        let idx2 = crypto.randomInt(0, activeMembers.length - 1);
        if (idx2 >= idx1) idx2 += 1;
        const m1 = activeMembers[idx1];
        const m2 = activeMembers[idx2];
        const score = deterministicShipScore(m1.userId, m2.userId);
        replyText = [
          goldHeader('COUPLE OF THE MOMENT'),
          '',
          `💑 <b>${escapeHtml(m1.firstName)}</b>  ❤️  <b>${escapeHtml(m2.firstName)}</b>`,
          '',
          shipMeter(score),
        ].join('\n');
        break;
      }

      case 'shipleaderboard': {
        const ships = await db
          .select()
          .from(tgGroupSocial)
          .where(and(eq(tgGroupSocial.recordType, 'ship'), eq(tgGroupSocial.chatId, chatId)))
          .orderBy(desc(tgGroupSocial.score))
          .limit(10);
        const lines = [goldHeader('GROUP SHIP LEADERBOARD'), ''];
        if (ships.length === 0) {
          lines.push('<i>No ships recorded in this chat yet! Try <code>/ship</code> by replying to someone.</i>');
        } else {
          ships.forEach((s, i) => {
            lines.push(`${i === 0 ? '💘' : `<b>#${i + 1}</b>`} <b>${escapeHtml(s.userAName)}</b> + <b>${escapeHtml(s.userBName)}</b> — <code>${s.score}%</code>`);
          });
        }
        replyText = lines.join('\n');
        break;
      }

      case 'addfriend': {
        if (!replyTarget || replyTarget.is_bot) {
          replyText = '🤝 Reply to a member\'s message with <code>/addfriend</code> to add them to your Friends List!';
          break;
        }
        if (String(replyTarget.id) === userId) {
          replyText = '😄 You are already your own best friend! Reply to someone else.';
          break;
        }
        const tId = String(replyTarget.id);
        const tName = formatUserLabel(replyTarget);
        const [aId, aName, bId, bName] = userId < tId ? [userId, userLabel, tId, tName] : [tId, tName, userId, userLabel];
        await db
          .insert(tgGroupSocial)
          .values({
            recordType: 'friend',
            chatId: 'global',
            userAId: aId,
            userAName: aName.slice(0, 80),
            userBId: bId,
            userBName: bName.slice(0, 80),
            score: 1,
          })
          .onConflictDoNothing();
        replyText = `🤝 <b>Friend Added!</b>\n<b>${escapeHtml(userLabel)}</b> and <b>${escapeHtml(tName)}</b> are now connected on KRISH GROUP RANKING PRO!`;
        break;
      }

      case 'removefriend': {
        if (!replyTarget) {
          replyText = '⚠️ Reply to a friend\'s message with <code>/removefriend</code> to remove them from your friends list.';
          break;
        }
        const tId = String(replyTarget.id);
        const [aId, bId] = userId < tId ? [userId, tId] : [tId, userId];
        await db
          .delete(tgGroupSocial)
          .where(
            and(
              eq(tgGroupSocial.recordType, 'friend'),
              eq(tgGroupSocial.chatId, 'global'),
              eq(tgGroupSocial.userAId, aId),
              eq(tgGroupSocial.userBId, bId)
            )
          );
        replyText = `✅ Removed <b>${escapeHtml(formatUserLabel(replyTarget))}</b> from your friends list.`;
        break;
      }

      case 'friend':
      case 'friendlist': {
        const friends = await db
          .select()
          .from(tgGroupSocial)
          .where(
            and(
              eq(tgGroupSocial.recordType, 'friend'),
              eq(tgGroupSocial.chatId, 'global'),
              or(eq(tgGroupSocial.userAId, userId), eq(tgGroupSocial.userBId, userId))
            )
          )
          .orderBy(desc(tgGroupSocial.createdAt))
          .limit(20);
        const lines = [goldHeader('YOUR FRIENDS LIST', userLabel), ''];
        if (friends.length === 0) {
          lines.push('<i>No friends added yet. Reply to someone with <code>/addfriend</code>!</i>');
        } else {
          friends.forEach((f, i) => {
            const otherName = f.userAId === userId ? f.userBName : f.userAName;
            const otherId = f.userAId === userId ? f.userBId : f.userAId;
            lines.push(`${i + 1}. 🤝 <b>${escapeHtml(otherName)}</b> (<code>${otherId}</code>)`);
          });
        }
        replyText = lines.join('\n');
        break;
      }

      // ============================================================
      // MONTHLY USER GROWTH & REFERRALS (100% REAL UNIQUE DB DATA)
      // ============================================================
      case 'dailyusers':
      case 'weeklyusers':
      case 'monthlyusers':
      case 'activeusers':
      case 'newusers':
      case 'returningusers':
      case 'inactiveusers':
      case 'usergrowth':
      case 'engagement':
      case 'activitychart': {
        const now = Date.now();
        const dayAgo = new Date(now - 24 * 3600 * 1000);
        const weekAgo = new Date(now - 7 * 24 * 3600 * 1000);
        const monthAgo = new Date(now - 30 * 24 * 3600 * 1000);
        const prevMonthAgo = new Date(now - 60 * 24 * 3600 * 1000);

        const [totals] = await db
          .select({
            totalUsers: sql<number>`count(*)::int`,
            dau: sql<number>`count(*) filter (where ${telegramUsers.lastInteractionAt} >= ${dayAgo})::int`,
            wau: sql<number>`count(*) filter (where ${telegramUsers.lastInteractionAt} >= ${weekAgo})::int`,
            mau: sql<number>`count(*) filter (where ${telegramUsers.lastInteractionAt} >= ${monthAgo})::int`,
            newMonth: sql<number>`count(*) filter (where ${telegramUsers.createdAt} >= ${monthAgo})::int`,
            newWeek: sql<number>`count(*) filter (where ${telegramUsers.createdAt} >= ${weekAgo})::int`,
            returningMonth: sql<number>`count(*) filter (where ${telegramUsers.lastInteractionAt} >= ${monthAgo} and ${telegramUsers.createdAt} < ${monthAgo})::int`,
            inactiveMonth: sql<number>`count(*) filter (where ${telegramUsers.lastInteractionAt} < ${monthAgo})::int`,
            prevMonthNew: sql<number>`count(*) filter (where ${telegramUsers.createdAt} >= ${prevMonthAgo} and ${telegramUsers.createdAt} < ${monthAgo})::int`,
          })
          .from(telegramUsers);

        const [groupUserTotals] = await db
          .select({
            uniqueGroupMembers: sql<number>`count(distinct ${groupUserStats.telegramUserId})::int`,
            active7d: sql<number>`count(distinct ${groupUserStats.telegramUserId}) filter (where ${groupUserStats.lastActiveAt} >= ${weekAgo})::int`,
            active30d: sql<number>`count(distinct ${groupUserStats.telegramUserId}) filter (where ${groupUserStats.lastActiveAt} >= ${monthAgo})::int`,
          })
          .from(groupUserStats);

        const [events7d] = await db
          .select({
            cnt: sql<number>`count(*)::int`,
          })
          .from(activityEvents)
          .where(gte(activityEvents.eventTimestamp, weekAgo));

        const dau = Math.max(totals?.dau ?? 0, 0);
        const wau = Math.max(totals?.wau ?? 0, groupUserTotals?.active7d ?? 0);
        const mau = Math.max(totals?.mau ?? 0, groupUserTotals?.active30d ?? 0);
        const stickiness = mau > 0 ? Math.round((dau / mau) * 100) : 0;
        const prevM = totals?.prevMonthNew ?? 0;
        const curM = totals?.newMonth ?? 0;
        const growthPct = prevM > 0 ? Math.round(((curM - prevM) / prevM) * 100) : curM > 0 ? 100 : 0;

        if (cmd === 'activitychart') {
          const bars = [
            { label: 'DAU (24h)', val: dau },
            { label: 'WAU (7d) ', val: wau },
            { label: 'MAU (30d)', val: mau },
            { label: 'New (30d)', val: curM },
            { label: 'Total DB ', val: Math.max(totals?.totalUsers ?? 0, groupUserTotals?.uniqueGroupMembers ?? 0) },
          ];
          const maxV = Math.max(1, ...bars.map((b) => b.val));
          const chartLines = bars.map((b) => {
            const len = Math.max(1, Math.round((b.val / maxV) * 10));
            return `<code>${b.label}</code> ${'🟨'.repeat(len)}${'⬛'.repeat(10 - len)} <b>${b.val.toLocaleString()}</b>`;
          });
          replyText = [goldHeader('LIVE ACTIVITY CHART (VERIFIED DATA)'), '', ...chartLines, '', `📈 7-Day Verified Events: <code>${(events7d?.cnt ?? 0).toLocaleString()}</code>`].join('\n');
        } else {
          replyText = [
            goldHeader(`REAL GROWTH ANALYTICS — /${cmd.toUpperCase()}`),
            '',
            `☀️ <b>Daily Active Users (DAU):</b> <code>${dau.toLocaleString()}</code>`,
            `📆 <b>Weekly Active Users (WAU):</b> <code>${wau.toLocaleString()}</code>`,
            `🗓️ <b>Monthly Active Users (MAU):</b> <code>${mau.toLocaleString()}</code>`,
            `🆕 <b>New Users (7d / 30d):</b> <code>${(totals?.newWeek ?? 0).toLocaleString()}</code> / <code>${curM.toLocaleString()}</code>`,
            `🔁 <b>Returning Users (30d):</b> <code>${(totals?.returningMonth ?? 0).toLocaleString()}</code>`,
            `💤 <b>Inactive Users (&gt;30d):</b> <code>${(totals?.inactiveMonth ?? 0).toLocaleString()}</code>`,
            `📈 <b>30d Growth vs Prior 30d:</b> <b>${growthPct >= 0 ? `+${growthPct}%` : `${growthPct}%`}</b>`,
            `⚡ <b>DAU/MAU Engagement Ratio:</b> <code>${stickiness}%</code>`,
            `👥 <b>Unique Tracked Group Members:</b> <code>${(groupUserTotals?.uniqueGroupMembers ?? 0).toLocaleString()}</code>`,
            '',
            '<i>100% unique Telegram User IDs from real database records.</i>',
          ].join('\n');
        }
        break;
      }

      case 'referral':
      case 'myreferral':
      case 'sharebot': {
        const botInfo = await getVerifiedBotInfo();
        const botUser = botInfo?.username || 'cchatfightbot';
        const refLink = `https://t.me/${botUser}?start=ref_${userId}`;
        const addGroupLink = `https://t.me/${botUser}?startgroup=true&admin=change_info+delete_messages+restrict_members+pin_messages`;
        replyText = [
          goldHeader('REFERRAL & SHARE HUB'),
          '',
          `🔗 <b>Your Personal Referral Link:</b>\n<code>${refLink}</code>`,
          '',
          `👥 <b>Verified Referrals:</b> <code>${profile.referralCount}</code>`,
          `🎁 <b>Reward:</b> <code>+200</code> Coins &amp; <code>+50</code> XP for both you and every new friend who joins via your link!`,
        ].join('\n');
        replyMarkup = {
          inline_keyboard: [
            [{ text: '➕ Add Bot to Your Group', url: addGroupLink }],
            [{ text: '📤 Share Referral Link', url: `https://t.me/share/url?url=${encodeURIComponent(refLink)}&text=${encodeURIComponent('Join KRISH GROUP RANKING PRO — Real Rankings, Games, Economy & AI!')}` }],
          ],
        };
        break;
      }

      case 'topreferrals': {
        const leaders = await db
          .select()
          .from(tgUserProfiles)
          .where(sql`${tgUserProfiles.referralCount} > 0`)
          .orderBy(desc(tgUserProfiles.referralCount), desc(tgUserProfiles.xp))
          .limit(15);
        const lines = [goldHeader('TOP REFERRAL AMBASSADORS'), ''];
        if (leaders.length === 0) {
          lines.push('<i>No referrals recorded yet. Get your invite link with <code>/myreferral</code>!</i>');
        } else {
          leaders.forEach((u, i) => {
            lines.push(`${i === 0 ? '👑' : `<b>#${i + 1}</b>`} <b>${escapeHtml(u.nickname || u.firstName)}</b> — <code>${u.referralCount}</code> referrals`);
          });
        }
        replyText = lines.join('\n');
        break;
      }

      default:
        return { handled: false, reason: 'not_ultimate_economy_cmd', command: cmd };
    }
  } catch (err) {
    console.error(`[Ultimate Economy] Error in /${cmd}:`, err);
    await writeAuditLog({
      action: `ultimate_economy_error_${cmd}`,
      targetType: 'telegram_command',
      targetId: String(params.updateId),
      status: 'error',
      details: { error: err instanceof Error ? err.message : String(err) },
    }).catch(() => {});
    replyText = `⚠️ Something went wrong executing <code>/${escapeHtml(cmd)}</code>. Please try again in a moment.`;
  }

  const sent = await sendTelegramMessage({
    chatId,
    text: replyText,
    parseMode: 'HTML',
    replyToMessageId: isGroup ? params.message.message_id : undefined,
    replyMarkup,
  });

  return {
    handled: sent.ok,
    failed: !sent.ok && !isPermanentTelegramSendError(sent),
    reason: sent.ok ? `ultimate_economy:${cmd}` : `ultimate_economy_send_failed:${cmd}:${sent.errorCode ?? 'err'}`,
    command: cmd,
    replyMessageId: sent.ok ? sent.messageId : undefined,
  };
}

// ============================================================
// CALLBACK HANDLER FOR ue:* (ECONOMY/SHOP/RANKING) & us:* (SOCIAL)
// ============================================================

export async function handleUltimateEconomyCallback(
  callback: TelegramCallbackQuery
): Promise<{ handled: boolean; reason: string }> {
  const data = callback.data || '';
  if (!data.startsWith('ue:') && !data.startsWith('us:')) {
    return { handled: false, reason: 'not_ue_us_callback' };
  }

  const chatId = callback.message?.chat.id ?? callback.from?.id;
  const messageId = callback.message?.message_id ?? 0;
  const inlineMessageId = callback.inline_message_id;
  if (chatId === undefined && !inlineMessageId) {
    await answerTelegramCallbackQuery(callback.id, 'Could not locate chat context.', false);
    return { handled: true, reason: 'ue_missing_chat' };
  }

  const from = callback.from;
  const profile = await ensureTgUserProfile(from);
  const userId = String(from.id);
  const userLabel = profile.nickname || formatUserLabel(from);

  try {
    if (data.startsWith('us:')) {
      const kind = data.split(':')[1];
      let text = '';
      let replyMarkup: { inline_keyboard: Array<Array<{ text: string; callback_data: string }>> } | undefined;
      if (kind === 'truth') {
        text = `${goldHeader('TRUTH CHALLENGE')}\n\n🎯 <b>For ${escapeHtml(userLabel)}:</b>\n<i>"${escapeHtml(TRUTHS[crypto.randomInt(0, TRUTHS.length)])}"</i>`;
        replyMarkup = { inline_keyboard: [[{ text: '🔄 Another Truth', callback_data: 'us:truth' }, { text: '🔥 Switch to Dare', callback_data: 'us:dare' }]] };
      } else if (kind === 'dare') {
        text = `${goldHeader('DARE CHALLENGE')}\n\n🔥 <b>For ${escapeHtml(userLabel)}:</b>\n<i>"${escapeHtml(DARES[crypto.randomInt(0, DARES.length)])}"</i>`;
        replyMarkup = { inline_keyboard: [[{ text: '🔄 Another Dare', callback_data: 'us:dare' }, { text: '🎯 Switch to Truth', callback_data: 'us:truth' }]] };
      } else if (kind === 'joke') {
        text = `${goldHeader('ROYAL COMEDY CLUB')}\n\n😂 ${escapeHtml(JOKES[crypto.randomInt(0, JOKES.length)])}`;
        replyMarkup = { inline_keyboard: [[{ text: '😂 Next Joke', callback_data: 'us:joke' }, { text: '🧠 Random Fact', callback_data: 'us:fact' }]] };
      } else if (kind === 'fact') {
        text = `${goldHeader('DID YOU KNOW?')}\n\n🧠 ${escapeHtml(FACTS[crypto.randomInt(0, FACTS.length)])}`;
        replyMarkup = { inline_keyboard: [[{ text: '🧠 Next Fact', callback_data: 'us:fact' }, { text: '😂 Random Joke', callback_data: 'us:joke' }]] };
      } else if (kind === 'meme') {
        text = `${goldHeader('GROUP MEME DROP')}\n\n${MEME_CAPTIONS[crypto.randomInt(0, MEME_CAPTIONS.length)]}`;
        replyMarkup = { inline_keyboard: [[{ text: '😂 Next Meme', callback_data: 'us:meme' }]] };
      } else if (kind === 'fortune') {
        text = `${goldHeader('DAILY FORTUNE COOKIE', userLabel)}\n\n${escapeHtml(FORTUNES[crypto.randomInt(0, FORTUNES.length)])}`;
        replyMarkup = { inline_keyboard: [[{ text: '🔮 Another Fortune', callback_data: 'us:fortune' }]] };
      }
      if (text) {
        await editTelegramMessageText({ chatId, messageId, text, parseMode: 'HTML', replyMarkup });
      }
      await answerTelegramCallbackQuery(callback.id, 'Updated!');
      return { handled: true, reason: `us_cb:${kind}` };
    }

    // ue:* callbacks
    const parts = data.split(':');
    const action = parts[1];

    if (action === 'shop') {
      const view = buildShopView(profile.coins);
      await editTelegramMessageText({ chatId, messageId, text: view.text, parseMode: 'HTML', replyMarkup: view.replyMarkup });
      await answerTelegramCallbackQuery(callback.id, 'Shop opened');
      return { handled: true, reason: 'ue_shop' };
    }

    if (action === 'buy') {
      const key = parts[2];
      const item = SHOP_CATALOG.find((i) => i.key === key);
      if (!item) {
        await answerTelegramCallbackQuery(callback.id, 'Item not found.', true);
        return { handled: true, reason: 'ue_buy_missing' };
      }
      const updated = await executeAtomicWalletChange({
        user: from,
        coinsDelta: -item.price,
        xpDelta: 25,
        txType: 'Spend',
        description: `Bought ${item.name} (inline)`,
        txKey: `ue_buy:${callback.id}:${userId}:${item.key}`,
        command: 'buy',
        beforeCommitHook: async (tx, locked) => {
          const inv = Array.isArray(locked.inventoryJson) ? [...locked.inventoryJson] : [];
          const existing = inv.find((i) => i.itemKey === item.key);
          if (existing) existing.qty += 1;
          else inv.push({ itemKey: item.key, name: item.name, emoji: item.emoji, qty: 1, price: item.price });
          const badges = Array.isArray(locked.badgesJson) ? [...locked.badgesJson] : ['✨ Member'];
          if (item.grantsBadge && !badges.includes(item.grantsBadge)) badges.push(item.grantsBadge);
          const hasPaidVip = /^(Paid VIP|Owner Granted)\b/i.test(locked.vipTier || '');
          const vipPatch =
            item.grantsVipDays && !hasPaidVip
              ? { isVip: true, vipTier: 'VIP Gold', vipExpiresAt: new Date(Date.now() + item.grantsVipDays * 86400_000) }
              : {};
          await tx
            .update(tgUserProfiles)
            .set({ inventoryJson: inv, badgesJson: badges, ...vipPatch, updatedAt: new Date() })
            .where(eq(tgUserProfiles.telegramUserId, userId));
        },
      });
      if (!updated.ok) {
        await answerTelegramCallbackQuery(callback.id, updated.errorMessage || `Need $${item.price}.`, true);
        return { handled: true, reason: 'ue_buy_insufficient' };
      }
      await answerTelegramCallbackQuery(callback.id, `Bought ${item.name}! Balance: $${updated.newBalance.toLocaleString()}`, true);
      const view = buildShopView(updated.newBalance);
      await editTelegramMessageText({ chatId, messageId, text: view.text, parseMode: 'HTML', replyMarkup: view.replyMarkup });
      return { handled: true, reason: `ue_buy:${key}` };
    }

    if (action === 'daily') {
      const today = getUtcDateStr();
      if (profile.lastDailyDate === today) {
        await answerTelegramCallbackQuery(callback.id, 'Already claimed today! Come back tomorrow.', true);
        return { handled: true, reason: 'ue_daily_dup' };
      }
      const yesterday = getUtcDateStr(new Date(Date.now() - 86400_000));
      const nextStreak = profile.lastDailyDate === yesterday ? profile.streakDays + 1 : 1;
      const reward = (150 + Math.min(250, (nextStreak - 1) * 25)) * (profile.isVip ? 2 : 1);
      const res = await executeAtomicWalletChange({
        user: from,
        coinsDelta: reward,
        xpDelta: 45,
        txType: 'Daily Reward',
        description: `Daily bonus (Day ${nextStreak})`,
        txKey: `daily:${userId}:${today}`,
        command: 'dailybonus',
        extraProfilePatch: {
          lastDailyDate: today,
          streakDays: nextStreak,
          bestStreak: Math.max(profile.bestStreak, nextStreak),
        },
      });
      if (res.duplicate) {
        await answerTelegramCallbackQuery(callback.id, 'Already claimed today!', true);
        return { handled: true, reason: 'ue_daily_dup' };
      }
      await answerTelegramCallbackQuery(
        callback.id,
        res.ok ? `Claimed +$${reward}! New Balance: $${res.newBalance.toLocaleString()}` : res.errorMessage || 'Failed.',
        true
      );
      return { handled: true, reason: 'ue_daily_ok' };
    }

    if (action === 'work') {
      const unlimitedWorkCb = await isMemberUnlimited({ userId, chatId });
      const cooldownMs = 30 * 60 * 1000;
      if (!unlimitedWorkCb && profile.lastWorkAt && Date.now() - new Date(profile.lastWorkAt).getTime() < cooldownMs) {
        const mins = Math.ceil((cooldownMs - (Date.now() - new Date(profile.lastWorkAt).getTime())) / 60000);
        await answerTelegramCallbackQuery(callback.id, `Rest ${mins}m before working again.`, true);
        return { handled: true, reason: 'ue_work_cd' };
      }
      const earned = (50 + crypto.randomInt(0, 60)) * (profile.isVip ? 2 : 1);
      await db.update(tgUserProfiles).set({ lastWorkAt: new Date(), updatedAt: new Date() }).where(eq(tgUserProfiles.telegramUserId, userId));
      await awardUserCoinsAndXp({ user: from, coinsDelta: earned, xpDelta: 20, txType: 'work', description: 'Inline work shift' });
      await answerTelegramCallbackQuery(callback.id, `Work shift complete! +${earned} coins`, true);
      return { handled: true, reason: 'ue_work_ok' };
    }

    if (action === 'cf') {
      const pick = parts[2] === 'tails' ? 'tails' : 'heads';
      const wager = Math.max(10, Math.min(500, Number(parts[3]) || 50));
      if (profile.coins < wager) {
        await answerTelegramCallbackQuery(callback.id, `Need ${wager} coins (you have ${profile.coins}).`, true);
        return { handled: true, reason: 'ue_cf_low' };
      }
      const outcome = crypto.randomInt(0, 2) === 0 ? 'heads' : 'tails';
      const won = pick === outcome;
      const res = await awardUserCoinsAndXp({
        user: from,
        coinsDelta: won ? wager : -wager,
        xpDelta: won ? 15 : 5,
        txType: 'coinflip',
        description: `Inline coinflip ${pick}->${outcome}`,
      });
      await answerTelegramCallbackQuery(callback.id, `${outcome.toUpperCase()}! ${won ? `+${wager}` : `-${wager}`} coins`, true);
      await editTelegramMessageText({
        chatId,
        messageId,
        parseMode: 'HTML',
        text: [
          goldHeader('VIRTUAL COINFLIP'),
          '',
          `👤 <b>${escapeHtml(userLabel)}</b> picked <b>${pick.toUpperCase()}</b>`,
          `🪙 Result: <b>${outcome.toUpperCase()}</b> — ${won ? `🎉 <b>+${wager} coins!</b>` : `💨 <b>-${wager} coins</b>`}`,
          `🏦 Balance: <code>${res.profile.coins.toLocaleString()}</code> coins`,
        ].join('\n'),
        replyMarkup: {
          inline_keyboard: [
            [
              { text: '🪙 Heads (50)', callback_data: 'ue:cf:heads:50' },
              { text: '🪙 Tails (50)', callback_data: 'ue:cf:tails:50' },
            ],
          ],
        },
      });
      return { handled: true, reason: 'ue_cf_done' };
    }

    if (action === 'inv' || action === 'bal' || action === 'richlist' || action === 'viplist' || action === 'hof' || action === 'streaktop') {
      const mapCmd: Record<string, string> = {
        inv: 'inventory',
        bal: 'wallet',
        richlist: 'richlist',
        viplist: 'viplist',
        hof: 'halloffame',
        streaktop: 'streaktop',
      };
      await answerTelegramCallbackQuery(callback.id, 'Loaded!');
      await handleUltimateEconomyCommand({
        updateId: Date.now(),
        command: mapCmd[action],
        rawArgsText: '',
        args: [],
        message: {
          message_id: messageId,
          date: Math.floor(Date.now() / 1000),
          from,
          chat: callback.message?.chat || { id: chatId, type: 'private' },
        },
        ensureGroupRegistered: async () => null,
      });
      return { handled: true, reason: `ue_nav:${action}` };
    }
  } catch (err) {
    console.error('[Ultimate Economy Callback] Error:', err);
  }

  await answerTelegramCallbackQuery(callback.id, 'Done');
  return { handled: true, reason: 'ue_cb_done' };
}
