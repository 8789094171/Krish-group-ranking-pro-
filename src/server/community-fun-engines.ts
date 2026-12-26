/**
 * KRISH GROUP RANKING PRO — Community Engagement Engines
 *
 * 1. Starboard Hall of Fame (/star, /starboard) — Reply /star to nominate memorable group messages
 * 2. Group Counting Streak (/counting)          — Sequential 1..2..3 chain game with PostgreSQL high scores
 * 3. Head-to-Head Versus Poll (/vs, /versus)     — Real-time dual battle polls with vote progress bars
 *
 * Persisted cleanly in provisioned PostgreSQL system_settings table with zero fake/demo data.
 */

import crypto from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { systemSettings } from '../db/schema.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import { formatKawaiiCard } from './bot-reply-formatter.ts';
import { isAuthorizedTelegramAdmin } from './broadcast.ts';
import type {
  BroadcastCommandMessage,
  TelegramCallbackQuery,
} from './broadcast-commands.ts';
import { isBotOwner } from './group-removal-system.ts';
import {
  answerTelegramCallbackQuery,
  deleteTelegramMessage,
  editTelegramMessageText,
  isTelegramChatAdministrator,
  sendTelegramMessage,
  setTelegramMessageReaction,
} from './telegram.ts';

export const COMMUNITY_FUN_COMMANDS = new Set<string>([
  'star',
  'starboard',
  'counting',
  'vs',
  'versus',
]);

