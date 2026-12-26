/**
 * KRISH GROUP RANKING PRO — Real Auto-Reaction Engine (/autoreact, /react)
 *
 * Uses the real Telegram Bot API `setMessageReaction` method to automatically
 * react to group messages, media, or commands using admin-selected emojis,
 * with per-chat cooldown protection and PostgreSQL-persisted settings.
 */

import { eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { systemSettings } from '../db/schema.ts';
import { formatKawaiiCard } from './bot-reply-formatter.ts';
import { isAuthorizedTelegramAdmin } from './broadcast.ts';
import type {
  BroadcastCommandMessage,
  TelegramCallbackQuery,
} from './broadcast-commands.ts';
import { isBotOwner } from './group-removal-system.ts';
import {
  answerTelegramCallbackQuery,
  editTelegramMessageText,
  isTelegramChatAdministrator,
  sendTelegramMessage,
  setTelegramMessageReaction,
} from './telegram.ts';

export const AUTO_REACTION_COMMANDS = new Set<string>(['autoreact', 'react']);

export type AutoReactMode = 'all' | 'media' | 'commands';

export interface AutoReactionConfig {
  telegramChatId: string;
  enabled: boolean;
  mode: AutoReactMode;
  emojis: string[];
  cooldownSeconds: number;
  reactedCount: number;
  updatedById?: string;
  updatedAt: string;
}

// Telegram Bot API standard reaction emojis (normalized without U+FE0F selector for ❤)
export const ALLOWED_REACTION_EMOJIS: readonly string[] = [
  '❤',
  '🔥',
  '👍',
  '🎉',
  '💯',
  '⚡',
  '👏',
  '🥰',
  '🤩',
  '😁',
  '🙏',
  '🏆',
  '👌',
  '😎',
];

const QUICK_TOGGLE_EMOJIS: readonly string[] = ['❤', '🔥', '👍', '🎉', '💯', '⚡', '👏', '🥰'];
const EMOJI_ALIASES: Record<string, string> = {
  heart: '❤',
  love: '❤',
  fire: '🔥',
  lit: '🔥',
  like: '👍',
  thumbsup: '👍',
  party: '🎉',
  tada: '🎉',
  '100': '💯',
  bolt: '⚡',
  zap: '⚡',
  clap: '👏',
  gg: '🏆',
  trophy: '🏆',
  cool: '😎',
  ok: '👌',
};

const SETTINGS_PREFIX = 'auto_reaction_cfg:';
const CACHE_TTL_MS = 10_000;

const cfgCache = new Map<string, { cfg: AutoReactionConfig; expiresAt: number }>();
const lastReactAtMap = new Map<string, number>();

export function normalizeReactionEmoji(input: string): string | null {
  const cleaned = String(input || '').trim().replace(/\uFE0F/g, '');
  if (!cleaned) return null;
  if (ALLOWED_REACTION_EMOJIS.includes(cleaned)) return cleaned;
  const alias = EMOJI_ALIASES[cleaned.toLowerCase()];
  return alias ?? null;
}

async function isAutoReactAdmin(params: {
  chatId: string;
  userId?: number;
  username?: string;
  senderChatId?: number;
}): Promise<boolean> {
  if (!params.userId) return false;
  if (params.userId === 1087968824 && params.senderChatId && String(params.senderChatId) === params.chatId) {
    return true;
  }
  if (await isBotOwner(params.userId, params.username).catch(() => false)) return true;
  const plat = await isAuthorizedTelegramAdmin(String(params.userId), params.username).catch(() => ({
    authorized: false,
  }));
  if (plat.authorized) return true;
  const tg = await isTelegramChatAdministrator(params.chatId, params.userId).catch(() => ({
    isAdmin: false,
  }));
  return tg.isAdmin === true;
}

export function buildDefaultAutoReactionConfig(chatId: string): AutoReactionConfig {
  return {
    telegramChatId: chatId,
    enabled: false,
    mode: 'all',
    emojis: ['❤', '🔥', '👍', '🎉'],
    cooldownSeconds: 8,
    reactedCount: 0,
    updatedAt: new Date().toISOString(),
  };
}

function normalizeConfig(chatId: string, raw: unknown): AutoReactionConfig {
  const base = buildDefaultAutoReactionConfig(chatId);
  if (!raw || typeof raw !== 'object') return base;
  const r = raw as Partial<AutoReactionConfig>;
  const mode: AutoReactMode = r.mode === 'media' || r.mode === 'commands' ? r.mode : 'all';
  const validEmojis = Array.isArray(r.emojis)
    ? r.emojis
        .map((e) => (typeof e === 'string' ? normalizeReactionEmoji(e) : null))
        .filter((e): e is string => Boolean(e))
    : [];
  return {
    telegramChatId: chatId,
    enabled: Boolean(r.enabled),
    mode,
    emojis: validEmojis.length > 0 ? Array.from(new Set(validEmojis)).slice(0, 12) : base.emojis,
    cooldownSeconds:
      typeof r.cooldownSeconds === 'number' && Number.isFinite(r.cooldownSeconds)
        ? Math.max(0, Math.min(120, Math.round(r.cooldownSeconds)))
        : base.cooldownSeconds,
    reactedCount:
      typeof r.reactedCount === 'number' && Number.isFinite(r.reactedCount) && r.reactedCount >= 0
        ? Math.floor(r.reactedCount)
        : 0,
    updatedById: typeof r.updatedById === 'string' ? r.updatedById : undefined,
    updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : base.updatedAt,
  };
}

export async function getAutoReactionConfig(chatId: string): Promise<AutoReactionConfig> {
  const cleanId = String(chatId).trim();
  const cached = cfgCache.get(cleanId);
  if (cached && cached.expiresAt > Date.now()) return cached.cfg;
  try {
    const [row] = await db
      .select({ value: systemSettings.settingValue })
      .from(systemSettings)
      .where(eq(systemSettings.settingKey, `${SETTINGS_PREFIX}${cleanId}`))
      .limit(1);
    const cfg = normalizeConfig(cleanId, row?.value ?? null);
    cfgCache.set(cleanId, { cfg, expiresAt: Date.now() + CACHE_TTL_MS });
    return cfg;
  } catch {
    return buildDefaultAutoReactionConfig(cleanId);
  }
}

export async function saveAutoReactionConfig(
  chatId: string,
  patch: Partial<AutoReactionConfig>
): Promise<AutoReactionConfig> {
  const cleanId = String(chatId).trim();
  const current = await getAutoReactionConfig(cleanId);
  const next = normalizeConfig(cleanId, {
    ...current,
    ...patch,
    telegramChatId: cleanId,
    updatedAt: new Date().toISOString(),
  });
  const settingKey = `${SETTINGS_PREFIX}${cleanId}`;
  await db
    .insert(systemSettings)
    .values({ settingKey, settingValue: next, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: systemSettings.settingKey,
      set: { settingValue: next, updatedAt: new Date() },
    });
  cfgCache.set(cleanId, { cfg: next, expiresAt: Date.now() + CACHE_TTL_MS });
  return next;
}

export function shouldAutoReactToMessage(params: {
  cfg: AutoReactionConfig;
  hasMedia: boolean;
  isCommand: boolean;
  nowMs: number;
  lastReactedMs: number;
}): boolean {
  if (!params.cfg.enabled) return false;
  if (params.cfg.emojis.length === 0) return false;
  if (params.cfg.mode === 'media' && !params.hasMedia) return false;
  if (params.cfg.mode === 'commands' && !params.isCommand) return false;
  const cdMs = Math.max(0, params.cfg.cooldownSeconds) * 1000;
  if (cdMs > 0 && params.nowMs - params.lastReactedMs < cdMs) return false;
  return true;
}

export async function maybeAutoReactIncomingMessage(params: {
  chatId: string;
  messageId?: number;
  hasMedia: boolean;
  text?: string;
}): Promise<boolean> {
  if (!params.messageId || params.messageId <= 0) return false;
  const cfg = await getAutoReactionConfig(params.chatId);
  const nowMs = Date.now();
  const lastMs = lastReactAtMap.get(params.chatId) || 0;
  const trimmed = typeof params.text === 'string' ? params.text.trim() : '';
  const isCommand = trimmed.startsWith('/');

  if (
    !shouldAutoReactToMessage({
      cfg,
      hasMedia: params.hasMedia,
      isCommand,
      nowMs,
      lastReactedMs: lastMs,
    })
  ) {
    return false;
  }

  const chosen = cfg.emojis[Math.floor(Math.random() * cfg.emojis.length)];
  const primary = normalizeReactionEmoji(chosen) || '👍';

  // Try configured emoji, fallback to safe universally allowed 👍 if chat forbids a reaction
  let res = await setTelegramMessageReaction({
    chatId: params.chatId,
    messageId: params.messageId,
    emoji: primary,
  });

  if (!res.ok && primary !== '👍' && /REACTION_INVALID/i.test(res.error || '')) {
    res = await setTelegramMessageReaction({
      chatId: params.chatId,
      messageId: params.messageId,
      emoji: '👍',
    });
  }

  if (!res.ok) {
    console.warn(`[AutoReact] chat=${params.chatId} msg=${params.messageId} failed: ${res.error}`);
    return false;
  }

  lastReactAtMap.set(params.chatId, Date.now());
  await saveAutoReactionConfig(params.chatId, {
    reactedCount: (cfg.reactedCount || 0) + 1,
  }).catch(() => {});
  return true;
}

function buildPanel(cfg: AutoReactionConfig): {
  text: string;
  replyMarkup: Record<string, unknown>;
} {
  const modeLabel =
    cfg.mode === 'media' ? 'MEDIA ONLY' : cfg.mode === 'commands' ? 'COMMANDS ONLY' : 'ALL MESSAGES';
  const nextMode: AutoReactMode =
    cfg.mode === 'all' ? 'media' : cfg.mode === 'media' ? 'commands' : 'all';
  const nextCd =
    cfg.cooldownSeconds === 0
      ? 5
      : cfg.cooldownSeconds === 5
        ? 8
        : cfg.cooldownSeconds === 8
          ? 15
          : cfg.cooldownSeconds === 15
            ? 30
            : 0;

  const text = formatKawaiiCard({
    theme: 'settings',
    title: 'AUTO REACTION ENGINE',
    statusBadge: cfg.enabled ? 'ACTIVE' : 'OFF',
    lines: [
      'Real Telegram reactions via <code>setMessageReaction</code>.',
      `Status: <b>${cfg.enabled ? '🟢 ENABLED' : '🔴 DISABLED'}</b>`,
      `Mode: <b>${modeLabel}</b> · Cooldown: <b>${cfg.cooldownSeconds}s</b>`,
      `Active Emojis: ${cfg.emojis.join(' ')}`,
      `Total Reacted: <b>${cfg.reactedCount}</b>`,
      'Commands: <code>/autoreact on|off</code> · <code>/autoreact mode all|media|commands</code>',
      'Instant react: Reply to any message with <code>/react 🔥</code>',
    ],
  });

  const emojiRow1 = QUICK_TOGGLE_EMOJIS.slice(0, 4).map((em, idx) => ({
    text: `${cfg.emojis.includes(em) ? '✅' : '➕'} ${em}`,
    callback_data: `arx:em:${idx}`,
  }));
  const emojiRow2 = QUICK_TOGGLE_EMOJIS.slice(4, 8).map((em, idx) => ({
    text: `${cfg.emojis.includes(em) ? '✅' : '➕'} ${em}`,
    callback_data: `arx:em:${idx + 4}`,
  }));

  return {
    text,
    replyMarkup: {
      inline_keyboard: [
        [
          {
            text: cfg.enabled ? '🔴 Turn OFF' : '🟢 Turn ON',
            callback_data: `arx:toggle:${cfg.enabled ? 'off' : 'on'}`,
          },
          { text: `🎯 Mode: ${cfg.mode.toUpperCase()}`, callback_data: `arx:mode:${nextMode}` },
        ],
        emojiRow1,
        emojiRow2,
        [
          { text: `⏱️ Cooldown: ${cfg.cooldownSeconds}s`, callback_data: `arx:cd:${nextCd}` },
          { text: '🔄 Refresh', callback_data: 'arx:refresh' },
        ],
      ],
    },
  };
}

export async function handleAutoReactionCommand(params: {
  command: string;
  args: string[];
  message: BroadcastCommandMessage;
}): Promise<{ handled: boolean; failed: boolean; reason: string; command: string; replyMessageId?: number }> {
  const chatId = String(params.message.chat.id);
  const isGroup =
    params.message.chat.type === 'group' || params.message.chat.type === 'supergroup';
  const fromId = params.message.from?.id;
  const sub = (params.args[0] || '').trim();
  const subLow = sub.toLowerCase();
  const arg1 = (params.args[1] || '').trim().toLowerCase();

  // Instant reply reaction: `/react 🔥` or `/react` (defaults to random group emoji)
  if (params.command === 'react' && params.message.reply_to_message?.message_id) {
    const cfg = isGroup ? await getAutoReactionConfig(chatId) : buildDefaultAutoReactionConfig(chatId);
    const chosenEmoji = sub
      ? normalizeReactionEmoji(sub)
      : cfg.emojis[Math.floor(Math.random() * cfg.emojis.length)] || '🔥';

    if (!chosenEmoji) {
      const sent = await sendTelegramMessage({
        chatId,
        replyToMessageId: params.message.message_id,
        parseMode: 'HTML',
        text: formatKawaiiCard({
          theme: 'error',
          title: 'UNSUPPORTED REACTION EMOJI',
          statusBadge: 'USAGE',
          lines: [
            'Reply with one of the supported Telegram reaction emojis:',
            ALLOWED_REACTION_EMOJIS.join(' '),
            'Example: <code>/react 🔥</code>',
          ],
        }),
      });
      return {
        handled: sent.ok,
        failed: !sent.ok,
        reason: 'react_invalid_emoji',
        command: params.command,
        replyMessageId: sent.ok ? sent.messageId : undefined,
      };
    }

    const res = await setTelegramMessageReaction({
      chatId,
      messageId: params.message.reply_to_message.message_id,
      emoji: chosenEmoji,
    });
    if (res.ok) {
      return {
        handled: true,
        failed: false,
        reason: 'react_applied',
        command: params.command,
      };
    }
    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId: params.message.message_id,
      parseMode: 'HTML',
      text: formatKawaiiCard({
        theme: 'error',
        title: 'REACTION FAILED',
        statusBadge: 'NOTICE',
        lines: [
          res.error || 'Telegram refused this reaction in this chat.',
          'Check that reactions are enabled in group permissions.',
        ],
      }),
    });
    return {
      handled: sent.ok,
      failed: !sent.ok,
      reason: 'react_failed',
      command: params.command,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  if (params.command === 'react' && sub) {
    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId: params.message.message_id,
      parseMode: 'HTML',
      text: formatKawaiiCard({
        theme: 'settings',
        title: 'INSTANT REACTION',
        statusBadge: 'USAGE',
        lines: [
          'Reply directly to any message with <code>/react 🔥</code> to react to it.',
          `Supported emojis: ${ALLOWED_REACTION_EMOJIS.join(' ')}`,
        ],
      }),
    });
    return {
      handled: sent.ok,
      failed: !sent.ok,
      reason: 'react_reply_required',
      command: params.command,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  if (!isGroup) {
    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId: params.message.message_id,
      parseMode: 'HTML',
      text: formatKawaiiCard({
        theme: 'settings',
        title: 'AUTO REACTION ENGINE',
        statusBadge: 'GROUP ONLY',
        lines: [
          'Add @cchatfightbot to a group as Admin and run <code>/autoreact on</code>.',
          `Supported emojis: ${ALLOWED_REACTION_EMOJIS.join(' ')}`,
        ],
      }),
    });
    return {
      handled: sent.ok,
      failed: !sent.ok,
      reason: 'autoreact_group_only',
      command: params.command,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  const isStatus = !subLow || subLow === 'status' || subLow === 'panel' || subLow === 'help';
  if (!isStatus) {
    const allowed = await isAutoReactAdmin({
      chatId,
      userId: fromId,
      username: params.message.from?.username,
      senderChatId: params.message.sender_chat?.id,
    });
    if (!allowed) {
      const sent = await sendTelegramMessage({
        chatId,
        replyToMessageId: params.message.message_id,
        parseMode: 'HTML',
        text: formatKawaiiCard({
          theme: 'error',
          title: 'ADMIN ONLY',
          statusBadge: 'RESTRICTED',
          lines: ['Only Group Admins can configure /autoreact settings.'],
        }),
      });
      return {
        handled: sent.ok,
        failed: !sent.ok,
        reason: 'autoreact_admin_only',
        command: params.command,
        replyMessageId: sent.ok ? sent.messageId : undefined,
      };
    }
  }

  let cfg = await getAutoReactionConfig(chatId);
  if (subLow === 'on' || subLow === 'enable') {
    cfg = await saveAutoReactionConfig(chatId, {
      enabled: true,
      updatedById: fromId ? String(fromId) : undefined,
    });
  } else if (subLow === 'off' || subLow === 'disable') {
    cfg = await saveAutoReactionConfig(chatId, {
      enabled: false,
      updatedById: fromId ? String(fromId) : undefined,
    });
  } else if (subLow === 'mode') {
    const mode: AutoReactMode = arg1 === 'media' || arg1 === 'commands' ? arg1 : 'all';
    cfg = await saveAutoReactionConfig(chatId, {
      mode,
      updatedById: fromId ? String(fromId) : undefined,
    });
  } else if (subLow === 'cooldown' || subLow === 'cd') {
    const sec = Number(arg1);
    if (Number.isFinite(sec)) {
      cfg = await saveAutoReactionConfig(chatId, {
        cooldownSeconds: Math.max(0, Math.min(120, Math.round(sec))),
        updatedById: fromId ? String(fromId) : undefined,
      });
    }
  } else if (subLow === 'emoji' && params.args[1]) {
    const em = normalizeReactionEmoji(params.args[1]);
    if (em) {
      const exists = cfg.emojis.includes(em);
      const nextEmojis = exists
        ? cfg.emojis.length > 1
          ? cfg.emojis.filter((x) => x !== em)
          : cfg.emojis
        : [...cfg.emojis, em];
      cfg = await saveAutoReactionConfig(chatId, {
        emojis: nextEmojis,
        updatedById: fromId ? String(fromId) : undefined,
      });
    }
  }

  const panel = buildPanel(cfg);
  const sent = await sendTelegramMessage({
    chatId,
    replyToMessageId: params.message.message_id,
    parseMode: 'HTML',
    text: panel.text,
    replyMarkup: panel.replyMarkup,
  });

  return {
    handled: sent.ok,
    failed: !sent.ok,
    reason: `autoreact_${subLow || 'panel'}`,
    command: params.command,
    replyMessageId: sent.ok ? sent.messageId : undefined,
  };
}

export async function handleAutoReactionCallback(
  callback: TelegramCallbackQuery
): Promise<{ handled: boolean; failed?: boolean; reason: string }> {
  const data = String(callback.data || '');
  const chatId = callback.message?.chat?.id ? String(callback.message.chat.id) : '';
  const messageId = callback.message?.message_id;
  const userId = callback.from?.id;

  if (!chatId || !userId) {
    await answerTelegramCallbackQuery(callback.id, 'Chat unavailable.', true);
    return { handled: false, failed: true, reason: 'arx_cb_unavailable' };
  }

  const allowed = await isAutoReactAdmin({
    chatId,
    userId,
    username: callback.from?.username,
  });
  if (!allowed) {
    await answerTelegramCallbackQuery(callback.id, 'Only Group Admins can change auto-reactions.', true);
    return { handled: true, failed: false, reason: 'arx_cb_admin_only' };
  }

  let cfg = await getAutoReactionConfig(chatId);
  let toast = 'Updated';

  if (data === 'arx:toggle:on') {
    cfg = await saveAutoReactionConfig(chatId, { enabled: true, updatedById: String(userId) });
    toast = 'Auto-Reactions enabled';
  } else if (data === 'arx:toggle:off') {
    cfg = await saveAutoReactionConfig(chatId, { enabled: false, updatedById: String(userId) });
    toast = 'Auto-Reactions disabled';
  } else if (data.startsWith('arx:mode:')) {
    const m = data.slice('arx:mode:'.length);
    const mode: AutoReactMode = m === 'media' || m === 'commands' ? m : 'all';
    cfg = await saveAutoReactionConfig(chatId, { mode, updatedById: String(userId) });
    toast = `Mode: ${mode.toUpperCase()}`;
  } else if (data.startsWith('arx:cd:')) {
    const sec = Number(data.slice('arx:cd:'.length));
    if (Number.isFinite(sec)) {
      cfg = await saveAutoReactionConfig(chatId, {
        cooldownSeconds: Math.max(0, Math.min(120, Math.round(sec))),
        updatedById: String(userId),
      });
      toast = `Cooldown: ${cfg.cooldownSeconds}s`;
    }
  } else if (data.startsWith('arx:em:')) {
    const idx = Number(data.slice('arx:em:'.length));
    const em = QUICK_TOGGLE_EMOJIS[idx];
    if (em) {
      const exists = cfg.emojis.includes(em);
      if (exists && cfg.emojis.length <= 1) {
        toast = 'Keep at least 1 reaction emoji';
      } else {
        const nextEmojis = exists ? cfg.emojis.filter((x) => x !== em) : [...cfg.emojis, em];
        cfg = await saveAutoReactionConfig(chatId, {
          emojis: nextEmojis,
          updatedById: String(userId),
        });
        toast = `${em} ${exists ? 'removed' : 'added'}`;
      }
    }
  } else {
    toast = 'Refreshed';
  }

  await answerTelegramCallbackQuery(callback.id, toast, false);

  if (messageId) {
    const panel = buildPanel(cfg);
    await editTelegramMessageText({
      chatId,
      messageId,
      text: panel.text,
      parseMode: 'HTML',
      replyMarkup: panel.replyMarkup,
    }).catch(() => {});
  }
  return { handled: true, failed: false, reason: `arx_cb:${data}` };
}
