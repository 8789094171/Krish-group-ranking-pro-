/**
 * KRISH GROUP RANKING PRO — Advanced Quiz Creator, Runner, Batch, Paid Access,
 * Word Filters, Revision, Scheduling & Inline Quiz Engine.
 * 100% Real PostgreSQL-backed persistence + Telegram Native Quiz Polls + Interactive Kawaii Cards.
 */

import crypto from 'crypto';
import { and, desc, eq, ilike, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { groups, systemSettings, tgScheduledTasks, tgUserProfiles } from '../db/schema.ts';
import { getActiveBotContext } from './bot-context.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import { awardUserCoinsAndXp } from './bot-ultimate-economy.ts';
import { isAuthorizedTelegramAdmin } from './broadcast.ts';
import type { BroadcastCommandMessage, TelegramCallbackQuery } from './broadcast-commands.ts';
import { checkMemberPaidAccess } from './paid-membership.ts';
import {
  deleteUserQuizApiKey,
  extractTextFromPdfOrTextBuffer,
  generateAiQuizQuestions,
  generateQuizPdfBuffer,
  generateQuizResultHtmlReport,
  generateQuizResultPdfBuffer,
  getUserQuizApiKeysMeta,
  setUserQuizApiKey,
  translateQuizQuestionsLive,
  type PdfHighlightColor,
  type QuizAttemptParticipant,
  type QuizAttemptRecord,
  type QuizBrandingConfig,
  type QuizProvider,
  type QuizQuestion,
  type QuizRecord,
} from './quiz-pdf-and-ai.ts';
import {
  answerTelegramInlineQuery,
  answerTelegramCallbackQuery,
  deleteTelegramMessage,
  downloadTelegramFileBuffer,
  editTelegramMessageText,
  getVerifiedBotInfo,
  isTelegramChatAdministrator,
  sendTelegramDocument,
  sendTelegramMessage,
  sendTelegramPoll,
  stopTelegramPoll,
} from './telegram.ts';
import type { TelegramInlineQueryPayload } from './whisper-system.ts';

export const QUIZ_SYSTEM_ONLY_COMMANDS = new Set<string>([
  'done',
  'edit',
  'stopedit',
  'remall',
  'myquizzes',
  'leaders',
  'aspirants',
  'add',
  'rem',
  'testseries',
  'tsr',
  'mocktest',
  'setlogo',
  'setwatermark',
  'mybranding',
  'dellogo',
  'delwatermark',
  'clearbranding',
  'setkey',
  'mykeys',
  'delkey',
  'mywords',
  'clearlist',
  'batch',
  'createbatch',
  'searchbatch',
  'slow',
  'fast',
  'normal',
  'html',
  'pdf',
  'trans',
  'hard',
  'revision',
  'viewschedule',
  'cancelschedule',
  'pollquiz',
  'pollstop',
  'mix',
  'pdfquiz',
]);

export const QUIZ_SMART_ROUTED_COMMANDS = new Set<string>([
  'create',
  'cancel',
  'del',
  'info',
  'search',
  'quiz',
  'leaderboard',
  'setpromo',
  'remove',
  'pause',
  'resume',
  'stop',
  'start',
  'aiquiz',
  'schedule',
]);

export const ALL_QUIZ_COMMAND_NAMES = new Set<string>([
  ...QUIZ_SYSTEM_ONLY_COMMANDS,
  ...QUIZ_SMART_ROUTED_COMMANDS,
]);

const QUIZ_KEY_PREFIX = 'krish_quiz:';
const QUIZ_SEQ_KEY = 'krish_quiz_seq';
const QUIZ_DRAFT_PREFIX = 'krish_quiz_draft:';
const QUIZ_SESSION_PREFIX = 'krish_quiz_session:';
const QUIZ_ATTEMPT_PREFIX = 'krish_quiz_attempt:';
const QUIZ_BRAND_PREFIX = 'krish_quiz_brand:';
const QUIZ_WORDS_PREFIX = 'krish_quiz_words:';
const QUIZ_BATCH_PREFIX = 'krish_quiz_batch:';
const QUIZ_MISTAKE_PREFIX = 'krish_quiz_mistakes:';

export interface QuizDraftSession {
  mode: 'create' | 'edit';
  quizId?: string;
  userId: string;
  chatId: string;
  title: string;
  description: string;
  category: string;
  language: 'en' | 'hi' | 'bilingual';
  timerSeconds: number;
  negativeMark: number;
  isPublic: boolean;
  isPaid: boolean;
  priceCoins: number;
  questions: QuizQuestion[];
  updatedAt: string;
}

export interface QuizRunnerSession {
  sessionId: string;
  quizId: string;
  quizTitle: string;
  chatId: string;
  chatTitle: string;
  startedByTelegramId: string;
  startedByName: string;
  mode: 'timed' | 'untimed_poll';
  status: 'running' | 'paused' | 'stopped' | 'completed';
  currentIndex: number;
  timerSeconds: number;
  negativeMark: number;
  useInlineButtons: boolean;
  questions: QuizQuestion[];
  activePollIds: Record<string, number>; // pollId -> qIdx
  activeMessageIds: number[];
  participants: Record<string, QuizAttemptParticipant>;
  startedAt: string;
  updatedAt: string;
}

export interface QuizBatchRecord {
  id: string;
  title: string;
  description: string;
  creatorTelegramId: string;
  creatorName: string;
  quizIds: string[];
  isPublic: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface UserMistakeRecord {
  quizId: string;
  quizTitle: string;
  question: QuizQuestion;
  wrongCount: number;
  lastWrongAt: string;
}

// Active timer handles per chatId
const activeQuizTimers = new Map<string, NodeJS.Timeout>();
// Quick lookup pollId -> chatId so poll_answer updates resolve in O(1), with DB fallback
const pollIdToChatMap = new Map<string, string>();
// Remember last finished attemptId per chatId for /html and /pdf shortcuts
const lastAttemptIdByChat = new Map<string, string>();

export function clearQuizRuntimeCaches(): void {
  for (const timer of activeQuizTimers.values()) {
    clearTimeout(timer);
  }
  activeQuizTimers.clear();
  pollIdToChatMap.clear();
  lastAttemptIdByChat.clear();
}

function formatQuizBox(
  title: string,
  lines: Array<string | false | null | undefined>,
  badge?: string
): string {
  const clean = lines.filter((l): l is string => typeof l === 'string' && l.trim().length > 0);
  return [
    `╭━━〔 ୨୧ <b>${escapeHtml(title)}</b> ୨୧ 〕━━╮`,
    badge ? `✧ <b>Status:</b> ${badge}` : '',
    ...clean,
    `╰━━〔 ꒰ঌ KRISH QUIZ ENGINE ໒꒱ 〕━━╯`,
  ]
    .filter(Boolean)
    .join('\n');
}

// ============================================================
// POSTGRESQL JSONB STORE HELPERS
// ============================================================

async function getSettingJson<T>(key: string): Promise<T | null> {
  const [row] = await db
    .select()
    .from(systemSettings)
    .where(eq(systemSettings.settingKey, key))
    .limit(1);
  return row?.settingValue ? (row.settingValue as unknown as T) : null;
}

async function setSettingJson(key: string, value: unknown): Promise<void> {
  await db
    .insert(systemSettings)
    .values({
      settingKey: key,
      settingValue: value as Record<string, unknown>,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: systemSettings.settingKey,
      set: {
        settingValue: value as Record<string, unknown>,
        updatedAt: new Date(),
      },
    });
}

async function deleteSettingKey(key: string): Promise<boolean> {
  const deleted = await db
    .delete(systemSettings)
    .where(eq(systemSettings.settingKey, key))
    .returning({ key: systemSettings.settingKey });
  return deleted.length > 0;
}

async function listSettingsByPrefix<T>(prefix: string, limit = 200): Promise<Array<{ key: string; value: T; updatedAt: Date }>> {
  const rows = await db
    .select()
    .from(systemSettings)
    .where(ilike(systemSettings.settingKey, `${prefix}%`))
    .orderBy(desc(systemSettings.updatedAt))
    .limit(limit);
  return rows.map((r) => ({
    key: r.settingKey,
    value: r.settingValue as unknown as T,
    updatedAt: r.updatedAt,
  }));
}

async function allocateNextQuizId(): Promise<string> {
  // Atomic counter in system_settings using raw UPDATE/INSERT pattern
  const existing = await getSettingJson<{ nextId: number }>(QUIZ_SEQ_KEY);
  if (!existing) {
    await db
      .insert(systemSettings)
      .values({
        settingKey: QUIZ_SEQ_KEY,
        settingValue: { nextId: 101 } as unknown as Record<string, unknown>,
        updatedAt: new Date(),
      })
      .onConflictDoNothing();
  }
  const rows = await db.execute(
    sql`UPDATE system_settings
        SET setting_value = jsonb_set(setting_value, '{nextId}', to_jsonb(COALESCE((setting_value->>'nextId')::int, 100) + 1)),
            updated_at = NOW()
        WHERE setting_key = ${QUIZ_SEQ_KEY}
        RETURNING (setting_value->>'nextId')::int AS allocated_id`
  );
  const firstRow = (rows as unknown as { rows?: Array<{ allocated_id?: number }> })?.rows?.[0];
  const allocated = firstRow?.allocated_id ?? Math.floor(1000 + Math.random() * 9000);
  return String(allocated);
}

export async function getQuizById(quizId: string): Promise<QuizRecord | null> {
  const cleanId = quizId.replace(/^qz_/i, '').trim();
  if (!cleanId) return null;
  return await getSettingJson<QuizRecord>(`${QUIZ_KEY_PREFIX}${cleanId}`);
}

export async function saveQuizRecord(quiz: QuizRecord): Promise<void> {
  await setSettingJson(`${QUIZ_KEY_PREFIX}${quiz.id}`, quiz);
}

export async function deleteQuizById(quizId: string): Promise<boolean> {
  return await deleteSettingKey(`${QUIZ_KEY_PREFIX}${quizId.trim()}`);
}

export async function getUserDraftSession(
  userId: string | number,
  chatId: string | number
): Promise<QuizDraftSession | null> {
  return await getSettingJson<QuizDraftSession>(
    `${QUIZ_DRAFT_PREFIX}${String(userId)}:${String(chatId)}`
  );
}

export async function saveUserDraftSession(draft: QuizDraftSession): Promise<void> {
  await setSettingJson(`${QUIZ_DRAFT_PREFIX}${draft.userId}:${draft.chatId}`, draft);
}

export async function deleteUserDraftSession(
  userId: string | number,
  chatId: string | number
): Promise<void> {
  await deleteSettingKey(`${QUIZ_DRAFT_PREFIX}${String(userId)}:${String(chatId)}`);
}

export async function getActiveQuizRunnerSession(
  chatId: string | number
): Promise<QuizRunnerSession | null> {
  const session = await getSettingJson<QuizRunnerSession>(`${QUIZ_SESSION_PREFIX}${String(chatId)}`);
  if (!session) return null;
  if (session.status === 'running' || session.status === 'paused') return session;
  return null;
}

export async function getAnyQuizRunnerSession(
  chatId: string | number
): Promise<QuizRunnerSession | null> {
  return await getSettingJson<QuizRunnerSession>(`${QUIZ_SESSION_PREFIX}${String(chatId)}`);
}

export async function saveQuizRunnerSession(session: QuizRunnerSession): Promise<void> {
  await setSettingJson(`${QUIZ_SESSION_PREFIX}${session.chatId}`, session);
  for (const pollId of Object.keys(session.activePollIds || {})) {
    pollIdToChatMap.set(pollId, session.chatId);
  }
}

export async function getUserWordFilterList(userId: string | number): Promise<string[]> {
  const data = await getSettingJson<{ words?: string[] }>(`${QUIZ_WORDS_PREFIX}${String(userId)}`);
  return Array.isArray(data?.words) ? data.words : [];
}

export async function setUserWordFilterList(userId: string | number, words: string[]): Promise<void> {
  const clean = Array.from(
    new Set(
      words
        .map((w) => w.trim().toLowerCase())
        .filter((w) => w.length >= 1 && w.length <= 60)
    )
  ).slice(0, 150);
  await setSettingJson(`${QUIZ_WORDS_PREFIX}${String(userId)}`, {
    words: clean,
    updatedAt: new Date().toISOString(),
  });
}

function applyUserWordFiltersToText(text: string, words: string[]): string {
  if (!text || words.length === 0) return text;
  let result = text;
  for (const word of words) {
    const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`\\b${escaped}\\b`, 'gi');
    result = result.replace(regex, '');
  }
  return result.replace(/\s{2,}/g, ' ').trim();
}

function applyWordFiltersToQuestions(
  questions: QuizQuestion[],
  words: string[]
): QuizQuestion[] {
  if (words.length === 0) return questions;
  return questions.map((q) => ({
    ...q,
    question: applyUserWordFiltersToText(q.question, words) || q.question,
    options: q.options.map((o) => applyUserWordFiltersToText(o, words) || o),
    explanation: q.explanation ? applyUserWordFiltersToText(q.explanation, words) : undefined,
  }));
}

export async function getUserQuizBranding(userId: string | number): Promise<QuizBrandingConfig> {
  const existing = await getSettingJson<QuizBrandingConfig>(`${QUIZ_BRAND_PREFIX}${String(userId)}`);
  return (
    existing || {
      userId: String(userId),
      updatedAt: new Date().toISOString(),
    }
  );
}

export async function saveUserQuizBranding(cfg: QuizBrandingConfig): Promise<void> {
  await setSettingJson(`${QUIZ_BRAND_PREFIX}${cfg.userId}`, {
    ...cfg,
    updatedAt: new Date().toISOString(),
  });
}

// ============================================================
// PERMISSIONS & ACCESS CONTROL
// ============================================================

async function verifyQuizManagePermission(params: {
  quiz: QuizRecord;
  userId?: number;
  username?: string;
}): Promise<boolean> {
  if (!params.userId) return false;
  if (String(params.userId) === params.quiz.creatorTelegramId) return true;
  const plat = await isAuthorizedTelegramAdmin(params.userId, params.username);
  return plat.authorized;
}

async function verifyGroupAdminForQuizSchedule(params: {
  chatId: string | number;
  userId?: number;
  username?: string;
  senderChatId?: number | string;
}): Promise<boolean> {
  if (!params.userId) return false;
  if (
    params.userId === 1087968824 &&
    params.senderChatId !== undefined &&
    String(params.senderChatId) === String(params.chatId)
  ) {
    return true;
  }
  const plat = await isAuthorizedTelegramAdmin(params.userId, params.username);
  if (plat.authorized) return true;
  const tg = await isTelegramChatAdministrator(params.chatId, params.userId);
  return tg.isAdmin;
}

async function checkPaidQuizAccessForChat(params: {
  quiz: QuizRecord;
  chatId: string | number;
  userId?: number;
  username?: string;
}): Promise<{ allowed: boolean; reason?: string }> {
  if (!params.quiz.isPaid) return { allowed: true };
  const chatIdStr = String(params.chatId);
  if (params.userId && String(params.userId) === params.quiz.creatorTelegramId) {
    return { allowed: true };
  }
  const plat = await isAuthorizedTelegramAdmin(params.userId, params.username);
  if (plat.authorized) return { allowed: true };
  if (params.quiz.allowedGroupIds.includes(chatIdStr)) return { allowed: true };

  // Also check if caller holds an active global Premium/VIP subscription
  if (params.userId) {
    const paid = await checkMemberPaidAccess({
      userId: params.userId,
      username: params.username,
      command: 'quiz',
      chatId: params.chatId,
    });
    if (paid.allowed && !paid.expired) {
      // Wait: paid.allowed is true when memberPaidMode=false OR active VIP; check unlocked userIds
      const unlockedList = (params.quiz as unknown as { unlockedUserIds?: string[] }).unlockedUserIds || [];
      if (unlockedList.includes(String(params.userId))) {
        return { allowed: true };
      }
    }
  }

  return {
    allowed: false,
    reason: 'This quiz requires group authorization (/add) or coin/VIP unlock.',
  };
}

// ============================================================
// QUESTION PARSER (BULK + SINGLE LINE + ✅ CORRECT ANSWER)
// ============================================================

export function parseQuestionsFromTextBlock(rawInput: string): QuizQuestion[] {
  const normalized = rawInput.replace(/\r/g, '').trim();
  if (!normalized) return [];

  // Split into question blocks either by blank lines or Q1./1. lines
  const lines = normalized.split('\n').map((l) => l.trim()).filter(Boolean);
  const blocks: string[][] = [];
  let cur: string[] = [];

  const isQuestionHeader = (line: string) =>
    /^(?:Q\s*\d*[\).:\-]\s*|\d+[\).]\s+)/i.test(line);

  for (const line of lines) {
    if (isQuestionHeader(line) && cur.length >= 3) {
      blocks.push(cur);
      cur = [line];
    } else {
      cur.push(line);
    }
  }
  if (cur.length > 0) blocks.push(cur);

  // If user pasted blocks separated by double newlines inside rawInput, prefer paragraph split if blocks.length===1
  const rawParagraphs = normalized.split(/\n{2,}/).map((p) =>
    p.split('\n').map((l) => l.trim()).filter(Boolean)
  );
  const finalBlocks = rawParagraphs.length > 1 ? rawParagraphs : blocks;

  const parsed: QuizQuestion[] = [];
  for (const blk of finalBlocks) {
    if (blk.length < 3) continue;
    let qLine = blk[0].replace(/^(?:Q\s*\d*[\).:\-]\s*|\d+[\).]\s+)/i, '').trim();
    const opts: string[] = [];
    let correctIdx = -1;
    let explanation: string | undefined;

    for (let i = 1; i < blk.length; i++) {
      let line = blk[i];
      if (/^(?:exp(?:lanation)?|note|sol(?:ution)?)\s*[:\-]/i.test(line)) {
        explanation = line.replace(/^(?:exp(?:lanation)?|note|sol(?:ution)?)\s*[:\-]\s*/i, '').trim();
        continue;
      }
      if (/^(?:ans(?:wer)?|correct)\s*[:\-]\s*([A-D1-4])/i.test(line)) {
        const m = line.match(/^(?:ans(?:wer)?|correct)\s*[:\-]\s*([A-D1-4])/i);
        if (m) {
          const tok = m[1].toUpperCase();
          correctIdx = ['A', 'B', 'C', 'D'].includes(tok)
            ? ['A', 'B', 'C', 'D'].indexOf(tok)
            : Math.max(0, Math.min(3, parseInt(tok, 10) - 1));
        }
        continue;
      }

      const hasCheck = line.includes('✅') || /\(correct\)/i.test(line) || /\[✓\]/.test(line);
      line = line
        .replace(/✅|\[✓\]|\(correct\)/gi, '')
        .replace(/^[A-Da-d1-4][\).:\-]\s*/, '')
        .trim();
      if (!line) continue;
      if (hasCheck) {
        correctIdx = opts.length;
      }
      if (opts.length < 4) {
        opts.push(line.slice(0, 100));
      }
    }

    if (qLine && opts.length >= 2) {
      if (correctIdx < 0 || correctIdx >= opts.length) {
        correctIdx = 0; // Require explicit ✅ normally — only fallback if ans line absent when valid? Wait: let's track explicit flag!
      }
      // Re-check strict ✅ / Ans: rule:
      const explicitlyMarked =
        blk.slice(1).some((l) => l.includes('✅') || /\[✓\]|\(correct\)/i.test(l) || /^(?:ans(?:wer)?|correct)\s*[:\-]/i.test(l));
      if (!explicitlyMarked) continue;
      parsed.push({
        question: qLine.slice(0, 290),
        options: opts,
        correctIndex: correctIdx,
        explanation: explanation ? explanation.slice(0, 190) : undefined,
      });
    }
  }

  return parsed;
}

