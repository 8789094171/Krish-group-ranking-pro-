import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  ArrowRight,
  Clock,
  Flame,
  RefreshCw,
  Users,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { apiRequest } from '../lib/api';
import type { LiveOverviewPayload } from '../types/api';

interface TodayActivityPageProps {
  onSelectGroup: (groupId: number) => void;
  onSelectUser: (telegramUserId: string) => void;
}

export const TodayActivityPage: React.FC<TodayActivityPageProps> = ({
  onSelectGroup,
  onSelectUser,
}) => {
  const [overview, setOverview] = useState<LiveOverviewPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadToday = useCallback(async (force = false) => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<LiveOverviewPayload>(
        force ? '/api/live/overview?refresh=true' : '/api/live/overview'
      );
      setOverview(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to load today's activity.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadToday(false);
  }, [loadToday]);

  if (loading && !overview) {
    return <div className="glass-panel h-72 skeleton-shimmer rounded-2xl" />;
  }

  if (error && !overview) {
    return (
      <div className="glass-panel rounded-2xl border border-rose-500/35 p-6 text-xs text-rose-200">
        {error}
      </div>
    );
  }

  const today = overview?.todayActivity;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="font-mono text-xs font-bold tracking-wider text-amber-300 uppercase">
            ୨୧ KRISH GROUP ୨୧ · UTC {today?.scoreDate}
          </p>
          <h1 className="font-display text-2xl font-bold text-white sm:text-3xl">
            Today&apos;s Telegram Activity
          </h1>
          <p className="mt-0.5 text-xs text-slate-400">
            Live message volume, active groups, active members, and verified event feed for today.
          </p>
        </div>

        <button
          type="button"
          onClick={() => loadToday(true)}
          className="glass-btn-secondary inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh Today
        </button>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3 tabular-nums">
        <div className="glass-card-3d rounded-2xl p-5">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Messages Today</span>
            <Flame className="h-4 w-4 text-amber-400" />
          </div>
          <p className="mt-2 font-display text-3xl font-bold text-amber-300">
            {(today?.messagesToday ?? 0).toLocaleString()}
          </p>
        </div>
        <div className="glass-card-3d rounded-2xl p-5">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Active Groups Today</span>
            <Activity className="h-4 w-4 text-sky-400" />
          </div>
          <p className="mt-2 font-display text-3xl font-bold text-sky-300">
            {(today?.activeGroupsToday ?? 0).toLocaleString()}
          </p>
        </div>
        <div className="glass-card-3d rounded-2xl p-5">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Active Users Today</span>
            <Users className="h-4 w-4 text-emerald-400" />
          </div>
          <p className="mt-2 font-display text-3xl font-bold text-emerald-300">
            {(today?.activeUsersToday ?? 0).toLocaleString()}
          </p>
        </div>
      </div>

      {/* Hourly Activity Chart */}
      <section className="glass-panel rounded-2xl p-5 sm:p-6">
        <h2 className="mb-4 font-display text-base font-bold text-white">
          Hourly Message Velocity (UTC Today)
        </h2>
        {!today?.hourlyBreakdown || today.hourlyBreakdown.length === 0 ? (
          <p className="py-10 text-center text-xs text-slate-400">
            No accepted message events recorded yet for today ({today?.scoreDate}).
          </p>
        ) : (
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={today.hourlyBreakdown}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(148, 163, 184, 0.14)" />
                <XAxis dataKey="hour" stroke="#94a3b8" tick={{ fontSize: 11 }} />
                <YAxis stroke="#94a3b8" tick={{ fontSize: 11 }} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#081024',
                    border: '1px solid rgba(56, 189, 248, 0.3)',
                    borderRadius: '12px',
                    fontSize: '12px',
                  }}
                />
                <Bar dataKey="messages" name="Messages" fill="#38bdf8" radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </section>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Top Groups Today */}
        <section className="glass-panel rounded-2xl p-5">
          <h2 className="mb-4 font-display text-base font-bold text-white">
            Most Active Groups Today
          </h2>
          {!today?.topGroupsToday || today.topGroupsToday.length === 0 ? (
            <p className="py-8 text-center text-xs text-slate-400">
              No group scores logged yet today.
            </p>
          ) : (
            <div className="divide-y divide-white/[0.06] tabular-nums">
              {today.topGroupsToday.map((g, idx) => (
                <button
                  key={g.id}
                  type="button"
                  onClick={() => onSelectGroup(g.id)}
                  className="flex w-full items-center justify-between gap-3 py-3 text-left hover:bg-sky-500/[0.05]"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-white">
                      #{idx + 1} · {g.title}
                    </p>
                    <p className="font-mono text-[11px] text-slate-400">
                      {g.activeParticipantsToday.toLocaleString()} active · {g.memberCount.toLocaleString()} members
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0 text-right font-mono">
                    <div>
                      <p className="text-xs font-bold text-amber-300">
                        {g.messagesToday.toLocaleString()} msgs
                      </p>
                      <p className="text-[10px] text-sky-300">{g.scoreToday.toFixed(1)} pts</p>
                    </div>
                    <ArrowRight className="h-3.5 w-3.5 text-slate-500" />
                  </div>
                </button>
              ))}
            </div>
          )}
        </section>

        {/* Active Users Today */}
        <section className="glass-panel rounded-2xl p-5">
          <h2 className="mb-4 font-display text-base font-bold text-white">
            Active Users Today
          </h2>
          {!today?.topUsersToday || today.topUsersToday.length === 0 ? (
            <p className="py-8 text-center text-xs text-slate-400">
              No user activity recorded yet today.
            </p>
          ) : (
            <div className="divide-y divide-white/[0.06] tabular-nums">
              {today.topUsersToday.map((u) => (
                <button
                  key={u.telegramUserId}
                  type="button"
                  onClick={() => onSelectUser(u.telegramUserId)}
                  className="flex w-full items-center justify-between gap-3 py-3 text-left hover:bg-sky-500/[0.05]"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-white">{u.displayName}</p>
                    <p className="truncate font-mono text-[11px] text-slate-400">
                      {u.username ? `@${u.username}` : `ID ${u.telegramUserId}`}
                      {u.primaryGroupTitle ? ` · ${u.primaryGroupTitle}` : ''}
                    </p>
                  </div>
                  <div className="shrink-0 text-right font-mono">
                    <p className="text-xs font-bold text-sky-300">Lv.{u.level}</p>
                    <p className="text-[10px] text-amber-300">
                      {u.rankingScore.toLocaleString()} score
                    </p>
                  </div>
                </button>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Recent Verified Events Stream */}
      <section className="glass-panel rounded-2xl p-5">
        <div className="mb-3 flex items-center gap-2">
          <Clock className="h-4.5 w-4.5 text-sky-400" />
          <h2 className="font-display text-base font-bold text-white">
            Recent Verified Activity Stream
          </h2>
        </div>
        {!today?.recentEvents || today.recentEvents.length === 0 ? (
          <p className="text-xs text-slate-400">No recent verified events available.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-sky-400/20 text-[11px] text-slate-400 uppercase">
                  <th className="py-2.5 pr-3">Group</th>
                  <th className="px-3 py-2.5">Event</th>
                  <th className="px-3 py-2.5 text-right">Points</th>
                  <th className="py-2.5 pl-3 text-right">Timestamp</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06] tabular-nums">
                {today.recentEvents.map((ev) => (
                  <tr
                    key={ev.id}
                    onClick={() => onSelectGroup(ev.groupId)}
                    className="cursor-pointer hover:bg-sky-500/[0.05]"
                  >
                    <td className="py-2.5 pr-3 font-semibold text-white">{ev.groupTitle}</td>
                    <td className="px-3 py-2.5 font-mono text-sky-300">{ev.eventType}</td>
                    <td className="px-3 py-2.5 text-right font-mono font-bold text-amber-300">
                      +{ev.pointsAwarded.toFixed(2)}
                    </td>
                    <td className="py-2.5 pl-3 text-right font-mono text-slate-400">
                      {new Date(ev.eventTimestamp).toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};
