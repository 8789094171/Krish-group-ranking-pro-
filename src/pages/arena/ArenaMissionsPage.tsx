import React, { useCallback, useEffect, useState } from 'react';
import { Target, CheckCircle2, Award, Zap, AlertCircle, Coins, LogIn } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { apiRequest } from '../../lib/api';

interface Mission {
  key: string;
  label: string;
  desc: string;
  target: number;
  reward: number;
  rewardCoins?: number;
  progress: number;
  completed: boolean;
  claimed: boolean;
}

export function ArenaMissionsPage() {
  const { user, loading: authLoading, getIdToken } = useAuth();
  const [missions, setMissions] = useState<Mission[]>([]);
  const [linkedTelegram, setLinkedTelegram] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [claimingKey, setClaimingKey] = useState<string | null>(null);

  const loadMissions = useCallback(async () => {
    if (!user) {
      setLoading(false);
      return;
    }
    try {
      const token = await getIdToken();
      const json = await apiRequest<{ ok: boolean; linkedTelegram?: boolean; missions: Mission[] }>(
        '/api/arena/missions',
        { token }
      );
      setMissions(json.missions || []);
      setLinkedTelegram(json.linkedTelegram !== false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error loading missions');
    } finally {
      setLoading(false);
    }
  }, [user, getIdToken]);

  useEffect(() => {
    if (!authLoading) {
      void loadMissions();
    }
  }, [authLoading, loadMissions]);

  async function handleClaim(key: string) {
    if (!user) return;
    setClaimingKey(key);
    setError('');
    try {
      const token = await getIdToken();
      await apiRequest(`/api/arena/missions/${encodeURIComponent(key)}/claim`, {
        method: 'POST',
        token,
      });
      await loadMissions();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to claim reward');
    } finally {
      setClaimingKey(null);
    }
  }

  function navigateTo(path: string) {
    window.history.pushState({}, '', path);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }

  if (authLoading || loading) {
    return (
      <div className="flex items-center justify-center min-h-[50vh]">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-amber-400"></div>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="max-w-lg mx-auto my-8 rounded-2xl bg-zinc-900/90 border border-amber-500/30 p-8 text-center space-y-4">
        <Target className="w-10 h-10 text-amber-400 mx-auto" />
        <h2 className="text-xl font-bold text-white">Sign In Required</h2>
        <p className="text-sm text-zinc-400">Sign in to view your live daily & weekly missions and claim XP rewards.</p>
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
      <div className="bg-gradient-to-r from-zinc-900 to-black border border-amber-500/30 rounded-2xl p-6 md:p-8">
        <div className="flex items-center gap-4">
          <div className="w-14 h-14 rounded-2xl bg-amber-500/10 border border-amber-500/30 flex items-center justify-center text-amber-400">
            <Target className="w-8 h-8" />
          </div>
          <div>
            <h1 className="text-2xl md:text-3xl font-black text-white">Daily & Weekly Missions</h1>
            <p className="text-zinc-400 text-sm mt-1">
              Progress syncs automatically from verified Telegram group activity. Rewards have duplicate-claim protection.
            </p>
          </div>
        </div>
      </div>

      {!linkedTelegram && (
        <div className="p-4 bg-amber-950/30 border border-amber-500/35 rounded-xl text-amber-200 text-xs">
          Your web account does not have a Telegram User ID linked yet. Visit Account Settings to link your Telegram ID and sync live Telegram message counts.
        </div>
      )}

      {error && (
        <div className="p-4 bg-red-950/40 border border-red-500/40 rounded-xl text-red-300 text-sm flex items-center gap-2">
          <AlertCircle className="w-5 h-5 text-red-400 shrink-0" />
          {error}
        </div>
      )}

      <div className="space-y-4">
        {missions.map((m) => {
          const progressPct = m.target > 0 ? Math.min(100, Math.round((m.progress / m.target) * 100)) : 0;
          return (
            <div
              key={m.key}
              className="bg-zinc-900/80 border border-zinc-800 rounded-2xl p-6 shadow-xl flex flex-col md:flex-row items-start md:items-center justify-between gap-6"
            >
              <div className="space-y-2 flex-1">
                <div className="flex flex-wrap items-center gap-2.5">
                  <h3 className="text-lg font-bold text-white">{m.label}</h3>
                  <span className="bg-amber-500/15 text-amber-400 text-xs font-bold px-2.5 py-0.5 rounded-md border border-amber-500/30 inline-flex items-center gap-1 tabular-nums">
                    <Zap className="w-3.5 h-3.5" /> +{m.reward} XP
                  </span>
                  {Boolean(m.rewardCoins) && (
                    <span className="bg-emerald-500/15 text-emerald-300 text-xs font-bold px-2.5 py-0.5 rounded-md border border-emerald-500/30 inline-flex items-center gap-1 tabular-nums">
                      <Coins className="w-3.5 h-3.5" /> +{m.rewardCoins} Coins
                    </span>
                  )}
                </div>
                <p className="text-zinc-400 text-sm">{m.desc}</p>

                <div className="w-full bg-zinc-950 h-2.5 rounded-full overflow-hidden border border-zinc-800 max-w-xl">
                  <div
                    className="bg-gradient-to-r from-amber-500 to-yellow-300 h-full rounded-full transition-all duration-500"
                    style={{ width: `${progressPct}%` }}
                  ></div>
                </div>
                <p className="text-xs text-zinc-500 font-medium tabular-nums">
                  Progress: {m.progress.toLocaleString()} / {m.target.toLocaleString()} ({progressPct}%)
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
