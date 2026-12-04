import { GoogleGenAI } from '@google/genai';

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

export function resolveTranslationLangCode(token?: string): string | null {
  if (!token) return null;
  const clean = token.trim().toLowerCase().replace(/[^a-z-]/g, '');
  if (!clean) return null;
  if (LANGUAGE_ALIASES[clean]) return LANGUAGE_ALIASES[clean];
  if (VALID_ISO_CODES.has(clean)) return clean;
  // Handle case-normalized zh-cn / zh-tw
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
  const resolvedFirst = resolveTranslationLangCode(firstToken);

  // Case 1: /tr <valid_lang> <text>
  if (resolvedFirst && params.args.length > 1) {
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

async function translateViaGoogleGtx(
  text: string,
  targetLang: string
): Promise<{ translated: string; detectedSourceLang: string | null } | null> {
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
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) return null;
  const data = (await res.json()) as unknown[];
  if (!Array.isArray(data) || !Array.isArray(data[0])) return null;

  const segments = data[0] as Array<[string?, ...unknown[]]>;
  const translated = segments
    .map((seg) => (Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : ''))
    .join('')
    .trim();

  if (!translated) return null;
  const detectedSourceLang = typeof data[2] === 'string' ? data[2] : null;
  return { translated, detectedSourceLang };
}

async function translateViaGoogleClients5(
  text: string,
  targetLang: string
): Promise<{ translated: string; detectedSourceLang: string | null } | null> {
  const url = new URL('https://clients5.google.com/translate_a/t');
  url.searchParams.set('client', 'dict-chrome-ex');
  url.searchParams.set('sl', 'auto');
  url.searchParams.set('tl', targetLang);
  url.searchParams.set('q', text.slice(0, 1500));

  const res = await fetch(url.toString(), {
    headers: {
      'User-Agent': 'Mozilla/5.0',
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) return null;
  const data = (await res.json()) as unknown;
  if (Array.isArray(data)) {
    const first = data[0];
    if (Array.isArray(first) && typeof first[0] === 'string') {
      return {
        translated: first[0].trim(),
        detectedSourceLang: typeof first[1] === 'string' ? first[1] : null,
      };
    }
    if (typeof first === 'string' && first.trim()) {
      return { translated: first.trim(), detectedSourceLang: null };
    }
  }
  return null;
}

async function translateViaMyMemory(
  text: string,
  targetLang: string,
  sourceLangHint?: string | null
): Promise<{ translated: string; detectedSourceLang: string | null } | null> {
  const srcLang =
    sourceLangHint && sourceLangHint !== 'auto'
      ? sourceLangHint
      : /[\u0900-\u097F]/.test(text)
        ? 'hi'
        : targetLang === 'hi'
          ? 'en'
          : 'hi';

  if (srcLang === targetLang) return null;
  const url = new URL('https://api.mymemory.translated.net/get');
  url.searchParams.set('q', text.slice(0, 500));
  url.searchParams.set('langpair', `${srcLang}|${targetLang}`);

  const res = await fetch(url.toString(), {
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) return null;
  const data = (await res.json()) as {
    responseStatus?: number;
    responseData?: { translatedText?: string };
  };
  const out = data?.responseData?.translatedText?.trim();
  if (!out || data?.responseStatus === 403) return null;
  return { translated: out, detectedSourceLang: srcLang };
}

async function translateViaGeminiFallback(
  text: string,
  targetLang: string
): Promise<{ translated: string; detectedSourceLang: string | null } | null> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  try {
    const ai = new GoogleGenAI({ apiKey });
    const response = await ai.models.generateContent({
      model: 'gemini-2.5-flash',
      contents: `Translate the following text accurately into language code "${targetLang}". If the input is Romanized Hindi/Hinglish and target is "en", translate its natural meaning to clear English. Reply ONLY with the translated text:\n\n${text.slice(0, 1500)}`,
    });
    const out = (response.text || '').trim();
    if (!out) return null;
    return { translated: out, detectedSourceLang: null };
  } catch {
    return null;
  }
}

async function runTranslationProviders(
  text: string,
  targetLang: string
): Promise<{ translated: string; detectedSourceLang: string | null } | null> {
  const gtx = await translateViaGoogleGtx(text, targetLang).catch(() => null);
  if (gtx) return gtx;

  const c5 = await translateViaGoogleClients5(text, targetLang).catch(() => null);
  if (c5) return c5;

  const mm = await translateViaMyMemory(text, targetLang).catch(() => null);
  if (mm) return mm;

  const gem = await translateViaGeminiFallback(text, targetLang).catch(() => null);
  if (gem) return gem;

  return null;
}

export async function translateTextSmart(params: {
  sourceText: string;
  targetLang: string;
  explicitLang: boolean;
}): Promise<{
  ok: boolean;
  translated?: string;
  targetLang: string;
  detectedSourceLang?: string | null;
  error?: string;
}> {
  const src = params.sourceText.trim();
  if (!src) {
    return { ok: false, targetLang: params.targetLang, error: 'No text provided to translate.' };
  }

  let effectiveTarget = params.targetLang || 'en';
  let result = await runTranslationProviders(src, effectiveTarget);

  // If no explicit language was requested and the input is already in the default target language
  // (e.g. "/tr how are you" defaulted to "en" and returned identical text), auto-translate to Hindi.
  if (
    !params.explicitLang &&
    result &&
    effectiveTarget === 'en' &&
    (result.detectedSourceLang === 'en' ||
      result.translated.toLowerCase() === src.toLowerCase())
  ) {
    const hiResult = await runTranslationProviders(src, 'hi');
    if (hiResult && hiResult.translated.toLowerCase() !== src.toLowerCase()) {
      result = hiResult;
      effectiveTarget = 'hi';
    }
  }

  // If still identical because Romanized Hindi / colloquial phrase wasn't recognized as Hindi by GTX,
  // try Gemini fallback if available before returning best effort.
  if (
    result &&
    result.translated.toLowerCase() === src.toLowerCase() &&
    process.env.GEMINI_API_KEY?.trim()
  ) {
    const gem = await translateViaGeminiFallback(src, effectiveTarget);
    if (gem && gem.translated.toLowerCase() !== src.toLowerCase()) {
      result = gem;
    }
  }

  if (!result) {
    return {
      ok: false,
      targetLang: effectiveTarget,
      error: 'Translation service is temporarily unavailable. Please try again in a moment.',
    };
  }

  return {
    ok: true,
    translated: result.translated,
    targetLang: effectiveTarget,
    detectedSourceLang: result.detectedSourceLang,
  };
}
