import { GoogleGenAI } from '@google/genai';
import { createPool, db } from '../db/index.ts';
import { aiUsageLogs } from '../db/schema.ts';

export const AI_SYSTEM_NAME = 'KRISH AI Neural Engine';
export const AI_SYSTEM_VERSION = '4.2.0';
export const AI_PROVIDER_NAME = 'Google GenAI (@google/genai)';
export const AI_PRIMARY_MODEL = 'gemini-4-hydrogen';
export const AI_FALLBACK_MODEL = 'gemini-3.1-flash-lite';

const PROCESS_STARTED_AT_MS = Date.now();
let tableReadyPromise: Promise<void> | null = null;
let tableAvailable = true;

export interface AiProbeSnapshot {
  checkedAt: string;
  connected: boolean;
  status: 'connected' | 'unconfigured' | 'quota_exhausted' | 'api_key_invalid' | 'error';
  latencyMs: number | null;
  model: string | null;
  message: string;
}

let lastProbeSnapshot: AiProbeSnapshot | null = null;
let cachedProbeClient: GoogleGenAI | null = null;
let cachedProbeFingerprint = '';

export function isGeminiApiKeyConfigured(): boolean {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  return Boolean(apiKey && apiKey !== 'MY_GEMINI_API_KEY');
}

export function getAiProcessUptimeSeconds(): number {
  return Math.max(0, Math.floor((Date.now() - PROCESS_STARTED_AT_MS) / 1000));
}

export function getLastAiProbeSnapshot(): AiProbeSnapshot | null {
  return lastProbeSnapshot;
}

export async function ensureAiUsageTableReady(): Promise<boolean> {
  if (!tableReadyPromise) {
    tableReadyPromise = (async () => {
      try {
        const pool = createPool();
        try {
          await pool.query('SELECT 1 FROM ai_usage_logs LIMIT 1');
          tableAvailable = true;
          return;
        } catch {
          // Fall through only if table does not exist yet
        }
        await pool.query(`
          CREATE TABLE IF NOT EXISTS ai_usage_logs (
            id SERIAL PRIMARY KEY,
            provider TEXT NOT NULL DEFAULT 'google_genai',
            model TEXT NOT NULL,
            channel TEXT NOT NULL DEFAULT 'telegram',
            feature TEXT NOT NULL DEFAULT 'chat',
            status TEXT NOT NULL DEFAULT 'success',
            latency_ms INTEGER NOT NULL DEFAULT 0,
            prompt_tokens INTEGER,
            candidates_tokens INTEGER,
            total_tokens INTEGER,
            actor_uid TEXT,
            telegram_user_id TEXT,
            telegram_chat_id TEXT,
            error_code TEXT,
            error_message TEXT,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          );
          CREATE INDEX IF NOT EXISTS idx_ai_usage_logs_created ON ai_usage_logs (created_at);
          CREATE INDEX IF NOT EXISTS idx_ai_usage_logs_status_created ON ai_usage_logs (status, created_at);
          CREATE INDEX IF NOT EXISTS idx_ai_usage_logs_model_created ON ai_usage_logs (model, created_at);
          CREATE INDEX IF NOT EXISTS idx_ai_usage_logs_channel_created ON ai_usage_logs (channel, created_at);
        `);
        tableAvailable = true;
      } catch (err) {
        tableAvailable = false;
        console.warn('[AI Telemetry] Could not verify ai_usage_logs table:', err instanceof Error ? err.message : err);
      }
    })();
  }
  await tableReadyPromise;
  return tableAvailable;
}

export function extractRealUsageTokens(usageMetadata: unknown): {
  promptTokens: number | null;
  candidatesTokens: number | null;
  totalTokens: number | null;
} {
  if (!usageMetadata || typeof usageMetadata !== 'object') {
    return { promptTokens: null, candidatesTokens: null, totalTokens: null };
  }
  const meta = usageMetadata as Record<string, unknown>;
  const promptTokens =
    typeof meta.promptTokenCount === 'number' && Number.isFinite(meta.promptTokenCount) && meta.promptTokenCount >= 0
      ? Math.round(meta.promptTokenCount)
      : null;
  const candidatesTokens =
    typeof meta.candidatesTokenCount === 'number' && Number.isFinite(meta.candidatesTokenCount) && meta.candidatesTokenCount >= 0
      ? Math.round(meta.candidatesTokenCount)
      : null;
  const totalTokens =
    typeof meta.totalTokenCount === 'number' && Number.isFinite(meta.totalTokenCount) && meta.totalTokenCount >= 0
      ? Math.round(meta.totalTokenCount)
      : promptTokens !== null && candidatesTokens !== null
        ? promptTokens + candidatesTokens
        : null;
  return { promptTokens, candidatesTokens, totalTokens };
}

