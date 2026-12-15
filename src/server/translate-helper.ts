import crypto from 'crypto';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import {
  escapeReplyHtml,
  enforceTelegramHtmlLimit,
  KAWAII_FOOTER,
  sanitizeTelegramErrorReason,
} from './bot-reply-formatter.ts';
import type { TelegramCallbackQuery } from './broadcast-commands.ts';
import { answerTelegramCallbackQuery, editTelegramMessageText } from './telegram.ts';

const GEMINI_TRANSLATE_MODELS = ['gemini-3.5-flash-lite', 'gemini-4-hydrogen'] as const;
const TRANSLATION_TIMEOUT_MS = 12_000;
const CHUNK_CHAR_LIMIT = 1400;
const MAX_TRANSLATION_INPUT_CHARS = 6000;

const LANGUAGE_ALIASES: Record<string, string> = {
  en: 'en',
  eng: 'en',
  english: 'en',
  angrezi: 'en',
  hi: 'hi',
  hin: 'hi',
  hindi: 'hi',
  hinglish: 'hi',
  ur: 'ur',
  urdu: 'ur',
  es: 'es',
  spa: 'es',
  spanish: 'es',
  fr: 'fr',
  fre: 'fr',
  french: 'fr',
  de: 'de',
  ger: 'de',
  german: 'de',
  ar: 'ar',
  ara: 'ar',
  arabic: 'ar',
  ru: 'ru',
  rus: 'ru',
  russian: 'ru',
  ja: 'ja',
  jp: 'ja',
  jpn: 'ja',
  japanese: 'ja',
  ko: 'ko',
  kor: 'ko',
  korean: 'ko',
  zh: 'zh-CN',
  cn: 'zh-CN',
  'zh-cn': 'zh-CN',
  'zh-tw': 'zh-TW',
  chinese: 'zh-CN',
  mandarin: 'zh-CN',
  pt: 'pt',
  por: 'pt',
  portuguese: 'pt',
  it: 'it',
  ita: 'it',
  italian: 'it',
  tr: 'tr',
  tur: 'tr',
  turkish: 'tr',
  bn: 'bn',
  ben: 'bn',
  bengali: 'bn',
  bangla: 'bn',
  pa: 'pa',
  pan: 'pa',
  punjabi: 'pa',
  ta: 'ta',
  tam: 'ta',
  tamil: 'ta',
  te: 'te',
  tel: 'te',
  telugu: 'te',
  mr: 'mr',
  mar: 'mr',
  marathi: 'mr',
  gu: 'gu',
  guj: 'gu',
  gujarati: 'gu',
  kn: 'kn',
  kan: 'kn',
  kannada: 'kn',
  ml: 'ml',
  mal: 'ml',
  malayalam: 'ml',
  ne: 'ne',
  nep: 'ne',
  nepali: 'ne',
  id: 'id',
  ind: 'id',
  indonesian: 'id',
  vi: 'vi',
  vie: 'vi',
  vietnamese: 'vi',
  th: 'th',
  tha: 'th',
  thai: 'th',
  fa: 'fa',
  per: 'fa',
  persian: 'fa',
  farsi: 'fa',
  nl: 'nl',
  dutch: 'nl',
  pl: 'pl',
  polish: 'pl',
  uk: 'uk',
  ukrainian: 'uk',
  sv: 'sv',
  swedish: 'sv',
  el: 'el',
  greek: 'el',
  he: 'he',
  hebrew: 'he',
  iw: 'he',
};

const VALID_ISO_CODES = new Set<string>([
  'af', 'sq', 'am', 'ar', 'hy', 'az', 'eu', 'be', 'bn', 'bs', 'bg', 'ca', 'ceb',
  'zh', 'zh-CN', 'zh-TW', 'co', 'hr', 'cs', 'da', 'nl', 'en', 'eo', 'et', 'fi',
  'fr', 'fy', 'gl', 'ka', 'de', 'el', 'gu', 'ht', 'ha', 'haw', 'he', 'iw', 'hi',
  'hmn', 'hu', 'is', 'ig', 'id', 'ga', 'it', 'ja', 'jv', 'kn', 'kk', 'km', 'rw',
  'ko', 'ku', 'ky', 'lo', 'la', 'lv', 'lt', 'lb', 'mk', 'mg', 'ms', 'ml', 'mt',
  'mi', 'mr', 'mn', 'my', 'ne', 'no', 'ny', 'or', 'ps', 'fa', 'pl', 'pt', 'pa',
  'ro', 'ru', 'sm', 'gd', 'sr', 'st', 'sn', 'sd', 'si', 'sk', 'sl', 'so', 'es',
  'su', 'sw', 'sv', 'tl', 'tg', 'ta', 'tt', 'te', 'th', 'tr', 'tk', 'uk', 'ur',
  'ug', 'uz', 'vi', 'cy', 'xh', 'yi', 'yo', 'zu',
]);

