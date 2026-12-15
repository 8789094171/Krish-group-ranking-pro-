/**
 * KRISH GROUP RANKING PRO — ATOMIC ECONOMY, LIVE LEDGER & XP ENGINE
 *
 * Production financial-integrity core for virtual coins & XP:
 * - Zero in-memory fake wallets or cached balances
 * - Every coin mutation executes inside a PostgreSQL transaction with SELECT ... FOR UPDATE
 * - Deadlock-safe ordered row locking for dual-account transfers (/give, /rob, /duel)
 * - Permanent double-entry ledger rows in wallet_ledger_entries (previous_balance, new_balance, related_id, status, tx_key)
 *   plus backward-compatible mirror rows in tg_economy_transactions
 * - Idempotency keys prevent duplicate webhook/update replay
 * - Canonical Level & XP calculation synced to PostgreSQL with automatic level-up rewards
 * - Permanent error & audit logging in wallet_ledger_errors + audit_logs
 */

import crypto from 'crypto';
import { and, desc, eq, or, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  animeDuelStats,
  animeDuels,
  groupUserStats,
  robChallengeProfiles,
  systemSettings,
  tgEconomyTransactions,
  tgUserProfiles,
  walletLedgerEntries,
  walletLedgerErrors,
} from '../db/schema.ts';
import { escapeReplyHtml } from './bot-reply-formatter.ts';

// ============================================================
// CANONICAL TRANSACTION TYPES & CONFIG
// ============================================================

export type CanonicalTxType =
  | 'Earn'
  | 'Spend'
  | 'Give'
  | 'Receive'
  | 'Daily Reward'
  | 'Game Reward'
  | 'Game Loss'
  | 'Admin Adjustment'
  | 'Refund';

export interface EconomyEngineConfig {
  maxGiveAmount: number;
  robMaxStake: number;
  robMaxTargetPct: number;
  robCooldownSeconds: number;
  robRepeatTargetCooldownSeconds: number;
  robSuccessChance: number;
  robGuardChance: number;
  robGuardPenalty: number;
  duelMinStake: number;
  duelMaxStake: number;
  duelCooldownSeconds: number;
  duelExpirySeconds: number;
  duelWinnerXp: number;
  duelParticipantXp: number;
  levelUpBaseBonusCoins: number;
}

export const DEFAULT_ECONOMY_CONFIG: EconomyEngineConfig = {
  maxGiveAmount: 1_000_000,
  robMaxStake: 500,
  robMaxTargetPct: 10,
  robCooldownSeconds: 60,
  robRepeatTargetCooldownSeconds: 180,
  robSuccessChance: 45,
  robGuardChance: 25,
  robGuardPenalty: 100,
  duelMinStake: 10,
  duelMaxStake: 1_000,
  duelCooldownSeconds: 30,
  duelExpirySeconds: 300,
  duelWinnerXp: 25,
  duelParticipantXp: 10,
  levelUpBaseBonusCoins: 50,
};

const ECONOMY_CONFIG_KEY = 'economy_engine_config';

// ============================================================
// IDEMPOTENT SCHEMA BOOTSTRAP (ZERO DATA LOSS)
// ============================================================

let schemaReadyPromise: Promise<void> | null = null;

export async function ensureEconomyLedgerSchema(): Promise<void> {
  if (!schemaReadyPromise) {
    schemaReadyPromise = (async () => {
      // Repair any stored level mismatches based on canonical XP formula (never modifies coins or XP)
      await db.execute(sql`
        UPDATE tg_user_profiles
        SET level = floor(sqrt(GREATEST(0, xp) / 50.0))::int + 1,
            updated_at = NOW()
        WHERE level <> (floor(sqrt(GREATEST(0, xp) / 50.0))::int + 1)
      `).catch(() => {});
    })().catch((err) => {
      schemaReadyPromise = null;
      throw err;
    });
  }
  await schemaReadyPromise;
}

// ============================================================
// CONFIG LOAD / SAVE (PERSISTED IN system_settings)
// ============================================================

export async function getEconomyConfig(): Promise<EconomyEngineConfig> {
  try {
    const [row] = await db
      .select()
      .from(systemSettings)
      .where(eq(systemSettings.settingKey, ECONOMY_CONFIG_KEY))
      .limit(1);
    const val = (row?.settingValue && typeof row.settingValue === 'object'
      ? row.settingValue
      : {}) as Partial<EconomyEngineConfig>;
    return {
      ...DEFAULT_ECONOMY_CONFIG,
      ...val,
    };
  } catch {
    return { ...DEFAULT_ECONOMY_CONFIG };
  }
}

export async function saveEconomyConfig(
  patch: Partial<EconomyEngineConfig>,
  updatedBy: string
): Promise<EconomyEngineConfig> {
  const current = await getEconomyConfig();
  const next: EconomyEngineConfig = {
    ...current,
    ...patch,
  };
  await db
    .insert(systemSettings)
    .values({
      settingKey: ECONOMY_CONFIG_KEY,
      settingValue: next as unknown as Record<string, unknown>,
      updatedByUid: updatedBy,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: systemSettings.settingKey,
      set: {
        settingValue: next as unknown as Record<string, unknown>,
        updatedByUid: updatedBy,
        updatedAt: new Date(),
      },
    });
  return next;
}

// ============================================================
// CANONICAL LEVEL & XP PROGRESSION (SINGLE SOURCE OF TRUTH)
// Preserves existing documented production formula:
//   level = floor(sqrt(xp / 50)) + 1
//   level N base XP = (N - 1)^2 * 50
//   level N+1 target XP = N^2 * 50
// ============================================================

export interface LiveLevelProgress {
  level: number;
  xp: number;
  currentLevelBaseXp: number;
  nextLevelXp: number;
  xpIntoLevel: number;
  xpSpan: number;
  xpRequiredForNext: number;
  progressPct: number;
  progressBar: string;
}

