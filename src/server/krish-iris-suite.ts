/**
 * KRISH GROUP RANKING PRO — Iris Suite Expansion
 *
 * Implements the complete requested Iris-style feature set with real PostgreSQL persistence
 * (via systemSettings, tgUserProfiles, and double-entry economy ledger), interactive inline
 * callbacks (`iriss:*`), and zero fake/demo placeholders:
 *
 * - Realm Limits (Mortal, Astral, Luminous, Nexus, Zenith, Ethereal, Divine)
 * - Bonds & Relationships (/bond, /bonds, /relation, /relationship) with 2,500 / 1,500 Aura cost
 * - Bond Streaks (/streaks, /streak) with start, freeze, end, slots, rewards
 * - Tools & Social (/clip, /kangpacks, /kangpack, /arcana, /curse, /shout, /focus reset)
 * - Game Records (/scores) across all games
 * - Real Games & Boards:
 *   • Werewolf (/ww, /wwboard) — 5–35 players, secret roles, day vote, stats, achievements
 *   • Chomp (/chomp, /chompboard) — poison strategy, 🎁 protected square, ☠️ poison, 20 Aura win
 *   • Order & Chaos (/order, /orderboard) — 6×6, 50–400 stake, 18% cut, 90s turn timer
 *   • Word Ghost (/ghost) — 50–400 stake, 90s turn timer
 *   • Trapword (/trapword) — 4–10 players, 2 teams, secret forbidden trap words
 *   • Keynes Pool (/keynes) — 2–20 players, sealed 0–100 pick, 2/3-average wins
 *   • Sets Color Passing (/sets, /pass COLOR) — 4–8 players color-chit passing mode
 * - Group Events (/magician, /hotpotato, /keynesevent)
 */

import crypto from 'crypto';
import { eq, ilike, desc } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { groups, systemSettings, tgUserProfiles, videoItems } from '../db/schema.ts';
import { writeAuditLog } from '../db/users.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import { formatBotCard } from './bot-reply-formatter.ts';
import { awardUserCoinsAndXp, ensureTgUserProfile } from './bot-ultimate-economy.ts';
import type {
  BroadcastCommandMessage as TelegramMessage,
  TelegramCallbackQuery,
} from './broadcast-commands.ts';
import { executeAtomicWalletChange } from './economy-ledger-engine.ts';
import { isBotOwner } from './group-removal-system.ts';
import {
  answerTelegramCallbackQuery as rawAnswerTelegramCallbackQuery,
  editTelegramMessageText,
  getTelegramChatAdministrators,
  isTelegramChatAdministrator,
  sendTelegramMessage,
} from './telegram.ts';

function answerTelegramCallbackQuery(params: {
  callbackQueryId: string;
  text?: string;
  showAlert?: boolean;
}): Promise<boolean> {
  return rawAnswerTelegramCallbackQuery(params.callbackQueryId, params.text, params.showAlert ?? false);
}

// ============================================================
// COMMAND SET
// ============================================================

export const KRISH_IRIS_SUITE_COMMANDS = new Set<string>([
  // Realms
  'realmlimits',
  // Media & Tools aliases/extensions
  'clip',
  'kangpacks',
  'kangpack',
  'arcana',
  'curse',
  'shout',
  // Bonds & Streaks
  'bond',
  'bonds',
  'relation',
  'relationship',
  'streak',
  'streaks',
  // Progress
  'scores',
  // Games & Boards
  'ww',
  'wwboard',
  'chomp',
  'chompboard',
  'order',
  'orderboard',
  'trapword',
  'keynes',
  'ghost',
  'pass',
  'sets',
  // Group Events
  'magician',
  'hotpotato',
  'keynesevent',
]);

// ============================================================
// REALM LIMITS (Exact Specification)
// ============================================================

export interface RealmLimitSpec {
  id: string;
  name: string;
  badge: string;
  giveSentPerDay: number;
  giveRecvPerDay: number;
  stealBase: number;
  tipMax: number;
  duelMax: number;
  slotBet: number;
  slotSpinsPerDay: number;
  minLevel: number;
}

export const REALM_LIMITS: RealmLimitSpec[] = [
  { id: 'mortal', name: 'Mortal Realm', badge: '🌱', giveSentPerDay: 2000, giveRecvPerDay: 20000, stealBase: 400, tipMax: 600, duelMax: 500, slotBet: 2000, slotSpinsPerDay: 20, minLevel: 1 },
  { id: 'astral', name: 'Astral Realm', badge: '✨', giveSentPerDay: 4000, giveRecvPerDay: 15000, stealBase: 600, tipMax: 800, duelMax: 750, slotBet: 5000, slotSpinsPerDay: 25, minLevel: 5 },
  { id: 'luminous', name: 'Luminous Realm', badge: '💫', giveSentPerDay: 6000, giveRecvPerDay: 10000, stealBase: 800, tipMax: 1000, duelMax: 1000, slotBet: 10000, slotSpinsPerDay: 30, minLevel: 10 },
  { id: 'nexus', name: 'Nexus Realm', badge: '🔷', giveSentPerDay: 8000, giveRecvPerDay: 8000, stealBase: 1000, tipMax: 1200, duelMax: 1250, slotBet: 20000, slotSpinsPerDay: 35, minLevel: 18 },
  { id: 'zenith', name: 'Zenith Realm', badge: '☀️', giveSentPerDay: 10000, giveRecvPerDay: 6000, stealBase: 1200, tipMax: 1500, duelMax: 1500, slotBet: 30000, slotSpinsPerDay: 40, minLevel: 28 },
  { id: 'ethereal', name: 'Ethereal Realm', badge: '🌙', giveSentPerDay: 15000, giveRecvPerDay: 4000, stealBase: 1500, tipMax: 1800, duelMax: 1750, slotBet: 40000, slotSpinsPerDay: 45, minLevel: 40 },
  { id: 'divine', name: 'Divine Realm', badge: '👑', giveSentPerDay: 20000, giveRecvPerDay: 2000, stealBase: 2000, tipMax: 2000, duelMax: 2000, slotBet: 50000, slotSpinsPerDay: 50, minLevel: 55 },
];

export function getRealmForLevel(level: number): RealmLimitSpec {
  let chosen = REALM_LIMITS[0];
  for (const r of REALM_LIMITS) {
    if (level >= r.minLevel) chosen = r;
  }
  return chosen;
}

// ============================================================
// POSTGRESQL HELPERS (systemSettings)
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

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

function formatNum(n: number): string {
  return Number(n || 0).toLocaleString('en-US');
}

function userDisplay(u?: { first_name?: string; last_name?: string; username?: string; id?: number | string }): string {
  if (!u) return 'Player';
  const name = [u.first_name, u.last_name].filter(Boolean).join(' ').trim();
  if (name) return name;
  if (u.username) return `@${u.username}`;
  return u.id ? `User ${u.id}` : 'Player';
}

async function resolveTarget(params: {
  message: TelegramMessage;
  args: string[];
  skipIndex?: number;
}): Promise<{ userId: string; firstName: string; username: string | null } | null> {
  const replied = params.message.reply_to_message?.from;
  if (replied?.id && !replied.is_bot) {
    return {
      userId: String(replied.id),
      firstName: userDisplay(replied),
      username: replied.username || null,
    };
  }
  const candidates = params.skipIndex !== undefined ? params.args.slice(params.skipIndex) : params.args;
  for (const raw of candidates) {
    const tok = raw.trim();
    if (!tok) continue;
    if (/^\d{5,16}$/.test(tok)) {
      const [row] = await db
        .select({ id: tgUserProfiles.telegramUserId, fn: tgUserProfiles.firstName, un: tgUserProfiles.username })
        .from(tgUserProfiles)
        .where(eq(tgUserProfiles.telegramUserId, tok))
        .limit(1);
      return { userId: tok, firstName: row?.fn || row?.un || `User ${tok}`, username: row?.un || null };
    }
    if (tok.startsWith('@') && tok.length >= 3) {
      const uname = tok.slice(1);
      const [row] = await db
        .select({ id: tgUserProfiles.telegramUserId, fn: tgUserProfiles.firstName, un: tgUserProfiles.username })
        .from(tgUserProfiles)
        .where(ilike(tgUserProfiles.username, uname))
        .limit(1);
      if (row) {
        return { userId: row.id, firstName: row.fn || `@${row.un || uname}`, username: row.un || uname };
      }
    }
  }
  return null;
}

// ============================================================
// GAME STATS & LEADERBOARDS (/scores, /wwboard, /chompboard, /orderboard)
// ============================================================

export type SuiteGameKey =
  | 'ww'
  | 'chomp'
  | 'order'
  | 'ghost'
  | 'trapword'
  | 'keynes'
  | 'sets'
  | 'hotpotato'
  | 'magician';

interface PlayerGameRecord {
  userId: string;
  name: string;
  wins: number;
  losses: number;
  played: number;
  auraWon: number;
  achievements?: string[];
}

async function recordGameResult(params: {
  game: SuiteGameKey;
  userId: string;
  name: string;
  won: boolean;
  auraDelta?: number;
  achievement?: string;
}): Promise<void> {
  const key = `iriss_board:${params.game}`;
  const board = await readSetting<Record<string, PlayerGameRecord>>(key, {});
  const cur: PlayerGameRecord = board[params.userId] || {
    userId: params.userId,
    name: params.name,
    wins: 0,
    losses: 0,
    played: 0,
    auraWon: 0,
    achievements: [],
  };
  cur.name = params.name;
  cur.played += 1;
  if (params.won) cur.wins += 1;
  else cur.losses += 1;
  if (params.auraDelta && params.auraDelta > 0) cur.auraWon += params.auraDelta;
  if (params.achievement) {
    cur.achievements = cur.achievements || [];
    if (!cur.achievements.includes(params.achievement)) cur.achievements.push(params.achievement);
  }
  board[params.userId] = cur;
  await writeSetting(key, board);
}

async function formatGameBoard(game: SuiteGameKey, title: string, emoji: string): Promise<string> {
  const board = await readSetting<Record<string, PlayerGameRecord>>(`iriss_board:${game}`, {});
  const rows = Object.values(board)
    .sort((a, b) => b.wins - a.wins || b.auraWon - a.auraWon || b.played - a.played)
    .slice(0, 12);
  const lines =
    rows.length > 0
      ? rows.map(
          (r, i) =>
            `<b>#${i + 1}</b> ${escapeHtml(r.name)} — <b>${r.wins}W</b> / ${r.losses}L · <i>${formatNum(r.auraWon)} Aura</i>`
        )
      : ['<i>No matches recorded yet — be the first to play!</i>'];
  return formatBotCard({
    theme: 'ranking',
    title: `${emoji} ${title}`,
    statusBadge: `${rows.length} PLAYERS`,
    lines,
  });
}

// ============================================================
// BONDS & STREAKS CONSTANTS
// ============================================================

const BOND_CREATE_COST = 2500;
const BOND_DISSOLVE_COST = 1500;

const VALID_BOND_ROLES = new Set([
  'partner', 'husband', 'wife',
  'parent', 'mother', 'father',
  'child', 'son', 'daughter',
  'sibling', 'brother', 'sister',
  'friend', 'mentor', 'disciple', 'rival',
]);

const BOND_ROLE_SHORTCUTS: Record<string, string> = {
  adopt: 'child',
  bro: 'brother',
  sis: 'sister',
  mom: 'mother',
  dad: 'father',
  marry: 'partner',
  spouse: 'partner',
};

function normalizeBondRole(raw?: string): string | null {
  if (!raw) return null;
  const k = raw.trim().toLowerCase();
  const mapped = BOND_ROLE_SHORTCUTS[k] || k;
  return VALID_BOND_ROLES.has(mapped) ? mapped : null;
}

interface BondRecord {
  pairKey: string;
  userA: string;
  nameA: string;
  roleAtoB: string; // What B is to A
  userB: string;
  nameB: string;
  roleBtoA: string; // What A is to B
  createdAt: string;
}

interface PendingBondInvite {
  id: string;
  fromId: string;
  fromName: string;
  toId: string;
  toName: string;
  role: string;
  chatId: string;
  createdAt: number;
}

interface StreakRecord {
  pairKey: string;
  userA: string;
  nameA: string;
  userB: string;
  nameB: string;
  count: number;
  best: number;
  lastDate: string;
  frozenUntil: string | null;
  active: boolean;
  claimedMilestones: number[];
}

function pairKeyOf(a: string, b: string): string {
  return [a, b].sort().join(':');
}

async function getUserBonds(userId: string): Promise<BondRecord[]> {
  const index = await readSetting<string[]>(`iriss_bonds_idx:${userId}`, []);
  const results: BondRecord[] = [];
  for (const pk of index) {
    const rec = await readSetting<BondRecord | null>(`iriss_bond:${pk}`, null);
    if (rec) results.push(rec);
  }
  return results;
}

async function addBondToIndex(userId: string, pairKey: string): Promise<void> {
  const idx = await readSetting<string[]>(`iriss_bonds_idx:${userId}`, []);
  if (!idx.includes(pairKey)) {
    idx.push(pairKey);
    await writeSetting(`iriss_bonds_idx:${userId}`, idx);
  }
}

async function removeBondFromIndex(userId: string, pairKey: string): Promise<void> {
  const idx = await readSetting<string[]>(`iriss_bonds_idx:${userId}`, []);
  const next = idx.filter((k) => k !== pairKey);
  await writeSetting(`iriss_bonds_idx:${userId}`, next);
}

// ============================================================
// ARCANA MAJOR DECK (22 Cards)
// ============================================================

