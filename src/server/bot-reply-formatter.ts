/**
 * KRISH GROUP RANKING PRO — Global Premium Stylish Text & Typography Engine
 * Uses mathematical bold, sans-serif bold, italic, and royal Unicode decorations (♛ ✦ ✧ ❖ ◆ ◈ 👑 💎)
 * across all Telegram bot responses.
 */

export type ReplyThemeKey =
  | 'start'
  | 'help'
  | 'ranking'
  | 'music'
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
  | 'picwork'
  | 'error';

const THEME_HEADERS: Record<ReplyThemeKey, { emoji: string; label: string }> = {
  start: { emoji: '👑', label: '𝙆𝑹𝑰𝑺𝑯 𝑮𝑹𝑶𝑼𝑷 𝑹𝑨𝑵𝑲𝑰𝑵𝑮 𝑷𝑹𝑶' },
  help: { emoji: '🧭', label: '𝑪𝑶𝑴𝑴𝑨𝑵𝑫 𝑵𝑨𝑽𝑰𝑮𝑨𝑻𝑰𝑶𝑵 𝑿' },
  ranking: { emoji: '🏆', label: '𝑹𝑨𝑵𝑲𝑰𝑵𝑮 & 𝑳𝑬𝑨𝑫𝑬𝑹𝑩𝑶𝑨𝑹𝑫' },
  music: { emoji: '🎵', label: '𝑴𝑼𝑺𝑰𝑪 & 𝑽𝑶𝑰𝑪𝑬 𝑺𝑻𝑼𝑫𝑰𝑶' },
  video: { emoji: '🎬', label: '𝑽𝑰𝑫𝑬𝑶 𝑺𝑻𝑹𝑬𝑨𝑴𝑰𝑵𝑮 𝑪𝑬𝑵𝑻𝑬𝑹' },
  sticker: { emoji: '🎨', label: '𝑺𝑻𝑰𝑪𝑲𝑬𝑹 𝑲𝑨𝑵𝑮 𝑺𝑻𝑼𝑫𝑰𝑶' },
  group: { emoji: '🛡️', label: '𝑮𝑹𝑶𝑼𝑷 𝑴𝑨𝑵𝑨𝑮𝑬𝑴𝑬𝑵𝑻' },
  moderation: { emoji: '🛡️', label: '𝑮𝑹𝑶𝑼𝑷 𝑺𝑯𝑰𝑬𝑳𝑫 & 𝑴𝑶𝑫' },
  admin: { emoji: '⚡', label: '𝑨𝑫𝑴𝑰𝑵𝑰𝑺𝑻𝑹𝑨𝑻𝑰𝑶𝑵 𝑺𝑼𝑰𝑻𝑬' },
  owner: { emoji: '💎', label: '𝑶𝑾𝑵𝑬𝑹 𝑪𝑶𝑵𝑻𝑹𝑶𝑳 𝑫𝑬𝑪𝑲' },
  broadcast: { emoji: '📡', label: '𝑩𝑹𝑶𝑨𝑫𝑪𝑨𝑺𝑻 𝑬𝑵𝑮𝑰𝑵𝑬' },
  stars: { emoji: '⭐', label: '𝑻𝑬𝑳𝑬𝑮𝑹𝑨𝑴 𝑺𝑻𝑨𝑹𝑺' },
  ai: { emoji: '🤖', label: '𝑮𝑬𝑴𝑰𝑵𝑰 𝑨𝑰 𝑨𝑺𝑺𝑰𝑺𝑻𝑨𝑵𝑻' },
  utility: { emoji: '⚙️', label: '𝑺𝒀𝑺𝑻𝑬𝑴 & 𝑼𝑻𝑰𝑳𝑰𝑻𝑰𝑬𝑺' },
  settings: { emoji: '🔧', label: '𝑺𝑬𝑻𝑻𝑰𝑵𝑮𝑺 & 𝑪𝑳𝑬𝑨𝑵𝑼𝑷' },
  games: { emoji: '🎮', label: '𝑴𝑼𝑳𝑻𝑰𝑷𝑳𝑨𝒀𝑬𝑹 𝑨𝑹𝑬𝑵𝑨' },
  security: { emoji: '🔐', label: '𝑺𝑬𝑪𝑼𝑹𝑰𝑻𝒀 & 𝑷𝑹𝑶𝑻𝑬𝑪𝑻𝑰𝑶𝑵' },
  tag: { emoji: '🏷️', label: '𝑴𝑬𝑵𝑻𝑰𝑶𝑵 & 𝑻𝑨𝑮 𝑪𝑬𝑵𝑻𝑬𝑹' },
  statistics: { emoji: '📊', label: '𝑨𝑵𝑨𝑳𝒀𝑻𝑰𝑪𝑺 & 𝑺𝑻𝑨𝑻𝑺' },
  picwork: { emoji: '🖼️', label: '𝑷𝑰𝑪 𝑾𝑶𝑹𝑲 𝑩𝑶𝑻 𝑺𝑻𝑼𝑫𝑰𝑶' },
  error: { emoji: '⚠️', label: '𝑨𝑪𝑻𝑰𝑶𝑵 𝑹𝑬𝑸𝑼𝑰𝑹𝑬𝑫' },
};

