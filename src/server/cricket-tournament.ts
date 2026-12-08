import { desc, eq, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { tgEconomyTransactions, tgUserProfiles } from '../db/schema.ts';
import {
  answerTelegramCallbackQuery,
  sendTelegramChatAction,
  sendTelegramMessage,
} from './telegram.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import type {
  BroadcastCommandMessage as TelegramMessage,
  TelegramCallbackQuery,
} from './broadcast-commands.ts';
import { ensureTgUserProfile, awardUserCoinsAndXp } from './bot-ultimate-economy.ts';

export const CRICKET_COMMAND_NAMES = new Set([
  'cricket',
  'cricketmatch',
  'cricketscore',
  'crickettop',
  'crickethelp',
]);

interface CricketMatchState {
  chatId: string;
  batterName: string;
  batterId: string;
  runs: number;
  balls: number;
  wickets: number;
  target: number;
  status: 'active' | 'won' | 'lost';
}

const activeCricketMatches = new Map<string, CricketMatchState>();

async function buildCricketTopMessage(): Promise<string> {
  const winners = await db
    .select({
      telegramId: tgEconomyTransactions.toTelegramId,
      wins: sql<number>`count(*)::int`,
      coinsWon: sql<number>`coalesce(sum(${tgEconomyTransactions.amount}), 0)::int`,
    })
    .from(tgEconomyTransactions)
    .where(eq(tgEconomyTransactions.txType, 'cricket_win'))
    .groupBy(tgEconomyTransactions.toTelegramId)
    .orderBy(desc(sql`count(*)`), desc(sql`coalesce(sum(${tgEconomyTransactions.amount}), 0)`))
    .limit(10);

  if (winners.length === 0) {
    return [
      '<blockquote>',
      '🏆 <b>GLOBAL CRICKET TOURNAMENT CHAMPIONS</b>',
      '',
      '<i>No Super Over matches won yet. Start batting with <code>/cricketmatch</code>!</i>',
      '</blockquote>',
    ].join('\n');
  }

  const lines: string[] = [
    '<blockquote>',
    '🏆 <b>GLOBAL CRICKET TOURNAMENT CHAMPIONS</b>',
    '',
  ];

  for (let i = 0; i < winners.length; i++) {
    const w = winners[i];
    const [prof] = w.telegramId
      ? await db
          .select()
          .from(tgUserProfiles)
          .where(eq(tgUserProfiles.telegramUserId, w.telegramId))
          .limit(1)
      : [];
    const displayName = prof?.nickname || prof?.firstName || `Player ${w.telegramId || '?'}`;
    const medal = i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : `${i + 1}.`;
    lines.push(
      `${medal} <b>${escapeHtml(displayName)}</b> — <b>${w.wins}</b> Cup${w.wins === 1 ? '' : 's'} (${w.coinsWon.toLocaleString()} 🪙)`
    );
  }
  lines.push('</blockquote>');
  return lines.join('\n');
}

async function playCricketBall(params: {
  chatId: string;
  userId: string;
  userName: string;
  replyToMessageId?: number;
}) {
  const runsScored = [0, 1, 2, 4, 6, 0][Math.floor(Math.random() * 6)];
  const isWicket = runsScored === 0 && Math.random() > 0.6;
  let match = activeCricketMatches.get(params.chatId);
  if (!match || match.status !== 'active') {
    match = {
      chatId: params.chatId,
      batterName: params.userName,
      batterId: params.userId,
      runs: 0,
      balls: 0,
      wickets: 0,
      target: 24,
      status: 'active',
    };
    activeCricketMatches.set(params.chatId, match);
  }

  match.balls += 1;
  if (isWicket) {
    match.wickets += 1;
  } else {
    match.runs += runsScored;
  }

  let outcomeText = `💥 Shot! Scored <b>+${runsScored} runs</b>!`;
  if (isWicket) {
    outcomeText = '❌ OUT! Bowled by the spin attack!';
  }

  if (match.balls >= 6 || match.wickets >= 2 || match.runs >= match.target) {
    match.status = match.runs >= match.target ? 'won' : 'lost';
    if (match.status === 'won') {
      await awardUserCoinsAndXp({
        user: { id: params.userId, first_name: params.userName },
        coinsDelta: 2500,
        xpDelta: 100,
        txType: 'cricket_win',
        description: 'Won virtual cricket tournament match',
      });
    }
  }

  await sendTelegramMessage({
    chatId: params.chatId,
    replyToMessageId: params.replyToMessageId,
    parseMode: 'HTML',
    text: [
      '<blockquote>',
      '🏏 <b>LIVE VIRTUAL CRICKET SUPER OVER</b>',
      '',
      `• Batter: <b>${escapeHtml(match.batterName)}</b>`,
      `• Score: <b>${match.runs}/${match.wickets}</b> (${match.balls}/6 balls)`,
      `• Target: <b>${match.target} runs</b>`,
      '',
      `Result: ${outcomeText}`,
      match.status !== 'active'
        ? `\n🎉 <b>Match Over! ${match.status === 'won' ? 'YOU WON THE CUP! 🏆 (+2,500 Coins)' : 'Valiant effort! Try again.'}</b>`
        : '\n<i>Run /cricketmatch or tap Play Next Ball!</i>',
      '</blockquote>',
    ].join('\n'),
    replyMarkup: {
      inline_keyboard: [
        [
          {
            text: match.status === 'active' ? '🏏 Play Next Ball' : '🏏 Play New Match',
            callback_data: 'cricket:start',
          },
        ],
        [
          { text: '🔄 Refresh', callback_data: 'cricket:score' },
          { text: '🏆 Champions', callback_data: 'cricket:top' },
        ],
        [{ text: '🏠 Home', callback_data: 'menu:open' }],
      ],
    },
  });
}

