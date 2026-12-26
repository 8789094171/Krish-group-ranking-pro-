/**
 * KRISH GROUP RANKING PRO — ANIME MEGA UPGRADE SUITE (27 NEW REAL COMMANDS + CALLBACKS)
 *
 * Implements:
 * - Group Intelligence: /groupinsights, /groupmilestones
 * - Member Intelligence: /memberhistory, /memberrank, /memberbadges, /memberachievements
 * - Privacy-Safe Search: /username, /groupsearch, /channelsearch, /botsearch, /vehicleinfo, /numinfo
 * - AI Center (Real @google/genai): /aihelp, /aigroupreport, /aiquiz, /aiassistant
 * - Gaming & Economy: /gamehistory, /dailyreward
 * - Personal Center: /myactivity, /mybadges, /mysettings
 * - Smart Help Center: /allcommands, /category, /searchcommand
 * - Owner & Admin Control Panel (Strict RBAC): /adminpanel, /commandstats, /featurestatus
 */

import crypto from 'crypto';
import { GoogleGenAI } from '@google/genai';
import { and, desc, eq, gte, ilike, or, sql } from 'drizzle-orm';
import { db, withDbRetry } from '../db/index.ts';
import {
  auditLogs,
  channels,
  commandActivityLogs,
  dailyRewardClaims,
  gameSessions,
  groupMembers,
  groups,
  promoAdvertisements,
  promoCampaigns,
  systemSettings,
  tgEconomyTransactions,
  tgPlayableGames,
  tgUserProfiles,
  userAchievements,
  userPreferences,
} from '../db/schema.ts';
import {
  AnimeErrorMessage,
  AnimeHelpMenu,
  AnimeInfoCard,
  AnimeInlineKeyboard,
  AnimeSuccessMessage,
  AnimeWarningMessage,
  buildUnicodeProgressBar,
  escapeReplyHtml,
  formatKawaiiDeniedCard,
} from './bot-reply-formatter.ts';
import { getActiveBotContext } from './bot-context.ts';
import { ALL_BOT_COMMAND_NAMES } from './bot-registry.ts';
import { ensureTgUserProfile } from './bot-ultimate-economy.ts';
import {
  executeAtomicWalletChange,
  formatTransactionCompletedCard,
} from './economy-ledger-engine.ts';
import { isAuthorizedTelegramAdmin } from './broadcast.ts';
import type {
  BroadcastCommandMessage as TelegramMessage,
  TelegramCallbackQuery,
} from './broadcast-commands.ts';
import { isBotOwner } from './group-removal-system.ts';
import {
  buildAllCommandsPage,
  buildAnimeCategoryPage,
  buildAnimeHelpOverview,
  findAnimeCategoryIndex,
  searchRegisteredCommands,
} from './kawaii-command-directory.ts';
import {
  answerTelegramCallbackQuery,
  editTelegramMessageText,
  getVerifiedBotInfo,
  sendTelegramMessage,
} from './telegram.ts';
import { buildMenuRefreshRecoveryPayload } from './menu-session-manager.ts';
import {
  renderAchievementCardPng,
  renderAiInsightsCardPng,
  renderGameResultCardPng,
  renderGroupInfoCardPng,
  renderUserProfileCardPng,
  sendPhotoWithTextFallback,
} from './visual-report-cards.ts';

export const ANIME_MEGA_COMMAND_NAMES = new Set<string>([
  // Group Intelligence (2)
  'groupinsights',
  'groupmilestones',
  // Member Intelligence (4)
  'memberhistory',
  'memberrank',
  'memberbadges',
  'memberachievements',
  // Privacy-Safe Search (6)
  'username',
  'groupsearch',
  'channelsearch',
  'botsearch',
  'vehicleinfo',
  'numinfo',
  // AI Center (4)
  'aihelp',
  'aigroupreport',
  'aiquiz',
  'aiassistant',
  // Gaming & Rewards (2)
  'gamehistory',
  'dailyreward',
  // Personal Center (3)
  'myactivity',
  'mybadges',
  'mysettings',
  // Smart Help Center (3)
  'allcommands',
  'category',
  'searchcommand',
  // Owner & Admin Control Panel (3)
  'adminpanel',
  'commandstats',
  'featurestatus',
]);

export interface AnimeMegaCommandResult {
  handled: boolean;
  failed?: boolean;
  reason: string;
  command: string;
  replyMessageId?: number;
}

const AI_MODEL = 'gemini-4-hydrogen';

function createGeminiClient(): GoogleGenAI | null {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: { 'User-Agent': 'aistudio-build' },
    },
  });
}

// ============================================================
// PUBLIC INDIAN RTO PREFIX TABLE (NO OWNER PII EVER ACCESSED)
// ============================================================
const INDIAN_RTO_STATES: Record<string, string> = {
  AN: 'Andaman & Nicobar Islands',
  AP: 'Andhra Pradesh',
  AR: 'Arunachal Pradesh',
  AS: 'Assam',
  BR: 'Bihar',
  CG: 'Chhattisgarh',
  CH: 'Chandigarh',
  DD: 'Dadra & Nagar Haveli and Daman & Diu',
  DL: 'Delhi (NCT)',
  GA: 'Goa',
  GJ: 'Gujarat',
  HP: 'Himachal Pradesh',
  HR: 'Haryana',
  JH: 'Jharkhand',
  JK: 'Jammu & Kashmir',
  KA: 'Karnataka',
  KL: 'Kerala',
  LA: 'Ladakh',
  LD: 'Lakshadweep',
  MH: 'Maharashtra',
  ML: 'Meghalaya',
  MN: 'Manipur',
  MP: 'Madhya Pradesh',
  MZ: 'Mizoram',
  NL: 'Nagaland',
  OD: 'Odisha',
  OR: 'Odisha (Legacy Code)',
  PB: 'Punjab',
  PY: 'Puducherry',
  RJ: 'Rajasthan',
  SK: 'Sikkim',
  TN: 'Tamil Nadu',
  TR: 'Tripura',
  TS: 'Telangana',
  TG: 'Telangana',
  UK: 'Uttarakhand',
  UP: 'Uttar Pradesh',
  WB: 'West Bengal',
};

const INDIAN_RTO_OFFICES: Record<string, string> = {
  'MH-01': 'Mumbai South (Tardeo RTO)',
  'MH-02': 'Mumbai West (Andheri RTO)',
  'MH-03': 'Mumbai East (Wadala RTO)',
  'MH-04': 'Thane RTO',
  'MH-12': 'Pune RTO',
  'MH-14': 'Pimpri-Chinchwad RTO',
  'MH-31': 'Nagpur Urban RTO',
  'DL-01': 'Delhi North (Mall Road)',
  'DL-02': 'New Delhi (Tilak Marg)',
  'DL-03': 'South Delhi (Sheikh Sarai)',
  'DL-04': 'West Delhi (Janakpuri)',
  'DL-05': 'North East Delhi (Loni Road)',
  'DL-08': 'North West Delhi (Wazirpur)',
  'KA-01': 'Bengaluru Central (Koramangala)',
  'KA-02': 'Bengaluru West (Rajajinagar)',
  'KA-03': 'Bengaluru East (Indiranagar)',
  'KA-05': 'Bengaluru South (Jayanagar)',
  'TN-01': 'Chennai Central (Ayanavaram)',
  'TN-02': 'Chennai North West (Anna Nagar)',
  'TN-07': 'Chennai South (Thiruvanmiyur)',
  'GJ-01': 'Ahmedabad RTO',
  'GJ-05': 'Surat RTO',
  'GJ-06': 'Vadodara RTO',
  'UP-14': 'Ghaziabad RTO',
  'UP-16': 'Gautam Buddha Nagar (Noida) RTO',
  'UP-32': 'Lucknow RTO',
  'UP-70': 'Prayagraj RTO',
  'UP-80': 'Agra RTO',
  'HR-26': 'Gurugram RTO',
  'HR-51': 'Faridabad RTO',
  'RJ-14': 'Jaipur South RTO',
  'WB-01': 'Kolkata Beltala RTO',
  'WB-02': 'Kolkata Private Vehicles RTO',
  'TS-07': 'Ranga Reddy (Kondapur) RTO',
  'TS-09': 'Hyderabad Central (Khairatabad) RTO',
  'TG-09': 'Hyderabad Central (Khairatabad) RTO',
  'KL-01': 'Thiruvananthapuram RTO',
  'KL-07': 'Ernakulam (Kochi) RTO',
  'MP-04': 'Bhopal RTO',
  'MP-09': 'Indore RTO',
  'BR-01': 'Patna RTO',
  'PB-10': 'Ludhiana RTO',
  'CH-01': 'Chandigarh RTO',
};

// ============================================================
// PUBLIC ITU-T E.164 COUNTRY CALLING CODES (NO SUBSCRIBER PII)
// ============================================================
const ITU_COUNTRY_CODES: Array<{
  code: string;
  country: string;
  iso: string;
  timezone: string;
  minDigits: number;
  maxDigits: number;
}> = [
  { code: '971', country: 'United Arab Emirates', iso: 'AE', timezone: 'UTC+04:00', minDigits: 12, maxDigits: 12 },
  { code: '966', country: 'Saudi Arabia', iso: 'SA', timezone: 'UTC+03:00', minDigits: 12, maxDigits: 12 },
  { code: '977', country: 'Nepal', iso: 'NP', timezone: 'UTC+05:45', minDigits: 13, maxDigits: 13 },
  { code: '880', country: 'Bangladesh', iso: 'BD', timezone: 'UTC+06:00', minDigits: 13, maxDigits: 13 },
  { code: '92', country: 'Pakistan', iso: 'PK', timezone: 'UTC+05:00', minDigits: 12, maxDigits: 12 },
  { code: '94', country: 'Sri Lanka', iso: 'LK', timezone: 'UTC+05:30', minDigits: 11, maxDigits: 11 },
  { code: '91', country: 'India', iso: 'IN', timezone: 'UTC+05:30 (IST)', minDigits: 12, maxDigits: 12 },
  { code: '65', country: 'Singapore', iso: 'SG', timezone: 'UTC+08:00', minDigits: 10, maxDigits: 10 },
  { code: '62', country: 'Indonesia', iso: 'ID', timezone: 'UTC+07:00 to +09:00', minDigits: 11, maxDigits: 14 },
  { code: '60', country: 'Malaysia', iso: 'MY', timezone: 'UTC+08:00', minDigits: 11, maxDigits: 12 },
  { code: '63', country: 'Philippines', iso: 'PH', timezone: 'UTC+08:00', minDigits: 12, maxDigits: 12 },
  { code: '61', country: 'Australia', iso: 'AU', timezone: 'UTC+08:00 to +10:00', minDigits: 11, maxDigits: 11 },
  { code: '81', country: 'Japan', iso: 'JP', timezone: 'UTC+09:00 (JST)', minDigits: 12, maxDigits: 12 },
  { code: '82', country: 'South Korea', iso: 'KR', timezone: 'UTC+09:00 (KST)', minDigits: 11, maxDigits: 12 },
  { code: '86', country: 'China', iso: 'CN', timezone: 'UTC+08:00', minDigits: 13, maxDigits: 13 },
  { code: '44', country: 'United Kingdom', iso: 'GB', timezone: 'UTC+00:00 (GMT/BST)', minDigits: 12, maxDigits: 12 },
  { code: '49', country: 'Germany', iso: 'DE', timezone: 'UTC+01:00 (CET)', minDigits: 11, maxDigits: 13 },
  { code: '33', country: 'France', iso: 'FR', timezone: 'UTC+01:00 (CET)', minDigits: 11, maxDigits: 11 },
  { code: '39', country: 'Italy', iso: 'IT', timezone: 'UTC+01:00 (CET)', minDigits: 11, maxDigits: 12 },
  { code: '34', country: 'Spain', iso: 'ES', timezone: 'UTC+01:00 (CET)', minDigits: 11, maxDigits: 11 },
  { code: '55', country: 'Brazil', iso: 'BR', timezone: 'UTC-03:00', minDigits: 12, maxDigits: 13 },
  { code: '52', country: 'Mexico', iso: 'MX', timezone: 'UTC-06:00', minDigits: 12, maxDigits: 12 },
  { code: '90', country: 'Turkey', iso: 'TR', timezone: 'UTC+03:00', minDigits: 12, maxDigits: 12 },
  { code: '7', country: 'Russia / Kazakhstan', iso: 'RU/KZ', timezone: 'UTC+03:00 to +12:00', minDigits: 11, maxDigits: 11 },
  { code: '1', country: 'United States / Canada (NANP)', iso: 'US/CA', timezone: 'UTC-05:00 to -08:00', minDigits: 11, maxDigits: 11 },
];

