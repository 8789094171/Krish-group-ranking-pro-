import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  AtSign,
  Award,
  Bell,
  Bot,
  Calendar,
  CheckCircle2,
  Clock,
  Copy,
  Cpu,
  Database,
  HardDrive,
  LogIn,
  Megaphone,
  MessageSquare,
  Music,
  Pause,
  Play,
  Radio,
  RefreshCw,
  Sparkles,
  Square,
  Terminal,
  Trophy,
  UserCheck,
  Users,
  Zap,
} from 'lucide-react';
import { GrowthCenterSection } from '../components/GrowthCenterSection';
import { IntegrationBanner } from '../components/IntegrationBanner';
import type { RouteKey } from '../components/Layout';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';
import { listFirestoreVerifiedGroups } from '../lib/firestore-groups';
import type {
  DashboardPayload,
  SystemOverviewResponse,
  UserDashboardResponse,
} from '../types/api';

interface LiveDbStatsPayload {
  refreshedAt: string;
  queryDurationMs: number;
  boundaries: {
    utcNow: string;
    utcDayStart: string;
    utcMonthStart: string;
    scoreDateUtc: string;
    scoreMonthUtc: string;
  };
  groups: {
    totalRegisteredGroups: number;
    totalActiveGroups: number;
    inactiveGroups: number;
    totalGroupMembers: number;
    activeGroupMembers: number;
    observedGroupMemberRows: number;
    uniqueHumanGroupMembers: number;
  };
  users: {
    totalUniqueUsers: number;
    totalBotInteractedUsers: number;
    dmEligibleUsers: number;
    totalWebProfiles: number;
    dailyActiveUsers: number;
    dailyActiveGroupSenders: number;
    monthlyActiveUsers: number;
    monthlyActiveGroupSenders: number;
  };
  activity: {
    totalMessagesTracked: number;
    acceptedRankingMessages: number;
    filteredMessages: number;
    dailyMessagesTracked: number;
    monthlyMessagesTracked: number;
    totalRankingActivityRecords: number;
    rankingSnapshotsCount: number;
    totalRankingPoints: number;
    totalXp: number;
  };
  storage: {
    provider: string;
    pgStorageSupported: boolean;
    pgDatabaseBytes: number | null;
    pgDatabasePretty: string | null;
    pgTablesBytes: number | null;
    pgTablesPretty: string | null;
    pgTableCount: number;
    totalStoredDatabaseRecords: number;
    topTables: Array<{
      tableName: string;
      rowCount: number;
      sizeBytes: number;
    }>;
    pgStorageNote: string;
    firestoreStorageSupported: boolean;
    firestoreStorageNote: string;
  };
}