export function computeLiveLevelProgress(rawXp: number): LiveLevelProgress {
  const xp = Math.max(0, Math.floor(Number.isFinite(rawXp) ? rawXp : 0));
  const level = Math.floor(Math.sqrt(xp / 50)) + 1;
  const currentLevelBaseXp = (level - 1) * (level - 1) * 50;
  const nextLevelXp = level * level * 50;
  const xpIntoLevel = Math.max(0, xp - currentLevelBaseXp);
  const xpSpan = Math.max(1, nextLevelXp - currentLevelBaseXp);
  const xpRequiredForNext = Math.max(0, nextLevelXp - xp);
  const progressPct = Math.min(100, Math.max(0, Math.round((xpIntoLevel / xpSpan) * 100)));
  const filledBlocks = Math.min(10, Math.max(0, Math.round((progressPct / 100) * 10)));
  const progressBar = '▰'.repeat(filledBlocks) + '▱'.repeat(10 - filledBlocks);

  return {
    level,
    xp,
    currentLevelBaseXp,
    nextLevelXp,
    xpIntoLevel,
    xpSpan,
    xpRequiredForNext,
    progressPct,
    progressBar,
  };
}

export function computeLevelUpBonusCoins(fromLevel: number, toLevel: number, baseBonus = 50): number {
  if (toLevel <= fromLevel) return 0;
  let total = 0;
  for (let lv = fromLevel + 1; lv <= toLevel; lv++) {
    total += Math.min(1000, Math.max(10, lv * baseBonus));
  }
  return total;
}

// ============================================================
// ERROR LOGGING
// ============================================================

export async function logEconomyLedgerError(params: {
  telegramUserId?: string | null;
  command: string;
  txKey?: string | null;
  errorCode: string;
  errorMessage: string;
  amount?: number | null;
}): Promise<void> {
  try {
    await ensureEconomyLedgerSchema();
    await db.insert(walletLedgerErrors).values({
      telegramUserId: params.telegramUserId ?? null,
      command: params.command.slice(0, 64),
      txKey: params.txKey ? params.txKey.slice(0, 160) : null,
      errorCode: params.errorCode.slice(0, 64),
      errorMessage: params.errorMessage.slice(0, 500),
      amount: typeof params.amount === 'number' && Number.isFinite(params.amount) ? Math.trunc(params.amount) : null,
    });
  } catch (err) {
    console.error('[Economy Ledger Error Logger] Failed to persist error record:', err);
  }
}

// ============================================================
// PROFILE ENSURE (SAFE — NEVER OVERWRITES EXISTING COINS/XP)
// ============================================================

export async function ensureLiveEconomyProfile(user: {
  id: number | string;
  first_name?: string;
  last_name?: string;
  username?: string;
}): Promise<typeof tgUserProfiles.$inferSelect> {
  await ensureEconomyLedgerSchema();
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
      coins: 1000,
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

  if (!row) {
    throw new Error(`Unable to ensure wallet profile for user ${tgId}`);
  }

  // Always auto-heal level if stored level drifted from stored XP
  const liveLv = computeLiveLevelProgress(row.xp);
  if (row.level !== liveLv.level) {
    const [synced] = await db
      .update(tgUserProfiles)
      .set({ level: liveLv.level, updatedAt: new Date() })
      .where(eq(tgUserProfiles.telegramUserId, tgId))
      .returning();
    if (synced) return synced;
  }

  return row;
}

// ============================================================
// TRANSACTION TYPE NORMALIZATION
// ============================================================

export function mapTxTypeToCanonical(rawTxType: string, signedAmount: number): CanonicalTxType {
  const t = (rawTxType || '').trim();
  const lower = t.toLowerCase();
  if (
    t === 'Earn' ||
    t === 'Spend' ||
    t === 'Give' ||
    t === 'Receive' ||
    t === 'Daily Reward' ||
    t === 'Game Reward' ||
    t === 'Game Loss' ||
    t === 'Admin Adjustment' ||
    t === 'Refund'
  ) {
    return t;
  }
  if (lower === 'daily' || lower === 'daily_reward' || lower === 'weekly') return 'Daily Reward';
  if (
    lower === 'game_win' ||
    lower === 'kill_reward' ||
    lower === 'duel_win' ||
    lower === 'rob_win' ||
    lower === 'event_winner' ||
    lower === 'aiquiz_win'
  ) {
    return 'Game Reward';
  }
  if (
    lower === 'game_loss' ||
    lower === 'duel_loss' ||
    lower === 'rob_loss' ||
    lower === 'rob_penalty' ||
    lower === 'crash_wager' ||
    (lower === 'coinflip' && signedAmount < 0)
  ) {
    return 'Game Loss';
  }
  if (lower === 'coinflip' && signedAmount >= 0) return 'Game Reward';
  if (lower === 'give' || lower === 'transfer' || lower === 'tip') {
    return signedAmount < 0 ? 'Give' : 'Receive';
  }
  if (lower === 'receive') return 'Receive';
  if (lower === 'admin_adjustment' || lower === 'admin_add' || lower === 'admin_remove' || lower === 'admin_set') {
    return 'Admin Adjustment';
  }
  if (lower === 'refund') return 'Refund';
  if (lower.startsWith('shop_buy') || lower.startsWith('shop_shield') || lower.startsWith('shop_buff') || signedAmount < 0) {
    return 'Spend';
  }
  return 'Earn';
}

export function isGameRewardTxType(rawTxType: string): boolean {
  const lower = (rawTxType || '').toLowerCase();
  return (
    lower === 'game reward' ||
    lower === 'game_win' ||
    lower === 'kill_reward' ||
    lower === 'duel_win' ||
    lower === 'rob_win' ||
    lower === 'event_winner' ||
    lower === 'aiquiz_win' ||
    lower === 'coinflip'
  );
}

export function isDailyRewardTxType(rawTxType: string): boolean {
  const lower = (rawTxType || '').toLowerCase();
  return lower === 'daily reward' || lower === 'daily' || lower === 'daily_reward' || lower === 'weekly';
}

// ============================================================
// INTERNAL ERROR CLASS FOR ATOMIC ABORTS
// ============================================================

export class EconomyTxAbortError extends Error {
  readonly code: string;
  readonly currentBalance?: number;
  readonly duplicate?: boolean;

  constructor(code: string, message: string, extra?: { currentBalance?: number; duplicate?: boolean }) {
    super(message);
    this.code = code;
    this.currentBalance = extra?.currentBalance;
    this.duplicate = extra?.duplicate;
  }
}

