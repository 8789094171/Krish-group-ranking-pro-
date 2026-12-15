import crypto from 'crypto';
import { createPool } from '../db/index.ts';
import type { groups } from '../db/schema.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import { awardUserCoinsAndXp } from './bot-ultimate-economy.ts';
import { isAuthorizedTelegramAdmin } from './broadcast.ts';
import type {
  BroadcastCommandMessage as TelegramMessage,
  TelegramCallbackQuery,
} from './broadcast-commands.ts';
import { isBotOwner } from './group-removal-system.ts';
import {
  answerTelegramCallbackQuery,
  isTelegramChatAdministrator,
  sendTelegramMessage,
} from './telegram.ts';
import {
  renderSecretEventCardPng,
  sendPhotoWithTextFallback,
} from './visual-report-cards.ts';

export const SECRET_EVENT_COMMAND_NAMES = new Set<string>([
  'g',
  'guess',
  'event',
  'eventinfo',
  'eventstatus',
  'eventhistory',
  'eventleaderboard',
  'startevent',
  'stopevent',
  'cancelled',
]);

interface SecretNumberEventRow {
  id: number;
  event_code: string;
  group_id: number | null;
  telegram_chat_id: string;
  group_title: string;
  secret_number: number;
  prize_coins: number;
  xp_reward: number;
  min_number: number;
  max_number: number;
  duration_minutes: number;
  allow_duplicate_guesses: boolean;
  status: 'active' | 'completed' | 'expired' | 'cancelled';
  started_by_user_id: string;
  started_by_name: string;
  started_at: string | Date;
  expires_at: string | Date;
  completed_at: string | Date | null;
  winner_telegram_id: string | null;
  winner_username: string | null;
  winner_name: string | null;
  reward_tx_key: string | null;
  timezone: string;
  total_guesses: number;
}

let secretEventTablesPromise: Promise<void> | null = null;
let expirySchedulerTimer: ReturnType<typeof setInterval> | null = null;
let expirySweepInFlight = false;

export async function ensureSecretEventTables(): Promise<void> {
  if (!secretEventTablesPromise) {
    secretEventTablesPromise = (async () => {
      const pool = createPool();
      try {
        await pool.query('SELECT 1 FROM secret_number_events LIMIT 1');
        await pool.query('SELECT 1 FROM secret_number_guesses LIMIT 1');
        return;
      } catch {
        // Fall through only if tables do not exist yet
      }
      await pool.query(`
        CREATE TABLE IF NOT EXISTS secret_number_events (
          id SERIAL PRIMARY KEY,
          event_code TEXT NOT NULL UNIQUE,
          group_id INTEGER REFERENCES groups(id) ON DELETE SET NULL,
          telegram_chat_id TEXT NOT NULL,
          group_title TEXT NOT NULL DEFAULT 'Telegram Group',
          secret_number INTEGER NOT NULL,
          prize_coins INTEGER NOT NULL DEFAULT 1500,
          xp_reward INTEGER NOT NULL DEFAULT 150,
          min_number INTEGER NOT NULL DEFAULT 100,
          max_number INTEGER NOT NULL DEFAULT 500,
          duration_minutes INTEGER NOT NULL DEFAULT 60,
          allow_duplicate_guesses BOOLEAN NOT NULL DEFAULT FALSE,
          status TEXT NOT NULL DEFAULT 'active',
          started_by_user_id TEXT NOT NULL,
          started_by_name TEXT NOT NULL DEFAULT 'Admin',
          started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          expires_at TIMESTAMPTZ NOT NULL,
          completed_at TIMESTAMPTZ,
          winner_telegram_id TEXT,
          winner_username TEXT,
          winner_name TEXT,
          reward_tx_key TEXT,
          timezone TEXT NOT NULL DEFAULT 'UTC',
          total_guesses INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_secret_events_chat_status
          ON secret_number_events (telegram_chat_id, status, expires_at);
        CREATE INDEX IF NOT EXISTS idx_secret_events_status_expires
          ON secret_number_events (status, expires_at);
        CREATE INDEX IF NOT EXISTS idx_secret_events_winner
          ON secret_number_events (winner_telegram_id, status);

        CREATE TABLE IF NOT EXISTS secret_number_guesses (
          id SERIAL PRIMARY KEY,
          event_id INTEGER NOT NULL REFERENCES secret_number_events(id) ON DELETE CASCADE,
          telegram_chat_id TEXT NOT NULL,
          telegram_user_id TEXT NOT NULL,
          username TEXT,
          first_name TEXT NOT NULL DEFAULT 'Player',
          guess_value INTEGER NOT NULL,
          is_correct BOOLEAN NOT NULL DEFAULT FALSE,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS idx_secret_guesses_event_user
          ON secret_number_guesses (event_id, telegram_user_id, guess_value);
      `);
    })().catch((err) => {
      secretEventTablesPromise = null;
      throw err;
    });
  }
  await secretEventTablesPromise;
}

async function canManageSecretEvents(chatId: number, userId: number): Promise<boolean> {
  if (await isBotOwner(userId).catch(() => false)) return true;
  if (await isAuthorizedTelegramAdmin(userId).catch(() => false)) return true;
  const tg = await isTelegramChatAdministrator(chatId, userId).catch(() => ({ isAdmin: false }));
  return Boolean(tg.isAdmin);
}

function formatRemainingTime(expiresAt: string | Date): { expired: boolean; label: string; minutesLeft: number } {
  const ms = new Date(expiresAt).getTime() - Date.now();
  if (ms <= 0) {
    return { expired: true, label: '0m 0s (Expired)', minutesLeft: 0 };
  }
  const totalSec = Math.floor(ms / 1000);
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const label = hrs > 0 ? `${hrs}h ${mins}m ${secs}s` : mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;
  return { expired: false, label, minutesLeft: Math.ceil(totalSec / 60) };
}

