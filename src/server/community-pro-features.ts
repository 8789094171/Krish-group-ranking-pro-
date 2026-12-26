import crypto from 'crypto';
import { eq } from 'drizzle-orm';
import { db, withDbRetry } from '../db/index.ts';
import { systemSettings } from '../db/schema.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import type { BroadcastCommandMessage, TelegramCallbackQuery } from './broadcast-commands.ts';
import { isAuthorizedTelegramAdmin } from './broadcast.ts';
import { executeAtomicWalletChange, getLiveWalletSnapshot } from './economy-ledger-engine.ts';
import { isBotOwner } from './group-removal-system.ts';
import {
  answerTelegramCallbackQuery,
  deleteTelegramMessage,
  editTelegramMessageText,
  isPermanentTelegramSendError,
  isTelegramChatAdministrator,
  sendTelegramMessage,
} from './telegram.ts';

export const COMMUNITY_PRO_COMMAND_NAMES = new Set<string>([
  'rain',
  'mysterybox',
  'boxes',
  'bounty',
  'bounties',
  'claimbounty',
  'luckynumber',
  'confess',
]);

const COIN_RAIN_SETTING_KEY = 'krish_coin_rain_v1';
const MYSTERY_BOX_SETTING_KEY = 'krish_mystery_boxes_v1';
const BOUNTY_SETTING_KEY = 'krish_group_bounties_v1';
const CONFESSION_SETTING_KEY = 'krish_confessions_v1';

const MAX_STORED_RAINS = 120;
const MAX_STORED_BOUNTIES = 150;
const MAX_STORED_CONFESSIONS = 200;
const RAIN_TTL_MS = 24 * 60 * 60 * 1000;

interface CoinRainRecord {
  id: string;
  chatId: string;
  chatTitle: string;
  creatorId: string;
  creatorName: string;
  totalAmount: number;
  remainingAmount: number;
  totalSlots: number;
  claims: Array<{
    userId: string;
    name: string;
    amount: number;
    claimedAt: string;
  }>;
  createdAt: string;
  expiresAt: string;
  closed: boolean;
}

interface MysteryBoxUserStats {
  opened: number;
  totalSpent: number;
  totalWon: number;
  bestDrop: number;
  lastTier: string;
  updatedAt: string;
}

interface BountyClaimant {
  userId: string;
  name: string;
  claimedAt: string;
}

interface GroupBountyRecord {
  id: string;
  chatId: string;
  chatTitle: string;
  creatorId: string;
  creatorName: string;
  rewardCoins: number;
  task: string;
  status: 'open' | 'awarded' | 'cancelled';
  claimants: BountyClaimant[];
  winnerId?: string;
  winnerName?: string;
  createdAt: string;
  resolvedAt?: string;
}

type ConfessionReactionKind = 'l' | 'f' | 'r';

interface ConfessionRecord {
  id: string;
  number: number;
  chatId: string;
  text: string;
  reactions: Record<string, ConfessionReactionKind>;
  createdAt: string;
}

interface ConfessionStore {
  nextNumber: number;
  items: Record<string, ConfessionRecord>;
}

const inFlightRainClaims = new Set<string>();
const inFlightBountyActions = new Set<string>();
const inFlightConfessActions = new Set<string>();

let rainPersistQueue: Promise<void> = Promise.resolve();
let boxPersistQueue: Promise<void> = Promise.resolve();
let bountyPersistQueue: Promise<void> = Promise.resolve();
let confessPersistQueue: Promise<void> = Promise.resolve();

async function readSettingJson<T>(key: string, fallback: T): Promise<T> {
  try {
    const [row] = await withDbRetry(() =>
      db
        .select({ settingValue: systemSettings.settingValue })
        .from(systemSettings)
        .where(eq(systemSettings.settingKey, key))
        .limit(1)
    );
    if (!row || row.settingValue == null) return fallback;
    return row.settingValue as T;
  } catch {
    return fallback;
  }
}

async function writeSettingJson(key: string, value: unknown): Promise<void> {
  const now = new Date();
  await withDbRetry(() =>
    db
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
      })
  );
}

function getUserDisplayName(user?: {
  id?: number | string;
  first_name?: string;
  last_name?: string;
  username?: string;
}): string {
  if (!user) return 'Member';
  const full = [user.first_name, user.last_name].filter(Boolean).join(' ').trim();
  if (full) return full;
  if (user.username) return `@${user.username.replace(/^@/, '')}`;
  return `User ${user.id ?? ''}`.trim();
}

function shortId(prefix: string): string {
  return `${prefix}${crypto.randomBytes(4).toString('hex')}`;
}

function sanitizeConfessionText(raw: string): string {
  return raw
    .replace(/https?:\/\/\S+/gi, '[link removed]')
    .replace(/\bt\.me\/\S+/gi, '[link removed]')
    .replace(/@[A-Za-z0-9_]{3,}/g, '[mention]')
    .replace(/\s+/g, ' ')
    .trim();
}

function countReactions(rec: ConfessionRecord): { love: number; fire: number; respect: number } {
  let love = 0;
  let fire = 0;
  let respect = 0;
  for (const kind of Object.values(rec.reactions || {})) {
    if (kind === 'l') love++;
    else if (kind === 'f') fire++;
    else if (kind === 'r') respect++;
  }
  return { love, fire, respect };
}

function buildRainCard(drop: CoinRainRecord): {
  text: string;
  replyMarkup?: { inline_keyboard: Array<Array<{ text: string; callback_data: string }>> };
} {
  const claimedCount = drop.claims.length;
  const isCompleted = drop.closed || claimedCount >= drop.totalSlots || drop.remainingAmount <= 0;
  const claimLines =
    drop.claims.length > 0
      ? drop.claims
          .slice(0, 12)
          .map(
            (c, i) =>
              `${i + 1}. <b>${escapeHtml(c.name)}</b> — <code>+${c.amount.toLocaleString()}</code> coins`
          )
      : ['<i>No one has caught coins yet — tap below first!</i>'];

  const text = [
    '<blockquote>',
    `╭━━━〔 ୨୧ 🌧️ COIN RAIN DROP 🌧️ ୨୧ 〕━━━╮`,
    `✦ Host: <b>${escapeHtml(drop.creatorName)}</b>`,
    `✦ Total Pool: <b>${drop.totalAmount.toLocaleString()}</b> coins · Remaining: <b>${drop.remainingAmount.toLocaleString()}</b>`,
    `✦ Slots Caught: <b>${claimedCount} / ${drop.totalSlots}</b>`,
    `✦ Status: <b>${isCompleted ? '✅ Completed' : '🟢 Live Drop'}</b>`,
    '',
    '✧ <b>Catchers:</b>',
    ...claimLines,
    '</blockquote>',
  ].join('\n');

  if (isCompleted) {
    return { text };
  }

  return {
    text,
    replyMarkup: {
      inline_keyboard: [
        [
          {
            text: `🌧️ Catch Coin Drop (${claimedCount}/${drop.totalSlots})`,
            callback_data: `cpro:rain:${drop.id}`,
          },
        ],
      ],
    },
  };
}

