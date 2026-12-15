import crypto from 'crypto';
import { and, desc, eq, sql } from 'drizzle-orm';
import { db } from '../db';
import { groups, groupUserStats, minesUserStats, tgPlayableGames } from '../db/schema';
import { escapeHtml } from './bot-leaderboard.ts';
import type {
  BroadcastCommandMessage as TelegramMessage,
  TelegramCallbackQuery,
} from './broadcast-commands.ts';
import {
  answerTelegramCallbackQuery,
  editTelegramMessageText,
  isPermanentTelegramSendError,
  sendTelegramMessage,
} from './telegram.ts';
import {
  awardUserCoinsAndXp,
  ensureTgUserProfile,
  formatUserLabel,
  goldHeader,
} from './bot-ultimate-economy';
import { trackChallengeActivity } from './challenge-system.ts';

export interface UltimateGameResult {
  handled: boolean;
  failed?: boolean;
  reason?: string;
  command: string;
  replyMessageId?: number;
}

// ============================================================
// 20 PLAYABLE GAME COMMANDS
// ============================================================

export const ULTIMATE_GAME_COMMAND_NAMES = new Set<string>([
  'quiz',
  'trivia',
  'riddle',
  'mathgame',
  'wordgame',
  'tictactoe',
  'connect4',
  'guessnumber',
  'emojiquiz',
  'flagquiz',
  'capitalquiz',
  'numberpuzzle',
  'wordchain',
  'scramble',
  'fasttype',
  'memorygame',
  'reaction',
  '2048',
  'mines',
  'blackjack',
  'guess',
  'gameleaderboard',
]);

// In-memory fast-path guard for chats with active text-answer games
// (zero DB queries on normal group chatter when no text game is running in that chat)
const TEXT_ANSWER_GAME_TYPES = new Set([
  'riddle',
  'wordgame',
  'guessnumber',
  'wordchain',
  'scramble',
  'fasttype',
]);
const activeUltimateGameChats = new Set<string>();
let activeGameChatsLoaded = false;

async function ensureActiveGameChatsLoaded(): Promise<void> {
  if (activeGameChatsLoaded) return;
  activeGameChatsLoaded = true;
  try {
    const rows = await db
      .select({ chatId: tgPlayableGames.chatId, gameType: tgPlayableGames.gameType })
      .from(tgPlayableGames)
      .where(eq(tgPlayableGames.status, 'active'))
      .limit(300);
    for (const r of rows) {
      if (TEXT_ANSWER_GAME_TYPES.has(r.gameType)) {
        activeUltimateGameChats.add(r.chatId);
      }
    }
  } catch {
    // Non-fatal
  }
}

// ============================================================
// CURATED QUESTION & WORD BANKS
// ============================================================

interface McqItem {
  q: string;
  options: [string, string, string, string];
  answerIndex: number;
  category?: string;
}

const QUIZ_BANK: McqItem[] = [
  { q: 'Which planet is known as the Red Planet?', options: ['Venus', 'Mars', 'Jupiter', 'Mercury'], answerIndex: 1, category: 'Space' },
  { q: 'What is the largest ocean on Earth?', options: ['Atlantic Ocean', 'Indian Ocean', 'Pacific Ocean', 'Arctic Ocean'], answerIndex: 2, category: 'Geography' },
  { q: 'How many continents are there on Earth?', options: ['5', '6', '7', '8'], answerIndex: 2, category: 'Geography' },
  { q: 'Which gas do plants absorb from the atmosphere for photosynthesis?', options: ['Oxygen', 'Nitrogen', 'Carbon Dioxide', 'Helium'], answerIndex: 2, category: 'Science' },
  { q: 'Who painted the Mona Lisa?', options: ['Vincent van Gogh', 'Pablo Picasso', 'Leonardo da Vinci', 'Michelangelo'], answerIndex: 2, category: 'Art' },
  { q: 'What is the chemical symbol for Gold?', options: ['Gd', 'Au', 'Ag', 'Go'], answerIndex: 1, category: 'Chemistry' },
  { q: 'Which country gifted the Statue of Liberty to the USA?', options: ['United Kingdom', 'Spain', 'France', 'Italy'], answerIndex: 2, category: 'History' },
  { q: 'What is the fastest land animal in the world?', options: ['Lion', 'Cheetah', 'Pronghorn', 'Greyhound'], answerIndex: 1, category: 'Nature' },
  { q: 'Which programming language is primarily used for web page interactivity?', options: ['JavaScript', 'COBOL', 'Fortran', 'Assembly'], answerIndex: 0, category: 'Tech' },
  { q: 'How many squares are on a standard chessboard?', options: ['48', '56', '64', '72'], answerIndex: 2, category: 'Games' },
  { q: 'What is the hardest natural substance on Earth?', options: ['Titanium', 'Quartz', 'Diamond', 'Obsidian'], answerIndex: 2, category: 'Science' },
  { q: 'Which instrument has 88 keys?', options: ['Accordion', 'Piano', 'Harpsichord', 'Violin'], answerIndex: 1, category: 'Music' },
  { q: 'What is the smallest prime number?', options: ['0', '1', '2', '3'], answerIndex: 2, category: 'Math' },
  { q: 'Which organ pumps blood throughout the human body?', options: ['Lungs', 'Liver', 'Heart', 'Kidney'], answerIndex: 2, category: 'Biology' },
  { q: 'In which year did humans first land on the Moon?', options: ['1965', '1969', '1972', '1959'], answerIndex: 1, category: 'Space' },
  { q: 'Which metal is liquid at room temperature?', options: ['Mercury', 'Copper', 'Lead', 'Zinc'], answerIndex: 0, category: 'Science' },
];

const TRIVIA_BANK: McqItem[] = [
  { q: 'Which company originally created the TypeScript language?', options: ['Google', 'Meta', 'Microsoft', 'Apple'], answerIndex: 2, category: 'Tech' },
  { q: 'What does HTTP stand for?', options: ['HyperText Transfer Protocol', 'High Tech Transmission Port', 'Hyper Terminal Text Path', 'Host Transfer Type Process'], answerIndex: 0, category: 'Web' },
  { q: 'Which empire built Machu Picchu?', options: ['Maya', 'Aztec', 'Inca', 'Roman'], answerIndex: 2, category: 'History' },
  { q: 'How many hearts does an octopus have?', options: ['1', '2', '3', '4'], answerIndex: 2, category: 'Nature' },
  { q: 'What is the speed of light in vacuum (approx)?', options: ['300,000 km/s', '150,000 km/s', '30,000 km/s', '1,000,000 km/s'], answerIndex: 0, category: 'Physics' },
  { q: 'Which ancient wonder was located in Alexandria, Egypt?', options: ['Hanging Gardens', 'Colossus', 'The Great Lighthouse', 'Temple of Artemis'], answerIndex: 2, category: 'History' },
  { q: 'Which element has the atomic number 1?', options: ['Helium', 'Oxygen', 'Hydrogen', 'Carbon'], answerIndex: 2, category: 'Chemistry' },
  { q: 'Which city hosted the first modern Olympic Games in 1896?', options: ['Paris', 'London', 'Athens', 'Rome'], answerIndex: 2, category: 'Sports' },
  { q: 'What is the largest bone in the human body?', options: ['Tibia', 'Femur', 'Humerus', 'Pelvis'], answerIndex: 1, category: 'Biology' },
  { q: 'Which river flows through Cairo?', options: ['Amazon', 'Tigris', 'Nile', 'Danube'], answerIndex: 2, category: 'Geography' },
  { q: 'Who wrote the theory of general relativity?', options: ['Isaac Newton', 'Nikola Tesla', 'Albert Einstein', 'Niels Bohr'], answerIndex: 2, category: 'Physics' },
  { q: 'Which database uses SQL tables and ACID transactions?', options: ['PostgreSQL', 'Redis PubSub', 'Memcached', 'DNS'], answerIndex: 0, category: 'Tech' },
];

const EMOJI_QUIZ_BANK: McqItem[] = [
  { q: '🦁👑🌅 — Guess the classic movie!', options: ['Jungle Book', 'The Lion King', 'Madagascar', 'Tarzan'], answerIndex: 1 },
  { q: '🕷️🧑🏙️ — Guess the superhero!', options: ['Batman', 'Iron Man', 'Spider-Man', 'Ant-Man'], answerIndex: 2 },
  { q: '🚢🧊💔 — Guess the famous movie!', options: ['Titanic', 'Avatar', 'Poseidon', 'Jaws'], answerIndex: 0 },
  { q: '🧙‍♂️💍🌋 — Guess the fantasy trilogy!', options: ['Harry Potter', 'Narnia', 'Lord of the Rings', 'Eragon'], answerIndex: 2 },
  { q: '❄️👸⛄ — Guess the animated film!', options: ['Brave', 'Tangled', 'Frozen', 'Moana'], answerIndex: 2 },
  { q: '🦖🏞️🚁 — Guess the movie!', options: ['King Kong', 'Jurassic Park', 'Godzilla', 'Ice Age'], answerIndex: 1 },
  { q: '⚡👓🪄 — Guess the series!', options: ['Percy Jackson', 'Harry Potter', 'Doctor Strange', 'Merlin'], answerIndex: 1 },
  { q: '🦇🃏🌃 — Guess the movie!', options: ['The Dark Knight', 'Venom', 'Watchmen', 'Deadpool'], answerIndex: 0 },
  { q: '🤖🌱🚀 — Guess the Pixar movie!', options: ['Cars', 'WALL-E', 'Up', 'Coco'], answerIndex: 1 },
  { q: '🍕🐢🥷 — Guess the team!', options: ['Power Rangers', 'Avengers', 'Teenage Mutant Ninja Turtles', 'X-Men'], answerIndex: 2 },
  { q: '🏎️💨👨‍👩‍👧‍👦 — Guess the franchise!', options: ['Need for Speed', 'Fast & Furious', 'Cars', 'Ford v Ferrari'], answerIndex: 1 },
  { q: '👻🚫🔫 — Guess the movie!', options: ['Ghostbusters', 'Casper', 'Beetlejuice', 'Poltergeist'], answerIndex: 0 },
];

const FLAG_QUIZ_BANK: McqItem[] = [
  { q: '🇮🇳 Which country does this flag belong to?', options: ['Ireland', 'India', 'Niger', 'Iran'], answerIndex: 1 },
  { q: '🇯🇵 Which country does this flag belong to?', options: ['South Korea', 'China', 'Japan', 'Palau'], answerIndex: 2 },
  { q: '🇧🇷 Which country does this flag belong to?', options: ['Argentina', 'Brazil', 'Portugal', 'Colombia'], answerIndex: 1 },
  { q: '🇨🇦 Which country does this flag belong to?', options: ['Switzerland', 'Austria', 'Canada', 'Peru'], answerIndex: 2 },
  { q: '🇩🇪 Which country does this flag belong to?', options: ['Belgium', 'Germany', 'Netherlands', 'Poland'], answerIndex: 1 },
  { q: '🇫🇷 Which country does this flag belong to?', options: ['Italy', 'Russia', 'France', 'Netherlands'], answerIndex: 2 },
  { q: '🇰🇷 Which country does this flag belong to?', options: ['South Korea', 'Japan', 'Taiwan', 'Vietnam'], answerIndex: 0 },
  { q: '🇦🇺 Which country does this flag belong to?', options: ['New Zealand', 'United Kingdom', 'Australia', 'Fiji'], answerIndex: 2 },
  { q: '🇨🇭 Which country does this flag belong to?', options: ['Denmark', 'Switzerland', 'Norway', 'Georgia'], answerIndex: 1 },
  { q: '🇪🇬 Which country does this flag belong to?', options: ['Iraq', 'Syria', 'Egypt', 'Yemen'], answerIndex: 2 },
  { q: '🇲🇽 Which country does this flag belong to?', options: ['Italy', 'Mexico', 'Spain', 'Hungary'], answerIndex: 1 },
  { q: '🇹🇷 Which country does this flag belong to?', options: ['Tunisia', 'Pakistan', 'Turkey', 'Morocco'], answerIndex: 2 },
];

const CAPITAL_QUIZ_BANK: McqItem[] = [
  { q: 'What is the capital of Japan?', options: ['Osaka', 'Kyoto', 'Tokyo', 'Nagoya'], answerIndex: 2 },
  { q: 'What is the capital of Australia?', options: ['Sydney', 'Melbourne', 'Canberra', 'Brisbane'], answerIndex: 2 },
  { q: 'What is the capital of Canada?', options: ['Toronto', 'Vancouver', 'Ottawa', 'Montreal'], answerIndex: 2 },
  { q: 'What is the capital of Brazil?', options: ['Rio de Janeiro', 'Sao Paulo', 'Brasilia', 'Salvador'], answerIndex: 2 },
  { q: 'What is the capital of India?', options: ['Mumbai', 'New Delhi', 'Bengaluru', 'Kolkata'], answerIndex: 1 },
  { q: 'What is the capital of Egypt?', options: ['Alexandria', 'Luxor', 'Cairo', 'Giza'], answerIndex: 2 },
  { q: 'What is the capital of South Korea?', options: ['Busan', 'Incheon', 'Seoul', 'Daegu'], answerIndex: 2 },
  { q: 'What is the capital of France?', options: ['Lyon', 'Marseille', 'Paris', 'Nice'], answerIndex: 2 },
  { q: 'What is the capital of Turkey?', options: ['Istanbul', 'Ankara', 'Izmir', 'Antalya'], answerIndex: 1 },
  { q: 'What is the capital of Switzerland?', options: ['Zurich', 'Geneva', 'Bern', 'Basel'], answerIndex: 2 },
  { q: 'What is the capital of Germany?', options: ['Munich', 'Frankfurt', 'Berlin', 'Hamburg'], answerIndex: 2 },
  { q: 'What is the capital of Italy?', options: ['Milan', 'Venice', 'Rome', 'Florence'], answerIndex: 2 },
];

