import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  ArrowRight,
  Crown,
  ExternalLink,
  Flame,
  Globe,
  MessageSquare,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Trophy,
  Users,
  Wand2,
  Zap,
} from 'lucide-react';
import heroBannerImg from '../assets/images/hero_royal_ecosystem_1796667194209.jpg';
import { IntegrationBanner } from '../components/IntegrationBanner';
import { BOT_ADD_TO_GROUP_URL, type RouteKey } from '../components/Layout';
import { apiRequest } from '../lib/api';
import type {
  DashboardPayload,
  LiveAiRecapPayload,
  LiveOverviewPayload,
} from '../types/api';

interface HomePageProps {
  data: DashboardPayload | null;
  loading: boolean;
  error: string | null;
  refreshingIntegration: boolean;
  onRefreshDashboard: (forceIntegration?: boolean) => void;
  onSelectGroup: (groupId: number) => void;
  onSelectUser: (telegramUserId: string) => void;
  onGlobalSearch: (query: string) => void;
  onNavigate: (route: RouteKey) => void;
  onOpenConnect: (mode: 'group' | 'channel') => void;
}

export const HomePage: React.FC<HomePageProps> = ({
  data,
  loading,
  error,
  refreshingIntegration,
  onRefreshDashboard,
  onSelectGroup,
  onSelectUser,
  onGlobalSearch,
  onNavigate,
  onOpenConnect,
}) => {
  const [heroImgFailed, setHeroImgFailed] = useState(false);
  const [overview, setOverview] = useState<LiveOverviewPayload | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(true);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [groupTab, setGroupTab] = useState<'top' | 'active'>('top');

  const [aiRecap, setAiRecap] = useState<LiveAiRecapPayload | null>(null);
  const [generatingRecap, setGeneratingRecap] = useState(false);

  const loadOverview = useCallback(async (force = false) => {
    setOverviewLoading(true);
    setOverviewError(null);
    try {
      const res = await apiRequest<LiveOverviewPayload>(
        force ? '/api/live/overview?refresh=true' : '/api/live/overview'
      );
      setOverview(res);
      if (res.cachedAiRecap) {
        setAiRecap(res.cachedAiRecap);
      }
    } catch (err) {
      setOverviewError(err instanceof Error ? err.message : 'Unable to load live leaderboard overview.');
    } finally {
      setOverviewLoading(false);
    }
  }, []);

  useEffect(() => {
    loadOverview(false);
  }, [loadOverview]);

  const handleGenerateAiRecap = async () => {
    setGeneratingRecap(true);
    try {
      const res = await apiRequest<LiveAiRecapPayload>('/api/live/ai-recap', {
        method: 'POST',
      });
      setAiRecap(res);
    } catch {
      // Fall back to deterministic overview recaps cleanly
    } finally {
      setGeneratingRecap(false);
    }
  };

  const handleHeroSearch = (e: React.FormEvent) => {
    e.preventDefault();
    onGlobalSearch(searchTerm.trim());
  };

  if ((loading || overviewLoading) && !overview && !data) {
    return (
      <div className="space-y-6">
        <div className="glass-panel h-56 skeleton-shimmer rounded-3xl" />
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-7">
          {Array.from({ length: 7 }).map((_, i) => (
            <div key={i} className="glass-panel h-24 skeleton-shimmer rounded-2xl" />
          ))}
        </div>
      </div>
    );
  }

  if ((error || overviewError) && !overview && !data) {
    return (
      <div className="glass-panel rounded-2xl border border-rose-400/35 p-6 text-sm text-rose-100">
        <p className="font-semibold">Unable to load live leaderboard data</p>
        <p className="mt-1 text-xs text-rose-200/80">{overviewError || error}</p>
        <button
          type="button"
          onClick={() => {
            loadOverview(true);
            onRefreshDashboard(false);
          }}
          className="glass-btn-primary mt-3 rounded-xl px-4 py-2 text-xs font-bold"
        >
          Retry
        </button>
      </div>
    );
  }

  const stats = overview?.statistics;
  const displayedGroups =
    groupTab === 'top'
      ? overview?.topGroups || []
      : overview?.activeTelegramGroups || [];
  const topUsers = overview?.topUsers || [];
  const todayStats = overview?.todayActivity;
  const recaps = overview?.dataRecaps || [];

  const statCards = [
    {
      label: 'Registered Groups',
      value: stats?.registeredGroups ?? data?.kpis.registeredGroups ?? 0,
      accent: 'text-sky-300',
    },
    {
      label: 'Active Groups',
      value: stats?.activeGroups ?? data?.kpis.registeredGroups ?? 0,
      accent: 'text-emerald-300',
    },
    {
      label: 'Registered Users',
      value: stats?.registeredUsers ?? 0,
      accent: 'text-amber-300',
    },
    {
      label: 'Active Users (7d)',
      value: stats?.activeUsers ?? 0,
      accent: 'text-sky-300',
    },
    {
      label: 'Total Messages',
      value: stats?.totalMessages ?? data?.kpis.totalVerifiedEventsAllTime ?? 0,
      accent: 'text-white',
    },
    {
      label: 'Messages Today',
      value: stats?.messagesToday ?? data?.kpis.todayMessages ?? 0,
      accent: 'text-amber-300',
    },
    {
      label: 'Messages This Week',
      value: stats?.messagesThisWeek ?? 0,
      accent: 'text-sky-300',
    },
  ];

  return (
    <div className="space-y-7">
      <IntegrationBanner
        integration={data?.integration ?? null}
        maintenanceMode={data?.maintenanceMode}
        refreshing={refreshingIntegration}
        onRefresh={() => {
          onRefreshDashboard(true);
          loadOverview(true);
        }}
        onOpenSetup={() => onNavigate('help')}
      />

      {/* Hero Portal Banner + Instant Search + Primary Add CTA */}
      <section className="relative overflow-hidden rounded-3xl border border-sky-400/25 bg-[#070e21]">
        {!heroImgFailed ? (
          <img
            src={heroBannerImg}
            alt="KRISH GROUP RANKING PRO"
            referrerPolicy="no-referrer"
            onError={() => setHeroImgFailed(true)}
            className="absolute inset-0 h-full w-full object-cover opacity-30"
          />
        ) : null}
        <div
          aria-hidden="true"
          className="absolute inset-0 bg-gradient-to-br from-[#060c1d]/95 via-[#0a1430]/90 to-[#060b18]/96"
        />

        <div className="relative z-10 grid grid-cols-1 gap-6 p-6 sm:p-8 lg:grid-cols-12 lg:items-center">
          <div className="space-y-4 lg:col-span-7">
            <p className="font-mono text-xs font-bold tracking-[0.2em] text-amber-300">
              ୨୧ KRISH GROUP ୨୧ · LIVE LEADERBOARD PORTAL
            </p>
            <h1 className="font-display text-2xl font-extrabold tracking-tight text-white sm:text-4xl">
              KRISH GROUP RANKING PRO
            </h1>
            <p className="max-w-2xl text-sm leading-relaxed text-slate-300">
              Live rankings for Telegram communities and active members powered by real-time PostgreSQL telemetry, verified XP progression, today&apos;s activity tracking, and AI activity recaps.
            </p>

            {/* Working Portal Search Bar */}
            <form onSubmit={handleHeroSearch} className="flex flex-col gap-2.5 sm:flex-row">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-sky-400" />
                <input
                  type="text"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder="Search group name, @username, or Telegram ID…"
                  className="glass-input w-full rounded-xl py-2.5 pr-4 pl-10 text-sm"
                />
              </div>
              <button
                type="submit"
                className="glass-btn-neon-blue inline-flex min-h-[44px] shrink-0 items-center justify-center gap-2 rounded-xl px-5 py-2.5 text-xs font-bold whitespace-nowrap"
              >
                <Search className="h-4 w-4" />
                Search Portal
              </button>
            </form>
          </div>

          <div className="flex flex-col gap-3 rounded-2xl border border-amber-400/25 bg-[#091228]/90 p-5 lg:col-span-5">
            <div className="flex items-center justify-between">
              <span className="font-mono text-xs font-bold text-amber-300 uppercase">
                Deploy In Your Community
              </span>
              <span className="font-mono text-xs text-sky-300 tabular-nums">
                {stats?.totalCommands ? `${stats.totalCommands.toLocaleString()} commands` : 'Live commands'}
              </span>
            </div>
            <p className="text-xs leading-relaxed text-slate-300">
              Add <span className="font-mono text-white">@cchatfightbot</span> to your Telegram group to start tracking live group rank, member XP, anti-spam protection, games, and weekly recaps automatically.
            </p>
            <div className="flex flex-wrap gap-2.5 pt-1">
              <a
                href={BOT_ADD_TO_GROUP_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="glass-btn-primary inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-xs font-extrabold whitespace-nowrap"
              >
                <ExternalLink className="h-4 w-4" />
                ADD KRISH TO YOUR GROUP
              </a>
              <button
                type="button"
                onClick={() => onOpenConnect('group')}
                className="glass-btn-secondary inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl px-4 py-2.5 text-xs font-semibold whitespace-nowrap"
              >
                Link ID
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* Section 1: Live Global Statistics (Database-Backed) */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Globe className="h-4.5 w-4.5 text-sky-400" />
            <h2 className="font-display text-lg font-bold text-white">Global Statistics</h2>
          </div>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => loadOverview(true)}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-400 hover:text-white"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${overviewLoading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
            <button
              type="button"
              onClick={() => onNavigate('global-stats')}
              className="inline-flex items-center gap-1 text-xs font-semibold text-sky-300 hover:text-amber-300"
            >
              Full Telemetry <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-7">
          {statCards.map((card) => (
            <div key={card.label} className="glass-card-3d rounded-2xl p-4">
              <p className="text-[11px] font-medium text-slate-400">{card.label}</p>
              <p className={`mt-1.5 font-display text-2xl font-bold tabular-nums ${card.accent}`}>
                {card.value.toLocaleString()}
              </p>
            </div>
          ))}
        </div>
      </section>

      {/* Section 2: Top Groups & Active Telegram Groups */}
      <section className="glass-panel rounded-2xl p-5 sm:p-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Trophy className="h-5 w-5 text-amber-400" />
              <h2 className="font-display text-lg font-bold text-white">
                {groupTab === 'top' ? 'Top Groups' : 'Active Telegram Groups'}
              </h2>
            </div>
            <p className="mt-0.5 text-xs text-slate-400">
              Live verified groups ranked by activity score, weekly volume, and member count.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-xl border border-sky-400/20 bg-[#081024] p-1">
              <button
                type="button"
                onClick={() => setGroupTab('top')}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                  groupTab === 'top'
                    ? 'bg-sky-500/25 text-amber-300'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                Top Groups
              </button>
              <button
                type="button"
                onClick={() => setGroupTab('active')}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                  groupTab === 'active'
                    ? 'bg-sky-500/25 text-amber-300'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                Active Now
              </button>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('groups')}
              className="inline-flex items-center gap-1 rounded-xl border border-amber-400/35 bg-amber-500/10 px-3 py-1.5 text-xs font-bold text-amber-300 hover:bg-amber-500/20"
            >
              All Groups <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {displayedGroups.length === 0 ? (
          <div className="rounded-xl border border-dashed border-sky-400/20 p-8 text-center">
            <p className="text-sm font-semibold text-white">No active Telegram groups found</p>
            <p className="mt-1 text-xs text-slate-400">
              Add @cchatfightbot to your group to appear here automatically.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-sky-400/15 text-[11px] font-semibold text-slate-400 uppercase">
                  <th className="py-3 pr-3">Rank</th>
                  <th className="px-3 py-3">Group Name</th>
                  <th className="px-3 py-3 text-right">Members</th>
                  <th className="px-3 py-3 text-right">This Week</th>
                  <th className="px-3 py-3 text-right">Today</th>
                  <th className="px-3 py-3 text-right">Activity Score</th>
                  <th className="py-3 pl-3 text-right">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06] tabular-nums">
                {displayedGroups.map((g, idx) => (
                  <tr key={g.id} className="transition-colors hover:bg-sky-500/[0.06]">
                    <td className="py-3 pr-3 font-mono font-bold">
                      <span className={idx < 3 ? 'text-amber-300' : 'text-slate-200'}>
                        #{g.rank}
                      </span>
                    </td>
                    <td className="px-3 py-3">
                      <button
                        type="button"
                        onClick={() => onSelectGroup(g.id)}
                        className="text-left group"
                      >
                        <p className="font-semibold text-white group-hover:text-sky-300">
                          {g.title}
                        </p>
                        <p className="font-mono text-[11px] text-slate-400">
                          {g.username ? `@${g.username}` : g.telegramChatId}
                          {g.countryCode ? ` · ${g.countryCode}` : ''}
                        </p>
                      </button>
                    </td>
                    <td className="px-3 py-3 text-right text-slate-200">
                      {g.memberCount.toLocaleString()}
                    </td>
                    <td className="px-3 py-3 text-right font-mono text-sky-300">
                      {g.messagesThisWeek.toLocaleString()}
                    </td>
                    <td className="px-3 py-3 text-right font-mono text-emerald-300">
                      {g.messagesToday.toLocaleString()}
                    </td>
                    <td className="px-3 py-3 text-right font-mono font-bold text-amber-300">
                      {g.activityScore.toFixed(1)}
                    </td>
                    <td className="py-3 pl-3 text-right">
                      <button
                        type="button"
                        onClick={() => onSelectGroup(g.id)}
                        className="inline-flex items-center gap-1 rounded-lg border border-sky-400/25 bg-sky-500/10 px-2.5 py-1 text-[11px] font-semibold text-sky-300 hover:bg-sky-500/20"
                      >
                        Open <ArrowRight className="h-3 w-3" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Section 3 & 4: User Leaderboard + Today's Activity */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Top Users / User Leaderboard */}
        <section className="glass-panel rounded-2xl p-5 sm:p-6 lg:col-span-7">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="flex items-center gap-2">
                <Users className="h-5 w-5 text-sky-400" />
                <h2 className="font-display text-lg font-bold text-white">Top Users</h2>
              </div>
              <p className="mt-0.5 text-xs text-slate-400">
                Global member leaderboard ranked by score, messages, and XP level.
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('users')}
              className="inline-flex items-center gap-1 rounded-xl border border-sky-400/30 bg-sky-500/10 px-3 py-1.5 text-xs font-semibold text-sky-300 hover:bg-sky-500/20"
            >
              User Leaderboard <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>

          {topUsers.length === 0 ? (
            <p className="py-6 text-center text-xs text-slate-400">
              No ranked members recorded yet.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-sky-400/15 text-[11px] font-semibold text-slate-400 uppercase">
                    <th className="py-2.5 pr-2">Rank</th>
                    <th className="px-2 py-2.5">Member</th>
                    <th className="px-2 py-2.5 text-right">Msgs</th>
                    <th className="px-2 py-2.5 text-right">XP / Lv</th>
                    <th className="py-2.5 pl-2 text-right">Score</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.06] tabular-nums">
                  {topUsers.slice(0, 10).map((u) => (
                    <tr
                      key={u.telegramUserId}
                      onClick={() => onSelectUser(u.telegramUserId)}
                      className="cursor-pointer transition-colors hover:bg-sky-500/[0.06]"
                    >
                      <td className="py-2.5 pr-2 font-mono font-bold">
                        <span className={u.rank <= 3 ? 'text-amber-300' : 'text-slate-300'}>
                          #{u.rank}
                        </span>
                      </td>
                      <td className="px-2 py-2.5">
                        <p className="font-semibold text-white hover:text-sky-300">
                          {u.displayName}
                        </p>
                        <p className="font-mono text-[11px] text-slate-400">
                          {u.username ? `@${u.username}` : `ID ${u.telegramUserId}`}
                          {u.primaryGroupTitle ? ` · ${u.primaryGroupTitle}` : ''}
                        </p>
                      </td>
                      <td className="px-2 py-2.5 text-right font-mono text-slate-200">
                        {u.messages.toLocaleString()}
                      </td>
                      <td className="px-2 py-2.5 text-right font-mono text-sky-300">
                        Lv.{u.level} · {u.xp.toLocaleString()}
                      </td>
                      <td className="py-2.5 pl-2 text-right font-mono font-bold text-amber-300">
                        {u.rankingScore.toLocaleString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Today's Activity */}
        <section className="glass-panel flex flex-col justify-between rounded-2xl p-5 sm:p-6 lg:col-span-5">
          <div>
            <div className="mb-4 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Flame className="h-5 w-5 text-amber-400" />
                <h2 className="font-display text-lg font-bold text-white">Today&apos;s Activity</h2>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('today')}
                className="inline-flex items-center gap-1 text-xs font-semibold text-amber-300 hover:underline"
              >
                Today Page <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="grid grid-cols-3 gap-2.5">
              <div className="rounded-xl border border-sky-400/20 bg-[#081126] p-3">
                <p className="text-[10px] font-semibold text-slate-400 uppercase">Messages</p>
                <p className="mt-1 font-display text-lg font-bold text-amber-300 tabular-nums">
                  {(todayStats?.messagesToday ?? 0).toLocaleString()}
                </p>
              </div>
              <div className="rounded-xl border border-sky-400/20 bg-[#081126] p-3">
                <p className="text-[10px] font-semibold text-slate-400 uppercase">Groups</p>
                <p className="mt-1 font-display text-lg font-bold text-sky-300 tabular-nums">
                  {(todayStats?.activeGroupsToday ?? 0).toLocaleString()}
                </p>
              </div>
              <div className="rounded-xl border border-sky-400/20 bg-[#081126] p-3">
                <p className="text-[10px] font-semibold text-slate-400 uppercase">Users</p>
                <p className="mt-1 font-display text-lg font-bold text-emerald-300 tabular-nums">
                  {(todayStats?.activeUsersToday ?? 0).toLocaleString()}
                </p>
              </div>
            </div>

            <div className="mt-4 space-y-2">
              <p className="text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
                Active Communities Today ({todayStats?.scoreDate || 'UTC'})
              </p>
              {(todayStats?.topGroupsToday || []).length === 0 ? (
                <div className="rounded-xl border border-dashed border-sky-400/20 p-5 text-center text-xs text-slate-400">
                  Waiting for today&apos;s first verified Telegram messages.
                </div>
              ) : (
                <div className="divide-y divide-white/[0.06]">
                  {(todayStats?.topGroupsToday || []).slice(0, 5).map((g) => (
                    <button
                      key={g.id}
                      type="button"
                      onClick={() => onSelectGroup(g.id)}
                      className="flex w-full items-center justify-between gap-3 py-2.5 text-left transition-colors hover:bg-white/[0.03]"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-xs font-semibold text-white">{g.title}</p>
                        <p className="font-mono text-[11px] text-slate-400 tabular-nums">
                          {g.activeParticipantsToday.toLocaleString()} active users · +{g.joinsToday} joins
                        </p>
                      </div>
                      <div className="shrink-0 text-right font-mono tabular-nums">
                        <p className="text-xs font-bold text-amber-300">
                          {g.messagesToday.toLocaleString()} msgs
                        </p>
                        <p className="text-[10px] text-sky-300">{g.scoreToday.toFixed(1)} pts</p>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={() => onNavigate('today')}
            className="glass-btn-secondary mt-4 inline-flex w-full items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-xs font-semibold"
          >
            <Activity className="h-4 w-4 text-sky-400" />
            Explore Today&apos;s Live Stream
          </button>
        </section>
      </div>

      {/* Section 5: AI Activity Recaps */}
      <section className="glass-panel rounded-2xl p-5 sm:p-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Sparkles className="h-5 w-5 text-sky-400" />
              <h2 className="font-display text-lg font-bold text-white">AI Activity Recaps</h2>
            </div>
            <p className="mt-0.5 text-xs text-slate-400">
              Real-time community insights grounded strictly in live PostgreSQL metrics.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={generatingRecap}
              onClick={handleGenerateAiRecap}
              className="glass-btn-neon-blue inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold disabled:opacity-60"
            >
              <Sparkles className="h-3.5 w-3.5" />
              {generatingRecap ? 'Generating Recap…' : 'Generate AI Recap'}
            </button>
            <button
              type="button"
              onClick={() => onNavigate('ai-recaps')}
              className="glass-btn-secondary inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold"
            >
              Open Recaps <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {aiRecap && (
          <div className="mb-4 rounded-2xl border border-amber-400/30 bg-[#0a142d] p-4">
            <div className="mb-1.5 flex items-center justify-between text-[11px] font-mono text-amber-300">
              <span>
                {aiRecap.source === 'generated' && aiRecap.model
                  ? `AI BRIEFING · ${aiRecap.model}`
                  : 'LIVE DATA BRIEFING'}
              </span>
              <span>{new Date(aiRecap.generatedAt).toLocaleTimeString()}</span>
            </div>
            <p className="text-sm leading-relaxed text-slate-100">{aiRecap.narrative}</p>
          </div>
        )}

        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          {recaps.map((recap) => (
            <button
              key={recap.id}
              type="button"
              onClick={() => {
                if (recap.targetType === 'group' && recap.targetId) {
                  onSelectGroup(Number(recap.targetId));
                } else if (recap.targetType === 'user' && recap.targetId) {
                  onSelectUser(recap.targetId);
                } else {
                  onNavigate('ai-recaps');
                }
              }}
              className="glass-card-3d rounded-2xl p-4 text-left"
            >
              <p className="font-mono text-[11px] font-bold text-sky-300 uppercase">
                {recap.label}
              </p>
              <p className="mt-1 truncate font-display text-base font-bold text-white">
                {recap.headline}
              </p>
              <p className="mt-0.5 font-mono text-sm font-bold text-amber-300 tabular-nums">
                {recap.metric}
              </p>
              <p className="mt-2 text-xs leading-relaxed text-slate-400">{recap.detail}</p>
            </button>
          ))}
        </div>
      </section>

      {/* Section 6: Premium Features Showcase */}
      <section className="glass-panel rounded-2xl p-5 sm:p-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Crown className="h-5 w-5 text-amber-400" />
              <h2 className="font-display text-lg font-bold text-white">
                KRISH Pro &amp; Bot Feature Suite
              </h2>
            </div>
            <p className="mt-0.5 text-xs text-slate-400">
              Complete suite of ranking, protection, games, AI studio, and Telegram Stars utilities.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('pro')}
            className="glass-btn-primary inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold"
          >
            Explore Pro Features <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {[
            {
              route: 'groups' as RouteKey,
              icon: Trophy,
              title: 'Live Group & User Rankings',
              desc: 'Daily, weekly, monthly, and all-time rankings backed by PostgreSQL anti-spam scoring.',
              accent: 'text-amber-300',
            },
            {
              route: 'security-center' as RouteKey,
              icon: ShieldCheck,
              title: 'Group Protection & Locks',
              desc: 'Anti-spam, anti-flood, anti-link, /tagall controls, and verified moderation rules.',
              accent: 'text-sky-300',
            },
            {
              route: 'pic-work' as RouteKey,
              icon: Wand2,
              title: 'AI Photo & Sticker Studio',
              desc: 'PIC WORK Studio filters, background cleanup, and 512×512 Telegram WebP sticker creator.',
              accent: 'text-amber-300',
            },
            {
              route: 'command-center' as RouteKey,
              icon: Zap,
              title: stats?.totalCommands
                ? `${stats.totalCommands.toLocaleString()} Bot Commands`
                : 'Verified Bot Commands',
              desc: 'Games, economy, giveaways, music tools, AI chat, and owner utilities via @cchatfightbot.',
              accent: 'text-sky-300',
            },
          ].map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.title}
                type="button"
                onClick={() => onNavigate(item.route)}
                className="glass-card-3d rounded-2xl p-4 text-left"
              >
                <Icon className={`h-5 w-5 ${item.accent}`} />
                <h3 className="mt-3 font-display text-sm font-bold text-white">{item.title}</h3>
                <p className="mt-1 text-xs leading-relaxed text-slate-400">{item.desc}</p>
              </button>
            );
          })}
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-sky-400/20 bg-[#081126] px-4 py-3 text-xs">
          <div className="flex items-center gap-2 text-slate-300">
            <MessageSquare className="h-4 w-4 text-amber-300 shrink-0" />
            <span>
              Bot Policy:{' '}
              <strong className="text-white">
                {overview?.proSummary.memberPaidMode
                  ? `${overview.proSummary.monthlyStars} ⭐ / ${overview.proSummary.monthlyDays}d Member VIP`
                  : 'Open Access · All Core Bot Features Active'}
              </strong>
            </span>
          </div>
          <a
            href={BOT_ADD_TO_GROUP_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 font-bold text-amber-300 hover:underline"
          >
            Add @cchatfightbot to Group <ExternalLink className="h-3.5 w-3.5" />
          </a>
        </div>
      </section>
    </div>
  );
};
