/**
 * KRISH GROUP RANKING PRO — Global Cute Kawaii & Premium Message Engine
 * Unified Telegram HTML typography, quote sections, success/error cards,
 * error sanitization, and safe message-length enforcement.
 */

export type ReplyThemeKey =
  | 'start'
  | 'help'
  | 'ranking'
  | 'video'
  | 'sticker'
  | 'group'
  | 'moderation'
  | 'admin'
  | 'owner'
  | 'broadcast'
  | 'stars'
  | 'ai'
  | 'utility'
  | 'settings'
  | 'games'
  | 'security'
  | 'tag'
  | 'statistics'
  | 'reports'
  | 'picwork'
  | 'error';

export type EmojiSlotKey =
  | 'crown'
  | 'trophy'
  | 'diamond'
  | 'spark'
  | 'shield'
  | 'bolt'
  | 'star'
  | 'chart'
  | 'fire'
  | 'settings';

export type EmojiSlotResolver = (slot: EmojiSlotKey, defaultFallback: string) => string;

let activeEmojiSlotResolver: EmojiSlotResolver | null = null;

export function setReplyEmojiResolver(resolver: EmojiSlotResolver | null): void {
  activeEmojiSlotResolver = resolver;
}

export function resolveEmojiSlot(slot: EmojiSlotKey, defaultFallback: string): string {
  if (!activeEmojiSlotResolver) return defaultFallback;
  try {
    const resolved = activeEmojiSlotResolver(slot, defaultFallback);
    return resolved || defaultFallback;
  } catch {
    return defaultFallback;
  }
}

export function formatTgCustomEmojiHtml(customEmojiId: string, fallbackEmoji: string): string {
  const cleanId = String(customEmojiId || '').trim();
  const safeFallback = escapeReplyHtml(fallbackEmoji || '✧');
  if (!/^\d{5,32}$/.test(cleanId)) {
    return safeFallback;
  }
  return `<tg-emoji emoji-id="${cleanId}">${safeFallback}</tg-emoji>`;
}

const THEME_HEADERS: Record<ReplyThemeKey, { emoji: string; slot: EmojiSlotKey; label: string }> = {
  start: { emoji: '୨୧', slot: 'crown', label: 'KRISH GROUP RANKING PRO' },
  help: { emoji: '୨୧', slot: 'spark', label: 'KRISH COMMAND DIRECTORY' },
  ranking: { emoji: '🏆', slot: 'trophy', label: 'RANKING & LEADERBOARD' },
  video: { emoji: '🎬', slot: 'spark', label: 'VIDEO STREAMING CENTER' },
  sticker: { emoji: '🎨', slot: 'diamond', label: 'STICKER & EMOJI STUDIO' },
  group: { emoji: '🛡️', slot: 'shield', label: 'KRISH GROUP PANEL' },
  moderation: { emoji: '🛡️', slot: 'shield', label: 'MODERATION & SECURITY' },
  admin: { emoji: '⚡', slot: 'bolt', label: 'ADMIN MANAGEMENT' },
  owner: { emoji: '💎', slot: 'diamond', label: 'OWNER CONTROL DECK' },
  broadcast: { emoji: '📡', slot: 'bolt', label: 'BROADCAST ENGINE' },
  stars: { emoji: '⭐', slot: 'star', label: 'TELEGRAM STARS' },
  ai: { emoji: '✧', slot: 'spark', label: 'KRISH AI ASSISTANT' },
  utility: { emoji: '⚙️', slot: 'settings', label: 'UTILITY & TOOLS' },
  settings: { emoji: '🔧', slot: 'settings', label: 'GROUP AUTOMATION' },
  games: { emoji: '🎮', slot: 'fire', label: 'GAMES & ACTIVITIES' },
  security: { emoji: '🔐', slot: 'shield', label: 'SECURITY SHIELD' },
  tag: { emoji: '🏷️', slot: 'spark', label: 'TAG & MENTION HUB' },
  statistics: { emoji: '📊', slot: 'chart', label: 'GROUP STATISTICS' },
  reports: { emoji: '📋', slot: 'chart', label: 'REPORTS & AUDIT LOGS' },
  picwork: { emoji: '🖼️', slot: 'diamond', label: 'PIC WORK STUDIO' },
  error: { emoji: '✧', slot: 'bolt', label: 'ACTION FAILED' },
};

