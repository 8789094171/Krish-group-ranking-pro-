import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowRight,
  Calendar,
  ChevronLeft,
  ChevronRight,
  Flame,
  Search,
  Trophy,
  Users,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import type { LiveUsersResponse } from '../types/api';

interface MemberRankingsPageProps {
  initialSearch?: string;
  onSelectUser: (telegramUserId: string) => void;
}

export const MemberRankingsPage: React.FC<MemberRankingsPageProps> = ({
  initialSearch = '',
  onSelectUser,
}) => {
  const [period, setPeriod] = useState<'all_time' | 'today' | 'weekly'>('all_time');
  const [groupId, setGroupId] = useState<string>('');
  const [search, setSearch] = useState<string>(initialSearch);
  const [sort, setSort] = useState<'score' | 'messages' | 'xp' | 'level'>('score');
  const [page, setPage] = useState<number>(1);

  const [data, setData] = useState<LiveUsersResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setSearch(initialSearch);
    setPage(1);
  }, [initialSearch]);

  const loadUsers = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        period,
        sort,
        page: String(page),
        pageSize: '18',
      });
      if (groupId) params.set('groupId', groupId);
      if (search.trim()) params.set('search', search.trim());

      const res = await apiRequest<LiveUsersResponse>(`/api/live/users?${params.toString()}`);
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load user leaderboard.');
    } finally {
      setLoading(false);
    }
  }, [period, groupId, search, sort, page]);

  useEffect(() => {
    const timer = setTimeout(() => {
      loadUsers();
    }, 150);
    return () => clearTimeout(timer);
  }, [loadUsers]);

  const getInitials = (name: string) => {
    const parts = name.trim().split(/\s+/);
    if (parts.length >= 2) return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
    return name.slice(0, 2).toUpperCase();
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="font-mono text-xs font-bold tracking-wider text-sky-300 uppercase">
            ୨୧ KRISH GROUP ୨୧ · Global Member Standings
          </p>
          <h1 className="font-display text-2xl font-bold text-white sm:text-3xl">
            Telegram User Leaderboard
          </h1>
          <p className="mt-0.5 text-xs text-slate-400 tabular-nums">
            {data
              ? `${data.totalCount.toLocaleString()} ranked Telegram members · Privacy-safe public stats`
              : 'Loading live user rankings…'}
          </p>
        </div>
      </div>

      {/* Period & Filter Controls */}
      <div className="glass-panel space-y-3 rounded-2xl p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap gap-1 rounded-xl border border-sky-400/20 bg-[#081024] p-1">
            {[
              { key: 'all_time', label: 'All-Time Standings', icon: Trophy },
              { key: 'weekly', label: 'Active Last 7 Days', icon: Calendar },
              { key: 'today', label: 'Active Today', icon: Flame },
            ].map((tab) => {
              const Icon = tab.icon;
              const active = period === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => {
                    setPeriod(tab.key as 'all_time' | 'today' | 'weekly');
                    setPage(1);
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                    active ? 'bg-sky-500/25 text-amber-300' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Search member name, @username, or Telegram ID…"
              className="glass-input w-full rounded-xl py-2.5 pr-4 pl-10 text-xs"
            />
          </div>

          <select
            value={groupId}
            onChange={(e) => {
              setGroupId(e.target.value);
              setPage(1);
            }}
            className="glass-input rounded-xl px-3.5 py-2.5 text-xs font-medium"
          >
            <option value="">All Tracked Groups</option>
            {(data?.availableGroups || []).map((g) => (
              <option key={g.id} value={g.id}>
                {g.title}
              </option>
            ))}
          </select>

          <select
            value={sort}
            onChange={(e) => {
              setSort(e.target.value as 'score' | 'messages' | 'xp' | 'level');
              setPage(1);
            }}
            className="glass-input rounded-xl px-3.5 py-2.5 text-xs font-medium"
          >
            <option value="score">Sort: Actual Ranking Score</option>
            <option value="messages">Sort: Total Messages</option>
            <option value="xp">Sort: Total XP</option>
            <option value="level">Sort: Level</option>
          </select>
        </div>
      </div>

      {/* Results Table */}
      <div className="glass-panel overflow-hidden rounded-2xl">
        {loading && !data ? (
          <div className="p-10 text-center text-xs text-slate-400">
            Loading user leaderboard…
          </div>
        ) : error ? (
          <div className="p-8 text-center text-xs text-rose-300">{error}</div>
        ) : !data || data.entries.length === 0 ? (
          <div className="p-12 text-center">
            <Users className="mx-auto h-10 w-10 text-slate-500" />
            <p className="mt-3 text-sm font-semibold text-white">No Telegram users match these filters</p>
            <p className="mt-1 text-xs text-slate-400">
              Try clearing your search or selecting All Tracked Groups.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-sky-400/20 bg-[#081024] text-[11px] font-semibold text-slate-400 uppercase">
                  <th className="px-4 py-3">Rank</th>
                  <th className="px-4 py-3">Member</th>
                  <th className="px-4 py-3 text-right">Messages</th>
                  <th className="px-4 py-3 text-right">XP &amp; Level</th>
                  <th className="px-4 py-3 text-right">Ranking Score</th>
                  <th className="px-4 py-3 text-right">Profile</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06] tabular-nums">
                {data.entries.map((u) => (
                  <tr
                    key={u.telegramUserId}
                    onClick={() => onSelectUser(u.telegramUserId)}
                    className="cursor-pointer transition-colors hover:bg-sky-500/[0.06]"
                  >
                    <td className="px-4 py-3.5 font-mono font-bold">
                      <span className={u.rank <= 3 ? 'text-amber-300' : 'text-slate-200'}>
                        #{u.rank}
                      </span>
                    </td>
                    <td className="px-4 py-3.5">
                      <div className="flex items-center gap-3">
                        <div
                          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-xs font-bold ${
                            u.rank === 1
                              ? 'bg-amber-400 text-slate-950'
                              : u.rank <= 3
                                ? 'bg-sky-500/25 text-sky-200 border border-sky-400/35'
                                : 'bg-[#0c1632] text-slate-200 border border-white/10'
                          }`}
                        >
                          {getInitials(u.displayName)}
                        </div>
                        <div className="min-w-0">
                          <p className="truncate font-semibold text-white hover:text-sky-300">
                            {u.displayName}
                          </p>
                          <p className="truncate font-mono text-[11px] text-slate-400">
                            {u.username ? `@${u.username}` : `ID: ${u.telegramUserId}`}
                            {u.primaryGroupTitle ? ` · ${u.primaryGroupTitle}` : ''}
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3.5 text-right font-mono text-slate-200">
                      {u.messages.toLocaleString()}
                    </td>
                    <td className="px-4 py-3.5 text-right font-mono text-sky-300">
                      Lv.{u.level} · {u.xp.toLocaleString()} XP
                    </td>
                    <td className="px-4 py-3.5 text-right font-mono font-bold text-amber-300">
                      {u.rankingScore.toLocaleString()}
                    </td>
                    <td className="px-4 py-3.5 text-right">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectUser(u.telegramUserId);
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border border-sky-400/25 bg-sky-500/10 px-2.5 py-1 text-[11px] font-semibold text-sky-300 hover:bg-sky-500/20"
                      >
                        User Details <ArrowRight className="h-3 w-3" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* Pagination */}
        {data && data.totalPages > 1 && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/10 bg-[#081024] px-4 py-3 text-xs">
            <p className="font-mono text-slate-400 tabular-nums">
              Page {data.page} of {data.totalPages} ({data.totalCount.toLocaleString()} users)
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
