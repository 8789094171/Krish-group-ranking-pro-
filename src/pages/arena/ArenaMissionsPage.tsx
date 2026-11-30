import React, { useEffect, useState } from 'react';
import { Target, CheckCircle2, Award, Zap, AlertCircle } from 'lucide-react';

interface Mission {
  key: string;
  label: string;
  desc: string;
  target: number;
  reward: number;
  progress: number;
  completed: boolean;
  claimed: boolean;
}

export function ArenaMissionsPage() {
  const [missions, setMissions] = useState<Mission[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [claimingKey, setClaimingKey] = useState<string | null>(null);

  async function loadMissions() {
    try {
      const res = await fetch('/api/arena/missions');
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to load missions');
      setMissions(json.missions || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error loading missions');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadMissions();
  }, []);

  async function handleClaim(key: string) {
    setClaimingKey(key);
    setError('');
    try {
      const res = await fetch(`/api/arena/missions/${key}/claim`, { method: 'POST' });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to claim reward');
      await loadMissions();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to claim reward');
    } finally {
      setClaimingKey(null);
    }
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-[50vh]">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-amber-400"></div>
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-4xl mx-auto pb-12">
      <div className="bg-gradient-to-r from-zinc-900 to-black border border-amber-500/30 rounded-2xl p-6 md:p-8">
        <div className="flex items-center gap-4">
          <div className="w-14 h-14 rounded-2xl bg-amber-500/10 border border-amber-500/30 flex items-center justify-center text-amber-400">
            <Target className="w-8 h-8" />
          </div>
          <div>
            <h1 className="text-2xl md:text-3xl font-black text-white">Daily & Weekly Missions</h1>
            <p className="text-zinc-400 text-sm mt-1">Complete active goals in Telegram groups and claim bonus XP rewards.</p>
          </div>
        </div>
      </div>

      {error && (
        <div className="p-4 bg-red-950/40 border border-red-500/40 rounded-xl text-red-300 text-sm flex items-center gap-2">
          <AlertCircle className="w-5 h-5 text-red-400 shrink-0" />
          {error}
        </div>
      )}

      <div className="space-y-4">
        {missions.map((m) => {
          const progressPct = Math.min(100, Math.round((m.progress / m.target) * 100));
          return (
            <div
              key={m.key}
              className="bg-zinc-900/80 border border-zinc-800 rounded-2xl p-6 shadow-xl flex flex-col md:flex-row items-start md:items-center justify-between gap-6"
            >
              <div className="space-y-2 flex-1">
                <div className="flex items-center gap-3">
                  <h3 className="text-lg font-bold text-white">{m.label}</h3>
                  <span className="bg-amber-500/20 text-amber-400 text-xs font-bold px-2.5 py-0.5 rounded-full border border-amber-500/30 flex items-center gap-1">
                    <Zap className="w-3.5 h-3.5" /> +{m.reward} XP
                  </span>
                </div>
                <p className="text-zinc-400 text-sm">{m.desc}</p>

                <div className="w-full bg-zinc-950 h-2.5 rounded-full overflow-hidden border border-zinc-800 max-w-xl">
                  <div
                    className="bg-gradient-to-r from-amber-500 to-yellow-300 h-full rounded-full transition-all duration-500"
                    style={{ width: `${progressPct}%` }}
                  ></div>
                </div>
                <p className="text-xs text-zinc-500 font-medium">
                  Progress: {m.progress} / {m.target} ({progressPct}%)
                </p>
              </div>

              <div className="shrink-0 w-full md:w-auto">
                {m.claimed ? (
                  <button
                    disabled
                    className="w-full md:w-auto flex items-center justify-center gap-2 px-6 py-2.5 bg-zinc-800 text-zinc-400 rounded-xl font-bold text-sm cursor-not-allowed border border-zinc-700"
                  >
                    <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                    Claimed
                  </button>
                ) : m.completed ? (
                  <button
                    onClick={() => handleClaim(m.key)}
                    disabled={claimingKey === m.key}
                    className="w-full md:w-auto flex items-center justify-center gap-2 px-6 py-2.5 bg-amber-500 hover:bg-amber-400 text-black rounded-xl font-bold text-sm transition shadow-lg shadow-amber-500/20"
                  >
                    {claimingKey === m.key ? (
                      <span className="animate-spin w-4 h-4 border-2 border-black border-t-transparent rounded-full"></span>
                    ) : (
                      <Award className="w-4 h-4" />
                    )}
                    Claim Reward
                  </button>
                ) : (
                  <button
                    disabled
                    className="w-full md:w-auto px-6 py-2.5 bg-zinc-800 text-zinc-500 rounded-xl font-semibold text-sm cursor-not-allowed border border-zinc-800"
                  >
                    In Progress
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