function formatInTimezone(dateInput: string | Date, timezone: string): string {
  const date = new Date(dateInput);
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: timezone || 'UTC',
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
      timeZoneName: 'short',
    }).format(date);
  } catch {
    return date.toUTCString();
  }
}

function getDigitDescriptor(min: number, max: number): string {
  if (min >= 100 && max <= 999) return '3-digit';
  if (min >= 10 && max <= 99) return '2-digit';
  if (min >= 1000 && max <= 9999) return '4-digit';
  return 'secret';
}

function buildAnnouncementText(ev: {
  prize_coins: number;
  min_number: number;
  max_number: number;
  duration_minutes: number;
  xp_reward: number;
  event_code: string;
}): string {
  const digitWord = getDigitDescriptor(ev.min_number, ev.max_number);
  const prizeFormatted = Number(ev.prize_coins).toLocaleString('en-US');
  return (
    `📦 <b>New event dropped:</b> Guess the secret ${digitWord} number to win the coins.\n\n` +
    `💰 <b>Prize:</b> ${prizeFormatted} coins\n` +
    `🎯 <b>Range:</b> [ ${ev.min_number} ──── ${ev.max_number} ]\n` +
    `🕹️ <b>Guess using:</b> <code>/g &lt;number&gt;</code>\n` +
    `⏳ <b>Time limit:</b> ${ev.duration_minutes} minutes\n\n` +
    `First person to guess the right number wins!`
  );
}

function buildWinnerText(params: {
  winnerName: string;
  winningNumber: number;
  prizeCoins: number;
  xpReward: number;
  winnerTelegramId: string;
}): string {
  const safeName = escapeHtml(params.winnerName);
  const prizeFormatted = Number(params.prizeCoins).toLocaleString('en-US');
  return (
    `🏆 <b>SECRET NUMBER FOUND!</b>\n\n` +
    `👑 <b>Winner:</b> <a href="tg://user?id=${encodeURIComponent(params.winnerTelegramId)}">${safeName}</a>\n` +
    `🎯 <b>Correct Number:</b> <code>${params.winningNumber}</code>\n` +
    `💰 <b>Prize:</b> ${prizeFormatted} coins\n` +
    `⚡ <b>XP:</b> ${params.xpReward}`
  );
}

async function expireOverdueEventsForChat(chatId?: string): Promise<SecretNumberEventRow[]> {
  await ensureSecretEventTables();
  const pool = createPool();
  const res = chatId
    ? await pool.query<SecretNumberEventRow>(
        `UPDATE secret_number_events
         SET status = 'expired', completed_at = NOW()
         WHERE telegram_chat_id = $1 AND status = 'active' AND expires_at <= NOW()
         RETURNING *`,
        [chatId]
      )
    : await pool.query<SecretNumberEventRow>(
        `UPDATE secret_number_events
         SET status = 'expired', completed_at = NOW()
         WHERE status = 'active' AND expires_at <= NOW()
         RETURNING *`
      );
  return res.rows;
}

export async function runSecretEventExpirySweep(): Promise<number> {
  if (expirySweepInFlight) return 0;
  expirySweepInFlight = true;
  try {
    const expired = await expireOverdueEventsForChat();
    for (const ev of expired) {
      await sendTelegramMessage({
        chatId: ev.telegram_chat_id,
        parseMode: 'HTML',
        text:
          `⌛ <b>SECRET NUMBER EVENT EXPIRED</b>\n\n` +
          `No one guessed the secret number before the ${ev.duration_minutes}-minute timer ended.\n` +
          `🎯 <b>Range was:</b> [ ${ev.min_number} ──── ${ev.max_number} ]\n` +
          `🔢 <b>Secret Number was:</b> <code>${ev.secret_number}</code>\n` +
          `📊 <b>Total Guesses:</b> ${ev.total_guesses}\n\n` +
          `Admins can launch a new round anytime with <code>/startevent</code>.`,
      }).catch((err) => {
        console.warn('[SecretEvent] Failed to send expiry notice:', err instanceof Error ? err.message : err);
      });
    }
    return expired.length;
  } catch (err) {
    console.warn('[SecretEvent] Expiry sweep error:', err instanceof Error ? err.message : err);
    return 0;
  } finally {
    expirySweepInFlight = false;
  }
}

export function startSecretEventExpiryScheduler(): void {
  if (expirySchedulerTimer) return;
  void ensureSecretEventTables()
    .then(() => runSecretEventExpirySweep())
    .catch((err) => {
      console.warn('[SecretEvent] Startup table/expiry check warning:', err instanceof Error ? err.message : err);
    });
  expirySchedulerTimer = setInterval(() => {
    void runSecretEventExpirySweep();
  }, 20_000);
  expirySchedulerTimer.unref();
}

export function stopSecretEventExpiryScheduler(): void {
  if (expirySchedulerTimer) {
    clearInterval(expirySchedulerTimer);
    expirySchedulerTimer = null;
  }
}

async function getActiveEventForChat(chatId: string): Promise<SecretNumberEventRow | null> {
  await ensureSecretEventTables();
  await expireOverdueEventsForChat(chatId);
  const pool = createPool();
  const res = await pool.query<SecretNumberEventRow>(
    `SELECT * FROM secret_number_events
     WHERE telegram_chat_id = $1 AND status = 'active' AND expires_at > NOW()
     ORDER BY id DESC
     LIMIT 1`,
    [chatId]
  );
  return res.rows[0] || null;
}