export const DECORATIVE_SEPARATOR = '━━━━━━━━━━━━━━━━━━━━';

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

export function premiumMessageFormatter(params: {
  title?: string;
  commandName?: string;
  category?: string;
  resultContent: string;
  status?: string;
  userName?: string;
}): string {
  const cleanTitle = escapeReplyHtml(params.title || 'KRISH GROUP RANKING PRO');
  const cleanCmd = params.commandName ? `❖ ᴄᴏᴍᴍᴀɴᴅ: <code>/${escapeReplyHtml(params.commandName)}</code>` : '';
  const cleanCat = params.category ? `❖ ᴄᴀᴛᴇɢ𝑶𝑹𝒀: <b>${escapeReplyHtml(params.category.toUpperCase())}</b>` : '';
  const cleanUser = params.userName ? `👤 REQUESTED BY: <b>${escapeReplyHtml(params.userName)}</b>` : '👤 REQUESTED BY: <b>Administrator</b>';
  const cleanStatus = escapeReplyHtml(params.status || 'SUCCESS');

  const lines = [
    '<blockquote>',
    '╭━━━━━━━━━━━━━━━━━━━━╮',
    `🏆 <b>${cleanTitle}</b>`,
    '╰━━━━━━━━━━━━━━━━━━━━╯',
    cleanCmd,
    cleanCat,
    '',
    '❖ ʀᴇsᴜʟᴛ:',
    params.resultContent,
    '',
    `❖ sᴛᴀᴛᴜs: <b>${cleanStatus}</b>`,
    '━━━━━━━━━━━━━━━━━━━━',
    cleanUser,
    '⚡ <b>POWERED BY KRISH</b>',
    '</blockquote>',
  ].filter(Boolean);

  return lines.join('\n');
}

export function buildUnicodeProgressBar(percent: number, width = 12): string {
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  const filled = Math.round((clamped / 100) * width);
  return `${'▰'.repeat(filled)}${'▱'.repeat(Math.max(0, width - filled))} ${clamped}%`;
}

export function formatBotCard(params: {
  theme: ReplyThemeKey;
  title: string;
  statusBadge?: string;
  lines: Array<string | null | undefined | false>;
  footer?: string;
}): string {
  const meta = THEME_HEADERS[params.theme] || THEME_HEADERS.start;
  const bodyLines = params.lines.filter((l): l is string => typeof l === 'string' && l.length > 0);
  const sections: string[] = [
    '╭━━━━━━━━━━━━━━━━━━━━╮',
    `♛ <b>${escapeReplyHtml(meta.label)}</b> ✿`,
    '╰━━━━━━━━━━━━━━━━━━━━╯',
    `✦ <b>${toMathematicalBold(params.title)}</b>${params.statusBadge ? `  [<code>${escapeReplyHtml(params.statusBadge)}</code>]` : ''}`,
    `<code>${DECORATIVE_SEPARATOR}</code>`,
    ...bodyLines.map((l) => (l.startsWith('•') || l.startsWith('💬') || l.startsWith('📊') || l.startsWith('╭') || l.startsWith('╰') || l.startsWith('🏆') ? l : `➥ ${l}`)),
  ];
  if (params.footer) {
    sections.push(`<code>${DECORATIVE_SEPARATOR}</code>`);
    sections.push(`<i>✦ ${escapeReplyHtml(params.footer)}</i>`);
  }
  sections.push(DECORATIVE_SEPARATOR, '👑 <b>ROYAL GOLD &amp; NEON PURPLE ENGINE</b> 💎');
  return ['<blockquote>', ...sections, '</blockquote>'].join('\n');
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
    '╭━━━━━━━━━━━━━━━━━━━━╮',
    `♛ <b>𝙆𝑹𝑰𝑺𝑯 𝑮𝑹𝑶𝑼𝑷 𝑹𝑨𝑵𝑲𝑰𝑵𝑮 𝑷𝑹𝑶</b> ✿`,
    '╰━━━━━━━━━━━━━━━━━━━━╯',
    '',
    `❖ ᴄᴏᴍᴍᴀɴᴅ: <code>/${escapeReplyHtml(params.commandName)}</code>`,
    `✦ ᴜsᴇʀ: <b>${escapeReplyHtml(params.userName)}</b>`,
    params.groupName ? `✦ ɢʀᴏᴜ🇵: <b>${escapeReplyHtml(params.groupName)}</b>` : '',
    '',
    '❖ ʀᴇsᴜʟᴛ:',
    params.resultContent,
    '',
    DECORATIVE_SEPARATOR,
    `◈ STATUS: <b>${escapeReplyHtml(params.status || 'SUCCESS')}</b> ◈`,
    '👑 <b>ROYAL GOLD &amp; NEON PURPLE ENGINE</b> 💎',
  ].filter(Boolean);

  return ['<blockquote>', ...lines, '</blockquote>'].join('\n');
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
