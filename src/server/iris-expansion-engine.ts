/**
 * KRISH GROUP RANKING PRO — IRIS-Style Command Expansion Engine
 *
 * Implements all missing Iris-style commands with real PostgreSQL persistence,
 * double-entry ledger coin integration, interactive Telegram callbacks, and sharp PNG/WebP rendering.
 * Also reports honestly when third-party media APIs (Tenor/Giphy/Genius) are unconfigured
 * or when Music playback was intentionally disabled.
 */

import crypto from 'crypto';
import { and, desc, eq, ilike, or, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  animeDuelStats,
  groupMembers,
  groups,
  moderationLogs,
  systemSettings,
  telegramUsers,
  tgPlayableGames,
  tgUserProfiles,
  videoItems,
} from '../db/schema.ts';
import { writeAuditLog } from '../db/users.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import { formatBotCard, formatDurationCompact } from './bot-reply-formatter.ts';
import {
  awardUserCoinsAndXp,
  ensureTgUserProfile,
} from './bot-ultimate-economy.ts';
import { isAuthorizedTelegramAdmin } from './broadcast.ts';
import type {
  BroadcastCommandMessage as TelegramMessage,
  TelegramCallbackQuery,
} from './broadcast-commands.ts';
import { handleCricketCommand } from './cricket-tournament.ts';
import { executeAtomicTransfer, executeAtomicWalletChange } from './economy-ledger-engine.ts';
import { isBotOwner } from './group-removal-system.ts';
import { handlePicWorkBotCommand } from './pic-work-bot.ts';
import { getOrCreateGroupSettings, updateGroupSettings } from './platform.ts';
import {
  answerTelegramCallbackQuery,
  deleteTelegramMessage,
  editTelegramMessageText,
  getTelegramChatAdministrators,
  getVerifiedBotInfo,
  isTelegramChatAdministrator,
  sendTelegramAnimation,
  sendTelegramMediaMessage,
  sendTelegramMessage,
  setTelegramChatPermissions,
} from './telegram.ts';

export const IRIS_EXPANSION_COMMAND_NAMES = new Set<string>([
  // Group config
  'offrules',
  // Economy & Duel
  'steal',
  'duelboard',
  'duelshop',
  // Rewards
  'task',
  // Word games & boards
  'chainboard',
  'grid',
  'gridboard',
  'carry',
  'carryboard',
  'guessboard',
  'trace',
  'traceboard',
  // Other games & boards
  'tps',
  'pair',
  'toss',
  'realms',
  'realm',
  'solar',
  'lunar',
  'court',
  'courtboard',
  'sets',
  'setsboard',
  'calco',
  'calcoboard',
  'uno',
  'boost',
  'slot',
  // Cricket & Quiz shortcuts/boards
  'cric',
  'quizboard',
  'triviaboard',
  // Utilities
  'drop',
  'switch',
  'focus',
  'panic',
  'coffee',
  // Privacy & Moderators
  'privacyon',
  'privacyoff',
  'policy',
  'terms',
  'addmod',
  'tmod',
  'mods',
  'modlist',
  'bond',
  // Media
  'stick',
  'ly',
  'lyrics',
  'gif',
  'clips',
  'memes',
  'song',
]);

// ============================================================
// POSTGRESQL JSON HELPERS (systemSettings)
// ============================================================

async function readSetting<T>(key: string, fallback: T): Promise<T> {
  const [row] = await db
    .select()
    .from(systemSettings)
    .where(eq(systemSettings.settingKey, key))
    .limit(1);
  if (!row || row.settingValue === undefined || row.settingValue === null) return fallback;
  return row.settingValue as T;
}

async function writeSetting(key: string, value: unknown): Promise<void> {
  if (value === null || value === undefined) {
    await db.delete(systemSettings).where(eq(systemSettings.settingKey, key));
    return;
  }
  const now = new Date();
  await db
    .insert(systemSettings)
    .values({ settingKey: key, settingValue: value, updatedAt: now })
    .onConflictDoUpdate({
      target: systemSettings.settingKey,
      set: { settingValue: value, updatedAt: now },
    });
}

// ============================================================
// CUSTOM GROUP MODERATORS STORE (/addmod, /tmod, /mods, /modlist)
// ============================================================

export interface GroupCustomModEntry {
  telegramUserId: string;
  firstName: string;
  username: string | null;
  grantedByTelegramId: string;
  grantedByName: string;
  grantedAt: string;
  expiresAt: string | null;
}

function customModsKey(chatId: string | number): string {
  return `group_custom_mods:${chatId}`;
}

export async function getGroupCustomModerators(
  chatId: string | number
): Promise<GroupCustomModEntry[]> {
  const raw = await readSetting<GroupCustomModEntry[]>(customModsKey(chatId), []);
  const now = Date.now();
  const active = raw.filter(
    (m) => !m.expiresAt || Date.parse(m.expiresAt) > now
  );
  if (active.length !== raw.length) {
    await writeSetting(customModsKey(chatId), active).catch(() => {});
  }
  return active;
}

export async function isActiveCustomGroupModerator(
  chatId: string | number,
  userId: number | string
): Promise<boolean> {
  const mods = await getGroupCustomModerators(chatId);
  return mods.some((m) => m.telegramUserId === String(userId));
}

async function upsertGroupCustomModerator(
  chatId: string | number,
  entry: GroupCustomModEntry
): Promise<GroupCustomModEntry[]> {
  const current = await getGroupCustomModerators(chatId);
  const filtered = current.filter((m) => m.telegramUserId !== entry.telegramUserId);
  const next = [entry, ...filtered];
  await writeSetting(customModsKey(chatId), next);
  return next;
}

async function removeGroupCustomModerator(
  chatId: string | number,
  userId: string
): Promise<{ removed: boolean; remaining: GroupCustomModEntry[] }> {
  const current = await getGroupCustomModerators(chatId);
  const remaining = current.filter((m) => m.telegramUserId !== userId);
  const removed = remaining.length !== current.length;
  if (removed) {
    await writeSetting(customModsKey(chatId), remaining);
  }
  return { removed, remaining };
}

function parseDurationToMs(token?: string): number | null {
  if (!token) return null;
  const m = token.trim().toLowerCase().match(/^(\d{1,4})(m|min|h|hr|d|day|w)s?$/);
  if (!m) return null;
  const val = Number(m[1]);
  if (!Number.isFinite(val) || val <= 0) return null;
  const unit = m[2];
  if (unit.startsWith('m')) return val * 60_000;
  if (unit.startsWith('h')) return val * 3_600_000;
  if (unit.startsWith('d')) return val * 86_400_000;
  if (unit === 'w') return val * 7 * 86_400_000;
  return null;
}

async function isGroupAdminOrOwner(params: {
  chatId: string | number;
  userId: number;
  username?: string;
  senderChatId?: number | string;
}): Promise<boolean> {
  if (
    params.userId === 1087968824 &&
    params.senderChatId !== undefined &&
    String(params.senderChatId) === String(params.chatId)
  ) {
    return true;
  }
  if (await isBotOwner(params.userId, params.username)) return true;
  const plat = await isAuthorizedTelegramAdmin(String(params.userId), params.username);
  if (plat.authorized) return true;
  const tgAdmin = await isTelegramChatAdministrator(params.chatId, params.userId);
  return tgAdmin.isAdmin;
}

async function resolveTargetFromMessage(params: {
  message: TelegramMessage;
  args: string[];
}): Promise<{ userId: string; firstName: string; username: string | null; restArgs: string[] } | null> {
  const replied = params.message.reply_to_message?.from;
  if (replied?.id) {
    return {
      userId: String(replied.id),
      firstName: replied.first_name || replied.username || `User ${replied.id}`,
      username: replied.username || null,
      restArgs: [...params.args],
    };
  }
  const tok = (params.args[0] || '').trim();
  if (!tok) return null;
  if (/^\d{4,20}$/.test(tok)) {
    const [prof] = await db
      .select()
      .from(tgUserProfiles)
      .where(eq(tgUserProfiles.telegramUserId, tok))
      .limit(1);
    return {
      userId: tok,
      firstName: prof?.firstName || `User ${tok}`,
      username: prof?.username || null,
      restArgs: params.args.slice(1),
    };
  }
  if (tok.startsWith('@') && tok.length > 2) {
    const clean = tok.slice(1).toLowerCase();
    const [prof] = await db
      .select()
      .from(tgUserProfiles)
      .where(sql`lower(${tgUserProfiles.username}) = ${clean}`)
      .limit(1);
    if (prof) {
      return {
        userId: prof.telegramUserId,
        firstName: prof.firstName || clean,
        username: prof.username || clean,
        restArgs: params.args.slice(1),
      };
    }
    const [tgUser] = await db
      .select()
      .from(telegramUsers)
      .where(sql`lower(${telegramUsers.username}) = ${clean}`)
      .limit(1);
    if (tgUser) {
      return {
        userId: tgUser.telegramUserId,
        firstName: tgUser.firstName || clean,
        username: tgUser.username || clean,
        restArgs: params.args.slice(1),
      };
    }
    const [member] = await db
      .select()
      .from(groupMembers)
      .where(sql`lower(${groupMembers.username}) = ${clean}`)
      .limit(1);
    if (member) {
      return {
        userId: member.telegramUserId,
        firstName: member.firstName || clean,
        username: member.username || clean,
        restArgs: params.args.slice(1),
      };
    }
  }
  return null;
}

// ============================================================
// PERSISTENT WORD & MINI-GAME SCOREBOARD STORE
// ============================================================

type IrisBoardName = 'chain' | 'grid' | 'carry' | 'guess' | 'trace' | 'court' | 'sets' | 'calco';

interface IrisBoardPlayerStats {
  userId: string;
  name: string;
  wins: number;
  points: number;
  updatedAt: string;
}

async function recordIrisBoardPoint(params: {
  board: IrisBoardName;
  userId: string;
  name: string;
  points: number;
  winDelta?: number;
}): Promise<void> {
  const key = `iris_board:${params.board}`;
  const map = await readSetting<Record<string, IrisBoardPlayerStats>>(key, {});
  const cur = map[params.userId] || {
    userId: params.userId,
    name: params.name,
    wins: 0,
    points: 0,
    updatedAt: new Date().toISOString(),
  };
  cur.name = params.name;
  cur.wins += params.winDelta ?? 1;
  cur.points += params.points;
  cur.updatedAt = new Date().toISOString();
  map[params.userId] = cur;
  await writeSetting(key, map);
}

async function getIrisBoardRows(board: IrisBoardName): Promise<IrisBoardPlayerStats[]> {
  const map = await readSetting<Record<string, IrisBoardPlayerStats>>(`iris_board:${board}`, {});
  return Object.values(map)
    .sort((a, b) => b.points - a.points || b.wins - a.wins)
    .slice(0, 15);
}

// ============================================================
// WORD GAME BANKS & ACTIVE SESSIONS (PostgreSQL)
// ============================================================

const GRID_WORDS = [
  { word: 'GALAXY', clue: 'Vast system of stars & planets' },
  { word: 'CIPHER', clue: 'Secret method of writing code' },
  { word: 'ORACLE', clue: 'Wise source of prophecies' },
  { word: 'MATRIX', clue: 'Grid of numbers or data' },
  { word: 'ZENITH', clue: 'Highest peak point in the sky' },
  { word: 'FALCON', clue: 'Fast hunting bird of prey' },
  { word: 'SUMMIT', clue: 'Topmost peak of a mountain' },
  { word: 'BEACON', clue: 'Guiding signal light' },
];

const TRACE_WORDS = [
  { word: 'LIGHTNING', hint: 'Electric sky flash during storms' },
  { word: 'LABYRINTH', hint: 'Complex twisting maze' },
  { word: 'ASTRONOMY', hint: 'Science of stars and space' },
  { word: 'CONSTELLATION', hint: 'Pattern of stars in the night sky' },
  { word: 'DIAMOND', hint: 'Hardest sparkling gemstone' },
  { word: 'PHOENIX', hint: 'Mythical bird reborn from ashes' },
  { word: 'QUANTUM', hint: 'Discrete packet of energy or physics' },
];

const CARRY_SEEDS = ['PLANET', 'ORANGE', 'CASTLE', 'FOREST', 'GARDEN', 'SILVER', 'DRAGON'];

