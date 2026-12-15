import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  pgTable,
  serial,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';

export const walletLedgerEntries = pgTable(
  'wallet_ledger_entries',
  {
    id: serial('id').primaryKey(),
    txKey: text('tx_key').notNull().unique(),
    userId: text('user_id').notNull(),
    fromTelegramId: text('from_telegram_id'),
    toTelegramId: text('to_telegram_id').notNull(),
    amount: integer('amount').notNull(),
    txType: text('tx_type').notNull(),
    previousBalance: integer('previous_balance').notNull(),
    newBalance: integer('new_balance').notNull(),
    relatedId: text('related_id'),
    status: text('status').notNull().default('completed'),
    description: text('description').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_wallet_ledger_user_created').on(table.userId, table.createdAt),
    index('idx_wallet_ledger_type_created').on(table.txType, table.createdAt),
    index('idx_wallet_ledger_related').on(table.relatedId),
    check('chk_wallet_ledger_new_balance_nonneg', sql`${table.newBalance} >= 0`),
    check('chk_wallet_ledger_prev_balance_nonneg', sql`${table.previousBalance} >= 0`),
  ]
);

export const walletLedgerErrors = pgTable(
  'wallet_ledger_errors',
  {
    id: serial('id').primaryKey(),
    telegramUserId: text('telegram_user_id'),
    command: text('command').notNull(),
    txKey: text('tx_key'),
    errorCode: text('error_code').notNull(),
    errorMessage: text('error_message').notNull(),
    amount: integer('amount'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_wallet_ledger_errors_created').on(table.createdAt),
    index('idx_wallet_ledger_errors_user').on(table.telegramUserId, table.createdAt),
  ]
);

export const robChallengeProfiles = pgTable(
  'rob_challenge_profiles',
  {
    id: serial('id').primaryKey(),
    telegramUserId: text('telegram_user_id').notNull().unique(),
    optedIn: boolean('opted_in').notNull().default(false),
    wins: integer('wins').notNull().default(0),
    losses: integer('losses').notNull().default(0),
    guards: integer('guards').notNull().default(0),
    totalWon: integer('total_won').notNull().default(0),
    totalLost: integer('total_lost').notNull().default(0),
    lastRobAt: timestamp('last_rob_at', { withTimezone: true }),
    lastTargetedAt: timestamp('last_targeted_at', { withTimezone: true }),
    lastTargetUserId: text('last_target_user_id'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_rob_challenge_opted_in').on(table.optedIn),
    index('idx_rob_challenge_wins').on(table.wins),
  ]
);

export const animeDuels = pgTable(
  'anime_duels',
  {
    id: serial('id').primaryKey(),
    duelKey: text('duel_key').notNull().unique(),
    chatId: text('chat_id').notNull(),
    challengerId: text('challenger_id').notNull(),
    challengerName: text('challenger_name').notNull(),
    opponentId: text('opponent_id').notNull(),
    opponentName: text('opponent_name').notNull(),
    stake: integer('stake').notNull().default(100),
    status: text('status').notNull().default('pending'),
    winnerId: text('winner_id'),
    winnerName: text('winner_name'),
    rewardCoins: integer('reward_coins').notNull().default(0),
    xpAwarded: integer('xp_awarded').notNull().default(0),
    summary: text('summary'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    settledAt: timestamp('settled_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_anime_duels_opponent_status').on(table.opponentId, table.status),
    index('idx_anime_duels_challenger_status').on(table.challengerId, table.status),
    index('idx_anime_duels_created').on(table.createdAt),
    check('chk_anime_duels_stake_nonneg', sql`${table.stake} >= 0`),
  ]
);

export const animeDuelStats = pgTable(
  'anime_duel_stats',
  {
    id: serial('id').primaryKey(),
    telegramUserId: text('telegram_user_id').notNull().unique(),
    displayName: text('display_name').notNull().default('Duelist'),
    wins: integer('wins').notNull().default(0),
    losses: integer('losses').notNull().default(0),
    draws: integer('draws').notNull().default(0),
    totalWon: integer('total_won').notNull().default(0),
    totalStaked: integer('total_staked').notNull().default(0),
    winStreak: integer('win_streak').notNull().default(0),
    bestStreak: integer('best_streak').notNull().default(0),
    lastDuelAt: timestamp('last_duel_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_anime_duel_stats_wins').on(table.wins, table.totalWon),
  ]
);
