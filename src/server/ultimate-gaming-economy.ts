import crypto from 'crypto';
import { desc, eq, or, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { telegramStarsPayments, tgUserProfiles } from '../db/schema.ts';
import { writeAuditLog } from '../db/users.ts';
import { isAuthorizedTelegramAdmin } from './broadcast.ts';
import { isBotOwner } from './group-removal-system.ts';
import { sendTelegramMessage, sendTelegramChatAction } from './telegram.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import { ALL_BOT_COMMAND_NAMES } from './bot-registry.ts';
import {
  computeLiveLevelProgress,
  ensureLiveEconomyProfile,
  executeAtomicWalletChange,
  formatTransactionCompletedCard,
  getEconomyConfig,
  getLiveWalletSnapshot,
  saveEconomyConfig,
} from './economy-ledger-engine.ts';
import { handleEconomyRepairCommand } from './economy-repair-commands.ts';
import {
  activateMemberPaidSubscription,
  buildPaidPlansKeyboard,
  checkMemberPaidAccess,
  getPaidMembershipConfig,
  listActivePaidMembers,
  revokeMemberPaidSubscription,
  savePaidMembershipConfig,
} from './paid-membership.ts';
import type { BroadcastCommandMessage as TelegramMessage } from './broadcast-commands.ts';

export const ULTIMATE_GAMING_ECONOMY_COMMANDS = new Set([
  // Treasure Kingdom (backed by real PostgreSQL wallet & ledger)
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
  // Rob Challenge Config & Aliases (core /rob, /robstatus, /robhelp, /robhistory handled by economy-repair-commands)
  'rob',
  'robstatus',
  'robbalance',
  'robtop',
  'robshop',
  'robhelp',
  'setguardchance',
  'setrobchance',
  'setpenalty',
  'guardstatus',
  // Admin & User Coin Management (atomic PostgreSQL ledger + audit log)
  'addcoins',
  'removecoins',
  'setcoins',
  'coinsettings',
  'coinreport',
  // Virtual Coin Economy Extras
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
  'plan',
  'free',
  'mystatus',
  'upgrade',
  'myexpiry',
  'premiumhelp',
  'setpremium',
  'freeusers',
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

async function resolveAdminCoinTarget(params: {
  message: TelegramMessage;
  args: string[];
}): Promise<{
  target: { id: string; first_name?: string; username?: string };
  amountArg: string | undefined;
}> {
  const from = params.message.from;
  const replied = params.message.reply_to_message?.from;

  // Reply to a user: `/addcoins 500`
  if (replied && !replied.is_bot) {
    return {
      target: {
        id: String(replied.id),
        first_name: replied.first_name || 'Member',
        username: replied.username,
      },
      amountArg: params.args[0],
    };
  }

  // Two args: `/addcoins @username 500` or `/addcoins 123456 500`
  if (params.args.length >= 2) {
    const rawTarget = params.args[0].replace(/^@/, '').trim();
    const [found] = await db
      .select()
      .from(tgUserProfiles)
      .where(
        or(
          eq(tgUserProfiles.telegramUserId, rawTarget),
          sql`lower(${tgUserProfiles.username}) = ${rawTarget.toLowerCase()}`
        )
      )
      .limit(1);
    if (found) {
      return {
        target: {
          id: found.telegramUserId,
          first_name: found.firstName,
          username: found.username || undefined,
        },
        amountArg: params.args[1],
      };
    }
    if (/^\d{3,20}$/.test(rawTarget)) {
      return {
        target: { id: rawTarget, first_name: `User ${rawTarget}` },
        amountArg: params.args[1],
      };
    }
  }

  // Single arg: applies to the invoking admin's own persisted wallet
  return {
    target: {
      id: String(from?.id || '0'),
      first_name: from?.first_name || 'Admin',
      username: from?.username,
    },
    amountArg: params.args[0],
  };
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
    'setpremium',
    'freeusers',
    'premiumlist',
    'premiumusers',
    'premiumstats',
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

  // Delegate core repaired wallet/rob/ledger aliases straight to the PostgreSQL economy repair engine
  if (cmd === 'coins' || cmd === 'robbalance') {
    const delegated = await handleEconomyRepairCommand({
      updateId: params.updateId,
      command: 'balance',
      rawArgsText: params.rawArgsText,
      args: params.args,
      message: params.message,
    });
    return { handled: delegated.handled, failed: delegated.failed, command: cmd, reason: delegated.reason };
  }
  if (cmd === 'coinhistory') {
    const delegated = await handleEconomyRepairCommand({
      updateId: params.updateId,
      command: 'transactions',
      rawArgsText: params.rawArgsText,
      args: params.args,
      message: params.message,
    });
    return { handled: delegated.handled, failed: delegated.failed, command: cmd, reason: delegated.reason };
  }
  if (cmd === 'rob' || cmd === 'robstatus' || cmd === 'robhelp') {
    const delegated = await handleEconomyRepairCommand({
      updateId: params.updateId,
      command: cmd,
      rawArgsText: params.rawArgsText,
      args: params.args,
      message: params.message,
    });
    return { handled: delegated.handled, failed: delegated.failed, command: cmd, reason: delegated.reason };
  }

  const profile = from
    ? await ensureLiveEconomyProfile({
        id: from.id,
        first_name: from.first_name,
        last_name: from.last_name,
        username: from.username,
      })
    : null;
  const liveLevel = computeLiveLevelProgress(profile?.xp ?? 0);
  const invList = Array.isArray(profile?.inventoryJson) ? profile.inventoryJson : [];

  switch (cmd) {
    // ---------------------------------------------------------
    // TREASURE KINGDOM (100% REAL POSTGRESQL WALLET & LEDGER)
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
          `• Kingdom Level: <b>Level ${liveLevel.level}</b> (${liveLevel.xp.toLocaleString()} XP)`,
          `• Live Wallet Balance: <b>$${(profile?.coins ?? 0).toLocaleString()}</b>`,
          `• Inventory Items: <b>${invList.length} item(s)</b>`,
          '',
          '<b>Available Commands:</b>',
          '• <code>/treasurehunt</code> — Explore vaults for coins &amp; XP (15m cooldown)',
          '• <code>/treasuremission</code> — Complete daily realm quest',
          '• <code>/treasurechest</code> — Open a mystery royal chest ($250 entry)',
          '• <code>/treasuretop</code> — Real database richest adventurers',
          '</blockquote>',
        ].join('\n'),
      });
      return { handled: true, command: cmd, reason: 'treasure_hub' };
    }

    case 'treasurehunt': {
      if (!from || !profile) {
        return { handled: true, command: cmd, reason: 'missing_user' };
      }
      const cooldownMs = 15 * 60 * 1000;
      const lastWork = profile.lastWorkAt ? new Date(profile.lastWorkAt).getTime() : 0;
      if (lastWork && Date.now() - lastWork < cooldownMs) {
        const minsLeft = Math.ceil((cooldownMs - (Date.now() - lastWork)) / 60000);
        await sendTelegramMessage({
          chatId,
          replyToMessageId: messageId,
          parseMode: 'HTML',
          text: `<blockquote>⏳ Your expedition team is resting! Try <code>/treasurehunt</code> again in <b>${minsLeft} minute(s)</b>.</blockquote>`,
        });
        return { handled: true, command: cmd, reason: 'treasure_hunt_cooldown' };
      }

      const earnedCoins = crypto.randomInt(75, 226) + Math.min(250, liveLevel.level * 15);
      const earnedXp = 25;
      const res = await executeAtomicWalletChange({
        user: from,
        coinsDelta: earnedCoins,
        xpDelta: earnedXp,
        txType: 'Game Reward',
        description: `Treasure Hunt expedition reward (Lv.${liveLevel.level})`,
        txKey: `treasurehunt:${params.updateId}:${userId}`,
        command: 'treasurehunt',
        extraProfilePatch: { lastWorkAt: new Date() },
      });

      if (!res.ok) {
        await sendTelegramMessage({
          chatId,
          replyToMessageId: messageId,
          parseMode: 'HTML',
          text: `<blockquote>❌ <b>Expedition Failed</b>\n${escapeHtml(res.errorMessage || 'Database transaction failed.')}</blockquote>`,
        });
        return { handled: true, failed: true, command: cmd, reason: res.errorCode || 'treasure_hunt_failed' };
      }

      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: formatTransactionCompletedCard({
          title: 'TREASURE HUNT EXPEDITION',
          previousBalance: res.previousBalance,
          earned: res.earned,
          spent: res.spent,
          newBalance: res.newBalance,
          txId: res.txId,
          xpGained: res.xpGained,
          leveledUp: res.leveledUp,
          newLevel: res.newLevel,
          levelUpBonusCoins: res.levelUpBonusCoins,
          extraLines: [`🗺️ <b>${escapeHtml(userName)}</b> explored the ancient dragon vault!`],
        }),
      });
      return { handled: true, command: cmd, reason: 'treasure_hunt_success' };
    }

    case 'treasuremission': {
      if (!from || !profile) {
        return { handled: true, command: cmd, reason: 'missing_user' };
      }
      const todayUtc = new Date().toISOString().slice(0, 10);
      const rewardCoins = 300;
      const rewardXp = 40;
      const res = await executeAtomicWalletChange({
        user: from,
        coinsDelta: rewardCoins,
        xpDelta: rewardXp,
        txType: 'Game Reward',
        description: `Daily Treasure Mission (${todayUtc})`,
        txKey: `treasuremission:${userId}:${todayUtc}`,
        command: 'treasuremission',
      });

      if (res.duplicate) {
        await sendTelegramMessage({
          chatId,
          replyToMessageId: messageId,
          parseMode: 'HTML',
          text: `<blockquote>⏳ You already completed today's <b>Treasure Mission</b> (${todayUtc} UTC)! Come back tomorrow.</blockquote>`,
        });
        return { handled: true, command: cmd, reason: 'treasure_mission_duplicate' };
      }
      if (!res.ok) {
        await sendTelegramMessage({
          chatId,
          replyToMessageId: messageId,
          parseMode: 'HTML',
          text: `<blockquote>❌ <b>Mission Error</b>\n${escapeHtml(res.errorMessage || 'Transaction failed.')}</blockquote>`,
        });
        return { handled: true, failed: true, command: cmd, reason: res.errorCode || 'treasure_mission_failed' };
      }

      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: formatTransactionCompletedCard({
          title: 'DAILY REALM MISSION COMPLETED',
          previousBalance: res.previousBalance,
          earned: res.earned,
          spent: res.spent,
          newBalance: res.newBalance,
          txId: res.txId,
          xpGained: res.xpGained,
          leveledUp: res.leveledUp,
          newLevel: res.newLevel,
          levelUpBonusCoins: res.levelUpBonusCoins,
          extraLines: ['🛡️ You defended the Royal Outpost against raiders!'],
        }),
      });
      return { handled: true, command: cmd, reason: 'treasure_mission_success' };
    }

    case 'treasurechest': {
      if (!from || !profile) {
        return { handled: true, command: cmd, reason: 'missing_user' };
      }
      const entryCost = 250;
      if (profile.coins < entryCost) {
        await sendTelegramMessage({
          chatId,
          replyToMessageId: messageId,
          parseMode: 'HTML',
          text: `<blockquote>⚠️ Opening a Royal Chest costs <b>$${entryCost.toLocaleString()}</b>, and your live balance is <b>$${profile.coins.toLocaleString()}</b>.</blockquote>`,
        });
        return { handled: true, command: cmd, reason: 'insufficient_coins_chest' };
      }

      const lootCoins = crypto.randomInt(100, 501);
      const netDelta = lootCoins - entryCost;
      const res = await executeAtomicWalletChange({
        user: from,
        coinsDelta: netDelta,
        xpDelta: 20,
        txType: netDelta >= 0 ? 'Game Reward' : 'Game Loss',
        description: `Royal Chest ($${entryCost} entry -> $${lootCoins} loot)`,
        txKey: `treasurechest:${params.updateId}:${userId}`,
        command: 'treasurechest',
        allowZeroCoinTx: true,
      });

      if (!res.ok) {
        await sendTelegramMessage({
          chatId,
          replyToMessageId: messageId,
          parseMode: 'HTML',
          text: `<blockquote>❌ <b>Chest Error</b>\n${escapeHtml(res.errorMessage || 'Transaction failed.')}</blockquote>`,
        });
        return { handled: true, failed: true, command: cmd, reason: res.errorCode || 'chest_failed' };
      }

      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: formatTransactionCompletedCard({
          title: 'ROYAL TREASURE CHEST OPENED',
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
            `📦 Entry Cost: <b>$${entryCost.toLocaleString()}</b> · Chest Loot: <b>$${lootCoins.toLocaleString()}</b>`,
          ],
        }),
      });
      return { handled: true, command: cmd, reason: 'chest_opened' };
    }

    case 'treasurelevel':
    case 'treasureinventory': {
      const invSummary =
        invList.length > 0
          ? invList.map((i) => `<code>${escapeHtml(i.emoji || '🎁')} ${escapeHtml(i.name)} ×${i.qty}</code>`).join(', ')
          : '<i>No items yet — visit /shop!</i>';
      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: [
          '<blockquote>',
          '🎒 <b>ADVENTURER INVENTORY &amp; STATS</b>',
          '',
          `• Live Level: <b>Level ${liveLevel.level}</b> (${liveLevel.progressPct}% to Lv.${liveLevel.level + 1})`,
          `• Live XP: <b>${liveLevel.xp.toLocaleString()} / ${liveLevel.nextLevelXp.toLocaleString()} XP</b>`,
          `• Live Balance: <b>$${(profile?.coins ?? 0).toLocaleString()}</b>`,
          `• Inventory: ${invSummary}`,
          '</blockquote>',
        ].join('\n'),
      });
      return { handled: true, command: cmd, reason: 'inventory_viewed' };
    }

    case 'treasureupgrade': {
      if (!from || !profile) {
        return { handled: true, command: cmd, reason: 'missing_user' };
      }
      const cost = Math.max(500, liveLevel.level * 500);
      const xpBoost = 120;
      const res = await executeAtomicWalletChange({
        user: from,
        coinsDelta: -cost,
        xpDelta: xpBoost,
        txType: 'Spend',
        description: `Kingdom Gear Upgrade (+${xpBoost} XP)`,
        txKey: `treasureupgrade:${params.updateId}:${userId}`,
        command: 'treasureupgrade',
      });

      if (!res.ok) {
        await sendTelegramMessage({
          chatId,
          replyToMessageId: messageId,
          parseMode: 'HTML',
          text: `<blockquote>⚠️ Upgrading kingdom gear costs <b>$${cost.toLocaleString()}</b>.\n${escapeHtml(res.errorMessage || 'Insufficient balance.')}</blockquote>`,
        });
        return { handled: true, command: cmd, reason: res.errorCode || 'upgrade_cost_high' };
      }

      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: formatTransactionCompletedCard({
          title: 'KINGDOM GEAR UPGRADED',
          previousBalance: res.previousBalance,
          earned: res.earned,
          spent: res.spent,
          newBalance: res.newBalance,
          txId: res.txId,
          xpGained: res.xpGained,
          leveledUp: res.leveledUp,
          newLevel: res.newLevel,
          levelUpBonusCoins: res.levelUpBonusCoins,
          extraLines: [`👑 Current Level: <b>Level ${res.newLevel}</b>`],
        }),
      });
      return { handled: true, command: cmd, reason: 'upgrade_success' };
    }

    case 'treasurebattle':
    case 'treasuretop':
    case 'robtop': {
      const leaders = await db
        .select()
        .from(tgUserProfiles)
        .orderBy(desc(tgUserProfiles.coins), desc(tgUserProfiles.xp))
        .limit(10);
      const rows = leaders.map((u, idx) => {
        const lv = computeLiveLevelProgress(u.xp).level;
        const medal = idx === 0 ? '👑' : idx === 1 ? '🥈' : idx === 2 ? '🥉' : `<b>#${idx + 1}</b>`;
        return `${medal} <b>${escapeHtml(u.nickname || u.firstName)}</b> — Lv.${lv} (<b>$${u.coins.toLocaleString()}</b>)`;
      });
      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: [
          '<blockquote>',
          '🏆 <b>LIVE ECONOMY LEADERBOARD</b>',
          '',
          ...(rows.length > 0 ? rows : ['<i>No persisted wallets found yet.</i>']),
          '',
          '<i>Live database ranking — zero placeholder entries.</i>',
          '</blockquote>',
        ].join('\n'),
      });
      return { handled: true, command: cmd, reason: 'treasure_top' };
    }

    case 'robshop':
    case 'coinshop': {
      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: [
          '<blockquote>',
          '🛒 <b>KRISH ECONOMY SHOP</b>',
          '',
          `• Your Live Balance: <b>$${(profile?.coins ?? 0).toLocaleString()}</b>`,
          '',
          'Run <code>/shop</code> to browse items and <code>/buy &lt;item_key&gt;</code> to purchase with atomic ledger verification.',
          '</blockquote>',
        ].join('\n'),
      });
      return { handled: true, command: cmd, reason: 'coin_shop_redirect' };
    }

    case 'guardstatus': {
      const cfg = await getEconomyConfig();
      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: [
          '<blockquote>',
          '🛡️ <b>OPT-IN ROB CHALLENGE SETTINGS (LIVE DB)</b>',
          '',
          `• Opt-In Required: <b>YES (Both Challenger &amp; Target)</b>`,
          `• Success Probability: <b>${cfg.robSuccessChance}%</b>`,
          `• Guard Intercept Chance: <b>${cfg.robGuardChance}%</b> (Fine: <b>$${cfg.robGuardPenalty.toLocaleString()}</b>)`,
          `• Max Stake: <b>$${cfg.robMaxStake.toLocaleString()}</b> (max ${cfg.robMaxTargetPct}% of target balance)`,
          `• Cooldown: <b>${cfg.robCooldownSeconds}s</b> · Repeat-Target Lock: <b>${cfg.robRepeatTargetCooldownSeconds}s</b>`,
          '',
          '<i>Use <code>/rob optin</code> to participate or <code>/robhelp</code> for full rules.</i>',
          '</blockquote>',
        ].join('\n'),
      });
      return { handled: true, command: cmd, reason: 'guard_status' };
    }

    // ---------------------------------------------------------
    // ADMIN COIN MANAGEMENT (ATOMIC POSTGRESQL + AUDIT LOG)
    // ---------------------------------------------------------
    case 'addcoins': {
      const { target, amountArg } = await resolveAdminCoinTarget({ message: params.message, args: params.args });
      const amount = Math.floor(Number(amountArg));
      if (!Number.isSafeInteger(amount) || amount <= 0 || amount > 100_000_000) {
        await sendTelegramMessage({
          chatId,
          replyToMessageId: messageId,
          parseMode: 'HTML',
          text: '<blockquote>⚠️ Usage: <code>/addcoins &lt;amount&gt;</code>, <code>/addcoins @user &lt;amount&gt;</code>, or reply with <code>/addcoins &lt;amount&gt;</code>.</blockquote>',
        });
        return { handled: true, command: cmd, reason: 'invalid_arg' };
      }
      const res = await executeAtomicWalletChange({
        user: target,
        coinsDelta: amount,
        xpDelta: 0,
        txType: 'Admin Adjustment',
        description: `Admin +$${amount.toLocaleString()} by ${userId}`,
        txKey: `admin_add:${params.updateId}:${userId}:${target.id}`,
        command: 'addcoins',
        fromTelegramId: userId,
      });
      if (!res.ok) {
        await sendTelegramMessage({
          chatId,
          replyToMessageId: messageId,
          parseMode: 'HTML',
          text: `<blockquote>❌ <b>Admin Adjustment Failed</b>\n${escapeHtml(res.errorMessage || 'Database error.')}</blockquote>`,
        });
        return { handled: true, failed: true, command: cmd, reason: res.errorCode || 'admin_add_failed' };
      }
      await writeAuditLog({
        actorUid: `tg_${userId}`,
        action: 'economy.admin.addcoins',
        targetType: 'tg_user_profile',
        targetId: target.id,
        details: { adminTelegramId: userId, amount, txId: res.txId, previousBalance: res.previousBalance, newBalance: res.newBalance },
      }).catch(() => {});

      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: formatTransactionCompletedCard({
          title: 'ADMIN ADJUSTMENT (+COINS)',
          previousBalance: res.previousBalance,
          earned: res.earned,
          spent: res.spent,
          newBalance: res.newBalance,
          txId: res.txId,
          extraLines: [`👤 Target: <b>${escapeHtml(target.first_name || target.id)}</b> (<code>${escapeHtml(target.id)}</code>)`],
        }),
      });
      return { handled: true, command: cmd, reason: 'coins_added' };
    }

    case 'removecoins': {
      const { target, amountArg } = await resolveAdminCoinTarget({ message: params.message, args: params.args });
      const amount = Math.floor(Number(amountArg));
      if (!Number.isSafeInteger(amount) || amount <= 0 || amount > 100_000_000) {
        await sendTelegramMessage({
          chatId,
          replyToMessageId: messageId,
          parseMode: 'HTML',
          text: '<blockquote>⚠️ Usage: <code>/removecoins &lt;amount&gt;</code>, <code>/removecoins @user &lt;amount&gt;</code>, or reply with <code>/removecoins &lt;amount&gt;</code>.</blockquote>',
        });
        return { handled: true, command: cmd, reason: 'invalid_arg' };
      }
      const res = await executeAtomicWalletChange({
        user: target,
        coinsDelta: -amount,
        xpDelta: 0,
        txType: 'Admin Adjustment',
        description: `Admin -$${amount.toLocaleString()} by ${userId}`,
        txKey: `admin_remove:${params.updateId}:${userId}:${target.id}`,
        command: 'removecoins',
        fromTelegramId: userId,
      });
      if (!res.ok) {
        await sendTelegramMessage({
          chatId,
          replyToMessageId: messageId,
          parseMode: 'HTML',
          text: `<blockquote>❌ <b>Admin Deduction Failed</b>\n${escapeHtml(res.errorMessage || 'Insufficient balance or DB error.')}</blockquote>`,
        });
        return { handled: true, failed: true, command: cmd, reason: res.errorCode || 'admin_remove_failed' };
      }
      await writeAuditLog({
        actorUid: `tg_${userId}`,
        action: 'economy.admin.removecoins',
        targetType: 'tg_user_profile',
        targetId: target.id,
        details: { adminTelegramId: userId, amount, txId: res.txId, previousBalance: res.previousBalance, newBalance: res.newBalance },
      }).catch(() => {});

      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: formatTransactionCompletedCard({
          title: 'ADMIN ADJUSTMENT (-COINS)',
          previousBalance: res.previousBalance,
          earned: res.earned,
          spent: res.spent,
          newBalance: res.newBalance,
          txId: res.txId,
          extraLines: [`👤 Target: <b>${escapeHtml(target.first_name || target.id)}</b> (<code>${escapeHtml(target.id)}</code>)`],
        }),
      });
      return { handled: true, command: cmd, reason: 'coins_removed' };
    }

    case 'setcoins': {
      const { target, amountArg } = await resolveAdminCoinTarget({ message: params.message, args: params.args });
      const desired = Math.floor(Number(amountArg));
      if (!Number.isSafeInteger(desired) || desired < 0 || desired > 500_000_000) {
        await sendTelegramMessage({
          chatId,
          replyToMessageId: messageId,
          parseMode: 'HTML',
          text: '<blockquote>⚠️ Usage: <code>/setcoins &lt;amount&gt;</code>, <code>/setcoins @user &lt;amount&gt;</code>, or reply with <code>/setcoins &lt;amount&gt;</code>.</blockquote>',
        });
        return { handled: true, command: cmd, reason: 'invalid_arg' };
      }
      const existing = await ensureLiveEconomyProfile(target);
      const delta = desired - existing.coins;
      const res = await executeAtomicWalletChange({
        user: target,
        coinsDelta: delta,
        xpDelta: 0,
        txType: 'Admin Adjustment',
        description: `Admin set balance to $${desired.toLocaleString()} by ${userId}`,
        txKey: `admin_set:${params.updateId}:${userId}:${target.id}`,
        command: 'setcoins',
        fromTelegramId: userId,
        allowZeroCoinTx: true,
      });
      if (!res.ok) {
        await sendTelegramMessage({
          chatId,
          replyToMessageId: messageId,
          parseMode: 'HTML',
          text: `<blockquote>❌ <b>Set Balance Failed</b>\n${escapeHtml(res.errorMessage || 'Database error.')}</blockquote>`,
        });
        return { handled: true, failed: true, command: cmd, reason: res.errorCode || 'admin_set_failed' };
      }
      await writeAuditLog({
        actorUid: `tg_${userId}`,
        action: 'economy.admin.setcoins',
        targetType: 'tg_user_profile',
        targetId: target.id,
        details: { adminTelegramId: userId, desired, delta, txId: res.txId, previousBalance: res.previousBalance, newBalance: res.newBalance },
      }).catch(() => {});

      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: formatTransactionCompletedCard({
          title: 'ADMIN ADJUSTMENT (SET BALANCE)',
          previousBalance: res.previousBalance,
          earned: res.earned,
          spent: res.spent,
          newBalance: res.newBalance,
          txId: res.txId,
          extraLines: [`👤 Target: <b>${escapeHtml(target.first_name || target.id)}</b> (<code>${escapeHtml(target.id)}</code>)`],
        }),
      });
      return { handled: true, command: cmd, reason: 'coins_set' };
    }

    case 'coinsettings': {
      const cfg = await getEconomyConfig();
      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: [
          '<blockquote>',
          '⚙️ <b>LIVE ECONOMY CONFIGURATION</b>',
          '',
          `• Max Transfer (/give): <b>$${cfg.maxGiveAmount.toLocaleString()}</b>`,
          `• Transfer Fee: <b>0% (Free)</b>`,
          `• Opt-In Rob Max Stake: <b>$${cfg.robMaxStake.toLocaleString()}</b> (max ${cfg.robMaxTargetPct}% of target)`,
          `• Opt-In Rob Odds: <b>${cfg.robSuccessChance}%</b> success · <b>${cfg.robGuardChance}%</b> guard ($${cfg.robGuardPenalty} fine)`,
          `• Anime Duel Max Stake: <b>$${cfg.duelMaxStake.toLocaleString()}</b> · Cooldown: <b>${cfg.duelCooldownSeconds}s</b>`,
          `• Level-Up Bonus: <b>$${cfg.levelUpBaseBonusCoins}/level</b>`,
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
      const snap = from ? await getLiveWalletSnapshot(from) : null;
      const totalCoinsFormatted = Number(agg?.totalCoins ?? 0).toLocaleString();
      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: [
          '<blockquote>',
          '📈 <b>GLOBAL COIN ECONOMY REPORT</b>',
          '',
          `• Persisted Vault Liquidity: <b>$${totalCoinsFormatted}</b>`,
          `• Registered Player Wallets: <b>${(agg?.totalWallets ?? 0).toLocaleString()}</b>`,
          `• Your Live Balance: <b>$${(snap?.currentBalance ?? 0).toLocaleString()}</b> (Rank #${snap?.globalRank ?? 1})`,
          '</blockquote>',
        ].join('\n'),
      });
      return { handled: true, command: cmd, reason: 'coin_report' };
    }

    case 'setguardchance': {
      const val = parseInt(params.args[0], 10);
      if (isNaN(val) || val < 5 || val > 70) {
        await sendTelegramMessage({
          chatId,
          replyToMessageId: messageId,
          parseMode: 'HTML',
          text: '<blockquote>⚠️ Usage: <code>/setguardchance &lt;5-70&gt;</code> (guard intercept probability %).</blockquote>',
        });
        return { handled: true, command: cmd, reason: 'invalid_arg' };
      }
      const next = await saveEconomyConfig({ robGuardChance: val }, userId);
      await writeAuditLog({
        actorUid: `tg_${userId}`,
        action: 'economy.admin.setguardchance',
        targetType: 'system_settings',
        targetId: 'economy_engine_config',
        details: { adminTelegramId: userId, robGuardChance: next.robGuardChance },
      }).catch(() => {});
      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: `<blockquote>✅ Guard intercept chance persisted to <b>${next.robGuardChance}%</b> in PostgreSQL.</blockquote>`,
      });
      return { handled: true, command: cmd, reason: 'guard_chance_updated' };
    }

    case 'setpenalty': {
      const val = parseInt(params.args[0], 10);
      if (isNaN(val) || val < 10 || val > 5000) {
        await sendTelegramMessage({
          chatId,
          replyToMessageId: messageId,
          parseMode: 'HTML',
          text: '<blockquote>⚠️ Usage: <code>/setpenalty &lt;10-5000&gt;</code> (guard patrol fine in coins).</blockquote>',
        });
        return { handled: true, command: cmd, reason: 'invalid_arg' };
      }
      const next = await saveEconomyConfig({ robGuardPenalty: val }, userId);
      await writeAuditLog({
        actorUid: `tg_${userId}`,
        action: 'economy.admin.setpenalty',
        targetType: 'system_settings',
        targetId: 'economy_engine_config',
        details: { adminTelegramId: userId, robGuardPenalty: next.robGuardPenalty },
      }).catch(() => {});
      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: `<blockquote>✅ Guard patrol fine persisted to <b>$${next.robGuardPenalty.toLocaleString()}</b> in PostgreSQL.</blockquote>`,
      });
      return { handled: true, command: cmd, reason: 'penalty_updated' };
    }

    case 'setrobchance': {
      const val = parseInt(params.args[0], 10);
      if (isNaN(val) || val < 10 || val > 75) {
        await sendTelegramMessage({
          chatId,
          replyToMessageId: messageId,
          parseMode: 'HTML',
          text: '<blockquote>⚠️ Usage: <code>/setrobchance &lt;10-75&gt;</code> (fair odds capped between 10% and 75%).</blockquote>',
        });
        return { handled: true, command: cmd, reason: 'invalid_arg' };
      }
      const next = await saveEconomyConfig({ robSuccessChance: val }, userId);
      await writeAuditLog({
        actorUid: `tg_${userId}`,
        action: 'economy.admin.setrobchance',
        targetType: 'system_settings',
        targetId: 'economy_engine_config',
        details: { adminTelegramId: userId, robSuccessChance: next.robSuccessChance },
      }).catch(() => {});
      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: `<blockquote>✅ Opt-in Rob success probability persisted to <b>${next.robSuccessChance}%</b> in PostgreSQL.</blockquote>`,
      });
      return { handled: true, command: cmd, reason: 'rob_chance_updated' };
    }

    case 'economy': {
      const snap = from ? await getLiveWalletSnapshot(from) : null;
      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: [
          '<blockquote>',
          '🌐 <b>KRISH LIVE VIRTUAL ECONOMY</b>',
          '',
          `• Live Balance: <b>$${(snap?.currentBalance ?? 0).toLocaleString()}</b>`,
          `• Level &amp; XP: <b>Level ${snap?.levelProgress.level ?? 1}</b> (${(snap?.levelProgress.xp ?? 0).toLocaleString()} XP)`,
          `• Global Rank: <b>#${snap?.globalRank ?? 1}</b>`,
          '',
          '<b>Core Commands:</b>',
          '• <code>/balance</code> · <code>/wallet</code> · <code>/transactions</code> · <code>/lasttransaction</code>',
          '• <code>/give @user &lt;amount&gt;</code> · <code>/dailyreward</code> · <code>/work</code> · <code>/shop</code>',
          '• <code>/rob optin</code> · <code>/duel @user [stake]</code> · <code>/topduel</code>',
          '</blockquote>',
        ].join('\n'),
      });
      return { handled: true, command: cmd, reason: 'economy_hub' };
    }

    // ---------------------------------------------------------
    // PAID SUBSCRIPTION SYSTEM (OWNER 100% FREE · MEMBERS PAID)
    // ---------------------------------------------------------
    case 'premium':
    case 'subscribe':
    case 'plans':
    case 'myplan':
    case 'premiumstatus':
    case 'premiumfeatures': {
      const access = await checkMemberPaidAccess({
        userId: from?.id,
        username: from?.username,
        command: cmd,
        chatId,
      });
      const cfg = access.config;

      if (access.isOwner) {
        await sendTelegramMessage({
          chatId,
          replyToMessageId: messageId,
          parseMode: 'HTML',
          text: [
            '╭━━━━━━━━━━━━━━━━━━━━╮',
            '👑 <b>BOT OWNER — 100% FREE UNLIMITED ACCESS</b>',
            '╰━━━━━━━━━━━━━━━━━━━━╯',
            '',
            '• Owner Status: <b>👑 OWNER UNLIMITED (0 ⭐ Forever)</b>',
            `• Member Access Mode: <b>${cfg.memberPaidMode ? 'PAID (Members Pay)' : '🎉 FREE FOR ALL MEMBERS (0 ⭐)'}</b>`,
            ...(cfg.memberPaidMode
              ? [
                  `• Monthly Member Price: <b>${cfg.monthlyStars} ⭐</b> / ${cfg.monthlyDays} days`,
                  `• Yearly Member Price: <b>${cfg.yearlyStars} ⭐</b> / ${cfg.yearlyDays} days`,
                ]
              : []),
            '',
            '<b>Owner Controls:</b>',
            '• <code>/freepremium on</code> (Free for Owner &amp; Members)',
            '• <code>/freepremium off</code> (Optional Paid Mode for Members)',
            '• <code>/setprice &lt;monthly|yearly&gt; &lt;stars&gt;</code> · <code>/setduration &lt;monthly|yearly&gt; &lt;days&gt;</code>',
            '• <code>/addpremium &lt;user_id&gt; [days]</code> · <code>/removepremium &lt;user_id&gt;</code> · <code>/premiumstats</code>',
          ].join('\n'),
        });
        return { handled: true, command: cmd, reason: 'owner_free_plan_status' };
      }

      if (!cfg.memberPaidMode) {
        await sendTelegramMessage({
          chatId,
          replyToMessageId: messageId,
          parseMode: 'HTML',
          text: [
            '╭━━━━━━━━━━━━━━━━━━━━╮',
            '🎉 <b>KRISH PRO — 100% FREE FOR EVERYONE</b>',
            '╰━━━━━━━━━━━━━━━━━━━━╯',
            '',
            '• 👑 <b>Bot Owner:</b> <code>0 ⭐</code> (100% Free &amp; Unlimited)',
            '• ✨ <b>All Members:</b> <code>0 ⭐</code> (100% Free &amp; Unlimited)',
            '',
            '<b>Unlocked Free Features:</b>',
            `• All ${ALL_BOT_COMMAND_NAMES.size.toLocaleString()} Commands, Ranking System, Challenges, Tag All, Group Games, Daily Rewards, Badges, Analytics, Security, Group Links, Video, AI Chat &amp; PIC WORK Studio!`,
          ].join('\n'),
          replyMarkup: {
            inline_keyboard: [[{ text: '🏠 Main Menu', callback_data: 'home:main' }]],
          },
        });
        return { handled: true, command: cmd, reason: 'member_free_access_unlocked' };
      }

      const statusText =
        access.accessMode === 'paid_member'
          ? `✅ <b>${escapeHtml(access.vipTier)}</b> (Valid until ${access.expiresAt ? access.expiresAt.toUTCString() : 'Unlimited'})`
          : access.expired
          ? '⚠️ <b>Expired — Renewal Required</b>'
          : '🔒 <b>Not Subscribed (Paid Member Plan Required)</b>';

      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: [
          '╭━━━━━━━━━━━━━━━━━━━━╮',
          '💎 <b>KRISH PRO — PAID MEMBERSHIP</b>',
          '╰━━━━━━━━━━━━━━━━━━━━╯',
          '',
          `• Your Status: ${statusText}`,
          '• Owner Access: <b>👑 100% Free Unlimited</b>',
          '',
          '<b>Member Plans (Telegram Stars XTR):</b>',
          `• ⭐ <b>Monthly VIP:</b> <code>${cfg.monthlyStars} ⭐</code> (${cfg.monthlyDays} days)`,
          `• 💎 <b>Yearly VIP:</b> <code>${cfg.yearlyStars} ⭐</code> (${cfg.yearlyDays} days)`,
          '',
          '<b>Included in Paid Plan:</b>',
          '• All AI Chat, PIC WORK Studio, Tag All, Challenges, Group Games, Daily Rewards, Analytics, Video &amp; Smart Tools.',
        ].join('\n'),
        replyMarkup: buildPaidPlansKeyboard(cfg),
      });
      return { handled: true, command: cmd, reason: 'member_paid_plans_viewed' };
    }

    case 'setprice': {
      const tier = (params.args[0] || '').toLowerCase();
      const stars = Math.round(Number(params.args[1]));
      if (!['monthly', 'yearly'].includes(tier) || !Number.isFinite(stars) || stars < 0 || stars > 50_000) {
        await sendTelegramMessage({
          chatId,
          replyToMessageId: messageId,
          parseMode: 'HTML',
          text: 'Usage: <code>/setprice &lt;monthly|yearly&gt; &lt;stars_amount&gt;</code> (e.g. <code>/setprice monthly 150</code>)',
        });
        return { handled: true, command: cmd, reason: 'setprice_usage' };
      }
      const next = await savePaidMembershipConfig(
        tier === 'yearly' ? { yearlyStars: stars } : { monthlyStars: stars },
        userId
      );
      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: `✅ <b>Member Plan Price Updated:</b> ${tier.toUpperCase()} is now <b>${tier === 'yearly' ? next.yearlyStars : next.monthlyStars} ⭐</b>.`,
      });
      return { handled: true, command: cmd, reason: 'setprice_updated' };
    }

    case 'setduration': {
      const tier = (params.args[0] || '').toLowerCase();
      const days = Math.round(Number(params.args[1]));
      if (!['monthly', 'yearly'].includes(tier) || !Number.isFinite(days) || days < 1 || days > 3650) {
        await sendTelegramMessage({
          chatId,
          replyToMessageId: messageId,
          parseMode: 'HTML',
          text: 'Usage: <code>/setduration &lt;monthly|yearly&gt; &lt;days&gt;</code> (e.g. <code>/setduration monthly 30</code>)',
        });
        return { handled: true, command: cmd, reason: 'setduration_usage' };
      }
      const next = await savePaidMembershipConfig(
        tier === 'yearly' ? { yearlyDays: days } : { monthlyDays: days },
        userId
      );
      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: `✅ <b>Plan Duration Updated:</b> ${tier.toUpperCase()} validity is now <b>${tier === 'yearly' ? next.yearlyDays : next.monthlyDays} days</b>.`,
      });
      return { handled: true, command: cmd, reason: 'setduration_updated' };
    }

    case 'addpremium': {
      const repliedUser = params.message.reply_to_message?.from;
      const targetIdRaw = repliedUser?.id ? String(repliedUser.id) : (params.args[0] || '').trim();
      const daysArg = repliedUser?.id ? Number(params.args[0]) : Number(params.args[1]);
      const days = Number.isFinite(daysArg) && daysArg >= 1 ? Math.min(3650, Math.round(daysArg)) : 30;
      if (!/^\d{3,20}$/.test(targetIdRaw)) {
        await sendTelegramMessage({
          chatId,
          replyToMessageId: messageId,
          parseMode: 'HTML',
          text: 'Usage: Reply to a user or run <code>/addpremium &lt;telegram_user_id&gt; [days]</code>.',
        });
        return { handled: true, command: cmd, reason: 'addpremium_usage' };
      }
      const res = await activateMemberPaidSubscription({
        user: {
          id: Number(targetIdRaw),
          first_name: repliedUser?.first_name || 'Member',
          username: repliedUser?.username,
        },
        planType: 'custom',
        days,
        tierLabel: 'Owner Granted VIP',
        grantedBy: `owner_${userId}`,
      });
      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: `✅ <b>Paid VIP Activated</b> for <code>${targetIdRaw}</code> for <b>${days} days</b> (until ${res.expiresAt.toUTCString()}).`,
      });
      return { handled: true, command: cmd, reason: 'addpremium_granted' };
    }

    case 'removepremium': {
      const repliedUser = params.message.reply_to_message?.from;
      const targetIdRaw = repliedUser?.id ? String(repliedUser.id) : (params.args[0] || '').trim();
      if (!/^\d{3,20}$/.test(targetIdRaw)) {
        await sendTelegramMessage({
          chatId,
          replyToMessageId: messageId,
          parseMode: 'HTML',
          text: 'Usage: Reply to a user or run <code>/removepremium &lt;telegram_user_id&gt;</code>.',
        });
        return { handled: true, command: cmd, reason: 'removepremium_usage' };
      }
      const revoked = await revokeMemberPaidSubscription(targetIdRaw);
      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: revoked
          ? `✅ <b>VIP Membership Removed</b> for <code>${targetIdRaw}</code>. They now require a paid plan.`
          : `⚠️ No active VIP profile found for <code>${targetIdRaw}</code>.`,
      });
      return { handled: true, command: cmd, reason: 'removepremium_done' };
    }

    case 'premiumlist':
    case 'premiumusers': {
      const rows = await listActivePaidMembers(25);
      const lines = [
        '👑 <b>ACTIVE PAID VIP MEMBERS</b>',
        '',
        '• 👑 <b>Bot Owner:</b> 100% Free &amp; Unlimited Always',
        '',
      ];
      if (rows.length === 0) {
        lines.push('<i>No paid members active yet.</i>');
      } else {
        rows.forEach((m, i) => {
          const exp = m.vipExpiresAt ? new Date(m.vipExpiresAt).toISOString().slice(0, 10) : 'Lifetime';
          lines.push(
            `${i + 1}. <b>${escapeHtml(m.firstName)}</b> (<code>${m.telegramUserId}</code>) — ${escapeHtml(m.vipTier)} · exp <code>${exp}</code>`
          );
        });
      }
      await sendTelegramMessage({ chatId, replyToMessageId: messageId, parseMode: 'HTML', text: lines.join('\n') });
      return { handled: true, command: cmd, reason: 'premium_list' };
    }

    case 'premiumstats': {
      const [cfg, activeList, [starsTotals]] = await Promise.all([
        getPaidMembershipConfig(),
        listActivePaidMembers(100),
        db
          .select({
            starsTotal: sql<number>`coalesce(sum(case when ${telegramStarsPayments.status} = 'paid' then ${telegramStarsPayments.starsAmount} else 0 end), 0)::int`,
            paidCount: sql<number>`count(*) filter (where ${telegramStarsPayments.status} = 'paid')::int`,
          })
          .from(telegramStarsPayments),
      ]);
      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: [
          '📊 <b>PAID MEMBERSHIP ANALYTICS</b>',
          '',
          `• Member Paid Mode: <b>${cfg.memberPaidMode ? 'ENABLED (Paid for Members)' : 'DISABLED (Free)'}</b>`,
          '• Owner Access: <b>100% Free &amp; Unlimited</b>',
          `• Active Paid Members: <b>${activeList.length}</b>`,
          `• Confirmed Stars Revenue: <b>${(starsTotals?.starsTotal ?? 0).toLocaleString()} ⭐</b> (${starsTotals?.paidCount ?? 0} payments)`,
          `• Pricing: Monthly <code>${cfg.monthlyStars} ⭐</code> / ${cfg.monthlyDays}d · Yearly <code>${cfg.yearlyStars} ⭐</code> / ${cfg.yearlyDays}d`,
        ].join('\n'),
      });
      return { handled: true, command: cmd, reason: 'premium_stats' };
    }

    case 'plan':
    case 'upgrade':
    case 'premiumhelp': {
      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: [
          '╭━━━━━━━━━━━━━━━━━━━━╮',
          '👑 <b>KRISH GROUP RANKING PRO</b>',
          '<i>Free &amp; Premium Membership System</i>',
          '╰━━━━━━━━━━━━━━━━━━━━╯',
          '',
          '<b>1. 🆓 FREE PLAN (Available to All Users):</b>',
          '• Complete Group Ranking &amp; Leaderboards',
          '• Daily Ranking &amp; Group Statistics',
          '• AI Chat System &amp; Basic AI Memory (/save, /memo, /forget, /clearai)',
          '• Group Management, Welcome/Goodbye &amp; Anti-Spam/Anti-Flood',
          '• Basic Moderation, Warning System &amp; Basic Tag System',
          '• Multiplayer Games, Entertainment &amp; Message Tools',
          '• Keyword Tools &amp; Basic Analytics',
          '',
          '<b>2. 💎 PREMIUM PLAN (Advanced Features):</b>',
          '• Advanced AI Memory &amp; Extended Context',
          '• Advanced AI Analytics &amp; Group Reports',
          '• Extended Data Export &amp; Advanced Customization',
          '• Priority Processing &amp; Advanced Backup Scheduling',
          '',
          '<i>Type /free for free details or /mystatus for your membership status.</i>',
        ].join('\n'),
      });
      return { handled: true, command: cmd, reason: 'plan_info' };
    }

    case 'free': {
      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: [
          '╭━━━━━━━━━━━━━━━━━━━━╮',
          '✨ <b>KRISH PRO — FREE PLAN FEATURES</b>',
          '╰━━━━━━━━━━━━━━━━━━━━╯',
          '',
          '<b>100% Free &amp; Unlocked for Everyone:</b>',
          '• 🏆 Group Ranking, Leaderboard &amp; Top Rankings',
          '• 📊 Daily, Weekly &amp; Monthly Statistics',
          '• 🤖 AI Chat &amp; Basic Memory System (/save, /memo, /forget)',
          '• 🛡️ Anti-Spam, Anti-Flood, Welcome/Goodbye &amp; Warnings',
          '• 👑 Tag All, Group Games &amp; Keyword Tools',
          '• ⚙️ Group Management &amp; Basic Analytics',
          '',
          '<i>No essential ranking or moderation feature is locked!</i>',
        ].join('\n'),
      });
      return { handled: true, command: cmd, reason: 'free_features_info' };
    }

    case 'mystatus':
    case 'myexpiry': {
      const access = await checkMemberPaidAccess({
        userId: from?.id,
        username: from?.username,
        command: cmd,
        chatId,
      });
      const expiryText = access.isOwner
        ? '👑 Owner Lifetime Free (Unlimited)'
        : access.accessMode === 'unlimited_member'
        ? '♾️ Unlimited All-System Access Active'
        : access.expiresAt
        ? access.expiresAt.toUTCString()
        : 'Lifetime / Free Plan Active';

      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: [
          '╭━━━━━━━━━━━━━━━━━━━━╮',
          '📊 <b>YOUR MEMBERSHIP STATUS</b>',
          '╰━━━━━━━━━━━━━━━━━━━━╯',
          '',
          `• User ID: <code>${userId}</code>`,
          `• Name: <b>${escapeHtml(userName)}</b>`,
          `• Tier: <b>${escapeHtml(access.vipTier)}</b>`,
          `• Access Mode: <b>${access.accessMode.toUpperCase()}</b>`,
          `• Expiry: <b>${expiryText}</b>`,
          '',
          '<i>Database Verified · Real-Time Backend Sync</i>',
        ].join('\n'),
      });
      return { handled: true, command: cmd, reason: 'mystatus_checked' };
    }

    case 'setpremium': {
      const repliedUser = params.message.reply_to_message?.from;
      const targetIdRaw = repliedUser?.id ? String(repliedUser.id) : (params.args[0] || '').trim();
      const daysArg = repliedUser?.id ? Number(params.args[0]) : Number(params.args[1]);
      const days = Number.isFinite(daysArg) && daysArg >= 1 ? Math.min(3650, Math.round(daysArg)) : 30;
      if (!/^\d{3,20}$/.test(targetIdRaw)) {
        await sendTelegramMessage({
          chatId,
          replyToMessageId: messageId,
          parseMode: 'HTML',
          text: 'Usage: Reply to a user or run <code>/setpremium &lt;telegram_user_id&gt; [days]</code>.',
        });
        return { handled: true, command: cmd, reason: 'setpremium_usage' };
      }
      const res = await activateMemberPaidSubscription({
        user: {
          id: Number(targetIdRaw),
          first_name: repliedUser?.first_name || 'Premium Member',
          username: repliedUser?.username,
        },
        planType: 'custom',
        days,
        tierLabel: 'Advanced Premium VIP',
        grantedBy: `admin_${userId}`,
      });
      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: `✅ <b>Advanced Premium Activated</b> for <code>${targetIdRaw}</code> for <b>${days} days</b> (until ${res.expiresAt.toUTCString()}).`,
      });
      return { handled: true, command: cmd, reason: 'setpremium_granted' };
    }

    case 'freeusers': {
      const activeList = await listActivePaidMembers(100);
      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: [
          '╭━━━━━━━━━━━━━━━━━━━━╮',
          '📊 <b>FREE &amp; ACTIVE USERS OVERVIEW</b>',
          '╰━━━━━━━━━━━━━━━━━━━━╯',
          '',
          '• <b>Free Plan Users:</b> Unlimited (All members have full access to ranking, chat, memory &amp; moderation)',
          `• <b>Active Premium Members:</b> <b>${activeList.length}</b>`,
          '• <b>System Status:</b> Fully operational with real database verification.',
        ].join('\n'),
      });
      return { handled: true, command: cmd, reason: 'freeusers_stats' };
    }

    case 'freepremium': {
      const arg = (params.args[0] || '').toLowerCase();
      if (!['on', 'off'].includes(arg)) {
        const cfg = await getPaidMembershipConfig();
        await sendTelegramMessage({
          chatId,
          replyToMessageId: messageId,
          parseMode: 'HTML',
          text: `Current Member Paid Mode: <b>${cfg.memberPaidMode ? 'PAID (Members Pay)' : 'FREE FOR ALL'}</b>\nUsage: <code>/freepremium on</code> (free for all) or <code>/freepremium off</code> (members must pay; owner stays 100% free).`,
        });
        return { handled: true, command: cmd, reason: 'freepremium_status' };
      }
      const next = await savePaidMembershipConfig({ memberPaidMode: arg === 'off' }, userId);
      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: next.memberPaidMode
          ? '🔒 <b>Member Paid Mode ENABLED:</b> Everything remains 100% free for Owner, and members require a Paid Plan.'
          : '🎁 <b>Free Mode ENABLED:</b> All members temporarily have free access.',
      });
      return { handled: true, command: cmd, reason: 'freepremium_toggled' };
    }

    case 'premiumbroadcast': {
      const cfg = await getPaidMembershipConfig();
      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: `💎 <b>Plan Summary Ready:</b> Monthly <code>${cfg.monthlyStars} ⭐</code> · Yearly <code>${cfg.yearlyStars} ⭐</code>. Use <code>/broadcast</code> or <code>/gbroadcast</code> to send a promotional announcement.`,
      });
      return { handled: true, command: cmd, reason: 'premium_broadcast_info' };
    }

    default:
      return { handled: false, command: cmd, reason: 'unknown_gaming_economy_command' };
  }
}