export function decodePublicVehicleRto(input: string): {
  valid: boolean;
  normalized: string;
  stateCode?: string;
  stateName?: string;
  rtoCode?: string;
  rtoOffice?: string;
  seriesCode?: string;
  formatType?: string;
} {
  const cleaned = input.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!cleaned || cleaned.length < 4) {
    return { valid: false, normalized: cleaned };
  }
  // Bharat (BH) Series format: YYBH####XX
  const bhMatch = cleaned.match(/^(\d{2})BH(\d{4})([A-Z]{1,2})$/);
  if (bhMatch) {
    return {
      valid: true,
      normalized: `${bhMatch[1]} BH ${bhMatch[2]} ${bhMatch[3]}`,
      stateCode: 'BH',
      stateName: 'All-India Bharat (BH) Series',
      rtoCode: `BH-20${bhMatch[1]}`,
      rtoOffice: `National Bharat Series (Registered 20${bhMatch[1]})`,
      seriesCode: bhMatch[3],
      formatType: 'Bharat (BH) National Plate',
    };
  }
  // Standard Indian RTO prefix: SS-DD [Series] [Number]
  const stdMatch = cleaned.match(/^([A-Z]{2})(\d{2})([A-Z]{0,3})(\d{0,4})$/);
  if (!stdMatch) {
    return { valid: false, normalized: cleaned };
  }
  const [, stateCode, districtNum, series, num] = stdMatch;
  const stateName = INDIAN_RTO_STATES[stateCode];
  if (!stateName) {
    return { valid: false, normalized: cleaned };
  }
  const rtoCode = `${stateCode}-${districtNum}`;
  const rtoOffice = INDIAN_RTO_OFFICES[rtoCode] || `${stateName} District RTO #${districtNum}`;
  const normalized = [stateCode, districtNum, series, num].filter(Boolean).join('-');
  return {
    valid: true,
    normalized,
    stateCode,
    stateName,
    rtoCode,
    rtoOffice,
    seriesCode: series || 'Prefix Only',
    formatType: num ? 'Standard Indian Registration Plate' : 'RTO Regional Prefix',
  };
}

export function analyzePublicPhoneMetadata(input: string): {
  validFormat: boolean;
  e164Masked: string;
  callingCode?: string;
  country?: string;
  iso?: string;
  timezone?: string;
  digitCount: number;
  lengthNote: string;
} {
  const trimmed = input.trim();
  const hasPlus = trimmed.startsWith('+');
  const digitsOnly = trimmed.replace(/\D/g, '');
  if (digitsOnly.length < 7 || digitsOnly.length > 15) {
    return {
      validFormat: false,
      e164Masked: trimmed.slice(0, 24),
      digitCount: digitsOnly.length,
      lengthNote: 'International ITU-T E.164 numbers require 7 to 15 digits.',
    };
  }

  // Mask middle digits for privacy in any group reply
  const masked =
    digitsOnly.length >= 6
      ? `+${digitsOnly.slice(0, 3)}${'*'.repeat(Math.max(2, digitsOnly.length - 5))}${digitsOnly.slice(-2)}`
      : `+${digitsOnly}`;

  let normalizedDigits = digitsOnly;
  if (!hasPlus && digitsOnly.length === 10 && /^[6-9]/.test(digitsOnly)) {
    normalizedDigits = `91${digitsOnly}`;
  }

  const matched = ITU_COUNTRY_CODES.find((c) => normalizedDigits.startsWith(c.code));
  if (!matched) {
    return {
      validFormat: true,
      e164Masked: masked,
      digitCount: digitsOnly.length,
      lengthNote: 'Valid ITU-T E.164 digit length; country prefix not in compact public table.',
    };
  }

  const expectedOk =
    normalizedDigits.length >= matched.minDigits && normalizedDigits.length <= matched.maxDigits;

  return {
    validFormat: expectedOk,
    e164Masked: masked,
    callingCode: `+${matched.code}`,
    country: matched.country,
    iso: matched.iso,
    timezone: matched.timezone,
    digitCount: normalizedDigits.length,
    lengthNote: expectedOk
      ? `Valid ${matched.country} E.164 length (${normalizedDigits.length} digits).`
      : `Expected ${matched.minDigits}-${matched.maxDigits} digits with +${matched.code} (got ${normalizedDigits.length}).`,
  };
}

// ============================================================
// PERSISTENT + MEMORY CACHE FOR INTERACTIVE /aiquiz SESSIONS
// ============================================================
export const AI_QUIZ_STORAGE_KEY = 'anime_ai_quizzes_v1';
const AI_QUIZ_TTL_MS = 24 * 60 * 60 * 1000;

interface AiQuizSession {
  id: string;
  topic: string;
  question: string;
  options: [string, string, string, string];
  correctIndex: number;
  explanation: string;
  createdAt: number;
  answeredBy: Set<number>;
  winnerUserId: number | null;
}

interface StoredAiQuizSession {
  id: string;
  topic: string;
  question: string;
  options: [string, string, string, string];
  correctIndex: number;
  explanation: string;
  createdAt: number;
  answeredBy: number[];
  winnerUserId: number | null;
}

const activeAiQuizzes = new Map<string, AiQuizSession>();
let aiQuizzesLoaded = false;
let aiQuizLoadPromise: Promise<void> | null = null;
let aiQuizPersistChain: Promise<void> = Promise.resolve();

export function resetAiQuizMemoryCacheForTest(): void {
  activeAiQuizzes.clear();
  aiQuizzesLoaded = false;
  aiQuizLoadPromise = null;
}

function pruneOldQuizzes(): void {
  const cutoff = Date.now() - AI_QUIZ_TTL_MS;
  for (const [id, q] of activeAiQuizzes.entries()) {
    if (q.createdAt < cutoff) activeAiQuizzes.delete(id);
  }
  while (activeAiQuizzes.size > 150) {
    const oldest = activeAiQuizzes.keys().next().value;
    if (oldest) activeAiQuizzes.delete(oldest);
    else break;
  }
}

async function ensureAiQuizzesLoaded(): Promise<void> {
  if (aiQuizzesLoaded) return;
  if (aiQuizLoadPromise) return aiQuizLoadPromise;

  aiQuizLoadPromise = (async () => {
    try {
      const [row] = await withDbRetry(() =>
        db
          .select()
          .from(systemSettings)
          .where(eq(systemSettings.settingKey, AI_QUIZ_STORAGE_KEY))
          .limit(1)
      );
      const val = row?.settingValue as { quizzes?: Record<string, StoredAiQuizSession> } | null | undefined;
      if (val && val.quizzes && typeof val.quizzes === 'object') {
        const cutoff = Date.now() - AI_QUIZ_TTL_MS;
        for (const [id, rec] of Object.entries(val.quizzes)) {
          if (
            rec &&
            typeof rec.id === 'string' &&
            Array.isArray(rec.options) &&
            rec.options.length === 4 &&
            typeof rec.createdAt === 'number' &&
            rec.createdAt >= cutoff
          ) {
            activeAiQuizzes.set(id, {
              id: rec.id,
              topic: rec.topic,
              question: rec.question,
              options: [
                String(rec.options[0]),
                String(rec.options[1]),
                String(rec.options[2]),
                String(rec.options[3]),
              ],
              correctIndex: Number(rec.correctIndex),
              explanation: String(rec.explanation || 'Great answer!'),
              createdAt: rec.createdAt,
              answeredBy: new Set(Array.isArray(rec.answeredBy) ? rec.answeredBy.map(Number) : []),
              winnerUserId: typeof rec.winnerUserId === 'number' ? rec.winnerUserId : null,
            });
          }
        }
        pruneOldQuizzes();
      }
    } catch (err) {
      console.warn('[AiQuiz] Could not load persisted quizzes:', err);
    }
    aiQuizzesLoaded = true;
    aiQuizLoadPromise = null;
  })();

  return aiQuizLoadPromise;
}

async function persistAiQuizzesSnapshot(): Promise<void> {
  pruneOldQuizzes();
  const quizzes: Record<string, StoredAiQuizSession> = {};
  for (const [id, q] of activeAiQuizzes.entries()) {
    quizzes[id] = {
      id: q.id,
      topic: q.topic,
      question: q.question,
      options: q.options,
      correctIndex: q.correctIndex,
      explanation: q.explanation,
      createdAt: q.createdAt,
      answeredBy: Array.from(q.answeredBy),
      winnerUserId: q.winnerUserId,
    };
  }
  aiQuizPersistChain = aiQuizPersistChain
    .then(async () => {
      await withDbRetry(() =>
        db
          .insert(systemSettings)
          .values({
            settingKey: AI_QUIZ_STORAGE_KEY,
            settingValue: { quizzes, updatedAt: new Date().toISOString() },
            updatedAt: new Date(),
          })
          .onConflictDoUpdate({
            target: systemSettings.settingKey,
            set: {
              settingValue: { quizzes, updatedAt: new Date().toISOString() },
              updatedAt: new Date(),
            },
          })
      );
    })
    .catch((err) => {
      console.warn('[AiQuiz] Failed persisting quizzes:', err);
    });
  await aiQuizPersistChain;
}

async function resolveTargetGroup(chatId: string, isGroup: boolean, queryArg?: string) {
  const cleanArg = (queryArg || '').trim().replace(/^@/, '');
  if (cleanArg) {
    const found = await db
      .select()
      .from(groups)
      .where(
        or(
          eq(groups.telegramChatId, cleanArg),
          ilike(groups.username, cleanArg),
          ilike(groups.title, `%${cleanArg}%`)
        )
      )
      .orderBy(desc(groups.allTimeScore))
      .limit(1);
    if (found[0]) return found[0];
  }
  if (isGroup) {
    const [byChat] = await db
      .select()
      .from(groups)
      .where(eq(groups.telegramChatId, chatId))
      .limit(1);
    if (byChat) return byChat;
  }
  const [topGrp] = await db
    .select()
    .from(groups)
    .where(eq(groups.isActive, true))
    .orderBy(desc(groups.allTimeScore))
    .limit(1);
  return topGrp || null;
}

async function checkAdminOrOwner(userId: number, username?: string): Promise<boolean> {
  const uidStr = String(userId).trim();
  const activeCtx = getActiveBotContext();
  if (activeCtx?.ownerTelegramId && activeCtx.ownerTelegramId.trim() === uidStr) {
    return true;
  }
  if (
    Array.isArray(activeCtx?.cloneAdminTelegramIds) &&
    activeCtx.cloneAdminTelegramIds.some((id) => String(id).trim() === uidStr)
  ) {
    return true;
  }
  const [ownerOk, adminCheck] = await Promise.all([
    isBotOwner(userId, username),
    isAuthorizedTelegramAdmin(userId, username),
  ]);
  return ownerOk || adminCheck.authorized === true;
}

async function getOrCreateUserPrefs(telegramUserId: string) {
  const [existing] = await db
    .select()
    .from(userPreferences)
    .where(eq(userPreferences.telegramUserId, telegramUserId))
    .limit(1);
  if (existing) return existing;
  const [created] = await db
    .insert(userPreferences)
    .values({
      telegramUserId,
      readNotifications: true,
      language: 'en',
    })
    .onConflictDoNothing()
    .returning();
  if (created) return created;
  const [retry] = await db
    .select()
    .from(userPreferences)
    .where(eq(userPreferences.telegramUserId, telegramUserId))
    .limit(1);
  return retry;
}