export const DECORATIVE_SEPARATOR = '━━━━━━━━━━━━━━━━━━━━';
export const KAWAII_FOOTER = '꒰ঌ ♡ KRISH GROUP RANKING PRO ♡ ໒꒱';

export function escapeReplyHtml(input: string): string {
  return String(input)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function toMathematicalBold(input: string): string {
  return String(input)
    .split('')
    .map((char) => {
      const code = char.charCodeAt(0);
      if (code >= 65 && code <= 90) return String.fromCodePoint(0x1d400 + (code - 65));
      if (code >= 97 && code <= 122) return String.fromCodePoint(0x1d41a + (code - 97));
      if (code >= 48 && code <= 57) return String.fromCodePoint(0x1d7ce + (code - 48));
      return char;
    })
    .join('');
}

export function buildUnicodeProgressBar(percent: number, width = 12): string {
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  const filled = Math.round((clamped / 100) * width);
  return `${'▰'.repeat(filled)}${'▱'.repeat(Math.max(0, width - filled))} ${clamped}%`;
}

/**
 * Strips API keys, bot tokens, bearer secrets, Postgres URIs, and stack traces
 * so no sensitive credential or internal diagnostic is ever leaked to Telegram.
 */
export function sanitizeTelegramErrorReason(err: unknown, fallback = 'Unable to complete the request.'): string {
  let msg = err instanceof Error ? err.message : typeof err === 'string' ? err : fallback;
  if (!msg || !msg.trim()) msg = fallback;
  // Remove stack traces / file paths after newline
  msg = msg.split(/\r?\n/)[0].trim();
  // Redact Telegram bot tokens, Google API keys, Bearer tokens, Postgres connection URLs
  msg = msg
    .replace(/\b\d{6,13}:[A-Za-z0-9_-]{20,64}\b/g, '[redacted-token]')
    .replace(/\bAIza[0-9A-Za-z_-]{20,60}\b/g, '[redacted-key]')
    .replace(/\bsk-[0-9A-Za-z_-]{16,64}\b/g, '[redacted-key]')
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]{12,}/gi, 'Bearer [redacted]')
    .replace(/postgres(?:ql)?:\/\/[^\s]+/gi, '[database-uri]')
    .replace(/\/app\/applet\/[^\s)]+/g, '[internal-module]');
  if (msg.length > 260) {
    msg = `${msg.slice(0, 257)}...`;
  }
  return msg || fallback;
}

/**
 * Ensures Telegram HTML messages stay safely under Telegram's 4096-character limit
 * while balancing <blockquote> tags if truncation occurs.
 */
export function enforceTelegramHtmlLimit(html: string, maxLen = 4000): string {
  if (!html || html.length <= maxLen) return html;
  const closeQuote = '</blockquote>';
  const suffix = `\n<i>✧ Output trimmed cleanly for Telegram.</i>\n${KAWAII_FOOTER}\n${closeQuote}`;
  const budget = Math.max(400, maxLen - suffix.length);
  let cut = html.slice(0, budget);
  // Avoid cutting inside an open HTML tag or entity
  const lastOpenBracket = cut.lastIndexOf('<');
  const lastCloseBracket = cut.lastIndexOf('>');
  if (lastOpenBracket > lastCloseBracket) {
    cut = cut.slice(0, lastOpenBracket);
  }
  const lastAmp = cut.lastIndexOf('&');
  const lastSemi = cut.lastIndexOf(';');
  if (lastAmp > lastSemi && cut.length - lastAmp < 12) {
    cut = cut.slice(0, lastAmp);
  }
  // Balance basic inline formatting tags inside cut
  for (const tag of ['b', 'i', 'code', 'u', 's', 'pre'] as const) {
    const opens = (cut.match(new RegExp(`<${tag}(?:\\s[^>]*)?>`, 'gi')) || []).length;
    const closes = (cut.match(new RegExp(`</${tag}>`, 'gi')) || []).length;
    if (opens > closes) {
      cut += `</${tag}>`.repeat(opens - closes);
    }
  }
  // If we opened a <blockquote> or <blockquote expandable> already, keep outer structure clean
  const openBlockquotes = (cut.match(/<blockquote\b[^>]*>/gi) || []).length;
  const closeBlockquotes = (cut.match(/<\/blockquote>/gi) || []).length;
  const extraCloses = Math.max(0, openBlockquotes - closeBlockquotes - 1);
  return `${cut}${extraCloses > 0 ? closeQuote.repeat(extraCloses) : ''}${suffix}`;
}

