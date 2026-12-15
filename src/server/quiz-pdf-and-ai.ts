/**
 * KRISH GROUP RANKING PRO — Quiz PDF, HTML, Document & Multi-Provider AI Engine
 * Real pure-Node PDF 1.4 generator (with sharp RGB logo embedding, watermarks,
 * highlight banners, answer-key & result tables), HTML reports, PDF text extractor,
 * AES-256-GCM API key vault, and live Gemini / Groq quiz generation & translation.
 */

import crypto from 'crypto';
import zlib from 'zlib';
import { GoogleGenAI } from '@google/genai';
import { eq } from 'drizzle-orm';
import sharp from 'sharp';
import { db } from '../db/index.ts';
import { systemSettings } from '../db/schema.ts';
import { escapeHtml } from './bot-leaderboard.ts';

export type QuizProvider = 'gemini' | 'groq';
export type PdfHighlightColor = 'blue' | 'gold' | 'rose' | 'emerald' | 'purple';

export interface QuizQuestion {
  question: string;
  options: string[];
  correctIndex: number;
  explanation?: string;
  topicTag?: string;
}

export interface QuizRecord {
  id: string;
  title: string;
  description: string;
  category: string;
  language: 'en' | 'hi' | 'bilingual';
  timerSeconds: number;
  negativeMark: number;
  isPublic: boolean;
  isPaid: boolean;
  priceCoins: number;
  priceStars: number;
  allowedGroupIds: string[];
  promoText?: string;
  creatorTelegramId: string;
  creatorName: string;
  questions: QuizQuestion[];
  totalAttempts: number;
  createdAt: string;
  updatedAt: string;
}

export interface QuizBrandingConfig {
  userId: string;
  instituteName?: string;
  logoFileId?: string;
  watermarkText?: string;
  defaultColor?: PdfHighlightColor;
  updatedAt: string;
}

export interface QuizAttemptParticipant {
  userId: string;
  name: string;
  username?: string;
  correct: number;
  wrong: number;
  skipped: number;
  score: number;
  answeredIndices: Record<number, number>;
  wrongQuestionIndices: number[];
  lastAnsweredAt: string;
}

export interface QuizAttemptRecord {
  attemptId: string;
  quizId: string;
  quizTitle: string;
  chatId: string;
  chatTitle: string;
  startedByTelegramId: string;
  startedAt: string;
  endedAt: string;
  timerSeconds: number;
  negativeMark: number;
  totalQuestions: number;
  participants: QuizAttemptParticipant[];
}

interface EncryptedProviderKeyRecord {
  provider: QuizProvider;
  iv: string;
  tag: string;
  cipherText: string;
  masked: string;
  updatedAt: string;
}

const KEY_VAULT_PREFIX = 'krish_quiz_keys:';
const GEMINI_QUIZ_MODEL = 'gemini-4-hydrogen';
const GROQ_QUIZ_MODEL = 'llama-3.3-70b-versatile';

function getKeyVaultSecretKey(): Buffer {
  const raw =
    process.env.SESSION_SECRET?.trim() ||
    process.env.BOT_SESSION_SECRET?.trim() ||
    process.env.TELEGRAM_BOT_TOKEN?.trim() ||
    'krish-group-ranking-pro-quiz-vault-v1';
  return crypto.createHash('sha256').update(raw).digest();
}

export function maskApiKey(rawKey: string): string {
  const clean = rawKey.trim();
  if (clean.length <= 8) {
    return `${clean.slice(0, 2)}••••${clean.slice(-2)}`;
  }
  return `${clean.slice(0, 4)}••••••${clean.slice(-4)}`;
}

function encryptApiKey(rawKey: string): { iv: string; tag: string; cipherText: string } {
  const key = getKeyVaultSecretKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(rawKey.trim(), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    iv: iv.toString('hex'),
    tag: tag.toString('hex'),
    cipherText: encrypted.toString('hex'),
  };
}

function decryptApiKey(record: EncryptedProviderKeyRecord): string | null {
  try {
    const key = getKeyVaultSecretKey();
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      key,
      Buffer.from(record.iv, 'hex')
    );
    decipher.setAuthTag(Buffer.from(record.tag, 'hex'));
    const dec = Buffer.concat([
      decipher.update(Buffer.from(record.cipherText, 'hex')),
      decipher.final(),
    ]);
    return dec.toString('utf8').trim() || null;
  } catch {
    return null;
  }
}

export async function setUserQuizApiKey(
  userId: string | number,
  provider: QuizProvider,
  rawKey: string
): Promise<{ masked: string }> {
  const clean = rawKey.trim();
  if (clean.length < 12) {
    throw new Error('API key looks too short. Provide a valid provider API key.');
  }
  const settingKey = `${KEY_VAULT_PREFIX}${String(userId)}`;
  const [existingRow] = await db
    .select()
    .from(systemSettings)
    .where(eq(systemSettings.settingKey, settingKey))
    .limit(1);

  const map = ((existingRow?.settingValue as Record<string, EncryptedProviderKeyRecord> | undefined) ||
    {}) as Record<string, EncryptedProviderKeyRecord>;
  const enc = encryptApiKey(clean);
  const masked = maskApiKey(clean);
  map[provider] = {
    provider,
    iv: enc.iv,
    tag: enc.tag,
    cipherText: enc.cipherText,
    masked,
    updatedAt: new Date().toISOString(),
  };

  await db
    .insert(systemSettings)
    .values({
      settingKey,
      settingValue: map as unknown as Record<string, unknown>,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: systemSettings.settingKey,
      set: {
        settingValue: map as unknown as Record<string, unknown>,
        updatedAt: new Date(),
      },
    });

  return { masked };
}

