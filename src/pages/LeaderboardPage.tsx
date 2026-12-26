import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  GitCompare,
  Minus,
  Search,
  Trophy,
  Users,
  X,
} from 'lucide-react';
import { BOT_ADD_TO_GROUP_URL } from '../components/Layout';
import { apiRequest } from '../lib/api';
import type { GroupCompareItem, LiveGroupsResponse } from '../types/api';

interface LeaderboardPageProps {
  initialTier?: 'all' | 'top3' | 'top10' | 'top20' | 'top50' | 'top100';
  initialSearch?: string;
  onSelectGroup: (groupId: number) => void;
  onOpenConnect: () => void;
}

const PERIOD_OPTIONS: Array<{
  value: 'all_time' | 'daily' | 'weekly' | 'monthly';
  label: string;
}> = [
  { value: 'all_time', label: 'All-Time' },
  { value: 'daily', label: 'Daily' },
  { value: 'weekly', label: 'Weekly' },
  { value: 'monthly', label: 'Monthly' },
];

const SORT_OPTIONS: Array<{
  value: 'score' | 'today' | 'week' | 'members' | 'growth';
  label: string;
}> = [
  { value: 'score', label: 'Activity Score' },
  { value: 'week', label: 'Messages This Week' },
  { value: 'today', label: 'Messages Today' },
  { value: 'members', label: 'Member Count' },
  { value: 'growth', label: 'Net Member Growth' },
];

