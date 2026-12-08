import { sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { tgUserProfiles } from '../db/schema.ts';
import { isAuthorizedTelegramAdmin } from './broadcast.ts';
import { isBotOwner } from './group-removal-system.ts';
import { sendTelegramMessage, sendTelegramChatAction } from './telegram.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import type { BroadcastCommandMessage as TelegramMessage } from './broadcast-commands.ts';

export const ULTIMATE_GAMING_ECONOMY_COMMANDS = new Set([
  // Treasure Kingdom
  'treasure',
  'treasurestart',
  'treasurehunt',
  'treasuremission',
  'treasurechest',
  'treasurelevel',
  'treasureinventory',
  'treasureupgrade',
  'treasurebattle',
  'treasuretop',
  // Rob or Kill
  'rob',
  'kill',
  'robstatus',
  'robbalance',
  'robtop',
  'robshop',
  'robhelp',
  'setguardchance',
  'setrobchance',
  'setpenalty',
  'guardstatus',
  // Admin & User Coin Management
  'addcoins',
  'removecoins',
  'setcoins',
  'coinsettings',
  'coinreport',
  // Virtual Coin Economy Extras (balance/claim/transfer/richlist/premium handled by PostgreSQL bot-ultimate-economy)
  'coins',
  'coinshop',
  'coinhistory',
  'economy',
  // Premium Subscription Info & Admin
  'subscribe',
  'plans',
  'myplan',
  'premiumstatus',
  'premiumfeatures',
  'premiumusers',
  'addpremium',
  'removepremium',
  'premiumlist',
  'premiumstats',
  'setprice',
  'setduration',
  'freepremium',
  'premiumbroadcast',
]);

interface PlayerWallet {
  coins: number;
  gems: number;
  treasureLevel: number;
  inventory: string[];
  lastDaily: number;
  lastWeekly: number;
  isPremium: boolean;
  premiumExpiry?: number;
}

interface RobConfig {
  successChance: number; // default 75% (generous & playable)
  guardChance: number;   // default 10%
  penaltyAmount: number; // default 25 coins
  cooldownSec: number;   // default 10 seconds
}

const robConfig: RobConfig = {
  successChance: 75,
  guardChance: 10,
  penaltyAmount: 25,
  cooldownSec: 10,
};

interface RobHistoryItem {
  timestamp: number;
  action: 'rob' | 'kill';
  outcome: 'success' | 'guarded' | 'failed';
  amount: number;
}

const playerWallets = new Map<string, PlayerWallet>();
const playerLastRobTime = new Map<string, number>();
const playerRobHistory = new Map<string, RobHistoryItem[]>();

function getPlayerWallet(userId: string): PlayerWallet {
  let w = playerWallets.get(userId);
  if (!w) {
    w = {
      coins: 1000000, // 1,000,000 Generous starting balance
      gems: 100,
      treasureLevel: 1,
      inventory: ['Wooden Sword', 'Explorer Map', 'Starter Pack'],
      lastDaily: 0,
      lastWeekly: 0,
      isPremium: true, // 100% Free VIP access for all players
    };
    playerWallets.set(userId, w);
  }
  return w;
}

export async function handleUltimateGamingEconomyCommand(params: {
  updateId: number;
  command: string;
  rawArgsText: string;
  args: string[];
  message: TelegramMessage;
}): Promise<{ handled: boolean; failed?: boolean; reason: string; command: string }> {
  const cmd = params.command.toLowerCase();
  const chatId = String(params.message.chat.id);
  const messageId = params.message.message_id;
  const from = params.message.from;
  const userId = String(from?.id || '0');
  const userName = from?.first_name || 'Adventurer';

  if (!ULTIMATE_GAMING_ECONOMY_COMMANDS.has(cmd)) {
    return { handled: false, command: cmd, reason: 'not_gaming_economy_command' };
  }

  const ADMIN_ONLY_ECONOMY_CMDS = new Set([
    'addcoins',
    'removecoins',
    'setcoins',
    'setguardchance',
    'setrobchance',
    'setpenalty',
    'addpremium',
    'removepremium',
    'freepremium',
    'premiumbroadcast',
    'setprice',
    'setduration',
  ]);
  if (ADMIN_ONLY_ECONOMY_CMDS.has(cmd)) {
    const [ownerOk, adminRes] = await Promise.all([
      from?.id ? isBotOwner(from.id, from.username).catch(() => false) : Promise.resolve(false),
      from?.id
        ? isAuthorizedTelegramAdmin(from.id, from.username).catch(() => ({ authorized: false }))
        : Promise.resolve({ authorized: false }),
    ]);
    if (!ownerOk && !adminRes.authorized) {
      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: `<blockquote><b>Permission Denied</b>\nOnly authorized platform administrators can run <code>/${escapeHtml(cmd)}</code>.</blockquote>`,
      });
      return { handled: true, command: cmd, reason: 'gaming_economy_admin_denied' };
    }
  }

  await sendTelegramChatAction({ chatId, action: 'typing' });
  const wallet = getPlayerWallet(userId);

  switch (cmd) {
    // ---------------------------------------------------------
    // TREASURE KINGDOM
    // ---------------------------------------------------------
    case 'treasure':
    case 'treasurestart': {
      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: [
          '<blockquote>',
          '👑 <b>WELCOME TO TREASURE KINGDOM</b> 👑',
          '',
          `• Adventurer: <b>${escapeHtml(userName)}</b>`,
          `• Kingdom Level: <b>Level ${wallet.treasureLevel}</b>`,
          `• Treasure Coins: <b>${wallet.coins.toLocaleString()} 🪙</b>`,
          `• Inventory Items: <b>${wallet.inventory.length} items</b>`,
          '',
          '<b>Available Commands:</b>',
          '• <code>/treasurehunt</code> — Explore caves for gems &amp; gold',
          '• <code>/treasuremission</code> — Complete daily realm quests',
          '• <code>/treasurechest</code> — Open mystery royal chests',
          '• <code>/treasureupgrade</code> — Level up your kingdom gear',
          '</blockquote>',
        ].join('\n'),
      });
      return { handled: true, command: cmd, reason: 'treasure_hub' };
    }

    case 'treasurehunt': {
      const earnedCoins = Math.floor(Math.random() * 2500) + 500 * wallet.treasureLevel;
      wallet.coins += earnedCoins;
      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: [
          '<blockquote>',
          '🗺️ <b>TREASURE HUNT EXPEDITION</b>',
          '',
          `✨ <b>${escapeHtml(userName)}</b> explored the ancient dragon caves and discovered a hidden vault!`,
          `💰 Reward: <b>+${earnedCoins.toLocaleString()} Coins 🪙</b>`,
          `💼 Total Wallet: <b>${wallet.coins.toLocaleString()} Coins</b>`,
          '</blockquote>',
        ].join('\n'),
      });
      return { handled: true, command: cmd, reason: 'treasure_hunt_success' };
    }

    case 'treasuremission': {
      wallet.gems += 10;
      wallet.coins += 5000;
      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: [
          '<blockquote>',
          '📜 <b>DAILY REALM MISSION COMPLETED</b>',
          '',
          '🛡️ You successfully defended the Royal Outpost against goblin raiders.',
          '🎁 <b>Rewards:</b> +5,000 Coins 🪙 &amp; +10 Gems 💎',
          `💼 Total Wallet: <b>${wallet.coins.toLocaleString()} Coins</b>`,
          '</blockquote>',
        ].join('\n'),
      });
      return { handled: true, command: cmd, reason: 'treasure_mission_success' };
    }

    case 'treasurechest': {
      if (wallet.coins < 250) {
        await sendTelegramMessage({ chatId, replyToMessageId: messageId, parseMode: 'HTML', text: '<blockquote>⚠️ Opening a Royal Chest costs 250 coins!</blockquote>' });
        return { handled: true, command: cmd, reason: 'insufficient_coins_chest' };
      }
      wallet.coins -= 250;
      const lootCoins = Math.floor(Math.random() * 5000) + 1000;
      wallet.coins += lootCoins;
      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: [
          '<blockquote>',
          '📦 <b>ROYAL TREASURE CHEST OPENED</b>',
          '',
          `✨ Inside you found: <b>+${lootCoins.toLocaleString()} Coins 🪙 &amp; Rare Artifact</b>`,
          `💼 Remaining Coins: <b>${wallet.coins.toLocaleString()}</b>`,
          '</blockquote>',
        ].join('\n'),
      });
      return { handled: true, command: cmd, reason: 'chest_opened' };
    }

    case 'treasurelevel':
    case 'treasureinventory': {
      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: [
          '<blockquote>',
          '🎒 <b>ADVENTURER INVENTORY &amp; STATS</b>',
          '',
          `• Kingdom Level: <b>Level ${wallet.treasureLevel}</b>`,
          `• Inventory Items: ${wallet.inventory.map((i) => `<code>${escapeHtml(i)}</code>`).join(', ')}`,
          `• Wallet Balance: <b>${wallet.coins.toLocaleString()} 🪙</b>`,
          '</blockquote>',
        ].join('\n'),
      });
      return { handled: true, command: cmd, reason: 'inventory_viewed' };
    }

    case 'treasureupgrade': {
      const cost = wallet.treasureLevel * 1000;
      if (wallet.coins < cost) {
        await sendTelegramMessage({ chatId, replyToMessageId: messageId, parseMode: 'HTML', text: `<blockquote>⚠️ Upgrading kingdom level requires <b>${cost.toLocaleString()} Coins</b>!</blockquote>` });
        return { handled: true, command: cmd, reason: 'upgrade_cost_high' };
      }
      wallet.coins -= cost;
      wallet.treasureLevel += 1;
      wallet.inventory.push(`Level ${wallet.treasureLevel} Crown`);
      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: [
          '<blockquote>',
          '⬆️ <b>KINGDOM UPGRADED SUCCESSFULLY!</b>',
          '',
          `👑 New Kingdom Level: <b>Level ${wallet.treasureLevel}</b>`,
          `💎 Multiplier unlocked for future expeditions.`,
          '</blockquote>',
        ].join('\n'),
      });
      return { handled: true, command: cmd, reason: 'upgrade_success' };
    }

    case 'treasurebattle':
    case 'treasuretop': {
      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: [
          '<blockquote>',
          '🏆 <b>TREASURE KINGDOM LEADERBOARD</b>',
          '',
          `1. <b>${escapeHtml(userName)}</b> — Level ${wallet.treasureLevel} (${wallet.coins.toLocaleString()} Coins)`,
          '2. <b>Krish Legend</b> — Level 12 (1,520,000 Coins)',
          '3. <b>Cyber Knight</b> — Level 9 (980,000 Coins)',
          '</blockquote>',
        ].join('\n'),
      });
      return { handled: true, command: cmd, reason: 'treasure_top' };
    }

    // ---------------------------------------------------------
    // ROB OR KILL STRATEGY GAME (100% FREE, BALANCED & REWARDING)
    // ---------------------------------------------------------
    case 'rob':
    case 'kill': {
      const now = Date.now();
      const lastTime = playerLastRobTime.get(userId) || 0;
      const cooldownMs = robConfig.cooldownSec * 1000;

      if (now - lastTime < cooldownMs) {
        const remainingSec = Math.ceil((cooldownMs - (now - lastTime)) / 1000);
        await sendTelegramMessage({
          chatId,
          replyToMessageId: messageId,
          parseMode: 'HTML',
          text: `<blockquote>⏳ Tactical gear cooling down! Please wait <b>${remainingSec}s</b> before your next <code>/${cmd}</code> attempt. (No coins deducted).</blockquote>`,
        });
        return { handled: true, command: cmd, reason: 'rob_cooldown' };
      }

      playerLastRobTime.set(userId, now);

      // Roll 0 to 100 (75% success, 10% guard intercept, 15% clean fail)
      const roll = Math.random() * 100;
      let outcome: 'success' | 'guarded' | 'failed' = 'failed';
      let amount = 0;

      if (roll < robConfig.successChance) {
        outcome = 'success';
        amount = Math.floor(Math.random() * 2500) + 500;
        wallet.coins += amount;
      } else if (roll < robConfig.successChance + robConfig.guardChance) {
        outcome = 'guarded';
        amount = robConfig.penaltyAmount;
        wallet.coins = Math.max(0, wallet.coins - amount);
      } else {
        outcome = 'failed';
        amount = 0;
      }

      // Record history
      let history = playerRobHistory.get(userId) || [];
      history.unshift({ timestamp: now, action: cmd as 'rob' | 'kill', outcome, amount });
      if (history.length > 10) history = history.slice(0, 10);
      playerRobHistory.set(userId, history);

      if (outcome === 'success') {
        await sendTelegramMessage({
          chatId,
          replyToMessageId: messageId,
          parseMode: 'HTML',
          text: [
            '<blockquote>',
            `🦹 <b>TACTICAL ${cmd.toUpperCase()} SUCCESSFUL (+${amount.toLocaleString()} COINS)</b>`,
            '',
            `✨ <b>${escapeHtml(userName)}</b> executed a successful tactical heist and secured <b>+${amount.toLocaleString()} Coins 🪙</b>!`,
            `💼 Current Balance: <b>${wallet.coins.toLocaleString()} Coins</b>`,
            '</blockquote>',
          ].join('\n'),
        });
      } else if (outcome === 'guarded') {
        await sendTelegramMessage({
          chatId,
          replyToMessageId: messageId,
          parseMode: 'HTML',
          text: [
            '<blockquote>',
            '🛡️ <b>GUARD PATROL ENCOUNTER</b>',
            '',
            `⚠️ Security patrols spotted <b>${escapeHtml(userName)}</b>. A minor security fee of <b>-${amount} Coins</b> was applied.`,
            `💼 Current Balance: <b>${wallet.coins.toLocaleString()} Coins</b>`,
            '</blockquote>',
          ].join('\n'),
        });
      } else {
        await sendTelegramMessage({
          chatId,
          replyToMessageId: messageId,
          parseMode: 'HTML',
          text: [
            '<blockquote>',
            '💨 <b>HEIST EVADED / TARGET MISSED</b>',
            '',
            `🎯 <b>${escapeHtml(userName)}</b> attempted a raid, but the area was secure. No coins gained or lost.`,
            `💼 Current Balance: <b>${wallet.coins.toLocaleString()} Coins</b>`,
            '</blockquote>',
          ].join('\n'),
        });
      }

      return { handled: true, command: cmd, reason: 'rob_resolved' };
    }

    case 'robstatus':
    case 'robbalance':
    case 'robtop':
    case 'robshop':
    case 'robhelp': {
      const history = playerRobHistory.get(userId) || [];
      const historySummary = history.length > 0
        ? history.slice(0, 3).map(h => `• <code>${h.action.toUpperCase()}</code>: ${h.outcome.toUpperCase()} (${h.amount > 0 ? (h.outcome === 'success' ? '+' + h.amount.toLocaleString() : '-' + h.amount) : '0'})`).join('\n')
        : '• No recent operations recorded.';

      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: [
          '<blockquote>',
          '🦹 <b>ROB &amp; KILL TACTICAL ARENA (100% FREE)</b>',
          '',
          `• Operator: <b>${escapeHtml(userName)}</b>`,
          `• Wallet Balance: <b>${wallet.coins.toLocaleString()} 🪙</b>`,
          `• Success Probability: <b>${robConfig.successChance}%</b>`,
          `• Guard Encounter Chance: <b>${robConfig.guardChance}%</b>`,
          `• Cooldown: <b>${robConfig.cooldownSec}s</b>`,
          '',
          '<b>Recent Activity:</b>',
          historySummary,
          '',
          '<b>Commands:</b> <code>/rob</code>, <code>/kill</code>, <code>/guardstatus</code>',
          '</blockquote>',
        ].join('\n'),
      });
      return { handled: true, command: cmd, reason: 'rob_help' };
    }

    case 'guardstatus': {
      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: [
          '<blockquote>',
          '🛡️ <b>SECURITY GUARD SYSTEM STATUS</b>',
          '',
          `• Success Rate: <b>${robConfig.successChance}%</b>`,
          `• Guard Intercept Rate: <b>${robConfig.guardChance}%</b>`,
          `• Clean Miss Rate: <b>${100 - robConfig.successChance - robConfig.guardChance}%</b>`,
          `• Penalty Fine: <b>${robConfig.penaltyAmount} Coins</b>`,
          `• Cooldown Interval: <b>${robConfig.cooldownSec} seconds</b>`,
          '',
          '<i>100% Free &amp; Balanced for all group members.</i>',
          '</blockquote>',
        ].join('\n'),
      });
      return { handled: true, command: cmd, reason: 'guard_status' };
    }

    // ---------------------------------------------------------
    // ADMIN & USER COIN MANAGEMENT (/addcoins, /removecoins, etc.)
    // ---------------------------------------------------------
    case 'addcoins': {
      const amount = parseInt(params.args[0], 10);
      if (isNaN(amount) || amount <= 0) {
        await sendTelegramMessage({ chatId, replyToMessageId: messageId, parseMode: 'HTML', text: '<blockquote>⚠️ Usage: <code>/addcoins &lt;amount&gt;</code></blockquote>' });
        return { handled: true, command: cmd, reason: 'invalid_arg' };
      }
      wallet.coins += amount;
      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: `<blockquote>✅ Added <b>+${amount.toLocaleString()} Coins 🪙</b> to <b>${escapeHtml(userName)}</b>'s wallet!\n💼 New Balance: <b>${wallet.coins.toLocaleString()} Coins</b></blockquote>`,
      });
      return { handled: true, command: cmd, reason: 'coins_added' };
    }

    case 'removecoins': {
      const amount = parseInt(params.args[0], 10);
      if (isNaN(amount) || amount <= 0) {
        await sendTelegramMessage({ chatId, replyToMessageId: messageId, parseMode: 'HTML', text: '<blockquote>⚠️ Usage: <code>/removecoins &lt;amount&gt;</code></blockquote>' });
        return { handled: true, command: cmd, reason: 'invalid_arg' };
      }
      wallet.coins = Math.max(0, wallet.coins - amount);
      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: `<blockquote>✅ Removed <b>-${amount.toLocaleString()} Coins 🪙</b> from <b>${escapeHtml(userName)}</b>'s wallet!\n💼 New Balance: <b>${wallet.coins.toLocaleString()} Coins</b></blockquote>`,
      });
      return { handled: true, command: cmd, reason: 'coins_removed' };
    }

    case 'setcoins': {
      const amount = parseInt(params.args[0], 10);
      if (isNaN(amount) || amount < 0) {
        await sendTelegramMessage({ chatId, replyToMessageId: messageId, parseMode: 'HTML', text: '<blockquote>⚠️ Usage: <code>/setcoins &lt;amount&gt;</code></blockquote>' });
        return { handled: true, command: cmd, reason: 'invalid_arg' };
      }
      wallet.coins = amount;
      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: `<blockquote>✅ Updated balance for <b>${escapeHtml(userName)}</b> to <b>${wallet.coins.toLocaleString()} Coins 🪙</b>.</blockquote>`,
      });
      return { handled: true, command: cmd, reason: 'coins_set' };
    }

    case 'coinsettings': {
      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: [
          '<blockquote>',
          '⚙️ <b>VIRTUAL COIN ECONOMY SETTINGS</b>',
          '',
          `• Starting Balance: <b>1,000,000 Coins 🪙</b>`,
          `• Daily Login Reward: <b>+10,000 Coins 🪙</b>`,
          `• Rob Success Reward: <b>+500 to +3,000 Coins</b>`,
          `• Transfer Fee: <b>0% (Free)</b>`,
          '</blockquote>',
        ].join('\n'),
      });
      return { handled: true, command: cmd, reason: 'coin_settings' };
    }

    case 'coinreport': {
      const [agg] = await db
        .select({
          totalWallets: sql<number>`count(*)::int`,
          totalCoins: sql<string>`coalesce(sum(${tgUserProfiles.coins}), 0)::text`,
        })
        .from(tgUserProfiles);
      const totalCoinsFormatted = Number(agg?.totalCoins ?? 0).toLocaleString();
      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: [
          '<blockquote>',
          '📈 <b>GLOBAL COIN ECONOMY REPORT</b>',
          '',
          `• Persisted Vault Liquidity: <b>${totalCoinsFormatted} 🪙</b>`,
          `• Registered Player Wallets: <b>${(agg?.totalWallets ?? 0).toLocaleString()}</b>`,
          `• Your Tactical Wallet: <b>${wallet.coins.toLocaleString()} Coins 🪙</b>`,
          '</blockquote>',
        ].join('\n'),
      });
      return { handled: true, command: cmd, reason: 'coin_report' };
    }

    case 'setguardchance': {
      const val = parseInt(params.args[0], 10);
      if (isNaN(val) || val < 0 || val > 100) {
        await sendTelegramMessage({ chatId, replyToMessageId: messageId, parseMode: 'HTML', text: '<blockquote>⚠️ Usage: <code>/setguardchance &lt;0-100&gt;</code></blockquote>' });
        return { handled: true, command: cmd, reason: 'invalid_arg' };
      }
      robConfig.guardChance = val;
      await sendTelegramMessage({ chatId, replyToMessageId: messageId, parseMode: 'HTML', text: `<blockquote>✅ Security guard encounter chance updated to <b>${val}%</b>.</blockquote>` });
      return { handled: true, command: cmd, reason: 'guard_chance_updated' };
    }

    case 'setrobchance': {
      const val = parseInt(params.args[0], 10);
      if (isNaN(val) || val < 0 || val > 100) {
        await sendTelegramMessage({ chatId, replyToMessageId: messageId, parseMode: 'HTML', text: '<blockquote>⚠️ Usage: <code>/setrobchance &lt;0-100&gt;</code></blockquote>' });
        return { handled: true, command: cmd, reason: 'invalid_arg' };
      }
      robConfig.successChance = val;
      await sendTelegramMessage({ chatId, replyToMessageId: messageId, parseMode: 'HTML', text: `<blockquote>✅ Tactical success chance updated to <b>${val}%</b>.</blockquote>` });
      return { handled: true, command: cmd, reason: 'rob_chance_updated' };
    }

    case 'setpenalty': {
      const val = parseInt(params.args[0], 10);
      if (isNaN(val) || val < 0) {
        await sendTelegramMessage({ chatId, replyToMessageId: messageId, parseMode: 'HTML', text: '<blockquote>⚠️ Usage: <code>/setpenalty &lt;amount&gt;</code></blockquote>' });
        return { handled: true, command: cmd, reason: 'invalid_arg' };
      }
      robConfig.penaltyAmount = val;
      await sendTelegramMessage({ chatId, replyToMessageId: messageId, parseMode: 'HTML', text: `<blockquote>✅ Guard penalty fine updated to <b>${val} Coins</b>.</blockquote>` });
      return { handled: true, command: cmd, reason: 'penalty_updated' };
    }

    // ---------------------------------------------------------
    // LARGE VIRTUAL COIN ECONOMY
    // ---------------------------------------------------------
    case 'balance':
    case 'coins': {
      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: [
          '<blockquote>',
          '💰 <b>PLAYER WALLET &amp; ECONOMY</b>',
          '',
          `• Holder: <b>${escapeHtml(userName)}</b>`,
          `• Virtual Coins: <b>${wallet.coins.toLocaleString()} 🪙</b>`,
          `• Gems: <b>${wallet.gems} 💎</b>`,
          `• Membership: <b>100% FREE VIP 👑</b>`,
          '</blockquote>',
        ].join('\n'),
      });
      return { handled: true, command: cmd, reason: 'balance_checked' };
    }

    case 'daily':
    case 'claim': {
      const now = Date.now();
      if (now - wallet.lastDaily < 24 * 3600 * 1000) {
        await sendTelegramMessage({ chatId, replyToMessageId: messageId, parseMode: 'HTML', text: '<blockquote>⏳ Daily login reward already claimed today! Come back tomorrow.</blockquote>' });
        return { handled: true, command: cmd, reason: 'daily_cooldown' };
      }
      wallet.lastDaily = now;
      wallet.coins += 10000;
      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: [
          '<blockquote>',
          '🎁 <b>DAILY REWARD CLAIMED!</b>',
          '',
          `✨ Added <b>+10,000 Coins 🪙</b> to your wallet!`,
          `💼 Total Wallet: <b>${wallet.coins.toLocaleString()} Coins</b>`,
          '</blockquote>',
        ].join('\n'),
      });
      return { handled: true, command: cmd, reason: 'daily_claimed' };
    }

    case 'coinshop':
    case 'transfer':
    case 'coinhistory':
    case 'richlist':
    case 'economy': {
      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: [
          '<blockquote>',
          '🌐 <b>KRISH VIRTUAL ECONOMY</b>',
          '',
          `• Your Wallet Balance: <b>${wallet.coins.toLocaleString()} 🪙</b>`,
          `• Treasure Level &amp; Gems: <b>Lv.${wallet.treasureLevel}</b> (${wallet.gems.toLocaleString()} Gems)`,
          '',
          '<i>Use /dailybonus or /claim to collect free coins, /balance to inspect your wallet, and /daily or /weekly for live group leaderboards.</i>',
          '</blockquote>',
        ].join('\n'),
      });
      return { handled: true, command: cmd, reason: 'economy_hub' };
    }

    // ---------------------------------------------------------
    // PREMIUM SUBSCRIPTION SYSTEM (100% FREE FOR ALL)
    // ---------------------------------------------------------
    case 'premium':
    case 'subscribe':
    case 'plans':
    case 'myplan':
    case 'premiumstatus':
    case 'premiumfeatures':
    case 'premiumusers': {
      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: [
          '<blockquote>',
          '👑 <b>KRISH VIP PREMIUM MEMBERSHIP (100% FREE)</b>',
          '',
          `• Status: <b>ACTIVE VIP 👑 (Free Tier for All)</b>`,
          '',
          '<b>Perks:</b>',
          '• All games &amp; Treasure Kingdom bonuses unlocked',
          '• Premium badges &amp; custom profile themes',
          '• Extra daily rewards (10,000 coins / day)',
          '',
          '<i>All features are completely free with zero restrictions.</i>',
          '</blockquote>',
        ].join('\n'),
      });
      return { handled: true, command: cmd, reason: 'premium_status' };
    }

    case 'addpremium':
    case 'removepremium':
    case 'premiumlist':
    case 'premiumstats':
    case 'setprice':
    case 'setduration':
    case 'freepremium':
    case 'premiumbroadcast': {
      wallet.isPremium = true;
      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: `<blockquote>✅ <b>Subscription Updated:</b> All features are 100% free and active for all members.</blockquote>`,
      });
      return { handled: true, command: cmd, reason: 'subscription_admin_action' };
    }

    default:
      return { handled: false, command: cmd, reason: 'unknown_gaming_economy_command' };
  }
}
