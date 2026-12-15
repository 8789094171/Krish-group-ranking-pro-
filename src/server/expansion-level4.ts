/**
 * KRISH GROUP RANKING PRO — Level 4 Expansion (15 Systems · 45 Commands)
 * Systems:
 * 1. Live Quiz Rooms             6. Group Magazine             11. Support Ticket Center
 * 2. Voice Community Rooms       7. Avatar Studio              12. Legacy Timeline
 * 3. Virtual Pet Companion       8. Group Knowledge Base       13. Trivia Battles
 * 4. Daily Puzzle Arena          9. Personal Activity Calendar 14. Data Export Center
 * 5. Activity Forecast          10. Content Creator Studio     15. Smart Notification Hub
 *
 * Strictly zero fake data, zero mock success, transactional claim locks, and real Sharp PNG photo cards.
 */

import { and, desc, eq, gte, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  activityEvents,
  dailyScores,
  groupUserStats,
  moderationLogs,
  rankingSnapshots,
  tgGroupEvents,
  voiceChatSessions,
  voiceInviteStats,
} from '../db/schema.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import { awardUserCoinsAndXp, ensureTgUserProfile } from './bot-ultimate-economy.ts';
import { isAuthorizedTelegramAdmin } from './broadcast.ts';
import type { BroadcastCommandMessage, TelegramCallbackQuery } from './broadcast-commands.ts';
import {
  renderActivityCalendarCardPng,
  renderMemberAvatarCardPng,
  renderStructuredPhotoCardPng,
  sendVerifiedPhotoCard,
} from './expansion-photo-cards.ts';
import {
  checkExpansionRateLimit,
  formatKawaiiCard,
  getExpJson,
  getGroupSnapshotByChatId,
  getUserPreferencesRecord,
  getUserProfileSnapshot,
  listExpByPrefix,
  nextExpSeqId,
  recordExpansionAudit,
  sanitizePlainInput,
  saveUserPreferencesRecord,
  setExpJson,
  updateExpJsonTransactional,
  verifyGroupAdminAccess,
} from './expansion-store.ts';
import {
  answerTelegramCallbackQuery,
  hashTelegramActorId,
  sendTelegramDocumentBuffer,
  sendTelegramMessage,
} from './telegram.ts';

export const LEVEL4_COMMAND_NAMES = new Set<string>([
  // 1. Live Quiz Rooms
  'quizroom',
  'livequiz',
  'roomscore',
  // 2. Voice Community Rooms
  'voiceroom',
  'vcroom',
  'vcstatus',
  // 3. Virtual Pet Companion
  'mypet',
  'petcare',
  'petrank',
  'petcard',
  // 4. Daily Puzzle Arena
  'dailypuzzle',
  'puzzle',
  'puzzletop',
  // 5. Activity Forecast
  'forecast',
  'activityforecast',
  // 6. Group Magazine
  'magazine',
  'groupmag',
  // 7. Avatar Studio
  'avatarstudio',
  'myavatar',
  'avatarcard',
  // 8. Group Knowledge Base
  'kb',
  'knowledge',
  'kbsearch',
  'kbedit',
  // 9. Personal Activity Calendar
  'calendar',
  'mycalendar',
  'calcard',
  // 10. Content Creator Studio
  'creatorstudio',
  'draftpost',
  'publishpost',
  // 11. Support Ticket Center
  'ticket',
  'tickets',
  'newticket',
  'replyticket',
  'closeticket',
  // 12. Legacy Timeline
  'legacy',
  'timeline',
  'milestonecard',
  // 13. Trivia Battles
  'triviabattle',
  'battlejoin',
  // 14. Data Export Center
  'exportdata',
  'myexport',
  // 15. Smart Notification Hub
  'smartnotify',
  'notifyprefs',
  'notifydigest',
]);

// ============================================================
// Curated Deterministic Question & Puzzle Pools
// ============================================================

interface RoomQuestion {
  q: string;
  options: [string, string, string, string];
  correct: number;
}

const ROOM_QUESTION_BANK: readonly RoomQuestion[] = [
  { q: 'Which planet is known as the Red Planet?', options: ['Venus', 'Mars', 'Jupiter', 'Saturn'], correct: 1 },
  { q: 'What is the value of 15 * 12?', options: ['160', '175', '180', '192'], correct: 2 },
  { q: 'Which data structure uses FIFO (First-In, First-Out)?', options: ['Stack', 'Queue', 'Tree', 'Graph'], correct: 1 },
  { q: 'Who wrote the Indian national anthem Jana Gana Mana?', options: ['Bankim Chandra', 'Rabindranath Tagore', 'Sarojini Naidu', 'Subramania Bharati'], correct: 1 },
  { q: 'What is the chemical symbol for Gold?', options: ['Gd', 'Ag', 'Au', 'Go'], correct: 2 },
  { q: 'Which HTTP status code means Not Found?', options: ['401', '403', '404', '500'], correct: 2 },
  { q: 'What is the largest ocean on Earth?', options: ['Atlantic', 'Indian', 'Arctic', 'Pacific'], correct: 3 },
  { q: 'In binary, what decimal value is 10110?', options: ['18', '20', '22', '24'], correct: 2 },
];

const DAILY_PUZZLE_POOL: ReadonlyArray<{ prompt: string; answer: string; hint: string; category: string }> = [
  { prompt: 'Sequence puzzle: 3, 9, 27, 81, ? — What comes next?', answer: '243', hint: 'Multiply each term by 3.', category: 'Math Sequence' },
  { prompt: 'Word cipher: If CAT = 24 and DOG = 26 (sum of A=1..Z=26), what is BOT?', answer: '37', hint: 'B(2) + O(15) + T(20).', category: 'Alphanumeric' },
  { prompt: 'Clock puzzle: What is the acute angle (in degrees) between clock hands at 3:00?', answer: '90', hint: 'Quarter of a full 360-degree circle.', category: 'Geometry' },
  { prompt: 'Logic puzzle: A server processes 45 jobs per minute. How many jobs in 8 minutes?', answer: '360', hint: '45 x 8.', category: 'Speed Math' },
  { prompt: 'Prime puzzle: What is the smallest two-digit prime number?', answer: '11', hint: 'Immediately after 10.', category: 'Number Theory' },
  { prompt: 'Binary puzzle: What is 2^6 (two to the power of six)?', answer: '64', hint: 'Double 32.', category: 'Computing' },
  { prompt: 'Pattern puzzle: 2, 6, 12, 20, 30, ? — Find the missing number.', answer: '42', hint: 'Differences increase by +2 each step (4,6,8,10,12).', category: 'Logic Series' },
];

// ============================================================
// Persistence Types
// ============================================================

interface LiveQuizRoomState {
  roomId: string;
  chatId: string;
  chatTitle: string;
  hostId: string;
  hostName: string;
  topic: string;
  status: 'active' | 'ended';
  currentIndex: number;
  questions: RoomQuestion[];
  scores: Record<string, { name: string; score: number; correct: number }>;
  answeredByQuestion: Record<string, Record<string, number>>;
  rewarded: boolean;
  createdAt: string;
  updatedAt: string;
}

interface VoiceRoomRecord {
  chatId: string;
  chatTitle: string;
  title: string;
  hostId: string;
  hostName: string;
  status: 'open' | 'closed';
  participants: Array<{ userId: string; name: string; joinedAt: string }>;
  openedAt: string;
  closedAt?: string;
}

interface VirtualPetRecord {
  userId: string;
  ownerName: string;
  species: 'fox' | 'dragon' | 'neko' | 'owl' | 'wolf';
  petName: string;
  level: number;
  xp: number;
  energy: number;
  happiness: number;
  stage: string;
  lastFedAt?: number;
  lastPlayedAt?: number;
  lastTrainedAt?: number;
  createdAt: string;
  updatedAt: string;
}

interface DailyPuzzleLedger {
  dateKey: string;
  prompt: string;
  answer: string;
  hint: string;
  category: string;
  winners: Array<{ userId: string; name: string; solvedAt: string; rewardCoins: number }>;
  attemptsByUser: Record<string, number>;
}

interface KnowledgeArticle {
  slug: string;
  title: string;
  body: string;
  authorId: string;
  authorName: string;
  views: number;
  updatedAt: string;
}

interface CreatorDraft {
  id: string;
  title: string;
  body: string;
  status: 'draft' | 'published';
  publishedChatId?: string;
  createdAt: string;
  updatedAt: string;
}

interface SupportTicketRecord {
  id: string;
  ownerId: string;
  ownerName: string;
  chatId: string;
  subject: string;
  description: string;
  status: 'open' | 'in_progress' | 'closed';
  replies: Array<{ byId: string; byName: string; isStaff: boolean; text: string; at: string }>;
  createdAt: string;
  updatedAt: string;
}

interface TriviaBattleState {
  battleId: string;
  chatId: string;
  hostId: string;
  status: 'lobby' | 'active' | 'ended';
  round: number;
  questions: RoomQuestion[];
  players: Record<string, { name: string; score: number }>;
  answeredByRound: Record<string, Record<string, number>>;
  rewarded: boolean;
  createdAt: string;
  updatedAt: string;
}

function getPetStage(level: number): string {
  if (level >= 15) return 'Mythic Guardian';
  if (level >= 8) return 'Ascended Companion';
  if (level >= 4) return 'Battle Partner';
  return 'Hatchling';
}

function utcDateKey(d = new Date()): string {
  return d.toISOString().slice(0, 10);
}

function getDailyPuzzleSpec(dateKey: string) {
  const num = dateKey.split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
  return DAILY_PUZZLE_POOL[num % DAILY_PUZZLE_POOL.length];
}

function userDisplayName(from?: { id: number; first_name?: string; username?: string }): string {
  if (!from) return 'Member';
  return from.first_name?.trim() || (from.username ? `@${from.username}` : `User ${from.id}`);
}

async function replyHtml(chatId: number | string, text: string, replyToMessageId?: number, replyMarkup?: Record<string, unknown>) {
  return sendTelegramMessage({
    chatId,
    text,
    parseMode: 'HTML',
    replyToMessageId,
    replyMarkup,
  });
}

// ============================================================
// Main Command Dispatcher
// ============================================================

