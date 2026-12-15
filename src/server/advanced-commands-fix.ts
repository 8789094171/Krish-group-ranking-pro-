import crypto from 'crypto';
import { GoogleGenAI } from '@google/genai';
import { and, desc, eq, ilike, or } from 'drizzle-orm';
import sharp from 'sharp';
import { db } from '../db/index.ts';
import {
  groupFiles,
  groups,
  retainedMessages,
  systemSettings,
  videoItems,
} from '../db/schema.ts';
import { getActiveBotContext } from './bot-context.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import {
  formatBotCard,
  formatDurationCompact,
  formatKawaiiProcessingCard,
} from './bot-reply-formatter.ts';
import { isAuthorizedTelegramAdmin } from './broadcast.ts';
import type { BroadcastCommandMessage } from './broadcast-commands.ts';
import {
  extractRealUsageTokens,
  generateContentWithFallback,
  isGeminiApiKeyConfigured,
  recordAiUsageLog,
} from './ai-telemetry.ts';
import { executePicWorkOperation, PIC_WORK_MAX_FILE_BYTES } from './pic-work-bot.ts';
import {
  deleteTelegramMessage,
  downloadTelegramFileBuffer,
  getWebhookSecret,
  isPublicHttpsUrl,
  isTelegramChatAdministrator,
  sendTelegramAudio,
  sendTelegramChatAction,
  sendTelegramDocumentBuffer,
  sendTelegramMessage,
  sendTelegramPhoto,
} from './telegram.ts';

export const ADVANCED_MULTI_FEATURE_COMMANDS: ReadonlySet<string> = new Set([
  'image',
  'getdraw',
  'editimg',
  'rmbg',
  'see',
  'geminivision',
  'genvid',
  'gpt',
  'paal',
  'paalx',
  'claude',
  'web',
  'voice',
  'toast',
  'crypto',
  'cx',
  'xnews',
  'setcoin',
  'unsetcoin',
  'setchain',
  'vcnotify',
  'setlogger',
  'insta',
  'youtube',
  'facebook',
  'x',
  'snap',
  'tiktok',
  'news',
  'weather',
  'movie',
  'autotoast',
  'autosum',
  'encrypt',
  'decrypt',
]);

export interface AdvancedCommandResult {
  handled: boolean;
  replyText?: string;
  replyMarkup?: Record<string, unknown>;
  alreadySent?: boolean;
  alreadySentMessageId?: number;
}

interface AdvGroupConfig {
  coin?: string | null;
  chain?: string | null;
  vcNotify?: boolean;
  loggerChatId?: string | null;
  autoToastEnabled?: boolean;
  autoToastMessage?: string | null;
  autoSumEnabled?: boolean;
  updatedBy?: string | null;
  updatedAt?: string | null;
}

let cachedAiClient: GoogleGenAI | null = null;
let cachedTtsClient: GoogleGenAI | null = null;
let cachedKeyFingerprint = '';

function getSharedAiClient(): GoogleGenAI | null {
  if (!isGeminiApiKeyConfigured()) return null;
  const apiKey = process.env.GEMINI_API_KEY!.trim();
  if (!cachedAiClient || cachedKeyFingerprint !== apiKey) {
    cachedAiClient = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
    cachedTtsClient = new GoogleGenAI({
      apiKey,
      apiVersion: 'v1beta',
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
    cachedKeyFingerprint = apiKey;
  }
  return cachedAiClient;
}

function getSharedTtsClient(): GoogleGenAI | null {
  getSharedAiClient();
  return cachedTtsClient;
}

function getAdvConfigKey(chatId: number | string): string {
  return `adv_group_cfg:${String(chatId)}`;
}

async function getAdvGroupConfig(chatId: number | string): Promise<AdvGroupConfig> {
  const key = getAdvConfigKey(chatId);
  try {
    const [row] = await db
      .select()
      .from(systemSettings)
      .where(eq(systemSettings.settingKey, key))
      .limit(1);
    if (row?.settingValue && typeof row.settingValue === 'object') {
      return row.settingValue as AdvGroupConfig;
    }
  } catch {
    // Non-fatal read fallback
  }
  return {};
}

async function saveAdvGroupConfig(
  chatId: number | string,
  patch: Partial<AdvGroupConfig>,
  actorName: string
): Promise<AdvGroupConfig> {
  const key = getAdvConfigKey(chatId);
  const current = await getAdvGroupConfig(chatId);
  const next: AdvGroupConfig = {
    ...current,
    ...patch,
    updatedBy: actorName,
    updatedAt: new Date().toISOString(),
  };
  await db
    .insert(systemSettings)
    .values({
      settingKey: key,
      settingValue: next as Record<string, unknown>,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: systemSettings.settingKey,
      set: {
        settingValue: next as Record<string, unknown>,
        updatedAt: new Date(),
      },
    });
  return next;
}

async function canModifyGroupConfig(msg: BroadcastCommandMessage): Promise<{ allowed: boolean; reason?: string }> {
  const isGroup = msg.chat.type === 'group' || msg.chat.type === 'supergroup';
  if (!isGroup) return { allowed: true };
  const userId = msg.from?.id;
  const plat = await isAuthorizedTelegramAdmin(userId, msg.from?.username).catch(() => ({
    authorized: false,
  }));
  if (plat.authorized) return { allowed: true };
  if (!userId) return { allowed: false, reason: 'Unable to verify sender identity.' };
  const tgAdmin = await isTelegramChatAdministrator(msg.chat.id, userId);
  if (tgAdmin.isAdmin) return { allowed: true };
  return {
    allowed: false,
    reason: 'Group Administrator or Platform Admin permission is required to modify this setting.',
  };
}

function extractTelegramReplyImageRef(msg: BroadcastCommandMessage): {
  fileId: string;
  kind: 'photo' | 'sticker' | 'document';
} | null {
  const target = (msg.reply_to_message || msg) as BroadcastCommandMessage & {
    photo?: Array<{ file_id: string; file_size?: number }>;
    sticker?: { file_id: string; is_animated?: boolean; is_video?: boolean };
    document?: { file_id: string; mime_type?: string };
  };
  if (Array.isArray(target.photo) && target.photo.length > 0) {
    return { fileId: target.photo[target.photo.length - 1].file_id, kind: 'photo' };
  }
  if (target.sticker && !target.sticker.is_animated && !target.sticker.is_video) {
    return { fileId: target.sticker.file_id, kind: 'sticker' };
  }
  if (target.document && target.document.mime_type?.startsWith('image/')) {
    return { fileId: target.document.file_id, kind: 'document' };
  }
  return null;
}

function extractRepliedText(msg: BroadcastCommandMessage): string {
  const reply = msg.reply_to_message as { text?: string; caption?: string } | undefined;
  return (reply?.text || reply?.caption || '').trim();
}

function markdownToBasicHtml(input: string): string {
  let s = escapeHtml(input.trim());
  // Convert **bold** and `code` cleanly after escaping HTML
  s = s.replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>');
  s = s.replace(/`([^`\n]+)`/g, '<code>$1</code>');
  if (s.length > 3600) {
    s = `${s.slice(0, 3550)}…`;
  }
  return s;
}

function extractGroundingLinks(response: unknown): Array<{ title: string; uri: string }> {
  const r = response as {
    candidates?: Array<{
      groundingMetadata?: {
        groundingChunks?: Array<{ web?: { uri?: string; title?: string } }>;
      };
    }>;
  };
  const chunks = r?.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
  const seen = new Set<string>();
  const links: Array<{ title: string; uri: string }> = [];
  for (const c of chunks) {
    const uri = c.web?.uri?.trim();
    if (!uri || !isPublicHttpsUrl(uri) || seen.has(uri)) continue;
    seen.add(uri);
    links.push({
      title: (c.web?.title || uri).trim().slice(0, 65),
      uri,
    });
    if (links.length >= 4) break;
  }
  return links;
}

async function runWithProcessingNotice<T>(
  chatId: number | string,
  taskLabel: string,
  detail: string,
  work: () => Promise<T>
): Promise<T> {
  const statusMsg = await sendTelegramMessage({
    chatId,
    parseMode: 'HTML',
    text: formatKawaiiProcessingCard({ task: taskLabel, details: detail }),
  }).catch(() => ({ ok: false as const }));
  try {
    return await work();
  } finally {
    if (statusMsg.ok && 'messageId' in statusMsg && statusMsg.messageId) {
      await deleteTelegramMessage({
        chatId,
        messageId: statusMsg.messageId,
      }).catch(() => {});
    }
  }
}

function formatGroundingFooter(links: Array<{ title: string; uri: string }>): string {
  if (links.length === 0) return '';
  return (
    '\n\n<b>Sources:</b>\n' +
    links
      .map((l, idx) => `${idx + 1}. <a href="${escapeHtml(l.uri)}">${escapeHtml(l.title)}</a>`)
      .join('\n')
  );
}

function isPaidOrQuotaError(msg: string): boolean {
  const lower = msg.toLowerCase();
  return (
    lower.includes('429') ||
    lower.includes('resource_exhausted') ||
    lower.includes('quota') ||
    lower.includes('403') ||
    lower.includes('permission_denied') ||
    lower.includes('billing') ||
    lower.includes('paid')
  );
}

function getCryptoEncryptionKey(passphrase?: string): Buffer {
  const baseSecret =
    getWebhookSecret() ||
    process.env.SESSION_SECRET ||
    process.env.SQL_DB_NAME ||
    'krish-group-ranking-pro-crypto-v1';
  const input = passphrase ? `${baseSecret}:${passphrase}` : baseSecret;
  return crypto.createHash('sha256').update(input).digest();
}

const COINGECKO_SYMBOL_MAP: Record<string, string> = {
  btc: 'bitcoin',
  eth: 'ethereum',
  sol: 'solana',
  ton: 'the-open-network',
  bnb: 'binancecoin',
  xrp: 'ripple',
  doge: 'dogecoin',
  ada: 'cardano',
  avax: 'avalanche-2',
  trx: 'tron',
  dot: 'polkadot',
  matic: 'polygon-ecosystem-token',
  pol: 'polygon-ecosystem-token',
  link: 'chainlink',
  ltc: 'litecoin',
  shib: 'shiba-inu',
  pepe: 'pepe',
  sui: 'sui',
  apt: 'aptos',
  arb: 'arbitrum',
  op: 'optimism',
  usdt: 'tether',
  usdc: 'usd-coin',
  not: 'notcoin',
  dogs: 'dogs-2',
  hmstr: 'hamster-kombat',
  uni: 'uniswap',
  atom: 'cosmos',
  near: 'near',
  xlm: 'stellar',
  bch: 'bitcoin-cash',
  etc: 'ethereum-classic',
  fil: 'filecoin',
  icp: 'internet-computer',
  inj: 'injective-protocol',
  sei: 'sei-network',
  render: 'render-token',
  fet: 'fetch-ai',
  wld: 'worldcoin-wld',
  bonk: 'bonk',
  floki: 'floki',
};

function formatUsd(val: number): string {
  if (!Number.isFinite(val)) return 'N/A';
  if (val >= 1000) return `$${val.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
  if (val >= 1) return `$${val.toFixed(2)}`;
  if (val >= 0.01) return `$${val.toFixed(4)}`;
  return `$${val.toFixed(8)}`;
}

function formatCompactUsd(val: number | null | undefined): string {
  if (typeof val !== 'number' || !Number.isFinite(val) || val <= 0) return 'N/A';
  if (val >= 1e12) return `$${(val / 1e12).toFixed(2)}T`;
  if (val >= 1e9) return `$${(val / 1e9).toFixed(2)}B`;
  if (val >= 1e6) return `$${(val / 1e6).toFixed(2)}M`;
  return `$${val.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
}

async function fetchLiveCryptoPrice(rawSymbol: string): Promise<
  | {
      ok: true;
      name: string;
      symbol: string;
      priceUsd: number;
      change24h: number | null;
      high24h: number | null;
      low24h: number | null;
      marketCapUsd: number | null;
      volume24hUsd: number | null;
      rank: number | null;
      source: string;
    }
  | { ok: false; error: string }
> {
  const sym = rawSymbol.trim().toLowerCase().replace(/[^a-z0-9-]/g, '');
  if (!sym) return { ok: false, error: 'Provide a valid cryptocurrency symbol (e.g. BTC, ETH, SOL, TON).' };

  // 1. CoinGecko live markets endpoint
  try {
    let coinId: string | undefined = COINGECKO_SYMBOL_MAP[sym];
    if (!coinId) {
      const searchCtrl = new AbortController();
      const searchTimer = setTimeout(() => searchCtrl.abort(), 7000);
      try {
        const searchRes = await fetch(
          `https://api.coingecko.com/api/v3/search?query=${encodeURIComponent(sym)}`,
          { signal: searchCtrl.signal, headers: { Accept: 'application/json' } }
        );
        if (searchRes.ok) {
          const searchJson = (await searchRes.json()) as {
            coins?: Array<{ id: string; symbol: string; name: string }>;
          };
          const exact = searchJson.coins?.find((c) => c.symbol.toLowerCase() === sym);
          coinId = exact?.id || searchJson.coins?.[0]?.id;
        }
      } finally {
        clearTimeout(searchTimer);
      }
    }

    if (coinId) {
      const mCtrl = new AbortController();
      const mTimer = setTimeout(() => mCtrl.abort(), 8000);
      try {
        const mRes = await fetch(
          `https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&ids=${encodeURIComponent(coinId)}&price_change_percentage=24h`,
          { signal: mCtrl.signal, headers: { Accept: 'application/json' } }
        );
        if (mRes.ok) {
          const rows = (await mRes.json()) as Array<{
            id: string;
            symbol: string;
            name: string;
            current_price: number;
            market_cap: number;
            market_cap_rank: number | null;
            total_volume: number;
            high_24h: number | null;
            low_24h: number | null;
            price_change_percentage_24h: number | null;
          }>;
          if (rows[0] && typeof rows[0].current_price === 'number') {
            const c = rows[0];
            return {
              ok: true,
              name: c.name,
              symbol: c.symbol.toUpperCase(),
              priceUsd: c.current_price,
              change24h: c.price_change_percentage_24h,
              high24h: c.high_24h,
              low24h: c.low_24h,
              marketCapUsd: c.market_cap,
              volume24hUsd: c.total_volume,
              rank: c.market_cap_rank,
              source: 'CoinGecko Live Market API',
            };
          }
        }
      } finally {
        clearTimeout(mTimer);
      }
    }
  } catch {
    // Fall through to Binance spot fallback
  }

  // 2. Binance 24hr spot ticker fallback
  try {
    const pair = `${sym.toUpperCase()}USDT`;
    const bCtrl = new AbortController();
    const bTimer = setTimeout(() => bCtrl.abort(), 7000);
    try {
      const bRes = await fetch(
        `https://api.binance.com/api/v3/ticker/24hr?symbol=${encodeURIComponent(pair)}`,
        { signal: bCtrl.signal, headers: { Accept: 'application/json' } }
      );
      if (bRes.ok) {
        const b = (await bRes.json()) as {
          symbol?: string;
          lastPrice?: string;
          priceChangePercent?: string;
          highPrice?: string;
          lowPrice?: string;
          quoteVolume?: string;
        };
        const price = Number(b.lastPrice);
        if (Number.isFinite(price) && price > 0) {
          return {
            ok: true,
            name: sym.toUpperCase(),
            symbol: sym.toUpperCase(),
            priceUsd: price,
            change24h: Number.isFinite(Number(b.priceChangePercent))
              ? Number(b.priceChangePercent)
              : null,
            high24h: Number.isFinite(Number(b.highPrice)) ? Number(b.highPrice) : null,
            low24h: Number.isFinite(Number(b.lowPrice)) ? Number(b.lowPrice) : null,
            marketCapUsd: null,
            volume24hUsd: Number.isFinite(Number(b.quoteVolume)) ? Number(b.quoteVolume) : null,
            rank: null,
            source: 'Binance Live Spot API',
          };
        }
      }
    } finally {
      clearTimeout(bTimer);
    }
  } catch {
    // Ignore
  }

  return {
    ok: false,
    error: `Unable to fetch live market data for "${rawSymbol.toUpperCase()}". Verify the ticker symbol or try again shortly.`,
  };
}

