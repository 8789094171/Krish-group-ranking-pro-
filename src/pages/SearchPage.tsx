import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Search,
  Trophy,
  Users,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import type { LiveSearchResponse } from '../types/api';

interface SearchPageProps {
  initialQuery?: string;
  onSelectGroup: (groupId: number) => void;
  onSelectUser: (telegramUserId: string) => void;
}

export const SearchPage: React.FC<SearchPageProps> = ({
  initialQuery = '',
  onSelectGroup,
  onSelectUser,
}) => {
  const [queryInput, setQueryInput] = useState(initialQuery);
  const [activeQuery, setActiveQuery] = useState(initialQuery);
  const [type, setType] = useState<'all' | 'groups' | 'users'>('all');
  const [page, setPage] = useState(1);

  const [data, setData] = useState<LiveSearchResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setQueryInput(initialQuery);
    setActiveQuery(initialQuery);
    setPage(1);
  }, [initialQuery]);

  const executeSearch = useCallback(async (q: string, searchType: 'all' | 'groups' | 'users', pageNum: number) => {
    if (!q.trim()) {
      setData(null);
      setError(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        q: q.trim(),
        type: searchType,
        page: String(pageNum),
        pageSize: '12',
      });
      const res = await apiRequest<LiveSearchResponse>(`/api/live/search?${params.toString()}`);
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to execute search.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      executeSearch(activeQuery, type, page);
    }, 120);
    return () => clearTimeout(timer);
  }, [activeQuery, type, page, executeSearch]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setPage(1);
    setActiveQuery(queryInput);
  };

  const totalPages = Math.max(data?.groups.totalPages ?? 1, data?.users.totalPages ?? 1);

  return (
    <div className="space-y-6">
      <div>
        <p className="font-mono text-xs font-bold tracking-wider text-amber-300 uppercase">
          ୨୧ KRISH GROUP ୨୧ · Portal Search Engine
        </p>
        <h1 className="font-display text-2xl font-bold text-white sm:text-3xl">
          Search Telegram Groups &amp; Users
        </h1>
        <p className="mt-0.5 text-xs text-slate-400">
          Search across registered groups and ranked members by name, @username, or Telegram ID.
        </p>
      </div>

      {/* Search Form & Scope Tabs */}
      <div className="glass-panel space-y-3 rounded-2xl p-4 sm:p-5">
        <form onSubmit={handleSubmit} className="flex flex-col gap-2.5 sm:flex-row">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-sky-400" />
            <input
              type="text"
              value={queryInput}
              onChange={(e) => {
                setQueryInput(e.target.value);
                setActiveQuery(e.target.value);
                setPage(1);
              }}
              placeholder="Enter group title, @username, member name, or Telegram ID…"
              className="glass-input w-full rounded-xl py-2.5 pr-4 pl-10 text-sm"
            />
          </div>
          <button
            type="submit"
            className="glass-btn-primary inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl px-5 py-2.5 text-xs font-bold whitespace-nowrap"
          >
            <Search className="h-4 w-4" />
            Search Database
          </button>
        </form>

        <div className="flex flex-wrap gap-1.5">
          {(
            [
              { key: 'all', label: 'All Results' },
              { key: 'groups', label: 'Telegram Groups Only' },
              { key: 'users', label: 'Telegram Users Only' },
            ] as const
          ).map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => {
                setType(t.key);
                setPage(1);
              }}
              className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors ${
                type === t.key
                  ? 'border-amber-400/50 bg-amber-400/15 text-amber-300'
                  : 'border-sky-400/20 bg-[#081024] text-slate-400 hover:text-white'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 p-4 text-xs text-rose-200">
          {error}
        </div>
      )}

      {!activeQuery.trim() ? (
        <div className="glass-panel rounded-2xl p-10 text-center">
          <Search className="mx-auto h-10 w-10 text-sky-400/70" />
          <p className="mt-3 text-sm font-semibold text-white">
            Type a query to search KRISH GROUP RANKING PRO
          </p>
          <p className="mt-1 text-xs text-slate-400">
            Supports partial group names, member names, @usernames, or exact Telegram chat/user IDs.
          </p>
        </div>
      ) : loading && !data ? (
        <div className="glass-panel h-48 skeleton-shimmer rounded-2xl" />
      ) : data &&
        data.groups.items.length === 0 &&
        data.users.items.length === 0 ? (
        <div className="glass-panel rounded-2xl p-10 text-center">
          <Users className="mx-auto h-10 w-10 text-slate-500" />
          <p className="mt-3 text-sm font-semibold text-white">
            No matching Telegram groups or users found for &ldquo;{activeQuery}&rdquo;
          </p>
          <p className="mt-1 text-xs text-slate-400">
            Verify spelling, remove the @ prefix, or try searching by numeric Telegram ID.
          </p>
        </div>
      ) : (
        data && (
          <div className="space-y-6">
            {/* Group Results */}
            {(type === 'all' || type === 'groups') && data.groups.items.length > 0 && (
              <section className="glass-panel rounded-2xl p-5">
                <div className="mb-3 flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Trophy className="h-4.5 w-4.5 text-amber-400" />
                    <h2 className="font-display text-base font-bold text-white">
                      Telegram Groups ({data.groups.totalCount.toLocaleString()})
                    </h2>
                  </div>
                </div>
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  {data.groups.items.map((g) => (
                    <button
                      key={g.id}
                      type="button"
                      onClick={() => onSelectGroup(g.id)}
                      className="glass-card-3d flex items-center justify-between gap-3 rounded-xl p-4 text-left"
                    >
                      <div className="min-w-0">
                        <p className="font-mono text-[11px] font-bold text-amber-300">
                          Rank #{g.rank} · Lv.{g.level}
                        </p>
                        <p className="truncate font-display text-sm font-bold text-white">
                          {g.title}
                        </p>
                        <p className="truncate font-mono text-[11px] text-slate-400">
                          {g.username ? `@${g.username}` : g.telegramChatId} ·{' '}
                          {g.memberCount.toLocaleString()} members
                        </p>
                      </div>
                      <div className="shrink-0 text-right font-mono tabular-nums">
                        <p className="text-xs font-bold text-sky-300">
                          {g.activityScore.toFixed(1)} pts
                        </p>
                        <span className="mt-1 inline-flex items-center gap-1 text-[11px] text-slate-400">
                          Details <ArrowRight className="h-3 w-3" />
                        </span>
                      </div>
                    </button>
                  ))}
                </div>
              </section>
            )}

            {/* User Results */}
            {(type === 'all' || type === 'users') && data.users.items.length > 0 && (
              <section className="glass-panel rounded-2xl p-5">
                <div className="mb-3 flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Users className="h-4.5 w-4.5 text-sky-400" />
                    <h2 className="font-display text-base font-bold text-white">
                      Telegram Users ({data.users.totalCount.toLocaleString()})
                    </h2>
                  </div>
                </div>
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  {data.users.items.map((u) => (
                    <button
                      key={u.telegramUserId}
                      type="button"
                      onClick={() => onSelectUser(u.telegramUserId)}
                      className="glass-card-3d flex items-center justify-between gap-3 rounded-xl p-4 text-left"
                    >
                      <div className="min-w-0">
                        <p className="font-mono text-[11px] font-bold text-sky-300">
                          Global Rank #{u.rank} · Lv.{u.level}
                        </p>
                        <p className="truncate font-display text-sm font-bold text-white">
                          {u.displayName}
                        </p>
                        <p className="truncate font-mono text-[11px] text-slate-400">
                          {u.username ? `@${u.username}` : `ID: ${u.telegramUserId}`}
                          {u.primaryGroupTitle ? ` · ${u.primaryGroupTitle}` : ''}
                        </p>
                      </div>
                      <div className="shrink-0 text-right font-mono tabular-nums">
                        <p className="text-xs font-bold text-amber-300">
                          {u.rankingScore.toLocaleString()} score
                        </p>
                        <p className="text-[11px] text-slate-400">
                          {u.messages.toLocaleString()} msgs
                        </p>
                      </div>
                    </button>
                  ))}
                </div>
              </section>
            )}

            {/* Pagination */}
            {totalPages > 1 && (
              <div className="glass-panel flex items-center justify-between rounded-xl px-4 py-3 text-xs">
                <span className="font-mono text-slate-400 tabular-nums">
                  Page {page} of {totalPages}
                </span>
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
                    disabled={page >= totalPages || loading}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    className="glass-btn-secondary inline-flex items-center gap-1 rounded-lg px-3 py-1.5 font-semibold disabled:opacity-40"
                  >
                    Next
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            )}
          </div>
        )
      )}
    </div>
  );
};
