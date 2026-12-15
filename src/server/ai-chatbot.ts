import type { Express, Response } from 'express';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.ts';
import { aiChatMessages, aiChatSessions, systemSettings } from '../db/schema.ts';
import { writeAuditLog } from '../db/users.ts';
import { requireAdmin, requireAuth, type AuthRequest } from '../middleware/auth.ts';
import { getActiveBotContext } from './bot-context.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import { isAuthorizedTelegramAdmin } from './broadcast.ts';
import type { BroadcastCommandMessage } from './broadcast-commands.ts';
import { isMemberUnlimited } from './member-access-control.ts';
import { extractRealUsageTokens, recordAiUsageLog } from './ai-telemetry.ts';
import {
  getVerifiedBotInfo,
  isTelegramChatAdministrator,
  sendTelegramChatAction,
  sendTelegramMessage,
} from './telegram.ts';

export const AI_CHAT_COMMAND_NAMES = new Set([
  'ai',
  'ask',
  'clearai',
  'reset',
  'stop',
  'aichat',
  'setpersona',
]);

export const KRISH_WANNA_TALK_CARD = [
  '╭━━━ ✦•··········•✦ ━━━╮',
  '💬 𝑾𝒂𝒏𝒏𝒂 𝑻𝒂𝒍𝒌 𝒕𝒐 𝑴𝒆?',
  '',
  '✨ 𝑱𝒖𝒔𝒕 𝑻𝒚𝒑𝒆:',
  '『 Krish 』',
  '',
  '╰━━━ ✦•··········•✦ ━━━╯',
].join('\n');

const AI_CHAT_SETTING_KEY = 'ai_chatbot_config';
const TG_CHAT_CONTEXT_PREFIX = 'krish_tg_ctx:';
const GEMINI_TIMEOUT_MS = 25_000;
const DEFAULT_MODEL = 'gemini-4-hydrogen';
const FALLBACK_LITE_MODEL = 'gemini-3.1-flash-lite';
const FREE_TIER_MODEL_ORDER = [DEFAULT_MODEL, FALLBACK_LITE_MODEL] as const;

// Per-model cooldown cache when a model hits 429 RESOURCE_EXHAUSTED so we switch cleanly without repeated 429 failures
const modelQuotaCooldowns = new Map<string, number>();

function isQuotaExhaustedError(errMsg: string): boolean {
  return errMsg.includes('429') || errMsg.includes('RESOURCE_EXHAUSTED') || errMsg.includes('Quota exceeded');
}

function isDailyQuotaError(errMsg: string): boolean {
  return (
    errMsg.includes('GenerateRequestsPerDay') ||
    errMsg.includes('requests per day') ||
    errMsg.includes('free_tier_requests')
  );
}

function isModelAuthError(errMsg: string): boolean {
  return (
    errMsg.includes('403') ||
    errMsg.includes('PERMISSION_DENIED') ||
    errMsg.includes('API_KEY_INVALID')
  );
}

async function withGeminiTimeout<T>(promise: Promise<T>, timeoutMs = GEMINI_TIMEOUT_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`GEMINI_REQUEST_TIMEOUT_${timeoutMs}ms`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function callGeminiWithQuotaFallback(params: {
  ai: GoogleGenAI;
  contents: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }>;
  systemInstruction: string;
  channel: 'telegram' | 'web';
  actorUid?: string | null;
  telegramUserId?: string | number | null;
  telegramChatId?: string | number | null;
}): Promise<
  | { ok: true; reply: string; model: string }
  | { ok: false; status: number; error: string; userMessage: string }