const RIDDLE_BANK: Array<{ q: string; answer: string; hint: string }> = [
  { q: 'I speak without a mouth and hear without ears. I have no body, but I come alive with wind. What am I?', answer: 'echo', hint: 'You hear it bounce back in mountains.' },
  { q: 'The more of this there is, the less you see. What is it?', answer: 'darkness', hint: 'Turn off all the lights.' },
  { q: 'What has keys that open no locks?', answer: 'piano', hint: 'A musical instrument (or keyboard).' },
  { q: 'What gets wetter the more it dries?', answer: 'towel', hint: 'Used right after a shower.' },
  { q: 'I have cities, but no houses. I have mountains, but no trees. I have water, but no fish. What am I?', answer: 'map', hint: 'Travelers use it to navigate.' },
  { q: 'What has hands, but cannot clap?', answer: 'clock', hint: 'It hangs on the wall and tells time.' },
  { q: 'What has to be broken before you can use it?', answer: 'egg', hint: 'Popular breakfast item.' },
  { q: 'What runs all around a backyard, yet never moves?', answer: 'fence', hint: 'Surrounds a house property.' },
  { q: 'What can you catch, but never throw?', answer: 'cold', hint: 'Makes you sneeze in winter.' },
  { q: 'What goes up but never comes down?', answer: 'age', hint: 'Increases every birthday.' },
];

const WORDGAME_BANK: Array<{ word: string; category: string; clue: string }> = [
  { word: 'telegram', category: 'App', clue: 'Fast cloud messaging platform with bots & groups' },
  { word: 'champion', category: 'Ranking', clue: 'Number one winner of a tournament or leaderboard' },
  { word: 'diamond', category: 'Gem', clue: 'Sparkling precious stone and hardest natural mineral' },
  { word: 'volcano', category: 'Nature', clue: 'Mountain that erupts molten lava' },
  { word: 'galaxy', category: 'Space', clue: 'Massive system of billions of stars like the Milky Way' },
  { word: 'phoenix', category: 'Mythology', clue: 'Legendary fire bird that rises from its ashes' },
  { word: 'compass', category: 'Tool', clue: 'Device with a magnetic needle pointing north' },
  { word: 'pyramid', category: 'History', clue: 'Ancient triangular monument in Egypt' },
  { word: 'horizon', category: 'Nature', clue: 'Line where the earth meets the sky' },
  { word: 'treasure', category: 'Adventure', clue: 'Hidden chest full of gold coins and jewels' },
  { word: 'velocity', category: 'Physics', clue: 'Speed of an object in a given direction' },
  { word: 'obsidian', category: 'Mineral', clue: 'Jet-black volcanic glass used for royal themes' },
];

const FASTTYPE_SENTENCES = [
  'gold crowns belong to the fastest typists in the arena',
  'royal champions never stop climbing the telegram leaderboard',
  'speed and precision unlock legendary rewards in every match',
  'practice daily to sharpen your reflexes and beat your record',
  'teamwork turns small telegram groups into unstoppable empires',
  'victory favors players who focus under high speed pressure',
  'every single message builds momentum toward the top rank',
  'lightning fingers win the golden crown of the championship',
];

function randInt(min: number, max: number): number {
  return min + crypto.randomInt(max - min + 1);
}

function pickRandom<T>(arr: readonly T[]): T {
  return arr[crypto.randomInt(arr.length)];
}

function scrambleWord(word: string): string {
  const letters = word.split('');
  for (let attempt = 0; attempt < 10; attempt++) {
    for (let i = letters.length - 1; i > 0; i--) {
      const j = crypto.randomInt(i + 1);
      [letters[i], letters[j]] = [letters[j], letters[i]];
    }
    if (letters.join('') !== word) break;
  }
  return letters.join('').toUpperCase();
}

function generateMathQuestion(): McqItem {
  const opIdx = crypto.randomInt(3);
  let a = 0;
  let b = 0;
  let ans = 0;
  let expr = '';
  if (opIdx === 0) {
    a = randInt(12, 85);
    b = randInt(11, 79);
    ans = a + b;
    expr = `${a} + ${b}`;
  } else if (opIdx === 1) {
    a = randInt(35, 120);
    b = randInt(10, a - 5);
    ans = a - b;
    expr = `${a} - ${b}`;
  } else {
    a = randInt(4, 16);
    b = randInt(3, 14);
    ans = a * b;
    expr = `${a} × ${b}`;
  }

  const wrongSet = new Set<number>();
  while (wrongSet.size < 3) {
    const delta = pickRandom([-12, -9, -6, -4, -3, -2, -1, 1, 2, 3, 4, 6, 9, 12]);
    const cand = ans + delta;
    if (cand !== ans && cand >= 0) wrongSet.add(cand);
  }
  const all = [ans, ...Array.from(wrongSet)];
  for (let i = all.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [all[i], all[j]] = [all[j], all[i]];
  }
  const answerIndex = all.indexOf(ans);
  return {
    q: `Solve: <b>${expr} = ?</b>`,
    options: [String(all[0]), String(all[1]), String(all[2]), String(all[3])],
    answerIndex,
    category: 'Math Sprint',
  };
}

// ============================================================
// REWARD RECORDING (COINS + XP + GROUP GAME POINTS)
// ============================================================

async function recordGameOutcome(params: {
  chatId: string;
  groupId: number | null;
  user: { id: number; first_name?: string; last_name?: string; username?: string };
  won: boolean;
  coins: number;
  xp: number;
  gamePoints: number;
  gameType: string;
  txSuffix: string;
}): Promise<void> {
  try {
    if (params.coins > 0 || params.xp > 0) {
      await awardUserCoinsAndXp({
        user: params.user,
        coinsDelta: params.coins,
        xpDelta: params.xp,
        txKey: `game_${params.gameType}_${params.txSuffix}_${params.user.id}`,
        txType: 'game_win',
        description: `${params.gameType} ${params.won ? 'victory' : 'reward'} (+${params.coins} coins)`,
      });
    } else {
      await ensureTgUserProfile(params.user);
    }

    if (params.groupId) {
      const tgUserId = String(params.user.id);
      await db
        .insert(groupUserStats)
        .values({
          groupId: params.groupId,
          telegramChatId: params.chatId,
          telegramUserId: tgUserId,
          username: params.user.username || null,
          firstName: params.user.first_name || 'Player',
          lastName: params.user.last_name || null,
          gamePoints: params.gamePoints,
          rankingPoints: Math.max(1, Math.round(params.gamePoints / 2)),
          gamesPlayed: 1,
          gamesWon: params.won ? 1 : 0,
          gamesLost: params.won ? 0 : 1,
          messagesCount: 0,
          lastActiveAt: new Date(),
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: [groupUserStats.groupId, groupUserStats.telegramUserId],
          set: {
            username: params.user.username || null,
            firstName: params.user.first_name || 'Player',
            gamePoints: sql`${groupUserStats.gamePoints} + ${params.gamePoints}`,
            rankingPoints: sql`${groupUserStats.rankingPoints} + ${Math.max(1, Math.round(params.gamePoints / 2))}`,
            gamesPlayed: sql`${groupUserStats.gamesPlayed} + 1`,
            gamesWon: sql`${groupUserStats.gamesWon} + ${params.won ? 1 : 0}`,
            gamesLost: sql`${groupUserStats.gamesLost} + ${params.won ? 0 : 1}`,
            lastActiveAt: new Date(),
            updatedAt: new Date(),
          },
        });
    }

    if (params.won) {
      await trackChallengeActivity({
        chatId: params.chatId,
        metric: 'games',
        user: params.user,
        increment: 1,
      }).catch(() => {});
    }
  } catch (err) {
    console.warn('[UltimateGames] recordGameOutcome non-fatal error:', err);
  }
}

async function recordMinesStats(userId: number, won: boolean, hitBomb: boolean, score: number): Promise<void> {
  try {
    await db
      .insert(minesUserStats)
      .values({
        userId,
        played: 1,
        won: won ? 1 : 0,
        bombsHit: hitBomb ? 1 : 0,
        bestScore: score,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: minesUserStats.userId,
        set: {
          played: sql`${minesUserStats.played} + 1`,
          won: sql`${minesUserStats.won} + ${won ? 1 : 0}`,
          bombsHit: sql`${minesUserStats.bombsHit} + ${hitBomb ? 1 : 0}`,
          bestScore: sql`GREATEST(${minesUserStats.bestScore}, ${score})`,
          updatedAt: new Date(),
        },
      });
  } catch (err) {
    console.warn('[UltimateGames] minesUserStats update failed:', err);
  }
}

// ============================================================
// GAME BOARD RENDERERS
// ============================================================

function renderMcqGame(
  gameId: number,
  gameType: string,
  title: string,
  state: {
    q: string;
    options: string[];
    answerIndex: number;
    category?: string;
    pickedIndex?: number;
    winnerName?: string;
    attempts?: number;
  },
  finished: boolean
) {
  const letters = ['A', 'B', 'C', 'D'];
  const lines = [
    goldHeader(title, state.category ? `Category: ${state.category}` : 'Tap an option below to answer!'),
    '',
    `❓ ${state.q}`,
    '',
  ];
  state.options.forEach((opt, i) => {
    let prefix = `<b>${letters[i]}.</b>`;
    if (finished) {
      if (i === state.answerIndex) prefix = `✅ <b>${letters[i]}.</b>`;
      else if (i === state.pickedIndex) prefix = `❌ <b>${letters[i]}.</b>`;
    }
    lines.push(`${prefix} ${escapeHtml(opt)}`);
  });

  if (finished) {
    lines.push('');
    if (state.winnerName) {
      lines.push(`🏆 <b>Correct!</b> Solved by <b>${escapeHtml(state.winnerName)}</b> (+40 coins · +20 XP)`);
    } else {
      lines.push(`💡 Correct Answer: <b>${letters[state.answerIndex]}. ${escapeHtml(state.options[state.answerIndex])}</b>`);
    }
  }

  const keyboard: Array<Array<{ text: string; callback_data: string }>> = [];
  if (!finished) {
    keyboard.push(
      [0, 1].map((i) => ({
        text: `${letters[i]}: ${state.options[i].slice(0, 20)}`,
        callback_data: `ug:${gameId}:ans:${i}`,
      })),
      [2, 3].map((i) => ({
        text: `${letters[i]}: ${state.options[i].slice(0, 20)}`,
        callback_data: `ug:${gameId}:ans:${i}`,
      })),
      [{ text: '⏭️ Reveal & Next', callback_data: `ug:${gameId}:skip` }]
    );
  } else {
    keyboard.push([{ text: `🔄 Play Another /${gameType}`, callback_data: `ug:${gameId}:new:${gameType}` }]);
  }

  return { text: lines.join('\n'), replyMarkup: { inline_keyboard: keyboard } };
}

// --- MINES 5x5 ---
interface MinesState {
  bombs: number[]; // 5 indices in 0..24
  revealed: number[];
  score: number;
  hitBomb: boolean;
  cashedOut: boolean;
}

function createMinesState(): MinesState {
  const set = new Set<number>();
  while (set.size < 5) {
    set.add(crypto.randomInt(25));
  }
  return {
    bombs: Array.from(set),
    revealed: [],
    score: 0,
    hitBomb: false,
    cashedOut: false,
  };
}

function renderMinesGame(gameId: number, ownerName: string, state: MinesState, status: string) {
  const finished = status !== 'active';
  const gemsFound = state.revealed.filter((i) => !state.bombs.includes(i)).length;
  const lines = [
    goldHeader('ROYAL MINES (5×5)', `Player: ${ownerName} · 20 Gems · 5 Bombs`),
    '',
    `💎 <b>Gems Found:</b> <code>${gemsFound}/20</code>`,
    `🏆 <b>Score:</b> <code>${state.score}</code> pts  ·  💰 <b>Payout:</b> <code>${state.score * 2}</code> coins`,
  ];
  if (state.hitBomb) {
    lines.push('', '💥 <b>BOOM! You hit a bomb!</b> Better luck next round.');
  } else if (state.cashedOut) {
    lines.push('', `✨ <b>CASHED OUT!</b> You banked <b>+${state.score * 2} coins</b> &amp; <b>+${state.score} game pts</b>!`);
  } else if (gemsFound === 20) {
    lines.push('', '👑 <b>PERFECT CLEAR!</b> You found all 20 gems!');
  } else {
    lines.push('', '<i>Tap tiles to uncover 💎 gems (+10 pts each). Cash out before hitting a 💣 bomb!</i>');
  }

  const keyboard: Array<Array<{ text: string; callback_data: string }>> = [];
  for (let r = 0; r < 5; r++) {
    const row: Array<{ text: string; callback_data: string }> = [];
    for (let c = 0; c < 5; c++) {
      const idx = r * 5 + c;
      const isRevealed = state.revealed.includes(idx);
      const isBomb = state.bombs.includes(idx);
      let label = '⬜';
      if (isRevealed) {
        label = isBomb ? '💥' : '💎';
      } else if (finished && isBomb) {
        label = '💣';
      }
      row.push({
        text: label,
        callback_data: finished || isRevealed ? `ug:${gameId}:noop` : `ug:${gameId}:tile:${idx}`,
      });
    }
    keyboard.push(row);
  }

  if (!finished) {
    keyboard.push([
      { text: `💰 Cash Out (+${state.score * 2}c)`, callback_data: `ug:${gameId}:cashout` },
      { text: '❌ Close', callback_data: `ug:${gameId}:close` },
    ]);
  } else {
    keyboard.push([
      { text: '🔄 New Mines Game', callback_data: `ug:${gameId}:new:mines` },
    ]);
  }

  return { text: lines.join('\n'), replyMarkup: { inline_keyboard: keyboard } };
}