// ============================================================
// INCOMING DRAFT / EDIT TEXT INTERCEPTOR
// ============================================================

export async function handleIncomingQuizCreatorMessage(
  msg: NonNullable<BroadcastCommandMessage & { chat: { id: number; type: string; title?: string } }>
): Promise<{ handled: boolean; reason: string; replyMessageId?: number }> {
  const userId = msg.from?.id;
  if (!userId) return { handled: false, reason: 'no_user' };
  const text = (msg.text || msg.caption || '').trim();
  if (!text || text.startsWith('/')) return { handled: false, reason: 'empty_or_command' };

  const draft = await getUserDraftSession(userId, msg.chat.id);
  if (!draft) return { handled: false, reason: 'no_active_draft' };

  const parsedQuestions = parseQuestionsFromTextBlock(text);
  if (parsedQuestions.length === 0) {
    const sent = await sendTelegramMessage({
      chatId: msg.chat.id,
      parseMode: 'HTML',
      replyToMessageId: msg.message_id,
      text: formatQuizBox(
        'QUESTION FORMAT GUIDE',
        [
          `⚠️ Could not detect a question with a marked <code>✅</code> correct option.`,
          '',
          `<b>Send questions like this:</b>`,
          `<code>What is the capital of India?</code>`,
          `<code>A) Mumbai</code>`,
          `<code>B) New Delhi ✅</code>`,
          `<code>C) Kolkata</code>`,
          `<code>D) Chennai</code>`,
          `<code>Explanation: New Delhi became the capital in 1911.</code>`,
          '',
          `💡 Current questions saved in draft: <b>${draft.questions.length}</b> · Send <code>/done</code> when ready or <code>/cancel</code>.`,
        ],
        draft.mode === 'edit' ? `EDITING #${draft.quizId}` : 'DRAFT ACTIVE'
      ),
    });
    return {
      handled: true,
      reason: 'quiz_draft_format_hint',
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  draft.questions.push(...parsedQuestions);
  draft.updatedAt = new Date().toISOString();

  if (draft.mode === 'edit' && draft.quizId) {
    const existingQuiz = await getQuizById(draft.quizId);
    if (existingQuiz) {
      existingQuiz.questions = draft.questions;
      existingQuiz.updatedAt = new Date().toISOString();
      await saveQuizRecord(existingQuiz);
    }
  }
  await saveUserDraftSession(draft);

  const sent = await sendTelegramMessage({
    chatId: msg.chat.id,
    parseMode: 'HTML',
    replyToMessageId: msg.message_id,
    text: formatQuizBox(
      draft.mode === 'edit' ? `QUESTIONS ADDED TO #${draft.quizId}` : 'QUESTIONS ADDED TO DRAFT',
      [
        `📝 <b>Quiz:</b> ${escapeHtml(draft.title)}`,
        `✅ <b>Added Now:</b> +<b>${parsedQuestions.length}</b> question(s)`,
        `📚 <b>Total Questions:</b> <b>${draft.questions.length}</b>`,
        '',
        `💡 Send more questions anytime, or run <code>${draft.mode === 'edit' ? '/stopedit' : '/done'}</code> to finish.`,
      ],
      'SAVED ✨'
    ),
  });
  return {
    handled: true,
    reason: 'quiz_draft_questions_added',
    replyMessageId: sent.ok ? sent.messageId : undefined,
  };
}

// ============================================================
// QUIZ CARD & EXECUTION ENGINE
// ============================================================

function buildQuizCardMarkup(quiz: QuizRecord, includeUnlock = false) {
  const rows: Array<Array<{ text: string; callback_data: string }>> = [];
  if (includeUnlock && quiz.isPaid && quiz.priceCoins > 0) {
    rows.push([
      { text: `💎 Unlock (${quiz.priceCoins} Coins)`, callback_data: `qz:unlock:${quiz.id}` },
    ]);
  }
  rows.push([
    { text: '▶️ Start Quiz', callback_data: `qz:start:${quiz.id}` },
    { text: '🏆 Leaderboard', callback_data: `qz:leaders:${quiz.id}` },
  ]);
  rows.push([
    { text: '📄 Test Series PDF', callback_data: `qz:pdf:${quiz.id}` },
    { text: 'ℹ️ Details', callback_data: `qz:info:${quiz.id}` },
  ]);
  return { inline_keyboard: rows };
}

function buildQuizDetailsLines(quiz: QuizRecord): string[] {
  return [
    `🆔 <b>Quiz ID:</b> <code>${escapeHtml(quiz.id)}</code>`,
    `📝 <b>Title:</b> ${escapeHtml(quiz.title)}`,
    quiz.description ? `📖 <b>About:</b> ${escapeHtml(quiz.description)}` : false,
    `👤 <b>Creator:</b> ${escapeHtml(quiz.creatorName)} (<code>${escapeHtml(quiz.creatorTelegramId)}</code>)`,
    `❓ <b>Questions:</b> <b>${quiz.questions.length}</b> · ⏱️ <b>Timer:</b> <b>${quiz.timerSeconds}s</b>`,
    `➖ <b>Negative Marking:</b> <b>-${quiz.negativeMark}</b>`,
    `🌐 <b>Visibility:</b> ${quiz.isPublic ? 'PUBLIC 🌍' : 'PRIVATE 🔒'} · <b>Paid:</b> ${quiz.isPaid ? `PAID 💎 (${quiz.priceCoins} Coins / ${quiz.allowedGroupIds.length} Groups)` : 'FREE ✨'}`,
    `📊 <b>Total Runs:</b> <b>${quiz.totalAttempts}</b>`,
    quiz.promoText ? `📣 <b>Promo:</b> ${escapeHtml(quiz.promoText)}` : false,
  ].filter((x): x is string => Boolean(x));
}

async function saveParticipantMistakeBank(
  participant: QuizAttemptParticipant,
  quiz: QuizRecord,
  questions: QuizQuestion[]
): Promise<void> {
  if (!participant.wrongQuestionIndices || participant.wrongQuestionIndices.length === 0) return;
  const key = `${QUIZ_MISTAKE_PREFIX}${participant.userId}`;
  const existing = (await getSettingJson<UserMistakeRecord[]>(key)) || [];
  const map = new Map<string, UserMistakeRecord>();
  for (const rec of existing) {
    map.set(rec.question.question.toLowerCase().trim(), rec);
  }
  const nowIso = new Date().toISOString();
  for (const qi of participant.wrongQuestionIndices) {
    const q = questions[qi];
    if (!q) continue;
    const k = q.question.toLowerCase().trim();
    const prev = map.get(k);
    map.set(k, {
      quizId: quiz.id,
      quizTitle: quiz.title,
      question: q,
      wrongCount: (prev?.wrongCount ?? 0) + 1,
      lastWrongAt: nowIso,
    });
  }
  const sorted = Array.from(map.values())
    .sort((a, b) => b.wrongCount - a.wrongCount || b.lastWrongAt.localeCompare(a.lastWrongAt))
    .slice(0, 120);
  await setSettingJson(key, sorted);
}

async function dispatchQuestionForSession(session: QuizRunnerSession): Promise<void> {
  if (session.status !== 'running') return;
  if (session.currentIndex >= session.questions.length) {
    await finalizeQuizRunnerSession(session, 'completed');
    return;
  }

  const qIdx = session.currentIndex;
  const q = session.questions[qIdx];
  const total = session.questions.length;

  // Send native Telegram Quiz Poll (primary live quiz mechanic)
  const pollRes = await sendTelegramPoll({
    chatId: session.chatId,
    question: `[Q${qIdx + 1}/${total}] ${q.question}`.slice(0, 298),
    options: q.options,
    type: 'quiz',
    isAnonymous: false,
    correctOptionId: q.correctIndex,
    explanation: q.explanation,
    openPeriod: session.mode === 'timed' ? Math.max(5, Math.min(600, session.timerSeconds)) : undefined,
  });

  if (pollRes.ok) {
    session.activePollIds[pollRes.pollId] = qIdx;
    session.activeMessageIds.push(pollRes.messageId);
    pollIdToChatMap.set(pollRes.pollId, session.chatId);
  }

  // Also send sleek interactive Kawaii control & button bar if interactive button mode is active or poll failed
  if (session.useInlineButtons || !pollRes.ok) {
    const labels = ['A', 'B', 'C', 'D'];
    const optButtons = q.options.map((opt, idx) => [
      {
        text: `${labels[idx] || idx + 1}. ${opt.slice(0, 42)}`,
        callback_data: `qz:ans:${session.sessionId}:${qIdx}:${idx}`,
      },
    ]);
    optButtons.push([
      { text: '⏭️ Skip', callback_data: `qz:skip:${session.sessionId}` },
      { text: '⏸️ Pause', callback_data: `qz:pause:${session.sessionId}` },
      { text: '🛑 Stop', callback_data: `qz:stop:${session.sessionId}` },
    ]);

    const card = await sendTelegramMessage({
      chatId: session.chatId,
      parseMode: 'HTML',
      text: formatQuizBox(
        `${session.quizTitle.slice(0, 32)} — Q${qIdx + 1}/${total}`,
        [
          `❓ <b>${escapeHtml(q.question)}</b>`,
          '',
          ...q.options.map((o, idx) => `<b>${labels[idx]}.</b> ${escapeHtml(o)}`),
          '',
          `⏱️ Timer: <b>${session.mode === 'untimed_poll' ? 'Untimed' : `${session.timerSeconds}s`}</b> · Neg: <b>-${session.negativeMark}</b>`,
        ],
        'LIVE QUESTION 🌸'
      ),
      replyMarkup: { inline_keyboard: optButtons },
    });
    if (card.ok) {
      session.activeMessageIds.push(card.messageId);
    }
  }

  session.updatedAt = new Date().toISOString();
  await saveQuizRunnerSession(session);

  if (session.mode === 'timed') {
    const existingTimer = activeQuizTimers.get(session.chatId);
    if (existingTimer) clearTimeout(existingTimer);
    const delayMs = Math.max(5, session.timerSeconds) * 1000 + 800;
    const handle = setTimeout(() => {
      void advanceQuizSessionTimer(session.chatId, session.sessionId, qIdx);
    }, delayMs);
    handle.unref?.();
    activeQuizTimers.set(session.chatId, handle);
  }
}

async function advanceQuizSessionTimer(
  chatId: string,
  expectedSessionId: string,
  expectedQIdx: number
): Promise<void> {
  const active = await getActiveQuizRunnerSession(chatId);
  if (!active || active.sessionId !== expectedSessionId) return;
  if (active.status !== 'running' || active.currentIndex !== expectedQIdx) return;

  active.currentIndex += 1;
  await dispatchQuestionForSession(active);
}

export async function finalizeQuizRunnerSession(
  session: QuizRunnerSession,
  reasonStatus: 'completed' | 'stopped'
): Promise<QuizAttemptRecord> {
  const existingTimer = activeQuizTimers.get(session.chatId);
  if (existingTimer) {
    clearTimeout(existingTimer);
    activeQuizTimers.delete(session.chatId);
  }

  session.status = reasonStatus;
  session.updatedAt = new Date().toISOString();
  await saveQuizRunnerSession(session);

  const participantList = Object.values(session.participants)
    .map((p) => ({
      ...p,
      skipped: Math.max(0, session.questions.length - (p.correct + p.wrong)),
      score: Number((p.correct - p.wrong * session.negativeMark).toFixed(2)),
    }))
    .sort((a, b) => b.score - a.score || b.correct - a.correct);

  const attemptId = `att_${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`;
  const attempt: QuizAttemptRecord = {
    attemptId,
    quizId: session.quizId,
    quizTitle: session.quizTitle,
    chatId: session.chatId,
    chatTitle: session.chatTitle,
    startedByTelegramId: session.startedByTelegramId,
    startedAt: session.startedAt,
    endedAt: new Date().toISOString(),
    timerSeconds: session.timerSeconds,
    negativeMark: session.negativeMark,
    totalQuestions: session.questions.length,
    participants: participantList,
  };

  await setSettingJson(`${QUIZ_ATTEMPT_PREFIX}${session.quizId}:${attemptId}`, attempt);
  await setSettingJson(`krish_quiz_last_attempt:${session.chatId}`, attempt);
  lastAttemptIdByChat.set(session.chatId, attemptId);

  const quiz = await getQuizById(session.quizId);
  if (quiz) {
    quiz.totalAttempts = (quiz.totalAttempts || 0) + 1;
    quiz.updatedAt = new Date().toISOString();
    await saveQuizRecord(quiz);
    for (const p of participantList) {
      await saveParticipantMistakeBank(p, quiz, session.questions).catch(() => {});
    }
  } else {
    const syntheticQuiz: QuizRecord = {
      id: session.quizId,
      title: session.quizTitle,
      description: '',
      category: 'Revision',
      language: 'en',
      timerSeconds: session.timerSeconds,
      negativeMark: session.negativeMark,
      isPublic: false,
      isPaid: false,
      priceCoins: 0,
      priceStars: 0,
      allowedGroupIds: [],
      creatorTelegramId: session.startedByTelegramId,
      creatorName: session.startedByName,
      questions: session.questions,
      totalAttempts: 1,
      createdAt: session.startedAt,
      updatedAt: new Date().toISOString(),
    };
    for (const p of participantList) {
      await saveParticipantMistakeBank(p, syntheticQuiz, session.questions).catch(() => {});
    }
  }

  // Build final top-10 Kawaii Leaderboard card
  const medals = ['🥇', '🥈', '🥉'];
  const topLines =
    participantList.length === 0
      ? ['<i>No scored participant answers were recorded during this session.</i>']
      : participantList.slice(0, 10).map((p, i) => {
          const icon = medals[i] || `${i + 1}.`;
          return `${icon} <b>${escapeHtml(p.name)}</b> — <b>${p.score.toFixed(2)} pts</b> (${p.correct}✅ / ${p.wrong}❌)`;
        });

  await sendTelegramMessage({
    chatId: session.chatId,
    parseMode: 'HTML',
    text: formatQuizBox(
      reasonStatus === 'completed' ? 'QUIZ COMPLETED — FINAL RESULTS' : 'QUIZ STOPPED — RESULTS',
      [
        `📝 <b>Quiz:</b> ${escapeHtml(session.quizTitle)} (<code>${escapeHtml(session.quizId)}</code>)`,
        `❓ <b>Questions:</b> <b>${session.questions.length}</b> · 👥 <b>Participants:</b> <b>${participantList.length}</b>`,
        `➖ <b>Negative Marking:</b> <b>-${session.negativeMark}</b>`,
        '',
        `🏆 <b>TOP 10 LEADERBOARD</b>`,
        ...topLines,
        '',
        `📊 Export reports: <code>/pdf</code> · <code>/html</code> · Revision: <code>/revision</code>`,
      ],
      reasonStatus === 'completed' ? 'FINISHED 🏆' : 'STOPPED 🛑'
    ),
    replyMarkup: {
      inline_keyboard: [
        [
          { text: '📄 Result PDF', callback_data: `qz:respdf:${session.quizId}` },
          { text: '🌐 Result HTML', callback_data: `qz:reshtml:${session.quizId}` },
        ],
        [{ text: '🔁 Play Again', callback_data: `qz:start:${session.quizId}` }],
      ],
    },
  });

  return attempt;
}

export async function recordQuizAnswerSubmission(params: {
  session: QuizRunnerSession;
  questionIndex: number;
  optionIndex: number;
  user: { id: number; first_name?: string; last_name?: string; username?: string };
}): Promise<{ recorded: boolean; isCorrect: boolean; score: number }> {
  const q = params.session.questions[params.questionIndex];
  if (!q) return { recorded: false, isCorrect: false, score: 0 };

  const uid = String(params.user.id);
  const fullName =
    [params.user.first_name, params.user.last_name].filter(Boolean).join(' ').trim() ||
    params.user.username ||
    `User ${uid}`;

  const existing: QuizAttemptParticipant = params.session.participants[uid] || {
    userId: uid,
    name: fullName,
    username: params.user.username,
    correct: 0,
    wrong: 0,
    skipped: 0,
    score: 0,
    answeredIndices: {},
    wrongQuestionIndices: [],
    lastAnsweredAt: new Date().toISOString(),
  };

  if (existing.answeredIndices[params.questionIndex] !== undefined) {
    return {
      recorded: false,
      isCorrect: existing.answeredIndices[params.questionIndex] === q.correctIndex,
      score: existing.score,
    };
  }

  const isCorrect = params.optionIndex === q.correctIndex;
  existing.answeredIndices[params.questionIndex] = params.optionIndex;
  if (isCorrect) {
    existing.correct += 1;
  } else {
    existing.wrong += 1;
    if (!existing.wrongQuestionIndices.includes(params.questionIndex)) {
      existing.wrongQuestionIndices.push(params.questionIndex);
    }
  }
  existing.score = Number((existing.correct - existing.wrong * params.session.negativeMark).toFixed(2));
  existing.lastAnsweredAt = new Date().toISOString();
  params.session.participants[uid] = existing;
  params.session.updatedAt = new Date().toISOString();
  await saveQuizRunnerSession(params.session);

  return { recorded: true, isCorrect, score: existing.score };
}

export async function startQuizSessionInChat(params: {
  quiz: QuizRecord;
  chatId: string | number;
  chatTitle: string;
  startedBy: { id: number; first_name?: string; username?: string };
  mode?: 'timed' | 'untimed_poll';
  useInlineButtons?: boolean;
  timerOverride?: number;
  questionsOverride?: QuizQuestion[];
}): Promise<{ ok: true; session: QuizRunnerSession } | { ok: false; error: string }> {
  const chatIdStr = String(params.chatId);
  const current = await getActiveQuizRunnerSession(chatIdStr);
  if (current) {
    return {
      ok: false,
      error: `Another quiz ("${current.quizTitle}") is already ${current.status} in this chat. Use /stop first.`,
    };
  }

  const starterFilters = await getUserWordFilterList(params.startedBy.id);
  const baseQuestions = params.questionsOverride || params.quiz.questions;
  const filteredQuestions = applyWordFiltersToQuestions(baseQuestions, starterFilters);

  const session: QuizRunnerSession = {
    sessionId: `qzs_${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`,
    quizId: params.quiz.id,
    quizTitle: applyUserWordFiltersToText(params.quiz.title, starterFilters) || params.quiz.title,
    chatId: chatIdStr,
    chatTitle: params.chatTitle || chatIdStr,
    startedByTelegramId: String(params.startedBy.id),
    startedByName: params.startedBy.first_name || params.startedBy.username || 'Host',
    mode: params.mode || 'timed',
    status: 'running',
    currentIndex: 0,
    timerSeconds: params.timerOverride ?? params.quiz.timerSeconds,
    negativeMark: params.quiz.negativeMark,
    useInlineButtons: Boolean(params.useInlineButtons),
    questions: filteredQuestions,
    activePollIds: {},
    activeMessageIds: [],
    participants: {},
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  await saveQuizRunnerSession(session);
  await dispatchQuestionForSession(session);
  return { ok: true, session };
}

// ============================================================
// POLL_ANSWER & SCHEDULED QUIZ EXECUTION HOOKS
// ============================================================

export async function handleQuizPollAnswerUpdate(pollAnswer: {
  poll_id: string;
  user?: { id: number; first_name?: string; last_name?: string; username?: string };
  option_ids: number[];
}): Promise<{ handled: boolean; reason: string }> {
  if (!pollAnswer?.poll_id || !pollAnswer.user?.id || !Array.isArray(pollAnswer.option_ids) || pollAnswer.option_ids.length === 0) {
    return { handled: false, reason: 'invalid_poll_answer' };
  }

  let session: QuizRunnerSession | null = null;
  const mappedChatId = pollIdToChatMap.get(pollAnswer.poll_id);
  if (mappedChatId) {
    session = await getActiveQuizRunnerSession(mappedChatId);
  }
  if (!session) {
    const sessions = await listSettingsByPrefix<QuizRunnerSession>(QUIZ_SESSION_PREFIX, 40);
    for (const s of sessions) {
      if (
        (s.value.status === 'running' || s.value.status === 'paused') &&
        s.value.activePollIds &&
        s.value.activePollIds[pollAnswer.poll_id] !== undefined
      ) {
        session = s.value;
        pollIdToChatMap.set(pollAnswer.poll_id, session.chatId);
        break;
      }
    }
  }

  if (!session) {
    return { handled: false, reason: 'no_matching_quiz_poll' };
  }

  const qIdx = session.activePollIds[pollAnswer.poll_id];
  if (typeof qIdx !== 'number') {
    return { handled: false, reason: 'poll_question_not_found' };
  }

  await recordQuizAnswerSubmission({
    session,
    questionIndex: qIdx,
    optionIndex: pollAnswer.option_ids[0],
    user: pollAnswer.user,
  });

  return { handled: true, reason: `quiz_poll_answer_recorded:${session.quizId}` };
}

export async function executeScheduledQuizTask(task: {
  id: number;
  chatId: string;
  creatorTelegramId: string | null;
  creatorName: string;
  messageText: string;
}): Promise<void> {
  let payload: { quizId?: string; timezone?: string; hhmm?: string } = {};
  try {
    payload = JSON.parse(task.messageText) as { quizId?: string; timezone?: string; hhmm?: string };
  } catch {
    return;
  }
  const quizId = payload.quizId;
  if (!quizId) return;
  const quiz = await getQuizById(quizId);
  if (!quiz) {
    await sendTelegramMessage({
      chatId: task.chatId,
      parseMode: 'HTML',
      text: `⚠️ Scheduled Quiz <code>${escapeHtml(quizId)}</code> could not start because it was deleted.`,
    });
    return;
  }

  await sendTelegramMessage({
    chatId: task.chatId,
    parseMode: 'HTML',
    text: formatQuizBox(
      'SCHEDULED QUIZ STARTING NOW',
      [
        `⏰ Scheduled Time: <b>${escapeHtml(payload.hhmm || '')}</b> (${escapeHtml(payload.timezone || 'UTC')})`,
        `📝 <b>Quiz:</b> ${escapeHtml(quiz.title)} (<code>${escapeHtml(quiz.id)}</code>)`,
        `❓ <b>Questions:</b> <b>${quiz.questions.length}</b> · Timer: <b>${quiz.timerSeconds}s</b>`,
      ],
      'AUTO-START ⏰'
    ),
  });

  await startQuizSessionInChat({
    quiz,
    chatId: task.chatId,
    chatTitle: task.chatId,
    startedBy: {
      id: Number(task.creatorTelegramId || quiz.creatorTelegramId || 0),
      first_name: task.creatorName || 'Scheduler',
    },
    mode: 'timed',
    useInlineButtons: true,
  });
}

// ============================================================
// INLINE QUERY HANDLER (@bot quiz <term>)
// ============================================================

export async function handleQuizInlineQuery(
  inlineQuery: TelegramInlineQueryPayload
): Promise<{ handled: boolean; reason: string }> {
  const q = (inlineQuery.query || '').trim();
  if (!/^quiz\b/i.test(q) && !/^qz?_?\d+$/i.test(q)) {
    return { handled: false, reason: 'not_quiz_inline_query' };
  }

  const term = q.replace(/^quiz\s*/i, '').replace(/^qz_/i, '').trim().toLowerCase();
  const allQuizzes = await listSettingsByPrefix<QuizRecord>(QUIZ_KEY_PREFIX, 80);
  const matched = allQuizzes
    .map((r) => r.value)
    .filter((qz) => {
      if (!qz.isPublic && String(inlineQuery.from.id) !== qz.creatorTelegramId) return false;
      if (!term) return true;
      return (
        qz.id.toLowerCase() === term ||
        qz.title.toLowerCase().includes(term) ||
        qz.category.toLowerCase().includes(term) ||
        qz.description.toLowerCase().includes(term)
      );
    })
    .slice(0, 15);

  const botInfo = await getVerifiedBotInfo().catch(() => null);
  const botUser = botInfo?.username;

  const results = matched.map((qz) => {
    const startButton = botUser
      ? { text: '▶️ Open / Start Quiz', url: `https://t.me/${botUser}?start=qz_${qz.id}` }
      : { text: '▶️ Start Quiz', callback_data: `qz:start:${qz.id}` };
    return {
      type: 'article' as const,
      id: `quiz_${qz.id}`,
      title: `🎯 ${qz.title} (#${qz.id})`,
      description: `${qz.questions.length} Qs · ${qz.timerSeconds}s · -${qz.negativeMark} neg · ${qz.isPaid ? 'PAID 💎' : 'FREE'}`,
      input_message_content: {
        message_text: formatQuizBox(
          'SHARED QUIZ CARD',
          buildQuizDetailsLines(qz),
          qz.isPaid ? 'PAID QUIZ 💎' : 'PUBLIC QUIZ 🌸'
        ),
        parse_mode: 'HTML' as const,
      },
      reply_markup: {
        inline_keyboard: [[startButton]],
      },
    };
  });

  await answerTelegramInlineQuery({
    inlineQueryId: inlineQuery.id,
    results,
    cacheTime: 5,
    isPersonal: true,
    switchPmText: results.length === 0 ? 'Create a Quiz in DM' : undefined,
    switchPmParameter: results.length === 0 ? 'quiz_create' : undefined,
  });

  return { handled: true, reason: `quiz_inline_results:${results.length}` };
}

// ============================================================
// CALLBACK QUERY HANDLER (qz:*)
// ============================================================

export async function handleQuizCallbackQuery(
  callback: TelegramCallbackQuery
): Promise<{ handled: boolean; failed?: boolean; reason: string }> {
  const data = callback.data || '';
  if (!data.startsWith('qz:')) {
    return { handled: false, reason: 'not_quiz_callback' };
  }

  const parts = data.split(':');
  const action = parts[1] || '';
  const chatId = callback.message?.chat.id;
  const messageId = callback.message?.message_id;
  const userId = callback.from.id;

  if (action === 'info' && parts[2]) {
    const quiz = await getQuizById(parts[2]);
    if (!quiz || !chatId) {
      await answerTelegramCallbackQuery(callback.id, 'Quiz not found.', true);
      return { handled: true, reason: 'quiz_cb_not_found' };
    }
    await answerTelegramCallbackQuery(callback.id, `Quiz #${quiz.id} details loaded.`);
    if (messageId) {
      await editTelegramMessageText({
        chatId,
        messageId,
        parseMode: 'HTML',
        text: formatQuizBox('QUIZ DETAILS', buildQuizDetailsLines(quiz), `ID #${quiz.id}`),
        replyMarkup: buildQuizCardMarkup(quiz, quiz.isPaid),
      });
    }
    return { handled: true, reason: 'quiz_cb_info' };
  }

  if (action === 'start' && parts[2]) {
    if (!chatId) {
      await answerTelegramCallbackQuery(callback.id, 'Chat unavailable.', true);
      return { handled: true, reason: 'quiz_cb_no_chat' };
    }
    const quiz = await getQuizById(parts[2]);
    if (!quiz) {
      await answerTelegramCallbackQuery(callback.id, 'Quiz not found or deleted.', true);
      return { handled: true, reason: 'quiz_cb_not_found' };
    }
    const access = await checkPaidQuizAccessForChat({
      quiz,
      chatId,
      userId,
      username: callback.from.username,
    });
    if (!access.allowed) {
      await answerTelegramCallbackQuery(callback.id, access.reason || 'Paid access required.', true);
      await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        text: formatQuizBox(
          'PAID QUIZ ACCESS REQUIRED',
          [
            `💎 Quiz <b>${escapeHtml(quiz.title)}</b> (<code>#${quiz.id}</code>) is premium.`,
            quiz.promoText ? `📣 ${escapeHtml(quiz.promoText)}` : false,
            quiz.priceCoins > 0 ? `🪙 Unlock personally for <b>${quiz.priceCoins} Coins</b> using the button below, or ask creator for <code>/add ${quiz.id}</code>.` : false,
          ],
          'LOCKED 🔒'
        ),
        replyMarkup: buildQuizCardMarkup(quiz, true),
      });
      return { handled: true, reason: 'quiz_cb_paid_locked' };
    }
    await answerTelegramCallbackQuery(callback.id, `Starting ${quiz.title}...`);
    const started = await startQuizSessionInChat({
      quiz,
      chatId,
      chatTitle: callback.message?.chat.title || String(chatId),
      startedBy: callback.from,
      mode: 'timed',
      useInlineButtons: true,
    });
    if (!started.ok) {
      await sendTelegramMessage({ chatId, parseMode: 'HTML', text: `⚠️ ${escapeHtml(started.error)}` });
    }
    return { handled: true, reason: 'quiz_cb_start' };
  }

  if (action === 'unlock' && parts[2]) {
    const quiz = await getQuizById(parts[2]);
    if (!quiz || !chatId) {
      await answerTelegramCallbackQuery(callback.id, 'Quiz not found.', true);
      return { handled: true, reason: 'quiz_cb_unlock_not_found' };
    }
    if (!quiz.isPaid || quiz.priceCoins <= 0) {
      await answerTelegramCallbackQuery(callback.id, 'This quiz is free!', false);
      return { handled: true, reason: 'quiz_cb_already_free' };
    }
    const debit = await awardUserCoinsAndXp({
      user: callback.from,
      coinsDelta: -quiz.priceCoins,
      xpDelta: 0,
      txKey: `quiz_unlock_${quiz.id}_${userId}`,
      txType: 'quiz_unlock',
      description: `Unlocked paid quiz #${quiz.id} (${quiz.title})`,
    });
    if (!debit.ok && !debit.duplicate) {
      await answerTelegramCallbackQuery(
        callback.id,
        `Insufficient coins (need ${quiz.priceCoins}, balance ${debit.profile?.coins ?? debit.previousBalance ?? 0}).`,
        true
      );
      return { handled: true, reason: 'quiz_cb_unlock_insufficient' };
    }
    const qObj = quiz as QuizRecord & { unlockedUserIds?: string[] };
    qObj.unlockedUserIds = Array.from(new Set([...(qObj.unlockedUserIds || []), String(userId)]));
    await saveQuizRecord(qObj);
    await answerTelegramCallbackQuery(callback.id, 'Paid quiz unlocked! Tap Start Quiz.', false);
    return { handled: true, reason: 'quiz_cb_unlocked' };
  }

  if (action === 'ans' && parts[2] && parts[3] && parts[4]) {
    if (!chatId) return { handled: true, reason: 'quiz_cb_ans_no_chat' };
    const session = await getActiveQuizRunnerSession(chatId);
    if (!session || session.sessionId !== parts[2]) {
      await answerTelegramCallbackQuery(callback.id, 'This quiz question has expired or stopped.', true);
      return { handled: true, reason: 'quiz_cb_ans_expired' };
    }
    const qIdx = parseInt(parts[3], 10);
    const optIdx = parseInt(parts[4], 10);
    const res = await recordQuizAnswerSubmission({
      session,
      questionIndex: qIdx,
      optionIndex: optIdx,
      user: callback.from,
    });
    if (!res.recorded) {
      await answerTelegramCallbackQuery(callback.id, 'You already answered this question!', true);
    } else {
      await answerTelegramCallbackQuery(
        callback.id,
        res.isCorrect
          ? `✅ Correct! Score: ${res.score.toFixed(2)}`
          : `❌ Incorrect (-${session.negativeMark}). Score: ${res.score.toFixed(2)}`,
        false
      );
    }
    return { handled: true, reason: 'quiz_cb_ans' };
  }

  if ((action === 'skip' || action === 'pause' || action === 'stop') && parts[2]) {
    if (!chatId) return { handled: true, reason: 'quiz_cb_ctrl_no_chat' };
    const session = await getActiveQuizRunnerSession(chatId);
    if (!session || session.sessionId !== parts[2]) {
      await answerTelegramCallbackQuery(callback.id, 'No active matching quiz session.', true);
      return { handled: true, reason: 'quiz_cb_ctrl_missing' };
    }
    const canControl =
      String(userId) === session.startedByTelegramId ||
      (await verifyGroupAdminForQuizSchedule({ chatId, userId, username: callback.from.username }));
    if (!canControl) {
      await answerTelegramCallbackQuery(callback.id, 'Only the Quiz host or Group Admin can control this quiz.', true);
      return { handled: true, reason: 'quiz_cb_ctrl_denied' };
    }
    if (action === 'pause') {
      const t = activeQuizTimers.get(String(chatId));
      if (t) {
        clearTimeout(t);
        activeQuizTimers.delete(String(chatId));
      }
      session.status = 'paused';
      await saveQuizRunnerSession(session);
      await answerTelegramCallbackQuery(callback.id, '⏸️ Quiz paused. Use /resume to continue.');
      return { handled: true, reason: 'quiz_cb_paused' };
    }
    if (action === 'stop') {
      await answerTelegramCallbackQuery(callback.id, '🛑 Quiz stopped.');
      await finalizeQuizRunnerSession(session, 'stopped');
      return { handled: true, reason: 'quiz_cb_stopped' };
    }
    if (action === 'skip') {
      await answerTelegramCallbackQuery(callback.id, '⏭️ Skipping to next question...');
      session.currentIndex += 1;
      await dispatchQuestionForSession(session);
      return { handled: true, reason: 'quiz_cb_skipped' };
    }
  }

  if (action === 'leaders' && parts[2] && chatId) {
    await answerTelegramCallbackQuery(callback.id, 'Loading leaderboard...');
    const card = await buildQuizLeadersCard(parts[2]);
    await sendTelegramMessage({ chatId, parseMode: 'HTML', text: card });
    return { handled: true, reason: 'quiz_cb_leaders' };
  }

  if ((action === 'pdf' || action === 'respdf' || action === 'reshtml') && parts[2] && chatId) {
    await answerTelegramCallbackQuery(callback.id, 'Generating real document...');
    const quiz = await getQuizById(parts[2]);
    const branding = await getUserQuizBranding(userId);
    let logoBuf: Buffer | undefined;
    if (branding.logoFileId) {
      const dl = await downloadTelegramFileBuffer(branding.logoFileId, 2 * 1024 * 1024).catch(() => null);
      if (dl?.ok) logoBuf = dl.buffer;
    }

    if (action === 'pdf' && quiz) {
      const buf = await generateQuizPdfBuffer({
        quiz,
        instituteName: branding.instituteName,
        watermarkText: branding.watermarkText,
        highlightColor: branding.defaultColor || 'blue',
        logoBuffer: logoBuf,
      });
      await sendTelegramDocument({
        chatId,
        documentBuffer: buf,
        filename: `KRISH_Quiz_${quiz.id}.pdf`,
        mimeType: 'application/pdf',
        caption: `📄 <b>${escapeHtml(quiz.title)}</b> — Test Series PDF (Quiz #${quiz.id})`,
      });
      return { handled: true, reason: 'quiz_cb_pdf' };
    }

    const attempts = await getAttemptsForQuiz(parts[2]);
    const latest = attempts[0] || (await getSettingJson<QuizAttemptRecord>(`krish_quiz_last_attempt:${String(chatId)}`));
    if (!latest) {
      await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        text: 'ℹ️ No completed quiz attempt results recorded yet. Play the quiz once to generate result reports!',
      });
      return { handled: true, reason: 'quiz_cb_no_attempt' };
    }

    if (action === 'respdf') {
      const pdfBuf = await generateQuizResultPdfBuffer({
        attempt: latest,
        instituteName: branding.instituteName,
        watermarkText: branding.watermarkText,
        highlightColor: branding.defaultColor || 'purple',
        logoBuffer: logoBuf,
      });
      await sendTelegramDocument({
        chatId,
        documentBuffer: pdfBuf,
        filename: `KRISH_Result_${latest.quizId}.pdf`,
        mimeType: 'application/pdf',
        caption: `📊 <b>Result Report PDF</b> — ${escapeHtml(latest.quizTitle)}`,
      });
    } else {
      const htmlStr = generateQuizResultHtmlReport({
        attempt: latest,
        quiz,
        instituteName: branding.instituteName,
      });
      await sendTelegramDocument({
        chatId,
        documentBuffer: Buffer.from(htmlStr, 'utf8'),
        filename: `KRISH_Result_${latest.quizId}.html`,
        mimeType: 'text/html',
        caption: `🌐 <b>Interactive HTML Result Report</b> — ${escapeHtml(latest.quizTitle)}`,
      });
    }
    return { handled: true, reason: `quiz_cb_${action}` };
  }

  if (action === 'remall_confirm' && parts[2] === String(userId) && chatId) {
    const count = await deleteAllQuizzesForCreator(String(userId));
    await answerTelegramCallbackQuery(callback.id, `Deleted ${count} quizzes.`);
    if (messageId) {
      await editTelegramMessageText({
        chatId,
        messageId,
        parseMode: 'HTML',
        text: formatQuizBox(
          'ALL QUIZZES REMOVED',
          [`🗑️ Successfully deleted <b>${count}</b> quiz(zes) owned by you.`],
          'CLEARED 🗑️'
        ),
      });
    }
    return { handled: true, reason: 'quiz_cb_remall_confirmed' };
  }

  await answerTelegramCallbackQuery(callback.id, 'Unsupported quiz button.', false);
  return { handled: true, reason: 'quiz_cb_unknown' };
}