function buildBountyCard(bounty: GroupBountyRecord): {
  text: string;
  replyMarkup?: { inline_keyboard: Array<Array<{ text: string; callback_data: string }>> };
} {
  const statusLabel =
    bounty.status === 'awarded'
      ? `✅ Awarded to ${escapeHtml(bounty.winnerName || 'Winner')}`
      : bounty.status === 'cancelled'
        ? '❌ Cancelled (Escrow Refunded)'
        : '🟢 Open & Escrowed';

  const claimantLines =
    bounty.claimants.length > 0
      ? bounty.claimants
          .slice(-6)
          .map((c, idx) => `${idx + 1}. <b>${escapeHtml(c.name)}</b> (<code>${c.userId}</code>)`)
      : ['<i>No claimants yet. Tap 🎯 Claim Bounty below!</i>'];

  const text = [
    '<blockquote>',
    `╭━━━〔 ୨୧ 🎯 GROUP BOUNTY #${escapeHtml(bounty.id)} 🎯 ୨୧ 〕━━━╮`,
    `✦ Reward: <b>${bounty.rewardCoins.toLocaleString()} coins</b> (Escrowed)`,
    `✦ Host: <b>${escapeHtml(bounty.creatorName)}</b>`,
    `✦ Status: <b>${statusLabel}</b>`,
    '',
    `📋 <b>Task:</b>\n${escapeHtml(bounty.task)}`,
    '',
    `🙋 <b>Claimants (${bounty.claimants.length}):</b>`,
    ...claimantLines,
    bounty.status === 'open'
      ? '\n<i>Creator or Group Admin can tap Award below once verified.</i>'
      : '',
    '</blockquote>',
  ]
    .filter(Boolean)
    .join('\n');

  if (bounty.status !== 'open') {
    return { text };
  }

  const rows: Array<Array<{ text: string; callback_data: string }>> = [
    [{ text: '🎯 Claim Bounty', callback_data: `cpro:bounty:c:${bounty.id}` }],
  ];

  const recentClaimants = bounty.claimants.slice(-3);
  for (const claimant of recentClaimants) {
    const shortName = claimant.name.slice(0, 18);
    rows.push([
      {
        text: `✅ Award ${shortName}`,
        callback_data: `cpro:bounty:a:${bounty.id}:${claimant.userId}`,
      },
    ]);
  }

  rows.push([{ text: '↩️ Cancel & Refund Escrow', callback_data: `cpro:bounty:x:${bounty.id}` }]);

  return {
    text,
    replyMarkup: { inline_keyboard: rows },
  };
}

function buildConfessionCard(rec: ConfessionRecord): {
  text: string;
  replyMarkup: { inline_keyboard: Array<Array<{ text: string; callback_data: string }>> };
} {
  const counts = countReactions(rec);
  const text = [
    '<blockquote>',
    `╭━━━〔 ୨୧ 💌 ANONYMOUS NOTE #${rec.number} 💌 ୨୧ 〕━━━╮`,
    '',
    `“${escapeHtml(rec.text)}”`,
    '',
    `✧ <i>Sent anonymously via</i> <code>/confess &lt;message&gt;</code>`,
    '</blockquote>',
  ].join('\n');

  return {
    text,
    replyMarkup: {
      inline_keyboard: [
        [
          { text: `💖 Love (${counts.love})`, callback_data: `cpro:confess:r:${rec.id}:l` },
          { text: `🔥 Relatable (${counts.fire})`, callback_data: `cpro:confess:r:${rec.id}:f` },
          { text: `👏 Respect (${counts.respect})`, callback_data: `cpro:confess:r:${rec.id}:r` },
        ],
      ],
    },
  };
}

type BoxTier = 'bronze' | 'silver' | 'gold';

const MYSTERY_BOX_TIERS: Record<
  BoxTier,
  {
    label: string;
    emoji: string;
    price: number;
    minCoins: number;
    maxCoins: number;
    minXp: number;
    maxXp: number;
    lootPool: ReadonlyArray<{ title: string; weight: number; minRatio: number; maxRatio: number }>;
  }
> = {
  bronze: {
    label: 'Bronze Sakura Box',
    emoji: '🥉',
    price: 100,
    minCoins: 45,
    maxCoins: 320,
    minXp: 15,
    maxXp: 45,
    lootPool: [
      { title: '🌸 Sakura Petal Pouch', weight: 45, minRatio: 0.45, maxRatio: 0.95 },
      { title: '🎀 Lucky Ribbon Chest', weight: 35, minRatio: 1.0, maxRatio: 1.65 },
      { title: '✨ Neon Starlight Crate', weight: 15, minRatio: 1.75, maxRatio: 2.5 },
      { title: '👑 Mythic Crown Jackpot', weight: 5, minRatio: 2.6, maxRatio: 3.2 },
    ],
  },
  silver: {
    label: 'Silver Nova Box',
    emoji: '🥈',
    price: 300,
    minCoins: 140,
    maxCoins: 950,
    minXp: 35,
    maxXp: 90,
    lootPool: [
      { title: '🌙 Crescent Coin Satchel', weight: 42, minRatio: 0.47, maxRatio: 0.95 },
      { title: '💎 Crystal Fox Vault', weight: 36, minRatio: 1.05, maxRatio: 1.75 },
      { title: '⚡ Thunder Relic Box', weight: 16, minRatio: 1.85, maxRatio: 2.6 },
      { title: '🐉 Celestial Dragon Jackpot', weight: 6, minRatio: 2.7, maxRatio: 3.16 },
    ],
  },
  gold: {
    label: 'Gold Emperor Box',
    emoji: '🥇',
    price: 750,
    minCoins: 400,
    maxCoins: 2500,
    minXp: 80,
    maxXp: 200,
    lootPool: [
      { title: '🏮 Royal Lantern Casket', weight: 40, minRatio: 0.53, maxRatio: 0.98 },
      { title: '🔥 Phoenix Wing Treasury', weight: 36, minRatio: 1.08, maxRatio: 1.85 },
      { title: '🌠 Astral Monarch Chest', weight: 18, minRatio: 1.95, maxRatio: 2.75 },
      { title: '👑 KRISH Sovereign Jackpot', weight: 6, minRatio: 2.85, maxRatio: 3.33 },
    ],
  },
};

function rollMysteryBoxReward(tier: BoxTier): {
  itemTitle: string;
  coinsWon: number;
  xpWon: number;
  isJackpot: boolean;
} {
  const cfg = MYSTERY_BOX_TIERS[tier];
  const totalWeight = cfg.lootPool.reduce((acc, item) => acc + item.weight, 0);
  let cursor = crypto.randomInt(0, totalWeight);
  let picked = cfg.lootPool[0];
  for (const item of cfg.lootPool) {
    if (cursor < item.weight) {
      picked = item;
      break;
    }
    cursor -= item.weight;
  }
  const minVal = Math.max(cfg.minCoins, Math.round(cfg.price * picked.minRatio));
  const maxVal = Math.min(cfg.maxCoins, Math.max(minVal, Math.round(cfg.price * picked.maxRatio)));
  const coinsWon = crypto.randomInt(minVal, maxVal + 1);
  const xpWon = crypto.randomInt(cfg.minXp, cfg.maxXp + 1);
  const isJackpot = picked === cfg.lootPool[cfg.lootPool.length - 1];
  return { itemTitle: picked.title, coinsWon, xpWon, isJackpot };
}

function buildMysteryBoxHubKeyboard(): {
  inline_keyboard: Array<Array<{ text: string; callback_data: string }>>;
} {
  return {
    inline_keyboard: [
      [
        { text: '🥉 Bronze (100)', callback_data: 'cpro:box:bronze' },
        { text: '🥈 Silver (300)', callback_data: 'cpro:box:silver' },
        { text: '🥇 Gold (750)', callback_data: 'cpro:box:gold' },
      ],
    ],
  };
}