// ============================================================
// ATOMIC SINGLE-ACCOUNT WALLET MUTATION (SELECT ... FOR UPDATE)
// ============================================================

export interface AtomicWalletChangeResult {
  ok: boolean;
  duplicate?: boolean;
  errorCode?: string;
  errorMessage?: string;
  txId?: number;
  previousBalance: number;
  earned: number;
  spent: number;
  newBalance: number;
  xpGained: number;
  previousLevel: number;
  newLevel: number;
  leveledUp: boolean;
  levelUpBonusCoins: number;
  profile?: typeof tgUserProfiles.$inferSelect;
}

export async function executeAtomicWalletChange(params: {
  user: { id: number | string; first_name?: string; last_name?: string; username?: string };
  coinsDelta: number;
  xpDelta?: number;
  txType: CanonicalTxType | string;
  description: string;
  txKey?: string;
  relatedId?: string | null;
  command?: string;
  fromTelegramId?: string | null;
  allowZeroCoinTx?: boolean;
  extraProfilePatch?: Partial<typeof tgUserProfiles.$inferInsert>;
  beforeCommitHook?: (
    tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
    lockedProfile: typeof tgUserProfiles.$inferSelect
  ) => Promise<void>;
}): Promise<AtomicWalletChangeResult> {
  await ensureEconomyLedgerSchema();
  const baseProfile = await ensureLiveEconomyProfile(params.user);
  const tgId = String(params.user.id);
  const coinsDelta = Math.trunc(params.coinsDelta);
  const xpDelta = Math.max(0, Math.trunc(params.xpDelta ?? 0));
  const canonicalType = mapTxTypeToCanonical(params.txType, coinsDelta);
  const txKey =
    params.txKey ||
    `${canonicalType.toLowerCase().replace(/\s+/g, '_')}:${tgId}:${Date.now()}:${crypto.randomBytes(5).toString('hex')}`;
  const relatedId = params.relatedId ?? null;
  const cmdName = params.command || canonicalType;

  if (!Number.isSafeInteger(coinsDelta)) {
    return {
      ok: false,
      errorCode: 'invalid_amount',
      errorMessage: 'Invalid coin delta amount.',
      previousBalance: baseProfile.coins,
      earned: 0,
      spent: 0,
      newBalance: baseProfile.coins,
      xpGained: 0,
      previousLevel: computeLiveLevelProgress(baseProfile.xp).level,
      newLevel: computeLiveLevelProgress(baseProfile.xp).level,
      leveledUp: false,
      levelUpBonusCoins: 0,
    };
  }

  try {
    const config = await getEconomyConfig();

    const committedMeta = await db.transaction(async (tx) => {
      // 1. Lock user wallet row first to serialize concurrent operations
      const [locked] = await tx
        .select()
        .from(tgUserProfiles)
        .where(eq(tgUserProfiles.telegramUserId, tgId))
        .for('update')
        .limit(1);

      if (!locked) {
        throw new EconomyTxAbortError('wallet_not_found', 'Wallet record not found.');
      }

      // 2. Optional caller pre-commit guard/state update inside same atomic lock
      if (params.beforeCommitHook) {
        await params.beforeCommitHook(tx, locked);
      }

      const prevBalance = Number(locked.coins);
      const afterPrimaryBalance = prevBalance + coinsDelta;
      if (afterPrimaryBalance < 0) {
        throw new EconomyTxAbortError(
          'insufficient_balance',
          `Insufficient balance! You need $${Math.abs(coinsDelta).toLocaleString()}, but your live balance is $${prevBalance.toLocaleString()}.`,
          { currentBalance: prevBalance }
        );
      }

      // 3. Idempotent ledger insert into permanent wallet_ledger_entries (unique txKey blocks duplicate replay)
      const inserted = await tx
        .insert(walletLedgerEntries)
        .values({
          txKey,
          userId: tgId,
          fromTelegramId: params.fromTelegramId ?? (coinsDelta < 0 ? tgId : null),
          toTelegramId: tgId,
          amount: coinsDelta,
          txType: canonicalType,
          previousBalance: prevBalance,
          newBalance: afterPrimaryBalance,
          relatedId,
          status: 'completed',
          description: params.description.slice(0, 240),
        })
        .onConflictDoNothing({ target: walletLedgerEntries.txKey })
        .returning({ id: walletLedgerEntries.id });

      if (inserted.length === 0) {
        throw new EconomyTxAbortError('duplicate_transaction', 'Duplicate transaction blocked.', {
          currentBalance: prevBalance,
          duplicate: true,
        });
      }

      // Mirror to legacy tg_economy_transactions for 100% backward compatibility
      await tx
        .insert(tgEconomyTransactions)
        .values({
          txKey,
          fromTelegramId: params.fromTelegramId ?? (coinsDelta < 0 ? tgId : null),
          toTelegramId: tgId,
          amount: coinsDelta,
          txType: canonicalType,
          description: params.description.slice(0, 240),
        })
        .onConflictDoNothing({ target: tgEconomyTransactions.txKey });

      // 4. Calculate real level progression from stored XP + xpDelta
      const oldLevel = computeLiveLevelProgress(locked.xp).level;
      const nextXp = Math.max(0, Number(locked.xp) + xpDelta);
      const newLevel = computeLiveLevelProgress(nextXp).level;
      const leveledUp = newLevel > oldLevel;
      const levelUpBonusCoins = leveledUp
        ? computeLevelUpBonusCoins(oldLevel, newLevel, config.levelUpBaseBonusCoins)
        : 0;

      const finalBalance = afterPrimaryBalance + levelUpBonusCoins;

      // 5. If user leveled up, write an explicit matching ledger entry for the level-up reward!
      if (levelUpBonusCoins > 0) {
        const lvlKey = `${txKey}:lvlup:${newLevel}`;
        await tx
          .insert(walletLedgerEntries)
          .values({
            txKey: lvlKey,
            userId: tgId,
            fromTelegramId: null,
            toTelegramId: tgId,
            amount: levelUpBonusCoins,
            txType: 'Earn',
            previousBalance: afterPrimaryBalance,
            newBalance: finalBalance,
            relatedId: relatedId || `tx:${inserted[0].id}`,
            status: 'completed',
            description: `Level Up Reward (Level ${oldLevel} -> Level ${newLevel})`,
          })
          .onConflictDoNothing({ target: walletLedgerEntries.txKey });

        await tx
          .insert(tgEconomyTransactions)
          .values({
            txKey: lvlKey,
            fromTelegramId: null,
            toTelegramId: tgId,
            amount: levelUpBonusCoins,
            txType: 'Earn',
            description: `Level Up Reward (Level ${oldLevel} -> Level ${newLevel})`,
          })
          .onConflictDoNothing({ target: tgEconomyTransactions.txKey });
      }

      // 6. Sync milestone badges
      const nextBadges = Array.isArray(locked.badgesJson) ? [...locked.badgesJson] : ['✨ Member'];
      if (newLevel >= 5 && !nextBadges.includes('🔥 Rising Star')) nextBadges.push('🔥 Rising Star');
      if (newLevel >= 10 && !nextBadges.includes('👑 Gold Legend')) nextBadges.push('👑 Gold Legend');
      if (finalBalance >= 5000 && !nextBadges.includes('💎 Wealth Tycoon')) nextBadges.push('💎 Wealth Tycoon');

      // 7. Commit wallet update atomically (with non-negative guard in WHERE)
      const [updatedWallet] = await tx
        .update(tgUserProfiles)
        .set({
          ...(params.extraProfilePatch || {}),
          coins: finalBalance,
          xp: nextXp,
          level: newLevel,
          badgesJson: nextBadges,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(tgUserProfiles.telegramUserId, tgId),
            coinsDelta < 0 ? sql`${tgUserProfiles.coins} >= ${Math.abs(coinsDelta)}` : sql`true`
          )
        )
        .returning({ coins: tgUserProfiles.coins });

      if (!updatedWallet) {
        throw new EconomyTxAbortError('insufficient_balance', 'Insufficient balance during commit.', {
          currentBalance: prevBalance,
        });
      }

      return {
        txId: inserted[0].id,
        previousBalance: prevBalance,
        earned: Math.max(0, coinsDelta) + levelUpBonusCoins,
        spent: coinsDelta < 0 ? Math.abs(coinsDelta) : 0,
        xpGained: xpDelta,
        previousLevel: oldLevel,
        newLevel,
        leveledUp,
        levelUpBonusCoins,
      };
    });

    // 8. Re-fetch committed balance directly from PostgreSQL AFTER transaction commit!
    const [freshProfile] = await db
      .select()
      .from(tgUserProfiles)
      .where(eq(tgUserProfiles.telegramUserId, tgId))
      .limit(1);

    const committedBalance = freshProfile ? Number(freshProfile.coins) : committedMeta.previousBalance;

    return {
      ok: true,
      duplicate: false,
      txId: committedMeta.txId,
      previousBalance: committedMeta.previousBalance,
      earned: committedMeta.earned,
      spent: committedMeta.spent,
      newBalance: committedBalance,
      xpGained: committedMeta.xpGained,
      previousLevel: committedMeta.previousLevel,
      newLevel: committedMeta.newLevel,
      leveledUp: committedMeta.leveledUp,
      levelUpBonusCoins: committedMeta.levelUpBonusCoins,
      profile: freshProfile,
    };
  } catch (err) {
    if (err instanceof EconomyTxAbortError) {
      if (!err.duplicate) {
        await logEconomyLedgerError({
          telegramUserId: tgId,
          command: cmdName,
          txKey,
          errorCode: err.code,
          errorMessage: err.message,
          amount: coinsDelta,
        });
      }
      const [fresh] = await db
        .select()
        .from(tgUserProfiles)
        .where(eq(tgUserProfiles.telegramUserId, tgId))
        .limit(1);
      const curBal = fresh?.coins ?? err.currentBalance ?? baseProfile.coins;
      const curLv = computeLiveLevelProgress(fresh?.xp ?? baseProfile.xp).level;
      return {
        ok: false,
        duplicate: Boolean(err.duplicate),
        errorCode: err.code,
        errorMessage: err.message,
        previousBalance: curBal,
        earned: 0,
        spent: 0,
        newBalance: curBal,
        xpGained: 0,
        previousLevel: curLv,
        newLevel: curLv,
        leveledUp: false,
        levelUpBonusCoins: 0,
        profile: fresh,
      };
    }

    const msg = err instanceof Error ? err.message : 'Unexpected database error';
    await logEconomyLedgerError({
      telegramUserId: tgId,
      command: cmdName,
      txKey,
      errorCode: 'db_transaction_failed',
      errorMessage: msg,
      amount: coinsDelta,
    });
    const curLv = computeLiveLevelProgress(baseProfile.xp).level;
    return {
      ok: false,
      errorCode: 'db_transaction_failed',
      errorMessage: 'Database transaction failed. No balances were modified.',
      previousBalance: baseProfile.coins,
      earned: 0,
      spent: 0,
      newBalance: baseProfile.coins,
      xpGained: 0,
      previousLevel: curLv,
      newLevel: curLv,
      leveledUp: false,
      levelUpBonusCoins: 0,
    };
  }
}

