import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Crown,
  Film,
  Music,
  RefreshCw,
  Search,
  Settings,
  Shield,
  Sparkles,
  Sticker,
  Terminal,
  Trophy,
  Wrench,
} from 'lucide-react';
import { apiRequest } from '../lib/api';

interface RegisteredCommand {
  command: string;
  category: string;
  menuCategory?: string;
  description: string;
  usage?: string;
  access: string;
  implementationStatus?: 'live' | 'requires_voice_worker' | 'requires_admin_setup';
}

const TEN_CATEGORY_META: Array<{
  id: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  accent: string;
}> = [
  { id: 'all', label: 'All Categories', icon: Terminal, accent: 'text-amber-300 border-amber-400/40' },
  { id: 'Ranking', label: 'Ranking', icon: Trophy, accent: 'text-amber-300 border-amber-400/40' },
  { id: 'Music', label: 'Music', icon: Music, accent: 'text-purple-300 border-purple-400/40' },
  { id: 'Video', label: 'Video', icon: Film, accent: 'text-sky-300 border-sky-400/40' },
  { id: 'Sticker', label: 'Sticker', icon: Sticker, accent: 'text-amber-300 border-amber-400/40' },
  { id: 'Group Management', label: 'Group Management', icon: Shield, accent: 'text-sky-300 border-sky-400/40' },
  { id: 'Admin', label: 'Admin', icon: Shield, accent: 'text-purple-300 border-purple-400/40' },
  { id: 'Owner', label: 'Owner', icon: Crown, accent: 'text-amber-300 border-amber-400/40' },
  { id: 'AI', label: 'AI', icon: Sparkles, accent: 'text-purple-300 border-purple-400/40' },
  { id: 'Utility', label: 'Utility', icon: Wrench, accent: 'text-sky-300 border-sky-400/40' },
  { id: 'Settings', label: 'Settings', icon: Settings, accent: 'text-zinc-300 border-zinc-400/40' },
];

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

  const countsByMenuCategory = useMemo(() => {
    const counts: Record<string, number> = { all: commands.length };
    for (const cmd of commands) {
      const cat = cmd.menuCategory || 'Utility';
      counts[cat] = (counts[cat] || 0) + 1;
    }
    return counts;
  }, [commands]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return commands.filter((c) => {
      const menuCat = c.menuCategory || 'Utility';
      if (selectedCategory !== 'all' && menuCat !== selectedCategory) return false;
      if (!q) return true;
      return (
        c.command.toLowerCase().includes(q) ||
        c.description.toLowerCase().includes(q) ||
        menuCat.toLowerCase().includes(q) ||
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
              KRISH GROUP RANKING PRO · CATEGORIZED COMMAND CENTER
            </p>
            <h1 className="ultra-gradient-text mt-1 font-display text-2xl font-bold tracking-tight sm:text-3xl">
              Categorized Command Menu &amp; Permissions
            </h1>
            <p className="mt-1.5 max-w-2xl text-xs leading-relaxed text-zinc-400">
              {commands.length.toLocaleString()} backend-registered commands organized across Ranking, Music, Video, Sticker, Group Management, Admin, Owner, AI, Utility, and Settings with honest runtime implementation status.
            </p>
          </div>
          <button
            type="button"
            onClick={() => fetchCommands()}
            disabled={loading}
            className="glass-btn-secondary inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin text-sky-400' : 'text-amber-300'}`} />
            Reload Registry
          </button>
        </div>

        {/* 10 Category Filter Pills */}
        <div className="mt-5 flex flex-wrap gap-2">
          {TEN_CATEGORY_META.map((cat) => {
            const Icon = cat.icon;
            const count = countsByMenuCategory[cat.id] ?? 0;
            const active = selectedCategory === cat.id;
            return (
              <button
                key={cat.id}
                type="button"
                onClick={() => setSelectedCategory(cat.id)}
                className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition-all ${
                  active
                    ? 'border-amber-400/60 bg-gradient-to-r from-amber-500/25 via-purple-500/20 to-sky-500/15 text-amber-200 shadow-[0_0_16px_-4px_rgba(245,196,81,0.45)]'
                    : 'border-white/10 bg-white/[0.03] text-zinc-400 hover:border-purple-400/35 hover:text-white'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{cat.label}</span>
                <span className="font-mono text-[10px] opacity-75">({count})</span>
              </button>
            );
          })}
        </div>

        {/* Search Input */}
        <div className="mt-4 relative">
          <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-zinc-500" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search any command (/play, /vplay, /kang, /calc, /autodelete, /donate, /free, /ban)..."
            className="glass-input w-full rounded-xl py-2.5 pr-4 pl-10 text-xs"
          />
        </div>
      </section>

      {error && (
        <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
          {error}
        </div>
      )}

      <section className="glass-panel overflow-hidden rounded-3xl">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-purple-500/20 px-6 py-4">
          <h2 className="flex items-center gap-2 font-display text-sm font-bold text-white">
            <Terminal className="h-4 w-4 text-amber-400" />
            Commands ({filtered.length.toLocaleString()})
          </h2>
          <span className="font-mono text-[11px] text-zinc-400">
            Format: Command · Category · Usage · Required Permissions · Live Status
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
                <tr className="border-b border-purple-500/15 font-mono text-[11px] text-zinc-400 uppercase">
                  <th className="px-6 py-3">Command</th>
                  <th className="px-4 py-3">Category</th>
                  <th className="px-4 py-3">Permissions</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Description &amp; Usage</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06]">
                {filtered.map((cmd, idx) => {
                  const status = cmd.implementationStatus || 'live';
                  return (
                    <tr
                      key={`${cmd.command}-${idx}`}
                      className="transition hover:bg-purple-500/[0.06]"
                    >
                      <td className="px-6 py-3 font-mono font-bold whitespace-nowrap text-amber-300">
                        /{cmd.command}
                      </td>
                      <td className="px-4 py-3 font-mono text-[11px] whitespace-nowrap text-sky-300">
                        {cmd.menuCategory || cmd.category}
                      </td>
                      <td className="px-4 py-3 font-mono text-[11px] whitespace-nowrap">
                        <span
                          className={
                            cmd.access === 'admin'
                              ? 'text-purple-300'
                              : cmd.access === 'group_admin'
                                ? 'text-amber-300'
                                : cmd.access === 'broadcast_user'
                                  ? 'text-sky-300'
                                  : 'text-emerald-400'
                          }
                        >
                          {cmd.access}
                        </span>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        {status === 'requires_voice_worker' ? (
                          <span className="inline-flex items-center gap-1 rounded-md border border-amber-400/35 bg-amber-500/15 px-2 py-0.5 font-mono text-[10px] text-amber-200">
                            Queue Live · VC Needs Worker
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded-md border border-emerald-400/35 bg-emerald-500/15 px-2 py-0.5 font-mono text-[10px] text-emerald-300">
                            <CheckCircle2 className="h-3 w-3" />
                            Live
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-zinc-200">
                        <p>{cmd.description}</p>
                        <p className="mt-0.5 font-mono text-[11px] text-zinc-400">
                          Usage: {cmd.usage || `/${cmd.command}`}
                        </p>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};