export async function handleLevel4Command(params: {
  updateId: number;
  command: string;
  rawArgsText: string;
  args: string[];
  message: BroadcastCommandMessage;
}): Promise<{ handled: boolean; failed?: boolean; reason: string; command: string; replyMessageId?: number }> {
  const { command, args, rawArgsText, message } = params;
  const chatId = message.chat.id;
  const chatKey = String(chatId);
  const from = message.from;
  const uid = String(from?.id ?? 0);
  const uName = userDisplayName(from);
  const isGroup = message.chat.type === 'group' || message.chat.type === 'supergroup';

  if (!from?.id) {
    return { handled: true, failed: true, reason: 'missing_sender', command };
  }

  // ----------------------------------------------------------
  // 1. LIVE QUIZ ROOMS (/quizroom, /livequiz, /roomscore)
  // ----------------------------------------------------------
  if (command === 'quizroom' || command === 'livequiz' || command === 'roomscore') {
    const roomKey = `exp_quiz_room:${chatKey}`;
    const sub = (args[0] || '').toLowerCase();

    if (command === 'roomscore' || sub === 'score' || sub === 'status' || (!sub && command === 'quizroom')) {
      const room = await getExpJson<LiveQuizRoomState>(roomKey);
      if (!room) {
        const res = await replyHtml(
          chatId,
          formatKawaiiCard('Live Quiz Room', [
            'No live quiz room has been started in this chat yet.',
            '<b>Start one:</b> <code>/livequiz start General Knowledge</code>',
            '<b>View scores:</b> <code>/roomscore</code>',
          ]),
          message.message_id
        );
        return { handled: true, reason: 'quizroom_empty', command, replyMessageId: res.ok ? res.messageId : undefined };
      }

      const sorted = Object.entries(room.scores)
        .map(([id, s]) => ({ id, ...s }))
        .sort((a, b) => b.score - a.score);
      const prefs = await getUserPreferencesRecord(uid);
      const png = await renderStructuredPhotoCardPng({
        theme: prefs.theme,
        badge: 'LIVE QUIZ ROOM',
        title: room.topic,
        subtitle: `Room ${room.roomId} · Status: ${room.status.toUpperCase()} · Q${Math.min(room.currentIndex + 1, room.questions.length)}/${room.questions.length}`,
        metrics: [
          { label: 'Participants', value: String(sorted.length) },
          { label: 'Questions', value: String(room.questions.length) },
          { label: 'Top Score', value: String(sorted[0]?.score ?? 0) },
        ],
        rows:
          sorted.length > 0
            ? sorted.slice(0, 6).map((p, idx) => ({
                left: `#${idx + 1} ${p.name}`,
                right: `${p.score} pts (${p.correct} ok)`,
                highlight: idx === 0,
              }))
            : [{ left: 'No answers submitted yet', right: 'Waiting', highlight: false }],
      });
      const fallbackHtml = formatKawaiiCard('Live Quiz Room Scores', [
        `<b>Topic:</b> ${escapeHtml(room.topic)} (<code>${escapeHtml(room.status)}</code>)`,
        ...sorted.slice(0, 8).map((p, i) => `${i + 1}. <b>${escapeHtml(p.name)}</b> — ${p.score} pts (${p.correct} correct)`),
        sorted.length === 0 && '<i>No answers recorded yet.</i>',
      ]);
      const delivered = await sendVerifiedPhotoCard({
        chatId,
        photoBuffer: png,
        filename: `quizroom_${room.roomId}.png`,
        caption: `🎯 <b>${escapeHtml(room.topic)}</b> — Live Room Scoreboard (${room.status.toUpperCase()})`,
        fallbackHtml,
        replyToMessageId: message.message_id,
      });
      return { handled: true, reason: `quizroom_score_${delivered.via}`, command, replyMessageId: delivered.messageId };
    }

    if (sub === 'end' || sub === 'stop') {
      const existing = await getExpJson<LiveQuizRoomState>(roomKey);
      if (!existing || existing.status === 'ended') {
        const res = await replyHtml(chatId, formatKawaiiCard('Live Quiz Room', ['No active quiz room to end.']), message.message_id);
        return { handled: true, reason: 'quizroom_none_active', command, replyMessageId: res.ok ? res.messageId : undefined };
      }
      const isHostOrAdmin =
        existing.hostId === uid ||
        (isGroup
          ? await verifyGroupAdminAccess({ chatId, userId: from.id, username: from.username, senderChatId: message.sender_chat?.id })
          : false);
      if (!isHostOrAdmin) {
        const res = await replyHtml(chatId, formatKawaiiCard('Permission Denied', ['Only the room host or a group admin can end this quiz room.'], 'DENIED'), message.message_id);
        return { handled: true, failed: true, reason: 'quizroom_end_denied', command, replyMessageId: res.ok ? res.messageId : undefined };
      }

      const settled = await updateExpJsonTransactional<LiveQuizRoomState | null, { room: LiveQuizRoomState | null; awardWinnerId?: string; awardName?: string }>(
        roomKey,
        null,
        (cur) => {
          if (!cur) return { result: { room: null }, commit: false };
          const alreadyRewarded = cur.rewarded;
          cur.status = 'ended';
          cur.rewarded = true;
          cur.updatedAt = new Date().toISOString();
          const sorted = Object.entries(cur.scores).sort((a, b) => b[1].score - a[1].score);
          const top = sorted[0];
          return {
            next: cur,
            result: {
              room: cur,
              awardWinnerId: !alreadyRewarded && top && top[1].score > 0 ? top[0] : undefined,
              awardName: top?.[1].name,
            },
            commit: true,
          };
        }
      );

      if (settled.awardWinnerId) {
        await awardUserCoinsAndXp({
          user: { id: settled.awardWinnerId, first_name: settled.awardName },
          coinsDelta: 120,
          xpDelta: 60,
          txType: 'live_quiz_room_win',
          description: `Live Quiz Room winner (${settled.room?.topic || 'Room'})`,
          txKey: `lqr_win_${settled.room?.roomId}_${settled.awardWinnerId}`,
        }).catch(() => {});
      }

      const res = await replyHtml(
        chatId,
        formatKawaiiCard('Live Quiz Room Ended', [
          `<b>Topic:</b> ${escapeHtml(existing.topic)}`,
          settled.awardWinnerId
            ? `🏆 Winner: <b>${escapeHtml(settled.awardName || settled.awardWinnerId)}</b> (+120 Coins, +60 XP)`
            : 'Session closed. Run <code>/roomscore</code> to view the summary card.',
        ]),
        message.message_id
      );
      return { handled: true, reason: 'quizroom_ended', command, replyMessageId: res.ok ? res.messageId : undefined };
    }

    // Start new room
    const topic = sanitizePlainInput(sub === 'start' ? args.slice(1).join(' ') : rawArgsText, 64) || 'KRISH Arena Mix';
    const roomId = await nextExpSeqId('seq:exp_quizroom', 2001);
    const picked = [...ROOM_QUESTION_BANK].slice(0, 5);
    const room: LiveQuizRoomState = {
      roomId,
      chatId: chatKey,
      chatTitle: message.chat.title || 'Direct Chat',
      hostId: uid,
      hostName: uName,
      topic,
      status: 'active',
      currentIndex: 0,
      questions: picked,
      scores: {},
      answeredByQuestion: {},
      rewarded: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    await setExpJson(roomKey, room);
    const q0 = picked[0];
    const res = await replyHtml(
      chatId,
      formatKawaiiCard(`Live Quiz Room #${roomId}`, [
        `<b>Topic:</b> ${escapeHtml(topic)}`,
        `<b>Host:</b> ${escapeHtml(uName)} · <b>Question 1/${picked.length}</b>`,
        '',
        `❓ <b>${escapeHtml(q0.q)}</b>`,
      ]),
      message.message_id,
      {
        inline_keyboard: [
          ...q0.options.map((opt, idx) => [{ text: `${String.fromCharCode(65 + idx)}. ${opt}`, callback_data: `xl4:qr:ans:0:${idx}` }]),
          [
            { text: '⏭ Next Question', callback_data: `xl4:qr:next:0` },
            { text: '🛑 End Room', callback_data: `xl4:qr:end:0` },
          ],
        ],
      }
    );
    return { handled: true, reason: 'quizroom_started', command, replyMessageId: res.ok ? res.messageId : undefined };
  }

  // ----------------------------------------------------------
  // 2. VOICE COMMUNITY ROOMS (/voiceroom, /vcroom, /vcstatus)
  // ----------------------------------------------------------
  if (command === 'voiceroom' || command === 'vcroom' || command === 'vcstatus') {
    const vcKey = `exp_vc_room:${chatKey}`;
    const sub = (args[0] || '').toLowerCase();
    const workerUrl = process.env.MUSIC_WORKER_URL?.trim();
    const [vcSession] = await db.select().from(voiceChatSessions).where(eq(voiceChatSessions.telegramChatId, chatKey)).limit(1);
    const [invRow] = await db
      .select({ totalInv: sql<number>`coalesce(sum(${voiceInviteStats.verifiedInviteCount}), 0)::int` })
      .from(voiceInviteStats)
      .where(eq(voiceInviteStats.telegramChatId, chatKey));

    if (sub === 'open' || sub === 'start') {
      if (isGroup) {
        const okAdmin = await verifyGroupAdminAccess({ chatId, userId: from.id, username: from.username, senderChatId: message.sender_chat?.id });
        if (!okAdmin) {
          const r = await replyHtml(chatId, formatKawaiiCard('Voice Community Room', ['Only group administrators can open a Voice Room session.'], 'DENIED'), message.message_id);
          return { handled: true, failed: true, reason: 'vcroom_denied', command, replyMessageId: r.ok ? r.messageId : undefined };
        }
      }
      const title = sanitizePlainInput(args.slice(1).join(' '), 80) || `${message.chat.title || 'Community'} Voice Lounge`;
      const record: VoiceRoomRecord = {
        chatId: chatKey,
        chatTitle: message.chat.title || 'Community Chat',
        title,
        hostId: uid,
        hostName: uName,
        status: 'open',
        participants: [{ userId: uid, name: uName, joinedAt: new Date().toISOString() }],
        openedAt: new Date().toISOString(),
      };
      await setExpJson(vcKey, record);
      const r = await replyHtml(
        chatId,
        formatKawaiiCard('Voice Room Tracked', [
          `<b>Title:</b> ${escapeHtml(title)}`,
          `<b>Host:</b> ${escapeHtml(uName)} · <b>Status:</b> OPEN`,
          workerUrl
            ? '🟢 External MTProto audio bridge configured.'
            : '⚠️ <b>Honest Capability Notice:</b> Telegram Bot API cannot stream live VoIP/WebRTC audio natively. Room RSVP/tracking is active; real-time audio streaming requires starting Telegram Video Chat natively and setting <code>MUSIC_WORKER_URL</code>.',
        ]),
        message.message_id,
        {
          inline_keyboard: [[{ text: '✋ Join Room Roster', callback_data: 'xl4:vc:join' }, { text: '🔒 Close Room', callback_data: 'xl4:vc:close' }]],
        }
      );
      return { handled: true, reason: 'vcroom_opened', command, replyMessageId: r.ok ? r.messageId : undefined };
    }

    if (sub === 'close' || sub === 'end') {
      const cur = await getExpJson<VoiceRoomRecord>(vcKey);
      if (!cur || cur.status === 'closed') {
        const r = await replyHtml(chatId, formatKawaiiCard('Voice Room', ['No open community voice room in this chat.']), message.message_id);
        return { handled: true, reason: 'vcroom_not_open', command, replyMessageId: r.ok ? r.messageId : undefined };
      }
      cur.status = 'closed';
      cur.closedAt = new Date().toISOString();
      await setExpJson(vcKey, cur);
      const r = await replyHtml(chatId, formatKawaiiCard('Voice Room Closed', [`<b>${escapeHtml(cur.title)}</b> closed (${cur.participants.length} logged participants).`]), message.message_id);
      return { handled: true, reason: 'vcroom_closed', command, replyMessageId: r.ok ? r.messageId : undefined };
    }

    const room = await getExpJson<VoiceRoomRecord>(vcKey);
    const r = await replyHtml(
      chatId,
      formatKawaiiCard('Voice Community Room Status', [
        `<b>Tracked Lounge:</b> ${room ? `${escapeHtml(room.title)} (<code>${room.status.toUpperCase()}</code>, ${room.participants.length} joined)` : 'None opened yet'}`,
        `<b>Telegram Group Call Log:</b> ${vcSession ? `${escapeHtml(vcSession.status)} (${vcSession.durationSeconds ?? 0}s)` : 'No active native call detected'}`,
        `<b>Verified VC Invites Recorded:</b> ${Number(invRow?.totalInv ?? 0)}`,
        `<b>Audio Stream Bridge:</b> ${workerUrl ? 'Configured' : 'Unavailable (Bot API cannot stream raw WebRTC audio without MUSIC_WORKER_URL MTProto worker)'}`,
        '<b>Usage:</b> <code>/voiceroom open Topic</code> · <code>/voiceroom close</code>',
      ]),
      message.message_id
    );
    return { handled: true, reason: 'vcstatus_ok', command, replyMessageId: r.ok ? r.messageId : undefined };
  }

  // ----------------------------------------------------------
  // 3. VIRTUAL PET COMPANION (/mypet, /petcare, /petrank, /petcard)
  // ----------------------------------------------------------
  if (command === 'mypet' || command === 'petcare' || command === 'petrank' || command === 'petcard') {
    const petKey = `exp_vpet:${uid}`;
    if (command === 'petrank') {
      const allPets = await listExpByPrefix<VirtualPetRecord>('exp_vpet:', 50);
      const top = allPets.map((r) => r.value).sort((a, b) => b.level - a.level || b.xp - a.xp).slice(0, 10);
      const r = await replyHtml(
        chatId,
        formatKawaiiCard('Virtual Pet Companion Rankings', [
          ...top.map((p, idx) => `${idx + 1}. <b>${escapeHtml(p.petName)}</b> (${escapeHtml(p.species)}) — Lv.${p.level} (${p.xp} XP) · Owner: ${escapeHtml(p.ownerName)}`),
          top.length === 0 && '<i>No pets adopted yet. Run /mypet adopt fox to start!</i>',
        ]),
        message.message_id
      );
      return { handled: true, reason: 'petrank_ok', command, replyMessageId: r.ok ? r.messageId : undefined };
    }

    let pet = await getExpJson<VirtualPetRecord>(petKey);
    const sub = (args[0] || '').toLowerCase();

    if (command === 'mypet' && sub === 'adopt') {
      const speciesInput = (args[1] || 'fox').toLowerCase();
      const validSpecies = ['fox', 'dragon', 'neko', 'owl', 'wolf'] as const;
      const species = (validSpecies.includes(speciesInput as (typeof validSpecies)[number]) ? speciesInput : 'fox') as VirtualPetRecord['species'];
      const petName = sanitizePlainInput(args.slice(2).join(' '), 28) || `${species.charAt(0).toUpperCase() + species.slice(1)}y`;
      pet = {
        userId: uid,
        ownerName: uName,
        species,
        petName,
        level: 1,
        xp: 10,
        energy: 100,
        happiness: 90,
        stage: getPetStage(1),
        createdAt: pet?.createdAt || new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      await setExpJson(petKey, pet);
    }

    if (!pet) {
      pet = {
        userId: uid,
        ownerName: uName,
        species: 'fox',
        petName: `${uName.split(' ')[0]}'s Kitsune`,
        level: 1,
        xp: 0,
        energy: 100,
        happiness: 85,
        stage: getPetStage(1),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      await setExpJson(petKey, pet);
    }

    if (command === 'petcare') {
      const action = (args[0] || 'feed').toLowerCase();
      const now = Date.now();
      const cooldownMs = 30 * 60 * 1000;
      const field = action === 'play' ? 'lastPlayedAt' : action === 'train' ? 'lastTrainedAt' : 'lastFedAt';
      const lastTs = pet[field] || 0;
      if (now - lastTs < cooldownMs) {
        const waitMin = Math.ceil((cooldownMs - (now - lastTs)) / 60_000);
        const r = await replyHtml(chatId, formatKawaiiCard('Pet Cooldown', [`Your companion <b>${escapeHtml(pet.petName)}</b> is resting. Try <code>${escapeHtml(action)}</code> again in <b>${waitMin} min</b>.`]), message.message_id);
        return { handled: true, reason: 'petcare_cooldown', command, replyMessageId: r.ok ? r.messageId : undefined };
      }
      const xpGain = action === 'train' ? 35 : action === 'play' ? 25 : 20;
      pet.xp += xpGain;
      pet.energy = action === 'feed' ? Math.min(100, pet.energy + 30) : Math.max(15, pet.energy - 10);
      pet.happiness = Math.min(100, pet.happiness + 12);
      pet.level = Math.max(1, Math.floor(pet.xp / 100) + 1);
      pet.stage = getPetStage(pet.level);
      pet[field] = now;
      pet.updatedAt = new Date().toISOString();
      await setExpJson(petKey, pet);
    }

    if (command === 'petcard' || command === 'mypet' || command === 'petcare') {
      const prefs = await getUserPreferencesRecord(uid);
      const png = await renderStructuredPhotoCardPng({
        theme: prefs.theme,
        badge: 'PET COMPANION',
        title: `${pet.petName} (${pet.species.toUpperCase()})`,
        subtitle: `Owner: ${pet.ownerName} · Stage: ${pet.stage}`,
        metrics: [
          { label: 'Level', value: `Lv.${pet.level}` },
          { label: 'Pet XP', value: String(pet.xp) },
          { label: 'Energy', value: `${pet.energy}%` },
          { label: 'Happiness', value: `${pet.happiness}%` },
        ],
        rows: [
          { left: 'Companion Species', right: pet.species.toUpperCase(), highlight: true },
          { left: 'Evolution Stage', right: pet.stage },
          { left: 'Next Level Progress', right: `${pet.xp % 100} / 100 XP` },
          { left: 'Care Commands', right: '/petcare feed | play | train' },
        ],
      });
      const fallbackHtml = formatKawaiiCard(`Pet Profile — ${pet.petName}`, [
        `<b>Species:</b> ${escapeHtml(pet.species)} · <b>Stage:</b> ${escapeHtml(pet.stage)}`,
        `<b>Level:</b> ${pet.level} (${pet.xp} XP) · <b>Energy:</b> ${pet.energy}% · <b>Mood:</b> ${pet.happiness}%`,
        '<b>Actions:</b> <code>/petcare feed</code> · <code>/petcare play</code> · <code>/petcare train</code> · <code>/mypet adopt dragon</code>',
      ]);
      const delivered = await sendVerifiedPhotoCard({
        chatId,
        photoBuffer: png,
        filename: `pet_${uid}.png`,
        caption: `🐾 <b>${escapeHtml(pet.petName)}</b> — Lv.${pet.level} ${escapeHtml(pet.stage)}`,
        fallbackHtml,
        replyToMessageId: message.message_id,
      });
      return { handled: true, reason: `pet_${delivered.via}`, command, replyMessageId: delivered.messageId };
    }
  }

  // ----------------------------------------------------------
  // 4. DAILY PUZZLE ARENA (/dailypuzzle, /puzzle, /puzzletop)
  // ----------------------------------------------------------
  if (command === 'dailypuzzle' || command === 'puzzle' || command === 'puzzletop') {
    const today = utcDateKey();
    const pKey = `exp_puzzle_day:${today}`;
    const spec = getDailyPuzzleSpec(today);

    if (command === 'puzzletop') {
      const ledger = (await getExpJson<DailyPuzzleLedger>(pKey)) || { dateKey: today, ...spec, winners: [], attemptsByUser: {} };
      const prefs = await getUserPreferencesRecord(uid);
      const png = await renderStructuredPhotoCardPng({
        theme: prefs.theme,
        badge: 'DAILY PUZZLE WINNERS',
        title: `Puzzle Arena — ${today}`,
        subtitle: `Category: ${spec.category} · Total Verified Solvers: ${ledger.winners.length}`,
        metrics: [
          { label: 'Category', value: spec.category },
          { label: 'Solvers', value: String(ledger.winners.length) },
          { label: 'Reward', value: '150 Coins' },
        ],
        rows:
          ledger.winners.length > 0
            ? ledger.winners.slice(0, 6).map((w, i) => ({
                left: `#${i + 1} ${w.name}`,
                right: `+${w.rewardCoins} Coins`,
                highlight: i === 0,
              }))
            : [{ left: 'No verified solvers yet today', right: '/puzzle <answer>' }],
      });
      const fallbackHtml = formatKawaiiCard(`Daily Puzzle Winners (${today})`, [
        ...ledger.winners.slice(0, 10).map((w, i) => `${i + 1}. <b>${escapeHtml(w.name)}</b> (+${w.rewardCoins} Coins)`),
        ledger.winners.length === 0 && '<i>No solvers yet today. Use /dailypuzzle to view!</i>',
      ]);
      const delivered = await sendVerifiedPhotoCard({
        chatId,
        photoBuffer: png,
        filename: `puzzle_top_${today}.png`,
        caption: `🧩 <b>Daily Puzzle Winners (${today})</b> — ${ledger.winners.length} verified solvers`,
        fallbackHtml,
        replyToMessageId: message.message_id,
      });
      return { handled: true, reason: `puzzletop_${delivered.via}`, command, replyMessageId: delivered.messageId };
    }

    const answerInput = sanitizePlainInput(rawArgsText, 64);
    if (!answerInput) {
      const ledger = await getExpJson<DailyPuzzleLedger>(pKey);
      const alreadySolved = Boolean(ledger?.winners.some((w) => w.userId === uid));
      const r = await replyHtml(
        chatId,
        formatKawaiiCard(`Daily Puzzle Arena (${today})`, [
          `<b>Category:</b> ${escapeHtml(spec.category)}`,
          `🧩 <b>Challenge:</b> ${escapeHtml(spec.prompt)}`,
          `💡 <b>Hint:</b> <i>${escapeHtml(spec.hint)}</i>`,
          alreadySolved ? '✅ You already solved today’s puzzle!' : '<b>Submit:</b> <code>/puzzle YOUR_ANSWER</code> (Reward: 150 Coins + 45 XP)',
        ]),
        message.message_id
      );
      return { handled: true, reason: 'dailypuzzle_shown', command, replyMessageId: r.ok ? r.messageId : undefined };
    }

    // Atomic duplicate-submission and reward lock
    const outcome = await updateExpJsonTransactional<DailyPuzzleLedger, { status: 'already_solved' | 'max_attempts' | 'correct' | 'wrong'; attemptsLeft: number }>(
      pKey,
      { dateKey: today, ...spec, winners: [], attemptsByUser: {} },
      (cur) => {
        if (cur.winners.some((w) => w.userId === uid)) {
          return { result: { status: 'already_solved', attemptsLeft: 0 }, commit: false };
        }
        const used = cur.attemptsByUser[uid] || 0;
        if (used >= 5) {
          return { result: { status: 'max_attempts', attemptsLeft: 0 }, commit: false };
        }
        cur.attemptsByUser[uid] = used + 1;
        if (answerInput.toLowerCase() === cur.answer.toLowerCase()) {
          cur.winners.push({ userId: uid, name: uName, solvedAt: new Date().toISOString(), rewardCoins: 150 });
          return { next: cur, result: { status: 'correct', attemptsLeft: 5 - (used + 1) }, commit: true };
        }
        return { next: cur, result: { status: 'wrong', attemptsLeft: 5 - (used + 1) }, commit: true };
      }
    );

    if (outcome.status === 'already_solved') {
      const r = await replyHtml(chatId, formatKawaiiCard('Daily Puzzle', ['You have already claimed today’s Daily Puzzle reward!']), message.message_id);
      return { handled: true, reason: 'puzzle_duplicate_blocked', command, replyMessageId: r.ok ? r.messageId : undefined };
    }
    if (outcome.status === 'max_attempts') {
      const r = await replyHtml(chatId, formatKawaiiCard('Daily Puzzle', ['Maximum daily attempts (5) reached for today. Come back after 00:00 UTC!'], 'LIMIT'), message.message_id);
      return { handled: true, reason: 'puzzle_limit', command, replyMessageId: r.ok ? r.messageId : undefined };
    }
    if (outcome.status === 'wrong') {
      const r = await replyHtml(chatId, formatKawaiiCard('Incorrect Answer', [`Not quite! Attempts remaining today: <b>${outcome.attemptsLeft}</b>.`], 'TRY AGAIN'), message.message_id);
      return { handled: true, reason: 'puzzle_wrong', command, replyMessageId: r.ok ? r.messageId : undefined };
    }

    await awardUserCoinsAndXp({
      user: { id: uid, first_name: from.first_name, username: from.username },
      coinsDelta: 150,
      xpDelta: 45,
      txType: 'daily_puzzle_win',
      description: `Solved Daily Puzzle ${today}`,
      txKey: `puzzle_${today}_${uid}`,
    });

    const r = await replyHtml(
      chatId,
      formatKawaiiCard('Puzzle Solved!', [
        `🎉 <b>${escapeHtml(uName)}</b> solved today’s puzzle (<code>${today}</code>)!`,
        '💰 <b>Reward Credited:</b> +150 Coins · +45 XP (one claim per UTC day)',
      ]),
      message.message_id
    );
    return { handled: true, reason: 'puzzle_solved', command, replyMessageId: r.ok ? r.messageId : undefined };
  }

  // ----------------------------------------------------------
  // 5. ACTIVITY FORECAST (/forecast, /activityforecast)
  // ----------------------------------------------------------
  if (command === 'forecast' || command === 'activityforecast') {
    const grp = isGroup ? await getGroupSnapshotByChatId(chatKey) : null;
    if (grp) {
      const rows = await db
        .select({
          scoreDate: dailyScores.scoreDate,
          messageCount: dailyScores.messageCount,
          totalScore: dailyScores.totalScore,
        })
        .from(dailyScores)
        .where(eq(dailyScores.groupId, grp.id))
        .orderBy(desc(dailyScores.scoreDate))
        .limit(14);

      if (rows.length === 0) {
        const r = await replyHtml(
          chatId,
          formatKawaiiCard('Activity Forecast (ESTIMATE)', [
            `<b>Group:</b> ${escapeHtml(grp.title)}`,
            'Insufficient historical daily records yet to compute a forecast. Keep chatting so verified activity accumulates.',
          ], 'ESTIMATE'),
          message.message_id
        );
        return { handled: true, reason: 'forecast_no_history', command, replyMessageId: r.ok ? r.messageId : undefined };
      }

      const ordered = [...rows].reverse();
      const avgMsgs = ordered.reduce((s, x) => s + Number(x.messageCount || 0), 0) / ordered.length;
      const latestMsgs = Number(ordered[ordered.length - 1]?.messageCount || 0);
      const firstMsgs = Number(ordered[0]?.messageCount || 0);
      const slope = ordered.length > 1 ? (latestMsgs - firstMsgs) / (ordered.length - 1) : 0;
      const estNextDay = Math.max(0, Math.round(avgMsgs + slope));
      const est7Day = Math.max(0, Math.round(estNextDay * 7));
      const trendLabel = slope > 0.5 ? 'Growing' : slope < -0.5 ? 'Cooling' : 'Steady';

      const r = await replyHtml(
        chatId,
        formatKawaiiCard('Group Activity Forecast — ESTIMATE', [
          `<b>Group:</b> ${escapeHtml(grp.title)}`,
          `<b>Historical Window:</b> ${ordered.length} recorded UTC days`,
          `<b>Observed Daily Avg:</b> ${avgMsgs.toFixed(1)} msgs/day · <b>Latest:</b> ${latestMsgs} msgs`,
          `<b>ESTIMATE (Next 24h):</b> ~${estNextDay} messages (${trendLabel})`,
          `<b>ESTIMATE (Next 7d):</b> ~${est7Day} messages`,
          '<i>Note: Computed strictly from past daily_scores records. Forecasts are statistical estimates, not guarantees.</i>',
        ], 'ESTIMATE'),
        message.message_id
      );
      return { handled: true, reason: 'forecast_group_ok', command, replyMessageId: r.ok ? r.messageId : undefined };
    }

    // Personal forecast via activityEvents
    const actorHash = hashTelegramActorId(uid);
    const since = new Date(Date.now() - 14 * 86400_000).toISOString().slice(0, 10);
    const rows = await db
      .select({
        eventDate: activityEvents.eventDate,
        cnt: sql<number>`count(*)::int`,
      })
      .from(activityEvents)
      .where(and(eq(activityEvents.actorHash, actorHash), gte(activityEvents.eventDate, since)))
      .groupBy(activityEvents.eventDate)
      .orderBy(activityEvents.eventDate);

    const total = rows.reduce((s, x) => s + Number(x.cnt || 0), 0);
    const avg = total / 14;
    const r = await replyHtml(
      chatId,
      formatKawaiiCard('Personal Activity Forecast — ESTIMATE', [
        `<b>Member:</b> ${escapeHtml(uName)}`,
        `<b>Last 14 Days Recorded:</b> ${total} events across ${rows.length} active days`,
        `<b>ESTIMATE (Next 7 Days):</b> ~${Math.round(avg * 7)} verified events`,
        '<i>Note: Projection is an estimate based strictly on your last 14 days of activity_events.</i>',
      ], 'ESTIMATE'),
      message.message_id
    );
    return { handled: true, reason: 'forecast_user_ok', command, replyMessageId: r.ok ? r.messageId : undefined };
  }

  // ----------------------------------------------------------
  // 6. GROUP MAGAZINE (/magazine, /groupmag)
  // ----------------------------------------------------------
  if (command === 'magazine' || command === 'groupmag') {
    const grp = await getGroupSnapshotByChatId(chatKey);
    const topMembers = grp
      ? await db
          .select()
          .from(groupUserStats)
          .where(eq(groupUserStats.groupId, grp.id))
          .orderBy(desc(groupUserStats.rankingPoints))
          .limit(5)
      : [];
    const recentEvents = await db
      .select()
      .from(tgGroupEvents)
      .where(eq(tgGroupEvents.chatId, chatKey))
      .orderBy(desc(tgGroupEvents.createdAt))
      .limit(3);

    const prefs = await getUserPreferencesRecord(uid);
    const png = await renderStructuredPhotoCardPng({
      theme: prefs.theme,
      badge: 'GROUP MAGAZINE',
      title: grp?.title || message.chat.title || 'Community Edition',
      subtitle: `Issue ${utcDateKey().slice(0, 7)} · Rank #${grp?.allTimeRank ?? 'Unranked'} · Members: ${grp?.memberCount ?? 0}`,
      metrics: [
        { label: 'All-Time Score', value: String(Math.round(Number(grp?.allTimeScore ?? 0))) },
        { label: 'Verified Events', value: String(grp?.totalVerifiedEvents ?? 0) },
        { label: 'Group Level', value: `Lv.${grp?.level ?? 1}` },
      ],
      rows: [
        ...topMembers.map((m, idx) => ({
          left: `Cover Star #${idx + 1}: ${m.firstName}${m.username ? ` (@${m.username})` : ''}`,
          right: `${m.rankingPoints} pts`,
          highlight: idx === 0,
        })),
        ...recentEvents.map((e) => ({
          left: `Highlight: ${e.title}`,
          right: e.status.toUpperCase(),
        })),
        ...(topMembers.length === 0 && recentEvents.length === 0
          ? [{ left: 'Waiting for group activity highlights', right: 'LIVE ISSUE' }]
          : []),
      ],
    });
    const fallbackHtml = formatKawaiiCard('Group Magazine Cover', [
      `<b>Title:</b> ${escapeHtml(grp?.title || message.chat.title || 'Community')}`,
      `<b>Score:</b> ${grp?.allTimeScore ?? 0} · <b>Rank:</b> #${grp?.allTimeRank ?? 'N/A'}`,
      ...topMembers.map((m, idx) => `${idx + 1}. <b>${escapeHtml(m.firstName)}</b> — ${m.rankingPoints} pts`),
    ]);
    const delivered = await sendVerifiedPhotoCard({
      chatId,
      photoBuffer: png,
      filename: `magazine_${chatKey}.png`,
      caption: `📰 <b>${escapeHtml(grp?.title || 'Community')} Magazine</b> — Live Highlights`,
      fallbackHtml,
      replyToMessageId: message.message_id,
    });
    return { handled: true, reason: `magazine_${delivered.via}`, command, replyMessageId: delivered.messageId };
  }

  // ----------------------------------------------------------
  // 7. AVATAR STUDIO (/avatarstudio, /myavatar, /avatarcard)
  // ----------------------------------------------------------
  if (command === 'avatarstudio' || command === 'myavatar' || command === 'avatarcard') {
    const prefs = await getUserPreferencesRecord(uid);
    const snap = await getUserProfileSnapshot(uid);
    const sub = (args[0] || '').toLowerCase();
    const val = sanitizePlainInput(args.slice(1).join(' '), 32);

    if (command === 'avatarstudio' && sub && val) {
      if (sub === 'frame' && ['sakura_ring', 'gold_halo', 'cyber_hex', 'crystal_wing'].includes(val)) {
        prefs.avatarFrame = val as typeof prefs.avatarFrame;
      } else if (sub === 'badge') {
        prefs.avatarBadge = val.slice(0, 18);
      } else if (sub === 'title') {
        prefs.avatarTitle = val.slice(0, 32);
      } else if (sub === 'aura' && /^#[0-9a-f]{6}$/i.test(val)) {
        prefs.avatarAura = val;
      } else if (sub === 'theme' && ['sakura', 'cyber', 'royal', 'emerald', 'sunset'].includes(val)) {
        prefs.theme = val as typeof prefs.theme;
      } else {
        const r = await replyHtml(
          chatId,
          formatKawaiiCard('Avatar Studio Usage', [
            '<code>/avatarstudio frame sakura_ring|gold_halo|cyber_hex|crystal_wing</code>',
            '<code>/avatarstudio badge VIP_PRO</code>',
            '<code>/avatarstudio title Arena Legend</code>',
            '<code>/avatarstudio aura #F472B6</code>',
            '<code>/avatarstudio theme sakura|cyber|royal|emerald|sunset</code>',
          ]),
          message.message_id
        );
        return { handled: true, reason: 'avatarstudio_help', command, replyMessageId: r.ok ? r.messageId : undefined };
      }
      await saveUserPreferencesRecord(prefs);
    }

    const png = await renderMemberAvatarCardPng({
      userName: snap.profile?.firstName || uName,
      userId: uid,
      frame: prefs.avatarFrame,
      badge: prefs.avatarBadge,
      title: prefs.avatarTitle,
      auraHex: prefs.avatarAura,
      level: snap.profile?.level ?? 1,
      xp: snap.profile?.xp ?? 0,
      coins: snap.profile?.coins ?? 0,
      theme: prefs.theme,
    });
    const fallbackHtml = formatKawaiiCard(`Avatar Studio — ${uName}`, [
      `<b>Frame:</b> ${escapeHtml(prefs.avatarFrame)} · <b>Badge:</b> ${escapeHtml(prefs.avatarBadge)}`,
      `<b>Title:</b> ${escapeHtml(prefs.avatarTitle)} · <b>Theme:</b> ${escapeHtml(prefs.theme)}`,
      `<b>Level:</b> Lv.${snap.profile?.level ?? 1} · <b>XP:</b> ${snap.profile?.xp ?? 0} · <b>Coins:</b> ${snap.profile?.coins ?? 0}`,
    ]);
    const delivered = await sendVerifiedPhotoCard({
      chatId,
      photoBuffer: png,
      filename: `avatar_${uid}.png`,
      caption: `🎨 <b>${escapeHtml(uName)}</b> — Avatar Studio Card`,
      fallbackHtml,
      replyToMessageId: message.message_id,
    });
    return { handled: true, reason: `avatar_${delivered.via}`, command, replyMessageId: delivered.messageId };
  }

  // ----------------------------------------------------------
  // 8. GROUP KNOWLEDGE BASE (/kb, /knowledge, /kbsearch, /kbedit)
  // ----------------------------------------------------------
  if (command === 'kb' || command === 'knowledge' || command === 'kbsearch' || command === 'kbedit') {
    const kbKey = `exp_kb:${chatKey}`;
    const articles = (await getExpJson<Record<string, KnowledgeArticle>>(kbKey)) || {};

    if (command === 'kbedit') {
      if (isGroup) {
        const okAdmin = await verifyGroupAdminAccess({ chatId, userId: from.id, username: from.username, senderChatId: message.sender_chat?.id });
        if (!okAdmin) {
          const r = await replyHtml(chatId, formatKawaiiCard('Knowledge Base', ['Only group administrators can create or edit Knowledge Base articles.'], 'DENIED'), message.message_id);
          return { handled: true, failed: true, reason: 'kbedit_denied', command, replyMessageId: r.ok ? r.messageId : undefined };
        }
      }
      if ((args[0] || '').toLowerCase() === 'delete' && args[1]) {
        const slug = sanitizePlainInput(args[1], 32).toLowerCase().replace(/[^a-z0-9_-]/g, '');
        if (!articles[slug]) {
          const r = await replyHtml(chatId, formatKawaiiCard('Knowledge Base', [`Article <code>${escapeHtml(slug)}</code> not found.`]), message.message_id);
          return { handled: true, reason: 'kb_delete_missing', command, replyMessageId: r.ok ? r.messageId : undefined };
        }
        delete articles[slug];
        await setExpJson(kbKey, articles);
        const r = await replyHtml(chatId, formatKawaiiCard('Knowledge Base', [`Deleted article <code>${escapeHtml(slug)}</code>.`]), message.message_id);
        return { handled: true, reason: 'kb_deleted', command, replyMessageId: r.ok ? r.messageId : undefined };
      }

      const parts = rawArgsText.split('|').map((p) => p.trim());
      if (parts.length < 3 || !parts[0] || !parts[2]) {
        const r = await replyHtml(
          chatId,
          formatKawaiiCard('Knowledge Base Editor', [
            '<b>Add/Update:</b> <code>/kbedit slug | Article Title | Detailed content body</code>',
            '<b>Delete:</b> <code>/kbedit delete slug</code>',
          ]),
          message.message_id
        );
        return { handled: true, reason: 'kbedit_help', command, replyMessageId: r.ok ? r.messageId : undefined };
      }
      const slug = parts[0].toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 32);
      const title = sanitizePlainInput(parts[1], 80);
      const body = sanitizePlainInput(parts.slice(2).join(' | '), 1200);
      articles[slug] = {
        slug,
        title,
        body,
        authorId: uid,
        authorName: uName,
        views: articles[slug]?.views ?? 0,
        updatedAt: new Date().toISOString(),
      };
      await setExpJson(kbKey, articles);
      const r = await replyHtml(chatId, formatKawaiiCard('Knowledge Base Saved', [`✅ Saved <b>${escapeHtml(title)}</b> (<code>/kb ${escapeHtml(slug)}</code>)`]), message.message_id);
      return { handled: true, reason: 'kb_saved', command, replyMessageId: r.ok ? r.messageId : undefined };
    }

    if (command === 'kbsearch') {
      const term = sanitizePlainInput(rawArgsText, 64).toLowerCase();
      if (!term) {
        const r = await replyHtml(chatId, formatKawaiiCard('Knowledge Search', ['Usage: <code>/kbsearch keyword</code>']), message.message_id);
        return { handled: true, reason: 'kbsearch_usage', command, replyMessageId: r.ok ? r.messageId : undefined };
      }
      const matches = Object.values(articles).filter(
        (a) => a.slug.includes(term) || a.title.toLowerCase().includes(term) || a.body.toLowerCase().includes(term)
      );
      const r = await replyHtml(
        chatId,
        formatKawaiiCard(`KB Search: "${term}"`, [
          ...matches.slice(0, 8).map((a) => `• <code>/kb ${escapeHtml(a.slug)}</code> — <b>${escapeHtml(a.title)}</b> (${a.views} views)`),
          matches.length === 0 && '<i>No matching knowledge base entries found.</i>',
        ]),
        message.message_id
      );
      return { handled: true, reason: 'kbsearch_ok', command, replyMessageId: r.ok ? r.messageId : undefined };
    }

    const slugArg = sanitizePlainInput(args[0] || '', 32).toLowerCase();
    if (slugArg && articles[slugArg]) {
      articles[slugArg].views += 1;
      await setExpJson(kbKey, articles);
      const art = articles[slugArg];
      const r = await replyHtml(
        chatId,
        formatKawaiiCard(`KB: ${art.title}`, [
          escapeHtml(art.body),
          '',
          `<i>Slug: ${escapeHtml(art.slug)} · Views: ${art.views} · Updated by ${escapeHtml(art.authorName)}</i>`,
        ]),
        message.message_id
      );
      return { handled: true, reason: 'kb_article', command, replyMessageId: r.ok ? r.messageId : undefined };
    }

    const list = Object.values(articles);
    const r = await replyHtml(
      chatId,
      formatKawaiiCard('Group Knowledge Base', [
        ...list.slice(0, 10).map((a) => `📘 <code>/kb ${escapeHtml(a.slug)}</code> — <b>${escapeHtml(a.title)}</b> (${a.views} views)`),
        list.length === 0 && '<i>No articles published yet. Admins can add one with /kbedit slug | Title | Body</i>',
      ]),
      message.message_id
    );
    return { handled: true, reason: 'kb_index', command, replyMessageId: r.ok ? r.messageId : undefined };
  }

  // ----------------------------------------------------------
  // 9. PERSONAL ACTIVITY CALENDAR (/calendar, /mycalendar, /calcard)
  // ----------------------------------------------------------
  if (command === 'calendar' || command === 'mycalendar' || command === 'calcard') {
    const actorHash = hashTelegramActorId(uid);
    const sinceDate = new Date(Date.now() - 29 * 86400_000);
    const sinceKey = utcDateKey(sinceDate);

    const rows = await db
      .select({
        eventDate: activityEvents.eventDate,
        cnt: sql<number>`count(*)::int`,
      })
      .from(activityEvents)
      .where(and(eq(activityEvents.actorHash, actorHash), gte(activityEvents.eventDate, sinceKey)))
      .groupBy(activityEvents.eventDate);

    const countMap = new Map<string, number>();
    for (const row of rows) {
      countMap.set(row.eventDate, Number(row.cnt || 0));
    }

    const dailyCounts: Array<{ date: string; dayNum: number; count: number }> = [];
    let totalEvents = 0;
    let activeDays = 0;
    for (let i = 29; i >= 0; i--) {
      const dt = new Date(Date.now() - i * 86400_000);
      const key = utcDateKey(dt);
      const cnt = countMap.get(key) || 0;
      totalEvents += cnt;
      if (cnt > 0) activeDays += 1;
      dailyCounts.push({ date: key, dayNum: dt.getUTCDate(), count: cnt });
    }

    const prefs = await getUserPreferencesRecord(uid);
    const png = await renderActivityCalendarCardPng({
      userName: uName,
      monthLabel: `${sinceKey} to ${utcDateKey()}`,
      dailyCounts,
      activeDays,
      totalEvents,
      theme: prefs.theme,
    });
    const fallbackHtml = formatKawaiiCard(`Activity Calendar — ${uName}`, [
      `<b>Period:</b> ${sinceKey} to ${utcDateKey()} (UTC)`,
      `<b>Active Days:</b> ${activeDays} / 30 · <b>Total Verified Events:</b> ${totalEvents}`,
    ]);
    const delivered = await sendVerifiedPhotoCard({
      chatId,
      photoBuffer: png,
      filename: `calendar_${uid}.png`,
      caption: `📅 <b>${escapeHtml(uName)}</b> — 30-Day Activity Calendar (${activeDays} active days)`,
      fallbackHtml,
      replyToMessageId: message.message_id,
    });
    return { handled: true, reason: `calendar_${delivered.via}`, command, replyMessageId: delivered.messageId };
  }

  // ----------------------------------------------------------
  // 10. CONTENT CREATOR STUDIO (/creatorstudio, /draftpost, /publishpost)
  // ----------------------------------------------------------
  if (command === 'creatorstudio' || command === 'draftpost' || command === 'publishpost') {
    const draftsKey = `exp_creator_drafts:${uid}`;
    const drafts = (await getExpJson<CreatorDraft[]>(draftsKey)) || [];

    if (command === 'draftpost') {
      const parts = rawArgsText.split('|').map((s) => s.trim());
      if (parts.length < 2 || !parts[0] || !parts[1]) {
        const r = await replyHtml(chatId, formatKawaiiCard('Creator Studio', ['Usage: <code>/draftpost Post Title | Full post body text</code>']), message.message_id);
        return { handled: true, reason: 'draftpost_usage', command, replyMessageId: r.ok ? r.messageId : undefined };
      }
      const id = await nextExpSeqId('seq:exp_draft', 101);
      const draft: CreatorDraft = {
        id,
        title: sanitizePlainInput(parts[0], 90),
        body: sanitizePlainInput(parts.slice(1).join(' | '), 1600),
        status: 'draft',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      drafts.unshift(draft);
      await setExpJson(draftsKey, drafts.slice(0, 30));
      const r = await replyHtml(
        chatId,
        formatKawaiiCard('Draft Saved', [
          `📝 Draft <code>#${id}</code>: <b>${escapeHtml(draft.title)}</b>`,
          `Publish anytime with: <code>/publishpost ${id}</code>`,
        ]),
        message.message_id
      );
      return { handled: true, reason: 'draftpost_saved', command, replyMessageId: r.ok ? r.messageId : undefined };
    }

    if (command === 'publishpost') {
      const idArg = (args[0] || '').replace(/^#/, '');
      const draft = drafts.find((d) => d.id === idArg);
      if (!draft) {
        const r = await replyHtml(chatId, formatKawaiiCard('Creator Studio', ['Draft ID not found. Run <code>/creatorstudio</code> to list your drafts.']), message.message_id);
        return { handled: true, failed: true, reason: 'publish_not_found', command, replyMessageId: r.ok ? r.messageId : undefined };
      }
      if (isGroup) {
        const okAdmin = await verifyGroupAdminAccess({ chatId, userId: from.id, username: from.username, senderChatId: message.sender_chat?.id });
        if (!okAdmin) {
          const r = await replyHtml(chatId, formatKawaiiCard('Creator Studio', ['Only group admins can publish studio posts into a group chat.'], 'DENIED'), message.message_id);
          return { handled: true, failed: true, reason: 'publish_denied', command, replyMessageId: r.ok ? r.messageId : undefined };
        }
      }
      draft.status = 'published';
      draft.publishedChatId = chatKey;
      draft.updatedAt = new Date().toISOString();
      await setExpJson(draftsKey, drafts);

      const r = await replyHtml(
        chatId,
        formatKawaiiCard(draft.title, [
          escapeHtml(draft.body),
          '',
          `<i>Published by ${escapeHtml(uName)} · Creator Studio #${escapeHtml(draft.id)}</i>`,
        ], 'PUBLISHED'),
        message.message_id
      );
      return { handled: true, reason: 'publishpost_ok', command, replyMessageId: r.ok ? r.messageId : undefined };
    }

    const r = await replyHtml(
      chatId,
      formatKawaiiCard('Content Creator Studio', [
        ...drafts.slice(0, 8).map((d) => `• <code>#${d.id}</code> [<b>${d.status.toUpperCase()}</b>] ${escapeHtml(d.title)}`),
        drafts.length === 0 && '<i>No drafts yet. Create one with:</i> <code>/draftpost Title | Body</code>',
        '',
        '<b>Commands:</b> <code>/draftpost Title | Body</code> · <code>/publishpost ID</code>',
      ]),
      message.message_id
    );
    return { handled: true, reason: 'creatorstudio_ok', command, replyMessageId: r.ok ? r.messageId : undefined };
  }

  // ----------------------------------------------------------
  // 11. SUPPORT TICKET CENTER (/ticket, /tickets, /newticket, /replyticket, /closeticket)
  // ----------------------------------------------------------
  if (command === 'ticket' || command === 'tickets' || command === 'newticket' || command === 'replyticket' || command === 'closeticket') {
    const platAdmin = await isAuthorizedTelegramAdmin(from.id, from.username);
    const isStaff = platAdmin.authorized || (isGroup ? await verifyGroupAdminAccess({ chatId, userId: from.id, username: from.username, senderChatId: message.sender_chat?.id }) : false);

    if (command === 'newticket') {
      const parts = rawArgsText.split('|').map((s) => s.trim());
      if (!parts[0]) {
        const r = await replyHtml(chatId, formatKawaiiCard('Support Ticket Center', ['Usage: <code>/newticket Subject | Issue description</code>']), message.message_id);
        return { handled: true, reason: 'newticket_usage', command, replyMessageId: r.ok ? r.messageId : undefined };
      }
      const id = await nextExpSeqId('seq:exp_ticket', 5001);
      const ticket: SupportTicketRecord = {
        id,
        ownerId: uid,
        ownerName: uName,
        chatId: chatKey,
        subject: sanitizePlainInput(parts[0], 100),
        description: sanitizePlainInput(parts.slice(1).join(' | ') || parts[0], 1200),
        status: 'open',
        replies: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      await setExpJson(`exp_ticket:${id}`, ticket);
      await recordExpansionAudit({ actorTelegramId: uid, action: 'ticket_created', targetType: 'ticket', targetId: id });
      const r = await replyHtml(
        chatId,
        formatKawaiiCard(`Support Ticket #${id}`, [
          `<b>Subject:</b> ${escapeHtml(ticket.subject)}`,
          `<b>Status:</b> <code>OPEN</code> · <b>Owner:</b> ${escapeHtml(uName)}`,
          `Inspect: <code>/ticket ${id}</code> · Reply: <code>/replyticket ${id} message</code>`,
        ]),
        message.message_id
      );
      return { handled: true, reason: 'ticket_created', command, replyMessageId: r.ok ? r.messageId : undefined };
    }

    if (command === 'tickets') {
      const all = await listExpByPrefix<SupportTicketRecord>('exp_ticket:', 80);
      const visible = all
        .map((x) => x.value)
        .filter((t) => t.ownerId === uid || (isStaff && (platAdmin.authorized || t.chatId === chatKey)))
        .slice(0, 10);
      const r = await replyHtml(
        chatId,
        formatKawaiiCard('Support Tickets', [
          ...visible.map((t) => `🎫 <code>#${t.id}</code> [<b>${t.status.toUpperCase()}</b>] ${escapeHtml(t.subject)} (${t.replies.length} replies)`),
          visible.length === 0 && '<i>No support tickets found. Create one with /newticket Subject | Details</i>',
        ]),
        message.message_id
      );
      return { handled: true, reason: 'tickets_list', command, replyMessageId: r.ok ? r.messageId : undefined };
    }

    const ticketId = (args[0] || '').replace(/^#/, '');
    if (!ticketId) {
      const r = await replyHtml(chatId, formatKawaiiCard('Support Tickets', ['Provide a ticket ID, e.g. <code>/ticket 5001</code> or <code>/tickets</code>.']), message.message_id);
      return { handled: true, reason: 'ticket_missing_id', command, replyMessageId: r.ok ? r.messageId : undefined };
    }

    const ticket = await getExpJson<SupportTicketRecord>(`exp_ticket:${ticketId}`);
    if (!ticket) {
      const r = await replyHtml(chatId, formatKawaiiCard('Support Ticket', [`Ticket <code>#${escapeHtml(ticketId)}</code> not found.`]), message.message_id);
      return { handled: true, failed: true, reason: 'ticket_not_found', command, replyMessageId: r.ok ? r.messageId : undefined };
    }

    // Ownership or admin verification
    if (ticket.ownerId !== uid && !isStaff) {
      const r = await replyHtml(chatId, formatKawaiiCard('Access Denied', ['You can only access your own support tickets unless you are an authorized admin.'], 'DENIED'), message.message_id);
      return { handled: true, failed: true, reason: 'ticket_access_denied', command, replyMessageId: r.ok ? r.messageId : undefined };
    }

    if (command === 'replyticket') {
      const replyBody = sanitizePlainInput(args.slice(1).join(' '), 900);
      if (!replyBody) {
        const r = await replyHtml(chatId, formatKawaiiCard('Support Ticket', [`Usage: <code>/replyticket ${ticketId} Your reply text</code>`]), message.message_id);
        return { handled: true, reason: 'replyticket_usage', command, replyMessageId: r.ok ? r.messageId : undefined };
      }
      if (ticket.status === 'closed') {
        const r = await replyHtml(chatId, formatKawaiiCard('Support Ticket', [`Ticket #${ticketId} is closed.`]), message.message_id);
        return { handled: true, failed: true, reason: 'ticket_closed', command, replyMessageId: r.ok ? r.messageId : undefined };
      }
      ticket.replies.push({ byId: uid, byName: uName, isStaff, text: replyBody, at: new Date().toISOString() });
      if (isStaff && ticket.status === 'open') ticket.status = 'in_progress';
      ticket.updatedAt = new Date().toISOString();
      await setExpJson(`exp_ticket:${ticketId}`, ticket);
      const r = await replyHtml(chatId, formatKawaiiCard(`Reply Added — #${ticketId}`, [`<b>${escapeHtml(uName)}:</b> ${escapeHtml(replyBody)}`, `<b>Status:</b> <code>${ticket.status.toUpperCase()}</code>`]), message.message_id);
      return { handled: true, reason: 'ticket_replied', command, replyMessageId: r.ok ? r.messageId : undefined };
    }

    if (command === 'closeticket') {
      ticket.status = 'closed';
      ticket.updatedAt = new Date().toISOString();
      await setExpJson(`exp_ticket:${ticketId}`, ticket);
      await recordExpansionAudit({ actorTelegramId: uid, action: 'ticket_closed', targetType: 'ticket', targetId: ticketId });
      const r = await replyHtml(chatId, formatKawaiiCard(`Ticket #${ticketId} Closed`, [`Closed by <b>${escapeHtml(uName)}</b>.`]), message.message_id);
      return { handled: true, reason: 'ticket_closed_ok', command, replyMessageId: r.ok ? r.messageId : undefined };
    }

    const r = await replyHtml(
      chatId,
      formatKawaiiCard(`Ticket #${ticket.id} — ${ticket.status.toUpperCase()}`, [
        `<b>Subject:</b> ${escapeHtml(ticket.subject)}`,
        `<b>Owner:</b> ${escapeHtml(ticket.ownerName)}`,
        `<b>Details:</b> ${escapeHtml(ticket.description)}`,
        ...ticket.replies.slice(-4).map((rp) => `↳ <b>${escapeHtml(rp.byName)}${rp.isStaff ? ' [Staff]' : ''}:</b> ${escapeHtml(rp.text)}`),
      ]),
      message.message_id
    );
    return { handled: true, reason: 'ticket_detail', command, replyMessageId: r.ok ? r.messageId : undefined };
  }

  // ----------------------------------------------------------
  // 12. LEGACY TIMELINE (/legacy, /timeline, /milestonecard)
  // ----------------------------------------------------------
  if (command === 'legacy' || command === 'timeline' || command === 'milestonecard') {
    const grp = await getGroupSnapshotByChatId(chatKey);
    const timeline: Array<{ date: string; label: string; detail: string }> = [];
    if (grp) {
      timeline.push({ date: grp.createdAt.toISOString().slice(0, 10), label: 'Group Registered', detail: `${grp.title} (${grp.memberCount} members)` });
      const snaps = await db.select().from(rankingSnapshots).where(eq(rankingSnapshots.groupId, grp.id)).orderBy(desc(rankingSnapshots.capturedAt)).limit(3);
      for (const s of snaps) {
        timeline.push({ date: s.capturedAt.toISOString().slice(0, 10), label: `Rank #${s.rank} (${s.periodType})`, detail: `Score ${s.totalScore}` });
      }
    }
    const evs = await db.select().from(tgGroupEvents).where(eq(tgGroupEvents.chatId, chatKey)).orderBy(desc(tgGroupEvents.createdAt)).limit(3);
    for (const e of evs) {
      timeline.push({ date: e.createdAt.toISOString().slice(0, 10), label: `Event: ${e.title}`, detail: e.status });
    }
    const mods = await db.select().from(moderationLogs).where(eq(moderationLogs.telegramChatId, chatKey)).orderBy(desc(moderationLogs.createdAt)).limit(2);
    for (const m of mods) {
      timeline.push({ date: m.createdAt.toISOString().slice(0, 10), label: `Moderation: ${m.action}`, detail: m.targetName || 'Group action' });
    }
    timeline.sort((a, b) => (a.date > b.date ? -1 : 1));

    if (command === 'milestonecard') {
      const prefs = await getUserPreferencesRecord(uid);
      const png = await renderStructuredPhotoCardPng({
        theme: prefs.theme,
        badge: 'LEGACY MILESTONES',
        title: grp?.title || message.chat.title || 'Community Timeline',
        subtitle: `Verified Historical Milestones · All-Time Score: ${grp?.allTimeScore ?? '0'}`,
        metrics: [
          { label: 'Events Logged', value: String(grp?.totalVerifiedEvents ?? 0) },
          { label: 'Joins', value: String(grp?.totalVerifiedJoins ?? 0) },
          { label: 'Timeline Items', value: String(timeline.length) },
        ],
        rows:
          timeline.length > 0
            ? timeline.slice(0, 6).map((t, i) => ({ left: `${t.date} — ${t.label}`, right: t.detail, highlight: i === 0 }))
            : [{ left: 'No verified milestones recorded yet', right: 'LIVE' }],
      });
      const fallbackHtml = formatKawaiiCard('Legacy Milestone Card', timeline.slice(0, 8).map((t) => `• <code>${t.date}</code> <b>${escapeHtml(t.label)}</b> — ${escapeHtml(t.detail)}`));
      const delivered = await sendVerifiedPhotoCard({
        chatId,
        photoBuffer: png,
        filename: `milestone_${chatKey}.png`,
        caption: `🏛️ <b>${escapeHtml(grp?.title || 'Community')} Legacy Milestones</b>`,
        fallbackHtml,
        replyToMessageId: message.message_id,
      });
      return { handled: true, reason: `milestone_${delivered.via}`, command, replyMessageId: delivered.messageId };
    }

    const r = await replyHtml(
      chatId,
      formatKawaiiCard('Legacy Timeline', [
        ...timeline.slice(0, 10).map((t) => `🕰️ <code>${t.date}</code> — <b>${escapeHtml(t.label)}</b> (${escapeHtml(t.detail)})`),
        timeline.length === 0 && '<i>No historical group milestones found yet.</i>',
      ]),
      message.message_id
    );
    return { handled: true, reason: 'legacy_timeline_ok', command, replyMessageId: r.ok ? r.messageId : undefined };
  }

  // ----------------------------------------------------------
  // 13. TRIVIA BATTLES (/triviabattle, /battlejoin)
  // ----------------------------------------------------------
  if (command === 'triviabattle' || command === 'battlejoin') {
    const tbKey = `exp_trivia_battle:${chatKey}`;
    const sub = (args[0] || '').toLowerCase();

    if (command === 'battlejoin') {
      const res = await updateExpJsonTransactional<TriviaBattleState | null, { ok: boolean; count: number; round?: number; q?: RoomQuestion }>(
        tbKey,
        null,
        (cur) => {
          if (!cur || cur.status === 'ended') return { result: { ok: false, count: 0 }, commit: false };
          if (!cur.players[uid]) cur.players[uid] = { name: uName, score: 0 };
          cur.updatedAt = new Date().toISOString();
          return { next: cur, result: { ok: true, count: Object.keys(cur.players).length, round: cur.round, q: cur.questions[cur.round] }, commit: true };
        }
      );
      if (!res.ok) {
        const r = await replyHtml(chatId, formatKawaiiCard('Trivia Battle', ['No open Trivia Battle in this chat. Start one with <code>/triviabattle start</code>.']), message.message_id);
        return { handled: true, reason: 'battlejoin_none', command, replyMessageId: r.ok ? r.messageId : undefined };
      }
      const r = await replyHtml(chatId, formatKawaiiCard('Joined Trivia Battle', [`⚔️ <b>${escapeHtml(uName)}</b> entered the arena! Total challengers: <b>${res.count}</b>.`]), message.message_id);
      return { handled: true, reason: 'battlejoin_ok', command, replyMessageId: r.ok ? r.messageId : undefined };
    }

    if (sub === 'end' || sub === 'finish') {
      const settled = await updateExpJsonTransactional<TriviaBattleState | null, { battle: TriviaBattleState | null; winnerId?: string; winnerName?: string }>(
        tbKey,
        null,
        (cur) => {
          if (!cur || cur.status === 'ended') return { result: { battle: cur }, commit: false };
          cur.status = 'ended';
          const already = cur.rewarded;
          cur.rewarded = true;
          cur.updatedAt = new Date().toISOString();
          const top = Object.entries(cur.players).sort((a, b) => b[1].score - a[1].score)[0];
          return {
            next: cur,
            result: { battle: cur, winnerId: !already && top && top[1].score > 0 ? top[0] : undefined, winnerName: top?.[1].name },
            commit: true,
          };
        }
      );
      if (!settled.battle) {
        const r = await replyHtml(chatId, formatKawaiiCard('Trivia Battle', ['No Trivia Battle found to finish.']), message.message_id);
        return { handled: true, reason: 'triviabattle_empty', command, replyMessageId: r.ok ? r.messageId : undefined };
      }
      if (settled.winnerId) {
        await awardUserCoinsAndXp({
          user: { id: settled.winnerId, first_name: settled.winnerName },
          coinsDelta: 180,
          xpDelta: 80,
          txType: 'trivia_battle_win',
          description: `Trivia Battle #${settled.battle.battleId} champion`,
          txKey: `tb_win_${settled.battle.battleId}_${settled.winnerId}`,
        }).catch(() => {});
      }
      const sorted = Object.entries(settled.battle.players).sort((a, b) => b[1].score - a[1].score);
      const prefs = await getUserPreferencesRecord(uid);
      const png = await renderStructuredPhotoCardPng({
        theme: prefs.theme,
        badge: 'TRIVIA WINNERS',
        title: `Trivia Battle #${settled.battle.battleId}`,
        subtitle: `Final Standings · ${sorted.length} Challengers`,
        metrics: [
          { label: 'Champion', value: settled.winnerName || 'No Scorer' },
          { label: 'Players', value: String(sorted.length) },
          { label: 'Reward', value: '180 Coins' },
        ],
        rows:
          sorted.length > 0
            ? sorted.slice(0, 6).map(([_, p], i) => ({ left: `#${i + 1} ${p.name}`, right: `${p.score} pts`, highlight: i === 0 }))
            : [{ left: 'No points scored', right: '0 pts' }],
      });
      const fallbackHtml = formatKawaiiCard('Trivia Battle Results', sorted.slice(0, 8).map(([_, p], i) => `${i + 1}. <b>${escapeHtml(p.name)}</b> — ${p.score} pts`));
      const delivered = await sendVerifiedPhotoCard({
        chatId,
        photoBuffer: png,
        filename: `trivia_${settled.battle.battleId}.png`,
        caption: `⚔️ <b>Trivia Battle #${settled.battle.battleId} Complete!</b>`,
        fallbackHtml,
        replyToMessageId: message.message_id,
      });
      return { handled: true, reason: `triviabattle_end_${delivered.via}`, command, replyMessageId: delivered.messageId };
    }

    // Start new Trivia Battle
    const battleId = await nextExpSeqId('seq:exp_trivia', 3001);
    const picked = [...ROOM_QUESTION_BANK].slice(2, 6);
    const battle: TriviaBattleState = {
      battleId,
      chatId: chatKey,
      hostId: uid,
      status: 'active',
      round: 0,
      questions: picked,
      players: { [uid]: { name: uName, score: 0 } },
      answeredByRound: {},
      rewarded: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    await setExpJson(tbKey, battle);
    const q0 = picked[0];
    const r = await replyHtml(
      chatId,
      formatKawaiiCard(`Trivia Battle #${battleId}`, [
        `<b>Host:</b> ${escapeHtml(uName)} · <b>Round 1/${picked.length}</b>`,
        'Join via <code>/battlejoin</code> or answer directly below:',
        '',
        `⚔️ <b>${escapeHtml(q0.q)}</b>`,
      ]),
      message.message_id,
      {
        inline_keyboard: [
          ...q0.options.map((opt, idx) => [{ text: `${String.fromCharCode(65 + idx)}. ${opt}`, callback_data: `xl4:tb:ans:0:${idx}` }]),
          [{ text: '⏭ Next Round', callback_data: 'xl4:tb:next:0' }, { text: '🏆 Finish & Reward', callback_data: 'xl4:tb:end:0' }],
        ],
      }
    );
    return { handled: true, reason: 'triviabattle_started', command, replyMessageId: r.ok ? r.messageId : undefined };
  }

  // ----------------------------------------------------------
  // 14. DATA EXPORT CENTER (/exportdata, /myexport)
  // ----------------------------------------------------------
  if (command === 'exportdata' || command === 'myexport') {
    const scope = (args[0] || '').toLowerCase();
    if (scope === 'group' && isGroup) {
      const okAdmin = await verifyGroupAdminAccess({ chatId, userId: from.id, username: from.username, senderChatId: message.sender_chat?.id });
      if (!okAdmin) {
        const r = await replyHtml(chatId, formatKawaiiCard('Data Export Privacy Gate', ['Only verified group administrators can export group-wide analytics.'], 'DENIED'), message.message_id);
        return { handled: true, failed: true, reason: 'export_group_denied', command, replyMessageId: r.ok ? r.messageId : undefined };
      }
      const grp = await getGroupSnapshotByChatId(chatKey);
      const top = grp ? await db.select().from(groupUserStats).where(eq(groupUserStats.groupId, grp.id)).orderBy(desc(groupUserStats.rankingPoints)).limit(50) : [];
      const payload = JSON.stringify({ exportedAt: new Date().toISOString(), scope: 'group', group: grp, topMembers: top }, null, 2);
      const doc = await sendTelegramDocumentBuffer({
        chatId,
        filename: `krish_group_export_${chatKey}.json`,
        mimeType: 'application/json',
        content: payload,
        caption: '📦 Verified Group Analytics Export (authorized admin request)',
        replyToMessageId: message.message_id,
      });
      await recordExpansionAudit({ actorTelegramId: uid, action: 'data_export_group', targetType: 'group', targetId: chatKey });
      return { handled: true, reason: doc.ok ? 'export_group_ok' : 'export_group_fail', command, replyMessageId: doc.ok ? doc.messageId : undefined };
    }

    const snap = await getUserProfileSnapshot(uid);
    const prefs = await getUserPreferencesRecord(uid);
    const pet = await getExpJson<VirtualPetRecord>(`exp_vpet:${uid}`);
    const drafts = await getExpJson<CreatorDraft[]>(`exp_creator_drafts:${uid}`);
    const sanitized = {
      exportedAt: new Date().toISOString(),
      scope: 'personal_member_only',
      telegramUserId: uid,
      profile: snap.profile
        ? {
            firstName: snap.profile.firstName,
            username: snap.profile.username,
            level: snap.profile.level,
            xp: snap.profile.xp,
            coins: snap.profile.coins,
            repPoints: snap.profile.repPoints,
            streakDays: snap.profile.streakDays,
            badges: snap.profile.badgesJson,
          }
        : null,
      activityCount: snap.activityCount,
      groupCount: snap.groupCount,
      preferences: prefs,
      pet,
      creatorDraftsCount: drafts?.length ?? 0,
    };
    const doc = await sendTelegramDocumentBuffer({
      chatId,
      filename: `krish_my_export_${uid}.json`,
      mimeType: 'application/json',
      content: JSON.stringify(sanitized, null, 2),
      caption: '🔐 Your Personal Sanitized Data Export (zero private tokens or other users exposed)',
      replyToMessageId: message.message_id,
    });
    await recordExpansionAudit({ actorTelegramId: uid, action: 'data_export_personal', targetType: 'user', targetId: uid });
    return { handled: true, reason: doc.ok ? 'export_personal_ok' : 'export_personal_fail', command, replyMessageId: doc.ok ? doc.messageId : undefined };
  }

  // ----------------------------------------------------------
  // 15. SMART NOTIFICATION HUB (/smartnotify, /notifyprefs, /notifydigest)
  // ----------------------------------------------------------
  if (command === 'smartnotify' || command === 'notifyprefs' || command === 'notifydigest') {
    const prefs = await getUserPreferencesRecord(uid);
    if (command === 'notifyprefs' && args.length >= 2) {
      const k = args[0].toLowerCase();
      const v = args[1].toLowerCase();
      const boolVal = v === 'on' || v === 'true' || v === '1';
      if (k === 'rank') prefs.notifyRankAlerts = boolVal;
      else if (k === 'quest') prefs.notifyQuestAlerts = boolVal;
      else if (k === 'event') prefs.notifyEventAlerts = boolVal;
      else if (k === 'hour') {
        const hr = Number(v);
        if (Number.isInteger(hr) && hr >= 0 && hr <= 23) prefs.digestHourUtc = hr;
      }
      await saveUserPreferencesRecord(prefs);
    }

    if (command === 'notifydigest') {
      const rl = checkExpansionRateLimit('notify_digest', uid, 2, 15 * 60_000);
      if (!rl.allowed) {
        const r = await replyHtml(
          chatId,
          formatKawaiiCard('Smart Notification Hub — Rate Limited', [
            `Notification digest is rate-limited to protect against spam. Try again in <b>${rl.retryAfterSec}s</b>.`,
          ], 'RATE LIMIT'),
          message.message_id
        );
        return { handled: true, reason: 'notifydigest_ratelimit', command, replyMessageId: r.ok ? r.messageId : undefined };
      }
      prefs.lastNotifySentAt = new Date().toISOString();
      await saveUserPreferencesRecord(prefs);

      const snap = await getUserProfileSnapshot(uid);
      const png = await renderStructuredPhotoCardPng({
        theme: prefs.theme,
        badge: 'NOTIFICATION DIGEST',
        title: `Smart Alerts — ${uName}`,
        subtitle: `Digest Hour: ${String(prefs.digestHourUtc).padStart(2, '0')}:00 UTC · Rate-Limit Protected`,
        metrics: [
          { label: 'Rank Alerts', value: prefs.notifyRankAlerts ? 'ON' : 'OFF' },
          { label: 'Quest Alerts', value: prefs.notifyQuestAlerts ? 'ON' : 'OFF' },
          { label: 'Event Alerts', value: prefs.notifyEventAlerts ? 'ON' : 'OFF' },
        ],
        rows: [
          { left: 'Your Level & XP', right: `Lv.${snap.profile?.level ?? 1} · ${snap.profile?.xp ?? 0} XP`, highlight: true },
          { left: 'Verified Events Logged', right: String(snap.activityCount) },
          { left: 'Joined Groups Tracked', right: String(snap.groupCount) },
        ],
      });
      const fallbackHtml = formatKawaiiCard('Smart Notification Digest', [
        `<b>Rank Alerts:</b> ${prefs.notifyRankAlerts ? 'ON' : 'OFF'} · <b>Quests:</b> ${prefs.notifyQuestAlerts ? 'ON' : 'OFF'} · <b>Events:</b> ${prefs.notifyEventAlerts ? 'ON' : 'OFF'}`,
        `<b>Digest Schedule:</b> ${String(prefs.digestHourUtc).padStart(2, '0')}:00 UTC`,
        `<b>Snapshot:</b> Lv.${snap.profile?.level ?? 1} · ${snap.activityCount} events · ${snap.groupCount} groups`,
      ]);
      const delivered = await sendVerifiedPhotoCard({
        chatId,
        photoBuffer: png,
        filename: `notify_${uid}.png`,
        caption: `🔔 <b>Smart Notification Summary</b> for ${escapeHtml(uName)}`,
        fallbackHtml,
        replyToMessageId: message.message_id,
      });
      return { handled: true, reason: `notifydigest_${delivered.via}`, command, replyMessageId: delivered.messageId };
    }

    const r = await replyHtml(
      chatId,
      formatKawaiiCard('Smart Notification Hub', [
        `<b>Rank Alerts:</b> ${prefs.notifyRankAlerts ? '✅ ON' : '❌ OFF'}`,
        `<b>Quest Alerts:</b> ${prefs.notifyQuestAlerts ? '✅ ON' : '❌ OFF'}`,
        `<b>Event Alerts:</b> ${prefs.notifyEventAlerts ? '✅ ON' : '❌ OFF'}`,
        `<b>Daily Digest Hour (UTC):</b> ${String(prefs.digestHourUtc).padStart(2, '0')}:00`,
        '',
        '<b>Configure:</b> <code>/notifyprefs rank on|off</code> · <code>/notifyprefs quest on|off</code> · <code>/notifyprefs hour 14</code>',
        '<b>Send Summary Card:</b> <code>/notifydigest</code>',
      ]),
      message.message_id
    );
    return { handled: true, reason: 'notifyprefs_ok', command, replyMessageId: r.ok ? r.messageId : undefined };
  }

  return { handled: false, reason: 'not_level4_command', command };
}

// ============================================================
// Inline Callback Handler (`xl4:*`)
// ============================================================

export async function handleLevel4CallbackQuery(
  callback: TelegramCallbackQuery
): Promise<{ handled: boolean; failed?: boolean; reason: string }> {
  const data = callback.data || '';
  const chatId = callback.message?.chat.id;
  if (!chatId) {
    await answerTelegramCallbackQuery(callback.id, 'Chat context unavailable.', true).catch(() => {});
    return { handled: true, reason: 'xl4_no_chat' };
  }
  const chatKey = String(chatId);
  const uid = String(callback.from.id);
  const uName = userDisplayName(callback.from);
  const parts = data.split(':');

  // Voice Room callbacks
  if (parts[1] === 'vc') {
    const vcKey = `exp_vc_room:${chatKey}`;
    if (parts[2] === 'join') {
      const joined = await updateExpJsonTransactional<VoiceRoomRecord | null, { ok: boolean; count: number }>(vcKey, null, (cur) => {
        if (!cur || cur.status !== 'open') return { result: { ok: false, count: 0 }, commit: false };
        if (!cur.participants.some((p) => p.userId === uid)) {
          cur.participants.push({ userId: uid, name: uName, joinedAt: new Date().toISOString() });
        }
        return { next: cur, result: { ok: true, count: cur.participants.length }, commit: true };
      });
      await answerTelegramCallbackQuery(callback.id, joined.ok ? `Joined Voice Room (${joined.count} total)` : 'Room is closed.', !joined.ok);
      return { handled: true, reason: 'xl4_vc_join' };
    }
    if (parts[2] === 'close') {
      const cur = await getExpJson<VoiceRoomRecord>(vcKey);
      if (cur) {
        cur.status = 'closed';
        cur.closedAt = new Date().toISOString();
        await setExpJson(vcKey, cur);
      }
      await answerTelegramCallbackQuery(callback.id, 'Voice Room closed.');
      return { handled: true, reason: 'xl4_vc_close' };
    }
  }

  // Live Quiz Room callbacks: xl4:qr:<action>:<qIdx>:<optIdx?>
  if (parts[1] === 'qr') {
    const action = parts[2];
    const qIdx = Number(parts[3] || 0);
    const optIdx = Number(parts[4] || 0);
    const roomKey = `exp_quiz_room:${chatKey}`;

    if (action === 'ans') {
      const outcome = await updateExpJsonTransactional<LiveQuizRoomState | null, { status: string; isCorrect?: boolean }>(
        roomKey,
        null,
        (cur) => {
          if (!cur || cur.status !== 'active') return { result: { status: 'ended' }, commit: false };
          if (cur.currentIndex !== qIdx) return { result: { status: 'stale_question' }, commit: false };
          const qKey = String(qIdx);
          if (!cur.answeredByQuestion[qKey]) cur.answeredByQuestion[qKey] = {};
          if (cur.answeredByQuestion[qKey][uid] !== undefined) {
            return { result: { status: 'duplicate' }, commit: false };
          }
          cur.answeredByQuestion[qKey][uid] = optIdx;
          const isCorrect = cur.questions[qIdx]?.correct === optIdx;
          if (!cur.scores[uid]) cur.scores[uid] = { name: uName, score: 0, correct: 0 };
          if (isCorrect) {
            cur.scores[uid].score += 10;
            cur.scores[uid].correct += 1;
          }
          cur.updatedAt = new Date().toISOString();
          return { next: cur, result: { status: 'recorded', isCorrect }, commit: true };
        }
      );
      const alert =
        outcome.status === 'duplicate'
          ? 'Already answered this question!'
          : outcome.status === 'stale_question'
          ? 'This question already moved to the next round.'
          : outcome.status === 'ended'
          ? 'Quiz room has already ended.'
          : outcome.isCorrect
          ? '✅ Correct! +10 pts recorded.'
          : '❌ Incorrect answer recorded.';
      await answerTelegramCallbackQuery(callback.id, alert, outcome.status !== 'recorded');
      return { handled: true, reason: `xl4_qr_${outcome.status}` };
    }

    if (action === 'next') {
      const room = await getExpJson<LiveQuizRoomState>(roomKey);
      if (!room || room.status !== 'active') {
        await answerTelegramCallbackQuery(callback.id, 'No active room.', true);
        return { handled: true, reason: 'xl4_qr_next_none' };
      }
      if (room.currentIndex + 1 >= room.questions.length) {
        room.status = 'ended';
        room.updatedAt = new Date().toISOString();
        await setExpJson(roomKey, room);
        await answerTelegramCallbackQuery(callback.id, 'Final question completed! Check /roomscore.');
        return { handled: true, reason: 'xl4_qr_finished' };
      }
      room.currentIndex += 1;
      room.updatedAt = new Date().toISOString();
      await setExpJson(roomKey, room);
      const qn = room.questions[room.currentIndex];
      await replyHtml(
        chatId,
        formatKawaiiCard(`Live Quiz Room #${room.roomId}`, [
          `<b>Question ${room.currentIndex + 1}/${room.questions.length}</b>`,
          `❓ <b>${escapeHtml(qn.q)}</b>`,
        ]),
        undefined,
        {
          inline_keyboard: [
            ...qn.options.map((opt, idx) => [{ text: `${String.fromCharCode(65 + idx)}. ${opt}`, callback_data: `xl4:qr:ans:${room.currentIndex}:${idx}` }]),
            [{ text: '⏭ Next Question', callback_data: `xl4:qr:next:${room.currentIndex}` }, { text: '🛑 End Room', callback_data: `xl4:qr:end:${room.currentIndex}` }],
          ],
        }
      );
      await answerTelegramCallbackQuery(callback.id, `Loaded question ${room.currentIndex + 1}`);
      return { handled: true, reason: 'xl4_qr_next' };
    }

    if (action === 'end') {
      await ensureTgUserProfile(callback.from);
      await handleLevel4Command({
        updateId: 0,
        command: 'livequiz',
        rawArgsText: 'end',
        args: ['end'],
        message: {
          message_id: callback.message?.message_id || 0,
          date: Math.floor(Date.now() / 1000),
          from: callback.from,
          chat: callback.message?.chat || { id: chatId, type: 'group' },
          text: '/livequiz end',
        },
      });
      await answerTelegramCallbackQuery(callback.id, 'Quiz room closed.');
      return { handled: true, reason: 'xl4_qr_end' };
    }
  }

  // Trivia Battle callbacks: xl4:tb:<action>:<round>:<optIdx?>
  if (parts[1] === 'tb') {
    const action = parts[2];
    const round = Number(parts[3] || 0);
    const optIdx = Number(parts[4] || 0);
    const tbKey = `exp_trivia_battle:${chatKey}`;

    if (action === 'ans') {
      const outcome = await updateExpJsonTransactional<TriviaBattleState | null, { status: string; isCorrect?: boolean }>(
        tbKey,
        null,
        (cur) => {
          if (!cur || cur.status === 'ended') return { result: { status: 'ended' }, commit: false };
          if (cur.round !== round) return { result: { status: 'stale' }, commit: false };
          const rKey = String(round);
          if (!cur.answeredByRound[rKey]) cur.answeredByRound[rKey] = {};
          if (cur.answeredByRound[rKey][uid] !== undefined) return { result: { status: 'duplicate' }, commit: false };
          cur.answeredByRound[rKey][uid] = optIdx;
          if (!cur.players[uid]) cur.players[uid] = { name: uName, score: 0 };
          const isCorrect = cur.questions[round]?.correct === optIdx;
          if (isCorrect) cur.players[uid].score += 15;
          cur.updatedAt = new Date().toISOString();
          return { next: cur, result: { status: 'recorded', isCorrect }, commit: true };
        }
      );
      await answerTelegramCallbackQuery(
        callback.id,
        outcome.status === 'duplicate'
          ? 'Already answered this round!'
          : outcome.status === 'recorded'
          ? outcome.isCorrect
            ? '⚔️ Direct Hit! +15 pts'
            : '❌ Missed!'
          : 'Round inactive.',
        outcome.status !== 'recorded'
      );
      return { handled: true, reason: `xl4_tb_${outcome.status}` };
    }

    if (action === 'next') {
      const battle = await getExpJson<TriviaBattleState>(tbKey);
      if (!battle || battle.status === 'ended') {
        await answerTelegramCallbackQuery(callback.id, 'Battle not active.', true);
        return { handled: true, reason: 'xl4_tb_next_none' };
      }
      if (battle.round + 1 >= battle.questions.length) {
        await answerTelegramCallbackQuery(callback.id, 'Final round reached! Click Finish & Reward.');
        return { handled: true, reason: 'xl4_tb_last_round' };
      }
      battle.round += 1;
      await setExpJson(tbKey, battle);
      const qn = battle.questions[battle.round];
      await replyHtml(
        chatId,
        formatKawaiiCard(`Trivia Battle #${battle.battleId}`, [
          `<b>Round ${battle.round + 1}/${battle.questions.length}</b>`,
          `⚔️ <b>${escapeHtml(qn.q)}</b>`,
        ]),
        undefined,
        {
          inline_keyboard: [
            ...qn.options.map((opt, idx) => [{ text: `${String.fromCharCode(65 + idx)}. ${opt}`, callback_data: `xl4:tb:ans:${battle.round}:${idx}` }]),
            [{ text: '⏭ Next Round', callback_data: `xl4:tb:next:${battle.round}` }, { text: '🏆 Finish & Reward', callback_data: `xl4:tb:end:${battle.round}` }],
          ],
        }
      );
      await answerTelegramCallbackQuery(callback.id, `Round ${battle.round + 1}`);
      return { handled: true, reason: 'xl4_tb_next' };
    }

    if (action === 'end') {
      await handleLevel4Command({
        updateId: 0,
        command: 'triviabattle',
        rawArgsText: 'end',
        args: ['end'],
        message: {
          message_id: callback.message?.message_id || 0,
          date: Math.floor(Date.now() / 1000),
          from: callback.from,
          chat: callback.message?.chat || { id: chatId, type: 'group' },
          text: '/triviabattle end',
        },
      });
      await answerTelegramCallbackQuery(callback.id, 'Battle finished.');
      return { handled: true, reason: 'xl4_tb_end' };
    }
  }

  await answerTelegramCallbackQuery(callback.id, 'Action processed.');
  return { handled: true, reason: 'xl4_noop' };
}
