import fs from 'fs';
import path from 'path';
import sharp from 'sharp';
import {
  isChatMediaRestricted,
  isTelegramMediaRestrictedError,
  sendTelegramMessage,
  sendTelegramPhoto,
} from './telegram.ts';

export type TelegramInlineKeyboardMarkup = {
  inline_keyboard: Array<Array<Record<string, unknown>>>;
  [key: string]: unknown;
};

const BRAND_TITLE = 'KRISH GROUP RANKING PRO';
const CARD_RENDER_TIMEOUT_MS = 8500;

const ANIME_BACKDROP_FILES = {
  landscape: 'src/assets/images/anime_card_luxury_1797222236127.jpg',
  vertical: 'src/assets/images/anime_story_wrapped_1797222237920.jpg',
} as const;

const rawBackdropCache = new Map<'landscape' | 'vertical', Buffer | null>();
const resizedBackdropCache = new Map<string, Buffer>();

async function getRawAnimeBackdrop(variant: 'landscape' | 'vertical'): Promise<Buffer | null> {
  if (rawBackdropCache.has(variant)) {
    return rawBackdropCache.get(variant) ?? null;
  }
  try {
    const filePath = path.resolve(process.cwd(), ANIME_BACKDROP_FILES[variant]);
    if (!fs.existsSync(filePath)) {
      rawBackdropCache.set(variant, null);
      return null;
    }
    const buf = await fs.promises.readFile(filePath);
    rawBackdropCache.set(variant, buf);
    return buf;
  } catch {
    rawBackdropCache.set(variant, null);
    return null;
  }
}

async function getResizedAnimeBackdrop(
  variant: 'landscape' | 'vertical',
  width: number,
  height: number
): Promise<Buffer | null> {
  const cacheKey = `${variant}:${width}x${height}`;
  const existing = resizedBackdropCache.get(cacheKey);
  if (existing) return existing;

  const raw = await getRawAnimeBackdrop(variant);
  if (!raw) return null;

  try {
    const prepared = await sharp(raw)
      .resize(width, height, { fit: 'cover', position: 'centre' })
      .modulate({ brightness: 0.72, saturation: 1.08 })
      .png({ compressionLevel: 6 })
      .toBuffer();
    resizedBackdropCache.set(cacheKey, prepared);
    return prepared;
  } catch {
    return null;
  }
}

