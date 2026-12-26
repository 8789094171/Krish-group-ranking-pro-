/**
 * KRISH GROUP RANKING PRO — Sharp PNG Photo Card Studio & Verified Delivery Engine
 * Renders crisp server-side PNG cards via sharp (SVG overlay + anime luxury backdrop),
 * delivers via Telegram sendPhoto, verifies delivery, and falls back to formatted HTML text on failure.
 */

import fs from 'fs';
import path from 'path';
import sharp from 'sharp';
import {
  isChatMediaRestricted,
  isTelegramMediaRestrictedError,
  sendTelegramMessage,
  sendTelegramPhoto,
} from './telegram.ts';

const CARD_WIDTH = 900;
const CARD_HEIGHT = 560;
const BACKDROP_PATH = path.resolve(process.cwd(), 'src/assets/images/anime_card_luxury_1797222236127.jpg');
let cachedBackdropPng: Buffer | null | undefined;

async function getBackdropPng(): Promise<Buffer | null> {
  if (cachedBackdropPng !== undefined) return cachedBackdropPng;
  try {
    if (!fs.existsSync(BACKDROP_PATH)) {
      cachedBackdropPng = null;
      return null;
    }
    const raw = await fs.promises.readFile(BACKDROP_PATH);
    cachedBackdropPng = await sharp(raw)
      .resize(CARD_WIDTH, CARD_HEIGHT, { fit: 'cover', position: 'centre' })
      .modulate({ brightness: 0.65, saturation: 1.08 })
      .png({ compressionLevel: 7 })
      .toBuffer();
    return cachedBackdropPng;
  } catch {
    cachedBackdropPng = null;
    return null;
  }
}