// ============================================================
// ATOMIC DUAL-ACCOUNT TRANSFER (DEADLOCK-SAFE LOCK ORDERING)
// ============================================================

export interface AtomicTransferResult {
  ok: boolean;
  duplicate?: boolean;
  errorCode?: string;
  errorMessage?: string;
  relatedId: string;
  senderTxId?: number;
  recipientTxId?: number;
  amount: number;
  sender: {
    telegramUserId: string;
    previousBalance: number;
    newBalance: number;
    xpGained: number;
    previousLevel: number;
    newLevel: number;
    leveledUp: boolean;
    levelUpBonusCoins: number;
  };
  recipient: {
    telegramUserId: string;
    previousBalance: number;
    newBalance: number;
    xpGained: number;
    previousLevel: number;
    newLevel: number;
    leveledUp: boolean;
    levelUpBonusCoins: number;
  };
}

export async function executeAtomicTransfer(params: {
  sender: { id: number | string; first_name?: string; last_name?: string; username?: string };
  recipient: { id: number | string; first_name?: string; last_name?: string; username?: string };
  amount: number;
  baseTxKey: string;
  relatedId?: string;
  senderTxType: CanonicalTxType;
  recipientTxType: CanonicalTxType;
  senderDescription: string;
  recipientDescription: string;
  senderXpDelta?: number;
  recipientXpDelta?: number;
  command: string;
  allowSelf?: boolean;
  beforeCommitHook?: (
    tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
    lockedSender: typeof tgUserProfiles.$inferSelect,
    lockedRecipient: typeof tgUserProfiles.$inferSelect
  ) => Promise<void>;
}): Promise<AtomicTransferResult> {
  await ensureEconomyLedgerSchema();
  const senderId = String(params.sender.id);
  const recipientId = String(params.recipient.id);
  const amount = Math.trunc(params.amount);
  const relatedId = params.relatedId || `xfer_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;

  const emptyFailure = (code: string, message: string, sBal = 0, rBal = 0, duplicate = false): AtomicTransferResult => ({
    ok: false,
    duplicate,
    errorCode: code,
    errorMessage: message,
    relatedId,
    amount,
    sender: {
      telegramUserId: senderId,
      previousBalance: sBal,
      newBalance: sBal,
      xpGained: 0,
      previousLevel: 1,
      newLevel: 1,
      leveledUp: false,
      levelUpBonusCoins: 0,
    },
    recipient: {
      telegramUserId: recipientId,
      previousBalance: rBal,
      newBalance: rBal,
      xpGained: 0,
      previousLevel: 1,
      newLevel: 1,
      leveledUp: false,
      levelUpBonusCoins: 0,
    },
  });

  if (!Number.isSafeInteger(amount) || amount <= 0) {
    return emptyFailure('invalid_amount', 'Amount must be a positive whole number.');
  }
  if (!params.allowSelf && senderId === recipientId) {
    return emptyFailure('self_transfer', 'You cannot transfer coins to yourself.');
  }

  const [senderBase, recipientBase] = await Promise.all([
    ensureLiveEconomyProfile(params.sender),
    ensureLiveEconomyProfile(params.recipient),
  ]);

  try {
    const config = await getEconomyConfig();

    const committed = await db.transaction(async (tx) => {
      // 1. Lock BOTH rows in deterministic lexicographical order -> prevents deadlocks!
      const [firstId, secondId] = senderId < recipientId ? [senderId, recipientId] : [recipientId, senderId];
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

      const lockedSender = senderId === firstId ? rowA : rowB;
      const lockedRecipient = recipientId === firstId ? rowA : rowB;

      if (!lockedSender || !lockedRecipient) {
        throw new EconomyTxAbortError('account_not_found', 'Sender or recipient wallet could not be locked.');
      }

      if (params.beforeCommitHook) {
        await params.beforeCommitHook(tx, lockedSender, lockedRecipient);
      }

      const senderPrev = Number(lockedSender.coins);
      const recipientPrev = Number(lockedRecipient.coins);

      if (senderPrev < amount) {
        throw new EconomyTxAbortError(
          'insufficient_balance',
          `Insufficient balance! Needed $${amount.toLocaleString()}, available $${senderPrev.toLocaleString()}.`,
          { currentBalance: senderPrev }
        );
      }

      // 2. Idempotent matching ledger entries (debit for sender + credit for recipient)
      const outKey = `${params.baseTxKey}:out`;
      const inKey = `${params.baseTxKey}:in`;

      const senderAfterTransfer = senderPrev - amount;
      const recipientAfterTransfer = recipientPrev + amount;

      const outRows = await tx
        .insert(walletLedgerEntries)
        .values({
          txKey: outKey,
          userId: senderId,
          fromTelegramId: senderId,
          toTelegramId: recipientId,
          amount: -amount,
          txType: params.senderTxType,
          previousBalance: senderPrev,
          newBalance: senderAfterTransfer,
          relatedId,
          status: 'completed',
          description: params.senderDescription.slice(0, 240),
        })
        .onConflictDoNothing({ target: walletLedgerEntries.txKey })
        .returning({ id: walletLedgerEntries.id });

      if (outRows.length === 0) {
        throw new EconomyTxAbortError('duplicate_transfer', 'Duplicate transfer blocked.', {
          currentBalance: senderPrev,
          duplicate: true,
        });
      }

      const inRows = await tx
        .insert(walletLedgerEntries)
        .values({
          txKey: inKey,
          userId: recipientId,
          fromTelegramId: senderId,
          toTelegramId: recipientId,
          amount,
          txType: params.recipientTxType,
          previousBalance: recipientPrev,
          newBalance: recipientAfterTransfer,
          relatedId,
          status: 'completed',
          description: params.recipientDescription.slice(0, 240),
        })
        .onConflictDoNothing({ target: walletLedgerEntries.txKey })
        .returning({ id: walletLedgerEntries.id });

      if (inRows.length === 0) {
        throw new EconomyTxAbortError('duplicate_transfer', 'Duplicate transfer blocked.', {
          currentBalance: senderPrev,
          duplicate: true,
        });
      }

      // Mirror to legacy tg_economy_transactions (deduplicated on baseTxKey)
      await tx
        .insert(tgEconomyTransactions)
        .values({
          txKey: params.baseTxKey,
          fromTelegramId: senderId,
          toTelegramId: recipientId,
          amount,
          txType: params.senderTxType === 'Give' ? 'give' : params.recipientTxType,
          description: params.senderDescription.slice(0, 240),
        })
        .onConflictDoNothing({ target: tgEconomyTransactions.txKey });

      // 3. XP & Level-up rewards for both sides
      const sXpDelta = Math.max(0, Math.trunc(params.senderXpDelta ?? 0));
      const rXpDelta = Math.max(0, Math.trunc(params.recipientXpDelta ?? 0));

      const sOldLv = computeLiveLevelProgress(lockedSender.xp).level;
      const sNextXp = lockedSender.xp + sXpDelta;
      const sNewLv = computeLiveLevelProgress(sNextXp).level;
      const sLvlBonus = computeLevelUpBonusCoins(sOldLv, sNewLv, config.levelUpBaseBonusCoins);

      const rOldLv = computeLiveLevelProgress(lockedRecipient.xp).level;
      const rNextXp = lockedRecipient.xp + rXpDelta;
      const rNewLv = computeLiveLevelProgress(rNextXp).level;
      const rLvlBonus = computeLevelUpBonusCoins(rOldLv, rNewLv, config.levelUpBaseBonusCoins);

      const sFinalCoins = senderAfterTransfer + sLvlBonus;
      const rFinalCoins = recipientAfterTransfer + rLvlBonus;

      if (sLvlBonus > 0) {
        await tx
          .insert(walletLedgerEntries)
          .values({
            txKey: `${params.baseTxKey}:s_lvlup:${sNewLv}`,
            userId: senderId,
            fromTelegramId: null,
            toTelegramId: senderId,
            amount: sLvlBonus,
            txType: 'Earn',
            previousBalance: senderAfterTransfer,
            newBalance: sFinalCoins,
            relatedId,
            status: 'completed',
            description: `Level Up Reward (Level ${sOldLv} -> Level ${sNewLv})`,
          })
          .onConflictDoNothing({ target: walletLedgerEntries.txKey });
      }

      if (rLvlBonus > 0) {
        await tx
          .insert(walletLedgerEntries)
          .values({
            txKey: `${params.baseTxKey}:r_lvlup:${rNewLv}`,
            userId: recipientId,
            fromTelegramId: null,
            toTelegramId: recipientId,
            amount: rLvlBonus,
            txType: 'Earn',
            previousBalance: recipientAfterTransfer,
            newBalance: rFinalCoins,
            relatedId,
            status: 'completed',
            description: `Level Up Reward (Level ${rOldLv} -> Level ${rNewLv})`,
          })
          .onConflictDoNothing({ target: walletLedgerEntries.txKey });
      }

      const now = new Date();
      const [debitedSender] = await tx
        .update(tgUserProfiles)
        .set({ coins: sFinalCoins, xp: sNextXp, level: sNewLv, updatedAt: now })
        .where(and(eq(tgUserProfiles.telegramUserId, senderId), sql`${tgUserProfiles.coins} >= ${amount}`))
        .returning({ coins: tgUserProfiles.coins });

      if (!debitedSender) {
        throw new EconomyTxAbortError('insufficient_balance', 'Insufficient balance during commit.', {
          currentBalance: senderPrev,
        });
      }

      await tx
        .update(tgUserProfiles)
        .set({ coins: rFinalCoins, xp: rNextXp, level: rNewLv, updatedAt: now })
        .where(eq(tgUserProfiles.telegramUserId, recipientId));

      return {
        senderTxId: outRows[0].id,
        recipientTxId: inRows[0].id,
        senderPrev,
        recipientPrev,
        sXpDelta,
        rXpDelta,
        sOldLv,
        sNewLv,
        sLvlBonus,
        rOldLv,
        rNewLv,
        rLvlBonus,
      };
    });

    // 4. Re-read committed balances directly from DB AFTER commit!
    const [[freshSender], [freshRecipient]] = await Promise.all([
      db.select().from(tgUserProfiles).where(eq(tgUserProfiles.telegramUserId, senderId)).limit(1),
      db.select().from(tgUserProfiles).where(eq(tgUserProfiles.telegramUserId, recipientId)).limit(1),
    ]);

    return {
      ok: true,
      duplicate: false,
      relatedId,
      senderTxId: committed.senderTxId,
      recipientTxId: committed.recipientTxId,
      amount,
      sender: {
        telegramUserId: senderId,
        previousBalance: committed.senderPrev,
        newBalance: freshSender ? Number(freshSender.coins) : committed.senderPrev - amount,
        xpGained: committed.sXpDelta,
        previousLevel: committed.sOldLv,
        newLevel: committed.sNewLv,
        leveledUp: committed.sNewLv > committed.sOldLv,
        levelUpBonusCoins: committed.sLvlBonus,
      },
      recipient: {
        telegramUserId: recipientId,
        previousBalance: committed.recipientPrev,
        newBalance: freshRecipient ? Number(freshRecipient.coins) : committed.recipientPrev + amount,
        xpGained: committed.rXpDelta,
        previousLevel: committed.rOldLv,
        newLevel: committed.rNewLv,
        leveledUp: committed.rNewLv > committed.rOldLv,
        levelUpBonusCoins: committed.rLvlBonus,
      },
    };
  } catch (err) {
    if (err instanceof EconomyTxAbortError) {
      if (!err.duplicate) {
        await logEconomyLedgerError({
          telegramUserId: senderId,
          command: params.command,
          txKey: params.baseTxKey,
          errorCode: err.code,
          errorMessage: err.message,
          amount,
        });
      }
      return emptyFailure(
        err.code,
        err.message,
        err.currentBalance ?? senderBase.coins,
        recipientBase.coins,
        Boolean(err.duplicate)
      );
    }

    const msg = err instanceof Error ? err.message : 'Unexpected database error';
    await logEconomyLedgerError({
      telegramUserId: senderId,
      command: params.command,
      txKey: params.baseTxKey,
      errorCode: 'db_transfer_failed',
      errorMessage: msg,
      amount,
    });
    return emptyFailure(
      'db_transfer_failed',
      'Database transaction failed. No balances were modified.',
      senderBase.coins,
      recipientBase.coins
    );
  }
}

// ============================================================
// MERGED LIVE LEDGER READER (NEW DOUBLE-ENTRY + HISTORICAL LEGACY)
// ============================================================

export interface NormalizedLedgerItem {
  id: number;
  source: 'ledger' | 'legacy';
  txKey: string;
  txType: CanonicalTxType;
  rawTxType: string;
  signedAmount: number;
  previousBalance: number | null;
  newBalance: number | null;
  relatedId: string | null;
  status: string;
  description: string;
  createdAt: Date;
}

async function fetchMergedUserLedger(uid: string, limit = 500): Promise<NormalizedLedgerItem[]> {
  await ensureEconomyLedgerSchema();
  const [newRows, legacyRows] = await Promise.all([
    db
      .select()
      .from(walletLedgerEntries)
      .where(eq(walletLedgerEntries.userId, uid))
      .orderBy(desc(walletLedgerEntries.createdAt), desc(walletLedgerEntries.id))
      .limit(limit),
    db
      .select()
      .from(tgEconomyTransactions)
      .where(or(eq(tgEconomyTransactions.toTelegramId, uid), eq(tgEconomyTransactions.fromTelegramId, uid)))
      .orderBy(desc(tgEconomyTransactions.createdAt), desc(tgEconomyTransactions.id))
      .limit(limit),
  ]);

  // Track keys already represented in wallet_ledger_entries so mirrored rows are never double-counted
  const coveredBaseKeys = new Set<string>();
  const items: NormalizedLedgerItem[] = [];

  for (const r of newRows) {
    coveredBaseKeys.add(r.txKey);
    if (r.txKey.endsWith(':out') || r.txKey.endsWith(':in')) {
      coveredBaseKeys.add(r.txKey.replace(/:(out|in)$/, ''));
    }
    const signed = Number(r.amount);
    items.push({
      id: r.id,
      source: 'ledger',
      txKey: r.txKey,
      txType: mapTxTypeToCanonical(r.txType, signed),
      rawTxType: r.txType,
      signedAmount: signed,
      previousBalance: r.previousBalance,
      newBalance: r.newBalance,
      relatedId: r.relatedId ?? null,
      status: r.status || 'completed',
      description: r.description,
      createdAt: new Date(r.createdAt),
    });
  }

  // Include genuine historical pre-repair transactions that predate wallet_ledger_entries
  for (const r of legacyRows) {
    if (coveredBaseKeys.has(r.txKey)) continue;
    let signed = Number(r.amount || 0);
    const isLegacyOutgoing =
      r.fromTelegramId === uid &&
      r.toTelegramId !== uid &&
      (r.txType === 'give' || r.txType === 'transfer' || r.txType === 'tip');
    if (isLegacyOutgoing) {
      signed = -Math.abs(signed);
    } else if (r.fromTelegramId === uid && r.toTelegramId !== uid && r.txType === 'kill_reward') {
      continue; // Historical kill_reward stored victim in fromTelegramId without deducting victim coins
    }
    items.push({
      id: r.id,
      source: 'legacy',
      txKey: r.txKey,
      txType: mapTxTypeToCanonical(r.txType, signed),
      rawTxType: r.txType,
      signedAmount: signed,
      previousBalance: null,
      newBalance: null,
      relatedId: null,
      status: 'completed',
      description: r.description,
      createdAt: new Date(r.createdAt),
    });
  }

  items.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id - a.id);
  return items;
}

// ============================================================
// LIVE WALLET SNAPSHOT & LEDGER QUERIES (ALWAYS DIRECT FROM DB)
// ============================================================

export interface LiveWalletSnapshot {
  telegramUserId: string;
  displayName: string;
  username: string | null;
  currentBalance: number;
  totalEarned: number;
  totalSpent: number;
  gameRewards: number;
  dailyRewards: number;
  globalRank: number;
  levelProgress: LiveLevelProgress;
  lastTransactionAt: Date | null;
  lastTransactionSummary: string | null;
  totalTransactions: number;
  duelWins: number;
  duelLosses: number;
  robOptedIn: boolean;
}

export async function getLiveWalletSnapshot(user: {
  id: number | string;
  first_name?: string;
  last_name?: string;
  username?: string;
}): Promise<LiveWalletSnapshot> {
  const profile = await ensureLiveEconomyProfile(user);
  const uid = profile.telegramUserId;

  const [ledgerRows, [scoreRow], [duelStat], [robProf]] = await Promise.all([
    fetchMergedUserLedger(uid, 1000),
    db
      .select({
        groupPts: sql<number>`coalesce(sum(${groupUserStats.rankingPoints} + ${groupUserStats.gamePoints}), 0)::int`,
      })
      .from(groupUserStats)
      .where(eq(groupUserStats.telegramUserId, uid)),
    db.select().from(animeDuelStats).where(eq(animeDuelStats.telegramUserId, uid)).limit(1),
    db.select().from(robChallengeProfiles).where(eq(robChallengeProfiles.telegramUserId, uid)).limit(1),
  ]);

  let totalEarned = 0;
  let totalSpent = 0;
  let gameRewards = 0;
  let dailyRewards = 0;

  for (const row of ledgerRows) {
    if (row.status !== 'completed') continue;
    if (row.signedAmount > 0) {
      totalEarned += row.signedAmount;
      if (isGameRewardTxType(row.rawTxType) || row.txType === 'Game Reward') gameRewards += row.signedAmount;
      if (isDailyRewardTxType(row.rawTxType) || row.txType === 'Daily Reward') dailyRewards += row.signedAmount;
    } else if (row.signedAmount < 0) {
      totalSpent += Math.abs(row.signedAmount);
    }
  }

  // Real Global Rank calculation (preserving exact existing production ranking formula)
  const myTotalScore = Math.max(0, profile.xp) + Math.max(0, scoreRow?.groupPts ?? 0);
  const rankRes = await db.execute<{ rank: number }>(sql`
    SELECT count(*)::int + 1 AS rank
    FROM tg_user_profiles u
    LEFT JOIN (
      SELECT telegram_user_id, coalesce(sum(ranking_points + game_points), 0)::int AS g_pts
      FROM group_user_stats
      GROUP BY telegram_user_id
    ) gs ON gs.telegram_user_id = u.telegram_user_id
    WHERE (u.xp + coalesce(gs.g_pts, 0)) > ${myTotalScore}
       OR ((u.xp + coalesce(gs.g_pts, 0)) = ${myTotalScore} AND u.coins > ${profile.coins})
       OR ((u.xp + coalesce(gs.g_pts, 0)) = ${myTotalScore} AND u.coins = ${profile.coins} AND u.id < ${profile.id})
  `);
  const globalRank = Math.max(1, Number(rankRes.rows?.[0]?.rank ?? 1));

  const latestTx = ledgerRows[0] || null;
  const levelProgress = computeLiveLevelProgress(profile.xp);
  const fullName =
    [user.first_name ?? profile.firstName, user.last_name ?? profile.lastName].filter(Boolean).join(' ').trim() ||
    profile.firstName ||
    `User ${uid}`;

  return {
    telegramUserId: uid,
    displayName: fullName,
    username: profile.username,
    currentBalance: Number(profile.coins),
    totalEarned,
    totalSpent,
    gameRewards,
    dailyRewards,
    globalRank,
    levelProgress,
    lastTransactionAt: latestTx ? latestTx.createdAt : null,
    lastTransactionSummary: latestTx ? latestTx.description : null,
    totalTransactions: ledgerRows.length,
    duelWins: duelStat?.wins ?? 0,
    duelLosses: duelStat?.losses ?? 0,
    robOptedIn: Boolean(robProf?.optedIn),
  };
}

export interface UserLedgerPage {
  items: NormalizedLedgerItem[];
  page: number;
  totalPages: number;
  totalCount: number;
}

export async function getUserLedgerPage(params: {
  telegramUserId: string;
  filter: 'all' | 'earnings' | 'spending' | 'rob';
  page: number;
  pageSize?: number;
}): Promise<UserLedgerPage> {
  const pageSize = Math.max(1, Math.min(15, params.pageSize ?? 6));
  const merged = await fetchMergedUserLedger(params.telegramUserId, 500);

  const filtered = merged.filter((item) => {
    if (params.filter === 'earnings') return item.signedAmount > 0;
    if (params.filter === 'spending') return item.signedAmount < 0;
    if (params.filter === 'rob') {
      return /rob/i.test(item.txKey) || /rob|coin challenge/i.test(item.description);
    }
    return true;
  });

  const totalCount = filtered.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const safePage = Math.max(1, Math.min(totalPages, Math.floor(params.page || 1)));
  const start = (safePage - 1) * pageSize;

  return {
    items: filtered.slice(start, start + pageSize),
    page: safePage,
    totalPages,
    totalCount,
  };
}

// ============================================================
// STANDARD TELEGRAM WALLET & TRANSACTION FORMATTERS
// ============================================================

export function formatUtcTimestamp(date: Date | null | undefined): string {
  if (!date || Number.isNaN(date.getTime())) return 'No transactions yet';
  return date.toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
}

export function formatWalletProfileCard(snap: LiveWalletSnapshot): string {
  const lv = snap.levelProgress;
  return [
    '<blockquote>',
    '💗 <b>𝐖𝐀𝐋𝐋𝐄𝐓 𝐏𝐑𝐎𝐅𝐈𝐋𝐄</b>',
    '',
    `👤 Name: <b>${escapeReplyHtml(snap.displayName)}</b>${snap.username ? ` (@${escapeReplyHtml(snap.username)})` : ''}`,
    `🆔 User ID: <code>${escapeReplyHtml(snap.telegramUserId)}</code>`,
    '',
    `💰 Current Balance: <b>$${snap.currentBalance.toLocaleString()}</b>`,
    '',
    `📈 Total Earned: <b>+$${snap.totalEarned.toLocaleString()}</b>`,
    `📉 Total Spent: <b>-$${snap.totalSpent.toLocaleString()}</b>`,
    '',
    `⚔️ Game Rewards: <b>$${snap.gameRewards.toLocaleString()}</b>`,
    `🎁 Daily Rewards: <b>$${snap.dailyRewards.toLocaleString()}</b>`,
    '',
    `🏆 Rank: <b>#${snap.globalRank}</b>`,
    `⭐ Level: <b>Level ${lv.level}</b> (${lv.progressPct}% to Lv.${lv.level + 1})`,
    `⚡ XP: <b>${lv.xp.toLocaleString()} / ${lv.nextLevelXp.toLocaleString()} XP</b> (<code>${lv.xpRequiredForNext.toLocaleString()}</code> left)`,
    `✧ Progress: <code>${lv.progressBar}</code>`,
    '',
    `🕒 Last Transaction: <code>${escapeReplyHtml(formatUtcTimestamp(snap.lastTransactionAt))}</code>`,
    '',
    '୨୧ Your wallet is updated from live database records.',
    '</blockquote>',
  ].join('\n');
}