export async function recordAiUsageLog(params: {
  provider?: string;
  model: string;
  channel: string;
  feature?: string;
  status: 'success' | 'failed' | 'timeout' | 'quota_exhausted';
  latencyMs: number;
  promptTokens?: number | null;
  candidatesTokens?: number | null;
  totalTokens?: number | null;
  actorUid?: string | null;
  telegramUserId?: string | number | null;
  telegramChatId?: string | number | null;
  errorCode?: string | null;
  errorMessage?: string | null;
}): Promise<void> {
  try {
    const ready = await ensureAiUsageTableReady();
    if (!ready) return;

    await db.insert(aiUsageLogs).values({
      provider: params.provider || 'google_genai',
      model: params.model.slice(0, 120),
      channel: params.channel.slice(0, 64),
      feature: (params.feature || 'chat').slice(0, 64),
      status: params.status,
      latencyMs: Math.max(0, Math.round(params.latencyMs)),
      promptTokens: typeof params.promptTokens === 'number' ? params.promptTokens : null,
      candidatesTokens: typeof params.candidatesTokens === 'number' ? params.candidatesTokens : null,
      totalTokens: typeof params.totalTokens === 'number' ? params.totalTokens : null,
      actorUid: params.actorUid ? String(params.actorUid).slice(0, 128) : null,
      telegramUserId: params.telegramUserId ? String(params.telegramUserId).slice(0, 64) : null,
      telegramChatId: params.telegramChatId ? String(params.telegramChatId).slice(0, 64) : null,
      errorCode: params.errorCode ? String(params.errorCode).slice(0, 120) : null,
      errorMessage: params.errorMessage ? String(params.errorMessage).slice(0, 500) : null,
    });
  } catch (err) {
    console.warn('[AI Telemetry] Failed to persist AI usage log:', err instanceof Error ? err.message : err);
  }
}

