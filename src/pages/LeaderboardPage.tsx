import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  GitCompare,
  Minus,
  Search,
  Trophy,
  Users,
  X,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import type { GroupCompareItem, LeaderboardResponse } from '../types/api';

interface LeaderboardPageProps {
  initialTier?: 'all' | 'top3' | 'top10' | 'top20' | 'top50' | 'top100';
  initialSearch?: string;
  onSelectGroup: (groupId: number) => void;
  onOpenConnect: () => void;
}

const PERIOD_OPTIONS: Array<{ value: 'all_time' | 'daily' | 'weekly' | 'monthly'; label: string }> = [
  { value: 'all_time', label: 'All-Time' },
  { value: 'daily', label: 'Daily' },
  { value: 'weekly', label: 'Weekly' },
  { value: 'monthly', label: 'Monthly' },
];

const TIER_OPTIONS: Array<{ value: 'all' | 'top10' | 'top20' | 'top50' | 'top100'; label: string }> = [
  { value: 'all', label: 'All Groups' },
  { value: 'top10', label: 'Top 10' },
  { value: 'top20', label: 'Top 20' },
  { value: 'top50', label: 'Top 50' },
  { value: 'top100', label: 'Top 100' },
];

const SORT_OPTIONS: Array<{ value: 'score' | 'growth' | 'activity' | 'rising'; label: string }> = [
  { value: 'score', label: 'Group Score' },
  { value: 'growth', label: 'Member Growth' },
  { value: 'activity', label: 'Activity Ranking' },
  { value: 'rising', label: 'Rising Groups' },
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
  const [sort, setSort] = useState<'score' | 'growth' | 'activity' | 'rising'>('score');
  const [country, setCountry] = useState('');
  const [search, setSearch] = useState(initialSearch);
  const [data, setData] = useState<LeaderboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Side-by-side Group Comparison
  const [compareIds, setCompareIds] = useState<number[]>([]);
  const [compareData, setCompareData] = useState<GroupCompareItem[] | null>(null);
  const [comparing, setComparing] = useState(false);

  useEffect(() => {
    setTier(initialTier);
  }, [initialTier]);

  useEffect(() => {
    setSearch(initialSearch);
  }, [initialSearch]);

  const loadLeaderboard = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        period,
        tier,
        sort,
      });
      if (country) params.set('country', country);
      if (search.trim()) params.set('search', search.trim());

      const res = await apiRequest<LeaderboardResponse>(`/api/leaderboard?${params.toString()}`);
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load leaderboard.');
    } finally {
      setLoading(false);
    }
  }, [period, tier, sort, country, search]);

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
          <p className="text-xs font-bold tracking-wider text-red-600 uppercase">
            Verified Ranking Engine
          </p>
          <h1 className="font-display text-2xl font-bold text-neutral-900">
            Global Telegram Leaderboard
          </h1>
          <p className="text-xs text-neutral-500">
            {data ? `${data.totalCount} verified groups · Period: ${data.periodKey}` : 'Loading rankings…'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {compareIds.length >= 2 && (
            <button
              type="button"
              onClick={runCompare}
              disabled={comparing}
              className="inline-flex items-center gap-1.5 rounded-lg border border-red-300 bg-red-50 px-3.5 py-2 text-xs font-semibold text-red-700 hover:bg-red-100"
            >
              <GitCompare className="h-3.5 w-3.5" />
              {comparing ? 'Comparing…' : `Compare (${compareIds.length})`}
            </button>
          )}
          <button
            type="button"
            onClick={onOpenConnect}
            className="rounded-lg bg-red-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-red-700"
          >
            + Direct Add Group
          </button>
        </div>
      </div>

      {/* Filters Bar */}
      <div className="space-y-3 rounded-xl border border-neutral-200 bg-white p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Period Tabs */}
          <div className="flex flex-wrap gap-1 rounded-lg bg-neutral-100 p-1">
            {PERIOD_OPTIONS.map((p) => (
              <button
                key={p.value}
                type="button"
                onClick={() => setPeriod(p.value)}
                className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                  period === p.value
                    ? 'bg-red-600 text-white shadow-xs'
                    : 'text-neutral-600 hover:text-neutral-900'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>

          {/* Tier Tabs */}
          <div className="flex flex-wrap gap-1">
            {TIER_OPTIONS.map((t) => (
              <button
                key={t.value}
                type="button"
                onClick={() => setTier(t.value)}
                className={`rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                  tier === t.value
                    ? 'border-red-600 bg-red-50 text-red-700'
                    : 'border-neutral-200 bg-white text-neutral-600 hover:bg-neutral-50'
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
            <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-neutral-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by group title, @username, chat ID, or category…"
              className="w-full rounded-lg border border-neutral-300 bg-white py-2 pr-3 pl-9 text-xs text-neutral-900 focus:border-red-600 focus:outline-none"
            />
          </div>

          <select
            value={country}
            onChange={(e) => setCountry(e.target.value)}
            className="rounded-lg border border-neutral-300 bg-white px-3 py-2 text-xs font-medium text-neutral-800 focus:border-red-600 focus:outline-none"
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
            onChange={(e) => setSort(e.target.value as 'score' | 'growth' | 'activity' | 'rising')}
            className="rounded-lg border border-neutral-300 bg-white px-3 py-2 text-xs font-medium text-neutral-800 focus:border-red-600 focus:outline-none"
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
        <div className="rounded-xl border border-red-200 bg-white p-5">
          <div className="mb-4 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <GitCompare className="h-4.5 w-4.5 text-red-600" />
              <h2 className="font-display text-base font-bold text-neutral-900">
                Side-by-Side Group Comparison
              </h2>
            </div>
            <button
              type="button"
              onClick={() => setCompareData(null)}
              className="rounded-lg p-1 text-neutral-400 hover:bg-neutral-100 hover:text-neutral-700"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-neutral-200 text-neutral-500">
                  <th className="py-2 pr-4 font-semibold">Metric</th>
                  {compareData.map((g) => (
                    <th key={g.id} className="px-3 py-2 font-bold text-neutral-900">
                      {g.title}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-100 tabular-nums">
                <tr>
                  <td className="py-2 pr-4 font-medium text-neutral-500">Global Rank</td>
                  {compareData.map((g) => (
                    <td key={g.id} className="px-3 py-2 font-bold text-red-700">
                      {g.allTimeRank ? `#${g.allTimeRank}` : '—'}
                    </td>
                  ))}
                </tr>
                <tr>
                  <td className="py-2 pr-4 font-medium text-neutral-500">All-Time Score</td>
                  {compareData.map((g) => (
                    <td key={g.id} className="px-3 py-2 font-semibold text-neutral-900">
                      {g.allTimeScore.toFixed(2)} pts
                    </td>
                  ))}
                </tr>
                <tr>
                  <td className="py-2 pr-4 font-medium text-neutral-500">Verified Members</td>
                  {compareData.map((g) => (
                    <td key={g.id} className="px-3 py-2">
                      {g.memberCount.toLocaleString()}
                    </td>
                  ))}
                </tr>
                <tr>
                  <td className="py-2 pr-4 font-medium text-neutral-500">XP & Level</td>
                  {compareData.map((g) => (
                    <td key={g.id} className="px-3 py-2">
                      Lv.{g.level} ({g.xp.toLocaleString()} XP)
                    </td>
                  ))}
                </tr>
                <tr>
                  <td className="py-2 pr-4 font-medium text-neutral-500">Verified Events</td>
                  {compareData.map((g) => (
                    <td key={g.id} className="px-3 py-2">
                      {g.totalVerifiedEvents.toLocaleString()}
                    </td>
                  ))}
                </tr>
                <tr>
                  <td className="py-2 pr-4 font-medium text-neutral-500">Net Member Growth</td>
                  {compareData.map((g) => (
                    <td key={g.id} className="px-3 py-2">
                      {g.netGrowth >= 0 ? `+${g.netGrowth}` : g.netGrowth}
                    </td>
                  ))}
                </tr>
                <tr>
                  <td className="py-2 pr-4 font-medium text-neutral-500">Achievement Badges</td>
                  {compareData.map((g) => (
                    <td key={g.id} className="px-3 py-2">
                      {g.badgeCount} unlocked
                    </td>
                  ))}
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800">
          {error}
        </div>
      )}

      {/* Leaderboard Table */}
      <div className="overflow-hidden rounded-xl border border-neutral-200 bg-white">
        {loading && !data ? (
          <div className="p-8 text-center text-xs text-neutral-500">Loading verified leaderboard…</div>
        ) : !data || data.entries.length === 0 ? (
          <div className="p-10 text-center">
            <Users className="mx-auto h-8 w-8 text-neutral-300" />
            <p className="mt-3 text-sm font-semibold text-neutral-900">
              No verified groups match these filters
            </p>
            <p className="mt-1 text-xs text-neutral-500">
              Switch period/filters or connect a verified Telegram group directly.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-neutral-200 bg-neutral-50 text-[11px] font-semibold text-neutral-500 uppercase">
                  <th className="w-10 px-4 py-3">Cmp</th>
                  <th className="px-4 py-3">Rank</th>
                  <th className="px-4 py-3">Verified Group</th>
                  <th className="px-4 py-3 text-right">Score</th>
                  <th className="px-4 py-3 text-right">Members</th>
                  <th className="px-4 py-3 text-right">Net Growth</th>
                  <th className="px-4 py-3 text-right">Activity</th>
                  <th className="px-4 py-3 text-right">XP / Level</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-100">
                {data.entries.map((entry) => {
                  const delta = entry.rankDelta ?? 0;
                  const checked = compareIds.includes(entry.id);
                  return (
                    <tr
                      key={entry.id}
                      className="transition-colors hover:bg-red-50/30"
                    >
                      <td className="px-4 py-3.5">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleCompare(entry.id)}
                          aria-label={`Select ${entry.title} to compare`}
                          className="h-3.5 w-3.5 rounded border-neutral-300 accent-red-600"
                        />
                      </td>
                      <td className="px-4 py-3.5 font-mono font-bold tabular-nums">
                        <div className="flex items-center gap-1.5">
                          {entry.rank <= 3 && <Trophy className="h-3.5 w-3.5 text-red-600" />}
                          <span className={entry.rank <= 3 ? 'text-red-700' : 'text-neutral-900'}>
                            #{entry.rank}
                          </span>
                          {delta > 0 ? (
                            <span className="inline-flex items-center text-[10px] text-emerald-600">
                              <ArrowUp className="h-3 w-3" />
                              {delta}
                            </span>
                          ) : delta < 0 ? (
                            <span className="inline-flex items-center text-[10px] text-red-600">
                              <ArrowDown className="h-3 w-3" />
                              {Math.abs(delta)}
                            </span>
                          ) : (
                            <Minus className="h-3 w-3 text-neutral-300" />
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3.5">
                        <button
                          type="button"
                          onClick={() => onSelectGroup(entry.id)}
                          className="text-left hover:text-red-700"
                        >
                          <p className="font-semibold text-neutral-900">{entry.title}</p>
                          <p className="font-mono text-[11px] text-neutral-500">
                            {entry.username ? `@${entry.username}` : entry.telegramChatId}
                            {entry.countryCode ? ` · ${entry.countryCode}` : ''}
                            {entry.category ? ` · ${entry.category}` : ''}
                          </p>
                        </button>
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono font-bold text-neutral-900 tabular-nums">
                        {entry.totalScore.toFixed(2)}
                      </td>
                      <td className="px-4 py-3.5 text-right font-medium text-neutral-700 tabular-nums">
                        {entry.memberCount.toLocaleString()}
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono font-semibold tabular-nums">
                        <span
                          className={
                            (entry.netGrowth ?? 0) > 0
                              ? 'text-emerald-700'
                              : (entry.netGrowth ?? 0) < 0
                              ? 'text-red-600'
                              : 'text-neutral-500'
                          }
                        >
                          {(entry.netGrowth ?? 0) > 0 ? `+${entry.netGrowth}` : entry.netGrowth ?? 0}
                        </span>
                      </td>
                      <td className="px-4 py-3.5 text-right text-neutral-700 tabular-nums">
                        {(entry.messageCount ?? entry.totalVerifiedEvents ?? 0).toLocaleString()}
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono text-neutral-700 tabular-nums">
                        Lv.{entry.level ?? 1} · {(entry.xp ?? 0).toLocaleString()}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