export function formatKawaiiCard(params: {
  theme?: ReplyThemeKey;
  headerLabel?: string;
  title: string;
  statusBadge?: string;
  lines: Array<string | null | undefined | false>;
  expandableDetails?: Array<string | null | undefined | false>;
  expandableTitle?: string;
  footer?: string;
  nextAction?: string;
}): string {
  const meta = THEME_HEADERS[params.theme || 'start'] || THEME_HEADERS.start;
  const headerText = escapeReplyHtml(params.headerLabel || `୨୧ ${meta.label} ୨୧`);
  const bodyLines = params.lines.filter((l): l is string => typeof l === 'string' && l.length > 0);
  const extraLines = (params.expandableDetails || []).filter(
    (l): l is string => typeof l === 'string' && l.length > 0
  );

  const formattedBody = bodyLines.map((l) => {
    const t = l.trimStart();
    if (
      t.startsWith('│') ||
      t.startsWith('╭') ||
      t.startsWith('╰') ||
      t.startsWith('•') ||
      t.startsWith('✧') ||
      t.startsWith('♡') ||
      t.startsWith('❖') ||
      t.startsWith('💬') ||
      t.startsWith('📊') ||
      t.startsWith('🏆') ||
      t.startsWith('<b>')
    ) {
      return `│ ${t.startsWith('│') ? t.slice(1).trimStart() : l}`;
    }
    return `│ ✧ ${l}`;
  });

  const sections: string[] = [
    '<blockquote>',
    `╭━━━〔 ${headerText} 〕━━━╮`,
    '',
    `♡ <b>${escapeReplyHtml(params.title)}</b>${params.statusBadge ? `  [<code>${escapeReplyHtml(params.statusBadge)}</code>]` : ''}`,
    '',
    '╭─〔 ✧ DETAILS ✧ 〕',
    ...formattedBody,
    '╰──────────────',
  ];

  if (params.nextAction) {
    sections.push(`✧ <i>${escapeReplyHtml(params.nextAction)}</i>`);
  }
  if (params.footer) {
    sections.push(`♡ <i>${escapeReplyHtml(params.footer)}</i>`);
  }
  sections.push('', `╰${DECORATIVE_SEPARATOR}╯`, KAWAII_FOOTER, '</blockquote>');

  if (extraLines.length > 0) {
    sections.push(
      '<blockquote expandable>',
      `╭─〔 ୨୧ ${escapeReplyHtml(params.expandableTitle || 'MORE DETAILS')} ୨୧ 〕`,
      ...extraLines.map((l) => (l.trimStart().startsWith('│') ? l : `│ ✧ ${l}`)),
      '╰──────────────',
      '</blockquote>'
    );
  }

  return enforceTelegramHtmlLimit(sections.join('\n'));
}

export function formatKawaiiSuccessCard(params: {
  title?: string;
  action: string;
  details: Array<string | null | undefined | false>;
  nextAction?: string;
}): string {
  const detailLines = params.details.filter((l): l is string => typeof l === 'string' && l.length > 0);
  const out = [
    '<blockquote>',
    '╭━━〔 💗 SUCCESS 💗 〕━━╮',
    params.title ? `│ ✧ <b>${escapeReplyHtml(params.title)}</b>` : '',
    ...detailLines.map((d) => `│ ✧ ${d}`),
    `│ ♡ Action: <b>${escapeReplyHtml(params.action.toUpperCase())}</b>`,
    '╰━━━━━━━━━━━━━━╯',
    params.nextAction ? `♡ <i>Next: ${escapeReplyHtml(params.nextAction)}</i>` : '',
    KAWAII_FOOTER,
    '</blockquote>',
  ].filter(Boolean);
  return enforceTelegramHtmlLimit(out.join('\n'));
}

export function formatKawaiiErrorCard(params: {
  reason: string;
  solution?: string;
  permission?: string;
  commandName?: string;
}): string {
  const safeReason = escapeReplyHtml(sanitizeTelegramErrorReason(params.reason));
  const safeSolution = escapeReplyHtml(
    params.solution || 'Check the command arguments and try again.'
  );
  const safePerm = escapeReplyHtml(params.permission || 'Standard Member');
  const out = [
    '<blockquote>',
    '╭━━〔 ⚠️ ERROR ⚠️ 〕━━╮',
    params.commandName ? `│ ✧ Command: <code>/${escapeReplyHtml(params.commandName)}</code>` : '',
    `│ ♡ Reason: ${safeReason}`,
    '│',
    `│ ✧ Solution: ${safeSolution}`,
    `│ ✧ Required permission: <b>${safePerm}</b>`,
    '╰━━━━━━━━━━━━━━━━━━╯',
    KAWAII_FOOTER,
    '</blockquote>',
  ].filter(Boolean);
  return enforceTelegramHtmlLimit(out.join('\n'));
}