function scrambleWord(word: string): string {
  const arr = word.split('');
  for (let i = arr.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  const joined = arr.join('');
  return joined === word ? word.split('').reverse().join('') : joined;
}

function buildLetterGridText(word: string): string {
  const letters = word.split('');
  const pool = 'AEIOURSTLNMDPCBG';
  while (letters.length < 16) {
    letters.push(pool[crypto.randomInt(0, pool.length)]);
  }
  for (let i = letters.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [letters[i], letters[j]] = [letters[j], letters[i]];
  }
  const rows: string[] = [];
  for (let r = 0; r < 4; r++) {
    rows.push(letters.slice(r * 4, r * 4 + 4).map((c) => `<code>[${c}]</code>`).join(' '));
  }
  return rows.join('\n');
}

interface ActiveWordChallenge {
  type: 'grid' | 'carry' | 'trace';
  chatId: string;
  answer: string;
  lastWord?: string;
  carryTail?: string;
  clue: string;
  gridDisplay?: string;
  revealedCount: number;
  chainLength: number;
  usedWords: string[];
  startedBy: string;
  updatedAt: string;
}

export async function handleIncomingIrisWordMessage(msg: TelegramMessage): Promise<boolean> {
  const chatId = String(msg.chat.id);
  const text = (msg.text || '').trim().toUpperCase();
  if (!text || text.startsWith('/') || !msg.from) return false;
  if (!/^[A-Z]{3,24}$/.test(text)) return false;

  const session = await readSetting<ActiveWordChallenge | null>(
    `iris_word_session:${chatId}`,
    null
  );
  if (!session) return false;

  // Expire stale challenges older than 20 minutes
  if (Date.now() - Date.parse(session.updatedAt) > 20 * 60_000) {
    return false;
  }

  const uid = String(msg.from.id);
  const name = msg.from.first_name || msg.from.username || 'Player';

  if (session.type === 'grid' || session.type === 'trace') {
    if (text !== session.answer) return false;
    await writeSetting(`iris_word_session:${chatId}`, null);
    const rewardCoins = session.type === 'trace' ? 140 : 120;
    const rewardXp = 30;
    await awardUserCoinsAndXp({
      user: msg.from,
      coinsDelta: rewardCoins,
      xpDelta: rewardXp,
      txType: `iris_${session.type}`,
      description: `Solved /${session.type} puzzle (${session.answer})`,
    });
    await recordIrisBoardPoint({
      board: session.type,
      userId: uid,
      name,
      points: 10,
      winDelta: 1,
    });
    await sendTelegramMessage({
      chatId,
      replyToMessageId: msg.message_id,
      parseMode: 'HTML',
      text:
        `🎉 <b>${escapeHtml(name)}</b> solved the <b>/${session.type}</b> word <code>${session.answer}</code>!\n` +
        `• Reward: <b>+${rewardCoins} Coins</b> &amp; <b>+${rewardXp} XP</b>`,
    });
    return true;
  }

  if (session.type === 'carry') {
    const tail = (session.carryTail || '').toUpperCase();
    if (!tail || !text.startsWith(tail) || text.length < 4 || session.usedWords.includes(text)) {
      return false;
    }
    const nextTail = text.slice(-2);
    session.lastWord = text;
    session.carryTail = nextTail;
    session.chainLength += 1;
    session.usedWords = [...session.usedWords.slice(-30), text];
    session.updatedAt = new Date().toISOString();
    await writeSetting(`iris_word_session:${chatId}`, session);

    await awardUserCoinsAndXp({
      user: msg.from,
      coinsDelta: 65,
      xpDelta: 18,
      txType: 'iris_carry',
      description: `Word-Carry step (${text})`,
    });
    await recordIrisBoardPoint({
      board: 'carry',
      userId: uid,
      name,
      points: text.length,
      winDelta: 1,
    });
    await sendTelegramMessage({
      chatId,
      replyToMessageId: msg.message_id,
      parseMode: 'HTML',
      text:
        `🔗 <b>${escapeHtml(name)}</b> carried <code>${text}</code>! (Chain #${session.chainLength})\n` +
        `• Next required prefix: <code>${nextTail}___</code>\n` +
        `• Earned <b>+65 Coins</b> &amp; <b>+${text.length} Carry pts</b>`,
    });
    return true;
  }

  return false;
}

// ============================================================
// DUEL SHOP CATALOG
// ============================================================

const DUEL_SHOP_ITEMS = [
  { id: 'duel_charm', name: '⚔️ Crimson Edge Charm', cost: 250, bonus: '+10% Steal / Duel edge' },
  { id: 'duel_shield', name: '🛡️ Aegis Steal Shield (24h)', cost: 400, bonus: 'Blocks incoming /steal attempts for 24h' },
  { id: 'duel_luck', name: '🍀 Lucky Dice Relic', cost: 300, bonus: '+15% Slot & Toss bonus vibe' },
] as const;

// ============================================================
// MAIN COMMAND DISPATCHER
// ============================================================

export async function handleIrisExpansionCommand(params: {
  updateId: number;
  command: string;
  rawArgsText: string;
  args: string[];
  message: TelegramMessage;
  ensureGroupRegistered: (chatId: string) => Promise<typeof groups.$inferSelect | null>;
}): Promise<{ handled: boolean; failed?: boolean; reason: string; command: string; replyMessageId?: number }> {
  const cmd = params.command.toLowerCase();
  const chat = params.message.chat;
  const from = params.message.from;
  const isGroup = chat.type === 'group' || chat.type === 'supergroup';
  const replyToId = isGroup ? params.message.message_id : undefined;
  const chatIdStr = String(chat.id);

  if (!from) {
    return { handled: false, command: cmd, reason: 'missing_sender' };
  }

  const userIdStr = String(from.id);
  const displayName = from.first_name || from.username || `User ${userIdStr}`;

  const sendCard = async (text: string, replyMarkup?: Record<string, unknown>, reason = `iris:${cmd}`) => {
    const sent = await sendTelegramMessage({
      chatId: chat.id,
      replyToMessageId: replyToId,
      parseMode: 'HTML',
      text,
      replyMarkup,
    });
    return { handled: sent.ok || true, failed: false, command: cmd, reason };
  };

  try {
    // 1. /offrules (Admin Group Config)
    if (cmd === 'offrules') {
      if (!isGroup) {
        return sendCard('⚠️ <code>/offrules</code> only works inside Telegram groups.');
      }
      const isAdmin = await isGroupAdminOrOwner({
        chatId: chat.id,
        userId: from.id,
        username: from.username,
        senderChatId: params.message.sender_chat?.id,
      });
      if (!isAdmin) {
        return sendCard('🚫 Only Group Administrators can disable group rules via <code>/offrules</code>.');
      }
      const grp = await params.ensureGroupRegistered(chatIdStr);
      if (!grp) return sendCard('⚠️ Group not registered yet.');
      const cur = await getOrCreateGroupSettings(grp.id);
      const nextLocks = {
        ...((cur.locks && typeof cur.locks === 'object' ? cur.locks : {}) as Record<string, boolean>),
        rulesDisabled: true,
      };
      await updateGroupSettings(grp.id, { rulesText: '', locks: nextLocks });
      return sendCard(
        formatBotCard({
          theme: 'settings',
          title: '📜 Group Rules Disabled',
          statusBadge: 'RULES OFF',
          lines: [
            `Group rules display has been cleared and turned <b>OFF</b> for <b>${escapeHtml(grp.title)}</b>.`,
            'Use <code>/setrules &lt;text&gt;</code> anytime to configure and re-enable rules.',
          ],
        })
      );
    }

    // 2. /steal (Atomic wallet steal with shield & cooldown)
    if (cmd === 'steal') {
      if (!isGroup) {
        return sendCard('⚠️ <code>/steal</code> works inside Telegram groups — reply to another member!');
      }
      const target = await resolveTargetFromMessage({ message: params.message, args: params.args });
      if (!target) {
        return sendCard('⚠️ <b>Usage:</b> Reply to a member or pass <code>/steal @username</code>.');
      }
      if (target.userId === userIdStr) {
        return sendCard('⚠️ You cannot steal coins from yourself!');
      }

      const [thiefInv, targetShieldUntil, targetPrivacy, cooldownIso] = await Promise.all([
        readSetting<Record<string, number>>(`iris_duel_inv:${userIdStr}`, {}),
        readSetting<number>(`iris_shield_until:${target.userId}`, 0),
        readSetting<boolean>(`iris_privacy:${target.userId}`, false),
        readSetting<number>(`iris_steal_cd:${userIdStr}`, 0),
      ]);

      if (targetPrivacy) {
        return sendCard('🔒 This user has Privacy Protection enabled and cannot be targeted by <code>/steal</code>.');
      }
      if (Date.now() < targetShieldUntil) {
        const minsLeft = Math.ceil((targetShieldUntil - Date.now()) / 60_000);
        return sendCard(`🛡️ <b>${escapeHtml(target.firstName)}</b> is protected by an active Shield (<code>${minsLeft}m</code> remaining)!`);
      }
      if (Date.now() - cooldownIso < 10 * 60_000) {
        const secs = Math.ceil((10 * 60_000 - (Date.now() - cooldownIso)) / 1000);
        return sendCard(`⏳ Cool down! Wait <b>${secs}s</b> before attempting another <code>/steal</code>.`);
      }

      const [thiefProf, targetProf] = await Promise.all([
        ensureTgUserProfile(from),
        ensureTgUserProfile({ id: target.userId, first_name: target.firstName, username: target.username || undefined }),
      ]);

      if (targetProf.coins < 100) {
        return sendCard(`💨 <b>${escapeHtml(target.firstName)}</b> has fewer than 100 Coins — nothing worth stealing!`);
      }

      await writeSetting(`iris_steal_cd:${userIdStr}`, Date.now());
      const hasCharm = (thiefInv.duel_charm || 0) > 0;
      const winThreshold = hasCharm ? 48 : 40; // 40% (48% with charm) success
      const roll = crypto.randomInt(0, 100);

      if (roll < winThreshold) {
        const stealAmt = Math.min(350, Math.max(40, Math.floor(targetProf.coins * 0.08)));
        const txRes = await executeAtomicTransfer({
          sender: { id: target.userId, first_name: target.firstName },
          recipient: from,
          amount: stealAmt,
          baseTxKey: `iris_steal_${userIdStr}_${target.userId}_${Date.now()}`,
          senderTxType: 'Spend',
          recipientTxType: 'Earn',
          senderDescription: `Stolen by ${displayName}`,
          recipientDescription: `Stole coins from ${target.firstName}`,
          command: 'steal',
        });
        if (!txRes.ok) {
          return sendCard(`⚠️ Steal failed: ${escapeHtml(txRes.errorMessage || 'Transfer unavailable')}`);
        }
        return sendCard(
          `🥷 <b>Successful Heist!</b>\n` +
            `• Thief: <b>${escapeHtml(displayName)}</b> stole <b>+${stealAmt} Coins</b> from <b>${escapeHtml(target.firstName)}</b>!\n` +
            `• Your Balance: <code>${txRes.recipient.newBalance.toLocaleString()}</code> Coins`
        );
      } else {
        const fine = Math.min(thiefProf.coins, 80);
        if (fine > 0) {
          await executeAtomicWalletChange({
            user: from,
            coinsDelta: -fine,
            xpDelta: 5,
            txType: 'StealFine',
            description: `Caught attempting /steal on ${target.firstName}`,
            command: 'steal',
          });
        }
        return sendCard(
          `🚨 <b>Busted!</b>\n` +
            `<b>${escapeHtml(target.firstName)}</b> caught you red-handed! You paid a fine of <b>${fine} Coins</b>.`
        );
      }
    }

    // 3. /duelboard & /duelshop
    if (cmd === 'duelboard') {
      const leaders = await db
        .select()
        .from(animeDuelStats)
        .orderBy(desc(animeDuelStats.wins), desc(animeDuelStats.totalWon))
        .limit(15);

      const lines =
        leaders.length === 0
          ? ['<i>No duels completed yet! Challenge someone in a group with <code>/duel</code>.</i>']
          : leaders.map(
              (r, i) =>
                `${i === 0 ? '👑' : `<b>#${i + 1}</b>`} <b>${escapeHtml(r.displayName)}</b> — <b>${r.wins}W/${r.losses}L</b> (+${Number(r.totalWon || 0).toLocaleString()} Coins won)`
            );
      return sendCard(
        formatBotCard({
          theme: 'ranking',
          title: '⚔️ Global Duel Leaderboard',
          statusBadge: 'LIVE STATS',
          lines,
        })
      );
    }

    if (cmd === 'duelshop') {
      const [prof, inv, shieldUntil] = await Promise.all([
        ensureTgUserProfile(from),
        readSetting<Record<string, number>>(`iris_duel_inv:${userIdStr}`, {}),
        readSetting<number>(`iris_shield_until:${userIdStr}`, 0),
      ]);
      const shieldActive = Date.now() < shieldUntil;
      return sendCard(
        formatBotCard({
          theme: 'stars',
          title: '🛒 Duel & Steal Armory Shop',
          statusBadge: `${prof.coins.toLocaleString()} COINS`,
          lines: [
            ...DUEL_SHOP_ITEMS.map(
              (it) =>
                `• <b>${it.name}</b> — <code>${it.cost} Coins</code> (Owned: <b>${inv[it.id] || 0}</b>)\n  <i>${it.bonus}</i>`
            ),
            '',
            `🛡️ <b>Active Steal Shield:</b> ${shieldActive ? `Active (${Math.ceil((shieldUntil - Date.now()) / 60_000)}m left)` : 'Inactive'}`,
          ],
        }),
        {
          inline_keyboard: DUEL_SHOP_ITEMS.map((it) => [
            { text: `Buy ${it.name} (${it.cost})`, callback_data: `iris:shop:${it.id}` },
          ]),
        }
      );
    }

    // 4. /task (Daily & Weekly verifiable tasks)
    if (cmd === 'task') {
      const todayKey = new Date().toISOString().slice(0, 10);
      const claimedMap = await readSetting<Record<string, boolean>>(`iris_tasks:${todayKey}:${userIdStr}`, {});
      const [prof] = await db
        .select()
        .from(tgUserProfiles)
        .where(eq(tgUserProfiles.telegramUserId, userIdStr))
        .limit(1);
      const p = prof || (await ensureTgUserProfile(from));
      const [msgTodayRow] = await db
        .select({ cnt: sql<number>`count(*)::int` })
        .from(tgPlayableGames)
        .where(eq(tgPlayableGames.ownerTelegramId, userIdStr));

      const tasks = [
        {
          id: 'daily_checkin',
          label: '📅 Daily Bot Check-In',
          done: true,
          coins: 100,
          xp: 25,
        },
        {
          id: 'streak_3',
          label: '🔥 Reach 2+ Streak or Claimed Daily Bonus',
          done: Number(p.streakDays || 0) >= 1,
          coins: 120,
          xp: 30,
        },
        {
          id: 'play_game',
          label: '🎮 Start or Play at least 1 Bot Game',
          done: Number(msgTodayRow?.cnt || 0) >= 1,
          coins: 150,
          xp: 40,
        },
      ];

      const claimableCount = tasks.filter((t) => t.done && !claimedMap[t.id]).length;
      const lines = tasks.map((t) => {
        const status = claimedMap[t.id] ? '✅ Claimed' : t.done ? '🎁 Ready to Claim' : '⏳ In Progress';
        return `• <b>${t.label}</b>\n  Status: <b>${status}</b> · Reward: <code>+${t.coins} Coins / +${t.xp} XP</code>`;
      });

      return sendCard(
        formatBotCard({
          theme: 'stars',
          title: '📋 Daily Missions & Task Center',
          statusBadge: `${todayKey}`,
          lines,
        }),
        claimableCount > 0
          ? {
              inline_keyboard: [
                [{ text: `🎁 Claim ${claimableCount} Ready Task(s)`, callback_data: `iris:task:claim:${userIdStr}` }],
              ],
            }
          : undefined
      );
    }

    // 5. WORD GAMES & BOARDS (/chainboard, /grid, /gridboard, /carry, /carryboard, /guessboard, /trace, /traceboard)
    if (
      cmd === 'chainboard' ||
      cmd === 'gridboard' ||
      cmd === 'carryboard' ||
      cmd === 'guessboard' ||
      cmd === 'traceboard' ||
      cmd === 'courtboard' ||
      cmd === 'setsboard' ||
      cmd === 'calcoboard'
    ) {
      const boardKey = cmd.replace('board', '') as IrisBoardName;
      const rows = await getIrisBoardRows(boardKey);
      const titles: Record<IrisBoardName, string> = {
        chain: '⛓️ Word Chain Leaderboard',
        grid: '🟦 Word Grid Leaderboard',
        carry: '🔤 Word Carry Leaderboard',
        guess: '🔢 Guess Number Leaderboard',
        trace: '🧭 Word Trace Leaderboard',
        court: '⚖️ Group Court Verdict Leaderboard',
        sets: '🃏 Symbol Sets Leaderboard',
        calco: '🧮 Calco Math Speed Leaderboard',
      };
      const lines =
        rows.length === 0
          ? [`<i>No scores recorded yet. Play <code>/${boardKey}</code> to claim #1!</i>`]
          : rows.map(
              (r, i) =>
                `${i === 0 ? '👑' : `<b>#${i + 1}</b>`} <b>${escapeHtml(r.name)}</b> — <b>${r.points}</b> pts (${r.wins} wins)`
            );
      return sendCard(
        formatBotCard({
          theme: 'games',
          title: titles[boardKey],
          statusBadge: 'PERSISTENT DB',
          lines,
        })
      );
    }

    if (cmd === 'grid') {
      const pick = GRID_WORDS[crypto.randomInt(0, GRID_WORDS.length)];
      const gridText = buildLetterGridText(pick.word);
      const challenge: ActiveWordChallenge = {
        type: 'grid',
        chatId: chatIdStr,
        answer: pick.word,
        clue: pick.clue,
        gridDisplay: gridText,
        revealedCount: 1,
        chainLength: 0,
        usedWords: [],
        startedBy: userIdStr,
        updatedAt: new Date().toISOString(),
      };
      await writeSetting(`iris_word_session:${chatIdStr}`, challenge);
      return sendCard(
        formatBotCard({
          theme: 'games',
          title: '🟦 Word Grid Hunt',
          statusBadge: `${pick.word.length} LETTERS`,
          lines: [
            gridText,
            '',
            `💡 <b>Clue:</b> ${escapeHtml(pick.clue)}`,
            'Type the hidden <b>6-letter word</b> in chat to win <b>+120 Coins &amp; +30 XP</b>!',
          ],
        }),
        {
          inline_keyboard: [
            [
              { text: '💡 Reveal Letter Hint', callback_data: `iris:wg:hint:${chatIdStr}` },
              { text: '🏳️ Reveal Answer', callback_data: `iris:wg:reveal:${chatIdStr}` },
            ],
          ],
        }
      );
    }

    if (cmd === 'trace') {
      const pick = TRACE_WORDS[crypto.randomInt(0, TRACE_WORDS.length)];
      const scrambled = scrambleWord(pick.word);
      const challenge: ActiveWordChallenge = {
        type: 'trace',
        chatId: chatIdStr,
        answer: pick.word,
        clue: pick.hint,
        revealedCount: 1,
        chainLength: 0,
        usedWords: [],
        startedBy: userIdStr,
        updatedAt: new Date().toISOString(),
      };
      await writeSetting(`iris_word_session:${chatIdStr}`, challenge);
      return sendCard(
        formatBotCard({
          theme: 'games',
          title: '🧭 Word Trace Puzzle',
          statusBadge: `${pick.word.length} LETTERS`,
          lines: [
            `🔀 <b>Traced Letters:</b> <code>${scrambled.split('').join(' ')}</code>`,
            `💡 <b>Clue:</b> ${escapeHtml(pick.hint)}`,
            `✨ <b>Starts With:</b> <code>${pick.word[0]}</code>`,
            '',
            'Reply with the full word in chat to win <b>+140 Coins &amp; +30 XP</b>!',
          ],
        }),
        {
          inline_keyboard: [
            [
              { text: '💡 Reveal Next Letter', callback_data: `iris:wg:hint:${chatIdStr}` },
              { text: '🏳️ Reveal Answer', callback_data: `iris:wg:reveal:${chatIdStr}` },
            ],
          ],
        }
      );
    }

    if (cmd === 'carry') {
      const seed = CARRY_SEEDS[crypto.randomInt(0, CARRY_SEEDS.length)];
      const tail = seed.slice(-2);
      const challenge: ActiveWordChallenge = {
        type: 'carry',
        chatId: chatIdStr,
        answer: seed,
        lastWord: seed,
        carryTail: tail,
        clue: 'Start your word with the last 2 letters!',
        revealedCount: 0,
        chainLength: 1,
        usedWords: [seed],
        startedBy: userIdStr,
        updatedAt: new Date().toISOString(),
      };
      await writeSetting(`iris_word_session:${chatIdStr}`, challenge);
      return sendCard(
        formatBotCard({
          theme: 'games',
          title: '🔗 Word Carry Chain',
          statusBadge: 'LIVE CHAIN',
          lines: [
            `🌱 <b>Seed Word:</b> <code>${seed}</code>`,
            `🔤 <b>Carry Prefix:</b> Next word must start with <code>${tail}___</code> (min 4 letters)`,
            '',
            'Send any matching English word in chat — each valid link earns <b>+65 Coins</b>!',
          ],
        }),
        {
          inline_keyboard: [[{ text: '🏁 End Chain', callback_data: `iris:wg:reveal:${chatIdStr}` }]],
        }
      );
    }

    // 6. OTHER GAMES (/tps, /pair, /toss, /realms, /realm, /solar, /lunar, /court, /sets, /calco, /uno, /boost, /slot)
    if (cmd === 'tps') {
      const phrases = [
        'galaxy knight rides fast',
        'krish bot shines bright',
        'stellar quantum echo pulse',
        'emerald dragon flies high',
      ];
      const existing = await readSetting<{ phrase: string; startedAt: number } | null>(
        `iris_tps:${chatIdStr}:${userIdStr}`,
        null
      );
      if (existing && params.rawArgsText.trim().length > 0 && Date.now() - existing.startedAt < 60_000) {
        const attempt = params.rawArgsText.trim().toLowerCase();
        const elapsedSec = Math.max(0.6, (Date.now() - existing.startedAt) / 1000);
        await writeSetting(`iris_tps:${chatIdStr}:${userIdStr}`, null);
        if (attempt === existing.phrase) {
          const wpm = Math.round((existing.phrase.split(' ').length / elapsedSec) * 60);
          const reward = Math.min(250, 80 + wpm);
          await awardUserCoinsAndXp({
            user: from,
            coinsDelta: reward,
            xpDelta: 25,
            txType: 'iris_tps',
            description: `TPS speed challenge (${wpm} WPM)`,
          });
          return sendCard(
            `⚡ <b>TPS Challenge Completed!</b>\n` +
              `• Time: <code>${elapsedSec.toFixed(2)}s</code> · Speed: <b>${wpm} WPM</b>\n` +
              `• Reward: <b>+${reward} Coins</b> &amp; <b>+25 XP</b>`
          );
        }
        return sendCard(
          `❌ Phrase mismatch!\nExpected: <code>${escapeHtml(existing.phrase)}</code>\nRun <code>/tps</code> to start a fresh round.`
        );
      }

      const phrase = phrases[crypto.randomInt(0, phrases.length)];
      await writeSetting(`iris_tps:${chatIdStr}:${userIdStr}`, { phrase, startedAt: Date.now() });
      return sendCard(
        formatBotCard({
          theme: 'games',
          title: '⚡ Typing Speed Test (/tps)',
          statusBadge: 'TIMER STARTED',
          lines: [
            'Type this exact command &amp; phrase as fast as possible:',
            `<code>/tps ${phrase}</code>`,
          ],
        })
      );
    }

    if (cmd === 'pair') {
      if (!isGroup && params.args.length < 2) {
        return sendCard('💞 Run <code>/pair</code> inside a group or pass two names: <code>/pair @alice @bob</code>.');
      }
      let name1 = params.args[0] || '';
      let name2 = params.args[1] || '';
      if (!name1 || !name2) {
        const grp = await params.ensureGroupRegistered(chatIdStr).catch(() => null);
        const members = grp
          ? await db
              .select({ firstName: groupMembers.firstName, username: groupMembers.username })
              .from(groupMembers)
              .where(eq(groupMembers.groupId, grp.id))
              .limit(40)
          : [];
        if (members.length >= 2) {
          const idx1 = crypto.randomInt(0, members.length);
          let idx2 = crypto.randomInt(0, members.length);
          if (idx2 === idx1) idx2 = (idx1 + 1) % members.length;
          name1 = members[idx1].firstName || members[idx1].username || 'Member A';
          name2 = members[idx2].firstName || members[idx2].username || 'Member B';
        } else {
          name1 = displayName;
          name2 = 'Mystery Star';
        }
      }
      const compat = crypto.randomInt(35, 101);
      const heartBar = '❤️'.repeat(Math.round(compat / 20)) + '🤍'.repeat(5 - Math.round(compat / 20));
      return sendCard(
        formatBotCard({
          theme: 'group',
          title: '💞 Group Chemistry Match',
          statusBadge: `${compat}% MATCH`,
          lines: [
            `✨ <b>${escapeHtml(name1)}</b> + <b>${escapeHtml(name2)}</b>`,
            `${heartBar} (<b>${compat}%</b>)`,
          ],
        })
      );
    }

    if (cmd === 'toss') {
      const side = (params.args[0] || '').toLowerCase();
      const bet = Math.max(0, Math.min(2000, Number(params.args[1] || '0') || 0));
      const outcome = crypto.randomInt(0, 2) === 0 ? 'heads' : 'tails';
      if ((side === 'heads' || side === 'tails') && bet > 0) {
        const won = side === outcome;
        const delta = won ? bet : -bet;
        const res = await executeAtomicWalletChange({
          user: from,
          coinsDelta: delta,
          xpDelta: won ? 15 : 5,
          txType: 'iris_toss',
          description: `Coin toss (${side} vs ${outcome})`,
          command: 'toss',
        });
        if (!res.ok) {
          return sendCard(`⚠️ Unable to place bet: ${escapeHtml(res.errorMessage || 'Insufficient balance')}`);
        }
        return sendCard(
          `🪙 <b>Coin Toss Result: ${outcome.toUpperCase()}!</b>\n` +
            `${won ? `🎉 You won <b>+${bet} Coins</b>!` : `💨 You lost <b>-${bet} Coins</b>.`}\n` +
            `• Balance: <code>${res.newBalance.toLocaleString()}</code> Coins`
        );
      }
      return sendCard(
        `🪙 <b>Coin Flip:</b> Landed on <b>${outcome.toUpperCase()}</b>!\n` +
          `<i>Tip: Bet coins with <code>/toss heads 100</code> or <code>/toss tails 100</code>.</i>`
      );
    }

    if (cmd === 'realms' || cmd === 'realm') {
      const REALMS = [
        { id: 'asteria', name: '🌸 Asteria Sky Citadel', bonus: '+25 XP Explore Bonus' },
        { id: 'solara', name: '☀️ Solara Sun Spire', bonus: '+110 Coins Solar Loot' },
        { id: 'nyxhollow', name: '🌙 Nyxhollow Star Keep', bonus: '+100 Coins + 20 XP' },
        { id: 'valkor', name: '⚔️ Valkor Iron Bastion', bonus: '+130 Coins Raid Loot' },
      ];
      const state = await readSetting<{ realmId: string; rank: number; lastExploreAt: number } | null>(
        `iris_realm:${userIdStr}`,
        null
      );
      if (cmd === 'realms' || !state) {
        return sendCard(
          formatBotCard({
            theme: 'games',
            title: '🗺️ KRISH Realms Dominion',
            statusBadge: state ? `REALM: ${state.realmId.toUpperCase()}` : 'CHOOSE REALM',
            lines: [
              ...(state ? [`• <b>Your Realm:</b> ${state.realmId.toUpperCase()} (Tier ${state.rank})`, ''] : []),
              ...REALMS.map((r) => `• <b>${r.name}</b> — <i>${r.bonus}</i>`),
              '',
              'Tap a realm below to pledge &amp; explore!',
            ],
          }),
          {
            inline_keyboard: [
              REALMS.slice(0, 2).map((r) => ({ text: r.name.split(' ')[1], callback_data: `iris:realm:join:${r.id}` })),
              REALMS.slice(2, 4).map((r) => ({ text: r.name.split(' ')[1], callback_data: `iris:realm:join:${r.id}` })),
              [{ text: '🧭 Explore Realm Now', callback_data: `iris:realm:explore:${userIdStr}` }],
            ],
          }
        );
      }

      const cooldownMs = 30 * 60_000;
      if (Date.now() - state.lastExploreAt < cooldownMs) {
        const mins = Math.ceil((cooldownMs - (Date.now() - state.lastExploreAt)) / 60_000);
        return sendCard(
          `🗺️ <b>${escapeHtml(displayName)}'s Realm: ${state.realmId.toUpperCase()} (Tier ${state.rank})</b>\n` +
            `⏳ Next expedition ready in <b>${mins}m</b>.`
        );
      }
      state.lastExploreAt = Date.now();
      state.rank += 1;
      await writeSetting(`iris_realm:${userIdStr}`, state);
      const coins = 95 + Math.min(120, state.rank * 5);
      await awardUserCoinsAndXp({
        user: from,
        coinsDelta: coins,
        xpDelta: 30,
        txType: 'iris_realm_explore',
        description: `Explored realm ${state.realmId} (Tier ${state.rank})`,
      });
      return sendCard(
        `🗺️ <b>Realm Expedition Complete!</b>\n` +
          `• Realm: <b>${state.realmId.toUpperCase()}</b> (Now Tier <b>${state.rank}</b>)\n` +
          `• Spoils: <b>+${coins} Coins</b> &amp; <b>+30 XP</b>`
      );
    }

    if (cmd === 'solar' || cmd === 'lunar') {
      const today = new Date().toISOString().slice(0, 10);
      const claimKey = `iris_${cmd}:${today}:${userIdStr}`;
      const already = await readSetting<boolean>(claimKey, false);
      if (already) {
        return sendCard(
          `${cmd === 'solar' ? '☀️' : '🌙'} You have already claimed today's <b>${cmd.toUpperCase()}</b> alignment blessing (<code>${today}</code>). Return tomorrow UTC!`
        );
      }
      await writeSetting(claimKey, true);
      const coins = cmd === 'solar' ? 160 : 180;
      const xp = cmd === 'solar' ? 45 : 40;
      await awardUserCoinsAndXp({
        user: from,
        coinsDelta: coins,
        xpDelta: xp,
        txKey: `iris_${cmd}_${today}_${userIdStr}`,
        txType: `iris_${cmd}`,
        description: `Daily ${cmd} blessing`,
      });
      return sendCard(
        formatBotCard({
          theme: 'stars',
          title: `${cmd === 'solar' ? '☀️ Solar Zenith Blessing' : '🌙 Lunar Eclipse Blessing'}`,
          statusBadge: 'CLAIMED ✅',
          lines: [
            `<b>Blessing:</b> +${coins} Coins &amp; +${xp} XP added to your ledger!`,
            `<b>Alignment Date:</b> <code>${today}</code>`,
          ],
        })
      );
    }

    if (cmd === 'court') {
      if (!isGroup) return sendCard('⚖️ Open courtroom trials inside a Telegram group with <code>/court @user charge</code>.');
      const target = await resolveTargetFromMessage({ message: params.message, args: params.args });
      if (!target) {
        return sendCard('⚖️ <b>Usage:</b> Reply to a member or use <code>/court @user for stealing cookies</code>.');
      }
      const charge = target.restArgs.join(' ').trim() || 'Being suspiciously awesome';
      const caseId = crypto.randomBytes(3).toString('hex');
      await writeSetting(`iris_court:${caseId}`, {
        caseId,
        chatId: chatIdStr,
        accusedId: target.userId,
        accusedName: target.firstName,
        prosecutorId: userIdStr,
        charge,
        guilty: [],
        innocent: [],
        closed: false,
      });
      return sendCard(
        formatBotCard({
          theme: 'group',
          title: '⚖️ Group Courtroom Trial',
          statusBadge: `CASE #${caseId}`,
          lines: [
            `<b>Defendant:</b> ${escapeHtml(target.firstName)}`,
            `<b>Prosecutor:</b> ${escapeHtml(displayName)}`,
            `<b>Charge:</b> <i>${escapeHtml(charge)}</i>`,
            '',
            'Jury, cast your votes below!',
          ],
        }),
        {
          inline_keyboard: [
            [
              { text: '⚖️ Guilty (0)', callback_data: `iris:court:g:${caseId}` },
              { text: '🕊️ Innocent (0)', callback_data: `iris:court:i:${caseId}` },
            ],
            [{ text: '🔨 Deliver Verdict', callback_data: `iris:court:end:${caseId}` }],
          ],
        }
      );
    }

    if (cmd === 'sets') {
      const shapes = ['🔴', '🟦', '🔺', '⭐'];
      const targetIdx = crypto.randomInt(0, shapes.length);
      const targetSymbol = shapes[targetIdx];
      const decoys = shapes.filter((_, idx) => idx !== targetIdx);
      const grid = [targetSymbol, targetSymbol, targetSymbol, decoys[0], decoys[1], decoys[2]];
      for (let i = grid.length - 1; i > 0; i--) {
        const j = crypto.randomInt(0, i + 1);
        [grid[i], grid[j]] = [grid[j], grid[i]];
      }
      const matchId = crypto.randomBytes(3).toString('hex');
      await writeSetting(`iris_sets:${matchId}`, {
        matchId,
        ownerId: userIdStr,
        targetSymbol,
        grid,
        picked: [],
        solved: false,
      });
      return sendCard(
        formatBotCard({
          theme: 'games',
          title: '🃏 Symbol Sets Match',
          statusBadge: 'FIND 3x',
          lines: [
            `Tap all <b>3</b> matching tiles for <b>${targetSymbol}</b> to complete the set!`,
          ],
        }),
        {
          inline_keyboard: [
            grid.slice(0, 3).map((sym, i) => ({ text: sym, callback_data: `iris:sets:pick:${matchId}:${i}` })),
            grid.slice(3, 6).map((sym, i) => ({ text: sym, callback_data: `iris:sets:pick:${matchId}:${i + 3}` })),
          ],
        }
      );
    }

    if (cmd === 'calco') {
      const a = crypto.randomInt(12, 65);
      const b = crypto.randomInt(6, 35);
      const opRoll = crypto.randomInt(0, 3);
      const ans = opRoll === 0 ? a + b : opRoll === 1 ? a * b : a + b * 2;
      const expr = opRoll === 0 ? `${a} + ${b}` : opRoll === 1 ? `${a} × ${b}` : `${a} + (${b} × 2)`;
      const options = new Set<number>([ans]);
      while (options.size < 4) {
        options.add(ans + crypto.randomInt(-9, 10));
      }
      const shuffled = Array.from(options).sort(() => crypto.randomInt(-1, 2));
      const calcoId = crypto.randomBytes(3).toString('hex');
      await writeSetting(`iris_calco:${calcoId}`, {
        calcoId,
        ans,
        expr,
        createdAt: Date.now(),
        solvedBy: null,
      });
      return sendCard(
        formatBotCard({
          theme: 'games',
          title: '🧮 Calco Speed Math Duel',
          statusBadge: 'SOLVE FAST',
          lines: [`What is <b>${expr}</b>?`, 'First correct tap wins <b>+110 Coins &amp; +25 XP</b>!'],
        }),
        {
          inline_keyboard: [
            shuffled.map((val) => ({
              text: String(val),
              callback_data: `iris:calco:${calcoId}:${val}`,
            })),
          ],
        }
      );
    }

    if (cmd === 'uno') {
      const COLORS = ['🔴', '🔵', '🟢', '🟡'];
      const startColor = COLORS[crypto.randomInt(0, COLORS.length)];
      const startNum = crypto.randomInt(1, 10);
      const hand = Array.from({ length: 5 }, () => `${COLORS[crypto.randomInt(0, 4)]}${crypto.randomInt(1, 10)}`);
      const gameId = crypto.randomBytes(3).toString('hex');
      await writeSetting(`iris_uno:${gameId}`, {
        gameId,
        playerId: userIdStr,
        playerName: displayName,
        topCard: `${startColor}${startNum}`,
        hand,
        turns: 0,
        finished: false,
      });
      return sendCard(
        formatBotCard({
          theme: 'games',
          title: '🃏 UNO Quick Arena',
          statusBadge: `TOP: ${startColor}${startNum}`,
          lines: [
            `<b>Player:</b> ${escapeHtml(displayName)}`,
            `<b>Top Discard Card:</b> ${startColor}${startNum}`,
            `<b>Your Hand (${hand.length} cards):</b> ${hand.join(' · ')}`,
            '',
            'Tap any card matching the <b>color</b> or <b>number</b>, or Draw a card!',
          ],
        }),
        {
          inline_keyboard: [
            hand.map((c, i) => ({ text: c, callback_data: `iris:uno:play:${gameId}:${i}` })),
            [{ text: '➕ Draw Card', callback_data: `iris:uno:draw:${gameId}` }],
          ],
        }
      );
    }

    if (cmd === 'boost') {
      const activeUntil = await readSetting<number>(`iris_boost_until:${userIdStr}`, 0);
      if ((params.args[0] || '').toLowerCase() === 'buy') {
        const res = await executeAtomicWalletChange({
          user: from,
          coinsDelta: -300,
          xpDelta: 40,
          txType: 'iris_boost',
          description: 'Activated 2-Hour Personal XP Booster',
          command: 'boost',
        });
        if (!res.ok) {
          return sendCard(`⚠️ Booster purchase failed: ${escapeHtml(res.errorMessage || 'Need 300 Coins')}`);
        }
        const until = Date.now() + 2 * 3600_000;
        await writeSetting(`iris_boost_until:${userIdStr}`, until);
        return sendCard(`⚡ <b>2-Hour Personal XP Booster Activated!</b>\n• New Balance: <code>${res.newBalance.toLocaleString()}</code> Coins`);
      }
      const leftMins = Math.max(0, Math.ceil((activeUntil - Date.now()) / 60_000));
      return sendCard(
        formatBotCard({
          theme: 'stars',
          title: '⚡ Personal Boost Center',
          statusBadge: leftMins > 0 ? `${leftMins}m ACTIVE` : 'INACTIVE',
          lines: [
            `<b>Status:</b> ${leftMins > 0 ? `🟢 Active (${leftMins} minutes left)` : '🔴 Inactive'}`,
            '<b>Cost:</b> <code>300 Coins</code> for 2 Hours + <b>+40 Instant XP</b>',
          ],
        }),
        {
          inline_keyboard: [[{ text: '⚡ Activate 2h Boost (300 Coins)', callback_data: `iris:boost:buy:${userIdStr}` }]],
        }
      );
    }

    if (cmd === 'slot') {
      const bet = Math.max(25, Math.min(2500, Number(params.args[0] || '100') || 100));
      const SYMBOLS = ['🍒', '🍋', '💎', '7️⃣', '🔔'];
      const r1 = SYMBOLS[crypto.randomInt(0, SYMBOLS.length)];
      const r2 = SYMBOLS[crypto.randomInt(0, SYMBOLS.length)];
      const r3 = SYMBOLS[crypto.randomInt(0, SYMBOLS.length)];

      let mult = 0;
      if (r1 === r2 && r2 === r3) mult = r1 === '7️⃣' ? 6 : r1 === '💎' ? 4 : 3;
      else if (r1 === r2 || r2 === r3 || r1 === r3) mult = 1.5;

      const payout = Math.round(bet * mult);
      const net = payout - bet;
      const res = await executeAtomicWalletChange({
        user: from,
        coinsDelta: net,
        xpDelta: net > 0 ? 20 : 5,
        txType: 'iris_slot',
        description: `Slot machine ${r1}|${r2}|${r3} (bet ${bet})`,
        command: 'slot',
      });
      if (!res.ok) {
        return sendCard(`⚠️ Insufficient balance for <code>${bet} Coins</code> spin: ${escapeHtml(res.errorMessage || '')}`);
      }
      return sendCard(
        formatBotCard({
          theme: 'games',
          title: '🎰 KRISH Lucky Slot Machine',
          statusBadge: net > 0 ? `+${net} WIN` : net === 0 ? 'BREAK EVEN' : `${net} LOSS`,
          lines: [
            `╭─────────────╮`,
            `┃  ${r1}  │  ${r2}  │  ${r3}  ┃`,
            `╰─────────────╯`,
            `• Bet: <code>${bet}</code> · Payout: <b>${payout} Coins</b>`,
            `• Balance: <code>${res.newBalance.toLocaleString()}</code> Coins`,
          ],
        }),
        {
          inline_keyboard: [[{ text: `🎰 Spin Again (${bet})`, callback_data: `iris:slot:${bet}` }]],
        }
      );
    }

    // 7. CRICKET SHORTCUT (/cric) & QUIZ/TRIVIA BOARDS (/quizboard, /triviaboard)
    if (cmd === 'cric') {
      return await handleCricketCommand({
        updateId: params.updateId,
        command: 'cricket',
        rawArgsText: params.rawArgsText,
        args: params.args,
        message: params.message,
      });
    }

    if (cmd === 'quizboard' || cmd === 'triviaboard') {
      const topPlayers = await db
        .select({
          telegramUserId: tgPlayableGames.ownerTelegramId,
          firstName: tgPlayableGames.ownerName,
          wins: sql<number>`count(*)::int`,
          totalScore: sql<number>`coalesce(sum(${tgPlayableGames.score}), 0)::int`,
        })
        .from(tgPlayableGames)
        .where(eq(tgPlayableGames.status, 'won'))
        .groupBy(tgPlayableGames.ownerTelegramId, tgPlayableGames.ownerName)
        .orderBy(desc(sql`count(*)`), desc(sql`coalesce(sum(${tgPlayableGames.score}), 0)`))
        .limit(15);

      const lines =
        topPlayers.length === 0
          ? ['<i>No quiz or trivia winners recorded yet! Start a game with <code>/quiz</code> or <code>/trivia</code>.</i>']
          : topPlayers.map(
              (p, i) =>
                `${i === 0 ? '👑' : `<b>#${i + 1}</b>`} <b>${escapeHtml(p.firstName)}</b> — <b>${p.wins} wins</b> (${Number(p.totalScore).toLocaleString()} pts)`
            );
      return sendCard(
        formatBotCard({
          theme: 'games',
          title: cmd === 'quizboard' ? '🧠 Quiz Arena Leaderboard' : '❓ Trivia Masters Leaderboard',
          statusBadge: 'REAL DB',
          lines,
        })
      );
    }

    // 8. UTILITIES (/drop, /switch, /focus, /panic, /coffee)
    if (cmd === 'drop') {
      if (!isGroup) return sendCard('🎁 Run <code>/drop &lt;amount&gt;</code> inside a Telegram group to drop a Coin Gift Box!');
      const amount = Math.max(50, Math.min(5000, Number(params.args[0] || '100') || 100));
      const txRes = await executeAtomicWalletChange({
        user: from,
        coinsDelta: -amount,
        xpDelta: 15,
        txType: 'iris_drop_create',
        description: `Dropped ${amount} coin gift box in ${chat.title || chatIdStr}`,
        command: 'drop',
      });
      if (!txRes.ok) {
        return sendCard(`⚠️ Cannot drop ${amount} Coins: ${escapeHtml(txRes.errorMessage || 'Insufficient balance')}`);
      }
      const dropId = crypto.randomBytes(4).toString('hex');
      await writeSetting(`iris_drop:${dropId}`, {
        dropId,
        chatId: chatIdStr,
        senderId: userIdStr,
        senderName: displayName,
        amount,
        claimedBy: null,
        claimedName: null,
      });
      return sendCard(
        formatBotCard({
          theme: 'stars',
          title: '🎁 Coin Gift Drop!',
          statusBadge: `${amount} COINS`,
          lines: [
            `<b>${escapeHtml(displayName)}</b> dropped a treasure chest of <b>${amount} Coins</b>!`,
            'First member to click below claims the entire chest!',
          ],
        }),
        {
          inline_keyboard: [[{ text: `🎁 Claim ${amount} Coins!`, callback_data: `iris:drop:claim:${dropId}` }]],
        }
      );
    }

    if (cmd === 'switch') {
      const curMode = await readSetting<string>(`iris_mode:${userIdStr}`, 'balanced');
      const nextMode = curMode === 'balanced' ? 'compact' : curMode === 'compact' ? 'focus' : 'balanced';
      await writeSetting(`iris_mode:${userIdStr}`, nextMode);
      return sendCard(
        `🔀 <b>Display Mode Switched:</b> <code>${nextMode.toUpperCase()}</code>\n` +
          `Your personal preference is saved to PostgreSQL.`
      );
    }

    if (cmd === 'focus') {
      if ((params.args[0] || '').toLowerCase() === 'reset') {
        await writeSetting(`iris_focus:${userIdStr}`, null);
        return sendCard(
          formatBotCard({
            theme: 'utility',
            title: '⏹️ Focus Timer Reset',
            statusBadge: 'STOPPED',
            lines: ['Your active focus timer has been stopped and cleared.'],
          })
        );
      }
      const mins = Math.max(5, Math.min(180, parseInt(params.args[0] || '25', 10) || 25));
      const topic = params.args.slice(1).join(' ').trim() || 'Deep Work Session';
      const endAt = Date.now() + mins * 60_000;
      await writeSetting(`iris_focus:${userIdStr}`, {
        topic,
        mins,
        startedAt: Date.now(),
        endAt,
        completed: false,
      });
      return sendCard(
        formatBotCard({
          theme: 'utility',
          title: '🎯 Focus Timer Started',
          statusBadge: `${mins} MIN`,
          lines: [
            `<b>Topic:</b> ${escapeHtml(topic)}`,
            `<b>Ends At:</b> <code>${new Date(endAt).toISOString().slice(11, 19)} UTC</code>`,
            'Tap Complete when finished to earn <b>+40 XP</b>!',
          ],
        }),
        {
          inline_keyboard: [[{ text: '✅ Complete Focus Session', callback_data: `iris:focus:done:${userIdStr}` }]],
        }
      );
    }

    if (cmd === 'panic') {
      if (!isGroup) return sendCard('🚨 <code>/panic</code> lockdown can only be triggered inside a Telegram group.');
      const isAdmin = await isGroupAdminOrOwner({
        chatId: chat.id,
        userId: from.id,
        username: from.username,
        senderChatId: params.message.sender_chat?.id,
      });
      if (!isAdmin) {
        return sendCard('🚫 <b>Access Denied:</b> Only Group Admins or Owners can activate <code>/panic</code> lockdown.');
      }
      const res = await setTelegramChatPermissions({
        chatId: chat.id,
        permissions: {
          can_send_messages: false,
          can_send_audios: false,
          can_send_documents: false,
          can_send_photos: false,
          can_send_videos: false,
          can_send_polls: false,
          can_send_other_messages: false,
        },
      });
      if (!res.ok) {
        return sendCard(
          `⚠️ <b>Panic Lockdown Failed:</b> ${escapeHtml(res.error || 'Bot lacks Restrict Users admin permission.')}`
        );
      }
      const grp = await params.ensureGroupRegistered(chatIdStr).catch(() => null);
      if (grp) {
        await db.insert(moderationLogs).values({
          groupId: grp.id,
          telegramChatId: chatIdStr,
          action: 'panic_lockdown',
          targetTelegramId: chatIdStr,
          targetName: grp.title,
          reason: `Panic lockdown triggered by ${displayName}`,
          createdAt: new Date(),
        }).catch(() => {});
      }
      return sendCard(
        formatBotCard({
          theme: 'security',
          title: '🚨 EMERGENCY PANIC LOCKDOWN ACTIVE',
          statusBadge: 'CHAT LOCKED',
          lines: [
            `All member messaging has been locked by <b>${escapeHtml(displayName)}</b>.`,
            'Use <code>/unlock</code> or tap below when safe to restore normal chat.',
          ],
        }),
        {
          inline_keyboard: [[{ text: '🔓 Lift Panic Lockdown', callback_data: `iris:panic:lift:${chatIdStr}` }]],
        }
      );
    }

    if (cmd === 'coffee') {
      const target = await resolveTargetFromMessage({ message: params.message, args: params.args });
      if (target && target.userId !== userIdStr) {
        await executeAtomicTransfer({
          sender: from,
          recipient: { id: target.userId, first_name: target.firstName },
          amount: 25,
          baseTxKey: `iris_coffee_${userIdStr}_${target.userId}_${Date.now()}`,
          senderTxType: 'Give',
          recipientTxType: 'Receive',
          senderDescription: `Bought virtual coffee for ${target.firstName}`,
          recipientDescription: `Received virtual coffee from ${displayName}`,
          command: 'coffee',
        }).catch(() => {});
        return sendCard(`☕ <b>${escapeHtml(displayName)}</b> brewed a warm coffee for <b>${escapeHtml(target.firstName)}</b> (+25 Coins gift)!`);
      }
      return sendCard(`☕ Fresh espresso poured for <b>${escapeHtml(displayName)}</b>! Take a breather and keep thriving.`);
    }

    // 9. PRIVACY & CUSTOM GROUP MODERATORS (/privacyon, /privacyoff, /policy, /terms, /addmod, /tmod, /mods, /modlist, /bond)
    if (cmd === 'privacyon' || cmd === 'privacyoff') {
      const enabled = cmd === 'privacyon';
      await writeSetting(`iris_privacy:${userIdStr}`, enabled);
      return sendCard(
        `🔐 <b>Privacy Mode ${enabled ? 'ENABLED 🟢' : 'DISABLED 🔴'}</b>\n` +
          (enabled
            ? 'You are now opted out of <code>/steal</code> targeting and saved preferences updated.'
            : 'Standard interactive features restored.')
      );
    }

    if (cmd === 'policy') {
      return sendCard(
        formatBotCard({
          theme: 'help',
          title: '🔒 Privacy Policy',
          statusBadge: 'TRANSPARENT',
          lines: [
            '• <b>Data Stored:</b> Telegram User ID, public username/first name, group message timestamps/counts (no private DMs stored outside bot commands), moderation logs, and in-bot economy ledger.',
            '• <b>User Bios:</b> Checked on-demand via Telegram Bot API only in groups where Bio Protection is enabled; hidden bios are never stored.',
            '• <b>Controls:</b> Use <code>/privacyon</code> to opt out of social targeting, <code>/forget</code> to clear personal memos, or <code>/tagoptout</code> to stop group tags.',
          ],
        })
      );
    }

    if (cmd === 'terms') {
      return sendCard(
        formatBotCard({
          theme: 'help',
          title: '📜 Terms of Service',
          statusBadge: 'GUIDELINES',
          lines: [
            '• Virtual coins, XP, shards, and items have zero real-world monetary value.',
            '• Spam, automated abuse, and referral manipulation result in blocked rewards and group moderation actions.',
            '• Group Administrators remain solely responsible for their group moderation rules and permissions.',
          ],
        })
      );
    }

    if (cmd === 'mods' || cmd === 'modlist') {
      if (!isGroup) return sendCard('🛡️ Run <code>/mods</code> inside a Telegram group.');
      const [tgAdmins, customMods] = await Promise.all([
        getTelegramChatAdministrators(chat.id),
        getGroupCustomModerators(chat.id),
      ]);
      const customLines =
        customMods.length === 0
          ? ['<i>No custom bot moderators assigned yet (use <code>/addmod</code> or <code>/tmod</code>).</i>']
          : customMods.map((m) => {
              const expText = m.expiresAt
                ? ` — expires <code>${m.expiresAt.slice(0, 16).replace('T', ' ')} UTC</code>`
                : ' — Permanent';
              return `• 🛡️ <b>${escapeHtml(m.firstName)}</b>${m.username ? ` (@${escapeHtml(m.username)})` : ''} (<code>${m.telegramUserId}</code>)${expText}`;
            });
      const adminLines = (tgAdmins.ok ? tgAdmins.admins : [])
        .filter((a) => !a.user.is_bot)
        .slice(0, 12)
        .map(
          (a) =>
            `• ${a.status === 'creator' ? '👑' : '⚡'} <b>${escapeHtml(a.user.first_name)}</b>${a.user.username ? ` (@${escapeHtml(a.user.username)})` : ''}`
        );

      return sendCard(
        formatBotCard({
          theme: 'admin',
          title: `🛡️ Group Moderators — ${escapeHtml(chat.title || 'Group')}`,
          statusBadge: `${customMods.length} CUSTOM`,
          lines: [
            '<b>Telegram Admins:</b>',
            ...(adminLines.length ? adminLines : ['<i>Unable to fetch Telegram admin list.</i>']),
            '',
            '<b>Custom Bot Moderators:</b>',
            ...customLines,
          ],
        })
      );
    }

    if (cmd === 'addmod' || cmd === 'tmod') {
      if (!isGroup) return sendCard(`🛡️ <code>/${cmd}</code> only works inside Telegram groups.`);
      const isAdmin = await isGroupAdminOrOwner({
        chatId: chat.id,
        userId: from.id,
        username: from.username,
        senderChatId: params.message.sender_chat?.id,
      });
      if (!isAdmin) {
        return sendCard(`🚫 Only Group Owners &amp; Admins can run <code>/${cmd}</code>.`);
      }

      const target = await resolveTargetFromMessage({ message: params.message, args: params.args });
      if (!target) {
        return sendCard(
          cmd === 'tmod'
            ? '⚠️ <b>Usage:</b> Reply with <code>/tmod 1h</code> or use <code>/tmod @user 1d</code>.'
            : '⚠️ <b>Usage:</b> Reply with <code>/addmod</code>, <code>/addmod @user</code>, or <code>/addmod remove @user</code>.'
        );
      }

      if (target.restArgs[0]?.toLowerCase() === 'remove' || target.restArgs[0]?.toLowerCase() === 'del') {
        const { removed } = await removeGroupCustomModerator(chat.id, target.userId);
        return sendCard(
          removed
            ? `✅ Removed custom moderator status from <b>${escapeHtml(target.firstName)}</b>.`
            : `ℹ️ <b>${escapeHtml(target.firstName)}</b> was not a custom bot moderator.`
        );
      }

      let expiresAt: string | null = null;
      if (cmd === 'tmod') {
        const ms = parseDurationToMs(target.restArgs[0] || '1h');
        if (!ms) {
          return sendCard('⚠️ Invalid duration for <code>/tmod</code>. Examples: <code>15m</code>, <code>1h</code>, <code>1d</code>, <code>7d</code>.');
        }
        expiresAt = new Date(Date.now() + ms).toISOString();
      }

      await upsertGroupCustomModerator(chat.id, {
        telegramUserId: target.userId,
        firstName: target.firstName,
        username: target.username,
        grantedByTelegramId: userIdStr,
        grantedByName: displayName,
        grantedAt: new Date().toISOString(),
        expiresAt,
      });
      return sendCard(
        formatBotCard({
          theme: 'admin',
          title: cmd === 'tmod' ? '⏱️ Temporary Moderator Added' : '🛡️ Moderator Promoted',
          statusBadge: 'AUTHORIZED ✅',
          lines: [
            `• Member: <b>${escapeHtml(target.firstName)}</b> (<code>${target.userId}</code>)`,
            `• Scope: Can use bot moderation commands (<code>/warn</code>, <code>/unwarn</code>, <code>/mute</code>, <code>/kick</code>, <code>/ban</code>, <code>/del</code>, <code>/purge</code>)`,
            `• Duration: <b>${expiresAt ? `Until ${expiresAt.slice(0, 16).replace('T', ' ')} UTC` : 'Permanent'}</b>`,
            '• Note: Custom moderators cannot punish Admins/Owners.',
          ],
        })
      );
    }

    if (cmd === 'bond') {
      const target = await resolveTargetFromMessage({ message: params.message, args: params.args });
      if (!target || target.userId === userIdStr) {
        return sendCard('💞 <b>Usage:</b> Reply to someone or use <code>/bond @username</code> to check/level up your bond!');
      }
      const pairIds = [userIdStr, target.userId].sort();
      const key = `iris_bond:${pairIds[0]}:${pairIds[1]}`;
      const bond = await readSetting<{ level: number; xp: number; lastBoostDate: string | null }>(key, {
        level: 1,
        xp: 0,
        lastBoostDate: null,
      });
      const today = new Date().toISOString().slice(0, 10);
      let boosted = false;
      if (bond.lastBoostDate !== today) {
        bond.xp += 25;
        bond.level = Math.floor(bond.xp / 50) + 1;
        bond.lastBoostDate = today;
        boosted = true;
        await writeSetting(key, bond);
      }
      return sendCard(
        formatBotCard({
          theme: 'group',
          title: '💞 Member Bond Profile',
          statusBadge: `LV.${bond.level}`,
          lines: [
            `<b>Pair:</b> ${escapeHtml(displayName)} ✦ ${escapeHtml(target.firstName)}`,
            `<b>Bond Level:</b> <b>Lv.${bond.level}</b> (${bond.xp} Bond XP)`,
            boosted
              ? '✨ Daily Bond Check-in: <b>+25 Bond XP</b>!'
              : '<i>Daily bond XP already boosted today — come back tomorrow!</i>',
          ],
        })
      );
    }

    // 10. MEDIA (/stick, /q, /ly, /lyrics, /gif, /clips, /memes, /song)
    if (cmd === 'stick') {
      const res = await handlePicWorkBotCommand({
        updateId: params.updateId,
        command: 'sticker',
        rawArgsText: params.rawArgsText,
        args: params.args,
        message: params.message,
      });
      return { handled: res.handled, failed: res.failed, reason: res.reason, command: cmd };
    }

    if (cmd === 'song') {
      return sendCard(
        formatBotCard({
          theme: 'help',
          title: '🎵 Song / Music System Disabled',
          statusBadge: 'DISABLED',
          lines: [
            'The Music &amp; <code>/song</code> playback module was intentionally removed/disabled by the bot owner.',
            'No music search or audio streaming commands are active.',
          ],
        })
      );
    }

    if (cmd === 'ly' || cmd === 'lyrics') {
      const query = params.rawArgsText.trim();
      if (!query) {
        return sendCard(
          formatBotCard({
            theme: 'help',
            title: 'Lyrics Search Usage',
            statusBadge: 'LYRICS LIVE',
            lines: [
              'Usage: <code>/lyrics &lt;song title or artist&gt;</code>',
              'Shortcut: <code>/ly &lt;song&gt;</code>',
              'Example: <code>/lyrics Believer Imagine Dragons</code>',
            ],
          })
        );
      }

      try {
        const resp = await fetch(
          `https://lrclib.net/api/search?q=${encodeURIComponent(query)}`,
          { signal: AbortSignal.timeout(8000) }
        );
        if (!resp.ok) {
          throw new Error(`Lyrics upstream HTTP ${resp.status}`);
        }
        const items = (await resp.json()) as Array<{
          trackName?: string;
          artistName?: string;
          albumName?: string;
          duration?: number;
          plainLyrics?: string;
          instrumental?: boolean;
        }>;
        const match = Array.isArray(items)
          ? items.find((x) => (x.plainLyrics && x.plainLyrics.trim()) || x.instrumental)
          : undefined;

        if (!match) {
          return sendCard(
            formatBotCard({
              theme: 'help',
              title: 'No Verified Lyrics Found',
              statusBadge: '0 MATCHES',
              lines: [
                `No verified lyrics matched <code>${escapeHtml(query)}</code>.`,
                'Try including both song title and artist name.',
              ],
            })
          );
        }

        const trackTitle = match.trackName || query;
        const artist = match.artistName || 'Unknown Artist';
        const album = match.albumName ? ` · Album: <i>${escapeHtml(match.albumName)}</i>` : '';
        const dur =
          typeof match.duration === 'number' && match.duration > 0
            ? ` · ${formatDurationCompact(Math.round(match.duration))}`
            : '';

        if (match.instrumental || !match.plainLyrics?.trim()) {
          return sendCard(
            formatBotCard({
              theme: 'help',
              title: `${trackTitle} — ${artist}`,
              statusBadge: 'INSTRUMENTAL',
              lines: [
                `<b>${escapeHtml(trackTitle)}</b> by <b>${escapeHtml(artist)}</b>${album}${dur}`,
                'This track is marked instrumental with no vocal lyrics.',
              ],
            })
          );
        }

        const lyricsLines = match.plainLyrics
          .trim()
          .split(/\r?\n/)
          .map((l) => l.trim())
          .slice(0, 90)
          .map((l) => (l ? escapeHtml(l) : ''));

        return sendCard(
          formatBotCard({
            theme: 'help',
            title: `${trackTitle} — ${artist}`,
            statusBadge: 'VERIFIED LYRICS',
            allowMultiMessage: true,
            lines: [
              `Track: <b>${escapeHtml(trackTitle)}</b> · Artist: <b>${escapeHtml(artist)}</b>${album}${dur}`,
              ...lyricsLines,
            ],
            footer: 'Live verified lyrics lookup',
          })
        );
      } catch (err) {
        return sendCard(
          formatBotCard({
            theme: 'error',
            title: 'Lyrics Lookup Unavailable',
            statusBadge: 'RETRY',
            lines: [
              `Unable to reach lyrics service cleanly: <code>${escapeHtml(err instanceof Error ? err.message : 'timeout')}</code>`,
              'Please try again in a few seconds.',
            ],
          })
        );
      }
    }

    if (cmd === 'memes') {
      const subRaw = params.args[0]?.trim().replace(/^r\//i, '') || '';
      const safeSub = /^[a-zA-Z0-9_]{2,24}$/.test(subRaw) ? subRaw : '';
      const endpoint = safeSub
        ? `https://meme-api.com/gimme/${encodeURIComponent(safeSub)}`
        : 'https://meme-api.com/gimme';
      try {
        let chosen: {
          title?: string;
          url?: string;
          subreddit?: string;
          ups?: number;
          nsfw?: boolean;
          spoiler?: boolean;
          postLink?: string;
        } | null = null;

        for (let attempt = 0; attempt < 3; attempt++) {
          const resp = await fetch(endpoint, { signal: AbortSignal.timeout(7000) });
          if (!resp.ok) break;
          const data = (await resp.json()) as {
            title?: string;
            url?: string;
            subreddit?: string;
            ups?: number;
            nsfw?: boolean;
            spoiler?: boolean;
            postLink?: string;
          };
          if (data?.url && !data.nsfw && !data.spoiler) {
            chosen = data;
            break;
          }
        }

        if (!chosen?.url) {
          return sendCard(
            formatBotCard({
              theme: 'help',
              title: 'No SFW Meme Returned',
              statusBadge: 'TRY AGAIN',
              lines: [
                safeSub
                  ? `Could not fetch a clean SFW meme from <code>r/${escapeHtml(safeSub)}</code> right now.`
                  : 'Could not fetch a clean SFW meme right now.',
                'Try <code>/memes</code> or <code>/memes programmerhumor</code>.',
              ],
            })
          );
        }

        const captionHtml = formatBotCard({
          theme: 'games',
          title: chosen.title ? chosen.title.slice(0, 72) : 'Fresh Community Meme',
          statusBadge: chosen.subreddit ? `r/${chosen.subreddit}` : 'MEME',
          lines: [
            `<b>${escapeHtml(chosen.title || 'Meme')}</b>`,
            `Subreddit: <code>r/${escapeHtml(chosen.subreddit || 'memes')}</code> · Upvotes: <b>${Number(chosen.ups || 0).toLocaleString()}</b>`,
          ],
        });

        const isGif = /\.gif(\?|$)/i.test(chosen.url);
        const mediaRes = isGif
          ? await sendTelegramAnimation({
              chatId: chat.id,
              animationUrlOrFileId: chosen.url,
              caption: captionHtml.slice(0, 1000),
              parseMode: 'HTML',
              replyToMessageId: replyToId,
            })
          : await sendTelegramMediaMessage({
              chatId: chat.id,
              mediaType: 'photo',
              mediaSource: 'url',
              mediaRef: chosen.url,
              caption: captionHtml.slice(0, 1000),
              parseMode: 'HTML',
              replyToMessageId: replyToId,
            });

        if (mediaRes.ok) {
          return {
            handled: true,
            command: cmd,
            reason: 'iris_memes_sent',
            replyMessageId: mediaRes.messageId || undefined,
          };
        }

        return sendCard(
          formatBotCard({
            theme: 'games',
            title: chosen.title ? chosen.title.slice(0, 72) : 'Fresh Community Meme',
            statusBadge: chosen.subreddit ? `r/${chosen.subreddit}` : 'MEME',
            lines: [
              `<b>${escapeHtml(chosen.title || 'Meme')}</b>`,
              `Source: <code>r/${escapeHtml(chosen.subreddit || 'memes')}</code> · 👍 <b>${Number(chosen.ups || 0).toLocaleString()}</b>`,
              `Direct Image: <a href="${escapeHtml(chosen.url)}">Open Meme</a>`,
            ],
          })
        );
      } catch (err) {
        return sendCard(
          formatBotCard({
            theme: 'error',
            title: 'Meme Feed Temporary Error',
            lines: [`Unable to load meme right now: <code>${escapeHtml(err instanceof Error ? err.message : 'timeout')}</code>`],
          })
        );
      }
    }

    if (cmd === 'gif') {
      const qRaw = params.rawArgsText.trim().toLowerCase();
      const reactionAliases: Record<string, string> = {
        hi: 'wave',
        hello: 'wave',
        bye: 'wave',
        party: 'celebrate',
        gg: 'clap',
        lol: 'laugh',
        haha: 'laugh',
        angry: 'mad',
        love: 'love',
        heart: 'love',
        ok: 'thumbsup',
        like: 'thumbsup',
        sleepy: 'sleep',
        sad: 'cry',
      };
      const knownReactions = new Set([
        'airkiss', 'angrystare', 'bite', 'bleh', 'blush', 'brofist', 'celebrate', 'cheers',
        'clap', 'confused', 'cool', 'cry', 'cuddle', 'dance', 'drool', 'evillaugh',
        'facepalm', 'handhold', 'happy', 'headbang', 'hug', 'huh', 'kiss', 'laugh',
        'lick', 'love', 'mad', 'nervous', 'no', 'nom', 'nosebleed', 'nuzzle', 'nyah',
        'pat', 'peek', 'pinch', 'poke', 'pout', 'punch', 'roll', 'run', 'sad',
        'scared', 'shout', 'shrug', 'shy', 'sigh', 'sing', 'sip', 'slap', 'sleep',
        'slowclap', 'smack', 'smile', 'smug', 'sneeze', 'sorry', 'stare', 'stop',
        'surprised', 'sweat', 'thumbsup', 'tickle', 'tired', 'wave', 'wink', 'woah',
        'yawn', 'yay', 'yes',
      ]);

      try {
        let gifUrl: string | null = null;
        let gifLabel = qRaw || 'happy';

        // 1. Optional Tenor key if configured
        const tenorKey = (process.env.TENOR_API_KEY || '').trim();
        if (tenorKey && qRaw) {
          const tResp = await fetch(
            `https://tenor.googleapis.com/v2/search?q=${encodeURIComponent(qRaw)}&key=${encodeURIComponent(tenorKey)}&limit=6&contentfilter=high`,
            { signal: AbortSignal.timeout(6000) }
          ).catch(() => null);
          if (tResp?.ok) {
            const tJson = (await tResp.json()) as {
              results?: Array<{ media_formats?: { gif?: { url?: string } } }>;
            };
            const list = tJson.results || [];
            if (list.length > 0) {
              const pick = list[Math.floor(Math.random() * list.length)];
              gifUrl = pick?.media_formats?.gif?.url || null;
            }
          }
        }

        // 2. Live Anime Reaction GIF via otakugifs.xyz (no API key needed)
        const token0 = qRaw.split(/\s+/)[0] || '';
        const mappedReaction = reactionAliases[token0] || (knownReactions.has(token0) ? token0 : '');
        if (!gifUrl && (!qRaw || mappedReaction)) {
          const reaction = mappedReaction || 'happy';
          gifLabel = reaction;
          const oResp = await fetch(
            `https://api.otakugifs.xyz/gif?reaction=${encodeURIComponent(reaction)}`,
            { signal: AbortSignal.timeout(7000) }
          );
          if (oResp.ok) {
            const oJson = (await oResp.json()) as { url?: string };
            if (oJson?.url) gifUrl = oJson.url;
          }
        }

        // 3. Fallback to SFW community GIF stream (meme-api.com/gimme/gifs)
        if (!gifUrl) {
          const gResp = await fetch('https://meme-api.com/gimme/gifs', {
            signal: AbortSignal.timeout(7000),
          }).catch(() => null);
          if (gResp?.ok) {
            const gJson = (await gResp.json()) as { url?: string; title?: string; nsfw?: boolean; spoiler?: boolean };
            if (gJson?.url && !gJson.nsfw && !gJson.spoiler) {
              gifUrl = gJson.url;
              if (gJson.title) gifLabel = gJson.title.slice(0, 50);
            }
          }
        }

        if (!gifUrl) {
          return sendCard(
            formatBotCard({
              theme: 'help',
              title: 'GIF Search Empty',
              statusBadge: 'TRY REACTION',
              lines: [
                'Could not fetch a live GIF right now.',
                'Try <code>/gif happy</code>, <code>/gif dance</code>, <code>/gif clap</code>, or <code>/gif hug</code>.',
              ],
            })
          );
        }

        const captionHtml = formatBotCard({
          theme: 'games',
          title: `GIF · ${gifLabel.toUpperCase()}`,
          statusBadge: 'LIVE GIF',
          lines: [`Requested by <b>${escapeHtml(from?.first_name || 'Member')}</b>`],
        });

        const animRes = await sendTelegramAnimation({
          chatId: chat.id,
          animationUrlOrFileId: gifUrl,
          caption: captionHtml.slice(0, 950),
          parseMode: 'HTML',
          replyToMessageId: replyToId,
        });

        if (animRes.ok) {
          return {
            handled: true,
            command: cmd,
            reason: 'iris_gif_sent',
            replyMessageId: animRes.messageId || undefined,
          };
        }

        return sendCard(
          formatBotCard({
            theme: 'games',
            title: `GIF · ${gifLabel.toUpperCase()}`,
            statusBadge: 'LINK',
            lines: [
              `Animation upload restricted in this chat; view directly: <a href="${escapeHtml(gifUrl)}">Open GIF</a>`,
              'Tip: Try reaction commands like <code>/dance</code>, <code>/wink</code>, <code>/patgif</code>, <code>/huggif</code>.',
            ],
          })
        );
      } catch (err) {
        return sendCard(
          formatBotCard({
            theme: 'error',
            title: 'GIF Lookup Failed',
            lines: [`Error: <code>${escapeHtml(err instanceof Error ? err.message : 'timeout')}</code>`],
          })
        );
      }
    }

    if (cmd === 'clips') {
      const topic = params.rawArgsText.trim();
      const rows = topic
        ? await db
            .select()
            .from(videoItems)
            .where(
              and(
                eq(videoItems.isActive, true),
                eq(videoItems.visibility, 'public'),
                or(
                  ilike(videoItems.title, `%${topic}%`),
                  ilike(videoItems.category, `%${topic}%`)
                )
              )
            )
            .orderBy(desc(videoItems.playCount))
            .limit(8)
        : await db
            .select()
            .from(videoItems)
            .where(and(eq(videoItems.isActive, true), eq(videoItems.visibility, 'public')))
            .orderBy(desc(videoItems.createdAt))
            .limit(8);

      if (rows.length === 0) {
        return sendCard(
          formatBotCard({
            theme: 'video',
            title: topic ? `Clips Search: ${topic}` : 'KRISH Video Clips Library',
            statusBadge: '0 CLIPS',
            lines: [
              topic
                ? `No public clips matched <code>${escapeHtml(topic)}</code> in the Video Center database.`
                : 'No public video clips are currently uploaded to the Video Center database.',
              'Use <code>/vsearch</code>, <code>/vplay &lt;id | https://url.mp4&gt;</code>, or add clips from the web Video Center page.',
            ],
          })
        );
      }

      return sendCard(
        formatBotCard({
          theme: 'video',
          title: topic ? `Video Clips: ${topic}` : 'Latest Public Video Clips',
          statusBadge: `${rows.length} CLIPS`,
          lines: [
            ...rows.map(
              (v, i) =>
                `${i + 1}. <b>#${v.id} ${escapeHtml(v.title)}</b> (${formatDurationCompact(v.durationSeconds)}) · <i>${escapeHtml(v.category)}</i> · ${v.playCount} plays`
            ),
            'Run <code>/vplay &lt;id&gt;</code> to stream any clip directly into this chat!',
          ],
        })
      );
    }

    return { handled: false, command: cmd, reason: 'not_iris_command' };
  } catch (err) {
    console.error(`[IrisExpansion] Error in /${cmd}:`, err);
    await writeAuditLog({
      action: `iris_cmd_error_${cmd}`,
      targetType: 'telegram_command',
      targetId: String(params.updateId),
      status: 'error',
      details: { error: err instanceof Error ? err.message : String(err) },
    }).catch(() => {});
    return sendCard(`⚠️ Unable to execute <code>/${escapeHtml(cmd)}</code> right now. Please try again.`);
  }
}

// ============================================================
// CALLBACK ROUTER (iris:*)
// ============================================================

export async function handleIrisCallbackQuery(
  callback: TelegramCallbackQuery
): Promise<{ handled: boolean; reason: string }> {
  const data = callback.data || '';
  if (!data.startsWith('iris:')) return { handled: false, reason: 'not_iris_callback' };

  const parts = data.split(':');
  const mod = parts[1];
  const chatId = callback.message?.chat.id;
  const messageId = callback.message?.message_id;
  const from = callback.from;
  const uid = String(from.id);
  const name = from.first_name || from.username || `User ${uid}`;

  // 1. /duelshop purchase (iris:shop:<itemId>)
  if (mod === 'shop') {
    const itemId = parts[2];
    const item = DUEL_SHOP_ITEMS.find((i) => i.id === itemId);
    if (!item) {
      await answerTelegramCallbackQuery(callback.id, 'Item not found.', true);
      return { handled: true, reason: 'iris_shop_invalid' };
    }
    const tx = await executeAtomicWalletChange({
      user: from,
      coinsDelta: -item.cost,
      xpDelta: 10,
      txType: 'ShopPurchase',
      description: `Bought ${item.name}`,
      command: 'duelshop',
    });
    if (!tx.ok) {
      await answerTelegramCallbackQuery(callback.id, tx.errorMessage || 'Insufficient balance', true);
      return { handled: true, reason: 'iris_shop_insufficient' };
    }
    if (item.id === 'duel_shield') {
      await writeSetting(`iris_shield_until:${uid}`, Date.now() + 24 * 3600_000);
    } else {
      const inv = await readSetting<Record<string, number>>(`iris_duel_inv:${uid}`, {});
      inv[item.id] = (inv[item.id] || 0) + 1;
      await writeSetting(`iris_duel_inv:${uid}`, inv);
    }
    await answerTelegramCallbackQuery(
      callback.id,
      `Purchased ${item.name}! Balance: ${tx.newBalance.toLocaleString()} Coins ✅`,
      true
    );
    return { handled: true, reason: `iris_shop_bought_${item.id}` };
  }

  // 2. /task claim (iris:task:claim:<uid>)
  if (mod === 'task' && parts[2] === 'claim') {
    if (parts[3] !== uid) {
      await answerTelegramCallbackQuery(callback.id, 'Only the task owner can claim their rewards.', true);
      return { handled: true, reason: 'iris_task_wrong_user' };
    }
    const todayKey = new Date().toISOString().slice(0, 10);
    const claimedMap = await readSetting<Record<string, boolean>>(`iris_tasks:${todayKey}:${uid}`, {});
    const prof = await ensureTgUserProfile(from);
    const [gameRow] = await db
      .select({ cnt: sql<number>`count(*)::int` })
      .from(tgPlayableGames)
      .where(eq(tgPlayableGames.ownerTelegramId, uid));

    const eligible = [
      { id: 'daily_checkin', done: true, coins: 100, xp: 25 },
      { id: 'streak_3', done: Number(prof.streakDays || 0) >= 1, coins: 120, xp: 30 },
      { id: 'play_game', done: Number(gameRow?.cnt || 0) >= 1, coins: 150, xp: 40 },
    ].filter((t) => t.done && !claimedMap[t.id]);

    if (eligible.length === 0) {
      await answerTelegramCallbackQuery(callback.id, 'No unclaimed tasks remaining today!', true);
      return { handled: true, reason: 'iris_task_none_ready' };
    }

    let totalCoins = 0;
    let totalXp = 0;
    for (const t of eligible) {
      claimedMap[t.id] = true;
      totalCoins += t.coins;
      totalXp += t.xp;
    }
    await writeSetting(`iris_tasks:${todayKey}:${uid}`, claimedMap);
    await awardUserCoinsAndXp({
      user: from,
      coinsDelta: totalCoins,
      xpDelta: totalXp,
      txKey: `iris_tasks_${todayKey}_${uid}_${eligible.map((e) => e.id).join('_')}`,
      txType: 'TaskReward',
      description: `Claimed ${eligible.length} daily task(s)`,
    });
    if (chatId && messageId) {
      await editTelegramMessageText({
        chatId,
        messageId,
        parseMode: 'HTML',
        text: formatBotCard({
          theme: 'stars',
          title: '✅ Daily Tasks Claimed!',
          statusBadge: `+${totalCoins} COINS`,
          lines: [
            `Claimed <b>${eligible.length}</b> task(s) for <b>+${totalCoins} Coins</b> &amp; <b>+${totalXp} XP</b>!`,
          ],
        }),
      }).catch(() => {});
    }
    await answerTelegramCallbackQuery(callback.id, `Claimed +${totalCoins} Coins & +${totalXp} XP! 🎁`, true);
    return { handled: true, reason: 'iris_task_claimed' };
  }

  // 3. Word Game Hint / Reveal (iris:wg:hint|reveal:<chatId>)
  if (mod === 'wg') {
    const act = parts[2];
    const targetChat = parts[3];
    const session = await readSetting<ActiveWordChallenge | null>(`iris_word_session:${targetChat}`, null);
    if (!session) {
      await answerTelegramCallbackQuery(callback.id, 'This word puzzle has already finished.', true);
      return { handled: true, reason: 'iris_wg_expired' };
    }
    if (act === 'reveal') {
      await writeSetting(`iris_word_session:${targetChat}`, null);
      if (chatId && messageId) {
        await editTelegramMessageText({
          chatId,
          messageId,
          parseMode: 'HTML',
          text: `🏁 Puzzle ended by <b>${escapeHtml(name)}</b>.\n• Answer: <code>${escapeHtml(session.answer)}</code>`,
        }).catch(() => {});
      }
      await answerTelegramCallbackQuery(callback.id, `Answer: ${session.answer}`);
      return { handled: true, reason: 'iris_wg_revealed' };
    }
    if (act === 'hint') {
      session.revealedCount = Math.min(session.answer.length - 1, session.revealedCount + 1);
      await writeSetting(`iris_word_session:${targetChat}`, session);
      const masked =
        session.answer.slice(0, session.revealedCount) +
        '_ '.repeat(session.answer.length - session.revealedCount).trim();
      await answerTelegramCallbackQuery(callback.id, `Hint: ${masked}`, true);
      return { handled: true, reason: 'iris_wg_hint' };
    }
  }

  // 4. /drop Claim (iris:drop:claim:<dropId>)
  if (mod === 'drop' && parts[2] === 'claim') {
    const dropId = parts[3];
    const drop = await readSetting<{
      dropId: string;
      chatId: string;
      senderId: string;
      senderName: string;
      amount: number;
      claimedBy: string | null;
      claimedName: string | null;
    } | null>(`iris_drop:${dropId}`, null);
    if (!drop) {
      await answerTelegramCallbackQuery(callback.id, 'Coin drop not found.', true);
      return { handled: true, reason: 'iris_drop_not_found' };
    }
    if (drop.claimedBy) {
      await answerTelegramCallbackQuery(callback.id, `Already claimed by ${drop.claimedName}!`, true);
      return { handled: true, reason: 'iris_drop_already_claimed' };
    }
    drop.claimedBy = uid;
    drop.claimedName = name;
    await writeSetting(`iris_drop:${dropId}`, drop);
    const tx = await awardUserCoinsAndXp({
      user: from,
      coinsDelta: drop.amount,
      xpDelta: 15,
      txKey: `iris_drop_claim_${dropId}`,
      txType: 'DropClaim',
      description: `Claimed ${drop.amount} Coin Drop from ${drop.senderName}`,
    });
    if (chatId && messageId) {
      await editTelegramMessageText({
        chatId,
        messageId,
        parseMode: 'HTML',
        text: formatBotCard({
          theme: 'stars',
          title: '🎁 Coin Drop Claimed!',
          statusBadge: `${drop.amount} COINS`,
          lines: [
            `<b>${escapeHtml(name)}</b> grabbed <b>+${drop.amount} Coins</b> dropped by <b>${escapeHtml(drop.senderName)}</b>!`,
            `• Winner Balance: <code>${(tx.newBalance || 0).toLocaleString()}</code> Coins`,
          ],
        }),
      }).catch(() => {});
    }
    await answerTelegramCallbackQuery(callback.id, `You claimed +${drop.amount} Coins! 🎉`, true);
    return { handled: true, reason: 'iris_drop_claimed' };
  }

  // 5. /court Voting (iris:court:g|i|end:<caseId>)
  if (mod === 'court') {
    const act = parts[2];
    const caseId = parts[3];
    const c = await readSetting<{
      caseId: string;
      chatId: string;
      accusedId: string;
      accusedName: string;
      prosecutorId: string;
      charge: string;
      guilty: string[];
      innocent: string[];
      closed: boolean;
    } | null>(`iris_court:${caseId}`, null);
    if (!c || c.closed) {
      await answerTelegramCallbackQuery(callback.id, 'Trial already adjourned.', true);
      return { handled: true, reason: 'iris_court_closed' };
    }
    if (act === 'g' || act === 'i') {
      c.guilty = c.guilty.filter((x) => x !== uid);
      c.innocent = c.innocent.filter((x) => x !== uid);
      if (act === 'g') c.guilty.push(uid);
      else c.innocent.push(uid);
      await writeSetting(`iris_court:${caseId}`, c);
      if (chatId && messageId) {
        await editTelegramMessageText({
          chatId,
          messageId,
          parseMode: 'HTML',
          text: formatBotCard({
            theme: 'group',
            title: '⚖️ Group Courtroom Trial',
            statusBadge: `CASE #${caseId}`,
            lines: [
              `<b>Defendant:</b> ${escapeHtml(c.accusedName)}`,
              `<b>Charge:</b> <i>${escapeHtml(c.charge)}</i>`,
              `<b>Votes:</b> Guilty <b>${c.guilty.length}</b> · Innocent <b>${c.innocent.length}</b>`,
            ],
          }),
          replyMarkup: {
            inline_keyboard: [
              [
                { text: `⚖️ Guilty (${c.guilty.length})`, callback_data: `iris:court:g:${caseId}` },
                { text: `🕊️ Innocent (${c.innocent.length})`, callback_data: `iris:court:i:${caseId}` },
              ],
              [{ text: '🔨 Deliver Verdict', callback_data: `iris:court:end:${caseId}` }],
            ],
          },
        }).catch(() => {});
      }
      await answerTelegramCallbackQuery(callback.id, `Voted ${act === 'g' ? 'Guilty' : 'Innocent'}`);
      return { handled: true, reason: 'iris_court_voted' };
    }
    if (act === 'end') {
      c.closed = true;
      await writeSetting(`iris_court:${caseId}`, c);
      const verdict = c.guilty.length > c.innocent.length ? 'GUILTY 🔨' : 'INNOCENT 🕊️';
      await recordIrisBoardPoint({ board: 'court', userId: uid, name, points: 5, winDelta: 1 });
      if (chatId && messageId) {
        await editTelegramMessageText({
          chatId,
          messageId,
          parseMode: 'HTML',
          text: `⚖️ <b>Final Verdict for ${escapeHtml(c.accusedName)}: ${verdict}</b>\nGuilty ${c.guilty.length} vs Innocent ${c.innocent.length}.`,
        }).catch(() => {});
      }
      await answerTelegramCallbackQuery(callback.id, `Verdict: ${verdict}`);
      return { handled: true, reason: 'iris_court_verdict' };
    }
  }

  // 6. /sets (iris:sets:pick:<matchId>:<idx>)
  if (mod === 'sets' && parts[2] === 'pick') {
    const matchId = parts[3];
    const idx = Number(parts[4]);
    const st = await readSetting<{
      matchId: string;
      ownerId: string;
      targetSymbol: string;
      grid: string[];
      picked: number[];
      solved: boolean;
    } | null>(`iris_sets:${matchId}`, null);
    if (!st || st.solved) {
      await answerTelegramCallbackQuery(callback.id, 'Set already completed!', true);
      return { handled: true, reason: 'iris_sets_done' };
    }
    if (st.grid[idx] !== st.targetSymbol) {
      await answerTelegramCallbackQuery(callback.id, `Wrong tile! Find 3x ${st.targetSymbol}`, true);
      return { handled: true, reason: 'iris_sets_miss' };
    }
    if (!st.picked.includes(idx)) st.picked.push(idx);
    if (st.picked.length >= 3) {
      st.solved = true;
      await writeSetting(`iris_sets:${matchId}`, st);
      await awardUserCoinsAndXp({
        user: from,
        coinsDelta: 100,
        xpDelta: 20,
        txType: 'iris_sets',
        description: 'Matched 3-tile Symbol Set',
      });
      await recordIrisBoardPoint({ board: 'sets', userId: uid, name, points: 10, winDelta: 1 });
      if (chatId && messageId) {
        await editTelegramMessageText({
          chatId,
          messageId,
          parseMode: 'HTML',
          text: `🃏 <b>${escapeHtml(name)}</b> matched the <b>${st.targetSymbol}×3 Set</b>! (+100 Coins &amp; +20 XP)`,
        }).catch(() => {});
      }
      await answerTelegramCallbackQuery(callback.id, 'Set Matched! +100 Coins 🎉', true);
      return { handled: true, reason: 'iris_sets_solved' };
    }
    await writeSetting(`iris_sets:${matchId}`, st);
    await answerTelegramCallbackQuery(callback.id, `Matched ${st.picked.length}/3!`);
    return { handled: true, reason: 'iris_sets_progress' };
  }

  // 7. /calco (iris:calco:<calcoId>:<val>)
  if (mod === 'calco') {
    const calcoId = parts[2];
    const pickedVal = Number(parts[3]);
    const st = await readSetting<{
      calcoId: string;
      ans: number;
      expr: string;
      createdAt: number;
      solvedBy: string | null;
    } | null>(`iris_calco:${calcoId}`, null);
    if (!st || st.solvedBy) {
      await answerTelegramCallbackQuery(callback.id, 'Round already solved!', true);
      return { handled: true, reason: 'iris_calco_done' };
    }
    if (pickedVal !== st.ans) {
      await answerTelegramCallbackQuery(callback.id, 'Wrong answer — try again!', true);
      return { handled: true, reason: 'iris_calco_wrong' };
    }
    st.solvedBy = uid;
    await writeSetting(`iris_calco:${calcoId}`, st);
    await awardUserCoinsAndXp({
      user: from,
      coinsDelta: 110,
      xpDelta: 25,
      txType: 'iris_calco',
      description: `Solved Calco (${st.expr} = ${st.ans})`,
    });
    await recordIrisBoardPoint({ board: 'calco', userId: uid, name, points: 10, winDelta: 1 });
    if (chatId && messageId) {
      await editTelegramMessageText({
        chatId,
        messageId,
        parseMode: 'HTML',
        text: `🧮 <b>${escapeHtml(name)}</b> solved <code>${escapeHtml(st.expr)} = ${st.ans}</code>! (+110 Coins &amp; +25 XP)`,
      }).catch(() => {});
    }
    await answerTelegramCallbackQuery(callback.id, 'Correct! +110 Coins ✅', true);
    return { handled: true, reason: 'iris_calco_solved' };
  }

  // 8. /uno (iris:uno:play|draw:<gameId>:<idx>)
  if (mod === 'uno') {
    const act = parts[2];
    const gameId = parts[3];
    const g = await readSetting<{
      gameId: string;
      playerId: string;
      playerName: string;
      topCard: string;
      hand: string[];
      turns: number;
      finished: boolean;
    } | null>(`iris_uno:${gameId}`, null);
    if (!g || g.finished) {
      await answerTelegramCallbackQuery(callback.id, 'UNO game finished.', true);
      return { handled: true, reason: 'iris_uno_done' };
    }
    if (g.playerId !== uid) {
      await answerTelegramCallbackQuery(callback.id, 'Start your own /uno match or play solo.', true);
      return { handled: true, reason: 'iris_uno_not_player' };
    }
    const COLORS = ['🔴', '🔵', '🟢', '🟡'];
    if (act === 'draw') {
      const drawn = `${COLORS[crypto.randomInt(0, 4)]}${crypto.randomInt(1, 10)}`;
      g.hand.push(drawn);
      await writeSetting(`iris_uno:${gameId}`, g);
    } else if (act === 'play') {
      const idx = Number(parts[4]);
      const card = g.hand[idx];
      if (!card) {
        await answerTelegramCallbackQuery(callback.id, 'Card already played.', true);
        return { handled: true, reason: 'iris_uno_bad_card' };
      }
      const topChars = Array.from(g.topCard);
      const cardChars = Array.from(card);
      const matchesColor = topChars[0] === cardChars[0];
      const matchesNum = topChars.slice(1).join('') === cardChars.slice(1).join('');
      if (!matchesColor && !matchesNum) {
        await answerTelegramCallbackQuery(callback.id, `Card must match ${g.topCard} color or number!`, true);
        return { handled: true, reason: 'iris_uno_mismatch' };
      }
      g.hand.splice(idx, 1);
      g.topCard = card;
      g.turns += 1;
      if (g.hand.length === 0) {
        g.finished = true;
        await writeSetting(`iris_uno:${gameId}`, g);
        await awardUserCoinsAndXp({
          user: from,
          coinsDelta: 150,
          xpDelta: 35,
          txType: 'iris_uno_win',
          description: `Won UNO match in ${g.turns} moves`,
        });
        if (chatId && messageId) {
          await editTelegramMessageText({
            chatId,
            messageId,
            parseMode: 'HTML',
            text: `🃏 <b>UNO VICTORY!</b>\n<b>${escapeHtml(name)}</b> cleared their hand in <b>${g.turns} turns</b> (+150 Coins &amp; +35 XP)!`,
          }).catch(() => {});
        }
        await answerTelegramCallbackQuery(callback.id, 'UNO Victory! +150 Coins 🎉', true);
        return { handled: true, reason: 'iris_uno_won' };
      }
      await writeSetting(`iris_uno:${gameId}`, g);
    }

    if (chatId && messageId) {
      await editTelegramMessageText({
        chatId,
        messageId,
        parseMode: 'HTML',
        text: formatBotCard({
          theme: 'games',
          title: '🃏 UNO Quick Arena',
          statusBadge: `TOP: ${g.topCard}`,
          lines: [
            `<b>Player:</b> ${escapeHtml(g.playerName)}`,
            `<b>Top Discard Card:</b> ${g.topCard}`,
            `<b>Remaining Cards (${g.hand.length}):</b> ${g.hand.join(' · ')}`,
          ],
        }),
        replyMarkup: {
          inline_keyboard: [
            g.hand.slice(0, 8).map((c, i) => ({ text: c, callback_data: `iris:uno:play:${gameId}:${i}` })),
            ...(g.hand.length > 8
              ? [g.hand.slice(8, 12).map((c, i) => ({ text: c, callback_data: `iris:uno:play:${gameId}:${i + 8}` }))]
              : []),
            [{ text: '➕ Draw Card', callback_data: `iris:uno:draw:${gameId}` }],
          ],
        },
      }).catch(() => {});
    }
    await answerTelegramCallbackQuery(callback.id, 'Move updated!');
    return { handled: true, reason: 'iris_uno_updated' };
  }

  // 9. /realms join & explore (iris:realm:join|explore:...)
  if (mod === 'realm') {
    const act = parts[2];
    if (act === 'join') {
      const realmId = parts[3] || 'asteria';
      await writeSetting(`iris_realm:${uid}`, { realmId, rank: 1, lastExploreAt: 0 });
      await answerTelegramCallbackQuery(callback.id, `Joined Realm ${realmId.toUpperCase()}! Run /realm to explore.`, true);
      return { handled: true, reason: `iris_realm_joined_${realmId}` };
    }
    if (act === 'explore') {
      const st = await readSetting<{ realmId: string; rank: number; lastExploreAt: number } | null>(
        `iris_realm:${uid}`,
        null
      );
      if (!st) {
        await answerTelegramCallbackQuery(callback.id, 'Select a Realm first!', true);
        return { handled: true, reason: 'iris_realm_none' };
      }
      if (Date.now() - st.lastExploreAt < 30 * 60_000) {
        const mins = Math.ceil((30 * 60_000 - (Date.now() - st.lastExploreAt)) / 60_000);
        await answerTelegramCallbackQuery(callback.id, `Wait ${mins}m before next expedition.`, true);
        return { handled: true, reason: 'iris_realm_cd' };
      }
      st.lastExploreAt = Date.now();
      st.rank += 1;
      await writeSetting(`iris_realm:${uid}`, st);
      await awardUserCoinsAndXp({
        user: from,
        coinsDelta: 100,
        xpDelta: 25,
        txType: 'iris_realm_explore',
        description: `Explored ${st.realmId}`,
      });
      await answerTelegramCallbackQuery(callback.id, `Explored ${st.realmId.toUpperCase()} Tier ${st.rank}! +100 Coins`, true);
      return { handled: true, reason: 'iris_realm_explored' };
    }
  }

  // 10. /boost buy (iris:boost:buy:<uid>)
  if (mod === 'boost' && parts[2] === 'buy') {
    const res = await executeAtomicWalletChange({
      user: from,
      coinsDelta: -300,
      xpDelta: 40,
      txType: 'iris_boost',
      description: 'Activated 2-Hour Personal XP Booster',
      command: 'boost',
    });
    if (!res.ok) {
      await answerTelegramCallbackQuery(callback.id, res.errorMessage || 'Need 300 Coins', true);
      return { handled: true, reason: 'iris_boost_insufficient' };
    }
    await writeSetting(`iris_boost_until:${uid}`, Date.now() + 2 * 3600_000);
    await answerTelegramCallbackQuery(callback.id, '2h Booster Activated (+40 XP)! ⚡', true);
    return { handled: true, reason: 'iris_boost_activated' };
  }

  // 11. /slot spin again (iris:slot:<bet>)
  if (mod === 'slot') {
    const bet = Math.max(25, Math.min(2500, Number(parts[2] || '100') || 100));
    const SYMBOLS = ['🍒', '🍋', '💎', '7️⃣', '🔔'];
    const r1 = SYMBOLS[crypto.randomInt(0, SYMBOLS.length)];
    const r2 = SYMBOLS[crypto.randomInt(0, SYMBOLS.length)];
    const r3 = SYMBOLS[crypto.randomInt(0, SYMBOLS.length)];
    let mult = 0;
    if (r1 === r2 && r2 === r3) mult = r1 === '7️⃣' ? 6 : r1 === '💎' ? 4 : 3;
    else if (r1 === r2 || r2 === r3 || r1 === r3) mult = 1.5;
    const payout = Math.round(bet * mult);
    const net = payout - bet;
    const res = await executeAtomicWalletChange({
      user: from,
      coinsDelta: net,
      xpDelta: net > 0 ? 20 : 5,
      txType: 'iris_slot',
      description: `Slot ${r1}|${r2}|${r3} (bet ${bet})`,
      command: 'slot',
    });
    if (!res.ok) {
      await answerTelegramCallbackQuery(callback.id, res.errorMessage || 'Insufficient Coins', true);
      return { handled: true, reason: 'iris_slot_insufficient' };
    }
    if (chatId && messageId) {
      await editTelegramMessageText({
        chatId,
        messageId,
        parseMode: 'HTML',
        text: formatBotCard({
          theme: 'games',
          title: '🎰 KRISH Lucky Slot Machine',
          statusBadge: net > 0 ? `+${net} WIN` : net === 0 ? 'BREAK EVEN' : `${net} LOSS`,
          lines: [
            `╭─────────────╮`,
            `┃  ${r1}  │  ${r2}  │  ${r3}  ┃`,
            `╰─────────────╯`,
            `• Spinner: <b>${escapeHtml(name)}</b> · Bet: <code>${bet}</code> · Payout: <b>${payout}</b>`,
            `• Balance: <code>${res.newBalance.toLocaleString()}</code> Coins`,
          ],
        }),
        replyMarkup: {
          inline_keyboard: [[{ text: `🎰 Spin Again (${bet})`, callback_data: `iris:slot:${bet}` }]],
        },
      }).catch(() => {});
    }
    await answerTelegramCallbackQuery(callback.id, `${r1} ${r2} ${r3} (${net >= 0 ? `+${net}` : net})`);
    return { handled: true, reason: 'iris_slot_spun' };
  }

  // 12. /focus complete (iris:focus:done:<uid>)
  if (mod === 'focus' && parts[2] === 'done') {
    if (parts[3] !== uid) {
      await answerTelegramCallbackQuery(callback.id, 'This focus timer belongs to another user.', true);
      return { handled: true, reason: 'iris_focus_wrong_user' };
    }
    const f = await readSetting<{ topic: string; mins: number; completed: boolean } | null>(
      `iris_focus:${uid}`,
      null
    );
    if (!f || f.completed) {
      await answerTelegramCallbackQuery(callback.id, 'Focus session already completed!', true);
      return { handled: true, reason: 'iris_focus_already_done' };
    }
    f.completed = true;
    await writeSetting(`iris_focus:${uid}`, f);
    await awardUserCoinsAndXp({
      user: from,
      coinsDelta: 60,
      xpDelta: 40,
      txType: 'iris_focus',
      description: `Completed focus session (${f.topic})`,
    });
    if (chatId && messageId) {
      await editTelegramMessageText({
        chatId,
        messageId,
        parseMode: 'HTML',
        text: `🎯 <b>Focus Session Completed!</b>\n• Topic: <b>${escapeHtml(f.topic)}</b>\n• Reward: <b>+60 Coins</b> &amp; <b>+40 XP</b>`,
      }).catch(() => {});
    }
    await answerTelegramCallbackQuery(callback.id, 'Focus complete! +60 Coins & +40 XP 🎯', true);
    return { handled: true, reason: 'iris_focus_completed' };
  }

  // 13. /panic lift lockdown (iris:panic:lift:<chatId>)
  if (mod === 'panic' && parts[2] === 'lift') {
    const targetChat = parts[3];
    const isAdmin = await isGroupAdminOrOwner({
      chatId: targetChat,
      userId: from.id,
      username: from.username,
    });
    if (!isAdmin) {
      await answerTelegramCallbackQuery(callback.id, 'Group Administrator permission required.', true);
      return { handled: true, reason: 'iris_panic_unauthorized' };
    }
    const res = await setTelegramChatPermissions({
      chatId: targetChat,
      permissions: {
        can_send_messages: true,
        can_send_audios: true,
        can_send_documents: true,
        can_send_photos: true,
        can_send_videos: true,
        can_send_polls: true,
        can_send_other_messages: true,
      },
    });
    if (!res.ok) {
      await answerTelegramCallbackQuery(callback.id, res.error || 'Failed to unlock chat.', true);
      return { handled: true, reason: 'iris_panic_unlock_failed' };
    }
    if (chatId && messageId) {
      await editTelegramMessageText({
        chatId,
        messageId,
        parseMode: 'HTML',
        text: `🔓 <b>Panic Lockdown Lifted</b> by <b>${escapeHtml(name)}</b>. Members may chat normally.`,
      }).catch(() => {});
    }
    await answerTelegramCallbackQuery(callback.id, 'Group unlocked 🔓', true);
    return { handled: true, reason: 'iris_panic_lifted' };
  }

  await answerTelegramCallbackQuery(callback.id);
  return { handled: false, reason: 'unknown_iris_callback' };
}