// --- TIC TAC TOE ---
interface TttState {
  board: Array<'' | 'X' | 'O'>;
  turn: 'X' | 'O';
  vsBot: boolean;
  winner?: 'X' | 'O' | 'DRAW';
}

const TTT_WINS = [
  [0, 1, 2], [3, 4, 5], [6, 7, 8],
  [0, 3, 6], [1, 4, 7], [2, 5, 8],
  [0, 4, 8], [2, 4, 6],
];

function checkTttWinner(board: Array<'' | 'X' | 'O'>): 'X' | 'O' | 'DRAW' | undefined {
  for (const [a, b, c] of TTT_WINS) {
    if (board[a] && board[a] === board[b] && board[a] === board[c]) return board[a];
  }
  if (board.every((cell) => cell !== '')) return 'DRAW';
  return undefined;
}

function pickTttBotMove(board: Array<'' | 'X' | 'O'>): number {
  const empty = board.map((v, i) => (v === '' ? i : -1)).filter((i) => i >= 0);
  // Try winning move
  for (const idx of empty) {
    const copy = [...board];
    copy[idx] = 'O';
    if (checkTttWinner(copy) === 'O') return idx;
  }
  // Block player win
  for (const idx of empty) {
    const copy = [...board];
    copy[idx] = 'X';
    if (checkTttWinner(copy) === 'X') return idx;
  }
  if (board[4] === '') return 4;
  return pickRandom(empty);
}

function renderTttGame(
  gameId: number,
  ownerName: string,
  opponentName: string | null,
  state: TttState,
  status: string
) {
  const finished = status !== 'active';
  const p2 = state.vsBot ? '🤖 Krish Bot' : opponentName || 'Waiting for Player O...';
  const lines = [
    goldHeader('TIC-TAC-TOE ARENA', '3×3 Tactical Duel'),
    '',
    `❌ <b>Player X:</b> ${escapeHtml(ownerName)}`,
    `⭕ <b>Player O:</b> ${escapeHtml(p2)}`,
    '',
  ];
  if (state.winner === 'DRAW') {
    lines.push('🤝 <b>Result: DRAW!</b> Both players earn +15 coins!');
  } else if (state.winner === 'X') {
    lines.push(`🏆 <b>Winner:</b> ❌ <b>${escapeHtml(ownerName)}</b> (+60 coins · +30 XP)!`);
  } else if (state.winner === 'O') {
    lines.push(`🏆 <b>Winner:</b> ⭕ <b>${escapeHtml(p2)}</b>!`);
  } else {
    lines.push(`🎯 <b>Current Turn:</b> ${state.turn === 'X' ? `❌ ${escapeHtml(ownerName)}` : `⭕ ${escapeHtml(p2)}`}`);
  }

  const keyboard: Array<Array<{ text: string; callback_data: string }>> = [];
  for (let r = 0; r < 3; r++) {
    const row: Array<{ text: string; callback_data: string }> = [];
    for (let c = 0; c < 3; c++) {
      const idx = r * 3 + c;
      const val = state.board[idx];
      row.push({
        text: val === 'X' ? '❌' : val === 'O' ? '⭕' : '⬜',
        callback_data: finished || val !== '' ? `ug:${gameId}:noop` : `ug:${gameId}:ttt:${idx}`,
      });
    }
    keyboard.push(row);
  }
  if (!finished && !state.vsBot && !opponentName) {
    keyboard.push([
      { text: '🙋 Join as Player O', callback_data: `ug:${gameId}:join` },
      { text: '🤖 Play vs Bot', callback_data: `ug:${gameId}:vsbot` },
    ]);
  } else if (finished) {
    keyboard.push([{ text: '🔄 Rematch Tic-Tac-Toe', callback_data: `ug:${gameId}:new:tictactoe` }]);
  }
  return { text: lines.join('\n'), replyMarkup: { inline_keyboard: keyboard } };
}

// --- CONNECT 4 (6x7) ---
interface C4State {
  grid: number[][]; // 6 rows x 7 cols: 0 empty, 1 red, 2 yellow
  turn: 1 | 2;
  vsBot: boolean;
  winner?: 1 | 2 | 'DRAW';
}

function createC4State(): C4State {
  return {
    grid: Array.from({ length: 6 }, () => Array(7).fill(0)),
    turn: 1,
    vsBot: false,
  };
}

function dropC4Disc(grid: number[][], col: number, player: 1 | 2): number {
  for (let r = 5; r >= 0; r--) {
    if (grid[r][col] === 0) {
      grid[r][col] = player;
      return r;
    }
  }
  return -1;
}

function checkC4Winner(grid: number[][]): 1 | 2 | 'DRAW' | undefined {
  const dirs = [
    [0, 1],
    [1, 0],
    [1, 1],
    [1, -1],
  ];
  for (let r = 0; r < 6; r++) {
    for (let c = 0; c < 7; c++) {
      const p = grid[r][c];
      if (!p) continue;
      for (const [dr, dc] of dirs) {
        let count = 1;
        for (let k = 1; k < 4; k++) {
          const nr = r + dr * k;
          const nc = c + dc * k;
          if (nr >= 0 && nr < 6 && nc >= 0 && nc < 7 && grid[nr][nc] === p) {
            count++;
          }
        }
        if (count === 4) return p as 1 | 2;
      }
    }
  }
  if (grid[0].every((v) => v !== 0)) return 'DRAW';
  return undefined;
}

function renderC4Game(
  gameId: number,
  ownerName: string,
  opponentName: string | null,
  state: C4State,
  status: string
) {
  const finished = status !== 'active';
  const p2 = state.vsBot ? '🤖 Krish Bot' : opponentName || 'Waiting for Player 🟡...';
  const boardStr = state.grid
    .map((row) => row.map((cell) => (cell === 1 ? '🔴' : cell === 2 ? '🟡' : '⚫')).join(''))
    .join('\n');

  const lines = [
    goldHeader('CONNECT 4 CHAMPIONSHIP', 'Drop 4 discs in a row to win!'),
    '',
    boardStr,
    '1️⃣2️⃣3️⃣4️⃣5️⃣6️⃣7️⃣',
    '',
    `🔴 <b>P1:</b> ${escapeHtml(ownerName)}  ·  🟡 <b>P2:</b> ${escapeHtml(p2)}`,
  ];

  if (state.winner === 'DRAW') {
    lines.push('🤝 <b>Draw!</b> Board is full.');
  } else if (state.winner === 1) {
    lines.push(`🏆 <b>Winner:</b> 🔴 <b>${escapeHtml(ownerName)}</b> (+80 coins · +40 XP)!`);
  } else if (state.winner === 2) {
    lines.push(`🏆 <b>Winner:</b> 🟡 <b>${escapeHtml(p2)}</b>!`);
  } else {
    lines.push(`🎯 <b>Turn:</b> ${state.turn === 1 ? `🔴 ${escapeHtml(ownerName)}` : `🟡 ${escapeHtml(p2)}`}`);
  }

  const keyboard: Array<Array<{ text: string; callback_data: string }>> = [];
  if (!finished) {
    keyboard.push(
      [0, 1, 2, 3, 4, 5, 6].map((col) => ({
        text: `${col + 1}`,
        callback_data: state.grid[0][col] !== 0 ? `ug:${gameId}:noop` : `ug:${gameId}:c4:${col}`,
      }))
    );
    if (!state.vsBot && !opponentName) {
      keyboard.push([
        { text: '🙋 Join as 🟡', callback_data: `ug:${gameId}:join` },
        { text: '🤖 Play vs Bot', callback_data: `ug:${gameId}:vsbot` },
      ]);
    }
  } else {
    keyboard.push([{ text: '🔄 New Connect 4', callback_data: `ug:${gameId}:new:connect4` }]);
  }

  return { text: lines.join('\n'), replyMarkup: { inline_keyboard: keyboard } };
}

// --- 2048 ---
interface Game2048State {
  grid: number[][];
  score: number;
  moves: number;
  over: boolean;
}

function spawn2048Tile(grid: number[][]): void {
  const empty: Array<[number, number]> = [];
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) {
      if (grid[r][c] === 0) empty.push([r, c]);
    }
  }
  if (empty.length === 0) return;
  const [r, c] = pickRandom(empty);
  grid[r][c] = crypto.randomInt(10) === 0 ? 4 : 2;
}

function create2048State(): Game2048State {
  const grid = Array.from({ length: 4 }, () => Array(4).fill(0));
  spawn2048Tile(grid);
  spawn2048Tile(grid);
  return { grid, score: 0, moves: 0, over: false };
}

function slideLine2048(line: number[]): { next: number[]; gained: number } {
  const filtered = line.filter((v) => v !== 0);
  const out: number[] = [];
  let gained = 0;
  for (let i = 0; i < filtered.length; i++) {
    if (i + 1 < filtered.length && filtered[i] === filtered[i + 1]) {
      const merged = filtered[i] * 2;
      out.push(merged);
      gained += merged;
      i++;
    } else {
      out.push(filtered[i]);
    }
  }
  while (out.length < 4) out.push(0);
  return { next: out, gained };
}

function move2048(state: Game2048State, dir: 'up' | 'down' | 'left' | 'right'): boolean {
  const prev = JSON.stringify(state.grid);
  let gainedTotal = 0;
  if (dir === 'left' || dir === 'right') {
    for (let r = 0; r < 4; r++) {
      const row = dir === 'right' ? [...state.grid[r]].reverse() : [...state.grid[r]];
      const { next, gained } = slideLine2048(row);
      gainedTotal += gained;
      state.grid[r] = dir === 'right' ? next.reverse() : next;
    }
  } else {
    for (let c = 0; c < 4; c++) {
      const col = [state.grid[0][c], state.grid[1][c], state.grid[2][c], state.grid[3][c]];
      const input = dir === 'down' ? [...col].reverse() : col;
      const { next, gained } = slideLine2048(input);
      gainedTotal += gained;
      const finalCol = dir === 'down' ? next.reverse() : next;
      for (let r = 0; r < 4; r++) state.grid[r][c] = finalCol[r];
    }
  }
  if (JSON.stringify(state.grid) === prev) return false;
  state.score += gainedTotal;
  state.moves += 1;
  spawn2048Tile(state.grid);

  // Check if any move remains
  let canMove = false;
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) {
      const v = state.grid[r][c];
      if (v === 0) canMove = true;
      if (r < 3 && state.grid[r + 1][c] === v) canMove = true;
      if (c < 3 && state.grid[r][c + 1] === v) canMove = true;
    }
  }
  state.over = !canMove;
  return true;
}

function render2048Game(gameId: number, ownerName: string, state: Game2048State, status: string) {
  const finished = status !== 'active' || state.over;
  const rows = state.grid.map((row) =>
    row.map((n) => (n === 0 ? '  ·  ' : String(n).padStart(4, ' ') + ' ')).join('│')
  );
  const maxTile = Math.max(...state.grid.flat());
  const lines = [
    goldHeader('2048 ROYAL EDITION', `Player: ${ownerName}`),
    '',
    `<pre>${rows.join('\n─────┼─────┼─────┼─────\n')}</pre>`,
    '',
    `🏆 <b>Score:</b> <code>${state.score}</code>  ·  🔢 <b>Moves:</b> <code>${state.moves}</code>  ·  👑 <b>Max Tile:</b> <code>${maxTile}</code>`,
  ];
  if (finished) {
    lines.push('', `🏁 <b>Game Over!</b> Reward banked: <b>+${Math.min(300, Math.max(15, Math.floor(state.score / 8)))} coins</b>!`);
  }

  const keyboard = !finished
    ? [
        [{ text: '⬆️', callback_data: `ug:${gameId}:2048:up` }],
        [
          { text: '⬅️', callback_data: `ug:${gameId}:2048:left` },
          { text: '⬇️', callback_data: `ug:${gameId}:2048:down` },
          { text: '➡️', callback_data: `ug:${gameId}:2048:right` },
        ],
        [{ text: '🏁 Cash Out & End', callback_data: `ug:${gameId}:close` }],
      ]
    : [[{ text: '🔄 Play 2048 Again', callback_data: `ug:${gameId}:new:2048` }]];

  return { text: lines.join('\n'), replyMarkup: { inline_keyboard: keyboard } };
}

// --- BLACKJACK ---
interface BlackjackState {
  deck: string[];
  player: string[];
  dealer: string[];
  bet: number;
  outcome?: string;
}