export function formatTransactionCompletedCard(params: {
  title?: string;
  previousBalance: number;
  earned: number;
  spent: number;
  newBalance: number;
  txId?: number;
  relatedId?: string;
  xpGained?: number;
  leveledUp?: boolean;
  newLevel?: number;
  levelUpBonusCoins?: number;
  extraLines?: string[];
}): string {
  const lines = [
    '<blockquote>',
    `💗 <b>${escapeReplyHtml(params.title || 'TRANSACTION COMPLETED')}</b>`,
    '',
    `💰 Previous Balance: <b>$${params.previousBalance.toLocaleString()}</b>`,
    `➕ Earned/Received: <b>$${params.earned.toLocaleString()}</b>`,
    `➖ Spent/Lost: <b>$${params.spent.toLocaleString()}</b>`,
    `💎 New Balance: <b>$${params.newBalance.toLocaleString()}</b>`,
  ];

  if (params.xpGained && params.xpGained > 0) {
    lines.push(`⚡ XP Gained: <b>+${params.xpGained} XP</b>`);
  }
  if (params.leveledUp && params.newLevel) {
    lines.push(
      `🎉 <b>LEVEL UP!</b> Reached <b>Level ${params.newLevel}</b>${params.levelUpBonusCoins ? ` (+$${params.levelUpBonusCoins.toLocaleString()} bonus!)` : ''}`
    );
  }
  if (params.txId) {
    lines.push(
      `🧾 Ledger Tx ID: <code>#${params.txId}</code>${params.relatedId ? ` · Ref: <code>${escapeReplyHtml(params.relatedId)}</code>` : ''}`
    );
  }
  if (params.extraLines && params.extraLines.length > 0) {
    lines.push('', ...params.extraLines);
  }
  lines.push('', '୨୧ Verified &amp; committed to live database.', '</blockquote>');
  return lines.join('\n');
}

export { animeDuelStats, animeDuels, robChallengeProfiles, walletLedgerEntries, walletLedgerErrors };