const WMO_WEATHER_LABELS: Record<number, string> = {
  0: '☀️ Clear Sky',
  1: '🌤️ Mainly Clear',
  2: '⛅ Partly Cloudy',
  3: '☁️ Overcast',
  45: '🌫️ Fog',
  48: '🌫️ Depositing Rime Fog',
  51: '🌦️ Light Drizzle',
  53: '🌦️ Moderate Drizzle',
  55: '🌧️ Dense Drizzle',
  61: '🌧️ Slight Rain',
  63: '🌧️ Moderate Rain',
  65: '⛈️ Heavy Rain',
  71: '🌨️ Slight Snow',
  73: '🌨️ Moderate Snow',
  75: '❄️ Heavy Snow',
  80: '🌦️ Slight Rain Showers',
  81: '🌧️ Moderate Rain Showers',
  82: '⛈️ Violent Rain Showers',
  95: '⛈️ Thunderstorm',
  96: '⛈️ Thunderstorm w/ Hail',
  99: '⛈️ Severe Thunderstorm',
};

async function fetchLiveWeather(cityQuery: string): Promise<
  | {
      ok: true;
      locationLabel: string;
      timezone: string;
      tempC: number;
      feelsLikeC: number;
      humidity: number;
      windKmh: number;
      condition: string;
      daily: Array<{ date: string; minC: number; maxC: number; condition: string }>;
    }
  | { ok: false; error: string }
> {
  const q = cityQuery.trim();
  if (!q) return { ok: false, error: 'Provide a city name, e.g. <code>/weather Mumbai</code>.' };

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 9000);
  try {
    const geoRes = await fetch(
      `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=1&language=en&format=json`,
      { signal: ctrl.signal }
    );
    if (!geoRes.ok) {
      return { ok: false, error: `Geocoding API error (HTTP ${geoRes.status}).` };
    }
    const geo = (await geoRes.json()) as {
      results?: Array<{
        name: string;
        country?: string;
        admin1?: string;
        latitude: number;
        longitude: number;
        timezone?: string;
      }>;
    };
    const place = geo.results?.[0];
    if (!place) {
      return { ok: false, error: `No matching location found for "${q}".` };
    }

    const wxRes = await fetch(
      `https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m&daily=temperature_2m_max,temperature_2m_min,weather_code&timezone=auto&forecast_days=3`,
      { signal: ctrl.signal }
    );
    if (!wxRes.ok) {
      return { ok: false, error: `Weather forecast API error (HTTP ${wxRes.status}).` };
    }
    const wx = (await wxRes.json()) as {
      timezone?: string;
      current?: {
        temperature_2m?: number;
        relative_humidity_2m?: number;
        apparent_temperature?: number;
        weather_code?: number;
        wind_speed_10m?: number;
      };
      daily?: {
        time?: string[];
        temperature_2m_max?: number[];
        temperature_2m_min?: number[];
        weather_code?: number[];
      };
    };

    const cur = wx.current;
    if (!cur || typeof cur.temperature_2m !== 'number') {
      return { ok: false, error: 'Weather provider returned empty conditions.' };
    }

    const labelParts = [place.name, place.admin1, place.country].filter(Boolean);
    const daily: Array<{ date: string; minC: number; maxC: number; condition: string }> = [];
    const times = wx.daily?.time || [];
    for (let i = 0; i < Math.min(3, times.length); i++) {
      daily.push({
        date: times[i],
        minC: wx.daily?.temperature_2m_min?.[i] ?? cur.temperature_2m,
        maxC: wx.daily?.temperature_2m_max?.[i] ?? cur.temperature_2m,
        condition: WMO_WEATHER_LABELS[wx.daily?.weather_code?.[i] ?? -1] || '🌤️ Clear',
      });
    }

    return {
      ok: true,
      locationLabel: labelParts.join(', '),
      timezone: wx.timezone || place.timezone || 'UTC',
      tempC: cur.temperature_2m,
      feelsLikeC: cur.apparent_temperature ?? cur.temperature_2m,
      humidity: cur.relative_humidity_2m ?? 0,
      windKmh: cur.wind_speed_10m ?? 0,
      condition: WMO_WEATHER_LABELS[cur.weather_code ?? -1] || '⛅ Variable',
      daily,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to reach weather service.',
    };
  } finally {
    clearTimeout(timer);
  }
}

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&#39;/g, "'")
    .trim();
}