async function isGroupOrPlatformAdmin(params: {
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

function getMessageChatLink(chatId: string, username: string | undefined, messageId: number): string | null {
  if (username) {
    return `https://t.me/${username}/${messageId}`;
  }
  if (chatId.startsWith('-100')) {
    return `https://t.me/c/${chatId.slice(4)}/${messageId}`;
  }
  return null;
}

// ============================================================
// 1. STARBOARD HALL OF FAME (/star, /starboard)
// ============================================================

interface StarboardEntry {
  messageId: number;
  authorId: string;
  authorName: string;
  authorUsername?: string | null;
  snippet: string;
  voterIds: string[];
  starredAt: string;
}

interface StarboardGroupState {
  enabled: boolean;
  entries: StarboardEntry[];
  updatedAt: string;
}

const STARBOARD_PREFIX = 'starboard_group:';
const STARBOARD_MAX_ENTRIES = 30;

async function getStarboardState(chatId: string): Promise<StarboardGroupState> {
  try {
    const [row] = await db
      .select({ value: systemSettings.settingValue })
      .from(systemSettings)
      .where(eq(systemSettings.settingKey, `${STARBOARD_PREFIX}${chatId}`))
      .limit(1);
    const v = row?.value as Partial<StarboardGroupState> | undefined;
    return {
      enabled: v?.enabled !== false,
      entries: Array.isArray(v?.entries) ? v.entries : [],
      updatedAt: typeof v?.updatedAt === 'string' ? v.updatedAt : new Date().toISOString(),
    };
  } catch {
    return { enabled: true, entries: [], updatedAt: new Date().toISOString() };
  }
}

async function saveStarboardState(chatId: string, state: StarboardGroupState): Promise<void> {
  state.updatedAt = new Date().toISOString();
  state.entries.sort((a, b) => b.voterIds.length - a.voterIds.length || b.messageId - a.messageId);
  state.entries = state.entries.slice(0, STARBOARD_MAX_ENTRIES);
  await db
    .insert(systemSettings)
    .values({
      settingKey: `${STARBOARD_PREFIX}${chatId}`,
      settingValue: state,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: systemSettings.settingKey,
      set: { settingValue: state, updatedAt: new Date() },
    });
}

function buildStarboardHallView(
  state: StarboardGroupState,
  chatId: string,
  chatUsername?: string
): { text: string; replyMarkup: Record<string, unknown> } {
  const top = state.entries.slice(0, 8);
  const lines: string[] = [
    `Status: <b>${state.enabled ? '🟢 ENABLED' : '🔴 DISABLED'}</b> · Saved Highlights: <b>${state.entries.length}</b>`,
  ];

  if (top.length === 0) {
    lines.push('No starred messages yet in this group.');
    lines.push('Reply to any great message with <code>/star</code> to add it here!');
  } else {
    top.forEach((item, idx) => {
      const link = getMessageChatLink(chatId, chatUsername, item.messageId);
      const author = item.authorUsername
        ? `${escapeHtml(item.authorName)} (@${escapeHtml(item.authorUsername)})`
        : escapeHtml(item.authorName);
      const jump = link ? ` · <a href="${link}">Jump</a>` : '';
      lines.push(
        `${idx + 1}. ⭐ <b>${item.voterIds.length}</b> — <b>${author}</b>${jump}\n    <i>“${escapeHtml(item.snippet.slice(0, 95))}”</i>`
      );
    });
  }

  return {
    text: formatKawaiiCard({
      theme: 'group',
      title: 'STARBOARD — HALL OF FAME',
      statusBadge: state.enabled ? 'LIVE' : 'OFF',
      lines,
      footer: 'Reply /star to any message · /starboard on|off|reset',
    }),
    replyMarkup: {
      inline_keyboard: [
        [
          { text: '🔄 Refresh Board', callback_data: 'stb:top' },
          {
            text: state.enabled ? '🔴 Turn Off' : '🟢 Turn On',
            callback_data: `stb:toggle:${state.enabled ? 'off' : 'on'}`,
          },
        ],
      ],
    },
  };
}

// ============================================================
// 2. GROUP COUNTING STREAK GAME (/counting)
// ============================================================

interface CountingGroupState {
  enabled: boolean;
  soloAllowed: boolean;
  currentCount: number;
  highScore: number;
  lastUserId: string | null;
  lastUserName: string | null;
  totalValidCounts: number;
  userCounts: Record<string, { name: string; count: number }>;
  updatedAt: string;
}

const COUNTING_PREFIX = 'counting_group:';
const countingCache = new Map<string, { state: CountingGroupState; expiresAt: number }>();
const COUNTING_CACHE_TTL_MS = 10_000;
const COUNT_MILESTONES = new Set([10, 25, 50, 100, 250, 500, 1000, 2500, 5000]);

async function getCountingState(chatId: string): Promise<CountingGroupState> {
  const cached = countingCache.get(chatId);
  if (cached && cached.expiresAt > Date.now()) return cached.state;
  try {
    const [row] = await db
      .select({ value: systemSettings.settingValue })
      .from(systemSettings)
      .where(eq(systemSettings.settingKey, `${COUNTING_PREFIX}${chatId}`))
      .limit(1);
    const v = row?.value as Partial<CountingGroupState> | undefined;
    const state: CountingGroupState = {
      enabled: Boolean(v?.enabled),
      soloAllowed: Boolean(v?.soloAllowed),
      currentCount: Math.max(0, Number(v?.currentCount || 0)),
      highScore: Math.max(0, Number(v?.highScore || 0)),
      lastUserId: typeof v?.lastUserId === 'string' ? v.lastUserId : null,
      lastUserName: typeof v?.lastUserName === 'string' ? v.lastUserName : null,
      totalValidCounts: Math.max(0, Number(v?.totalValidCounts || 0)),
      userCounts: v?.userCounts && typeof v.userCounts === 'object' ? v.userCounts : {},
      updatedAt: typeof v?.updatedAt === 'string' ? v.updatedAt : new Date().toISOString(),
    };
    countingCache.set(chatId, { state, expiresAt: Date.now() + COUNTING_CACHE_TTL_MS });
    return state;
  } catch {
    return {
      enabled: false,
      soloAllowed: false,
      currentCount: 0,
      highScore: 0,
      lastUserId: null,
      lastUserName: null,
      totalValidCounts: 0,
      userCounts: {},
      updatedAt: new Date().toISOString(),
    };
  }
}

async function saveCountingState(chatId: string, state: CountingGroupState): Promise<void> {
  state.updatedAt = new Date().toISOString();
  // Trim userCounts to top 100 counters so JSON remains compact
  const entries = Object.entries(state.userCounts)
    .sort((a, b) => b[1].count - a[1].count)
    .slice(0, 100);
  state.userCounts = Object.fromEntries(entries);
  countingCache.set(chatId, { state, expiresAt: Date.now() + COUNTING_CACHE_TTL_MS });

  await db
    .insert(systemSettings)
    .values({
      settingKey: `${COUNTING_PREFIX}${chatId}`,
      settingValue: state,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: systemSettings.settingKey,
      set: { settingValue: state, updatedAt: new Date() },
    });
}

function buildCountingCard(state: CountingGroupState): {
  text: string;
  replyMarkup: Record<string, unknown>;
} {
  const leaders = Object.values(state.userCounts)
    .sort((a, b) => b.count - a.count)
    .slice(0, 5);

  const lines: string[] = [
    `Counting Game: <b>${state.enabled ? '🟢 ACTIVE' : '🔴 DISABLED'}</b>`,
    `Next Number: <b>#${state.currentCount + 1}</b> · Current Streak: <b>${state.currentCount}</b>`,
    `Group High Score: <b>🏆 ${state.highScore}</b> · Total Valid: <b>${state.totalValidCounts}</b>`,
    `Same-User Repeat Guard: <b>${state.soloAllowed ? 'OFF (Solo Allowed)' : 'ON (Alternating Turns)'}</b>`,
  ];

  if (leaders.length > 0) {
    lines.push('<b>Top Counters:</b>');
    leaders.forEach((u, i) => {
      lines.push(`${i + 1}. <b>${escapeHtml(u.name)}</b> — ${u.count} counts`);
    });
  }

  return {
    text: formatKawaiiCard({
      theme: 'games',
      title: 'GROUP COUNTING STREAK',
      statusBadge: state.enabled ? 'ACTIVE' : 'OFF',
      lines,
      footer: 'Commands: /counting on|off|reset|solo on|off',
    }),
    replyMarkup: {
      inline_keyboard: [
        [
          {
            text: state.enabled ? '🔴 Turn Off' : '🟢 Turn On',
            callback_data: `cnt:toggle:${state.enabled ? 'off' : 'on'}`,
          },
          {
            text: state.soloAllowed ? '👥 Alternating Turns' : '🙋 Allow Solo',
            callback_data: `cnt:solo:${state.soloAllowed ? 'off' : 'on'}`,
          },
        ],
        [
          { text: '🔄 Refresh', callback_data: 'cnt:top' },
          { text: '♻️ Reset Streak', callback_data: 'cnt:reset' },
        ],
      ],
    },
  };
}

export async function maybeProcessGroupCountingMessage(params: {
  chatId: string;
  messageId: number;
  userId?: number;
  firstName?: string;
  username?: string;
  isBot?: boolean;
  text: string;
}): Promise<{ matched: boolean; action?: string }> {
  if (!params.userId || params.isBot) return { matched: false };
  const trimmed = params.text.trim();
  if (!/^\d{1,6}$/.test(trimmed)) return { matched: false };

  const state = await getCountingState(params.chatId);
  if (!state.enabled) return { matched: false };

  const num = Number(trimmed);
  if (!Number.isSafeInteger(num) || num <= 0) return { matched: false };

  const uid = String(params.userId);
  const displayName = (params.firstName || params.username || `User ${uid}`).slice(0, 64);
  const expected = state.currentCount + 1;

  if (num === expected) {
    if (!state.soloAllowed && state.lastUserId === uid) {
      const warn = await sendTelegramMessage({
        chatId: params.chatId,
        replyToMessageId: params.messageId,
        parseMode: 'HTML',
        text: formatKawaiiCard({
          theme: 'games',
          title: 'TURN GUARD',
          statusBadge: 'WAIT',
          lines: [
            `<b>${escapeHtml(displayName)}</b>, another member must count <b>${expected}</b> before you count again!`,
          ],
        }),
      }).catch(() => null);
      if (warn?.ok && warn.messageId) {
        setTimeout(() => {
          void deleteTelegramMessage({ chatId: params.chatId, messageId: warn.messageId }).catch(() => {});
        }, 7_000).unref?.();
      }
      return { matched: true, action: 'turn_guard' };
    }

    state.currentCount = num;
    if (num > state.highScore) state.highScore = num;
    state.lastUserId = uid;
    state.lastUserName = displayName;
    state.totalValidCounts += 1;
    const prevUser = state.userCounts[uid];
    state.userCounts[uid] = {
      name: displayName,
      count: (prevUser?.count || 0) + 1,
    };
    await saveCountingState(params.chatId, state);

    const isMilestone = COUNT_MILESTONES.has(num);
    void setTelegramMessageReaction({
      chatId: params.chatId,
      messageId: params.messageId,
      emoji: isMilestone ? '🎉' : '👍',
      isBig: isMilestone,
    }).catch(() => {});

    if (isMilestone) {
      await sendTelegramMessage({
        chatId: params.chatId,
        replyToMessageId: params.messageId,
        parseMode: 'HTML',
        text: formatKawaiiCard({
          theme: 'games',
          title: `MILESTONE ${num} REACHED`,
          statusBadge: 'STREAK',
          lines: [
            `🔥 Group reached <b>#${num}</b> thanks to <b>${escapeHtml(displayName)}</b>!`,
            `Record High Score: <b>🏆 ${state.highScore}</b> · Next number: <b>${num + 1}</b>`,
          ],
        }),
      }).catch(() => {});
    }
    return { matched: true, action: 'counted' };
  }

  // Wrong number resets active streak (>0) or gives gentle hint on 0
  if (state.currentCount > 0) {
    const oldStreak = state.currentCount;
    state.currentCount = 0;
    state.lastUserId = null;
    state.lastUserName = null;
    await saveCountingState(params.chatId, state);

    void setTelegramMessageReaction({
      chatId: params.chatId,
      messageId: params.messageId,
      emoji: '💔',
    }).catch(() => {});

    await sendTelegramMessage({
      chatId: params.chatId,
      replyToMessageId: params.messageId,
      parseMode: 'HTML',
      text: formatKawaiiCard({
        theme: 'error',
        title: 'COUNTING STREAK BROKEN',
        statusBadge: 'RESET',
        lines: [
          `<b>${escapeHtml(displayName)}</b> typed <b>${num}</b> instead of <b>${expected}</b>!`,
          `Streak Ended At: <b>${oldStreak}</b> · Record: <b>🏆 ${state.highScore}</b>`,
          'Start again from <b>1</b>!',
        ],
      }),
    }).catch(() => {});
    return { matched: true, action: 'streak_broken' };
  }

  return { matched: false };
}

// ============================================================
// 3. HEAD-TO-HEAD VERSUS BATTLE POLL (/vs, /versus)
// ============================================================

interface VersusPollState {
  id: string;
  chatId: string;
  creatorId: string;
  creatorName: string;
  optionA: string;
  optionB: string;
  votesA: string[];
  votesB: string[];
  closed: boolean;
  createdAt: string;
}

const VERSUS_PREFIX = 'versus_poll:';

function parseVersusInput(raw: string): { optionA: string; optionB: string } | null {
  const clean = raw.trim();
  if (!clean) return null;
  let parts: string[] = [];
  if (clean.includes('|')) {
    parts = clean.split('|');
  } else if (/\s+vs\.?\s+/i.test(clean)) {
    parts = clean.split(/\s+vs\.?\s+/i);
  } else if (clean.includes('/')) {
    parts = clean.split('/');
  }
  if (parts.length < 2) return null;
  const a = parts[0].trim().slice(0, 60);
  const b = parts.slice(1).join(' ').trim().slice(0, 60);
  if (!a || !b) return null;
  return { optionA: a, optionB: b };
}

function renderProgressBar(ratio: number, width = 10): string {
  const filled = Math.max(0, Math.min(width, Math.round(ratio * width)));
  return `${'█'.repeat(filled)}${'░'.repeat(width - filled)}`;
}

function buildVersusCard(poll: VersusPollState): {
  text: string;
  replyMarkup: Record<string, unknown>;
} {
  const countA = poll.votesA.length;
  const countB = poll.votesB.length;
  const total = countA + countB;
  const pctA = total > 0 ? Math.round((countA / total) * 100) : 50;
  const pctB = total > 0 ? 100 - pctA : 50;
  const barA = renderProgressBar(total > 0 ? countA / total : 0.5);
  const barB = renderProgressBar(total > 0 ? countB / total : 0.5);

  const lines: string[] = [
    `⚔️ <b>${escapeHtml(poll.optionA)}</b>`,
    `<code>${barA}</code> <b>${total > 0 ? pctA : 0}%</b> (${countA} votes)`,
    `🛡️ <b>${escapeHtml(poll.optionB)}</b>`,
    `<code>${barB}</code> <b>${total > 0 ? pctB : 0}%</b> (${countB} votes)`,
    `Total Votes: <b>${total}</b> · Host: <b>${escapeHtml(poll.creatorName)}</b>`,
  ];

  const rows: Array<Array<{ text: string; callback_data: string }>> = [];
  if (!poll.closed) {
    rows.push([
      { text: `⚔️ ${poll.optionA.slice(0, 18)} (${countA})`, callback_data: `vsb:${poll.id}:A` },
      { text: `🛡️ ${poll.optionB.slice(0, 18)} (${countB})`, callback_data: `vsb:${poll.id}:B` },
    ]);
    rows.push([{ text: '🔒 End Battle', callback_data: `vsb:${poll.id}:close` }]);
  } else {
    const winner =
      countA > countB
        ? `Winner: ⚔️ ${poll.optionA}`
        : countB > countA
          ? `Winner: 🛡️ ${poll.optionB}`
          : 'Result: 🤝 Draw!';
    lines.push(`<b>${escapeHtml(winner)}</b>`);
  }

  return {
    text: formatKawaiiCard({
      theme: 'games',
      title: 'VERSUS BATTLE POLL',
      statusBadge: poll.closed ? 'CLOSED' : 'LIVE',
      lines,
      footer: 'Tap either side to vote or switch your vote!',
    }),
    replyMarkup: { inline_keyboard: rows },
  };
}

async function getVersusPoll(pollId: string): Promise<VersusPollState | null> {
  try {
    const [row] = await db
      .select({ value: systemSettings.settingValue })
      .from(systemSettings)
      .where(eq(systemSettings.settingKey, `${VERSUS_PREFIX}${pollId}`))
      .limit(1);
    const v = row?.value as Partial<VersusPollState> | undefined;
    if (!v || !v.id || !v.optionA || !v.optionB) return null;
    return {
      id: v.id,
      chatId: String(v.chatId || ''),
      creatorId: String(v.creatorId || ''),
      creatorName: String(v.creatorName || 'Host'),
      optionA: v.optionA,
      optionB: v.optionB,
      votesA: Array.isArray(v.votesA) ? v.votesA : [],
      votesB: Array.isArray(v.votesB) ? v.votesB : [],
      closed: Boolean(v.closed),
      createdAt: typeof v.createdAt === 'string' ? v.createdAt : new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

async function saveVersusPoll(poll: VersusPollState): Promise<void> {
  await db
    .insert(systemSettings)
    .values({
      settingKey: `${VERSUS_PREFIX}${poll.id}`,
      settingValue: poll,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: systemSettings.settingKey,
      set: { settingValue: poll, updatedAt: new Date() },
    });
}

// ============================================================
// PUBLIC COMMAND & CALLBACK HANDLERS
// ============================================================

export async function handleCommunityFunCommand(params: {
  command: string;
  args: string[];
  rawArgsText: string;
  message: BroadcastCommandMessage;
}): Promise<{ handled: boolean; failed: boolean; reason: string; command: string; replyMessageId?: number }> {
  const chatId = String(params.message.chat.id);
  const replyToId = params.message.message_id;
  const from = params.message.from;
  const fromId = from?.id;
  const fromUid = fromId ? String(fromId) : '';
  const fromName = from?.first_name || from?.username || 'Member';
  const isGroup =
    params.message.chat.type === 'group' || params.message.chat.type === 'supergroup';
  const sub = (params.args[0] || '').toLowerCase();
  const arg1 = (params.args[1] || '').toLowerCase();

  // --- /vs or /versus ---
  if (params.command === 'vs' || params.command === 'versus') {
    const parsed = parseVersusInput(params.rawArgsText || params.args.join(' '));
    if (!parsed) {
      const sent = await sendTelegramMessage({
        chatId,
        replyToMessageId: replyToId,
        parseMode: 'HTML',
        text: formatKawaiiCard({
          theme: 'games',
          title: 'VERSUS BATTLE POLL',
          statusBadge: 'USAGE',
          lines: [
            'Usage: <code>/vs Option A vs Option B</code>',
            'Examples: <code>/vs Chai vs Coffee</code> or <code>/vs Messi | Ronaldo</code>',
          ],
        }),
      });
      return {
        handled: sent.ok,
        failed: !sent.ok,
        reason: 'vs_usage',
        command: params.command,
        replyMessageId: sent.ok ? sent.messageId : undefined,
      };
    }

    const pollId = crypto.randomBytes(4).toString('hex');
    const poll: VersusPollState = {
      id: pollId,
      chatId,
      creatorId: fromUid,
      creatorName: fromName,
      optionA: parsed.optionA,
      optionB: parsed.optionB,
      votesA: [],
      votesB: [],
      closed: false,
      createdAt: new Date().toISOString(),
    };
    await saveVersusPoll(poll);
    const card = buildVersusCard(poll);
    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId: replyToId,
      parseMode: 'HTML',
      text: card.text,
      replyMarkup: card.replyMarkup,
    });
    return {
      handled: sent.ok,
      failed: !sent.ok,
      reason: 'vs_created',
      command: params.command,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  // Group-only guard for /star, /starboard, /counting
  if (!isGroup) {
    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId: replyToId,
      parseMode: 'HTML',
      text: formatKawaiiCard({
        theme: 'group',
        title: 'GROUP FEATURE',
        statusBadge: 'GROUP ONLY',
        lines: [`Run <code>/${escapeHtml(params.command)}</code> inside a Telegram group.`],
      }),
    });
    return {
      handled: sent.ok,
      failed: !sent.ok,
      reason: `${params.command}_group_only`,
      command: params.command,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  // --- /counting ---
  if (params.command === 'counting') {
    const isAdminCmd =
      sub === 'on' || sub === 'off' || sub === 'reset' || sub === 'solo' || sub === 'enable' || sub === 'disable';
    if (isAdminCmd) {
      const adminOk = await isGroupOrPlatformAdmin({
        chatId,
        userId: fromId,
        username: from?.username,
        senderChatId: params.message.sender_chat?.id,
      });
      if (!adminOk) {
        const sent = await sendTelegramMessage({
          chatId,
          replyToMessageId: replyToId,
          parseMode: 'HTML',
          text: formatKawaiiCard({
            theme: 'error',
            title: 'ADMIN ONLY',
            statusBadge: 'RESTRICTED',
            lines: ['Only Group Admins can configure or reset the Counting Streak game.'],
          }),
        });
        return {
          handled: sent.ok,
          failed: !sent.ok,
          reason: 'counting_admin_only',
          command: 'counting',
          replyMessageId: sent.ok ? sent.messageId : undefined,
        };
      }

      const state = await getCountingState(chatId);
      if (sub === 'on' || sub === 'enable') state.enabled = true;
      else if (sub === 'off' || sub === 'disable') state.enabled = false;
      else if (sub === 'reset') {
        state.currentCount = 0;
        state.lastUserId = null;
        state.lastUserName = null;
      } else if (sub === 'solo') {
        state.soloAllowed = arg1 !== 'off' && arg1 !== 'false';
      }
      await saveCountingState(chatId, state);
      const card = buildCountingCard(state);
      const sent = await sendTelegramMessage({
        chatId,
        replyToMessageId: replyToId,
        parseMode: 'HTML',
        text: card.text,
        replyMarkup: card.replyMarkup,
      });
      return {
        handled: sent.ok,
        failed: !sent.ok,
        reason: `counting_${sub}`,
        command: 'counting',
        replyMessageId: sent.ok ? sent.messageId : undefined,
      };
    }

    const state = await getCountingState(chatId);
    const card = buildCountingCard(state);
    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId: replyToId,
      parseMode: 'HTML',
      text: card.text,
      replyMarkup: card.replyMarkup,
    });
    return {
      handled: sent.ok,
      failed: !sent.ok,
      reason: 'counting_status',
      command: 'counting',
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  // --- /star ---
  if (params.command === 'star') {
    const state = await getStarboardState(chatId);
    if (!state.enabled) {
      const sent = await sendTelegramMessage({
        chatId,
        replyToMessageId: replyToId,
        parseMode: 'HTML',
        text: formatKawaiiCard({
          theme: 'group',
          title: 'STARBOARD DISABLED',
          statusBadge: 'OFF',
          lines: ['Starboard is turned off in this group. Admins can enable it via <code>/starboard on</code>.'],
        }),
      });
      return {
        handled: sent.ok,
        failed: !sent.ok,
        reason: 'star_disabled',
        command: 'star',
        replyMessageId: sent.ok ? sent.messageId : undefined,
      };
    }

    const replied = params.message.reply_to_message as
      | (BroadcastCommandMessage['reply_to_message'] & {
          caption?: string;
          photo?: unknown[];
          video?: unknown;
          sticker?: unknown;
          document?: unknown;
        })
      | undefined;

    if (!replied || !replied.message_id) {
      const sent = await sendTelegramMessage({
        chatId,
        replyToMessageId: replyToId,
        parseMode: 'HTML',
        text: formatKawaiiCard({
          theme: 'group',
          title: 'STAR A MESSAGE',
          statusBadge: 'USAGE',
          lines: [
            'Reply to any memorable group message with <code>/star</code> to add it to the Starboard Hall of Fame!',
            'View top starred messages: <code>/starboard</code>',
          ],
        }),
      });
      return {
        handled: sent.ok,
        failed: !sent.ok,
        reason: 'star_missing_reply',
        command: 'star',
        replyMessageId: sent.ok ? sent.messageId : undefined,
      };
    }

    const targetAuthor = replied.from;
    const targetAuthorId = targetAuthor?.id ? String(targetAuthor.id) : '0';
    if (fromUid && targetAuthorId === fromUid) {
      const sent = await sendTelegramMessage({
        chatId,
        replyToMessageId: replyToId,
        parseMode: 'HTML',
        text: formatKawaiiCard({
          theme: 'group',
          title: 'SELF-STAR BLOCKED',
          statusBadge: 'STARBOARD',
          lines: ['You cannot star your own message — let another member star it!'],
        }),
      });
      return {
        handled: sent.ok,
        failed: !sent.ok,
        reason: 'star_self_blocked',
        command: 'star',
        replyMessageId: sent.ok ? sent.messageId : undefined,
      };
    }

    const snippetRaw = (replied.text || replied.caption || '').trim();
    const fallbackKind = replied.photo?.length
      ? '[Photo]'
      : replied.video
        ? '[Video]'
        : replied.sticker
          ? '[Sticker]'
          : replied.document
            ? '[Document]'
            : '[Message]';
    const snippet = (snippetRaw || fallbackKind).slice(0, 220);

    let entry = state.entries.find((e) => e.messageId === replied.message_id);
    if (!entry) {
      entry = {
        messageId: replied.message_id,
        authorId: targetAuthorId,
        authorName: targetAuthor?.first_name || targetAuthor?.username || 'Member',
        authorUsername: targetAuthor?.username || null,
        snippet,
        voterIds: [],
        starredAt: new Date().toISOString(),
      };
      state.entries.push(entry);
    }

    const alreadyStarred = fromUid ? entry.voterIds.includes(fromUid) : false;
    if (fromUid && !alreadyStarred) {
      entry.voterIds.push(fromUid);
    }
    await saveStarboardState(chatId, state);

    const link = getMessageChatLink(chatId, params.message.chat.username, entry.messageId);
    const lines: string[] = [
      `Author: <b>${escapeHtml(entry.authorName)}</b> · Stars: <b>⭐ ${entry.voterIds.length}</b>`,
      `Quote: <i>“${escapeHtml(entry.snippet)}”</i>`,
      alreadyStarred ? 'You already starred this message!' : 'Added to this group’s <b>Starboard Hall of Fame</b>!',
    ];
    if (link) {
      lines.push(`Link: <a href="${link}">Jump to Original Message</a>`);
    }

    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId: replyToId,
      parseMode: 'HTML',
      text: formatKawaiiCard({
        theme: 'group',
        title: 'STARBOARD HIGHLIGHT',
        statusBadge: `⭐ ${entry.voterIds.length}`,
        lines,
      }),
      replyMarkup: {
        inline_keyboard: [
          [
            { text: `⭐ Star (${entry.voterIds.length})`, callback_data: `stb:star:${entry.messageId}` },
            { text: '🏆 View Hall of Fame', callback_data: 'stb:top' },
          ],
        ],
      },
    });
    return {
      handled: sent.ok,
      failed: !sent.ok,
      reason: alreadyStarred ? 'star_already' : 'star_added',
      command: 'star',
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  // --- /starboard ---
  const state = await getStarboardState(chatId);
  if (sub === 'on' || sub === 'off' || sub === 'reset') {
    const adminOk = await isGroupOrPlatformAdmin({
      chatId,
      userId: fromId,
      username: from?.username,
      senderChatId: params.message.sender_chat?.id,
    });
    if (!adminOk) {
      const sent = await sendTelegramMessage({
        chatId,
        replyToMessageId: replyToId,
        parseMode: 'HTML',
        text: formatKawaiiCard({
          theme: 'error',
          title: 'ADMIN ONLY',
          statusBadge: 'RESTRICTED',
          lines: ['Only Group Admins can change Starboard settings or reset highlights.'],
        }),
      });
      return {
        handled: sent.ok,
        failed: !sent.ok,
        reason: 'starboard_admin_only',
        command: 'starboard',
        replyMessageId: sent.ok ? sent.messageId : undefined,
      };
    }

    if (sub === 'on') state.enabled = true;
    else if (sub === 'off') state.enabled = false;
    else if (sub === 'reset') state.entries = [];
    await saveStarboardState(chatId, state);
  }

  const board = buildStarboardHallView(state, chatId, params.message.chat.username);
  const sent = await sendTelegramMessage({
    chatId,
    replyToMessageId: replyToId,
    parseMode: 'HTML',
    text: board.text,
    replyMarkup: board.replyMarkup,
  });
  return {
    handled: sent.ok,
    failed: !sent.ok,
    reason: sub === 'on' || sub === 'off' || sub === 'reset' ? `starboard_${sub}` : 'starboard_view',
    command: 'starboard',
    replyMessageId: sent.ok ? sent.messageId : undefined,
  };
}

export async function handleCommunityFunCallback(
  callback: TelegramCallbackQuery
): Promise<{ handled: boolean; failed?: boolean; reason: string }> {
  const data = String(callback.data || '');
  const chatId = callback.message?.chat?.id ? String(callback.message.chat.id) : '';
  const messageId = callback.message?.message_id;
  const userId = callback.from?.id;
  const uid = userId ? String(userId) : '';

  if (!chatId || !userId || !messageId) {
    await answerTelegramCallbackQuery(callback.id, 'Action unavailable.', true);
    return { handled: false, failed: true, reason: 'cfun_cb_unavailable' };
  }

  // --- Versus Battle callbacks: vsb:<pollId>:A|B|close ---
  if (data.startsWith('vsb:')) {
    const parts = data.split(':');
    const pollId = parts[1] || '';
    const action = parts[2] || '';
    const poll = await getVersusPoll(pollId);
    if (!poll) {
      await answerTelegramCallbackQuery(callback.id, 'Battle poll expired or not found.', true);
      return { handled: true, failed: false, reason: 'vsb_not_found' };
    }

    if (action === 'close') {
      const isCreator = poll.creatorId === uid;
      const isAdmin = await isGroupOrPlatformAdmin({
        chatId,
        userId,
        username: callback.from?.username,
      });
      if (!isCreator && !isAdmin) {
        await answerTelegramCallbackQuery(callback.id, 'Only poll host or Group Admin can end this.', true);
        return { handled: true, failed: false, reason: 'vsb_close_denied' };
      }
      poll.closed = true;
      await saveVersusPoll(poll);
      await answerTelegramCallbackQuery(callback.id, 'Battle closed!', false);
      const card = buildVersusCard(poll);
      await editTelegramMessageText({
        chatId,
        messageId,
        text: card.text,
        parseMode: 'HTML',
        replyMarkup: card.replyMarkup,
      }).catch(() => {});
      return { handled: true, failed: false, reason: 'vsb_closed' };
    }

    if (poll.closed) {
      await answerTelegramCallbackQuery(callback.id, 'This battle poll is already closed.', true);
      return { handled: true, failed: false, reason: 'vsb_already_closed' };
    }

    if (action === 'A' || action === 'B') {
      poll.votesA = poll.votesA.filter((v) => v !== uid);
      poll.votesB = poll.votesB.filter((v) => v !== uid);
      if (action === 'A') poll.votesA.push(uid);
      else poll.votesB.push(uid);
      await saveVersusPoll(poll);
      await answerTelegramCallbackQuery(
        callback.id,
        `Voted: ${action === 'A' ? poll.optionA : poll.optionB}`,
        false
      );
      const card = buildVersusCard(poll);
      await editTelegramMessageText({
        chatId,
        messageId,
        text: card.text,
        parseMode: 'HTML',
        replyMarkup: card.replyMarkup,
      }).catch(() => {});
      return { handled: true, failed: false, reason: `vsb_vote_${action}` };
    }

    await answerTelegramCallbackQuery(callback.id, 'Updated', false);
    return { handled: true, failed: false, reason: 'vsb_noop' };
  }

  // --- Starboard callbacks: stb:star:<msgId> | stb:top | stb:toggle:on|off ---
  if (data.startsWith('stb:')) {
    const parts = data.split(':');
    const action = parts[1];
    const state = await getStarboardState(chatId);

    if (action === 'toggle') {
      const adminOk = await isGroupOrPlatformAdmin({
        chatId,
        userId,
        username: callback.from?.username,
      });
      if (!adminOk) {
        await answerTelegramCallbackQuery(callback.id, 'Only Group Admins can toggle Starboard.', true);
        return { handled: true, failed: false, reason: 'stb_cb_admin_only' };
      }
      state.enabled = parts[2] === 'on';
      await saveStarboardState(chatId, state);
      await answerTelegramCallbackQuery(
        callback.id,
        state.enabled ? 'Starboard enabled' : 'Starboard disabled',
        false
      );
      const board = buildStarboardHallView(
        state,
        chatId,
        (callback.message?.chat as { username?: string } | undefined)?.username
      );
      await editTelegramMessageText({
        chatId,
        messageId,
        text: board.text,
        parseMode: 'HTML',
        replyMarkup: board.replyMarkup,
      }).catch(() => {});
      return { handled: true, failed: false, reason: `stb_cb_toggle_${state.enabled}` };
    }

    if (action === 'star') {
      const targetMsgId = Number(parts[2] || 0);
      const entry = state.entries.find((e) => e.messageId === targetMsgId);
      if (!entry) {
        await answerTelegramCallbackQuery(callback.id, 'Message entry no longer on board.', true);
        return { handled: true, failed: false, reason: 'stb_cb_missing' };
      }
      if (entry.authorId === uid) {
        await answerTelegramCallbackQuery(callback.id, 'You cannot star your own message!', true);
        return { handled: true, failed: false, reason: 'stb_cb_self_blocked' };
      }
      const hadStar = entry.voterIds.includes(uid);
      if (hadStar) {
        entry.voterIds = entry.voterIds.filter((v) => v !== uid);
      } else {
        entry.voterIds.push(uid);
      }
      await saveStarboardState(chatId, state);
      await answerTelegramCallbackQuery(
        callback.id,
        hadStar ? `Removed star (${entry.voterIds.length})` : `Starred! ⭐ (${entry.voterIds.length})`,
        false
      );
      await editTelegramMessageText({
        chatId,
        messageId,
        text: formatKawaiiCard({
          theme: 'group',
          title: 'STARBOARD HIGHLIGHT',
          statusBadge: `⭐ ${entry.voterIds.length}`,
          lines: [
            `Author: <b>${escapeHtml(entry.authorName)}</b> · Stars: <b>⭐ ${entry.voterIds.length}</b>`,
            `Quote: <i>“${escapeHtml(entry.snippet)}”</i>`,
          ],
        }),
        parseMode: 'HTML',
        replyMarkup: {
          inline_keyboard: [
            [
              { text: `⭐ Star (${entry.voterIds.length})`, callback_data: `stb:star:${entry.messageId}` },
              { text: '🏆 View Hall of Fame', callback_data: 'stb:top' },
            ],
          ],
        },
      }).catch(() => {});
      return { handled: true, failed: false, reason: hadStar ? 'stb_cb_unstarred' : 'stb_cb_starred' };
    }

    await answerTelegramCallbackQuery(callback.id, 'Starboard refreshed', false);
    const board = buildStarboardHallView(
      state,
      chatId,
      (callback.message?.chat as { username?: string } | undefined)?.username
    );
    await editTelegramMessageText({
      chatId,
      messageId,
      text: board.text,
      parseMode: 'HTML',
      replyMarkup: board.replyMarkup,
    }).catch(() => {});
    return { handled: true, failed: false, reason: 'stb_cb_top' };
  }

  // --- Counting callbacks: cnt:toggle|solo|reset|top ---
  if (data.startsWith('cnt:')) {
    const parts = data.split(':');
    const action = parts[1];
    const state = await getCountingState(chatId);

    if (action === 'toggle' || action === 'solo' || action === 'reset') {
      const adminOk = await isGroupOrPlatformAdmin({
        chatId,
        userId,
        username: callback.from?.username,
      });
      if (!adminOk) {
        await answerTelegramCallbackQuery(callback.id, 'Only Group Admins can change Counting settings.', true);
        return { handled: true, failed: false, reason: 'cnt_cb_admin_only' };
      }
      if (action === 'toggle') state.enabled = parts[2] === 'on';
      if (action === 'solo') state.soloAllowed = parts[2] === 'on';
      if (action === 'reset') {
        state.currentCount = 0;
        state.lastUserId = null;
        state.lastUserName = null;
      }
      await saveCountingState(chatId, state);
      await answerTelegramCallbackQuery(callback.id, 'Counting settings updated', false);
    } else {
      await answerTelegramCallbackQuery(callback.id, 'Counting stats refreshed', false);
    }

    const card = buildCountingCard(state);
    await editTelegramMessageText({
      chatId,
      messageId,
      text: card.text,
      parseMode: 'HTML',
      replyMarkup: card.replyMarkup,
    }).catch(() => {});
    return { handled: true, failed: false, reason: `cnt_cb_${action}` };
  }

  await answerTelegramCallbackQuery(callback.id, 'Updated', false);
  return { handled: true, failed: false, reason: 'cfun_cb_noop' };
}