export async function hasActiveSecretNumberEvent(chatId: string | number): Promise<boolean> {
  const ev = await getActiveEventForChat(String(chatId));
  return Boolean(ev);
}

function parseStartEventConfig(args: string[]): {
  ok: true;
  prizeCoins: number;
  minNumber: number;
  maxNumber: number;
  durationMinutes: number;
  xpReward: number;
  allowDuplicateGuesses: boolean;
} | { ok: false; error: string } {
  let prizeCoins = 1500;
  let minNumber = 100;
  let maxNumber = 500;
  let durationMinutes = 60;
  let xpReward = 150;
  let allowDuplicateGuesses = false;

  const positional: number[] = [];
  for (const rawToken of args) {
    const token = rawToken.trim();
    if (!token) continue;
    const kv = token.match(/^([a-zA-Z_]+)=(.+)$/);
    if (kv) {
      const k = kv[1].toLowerCase();
      const v = kv[2].trim();
      if (k === 'prize' || k === 'coins') {
        const n = Number(v);
        if (!Number.isInteger(n)) return { ok: false, error: 'Prize coins must be a whole integer.' };
        prizeCoins = n;
      } else if (k === 'min') {
        const n = Number(v);
        if (!Number.isInteger(n)) return { ok: false, error: 'Minimum number must be a whole integer.' };
        minNumber = n;
      } else if (k === 'max') {
        const n = Number(v);
        if (!Number.isInteger(n)) return { ok: false, error: 'Maximum number must be a whole integer.' };
        maxNumber = n;
      } else if (k === 'time' || k === 'minutes' || k === 'duration') {
        const n = Number(v);
        if (!Number.isInteger(n)) return { ok: false, error: 'Time limit (minutes) must be a whole integer.' };
        durationMinutes = n;
      } else if (k === 'xp') {
        const n = Number(v);
        if (!Number.isInteger(n)) return { ok: false, error: 'XP reward must be a whole integer.' };
        xpReward = n;
      } else if (k === 'dup' || k === 'duplicates' || k === 'allowdup') {
        allowDuplicateGuesses = /^(true|1|yes|on)$/i.test(v);
      } else {
        return { ok: false, error: `Unknown option "${k}". Supported: prize, min, max, time, xp, duplicates.` };
      }
      continue;
    }
    const num = Number(token);
    if (!Number.isInteger(num)) {
      return {
        ok: false,
        error: `Invalid argument "${token}". Use integers: /startevent [prize] [min] [max] [minutes] [xp]`,
      };
    }
    positional.push(num);
  }

  if (positional.length >= 1) prizeCoins = positional[0];
  if (positional.length >= 2) minNumber = positional[1];
  if (positional.length >= 3) maxNumber = positional[2];
  if (positional.length >= 4) durationMinutes = positional[3];
  if (positional.length >= 5) xpReward = positional[4];

  if (prizeCoins < 1 || prizeCoins > 10_000_000) {
    return { ok: false, error: 'Prize coins must be between 1 and 10,000,000.' };
  }
  if (minNumber < 0 || maxNumber > 1_000_000 || minNumber >= maxNumber) {
    return { ok: false, error: 'Range must satisfy 0 <= min < max <= 1,000,000.' };
  }
  if (durationMinutes < 1 || durationMinutes > 1440) {
    return { ok: false, error: 'Time limit must be between 1 and 1,440 minutes (24 hours).' };
  }
  if (xpReward < 0 || xpReward > 100_000) {
    return { ok: false, error: 'XP reward must be between 0 and 100,000.' };
  }

  return {
    ok: true,
    prizeCoins,
    minNumber,
    maxNumber,
    durationMinutes,
    xpReward,
    allowDuplicateGuesses,
  };
}

