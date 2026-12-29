import { and, desc, eq, gte, inArray, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { dailyScores, groups, monthlyScores, weeklyScores } from '../db/schema.ts';
import {
  answerTelegramCallbackQuery,
  editTelegramMessageText,
  getPublicWebsiteUrl,
  sendTelegramMessage,
} from './telegram.ts';
import type { TelegramCallbackQuery } from './broadcast-commands.ts';
import { formatBotCard, resolveEmojiSlot } from './bot-reply-formatter.ts';

export type LeaderboardPeriod = 'all_time' | 'daily' | 'weekly' | 'monthly';
export type LeaderboardLimit = 10 | 20 | 50 | 100;

const PAGE_SIZE = 10;

export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function getPeriodKeysUtc(date: Date = new Date()) {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  const scoreDate = `${year}-${month}-${day}`;
  const scoreMonth = `${year}-${month}`;

  const target = new Date(Date.UTC(year, date.getUTCMonth(), date.getUTCDate()));
  const dayNum = target.getUTCDay() || 7;
  target.setUTCDate(target.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(target.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((target.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  const scoreWeek = `${target.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;

  return { scoreDate, scoreWeek, scoreMonth };
}

export function normalizeLeaderboardPeriod(raw?: string): LeaderboardPeriod {
  const v = (raw || '').trim().toLowerCase();
  if (v === 'daily' || v === 'today' || v === 'day' || v === 'd') return 'daily';
  if (v === 'weekly' || v === 'week' || v === 'w') return 'weekly';
  if (v === 'monthly' || v === 'month' || v === 'm') return 'monthly';
  return 'all_time';
}

export function normalizeLeaderboardLimit(raw?: number | string): LeaderboardLimit {
  const n = Number(raw);
  if (n === 100) return 100;
  if (n === 50) return 50;
  if (n === 20) return 20;
  return 10;
}

export function normalizeCountryCode(raw?: string): string {
  const cleaned = (raw || '').trim().toUpperCase();
  return /^[A-Z]{2}$/.test(cleaned) ? cleaned : '';
}

export interface LeaderboardEntryRow {
  rank: number;
  groupId: number;
  title: string;
  username: string | null;
  score: number;
  memberCount: number;
  activeParticipants?: number;
  countryCode: string | null;
}

export interface LeaderboardViewResult {
  text: string;
  replyMarkup: { inline_keyboard: Array<Array<Record<string, string>>> };
  totalEntries: number;
  page: number;
  totalPages: number;
  period: LeaderboardPeriod;
  limit: LeaderboardLimit;
  countryCode: string;
}

function getRankMedal(rank: number): string {
  if (rank === 1) return '1.';
  if (rank === 2) return '2.';
  if (rank === 3) return '3.';
  return `${rank}.`;
}

function periodCode(period: LeaderboardPeriod): string {
  if (period === 'daily') return 'd';
  if (period === 'weekly') return 'w';
  if (period === 'monthly') return 'm';
  return 'a';
}

function parsePeriodCode(code?: string): LeaderboardPeriod {
  if (code === 'd') return 'daily';
  if (code === 'w') return 'weekly';
  if (code === 'm') return 'monthly';
  return 'all_time';
}

export async function fetchLeaderboardEntries(params: {
  period: LeaderboardPeriod;
  limit: LeaderboardLimit;
  countryCode?: string;
}): Promise<{ entries: LeaderboardEntryRow[]; periodLabel: string }> {
  const periods = getPeriodKeysUtc(new Date());
  const cc = normalizeCountryCode(params.countryCode);

  if (params.period === 'all_time') {
    const rows = await db
      .select()
      .from(groups)
      .where(
        cc
          ? and(eq(groups.isActive, true), eq(groups.rankingEnabled, true), eq(groups.countryCode, cc))
          : and(eq(groups.isActive, true), eq(groups.rankingEnabled, true))
      )
      .orderBy(desc(groups.allTimeScore), desc(groups.memberCount), groups.id)
      .limit(params.limit);

    return {
      periodLabel: 'Overall',
      entries: rows.map((g, idx) => ({
        rank: cc ? idx + 1 : (g.allTimeRank ?? idx + 1),
        groupId: g.id,
        title: g.title,
        username: g.username,
        score: Number(g.allTimeScore),
        memberCount: g.memberCount,
        countryCode: g.countryCode,
      })),
    };
  }

  if (params.period === 'daily') {
    const rows = await db
      .select({ group: groups, score: dailyScores })
      .from(dailyScores)
      .innerJoin(groups, eq(dailyScores.groupId, groups.id))
      .where(
        cc
          ? and(
              eq(dailyScores.scoreDate, periods.scoreDate),
              eq(groups.isActive, true),
              eq(groups.rankingEnabled, true),
              eq(groups.countryCode, cc)
            )
          : and(
              eq(dailyScores.scoreDate, periods.scoreDate),
              eq(groups.isActive, true),
              eq(groups.rankingEnabled, true)
            )
      )
      .orderBy(desc(dailyScores.totalScore), desc(dailyScores.activeParticipants), groups.id)
      .limit(params.limit);

    return {
      periodLabel: 'Today',
      entries: rows.map((r, idx) => ({
        rank: cc ? idx + 1 : (r.score.rank ?? idx + 1),
        groupId: r.group.id,
        title: r.group.title,
        username: r.group.username,
        score: Number(r.score.totalScore),
        memberCount: r.group.memberCount,
        activeParticipants: r.score.activeParticipants,
        countryCode: r.group.countryCode,
      })),
    };
  }

  if (params.period === 'weekly') {
    const rows = await db
      .select({ group: groups, score: weeklyScores })
      .from(weeklyScores)
      .innerJoin(groups, eq(weeklyScores.groupId, groups.id))
      .where(
        cc
          ? and(
              eq(weeklyScores.scoreWeek, periods.scoreWeek),
              eq(groups.isActive, true),
              eq(groups.rankingEnabled, true),
              eq(groups.countryCode, cc)
            )
          : and(
              eq(weeklyScores.scoreWeek, periods.scoreWeek),
              eq(groups.isActive, true),
              eq(groups.rankingEnabled, true)
            )
      )
      .orderBy(desc(weeklyScores.totalScore), desc(weeklyScores.activeParticipants), groups.id)
      .limit(params.limit);

    return {
      periodLabel: 'Week',
      entries: rows.map((r, idx) => ({
        rank: cc ? idx + 1 : (r.score.rank ?? idx + 1),
        groupId: r.group.id,
        title: r.group.title,
        username: r.group.username,
        score: Number(r.score.totalScore),
        memberCount: r.group.memberCount,
        activeParticipants: r.score.activeParticipants,
        countryCode: r.group.countryCode,
      })),
    };
  }

  const rows = await db
    .select({ group: groups, score: monthlyScores })
    .from(monthlyScores)
    .innerJoin(groups, eq(monthlyScores.groupId, groups.id))
    .where(
      cc
        ? and(
            eq(monthlyScores.scoreMonth, periods.scoreMonth),
            eq(groups.isActive, true),
            eq(groups.rankingEnabled, true),
            eq(groups.countryCode, cc)
          )
        : and(
            eq(monthlyScores.scoreMonth, periods.scoreMonth),
            eq(groups.isActive, true),
            eq(groups.rankingEnabled, true)
          )
    )
    .orderBy(desc(monthlyScores.totalScore), desc(monthlyScores.activeParticipants), groups.id)
    .limit(params.limit);

  return {
    periodLabel: 'Monthly',
    entries: rows.map((r, idx) => ({
      rank: cc ? idx + 1 : (r.score.rank ?? idx + 1),
      groupId: r.group.id,
      title: r.group.title,
      username: r.group.username,
      score: Number(r.score.totalScore),
      memberCount: r.group.memberCount,
      activeParticipants: r.score.activeParticipants,
      countryCode: r.group.countryCode,
    })),
  };
}

export async function buildLeaderboardView(params: {
  period: LeaderboardPeriod;
  limit: LeaderboardLimit;
  page?: number;
  countryCode?: string;
}): Promise<LeaderboardViewResult> {
  const cc = normalizeCountryCode(params.countryCode);
  const { entries, periodLabel } = await fetchLeaderboardEntries({
    period: params.period,
    limit: params.limit,
    countryCode: cc,
  });

  const totalEntries = entries.length;
  const totalPages = Math.max(1, Math.ceil(totalEntries / PAGE_SIZE));
  const safePage = Math.min(Math.max(1, Math.floor(params.page || 1)), totalPages);
  const startIdx = (safePage - 1) * PAGE_SIZE;
  const slice = entries.slice(startIdx, startIdx + PAGE_SIZE);

  const chartIcon = resolveEmojiSlot('chart', '📊');
  const fireIcon = resolveEmojiSlot('fire', '🔥');

  const lines: string[] = [
    `${chartIcon} <b>LEADERBOARD (${escapeHtml(periodLabel)})</b>`,
    '',
  ];

  let totalMessagesSum = 0;
  for (const entry of entries) {
    totalMessagesSum += entry.score;
  }

  const streakByGroup = new Map<number, number>();
  if (slice.length > 0) {
    try {
      const sliceIds = slice.map((s) => s.groupId);
      const sinceDate = getPeriodKeysUtc(new Date(Date.now() - 35 * 86_400_000)).scoreDate;
      const dsRows = await db
        .select({
          groupId: dailyScores.groupId,
          scoreDate: dailyScores.scoreDate,
        })
        .from(dailyScores)
        .where(
          and(
            inArray(dailyScores.groupId, sliceIds),
            gte(dailyScores.scoreDate, sinceDate),
            sql`${dailyScores.messageCount} > 0`
          )
        )
        .orderBy(desc(dailyScores.scoreDate));

      const datesByGroup = new Map<number, Set<string>>();
      for (const r of dsRows) {
        let set = datesByGroup.get(r.groupId);
        if (!set) {
          set = new Set();
          datesByGroup.set(r.groupId, set);
        }
        set.add(r.scoreDate);
      }

      const todayKey = getPeriodKeysUtc(new Date()).scoreDate;
      const yestKey = getPeriodKeysUtc(new Date(Date.now() - 86_400_000)).scoreDate;
      for (const gid of sliceIds) {
        const set = datesByGroup.get(gid);
        if (!set || set.size === 0) continue;
        let offsetDays = set.has(todayKey) ? 0 : set.has(yestKey) ? 1 : -1;
        if (offsetDays < 0) continue;
        let streak = 0;
        while (streak < 35) {
          const dKey = getPeriodKeysUtc(new Date(Date.now() - (offsetDays + streak) * 86_400_000)).scoreDate;
          if (!set.has(dKey)) break;
          streak += 1;
        }
        if (streak > 0) streakByGroup.set(gid, streak);
      }
    } catch {
      // Non-fatal
    }
  }

  if (slice.length === 0) {
    lines.push('<i>No verified group rankings recorded for this period yet.</i>');
  } else {
    for (const item of slice) {
      const medal = getRankMedal(item.rank);
      const realStreak = streakByGroup.get(item.groupId) ?? 0;
      const streakIndicator = realStreak >= 2 ? ` ${fireIcon} ${realStreak}d` : '';
      lines.push(
        `${medal} 👤 <b>${escapeHtml(item.title)}</b> — <code>${Math.round(item.score).toLocaleString()}</code>${streakIndicator}`
      );
    }
    lines.push('');
    lines.push(`📩 <b>Total Messages:</b> ${Math.round(totalMessagesSum).toLocaleString()}`);
  }

  const cardText = formatBotCard({
    theme: 'ranking',
    title: 'KRISH GROUP RANKING PRO',
    statusBadge: periodLabel.toUpperCase(),
    lines,
    footer: `Updated: ${new Date().toUTCString().slice(0, 22)} UTC`,
  });

  const pCode = periodCode(params.period);
  const cb = (p: LeaderboardPeriod, l: LeaderboardLimit, pg: number) =>
    `lb:${periodCode(p)}:${l}:${pg}:${cc}`;

  const keyboard: Array<Array<Record<string, string>>> = [];

  // ROW 1: Overall ✅
  keyboard.push([
    {
      text: params.period === 'all_time' ? 'Overall ✅' : 'Overall',
      callback_data: cb('all_time', params.limit, 1),
    },
  ]);

  // ROW 2: Today | Week
  keyboard.push([
    {
      text: params.period === 'daily' ? 'Today ✅' : 'Today',
      callback_data: cb('daily', params.limit, 1),
    },
    {
      text: params.period === 'weekly' ? 'Week ✅' : 'Week',
      callback_data: cb('weekly', params.limit, 1),
    },
  ]);

  // ROW 3: Infinite Pagination Controls (when more than 1 page)
  if (totalPages > 1) {
    const prevPage = safePage > 1 ? safePage - 1 : totalPages;
    const nextPage = safePage < totalPages ? safePage + 1 : 1;
    keyboard.push([
      { text: '⏮ 1', callback_data: cb(params.period, params.limit, 1) },
      { text: `◀ ${prevPage}`, callback_data: cb(params.period, params.limit, prevPage) },
      { text: `📄 ${safePage}/${totalPages}`, callback_data: `lb:noop:${safePage}:${totalPages}` },
      { text: `${nextPage} ▶`, callback_data: cb(params.period, params.limit, nextPage) },
      { text: `${totalPages} ⏭`, callback_data: cb(params.period, params.limit, totalPages) },
    ]);
  }

  // ROW 4: View Complete Leaderboard | Open in Arena
  keyboard.push([
    { text: 'View Complete Leaderboard', callback_data: cb(params.period, 50, 1) },
    { text: 'Open in Arena', callback_data: 'arena:home' },
  ]);

  // ROW 5: Activate AI Summary
  keyboard.push([
    { text: 'Activate AI Summary', callback_data: 'ai:summary:leaderboard' },
  ]);

  // ROW 6: Main Menu | Close
  keyboard.push([
    { text: '🏠 Main Menu', callback_data: 'home:main' },
    { text: '✕ Close', callback_data: 'kui:close' },
  ]);

  return {
    text: cardText,
    replyMarkup: { inline_keyboard: keyboard },
    totalEntries,
    page: safePage,
    totalPages,
    period: params.period,
    limit: params.limit,
    countryCode: cc,
  };
}

export function parseLeaderboardCallbackData(data: string): {
  valid: boolean;
  noop?: boolean;
  period?: LeaderboardPeriod;
  limit?: LeaderboardLimit;
  page?: number;
  countryCode?: string;
} {
  if (data === 'lb:noop' || data.startsWith('lb:noop:')) {
    return { valid: true, noop: true };
  }
  const parts = data.split(':');
  if (parts.length < 4 || parts[0] !== 'lb') {
    return { valid: false };
  }
  const period = parsePeriodCode(parts[1]);
  const limit = normalizeLeaderboardLimit(parts[2]);
  const page = Math.max(1, Math.min(20, parseInt(parts[3], 10) || 1));
  const countryCode = normalizeCountryCode(parts[4] || '');
  return { valid: true, period, limit, page, countryCode };
}

export async function handleLeaderboardCallbackQuery(
  callback: TelegramCallbackQuery
): Promise<{ handled: boolean; reason: string }> {
  const data = callback.data || '';
  const chatId = callback.message?.chat.id;
  const messageId = callback.message?.message_id;

  if (data === 'arena:home') {
    const { entries } = await fetchLeaderboardEntries({ period: 'all_time', limit: 10 });
    const topLines =
      entries.length === 0
        ? ['<i>No ranked groups yet. Add the bot to your group to join the Arena!</i>']
        : entries.slice(0, 5).map(
            (e) =>
              `${getRankMedal(e.rank)} <b>${escapeHtml(e.title)}</b> — <code>${Math.round(e.score).toLocaleString()} pts</code> (${e.memberCount.toLocaleString()} members)`
          );
    const arenaText = formatBotCard({
      theme: 'ranking',
      title: 'KRISH RANKING ARENA PODIUM',
      statusBadge: 'LIVE ARENA',
      lines: topLines,
      footer: 'Switch periods below or tap View Complete Leaderboard',
    });
    const arenaMarkup = {
      inline_keyboard: [
        [
          { text: '🏆 Overall', callback_data: 'lb:a:10:1:' },
          { text: '📅 Today', callback_data: 'lb:d:10:1:' },
          { text: '📆 Week', callback_data: 'lb:w:10:1:' },
        ],
        [{ text: '🤖 Activate AI Summary', callback_data: 'ai:summary:leaderboard' }],
      ],
    };
    if (chatId && messageId) {
      await editTelegramMessageText({
        chatId,
        messageId,
        text: arenaText,
        parseMode: 'HTML',
        replyMarkup: arenaMarkup,
      });
    }
    await answerTelegramCallbackQuery(callback.id, 'Ranking Arena loaded 🏆', false);
    return { handled: true, reason: 'arena_opened' };
  }

  if (data === 'ai:summary:leaderboard') {
    const [{ entries: allEntries }, { entries: dayEntries }] = await Promise.all([
      fetchLeaderboardEntries({ period: 'all_time', limit: 20 }),
      fetchLeaderboardEntries({ period: 'daily', limit: 10 }),
    ]);
    const totalScore = allEntries.reduce((acc, e) => acc + e.score, 0);
    const activeMembers = allEntries.reduce((acc, e) => acc + (e.activeParticipants || 0), 0);
    const leader = allEntries[0];
    const runnerUp = allEntries[1];
    const dailyTop = dayEntries[0];
    const leadGap = leader && runnerUp ? Math.max(0, Math.round(leader.score - runnerUp.score)) : 0;

    const summaryLines =
      allEntries.length === 0
        ? ['<i>Not enough ranking activity yet to compute leaderboard analytics.</i>']
        : [
            `👑 <b>#1 Leader:</b> <b>${escapeHtml(leader.title)}</b> (<code>${Math.round(leader.score).toLocaleString()} pts</code>)`,
            runnerUp
              ? `⚡ <b>Gap to #2 (${escapeHtml(runnerUp.title)}):</b> <code>${leadGap.toLocaleString()} pts</code>`
              : '⚡ <b>Runner-up:</b> Awaiting second ranked community',
            dailyTop
              ? `🔥 <b>Today's Top Momentum:</b> <b>${escapeHtml(dailyTop.title)}</b> (<code>${Math.round(dailyTop.score).toLocaleString()} pts</code>)`
              : '🔥 <b>Today:</b> No daily points logged yet',
            `📊 <b>Tracked Volume (Top ${allEntries.length}):</b> <code>${Math.round(totalScore).toLocaleString()} pts</code> · 👥 <code>${activeMembers.toLocaleString()} active contributors</code>`,
          ];

    const aiText = formatBotCard({
      theme: 'ai',
      title: 'LIVE LEADERBOARD AI INSIGHTS',
      statusBadge: 'ANALYTICS',
      lines: summaryLines,
      footer: 'Generated directly from live verified ranking records',
    });
    const aiMarkup = {
      inline_keyboard: [
        [
          { text: '⬅️ Back to Leaderboard', callback_data: 'lb:a:10:1:' },
          { text: '🏟️ Ranking Arena', callback_data: 'arena:home' },
        ],
      ],
    };
    if (chatId && messageId) {
      await editTelegramMessageText({
        chatId,
        messageId,
        text: aiText,
        parseMode: 'HTML',
        replyMarkup: aiMarkup,
      });
    }
    await answerTelegramCallbackQuery(callback.id, 'Leaderboard AI Summary ready 🤖', false);
    return { handled: true, reason: 'ai_summary_activated' };
  }

  if (!data.startsWith('lb:')) {
    return { handled: false, reason: 'not_leaderboard_callback' };
  }

  const parsed = parseLeaderboardCallbackData(data);
  if (!parsed.valid) {
    await answerTelegramCallbackQuery(callback.id, 'Invalid leaderboard button.', false);
    return { handled: true, reason: 'invalid_leaderboard_callback' };
  }

  if (parsed.noop) {
    await answerTelegramCallbackQuery(callback.id);
    return { handled: true, reason: 'leaderboard_noop' };
  }

  const targetChatId = chatId ?? callback.from?.id;
  const inlineMessageId = callback.inline_message_id;

  if (targetChatId === undefined && !inlineMessageId) {
    await answerTelegramCallbackQuery(callback.id, 'Could not locate chat context.', false);
    return { handled: true, reason: 'leaderboard_missing_chat' };
  }

  const view = await buildLeaderboardView({
    period: parsed.period!,
    limit: parsed.limit!,
    page: parsed.page!,
    countryCode: parsed.countryCode,
  });

  if (inlineMessageId) {
    await editTelegramMessageText({
      inlineMessageId,
      text: view.text,
      parseMode: 'HTML',
      replyMarkup: view.replyMarkup,
    });
  } else if (!messageId || messageId <= 0) {
    await sendTelegramMessage({
      chatId: targetChatId!,
      text: view.text,
      parseMode: 'HTML',
      replyMarkup: view.replyMarkup,
    });
  } else {
    const edited = await editTelegramMessageText({
      chatId: targetChatId!,
      messageId,
      text: view.text,
      parseMode: 'HTML',
      replyMarkup: view.replyMarkup,
    });
    if (!edited) {
      await sendTelegramMessage({
        chatId: targetChatId!,
        text: view.text,
        parseMode: 'HTML',
        replyMarkup: view.replyMarkup,
      });
    }
  }

  await answerTelegramCallbackQuery(
    callback.id,
    `Leaderboard updated (${view.period.replace('_', ' ')} · p${view.page}/${view.totalPages})`
  );
  return { handled: true, reason: `leaderboard_updated:${view.period}:${view.limit}:p${view.page}` };
}
