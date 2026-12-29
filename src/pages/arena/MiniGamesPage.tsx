import React, { useState } from 'react';
import { Gamepad2, Trophy, Check, AlertCircle, LogIn } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { apiRequest } from '../../lib/api';

export function MiniGamesPage() {
  const { user, getIdToken } = useAuth();
  const [playingGame, setPlayingGame] = useState<'topgame' | 'hangman' | null>(null);
  const [score, setScore] = useState(0);
  const [rewardMsg, setRewardMsg] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const word = 'TELEGRAM';
  const [guessedLetters, setGuessedLetters] = useState<string[]>([]);
  const [mistakes, setMistakes] = useState(0);

  const displayWord = word
    .split('')
    .map((l) => (guessedLetters.includes(l) ? l : '_'))
    .join(' ');

  function navigateTo(path: string) {
    window.history.pushState({}, '', path);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }

  async function submitGameScore(gameType: 'topgame' | 'hangman', finalScore: number) {
    if (!user) return;
    setLoading(true);
    setError('');
    setRewardMsg('');
    try {
      const token = await getIdToken();
      const json = await apiRequest<{ ok: boolean; earnedXp: number; newXp: number; newTier: string }>(
        '/api/arena/game/play',
        {
          method: 'POST',
          token,
          body: { gameType, score: finalScore },
        }
      );
      setRewardMsg(`Victory! Earned +${json.earnedXp} XP (New Total: ${json.newXp.toLocaleString()} XP, Tier: ${json.newTier})`);
      setPlayingGame(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error recording reward');
    } finally {
      setLoading(false);
    }
  }

  function handleGuess(letter: string) {
    if (guessedLetters.includes(letter)) return;
    const nextGuessed = [...guessedLetters, letter];
    setGuessedLetters(nextGuessed);

    if (!word.includes(letter)) {
      const nextMistakes = mistakes + 1;
      setMistakes(nextMistakes);
      if (nextMistakes >= 5) {
        setError('Game Over! Too many mistakes.');
        setPlayingGame(null);
      }
    } else {
      const won = word.split('').every((l) => nextGuessed.includes(l));
      if (won) {
        void submitGameScore('hangman', 15);
      }
    }
  }

  if (!user) {
    return (
      <div className="max-w-lg mx-auto my-8 rounded-2xl bg-zinc-900/90 border border-emerald-500/30 p-8 text-center space-y-4">
        <Gamepad2 className="w-10 h-10 text-emerald-400 mx-auto" />
        <h2 className="text-xl font-bold text-white">Sign In Required</h2>
        <p className="text-sm text-zinc-400">
          Sign in to save Arena Arcade XP rewards, or play in Telegram groups directly using /topgame, /hangman, /dice, and /quiz!
        </p>
        <button
          onClick={() => navigateTo('/login')}
          className="inline-flex items-center gap-2 px-5 py-2.5 bg-amber-500 text-black font-bold rounded-xl text-sm"
        >
          <LogIn className="w-4 h-4" /> Sign In
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-4xl mx-auto pb-12">
      <div className="bg-gradient-to-r from-zinc-900 to-black border border-emerald-500/30 rounded-2xl p-6 md:p-8 flex items-center gap-4">
        <div className="w-14 h-14 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
          <Gamepad2 className="w-8 h-8" />
        </div>
        <div>
          <h1 className="text-2xl md:text-3xl font-black text-white">Arena Arcade & Bot Challenges</h1>
          <p className="text-zinc-400 text-sm mt-1">
            Play /topgame & Hangman challenges in Telegram groups or test your skill here for verified Arena XP.
          </p>
        </div>
      </div>

      {rewardMsg && (
        <div className="p-4 bg-emerald-950/40 border border-emerald-500/40 rounded-xl text-emerald-300 text-sm flex items-center gap-2">
          <Check className="w-5 h-5 text-emerald-400 shrink-0" />
          {rewardMsg}
        </div>
      )}

      {error && (
        <div className="p-4 bg-red-950/40 border border-red-500/40 rounded-xl text-red-300 text-sm flex items-center gap-2">
          <AlertCircle className="w-5 h-5 text-red-400 shrink-0" />
          {error}
        </div>
      )}

      {!playingGame && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div className="bg-zinc-900/80 border border-zinc-800 rounded-2xl p-6 shadow-xl space-y-4 flex flex-col justify-between">
            <div>
              <div className="w-12 h-12 rounded-xl bg-amber-500/10 text-amber-400 flex items-center justify-center mb-4 border border-amber-500/20">
                <Trophy className="w-6 h-6" />
              </div>
              <h3 className="text-xl font-bold text-white mb-2">/topgame Challenge</h3>
              <p className="text-zinc-400 text-sm">Record your community /topgame session and claim verified Arena XP rewards.</p>
            </div>
            <button
              onClick={() => {
                setPlayingGame('topgame');
                setScore(Math.floor(Math.random() * 15) + 10);
              }}
              className="w-full py-3 bg-amber-500 hover:bg-amber-400 text-black font-bold rounded-xl transition shadow-lg shadow-amber-500/20"
            >
              Play /topgame
            </button>
          </div>

          <div className="bg-zinc-900/80 border border-zinc-800 rounded-2xl p-6 shadow-xl space-y-4 flex flex-col justify-between">
            <div>
              <div className="w-12 h-12 rounded-xl bg-indigo-500/10 text-indigo-400 flex items-center justify-center mb-4 border border-indigo-500/20">
                <Gamepad2 className="w-6 h-6" />
              </div>
              <h3 className="text-xl font-bold text-white mb-2">Telegram Hangman</h3>
              <p className="text-zinc-400 text-sm">Guess the secret Telegram term letter by letter before mistakes run out.</p>
            </div>
            <button
              onClick={() => {
                setPlayingGame('hangman');
                setGuessedLetters([]);
                setMistakes(0);
              }}
              className="w-full py-3 bg-indigo-600 hover:bg-indigo-500 text-white font-bold rounded-xl transition shadow-lg shadow-indigo-600/20"
            >
              Play Hangman
            </button>
          </div>
        </div>
      )}

      {playingGame === 'topgame' && (
        <div className="bg-zinc-900/90 border border-amber-500/40 rounded-2xl p-8 text-center space-y-6 shadow-2xl">
          <h2 className="text-2xl font-black text-white">/topgame Session Active</h2>
          <p className="text-zinc-400 text-sm">
            Target Score Achieved: <strong className="text-amber-400 text-xl tabular-nums">{score}</strong>
          </p>
          <button
            onClick={() => submitGameScore('topgame', score)}
            disabled={loading}
            className="px-8 py-3 bg-amber-500 hover:bg-amber-400 text-black font-bold rounded-xl transition shadow-lg shadow-amber-500/20"
          >
            {loading ? 'Submitting...' : 'Claim Game XP Reward'}
          </button>
        </div>
      )}

      {playingGame === 'hangman' && (
        <div className="bg-zinc-900/90 border border-indigo-500/40 rounded-2xl p-8 text-center space-y-6 shadow-2xl">
          <h2 className="text-2xl font-black text-white">Telegram Hangman</h2>
          <p className="text-3xl font-mono tracking-widest text-indigo-400 my-4">{displayWord}</p>
          <p className="text-xs text-zinc-400">Mistakes: {mistakes} / 5</p>

          <div className="flex flex-wrap justify-center gap-2 max-w-md mx-auto pt-4">
            {'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((letter) => {
              const guessed = guessedLetters.includes(letter);
              return (
                <button
                  key={letter}
                  onClick={() => handleGuess(letter)}
                  disabled={guessed}
                  className={`w-10 h-10 rounded-lg font-bold text-sm transition ${
                    guessed ? 'bg-zinc-800 text-zinc-600 cursor-not-allowed' : 'bg-zinc-800 hover:bg-indigo-600 text-white'
                  }`}
                >
                  {letter}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