> {
  const now = Date.now();
  const candidates = FREE_TIER_MODEL_ORDER.filter(
    (m) => (modelQuotaCooldowns.get(m) ?? 0) <= now
  );
  // If all models are inside cooldown, try the flash-lite model first as a fresh probe
  const modelsToTry = candidates.length > 0 ? candidates : [FALLBACK_LITE_MODEL, DEFAULT_MODEL];

  let lastErrMsg = '';
  let lastModelTried: string = modelsToTry[0] || DEFAULT_MODEL;
  let sawQuotaError = false;
  let sawTimeoutError = false;
  const overallStartedAt = Date.now();

  for (const modelName of modelsToTry) {
    lastModelTried = modelName;
    for (let attempt = 1; attempt <= 2; attempt++) {
      const attemptStartedAt = Date.now();
      try {
        const config: {
          systemInstruction: string;
          thinkingConfig?: { thinkingLevel: ThinkingLevel };
        } = {
          systemInstruction: params.systemInstruction,
        };
        if (modelName === DEFAULT_MODEL) {
          config.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
        }

        const response = await withGeminiTimeout(
          params.ai.models.generateContent({
            model: modelName,
            contents: params.contents,
            config,
          }),
          GEMINI_TIMEOUT_MS
        );

        const tokens = extractRealUsageTokens((response as { usageMetadata?: unknown }).usageMetadata);
        const text = (response.text ?? '').trim();
        if (!text) {
          void recordAiUsageLog({
            model: modelName,
            channel: params.channel,
            feature: 'ai_chat',
            status: 'failed',
            latencyMs: Date.now() - attemptStartedAt,
            ...tokens,
            actorUid: params.actorUid ?? null,
            telegramUserId: params.telegramUserId ?? null,
            telegramChatId: params.telegramChatId ?? null,
            errorCode: 'empty_model_response',
            errorMessage: 'Model returned an empty response payload.',
          });
          return {
            ok: false,
            status: 502,
            error: 'empty_model_response',
            userMessage:
              'AI se abhi khali jawab aaya hai. Kripya apna sawal thoda alag tarike se puchhein. / The AI model returned an empty response. Please try rephrasing your question.',
          };
        }

        void recordAiUsageLog({
          model: modelName,
          channel: params.channel,
          feature: 'ai_chat',
          status: 'success',
          latencyMs: Date.now() - attemptStartedAt,
          ...tokens,
          actorUid: params.actorUid ?? null,
          telegramUserId: params.telegramUserId ?? null,
          telegramChatId: params.telegramChatId ?? null,
        });
        return { ok: true, reply: text, model: modelName };
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        lastErrMsg = errMsg;

        if (errMsg.includes('GEMINI_REQUEST_TIMEOUT')) {
          sawTimeoutError = true;
          console.warn(`[KRISH AI Chat:${params.channel}] Request timed out on ${modelName} (attempt ${attempt}).`);
          if (attempt < 2) {
            await new Promise((r) => setTimeout(r, 500));
            continue;
          }
          break;
        }

        if (isModelAuthError(errMsg)) {
          console.warn(`[KRISH AI Chat:${params.channel}] API key rejected by Gemini.`);
          void recordAiUsageLog({
            model: modelName,
            channel: params.channel,
            feature: 'ai_chat',
            status: 'failed',
            latencyMs: Date.now() - attemptStartedAt,
            actorUid: params.actorUid ?? null,
            telegramUserId: params.telegramUserId ?? null,
            telegramChatId: params.telegramChatId ?? null,
            errorCode: 'api_key_invalid',
            errorMessage: errMsg,
          });
          return {
            ok: false,
            status: 502,
            error: 'api_key_invalid',
            userMessage:
              'Gemini API rejected the configured key. Please verify GEMINI_API_KEY in Settings > Secrets.',
          };
        }

        if (isQuotaExhaustedError(errMsg)) {
          sawQuotaError = true;
          const cooldownMs = isDailyQuotaError(errMsg) ? 10 * 60 * 1000 : 60 * 1000;
          modelQuotaCooldowns.set(modelName, Date.now() + cooldownMs);
          console.warn(
            `[KRISH AI Chat:${params.channel}] Quota reached on ${modelName}; switching to fallback model.`
          );
          break; // Immediately move to next fallback model without wasting retries
        }

        const isTransient =
          errMsg.includes('503') ||
          errMsg.includes('500') ||
          errMsg.includes('ECONNRESET') ||
          errMsg.includes('fetch failed');
        if (attempt < 2 && isTransient) {
          await new Promise((r) => setTimeout(r, 700 * attempt));
          continue;
        }
        break;
      }
    }
  }

  if (sawQuotaError || isQuotaExhaustedError(lastErrMsg)) {
    console.warn(`[KRISH AI Chat:${params.channel}] All free-tier Gemini models hit daily/rate quota.`);
    void recordAiUsageLog({
      model: lastModelTried,
      channel: params.channel,
      feature: 'ai_chat',
      status: 'quota_exhausted',
      latencyMs: Date.now() - overallStartedAt,
      actorUid: params.actorUid ?? null,
      telegramUserId: params.telegramUserId ?? null,
      telegramChatId: params.telegramChatId ?? null,
      errorCode: 'quota_exhausted',
      errorMessage: lastErrMsg,
    });
    return {
      ok: false,
      status: 429,
      error: 'quota_exhausted',
      userMessage:
        'Your Free Tier daily AI request quota has been reached. To continue with higher limits, select a billing-enabled Gemini API key in Settings > Secrets, or try again after the daily quota resets.',
    };
  }

  if (sawTimeoutError) {
    void recordAiUsageLog({
      model: lastModelTried,
      channel: params.channel,
      feature: 'ai_chat',
      status: 'timeout',
      latencyMs: Date.now() - overallStartedAt,
      actorUid: params.actorUid ?? null,
      telegramUserId: params.telegramUserId ?? null,
      telegramChatId: params.telegramChatId ?? null,
      errorCode: 'request_timeout',
      errorMessage: lastErrMsg,
    });
    return {
      ok: false,
      status: 504,
      error: 'request_timeout',
      userMessage:
        'AI jawab dene mein thoda zyada waqt lag gaya (timeout). Kripya dubara try karein. / The AI request timed out. Please try again in a moment.',
    };
  }

  console.error(`[KRISH AI Chat:${params.channel}] Gemini API error:`, lastErrMsg);
  void recordAiUsageLog({
    model: lastModelTried,
    channel: params.channel,
    feature: 'ai_chat',
    status: 'failed',
    latencyMs: Date.now() - overallStartedAt,
    actorUid: params.actorUid ?? null,
    telegramUserId: params.telegramUserId ?? null,
    telegramChatId: params.telegramChatId ?? null,
    errorCode: 'gemini_request_failed',
    errorMessage: lastErrMsg || 'gemini_request_failed',
  });
  return {
    ok: false,
    status: 502,
    error: lastErrMsg || 'gemini_request_failed',
    userMessage:
      "Maaf kijiye, abhi AI server se connect karne mein dikkat aa rahi hai. Kripya thodi der baad try karein. / Sorry, I'm having trouble connecting right now. Please try again shortly.",
  };
}

export interface AiChatbotConfig {
  enabled: boolean;
  replyInPrivate: boolean;
  replyInGroupsOnMentionOrReply: boolean;
  botPersonaName: string;
  systemPrompt: string;
}

export const DEFAULT_AI_CHATBOT_CONFIG: AiChatbotConfig = {
  enabled: true,
  replyInPrivate: true,
  replyInGroupsOnMentionOrReply: true,
  botPersonaName: 'Krish AI',
  systemPrompt:
    'You are Krish, a friendly, smart, and helpful AI assistant for KRISH GROUP RANKING PRO. Understand and respond naturally in both Hindi (Devanagari or Hinglish) and English, matching the language the user writes in. Use conversation context so multi-turn chats feel natural, keep answers clear and helpful for Telegram, and stay under 3500 characters.',
};

interface ChatHistoryTurn {
  role: 'user' | 'model';
  text: string;
}

interface TelegramAiChatState {
  active: boolean;
  stoppedExplicitly: boolean;
  turns: ChatHistoryTurn[];
  updatedAt: number;
}

const MAX_TURNS_PER_USER = 16; // 8 user/model pairs for rich multi-turn context
const CONVERSATION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours context retention
const GROUP_CHAT_MODE_TTL_MS = 30 * 60 * 1000; // 30 minutes active chat mode window in groups
const RATE_LIMIT_WINDOW_MS = 5 * 60 * 1000;
const RATE_LIMIT_MAX_REQUESTS = 20;
const MIN_GAP_MS = 2000;

const conversationMemory = new Map<string, TelegramAiChatState>();
const userRateWindows = new Map<string, number[]>();

let cachedConfig: { value: AiChatbotConfig; expiresAt: number } | null = null;

function buildConversationKey(botId: number | null, chatId: string | number, userId: string | number): string {
  return `${botId ?? 'main'}:${String(chatId)}:${String(userId)}`;
}

function buildDbContextKey(convKey: string): string {
  return `${TG_CHAT_CONTEXT_PREFIX}${convKey}`;
}

