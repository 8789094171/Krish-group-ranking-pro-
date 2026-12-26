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
export const KAWAII_FOOTER = '˹ᴋʀɪsʜ ɢʀᴏᴜᴘ ʀᴀɴᴋɪɴɢ ᴘʀᴏ˼';

const SMALL_CAPS_MAP: Record<string, string> = {
  a: 'ᴀ', b: 'ʙ', c: 'ᴄ', d: 'ᴅ', e: 'ᴇ', f: 'ғ', g: 'ɢ', h: 'ʜ', i: 'ɪ',
  j: 'ᴊ', k: 'ᴋ', l: 'ʟ', m: 'ᴍ', n: 'ɴ', o: 'ᴏ', p: 'ᴘ', q: 'ǫ', r: 'ʀ',
  s: 's', t: 'ᴛ', u: 'ᴜ', v: 'ᴠ', w: 'ᴡ', x: 'x', y: 'ʏ', z: 'ᴢ',
};

const SMALL_CAPS_HEADER = '✦ ᴋʀɪsʜ ɢʀᴏᴜᴘ ʀᴀɴᴋɪɴɢ ᴘʀᴏ ✦';

/**
 * Converts plain display labels into crisp Telegram Small-Caps Unicode style
 * while leaving URLs, emails, @mentions, /commands, #hashtags, HTML entities,
 * bot tokens, numbers, and emojis intact.
 */