interface UltraMetricsResponse {
  refreshedAt?: string;
  liveDb?: LiveDbStatsPayload;
  kpis: {
    totalMembers: number;
    activeGroupMembers?: number;
    trackedGroupMembers: number;
    uniqueHumanGroupMembers?: number;
    totalUniqueUsers?: number;
    totalBotInteractedUsers?: number;
    totalTelegramUsers: number;
    dmEligibleUsers: number;
    totalGroups: number;
    activeGroups: number;
    totalChannels: number;
    activeChannels: number;
    totalChannelSubscribers: number;
    totalMessages: number;
    acceptedRankingMessages?: number;
    totalVerifiedEvents: number;
    totalRankingPoints?: number;
    rejectedSpam: number;
    totalXp: number;
    dailyActiveUsers?: number;
    monthlyActiveUsers?: number;
    dailyMessages?: number;
    monthlyMessages?: number;
    totalStoredDatabaseRecords?: number;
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

function formatLocalTimestamp(iso: string | null): string {
  if (!iso) return 'Not refreshed yet';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Not refreshed yet';
  return d.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function formatByteSize(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) {
    return 'Unavailable';
  }
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(2)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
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
  const [lastRefreshedAt, setLastRefreshedAt] = useState<string | null>(null);
  const [autoRefreshEnabled, setAutoRefreshEnabled] = useState(true);
  const [firestoreGroupsCount, setFirestoreGroupsCount] = useState<number | null>(null);
  const [firestoreError, setFirestoreError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<DashboardTab>('operations');
  const [logFilter, setLogFilter] = useState<'all' | 'errors'>('all');
  const [stoppingTaskId, setStoppingTaskId] = useState<number | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const inFlightRef = useRef<boolean>(false);

  const loadDashboardData = useCallback(async (isManual = false) => {
    if (inFlightRef.current && !isManual) {
      return;
    }
    inFlightRef.current = true;
    setLoading(true);
    setError(null);
    try {
      const token = user ? await getIdToken() : null;
      const ultraPromise = apiRequest<UltraMetricsResponse>('/api/dashboard/ultra-metrics', {
        token,
        cache: 'no-store',
      });

      const firestorePromise = listFirestoreVerifiedGroups()
        .then((docs) => ({ ok: true as const, count: docs.length }))
        .catch((fsErr) => ({
          ok: false as const,
          message: fsErr instanceof Error ? fsErr.message : 'Unable to query Firestore verified_groups.',
        }));

      if (user && token) {
        const [ultraRes, userRes, overviewRes, fsRes] = await Promise.all([
          ultraPromise,
          apiRequest<UserDashboardResponse>('/api/user/dashboard', { token, cache: 'no-store' }),
          apiRequest<SystemOverviewResponse>('/api/dashboard/system-overview', {
            token,
            cache: 'no-store',
          }),
          firestorePromise,
        ]);
        setUltra(ultraRes);
        setData(userRes);
        setOverview(overviewRes);
        setLastRefreshedAt(ultraRes.refreshedAt || new Date().toISOString());
        if (fsRes.ok) {
          setFirestoreGroupsCount(fsRes.count);
          setFirestoreError(null);
        } else {
          setFirestoreError(fsRes.message);
        }
      } else {
        const [ultraRes, fsRes] = await Promise.all([ultraPromise, firestorePromise]);
        setUltra(ultraRes);
        setData(null);
        setOverview(null);
        setLastRefreshedAt(ultraRes.refreshedAt || new Date().toISOString());
        if (fsRes.ok) {
          setFirestoreGroupsCount(fsRes.count);
          setFirestoreError(null);
        } else {
          setFirestoreError(fsRes.message);
        }
      }
    } catch (err) {
      // Do NOT update lastRefreshedAt on error — preserve honest previous sync time
      setError(
        err instanceof Error
          ? err.message
          : 'Live database refresh failed. Check PostgreSQL connectivity and retry.'
      );
    } finally {
      inFlightRef.current = false;
      setLoading(false);
    }
  }, [user, getIdToken]);

  useEffect(() => {
    loadDashboardData(false);
  }, [loadDashboardData]);

  useEffect(() => {
    if (!autoRefreshEnabled) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        loadDashboardData(false);
      }
    }, 25000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        loadDashboardData(false);
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [loadDashboardData, autoRefreshEnabled]);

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
      await loadDashboardData(true);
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
  const liveDb = ultra?.liveDb;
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
      <section className="glass-panel relative overflow-hidden rounded-3xl p-5 sm:p-6">
        <div
          className="pointer-events-none absolute -top-20 right-0 h-56 w-72 rounded-full bg-gradient-to-br from-amber-500/20 via-yellow-500/12 to-transparent blur-3xl"
          aria-hidden="true"
        />
        <div className="relative flex flex-col justify-between gap-4 lg:flex-row lg:items-center">
          <div className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <h1 className="ultra-gradient-text font-display text-2xl font-bold tracking-tight sm:text-3xl">
                KRISH GROUP RANKING PRO
              </h1>
              <span className="font-mono text-[11px] font-bold tracking-wider text-amber-400 uppercase">
                LIVE CLOUD SQL + FIRESTORE + TELEGRAM
              </span>
            </div>
            <p className="text-xs text-slate-300">
              {user && data
                ? `${data.profile.displayName || 'Operator'} · ${
                    data.profile.role === 'admin'
                      ? 'Platform Administrator — live Cloud SQL PostgreSQL analytics, Firebase Auth, Telegram Bot Engine & Clone Network.'
                      : 'Verified Workspace — live group rankings, tag tasks, clone bots, and broadcast telemetry.'
                  }`
                : 'Live real-time platform overview queried directly from Cloud SQL PostgreSQL, Firebase Firestore, and Telegram Bot API.'}
            </p>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-0.5 font-mono text-[11px] text-zinc-400 tabular-nums">
              <span className="inline-flex items-center gap-1.5 text-amber-300">
                <Clock className="h-3.5 w-3.5 shrink-0" />
                Last Updated: {formatLocalTimestamp(lastRefreshedAt)}
              </span>
              {liveDb && (
                <>
                  <span>·</span>
                  <span className="text-zinc-300">
                    DB Query {liveDb.queryDurationMs} ms
                  </span>
                  <span>·</span>
                  <span>
                    UTC Day {liveDb.boundaries.scoreDateUtc}
                  </span>
                </>
              )}
              {loading && (
                <>
                  <span>·</span>
                  <span className="text-amber-400">Refreshing live database...</span>
                </>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => loadDashboardData(true)}
              disabled={loading}
              className="glass-btn-primary inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-4 py-2 text-xs font-bold disabled:opacity-60"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              {loading ? 'Refreshing...' : 'Refresh Database'}
            </button>
            <button
              type="button"
              onClick={() => setAutoRefreshEnabled((prev) => !prev)}
              className="glass-btn-secondary inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-3 py-2 text-xs font-semibold"
              title="Toggle automatic 25-second live database refresh while tab is visible"
            >
              {autoRefreshEnabled ? (
                <Pause className="h-3.5 w-3.5 text-amber-400" />
              ) : (
                <Play className="h-3.5 w-3.5 text-zinc-400" />
              )}
              {autoRefreshEnabled ? 'Auto 25s' : 'Auto Paused'}
            </button>
            {user ? (
              <>
                <button
                  type="button"
                  onClick={() => onOpenConnect('group')}
                  className="glass-btn-secondary shrink-0 whitespace-nowrap rounded-xl px-3.5 py-2 text-xs font-semibold"
                >
                  + Add Group
                </button>
                <button
                  type="button"
                  onClick={() => onOpenConnect('channel')}
                  className="glass-btn-secondary shrink-0 whitespace-nowrap rounded-xl px-3.5 py-2 text-xs font-semibold"
                >
                  + Add Channel
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => onNavigate('login')}
                className="glass-btn-secondary inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-4 py-2 text-xs font-semibold"
              >
                <LogIn className="h-3.5 w-3.5" />
                Sign In for Controls
              </button>
            )}
          </div>
        </div>

        {error && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-400/40 bg-rose-500/12 px-4 py-3 text-xs text-rose-200">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
              <div>
                <p className="font-semibold text-rose-100">Live database refresh failed</p>
                <p className="mt-0.5 text-rose-200/90">
                  {error}
                  {lastRefreshedAt
                    ? ` Displaying last verified snapshot from ${formatLocalTimestamp(lastRefreshedAt)}.`
                    : ''}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => loadDashboardData(true)}
              disabled={loading}
              className="glass-btn-secondary shrink-0 whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-semibold text-rose-100"
            >
              Retry Query
            </button>
          </div>
        )}
        {actionNotice && (
          <div className="mt-4 flex items-center gap-2 rounded-xl border border-emerald-400/35 bg-emerald-500/12 px-4 py-3 text-xs text-emerald-200">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
            <span>{actionNotice}</span>
          </div>
        )}
      </section>

