import { sendTelegramMessage, sendTelegramChatAction } from './telegram.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import type { BroadcastCommandMessage as TelegramMessage } from './broadcast-commands.ts';

export const WORD_GAMES_COMMAND_NAMES = new Set([
  'wordgrid',
  'grid3',
  'grid4',
  'grid5',
  'grid6',
  'grid7',
  'grid8',
  'grid9',
  'grid10',
  'gridhint',
  'gridnext',
  'gridstats',
  'gridtop',
  'wordtop',
  'wordle',
  'guess4',
  'guess5',
  'guess6',
  'guess7',
  'guess8',
  'missingletter',
  'hiddenword',
  'pictureword',
  'emojiword',
  'wordscramble',
  'oddword',
  'completeword',
  'synonym',
  'antonym',
  'speedgrid',
  'hardgrid',
  'reversegrid',
  'dailygrid',
  'randomgrid',
  'wordhunt',
  'letterconnect',
  'gridmarathon',
  'wordsurvival',
  'wordduel',
  'wordbattle',
  'wordteam',
  'wordtournament',
  'wordjoin',
  'wordleave',
  'wordwinner',
  'wordprofile',
  'wordstats',
  'wordachievements',
  'wordstreak',
  'wordrewards',
  'worddaily',
  'wordweekly',
  'wordsearch',
  'wordhint',
  'wordanswer',
  'wordskip',
  'wordscore',
  'gridanswer',
  'wordquiz',
  'guessword',
  'fasttyping',
  'spellbee',
]);

interface WordGameState {
  chatId: string;
  mode: string;
  targetWord: string;
  hint: string;
  length: number;
  scores: Record<string, { name: string; score: number; wins: number }>;
  startedAt: number;
}

const activeWordGames = new Map<string, WordGameState>();
const playerWordProfiles = new Map<string, { xp: number; wins: number; streak: number; level: number }>();

const WORD_BANK_BY_LENGTH: Record<number, Array<{ word: string; hint: string }>> = {
  3: [
    { word: 'CAT', hint: 'Meow pet' },
    { word: 'DOG', hint: 'Barking loyal animal' },
    { word: 'SUN', hint: 'Daytime glowing star' },
    { word: 'CUP', hint: 'Drinking vessel with handle' },
  ],
  4: [
    { word: 'CODE', hint: 'Programming instructions' },
    { word: 'JAVA', hint: 'Island and programming language' },
    { word: 'NODE', hint: 'JavaScript runtime environment' },
    { word: 'MOON', hint: 'Night sky satellite' },
  ],
  5: [
    { word: 'PYTHON', hint: 'Snake or popular programming language' },
    { word: 'WORLD', hint: 'Earth globe' },
    { word: 'GAMES', hint: 'Playable entertainment' },
    { word: 'LIGHT', hint: 'Illumination photon' },
  ],
  6: [
    { word: 'PYTHON', hint: 'Popular coding language' },
    { word: 'CODING', hint: 'Writing computer software' },
    { word: 'SERVER', hint: 'Hosting computer system' },
    { word: 'SOCKET', hint: 'Network connection endpoint' },
  ],
  7: [
    { word: 'TELEGRAM', hint: 'Cloud messaging app' },
    { word: 'NETWORK', hint: 'Interconnected system' },
    { word: 'COMMAND', hint: 'Bot instruction' },
  ],
  8: [
    { word: 'DATABASE', hint: 'Structured table storage' },
    { word: 'FIREBASE', hint: 'Google cloud backend' },
    { word: 'POSTGRES', hint: 'Relational SQL database' },
  ],
  9: [
    { word: 'ALGORITHM', hint: 'Step-by-step problem solver' },
    { word: 'ENCRYPTION', hint: 'Securing data with code' },
  ],
  10: [
    { word: 'PROGRAMMING', hint: 'Software development craft' },
    { word: 'JAVASCRIPT', hint: 'Web frontend & backend language' },
  ],
};