function extractMetaTag(html: string, key: string): string | null {
  const re1 = new RegExp(
    `<meta[^>]+(?:property|name)=["']${key}["'][^>]+content=["']([^"']+)["']`,
    'i'
  );
  const re2 = new RegExp(
    `<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${key}["']`,
    'i'
  );
  const m = html.match(re1) || html.match(re2);
  return m?.[1] ? decodeHtmlEntities(m[1]) : null;
}

async function fetchSocialLinkMetadata(
  platform: 'insta' | 'youtube' | 'facebook' | 'x' | 'snap' | 'tiktok',
  rawUrl: string
): Promise<{
  ok: boolean;
  title?: string;
  author?: string;
  description?: string;
  thumbnailUrl?: string;
  canonicalUrl: string;
  note?: string;
}> {
  let cleanUrl = rawUrl.trim();
  if (!/^https?:\/\//i.test(cleanUrl)) {
    cleanUrl = `https://${cleanUrl}`;
  }
  if (!isPublicHttpsUrl(cleanUrl)) {
    return {
      ok: false,
      canonicalUrl: rawUrl,
      note: 'Only valid public HTTPS links are permitted.',
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(cleanUrl);
  } catch {
    return { ok: false, canonicalUrl: rawUrl, note: 'Malformed URL.' };
  }

  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  const expectedHosts: Record<typeof platform, RegExp> = {
    insta: /(^|\.)(instagram\.com|instagr\.am)$/,
    youtube: /(^|\.)(youtube\.com|youtu\.be|music\.youtube\.com)$/,
    facebook: /(^|\.)(facebook\.com|fb\.watch|fb\.com)$/,
    x: /(^|\.)(x\.com|twitter\.com|fxtwitter\.com|vxtwitter\.com)$/,
    snap: /(^|\.)(snapchat\.com|t\.snapchat\.com)$/,
    tiktok: /(^|\.)(tiktok\.com|vm\.tiktok\.com|vt\.tiktok\.com)$/,
  };

  if (!expectedHosts[platform].test(host)) {
    return {
      ok: false,
      canonicalUrl: cleanUrl,
      note: `Link domain (${host}) does not match /${platform}. Pass a valid ${platform.toUpperCase()} HTTPS link.`,
    };
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8500);
  try {
    // 1. Official oEmbed endpoints where supported (YouTube, TikTok, X/Twitter)
    const oembedUrl =
      platform === 'youtube'
        ? `https://www.youtube.com/oembed?url=${encodeURIComponent(cleanUrl)}&format=json`
        : platform === 'tiktok'
          ? `https://www.tiktok.com/oembed?url=${encodeURIComponent(cleanUrl)}`
          : platform === 'x'
            ? `https://publish.twitter.com/oembed?url=${encodeURIComponent(cleanUrl)}`
            : null;

    if (oembedUrl) {
      const oe = await fetch(oembedUrl, { signal: ctrl.signal, headers: { Accept: 'application/json' } });
      if (oe.ok) {
        const data = (await oe.json()) as {
          title?: string;
          author_name?: string;
          thumbnail_url?: string;
          html?: string;
        };
        const tweetText = data.html
          ? decodeHtmlEntities(data.html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()).slice(0, 500)
          : undefined;
        return {
          ok: true,
          title: data.title || `${platform.toUpperCase()} Post`,
          author: data.author_name,
          description: tweetText,
          thumbnailUrl: data.thumbnail_url && isPublicHttpsUrl(data.thumbnail_url) ? data.thumbnail_url : undefined,
          canonicalUrl: cleanUrl,
        };
      }
    }

    // 2. Public OpenGraph HTML inspection (redirect manual for SSRF safety)
    const resp = await fetch(cleanUrl, {
      redirect: 'manual',
      signal: ctrl.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; KrishGroupRankingBot/4.2)',
        Accept: 'text/html,application/xhtml+xml',
      },
    });
    if (resp.ok) {
      const html = (await resp.text()).slice(0, 180_000);
      const title =
        extractMetaTag(html, 'og:title') ||
        extractMetaTag(html, 'twitter:title') ||
        decodeHtmlEntities(html.match(/<title>([^<]+)<\/title>/i)?.[1] || '');
      const desc =
        extractMetaTag(html, 'og:description') ||
        extractMetaTag(html, 'twitter:description') ||
        extractMetaTag(html, 'description');
      const img =
        extractMetaTag(html, 'og:image') || extractMetaTag(html, 'twitter:image');

      if (title || desc || img) {
        return {
          ok: true,
          title: title || `${platform.toUpperCase()} Link`,
          description: desc || undefined,
          thumbnailUrl: img && isPublicHttpsUrl(img) ? img : undefined,
          canonicalUrl: cleanUrl,
        };
      }
    }

    return {
      ok: false,
      canonicalUrl: cleanUrl,
      note: `${platform.toUpperCase()} blocked unauthenticated preview (HTTP ${resp.status}) or requires login/JavaScript rendering. Direct media download is not available without an external platform media extractor.`,
    };
  } catch (err) {
    return {
      ok: false,
      canonicalUrl: cleanUrl,
      note: err instanceof Error ? err.message : 'Unable to inspect link metadata.',
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function handleAdvancedCommand(params: {
  command: string;
  rawArgsText: string;
  args: string[];
  message: BroadcastCommandMessage;
  ensureGroupRegistered: (chatId: string) => Promise<typeof groups.$inferSelect | null>;
}): Promise<AdvancedCommandResult> {
  const cmd = params.command.toLowerCase().trim();
  const args = params.rawArgsText.trim();
  const argList = params.args;
  const chat = params.message.chat;
  const isGroup = chat.type === 'group' || chat.type === 'supergroup';
  const replyToId = isGroup ? params.message.message_id : undefined;
  const tgUser = params.message.from;
  const userName = tgUser?.first_name || 'Member';
  const activeBotCtx = getActiveBotContext();

  try {
    switch (cmd) {
      // ============================================================
      // 1. IMAGE GENERATION & DRAWING (/image, /getdraw)
      // ============================================================
      case 'image':
      case 'getdraw': {
        const prompt = args || extractRepliedText(params.message);
        if (!prompt) {
          return {
            handled: true,
            replyText: formatBotCard({
              theme: 'picwork',
              title: cmd === 'getdraw' ? 'AI Vector & Illustration Studio' : 'AI Image Generator',
              lines: [
                `Usage: <code>/${cmd} &lt;detailed prompt&gt;</code>`,
                `Example: <code>/${cmd} Royal golden cyberpunk lion with neon purple crown</code>`,
              ],
            }),
          };
        }

        const ai = getSharedAiClient();
        if (!ai) {
          return {
            handled: true,
            replyText:
              '❌ <b>AI Image Studio Unavailable</b>\n<code>GEMINI_API_KEY</code> is not configured on the server.',
          };
        }

        await sendTelegramChatAction({ chatId: chat.id, action: 'upload_photo' });
        return runWithProcessingNotice(
          chat.id,
          cmd === 'getdraw' ? 'Illustration Studio' : 'AI Image Studio',
          `Generating artwork for "${prompt.slice(0, 60)}"...`,
          async () => {
            const startedAt = Date.now();
            let imgErrorMsg = '';

            // Step A: Attempt real Gemini native image generation (gemini-3.1-flash-lite-image)
            try {
              const response = await ai.models.generateContent({
            model: 'gemini-3.1-flash-lite-image',
            contents: { parts: [{ text: prompt }] },
            config: { imageConfig: { aspectRatio: '1:1' } },
          });
          const tokens = extractRealUsageTokens(
            (response as { usageMetadata?: unknown }).usageMetadata
          );
          for (const part of response.candidates?.[0]?.content?.parts ?? []) {
            if ((part as { thought?: boolean }).thought) continue;
            if (part.inlineData?.data) {
              const mime = part.inlineData.mimeType || 'image/png';
              const buf = Buffer.from(part.inlineData.data, 'base64');
              void recordAiUsageLog({
                model: 'gemini-3.1-flash-lite-image',
                channel: activeBotCtx?.isClone ? 'clone_bot' : 'telegram',
                feature: cmd,
                status: 'success',
                latencyMs: Date.now() - startedAt,
                ...tokens,
                telegramUserId: tgUser?.id ?? null,
                telegramChatId: chat.id,
              });
              const caption = `🖼️ <b>AI Image Generated</b>\nPrompt: <i>${escapeHtml(prompt.slice(0, 300))}</i>\nModel: <code>gemini-3.1-flash-lite-image</code>`;
              const sent = await sendTelegramPhoto({
                chatId: chat.id,
                photoBuffer: buf,
                filename: `${cmd}_${Date.now()}.png`,
                mimeType: mime,
                caption,
                replyToMessageId: replyToId,
              });
              if (sent.ok) {
                return {
                  handled: true,
                  alreadySent: true,
                  alreadySentMessageId: sent.messageId,
                  replyText: caption,
                };
              }
              return { handled: true, replyText: `❌ Telegram upload failed: ${escapeHtml(sent.error)}` };
            }
          }
        } catch (err) {
          imgErrorMsg = err instanceof Error ? err.message : String(err);
          void recordAiUsageLog({
            model: 'gemini-3.1-flash-lite-image',
            channel: activeBotCtx?.isClone ? 'clone_bot' : 'telegram',
            feature: cmd,
            status: isPaidOrQuotaError(imgErrorMsg) ? 'quota_exhausted' : 'failed',
            latencyMs: Date.now() - startedAt,
            telegramUserId: tgUser?.id ?? null,
            telegramChatId: chat.id,
            errorCode: isPaidOrQuotaError(imgErrorMsg) ? 'quota_or_paid_key' : 'image_gen_error',
            errorMessage: imgErrorMsg,
          });
        }

        // Step B: For /getdraw, render real AI-crafted SVG vector illustration via Sharp if image model requires paid key/quota
        if (cmd === 'getdraw') {
          try {
            const { response: svgResp, model: usedModel } = await generateContentWithFallback({
              ai,
              contents: `Create a clean, artistic 800x800 SVG illustration for: "${prompt}". Use rich gradients, layered vector shapes, lighting highlights, and dark/vibrant aesthetics. Output ONLY raw valid <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 800" width="800" height="800">...</svg> with no markdown fences and no external links or scripts.`,
              channel: activeBotCtx?.isClone ? 'clone_bot' : 'telegram',
              feature: 'getdraw_svg',
              telegramUserId: tgUser?.id ?? null,
              telegramChatId: chat.id,
            });
            const rawSvg = (svgResp.text || '')
              .replace(/```svg|```xml|```/gi, '')
              .trim();
            const svgMatch = rawSvg.match(/<svg[\s\S]*?<\/svg>/i);
            if (svgMatch) {
              const safeSvg = svgMatch[0]
                .replace(/<script[\s\S]*?<\/script>/gi, '')
                .replace(/on\w+="[^"]*"/gi, '')
                .replace(/https?:\/\/[^\s"'<>]+/gi, '');
              const pngBuffer = await sharp(Buffer.from(safeSvg, 'utf8')).png().toBuffer();
              const caption = `🎨 <b>AI Vector Illustration (/getdraw)</b>\nPrompt: <i>${escapeHtml(prompt.slice(0, 280))}</i>\nEngine: <code>${escapeHtml(usedModel)}</code> + Sharp PNG`;
              const sent = await sendTelegramPhoto({
                chatId: chat.id,
                photoBuffer: pngBuffer,
                filename: `getdraw_${Date.now()}.png`,
                mimeType: 'image/png',
                caption,
                replyToMessageId: replyToId,
              });
              if (sent.ok) {
                return {
                  handled: true,
                  alreadySent: true,
                  alreadySentMessageId: sent.messageId,
                  replyText: caption,
                };
              }
            }
          } catch {
            // Fall through to honest diagnostic below
          }
        }

        return {
          handled: true,
          replyText: formatBotCard({
            theme: 'picwork',
            title: 'AI Image Generation Requires Paid Quota / Key',
            statusBadge: 'API LIMIT',
            lines: [
              `Prompt: <i>${escapeHtml(prompt.slice(0, 200))}</i>`,
              `Upstream Status: <code>${escapeHtml((imgErrorMsg || 'No image payload returned').slice(0, 220))}</code>`,
              '',
              '• <code>gemini-3.1-flash-lite-image</code> requires a billing-enabled Gemini API key.',
              '• Try <code>/getdraw &lt;prompt&gt;</code> for vector illustration, <code>/photosearch &lt;query&gt;</code> for stock photos, or reply to a photo with <code>/editimg</code>.',
            ],
          }),
        };
          }
        );
      }

      // ============================================================
      // 2. IMAGE EDITING & BACKGROUND REMOVAL (/editimg, /rmbg)
      // ============================================================
      case 'editimg':
      case 'rmbg': {
        const mediaRef = extractTelegramReplyImageRef(params.message);
        if (!mediaRef) {
          return {
            handled: true,
            replyText: formatBotCard({
              theme: 'picwork',
              title: cmd === 'rmbg' ? 'Background Removal (/rmbg)' : 'AI Photo Editor (/editimg)',
              lines: [
                `Please <b>reply to a photo, image file, or static sticker</b> with <code>/${cmd}${cmd === 'editimg' ? ' &lt;edit instruction&gt;' : ''}</code>.`,
              ],
            }),
          };
        }

        await sendTelegramChatAction({
          chatId: chat.id,
          action: cmd === 'rmbg' ? 'upload_document' : 'upload_photo',
        });

        const dl = await downloadTelegramFileBuffer(mediaRef.fileId, PIC_WORK_MAX_FILE_BYTES);
        if (!dl.ok) {
          return {
            handled: true,
            replyText: `❌ Unable to download image from Telegram: ${escapeHtml(dl.error)}`,
          };
        }

        if (cmd === 'rmbg') {
          const tolerance = Math.max(12, Math.min(95, Number(argList[0]) || 44));
          const res = await executePicWorkOperation({
            inputBuffer: dl.buffer,
            tool: 'remove_bg',
            source: 'telegram',
            options: { tolerance },
          });
          if (!res.ok) {
            return { handled: true, replyText: `❌ Background removal failed: ${escapeHtml(res.error)}` };
          }
          const caption = `✂️ <b>Background Removed (/rmbg)</b>\n• Resolution: <b>${res.width}×${res.height}</b> Transparent PNG\n• ${escapeHtml(res.summary)}`;
          const docSent = await sendTelegramDocumentBuffer({
            chatId: chat.id,
            filename: `rmbg_${Date.now()}.png`,
            mimeType: 'image/png',
            content: res.outputBuffer,
            caption,
            parseMode: 'HTML',
            replyToMessageId: replyToId,
          });
          if (docSent.ok) {
            return {
              handled: true,
              alreadySent: true,
              alreadySentMessageId: docSent.messageId,
              replyText: caption,
            };
          }
          return { handled: true, replyText: `❌ Failed to send cutout: ${escapeHtml(docSent.error)}` };
        }

        // /editimg: try native image editing model first, then seamlessly fallback to PIC WORK AI Edit (Gemini Vision + Sharp)
        const editPrompt = args || 'Enhance lighting, contrast, sharpness and studio vibrancy';
        const ai = getSharedAiClient();
        if (ai) {
          const startedAt = Date.now();
          try {
            const jpgBuf = await sharp(dl.buffer)
              .resize(1024, 1024, { fit: 'inside', withoutEnlargement: true })
              .jpeg({ quality: 86 })
              .toBuffer();
            const imgEditResp = await ai.models.generateContent({
              model: 'gemini-3.1-flash-lite-image',
              contents: {
                parts: [
                  { inlineData: { data: jpgBuf.toString('base64'), mimeType: 'image/jpeg' } },
                  { text: editPrompt },
                ],
              },
            });
            for (const part of imgEditResp.candidates?.[0]?.content?.parts ?? []) {
              if ((part as { thought?: boolean }).thought) continue;
              if (part.inlineData?.data) {
                const outBuf = Buffer.from(part.inlineData.data, 'base64');
                void recordAiUsageLog({
                  model: 'gemini-3.1-flash-lite-image',
                  channel: activeBotCtx?.isClone ? 'clone_bot' : 'telegram',
                  feature: 'editimg',
                  status: 'success',
                  latencyMs: Date.now() - startedAt,
                  telegramUserId: tgUser?.id ?? null,
                  telegramChatId: chat.id,
                });
                const caption = `✨ <b>AI Photo Edited (/editimg)</b>\nInstruction: <i>${escapeHtml(editPrompt.slice(0, 260))}</i>`;
                const sent = await sendTelegramPhoto({
                  chatId: chat.id,
                  photoBuffer: outBuf,
                  filename: `editimg_${Date.now()}.png`,
                  mimeType: part.inlineData.mimeType || 'image/png',
                  caption,
                  replyToMessageId: replyToId,
                });
                if (sent.ok) {
                  return {
                    handled: true,
                    alreadySent: true,
                    alreadySentMessageId: sent.messageId,
                    replyText: caption,
                  };
                }
              }
            }
          } catch {
            // Fall through to PIC WORK AI Sharp edit pipeline
          }
        }

        const picEditRes = await executePicWorkOperation({
          inputBuffer: dl.buffer,
          tool: 'ai_edit',
          source: 'telegram',
          options: { prompt: editPrompt },
        });
        if (!picEditRes.ok) {
          return { handled: true, replyText: `❌ Image edit failed: ${escapeHtml(picEditRes.error)}` };
        }
        const caption = [
          `✨ <b>Photo Edited (/editimg)</b>`,
          `• Request: <i>${escapeHtml(editPrompt.slice(0, 200))}</i>`,
          `• ${escapeHtml(picEditRes.summary)}`,
          picEditRes.aiInsights?.appliedAdjustments
            ? `• Adjustments: <code>${escapeHtml(picEditRes.aiInsights.appliedAdjustments)}</code>`
            : '',
        ]
          .filter(Boolean)
          .join('\n');
        const sent = await sendTelegramPhoto({
          chatId: chat.id,
          photoBuffer: picEditRes.outputBuffer,
          filename: `editimg_${Date.now()}.${picEditRes.extension}`,
          mimeType: picEditRes.mimeType,
          caption,
          replyToMessageId: replyToId,
        });
        if (sent.ok) {
          return {
            handled: true,
            alreadySent: true,
            alreadySentMessageId: sent.messageId,
            replyText: caption,
          };
        }
        return { handled: true, replyText: `❌ Failed to upload edited photo: ${escapeHtml(sent.error)}` };
      }

      // ============================================================
      // 3. MULTIMODAL VISION (/see, /geminivision)
      // ============================================================
      case 'see':
      case 'geminivision': {
        const mediaRef = extractTelegramReplyImageRef(params.message);
        if (!mediaRef) {
          return {
            handled: true,
            replyText: formatBotCard({
              theme: 'ai',
              title: 'Gemini Vision Inspector',
              lines: [
                `Reply to any photo, screenshot, or static sticker with <code>/${cmd} [optional question]</code>.`,
                `Example: <code>/${cmd} Read all text and explain what is shown</code>`,
              ],
            }),
          };
        }
        const ai = getSharedAiClient();
        if (!ai) {
          return {
            handled: true,
            replyText: '❌ Gemini Vision is unavailable because <code>GEMINI_API_KEY</code> is not configured.',
          };
        }

        await sendTelegramChatAction({ chatId: chat.id, action: 'typing' });
        return runWithProcessingNotice(
          chat.id,
          'Gemini Vision Inspector',
          'Analyzing image details and readable text...',
          async () => {
            const dl = await downloadTelegramFileBuffer(mediaRef.fileId, PIC_WORK_MAX_FILE_BYTES);
            if (!dl.ok) {
              return { handled: true, replyText: `❌ Unable to download image: ${escapeHtml(dl.error)}` };
            }
            const jpgBuf = await sharp(dl.buffer)
              .resize(1280, 1280, { fit: 'inside', withoutEnlargement: true })
              .jpeg({ quality: 85 })
              .toBuffer();

            const question =
              args ||
              'Analyze this image thoroughly: describe objects, people, scene, colors, and extract any readable text accurately.';

            const { response, model } = await generateContentWithFallback({
              ai,
              contents: {
                parts: [
                  { inlineData: { mimeType: 'image/jpeg', data: jpgBuf.toString('base64') } },
                  { text: question },
                ],
              },
              channel: activeBotCtx?.isClone ? 'clone_bot' : 'telegram',
              feature: cmd,
              telegramUserId: tgUser?.id ?? null,
              telegramChatId: chat.id,
            });

            const answer = (response.text || '').trim();
            return {
              handled: true,
              replyText: formatBotCard({
                theme: 'ai',
                title: cmd === 'geminivision' ? 'Gemini Vision Deep Analysis' : 'Vision AI Inspection',
                statusBadge: model,
                lines: [
                  `<b>Prompt:</b> <i>${escapeHtml(question.slice(0, 180))}</i>`,
                  '',
                  markdownToBasicHtml(answer || 'No description returned by Gemini Vision.'),
                ],
              }),
            };
          }
        );
      }

      // ============================================================
      // 4. VIDEO SEARCH / GENVID (/genvid)
      // ============================================================
      case 'genvid': {
        if (!args) {
          return {
            handled: true,
            replyText: formatBotCard({
              theme: 'video',
              title: 'Video Studio & Search (/genvid)',
              lines: [
                'Usage: <code>/genvid &lt;topic or title&gt;</code>',
                '• Searches the live Video Center library first, or reports Omni Video AI API status.',
              ],
            }),
          };
        }
        const matches = await db
          .select()
          .from(videoItems)
          .where(
            and(
              eq(videoItems.isActive, true),
              eq(videoItems.visibility, 'public'),
              or(ilike(videoItems.title, `%${args}%`), ilike(videoItems.category, `%${args}%`))
            )
          )
          .orderBy(desc(videoItems.playCount))
          .limit(5);

        if (matches.length > 0) {
          return {
            handled: true,
            replyText: formatBotCard({
              theme: 'video',
              title: `Matching Videos Found (${matches.length})`,
              statusBadge: 'VIDEO LIBRARY',
              lines: [
                ...matches.map(
                  (v, idx) =>
                    `${idx + 1}. <b>${escapeHtml(v.title)}</b> (${formatDurationCompact(v.durationSeconds)}) — Run <code>/vplay ${v.id}</code>`
                ),
                '',
                '<i>Note: AI video generation (gemini-omni-1.2-flash) requires a billing-enabled Gemini API key with Interactions API access.</i>',
              ],
            }),
          };
        }

        return {
          handled: true,
          replyText: formatBotCard({
            theme: 'video',
            title: 'AI Video Studio Status (/genvid)',
            statusBadge: 'BILLING REQUIRED',
            lines: [
              `Query: <i>${escapeHtml(args.slice(0, 180))}</i>`,
              '• No matching public video exists in the Video Center library for this query.',
              '• Generative AI video synthesis (<code>gemini-omni-1.2-flash</code>) requires a billing-enabled Gemini API key.',
              '• Use <code>/vsearch</code> or <code>/vplay &lt;https://mp4-url&gt;</code> to play existing or direct MP4 videos.',
            ],
          }),
        };
      }

      // ============================================================
      // 5. AI ASSISTANTS & WEB SEARCH (/gpt, /paal, /paalx, /claude, /web)
      // ============================================================
      case 'gpt':
      case 'paal':
      case 'paalx':
      case 'claude':
      case 'web': {
        const replied = extractRepliedText(params.message);
        const prompt = args
          ? replied
            ? `${args}\n\n[Referenced message context]:\n${replied}`
            : args
          : replied;
        if (!prompt) {
          return {
            handled: true,
            replyText: formatBotCard({
              theme: 'ai',
              title: `${cmd.toUpperCase()} Assistant`,
              lines: [
                `Usage: <code>/${cmd} &lt;your question&gt;</code> (or reply to any message with <code>/${cmd}</code>).`,
              ],
            }),
          };
        }

        const ai = getSharedAiClient();
        if (!ai) {
          return {
            handled: true,
            replyText: '❌ AI Assistant is unavailable because <code>GEMINI_API_KEY</code> is not configured.',
          };
        }

        await sendTelegramChatAction({ chatId: chat.id, action: 'typing' });

        const useSearch = cmd === 'web' || cmd === 'paalx' || cmd === 'paal';
        const sysMap: Record<string, string> = {
          gpt: 'Respond clearly, concisely, and well-structured with practical details in the same language as the user.',
          claude: 'Provide thoughtful, nuanced, well-reasoned analysis clearly structured for Telegram.',
          paal: 'You are a helpful Web3, crypto, and Telegram community research assistant. Be accurate and concise.',
          paalx: 'You are a live web-grounded research assistant. Summarize verified facts clearly with zero speculation.',
          web: 'Answer accurately using live Google Search results. Summarize key verified facts concisely for Telegram.',
        };

        return runWithProcessingNotice(
          chat.id,
          cmd === 'web' ? 'Live Web Search' : `${cmd.toUpperCase()} AI`,
          useSearch ? 'Searching live sources and compiling answer...' : 'Generating structured AI response...',
          async () => {
            const { response, model } = await generateContentWithFallback({
              ai,
              contents: [{ role: 'user', parts: [{ text: prompt }] }],
              config: {
                systemInstruction: sysMap[cmd],
                ...(useSearch ? { tools: [{ googleSearch: {} }] } : {}),
              },
              channel: activeBotCtx?.isClone ? 'clone_bot' : 'telegram',
              feature: cmd,
              telegramUserId: tgUser?.id ?? null,
              telegramChatId: chat.id,
            });

            const text = (response.text || '').trim();
            const links = useSearch ? extractGroundingLinks(response) : [];
            return {
              handled: true,
              replyText: formatBotCard({
                theme: 'ai',
                title:
                  cmd === 'web'
                    ? 'Live Web Search Result'
                    : `${cmd.toUpperCase()} AI Response`,
                statusBadge: model,
                lines: [
                  `${markdownToBasicHtml(text || 'No response generated.')}${formatGroundingFooter(links)}`,
                ],
              }),
            };
          }
        );
      }

      // ============================================================
      // 6. REAL TEXT-TO-SPEECH (/voice)
      // ============================================================
      case 'voice': {
        const textToSpeak = args || extractRepliedText(params.message);
        if (!textToSpeak) {
          return {
            handled: true,
            replyText: formatBotCard({
              theme: 'ai',
              title: 'Gemini Text-to-Speech (/voice)',
              lines: [
                'Usage: <code>/voice &lt;text to speak&gt;</code> (or reply to a message with <code>/voice</code>).',
              ],
            }),
          };
        }
        const ttsAi = getSharedTtsClient();
        if (!ttsAi) {
          return {
            handled: true,
            replyText: '❌ Voice synthesis requires <code>GEMINI_API_KEY</code> on the server.',
          };
        }

        await sendTelegramChatAction({ chatId: chat.id, action: 'record_voice' });
        const startedAt = Date.now();
        try {
          const ttsResp = await ttsAi.models.generateContent({
            model: 'gemini-3.8-flash-lite-tts',
            contents: [
              {
                role: 'user',
                parts: [
                  {
                    text: textToSpeak.slice(0, 1200),
                  },
                ],
              },
            ],
            config: {
              responseModalities: ['AUDIO'],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: { voiceName: 'Kore' },
                },
              },
            },
          });

          const tokens = extractRealUsageTokens(
            (ttsResp as { usageMetadata?: unknown }).usageMetadata
          );
          const base64Audio =
            ttsResp.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;

          if (!base64Audio) {
            return {
              handled: true,
              replyText: '⚠️ Speech model returned no audio stream for this text. Try shorter plain text.',
            };
          }

          void recordAiUsageLog({
            model: 'gemini-3.8-flash-lite-tts',
            channel: activeBotCtx?.isClone ? 'clone_bot' : 'telegram',
            feature: 'voice_tts',
            status: 'success',
            latencyMs: Date.now() - startedAt,
            ...tokens,
            telegramUserId: tgUser?.id ?? null,
            telegramChatId: chat.id,
          });

          const wavBuf = Buffer.from(base64Audio, 'base64');
          const caption = `🎙️ <b>AI Voice Note</b>\n<i>${escapeHtml(textToSpeak.slice(0, 200))}</i>`;
          const sent = await sendTelegramAudio({
            chatId: chat.id,
            audioBuffer: wavBuf,
            filename: `krish_voice_${Date.now()}.wav`,
            mimeType: 'audio/wav',
            title: 'KRISH Voice AI',
            performer: 'Gemini TTS',
            caption,
            replyToMessageId: replyToId,
          });
          if (sent.ok) {
            return {
              handled: true,
              alreadySent: true,
              alreadySentMessageId: sent.messageId,
              replyText: caption,
            };
          }
          return { handled: true, replyText: `❌ Failed to send audio: ${escapeHtml(sent.error)}` };
        } catch (ttsErr) {
          const errMsg = ttsErr instanceof Error ? ttsErr.message : String(ttsErr);
          void recordAiUsageLog({
            model: 'gemini-3.8-flash-lite-tts',
            channel: activeBotCtx?.isClone ? 'clone_bot' : 'telegram',
            feature: 'voice_tts',
            status: isPaidOrQuotaError(errMsg) ? 'quota_exhausted' : 'failed',
            latencyMs: Date.now() - startedAt,
            telegramUserId: tgUser?.id ?? null,
            telegramChatId: chat.id,
            errorCode: 'tts_error',
            errorMessage: errMsg,
          });
          return {
            handled: true,
            replyText: `⚠️ <b>Voice TTS Failed</b>\n<code>${escapeHtml(errMsg.slice(0, 260))}</code>`,
          };
        }
      }

      // ============================================================
      // 7. CRYPTO MARKETS & LIVE NEWS (/crypto, /cx, /xnews, /news)
      // ============================================================
      case 'crypto':
      case 'cx': {
        const cfg = await getAdvGroupConfig(chat.id);
        const targetSym = argList[0] || cfg.coin || 'BTC';
        const market = await fetchLiveCryptoPrice(targetSym);
        if (!market.ok) {
          return { handled: true, replyText: `❌ ${escapeHtml(market.error)}` };
        }
        const changeStr =
          market.change24h !== null
            ? `${market.change24h >= 0 ? '🟢 +' : '🔴 '}${market.change24h.toFixed(2)}%`
            : 'N/A';

        return {
          handled: true,
          replyText: formatBotCard({
            theme: 'ranking',
            title: `${market.name} (${market.symbol}) Live Market`,
            statusBadge: market.rank ? `RANK #${market.rank}` : 'LIVE',
            lines: [
              `• <b>Price (USD):</b> <code>${formatUsd(market.priceUsd)}</code>`,
              `• <b>24h Change:</b> <b>${changeStr}</b>`,
              market.high24h !== null && market.low24h !== null
                ? `• <b>24h High / Low:</b> ${formatUsd(market.high24h)} / ${formatUsd(market.low24h)}`
                : '',
              market.marketCapUsd !== null
                ? `• <b>Market Cap:</b> ${formatCompactUsd(market.marketCapUsd)}`
                : '',
              market.volume24hUsd !== null
                ? `• <b>24h Volume:</b> ${formatCompactUsd(market.volume24hUsd)}`
                : '',
              cfg.chain ? `• <b>Group Network:</b> <code>${escapeHtml(cfg.chain)}</code>` : '',
            ].filter(Boolean),
            footer: `Source: ${market.source}`,
          }),
        };
      }

      case 'xnews':
      case 'news': {
        const ai = getSharedAiClient();
        if (!ai) {
          return {
            handled: true,
            replyText: '❌ Live news search requires <code>GEMINI_API_KEY</code> on the server.',
          };
        }
        await sendTelegramChatAction({ chatId: chat.id, action: 'typing' });
        const topic = args || (cmd === 'xnews' ? 'cryptocurrency bitcoin web3 market news today' : 'top breaking world and tech news headlines today');
        const { response, model } = await generateContentWithFallback({
          ai,
          contents: [
            {
              role: 'user',
              parts: [
                {
                  text: `Summarize the top 5 most important latest news items right now about: "${topic}". Keep each item crisp (1-2 lines) with key facts.`,
                },
              ],
            },
          ],
          config: { tools: [{ googleSearch: {} }] },
          channel: activeBotCtx?.isClone ? 'clone_bot' : 'telegram',
          feature: cmd,
          telegramUserId: tgUser?.id ?? null,
          telegramChatId: chat.id,
        });
        const links = extractGroundingLinks(response);
        return {
          handled: true,
          replyText: formatBotCard({
            theme: 'utility',
            title: cmd === 'xnews' ? 'Live Crypto & X News Brief' : 'Live Breaking News Brief',
            statusBadge: model,
            lines: [
              `${markdownToBasicHtml(response.text || 'No news results returned.')}${formatGroundingFooter(links)}`,
            ],
          }),
        };
      }

      // ============================================================
      // 8. LIVE WEATHER (/weather) & MOVIE (/movie)
      // ============================================================
      case 'weather': {
        const city = args || 'New Delhi';
        const wx = await fetchLiveWeather(city);
        if (!wx.ok) {
          return { handled: true, replyText: `❌ ${escapeHtml(wx.error)}` };
        }
        const forecastLines = wx.daily.map(
          (d) => `• <b>${escapeHtml(d.date)}:</b> ${d.condition} (${d.minC.toFixed(0)}°C – ${d.maxC.toFixed(0)}°C)`
        );
        return {
          handled: true,
          replyText: formatBotCard({
            theme: 'utility',
            title: `Live Weather — ${wx.locationLabel}`,
            statusBadge: 'OPEN-METEO',
            lines: [
              `• <b>Condition:</b> ${wx.condition}`,
              `• <b>Temperature:</b> <b>${wx.tempC.toFixed(1)}°C</b> (Feels like ${wx.feelsLikeC.toFixed(1)}°C)`,
              `• <b>Humidity:</b> ${wx.humidity}% · <b>Wind:</b> ${wx.windKmh.toFixed(1)} km/h`,
              `• <b>Timezone:</b> <code>${escapeHtml(wx.timezone)}</code>`,
              '',
              '<b>3-Day Outlook:</b>',
              ...forecastLines,
            ],
            footer: 'Live real-time meteorological telemetry via Open-Meteo',
          }),
        };
      }

      case 'movie': {
        if (!args) {
          return {
            handled: true,
            replyText: '🎬 Usage: <code>/movie &lt;movie or web series title&gt;</code>',
          };
        }
        await sendTelegramChatAction({ chatId: chat.id, action: 'typing' }).catch(() => {});

        // Check authorized legal group index first
        const localMovies = await db
          .select()
          .from(groupFiles)
          .where(
            and(
              eq(groupFiles.telegramChatId, String(chat.id)),
              or(ilike(groupFiles.title, `%${args}%`), ilike(groupFiles.caption, `%${args}%`))
            )
          )
          .limit(5);

        const ai = getSharedAiClient();
        if (ai) {
          try {
            const { response } = await generateContentWithFallback({
              ai,
              contents: [
                {
                  role: 'user',
                  parts: [
                    {
                      text: `Look up real verified information for the movie or series "${args}": release year, director, main cast, genre, IMDb/Rotten Tomatoes rating if available, short plot summary, and legal streaming availability (no piracy links).`,
                    },
                  ],
                },
              ],
              config: { tools: [{ googleSearch: {} }] },
              channel: activeBotCtx?.isClone ? 'clone_bot' : 'telegram',
              feature: 'movie',
              telegramUserId: tgUser?.id ?? null,
              telegramChatId: chat.id,
            });
            const links = extractGroundingLinks(response);
            const localNote =
              localMovies.length > 0
                ? `\n\n📁 <b>Authorized Group Files (${localMovies.length}):</b>\n` +
                  localMovies.map((f) => `• <code>#${f.id}</code> ${escapeHtml(f.title)} [${escapeHtml(f.fileType)}]`).join('\n')
                : '';
            return {
              handled: true,
              replyText: formatBotCard({
                theme: 'video',
                title: `Movie Info — ${args}`,
                statusBadge: 'VERIFIED SEARCH',
                lines: [
                  `${markdownToBasicHtml(response.text || 'No movie details found.')}${formatGroundingFooter(links)}${localNote}`,
                ],
              }),
            };
          } catch {
            // Fall through cleanly to public APIs
          }
        }

        try {
          const itunesUrl = `https://itunes.apple.com/search?term=${encodeURIComponent(args)}&country=US&media=movie&entity=movie&limit=5`;
          const apiRes = await fetch(itunesUrl, { signal: AbortSignal.timeout(8000) });
          const json = (await apiRes.json().catch(() => null)) as {
            results?: Array<{
              trackName?: string;
              releaseDate?: string;
              primaryGenreName?: string;
              artistName?: string;
              trackTimeMillis?: number;
              contentAdvisoryRating?: string;
              shortDescription?: string;
              longDescription?: string;
              trackViewUrl?: string;
            }>;
          } | null;
          const results = Array.isArray(json?.results) ? json.results : [];

          const lines: string[] = [];
          if (results.length > 0) {
            const top = results[0];
            const year = top.releaseDate ? top.releaseDate.slice(0, 4) : 'N/A';
            const mins = top.trackTimeMillis ? `${Math.round(top.trackTimeMillis / 60000)} min` : 'N/A';
            lines.push(`🎬 <b>Title:</b> ${escapeHtml(top.trackName || args)} (${escapeHtml(year)})`);
            if (top.artistName) lines.push(`🎥 <b>Director:</b> ${escapeHtml(top.artistName)}`);
            if (top.primaryGenreName) lines.push(`🏷️ <b>Genre:</b> ${escapeHtml(top.primaryGenreName)}`);
            lines.push(`⏱️ <b>Runtime:</b> ${escapeHtml(mins)} | 🔞 ${escapeHtml(top.contentAdvisoryRating || 'NR')}`);
            const descText = (top.shortDescription || top.longDescription || '').trim();
            if (descText) lines.push(`📖 <b>Overview:</b> ${escapeHtml(descText.slice(0, 320))}`);
            if (top.trackViewUrl) lines.push(`🔗 <a href="${escapeHtml(top.trackViewUrl)}">Official Apple TV Metadata</a>`);
            if (results.length > 1) {
              lines.push('');
              lines.push(`✧ <b>Other Matches:</b>`);
              for (const r of results.slice(1, 4)) {
                const ry = r.releaseDate ? r.releaseDate.slice(0, 4) : '?';
                lines.push(`• ${escapeHtml(r.trackName || 'Movie')} (${ry}) — ${escapeHtml(r.primaryGenreName || 'Film')}`);
              }
            }
          } else {
            // Fallback 1: Public Wikipedia film metadata lookup (verified, no piracy links)
            const wikiSearch = (await fetch(
              `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(`${args} film`)}&format=json&srlimit=5`,
              { signal: AbortSignal.timeout(8000), headers: { 'User-Agent': 'KrishGroupRankingPro/1.0' } }
            )
              .then((r) => r.json())
              .catch(() => null)) as {
              query?: { search?: Array<{ title?: string; snippet?: string }> };
            } | null;

            const searchHits = Array.isArray(wikiSearch?.query?.search) ? wikiSearch.query.search : [];
            const queryLower = args.trim().toLowerCase();
            const preferredHit =
              searchHits.find((h) => {
                const t = (h.title || '').toLowerCase();
                return t === queryLower || t.startsWith(`${queryLower} (`);
              }) ||
              searchHits.find((h) => {
                const t = (h.title || '').toLowerCase();
                return t.includes(queryLower) && /\bfilm\b/i.test(t);
              }) ||
              searchHits[0];

            let foundWiki = false;
            if (preferredHit?.title) {
              const summary = (await fetch(
                `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(preferredHit.title)}`,
                { signal: AbortSignal.timeout(8000), headers: { 'User-Agent': 'KrishGroupRankingPro/1.0' } }
              )
                .then((r) => r.json())
                .catch(() => null)) as {
                title?: string;
                description?: string;
                extract?: string;
                content_urls?: { desktop?: { page?: string } };
              } | null;
              if (summary?.extract) {
                foundWiki = true;
                lines.push(`🎬 <b>Title:</b> ${escapeHtml(summary.title || args)}`);
                if (summary.description) {
                  lines.push(`🏷️ <b>Details:</b> ${escapeHtml(summary.description)}`);
                }
                lines.push(`📖 <b>Overview:</b> ${escapeHtml(summary.extract.slice(0, 360))}`);
                if (summary.content_urls?.desktop?.page) {
                  lines.push(`🔗 <a href="${escapeHtml(summary.content_urls.desktop.page)}">Official Public Reference</a>`);
                }
              }
            }

            if (!foundWiki) {
              // Fallback 2: Public TVMaze search (for series/anime queried via /movie)
              const tvHits = (await fetch(
                `https://api.tvmaze.com/search/shows?q=${encodeURIComponent(args)}`,
                { signal: AbortSignal.timeout(8000) }
              )
                .then((r) => r.json())
                .catch(() => null)) as Array<{
                show?: {
                  name?: string;
                  premiered?: string;
                  language?: string;
                  genres?: string[];
                  rating?: { average?: number | null };
                  summary?: string | null;
                  url?: string;
                };
              }> | null;
              if (Array.isArray(tvHits) && tvHits[0]?.show) {
                const s = tvHits[0].show;
                const cleanSummary = (s.summary || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
                lines.push(`🎬 <b>Title:</b> ${escapeHtml(s.name || args)} (${escapeHtml(s.premiered?.slice(0, 4) || 'N/A')})`);
                lines.push(`🌐 <b>Language:</b> ${escapeHtml(s.language || 'N/A')} | ⭐ <b>Rating:</b> ${s.rating?.average ?? 'N/A'}`);
                if (s.genres?.length) lines.push(`🏷️ <b>Genres:</b> ${escapeHtml(s.genres.join(', '))}`);
                if (cleanSummary) lines.push(`📖 <b>Overview:</b> ${escapeHtml(cleanSummary.slice(0, 320))}`);
                if (s.url) lines.push(`🔗 <a href="${escapeHtml(s.url)}">Official TVMaze Reference</a>`);
              } else {
                lines.push(`🔍 No public movie metadata found for <b>${escapeHtml(args)}</b>.`);
              }
            }
          }

          if (localMovies.length > 0) {
            lines.push('');
            lines.push(`📁 <b>Group Indexed Files (${localMovies.length}):</b>`);
            for (const f of localMovies) {
              lines.push(`• <code>#${f.id}</code> ${escapeHtml(f.title)} [${escapeHtml(f.fileType)}] — use <code>/fileinfo ${f.id}</code>`);
            }
          }

          return {
            handled: true,
            replyText: [
              `╭━━━〔 ✧ <b>MOVIE METADATA</b> ✧ 〕━━━╮`,
              `│`,
              ...lines.map((l) => (l ? `│ ${l}` : '│')),
              `│`,
              `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━╯`,
              `୨୧ ♡ ✧ ꒰ Legal Public Search Only ꒱ ʚɞ`,
            ].join('\n'),
          };
        } catch (err) {
          console.warn('[MovieSearch] Lookup failed:', err);
          return {
            handled: true,
            replyText: `❌ Unable to fetch movie metadata right now for <b>${escapeHtml(args)}</b>.`,
          };
        }
      }

      // ============================================================
      // 9. PERSISTENT GROUP SETTINGS (/setcoin, /unsetcoin, /setchain, /vcnotify, /setlogger, /toast, /autotoast, /autosum)
      // ============================================================
      case 'setcoin': {
        const perm = await canModifyGroupConfig(params.message);
        if (!perm.allowed) return { handled: true, replyText: `🔒 ${escapeHtml(perm.reason!)}` };
        if (!argList[0]) return { handled: true, replyText: '⚙️ Usage: <code>/setcoin &lt;SYMBOL&gt;</code> (e.g. <code>/setcoin SOL</code>)' };
        const coin = argList[0].toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 16);
        if (!coin) return { handled: true, replyText: '❌ Invalid coin symbol.' };
        await saveAdvGroupConfig(chat.id, { coin }, userName);
        return {
          handled: true,
          replyText: `✅ Default coin for this chat saved as <b>${escapeHtml(coin)}</b>. Run <code>/crypto</code> or <code>/cx</code> anytime to view live pricing.`,
        };
      }

      case 'unsetcoin': {
        const perm = await canModifyGroupConfig(params.message);
        if (!perm.allowed) return { handled: true, replyText: `🔒 ${escapeHtml(perm.reason!)}` };
        await saveAdvGroupConfig(chat.id, { coin: null }, userName);
        return {
          handled: true,
          replyText: '✅ Custom default coin cleared (reverted to BTC).',
        };
      }

      case 'setchain': {
        const perm = await canModifyGroupConfig(params.message);
        if (!perm.allowed) return { handled: true, replyText: `🔒 ${escapeHtml(perm.reason!)}` };
        if (!args) return { handled: true, replyText: '⚙️ Usage: <code>/setchain &lt;Ethereum | Solana | TON | Base | BSC&gt;</code>' };
        const chain = args.slice(0, 32);
        await saveAdvGroupConfig(chat.id, { chain }, userName);
        return {
          handled: true,
          replyText: `✅ Blockchain network saved for this chat: <b>${escapeHtml(chain)}</b>`,
        };
      }

      case 'vcnotify': {
        const cfg = await getAdvGroupConfig(chat.id);
        const mode = (argList[0] || '').toLowerCase();
        if (!mode || mode === 'status') {
          return {
            handled: true,
            replyText: `📢 <b>Voice Chat Notifications:</b> <b>${cfg.vcNotify ? 'ON ✅' : 'OFF ⚪'}</b>\nUsage: <code>/vcnotify on</code> or <code>/vcnotify off</code>`,
          };
        }
        const perm = await canModifyGroupConfig(params.message);
        if (!perm.allowed) return { handled: true, replyText: `🔒 ${escapeHtml(perm.reason!)}` };
        const enabled = mode === 'on' || mode === 'enable' || mode === 'true';
        await saveAdvGroupConfig(chat.id, { vcNotify: enabled }, userName);
        return {
          handled: true,
          replyText: `📢 Voice Chat Notifications set to <b>${enabled ? 'ENABLED ✅' : 'DISABLED ⚪'}</b> for this chat.`,
        };
      }

      case 'setlogger': {
        const cfg = await getAdvGroupConfig(chat.id);
        const sub = (argList[0] || '').toLowerCase();
        if (!sub || sub === 'status') {
          return {
            handled: true,
            replyText: `📋 <b>Group Audit Logger Target:</b> <code>${escapeHtml(cfg.loggerChatId || 'Not configured')}</code>\nUsage: <code>/setlogger here</code> · <code>/setlogger &lt;chat_id&gt;</code> · <code>/setlogger off</code>`,
          };
        }
        const perm = await canModifyGroupConfig(params.message);
        if (!perm.allowed) return { handled: true, replyText: `🔒 ${escapeHtml(perm.reason!)}` };
        if (sub === 'off' || sub === 'clear') {
          await saveAdvGroupConfig(chat.id, { loggerChatId: null }, userName);
          return { handled: true, replyText: '📋 Group Audit Logger target cleared.' };
        }
        const targetId = sub === 'here' ? String(chat.id) : argList[0];
        if (!/^-?\d{5,20}$/.test(targetId)) {
          return { handled: true, replyText: '❌ Provide <code>here</code>, <code>off</code>, or a valid numeric Telegram <code>chat_id</code>.' };
        }
        await saveAdvGroupConfig(chat.id, { loggerChatId: targetId }, userName);
        return {
          handled: true,
          replyText: `📋 <b>Group Audit Logger Configured!</b>\nTarget Chat ID: <code>${escapeHtml(targetId)}</code>`,
        };
      }

      case 'toast': {
        const text = args || extractRepliedText(params.message);
        if (!text) {
          return {
            handled: true,
            replyText: '🔔 Usage: <code>/toast &lt;announcement message&gt;</code>',
          };
        }
        return {
          handled: true,
          replyText: formatBotCard({
            theme: 'owner',
            title: `Toast Notice from ${userName}`,
            statusBadge: 'ALERT',
            lines: [escapeHtml(text.slice(0, 1200))],
          }),
        };
      }

      case 'autotoast': {
        const cfg = await getAdvGroupConfig(chat.id);
        const sub = (argList[0] || '').toLowerCase();
        if (!sub || sub === 'status') {
          return {
            handled: true,
            replyText: formatBotCard({
              theme: 'settings',
              title: 'Auto-Toast Automation',
              statusBadge: cfg.autoToastEnabled ? 'ON' : 'OFF',
              lines: [
                `• Status: <b>${cfg.autoToastEnabled ? 'Enabled ✅' : 'Disabled ⚪'}</b>`,
                `• Template: <code>${escapeHtml(cfg.autoToastMessage || 'Default welcome milestone toast')}</code>`,
                '• Usage: <code>/autotoast on|off</code> or <code>/autotoast set &lt;message&gt;</code>',
              ],
            }),
          };
        }
        const perm = await canModifyGroupConfig(params.message);
        if (!perm.allowed) return { handled: true, replyText: `🔒 ${escapeHtml(perm.reason!)}` };
        if (sub === 'on' || sub === 'off') {
          const enabled = sub === 'on';
          await saveAdvGroupConfig(chat.id, { autoToastEnabled: enabled }, userName);
          return {
            handled: true,
            replyText: `🔔 Auto-Toast ${enabled ? '<b>ENABLED ✅</b>' : '<b>DISABLED ⚪</b>'} for this chat.`,
          };
        }
        if (sub === 'set') {
          const tpl = args.replace(/^set\s+/i, '').trim();
          if (!tpl) return { handled: true, replyText: 'Usage: <code>/autotoast set &lt;toast template&gt;</code>' };
          await saveAdvGroupConfig(chat.id, { autoToastEnabled: true, autoToastMessage: tpl.slice(0, 500) }, userName);
          return {
            handled: true,
            replyText: `🔔 Auto-Toast template saved &amp; enabled:\n<code>${escapeHtml(tpl.slice(0, 500))}</code>`,
          };
        }
        return { handled: true, replyText: 'Usage: <code>/autotoast [on|off|status|set &lt;message&gt;]</code>' };
      }

      case 'autosum': {
        const cfg = await getAdvGroupConfig(chat.id);
        const sub = (argList[0] || '').toLowerCase();
        if (sub === 'on' || sub === 'off') {
          const perm = await canModifyGroupConfig(params.message);
          if (!perm.allowed) return { handled: true, replyText: `🔒 ${escapeHtml(perm.reason!)}` };
          const enabled = sub === 'on';
          await saveAdvGroupConfig(chat.id, { autoSumEnabled: enabled }, userName);
          return {
            handled: true,
            replyText: `📝 Auto-Summary setting is now <b>${enabled ? 'ENABLED ✅' : 'DISABLED ⚪'}</b>.`,
          };
        }
        if (sub === 'status') {
          return {
            handled: true,
            replyText: `📝 <b>Auto-Summary Status:</b> <b>${cfg.autoSumEnabled ? 'ON ✅' : 'OFF ⚪'}</b>\nRun <code>/autosum</code> or <code>/autosum now</code> in a group to summarize recent retained chat messages.`,
          };
        }

        // Real summary of recent retained messages in PostgreSQL
        const recent = await db
          .select({
            senderName: retainedMessages.senderName,
            textContent: retainedMessages.textContent,
            createdAt: retainedMessages.createdAt,
          })
          .from(retainedMessages)
          .where(eq(retainedMessages.telegramChatId, String(chat.id)))
          .orderBy(desc(retainedMessages.createdAt))
          .limit(35);

        const usable = recent
          .filter((r) => r.textContent && r.textContent.trim().length > 0)
          .reverse();

        if (usable.length === 0) {
          return {
            handled: true,
            replyText: '📝 No recent retained chat messages found in PostgreSQL for this chat yet. Chat a bit in the group first, then run <code>/autosum</code>!',
          };
        }

        const ai = getSharedAiClient();
        if (!ai) {
          return {
            handled: true,
            replyText: '❌ Chat summarization requires <code>GEMINI_API_KEY</code> on the server.',
          };
        }
        await sendTelegramChatAction({ chatId: chat.id, action: 'typing' });
        const transcript = usable
          .map((m) => `${m.senderName || 'Member'}: ${(m.textContent || '').slice(0, 220)}`)
          .join('\n');

        const { response, model } = await generateContentWithFallback({
          ai,
          contents: [
            {
              role: 'user',
              parts: [
                {
                  text: `Summarize the following real Telegram group chat messages concisely into key topics and takeaways:\n\n${transcript.slice(0, 7000)}`,
                },
              ],
            },
          ],
          channel: activeBotCtx?.isClone ? 'clone_bot' : 'telegram',
          feature: 'autosum',
          telegramUserId: tgUser?.id ?? null,
          telegramChatId: chat.id,
        });

        return {
          handled: true,
          replyText: formatBotCard({
            theme: 'ai',
            title: `Chat Summary (${usable.length} Real Messages)`,
            statusBadge: model,
            lines: [markdownToBasicHtml(response.text || 'Summary could not be generated.')],
          }),
        };
      }

      // ============================================================
      // 10. SOCIAL LINK METADATA & PREVIEWS (/insta, /youtube, /facebook, /x, /snap, /tiktok)
      // ============================================================
      case 'insta':
      case 'youtube':
      case 'facebook':
      case 'x':
      case 'snap':
      case 'tiktok': {
        const input = args || extractRepliedText(params.message);
        if (!input) {
          return {
            handled: true,
            replyText: formatBotCard({
              theme: 'utility',
              title: `${cmd.toUpperCase()} Media & Link Inspector`,
              lines: [
                cmd === 'youtube'
                  ? 'Usage: <code>/youtube &lt;https://youtube.com/...&gt;</code>'
                  : `Usage: <code>/${cmd} &lt;public HTTPS link&gt;</code>`,
              ],
            }),
          };
        }

        await sendTelegramChatAction({ chatId: chat.id, action: 'typing' });
        const meta = await fetchSocialLinkMetadata(cmd, input);
        if (!meta.ok) {
          return {
            handled: true,
            replyText: formatBotCard({
              theme: 'utility',
              title: `${cmd.toUpperCase()} Link Inspector`,
              statusBadge: 'UNAVAILABLE',
              lines: [
                `• <b>URL:</b> <code>${escapeHtml(meta.canonicalUrl.slice(0, 220))}</code>`,
                `• <b>Status:</b> ${escapeHtml(meta.note || 'Unable to extract metadata.')}`,
              ],
            }),
          };
        }

        const replyCard = formatBotCard({
          theme: 'video',
          title: `${cmd.toUpperCase()} Preview`,
          statusBadge: 'VERIFIED',
          lines: [
            meta.title ? `• <b>Title:</b> ${escapeHtml(meta.title.slice(0, 220))}` : '',
            meta.author ? `• <b>Creator:</b> ${escapeHtml(meta.author)}` : '',
            meta.description ? `• <b>Details:</b> ${escapeHtml(meta.description.slice(0, 380))}` : '',
            `• <b>Link:</b> <a href="${escapeHtml(meta.canonicalUrl)}">Open Original</a>`,
          ].filter(Boolean),
        });

        return {
          handled: true,
          replyText: replyCard,
          replyMarkup: {
            inline_keyboard: [[{ text: `Open on ${cmd.toUpperCase()}`, url: meta.canonicalUrl }]],
          },
        };
      }

      // ============================================================
      // 11. AES-256-GCM ENCRYPTION & DECRYPTION (/encrypt, /decrypt)
      // ============================================================
      case 'encrypt': {
        const keyFlagMatch = args.match(/^--key=(\S+)\s+([\s\S]+)$/);
        const passphrase = keyFlagMatch ? keyFlagMatch[1] : undefined;
        const plaintext = keyFlagMatch ? keyFlagMatch[2].trim() : args || extractRepliedText(params.message);

        if (!plaintext) {
          return {
            handled: true,
            replyText:
              '🔒 <b>AES-256-GCM Encryption</b>\nUsage: <code>/encrypt &lt;text&gt;</code> or <code>/encrypt --key=secret &lt;text&gt;</code>',
          };
        }

        const key = getCryptoEncryptionKey(passphrase);
        const iv = crypto.randomBytes(12);
        const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
        const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
        const tag = cipher.getAuthTag();
        const payload = `krish1:${iv.toString('base64')}:${tag.toString('base64')}:${enc.toString('base64')}`;

        return {
          handled: true,
          replyText: `🔒 <b>AES-256-GCM Encrypted</b>\n<code>${escapeHtml(payload)}</code>`,
        };
      }

      case 'decrypt': {
        const keyFlagMatch = args.match(/^--key=(\S+)\s+([\s\S]+)$/);
        const passphrase = keyFlagMatch ? keyFlagMatch[1] : undefined;
        const rawPayload = keyFlagMatch ? keyFlagMatch[2].trim() : args || extractRepliedText(params.message);

        if (!rawPayload) {
          return {
            handled: true,
            replyText:
              '🔓 <b>AES-256-GCM Decryption</b>\nUsage: <code>/decrypt &lt;krish1:...&gt;</code> or <code>/decrypt --key=secret &lt;krish1:...&gt;</code>',
          };
        }

        if (rawPayload.startsWith('krish1:')) {
          const parts = rawPayload.split(':');
          if (parts.length !== 4) {
            return { handled: true, replyText: '❌ Malformed <code>krish1:</code> encrypted payload.' };
          }
          try {
            const key = getCryptoEncryptionKey(passphrase);
            const iv = Buffer.from(parts[1], 'base64');
            const tag = Buffer.from(parts[2], 'base64');
            const ciphertext = Buffer.from(parts[3], 'base64');
            const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
            decipher.setAuthTag(tag);
            const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
            return {
              handled: true,
              replyText: `🔓 <b>Decrypted Text (AES-256-GCM Verified)</b>\n<code>${escapeHtml(plain)}</code>`,
            };
          } catch {
            return {
              handled: true,
              replyText: '❌ Decryption failed — invalid authentication tag, corrupted payload, or wrong passphrase.',
            };
          }
        }

        // Legacy Base64 fallback decode
        try {
          if (!/^[A-Za-z0-9+/=]+$/.test(rawPayload) || rawPayload.length % 4 !== 0) {
            return { handled: true, replyText: '❌ Invalid encrypted payload format.' };
          }
          const decoded = Buffer.from(rawPayload, 'base64').toString('utf8');
          if (!decoded || /[\x00-\x08\x0E-\x1F]/.test(decoded)) {
            return { handled: true, replyText: '❌ Payload is not valid UTF-8 or <code>krish1:</code> ciphertext.' };
          }
          return {
            handled: true,
            replyText: `🔓 <b>Decoded Base64 Text</b>\n<code>${escapeHtml(decoded)}</code>`,
          };
        } catch {
          return { handled: true, replyText: '❌ Invalid encrypted payload.' };
        }
      }

      default:
        return { handled: false };
    }
  } catch (err) {
    console.error(`[Advanced Command /${cmd}] Error:`, err);
    return {
      handled: true,
      replyText: `⚠️ <b>Command <code>/${escapeHtml(cmd)}</code> Error</b>\n<code>${escapeHtml(
        (err instanceof Error ? err.message : String(err)).slice(0, 260)
      )}</code>`,
    };
  }
}