export async function getUserQuizApiKeysMeta(
  userId: string | number
): Promise<Array<{ provider: QuizProvider; masked: string; updatedAt: string }>> {
  const settingKey = `${KEY_VAULT_PREFIX}${String(userId)}`;
  const [row] = await db
    .select()
    .from(systemSettings)
    .where(eq(systemSettings.settingKey, settingKey))
    .limit(1);

  const map = (row?.settingValue as Record<string, EncryptedProviderKeyRecord> | undefined) || {};
  const list: Array<{ provider: QuizProvider; masked: string; updatedAt: string }> = [];
  for (const prov of ['gemini', 'groq'] as const) {
    const rec = map[prov];
    if (rec && rec.masked) {
      list.push({ provider: prov, masked: rec.masked, updatedAt: rec.updatedAt || '' });
    }
  }
  return list;
}

export async function deleteUserQuizApiKey(
  userId: string | number,
  provider: QuizProvider
): Promise<boolean> {
  const settingKey = `${KEY_VAULT_PREFIX}${String(userId)}`;
  const [row] = await db
    .select()
    .from(systemSettings)
    .where(eq(systemSettings.settingKey, settingKey))
    .limit(1);
  if (!row?.settingValue || typeof row.settingValue !== 'object') return false;
  const map = { ...(row.settingValue as Record<string, EncryptedProviderKeyRecord>) };
  if (!map[provider]) return false;
  delete map[provider];
  await db
    .update(systemSettings)
    .set({
      settingValue: map as unknown as Record<string, unknown>,
      updatedAt: new Date(),
    })
    .where(eq(systemSettings.settingKey, settingKey));
  return true;
}

export async function resolveProviderExecutionKey(
  userId: string | number,
  preferredProvider?: QuizProvider
): Promise<{ ok: true; provider: QuizProvider; apiKey: string; source: 'user_vault' | 'server_env' } | { ok: false; error: string }> {
  const settingKey = `${KEY_VAULT_PREFIX}${String(userId)}`;
  const [row] = await db
    .select()
    .from(systemSettings)
    .where(eq(systemSettings.settingKey, settingKey))
    .limit(1);
  const map = (row?.settingValue as Record<string, EncryptedProviderKeyRecord> | undefined) || {};

  const order: QuizProvider[] = preferredProvider
    ? [preferredProvider, preferredProvider === 'gemini' ? 'groq' : 'gemini']
    : ['gemini', 'groq'];

  for (const prov of order) {
    if (preferredProvider && prov !== preferredProvider) continue;
    const rec = map[prov];
    if (rec) {
      const dec = decryptApiKey(rec);
      if (dec) {
        return { ok: true, provider: prov, apiKey: dec, source: 'user_vault' };
      }
    }
  }

  const serverGemini = process.env.GEMINI_API_KEY?.trim();
  const serverGroq = process.env.GROQ_API_KEY?.trim();

  if (preferredProvider === 'gemini') {
    if (serverGemini && serverGemini !== 'MY_GEMINI_API_KEY') {
      return { ok: true, provider: 'gemini', apiKey: serverGemini, source: 'server_env' };
    }
    return {
      ok: false,
      error: 'No Gemini API key configured. Set yours with /setkey gemini YOUR_API_KEY.',
    };
  }
  if (preferredProvider === 'groq') {
    if (serverGroq) {
      return { ok: true, provider: 'groq', apiKey: serverGroq, source: 'server_env' };
    }
    return {
      ok: false,
      error: 'No Groq API key configured. Set yours with /setkey groq YOUR_API_KEY.',
    };
  }

  if (serverGemini && serverGemini !== 'MY_GEMINI_API_KEY') {
    return { ok: true, provider: 'gemini', apiKey: serverGemini, source: 'server_env' };
  }
  if (serverGroq) {
    return { ok: true, provider: 'groq', apiKey: serverGroq, source: 'server_env' };
  }

  return {
    ok: false,
    error: 'No AI provider API key is configured. Add one via /setkey gemini <key> or /setkey groq <key>.',
  };
}

function validateGeneratedQuestions(rawItems: unknown): QuizQuestion[] {
  if (!Array.isArray(rawItems)) return [];
  const valid: QuizQuestion[] = [];
  for (const item of rawItems) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const q = typeof obj.question === 'string' ? obj.question.trim() : '';
    const opts = Array.isArray(obj.options)
      ? obj.options.map((o) => String(o ?? '').trim()).filter((o) => o.length > 0)
      : [];
    const correctIndex =
      typeof obj.correctIndex === 'number' && Number.isInteger(obj.correctIndex)
        ? obj.correctIndex
        : -1;
    if (!q || opts.length < 2 || opts.length > 4 || correctIndex < 0 || correctIndex >= opts.length) {
      continue;
    }
    const normalizedOpts = opts.slice(0, 4).map((o) => o.slice(0, 100));
    while (normalizedOpts.length < 4 && normalizedOpts.length >= 2) {
      // keep 2-4 authentic options; don't invent fake options unless originally 4
      break;
    }
    valid.push({
      question: q.slice(0, 290),
      options: normalizedOpts,
      correctIndex,
      explanation:
        typeof obj.explanation === 'string' && obj.explanation.trim()
          ? obj.explanation.trim().slice(0, 190)
          : undefined,
      topicTag:
        typeof obj.topicTag === 'string' && obj.topicTag.trim()
          ? obj.topicTag.trim().slice(0, 40)
          : undefined,
    });
  }
  return valid;
}