// Common English words that overlap with ISO-639-1 codes should only match when prefixed (to:it) or used standalone on reply
const AMBIGUOUS_MULTIWORD_STOPWORDS = new Set<string>([
  'it', 'is', 'am', 'or', 'so', 'no', 'he', 'my', 'be', 'id', 'ha',
]);

const LANGUAGE_DISPLAY_NAMES: Record<string, string> = {
  en: 'English',
  hi: 'Hindi',
  ur: 'Urdu',
  es: 'Spanish',
  fr: 'French',
  de: 'German',
  ar: 'Arabic',
  ru: 'Russian',
  ja: 'Japanese',
  ko: 'Korean',
  zh: 'Chinese',
  'zh-cn': 'Chinese (Simplified)',
  'zh-tw': 'Chinese (Traditional)',
  pt: 'Portuguese',
  it: 'Italian',
  tr: 'Turkish',
  bn: 'Bengali',
  pa: 'Punjabi',
  ta: 'Tamil',
  te: 'Telugu',
  mr: 'Marathi',
  gu: 'Gujarati',
  kn: 'Kannada',
  ml: 'Malayalam',
  ne: 'Nepali',
  id: 'Indonesian',
  vi: 'Vietnamese',
  th: 'Thai',
  fa: 'Persian',
  nl: 'Dutch',
  pl: 'Polish',
  uk: 'Ukrainian',
  sv: 'Swedish',
  el: 'Greek',
  he: 'Hebrew',
  hinglish: 'Hinglish',
  auto: 'Auto-Detected',
};

const QUICK_TARGET_BUTTONS: ReadonlyArray<{ code: string; label: string }> = [
  { code: 'hi', label: '🇮🇳 Hindi' },
  { code: 'en', label: '🇬🇧 English' },
  { code: 'es', label: '🇪🇸 Spanish' },
  { code: 'fr', label: '🇫🇷 French' },
  { code: 'de', label: '🇩🇪 German' },
  { code: 'ar', label: '🇦🇪 Arabic' },
  { code: 'ja', label: '🇯🇵 Japanese' },
  { code: 'ru', label: '🇷🇺 Russian' },
];

interface CachedTranslationPayload {
  sourceText: string;
  createdAt: number;
}

const recentTranslationCache = new Map<string, CachedTranslationPayload>();
const MAX_TRANSLATION_CACHE = 400;

function storeTranslationPayload(sourceText: string): string {
  const token = crypto.randomBytes(4).toString('hex');
  if (recentTranslationCache.size >= MAX_TRANSLATION_CACHE) {
    const oldestKey = recentTranslationCache.keys().next().value;
    if (oldestKey) recentTranslationCache.delete(oldestKey);
  }
  recentTranslationCache.set(token, { sourceText, createdAt: Date.now() });
  return token;
}

export function formatLanguageDisplayName(codeOrName?: string | null): string {
  const raw = String(codeOrName || '').trim();
  if (!raw) return 'Auto';
  const lower = raw.toLowerCase();
  if (LANGUAGE_DISPLAY_NAMES[lower]) return LANGUAGE_DISPLAY_NAMES[lower];
  const resolvedCode = resolveTranslationLangCode(raw);
  if (resolvedCode && LANGUAGE_DISPLAY_NAMES[resolvedCode.toLowerCase()]) {
    return LANGUAGE_DISPLAY_NAMES[resolvedCode.toLowerCase()];
  }
  try {
    const display = new Intl.DisplayNames(['en'], { type: 'language' });
    const formatted = display.of(resolvedCode || lower);
    if (formatted) return formatted;
  } catch {
    // Ignore Intl errors for non-standard tags
  }
  return raw.charAt(0).toUpperCase() + raw.slice(1);
}

export function resolveTranslationLangCode(token?: string): string | null {
  if (!token) return null;
  let stripped = token.trim().toLowerCase();
  if (stripped.startsWith('to:')) stripped = stripped.slice(3);
  else if (stripped.startsWith('lang:')) stripped = stripped.slice(5);
  const clean = stripped.replace(/[^a-z-]/g, '');
  if (!clean) return null;
  if (LANGUAGE_ALIASES[clean]) return LANGUAGE_ALIASES[clean];
  if (VALID_ISO_CODES.has(clean)) return clean;
  for (const code of VALID_ISO_CODES) {
    if (code.toLowerCase() === clean) return code;
  }
  return null;
}