export async function handleSecretEventCommand(params: {
  updateId: number;
  command: string;
  rawArgsText: string;
  args: string[];
  message: TelegramMessage;
  ensureGroupRegistered: (chat: TelegramMessage['chat']) => Promise<typeof groups.$inferSelect | null>;
}): Promise<{ handled: boolean; failed: boolean; reason: string; command: string; replyMessageId?: number }> {
  const { command, args, rawArgsText, message } = params;
  const chatId = message.chat.id;
  const chatIdStr = String(chatId);
  const from = message.from;
  const isGroup = message.chat.type === 'group' || message.chat.type === 'supergroup';

  // Preserve legacy community event scheduling when `/event Title | desc` syntax is used
  if (command === 'event' && rawArgsText.includes('|')) {
    return { handled: false, failed: false, reason: 'delegate_community_event', command };
  }

  // For `/guess`, if no active secret event in this chat, allow fallback to existing `/guessnumber` game
  if (command === 'guess') {
    const active = await getActiveEventForChat(chatIdStr);
    if (!active) {
      return { handled: false, failed: false, reason: 'no_secret_event_delegate_guess', command };
    }
  }

  await ensureSecretEventTables();

  // /eventleaderboard works anywhere (group-scoped in group, global in DM)
  if (command === 'eventleaderboard') {
    const pool = createPool();
    const res = await pool.query<{
      winner_telegram_id: string;
      winner_name: string;
      winner_username: string | null;
      wins: number;
      total_coins: number;
      total_xp: number;
    }>(
      isGroup
        ? `SELECT winner_telegram_id,
                  MAX(winner_name) AS winner_name,
                  MAX(winner_username) AS winner_username,
                  COUNT(*)::int AS wins,
                  COALESCE(SUM(prize_coins), 0)::int AS total_coins,
                  COALESCE(SUM(xp_reward), 0)::int AS total_xp
           FROM secret_number_events
           WHERE telegram_chat_id = $1 AND status = 'completed' AND winner_telegram_id IS NOT NULL
           GROUP BY winner_telegram_id
           ORDER BY wins DESC, total_coins DESC
           LIMIT 15`
        : `SELECT winner_telegram_id,
                  MAX(winner_name) AS winner_name,
                  MAX(winner_username) AS winner_username,
                  COUNT(*)::int AS wins,
                  COALESCE(SUM(prize_coins), 0)::int AS total_coins,
                  COALESCE(SUM(xp_reward), 0)::int AS total_xp
           FROM secret_number_events
           WHERE status = 'completed' AND winner_telegram_id IS NOT NULL
           GROUP BY winner_telegram_id
           ORDER BY wins DESC, total_coins DESC
           LIMIT 15`,
      isGroup ? [chatIdStr] : []
    );

    if (res.rows.length === 0) {
      const sent = await sendTelegramMessage({
        chatId,
        replyToMessageId: message.message_id,
        parseMode: 'HTML',
        text:
          `🏆 <b>SECRET NUMBER EVENT LEADERBOARD</b>\n\n` +
          `No completed event winners have been recorded yet.\n` +
          `Admins can launch a drop with <code>/startevent</code>.`,
      });
      return { handled: true, failed: !sent.ok, reason: 'event_leaderboard_empty', command, replyMessageId: sent.ok ? sent.messageId : undefined };
    }

    const medals = ['🥇', '🥈', '🥉'];
    const lines = res.rows.map((r, i) => {
      const prefix = medals[i] || `${i + 1}.`;
      const name = escapeHtml(r.winner_name || `User ${r.winner_telegram_id}`);
      const handle = r.winner_username ? ` (@${escapeHtml(r.winner_username.replace(/^@/, ''))})` : '';
      return `${prefix} <b>${name}</b>${handle} — <b>${r.wins}</b> win${r.wins === 1 ? '' : 's'} • 💰 ${Number(r.total_coins).toLocaleString('en-US')} coins • ⚡ ${Number(r.total_xp).toLocaleString('en-US')} XP`;
    });

    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId: message.message_id,
      parseMode: 'HTML',
      text:
        `🏆 <b>SECRET NUMBER EVENT LEADERBOARD</b>\n` +
        `${isGroup ? `🏠 Group: <b>${escapeHtml(message.chat.title || 'This Group')}</b>` : '🌍 Scope: <b>Global Network</b>'}\n\n` +
        `${lines.join('\n')}`,
    });
    return { handled: true, failed: !sent.ok, reason: 'event_leaderboard', command, replyMessageId: sent.ok ? sent.messageId : undefined };
  }

  // /eventhistory
  if (command === 'eventhistory') {
    const pool = createPool();
    const res = await pool.query<SecretNumberEventRow>(
      isGroup
        ? `SELECT * FROM secret_number_events
           WHERE telegram_chat_id = $1 AND status <> 'active'
           ORDER BY id DESC
           LIMIT 10`
        : `SELECT * FROM secret_number_events
           WHERE status <> 'active'
           ORDER BY id DESC
           LIMIT 10`,
      isGroup ? [chatIdStr] : []
    );

    if (res.rows.length === 0) {
      const sent = await sendTelegramMessage({
        chatId,
        replyToMessageId: message.message_id,
        parseMode: 'HTML',
        text:
          `📜 <b>SECRET NUMBER EVENT HISTORY</b>\n\n` +
          `No past Secret Number events recorded yet.`,
      });
      return { handled: true, failed: !sent.ok, reason: 'event_history_empty', command, replyMessageId: sent.ok ? sent.messageId : undefined };
    }

    const lines = res.rows.map((ev, i) => {
      const statusBadge =
        ev.status === 'completed' ? '🏆 Won' : ev.status === 'expired' ? '⌛ Expired' : '🚫 Cancelled';
      const winnerLine =
        ev.status === 'completed' && ev.winner_name
          ? `Winner: <b>${escapeHtml(ev.winner_name)}</b> (Number: <code>${ev.secret_number}</code>)`
          : `Secret: <code>${ev.secret_number}</code>`;
      return (
        `${i + 1}. <b>${ev.event_code}</b> — ${statusBadge}\n` +
        `   💰 ${Number(ev.prize_coins).toLocaleString('en-US')} coins • 🎯 [${ev.min_number}–${ev.max_number}] • ${winnerLine}`
      );
    });

    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId: message.message_id,
      parseMode: 'HTML',
      text: `📜 <b>SECRET NUMBER EVENT HISTORY</b>\n\n${lines.join('\n\n')}`,
    });
    return { handled: true, failed: !sent.ok, reason: 'event_history', command, replyMessageId: sent.ok ? sent.messageId : undefined };
  }

  // Remaining commands require a group context
  if (!isGroup) {
    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId: message.message_id,
      parseMode: 'HTML',
      text:
        `📦 <b>SECRET NUMBER EVENT SYSTEM</b>\n\n` +
        `Run this command inside a Telegram group to participate or manage Secret Number drops.\n\n` +
        `<b>Commands:</b>\n` +
        `• <code>/startevent [prize] [min] [max] [minutes] [xp]</code> (Admins)\n` +
        `• <code>/g &lt;number&gt;</code> or <code>/guess &lt;number&gt;</code> — Submit guess\n` +
        `• <code>/event</code>, <code>/eventinfo</code>, <code>/eventstatus</code>\n` +
        `• <code>/eventhistory</code>, <code>/eventleaderboard</code>\n` +
        `• <code>/stopevent</code>, <code>/cancelled</code> (Admins)`,
    });
    return { handled: true, failed: !sent.ok, reason: 'secret_event_group_only', command, replyMessageId: sent.ok ? sent.messageId : undefined };
  }

  const group = await params.ensureGroupRegistered(message.chat);
  const groupTitle = group?.title || message.chat.title || 'Telegram Group';
  const groupTimezone = 'UTC';

  // /startevent (Admin only)
  if (command === 'startevent') {
    if (!from || !(await canManageSecretEvents(chatId, from.id))) {
      const sent = await sendTelegramMessage({
        chatId,
        replyToMessageId: message.message_id,
        parseMode: 'HTML',
        text: '⛔ <b>Admin Permission Required</b>\nOnly authorized group administrators can start Secret Number events.',
      });
      return { handled: true, failed: !sent.ok, reason: 'startevent_admin_only', command, replyMessageId: sent.ok ? sent.messageId : undefined };
    }

    const existingActive = await getActiveEventForChat(chatIdStr);
    if (existingActive) {
      const rem = formatRemainingTime(existingActive.expires_at);
      const sent = await sendTelegramMessage({
        chatId,
        replyToMessageId: message.message_id,
        parseMode: 'HTML',
        text:
          `⚠️ <b>An event is already active in this group!</b>\n\n` +
          `🆔 Event: <code>${escapeHtml(existingActive.event_code)}</code>\n` +
          `💰 Prize: <b>${Number(existingActive.prize_coins).toLocaleString('en-US')} coins</b>\n` +
          `🎯 Range: [ ${existingActive.min_number} ──── ${existingActive.max_number} ]\n` +
          `⏳ Remaining: <b>${rem.label}</b>\n\n` +
          `Stop it first with <code>/stopevent</code> or <code>/cancelled</code> before starting a new one.`,
      });
      return { handled: true, failed: !sent.ok, reason: 'startevent_already_active', command, replyMessageId: sent.ok ? sent.messageId : undefined };
    }

    const cfg = parseStartEventConfig(args);
    if (!cfg.ok) {
      const sent = await sendTelegramMessage({
        chatId,
        replyToMessageId: message.message_id,
        parseMode: 'HTML',
        text:
          `⚠️ <b>Invalid Event Settings</b>\n` +
          `${escapeHtml(cfg.error)}\n\n` +
          `<b>Usage:</b>\n` +
          `<code>/startevent</code> (defaults: 1,500 coins, 100–500, 60 min, 150 XP)\n` +
          `<code>/startevent 1456 100 500 60 150</code>\n` +
          `<code>/startevent prize=1456 min=100 max=500 time=60 xp=150</code>`,
      });
      return { handled: true, failed: !sent.ok, reason: 'startevent_invalid_config', command, replyMessageId: sent.ok ? sent.messageId : undefined };
    }

    // Generate cryptographically secure random integer in [minNumber, maxNumber]
    const secretNumber = crypto.randomInt(cfg.minNumber, cfg.maxNumber + 1);
    const eventCode = `SN-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const expiresAt = new Date(Date.now() + cfg.durationMinutes * 60_000);
    const starterName =
      [from.first_name, from.last_name].filter(Boolean).join(' ').trim() || from.username || `Admin ${from.id}`;

    const pool = createPool();
    const inserted = await pool.query<SecretNumberEventRow>(
      `INSERT INTO secret_number_events (
         event_code, group_id, telegram_chat_id, group_title, secret_number,
         prize_coins, xp_reward, min_number, max_number, duration_minutes,
         allow_duplicate_guesses, status, started_by_user_id, started_by_name,
         started_at, expires_at, timezone, total_guesses
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'active',$12,$13,NOW(),$14,$15,0)
       RETURNING *`,
      [
        eventCode,
        group?.id ?? null,
        chatIdStr,
        groupTitle,
        secretNumber,
        cfg.prizeCoins,
        cfg.xpReward,
        cfg.minNumber,
        cfg.maxNumber,
        cfg.durationMinutes,
        cfg.allowDuplicateGuesses,
        String(from.id),
        starterName,
        expiresAt,
        groupTimezone,
      ]
    );
    const ev = inserted.rows[0];
    const announcement = buildAnnouncementText(ev);

    const delivery = await sendPhotoWithTextFallback({
      chatId,
      replyToMessageId: message.message_id,
      filename: `secret_event_${ev.event_code}.png`,
      caption: announcement,
      fallbackText: announcement,
      renderPng: () =>
        renderSecretEventCardPng({
          status: 'active',
          groupTitle,
          prizeCoins: ev.prize_coins,
          xpReward: ev.xp_reward,
          minNumber: ev.min_number,
          maxNumber: ev.max_number,
          timeLabel: `${ev.duration_minutes} minutes`,
          guessCount: 0,
        }),
      replyMarkup: {
        inline_keyboard: [
          [
            { text: '⏳ Check Status', callback_data: `snev:status:${ev.id}` },
            { text: '🏆 Event Leaders', callback_data: `snev:lb:${ev.id}` },
          ],
        ],
      },
    });

    return {
      handled: true,
      failed: !delivery.ok,
      reason: delivery.usedPhoto ? 'startevent_photo_sent' : 'startevent_text_sent',
      command,
      replyMessageId: delivery.messageId,
    };
  }

  // /stopevent & /cancelled (Admin only)
  if (command === 'stopevent' || command === 'cancelled') {
    if (!from || !(await canManageSecretEvents(chatId, from.id))) {
      const sent = await sendTelegramMessage({
        chatId,
        replyToMessageId: message.message_id,
        parseMode: 'HTML',
        text: '⛔ <b>Admin Permission Required</b>\nOnly authorized group administrators can stop or cancel events.',
      });
      return { handled: true, failed: !sent.ok, reason: `${command}_admin_only`, command, replyMessageId: sent.ok ? sent.messageId : undefined };
    }

    const active = await getActiveEventForChat(chatIdStr);
    if (!active) {
      const sent = await sendTelegramMessage({
        chatId,
        replyToMessageId: message.message_id,
        parseMode: 'HTML',
        text: 'ℹ️ There is no active Secret Number event in this group right now.',
      });
      return { handled: true, failed: !sent.ok, reason: `${command}_no_active_event`, command, replyMessageId: sent.ok ? sent.messageId : undefined };
    }

    const newStatus = command === 'cancelled' ? 'cancelled' : 'expired';
    const pool = createPool();
    const updated = await pool.query<SecretNumberEventRow>(
      `UPDATE secret_number_events
       SET status = $2, completed_at = NOW()
       WHERE id = $1 AND status = 'active'
       RETURNING *`,
      [active.id, newStatus]
    );
    const closed = updated.rows[0];
    if (!closed) {
      const sent = await sendTelegramMessage({
        chatId,
        replyToMessageId: message.message_id,
        parseMode: 'HTML',
        text: 'ℹ️ That event already finished before it could be stopped.',
      });
      return { handled: true, failed: !sent.ok, reason: `${command}_already_closed`, command, replyMessageId: sent.ok ? sent.messageId : undefined };
    }

    const actorName = escapeHtml([from.first_name, from.last_name].filter(Boolean).join(' ').trim() || from.username || 'Admin');
    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId: message.message_id,
      parseMode: 'HTML',
      text:
        (newStatus === 'cancelled'
          ? `🚫 <b>SECRET NUMBER EVENT CANCELLED</b>\n\n`
          : `🛑 <b>SECRET NUMBER EVENT STOPPED</b>\n\n`) +
        `🆔 Event: <code>${escapeHtml(closed.event_code)}</code>\n` +
        `👮 Action by: <b>${actorName}</b>\n` +
        `🔢 Secret Number was: <code>${closed.secret_number}</code>\n` +
        `📊 Total Guesses: <b>${closed.total_guesses}</b>\n` +
        `💰 No prize was paid out.`,
    });
    return { handled: true, failed: !sent.ok, reason: `secret_event_${newStatus}`, command, replyMessageId: sent.ok ? sent.messageId : undefined };
  }

  // /event, /eventinfo, /eventstatus
  if (command === 'event' || command === 'eventinfo' || command === 'eventstatus') {
    const active = await getActiveEventForChat(chatIdStr);
    if (!active) {
      const sent = await sendTelegramMessage({
        chatId,
        replyToMessageId: message.message_id,
        parseMode: 'HTML',
        text:
          `📦 <b>NO ACTIVE SECRET NUMBER EVENT</b>\n\n` +
          `There is currently no live Secret Number drop in <b>${escapeHtml(groupTitle)}</b>.\n\n` +
          `• Admins can start one with: <code>/startevent</code>\n` +
          `• View past events: <code>/eventhistory</code>\n` +
          `• View top winners: <code>/eventleaderboard</code>`,
      });
      return { handled: true, failed: !sent.ok, reason: `${command}_no_active`, command, replyMessageId: sent.ok ? sent.messageId : undefined };
    }

    const rem = formatRemainingTime(active.expires_at);
    if (command === 'event') {
      const caption =
        buildAnnouncementText(active) +
        `\n\n⏱️ <b>Remaining:</b> ${rem.label} • 🎯 <b>Guesses:</b> ${active.total_guesses}`;
      const delivery = await sendPhotoWithTextFallback({
        chatId,
        replyToMessageId: message.message_id,
        filename: `secret_event_${active.event_code}.png`,
        caption,
        fallbackText: caption,
        renderPng: () =>
          renderSecretEventCardPng({
            status: 'active',
            groupTitle,
            prizeCoins: active.prize_coins,
            xpReward: active.xp_reward,
            minNumber: active.min_number,
            maxNumber: active.max_number,
            timeLabel: `${rem.label} left`,
            guessCount: active.total_guesses,
          }),
        replyMarkup: {
          inline_keyboard: [
            [
              { text: '⏳ Refresh Status', callback_data: `snev:status:${active.id}` },
              { text: '🏆 Event Leaders', callback_data: `snev:lb:${active.id}` },
            ],
          ],
        },
      });
      return {
        handled: true,
        failed: !delivery.ok,
        reason: delivery.usedPhoto ? 'event_photo_sent' : 'event_text_sent',
        command,
        replyMessageId: delivery.messageId,
      };
    }

    if (command === 'eventstatus') {
      const sent = await sendTelegramMessage({
        chatId,
        replyToMessageId: message.message_id,
        parseMode: 'HTML',
        text:
          `⏳ <b>SECRET EVENT STATUS</b>\n\n` +
          `🆔 Event ID: <code>${escapeHtml(active.event_code)}</code>\n` +
          `📌 Status: 🟢 <b>ACTIVE</b>\n` +
          `⏱️ Remaining Time: <b>${rem.label}</b>\n` +
          `🕒 Expires At: ${escapeHtml(formatInTimezone(active.expires_at, active.timezone))}\n` +
          `🎯 Range: [ ${active.min_number} ──── ${active.max_number} ]\n` +
          `📊 Total Guesses: <b>${active.total_guesses}</b>\n` +
          `🕹️ Guess now: <code>/g &lt;number&gt;</code>`,
      });
      return { handled: true, failed: !sent.ok, reason: 'eventstatus_sent', command, replyMessageId: sent.ok ? sent.messageId : undefined };
    }

    // /eventinfo
    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId: message.message_id,
      parseMode: 'HTML',
      text:
        `📦 <b>SECRET NUMBER EVENT DETAILS</b>\n\n` +
        `🆔 Event ID: <code>${escapeHtml(active.event_code)}</code>\n` +
        `🏠 Group: <b>${escapeHtml(groupTitle)}</b>\n` +
        `💰 Prize Pool: <b>${Number(active.prize_coins).toLocaleString('en-US')} coins</b>\n` +
        `⚡ XP Reward: <b>+${active.xp_reward} XP</b>\n` +
        `🎯 Number Range: <b>[ ${active.min_number} ──── ${active.max_number} ]</b>\n` +
        `⏳ Time Limit: <b>${active.duration_minutes} minutes</b> (${rem.label} left)\n` +
        `🕒 Started: ${escapeHtml(formatInTimezone(active.started_at, active.timezone))}\n` +
        `🕒 Expires: ${escapeHtml(formatInTimezone(active.expires_at, active.timezone))}\n` +
        `👮 Launched By: <b>${escapeHtml(active.started_by_name)}</b>\n` +
        `📊 Guesses Submitted: <b>${active.total_guesses}</b>\n` +
        `🔁 Duplicate Guesses: <b>${active.allow_duplicate_guesses ? 'Allowed' : 'Blocked per user'}</b>\n\n` +
        `🕹️ Submit your guess with <code>/g &lt;number&gt;</code>!`,
    });
    return { handled: true, failed: !sent.ok, reason: 'eventinfo_sent', command, replyMessageId: sent.ok ? sent.messageId : undefined };
  }

  // /g <number> & /guess <number>
  const active = await getActiveEventForChat(chatIdStr);
  if (!active) {
    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId: message.message_id,
      parseMode: 'HTML',
      text:
        `📦 <b>No Active Secret Number Event</b>\n\n` +
        `There is no active event in this group right now.\n` +
        `Admins can start a new drop using <code>/startevent</code>.`,
    });
    return { handled: true, failed: !sent.ok, reason: 'guess_no_active_event', command, replyMessageId: sent.ok ? sent.messageId : undefined };
  }

  const rawGuess = (args[0] || '').trim();
  if (!rawGuess || !/^-?\d+$/.test(rawGuess)) {
    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId: message.message_id,
      parseMode: 'HTML',
      text:
        `⚠️ <b>Invalid Guess Format</b>\n\n` +
        `Please enter a valid whole number.\n` +
        `🎯 <b>Range:</b> [ ${active.min_number} ──── ${active.max_number} ]\n` +
        `🕹️ <b>Usage:</b> <code>/g ${Math.floor((active.min_number + active.max_number) / 2)}</code>`,
    });
    return { handled: true, failed: !sent.ok, reason: 'guess_invalid_integer', command, replyMessageId: sent.ok ? sent.messageId : undefined };
  }

  const guessNum = Number(rawGuess);
  if (!Number.isSafeInteger(guessNum) || guessNum < active.min_number || guessNum > active.max_number) {
    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId: message.message_id,
      parseMode: 'HTML',
      text:
        `⚠️ <b>Guess Out of Range</b>\n\n` +
        `Your guess <code>${escapeHtml(rawGuess)}</code> is outside the valid range.\n` +
        `🎯 <b>Allowed Range:</b> [ ${active.min_number} ──── ${active.max_number} ]\n` +
        `🕹️ Try again: <code>/g &lt;number&gt;</code>`,
    });
    return { handled: true, failed: !sent.ok, reason: 'guess_out_of_range', command, replyMessageId: sent.ok ? sent.messageId : undefined };
  }

  if (!from) {
    return { handled: true, failed: true, reason: 'guess_missing_sender', command };
  }

  const userIdStr = String(from.id);
  const displayName =
    [from.first_name, from.last_name].filter(Boolean).join(' ').trim() || from.username || `Player ${from.id}`;

  const pool = createPool();

  // Duplicate guess prevention (same user guessing same number in same event)
  if (!active.allow_duplicate_guesses) {
    const dupCheck = await pool.query<{ id: number }>(
      `SELECT id FROM secret_number_guesses
       WHERE event_id = $1 AND telegram_user_id = $2 AND guess_value = $3
       LIMIT 1`,
      [active.id, userIdStr, guessNum]
    );
    if (dupCheck.rows.length > 0) {
      const sent = await sendTelegramMessage({
        chatId,
        replyToMessageId: message.message_id,
        parseMode: 'HTML',
        text: `🔁 You already guessed <code>${guessNum}</code> in this event. Try a different number in [ ${active.min_number} ──── ${active.max_number} ]!`,
      });
      return { handled: true, failed: !sent.ok, reason: 'guess_duplicate_blocked', command, replyMessageId: sent.ok ? sent.messageId : undefined };
    }
  }

  const isCorrect = guessNum === active.secret_number;

  // Record the guess & bump counter
  await pool.query(
    `INSERT INTO secret_number_guesses
       (event_id, telegram_chat_id, telegram_user_id, username, first_name, guess_value, is_correct)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [active.id, chatIdStr, userIdStr, from.username || null, displayName, guessNum, isCorrect]
  );
  await pool.query(
    `UPDATE secret_number_events SET total_guesses = total_guesses + 1 WHERE id = $1`,
    [active.id]
  );

  if (!isCorrect) {
    const rem = formatRemainingTime(active.expires_at);
    const hint = guessNum < active.secret_number ? '📈 Higher' : '📉 Lower';
    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId: message.message_id,
      parseMode: 'HTML',
      text:
        `🎯 Guess <code>${guessNum}</code> accepted — not the secret number!\n` +
        `💡 Hint: <b>${hint}</b> • ⏳ ${rem.label} left`,
    });
    return { handled: true, failed: !sent.ok, reason: 'guess_accepted_wrong', command, replyMessageId: sent.ok ? sent.messageId : undefined };
  }

  // ATOMIC FIRST-WINNER CLAIM (race-condition safe: only ONE concurrent caller can win)
  const rewardTxKey = `secret_event_win_${active.id}`;
  const claimed = await pool.query<SecretNumberEventRow>(
    `UPDATE secret_number_events
     SET status = 'completed',
         winner_telegram_id = $2,
         winner_username = $3,
         winner_name = $4,
         reward_tx_key = $5,
         completed_at = NOW()
     WHERE id = $1 AND status = 'active' AND expires_at > NOW()
     RETURNING *`,
    [active.id, userIdStr, from.username || null, displayName, rewardTxKey]
  );

  if (claimed.rows.length === 0) {
    // Another player claimed the win milliseconds earlier or event just expired
    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId: message.message_id,
      parseMode: 'HTML',
      text: `⚡ So close! Another player already claimed the winning number moments before your guess.`,
    });
    return { handled: true, failed: !sent.ok, reason: 'guess_race_lost', command, replyMessageId: sent.ok ? sent.messageId : undefined };
  }

  const wonEvent = claimed.rows[0];

  // Transactional, idempotent coin + XP credit via existing economy engine
  await awardUserCoinsAndXp({
    user: {
      id: userIdStr,
      username: from.username || undefined,
      first_name: displayName,
    },
    coinsDelta: wonEvent.prize_coins,
    xpDelta: wonEvent.xp_reward,
    txType: 'secret_event_win',
    description: `Won Secret Number Event ${wonEvent.event_code} (number ${wonEvent.secret_number})`,
    txKey: rewardTxKey,
  });

  // Update group ranking/user stats XP record where applicable
  if (group?.id) {
    await pool
      .query(
        `UPDATE group_user_stats
         SET last_active_at = NOW()
         WHERE group_id = $1 AND telegram_user_id = $2`,
        [group.id, userIdStr]
      )
      .catch(() => {});
  }

  const winText = buildWinnerText({
    winnerName: displayName,
    winningNumber: wonEvent.secret_number,
    prizeCoins: wonEvent.prize_coins,
    xpReward: wonEvent.xp_reward,
    winnerTelegramId: userIdStr,
  });

  const delivery = await sendPhotoWithTextFallback({
    chatId,
    replyToMessageId: message.message_id,
    filename: `secret_event_winner_${wonEvent.event_code}.png`,
    caption: winText,
    fallbackText: winText,
    renderPng: () =>
      renderSecretEventCardPng({
        status: 'completed',
        groupTitle,
        prizeCoins: wonEvent.prize_coins,
        xpReward: wonEvent.xp_reward,
        minNumber: wonEvent.min_number,
        maxNumber: wonEvent.max_number,
        timeLabel: 'Completed',
        guessCount: wonEvent.total_guesses,
        winnerName: displayName,
        winningNumber: wonEvent.secret_number,
      }),
  });

  return {
    handled: true,
    failed: !delivery.ok,
    reason: 'secret_event_won',
    command,
    replyMessageId: delivery.messageId,
  };
}

