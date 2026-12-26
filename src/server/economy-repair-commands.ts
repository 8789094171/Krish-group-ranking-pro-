/**
 * KRISH GROUP RANKING PRO — REPAIRED PRODUCTION GAME ECONOMY SUITE
 *
 * Covers:
 * 1. Real-Time Wallet & Balance: /balance, /bal, /wallet, /mybalance
 * 2. Live Paginated Ledger: /transactions, /history, /earnings, /spending, /lasttransaction
 * 3. Atomic Give & Transfer: /give (with dual-entry ledger + both updated balances)
 * 4. Opt-In Coin Challenge (/rob): /rob, /robstatus, /robhelp, /robhistory
 * 5. Non-Graphic Anime Duel (replaces /kill): /duel, /duelaccept, /dueldecline, /duelstats, /duelhistory, /topduel
 *    + safe /kill deprecation notice preserving historical records
 * 6. Admin Economy Panel (RBAC + Audit Log): /economyadmin, /walletstats, /coinledger, /economysettings, /economyerrors
 */

import crypto from 'crypto';
import { and, desc, eq, or, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  animeDuelStats,
  animeDuels,
  robChallengeProfiles,
  tgEconomyTransactions,
  tgUserProfiles,
  walletLedgerEntries,
  walletLedgerErrors,
} from '../db/schema.ts';
import { writeAuditLog } from '../db/users.ts';
import { getActiveBotContext } from './bot-context.ts';
import { resolveRealTelegramTarget } from './bot-economy-combat.ts';
import {
  AnimeErrorMessage,
  AnimeInfoCard,
  AnimeInlineKeyboard,
  AnimeWarningMessage,
  escapeReplyHtml,
  formatKawaiiDeniedCard,
} from './bot-reply-formatter.ts';
import { isAuthorizedTelegramAdmin } from './broadcast.ts';
import type {
  BroadcastCommandMessage as TelegramMessage,
  TelegramCallbackQuery,
} from './broadcast-commands.ts';
import {
  EconomyTxAbortError,
  type EconomyEngineConfig,
  computeLevelUpBonusCoins,
  computeLiveLevelProgress,
  ensureEconomyLedgerSchema,
  ensureLiveEconomyProfile,
  executeAtomicTransfer,
  executeAtomicWalletChange,
  formatTransactionCompletedCard,
  formatUtcTimestamp,
  formatWalletProfileCard,
  getEconomyConfig,
  getLiveWalletSnapshot,
  getUserLedgerPage,
  logEconomyLedgerError,
  saveEconomyConfig,
} from './economy-ledger-engine.ts';
import { isBotOwner } from './group-removal-system.ts';
import {
  answerTelegramCallbackQuery,
  editTelegramMessageText,
  sendTelegramMessage,
} from './telegram.ts';

export const ECONOMY_REPAIR_COMMAND_NAMES = new Set<string>([
  // 1. Real-Time Balance
  'balance',
  'bal',
  'wallet',
  'mybalance',
  // 2. Live Transaction Ledger
  'transactions',
  'history',
  'earnings',
  'spending',
  'lasttransaction',
  // 3. Give
  'give',
  // 4. Opt-In Rob Coin Challenge
  'rob',
  'robstatus',
  'robhelp',
  'robhistory',
  // 5. Non-Graphic Anime Duel + Safe /kill deprecation
  'kill',
  'duel',
  'duelaccept',
  'dueldecline',
  'duelstats',
  'duelhistory',
  'topduel',
  // 6. Admin Economy Panel
  'economyadmin',
  'walletstats',
  'coinledger',
  'economysettings',
  'economyerrors',
]);

const ANIME_TECHNIQUES = [
  'Sakura Petal Crescent',
  'Starlight Prism Surge',
  'Velvet Moon Mirage',
  'Azure Ribbon Resonance',
  'Golden Dawn Harmony',
  'Crystal Blossom Parry',
  'Astral Lantern Dash',
  'Celestial Breeze Counter',
];

function getDisplayName(user?: {
  first_name?: string | null;
  last_name?: string | null;
  username?: string | null;
  id?: number | string;
}): string {
  if (!user) return 'Member';
  const full = [user.first_name, user.last_name].filter(Boolean).join(' ').trim();
  if (full) return full;
  if (user.username) return `@${user.username}`;
  return `User ${user.id ?? ''}`.trim();
}

function parseStrictPositiveInt(raw?: string, maxAllowed = 1_000_000_000): number | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(/^\$/, '').replace(/,/g, '');
  if (!/^\d+$/.test(cleaned)) return null;
  const n = Number(cleaned);
  if (!Number.isSafeInteger(n) || n <= 0 || n > maxAllowed) return null;
  return n;
}

function formatSecondsShort(sec: number): string {
  const s = Math.max(1, Math.ceil(sec));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return rem > 0 ? `${m}m ${rem}s` : `${m}m`;
}

export async function checkEconomyAdmin(userId: number, username?: string): Promise<boolean> {
  const uidStr = String(userId).trim();
  const activeCtx = getActiveBotContext();
  if (activeCtx?.ownerTelegramId && activeCtx.ownerTelegramId.trim() === uidStr) return true;
  if (
    Array.isArray(activeCtx?.cloneAdminTelegramIds) &&
    activeCtx.cloneAdminTelegramIds.some((id) => String(id).trim() === uidStr)
  ) {
    return true;
  }
  const [ownerOk, adminRes] = await Promise.all([
    isBotOwner(userId, username).catch(() => false),
    isAuthorizedTelegramAdmin(userId, username).catch(() => ({ authorized: false })),
  ]);
  return ownerOk || adminRes.authorized === true;
}

async function ensureRobProfile(telegramUserId: string): Promise<typeof robChallengeProfiles.$inferSelect> {
  await ensureEconomyLedgerSchema();
  const [existing] = await db
    .select()
    .from(robChallengeProfiles)
    .where(eq(robChallengeProfiles.telegramUserId, telegramUserId))
    .limit(1);
  if (existing) return existing;

  await db
    .insert(robChallengeProfiles)
    .values({
      telegramUserId,
      optedIn: false,
      updatedAt: new Date(),
    })
    .onConflictDoNothing({ target: robChallengeProfiles.telegramUserId });

  const [created] = await db
    .select()
    .from(robChallengeProfiles)
    .where(eq(robChallengeProfiles.telegramUserId, telegramUserId))
    .limit(1);
  return created!;
}

async function ensureDuelStats(
  telegramUserId: string,
  displayName: string
): Promise<typeof animeDuelStats.$inferSelect> {
  await ensureEconomyLedgerSchema();
  const [existing] = await db
    .select()
    .from(animeDuelStats)
    .where(eq(animeDuelStats.telegramUserId, telegramUserId))
    .limit(1);
  if (existing) return existing;

  await db
    .insert(animeDuelStats)
    .values({
      telegramUserId,
      displayName: displayName.slice(0, 100),
      updatedAt: new Date(),
    })
    .onConflictDoNothing({ target: animeDuelStats.telegramUserId });

  const [created] = await db
    .select()
    .from(animeDuelStats)
    .where(eq(animeDuelStats.telegramUserId, telegramUserId))
    .limit(1);
  return created!;
}

function buildWalletKeyboard() {
  return AnimeInlineKeyboard(
    [
      [
        { text: '📜 Transactions', callback_data: 'econ:tx:all:1' },
        { text: '📈 Earnings', callback_data: 'econ:tx:earnings:1' },
        { text: '📉 Spending', callback_data: 'econ:tx:spending:1' },
      ],
      [
        { text: '⚔️ Duel Stats', callback_data: 'econ:duelstats' },
        { text: '🎯 Rob Status', callback_data: 'econ:rob:status' },
      ],
    ],
    { refreshCallback: 'econ:wallet:refresh', homeCallback: 'home:main', closeCallback: 'kui:close' }
  );
}

function buildLedgerPagePayload(params: {
  filter: 'all' | 'earnings' | 'spending' | 'rob';
  pageData: Awaited<ReturnType<typeof getUserLedgerPage>>;
  userName: string;
}) {
  const titles: Record<typeof params.filter, string> = {
    all: 'LIVE WALLET LEDGER',
    earnings: 'LIVE EARNINGS LEDGER',
    spending: 'LIVE SPENDING LEDGER',
    rob: 'COIN CHALLENGE HISTORY',
  };

  const lines: string[] = [];
  if (params.pageData.items.length === 0) {
    lines.push('No recorded transactions in this category yet.');
  } else {
    for (const item of params.pageData.items) {
      const sign = item.signedAmount > 0 ? '+' : item.signedAmount < 0 ? '-' : '';
      const absAmt = Math.abs(item.signedAmount).toLocaleString();
      const balFlow =
        item.previousBalance !== null && item.newBalance !== null
          ? ` ($${item.previousBalance.toLocaleString()} → $${item.newBalance.toLocaleString()})`
          : '';
      const rel = item.relatedId ? ` · Ref <code>${escapeReplyHtml(item.relatedId)}</code>` : '';
      lines.push(
        `<code>#${item.id}</code> <b>${escapeReplyHtml(item.txType)}</b> · <b>${sign}$${absAmt}</b>${balFlow} [${escapeReplyHtml(item.status)}]` +
          `\n   ✧ ${escapeReplyHtml(item.description)} · <code>${escapeReplyHtml(formatUtcTimestamp(item.createdAt))}</code>${rel}`
      );
    }
  }

  const text = AnimeInfoCard({
    theme: 'games',
    headerLabel: `୨୧ 📜 ${titles[params.filter]} 📜 ୨୧`,
    title: `${params.userName} · Page ${params.pageData.page}/${params.pageData.totalPages}`,
    badge: `${params.pageData.totalCount} RECORDS`,
    lines,
    footer: 'Every coin change is persisted atomically in PostgreSQL.',
  });

  const curPg = params.pageData.page;
  const totPg = params.pageData.totalPages;
  const prevPg = curPg > 1 ? curPg - 1 : totPg;
  const nextPg = curPg < totPg ? curPg + 1 : 1;
  const navRow: Array<{ text: string; callback_data: string }> =
    totPg > 1
      ? [
          { text: '⏮ 1', callback_data: `econ:tx:${params.filter}:1` },
          { text: `⬅️ ${prevPg}`, callback_data: `econ:tx:${params.filter}:${prevPg}` },
          { text: `📄 ${curPg}/${totPg}`, callback_data: `econ:tx:noop:${curPg}:${totPg}` },
          { text: `${nextPg} ➡️`, callback_data: `econ:tx:${params.filter}:${nextPg}` },
          { text: `${totPg} ⏭`, callback_data: `econ:tx:${params.filter}:${totPg}` },
        ]
      : [{ text: `📄 ${curPg}/${totPg}`, callback_data: `econ:tx:noop:${curPg}:${totPg}` }];

  const replyMarkup = AnimeInlineKeyboard(
    [
      navRow,
      [
        { text: '📜 All', callback_data: 'econ:tx:all:1' },
        { text: '📈 Earnings', callback_data: 'econ:tx:earnings:1' },
        { text: '📉 Spending', callback_data: 'econ:tx:spending:1' },
      ],
      [{ text: '💗 Back to Wallet', callback_data: 'econ:wallet:refresh' }],
    ],
    { homeCallback: 'home:main', closeCallback: 'kui:close' }
  );

  return { text, replyMarkup };
}

// ============================================================
// ANIME DUEL SETTLEMENT (SINGLE ATOMIC DB TRANSACTION)
// ============================================================