function buildShuffledDeck(): string[] {
  const suits = ['♠️', '♥️', '♦️', '♣️'];
  const ranks = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
  const deck: string[] = [];
  for (const s of suits) {
    for (const r of ranks) deck.push(`${r}${s}`);
  }
  for (let i = deck.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

function handValue(hand: string[]): number {
  let total = 0;
  let aces = 0;
  for (const card of hand) {
    const rank = card.replace(/[♠️♥️♦️♣️]/gu, '');
    if (rank === 'A') {
      total += 11;
      aces++;
    } else if (['K', 'Q', 'J'].includes(rank)) {
      total += 10;
    } else {
      total += Number(rank) || 0;
    }
  }
  while (total > 21 && aces > 0) {
    total -= 10;
    aces--;
  }
  return total;
}

function renderBlackjackGame(gameId: number, ownerName: string, state: BlackjackState, status: string) {
  const finished = status !== 'active';
  const pVal = handValue(state.player);
  const dVal = handValue(state.dealer);
  const dealerText = finished
    ? `${state.dealer.join('  ')} (<b>${dVal}</b>)`
    : `${state.dealer[0]}  🂠 (<b>?</b>)`;

  const lines = [
    goldHeader('ROYAL BLACKJACK 21', `Player: ${ownerName} · Virtual Coins Only`),
    '',
    `🎩 <b>Dealer:</b> ${dealerText}`,
    `🃏 <b>Your Hand:</b> ${state.player.join('  ')} (<b>${pVal}</b>)`,
    `💰 <b>Table Stake:</b> <code>${state.bet}</code> virtual coins`,
    '',
  ];
  if (state.outcome) {
    lines.push(state.outcome);
  } else {
    lines.push('<i>Choose Hit for another card, Stand to hold, or Double Down!</i>');
  }

  const keyboard = !finished
    ? [
        [
          { text: '🃏 Hit', callback_data: `ug:${gameId}:bj:hit` },
          { text: '✋ Stand', callback_data: `ug:${gameId}:bj:stand` },
          { text: '💰 Double', callback_data: `ug:${gameId}:bj:double` },
        ],
      ]
    : [[{ text: '🔄 Deal New Hand', callback_data: `ug:${gameId}:new:blackjack` }]];

  return { text: lines.join('\n'), replyMarkup: { inline_keyboard: keyboard } };
}

// --- MEMORY GAME (4x4 = 8 PAIRS) ---
interface MemoryState {
  cards: string[]; // length 16
  matched: number[];
  flipped: number[]; // 0, 1, or 2 currently open
  moves: number;
}

function createMemoryState(): MemoryState {
  const pairs = ['👑', '💎', '🔥', '⚡', '🦁', '🎯', '🚀', '🌟'];
  const cards = [...pairs, ...pairs];
  for (let i = cards.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [cards[i], cards[j]] = [cards[j], cards[i]];
  }
  return { cards, matched: [], flipped: [], moves: 0 };
}

function renderMemoryGame(gameId: number, ownerName: string, state: MemoryState, status: string) {
  const finished = status !== 'active';
  const lines = [
    goldHeader('MEMORY MATCH (4×4)', `Player: ${ownerName}`),
    '',
    `✨ <b>Pairs Found:</b> <code>${state.matched.length / 2}/8</code>  ·  🔢 <b>Moves:</b> <code>${state.moves}</code>`,
  ];
  if (finished) {
    lines.push('', `🏆 <b>All 8 pairs matched in ${state.moves} moves!</b> (+90 coins · +45 XP)`);
  } else {
    lines.push('', '<i>Tap two cards to find matching gold pairs!</i>');
  }

  const keyboard: Array<Array<{ text: string; callback_data: string }>> = [];
  for (let r = 0; r < 4; r++) {
    const row: Array<{ text: string; callback_data: string }> = [];
    for (let c = 0; c < 4; c++) {
      const idx = r * 4 + c;
      const isOpen = state.matched.includes(idx) || state.flipped.includes(idx);
      row.push({
        text: isOpen ? state.cards[idx] : '⬛',
        callback_data: finished || state.matched.includes(idx) ? `ug:${gameId}:noop` : `ug:${gameId}:mem:${idx}`,
      });
    }
    keyboard.push(row);
  }
  if (finished) {
    keyboard.push([{ text: '🔄 Play Memory Again', callback_data: `ug:${gameId}:new:memorygame` }]);
  }
  return { text: lines.join('\n'), replyMarkup: { inline_keyboard: keyboard } };
}

// --- NUMBER PUZZLE (3x3 SLIDING 8-PUZZLE) ---
interface NumberPuzzleState {
  tiles: number[]; // 1..8 and 0 for blank
  moves: number;
}

function createSolvable8Puzzle(): NumberPuzzleState {
  // Start solved and apply 35 valid random blank slides => guaranteed 100% solvable!
  const tiles = [1, 2, 3, 4, 5, 6, 7, 8, 0];
  let blank = 8;
  let lastBlank = -1;
  for (let i = 0; i < 35; i++) {
    const r = Math.floor(blank / 3);
    const c = blank % 3;
    const neighbors: number[] = [];
    if (r > 0) neighbors.push(blank - 3);
    if (r < 2) neighbors.push(blank + 3);
    if (c > 0) neighbors.push(blank - 1);
    if (c < 2) neighbors.push(blank + 1);
    const filtered = neighbors.filter((n) => n !== lastBlank);
    const next = pickRandom(filtered.length > 0 ? filtered : neighbors);
    [tiles[blank], tiles[next]] = [tiles[next], tiles[blank]];
    lastBlank = blank;
    blank = next;
  }
  return { tiles, moves: 0 };
}

function is8PuzzleSolved(tiles: number[]): boolean {
  const target = [1, 2, 3, 4, 5, 6, 7, 8, 0];
  return tiles.every((v, i) => v === target[i]);
}

function renderNumberPuzzleGame(gameId: number, ownerName: string, state: NumberPuzzleState, status: string) {
  const finished = status !== 'active';
  const lines = [
    goldHeader('SLIDING NUMBER PUZZLE', `Player: ${ownerName}`),
    '',
    `🔢 <b>Moves:</b> <code>${state.moves}</code>`,
    finished
      ? '🏆 <b>PUZZLE SOLVED!</b> Arranged 1–8 in order! (+100 coins · +50 XP)'
      : '<i>Tap any tile next to ⬜ to slide it into order: 1 2 3 / 4 5 6 / 7 8 ⬜</i>',
  ];

  const keyboard: Array<Array<{ text: string; callback_data: string }>> = [];
  for (let r = 0; r < 3; r++) {
    const row: Array<{ text: string; callback_data: string }> = [];
    for (let c = 0; c < 3; c++) {
      const idx = r * 3 + c;
      const val = state.tiles[idx];
      row.push({
        text: val === 0 ? '⬜' : `${val}`,
        callback_data: finished || val === 0 ? `ug:${gameId}:noop` : `ug:${gameId}:np:${idx}`,
      });
    }
    keyboard.push(row);
  }
  if (!finished) {
    keyboard.push([{ text: '❌ Give Up', callback_data: `ug:${gameId}:close` }]);
  } else {
    keyboard.push([{ text: '🔄 New Number Puzzle', callback_data: `ug:${gameId}:new:numberpuzzle` }]);
  }
  return { text: lines.join('\n'), replyMarkup: { inline_keyboard: keyboard } };
}

// --- REACTION SPEED ---
interface ReactionState {
  readyAtMs: number;
  armed: boolean;
  reactionMs?: number;
  winnerName?: string;
}

function renderReactionGame(gameId: number, state: ReactionState, status: string) {
  const finished = status !== 'active';
  const lines = [
    goldHeader('LIGHTNING REACTION TEST', 'Measure your real millisecond reflex!'),
    '',
  ];
  if (finished && state.reactionMs !== undefined) {
    const grade =
      state.reactionMs < 350 ? '⚡ GODLIKE' : state.reactionMs < 700 ? '🔥 PRO REFLEX' : '👍 SOLID';
    lines.push(
      `🏆 <b>Winner:</b> ${escapeHtml(state.winnerName || 'Player')}`,
      `⏱️ <b>Reaction Time:</b> <code>${state.reactionMs} ms</code> (${grade})`,
      `💰 <b>Reward:</b> +50 coins · +25 XP`
    );
  } else if (!state.armed) {
    lines.push('🔴 <b>READY?</b> Press <b>Arm Signal</b> — then wait for <b>🟢 TAP NOW!</b>');
  } else {
    lines.push('🟢 <b>GO! GO! GO!</b> Tap the green button as fast as you can!');
  }

  const keyboard = finished
    ? [[{ text: '🔄 Test Again', callback_data: `ug:${gameId}:new:reaction` }]]
    : !state.armed
    ? [[{ text: '🔴 Arm Signal (Wait...)', callback_data: `ug:${gameId}:react:arm` }]]
    : [[{ text: '🟢 TAP NOW! ⚡', callback_data: `ug:${gameId}:react:tap` }]];

  return { text: lines.join('\n'), replyMarkup: { inline_keyboard: keyboard } };
}

// --- GUESS NUMBER ---
interface GuessNumberState {
  target: number;
  min: number;
  max: number;
  attempts: number;
  lastHint?: string;
  winnerName?: string;
}

function renderGuessNumberGame(gameId: number, state: GuessNumberState, status: string) {
  const finished = status !== 'active';
  const lines = [
    goldHeader('GUESS THE SECRET NUMBER', 'Range: 1 to 50 · Reply with any number or tap below!'),
    '',
    `🎯 <b>Current Range:</b> <code>${state.min}</code> – <code>${state.max}</code>`,
    `🔢 <b>Attempts:</b> <code>${state.attempts}</code>`,
  ];
  if (state.lastHint) lines.push(`💬 ${state.lastHint}`);
  if (finished) {
    lines.push(
      '',
      state.winnerName
        ? `🏆 <b>JACKPOT!</b> <b>${escapeHtml(state.winnerName)}</b> guessed <code>${state.target}</code> in ${state.attempts} tries! (+60 coins)`
        : `💡 The secret number was <code>${state.target}</code>.`
    );
  }

  const keyboard: Array<Array<{ text: string; callback_data: string }>> = [];
  if (!finished) {
    const span = state.max - state.min;
    const picks = new Set<number>();
    if (span <= 5) {
      for (let n = state.min; n <= state.max; n++) picks.add(n);
    } else {
      picks.add(Math.floor(state.min + span * 0.2));
      picks.add(Math.floor(state.min + span * 0.4));
      picks.add(Math.floor(state.min + span * 0.6));
      picks.add(Math.floor(state.min + span * 0.8));
    }
    keyboard.push(
      Array.from(picks)
        .sort((a, b) => a - b)
        .map((n) => ({ text: `🔢 ${n}`, callback_data: `ug:${gameId}:gn:${n}` })),
      [{ text: '⏭️ Reveal Number', callback_data: `ug:${gameId}:skip` }]
    );
  } else {
    keyboard.push([{ text: '🔄 Play Guess Number Again', callback_data: `ug:${gameId}:new:guessnumber` }]);
  }

  return { text: lines.join('\n'), replyMarkup: { inline_keyboard: keyboard } };
}

// ============================================================
// START ANY OF THE 20 GAMES
// ============================================================

async function createAndSendGame(params: {
  gameType: string;
  chatId: string;
  groupId: number | null;
  user: { id: number; first_name?: string; last_name?: string; username?: string };
  replyToMessageId?: number;
  betArg?: number;
}): Promise<{ ok: boolean; messageId?: number; gameId?: number }> {
  const ownerName = formatUserLabel(params.user);
  const ownerId = String(params.user.id);

  // Close previous active text-based game of same type in same chat so chat replies stay unambiguous
  if (TEXT_ANSWER_GAME_TYPES.has(params.gameType)) {
    await db
      .update(tgPlayableGames)
      .set({ status: 'ended', endedAt: new Date(), updatedAt: new Date() })
      .where(
        and(
          eq(tgPlayableGames.chatId, params.chatId),
          eq(tgPlayableGames.gameType, params.gameType),
          eq(tgPlayableGames.status, 'active')
        )
      );
  }

  let stateJson: Record<string, unknown> = {};
  let rewardCoins = 50;
  let rewardXp = 25;

  switch (params.gameType) {
    case 'quiz': {
      const item = pickRandom(QUIZ_BANK);
      stateJson = { ...item };
      rewardCoins = 40;
      rewardXp = 20;
      break;
    }
    case 'trivia': {
      const item = pickRandom(TRIVIA_BANK);
      stateJson = { ...item };
      rewardCoins = 45;
      rewardXp = 25;
      break;
    }
    case 'emojiquiz': {
      const item = pickRandom(EMOJI_QUIZ_BANK);
      stateJson = { ...item, category: 'Emoji Puzzle' };
      rewardCoins = 40;
      rewardXp = 20;
      break;
    }
    case 'flagquiz': {
      const item = pickRandom(FLAG_QUIZ_BANK);
      stateJson = { ...item, category: 'World Flags' };
      rewardCoins = 40;
      rewardXp = 20;
      break;
    }
    case 'capitalquiz': {
      const item = pickRandom(CAPITAL_QUIZ_BANK);
      stateJson = { ...item, category: 'World Capitals' };
      rewardCoins = 40;
      rewardXp = 20;
      break;
    }
    case 'mathgame': {
      const item = generateMathQuestion();
      stateJson = { ...item };
      rewardCoins = 40;
      rewardXp = 20;
      break;
    }
    case 'riddle': {
      const r = pickRandom(RIDDLE_BANK);
      stateJson = { q: r.q, answer: r.answer, hint: r.hint, hintShown: false };
      rewardCoins = 55;
      rewardXp = 30;
      break;
    }
    case 'wordgame': {
      const w = pickRandom(WORDGAME_BANK);
      stateJson = { word: w.word, category: w.category, clue: w.clue, revealedCount: 1 };
      rewardCoins = 55;
      rewardXp = 30;
      break;
    }
    case 'scramble': {
      const w = pickRandom(WORDGAME_BANK);
      stateJson = {
        word: w.word,
        scrambled: scrambleWord(w.word),
        category: w.category,
        hintShown: false,
      };
      rewardCoins = 50;
      rewardXp = 25;
      break;
    }
    case 'fasttype': {
      const sentence = pickRandom(FASTTYPE_SENTENCES);
      stateJson = { sentence, startedAtMs: Date.now() };
      rewardCoins = 60;
      rewardXp = 30;
      break;
    }
    case 'wordchain': {
      const starter = pickRandom(WORDGAME_BANK).word;
      stateJson = {
        currentWord: starter,
        usedWords: [starter],
        lastPlayerId: null,
        chainLength: 1,
      };
      rewardCoins = 20;
      rewardXp = 10;
      break;
    }
    case 'guessnumber': {
      stateJson = { target: randInt(1, 50), min: 1, max: 50, attempts: 0 };
      rewardCoins = 60;
      rewardXp = 30;
      break;
    }
    case 'mines': {
      stateJson = createMinesState() as unknown as Record<string, unknown>;
      rewardCoins = 100;
      rewardXp = 40;
      break;
    }
    case 'tictactoe': {
      stateJson = {
        board: ['', '', '', '', '', '', '', '', ''],
        turn: 'X',
        vsBot: false,
      };
      rewardCoins = 60;
      rewardXp = 30;
      break;
    }
    case 'connect4': {
      stateJson = createC4State() as unknown as Record<string, unknown>;
      rewardCoins = 80;
      rewardXp = 40;
      break;
    }
    case '2048': {
      stateJson = create2048State() as unknown as Record<string, unknown>;
      rewardCoins = 100;
      rewardXp = 40;
      break;
    }
    case 'blackjack': {
      const profile = await ensureTgUserProfile(params.user);
      const requestedBet = params.betArg && params.betArg >= 10 ? Math.min(500, params.betArg) : 50;
      const bet = Math.min(requestedBet, Math.max(10, profile.coins));
      const deck = buildShuffledDeck();
      const player = [deck.pop()!, deck.pop()!];
      const dealer = [deck.pop()!, deck.pop()!];
      stateJson = { deck, player, dealer, bet };
      rewardCoins = bet;
      rewardXp = 25;
      break;
    }
    case 'memorygame': {
      stateJson = createMemoryState() as unknown as Record<string, unknown>;
      rewardCoins = 90;
      rewardXp = 45;
      break;
    }
    case 'numberpuzzle': {
      stateJson = createSolvable8Puzzle() as unknown as Record<string, unknown>;
      rewardCoins = 100;
      rewardXp = 50;
      break;
    }
    case 'reaction': {
      stateJson = { readyAtMs: 0, armed: false };
      rewardCoins = 50;
      rewardXp = 25;
      break;
    }
    case 'rps': {
      stateJson = { playerPick: null, botPick: null, result: null };
      rewardCoins = 40;
      rewardXp = 15;
      break;
    }
    default:
      return { ok: false };
  }

  const [created] = await db
    .insert(tgPlayableGames)
    .values({
      chatId: params.chatId,
      groupId: params.groupId,
      gameType: params.gameType,
      ownerTelegramId: ownerId,
      ownerName,
      status: 'active',
      score: 0,
      rewardCoins,
      rewardXp,
      stateJson,
    })
    .returning();

  if (TEXT_ANSWER_GAME_TYPES.has(params.gameType)) {
    activeUltimateGameChats.add(params.chatId);
  }

  const rendered = renderGameByType(created);
  const sent = await sendTelegramMessage({
    chatId: params.chatId,
    text: rendered.text,
    parseMode: 'HTML',
    replyToMessageId: params.replyToMessageId,
    replyMarkup: rendered.replyMarkup,
  });

  if (sent.ok && sent.messageId) {
    await db
      .update(tgPlayableGames)
      .set({ boardMessageId: sent.messageId, updatedAt: new Date() })
      .where(eq(tgPlayableGames.id, created.id));
  }

  return { ok: sent.ok, messageId: sent.ok ? sent.messageId : undefined, gameId: created.id };
}

function renderGameByType(game: typeof tgPlayableGames.$inferSelect): {
  text: string;
  replyMarkup?: Record<string, unknown>;
} {
  const s = game.stateJson as Record<string, any>;
  const finished = game.status !== 'active';

  switch (game.gameType) {
    case 'quiz':
      return renderMcqGame(game.id, 'quiz', 'ROYAL QUIZ', s as any, finished);
    case 'trivia':
      return renderMcqGame(game.id, 'trivia', 'GRAND TRIVIA', s as any, finished);
    case 'emojiquiz':
      return renderMcqGame(game.id, 'emojiquiz', 'EMOJI QUIZ', s as any, finished);
    case 'flagquiz':
      return renderMcqGame(game.id, 'flagquiz', 'WORLD FLAG QUIZ', s as any, finished);
    case 'capitalquiz':
      return renderMcqGame(game.id, 'capitalquiz', 'CAPITAL CITY QUIZ', s as any, finished);
    case 'mathgame':
      return renderMcqGame(game.id, 'mathgame', 'SPEED MATH GAME', s as any, finished);
    case 'mines':
      return renderMinesGame(game.id, game.ownerName, s as MinesState, game.status);
    case 'tictactoe':
      return renderTttGame(game.id, game.ownerName, game.opponentName, s as TttState, game.status);
    case 'connect4':
      return renderC4Game(game.id, game.ownerName, game.opponentName, s as C4State, game.status);
    case '2048':
      return render2048Game(game.id, game.ownerName, s as Game2048State, game.status);
    case 'blackjack':
      return renderBlackjackGame(game.id, game.ownerName, s as BlackjackState, game.status);
    case 'memorygame':
      return renderMemoryGame(game.id, game.ownerName, s as MemoryState, game.status);
    case 'numberpuzzle':
      return renderNumberPuzzleGame(game.id, game.ownerName, s as NumberPuzzleState, game.status);
    case 'reaction':
      return renderReactionGame(game.id, s as ReactionState, game.status);
    case 'rps': {
      const finishedRps = game.status !== 'active';
      const iconMap: Record<string, string> = {
        rock: '🪨 Rock',
        paper: '📄 Paper',
        scissors: '✂️ Scissors',
      };
      const lines = [
        goldHeader('ROCK · PAPER · SCISSORS', `Player: ${game.ownerName}`),
        '',
        ...(finishedRps
          ? [
              `👤 <b>Your Pick:</b> ${iconMap[String(s.playerPick || '')] || '—'}`,
              `🤖 <b>Bot Pick:</b> ${iconMap[String(s.botPick || '')] || '—'}`,
              '',
              String(s.outcome || 'Round finished!'),
            ]
          : ['<i>Tap Rock, Paper, or Scissors below to battle KRISH BOT!</i>']),
      ];
      return {
        text: lines.join('\n'),
        replyMarkup: {
          inline_keyboard: finishedRps
            ? [[{ text: '🔄 Play RPS Again', callback_data: `ug:${game.id}:new:rps` }]]
            : [
                [
                  { text: '🪨 Rock', callback_data: `ug:${game.id}:rps:rock` },
                  { text: '📄 Paper', callback_data: `ug:${game.id}:rps:paper` },
                  { text: '✂️ Scissors', callback_data: `ug:${game.id}:rps:scissors` },
                ],
              ],
        },
      };
    }
    case 'guessnumber':
      return renderGuessNumberGame(game.id, s as GuessNumberState, game.status);
    case 'riddle': {
      const lines = [
        goldHeader('RIDDLE MASTER', 'Type your one-word answer in chat!'),
        '',
        `🧩 <i>“${escapeHtml(String(s.q || ''))}”</i>`,
      ];
      if (s.hintShown) lines.push('', `💡 <b>Hint:</b> ${escapeHtml(String(s.hint || ''))}`);
      if (finished) {
        lines.push(
          '',
          s.winnerName
            ? `🏆 <b>Solved by ${escapeHtml(String(s.winnerName))}!</b> Answer: <code>${escapeHtml(String(s.answer))}</code> (+55 coins)`
            : `💡 <b>Answer:</b> <code>${escapeHtml(String(s.answer))}</code>`
        );
      }
      return {
        text: lines.join('\n'),
        replyMarkup: {
          inline_keyboard: finished
            ? [[{ text: '🔄 Next Riddle', callback_data: `ug:${game.id}:new:riddle` }]]
            : [
                [
                  { text: '💡 Show Hint', callback_data: `ug:${game.id}:hint` },
                  { text: '⏭️ Reveal Answer', callback_data: `ug:${game.id}:skip` },
                ],
              ],
        },
      };
    }
    case 'wordgame': {
      const word = String(s.word || '');
      const revealed = Number(s.revealedCount || 1);
      const masked = word
        .split('')
        .map((ch, idx) => (idx < revealed || finished ? ch.toUpperCase() : '▢'))
        .join(' ');
      const lines = [
        goldHeader('WORD MASTER CHALLENGE', `Category: ${s.category || 'General'}`),
        '',
        `🔤 <b>Word:</b> <code>${masked}</code> (${word.length} letters)`,
        `💡 <b>Clue:</b> ${escapeHtml(String(s.clue || ''))}`,
        '',
        finished
          ? s.winnerName
            ? `🏆 <b>Solved by ${escapeHtml(String(s.winnerName))}!</b> Word: <b>${word.toUpperCase()}</b> (+55 coins)`
            : `💡 Word was: <b>${word.toUpperCase()}</b>`
          : '<i>Type the full word in chat to win!</i>',
      ];
      return {
        text: lines.join('\n'),
        replyMarkup: {
          inline_keyboard: finished
            ? [[{ text: '🔄 Next Word', callback_data: `ug:${game.id}:new:wordgame` }]]
            : [
                [
                  { text: '🔎 Reveal Letter', callback_data: `ug:${game.id}:hint` },
                  { text: '⏭️ Skip Word', callback_data: `ug:${game.id}:skip` },
                ],
              ],
        },
      };
    }
    case 'scramble': {
      const lines = [
        goldHeader('WORD SCRAMBLE', `Category: ${s.category || 'General'}`),
        '',
        `🔀 <b>Scrambled Letters:</b> <code>${escapeHtml(String(s.scrambled || ''))}</code>`,
      ];
      if (s.hintShown) {
        const w = String(s.word || '');
        lines.push(`💡 <b>Hint:</b> Starts with <b>${w[0]?.toUpperCase()}</b> and ends with <b>${w[w.length - 1]?.toUpperCase()}</b> (${w.length} letters)`);
      }
      lines.push(
        '',
        finished
          ? s.winnerName
            ? `🏆 <b>Unscrambled by ${escapeHtml(String(s.winnerName))}!</b> Word: <b>${String(s.word || '').toUpperCase()}</b> (+50 coins)`
            : `💡 Answer was: <b>${String(s.word || '').toUpperCase()}</b>`
          : '<i>Type the unscrambled word in chat!</i>'
      );
      return {
        text: lines.join('\n'),
        replyMarkup: {
          inline_keyboard: finished
            ? [[{ text: '🔄 Next Scramble', callback_data: `ug:${game.id}:new:scramble` }]]
            : [
                [
                  { text: '💡 Hint', callback_data: `ug:${game.id}:hint` },
                  { text: '⏭️ Reveal', callback_data: `ug:${game.id}:skip` },
                ],
              ],
        },
      };
    }
    case 'fasttype': {
      const lines = [
        goldHeader('FAST TYPE SPRINT', 'Type the exact sentence below as fast as you can!'),
        '',
        `⌨️ <code>${escapeHtml(String(s.sentence || ''))}</code>`,
        '',
        finished
          ? s.winnerName
            ? `🏆 <b>${escapeHtml(String(s.winnerName))}</b> finished in <b>${s.seconds}s</b> (~<b>${s.wpm} WPM</b>)! (+60 coins)`
            : '🏁 Sprint closed.'
          : '<i>First person to send the exact sentence wins!</i>',
      ];
      return {
        text: lines.join('\n'),
        replyMarkup: {
          inline_keyboard: finished
            ? [[{ text: '🔄 New Sprint', callback_data: `ug:${game.id}:new:fasttype` }]]
            : [[{ text: '❌ End Sprint', callback_data: `ug:${game.id}:close` }]],
        },
      };
    }
    case 'wordchain': {
      const curr = String(s.currentWord || 'gold');
      const nextLetter = curr[curr.length - 1].toUpperCase();
      const lines = [
        goldHeader('MULTIPLAYER WORD CHAIN', 'Type a real word starting with the last letter!'),
        '',
        `🔗 <b>Current Word:</b> <b>${escapeHtml(curr.toUpperCase())}</b>`,
        `➡️ <b>Next Word Must Start With:</b> <code>${nextLetter}</code>`,
        `🔥 <b>Chain Length:</b> <code>${s.chainLength || 1}</code>`,
        '',
        finished
          ? '🏁 Word Chain ended! Start a new one anytime.'
          : '<i>Each valid word earns +15 coins &amp; +10 XP! No repeated words.</i>',
      ];
      return {
        text: lines.join('\n'),
        replyMarkup: {
          inline_keyboard: finished
            ? [[{ text: '🔄 Start New Chain', callback_data: `ug:${game.id}:new:wordchain` }]]
            : [[{ text: '🏁 End Word Chain', callback_data: `ug:${game.id}:close` }]],
        },
      };
    }
    default:
      return { text: goldHeader('GAME ARENA') };
  }
}

// ============================================================
// MAIN GAME COMMAND HANDLER
// ============================================================

export async function handleUltimateGameCommand(params: {
  updateId: number;
  command: string;
  rawArgsText: string;
  args: string[];
  message: TelegramMessage;
  ensureGroupRegistered: (chatId: string) => Promise<typeof groups.$inferSelect | null>;
}): Promise<UltimateGameResult> {
  const { command, args, message } = params;
  const chatId = String(message.chat.id);
  const isGroup = message.chat.type === 'group' || message.chat.type === 'supergroup';
  const from = message.from;

  if (!from) {
    return { handled: false, command, reason: 'missing_sender' };
  }

  let groupId: number | null = null;
  if (isGroup) {
    const grp = await params.ensureGroupRegistered(chatId);
    groupId = grp?.id ?? null;
  }

  if (command === 'gameleaderboard') {
    const rows = groupId
      ? await db
          .select()
          .from(groupUserStats)
          .where(eq(groupUserStats.groupId, groupId))
          .orderBy(desc(groupUserStats.gamePoints), desc(groupUserStats.gamesWon))
          .limit(15)
      : await db
          .select()
          .from(groupUserStats)
          .orderBy(desc(groupUserStats.gamePoints), desc(groupUserStats.gamesWon))
          .limit(15);

    const titleScope = isGroup ? escapeHtml(message.chat.title || 'This Group') : 'Global Arena';
    const lines = [
      goldHeader('🎮 GAME LEADERBOARD', `${titleScope} · Separate Game Points`),
      '',
    ];
    if (rows.length === 0) {
      lines.push('<i>No game scores recorded yet. Play /quiz, /trivia, /guess, /wordgame, or /riddle!</i>');
    } else {
      rows.forEach((r, idx) => {
        const medal = idx === 0 ? '🥇' : idx === 1 ? '🥈' : idx === 2 ? '🥉' : `${idx + 1}.`;
        const name = escapeHtml([r.firstName, r.lastName].filter(Boolean).join(' ') || r.username || 'Player');
        lines.push(
          `${medal} <b>${name}</b> — <b>${r.gamePoints.toLocaleString()}</b> game pts (🏆 ${r.gamesWon}W / ${r.gamesPlayed}P)`
        );
      });
    }
    const sent = await sendTelegramMessage({
      chatId,
      text: lines.join('\n'),
      parseMode: 'HTML',
      replyToMessageId: isGroup ? message.message_id : undefined,
    });
    return {
      handled: sent.ok,
      failed: !sent.ok && !isPermanentTelegramSendError(sent),
      command,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  // /guess — if numeric arg is supplied while a guessnumber session is active, evaluate it; otherwise launch guessnumber
  if (command === 'guess' && args[0] && /^\d{1,3}$/.test(args[0])) {
    const [activeGuess] = await db
      .select()
      .from(tgPlayableGames)
      .where(
        and(
          eq(tgPlayableGames.chatId, chatId),
          eq(tgPlayableGames.gameType, 'guessnumber'),
          eq(tgPlayableGames.status, 'active')
        )
      )
      .orderBy(desc(tgPlayableGames.createdAt))
      .limit(1);

    if (activeGuess) {
      const handledGuess = await handleIncomingUltimateGameMessage({
        ...message,
        text: args[0],
      });
      if (handledGuess) {
        return { handled: true, command, reason: 'guess_evaluated' };
      }
    }
  }

  const effectiveType = command === 'guess' ? 'guessnumber' : command;
  const betArg = effectiveType === 'blackjack' && args[0] ? parseInt(args[0], 10) : undefined;

  const res = await createAndSendGame({
    gameType: effectiveType,
    chatId,
    groupId,
    user: from,
    replyToMessageId: isGroup ? message.message_id : undefined,
    betArg: Number.isFinite(betArg) ? betArg : undefined,
  });

  return {
    handled: res.ok,
    failed: !res.ok && !isPermanentTelegramSendError(res),
    command,
    replyMessageId: res.messageId,
  };
}

// ============================================================
// INLINE CALLBACK HANDLER (ug:<gameId>:<action>[:<param>])
// ============================================================

export async function handleUltimateGameCallback(
  callback: TelegramCallbackQuery
): Promise<{ handled: boolean; reason: string }> {
  const data = callback.data || '';
  if (!data.startsWith('ug:')) return { handled: false, reason: 'not_ultimate_game' };

  const parts = data.split(':');
  const chatId = callback.message?.chat.id ? String(callback.message.chat.id) : null;
  const messageId = callback.message?.message_id;
  const actorId = String(callback.from.id);
  const actorName = formatUserLabel(callback.from);

  if (parts[1] === 'noop' || parts[2] === 'noop') {
    await answerTelegramCallbackQuery(callback.id);
    return { handled: true, reason: 'ug_noop' };
  }

  // Handle direct "launch new game" buttons like ug:new:quiz, ug:new:mines, ug:new:rps, ug:new:trivia
  if (parts[1] === 'new') {
    const nextType = (parts[2] || '').trim().toLowerCase();
    if (!chatId || !nextType) {
      await answerTelegramCallbackQuery(callback.id, 'Open /games in a chat to launch a game.', true);
      return { handled: true, reason: 'ug_new_missing_chat' };
    }
    const isGroup =
      callback.message?.chat.type === 'group' || callback.message?.chat.type === 'supergroup';
    let groupId: number | null = null;
    if (isGroup) {
      const [grp] = await db
        .select({ id: groups.id })
        .from(groups)
        .where(eq(groups.telegramChatId, chatId))
        .limit(1);
      groupId = grp?.id ?? null;
    }
    const launched = await createAndSendGame({
      gameType: nextType,
      chatId,
      groupId,
      user: callback.from,
    });
    if (!launched.ok) {
      await answerTelegramCallbackQuery(
        callback.id,
        `Could not start /${nextType}. Try typing /${nextType} in chat.`,
        true
      );
      return { handled: true, reason: `ug_new_failed:${nextType}` };
    }
    await answerTelegramCallbackQuery(callback.id, `Started /${nextType}!`);
    return { handled: true, reason: `ug_new_direct:${nextType}` };
  }

  const gameId = parseInt(parts[1] || '0', 10);
  const action = parts[2] || '';
  const param = parts[3] || '';

  if (!Number.isInteger(gameId) || gameId <= 0) {
    await answerTelegramCallbackQuery(callback.id, 'Invalid or expired game button. Run /games to start.', true);
    return { handled: true, reason: 'ug_invalid_game_id' };
  }

  const [game] = await db
    .select()
    .from(tgPlayableGames)
    .where(eq(tgPlayableGames.id, gameId))
    .limit(1);

  if (!game || !chatId || !messageId) {
    await answerTelegramCallbackQuery(callback.id, 'Game session expired. Start a new one!', true);
    return { handled: true, reason: 'ug_not_found' };
  }

  // Start new game of same type
  if (action === 'new') {
    const nextType = param || game.gameType;
    await answerTelegramCallbackQuery(callback.id, `Starting new /${nextType}...`);
    await createAndSendGame({
      gameType: nextType,
      chatId,
      groupId: game.groupId,
      user: callback.from,
    });
    return { handled: true, reason: `ug_new:${nextType}` };
  }

  if (game.status !== 'active') {
    await answerTelegramCallbackQuery(callback.id, 'This round has already ended!', true);
    return { handled: true, reason: 'ug_ended' };
  }

  const state = structuredClone(game.stateJson || {}) as Record<string, any>;

  const persistAndRender = async (
    newStatus: string,
    extraPatch?: Partial<typeof tgPlayableGames.$inferInsert>
  ) => {
    const [updated] = await db
      .update(tgPlayableGames)
      .set({
        stateJson: state,
        status: newStatus,
        endedAt: newStatus !== 'active' ? new Date() : null,
        updatedAt: new Date(),
        ...extraPatch,
      })
      .where(eq(tgPlayableGames.id, game.id))
      .returning();

    const rendered = renderGameByType(updated);
    await editTelegramMessageText({
      chatId,
      messageId,
      text: rendered.text,
      parseMode: 'HTML',
      replyMarkup: rendered.replyMarkup,
    });
  };

  // --- CLOSE / SKIP / HINT ---
  if (action === 'close' || action === 'skip') {
    const ownerOnlyGames = new Set(['mines', '2048', 'blackjack', 'memorygame', 'numberpuzzle']);
    if (ownerOnlyGames.has(game.gameType) && game.ownerTelegramId !== actorId) {
      await answerTelegramCallbackQuery(callback.id, 'Only the game starter can close this board.', true);
      return { handled: true, reason: 'ug_owner_only' };
    }
    if (game.gameType === '2048' && Number(state.score || 0) > 0) {
      const payout = Math.min(300, Math.max(15, Math.floor(Number(state.score) / 8)));
      await recordGameOutcome({
        chatId,
        groupId: game.groupId,
        user: callback.from,
        won: true,
        coins: payout,
        xp: 25,
        gamePoints: Math.min(80, Math.floor(Number(state.score) / 20)),
        gameType: '2048',
        txSuffix: `${game.id}`,
      });
    }
    await persistAndRender('ended');
    await answerTelegramCallbackQuery(callback.id, action === 'skip' ? 'Answer revealed.' : 'Game closed.');
    return { handled: true, reason: `ug_${action}` };
  }

  if (action === 'hint') {
    if (game.gameType === 'riddle' || game.gameType === 'scramble') {
      state.hintShown = true;
    } else if (game.gameType === 'wordgame') {
      const w = String(state.word || '');
      state.revealedCount = Math.min(Math.max(1, w.length - 1), Number(state.revealedCount || 1) + 1);
    }
    await persistAndRender('active');
    await answerTelegramCallbackQuery(callback.id, 'Hint revealed!');
    return { handled: true, reason: 'ug_hint' };
  }

  // --- RPS MOVE ---
  if (game.gameType === 'rps' && action === 'rps') {
    const valid = ['rock', 'paper', 'scissors'] as const;
    const playerPick = valid.includes(param as (typeof valid)[number])
      ? (param as (typeof valid)[number])
      : null;
    if (!playerPick) {
      await answerTelegramCallbackQuery(callback.id, 'Pick Rock, Paper, or Scissors.', true);
      return { handled: true, reason: 'ug_rps_invalid' };
    }
    const botPick = valid[crypto.randomInt(valid.length)];
    const wins =
      (playerPick === 'rock' && botPick === 'scissors') ||
      (playerPick === 'paper' && botPick === 'rock') ||
      (playerPick === 'scissors' && botPick === 'paper');
    const draw = playerPick === botPick;

    state.playerPick = playerPick;
    state.botPick = botPick;
    state.winnerName = wins ? actorName : draw ? 'Draw' : 'KRISH BOT';
    state.outcome = wins
      ? `🏆 <b>${escapeHtml(actorName)} WINS!</b> (+40 coins · +15 XP)`
      : draw
      ? `🤝 <b>IT'S A DRAW!</b> (+10 coins · +5 XP)`
      : `🤖 <b>KRISH BOT WINS!</b> (+5 XP for playing)`;

    await persistAndRender(wins ? 'won' : draw ? 'ended' : 'lost', { score: wins ? 40 : draw ? 10 : 0 });
    await recordGameOutcome({
      chatId,
      groupId: game.groupId,
      user: callback.from,
      won: wins,
      coins: wins ? 40 : draw ? 10 : 0,
      xp: wins ? 15 : 5,
      gamePoints: wins ? 15 : 5,
      gameType: 'rps',
      txSuffix: `${game.id}`,
    });
    await answerTelegramCallbackQuery(
      callback.id,
      wins ? '🏆 You won! +40 coins' : draw ? '🤝 Draw! +10 coins' : '🤖 Bot wins!'
    );
    return { handled: true, reason: 'ug_rps_done' };
  }

  // --- MCQ ANSWER (quiz, trivia, emojiquiz, flagquiz, capitalquiz, mathgame) ---
  if (action === 'ans') {
    const idx = parseInt(param, 10);
    if (!Number.isInteger(idx) || idx < 0) {
      await answerTelegramCallbackQuery(callback.id, 'Invalid answer choice.', true);
      return { handled: true, reason: 'ug_ans_invalid' };
    }
    const correctIdx = Number(state.answerIndex);
    if (idx === correctIdx) {
      state.pickedIndex = idx;
      state.winnerName = actorName;
      await persistAndRender('won', { score: 40 });
      await recordGameOutcome({
        chatId,
        groupId: game.groupId,
        user: callback.from,
        won: true,
        coins: game.rewardCoins,
        xp: game.rewardXp,
        gamePoints: 20,
        gameType: game.gameType,
        txSuffix: `${game.id}`,
      });
      await answerTelegramCallbackQuery(callback.id, `🎉 Correct! +${game.rewardCoins} coins!`);
    } else {
      await answerTelegramCallbackQuery(callback.id, '❌ Wrong answer! Try again or let someone else solve it!', true);
    }
    return { handled: true, reason: 'ug_ans' };
  }

  // --- MINES ---
  if (game.gameType === 'mines') {
    if (game.ownerTelegramId !== actorId) {
      await answerTelegramCallbackQuery(callback.id, 'This Mines board belongs to another player. Run /mines to play!', true);
      return { handled: true, reason: 'ug_mines_owner' };
    }
    const ms = state as MinesState;
    if (action === 'tile') {
      const idx = parseInt(param, 10);
      if (ms.revealed.includes(idx)) {
        await answerTelegramCallbackQuery(callback.id);
        return { handled: true, reason: 'ug_mines_dup' };
      }
      ms.revealed.push(idx);
      if (ms.bombs.includes(idx)) {
        ms.hitBomb = true;
        await persistAndRender('lost', { score: 0 });
        await recordMinesStats(callback.from.id, false, true, 0);
        await recordGameOutcome({
          chatId,
          groupId: game.groupId,
          user: callback.from,
          won: false,
          coins: 0,
          xp: 5,
          gamePoints: 0,
          gameType: 'mines',
          txSuffix: `${game.id}_lose`,
        });
        await answerTelegramCallbackQuery(callback.id, '💥 BOOM! You hit a bomb!', true);
        return { handled: true, reason: 'ug_mines_bomb' };
      }
      ms.score += 10;
      const gems = ms.revealed.length;
      if (gems >= 20) {
        ms.cashedOut = true;
        await persistAndRender('won', { score: ms.score });
        await recordMinesStats(callback.from.id, true, false, ms.score);
        await recordGameOutcome({
          chatId,
          groupId: game.groupId,
          user: callback.from,
          won: true,
          coins: ms.score * 2,
          xp: 60,
          gamePoints: ms.score,
          gameType: 'mines',
          txSuffix: `${game.id}_clear`,
        });
        await answerTelegramCallbackQuery(callback.id, '👑 PERFECT CLEAR! +400 coins!');
      } else {
        await persistAndRender('active', { score: ms.score });
        await answerTelegramCallbackQuery(callback.id, `💎 Safe! Score: ${ms.score}`);
      }
      return { handled: true, reason: 'ug_mines_gem' };
    }
    if (action === 'cashout') {
      if (ms.score <= 0) {
        await answerTelegramCallbackQuery(callback.id, 'Open at least 1 gem before cashing out!', true);
        return { handled: true, reason: 'ug_mines_empty' };
      }
      ms.cashedOut = true;
      await persistAndRender('won', { score: ms.score });
      await recordMinesStats(callback.from.id, true, false, ms.score);
      await recordGameOutcome({
        chatId,
        groupId: game.groupId,
        user: callback.from,
        won: true,
        coins: ms.score * 2,
        xp: Math.min(60, Math.max(15, Math.floor(ms.score / 2))),
        gamePoints: ms.score,
        gameType: 'mines',
        txSuffix: `${game.id}_cash`,
      });
      await answerTelegramCallbackQuery(callback.id, `💰 Cashed out +${ms.score * 2} coins!`);
      return { handled: true, reason: 'ug_mines_cashout' };
    }
  }

  // --- JOIN / VS BOT (TicTacToe & Connect4) ---
  if (action === 'join') {
    if (game.ownerTelegramId === actorId) {
      await answerTelegramCallbackQuery(callback.id, 'You are already Player 1! Wait for someone else or tap Play vs Bot.', true);
      return { handled: true, reason: 'ug_join_self' };
    }
    if (game.opponentTelegramId) {
      await answerTelegramCallbackQuery(callback.id, 'Opponent slot already filled!', true);
      return { handled: true, reason: 'ug_join_full' };
    }
    await persistAndRender('active', {
      opponentTelegramId: actorId,
      opponentName: actorName,
    });
    await answerTelegramCallbackQuery(callback.id, 'Joined match! Good luck!');
    return { handled: true, reason: 'ug_joined' };
  }

  if (action === 'vsbot') {
    if (game.ownerTelegramId !== actorId) {
      await answerTelegramCallbackQuery(callback.id, 'Only the match creator can enable Bot mode.', true);
      return { handled: true, reason: 'ug_vsbot_owner' };
    }
    state.vsBot = true;
    await persistAndRender('active', { opponentTelegramId: 'BOT', opponentName: '🤖 Krish Bot' });
    await answerTelegramCallbackQuery(callback.id, 'Bot mode activated! Make your move.');
    return { handled: true, reason: 'ug_vsbot' };
  }

  // --- TIC TAC TOE MOVE ---
  if (game.gameType === 'tictactoe' && action === 'ttt') {
    const ts = state as TttState;
    const idx = parseInt(param, 10);
    if (!ts.vsBot && !game.opponentTelegramId && actorId !== game.ownerTelegramId) {
      // Auto-join as Player O on first click if it's O's turn
      if (ts.turn === 'O') {
        game.opponentTelegramId = actorId;
        game.opponentName = actorName;
      }
    }
    const expectedPlayerId = ts.turn === 'X' ? game.ownerTelegramId : game.opponentTelegramId;
    if (expectedPlayerId !== actorId) {
      await answerTelegramCallbackQuery(
        callback.id,
        !game.opponentTelegramId && !ts.vsBot
          ? 'Tap "Join as Player O" or "Play vs Bot" first!'
          : 'Not your turn!',
        true
      );
      return { handled: true, reason: 'ug_ttt_turn' };
    }
    if (ts.board[idx] !== '') {
      await answerTelegramCallbackQuery(callback.id, 'Square already taken!');
      return { handled: true, reason: 'ug_ttt_taken' };
    }
    ts.board[idx] = ts.turn;
    let w = checkTttWinner(ts.board);
    if (!w && ts.vsBot && ts.turn === 'X') {
      const botIdx = pickTttBotMove(ts.board);
      if (botIdx !== undefined && ts.board[botIdx] === '') {
        ts.board[botIdx] = 'O';
        w = checkTttWinner(ts.board);
      }
      ts.turn = 'X';
    } else if (!w) {
      ts.turn = ts.turn === 'X' ? 'O' : 'X';
    }

    if (w) {
      ts.winner = w;
      await persistAndRender(w === 'DRAW' ? 'ended' : 'won', {
        opponentTelegramId: game.opponentTelegramId,
        opponentName: game.opponentName,
      });
      if (w === 'X' || (w === 'O' && !ts.vsBot)) {
        await recordGameOutcome({
          chatId,
          groupId: game.groupId,
          user: callback.from,
          won: true,
          coins: 60,
          xp: 30,
          gamePoints: 30,
          gameType: 'tictactoe',
          txSuffix: `${game.id}`,
        });
      } else if (w === 'DRAW') {
        await recordGameOutcome({
          chatId,
          groupId: game.groupId,
          user: callback.from,
          won: false,
          coins: 15,
          xp: 10,
          gamePoints: 10,
          gameType: 'tictactoe',
          txSuffix: `${game.id}_draw`,
        });
      }
      await answerTelegramCallbackQuery(callback.id, w === 'DRAW' ? 'Draw!' : `Player ${w} wins!`);
    } else {
      await persistAndRender('active', {
        opponentTelegramId: game.opponentTelegramId,
        opponentName: game.opponentName,
      });
      await answerTelegramCallbackQuery(callback.id, 'Move played!');
    }
    return { handled: true, reason: 'ug_ttt_move' };
  }

  // --- CONNECT 4 MOVE ---
  if (game.gameType === 'connect4' && action === 'c4') {
    const cs = state as C4State;
    const col = parseInt(param, 10);
    if (!cs.vsBot && !game.opponentTelegramId && cs.turn === 2 && actorId !== game.ownerTelegramId) {
      game.opponentTelegramId = actorId;
      game.opponentName = actorName;
    }
    const expected = cs.turn === 1 ? game.ownerTelegramId : game.opponentTelegramId;
    if (expected !== actorId) {
      await answerTelegramCallbackQuery(
        callback.id,
        !game.opponentTelegramId && !cs.vsBot
          ? 'Tap "Join as 🟡" or "Play vs Bot" first!'
          : 'Not your turn!',
        true
      );
      return { handled: true, reason: 'ug_c4_turn' };
    }
    if (dropC4Disc(cs.grid, col, cs.turn) < 0) {
      await answerTelegramCallbackQuery(callback.id, 'Column is full!', true);
      return { handled: true, reason: 'ug_c4_full' };
    }
    let w = checkC4Winner(cs.grid);
    if (!w && cs.vsBot && cs.turn === 1) {
      const openCols = [0, 1, 2, 3, 4, 5, 6].filter((c) => cs.grid[0][c] === 0);
      if (openCols.length > 0) {
        dropC4Disc(cs.grid, pickRandom(openCols), 2);
        w = checkC4Winner(cs.grid);
      }
      cs.turn = 1;
    } else if (!w) {
      cs.turn = cs.turn === 1 ? 2 : 1;
    }

    if (w) {
      cs.winner = w;
      await persistAndRender(w === 'DRAW' ? 'ended' : 'won', {
        opponentTelegramId: game.opponentTelegramId,
        opponentName: game.opponentName,
      });
      if (w === 1 || (w === 2 && !cs.vsBot)) {
        await recordGameOutcome({
          chatId,
          groupId: game.groupId,
          user: callback.from,
          won: true,
          coins: 80,
          xp: 40,
          gamePoints: 40,
          gameType: 'connect4',
          txSuffix: `${game.id}`,
        });
      }
      await answerTelegramCallbackQuery(callback.id, w === 'DRAW' ? 'Draw!' : 'Connect 4 Winner!');
    } else {
      await persistAndRender('active', {
        opponentTelegramId: game.opponentTelegramId,
        opponentName: game.opponentName,
      });
      await answerTelegramCallbackQuery(callback.id, `Dropped in column ${col + 1}!`);
    }
    return { handled: true, reason: 'ug_c4_move' };
  }

  // --- 2048 MOVE ---
  if (game.gameType === '2048' && action === '2048') {
    if (game.ownerTelegramId !== actorId) {
      await answerTelegramCallbackQuery(callback.id, 'Run /2048 to start your own board!', true);
      return { handled: true, reason: 'ug_2048_owner' };
    }
    const g2 = state as Game2048State;
    const moved = move2048(g2, param as 'up' | 'down' | 'left' | 'right');
    if (!moved) {
      await answerTelegramCallbackQuery(callback.id, 'No tiles could slide that direction.');
      return { handled: true, reason: 'ug_2048_nomove' };
    }
    if (g2.over) {
      const payout = Math.min(300, Math.max(15, Math.floor(g2.score / 8)));
      await persistAndRender('ended', { score: g2.score });
      await recordGameOutcome({
        chatId,
        groupId: game.groupId,
        user: callback.from,
        won: true,
        coins: payout,
        xp: 35,
        gamePoints: Math.min(80, Math.floor(g2.score / 20)),
        gameType: '2048',
        txSuffix: `${game.id}`,
      });
      await answerTelegramCallbackQuery(callback.id, `Game Over! Score: ${g2.score}`);
    } else {
      await persistAndRender('active', { score: g2.score });
      await answerTelegramCallbackQuery(callback.id, `Score: ${g2.score}`);
    }
    return { handled: true, reason: 'ug_2048_move' };
  }

  // --- BLACKJACK ---
  if (game.gameType === 'blackjack' && action === 'bj') {
    if (game.ownerTelegramId !== actorId) {
      await answerTelegramCallbackQuery(callback.id, 'Run /blackjack to deal your own hand!', true);
      return { handled: true, reason: 'ug_bj_owner' };
    }
    const bj = state as BlackjackState;
    if (param === 'double') {
      bj.bet = Math.min(1000, bj.bet * 2);
      bj.player.push(bj.deck.pop()!);
    } else if (param === 'hit') {
      bj.player.push(bj.deck.pop()!);
    }

    const pVal = handValue(bj.player);
    if (pVal > 21) {
      bj.outcome = `💥 <b>BUST (${pVal})!</b> You lost <code>${bj.bet}</code> virtual coins.`;
      await persistAndRender('lost');
      await awardUserCoinsAndXp({
        user: callback.from,
        coinsDelta: -bj.bet,
        xpDelta: 5,
        txKey: `bj_loss_${game.id}`,
        txType: 'game_loss',
        description: `Blackjack bust (-${bj.bet} coins)`,
      });
      await answerTelegramCallbackQuery(callback.id, `Bust (${pVal})!`);
      return { handled: true, reason: 'ug_bj_bust' };
    }

    if (param === 'stand' || param === 'double' || pVal === 21) {
      while (handValue(bj.dealer) < 17 && bj.deck.length > 0) {
        bj.dealer.push(bj.deck.pop()!);
      }
      const dVal = handValue(bj.dealer);
      if (dVal > 21 || pVal > dVal) {
        bj.outcome = `🏆 <b>YOU WIN!</b> (${pVal} vs ${dVal}) — Earned <b>+${bj.bet} coins</b> &amp; +25 XP!`;
        await persistAndRender('won', { score: bj.bet });
        await recordGameOutcome({
          chatId,
          groupId: game.groupId,
          user: callback.from,
          won: true,
          coins: bj.bet,
          xp: 25,
          gamePoints: 25,
          gameType: 'blackjack',
          txSuffix: `${game.id}`,
        });
        await answerTelegramCallbackQuery(callback.id, `You win +${bj.bet} coins!`);
      } else if (pVal === dVal) {
        bj.outcome = `🤝 <b>PUSH (Tie at ${pVal})!</b> Stake returned.`;
        await persistAndRender('ended');
        await answerTelegramCallbackQuery(callback.id, 'Push! Tie game.');
      } else {
        bj.outcome = `🎩 <b>Dealer Wins (${dVal} vs ${pVal}).</b> Lost <code>${bj.bet}</code> virtual coins.`;
        await persistAndRender('lost');
        await awardUserCoinsAndXp({
          user: callback.from,
          coinsDelta: -bj.bet,
          xpDelta: 5,
          txKey: `bj_dealer_${game.id}`,
          txType: 'game_loss',
          description: `Blackjack dealer win (-${bj.bet} coins)`,
        });
        await answerTelegramCallbackQuery(callback.id, `Dealer wins (${dVal})!`);
      }
      return { handled: true, reason: 'ug_bj_settled' };
    }

    await persistAndRender('active');
    await answerTelegramCallbackQuery(callback.id, `Hand total: ${pVal}`);
    return { handled: true, reason: 'ug_bj_hit' };
  }

  // --- MEMORY GAME ---
  if (game.gameType === 'memorygame' && action === 'mem') {
    if (game.ownerTelegramId !== actorId) {
      await answerTelegramCallbackQuery(callback.id, 'Run /memorygame to start your own board!', true);
      return { handled: true, reason: 'ug_mem_owner' };
    }
    const mem = state as MemoryState;
    const idx = parseInt(param, 10);
    if (mem.flipped.includes(idx) || mem.matched.includes(idx)) {
      await answerTelegramCallbackQuery(callback.id);
      return { handled: true, reason: 'ug_mem_dup' };
    }
    if (mem.flipped.length >= 2) {
      mem.flipped = [];
    }
    mem.flipped.push(idx);
    if (mem.flipped.length === 2) {
      mem.moves += 1;
      const [a, b] = mem.flipped;
      if (mem.cards[a] === mem.cards[b]) {
        mem.matched.push(a, b);
        mem.flipped = [];
        if (mem.matched.length >= 16) {
          await persistAndRender('won', { score: 90 });
          await recordGameOutcome({
            chatId,
            groupId: game.groupId,
            user: callback.from,
            won: true,
            coins: 90,
            xp: 45,
            gamePoints: 45,
            gameType: 'memorygame',
            txSuffix: `${game.id}`,
          });
          await answerTelegramCallbackQuery(callback.id, '🏆 All pairs matched! +90 coins!');
          return { handled: true, reason: 'ug_mem_win' };
        }
        await persistAndRender('active');
        await answerTelegramCallbackQuery(callback.id, `✨ Match! ${mem.cards[a]}`);
        return { handled: true, reason: 'ug_mem_match' };
      }
    }
    await persistAndRender('active');
    await answerTelegramCallbackQuery(callback.id, `Flipped ${mem.cards[idx]}`);
    return { handled: true, reason: 'ug_mem_flip' };
  }

  // --- NUMBER PUZZLE ---
  if (game.gameType === 'numberpuzzle' && action === 'np') {
    if (game.ownerTelegramId !== actorId) {
      await answerTelegramCallbackQuery(callback.id, 'Run /numberpuzzle for your own puzzle!', true);
      return { handled: true, reason: 'ug_np_owner' };
    }
    const np = state as NumberPuzzleState;
    const idx = parseInt(param, 10);
    const blank = np.tiles.indexOf(0);
    const r1 = Math.floor(idx / 3);
    const c1 = idx % 3;
    const r2 = Math.floor(blank / 3);
    const c2 = blank % 3;
    if (Math.abs(r1 - r2) + Math.abs(c1 - c2) !== 1) {
      await answerTelegramCallbackQuery(callback.id, 'Tap a tile adjacent to ⬜!');
      return { handled: true, reason: 'ug_np_invalid' };
    }
    [np.tiles[idx], np.tiles[blank]] = [np.tiles[blank], np.tiles[idx]];
    np.moves += 1;
    if (is8PuzzleSolved(np.tiles)) {
      await persistAndRender('won', { score: 100 });
      await recordGameOutcome({
        chatId,
        groupId: game.groupId,
        user: callback.from,
        won: true,
        coins: 100,
        xp: 50,
        gamePoints: 50,
        gameType: 'numberpuzzle',
        txSuffix: `${game.id}`,
      });
      await answerTelegramCallbackQuery(callback.id, `🏆 Solved in ${np.moves} moves! +100 coins!`);
    } else {
      await persistAndRender('active');
      await answerTelegramCallbackQuery(callback.id, `Moved (${np.moves})`);
    }
    return { handled: true, reason: 'ug_np_move' };
  }

  // --- REACTION TEST ---
  if (game.gameType === 'reaction' && action === 'react') {
    const rs = state as ReactionState;
    if (param === 'arm') {
      rs.armed = true;
      rs.readyAtMs = Date.now();
      await persistAndRender('active');
      await answerTelegramCallbackQuery(callback.id, '🟢 GO! TAP NOW!');
      return { handled: true, reason: 'ug_react_arm' };
    }
    if (param === 'tap' && rs.armed) {
      const elapsed = Math.max(50, Date.now() - Number(rs.readyAtMs || Date.now()));
      rs.reactionMs = elapsed;
      rs.winnerName = actorName;
      await persistAndRender('won', { score: Math.max(10, 1000 - elapsed) });
      await recordGameOutcome({
        chatId,
        groupId: game.groupId,
        user: callback.from,
        won: true,
        coins: 50,
        xp: 25,
        gamePoints: 25,
        gameType: 'reaction',
        txSuffix: `${game.id}`,
      });
      await answerTelegramCallbackQuery(callback.id, `⚡ ${elapsed} ms! +50 coins!`);
      return { handled: true, reason: 'ug_react_tap' };
    }
  }

  // --- GUESS NUMBER BUTTON ---
  if (game.gameType === 'guessnumber' && action === 'gn') {
    const guess = parseInt(param, 10);
    const gs = state as GuessNumberState;
    gs.attempts += 1;
    if (guess === gs.target) {
      gs.winnerName = actorName;
      gs.lastHint = `🎯 Exact match: ${guess}!`;
      await persistAndRender('won', { score: 60 });
      await recordGameOutcome({
        chatId,
        groupId: game.groupId,
        user: callback.from,
        won: true,
        coins: 60,
        xp: 30,
        gamePoints: 30,
        gameType: 'guessnumber',
        txSuffix: `${game.id}`,
      });
      await answerTelegramCallbackQuery(callback.id, `🏆 Exact! ${guess} (+60 coins)`);
    } else if (guess < gs.target) {
      gs.min = Math.max(gs.min, guess + 1);
      gs.lastHint = `⬆️ <b>${escapeHtml(actorName)}</b> guessed <code>${guess}</code> — go <b>HIGHER</b>!`;
      await persistAndRender('active');
      await answerTelegramCallbackQuery(callback.id, '⬆️ Higher!');
    } else {
      gs.max = Math.min(gs.max, guess - 1);
      gs.lastHint = `⬇️ <b>${escapeHtml(actorName)}</b> guessed <code>${guess}</code> — go <b>LOWER</b>!`;
      await persistAndRender('active');
      await answerTelegramCallbackQuery(callback.id, '⬇️ Lower!');
    }
    return { handled: true, reason: 'ug_gn_guess' };
  }

  await answerTelegramCallbackQuery(callback.id);
  return { handled: true, reason: 'ug_default' };
}

// ============================================================
// LIVE CHAT ANSWER HANDLER (riddle, wordgame, scramble, fasttype, wordchain, guessnumber)
// Zero DB overhead for chats without an active text game!
// ============================================================

export async function handleIncomingUltimateGameMessage(
  message: TelegramMessage
): Promise<boolean> {
  const rawText = (message.text || '').trim();
  if (!rawText || rawText.startsWith('/') || !message.from || message.from.is_bot) {
    return false;
  }

  await ensureActiveGameChatsLoaded();
  const chatId = String(message.chat.id);
  if (!activeUltimateGameChats.has(chatId)) {
    return false;
  }

  const activeGames = await db
    .select()
    .from(tgPlayableGames)
    .where(and(eq(tgPlayableGames.chatId, chatId), eq(tgPlayableGames.status, 'active')))
    .orderBy(desc(tgPlayableGames.createdAt))
    .limit(5);

  const textGames = activeGames.filter((g) => TEXT_ANSWER_GAME_TYPES.has(g.gameType));
  if (textGames.length === 0) {
    activeUltimateGameChats.delete(chatId);
    return false;
  }

  const normalized = rawText.toLowerCase().replace(/[^a-z0-9\s]/g, '').trim();
  const actorName = formatUserLabel(message.from);

  for (const game of textGames) {
    const s = structuredClone(game.stateJson || {}) as Record<string, any>;

    // 1. RIDDLE / WORDGAME / SCRAMBLE
    if (game.gameType === 'riddle' || game.gameType === 'wordgame' || game.gameType === 'scramble') {
      const target = String(s.answer || s.word || '').toLowerCase();
      if (target && (normalized === target || normalized.split(/\s+/).includes(target))) {
        s.winnerName = actorName;
        const [updated] = await db
          .update(tgPlayableGames)
          .set({ stateJson: s, status: 'won', score: game.rewardCoins, endedAt: new Date(), updatedAt: new Date() })
          .where(eq(tgPlayableGames.id, game.id))
          .returning();

        await recordGameOutcome({
          chatId,
          groupId: game.groupId,
          user: message.from,
          won: true,
          coins: game.rewardCoins,
          xp: game.rewardXp,
          gamePoints: 25,
          gameType: game.gameType,
          txSuffix: `${game.id}`,
        });

        if (updated.boardMessageId) {
          const rendered = renderGameByType(updated);
          await editTelegramMessageText({
            chatId,
            messageId: updated.boardMessageId,
            text: rendered.text,
            parseMode: 'HTML',
            replyMarkup: rendered.replyMarkup,
          });
        }
        await sendTelegramMessage({
          chatId,
          replyToMessageId: message.message_id,
          parseMode: 'HTML',
          text: `🏆 <b>CORRECT!</b> ${escapeHtml(actorName)} solved it (<code>${escapeHtml(target.toUpperCase())}</code>) and won <b>+${game.rewardCoins} coins</b> &amp; <b>+${game.rewardXp} XP</b>!`,
        });
        return true;
      }
    }

    // 2. FASTTYPE
    if (game.gameType === 'fasttype') {
      const target = String(s.sentence || '').toLowerCase().trim();
      if (normalized === target) {
        const seconds = Math.max(0.8, (Date.now() - Number(s.startedAtMs || Date.now())) / 1000);
        const wordCount = target.split(/\s+/).length;
        const wpm = Math.round((wordCount / seconds) * 60);
        s.winnerName = actorName;
        s.seconds = seconds.toFixed(1);
        s.wpm = wpm;

        const [updated] = await db
          .update(tgPlayableGames)
          .set({ stateJson: s, status: 'won', score: wpm, endedAt: new Date(), updatedAt: new Date() })
          .where(eq(tgPlayableGames.id, game.id))
          .returning();

        await recordGameOutcome({
          chatId,
          groupId: game.groupId,
          user: message.from,
          won: true,
          coins: 60,
          xp: 30,
          gamePoints: 30,
          gameType: 'fasttype',
          txSuffix: `${game.id}`,
        });

        if (updated.boardMessageId) {
          const rendered = renderGameByType(updated);
          await editTelegramMessageText({
            chatId,
            messageId: updated.boardMessageId,
            text: rendered.text,
            parseMode: 'HTML',
            replyMarkup: rendered.replyMarkup,
          });
        }
        await sendTelegramMessage({
          chatId,
          replyToMessageId: message.message_id,
          parseMode: 'HTML',
          text: `⚡ <b>LIGHTNING FINGERS!</b> ${escapeHtml(actorName)} finished in <b>${s.seconds}s</b> (~<b>${wpm} WPM</b>) and won <b>+60 coins</b>!`,
        });
        return true;
      }
    }

    // 3. GUESS NUMBER
    if (game.gameType === 'guessnumber' && /^\d{1,3}$/.test(rawText)) {
      const guess = parseInt(rawText, 10);
      const gs = s as GuessNumberState;
      if (guess >= 1 && guess <= 50) {
        gs.attempts += 1;
        if (guess === gs.target) {
          gs.winnerName = actorName;
          gs.lastHint = `🎯 Exact match: ${guess}!`;
          const [updated] = await db
            .update(tgPlayableGames)
            .set({
              stateJson: gs as unknown as Record<string, unknown>,
              status: 'won',
              score: 60,
              endedAt: new Date(),
              updatedAt: new Date(),
            })
            .where(eq(tgPlayableGames.id, game.id))
            .returning();
          await recordGameOutcome({
            chatId,
            groupId: game.groupId,
            user: message.from,
            won: true,
            coins: 60,
            xp: 30,
            gamePoints: 30,
            gameType: 'guessnumber',
            txSuffix: `${game.id}`,
          });
          if (updated.boardMessageId) {
            const rendered = renderGameByType(updated);
            await editTelegramMessageText({
              chatId,
              messageId: updated.boardMessageId,
              text: rendered.text,
              parseMode: 'HTML',
              replyMarkup: rendered.replyMarkup,
            });
          }
          await sendTelegramMessage({
            chatId,
            replyToMessageId: message.message_id,
            parseMode: 'HTML',
            text: `🏆 <b>JACKPOT!</b> ${escapeHtml(actorName)} guessed <code>${guess}</code> in ${gs.attempts} tries! (+60 coins)`,
          });
          return true;
        } else {
          if (guess < gs.target) {
            gs.min = Math.max(gs.min, guess + 1);
            gs.lastHint = `⬆️ ${escapeHtml(actorName)} guessed <code>${guess}</code> — go <b>HIGHER</b>!`;
          } else {
            gs.max = Math.min(gs.max, guess - 1);
            gs.lastHint = `⬇️ ${escapeHtml(actorName)} guessed <code>${guess}</code> — go <b>LOWER</b>!`;
          }
          const [updated] = await db
            .update(tgPlayableGames)
            .set({
              stateJson: gs as unknown as Record<string, unknown>,
              updatedAt: new Date(),
            })
            .where(eq(tgPlayableGames.id, game.id))
            .returning();
          if (updated.boardMessageId) {
            const rendered = renderGameByType(updated);
            await editTelegramMessageText({
              chatId,
              messageId: updated.boardMessageId,
              text: rendered.text,
              parseMode: 'HTML',
              replyMarkup: rendered.replyMarkup,
            });
          }
          return true;
        }
      }
    }

    // 4. WORD CHAIN (single alphabetic word >= 3 letters)
    if (game.gameType === 'wordchain' && /^[a-zA-Z]{3,20}$/.test(rawText)) {
      const candidate = rawText.toLowerCase();
      const curr = String(s.currentWord || 'gold').toLowerCase();
      const needed = curr[curr.length - 1];
      const used: string[] = Array.isArray(s.usedWords) ? s.usedWords : [];

      if (candidate[0] === needed && !used.includes(candidate)) {
        used.push(candidate);
        s.currentWord = candidate;
        s.usedWords = used.slice(-100);
        s.lastPlayerId = String(message.from.id);
        s.chainLength = Number(s.chainLength || 1) + 1;

        const [updated] = await db
          .update(tgPlayableGames)
          .set({ stateJson: s, score: s.chainLength, updatedAt: new Date() })
          .where(eq(tgPlayableGames.id, game.id))
          .returning();

        await recordGameOutcome({
          chatId,
          groupId: game.groupId,
          user: message.from,
          won: true,
          coins: 15,
          xp: 10,
          gamePoints: 5,
          gameType: 'wordchain',
          txSuffix: `${game.id}_${s.chainLength}`,
        });

        if (updated.boardMessageId) {
          const rendered = renderGameByType(updated);
          await editTelegramMessageText({
            chatId,
            messageId: updated.boardMessageId,
            text: rendered.text,
            parseMode: 'HTML',
            replyMarkup: rendered.replyMarkup,
          });
        }
        await sendTelegramMessage({
          chatId,
          replyToMessageId: message.message_id,
          parseMode: 'HTML',
          text: `🔗 <b>${candidate.toUpperCase()}</b> accepted! (+15 coins) · Next word must start with <code>${candidate[candidate.length - 1].toUpperCase()}</code> (Chain #${s.chainLength})`,
        });
        return true;
      }
    }
  }

  return false;
}
