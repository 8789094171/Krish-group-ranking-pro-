import React, { useEffect, useState } from 'react';
import { Trophy, CheckCircle2, Lock, Award } from 'lucide-react';

interface Achievement {
  key: string;
  title: string;
  desc: string;
  target: number;
  progress: number;
  unlocked: boolean;
  unlockedAt: string | null;
}

export function TrophyCasePage() {
  const [achievements, setAchievements] = useState<Achievement[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    async function load() {
      try {
        const res = await fetch('/api/arena/achievements');
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || 'Failed to load achievements');
        setAchievements(json.achievements || []);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Error loading trophy case');
      } finally {
        setLoading(false);
      }
    }
    load();
  }, []);

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-[50vh]">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-yellow-400"></div>
      </div>
    );
  }

  const unlockedCount = achievements.filter((a) => a.unlocked).length;

  return (
    <div className="space-y-6 max-w-5xl mx-auto pb-12">
      <div className="bg-gradient-to-r from-zinc-900 to-black border border-yellow-500/30 rounded-2xl p-6 md:p-8 flex items-center justify-between">
        <div className="flex items-center gap-4">
          <div className="w-14 h-14 rounded-2xl bg-yellow-500/10 border border-yellow-500/30 flex items-center justify-center text-yellow-400">
            <Trophy className="w-8 h-8" />
          </div>
          <div>
            <h1 className="text-2xl md:text-3xl font-black text-white">Trophy Case & Achievements</h1>
            <p className="text-zinc-400 text-sm mt-1">Unlock milestone badges and showcase your legacy across Telegram groups.</p>
          </div>
        </div>
        <div className="hidden sm:block text-right">
          <span className="text-2xl font-black text-yellow-400">{unlockedCount} / {achievements.length}</span>
          <p className="text-xs text-zinc-400 uppercase tracking-wider font-semibold">Unlocked</p>
        </div>
      </div>

      {error && <p className="text-red-400 text-sm">{error}</p>}

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
        {achievements.map((item) => {
          const progressPct = Math.min(100, Math.round((item.progress / item.target) * 100));
          return (
            <div
              key={item.key}
              className={`rounded-2xl p-6 border transition shadow-xl flex flex-col justify-between ${
                item.unlocked
                  ? 'bg-gradient-to-b from-zinc-900 to-zinc-950 border-yellow-500/40 shadow-yellow-500/5'
                  : 'bg-zinc-900/50 border-zinc-800/80 opacity-80'
              }`}
            >
              <div>
                <div className="flex items-center justify-between mb-4">
                  <div
                    className={`w-12 h-12 rounded-xl flex items-center justify-center border ${
                      item.unlocked
                        ? 'bg-yellow-500/10 text-yellow-400 border-yellow-500/30 shadow-lg shadow-yellow-500/20'
                        : 'bg-zinc-800 text-zinc-500 border-zinc-700'
                    }`}
                  >
                    {item.unlocked ? <Award className="w-6 h-6" /> : <Lock className="w-5 h-5" />}
                  </div>
                  {item.unlocked ? (
                    <span className="flex items-center gap-1 text-xs font-bold text-yellow-400 bg-yellow-500/10 px-2.5 py-1 rounded-full border border-yellow-500/20">
                      <CheckCircle2 className="w-3.5 h-3.5" /> Unlocked
                    </span>
                  ) : (
                    <span className="text-xs font-medium text-zinc-500">Locked</span>
                  )}
                </div>

                <h3 className="text-lg font-bold text-white mb-1">{item.title}</h3>
                <p className="text-zinc-400 text-sm mb-6">{item.desc}</p>
              </div>

              <div className="space-y-2 pt-4 border-t border-zinc-800/80">
                <div className="flex justify-between text-xs font-medium">
                  <span className="text-zinc-400">Progress</span>
                  <span className={item.unlocked ? 'text-yellow-400 font-bold' : 'text-zinc-300'}>
                    {item.progress} / {item.target} ({progressPct}%)
                  </span>
                </div>
                <div className="w-full bg-zinc-950 h-2 rounded-full overflow-hidden border border-zinc-800">
                  <div
                    className={`h-full rounded-full transition-all duration-500 ${
                      item.unlocked ? 'bg-gradient-to-r from-yellow-500 to-amber-300' : 'bg-zinc-600'
                    }`}
                    style={{ width: `${progressPct}%` }}
                  ></div>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