export const LeaderboardPage: React.FC<LeaderboardPageProps> = ({
  initialTier = 'all',
  initialSearch = '',
  onSelectGroup,
  onOpenConnect,
}) => {
  const [period, setPeriod] = useState<'all_time' | 'daily' | 'weekly' | 'monthly'>('all_time');
  const [tier, setTier] = useState<'all' | 'top3' | 'top10' | 'top20' | 'top50' | 'top100'>(
    initialTier
  );
  const [sort, setSort] = useState<'score' | 'today' | 'week' | 'members' | 'growth'>('score');
  const [country, setCountry] = useState('');
  const [search, setSearch] = useState(initialSearch);
  const [page, setPage] = useState(1);

  const [data, setData] = useState<LiveGroupsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Side-by-side Group Comparison
  const [compareIds, setCompareIds] = useState<number[]>([]);
  const [compareData, setCompareData] = useState<GroupCompareItem[] | null>(null);
  const [comparing, setComparing] = useState(false);

  useEffect(() => {
    setTier(initialTier);
    setPage(1);
  }, [initialTier]);

  useEffect(() => {
    setSearch(initialSearch);
    setPage(1);
  }, [initialSearch]);

  const resolvedPageSize =
    tier === 'top3' ? 3 : tier === 'top10' ? 10 : tier === 'top20' ? 20 : 15;

  const loadLeaderboard = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        period,
        sort,
        page: String(page),
        pageSize: String(resolvedPageSize),
      });
      if (country) params.set('country', country);
      if (search.trim()) params.set('search', search.trim());

      const res = await apiRequest<LiveGroupsResponse>(`/api/live/groups?${params.toString()}`);
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load group leaderboard.');
    } finally {
      setLoading(false);
    }
  }, [period, sort, country, search, page, resolvedPageSize]);

  useEffect(() => {
    const timer = setTimeout(() => {
      loadLeaderboard();
    }, 150);
    return () => clearTimeout(timer);
  }, [loadLeaderboard]);

  const toggleCompare = (groupId: number) => {
    setCompareIds((prev) => {
      if (prev.includes(groupId)) return prev.filter((id) => id !== groupId);
      if (prev.length >= 3) return [...prev.slice(1), groupId];
      return [...prev, groupId];
    });
  };

  const runCompare = async () => {
    if (compareIds.length < 2) return;
    setComparing(true);
    try {
      const res = await apiRequest<{ groups: GroupCompareItem[] }>(
        `/api/groups/compare?ids=${compareIds.join(',')}`
      );
      setCompareData(res.groups);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to compare selected groups.');
    } finally {
      setComparing(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="font-mono text-xs font-bold tracking-wider text-amber-300 uppercase">
            ୨୧ KRISH GROUP ୨୧ · Verified Group Leaderboard
          </p>
          <h1 className="font-display text-2xl font-bold text-white sm:text-3xl">
            Telegram Groups Leaderboard
          </h1>
          <p className="mt-0.5 text-xs text-slate-400 tabular-nums">
            {data
              ? `${data.totalCount.toLocaleString()} active verified groups · Period: ${data.periodKey}`
              : 'Loading verified Telegram group standings…'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {compareIds.length >= 2 && (
            <button
              type="button"
              onClick={runCompare}
              disabled={comparing}
              className="glass-btn-neon-blue inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold"
            >
              <GitCompare className="h-3.5 w-3.5" />
              {comparing ? 'Comparing…' : `Compare (${compareIds.length})`}
            </button>
          )}
          <button
            type="button"
            onClick={onOpenConnect}
            className="glass-btn-secondary inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold"
          >
            Connect Group ID
          </button>
          <a
            href={BOT_ADD_TO_GROUP_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="glass-btn-primary inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            ADD KRISH TO YOUR GROUP
          </a>
        </div>
      </div>

      {/* Filters & Search */}
      <div className="glass-panel space-y-3 rounded-2xl p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Period Tabs */}
          <div className="flex flex-wrap gap-1 rounded-xl border border-sky-400/20 bg-[#081024] p-1">
            {PERIOD_OPTIONS.map((p) => (
              <button
                key={p.value}
                type="button"
                onClick={() => {
                  setPeriod(p.value);
                  setPage(1);
                }}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                  period === p.value
                    ? 'bg-sky-500/25 text-amber-300'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>

          {/* View Cap */}
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                { value: 'all', label: 'Paginated (15/pg)' },
                { value: 'top10', label: 'Top 10' },
                { value: 'top20', label: 'Top 20' },
                { value: 'top50', label: 'Top 50' },
              ] as const
            ).map((t) => (
              <button
                key={t.value}
                type="button"
                onClick={() => {
                  setTier(t.value);
                  setPage(1);
                }}
                className={`rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                  tier === t.value
                    ? 'border-amber-400/60 bg-amber-400/15 text-amber-300'
                    : 'border-sky-400/20 bg-[#091228] text-slate-400 hover:text-white'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        {/* Search + Country + Sort */}
        <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
          <div className="relative md:col-span-2">
            <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Search by group name, @username, or Telegram chat ID…"
              className="glass-input w-full rounded-xl py-2.5 pr-3 pl-10 text-xs"
            />
          </div>

          <select
            value={country}
            onChange={(e) => {
              setCountry(e.target.value);
              setPage(1);
            }}
            className="glass-input rounded-xl px-3 py-2.5 text-xs font-medium"
          >
            <option value="">All Countries</option>
            {(data?.availableCountries || []).map((cc) => (
              <option key={cc} value={cc}>
                Country: {cc}
              </option>
            ))}
          </select>

          <select
            value={sort}
            onChange={(e) => {
              setSort(e.target.value as 'score' | 'today' | 'week' | 'members' | 'growth');
              setPage(1);
            }}
            className="glass-input rounded-xl px-3 py-2.5 text-xs font-medium"
          >
            {SORT_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                Sort: {opt.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Group Comparison Panel */}
      {compareData && compareData.length >= 2 && (
        <div className="glass-panel rounded-2xl border border-amber-400/35 p-5">
          <div className="mb-4 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <GitCompare className="h-4.5 w-4.5 text-amber-400" />
              <h2 className="font-display text-base font-bold text-white">
                Side-by-Side Group Comparison
              </h2>
            </div>
            <button
              type="button"
              onClick={() => setCompareData(null)}
              className="rounded-lg p-1 text-slate-400 hover:bg-white/10 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-sky-400/20 text-slate-400">
                  <th className="py-2 pr-4 font-semibold">Metric</th>
                  {compareData.map((g) => (
                    <th key={g.id} className="px-3 py-2 font-bold text-white">
                      {g.title}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06] tabular-nums">
                <tr>
                  <td className="py-2 pr-4 font-medium text-slate-400">Global Rank</td>
                  {compareData.map((g) => (
                    <td key={g.id} className="px-3 py-2 font-bold text-amber-300">
                      {g.allTimeRank ? `#${g.allTimeRank}` : '—'}
                    </td>
                  ))}
                </tr>
                <tr>
                  <td className="py-2 pr-4 font-medium text-slate-400">All-Time Score</td>
                  {compareData.map((g) => (
                    <td key={g.id} className="px-3 py-2 font-semibold text-white">
                      {g.allTimeScore.toFixed(2)} pts
                    </td>
                  ))}
                </tr>
                <tr>
                  <td className="py-2 pr-4 font-medium text-slate-400">Member Count</td>
                  {compareData.map((g) => (
                    <td key={g.id} className="px-3 py-2 text-slate-200">
                      {g.memberCount.toLocaleString()}
                    </td>
                  ))}
                </tr>
                <tr>
                  <td className="py-2 pr-4 font-medium text-slate-400">XP &amp; Level</td>
                  {compareData.map((g) => (
                    <td key={g.id} className="px-3 py-2 text-sky-300">
                      Lv.{g.level} ({g.xp.toLocaleString()} XP)
                    </td>
                  ))}
                </tr>
                <tr>
                  <td className="py-2 pr-4 font-medium text-slate-400">Verified Events</td>
                  {compareData.map((g) => (
                    <td key={g.id} className="px-3 py-2 text-slate-200">
                      {g.totalVerifiedEvents.toLocaleString()}
                    </td>
                  ))}
                </tr>
                <tr>
                  <td className="py-2 pr-4 font-medium text-slate-400">Net Member Growth</td>
                  {compareData.map((g) => (
                    <td key={g.id} className="px-3 py-2 text-emerald-300">
                      {g.netGrowth >= 0 ? `+${g.netGrowth}` : g.netGrowth}
                    </td>
                  ))}
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
          {error}
        </div>
      )}

      {/* Leaderboard Table */}
      <div className="glass-panel overflow-hidden rounded-2xl">
        {loading && !data ? (
          <div className="p-10 text-center text-xs text-slate-400">
            Loading verified group leaderboard…
          </div>
        ) : !data || data.entries.length === 0 ? (
          <div className="p-10 text-center">
            <Users className="mx-auto h-9 w-9 text-slate-500" />
            <p className="mt-3 text-sm font-semibold text-white">
              No Telegram groups match your search or filters
            </p>
            <p className="mt-1 text-xs text-slate-400">
              Clear your search filter or add @cchatfightbot to your group.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-sky-400/20 bg-[#081024] text-[11px] font-semibold text-slate-400 uppercase">
                  <th className="w-10 px-4 py-3">Cmp</th>
                  <th className="px-4 py-3">Rank</th>
                  <th className="px-4 py-3">Group Name</th>
                  <th className="px-4 py-3 text-right">Member Count</th>
                  <th className="px-4 py-3 text-right">Messages This Week</th>
                  <th className="px-4 py-3 text-right">Messages Today</th>
                  <th className="px-4 py-3 text-right">Activity Score</th>
                  <th className="px-4 py-3 text-right">Group Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06] tabular-nums">
                {data.entries.map((entry) => {
                  const delta = entry.rankDelta ?? 0;
                  const checked = compareIds.includes(entry.id);
                  return (
                    <tr
                      key={entry.id}
                      className="transition-colors hover:bg-sky-500/[0.06]"
                    >
                      <td className="px-4 py-3.5">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleCompare(entry.id)}
                          aria-label={`Select ${entry.title} to compare`}
                          className="h-3.5 w-3.5 rounded border-sky-400/40 accent-amber-400"
                        />
                      </td>
                      <td className="px-4 py-3.5 font-mono font-bold">
                        <div className="flex items-center gap-1.5">
                          {entry.rank <= 3 && <Trophy className="h-3.5 w-3.5 text-amber-400" />}
                          <span className={entry.rank <= 3 ? 'text-amber-300' : 'text-white'}>
                            #{entry.rank}
                          </span>
                          {delta > 0 ? (
                            <span className="inline-flex items-center text-[10px] text-emerald-400">
                              <ArrowUp className="h-3 w-3" />
                              {delta}
                            </span>
                          ) : delta < 0 ? (
                            <span className="inline-flex items-center text-[10px] text-rose-400">
                              <ArrowDown className="h-3 w-3" />
                              {Math.abs(delta)}
                            </span>
                          ) : (
                            <Minus className="h-3 w-3 text-slate-600" />
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3.5">
                        <button
                          type="button"
                          onClick={() => onSelectGroup(entry.id)}
                          className="text-left group"
                        >
                          <p className="font-semibold text-white group-hover:text-sky-300">
                            {entry.title}
                          </p>
                          <p className="font-mono text-[11px] text-slate-400">
                            {entry.username ? `@${entry.username}` : entry.telegramChatId}
                            {entry.countryCode ? ` · ${entry.countryCode}` : ''}
                            {entry.category ? ` · ${entry.category}` : ''}
                          </p>
                        </button>
                      </td>
                      <td className="px-4 py-3.5 text-right font-medium text-slate-200">
                        {entry.memberCount.toLocaleString()}
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono text-sky-300">
                        {entry.messagesThisWeek.toLocaleString()}
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono text-emerald-300">
                        {entry.messagesToday.toLocaleString()}
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono font-bold text-amber-300">
                        {entry.activityScore.toFixed(2)}
                      </td>
                      <td className="px-4 py-3.5 text-right">
                        <button
                          type="button"
                          onClick={() => onSelectGroup(entry.id)}
                          className="inline-flex items-center gap-1 rounded-lg border border-sky-400/25 bg-sky-500/10 px-2.5 py-1 text-[11px] font-semibold text-sky-300 hover:bg-sky-500/20"
                        >
                          Details <ArrowRight className="h-3 w-3" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* Pagination */}
        {data && data.totalPages > 1 && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/10 bg-[#081024] px-4 py-3 text-xs">
            <p className="font-mono text-slate-400 tabular-nums">
              Page {data.page} of {data.totalPages} ({data.totalCount.toLocaleString()} groups)
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={page <= 1 || loading}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="glass-btn-secondary inline-flex items-center gap-1 rounded-lg px-3 py-1.5 font-semibold disabled:opacity-40"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                Prev
              </button>
              <button
                type="button"
                disabled={page >= data.totalPages || loading}
                onClick={() => setPage((p) => Math.min(data.totalPages, p + 1))}
                className="glass-btn-secondary inline-flex items-center gap-1 rounded-lg px-3 py-1.5 font-semibold disabled:opacity-40"
              >
                Next
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