// ============================================================
// ANALYTICS & QUERY HELPERS
// ============================================================

async function getAttemptsForQuiz(quizId: string): Promise<QuizAttemptRecord[]> {
  const rows = await listSettingsByPrefix<QuizAttemptRecord>(
    `${QUIZ_ATTEMPT_PREFIX}${quizId}:`,
    100
  );
  return rows.map((r) => r.value);
}

async function buildQuizLeadersCard(quizId: string): Promise<string> {
  const quiz = await getQuizById(quizId);
  const attempts = await getAttemptsForQuiz(quizId);
  if (!quiz && attempts.length === 0) {
    return formatQuizBox(
      'QUIZ LEADERBOARD',
      [`🔍 No quiz or attempt records found for ID <code>${escapeHtml(quizId)}</code>.`],
      'NOT FOUND'
    );
  }

  const bestByUser = new Map<
    string,
    { userId: string; name: string; bestScore: number; correct: number; wrong: number; runs: number }
  >();
  for (const att of attempts) {
    for (const p of att.participants) {
      const prev = bestByUser.get(p.userId);
      if (!prev) {
        bestByUser.set(p.userId, {
          userId: p.userId,
          name: p.name,
          bestScore: p.score,
          correct: p.correct,
          wrong: p.wrong,
          runs: 1,
        });
      } else {
        prev.runs += 1;
        if (p.score > prev.bestScore) {
          prev.bestScore = p.score;
          prev.correct = p.correct;
          prev.wrong = p.wrong;
        }
      }
    }
  }

  const ranked = Array.from(bestByUser.values())
    .sort((a, b) => b.bestScore - a.bestScore || b.correct - a.correct)
    .slice(0, 10);

  const medals = ['🥇', '🥈', '🥉'];
  return formatQuizBox(
    `QUIZ LEADERS — #${quizId}`,
    [
      quiz ? `📝 <b>Quiz:</b> ${escapeHtml(quiz.title)}` : false,
      `📊 <b>Total Recorded Runs:</b> <b>${attempts.length}</b>`,
      '',
      ...(ranked.length > 0
        ? ranked.map(
            (r, idx) =>
              `${medals[idx] || `${idx + 1}.`} <b>${escapeHtml(r.name)}</b> — <b>${r.bestScore.toFixed(2)} pts</b> (${r.correct}✅/${r.wrong}❌ · ${r.runs} run${r.runs === 1 ? '' : 's'})`
          )
        : ['<i>No participants have scored attempts on this quiz yet.</i>']),
    ],
    `${ranked.length} RANKED 🏆`
  );
}