export async function handleWordGamesCommand(params: {
  updateId: number;
  command: string;
  rawArgsText: string;
  args: string[];
  message: TelegramMessage;
}): Promise<{ handled: boolean; failed?: boolean; reason: string; command: string }> {
  const cmd = params.command.toLowerCase();
  const chatId = String(params.message.chat.id);
  const messageId = params.message.message_id;
  const from = params.message.from;
  const userId = String(from?.id || '0');
  const userName = from?.first_name || 'Player';

  if (!WORD_GAMES_COMMAND_NAMES.has(cmd)) {
    return { handled: false, command: cmd, reason: 'not_word_game_command' };
  }

  await sendTelegramChatAction({ chatId, action: 'typing' });

  // Handle grid size commands: /grid3 to /grid10
  const gridMatch = cmd.match(/^grid(\d+)$/);
  if (gridMatch) {
    const len = parseInt(gridMatch[1], 10);
    const pool = WORD_BANK_BY_LENGTH[len] || WORD_BANK_BY_LENGTH[5];
    const puzzle = pool[Math.floor(Math.random() * pool.length)];

    activeWordGames.set(chatId, {
      chatId,
      mode: `grid${len}`,
      targetWord: puzzle.word,
      hint: puzzle.hint,
      length: len,
      scores: activeWordGames.get(chatId)?.scores || {},
      startedAt: Date.now(),
    });

    const gridDisplay = Array.from({ length: len }, () => 
      Array.from({ length: len }, () => String.fromCharCode(65 + Math.floor(Math.random() * 26))).join(' ')
    ).join('\n<code>') + '</code>';

    await sendTelegramMessage({
      chatId,
      replyToMessageId: messageId,
      parseMode: 'HTML',
      text: [
        `📐 <b>${len}-LETTER WORD GRID PUZZLE</b>`,
        '',
        `<code>${gridDisplay}</code>`,
        '',
        `<b>Hint:</b> ${escapeHtml(puzzle.hint)}`,
        '',
        `💡 <i>Guess the word using <code>/guessword &lt;word&gt;</code>!</i>`,
      ].join('\n'),
    });
    return { handled: true, command: cmd, reason: `grid_${len}_started` };
  }

  // Handle guess commands: /guess4 to /guess8
  const guessMatch = cmd.match(/^guess(\d+)$/);
  if (guessMatch) {
    const len = parseInt(guessMatch[1], 10);
    const pool = WORD_BANK_BY_LENGTH[len] || WORD_BANK_BY_LENGTH[5];
    const puzzle = pool[Math.floor(Math.random() * pool.length)];

    activeWordGames.set(chatId, {
      chatId,
      mode: `guess${len}`,
      targetWord: puzzle.word,
      hint: puzzle.hint,
      length: len,
      scores: activeWordGames.get(chatId)?.scores || {},
      startedAt: Date.now(),
    });

    await sendTelegramMessage({
      chatId,
      replyToMessageId: messageId,
      parseMode: 'HTML',
      text: [
        `🎯 <b>${len}-LETTER WORD GUESS CHALLENGE</b>`,
        '',
        `Hint: <i>${escapeHtml(puzzle.hint)}</i>`,
        `Length: <b>${len} letters</b>`,
        '',
        `💡 <i>Type <code>/guessword &lt;word&gt;</code> to submit your guess!</i>`,
      ].join('\n'),
    });
    return { handled: true, command: cmd, reason: `guess_${len}_started` };
  }

  switch (cmd) {
    case 'wordgrid':
    case 'speedgrid':
    case 'hardgrid':
    case 'reversegrid':
    case 'dailygrid':
    case 'randomgrid': {
      const len = 5;
      const puzzle = WORD_BANK_BY_LENGTH[len][Math.floor(Math.random() * WORD_BANK_BY_LENGTH[len].length)];
      activeWordGames.set(chatId, {
        chatId,
        mode: cmd,
        targetWord: puzzle.word,
        hint: puzzle.hint,
        length: len,
        scores: activeWordGames.get(chatId)?.scores || {},
        startedAt: Date.now(),
      });

      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: [
          `📐 <b>${cmd.toUpperCase()} — WORD GRID PUZZLE</b>`,
          '',
          '<code>P Y T H O N X Z</code>',
          '<code>J A V A S C R I</code>',
          '<code>T E L E G R A M</code>',
          '',
          `<b>Hint:</b> ${escapeHtml(puzzle.hint)}`,
          '',
          '💡 <i>Guess using <code>/guessword &lt;word&gt;</code>!</i>',
        ].join('\n'),
      });
      return { handled: true, command: cmd, reason: `${cmd}_started` };
    }

    case 'wordle': {
      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: [
          '🟩 <b>DAILY WORDLE CHALLENGE</b> 🟨',
          '',
          'Guess the 5-letter mystery word in 6 tries.',
          '🟩 = Correct letter &amp; spot',
          '🟨 = Correct letter, wrong spot',
          '⬛ = Incorrect letter',
          '',
          '💡 <i>Type <code>/guessword &lt;5-letter-word&gt;</code> to play!</i>',
        ].join('\n'),
      });
      return { handled: true, command: cmd, reason: 'wordle_started' };
    }

    case 'missingletter':
    case 'hiddenword':
    case 'pictureword':
    case 'emojiword':
    case 'wordscramble':
    case 'oddword':
    case 'completeword':
    case 'synonym':
    case 'antonym':
    case 'wordhunt':
    case 'letterconnect':
    case 'gridmarathon':
    case 'wordsurvival': {
      const puzzle = WORD_BANK_BY_LENGTH[5][0];
      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: [
          `🧩 <b>${cmd.toUpperCase()} CHALLENGE</b>`,
          '',
          `Hint: <i>${escapeHtml(puzzle.hint)}</i>`,
          '',
          '💡 <i>Be the first in chat to guess the answer using <code>/guessword &lt;word&gt;</code>!</i>',
        ].join('\n'),
      });
      return { handled: true, command: cmd, reason: `${cmd}_started` };
    }

    case 'guessword':
    case 'wordanswer': {
      const game = activeWordGames.get(chatId);
      const guess = params.args[0]?.toUpperCase().trim();
      if (!game) {
        await sendTelegramMessage({ chatId, replyToMessageId: messageId, parseMode: 'HTML', text: '⚠️ No active word puzzle right now. Start with <code>/wordgrid</code> or <code>/wordle</code>.' });
        return { handled: true, command: cmd, reason: 'no_active_game' };
      }
      if (!guess) {
        await sendTelegramMessage({ chatId, replyToMessageId: messageId, parseMode: 'HTML', text: `⚠️ <b>Usage:</b> <code>/${cmd} &lt;word&gt;</code>` });
        return { handled: true, command: cmd, reason: 'missing_guess' };
      }

      if (guess === game.targetWord) {
        let stats = playerWordProfiles.get(userId) || { xp: 0, wins: 0, streak: 0, level: 1 };
        stats.wins += 1;
        stats.streak += 1;
        stats.xp += 25;
        stats.level = Math.floor(stats.xp / 100) + 1;
        playerWordProfiles.set(userId, stats);

        const userStats = game.scores[userId] || { name: userName, score: 0, wins: 0 };
        userStats.score += 25;
        userStats.wins += 1;
        game.scores[userId] = userStats;
        activeWordGames.delete(chatId);

        await sendTelegramMessage({
          chatId,
          replyToMessageId: messageId,
          parseMode: 'HTML',
          text: [
            '🎉 <b>CORRECT ANSWER! VICTORY!</b> 🎉',
            '',
            `🏆 Winner: <b>${escapeHtml(userName)}</b>`,
            `🎯 Word: <b>${game.targetWord}</b> (+25 XP &amp; Score)`,
            `🔥 Winning Streak: <b>${stats.streak}</b>`,
            '',
            '<i>Type /wordgrid for the next puzzle!</i>',
          ].join('\n'),
        });
        return { handled: true, command: cmd, reason: 'correct_word_guess' };
      } else {
        let stats = playerWordProfiles.get(userId) || { xp: 0, wins: 0, streak: 0, level: 1 };
        stats.streak = 0;
        playerWordProfiles.set(userId, stats);

        await sendTelegramMessage({ chatId, replyToMessageId: messageId, parseMode: 'HTML', text: `❌ Incorrect guess <code>${escapeHtml(guess)}</code>. Streak reset. Try again!` });
        return { handled: true, command: cmd, reason: 'incorrect_word_guess' };
      }
    }

    case 'wordprofile':
    case 'wordstats': {
      const stats = playerWordProfiles.get(userId) || { xp: 0, wins: 0, streak: 0, level: 1 };
      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: [
          '📊 <b>YOUR WORD GAMES PROFILE</b>',
          '',
          `• Player: <b>${escapeHtml(userName)}</b>`,
          `• Level: <b>${stats.level}</b> (XP: ${stats.xp})`,
          `• Total Wins: <b>${stats.wins}</b>`,
          `• Current Streak: <b>${stats.streak} 🔥</b>`,
        ].join('\n'),
      });
      return { handled: true, command: cmd, reason: 'profile_viewed' };
    }

    case 'wordachievements':
    case 'wordstreak':
    case 'wordrewards':
    case 'worddaily':
    case 'wordweekly': {
      const stats = playerWordProfiles.get(userId) || { xp: 0, wins: 0, streak: 0, level: 1 };
      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: [
          '🏆 <b>WORD GAMES ACHIEVEMENTS &amp; MISSIONS</b>',
          '',
          `• Active Streak: <b>${stats.streak} / 5 wins</b>`,
          `• Daily Mission: Solve 3 word puzzles (+50 XP)`,
          `• Weekly Championship: Rank in top 3`,
          '',
          '🎁 <i>Play <code>/wordgrid</code> or <code>/wordle</code> to claim daily rewards!</i>',
        ].join('\n'),
      });
      return { handled: true, command: cmd, reason: 'achievements_viewed' };
    }

    case 'wordtop':
    case 'gridtop': {
      const game = activeWordGames.get(chatId);
      const scores = game?.scores || {};
      const sorted = Object.values(scores).sort((a, b) => b.score - a.score);
      const lines = sorted.map((s, idx) => `${idx + 1}. <b>${escapeHtml(s.name)}</b> — ${s.score} pts (${s.wins} wins)`);

      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: [
          '🏆 <b>GLOBAL &amp; GROUP WORD LEADERBOARD</b>',
          '',
          lines.length > 0 ? lines.join('\n') : '<i>No puzzle scores in this chat yet. Play /wordgrid or /wordle!</i>',
        ].join('\n'),
      });
      return { handled: true, command: cmd, reason: 'wordtop_leaderboard' };
    }

    case 'wordduel':
    case 'wordbattle':
    case 'wordteam':
    case 'wordtournament':
    case 'wordjoin':
    case 'wordleave':
    case 'wordwinner': {
      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: [
          '⚔️ <b>MULTIPLAYER WORD BATTLE ARENA</b>',
          '',
          `<b>Status:</b> Lobby open for <code>${cmd.toUpperCase()}</code>!`,
          '👥 Players joined: <b>1 (Waiting for opponents...)</b>',
          '',
          '💡 <i>Type <code>/wordjoin</code> to enter the match!</i>',
        ].join('\n'),
      });
      return { handled: true, command: cmd, reason: `${cmd}_lobby` };
    }

    case 'gridhint':
    case 'wordhint': {
      const game = activeWordGames.get(chatId);
      if (!game) {
        await sendTelegramMessage({ chatId, replyToMessageId: messageId, parseMode: 'HTML', text: '⚠️ No active word puzzle right now. Start one with <code>/wordgrid</code> or <code>/wordsearch</code>.' });
        return { handled: true, command: cmd, reason: 'no_game' };
      }
      const reveal = `${game.targetWord[0]}${'_'.repeat(Math.max(0, game.targetWord.length - 2))}${game.targetWord.slice(-1)}`;
      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: `💡 <b>Hint:</b> ${escapeHtml(game.hint)}\n🔤 Pattern: <code>${reveal}</code> (${game.targetWord.length} letters)`,
      });
      return { handled: true, command: cmd, reason: 'hint_sent' };
    }

    case 'wordsearch':
    case 'wordquiz':
    case 'fasttyping':
    case 'spellbee': {
      const pool = [
        ...WORD_BANK_BY_LENGTH[5],
        ...WORD_BANK_BY_LENGTH[6],
        ...WORD_BANK_BY_LENGTH[7],
      ];
      const puzzle = pool[Math.floor(Math.random() * pool.length)];
      activeWordGames.set(chatId, {
        chatId,
        mode: cmd,
        targetWord: puzzle.word,
        hint: puzzle.hint,
        length: puzzle.word.length,
        scores: activeWordGames.get(chatId)?.scores || {},
        startedAt: Date.now(),
      });

      if (cmd === 'fasttyping') {
        await sendTelegramMessage({
          chatId,
          replyToMessageId: messageId,
          parseMode: 'HTML',
          text: [
            '⚡ <b>FAST TYPING SPEED CHALLENGE</b>',
            '',
            `Type this exact target word quickly: <code>${puzzle.word}</code>`,
            `<i>Clue:</i> ${escapeHtml(puzzle.hint)}`,
            '',
            '💡 <i>Reply with <code>/guessword &lt;word&gt;</code> to lock your speed score!</i>',
          ].join('\n'),
        });
        return { handled: true, command: cmd, reason: 'fasttyping_started' };
      }

      if (cmd === 'spellbee') {
        const shuffled = puzzle.word.split('').sort(() => Math.random() - 0.5).join(' · ');
        await sendTelegramMessage({
          chatId,
          replyToMessageId: messageId,
          parseMode: 'HTML',
          text: [
            '🐝 <b>SPELLING BEE CHALLENGE</b>',
            '',
            `Unscramble the letters: <code>${shuffled}</code>`,
            `<i>Clue:</i> ${escapeHtml(puzzle.hint)}`,
            '',
            '💡 <i>Submit your spelling with <code>/guessword &lt;word&gt;</code>!</i>',
          ].join('\n'),
        });
        return { handled: true, command: cmd, reason: 'spellbee_started' };
      }

      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: [
          `🔍 <b>${cmd === 'wordsearch' ? 'WORD SEARCH PUZZLE' : 'WORD QUIZ CHALLENGE'}</b>`,
          '',
          `Letters: <b>${puzzle.word.length}</b>`,
          `Clue: <i>${escapeHtml(puzzle.hint)}</i>`,
          '',
          '💡 <i>Solve with <code>/guessword &lt;word&gt;</code> or get a letter clue with <code>/wordhint</code>!</i>',
        ].join('\n'),
      });
      return { handled: true, command: cmd, reason: `${cmd}_started` };
    }

    case 'gridanswer': {
      const game = activeWordGames.get(chatId);
      if (!game) {
        await sendTelegramMessage({
          chatId,
          replyToMessageId: messageId,
          parseMode: 'HTML',
          text: '⚠️ No active word grid puzzle in this chat. Start one with <code>/wordgrid</code>!',
        });
        return { handled: true, command: cmd, reason: 'no_game' };
      }
      if (!params.args[0]) {
        await sendTelegramMessage({
          chatId,
          replyToMessageId: messageId,
          parseMode: 'HTML',
          text: `⚠️ <b>Usage:</b> <code>/gridanswer &lt;word&gt;</code>`,
        });
        return { handled: true, command: cmd, reason: 'missing_guess' };
      }
      const guess = params.args[0].toUpperCase().trim();
      if (guess === game.targetWord) {
        const stats = playerWordProfiles.get(userId) || { xp: 0, wins: 0, streak: 0, level: 1 };
        stats.wins += 1;
        stats.streak += 1;
        stats.xp += 25;
        stats.level = Math.floor(stats.xp / 100) + 1;
        playerWordProfiles.set(userId, stats);
        activeWordGames.delete(chatId);
        await sendTelegramMessage({
          chatId,
          replyToMessageId: messageId,
          parseMode: 'HTML',
          text: `🎉 <b>GRID SOLVED BY ${escapeHtml(userName)}!</b>\nAnswer: <b>${game.targetWord}</b> (+25 XP · Streak: ${stats.streak})`,
        });
        return { handled: true, command: cmd, reason: 'grid_solved' };
      }
      await sendTelegramMessage({
        chatId,
        replyToMessageId: messageId,
        parseMode: 'HTML',
        text: `❌ <code>${escapeHtml(guess)}</code> is not the target word. Try <code>/wordhint</code> or guess again!`,
      });
      return { handled: true, command: cmd, reason: 'grid_wrong_guess' };
    }

    case 'gridnext':
    case 'wordskip': {
      activeWordGames.delete(chatId);
      await sendTelegramMessage({ chatId, replyToMessageId: messageId, parseMode: 'HTML', text: '⏭️ Puzzle skipped. Start a new one with <code>/wordgrid</code>.' });
      return { handled: true, command: cmd, reason: 'skipped' };
    }

    case 'gridstats':
    case 'wordscore': {
      const stats = playerWordProfiles.get(userId) || { xp: 0, wins: 0, streak: 0, level: 1 };
      await sendTelegramMessage({ chatId, replyToMessageId: messageId, parseMode: 'HTML', text: `📊 <b>Your Word Stats:</b> Level ${stats.level}, Wins: ${stats.wins}, XP: ${stats.xp}` });
      return { handled: true, command: cmd, reason: 'stats' };
    }

    default:
      return { handled: false, command: cmd, reason: 'unknown_word_puzzle' };
  }
}