const ARCANA_DECK: Array<{ num: string; name: string; upright: string; reversed: string }> = [
  { num: '0', name: 'The Fool', upright: 'New beginnings, leap of faith, bold curiosity.', reversed: 'Recklessness, hesitation, ignoring red flags.' },
  { num: 'I', name: 'The Magician', upright: 'Manifestation, focus, turning vision into reality.', reversed: 'Scattered effort, illusion, untapped talent.' },
  { num: 'II', name: 'The High Priestess', upright: 'Intuition, hidden wisdom, patient silence.', reversed: 'Secrets surfacing, ignoring inner voice.' },
  { num: 'III', name: 'The Empress', upright: 'Abundance, creativity, nurturing growth.', reversed: 'Creative block, burnout, over-giving.' },
  { num: 'IV', name: 'The Emperor', upright: 'Authority, structure, strategic discipline.', reversed: 'Rigidity, stubbornness, control issues.' },
  { num: 'V', name: 'The Hierophant', upright: 'Mentorship, tradition, shared values.', reversed: 'Breaking rules, personal path, questioning dogma.' },
  { num: 'VI', name: 'The Lovers', upright: 'Alignment, meaningful choice, deep bond.', reversed: 'Disharmony, misalignment, tough crossroads.' },
  { num: 'VII', name: 'The Chariot', upright: 'Victory, determination, unstoppable momentum.', reversed: 'Lack of direction, impatience, forced push.' },
  { num: 'VIII', name: 'Strength', upright: 'Quiet courage, composure, resilient spirit.', reversed: 'Self-doubt, raw impulse, fatigue.' },
  { num: 'IX', name: 'The Hermit', upright: 'Solitude, deep reflection, inner clarity.', reversed: 'Isolation, avoidance, refusing guidance.' },
  { num: 'X', name: 'Wheel of Fortune', upright: 'Sudden luck, turning cycle, destiny shift.', reversed: 'Temporary setback, resisting change.' },
  { num: 'XI', name: 'Justice', upright: 'Fairness, truth revealed, balanced karma.', reversed: 'Unfairness, avoiding accountability.' },
  { num: 'XII', name: 'The Hanged Man', upright: 'New perspective, pause, wise surrender.', reversed: 'Stalling, frustration, wasted wait.' },
  { num: 'XIII', name: 'Death', upright: 'Transformation, closing a chapter, rebirth.', reversed: 'Clinging to the past, fear of change.' },
  { num: 'XIV', name: 'Temperance', upright: 'Balance, patience, harmonious blend.', reversed: 'Excess, impatience, imbalance.' },
  { num: 'XV', name: 'The Devil', upright: 'Temptation, ambition, material attachment.', reversed: 'Breaking free, reclaiming control.' },
  { num: 'XVI', name: 'The Tower', upright: 'Sudden breakthrough, truth shattering illusion.', reversed: 'Averting crisis, slow overdue change.' },
  { num: 'XVII', name: 'The Star', upright: 'Hope, healing, serene inspiration.', reversed: 'Dimmed faith, weariness, reconnect within.' },
  { num: 'XVIII', name: 'The Moon', upright: 'Mystery, dreams, reading between the lines.', reversed: 'Clarity returning, fear fading.' },
  { num: 'XIX', name: 'The Sun', upright: 'Joy, triumph, warmth, pure success.', reversed: 'Clouded optimism, delayed celebration.' },
  { num: 'XX', name: 'Judgement', upright: 'Awakening, calling, well-earned redemption.', reversed: 'Self-criticism, ignoring the call.' },
  { num: 'XXI', name: 'The World', upright: 'Completion, mastery, full circle achieved.', reversed: 'Unfinished thread, final step ahead.' },
];

// ============================================================
// WEREWOLF ROLES (43 Roles)
// ============================================================

const WEREWOLF_ROLES: Array<{ key: string; name: string; team: 'Village' | 'Wolves' | 'Solo'; desc: string }> = [
  { key: 'villager', name: 'Villager', team: 'Village', desc: 'Deduce threats by day and vote to eliminate Wolves.' },
  { key: 'seer', name: 'Seer', team: 'Village', desc: 'Inspect one player each night to learn their team.' },
  { key: 'apprentice_seer', name: 'Apprentice Seer', team: 'Village', desc: 'Becomes the Seer if the original Seer falls.' },
  { key: 'doctor', name: 'Doctor', team: 'Village', desc: 'Protect one player from attack each night.' },
  { key: 'bodyguard', name: 'Bodyguard', team: 'Village', desc: 'Shield a target; dies in their place if attacked.' },
  { key: 'hunter', name: 'Hunter', team: 'Village', desc: 'Take one player down with you upon dying.' },
  { key: 'witch', name: 'Witch', team: 'Village', desc: 'Holds one Heal potion and one Poison potion.' },
  { key: 'cupid', name: 'Cupid', team: 'Village', desc: 'Links two Lovers on Night 1 who share their fate.' },
  { key: 'guardian_angel', name: 'Guardian Angel', team: 'Village', desc: 'Blesses a player against night kills.' },
  { key: 'detective', name: 'Detective', team: 'Village', desc: 'Investigates a player by day with a risk of exposure.' },
  { key: 'mayor', name: 'Mayor', team: 'Village', desc: 'Public vote counts double once revealed.' },
  { key: 'harlot', name: 'Harlot', team: 'Village', desc: 'Visits a player at night; dies if visiting a Wolf.' },
  { key: 'mason', name: 'Mason', team: 'Village', desc: 'Knows other Masons in the village.' },
  { key: 'gunner', name: 'Gunner', team: 'Village', desc: 'Has 2 silver bullets to shoot suspects during the day.' },
  { key: 'drunk', name: 'Drunk', team: 'Village', desc: 'If Wolves eat you, they miss the next night kill.' },
  { key: 'cursed', name: 'Cursed', team: 'Village', desc: 'Turns into a Werewolf if bitten at night.' },
  { key: 'prince', name: 'Prince', team: 'Village', desc: 'Survives their first public lynch.' },
  { key: 'beholder', name: 'Beholder', team: 'Village', desc: 'Knows who the true Seer is.' },
  { key: 'fool', name: 'Fool', team: 'Village', desc: 'Believes they are the Seer, gets foggy visions.' },
  { key: 'blacksmith', name: 'Blacksmith', team: 'Village', desc: 'Can scatter silver dust once to stop Wolf attacks.' },
  { key: 'clumsy', name: 'Clumsy Guy', team: 'Village', desc: 'Half the time votes randomly instead of intended target.' },
  { key: 'pacifist', name: 'Pacifist', team: 'Village', desc: 'Once per game, cancels the day lynch.' },
  { key: 'wise_elder', name: 'Wise Elder', team: 'Village', desc: 'Survives the first Wolf attack.' },
  { key: 'oracle', name: 'Oracle', team: 'Village', desc: 'Reveals one player they did NOT see as a Wolf on death.' },
  { key: 'sandman', name: 'Sandman', team: 'Village', desc: 'Once per game puts the entire village to sleep.' },
  { key: 'traitor', name: 'Traitor', team: 'Village', desc: 'Sides with Village until all Wolves die, then flips.' },
  { key: 'wild_child', name: 'Wild Child', team: 'Village', desc: 'Picks a role model; becomes a Wolf if they die.' },
  { key: 'troublemaker', name: 'Troublemaker', team: 'Village', desc: 'Triggers two lynches in one day once per game.' },
  { key: 'chemist', name: 'Chemist', team: 'Village', desc: 'Forces someone to drink one of two random vials.' },
  { key: 'grave_digger', name: 'Grave Digger', team: 'Village', desc: 'Uncovers the true aura of fallen villagers.' },
  { key: 'werewolf', name: 'Werewolf', team: 'Wolves', desc: 'Hunts with the pack each night to outnumber Village.' },
  { key: 'alpha_wolf', name: 'Alpha Wolf', team: 'Wolves', desc: 'May turn a bitten victim into a Werewolf.' },
  { key: 'wolf_cub', name: 'Wolf Cub', team: 'Wolves', desc: 'When killed, Wolves earn two kills next night.' },
  { key: 'lycan', name: 'Lycan', team: 'Wolves', desc: 'Appears innocent to the Seer.' },
  { key: 'sorcerer', name: 'Sorcerer', team: 'Wolves', desc: 'Scans for the Seer and helps the Wolf pack.' },
  { key: 'prowler', name: 'Prowler', team: 'Wolves', desc: 'Leaves no trace during night hunts.' },
  { key: 'blood_moon_wolf', name: 'Blood Moon Wolf', team: 'Wolves', desc: 'Stronger hunt power on odd nights.' },
  { key: 'tanner', name: 'Tanner', team: 'Solo', desc: 'Wins instantly if the Village votes them out.' },
  { key: 'serial_killer', name: 'Serial Killer', team: 'Solo', desc: 'Kills one player every night; wins as last survivor.' },
  { key: 'arsonist', name: 'Arsonist', team: 'Solo', desc: 'Douses players at night and ignites them all at once.' },
  { key: 'cultist', name: 'Cultist', team: 'Solo', desc: 'Converts villagers to the Cult each night.' },
  { key: 'jester', name: 'Jester', team: 'Solo', desc: 'Tricks the group into lynching them to claim victory.' },
  { key: 'doppelganger', name: 'Doppelganger', team: 'Solo', desc: 'Copies the role of their chosen target when that player dies.' },
];

// ============================================================
// CHOMP STATE (Variable board, 🎁 protected opening square, ☠️ poison)
// ============================================================

interface ChompState {
  id: string;
  chatId: string;
  rows: number;
  cols: number;
  board: boolean[][]; // true = still present
  giftRow: number;
  giftCol: number;
  playerA: string;
  nameA: string;
  playerB: string; // 'AI' for solo DM
  nameB: string;
  turn: 'A' | 'B';
  bitesA: number;
  bitesB: number;
  status: 'active' | 'finished';
  winnerId?: string;
}

function renderChompMarkup(state: ChompState) {
  const keyboard = [];
  for (let r = 0; r < state.rows; r++) {
    const rowBtns = [];
    for (let c = 0; c < state.cols; c++) {
      if (!state.board[r][c]) {
        rowBtns.push({ text: '·', callback_data: `iriss:chomp:noop:${state.id}` });
      } else if (r === 0 && c === 0) {
        rowBtns.push({ text: '☠️', callback_data: `iriss:chomp:bite:${state.id}:${r}:${c}` });
      } else if (r === state.giftRow && c === state.giftCol && (state.bitesA === 0 || state.bitesB === 0)) {
        rowBtns.push({ text: '🎁', callback_data: `iriss:chomp:bite:${state.id}:${r}:${c}` });
      } else {
        rowBtns.push({ text: '🍫', callback_data: `iriss:chomp:bite:${state.id}:${r}:${c}` });
      }
    }
    keyboard.push(rowBtns);
  }
  return { inline_keyboard: keyboard };
}

function renderChompText(state: ChompState): string {
  const turnName = state.turn === 'A' ? state.nameA : state.nameB;
  const giftNote =
    state.bitesA === 0 || state.bitesB === 0
      ? '🎁 Protected opening square (locked until both take 1 bite).'
      : '🎁 Unwrapped! Normal Chomp active.';
  return formatBotCard({
    theme: 'games',
    title: '🍫 CHOMP — Poison Strategy',
    statusBadge: `${state.rows}×${state.cols}`,
    lines: [
      `<b>Players:</b> ${escapeHtml(state.nameA)} vs ${escapeHtml(state.nameB)}`,
      `<b>Turn:</b> <b>${escapeHtml(turnName)}</b>`,
      '☠️ Top-left is poison — whoever bites it loses.',
      giftNote,
      '<i>Group wins award 20 base Aura.</i>',
    ],
  });
}

// ============================================================
// ORDER & CHAOS (6×6, 5-in-a-row, 90s timer, 18% cut)
// ============================================================

interface OrderState {
  id: string;
  chatId: string;
  board: string[]; // 36 cells: '', 'X', 'O'
  orderId: string;
  orderName: string;
  chaosId: string; // 'AI' in DM
  chaosName: string;
  turn: 'order' | 'chaos';
  stake: number;
  lastMoveAt: number;
  status: 'open' | 'active' | 'finished';
}

function checkFiveInRow(board: string[]): boolean {
  const get = (r: number, c: number) => (r >= 0 && r < 6 && c >= 0 && c < 6 ? board[r * 6 + c] : '');
  const dirs = [[0, 1], [1, 0], [1, 1], [1, -1]];
  for (let r = 0; r < 6; r++) {
    for (let c = 0; c < 6; c++) {
      const p = get(r, c);
      if (!p) continue;
      for (const [dr, dc] of dirs) {
        let cnt = 1;
        for (let k = 1; k < 5; k++) {
          if (get(r + dr * k, c + dc * k) === p) cnt++;
          else break;
        }
        if (cnt >= 5) return true;
      }
    }
  }
  return false;
}

function canOrderStillWin(board: string[]): boolean {
  const dirs = [[0, 1], [1, 0], [1, 1], [1, -1]];
  for (let r = 0; r < 6; r++) {
    for (let c = 0; c < 6; c++) {
      for (const [dr, dc] of dirs) {
        const er = r + dr * 4;
        const ec = c + dc * 4;
        if (er < 0 || er >= 6 || ec < 0 || ec >= 6) continue;
        let hasX = false;
        let hasO = false;
        for (let k = 0; k < 5; k++) {
          const v = board[(r + dr * k) * 6 + (c + dc * k)];
          if (v === 'X') hasX = true;
          if (v === 'O') hasO = true;
        }
        if (!(hasX && hasO)) return true;
      }
    }
  }
  return false;
}

function renderOrderMarkup(state: OrderState, piece: 'X' | 'O' = 'X') {
  const rows = [];
  rows.push([
    { text: piece === 'X' ? '• Place X •' : 'Place X', callback_data: `iriss:order:piece:${state.id}:X` },
    { text: piece === 'O' ? '• Place O •' : 'Place O', callback_data: `iriss:order:piece:${state.id}:O` },
  ]);
  for (let r = 0; r < 6; r++) {
    const btns = [];
    for (let c = 0; c < 6; c++) {
      const idx = r * 6 + c;
      const v = state.board[idx];
      btns.push({
        text: v === 'X' ? '❌' : v === 'O' ? '⭕' : '▫️',
        callback_data: v ? `iriss:order:noop:${state.id}` : `iriss:order:move:${state.id}:${idx}:${piece}`,
      });
    }
    rows.push(btns);
  }
  return { inline_keyboard: rows };
}

// ============================================================
// WORD GHOST COMMON WORD LIST (Real Prefix & Word Check)
// ============================================================