export function svgSafe(input: unknown, maxLen = 68): string {
  const clean = String(input ?? '')
    .replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, '')
    .replace(/[\u200B-\u200D\uFE0E\uFE0F\x00-\x1F\x7F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const clipped = clean.length > maxLen ? `${clean.slice(0, Math.max(1, maxLen - 1)).trimEnd()}...` : clean;
  return clipped
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const ACCENT_PALETTES: Record<string, { primary: string; secondary: string; glow: string }> = {
  sakura: { primary: '#F472B6', secondary: '#C4B5FD', glow: '#FBCFE8' },
  cyber: { primary: '#38BDF8', secondary: '#818CF8', glow: '#BAE6FD' },
  royal: { primary: '#FBBF24', secondary: '#A78BFA', glow: '#FDE68A' },
  emerald: { primary: '#34D399', secondary: '#6EE7B7', glow: '#A7F3D0' },
  sunset: { primary: '#FB7185', secondary: '#FDBA74', glow: '#FED7AA' },
};

function getPalette(theme?: string) {
  return ACCENT_PALETTES[theme || 'sakura'] || ACCENT_PALETTES.sakura;
}

async function renderSvgToCardPng(svg: string): Promise<Buffer> {
  const svgBuf = Buffer.from(svg, 'utf8');
  const backdrop = await getBackdropPng();
  if (backdrop) {
    return sharp(backdrop)
      .composite([{ input: svgBuf, top: 0, left: 0 }])
      .png({ compressionLevel: 7 })
      .toBuffer();
  }
  return sharp(svgBuf).png({ compressionLevel: 7 }).toBuffer();
}

export async function sendVerifiedPhotoCard(params: {
  chatId: number | string;
  photoBuffer: Buffer;
  filename: string;
  caption: string;
  fallbackHtml: string;
  replyToMessageId?: number;
  replyMarkup?: Record<string, unknown>;
}): Promise<{ ok: boolean; via: 'photo' | 'text_fallback'; messageId?: number; error?: string }> {
  let photoError: string | undefined;
  if (!isChatMediaRestricted(params.chatId)) {
    const photoRes = await sendTelegramPhoto({
      chatId: params.chatId,
      photoBuffer: params.photoBuffer,
      filename: params.filename,
      mimeType: 'image/png',
      caption: params.caption.slice(0, 1020),
      replyToMessageId: params.replyToMessageId,
      replyMarkup: params.replyMarkup,
    });

    if (photoRes.ok) {
      return { ok: true, via: 'photo', messageId: photoRes.messageId };
    }

    photoError = photoRes.error;
    if (photoRes.photoPermissionDenied || isTelegramMediaRestrictedError(photoRes.error)) {
      console.log('[ExpansionPhotoCards] Chat photo permission restricted; delivering HTML text fallback.');
    } else {
      console.warn(`[ExpansionPhotoCards] sendPhoto failed (${photoRes.error}); delivering HTML text fallback.`);
    }
  }

  const fallbackRes = await sendTelegramMessage({
    chatId: params.chatId,
    text: params.fallbackHtml,
    parseMode: 'HTML',
    replyToMessageId: params.replyToMessageId,
    replyMarkup: params.replyMarkup,
  });

  return {
    ok: fallbackRes.ok,
    via: 'text_fallback',
    messageId: fallbackRes.ok ? fallbackRes.messageId : undefined,
    error: photoError,
  };
}

export interface GenericCardSpec {
  theme?: string;
  badge: string;
  title: string;
  subtitle: string;
  metrics: Array<{ label: string; value: string }>;
  rows: Array<{ left: string; right: string; highlight?: boolean }>;
  footerRight?: string;
}

export async function renderStructuredPhotoCardPng(spec: GenericCardSpec): Promise<Buffer> {
  const pal = getPalette(spec.theme);
  const metrics = spec.metrics.slice(0, 4);
  const cardW = metrics.length > 0 ? Math.floor((820 - (metrics.length - 1) * 14) / metrics.length) : 820;

  const metricsSvg = metrics
    .map((m, i) => {
      const x = 40 + i * (cardW + 14);
      return `
        <rect x="${x}" y="118" width="${cardW}" height="74" rx="14" fill="#13102B" fill-opacity="0.86" stroke="${pal.secondary}" stroke-opacity="0.45" stroke-width="1.5" />
        <text x="${x + 16}" y="143" fill="#CBD5E1" font-family="DejaVu Sans, Arial, sans-serif" font-size="13" font-weight="600">${svgSafe(m.label, 22)}</text>
        <text x="${x + 16}" y="175" fill="${pal.glow}" font-family="DejaVu Sans, Arial, sans-serif" font-size="22" font-weight="700">${svgSafe(m.value, 18)}</text>
      `;
    })
    .join('');

  const rows = spec.rows.slice(0, 7);
  const rowStartY = metrics.length > 0 ? 214 : 130;
  const rowsSvg = rows
    .map((r, idx) => {
      const y = rowStartY + idx * 42;
      const border = r.highlight ? pal.primary : '#334155';
      const fillOp = r.highlight ? '0.92' : '0.78';
      return `
        <rect x="40" y="${y}" width="820" height="35" rx="9" fill="#0F0D24" fill-opacity="${fillOp}" stroke="${border}" stroke-opacity="0.55" stroke-width="1" />
        <text x="58" y="${y + 23}" fill="#F8FAFC" font-family="DejaVu Sans, Arial, sans-serif" font-size="15" font-weight="${r.highlight ? '700' : '500'}">${svgSafe(r.left, 56)}</text>
        <text x="842" y="${y + 23}" text-anchor="end" fill="${pal.primary}" font-family="DejaVu Sans, Arial, sans-serif" font-size="14" font-weight="700">${svgSafe(r.right, 28)}</text>
      `;
    })
    .join('');

  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="${CARD_WIDTH}" height="${CARD_HEIGHT}" viewBox="0 0 ${CARD_WIDTH} ${CARD_HEIGHT}">
      <defs>
        <linearGradient id="scrim" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#09071A" stop-opacity="0.82"/>
          <stop offset="100%" stop-color="#1A1138" stop-opacity="0.78"/>
        </linearGradient>
        <linearGradient id="accentBar" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stop-color="${pal.primary}"/>
          <stop offset="100%" stop-color="${pal.secondary}"/>
        </linearGradient>
      </defs>
      <rect width="${CARD_WIDTH}" height="${CARD_HEIGHT}" fill="url(#scrim)" />
      <rect x="18" y="18" width="864" height="524" rx="22" fill="none" stroke="${pal.primary}" stroke-opacity="0.45" stroke-width="2" />
      <rect x="40" y="34" width="165" height="28" rx="14" fill="url(#accentBar)" />
      <text x="122" y="53" text-anchor="middle" fill="#0B0820" font-family="DejaVu Sans, Arial, sans-serif" font-size="12" font-weight="800">${svgSafe(spec.badge, 20)}</text>
      <text x="860" y="53" text-anchor="end" fill="#94A3B8" font-family="DejaVu Sans, Arial, sans-serif" font-size="12" font-weight="700">KRISH GROUP RANKING PRO</text>
      <text x="40" y="88" fill="#FFFFFF" font-family="DejaVu Sans, Arial, sans-serif" font-size="28" font-weight="800">${svgSafe(spec.title, 42)}</text>
      <text x="40" y="109" fill="#CBD5E1" font-family="DejaVu Sans, Arial, sans-serif" font-size="14">${svgSafe(spec.subtitle, 82)}</text>
      ${metricsSvg}
      ${rowsSvg}
      <text x="40" y="528" fill="#94A3B8" font-family="DejaVu Sans, Arial, sans-serif" font-size="12">Live Database Verified Record</text>
      <text x="860" y="528" text-anchor="end" fill="${pal.secondary}" font-family="DejaVu Sans, Arial, sans-serif" font-size="12" font-weight="700">${svgSafe(spec.footerRight || new Date().toISOString().slice(0, 16) + ' UTC', 34)}</text>
    </svg>
  `;
  return renderSvgToCardPng(svg);
}

// Bespoke Avatar Card (visualizes user-approved frame, aura, title & badge)
export async function renderMemberAvatarCardPng(params: {
  userName: string;
  userId: string;
  frame: string;
  badge: string;
  title: string;
  auraHex: string;
  level: number;
  xp: number;
  coins: number;
  theme?: string;
}): Promise<Buffer> {
  const pal = getPalette(params.theme);
  const initial = svgSafe(params.userName.slice(0, 2).toUpperCase() || 'KR', 2);
  const aura = /^#[0-9a-f]{6}$/i.test(params.auraHex) ? params.auraHex : pal.primary;
  const frameStroke = params.frame === 'gold_halo' ? '#FBBF24' : params.frame === 'cyber_hex' ? '#38BDF8' : params.frame === 'crystal_wing' ? '#34D399' : pal.primary;

  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="${CARD_WIDTH}" height="${CARD_HEIGHT}">
      <rect width="${CARD_WIDTH}" height="${CARD_HEIGHT}" fill="#0B0820" fill-opacity="0.82"/>
      <rect x="20" y="20" width="860" height="520" rx="24" fill="#13102B" fill-opacity="0.72" stroke="${frameStroke}" stroke-width="2.5"/>
      <circle cx="200" cy="275" r="118" fill="${aura}" fill-opacity="0.18" stroke="${frameStroke}" stroke-width="5"/>
      <circle cx="200" cy="275" r="95" fill="#1D1642" stroke="#FFFFFF" stroke-opacity="0.35" stroke-width="2"/>
      <text x="200" y="295" text-anchor="middle" fill="#FFFFFF" font-family="DejaVu Sans, Arial, sans-serif" font-size="62" font-weight="800">${initial}</text>
      <rect x="125" y="378" width="150" height="30" rx="15" fill="${frameStroke}" />
      <text x="200" y="398" text-anchor="middle" fill="#0B0820" font-family="DejaVu Sans, Arial, sans-serif" font-size="13" font-weight="800">${svgSafe(params.badge, 18)}</text>
      <text x="365" y="135" fill="${pal.glow}" font-family="DejaVu Sans, Arial, sans-serif" font-size="15" font-weight="700">AVATAR STUDIO EDITION</text>
      <text x="365" y="182" fill="#FFFFFF" font-family="DejaVu Sans, Arial, sans-serif" font-size="36" font-weight="800">${svgSafe(params.userName, 24)}</text>
      <text x="365" y="216" fill="${pal.secondary}" font-family="DejaVu Sans, Arial, sans-serif" font-size="20" font-weight="700">${svgSafe(params.title, 34)}</text>
      <rect x="365" y="250" width="465" height="62" rx="12" fill="#0E0B22" stroke="${aura}" stroke-opacity="0.5"/>
      <text x="385" y="286" fill="#E2E8F0" font-family="DejaVu Sans, Arial, sans-serif" font-size="17" font-weight="600">Frame: ${svgSafe(params.frame, 20)}   |   ID: ${svgSafe(params.userId, 16)}</text>
      <rect x="365" y="334" width="145" height="78" rx="12" fill="#0E0B22" stroke="${pal.primary}" stroke-opacity="0.5"/>
      <text x="382" y="360" fill="#94A3B8" font-family="DejaVu Sans, Arial, sans-serif" font-size="13">LEVEL</text>
      <text x="382" y="394" fill="#FFFFFF" font-family="DejaVu Sans, Arial, sans-serif" font-size="26" font-weight="800">Lv.${params.level}</text>
      <rect x="525" y="334" width="145" height="78" rx="12" fill="#0E0B22" stroke="${pal.secondary}" stroke-opacity="0.5"/>
      <text x="542" y="360" fill="#94A3B8" font-family="DejaVu Sans, Arial, sans-serif" font-size="13">XP</text>
      <text x="542" y="394" fill="${pal.glow}" font-family="DejaVu Sans, Arial, sans-serif" font-size="24" font-weight="800">${params.xp.toLocaleString()}</text>
      <rect x="685" y="334" width="145" height="78" rx="12" fill="#0E0B22" stroke="#FBBF24" stroke-opacity="0.5"/>
      <text x="702" y="360" fill="#94A3B8" font-family="DejaVu Sans, Arial, sans-serif" font-size="13">COINS</text>
      <text x="702" y="394" fill="#FDE68A" font-family="DejaVu Sans, Arial, sans-serif" font-size="24" font-weight="800">${params.coins.toLocaleString()}</text>
      <text x="45" y="512" fill="#94A3B8" font-family="DejaVu Sans, Arial, sans-serif" font-size="12">User-Approved Avatar Customization · KRISH GROUP RANKING PRO</text>
    </svg>
  `;
  return renderSvgToCardPng(svg);
}

// Bespoke 24h x 7d Activity Heatmap Card from real timestamps
export async function renderActivityHeatmapCardPng(params: {
  title: string;
  subtitle: string;
  matrix: number[][]; // [7 days Sun..Sat][24 hours]
  totalEvents: number;
  peakLabel: string;
  theme?: string;
}): Promise<Buffer> {
  const pal = getPalette(params.theme);
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  let maxVal = 1;
  for (const row of params.matrix) {
    for (const v of row) if (v > maxVal) maxVal = v;
  }

  let cellsSvg = '';
  for (let d = 0; d < 7; d++) {
    const y = 148 + d * 42;
    cellsSvg += `<text x="48" y="${y + 22}" fill="#CBD5E1" font-family="DejaVu Sans, Arial, sans-serif" font-size="14" font-weight="700">${days[d]}</text>`;
    for (let h = 0; h < 24; h++) {
      const val = params.matrix[d]?.[h] || 0;
      const ratio = val / maxVal;
      const fill =
        val === 0
          ? '#161333'
          : ratio < 0.25
          ? '#4C1D95'
          : ratio < 0.55
          ? '#9333EA'
          : ratio < 0.8
          ? pal.primary
          : '#FDE047';
      const x = 98 + h * 31;
      cellsSvg += `<rect x="${x}" y="${y}" width="26" height="30" rx="5" fill="${fill}" stroke="#312E81" stroke-width="0.8"/>`;
    }
  }
  let hourLabels = '';
  for (let h = 0; h < 24; h += 3) {
    const x = 111 + h * 31;
    hourLabels += `<text x="${x}" y="466" text-anchor="middle" fill="#94A3B8" font-family="DejaVu Sans, Arial, sans-serif" font-size="11">${String(h).padStart(2, '0')}h</text>`;
  }

  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="${CARD_WIDTH}" height="${CARD_HEIGHT}">
      <rect width="${CARD_WIDTH}" height="${CARD_HEIGHT}" fill="#09071A" fill-opacity="0.85"/>
      <rect x="18" y="18" width="864" height="524" rx="22" fill="none" stroke="${pal.primary}" stroke-opacity="0.45" stroke-width="2"/>
      <text x="46" y="64" fill="#FFFFFF" font-family="DejaVu Sans, Arial, sans-serif" font-size="26" font-weight="800">${svgSafe(params.title, 44)}</text>
      <text x="46" y="92" fill="#CBD5E1" font-family="DejaVu Sans, Arial, sans-serif" font-size="14">${svgSafe(params.subtitle, 80)}</text>
      <text x="854" y="64" text-anchor="end" fill="${pal.glow}" font-family="DejaVu Sans, Arial, sans-serif" font-size="16" font-weight="700">Events: ${params.totalEvents.toLocaleString()}</text>
      <text x="854" y="92" text-anchor="end" fill="${pal.primary}" font-family="DejaVu Sans, Arial, sans-serif" font-size="13" font-weight="700">Peak: ${svgSafe(params.peakLabel, 28)}</text>
      ${cellsSvg}
      ${hourLabels}
      <text x="46" y="518" fill="#94A3B8" font-family="DejaVu Sans, Arial, sans-serif" font-size="12">Computed from Real PostgreSQL Event Timestamps (UTC)</text>
      <text x="854" y="518" text-anchor="end" fill="${pal.secondary}" font-family="DejaVu Sans, Arial, sans-serif" font-size="12">KRISH GROUP RANKING PRO</text>
    </svg>
  `;
  return renderSvgToCardPng(svg);
}

// Bespoke 30-Day Activity Calendar Grid Card
export async function renderActivityCalendarCardPng(params: {
  userName: string;
  monthLabel: string;
  dailyCounts: Array<{ date: string; dayNum: number; count: number }>;
  activeDays: number;
  totalEvents: number;
  theme?: string;
}): Promise<Buffer> {
  const pal = getPalette(params.theme);
  const cols = 7;
  const cellsSvg = params.dailyCounts
    .slice(0, 35)
    .map((d, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const x = 44 + col * 116;
      const y = 138 + row * 68;
      const active = d.count > 0;
      const bg = d.count >= 25 ? '#9333EA' : d.count >= 10 ? '#5B21B6' : active ? '#312E81' : '#120F29';
      return `
        <rect x="${x}" y="${y}" width="106" height="58" rx="10" fill="${bg}" fill-opacity="0.92" stroke="${active ? pal.primary : '#334155'}" stroke-width="1.2"/>
        <text x="${x + 12}" y="${y + 22}" fill="#CBD5E1" font-family="DejaVu Sans, Arial, sans-serif" font-size="12" font-weight="700">${svgSafe(d.date.slice(5), 10)}</text>
        <text x="${x + 12}" y="${y + 44}" fill="${active ? '#FDE68A' : '#64748B'}" font-family="DejaVu Sans, Arial, sans-serif" font-size="16" font-weight="800">${d.count} msgs</text>
      `;
    })
    .join('');

  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="${CARD_WIDTH}" height="${CARD_HEIGHT}">
      <rect width="${CARD_WIDTH}" height="${CARD_HEIGHT}" fill="#09071A" fill-opacity="0.86"/>
      <rect x="18" y="18" width="864" height="524" rx="22" fill="none" stroke="${pal.secondary}" stroke-opacity="0.45" stroke-width="2"/>
      <text x="44" y="64" fill="#FFFFFF" font-family="DejaVu Sans, Arial, sans-serif" font-size="27" font-weight="800">ACTIVITY CALENDAR — ${svgSafe(params.userName, 24)}</text>
      <text x="44" y="94" fill="${pal.glow}" font-family="DejaVu Sans, Arial, sans-serif" font-size="15" font-weight="600">${svgSafe(params.monthLabel, 40)} · Active Days: ${params.activeDays} · Total Events: ${params.totalEvents}</text>
      ${cellsSvg}
      <text x="44" y="522" fill="#94A3B8" font-family="DejaVu Sans, Arial, sans-serif" font-size="12">Real Activity Timestamp History · KRISH GROUP RANKING PRO</text>
    </svg>
  `;
  return renderSvgToCardPng(svg);
}

// Bespoke Gold/Sakura Achievement Certificate Card
export async function renderCertificateCardPng(params: {
  recipientName: string;
  recipientId: string;
  achievementTitle: string;
  metricSummary: string;
  issuedAt: string;
  certSerial: string;
}): Promise<Buffer> {
  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="${CARD_WIDTH}" height="${CARD_HEIGHT}">
      <rect width="${CARD_WIDTH}" height="${CARD_HEIGHT}" fill="#0D0A24" fill-opacity="0.88"/>
      <rect x="22" y="22" width="856" height="516" rx="18" fill="none" stroke="#FBBF24" stroke-width="4"/>
      <rect x="34" y="34" width="832" height="492" rx="14" fill="none" stroke="#F472B6" stroke-opacity="0.65" stroke-width="1.5"/>
      <text x="450" y="98" text-anchor="middle" fill="#FDE68A" font-family="DejaVu Sans, Arial, sans-serif" font-size="18" font-weight="800" letter-spacing="4">OFFICIAL ACHIEVEMENT CERTIFICATE</text>
      <text x="450" y="132" text-anchor="middle" fill="#C4B5FD" font-family="DejaVu Sans, Arial, sans-serif" font-size="14">KRISH GROUP RANKING PRO · VERIFIED DATABASE AWARD</text>
      <text x="450" y="198" text-anchor="middle" fill="#CBD5E1" font-family="DejaVu Sans, Arial, sans-serif" font-size="16">This certifies that verified community member</text>
      <text x="450" y="256" text-anchor="middle" fill="#FFFFFF" font-family="DejaVu Sans, Arial, sans-serif" font-size="40" font-weight="800">${svgSafe(params.recipientName, 26)}</text>
      <line x1="210" y1="274" x2="690" y2="274" stroke="#FBBF24" stroke-opacity="0.7" stroke-width="2"/>
      <text x="450" y="316" text-anchor="middle" fill="#F9A8D4" font-family="DejaVu Sans, Arial, sans-serif" font-size="24" font-weight="700">${svgSafe(params.achievementTitle, 44)}</text>
      <text x="450" y="362" text-anchor="middle" fill="#E2E8F0" font-family="DejaVu Sans, Arial, sans-serif" font-size="16">${svgSafe(params.metricSummary, 68)}</text>
      <circle cx="450" cy="434" r="40" fill="#FBBF24" fill-opacity="0.16" stroke="#FBBF24" stroke-width="2.5"/>
      <text x="450" y="439" text-anchor="middle" fill="#FDE68A" font-family="DejaVu Sans, Arial, sans-serif" font-size="13" font-weight="800">VERIFIED</text>
      <text x="64" y="492" fill="#94A3B8" font-family="DejaVu Sans, Arial, sans-serif" font-size="12">Issued: ${svgSafe(params.issuedAt, 22)}</text>
      <text x="836" y="492" text-anchor="end" fill="#94A3B8" font-family="DejaVu Sans, Arial, sans-serif" font-size="12">Serial: ${svgSafe(params.certSerial, 24)} · UID ${svgSafe(params.recipientId, 16)}</text>
    </svg>
  `;
  return renderSvgToCardPng(svg);
}

// Bespoke Privacy-Safe Network Map SVG Graph Card
export async function renderNetworkMapCardPng(params: {
  centerTitle: string;
  nodes: Array<{ label: string; metric: string }>;
  totalLinks: number;
  theme?: string;
}): Promise<Buffer> {
  const pal = getPalette(params.theme);
  const items = params.nodes.slice(0, 6);
  const cx = 450;
  const cy = 285;
  const radius = 175;
  const linesAndNodes = items
    .map((n, idx) => {
      const angle = (Math.PI * 2 * idx) / Math.max(1, items.length) - Math.PI / 2;
      const nx = Math.round(cx + radius * 1.45 * Math.cos(angle));
      const ny = Math.round(cy + radius * 0.86 * Math.sin(angle));
      return `
        <line x1="${cx}" y1="${cy}" x2="${nx}" y2="${ny}" stroke="${pal.secondary}" stroke-opacity="0.6" stroke-width="2.2" stroke-dasharray="5 4"/>
        <rect x="${nx - 92}" y="${ny - 26}" width="184" height="52" rx="12" fill="#13102B" stroke="${pal.primary}" stroke-width="1.6"/>
        <text x="${nx}" y="${ny - 4}" text-anchor="middle" fill="#FFFFFF" font-family="DejaVu Sans, Arial, sans-serif" font-size="13" font-weight="700">${svgSafe(n.label, 22)}</text>
        <text x="${nx}" y="${ny + 16}" text-anchor="middle" fill="${pal.glow}" font-family="DejaVu Sans, Arial, sans-serif" font-size="11">${svgSafe(n.metric, 22)}</text>
      `;
    })
    .join('');

  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="${CARD_WIDTH}" height="${CARD_HEIGHT}">
      <rect width="${CARD_WIDTH}" height="${CARD_HEIGHT}" fill="#09071A" fill-opacity="0.86"/>
      <rect x="18" y="18" width="864" height="524" rx="22" fill="none" stroke="${pal.primary}" stroke-opacity="0.45" stroke-width="2"/>
      <text x="44" y="60" fill="#FFFFFF" font-family="DejaVu Sans, Arial, sans-serif" font-size="25" font-weight="800">COMMUNITY NETWORK MAP (PRIVACY SAFE)</text>
      <text x="44" y="84" fill="#94A3B8" font-family="DejaVu Sans, Arial, sans-serif" font-size="13">Aggregated public community connections · Zero private user data exposed</text>
      ${linesAndNodes}
      <circle cx="${cx}" cy="${cy}" r="58" fill="#1F1647" stroke="${pal.primary}" stroke-width="3"/>
      <text x="${cx}" y="${cy - 4}" text-anchor="middle" fill="#FFFFFF" font-family="DejaVu Sans, Arial, sans-serif" font-size="14" font-weight="800">${svgSafe(params.centerTitle, 16)}</text>
      <text x="${cx}" y="${cy + 16}" text-anchor="middle" fill="${pal.glow}" font-family="DejaVu Sans, Arial, sans-serif" font-size="12">${params.totalLinks} Active Nodes</text>
      <text x="44" y="522" fill="#94A3B8" font-family="DejaVu Sans, Arial, sans-serif" font-size="12">KRISH GROUP RANKING PRO · Privacy-First Network Topology</text>
    </svg>
  `;
  return renderSvgToCardPng(svg);
}