export function toSmallCaps(input: string): string {
  const s = String(input ?? '');
  if (!s) return '';
  return s
    .split(/(\s+)/)
    .map((token) => {
      if (!token || /^\s+$/.test(token)) return token;
      // Split token around HTML entities so entities like &amp; are never altered
      if (token.includes('&')) {
        return token
          .split(/(&(?:#\d+|#x[0-9a-f]+|[a-z][a-z0-9]*);)/gi)
          .map((part) => {
            if (!part || /^&(?:#\d+|#x[0-9a-f]+|[a-z][a-z0-9]*);$/i.test(part)) return part;
            return convertSmallCapsToken(part);
          })
          .join('');
      }
      return convertSmallCapsToken(token);
    })
    .join('');
}

function convertSmallCapsToken(token: string): string {
  if (!token) return token;
  const match = token.match(/^([("'“‘\[{<*•✧❖✿❀✦୨୧]+)?(.*?)([)"'”’\]}>.,:;!?*]+)?$/);
  const lead = match?.[1] ?? '';
  const core = match?.[2] ?? token;
  const trail = match?.[3] ?? '';
  if (
    !core ||
    /^\/[a-z0-9_]/i.test(core) ||
    /^@[a-z0-9_]+$/i.test(core) ||
    /^#[a-z0-9_]+$/i.test(core) ||
    /^(?:https?:\/\/|t\.me\/|www\.)/i.test(core) ||
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(core) ||
    /^\d{6,16}:[A-Za-z0-9_-]{20,80}$/.test(core)
  ) {
    return token;
  }
  let converted = '';
  for (const ch of core) {
    const low = ch.toLowerCase();
    converted += SMALL_CAPS_MAP[low] ?? ch;
  }
  return `${lead}${converted}${trail}`;
}

/**
 * Converts visible text inside Telegram HTML to Small-Caps while preserving:
 * - all HTML tags & attributes (<a>, <tg-emoji>, <blockquote expandable>, etc.)
 * - all HTML entities (&amp;, &lt;, &gt;, etc.)
 * - all content inside <code>...</code> and <pre>...</pre> (copyable IDs, commands, passwords, hashes)
 * - URLs, emails, @mentions, /commands, #hashtags, numbers, and emojis
 */
export function toSmallCapsHtml(input: string): string {
  const s = String(input ?? '');
  if (!s) return '';
  if (!s.includes('<')) return toSmallCaps(s);

  const parts = s.split(/(<\/?[a-zA-Z0-9-]+(?:\s[^>]*)?>)/g);
  let codeDepth = 0;
  let preDepth = 0;

  return parts
    .map((part) => {
      if (!part) return part;
      const tagMatch = part.match(/^<(\/?)([a-zA-Z0-9-]+)(?:\s[^>]*)?>$/);
      if (tagMatch) {
        const isClose = tagMatch[1] === '/';
        const tagName = tagMatch[2].toLowerCase();
        if (tagName === 'code') {
          codeDepth = isClose ? Math.max(0, codeDepth - 1) : codeDepth + 1;
        } else if (tagName === 'pre') {
          preDepth = isClose ? Math.max(0, preDepth - 1) : preDepth + 1;
        }
        return part;
      }
      if (codeDepth > 0 || preDepth > 0) {
        return part;
      }
      return toSmallCaps(part);
    })
    .join('');
}

/**
 * Applies Small-Caps styling to Telegram button labels inside inline_keyboard
 * or reply keyboard markups without altering callback_data, URLs, copy_text, or actions.
 */
export function applySmallCapsToReplyMarkup(
  replyMarkup?: Record<string, unknown>
): Record<string, unknown> | undefined {
  if (!replyMarkup || typeof replyMarkup !== 'object') return replyMarkup;
  const out: Record<string, unknown> = { ...replyMarkup };

  if (Array.isArray(replyMarkup.inline_keyboard)) {
    out.inline_keyboard = replyMarkup.inline_keyboard.map((row) => {
      if (!Array.isArray(row)) return row;
      return row.map((btn) => {
        if (!btn || typeof btn !== 'object') return btn;
        const b = btn as Record<string, unknown>;
        if (typeof b.text === 'string') {
          return { ...b, text: toSmallCaps(b.text) };
        }
        return b;
      });
    });
  }

  if (Array.isArray(replyMarkup.keyboard)) {
    out.keyboard = replyMarkup.keyboard.map((row) => {
      if (!Array.isArray(row)) return row;
      return row.map((btn) => {
        if (typeof btn === 'string') return toSmallCaps(btn);
        if (!btn || typeof btn !== 'object') return btn;
        const b = btn as Record<string, unknown>;
        if (typeof b.text === 'string') {
          return { ...b, text: toSmallCaps(b.text) };
        }
        return b;
      });
    });
  }

  if (typeof replyMarkup.input_field_placeholder === 'string') {
    out.input_field_placeholder = toSmallCaps(replyMarkup.input_field_placeholder).slice(0, 64);
  }

  return out;
}

/**
 * Applies Small-Caps styling to outgoing Telegram Bot API UI payloads globally
 * without modifying chat titles/descriptions, callback_data, URLs, or command names.
 */
export function applySmallCapsToTelegramPayload(
  method: string,
  payload?: Record<string, unknown>
): Record<string, unknown> | undefined {
  if (!payload) return payload;
  const out: Record<string, unknown> = { ...payload };
  const isHtml =
    typeof out.parse_mode === 'string' && out.parse_mode.toLowerCase() === 'html';

  if (out.reply_markup && typeof out.reply_markup === 'object') {
    out.reply_markup = applySmallCapsToReplyMarkup(out.reply_markup as Record<string, unknown>);
  }

  switch (method) {
    case 'sendMessage':
    case 'editMessageText':
      if (typeof out.text === 'string') {
        out.text = isHtml ? toSmallCapsHtml(out.text) : toSmallCaps(out.text);
      }
      break;
    case 'editMessageCaption':
    case 'sendPhoto':
    case 'sendVideo':
    case 'sendAudio':
    case 'sendVoice':
    case 'sendAnimation':
    case 'sendDocument':
      if (typeof out.caption === 'string') {
        out.caption = isHtml ? toSmallCapsHtml(out.caption) : toSmallCaps(out.caption);
      }
      break;
    case 'answerCallbackQuery':
      if (typeof out.text === 'string') {
        const styled = toSmallCaps(out.text);
        out.text = styled.length > 200 ? `${styled.slice(0, 197)}...` : styled;
      }
      break;
    case 'answerInlineQuery':
      if (Array.isArray(out.results)) {
        out.results = out.results.map((item) => {
          if (!item || typeof item !== 'object') return item;
          const r = { ...(item as Record<string, unknown>) };
          if (typeof r.title === 'string') r.title = toSmallCaps(r.title);
          if (typeof r.description === 'string') r.description = toSmallCaps(r.description);
          if (r.reply_markup && typeof r.reply_markup === 'object') {
            r.reply_markup = applySmallCapsToReplyMarkup(r.reply_markup as Record<string, unknown>);
          }
          if (r.input_message_content && typeof r.input_message_content === 'object') {
            const imc = { ...(r.input_message_content as Record<string, unknown>) };
            const imcHtml =
              typeof imc.parse_mode === 'string' && imc.parse_mode.toLowerCase() === 'html';
            if (typeof imc.message_text === 'string') {
              imc.message_text = imcHtml
                ? toSmallCapsHtml(imc.message_text)
                : toSmallCaps(imc.message_text);
            }
            r.input_message_content = imc;
          }
          return r;
        });
      }
      if (out.button && typeof out.button === 'object') {
        const btn = { ...(out.button as Record<string, unknown>) };
        if (typeof btn.text === 'string') btn.text = toSmallCaps(btn.text);
        out.button = btn;
      }
      break;
    case 'sendPoll':
      if (typeof out.question === 'string') {
        out.question = toSmallCaps(out.question).slice(0, 300);
      }
      if (Array.isArray(out.options)) {
        out.options = out.options.map((opt) => {
          if (typeof opt === 'string') return toSmallCaps(opt).slice(0, 100);
          if (opt && typeof opt === 'object') {
            const o = { ...(opt as Record<string, unknown>) };
            if (typeof o.text === 'string') o.text = toSmallCaps(o.text).slice(0, 100);
            return o;
          }
          return opt;
        });
      }
      if (typeof out.explanation === 'string') {
        const expHtml =
          typeof out.explanation_parse_mode === 'string' &&
          out.explanation_parse_mode.toLowerCase() === 'html';
        out.explanation = expHtml
          ? toSmallCapsHtml(out.explanation)
          : toSmallCaps(out.explanation);
      }
      break;
    case 'setMyCommands':
      if (Array.isArray(out.commands)) {
        out.commands = out.commands.map((cmd) => {
          if (!cmd || typeof cmd !== 'object') return cmd;
          const c = { ...(cmd as Record<string, unknown>) };
          if (typeof c.description === 'string') {
            c.description = toSmallCaps(c.description).slice(0, 256);
          }
          return c;
        });
      }
      break;
    default:
      break;
  }

  return out;
}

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
 * Ensures a single Telegram HTML message (such as editMessageText or caption)
 * stays safely under Telegram's character limit while balancing HTML tags.
 */
export function enforceTelegramHtmlLimit(html: string, maxLen = 4000): string {
  if (!html || html.length <= maxLen) return html;
  const closeQuote = '</blockquote>';
  const suffix = `\n❖ <i>${toSmallCaps('Output formatted for single-message view limit.')}</i>\n╰${DECORATIVE_SEPARATOR}╯\n${KAWAII_FOOTER}\n${closeQuote}`;
  const budget = Math.max(400, maxLen - suffix.length);
  let cut = html.slice(0, budget);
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
  for (const tag of ['b', 'i', 'code', 'u', 's', 'pre', 'a'] as const) {
    const opens = (cut.match(new RegExp(`<${tag}(?:\\s[^>]*)?>`, 'gi')) || []).length;
    const closes = (cut.match(new RegExp(`</${tag}>`, 'gi')) || []).length;
    if (opens > closes) {
      cut += `</${tag}>`.repeat(opens - closes);
    }
  }
  const openBlockquotes = (cut.match(/<blockquote\b[^>]*>/gi) || []).length;
  const closeBlockquotes = (cut.match(/<\/blockquote>/gi) || []).length;
  const extraCloses = Math.max(0, openBlockquotes - closeBlockquotes - 1);
  return `${cut}${extraCloses > 0 ? closeQuote.repeat(extraCloses) : ''}${suffix}`;
}

function balanceHtmlFragmentTags(fragment: string): string {
  let balanced = fragment;
  for (const tag of ['b', 'i', 'code', 'u', 's', 'pre', 'a'] as const) {
    const opens = (balanced.match(new RegExp(`<${tag}(?:\\s[^>]*)?>`, 'gi')) || []).length;
    const closes = (balanced.match(new RegExp(`</${tag}>`, 'gi')) || []).length;
    if (opens > closes) {
      balanced += `</${tag}>`.repeat(opens - closes);
    }
  }
  return balanced;
}

/**
 * Splits long Telegram HTML messages safely across sequential chunks while preserving
 * Blockquote Front Style framing and balanced HTML tags (no data truncation).
 */
export function splitTelegramHtmlMessage(html: string, maxLen = 3950): string[] {
  const raw = String(html || '').trim();
  if (!raw) return [];
  if (raw.length <= maxLen) return [raw];

  // Unwrap single outer blockquote cleanly if present so each chunk can hold its own valid blockquote frame
  let inner = raw;
  const hasOuterQuote = /^<blockquote\b[^>]*>/i.test(inner) && /<\/blockquote>$/i.test(inner);
  if (hasOuterQuote) {
    inner = inner
      .replace(/^<blockquote\b[^>]*>\s*/i, '')
      .replace(/\s*<\/blockquote>$/i, '')
      .trim();
  }
  inner = inner.replace(/<\/?blockquote\b[^>]*>/gi, '');

  const lines = inner.split('\n');
  const rawChunks: string[] = [];
  const safeBudget = Math.max(800, maxLen - 220);
  let current: string[] = [];
  let currentLen = 0;

  for (const line of lines) {
    if (line.length > safeBudget) {
      if (current.length > 0) {
        rawChunks.push(current.join('\n'));
        current = [];
        currentLen = 0;
      }
      // Split an unusually long single line cleanly on spaces without cutting HTML entities/tags
      let rem = line;
      while (rem.length > safeBudget) {
        let splitAt = rem.lastIndexOf(' ', safeBudget);
        if (splitAt < 200) splitAt = safeBudget;
        const lastLt = rem.lastIndexOf('<', splitAt);
        const lastGt = rem.lastIndexOf('>', splitAt);
        if (lastLt > lastGt) splitAt = Math.max(100, lastLt);
        rawChunks.push(rem.slice(0, splitAt).trimEnd());
        rem = rem.slice(splitAt).trimStart();
      }
      if (rem) {
        current = [rem];
        currentLen = rem.length;
      }
      continue;
    }

    const addedLen = (current.length > 0 ? 1 : 0) + line.length;
    if (currentLen + addedLen > safeBudget && current.length > 0) {
      rawChunks.push(current.join('\n'));
      current = [line];
      currentLen = line.length;
    } else {
      current.push(line);
      currentLen += addedLen;
    }
  }
  if (current.length > 0) {
    rawChunks.push(current.join('\n'));
  }

  if (rawChunks.length <= 1) {
    return [enforceTelegramHtmlLimit(raw, maxLen)];
  }

  const total = rawChunks.length;
  return rawChunks.map((chunk, idx) => {
    const body = balanceHtmlFragmentTags(chunk.trim());
    const hasHeader = body.includes('╭━━━〔');
    const hasFooter = body.includes('╰━━') && body.includes(KAWAII_FOOTER);
    const out: string[] = ['<blockquote>'];
    if (!hasHeader) {
      out.push(`╭━━━〔 ${SMALL_CAPS_HEADER} 〕━━━╮`);
      out.push(`✦ ${toSmallCaps(`PAGE ${idx + 1} / ${total}`)} ✦`);
    }
    out.push(body);
    if (!hasFooter) {
      out.push(`╰${DECORATIVE_SEPARATOR}╯`);
      out.push(KAWAII_FOOTER);
    }
    if (hasFooter && total > 1) {
      out.push(`<i>✦ ${toSmallCaps(`Part ${idx + 1} of ${total}`)}</i>`);
    }
    out.push('</blockquote>');
    return out.join('\n').slice(0, 4090);
  });
}

function normalizeBulletLine(line: string): string {
  const t = line.trimStart();
  if (!t) return '';
  if (
    t.startsWith('╭') ||
    t.startsWith('╰') ||
    t.startsWith('✦') ||
    t.startsWith('❖') ||
    t.startsWith('<blockquote>') ||
    t.startsWith('</blockquote>')
  ) {
    return line;
  }
  if (t.startsWith('│')) {
    const stripped = t.slice(1).trimStart();
    if (!stripped) return '';
    if (/^[✧•◦-]\s+/.test(stripped)) {
      return `❖ ${stripped.replace(/^[✧•◦-]\s+/, '')}`;
    }
    return `❖ ${stripped}`;
  }
  if (/^[✧•◦-]\s+/.test(t)) {
    return `❖ ${t.replace(/^[✧•◦-]\s+/, '')}`;
  }
  return `❖ ${t}`;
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
  allowMultiMessage?: boolean;
}): string {
  const meta = THEME_HEADERS[params.theme || 'start'] || THEME_HEADERS.start;
  const headerText = escapeReplyHtml(toSmallCaps(params.headerLabel || '✦ KRISH GROUP RANKING PRO ✦'));
  const titleText = escapeReplyHtml(toSmallCaps(params.title || meta.label));
  const titleBadge = params.statusBadge ? ` [<code>${escapeReplyHtml(params.statusBadge)}</code>]` : '';
  const bodyLines = params.lines.filter((l): l is string => typeof l === 'string' && l.trim().length > 0);
  const extraLines = (params.expandableDetails || []).filter(
    (l): l is string => typeof l === 'string' && l.trim().length > 0
  );

  const formattedBody = bodyLines.map((l) => normalizeBulletLine(l));

  const sections: string[] = [
    '<blockquote>',
    `╭━━━〔 ${headerText} 〕━━━╮`,
    `✦ <b>${titleText}</b>${titleBadge} ✦`,
    ...formattedBody,
  ];

  if (params.nextAction) {
    sections.push(`❖ <i>${escapeReplyHtml(toSmallCaps(params.nextAction))}</i>`);
  }
  if (params.footer) {
    sections.push(`❖ <i>${escapeReplyHtml(toSmallCaps(params.footer))}</i>`);
  }
  sections.push(`╰${DECORATIVE_SEPARATOR}╯`, KAWAII_FOOTER, '</blockquote>');

  if (extraLines.length > 0) {
    sections.push(
      '<blockquote expandable>',
      `✦ <b>${escapeReplyHtml(toSmallCaps(params.expandableTitle || 'MORE DETAILS'))}</b> ✦`,
      ...extraLines.map((l) => normalizeBulletLine(l)),
      '</blockquote>'
    );
  }

  const joined = toSmallCapsHtml(sections.join('\n'));
  return params.allowMultiMessage ? joined : enforceTelegramHtmlLimit(joined);
}

export function formatKawaiiSuccessCard(params: {
  title?: string;
  action: string;
  details: Array<string | null | undefined | false>;
  nextAction?: string;
}): string {
  const detailLines = params.details.filter((l): l is string => typeof l === 'string' && l.trim().length > 0);
  const out = [
    '<blockquote>',
    `╭━━━〔 ${SMALL_CAPS_HEADER} 〕━━━╮`,
    `✦ <b>${escapeReplyHtml(toSmallCaps(params.title || 'ACTION COMPLETED'))}</b> ✦`,
    ...detailLines.map((d) => normalizeBulletLine(d)),
    `❖ ${toSmallCaps('Action')}: <b>${escapeReplyHtml(toSmallCaps(params.action))}</b>`,
    params.nextAction ? `❖ <i>${toSmallCaps('Next')}: ${escapeReplyHtml(toSmallCaps(params.nextAction))}</i>` : '',
    `╰${DECORATIVE_SEPARATOR}╯`,
    KAWAII_FOOTER,
    '</blockquote>',
  ].filter(Boolean);
  return enforceTelegramHtmlLimit(toSmallCapsHtml(out.join('\n')));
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
    `╭━━━〔 ${SMALL_CAPS_HEADER} 〕━━━╮`,
    `✦ <b>${toSmallCaps('ACTION NOTICE')}</b> ✦`,
    params.commandName ? `❖ ${toSmallCaps('Command')}: <code>/${escapeReplyHtml(params.commandName)}</code>` : '',
    `❖ ${toSmallCaps('Reason')}: ${safeReason}`,
    `❖ ${toSmallCaps('Solution')}: ${safeSolution}`,
    `❖ ${toSmallCaps('Required permission')}: <b>${safePerm}</b>`,
    `╰${DECORATIVE_SEPARATOR}╯`,
    KAWAII_FOOTER,
    '</blockquote>',
  ].filter(Boolean);
  return enforceTelegramHtmlLimit(toSmallCapsHtml(out.join('\n')));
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
    `╭━━━〔 ${SMALL_CAPS_HEADER} 〕━━━╮`,
    `✦ <b>${toSmallCaps('ACCESS RESTRICTED')}</b> ✦`,
    params.commandName ? `❖ ${toSmallCaps('Command')}: <code>/${escapeReplyHtml(params.commandName)}</code>` : '',
    `❖ ${toSmallCaps('Reason')}: ${safeReason}`,
    `❖ ${toSmallCaps('Required permission')}: <b>${escapeReplyHtml(params.permission)}</b>`,
    `❖ ${toSmallCaps('How to fix')}: ${safeSolution}`,
    `╰${DECORATIVE_SEPARATOR}╯`,
    KAWAII_FOOTER,
    '</blockquote>',
  ].filter(Boolean);
  return enforceTelegramHtmlLimit(toSmallCapsHtml(out.join('\n')));
}

export function formatKawaiiProcessingCard(params: {
  task: string;
  details?: string;
  commandName?: string;
}): string {
  const out = [
    '<blockquote>',
    `╭━━━〔 ${SMALL_CAPS_HEADER} 〕━━━╮`,
    `✦ <b>${toSmallCaps('PROCESSING REQUEST')}</b> ✦`,
    params.commandName ? `❖ ${toSmallCaps('Command')}: <code>/${escapeReplyHtml(params.commandName)}</code>` : '',
    `❖ ${toSmallCaps('Task')}: <b>${escapeReplyHtml(params.task)}</b>`,
    params.details ? `❖ ${escapeReplyHtml(params.details)}` : '',
    `╰${DECORATIVE_SEPARATOR}╯`,
    KAWAII_FOOTER,
    '</blockquote>',
  ].filter(Boolean);
  return enforceTelegramHtmlLimit(toSmallCapsHtml(out.join('\n')));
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
  const extras = (params.extraLines || []).filter((l): l is string => typeof l === 'string' && l.trim().length > 0);
  const expand = (params.expandableLines || []).filter(
    (l): l is string => typeof l === 'string' && l.trim().length > 0
  );
  const lines = [
    '<blockquote>',
    `╭━━━〔 ${SMALL_CAPS_HEADER} 〕━━━╮`,
    `✦ <b>${escapeReplyHtml(params.heading || 'MEMBER PROFILE')}</b> ✦`,
    `❖ Name: <b>${escapeReplyHtml(params.name)}</b>`,
    params.username ? `❖ Username: @${escapeReplyHtml(params.username.replace(/^@/, ''))}` : '',
    `❖ User ID: <code>${escapeReplyHtml(params.userId)}</code>`,
    `❖ Rank: <b>${escapeReplyHtml(params.rank)}</b>`,
    `❖ Level: <b>${escapeReplyHtml(String(params.level))}</b>`,
    `❖ XP: <code>${escapeReplyHtml(String(params.xp))}</code>`,
    params.messageCount !== undefined
      ? `❖ Messages: <b>${escapeReplyHtml(String(params.messageCount))}</b>`
      : '',
    params.joinedDate ? `❖ Joined: <code>${escapeReplyHtml(params.joinedDate)}</code>` : '',
    params.bio ? `❖ Bio: <i>${escapeReplyHtml(params.bio)}</i>` : '',
    ...extras.map((e) => normalizeBulletLine(e)),
    params.footerNote ? `❖ <i>${escapeReplyHtml(params.footerNote)}</i>` : '',
    `╰${DECORATIVE_SEPARATOR}╯`,
    KAWAII_FOOTER,
    '</blockquote>',
  ].filter((l) => l !== '');

  if (expand.length > 0) {
    lines.push(
      '<blockquote expandable>',
      '✦ <b>ACTIVITY &amp; RANKING HISTORY</b> ✦',
      ...expand.map((e) => normalizeBulletLine(e)),
      '</blockquote>'
    );
  }
  return enforceTelegramHtmlLimit(toSmallCapsHtml(lines.join('\n')));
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
    ? `❖ Command: <code>/${escapeReplyHtml(params.commandName)}</code>`
    : '';
  const cleanCat = params.category
    ? `❖ Category: <b>${escapeReplyHtml(params.category.toUpperCase())}</b>`
    : '';
  const cleanUser = params.userName
    ? `❖ Requested by: <b>${escapeReplyHtml(params.userName)}</b>`
    : '';
  const cleanStatus = escapeReplyHtml(params.status || 'SUCCESS');

  const lines = [
    '<blockquote>',
    `╭━━━〔 ${SMALL_CAPS_HEADER} 〕━━━╮`,
    `✦ <b>${cleanTitle}</b> ✦`,
    cleanCmd,
    cleanCat,
    params.resultContent,
    `❖ Status: <b>${cleanStatus}</b>`,
    cleanUser,
    `╰${DECORATIVE_SEPARATOR}╯`,
    KAWAII_FOOTER,
    '</blockquote>',
  ].filter(Boolean);

  return enforceTelegramHtmlLimit(toSmallCapsHtml(lines.join('\n')));
}

export function formatBotCard(params: {
  theme: ReplyThemeKey;
  title: string;
  statusBadge?: string;
  lines: Array<string | null | undefined | false>;
  footer?: string;
  allowMultiMessage?: boolean;
}): string {
  return formatKawaiiCard({
    theme: params.theme,
    title: params.title,
    statusBadge: params.statusBadge,
    lines: params.lines,
    footer: params.footer,
    allowMultiMessage: params.allowMultiMessage,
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
    `╭━━━〔 ${SMALL_CAPS_HEADER} 〕━━━╮`,
    `✦ <b>${escapeReplyHtml(meta.label)}</b> ✦`,
    `❖ Command: <code>/${escapeReplyHtml(params.commandName)}</code>`,
    `❖ User: <b>${escapeReplyHtml(params.userName)}</b>`,
    params.groupName ? `❖ Group: <b>${escapeReplyHtml(params.groupName)}</b>` : '',
    params.resultContent,
    `❖ Status: <b>${escapeReplyHtml(params.status || 'SUCCESS')}</b>`,
    `╰${DECORATIVE_SEPARATOR}╯`,
    KAWAII_FOOTER,
    '</blockquote>',
  ].filter(Boolean);

  return enforceTelegramHtmlLimit(toSmallCapsHtml(lines.join('\n')));
}

/**
 * Ensures any legacy HTML Telegram message wraps seamlessly in the KRISH GROUP
 * Small-Caps Blockquote Front Style without mutating or stripping its inner HTML markup.
 * Note: Does NOT truncate long messages so sendTelegramMessage can split cleanly.
 */
export function wrapLegacyReplyInKawaiiFrame(htmlText: string): string {
  const raw = String(htmlText || '').trim();
  if (!raw) return raw;
  // Already framed by KRISH / Kawaii box structure
  if (raw.includes('╭━━') || raw.includes('╭─〔')) {
    if (!raw.startsWith('<blockquote>')) {
      return toSmallCapsHtml(`<blockquote>\n${raw}\n</blockquote>`);
    }
    return toSmallCapsHtml(raw);
  }

  // Strip outer redundant single <blockquote>...</blockquote> so we don't nest blockquotes invalidly
  let inner = raw;
  if (inner.startsWith('<blockquote>') && inner.endsWith('</blockquote>')) {
    inner = inner.slice('<blockquote>'.length, inner.length - '</blockquote>'.length).trim();
  }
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

  const featureTitle = isDeniedLike
    ? toSmallCaps('ACCESS RESTRICTED')
    : isErrorLike
      ? toSmallCaps('COMMAND NOTICE')
      : isSuccessLike
        ? toSmallCaps('ACTION COMPLETED')
        : toSmallCaps('KRISH GROUP RANKING PRO');

  // Normalize leading bullets conservatively without breaking <pre> blocks
  let insidePre = false;
  const normalizedLines = inner.split('\n').map((line) => {
    if (/<pre\b/i.test(line)) insidePre = true;
    if (insidePre) {
      if (/<\/pre>/i.test(line)) insidePre = false;
      return line;
    }
    const t = line.trim();
    if (!t) return '';
    if (/^[•✧◦-]\s+/.test(t)) {
      return `❖ ${t.replace(/^[•✧◦-]\s+/, '')}`;
    }
    return line;
  });

  return toSmallCapsHtml(
    [
      '<blockquote>',
      `╭━━━〔 ${SMALL_CAPS_HEADER} 〕━━━╮`,
      `✦ <b>${featureTitle}</b> ✦`,
      ...normalizedLines,
      `╰${DECORATIVE_SEPARATOR}╯`,
      KAWAII_FOOTER,
      '</blockquote>',
    ].join('\n')
  );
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
  const safeTitle = escapeReplyHtml(toSmallCaps(title.trim() || 'KRISH GROUP RANKING PRO'));
  const lines = [
    `╭━━━〔 ୨୧ <b>${safeTitle}</b> ୨୧ 〕━━━╮`,
    subtitle ? `✿ <i>${escapeReplyHtml(toSmallCaps(subtitle))}</i> ✿` : '',
  ].filter(Boolean);
  return lines.join('\n');
}

/**
 * 2. AnimeFooter — Luxury Kawaii Anime closing ribbon
 */
export function AnimeFooter(note?: string): string {
  const lines = [
    note ? `♡ <i>${escapeReplyHtml(toSmallCaps(note))}</i>` : '',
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
  return `╭─〔 ✧ <b>${escapeReplyHtml(toSmallCaps(label))}</b> ✧ 〕`;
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
    `╭━━━〔 ${SMALL_CAPS_HEADER} 〕━━━╮`,
    `✦ <b>${escapeReplyHtml(params.title || 'NOTICE')}</b> ✦`,
    params.commandName ? `❖ Command: <code>/${escapeReplyHtml(params.commandName)}</code>` : '',
    `❖ ${escapeReplyHtml(sanitizeTelegramErrorReason(params.message))}`,
    params.hint ? `❖ Tip: <i>${escapeReplyHtml(params.hint)}</i>` : '',
    `╰${DECORATIVE_SEPARATOR}╯`,
    KAWAII_FOOTER,
    '</blockquote>',
  ].filter(Boolean);
  return enforceTelegramHtmlLimit(toSmallCapsHtml(lines.join('\n')));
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
    first?: { text?: string; callbackData: string };
    prev?: { text?: string; callbackData: string };
    pageInfo?: { text: string; callbackData: string };
    next?: { text?: string; callbackData: string };
    last?: { text?: string; callbackData: string };
    backCallback?: string;
    homeCallback?: string;
    refreshCallback?: string;
    closeCallback?: string;
  }
): { inline_keyboard: Array<Array<AnimeInlineButton>> } {
  const keyboard: Array<Array<AnimeInlineButton>> = rows.filter((r) => Array.isArray(r) && r.length > 0);

  if (nav?.first || nav?.prev || nav?.pageInfo || nav?.next || nav?.last) {
    const pager: AnimeInlineButton[] = [];
    if (nav.first) {
      pager.push({ text: nav.first.text || '⏮', callback_data: nav.first.callbackData });
    }
    if (nav.prev) {
      pager.push({ text: nav.prev.text || '♡ Prev', callback_data: nav.prev.callbackData });
    }
    if (nav.pageInfo) {
      pager.push({ text: nav.pageInfo.text, callback_data: nav.pageInfo.callbackData });
    }
    if (nav.next) {
      pager.push({ text: nav.next.text || 'Next ✧', callback_data: nav.next.callbackData });
    }
    if (nav.last) {
      pager.push({ text: nav.last.text || '⏭', callback_data: nav.last.callbackData });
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

  return applySmallCapsToReplyMarkup({ inline_keyboard: keyboard }) as {
    inline_keyboard: Array<Array<AnimeInlineButton>>;
  };
}

