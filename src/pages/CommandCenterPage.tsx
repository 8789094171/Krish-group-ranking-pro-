import React, { useEffect, useMemo, useState } from 'react';
import { RefreshCw, Search, Terminal } from 'lucide-react';
import { apiRequest } from '../lib/api';

interface RegisteredCommand {
  command: string;
  category: string;
  description: string;
  usage?: string;
  access: string;
}

export const CommandCenterPage: React.FC = () => {
  const [commands, setCommands] = useState<RegisteredCommand[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');

  const fetchCommands = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ commands?: RegisteredCommand[] }>('/api/bot/commands');
      setCommands(res.commands ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to fetch registered bot commands.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void fetchCommands();
  }, []);

  const categories = useMemo(() => {
    const set = new Set(commands.map((c) => c.category));
    return ['all', ...Array.from(set).sort()];
  }, [commands]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return commands.filter((c) => {
      if (selectedCategory !== 'all' && c.category !== selectedCategory) return false;
      if (!q) return true;
      return (
        c.command.toLowerCase().includes(q) ||
        c.description.toLowerCase().includes(q) ||
        (c.usage || '').toLowerCase().includes(q)
      );
    });
  }, [commands, query, selectedCategory]);

  return (
    <div className="space-y-6">
      <section className="glass-panel rounded-3xl p-6 sm:p-8">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="font-mono text-[11px] font-bold tracking-[0.2em] text-amber-400 uppercase">
              KRISH GROUP RANKING PRO · LIVE COMMAND REGISTRY
            </p>
            <h1 className="ultra-gradient-text mt-1 font-display text-2xl font-bold tracking-tight sm:text-3xl">
              Telegram Bot Command Directory
            </h1>
            <p className="mt-1.5 max-w-2xl text-xs leading-relaxed text-zinc-400">
              Showing {commands.length.toLocaleString()} live backend-registered Telegram commands across Ranking, Economy, Group Games, Social, Tagging, Moderation, Broadcast, and Administration.
            </p>
          </div>
          <button
            type="button"
            onClick={() => fetchCommands()}
            disabled={loading}
            className="glass-btn-secondary inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Reload Registry
          </button>
        </div>

        {/* Search & Category Controls */}
        <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:items-center">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-zinc-500" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search commands (e.g. /rank, /mines, /tagall, /ban, /propose)..."
              className="glass-input w-full rounded-xl py-2.5 pr-4 pl-10 text-xs"
            />
          </div>
          <select
            value={selectedCategory}
            onChange={(e) => setSelectedCategory(e.target.value)}
            className="glass-input rounded-xl px-3.5 py-2.5 text-xs font-semibold capitalize"
          >
            {categories.map((cat) => (
              <option key={cat} value={cat}>
                {cat === 'all' ? `All Categories (${commands.length})` : cat}
              </option>
            ))}
          </select>
        </div>
      </section>

      {error && (
        <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
          {error}
        </div>
      )}

      <section className="glass-panel overflow-hidden rounded-3xl">
        <div className="flex items-center justify-between border-b border-amber-400/15 px-6 py-4">
          <h2 className="flex items-center gap-2 font-display text-sm font-bold text-white">
            <Terminal className="h-4 w-4 text-amber-400" />
            Matching Commands ({filtered.length.toLocaleString()})
          </h2>
          <span className="font-mono text-[11px] text-zinc-400">
            Synced live from backend registry
          </span>
        </div>

        {loading && commands.length === 0 ? (
          <div className="space-y-2 p-6">
            {[1, 2, 3, 4, 5].map((i) => (
              <div key={i} className="h-10 animate-pulse rounded-lg bg-white/5" />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <div className="p-10 text-center text-xs text-zinc-400">
            No registered commands match &ldquo;{query}&rdquo;.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-amber-400/12 font-mono text-[11px] text-zinc-400 uppercase">
                  <th className="px-6 py-3">Command</th>
                  <th className="px-4 py-3">Category</th>
                  <th className="px-4 py-3">Access</th>
                  <th className="px-4 py-3">Description &amp; Usage</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-amber-400/8">
                {filtered.map((cmd, idx) => (
                  <tr key={`${cmd.command}-${idx}`} className="transition hover:bg-amber-500/[0.04]">
                    <td className="px-6 py-3 font-mono font-bold whitespace-nowrap text-amber-300">
                      /{cmd.command}
                    </td>
                    <td className="px-4 py-3 font-mono text-[11px] text-zinc-400 uppercase">
                      {cmd.category}
                    </td>
                    <td className="px-4 py-3 font-mono text-[11px] whitespace-nowrap">
                      <span
                        className={
                          cmd.access === 'admin'
                            ? 'text-rose-400'
                            : cmd.access === 'group_admin'
                              ? 'text-amber-400'
                              : 'text-emerald-400'
                        }
                      >
                        {cmd.access}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-zinc-200">
                      <p>{cmd.description}</p>
                      {cmd.usage && (
                        <p className="mt-0.5 font-mono text-[11px] text-zinc-500">{cmd.usage}</p>
                      )}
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
