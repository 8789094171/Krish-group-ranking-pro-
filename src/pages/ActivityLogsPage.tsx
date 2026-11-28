import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Bot,
  LogIn,
  Megaphone,
  RefreshCw,
  Search,
  Shield,
  Terminal,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';

interface LogItem {
  id: string;
  category: 'audit' | 'bots' | 'broadcast' | 'activity';
  level: 'info' | 'warn' | 'error';
  source: string;
  event: string;
  message: string;
  timestamp: string;
}

interface ActivityLogsResponse {
  scope: 'platform' | 'personal';
  counts: {
    total: number;
    audit: number;
    bots: number;
    broadcast: number;
    activity: number;
    errors: number;
    warnings: number;
  };
  items: LogItem[];
}

interface ActivityLogsPageProps {
  onNavigateAuth: () => void;
}

function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toISOString().replace('T', ' ').slice(0, 19);
}

export const ActivityLogsPage: React.FC<ActivityLogsPageProps> = ({ onNavigateAuth }) => {
  const { user, loading: authLoading, getIdToken } = useAuth();
  const [data, setData] = useState<ActivityLogsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [category, setCategory] = useState<'all' | 'audit' | 'bots' | 'broadcast' | 'activity'>('all');
  const [level, setLevel] = useState<'all' | 'info' | 'warn' | 'error'>('all');
  const [search, setSearch] = useState('');

  const loadLogs = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    setError(null);
    try {
      const token = await getIdToken();
      const params = new URLSearchParams();
      params.set('category', category);
      params.set('level', level);
      if (search.trim()) params.set('search', search.trim());
      params.set('limit', '150');

      const res = await apiRequest<ActivityLogsResponse>(
        `/api/activity-logs?${params.toString()}`,
        { token }
      );
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load activity logs.');
    } finally {
      setLoading(false);
    }
  }, [user, getIdToken, category, level, search]);

  useEffect(() => {
    if (!user) return;
    const timer = setTimeout(() => {
      loadLogs();
    }, 150);
    return () => clearTimeout(timer);
  }, [user, loadLogs]);

  if (authLoading) {
    return <div className="glass-panel h-56 animate-pulse rounded-2xl" />;
  }

  if (!user) {
    return (
      <div className="glass-panel mx-auto max-w-xl rounded-2xl p-8 text-center">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl border border-cyan-400/35 bg-cyan-500/15 text-cyan-300">
          <LogIn className="h-6 w-6" />
        </div>
        <h1 className="mt-4 font-display text-xl font-bold text-white">
          Sign in to Inspect Activity &amp; Audit Logs
        </h1>
        <p className="mt-2 text-xs leading-relaxed text-slate-400">
          Review real-time PostgreSQL audit trails, Telegram bot operational events, broadcast delivery logs, and verified group ranking events.
        </p>
        <button
          type="button"
          onClick={onNavigateAuth}
          className="glass-btn-primary mt-6 rounded-xl px-5 py-2.5 text-xs font-semibold"
        >
          Sign In
        </button>
      </div>
    );
  }

  const counts = data?.counts;

  return (
    <div className="space-y-6">
      <section className="glass-panel rounded-2xl p-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="font-mono text-[11px] font-bold tracking-wider text-cyan-300 uppercase">
              UNIFIED REAL-TIME EVENT STREAM · {data?.scope === 'platform' ? 'ADMIN SCOPE' : 'ACCOUNT SCOPE'}
            </p>
            <h1 className="mt-1 font-display text-2xl font-bold tracking-tight text-white">
              Activity &amp; System Logs
            </h1>
            <p className="mt-1 text-xs text-slate-400">
              Live merged stream from <code className="text-cyan-300">audit_logs</code>,{' '}
              <code className="text-cyan-300">bot_logs</code>,{' '}
              <code className="text-cyan-300">broadcast_logs</code>, and{' '}
              <code className="text-cyan-300">activity_events</code>.
            </p>
          </div>
          <button
            type="button"
            onClick={loadLogs}
            disabled={loading}
            className="glass-btn-secondary inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh Stream
          </button>
        </div>

        {error && (
          <div className="mt-4 rounded-xl border border-rose-400/35 bg-rose-500/12 px-4 py-3 text-xs text-rose-200">
            {error}
          </div>
        )}
      </section>

      {/* Category Summary KPIs */}
      <section className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <div className="glass-card-3d rounded-2xl p-5">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-400">
            <span>Audit &amp; Security</span>
            <Shield className="h-4 w-4 text-violet-400" />
          </div>
          <p className="mt-2 font-display text-3xl font-bold text-white tabular-nums">
            {counts?.audit ?? 0}
          </p>
          <p className="mt-1 font-mono text-[11px] text-slate-400">Admin &amp; system actions</p>
        </div>

        <div className="glass-card-3d rounded-2xl p-5">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-400">
            <span>Bot &amp; Clone Events</span>
            <Bot className="h-4 w-4 text-cyan-400" />
          </div>
          <p className="mt-2 font-display text-3xl font-bold text-white tabular-nums">
            {counts?.bots ?? 0}
          </p>
          <p className="mt-1 font-mono text-[11px] text-slate-400">Runtime telemetry</p>
        </div>

        <div className="glass-card-3d rounded-2xl p-5">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-400">
            <span>Broadcast Logs</span>
            <Megaphone className="h-4 w-4 text-blue-400" />
          </div>
          <p className="mt-2 font-display text-3xl font-bold text-white tabular-nums">
            {counts?.broadcast ?? 0}
          </p>
          <p className="mt-1 font-mono text-[11px] text-slate-400">Delivery &amp; FloodWait logs</p>
        </div>

        <div className="glass-card-3d rounded-2xl p-5">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-400">
            <span>Warnings &amp; Errors</span>
            <AlertTriangle className="h-4 w-4 text-amber-400" />
          </div>
          <p className="mt-2 font-display text-3xl font-bold text-white tabular-nums">
            {(counts?.errors ?? 0) + (counts?.warnings ?? 0)}
          </p>
          <p className="mt-1 font-mono text-[11px] text-slate-400 tabular-nums">
            {counts?.errors ?? 0} errors · {counts?.warnings ?? 0} warnings
          </p>
        </div>
      </section>

      {/* Filter Bar + Log Feed */}
      <section className="glass-panel overflow-hidden rounded-2xl">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 px-5 py-4">
          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                ['all', 'All Streams'],
                ['activity', 'Ranking Activity'],
                ['audit', 'Audit'],
                ['bots', 'Bots'],
                ['broadcast', 'Broadcast'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setCategory(key)}
                className={`rounded-xl px-3 py-1.5 text-xs font-semibold transition ${
                  category === key
                    ? 'bg-gradient-to-r from-violet-600 to-cyan-600 text-white'
                    : 'border border-white/10 bg-white/[0.04] text-slate-300 hover:bg-white/[0.08]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={level}
              onChange={(e) => setLevel(e.target.value as 'all' | 'info' | 'warn' | 'error')}
              className="glass-input rounded-xl px-3 py-1.5 text-xs"
            >
              <option value="all">All Severities</option>
              <option value="info">Info</option>
              <option value="warn">Warnings</option>
              <option value="error">Errors</option>
            </select>

            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter event text…"
                className="glass-input w-48 rounded-xl py-1.5 pr-3 pl-8 text-xs"
              />
            </div>
          </div>
        </div>

        {loading && !data ? (
          <div className="space-y-2.5 p-5">
            {[1, 2, 3, 4, 5, 6].map((i) => (
              <div key={i} className="h-10 animate-pulse rounded-xl bg-white/[0.04]" />
            ))}
          </div>
        ) : !data || data.items.length === 0 ? (
          <div className="p-10 text-center">
            <Terminal className="mx-auto h-8 w-8 text-slate-500" />
            <p className="mt-3 text-sm font-semibold text-white">No logs match your filter</p>
            <p className="mt-1 text-xs text-slate-400">
              Try switching to All Streams or clearing the search filter.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-white/8">
            {data.items.map((item) => (
              <div
                key={item.id}
                className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-xs transition hover:bg-white/[0.03]"
              >
                <div className="flex min-w-0 flex-1 items-start gap-3">
                  <Activity
                    className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${
                      item.level === 'error'
                        ? 'text-rose-400'
                        : item.level === 'warn'
                          ? 'text-amber-400'
                          : 'text-cyan-400'
                    }`}
                  />
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
                      <span
                        className={`font-bold uppercase ${
                          item.level === 'error'
                            ? 'text-rose-400'
                            : item.level === 'warn'
                              ? 'text-amber-400'
                              : 'text-cyan-300'
                        }`}
                      >
                        [{item.category}/{item.level}]
                      </span>
                      <span className="font-semibold text-white">{item.source}</span>
                      <span className="text-slate-500">· {item.event}</span>
                    </div>
                    <p className="mt-0.5 text-slate-300">{item.message}</p>
                  </div>
                </div>
                <span className="shrink-0 font-mono text-[11px] text-slate-400 tabular-nums">
                  {formatTime(item.timestamp)} UTC
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