export function extractTranslateTargetAndText(params: {
  args: string[];
  rawArgsText: string;
  replyText?: string;
}): {
  explicitLang: boolean;
  targetLang: string;
  sourceText: string;
} {
  const replyClean = (params.replyText || '').trim();
  const rawClean = (params.rawArgsText || '').trim();
  const firstToken = params.args[0] || '';
  const hasExplicitPrefix = /^(?:to:|lang:)/i.test(firstToken);
  const resolvedFirst = resolveTranslationLangCode(firstToken);
  const firstLower = firstToken.trim().toLowerCase();
  const isAmbiguous = !hasExplicitPrefix && AMBIGUOUS_MULTIWORD_STOPWORDS.has(firstLower);

  // Case 1: /tr <valid_lang> <text>
  if (resolvedFirst && params.args.length > 1 && !isAmbiguous) {
    const rest = rawClean.slice(firstToken.length).trim();
    return {
      explicitLang: true,
      targetLang: resolvedFirst,
      sourceText: rest || replyClean,
    };
  }

  // Case 2: /tr <valid_lang> replying to a message
  if (resolvedFirst && params.args.length === 1 && replyClean) {
    return {
      explicitLang: true,
      targetLang: resolvedFirst,
      sourceText: replyClean,
    };
  }

  // Case 3: /tr <text without lang code> or plain /tr on reply
  const srcText = rawClean || replyClean;
  return {
    explicitLang: false,
    targetLang: 'en',
    sourceText: srcText,
  };
}

function sanitizeTranslationError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err || '');
  const scrubbed = raw
    .replace(/AIza[0-9A-Za-z_-]{10,}/g, '[REDACTED_KEY]')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/([?&](?:key|api_key|token|auth)=)[^&\s]+/gi, '$1[REDACTED]');
  return sanitizeTelegramErrorReason(scrubbed, 'Translation provider error');
}

