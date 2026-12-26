import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  BarChart3,
  Database,
  Flame,
  Globe,
  RefreshCw,
  ShieldCheck,
  Users,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { apiRequest } from '../lib/api';
import { listFirestoreVerifiedGroups } from '../lib/firestore-groups';
import type { LiveGlobalStatsPayload } from '../types/api';

export const GlobalStatsPage: React.FC = () => {
  const [data, setData] = useState<LiveGlobalStatsPayload | null>(null);
  const [firestoreCount, setFirestoreCount] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadStats = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [pgStats, fsGroups] = await Promise.all([
        apiRequest<LiveGlobalStatsPayload>('/api/live/global-stats'),
        listFirestoreVerifiedGroups().catch(() => null),
      ]);
      setData(pgStats);
      setFirestoreCount(Array.isArray(fsGroups) ? fsGroups.length : null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load global statistics.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadStats();
  }, [loadStats]);

  if (loading && !data) {
    return <div className="glass-panel h-72 skeleton-shimmer rounded-2xl" />;
  }

  if (error && !data) {
    return (
      <div className="glass-panel rounded-2xl border border-rose-500/35 p-6 text-xs text-rose-200">
        {error}
      </div>
    );
  }

  const t = data?.totals;

  const statItems = [
    { label: 'Registered Groups', value: t?.registeredGroups ?? 0, accent: 'text-sky-300' },
    { label: 'Active Groups', value: t?.activeGroups ?? 0, accent: 'text-emerald-300' },
    { label: 'Registered Users', value: t?.registeredUsers ?? 0, accent: 'text-amber-300' },
    { label: 'Active Users (7d)', value: t?.activeUsers ?? 0, accent: 'text-sky-300' },
    { label: 'Total Messages', value: t?.totalMessages ?? 0, accent: 'text-white' },
    { label: 'Messages Today', value: t?.messagesToday ?? 0, accent: 'text-amber-300' },
    { label: 'Messages This Week', value: t?.messagesThisWeek ?? 0, accent: 'text-sky-300' },
    { label: 'Messages This Month', value: t?.messagesThisMonth ?? 0, accent: 'text-white' },
    { label: 'Group Members Pool', value: t?.totalGroupMembers ?? 0, accent: 'text-emerald-300' },
    { label: 'Accepted Events', value: t?.acceptedEvents ?? 0, accent: 'text-sky-300' },
    { label: 'Spam Blocked Today', value: t?.spamBlockedToday ?? 0, accent: 'text-amber-300' },
    { label: 'Bot Commands Live', value: t?.totalCommands ?? 0, accent: 'text-amber-300' },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="font-mono text-xs font-bold tracking-wider text-amber-300 uppercase">
            ୨୧ KRISH GROUP ୨୧ · PostgreSQL &amp; Firebase Telemetry
          </p>
          <h1 className="font-display text-2xl font-bold text-white sm:text-3xl">
            Global Network Statistics
          </h1>
          <p className="mt-0.5 text-xs text-slate-400">
            Real database-backed counters across registered groups, active users, and verified message volume.
          </p>
        </div>

        <button
          type="button"
          onClick={loadStats}
          className="glass-btn-secondary inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh Stats
        </button>
      </div>

      {/* Stat Cards Grid */}
      <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-3 lg:grid-cols-4 tabular-nums">
        {statItems.map((item) => (
          <div key={item.label} className="glass-card-3d rounded-2xl p-4">
            <p className="text-[11px] font-medium text-slate-400">{item.label}</p>
            <p className={`mt-1.5 font-display text-2xl font-bold ${item.accent}`}>
              {item.value.toLocaleString()}
            </p>
          </div>
        ))}
      </div>

      {/* 14-Day Daily Message History */}
      <section className="glass-panel rounded-2xl p-5 sm:p-6">
        <div className="mb-4 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <BarChart3 className="h-5 w-5 text-sky-400" />
            <h2 className="font-display text-base font-bold text-white">
              14-Day Network Message &amp; Activity History
            </h2>
          </div>
          <span className="font-mono text-[11px] text-slate-400">
            Period: {data?.periods.scoreDate}
          </span>
        </div>

        {!data?.dailyHistory || data.dailyHistory.length === 0 ? (
          <p className="py-10 text-center text-xs text-slate-400">
            No multi-day daily history available yet.
          </p>
        ) : (
          <div className="h-72 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={data.dailyHistory}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(148, 163, 184, 0.14)" />
                <XAxis dataKey="date" stroke="#94a3b8" tick={{ fontSize: 11 }} />
                <YAxis stroke="#94a3b8" tick={{ fontSize: 11 }} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#081024',
                    border: '1px solid rgba(56, 189, 248, 0.35)',
                    borderRadius: '12px',
                    fontSize: '12px',
                  }}
                />
                <Area
                  type="monotone"
                  dataKey="messages"
                  name="Messages"
                  stroke="#38bdf8"
                  fill="rgba(56, 189, 248, 0.18)"
                  strokeWidth={2}
                />
                <Area
                  type="monotone"
                  dataKey="activeParticipants"
                  name="Active Users"
                  stroke="#f5c451"
                  fill="rgba(245, 196, 81, 0.12)"
                  strokeWidth={2}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        )}
      </section>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Regional Distribution */}
        <section className="glass-panel rounded-2xl p-5 sm:p-6 lg:col-span-7">
          <div className="mb-3 flex items-center gap-2">
            <Globe className="h-4.5 w-4.5 text-amber-400" />
            <h2 className="font-display text-base font-bold text-white">
              Community Distribution by Region
            </h2>
          </div>

          {!data?.regionBreakdown || data.regionBreakdown.length === 0 ? (
            <p className="text-xs text-slate-400">No regional distribution data available.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-sky-400/20 text-[11px] text-slate-400 uppercase">
                    <th className="py-2.5 pr-3">Region</th>
                    <th className="px-3 py-2.5 text-right">Groups</th>
                    <th className="px-3 py-2.5 text-right">Members</th>
                    <th className="py-2.5 pl-3 text-right">Score Sum</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.06] tabular-nums">
                  {data.regionBreakdown.map((r) => (
                    <tr key={r.region}>
                      <td className="py-2.5 pr-3 font-semibold text-white">{r.region}</td>
                      <td className="px-3 py-2.5 text-right font-mono text-sky-300">
                        {r.groupsCount.toLocaleString()}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono text-slate-200">
                        {r.membersCount.toLocaleString()}
                      </td>
                      <td className="py-2.5 pl-3 text-right font-mono font-bold text-amber-300">
                        {r.scoreSum.toFixed(1)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Data Sources Verification */}
        <section className="glass-panel flex flex-col justify-between rounded-2xl p-5 sm:p-6 lg:col-span-5">
          <div className="space-y-4">
            <div className="flex items-center gap-2">
              <Database className="h-4.5 w-4.5 text-sky-400" />
              <h2 className="font-display text-base font-bold text-white">
                Production Data Sources
              </h2>
            </div>

            <div className="space-y-2.5 text-xs">
              <div className="flex items-center justify-between rounded-xl border border-sky-400/20 bg-[#081024] p-3">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="h-4 w-4 text-emerald-400" />
                  <span className="font-semibold text-white">PostgreSQL Primary Store</span>
                </div>
                <span className="font-mono text-emerald-300 tabular-nums">
                  {(t?.registeredGroups ?? 0).toLocaleString()} groups
                </span>
              </div>

              <div className="flex items-center justify-between rounded-xl border border-sky-400/20 bg-[#081024] p-3">
                <div className="flex items-center gap-2">
                  <Users className="h-4 w-4 text-sky-400" />
                  <span className="font-semibold text-white">Firebase Firestore Mirror</span>
                </div>
                <span className="font-mono text-sky-300 tabular-nums">
                  {firestoreCount !== null
                    ? `${firestoreCount.toLocaleString()} synced docs`
                    : 'Connected'}
                </span>
              </div>

              <div className="flex items-center justify-between rounded-xl border border-sky-400/20 bg-[#081024] p-3">
                <div className="flex items-center gap-2">
                  <Activity className="h-4 w-4 text-amber-400" />
                  <span className="font-semibold text-white">Verified Broadcast Channels</span>
                </div>
                <span className="font-mono text-amber-300 tabular-nums">
                  {(t?.registeredChannels ?? 0).toLocaleString()} channels
                </span>
              </div>

              <div className="flex items-center justify-between rounded-xl border border-sky-400/20 bg-[#081024] p-3">
                <div className="flex items-center gap-2">
                  <Flame className="h-4 w-4 text-amber-400" />
                  <span className="font-semibold text-white">Rejected Anti-Spam Events</span>
                </div>
                <span className="font-mono text-slate-300 tabular-nums">
                  {(t?.rejectedEvents ?? 0).toLocaleString()} filtered
                </span>
              </div>
            </div>
          </div>

          <p className="mt-4 text-[11px] leading-relaxed text-slate-400">
            All counters shown on KRISH GROUP RANKING PRO are computed directly from live database queries with anti-spam validation enabled.
          </p>
        </section>
      </div>
    </div>
  );
};