export function formatKawaiiDeniedCard(params: {
  reason: string;
  permission: string;
  commandName?: string;
  solution?: string;
}): string {
  const safeReason = escapeReplyHtml(sanitizeTelegramErrorReason(params.reason));
  const safeSolution = escapeReplyHtml(
    params.solution || 'Ask a verified Group Administrator or Bot Owner to run this action.'
  );
  const out = [
    '<blockquote>',
    '╭━━〔 🔒 ACCESS DENIED 🔒 〕━━╮',
    params.commandName ? `│ ✧ Command: <code>/${escapeReplyHtml(params.commandName)}</code>` : '',
    `│ ♡ Reason: ${safeReason}`,
    `│ ✧ Required permission: <b>${escapeReplyHtml(params.permission)}</b>`,
    `│ ✧ How to fix: ${safeSolution}`,
    '╰━━━━━━━━━━━━━━━━━━╯',
    KAWAII_FOOTER,
    '</blockquote>',
  ].filter(Boolean);
  return enforceTelegramHtmlLimit(out.join('\n'));
}

export function formatKawaiiProcessingCard(params: {
  task: string;
  details?: string;
  commandName?: string;
}): string {
  const out = [
    '<blockquote>',
    '╭━━〔 ✨ PROCESSING ✨ 〕━━╮',
    params.commandName ? `│ ✧ Command: <code>/${escapeReplyHtml(params.commandName)}</code>` : '',
    `│ ♡ Task: <b>${escapeReplyHtml(params.task)}</b>`,
    params.details ? `│ ✧ ${escapeReplyHtml(params.details)}` : '',
    '╰━━━━━━━━━━━━━━━━━━╯',
    KAWAII_FOOTER,
    '</blockquote>',
  ].filter(Boolean);
  return enforceTelegramHtmlLimit(out.join('\n'));
}

export function formatKawaiiProfilePanel(params: {
  heading?: string;
  name: string;
  userId: string;
  username?: string | null;
  rank: string;
  level: number | string;
  xp: number | string;
  messageCount?: number | string;
  bio?: string | null;
  joinedDate?: string | null;
  extraLines?: Array<string | null | undefined | false>;
  expandableLines?: Array<string | null | undefined | false>;
  footerNote?: string;
}): string {
  const extras = (params.extraLines || []).filter((l): l is string => typeof l === 'string' && l.length > 0);
  const expand = (params.expandableLines || []).filter(
    (l): l is string => typeof l === 'string' && l.length > 0
  );
  const lines = [
    '<blockquote>',
    '╭━━━〔 ୨୧ KRISH GROUP ୨୧ 〕━━━╮',
    '',
    `♡ <b>${escapeReplyHtml(params.heading || 'WELCOME TO YOUR GROUP PANEL')}</b> ♡`,
    '',
    '╭─〔 YOUR PROFILE 〕',
    `│ ✧ Name: <b>${escapeReplyHtml(params.name)}</b>`,
    params.username ? `│ ✧ Username: @${escapeReplyHtml(params.username.replace(/^@/, ''))}` : '',
    `│ ✧ User ID: <code>${escapeReplyHtml(params.userId)}</code>`,
    `│ ✧ Rank: <b>${escapeReplyHtml(params.rank)}</b>`,
    `│ ✧ Level: <b>${escapeReplyHtml(String(params.level))}</b>`,
    `│ ✧ XP: <code>${escapeReplyHtml(String(params.xp))}</code>`,
    params.messageCount !== undefined
      ? `│ ✧ Messages: <b>${escapeReplyHtml(String(params.messageCount))}</b>`
      : '',
    params.joinedDate ? `│ ✧ Joined: <code>${escapeReplyHtml(params.joinedDate)}</code>` : '',
    params.bio ? `│ ✧ Bio: <i>${escapeReplyHtml(params.bio)}</i>` : '',
    ...extras.map((e) => (e.trimStart().startsWith('│') ? e : `│ ✧ ${e}`)),
    '╰──────────────',
    '',
    `♡ ${escapeReplyHtml(params.footerNote || 'Your group journey starts here!')}`,
    '',
    `╰${DECORATIVE_SEPARATOR}╯`,
    KAWAII_FOOTER,
    '</blockquote>',
  ].filter((l) => l !== '');

  if (expand.length > 0) {
    lines.push(
      '<blockquote expandable>',
      '╭─〔 ✧ ACTIVITY & RANKING HISTORY ✧ 〕',
      ...expand.map((e) => (e.trimStart().startsWith('│') ? e : `│ ✧ ${e}`)),
      '╰──────────────',
      '</blockquote>'
    );
  }
  return enforceTelegramHtmlLimit(lines.join('\n'));
}