export async function handleCricketCommand(params: {
  updateId: number;
  command: string;
  rawArgsText: string;
  args: string[];
  message: TelegramMessage;
}): Promise<{ handled: boolean; reason: string; command: string }> {
  const cmd = params.command.toLowerCase();
  const chatId = String(params.message.chat.id);
  const messageId = params.message.message_id;
  const from = params.message.from;
  const userId = String(from?.id || '0');
  const userName = from?.first_name || 'Batter';

  if (!CRICKET_COMMAND_NAMES.has(cmd)) {
    return { handled: false, reason: 'not_cricket_command', command: cmd };
  }

  await sendTelegramChatAction({ chatId, action: 'typing' });
  await ensureTgUserProfile({ id: userId, first_name: userName });

  switch (cmd) {
    case 'cricket':
    case 'crickethelp': {
      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: [
          '<blockquote>',
          '🏏 <b>KRISH CRICKET TOURNAMENT ARENA</b> 🏏',
          '',
          `• Batter: <b>${escapeHtml(userName)}</b>`,
          '',
          '<b>Commands:</b>',
          '• <code>/cricketmatch</code> — Start a virtual Super Over T20 match',
          '• <code>/cricketscore</code> — View current live match scoreboard',
          '• <code>/crickettop</code> — View real tournament batting champions',
          '</blockquote>',
        ].join('\n'),
        replyMarkup: {
          inline_keyboard: [
            [
              { text: '🏏 Start Match', callback_data: 'cricket:start' },
              { text: '🏆 Leaderboard', callback_data: 'cricket:top' },
            ],
            [{ text: '🏠 Home', callback_data: 'menu:open' }],
          ],
        },
      });
      return { handled: true, reason: 'cricket_hub', command: cmd };
    }

    case 'cricketmatch': {
      await playCricketBall({
        chatId,
        userId,
        userName,
        replyToMessageId: messageId,
      });
      return { handled: true, reason: 'cricket_match_played', command: cmd };
    }

    case 'cricketscore': {
      const match = activeCricketMatches.get(chatId);
      if (!match) {
        await sendTelegramMessage({
          chatId,
          replyToMessageId: messageId,
          parseMode: 'HTML',
          text: '<blockquote>⚠️ No active cricket match in this chat. Run <code>/cricketmatch</code> to start!</blockquote>',
        });
        return { handled: true, reason: 'no_match', command: cmd };
      }
      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: [
          '<blockquote>',
          '📊 <b>LIVE CRICKET SCOREBOARD</b>',
          '',
          `• Batter: <b>${escapeHtml(match.batterName)}</b>`,
          `• Score: <b>${match.runs}/${match.wickets}</b> (${match.balls}/6 balls)`,
          `• Target: <b>${match.target} runs</b>`,
          `• Status: <b>${match.status.toUpperCase()}</b>`,
          '</blockquote>',
        ].join('\n'),
      });
      return { handled: true, reason: 'cricket_score', command: cmd };
    }

    case 'crickettop': {
      const text = await buildCricketTopMessage();
      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text,
      });
      return { handled: true, reason: 'cricket_top', command: cmd };
    }

    default:
      return { handled: false, reason: 'unknown_cricket_command', command: cmd };
  }
}

export async function handleCricketCallbackQuery(
  callback: TelegramCallbackQuery
): Promise<{ handled: boolean; reason: string }> {
  const data = callback.data || '';
  if (!data.startsWith('cricket:')) {
    return { handled: false, reason: 'not_cricket_callback' };
  }

  const chatId = callback.message?.chat.id;
  if (!chatId) {
    await answerTelegramCallbackQuery(callback.id, 'Cricket chat unavailable.', false);
    return { handled: true, reason: 'cricket_missing_chat' };
  }

  const userId = String(callback.from.id);
  const userName = callback.from.first_name || 'Batter';
  await ensureTgUserProfile({ id: userId, first_name: userName });

  if (data === 'cricket:start') {
    await answerTelegramCallbackQuery(callback.id, 'Bowling next ball...', false);
    await playCricketBall({
      chatId: String(chatId),
      userId,
      userName,
    });
    return { handled: true, reason: 'cricket_cb_start' };
  }

  if (data === 'cricket:score') {
    const match = activeCricketMatches.get(String(chatId));
    if (!match) {
      await answerTelegramCallbackQuery(callback.id, 'No active match. Tap Start Match!', true);
      return { handled: true, reason: 'cricket_cb_no_score' };
    }
    await answerTelegramCallbackQuery(
      callback.id,
      `Score: ${match.runs}/${match.wickets} (${match.balls}/6 balls) · Target ${match.target}`,
      true
    );
    return { handled: true, reason: 'cricket_cb_score' };
  }

  if (data === 'cricket:top') {
    await answerTelegramCallbackQuery(callback.id, 'Loading Cricket Champions...', false);
    const text = await buildCricketTopMessage();
    await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      text,
    });
    return { handled: true, reason: 'cricket_cb_top' };
  }

  return { handled: false, reason: 'unknown_cricket_callback' };
}