async function callQuizAiJson(params: {
  provider: QuizProvider;
  apiKey: string;
  prompt: string;
}): Promise<unknown> {
  if (params.provider === 'gemini') {
    const ai = new GoogleGenAI({
      apiKey: params.apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
    const response = await ai.models.generateContent({
      model: GEMINI_QUIZ_MODEL,
      contents: params.prompt,
      config: { responseMimeType: 'application/json' },
    });
    const rawText = (response.text || '').trim();
    if (!rawText) {
      throw new Error('Gemini returned an empty response.');
    }
    return JSON.parse(rawText);
  }

  // Groq Chat Completions API (JSON object)
  const resp = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${params.apiKey}`,
    },
    body: JSON.stringify({
      model: GROQ_QUIZ_MODEL,
      temperature: 0.4,
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'system',
          content:
            'You are a strict academic quiz generator. Always respond with valid JSON only matching the requested schema.',
        },
        { role: 'user', content: params.prompt },
      ],
    }),
  });

  if (!resp.ok) {
    const errBody = await resp.text().catch(() => '');
    throw new Error(`Groq API failed (${resp.status}): ${errBody.slice(0, 180)}`);
  }

  const json = (await resp.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const content = json.choices?.[0]?.message?.content?.trim() || '';
  if (!content) {
    throw new Error('Groq returned an empty response.');
  }
  return JSON.parse(content);
}

export async function generateAiQuizQuestions(params: {
  userId: string | number;
  topic: string;
  count?: number;
  language?: 'en' | 'hi' | 'bilingual';
  provider?: QuizProvider;
  sourceDocumentText?: string;
}): Promise<
  | { ok: true; provider: QuizProvider; title: string; questions: QuizQuestion[] }
  | { ok: false; error: string }
> {
  const keyLookup = await resolveProviderExecutionKey(params.userId, params.provider);
  if (!keyLookup.ok) {
    return keyLookup;
  }

  const safeCount = Math.max(1, Math.min(20, params.count ?? 5));
  const langInstruction =
    params.language === 'hi'
      ? 'Write questions and options in Hindi (Devanagari script) unless mathematical formulas require symbols.'
      : params.language === 'bilingual'
      ? 'Write clear bilingual English + Hindi questions where helpful.'
      : 'Write questions, options, and explanations in crisp English.';

  const sourceBlock = params.sourceDocumentText
    ? `\nBase all questions STRICTLY on the following extracted document content:\n"""\n${params.sourceDocumentText.slice(0, 9000)}\n"""\n`
    : '';

  const prompt = [
    `Generate ${safeCount} factually verified multiple-choice questions on topic: "${params.topic}".`,
    langInstruction,
    sourceBlock,
    `Return strict JSON object with keys:`,
    `- "title": short descriptive quiz title (string)`,
    `- "questions": array of ${safeCount} objects, each having:`,
    `  - "question": string (max 240 chars)`,
    `  - "options": array of exactly 4 distinct short option strings (max 85 chars each)`,
    `  - "correctIndex": integer (0, 1, 2, or 3) pointing to the factually correct option`,
    `  - "explanation": concise 1-sentence explanation (max 160 chars)`,
  ].join('\n');

  try {
    const raw = (await callQuizAiJson({
      provider: keyLookup.provider,
      apiKey: keyLookup.apiKey,
      prompt,
    })) as { title?: string; questions?: unknown };

    const questions = validateGeneratedQuestions(raw?.questions ?? raw);
    if (questions.length === 0) {
      return {
        ok: false,
        error: `${keyLookup.provider.toUpperCase()} did not return valid 4-option quiz questions.`,
      };
    }

    return {
      ok: true,
      provider: keyLookup.provider,
      title:
        typeof raw?.title === 'string' && raw.title.trim()
          ? raw.title.trim().slice(0, 100)
          : `${params.topic.slice(0, 60)} Quiz`,
      questions,
    };
  } catch (err) {
    return {
      ok: false,
      error: `${keyLookup.provider.toUpperCase()} error: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export async function translateQuizQuestionsLive(params: {
  userId: string | number;
  targetLanguageCode: string;
  questions: QuizQuestion[];
  preferredProvider?: QuizProvider;
}): Promise<
  | { ok: true; provider: QuizProvider; translated: QuizQuestion[] }
  | { ok: false; error: string }
> {
  const keyLookup = await resolveProviderExecutionKey(params.userId, params.preferredProvider);
  if (!keyLookup.ok) {
    return keyLookup;
  }

  const subset = params.questions.slice(0, 15).map((q, idx) => ({
    idx,
    question: q.question,
    options: q.options,
    correctIndex: q.correctIndex,
    explanation: q.explanation || '',
  }));

  const prompt = [
    `Translate the following multiple-choice questions, options, and explanations into language code "${params.targetLanguageCode}".`,
    `Do NOT alter factual meaning or correctIndex ordering.`,
    `Return strict JSON: { "questions": [ { "question": "...", "options": ["..."], "correctIndex": 0, "explanation": "..." } ] }.`,
    JSON.stringify(subset),
  ].join('\n\n');

  try {
    const raw = (await callQuizAiJson({
      provider: keyLookup.provider,
      apiKey: keyLookup.apiKey,
      prompt,
    })) as { questions?: unknown };

    const translated = validateGeneratedQuestions(raw?.questions);
    if (translated.length === 0) {
      return { ok: false, error: 'AI translation returned no valid questions.' };
    }
    return { ok: true, provider: keyLookup.provider, translated };
  } catch (err) {
    return {
      ok: false,
      error: `Translation failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

// ============================================================
// PURE NODE PDF TEXT EXTRACTOR (FOR /pdfquiz)
// ============================================================

function decodePdfLiteralString(raw: string): string {
  return raw
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\\(/g, '(')
    .replace(/\\\)/g, ')')
    .replace(/\\\\/g, '\\')
    .replace(/\\([0-7]{1,3})/g, (_, oct) => String.fromCharCode(parseInt(oct, 8)));
}

function extractTextOperatorsFromStreamContent(streamText: string): string {
  const chunks: string[] = [];
  // Match both (...) Tj and [...] TJ arrays
  const tjMatches = streamText.match(/\((?:\\.|[^\\()])*\)\s*Tj/g) || [];
  for (const m of tjMatches) {
    const inner = m.replace(/\)\s*Tj$/, '').replace(/^\(/, '');
    chunks.push(decodePdfLiteralString(inner));
  }

  const tjArrayMatches = streamText.match(/\[(?:[^\[\]]|\((?:\\.|[^\\()])*\))*\]\s*TJ/g) || [];
  for (const arr of tjArrayMatches) {
    const parts = arr.match(/\((?:\\.|[^\\()])*\)/g) || [];
    const line = parts.map((p) => decodePdfLiteralString(p.slice(1, -1))).join('');
    if (line.trim()) chunks.push(line);
  }
  return chunks.join(' ');
}

export function extractTextFromPdfOrTextBuffer(
  buffer: Buffer,
  filename?: string,
  mimeType?: string
): { ok: true; text: string } | { ok: false; error: string } {
  const isPdf =
    (mimeType && mimeType.toLowerCase().includes('pdf')) ||
    (filename && filename.toLowerCase().endsWith('.pdf')) ||
    buffer.subarray(0, 5).toString('latin1') === '%PDF-';

  if (!isPdf) {
    const utf8 = buffer.toString('utf8').replace(/\0/g, '').trim();
    if (utf8.length < 30) {
      return { ok: false, error: 'Document has too little readable text (minimum 30 characters).' };
    }
    return { ok: true, text: utf8.slice(0, 20000) };
  }

  const latin = buffer.toString('latin1');
  const extractedParts: string[] = [];

  let cursor = 0;
  while (cursor < latin.length) {
    const streamIdx = latin.indexOf('stream', cursor);
    if (streamIdx === -1) break;
    let dataStart = streamIdx + 6;
    if (latin[dataStart] === '\r' && latin[dataStart + 1] === '\n') dataStart += 2;
    else if (latin[dataStart] === '\n' || latin[dataStart] === '\r') dataStart += 1;

    const endIdx = latin.indexOf('endstream', dataStart);
    if (endIdx === -1) break;

    const rawSlice = buffer.subarray(dataStart, endIdx);
    cursor = endIdx + 9;

    const headerContext = latin.slice(Math.max(0, streamIdx - 220), streamIdx);
    let contentText = '';
    if (/FlateDecode/i.test(headerContext)) {
      try {
        contentText = zlib.inflateSync(rawSlice).toString('latin1');
      } catch {
        try {
          contentText = zlib.inflateRawSync(rawSlice).toString('latin1');
        } catch {
          contentText = '';
        }
      }
    } else {
      contentText = rawSlice.toString('latin1');
    }

    if (contentText && (contentText.includes('Tj') || contentText.includes('TJ'))) {
      const txt = extractTextOperatorsFromStreamContent(contentText);
      if (txt.trim()) extractedParts.push(txt.trim());
    }
  }

  // Fallback scan across whole PDF if text objects are outside Flate streams
  if (extractedParts.length === 0 && (latin.includes('Tj') || latin.includes('TJ'))) {
    const direct = extractTextOperatorsFromStreamContent(latin);
    if (direct.trim()) extractedParts.push(direct.trim());
  }

  const combined = extractedParts.join('\n').replace(/\s+/g, ' ').trim();
  if (combined.length < 30) {
    return {
      ok: false,
      error:
        'Could not extract selectable text from this PDF (it may be a scanned image PDF or use unsupported custom font streams). Send a text-based PDF or .txt/.md file.',
    };
  }
  return { ok: true, text: combined.slice(0, 20000) };
}

// ============================================================
// PURE NODE PDF 1.4 WRITER (NO FAKE PLACEHOLDERS, WITH SHARP LOGO)
// ============================================================

const HIGHLIGHT_RGB: Record<PdfHighlightColor, { r: number; g: number; b: number; light: [number, number, number] }> = {
  blue: { r: 0.14, g: 0.38, b: 0.78, light: [0.92, 0.96, 1.0] },
  gold: { r: 0.72, g: 0.50, b: 0.08, light: [0.99, 0.96, 0.88] },
  rose: { r: 0.76, g: 0.16, b: 0.36, light: [0.99, 0.92, 0.95] },
  emerald: { r: 0.08, g: 0.52, b: 0.36, light: [0.91, 0.98, 0.94] },
  purple: { r: 0.44, g: 0.22, b: 0.72, light: [0.95, 0.92, 0.99] },
};

function sanitizePdfText(input: string): string {
  // Type1 Helvetica WinAnsi-safe ASCII normalization preserving mathematical operators
  const replaced = input
    .replace(/[✓✅]/g, '[OK]')
    .replace(/[✗❌]/g, '[X]')
    .replace(/[•✦✧▸]/g, '-')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[—–]/g, '-')
    .replace(/×/g, 'x')
    .replace(/÷/g, '/')
    .replace(/±/g, '+/-')
    .replace(/≤/g, '<=')
    .replace(/≥/g, '>=')
    .replace(/≠/g, '!=')
    .replace(/π/g, 'pi')
    .replace(/√/g, 'sqrt')
    .replace(/²/g, '^2')
    .replace(/³/g, '^3')
    .replace(/°/g, ' deg')
    .replace(/₹/g, 'Rs.');

  // Replace unsupported Unicode characters (e.g. non-Latin glyphs if mixed) cleanly rather than raw bytes
  let out = '';
  for (let i = 0; i < replaced.length; i++) {
    const code = replaced.charCodeAt(i);
    if (code >= 32 && code <= 126) {
      out += replaced[i];
    } else if (code === 10 || code === 13 || code === 9) {
      out += ' ';
    } else if (code >= 0x0900 && code <= 0x097f) {
      // Basic Devanagari transliteration for clean Type1 PDF readability
      out += transliterateDevanagariChar(replaced[i]);
    }
  }
  return out.replace(/\s+/g, ' ').trim();
}

const DEVANAGARI_MAP: Record<string, string> = {
  'अ': 'a', 'आ': 'aa', 'इ': 'i', 'ई': 'ee', 'उ': 'u', 'ऊ': 'oo', 'ए': 'e', 'ऐ': 'ai', 'ओ': 'o', 'औ': 'au',
  'क': 'k', 'ख': 'kh', 'ग': 'g', 'घ': 'gh', 'च': 'ch', 'छ': 'chh', 'ज': 'j', 'झ': 'jh', 'ट': 't', 'ठ': 'th',
  'ड': 'd', 'ढ': 'dh', 'ण': 'n', 'त': 't', 'थ': 'th', 'द': 'd', 'ध': 'dh', 'न': 'n', 'प': 'p', 'फ': 'ph',
  'ब': 'b', 'भ': 'bh', 'म': 'm', 'य': 'y', 'र': 'r', 'ल': 'l', 'व': 'v', 'श': 'sh', 'ष': 'sh', 'स': 's', 'ह': 'h',
  'ा': 'a', 'ि': 'i', 'ी': 'i', 'ु': 'u', 'ू': 'u', 'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au', 'ं': 'n', 'ः': 'h', '्': '',
  '०': '0', '१': '1', '२': '2', '३': '3', '४': '4', '५': '5', '६': '6', '७': '7', '८': '8', '९': '9', '।': '.',
};

function transliterateDevanagariChar(ch: string): string {
  return DEVANAGARI_MAP[ch] ?? '';
}

function pdfEsc(str: string): string {
  return sanitizePdfText(str)
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function wrapTextLines(text: string, maxCharsPerLine: number): string[] {
  const clean = sanitizePdfText(text);
  if (!clean) return [''];
  const words = clean.split(' ');
  const lines: string[] = [];
  let current = '';
  for (const w of words) {
    if ((current ? current.length + 1 : 0) + w.length > maxCharsPerLine) {
      if (current) lines.push(current);
      current = w.length > maxCharsPerLine ? w.slice(0, maxCharsPerLine) : w;
    } else {
      current = current ? `${current} ${w}` : w;
    }
  }
  if (current) lines.push(current);
  return lines;
}

async function preparePdfLogoXObject(logoBuffer?: Buffer): Promise<{
  width: number;
  height: number;
  compressedRgb: Buffer;
} | null> {
  if (!logoBuffer || logoBuffer.length < 16) return null;
  try {
    const { data, info } = await sharp(logoBuffer)
      .resize(96, 96, { fit: 'contain', background: { r: 255, g: 255, b: 255, alpha: 1 } })
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });

    const compressedRgb = zlib.deflateSync(data);
    return {
      width: info.width,
      height: info.height,
      compressedRgb,
    };
  } catch {
    return null;
  }
}

function assemblePdfDocument(params: {
  pageStreams: string[];
  logoXObject: { width: number; height: number; compressedRgb: Buffer } | null;
}): Buffer {
  // Object layout:
  // 1: Catalog
  // 2: Pages
  // 3: Font F1 (Helvetica)
  // 4: Font F2 (Helvetica-Bold)
  // 5: Optional Image XObject (Im1) if logoXObject !== null
  // Subsequent: Page + Page Content stream pairs
  const objects: Array<{ id: number; body: Buffer }> = [];
  const nextBaseId = params.logoXObject ? 6 : 5;
  const pageObjectIds: number[] = [];

  for (let i = 0; i < params.pageStreams.length; i++) {
    const pageId = nextBaseId + i * 2;
    const contentId = pageId + 1;
    pageObjectIds.push(pageId);
  }

  objects.push({
    id: 1,
    body: Buffer.from('<< /Type /Catalog /Pages 2 0 R >>', 'latin1'),
  });
  objects.push({
    id: 2,
    body: Buffer.from(
      `<< /Type /Pages /Kids [${pageObjectIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageObjectIds.length} >>`,
      'latin1'
    ),
  });
  objects.push({
    id: 3,
    body: Buffer.from(
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
      'latin1'
    ),
  });
  objects.push({
    id: 4,
    body: Buffer.from(
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
      'latin1'
    ),
  });

  if (params.logoXObject) {
    const img = params.logoXObject;
    const header = Buffer.from(
      `<< /Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${img.compressedRgb.length} >>\nstream\n`,
      'latin1'
    );
    const footer = Buffer.from('\nendstream', 'latin1');
    objects.push({
      id: 5,
      body: Buffer.concat([header, img.compressedRgb, footer]),
    });
  }

  const xObjEntry = params.logoXObject ? '/XObject << /Im1 5 0 R >>' : '';

  for (let i = 0; i < params.pageStreams.length; i++) {
    const pageId = nextBaseId + i * 2;
    const contentId = pageId + 1;
    const compressed = zlib.deflateSync(Buffer.from(params.pageStreams[i], 'latin1'));
    objects.push({
      id: pageId,
      body: Buffer.from(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> ${xObjEntry} >> /Contents ${contentId} 0 R >>`,
        'latin1'
      ),
    });
    const streamHeader = Buffer.from(
      `<< /Filter /FlateDecode /Length ${compressed.length} >>\nstream\n`,
      'latin1'
    );
    const streamFooter = Buffer.from('\nendstream', 'latin1');
    objects.push({
      id: contentId,
      body: Buffer.concat([streamHeader, compressed, streamFooter]),
    });
  }

  objects.sort((a, b) => a.id - b.id);

  const chunks: Buffer[] = [Buffer.from('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n', 'latin1')];
  const offsets: number[] = [0];
  let byteLen = chunks[0].length;

  for (const obj of objects) {
    offsets[obj.id] = byteLen;
    const head = Buffer.from(`${obj.id} 0 obj\n`, 'latin1');
    const tail = Buffer.from('\nendobj\n', 'latin1');
    chunks.push(head, obj.body, tail);
    byteLen += head.length + obj.body.length + tail.length;
  }

  const xrefOffset = byteLen;
  const maxId = objects[objects.length - 1].id;
  let xref = `xref\n0 ${maxId + 1}\n0000000000 65535 f \n`;
  for (let id = 1; id <= maxId; id++) {
    const off = offsets[id] || 0;
    xref += `${String(off).padStart(10, '0')} 00000 n \n`;
  }
  const trailer = `trailer\n<< /Size ${maxId + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  chunks.push(Buffer.from(xref + trailer, 'latin1'));

  return Buffer.concat(chunks);
}

export async function generateQuizPdfBuffer(params: {
  quiz: QuizRecord;
  titleOverride?: string;
  instituteName?: string;
  highlightColor?: PdfHighlightColor;
  answerMode?: 'inline' | 'key_only';
  shuffle?: boolean;
  watermarkText?: string;
  logoBuffer?: Buffer;
  languageLabel?: string;
}): Promise<Buffer> {
  const color = HIGHLIGHT_RGB[params.highlightColor || 'blue'] || HIGHLIGHT_RGB.blue;
  const title = params.titleOverride?.trim() || params.quiz.title;
  const institute = params.instituteName?.trim() || 'KRISH QUIZ ACADEMY';
  const answerMode = params.answerMode || 'key_only';
  const watermark = params.watermarkText?.trim() || '';
  const logoXObject = await preparePdfLogoXObject(params.logoBuffer);

  const sourceQuestions = [...params.quiz.questions];
  if (params.shuffle) {
    for (let i = sourceQuestions.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [sourceQuestions[i], sourceQuestions[j]] = [sourceQuestions[j], sourceQuestions[i]];
    }
  }

  const pages: string[] = [];
  let cmds: string[] = [];
  let y = 780;

  const drawPageChrome = (pageNum: number, firstPage: boolean) => {
    const out: string[] = [];
    // Watermark diagonal background text
    if (watermark) {
      out.push('q 0.90 0.90 0.92 rg BT /F2 36 Tf 0.78 0.62 -0.62 0.78 130 260 Tm (' + pdfEsc(watermark.slice(0, 32)) + ') Tj ET Q');
    }
    if (firstPage) {
      // Top highlight banner
      out.push(`q ${color.r} ${color.g} ${color.b} rg 36 742 523 68 re f Q`);
      if (logoXObject) {
        out.push('q 52 0 0 52 46 750 cm /Im1 Do Q');
      }
      const titleX = logoXObject ? 110 : 50;
      out.push(`BT /F2 11 Tf 1 1 1 rg ${titleX} 790 Td (${pdfEsc(institute.toUpperCase())}) Tj ET`);
      out.push(`BT /F2 15 Tf 1 1 1 rg ${titleX} 768 Td (${pdfEsc(title.slice(0, 56))}) Tj ET`);
      out.push(
        `BT /F1 9 Tf 0.93 0.95 1 rg ${titleX} 751 Td (Quiz ID: ${pdfEsc(params.quiz.id)}  |  Questions: ${sourceQuestions.length}  |  Timer: ${params.quiz.timerSeconds}s  |  Neg Mark: -${params.quiz.negativeMark}  |  Lang: ${pdfEsc(params.languageLabel || params.quiz.language.toUpperCase())}) Tj ET`
      );
    } else {
      out.push(`q ${color.r} ${color.g} ${color.b} rg 36 798 523 2 re f Q`);
      out.push(
        `BT /F2 9 Tf ${color.r} ${color.g} ${color.b} rg 38 806 Td (${pdfEsc(institute)} - ${pdfEsc(title.slice(0, 48))}) Tj ET`
      );
    }
    // Footer
    out.push(`q 0.85 0.85 0.88 rg 36 42 523 0.8 re f Q`);
    out.push(
      `BT /F1 8 Tf 0.42 0.44 0.48 rg 38 28 Td (KRISH GROUP RANKING PRO  |  Generated ${pdfEsc(new Date().toISOString().slice(0, 10))}  |  Page ${pageNum}) Tj ET`
    );
    return out;
  };

  const startNewPage = (firstPage: boolean) => {
    if (cmds.length > 0) {
      pages.push(cmds.join('\n'));
    }
    cmds = drawPageChrome(pages.length + 1, firstPage);
    y = firstPage ? 722 : 782;
  };

  startNewPage(true);

  const optionLabels = ['A', 'B', 'C', 'D'];

  for (let qi = 0; qi < sourceQuestions.length; qi++) {
    const q = sourceQuestions[qi];
    const qLines = wrapTextLines(`Q${qi + 1}. ${q.question}`, 84);
    const estHeight = 16 * qLines.length + 14 * q.options.length + (answerMode === 'inline' ? 28 : 12);
    if (y - estHeight < 62) {
      startNewPage(false);
    }

    // Subtle question bar highlight
    cmds.push(
      `q ${color.light[0]} ${color.light[1]} ${color.light[2]} rg 36 ${y - 4} 523 16 re f Q`
    );
    for (const line of qLines) {
      cmds.push(`BT /F2 10.5 Tf 0.10 0.12 0.16 rg 42 ${y} Td (${pdfEsc(line)}) Tj ET`);
      y -= 15;
    }

    for (let oi = 0; oi < q.options.length; oi++) {
      const isAns = oi === q.correctIndex;
      const prefix =
        answerMode === 'inline' && isAns ? `[OK] (${optionLabels[oi]})` : `(${optionLabels[oi]})`;
      const optWrapped = wrapTextLines(`${prefix} ${q.options[oi]}`, 78);
      for (const ol of optWrapped) {
        if (answerMode === 'inline' && isAns) {
          cmds.push(`BT /F2 9.5 Tf 0.06 0.46 0.24 rg 56 ${y} Td (${pdfEsc(ol)}) Tj ET`);
        } else {
          cmds.push(`BT /F1 9.5 Tf 0.22 0.24 0.28 rg 56 ${y} Td (${pdfEsc(ol)}) Tj ET`);
        }
        y -= 13;
      }
    }

    if (answerMode === 'inline' && q.explanation) {
      const expLines = wrapTextLines(`Note: ${q.explanation}`, 80);
      for (const el of expLines) {
        cmds.push(`BT /F1 8.5 Tf ${color.r} ${color.g} ${color.b} rg 56 ${y} Td (${pdfEsc(el)}) Tj ET`);
        y -= 12;
      }
    }

    y -= 8;
  }

  // Answer Key Grid Table at the end (always useful, especially for answer-key-only mode)
  const cols = 4;
  const rows = Math.ceil(sourceQuestions.length / cols);
  const tableHeight = 42 + rows * 20;
  if (y - tableHeight < 65) {
    startNewPage(false);
  }

  y -= 6;
  cmds.push(`q ${color.r} ${color.g} ${color.b} rg 36 ${y - 4} 523 20 re f Q`);
  cmds.push(`BT /F2 11 Tf 1 1 1 rg 44 ${y + 2} Td (ANSWER KEY TABLE - ${pdfEsc(title.slice(0, 40))}) Tj ET`);
  y -= 24;

  const colW = 523 / cols;
  for (let r = 0; r < rows; r++) {
    if (y < 64) {
      startNewPage(false);
    }
    const rowY = y;
    for (let c = 0; c < cols; c++) {
      const idx = r * cols + c;
      if (idx >= sourceQuestions.length) break;
      const cellX = 36 + c * colW;
      const ansChar = optionLabels[sourceQuestions[idx].correctIndex] || 'A';
      cmds.push(`q 0.78 0.80 0.84 RG 0.6 w ${cellX} ${rowY - 4} ${colW} 18 re S Q`);
      cmds.push(
        `BT /F2 9 Tf 0.14 0.16 0.20 rg ${cellX + 8} ${rowY + 1} Td (Q${idx + 1}:  ${ansChar}) Tj ET`
      );
    }
    y -= 18;
  }

  pages.push(cmds.join('\n'));
  return assemblePdfDocument({ pageStreams: pages, logoXObject });
}

export async function generateQuizResultPdfBuffer(params: {
  attempt: QuizAttemptRecord;
  instituteName?: string;
  highlightColor?: PdfHighlightColor;
  watermarkText?: string;
  logoBuffer?: Buffer;
}): Promise<Buffer> {
  const color = HIGHLIGHT_RGB[params.highlightColor || 'purple'] || HIGHLIGHT_RGB.purple;
  const institute = params.instituteName?.trim() || 'KRISH QUIZ ACADEMY';
  const watermark = params.watermarkText?.trim() || '';
  const logoXObject = await preparePdfLogoXObject(params.logoBuffer);
  const sorted = [...params.attempt.participants].sort((a, b) => b.score - a.score);

  const pages: string[] = [];
  let cmds: string[] = [];
  let y = 780;

  const initPage = (first: boolean) => {
    if (cmds.length > 0) pages.push(cmds.join('\n'));
    cmds = [];
    if (watermark) {
      cmds.push('q 0.90 0.90 0.92 rg BT /F2 34 Tf 0.78 0.62 -0.62 0.78 130 260 Tm (' + pdfEsc(watermark.slice(0, 32)) + ') Tj ET Q');
    }
    if (first) {
      cmds.push(`q ${color.r} ${color.g} ${color.b} rg 36 742 523 68 re f Q`);
      if (logoXObject) {
        cmds.push('q 52 0 0 52 46 750 cm /Im1 Do Q');
      }
      const tx = logoXObject ? 110 : 50;
      cmds.push(`BT /F2 11 Tf 1 1 1 rg ${tx} 790 Td (${pdfEsc(institute)} - OFFICIAL RESULT REPORT) Tj ET`);
      cmds.push(`BT /F2 14 Tf 1 1 1 rg ${tx} 768 Td (${pdfEsc(params.attempt.quizTitle.slice(0, 52))}) Tj ET`);
      cmds.push(
        `BT /F1 9 Tf 0.94 0.94 1 rg ${tx} 751 Td (Chat: ${pdfEsc(params.attempt.chatTitle.slice(0, 26))}  |  Quiz ID: ${pdfEsc(params.attempt.quizId)}  |  Questions: ${params.attempt.totalQuestions}  |  Participants: ${sorted.length}) Tj ET`
      );
      y = 716;
    } else {
      cmds.push(`q ${color.r} ${color.g} ${color.b} rg 36 798 523 2 re f Q`);
      y = 776;
    }
    cmds.push(`q 0.85 0.85 0.88 rg 36 42 523 0.8 re f Q`);
    cmds.push(
      `BT /F1 8 Tf 0.42 0.44 0.48 rg 38 28 Td (KRISH GROUP RANKING PRO  |  Attempt ${pdfEsc(params.attempt.attemptId)}  |  Page ${pages.length + 1}) Tj ET`
    );
  };

  initPage(true);

  // Table header
  cmds.push(`q ${color.r} ${color.g} ${color.b} rg 36 ${y - 4} 523 20 re f Q`);
  cmds.push(`BT /F2 9.5 Tf 1 1 1 rg 44 ${y + 2} Td (Rank) Tj ET`);
  cmds.push(`BT /F2 9.5 Tf 1 1 1 rg 86 ${y + 2} Td (Aspirant / Participant) Tj ET`);
  cmds.push(`BT /F2 9.5 Tf 1 1 1 rg 300 ${y + 2} Td (Correct) Tj ET`);
  cmds.push(`BT /F2 9.5 Tf 1 1 1 rg 360 ${y + 2} Td (Wrong) Tj ET`);
  cmds.push(`BT /F2 9.5 Tf 1 1 1 rg 415 ${y + 2} Td (Accuracy) Tj ET`);
  cmds.push(`BT /F2 9.5 Tf 1 1 1 rg 490 ${y + 2} Td (Score) Tj ET`);
  y -= 22;

  if (sorted.length === 0) {
    cmds.push(`BT /F1 10 Tf 0.25 0.25 0.28 rg 44 ${y} Td (No scored participant answers recorded for this quiz run.) Tj ET`);
  } else {
    for (let i = 0; i < sorted.length; i++) {
      if (y < 64) {
        initPage(false);
        cmds.push(`q ${color.r} ${color.g} ${color.b} rg 36 ${y - 4} 523 20 re f Q`);
        cmds.push(`BT /F2 9.5 Tf 1 1 1 rg 44 ${y + 2} Td (Rank) Tj ET`);
        cmds.push(`BT /F2 9.5 Tf 1 1 1 rg 86 ${y + 2} Td (Aspirant / Participant) Tj ET`);
        cmds.push(`BT /F2 9.5 Tf 1 1 1 rg 300 ${y + 2} Td (Correct) Tj ET`);
        cmds.push(`BT /F2 9.5 Tf 1 1 1 rg 360 ${y + 2} Td (Wrong) Tj ET`);
        cmds.push(`BT /F2 9.5 Tf 1 1 1 rg 415 ${y + 2} Td (Accuracy) Tj ET`);
        cmds.push(`BT /F2 9.5 Tf 1 1 1 rg 490 ${y + 2} Td (Score) Tj ET`);
        y -= 22;
      }
      const p = sorted[i];
      const answered = p.correct + p.wrong;
      const acc = answered > 0 ? Math.round((p.correct / answered) * 100) : 0;
      if (i % 2 === 0) {
        cmds.push(`q ${color.light[0]} ${color.light[1]} ${color.light[2]} rg 36 ${y - 4} 523 18 re f Q`);
      }
      cmds.push(`q 0.84 0.86 0.90 RG 0.5 w 36 ${y - 4} 523 18 re S Q`);
      cmds.push(`BT /F2 9 Tf 0.14 0.16 0.20 rg 46 ${y + 1} Td (#${i + 1}) Tj ET`);
      cmds.push(`BT /F1 9 Tf 0.14 0.16 0.20 rg 86 ${y + 1} Td (${pdfEsc(p.name.slice(0, 32))}) Tj ET`);
      cmds.push(`BT /F1 9 Tf 0.08 0.48 0.24 rg 310 ${y + 1} Td (${p.correct}) Tj ET`);
      cmds.push(`BT /F1 9 Tf 0.72 0.16 0.16 rg 368 ${y + 1} Td (${p.wrong}) Tj ET`);
      cmds.push(`BT /F1 9 Tf 0.14 0.16 0.20 rg 422 ${y + 1} Td (${acc}%) Tj ET`);
      cmds.push(`BT /F2 9 Tf ${color.r} ${color.g} ${color.b} rg 492 ${y + 1} Td (${p.score.toFixed(2)}) Tj ET`);
      y -= 18;
    }
  }

  pages.push(cmds.join('\n'));
  return assemblePdfDocument({ pageStreams: pages, logoXObject });
}

export function generateQuizResultHtmlReport(params: {
  attempt: QuizAttemptRecord;
  quiz?: QuizRecord | null;
  instituteName?: string;
}): string {
  const sorted = [...params.attempt.participants].sort((a, b) => b.score - a.score);
  const inst = escapeHtml(params.instituteName?.trim() || 'KRISH QUIZ ACADEMY');
  const title = escapeHtml(params.attempt.quizTitle);
  const rowsHtml =
    sorted.length === 0
      ? '<tr><td colspan="6" style="text-align:center;color:#666;">No scored answers recorded for this quiz run.</td></tr>'
      : sorted
          .map((p, idx) => {
            const totalAnswered = p.correct + p.wrong;
            const acc = totalAnswered > 0 ? Math.round((p.correct / totalAnswered) * 100) : 0;
            return `<tr>
              <td><b>#${idx + 1}</b></td>
              <td>${escapeHtml(p.name)}${p.username ? ` <small>(@${escapeHtml(p.username)})</small>` : ''}</td>
              <td style="color:#0f7a42;font-weight:600">${p.correct}</td>
              <td style="color:#b91c1c;font-weight:600">${p.wrong}</td>
              <td>${acc}%</td>
              <td><b>${p.score.toFixed(2)}</b></td>
            </tr>`;
          })
          .join('\n');

  const keyHtml = params.quiz
    ? params.quiz.questions
        .map((q, idx) => {
          const labels = ['A', 'B', 'C', 'D'];
          const ansLabel = labels[q.correctIndex] || 'A';
          const ansText = escapeHtml(q.options[q.correctIndex] || '');
          return `<div class="q-item">
            <div><b>Q${idx + 1}.</b> ${escapeHtml(q.question)}</div>
            <div class="ans">✅ Answer (${ansLabel}): <b>${ansText}</b>${q.explanation ? ` — <i>${escapeHtml(q.explanation)}</i>` : ''}</div>
          </div>`;
        })
        .join('\n')
    : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${title} — Result Report</title>
<style>
  body { font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif; background:#f7f7fb; color:#18181b; margin:0; padding:24px; }
  .card { max-width:920px; margin:0 auto; background:#fff; border-radius:14px; border:1px solid #e4e4e7; overflow:hidden; box-shadow:0 8px 28px rgba(0,0,0,0.06); }
  .banner { background:linear-gradient(135deg,#991b1b,#be123c); color:#fff; padding:24px 28px; }
  .banner h1 { margin:6px 0 4px; font-size:22px; }
  .meta { font-size:13px; opacity:.92; }
  .body { padding:24px 28px; }
  table { width:100%; border-collapse:collapse; margin-top:12px; font-size:14px; }
  th, td { padding:10px 12px; border-bottom:1px solid #e4e4e7; text-align:left; }
  th { background:#fafafa; font-size:12px; text-transform:uppercase; letter-spacing:.04em; color:#52525b; }
  .q-item { padding:10px 12px; border:1px solid #f1f5f9; border-radius:8px; margin-top:8px; background:#fcfcfd; font-size:13.5px; }
  .ans { margin-top:4px; color:#166534; }
</style>
</head>
<body>
  <div class="card">
    <div class="banner">
      <div class="meta">${inst} · KRISH GROUP RANKING PRO</div>
      <h1>${title}</h1>
      <div class="meta">Quiz ID: ${escapeHtml(params.attempt.quizId)} · Chat: ${escapeHtml(params.attempt.chatTitle)} · Questions: ${params.attempt.totalQuestions} · Negative Marking: -${params.attempt.negativeMark} · Participants: ${sorted.length}</div>
    </div>
    <div class="body">
      <h2>Leaderboard &amp; Performance</h2>
      <table>
        <thead><tr><th>Rank</th><th>Participant</th><th>Correct</th><th>Wrong</th><th>Accuracy</th><th>Score</th></tr></thead>
        <tbody>${rowsHtml}</tbody>
      </table>
      ${keyHtml ? `<h2 style="margin-top:26px;">Question Answer Key</h2>${keyHtml}` : ''}
    </div>
  </div>
</body>
</html>`;
}