function protectSpecialTokens(text: string): {
  protectedText: string;
  restore: (translated: string) => string;
} {
  const tokens: string[] = [];
  const register = (value: string): string => {
    const idx = tokens.length;
    tokens.push(value);
    return `[[TGTK_${idx}]]`;
  };

  // Preserve URLs first so @ inside URLs is untouched
  let masked = text.replace(/\b(?:https?:\/\/|t\.me\/)[^\s<>()]+/gi, (m) => register(m));
  // Preserve Telegram @usernames
  masked = masked.replace(/(^|[\s([{"'])((?:@[A-Za-z0-9_]{3,32}))\b/g, (_all, pre, mention) => {
    return `${pre}${register(mention)}`;
  });

  const restore = (translated: string): string => {
    if (tokens.length === 0) return translated;
    let out = translated.replace(/\[\[\s*TGTK_(\d+)\s*\]\]/gi, (match, numStr) => {
      const idx = Number(numStr);
      return Number.isInteger(idx) && tokens[idx] !== undefined ? tokens[idx] : match;
    });
    // Ensure any dropped @mention or URL isn't lost if model modified bracket style
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      if (!out.includes(token)) {
        out = out.replace(new RegExp(`TGTK[_\\s-]*${i}`, 'gi'), token);
      }
    }
    return out;
  };

  return { protectedText: masked, restore };
}

function splitTextIntoChunks(text: string, maxLen = CHUNK_CHAR_LIMIT): string[] {
  const trimmed = text.trim();
  if (trimmed.length <= maxLen) return [trimmed];

  const chunks: string[] = [];
  const paragraphs = trimmed.split(/\n{2,}/);
  let current = '';

  const pushCurrent = () => {
    if (current.trim()) chunks.push(current.trim());
    current = '';
  };

  for (const para of paragraphs) {
    if (para.length > maxLen) {
      pushCurrent();
      const lines = para.split('\n');
      for (const line of lines) {
        if (line.length > maxLen) {
          let remaining = line;
          while (remaining.length > maxLen) {
            let cut = remaining.lastIndexOf(' ', maxLen);
            if (cut < Math.floor(maxLen * 0.5)) cut = maxLen;
            chunks.push(remaining.slice(0, cut).trim());
            remaining = remaining.slice(cut).trim();
          }
          if (remaining) current = remaining;
        } else if ((current ? current.length + 1 : 0) + line.length <= maxLen) {
          current = current ? `${current}\n${line}` : line;
        } else {
          pushCurrent();
          current = line;
        }
      }
      pushCurrent();
    } else if ((current ? current.length + 2 : 0) + para.length <= maxLen) {
      current = current ? `${current}\n\n${para}` : para;
    } else {
      pushCurrent();
      current = para;
    }
  }
  pushCurrent();

  return chunks.length > 0 ? chunks : [trimmed.slice(0, maxLen)];
}

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${Math.round(ms / 1000)}s`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isTransientError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    msg.includes('429') ||
    msg.includes('500') ||
    msg.includes('502') ||
    msg.includes('503') ||
    msg.includes('504') ||
    msg.includes('timed out') ||
    msg.includes('timeout') ||
    msg.includes('econnreset') ||
    msg.includes('fetch failed') ||
    msg.includes('network')
  );
}

interface ProviderTranslationResult {
  translated: string;
  detectedSourceLang: string | null;
  provider: string;
}

async function translateSingleChunkViaGemini(
  chunk: string,
  targetLangCode: string,
  apiKey: string
): Promise<{ ok: true; data: ProviderTranslationResult } | { ok: false; error: string }> {
  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  const targetDisplay = formatLanguageDisplayName(targetLangCode);
  const systemInstruction = [
    `You are a precise multilingual translator.`,
    `Translate the user's input accurately into ${targetDisplay} (language code: "${targetLangCode}").`,
    `Rules:`,
    `1. Detect the source language naturally and return its English name in detectedSourceLang (e.g., "English", "Hindi", "Hinglish", "Spanish", "French", "Arabic", "Japanese") and ISO code in detectedSourceCode (e.g., "en", "hi", "es").`,
    `2. If the input is Romanized Hindi/Hinglish and target is "en", translate its natural meaning into clear English. If target is "hi", write natural Devanagari Hindi.`,
    `3. Preserve ALL emojis, line breaks, indentation, bullet points, numbers, and ALL placeholder tokens like [[TGTK_0]], [[TGTK_1]] identically without altering or translating them.`,
    `4. Return ONLY valid JSON matching the schema. Never include explanations, notes, or apologies inside translatedText.`,
  ].join('\n');

  let lastError = 'Gemini translation failed';

  for (const model of GEMINI_TRANSLATE_MODELS) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const response = await withTimeout(
          ai.models.generateContent({
            model,
            contents: chunk,
            config: {
              systemInstruction,
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  detectedSourceLang: {
                    type: Type.STRING,
                    description: 'Human-readable name of the detected source language in English.',
                  },
                  detectedSourceCode: {
                    type: Type.STRING,
                    description: 'Short ISO 639-1 language code of the detected source language.',
                  },
                  translatedText: {
                    type: Type.STRING,
                    description: 'Accurate translation preserving emojis, formatting, newlines, and [[TGTK_n]] tokens.',
                  },
                },
                required: ['detectedSourceLang', 'translatedText'],
              },
              ...(model === 'gemini-3.5-flash-lite'
                ? { thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL } }
                : { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }),
            },
          }),
          TRANSLATION_TIMEOUT_MS,
          `Gemini (${model})`
        );

        const rawJson = (response.text || '').trim();
        if (!rawJson) {
          lastError = `Empty response from ${model}`;
          continue;
        }
        let parsed: {
          detectedSourceLang?: string;
          detectedSourceCode?: string;
          translatedText?: string;
        } | null = null;
        try {
          parsed = JSON.parse(rawJson);
        } catch {
          const jsonMatch = rawJson.match(/\{[\s\S]*\}/);
          if (jsonMatch) {
            parsed = JSON.parse(jsonMatch[0]);
          }
        }
        const out = parsed?.translatedText?.trim();
        if (!out) {
          lastError = `Missing translatedText from ${model}`;
          continue;
        }
        const srcLabel =
          parsed?.detectedSourceLang?.trim() ||
          (parsed?.detectedSourceCode ? formatLanguageDisplayName(parsed.detectedSourceCode) : null);

        return {
          ok: true,
          data: {
            translated: out,
            detectedSourceLang: srcLabel,
            provider: `gemini:${model}`,
          },
        };
      } catch (err) {
        lastError = sanitizeTranslationError(err);
        if (attempt === 0 && isTransientError(err)) {
          await sleep(450);
          continue;
        }
        break;
      }
    }
  }

  return { ok: false, error: lastError };
}