export function premiumMessageFormatter(params: {
  title?: string;
  commandName?: string;
  category?: string;
  resultContent: string;
  status?: string;
  userName?: string;
}): string {
  const cleanTitle = escapeReplyHtml(params.title || 'KRISH GROUP RANKING PRO');
  const cleanCmd = params.commandName
    ? `│ ✧ Command: <code>/${escapeReplyHtml(params.commandName)}</code>`
    : '';
  const cleanCat = params.category
    ? `│ ✧ Category: <b>${escapeReplyHtml(params.category.toUpperCase())}</b>`
    : '';
  const cleanUser = params.userName
    ? `✧ Requested by: <b>${escapeReplyHtml(params.userName)}</b>`
    : '✧ Requested by: <b>Member</b>';
  const cleanStatus = escapeReplyHtml(params.status || 'SUCCESS');

  const lines = [
    '<blockquote>',
    `╭━━━〔 ୨୧ ${cleanTitle} ୨୧ 〕━━━╮`,
    cleanCmd,
    cleanCat,
    '╭─〔 ♡ RESULT ♡ 〕',
    params.resultContent,
    '╰──────────────',
    `✧ Status: <b>${cleanStatus}</b>`,
    cleanUser,
    `╰${DECORATIVE_SEPARATOR}╯`,
    KAWAII_FOOTER,
    '</blockquote>',
  ].filter(Boolean);

  return enforceTelegramHtmlLimit(lines.join('\n'));
}

export function formatBotCard(params: {
  theme: ReplyThemeKey;
  title: string;
  statusBadge?: string;
  lines: Array<string | null | undefined | false>;
  footer?: string;
}): string {
  return formatKawaiiCard({
    theme: params.theme,
    title: params.title,
    statusBadge: params.statusBadge,
    lines: params.lines,
    footer: params.footer,
  });
}

export function formatUniversalBlockquoteReply(params: {
  commandName: string;
  userName: string;
  groupName?: string;
  resultContent: string;
  status?: string;
  theme?: ReplyThemeKey;
}): string {
  const meta = THEME_HEADERS[params.theme || 'start'] || THEME_HEADERS.start;
  const lines = [
    '<blockquote>',
    `╭━━━〔 ୨୧ ${escapeReplyHtml(meta.label)} ୨୧ 〕━━━╮`,
    `│ ✧ Command: <code>/${escapeReplyHtml(params.commandName)}</code>`,
    `│ ✧ User: <b>${escapeReplyHtml(params.userName)}</b>`,
    params.groupName ? `│ ✧ Group: <b>${escapeReplyHtml(params.groupName)}</b>` : '',
    '╭─〔 ♡ RESULT ♡ 〕',
    params.resultContent,
    '╰──────────────',
    `♡ Status: <b>${escapeReplyHtml(params.status || 'SUCCESS')}</b>`,
    `╰${DECORATIVE_SEPARATOR}╯`,
    KAWAII_FOOTER,
    '</blockquote>',
  ].filter(Boolean);

  return enforceTelegramHtmlLimit(lines.join('\n'));
}

/**
 * Ensures any legacy HTML Telegram message that lacks the Cute Kawaii box frame
 * is wrapped seamlessly without mutating or stripping its inner HTML markup.
 */