async function withRenderTimeout<T>(task: Promise<T>, timeoutMs = CARD_RENDER_TIMEOUT_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      task,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Visual card render timed out')), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Strips surrogate-pair color emojis & XML-unsafe control characters for librsvg crispness,
 * then XML-escapes reserved entities so SVG rendering never throws.
 */
function svgSafeText(input: unknown, maxLen = 64): string {
  const raw = String(input ?? '')
    .replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, '')
    .replace(/[\u200B-\u200D\uFE0E\uFE0F]/g, '')
    .replace(/[\x00-\x1F\x7F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const clipped = raw.length > maxLen ? `${raw.slice(0, Math.max(1, maxLen - 1)).trimEnd()}...` : raw;
  return clipped
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function wrapLines(text: string, maxCharsPerLine: number, maxLines: number): string[] {
  const clean = String(text ?? '')
    .replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, '')
    .replace(/[\u200B-\u200D\uFE0E\uFE0F\x00-\x1F\x7F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return [];
  const words = clean.split(' ');
  const lines: string[] = [];
  let current = '';
  for (const w of words) {
    if (!current) {
      current = w;
    } else if (`${current} ${w}`.length <= maxCharsPerLine) {
      current = `${current} ${w}`;
    } else {
      lines.push(current);
      if (lines.length >= maxLines) break;
      current = w;
    }
  }
  if (current && lines.length < maxLines) {
    lines.push(current);
  }
  return lines.slice(0, maxLines).map((line, idx) => {
    const isLastTruncated = idx === maxLines - 1 && words.join(' ').length > lines.join(' ').length + 2;
    return svgSafeText(
      isLastTruncated ? `${line.slice(0, Math.max(1, maxCharsPerLine - 3))}...` : line,
      maxCharsPerLine + 4
    );
  });
}

function fmtNum(n: number | null | undefined): string {
  const val = Number(n ?? 0);
  if (!Number.isFinite(val)) return '0';
  return Math.round(val).toLocaleString('en-US');
}

async function renderAnimeCardPng(
  svg: string,
  width: number,
  height: number,
  variant: 'landscape' | 'vertical' = 'landscape'
): Promise<Buffer> {
  return withRenderTimeout(
    (async () => {
      const svgBuffer = Buffer.from(svg, 'utf8');
      const backdrop = await getResizedAnimeBackdrop(variant, width, height);
      if (backdrop) {
        return sharp(backdrop)
          .composite([{ input: svgBuffer, top: 0, left: 0 }])
          .png({ compressionLevel: 8 })
          .toBuffer();
      }
      return sharp(svgBuffer).png({ compressionLevel: 8 }).toBuffer();
    })()
  );
}

/**
 * Kawaii Anime Luxury SVG defs:
 * Translucent velvet-twilight glass scrim over our generated anime sakura-starlight artwork,
 * accented with Pastel Pink (#F9A8D4), Lavender Purple (#C4B5FD), Sky Blue (#7DD3FC), and Soft Gold (#FDE68A).
 */
function baseDefs(width: number, height: number): string {
  return `
    <defs>
      <linearGradient id="bgGrad" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#0B0820" stop-opacity="0.72" />
        <stop offset="50%" stop-color="#140E2E" stop-opacity="0.68" />
        <stop offset="100%" stop-color="#09071A" stop-opacity="0.76" />
      </linearGradient>
      <radialGradient id="glowPink" cx="86%" cy="10%" r="52%">
        <stop offset="0%" stop-color="#F9A8D4" stop-opacity="0.26" />
        <stop offset="100%" stop-color="#F9A8D4" stop-opacity="0" />
      </radialGradient>
      <radialGradient id="glowSky" cx="14%" cy="90%" r="55%">
        <stop offset="0%" stop-color="#7DD3FC" stop-opacity="0.22" />
        <stop offset="100%" stop-color="#7DD3FC" stop-opacity="0" />
      </radialGradient>
      <linearGradient id="goldAccent" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0%" stop-color="#FDE68A" />
        <stop offset="55%" stop-color="#F9A8D4" />
        <stop offset="100%" stop-color="#C4B5FD" />
      </linearGradient>
      <linearGradient id="purpleAccent" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0%" stop-color="#C4B5FD" />
        <stop offset="100%" stop-color="#7DD3FC" />
      </linearGradient>
      <linearGradient id="cardGlass" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#15102E" stop-opacity="0.86" />
        <stop offset="100%" stop-color="#0D0A22" stop-opacity="0.90" />
      </linearGradient>
      <linearGradient id="topBar" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0%" stop-color="#F9A8D4" />
        <stop offset="50%" stop-color="#C4B5FD" />
        <stop offset="100%" stop-color="#7DD3FC" />
      </linearGradient>
    </defs>
    <rect width="${width}" height="${height}" fill="url(#bgGrad)" />
    <rect width="${width}" height="${height}" fill="url(#glowPink)" />
    <rect width="${width}" height="${height}" fill="url(#glowSky)" />
    <rect x="0" y="0" width="${width}" height="7" fill="url(#topBar)" />
    <rect x="20" y="20" width="${width - 40}" height="${height - 40}" rx="24" fill="none" stroke="rgba(249,168,212,0.22)" stroke-width="1.5" />
  `;
}

// ============================================================
// TEMPLATE 1. Global Ranking Card (/rankings, /globalrank) (1200x760)
// ============================================================
export interface RankingsCardRow {
  rank: number;
  name: string;
  subtitle?: string;
  metricValue: string;
  metricLabel?: string;
}

export async function renderRankingsCardPng(params: {
  title: string;
  subtitle: string;
  badgeText: string;
  rows: RankingsCardRow[];
  footerLeft?: string;
  footerRight?: string;
}): Promise<Buffer> {
  const W = 1200;
  const H = 760;
  const rows = params.rows.slice(0, 8);

  const rowBlocks = rows
    .map((r, idx) => {
      const y = 178 + idx * 62;
      const isTop3 = r.rank <= 3;
      const medalColor =
        r.rank === 1 ? '#FDE68A' : r.rank === 2 ? '#E2E8F0' : r.rank === 3 ? '#F9A8D4' : '#C4B5FD';
      const rowFill = isTop3 ? 'rgba(249, 168, 212, 0.13)' : 'rgba(15, 11, 34, 0.72)';
      const rowStroke = isTop3 ? 'rgba(253, 230, 138, 0.50)' : 'rgba(196, 181, 253, 0.30)';
      return `
        <g transform="translate(56, ${y})">
          <rect width="1088" height="52" rx="14" fill="${rowFill}" stroke="${rowStroke}" stroke-width="1.3" />
          <rect x="10" y="9" width="52" height="34" rx="9" fill="${medalColor}" fill-opacity="${isTop3 ? '0.24' : '0.16'}" stroke="${medalColor}" stroke-width="1.1" />
          <text x="36" y="32" text-anchor="middle" fill="${medalColor}" font-family="DejaVu Sans, Arial, sans-serif" font-size="18" font-weight="800">#${r.rank}</text>
          <text x="82" y="27" fill="#FFFFFF" font-family="DejaVu Sans, Arial, sans-serif" font-size="20" font-weight="700">${svgSafeText(r.name, 42)}</text>
          ${
            r.subtitle
              ? `<text x="82" y="44" fill="#CBD5E1" font-family="DejaVu Sans, Arial, sans-serif" font-size="13">${svgSafeText(r.subtitle, 56)}</text>`
              : ''
          }
          <text x="1064" y="28" text-anchor="end" fill="#FDE68A" font-family="DejaVu Sans, Arial, sans-serif" font-size="20" font-weight="800">${svgSafeText(r.metricValue, 22)}</text>
          ${
            r.metricLabel
              ? `<text x="1064" y="44" text-anchor="end" fill="#C4B5FD" font-family="DejaVu Sans, Arial, sans-serif" font-size="12">${svgSafeText(r.metricLabel, 24)}</text>`
              : ''
          }
        </g>
      `;
    })
    .join('');

  const emptyBlock =
    rows.length === 0
      ? `<text x="600" y="400" text-anchor="middle" fill="#CBD5E1" font-family="DejaVu Sans, Arial, sans-serif" font-size="24">No recorded ranking entries yet for this period.</text>`
      : '';

  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
      ${baseDefs(W, H)}
      <text x="56" y="54" fill="#F9A8D4" font-family="DejaVu Sans, Arial, sans-serif" font-size="15" font-weight="800" letter-spacing="3">${svgSafeText(BRAND_TITLE)}</text>
      <rect x="896" y="30" width="248" height="34" rx="12" fill="rgba(196, 181, 253, 0.22)" stroke="#C4B5FD" stroke-width="1.3" />
      <text x="1020" y="52" text-anchor="middle" fill="#F8FAFC" font-family="DejaVu Sans, Arial, sans-serif" font-size="14" font-weight="800">${svgSafeText(params.badgeText, 24)}</text>
      <text x="56" y="106" fill="#FFFFFF" font-family="DejaVu Sans, Arial, sans-serif" font-size="40" font-weight="900">${svgSafeText(params.title, 36)}</text>
      <text x="56" y="140" fill="#DDD6FE" font-family="DejaVu Sans, Arial, sans-serif" font-size="18">${svgSafeText(params.subtitle, 78)}</text>
      <line x1="56" y1="158" x2="1144" y2="158" stroke="rgba(249, 168, 212, 0.35)" stroke-width="1.5" />
      ${rowBlocks}
      ${emptyBlock}
      <line x1="56" y1="696" x2="1144" y2="696" stroke="rgba(196, 181, 253, 0.30)" stroke-width="1" />
      <text x="56" y="728" fill="#CBD5E1" font-family="DejaVu Sans, Arial, sans-serif" font-size="15">${svgSafeText(params.footerLeft || 'Live PostgreSQL Verified Rankings', 60)}</text>
      <text x="1144" y="728" text-anchor="end" fill="#FDE68A" font-family="DejaVu Sans, Arial, sans-serif" font-size="15" font-weight="800">${svgSafeText(params.footerRight || '@cchatfightbot', 36)}</text>
    </svg>
  `;
  return renderAnimeCardPng(svg, W, H, 'landscape');
}

// ============================================================
// TEMPLATE 2. Group Ranking Card (/grouprank, /topgroups) (1200x760)
// ============================================================
export async function renderGroupRankingCardPng(params: {
  groupTitle: string;
  globalRank: string;
  score: number;
  messagesCount: number;
  activeMembers: number;
  topMembers: RankingsCardRow[];
}): Promise<Buffer> {
  return renderRankingsCardPng({
    title: `GROUP RANK: ${params.groupTitle}`,
    subtitle: `Global Standing ${params.globalRank}  •  Score ${fmtNum(params.score)}  •  ${fmtNum(params.messagesCount)} msgs  •  ${fmtNum(params.activeMembers)} active`,
    badgeText: `GROUP ${params.globalRank}`,
    rows: params.topMembers,
    footerLeft: 'Anime Luxury Group Ranking Card',
    footerRight: '@cchatfightbot',
  });
}

// ============================================================
// TEMPLATE 3. User Profile Card (/userinfo, /profile) (1200x720)
// ============================================================
export async function renderUserInfoCardPng(params: {
  displayName: string;
  username?: string | null;
  telegramUserId: string;
  rankLabel: string;
  level: number;
  xp: number;
  coins: number;
  messages: number;
  streak: number;
  statusLabel: string;
  groupTitle?: string;
}): Promise<Buffer> {
  const W = 1200;
  const H = 720;
  const initials =
    svgSafeText(params.displayName, 20)
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((s) => s[0]?.toUpperCase() || '')
      .join('') || 'U';

  const stats = [
    { label: 'COINS BALANCE', value: fmtNum(params.coins), color: '#FDE68A' },
    { label: 'TOTAL XP', value: fmtNum(params.xp), color: '#F9A8D4' },
    { label: 'LEVEL', value: `Lv. ${params.level}`, color: '#7DD3FC' },
    { label: 'MESSAGES', value: fmtNum(params.messages), color: '#FDE68A' },
    { label: 'ACTIVE STREAK', value: `${params.streak}d`, color: '#C4B5FD' },
    { label: 'GLOBAL / GROUP RANK', value: svgSafeText(params.rankLabel, 14), color: '#FFFFFF' },
  ];

  const statTiles = stats
    .map((st, idx) => {
      const col = idx % 3;
      const row = Math.floor(idx / 3);
      const x = 56 + col * 371;
      const y = 310 + row * 164;
      return `
        <g transform="translate(${x}, ${y})">
          <rect width="346" height="140" rx="18" fill="url(#cardGlass)" stroke="rgba(249,168,212,0.40)" stroke-width="1.4" />
          <text x="24" y="42" fill="#CBD5E1" font-family="DejaVu Sans, Arial, sans-serif" font-size="14" font-weight="700" letter-spacing="1">${st.label}</text>
          <text x="24" y="102" fill="${st.color}" font-family="DejaVu Sans, Arial, sans-serif" font-size="40" font-weight="900">${st.value}</text>
        </g>
      `;
    })
    .join('');

  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
      ${baseDefs(W, H)}
      <text x="56" y="52" fill="#F9A8D4" font-family="DejaVu Sans, Arial, sans-serif" font-size="15" font-weight="800" letter-spacing="3">${svgSafeText(BRAND_TITLE)}</text>
      <rect x="900" y="28" width="244" height="34" rx="12" fill="rgba(249,168,212,0.22)" stroke="#F9A8D4" stroke-width="1.3" />
      <text x="1022" y="50" text-anchor="middle" fill="#FFFFFF" font-family="DejaVu Sans, Arial, sans-serif" font-size="14" font-weight="800">${svgSafeText(params.statusLabel, 22)}</text>

      <rect x="56" y="84" width="1088" height="192" rx="22" fill="url(#cardGlass)" stroke="rgba(253,230,138,0.50)" stroke-width="1.6" />
      <circle cx="156" cy="180" r="58" fill="rgba(249,168,212,0.22)" stroke="#F9A8D4" stroke-width="3" />
      <text x="156" y="196" text-anchor="middle" fill="#FDE68A" font-family="DejaVu Sans, Arial, sans-serif" font-size="44" font-weight="900">${initials}</text>
      <text x="246" y="156" fill="#FFFFFF" font-family="DejaVu Sans, Arial, sans-serif" font-size="38" font-weight="900">${svgSafeText(params.displayName, 30)}</text>
      <text x="246" y="196" fill="#C4B5FD" font-family="DejaVu Sans, Arial, sans-serif" font-size="22" font-weight="700">${svgSafeText(params.username ? `@${params.username.replace(/^@/, '')}` : 'No @username set', 32)}  •  ID: ${svgSafeText(params.telegramUserId, 20)}</text>
      <text x="246" y="234" fill="#7DD3FC" font-family="DejaVu Sans, Arial, sans-serif" font-size="17" font-weight="600">${svgSafeText(params.groupTitle ? `Group: ${params.groupTitle}` : 'KRISH Anime Arena Verified Profile', 54)}</text>

      ${statTiles}

      <text x="56" y="684" fill="#CBD5E1" font-family="DejaVu Sans, Arial, sans-serif" font-size="15">Anime Luxury Verified Profile Card</text>
      <text x="1144" y="684" text-anchor="end" fill="#FDE68A" font-family="DejaVu Sans, Arial, sans-serif" font-size="15" font-weight="800">@cchatfightbot</text>
    </svg>
  `;
  return renderAnimeCardPng(svg, W, H, 'landscape');
}

export const renderUserProfileCardPng = renderUserInfoCardPng;

// ============================================================
// TEMPLATE 4. Daily Ranking Card (/today, /daily) (1200x760)
// ============================================================
export async function renderTodayReportPng(params: {
  dateLabel: string;
  scopeTitle: string;
  totalMessagesToday: number;
  activeMembersToday: number;
  deltaLabel: string;
  topLeaders: Array<{ rank: number; name: string; count: number }>;
}): Promise<Buffer> {
  const W = 1200;
  const H = 760;
  const leaders = params.topLeaders.slice(0, 6);

  const leaderRows = leaders
    .map((l, idx) => {
      const y = 310 + idx * 62;
      const color = idx === 0 ? '#FDE68A' : idx === 1 ? '#E2E8F0' : idx === 2 ? '#F9A8D4' : '#7DD3FC';
      return `
        <g transform="translate(56, ${y})">
          <rect width="1088" height="50" rx="14" fill="rgba(15, 11, 34, 0.78)" stroke="${color}" stroke-opacity="0.45" stroke-width="1.3" />
          <text x="24" y="32" fill="${color}" font-family="DejaVu Sans, Arial, sans-serif" font-size="19" font-weight="800">#${l.rank}</text>
          <text x="76" y="32" fill="#FFFFFF" font-family="DejaVu Sans, Arial, sans-serif" font-size="20" font-weight="700">${svgSafeText(l.name, 42)}</text>
          <text x="1062" y="32" text-anchor="end" fill="#FDE68A" font-family="DejaVu Sans, Arial, sans-serif" font-size="20" font-weight="800">${fmtNum(l.count)} today</text>
        </g>
      `;
    })
    .join('');

  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
      ${baseDefs(W, H)}
      <text x="56" y="54" fill="#F9A8D4" font-family="DejaVu Sans, Arial, sans-serif" font-size="15" font-weight="800" letter-spacing="3">${svgSafeText(BRAND_TITLE)}</text>
      <rect x="910" y="30" width="234" height="34" rx="12" fill="rgba(253,230,138,0.20)" stroke="#FDE68A" stroke-width="1.3" />
      <text x="1027" y="52" text-anchor="middle" fill="#FDE68A" font-family="DejaVu Sans, Arial, sans-serif" font-size="15" font-weight="800">${svgSafeText(params.dateLabel, 22)}</text>
      <text x="56" y="106" fill="#FFFFFF" font-family="DejaVu Sans, Arial, sans-serif" font-size="40" font-weight="900">DAILY RANKING DROP</text>
      <text x="56" y="138" fill="#DDD6FE" font-family="DejaVu Sans, Arial, sans-serif" font-size="18">${svgSafeText(params.scopeTitle, 64)}</text>

      <g transform="translate(56, 162)">
        <rect width="346" height="108" rx="16" fill="url(#cardGlass)" stroke="rgba(253,230,138,0.45)" stroke-width="1.4" />
        <text x="22" y="36" fill="#CBD5E1" font-family="DejaVu Sans, Arial, sans-serif" font-size="14" font-weight="700">MESSAGES TODAY</text>
        <text x="22" y="84" fill="#FDE68A" font-family="DejaVu Sans, Arial, sans-serif" font-size="38" font-weight="900">${fmtNum(params.totalMessagesToday)}</text>
      </g>
      <g transform="translate(427, 162)">
        <rect width="346" height="108" rx="16" fill="url(#cardGlass)" stroke="rgba(249,168,212,0.45)" stroke-width="1.4" />
        <text x="22" y="36" fill="#CBD5E1" font-family="DejaVu Sans, Arial, sans-serif" font-size="14" font-weight="700">ACTIVE PARTICIPANTS</text>
        <text x="22" y="84" fill="#F9A8D4" font-family="DejaVu Sans, Arial, sans-serif" font-size="38" font-weight="900">${fmtNum(params.activeMembersToday)}</text>
      </g>
      <g transform="translate(798, 162)">
        <rect width="346" height="108" rx="16" fill="url(#cardGlass)" stroke="rgba(125,211,252,0.45)" stroke-width="1.4" />
        <text x="22" y="36" fill="#CBD5E1" font-family="DejaVu Sans, Arial, sans-serif" font-size="14" font-weight="700">VS YESTERDAY</text>
        <text x="22" y="84" fill="#7DD3FC" font-family="DejaVu Sans, Arial, sans-serif" font-size="32" font-weight="900">${svgSafeText(params.deltaLabel, 18)}</text>
      </g>

      <text x="56" y="298" fill="#F9A8D4" font-family="DejaVu Sans, Arial, sans-serif" font-size="16" font-weight="800" letter-spacing="2">TOP DAILY PERFORMERS</text>
      ${
        leaderRows ||
        `<text x="600" y="480" text-anchor="middle" fill="#CBD5E1" font-family="DejaVu Sans, Arial, sans-serif" font-size="22">No recorded daily messages yet today.</text>`
      }

      <line x1="56" y1="696" x2="1144" y2="696" stroke="rgba(196, 181, 253, 0.30)" stroke-width="1" />
      <text x="56" y="728" fill="#CBD5E1" font-family="DejaVu Sans, Arial, sans-serif" font-size="15">Daily Snapshot Persisted in PostgreSQL</text>
      <text x="1144" y="728" text-anchor="end" fill="#FDE68A" font-family="DejaVu Sans, Arial, sans-serif" font-size="15" font-weight="800">@cchatfightbot</text>
    </svg>
  `;
  return renderAnimeCardPng(svg, W, H, 'landscape');
}

// ============================================================
// TEMPLATE 5. Weekly Ranking Card (/weekly) (1200x760)
// ============================================================
export async function renderWeeklyRankingCardPng(params: {
  weekLabel: string;
  scopeTitle: string;
  totalMessages: number;
  rows: RankingsCardRow[];
}): Promise<Buffer> {
  return renderRankingsCardPng({
    title: 'WEEKLY RANKING ARENA',
    subtitle: `${params.scopeTitle}  •  ${fmtNum(params.totalMessages)} recorded weekly messages`,
    badgeText: `WEEKLY • ${params.weekLabel}`,
    rows: params.rows,
    footerLeft: '7-Day Verified PostgreSQL Activity Window',
    footerRight: '@cchatfightbot',
  });
}

// ============================================================
// TEMPLATE 6. Monthly Ranking Card (/monthly) (1200x760)
// ============================================================
export async function renderMonthlyRankingCardPng(params: {
  monthLabel: string;
  scopeTitle: string;
  totalMessages: number;
  rows: RankingsCardRow[];
}): Promise<Buffer> {
  return renderRankingsCardPng({
    title: 'MONTHLY RANKING ARENA',
    subtitle: `${params.scopeTitle}  •  ${fmtNum(params.totalMessages)} recorded monthly messages`,
    badgeText: `MONTHLY • ${params.monthLabel}`,
    rows: params.rows,
    footerLeft: '30-Day Verified PostgreSQL Activity Window',
    footerRight: '@cchatfightbot',
  });
}

// ============================================================
// TEMPLATE 7. Wrapped Summary Card (/wrapped) (1080x1920 Vertical Story)
// ============================================================
export async function renderWrappedStoryPng(params: {
  year: number;
  groupTitle: string;
  rankLabel: string;
  totalMessages: number;
  activeMembers: number;
  totalMembers: number;
  growthLabel: string;
  topContributors: Array<{ name: string; messages: number }>;
  monthlyBars: Array<{ label: string; count: number }>;
  popularGames: string[];
  peakDayLabel: string;
  achievements: string[];
  dataNote: string;
}): Promise<Buffer> {
  const W = 1080;
  const H = 1920;

  const contribRows = params.topContributors
    .slice(0, 5)
    .map((c, idx) => {
      const y = 780 + idx * 74;
      const accent = idx === 0 ? '#FDE68A' : idx === 1 ? '#E2E8F0' : idx === 2 ? '#F9A8D4' : '#7DD3FC';
      return `
        <g transform="translate(72, ${y})">
          <rect width="936" height="60" rx="16" fill="rgba(15, 11, 34, 0.80)" stroke="${accent}" stroke-opacity="0.48" stroke-width="1.3" />
          <text x="26" y="38" fill="${accent}" font-family="DejaVu Sans, Arial, sans-serif" font-size="24" font-weight="900">#${idx + 1}</text>
          <text x="86" y="38" fill="#FFFFFF" font-family="DejaVu Sans, Arial, sans-serif" font-size="24" font-weight="700">${svgSafeText(c.name, 28)}</text>
          <text x="910" y="38" text-anchor="end" fill="#FDE68A" font-family="DejaVu Sans, Arial, sans-serif" font-size="22" font-weight="800">${fmtNum(c.messages)} msgs</text>
        </g>
      `;
    })
    .join('');

  const bars = params.monthlyBars.slice(-6);
  const maxBar = Math.max(1, ...bars.map((b) => b.count));
  const barWidth = 112;
  const barGap = 36;
  const startX = 110;
  const barBlocks = bars
    .map((b, idx) => {
      const x = startX + idx * (barWidth + barGap);
      const h = Math.max(12, Math.round((b.count / maxBar) * 165));
      const y = 1405 - h;
      return `
        <g>
          <rect x="${x}" y="${y}" width="${barWidth}" height="${h}" rx="10" fill="${idx === bars.length - 1 ? 'url(#goldAccent)' : 'url(#purpleAccent)'}" />
          <text x="${x + barWidth / 2}" y="${y - 10}" text-anchor="middle" fill="#FFFFFF" font-family="DejaVu Sans, Arial, sans-serif" font-size="16" font-weight="700">${fmtNum(b.count)}</text>
          <text x="${x + barWidth / 2}" y="1434" text-anchor="middle" fill="#CBD5E1" font-family="DejaVu Sans, Arial, sans-serif" font-size="16">${svgSafeText(b.label, 8)}</text>
        </g>
      `;
    })
    .join('');

  const gamesText =
    params.popularGames.length > 0 ? params.popularGames.slice(0, 3).join('  |  ') : 'No recorded game matches yet';
  const achText =
    params.achievements.length > 0 ? params.achievements.slice(0, 3).join('  |  ') : 'No unlocked achievements yet';

  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
      ${baseDefs(W, H)}
      <text x="540" y="96" text-anchor="middle" fill="#F9A8D4" font-family="DejaVu Sans, Arial, sans-serif" font-size="22" font-weight="800" letter-spacing="5">${svgSafeText(BRAND_TITLE)}</text>
      <text x="540" y="182" text-anchor="middle" fill="#FFFFFF" font-family="DejaVu Sans, Arial, sans-serif" font-size="74" font-weight="900">WRAPPED ${params.year}</text>
      <rect x="270" y="212" width="540" height="48" rx="16" fill="rgba(249,168,212,0.22)" stroke="#F9A8D4" stroke-width="1.6" />
      <text x="540" y="244" text-anchor="middle" fill="#FFFFFF" font-family="DejaVu Sans, Arial, sans-serif" font-size="24" font-weight="800">${svgSafeText(params.groupTitle, 32)}</text>

      <g transform="translate(72, 304)">
        <rect width="452" height="168" rx="20" fill="url(#cardGlass)" stroke="rgba(253,230,138,0.50)" stroke-width="1.6" />
        <text x="28" y="46" fill="#CBD5E1" font-family="DejaVu Sans, Arial, sans-serif" font-size="20" font-weight="700">RECORDED MESSAGES</text>
        <text x="28" y="114" fill="#FDE68A" font-family="DejaVu Sans, Arial, sans-serif" font-size="54" font-weight="900">${fmtNum(params.totalMessages)}</text>
        <text x="28" y="148" fill="#E2E8F0" font-family="DejaVu Sans, Arial, sans-serif" font-size="18">Peak Day: ${svgSafeText(params.peakDayLabel, 24)}</text>
      </g>
      <g transform="translate(556, 304)">
        <rect width="452" height="168" rx="20" fill="url(#cardGlass)" stroke="rgba(249,168,212,0.50)" stroke-width="1.6" />
        <text x="28" y="46" fill="#CBD5E1" font-family="DejaVu Sans, Arial, sans-serif" font-size="20" font-weight="700">ACTIVE / TOTAL MEMBERS</text>
        <text x="28" y="114" fill="#F9A8D4" font-family="DejaVu Sans, Arial, sans-serif" font-size="52" font-weight="900">${fmtNum(params.activeMembers)}</text>
        <text x="28" y="148" fill="#E2E8F0" font-family="DejaVu Sans, Arial, sans-serif" font-size="18">Community Size: ${fmtNum(params.totalMembers)}</text>
      </g>
      <g transform="translate(72, 496)">
        <rect width="452" height="156" rx="20" fill="url(#cardGlass)" stroke="rgba(196,181,253,0.48)" stroke-width="1.6" />
        <text x="28" y="46" fill="#CBD5E1" font-family="DejaVu Sans, Arial, sans-serif" font-size="20" font-weight="700">GLOBAL RANKING</text>
        <text x="28" y="110" fill="#FFFFFF" font-family="DejaVu Sans, Arial, sans-serif" font-size="48" font-weight="900">${svgSafeText(params.rankLabel, 18)}</text>
        <text x="28" y="140" fill="#E2E8F0" font-family="DejaVu Sans, Arial, sans-serif" font-size="17">Verified Network Position</text>
      </g>
      <g transform="translate(556, 496)">
        <rect width="452" height="156" rx="20" fill="url(#cardGlass)" stroke="rgba(125,211,252,0.48)" stroke-width="1.6" />
        <text x="28" y="46" fill="#CBD5E1" font-family="DejaVu Sans, Arial, sans-serif" font-size="20" font-weight="700">ACTIVITY GROWTH</text>
        <text x="28" y="110" fill="#7DD3FC" font-family="DejaVu Sans, Arial, sans-serif" font-size="44" font-weight="900">${svgSafeText(params.growthLabel, 20)}</text>
        <text x="28" y="140" fill="#E2E8F0" font-family="DejaVu Sans, Arial, sans-serif" font-size="17">Recorded Period Comparison</text>
      </g>

      <text x="72" y="746" fill="#FDE68A" font-family="DejaVu Sans, Arial, sans-serif" font-size="26" font-weight="800" letter-spacing="2">TOP CONTRIBUTORS</text>
      ${
        contribRows ||
        `<text x="540" y="920" text-anchor="middle" fill="#CBD5E1" font-family="DejaVu Sans, Arial, sans-serif" font-size="24">No recorded member contributions yet.</text>`
      }

      <text x="72" y="1194" fill="#F9A8D4" font-family="DejaVu Sans, Arial, sans-serif" font-size="26" font-weight="800" letter-spacing="2">MONTHLY ACTIVITY</text>
      <rect x="72" y="1216" width="936" height="246" rx="20" fill="url(#cardGlass)" stroke="rgba(196,181,253,0.40)" stroke-width="1.5" />
      ${
        barBlocks ||
        `<text x="540" y="1348" text-anchor="middle" fill="#CBD5E1" font-family="DejaVu Sans, Arial, sans-serif" font-size="22">Historical monthly breakdown unavailable.</text>`
      }

      <g transform="translate(72, 1500)">
        <rect width="936" height="118" rx="18" fill="url(#cardGlass)" stroke="rgba(253,230,138,0.40)" stroke-width="1.5" />
        <text x="28" y="42" fill="#FDE68A" font-family="DejaVu Sans, Arial, sans-serif" font-size="20" font-weight="800">MOST POPULAR GAMES</text>
        <text x="28" y="88" fill="#FFFFFF" font-family="DejaVu Sans, Arial, sans-serif" font-size="23" font-weight="600">${svgSafeText(gamesText, 64)}</text>
      </g>
      <g transform="translate(72, 1642)">
        <rect width="936" height="118" rx="18" fill="url(#cardGlass)" stroke="rgba(249,168,212,0.40)" stroke-width="1.5" />
        <text x="28" y="42" fill="#F9A8D4" font-family="DejaVu Sans, Arial, sans-serif" font-size="20" font-weight="800">GROUP ACHIEVEMENTS</text>
        <text x="28" y="88" fill="#FFFFFF" font-family="DejaVu Sans, Arial, sans-serif" font-size="23" font-weight="600">${svgSafeText(achText, 64)}</text>
      </g>

      <text x="540" y="1822" text-anchor="middle" fill="#CBD5E1" font-family="DejaVu Sans, Arial, sans-serif" font-size="18">${svgSafeText(params.dataNote, 78)}</text>
      <text x="540" y="1868" text-anchor="middle" fill="#FDE68A" font-family="DejaVu Sans, Arial, sans-serif" font-size="22" font-weight="800" letter-spacing="2">@cchatfightbot  •  ${svgSafeText(BRAND_TITLE)}</text>
    </svg>
  `;
  return renderAnimeCardPng(svg, W, H, 'vertical');
}

// ============================================================
// TEMPLATE 7B. Personal Wrapped 2026 Story Card (1080x1920 Vertical PNG)
// ============================================================
export async function renderPersonalWrappedStoryPng(params: {
  year: number;
  displayName: string;
  username?: string | null;
  rankLabel: string;
  level: number;
  xp: number;
  coins: number;
  streakDays: number;
  bestStreak: number;
  totalMessages: number;
  gamesWon: number;
  topGroups: Array<{ title: string; messages: number }>;
  achievements: string[];
  dataNote: string;
}): Promise<Buffer> {
  const W = 1080;
  const H = 1920;

  const groupRows = params.topGroups
    .slice(0, 5)
    .map((g, idx) => {
      const y = 840 + idx * 84;
      const accent = idx === 0 ? '#FDE68A' : idx === 1 ? '#E2E8F0' : idx === 2 ? '#F9A8D4' : '#7DD3FC';
      return `
        <g transform="translate(72, ${y})">
          <rect width="936" height="68" rx="16" fill="rgba(15, 11, 34, 0.82)" stroke="${accent}" stroke-opacity="0.48" stroke-width="1.3" />
          <text x="26" y="42" fill="${accent}" font-family="DejaVu Sans, Arial, sans-serif" font-size="24" font-weight="900">#${idx + 1}</text>
          <text x="86" y="42" fill="#FFFFFF" font-family="DejaVu Sans, Arial, sans-serif" font-size="24" font-weight="700">${svgSafeText(g.title, 28)}</text>
          <text x="910" y="42" text-anchor="end" fill="#FDE68A" font-family="DejaVu Sans, Arial, sans-serif" font-size="22" font-weight="800">${fmtNum(g.messages)} msgs</text>
        </g>
      `;
    })
    .join('');

  const achRows = params.achievements
    .slice(0, 4)
    .map((a, idx) => {
      const col = idx % 2;
      const row = Math.floor(idx / 2);
      const x = 72 + col * 480;
      const y = 1380 + row * 116;
      const accent = idx % 2 === 0 ? '#FDE68A' : '#F9A8D4';
      return `
        <g transform="translate(${x}, ${y})">
          <rect width="456" height="96" rx="18" fill="url(#cardGlass)" stroke="${accent}" stroke-opacity="0.48" stroke-width="1.4" />
          <text x="24" y="42" fill="${accent}" font-family="DejaVu Sans, Arial, sans-serif" font-size="16" font-weight="800">UNLOCKED MILESTONE</text>
          <text x="24" y="74" fill="#FFFFFF" font-family="DejaVu Sans, Arial, sans-serif" font-size="22" font-weight="700">${svgSafeText(a, 28)}</text>
        </g>
      `;
    })
    .join('');

  const handleLabel = params.username ? `@${params.username.replace(/^@/, '')}` : 'KRISH ARENA COMPETITOR';

  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
      ${baseDefs(W, H)}
      <text x="540" y="96" text-anchor="middle" fill="#F9A8D4" font-family="DejaVu Sans, Arial, sans-serif" font-size="22" font-weight="800" letter-spacing="5">${svgSafeText(BRAND_TITLE)}</text>
      <text x="540" y="182" text-anchor="middle" fill="#FFFFFF" font-family="DejaVu Sans, Arial, sans-serif" font-size="70" font-weight="900">MY WRAPPED ${params.year}</text>
      <rect x="220" y="214" width="640" height="54" rx="16" fill="rgba(249,168,212,0.22)" stroke="#F9A8D4" stroke-width="1.6" />
      <text x="540" y="249" text-anchor="middle" fill="#FFFFFF" font-family="DejaVu Sans, Arial, sans-serif" font-size="26" font-weight="800">${svgSafeText(params.displayName, 28)}  •  ${svgSafeText(handleLabel, 20)}</text>

      <g transform="translate(72, 308)">
        <rect width="452" height="162" rx="20" fill="url(#cardGlass)" stroke="rgba(253,230,138,0.50)" stroke-width="1.6" />
        <text x="28" y="46" fill="#CBD5E1" font-family="DejaVu Sans, Arial, sans-serif" font-size="19" font-weight="700">GLOBAL RANKING</text>
        <text x="28" y="112" fill="#FDE68A" font-family="DejaVu Sans, Arial, sans-serif" font-size="52" font-weight="900">${svgSafeText(params.rankLabel, 16)}</text>
        <text x="28" y="144" fill="#E2E8F0" font-family="DejaVu Sans, Arial, sans-serif" font-size="17">Level ${params.level} Competitor</text>
      </g>
      <g transform="translate(556, 308)">
        <rect width="452" height="162" rx="20" fill="url(#cardGlass)" stroke="rgba(249,168,212,0.50)" stroke-width="1.6" />
        <text x="28" y="46" fill="#CBD5E1" font-family="DejaVu Sans, Arial, sans-serif" font-size="19" font-weight="700">VERIFIED MESSAGES</text>
        <text x="28" y="112" fill="#F9A8D4" font-family="DejaVu Sans, Arial, sans-serif" font-size="52" font-weight="900">${fmtNum(params.totalMessages)}</text>
        <text x="28" y="144" fill="#E2E8F0" font-family="DejaVu Sans, Arial, sans-serif" font-size="17">Across Active Communities</text>
      </g>

      <g transform="translate(72, 494)">
        <rect width="452" height="156" rx="20" fill="url(#cardGlass)" stroke="rgba(125,211,252,0.48)" stroke-width="1.6" />
        <text x="28" y="46" fill="#CBD5E1" font-family="DejaVu Sans, Arial, sans-serif" font-size="19" font-weight="700">XP &amp; COINS</text>
        <text x="28" y="106" fill="#7DD3FC" font-family="DejaVu Sans, Arial, sans-serif" font-size="44" font-weight="900">${fmtNum(params.xp)} XP</text>
        <text x="28" y="138" fill="#FDE68A" font-family="DejaVu Sans, Arial, sans-serif" font-size="18">${fmtNum(params.coins)} Coins Balance</text>
      </g>
      <g transform="translate(556, 494)">
        <rect width="452" height="156" rx="20" fill="url(#cardGlass)" stroke="rgba(196,181,253,0.48)" stroke-width="1.6" />
        <text x="28" y="46" fill="#CBD5E1" font-family="DejaVu Sans, Arial, sans-serif" font-size="19" font-weight="700">STREAK &amp; VICTORIES</text>
        <text x="28" y="106" fill="#FFFFFF" font-family="DejaVu Sans, Arial, sans-serif" font-size="44" font-weight="900">${params.streakDays}d Streak</text>
        <text x="28" y="138" fill="#E2E8F0" font-family="DejaVu Sans, Arial, sans-serif" font-size="18">Best: ${params.bestStreak}d  •  ${fmtNum(params.gamesWon)} Game Wins</text>
      </g>

      <text x="72" y="796" fill="#FDE68A" font-family="DejaVu Sans, Arial, sans-serif" font-size="26" font-weight="800" letter-spacing="2">YOUR MOST ACTIVE GROUPS</text>
      ${
        groupRows ||
        `<text x="540" y="990" text-anchor="middle" fill="#CBD5E1" font-family="DejaVu Sans, Arial, sans-serif" font-size="24">Join active tracked groups to record group stats.</text>`
      }

      <text x="72" y="1340" fill="#F9A8D4" font-family="DejaVu Sans, Arial, sans-serif" font-size="26" font-weight="800" letter-spacing="2">PERSONAL ACHIEVEMENTS</text>
      ${
        achRows ||
        `<text x="540" y="1480" text-anchor="middle" fill="#CBD5E1" font-family="DejaVu Sans, Arial, sans-serif" font-size="24">Complete Arena missions to unlock milestone badges!</text>`
      }

      <text x="540" y="1822" text-anchor="middle" fill="#CBD5E1" font-family="DejaVu Sans, Arial, sans-serif" font-size="18">${svgSafeText(params.dataNote, 78)}</text>
      <text x="540" y="1868" text-anchor="middle" fill="#FDE68A" font-family="DejaVu Sans, Arial, sans-serif" font-size="22" font-weight="800" letter-spacing="2">@cchatfightbot  •  ${svgSafeText(BRAND_TITLE)}</text>
    </svg>
  `;
  return renderAnimeCardPng(svg, W, H, 'vertical');
}

// ============================================================
// TEMPLATE 8. Achievement Card (/memberachievements, /mybadges) (1200x720)
// ============================================================
export async function renderAchievementCardPng(params: {
  memberName: string;
  level: number;
  totalUnlocked: number;
  badges: Array<{ title: string; subtitle: string; tier: 'gold' | 'pink' | 'sky' }>;
}): Promise<Buffer> {
  const W = 1200;
  const H = 720;
  const badges = params.badges.slice(0, 6);

  const badgeTiles = badges
    .map((b, idx) => {
      const col = idx % 2;
      const row = Math.floor(idx / 2);
      const x = 56 + col * 556;
      const y = 212 + row * 148;
      const accent = b.tier === 'gold' ? '#FDE68A' : b.tier === 'pink' ? '#F9A8D4' : '#7DD3FC';
      return `
        <g transform="translate(${x}, ${y})">
          <rect width="532" height="126" rx="18" fill="url(#cardGlass)" stroke="${accent}" stroke-opacity="0.55" stroke-width="1.5" />
          <circle cx="52" cy="63" r="26" fill="${accent}" fill-opacity="0.22" stroke="${accent}" stroke-width="2" />
          <text x="52" y="71" text-anchor="middle" fill="${accent}" font-family="DejaVu Sans, Arial, sans-serif" font-size="22" font-weight="900">★</text>
          <text x="96" y="54" fill="#FFFFFF" font-family="DejaVu Sans, Arial, sans-serif" font-size="22" font-weight="800">${svgSafeText(b.title, 30)}</text>
          <text x="96" y="88" fill="#CBD5E1" font-family="DejaVu Sans, Arial, sans-serif" font-size="16">${svgSafeText(b.subtitle, 42)}</text>
        </g>
      `;
    })
    .join('');

  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
      ${baseDefs(W, H)}
      <text x="56" y="52" fill="#F9A8D4" font-family="DejaVu Sans, Arial, sans-serif" font-size="15" font-weight="800" letter-spacing="3">${svgSafeText(BRAND_TITLE)}</text>
      <rect x="890" y="28" width="254" height="34" rx="12" fill="rgba(253,230,138,0.20)" stroke="#FDE68A" stroke-width="1.3" />
      <text x="1017" y="50" text-anchor="middle" fill="#FDE68A" font-family="DejaVu Sans, Arial, sans-serif" font-size="14" font-weight="800">${params.totalUnlocked} UNLOCKED • LV.${params.level}</text>

      <text x="56" y="114" fill="#FFFFFF" font-family="DejaVu Sans, Arial, sans-serif" font-size="42" font-weight="900">ACHIEVEMENT SHOWCASE</text>
      <text x="56" y="154" fill="#C4B5FD" font-family="DejaVu Sans, Arial, sans-serif" font-size="22" font-weight="700">Champion: ${svgSafeText(params.memberName, 40)}</text>
      <line x1="56" y1="180" x2="1144" y2="180" stroke="rgba(249,168,212,0.35)" stroke-width="1.5" />

      ${
        badgeTiles ||
        `<text x="600" y="420" text-anchor="middle" fill="#CBD5E1" font-family="DejaVu Sans, Arial, sans-serif" font-size="24">Keep chatting and playing games to unlock Anime Badges!</text>`
      }

      <text x="56" y="684" fill="#CBD5E1" font-family="DejaVu Sans, Arial, sans-serif" font-size="15">Verified PostgreSQL Milestones &amp; Trophies</text>
      <text x="1144" y="684" text-anchor="end" fill="#FDE68A" font-family="DejaVu Sans, Arial, sans-serif" font-size="15" font-weight="800">@cchatfightbot</text>
    </svg>
  `;
  return renderAnimeCardPng(svg, W, H, 'landscape');
}

// ============================================================
// TEMPLATE 9. Group Statistics Card (/groupinfo, /groupstats) (1200x720)
// ============================================================
export async function renderGroupInfoCardPng(params: {
  groupTitle: string;
  username?: string | null;
  chatId: string;
  rankLabel: string;
  score: number;
  memberCount: number;
  totalMessages: number;
  activeToday: number;
  category: string;
  language: string;
  healthLabel: string;
}): Promise<Buffer> {
  const W = 1200;
  const H = 720;

  const tiles = [
    { label: 'GLOBAL RANK', value: svgSafeText(params.rankLabel, 14), color: '#FDE68A' },
    { label: 'TOTAL SCORE', value: fmtNum(params.score), color: '#F9A8D4' },
    { label: 'MEMBERS', value: fmtNum(params.memberCount), color: '#7DD3FC' },
    { label: 'RECORDED MESSAGES', value: fmtNum(params.totalMessages), color: '#FDE68A' },
    { label: 'TODAY ACTIVITY', value: fmtNum(params.activeToday), color: '#C4B5FD' },
    { label: 'HEALTH STATUS', value: svgSafeText(params.healthLabel, 16), color: '#FFFFFF' },
  ];

  const tileSvg = tiles
    .map((t, idx) => {
      const col = idx % 3;
      const row = Math.floor(idx / 3);
      const x = 56 + col * 371;
      const y = 300 + row * 168;
      return `
        <g transform="translate(${x}, ${y})">
          <rect width="346" height="142" rx="18" fill="url(#cardGlass)" stroke="rgba(196,181,253,0.42)" stroke-width="1.4" />
          <text x="24" y="42" fill="#CBD5E1" font-family="DejaVu Sans, Arial, sans-serif" font-size="14" font-weight="700">${t.label}</text>
          <text x="24" y="102" fill="${t.color}" font-family="DejaVu Sans, Arial, sans-serif" font-size="38" font-weight="900">${t.value}</text>
        </g>
      `;
    })
    .join('');

  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
      ${baseDefs(W, H)}
      <text x="56" y="52" fill="#F9A8D4" font-family="DejaVu Sans, Arial, sans-serif" font-size="15" font-weight="800" letter-spacing="3">${svgSafeText(BRAND_TITLE)}</text>
      <rect x="880" y="28" width="264" height="34" rx="12" fill="rgba(253,230,138,0.20)" stroke="#FDE68A" stroke-width="1.3" />
      <text x="1012" y="50" text-anchor="middle" fill="#FDE68A" font-family="DejaVu Sans, Arial, sans-serif" font-size="14" font-weight="800">${svgSafeText(`${params.category}  •  ${params.language}`, 26)}</text>

      <rect x="56" y="84" width="1088" height="184" rx="22" fill="url(#cardGlass)" stroke="rgba(249,168,212,0.50)" stroke-width="1.6" />
      <text x="90" y="152" fill="#FFFFFF" font-family="DejaVu Sans, Arial, sans-serif" font-size="42" font-weight="900">${svgSafeText(params.groupTitle, 34)}</text>
      <text x="90" y="196" fill="#C4B5FD" font-family="DejaVu Sans, Arial, sans-serif" font-size="22" font-weight="700">${svgSafeText(params.username ? `@${params.username.replace(/^@/, '')}` : 'Private / No Public Handle', 34)}  •  Chat ID: ${svgSafeText(params.chatId, 22)}</text>
      <text x="90" y="234" fill="#7DD3FC" font-family="DejaVu Sans, Arial, sans-serif" font-size="17" font-weight="600">Live PostgreSQL Community Telemetry</text>

      ${tileSvg}

      <text x="56" y="684" fill="#CBD5E1" font-family="DejaVu Sans, Arial, sans-serif" font-size="15">Anime Luxury Group Statistics Card</text>
      <text x="1144" y="684" text-anchor="end" fill="#FDE68A" font-family="DejaVu Sans, Arial, sans-serif" font-size="15" font-weight="800">@cchatfightbot</text>
    </svg>
  `;
  return renderAnimeCardPng(svg, W, H, 'landscape');
}

// ============================================================
// TEMPLATE 10. AI Insights Card (/aiinsights, /aigroupreport) (1200x760)
// ============================================================
export async function renderAiInsightsCardPng(params: {
  groupTitle: string;
  modelLabel: string;
  totalMessages: number;
  activeMembers: number;
  rankLabel: string;
  headline: string;
  bullets: string[];
}): Promise<Buffer> {
  const W = 1200;
  const H = 760;

  const bulletBlocks = params.bullets
    .slice(0, 4)
    .map((b, idx) => {
      const y = 342 + idx * 82;
      const lines = wrapLines(b, 80, 2);
      return `
        <g transform="translate(56, ${y})">
          <rect width="1088" height="68" rx="14" fill="rgba(15, 11, 34, 0.80)" stroke="rgba(196,181,253,0.42)" stroke-width="1.3" />
          <circle cx="30" cy="34" r="10" fill="#F9A8D4" />
          <text x="56" y="30" fill="#FFFFFF" font-family="DejaVu Sans, Arial, sans-serif" font-size="18" font-weight="600">${lines[0] || ''}</text>
          ${lines[1] ? `<text x="56" y="54" fill="#CBD5E1" font-family="DejaVu Sans, Arial, sans-serif" font-size="16">${lines[1]}</text>` : ''}
        </g>
      `;
    })
    .join('');

  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
      ${baseDefs(W, H)}
      <text x="56" y="52" fill="#F9A8D4" font-family="DejaVu Sans, Arial, sans-serif" font-size="15" font-weight="800" letter-spacing="3">${svgSafeText(BRAND_TITLE)}</text>
      <rect x="850" y="28" width="294" height="34" rx="12" fill="rgba(125,211,252,0.20)" stroke="#7DD3FC" stroke-width="1.3" />
      <text x="997" y="50" text-anchor="middle" fill="#FFFFFF" font-family="DejaVu Sans, Arial, sans-serif" font-size="14" font-weight="800">AI ENGINE: ${svgSafeText(params.modelLabel, 22)}</text>

      <text x="56" y="106" fill="#FFFFFF" font-family="DejaVu Sans, Arial, sans-serif" font-size="38" font-weight="900">AI GROUP ANALYTICS</text>
      <text x="56" y="138" fill="#C4B5FD" font-family="DejaVu Sans, Arial, sans-serif" font-size="20" font-weight="700">${svgSafeText(params.groupTitle, 54)}</text>

      <g transform="translate(56, 162)">
        <rect width="346" height="92" rx="14" fill="url(#cardGlass)" stroke="rgba(253,230,138,0.45)" stroke-width="1.4" />
        <text x="20" y="34" fill="#CBD5E1" font-family="DejaVu Sans, Arial, sans-serif" font-size="13" font-weight="700">RECORDED MESSAGES</text>
        <text x="20" y="74" fill="#FDE68A" font-family="DejaVu Sans, Arial, sans-serif" font-size="34" font-weight="900">${fmtNum(params.totalMessages)}</text>
      </g>
      <g transform="translate(427, 162)">
        <rect width="346" height="92" rx="14" fill="url(#cardGlass)" stroke="rgba(249,168,212,0.45)" stroke-width="1.4" />
        <text x="20" y="34" fill="#CBD5E1" font-family="DejaVu Sans, Arial, sans-serif" font-size="13" font-weight="700">ACTIVE MEMBERS</text>
        <text x="20" y="74" fill="#F9A8D4" font-family="DejaVu Sans, Arial, sans-serif" font-size="34" font-weight="900">${fmtNum(params.activeMembers)}</text>
      </g>
      <g transform="translate(798, 162)">
        <rect width="346" height="92" rx="14" fill="url(#cardGlass)" stroke="rgba(125,211,252,0.45)" stroke-width="1.4" />
        <text x="20" y="34" fill="#CBD5E1" font-family="DejaVu Sans, Arial, sans-serif" font-size="13" font-weight="700">CURRENT RANK</text>
        <text x="20" y="74" fill="#7DD3FC" font-family="DejaVu Sans, Arial, sans-serif" font-size="34" font-weight="900">${svgSafeText(params.rankLabel, 14)}</text>
      </g>

      <text x="56" y="314" fill="#FDE68A" font-family="DejaVu Sans, Arial, sans-serif" font-size="22" font-weight="800">${svgSafeText(params.headline, 66)}</text>
      ${bulletBlocks}

      <line x1="56" y1="696" x2="1144" y2="696" stroke="rgba(196, 181, 253, 0.30)" stroke-width="1" />
      <text x="56" y="728" fill="#CBD5E1" font-family="DejaVu Sans, Arial, sans-serif" font-size="15">Generated from Live PostgreSQL Data + Gemini AI</text>
      <text x="1144" y="728" text-anchor="end" fill="#FDE68A" font-family="DejaVu Sans, Arial, sans-serif" font-size="15" font-weight="800">@cchatfightbot</text>
    </svg>
  `;
  return renderAnimeCardPng(svg, W, H, 'landscape');
}

// ============================================================
// TEMPLATE 11. Promotion Report Card (/adstats, /campaignreport) (1200x720)
// ============================================================
export async function renderPromotionReportCardPng(params: {
  campaignTitle: string;
  statusLabel: string;
  packageName: string;
  deliveredCount: number;
  failedCount: number;
  targetAudience: number;
  approvalStatus: string;
  dateRangeLabel: string;
}): Promise<Buffer> {
  const W = 1200;
  const H = 720;
  const pct =
    params.targetAudience > 0
      ? Math.min(100, Math.round((params.deliveredCount / params.targetAudience) * 100))
      : 0;
  const barFillW = Math.max(24, Math.round((pct / 100) * 1024));

  const tiles = [
    { label: 'VERIFIED DELIVERIES', value: fmtNum(params.deliveredCount), color: '#FDE68A' },
    { label: 'PACKAGE TIER', value: svgSafeText(params.packageName, 16), color: '#F9A8D4' },
    { label: 'FAILED / SKIPPED', value: fmtNum(params.failedCount), color: '#7DD3FC' },
  ];

  const tileBlocks = tiles
    .map((t, idx) => {
      const x = 56 + idx * 371;
      return `
        <g transform="translate(${x}, 240)">
          <rect width="346" height="148" rx="18" fill="url(#cardGlass)" stroke="rgba(249,168,212,0.42)" stroke-width="1.4" />
          <text x="24" y="44" fill="#CBD5E1" font-family="DejaVu Sans, Arial, sans-serif" font-size="14" font-weight="700">${t.label}</text>
          <text x="24" y="106" fill="${t.color}" font-family="DejaVu Sans, Arial, sans-serif" font-size="38" font-weight="900">${t.value}</text>
        </g>
      `;
    })
    .join('');

  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
      ${baseDefs(W, H)}
      <text x="56" y="52" fill="#F9A8D4" font-family="DejaVu Sans, Arial, sans-serif" font-size="15" font-weight="800" letter-spacing="3">${svgSafeText(BRAND_TITLE)}  •  PROMOTION CENTER</text>
      <rect x="896" y="28" width="248" height="34" rx="12" fill="rgba(253,230,138,0.20)" stroke="#FDE68A" stroke-width="1.3" />
      <text x="1020" y="50" text-anchor="middle" fill="#FDE68A" font-family="DejaVu Sans, Arial, sans-serif" font-size="14" font-weight="800">${svgSafeText(params.statusLabel.toUpperCase(), 22)}</text>

      <text x="56" y="114" fill="#FFFFFF" font-family="DejaVu Sans, Arial, sans-serif" font-size="40" font-weight="900">CAMPAIGN DELIVERY REPORT</text>
      <text x="56" y="154" fill="#C4B5FD" font-family="DejaVu Sans, Arial, sans-serif" font-size="22" font-weight="700">${svgSafeText(params.campaignTitle, 44)}  •  ${svgSafeText(params.approvalStatus, 22)}</text>
      <text x="56" y="190" fill="#7DD3FC" font-family="DejaVu Sans, Arial, sans-serif" font-size="17">${svgSafeText(params.dateRangeLabel, 60)}</text>

      ${tileBlocks}

      <g transform="translate(56, 430)">
        <rect width="1088" height="170" rx="20" fill="url(#cardGlass)" stroke="rgba(125,211,252,0.45)" stroke-width="1.5" />
        <text x="32" y="48" fill="#CBD5E1" font-family="DejaVu Sans, Arial, sans-serif" font-size="16" font-weight="700">CAMPAIGN REACH PROGRESS (${pct}% OF ${fmtNum(params.targetAudience)} TARGET)</text>
        <rect x="32" y="76" width="1024" height="34" rx="17" fill="rgba(255,255,255,0.10)" />
        <rect x="32" y="76" width="${barFillW}" height="34" rx="17" fill="url(#goldAccent)" />
        <text x="32" y="144" fill="#E2E8F0" font-family="DejaVu Sans, Arial, sans-serif" font-size="16">Only admin-approved, opt-in community deliveries are counted in this report.</text>
      </g>

      <text x="56" y="684" fill="#CBD5E1" font-family="DejaVu Sans, Arial, sans-serif" font-size="15">Transparent PostgreSQL Delivery Verification</text>
      <text x="1144" y="684" text-anchor="end" fill="#FDE68A" font-family="DejaVu Sans, Arial, sans-serif" font-size="15" font-weight="800">@cchatfightbot</text>
    </svg>
  `;
  return renderAnimeCardPng(svg, W, H, 'landscape');
}

// ============================================================
// TEMPLATE 12. Game Result Card (/gamehistory, /gamestats) (1200x720)
// ============================================================
export async function renderGameResultCardPng(params: {
  gameName: string;
  outcomeLabel: string;
  playerName: string;
  scoreLabel: string;
  coinsDelta: number;
  xpEarned: number;
  summaryLine: string;
}): Promise<Buffer> {
  const W = 1200;
  const H = 720;
  const coinSign = params.coinsDelta >= 0 ? '+' : '';

  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
      ${baseDefs(W, H)}
      <text x="56" y="52" fill="#F9A8D4" font-family="DejaVu Sans, Arial, sans-serif" font-size="15" font-weight="800" letter-spacing="3">${svgSafeText(BRAND_TITLE)}  •  GAME ARENA</text>
      <rect x="896" y="28" width="248" height="34" rx="12" fill="rgba(249,168,212,0.22)" stroke="#F9A8D4" stroke-width="1.3" />
      <text x="1020" y="50" text-anchor="middle" fill="#FFFFFF" font-family="DejaVu Sans, Arial, sans-serif" font-size="14" font-weight="800">${svgSafeText(params.outcomeLabel.toUpperCase(), 22)}</text>

      <text x="56" y="114" fill="#FFFFFF" font-family="DejaVu Sans, Arial, sans-serif" font-size="44" font-weight="900">${svgSafeText(params.gameName.toUpperCase(), 32)}</text>
      <text x="56" y="156" fill="#C4B5FD" font-family="DejaVu Sans, Arial, sans-serif" font-size="22" font-weight="700">Player: ${svgSafeText(params.playerName, 40)}</text>

      <rect x="56" y="196" width="1088" height="212" rx="24" fill="url(#cardGlass)" stroke="rgba(253,230,138,0.55)" stroke-width="2" />
      <text x="600" y="254" text-anchor="middle" fill="#CBD5E1" font-family="DejaVu Sans, Arial, sans-serif" font-size="18" font-weight="700" letter-spacing="3">MATCH RESULT</text>
      <text x="600" y="330" text-anchor="middle" fill="#FDE68A" font-family="DejaVu Sans, Arial, sans-serif" font-size="64" font-weight="900">${svgSafeText(params.scoreLabel, 24)}</text>
      <text x="600" y="378" text-anchor="middle" fill="#E2E8F0" font-family="DejaVu Sans, Arial, sans-serif" font-size="20">${svgSafeText(params.summaryLine, 68)}</text>

      <g transform="translate(56, 444)">
        <rect width="526" height="156" rx="20" fill="url(#cardGlass)" stroke="rgba(253,230,138,0.45)" stroke-width="1.5" />
        <text x="30" y="48" fill="#CBD5E1" font-family="DejaVu Sans, Arial, sans-serif" font-size="16" font-weight="700">COINS REWARD</text>
        <text x="30" y="114" fill="#FDE68A" font-family="DejaVu Sans, Arial, sans-serif" font-size="48" font-weight="900">${coinSign}${fmtNum(params.coinsDelta)} COINS</text>
      </g>
      <g transform="translate(618, 444)">
        <rect width="526" height="156" rx="20" fill="url(#cardGlass)" stroke="rgba(125,211,252,0.45)" stroke-width="1.5" />
        <text x="30" y="48" fill="#CBD5E1" font-family="DejaVu Sans, Arial, sans-serif" font-size="16" font-weight="700">XP GAINED</text>
        <text x="30" y="114" fill="#7DD3FC" font-family="DejaVu Sans, Arial, sans-serif" font-size="48" font-weight="900">+${fmtNum(params.xpEarned)} XP</text>
      </g>

      <text x="56" y="684" fill="#CBD5E1" font-family="DejaVu Sans, Arial, sans-serif" font-size="15">Anime Luxury Game Result Card</text>
      <text x="1144" y="684" text-anchor="end" fill="#FDE68A" font-family="DejaVu Sans, Arial, sans-serif" font-size="15" font-weight="800">@cchatfightbot</text>
    </svg>
  `;
  return renderAnimeCardPng(svg, W, H, 'landscape');
}

// ============================================================
// BONUS. /compare & /groupcompare — Head-to-Head Card (1200x760)
// ============================================================
export async function renderCompareCardPng(params: {
  leftName: string;
  rightName: string;
  leftRank: string;
  rightRank: string;
  metrics: Array<{ label: string; leftVal: string; rightVal: string; winner: 'left' | 'right' | 'tie' }>;
  verdictSummary: string;
}): Promise<Buffer> {
  const W = 1200;
  const H = 760;

  const metricRows = params.metrics
    .slice(0, 5)
    .map((m, idx) => {
      const y = 248 + idx * 66;
      const lCol = m.winner === 'left' ? '#FDE68A' : '#E2E8F0';
      const rCol = m.winner === 'right' ? '#F9A8D4' : '#E2E8F0';
      return `
        <g transform="translate(56, ${y})">
          <rect width="1088" height="54" rx="14" fill="rgba(15,11,34,0.78)" stroke="rgba(196,181,253,0.34)" stroke-width="1.2" />
          <text x="32" y="34" fill="${lCol}" font-family="DejaVu Sans, Arial, sans-serif" font-size="22" font-weight="800">${svgSafeText(m.leftVal, 22)}</text>
          <text x="544" y="34" text-anchor="middle" fill="#CBD5E1" font-family="DejaVu Sans, Arial, sans-serif" font-size="16" font-weight="700">${svgSafeText(m.label, 28)}</text>
          <text x="1056" y="34" text-anchor="end" fill="${rCol}" font-family="DejaVu Sans, Arial, sans-serif" font-size="22" font-weight="800">${svgSafeText(m.rightVal, 22)}</text>
        </g>
      `;
    })
    .join('');

  const verdictLines = wrapLines(params.verdictSummary, 84, 2);

  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
      ${baseDefs(W, H)}
      <text x="56" y="52" fill="#F9A8D4" font-family="DejaVu Sans, Arial, sans-serif" font-size="15" font-weight="800" letter-spacing="3">${svgSafeText(BRAND_TITLE)}  •  HEAD-TO-HEAD</text>

      <rect x="56" y="84" width="490" height="132" rx="18" fill="url(#cardGlass)" stroke="#FDE68A" stroke-width="1.6" />
      <text x="84" y="138" fill="#FDE68A" font-family="DejaVu Sans, Arial, sans-serif" font-size="28" font-weight="900">${svgSafeText(params.leftName, 24)}</text>
      <text x="84" y="182" fill="#E2E8F0" font-family="DejaVu Sans, Arial, sans-serif" font-size="20" font-weight="700">Rank: ${svgSafeText(params.leftRank, 16)}</text>

      <circle cx="600" cy="150" r="36" fill="#F9A8D4" stroke="#FDE68A" stroke-width="3" />
      <text x="600" y="160" text-anchor="middle" fill="#0B0820" font-family="DejaVu Sans, Arial, sans-serif" font-size="26" font-weight="900">VS</text>

      <rect x="654" y="84" width="490" height="132" rx="18" fill="url(#cardGlass)" stroke="#7DD3FC" stroke-width="1.6" />
      <text x="1116" y="138" text-anchor="end" fill="#7DD3FC" font-family="DejaVu Sans, Arial, sans-serif" font-size="28" font-weight="900">${svgSafeText(params.rightName, 24)}</text>
      <text x="1116" y="182" text-anchor="end" fill="#E2E8F0" font-family="DejaVu Sans, Arial, sans-serif" font-size="20" font-weight="700">Rank: ${svgSafeText(params.rightRank, 16)}</text>

      ${metricRows}

      <rect x="56" y="592" width="1088" height="92" rx="16" fill="rgba(15,11,34,0.84)" stroke="rgba(249,168,212,0.45)" stroke-width="1.4" />
      <text x="80" y="622" fill="#FDE68A" font-family="DejaVu Sans, Arial, sans-serif" font-size="14" font-weight="800" letter-spacing="2">ANALYTICS VERDICT</text>
      <text x="80" y="648" fill="#FFFFFF" font-family="DejaVu Sans, Arial, sans-serif" font-size="18">${verdictLines[0] || ''}</text>
      ${verdictLines[1] ? `<text x="80" y="672" fill="#CBD5E1" font-family="DejaVu Sans, Arial, sans-serif" font-size="17">${verdictLines[1]}</text>` : ''}

      <text x="56" y="728" fill="#CBD5E1" font-family="DejaVu Sans, Arial, sans-serif" font-size="15">Verified PostgreSQL Comparison</text>
      <text x="1144" y="728" text-anchor="end" fill="#FDE68A" font-family="DejaVu Sans, Arial, sans-serif" font-size="15" font-weight="800">@cchatfightbot</text>
    </svg>
  `;
  return renderAnimeCardPng(svg, W, H, 'landscape');
}

// ============================================================
// BONUS. /event & /startevent — Secret Number Event Card (1200x700)
// ============================================================
export async function renderSecretEventCardPng(params: {
  status: 'active' | 'completed' | 'expired' | 'cancelled';
  groupTitle: string;
  prizeCoins: number;
  xpReward: number;
  minNumber: number;
  maxNumber: number;
  timeLabel: string;
  guessCount: number;
  winnerName?: string | null;
  winningNumber?: number | null;
}): Promise<Buffer> {
  const W = 1200;
  const H = 700;

  const isActive = params.status === 'active';
  const badgeColor =
    params.status === 'active'
      ? '#FDE68A'
      : params.status === 'completed'
        ? '#34D399'
        : '#F87171';
  const statusText =
    params.status === 'active'
      ? 'LIVE SECRET EVENT'
      : params.status === 'completed'
        ? 'WINNER FOUND'
        : params.status === 'expired'
          ? 'EVENT EXPIRED'
          : 'EVENT CANCELLED';

  const centerHeadline = isActive
    ? `RANGE: [ ${params.minNumber}  ----  ${params.maxNumber} ]`
    : params.status === 'completed' && params.winningNumber !== null && params.winningNumber !== undefined
      ? `WINNING NUMBER: ${params.winningNumber}`
      : 'EVENT CLOSED';

  const subBanner = isActive
    ? 'Guess using: /g <number>  •  First right guess wins!'
    : params.status === 'completed' && params.winnerName
      ? `Champion: ${params.winnerName}`
      : `Total guesses submitted: ${fmtNum(params.guessCount)}`;

  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
      ${baseDefs(W, H)}
      <text x="56" y="52" fill="#F9A8D4" font-family="DejaVu Sans, Arial, sans-serif" font-size="15" font-weight="800" letter-spacing="3">${svgSafeText(BRAND_TITLE)}</text>
      <rect x="896" y="28" width="248" height="36" rx="12" fill="${badgeColor}" fill-opacity="0.22" stroke="${badgeColor}" stroke-width="1.4" />
      <text x="1020" y="52" text-anchor="middle" fill="${badgeColor}" font-family="DejaVu Sans, Arial, sans-serif" font-size="15" font-weight="800">${statusText}</text>

      <text x="56" y="114" fill="#FFFFFF" font-family="DejaVu Sans, Arial, sans-serif" font-size="44" font-weight="900">SECRET NUMBER DROP</text>
      <text x="56" y="150" fill="#C4B5FD" font-family="DejaVu Sans, Arial, sans-serif" font-size="22" font-weight="700">${svgSafeText(params.groupTitle, 52)}</text>

      <rect x="56" y="182" width="1088" height="198" rx="24" fill="url(#cardGlass)" stroke="#FDE68A" stroke-width="2" />
      <text x="600" y="242" text-anchor="middle" fill="#CBD5E1" font-family="DejaVu Sans, Arial, sans-serif" font-size="18" font-weight="700" letter-spacing="3">PRIZE POOL</text>
      <text x="600" y="314" text-anchor="middle" fill="#FDE68A" font-family="DejaVu Sans, Arial, sans-serif" font-size="68" font-weight="900">${fmtNum(params.prizeCoins)} COINS</text>
      <text x="600" y="356" text-anchor="middle" fill="#F9A8D4" font-family="DejaVu Sans, Arial, sans-serif" font-size="24" font-weight="800">+ ${fmtNum(params.xpReward)} XP REWARD</text>

      <rect x="56" y="408" width="1088" height="122" rx="20" fill="rgba(15,11,34,0.82)" stroke="#C4B5FD" stroke-width="1.6" />
      <text x="600" y="464" text-anchor="middle" fill="#FFFFFF" font-family="DejaVu Sans, Arial, sans-serif" font-size="38" font-weight="900">${svgSafeText(centerHeadline, 42)}</text>
      <text x="600" y="506" text-anchor="middle" fill="#FDE68A" font-family="DejaVu Sans, Arial, sans-serif" font-size="21" font-weight="700">${svgSafeText(subBanner, 60)}</text>

      <g transform="translate(56, 554)">
        <rect width="530" height="72" rx="14" fill="url(#cardGlass)" stroke="rgba(253,230,138,0.35)" stroke-width="1.3" />
        <text x="24" y="44" fill="#E2E8F0" font-family="DejaVu Sans, Arial, sans-serif" font-size="20" font-weight="700">Time: ${svgSafeText(params.timeLabel, 34)}</text>
      </g>
      <g transform="translate(614, 554)">
        <rect width="530" height="72" rx="14" fill="url(#cardGlass)" stroke="rgba(196,181,253,0.35)" stroke-width="1.3" />
        <text x="24" y="44" fill="#E2E8F0" font-family="DejaVu Sans, Arial, sans-serif" font-size="20" font-weight="700">Attempts Submitted: ${fmtNum(params.guessCount)}</text>
      </g>

      <text x="56" y="668" fill="#CBD5E1" font-family="DejaVu Sans, Arial, sans-serif" font-size="15">Atomic First-Winner Payout Protected</text>
      <text x="1144" y="668" text-anchor="end" fill="#FDE68A" font-family="DejaVu Sans, Arial, sans-serif" font-size="15" font-weight="800">@cchatfightbot</text>
    </svg>
  `;
  return renderAnimeCardPng(svg, W, H, 'landscape');
}

// ============================================================
// Unified Send-Photo-With-Automatic-HTML-Text-Fallback Helper
// ============================================================
export async function sendPhotoWithTextFallback(params: {
  chatId: string | number;
  renderPng: () => Promise<Buffer>;
  filename: string;
  caption: string;
  fallbackText?: string;
  replyToMessageId?: number;
  replyMarkup?: TelegramInlineKeyboardMarkup;
}): Promise<{ ok: boolean; usedPhoto: boolean; messageId?: number; error?: string }> {
  if (!isChatMediaRestricted(params.chatId)) {
    try {
      const pngBuffer = await withRenderTimeout(params.renderPng());
      if (pngBuffer && pngBuffer.length > 0) {
        const photoRes = await sendTelegramPhoto({
          chatId: params.chatId,
          photoBuffer: pngBuffer,
          filename: params.filename,
          mimeType: 'image/png',
          caption: params.caption,
          replyToMessageId: params.replyToMessageId,
          replyMarkup: params.replyMarkup,
        });
        if (photoRes.ok) {
          return { ok: true, usedPhoto: true, messageId: photoRes.messageId };
        }
        if (photoRes.photoPermissionDenied || isTelegramMediaRestrictedError(photoRes.error)) {
          console.log('[VisualReportCards] Chat photo permission restricted, using HTML text fallback.');
        } else {
          console.warn('[VisualReportCards] sendTelegramPhoto failed, falling back to text:', photoRes.error);
        }
      }
    } catch (err) {
      console.warn(
        '[VisualReportCards] PNG rendering failed, falling back to text:',
        err instanceof Error ? err.message : err
      );
    }
  }

  const textRes = await sendTelegramMessage({
    chatId: params.chatId,
    text: params.fallbackText || params.caption,
    parseMode: 'HTML',
    replyToMessageId: params.replyToMessageId,
    replyMarkup: params.replyMarkup,
  });
  if (textRes.ok) {
    return {
      ok: true,
      usedPhoto: false,
      messageId: textRes.messageId,
    };
  }
  return {
    ok: false,
    usedPhoto: false,
    error: textRes.error,
  };
}