export async function settlePendingAnimeDuel(params: {
  duelId?: number;
  opponentUser: { id: number; first_name?: string; last_name?: string; username?: string };
  chatId: string;
}): Promise<{
  ok: boolean;
  reason: string;
  errorMessage?: string;
  duel?: typeof animeDuels.$inferSelect;
  winnerId?: string;
  winnerName?: string;
  loserId?: string;
  loserName?: string;
  stake?: number;
  winnerPrev?: number;
  winnerNew?: number;
  loserPrev?: number;
  loserNew?: number;
  winnerXp?: number;
  loserXp?: number;
  winnerTxId?: number;
  loserTxId?: number;
  winnerTechnique?: string;
  loserTechnique?: string;
}> {
  await ensureEconomyLedgerSchema();
  const opponentId = String(params.opponentUser.id);
  const config = await getEconomyConfig();

  // Locate target pending duel first
  const [candidate] = params.duelId
    ? await db.select().from(animeDuels).where(eq(animeDuels.id, params.duelId)).limit(1)
    : await db
        .select()
        .from(animeDuels)
        .where(and(eq(animeDuels.opponentId, opponentId), eq(animeDuels.status, 'pending')))
        .orderBy(desc(animeDuels.createdAt))
        .limit(1);

  if (!candidate) {
    return {
      ok: false,
      reason: 'duel_not_found',
      errorMessage: 'No pending Anime Duel challenge found for you. Challenge someone with /duel @username [stake]!',
    };
  }
  if (candidate.opponentId !== opponentId) {
    return {
      ok: false,
      reason: 'duel_not_opponent',
      errorMessage: 'Only the challenged opponent can accept this Anime Duel.',
    };
  }
  if (candidate.status !== 'pending') {
    return {
      ok: false,
      reason: 'duel_already_settled',
      errorMessage: `This duel is already ${candidate.status} and cannot be accepted again.`,
    };
  }
  if (new Date(candidate.expiresAt).getTime() <= Date.now()) {
    await db
      .update(animeDuels)
      .set({ status: 'expired', settledAt: new Date() })
      .where(and(eq(animeDuels.id, candidate.id), eq(animeDuels.status, 'pending')));
    return {
      ok: false,
      reason: 'duel_expired',
      errorMessage: 'This Anime Duel invitation has expired. Start a fresh duel with /duel @username [stake]!',
    };
  }

  // Ensure both wallet & duel stat rows exist prior to atomic transaction
  await Promise.all([
    ensureLiveEconomyProfile({ id: candidate.challengerId, first_name: candidate.challengerName }),
    ensureLiveEconomyProfile(params.opponentUser),
    ensureDuelStats(candidate.challengerId, candidate.challengerName),
    ensureDuelStats(opponentId, candidate.opponentName),
  ]);

  try {
    const settled = await db.transaction(async (tx) => {
      // 1. Lock duel row first (guarantees single acceptance even under concurrent double clicks!)
      const [lockedDuel] = await tx
        .select()
        .from(animeDuels)
        .where(eq(animeDuels.id, candidate.id))
        .for('update')
        .limit(1);

      if (!lockedDuel || lockedDuel.status !== 'pending') {
        throw new EconomyTxAbortError('duel_already_settled', 'This duel has already been settled.');
      }
      if (new Date(lockedDuel.expiresAt).getTime() <= Date.now()) {
        await tx
          .update(animeDuels)
          .set({ status: 'expired', settledAt: new Date() })
          .where(eq(animeDuels.id, lockedDuel.id));
        throw new EconomyTxAbortError('duel_expired', 'This Anime Duel invitation expired.');
      }

      const challengerId = lockedDuel.challengerId;
      const oppId = lockedDuel.opponentId;
      const stake = Math.max(0, Number(lockedDuel.stake));

      // 2. Deadlock-safe ordered wallet locking
      const [firstId, secondId] = challengerId < oppId ? [challengerId, oppId] : [oppId, challengerId];
      const [rowA] = await tx
        .select()
        .from(tgUserProfiles)
        .where(eq(tgUserProfiles.telegramUserId, firstId))
        .for('update')
        .limit(1);
      const [rowB] = await tx
        .select()
        .from(tgUserProfiles)
        .where(eq(tgUserProfiles.telegramUserId, secondId))
        .for('update')
        .limit(1);

      const challengerWallet = challengerId === firstId ? rowA : rowB;
      const opponentWallet = oppId === firstId ? rowA : rowB;

      if (!challengerWallet || !opponentWallet) {
        throw new EconomyTxAbortError('wallet_missing', 'One of the duelist wallets could not be found.');
      }
      if (challengerWallet.coins < stake) {
        throw new EconomyTxAbortError(
          'challenger_insufficient_balance',
          `${lockedDuel.challengerName} no longer has $${stake.toLocaleString()} to cover the stake.`
        );
      }
      if (opponentWallet.coins < stake) {
        throw new EconomyTxAbortError(
          'opponent_insufficient_balance',
          `You need at least $${stake.toLocaleString()} to accept this duel (your balance: $${opponentWallet.coins.toLocaleString()}).`
        );
      }

      // 3. Fair cryptographic 50/50 Anime Duel roll (slight technique flavor, fair outcome)
      const challengerPower = crypto.randomInt(60, 101);
      let opponentPower = crypto.randomInt(60, 101);
      if (opponentPower === challengerPower) {
        opponentPower += crypto.randomInt(0, 2) === 0 ? 1 : -1;
      }
      const challengerWon = challengerPower > opponentPower;
      const winnerWallet = challengerWon ? challengerWallet : opponentWallet;
      const loserWallet = challengerWon ? opponentWallet : challengerWallet;
      const winnerId = winnerWallet.telegramUserId;
      const loserId = loserWallet.telegramUserId;
      const winnerName = challengerWon ? lockedDuel.challengerName : lockedDuel.opponentName;
      const loserName = challengerWon ? lockedDuel.opponentName : lockedDuel.challengerName;

      const winnerTechnique = ANIME_TECHNIQUES[crypto.randomInt(0, ANIME_TECHNIQUES.length)];
      const loserTechnique = ANIME_TECHNIQUES[crypto.randomInt(0, ANIME_TECHNIQUES.length)];

      const winnerPrev = Number(winnerWallet.coins);
      const loserPrev = Number(loserWallet.coins);
      const winnerAfterStake = winnerPrev + stake;
      const loserAfterStake = loserPrev - stake;

      const relatedId = `duel_${lockedDuel.id}`;
      const winTxKey = `duel:${lockedDuel.id}:win:${winnerId}`;
      const loseTxKey = `duel:${lockedDuel.id}:loss:${loserId}`;

      // 4. Insert idempotent double-entry ledger records for winner & loser
      const [winTx] = await tx
        .insert(walletLedgerEntries)
        .values({
          txKey: winTxKey,
          userId: winnerId,
          fromTelegramId: loserId,
          toTelegramId: winnerId,
          amount: stake,
          txType: 'Game Reward',
          previousBalance: winnerPrev,
          newBalance: winnerAfterStake,
          relatedId,
          status: 'completed',
          description: `Anime Duel victory vs ${loserName} (${winnerTechnique})`,
        })
        .onConflictDoNothing({ target: walletLedgerEntries.txKey })
        .returning({ id: walletLedgerEntries.id });

      const [loseTx] = await tx
        .insert(walletLedgerEntries)
        .values({
          txKey: loseTxKey,
          userId: loserId,
          fromTelegramId: loserId,
          toTelegramId: winnerId,
          amount: -stake,
          txType: 'Game Loss',
          previousBalance: loserPrev,
          newBalance: loserAfterStake,
          relatedId,
          status: 'completed',
          description: `Anime Duel friendly match vs ${winnerName} (${loserTechnique})`,
        })
        .onConflictDoNothing({ target: walletLedgerEntries.txKey })
        .returning({ id: walletLedgerEntries.id });

      if (!winTx || !loseTx) {
        throw new EconomyTxAbortError('duel_duplicate_settlement', 'Duplicate duel settlement blocked.');
      }

      // Mirror to legacy tg_economy_transactions
      await tx
        .insert(tgEconomyTransactions)
        .values({
          txKey: `duel:${lockedDuel.id}:settled`,
          fromTelegramId: loserId,
          toTelegramId: winnerId,
          amount: stake,
          txType: 'Game Reward',
          description: `Anime Duel #${lockedDuel.id}: ${winnerName} won $${stake} vs ${loserName}`,
        })
        .onConflictDoNothing({ target: tgEconomyTransactions.txKey });

      // 5. XP & level-up bonuses for both participants
      const winnerXpGain = config.duelWinnerXp;
      const loserXpGain = config.duelParticipantXp;

      const wOldLv = computeLiveLevelProgress(winnerWallet.xp).level;
      const wNextXp = winnerWallet.xp + winnerXpGain;
      const wNewLv = computeLiveLevelProgress(wNextXp).level;
      const wLvlBonus = computeLevelUpBonusCoins(wOldLv, wNewLv, config.levelUpBaseBonusCoins);

      const lOldLv = computeLiveLevelProgress(loserWallet.xp).level;
      const lNextXp = loserWallet.xp + loserXpGain;
      const lNewLv = computeLiveLevelProgress(lNextXp).level;
      const lLvlBonus = computeLevelUpBonusCoins(lOldLv, lNewLv, config.levelUpBaseBonusCoins);

      const winnerFinal = winnerAfterStake + wLvlBonus;
      const loserFinal = loserAfterStake + lLvlBonus;

      if (wLvlBonus > 0) {
        await tx
          .insert(walletLedgerEntries)
          .values({
            txKey: `${winTxKey}:lvlup:${wNewLv}`,
            userId: winnerId,
            fromTelegramId: null,
            toTelegramId: winnerId,
            amount: wLvlBonus,
            txType: 'Earn',
            previousBalance: winnerAfterStake,
            newBalance: winnerFinal,
            relatedId,
            status: 'completed',
            description: `Level Up Reward (Level ${wOldLv} -> Level ${wNewLv})`,
          })
          .onConflictDoNothing({ target: walletLedgerEntries.txKey });
      }
      if (lLvlBonus > 0) {
        await tx
          .insert(walletLedgerEntries)
          .values({
            txKey: `${loseTxKey}:lvlup:${lNewLv}`,
            userId: loserId,
            fromTelegramId: null,
            toTelegramId: loserId,
            amount: lLvlBonus,
            txType: 'Earn',
            previousBalance: loserAfterStake,
            newBalance: loserFinal,
            relatedId,
            status: 'completed',
            description: `Level Up Reward (Level ${lOldLv} -> Level ${lNewLv})`,
          })
          .onConflictDoNothing({ target: walletLedgerEntries.txKey });
      }

      const now = new Date();
      await tx
        .update(tgUserProfiles)
        .set({ coins: winnerFinal, xp: wNextXp, level: wNewLv, updatedAt: now })
        .where(eq(tgUserProfiles.telegramUserId, winnerId));

      await tx
        .update(tgUserProfiles)
        .set({ coins: loserFinal, xp: lNextXp, level: lNewLv, updatedAt: now })
        .where(and(eq(tgUserProfiles.telegramUserId, loserId), sql`${tgUserProfiles.coins} >= ${stake}`));

      // 6. Update anime_duel_stats for both duelists
      const [wStat] = await tx
        .select()
        .from(animeDuelStats)
        .where(eq(animeDuelStats.telegramUserId, winnerId))
        .for('update')
        .limit(1);
      const nextStreak = (wStat?.winStreak ?? 0) + 1;
      await tx
        .update(animeDuelStats)
        .set({
          displayName: winnerName.slice(0, 100),
          wins: sql`${animeDuelStats.wins} + 1`,
          totalWon: sql`${animeDuelStats.totalWon} + ${stake}`,
          totalStaked: sql`${animeDuelStats.totalStaked} + ${stake}`,
          winStreak: nextStreak,
          bestStreak: Math.max(wStat?.bestStreak ?? 0, nextStreak),
          lastDuelAt: now,
          updatedAt: now,
        })
        .where(eq(animeDuelStats.telegramUserId, winnerId));

      await tx
        .update(animeDuelStats)
        .set({
          displayName: loserName.slice(0, 100),
          losses: sql`${animeDuelStats.losses} + 1`,
          totalStaked: sql`${animeDuelStats.totalStaked} + ${stake}`,
          winStreak: 0,
          lastDuelAt: now,
          updatedAt: now,
        })
        .where(eq(animeDuelStats.telegramUserId, loserId));

      // 7. Mark duel completed
      const summary = `${winnerName} used ${winnerTechnique} (${challengerWon ? challengerPower : opponentPower} pts) vs ${loserName}'s ${loserTechnique} (${challengerWon ? opponentPower : challengerPower} pts)`;
      const [completedDuel] = await tx
        .update(animeDuels)
        .set({
          status: 'completed',
          winnerId,
          winnerName,
          rewardCoins: stake,
          xpAwarded: winnerXpGain,
          summary,
          settledAt: now,
        })
        .where(eq(animeDuels.id, lockedDuel.id))
        .returning();

      return {
        duel: completedDuel,
        winnerId,
        winnerName,
        loserId,
        loserName,
        stake,
        winnerPrev,
        loserPrev,
        winnerXp: winnerXpGain,
        loserXp: loserXpGain,
        winnerTxId: winTx.id,
        loserTxId: loseTx.id,
        winnerTechnique,
        loserTechnique,
      };
    });

    // Re-fetch committed balances directly from DB AFTER commit!
    const [[freshWinner], [freshLoser]] = await Promise.all([
      db.select().from(tgUserProfiles).where(eq(tgUserProfiles.telegramUserId, settled.winnerId)).limit(1),
      db.select().from(tgUserProfiles).where(eq(tgUserProfiles.telegramUserId, settled.loserId)).limit(1),
    ]);

    return {
      ok: true,
      reason: 'duel_completed',
      duel: settled.duel,
      winnerId: settled.winnerId,
      winnerName: settled.winnerName,
      loserId: settled.loserId,
      loserName: settled.loserName,
      stake: settled.stake,
      winnerPrev: settled.winnerPrev,
      winnerNew: freshWinner ? Number(freshWinner.coins) : settled.winnerPrev + settled.stake,
      loserPrev: settled.loserPrev,
      loserNew: freshLoser ? Number(freshLoser.coins) : settled.loserPrev - settled.stake,
      winnerXp: settled.winnerXp,
      loserXp: settled.loserXp,
      winnerTxId: settled.winnerTxId,
      loserTxId: settled.loserTxId,
      winnerTechnique: settled.winnerTechnique,
      loserTechnique: settled.loserTechnique,
    };
  } catch (err) {
    if (err instanceof EconomyTxAbortError) {
      await logEconomyLedgerError({
        telegramUserId: opponentId,
        command: 'duelaccept',
        txKey: `duel:${candidate.id}`,
        errorCode: err.code,
        errorMessage: err.message,
        amount: candidate.stake,
      });
      return { ok: false, reason: err.code, errorMessage: err.message };
    }
    const msg = err instanceof Error ? err.message : 'Database error settling duel';
    await logEconomyLedgerError({
      telegramUserId: opponentId,
      command: 'duelaccept',
      txKey: `duel:${candidate.id}`,
      errorCode: 'duel_db_error',
      errorMessage: msg,
      amount: candidate.stake,
    });
    return {
      ok: false,
      reason: 'duel_db_error',
      errorMessage: 'Database transaction failed while settling the duel. No coins were changed.',
    };
  }
}