export function wrapLegacyReplyInKawaiiFrame(htmlText: string): string {
  const raw = String(htmlText || '').trim();
  if (!raw) return raw;
  // Already framed by Kawaii / bot-reply-formatter
  if (raw.includes('╭━━') || raw.includes('╭─〔')) {
    if (!raw.startsWith('<blockquote>')) {
      return enforceTelegramHtmlLimit(`<blockquote>\n${raw}\n</blockquote>`);
    }
    return enforceTelegramHtmlLimit(raw);
  }

  // Strip outer redundant single <blockquote>...</blockquote> so we don't nest blockquotes invalidly
  let inner = raw;
  if (inner.startsWith('<blockquote>') && inner.endsWith('</blockquote>')) {
    inner = inner.slice('<blockquote>'.length, inner.length - '</blockquote>'.length).trim();
  }
  // Also guard against nested <blockquote> inside legacy string
  inner = inner.replace(/<\/?blockquote\b[^>]*>/gi, '');

  const isDeniedLike =
    /^(?:🔒|🚫)\s*/.test(inner) ||
    /<b>(?:access denied|access restricted|permission denied|unauthorized|owner authorization required)/i.test(inner);
  const isErrorLike =
    !isDeniedLike &&
    (/^(?:❌|⚠️|⛔)\s*/.test(inner) ||
      /<b>(?:action failed|error|invalid|failed|not found|usage:)/i.test(inner));
  const isSuccessLike =
    !isDeniedLike &&
    !isErrorLike &&
    (/^(?:✅|🎉|💗|✨)\s*/.test(inner) ||
      /<b>(?:success|saved|enabled|disabled|updated|muted|banned|kicked|pinned|granted|unlocked|locked|claimed|adopted)/i.test(
        inner
      ));

  const badge = isDeniedLike
    ? '╭━━〔 🔒 ACCESS DENIED 🔒 〕━━╮'
    : isErrorLike
      ? '╭━━〔 ⚠️ ERROR ⚠️ 〕━━╮'
      : isSuccessLike
        ? '╭━━〔 💗 SUCCESS 💗 〕━━╮'
        : '╭━━━〔 ୨୧ KRISH GROUP ୨୧ 〕━━━╮';

  const closing =
    isDeniedLike || isErrorLike
      ? '╰━━━━━━━━━━━━━━━━━━╯'
      : isSuccessLike
        ? '╰━━━━━━━━━━━━━━╯'
        : `╰${DECORATIVE_SEPARATOR}╯`;

  const framed = [
    '<blockquote>',
    badge,
    '',
    inner,
    '',
    closing,
    KAWAII_FOOTER,
    '</blockquote>',
  ].join('\n');

  return enforceTelegramHtmlLimit(framed);
}