      {/* Primary Section: 8 Real-Time Live Database & Activity Cards */}
      <section aria-label="Live Database & Activity Statistics" className="space-y-4">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {/* 1. Total Groups */}
          <button
            type="button"
            onClick={() => onNavigate('my-groups')}
            className="glass-card-3d rounded-2xl p-5 text-left"
          >
            <div className="flex items-center justify-between text-xs font-semibold text-zinc-400">
              <span>Total Groups</span>
              <Trophy className="h-4 w-4 text-amber-400" />
            </div>
            <p className="mt-2 font-display text-3xl font-bold text-white tabular-nums">
              {(liveDb?.groups.totalRegisteredGroups ?? kpis?.totalGroups ?? 0).toLocaleString()}
            </p>
            <p className="mt-1.5 font-mono text-[11px] text-amber-300/90 tabular-nums">
              {(liveDb?.groups.totalActiveGroups ?? kpis?.activeGroups ?? 0).toLocaleString()} active ·{' '}
              {(liveDb?.groups.inactiveGroups ?? 0).toLocaleString()} inactive
            </p>
          </button>

          {/* 2. Total Members */}
          <button
            type="button"
            onClick={() => onNavigate('my-groups')}
            className="glass-card-3d rounded-2xl p-5 text-left"
          >
            <div className="flex items-center justify-between text-xs font-semibold text-zinc-400">
              <span>Total Group Members</span>
              <Users className="h-4 w-4 text-amber-300" />
            </div>
            <p className="mt-2 font-display text-3xl font-bold text-white tabular-nums">
              {(liveDb?.groups.totalGroupMembers ?? kpis?.totalMembers ?? 0).toLocaleString()}
            </p>
            <p className="mt-1.5 font-mono text-[11px] text-zinc-400 tabular-nums">
              {(liveDb?.groups.activeGroupMembers ?? kpis?.activeGroupMembers ?? 0).toLocaleString()} in active groups ·{' '}
              {(liveDb?.groups.observedGroupMemberRows ?? kpis?.trackedGroupMembers ?? 0).toLocaleString()} indexed
            </p>
          </button>

