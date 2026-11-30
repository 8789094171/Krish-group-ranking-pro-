import React, { useEffect, useState } from 'react';
import { Award, Flame, Sparkles, Star, Trophy, Zap, Users } from 'lucide-react';
import { apiRequest } from '../lib/api';
import type { LeaderboardEntry } from '../types/api';

export const XpLevelsPage: React.FC<{ onSelectGroup: (id: number) => void }> = ({ onSelectGroup }) => {
  const [entries, setEntries] = useState<LeaderboardEntry[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    apiRequest<{ entries: LeaderboardEntry[] }>('/api/leaderboard?period=all_time&sort=score')
      .then((res) => setEntries(res.entries || []))
      .catch(() => setEntries([]))
      .finally(() => setLoading(false));
  }, []);

  return (
    <div className="space-y-6">
      <div className="rounded-3xl border border-amber-400/25 bg-[#08090D] p-6 sm:p-8 text-white shadow-[0_24px_60px_-28px_rgba(139,92,246,0.35)]">
        <p className="font-mono text-[11px] font-bold tracking-[0.2em] text-amber-400 uppercase">
          KRISH GROUP RANKING PRO · XP &amp; LEVELS
        </p>
        <h1 className="mt-1 font-display text-2xl font-bold tracking-tight text-white sm:text-3xl">
          XP &amp; Level Progression Tiers
        </h1>
        <p className="mt-2 max-w-2xl text-xs leading-relaxed text-slate-300">
          Earn experience points (XP) and unlock elite tier titles for verified activity in your Telegram groups. All levels are calculated server-side from genuine message activity.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {[
          { level: 'Level 1-2', title: '🌱 Rookie / Rising Member', xp: '0 - 500 XP', color: 'text-slate-300' },
          { level: 'Level 3', title: '🥈 Active Regular', xp: '501 - 1,500 XP', color: 'text-amber-400' },
          { level: 'Level 4-5', title: '🥇 Group Pro Legend', xp: '1,501 - 5,000 XP', color: 'text-violet-400' },
          { level: 'Level 6+', title: '👑 Krish Pro Grandmaster', xp: '5,000+ XP', color: 'text-amber-300' },
        ].map((tier, idx) => (
          <div key={idx} className="rounded-2xl border border-white/10 bg-[#111525] p-5">
            <span className={`font-mono text-xs font-bold ${tier.color}`}>{tier.level}</span>
            <p className="mt-2 font-display text-base font-bold text-white">{tier.title}</p>
            <p className="mt-1 font-mono text-[11px] text-slate-400 tabular-nums">{tier.xp}</p>
          </div>
        ))}
      </div>

      <div className="rounded-3xl border border-white/10 bg-[#08090D] p-6">
        <h2 className="mb-4 font-display text-base font-bold text-white">Top XP Group Standings</h2>
        {loading ? (
          <p className="text-xs text-slate-400">Loading XP standings...</p>
        ) : entries.length === 0 ? (
          <p className="text-xs text-slate-400">No group XP records available yet.</p>
        ) : (
          <div className="divide-y divide-white/8">
            {entries.slice(0, 10).map((g) => (
              <div
                key={g.id}
                onClick={() => onSelectGroup(g.id)}
                className="flex items-center justify-between py-3 cursor-pointer hover:bg-white/[0.03] transition"
              >
                <div>
                  <p className="font-semibold text-white">{g.title}</p>
                  <p className="font-mono text-xs text-slate-400">
                    Level {g.level ?? 1} · {g.memberCount.toLocaleString()} members
                  </p>
                </div>
                <div className="text-right font-mono text-xs font-bold text-amber-400 tabular-nums">
                  {(g.xp ?? 0).toLocaleString()} XP
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