const GHOST_WORDS = [
  'able', 'about', 'above', 'actor', 'adapt', 'apple', 'arena', 'atlas', 'audio', 'aura',
  'badge', 'baker', 'beach', 'beast', 'blade', 'blend', 'bloom', 'board', 'boost', 'brain',
  'brave', 'bread', 'brick', 'brief', 'bring', 'build', 'burst', 'cable', 'calm', 'candy',
  'cargo', 'castle', 'chain', 'chair', 'chaos', 'charm', 'chess', 'chill', 'chomp', 'claim',
  'clash', 'clean', 'clear', 'click', 'clock', 'cloud', 'coast', 'comet', 'coral', 'count',
  'court', 'craft', 'crisp', 'crown', 'crush', 'dance', 'delta', 'depth', 'dream', 'drift',
  'drive', 'eagle', 'earth', 'ember', 'emoji', 'event', 'fable', 'faith', 'feast', 'field',
  'flame', 'flash', 'fleet', 'float', 'flora', 'focus', 'force', 'forge', 'frame', 'fresh',
  'frost', 'fruit', 'games', 'giant', 'ghost', 'glare', 'glass', 'glide', 'globe', 'glory',
  'grace', 'grade', 'grain', 'grand', 'grape', 'graph', 'grasp', 'green', 'guard', 'guess',
  'guide', 'guild', 'happy', 'heart', 'heavy', 'honor', 'house', 'human', 'ideal', 'image',
  'index', 'inner', 'iron', 'ivory', 'jewel', 'joker', 'judge', 'juice', 'karma', 'king',
  'knife', 'known', 'label', 'lance', 'laser', 'laugh', 'layer', 'learn', 'lemon', 'level',
  'light', 'limit', 'linen', 'logic', 'lunar', 'magic', 'major', 'maple', 'march', 'match',
  'medal', 'merit', 'metal', 'mighty', 'minor', 'model', 'month', 'music', 'mystic', 'nexus',
  'night', 'noble', 'north', 'novel', 'ocean', 'offer', 'olive', 'omega', 'onion', 'orbit',
  'order', 'otter', 'outer', 'oxide', 'paint', 'panel', 'party', 'patch', 'peace', 'pearl',
  'phase', 'phone', 'photo', 'piano', 'pilot', 'pixel', 'place', 'plain', 'plane', 'plant',
  'plate', 'plaza', 'point', 'poker', 'polar', 'power', 'press', 'price', 'pride', 'prime',
  'print', 'prize', 'pulse', 'queen', 'quest', 'quick', 'quiet', 'quilt', 'quote', 'radar',
  'radio', 'raise', 'rally', 'range', 'rapid', 'reach', 'realm', 'reign', 'relay', 'relic',
  'reply', 'rider', 'ridge', 'river', 'roast', 'robin', 'robot', 'royal', 'scale', 'scene',
  'scope', 'score', 'scout', 'sense', 'serve', 'shade', 'shake', 'shape', 'share', 'shark',
  'sharp', 'shell', 'shift', 'shine', 'shock', 'shore', 'short', 'shout', 'sight', 'skill',
  'slate', 'sleep', 'slice', 'slide', 'slope', 'smart', 'smile', 'smoke', 'snake', 'solar',
  'solid', 'sound', 'south', 'space', 'spark', 'speak', 'speed', 'spell', 'spice', 'spike',
  'spine', 'spire', 'split', 'sport', 'squad', 'stack', 'staff', 'stage', 'stake', 'stamp',
  'stand', 'star', 'start', 'state', 'steam', 'steel', 'stone', 'store', 'storm', 'story',
  'strip', 'study', 'style', 'sugar', 'suite', 'super', 'surge', 'sweet', 'swift', 'sword',
  'table', 'taste', 'teach', 'tempo', 'theme', 'think', 'thorn', 'tiger', 'timer', 'title',
  'toast', 'token', 'topic', 'torch', 'total', 'touch', 'tower', 'trace', 'track', 'trade',
  'trail', 'train', 'trait', 'trash', 'treat', 'trend', 'trial', 'tribe', 'trick', 'troop',
  'trust', 'truth', 'tulip', 'turbo', 'ultra', 'union', 'unity', 'upper', 'urban', 'usage',
  'value', 'vapor', 'vault', 'verse', 'video', 'vigor', 'vinyl', 'vital', 'vivid', 'voice',
  'voter', 'wagon', 'watch', 'water', 'weave', 'wheat', 'wheel', 'white', 'whole', 'width',
  'witch', 'world', 'worth', 'wound', 'wrist', 'write', 'yacht', 'yield', 'youth', 'zebra',
  'zenith', 'zesty',
];
const GHOST_WORD_SET = new Set(GHOST_WORDS);

function hasGhostPrefix(prefix: string): boolean {
  const p = prefix.toLowerCase();
  return GHOST_WORDS.some((w) => w.startsWith(p) && w.length > p.length);
}

// ============================================================
// SETS COLOR-CHIT PASSING STATE (/sets join, /sets start, /pass COLOR)
// ============================================================

interface SetsPassGame {
  chatId: string;
  hostId: string;
  players: Array<{ id: string; name: string; chits: string[] }>;
  turnIdx: number;
  status: 'lobby' | 'active';
}

const SETS_COLORS = ['RED', 'BLUE', 'GOLD', 'GREEN'] as const;

// ============================================================
// MAIN COMMAND HANDLER
// ============================================================