          {/* 3. Unique Users */}
          <button
            type="button"
            onClick={() => onNavigate('members')}
            className="glass-card-3d rounded-2xl p-5 text-left"
          >
            <div className="flex items-center justify-between text-xs font-semibold text-zinc-400">
              <span>Unique Users</span>
              <UserCheck className="h-4 w-4 text-amber-400" />
            </div>
            <p className="mt-2 font-display text-3xl font-bold text-white tabular-nums">
              {(liveDb?.users.totalUniqueUsers ?? kpis?.totalUniqueUsers ?? 0).toLocaleString()}
            </p>
            <p className="mt-1.5 font-mono text-[11px] text-zinc-400 tabular-nums">
              {(liveDb?.users.totalBotInteractedUsers ?? kpis?.totalBotInteractedUsers ?? 0).toLocaleString()} bot interacted ·{' '}
              {(liveDb?.users.dmEligibleUsers ?? kpis?.dmEligibleUsers ?? 0).toLocaleString()} DM ready
            </p>
          </button>

          {/* 4. Messages & Ranking Records */}
          <button
            type="button"
            onClick={() => onNavigate('analytics')}
            className="glass-card-3d rounded-2xl p-5 text-left"
          >
            <div className="flex items-center justify-between text-xs font-semibold text-zinc-400">
              <span>Messages &amp; Ranking Records</span>
              <MessageSquare className="h-4 w-4 text-emerald-400" />
            </div>
            <p className="mt-2 font-display text-3xl font-bold text-white tabular-nums">
              {(liveDb?.activity.totalMessagesTracked ?? kpis?.totalMessages ?? 0).toLocaleString()}
              <span className="ml-1.5 font-mono text-xs font-medium text-zinc-400">msgs</span>
            </p>
            <p className="mt-1.5 font-mono text-[11px] text-zinc-400 tabular-nums">
              {(liveDb?.activity.totalRankingActivityRecords ?? kpis?.totalVerifiedEvents ?? 0).toLocaleString()} activity rows ·{' '}
              {(liveDb?.activity.totalRankingPoints ?? kpis?.totalRankingPoints ?? 0).toLocaleString(undefined, {
                maximumFractionDigits: 1,
              })}{' '}
              pts · {(liveDb?.activity.totalXp ?? kpis?.totalXp ?? 0).toLocaleString()} XP
            </p>
          </button>