export function parseKrishWakeTrigger(rawText: string): {
  triggered: boolean;
  initialQuestion: string;
} {
  const cleaned = rawText
    .replace(/[『』「」"'\[\]()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned || cleaned.startsWith('/')) {
    return { triggered: false, initialQuestion: '' };
  }

  // Exact wake phrases: "Krish", "krish!", "hi krish", "hey krish", "hello krish", "कृष", "बक्का", "bakka"
  if (/^(?:(?:hi|hey|hello|hlo|yo|namaste)\s+)?(?:krish|कृष|बक्का|bakka)[!?.…]*$/i.test(cleaned)) {
    return { triggered: true, initialQuestion: '' };
  }

  // Wake phrase with an immediate question: "Krish <question>", "बक्का <question>", etc.
  const withQuestion = cleaned.match(
    /^(?:(?:hi|hey|hello|hlo)\s+)?(?:krish|कृष|बक्का|bakka)(?:[\s,:\-?!]+)(.+)$/i
  );
  if (withQuestion && withQuestion[1]?.trim()) {
    return { triggered: true, initialQuestion: withQuestion[1].trim() };
  }

  return { triggered: false, initialQuestion: '' };
}

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

async function getTelegramAiChatState(
  botId: number | null,
  chatId: string | number,
  userId: string | number
): Promise<TelegramAiChatState> {
  const convKey = buildConversationKey(botId, chatId, userId);
  const now = Date.now();
  const cached = conversationMemory.get(convKey);
  if (cached) {
    if (now - cached.updatedAt > CONVERSATION_TTL_MS) {
      const fresh: TelegramAiChatState = {
        active: false,
        stoppedExplicitly: false,
        turns: [],
        updatedAt: now,
      };
      conversationMemory.set(convKey, fresh);
      return fresh;
    }
    return cached;
  }

  // Hydrate from Cloud SQL system_settings so active chat mode & context survive Cloud Run restarts
  try {
    const rows = await db
      .select()
      .from(systemSettings)
      .where(eq(systemSettings.settingKey, buildDbContextKey(convKey)))
      .limit(1);

    const raw = (rows[0]?.settingValue ?? null) as Partial<TelegramAiChatState> | null;
    if (raw && typeof raw.updatedAt === 'number' && now - raw.updatedAt <= CONVERSATION_TTL_MS) {
      const hydrated: TelegramAiChatState = {
        active: Boolean(raw.active),
        stoppedExplicitly: Boolean(raw.stoppedExplicitly),
        turns: Array.isArray(raw.turns)
          ? raw.turns
              .filter(
                (t): t is ChatHistoryTurn =>
                  Boolean(t) &&
                  (t.role === 'user' || t.role === 'model') &&
                  typeof t.text === 'string'
              )
              .slice(-MAX_TURNS_PER_USER)
          : [],
        updatedAt: raw.updatedAt,
      };
      conversationMemory.set(convKey, hydrated);
      return hydrated;
    }
  } catch (err) {
    console.warn('[KRISH AI Chat] Unable to hydrate Telegram chat context from DB:', err);
  }

  const empty: TelegramAiChatState = {
    active: false,
    stoppedExplicitly: false,
    turns: [],
    updatedAt: 0,
  };
  conversationMemory.set(convKey, empty);
  return empty;
}

async function saveTelegramAiChatState(
  botId: number | null,
  chatId: string | number,
  userId: string | number,
  state: TelegramAiChatState
): Promise<void> {
  const convKey = buildConversationKey(botId, chatId, userId);
  const normalized: TelegramAiChatState = {
    active: state.active,
    stoppedExplicitly: state.stoppedExplicitly,
    turns: state.turns.slice(-MAX_TURNS_PER_USER),
    updatedAt: state.updatedAt || Date.now(),
  };
  conversationMemory.set(convKey, normalized);

  try {
    const dbKey = buildDbContextKey(convKey);
    await db
      .insert(systemSettings)
      .values({
        settingKey: dbKey,
        settingValue: normalized,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: systemSettings.settingKey,
        set: {
          settingValue: normalized,
          updatedAt: new Date(),
        },
      });
  } catch (err) {
    console.warn('[KRISH AI Chat] Unable to persist Telegram chat context to DB:', err);
  }
}

export async function isKrishChatModeActive(
  botId: number | null,
  chatId: string | number,
  userId: string | number,
  isGroupChat = false
): Promise<boolean> {
  const state = await getTelegramAiChatState(botId, chatId, userId);
  if (!state.active || state.stoppedExplicitly) return false;
  if (isGroupChat && Date.now() - state.updatedAt > GROUP_CHAT_MODE_TTL_MS) {
    return false;
  }
  return true;
}

export async function stopKrishChatMode(
  botId: number | null,
  chatId: string | number,
  userId: string | number
): Promise<{ wasActive: boolean }> {
  const existing = await getTelegramAiChatState(botId, chatId, userId);
  const wasActive = existing.active;
  await saveTelegramAiChatState(botId, chatId, userId, {
    active: false,
    stoppedExplicitly: true,
    turns: existing.turns,
    updatedAt: Date.now(),
  });
  return { wasActive };
}

export async function clearAiConversationHistory(
  botId: number | null,
  chatId: string | number,
  userId: string | number
): Promise<boolean> {
  const existing = await getTelegramAiChatState(botId, chatId, userId);
  const hadHistory = existing.turns.length > 0;
  await saveTelegramAiChatState(botId, chatId, userId, {
    active: existing.active,
    stoppedExplicitly: existing.stoppedExplicitly,
    turns: [],
    updatedAt: Date.now(),
  });
  return hadHistory;
}

function pruneConversationMemory(): void {
  const now = Date.now();
  for (const [key, bucket] of conversationMemory.entries()) {
    if (bucket.updatedAt > 0 && now - bucket.updatedAt > CONVERSATION_TTL_MS) {
      conversationMemory.delete(key);
    }
  }
  if (conversationMemory.size > 500) {
    const oldest = [...conversationMemory.entries()]
      .sort((a, b) => a[1].updatedAt - b[1].updatedAt)
      .slice(0, conversationMemory.size - 400);
    for (const [k] of oldest) {
      conversationMemory.delete(k);
    }
  }
}

function checkAiUserRateLimit(userKey: string): { allowed: boolean; waitSeconds?: number } {
  const now = Date.now();
  const prev = (userRateWindows.get(userKey) ?? []).filter((ts) => now - ts < RATE_LIMIT_WINDOW_MS);
  const last = prev[prev.length - 1];
  if (last && now - last < MIN_GAP_MS) {
    return { allowed: false, waitSeconds: Math.ceil((MIN_GAP_MS - (now - last)) / 1000) };
  }
  if (prev.length >= RATE_LIMIT_MAX_REQUESTS) {
    const oldest = prev[0];
    return {
      allowed: false,
      waitSeconds: Math.max(1, Math.ceil((RATE_LIMIT_WINDOW_MS - (now - oldest)) / 1000)),
    };
  }
  prev.push(now);
  userRateWindows.set(userKey, prev);
  return { allowed: true };
}

export async function getAiChatbotConfig(forceRefresh = false): Promise<AiChatbotConfig> {
  const now = Date.now();
  if (!forceRefresh && cachedConfig && cachedConfig.expiresAt > now) {
    return cachedConfig.value;
  }

  try {
    const rows = await db
      .select()
      .from(systemSettings)
      .where(eq(systemSettings.settingKey, AI_CHAT_SETTING_KEY))
      .limit(1);

    const raw = (rows[0]?.settingValue ?? {}) as Partial<AiChatbotConfig>;
    const merged: AiChatbotConfig = {
      enabled: typeof raw.enabled === 'boolean' ? raw.enabled : DEFAULT_AI_CHATBOT_CONFIG.enabled,
      replyInPrivate:
        typeof raw.replyInPrivate === 'boolean'
          ? raw.replyInPrivate
          : DEFAULT_AI_CHATBOT_CONFIG.replyInPrivate,
      replyInGroupsOnMentionOrReply:
        typeof raw.replyInGroupsOnMentionOrReply === 'boolean'
          ? raw.replyInGroupsOnMentionOrReply
          : DEFAULT_AI_CHATBOT_CONFIG.replyInGroupsOnMentionOrReply,
      botPersonaName:
        typeof raw.botPersonaName === 'string' && raw.botPersonaName.trim()
          ? raw.botPersonaName.trim().slice(0, 80)
          : DEFAULT_AI_CHATBOT_CONFIG.botPersonaName,
      systemPrompt:
        typeof raw.systemPrompt === 'string' && raw.systemPrompt.trim()
          ? raw.systemPrompt.trim().slice(0, 2000)
          : DEFAULT_AI_CHATBOT_CONFIG.systemPrompt,
    };

    cachedConfig = { value: merged, expiresAt: now + 15_000 };
    return merged;
  } catch (err) {
    console.warn('[AI Chatbot] Failed reading system_settings, using default config:', err);
    return DEFAULT_AI_CHATBOT_CONFIG;
  }
}

export async function updateAiChatbotConfig(params: {
  patch: Partial<AiChatbotConfig>;
  actorUid?: string | null;
  actorEmail?: string | null;
}): Promise<AiChatbotConfig> {
  const current = await getAiChatbotConfig(true);
  const next: AiChatbotConfig = {
    enabled: typeof params.patch.enabled === 'boolean' ? params.patch.enabled : current.enabled,
    replyInPrivate:
      typeof params.patch.replyInPrivate === 'boolean'
        ? params.patch.replyInPrivate
        : current.replyInPrivate,
    replyInGroupsOnMentionOrReply:
      typeof params.patch.replyInGroupsOnMentionOrReply === 'boolean'
        ? params.patch.replyInGroupsOnMentionOrReply
        : current.replyInGroupsOnMentionOrReply,
    botPersonaName:
      typeof params.patch.botPersonaName === 'string' && params.patch.botPersonaName.trim()
        ? params.patch.botPersonaName.trim().slice(0, 80)
        : current.botPersonaName,
    systemPrompt:
      typeof params.patch.systemPrompt === 'string' && params.patch.systemPrompt.trim()
        ? params.patch.systemPrompt.trim().slice(0, 2000)
        : current.systemPrompt,
  };

  await db
    .insert(systemSettings)
    .values({
      settingKey: AI_CHAT_SETTING_KEY,
      settingValue: next,
      updatedByUid: params.actorUid ?? null,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: systemSettings.settingKey,
      set: {
        settingValue: next,
        updatedByUid: params.actorUid ?? null,
        updatedAt: new Date(),
      },
    });

  cachedConfig = { value: next, expiresAt: Date.now() + 15_000 };

  await writeAuditLog({
    actorUid: params.actorUid ?? null,
    actorEmail: params.actorEmail ?? null,
    action: 'ai_chatbot_config_updated',
    targetType: 'system_settings',
    targetId: AI_CHAT_SETTING_KEY,
    status: 'success',
    details: {
      enabled: next.enabled,
      replyInPrivate: next.replyInPrivate,
      replyInGroupsOnMentionOrReply: next.replyInGroupsOnMentionOrReply,
      personaLength: next.systemPrompt.length,
    },
  });

  return next;
}

function buildBilingualSystemInstruction(basePrompt: string, senderName?: string): string {
  const nameNote = senderName ? ` The user's Telegram name is "${senderName.slice(0, 60)}".` : '';
  const bilingualRule =
    'Always understand and reply naturally in the user’s language (Hindi Devanagari, Hinglish, or English). Use prior conversation history for context, give genuine intelligent answers (never canned/fake replies), and keep Telegram responses concise and under 3500 characters.';
  const trimmedBase = basePrompt.trim();
  if (trimmedBase.toLowerCase().includes('hindi') && trimmedBase.toLowerCase().includes('english')) {
    return `${trimmedBase}${nameNote}`;
  }
  return `${trimmedBase}\n\n${bilingualRule}${nameNote}`;
}

export function formatAiBlockquoteResponse(rawReply: string): string {
  const cleanReply = (rawReply || '').trim();
  const lines = [
    '╭━━━━━━━━━━━━━━━━━━╮',
    '✨ <b>KRISH AI ASSISTANT</b>',
    '╰━━━━━━━━━━━━━━━━━━╯',
    '',
    `«${cleanReply}»`,
    '',
    '━━━━━━━━━━━━━━━━━━',
    '⚡ <i>Powered by KRISH AI</i>',
  ];
  return `<blockquote>${lines.join('\n')}</blockquote>`;
}

export async function generateAiChatReply(params: {
  userText: string;
  botId: number | null;
  chatId: string | number;
  userId: string | number;
  senderName?: string;
  systemPromptOverride?: string;
  activateChatMode?: boolean;
}): Promise<{ ok: true; reply: string } | { ok: false; error: string; userMessage: string }> {
  const cleanText = params.userText.trim().slice(0, 2000);
  if (!cleanText) {
    return {
      ok: false,
      error: 'empty_prompt',
      userMessage: 'Kripya koi sawal ya message bhejein. / Please send a message or question for me to reply to.',
    };
  }

  const ai = getGeminiClient();
  if (!ai) {
    return {
      ok: false,
      error: 'missing_gemini_api_key',
      userMessage:
        'AI chat is not configured on the server yet. An administrator needs to attach GEMINI_API_KEY in Settings > Secrets.',
    };
  }

  pruneConversationMemory();
  const config = await getAiChatbotConfig();
  const existingState = await getTelegramAiChatState(params.botId, params.chatId, params.userId);
  const historyTurns = [...existingState.turns];

  const contents = [
    ...historyTurns.map((t) => ({
      role: t.role,
      parts: [{ text: t.text }],
    })),
    {
      role: 'user' as const,
      parts: [{ text: cleanText }],
    },
  ];

  const systemInstruction = buildBilingualSystemInstruction(
    params.systemPromptOverride || config.systemPrompt,
    params.senderName
  );

  const result = await callGeminiWithQuotaFallback({
    ai,
    contents,
    systemInstruction,
    channel: 'telegram',
    telegramUserId: params.userId,
    telegramChatId: params.chatId,
  });

  if (!result.ok) {
    return {
      ok: false,
      error: result.error,
      userMessage: result.userMessage,
    };
  }

  const trimmedReply = result.reply.slice(0, 3900);
  const nextTurns: ChatHistoryTurn[] = [
    ...historyTurns,
    { role: 'user' as const, text: cleanText },
    { role: 'model' as const, text: trimmedReply },
  ].slice(-MAX_TURNS_PER_USER);

  await saveTelegramAiChatState(params.botId, params.chatId, params.userId, {
    active: params.activateChatMode ?? existingState.active,
    stoppedExplicitly: params.activateChatMode ? false : existingState.stoppedExplicitly,
    turns: nextTurns,
    updatedAt: Date.now(),
  });

  return { ok: true, reply: trimmedReply };
}

export function extractGroupMentionPrompt(params: {
  text: string;
  botUsername: string | null;
  botId: string | null;
  replyToFromId?: number | null;
  replyToFromUsername?: string | null;
}): { shouldReply: boolean; promptText: string } {
  const raw = params.text.trim();
  if (!raw || raw.startsWith('/')) {
    return { shouldReply: false, promptText: '' };
  }

  const lowerBotUsername = params.botUsername ? params.botUsername.toLowerCase() : null;
  const isReplyToBot =
    (params.botId && params.replyToFromId && String(params.replyToFromId) === String(params.botId)) ||
    (lowerBotUsername &&
      params.replyToFromUsername &&
      params.replyToFromUsername.toLowerCase() === lowerBotUsername);

  if (isReplyToBot) {
    return { shouldReply: true, promptText: raw };
  }

  if (lowerBotUsername) {
    const mentionRegex = new RegExp(`@${lowerBotUsername}\\b`, 'i');
    if (mentionRegex.test(raw)) {
      const stripped = raw.replace(mentionRegex, '').replace(/^[:,.\s-]+/, '').trim();
      return { shouldReply: true, promptText: stripped || 'Hello!' };
    }
  }

  return { shouldReply: false, promptText: '' };
}

export async function handleIncomingAiChatMessage(message: {
  message_id: number;
  text?: string;
  caption?: string;
  from?: { id: number; is_bot?: boolean; first_name?: string; username?: string };
  chat: { id: number; type: string; title?: string };
  reply_to_message?: {
    from?: { id: number; is_bot?: boolean; username?: string };
  };
}): Promise<{ handled: boolean; reason: string; replyMessageId?: number }> {
  if (!message.from || message.from.is_bot) {
    return { handled: false, reason: 'ai_chat_ignored_bot_or_anon' };
  }

  const rawText = (message.text || '').trim();
  if (!rawText || rawText.startsWith('/')) {
    return { handled: false, reason: 'ai_chat_non_text_or_command' };
  }

  const config = await getAiChatbotConfig();
  if (!config.enabled) {
    return { handled: false, reason: 'ai_chat_disabled' };
  }

  const isPrivate = message.chat.type === 'private';
  const isGroup = message.chat.type === 'group' || message.chat.type === 'supergroup';
  if (!isPrivate && !isGroup) {
    return { handled: false, reason: 'ai_chat_unsupported_chat_type' };
  }

  const activeCtx = getActiveBotContext();
  const botId = activeCtx?.isClone ? activeCtx.botId : null;
  const senderDisplay = escapeHtml(message.from.first_name || message.from.username || 'Friend');

  // 1. Check "Krish" Wake Trigger ("Krish", "『 Krish 』", "Krish <question>") in Private DM or Group
  const wake = parseKrishWakeTrigger(rawText);
  if (wake.triggered) {
    const existingState = await getTelegramAiChatState(botId, message.chat.id, message.from.id);
    await saveTelegramAiChatState(botId, message.chat.id, message.from.id, {
      active: true,
      stoppedExplicitly: false,
      turns: existingState.turns,
      updatedAt: Date.now(),
    });

    if (!wake.initialQuestion) {
      const activateText = [
        '✨ <b>Krish AI Chat Mode Activated!</b>',
        '',
        `Namaste ${senderDisplay}! Ab aap mujhse <b>Hindi</b> ya <b>English</b> mein koi bhi sawal puchh sakte hain — main aapki baat samajhkar real-time jawab dunga.`,
        '',
        '• Bas apna message bhejein (normal language mein)',
        '• <code>/reset</code> — Chat history clear karein',
        '• <code>/stop</code> — AI Chat Mode band karein',
      ].join('\n');
      const sent = await sendTelegramMessage({
        chatId: message.chat.id,
        replyToMessageId: message.message_id,
        parseMode: 'HTML',
        text: formatAiBlockquoteResponse(activateText),
      });
      return {
        handled: sent.ok,
        reason: 'krish_chat_mode_activated',
        replyMessageId: sent.ok ? sent.messageId : undefined,
      };
    }

    // Wake word included an immediate question -> send typing and answer with real Gemini AI
    const unlimitedWake = await isMemberUnlimited({ userId: message.from.id, chatId: message.chat.id });
    const rate = unlimitedWake ? { allowed: true } : checkAiUserRateLimit(`${botId ?? 'main'}:${message.from.id}`);
    if (!rate.allowed) {
      await sendTelegramMessage({
        chatId: message.chat.id,
        replyToMessageId: message.message_id,
        text: `Please wait ${rate.waitSeconds ?? 2}s before sending another AI message.`,
      });
      return { handled: true, reason: 'ai_chat_rate_limited' };
    }

    await sendTelegramChatAction({ chatId: message.chat.id, action: 'typing' });
    const aiResult = await generateAiChatReply({
      userText: wake.initialQuestion,
      botId,
      chatId: message.chat.id,
      userId: message.from.id,
      senderName: message.from.first_name || message.from.username,
      activateChatMode: true,
    });

    const sent = await sendTelegramMessage({
      chatId: message.chat.id,
      replyToMessageId: message.message_id,
      parseMode: 'HTML',
      text: aiResult.ok ? formatAiBlockquoteResponse(aiResult.reply) : `<blockquote>⚠️ ${escapeHtml(aiResult.userMessage)}</blockquote>`,
    });
    return {
      handled: sent.ok,
      reason: aiResult.ok ? 'krish_wake_replied' : `ai_chat_error:${aiResult.error}`,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  // 2. Check active Krish AI Chat Mode or standard DM / Group mention rules
  const chatState = await getTelegramAiChatState(botId, message.chat.id, message.from.id);
  const groupChatModeLive =
    isGroup &&
    chatState.active &&
    !chatState.stoppedExplicitly &&
    Date.now() - chatState.updatedAt <= GROUP_CHAT_MODE_TTL_MS;

  let promptText = rawText;

  if (isPrivate) {
    if (chatState.stoppedExplicitly && !chatState.active) {
      return { handled: false, reason: 'krish_chat_mode_stopped' };
    }
    if (!chatState.active && !config.replyInPrivate) {
      return { handled: false, reason: 'ai_chat_private_disabled' };
    }
  } else if (isGroup) {
    if (!groupChatModeLive) {
      if (!config.replyInGroupsOnMentionOrReply) {
        return { handled: false, reason: 'ai_chat_group_disabled' };
      }
      let botUsername = activeCtx?.username ?? null;
      let telegramBotId = activeCtx?.telegramBotId ?? null;
      if (!botUsername || !telegramBotId) {
        const me = await getVerifiedBotInfo();
        if (me) {
          botUsername = botUsername || me.username || null;
          telegramBotId = telegramBotId || String(me.id);
        }
      }
      const groupCheck = extractGroupMentionPrompt({
        text: rawText,
        botUsername,
        botId: telegramBotId,
        replyToFromId: message.reply_to_message?.from?.id ?? null,
        replyToFromUsername: message.reply_to_message?.from?.username ?? null,
      });
      if (!groupCheck.shouldReply) {
        return { handled: false, reason: 'ai_chat_group_not_addressed' };
      }
      promptText = groupCheck.promptText;
    }
  }

  const unlimitedChat = await isMemberUnlimited({ userId: message.from.id, chatId: message.chat.id });
  const rate = unlimitedChat ? { allowed: true } : checkAiUserRateLimit(`${botId ?? 'main'}:${message.from.id}`);
  if (!rate.allowed) {
    await sendTelegramMessage({
      chatId: message.chat.id,
      replyToMessageId: message.message_id,
      text: `Please wait ${rate.waitSeconds ?? 2}s before sending another AI message.`,
    });
    return { handled: true, reason: 'ai_chat_rate_limited' };
  }

  await sendTelegramChatAction({ chatId: message.chat.id, action: 'typing' });

  const aiResult = await generateAiChatReply({
    userText: promptText,
    botId,
    chatId: message.chat.id,
    userId: message.from.id,
    senderName: message.from.first_name || message.from.username,
    activateChatMode: chatState.active,
  });

  const sent = await sendTelegramMessage({
    chatId: message.chat.id,
    replyToMessageId: message.message_id,
    parseMode: 'HTML',
    text: aiResult.ok ? formatAiBlockquoteResponse(aiResult.reply) : `<blockquote>⚠️ ${escapeHtml(aiResult.userMessage)}</blockquote>`,
  });

  return {
    handled: sent.ok,
    reason: aiResult.ok ? 'ai_chat_replied' : `ai_chat_error:${aiResult.error}`,
    replyMessageId: sent.ok ? sent.messageId : undefined,
  };
}

export async function handleAiChatCommand(params: {
  updateId: number;
  command: string;
  args: string[];
  rawArgsText: string;
  message: BroadcastCommandMessage;
}): Promise<{
  handled: boolean;
  failed?: boolean;
  reason: string;
  command: string;
  replyMessageId?: number;
}> {
  const { command, args, rawArgsText, message } = params;
  const chatId = message.chat.id;
  const replyToMessageId = message.message_id;
  const userId = message.from?.id;
  const activeCtx = getActiveBotContext();
  const botId = activeCtx?.isClone ? activeCtx.botId : null;

  if (command === 'ai' || command === 'ask') {
    const promptFromReply =
      (message.reply_to_message?.text || message.reply_to_message?.caption || '').trim();
    const promptText = rawArgsText.trim() || promptFromReply;
    if (!promptText) {
      const sent = await sendTelegramMessage({
        chatId,
        replyToMessageId,
        parseMode: 'HTML',
        text: [
          KRISH_WANNA_TALK_CARD,
          '',
          '<b>Krish AI Commands (Hindi &amp; English):</b>',
          '• Type <code>Krish</code> — Start continuous AI Chat Mode',
          '• <code>/ai &lt;your question&gt;</code> — Ask any question directly',
          '• <code>/reset</code> or <code>/clearai</code> — Clear conversation history',
          '• <code>/stop</code> — Stop AI Chat Mode',
        ].join('\n'),
      });
      return {
        handled: sent.ok,
        failed: !sent.ok,
        reason: 'ai_command_usage',
        command,
        replyMessageId: sent.ok ? sent.messageId : undefined,
      };
    }

    const unlimitedCmd = await isMemberUnlimited({ userId, chatId });
    const rate = unlimitedCmd ? { allowed: true } : checkAiUserRateLimit(`${botId ?? 'main'}:${userId ?? chatId}`);
    if (!rate.allowed) {
      const sent = await sendTelegramMessage({
        chatId,
        replyToMessageId,
        text: `Please wait ${rate.waitSeconds ?? 2}s before sending another AI request.`,
      });
      return {
        handled: sent.ok,
        reason: 'ai_command_rate_limited',
        command,
        replyMessageId: sent.ok ? sent.messageId : undefined,
      };
    }

    await sendTelegramChatAction({ chatId, action: 'typing' });

    const aiRes = await generateAiChatReply({
      userText: promptText,
      botId,
      chatId,
      userId: userId ?? chatId,
      senderName: message.from?.first_name || message.from?.username,
    });

    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId,
      parseMode: 'HTML',
      text: aiRes.ok ? formatAiBlockquoteResponse(aiRes.reply) : `<blockquote>⚠️ ${escapeHtml(aiRes.userMessage)}</blockquote>`,
    });

    return {
      handled: sent.ok,
      failed: !sent.ok,
      reason: aiRes.ok ? 'ai_command_replied' : `ai_command_error:${aiRes.error}`,
      command,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  if (command === 'clearai' || command === 'reset') {
    const cleared = await clearAiConversationHistory(botId, chatId, userId ?? chatId);
    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId,
      parseMode: 'HTML',
      text: cleared
        ? '🧹 <b>AI Conversation History Cleared / पुरानी बातचीत साफ हो गई</b>\nAapki purani chat memory clear kar di gayi hai. Ab aap nayi baat shuru kar sakte hain!'
        : '✨ <b>AI Conversation Ready</b>\nAbhi koi purani chat history saved nahi thi. Baat shuru karne ke liye <code>Krish</code> likhein!',
    });
    return {
      handled: sent.ok,
      failed: !sent.ok,
      reason: 'ai_memory_cleared',
      command,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  if (command === 'stop') {
    const { wasActive } = await stopKrishChatMode(botId, chatId, userId ?? chatId);
    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId,
      parseMode: 'HTML',
      text: [
        wasActive
          ? '🛑 <b>Krish AI Chat Mode Stopped / चैट मोड बंद कर दिया गया</b>'
          : '🛑 <b>Krish AI Chat Mode is Off</b>',
        '',
        'Jab bhi dubara baat karni ho, bas likhein: <code>Krish</code>',
        '<i>Purani history clear karne ke liye <code>/reset</code> use karein.</i>',
      ].join('\n'),
    });
    return {
      handled: sent.ok,
      failed: !sent.ok,
      reason: 'krish_chat_mode_stopped',
      command,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  if (command === 'aichat') {
    const sub = (args[0] || 'status').toLowerCase();
    const config = await getAiChatbotConfig(true);

    if (sub === 'status' || sub === 'info') {
      const sent = await sendTelegramMessage({
        chatId,
        replyToMessageId,
        parseMode: 'HTML',
        text: [
          '🤖 <b>AI Chat Status</b>',
          `• Status: <b>${config.enabled ? 'ENABLED' : 'DISABLED'}</b>`,
          `• Private DM Auto-Reply: <b>${config.replyInPrivate ? 'ON' : 'OFF'}</b>`,
          `• Group Mention/Reply Mode: <b>${config.replyInGroupsOnMentionOrReply ? 'ON' : 'OFF'}</b>`,
          `• Persona: <b>${escapeHtml(config.botPersonaName)}</b>`,
          `• System Prompt: <code>${escapeHtml(config.systemPrompt.slice(0, 220))}${config.systemPrompt.length > 220 ? '…' : ''}</code>`,
          '',
          '<i>Commands: /ai &lt;question&gt; · /clearai · /aichat on|off · /setpersona &lt;prompt&gt;</i>',
        ].join('\n'),
      });
      return {
        handled: sent.ok,
        failed: !sent.ok,
        reason: 'aichat_status',
        command,
        replyMessageId: sent.ok ? sent.messageId : undefined,
      };
    }

    const platformAdminCheck = await isAuthorizedTelegramAdmin(userId, message.from?.username);
    const groupAdminCheck =
      message.chat.type !== 'private' && userId
        ? await isTelegramChatAdministrator(chatId, userId)
        : { isAdmin: false };
    const isCloneOwner =
      Boolean(activeCtx?.isClone) &&
      Boolean(activeCtx?.ownerTelegramId) &&
      String(activeCtx?.ownerTelegramId) === String(userId ?? '');

    if (!platformAdminCheck.authorized && !groupAdminCheck.isAdmin && !isCloneOwner) {
      const sent = await sendTelegramMessage({
        chatId,
        replyToMessageId,
        parseMode: 'HTML',
        text: '<b>Admin Permission Required</b>\nOnly bot administrators can toggle AI Chat settings.',
      });
      return {
        handled: sent.ok,
        reason: 'aichat_unauthorized',
        command,
        replyMessageId: sent.ok ? sent.messageId : undefined,
      };
    }

    if (sub === 'on' || sub === 'enable') {
      const updated = await updateAiChatbotConfig({ patch: { enabled: true } });
      const sent = await sendTelegramMessage({
        chatId,
        replyToMessageId,
        parseMode: 'HTML',
        text: `✅ <b>AI Chat Enabled</b>\nPrivate DM Auto-Reply: <b>${updated.replyInPrivate ? 'ON' : 'OFF'}</b> · Group Mention/Reply: <b>${updated.replyInGroupsOnMentionOrReply ? 'ON' : 'OFF'}</b>`,
      });
      return {
        handled: sent.ok,
        reason: 'aichat_enabled',
        command,
        replyMessageId: sent.ok ? sent.messageId : undefined,
      };
    }

    if (sub === 'off' || sub === 'disable') {
      await updateAiChatbotConfig({ patch: { enabled: false } });
      const sent = await sendTelegramMessage({
        chatId,
        replyToMessageId,
        parseMode: 'HTML',
        text: '🛑 <b>AI Chat Auto-Reply Disabled</b>\nExplicit <code>/ai</code> commands remain available when re-enabled with <code>/aichat on</code>.',
      });
      return {
        handled: sent.ok,
        reason: 'aichat_disabled',
        command,
        replyMessageId: sent.ok ? sent.messageId : undefined,
      };
    }

    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId,
      parseMode: 'HTML',
      text: '<b>Usage:</b> <code>/aichat status</code> · <code>/aichat on</code> · <code>/aichat off</code>',
    });
    return {
      handled: sent.ok,
      reason: 'aichat_usage',
      command,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  // /setpersona <custom system prompt>
  const platformAdminCheck = await isAuthorizedTelegramAdmin(userId, message.from?.username);
  const isCloneOwner =
    Boolean(activeCtx?.isClone) &&
    Boolean(activeCtx?.ownerTelegramId) &&
    String(activeCtx?.ownerTelegramId) === String(userId ?? '');

  if (!platformAdminCheck.authorized && !isCloneOwner) {
    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId,
      parseMode: 'HTML',
      text: '<b>Platform Admin Required</b>\nOnly authorized bot administrators can update the AI system prompt.',
    });
    return {
      handled: sent.ok,
      reason: 'setpersona_unauthorized',
      command,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  const newPrompt = rawArgsText.trim();
  if (!newPrompt) {
    const current = await getAiChatbotConfig(true);
    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId,
      parseMode: 'HTML',
      text: [
        '<b>Current AI System Prompt</b>',
        `<code>${escapeHtml(current.systemPrompt)}</code>`,
        '',
        '<b>Update:</b> <code>/setpersona You are a witty, concise AI assistant...</code>',
        '<b>Reset:</b> <code>/setpersona reset</code>',
      ].join('\n'),
    });
    return {
      handled: sent.ok,
      reason: 'setpersona_view',
      command,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  const promptToSave =
    newPrompt.toLowerCase() === 'reset'
      ? DEFAULT_AI_CHATBOT_CONFIG.systemPrompt
      : newPrompt.slice(0, 2000);

  const saved = await updateAiChatbotConfig({
    patch: { systemPrompt: promptToSave },
  });

  const sent = await sendTelegramMessage({
    chatId,
    replyToMessageId,
    parseMode: 'HTML',
    text: [
      '✅ <b>AI Persona System Prompt Updated</b>',
      `<code>${escapeHtml(saved.systemPrompt.slice(0, 500))}${saved.systemPrompt.length > 500 ? '…' : ''}</code>`,
    ].join('\n'),
  });
  return {
    handled: sent.ok,
    failed: !sent.ok,
    reason: 'setpersona_updated',
    command,
    replyMessageId: sent.ok ? sent.messageId : undefined,
  };
}

const createSessionSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
});

const sendWebMessageSchema = z.object({
  content: z.string().trim().min(1, 'Message cannot be empty.').max(4000),
});

const patchAiConfigSchema = z.object({
  enabled: z.boolean().optional(),
  replyInPrivate: z.boolean().optional(),
  replyInGroupsOnMentionOrReply: z.boolean().optional(),
  botPersonaName: z.string().trim().min(1).max(80).optional(),
  systemPrompt: z.string().trim().min(5).max(2000).optional(),
});

function buildAutoSessionTitle(firstPrompt: string): string {
  const cleaned = firstPrompt.replace(/\s+/g, ' ').trim();
  if (cleaned.length <= 52) return cleaned || 'New Conversation';
  return `${cleaned.slice(0, 49).trim()}...`;
}

async function generateWebSessionReply(params: {
  history: Array<{ role: 'user' | 'model'; content: string }>;
  userPrompt: string;
  systemPrompt: string;
  actorUid?: string | null;
}): Promise<{ ok: true; reply: string; model: string } | { ok: false; status: number; error: string }> {
  const ai = getGeminiClient();
  if (!ai) {
    return {
      ok: false,
      status: 503,
      error:
        'AI Chat requires GEMINI_API_KEY in Settings > Secrets on the server before generating responses.',
    };
  }

  const contents = [
    ...params.history.slice(-16).map((m) => ({
      role: m.role,
      parts: [{ text: m.content }],
    })),
    {
      role: 'user' as const,
      parts: [{ text: params.userPrompt }],
    },
  ];

  const result = await callGeminiWithQuotaFallback({
    ai,
    contents,
    systemInstruction: params.systemPrompt,
    channel: 'web',
    actorUid: params.actorUid ?? null,
  });

  if (!result.ok) {
    return {
      ok: false,
      status: result.status,
      error: result.userMessage,
    };
  }

  return { ok: true, reply: result.reply, model: result.model };
}

export function registerAiChatRoutes(app: Express): void {
  // Authenticated user status & metadata for KRISH AI Chat
  app.get('/api/ai-chat/status', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
      const config = await getAiChatbotConfig(false);
      const isAdmin = req.profile?.role === 'admin';
      res.json({
        ok: true,
        configured: Boolean(getGeminiClient()),
        model: DEFAULT_MODEL,
        isAdmin,
        personaName: config.botPersonaName,
        telegramSync: {
          enabled: config.enabled,
          replyInPrivate: config.replyInPrivate,
          replyInGroupsOnMentionOrReply: config.replyInGroupsOnMentionOrReply,
        },
        ...(isAdmin ? { config } : {}),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to load AI Chat status.',
      });
    }
  });

  // List authenticated user's persisted chat sessions
  app.get('/api/ai-chat/sessions', requireAuth, async (req: AuthRequest, res: Response) => {
    const uid = req.user?.uid;
    if (!uid) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }

    try {
      const sessions = await db
        .select({
          id: aiChatSessions.id,
          title: aiChatSessions.title,
          createdAt: aiChatSessions.createdAt,
          updatedAt: aiChatSessions.updatedAt,
          messageCount: sql<number>`(SELECT COUNT(*)::int FROM ai_chat_messages WHERE ai_chat_messages.session_id = ${aiChatSessions.id})`,
        })
        .from(aiChatSessions)
        .where(eq(aiChatSessions.userUid, uid))
        .orderBy(desc(aiChatSessions.updatedAt))
        .limit(50);

      res.json({ ok: true, sessions });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to load chat sessions.',
      });
    }
  });

  // Create a new persistent chat session for the authenticated user
  app.post('/api/ai-chat/sessions', requireAuth, async (req: AuthRequest, res: Response) => {
    const uid = req.user?.uid;
    if (!uid) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }

    const parsed = createSessionSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid session title.' });
      return;
    }

    try {
      const [created] = await db
        .insert(aiChatSessions)
        .values({
          userUid: uid,
          title: parsed.data.title || 'New Conversation',
        })
        .returning();

      res.status(201).json({
        ok: true,
        session: {
          ...created,
          messageCount: 0,
        },
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to create chat session.',
      });
    }
  });

  // Load persisted messages for a session (strictly enforces user ownership)
  app.get('/api/ai-chat/sessions/:id/messages', requireAuth, async (req: AuthRequest, res: Response) => {
    const uid = req.user?.uid;
    const sessionId = Number(req.params.id);
    if (!uid || !Number.isInteger(sessionId) || sessionId <= 0) {
      res.status(400).json({ error: 'Valid session ID required.' });
      return;
    }

    try {
      const [session] = await db
        .select()
        .from(aiChatSessions)
        .where(and(eq(aiChatSessions.id, sessionId), eq(aiChatSessions.userUid, uid)))
        .limit(1);

      if (!session) {
        res.status(404).json({ error: 'Chat session not found.' });
        return;
      }

      const messages = await db
        .select()
        .from(aiChatMessages)
        .where(eq(aiChatMessages.sessionId, sessionId))
        .orderBy(asc(aiChatMessages.createdAt), asc(aiChatMessages.id))
        .limit(200);

      res.json({ ok: true, session, messages });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to load chat messages.',
      });
    }
  });

  // Delete a chat session (strictly enforces user ownership)
  app.delete('/api/ai-chat/sessions/:id', requireAuth, async (req: AuthRequest, res: Response) => {
    const uid = req.user?.uid;
    const sessionId = Number(req.params.id);
    if (!uid || !Number.isInteger(sessionId) || sessionId <= 0) {
      res.status(400).json({ error: 'Valid session ID required.' });
      return;
    }

    try {
      const deleted = await db
        .delete(aiChatSessions)
        .where(and(eq(aiChatSessions.id, sessionId), eq(aiChatSessions.userUid, uid)))
        .returning({ id: aiChatSessions.id });

      if (deleted.length === 0) {
        res.status(404).json({ error: 'Chat session not found.' });
        return;
      }

      res.json({ ok: true, deletedId: sessionId });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to delete chat session.',
      });
    }
  });

  // Send a message in a session & receive a live Gemini reply
  app.post('/api/ai-chat/sessions/:id/messages', requireAuth, async (req: AuthRequest, res: Response) => {
    const uid = req.user?.uid;
    const sessionId = Number(req.params.id);
    if (!uid || !Number.isInteger(sessionId) || sessionId <= 0) {
      res.status(400).json({ error: 'Valid session ID required.' });
      return;
    }

    const parsed = sendWebMessageSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid message payload.',
      });
      return;
    }

    const rate = checkAiUserRateLimit(`web:${uid}`);
    if (!rate.allowed) {
      res.status(429).json({
        error: `Please wait ${rate.waitSeconds ?? 2}s before sending another message.`,
      });
      return;
    }

    try {
      const [session] = await db
        .select()
        .from(aiChatSessions)
        .where(and(eq(aiChatSessions.id, sessionId), eq(aiChatSessions.userUid, uid)))
        .limit(1);

      if (!session) {
        res.status(404).json({ error: 'Chat session not found.' });
        return;
      }

      const existingMessages = await db
        .select({
          role: aiChatMessages.role,
          content: aiChatMessages.content,
        })
        .from(aiChatMessages)
        .where(eq(aiChatMessages.sessionId, sessionId))
        .orderBy(asc(aiChatMessages.createdAt), asc(aiChatMessages.id))
        .limit(50);

      const history: Array<{ role: 'user' | 'model'; content: string }> = existingMessages
        .filter((m): m is { role: 'user' | 'model'; content: string } => m.role === 'user' || m.role === 'model');

      const config = await getAiChatbotConfig(false);
      const aiRes = await generateWebSessionReply({
        history,
        userPrompt: parsed.data.content,
        systemPrompt: config.systemPrompt,
        actorUid: uid,
      });

      if (!aiRes.ok) {
        res.status(aiRes.status).json({ error: aiRes.error });
        return;
      }

      const [savedUserMsg] = await db
        .insert(aiChatMessages)
        .values({
          sessionId,
          role: 'user',
          content: parsed.data.content,
          model: aiRes.model,
        })
        .returning();

      const [savedAssistantMsg] = await db
        .insert(aiChatMessages)
        .values({
          sessionId,
          role: 'model',
          content: aiRes.reply,
          model: aiRes.model,
        })
        .returning();

      const nextTitle =
        existingMessages.length === 0 && session.title === 'New Conversation'
          ? buildAutoSessionTitle(parsed.data.content)
          : session.title;

      const [updatedSession] = await db
        .update(aiChatSessions)
        .set({
          title: nextTitle,
          updatedAt: new Date(),
        })
        .where(eq(aiChatSessions.id, sessionId))
        .returning();

      res.json({
        ok: true,
        session: updatedSession,
        userMessage: savedUserMsg,
        assistantMessage: savedAssistantMsg,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to send message.',
      });
    }
  });

  app.get('/api/ai-chat/config', requireAuth, requireAdmin, async (_req: AuthRequest, res: Response) => {
    try {
      const config = await getAiChatbotConfig(true);
      res.json({
        ok: true,
        model: DEFAULT_MODEL,
        configured: Boolean(getGeminiClient()),
        config,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to load AI chatbot configuration.',
      });
    }
  });

  app.patch('/api/ai-chat/config', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
    const parsed = patchAiConfigSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid AI chatbot configuration payload.',
        details: parsed.error.flatten(),
      });
      return;
    }

    try {
      const updated = await updateAiChatbotConfig({
        patch: parsed.data,
        actorUid: req.user?.uid ?? null,
        actorEmail: req.user?.email ?? null,
      });
      res.json({ ok: true, config: updated });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to update AI chatbot configuration.',
      });
    }
  });
}