async function translateViaGoogleCloudV2(
  text: string,
  targetLang: string
): Promise<{ ok: true; data: ProviderTranslationResult } | { ok: false; error: string }> {
  const key = process.env.GOOGLE_TRANSLATE_API_KEY?.trim();
  if (!key) return { ok: false, error: 'GOOGLE_TRANSLATE_API_KEY not configured' };

  try {
    const res = await fetch('https://translation.googleapis.com/language/translate/v2', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': key,
      },
      body: JSON.stringify({
        q: text,
        target: targetLang,
        format: 'text',
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      return { ok: false, error: `Google Cloud Translate HTTP ${res.status}` };
    }
    const payload = (await res.json()) as {
      data?: { translations?: Array<{ translatedText?: string; detectedSourceLanguage?: string }> };
    };
    const item = payload?.data?.translations?.[0];
    const out = item?.translatedText?.trim();
    if (!out) return { ok: false, error: 'Google Cloud Translate returned empty text' };
    return {
      ok: true,
      data: {
        translated: out,
        detectedSourceLang: item?.detectedSourceLanguage
          ? formatLanguageDisplayName(item.detectedSourceLanguage)
          : null,
        provider: 'google-cloud-v2',
      },
    };
  } catch (err) {
    return { ok: false, error: sanitizeTranslationError(err) };
  }
}

async function translateViaDeepL(
  text: string,
  targetLang: string
): Promise<{ ok: true; data: ProviderTranslationResult } | { ok: false; error: string }> {
  const key = process.env.DEEPL_API_KEY?.trim();
  if (!key) return { ok: false, error: 'DEEPL_API_KEY not configured' };

  const baseUrl = key.endsWith(':fx')
    ? 'https://api-free.deepl.com/v2/translate'
    : 'https://api.deepl.com/v2/translate';
  const normalizedTarget = targetLang.toUpperCase().replace('ZH-CN', 'ZH-HANS').replace('ZH-TW', 'ZH-HANT');

  try {
    const res = await fetch(baseUrl, {
      method: 'POST',
      headers: {
        Authorization: `DeepL-Auth-Key ${key}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        text: [text],
        target_lang: normalizedTarget,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      return { ok: false, error: `DeepL HTTP ${res.status}` };
    }
    const payload = (await res.json()) as {
      translations?: Array<{ text?: string; detected_source_language?: string }>;
    };
    const item = payload?.translations?.[0];
    const out = item?.text?.trim();
    if (!out) return { ok: false, error: 'DeepL returned empty translation' };
    return {
      ok: true,
      data: {
        translated: out,
        detectedSourceLang: item?.detected_source_language
          ? formatLanguageDisplayName(item.detected_source_language)
          : null,
        provider: 'deepl',
      },
    };
  } catch (err) {
    return { ok: false, error: sanitizeTranslationError(err) };
  }
}

async function translateViaLibreTranslate(
  text: string,
  targetLang: string
): Promise<{ ok: true; data: ProviderTranslationResult } | { ok: false; error: string }> {
  const baseUrl = process.env.LIBRETRANSLATE_URL?.trim();
  if (!baseUrl) return { ok: false, error: 'LIBRETRANSLATE_URL not configured' };

  try {
    const endpoint = `${baseUrl.replace(/\/+$/, '')}/translate`;
    const apiKey = process.env.LIBRETRANSLATE_API_KEY?.trim();
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        q: text,
        source: 'auto',
        target: targetLang.split('-')[0],
        format: 'text',
        ...(apiKey ? { api_key: apiKey } : {}),
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return { ok: false, error: `LibreTranslate HTTP ${res.status}` };
    const data = (await res.json()) as {
      translatedText?: string;
      detectedLanguage?: { language?: string };
    };
    const out = data?.translatedText?.trim();
    if (!out) return { ok: false, error: 'LibreTranslate returned empty translation' };
    return {
      ok: true,
      data: {
        translated: out,
        detectedSourceLang: data?.detectedLanguage?.language
          ? formatLanguageDisplayName(data.detectedLanguage.language)
          : null,
        provider: 'libretranslate',
      },
    };
  } catch (err) {
    return { ok: false, error: sanitizeTranslationError(err) };
  }
}

async function translateViaGoogleGtxLastResort(
  text: string,
  targetLang: string
): Promise<{ ok: true; data: ProviderTranslationResult } | { ok: false; error: string }> {
  try {
    const url = new URL('https://translate.googleapis.com/translate_a/single');
    url.searchParams.set('client', 'gtx');
    url.searchParams.set('sl', 'auto');
    url.searchParams.set('tl', targetLang);
    url.searchParams.set('dt', 't');
    url.searchParams.set('q', text.slice(0, 1500));

    const res = await fetch(url.toString(), {
      headers: {
        'User-Agent': 'Mozilla/5.0',
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) return { ok: false, error: `Google GTX HTTP ${res.status}` };
    const ctype = res.headers.get('content-type') || '';
    if (!ctype.includes('json') && !ctype.includes('javascript')) {
      return { ok: false, error: 'Google GTX returned non-JSON response' };
    }
    const data = (await res.json()) as unknown[];
    if (!Array.isArray(data) || !Array.isArray(data[0])) {
      return { ok: false, error: 'Google GTX invalid payload' };
    }
    const segments = data[0] as Array<[string?, ...unknown[]]>;
    const translated = segments
      .map((seg) => (Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : ''))
      .join('')
      .trim();
    if (!translated) return { ok: false, error: 'Google GTX returned empty translation' };
    const rawCode = typeof data[2] === 'string' ? data[2] : null;
    return {
      ok: true,
      data: {
        translated,
        detectedSourceLang: rawCode ? formatLanguageDisplayName(rawCode) : null,
        provider: 'google-gtx',
      },
    };
  } catch (err) {
    return { ok: false, error: sanitizeTranslationError(err) };
  }
}

async function runTranslationProviders(
  text: string,
  targetLang: string
): Promise<{ ok: true; data: ProviderTranslationResult } | { ok: false; error: string }> {
  const errors: string[] = [];
  const { protectedText, restore } = protectSpecialTokens(text);
  const chunks = splitTextIntoChunks(protectedText, CHUNK_CHAR_LIMIT);

  // 1. Primary Provider: Official Gemini API (@google/genai)
  const geminiKey = process.env.GEMINI_API_KEY?.trim();
  if (geminiKey) {
    const translatedChunks: string[] = [];
    let detectedSource: string | null = null;
    let providerName = 'gemini';
    let chunkFailed = false;

    for (const chunk of chunks) {
      const res = await translateSingleChunkViaGemini(chunk, targetLang, geminiKey);
      if (!res.ok) {
        errors.push(res.error);
        chunkFailed = true;
        break;
      }
      if (!detectedSource && res.data.detectedSourceLang) {
        detectedSource = res.data.detectedSourceLang;
      }
      providerName = res.data.provider;
      translatedChunks.push(res.data.translated);
    }

    if (!chunkFailed && translatedChunks.length > 0) {
      const joined = restore(translatedChunks.join('\n\n')).trim();
      if (joined) {
        return {
          ok: true,
          data: {
            translated: joined,
            detectedSourceLang: detectedSource,
            provider: providerName,
          },
        };
      }
    }
  } else {
    errors.push('GEMINI_API_KEY is not configured');
  }

  // 2. Configured Secondary Providers (only if genuinely configured in environment)
  if (process.env.GOOGLE_TRANSLATE_API_KEY?.trim()) {
    const cloudChunks: string[] = [];
    let detectedSource: string | null = null;
    let failed = false;
    for (const chunk of chunks) {
      const res = await translateViaGoogleCloudV2(chunk, targetLang);
      if (!res.ok) {
        errors.push(res.error);
        failed = true;
        break;
      }
      if (!detectedSource && res.data.detectedSourceLang) detectedSource = res.data.detectedSourceLang;
      cloudChunks.push(res.data.translated);
    }
    if (!failed && cloudChunks.length > 0) {
      return {
        ok: true,
        data: {
          translated: restore(cloudChunks.join('\n\n')).trim(),
          detectedSourceLang: detectedSource,
          provider: 'google-cloud-v2',
        },
      };
    }
  }

  if (process.env.DEEPL_API_KEY?.trim()) {
    const res = await translateViaDeepL(protectedText, targetLang);
    if (res.ok) {
      return {
        ok: true,
        data: {
          ...res.data,
          translated: restore(res.data.translated).trim(),
        },
      };
    }
    errors.push(res.error);
  }

  if (process.env.LIBRETRANSLATE_URL?.trim()) {
    const res = await translateViaLibreTranslate(protectedText, targetLang);
    if (res.ok) {
      return {
        ok: true,
        data: {
          ...res.data,
          translated: restore(res.data.translated).trim(),
        },
      };
    }
    errors.push(res.error);
  }

  // 3. Last-resort fallback only if Gemini + configured providers failed
  const gtx = await translateViaGoogleGtxLastResort(protectedText, targetLang);
  if (gtx.ok) {
    return {
      ok: true,
      data: {
        ...gtx.data,
        translated: restore(gtx.data.translated).trim(),
      },
    };
  }
  errors.push(gtx.error);

  const uniqueReasons = Array.from(new Set(errors.filter(Boolean))).slice(0, 2);
  return {
    ok: false,
    error: uniqueReasons.length > 0
      ? `Translation failed (${uniqueReasons.join('; ')}).`
      : 'Translation providers did not return a valid translation.',
  };
}

export async function translateTextSmart(params: {
  sourceText: string;
  targetLang: string;
  explicitLang: boolean;
}): Promise<{
  ok: boolean;
  translated?: string;
  targetLang: string;
  targetLangName?: string;
  detectedSourceLang?: string | null;
  provider?: string;
  error?: string;
}> {
  const srcRaw = params.sourceText.trim();
  if (!srcRaw) {
    return { ok: false, targetLang: params.targetLang, error: 'No text provided to translate.' };
  }
  const src = srcRaw.slice(0, MAX_TRANSLATION_INPUT_CHARS);

  let effectiveTarget = resolveTranslationLangCode(params.targetLang) || params.targetLang || 'en';
  let result = await runTranslationProviders(src, effectiveTarget);

  if (!result.ok) {
    return {
      ok: false,
      targetLang: effectiveTarget,
      error: result.error,
    };
  }

  // If no explicit target language was requested and input is already English (defaulting to 'en' returned identical text),
  // automatically translate English -> Hindi so `/tr <english phrase>` always gives a real useful translation.
  const detectedLower = (result.data.detectedSourceLang || '').toLowerCase();
  if (
    !params.explicitLang &&
    effectiveTarget === 'en' &&
    (detectedLower === 'english' ||
      detectedLower === 'en' ||
      result.data.translated.toLowerCase() === src.toLowerCase())
  ) {
    const hiResult = await runTranslationProviders(src, 'hi');
    if (hiResult.ok && hiResult.data.translated.toLowerCase() !== src.toLowerCase()) {
      result = hiResult;
      effectiveTarget = 'hi';
    }
  }

  return {
    ok: true,
    translated: result.data.translated,
    targetLang: effectiveTarget,
    targetLangName: formatLanguageDisplayName(effectiveTarget),
    detectedSourceLang: result.data.detectedSourceLang || 'Auto',
    provider: result.data.provider,
  };
}

export function formatKawaiiTranslationMessage(params: {
  originalText: string;
  translatedText: string;
  detectedSourceLang?: string | null;
  targetLang: string;
}): string {
  const srcLabel = formatLanguageDisplayName(params.detectedSourceLang || 'Auto');
  const tgtLabel = formatLanguageDisplayName(params.targetLang);

  // If combined content is very large for Telegram's 4096 limit, keep full translation priority and cap original excerpt cleanly
  const cleanOriginal = params.originalText.trim();
  const cleanTranslated = params.translatedText.trim();
  const maxOrigPreview = cleanTranslated.length > 2200 ? 600 : 1400;
  const displayOriginal =
    cleanOriginal.length > maxOrigPreview
      ? `${cleanOriginal.slice(0, maxOrigPreview).trimEnd()}…`
      : cleanOriginal;

  const msg = [
    '<blockquote>',
    '╭━━━〔 ୨୧ KRISH GROUP ୨୧ 〕━━━╮',
    '',
    '🌐 <b>Translation completed successfully.</b>',
    '',
    `<b>Original:</b> ${escapeReplyHtml(displayOriginal)}`,
    '',
    `<b>Translated:</b> ${escapeReplyHtml(cleanTranslated)}`,
    '',
    `<b>Language:</b> ${escapeReplyHtml(srcLabel)} → ${escapeReplyHtml(tgtLabel)}`,
    '',
    '╰━━━━━━━━━━━━━━━━━━━━╯',
    KAWAII_FOOTER,
    '</blockquote>',
  ].join('\n');

  return enforceTelegramHtmlLimit(msg);
}

export function formatKawaiiTranslationError(reason: string): string {
  const safeReason = sanitizeTranslationError(reason || 'Translation failed.');
  return enforceTelegramHtmlLimit(
    [
      '<blockquote>',
      '╭━━━〔 ୨୧ KRISH GROUP ୨୧ 〕━━━╮',
      '',
      '⚠️ <b>Translation could not be completed.</b>',
      '',
      `<b>Reason:</b> ${escapeReplyHtml(safeReason)}`,
      '',
      '<b>Usage:</b> <code>/tr hi Hello everyone</code> or reply to any message with <code>/tr en</code>.',
      '',
      '╰━━━━━━━━━━━━━━━━━━━━╯',
      KAWAII_FOOTER,
      '</blockquote>',
    ].join('\n')
  );
}

export function buildTranslationTargetKeyboard(params: {
  sourceText: string;
  currentTargetLang: string;
}): {
  inline_keyboard: Array<Array<{ text: string; callback_data: string }>>;
} {
  const token = storeTranslationPayload(params.sourceText.slice(0, MAX_TRANSLATION_INPUT_CHARS));
  const cur = params.currentTargetLang.toLowerCase();
  const row1: Array<{ text: string; callback_data: string }> = [];
  const row2: Array<{ text: string; callback_data: string }> = [];

  for (let i = 0; i < QUICK_TARGET_BUTTONS.length; i++) {
    const btn = QUICK_TARGET_BUTTONS[i];
    const activePrefix = btn.code.toLowerCase() === cur ? '✓ ' : '';
    const buttonObj = {
      text: `${activePrefix}${btn.label}`,
      callback_data: `tr:to:${btn.code}:${token}`,
    };
    if (i < 4) row1.push(buttonObj);
    else row2.push(buttonObj);
  }

  return {
    inline_keyboard: [row1, row2],
  };
}

function extractOriginalFromTelegramCardText(msgText?: string): string | null {
  if (!msgText) return null;
  const match = msgText.match(/Original:\s*([\s\S]*?)\n\s*\nTranslated:/i);
  if (match && match[1]?.trim()) {
    return match[1].trim();
  }
  return null;
}

export async function handleTranslationCallbackQuery(
  callback: TelegramCallbackQuery
): Promise<{ handled: boolean; reason: string }> {
  const data = callback.data || '';
  if (!data.startsWith('tr:')) {
    return { handled: false, reason: 'not_translation_callback' };
  }

  const chatId = callback.message?.chat.id;
  const messageId = callback.message?.message_id;

  const parts = data.split(':');
  const action = parts[1];

  if (action === 'help') {
    await answerTelegramCallbackQuery(
      callback.id,
      'Send /tr <lang> <text> or reply to any message with /tr <lang>.',
      false
    );
    return { handled: true, reason: 'tr_help_toast' };
  }

  if (action !== 'to') {
    await answerTelegramCallbackQuery(callback.id, 'Unsupported translation button.', false);
    return { handled: true, reason: 'tr_unknown_action' };
  }

  const rawLang = parts[2] || 'en';
  const token = parts[3] || '';
  const targetLang = resolveTranslationLangCode(rawLang) || 'en';

  const cached = token ? recentTranslationCache.get(token) : undefined;
  const callbackMsgText = (callback.message as { text?: string } | undefined)?.text;
  const sourceText =
    cached?.sourceText ||
    extractOriginalFromTelegramCardText(callbackMsgText) ||
    '';

  if (!sourceText) {
    await answerTelegramCallbackQuery(
      callback.id,
      'Original message text is too old. Please send /tr again.',
      true
    );
    return { handled: true, reason: 'tr_source_missing' };
  }

  const res = await translateTextSmart({
    sourceText,
    targetLang,
    explicitLang: true,
  });

  if (!res.ok || !res.translated) {
    const errReason = res.error || 'Translation temporarily unavailable.';
    await answerTelegramCallbackQuery(callback.id, errReason.slice(0, 190), true);
    return { handled: true, reason: 'tr_callback_failed' };
  }

  if (chatId && messageId) {
    const cardHtml = formatKawaiiTranslationMessage({
      originalText: sourceText,
      translatedText: res.translated,
      detectedSourceLang: res.detectedSourceLang,
      targetLang: res.targetLang,
    });
    const keyboard = buildTranslationTargetKeyboard({
      sourceText,
      currentTargetLang: res.targetLang,
    });
    await editTelegramMessageText({
      chatId,
      messageId,
      text: cardHtml,
      parseMode: 'HTML',
      replyMarkup: keyboard,
    });
  }

  await answerTelegramCallbackQuery(
    callback.id,
    `Translated to ${formatLanguageDisplayName(res.targetLang)} 🌐`,
    false
  );
  return { handled: true, reason: `tr_switched:${res.targetLang}` };
}