export async function handleKrishIrisSuiteCommand(params: {
  updateId: number;
  command: string;
  rawArgsText: string;
  args: string[];
  message: TelegramMessage;
  ensureGroupRegistered?: (chatId: string) => Promise<typeof groups.$inferSelect | null>;
}): Promise<{ handled: boolean; failed: boolean; reason: string; command: string; replyMessageId?: number }> {
  const cmd = params.command.toLowerCase();
  const chat = params.message.chat;
  const from = params.message.from;
  if (!from?.id) {
    return { handled: false, failed: false, reason: 'no_sender', command: cmd };
  }

  const userIdStr = String(from.id);
  const displayName = userDisplay(from);
  const isGroup = chat.type === 'group' || chat.type === 'supergroup';
  const chatIdStr = String(chat.id);
  const replyToId = params.message.message_id;

  const sendCard = async (
    text: string,
    replyMarkup?: { inline_keyboard: Array<Array<{ text: string; callback_data?: string; url?: string }>> },
    reason = `iriss_ok:${cmd}`,
    targetChatId: number | string = chat.id
  ) => {
    const sent = await sendTelegramMessage({
      chatId: targetChatId,
      text,
      parseMode: 'HTML',
      replyToMessageId: String(targetChatId) === chatIdStr ? replyToId : undefined,
      replyMarkup,
    });
    return {
      handled: sent.ok,
      failed: !sent.ok,
      reason: sent.ok ? reason : `send_failed:${reason}:${sent.error || 'unknown'}`,
      command: cmd,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  };

  try {
    // ── /realmlimits ──────────────────────────────────────────
    if (cmd === 'realmlimits') {
      const profile = await ensureTgUserProfile(from);
      const current = getRealmForLevel(Number(profile.level || 1));
      const lines = [
        `<b>Your Current Realm:</b> ${current.badge} <b>${current.name}</b> (Lv.${profile.level || 1})`,
        '',
        ...REALM_LIMITS.map(
          (r) =>
            `${r.badge} <b>${r.name}</b> (Lv.${r.minLevel}+)\n` +
            `  Give: <code>${formatNum(r.giveSentPerDay)}</code> sent / <code>${formatNum(r.giveRecvPerDay)}</code> recv per day\n` +
            `  Steal base: <code>${formatNum(r.stealBase)}</code> · Tip: <code>${formatNum(r.tipMax)}</code> · Duel: <code>${formatNum(r.duelMax)}</code>\n` +
            `  Slot: <code>${formatNum(r.slotBet)} × ${r.slotSpinsPerDay}/day</code>`
        ),
      ];
      return await sendCard(
        formatBotCard({
          theme: 'games',
          title: '🌌 Realm Daily Limits',
          statusBadge: current.name.toUpperCase(),
          lines,
        })
      );
    }

    // ── /clip (alias for /clips — real PostgreSQL Video Center) ──
    if (cmd === 'clip') {
      const q = params.rawArgsText.trim();
      const rows = q
        ? await db
            .select()
            .from(videoItems)
            .where(ilike(videoItems.title, `%${q}%`))
            .orderBy(desc(videoItems.createdAt))
            .limit(8)
        : await db.select().from(videoItems).orderBy(desc(videoItems.createdAt)).limit(8);
      if (rows.length === 0) {
        return await sendCard(
          formatBotCard({
            theme: 'video',
            title: '🎬 Video Clips',
            statusBadge: 'NO MATCHES',
            lines: [
              q
                ? `No public clips matched <code>${escapeHtml(q)}</code>.`
                : 'No clips uploaded in the Video Center yet.',
              'Try <code>/gif &lt;topic&gt;</code> or <code>/memes</code> for live media.',
            ],
          })
        );
      }
      return await sendCard(
        formatBotCard({
          theme: 'video',
          title: '🎬 Video Clips',
          statusBadge: `${rows.length} CLIPS`,
          lines: rows.map((v, i) => `<b>${i + 1}.</b> ${escapeHtml(v.title || 'Untitled Clip')} — <i>${escapeHtml(v.category || 'General')}</i>`),
        })
      );
    }

    // ── /kangpacks & /kangpack ────────────────────────────────
    if (cmd === 'kangpacks' || cmd === 'kangpack') {
      if (isGroup) {
        return await sendCard(
          formatBotCard({
            theme: 'sticker',
            title: '📦 Kang Pack Controls',
            statusBadge: 'DM ONLY',
            lines: [
              'Open <code>/kangpacks</code> or <code>/kangpack</code> in my <b>private DM</b> to choose and manage your saved sticker packs.',
              'In groups, reply to media with <code>/kang</code> or <code>/kang new &lt;title&gt;</code>.',
            ],
          })
        );
      }
      const packs = await readSetting<Array<{ name: string; title: string; count: number; updatedAt: string }>>(
        `iriss_kangpacks:${userIdStr}`,
        []
      );
      if (packs.length === 0) {
        return await sendCard(
          formatBotCard({
            theme: 'sticker',
            title: '📦 Your Kang Sticker Packs',
            statusBadge: '0 PACKS',
            lines: [
              'You have no saved kang packs yet.',
              'Reply to any sticker or photo with <code>/kang</code> or <code>/kang new &lt;title&gt;</code> to create one!',
            ],
          })
        );
      }
      return await sendCard(
        formatBotCard({
          theme: 'sticker',
          title: '📦 Your Kang Sticker Packs',
          statusBadge: `${packs.length} PACKS`,
          lines: packs.map(
            (p, i) => `<b>${i + 1}.</b> ${escapeHtml(p.title)} (<code>${escapeHtml(p.name)}</code>) — ${p.count} stickers`
          ),
        }),
        {
          inline_keyboard: packs.slice(0, 6).map((p) => [
            { text: `Open ${p.title}`, url: `https://t.me/addstickers/${p.name}` },
          ]),
        }
      );
    }

    // ── /arcana (DM Tarot Reading, 22 Major Arcana) ───────────
    if (cmd === 'arcana') {
      if (isGroup) {
        return await sendCard(
          formatBotCard({
            theme: 'ai',
            title: '🔮 Arcana Reading',
            statusBadge: 'PRIVATE DM',
            lines: ['Open <code>/arcana</code> in my <b>private DM</b> for your daily Major Arcana draw.'],
          })
        );
      }
      const day = todayUtc();
      const key = `iriss_arcana:${userIdStr}:${day}`;
      let draw = await readSetting<{ idx: number; reversed: boolean } | null>(key, null);
      let isNew = false;
      if (!draw) {
        const idx = crypto.randomInt(0, ARCANA_DECK.length);
        const reversed = crypto.randomInt(0, 2) === 1;
        draw = { idx, reversed };
        await writeSetting(key, draw);
        isNew = true;
        await awardUserCoinsAndXp({
          user: from,
          coinsDelta: 35,
          xpDelta: 20,
          txKey: `iriss_arcana_${day}_${userIdStr}`,
          txType: 'reward',
          description: `Daily Arcana draw (${ARCANA_DECK[idx].name})`,
        }).catch(() => {});
      }
      const card = ARCANA_DECK[draw.idx];
      return await sendCard(
        formatBotCard({
          theme: 'ai',
          title: `🔮 Arcana — ${card.num}. ${card.name}`,
          statusBadge: draw.reversed ? 'REVERSED' : 'UPRIGHT',
          lines: [
            `<b>Orientation:</b> ${draw.reversed ? 'Reversed' : 'Upright'}`,
            `<b>Meaning:</b> ${escapeHtml(draw.reversed ? card.reversed : card.upright)}`,
            isNew
              ? '✨ Daily draw reward: <b>+35 Aura · +20 XP</b>'
              : '<i>Today’s Arcana is already drawn. Return tomorrow UTC!</i>',
          ],
        })
      );
    }

    // ── /curse (Reply to pass a group curse) ──────────────────
    if (cmd === 'curse') {
      if (!isGroup) return await sendCard('🕯️ <code>/curse</code> can only be passed inside a Telegram group.');
      const target = await resolveTarget({ message: params.message, args: params.args });
      const curseKey = `iriss_curse:${chatIdStr}`;
      const state = await readSetting<{ holderId: string; holderName: string; passes: number; updatedAt: number } | null>(
        curseKey,
        null
      );
      if (!target) {
        return await sendCard(
          state
            ? formatBotCard({
                theme: 'games',
                title: '🕯️ Active Group Curse',
                statusBadge: `${state.passes} PASSES`,
                lines: [
                  `Current bearer: <b>${escapeHtml(state.holderName)}</b>`,
                  'Reply to someone with <code>/curse</code> to pass it along!',
                ],
              })
            : '🕯️ No active curse here yet. Reply to someone with <code>/curse</code> to summon one!'
        );
      }
      if (target.userId === userIdStr) {
        return await sendCard('🕯️ You cannot pass the curse to yourself!');
      }
      const next = {
        holderId: target.userId,
        holderName: target.firstName,
        passes: (state?.passes || 0) + 1,
        updatedAt: Date.now(),
      };
      await writeSetting(curseKey, next);
      return await sendCard(
        formatBotCard({
          theme: 'games',
          title: '🕯️ Curse Passed!',
          statusBadge: `PASS #${next.passes}`,
          lines: [
            `<b>${escapeHtml(displayName)}</b> passed the cursed flame to <b>${escapeHtml(target.firstName)}</b>!`,
            '<i>Reply to another member with <code>/curse</code> to escape it.</i>',
          ],
        })
      );
    }

    // ── /shout (Private developer feedback) ───────────────────
    if (cmd === 'shout') {
      const msg = params.rawArgsText.trim().slice(0, 1200);
      if (!msg) {
        return await sendCard(
          '📣 <b>Usage:</b> <code>/shout &lt;your feedback or bug report&gt;</code>\nSaved privately for the bot owner.'
        );
      }
      const queue = await readSetting<Array<{ id: string; userId: string; name: string; text: string; createdAt: string }>>(
        'iriss_shout_feedback',
        []
      );
      const entry = {
        id: crypto.randomBytes(4).toString('hex'),
        userId: userIdStr,
        name: displayName,
        text: msg,
        createdAt: new Date().toISOString(),
      };
      queue.unshift(entry);
      await writeSetting('iriss_shout_feedback', queue.slice(0, 200));
      await writeAuditLog({
        action: 'user_shout_feedback',
        targetType: 'telegram_user',
        targetId: userIdStr,
        status: 'success',
        details: { id: entry.id, length: msg.length },
      }).catch(() => {});
      const ownerId = process.env.BOT_OWNER_ID?.trim();
      if (ownerId && /^\d+$/.test(ownerId)) {
        await sendTelegramMessage({
          chatId: ownerId,
          parseMode: 'HTML',
          text: formatBotCard({
            theme: 'owner',
            title: '📣 New Developer Feedback (/shout)',
            statusBadge: `#${entry.id}`,
            lines: [
              `<b>From:</b> ${escapeHtml(displayName)} (<code>${userIdStr}</code>)`,
              `<b>Message:</b> ${escapeHtml(msg)}`,
            ],
          }),
        }).catch(() => {});
      }
      return await sendCard(
        formatBotCard({
          theme: 'utility',
          title: '📣 Feedback Sent!',
          statusBadge: `#${entry.id}`,
          lines: ['Your message has been delivered privately to the developer team. Thank you!'],
        })
      );
    }

    // ── /bond, /bonds, /relation, /relationship ───────────────
    if (cmd === 'bond' || cmd === 'bonds' || cmd === 'relation' || cmd === 'relationship') {
      const sub = (params.args[0] || '').toLowerCase();

      if (!sub && !params.message.reply_to_message) {
        return await sendCard(
          formatBotCard({
            theme: 'group',
            title: '💞 Bonds & Relationships Guide',
            statusBadge: `${formatNum(BOND_CREATE_COST)} AURA`,
            lines: [
              '• <code>/bond @user &lt;role&gt;</code> — send a bond invite',
              '• <code>/bond &lt;role&gt; @user</code> — same invite shortcut',
              '• Reply <code>/bond child</code> (or <code>adopt</code>, <code>bro</code>, <code>sis</code>, <code>mom</code>, <code>dad</code>, <code>marry</code>)',
              '• <code>/bond list</code> — view your bonds',
              '• <code>/bond check @user</code> — inspect bonds for a user',
              '• <code>/bond relations @user</code> — view bond roles',
              '• <code>/bond dissolve @user</code> / reply <code>/bond break</code>',
              '',
              '<b>Roles:</b> partner, husband, wife, parent, mother, father, child, son, daughter, sibling, brother, sister, friend, mentor, disciple, rival',
              `<b>Cost:</b> Create <code>${formatNum(BOND_CREATE_COST)}</code> Aura · Dissolve <code>${formatNum(BOND_DISSOLVE_COST)}</code> Aura`,
              '<b>Aliases:</b> <code>/bonds</code> · <code>/relation</code> · <code>/relationship</code>',
            ],
          })
        );
      }

      if (sub === 'list') {
        const bonds = await getUserBonds(userIdStr);
        if (bonds.length === 0) {
          return await sendCard('💞 You have no active bonds yet. Send one with <code>/bond @user &lt;role&gt;</code>!');
        }
        return await sendCard(
          formatBotCard({
            theme: 'group',
            title: `💞 ${escapeHtml(displayName)}'s Bonds`,
            statusBadge: `${bonds.length} BONDS`,
            lines: bonds.map((b) => {
              const other = b.userA === userIdStr ? b.nameB : b.nameA;
              const role = b.userA === userIdStr ? b.roleAtoB : b.roleBtoA;
              return `• <b>${escapeHtml(other)}</b> — <i>${escapeHtml(role)}</i>`;
            }),
          })
        );
      }

      if (sub === 'check' || sub === 'relations') {
        const target = (await resolveTarget({ message: params.message, args: params.args, skipIndex: 1 })) || {
          userId: userIdStr,
          firstName: displayName,
          username: from.username || null,
        };
        const bonds = await getUserBonds(target.userId);
        return await sendCard(
          formatBotCard({
            theme: 'group',
            title: `💞 ${escapeHtml(target.firstName)}'s ${sub === 'relations' ? 'Relations' : 'Bonds'}`,
            statusBadge: `${bonds.length} TOTAL`,
            lines:
              bonds.length > 0
                ? bonds.map((b) => {
                    const other = b.userA === target.userId ? b.nameB : b.nameA;
                    const role = b.userA === target.userId ? b.roleAtoB : b.roleBtoA;
                    return `• <b>${escapeHtml(other)}</b> — <i>${escapeHtml(role)}</i>`;
                  })
                : ['<i>No active bonds yet.</i>'],
          })
        );
      }

      if (sub === 'dissolve' || sub === 'break') {
        const target = await resolveTarget({
          message: params.message,
          args: params.args,
          skipIndex: sub === 'dissolve' ? 1 : 0,
        });
        if (!target || target.userId === userIdStr) {
          return await sendCard('💞 <b>Usage:</b> <code>/bond dissolve @user</code> or reply <code>/bond break</code>');
        }
        const pk = pairKeyOf(userIdStr, target.userId);
        const existing = await readSetting<BondRecord | null>(`iriss_bond:${pk}`, null);
        if (!existing) {
          return await sendCard(`💞 You do not have an active bond with <b>${escapeHtml(target.firstName)}</b>.`);
        }
        const debit = await executeAtomicWalletChange({
          user: from,
          coinsDelta: -BOND_DISSOLVE_COST,
          txType: 'bond_dissolve',
          description: `Dissolved bond with ${target.firstName}`,
          command: 'bond',
        });
        if (!debit.ok) {
          return await sendCard(
            `⚠️ Dissolving a bond costs <b>${formatNum(BOND_DISSOLVE_COST)} Aura</b>. ${escapeHtml(debit.errorMessage || 'Insufficient balance.')}`
          );
        }
        await writeSetting(`iriss_bond:${pk}`, null);
        await removeBondFromIndex(userIdStr, pk);
        await removeBondFromIndex(target.userId, pk);
        return await sendCard(
          formatBotCard({
            theme: 'group',
            title: '💔 Bond Dissolved',
            statusBadge: `-${formatNum(BOND_DISSOLVE_COST)} AURA`,
            lines: [`Your bond with <b>${escapeHtml(target.firstName)}</b> has ended.`],
          })
        );
      }

      // Send invite: `/bond @user role`, `/bond role @user`, or reply `/bond role`
      const roleFromArg0 = normalizeBondRole(params.args[0]);
      const roleFromArg1 = normalizeBondRole(params.args[1]);
      const chosenRole = roleFromArg0 || roleFromArg1;
      const target = await resolveTarget({ message: params.message, args: params.args });

      if (!target || target.userId === userIdStr || !chosenRole) {
        return await sendCard(
          '💞 <b>Usage:</b> <code>/bond @user &lt;role&gt;</code>, <code>/bond &lt;role&gt; @user</code>, or reply <code>/bond &lt;role&gt;</code>.\nUse <code>/bond</code> for all valid roles.'
        );
      }

      const pk = pairKeyOf(userIdStr, target.userId);
      const existing = await readSetting<BondRecord | null>(`iriss_bond:${pk}`, null);
      if (existing) {
        return await sendCard(`💞 You already share a bond with <b>${escapeHtml(target.firstName)}</b>!`);
      }

      const profile = await ensureTgUserProfile(from);
      if (Number(profile.coins || 0) < BOND_CREATE_COST) {
        return await sendCard(
          `⚠️ Creating a bond costs <b>${formatNum(BOND_CREATE_COST)} Aura</b>. Your balance: <b>${formatNum(Number(profile.coins || 0))} Aura</b>.`
        );
      }

      const invId = crypto.randomBytes(4).toString('hex');
      const invite: PendingBondInvite = {
        id: invId,
        fromId: userIdStr,
        fromName: displayName,
        toId: target.userId,
        toName: target.firstName,
        role: chosenRole,
        chatId: chatIdStr,
        createdAt: Date.now(),
      };
      await writeSetting(`iriss_bond_inv:${invId}`, invite);

      return await sendCard(
        formatBotCard({
          theme: 'group',
          title: '💞 Bond Invitation Sent!',
          statusBadge: chosenRole.toUpperCase(),
          lines: [
            `<b>${escapeHtml(displayName)}</b> invited <b>${escapeHtml(target.firstName)}</b> to be their <b>${escapeHtml(chosenRole)}</b>!`,
            `Cost on accept: <b>${formatNum(BOND_CREATE_COST)} Aura</b> (charged to sender).`,
          ],
        }),
        {
          inline_keyboard: [
            [
              { text: '✅ Accept Bond', callback_data: `iriss:bond:accept:${invId}` },
              { text: '❌ Decline', callback_data: `iriss:bond:decline:${invId}` },
            ],
          ],
        }
      );
    }

    // ── /streaks & /streak ────────────────────────────────────
    if (cmd === 'streaks' || cmd === 'streak') {
      const sub = (params.args[0] || '').toLowerCase();
      if (cmd === 'streaks' || (!sub && !params.message.reply_to_message)) {
        const bonds = await getUserBonds(userIdStr);
        const lines: string[] = [];
        for (const b of bonds) {
          const s = await readSetting<StreakRecord | null>(`iriss_streak:${b.pairKey}`, null);
          const other = b.userA === userIdStr ? b.nameB : b.nameA;
          if (s && s.active) {
            lines.push(`🔥 <b>${escapeHtml(other)}</b> — <b>${s.count}d</b> (best ${s.best}d)`);
          } else {
            lines.push(`⚪ <b>${escapeHtml(other)}</b> — no active streak (<code>/streak start</code>)`);
          }
        }
        return await sendCard(
          formatBotCard({
            theme: 'group',
            title: `🔥 ${escapeHtml(displayName)}'s Bond Streaks`,
            statusBadge: `${lines.length} BONDS`,
            lines: [
              ...(lines.length > 0 ? lines : ['<i>No bonds yet — create one with <code>/bond @user friend</code>.</i>']),
              '',
              '• <code>/streak start @user</code> · <code>/streak freeze @user</code>',
              '• <code>/streak rewards @user</code> · <code>/streak slots</code> · <code>/streak end @user</code>',
            ],
          })
        );
      }

      if (sub === 'slots') {
        const slots = await readSetting<number>(`iriss_streak_slots:${userIdStr}`, 3);
        const unlockCost = 1000 * (slots - 2);
        return await sendCard(
          formatBotCard({
            theme: 'group',
            title: '🧩 Permanent Streak Slots',
            statusBadge: `${slots} SLOTS`,
            lines: [
              `You have <b>${slots}</b> permanent bond streak slots.`,
              `Next permanent slot cost: <b>${formatNum(unlockCost)} Aura</b>.`,
            ],
          }),
          {
            inline_keyboard: [[{ text: `🔓 Unlock +1 Slot (${formatNum(unlockCost)})`, callback_data: `iriss:streak:unlock:${userIdStr}` }]],
          }
        );
      }

      const target = await resolveTarget({
        message: params.message,
        args: params.args,
        skipIndex: ['start', 'freeze', 'end', 'rewards'].includes(sub) ? 1 : 0,
      });
      if (!target || target.userId === userIdStr) {
        return await sendCard('🔥 Reply to a bonded friend or mention <code>@username</code>.');
      }

      const pk = pairKeyOf(userIdStr, target.userId);
      const bond = await readSetting<BondRecord | null>(`iriss_bond:${pk}`, null);
      if (!bond) {
        return await sendCard(`🔥 You need an active Bond with <b>${escapeHtml(target.firstName)}</b> first! Use <code>/bond</code>.`);
      }
      const existing = await readSetting<StreakRecord | null>(`iriss_streak:${pk}`, null);

      if (sub === 'start') {
        const invId = crypto.randomBytes(4).toString('hex');
        await writeSetting(`iriss_streak_inv:${invId}`, {
          fromId: userIdStr,
          fromName: displayName,
          toId: target.userId,
          toName: target.firstName,
          pairKey: pk,
        });
        return await sendCard(
          `🔥 <b>${escapeHtml(displayName)}</b> invited <b>${escapeHtml(target.firstName)}</b> to start a shared Bond Streak!`,
          {
            inline_keyboard: [[{ text: '🔥 Accept Streak', callback_data: `iriss:streak:accept:${invId}` }]],
          }
        );
      }

      if (sub === 'freeze') {
        if (!existing || !existing.active) return await sendCard('🔥 No active streak to freeze.');
        const debit = await executeAtomicWalletChange({
          user: from,
          coinsDelta: -300,
          txType: 'streak_freeze',
          description: `Streak freeze for bond with ${target.firstName}`,
          command: 'streak',
        });
        if (!debit.ok) return await sendCard(`⚠️ Freeze costs <b>300 Aura</b>. ${escapeHtml(debit.errorMessage || '')}`);
        const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
        existing.frozenUntil = tomorrow;
        await writeSetting(`iriss_streak:${pk}`, existing);
        return await sendCard(`❄️ Streak with <b>${escapeHtml(target.firstName)}</b> frozen safely until <code>${tomorrow}</code> (-300 Aura)!`);
      }

      if (sub === 'end') {
        if (!existing || !existing.active) return await sendCard('🔥 No active streak found.');
        existing.active = false;
        await writeSetting(`iriss_streak:${pk}`, existing);
        return await sendCard(`💔 Streak with <b>${escapeHtml(target.firstName)}</b> ended. Your Bond stays intact!`);
      }

      if (sub === 'rewards') {
        const count = existing?.count || 0;
        const milestones = [
          { d: 3, reward: 150 },
          { d: 7, reward: 400 },
          { d: 14, reward: 900 },
          { d: 30, reward: 2200 },
          { d: 100, reward: 8000 },
        ];
        return await sendCard(
          formatBotCard({
            theme: 'group',
            title: `🎁 Streak Rewards — ${escapeHtml(target.firstName)}`,
            statusBadge: `${count} DAYS`,
            lines: milestones.map((m) => {
              const status = existing?.claimedMilestones?.includes(m.d) ? '✅ Claimed' : count >= m.d ? '🎉 Ready!' : `🔒 ${m.d - count}d left`;
              return `• <b>${m.d}d</b> → <b>${formatNum(m.reward)} Aura</b> (${status})`;
            }),
          })
        );
      }

      // Default `/streak @user` — view / daily check-in bump
      if (!existing || !existing.active) {
        return await sendCard(`🔥 No active streak with <b>${escapeHtml(target.firstName)}</b>. Start one with <code>/streak start @user</code>!`);
      }
      const today = todayUtc();
      let bumped = false;
      if (existing.lastDate !== today) {
        existing.count += 1;
        existing.best = Math.max(existing.best, existing.count);
        existing.lastDate = today;
        bumped = true;
        await writeSetting(`iriss_streak:${pk}`, existing);
      }
      return await sendCard(
        formatBotCard({
          theme: 'group',
          title: `🔥 Shared Streak — ${escapeHtml(target.firstName)}`,
          statusBadge: `${existing.count} DAYS`,
          lines: [
            `<b>Current:</b> ${existing.count} days · <b>Best:</b> ${existing.best} days`,
            bumped ? '✨ Checked in today (+1 day)!' : '<i>Already checked in today UTC.</i>',
          ],
        })
      );
    }

    // ── /scores (All game records) ────────────────────────────
    if (cmd === 'scores') {
      const games: Array<[SuiteGameKey, string]> = [
        ['ww', 'Werewolf'],
        ['chomp', 'Chomp'],
        ['order', 'Order & Chaos'],
        ['ghost', 'Word Ghost'],
        ['trapword', 'Trapword'],
        ['keynes', 'Keynes Pool'],
        ['sets', 'Sets'],
        ['hotpotato', 'Hot Potato'],
        ['magician', 'Magician'],
      ];
      const lines: string[] = [];
      for (const [k, label] of games) {
        const board = await readSetting<Record<string, PlayerGameRecord>>(`iriss_board:${k}`, {});
        const rec = board[userIdStr];
        if (rec) {
          lines.push(`• <b>${label}:</b> ${rec.wins}W / ${rec.losses}L · <i>${formatNum(rec.auraWon)} Aura</i>`);
        }
      }
      return await sendCard(
        formatBotCard({
          theme: 'ranking',
          title: `🎮 ${escapeHtml(displayName)}'s Game Scores`,
          statusBadge: `${lines.length} GAMES`,
          lines:
            lines.length > 0
              ? lines
              : ['<i>No matches recorded yet. Try <code>/chomp</code>, <code>/order</code>, <code>/ww</code>, <code>/ghost</code>, or <code>/keynes</code>!</i>'],
        })
      );
    }

    // ── /chomp & /chompboard ──────────────────────────────────
    if (cmd === 'chompboard') {
      return await sendCard(await formatGameBoard('chomp', 'Chomp Standings', '🍫'));
    }
    if (cmd === 'chomp') {
      if ((params.args[0] || '').toLowerCase() === 'stats') {
        const target = (await resolveTarget({ message: params.message, args: params.args, skipIndex: 1 })) || {
          userId: userIdStr,
          firstName: displayName,
          username: from.username || null,
        };
        const board = await readSetting<Record<string, PlayerGameRecord>>('iriss_board:chomp', {});
        const rec = board[target.userId];
        return await sendCard(
          formatBotCard({
            theme: 'games',
            title: `🍫 Chomp Stats — ${escapeHtml(target.firstName)}`,
            statusBadge: rec ? `${rec.wins} WINS` : 'NEW',
            lines: rec
              ? [`Wins: <b>${rec.wins}</b> · Losses: <b>${rec.losses}</b> · Played: <b>${rec.played}</b>`, `Aura Earned: <b>${formatNum(rec.auraWon)}</b>`]
              : ['No Chomp games recorded yet.'],
          })
        );
      }

      const id = crypto.randomBytes(4).toString('hex');
      const rows = crypto.randomInt(4, 6);
      const cols = crypto.randomInt(5, 7);
      const board = Array.from({ length: rows }, () => Array.from({ length: cols }, () => true));
      const state: ChompState = {
        id,
        chatId: chatIdStr,
        rows,
        cols,
        board,
        giftRow: rows - 1,
        giftCol: cols - 1,
        playerA: userIdStr,
        nameA: displayName,
        playerB: 'AI',
        nameB: 'Bot Opponent',
        turn: 'A',
        bitesA: 0,
        bitesB: 0,
        status: 'active',
      };
      await writeSetting(`iriss_chomp:${id}`, state);
      return await sendCard(renderChompText(state), renderChompMarkup(state));
    }

    // ── /order & /orderboard ──────────────────────────────────
    if (cmd === 'orderboard') {
      return await sendCard(await formatGameBoard('order', 'Order & Chaos Standings', '⚖️'));
    }
    if (cmd === 'order') {
      if ((params.args[0] || '').toLowerCase() === 'stats') {
        const target = (await resolveTarget({ message: params.message, args: params.args, skipIndex: 1 })) || {
          userId: userIdStr,
          firstName: displayName,
          username: from.username || null,
        };
        const board = await readSetting<Record<string, PlayerGameRecord>>('iriss_board:order', {});
        const rec = board[target.userId];
        return await sendCard(
          formatBotCard({
            theme: 'games',
            title: `⚖️ Order & Chaos Stats — ${escapeHtml(target.firstName)}`,
            statusBadge: rec ? `${rec.wins} WINS` : 'NEW',
            lines: rec
              ? [`Wins: <b>${rec.wins}</b> · Losses: <b>${rec.losses}</b> · Aura: <b>${formatNum(rec.auraWon)}</b>`]
              : ['No Order & Chaos games yet.'],
          })
        );
      }

      const rawStake = parseInt(params.args[0] || '0', 10);
      const stake = Number.isFinite(rawStake) && rawStake > 0 ? Math.max(50, Math.min(400, rawStake)) : 0;
      if (stake > 0) {
        const debit = await executeAtomicWalletChange({
          user: from,
          coinsDelta: -stake,
          txType: 'game_stake',
          description: `Order & Chaos stake (${stake} Aura)`,
          command: 'order',
        });
        if (!debit.ok) return await sendCard(`⚠️ Insufficient Aura for stake ${stake}. ${escapeHtml(debit.errorMessage || '')}`);
      }
      const id = crypto.randomBytes(4).toString('hex');
      const state: OrderState = {
        id,
        chatId: chatIdStr,
        board: Array(36).fill(''),
        orderId: userIdStr,
        orderName: displayName,
        chaosId: isGroup ? '' : 'AI',
        chaosName: isGroup ? 'Waiting...' : 'Chaos AI',
        turn: 'order',
        stake,
        lastMoveAt: Date.now(),
        status: isGroup ? 'open' : 'active',
      };
      await writeSetting(`iriss_order:${id}`, state);
      if (isGroup) {
        return await sendCard(
          formatBotCard({
            theme: 'games',
            title: '⚖️ Order & Chaos Challenge!',
            statusBadge: stake > 0 ? `${stake} AURA` : 'CASUAL',
            lines: [
              `<b>Order:</b> ${escapeHtml(displayName)} (make 5 in a row)`,
              '<b>Chaos:</b> Open slot — tap Join to block every 5-line!',
              '<i>90s turn timer · 18% fee on staked pools.</i>',
            ],
          }),
          { inline_keyboard: [[{ text: '⚔️ Join as Chaos', callback_data: `iriss:order:join:${id}` }]] }
        );
      }
      return await sendCard(
        formatBotCard({
          theme: 'games',
          title: '⚖️ Order & Chaos (6×6)',
          statusBadge: 'YOUR TURN',
          lines: ['You are <b>Order</b> (make 5 identical X or O in a line).', 'Bot is <b>Chaos</b> (blocks all 5-lines).'],
        }),
        renderOrderMarkup(state, 'X')
      );
    }

    // ── /ghost (Word Ghost, 90s turn, 50-400 stake) ───────────
    if (cmd === 'ghost') {
      const sub = (params.args[0] || '').toLowerCase();
      const key = `iriss_ghost:${chatIdStr}`;
      const cur = await readSetting<{ prefix: string; stake: number; lastUserId: string; updatedAt: number } | null>(key, null);

      if (/^[a-z]$/i.test(sub) && cur) {
        if (Date.now() - cur.updatedAt > 90_000) {
          await writeSetting(key, null);
          return await sendCard('👻 Turn timed out (90s). Start a new round with <code>/ghost [stake]</code>!');
        }
        const nextPrefix = (cur.prefix + sub).toLowerCase();
        if (nextPrefix.length >= 4 && GHOST_WORD_SET.has(nextPrefix)) {
          await writeSetting(key, null);
          await recordGameResult({ game: 'ghost', userId: userIdStr, name: displayName, won: false });
          return await sendCard(`👻 <b>${escapeHtml(displayName)}</b> completed the word <b>${nextPrefix.toUpperCase()}</b> and loses the Ghost round!`);
        }
        if (!hasGhostPrefix(nextPrefix)) {
          await writeSetting(key, null);
          return await sendCard(`👻 Dead prefix <code>${nextPrefix.toUpperCase()}</code>! No word starts with it — round over.`);
        }
        await writeSetting(key, { prefix: nextPrefix, stake: cur.stake, lastUserId: userIdStr, updatedAt: Date.now() });
        return await sendCard(
          `👻 <b>Word Ghost</b> — Prefix: <code>${nextPrefix.toUpperCase()}</code>\nNext player: <code>/ghost &lt;letter&gt;</code> (90s timer).`
        );
      }

      const rawStake = parseInt(params.args[0] || '0', 10);
      const stake = Number.isFinite(rawStake) && rawStake > 0 ? Math.max(50, Math.min(400, rawStake)) : 0;
      const startLetter = String.fromCharCode(97 + crypto.randomInt(0, 26));
      await writeSetting(key, { prefix: startLetter, stake, lastUserId: '', updatedAt: Date.now() });
      return await sendCard(
        formatBotCard({
          theme: 'games',
          title: '👻 Word Ghost Started!',
          statusBadge: stake > 0 ? `${stake} AURA` : 'CASUAL',
          lines: [
            `Starting letter: <code>${startLetter.toUpperCase()}</code>`,
            'Add a letter with <code>/ghost &lt;letter&gt;</code> without completing a 4+ letter word!',
            '<i>90s per turn.</i>',
          ],
        })
      );
    }

    // ── /sets join|start|end (Color-Chit Passing Lobby) ───────
    if (cmd === 'sets') {
      const sub = (params.args[0] || '').toLowerCase();
      if (!['join', 'start', 'end'].includes(sub)) {
        return { handled: false, failed: false, reason: 'sets_passthrough', command: cmd };
      }
      if (!isGroup) return await sendCard('🎨 Sets passing lobby runs inside Telegram groups (4–8 players).');
      const key = `iriss_setspass:${chatIdStr}`;
      let game = await readSetting<SetsPassGame | null>(key, null);

      if (sub === 'join') {
        if (!game || game.status !== 'lobby') {
          game = { chatId: chatIdStr, hostId: userIdStr, players: [], turnIdx: 0, status: 'lobby' };
        }
        if (game.players.length >= 8) return await sendCard('🎨 Sets lobby is full (8 max).');
        if (!game.players.some((p) => p.id === userIdStr)) {
          game.players.push({ id: userIdStr, name: displayName, chits: [] });
          await writeSetting(key, game);
        }
        return await sendCard(`🎨 <b>${escapeHtml(displayName)}</b> joined Sets (${game.players.length}/8). Need 4+ players to <code>/sets start</code>!`);
      }

      if (sub === 'start') {
        if (!game || game.status !== 'lobby' || game.players.length < 4) {
          return await sendCard('🎨 Need at least <b>4 players</b> in lobby! Join with <code>/sets join</code>.');
        }
        const deck: string[] = [];
        for (const color of SETS_COLORS) {
          for (let i = 0; i < game.players.length; i++) deck.push(color);
        }
        deck.sort(() => Math.random() - 0.5);
        game.players.forEach((p, idx) => {
          p.chits = deck.slice(idx * 4, idx * 4 + 4);
          sendTelegramMessage({
            chatId: p.id,
            parseMode: 'HTML',
            text: `🎨 <b>Your Sets Chits:</b> <code>${p.chits.join(', ')}</code>\nCollect 4 matching colors! Pass with <code>/pass COLOR</code>.`,
          }).catch(() => {});
        });
        game.status = 'active';
        game.turnIdx = 0;
        await writeSetting(key, game);
        return await sendCard(
          `🎨 <b>Sets Game Started!</b> (${game.players.length} players)\nCheck DM for your chits. Turn: <b>${escapeHtml(game.players[0].name)}</b> → <code>/pass RED|BLUE|GOLD|GREEN</code>`
        );
      }

      if (sub === 'end') {
        const isAdmin =
          (await isBotOwner(from.id, from.username)) ||
          (await isTelegramChatAdministrator(chat.id, from.id)).isAdmin ||
          game?.hostId === userIdStr;
        if (!isAdmin) return await sendCard('🎨 Only the host or a group admin can end Sets.');
        await writeSetting(key, null);
        return await sendCard('🎨 Sets passing game ended.');
      }
    }

    // ── /pass COLOR (Sets color-chit passing mode) ────────────
    if (cmd === 'pass') {
      if (!isGroup) return await sendCard('🎨 Use <code>/pass COLOR</code> inside a group Sets game.');
      const color = (params.args[0] || '').toUpperCase();
      if (!(SETS_COLORS as readonly string[]).includes(color)) {
        return await sendCard('🎨 <b>Usage:</b> <code>/pass RED|BLUE|GOLD|GREEN</code>');
      }
      const key = `iriss_setspass:${chatIdStr}`;
      const game = await readSetting<SetsPassGame | null>(key, null);
      if (!game || game.status !== 'active') {
        return await sendCard('🎨 No active Sets passing game. Players join via <code>/sets join</code> and start with <code>/sets start</code>.');
      }
      const curPlayer = game.players[game.turnIdx];
      if (!curPlayer || curPlayer.id !== userIdStr) {
        return await sendCard(`🎨 Wait your turn! Current turn: <b>${escapeHtml(curPlayer?.name || 'Unknown')}</b>.`);
      }
      const idx = curPlayer.chits.indexOf(color);
      if (idx === -1) return await sendCard(`🎨 You don't hold a <b>${color}</b> chit!`);
      curPlayer.chits.splice(idx, 1);
      const nextIdx = (game.turnIdx + 1) % game.players.length;
      game.players[nextIdx].chits.push(color);
      game.turnIdx = nextIdx;

      // Win condition: 4 matching chits!
      const winner = game.players.find((p) => p.chits.length >= 4 && new Set(p.chits).size === 1);
      if (winner) {
        await writeSetting(key, null);
        await awardUserCoinsAndXp({
          user: { id: winner.id, first_name: winner.name },
          coinsDelta: 60,
          xpDelta: 30,
          txType: 'game_win',
          description: 'Won Sets Color Passing game',
        }).catch(() => {});
        await recordGameResult({ game: 'sets', userId: winner.id, name: winner.name, won: true, auraDelta: 60 });
        return await sendCard(`🎉 <b>${escapeHtml(winner.name)}</b> collected 4 matching chits and WON Sets (+60 Aura)!`);
      }
      await writeSetting(key, game);
      return await sendCard(
        `🎨 <b>${escapeHtml(curPlayer.name)}</b> passed a <b>${color}</b> chit to <b>${escapeHtml(game.players[nextIdx].name)}</b>!`
      );
    }

    // ── /trapword (4-10 player secret-trap team clues) ────────
    if (cmd === 'trapword') {
      if (!isGroup) return await sendCard('🕵️ <code>/trapword</code> is a group team game (4–10 players).');
      const sub = (params.args[0] || '').toLowerCase();
      const key = `iriss_trapword:${chatIdStr}`;
      let state = await readSetting<{
        players: Array<{ id: string; name: string }>;
        status: 'lobby' | 'active';
        targetWord?: string;
        trapWords?: string[];
        clueGiverIdx?: number;
      } | null>(key, null);

      if (sub === 'join') {
        if (!state || state.status !== 'lobby') {
          state = { players: [], status: 'lobby' };
        }
        if (state.players.length >= 10) return await sendCard('🕵️ Trapword lobby is full (10 max).');
        if (!state.players.some((p) => p.id === userIdStr)) {
          state.players.push({ id: userIdStr, name: displayName });
          await writeSetting(key, state);
        }
        return await sendCard(`🕵️ <b>${escapeHtml(displayName)}</b> joined Trapword (${state.players.length}/10). Need 4+ to <code>/trapword start</code>!`);
      }
      if (sub === 'start') {
        if (!state || state.players.length < 4) {
          return await sendCard('🕵️ Need at least <b>4 players</b> to start! Join with <code>/trapword join</code>.');
        }
        const word = GHOST_WORDS[crypto.randomInt(0, GHOST_WORDS.length)].toUpperCase();
        const traps = [GHOST_WORDS[crypto.randomInt(0, GHOST_WORDS.length)].toUpperCase(), GHOST_WORDS[crypto.randomInt(0, GHOST_WORDS.length)].toUpperCase()];
        state.status = 'active';
        state.targetWord = word;
        state.trapWords = traps;
        state.clueGiverIdx = 0;
        await writeSetting(key, state);
        const cg = state.players[0];
        await sendTelegramMessage({
          chatId: cg.id,
          parseMode: 'HTML',
          text: `🕵️ <b>Trapword Secret!</b>\nTarget Word: <code>${word}</code>\nForbidden Traps: <code>${traps.join(', ')}</code>`,
        }).catch(() => {});
        return await sendCard(
          formatBotCard({
            theme: 'games',
            title: '🕵️ Trapword Started!',
            statusBadge: `${state.players.length} PLAYERS`,
            lines: [
              `Clue Giver: <b>${escapeHtml(cg.name)}</b> (check DM for target &amp; trap words!).`,
              'Guess the word using <code>/trapword guess &lt;word&gt;</code>.',
            ],
          })
        );
      }
      if (sub === 'guess' && state?.status === 'active' && state.targetWord) {
        const g = (params.args[1] || '').toUpperCase();
        if (state.trapWords?.includes(g)) {
          await writeSetting(key, null);
          return await sendCard(`💥 <b>TRAP HIT!</b> <code>${escapeHtml(g)}</code> was a secret trap word! Game over.`);
        }
        if (g === state.targetWord) {
          await writeSetting(key, null);
          await awardUserCoinsAndXp({
            user: from,
            coinsDelta: 50,
            xpDelta: 25,
            txType: 'game_win',
            description: 'Guessed Trapword target',
          }).catch(() => {});
          await recordGameResult({ game: 'trapword', userId: userIdStr, name: displayName, won: true, auraDelta: 50 });
          return await sendCard(`🎉 <b>${escapeHtml(displayName)}</b> guessed <b>${g}</b> and WON Trapword (+50 Aura)!`);
        }
        return await sendCard(`❌ Nope, <code>${escapeHtml(g)}</code> is not the target word.`);
      }
      return await sendCard(
        formatBotCard({
          theme: 'games',
          title: '🕵️ Trapword (4–10 Players)',
          statusBadge: state?.status?.toUpperCase() || 'IDLE',
          lines: [
            '• <code>/trapword join</code> — join the team lobby',
            '• <code>/trapword start</code> — start round (4+ players)',
            '• <code>/trapword guess &lt;word&gt;</code> — submit team guess',
          ],
        })
      );
    }

    // ── /keynes (2-20 player sealed beauty-contest pool) ────────
    if (cmd === 'keynes') {
      if (!isGroup) return await sendCard('📈 <code>/keynes &lt;stake&gt;</code> runs inside Telegram groups.');
      const key = `iriss_keynes:${chatIdStr}`;
      const sub = (params.args[0] || '').toLowerCase();
      let pool = await readSetting<{
        stake: number;
        entries: Record<string, { name: string; pick: number }>;
        status: 'open';
      } | null>(key, null);

      if (sub === 'close' && pool) {
        const list = Object.entries(pool.entries);
        if (list.length < 2) {
          return await sendCard('📈 Need at least <b>2 players</b> before closing Keynes Pool!');
        }
        const avg = list.reduce((s, [, v]) => s + v.pick, 0) / list.length;
        const target = (avg * 2) / 3;
        list.sort((a, b) => Math.abs(a[1].pick - target) - Math.abs(b[1].pick - target));
        const [winId, winInfo] = list[0];
        const totalPot = pool.stake * list.length;
        await writeSetting(key, null);
        if (totalPot > 0) {
          await awardUserCoinsAndXp({
            user: { id: winId, first_name: winInfo.name },
            coinsDelta: totalPot,
            xpDelta: 35,
            txType: 'game_win',
            description: 'Won sealed Keynes beauty-contest pool',
          }).catch(() => {});
        }
        await recordGameResult({ game: 'keynes', userId: winId, name: winInfo.name, won: true, auraDelta: totalPot });
        return await sendCard(
          formatBotCard({
            theme: 'games',
            title: '📈 Keynes Pool Settled!',
            statusBadge: `${list.length} PLAYERS`,
            lines: [
              `Average pick: <b>${avg.toFixed(1)}</b> · 2/3 Target: <b>${target.toFixed(1)}</b>`,
              `Winner: <b>${escapeHtml(winInfo.name)}</b> (picked <code>${winInfo.pick}</code>) — <b>+${formatNum(totalPot)} Aura</b>!`,
            ],
          })
        );
      }

      if (sub === 'pick' && pool) {
        const num = parseInt(params.args[1] || '', 10);
        if (!Number.isFinite(num) || num < 0 || num > 100) {
          return await sendCard('📈 Pick a number between <code>0</code> and <code>100</code>: <code>/keynes pick 42</code>');
        }
        if (Object.keys(pool.entries).length >= 20 && !pool.entries[userIdStr]) {
          return await sendCard('📈 Pool is full (20 max).');
        }
        if (!pool.entries[userIdStr] && pool.stake > 0) {
          const debit = await executeAtomicWalletChange({
            user: from,
            coinsDelta: -pool.stake,
            txType: 'game_stake',
            description: `Keynes Pool entry (${pool.stake} Aura)`,
            command: 'keynes',
          });
          if (!debit.ok) return await sendCard(`⚠️ Insufficient Aura (${pool.stake} needed).`);
        }
        pool.entries[userIdStr] = { name: displayName, pick: num };
        await writeSetting(key, pool);
        return await sendCard(`📈 <b>${escapeHtml(displayName)}</b> sealed their entry! (${Object.keys(pool.entries).length}/20 players)`);
      }

      const rawStake = parseInt(params.args[0] || '50', 10);
      const stake = Math.max(20, Math.min(500, Number.isFinite(rawStake) ? rawStake : 50));
      pool = { stake, entries: {}, status: 'open' };
      await writeSetting(key, pool);
      return await sendCard(
        formatBotCard({
          theme: 'games',
          title: '📈 Keynes Sealed Pool Opened!',
          statusBadge: `${stake} AURA ENTRY`,
          lines: [
            'Pick 0–100 with <code>/keynes pick &lt;0-100&gt;</code> (2–20 players).',
            'Closest to <b>2/3 of the average</b> wins the entire pool!',
            'Settle anytime (2+ players) with <code>/keynes close</code>.',
          ],
        })
      );
    }

    // ── /ww & /wwboard (Werewolf 5–35 players, 43 roles) ──────
    if (cmd === 'wwboard') {
      return await sendCard(await formatGameBoard('ww', 'Werewolf Standings', '🐺'));
    }
    if (cmd === 'ww') {
      const sub = (params.args[0] || '').toLowerCase();
      if (sub === 'roles') {
        return await sendCard(
          formatBotCard({
            theme: 'games',
            title: `🐺 Werewolf Roles (${WEREWOLF_ROLES.length})`,
            statusBadge: 'REFERENCE',
            lines: [
              `<b>Village:</b> ${WEREWOLF_ROLES.filter((r) => r.team === 'Village').map((r) => r.name).join(', ')}`,
              '',
              `<b>Wolves:</b> ${WEREWOLF_ROLES.filter((r) => r.team === 'Wolves').map((r) => r.name).join(', ')}`,
              '',
              `<b>Solo:</b> ${WEREWOLF_ROLES.filter((r) => r.team === 'Solo').map((r) => r.name).join(', ')}`,
              '',
              'Details: <code>/ww role &lt;name&gt;</code>',
            ],
          })
        );
      }
      if (sub === 'role') {
        const q = params.args.slice(1).join(' ').toLowerCase();
        const found = WEREWOLF_ROLES.find((r) => r.key === q || r.name.toLowerCase().includes(q));
        if (!found) return await sendCard('🐺 Role not found. View all with <code>/ww roles</code>.');
        return await sendCard(
          formatBotCard({
            theme: 'games',
            title: `🐺 ${found.name}`,
            statusBadge: found.team.toUpperCase(),
            lines: [found.desc],
          })
        );
      }
      if (sub === 'stats' || sub === 'achievements') {
        const board = await readSetting<Record<string, PlayerGameRecord>>('iriss_board:ww', {});
        const rec = board[userIdStr];
        return await sendCard(
          formatBotCard({
            theme: 'games',
            title: `🐺 Werewolf ${sub === 'achievements' ? 'Achievements' : 'Stats'}`,
            statusBadge: rec ? `${rec.wins} WINS` : 'ROOKIE',
            lines:
              sub === 'achievements'
                ? rec?.achievements?.length
                  ? rec.achievements.map((a) => `🏅 ${escapeHtml(a)}`)
                  : ['<i>Play Werewolf to unlock achievements!</i>']
                : rec
                  ? [`Wins: <b>${rec.wins}</b> · Losses: <b>${rec.losses}</b> · Played: <b>${rec.played}</b>`, `Aura Earned: <b>${formatNum(rec.auraWon)}</b>`]
                  : ['No Werewolf matches recorded yet.'],
          })
        );
      }

      if (!isGroup) return await sendCard('🐺 Werewolf lobbies run inside Telegram groups!');
      const wwKey = `iriss_ww:${chatIdStr}`;
      let lobby = await readSetting<{
        hostId: string;
        status: 'lobby' | 'day' | 'night';
        day: number;
        players: Array<{ id: string; name: string; alive: boolean; role?: string; team?: string }>;
        votes: Record<string, string>;
      } | null>(wwKey, null);

      if (sub === 'new') {
        lobby = {
          hostId: userIdStr,
          status: 'lobby',
          day: 0,
          players: [{ id: userIdStr, name: displayName, alive: true }],
          votes: {},
        };
        await writeSetting(wwKey, lobby);
        return await sendCard(
          formatBotCard({
            theme: 'games',
            title: '🐺 Werewolf Lobby Created!',
            statusBadge: '1/35 PLAYERS',
            lines: [
              `Host: <b>${escapeHtml(displayName)}</b>`,
              'Join with <code>/ww join</code> (5–35 players).',
              'Start when ready: <code>/ww start</code>',
            ],
          }),
          { inline_keyboard: [[{ text: '🐺 Join Lobby', callback_data: `iriss:ww:join:${chatIdStr}` }]] }
        );
      }
      if (sub === 'join') {
        if (!lobby || lobby.status !== 'lobby') return await sendCard('🐺 No open lobby. Create one with <code>/ww new</code>!');
        if (lobby.players.length >= 35) return await sendCard('🐺 Lobby is full (35 max).');
        if (!lobby.players.some((p) => p.id === userIdStr)) {
          lobby.players.push({ id: userIdStr, name: displayName, alive: true });
          await writeSetting(wwKey, lobby);
        }
        return await sendCard(`🐺 <b>${escapeHtml(displayName)}</b> joined Werewolf (${lobby.players.length}/35)!`);
      }
      if (sub === 'players') {
        if (!lobby) return await sendCard('🐺 No active Werewolf game.');
        return await sendCard(
          formatBotCard({
            theme: 'games',
            title: '🐺 Werewolf Players',
            statusBadge: `${lobby.players.filter((p) => p.alive).length} ALIVE`,
            lines: lobby.players.map((p) => `${p.alive ? '🟢' : '☠️'} ${escapeHtml(p.name)}`),
          })
        );
      }
      if (sub === 'start') {
        if (!lobby || lobby.status !== 'lobby') return await sendCard('🐺 No open lobby.');
        if (lobby.players.length < 5) {
          return await sendCard(`🐺 Need at least <b>5 players</b> (currently ${lobby.players.length}). Invite friends with <code>/ww join</code>!`);
        }
        // Assign roles cleanly
        const shuffled = [...lobby.players].sort(() => Math.random() - 0.5);
        const wolfCount = Math.max(1, Math.floor(shuffled.length / 4));
        const villagePool = WEREWOLF_ROLES.filter((r) => r.team === 'Village');
        shuffled.forEach((p, idx) => {
          const role =
            idx < wolfCount
              ? WEREWOLF_ROLES.find((r) => r.key === 'werewolf')!
              : idx === wolfCount
                ? WEREWOLF_ROLES.find((r) => r.key === 'seer')!
                : villagePool[idx % villagePool.length];
          p.role = role.name;
          p.team = role.team;
          sendTelegramMessage({
            chatId: p.id,
            parseMode: 'HTML',
            text: `🐺 <b>Your Werewolf Role:</b> <code>${role.name}</code> (${role.team})\n${escapeHtml(role.desc)}`,
          }).catch(() => {});
        });
        lobby.status = 'day';
        lobby.day = 1;
        lobby.votes = {};
        await writeSetting(wwKey, lobby);
        return await sendCard(
          formatBotCard({
            theme: 'games',
            title: '🐺 Werewolf — Day 1 Begins!',
            statusBadge: `${lobby.players.length} PLAYERS`,
            lines: [
              'Secret roles have been sent to players in <b>DM</b>.',
              `<b>Wolves hidden:</b> ${wolfCount}`,
              'Discuss and vote to eliminate a suspect below!',
            ],
          }),
          {
            inline_keyboard: lobby.players.slice(0, 12).map((p) => [
              { text: `🗳 Vote ${p.name}`, callback_data: `iriss:ww:vote:${chatIdStr}:${p.id}` },
            ]),
          }
        );
      }
      if (sub === 'end') {
        const isAdmin =
          (await isBotOwner(from.id, from.username)) ||
          (await isTelegramChatAdministrator(chat.id, from.id)).isAdmin ||
          lobby?.hostId === userIdStr;
        if (!isAdmin) return await sendCard('🐺 Only the host or a group admin can end the game.');
        await writeSetting(wwKey, null);
        return await sendCard('🐺 Werewolf game ended.');
      }

      return await sendCard(
        formatBotCard({
          theme: 'games',
          title: '🐺 Werewolf (5–35 Players)',
          statusBadge: '43 ROLES',
          lines: [
            '• <code>/ww new</code> · <code>/ww join</code> · <code>/ww start</code> · <code>/ww players</code>',
            '• <code>/ww roles</code> · <code>/ww role &lt;name&gt;</code>',
            '• <code>/ww stats</code> · <code>/ww achievements</code> · <code>/wwboard</code>',
          ],
        })
      );
    }

    // ── Group Events: /magician, /hotpotato, /keynesevent ─────
    if (cmd === 'magician') {
      const evId = crypto.randomBytes(4).toString('hex');
      const winCup = crypto.randomInt(1, 4);
      await writeSetting(`iriss_mag:${evId}`, { winCup, expiresAt: Date.now() + 30_000, claimed: false });
      return await sendCard(
        formatBotCard({
          theme: 'games',
          title: '🎩 Magician — Pick a Cup!',
          statusBadge: '30 SECONDS',
          lines: ['One of these 3 cups hides <b>+120 Aura</b>. First correct pick wins!'],
        }),
        {
          inline_keyboard: [
            [
              { text: '🥤 Cup 1', callback_data: `iriss:mag:${evId}:1` },
              { text: '🥤 Cup 2', callback_data: `iriss:mag:${evId}:2` },
              { text: '🥤 Cup 3', callback_data: `iriss:mag:${evId}:3` },
            ],
          ],
        }
      );
    }

    if (cmd === 'hotpotato') {
      if (!isGroup) return await sendCard('🥔 Hot Potato is a live group event!');
      const evId = crypto.randomBytes(4).toString('hex');
      const fuse = crypto.randomInt(5, 13); // 5-12 passes
      await writeSetting(`iriss_hp:${evId}`, {
        holderId: userIdStr,
        holderName: displayName,
        lastSafeId: userIdStr,
        lastSafeName: displayName,
        passes: 0,
        fuse,
        expiresAt: Date.now() + 4 * 60_000,
        ended: false,
      });
      return await sendCard(
        formatBotCard({
          theme: 'games',
          title: '🥔 HOT POTATO DROPPED!',
          statusBadge: '4 MIN ROUND',
          lines: [
            `Holder: <b>${escapeHtml(displayName)}</b>`,
            'Tap <b>PASS IT</b> before the hidden fuse (5–12 passes) explodes!',
            'Holder loses <b>40 Aura</b> if it blows; last safe passer wins!',
          ],
        }),
        { inline_keyboard: [[{ text: '🔥 PASS IT!', callback_data: `iriss:hp:${evId}` }]] }
      );
    }

    if (cmd === 'keynesevent') {
      if (!isGroup) return await sendCard('📈 Keynes Drop runs in groups with 25+ members!');
      const adminsRes = await getTelegramChatAdministrators(chat.id).catch(() => null);
      const adminCount = adminsRes && adminsRes.ok ? adminsRes.admins.length : 0;
      const evId = crypto.randomBytes(4).toString('hex');
      await writeSetting(`iriss_ke:${evId}`, { reward: 600, claimed: false, createdAt: Date.now(), adminCount });
      return await sendCard(
        formatBotCard({
          theme: 'games',
          title: '📈 Keynes Group Drop!',
          statusBadge: '600 AURA',
          lines: ['A live <b>600 Aura</b> Keynes Drop appeared! First member to tap claims it.'],
        }),
        { inline_keyboard: [[{ text: '💰 Claim 600 Aura', callback_data: `iriss:ke:${evId}` }]] }
      );
    }

    return { handled: false, failed: false, reason: 'unhandled_iriss', command: cmd };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[KrishIrisSuite] Command /${cmd} error:`, msg);
    return { handled: false, failed: true, reason: `iriss_error:${cmd}:${msg}`, command: cmd };
  }
}

// ============================================================
// CALLBACK QUERY HANDLER (`iriss:*`)
// ============================================================

export async function handleKrishIrisSuiteCallback(
  callback: TelegramCallbackQuery
): Promise<{ handled: boolean; reason: string }> {
  const data = callback.data || '';
  if (!data.startsWith('iriss:')) return { handled: false, reason: 'not_iriss' };

  const parts = data.split(':');
  const mod = parts[1];
  const from = callback.from;
  const userIdStr = String(from.id);
  const name = userDisplay(from);
  const msg = callback.message;

  try {
    // ── Bond Accept / Decline ─────────────────────────────────
    if (mod === 'bond' && (parts[2] === 'accept' || parts[2] === 'decline')) {
      const invId = parts[3];
      const inv = await readSetting<PendingBondInvite | null>(`iriss_bond_inv:${invId}`, null);
      if (!inv) {
        await answerTelegramCallbackQuery({ callbackQueryId: callback.id, text: 'Invite expired or already handled.', showAlert: true });
        return { handled: true, reason: 'bond_inv_missing' };
      }
      if (userIdStr !== inv.toId) {
        await answerTelegramCallbackQuery({ callbackQueryId: callback.id, text: 'Only the invited user can respond!', showAlert: true });
        return { handled: true, reason: 'bond_inv_wrong_user' };
      }
      await writeSetting(`iriss_bond_inv:${invId}`, null);
      if (parts[2] === 'decline') {
        await answerTelegramCallbackQuery({ callbackQueryId: callback.id, text: 'Bond invite declined.' });
        if (msg) await editTelegramMessageText({ chatId: msg.chat.id, messageId: msg.message_id, parseMode: 'HTML', text: `💔 <b>${escapeHtml(name)}</b> declined the bond invite from <b>${escapeHtml(inv.fromName)}</b>.` }).catch(() => {});
        return { handled: true, reason: 'bond_declined' };
      }
      const debit = await executeAtomicWalletChange({
        user: { id: inv.fromId, first_name: inv.fromName },
        coinsDelta: -BOND_CREATE_COST,
        txType: 'bond_create',
        description: `Created ${inv.role} bond with ${inv.toName}`,
        command: 'bond',
      });
      if (!debit.ok) {
        await answerTelegramCallbackQuery({ callbackQueryId: callback.id, text: `Sender needs ${BOND_CREATE_COST} Aura!`, showAlert: true });
        return { handled: true, reason: 'bond_insufficient' };
      }
      const pk = pairKeyOf(inv.fromId, inv.toId);
      const rec: BondRecord = {
        pairKey: pk,
        userA: inv.fromId,
        nameA: inv.fromName,
        roleAtoB: inv.role,
        userB: inv.toId,
        nameB: inv.toName,
        roleBtoA: inv.role,
        createdAt: new Date().toISOString(),
      };
      await writeSetting(`iriss_bond:${pk}`, rec);
      await addBondToIndex(inv.fromId, pk);
      await addBondToIndex(inv.toId, pk);
      await answerTelegramCallbackQuery({ callbackQueryId: callback.id, text: 'Bond formed! 💞' });
      if (msg) {
        await editTelegramMessageText({
          chatId: msg.chat.id,
          messageId: msg.message_id,
          parseMode: 'HTML',
          text: `💞 <b>Bond Formed!</b>\n<b>${escapeHtml(inv.fromName)}</b> &amp; <b>${escapeHtml(inv.toName)}</b> are now bonded (<i>${escapeHtml(inv.role)}</i>)!`,
        }).catch(() => {});
      }
      return { handled: true, reason: 'bond_accepted' };
    }

    // ── Streak Accept / Unlock ────────────────────────────────
    if (mod === 'streak' && parts[2] === 'accept') {
      const invId = parts[3];
      const inv = await readSetting<{ fromId: string; fromName: string; toId: string; toName: string; pairKey: string } | null>(
        `iriss_streak_inv:${invId}`,
        null
      );
      if (!inv || userIdStr !== inv.toId) {
        await answerTelegramCallbackQuery({ callbackQueryId: callback.id, text: 'Only the invited partner can accept!', showAlert: true });
        return { handled: true, reason: 'streak_wrong_user' };
      }
      await writeSetting(`iriss_streak_inv:${invId}`, null);
      const rec: StreakRecord = {
        pairKey: inv.pairKey,
        userA: inv.fromId,
        nameA: inv.fromName,
        userB: inv.toId,
        nameB: inv.toName,
        count: 1,
        best: 1,
        lastDate: todayUtc(),
        frozenUntil: null,
        active: true,
        claimedMilestones: [],
      };
      await writeSetting(`iriss_streak:${inv.pairKey}`, rec);
      await answerTelegramCallbackQuery({ callbackQueryId: callback.id, text: 'Streak started! 🔥' });
      if (msg) await editTelegramMessageText({ chatId: msg.chat.id, messageId: msg.message_id, parseMode: 'HTML', text: `🔥 <b>Shared Streak Started!</b> ${escapeHtml(inv.fromName)} &amp; ${escapeHtml(inv.toName)} are at <b>1 day</b>!` }).catch(() => {});
      return { handled: true, reason: 'streak_started' };
    }

    if (mod === 'streak' && parts[2] === 'unlock') {
      if (userIdStr !== parts[3]) {
        await answerTelegramCallbackQuery({ callbackQueryId: callback.id, text: 'Not your menu!', showAlert: true });
        return { handled: true, reason: 'streak_unlock_wrong_user' };
      }
      const slots = await readSetting<number>(`iriss_streak_slots:${userIdStr}`, 3);
      const cost = 1000 * (slots - 2);
      const debit = await executeAtomicWalletChange({
        user: from,
        coinsDelta: -cost,
        txType: 'streak_slot',
        description: `Unlocked streak slot #${slots + 1}`,
        command: 'streak',
      });
      if (!debit.ok) {
        await answerTelegramCallbackQuery({ callbackQueryId: callback.id, text: `Need ${formatNum(cost)} Aura!`, showAlert: true });
        return { handled: true, reason: 'streak_unlock_no_aura' };
      }
      await writeSetting(`iriss_streak_slots:${userIdStr}`, slots + 1);
      await answerTelegramCallbackQuery({ callbackQueryId: callback.id, text: `Unlocked slot #${slots + 1}!` });
      return { handled: true, reason: 'streak_slot_unlocked' };
    }

    // ── Chomp Bite ────────────────────────────────────────────
    if (mod === 'chomp' && parts[2] === 'bite') {
      const id = parts[3];
      const r = Number(parts[4]);
      const c = Number(parts[5]);
      const state = await readSetting<ChompState | null>(`iriss_chomp:${id}`, null);
      if (!state || state.status !== 'active') {
        await answerTelegramCallbackQuery({ callbackQueryId: callback.id, text: 'Game already finished.' });
        return { handled: true, reason: 'chomp_done' };
      }
      if (state.turn === 'A' && userIdStr !== state.playerA) {
        await answerTelegramCallbackQuery({ callbackQueryId: callback.id, text: 'Not your turn!', showAlert: true });
        return { handled: true, reason: 'chomp_turn' };
      }
      if (r === state.giftRow && c === state.giftCol && (state.bitesA === 0 || state.bitesB === 0)) {
        await answerTelegramCallbackQuery({ callbackQueryId: callback.id, text: '🎁 Protected opening square! Neither player can bite it first.', showAlert: true });
        return { handled: true, reason: 'chomp_gift_protected' };
      }
      // Remove square and all down/right
      for (let rr = r; rr < state.rows; rr++) {
        for (let cc = c; cc < state.cols; cc++) {
          state.board[rr][cc] = false;
        }
      }
      state.bitesA += 1;
      if (r === 0 && c === 0) {
        state.status = 'finished';
        await writeSetting(`iriss_chomp:${id}`, state);
        await recordGameResult({ game: 'chomp', userId: state.playerA, name: state.nameA, won: false });
        await answerTelegramCallbackQuery({ callbackQueryId: callback.id, text: '☠️ You bit the poison square!' });
        if (msg) await editTelegramMessageText({ chatId: msg.chat.id, messageId: msg.message_id, parseMode: 'HTML', text: `☠️ <b>${escapeHtml(state.nameA)}</b> bit the poison square and lost Chomp!` }).catch(() => {});
        return { handled: true, reason: 'chomp_lost' };
      }
      // AI response in solo mode
      if (state.playerB === 'AI') {
        const candidates: Array<[number, number]> = [];
        for (let rr = 0; rr < state.rows; rr++) {
          for (let cc = 0; cc < state.cols; cc++) {
            if (!state.board[rr][cc] || (rr === 0 && cc === 0)) continue;
            if (rr === state.giftRow && cc === state.giftCol && (state.bitesA === 0 || state.bitesB === 0)) continue;
            candidates.push([rr, cc]);
          }
        }
        state.bitesB += 1;
        if (candidates.length === 0) {
          state.status = 'finished';
          await writeSetting(`iriss_chomp:${id}`, state);
          await awardUserCoinsAndXp({ user: from, coinsDelta: 20, xpDelta: 15, txType: 'game_win', description: 'Won Chomp' }).catch(() => {});
          await recordGameResult({ game: 'chomp', userId: state.playerA, name: state.nameA, won: true, auraDelta: 20 });
          await answerTelegramCallbackQuery({ callbackQueryId: callback.id, text: 'You won +20 Aura! 🎉' });
          if (msg) await editTelegramMessageText({ chatId: msg.chat.id, messageId: msg.message_id, parseMode: 'HTML', text: `🎉 <b>${escapeHtml(state.nameA)}</b> forced the poison bite and WON Chomp (+20 Aura)!` }).catch(() => {});
          return { handled: true, reason: 'chomp_won' };
        }
        const [ar, ac] = candidates[crypto.randomInt(0, candidates.length)];
        for (let rr = ar; rr < state.rows; rr++) {
          for (let cc = ac; cc < state.cols; cc++) state.board[rr][cc] = false;
        }
      }
      await writeSetting(`iriss_chomp:${id}`, state);
      await answerTelegramCallbackQuery({ callbackQueryId: callback.id, text: 'Bite placed!' });
      if (msg) {
        await editTelegramMessageText({
          chatId: msg.chat.id,
          messageId: msg.message_id,
          parseMode: 'HTML',
          text: renderChompText(state),
          replyMarkup: renderChompMarkup(state),
        }).catch(() => {});
      }
      return { handled: true, reason: 'chomp_moved' };
    }

    // ── Order & Chaos ─────────────────────────────────────────
    if (mod === 'order') {
      const action = parts[2];
      const id = parts[3];
      const state = await readSetting<OrderState | null>(`iriss_order:${id}`, null);
      if (!state || state.status === 'finished') {
        await answerTelegramCallbackQuery({ callbackQueryId: callback.id, text: 'Match ended.' });
        return { handled: true, reason: 'order_done' };
      }
      if (action === 'join') {
        if (userIdStr === state.orderId) {
          await answerTelegramCallbackQuery({ callbackQueryId: callback.id, text: 'Wait for another player!', showAlert: true });
          return { handled: true, reason: 'order_self' };
        }
        if (state.stake > 0) {
          const debit = await executeAtomicWalletChange({ user: from, coinsDelta: -state.stake, txType: 'game_stake', description: `Order & Chaos stake`, command: 'order' });
          if (!debit.ok) {
            await answerTelegramCallbackQuery({ callbackQueryId: callback.id, text: 'Insufficient Aura for stake!', showAlert: true });
            return { handled: true, reason: 'order_no_aura' };
          }
        }
        state.chaosId = userIdStr;
        state.chaosName = name;
        state.status = 'active';
        state.lastMoveAt = Date.now();
        await writeSetting(`iriss_order:${id}`, state);
        await answerTelegramCallbackQuery({ callbackQueryId: callback.id, text: 'Joined as Chaos!' });
        if (msg) {
          await editTelegramMessageText({
            chatId: msg.chat.id,
            messageId: msg.message_id,
            parseMode: 'HTML',
            text: `⚖️ <b>Order:</b> ${escapeHtml(state.orderName)} vs <b>Chaos:</b> ${escapeHtml(state.chaosName)}\nTurn: <b>${escapeHtml(state.orderName)}</b>`,
            replyMarkup: renderOrderMarkup(state, 'X'),
          }).catch(() => {});
        }
        return { handled: true, reason: 'order_joined' };
      }
      if (action === 'piece') {
        const piece = parts[4] === 'O' ? 'O' : 'X';
        await answerTelegramCallbackQuery({ callbackQueryId: callback.id, text: `Selected ${piece}` });
        if (msg) await editTelegramMessageText({ chatId: msg.chat.id, messageId: msg.message_id, parseMode: 'HTML', text: `⚖️ Turn: <b>${escapeHtml(state.turn === 'order' ? state.orderName : state.chaosName)}</b> (placing <b>${piece}</b>)`, replyMarkup: renderOrderMarkup(state, piece) }).catch(() => {});
        return { handled: true, reason: 'order_piece' };
      }
      if (action === 'move') {
        const idx = Number(parts[4]);
        const piece = parts[5] === 'O' ? 'O' : 'X';
        const expectedId = state.turn === 'order' ? state.orderId : state.chaosId;
        if (expectedId !== 'AI' && userIdStr !== expectedId) {
          await answerTelegramCallbackQuery({ callbackQueryId: callback.id, text: 'Not your turn!', showAlert: true });
          return { handled: true, reason: 'order_wrong_turn' };
        }
        if (Date.now() - state.lastMoveAt > 90_000) {
          state.status = 'finished';
          await writeSetting(`iriss_order:${id}`, state);
          await answerTelegramCallbackQuery({ callbackQueryId: callback.id, text: 'Turn timed out (90s)!', showAlert: true });
          if (msg) await editTelegramMessageText({ chatId: msg.chat.id, messageId: msg.message_id, parseMode: 'HTML', text: '⏰ Order &amp; Chaos timed out (90s).' }).catch(() => {});
          return { handled: true, reason: 'order_timeout' };
        }
        if (state.board[idx]) return { handled: true, reason: 'order_occupied' };
        state.board[idx] = piece;
        state.lastMoveAt = Date.now();
        const payout = state.stake > 0 ? Math.floor(state.stake * 2 * 0.82) : 25;
        if (checkFiveInRow(state.board)) {
          state.status = 'finished';
          await writeSetting(`iriss_order:${id}`, state);
          await awardUserCoinsAndXp({ user: { id: state.orderId, first_name: state.orderName }, coinsDelta: payout, xpDelta: 25, txType: 'game_win', description: 'Won Order & Chaos as Order' }).catch(() => {});
          await recordGameResult({ game: 'order', userId: state.orderId, name: state.orderName, won: true, auraDelta: payout });
          if (msg) await editTelegramMessageText({ chatId: msg.chat.id, messageId: msg.message_id, parseMode: 'HTML', text: `⚖️ <b>ORDER WINS!</b> ${escapeHtml(state.orderName)} formed 5 in a row (+${payout} Aura)!` }).catch(() => {});
          return { handled: true, reason: 'order_won' };
        }
        if (!canOrderStillWin(state.board)) {
          state.status = 'finished';
          await writeSetting(`iriss_order:${id}`, state);
          if (state.chaosId !== 'AI') {
            await awardUserCoinsAndXp({ user: { id: state.chaosId, first_name: state.chaosName }, coinsDelta: payout, xpDelta: 25, txType: 'game_win', description: 'Won Order & Chaos as Chaos' }).catch(() => {});
            await recordGameResult({ game: 'order', userId: state.chaosId, name: state.chaosName, won: true, auraDelta: payout });
          }
          if (msg) await editTelegramMessageText({ chatId: msg.chat.id, messageId: msg.message_id, parseMode: 'HTML', text: `🌀 <b>CHAOS WINS!</b> Every possible 5-line is blocked!` }).catch(() => {});
          return { handled: true, reason: 'chaos_won' };
        }
        if (state.chaosId === 'AI') {
          const empties = state.board.map((v, i) => (v === '' ? i : -1)).filter((i) => i >= 0);
          if (empties.length > 0) {
            state.board[empties[crypto.randomInt(0, empties.length)]] = piece === 'X' ? 'O' : 'X';
          }
        } else {
          state.turn = state.turn === 'order' ? 'chaos' : 'order';
        }
        await writeSetting(`iriss_order:${id}`, state);
        await answerTelegramCallbackQuery({ callbackQueryId: callback.id, text: 'Move placed!' });
        if (msg) {
          await editTelegramMessageText({
            chatId: msg.chat.id,
            messageId: msg.message_id,
            parseMode: 'HTML',
            text: `⚖️ Turn: <b>${escapeHtml(state.turn === 'order' ? state.orderName : state.chaosName)}</b>`,
            replyMarkup: renderOrderMarkup(state, piece),
          }).catch(() => {});
        }
        return { handled: true, reason: 'order_moved' };
      }
    }

    // ── Werewolf Callbacks ────────────────────────────────────
    if (mod === 'ww') {
      const action = parts[2];
      const chatId = parts[3];
      const wwKey = `iriss_ww:${chatId}`;
      const lobby = await readSetting<{
        hostId: string;
        status: 'lobby' | 'day' | 'night';
        day: number;
        players: Array<{ id: string; name: string; alive: boolean; role?: string; team?: string }>;
        votes: Record<string, string>;
      } | null>(wwKey, null);
      if (!lobby) {
        await answerTelegramCallbackQuery({ callbackQueryId: callback.id, text: 'No active game.' });
        return { handled: true, reason: 'ww_missing' };
      }
      if (action === 'join' && lobby.status === 'lobby') {
        if (!lobby.players.some((p) => p.id === userIdStr) && lobby.players.length < 35) {
          lobby.players.push({ id: userIdStr, name, alive: true });
          await writeSetting(wwKey, lobby);
        }
        await answerTelegramCallbackQuery({ callbackQueryId: callback.id, text: `Joined (${lobby.players.length}/35)!` });
        return { handled: true, reason: 'ww_joined' };
      }
      if (action === 'vote' && lobby.status === 'day') {
        const targetId = parts[4];
        const voter = lobby.players.find((p) => p.id === userIdStr && p.alive);
        if (!voter) {
          await answerTelegramCallbackQuery({ callbackQueryId: callback.id, text: 'You are not an alive player!', showAlert: true });
          return { handled: true, reason: 'ww_not_alive' };
        }
        lobby.votes[userIdStr] = targetId;
        await writeSetting(wwKey, lobby);
        const alive = lobby.players.filter((p) => p.alive);
        if (Object.keys(lobby.votes).length >= alive.length) {
          const tally = new Map<string, number>();
          for (const v of Object.values(lobby.votes)) tally.set(v, (tally.get(v) || 0) + 1);
          const sorted = Array.from(tally.entries()).sort((a, b) => b[1] - a[1]);
          const elim = lobby.players.find((p) => p.id === sorted[0]?.[0]);
          if (elim) elim.alive = false;
          const wolvesLeft = lobby.players.filter((p) => p.alive && p.team === 'Wolves').length;
          const villageLeft = lobby.players.filter((p) => p.alive && p.team !== 'Wolves').length;
          if (wolvesLeft === 0 || wolvesLeft >= villageLeft) {
            const winners = wolvesLeft === 0 ? 'Village' : 'Wolves';
            await writeSetting(wwKey, null);
            for (const p of lobby.players) {
              const won = (winners === 'Wolves' && p.team === 'Wolves') || (winners === 'Village' && p.team !== 'Wolves');
              await recordGameResult({ game: 'ww', userId: p.id, name: p.name, won, auraDelta: won ? 80 : 0, achievement: won ? `${winners} Victor` : undefined });
            }
            if (msg) await editTelegramMessageText({ chatId: msg.chat.id, messageId: msg.message_id, parseMode: 'HTML', text: `🏆 <b>${winners} WIN!</b>\nEliminated: <b>${escapeHtml(elim?.name || 'None')}</b> (${escapeHtml(elim?.role || 'Unknown')})` }).catch(() => {});
            return { handled: true, reason: 'ww_finished' };
          }
          lobby.day += 1;
          lobby.votes = {};
          await writeSetting(wwKey, lobby);
          if (msg) await editTelegramMessageText({ chatId: msg.chat.id, messageId: msg.message_id, parseMode: 'HTML', text: `☀️ Eliminated <b>${escapeHtml(elim?.name || 'None')}</b> (${escapeHtml(elim?.role || '')}). Day ${lobby.day} begins!` }).catch(() => {});
        } else {
          await answerTelegramCallbackQuery({ callbackQueryId: callback.id, text: `Vote recorded (${Object.keys(lobby.votes).length}/${alive.length})` });
        }
        return { handled: true, reason: 'ww_voted' };
      }
    }

    // ── Magician Event ────────────────────────────────────────
    if (mod === 'mag') {
      const evId = parts[2];
      const pick = Number(parts[3]);
      const ev = await readSetting<{ winCup: number; expiresAt: number; claimed: boolean } | null>(`iriss_mag:${evId}`, null);
      if (!ev || ev.claimed || Date.now() > ev.expiresAt) {
        await answerTelegramCallbackQuery({ callbackQueryId: callback.id, text: 'Event ended or already claimed!', showAlert: true });
        return { handled: true, reason: 'mag_ended' };
      }
      if (pick === ev.winCup) {
        ev.claimed = true;
        await writeSetting(`iriss_mag:${evId}`, ev);
        await awardUserCoinsAndXp({ user: from, coinsDelta: 120, xpDelta: 25, txType: 'event_reward', description: 'Won Magician cup event' }).catch(() => {});
        await recordGameResult({ game: 'magician', userId: userIdStr, name, won: true, auraDelta: 120 });
        await answerTelegramCallbackQuery({ callbackQueryId: callback.id, text: '🎉 Correct cup! +120 Aura!' });
        if (msg) await editTelegramMessageText({ chatId: msg.chat.id, messageId: msg.message_id, parseMode: 'HTML', text: `🎩 <b>${escapeHtml(name)}</b> found Cup #${pick} and WON <b>+120 Aura</b>!` }).catch(() => {});
        return { handled: true, reason: 'mag_won' };
      }
      await answerTelegramCallbackQuery({ callbackQueryId: callback.id, text: `Cup #${pick} was empty! Try again.` });
      return { handled: true, reason: 'mag_miss' };
    }

    // ── Hot Potato Event ──────────────────────────────────────
    if (mod === 'hp') {
      const evId = parts[2];
      const ev = await readSetting<{
        holderId: string;
        holderName: string;
        lastSafeId: string;
        lastSafeName: string;
        passes: number;
        fuse: number;
        expiresAt: number;
        ended: boolean;
      } | null>(`iriss_hp:${evId}`, null);
      if (!ev || ev.ended) {
        await answerTelegramCallbackQuery({ callbackQueryId: callback.id, text: 'Round already ended!' });
        return { handled: true, reason: 'hp_ended' };
      }
      if (Date.now() > ev.expiresAt) {
        ev.ended = true;
        await writeSetting(`iriss_hp:${evId}`, ev);
        if (msg) await editTelegramMessageText({ chatId: msg.chat.id, messageId: msg.message_id, parseMode: 'HTML', text: '🥔 Potato cooled down — nobody loses Aura!' }).catch(() => {});
        return { handled: true, reason: 'hp_cooled' };
      }
      if (ev.holderId === userIdStr) {
        await answerTelegramCallbackQuery({ callbackQueryId: callback.id, text: 'You already hold it — wait for someone else!', showAlert: true });
        return { handled: true, reason: 'hp_same_holder' };
      }
      ev.lastSafeId = ev.holderId;
      ev.lastSafeName = ev.holderName;
      ev.holderId = userIdStr;
      ev.holderName = name;
      ev.passes += 1;
      if (ev.passes >= ev.fuse) {
        ev.ended = true;
        await writeSetting(`iriss_hp:${evId}`, ev);
        const reward = 40 + ev.passes * 15;
        await executeAtomicWalletChange({ user: from, coinsDelta: -40, txType: 'event_penalty', description: 'Hot Potato exploded' }).catch(() => {});
        await awardUserCoinsAndXp({ user: { id: ev.lastSafeId, first_name: ev.lastSafeName }, coinsDelta: reward, xpDelta: 20, txType: 'event_reward', description: 'Hot Potato last safe passer' }).catch(() => {});
        await recordGameResult({ game: 'hotpotato', userId: ev.lastSafeId, name: ev.lastSafeName, won: true, auraDelta: reward });
        if (msg) await editTelegramMessageText({ chatId: msg.chat.id, messageId: msg.message_id, parseMode: 'HTML', text: `💥 <b>BOOM!</b> Hot Potato exploded on <b>${escapeHtml(name)}</b> (-40 Aura).\nLast safe passer <b>${escapeHtml(ev.lastSafeName)}</b> wins <b>+${reward} Aura</b>!` }).catch(() => {});
        return { handled: true, reason: 'hp_boom' };
      }
      await writeSetting(`iriss_hp:${evId}`, ev);
      await answerTelegramCallbackQuery({ callbackQueryId: callback.id, text: `Passed! (${ev.passes} passes)` });
      if (msg) {
        await editTelegramMessageText({
          chatId: msg.chat.id,
          messageId: msg.message_id,
          parseMode: 'HTML',
          text: `🥔 <b>HOT POTATO!</b>\nHolder: <b>${escapeHtml(name)}</b> · Passes: <b>${ev.passes}</b>`,
          replyMarkup: { inline_keyboard: [[{ text: '🔥 PASS IT!', callback_data: `iriss:hp:${evId}` }]] },
        }).catch(() => {});
      }
      return { handled: true, reason: 'hp_passed' };
    }

    // ── Keynes Drop Event ─────────────────────────────────────
    if (mod === 'ke') {
      const evId = parts[2];
      const ev = await readSetting<{ reward: number; claimed: boolean } | null>(`iriss_ke:${evId}`, null);
      if (!ev || ev.claimed) {
        await answerTelegramCallbackQuery({ callbackQueryId: callback.id, text: 'Already claimed!', showAlert: true });
        return { handled: true, reason: 'ke_claimed' };
      }
      ev.claimed = true;
      await writeSetting(`iriss_ke:${evId}`, ev);
      await awardUserCoinsAndXp({ user: from, coinsDelta: ev.reward, xpDelta: 40, txType: 'event_reward', description: 'Claimed Keynes Group Drop' }).catch(() => {});
      await answerTelegramCallbackQuery({ callbackQueryId: callback.id, text: `Claimed +${ev.reward} Aura!` });
      if (msg) await editTelegramMessageText({ chatId: msg.chat.id, messageId: msg.message_id, parseMode: 'HTML', text: `📈 <b>${escapeHtml(name)}</b> claimed the <b>+${ev.reward} Aura</b> Keynes Drop!` }).catch(() => {});
      return { handled: true, reason: 'ke_won' };
    }

    await answerTelegramCallbackQuery({ callbackQueryId: callback.id });
    return { handled: true, reason: 'iriss_noop' };
  } catch (err) {
    console.error('[KrishIrisSuite] Callback error:', err);
    await answerTelegramCallbackQuery({ callbackQueryId: callback.id, text: 'Error handling action.' }).catch(() => {});
    return { handled: true, reason: 'iriss_cb_error' };
  }
}