// ============================================================
// MAIN COMMAND ROUTER FOR ECONOMY REPAIR SUITE
// ============================================================

export async function handleEconomyRepairCommand(params: {
  updateId: number;
  command: string;
  rawArgsText: string;
  args: string[];
  message: TelegramMessage;
}): Promise<{
  handled: boolean;
  failed?: boolean;
  reason: string;
  command: string;
  replyMessageId?: number;
}> {
  const cmd = params.command.toLowerCase();
  if (!ECONOMY_REPAIR_COMMAND_NAMES.has(cmd)) {
    return { handled: false, reason: 'not_economy_repair_command', command: cmd };
  }

  const from = params.message.from;
  if (!from) {
    return { handled: false, reason: 'missing_sender', command: cmd };
  }

  const chatId = String(params.message.chat.id);
  const replyTo =
    params.message.chat.type === 'group' || params.message.chat.type === 'supergroup'
      ? params.message.message_id
      : undefined;
  const senderId = String(from.id);
  const senderName = getDisplayName(from);

  const sendHtml = async (
    text: string,
    reason: string,
    replyMarkup?: { inline_keyboard: Array<Array<Record<string, unknown>>> }
  ) => {
    const sent = await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      replyToMessageId: replyTo,
      disableWebPagePreview: true,
      text,
      replyMarkup,
    });
    if (!sent.ok) {
      return {
        handled: true,
        failed: !sent.chatInaccessible,
        reason: sent.chatInaccessible ? 'chat_inaccessible' : `telegram_send_failed:${sent.errorCode ?? 'unknown'}`,
        command: cmd,
      };
    }
    return { handled: true, failed: false, reason, command: cmd, replyMessageId: sent.messageId };
  };

  try {
    await ensureEconomyLedgerSchema();
    const config = await getEconomyConfig();

    // =========================================================================
    // 1. REAL-TIME BALANCE SYSTEM: /balance, /bal, /wallet, /mybalance
    // =========================================================================
    if (cmd === 'balance' || cmd === 'bal' || cmd === 'wallet' || cmd === 'mybalance') {
      let targetUser: { id: number | string; first_name?: string; last_name?: string; username?: string } = from;

      if (params.args.length > 0 && params.args[0].trim().length > 0) {
        const resolved = await resolveRealTelegramTarget({
          senderId,
          chatId,
          message: params.message,
          targetToken: params.args[0],
          usageMessage: `Usage: /${cmd} or /${cmd} @username`,
        });
        if (!resolved.ok) {
          if (resolved.reason !== 'self_target') {
            return await sendHtml(
              AnimeWarningMessage({
                commandName: cmd,
                title: 'Member Not Found',
                message: resolved.errorMessage,
              }),
              `balance_target_${resolved.reason}`
            );
          }
        } else {
          targetUser = {
            id: resolved.telegramUserId,
            first_name: resolved.firstName,
            last_name: resolved.lastName ?? undefined,
            username: resolved.username ?? undefined,
          };
        }
      } else if (params.message.reply_to_message?.from && !params.message.reply_to_message.from.is_bot) {
        targetUser = params.message.reply_to_message.from;
      }

      const snap = await getLiveWalletSnapshot(targetUser);
      return await sendHtml(formatWalletProfileCard(snap), 'balance_shown', buildWalletKeyboard());
    }

    // =========================================================================
    // 2. LIVE TRANSACTION LEDGER: /transactions, /history, /earnings, /spending, /lasttransaction
    // =========================================================================
    if (cmd === 'transactions' || cmd === 'history' || cmd === 'earnings' || cmd === 'spending') {
      await ensureLiveEconomyProfile(from);
      const filter: 'all' | 'earnings' | 'spending' =
        cmd === 'earnings' ? 'earnings' : cmd === 'spending' ? 'spending' : 'all';
      const pageArg = Number(params.args[0] || '1');
      const page = Number.isFinite(pageArg) && pageArg >= 1 ? Math.floor(pageArg) : 1;
      const pageData = await getUserLedgerPage({ telegramUserId: senderId, filter, page, pageSize: 6 });
      const payload = buildLedgerPagePayload({ filter, pageData, userName: senderName });
      return await sendHtml(payload.text, `${cmd}_ok`, payload.replyMarkup);
    }

    if (cmd === 'lasttransaction') {
      await ensureLiveEconomyProfile(from);
      const pageData = await getUserLedgerPage({ telegramUserId: senderId, filter: 'all', page: 1, pageSize: 1 });
      const latest = pageData.items[0];
      if (!latest) {
        return await sendHtml(
          AnimeInfoCard({
            theme: 'games',
            headerLabel: '୨୧ 🧾 LAST TRANSACTION 🧾 ୨୧',
            title: senderName,
            badge: 'NO RECORDS',
            lines: [
              'No transactions have been recorded for your wallet yet.',
              'Try /dailyreward, /work, /give, or /duel to make your first ledger entry!',
            ],
          }),
          'lasttransaction_empty',
          buildWalletKeyboard()
        );
      }
      const sign = latest.signedAmount > 0 ? '+' : latest.signedAmount < 0 ? '-' : '';
      return await sendHtml(
        AnimeInfoCard({
          theme: 'games',
          headerLabel: '୨୧ 🧾 LAST TRANSACTION 🧾 ୨୧',
          title: `Transaction #${latest.id} · ${latest.txType}`,
          badge: latest.status.toUpperCase(),
          lines: [
            `User ID: <code>${escapeReplyHtml(senderId)}</code>`,
            `Amount: <b>${sign}$${Math.abs(latest.signedAmount).toLocaleString()}</b>`,
            `Type: <b>${escapeReplyHtml(latest.txType)}</b>`,
            ...(latest.previousBalance !== null && latest.newBalance !== null
              ? [
                  `Previous Balance: <b>$${latest.previousBalance.toLocaleString()}</b>`,
                  `New Balance: <b>$${latest.newBalance.toLocaleString()}</b>`,
                ]
              : []),
            `Related ID: <code>${escapeReplyHtml(latest.relatedId || latest.txKey)}</code>`,
            `Status: <b>${escapeReplyHtml(latest.status)}</b>`,
            `Details: ${escapeReplyHtml(latest.description)}`,
            `Timestamp: <code>${escapeReplyHtml(formatUtcTimestamp(latest.createdAt))}</code>`,
          ],
        }),
        'lasttransaction_ok',
        buildWalletKeyboard()
      );
    }

    // =========================================================================
    // 3. REPAIRED ATOMIC /give SYSTEM
    // =========================================================================
    if (cmd === 'give') {
      const usageMsg = 'Usage: /give @username <amount> (or reply to a member with /give <amount>).';
      if (params.args.length === 0) {
        return await sendHtml(
          AnimeWarningMessage({ commandName: 'give', title: 'Transfer Details Required', message: usageMsg }),
          'give_usage'
        );
      }

      let targetToken: string | undefined;
      let amountToken: string | undefined;
      const replyUser = params.message.reply_to_message?.from;

      if (params.args.length === 1) {
        if (!replyUser) {
          return await sendHtml(
            AnimeWarningMessage({ commandName: 'give', title: 'Recipient Required', message: usageMsg }),
            'give_usage'
          );
        }
        amountToken = params.args[0];
      } else {
        const firstAmt = parseStrictPositiveInt(params.args[0], config.maxGiveAmount);
        const secondAmt = parseStrictPositiveInt(params.args[1], config.maxGiveAmount);
        if (firstAmt === null && secondAmt !== null) {
          targetToken = params.args[0];
          amountToken = params.args[1];
        } else if (firstAmt !== null && secondAmt === null) {
          amountToken = params.args[0];
          targetToken = params.args[1];
        } else {
          targetToken = params.args[0];
          amountToken = params.args[1];
        }
      }

      const amount = parseStrictPositiveInt(amountToken, config.maxGiveAmount);
      if (amount === null) {
        return await sendHtml(
          AnimeWarningMessage({
            commandName: 'give',
            title: 'Invalid Coin Amount',
            message: `Please enter a positive whole coin amount between 1 and ${config.maxGiveAmount.toLocaleString()}. Negative or zero amounts are not allowed.`,
          }),
          'give_invalid_amount'
        );
      }

      const resolved = await resolveRealTelegramTarget({
        senderId,
        chatId,
        message: params.message,
        targetToken,
        usageMessage: usageMsg,
      });
      if (!resolved.ok) {
        return await sendHtml(
          AnimeWarningMessage({
            commandName: 'give',
            title: 'Invalid Recipient',
            message: resolved.errorMessage,
          }),
          `give_${resolved.reason}`
        );
      }

      const baseTxKey =
        params.updateId !== 0
          ? `give:${params.updateId}:${senderId}:${resolved.telegramUserId}`
          : `give:0:${senderId}:${resolved.telegramUserId}:${Date.now()}:${crypto.randomBytes(5).toString('hex')}`;
      const relatedId = `give_${params.updateId || Date.now()}`;

      const transfer = await executeAtomicTransfer({
        sender: from,
        recipient: {
          id: resolved.telegramUserId,
          first_name: resolved.firstName,
          last_name: resolved.lastName ?? undefined,
          username: resolved.username ?? undefined,
        },
        amount,
        baseTxKey,
        relatedId,
        senderTxType: 'Give',
        recipientTxType: 'Receive',
        senderDescription: `Sent $${amount.toLocaleString()} to ${resolved.firstName}`,
        recipientDescription: `Received $${amount.toLocaleString()} from ${senderName}`,
        senderXpDelta: 5,
        recipientXpDelta: 0,
        command: 'give',
      });

      if (!transfer.ok) {
        return await sendHtml(
          AnimeErrorMessage({
            commandName: 'give',
            reason: transfer.errorMessage || 'Transfer could not be completed.',
            solution:
              transfer.errorCode === 'insufficient_balance'
                ? 'Check your live balance with /balance before transferring.'
                : 'No coins were moved.',
          }),
          `give_${transfer.errorCode || 'failed'}`
        );
      }

      const card = formatTransactionCompletedCard({
        title: 'TRANSACTION COMPLETED — COIN TRANSFER',
        previousBalance: transfer.sender.previousBalance,
        earned: transfer.sender.levelUpBonusCoins,
        spent: amount,
        newBalance: transfer.sender.newBalance,
        txId: transfer.senderTxId,
        relatedId: transfer.relatedId,
        xpGained: transfer.sender.xpGained,
        leveledUp: transfer.sender.leveledUp,
        newLevel: transfer.sender.newLevel,
        levelUpBonusCoins: transfer.sender.levelUpBonusCoins,
        extraLines: [
          `👤 <b>Sender:</b> ${escapeReplyHtml(senderName)} (<code>$${transfer.sender.previousBalance.toLocaleString()}</code> → <code>$${transfer.sender.newBalance.toLocaleString()}</code>)`,
          `🎯 <b>Recipient:</b> ${escapeReplyHtml(resolved.firstName)} (<code>$${transfer.recipient.previousBalance.toLocaleString()}</code> → <code>$${transfer.recipient.newBalance.toLocaleString()}</code> · Ledger <code>#${transfer.recipientTxId}</code>)`,
        ],
      });

      return await sendHtml(card, 'give_success', buildWalletKeyboard());
    }

    // =========================================================================
    // 4. REDESIGNED OPT-IN COIN CHALLENGE: /rob, /robstatus, /robhelp, /robhistory
    // =========================================================================
    if (cmd === 'robhelp') {
      return await sendHtml(
        AnimeInfoCard({
          theme: 'games',
          headerLabel: '୨୧ 🎯 OPT-IN COIN CHALLENGE RULES 🎯 ୨୧',
          title: 'Fair Virtual Coin Challenge (/rob)',
          badge: 'OPT-IN ONLY',
          lines: [
            '1. <b>Opt-In Consent Required:</b> Both you and your target must run <code>/rob optin</code> first.',
            '2. <b>Opt-Out Anytime:</b> Run <code>/rob optout</code> to immediately leave the Coin Challenge.',
            `3. <b>Fair Capped Stakes:</b> Max stake is <b>$${config.robMaxStake.toLocaleString()}</b> and never exceeds <b>${config.robMaxTargetPct}%</b> of the target's live balance.`,
            `4. <b>Fair Odds:</b> <b>${config.robSuccessChance}%</b> Win Stake · <b>${config.robGuardChance}%</b> Guard Fine (-$${config.robGuardPenalty}) · <b>${Math.max(0, 100 - config.robSuccessChance - config.robGuardChance)}%</b> Clean Evade ($0).`,
            `5. <b>Cooldowns:</b> <b>${config.robCooldownSeconds}s</b> between attempts · <b>${config.robRepeatTargetCooldownSeconds}s</b> repeat-target protection.`,
            '6. <b>Permanent Ledger:</b> Every outcome is committed atomically to PostgreSQL.',
            '✧ Commands: <code>/rob @username [stake]</code> · <code>/rob optin</code> · <code>/rob optout</code> · <code>/robstatus</code> · <code>/robhistory</code>',
          ],
        }),
        'robhelp_ok',
        AnimeInlineKeyboard(
          [
            [
              { text: '🔄 Toggle Opt-In', callback_data: 'econ:rob:toggle' },
              { text: '📊 My Rob Status', callback_data: 'econ:rob:status' },
            ],
          ],
          { homeCallback: 'home:main', closeCallback: 'kui:close' }
        )
      );
    }

    if (cmd === 'robstatus') {
      const [wallet, robProf] = await Promise.all([
        ensureLiveEconomyProfile(from),
        ensureRobProfile(senderId),
      ]);
      const nowMs = Date.now();
      const cdRem =
        robProf.lastRobAt && nowMs - new Date(robProf.lastRobAt).getTime() < config.robCooldownSeconds * 1000
          ? Math.ceil((config.robCooldownSeconds * 1000 - (nowMs - new Date(robProf.lastRobAt).getTime())) / 1000)
          : 0;
      return await sendHtml(
        AnimeInfoCard({
          theme: 'games',
          headerLabel: '୨୧ 🎯 COIN CHALLENGE STATUS 🎯 ୨୧',
          title: senderName,
          badge: robProf.optedIn ? 'OPTED IN' : 'OPTED OUT',
          lines: [
            `Participation: <b>${robProf.optedIn ? '🟢 OPTED IN (Active)' : '🔴 OPTED OUT (Protected)'}</b>`,
            `Live Wallet Balance: <b>$${wallet.coins.toLocaleString()}</b>`,
            `Record: <b>${robProf.wins} Wins</b> · <b>${robProf.guards} Guard Fines</b> · <b>${robProf.losses} Defenses Lost</b>`,
            `Total Won / Lost: <b>+$${robProf.totalWon.toLocaleString()}</b> / <b>-$${robProf.totalLost.toLocaleString()}</b>`,
            `Cooldown: <b>${cdRem > 0 ? `${formatSecondsShort(cdRem)} remaining` : 'Ready'}</b>`,
            `Max Stake Cap: <b>$${config.robMaxStake.toLocaleString()}</b> (max ${config.robMaxTargetPct}% of target balance)`,
          ],
          footer: 'Toggle anytime with /rob optin or /rob optout.',
        }),
        'robstatus_ok',
        AnimeInlineKeyboard(
          [
            [
              {
                text: robProf.optedIn ? '🔴 Opt Out' : '🟢 Opt In',
                callback_data: 'econ:rob:toggle',
              },
              { text: '📜 Rob History', callback_data: 'econ:tx:rob:1' },
            ],
          ],
          { homeCallback: 'home:main', closeCallback: 'kui:close' }
        )
      );
    }

    if (cmd === 'robhistory') {
      await ensureLiveEconomyProfile(from);
      const pageArg = Number(params.args[0] || '1');
      const page = Number.isFinite(pageArg) && pageArg >= 1 ? Math.floor(pageArg) : 1;
      const pageData = await getUserLedgerPage({ telegramUserId: senderId, filter: 'rob', page, pageSize: 6 });
      const payload = buildLedgerPagePayload({ filter: 'rob', pageData, userName: senderName });
      return await sendHtml(payload.text, 'robhistory_ok', payload.replyMarkup);
    }

    if (cmd === 'rob') {
      const sub = (params.args[0] || '').toLowerCase();
      if (sub === 'optin' || sub === 'join' || sub === 'on') {
        await ensureLiveEconomyProfile(from);
        await ensureRobProfile(senderId);
        await db
          .update(robChallengeProfiles)
          .set({ optedIn: true, updatedAt: new Date() })
          .where(eq(robChallengeProfiles.telegramUserId, senderId));
        return await sendHtml(
          AnimeInfoCard({
            theme: 'games',
            headerLabel: '୨୧ 🎯 COIN CHALLENGE OPT-IN 🎯 ୨୧',
            title: `${senderName} joined the Coin Challenge!`,
            badge: 'OPTED IN',
            lines: [
              'You can now challenge other opted-in players with <code>/rob @username [stake]</code>.',
              `Capped stakes: max <b>$${config.robMaxStake.toLocaleString()}</b> &amp; max <b>${config.robMaxTargetPct}%</b> of target balance.`,
              'Leave anytime with <code>/rob optout</code>.',
            ],
          }),
          'rob_opted_in'
        );
      }

      if (sub === 'optout' || sub === 'leave' || sub === 'off') {
        await ensureLiveEconomyProfile(from);
        await ensureRobProfile(senderId);
        await db
          .update(robChallengeProfiles)
          .set({ optedIn: false, updatedAt: new Date() })
          .where(eq(robChallengeProfiles.telegramUserId, senderId));
        return await sendHtml(
          AnimeInfoCard({
            theme: 'games',
            headerLabel: '୨୧ 🛡️ COIN CHALLENGE OPT-OUT 🛡️ ୨୧',
            title: `${senderName} opted out safely`,
            badge: 'PROTECTED',
            lines: [
              'Your wallet is protected from Coin Challenge attempts.',
              'Re-join anytime with <code>/rob optin</code>.',
            ],
          }),
          'rob_opted_out'
        );
      }

      // Challenge another opted-in player
      const challengerRob = await ensureRobProfile(senderId);
      if (!challengerRob.optedIn) {
        return await sendHtml(
          AnimeWarningMessage({
            commandName: 'rob',
            title: 'Opt-In Required',
            message: 'You must opt into the Virtual Coin Challenge before challenging anyone. Run /rob optin first!',
          }),
          'rob_challenger_not_opted_in',
          AnimeInlineKeyboard([[{ text: '🟢 Opt In Now', callback_data: 'econ:rob:toggle' }]], {
            homeCallback: 'home:main',
            closeCallback: 'kui:close',
          })
        );
      }

      // Parse target + optional stake
      let targetToken: string | undefined;
      let stakeToken: string | undefined;
      const replyUser = params.message.reply_to_message?.from;
      if (params.args.length === 0) {
        if (!replyUser) {
          return await sendHtml(
            AnimeWarningMessage({
              commandName: 'rob',
              title: 'Select an Opted-In Opponent',
              message: 'Usage: /rob @username [stake] (or reply to an opted-in member). Use /robhelp for rules.',
            }),
            'rob_usage'
          );
        }
      } else if (params.args.length === 1 && replyUser && parseStrictPositiveInt(params.args[0], config.robMaxStake)) {
        stakeToken = params.args[0];
      } else {
        targetToken = params.args[0];
        stakeToken = params.args[1];
      }

      const resolved = await resolveRealTelegramTarget({
        senderId,
        chatId,
        message: params.message,
        targetToken,
        usageMessage: 'Usage: /rob @username [stake] (or reply to an opted-in member).',
      });
      if (!resolved.ok) {
        return await sendHtml(
          AnimeWarningMessage({ commandName: 'rob', title: 'Invalid Target', message: resolved.errorMessage }),
          `rob_${resolved.reason}`
        );
      }

      const targetId = resolved.telegramUserId;
      const targetRob = await ensureRobProfile(targetId);
      if (!targetRob.optedIn) {
        return await sendHtml(
          AnimeWarningMessage({
            commandName: 'rob',
            title: 'Target Not Opted In',
            message: `${resolved.firstName} has not opted into the Coin Challenge. Only opted-in players can participate (/rob optin).`,
          }),
          'rob_target_not_opted_in'
        );
      }

      const nowMs = Date.now();
      if (challengerRob.lastRobAt) {
        const elapsed = nowMs - new Date(challengerRob.lastRobAt).getTime();
        if (elapsed < config.robCooldownSeconds * 1000) {
          const wait = Math.ceil((config.robCooldownSeconds * 1000 - elapsed) / 1000);
          return await sendHtml(
            AnimeWarningMessage({
              commandName: 'rob',
              title: 'Cooldown Active',
              message: `Wait ${formatSecondsShort(wait)} before your next Coin Challenge attempt.`,
            }),
            'rob_cooldown'
          );
        }
        if (
          challengerRob.lastTargetUserId === targetId &&
          elapsed < config.robRepeatTargetCooldownSeconds * 1000
        ) {
          const wait = Math.ceil((config.robRepeatTargetCooldownSeconds * 1000 - elapsed) / 1000);
          return await sendHtml(
            AnimeWarningMessage({
              commandName: 'rob',
              title: 'Repeat Target Protection',
              message: `Please wait ${formatSecondsShort(wait)} before targeting ${resolved.firstName} again.`,
            }),
            'rob_repeat_target_cooldown'
          );
        }
      }

      if (targetRob.lastTargetedAt) {
        const targetElapsed = nowMs - new Date(targetRob.lastTargetedAt).getTime();
        if (targetElapsed < config.robRepeatTargetCooldownSeconds * 1000) {
          const wait = Math.ceil((config.robRepeatTargetCooldownSeconds * 1000 - targetElapsed) / 1000);
          return await sendHtml(
            AnimeWarningMessage({
              commandName: 'rob',
              title: 'Target Recently Challenged',
              message: `${resolved.firstName} is under brief cooldown protection (${formatSecondsShort(wait)} remaining).`,
            }),
            'rob_target_cooldown'
          );
        }
      }

      // Compute capped fair stake from fresh DB balances
      const [challengerWallet, targetWallet] = await Promise.all([
        ensureLiveEconomyProfile(from),
        ensureLiveEconomyProfile({
          id: targetId,
          first_name: resolved.firstName,
          last_name: resolved.lastName ?? undefined,
          username: resolved.username ?? undefined,
        }),
      ]);

      const maxPctStake = Math.floor((targetWallet.coins * config.robMaxTargetPct) / 100);
      const maxAllowedStake = Math.min(config.robMaxStake, maxPctStake);
      if (maxAllowedStake < 10) {
        return await sendHtml(
          AnimeWarningMessage({
            commandName: 'rob',
            title: 'Target Balance Too Low',
            message: `${resolved.firstName}'s balance is too small for a capped Coin Challenge right now (minimum stake $10).`,
          }),
          'rob_target_low_balance'
        );
      }

      const requestedStake = stakeToken ? parseStrictPositiveInt(stakeToken, config.robMaxStake) : null;
      if (stakeToken && requestedStake === null) {
        return await sendHtml(
          AnimeWarningMessage({
            commandName: 'rob',
            title: 'Invalid Stake',
            message: `Stake must be a positive whole number up to $${config.robMaxStake.toLocaleString()}.`,
          }),
          'rob_invalid_stake'
        );
      }
      const stake = Math.max(10, Math.min(requestedStake ?? maxAllowedStake, maxAllowedStake));
      const baseTxKey =
        params.updateId !== 0
          ? `rob:${params.updateId}:${senderId}:${targetId}`
          : `rob:0:${senderId}:${targetId}:${nowMs}:${crypto.randomBytes(5).toString('hex')}`;
      const relatedId = `rob_${params.updateId || nowMs}`;

      // Fair cryptographic roll: success / guard fine / clean evade
      const roll = crypto.randomInt(0, 100);
      const nowDate = new Date(nowMs);

      if (roll < config.robSuccessChance) {
        // Challenger wins capped stake from opted-in target atomically!
        const xfer = await executeAtomicTransfer({
          sender: {
            id: targetId,
            first_name: resolved.firstName,
            last_name: resolved.lastName ?? undefined,
            username: resolved.username ?? undefined,
          },
          recipient: from,
          amount: stake,
          baseTxKey,
          relatedId,
          senderTxType: 'Game Loss',
          recipientTxType: 'Game Reward',
          senderDescription: `Coin Challenge vs ${senderName} (-$${stake.toLocaleString()})`,
          recipientDescription: `Coin Challenge victory vs ${resolved.firstName} (+$${stake.toLocaleString()})`,
          recipientXpDelta: 15,
          command: 'rob',
        });

        if (!xfer.ok) {
          return await sendHtml(
            AnimeErrorMessage({
              commandName: 'rob',
              reason: xfer.errorMessage || 'Coin Challenge could not be settled.',
            }),
            `rob_${xfer.errorCode || 'failed'}`
          );
        }

        await Promise.all([
          db
            .update(robChallengeProfiles)
            .set({
              wins: sql`${robChallengeProfiles.wins} + 1`,
              totalWon: sql`${robChallengeProfiles.totalWon} + ${stake}`,
              lastRobAt: nowDate,
              lastTargetUserId: targetId,
              updatedAt: nowDate,
            })
            .where(eq(robChallengeProfiles.telegramUserId, senderId)),
          db
            .update(robChallengeProfiles)
            .set({
              losses: sql`${robChallengeProfiles.losses} + 1`,
              totalLost: sql`${robChallengeProfiles.totalLost} + ${stake}`,
              lastTargetedAt: nowDate,
              updatedAt: nowDate,
            })
            .where(eq(robChallengeProfiles.telegramUserId, targetId)),
        ]);

        return await sendHtml(
          formatTransactionCompletedCard({
            title: 'COIN CHALLENGE SUCCESSFUL',
            previousBalance: xfer.recipient.previousBalance,
            earned: stake + xfer.recipient.levelUpBonusCoins,
            spent: 0,
            newBalance: xfer.recipient.newBalance,
            txId: xfer.recipientTxId,
            relatedId: xfer.relatedId,
            xpGained: xfer.recipient.xpGained,
            leveledUp: xfer.recipient.leveledUp,
            newLevel: xfer.recipient.newLevel,
            levelUpBonusCoins: xfer.recipient.levelUpBonusCoins,
            extraLines: [
              `🎯 <b>Opponent:</b> ${escapeReplyHtml(resolved.firstName)} (<code>$${xfer.sender.previousBalance.toLocaleString()}</code> → <code>$${xfer.sender.newBalance.toLocaleString()}</code>)`,
            ],
          }),
          'rob_win',
          buildWalletKeyboard()
        );
      }

      if (roll < config.robSuccessChance + config.robGuardChance) {
        // Guard patrol fine (capped so balance never goes negative!)
        const penalty = Math.min(config.robGuardPenalty, challengerWallet.coins);
        const res = await executeAtomicWalletChange({
          user: from,
          coinsDelta: -penalty,
          xpDelta: 5,
          txType: 'Game Loss',
          description: `Coin Challenge guard fine vs ${resolved.firstName} (-$${penalty.toLocaleString()})`,
          txKey: baseTxKey,
          relatedId,
          command: 'rob',
        });

        if (!res.ok) {
          return await sendHtml(
            AnimeErrorMessage({
              commandName: 'rob',
              reason: res.errorMessage || 'Could not settle guard penalty.',
            }),
            `rob_${res.errorCode || 'failed'}`
          );
        }

        await db
          .update(robChallengeProfiles)
          .set({
            guards: sql`${robChallengeProfiles.guards} + 1`,
            totalLost: sql`${robChallengeProfiles.totalLost} + ${penalty}`,
            lastRobAt: nowDate,
            lastTargetUserId: targetId,
            updatedAt: nowDate,
          })
          .where(eq(robChallengeProfiles.telegramUserId, senderId));

        return await sendHtml(
          formatTransactionCompletedCard({
            title: 'GUARD PATROL INTERCEPTED',
            previousBalance: res.previousBalance,
            earned: res.levelUpBonusCoins,
            spent: penalty,
            newBalance: res.newBalance,
            txId: res.txId,
            relatedId,
            xpGained: res.xpGained,
            extraLines: [
              `🛡️ Guard patrols spotted your challenge against <b>${escapeReplyHtml(resolved.firstName)}</b> and charged a capped $${penalty.toLocaleString()} fine.`,
            ],
          }),
          'rob_guarded',
          buildWalletKeyboard()
        );
      }

      // Clean evade: record 0-coin audit ledger entry so EVERY outcome is traceable!
      const evadeRes = await executeAtomicWalletChange({
        user: from,
        coinsDelta: 0,
        xpDelta: 5,
        txType: 'Game Loss',
        description: `Coin Challenge evaded by ${resolved.firstName} ($0 changed)`,
        txKey: baseTxKey,
        relatedId,
        command: 'rob',
      });

      if (!evadeRes.ok) {
        return await sendHtml(
          AnimeErrorMessage({
            commandName: 'rob',
            reason: evadeRes.errorMessage || 'Duplicate challenge blocked.',
          }),
          `rob_${evadeRes.errorCode || 'failed'}`
        );
      }

      await db
        .update(robChallengeProfiles)
        .set({
          lastRobAt: nowDate,
          lastTargetUserId: targetId,
          updatedAt: nowDate,
        })
        .where(eq(robChallengeProfiles.telegramUserId, senderId));

      return await sendHtml(
        formatTransactionCompletedCard({
          title: 'COIN CHALLENGE EVADED',
          previousBalance: evadeRes.previousBalance,
          earned: evadeRes.levelUpBonusCoins,
          spent: 0,
          newBalance: evadeRes.newBalance,
          txId: evadeRes.txId,
          relatedId,
          xpGained: evadeRes.xpGained,
          extraLines: [
            `💨 <b>${escapeReplyHtml(resolved.firstName)}</b> dodged your Coin Challenge cleanly — no coins changed.`,
          ],
        }),
        'rob_evaded',
        buildWalletKeyboard()
      );
    }

    // =========================================================================
    // 5. SAFE /kill DEPRECATION -> NON-GRAPHIC ANIME DUEL
    // =========================================================================
    if (cmd === 'kill') {
      return await sendHtml(
        AnimeInfoCard({
          theme: 'games',
          headerLabel: '୨୧ ⚔️ ANIME DUEL UPGRADE ⚔️ ୨୧',
          title: '/kill Has Been Upgraded to Anime Duel!',
          badge: 'MIGRATED TO /duel',
          lines: [
            'The old /kill combat command has been safely retired and replaced with our friendly, non-graphic <b>Anime Duel</b> mini-game!',
            'All historical balances, XP, and past records remain 100% preserved.',
            '✧ Challenge someone: <code>/duel @username [stake]</code> (or reply with <code>/duel 100</code>)',
            '✧ Accept / Decline: <code>/duelaccept</code> · <code>/dueldecline</code>',
            '✧ Stats &amp; Top Duelists: <code>/duelstats</code> · <code>/duelhistory</code> · <code>/topduel</code>',
          ],
        }),
        'kill_deprecated_use_duel',
        AnimeInlineKeyboard(
          [
            [
              { text: '⚔️ Duel Stats', callback_data: 'econ:duelstats' },
              { text: '🏆 Top Duelists', callback_data: 'econ:topduel' },
            ],
          ],
          { homeCallback: 'home:main', closeCallback: 'kui:close' }
        )
      );
    }

    // /duel @username [stake]
    if (cmd === 'duel') {
      let targetToken: string | undefined;
      let stakeToken: string | undefined;
      const replyUser = params.message.reply_to_message?.from;

      if (params.args.length === 0 && !replyUser) {
        return await sendHtml(
          AnimeWarningMessage({
            commandName: 'duel',
            title: 'Challenge a Duelist',
            message: `Usage: /duel @username [stake] (default $100, range $${config.duelMinStake}–$${config.duelMaxStake.toLocaleString()}). Both players must accept!`,
          }),
          'duel_usage'
        );
      }

      if (params.args.length === 1 && replyUser && parseStrictPositiveInt(params.args[0], config.duelMaxStake)) {
        stakeToken = params.args[0];
      } else {
        targetToken = params.args[0];
        stakeToken = params.args[1];
      }

      const resolved = await resolveRealTelegramTarget({
        senderId,
        chatId,
        message: params.message,
        targetToken,
        usageMessage: `Usage: /duel @username [stake] (range $${config.duelMinStake}–$${config.duelMaxStake.toLocaleString()}).`,
      });
      if (!resolved.ok) {
        return await sendHtml(
          AnimeWarningMessage({ commandName: 'duel', title: 'Invalid Opponent', message: resolved.errorMessage }),
          `duel_${resolved.reason}`
        );
      }

      const defaultStake = Math.min(100, config.duelMaxStake);
      let stake = defaultStake;
      if (stakeToken) {
        const parsedStake = parseStrictPositiveInt(stakeToken, config.duelMaxStake);
        if (parsedStake === null || parsedStake < config.duelMinStake) {
          return await sendHtml(
            AnimeWarningMessage({
              commandName: 'duel',
              title: 'Invalid Duel Stake',
              message: `Duel stake must be a whole number between $${config.duelMinStake} and $${config.duelMaxStake.toLocaleString()}.`,
            }),
            'duel_invalid_stake'
          );
        }
        stake = parsedStake;
      }

      const [challengerWallet, challengerStats] = await Promise.all([
        ensureLiveEconomyProfile(from),
        ensureDuelStats(senderId, senderName),
      ]);

      if (challengerStats.lastDuelAt) {
        const elapsed = Date.now() - new Date(challengerStats.lastDuelAt).getTime();
        if (elapsed < config.duelCooldownSeconds * 1000) {
          const wait = Math.ceil((config.duelCooldownSeconds * 1000 - elapsed) / 1000);
          return await sendHtml(
            AnimeWarningMessage({
              commandName: 'duel',
              title: 'Duel Cooldown Active',
              message: `Rest for ${formatSecondsShort(wait)} before starting another Anime Duel.`,
            }),
            'duel_cooldown'
          );
        }
      }

      if (challengerWallet.coins < stake) {
        return await sendHtml(
          AnimeWarningMessage({
            commandName: 'duel',
            title: 'Insufficient Coins for Stake',
            message: `You need $${stake.toLocaleString()} to issue this duel challenge (your live balance: $${challengerWallet.coins.toLocaleString()}).`,
          }),
          'duel_insufficient_balance'
        );
      }

      const duelKey =
        params.updateId !== 0
          ? `duel_req:${params.updateId}:${senderId}:${resolved.telegramUserId}`
          : `duel_req:${Date.now()}:${senderId}:${resolved.telegramUserId}:${crypto.randomBytes(4).toString('hex')}`;
      const expiresAt = new Date(Date.now() + config.duelExpirySeconds * 1000);

      const inserted = await db
        .insert(animeDuels)
        .values({
          duelKey,
          chatId,
          challengerId: senderId,
          challengerName: senderName.slice(0, 100),
          opponentId: resolved.telegramUserId,
          opponentName: resolved.firstName.slice(0, 100),
          stake,
          status: 'pending',
          expiresAt,
        })
        .onConflictDoNothing({ target: animeDuels.duelKey })
        .returning();

      if (inserted.length === 0) {
        return await sendHtml(
          AnimeWarningMessage({
            commandName: 'duel',
            title: 'Duplicate Challenge Blocked',
            message: 'This duel request was already created.',
          }),
          'duel_duplicate_request'
        );
      }

      const duel = inserted[0];
      return await sendHtml(
        AnimeInfoCard({
          theme: 'games',
          headerLabel: '୨୧ ⚔️ ANIME DUEL CHALLENGE ⚔️ ୨୧',
          title: `${senderName} challenges ${resolved.firstName}!`,
          badge: `DUEL #${duel.id}`,
          lines: [
            `Challenger: <b>${escapeReplyHtml(senderName)}</b>`,
            `Opponent: <b>${escapeReplyHtml(resolved.firstName)}</b>`,
            `Virtual Coin Stake: <b>$${stake.toLocaleString()}</b>`,
            `XP Rewards: <b>+${config.duelWinnerXp} XP</b> (Winner) · <b>+${config.duelParticipantXp} XP</b> (Participant)`,
            `Expires in: <b>${formatSecondsShort(config.duelExpirySeconds)}</b>`,
            `✧ <b>${escapeReplyHtml(resolved.firstName)}</b>: Tap Accept below or type <code>/duelaccept ${duel.id}</code> (or <code>/dueldecline ${duel.id}</code>).`,
          ],
        }),
        'duel_created',
        AnimeInlineKeyboard(
          [
            [
              { text: `⚔️ Accept Duel ($${stake})`, callback_data: `econ:duel:accept:${duel.id}` },
              { text: '✖️ Decline', callback_data: `econ:duel:decline:${duel.id}` },
            ],
          ],
          { homeCallback: 'home:main' }
        )
      );
    }

    if (cmd === 'duelaccept') {
      const duelIdArg = params.args[0] ? parseStrictPositiveInt(params.args[0]) : undefined;
      const result = await settlePendingAnimeDuel({
        duelId: duelIdArg ?? undefined,
        opponentUser: from,
        chatId,
      });

      if (!result.ok) {
        return await sendHtml(
          AnimeWarningMessage({
            commandName: 'duelaccept',
            title: 'Could Not Accept Duel',
            message: result.errorMessage || 'No pending duel could be accepted.',
          }),
          result.reason
        );
      }

      const card = formatTransactionCompletedCard({
        title: `ANIME DUEL #${result.duel!.id} COMPLETE — ${result.winnerName} WINS!`,
        previousBalance: result.winnerPrev!,
        earned: result.stake!,
        spent: 0,
        newBalance: result.winnerNew!,
        txId: result.winnerTxId,
        relatedId: `duel_${result.duel!.id}`,
        xpGained: result.winnerXp,
        extraLines: [
          `✨ <b>${escapeReplyHtml(result.winnerName!)}</b> unleashed <i>${escapeReplyHtml(result.winnerTechnique!)}</i> vs <b>${escapeReplyHtml(result.loserName!)}</b>'s <i>${escapeReplyHtml(result.loserTechnique!)}</i>!`,
          `🏆 <b>Winner (${escapeReplyHtml(result.winnerName!)}):</b> <code>$${result.winnerPrev!.toLocaleString()}</code> → <code>$${result.winnerNew!.toLocaleString()}</code> (+${result.winnerXp} XP)`,
          `🌸 <b>Challenger (${escapeReplyHtml(result.loserName!)}):</b> <code>$${result.loserPrev!.toLocaleString()}</code> → <code>$${result.loserNew!.toLocaleString()}</code> (+${result.loserXp} XP · Ledger <code>#${result.loserTxId}</code>)`,
        ],
      });
      return await sendHtml(card, 'duel_accepted_completed', buildWalletKeyboard());
    }

    if (cmd === 'dueldecline') {
      const duelIdArg = params.args[0] ? parseStrictPositiveInt(params.args[0]) : undefined;
      const [duel] = duelIdArg
        ? await db.select().from(animeDuels).where(eq(animeDuels.id, duelIdArg)).limit(1)
        : await db
            .select()
            .from(animeDuels)
            .where(
              and(
                eq(animeDuels.status, 'pending'),
                or(eq(animeDuels.opponentId, senderId), eq(animeDuels.challengerId, senderId))
              )
            )
            .orderBy(desc(animeDuels.createdAt))
            .limit(1);

      if (!duel || duel.status !== 'pending') {
        return await sendHtml(
          AnimeWarningMessage({
            commandName: 'dueldecline',
            title: 'No Pending Duel',
            message: 'You have no pending Anime Duel to decline.',
          }),
          'duel_decline_not_found'
        );
      }

      if (duel.opponentId !== senderId && duel.challengerId !== senderId) {
        return await sendHtml(
          AnimeWarningMessage({
            commandName: 'dueldecline',
            title: 'Not Your Duel',
            message: 'Only participants of this duel can decline or cancel it.',
          }),
          'duel_decline_forbidden'
        );
      }

      await db
        .update(animeDuels)
        .set({ status: 'declined', settledAt: new Date() })
        .where(and(eq(animeDuels.id, duel.id), eq(animeDuels.status, 'pending')));

      return await sendHtml(
        AnimeInfoCard({
          theme: 'games',
          headerLabel: '୨୧ 🌸 ANIME DUEL DECLINED 🌸 ୨୧',
          title: `Duel #${duel.id} Cancelled`,
          badge: 'DECLINED',
          lines: [
            `${escapeReplyHtml(senderName)} declined Anime Duel #${duel.id} ($${duel.stake.toLocaleString()} stake).`,
            'No coins were deducted from either wallet.',
          ],
        }),
        'duel_declined'
      );
    }

    if (cmd === 'duelstats') {
      const stats = await ensureDuelStats(senderId, senderName);
      const total = stats.wins + stats.losses + stats.draws;
      const winRate = total > 0 ? Math.round((stats.wins / total) * 100) : 0;
      return await sendHtml(
        AnimeInfoCard({
          theme: 'games',
          headerLabel: '୨୧ ⚔️ ANIME DUEL STATS ⚔️ ୨୧',
          title: senderName,
          badge: `${winRate}% WIN RATE`,
          lines: [
            `Matches Played: <b>${total}</b>`,
            `Wins / Losses: <b>${stats.wins}W</b> / <b>${stats.losses}L</b>`,
            `Win Streak: <b>${stats.winStreak}</b> (Best: ${stats.bestStreak})`,
            `Total Coins Won: <b>+$${stats.totalWon.toLocaleString()}</b>`,
            `Total Staked: <b>$${stats.totalStaked.toLocaleString()}</b>`,
            `Last Duel: <code>${escapeReplyHtml(formatUtcTimestamp(stats.lastDuelAt))}</code>`,
          ],
        }),
        'duelstats_ok',
        AnimeInlineKeyboard(
          [
            [
              { text: '🏆 Top Duelists', callback_data: 'econ:topduel' },
              { text: '💗 Wallet', callback_data: 'econ:wallet:refresh' },
            ],
          ],
          { homeCallback: 'home:main', closeCallback: 'kui:close' }
        )
      );
    }

    if (cmd === 'duelhistory') {
      const rows = await db
        .select()
        .from(animeDuels)
        .where(or(eq(animeDuels.challengerId, senderId), eq(animeDuels.opponentId, senderId)))
        .orderBy(desc(animeDuels.createdAt))
        .limit(8);

      const lines =
        rows.length > 0
          ? rows.map((d) => {
              const outcome =
                d.status === 'completed'
                  ? d.winnerId === senderId
                    ? `🏆 WON +$${d.rewardCoins.toLocaleString()}`
                    : `🌸 LOST -$${d.rewardCoins.toLocaleString()}`
                  : d.status.toUpperCase();
              return `<code>#${d.id}</code> <b>${escapeReplyHtml(d.challengerName)}</b> vs <b>${escapeReplyHtml(d.opponentName)}</b> · $${d.stake.toLocaleString()} · <b>${outcome}</b>`;
            })
          : ['No Anime Duels recorded yet. Challenge someone with <code>/duel @username 100</code>!'];

      return await sendHtml(
        AnimeInfoCard({
          theme: 'games',
          headerLabel: '୨୧ 📜 ANIME DUEL HISTORY 📜 ୨୧',
          title: senderName,
          badge: `${rows.length} MATCHES`,
          lines,
        }),
        'duelhistory_ok',
        buildWalletKeyboard()
      );
    }

    if (cmd === 'topduel') {
      const top = await db
        .select()
        .from(animeDuelStats)
        .orderBy(desc(animeDuelStats.wins), desc(animeDuelStats.totalWon))
        .limit(10);

      const medals = ['🥇', '🥈', '🥉'];
      const lines =
        top.length > 0
          ? top.map(
              (r, i) =>
                `${medals[i] || `<b>#${i + 1}</b>`} <b>${escapeReplyHtml(r.displayName)}</b> — <b>${r.wins}W/${r.losses}L</b> · +$${r.totalWon.toLocaleString()} · 🔥${r.bestStreak}`
            )
          : ['No Anime Duels completed yet. Be the first champion with <code>/duel @username 100</code>!'];

      return await sendHtml(
        AnimeInfoCard({
          theme: 'ranking',
          headerLabel: '୨୧ 🏆 TOP ANIME DUELISTS 🏆 ୨୧',
          title: 'Global Anime Duel Leaderboard',
          badge: `TOP ${top.length}`,
          lines,
        }),
        'topduel_ok',
        buildWalletKeyboard()
      );
    }

    // =========================================================================
    // 6. ADMIN ECONOMY PANEL (STRICT RBAC + AUDIT LOGS)
    //    /economyadmin, /walletstats, /coinledger, /economysettings, /economyerrors
    // =========================================================================
    if (
      cmd === 'economyadmin' ||
      cmd === 'walletstats' ||
      cmd === 'coinledger' ||
      cmd === 'economysettings' ||
      cmd === 'economyerrors'
    ) {
      const authorized = await checkEconomyAdmin(from.id, from.username);
      if (!authorized) {
        return await sendHtml(
          formatKawaiiDeniedCard({
            commandName: cmd,
            reason: 'Admin economy controls require Bot Owner or Authorized Administrator permissions.',
            permission: 'Bot Owner / Authorized Admin',
          }),
          `${cmd}_denied`
        );
      }

      if (cmd === 'economyadmin' || cmd === 'walletstats') {
        const [[walletAgg], [ledgerAgg], [legacyAgg], [errAgg], [duelAgg], [robAgg]] = await Promise.all([
          db
            .select({
              wallets: sql<number>`count(*)::int`,
              totalCoins: sql<string>`coalesce(sum(${tgUserProfiles.coins}), 0)::text`,
              totalXp: sql<string>`coalesce(sum(${tgUserProfiles.xp}), 0)::text`,
              negCount: sql<number>`count(*) filter (where ${tgUserProfiles.coins} < 0)::int`,
            })
            .from(tgUserProfiles),
          db
            .select({
              entries: sql<number>`count(*)::int`,
              volume: sql<string>`coalesce(sum(abs(${walletLedgerEntries.amount})), 0)::text`,
            })
            .from(walletLedgerEntries),
          db.select({ count: sql<number>`count(*)::int` }).from(tgEconomyTransactions),
          db.select({ count: sql<number>`count(*)::int` }).from(walletLedgerErrors),
          db
            .select({
              completed: sql<number>`count(*) filter (where ${animeDuels.status} = 'completed')::int`,
              pending: sql<number>`count(*) filter (where ${animeDuels.status} = 'pending')::int`,
            })
            .from(animeDuels),
          db
            .select({
              optedIn: sql<number>`count(*) filter (where ${robChallengeProfiles.optedIn} = true)::int`,
            })
            .from(robChallengeProfiles),
        ]);

        return await sendHtml(
          AnimeInfoCard({
            theme: 'admin',
            headerLabel:
              cmd === 'economyadmin' ? '୨୧ 👑 ECONOMY ADMIN PANEL 👑 ୨୧' : '୨୧ 💎 LIVE WALLET STATS 💎 ୨୧',
            title: 'Real-Time PostgreSQL Economy Health',
            badge: walletAgg?.negCount === 0 ? 'HEALTHY' : 'ALERT',
            lines: [
              `Active Wallets: <b>${Number(walletAgg?.wallets || 0).toLocaleString()}</b> (Negative balances: <b>${Number(walletAgg?.negCount || 0)}</b>)`,
              `Total Coins in Circulation: <b>$${Number(walletAgg?.totalCoins || 0).toLocaleString()}</b>`,
              `Total Stored XP: <b>${Number(walletAgg?.totalXp || 0).toLocaleString()} XP</b>`,
              `Permanent Ledger Entries: <b>${Number(ledgerAgg?.entries || 0).toLocaleString()}</b> (Legacy Archive: ${Number(legacyAgg?.count || 0).toLocaleString()})`,
              `Ledger Volume: <b>$${Number(ledgerAgg?.volume || 0).toLocaleString()}</b>`,
              `Anime Duels: <b>${Number(duelAgg?.completed || 0)}</b> completed · <b>${Number(duelAgg?.pending || 0)}</b> pending`,
              `Rob Challenge Opt-Ins: <b>${Number(robAgg?.optedIn || 0)}</b> players`,
              `Logged Economy Errors: <b>${Number(errAgg?.count || 0)}</b>`,
              '✧ Admin Commands: <code>/walletstats</code> · <code>/coinledger</code> · <code>/economysettings</code> · <code>/economyerrors</code> · <code>/addcoins</code> · <code>/removecoins</code> · <code>/setcoins</code>',
            ],
          }),
          `${cmd}_ok`,
          AnimeInlineKeyboard(
            [
              [
                { text: '📜 Coin Ledger', callback_data: 'econ:adm:ledger' },
                { text: '⚙️ Settings', callback_data: 'econ:adm:settings' },
              ],
              [{ text: '⚠️ Error Log', callback_data: 'econ:adm:errors' }],
            ],
            { homeCallback: 'home:main', closeCallback: 'kui:close' }
          )
        );
      }

      if (cmd === 'coinledger') {
        const recent = await db
          .select()
          .from(walletLedgerEntries)
          .orderBy(desc(walletLedgerEntries.createdAt), desc(walletLedgerEntries.id))
          .limit(10);
        const lines =
          recent.length > 0
            ? recent.map((r) => {
                const sign = r.amount >= 0 ? '+' : '-';
                return `<code>#${r.id}</code> [<code>${escapeReplyHtml(r.userId)}</code>] <b>${escapeReplyHtml(r.txType)}</b> ${sign}$${Math.abs(r.amount).toLocaleString()} ($${r.previousBalance.toLocaleString()}→$${r.newBalance.toLocaleString()}) · ${escapeReplyHtml(r.description)}`;
              })
            : ['No double-entry ledger records yet.'];

        return await sendHtml(
          AnimeInfoCard({
            theme: 'admin',
            headerLabel: '୨୧ 📜 GLOBAL COIN LEDGER 📜 ୨୧',
            title: 'Latest 10 Permanent Ledger Entries',
            badge: `${recent.length} SHOWN`,
            lines,
          }),
          'coinledger_ok'
        );
      }

      if (cmd === 'economysettings') {
        const keyArg = (params.args[0] || '').trim();
        const valArg = params.args[1] ? Number(params.args[1]) : NaN;
        const allowedKeys: Array<keyof EconomyEngineConfig> = [
          'maxGiveAmount',
          'robMaxStake',
          'robMaxTargetPct',
          'robCooldownSeconds',
          'robRepeatTargetCooldownSeconds',
          'robSuccessChance',
          'robGuardChance',
          'robGuardPenalty',
          'duelMinStake',
          'duelMaxStake',
          'duelCooldownSeconds',
          'duelExpirySeconds',
          'duelWinnerXp',
          'duelParticipantXp',
          'levelUpBaseBonusCoins',
        ];

        if (keyArg && allowedKeys.includes(keyArg as keyof EconomyEngineConfig) && Number.isFinite(valArg) && valArg >= 0) {
          const safeVal = Math.trunc(valArg);
          const updated = await saveEconomyConfig({ [keyArg]: safeVal }, `tg_${senderId}`);
          await writeAuditLog({
            actorUid: `tg_${senderId}`,
            actorEmail: from.username || `tg_${senderId}`,
            action: 'economy_settings_updated',
            targetType: 'system_settings',
            targetId: keyArg,
            details: { key: keyArg, newValue: safeVal, command: 'economysettings' },
          });
          return await sendHtml(
            AnimeInfoCard({
              theme: 'admin',
              headerLabel: '୨୧ ⚙️ ECONOMY SETTING SAVED ⚙️ ୨୧',
              title: `${keyArg} updated`,
              badge: 'AUDITED',
              lines: [
                `Setting <code>${escapeReplyHtml(keyArg)}</code> is now <b>${safeVal.toLocaleString()}</b>.`,
                `Rob Max Stake: $${updated.robMaxStake.toLocaleString()} · Duel Max Stake: $${updated.duelMaxStake.toLocaleString()}`,
                'Audit log entry recorded permanently.',
              ],
            }),
            'economysettings_updated'
          );
        }

        return await sendHtml(
          AnimeInfoCard({
            theme: 'admin',
            headerLabel: '୨୧ ⚙️ ECONOMY SETTINGS ⚙️ ୨୧',
            title: 'Active Configurable Game Economy Rules',
            badge: 'PERSISTED',
            lines: [
              `maxGiveAmount: <b>$${config.maxGiveAmount.toLocaleString()}</b>`,
              `robMaxStake: <b>$${config.robMaxStake.toLocaleString()}</b> · robMaxTargetPct: <b>${config.robMaxTargetPct}%</b>`,
              `robCooldownSeconds: <b>${config.robCooldownSeconds}s</b> · robRepeatTargetCooldownSeconds: <b>${config.robRepeatTargetCooldownSeconds}s</b>`,
              `robSuccessChance: <b>${config.robSuccessChance}%</b> · robGuardChance: <b>${config.robGuardChance}%</b> · robGuardPenalty: <b>$${config.robGuardPenalty}</b>`,
              `duelMinStake: <b>$${config.duelMinStake}</b> · duelMaxStake: <b>$${config.duelMaxStake.toLocaleString()}</b> · duelCooldownSeconds: <b>${config.duelCooldownSeconds}s</b>`,
              `duelWinnerXp: <b>+${config.duelWinnerXp} XP</b> · duelParticipantXp: <b>+${config.duelParticipantXp} XP</b> · levelUpBaseBonusCoins: <b>$${config.levelUpBaseBonusCoins}</b>`,
              'Update: <code>/economysettings &lt;key&gt; &lt;number&gt;</code>',
            ],
          }),
          'economysettings_viewed'
        );
      }

      if (cmd === 'economyerrors') {
        const errs = await db
          .select()
          .from(walletLedgerErrors)
          .orderBy(desc(walletLedgerErrors.createdAt))
          .limit(10);

        const lines =
          errs.length > 0
            ? errs.map(
                (e) =>
                  `<code>#${e.id}</code> [<code>/${escapeReplyHtml(e.command)}</code>] <b>${escapeReplyHtml(e.errorCode)}</b> — ${escapeReplyHtml(e.errorMessage.slice(0, 110))} · <code>${escapeReplyHtml(formatUtcTimestamp(e.createdAt))}</code>`
              )
            : ['Zero economy errors recorded!'];

        return await sendHtml(
          AnimeInfoCard({
            theme: 'admin',
            headerLabel: '୨୧ ⚠️ ECONOMY ERROR AUDIT LOG ⚠️ ୨୧',
            title: 'Latest 10 Economy & Ledger Failures',
            badge: `${errs.length} SHOWN`,
            lines,
          }),
          'economyerrors_ok'
        );
      }
    }

    return { handled: false, reason: 'unhandled_economy_repair_command', command: cmd };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Unexpected economy error';
    await logEconomyLedgerError({
      telegramUserId: senderId,
      command: cmd,
      errorCode: 'command_exception',
      errorMessage: msg,
    });
    return await sendHtml(
      AnimeErrorMessage({
        commandName: cmd,
        reason: 'Could not complete this economy action due to a database error. No balances were modified.',
        solution: 'Please try again in a moment.',
      }),
      `economy_error:${cmd}`
    );
  }
}