export async function handleSecretEventCallbackQuery(
  callback: TelegramCallbackQuery
): Promise<{ handled: boolean; failed?: boolean; reason: string }> {
  const data = callback.data || '';
  if (!data.startsWith('snev:')) {
    return { handled: false, reason: 'not_secret_event_callback' };
  }

  const chatId = callback.message?.chat.id;
  if (!chatId) {
    await answerTelegramCallbackQuery(callback.id, 'Event card expired.', true);
    return { handled: true, reason: 'snev_missing_chat' };
  }

  const parts = data.split(':');
  const action = parts[1];

  if (action === 'status') {
    const active = await getActiveEventForChat(String(chatId));
    if (!active) {
      await answerTelegramCallbackQuery(callback.id, 'No active Secret Number event in this group.', true);
      return { handled: true, reason: 'snev_status_none' };
    }
    const rem = formatRemainingTime(active.expires_at);
    await answerTelegramCallbackQuery(
      callback.id,
      `⏳ ${rem.label} left | Range: [${active.min_number}-${active.max_number}] | Guesses: ${active.total_guesses}`,
      true
    );
    return { handled: true, reason: 'snev_status_shown' };
  }

  if (action === 'lb') {
    await ensureSecretEventTables();
    const pool = createPool();
    const res = await pool.query<{ winner_name: string; wins: number; total_coins: number }>(
      `SELECT MAX(winner_name) AS winner_name,
              COUNT(*)::int AS wins,
              COALESCE(SUM(prize_coins), 0)::int AS total_coins
       FROM secret_number_events
       WHERE telegram_chat_id = $1 AND status = 'completed' AND winner_telegram_id IS NOT NULL
       GROUP BY winner_telegram_id
       ORDER BY wins DESC, total_coins DESC
       LIMIT 5`,
      [String(chatId)]
    );
    if (res.rows.length === 0) {
      await answerTelegramCallbackQuery(callback.id, 'No event winners recorded in this group yet!', true);
      return { handled: true, reason: 'snev_lb_empty' };
    }
    const summary = res.rows
      .map((r, i) => `${i + 1}. ${r.winner_name} (${r.wins}W, ${r.total_coins}c)`)
      .join('\n');
    await answerTelegramCallbackQuery(callback.id, summary.slice(0, 195), true);
    return { handled: true, reason: 'snev_lb_shown' };
  }

  await answerTelegramCallbackQuery(callback.id, 'Unknown event action.', true);
  return { handled: true, reason: 'snev_unknown' };
}
