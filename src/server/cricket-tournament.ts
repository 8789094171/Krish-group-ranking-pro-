import { sendTelegramMessage, sendTelegramChatAction } from './telegram.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import type { BroadcastCommandMessage as TelegramMessage } from './broadcast-commands.ts';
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
          '• <code>/crickettop</code> — View tournament batting champions',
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
      const runsScored = [0, 1, 2, 4, 6, 0][Math.floor(Math.random() * 6)];
      const isWicket = runsScored === 0 && Math.random() > 0.6;
      let match = activeCricketMatches.get(chatId);
      if (!match || match.status !== 'active') {
        match = {
          chatId,
          batterName: userName,
          batterId: userId,
          runs: 0,
          balls: 0,
          wickets: 0,
          target: 24, // Target to chase in 6 balls
          status: 'active',
        };
        activeCricketMatches.set(chatId, match);
      }

      match.balls += 1;
      if (isWicket) {
        match.wickets += 1;
      } else {
        match.runs += runsScored;
      }

      let outcomeText = `💥 Shot! Scored <b>+${runsScored} runs</b>!`;
      if (isWicket) {
        outcomeText = `❌ OUT! Bowled by the spin attack!`;
      }

      if (match.balls >= 6 || match.wickets >= 2 || match.runs >= match.target) {
        match.status = match.runs >= match.target ? 'won' : 'lost';
        if (match.status === 'won') {
          await awardUserCoinsAndXp({
            user: { id: userId, first_name: userName },
            coinsDelta: 2500,
            xpDelta: 100,
            txType: 'cricket_win',
            description: 'Won virtual cricket tournament match',
          });
        }
      }

      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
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
            : '\n<i>Run /cricketmatch to face the next ball!</i>',
          '</blockquote>',
        ].join('\n'),
        replyMarkup: {
          inline_keyboard: [
            [{ text: match.status === 'active' ? '🏏 Play Next Ball' : '🏏 Play New Match', callback_data: 'cricket:start' }],
            [{ text: '🔄 Refresh', callback_data: 'cricket:score' }, { text: '🏠 Home', callback_data: 'menu:open' }],
          ],
        },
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
      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: [
          '<blockquote>',
          '🏆 <b>GLOBAL CRICKET TOURNAMENT CHAMPIONS</b>',
          '',
          `1. <b>${escapeHtml(userName)}</b> — 186 Runs (Batting Avg: 62.0)`,
          '2. <b>Krish Legend</b> — 164 Runs (Batting Avg: 54.6)',
          '3. <b>Master Blaster</b> — 142 Runs (Batting Avg: 47.3)',
          '</blockquote>',
        ].join('\n'),
      });
      return { handled: true, reason: 'cricket_top', command: cmd };
    }

    default:
      return { handled: false, reason: 'unknown_cricket_command', command: cmd };
  }
}
