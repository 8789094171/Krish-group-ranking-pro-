import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  AtSign,
  Award,
  Bell,
  Bot,
  Copy,
  Cpu,
  Database,
  LogIn,
  Megaphone,
  MessageSquare,
  Music,
  Radio,
  RefreshCw,
  Sparkles,
  Square,
  Terminal,
  Trophy,
  Users,
  Zap,
} from 'lucide-react';
import { GrowthCenterSection } from '../components/GrowthCenterSection';
import { IntegrationBanner } from '../components/IntegrationBanner';
import type { RouteKey } from '../components/Layout';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';
import type {
  DashboardPayload,
  SystemOverviewResponse,
  UserDashboardResponse,
} from '../types/api';

interface UltraMetricsResponse {
  kpis: {
    totalMembers: number;
    trackedGroupMembers: number;
    totalTelegramUsers: number;
    dmEligibleUsers: number;
    totalGroups: number;
    activeGroups: number;
    totalChannels: number;
    activeChannels: number;
    totalChannelSubscribers: number;
    totalMessages: number;
    totalVerifiedEvents: number;
    rejectedSpam: number;
    totalXp: number;
    activeBots: number;
    totalRegisteredBots: number;
    totalCloneBots: number;
    activeCloneBots: number;
    activeTagTasks: number;
    totalTagTasks: number;
    totalTaggedMembers: number;
    aiChatSessions: number;
  };
  onlineStatus: {
    mainBotOnline: boolean;
    mainBotUsername: string | null;
    mainBotMode: string;
    totalCommands: number;
    aiConfigured: boolean;
    firebaseConfigured: boolean;
    databaseHealthy: boolean;
  };
  broadcastStats: {
    totalJobs: number;
    runningJobs: number;
    completedJobs: number;
    totalSent: number;
    totalFailed: number;
    totalSkipped: number;
    recentJobs: Array<{
      id: number;
      title: string;
      targetType: string;
      status: string;
      sentCount: number;
      failedCount: number;
      totalRecipients: number;
      createdAt: string;
    }>;
  };
  liveRanking: Array<{
    id: number;
    rank: number;
    title: string;
    username: string | null;
    memberCount: number;
    score: number;
    xp: number;
    level: number;
    events: number;
    countryCode: string | null;
    lastEventAt: string | null;
  }>;
  recentActivities: Array<{
    id: number;
    groupId: number;
    groupTitle: string;
    eventType: string;
    pointsAwarded: number;
    isAccepted: boolean;
    rejectionReason: string | null;
    timestamp: string;
  }>;
  systemHealth: {
    dbLatencyMs: number;
    uptimeSeconds: number;
    memoryUsedMb: number;
    nodeVersion: string;
    environment: string;
    firebaseProjectId: string;
    viewerAuthenticated: boolean;
  };
}

interface DashboardPageProps {
  platformData: DashboardPayload | null;
  refreshingIntegration: boolean;
  onRefreshPlatform: (forceIntegration?: boolean) => void;
  onSelectGroup: (groupId: number) => void;
  onSelectChannel: (channelId: number) => void;
  onNavigate: (route: RouteKey) => void;
  onOpenConnect: (mode: 'group' | 'channel') => void;
}

type DashboardTab = 'operations' | 'tags_logs' | 'assets';

function formatShortTime(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toISOString().replace('T', ' ').slice(5, 19);
}

function getMusicWorkerLabel(
  status?: SystemOverviewResponse['music']['workerStatus']
): { label: string; colorClass: string } {
  switch (status) {
    case 'connected':
      return { label: 'CONNECTED', colorClass: 'text-emerald-400' };
    case 'pending_authorization':
      return { label: 'ASSISTANT PENDING', colorClass: 'text-amber-400' };
    case 'unreachable':
      return { label: 'UNREACHABLE', colorClass: 'text-rose-400' };
    case 'error':
      return { label: 'ERROR', colorClass: 'text-rose-400' };
    default:
      return { label: 'NOT DEPLOYED', colorClass: 'text-slate-400' };
  }
}