async function openMysteryBoxForUser(params: {
  user: { id: number | string; first_name?: string; last_name?: string; username?: string };
  tier: BoxTier;
}): Promise<{ ok: boolean; text: string; replyMarkup: { inline_keyboard: Array<Array<{ text: string; callback_data: string }>> }; toast: string }> {
  const cfg = MYSTERY_BOX_TIERS[params.tier];
  const uid = String(params.user.id);
  const nonce = `${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;

  const debit = await executeAtomicWalletChange({
    user: params.user,
    coinsDelta: -cfg.price,
    xpDelta: 0,
    txType: 'mystery_box_open',
    description: `Opened ${cfg.label} (-${cfg.price} coins)`,
    txKey: `mbox_buy:${uid}:${nonce}`,
    command: 'mysterybox',
  });

  if (!debit.ok) {
    return {
      ok: false,
      toast: debit.errorCode === 'insufficient_balance' ? 'Not enough coins!' : 'Unable to open box.',
      text: [
        '<blockquote>',
        `╭━━━〔 ୨୧ ${cfg.emoji} ${escapeHtml(cfg.label.toUpperCase())} ${cfg.emoji} ୨୧ 〕━━━╮`,
        `✦ Need <b>${cfg.price.toLocaleString()} coins</b> to open this box.`,
        `✦ Your Live Balance: <b>${debit.previousBalance.toLocaleString()} coins</b>`,
        '',
        '💡 <i>Earn coins via</i> <code>/dailyreward</code>, <code>/work</code>, <code>/luckynumber</code> <i>or group</i> <code>/rain</code>.',
        '</blockquote>',
      ].join('\n'),
      replyMarkup: buildMysteryBoxHubKeyboard(),
    };
  }

  const reward = rollMysteryBoxReward(params.tier);
  const credit = await executeAtomicWalletChange({
    user: params.user,
    coinsDelta: reward.coinsWon,
    xpDelta: reward.xpWon,
    txType: 'mystery_box_reward',
    description: `${cfg.label}: ${reward.itemTitle} (+${reward.coinsWon} coins, +${reward.xpWon} XP)`,
    txKey: `mbox_win:${uid}:${nonce}`,
    command: 'mysterybox',
  });

  const net = reward.coinsWon - cfg.price;
  const netLabel = net >= 0 ? `+${net.toLocaleString()}` : net.toLocaleString();

  boxPersistQueue = boxPersistQueue
    .then(async () => {
      const store = await readSettingJson<Record<string, MysteryBoxUserStats>>(
        MYSTERY_BOX_SETTING_KEY,
        {}
      );
      const prev = store[uid] || {
        opened: 0,
        totalSpent: 0,
        totalWon: 0,
        bestDrop: 0,
        lastTier: params.tier,
        updatedAt: new Date().toISOString(),
      };
      store[uid] = {
        opened: prev.opened + 1,
        totalSpent: prev.totalSpent + cfg.price,
        totalWon: prev.totalWon + reward.coinsWon,
        bestDrop: Math.max(prev.bestDrop, reward.coinsWon),
        lastTier: params.tier,
        updatedAt: new Date().toISOString(),
      };
      await writeSettingJson(MYSTERY_BOX_SETTING_KEY, store);
    })
    .catch(() => {});

  const finalBalance = credit.ok ? credit.newBalance : debit.newBalance;
  const lines = [
    '<blockquote>',
    `╭━━━〔 ୨୧ ${cfg.emoji} MYSTERY BOX OPENED ${cfg.emoji} ୨୧ 〕━━━╮`,
    `✦ Player: <b>${escapeHtml(getUserDisplayName(params.user))}</b>`,
    `✦ Box: <b>${escapeHtml(cfg.label)}</b> (<code>-${cfg.price} coins</code>)`,
    '',
    `${reward.isJackpot ? '🌟 <b>RARE JACKPOT DROP!</b>' : '🎁 <b>Unboxed Item:</b>'} <b>${escapeHtml(reward.itemTitle)}</b>`,
    `✧ Coins Won: <b>+${reward.coinsWon.toLocaleString()} coins</b> (Net: <b>${netLabel}</b>)`,
    `✧ XP Earned: <b>+${reward.xpWon} XP</b>${credit.leveledUp ? ` · 🆙 <b>LEVEL UP → Lv.${credit.newLevel}!</b>` : ''}`,
    `✧ New Balance: <b>${finalBalance.toLocaleString()} coins</b>`,
    '</blockquote>',
  ];

  return {
    ok: true,
    toast: `${reward.itemTitle} (+${reward.coinsWon} coins!)`,
    text: lines.join('\n'),
    replyMarkup: buildMysteryBoxHubKeyboard(),
  };
}

function buildLuckyNumberKeyboard(): {
  inline_keyboard: Array<Array<{ text: string; callback_data: string }>>;
} {
  return {
    inline_keyboard: [
      [
        { text: '1️⃣', callback_data: 'cpro:lucky:1' },
        { text: '2️⃣', callback_data: 'cpro:lucky:2' },
        { text: '3️⃣', callback_data: 'cpro:lucky:3' },
        { text: '4️⃣', callback_data: 'cpro:lucky:4' },
        { text: '5️⃣', callback_data: 'cpro:lucky:5' },
      ],
      [
        { text: '6️⃣', callback_data: 'cpro:lucky:6' },
        { text: '7️⃣', callback_data: 'cpro:lucky:7' },
        { text: '8️⃣', callback_data: 'cpro:lucky:8' },
        { text: '9️⃣', callback_data: 'cpro:lucky:9' },
        { text: '🔟', callback_data: 'cpro:lucky:10' },
      ],
    ],
  };
}

async function playLuckyNumberForUser(params: {
  user: { id: number | string; first_name?: string; last_name?: string; username?: string };
  pick: number;
}): Promise<{
  ok: boolean;
  text: string;
  replyMarkup: { inline_keyboard: Array<Array<{ text: string; callback_data: string }>> };
  toast: string;
}> {
  const stake = 20;
  const uid = String(params.user.id);
  const nonce = `${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;

  const debit = await executeAtomicWalletChange({
    user: params.user,
    coinsDelta: -stake,
    xpDelta: 0,
    txType: 'lucky_number_stake',
    description: `Lucky Number pick #${params.pick} (-${stake} coins)`,
    txKey: `lucky_stake:${uid}:${nonce}`,
    command: 'luckynumber',
  });

  if (!debit.ok) {
    return {
      ok: false,
      toast: 'Need 20 coins to play!',
      text: [
        '<blockquote>',
        '╭━━━〔 ୨୧ 🔢 LUCKY NUMBER (1–10) 🔢 ୨୧ 〕━━━╮',
        `✦ Entry Stake: <b>${stake} coins</b>`,
        `✦ Your Live Balance: <b>${debit.previousBalance.toLocaleString()} coins</b>`,
        '',
        '⚠️ <i>Not enough coins for this spin. Claim</i> <code>/dailyreward</code> <i>or</i> <code>/work</code> <i>first!</i>',
        '</blockquote>',
      ].join('\n'),
      replyMarkup: buildLuckyNumberKeyboard(),
    };
  }

  const winning = crypto.randomInt(1, 11);
  const diff = Math.abs(params.pick - winning);
  const coinsWon = diff === 0 ? 100 : diff === 1 ? 30 : 0;
  const xpWon = diff === 0 ? 35 : diff === 1 ? 15 : 8;

  const credit = await executeAtomicWalletChange({
    user: params.user,
    coinsDelta: coinsWon,
    xpDelta: xpWon,
    txType: coinsWon > 0 ? 'lucky_number_win' : 'lucky_number_xp',
    description: `Lucky Number result: picked ${params.pick}, rolled ${winning} (+${coinsWon} coins, +${xpWon} XP)`,
    txKey: `lucky_res:${uid}:${nonce}`,
    command: 'luckynumber',
    allowZeroCoinTx: true,
  });

  const finalBalance = credit.ok ? credit.newBalance : debit.newBalance;
  const outcomeTitle =
    diff === 0
      ? '🎯 <b>EXACT JACKPOT MATCH! (5× Payout)</b>'
      : diff === 1
        ? '✨ <b>CLOSE MATCH (±1 Bonus!)</b>'
        : '🍀 <b>Better Luck Next Spin!</b>';

  return {
    ok: true,
    toast:
      diff === 0
        ? `JACKPOT #${winning}! +100 coins!`
        : diff === 1
          ? `Close! Rolled #${winning} (+30 coins)`
          : `Rolled #${winning} (+${xpWon} XP)`,
    text: [
      '<blockquote>',
      '╭━━━〔 ୨୧ 🔢 LUCKY NUMBER RESULT 🔢 ୨୧ 〕━━━╮',
      `✦ Player: <b>${escapeHtml(getUserDisplayName(params.user))}</b>`,
      `✦ Your Pick: <b>#${params.pick}</b> · Drawn Number: <b>#${winning}</b>`,
      '',
      outcomeTitle,
      `✧ Coins Won: <b>+${coinsWon} coins</b> (Stake: -${stake})`,
      `✧ XP Earned: <b>+${xpWon} XP</b>${credit.leveledUp ? ` · 🆙 <b>Lv.${credit.newLevel}!</b>` : ''}`,
      `✧ Live Balance: <b>${finalBalance.toLocaleString()} coins</b>`,
      '',
      '<i>Tap any number 1–10 below to play again:</i>',
      '</blockquote>',
    ].join('\n'),
    replyMarkup: buildLuckyNumberKeyboard(),
  };
}

function pruneOldDrops(store: Record<string, CoinRainRecord>): Record<string, CoinRainRecord> {
  const entries = Object.entries(store);
  if (entries.length <= MAX_STORED_RAINS) return store;
  const sorted = entries.sort((a, b) => Date.parse(b[1].createdAt) - Date.parse(a[1].createdAt));
  return Object.fromEntries(sorted.slice(0, MAX_STORED_RAINS));
}

function pruneOldBounties(store: Record<string, GroupBountyRecord>): Record<string, GroupBountyRecord> {
  const entries = Object.entries(store);
  if (entries.length <= MAX_STORED_BOUNTIES) return store;
  const sorted = entries.sort((a, b) => Date.parse(b[1].createdAt) - Date.parse(a[1].createdAt));
  return Object.fromEntries(sorted.slice(0, MAX_STORED_BOUNTIES));
}

function pruneOldConfessions(store: ConfessionStore): ConfessionStore {
  const entries = Object.entries(store.items || {});
  if (entries.length <= MAX_STORED_CONFESSIONS) return store;
  const sorted = entries.sort((a, b) => b[1].number - a[1].number);
  return {
    nextNumber: store.nextNumber,
    items: Object.fromEntries(sorted.slice(0, MAX_STORED_CONFESSIONS)),
  };
}

async function handleClaimBountyAction(params: {
  bountyId: string;
  user: { id: number | string; first_name?: string; last_name?: string; username?: string };
  chatId: string;
}): Promise<{
  ok: boolean;
  toast: string;
  bounty?: GroupBountyRecord;
}> {
  const lockKey = `claim:${params.bountyId}`;
  if (inFlightBountyActions.has(lockKey)) {
    return { ok: false, toast: 'Busy, tap again in a second.' };
  }
  inFlightBountyActions.add(lockKey);

  try {
    const uid = String(params.user.id);
    const store = await readSettingJson<Record<string, GroupBountyRecord>>(BOUNTY_SETTING_KEY, {});
    const bounty = store[params.bountyId];
    if (!bounty) {
      return { ok: false, toast: 'Bounty not found or expired.' };
    }
    if (bounty.chatId !== params.chatId) {
      return { ok: false, toast: 'This bounty belongs to another chat.' };
    }
    if (bounty.status !== 'open') {
      return { ok: false, toast: `Bounty already ${bounty.status}.`, bounty };
    }
    if (bounty.creatorId === uid) {
      return { ok: false, toast: 'You cannot claim your own bounty!', bounty };
    }
    if (bounty.claimants.some((c) => c.userId === uid)) {
      return { ok: false, toast: 'You already claimed this bounty — wait for host approval!', bounty };
    }

    bounty.claimants.push({
      userId: uid,
      name: getUserDisplayName(params.user),
      claimedAt: new Date().toISOString(),
    });
    store[bounty.id] = bounty;
    await writeSettingJson(BOUNTY_SETTING_KEY, pruneOldBounties(store));
    return { ok: true, toast: 'Claim submitted! Host or Admin can award it now.', bounty };
  } finally {
    inFlightBountyActions.delete(lockKey);
  }
}

export async function handleCommunityProCommand(params: {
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
  const chatId = params.message.chat.id;
  const chatIdStr = String(chatId);
  const isGroup =
    params.message.chat.type === 'group' || params.message.chat.type === 'supergroup';
  const replyTo = isGroup ? params.message.message_id : undefined;
  const actor = params.message.from;

  const reply = async (
    text: string,
    replyMarkup?: Record<string, unknown>,
    reasonSuffix = cmd
  ) => {
    const sent = await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      replyToMessageId: replyTo,
      text,
      ...(replyMarkup ? { replyMarkup } : {}),
    });
    return {
      handled: sent.ok,
      failed: !sent.ok && !isPermanentTelegramSendError(sent),
      reason: `community_pro:${reasonSuffix}`,
      command: cmd,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  };

  if (!actor?.id) {
    return await reply('⚠️ <b>Unable to identify your Telegram user account.</b>');
  }

  // ------------------------------------------------------------------
  // 1. /rain <amount> [slots] — Group Coin Rain Drop
  // ------------------------------------------------------------------
  if (cmd === 'rain') {
    if (!isGroup) {
      return await reply(
        [
          '<blockquote>',
          '╭━━━〔 ୨୧ 🌧️ COIN RAIN DROP 🌧️ ୨୧ 〕━━━╮',
          '✦ Drop real coins into a group chat for members to catch live!',
          '',
          '📌 <b>Usage inside any Group:</b>',
          '<code>/rain &lt;coins&gt; [slots]</code>',
          '• Example: <code>/rain 250 5</code> (250 coins split across 5 members)',
          '• Minimum: <code>50 coins</code> · Slots: <code>2–25</code>',
          '</blockquote>',
        ].join('\n')
      );
    }

    const amount = Math.trunc(Number(params.args[0] || 0));
    const slots = params.args[1] ? Math.trunc(Number(params.args[1])) : 5;

    if (!Number.isFinite(amount) || amount < 50 || amount > 50_000) {
      return await reply(
        [
          '<blockquote>',
          '🌧️ <b>Usage:</b> <code>/rain &lt;amount&gt; [slots]</code>',
          '• Example: <code>/rain 200 5</code>',
          '• Amount: <code>50</code> to <code>50,000</code> coins · Slots: <code>2</code> to <code>25</code>',
          '</blockquote>',
        ].join('\n')
      );
    }
    if (!Number.isFinite(slots) || slots < 2 || slots > 25) {
      return await reply('⚠️ <b>Invalid slots:</b> Choose between <code>2</code> and <code>25</code> slots.');
    }
    if (amount < slots * 10) {
      return await reply(
        `⚠️ <b>Pool too small for ${slots} slots!</b> Each slot needs at least <code>10 coins</code> (minimum <code>${slots * 10}</code>).`
      );
    }

    const dropId = shortId('rn_');
    const debit = await executeAtomicWalletChange({
      user: actor,
      coinsDelta: -amount,
      xpDelta: 20,
      txType: 'coin_rain_host',
      description: `Hosted Coin Rain (${amount} coins / ${slots} slots) in ${params.message.chat.title || chatIdStr}`,
      txKey: `rain_drop:${dropId}`,
      relatedId: dropId,
      command: 'rain',
    });

    if (!debit.ok) {
      return await reply(
        [
          '<blockquote>',
          `⚠️ <b>Coin Rain Failed</b>`,
          `✦ ${escapeHtml(debit.errorMessage || 'Insufficient balance.')}`,
          `✦ Live Balance: <b>${debit.previousBalance.toLocaleString()} coins</b>`,
          '</blockquote>',
        ].join('\n')
      );
    }

    const nowMs = Date.now();
    const drop: CoinRainRecord = {
      id: dropId,
      chatId: chatIdStr,
      chatTitle: params.message.chat.title || 'Group',
      creatorId: String(actor.id),
      creatorName: getUserDisplayName(actor),
      totalAmount: amount,
      remainingAmount: amount,
      totalSlots: slots,
      claims: [],
      createdAt: new Date(nowMs).toISOString(),
      expiresAt: new Date(nowMs + RAIN_TTL_MS).toISOString(),
      closed: false,
    };

    await (rainPersistQueue = rainPersistQueue.then(async () => {
      const store = await readSettingJson<Record<string, CoinRainRecord>>(COIN_RAIN_SETTING_KEY, {});
      store[drop.id] = drop;
      await writeSettingJson(COIN_RAIN_SETTING_KEY, pruneOldDrops(store));
    }));

    const card = buildRainCard(drop);
    return await reply(card.text, card.replyMarkup, 'rain_created');
  }

  // ------------------------------------------------------------------
  // 2. /mysterybox [bronze|silver|gold] | /boxes — Anime Mystery Box
  // ------------------------------------------------------------------
  if (cmd === 'mysterybox' || cmd === 'boxes') {
    const tierArg = (params.args[0] || '').trim().toLowerCase() as BoxTier;
    if (cmd === 'mysterybox' && (tierArg === 'bronze' || tierArg === 'silver' || tierArg === 'gold')) {
      const opened = await openMysteryBoxForUser({ user: actor, tier: tierArg });
      return await reply(opened.text, opened.replyMarkup, `mysterybox_${tierArg}`);
    }

    const snapshot = await getLiveWalletSnapshot(actor);
    const boxStatsStore = await readSettingJson<Record<string, MysteryBoxUserStats>>(
      MYSTERY_BOX_SETTING_KEY,
      {}
    );
    const myStats = boxStatsStore[String(actor.id)];

    const text = [
      '<blockquote>',
      '╭━━━〔 ୨୧ 🎁 ANIME MYSTERY BOXES 🎁 ୨୧ 〕━━━╮',
      `✦ Player: <b>${escapeHtml(getUserDisplayName(actor))}</b>`,
      `✦ Live Balance: <b>${snapshot.currentBalance.toLocaleString()} coins</b>`,
      myStats
        ? `✦ Opened: <b>${myStats.opened}</b> · Best Drop: <b>${myStats.bestDrop.toLocaleString()} coins</b>`
        : '✦ Opened: <b>0 boxes yet</b>',
      '',
      '🥉 <b>Bronze Box</b> — <code>100 coins</code> → Win <b>45–320 coins</b> + XP',
      '🥈 <b>Silver Box</b> — <code>300 coins</code> → Win <b>140–950 coins</b> + XP',
      '🥇 <b>Gold Box</b> — <code>750 coins</code> → Win <b>400–2,500 coins</b> + XP',
      '',
      '<i>Tap a box tier below or run</i> <code>/mysterybox gold</code>:',
      '</blockquote>',
    ].join('\n');

    return await reply(text, buildMysteryBoxHubKeyboard(), 'mysterybox_hub');
  }

  // ------------------------------------------------------------------
  // 3. /bounty <coins> <task> | /bounties | /claimbounty <id>
  // ------------------------------------------------------------------
  if (cmd === 'bounty') {
    if (!isGroup) {
      return await reply(
        [
          '<blockquote>',
          '🎯 <b>Group Bounty System</b>',
          'Post escrowed coin bounties inside any group!',
          '• Create: <code>/bounty 250 Help welcome new members</code>',
          '• List active: <code>/bounties</code>',
          '• Claim: <code>/claimbounty &lt;id&gt;</code>',
          '</blockquote>',
        ].join('\n')
      );
    }

    const rewardCoins = Math.trunc(Number(params.args[0] || 0));
    const taskText = params.rawArgsText.replace(/^\s*\S+\s*/, '').trim();

    if (!Number.isFinite(rewardCoins) || rewardCoins < 25 || rewardCoins > 50_000 || taskText.length < 5) {
      return await reply(
        [
          '<blockquote>',
          '🎯 <b>Usage:</b> <code>/bounty &lt;coins&gt; &lt;task description&gt;</code>',
          '• Example: <code>/bounty 250 Share match highlights in group</code>',
          '• Reward: <code>25</code> to <code>50,000</code> coins · Task min 5 chars',
          '</blockquote>',
        ].join('\n')
      );
    }

    const bountyId = crypto.randomBytes(3).toString('hex');
    const debit = await executeAtomicWalletChange({
      user: actor,
      coinsDelta: -rewardCoins,
      xpDelta: 15,
      txType: 'bounty_escrow',
      description: `Escrowed group bounty #${bountyId} (${rewardCoins} coins)`,
      txKey: `bounty_escrow:${bountyId}`,
      relatedId: bountyId,
      command: 'bounty',
    });

    if (!debit.ok) {
      return await reply(
        [
          '<blockquote>',
          `⚠️ <b>Could Not Post Bounty</b>`,
          `✦ ${escapeHtml(debit.errorMessage || 'Insufficient coins for escrow.')}`,
          `✦ Live Balance: <b>${debit.previousBalance.toLocaleString()} coins</b>`,
          '</blockquote>',
        ].join('\n')
      );
    }

    const bounty: GroupBountyRecord = {
      id: bountyId,
      chatId: chatIdStr,
      chatTitle: params.message.chat.title || 'Group',
      creatorId: String(actor.id),
      creatorName: getUserDisplayName(actor),
      rewardCoins,
      task: taskText.slice(0, 220),
      status: 'open',
      claimants: [],
      createdAt: new Date().toISOString(),
    };

    await (bountyPersistQueue = bountyPersistQueue.then(async () => {
      const store = await readSettingJson<Record<string, GroupBountyRecord>>(BOUNTY_SETTING_KEY, {});
      store[bounty.id] = bounty;
      await writeSettingJson(BOUNTY_SETTING_KEY, pruneOldBounties(store));
    }));

    const card = buildBountyCard(bounty);
    return await reply(card.text, card.replyMarkup, 'bounty_created');
  }

  if (cmd === 'bounties') {
    const store = await readSettingJson<Record<string, GroupBountyRecord>>(BOUNTY_SETTING_KEY, {});
    const all = Object.values(store).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    const filtered = isGroup
      ? all.filter((b) => b.chatId === chatIdStr && b.status === 'open')
      : all.filter((b) => b.status === 'open').slice(0, 8);

    if (filtered.length === 0) {
      return await reply(
        [
          '<blockquote>',
          '╭━━━〔 ୨୧ 🎯 ACTIVE BOUNTIES 🎯 ୨୧ 〕━━━╮',
          isGroup
            ? '✦ No open bounties in this group right now.'
            : '✦ No open bounties found right now.',
          '',
          '💡 Create one in any group with:',
          '<code>/bounty 250 Bring 2 friends or win a duel</code>',
          '</blockquote>',
        ].join('\n')
      );
    }

    const shown = filtered.slice(0, 6);
    const lines = [
      '<blockquote>',
      `╭━━━〔 ୨୧ 🎯 OPEN GROUP BOUNTIES (${filtered.length}) 🎯 ୨୧ 〕━━━╮`,
      '',
      ...shown.map(
        (b, i) =>
          `${i + 1}. <b>#${escapeHtml(b.id)}</b> — <b>${b.rewardCoins.toLocaleString()} coins</b>\n` +
          `   📋 ${escapeHtml(b.task)}\n` +
          `   👤 Host: ${escapeHtml(b.creatorName)} · 🙋 Claimants: ${b.claimants.length}`
      ),
      '',
      '💡 Tap a bounty below or run <code>/claimbounty &lt;id&gt;</code>:',
      '</blockquote>',
    ];

    const buttons = shown.map((b) => [
      {
        text: `🎯 Claim #${b.id} (${b.rewardCoins} coins)`,
        callback_data: `cpro:bounty:c:${b.id}`,
      },
    ]);

    return await reply(lines.join('\n'), { inline_keyboard: buttons }, 'bounties_list');
  }

  if (cmd === 'claimbounty') {
    const bountyId = (params.args[0] || '').replace(/^#/, '').trim().toLowerCase();
    if (!bountyId) {
      return await reply('🎯 <b>Usage:</b> <code>/claimbounty &lt;bounty_id&gt;</code>\nSee active IDs with <code>/bounties</code>.');
    }

    const claimed = await handleClaimBountyAction({
      bountyId,
      user: actor,
      chatId: chatIdStr,
    });

    if (!claimed.ok || !claimed.bounty) {
      return await reply(`⚠️ <b>${escapeHtml(claimed.toast)}</b>`);
    }

    const card = buildBountyCard(claimed.bounty);
    return await reply(card.text, card.replyMarkup, 'bounty_claimed');
  }

  // ------------------------------------------------------------------
  // 4. /luckynumber [1-10] — Instant Lucky Number Game
  // ------------------------------------------------------------------
  if (cmd === 'luckynumber') {
    const pickRaw = params.args[0]?.trim();
    if (!pickRaw) {
      const snapshot = await getLiveWalletSnapshot(actor);
      const text = [
        '<blockquote>',
        '╭━━━〔 ୨୧ 🔢 LUCKY NUMBER (1–10) 🔢 ୨୧ 〕━━━╮',
        `✦ Player: <b>${escapeHtml(getUserDisplayName(actor))}</b>`,
        `✦ Live Balance: <b>${snapshot.currentBalance.toLocaleString()} coins</b>`,
        `✦ Entry Stake: <b>20 coins</b>`,
        '',
        '🏆 <b>Payouts:</b>',
        '• Exact Number Match: <b>100 coins (5×)</b> + <b>35 XP</b>',
        '• ±1 Adjacent Number: <b>30 coins</b> + <b>15 XP</b>',
        '• Any Spin: <b>+8 XP</b>',
        '',
        '<i>Pick a number 1–10 below or run</i> <code>/luckynumber 7</code>:',
        '</blockquote>',
      ].join('\n');
      return await reply(text, buildLuckyNumberKeyboard(), 'luckynumber_menu');
    }

    const pick = Math.trunc(Number(pickRaw));
    if (!Number.isFinite(pick) || pick < 1 || pick > 10) {
      return await reply('⚠️ <b>Choose a number from 1 to 10!</b> Example: <code>/luckynumber 7</code>');
    }

    const res = await playLuckyNumberForUser({ user: actor, pick });
    return await reply(res.text, res.replyMarkup, 'luckynumber_spin');
  }

  // ------------------------------------------------------------------
  // 5. /confess <message> — Safe Anonymous Group Note + Reactions
  // ------------------------------------------------------------------
  if (cmd === 'confess') {
    if (!isGroup) {
      return await reply(
        [
          '<blockquote>',
          '💌 <b>Anonymous Group Confessions & Notes</b>',
          'Use inside any group chat to post an anonymous note with live reaction buttons!',
          '• Usage: <code>/confess Your message here</code>',
          '<i>Links and @mentions are automatically stripped for group safety.</i>',
          '</blockquote>',
        ].join('\n')
      );
    }

    const cleaned = sanitizeConfessionText(params.rawArgsText || '');
    if (cleaned.length < 3) {
      return await reply(
        '💌 <b>Usage:</b> <code>/confess &lt;your anonymous message&gt;</code>\nMinimum 3 characters.'
      );
    }
    if (cleaned.length > 350) {
      return await reply('⚠️ <b>Message too long:</b> Keep anonymous notes under <code>350</code> characters.');
    }

    // Attempt silent deletion of trigger message if bot has delete rights
    await deleteTelegramMessage({
      chatId,
      messageId: params.message.message_id,
    }).catch(() => {});

    let createdRecord: ConfessionRecord | null = null;
    await (confessPersistQueue = confessPersistQueue.then(async () => {
      const store = await readSettingJson<ConfessionStore>(CONFESSION_SETTING_KEY, {
        nextNumber: 1,
        items: {},
      });
      const id = shortId('cf_');
      const num = Math.max(1, Number(store.nextNumber || 1));
      const rec: ConfessionRecord = {
        id,
        number: num,
        chatId: chatIdStr,
        text: cleaned,
        reactions: {},
        createdAt: new Date().toISOString(),
      };
      store.nextNumber = num + 1;
      store.items = store.items || {};
      store.items[id] = rec;
      createdRecord = rec;
      await writeSettingJson(CONFESSION_SETTING_KEY, pruneOldConfessions(store));
    }));

    if (!createdRecord) {
      return await reply('⚠️ <b>Could not post confession right now. Please try again.</b>');
    }

    const card = buildConfessionCard(createdRecord);
    const sent = await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      text: card.text,
      replyMarkup: card.replyMarkup,
    });
    return {
      handled: sent.ok,
      failed: !sent.ok && !isPermanentTelegramSendError(sent),
      reason: 'community_pro:confess_posted',
      command: cmd,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  return { handled: false, reason: 'community_pro_unmatched', command: cmd };
}

export async function handleCommunityProCallbackQuery(
  callback: TelegramCallbackQuery
): Promise<{ handled: boolean; failed?: boolean; reason: string }> {
  const data = callback.data || '';
  if (!data.startsWith('cpro:')) {
    return { handled: false, reason: 'not_cpro' };
  }

  const parts = data.split(':');
  const scope = parts[1] || '';
  const chatId = callback.message?.chat.id ?? callback.from.id;
  const messageId = callback.message?.message_id;
  const chatIdStr = String(chatId);
  const uid = String(callback.from.id);

  // ------------------------------------------------------------------
  // cpro:rain:<dropId>
  // ------------------------------------------------------------------
  if (scope === 'rain') {
    const dropId = parts[2] || '';
    const claimLockKey = `${dropId}:${uid}`;
    if (!dropId || inFlightRainClaims.has(claimLockKey)) {
      await answerTelegramCallbackQuery(callback.id, 'Processing your catch...');
      return { handled: true, reason: 'cpro_rain_inflight' };
    }
    inFlightRainClaims.add(claimLockKey);

    try {
      let toast = 'Rain caught!';
      let updatedDrop: CoinRainRecord | null = null;

      await (rainPersistQueue = rainPersistQueue.then(async () => {
        const store = await readSettingJson<Record<string, CoinRainRecord>>(COIN_RAIN_SETTING_KEY, {});
        const drop = store[dropId];
        if (!drop) {
          toast = 'This Coin Rain has expired or does not exist.';
          return;
        }
        if (drop.creatorId === uid) {
          toast = 'Hosts cannot catch their own Coin Rain!';
          return;
        }
        if (drop.claims.some((c) => c.userId === uid)) {
          toast = 'You already caught coins from this drop!';
          return;
        }
        if (drop.closed || drop.claims.length >= drop.totalSlots || drop.remainingAmount <= 0) {
          drop.closed = true;
          toast = 'All Coin Rain slots were already caught!';
          updatedDrop = drop;
          store[drop.id] = drop;
          await writeSettingJson(COIN_RAIN_SETTING_KEY, store);
          return;
        }
        if (Date.now() > Date.parse(drop.expiresAt)) {
          drop.closed = true;
          toast = 'This Coin Rain drop expired.';
          updatedDrop = drop;
          store[drop.id] = drop;
          await writeSettingJson(COIN_RAIN_SETTING_KEY, store);
          return;
        }

        const slotsLeft = drop.totalSlots - drop.claims.length;
        let share = drop.remainingAmount;
        if (slotsLeft > 1) {
          const minReserveOthers = (slotsLeft - 1) * 10;
          const maxForThis = Math.max(10, drop.remainingAmount - minReserveOthers);
          const avg = Math.max(10, Math.floor(drop.remainingAmount / slotsLeft));
          const upper = Math.min(maxForThis, Math.max(10, avg * 2));
          const lower = Math.min(upper, Math.max(10, Math.floor(avg * 0.55)));
          share = lower >= upper ? upper : crypto.randomInt(lower, upper + 1);
        }

        const credit = await executeAtomicWalletChange({
          user: callback.from,
          coinsDelta: share,
          xpDelta: 12,
          txType: 'coin_rain_claim',
          description: `Caught ${share} coins from ${drop.creatorName}'s Coin Rain`,
          txKey: `rain_claim:${drop.id}:${uid}`,
          relatedId: drop.id,
          command: 'rain',
        });

        if (!credit.ok) {
          toast = credit.duplicate ? 'Already claimed this Coin Rain!' : 'Could not credit coins right now.';
          return;
        }

        drop.claims.push({
          userId: uid,
          name: getUserDisplayName(callback.from),
          amount: share,
          claimedAt: new Date().toISOString(),
        });
        drop.remainingAmount = Math.max(0, drop.remainingAmount - share);
        if (drop.claims.length >= drop.totalSlots || drop.remainingAmount <= 0) {
          drop.closed = true;
        }
        store[drop.id] = drop;
        await writeSettingJson(COIN_RAIN_SETTING_KEY, pruneOldDrops(store));
        updatedDrop = drop;
        toast = `🌧️ You caught +${share} coins!`;
      }));

      if (updatedDrop && messageId && messageId > 0) {
        const card = buildRainCard(updatedDrop);
        await editTelegramMessageText({
          chatId,
          messageId,
          parseMode: 'HTML',
          text: card.text,
          ...(card.replyMarkup ? { replyMarkup: card.replyMarkup } : {}),
        }).catch(() => {});
      }

      await answerTelegramCallbackQuery(
        callback.id,
        toast,
        toast.includes('Hosts') || toast.includes('expired')
      );
      return { handled: true, reason: 'cpro_rain_callback' };
    } finally {
      inFlightRainClaims.delete(claimLockKey);
    }
  }

  // ------------------------------------------------------------------
  // cpro:box:<bronze|silver|gold>
  // ------------------------------------------------------------------
  if (scope === 'box') {
    const tier = (parts[2] || '') as BoxTier;
    if (tier !== 'bronze' && tier !== 'silver' && tier !== 'gold') {
      await answerTelegramCallbackQuery(callback.id, 'Unknown Mystery Box tier.');
      return { handled: true, reason: 'cpro_box_invalid' };
    }

    const res = await openMysteryBoxForUser({ user: callback.from, tier });
    if (messageId && messageId > 0) {
      const edited = await editTelegramMessageText({
        chatId,
        messageId,
        parseMode: 'HTML',
        text: res.text,
        replyMarkup: res.replyMarkup,
      });
      if (!edited) {
        await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          text: res.text,
          replyMarkup: res.replyMarkup,
        });
      }
    } else {
      await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        text: res.text,
        replyMarkup: res.replyMarkup,
      });
    }
    await answerTelegramCallbackQuery(callback.id, res.toast, !res.ok);
    return { handled: true, reason: `cpro_box_${tier}` };
  }

  // ------------------------------------------------------------------
  // cpro:lucky:<1..10>
  // ------------------------------------------------------------------
  if (scope === 'lucky') {
    const pick = Math.trunc(Number(parts[2] || 0));
    if (!Number.isFinite(pick) || pick < 1 || pick > 10) {
      await answerTelegramCallbackQuery(callback.id, 'Invalid number pick.');
      return { handled: true, reason: 'cpro_lucky_invalid' };
    }

    const res = await playLuckyNumberForUser({ user: callback.from, pick });
    if (messageId && messageId > 0) {
      const edited = await editTelegramMessageText({
        chatId,
        messageId,
        parseMode: 'HTML',
        text: res.text,
        replyMarkup: res.replyMarkup,
      });
      if (!edited) {
        await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          text: res.text,
          replyMarkup: res.replyMarkup,
        });
      }
    } else {
      await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        text: res.text,
        replyMarkup: res.replyMarkup,
      });
    }
    await answerTelegramCallbackQuery(callback.id, res.toast, !res.ok);
    return { handled: true, reason: 'cpro_lucky_spin' };
  }

  // ------------------------------------------------------------------
  // cpro:bounty:<c|a|x>:<bountyId>[:<winnerId>]
  // ------------------------------------------------------------------
  if (scope === 'bounty') {
    const subAction = parts[2] || '';
    const bountyId = parts[3] || '';
    const winnerIdArg = parts[4] || '';

    if (subAction === 'c') {
      const claimed = await handleClaimBountyAction({
        bountyId,
        user: callback.from,
        chatId: chatIdStr,
      });
      if (claimed.bounty && messageId && messageId > 0) {
        const card = buildBountyCard(claimed.bounty);
        await editTelegramMessageText({
          chatId,
          messageId,
          parseMode: 'HTML',
          text: card.text,
          ...(card.replyMarkup ? { replyMarkup: card.replyMarkup } : {}),
        }).catch(() => {});
      }
      await answerTelegramCallbackQuery(callback.id, claimed.toast, !claimed.ok);
      return { handled: true, reason: 'cpro_bounty_claim' };
    }

    if (subAction === 'a' || subAction === 'x') {
      const lockKey = `resolve:${bountyId}`;
      if (inFlightBountyActions.has(lockKey)) {
        await answerTelegramCallbackQuery(callback.id, 'Processing bounty action...');
        return { handled: true, reason: 'cpro_bounty_inflight' };
      }
      inFlightBountyActions.add(lockKey);

      try {
        let toast = 'Done!';
        let updatedBounty: GroupBountyRecord | null = null;

        await (bountyPersistQueue = bountyPersistQueue.then(async () => {
          const store = await readSettingJson<Record<string, GroupBountyRecord>>(BOUNTY_SETTING_KEY, {});
          const bounty = store[bountyId];
          if (!bounty) {
            toast = 'Bounty not found.';
            return;
          }
          if (bounty.status !== 'open') {
            toast = `Bounty already ${bounty.status}.`;
            updatedBounty = bounty;
            return;
          }

          const isCreator = bounty.creatorId === uid;
          const isGroupAdmin =
            isCreator ||
            isBotOwner(callback.from.id, callback.from.username) ||
            (await isAuthorizedTelegramAdmin(callback.from.id, callback.from.username)
              .then((r) => r.authorized)
              .catch(() => false)) ||
            (await isTelegramChatAdministrator(chatId, callback.from.id).catch(() => false));

          if (!isGroupAdmin) {
            toast = 'Only the Bounty Host or a Group Admin can resolve this bounty!';
            return;
          }

          if (subAction === 'x') {
            const refund = await executeAtomicWalletChange({
              user: { id: bounty.creatorId, first_name: bounty.creatorName },
              coinsDelta: bounty.rewardCoins,
              xpDelta: 0,
              txType: 'bounty_refund',
              description: `Refunded cancelled bounty #${bounty.id} (+${bounty.rewardCoins} coins)`,
              txKey: `bounty_refund:${bounty.id}`,
              relatedId: bounty.id,
              command: 'bounty',
            });
            if (!refund.ok && !refund.duplicate) {
              toast = 'Refund failed; try again.';
              return;
            }
            bounty.status = 'cancelled';
            bounty.resolvedAt = new Date().toISOString();
            store[bounty.id] = bounty;
            await writeSettingJson(BOUNTY_SETTING_KEY, pruneOldBounties(store));
            updatedBounty = bounty;
            toast = `Bounty cancelled & ${bounty.rewardCoins} coins refunded.`;
            return;
          }

          const claimant = bounty.claimants.find((c) => c.userId === winnerIdArg);
          if (!claimant) {
            toast = 'Claimant not found.';
            return;
          }

          const payout = await executeAtomicWalletChange({
            user: { id: claimant.userId, first_name: claimant.name },
            coinsDelta: bounty.rewardCoins,
            xpDelta: 40,
            txType: 'bounty_award',
            description: `Won bounty #${bounty.id}: ${bounty.task.slice(0, 80)}`,
            txKey: `bounty_award:${bounty.id}`,
            relatedId: bounty.id,
            command: 'bounty',
          });
          if (!payout.ok && !payout.duplicate) {
            toast = 'Payout failed; try again.';
            return;
          }

          bounty.status = 'awarded';
          bounty.winnerId = claimant.userId;
          bounty.winnerName = claimant.name;
          bounty.resolvedAt = new Date().toISOString();
          store[bounty.id] = bounty;
          await writeSettingJson(BOUNTY_SETTING_KEY, pruneOldBounties(store));
          updatedBounty = bounty;
          toast = `✅ Awarded ${bounty.rewardCoins} coins + 40 XP to ${claimant.name}!`;
        }));

        if (updatedBounty && messageId && messageId > 0) {
          const card = buildBountyCard(updatedBounty);
          await editTelegramMessageText({
            chatId,
            messageId,
            parseMode: 'HTML',
            text: card.text,
            ...(card.replyMarkup ? { replyMarkup: card.replyMarkup } : {}),
          }).catch(() => {});
        }
        await answerTelegramCallbackQuery(callback.id, toast, toast.startsWith('Only the'));
        return { handled: true, reason: `cpro_bounty_${subAction}` };
      } finally {
        inFlightBountyActions.delete(lockKey);
      }
    }
  }

  // ------------------------------------------------------------------
  // cpro:confess:r:<id>:<l|f|r>
  // ------------------------------------------------------------------
  if (scope === 'confess' && parts[2] === 'r') {
    const confId = parts[3] || '';
    const kind = (parts[4] || '') as ConfessionReactionKind;
    if (!confId || (kind !== 'l' && kind !== 'f' && kind !== 'r')) {
      await answerTelegramCallbackQuery(callback.id, 'Invalid reaction.');
      return { handled: true, reason: 'cpro_confess_invalid' };
    }

    const lockKey = `${confId}:${uid}`;
    if (inFlightConfessActions.has(lockKey)) {
      await answerTelegramCallbackQuery(callback.id, 'Updating reaction...');
      return { handled: true, reason: 'cpro_confess_inflight' };
    }
    inFlightConfessActions.add(lockKey);

    try {
      let toast = 'Reaction saved!';
      let updatedRec: ConfessionRecord | null = null;

      await (confessPersistQueue = confessPersistQueue.then(async () => {
        const store = await readSettingJson<ConfessionStore>(CONFESSION_SETTING_KEY, {
          nextNumber: 1,
          items: {},
        });
        const rec = store.items?.[confId];
        if (!rec) {
          toast = 'Confession card expired.';
          return;
        }
        rec.reactions = rec.reactions || {};
        if (rec.reactions[uid] === kind) {
          delete rec.reactions[uid];
          toast = 'Reaction removed';
        } else {
          rec.reactions[uid] = kind;
          toast = kind === 'l' ? '💖 Loved!' : kind === 'f' ? '🔥 Relatable!' : '👏 Respect!';
        }
        store.items[confId] = rec;
        await writeSettingJson(CONFESSION_SETTING_KEY, store);
        updatedRec = rec;
      }));

      if (updatedRec && messageId && messageId > 0) {
        const card = buildConfessionCard(updatedRec);
        await editTelegramMessageText({
          chatId,
          messageId,
          parseMode: 'HTML',
          text: card.text,
          replyMarkup: card.replyMarkup,
        }).catch(() => {});
      }

      await answerTelegramCallbackQuery(callback.id, toast);
      return { handled: true, reason: 'cpro_confess_react' };
    } finally {
      inFlightConfessActions.delete(lockKey);
    }
  }

  await answerTelegramCallbackQuery(callback.id, 'Action unavailable.');
  return { handled: true, reason: 'cpro_unknown' };
}