// ============================================================
// INTERACTIVE CALLBACK HANDLER (econ:*)
// ============================================================

export async function handleEconomyRepairCallbackQuery(
  callback: TelegramCallbackQuery
): Promise<{ handled: boolean; reason: string }> {
  const data = (callback.data || '').trim();
  if (!data.startsWith('econ:')) {
    return { handled: false, reason: 'not_economy_repair_callback' };
  }

  const chatId = callback.message?.chat.id ?? callback.from?.id;
  const messageId = callback.message?.message_id;
  const inlineMessageId = callback.inline_message_id;
  if (chatId === undefined && !inlineMessageId) {
    await answerTelegramCallbackQuery(callback.id, 'Could not locate chat context.', false).catch(() => {});
    return { handled: true, reason: 'econ_missing_chat' };
  }

  const from = callback.from;
  const uid = String(from.id);
  const name = getDisplayName(from);

  const renderPanel = async (text: string, replyMarkup?: { inline_keyboard: Array<Array<Record<string, unknown>>> }) => {
    if (inlineMessageId) {
      await editTelegramMessageText({ inlineMessageId, parseMode: 'HTML', text, replyMarkup });
      return;
    }
    if (chatId === undefined) return;
    if (!messageId || messageId <= 0) {
      await sendTelegramMessage({ chatId, parseMode: 'HTML', text, replyMarkup });
      return;
    }
    const edited = await editTelegramMessageText({
      chatId,
      messageId,
      parseMode: 'HTML',
      text,
      replyMarkup,
    });
    if (!edited) {
      await sendTelegramMessage({ chatId, parseMode: 'HTML', text, replyMarkup });
    }
  };

  try {
    if (data === 'econ:wallet' || data === 'econ:wallet:refresh') {
      const snap = await getLiveWalletSnapshot(from);
      await answerTelegramCallbackQuery(callback.id, 'Wallet refreshed from live database!');
      await renderPanel(formatWalletProfileCard(snap), buildWalletKeyboard());
      return { handled: true, reason: 'econ_wallet_refreshed' };
    }

    if (data.startsWith('econ:tx:noop:')) {
      const parts = data.split(':');
      const cur = parts[3] || '1';
      const tot = parts[4] || '1';
      await answerTelegramCallbackQuery(callback.id, `Page ${cur}/${tot}`);
      return { handled: true, reason: 'econ_tx_noop' };
    }

    if (data.startsWith('econ:tx:')) {
      const [, , rawFilter, rawPage] = data.split(':');
      const filter: 'all' | 'earnings' | 'spending' | 'rob' =
        rawFilter === 'earnings' || rawFilter === 'spending' || rawFilter === 'rob' ? rawFilter : 'all';
      const page = Math.max(1, Math.floor(Number(rawPage || '1') || 1));
      const pageData = await getUserLedgerPage({ telegramUserId: uid, filter, page, pageSize: 6 });
      const payload = buildLedgerPagePayload({ filter, pageData, userName: name });
      await answerTelegramCallbackQuery(callback.id, `Page ${pageData.page}/${pageData.totalPages}`);
      await renderPanel(payload.text, payload.replyMarkup);
      return { handled: true, reason: 'econ_tx_page_rendered' };
    }

    if (data === 'econ:rob:toggle') {
      const prof = await ensureRobProfile(uid);
      const nextOptIn = !prof.optedIn;
      await db
        .update(robChallengeProfiles)
        .set({ optedIn: nextOptIn, updatedAt: new Date() })
        .where(eq(robChallengeProfiles.telegramUserId, uid));
      await answerTelegramCallbackQuery(
        callback.id,
        nextOptIn ? 'Opted IN to Virtual Coin Challenge! 🟢' : 'Opted OUT — Wallet Protected! 🔴',
        true
      );
      await renderPanel(
        AnimeInfoCard({
          theme: 'games',
          headerLabel: '୨୧ 🎯 COIN CHALLENGE PREFERENCE 🎯 ୨୧',
          title: name,
          badge: nextOptIn ? 'OPTED IN' : 'PROTECTED',
          lines: [
            `Coin Challenge Participation: <b>${nextOptIn ? '🟢 OPTED IN' : '🔴 OPTED OUT'}</b>`,
            nextOptIn
              ? 'You can now run <code>/rob @username [stake]</code> against opted-in players.'
              : 'No one can target you in the Coin Challenge.',
          ],
        }),
        AnimeInlineKeyboard(
          [
            [
              { text: nextOptIn ? '🔴 Opt Out' : '🟢 Opt In', callback_data: 'econ:rob:toggle' },
              { text: '💗 Wallet', callback_data: 'econ:wallet:refresh' },
            ],
          ],
          { homeCallback: 'home:main', closeCallback: 'kui:close' }
        )
      );
      return { handled: true, reason: 'econ_rob_toggled' };
    }

    if (data === 'econ:rob:status') {
      const [wallet, prof, config] = await Promise.all([
        ensureLiveEconomyProfile(from),
        ensureRobProfile(uid),
        getEconomyConfig(),
      ]);
      await answerTelegramCallbackQuery(callback.id, 'Loaded live Rob Challenge status');
      await renderPanel(
        AnimeInfoCard({
          theme: 'games',
          headerLabel: '୨୧ 🎯 COIN CHALLENGE STATUS 🎯 ୨୧',
          title: name,
          badge: prof.optedIn ? 'OPTED IN' : 'OPTED OUT',
          lines: [
            `Status: <b>${prof.optedIn ? '🟢 OPTED IN' : '🔴 OPTED OUT'}</b>`,
            `Live Balance: <b>$${wallet.coins.toLocaleString()}</b>`,
            `Wins: <b>${prof.wins}</b> · Guard Fines: <b>${prof.guards}</b> · Losses: <b>${prof.losses}</b>`,
            `Max Stake: <b>$${config.robMaxStake.toLocaleString()}</b> (${config.robMaxTargetPct}% cap)`,
          ],
        }),
        AnimeInlineKeyboard(
          [
            [
              { text: prof.optedIn ? '🔴 Opt Out' : '🟢 Opt In', callback_data: 'econ:rob:toggle' },
              { text: '💗 Wallet', callback_data: 'econ:wallet:refresh' },
            ],
          ],
          { homeCallback: 'home:main', closeCallback: 'kui:close' }
        )
      );
      return { handled: true, reason: 'econ_rob_status' };
    }

    if (data.startsWith('econ:duel:accept:')) {
      const duelId = parseStrictPositiveInt(data.split(':')[3]);
      if (!duelId) {
        await answerTelegramCallbackQuery(callback.id, 'Invalid duel ID.', true);
        return { handled: true, reason: 'econ_duel_invalid_id' };
      }
      const res = await settlePendingAnimeDuel({ duelId, opponentUser: from, chatId: String(chatId) });
      if (!res.ok) {
        await answerTelegramCallbackQuery(callback.id, res.errorMessage || 'Unable to accept duel.', true);
        return { handled: true, reason: res.reason };
      }
      await answerTelegramCallbackQuery(callback.id, `Duel settled! ${res.winnerName} wins $${res.stake}!`);
      await renderPanel(
        formatTransactionCompletedCard({
          title: `ANIME DUEL #${res.duel!.id} COMPLETE — ${res.winnerName} WINS!`,
          previousBalance: res.winnerPrev!,
          earned: res.stake!,
          spent: 0,
          newBalance: res.winnerNew!,
          txId: res.winnerTxId,
          relatedId: `duel_${res.duel!.id}`,
          xpGained: res.winnerXp,
          extraLines: [
            `✨ <b>${escapeReplyHtml(res.winnerName!)}</b> (${escapeReplyHtml(res.winnerTechnique!)}) defeated <b>${escapeReplyHtml(res.loserName!)}</b> (${escapeReplyHtml(res.loserTechnique!)})!`,
            `🏆 <b>${escapeReplyHtml(res.winnerName!)}:</b> <code>$${res.winnerPrev!.toLocaleString()}</code> → <code>$${res.winnerNew!.toLocaleString()}</code>`,
            `🌸 <b>${escapeReplyHtml(res.loserName!)}:</b> <code>$${res.loserPrev!.toLocaleString()}</code> → <code>$${res.loserNew!.toLocaleString()}</code>`,
          ],
        }),
        buildWalletKeyboard()
      );
      return { handled: true, reason: 'econ_duel_accepted' };
    }

    if (data.startsWith('econ:duel:decline:')) {
      const duelId = parseStrictPositiveInt(data.split(':')[3]);
      if (!duelId) {
        await answerTelegramCallbackQuery(callback.id, 'Invalid duel ID.', true);
        return { handled: true, reason: 'econ_duel_invalid_id' };
      }
      const [duel] = await db.select().from(animeDuels).where(eq(animeDuels.id, duelId)).limit(1);
      if (!duel || duel.status !== 'pending') {
        await answerTelegramCallbackQuery(callback.id, 'This duel is no longer pending.', true);
        return { handled: true, reason: 'econ_duel_not_pending' };
      }
      if (duel.opponentId !== uid && duel.challengerId !== uid) {
        await answerTelegramCallbackQuery(callback.id, 'Only duel participants can decline this match.', true);
        return { handled: true, reason: 'econ_duel_decline_forbidden' };
      }
      await db
        .update(animeDuels)
        .set({ status: 'declined', settledAt: new Date() })
        .where(and(eq(animeDuels.id, duelId), eq(animeDuels.status, 'pending')));
      await answerTelegramCallbackQuery(callback.id, 'Anime Duel declined.');
      await renderPanel(
        AnimeInfoCard({
          theme: 'games',
          headerLabel: '୨୧ 🌸 ANIME DUEL DECLINED 🌸 ୨୧',
          title: `Duel #${duelId} Cancelled`,
          badge: 'DECLINED',
          lines: [`Declined by <b>${escapeReplyHtml(name)}</b>. No coins were deducted.`],
        })
      );
      return { handled: true, reason: 'econ_duel_declined' };
    }

    if (data === 'econ:duelstats') {
      const stats = await ensureDuelStats(uid, name);
      await answerTelegramCallbackQuery(callback.id, 'Loaded live Anime Duel stats');
      await renderPanel(
        AnimeInfoCard({
          theme: 'games',
          headerLabel: '୨୧ ⚔️ ANIME DUEL STATS ⚔️ ୨୧',
          title: name,
          badge: `${stats.wins}W / ${stats.losses}L`,
          lines: [
            `Wins: <b>${stats.wins}</b> · Losses: <b>${stats.losses}</b>`,
            `Win Streak: <b>${stats.winStreak}</b> (Best: ${stats.bestStreak})`,
            `Total Won: <b>+$${stats.totalWon.toLocaleString()}</b>`,
          ],
        }),
        buildWalletKeyboard()
      );
      return { handled: true, reason: 'econ_duelstats_ok' };
    }

    if (data === 'econ:topduel') {
      const top = await db
        .select()
        .from(animeDuelStats)
        .orderBy(desc(animeDuelStats.wins), desc(animeDuelStats.totalWon))
        .limit(8);
      await answerTelegramCallbackQuery(callback.id, 'Loaded Top Duelists');
      await renderPanel(
        AnimeInfoCard({
          theme: 'ranking',
          headerLabel: '୨୧ 🏆 TOP ANIME DUELISTS 🏆 ୨୧',
          title: 'Global Duel Leaderboard',
          badge: `TOP ${top.length}`,
          lines:
            top.length > 0
              ? top.map((r, i) => `${i + 1}. <b>${escapeReplyHtml(r.displayName)}</b> — ${r.wins}W/${r.losses}L (+$${r.totalWon.toLocaleString()})`)
              : ['No duels completed yet.'],
        }),
        buildWalletKeyboard()
      );
      return { handled: true, reason: 'econ_topduel_ok' };
    }

    if (data.startsWith('econ:adm:')) {
      const allowed = await checkEconomyAdmin(from.id, from.username);
      if (!allowed) {
        await answerTelegramCallbackQuery(callback.id, 'Admin / Owner permission required.', true);
        return { handled: true, reason: 'econ_adm_denied' };
      }
      if (data === 'econ:adm:ledger') {
        const recent = await db
          .select()
          .from(walletLedgerEntries)
          .orderBy(desc(walletLedgerEntries.createdAt))
          .limit(8);
        await answerTelegramCallbackQuery(callback.id, 'Loaded global ledger');
        await renderPanel(
          AnimeInfoCard({
            theme: 'admin',
            headerLabel: '୨୧ 📜 GLOBAL COIN LEDGER 📜 ୨୧',
            title: 'Latest Permanent Transactions',
            badge: `${recent.length} SHOWN`,
            lines:
              recent.length > 0
                ? recent.map((r) => `<code>#${r.id}</code> [${escapeReplyHtml(r.userId)}] ${escapeReplyHtml(r.txType)} ${r.amount >= 0 ? '+' : '-'}$${Math.abs(r.amount).toLocaleString()}`)
                : ['No ledger entries yet.'],
          })
        );
        return { handled: true, reason: 'econ_adm_ledger' };
      }
      if (data === 'econ:adm:errors') {
        const errs = await db
          .select()
          .from(walletLedgerErrors)
          .orderBy(desc(walletLedgerErrors.createdAt))
          .limit(8);
        await answerTelegramCallbackQuery(callback.id, 'Loaded economy error log');
        await renderPanel(
          AnimeInfoCard({
            theme: 'admin',
            headerLabel: '୨୧ ⚠️ ECONOMY ERROR LOG ⚠️ ୨୧',
            title: 'Recent Failures',
            badge: `${errs.length} SHOWN`,
            lines:
              errs.length > 0
                ? errs.map((e) => `<code>#${e.id}</code> /${escapeReplyHtml(e.command)} · ${escapeReplyHtml(e.errorCode)}`)
                : ['Zero errors recorded.'],
          })
        );
        return { handled: true, reason: 'econ_adm_errors' };
      }
      const cfg = await getEconomyConfig();
      await answerTelegramCallbackQuery(callback.id, 'Loaded economy settings');
      await renderPanel(
        AnimeInfoCard({
          theme: 'admin',
          headerLabel: '୨୧ ⚙️ ECONOMY SETTINGS ⚙️ ୨୧',
          title: 'Active Configuration',
          badge: 'LIVE',
          lines: [
            `Max Give: $${cfg.maxGiveAmount.toLocaleString()} · Rob Max Stake: $${cfg.robMaxStake.toLocaleString()}`,
            `Duel Stake Range: $${cfg.duelMinStake}–$${cfg.duelMaxStake.toLocaleString()} · Cooldown: ${cfg.duelCooldownSeconds}s`,
          ],
        })
      );
      return { handled: true, reason: 'econ_adm_settings' };
    }

    return { handled: false, reason: 'unknown_econ_callback' };
  } catch (err) {
    console.error('[Economy Callback] Error:', err instanceof Error ? err.stack || err.message : err);
    await answerTelegramCallbackQuery(callback.id, 'Your menu needs refreshing.', false).catch(() => {});
    return { handled: true, reason: 'econ_callback_error' };
  }
}