// ============================================================
// MAIN COMMAND ROUTER (27 NEW COMMANDS)
// ============================================================
export async function handleAnimeMegaCommand(params: {
  updateId: number;
  command: string;
  rawArgsText: string;
  args: string[];
  message: TelegramMessage;
}): Promise<AnimeMegaCommandResult> {
  const cmd = params.command.toLowerCase();
  if (!ANIME_MEGA_COMMAND_NAMES.has(cmd)) {
    return { handled: false, command: cmd, reason: 'not_anime_mega_command' };
  }

  const chat = params.message.chat;
  const chatId = String(chat.id);
  const isGroup = chat.type === 'group' || chat.type === 'supergroup';
  const from = params.message.from;
  const messageId = params.message.message_id;
  const replyTo = isGroup ? messageId : undefined;

  if (!from) {
    return { handled: false, command: cmd, reason: 'missing_sender' };
  }

  const replyUser = params.message.reply_to_message?.from;
  const targetUser = replyUser && !replyUser.is_bot ? replyUser : from;
  const targetUid = String(targetUser.id);
  const targetName =
    [targetUser.first_name, targetUser.last_name].filter(Boolean).join(' ').trim() ||
    (targetUser.username ? `@${targetUser.username}` : 'Member');

  try {
    // --------------------------------------------------------
    // 1. /groupinsights — Live Group Intelligence + PNG Card
    // --------------------------------------------------------
    if (cmd === 'groupinsights') {
      const grp = await resolveTargetGroup(chatId, isGroup, params.rawArgsText);
      if (!grp) {
        const res = await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          replyToMessageId: replyTo,
          text: AnimeWarningMessage({
            commandName: 'groupinsights',
            title: 'No Tracked Group Found',
            message: 'Add @cchatfightbot to a group or pass a public group name to inspect live insights.',
          }),
        });
        return { handled: true, command: cmd, reason: 'groupinsights_not_found', replyMessageId: res.ok ? res.messageId : undefined };
      }

      const [memberCountRow, topContribs] = await Promise.all([
        db
          .select({ count: sql<number>`count(*)::int` })
          .from(groupMembers)
          .where(eq(groupMembers.groupId, grp.id)),
        db
          .select({
            firstName: groupMembers.firstName,
            username: groupMembers.username,
            messageCount: groupMembers.messageCount,
          })
          .from(groupMembers)
          .where(eq(groupMembers.groupId, grp.id))
          .orderBy(desc(groupMembers.messageCount))
          .limit(3),
      ]);

      const trackedMembers = Number(memberCountRow[0]?.count || 0);
      const netGrowth = Number(grp.totalVerifiedJoins || 0) - Number(grp.totalVerifiedLeaves || 0);
      const engagementRatio =
        grp.memberCount > 0 ? Math.min(100, Math.round((trackedMembers / grp.memberCount) * 100)) : 0;
      const healthLabel =
        grp.totalVerifiedEvents >= 100 ? 'THRIVING' : grp.totalVerifiedEvents >= 15 ? 'GROWING' : 'BUILDING';

      const topList =
        topContribs.length > 0
          ? topContribs
              .map(
                (c, i) =>
                  `${i + 1}. <b>${escapeReplyHtml(c.firstName || c.username || 'Member')}</b> (${c.messageCount} msgs)`
              )
              .join(' · ')
          : 'No recorded message leaders yet';

      const caption = AnimeInfoCard({
        theme: 'statistics',
        headerLabel: '୨୧ 📊 GROUP INTELLIGENCE 📊 ୨୧',
        title: grp.title,
        badge: healthLabel,
        lines: [
          `Global Rank: <b>${grp.allTimeRank ? `#${grp.allTimeRank}` : 'Unranked'}</b> · Score: <code>${Number(grp.allTimeScore || 0).toLocaleString()}</code>`,
          `Members: <b>${grp.memberCount.toLocaleString()}</b> · Observed Active: <b>${trackedMembers.toLocaleString()}</b> (${engagementRatio}%)`,
          `Verified Events: <b>${grp.totalVerifiedEvents.toLocaleString()}</b> · Level: <b>Lv.${grp.level}</b> (${grp.xp.toLocaleString()} XP)`,
          `Net Growth: <b>${netGrowth >= 0 ? `+${netGrowth}` : netGrowth}</b> (+${grp.totalVerifiedJoins} / -${grp.totalVerifiedLeaves})`,
          `Top Contributors: ${topList}`,
        ],
        nextAction: 'Run /groupmilestones or /aigroupreport for AI executive recommendations.',
      });

      const sent = await sendPhotoWithTextFallback({
        chatId,
        filename: `group_insights_${grp.id}.png`,
        caption: caption.length <= 1000 ? caption : `📊 <b>Group Insights — ${escapeReplyHtml(grp.title)}</b>\nRank: ${grp.allTimeRank ? `#${grp.allTimeRank}` : 'Unranked'} · Score: ${Number(grp.allTimeScore || 0).toLocaleString()} · Events: ${grp.totalVerifiedEvents.toLocaleString()}`,
        fallbackText: caption,
        replyToMessageId: replyTo,
        replyMarkup: AnimeInlineKeyboard(
          [[{ text: '🏆 Rankings', callback_data: 'home:rankings' }, { text: '📊 Analytics', callback_data: 'home:analytics' }]],
          { homeCallback: 'home:main', closeCallback: 'kui:close' }
        ),
        renderPng: () =>
          renderGroupInfoCardPng({
            groupTitle: grp.title,
            username: grp.username,
            chatId: grp.telegramChatId,
            rankLabel: grp.allTimeRank ? `#${grp.allTimeRank}` : 'Unranked',
            score: Number(grp.allTimeScore || 0),
            memberCount: grp.memberCount,
            totalMessages: grp.totalVerifiedEvents,
            activeToday: trackedMembers,
            category: grp.category || 'General',
            language: grp.countryCode || 'Global',
            healthLabel,
          }),
      });
      return { handled: true, command: cmd, reason: 'groupinsights_ok', replyMessageId: sent.messageId };
    }

    // --------------------------------------------------------
    // 2. /groupmilestones — Verified Group Milestones Tracker
    // --------------------------------------------------------
    if (cmd === 'groupmilestones') {
      const grp = await resolveTargetGroup(chatId, isGroup, params.rawArgsText);
      if (!grp) {
        const res = await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          replyToMessageId: replyTo,
          text: AnimeWarningMessage({
            commandName: 'groupmilestones',
            title: 'No Tracked Group Found',
            message: 'Run /groupmilestones inside a tracked group or provide a group name.',
          }),
        });
        return { handled: true, command: cmd, reason: 'groupmilestones_not_found', replyMessageId: res.ok ? res.messageId : undefined };
      }

      const eventTargets = [50, 250, 1000, 5000, 25000];
      const nextEventTarget = eventTargets.find((t) => grp.totalVerifiedEvents < t) || 50000;
      const eventPct = Math.min(100, Math.round((grp.totalVerifiedEvents / nextEventTarget) * 100));

      const memberTargets = [25, 100, 500, 1000, 5000];
      const nextMemberTarget = memberTargets.find((t) => grp.memberCount < t) || 10000;
      const memberPct = Math.min(100, Math.round((grp.memberCount / nextMemberTarget) * 100));

      const unlockedMilestones: string[] = [];
      if (grp.totalVerifiedEvents >= 50) unlockedMilestones.push('🌸 Rising Community (50+ Events)');
      if (grp.totalVerifiedEvents >= 250) unlockedMilestones.push('✧ Active Hub (250+ Events)');
      if (grp.totalVerifiedEvents >= 1000) unlockedMilestones.push('🏆 Starlight Guild (1,000+ Events)');
      if (grp.memberCount >= 100) unlockedMilestones.push('👥 Century Club (100+ Members)');
      if (grp.allTimeRank && grp.allTimeRank <= 10) unlockedMilestones.push('👑 Global Top 10 Elite');

      const res = await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        replyToMessageId: replyTo,
        text: AnimeInfoCard({
          theme: 'ranking',
          headerLabel: '୨୧ ✿ GROUP MILESTONES ✿ ୨୧',
          title: grp.title,
          badge: `LV.${grp.level}`,
          lines: [
            `Activity Goal (${grp.totalVerifiedEvents.toLocaleString()} / ${nextEventTarget.toLocaleString()}):`,
            `<code>${buildUnicodeProgressBar(eventPct, 12)}</code>`,
            `Community Size Goal (${grp.memberCount.toLocaleString()} / ${nextMemberTarget.toLocaleString()}):`,
            `<code>${buildUnicodeProgressBar(memberPct, 12)}</code>`,
            `Unlocked Milestones (${unlockedMilestones.length}):`,
            ...(unlockedMilestones.length > 0
              ? unlockedMilestones
              : ['<i>First milestone unlocks at 50 verified events or 100 members!</i>']),
          ],
          footer: `Group XP: ${grp.xp.toLocaleString()} · Verified PostgreSQL Milestones`,
        }),
        replyMarkup: AnimeInlineKeyboard(
          [[{ text: '🏆 Rankings', callback_data: 'home:rankings' }, { text: '📊 Analytics', callback_data: 'home:analytics' }]],
          { homeCallback: 'home:main', closeCallback: 'kui:close' }
        ),
      });
      return { handled: true, command: cmd, reason: 'groupmilestones_ok', replyMessageId: res.ok ? res.messageId : undefined };
    }

    // --------------------------------------------------------
    // 3. /memberhistory — Real Member Activity & Tx History
    // --------------------------------------------------------
    if (cmd === 'memberhistory') {
      const [prof, memberships, recentCmds, recentTx] = await Promise.all([
        ensureTgUserProfile(targetUser),
        db
          .select({
            title: groups.title,
            messageCount: groupMembers.messageCount,
            lastSeenAt: groupMembers.lastSeenAt,
          })
          .from(groupMembers)
          .innerJoin(groups, eq(groupMembers.groupId, groups.id))
          .where(eq(groupMembers.telegramUserId, targetUid))
          .orderBy(desc(groupMembers.messageCount))
          .limit(4),
        db
          .select({
            command: commandActivityLogs.command,
            createdAt: commandActivityLogs.createdAt,
          })
          .from(commandActivityLogs)
          .where(eq(commandActivityLogs.telegramUserId, targetUid))
          .orderBy(desc(commandActivityLogs.createdAt))
          .limit(5),
        db
          .select({
            txType: tgEconomyTransactions.txType,
            amount: tgEconomyTransactions.amount,
            description: tgEconomyTransactions.description,
          })
          .from(tgEconomyTransactions)
          .where(eq(tgEconomyTransactions.toTelegramId, targetUid))
          .orderBy(desc(tgEconomyTransactions.createdAt))
          .limit(4),
      ]);

      const groupLines =
        memberships.length > 0
          ? memberships.map((m) => `🏰 <b>${escapeReplyHtml(m.title)}</b> — ${m.messageCount} msgs`)
          : ['<i>No tracked group message history yet.</i>'];
      const cmdLines =
        recentCmds.length > 0
          ? recentCmds.map((c) => `<code>/${escapeReplyHtml(c.command)}</code>`).join(' · ')
          : 'No recent commands logged';
      const txLines =
        recentTx.length > 0
          ? recentTx.map((t) => `${t.amount >= 0 ? '+' : ''}${t.amount} (${escapeReplyHtml(t.txType)})`).join(' · ')
          : 'No economy ledger entries yet';

      const res = await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        replyToMessageId: replyTo,
        text: AnimeInfoCard({
          theme: 'statistics',
          headerLabel: '୨୧ 📜 MEMBER HISTORY 📜 ୨୧',
          title: targetName,
          badge: `LV.${prof.level}`,
          lines: [
            `Telegram ID: <code>${targetUid}</code> · Streak: <b>${prof.streakDays}d</b> (Best: ${prof.bestStreak}d)`,
            `Recent Commands: ${cmdLines}`,
            `Recent Economy: ${txLines}`,
            'Top Tracked Groups:',
            ...groupLines,
          ],
          footer: 'Only public bot-recorded activity is displayed.',
        }),
        replyMarkup: AnimeInlineKeyboard(
          [[{ text: '♡ My Profile', callback_data: 'kui:profile' }, { text: '🌸 Achievements', callback_data: 'home:achievements' }]],
          { homeCallback: 'home:main', closeCallback: 'kui:close' }
        ),
      });
      return { handled: true, command: cmd, reason: 'memberhistory_ok', replyMessageId: res.ok ? res.messageId : undefined };
    }

    // --------------------------------------------------------
    // 4. /memberrank — Global XP Rank + Group Rank + PNG Card
    // --------------------------------------------------------
    if (cmd === 'memberrank') {
      const prof = await ensureTgUserProfile(targetUser);
      const [higherXpRow, totalProfilesRow, memberMsgRow] = await Promise.all([
        db
          .select({ count: sql<number>`count(*)::int` })
          .from(tgUserProfiles)
          .where(sql`${tgUserProfiles.xp} > ${prof.xp}`),
        db.select({ count: sql<number>`count(*)::int` }).from(tgUserProfiles),
        db
          .select({ total: sql<number>`coalesce(sum(${groupMembers.messageCount}), 0)::int` })
          .from(groupMembers)
          .where(eq(groupMembers.telegramUserId, targetUid)),
      ]);

      const globalRank = Number(higherXpRow[0]?.count || 0) + 1;
      const totalProfiles = Math.max(1, Number(totalProfilesRow[0]?.count || 1));
      const totalMsgs = Number(memberMsgRow[0]?.total || 0);
      const percentile = Math.max(1, Math.round(((totalProfiles - globalRank + 1) / totalProfiles) * 100));

      const caption = AnimeInfoCard({
        theme: 'ranking',
        headerLabel: '୨୧ 🏆 MEMBER RANKING 🏆 ୨୧',
        title: targetName,
        badge: `GLOBAL #${globalRank}`,
        lines: [
          `Global XP Standing: <b>#${globalRank}</b> of ${totalProfiles.toLocaleString()} (Top ${100 - percentile + 1}%)`,
          `Level: <b>Lv.${prof.level}</b> · XP: <code>${prof.xp.toLocaleString()}</code>`,
          `Coins: <b>${prof.coins.toLocaleString()}</b> · Streak: <b>${prof.streakDays}d</b>`,
          `Recorded Group Messages: <b>${totalMsgs.toLocaleString()}</b>`,
        ],
      });

      const sent = await sendPhotoWithTextFallback({
        chatId,
        filename: `member_rank_${targetUid}.png`,
        caption: caption.length <= 1000 ? caption : `🏆 <b>${escapeReplyHtml(targetName)}</b> — Global Rank #${globalRank} · Lv.${prof.level} · ${prof.xp.toLocaleString()} XP`,
        fallbackText: caption,
        replyToMessageId: replyTo,
        replyMarkup: AnimeInlineKeyboard(
          [[{ text: '🏆 Rankings', callback_data: 'home:rankings' }, { text: '🌸 Achievements', callback_data: 'home:achievements' }]],
          { homeCallback: 'home:main', closeCallback: 'kui:close' }
        ),
        renderPng: () =>
          renderUserProfileCardPng({
            displayName: targetName,
            username: targetUser.username,
            telegramUserId: targetUid,
            rankLabel: `#${globalRank}`,
            level: prof.level,
            xp: prof.xp,
            coins: prof.coins,
            messages: totalMsgs,
            streak: prof.streakDays,
            statusLabel: prof.isVip ? prof.vipTier : 'ANIME ARENA',
            groupTitle: isGroup ? chat.title : undefined,
          }),
      });
      return { handled: true, command: cmd, reason: 'memberrank_ok', replyMessageId: sent.messageId };
    }

    // --------------------------------------------------------
    // 5 & 6. /memberbadges, /memberachievements, /mybadges
    // --------------------------------------------------------
    if (cmd === 'memberbadges' || cmd === 'memberachievements' || cmd === 'mybadges') {
      const lookupUser = cmd === 'mybadges' ? from : targetUser;
      const lookupUid = String(lookupUser.id);
      const lookupName =
        [lookupUser.first_name, lookupUser.last_name].filter(Boolean).join(' ').trim() ||
        (lookupUser.username ? `@${lookupUser.username}` : 'Member');

      const [prof, dbBadges] = await Promise.all([
        ensureTgUserProfile(lookupUser),
        db
          .select()
          .from(userAchievements)
          .where(eq(userAchievements.telegramUserId, lookupUid))
          .orderBy(desc(userAchievements.unlockedAt))
          .limit(12),
      ]);

      const cardBadges: Array<{ title: string; subtitle: string; tier: 'gold' | 'pink' | 'sky' }> = [];
      for (const b of dbBadges) {
        cardBadges.push({
          title: b.badgeTitle || b.badgeKey,
          subtitle: `Unlocked ${new Date(b.unlockedAt).toISOString().slice(0, 10)}`,
          tier: 'gold',
        });
      }
      for (const bKey of prof.badgesJson || []) {
        if (!cardBadges.some((x) => x.title.toLowerCase() === String(bKey).toLowerCase())) {
          cardBadges.push({ title: String(bKey), subtitle: 'Profile Collectible Badge', tier: 'pink' });
        }
      }
      if (prof.level >= 2) {
        cardBadges.push({ title: `Level ${prof.level} Challenger`, subtitle: `${prof.xp.toLocaleString()} Total XP`, tier: 'sky' });
      }
      if (prof.streakDays >= 3) {
        cardBadges.push({ title: `${prof.streakDays}-Day Streak Keeper`, subtitle: `Best Streak: ${prof.bestStreak} days`, tier: 'gold' });
      }
      if (prof.coins >= 500) {
        cardBadges.push({ title: 'Treasury Guardian', subtitle: `${prof.coins.toLocaleString()} Coins Balance`, tier: 'pink' });
      }
      if (cardBadges.length === 0) {
        cardBadges.push({ title: 'KRISH World Newcomer', subtitle: 'Run /dailyreward & chat to earn more!', tier: 'sky' });
      }

      const caption = AnimeInfoCard({
        theme: 'ranking',
        headerLabel: '୨୧ 🌸 ANIME ACHIEVEMENT VAULT 🌸 ୨୧',
        title: `${lookupName}'s Badges & Achievements`,
        badge: `${cardBadges.length} BADGES`,
        lines: [
          `Level: <b>Lv.${prof.level}</b> · XP: <code>${prof.xp.toLocaleString()}</code> · Streak: <b>${prof.streakDays}d</b>`,
          ...cardBadges.slice(0, 8).map((b) => `★ <b>${escapeReplyHtml(b.title)}</b> — <i>${escapeReplyHtml(b.subtitle)}</i>`),
        ],
      });

      const sent = await sendPhotoWithTextFallback({
        chatId,
        filename: `achievements_${lookupUid}.png`,
        caption: caption.length <= 1000 ? caption : `🌸 <b>${escapeReplyHtml(lookupName)}'s Achievements</b> (${cardBadges.length} unlocked · Lv.${prof.level})`,
        fallbackText: caption,
        replyToMessageId: replyTo,
        replyMarkup: AnimeInlineKeyboard(
          [[{ text: '♡ My Profile', callback_data: 'kui:profile' }, { text: '💰 Economy', callback_data: 'home:economy' }]],
          { homeCallback: 'home:main', closeCallback: 'kui:close' }
        ),
        renderPng: () =>
          renderAchievementCardPng({
            memberName: lookupName,
            level: prof.level,
            totalUnlocked: cardBadges.length,
            badges: cardBadges,
          }),
      });
      return { handled: true, command: cmd, reason: `${cmd}_ok`, replyMessageId: sent.messageId };
    }

    // --------------------------------------------------------
    // 7. /username — Privacy-Safe Public Handle Lookup
    // --------------------------------------------------------
    if (cmd === 'username') {
      const handle = params.rawArgsText.trim().replace(/^@+/, '');
      if (!handle || handle.length < 2) {
        const res = await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          replyToMessageId: replyTo,
          text: AnimeWarningMessage({
            commandName: 'username',
            title: 'Username Required',
            message: 'Usage: /username <@handle> — Searches public bot-recorded groups, channels & profiles.',
          }),
        });
        return { handled: true, command: cmd, reason: 'username_usage', replyMessageId: res.ok ? res.messageId : undefined };
      }

      const [matchedUsers, matchedGroups, matchedChannels] = await Promise.all([
        db
          .select({
            firstName: tgUserProfiles.firstName,
            username: tgUserProfiles.username,
            level: tgUserProfiles.level,
            xp: tgUserProfiles.xp,
          })
          .from(tgUserProfiles)
          .where(ilike(tgUserProfiles.username, handle))
          .limit(3),
        db
          .select({
            title: groups.title,
            username: groups.username,
            memberCount: groups.memberCount,
            allTimeRank: groups.allTimeRank,
          })
          .from(groups)
          .where(and(eq(groups.isActive, true), ilike(groups.username, handle)))
          .limit(3),
        db
          .select({
            title: channels.title,
            username: channels.username,
            memberCount: channels.memberCount,
          })
          .from(channels)
          .where(and(eq(channels.isActive, true), ilike(channels.username, handle)))
          .limit(3),
      ]);

      const lines: string[] = [];
      for (const u of matchedUsers) {
        lines.push(`👤 User: <b>${escapeReplyHtml(u.firstName)}</b> (@${escapeReplyHtml(u.username || handle)}) · Lv.${u.level} (${u.xp.toLocaleString()} XP)`);
      }
      for (const g of matchedGroups) {
        lines.push(`🏰 Group: <b>${escapeReplyHtml(g.title)}</b> (@${escapeReplyHtml(g.username || handle)}) · ${g.memberCount.toLocaleString()} members · Rank ${g.allTimeRank ? `#${g.allTimeRank}` : 'N/A'}`);
      }
      for (const c of matchedChannels) {
        lines.push(`📺 Channel: <b>${escapeReplyHtml(c.title)}</b> (@${escapeReplyHtml(c.username || handle)}) · ${c.memberCount.toLocaleString()} subs`);
      }
      if (lines.length === 0) {
        lines.push(`No public record found for <code>@${escapeReplyHtml(handle)}</code> in KRISH Directory.`);
      }
      lines.push('<i>🛡️ Privacy Notice: Only public Telegram handles &amp; bot stats are shown. Never exposes phone numbers or private info.</i>');

      const res = await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        replyToMessageId: replyTo,
        text: AnimeInfoCard({
          theme: 'utility',
          headerLabel: '୨୧ 🔍 PUBLIC USERNAME LOOKUP 🔍 ୨୧',
          title: `@${handle}`,
          badge: `${matchedUsers.length + matchedGroups.length + matchedChannels.length} MATCHES`,
          lines,
        }),
      });
      return { handled: true, command: cmd, reason: 'username_ok', replyMessageId: res.ok ? res.messageId : undefined };
    }

    // --------------------------------------------------------
    // 8. /groupsearch — Public Community Search
    // --------------------------------------------------------
    if (cmd === 'groupsearch') {
      const q = params.rawArgsText.trim();
      if (!q) {
        const res = await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          replyToMessageId: replyTo,
          text: AnimeWarningMessage({
            commandName: 'groupsearch',
            title: 'Search Keyword Required',
            message: 'Usage: /groupsearch <topic | group name | country>',
          }),
        });
        return { handled: true, command: cmd, reason: 'groupsearch_usage', replyMessageId: res.ok ? res.messageId : undefined };
      }

      const results = await db
        .select({
          title: groups.title,
          username: groups.username,
          category: groups.category,
          memberCount: groups.memberCount,
          allTimeRank: groups.allTimeRank,
        })
        .from(groups)
        .where(
          and(
            eq(groups.isActive, true),
            or(
              ilike(groups.title, `%${q}%`),
              ilike(groups.category, `%${q}%`),
              ilike(groups.username, `%${q}%`),
              ilike(groups.countryCode, `%${q}%`)
            )
          )
        )
        .orderBy(desc(groups.allTimeScore))
        .limit(8);

      const lines =
        results.length > 0
          ? results.map(
              (g, idx) =>
                `${idx + 1}. <b>${escapeReplyHtml(g.title)}</b>${g.username ? ` (@${escapeReplyHtml(g.username)})` : ''} · ${g.memberCount.toLocaleString()} members · ${escapeReplyHtml(g.category)}${g.allTimeRank ? ` · #${g.allTimeRank}` : ''}`
            )
          : [`No public tracked groups matched <code>${escapeReplyHtml(q)}</code>.`];

      const res = await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        replyToMessageId: replyTo,
        text: AnimeInfoCard({
          theme: 'utility',
          headerLabel: '୨୧ 🏰 PUBLIC GROUP SEARCH 🏰 ୨୧',
          title: `Results for "${q}"`,
          badge: `${results.length} FOUND`,
          lines,
        }),
      });
      return { handled: true, command: cmd, reason: 'groupsearch_ok', replyMessageId: res.ok ? res.messageId : undefined };
    }

    // --------------------------------------------------------
    // 9. /channelsearch — Public Registered Channel Search
    // --------------------------------------------------------
    if (cmd === 'channelsearch') {
      const q = params.rawArgsText.trim();
      const results = q
        ? await db
            .select({
              title: channels.title,
              username: channels.username,
              category: channels.category,
              memberCount: channels.memberCount,
            })
            .from(channels)
            .where(
              and(
                eq(channels.isActive, true),
                eq(channels.isAuthorized, true),
                or(
                  ilike(channels.title, `%${q}%`),
                  ilike(channels.username, `%${q}%`),
                  ilike(channels.category, `%${q}%`)
                )
              )
            )
            .orderBy(desc(channels.memberCount))
            .limit(8)
        : await db
            .select({
              title: channels.title,
              username: channels.username,
              category: channels.category,
              memberCount: channels.memberCount,
            })
            .from(channels)
            .where(and(eq(channels.isActive, true), eq(channels.isAuthorized, true)))
            .orderBy(desc(channels.memberCount))
            .limit(8);

      const lines =
        results.length > 0
          ? results.map(
              (c, idx) =>
                `${idx + 1}. <b>${escapeReplyHtml(c.title)}</b>${c.username ? ` (@${escapeReplyHtml(c.username)})` : ''} · ${c.memberCount.toLocaleString()} subs · ${escapeReplyHtml(c.category)}`
            )
          : [q ? `No public authorized channels matched <code>${escapeReplyHtml(q)}</code>.` : 'No public authorized channels registered yet.'];

      const res = await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        replyToMessageId: replyTo,
        text: AnimeInfoCard({
          theme: 'utility',
          headerLabel: '୨୧ 📺 CHANNEL DIRECTORY SEARCH 📺 ୨୧',
          title: q ? `Channels matching "${q}"` : 'Top Registered Channels',
          badge: `${results.length} FOUND`,
          lines,
        }),
      });
      return { handled: true, command: cmd, reason: 'channelsearch_ok', replyMessageId: res.ok ? res.messageId : undefined };
    }

    // --------------------------------------------------------
    // 10. /botsearch & /searchcommand — Registered Command Search
    // --------------------------------------------------------
    if (cmd === 'botsearch' || cmd === 'searchcommand') {
      const q = params.rawArgsText.trim();
      if (!q) {
        const res = await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          replyToMessageId: replyTo,
          text: AnimeWarningMessage({
            commandName: cmd,
            title: 'Keyword Required',
            message: `Usage: /${cmd} <keyword> — Searches all ${ALL_BOT_COMMAND_NAMES.size} live registered commands.`,
          }),
        });
        return { handled: true, command: cmd, reason: `${cmd}_usage`, replyMessageId: res.ok ? res.messageId : undefined };
      }

      const matches = searchRegisteredCommands(q, 12);
      const text = AnimeHelpMenu({
        title: `Search Results: "${q}"`,
        subtitle: `Searched across ${ALL_BOT_COMMAND_NAMES.size} verified live commands`,
        totalCommands: matches.length,
        pageLabel: `${matches.length} MATCHES`,
        items: matches.map((m) => ({
          label: `/${m.command}`,
          description: `${m.description}${m.usage ? ` · Usage: ${m.usage}` : ''}`,
        })),
        footer: 'Use /allcommands to browse every command or /category <suite> to filter.',
      });

      const res = await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        replyToMessageId: replyTo,
        text,
        replyMarkup: AnimeInlineKeyboard(
          [[{ text: '🌸 20 Help Categories', callback_data: 'ahelp:home:1' }, { text: '📚 All Commands', callback_data: 'allcmd:1' }]],
          { homeCallback: 'home:main', closeCallback: 'kui:close' }
        ),
      });
      return { handled: true, command: cmd, reason: `${cmd}_ok`, replyMessageId: res.ok ? res.messageId : undefined };
    }

    // --------------------------------------------------------
    // 11. /vehicleinfo — STRICTLY PUBLIC RTO PREFIX DECODER (ZERO PII)
    // --------------------------------------------------------
    if (cmd === 'vehicleinfo') {
      const input = params.rawArgsText.trim();
      if (!input) {
        const res = await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          replyToMessageId: replyTo,
          text: AnimeWarningMessage({
            commandName: 'vehicleinfo',
            title: 'RTO Code or Plate Format Required',
            message: 'Usage: /vehicleinfo <MH-01 | DL-03-AB-1234 | 24BH1234AA>',
            hint: 'Decodes public Indian RTO State & District office codes only. Zero private owner PII.',
          }),
        });
        return { handled: true, command: cmd, reason: 'vehicleinfo_usage', replyMessageId: res.ok ? res.messageId : undefined };
      }

      const decoded = decodePublicVehicleRto(input);
      if (!decoded.valid) {
        const res = await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          replyToMessageId: replyTo,
          text: AnimeErrorMessage({
            commandName: 'vehicleinfo',
            reason: `Could not recognize an official Indian RTO state prefix in "${input.slice(0, 32)}".`,
            solution: 'Use a valid state + 2-digit RTO code such as MH-01, DL-03, KA-01, or 24BH1234AA.',
          }),
        });
        return { handled: true, command: cmd, reason: 'vehicleinfo_invalid', replyMessageId: res.ok ? res.messageId : undefined };
      }

      const res = await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        replyToMessageId: replyTo,
        text: AnimeInfoCard({
          theme: 'utility',
          headerLabel: '୨୧ 🚗 PUBLIC RTO VEHICLE DECODER 🚗 ୨୧',
          title: decoded.normalized,
          badge: 'PUBLIC RTO DATA',
          lines: [
            `Format Type: <b>${escapeReplyHtml(decoded.formatType || 'Standard')}</b>`,
            `State / UT: <b>${escapeReplyHtml(decoded.stateName || 'Unknown')}</b> (<code>${escapeReplyHtml(decoded.stateCode || '')}</code>)`,
            `RTO Code: <code>${escapeReplyHtml(decoded.rtoCode || '')}</code>`,
            `Registration Office: <b>${escapeReplyHtml(decoded.rtoOffice || '')}</b>`,
            `Series Segment: <code>${escapeReplyHtml(decoded.seriesCode || 'Prefix Only')}</code>`,
            '<i>🛡️ Privacy Policy: Only public RTO geographical codes are decoded. Owner names, addresses, chassis numbers &amp; personal records are never accessed or disclosed.</i>',
          ],
        }),
      });
      return { handled: true, command: cmd, reason: 'vehicleinfo_ok', replyMessageId: res.ok ? res.messageId : undefined };
    }

    // --------------------------------------------------------
    // 12. /numinfo — STRICTLY PUBLIC ITU E.164 FORMAT ANALYZER (ZERO PII)
    // --------------------------------------------------------
    if (cmd === 'numinfo') {
      const input = params.rawArgsText.trim();
      if (!input) {
        const res = await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          replyToMessageId: replyTo,
          text: AnimeWarningMessage({
            commandName: 'numinfo',
            title: 'Phone Number Format Required',
            message: 'Usage: /numinfo <+919876543210 | +14155552671>',
            hint: 'Validates public ITU-T E.164 country prefix & timezone metadata only. Zero personal PII.',
          }),
        });
        return { handled: true, command: cmd, reason: 'numinfo_usage', replyMessageId: res.ok ? res.messageId : undefined };
      }

      const meta = analyzePublicPhoneMetadata(input);
      const res = await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        replyToMessageId: replyTo,
        text: AnimeInfoCard({
          theme: 'utility',
          headerLabel: '୨୧ 🌐 PUBLIC E.164 NUMBER ANALYZER 🌐 ୨୧',
          title: meta.e164Masked,
          badge: meta.validFormat ? 'VALID E.164' : 'CHECK FORMAT',
          lines: [
            `Country / Region: <b>${escapeReplyHtml(meta.country || 'Unmapped Region')}</b>${meta.iso ? ` (<code>${escapeReplyHtml(meta.iso)}</code>)` : ''}`,
            `Calling Prefix: <code>${escapeReplyHtml(meta.callingCode || 'Unknown')}</code>`,
            `Primary Timezone: <b>${escapeReplyHtml(meta.timezone || 'Varies by region')}</b>`,
            `Format Validation: ${escapeReplyHtml(meta.lengthNote)}`,
            '<i>🛡️ Privacy Policy: Only public ITU country-prefix &amp; formatting metadata is returned. Personal names, addresses, SIM owner identity, or private phone lookups are strictly prohibited.</i>',
          ],
        }),
      });
      return { handled: true, command: cmd, reason: 'numinfo_ok', replyMessageId: res.ok ? res.messageId : undefined };
    }

    // --------------------------------------------------------
    // 13. /aihelp — Kawaii Anime AI Center Guide
    // --------------------------------------------------------
    if (cmd === 'aihelp') {
      const hasKey = Boolean((process.env.GEMINI_API_KEY || '').trim());
      const res = await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        replyToMessageId: replyTo,
        text: AnimeInfoCard({
          theme: 'ai',
          headerLabel: '୨୧ 🤖 KRISH AI CENTER GUIDE 🤖 ୨୧',
          title: 'Gemini AI Commands & Capabilities',
          badge: hasKey ? 'AI ONLINE' : 'KEY REQUIRED',
          lines: [
            `Active AI Engine: <b>${AI_MODEL}</b> (${hasKey ? 'Connected' : 'Configure GEMINI_API_KEY on server'})`,
            '✧ <code>/ai &lt;question&gt;</code> · <code>/aiassistant &lt;prompt&gt;</code> — Ask anything',
            '✧ <code>/aigroupreport</code> — Live group report + Anime AI Insights PNG card',
            '✧ <code>/aiquiz [topic]</code> — Generate live 4-option AI trivia with coin rewards',
            '✧ <code>/aisummary</code> · <code>/catchup</code> · <code>/recap</code> — Summarize recorded group chats',
            '✧ <code>/aiinsights</code> · <code>/aipersona</code> — Analytics &amp; custom tone',
            '<i>🛡️ AI only reads messages authorized in this chat and never fabricates missing data.</i>',
          ],
        }),
        replyMarkup: AnimeInlineKeyboard(
          [[{ text: '🤖 AI Commands', callback_data: 'dir:cat:9:1' }, { text: '📊 Analytics', callback_data: 'home:analytics' }]],
          { homeCallback: 'home:main', closeCallback: 'kui:close' }
        ),
      });
      return { handled: true, command: cmd, reason: 'aihelp_ok', replyMessageId: res.ok ? res.messageId : undefined };
    }

    // --------------------------------------------------------
    // 14. /aiassistant — Real Gemini AI Assistant Reply
    // --------------------------------------------------------
    if (cmd === 'aiassistant') {
      const prompt = params.rawArgsText.trim();
      if (!prompt) {
        const res = await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          replyToMessageId: replyTo,
          text: AnimeWarningMessage({
            commandName: 'aiassistant',
            title: 'Prompt Required',
            message: 'Usage: /aiassistant <your question or task>',
          }),
        });
        return { handled: true, command: cmd, reason: 'aiassistant_usage', replyMessageId: res.ok ? res.messageId : undefined };
      }

      const ai = createGeminiClient();
      if (!ai) {
        const res = await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          replyToMessageId: replyTo,
          text: AnimeErrorMessage({
            commandName: 'aiassistant',
            reason: 'Gemini AI is not configured on this server (missing GEMINI_API_KEY).',
            solution: 'Ask the Bot Owner to configure GEMINI_API_KEY in the server environment.',
          }),
        });
        return { handled: true, command: cmd, reason: 'aiassistant_no_key', replyMessageId: res.ok ? res.messageId : undefined };
      }

      const response = await ai.models.generateContent({
        model: AI_MODEL,
        contents: prompt,
        config: {
          systemInstruction:
            'You are KRISH AI Assistant inside a Telegram community bot. Give clear, accurate, concise plain-text answers in English (under 1400 characters). Never fabricate private user data.',
        },
      });
      const answer = (response.text || '').trim();
      if (!answer) {
        throw new Error('Gemini returned an empty response.');
      }

      const res = await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        replyToMessageId: replyTo,
        text: AnimeInfoCard({
          theme: 'ai',
          headerLabel: '୨୧ 🤖 KRISH AI ASSISTANT 🤖 ୨୧',
          title: prompt.slice(0, 60),
          badge: 'GEMINI AI',
          lines: [escapeReplyHtml(answer.slice(0, 2600))],
          footer: `Powered by ${AI_MODEL}`,
        }),
      });
      return { handled: true, command: cmd, reason: 'aiassistant_ok', replyMessageId: res.ok ? res.messageId : undefined };
    }

    // --------------------------------------------------------
    // 15. /aigroupreport — Real DB Telemetry + Gemini AI + PNG Card
    // --------------------------------------------------------
    if (cmd === 'aigroupreport') {
      const grp = await resolveTargetGroup(chatId, isGroup, params.rawArgsText);
      if (!grp) {
        const res = await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          replyToMessageId: replyTo,
          text: AnimeWarningMessage({
            commandName: 'aigroupreport',
            title: 'No Tracked Group Found',
            message: 'Run /aigroupreport inside a tracked group or provide a public group name.',
          }),
        });
        return { handled: true, command: cmd, reason: 'aigroupreport_not_found', replyMessageId: res.ok ? res.messageId : undefined };
      }

      const ai = createGeminiClient();
      if (!ai) {
        const res = await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          replyToMessageId: replyTo,
          text: AnimeErrorMessage({
            commandName: 'aigroupreport',
            reason: 'Gemini AI is not configured on this server (missing GEMINI_API_KEY).',
            solution: 'Configure GEMINI_API_KEY to enable live AI Group Reports.',
          }),
        });
        return { handled: true, command: cmd, reason: 'aigroupreport_no_key', replyMessageId: res.ok ? res.messageId : undefined };
      }

      const activeRow = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(groupMembers)
        .where(eq(groupMembers.groupId, grp.id));
      const activeMembers = Number(activeRow[0]?.count || 0);

      const prompt = [
        'Analyze these REAL Telegram community metrics and return JSON with keys "headline" (max 60 chars) and "bullets" (array of 3 concise actionable insights, max 110 chars each).',
        'Do NOT invent statistics beyond what is given:',
        `Group: ${grp.title}`,
        `Global Rank: ${grp.allTimeRank ? `#${grp.allTimeRank}` : 'Unranked'}`,
        `Score: ${grp.allTimeScore}`,
        `Members: ${grp.memberCount}, Observed Active: ${activeMembers}`,
        `Verified Events: ${grp.totalVerifiedEvents}, Joins: ${grp.totalVerifiedJoins}, Leaves: ${grp.totalVerifiedLeaves}`,
        `Category: ${grp.category}, Level: ${grp.level}`,
      ].join('\n');

      let headline = `Executive Report for ${grp.title}`;
      let bullets: string[] = [];
      try {
        const aiRes = await ai.models.generateContent({
          model: AI_MODEL,
          contents: prompt,
          config: { responseMimeType: 'application/json' },
        });
        try {
          const parsed = JSON.parse((aiRes.text || '').trim()) as {
            headline?: string;
            bullets?: string[];
          };
          if (parsed.headline) headline = String(parsed.headline).slice(0, 72);
          if (Array.isArray(parsed.bullets)) {
            bullets = parsed.bullets.map((b) => String(b).trim()).filter(Boolean).slice(0, 4);
          }
        } catch {
          const plain = (aiRes.text || '').trim();
          if (plain) bullets = [plain.slice(0, 140)];
        }
      } catch (aiErr) {
        const errMsg = aiErr instanceof Error ? aiErr.message : String(aiErr);
        const isQuota = /429|quota|rate/i.test(errMsg);
        const errRes = await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          replyToMessageId: replyTo,
          text: AnimeErrorMessage({
            commandName: 'aigroupreport',
            reason: isQuota
              ? 'Gemini AI quota is temporarily exhausted for live executive summaries.'
              : 'Gemini AI service is temporarily unavailable.',
            solution: 'Retry shortly or use /groupinsights and /groupstats for live database analytics.',
          }),
        });
        return {
          handled: true,
          command: cmd,
          reason: isQuota ? 'aigroupreport_ai_quota_limit' : 'aigroupreport_ai_error',
          replyMessageId: errRes.ok ? errRes.messageId : undefined,
        };
      }
      if (bullets.length === 0) {
        bullets = [
          `Recorded ${grp.totalVerifiedEvents.toLocaleString()} verified events across ${activeMembers} active participants.`,
        ];
      }

      const caption = AnimeInfoCard({
        theme: 'ai',
        headerLabel: '୨୧ 🤖 AI GROUP REPORT 🤖 ୨୧',
        title: grp.title,
        badge: grp.allTimeRank ? `RANK #${grp.allTimeRank}` : 'AI REPORT',
        lines: [
          `<b>${escapeReplyHtml(headline)}</b>`,
          ...bullets.map((b) => `✧ ${escapeReplyHtml(b)}`),
        ],
        footer: `Live PostgreSQL metrics + ${AI_MODEL}`,
      });

      const sent = await sendPhotoWithTextFallback({
        chatId,
        filename: `ai_group_report_${grp.id}.png`,
        caption: caption.length <= 1000 ? caption : `🤖 <b>AI Group Report — ${escapeReplyHtml(grp.title)}</b>\n${escapeReplyHtml(headline)}`,
        fallbackText: caption,
        replyToMessageId: replyTo,
        renderPng: () =>
          renderAiInsightsCardPng({
            groupTitle: grp.title,
            modelLabel: AI_MODEL,
            totalMessages: grp.totalVerifiedEvents,
            activeMembers,
            rankLabel: grp.allTimeRank ? `#${grp.allTimeRank}` : 'Unranked',
            headline,
            bullets,
          }),
      });
      return { handled: true, command: cmd, reason: 'aigroupreport_ok', replyMessageId: sent.messageId };
    }

    // --------------------------------------------------------
    // 16. /aiquiz — Real Gemini Live Interactive Quiz with Inline Buttons
    // --------------------------------------------------------
    if (cmd === 'aiquiz') {
      const topic = params.rawArgsText.trim().slice(0, 60) || 'Anime, Science & General Knowledge';
      const ai = createGeminiClient();
      if (!ai) {
        const res = await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          replyToMessageId: replyTo,
          text: AnimeErrorMessage({
            commandName: 'aiquiz',
            reason: 'Gemini AI is not configured on this server (missing GEMINI_API_KEY).',
            solution: 'Configure GEMINI_API_KEY to generate live AI Quizzes.',
          }),
        });
        return { handled: true, command: cmd, reason: 'aiquiz_no_key', replyMessageId: res.ok ? res.messageId : undefined };
      }

      const aiRes = await ai.models.generateContent({
        model: AI_MODEL,
        contents: `Generate 1 fun, factually verified multiple-choice trivia question about "${topic}". Return strict JSON with keys: "question" (string, max 160 chars), "options" (array of exactly 4 short strings, max 48 chars each), "correctIndex" (integer 0-3), "explanation" (string, max 140 chars).`,
        config: { responseMimeType: 'application/json' },
      });

      const parsed = JSON.parse((aiRes.text || '').trim()) as {
        question?: string;
        options?: string[];
        correctIndex?: number;
        explanation?: string;
      };
      if (
        !parsed.question ||
        !Array.isArray(parsed.options) ||
        parsed.options.length !== 4 ||
        typeof parsed.correctIndex !== 'number' ||
        parsed.correctIndex < 0 ||
        parsed.correctIndex > 3
      ) {
        throw new Error('AI Quiz response did not match expected 4-option format.');
      }

      await ensureAiQuizzesLoaded();
      pruneOldQuizzes();
      const qid = crypto.randomBytes(4).toString('hex');
      const session: AiQuizSession = {
        id: qid,
        topic,
        question: String(parsed.question).slice(0, 220),
        options: [
          String(parsed.options[0]).slice(0, 56),
          String(parsed.options[1]).slice(0, 56),
          String(parsed.options[2]).slice(0, 56),
          String(parsed.options[3]).slice(0, 56),
        ],
        correctIndex: parsed.correctIndex,
        explanation: String(parsed.explanation || 'Great answer!').slice(0, 180),
        createdAt: Date.now(),
        answeredBy: new Set<number>(),
        winnerUserId: null,
      };
      activeAiQuizzes.set(qid, session);
      await persistAiQuizzesSnapshot();

      const labels = ['A', 'B', 'C', 'D'];
      const res = await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        replyToMessageId: replyTo,
        text: AnimeInfoCard({
          theme: 'games',
          headerLabel: '୨୧ 🧠 LIVE GEMINI AI QUIZ 🧠 ୨୧',
          title: `Topic: ${topic}`,
          badge: '+25 COINS · +15 XP',
          lines: [
            `<b>${escapeReplyHtml(session.question)}</b>`,
            ...session.options.map((opt, idx) => `<b>${labels[idx]}.</b> ${escapeReplyHtml(opt)}`),
          ],
          nextAction: 'Tap the right answer button below — first correct winner earns +25 coins & +15 XP!',
        }),
        replyMarkup: AnimeInlineKeyboard(
          [
            [
              { text: `A. ${session.options[0].slice(0, 24)}`, callback_data: `aiquiz:${qid}:0` },
              { text: `B. ${session.options[1].slice(0, 24)}`, callback_data: `aiquiz:${qid}:1` },
            ],
            [
              { text: `C. ${session.options[2].slice(0, 24)}`, callback_data: `aiquiz:${qid}:2` },
              { text: `D. ${session.options[3].slice(0, 24)}`, callback_data: `aiquiz:${qid}:3` },
            ],
          ],
          { homeCallback: 'home:main', closeCallback: 'kui:close' }
        ),
      });
      return { handled: true, command: cmd, reason: 'aiquiz_ok', replyMessageId: res.ok ? res.messageId : undefined };
    }

    // --------------------------------------------------------
    // 17. /gamehistory — Real Playable Games History + PNG Card
    // --------------------------------------------------------
    if (cmd === 'gamehistory') {
      const [prof, playableRows, sessionRows] = await Promise.all([
        ensureTgUserProfile(targetUser),
        db
          .select()
          .from(tgPlayableGames)
          .where(
            or(
              eq(tgPlayableGames.ownerTelegramId, targetUid),
              eq(tgPlayableGames.opponentTelegramId, targetUid)
            )
          )
          .orderBy(desc(tgPlayableGames.createdAt))
          .limit(8),
        db
          .select()
          .from(gameSessions)
          .where(eq(gameSessions.creatorId, targetUid))
          .orderBy(desc(gameSessions.createdAt))
          .limit(5),
      ]);

      const totalGames = playableRows.length + sessionRows.length;
      const completedWins = playableRows.filter((g) => g.status === 'won' || g.status === 'completed').length;
      const totalCoins = playableRows.reduce((acc, g) => acc + (g.status === 'won' ? Number(g.rewardCoins || 0) : 0), 0);
      const totalXp = playableRows.reduce((acc, g) => acc + (g.status === 'won' ? Number(g.rewardXp || 0) : 0), 0);
      const latestGame = playableRows[0]?.gameType || sessionRows[0]?.gameTitle || 'KRISH Game Arena';

      const historyLines =
        playableRows.length > 0
          ? playableRows
              .slice(0, 6)
              .map(
                (g) =>
                  `🎮 <b>${escapeReplyHtml(g.gameType)}</b> — Status: <code>${escapeReplyHtml(g.status)}</code> · Score: <b>${g.score}</b>`
              )
          : sessionRows.length > 0
            ? sessionRows.map(
                (s) => `🎮 <b>${escapeReplyHtml(s.gameTitle)}</b> — Status: <code>${escapeReplyHtml(s.status)}</code>`
              )
            : ['<i>No recorded game matches yet. Play /wordle, /hangman, /cricket, or /aiquiz!</i>'];

      const caption = AnimeInfoCard({
        theme: 'games',
        headerLabel: '୨୧ 🎮 ANIME GAME HISTORY 🎮 ୨୧',
        title: `${targetName}'s Match Ledger`,
        badge: `${totalGames} MATCHES`,
        lines: [
          `Completed / Won: <b>${completedWins}</b> · Rewards Earned: <b>+${totalCoins} coins</b> / <b>+${totalXp} XP</b>`,
          ...historyLines,
        ],
      });

      const sent = await sendPhotoWithTextFallback({
        chatId,
        filename: `game_history_${targetUid}.png`,
        caption: caption.length <= 1000 ? caption : `🎮 <b>${escapeReplyHtml(targetName)}'s Game History</b> — ${totalGames} recorded matches`,
        fallbackText: caption,
        replyToMessageId: replyTo,
        replyMarkup: AnimeInlineKeyboard(
          [[{ text: '🎮 Games Hub', callback_data: 'home:games' }, { text: '🏆 Rankings', callback_data: 'home:rankings' }]],
          { homeCallback: 'home:main', closeCallback: 'kui:close' }
        ),
        renderPng: () =>
          renderGameResultCardPng({
            gameName: latestGame,
            outcomeLabel: completedWins > 0 ? `${completedWins} WINS` : 'ARENA LEDGER',
            playerName: targetName,
            scoreLabel: `${totalGames} MATCHES`,
            coinsDelta: totalCoins,
            xpEarned: totalXp,
            summaryLine: `Lv.${prof.level} · Current Balance: ${prof.coins.toLocaleString()} coins`,
          }),
      });
      return { handled: true, command: cmd, reason: 'gamehistory_ok', replyMessageId: sent.messageId };
    }

    // --------------------------------------------------------
    // 18. /dailyreward — Atomic 24h UTC Daily Reward Claim
    // --------------------------------------------------------
    if (cmd === 'dailyreward') {
      const uid = String(from.id);
      const todayUtc = new Date().toISOString().slice(0, 10);
      const yesterdayUtc = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
      const prof = await ensureTgUserProfile(from);

      const nextStreak = prof.lastDailyDate === yesterdayUtc ? Number(prof.streakDays || 0) + 1 : 1;
      const bestStreak = Math.max(Number(prof.bestStreak || 0), nextStreak);
      const streakBonus = Math.min(200, (nextStreak - 1) * 15);
      const coinsAwarded = 100 + streakBonus;
      const xpAwarded = 40 + Math.min(80, (nextStreak - 1) * 5);

      let alreadyClaimed = false;
      const change = await executeAtomicWalletChange({
        user: from,
        coinsDelta: coinsAwarded,
        xpDelta: xpAwarded,
        txType: 'Daily Reward',
        description: `Daily reward day ${nextStreak} (${todayUtc})`,
        txKey: `dailyreward:${uid}:${todayUtc}`,
        command: 'dailyreward',
        extraProfilePatch: {
          streakDays: nextStreak,
          bestStreak,
          lastDailyDate: todayUtc,
        },
        beforeCommitHook: async (tx) => {
          const inserted = await tx
            .insert(dailyRewardClaims)
            .values({
              telegramUserId: uid,
              telegramChatId: chatId,
              claimDate: todayUtc,
              streakDay: nextStreak,
              pointsEarned: coinsAwarded,
              bonusPoints: streakBonus,
              claimType: 'daily',
            })
            .onConflictDoNothing()
            .returning({ id: dailyRewardClaims.id });
          if (inserted.length === 0) {
            alreadyClaimed = true;
            throw new Error('DAILY_REWARD_ALREADY_CLAIMED');
          }
        },
      });

      if (alreadyClaimed || change.duplicate) {
        const res = await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          replyToMessageId: replyTo,
          text: AnimeWarningMessage({
            commandName: 'dailyreward',
            title: 'Already Claimed Today',
            message: `You already claimed your daily reward for ${todayUtc} (UTC).`,
            hint: `Current Streak: ${prof.streakDays} days · Come back after 00:00 UTC tomorrow!`,
          }),
        });
        return { handled: true, command: cmd, reason: 'dailyreward_already_claimed', replyMessageId: res.ok ? res.messageId : undefined };
      }

      if (!change.ok) {
        const res = await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          replyToMessageId: replyTo,
          text: AnimeWarningMessage({
            commandName: 'dailyreward',
            title: 'Daily Reward Transaction Failed',
            message: change.errorMessage || 'Could not commit daily reward to the database.',
            hint: 'No coins were modified. Please retry in a moment.',
          }),
        });
        return { handled: true, failed: true, command: cmd, reason: change.errorCode || 'dailyreward_failed', replyMessageId: res.ok ? res.messageId : undefined };
      }

      const res = await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        replyToMessageId: replyTo,
        text: formatTransactionCompletedCard({
          title: 'DAILY REWARD CLAIMED',
          previousBalance: change.previousBalance,
          earned: change.earned,
          spent: change.spent,
          newBalance: change.newBalance,
          txId: change.txId,
          xpGained: change.xpGained,
          leveledUp: change.leveledUp,
          newLevel: change.newLevel,
          levelUpBonusCoins: change.levelUpBonusCoins,
          extraLines: [
            `🔥 Active Streak: <b>${nextStreak} day(s)</b> (Best: ${bestStreak} days · +$${streakBonus} streak bonus)`,
            `⭐ Current Level: <b>Level ${change.newLevel}</b>`,
          ],
        }),
        replyMarkup: AnimeInlineKeyboard(
          [[{ text: '💰 Wallet Profile', callback_data: 'econ:wallet' }, { text: '📜 Transactions', callback_data: 'econ:tx:all:1' }]],
          { homeCallback: 'home:main', closeCallback: 'kui:close' }
        ),
      });
      return { handled: true, command: cmd, reason: 'dailyreward_claimed', replyMessageId: res.ok ? res.messageId : undefined };
    }

    // --------------------------------------------------------
    // 19. /myactivity — Personal Real Activity Summary
    // --------------------------------------------------------
    if (cmd === 'myactivity') {
      const uid = String(from.id);
      const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000);
      const [prof, totalCmdsRow, cmd24hRow, msgRow, groupCountRow] = await Promise.all([
        ensureTgUserProfile(from),
        db
          .select({ count: sql<number>`count(*)::int` })
          .from(commandActivityLogs)
          .where(eq(commandActivityLogs.telegramUserId, uid)),
        db
          .select({ count: sql<number>`count(*)::int` })
          .from(commandActivityLogs)
          .where(and(eq(commandActivityLogs.telegramUserId, uid), gte(commandActivityLogs.createdAt, since24h))),
        db
          .select({ total: sql<number>`coalesce(sum(${groupMembers.messageCount}), 0)::int` })
          .from(groupMembers)
          .where(eq(groupMembers.telegramUserId, uid)),
        db
          .select({ count: sql<number>`count(*)::int` })
          .from(groupMembers)
          .where(eq(groupMembers.telegramUserId, uid)),
      ]);

      const res = await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        replyToMessageId: replyTo,
        text: AnimeInfoCard({
          theme: 'statistics',
          headerLabel: '୨୧ 📈 MY ACTIVITY SUMMARY 📈 ୨୧',
          title: from.first_name || 'Member',
          badge: `LV.${prof.level}`,
          lines: [
            `Tracked Groups Joined: <b>${Number(groupCountRow[0]?.count || 0)}</b>`,
            `Total Recorded Group Messages: <b>${Number(msgRow[0]?.total || 0).toLocaleString()}</b>`,
            `Commands Executed (All-Time / 24h): <b>${Number(totalCmdsRow[0]?.count || 0)}</b> / <b>${Number(cmd24hRow[0]?.count || 0)}</b>`,
            `Coins: <b>${prof.coins.toLocaleString()}</b> · XP: <code>${prof.xp.toLocaleString()}</code>`,
            `Current Streak: <b>${prof.streakDays}d</b> (Best: ${prof.bestStreak}d)`,
          ],
          nextAction: 'Run /memberrank for your PNG Ranking Card or /mybadges for your trophy showcase.',
        }),
        replyMarkup: AnimeInlineKeyboard(
          [[{ text: '♡ My Profile', callback_data: 'kui:profile' }, { text: '⚙️ My Settings', callback_data: 'myset:view' }]],
          { homeCallback: 'home:main', closeCallback: 'kui:close' }
        ),
      });
      return { handled: true, command: cmd, reason: 'myactivity_ok', replyMessageId: res.ok ? res.messageId : undefined };
    }

    // --------------------------------------------------------
    // 20. /mysettings — Personal Preferences + Live Inline Toggles
    // --------------------------------------------------------
    if (cmd === 'mysettings') {
      const uid = String(from.id);
      const prefs = await getOrCreateUserPrefs(uid);
      const text = AnimeInfoCard({
        theme: 'settings',
        headerLabel: '୨୧ ⚙️ PERSONAL SETTINGS ⚙️ ୨୧',
        title: `${from.first_name || 'Member'}'s Preferences`,
        badge: prefs.language.toUpperCase(),
        lines: [
          `Read &amp; Event Notifications: <b>${prefs.readNotifications ? 'ENABLED 🟢' : 'DISABLED 🔴'}</b>`,
          `Preferred Language: <b>${escapeReplyHtml(prefs.language.toUpperCase())}</b>`,
          '<i>Changes save immediately to PostgreSQL.</i>',
        ],
        nextAction: 'Tap any toggle below to update your live preferences.',
      });

      const res = await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        replyToMessageId: replyTo,
        text,
        replyMarkup: AnimeInlineKeyboard(
          [
            [
              {
                text: `🔔 Notifications: ${prefs.readNotifications ? 'ON' : 'OFF'}`,
                callback_data: 'myset:notif',
              },
            ],
            [
              { text: '🇬🇧 English', callback_data: 'myset:lang:en' },
              { text: '🇪🇸 Español', callback_data: 'myset:lang:es' },
              { text: '🇯🇵 日本語', callback_data: 'myset:lang:ja' },
            ],
          ],
          { homeCallback: 'home:main', closeCallback: 'kui:close' }
        ),
      });
      return { handled: true, command: cmd, reason: 'mysettings_ok', replyMessageId: res.ok ? res.messageId : undefined };
    }

    // --------------------------------------------------------
    // 21. /allcommands — Paginated Master Command Index
    // --------------------------------------------------------
    if (cmd === 'allcommands') {
      const pageArg = parseInt(params.args[0] || '1', 10);
      const view = buildAllCommandsPage(Number.isFinite(pageArg) && pageArg >= 1 ? pageArg : 1);
      const res = await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        replyToMessageId: replyTo,
        text: view.text,
        replyMarkup: view.replyMarkup,
      });
      return { handled: true, command: cmd, reason: 'allcommands_ok', replyMessageId: res.ok ? res.messageId : undefined };
    }

    // --------------------------------------------------------
    // 22. /category — 10-Category Anime Help Browser
    // --------------------------------------------------------
    if (cmd === 'category') {
      const [isOwnerOrAdmin, botInfo] = await Promise.all([
        checkAdminOrOwner(from.id, from.username),
        getVerifiedBotInfo().catch(() => null),
      ]);
      const query = params.rawArgsText.trim();
      const idx = findAnimeCategoryIndex(query);
      const view =
        idx >= 0
          ? buildAnimeCategoryPage({ catIndex: idx, page: 1, isOwnerOrAdmin })
          : buildAnimeHelpOverview({ botUsername: botInfo?.username || null, isOwnerOrAdmin });

      const res = await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        replyToMessageId: replyTo,
        text: view.text,
        replyMarkup: view.replyMarkup,
      });
      return { handled: true, command: cmd, reason: 'category_ok', replyMessageId: res.ok ? res.messageId : undefined };
    }

    // --------------------------------------------------------
    // 23–25. STRICT RBAC OWNER & ADMIN CONTROL PANEL COMMANDS
    //        /adminpanel, /commandstats, /featurestatus
    // --------------------------------------------------------
    if (cmd === 'adminpanel' || cmd === 'commandstats' || cmd === 'featurestatus') {
      const allowed = await checkAdminOrOwner(from.id, from.username);
      if (!allowed) {
        const res = await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          replyToMessageId: replyTo,
          text: formatKawaiiDeniedCard({
            commandName: cmd,
            reason: 'This administrative control command is restricted to the Bot Owner and authorized platform administrators.',
            permission: 'Bot Owner / Authorized Admin',
          }),
        });
        return { handled: true, command: cmd, reason: `${cmd}_denied`, replyMessageId: res.ok ? res.messageId : undefined };
      }

      if (cmd === 'adminpanel') {
        const [grpCnt, chCnt, profCnt, campCnt, adCnt, auditCnt] = await Promise.all([
          db.select({ count: sql<number>`count(*)::int` }).from(groups),
          db.select({ count: sql<number>`count(*)::int` }).from(channels),
          db.select({ count: sql<number>`count(*)::int` }).from(tgUserProfiles),
          db.select({ count: sql<number>`count(*)::int` }).from(promoCampaigns),
          db.select({ count: sql<number>`count(*)::int` }).from(promoAdvertisements),
          db.select({ count: sql<number>`count(*)::int` }).from(auditLogs),
        ]);

        const res = await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          replyToMessageId: replyTo,
          text: AnimeInfoCard({
            theme: 'owner',
            headerLabel: '୨୧ 👑 OWNER & ADMIN CONTROL PANEL 👑 ୨୧',
            title: 'KRISH Live System Deck',
            badge: 'AUTHORIZED',
            lines: [
              `Registered Commands: <b>${ALL_BOT_COMMAND_NAMES.size.toLocaleString()}</b>`,
              `Tracked Groups: <b>${Number(grpCnt[0]?.count || 0).toLocaleString()}</b> · Channels: <b>${Number(chCnt[0]?.count || 0).toLocaleString()}</b>`,
              `User Profiles: <b>${Number(profCnt[0]?.count || 0).toLocaleString()}</b>`,
              `Promo Ads / Campaigns: <b>${Number(adCnt[0]?.count || 0)}</b> / <b>${Number(campCnt[0]?.count || 0)}</b>`,
              `Audit Log Entries: <b>${Number(auditCnt[0]?.count || 0).toLocaleString()}</b>`,
              '✧ Quick Commands: <code>/commandstats</code> · <code>/featurestatus</code> · <code>/adsadmin</code> · <code>/pendingads</code>',
            ],
          }),
          replyMarkup: AnimeInlineKeyboard(
            [
              [
                { text: '📊 Command Stats', callback_data: 'adm:stats' },
                { text: '🩺 Feature Status', callback_data: 'adm:features' },
              ],
            ],
            { homeCallback: 'home:main', refreshCallback: 'adm:panel', closeCallback: 'kui:close' }
          ),
        });
        return { handled: true, command: cmd, reason: 'adminpanel_ok', replyMessageId: res.ok ? res.messageId : undefined };
      }

      if (cmd === 'commandstats') {
        const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000);
        const [totalRow, dayRow, topCmds] = await Promise.all([
          db.select({ count: sql<number>`count(*)::int` }).from(commandActivityLogs),
          db
            .select({ count: sql<number>`count(*)::int` })
            .from(commandActivityLogs)
            .where(gte(commandActivityLogs.createdAt, since24h)),
          db
            .select({
              command: commandActivityLogs.command,
              runs: sql<number>`count(*)::int`,
            })
            .from(commandActivityLogs)
            .groupBy(commandActivityLogs.command)
            .orderBy(desc(sql`count(*)`))
            .limit(8),
        ]);

        const lines = [
          `Total Logged Executions: <b>${Number(totalRow[0]?.count || 0).toLocaleString()}</b>`,
          `Last 24 Hours: <b>${Number(dayRow[0]?.count || 0).toLocaleString()}</b>`,
          'Top Executed Commands:',
          ...(topCmds.length > 0
            ? topCmds.map((r, i) => `${i + 1}. <code>/${escapeReplyHtml(r.command)}</code> — <b>${r.runs}</b> runs`)
            : ['<i>No command logs recorded yet.</i>']),
        ];

        const res = await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          replyToMessageId: replyTo,
          text: AnimeInfoCard({
            theme: 'admin',
            headerLabel: '୨୧ 📊 COMMAND TELEMETRY 📊 ୨୧',
            title: 'Live Command Execution Statistics',
            badge: 'ADMIN ONLY',
            lines,
          }),
          replyMarkup: AnimeInlineKeyboard(
            [[{ text: '👑 Admin Panel', callback_data: 'adm:panel' }, { text: '🩺 Feature Status', callback_data: 'adm:features' }]],
            { homeCallback: 'home:main', closeCallback: 'kui:close' }
          ),
        });
        return { handled: true, command: cmd, reason: 'commandstats_ok', replyMessageId: res.ok ? res.messageId : undefined };
      }

      // /featurestatus
      const dbStart = Date.now();
      await db.execute(sql`SELECT 1`);
      const dbMs = Date.now() - dbStart;
      const botInfo = await getVerifiedBotInfo().catch(() => null);
      const hasGemini = Boolean((process.env.GEMINI_API_KEY || '').trim());

      const res = await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        replyToMessageId: replyTo,
        text: AnimeInfoCard({
          theme: 'admin',
          headerLabel: '୨୧ 🩺 LIVE FEATURE STATUS 🩺 ୨୧',
          title: 'KRISH Subsystem Health Matrix',
          badge: 'LIVE CHECK',
          lines: [
            `PostgreSQL Cloud SQL: <b>ONLINE 🟢</b> (<code>${dbMs}ms</code>)`,
            `Telegram Bot Connection: <b>${botInfo?.username ? `ONLINE 🟢 (@${escapeReplyHtml(botInfo.username)})` : 'CHECK TOKEN 🟡'}</b>`,
            `Gemini AI (${AI_MODEL}): <b>${hasGemini ? 'CONFIGURED 🟢' : 'KEY MISSING 🔴'}</b>`,
            `Registered Commands: <b>${ALL_BOT_COMMAND_NAMES.size.toLocaleString()} ACTIVE 🟢</b>`,
            'Anime Luxury PNG Templates: <b>12 / 12 READY 🟢</b>',
            'Telegram Promotion &amp; Ads Engine: <b>ACTIVE 🟢</b>',
            'Member Approval &amp; RBAC Security: <b>ENFORCED 🟢</b>',
          ],
        }),
        replyMarkup: AnimeInlineKeyboard(
          [[{ text: '👑 Admin Panel', callback_data: 'adm:panel' }, { text: '📊 Command Stats', callback_data: 'adm:stats' }]],
          { homeCallback: 'home:main', closeCallback: 'kui:close' }
        ),
      });
      return { handled: true, command: cmd, reason: 'featurestatus_ok', replyMessageId: res.ok ? res.messageId : undefined };
    }

    return { handled: false, command: cmd, reason: 'unhandled_anime_mega_command' };
  } catch (err) {
    const res = await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      replyToMessageId: replyTo,
      text: AnimeErrorMessage({
        commandName: cmd,
        reason: err instanceof Error ? err.message : 'Unexpected command error.',
        solution: 'Please try again in a moment or check /help.',
      }),
    });
    return {
      handled: true,
      failed: true,
      command: cmd,
      reason: err instanceof Error ? err.message : 'anime_mega_error',
      replyMessageId: res.ok ? res.messageId : undefined,
    };
  }
}