async function deleteAllQuizzesForCreator(creatorId: string): Promise<number> {
  const all = await listSettingsByPrefix<QuizRecord>(QUIZ_KEY_PREFIX, 300);
  let deleted = 0;
  for (const item of all) {
    if (item.value.creatorTelegramId === creatorId) {
      const ok = await deleteSettingKey(item.key);
      if (ok) deleted += 1;
    }
  }
  return deleted;
}

// ============================================================
// TIMEZONE SCHEDULE HELPER
// ============================================================

function computeNextOccurrenceForHHMM(hhmm: string, tz = 'Asia/Kolkata'): { ok: true; runAt: Date; timezone: string } | { ok: false; error: string } {
  const m = hhmm.trim().match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
  if (!m) {
    return { ok: false, error: 'Time must be in 24-hour HH:MM format (e.g. 18:30 or 09:00).' };
  }
  const targetH = parseInt(m[1], 10);
  const targetM = parseInt(m[2], 10);

  let usedTz = tz.trim() || 'Asia/Kolkata';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: usedTz }).format(new Date());
  } catch {
    return { ok: false, error: `Invalid timezone "${usedTz}". Try e.g. Asia/Kolkata or UTC.` };
  }

  // Step forward in 1-minute increments across next 24h to match exact wall-clock HH:MM in target IANA timezone cleanly (DST-safe!)
  const now = new Date();
  const baseMs = Math.ceil(now.getTime() / 60_000) * 60_000;
  const fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: usedTz,
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
  });

  for (let addMin = 1; addMin <= 24 * 60 + 5; addMin++) {
    const candidate = new Date(baseMs + addMin * 60_000);
    const parts = fmt.formatToParts(candidate);
    const hh = parseInt(parts.find((p) => p.type === 'hour')?.value || '-1', 10) % 24;
    const mm = parseInt(parts.find((p) => p.type === 'minute')?.value || '-1', 10);
    if (hh === targetH && mm === targetM) {
      return { ok: true, runAt: candidate, timezone: usedTz };
    }
  }

  return { ok: false, error: 'Could not compute next scheduled timestamp.' };
}

// ============================================================
// FLAG PARSER FOR /testseries, /tsr, /mocktest, /aiquiz
// ============================================================