export async function runLiveGeminiHealthProbe(actor?: {
  actorUid?: string | null;
  telegramUserId?: string | number | null;
  telegramChatId?: string | number | null;
}): Promise<AiProbeSnapshot> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    const snap: AiProbeSnapshot = {
      checkedAt: new Date().toISOString(),
      connected: false,
      status: 'unconfigured',
      latencyMs: null,
      model: null,
      message: 'GEMINI_API_KEY is not configured in environment secrets.',
    };
    lastProbeSnapshot = snap;
    return snap;
  }

  if (!cachedProbeClient || cachedProbeFingerprint !== apiKey) {
    cachedProbeClient = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
    cachedProbeFingerprint = apiKey;
  }

  const startedAt = Date.now();
  try {
    const response = await Promise.race([
      cachedProbeClient.models.generateContent({
        model: AI_FALLBACK_MODEL,
        contents: 'Reply with OK.',
      }),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('GEMINI_HEALTH_PROBE_TIMEOUT_12000ms')), 12_000)
      ),
    ]);

    const latencyMs = Date.now() - startedAt;
    const tokens = extractRealUsageTokens((response as { usageMetadata?: unknown }).usageMetadata);
    const hasReply = Boolean((response.text || '').trim());

    await recordAiUsageLog({
      model: AI_FALLBACK_MODEL,
      channel: 'health_probe',
      feature: 'connectivity_probe',
      status: hasReply ? 'success' : 'failed',
      latencyMs,
      ...tokens,
      actorUid: actor?.actorUid ?? null,
      telegramUserId: actor?.telegramUserId ?? null,
      telegramChatId: actor?.telegramChatId ?? null,
      errorCode: hasReply ? null : 'empty_probe_response',
      errorMessage: hasReply ? null : 'Model returned empty text during connectivity probe.',
    });

    const snap: AiProbeSnapshot = {
      checkedAt: new Date().toISOString(),
      connected: hasReply,
      status: hasReply ? 'connected' : 'error',
      latencyMs,
      model: AI_FALLBACK_MODEL,
      message: hasReply
        ? `Live Gemini API connectivity verified (${latencyMs}ms).`
        : 'Gemini responded with an empty payload.',
    };
    lastProbeSnapshot = snap;
    return snap;
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    const msg = err instanceof Error ? err.message : String(err);
    const isQuota = msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED') || msg.includes('Quota');
    const isAuth = msg.includes('403') || msg.includes('API_KEY_INVALID') || msg.includes('PERMISSION_DENIED');
    const isTimeout = msg.includes('TIMEOUT');

    await recordAiUsageLog({
      model: AI_FALLBACK_MODEL,
      channel: 'health_probe',
      feature: 'connectivity_probe',
      status: isQuota ? 'quota_exhausted' : isTimeout ? 'timeout' : 'failed',
      latencyMs,
      actorUid: actor?.actorUid ?? null,
      telegramUserId: actor?.telegramUserId ?? null,
      telegramChatId: actor?.telegramChatId ?? null,
      errorCode: isQuota ? 'quota_exhausted' : isAuth ? 'api_key_invalid' : isTimeout ? 'request_timeout' : 'probe_failed',
      errorMessage: msg,
    });

    const snap: AiProbeSnapshot = {
      checkedAt: new Date().toISOString(),
      connected: false,
      status: isQuota ? 'quota_exhausted' : isAuth ? 'api_key_invalid' : 'error',
      latencyMs,
      model: AI_FALLBACK_MODEL,
      message: msg.slice(0, 220),
    };
    lastProbeSnapshot = snap;
    return snap;
  }
}

export async function generateContentWithFallback(params: {
  ai: GoogleGenAI;
  contents: unknown;
  config?: Record<string, unknown>;
  channel: string;
  feature: string;
  actorUid?: string | null;
  telegramUserId?: string | number | null;
  telegramChatId?: string | number | null;
}): Promise<{ response: Awaited<ReturnType<GoogleGenAI['models']['generateContent']>>; model: string }> {
  const modelsToTry = [AI_PRIMARY_MODEL, AI_FALLBACK_MODEL];
  let lastError: unknown;

  for (let i = 0; i < modelsToTry.length; i++) {
    const model = modelsToTry[i];
    const startedAt = Date.now();
    try {
      const response = await params.ai.models.generateContent({
        model,
        contents: params.contents as Parameters<GoogleGenAI['models']['generateContent']>[0]['contents'],
        ...(params.config
          ? { config: params.config as Parameters<GoogleGenAI['models']['generateContent']>[0]['config'] }
          : {}),
      });
      const tokens = extractRealUsageTokens((response as { usageMetadata?: unknown }).usageMetadata);
      void recordAiUsageLog({
        model,
        channel: params.channel,
        feature: params.feature,
        status: 'success',
        latencyMs: Date.now() - startedAt,
        ...tokens,
        actorUid: params.actorUid ?? null,
        telegramUserId: params.telegramUserId ?? null,
        telegramChatId: params.telegramChatId ?? null,
      });
      return { response, model };
    } catch (err) {
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err);
      const isQuota = msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED') || msg.includes('Quota');
      const isTimeout = msg.includes('TIMEOUT');
      void recordAiUsageLog({
        model,
        channel: params.channel,
        feature: params.feature,
        status: isQuota ? 'quota_exhausted' : isTimeout ? 'timeout' : 'failed',
        latencyMs: Date.now() - startedAt,
        actorUid: params.actorUid ?? null,
        telegramUserId: params.telegramUserId ?? null,
        telegramChatId: params.telegramChatId ?? null,
        errorCode: isQuota ? 'quota_exhausted' : isTimeout ? 'request_timeout' : 'ai_request_error',
        errorMessage: msg,
      });
      if (i < modelsToTry.length - 1) {
        continue;
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Gemini API request failed.');
}