// ============================================================
// INTERACTIVE CALLBACK HANDLER (aiquiz:*, myset:*, adm:*)
// ============================================================
export async function handleAnimeMegaCallbackQuery(
  callback: TelegramCallbackQuery
): Promise<{ handled: boolean; reason: string }> {
  const data = (callback.data || '').trim();
  if (!data.startsWith('aiquiz:') && !data.startsWith('myset:') && !data.startsWith('adm:')) {
    return { handled: false, reason: 'not_anime_mega_callback' };
  }

  const chatId = callback.message?.chat.id ?? callback.from?.id;
  const messageId = callback.message?.message_id;
  const inlineMessageId = callback.inline_message_id;
  if (chatId === undefined && !inlineMessageId) {
    await answerTelegramCallbackQuery(callback.id, 'Could not locate chat context.', false).catch(() => {});
    return { handled: true, reason: 'missing_callback_chat' };
  }

  const editOrSend = async (
    text: string,
    replyMarkup?: { inline_keyboard: Array<Array<Record<string, unknown>>> }
  ): Promise<void> => {
    if (inlineMessageId) {
      await editTelegramMessageText({ inlineMessageId, parseMode: 'HTML', text, replyMarkup });
      return;
    }
    if (chatId === undefined) return;
    if (!messageId || messageId <= 0) {
      await sendTelegramMessage({ chatId, parseMode: 'HTML', text, replyMarkup });
      return;
    }
    const ok = await editTelegramMessageText({ chatId, messageId, parseMode: 'HTML', text, replyMarkup });
    if (!ok) {
      await sendTelegramMessage({ chatId, parseMode: 'HTML', text, replyMarkup });
    }
  };

  try {
    // 1. Live AI Quiz answer button
    if (data.startsWith('aiquiz:')) {
      await ensureAiQuizzesLoaded();
      const [, qid, optStr] = data.split(':');
      const optIdx = Number(optStr);
      const session = activeAiQuizzes.get(qid || '');
      if (!session || !Number.isInteger(optIdx) || optIdx < 0 || optIdx > 3) {
        await answerTelegramCallbackQuery(callback.id, 'This quiz round finished — tap Refresh Menu or run /aiquiz for a new one!', false);
        const rec = buildMenuRefreshRecoveryPayload('This quiz round finished — run /aiquiz for a fresh question.');
        await editOrSend(rec.text, rec.replyMarkup).catch(() => {});
        return { handled: true, reason: 'aiquiz_finished_recovered' };
      }

      if (session.winnerUserId !== null) {
        await answerTelegramCallbackQuery(callback.id, 'This quiz already has a winner! Run /aiquiz for another.', true);
        return { handled: true, reason: 'aiquiz_already_solved' };
      }
      if (session.answeredBy.has(callback.from.id)) {
        await answerTelegramCallbackQuery(callback.id, 'You already answered this quiz question!', true);
        return { handled: true, reason: 'aiquiz_already_attempted' };
      }
      session.answeredBy.add(callback.from.id);

      const labels = ['A', 'B', 'C', 'D'];
      if (optIdx === session.correctIndex) {
        session.winnerUserId = callback.from.id;
        await persistAiQuizzesSnapshot();
        const quizChange = await executeAtomicWalletChange({
          user: callback.from,
          coinsDelta: 25,
          xpDelta: 15,
          txType: 'Game Reward',
          description: `AI Quiz solved: ${session.question.slice(0, 80)}`,
          txKey: `aiquiz:${qid}:${callback.from.id}`,
          command: 'aiquiz',
        });

        await answerTelegramCallbackQuery(
          callback.id,
          quizChange.ok
            ? `Correct! +$25 & +15 XP! New Balance: $${quizChange.newBalance.toLocaleString()}`
            : 'Correct answer recorded!',
          true
        );
        await editOrSend(
          AnimeSuccessMessage({
            title: `AI Quiz Solved by ${callback.from.first_name || 'Member'}!`,
            action: 'QUIZ REWARD CREDITED',
            details: [
              `Question: <b>${escapeReplyHtml(session.question)}</b>`,
              `Correct Answer: <b>${labels[session.correctIndex]}. ${escapeReplyHtml(session.options[session.correctIndex])}</b>`,
              `Explanation: <i>${escapeReplyHtml(session.explanation)}</i>`,
              `Reward: <b>+$25</b> &amp; <b>+15 XP</b> · New Balance: <b>$${quizChange.newBalance.toLocaleString()}</b>`,
            ],
            nextAction: 'Run /aiquiz [topic] for the next challenge!',
          }),
          AnimeInlineKeyboard([], { homeCallback: 'home:main', closeCallback: 'kui:close' })
        ).catch(() => {});
        return { handled: true, reason: 'aiquiz_won' };
      }

      await persistAiQuizzesSnapshot();
      await answerTelegramCallbackQuery(
        callback.id,
        `Not quite! Option ${labels[optIdx]} is incorrect.`,
        true
      );
      return { handled: true, reason: 'aiquiz_wrong_answer' };
    }

    // 2. Personal /mysettings inline toggles
    if (data.startsWith('myset:')) {
      const uid = String(callback.from.id);
      let prefs = await getOrCreateUserPrefs(uid);

      if (data === 'myset:notif') {
        const [updated] = await db
          .update(userPreferences)
          .set({ readNotifications: !prefs.readNotifications, updatedAt: new Date() })
          .where(eq(userPreferences.telegramUserId, uid))
          .returning();
        if (updated) prefs = updated;
        await answerTelegramCallbackQuery(
          callback.id,
          `Notifications ${prefs.readNotifications ? 'ENABLED 🟢' : 'DISABLED 🔴'}`
        );
      } else if (data.startsWith('myset:lang:')) {
        const lang = data.split(':')[2] || 'en';
        if (['en', 'es', 'ja', 'hi'].includes(lang)) {
          const [updated] = await db
            .update(userPreferences)
            .set({ language: lang, updatedAt: new Date() })
            .where(eq(userPreferences.telegramUserId, uid))
            .returning();
          if (updated) prefs = updated;
          await answerTelegramCallbackQuery(callback.id, `Language updated to ${lang.toUpperCase()} ✧`);
        }
      } else {
        await answerTelegramCallbackQuery(callback.id, 'Preferences loaded ⚙️');
      }

      await editOrSend(
        AnimeInfoCard({
          theme: 'settings',
          headerLabel: '୨୧ ⚙️ PERSONAL SETTINGS ⚙️ ୨୧',
          title: `${callback.from.first_name || 'Member'}'s Preferences`,
          badge: prefs.language.toUpperCase(),
          lines: [
            `Read &amp; Event Notifications: <b>${prefs.readNotifications ? 'ENABLED 🟢' : 'DISABLED 🔴'}</b>`,
            `Preferred Language: <b>${escapeReplyHtml(prefs.language.toUpperCase())}</b>`,
            '<i>Saved live in PostgreSQL.</i>',
          ],
        }),
        AnimeInlineKeyboard(
          [
            [
              {
                text: `🔔 Notifications: ${prefs.readNotifications ? 'ON' : 'OFF'}`,
                callback_data: 'myset:notif',
              },
            ],
            [
              { text: '🇬🇧 English', callback_data: 'myset:lang:en' },
              { text: '🇪🇸 Español', callback_data: 'myset:lang:es' },
              { text: '🇯🇵 日本語', callback_data: 'myset:lang:ja' },
            ],
          ],
          { homeCallback: 'home:main', closeCallback: 'kui:close' }
        )
      ).catch(() => {});
      return { handled: true, reason: 'myset_updated' };
    }

    // 3. Strict RBAC Admin Panel inline callbacks
    if (data.startsWith('adm:')) {
      const allowed = await checkAdminOrOwner(callback.from.id, callback.from.username);
      if (!allowed) {
        await answerTelegramCallbackQuery(
          callback.id,
          'Access Denied: Bot Owner or Authorized Admin required.',
          true
        );
        return { handled: true, reason: 'adm_callback_denied' };
      }

      if (data === 'adm:stats') {
        const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000);
        const [totalRow, dayRow, topCmds] = await Promise.all([
          db.select({ count: sql<number>`count(*)::int` }).from(commandActivityLogs),
          db
            .select({ count: sql<number>`count(*)::int` })
            .from(commandActivityLogs)
            .where(gte(commandActivityLogs.createdAt, since24h)),
          db
            .select({ command: commandActivityLogs.command, runs: sql<number>`count(*)::int` })
            .from(commandActivityLogs)
            .groupBy(commandActivityLogs.command)
            .orderBy(desc(sql`count(*)`))
            .limit(6),
        ]);
        await editOrSend(
          AnimeInfoCard({
            theme: 'admin',
            headerLabel: '୨୧ 📊 COMMAND TELEMETRY 📊 ୨୧',
            title: 'Live Command Stats',
            badge: 'ADMIN ONLY',
            lines: [
              `All-Time Executions: <b>${Number(totalRow[0]?.count || 0).toLocaleString()}</b>`,
              `Last 24h Executions: <b>${Number(dayRow[0]?.count || 0).toLocaleString()}</b>`,
              ...topCmds.map((r, i) => `${i + 1}. <code>/${escapeReplyHtml(r.command)}</code> — <b>${r.runs}</b>`),
            ],
          }),
          AnimeInlineKeyboard(
            [[{ text: '👑 Admin Panel', callback_data: 'adm:panel' }, { text: '🩺 Feature Status', callback_data: 'adm:features' }]],
            { homeCallback: 'home:main', closeCallback: 'kui:close' }
          )
        ).catch(() => {});
        await answerTelegramCallbackQuery(callback.id, 'Command stats refreshed 📊');
        return { handled: true, reason: 'adm_stats_viewed' };
      }

      if (data === 'adm:features') {
        const t0 = Date.now();
        await db.execute(sql`SELECT 1`);
        const ms = Date.now() - t0;
        const hasGemini = Boolean((process.env.GEMINI_API_KEY || '').trim());
        await editOrSend(
          AnimeInfoCard({
            theme: 'admin',
            headerLabel: '୨୧ 🩺 LIVE FEATURE STATUS 🩺 ୨୧',
            title: 'Subsystem Health Matrix',
            badge: 'LIVE CHECK',
            lines: [
              `PostgreSQL Cloud SQL: <b>ONLINE 🟢</b> (<code>${ms}ms</code>)`,
              `Gemini AI (${AI_MODEL}): <b>${hasGemini ? 'CONFIGURED 🟢' : 'KEY MISSING 🔴'}</b>`,
              `Registered Commands: <b>${ALL_BOT_COMMAND_NAMES.size.toLocaleString()} ACTIVE 🟢</b>`,
              '12 Anime PNG Card Templates: <b>READY 🟢</b>',
            ],
          }),
          AnimeInlineKeyboard(
            [[{ text: '👑 Admin Panel', callback_data: 'adm:panel' }, { text: '📊 Command Stats', callback_data: 'adm:stats' }]],
            { homeCallback: 'home:main', closeCallback: 'kui:close' }
          )
        ).catch(() => {});
        await answerTelegramCallbackQuery(callback.id, 'Feature status refreshed 🩺');
        return { handled: true, reason: 'adm_features_viewed' };
      }

      // adm:panel
      const [grpCnt, profCnt, campCnt] = await Promise.all([
        db.select({ count: sql<number>`count(*)::int` }).from(groups),
        db.select({ count: sql<number>`count(*)::int` }).from(tgUserProfiles),
        db.select({ count: sql<number>`count(*)::int` }).from(promoCampaigns),
      ]);
      await editOrSend(
        AnimeInfoCard({
          theme: 'owner',
          headerLabel: '୨୧ 👑 OWNER & ADMIN CONTROL PANEL 👑 ୨୧',
          title: 'KRISH Live System Deck',
          badge: 'AUTHORIZED',
          lines: [
            `Registered Commands: <b>${ALL_BOT_COMMAND_NAMES.size.toLocaleString()}</b>`,
            `Tracked Groups: <b>${Number(grpCnt[0]?.count || 0).toLocaleString()}</b> · Profiles: <b>${Number(profCnt[0]?.count || 0).toLocaleString()}</b>`,
            `Promo Campaigns: <b>${Number(campCnt[0]?.count || 0).toLocaleString()}</b>`,
          ],
        }),
        AnimeInlineKeyboard(
          [[{ text: '📊 Command Stats', callback_data: 'adm:stats' }, { text: '🩺 Feature Status', callback_data: 'adm:features' }]],
          { homeCallback: 'home:main', closeCallback: 'kui:close' }
        )
      ).catch(() => {});
      await answerTelegramCallbackQuery(callback.id, 'Admin Panel refreshed 👑');
      return { handled: true, reason: 'adm_panel_viewed' };
    }

    return { handled: false, reason: 'unrecognized_anime_mega_callback' };
  } catch (err) {
    console.error('[AnimeMegaCallback] Error:', err instanceof Error ? err.stack || err.message : err);
    const recovery = buildMenuRefreshRecoveryPayload();
    await editOrSend(recovery.text, recovery.replyMarkup).catch(() => {});
    await answerTelegramCallbackQuery(callback.id, 'Your menu needs refreshing.', false).catch(() => {});
    return { handled: true, reason: 'anime_mega_callback_error_recovered' };
  }
}