          {/* 5. Daily Activity */}
          <button
            type="button"
            onClick={() => onNavigate('analytics')}
            className="glass-card-3d rounded-2xl p-5 text-left"
          >
            <div className="flex items-center justify-between text-xs font-semibold text-zinc-400">
              <span>Daily Activity (UTC)</span>
              <Activity className="h-4 w-4 text-amber-400" />
            </div>
            <p className="mt-2 font-display text-3xl font-bold text-white tabular-nums">
              {(liveDb?.users.dailyActiveUsers ?? kpis?.dailyActiveUsers ?? 0).toLocaleString()}
              <span className="ml-1.5 font-mono text-xs font-medium text-amber-300">DAU</span>
            </p>
            <p className="mt-1.5 font-mono text-[11px] text-zinc-400 tabular-nums">
              {(liveDb?.activity.dailyMessagesTracked ?? kpis?.dailyMessages ?? 0).toLocaleString()} msgs today ·{' '}
              {liveDb?.boundaries.scoreDateUtc ?? 'UTC today'}
            </p>
          </button>

          {/* 6. Monthly Activity */}
          <button
            type="button"
            onClick={() => onNavigate('analytics')}
            className="glass-card-3d rounded-2xl p-5 text-left"
          >
            <div className="flex items-center justify-between text-xs font-semibold text-zinc-400">
              <span>Monthly Activity (UTC)</span>
              <Calendar className="h-4 w-4 text-amber-300" />
            </div>
            <p className="mt-2 font-display text-3xl font-bold text-white tabular-nums">
              {(liveDb?.users.monthlyActiveUsers ?? kpis?.monthlyActiveUsers ?? 0).toLocaleString()}
              <span className="ml-1.5 font-mono text-xs font-medium text-amber-300">MAU</span>
            </p>
            <p className="mt-1.5 font-mono text-[11px] text-zinc-400 tabular-nums">
              {(liveDb?.activity.monthlyMessagesTracked ?? kpis?.monthlyMessages ?? 0).toLocaleString()} msgs ·{' '}
              {liveDb?.boundaries.scoreMonthUtc ?? 'UTC month'}
            </p>
          </button>

          {/* 7. Database Records */}
          <button
            type="button"
            onClick={() => onNavigate('help')}
            className="glass-card-3d rounded-2xl p-5 text-left"
          >
            <div className="flex items-center justify-between text-xs font-semibold text-zinc-400">
              <span>Database Records</span>
              <Database className="h-4 w-4 text-amber-400" />
            </div>
            <p className="mt-2 font-display text-3xl font-bold text-white tabular-nums">
              {(liveDb?.storage.totalStoredDatabaseRecords ?? kpis?.totalStoredDatabaseRecords ?? 0).toLocaleString()}
            </p>
            <p className="mt-1.5 font-mono text-[11px] text-zinc-400 tabular-nums">
              {liveDb?.storage.pgTableCount ?? 0} PG tables · Firestore:{' '}
              {firestoreGroupsCount !== null
                ? `${firestoreGroupsCount} verified`
                : firestoreError
                  ? 'check failed'
                  : 'reading...'}
            </p>
          </button>