export function formatDurationCompact(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0:00';
  const s = Math.floor(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

// ============================================================
// KAWAII ANIME LUXURY — CENTRALIZED SHARED UI COMPONENTS
// Pastel Pink · Lavender Purple · Sky Blue · Soft Gold · Velvet Dark
// Symbols: ୨୧ ♡ ✧ ꒰ ꒱ ʚɞ ✿ ❀ ★ ☆
// ============================================================

export type AnimeInlineButton =
  | { text: string; callback_data: string }
  | { text: string; url: string }
  | { text: string; web_app: { url: string } };

export const ANIME_DIVIDER_LIGHT = '❀ ┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈ ❀';
export const ANIME_DIVIDER_HEAVY = '╭━━━━━━━━━━━━━━━━━━━━╮';
export const ANIME_DIVIDER_CLOSE = '╰━━━━━━━━━━━━━━━━━━━━╯';

/**
 * 1. AnimeHeader — Luxury Kawaii Anime section header bar
 */
export function AnimeHeader(title: string, subtitle?: string): string {
  const safeTitle = escapeReplyHtml(title.trim() || 'KRISH GROUP RANKING PRO');
  const lines = [
    `╭━━━〔 ୨୧ <b>${safeTitle}</b> ୨୧ 〕━━━╮`,
    subtitle ? `✿ <i>${escapeReplyHtml(subtitle)}</i> ✿` : '',
  ].filter(Boolean);
  return lines.join('\n');
}

/**
 * 2. AnimeFooter — Luxury Kawaii Anime closing ribbon
 */
export function AnimeFooter(note?: string): string {
  const lines = [
    note ? `♡ <i>${escapeReplyHtml(note)}</i>` : '',
    `╰${DECORATIVE_SEPARATOR}╯`,
    KAWAII_FOOTER,
  ].filter(Boolean);
  return lines.join('\n');
}

/**
 * 3. AnimeDivider — Ornamental sakura & starlight divider
 */
export function AnimeDivider(label?: string): string {
  if (!label) return ANIME_DIVIDER_LIGHT;
  return `╭─〔 ✧ <b>${escapeReplyHtml(label)}</b> ✧ 〕`;
}

/**
 * 4. AnimeProfileCard — Kawaii Anime Luxury member profile panel
 */
export function AnimeProfileCard(params: {
  heading?: string;
  name: string;
  userId: string;
  username?: string | null;
  groupName?: string | null;
  rank: string;
  level: number | string;
  xp: number | string;
  coins?: number | string;
  messages?: number | string;
  streak?: number | string;
  status?: string;
  badges?: string[];
  bio?: string | null;
  footerNote?: string;
}): string {
  const extra: Array<string | false> = [
    params.groupName ? `Group: <b>${escapeReplyHtml(params.groupName)}</b>` : false,
    params.status ? `Account: <b>${escapeReplyHtml(params.status)}</b>` : false,
    params.coins !== undefined ? `Coins: <b>${escapeReplyHtml(String(params.coins))}</b>` : false,
    params.streak !== undefined ? `Streak: <b>${escapeReplyHtml(String(params.streak))}d</b>` : false,
    params.badges && params.badges.length > 0
      ? `Badges: ${params.badges.slice(0, 5).map((b) => escapeReplyHtml(b)).join(' · ')}`
      : false,
  ];
  return formatKawaiiProfilePanel({
    heading: params.heading || '✿ ANIME MEMBER PROFILE ✿',
    name: params.name,
    userId: params.userId,
    username: params.username,
    rank: params.rank,
    level: params.level,
    xp: params.xp,
    messageCount: params.messages,
    bio: params.bio,
    extraLines: extra,
    footerNote: params.footerNote || '✦ Powered by KRISH GROUP RANKING PRO ✦',
  });
}

/**
 * 5. AnimeRankingCard — Kawaii Anime Luxury leaderboard presentation
 */
export function AnimeRankingCard(params: {
  title: string;
  periodLabel: string;
  subtitle?: string;
  entries: Array<{
    rank: number;
    name: string;
    metric: string;
    detail?: string;
  }>;
  footerNote?: string;
}): string {
  const medalFor = (rank: number) =>
    rank === 1 ? '🥇' : rank === 2 ? '🥈' : rank === 3 ? '🥉' : `★ #${rank}`;

  const rows =
    params.entries.length > 0
      ? params.entries.slice(0, 15).map((entry) => {
          const detailSuffix = entry.detail ? ` — <i>${escapeReplyHtml(entry.detail)}</i>` : '';
          return `${medalFor(entry.rank)} <b>${escapeReplyHtml(entry.name)}</b> · <code>${escapeReplyHtml(entry.metric)}</code>${detailSuffix}`;
        })
      : ['<i>No recorded ranking entries yet for this timeframe.</i>'];

  return formatKawaiiCard({
    theme: 'ranking',
    headerLabel: '୨୧ ✦ KRISH RANKING ARENA ✦ ୨୧',
    title: params.title,
    statusBadge: params.periodLabel.toUpperCase(),
    lines: [
      params.subtitle ? `✿ ${escapeReplyHtml(params.subtitle)}` : null,
      ...rows,
    ],
    footer: params.footerNote || 'Live PostgreSQL verified rankings · @cchatfightbot',
  });
}

/**
 * 6. AnimeInfoCard — General Kawaii Anime Luxury info card
 */
export function AnimeInfoCard(params: {
  theme?: ReplyThemeKey;
  headerLabel?: string;
  title: string;
  badge?: string;
  lines: Array<string | null | undefined | false>;
  expandableTitle?: string;
  expandableLines?: Array<string | null | undefined | false>;
  nextAction?: string;
  footer?: string;
}): string {
  return formatKawaiiCard({
    theme: params.theme || 'start',
    headerLabel: params.headerLabel || '୨୧ ✦ KRISH GROUP RANKING PRO ✦ ୨୧',
    title: params.title,
    statusBadge: params.badge,
    lines: params.lines,
    expandableTitle: params.expandableTitle,
    expandableDetails: params.expandableLines,
    nextAction: params.nextAction,
    footer: params.footer,
  });
}

/**
 * 7. AnimeSuccessMessage — Kawaii Anime Luxury success confirmation card
 */
export function AnimeSuccessMessage(params: {
  title: string;
  action: string;
  details: Array<string | null | undefined | false>;
  nextAction?: string;
}): string {
  return formatKawaiiSuccessCard(params);
}

/**
 * 8. AnimeErrorMessage — Kawaii Anime Luxury error feedback card
 */
export function AnimeErrorMessage(params: {
  reason: string;
  solution?: string;
  permission?: string;
  commandName?: string;
}): string {
  return formatKawaiiErrorCard(params);
}

/**
 * 9. AnimeWarningMessage — Kawaii Anime Luxury warning / notice card
 */
export function AnimeWarningMessage(params: {
  title: string;
  message: string;
  hint?: string;
  commandName?: string;
}): string {
  const lines = [
    '<blockquote>',
    '╭━━〔 🌸 NOTICE 🌸 〕━━╮',
    params.commandName ? `│ ✧ Command: <code>/${escapeReplyHtml(params.commandName)}</code>` : '',
    `│ ♡ <b>${escapeReplyHtml(params.title)}</b>`,
    `│ ✧ ${escapeReplyHtml(sanitizeTelegramErrorReason(params.message))}`,
    params.hint ? `│ ✿ Tip: <i>${escapeReplyHtml(params.hint)}</i>` : '',
    '╰━━━━━━━━━━━━━━━━━━╯',
    KAWAII_FOOTER,
    '</blockquote>',
  ].filter(Boolean);
  return enforceTelegramHtmlLimit(lines.join('\n'));
}

/**
 * 10. AnimeHelpMenu — Kawaii Anime Luxury help / category summary view
 */
export function AnimeHelpMenu(params: {
  title: string;
  subtitle?: string;
  totalCommands: number;
  pageLabel?: string;
  items: Array<{ label: string; description: string }>;
  footer?: string;
}): string {
  const itemLines =
    params.items.length > 0
      ? params.items.map(
          (item) => `✧ <b>${escapeReplyHtml(item.label)}</b> — ${escapeReplyHtml(item.description)}`
        )
      : ['<i>No matching commands found.</i>'];

  return formatKawaiiCard({
    theme: 'help',
    headerLabel: '୨୧ ✿ ANIME HELP CENTER ✿ ୨୧',
    title: params.title,
    statusBadge: params.pageLabel || `${params.totalCommands} COMMANDS`,
    lines: [
      params.subtitle ? `♡ ${escapeReplyHtml(params.subtitle)}` : null,
      ...itemLines,
    ],
    footer: params.footer || 'Use /allcommands, /category <name>, or /searchcommand <word>',
  });
}

/**
 * 11. AnimeInlineKeyboard — Structured Kawaii Anime Luxury inline keyboard builder
 * Automatically enforces valid non-empty rows and optional Back / Home / Refresh / Close footer.
 */
export function AnimeInlineKeyboard(
  rows: Array<Array<AnimeInlineButton>>,
  nav?: {
    prev?: { text?: string; callbackData: string };
    next?: { text?: string; callbackData: string };
    backCallback?: string;
    homeCallback?: string;
    refreshCallback?: string;
    closeCallback?: string;
  }
): { inline_keyboard: Array<Array<AnimeInlineButton>> } {
  const keyboard: Array<Array<AnimeInlineButton>> = rows.filter((r) => Array.isArray(r) && r.length > 0);

  if (nav?.prev || nav?.next) {
    const pager: AnimeInlineButton[] = [];
    if (nav.prev) {
      pager.push({ text: nav.prev.text || '♡ Previous', callback_data: nav.prev.callbackData });
    }
    if (nav.next) {
      pager.push({ text: nav.next.text || '✧ Next', callback_data: nav.next.callbackData });
    }
    keyboard.push(pager);
  }

  const footerRow: AnimeInlineButton[] = [];
  if (nav?.backCallback) {
    footerRow.push({ text: '« Back', callback_data: nav.backCallback });
  }
  if (nav?.homeCallback) {
    footerRow.push({ text: '୨୧ Home', callback_data: nav.homeCallback });
  }
  if (nav?.refreshCallback) {
    footerRow.push({ text: '✧ Refresh', callback_data: nav.refreshCallback });
  }
  if (nav?.closeCallback) {
    footerRow.push({ text: '✕ Close', callback_data: nav.closeCallback });
  }
  if (footerRow.length > 0) {
    keyboard.push(footerRow);
  }

  return { inline_keyboard: keyboard };
}

