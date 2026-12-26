import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowRight,
  RefreshCw,
  Sparkles,
  Trophy,
  Users,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import type { LiveAiRecapPayload } from '../types/api';

interface AiActivityRecapsPageProps {
  onSelectGroup: (groupId: number) => void;
  onSelectUser: (telegramUserId: string) => void;
}

export const AiActivityRecapsPage: React.FC<AiActivityRecapsPageProps> = ({
  onSelectGroup,
  onSelectUser,
}) => {
  const [data, setData] = useState<LiveAiRecapPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadRecap = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<LiveAiRecapPayload>('/api/live/ai-recap');
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load AI activity recap.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadRecap();
  }, [loadRecap]);

  const handleGenerate = async () => {
    setGenerating(true);
    setError(null);
    try {
      const res = await apiRequest<LiveAiRecapPayload>('/api/live/ai-recap', {
        method: 'POST',
      });
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to refresh AI recap.');
    } finally {
      setGenerating(false);
    }
  };

  if (loading && !data) {
    return <div className="glass-panel h-72 skeleton-shimmer rounded-2xl" />;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="font-mono text-xs font-bold tracking-wider text-sky-300 uppercase">
            ୨୧ KRISH GROUP ୨୧ · AI Activity Intelligence
          </p>
          <h1 className="font-display text-2xl font-bold text-white sm:text-3xl">
            AI Activity Recaps
          </h1>
          <p className="mt-0.5 text-xs text-slate-400">
            Executive community briefings grounded strictly in live PostgreSQL leaderboard records.
          </p>
        </div>

        <button
          type="button"
          disabled={generating}
          onClick={handleGenerate}
          className="glass-btn-primary inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-xs font-bold disabled:opacity-60"
        >
          {generating ? (
            <RefreshCw className="h-4 w-4 animate-spin" />
          ) : (
            <Sparkles className="h-4 w-4" />
          )}
          {generating ? 'Synthesizing Recap…' : 'Generate Fresh AI Recap'}
        </button>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 p-4 text-xs text-rose-200">
          {error}
        </div>
      )}

      {data && (
        <>
          {/* Main Narrative Card */}
          <section className="glass-panel rounded-2xl border border-amber-400/30 p-6">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
              <span className="text-amber-300 font-bold">
                {data.source === 'generated' && data.model
                  ? `GEMINI BRIEFING · ${data.model}`
                  : 'VERIFIED DATABASE BRIEFING'}
              </span>
              <span className="text-slate-400">
                Updated {new Date(data.generatedAt).toLocaleString()}
              </span>
            </div>
            <p className="text-base leading-relaxed text-white">{data.narrative}</p>

            <div className="mt-5 grid grid-cols-2 gap-3 border-t border-white/10 pt-4 sm:grid-cols-4 tabular-nums">
              <div>
                <p className="text-[11px] text-slate-400">Active Groups</p>
                <p className="font-display text-xl font-bold text-sky-300">
                  {data.snapshot.activeGroups.toLocaleString()}
                </p>
              </div>
              <div>
                <p className="text-[11px] text-slate-400">Messages Today</p>
                <p className="font-display text-xl font-bold text-amber-300">
                  {data.snapshot.messagesToday.toLocaleString()}
                </p>
              </div>
              <div>
                <p className="text-[11px] text-slate-400">Messages This Week</p>
                <p className="font-display text-xl font-bold text-white">
                  {data.snapshot.messagesThisWeek.toLocaleString()}
                </p>
              </div>
              <div>
                <p className="text-[11px] text-slate-400">Total Messages</p>
                <p className="font-display text-xl font-bold text-emerald-300">
                  {data.snapshot.totalMessages.toLocaleString()}
                </p>
              </div>
            </div>
          </section>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            {/* Top Groups Highlight */}
            <section className="glass-panel rounded-2xl p-5">
              <div className="mb-3 flex items-center gap-2">
                <Trophy className="h-4.5 w-4.5 text-amber-400" />
                <h2 className="font-display text-base font-bold text-white">
                  Leading Groups in Recap
                </h2>
              </div>
              <div className="divide-y divide-white/[0.06] tabular-nums">
                {data.topGroups.map((g) => (
                  <button
                    key={g.id}
                    type="button"
                    onClick={() => onSelectGroup(g.id)}
                    className="flex w-full items-center justify-between gap-3 py-3 text-left hover:bg-sky-500/[0.05]"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-white">
                        #{g.rank} · {g.title}
                      </p>
                      <p className="font-mono text-[11px] text-slate-400">
                        {g.memberCount.toLocaleString()} members · {g.messagesThisWeek.toLocaleString()} msgs/wk
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0 font-mono text-xs font-bold text-amber-300">
                      {g.activityScore.toFixed(1)} pts
                      <ArrowRight className="h-3.5 w-3.5 text-slate-500" />
                    </div>
                  </button>
                ))}
              </div>
            </section>

            {/* Top Users Highlight */}
            <section className="glass-panel rounded-2xl p-5">
              <div className="mb-3 flex items-center gap-2">
                <Users className="h-4.5 w-4.5 text-sky-400" />
                <h2 className="font-display text-base font-bold text-white">
                  Top Members in Recap
                </h2>
              </div>
              <div className="divide-y divide-white/[0.06] tabular-nums">
                {data.topUsers.map((u) => (
                  <button
                    key={u.telegramUserId}
                    type="button"
                    onClick={() => onSelectUser(u.telegramUserId)}
                    className="flex w-full items-center justify-between gap-3 py-3 text-left hover:bg-sky-500/[0.05]"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-white">
                        #{u.rank} · {u.displayName}
                      </p>
                      <p className="truncate font-mono text-[11px] text-slate-400">
                        Lv.{u.level} · {u.messages.toLocaleString()} msgs · {u.xp.toLocaleString()} XP
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0 font-mono text-xs font-bold text-sky-300">
                      {u.rankingScore.toLocaleString()} score
                      <ArrowRight className="h-3.5 w-3.5 text-slate-500" />
                    </div>
                  </button>
                ))}
              </div>
            </section>
          </div>
        </>
      )}
    </div>
  );
};