function parseQuizFlagTokens(rawArgsText: string): {
  positional: string[];
  flags: Record<string, string | boolean>;
} {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  const tokens = rawArgsText.match(/"[^"]+"|'[^']+'|\S+/g) || [];
  for (const tok of tokens) {
    const clean = tok.replace(/^["']|["']$/g, '');
    if (clean.startsWith('--') || /^-(?:inline|keyonly|shuffle|hi|en|priv)$/i.test(clean)) {
      const stripped = clean.replace(/^--?/, '');
      const eqIdx = stripped.indexOf('=');
      if (eqIdx !== -1) {
        flags[stripped.slice(0, eqIdx).toLowerCase()] = stripped.slice(eqIdx + 1);
      } else {
        flags[stripped.toLowerCase()] = true;
      }
    } else {
      positional.push(clean);
    }
  }
  return { positional, flags };
}

// ============================================================
// MAIN QUIZ COMMAND DISPATCHER
// ============================================================

export async function handleAdvancedQuizCommand(params: {
  updateId: number;
  command: string;
  rawArgsText: string;
  args: string[];
  message: BroadcastCommandMessage;
  ensureGroupRegistered: (chatId: string) => Promise<typeof groups.$inferSelect | null>;
}): Promise<{
  handled: boolean;
  failed: boolean;
  reason: string;
  command: string;
  replyMessageId?: number;
}> {
  const cmd = params.command.toLowerCase();
  const msg = params.message;
  const chat = msg.chat;
  const chatIdStr = String(chat.id);
  const isGroup = chat.type === 'group' || chat.type === 'supergroup';
  const from = msg.from;
  const userId = from?.id;
  const userIdStr = userId ? String(userId) : '';
  const actorName =
    [from?.first_name, from?.last_name].filter(Boolean).join(' ').trim() ||
    from?.username ||
    'Member';

  const replyCard = async (
    text: string,
    reason: string,
    replyMarkup?: Record<string, unknown>
  ) => {
    const sent = await sendTelegramMessage({
      chatId: chat.id,
      parseMode: 'HTML',
      replyToMessageId: msg.message_id,
      text,
      replyMarkup,
    });
    return {
      handled: sent.ok,
      failed: !sent.ok,
      reason,
      command: cmd,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  };

  if (!userId) {
    return await replyCard('⚠️ Unable to identify Telegram user.', 'quiz_no_user');
  }

  // ------------------------------------------------------------
  // 1. /create — Start Draft Wizard (or bulk-create if multiline pasted)
  // ------------------------------------------------------------
  if (cmd === 'create') {
    const raw = params.rawArgsText.trim();
    const { positional, flags } = parseQuizFlagTokens(raw);
    const multiLines = raw.split('\n').map((l) => l.trim()).filter(Boolean);
    let title = 'Untitled Quiz';
    let inlineQuestions: QuizQuestion[] = [];

    if (multiLines.length >= 4 && raw.includes('✅')) {
      title = multiLines[0].replace(/^title\s*[:\-]\s*/i, '').slice(0, 100) || 'Custom Quiz';
      inlineQuestions = parseQuestionsFromTextBlock(multiLines.slice(1).join('\n'));
      if (inlineQuestions.length === 0) {
        inlineQuestions = parseQuestionsFromTextBlock(raw);
      }
    } else {
      title = positional.join(' ').trim().slice(0, 100) || 'Custom Quiz';
    }

    const timerSec = Math.max(5, Math.min(300, Number(flags.t || flags.timer || 20) || 20));
    const negMark = Math.max(0, Math.min(2, Number(flags.neg || 0.25) || 0.25));
    const isPaid = Boolean(flags.paid);
    const priceCoins = isPaid ? Math.max(10, Number(flags.paid) || 50) : 0;

    const draft: QuizDraftSession = {
      mode: 'create',
      userId: userIdStr,
      chatId: chatIdStr,
      title,
      description: typeof flags.desc === 'string' ? flags.desc.slice(0, 240) : '',
      category: typeof flags.cat === 'string' ? flags.cat.slice(0, 40) : 'General',
      language: flags.hi ? 'hi' : 'en',
      timerSeconds: timerSec,
      negativeMark: negMark,
      isPublic: !flags.priv,
      isPaid,
      priceCoins,
      questions: inlineQuestions,
      updatedAt: new Date().toISOString(),
    };
    await saveUserDraftSession(draft);

    return await replyCard(
      formatQuizBox(
        'QUIZ CREATOR WIZARD',
        [
          `📝 <b>Quiz Title:</b> ${escapeHtml(draft.title)}`,
          `⏱️ <b>Timer:</b> <b>${draft.timerSeconds}s</b> · <b>Neg Mark:</b> <b>-${draft.negativeMark}</b> · <b>Visibility:</b> ${draft.isPublic ? 'Public 🌍' : 'Private 🔒'}`,
          inlineQuestions.length > 0
            ? `✅ <b>Parsed Questions:</b> <b>${inlineQuestions.length}</b> ready!`
            : `✍️ <b>Now send your questions!</b> (Mark the correct option with <code>✅</code>)`,
          '',
          `<b>Example:</b>`,
          `<code>What is 2 + 2?</code>`,
          `<code>A) 3</code>`,
          `<code>B) 4 ✅</code>`,
          `<code>C) 5</code>`,
          `<code>D) 6</code>`,
          '',
          `💡 Commands: <code>/done</code> (Save Quiz) · <code>/cancel</code> (Discard)`,
        ],
        inlineQuestions.length > 0 ? `${inlineQuestions.length} Qs STAGED` : 'WAITING FOR QUESTIONS 📝'
      ),
      'quiz_create_started'
    );
  }

  // ------------------------------------------------------------
  // 2. /done — Finalize & Persist Draft Quiz
  // ------------------------------------------------------------
  if (cmd === 'done') {
    const draft = await getUserDraftSession(userIdStr, chatIdStr);
    if (!draft) {
      return await replyCard(
        formatQuizBox(
          'NO ACTIVE DRAFT',
          [
            `ℹ️ You do not have an active quiz creation draft in this chat.`,
            `💡 Start one with <code>/create My Quiz Title</code>.`,
          ],
          'NO DRAFT'
        ),
        'quiz_done_no_draft'
      );
    }

    if (draft.questions.length === 0) {
      return await replyCard(
        formatQuizBox(
          'ADD AT LEAST 1 QUESTION',
          [
            `⚠️ Your draft <b>${escapeHtml(draft.title)}</b> has <b>0 questions</b>.`,
            `Send at least 1 question with options and <code>✅</code> on the right option before running <code>/done</code>.`,
          ],
          'EMPTY DRAFT'
        ),
        'quiz_done_empty'
      );
    }

    if (draft.mode === 'edit' && draft.quizId) {
      const existing = await getQuizById(draft.quizId);
      if (existing) {
        existing.title = draft.title;
        existing.questions = draft.questions;
        existing.timerSeconds = draft.timerSeconds;
        existing.negativeMark = draft.negativeMark;
        existing.isPublic = draft.isPublic;
        existing.updatedAt = new Date().toISOString();
        await saveQuizRecord(existing);
      }
      await deleteUserDraftSession(userIdStr, chatIdStr);
      return await replyCard(
        formatQuizBox(
          'QUIZ UPDATED & SAVED',
          [
            `🆔 <b>Quiz ID:</b> <code>${escapeHtml(draft.quizId)}</code>`,
            `📝 <b>Title:</b> ${escapeHtml(draft.title)}`,
            `❓ <b>Questions:</b> <b>${draft.questions.length}</b>`,
          ],
          'SAVED ✅'
        ),
        'quiz_edit_done'
      );
    }

    const newId = await allocateNextQuizId();
    const nowIso = new Date().toISOString();
    const quiz: QuizRecord = {
      id: newId,
      title: draft.title,
      description: draft.description,
      category: draft.category,
      language: draft.language,
      timerSeconds: draft.timerSeconds,
      negativeMark: draft.negativeMark,
      isPublic: draft.isPublic,
      isPaid: draft.isPaid,
      priceCoins: draft.priceCoins,
      priceStars: 0,
      allowedGroupIds: draft.isPaid && isGroup ? [chatIdStr] : [],
      creatorTelegramId: userIdStr,
      creatorName: actorName,
      questions: draft.questions,
      totalAttempts: 0,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    await saveQuizRecord(quiz);
    await deleteUserDraftSession(userIdStr, chatIdStr);

    return await replyCard(
      formatQuizBox(
        'QUIZ CREATED & SAVED TO DB',
        [
          ...buildQuizDetailsLines(quiz),
          '',
          `▶️ Run anytime with <code>/start ${quiz.id}</code> or <code>/pollquiz ${quiz.id}</code>!`,
        ],
        `QUIZ #${quiz.id} 🎉`
      ),
      `quiz_created:${quiz.id}`,
      buildQuizCardMarkup(quiz)
    );
  }

  // ------------------------------------------------------------
  // 3. /cancel (Quiz Draft)
  // ------------------------------------------------------------
  if (cmd === 'cancel') {
    const draft = await getUserDraftSession(userIdStr, chatIdStr);
    if (!draft) {
      return { handled: false, failed: false, reason: 'quiz_cancel_no_draft', command: cmd };
    }
    await deleteUserDraftSession(userIdStr, chatIdStr);
    return await replyCard(
      formatQuizBox(
        'QUIZ DRAFT CANCELLED',
        [`🗑️ Discarded active ${draft.mode} session for <b>${escapeHtml(draft.title)}</b>.`],
        'CANCELLED'
      ),
      'quiz_cancelled'
    );
  }

  // ------------------------------------------------------------
  // 4. /edit <ID> [subcommand] & /stopedit
  // ------------------------------------------------------------
  if (cmd === 'edit') {
    const quizId = (params.args[0] || '').replace(/^#/, '').trim();
    if (!quizId) {
      const existingDraft = await getUserDraftSession(userIdStr, chatIdStr);
      if (existingDraft?.mode === 'edit') {
        return await replyCard(
          formatQuizBox(
            `ACTIVE EDIT SESSION — #${existingDraft.quizId}`,
            [
              `📝 <b>Title:</b> ${escapeHtml(existingDraft.title)} · <b>Qs:</b> ${existingDraft.questions.length}`,
              `Send new questions with <code>✅</code> to append, or run:`,
              `• <code>/edit ${existingDraft.quizId} title New Title</code>`,
              `• <code>/edit ${existingDraft.quizId} timer 30</code>`,
              `• <code>/edit ${existingDraft.quizId} neg 0.33</code>`,
              `• <code>/edit ${existingDraft.quizId} delq 2</code>`,
              `• <code>/stopedit</code> when finished`,
            ],
            'EDIT MODE ✏️'
          ),
          'quiz_edit_status'
        );
      }
      return await replyCard(
        formatQuizBox(
          'EDIT QUIZ USAGE',
          [
            `💡 <code>/edit &lt;QUIZ_ID&gt;</code> — Open quiz edit session`,
            `💡 <code>/edit &lt;ID&gt; title &lt;new title&gt;</code>`,
            `💡 <code>/edit &lt;ID&gt; timer &lt;seconds&gt;</code>`,
            `💡 <code>/edit &lt;ID&gt; neg &lt;0-2&gt;</code>`,
            `💡 <code>/edit &lt;ID&gt; delq &lt;q_number&gt;</code>`,
            `💡 <code>/edit &lt;ID&gt; public|private</code>`,
          ],
          'USAGE'
        ),
        'quiz_edit_usage'
      );
    }

    const quiz = await getQuizById(quizId);
    if (!quiz) {
      return await replyCard(
        formatQuizBox('QUIZ NOT FOUND', [`🔍 Quiz ID <code>${escapeHtml(quizId)}</code> does not exist.`], '404'),
        'quiz_edit_not_found'
      );
    }
    if (!(await verifyQuizManagePermission({ quiz, userId, username: from?.username }))) {
      return await replyCard(
        formatQuizBox('PERMISSION DENIED', [`🔒 Only the quiz creator or platform admin can edit Quiz #${quiz.id}.`], '403'),
        'quiz_edit_denied'
      );
    }

    const sub = (params.args[1] || '').toLowerCase();
    const rest = params.args.slice(2).join(' ').trim();

    if (sub === 'title' && rest) {
      quiz.title = rest.slice(0, 100);
      quiz.updatedAt = new Date().toISOString();
      await saveQuizRecord(quiz);
      return await replyCard(
        formatQuizBox('QUIZ TITLE UPDATED', [`🆔 #${quiz.id} → <b>${escapeHtml(quiz.title)}</b>`], 'UPDATED ✅'),
        'quiz_edit_title'
      );
    }
    if (sub === 'timer' && rest) {
      const sec = Math.max(5, Math.min(300, parseInt(rest, 10) || 20));
      quiz.timerSeconds = sec;
      quiz.updatedAt = new Date().toISOString();
      await saveQuizRecord(quiz);
      return await replyCard(
        formatQuizBox('QUIZ TIMER UPDATED', [`⏱️ Quiz #${quiz.id} timer set to <b>${sec}s</b>.`], 'UPDATED ✅'),
        'quiz_edit_timer'
      );
    }
    if ((sub === 'neg' || sub === 'negative') && rest) {
      const nm = Math.max(0, Math.min(2, Number(rest) || 0));
      quiz.negativeMark = nm;
      quiz.updatedAt = new Date().toISOString();
      await saveQuizRecord(quiz);
      return await replyCard(
        formatQuizBox('NEGATIVE MARKING UPDATED', [`➖ Quiz #${quiz.id} penalty set to <b>-${nm}</b>.`], 'UPDATED ✅'),
        'quiz_edit_neg'
      );
    }
    if (sub === 'public' || sub === 'private') {
      quiz.isPublic = sub === 'public';
      quiz.updatedAt = new Date().toISOString();
      await saveQuizRecord(quiz);
      return await replyCard(
        formatQuizBox('VISIBILITY UPDATED', [`🌐 Quiz #${quiz.id} is now <b>${quiz.isPublic ? 'PUBLIC' : 'PRIVATE'}</b>.`], 'UPDATED ✅'),
        'quiz_edit_visibility'
      );
    }
    if (sub === 'delq' && rest) {
      const qNum = parseInt(rest, 10);
      if (!Number.isInteger(qNum) || qNum < 1 || qNum > quiz.questions.length) {
        return await replyCard(
          formatQuizBox('INVALID QUESTION INDEX', [`⚠️ Specify 1 to ${quiz.questions.length}.`], 'ERROR'),
          'quiz_edit_delq_invalid'
        );
      }
      if (quiz.questions.length <= 1) {
        return await replyCard(
          formatQuizBox('CANNOT REMOVE LAST QUESTION', [`⚠️ A quiz must keep at least 1 question. Use <code>/del ${quiz.id}</code> to delete the quiz.`], 'BLOCKED'),
          'quiz_edit_delq_min'
        );
      }
      quiz.questions.splice(qNum - 1, 1);
      quiz.updatedAt = new Date().toISOString();
      await saveQuizRecord(quiz);
      return await replyCard(
        formatQuizBox('QUESTION REMOVED', [`🗑️ Removed Question #${qNum} from Quiz #${quiz.id}. Remaining: <b>${quiz.questions.length}</b>.`], 'UPDATED ✅'),
        'quiz_edit_delq'
      );
    }

    const editDraft: QuizDraftSession = {
      mode: 'edit',
      quizId: quiz.id,
      userId: userIdStr,
      chatId: chatIdStr,
      title: quiz.title,
      description: quiz.description,
      category: quiz.category,
      language: quiz.language,
      timerSeconds: quiz.timerSeconds,
      negativeMark: quiz.negativeMark,
      isPublic: quiz.isPublic,
      isPaid: quiz.isPaid,
      priceCoins: quiz.priceCoins,
      questions: [...quiz.questions],
      updatedAt: new Date().toISOString(),
    };
    await saveUserDraftSession(editDraft);

    return await replyCard(
      formatQuizBox(
        `EDITING QUIZ #${quiz.id}`,
        [
          `📝 <b>${escapeHtml(quiz.title)}</b> (${quiz.questions.length} questions)`,
          `✍️ Send new questions with <code>✅</code> to append them automatically.`,
          `⚙️ Or quick-edit:`,
          `• <code>/edit ${quiz.id} title New Title</code>`,
          `• <code>/edit ${quiz.id} timer 30</code> · <code>neg 0.25</code> · <code>delq 1</code>`,
          `• <code>/stopedit</code> when done`,
        ],
        'EDIT SESSION OPEN ✏️'
      ),
      'quiz_edit_opened'
    );
  }

  if (cmd === 'stopedit') {
    const draft = await getUserDraftSession(userIdStr, chatIdStr);
    if (!draft || draft.mode !== 'edit') {
      return await replyCard(
        formatQuizBox('NO ACTIVE EDIT SESSION', [`ℹ️ You are not currently editing a quiz in this chat.`], 'IDLE'),
        'quiz_stopedit_none'
      );
    }
    if (draft.quizId) {
      const existing = await getQuizById(draft.quizId);
      if (existing) {
        existing.questions = draft.questions;
        existing.updatedAt = new Date().toISOString();
        await saveQuizRecord(existing);
      }
    }
    await deleteUserDraftSession(userIdStr, chatIdStr);
    return await replyCard(
      formatQuizBox(
        'EDIT SESSION SAVED & CLOSED',
        [`✅ Saved changes to Quiz <code>#${escapeHtml(draft.quizId || '')}</code> (<b>${draft.questions.length}</b> questions).`],
        'CLOSED ✅'
      ),
      'quiz_stopedit_ok'
    );
  }

  // ------------------------------------------------------------
  // 5. /del <ID> & /remall
  // ------------------------------------------------------------
  if (cmd === 'del') {
    const targetId = (params.args[0] || '').replace(/^#|^qz_/i, '').trim();
    if (!targetId) {
      return { handled: false, failed: false, reason: 'quiz_del_no_id', command: cmd };
    }
    const quiz = await getQuizById(targetId);
    if (!quiz) {
      // If user clearly passed a reply message (e.g. group message /del), let group moderation handle it
      if (msg.reply_to_message) {
        return { handled: false, failed: false, reason: 'quiz_del_fallthrough_reply', command: cmd };
      }
      return await replyCard(
        formatQuizBox('QUIZ NOT FOUND', [`🔍 No quiz found with ID <code>${escapeHtml(targetId)}</code>.`], '404'),
        'quiz_del_not_found'
      );
    }
    if (!(await verifyQuizManagePermission({ quiz, userId, username: from?.username }))) {
      return await replyCard(
        formatQuizBox('PERMISSION DENIED', [`🔒 Only the creator of Quiz #${quiz.id} or a Platform Admin can delete it.`], '403'),
        'quiz_del_denied'
      );
    }
    await deleteQuizById(quiz.id);
    return await replyCard(
      formatQuizBox(
        'QUIZ DELETED',
        [`🗑️ Deleted Quiz <b>${escapeHtml(quiz.title)}</b> (<code>#${quiz.id}</code>) from database.`],
        'DELETED 🗑️'
      ),
      `quiz_deleted:${quiz.id}`
    );
  }

  if (cmd === 'remall') {
    const confirmArg = (params.args[0] || '').toLowerCase();
    if (confirmArg !== 'confirm' && confirmArg !== '--confirm') {
      return await replyCard(
        formatQuizBox(
          'CONFIRM DELETE ALL QUIZZES',
          [
            `⚠️ This will permanently delete <b>ALL quizzes created by you</b>.`,
            `💡 Run <code>/remall confirm</code> or tap the confirm button below.`,
          ],
          'CONFIRM ⚠️'
        ),
        'quiz_remall_confirm_prompt',
        {
          inline_keyboard: [
            [{ text: '🗑️ Confirm Delete All My Quizzes', callback_data: `qz:remall_confirm:${userIdStr}` }],
          ],
        }
      );
    }
    const count = await deleteAllQuizzesForCreator(userIdStr);
    return await replyCard(
      formatQuizBox('QUIZZES CLEARED', [`🗑️ Deleted <b>${count}</b> quiz(zes) created by you.`], 'CLEARED'),
      'quiz_remall_done'
    );
  }

  // ------------------------------------------------------------
  // 6. /info <ID>, /myquizzes, /search, /quiz, /leaders, /aspirants
  // ------------------------------------------------------------
  if (cmd === 'info') {
    const argId = (params.args[0] || '').replace(/^#|^qz_/i, '').trim();
    if (!argId || argId.startsWith('@')) {
      return { handled: false, failed: false, reason: 'quiz_info_fallthrough', command: cmd };
    }
    const quiz = await getQuizById(argId);
    if (!quiz) {
      return { handled: false, failed: false, reason: 'quiz_info_not_quiz_id', command: cmd };
    }
    return await replyCard(
      formatQuizBox(`QUIZ INFO — #${quiz.id}`, buildQuizDetailsLines(quiz), quiz.isPaid ? 'PAID 💎' : 'FREE ✨'),
      `quiz_info:${quiz.id}`,
      buildQuizCardMarkup(quiz, quiz.isPaid)
    );
  }

  if (cmd === 'myquizzes') {
    const all = await listSettingsByPrefix<QuizRecord>(QUIZ_KEY_PREFIX, 300);
    const mine = all.map((r) => r.value).filter((q) => q.creatorTelegramId === userIdStr);
    return await replyCard(
      formatQuizBox(
        'MY SAVED QUIZZES',
        [
          `👤 <b>Creator:</b> ${escapeHtml(actorName)}`,
          `📚 <b>Total Quizzes:</b> <b>${mine.length}</b>`,
          '',
          ...(mine.length > 0
            ? mine.slice(0, 15).map(
                (q, idx) =>
                  `${idx + 1}. <code>#${q.id}</code> <b>${escapeHtml(q.title)}</b> — ${q.questions.length} Qs · ${q.isPaid ? '💎 Paid' : '✨ Free'} · ${q.totalAttempts} runs`
              )
            : ['<i>You have not created any quizzes yet. Use /create or /aiquiz to create one!</i>']),
          '',
          `💡 Run <code>/start &lt;ID&gt;</code> · <code>/info &lt;ID&gt;</code> · <code>/edit &lt;ID&gt;</code>`,
        ],
        `${mine.length} QUIZZES 📚`
      ),
      'quiz_myquizzes'
    );
  }

  if (cmd === 'search') {
    const raw = params.rawArgsText.trim();
    const explicitQuizSearch = /^quiz(?:\s|$)/i.test(raw);
    const term = raw.replace(/^quiz\s*/i, '').trim().toLowerCase();
    if (!term) {
      if (!explicitQuizSearch) {
        return { handled: false, failed: false, reason: 'quiz_search_empty_fallthrough', command: cmd };
      }
      return await replyCard(
        formatQuizBox(
          'SEARCH PUBLIC QUIZZES',
          [`💡 <b>Usage:</b> <code>/search quiz &lt;topic or quiz title&gt;</code>`],
          'SEARCH 🔍'
        ),
        'quiz_search_usage'
      );
    }
    const all = await listSettingsByPrefix<QuizRecord>(QUIZ_KEY_PREFIX, 300);
    const matches = all
      .map((r) => r.value)
      .filter(
        (q) =>
          q.isPublic &&
          (q.id.toLowerCase() === term ||
            q.title.toLowerCase().includes(term) ||
            q.category.toLowerCase().includes(term) ||
            q.description.toLowerCase().includes(term))
      )
      .slice(0, 12);

    if (matches.length === 0 && !explicitQuizSearch) {
      return { handled: false, failed: false, reason: 'quiz_search_no_match_fallthrough', command: cmd };
    }

    return await replyCard(
      formatQuizBox(
        `QUIZ SEARCH: "${term.slice(0, 28)}"`,
        [
          ...(matches.length > 0
            ? matches.map(
                (q, i) =>
                  `${i + 1}. <code>#${q.id}</code> <b>${escapeHtml(q.title)}</b> (${q.questions.length} Qs · by ${escapeHtml(q.creatorName)})`
              )
            : [`🔍 No public quizzes matched "<b>${escapeHtml(term)}</b>". Try <code>/aiquiz ${escapeHtml(term)}</code>!`]),
        ],
        `${matches.length} FOUND 🔍`
      ),
      'quiz_search_results',
      matches[0] ? buildQuizCardMarkup(matches[0]) : undefined
    );
  }

  if (cmd === 'quiz') {
    if ((params.args[0] || '').toLowerCase() === 'quick') {
      return { handled: false, failed: false, reason: 'quiz_quick_fallthrough', command: cmd };
    }
    const argId = (params.args[0] || '').replace(/^#|^qz_/i, '').trim();
    if (argId && /^\d+$/.test(argId)) {
      const quiz = await getQuizById(argId);
      if (!quiz) {
        return await replyCard(
          formatQuizBox('QUIZ NOT FOUND', [`🔍 Quiz ID <code>#${escapeHtml(argId)}</code> not found.`], '404'),
          'quiz_hub_not_found'
        );
      }
      return await replyCard(
        formatQuizBox(`QUIZ #${quiz.id}`, buildQuizDetailsLines(quiz), 'READY 🎯'),
        `quiz_card:${quiz.id}`,
        buildQuizCardMarkup(quiz, quiz.isPaid)
      );
    }

    const all = await listSettingsByPrefix<QuizRecord>(QUIZ_KEY_PREFIX, 60);
    const publicRecent = all.map((r) => r.value).filter((q) => q.isPublic).slice(0, 6);
    return await replyCard(
      formatQuizBox(
        'KRISH ADVANCED QUIZ STUDIO',
        [
          `🎯 <b>Create, Schedule, Run Live Polls, Export Test Series PDFs &amp; AI Quizzes!</b>`,
          '',
          `✍️ <b>Creator:</b> <code>/create</code> · <code>/done</code> · <code>/edit ID</code> · <code>/myquizzes</code> · <code>/search term</code>`,
          `▶️ <b>Runner:</b> <code>/start ID</code> · <code>/pause</code> · <code>/resume</code> · <code>/stop</code> · <code>/fast</code> · <code>/normal</code> · <code>/slow</code>`,
          `📄 <b>PDF &amp; Reports:</b> <code>/testseries ID</code> · <code>/tsr ID</code> · <code>/mocktest ID</code> · <code>/pdf</code> · <code>/html</code>`,
          `🤖 <b>AI &amp; Docs:</b> <code>/setkey gemini KEY</code> · <code>/aiquiz topic</code> · <code>/pdfquiz</code> · <code>/trans hi ID</code>`,
          `⏰ <b>Schedule &amp; Practice:</b> <code>/schedule ID HH:MM</code> · <code>/hard ID</code> · <code>/revision</code> · <code>/mix 10 ID1 ID2</code>`,
          '',
          publicRecent.length > 0
            ? `🌟 <b>Recent Public Quizzes:</b>\n` +
              publicRecent.map((q) => `• <code>/start ${q.id}</code> — ${escapeHtml(q.title)} (${q.questions.length} Qs)`).join('\n')
            : `🌟 <i>No saved quizzes yet — create your first with <code>/create</code> or <code>/aiquiz Science</code>!</i>`,
        ],
        `${all.length} QUIZZES IN DB ✨`
      ),
      'quiz_hub',
      publicRecent[0] ? buildQuizCardMarkup(publicRecent[0]) : undefined
    );
  }

  if (cmd === 'leaders') {
    const qid = (params.args[0] || '').replace(/^#|^qz_/i, '').trim();
    if (!qid) {
      return await replyCard(
        formatQuizBox('USAGE', [`🏆 <code>/leaders &lt;QUIZ_ID&gt;</code>`], 'USAGE'),
        'quiz_leaders_usage'
      );
    }
    return await replyCard(await buildQuizLeadersCard(qid), `quiz_leaders:${qid}`);
  }

  if (cmd === 'aspirants') {
    const qid = (params.args[0] || '').replace(/^#|^qz_/i, '').trim();
    const rows = await listSettingsByPrefix<QuizAttemptRecord>(
      qid ? `${QUIZ_ATTEMPT_PREFIX}${qid}:` : QUIZ_ATTEMPT_PREFIX,
      150
    );
    const stats = new Map<string, { name: string; quizzes: Set<string>; totalScore: number; correct: number; wrong: number }>();
    for (const r of rows) {
      for (const p of r.value.participants) {
        const cur = stats.get(p.userId) || {
          name: p.name,
          quizzes: new Set<string>(),
          totalScore: 0,
          correct: 0,
          wrong: 0,
        };
        cur.quizzes.add(r.value.quizId);
        cur.totalScore += p.score;
        cur.correct += p.correct;
        cur.wrong += p.wrong;
        stats.set(p.userId, cur);
      }
    }
    const ranked = Array.from(stats.values())
      .sort((a, b) => b.totalScore - a.totalScore)
      .slice(0, 12);

    return await replyCard(
      formatQuizBox(
        qid ? `QUIZ ASPIRANTS — #${qid}` : 'ACTIVE QUIZ ASPIRANTS',
        [
          `👥 <b>Tracked Aspirants:</b> <b>${stats.size}</b>`,
          '',
          ...(ranked.length > 0
            ? ranked.map((a, idx) => {
                const tot = a.correct + a.wrong;
                const acc = tot > 0 ? Math.round((a.correct / tot) * 100) : 0;
                return `${idx + 1}. <b>${escapeHtml(a.name)}</b> — <b>${a.totalScore.toFixed(1)} pts</b> · ${acc}% acc (${a.quizzes.size} quiz)`;
              })
            : ['<i>No recorded aspirant quiz attempts yet.</i>']),
        ],
        `${ranked.length} ASPIRANTS 🎓`
      ),
      'quiz_aspirants'
    );
  }

  // ------------------------------------------------------------
  // 7. PAID QUIZ ACCESS (/add, /rem, /setpromo)
  // ------------------------------------------------------------
  if (cmd === 'add' || cmd === 'rem') {
    const qid = (params.args[0] || '').replace(/^#|^qz_/i, '').trim();
    const targetRaw = (params.args[1] || (isGroup ? 'here' : '')).trim();
    if (!qid || !targetRaw) {
      return await replyCard(
        formatQuizBox(
          'PAID QUIZ ACCESS USAGE',
          [
            `💡 <code>/${cmd} &lt;QUIZ_ID&gt; &lt;here | -100chat_id&gt;</code>`,
            `Grants or revokes paid quiz access for a specific Telegram group.`,
          ],
          'USAGE'
        ),
        `quiz_${cmd}_usage`
      );
    }

    const quiz = await getQuizById(qid);
    if (!quiz) {
      return await replyCard(
        formatQuizBox('QUIZ NOT FOUND', [`🔍 Quiz ID <code>#${escapeHtml(qid)}</code> not found.`], '404'),
        `quiz_${cmd}_not_found`
      );
    }

    const allowedMgr = await verifyQuizManagePermission({ quiz, userId, username: from?.username });
    if (!allowedMgr) {
      return await replyCard(
        formatQuizBox('PERMISSION DENIED', [`🔒 Only the quiz creator or a Platform Admin can manage group access for Quiz #${quiz.id}.`], '403'),
        `quiz_${cmd}_denied`
      );
    }

    const targetChatId = targetRaw.toLowerCase() === 'here' ? chatIdStr : targetRaw;
    if (!/^-?\d{5,20}$/.test(targetChatId)) {
      return await replyCard(
        formatQuizBox('INVALID CHAT ID', [`⚠️ Provide a valid Telegram numeric chat ID or run with <code>here</code> inside a group.`], 'ERROR'),
        `quiz_${cmd}_bad_chat`
      );
    }

    if (cmd === 'add') {
      quiz.isPaid = true;
      quiz.allowedGroupIds = Array.from(new Set([...quiz.allowedGroupIds, targetChatId]));
      quiz.updatedAt = new Date().toISOString();
      await saveQuizRecord(quiz);
      return await replyCard(
        formatQuizBox(
          'PAID GROUP ACCESS GRANTED',
          [
            `📝 <b>Quiz:</b> ${escapeHtml(quiz.title)} (<code>#${quiz.id}</code>)`,
            `✅ <b>Authorized Group:</b> <code>${escapeHtml(targetChatId)}</code>`,
            `📊 <b>Total Authorized Groups:</b> <b>${quiz.allowedGroupIds.length}</b>`,
          ],
          'ACCESS ADDED 💎'
        ),
        `quiz_add:${quiz.id}`
      );
    }

    quiz.allowedGroupIds = quiz.allowedGroupIds.filter((id) => id !== targetChatId);
    quiz.updatedAt = new Date().toISOString();
    await saveQuizRecord(quiz);
    return await replyCard(
      formatQuizBox(
        'PAID GROUP ACCESS REVOKED',
        [
          `📝 <b>Quiz:</b> ${escapeHtml(quiz.title)} (<code>#${quiz.id}</code>)`,
          `🚫 <b>Removed Group:</b> <code>${escapeHtml(targetChatId)}</code>`,
          `📊 <b>Remaining Authorized Groups:</b> <b>${quiz.allowedGroupIds.length}</b>`,
        ],
        'ACCESS REVOKED'
      ),
      `quiz_rem:${quiz.id}`
    );
  }

  if (cmd === 'setpromo') {
    const firstArg = (params.args[0] || '').replace(/^#|^qz_/i, '').trim();
    if (!firstArg || !/^\d+$/.test(firstArg)) {
      return { handled: false, failed: false, reason: 'quiz_setpromo_fallthrough', command: cmd };
    }
    const quiz = await getQuizById(firstArg);
    if (!quiz) {
      return { handled: false, failed: false, reason: 'quiz_setpromo_not_found_fallthrough', command: cmd };
    }
    if (!(await verifyQuizManagePermission({ quiz, userId, username: from?.username }))) {
      return await replyCard(
        formatQuizBox('PERMISSION DENIED', [`🔒 Only Quiz #${quiz.id} owner or admin can set its promo message.`], '403'),
        'quiz_setpromo_denied'
      );
    }
    const promoText = params.args.slice(1).join(' ').trim();
    if (!promoText) {
      return await replyCard(
        formatQuizBox('USAGE', [`📣 <code>/setpromo ${quiz.id} &lt;promotional message&gt;</code>`], 'USAGE'),
        'quiz_setpromo_usage'
      );
    }
    quiz.promoText = promoText.slice(0, 300);
    quiz.updatedAt = new Date().toISOString();
    await saveQuizRecord(quiz);
    return await replyCard(
      formatQuizBox(
        'QUIZ PROMO MESSAGE UPDATED',
        [
          `🆔 <b>Quiz:</b> <code>#${quiz.id}</code> (${escapeHtml(quiz.title)})`,
          `📣 <b>Promo Text:</b> ${escapeHtml(quiz.promoText)}`,
        ],
        'SAVED ✅'
      ),
      `quiz_setpromo:${quiz.id}`
    );
  }

  // ------------------------------------------------------------
  // 8. BRANDING COMMANDS (/setlogo, /setwatermark, /mybranding, /dellogo, /delwatermark, /clearbranding)
  // ------------------------------------------------------------
  if (cmd === 'setlogo') {
    const replyPhoto = msg.reply_to_message?.photo;
    const msgPhoto = msg.photo;
    const photoArr = (msgPhoto && msgPhoto.length > 0 ? msgPhoto : replyPhoto) || [];
    const doc = msg.document || msg.reply_to_message?.document;
    const fileId =
      photoArr.length > 0
        ? photoArr[photoArr.length - 1]?.file_id
        : doc?.mime_type?.startsWith('image/')
        ? doc.file_id
        : undefined;

    if (!fileId) {
      return await replyCard(
        formatQuizBox(
          'SET QUIZ BRAND LOGO',
          [
            `🖼️ Reply to a photo/image with <code>/setlogo [Optional Institute Name]</code>`,
            `That real image will be embedded inside your generated Test Series &amp; Result PDFs!`,
          ],
          'IMAGE REQUIRED 🖼️'
        ),
        'quiz_setlogo_missing_photo'
      );
    }
    const branding = await getUserQuizBranding(userIdStr);
    branding.logoFileId = fileId;
    if (params.rawArgsText.trim()) {
      branding.instituteName = params.rawArgsText.trim().slice(0, 64);
    }
    await saveUserQuizBranding(branding);
    return await replyCard(
      formatQuizBox(
        'BRAND LOGO SAVED',
        [
          `🖼️ Custom logo saved for your Test Series &amp; Result PDFs!`,
          branding.instituteName ? `🏛️ <b>Institute:</b> ${escapeHtml(branding.instituteName)}` : false,
        ],
        'LOGO SAVED ✅'
      ),
      'quiz_setlogo_ok'
    );
  }

  if (cmd === 'setwatermark') {
    const wm = params.rawArgsText.trim();
    if (!wm) {
      return await replyCard(
        formatQuizBox('USAGE', [`💧 <code>/setwatermark &lt;Institute / Channel Watermark Text&gt;</code>`], 'USAGE'),
        'quiz_setwatermark_usage'
      );
    }
    const branding = await getUserQuizBranding(userIdStr);
    branding.watermarkText = wm.slice(0, 48);
    await saveUserQuizBranding(branding);
    return await replyCard(
      formatQuizBox('WATERMARK SAVED', [`💧 PDF Watermark set to: <b>${escapeHtml(branding.watermarkText)}</b>`], 'SAVED ✅'),
      'quiz_setwatermark_ok'
    );
  }

  if (cmd === 'mybranding') {
    const b = await getUserQuizBranding(userIdStr);
    return await replyCard(
      formatQuizBox(
        'MY PDF & QUIZ BRANDING',
        [
          `🏛️ <b>Institute Name:</b> ${escapeHtml(b.instituteName || 'KRISH QUIZ ACADEMY (Default)')}`,
          `🖼️ <b>Logo Image:</b> ${b.logoFileId ? 'Configured ✅' : 'Not set (reply to photo with /setlogo)'}`,
          `💧 <b>Watermark:</b> ${b.watermarkText ? `<code>${escapeHtml(b.watermarkText)}</code>` : 'None'}`,
          `🎨 <b>Highlight Color:</b> <code>${escapeHtml(b.defaultColor || 'blue')}</code>`,
          '',
          `💡 Manage: <code>/setlogo</code> · <code>/setwatermark</code> · <code>/dellogo</code> · <code>/delwatermark</code> · <code>/clearbranding</code>`,
        ],
        'BRANDING STUDIO 🎨'
      ),
      'quiz_mybranding'
    );
  }

  if (cmd === 'dellogo' || cmd === 'delwatermark' || cmd === 'clearbranding') {
    const b = await getUserQuizBranding(userIdStr);
    if (cmd === 'dellogo') delete b.logoFileId;
    else if (cmd === 'delwatermark') delete b.watermarkText;
    else {
      delete b.logoFileId;
      delete b.watermarkText;
      delete b.instituteName;
      delete b.defaultColor;
    }
    await saveUserQuizBranding(b);
    return await replyCard(
      formatQuizBox(
        'BRANDING UPDATED',
        [
          cmd === 'dellogo'
            ? '🗑️ Removed custom PDF logo.'
            : cmd === 'delwatermark'
            ? '🗑️ Removed custom PDF watermark.'
            : '🗑️ Cleared all custom PDF branding.',
        ],
        'CLEARED ✅'
      ),
      `quiz_${cmd}`
    );
  }

  // ------------------------------------------------------------
  // 9. TEST SERIES & MOCK TEST PDF (/testseries, /tsr, /mocktest)
  // ------------------------------------------------------------
  if (cmd === 'testseries' || cmd === 'tsr' || cmd === 'mocktest') {
    const { positional, flags } = parseQuizFlagTokens(params.rawArgsText);
    const quizId = (positional[0] || '').replace(/^#|^qz_/i, '').trim();
    if (!quizId) {
      return await replyCard(
        formatQuizBox(
          `${cmd.toUpperCase()} PDF GENERATOR`,
          [
            `💡 <b>Usage:</b> <code>/${cmd} &lt;QUIZ_ID&gt; [--inline|--keyonly] [--shuffle] [--color=blue|gold|rose|emerald|purple] [--hi|--en] [--title=Name] [--inst=Academy]</code>`,
            `📄 Generates a real binary PDF test paper with tables, math formatting, watermarks &amp; brand logo!`,
          ],
          'USAGE 📄'
        ),
        `quiz_${cmd}_usage`
      );
    }

    const quiz = await getQuizById(quizId);
    if (!quiz) {
      return await replyCard(
        formatQuizBox('QUIZ NOT FOUND', [`🔍 Quiz ID <code>#${escapeHtml(quizId)}</code> does not exist.`], '404'),
        `quiz_${cmd}_not_found`
      );
    }

    const access = await checkPaidQuizAccessForChat({ quiz, chatId: chat.id, userId, username: from?.username });
    if (!access.allowed) {
      return await replyCard(
        formatQuizBox('PAID QUIZ LOCKED', [`🔒 ${escapeHtml(access.reason || 'Access denied.')}`], 'LOCKED 💎'),
        `quiz_${cmd}_denied`
      );
    }

    const branding = await getUserQuizBranding(userIdStr);
    const wordFilters = await getUserWordFilterList(userIdStr);
    const filteredQuiz: QuizRecord = {
      ...quiz,
      questions: applyWordFiltersToQuestions(quiz.questions, wordFilters),
    };

    let logoBuf: Buffer | undefined;
    if (branding.logoFileId) {
      const dl = await downloadTelegramFileBuffer(branding.logoFileId, 2 * 1024 * 1024).catch(() => null);
      if (dl?.ok) logoBuf = dl.buffer;
    }

    const colorArg = String(flags.color || branding.defaultColor || 'blue').toLowerCase();
    const highlightColor: PdfHighlightColor = ['blue', 'gold', 'rose', 'emerald', 'purple'].includes(colorArg)
      ? (colorArg as PdfHighlightColor)
      : 'blue';
    const answerMode = flags.inline ? 'inline' : 'key_only';
    const shuffle = Boolean(flags.shuffle);
    const languageLabel = flags.hi ? 'HINDI (HI)' : flags.en ? 'ENGLISH (EN)' : quiz.language.toUpperCase();
    const titleOverride = typeof flags.title === 'string' ? flags.title : undefined;
    const instituteName = typeof flags.inst === 'string' ? flags.inst : branding.instituteName;

    const pdfBuf = await generateQuizPdfBuffer({
      quiz: filteredQuiz,
      titleOverride,
      instituteName,
      highlightColor,
      answerMode,
      shuffle,
      watermarkText: branding.watermarkText,
      logoBuffer: logoBuf,
      languageLabel,
    });

    const filename = `KRISH_${cmd.toUpperCase()}_Quiz_${quiz.id}.pdf`;
    const sentDoc = await sendTelegramDocument({
      chatId: chat.id,
      documentBuffer: pdfBuf,
      filename,
      mimeType: 'application/pdf',
      replyToMessageId: msg.message_id,
      caption: [
        `📄 <b>${escapeHtml(titleOverride || quiz.title)}</b>`,
        `🆔 Quiz #${quiz.id} · Mode: <b>${answerMode === 'inline' ? 'Inline Answers' : 'Answer Key Table'}</b> · Shuffled: <b>${shuffle ? 'Yes' : 'No'}</b>`,
        instituteName ? `🏛️ ${escapeHtml(instituteName)}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
    });

    return {
      handled: sentDoc.ok,
      failed: !sentDoc.ok,
      reason: sentDoc.ok ? `quiz_${cmd}_pdf_sent` : `quiz_${cmd}_pdf_failed`,
      command: cmd,
      replyMessageId: sentDoc.ok ? sentDoc.messageId : undefined,
    };
  }

  // ------------------------------------------------------------
  // 10. AI KEYS & AI QUIZ SYSTEM (/setkey, /mykeys, /delkey, /aiquiz)
  // ------------------------------------------------------------
  if (cmd === 'setkey') {
    const provider = (params.args[0] || '').toLowerCase() as QuizProvider;
    const rawKey = params.args.slice(1).join('').trim();
    if ((provider !== 'gemini' && provider !== 'groq') || !rawKey) {
      return await replyCard(
        formatQuizBox(
          'CONFIGURE AI PROVIDER KEY',
          [
            `🔑 <b>Supported Providers:</b> <code>gemini</code> · <code>groq</code>`,
            `💡 <b>Usage:</b> <code>/setkey gemini YOUR_KEY</code> or <code>/setkey groq YOUR_KEY</code>`,
            `🔒 Keys are encrypted server-side (AES-256-GCM) and never shown in plaintext.`,
          ],
          'VAULT 🔐'
        ),
        'quiz_setkey_usage'
      );
    }

    if (isGroup && msg.message_id) {
      await deleteTelegramMessage({ chatId: chat.id, messageId: msg.message_id }).catch(() => {});
    }

    try {
      const { masked } = await setUserQuizApiKey(userIdStr, provider, rawKey);
      return await replyCard(
        formatQuizBox(
          'AI API KEY SAVED SECURELY',
          [
            `🔌 <b>Provider:</b> <b>${provider.toUpperCase()}</b>`,
            `🔐 <b>Stored Key:</b> <code>${escapeHtml(masked)}</code> (AES-256-GCM Encrypted)`,
            `💡 Now run <code>/aiquiz &lt;topic&gt;</code> to generate quizzes!`,
          ],
          'ENCRYPTED 🔒'
        ),
        `quiz_setkey_${provider}`
      );
    } catch (err) {
      return await replyCard(
        formatQuizBox('INVALID KEY', [`❌ ${escapeHtml(err instanceof Error ? err.message : String(err))}`], 'ERROR'),
        'quiz_setkey_invalid'
      );
    }
  }

  if (cmd === 'mykeys') {
    const keys = await getUserQuizApiKeysMeta(userIdStr);
    return await replyCard(
      formatQuizBox(
        'MY STORED AI KEYS',
        [
          ...(keys.length > 0
            ? keys.map(
                (k) =>
                  `🔌 <b>${k.provider.toUpperCase()}:</b> <code>${escapeHtml(k.masked)}</code> (Updated ${k.updatedAt.slice(0, 10)})`
              )
            : ['<i>No personal AI keys stored. Add one with /setkey gemini &lt;key&gt; or /setkey groq &lt;key&gt;.</i>']),
          '',
          `🔒 <i>Raw keys are never displayed or exposed. Use <code>/delkey provider</code> to remove.</i>`,
        ],
        `${keys.length} CONFIGURED 🔐`
      ),
      'quiz_mykeys'
    );
  }

  if (cmd === 'delkey') {
    const provider = (params.args[0] || '').toLowerCase() as QuizProvider;
    if (provider !== 'gemini' && provider !== 'groq') {
      return await replyCard(
        formatQuizBox('USAGE', [`💡 <code>/delkey gemini</code> or <code>/delkey groq</code>`], 'USAGE'),
        'quiz_delkey_usage'
      );
    }
    const removed = await deleteUserQuizApiKey(userIdStr, provider);
    return await replyCard(
      formatQuizBox(
        removed ? 'API KEY DELETED' : 'KEY NOT FOUND',
        [
          removed
            ? `🗑️ Removed your encrypted <b>${provider.toUpperCase()}</b> API key.`
            : `ℹ️ You have no stored key for <b>${provider.toUpperCase()}</b>.`,
        ],
        removed ? 'REMOVED ✅' : 'NONE'
      ),
      `quiz_delkey_${provider}`
    );
  }

  if (cmd === 'aiquiz') {
    const { positional, flags } = parseQuizFlagTokens(params.rawArgsText);
    const topic = positional.join(' ').trim();
    if (!topic) {
      return await replyCard(
        formatQuizBox(
          'AI QUIZ GENERATOR',
          [
            `🤖 <b>Usage:</b> <code>/aiquiz &lt;topic&gt; [--count=5] [--provider=gemini|groq] [--lang=en|hi]</code>`,
            `Example: <code>/aiquiz Indian Polity --count=5 --lang=en</code>`,
          ],
          'AI STUDIO 🤖'
        ),
        'quiz_aiquiz_usage'
      );
    }

    const count = Math.max(1, Math.min(20, Number(flags.count || 5) || 5));
    const provRaw = typeof flags.provider === 'string' ? flags.provider.toLowerCase() : undefined;
    const provider = provRaw === 'gemini' || provRaw === 'groq' ? (provRaw as QuizProvider) : undefined;
    const langRaw = String(flags.lang || (flags.hi ? 'hi' : 'en')).toLowerCase();
    const language: 'en' | 'hi' | 'bilingual' =
      langRaw === 'hi' ? 'hi' : langRaw === 'bilingual' ? 'bilingual' : 'en';

    const gen = await generateAiQuizQuestions({
      userId: userIdStr,
      topic,
      count,
      language,
      provider,
    });

    if (!gen.ok) {
      return await replyCard(
        formatQuizBox(
          'AI QUIZ GENERATION FAILED',
          [
            `❌ ${escapeHtml(gen.error)}`,
            `💡 Configure a working key with <code>/setkey gemini YOUR_KEY</code> or <code>/setkey groq YOUR_KEY</code>.`,
          ],
          'FAILED ⚠️'
        ),
        'quiz_aiquiz_failed'
      );
    }

    const wordFilters = await getUserWordFilterList(userIdStr);
    const cleanQuestions = applyWordFiltersToQuestions(gen.questions, wordFilters);
    const newId = await allocateNextQuizId();
    const nowIso = new Date().toISOString();
    const quiz: QuizRecord = {
      id: newId,
      title: gen.title,
      description: `AI-generated quiz on "${topic}" via ${gen.provider.toUpperCase()}`,
      category: topic.slice(0, 32),
      language,
      timerSeconds: Math.max(5, Math.min(300, Number(flags.timer || 20) || 20)),
      negativeMark: Math.max(0, Math.min(2, Number(flags.neg || 0.25) || 0.25)),
      isPublic: !flags.priv,
      isPaid: false,
      priceCoins: 0,
      priceStars: 0,
      allowedGroupIds: [],
      creatorTelegramId: userIdStr,
      creatorName: actorName,
      questions: cleanQuestions,
      totalAttempts: 0,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    await saveQuizRecord(quiz);

    return await replyCard(
      formatQuizBox(
        `AI QUIZ GENERATED (${gen.provider.toUpperCase()})`,
        [
          ...buildQuizDetailsLines(quiz),
          '',
          `▶️ Tap <b>Start Quiz</b> or run <code>/start ${quiz.id}</code>!`,
        ],
        `QUIZ #${quiz.id} 🤖`
      ),
      `quiz_aiquiz_saved:${quiz.id}`,
      buildQuizCardMarkup(quiz)
    );
  }

  // ------------------------------------------------------------
  // 11. WORD FILTERS (/remove, /mywords, /clearlist)
  // ------------------------------------------------------------
  if (cmd === 'remove') {
    const wordsToAdd = params.args.map((a) => a.trim().toLowerCase()).filter(Boolean);
    if (wordsToAdd.length === 0) {
      return await replyCard(
        formatQuizBox(
          'QUIZ WORD FILTER',
          [
            `🧹 <b>Usage:</b> <code>/remove word1 word2 ...</code>`,
            `Strips unwanted words/watermarks from your quiz runs and PDFs.`,
          ],
          'USAGE'
        ),
        'quiz_remove_usage'
      );
    }
    const current = await getUserWordFilterList(userIdStr);
    const merged = Array.from(new Set([...current, ...wordsToAdd]));
    await setUserWordFilterList(userIdStr, merged);
    return await replyCard(
      formatQuizBox(
        'WORD FILTERS UPDATED',
        [
          `🧹 Added <b>${wordsToAdd.length}</b> word(s) to your personal quiz filter.`,
          `📋 Total active filtered words: <b>${merged.length}</b>`,
        ],
        'UPDATED ✅'
      ),
      'quiz_remove_added'
    );
  }

  if (cmd === 'mywords') {
    const words = await getUserWordFilterList(userIdStr);
    return await replyCard(
      formatQuizBox(
        'MY QUIZ WORD FILTERS',
        [
          ...(words.length > 0
            ? [words.map((w) => `<code>${escapeHtml(w)}</code>`).join(' · ')]
            : ['<i>Your word filter list is empty. Add words with /remove word1 word2.</i>']),
        ],
        `${words.length} WORDS 🧹`
      ),
      'quiz_mywords'
    );
  }

  if (cmd === 'clearlist') {
    await setUserWordFilterList(userIdStr, []);
    return await replyCard(
      formatQuizBox('WORD FILTER LIST CLEARED', [`🗑️ Removed all words from your quiz filter list.`], 'CLEARED ✅'),
      'quiz_clearlist'
    );
  }

  // ------------------------------------------------------------
  // 12. BATCH SYSTEM (/batch, /createbatch, /searchbatch)
  // ------------------------------------------------------------
  if (cmd === 'createbatch') {
    const raw = params.rawArgsText.trim();
    if (!raw) {
      return await replyCard(
        formatQuizBox(
          'CREATE QUIZ BATCH',
          [`💡 <b>Usage:</b> <code>/createbatch SSC Foundation | 101 102 103</code>`],
          'USAGE'
        ),
        'quiz_createbatch_usage'
      );
    }
    const [titlePart, idsPart] = raw.split('|').map((s) => s.trim());
    const batchTitle = titlePart?.slice(0, 80) || 'Study Batch';
    const candidateIds = (idsPart || '')
      .split(/[\s,]+/)
      .map((s) => s.replace(/^#/, '').trim())
      .filter(Boolean);

    const verifiedIds: string[] = [];
    for (const qid of candidateIds) {
      const q = await getQuizById(qid);
      if (q) verifiedIds.push(q.id);
    }

    const batchId = `B${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    const nowIso = new Date().toISOString();
    const batch: QuizBatchRecord = {
      id: batchId,
      title: batchTitle,
      description: `Collection of ${verifiedIds.length} verified quiz(zes)`,
      creatorTelegramId: userIdStr,
      creatorName: actorName,
      quizIds: verifiedIds,
      isPublic: true,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    await setSettingJson(`${QUIZ_BATCH_PREFIX}${batchId}`, batch);
    return await replyCard(
      formatQuizBox(
        'BATCH CREATED',
        [
          `📦 <b>Batch ID:</b> <code>${batch.id}</code>`,
          `📚 <b>Title:</b> ${escapeHtml(batch.title)}`,
          `🎯 <b>Quizzes:</b> ${verifiedIds.length > 0 ? verifiedIds.map((i) => `<code>#${i}</code>`).join(', ') : 'None yet'}`,
          `💡 Add quizzes anytime: <code>/batch add ${batch.id} &lt;QUIZ_ID&gt;</code>`,
        ],
        `BATCH #${batch.id} 📦`
      ),
      `quiz_batch_created:${batch.id}`
    );
  }

  if (cmd === 'batch') {
    const sub = (params.args[0] || '').trim();
    if (sub.toLowerCase() === 'add' && params.args[1] && params.args[2]) {
      const bId = params.args[1].toUpperCase();
      const qId = params.args[2].replace(/^#/, '').trim();
      const [batch, quiz] = await Promise.all([
        getSettingJson<QuizBatchRecord>(`${QUIZ_BATCH_PREFIX}${bId}`),
        getQuizById(qId),
      ]);
      if (!batch) {
        return await replyCard(formatQuizBox('BATCH NOT FOUND', [`🔍 Batch <code>${escapeHtml(bId)}</code> not found.`], '404'), 'quiz_batch_404');
      }
      if (batch.creatorTelegramId !== userIdStr) {
        return await replyCard(formatQuizBox('PERMISSION DENIED', [`🔒 Only the batch creator can add quizzes.`], '403'), 'quiz_batch_denied');
      }
      if (!quiz) {
        return await replyCard(formatQuizBox('QUIZ NOT FOUND', [`🔍 Quiz <code>#${escapeHtml(qId)}</code> not found.`], '404'), 'quiz_batch_q404');
      }
      batch.quizIds = Array.from(new Set([...batch.quizIds, quiz.id]));
      batch.updatedAt = new Date().toISOString();
      await setSettingJson(`${QUIZ_BATCH_PREFIX}${batch.id}`, batch);
      return await replyCard(
        formatQuizBox(
          'QUIZ ADDED TO BATCH',
          [`📦 <b>${escapeHtml(batch.title)}</b> (<code>${batch.id}</code>) now contains <b>${batch.quizIds.length}</b> quiz(zes).`],
          'UPDATED ✅'
        ),
        'quiz_batch_added'
      );
    }

    if (sub) {
      const batch = await getSettingJson<QuizBatchRecord>(`${QUIZ_BATCH_PREFIX}${sub.toUpperCase()}`);
      if (!batch) {
        return await replyCard(formatQuizBox('BATCH NOT FOUND', [`🔍 Batch <code>${escapeHtml(sub)}</code> not found.`], '404'), 'quiz_batch_view_404');
      }
      const quizLines: string[] = [];
      for (const qid of batch.quizIds.slice(0, 15)) {
        const q = await getQuizById(qid);
        quizLines.push(q ? `• <code>/start ${q.id}</code> — <b>${escapeHtml(q.title)}</b> (${q.questions.length} Qs)` : `• <code>#${qid}</code> (deleted)`);
      }
      return await replyCard(
        formatQuizBox(
          `BATCH: ${batch.title}`,
          [
            `📦 <b>ID:</b> <code>${batch.id}</code> · <b>By:</b> ${escapeHtml(batch.creatorName)}`,
            `🎯 <b>Quizzes (${batch.quizIds.length}):</b>`,
            ...(quizLines.length > 0 ? quizLines : ['<i>Empty batch.</i>']),
          ],
          'BATCH VIEW 📦'
        ),
        `quiz_batch_view:${batch.id}`
      );
    }

    const mine = (await listSettingsByPrefix<QuizBatchRecord>(QUIZ_BATCH_PREFIX, 80))
      .map((r) => r.value)
      .filter((b) => b.creatorTelegramId === userIdStr);
    return await replyCard(
      formatQuizBox(
        'MY QUIZ BATCHES',
        [
          ...(mine.length > 0
            ? mine.map((b, i) => `${i + 1}. <code>${b.id}</code> <b>${escapeHtml(b.title)}</b> — ${b.quizIds.length} quiz(zes)`)
            : ['<i>No batches yet. Create one with /createbatch Batch Name | 101 102</i>']),
        ],
        `${mine.length} BATCHES 📦`
      ),
      'quiz_batch_list'
    );
  }

  if (cmd === 'searchbatch') {
    const term = params.rawArgsText.trim().toLowerCase();
    if (!term) {
      return await replyCard(
        formatQuizBox('USAGE', [`🔍 <code>/searchbatch &lt;term&gt;</code>`], 'USAGE'),
        'quiz_searchbatch_usage'
      );
    }
    const all = await listSettingsByPrefix<QuizBatchRecord>(QUIZ_BATCH_PREFIX, 150);
    const hits = all
      .map((r) => r.value)
      .filter((b) => b.isPublic && (b.title.toLowerCase().includes(term) || b.id.toLowerCase() === term))
      .slice(0, 10);
    return await replyCard(
      formatQuizBox(
        `BATCH SEARCH: "${term.slice(0, 24)}"`,
        [
          ...(hits.length > 0
            ? hits.map((b, i) => `${i + 1}. <code>/batch ${b.id}</code> — <b>${escapeHtml(b.title)}</b> (${b.quizIds.length} quizzes)`)
            : ['🔍 No public quiz batches matched your search.']),
        ],
        `${hits.length} FOUND 🔍`
      ),
      'quiz_searchbatch'
    );
  }

  // ------------------------------------------------------------
  // 13. QUIZ RUNNER COMMANDS (/start ID, /pause, /resume, /stop, /slow, /fast, /normal, /leaderboard)
  // ------------------------------------------------------------
  if (cmd === 'start') {
    const rawId = (params.args[0] || '').replace(/^qz_/i, '').replace(/^#/, '').trim();
    if (!rawId || !/^\d+$/.test(rawId)) {
      return { handled: false, failed: false, reason: 'quiz_start_fallthrough', command: cmd };
    }
    const quiz = await getQuizById(rawId);
    if (!quiz) {
      return { handled: false, failed: false, reason: 'quiz_start_not_found_fallthrough', command: cmd };
    }
    const access = await checkPaidQuizAccessForChat({ quiz, chatId: chat.id, userId, username: from?.username });
    if (!access.allowed) {
      return await replyCard(
        formatQuizBox(
          'PAID QUIZ ACCESS REQUIRED',
          [
            `💎 <b>${escapeHtml(quiz.title)}</b> (<code>#${quiz.id}</code>) is a Paid Quiz.`,
            quiz.promoText ? `📣 ${escapeHtml(quiz.promoText)}` : false,
            `💡 Unlock using coins or ask an admin to grant group access with <code>/add ${quiz.id} here</code>.`,
          ],
          'LOCKED 💎'
        ),
        'quiz_start_paid_denied',
        buildQuizCardMarkup(quiz, true)
      );
    }

    const useInline = !params.args.includes('--poll');
    const started = await startQuizSessionInChat({
      quiz,
      chatId: chat.id,
      chatTitle: chat.title || chatIdStr,
      startedBy: from || { id: userId, first_name: actorName },
      mode: 'timed',
      useInlineButtons: useInline,
    });
    if (!started.ok) {
      return await replyCard(formatQuizBox('QUIZ BUSY', [`⚠️ ${escapeHtml(started.error)}`], 'BUSY'), 'quiz_start_busy');
    }
    return {
      handled: true,
      failed: false,
      reason: `quiz_started:${quiz.id}`,
      command: 'start',
    };
  }

  if (cmd === 'pause' || cmd === 'resume' || cmd === 'stop' || cmd === 'slow' || cmd === 'fast' || cmd === 'normal') {
    const session = await getActiveQuizRunnerSession(chatIdStr);
    if (!session) {
      if (cmd === 'slow' || cmd === 'fast' || cmd === 'normal') {
        return await replyCard(
          formatQuizBox(
            'NO ACTIVE QUIZ SESSION',
            [`ℹ️ Start a quiz first with <code>/start &lt;QUIZ_ID&gt;</code>, then adjust speed with <code>/${cmd}</code>.`],
            'IDLE ⏱️'
          ),
          `quiz_${cmd}_idle`
        );
      }
      return { handled: false, failed: false, reason: `quiz_${cmd}_no_active_session`, command: cmd };
    }

    const canCtrl =
      userIdStr === session.startedByTelegramId ||
      (await verifyGroupAdminForQuizSchedule({
        chatId: chat.id,
        userId,
        username: from?.username,
        senderChatId: msg.sender_chat?.id,
      }));
    if (!canCtrl) {
      return await replyCard(
        formatQuizBox('PERMISSION DENIED', [`🔒 Only the Quiz host or a Group Admin can run <code>/${cmd}</code>.`], '403'),
        `quiz_${cmd}_denied`
      );
    }

    if (cmd === 'pause') {
      const t = activeQuizTimers.get(chatIdStr);
      if (t) {
        clearTimeout(t);
        activeQuizTimers.delete(chatIdStr);
      }
      session.status = 'paused';
      session.updatedAt = new Date().toISOString();
      await saveQuizRunnerSession(session);
      return await replyCard(
        formatQuizBox(
          'QUIZ PAUSED',
          [
            `⏸️ Paused <b>${escapeHtml(session.quizTitle)}</b> at Question <b>${session.currentIndex + 1}/${session.questions.length}</b>.`,
            `▶️ Run <code>/resume</code> to continue or <code>/stop</code> to end &amp; score.`,
          ],
          'PAUSED ⏸️'
        ),
        'quiz_paused'
      );
    }

    if (cmd === 'resume') {
      if (session.status !== 'paused') {
        return await replyCard(
          formatQuizBox('QUIZ ALREADY RUNNING', [`▶️ Quiz is already active at Question ${session.currentIndex + 1}.`], 'RUNNING'),
          'quiz_resume_already'
        );
      }
      session.status = 'running';
      session.currentIndex += 1;
      await dispatchQuestionForSession(session);
      return { handled: true, failed: false, reason: 'quiz_resumed', command: 'resume' };
    }

    if (cmd === 'stop') {
      await finalizeQuizRunnerSession(session, 'stopped');
      return { handled: true, failed: false, reason: 'quiz_stopped', command: 'stop' };
    }

    const newTimer = cmd === 'slow' ? 45 : cmd === 'fast' ? 10 : 20;
    session.timerSeconds = newTimer;
    session.updatedAt = new Date().toISOString();
    await saveQuizRunnerSession(session);
    return await replyCard(
      formatQuizBox(
        `QUIZ SPEED SET TO ${cmd.toUpperCase()}`,
        [`⏱️ Question timer updated to <b>${newTimer}s</b> for <b>${escapeHtml(session.quizTitle)}</b>.`],
        `${newTimer}s TIMER ⏱️`
      ),
      `quiz_speed_${cmd}`
    );
  }

  if (cmd === 'leaderboard') {
    const arg0 = (params.args[0] || '').replace(/^#|^qz_/i, '').trim();
    const active = await getActiveQuizRunnerSession(chatIdStr);
    if (arg0 && /^\d+$/.test(arg0)) {
      const q = await getQuizById(arg0);
      if (q) {
        return await replyCard(await buildQuizLeadersCard(q.id), `quiz_leaderboard:${q.id}`);
      }
    }
    if (active && (!arg0 || arg0.toLowerCase() === 'quiz')) {
      const list = Object.values(active.participants).sort((a, b) => b.score - a.score).slice(0, 10);
      return await replyCard(
        formatQuizBox(
          `LIVE QUIZ LEADERBOARD — #${active.quizId}`,
          [
            `📝 <b>${escapeHtml(active.quizTitle)}</b> (Q${active.currentIndex + 1}/${active.questions.length})`,
            '',
            ...(list.length > 0
              ? list.map((p, i) => `${i + 1}. <b>${escapeHtml(p.name)}</b> — <b>${p.score.toFixed(2)} pts</b> (${p.correct}✅/${p.wrong}❌)`)
              : ['<i>Waiting for first answers...</i>']),
          ],
          'LIVE TOP 10 🏆'
        ),
        'quiz_live_leaderboard'
      );
    }
    return { handled: false, failed: false, reason: 'quiz_leaderboard_fallthrough', command: cmd };
  }

  // ------------------------------------------------------------
  // 14. RESULT REPORTS & TRANSLATION (/html, /pdf, /trans)
  // ------------------------------------------------------------
  if (cmd === 'html' || cmd === 'pdf') {
    const argId = (params.args[0] || '').replace(/^#|^qz_/i, '').trim();
    let attempt: QuizAttemptRecord | null = null;
    if (argId && /^\d+$/.test(argId)) {
      const attempts = await getAttemptsForQuiz(argId);
      attempt = attempts[0] || null;
    } else {
      attempt = await getSettingJson<QuizAttemptRecord>(`krish_quiz_last_attempt:${chatIdStr}`);
    }

    const quiz = attempt ? await getQuizById(attempt.quizId) : argId ? await getQuizById(argId) : null;
    if (!attempt && !quiz) {
      return await replyCard(
        formatQuizBox(
          `NO REPORT DATA FOUND`,
          [`ℹ️ Play a quiz first or pass a Quiz ID: <code>/${cmd} &lt;QUIZ_ID&gt;</code>.`],
          'NO DATA'
        ),
        `quiz_${cmd}_no_data`
      );
    }

    const branding = await getUserQuizBranding(userIdStr);
    if (cmd === 'html') {
      const effectiveAttempt: QuizAttemptRecord = attempt || {
        attemptId: `preview_${Date.now()}`,
        quizId: quiz!.id,
        quizTitle: quiz!.title,
        chatId: chatIdStr,
        chatTitle: chat.title || chatIdStr,
        startedByTelegramId: userIdStr,
        startedAt: quiz!.createdAt,
        endedAt: quiz!.updatedAt,
        timerSeconds: quiz!.timerSeconds,
        negativeMark: quiz!.negativeMark,
        totalQuestions: quiz!.questions.length,
        participants: [],
      };
      const htmlContent = generateQuizResultHtmlReport({
        attempt: effectiveAttempt,
        quiz,
        instituteName: branding.instituteName,
      });
      const doc = await sendTelegramDocument({
        chatId: chat.id,
        documentBuffer: Buffer.from(htmlContent, 'utf8'),
        filename: `KRISH_Report_${effectiveAttempt.quizId}.html`,
        mimeType: 'text/html',
        replyToMessageId: msg.message_id,
        caption: `🌐 <b>HTML Report</b> — ${escapeHtml(effectiveAttempt.quizTitle)}`,
      });
      return { handled: doc.ok, failed: !doc.ok, reason: 'quiz_html_sent', command: 'html', replyMessageId: doc.ok ? doc.messageId : undefined };
    }

    let logoBuf: Buffer | undefined;
    if (branding.logoFileId) {
      const dl = await downloadTelegramFileBuffer(branding.logoFileId, 2 * 1024 * 1024).catch(() => null);
      if (dl?.ok) logoBuf = dl.buffer;
    }
    const pdfBuffer = attempt
      ? await generateQuizResultPdfBuffer({
          attempt,
          instituteName: branding.instituteName,
          watermarkText: branding.watermarkText,
          highlightColor: branding.defaultColor || 'purple',
          logoBuffer: logoBuf,
        })
      : await generateQuizPdfBuffer({
          quiz: quiz!,
          instituteName: branding.instituteName,
          watermarkText: branding.watermarkText,
          highlightColor: branding.defaultColor || 'blue',
          logoBuffer: logoBuf,
        });

    const doc = await sendTelegramDocument({
      chatId: chat.id,
      documentBuffer: pdfBuffer,
      filename: `KRISH_Report_${attempt ? attempt.quizId : quiz!.id}.pdf`,
      mimeType: 'application/pdf',
      replyToMessageId: msg.message_id,
      caption: `📄 <b>PDF Report</b> — ${escapeHtml(attempt ? attempt.quizTitle : quiz!.title)}`,
    });
    return { handled: doc.ok, failed: !doc.ok, reason: 'quiz_pdf_sent', command: 'pdf', replyMessageId: doc.ok ? doc.messageId : undefined };
  }

  if (cmd === 'trans') {
    const code = (params.args[0] || '').trim().toLowerCase();
    let qid = (params.args[1] || '').replace(/^#|^qz_/i, '').trim();
    if (!code) {
      return await replyCard(
        formatQuizBox('LIVE QUIZ TRANSLATOR', [`🌐 <b>Usage:</b> <code>/trans hi &lt;QUIZ_ID&gt;</code> (e.g. hi, en, es, fr, bn)`], 'USAGE'),
        'quiz_trans_usage'
      );
    }
    if (!qid) {
      const active = await getActiveQuizRunnerSession(chatIdStr);
      if (active) qid = active.quizId;
    }
    const quiz = qid ? await getQuizById(qid) : null;
    if (!quiz) {
      return await replyCard(
        formatQuizBox('QUIZ NOT FOUND', [`🔍 Provide a valid Quiz ID: <code>/trans ${escapeHtml(code)} &lt;QUIZ_ID&gt;</code>.`], '404'),
        'quiz_trans_404'
      );
    }
    const trRes = await translateQuizQuestionsLive({
      userId: userIdStr,
      targetLanguageCode: code,
      questions: quiz.questions,
    });
    if (!trRes.ok) {
      return await replyCard(
        formatQuizBox('TRANSLATION FAILED', [`❌ ${escapeHtml(trRes.error)}`], 'ERROR'),
        'quiz_trans_failed'
      );
    }
    const preview = trRes.translated.slice(0, 3).map((q, idx) => {
      const opts = q.options.map((o, oi) => `${['A', 'B', 'C', 'D'][oi]}) ${escapeHtml(o)}`).join(' · ');
      return `<b>Q${idx + 1}.</b> ${escapeHtml(q.question)}\n   ${opts}`;
    });
    return await replyCard(
      formatQuizBox(
        `TRANSLATED QUIZ (${code.toUpperCase()}) — #${quiz.id}`,
        [
          `🤖 <b>Provider:</b> ${trRes.provider.toUpperCase()} · <b>Questions:</b> ${trRes.translated.length}`,
          '',
          ...preview,
        ],
        `LANG: ${code.toUpperCase()} 🌐`
      ),
      'quiz_trans_ok'
    );
  }

  // ------------------------------------------------------------
  // 15. PRACTICE & REVISION (/hard, /revision)
  // ------------------------------------------------------------
  if (cmd === 'hard') {
    const qid = (params.args[0] || '').replace(/^#|^qz_/i, '').trim();
    const attemptRows = await listSettingsByPrefix<QuizAttemptRecord>(
      qid ? `${QUIZ_ATTEMPT_PREFIX}${qid}:` : QUIZ_ATTEMPT_PREFIX,
      100
    );
    if (attemptRows.length === 0) {
      return await replyCard(
        formatQuizBox(
          'NO QUIZ RESULT HISTORY',
          [`ℹ️ Play quizzes first so real participant error rates can identify the hardest questions.`],
          'NO HISTORY'
        ),
        'quiz_hard_empty'
      );
    }

    const errorTallies = new Map<string, { quizId: string; qIdx: number; wrong: number; total: number }>();
    for (const row of attemptRows) {
      const att = row.value;
      for (const p of att.participants) {
        for (const [qiStr, optChosen] of Object.entries(p.answeredIndices || {})) {
          const qi = Number(qiStr);
          const key = `${att.quizId}:${qi}`;
          const cur = errorTallies.get(key) || { quizId: att.quizId, qIdx: qi, wrong: 0, total: 0 };
          cur.total += 1;
          if (p.wrongQuestionIndices.includes(qi)) cur.wrong += 1;
          errorTallies.set(key, cur);
          void optChosen;
        }
      }
    }

    const rankedHard = Array.from(errorTallies.values())
      .filter((x) => x.wrong > 0)
      .sort((a, b) => b.wrong / Math.max(1, b.total) - a.wrong / Math.max(1, a.total))
      .slice(0, 8);

    const lines: string[] = [];
    for (let i = 0; i < rankedHard.length; i++) {
      const h = rankedHard[i];
      const qz = await getQuizById(h.quizId);
      const qObj = qz?.questions[h.qIdx];
      const pct = Math.round((h.wrong / Math.max(1, h.total)) * 100);
      lines.push(
        `${i + 1}. <b>${pct}% miss rate</b> (${h.wrong}/${h.total}) — ${escapeHtml(qObj?.question.slice(0, 85) || `Quiz #${h.quizId} Q${h.qIdx + 1}`)}`
      );
    }

    return await replyCard(
      formatQuizBox(
        qid ? `HARDEST QUESTIONS — QUIZ #${qid}` : 'TOUGHEST QUESTIONS ACROSS QUIZZES',
        lines.length > 0 ? lines : ['✨ No missed questions found in recorded quiz attempts yet!'],
        `${lines.length} HARD Qs 🔥`
      ),
      'quiz_hard_list'
    );
  }

  if (cmd === 'revision') {
    const limit = Math.max(1, Math.min(30, parseInt(params.args[0] || '10', 10) || 10));
    const mistakes = (await getSettingJson<UserMistakeRecord[]>(`${QUIZ_MISTAKE_PREFIX}${userIdStr}`)) || [];
    if (mistakes.length === 0) {
      return await replyCard(
        formatQuizBox(
          'NO RECORDED MISTAKES YET',
          [`🎉 You have no saved mistakes yet! Attempt a quiz first and missed questions will auto-save here for <code>/revision</code>.`],
          'CLEAN SLATE ✨'
        ),
        'quiz_revision_empty'
      );
    }

    const slice = mistakes.slice(0, limit).map((m) => m.question);
    const revQuiz: QuizRecord = {
      id: `rev_${userIdStr}`,
      title: `Personal Revision (${slice.length} Mistakes)`,
      description: 'Generated from your actual previous quiz mistakes',
      category: 'Revision',
      language: 'en',
      timerSeconds: 25,
      negativeMark: 0,
      isPublic: false,
      isPaid: false,
      priceCoins: 0,
      priceStars: 0,
      allowedGroupIds: [],
      creatorTelegramId: userIdStr,
      creatorName: actorName,
      questions: slice,
      totalAttempts: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const started = await startQuizSessionInChat({
      quiz: revQuiz,
      chatId: chat.id,
      chatTitle: chat.title || actorName,
      startedBy: from || { id: userId },
      mode: 'timed',
      useInlineButtons: true,
      questionsOverride: slice,
    });
    if (!started.ok) {
      return await replyCard(formatQuizBox('CANNOT START REVISION', [`⚠️ ${escapeHtml(started.error)}`], 'BUSY'), 'quiz_revision_busy');
    }
    return { handled: true, failed: false, reason: 'quiz_revision_started', command: 'revision' };
  }

  // ------------------------------------------------------------
  // 16. SCHEDULING (/schedule ID HH:MM, /viewschedule, /cancelschedule)
  // ------------------------------------------------------------
  if (cmd === 'schedule') {
    const first = (params.args[0] || '').replace(/^#|^qz_/i, '').trim();
    const hhmm = (params.args[1] || '').trim();
    const tzArg = (params.args[2] || 'Asia/Kolkata').trim();
    if (!first || !/^\d+$/.test(first) || !/^\d{1,2}:\d{2}$/.test(hhmm)) {
      return { handled: false, failed: false, reason: 'quiz_schedule_fallthrough', command: cmd };
    }
    if (!isGroup) {
      return await replyCard(
        formatQuizBox('GROUP REQUIRED', [`📅 Run <code>/schedule &lt;ID&gt; &lt;HH:MM&gt;</code> inside your Telegram group.`], 'GROUP ONLY'),
        'quiz_schedule_group_only'
      );
    }

    const isAdmin = await verifyGroupAdminForQuizSchedule({
      chatId: chat.id,
      userId,
      username: from?.username,
      senderChatId: msg.sender_chat?.id,
    });
    if (!isAdmin) {
      return await replyCard(
        formatQuizBox('GROUP ADMIN REQUIRED', [`🔒 Only Group Administrators can schedule quizzes.`], '403 DENIED'),
        'quiz_schedule_denied'
      );
    }

    const quiz = await getQuizById(first);
    if (!quiz) {
      return await replyCard(
        formatQuizBox('QUIZ NOT FOUND', [`🔍 Quiz ID <code>#${escapeHtml(first)}</code> not found.`], '404'),
        'quiz_schedule_not_found'
      );
    }

    const access = await checkPaidQuizAccessForChat({ quiz, chatId: chat.id, userId, username: from?.username });
    if (!access.allowed) {
      return await replyCard(
        formatQuizBox('PAID ACCESS REQUIRED', [`💎 ${escapeHtml(access.reason || 'Authorize group with /add first.')}`], 'LOCKED'),
        'quiz_schedule_paid_denied'
      );
    }

    const timeRes = computeNextOccurrenceForHHMM(hhmm, tzArg);
    if (!timeRes.ok) {
      return await replyCard(
        formatQuizBox('INVALID TIME OR TIMEZONE', [`⚠️ ${escapeHtml(timeRes.error)}`], 'ERROR'),
        'quiz_schedule_bad_time'
      );
    }

    const payloadJson = JSON.stringify({
      quizId: quiz.id,
      quizTitle: quiz.title,
      hhmm,
      timezone: timeRes.timezone,
      scheduledBy: userIdStr,
    });

    const [inserted] = await db
      .insert(tgScheduledTasks)
      .values({
        chatId: chatIdStr,
        groupId: isGroup ? (await params.ensureGroupRegistered(chatIdStr).catch(() => null))?.id ?? null : null,
        taskType: 'quiz_schedule',
        messageText: payloadJson,
        runAt: timeRes.runAt,
        intervalMinutes: null,
        status: 'pending',
        creatorTelegramId: userIdStr,
        creatorName: actorName,
      })
      .returning();

    return await replyCard(
      formatQuizBox(
        'QUIZ SCHEDULED PERSISTENTLY',
        [
          `🆔 <b>Schedule ID:</b> <code>#${inserted.id}</code>`,
          `🎯 <b>Quiz:</b> ${escapeHtml(quiz.title)} (<code>#${quiz.id}</code>)`,
          `⏰ <b>Time:</b> <b>${escapeHtml(hhmm)}</b> (<code>${escapeHtml(timeRes.timezone)}</code>)`,
          `📅 <b>Next Run (UTC):</b> <code>${timeRes.runAt.toISOString().replace('T', ' ').slice(0, 16)} UTC</code>`,
          `💡 Manage: <code>/viewschedule</code> · <code>/cancelschedule ${inserted.id}</code>`,
        ],
        'SCHEDULED ⏰'
      ),
      `quiz_scheduled:${inserted.id}`
    );
  }

  if (cmd === 'viewschedule') {
    const jobs = await db
      .select()
      .from(tgScheduledTasks)
      .where(
        and(
          eq(tgScheduledTasks.chatId, chatIdStr),
          eq(tgScheduledTasks.taskType, 'quiz_schedule'),
          eq(tgScheduledTasks.status, 'pending')
        )
      )
      .orderBy(tgScheduledTasks.runAt)
      .limit(20);

    const lines = jobs.map((j) => {
      let info: { quizId?: string; quizTitle?: string; hhmm?: string; timezone?: string } = {};
      try {
        info = JSON.parse(j.messageText);
      } catch {
        // ignore
      }
      return `• <code>#${j.id}</code> — Quiz <code>#${escapeHtml(info.quizId || '?')}</code> (${escapeHtml(info.quizTitle || '')}) at <b>${escapeHtml(info.hhmm || '')}</b> (${escapeHtml(info.timezone || 'UTC')})`;
    });

    return await replyCard(
      formatQuizBox(
        'SCHEDULED QUIZZES',
        lines.length > 0 ? lines : ['<i>No pending scheduled quizzes in this chat. Use /schedule ID HH:MM.</i>'],
        `${jobs.length} PENDING ⏰`
      ),
      'quiz_viewschedule'
    );
  }

  if (cmd === 'cancelschedule') {
    const jobId = parseInt((params.args[0] || '').replace(/^#/, ''), 10);
    if (!Number.isInteger(jobId) || jobId <= 0) {
      return await replyCard(
        formatQuizBox('USAGE', [`💡 <code>/cancelschedule &lt;Schedule_ID&gt;</code>`], 'USAGE'),
        'quiz_cancelschedule_usage'
      );
    }
    if (isGroup) {
      const isAdmin = await verifyGroupAdminForQuizSchedule({
        chatId: chat.id,
        userId,
        username: from?.username,
        senderChatId: msg.sender_chat?.id,
      });
      if (!isAdmin) {
        return await replyCard(
          formatQuizBox('PERMISSION DENIED', [`🔒 Only Group Admins can cancel scheduled quizzes.`], '403'),
          'quiz_cancelschedule_denied'
        );
      }
    }
    const cancelled = await db
      .update(tgScheduledTasks)
      .set({ status: 'cancelled', updatedAt: new Date() })
      .where(
        and(
          eq(tgScheduledTasks.id, jobId),
          eq(tgScheduledTasks.chatId, chatIdStr),
          eq(tgScheduledTasks.taskType, 'quiz_schedule'),
          eq(tgScheduledTasks.status, 'pending')
        )
      )
      .returning({ id: tgScheduledTasks.id });

    return await replyCard(
      formatQuizBox(
        cancelled.length > 0 ? 'SCHEDULE CANCELLED' : 'SCHEDULE NOT FOUND',
        [
          cancelled.length > 0
            ? `🗑️ Cancelled scheduled quiz job <code>#${jobId}</code>.`
            : `🔍 No active pending quiz schedule found with ID <code>#${jobId}</code> in this chat.`,
        ],
        cancelled.length > 0 ? 'CANCELLED ✅' : 'NOT FOUND'
      ),
      'quiz_cancelschedule'
    );
  }

  // ------------------------------------------------------------
  // 17. CHANNEL & SPECIAL MODES (/pollquiz, /pollstop, /mix, /pdfquiz)
  // ------------------------------------------------------------
  if (cmd === 'pollquiz') {
    const { positional, flags } = parseQuizFlagTokens(params.rawArgsText);
    const quizId = (positional[0] || '').replace(/^#|^qz_/i, '').trim();
    const targetChat = typeof flags.chat === 'string' ? flags.chat : chat.id;
    if (!quizId) {
      return await replyCard(
        formatQuizBox('UNTIMED POLL QUIZ', [`📊 <b>Usage:</b> <code>/pollquiz &lt;QUIZ_ID&gt; [--chat=@channel]</code>`], 'USAGE'),
        'quiz_pollquiz_usage'
      );
    }
    const quiz = await getQuizById(quizId);
    if (!quiz) {
      return await replyCard(formatQuizBox('QUIZ NOT FOUND', [`🔍 Quiz #${escapeHtml(quizId)} not found.`], '404'), 'quiz_pollquiz_404');
    }
    const access = await checkPaidQuizAccessForChat({ quiz, chatId: targetChat, userId, username: from?.username });
    if (!access.allowed) {
      return await replyCard(formatQuizBox('ACCESS DENIED', [`🔒 ${escapeHtml(access.reason || '')}`], 'LOCKED'), 'quiz_pollquiz_denied');
    }
    const res = await startQuizSessionInChat({
      quiz,
      chatId: targetChat,
      chatTitle: String(targetChat),
      startedBy: from || { id: userId, first_name: actorName },
      mode: 'untimed_poll',
      useInlineButtons: false,
    });
    if (!res.ok) {
      return await replyCard(formatQuizBox('SESSION BUSY', [`⚠️ ${escapeHtml(res.error)}`], 'BUSY'), 'quiz_pollquiz_busy');
    }
    return await replyCard(
      formatQuizBox(
        'UNTIMED POLL QUIZ STARTED',
        [
          `📊 Posted untimed native Telegram Quiz Poll #1 for <b>${escapeHtml(quiz.title)}</b>.`,
          `🛑 Run <code>/pollstop</code> when finished to calculate final rankings.`,
        ],
        'UNTIMED LIVE 📊'
      ),
      'quiz_pollquiz_started'
    );
  }

  if (cmd === 'pollstop') {
    const session = await getActiveQuizRunnerSession(chatIdStr);
    if (!session) {
      return await replyCard(formatQuizBox('NO ACTIVE POLL QUIZ', [`ℹ️ No active poll quiz session in this chat.`], 'IDLE'), 'quiz_pollstop_none');
    }
    for (const msgId of session.activeMessageIds) {
      await stopTelegramPoll({ chatId: session.chatId, messageId: msgId }).catch(() => {});
    }
    await finalizeQuizRunnerSession(session, 'stopped');
    return { handled: true, failed: false, reason: 'quiz_pollstop_ok', command: 'pollstop' };
  }

  if (cmd === 'mix') {
    const count = parseInt(params.args[0] || '', 10);
    const idTokens = params.args.slice(1).map((a) => a.replace(/^#|^qz_/i, '').trim()).filter(Boolean);
    if (!Number.isFinite(count) || count < 2 || idTokens.length < 2) {
      return await replyCard(
        formatQuizBox(
          'MIX MULTIPLE QUIZZES',
          [`🔀 <b>Usage:</b> <code>/mix &lt;count&gt; &lt;ID1&gt; &lt;ID2&gt; [ID3...]</code>\nExample: <code>/mix 10 101 102</code>`],
          'USAGE'
        ),
        'quiz_mix_usage'
      );
    }

    const pool: QuizQuestion[] = [];
    const titles: string[] = [];
    for (const qid of idTokens) {
      const qz = await getQuizById(qid);
      if (qz) {
        titles.push(`#${qz.id}`);
        pool.push(...qz.questions);
      }
    }
    if (pool.length === 0) {
      return await replyCard(formatQuizBox('NO VALID QUIZZES FOUND', [`🔍 None of the provided Quiz IDs existed.`], '404'), 'quiz_mix_empty');
    }

    // Fisher-Yates shuffle
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    const selected = pool.slice(0, Math.min(pool.length, Math.min(50, count)));
    const newId = await allocateNextQuizId();
    const nowIso = new Date().toISOString();
    const mixed: QuizRecord = {
      id: newId,
      title: `Mixed Quiz (${titles.join(' + ')})`,
      description: `Combined & shuffled ${selected.length} questions from ${titles.join(', ')}`,
      category: 'Mixed',
      language: 'en',
      timerSeconds: 20,
      negativeMark: 0.25,
      isPublic: true,
      isPaid: false,
      priceCoins: 0,
      priceStars: 0,
      allowedGroupIds: [],
      creatorTelegramId: userIdStr,
      creatorName: actorName,
      questions: selected,
      totalAttempts: 0,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    await saveQuizRecord(mixed);
    return await replyCard(
      formatQuizBox('MIXED QUIZ CREATED', buildQuizDetailsLines(mixed), `QUIZ #${mixed.id} 🔀`),
      `quiz_mix:${mixed.id}`,
      buildQuizCardMarkup(mixed)
    );
  }

  if (cmd === 'pdfquiz') {
    const docObj = msg.document || msg.reply_to_message?.document;
    if (!docObj?.file_id) {
      return await replyCard(
        formatQuizBox(
          'PDF TO QUIZ CONVERTER',
          [
            `📑 Reply to a <b>.pdf</b> or <b>.txt</b> document with <code>/pdfquiz [Optional Title]</code>`,
            `🤖 Extracts real document text and generates verified MCQ questions!`,
          ],
          'DOCUMENT REQUIRED 📄'
        ),
        'quiz_pdfquiz_missing_doc'
      );
    }

    const dl = await downloadTelegramFileBuffer(docObj.file_id, 6 * 1024 * 1024);
    if (!dl.ok) {
      return await replyCard(
        formatQuizBox('DOCUMENT DOWNLOAD FAILED', [`❌ ${escapeHtml(dl.error)}`], 'ERROR'),
        'quiz_pdfquiz_dl_failed'
      );
    }

    const extracted = extractTextFromPdfOrTextBuffer(dl.buffer, docObj.file_name, docObj.mime_type);
    if (!extracted.ok) {
      return await replyCard(
        formatQuizBox('PDF TEXT EXTRACTION FAILED', [`❌ ${escapeHtml(extracted.error)}`], 'UNREADABLE PDF'),
        'quiz_pdfquiz_extract_failed'
      );
    }

    const topicHint =
      params.rawArgsText.trim() ||
      (docObj.file_name ? docObj.file_name.replace(/\.[^.]+$/, '') : 'Uploaded Document');

    const gen = await generateAiQuizQuestions({
      userId: userIdStr,
      topic: topicHint,
      count: 6,
      sourceDocumentText: extracted.text,
    });
    if (!gen.ok) {
      return await replyCard(
        formatQuizBox('AI QUIZ CONVERSION FAILED', [`❌ ${escapeHtml(gen.error)}`], 'AI ERROR'),
        'quiz_pdfquiz_ai_failed'
      );
    }

    const newId = await allocateNextQuizId();
    const nowIso = new Date().toISOString();
    const quiz: QuizRecord = {
      id: newId,
      title: params.rawArgsText.trim() || gen.title || `PDF Quiz (${docObj.file_name || 'Doc'})`,
      description: `Converted from uploaded document ${docObj.file_name || ''}`.trim(),
      category: 'Document Quiz',
      language: 'en',
      timerSeconds: 25,
      negativeMark: 0.25,
      isPublic: true,
      isPaid: false,
      priceCoins: 0,
      priceStars: 0,
      allowedGroupIds: [],
      creatorTelegramId: userIdStr,
      creatorName: actorName,
      questions: gen.questions,
      totalAttempts: 0,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    await saveQuizRecord(quiz);
    return await replyCard(
      formatQuizBox('PDF CONVERTED TO QUIZ', buildQuizDetailsLines(quiz), `QUIZ #${quiz.id} 📄`),
      `quiz_pdfquiz:${quiz.id}`,
      buildQuizCardMarkup(quiz)
    );
  }

  return { handled: false, failed: false, reason: 'unhandled_quiz_command', command: cmd };
}
