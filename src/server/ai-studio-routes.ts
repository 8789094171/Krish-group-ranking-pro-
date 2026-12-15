import express from 'express';
import { GoogleGenAI } from '@google/genai';
import { z } from 'zod';
import {
  AI_FALLBACK_MODEL,
  AI_PRIMARY_MODEL,
  extractRealUsageTokens,
  recordAiUsageLog,
} from './ai-telemetry.ts';
import { createRateLimiter } from './platform-routes.ts';

const SYSTEM_INSTRUCTIONS: Record<'assistant' | 'coder' | 'moderator' | 'ranking', string> = {
  assistant:
    'You are NexusBot, a helpful, sharp, and concise AI assistant inside a Telegram-style interface. Respond in the same language the user uses (English, Hindi, or Hinglish).',
  coder:
    'You are an expert Python developer specializing in Telegram bots (Pyrogram, Telethon, PyTgCalls, yt-dlp, SQLite) and Android Termux/Pydroid 3 workflows. Always provide clean, single-file, copy-paste-ready code with exact Termux pip install commands.',
  moderator:
    'You are a strict yet polite Telegram Group Moderator Bot. Enforce group rules, handle moderation commands (/warn, /ban, /rules, /tagall), and respond in authentic Telegram bot formatting.',
  ranking:
    'You are Krish Group Ranking Pro, a Telegram group XP, level, and leaderboard bot. Celebrate user level-ups, keep replies energetic and concise, and respond in the same language as the user.',
};

const aiStudioChatSchema = z.object({
  mode: z.enum(['assistant', 'coder', 'moderator', 'ranking']).default('ranking'),
  prompt: z.string().trim().min(1).max(8000),
});

let cachedAiClient: GoogleGenAI | null = null;
let cachedKeyFingerprint = '';

function getServerGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  if (!cachedAiClient || cachedKeyFingerprint !== apiKey) {
    cachedAiClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
    cachedKeyFingerprint = apiKey;
  }
  return cachedAiClient;
}

export function registerAiStudioRoutes(app: express.Express) {
  const chatLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 30,
    keyPrefix: 'ai_studio_chat',
  });

  app.post('/api/ai-studio/chat', chatLimiter, async (req, res) => {
    const parsed = aiStudioChatSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid chat request.',
      });
      return;
    }

    const ai = getServerGeminiClient();
    if (!ai) {
      res.status(503).json({
        error: 'GEMINI_API_KEY is not configured in Settings > Secrets.',
      });
      return;
    }

    const modelsToTry = [AI_PRIMARY_MODEL, AI_FALLBACK_MODEL];
    let lastErrorMessage = 'Unable to generate response.';

    for (let i = 0; i < modelsToTry.length; i++) {
      const model = modelsToTry[i];
      const startedAt = Date.now();
      try {
        const response = await ai.models.generateContent({
          model,
          contents: parsed.data.prompt,
          config: {
            systemInstruction: SYSTEM_INSTRUCTIONS[parsed.data.mode],
          },
        });
        const tokens = extractRealUsageTokens((response as { usageMetadata?: unknown }).usageMetadata);
        void recordAiUsageLog({
          model,
          channel: 'ai_studio',
          feature: `studio_${parsed.data.mode}`,
          status: 'success',
          latencyMs: Date.now() - startedAt,
          ...tokens,
        });

        res.json({
          ok: true,
          model,
          text: response.text || 'No response generated.',
        });
        return;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to generate response.';
        lastErrorMessage = msg;
        const isQuota = msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED');
        void recordAiUsageLog({
          model,
          channel: 'ai_studio',
          feature: `studio_${parsed.data.mode}`,
          status: isQuota ? 'quota_exhausted' : 'failed',
          latencyMs: Date.now() - startedAt,
          errorCode: isQuota ? 'quota_exhausted' : 'ai_studio_error',
          errorMessage: msg,
        });
        const hasNext = i < modelsToTry.length - 1;
        if (hasNext) {
          continue;
        }
        console.error('[AI Bot Studio] Gemini request error:', err);
      }
    }

    res.status(502).json({
      error: lastErrorMessage,
    });
  });
}