export const DashboardPage: React.FC<DashboardPageProps> = ({
  platformData,
  refreshingIntegration,
  onRefreshPlatform,
  onSelectGroup,
  onSelectChannel,
  onNavigate,
  onOpenConnect,
}) => {
  const { user, loading: authLoading, getIdToken } = useAuth();
  const [ultra, setUltra] = useState<UltraMetricsResponse | null>(null);
  const [data, setData] = useState<UserDashboardResponse | null>(null);
  const [overview, setOverview] = useState<SystemOverviewResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<DashboardTab>('operations');
  const [logFilter, setLogFilter] = useState<'all' | 'errors'>('all');
  const [stoppingTaskId, setStoppingTaskId] = useState<number | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  const loadDashboardData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const token = user ? await getIdToken() : null;
      const ultraPromise = apiRequest<UltraMetricsResponse>('/api/dashboard/ultra-metrics', {
        token,
      });

      if (user && token) {
        const [ultraRes, userRes, overviewRes] = await Promise.all([
          ultraPromise,
          apiRequest<UserDashboardResponse>('/api/user/dashboard', { token }),
          apiRequest<SystemOverviewResponse>('/api/dashboard/system-overview', { token }),
        ]);
        setUltra(ultraRes);
        setData(userRes);
        setOverview(overviewRes);
      } else {
        const ultraRes = await ultraPromise;
        setUltra(ultraRes);
        setData(null);
        setOverview(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load dashboard telemetry.');
    } finally {
      setLoading(false);
    }
  }, [user, getIdToken]);

  useEffect(() => {
    loadDashboardData();
  }, [loadDashboardData]);

  const handleStopTagTask = async (taskId: number) => {
    if (!user) return;
    setStoppingTaskId(taskId);
    setActionNotice(null);
    try {
      const token = await getIdToken();
      await apiRequest(`/api/tag-tasks/${taskId}/stop`, {
        method: 'POST',
        token,
      });
      setActionNotice(`Tag Task #${taskId} stopped immediately.`);
      await loadDashboardData();
    } catch (err) {
      setError(err instanceof Error ? err.message : `Unable to stop Tag Task #${taskId}.`);
    } finally {
      setStoppingTaskId(null);
    }
  };

  if (authLoading && !ultra) {
    return <div className="glass-panel h-64 animate-pulse rounded-2xl" />;
  }

  const notifList = data?.notifications?.items ?? data?.notifications?.notifications ?? [];
  const connectedBotsList = data?.connectedBots ?? [];
  const musicMeta = getMusicWorkerLabel(overview?.music.workerStatus);
  const displayedLogs =
    logFilter === 'errors' ? overview?.errorLogs ?? [] : overview?.recentLogs ?? [];
  const kpis = ultra?.kpis;
  const online = ultra?.onlineStatus;
  const health = ultra?.systemHealth;
  const bStats = ultra?.broadcastStats;

  return (
    <div className="space-y-6">
      <IntegrationBanner
        integration={platformData?.integration ?? null}
        maintenanceMode={platformData?.maintenanceMode}
        refreshing={refreshingIntegration}
        onRefresh={() => onRefreshPlatform(true)}
        onOpenSetup={() => onNavigate('help')}
      />

      {/* ULTRA PRO MAX Header Bar */}
      <section className="glass-panel relative overflow-hidden rounded-3xl p-6">
        <div
          className="pointer-events-none absolute -top-20 right-0 h-56 w-72 rounded-full bg-gradient-to-br from-violet-600/25 via-blue-600/20 to-cyan-400/20 blur-3xl"
          aria-hidden="true"
        />
        <div className="relative flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-3">
              <h1 className="ultra-gradient-text font-display text-2xl font-bold tracking-tight sm:text-3xl">
                KRISH GROUP RANKING PRO
              </h1>
              <span className="rounded-lg border border-cyan-400/30 bg-cyan-500/12 px-2 py-0.5 font-mono text-[11px] font-bold text-cyan-300">
                ULTRA PRO MAX
              </span>
            </div>
            <p className="mt-1.5 text-xs text-slate-300">
              {user && data
                ? `${data.profile.displayName || 'Operator'} · ${
                    data.profile.role === 'admin'
                      ? 'Platform Administrator — real-time PostgreSQL, Firebase Auth, Telegram Bot Engine, Clone Network, Tag System & KRISH AI.'
                      : 'Verified Workspace — live group rankings, tag tasks, clone bots, and broadcast telemetry.'
                  }`
                : 'Live real-time platform overview powered by Cloud SQL PostgreSQL, Firebase Auth, Telegram Bot API, and KRISH AI.'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => loadDashboardData()}
              disabled={loading}
              className="glass-btn-secondary inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl px-3.5 py-2 text-xs font-semibold disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh Live
            </button>
            {user ? (
              <>
                <button
                  type="button"
                  onClick={() => onOpenConnect('group')}
                  className="glass-btn-primary whitespace-nowrap rounded-xl px-3.5 py-2 text-xs font-semibold"
                >
                  + Add Group
                </button>
                <button
                  type="button"
                  onClick={() => onOpenConnect('channel')}
                  className="glass-btn-secondary whitespace-nowrap rounded-xl px-3.5 py-2 text-xs font-semibold"
                >
                  + Add Channel
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => onNavigate('login')}
                className="glass-btn-primary inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl px-4 py-2 text-xs font-semibold"
              >
                <LogIn className="h-3.5 w-3.5" />
                Sign In for Controls
              </button>
            )}
          </div>
        </div>

        {error && (
          <div className="mt-4 rounded-xl border border-rose-400/35 bg-rose-500/12 px-4 py-3 text-xs text-rose-200">
            {error}
          </div>
        )}
        {actionNotice && (
          <div className="mt-4 rounded-xl border border-emerald-400/35 bg-emerald-500/12 px-4 py-3 text-xs text-emerald-200">
            {actionNotice}
          </div>
        )}
      </section>

      {/* 8 Real-Time 3D Glass KPI Cards (All Required Metrics) */}
      <section className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {/* 1. Total Members */}
        <button
          type="button"
          onClick={() => onNavigate('my-groups')}
          className="glass-card-3d rounded-2xl p-5 text-left"
        >
          <div className="flex items-center justify-between text-xs font-semibold text-slate-400">
            <span>Total Members</span>
            <Users className="h-4 w-4 text-cyan-400" />
          </div>
          <p className="mt-2 font-display text-2xl font-bold text-white tabular-nums sm:text-3xl">
            {(kpis?.totalMembers ?? 0).toLocaleString()}
          </p>
          <p className="mt-1 font-mono text-[11px] text-slate-400 tabular-nums">
            {(kpis?.trackedGroupMembers ?? 0).toLocaleString()} indexed ·{' '}
            {(kpis?.dmEligibleUsers ?? 0).toLocaleString()} DM ready
          </p>
        </button>

        {/* 2. Total Groups */}
        <button
          type="button"
          onClick={() => onNavigate('my-groups')}
          className="glass-card-3d rounded-2xl p-5 text-left"
        >
          <div className="flex items-center justify-between text-xs font-semibold text-slate-400">
            <span>Total Groups</span>
            <Trophy className="h-4 w-4 text-violet-400" />
          </div>
          <p className="mt-2 font-display text-2xl font-bold text-white tabular-nums sm:text-3xl">
            {(kpis?.totalGroups ?? 0).toLocaleString()}
          </p>
          <p className="mt-1 font-mono text-[11px] text-slate-400 tabular-nums">
            {(kpis?.activeGroups ?? 0).toLocaleString()} active ranked communities
          </p>
        </button>

        {/* 3. Total Channels */}
        <button
          type="button"
          onClick={() => onNavigate('my-channels')}
          className="glass-card-3d rounded-2xl p-5 text-left"
        >
          <div className="flex items-center justify-between text-xs font-semibold text-slate-400">
            <span>Total Channels</span>
            <Radio className="h-4 w-4 text-blue-400" />
          </div>
          <p className="mt-2 font-display text-2xl font-bold text-white tabular-nums sm:text-3xl">
            {(kpis?.totalChannels ?? 0).toLocaleString()}
          </p>
          <p className="mt-1 font-mono text-[11px] text-slate-400 tabular-nums">
            {(kpis?.totalChannelSubscribers ?? 0).toLocaleString()} total subscribers
          </p>
        </button>

        {/* 4. Total Messages */}
        <button
          type="button"
          onClick={() => onNavigate('analytics')}
          className="glass-card-3d rounded-2xl p-5 text-left"
        >
          <div className="flex items-center justify-between text-xs font-semibold text-slate-400">
            <span>Total Messages</span>
            <MessageSquare className="h-4 w-4 text-emerald-400" />
          </div>
          <p className="mt-2 font-display text-2xl font-bold text-white tabular-nums sm:text-3xl">
            {(kpis?.totalMessages ?? 0).toLocaleString()}
          </p>
          <p className="mt-1 font-mono text-[11px] text-slate-400 tabular-nums">
            {(kpis?.totalVerifiedEvents ?? 0).toLocaleString()} events ·{' '}
            {(kpis?.rejectedSpam ?? 0).toLocaleString()} spam blocked
          </p>
        </button>

        {/* 5. Total XP */}
        <button
          type="button"
          onClick={() => onNavigate('leaderboard')}
          className="glass-card-3d rounded-2xl p-5 text-left"
        >
          <div className="flex items-center justify-between text-xs font-semibold text-slate-400">
            <span>Total Platform XP</span>
            <Zap className="h-4 w-4 text-amber-400" />
          </div>
          <p className="mt-2 font-display text-2xl font-bold text-white tabular-nums sm:text-3xl">
            {(kpis?.totalXp ?? 0).toLocaleString()}
          </p>
          <p className="mt-1 font-mono text-[11px] text-slate-400 tabular-nums">
            Verified ranking progression XP
          </p>
        </button>

        {/* 6. Active Bots */}
        <button
          type="button"
          onClick={() => onNavigate('bots')}
          className="glass-card-3d rounded-2xl p-5 text-left"
        >
          <div className="flex items-center justify-between text-xs font-semibold text-slate-400">
            <span>Active Bots</span>
            <Bot className="h-4 w-4 text-cyan-400" />
          </div>
          <p className="mt-2 font-display text-2xl font-bold text-white tabular-nums sm:text-3xl">
            {kpis?.activeBots ?? 0}
            <span className="text-sm font-medium text-slate-400">
              {' '}
              / {kpis?.totalRegisteredBots ?? 1}
            </span>
          </p>
          <p className="mt-1 font-mono text-[11px] text-emerald-400">
            {online?.mainBotUsername ? `@${online.mainBotUsername}` : 'Main Bot'} ·{' '}
            {online?.totalCommands ?? 208} cmds
          </p>
        </button>

        {/* 7. Total Clone Bots */}
        <button
          type="button"
          onClick={() => onNavigate('bots')}
          className="glass-card-3d rounded-2xl p-5 text-left"
        >
          <div className="flex items-center justify-between text-xs font-semibold text-slate-400">
            <span>Total Clone Bots</span>
            <Copy className="h-4 w-4 text-violet-400" />
          </div>
          <p className="mt-2 font-display text-2xl font-bold text-white tabular-nums sm:text-3xl">
            {kpis?.totalCloneBots ?? 0}
          </p>
          <p className="mt-1 font-mono text-[11px] text-slate-400 tabular-nums">
            {kpis?.activeCloneBots ?? 0} active clones online
          </p>
        </button>

        {/* 8. Online Status & System Health */}
        <button
          type="button"
          onClick={() => onNavigate('help')}
          className="glass-card-3d rounded-2xl p-5 text-left"
        >
          <div className="flex items-center justify-between text-xs font-semibold text-slate-400">
            <span>Online &amp; Health</span>
            <Cpu className="h-4 w-4 text-emerald-400" />
          </div>
          <p className="mt-2 font-mono text-lg font-bold text-emerald-400 uppercase">
            {online?.mainBotOnline ? `ONLINE · ${online.mainBotMode}` : 'STANDBY'}
          </p>
          <p className="mt-1 font-mono text-[11px] text-slate-400 tabular-nums">
            DB {health?.dbLatencyMs ?? 0}ms · {health?.memoryUsedMb ?? 0}MB ·{' '}
            {online?.aiConfigured ? 'AI Ready' : 'AI Key Req'}
          </p>
        </button>
      </section>

      {/* Operations Shell with Preserved 3-Tab Navigation */}
      <div className="glass-panel overflow-hidden rounded-3xl">
        <nav className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 px-6">
          <div className="flex items-center gap-6">
            {[
              { id: 'operations' as const, label: 'Live Operations & Ranking' },
              {
                id: 'tags_logs' as const,
                label: `Tag Tasks & Logs (${overview?.errorLogs?.length ?? 0} errors)`,
              },
              { id: 'assets' as const, label: 'My Assets & Quota' },
            ].map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`border-b-2 py-3.5 text-xs font-semibold transition ${
                    active
                      ? 'border-cyan-400 text-white'
                      : 'border-transparent text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
          <div className="hidden items-center gap-3 font-mono text-[11px] text-slate-400 sm:flex">
            <span className="inline-flex items-center gap-1">
              <Database className="h-3.5 w-3.5 text-cyan-400" />
              {health?.firebaseProjectId || 'Firebase Linked'}
            </span>
            <span>·</span>
            <span className="inline-flex items-center gap-1">
              <Sparkles className="h-3.5 w-3.5 text-violet-400" />
              {kpis?.aiChatSessions ?? 0} AI sessions
            </span>
          </div>
        </nav>

        {/* TAB 1: LIVE OPERATIONS, RANKING, BROADCAST, RECENT ACTIVITY & HEALTH */}
        {activeTab === 'operations' && (
          <div className="grid grid-cols-1 divide-y divide-white/10 lg:grid-cols-12 lg:divide-x lg:divide-y-0">
            {/* Left 8 Cols */}
            <div className="divide-y divide-white/10 lg:col-span-8">
              {/* Live Ranking Leaderboard */}
              <div className="p-6">
                <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Trophy className="h-4 w-4 text-cyan-400" />
                    <h2 className="font-display text-sm font-bold tracking-wide text-white uppercase">
                      Live Ranking Leaderboard
                    </h2>
                  </div>
                  <button
                    type="button"
                    onClick={() => onNavigate('leaderboard')}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-cyan-300 hover:text-cyan-200"
                  >
                    Full Rankings <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                </div>

                {!ultra || (ultra?.liveRanking ?? []).length === 0 ? (
                  <div className="rounded-xl border border-dashed border-white/15 p-6 text-center text-xs text-slate-400">
                    No active ranked groups yet. Add @cchatfightbot to a Telegram group and click + Add Group.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-white/10 font-mono text-[11px] text-slate-400 uppercase">
                          <th className="py-2 pr-3">Rank</th>
                          <th className="py-2 pr-3">Group</th>
                          <th className="py-2 pr-3 text-right">Members</th>
                          <th className="py-2 pr-3 text-right">XP / Lv</th>
                          <th className="py-2 text-right">Score</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/6">
                        {ultra.liveRanking.map((g) => (
                          <tr
                            key={g.id}
                            onClick={() => onSelectGroup(g.id)}
                            className="cursor-pointer transition hover:bg-white/[0.04]"
                          >
                            <td className="py-2.5 pr-3 font-mono font-bold text-cyan-300 tabular-nums">
                              #{g.rank}
                            </td>
                            <td className="py-2.5 pr-3">
                              <p className="font-semibold text-white">{g.title}</p>
                              <p className="font-mono text-[11px] text-slate-400">
                                {g.username ? `@${g.username}` : `Group #${g.id}`}
                                {g.countryCode ? ` · ${g.countryCode}` : ''}
                              </p>
                            </td>
                            <td className="py-2.5 pr-3 text-right font-mono text-slate-200 tabular-nums">
                              {g.memberCount.toLocaleString()}
                            </td>
                            <td className="py-2.5 pr-3 text-right font-mono text-slate-300 tabular-nums">
                              {g.xp.toLocaleString()} · Lv.{g.level}
                            </td>
                            <td className="py-2.5 text-right font-mono font-bold text-white tabular-nums">
                              {g.score.toFixed(1)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Broadcast Statistics */}
              <div className="p-6">
                <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Megaphone className="h-4 w-4 text-violet-400" />
                    <h2 className="font-display text-sm font-bold tracking-wide text-white uppercase">
                      Broadcast Statistics
                    </h2>
                  </div>
                  <div className="flex items-center gap-4">
                    <span className="font-mono text-xs text-slate-400 tabular-nums">
                      {bStats?.totalJobs ?? 0} jobs ·{' '}
                      <span className="text-emerald-400">{bStats?.totalSent ?? 0} sent</span> ·{' '}
                      <span className="text-rose-400">{bStats?.totalFailed ?? 0} failed</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => onNavigate('broadcast')}
                      className="inline-flex items-center gap-1 text-xs font-semibold text-cyan-300 hover:text-cyan-200"
                    >
                      Broadcast Center <ArrowRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {!bStats || (bStats?.recentJobs ?? []).length === 0 ? (
                  <p className="text-xs text-slate-400">
                    No broadcast jobs executed yet. Launch text/media casts via Broadcast Center or /broadcast, /gcast, /ucast, /ccast, /acast.
                  </p>
                ) : (
                  <div className="divide-y divide-white/8">
                    {bStats.recentJobs.map((j) => (
                      <div
                        key={j.id}
                        className="flex items-center justify-between gap-3 py-2.5 text-xs"
                      >
                        <div className="min-w-0">
                          <p className="truncate font-semibold text-white">
                            #{j.id} · {j.title}
                          </p>
                          <p className="font-mono text-[11px] text-slate-400 tabular-nums">
                            {j.targetType.toUpperCase()} · {j.sentCount}/{j.totalRecipients} sent ·{' '}
                            {j.failedCount} failed · {formatShortTime(j.createdAt)}
                          </p>
                        </div>
                        <span
                          className={`font-mono text-[11px] font-semibold uppercase ${
                            j.status === 'completed'
                              ? 'text-emerald-400'
                              : j.status === 'running'
                                ? 'text-amber-400'
                                : j.status === 'failed'
                                  ? 'text-rose-400'
                                  : 'text-slate-400'
                          }`}
                        >
                          {j.status}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Active Tag Tasks Queue */}
              {overview && (
                <div className="p-6">
                  <div className="mb-4 flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <AtSign className="h-4 w-4 text-cyan-400" />
                      <h2 className="font-display text-sm font-bold tracking-wide text-white uppercase">
                        Member Tag Queue ({overview.tagTasks.activeCount} running)
                      </h2>
                    </div>
                    <button
                      type="button"
                      onClick={() => onNavigate('broadcast')}
                      className="inline-flex items-center gap-1 text-xs font-semibold text-cyan-300 hover:text-cyan-200"
                    >
                      Tag All Center <ArrowRight className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  {(overview?.tagTasks?.items ?? []).length === 0 ? (
                    <p className="text-xs text-slate-400">
                      No tag tasks recorded yet. Use <code className="text-cyan-300">/tagall</code>{' '}
                      or open Tag All in the sidebar.
                    </p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead>
                          <tr className="border-b border-white/10 font-mono text-[11px] text-slate-400 uppercase">
                            <th className="py-2 pr-3">Task</th>
                            <th className="py-2 pr-3">Group</th>
                            <th className="py-2 pr-3 text-right">Progress</th>
                            <th className="py-2 pr-3">Status</th>
                            <th className="py-2 text-right">Action</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-white/6">
                          {overview.tagTasks.items.slice(0, 5).map((t) => (
                            <tr key={t.id} className="hover:bg-white/[0.03]">
                              <td className="py-2.5 pr-3 font-mono text-slate-300 tabular-nums">
                                #{t.id} · /{t.tagType}
                              </td>
                              <td className="py-2.5 pr-3">
                                <p className="font-semibold text-white">
                                  {t.groupTitle || t.telegramChatId}
                                </p>
                                <p className="text-[11px] text-slate-400">
                                  by {t.startedByName} · {formatShortTime(t.startedAt)}
                                </p>
                              </td>
                              <td className="py-2.5 pr-3 text-right font-mono text-white tabular-nums">
                                {t.taggedCount}/{t.totalTargets}
                              </td>
                              <td className="py-2.5 pr-3 font-mono text-[11px] font-semibold uppercase">
                                <span
                                  className={
                                    t.status === 'running'
                                      ? 'text-amber-400'
                                      : t.status === 'completed'
                                        ? 'text-emerald-400'
                                        : t.status === 'failed'
                                          ? 'text-rose-400'
                                          : 'text-slate-400'
                                  }
                                >
                                  {t.status}
                                </span>
                              </td>
                              <td className="py-2.5 text-right">
                                {t.status === 'running' ? (
                                  <button
                                    type="button"
                                    disabled={stoppingTaskId === t.id}
                                    onClick={() => handleStopTagTask(t.id)}
                                    className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
                                  >
                                    <Square className="h-3 w-3" />
                                    Stop
                                  </button>
                                ) : (
                                  <span className="font-mono text-[11px] text-slate-500">—</span>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Right 4 Cols: Recent Activities + Clone Network + Music Voice + System Health */}
            <div className="divide-y divide-white/10 lg:col-span-4">
              {/* Recent Verified Activities */}
              <div className="p-6">
                <div className="mb-3 flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Activity className="h-4 w-4 text-cyan-400" />
                    <h2 className="font-display text-sm font-bold tracking-wide text-white uppercase">
                      Recent Activities
                    </h2>
                  </div>
                  <button
                    type="button"
                    onClick={() => onNavigate('bot-logs')}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-cyan-300 hover:text-cyan-200"
                  >
                    Logs <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                </div>

                {!ultra || (ultra?.recentActivities ?? []).length === 0 ? (
                  <p className="text-xs text-slate-400">
                    Waiting for incoming verified Telegram messages and joins.
                  </p>
                ) : (
                  <div className="divide-y divide-white/8">
                    {ultra.recentActivities.slice(0, 6).map((ev) => (
                      <div key={ev.id} className="flex items-center justify-between gap-2 py-2.5">
                        <div className="min-w-0">
                          <p className="truncate text-xs font-semibold text-white">
                            {ev.groupTitle}
                          </p>
                          <p className="font-mono text-[11px] text-slate-400">
                            {ev.eventType} · {formatShortTime(ev.timestamp)}
                          </p>
                        </div>
                        <span
                          className={`shrink-0 font-mono text-[11px] font-bold tabular-nums ${
                            ev.isAccepted ? 'text-emerald-400' : 'text-amber-400'
                          }`}
                        >
                          {ev.isAccepted
                            ? `+${ev.pointsAwarded.toFixed(1)}`
                            : ev.rejectionReason || 'filtered'}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Clone Bot Network */}
              <div className="p-6">
                <div className="mb-3 flex items-center justify-between">
                  <h2 className="font-display text-sm font-bold tracking-wide text-white uppercase">
                    Clone Bot Network
                  </h2>
                  <button
                    type="button"
                    onClick={() => onNavigate('bots')}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-cyan-300 hover:text-cyan-200"
                  >
                    Manage <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                </div>
                {!overview || (overview?.clones?.items ?? []).length === 0 ? (
                  <p className="text-xs text-slate-400">
                    {kpis?.totalCloneBots ?? 0} clone bot(s) registered. Open Clone Bots to deploy or inspect independent Telegram bots.
                  </p>
                ) : (
                  <div className="divide-y divide-white/8">
                    {overview.clones.items.slice(0, 5).map((c) => (
                      <div key={c.id} className="flex items-center justify-between gap-2 py-2.5">
                        <div className="min-w-0">
                          <p className="truncate text-xs font-semibold text-white">
                            {c.displayName}
                          </p>
                          <p className="font-mono text-[11px] text-slate-400 tabular-nums">
                            {c.username ? `@${c.username}` : `Bot #${c.id}`} · {c.runtimeMode} ·{' '}
                            {c.totalCommandsProcessed} cmds
                          </p>
                        </div>
                        <span
                          className={`font-mono text-[11px] font-semibold uppercase ${
                            c.runtimeStatus === 'active'
                              ? 'text-emerald-400'
                              : c.runtimeStatus === 'error' || c.runtimeStatus === 'conflict'
                                ? 'text-rose-400'
                                : 'text-slate-400'
                          }`}
                        >
                          {c.runtimeStatus}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* System Health & Voice Worker */}
              <div className="p-6">
                <div className="mb-3 flex items-center justify-between">
                  <h2 className="font-display text-sm font-bold tracking-wide text-white uppercase">
                    System &amp; Voice Health
                  </h2>
                  <button
                    type="button"
                    onClick={() => onNavigate('help')}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-cyan-300 hover:text-cyan-200"
                  >
                    Diagnostics <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                </div>

                <dl className="space-y-2 text-xs">
                  <div className="flex items-center justify-between">
                    <dt className="text-slate-400">PostgreSQL Latency</dt>
                    <dd className="font-mono font-semibold text-emerald-400 tabular-nums">
                      {health?.dbLatencyMs ?? 0} ms
                    </dd>
                  </div>
                  <div className="flex items-center justify-between">
                    <dt className="text-slate-400">Firebase Auth</dt>
                    <dd className="font-mono font-semibold text-emerald-400">
                      {online?.firebaseConfigured ? 'CONNECTED' : 'PENDING'}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between">
                    <dt className="text-slate-400">KRISH AI (Gemini)</dt>
                    <dd
                      className={`font-mono font-semibold ${
                        online?.aiConfigured ? 'text-cyan-300' : 'text-amber-400'
                      }`}
                    >
                      {online?.aiConfigured ? 'ACTIVE' : 'KEY REQUIRED'}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between">
                    <dt className="text-slate-400">Music Voice Worker</dt>
                    <dd className={`font-mono font-semibold ${musicMeta.colorClass}`}>
                      {overview ? musicMeta.label : 'SIGN IN TO CHECK'}
                    </dd>
                  </div>
                </dl>

                {overview && (
                  <button
                    type="button"
                    onClick={() => onNavigate('updates')}
                    className="glass-btn-secondary mt-4 flex w-full items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold"
                  >
                    <Music className="h-3.5 w-3.5 text-cyan-300" />
                    Open Music Studio
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        {/* TAB 2: TAG TASKS & LIVE SYSTEM LOGS */}
        {activeTab === 'tags_logs' && (
          <div className="divide-y divide-white/10">
            {!user ? (
              <div className="p-10 text-center">
                <p className="text-sm font-semibold text-white">Sign in to inspect Tag Tasks &amp; Logs</p>
                <button
                  type="button"
                  onClick={() => onNavigate('login')}
                  className="glass-btn-primary mt-4 rounded-xl px-4 py-2 text-xs font-semibold"
                >
                  Sign In
                </button>
              </div>
            ) : (
              <>
                <div className="p-6">
                  <div className="mb-4 flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <AtSign className="h-4 w-4 text-cyan-400" />
                      <h2 className="font-display text-sm font-bold tracking-wide text-white uppercase">
                        All Tag Tasks ({overview?.tagTasks?.items?.length ?? 0})
                      </h2>
                    </div>
                    <span className="font-mono text-xs text-slate-400 tabular-nums">
                      {overview?.totals.trackedGroupMembers ?? 0} eligible tracked group members
                    </span>
                  </div>

                  {!overview || (overview?.tagTasks?.items ?? []).length === 0 ? (
                    <p className="text-xs text-slate-400">
                      No tag tasks executed yet. Run <code className="text-cyan-300">/tagall</code>{' '}
                      or <code className="text-cyan-300">/tagadmins</code> inside a verified Telegram group.
                    </p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead>
                          <tr className="border-b border-white/10 font-mono text-[11px] text-slate-400 uppercase">
                            <th className="py-2 pr-3">ID</th>
                            <th className="py-2 pr-3">Group</th>
                            <th className="py-2 pr-3">Command</th>
                            <th className="py-2 pr-3">Initiated By</th>
                            <th className="py-2 pr-3 text-right">Mentioned</th>
                            <th className="py-2 pr-3 text-right">Skipped</th>
                            <th className="py-2 pr-3">Status</th>
                            <th className="py-2 text-right">Control</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-white/6">
                          {overview.tagTasks.items.map((t) => (
                            <tr key={t.id} className="hover:bg-white/[0.03]">
                              <td className="py-2.5 pr-3 font-mono text-slate-400 tabular-nums">
                                #{t.id}
                              </td>
                              <td className="py-2.5 pr-3 font-semibold text-white">
                                {t.groupTitle || t.telegramChatId}
                              </td>
                              <td className="py-2.5 pr-3 font-mono text-cyan-300">/{t.tagType}</td>
                              <td className="py-2.5 pr-3 text-slate-300">{t.startedByName}</td>
                              <td className="py-2.5 pr-3 text-right font-mono text-white tabular-nums">
                                {t.taggedCount}/{t.totalTargets}
                              </td>
                              <td className="py-2.5 pr-3 text-right font-mono text-slate-400 tabular-nums">
                                {t.skippedCount}
                              </td>
                              <td className="py-2.5 pr-3 font-mono text-[11px] font-semibold uppercase">
                                <span
                                  className={
                                    t.status === 'running'
                                      ? 'text-amber-400'
                                      : t.status === 'completed'
                                        ? 'text-emerald-400'
                                        : t.status === 'failed'
                                          ? 'text-rose-400'
                                          : 'text-slate-400'
                                  }
                                >
                                  {t.status}
                                </span>
                              </td>
                              <td className="py-2.5 text-right">
                                {t.status === 'running' ? (
                                  <button
                                    type="button"
                                    disabled={stoppingTaskId === t.id}
                                    onClick={() => handleStopTagTask(t.id)}
                                    className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-rose-700"
                                  >
                                    <Square className="h-3 w-3" /> Stop
                                  </button>
                                ) : (
                                  <span className="font-mono text-[11px] text-slate-500">
                                    {formatShortTime(t.completedAt || t.startedAt)}
                                  </span>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>

                <div className="p-6">
                  <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                      <Terminal className="h-4 w-4 text-cyan-400" />
                      <h2 className="font-display text-sm font-bold tracking-wide text-white uppercase">
                        Recent Audit, Clone &amp; Error Logs
                      </h2>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setLogFilter('all')}
                        className={`rounded-xl px-3 py-1.5 text-xs font-semibold transition ${
                          logFilter === 'all'
                            ? 'bg-gradient-to-r from-violet-600 to-cyan-600 text-white'
                            : 'glass-btn-secondary'
                        }`}
                      >
                        All Logs ({overview?.recentLogs?.length ?? 0})
                      </button>
                      <button
                        type="button"
                        onClick={() => setLogFilter('errors')}
                        className={`rounded-xl px-3 py-1.5 text-xs font-semibold transition ${
                          logFilter === 'errors'
                            ? 'bg-rose-600 text-white'
                            : 'glass-btn-secondary'
                        }`}
                      >
                        Errors Only ({overview?.errorLogs?.length ?? 0})
                      </button>
                    </div>
                  </div>

                  {(displayedLogs ?? []).length === 0 ? (
                    <p className="text-xs text-slate-400">No matching log records found.</p>
                  ) : (
                    <div className="divide-y divide-white/8 rounded-xl border border-white/10">
                      {displayedLogs.map((log) => (
                        <div
                          key={log.id}
                          className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-xs"
                        >
                          <div className="min-w-0 flex-1">
                            <span
                              className={`mr-2 font-mono text-[10px] font-bold uppercase ${
                                log.level === 'error'
                                  ? 'text-rose-400'
                                  : log.level === 'warn'
                                    ? 'text-amber-400'
                                    : 'text-cyan-300'
                              }`}
                            >
                              [{log.source}/{log.level}]
                            </span>
                            <span className="font-mono text-slate-200">{log.message}</span>
                          </div>
                          <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                            {formatShortTime(log.createdAt)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        )}

        {/* TAB 3: PERSONAL ASSETS, QUOTA & NOTIFICATIONS (100% Preserved) */}
        {activeTab === 'assets' && (
          <div className="divide-y divide-white/10">
            {!user ? (
              <div className="p-10 text-center">
                <p className="text-sm font-semibold text-white">
                  Sign in to view your Groups, Channels, Bots &amp; Broadcast Quota
                </p>
                <button
                  type="button"
                  onClick={() => onNavigate('login')}
                  className="glass-btn-primary mt-4 rounded-xl px-4 py-2 text-xs font-semibold"
                >
                  Sign In
                </button>
              </div>
            ) : (
              <>
                <section className="grid grid-cols-2 divide-x divide-white/10 lg:grid-cols-4">
                  <div className="p-5">
                    <div className="flex items-center justify-between text-xs font-semibold text-slate-400">
                      <span>My Best Rank</span>
                      <Trophy className="h-4 w-4 text-cyan-400" />
                    </div>
                    <p className="mt-2 font-display text-2xl font-bold text-white tabular-nums">
                      {data?.summary.bestRank ? `#${data.summary.bestRank}` : '—'}
                    </p>
                    <p className="mt-1 font-mono text-[11px] text-slate-400 tabular-nums">
                      {(data?.summary.totalPoints ?? 0).toFixed(1)} pts ·{' '}
                      {(data?.summary.totalXp ?? 0).toLocaleString()} XP
                    </p>
                  </div>
                  <div className="p-5">
                    <div className="flex items-center justify-between text-xs font-semibold text-slate-400">
                      <span>Connected Assets</span>
                      <Users className="h-4 w-4 text-violet-400" />
                    </div>
                    <p className="mt-2 font-display text-2xl font-bold text-white tabular-nums">
                      {(data?.summary.myGroupsCount ?? 0) +
                        (data?.summary.myChannelsCount ?? 0) +
                        (data?.summary.connectedBotsCount ?? 0)}
                    </p>
                    <p className="mt-1 font-mono text-[11px] text-slate-400 tabular-nums">
                      {data?.summary.myGroupsCount ?? 0} grp · {data?.summary.myChannelsCount ?? 0}{' '}
                      ch · {data?.summary.connectedBotsCount ?? 0} bots
                    </p>
                  </div>
                  <div className="p-5">
                    <div className="flex items-center justify-between text-xs font-semibold text-slate-400">
                      <span>Broadcast Quota</span>
                      <Megaphone className="h-4 w-4 text-blue-400" />
                    </div>
                    <p className="mt-2 font-display text-2xl font-bold text-white tabular-nums">
                      {data?.usedToday ?? 0}
                      <span className="text-sm font-semibold text-slate-400">
                        /
                        {data?.profile.role === 'admin'
                          ? '∞'
                          : data?.permissions.dailyBroadcastLimit ?? 10}
                      </span>
                    </p>
                    <p className="mt-1 font-mono text-[11px] text-slate-400 tabular-nums">
                      {data?.summary.totalBroadcasts ?? 0} total broadcasts
                    </p>
                  </div>
                  <div className="p-5">
                    <div className="flex items-center justify-between text-xs font-semibold text-slate-400">
                      <span>Achievements</span>
                      <Award className="h-4 w-4 text-amber-400" />
                    </div>
                    <p className="mt-2 font-display text-2xl font-bold text-white tabular-nums">
                      {data?.summary.achievementsCount ?? 0}
                    </p>
                    <p className="mt-1 font-mono text-[11px] text-slate-400 tabular-nums">
                      {(data?.summary.totalMembers ?? 0).toLocaleString()} verified reach
                    </p>
                  </div>
                </section>

                <div className="grid grid-cols-1 divide-y divide-white/10 lg:grid-cols-3 lg:divide-x lg:divide-y-0">
                  <div className="divide-y divide-white/10 lg:col-span-2">
                    <div className="p-6">
                      <div className="mb-3 flex items-center justify-between">
                        <h2 className="font-display text-sm font-bold text-white uppercase">
                          My Groups
                        </h2>
                        <button
                          type="button"
                          onClick={() => onNavigate('my-groups')}
                          className="inline-flex items-center gap-1 text-xs font-semibold text-cyan-300 hover:text-cyan-200"
                        >
                          Manage All <ArrowRight className="h-3.5 w-3.5" />
                        </button>
                      </div>
                      {!data || (data.groups ?? []).length === 0 ? (
                        <p className="text-xs text-slate-400">No groups connected yet.</p>
                      ) : (
                        <div className="divide-y divide-white/8">
                          {(data.groups ?? []).slice(0, 6).map((g) => (
                            <button
                              key={g.id}
                              type="button"
                              onClick={() => onSelectGroup(g.id)}
                              className="flex w-full items-center justify-between gap-3 rounded-lg px-2 py-2.5 text-left hover:bg-white/[0.04]"
                            >
                              <div className="min-w-0">
                                <p className="truncate text-sm font-semibold text-white">
                                  {g.title}
                                </p>
                                <p className="font-mono text-[11px] text-slate-400 tabular-nums">
                                  {g.allTimeRank ? `Rank #${g.allTimeRank}` : 'Unranked'} ·{' '}
                                  {g.memberCount.toLocaleString()} members · Lv.{g.level ?? 1}
                                </p>
                              </div>
                              <span className="font-mono text-xs font-bold text-cyan-300 tabular-nums">
                                {g.allTimeScore.toFixed(1)} pts
                              </span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="p-6">
                      <div className="mb-3 flex items-center justify-between">
                        <h2 className="font-display text-sm font-bold text-white uppercase">
                          My Channels
                        </h2>
                        <button
                          type="button"
                          onClick={() => onNavigate('my-channels')}
                          className="inline-flex items-center gap-1 text-xs font-semibold text-cyan-300 hover:text-cyan-200"
                        >
                          Manage All <ArrowRight className="h-3.5 w-3.5" />
                        </button>
                      </div>
                      {!data || (data.channels ?? []).length === 0 ? (
                        <p className="text-xs text-slate-400">No channels connected yet.</p>
                      ) : (
                        <div className="divide-y divide-white/8">
                          {(data.channels ?? []).slice(0, 6).map((c) => (
                            <button
                              key={c.id}
                              type="button"
                              onClick={() => onSelectChannel(c.id)}
                              className="flex w-full items-center justify-between gap-3 rounded-lg px-2 py-2.5 text-left hover:bg-white/[0.04]"
                            >
                              <div className="min-w-0">
                                <p className="truncate text-sm font-semibold text-white">
                                  {c.title}
                                </p>
                                <p className="font-mono text-[11px] text-slate-400 tabular-nums">
                                  {c.username ? `@${c.username}` : c.telegramChatId} ·{' '}
                                  {c.memberCount.toLocaleString()} subscribers
                                </p>
                              </div>
                              <span
                                className={`font-mono text-[11px] font-semibold ${
                                  c.canPostMessages ? 'text-emerald-400' : 'text-amber-400'
                                }`}
                              >
                                {c.canPostMessages ? 'POST READY' : 'NEEDS PERM'}
                              </span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="p-6">
                      <div className="mb-3 flex items-center justify-between">
                        <h2 className="font-display text-sm font-bold text-white uppercase">
                          My Connected Bots ({connectedBotsList.length})
                        </h2>
                        <button
                          type="button"
                          onClick={() => onNavigate('bots')}
                          className="inline-flex items-center gap-1 text-xs font-semibold text-cyan-300 hover:text-cyan-200"
                        >
                          Clone Bots <ArrowRight className="h-3.5 w-3.5" />
                        </button>
                      </div>
                      {connectedBotsList.length === 0 ? (
                        <p className="text-xs text-slate-400">
                          No clone bots linked to your account yet.
                        </p>
                      ) : (
                        <div className="divide-y divide-white/8">
                          {connectedBotsList.slice(0, 6).map((b) => (
                            <button
                              key={b.id}
                              type="button"
                              onClick={() => onNavigate('bots')}
                              className="flex w-full items-center justify-between gap-3 rounded-lg px-2 py-2.5 text-left hover:bg-white/[0.04]"
                            >
                              <div className="min-w-0">
                                <p className="truncate text-sm font-semibold text-white">
                                  {b.displayName}
                                </p>
                                <p className="font-mono text-[11px] text-slate-400 tabular-nums">
                                  {b.username ? `@${b.username}` : `ID ${b.telegramBotId}`} ·{' '}
                                  {b.groupsCount} grp · {b.channelsCount} ch
                                </p>
                              </div>
                              <span
                                className={`font-mono text-[11px] font-semibold uppercase ${
                                  b.healthStatus === 'healthy'
                                    ? 'text-emerald-400'
                                    : 'text-amber-400'
                                }`}
                              >
                                {b.healthStatus}
                              </span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="p-6">
                    <div className="mb-3 flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <Bell className="h-4 w-4 text-cyan-400" />
                        <h2 className="font-display text-sm font-bold text-white uppercase">
                          Notifications
                        </h2>
                      </div>
                      <button
                        type="button"
                        onClick={() => onNavigate('profile')}
                        className="text-xs font-semibold text-cyan-300 hover:text-cyan-200"
                      >
                        View All
                      </button>
                    </div>
                    {notifList.length === 0 ? (
                      <p className="text-xs text-slate-400">No notifications yet.</p>
                    ) : (
                      <div className="space-y-2.5">
                        {notifList.slice(0, 6).map((n) => (
                          <div
                            key={n.id}
                            className={`rounded-xl border p-3 text-xs ${
                              n.isRead
                                ? 'border-white/10 bg-white/[0.03]'
                                : 'border-cyan-400/35 bg-cyan-500/10'
                            }`}
                          >
                            <p className="font-semibold text-white">{n.title}</p>
                            <p className="mt-0.5 text-slate-300">{n.message}</p>
                          </div>
                        ))}
                      </div>
                    )}
                    {overview && (overview.errorLogs?.length ?? 0) > 0 && (
                      <div className="mt-5 rounded-xl border border-rose-400/30 bg-rose-500/10 p-3">
                        <div className="flex items-center gap-1.5 font-mono text-[11px] font-bold text-rose-300 uppercase">
                          <AlertTriangle className="h-3.5 w-3.5" />
                          {overview.errorLogs?.length ?? 0} Recent System Errors
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setLogFilter('errors');
                            setActiveTab('tags_logs');
                          }}
                          className="mt-2 text-xs font-semibold text-rose-200 underline"
                        >
                          Inspect Error Logs
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </>
            )}
          </div>
        )}
      </div>

      {/* Dedicated Growth Center Section (Add-Only) */}
      <div className="pt-2">
        <GrowthCenterSection onSelectGroup={onSelectGroup} />
      </div>
    </div>
  );
};