          {/* 8. Storage Usage */}
          <button
            type="button"
            onClick={() => onNavigate('help')}
            className="glass-card-3d rounded-2xl p-5 text-left"
          >
            <div className="flex items-center justify-between text-xs font-semibold text-zinc-400">
              <span>Database Storage</span>
              <HardDrive className="h-4 w-4 text-amber-300" />
            </div>
            <p className="mt-2 font-display text-3xl font-bold text-white tabular-nums">
              {liveDb?.storage.pgStorageSupported
                ? liveDb.storage.pgDatabasePretty || formatByteSize(liveDb.storage.pgDatabaseBytes)
                : 'Unavailable'}
            </p>
            <p className="mt-1.5 font-mono text-[11px] text-zinc-400 tabular-nums">
              Tables {liveDb?.storage.pgTablesPretty ?? '—'} · Firestore size N/A via SDK
            </p>
          </button>
        </div>

        {/* Preserved Infrastructure & Bot Network Strip */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <button
            type="button"
            onClick={() => onNavigate('my-channels')}
            className="glass-card-3d rounded-2xl p-4 text-left"
          >
            <div className="flex items-center justify-between text-xs font-semibold text-zinc-400">
              <span>Verified Channels</span>
              <Radio className="h-4 w-4 text-amber-400" />
            </div>
            <div className="mt-1.5 flex items-baseline justify-between gap-2">
              <p className="font-display text-2xl font-bold text-white tabular-nums">
                {(kpis?.totalChannels ?? 0).toLocaleString()}
              </p>
              <span className="font-mono text-[11px] text-zinc-400 tabular-nums">
                {(kpis?.totalChannelSubscribers ?? 0).toLocaleString()} subscribers
              </span>
            </div>
          </button>

          <button
            type="button"
            onClick={() => onNavigate('bots')}
            className="glass-card-3d rounded-2xl p-4 text-left"
          >
            <div className="flex items-center justify-between text-xs font-semibold text-zinc-400">
              <span>Active Bots</span>
              <Bot className="h-4 w-4 text-emerald-400" />
            </div>
            <div className="mt-1.5 flex items-baseline justify-between gap-2">
              <p className="font-display text-2xl font-bold text-white tabular-nums">
                {kpis?.activeBots ?? 0}
                <span className="text-sm font-medium text-zinc-400">
                  {' '}
                  / {kpis?.totalRegisteredBots ?? 1}
                </span>
              </p>
              <span className="truncate font-mono text-[11px] text-emerald-400">
                {online?.mainBotUsername ? `@${online.mainBotUsername}` : 'Main Bot'} ·{' '}
                {online?.totalCommands ?? 208} cmds
              </span>
            </div>
          </button>

          <button
            type="button"
            onClick={() => onNavigate('bots')}
            className="glass-card-3d rounded-2xl p-4 text-left"
          >
            <div className="flex items-center justify-between text-xs font-semibold text-zinc-400">
              <span>Clone Bot Network</span>
              <Copy className="h-4 w-4 text-amber-300" />
            </div>
            <div className="mt-1.5 flex items-baseline justify-between gap-2">
              <p className="font-display text-2xl font-bold text-white tabular-nums">
                {kpis?.totalCloneBots ?? 0}
              </p>
              <span className="font-mono text-[11px] text-zinc-400 tabular-nums">
                {kpis?.activeCloneBots ?? 0} clones active
              </span>
            </div>
          </button>

          <button
            type="button"
            onClick={() => onNavigate('help')}
            className="glass-card-3d rounded-2xl p-4 text-left"
          >
            <div className="flex items-center justify-between text-xs font-semibold text-zinc-400">
              <span>Bot &amp; DB Health</span>
              <Cpu className="h-4 w-4 text-emerald-400" />
            </div>
            <div className="mt-1.5 flex items-baseline justify-between gap-2">
              <p className="font-mono text-base font-bold text-emerald-400 uppercase">
                {online?.mainBotOnline ? `ONLINE · ${online.mainBotMode}` : 'STANDBY'}
              </p>
              <span className="font-mono text-[11px] text-zinc-400 tabular-nums">
                {health?.dbLatencyMs ?? 0}ms · {health?.memoryUsedMb ?? 0}MB
              </span>
            </div>
          </button>
        </div>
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
                      ? 'border-amber-400 text-amber-300'
                      : 'border-transparent text-zinc-400 hover:text-zinc-200'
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
                    No active ranked groups yet. Add @cchatfightbot to a Telegram group to auto-activate ranking tracking.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-white/10 font-mono text-[11px] text-slate-400 uppercase">
                          <th className="py-2 pr-3">Rank</th>
                          <th className="py-2 pr-3">Group</th>
                          <th className="py-2 pr-3 text-right">Members</th>
                          <th className="py-2 pr-3 text-right">Messages</th>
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
                            <td className="py-2.5 pr-3 text-right font-mono text-slate-200 tabular-nums">
                              {g.events.toLocaleString()}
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

              {/* Database Storage, Provider Breakdown & Voice Health */}
              <div className="p-6">
                <div className="mb-3 flex items-center justify-between">
                  <h2 className="font-display text-sm font-bold tracking-wide text-white uppercase">
                    Database Storage &amp; System Health
                  </h2>
                  <button
                    type="button"
                    onClick={() => onNavigate('help')}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-amber-300 hover:text-amber-200"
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
                    <dt className="text-slate-400">Cloud SQL DB Size</dt>
                    <dd className="font-mono font-semibold text-amber-300 tabular-nums">
                      {liveDb?.storage.pgStorageSupported
                        ? liveDb.storage.pgDatabasePretty
                        : 'Unavailable'}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between">
                    <dt className="text-slate-400">Stored Records (PG)</dt>
                    <dd className="font-mono font-semibold text-white tabular-nums">
                      {(liveDb?.storage.totalStoredDatabaseRecords ?? 0).toLocaleString()} rows ·{' '}
                      {liveDb?.storage.pgTableCount ?? 0} tables
                    </dd>
                  </div>
                  <div className="flex items-center justify-between">
                    <dt className="text-slate-400">Firestore Verified Groups</dt>
                    <dd className="font-mono font-semibold text-white tabular-nums">
                      {firestoreGroupsCount !== null
                        ? `${firestoreGroupsCount.toLocaleString()} docs`
                        : firestoreError
                          ? 'Error'
                          : 'Loading...'}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between">
                    <dt className="text-slate-400">Firestore Storage Bytes</dt>
                    <dd className="font-mono text-[11px] text-zinc-400">
                      Not exposed by SDK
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

                {liveDb && liveDb.storage.topTables.length > 0 && (
                  <div className="mt-4 border-t border-white/10 pt-3">
                    <p className="mb-2 font-mono text-[10px] font-bold tracking-wider text-amber-400/90 uppercase">
                      Top PostgreSQL Tables (Exact Counts)
                    </p>
                    <div className="space-y-1.5 text-[11px]">
                      {liveDb.storage.topTables.slice(0, 5).map((tbl) => (
                        <div key={tbl.tableName} className="flex items-center justify-between gap-2 font-mono">
                          <span className="truncate text-zinc-300">{tbl.tableName}</span>
                          <span className="shrink-0 text-zinc-400 tabular-nums">
                            {tbl.rowCount.toLocaleString()} rows · {formatByteSize(tbl.sizeBytes)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {firestoreError && (
                  <p className="mt-3 text-[11px] text-rose-300">
                    Firestore verified_groups read issue: {firestoreError}
                  </p>
                )}

                {liveDb && (
                  <p className="mt-3 text-[11px] leading-relaxed text-zinc-500">
                    {liveDb.storage.firestoreStorageNote}
                  </p>
                )}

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
