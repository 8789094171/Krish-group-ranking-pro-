import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  BarChart3,
  Bot,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Cpu,
  Crown,
  Info,
  Lock,
  MessageSquare,
  RefreshCw,
  Search,
  Shield,
  ShieldCheck,
  Sparkles,
  TrendingUp,
  User as UserIcon,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';

export type InfoHubTab = 'ai' | 'members' | 'users' | 'growth';

interface InfoAnalyticsHubPageProps {
  initialTab?: InfoHubTab;
  onTabNavigate?: (tab: InfoHubTab) => void;
  onNavigateAuth?: () => void;
}

// ---------- Types matching /api/info/* ----------

interface AiInfoResponse {
  ok: boolean;
  system: {
    name: string;
    version: string;
    provider: string;
    primaryModel: string;
    fallbackModel: string;
    configured: boolean;
    uptimeSeconds: number;
    uptimeFormatted: string;
    uptimeNote: string;
    personaName: string;
  };
  connection: {
    status: string;
    responseStatus: string;
    note: string;
    lastCheckedAt: string | null;
    lastProbeLatencyMs: number | null;
    lastProbeModel: string | null;
  };
  metrics: {
    totalRequests: number;
    successfulRequests: number;
    failedRequests: number;
    errorBreakdown: { failed: number; timeout: number; quotaExhausted: number };
    successRatePct: number | null;
    avgResponseTimeMs: number | null;
    dailyUsage: number;
    monthlyUsage: number;
    lastSuccessfulRequestAt: string | null;
    webSessionsCount: number;
    webMessagesCount: number;
    picWorkAiAssists: number;
    tokenUsage: {
      available: boolean;
      promptTokens: number | null;
      candidatesTokens: number | null;
      totalTokens: number | null;
      recordsWithTokens: number;
      note: string;
    };
    modelBreakdown: Array<{ model: string; total: number; success: number; avgLatencyMs: number }>;
  };
  featureAvailability: Array<{ key: string; label: string; available: boolean; detail: string }>;
  diagnostics: {
    telemetryTableReady: boolean;
    errorCount: number;
    recentErrors: Array<{
      id: number;
      model: string;
      channel: string;
      status: string;
      errorCode: string | null;
      errorMessage: string | null;
      createdAt: string;
    }>;
    restrictedNotice: string | null;
  };
  history: {
    items: Array<{
      id: number;
      provider: string;
      model: string;
      channel: string;
      feature: string;
      status: string;
      latencyMs: number;
      promptTokens: number | null;
      candidatesTokens: number | null;
      totalTokens: number | null;
      errorCode: string | null;
      errorMessage: string | null;
      createdAt: string;
    }>;
    total: number;
    page: number;
    limit: number;
    totalPages: number;
  };
}

interface MemberItem {
  rankPosition: number;
  groupId: number;
  groupTitle: string;
  groupUsername: string | null;
  telegramChatId: string | null;
  telegramUserId: string | null;
  maskedTelegramUserId: string;
  memberRef: string;
  firstName: string;
  lastName: string | null;
  username: string | null;
  isBot: boolean;
  isAdmin: boolean;
  membershipStatus: string;
  messageCount: number;
  rankingPoints: number;
  gamePoints: number;
  totalPoints: number;
  verifiedEventPoints: number;
  dailyActivity: number;
  weeklyActivity: number;
  monthlyActivity: number;
  gamesPlayed: number;
  gamesWon: number;
  joinedOrFirstObservedAt: string;
  lastSeenAt: string;
  avatarPath: string;
}

interface MembersResponse {
  ok: boolean;
  items: MemberItem[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  groups: Array<{ id: number; title: string; username: string | null; memberCount: number }>;
  discoveryNotice: string;
}

interface MemberDetailResponse {
  ok: boolean;
  member: MemberItem & {
    joiningDateNote: string;
    acceptedEvents: number;
    filteredEvents: number;
    activeWarnings: number;
    contributionHistory: Array<{
      id: number;
      eventType: string;
      pointsAwarded: number;
      isAccepted: boolean;
      rejectionReason: string | null;
      timestamp: string;
    }>;
    recentCommands: Array<{ command: string; category: string; createdAt: string }>;
  };
}

interface UserItem {
  telegramUserId: string;
  firstName: string;
  lastName: string | null;
  username: string | null;
  registeredAt: string;
  lastInteractionAt: string;
  canReceiveDm: boolean;
  isBlocked: boolean;
  blockReason: string | null;
  role: string;
  webLinked: boolean;
  email: string | null;
  observedGroupsCount: number;
  totalMessages: number;
  commandsUsedCount: number;
  level: number;
  xp: number;
  coins: number;
  streakDays: number;
  subscription: { isVip: boolean; tier: string; expiresAt: string | null };
  avatarPath: string;
}

interface UsersResponse {
  ok: boolean;
  items: UserItem[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

interface UserDetailResponse {
  ok: boolean;
  user: {
    telegramUserId: string;
    rawTelegramUserId: string | null;
    firstName: string;
    lastName: string | null;
    username: string | null;
    systemRegisteredAt: string | null;
    lastInteractionAt: string | null;
    avatarPath: string;
    webLinked: boolean;
    role: string;
    email: string | null;
    userRanking: {
      globalXpRank: number | null;
      level: number;
      xp: number;
      coins: number;
      streakDays: number;
      totalGroupRankingPoints: number;
    };
    messageStats: {
      totalMessagesTracked: number;
      observedGroupsCount: number;
      totalGamesPlayed: number;
      totalGamesWon: number;
    };
    subscription: {
      isVip: boolean;
      tier: string;
      expiresAt: string | null;
      unlimitedAccess: boolean;
    };
    permissions: {
      platformRole: string;
      unlimitedAccess: boolean;
      adminGroupRoles: number;
      canReceiveDm: boolean;
      webBroadcastQuotas: {
        canBroadcastGroups: boolean;
        canBroadcastChannels: boolean;
        canConnectDestinations: boolean;
        dailyBroadcastLimit: number;
        maxRecipientsPerJob: number;
      } | null;
    };
    observedGroups: Array<{
      groupId: number;
      title: string;
      username: string | null;
      status: string;
      isAdmin: boolean;
      messageCount: number;
      rankingPoints: number;
      gamePoints: number;
      lastSeenAt: string;
    }>;
    commandUsage: {
      totalCommands: number;
      topCommands: Array<{ command: string; category: string; count: number; lastUsedAt: string }>;
    };
    activityHistory: Array<{
      id: number;
      command: string;
      category: string;
      status: string;
      createdAt: string;
    }>;
    preferences: { language: string; readNotifications: boolean; dmOptIn: boolean } | null;
    securityStatus: {
      isGloballyBlocked: boolean;
      blockReason: string | null;
      activeWarningsCount: number;
      activeGroupBansCount: number;
      activeFloodBlocksCount: number;
      statusLabel: string;
    };
  };
}

interface GrowthResponse {
  ok: boolean;
  scope: 'group' | 'platform';
  selectedGroup: {
    id: number;
    title: string;
    username: string | null;
    memberCount: number;
    allTimeRank: number | null;
    previousAllTimeRank: number | null;
    level: number;
    xp: number;
    allTimeScore: number;
    botStatus: string;
  } | null;
  groups: Array<{
    id: number;
    title: string;
    username: string | null;
    memberCount: number;
    allTimeRank: number | null;
  }>;
  summary: {
    currentRecordedMembers: number;
    baselineMembers: number;
    netGrowth: number;
    memberDeltaFromBaseline: number;
    totalVerifiedJoins: number;
    totalVerifiedLeaves: number;
    joinsToday: number;
    leavesToday: number;
    joinsThisWeek: number;
    leavesThisWeek: number;
    joinsThisMonth: number;
    leavesThisMonth: number;
    totalMessages: number;
    trackedActiveMembers: number;
    activeMemberPercentage: number | null;
    currentRank: number | null;
    previousRank: number | null;
    rankChange: number | null;
  };
  snapshots: Array<{
    capturedAt: string;
    label: string;
    memberCount: number;
    activeParticipants: number;
    score: number;
    rank: number | null;
  }>;
  dailySeries: Array<{
    date: string;
    joins: number;
    leaves: number;
    netGrowth: number;
    messages: number;
    activeParticipants: number;
    score: number;
    spamBlocked: number;
  }>;
  weeklySeries: Array<{
    week: string;
    joins: number;
    leaves: number;
    netGrowth: number;
    messages: number;
    activeParticipants: number;
    score: number;
  }>;
  monthlySeries: Array<{
    month: string;
    joins: number;
    leaves: number;
    netGrowth: number;
    messages: number;
    activeParticipants: number;
    score: number;
  }>;
  groupComparison: Array<{
    id: number;
    title: string;
    fullTitle: string;
    memberCount: number;
    netGrowth: number;
    joins: number;
    leaves: number;
    score: number;
    rank: number | null;
    verifiedEvents: number;
  }>;
  topContributors: Array<{
    rank: number;
    groupId: number;
    groupTitle: string;
    maskedTelegramUserId: string;
    telegramUserId: string | null;
    firstName: string;
    lastName: string | null;
    username: string | null;
    messagesCount: number;
    rankingPoints: number;
    gamePoints: number;
    totalPoints: number;
    lastActiveAt: string;
    avatarPath: string;
  }>;
  dataAvailability: {
    hasSnapshots: boolean;
    hasDailyData: boolean;
    hasWeeklyData: boolean;
    hasMonthlyData: boolean;
    note: string;
  };
}

// ---------- Helpers ----------

function formatTime(iso: string | null | undefined): string {
  if (!iso) return 'Unavailable';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Unavailable';
  return d.toLocaleString();
}

const AvatarWithFallback: React.FC<{
  src: string;
  name: string;
  sizeClass?: string;
}> = ({ src, name, sizeClass = 'h-9 w-9' }) => {
  const [failed, setFailed] = useState(false);
  const initials = (name || 'U')
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || '')
    .join('') || 'U';

  if (failed || !src) {
    return (
      <div
        className={`${sizeClass} flex shrink-0 items-center justify-center rounded-full border border-amber-400/35 bg-gradient-to-br from-purple-500/25 to-amber-500/20 font-display text-xs font-bold text-amber-200`}
      >
        {initials}
      </div>
    );
  }
  return (
    <img
      src={src}
      alt={name}
      loading="lazy"
      onError={() => setFailed(true)}
      className={`${sizeClass} shrink-0 rounded-full border border-amber-400/35 object-cover bg-zinc-900`}
    />
  );
};

const ChartTooltipContent: React.FC<{
  active?: boolean;
  label?: string;
  payload?: Array<{ name?: string; value?: number | string; color?: string }>;
}> = ({ active, label, payload }) => {
  if (!active || !payload || payload.length === 0) return null;
  return (
    <div className="rounded-xl border border-amber-400/35 bg-[#090910]/95 px-3 py-2 text-xs shadow-xl backdrop-blur-md">
      <p className="mb-1 font-mono text-[11px] font-semibold text-amber-200">{label}</p>
      {payload.map((entry, i) => (
        <div key={i} className="flex items-center justify-between gap-4 py-0.5">
          <span className="text-zinc-300">{entry.name}</span>
          <span className="font-mono font-bold text-white tabular-nums">
            {typeof entry.value === 'number' ? entry.value.toLocaleString() : entry.value}
          </span>
        </div>
      ))}
    </div>
  );
};

const SkeletonBlock: React.FC<{ rows?: number }> = ({ rows = 4 }) => (
  <div className="space-y-3">
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {[0, 1, 2, 3].map((idx) => (
        <div key={idx} className="h-24 rounded-2xl border border-white/10 skeleton-shimmer" />
      ))}
    </div>
    <div className="space-y-2 rounded-2xl border border-white/10 p-4">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="h-10 rounded-xl skeleton-shimmer" />
      ))}
    </div>
  </div>
);

// ---------- Main Page Component ----------

export const InfoAnalyticsHubPage: React.FC<InfoAnalyticsHubPageProps> = ({
  initialTab = 'ai',
  onTabNavigate,
  onNavigateAuth,
}) => {
  const { user, profile, getIdToken } = useAuth();
  const isAdmin = profile?.role === 'admin';
  const [activeTab, setActiveTab] = useState<InfoHubTab>(initialTab);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  const switchTab = (tab: InfoHubTab) => {
    setActiveTab(tab);
    onTabNavigate?.(tab);
  };

  // =========================================================================
  // TAB 1: ADVANCED AI INFORMATION STATE
  // =========================================================================
  const [aiData, setAiData] = useState<AiInfoResponse | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiProbing, setAiProbing] = useState(false);
  const [aiPage, setAiPage] = useState(1);
  const [aiStatusFilter, setAiStatusFilter] = useState('all');
  const [aiModelFilter, setAiModelFilter] = useState('all');
  const [aiChannelFilter, setAiChannelFilter] = useState('all');
  const [aiSearch, setAiSearch] = useState('');

  const loadAiInfo = useCallback(
    async (runProbe = false) => {
      if (!user) return;
      if (runProbe) setAiProbing(true);
      else setAiLoading(true);
      setAiError(null);
      try {
        const token = await getIdToken();
        const qs = new URLSearchParams({
          page: String(aiPage),
          limit: '12',
          status: aiStatusFilter,
          model: aiModelFilter,
          channel: aiChannelFilter,
        });
        if (aiSearch.trim()) qs.set('search', aiSearch.trim());
        if (runProbe) qs.set('probe', 'true');
        const res = await apiRequest<AiInfoResponse>(`/api/info/ai?${qs.toString()}`, { token });
        setAiData(res);
      } catch (err) {
        setAiError(err instanceof Error ? err.message : 'Unable to load AI information.');
      } finally {
        setAiLoading(false);
        setAiProbing(false);
      }
    },
    [user, getIdToken, aiPage, aiStatusFilter, aiModelFilter, aiChannelFilter, aiSearch]
  );

  useEffect(() => {
    if (activeTab === 'ai' && user) {
      loadAiInfo(false);
    }
  }, [activeTab, user, loadAiInfo]);

  // =========================================================================
  // TAB 2: ADVANCED MEMBER INFORMATION STATE
  // =========================================================================
  const [membersData, setMembersData] = useState<MembersResponse | null>(null);
  const [membersLoading, setMembersLoading] = useState(false);
  const [membersError, setMembersError] = useState<string | null>(null);
  const [mGroupId, setMGroupId] = useState<string>('all');
  const [mSearch, setMSearch] = useState('');
  const [mActivity, setMActivity] = useState('all');
  const [mSortBy, setMSortBy] = useState('rank');
  const [mPage, setMPage] = useState(1);
  const [selectedMemberDetail, setSelectedMemberDetail] = useState<MemberDetailResponse['member'] | null>(null);
  const [memberDetailLoading, setMemberDetailLoading] = useState(false);
  const [memberDetailErr, setMemberDetailErr] = useState<string | null>(null);

  const loadMembers = useCallback(async () => {
    setMembersLoading(true);
    setMembersError(null);
    try {
      const token = user ? await getIdToken() : null;
      const qs = new URLSearchParams({
        groupId: mGroupId,
        activityFilter: mActivity,
        sortBy: mSortBy,
        page: String(mPage),
        limit: '15',
      });
      if (mSearch.trim()) qs.set('search', mSearch.trim());
      const res = await apiRequest<MembersResponse>(`/api/info/members?${qs.toString()}`, { token });
      setMembersData(res);
    } catch (err) {
      setMembersError(err instanceof Error ? err.message : 'Unable to load member directory.');
    } finally {
      setMembersLoading(false);
    }
  }, [user, getIdToken, mGroupId, mActivity, mSortBy, mPage, mSearch]);

  useEffect(() => {
    if (activeTab === 'members') {
      loadMembers();
    }
  }, [activeTab, loadMembers]);

  const inspectMember = async (row: MemberItem) => {
    const lookupRef = row.telegramUserId || row.memberRef;
    if (!lookupRef) return;
    setMemberDetailLoading(true);
    setMemberDetailErr(null);
    try {
      const token = user ? await getIdToken() : null;
      const res = await apiRequest<MemberDetailResponse>(
        `/api/info/members/${row.groupId}/${encodeURIComponent(lookupRef)}`,
        { token }
      );
      setSelectedMemberDetail(res.member);
    } catch (err) {
      setMemberDetailErr(err instanceof Error ? err.message : 'Unable to load member dossier.');
    } finally {
      setMemberDetailLoading(false);
    }
  };

  // =========================================================================
  // TAB 3: ADVANCED USER INFORMATION STATE
  // =========================================================================
  const [usersData, setUsersData] = useState<UsersResponse | null>(null);
  const [usersLoading, setUsersLoading] = useState(false);
  const [usersError, setUsersError] = useState<string | null>(null);
  const [uSearch, setUSearch] = useState('');
  const [uFilter, setUFilter] = useState('all');
  const [uPage, setUPage] = useState(1);
  const [selectedUserDetail, setSelectedUserDetail] = useState<UserDetailResponse['user'] | null>(null);
  const [userDetailLoading, setUserDetailLoading] = useState(false);
  const [userDetailError, setUserDetailError] = useState<string | null>(null);

  const loadUsers = useCallback(async () => {
    if (!user) return;
    setUsersLoading(true);
    setUsersError(null);
    try {
      const token = await getIdToken();
      if (isAdmin) {
        const qs = new URLSearchParams({
          filter: uFilter,
          page: String(uPage),
          limit: '15',
        });
        if (uSearch.trim()) qs.set('search', uSearch.trim());
        const res = await apiRequest<UsersResponse>(`/api/info/users?${qs.toString()}`, { token });
        setUsersData(res);
      } else if (profile?.telegramUserId) {
        const detail = await apiRequest<UserDetailResponse>(
          `/api/info/users/${encodeURIComponent(profile.telegramUserId)}`,
          { token }
        );
        setSelectedUserDetail(detail.user);
      }
    } catch (err) {
      setUsersError(err instanceof Error ? err.message : 'Unable to load user data.');
    } finally {
      setUsersLoading(false);
    }
  }, [user, isAdmin, profile?.telegramUserId, getIdToken, uFilter, uPage, uSearch]);

  useEffect(() => {
    if (activeTab === 'users' && user) {
      loadUsers();
    }
  }, [activeTab, user, loadUsers]);

  const inspectUser = async (telegramUserId: string) => {
    setUserDetailLoading(true);
    setUserDetailError(null);
    try {
      const token = await getIdToken();
      const res = await apiRequest<UserDetailResponse>(
        `/api/info/users/${encodeURIComponent(telegramUserId)}`,
        { token }
      );
      setSelectedUserDetail(res.user);
    } catch (err) {
      setUserDetailError(err instanceof Error ? err.message : 'Unable to load user profile.');
    } finally {
      setUserDetailLoading(false);
    }
  };

  // =========================================================================
  // TAB 4: GROUP GROWTH ANALYTICS STATE
  // =========================================================================
  const [growthData, setGrowthData] = useState<GrowthResponse | null>(null);
  const [growthLoading, setGrowthLoading] = useState(false);
  const [growthError, setGrowthError] = useState<string | null>(null);
  const [gGroupId, setGGroupId] = useState<string>('all');
  const [gCompareId, setGCompareId] = useState<string>('none');
  const [gDays, setGDays] = useState<number>(30);

  const loadGrowth = useCallback(async () => {
    setGrowthLoading(true);
    setGrowthError(null);
    try {
      const token = user ? await getIdToken() : null;
      const qs = new URLSearchParams({
        groupId: gGroupId,
        compareGroupId: gCompareId,
        days: String(gDays),
      });
      const res = await apiRequest<GrowthResponse>(`/api/info/growth?${qs.toString()}`, { token });
      setGrowthData(res);
    } catch (err) {
      setGrowthError(err instanceof Error ? err.message : 'Unable to load group growth analytics.');
    } finally {
      setGrowthLoading(false);
    }
  }, [user, getIdToken, gGroupId, gCompareId, gDays]);

  useEffect(() => {
    if (activeTab === 'growth') {
      loadGrowth();
    }
  }, [activeTab, loadGrowth]);

  const modelFilterOptions = useMemo(() => {
    const models = aiData?.metrics.modelBreakdown.map((m) => m.model) ?? [];
    return [...new Set(models)];
  }, [aiData]);

  return (
    <div className="space-y-6">
      {/* Page Header & Unified Tab Bar */}
      <section className="neon-panel-royal rounded-2xl p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-3xl">
            <div className="mb-1.5 flex items-center gap-2 text-xs font-bold tracking-[0.14em] text-amber-300 uppercase">
              <Sparkles className="h-3.5 w-3.5 text-purple-400" />
              <span>Real Telemetry & Community Intelligence</span>
            </div>
            <h1 className="font-display text-2xl font-extrabold tracking-tight text-white sm:text-3xl">
              Advanced <span className="ultra-gradient-text">Intelligence &amp; Growth Hub</span>
            </h1>
            <p className="mt-1.5 text-xs text-zinc-400 sm:text-sm">
              Verified AI system health, observed Telegram member activity, privacy-protected user dossiers, and multi-period group growth charts — 100% live PostgreSQL &amp; Telegram Bot API telemetry.
            </p>
          </div>
        </div>

        <div className="mt-5 flex flex-wrap gap-2">
          {(
            [
              { id: 'ai', label: 'AI Information', icon: Cpu },
              { id: 'members', label: 'Member Information', icon: Users },
              { id: 'users', label: 'User Information', icon: UserCheck },
              { id: 'growth', label: 'Group Growth Analytics', icon: TrendingUp },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => switchTab(tab.id)}
                className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold sm:text-sm ${
                  active ? 'royal-tab-pill-active text-amber-100' : 'royal-tab-pill text-zinc-300'
                }`}
              >
                <Icon className={`h-4 w-4 ${active ? 'text-amber-300' : 'text-purple-400'}`} />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      </section>

      {/* =================================================================== */}
      {/* TAB 1: ADVANCED AI INFORMATION                                      */}
      {/* =================================================================== */}
      {activeTab === 'ai' && (
        <div className="space-y-5">
          {!user ? (
            <div className="neon-panel-royal flex flex-col items-center justify-center rounded-2xl p-10 text-center">
              <Lock className="mb-3 h-10 w-10 text-amber-300" />
              <h2 className="font-display text-lg font-bold text-white">Sign In Required</h2>
              <p className="mt-1 max-w-md text-xs text-zinc-400">
                Sign in to view live AI engine metrics, model configuration, and usage history. Detailed error logs remain restricted to administrators.
              </p>
              {onNavigateAuth && (
                <button
                  type="button"
                  onClick={onNavigateAuth}
                  className="glass-btn-primary mt-4 rounded-xl px-5 py-2 text-xs font-bold"
                >
                  Sign In to Continue
                </button>
              )}
            </div>
          ) : aiLoading && !aiData ? (
            <SkeletonBlock rows={5} />
          ) : aiError ? (
            <div className="rounded-2xl border border-red-500/40 bg-red-500/10 p-5 text-xs text-red-200">
              {aiError}
            </div>
          ) : aiData ? (
            <>
              {/* Identity & Live Connection Bar */}
              <div className="grid gap-4 lg:grid-cols-3">
                <div className="glass-card-3d rounded-2xl p-5 lg:col-span-2">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <p className="font-mono text-[11px] uppercase tracking-wider text-purple-300">
                        {aiData.system.provider}
                      </p>
                      <h2 className="mt-0.5 font-display text-xl font-bold text-white">
                        {aiData.system.name}{' '}
                        <span className="font-mono text-sm font-semibold text-amber-300">
                          v{aiData.system.version}
                        </span>
                      </h2>
                      <p className="mt-1 text-xs text-zinc-400">
                        Primary Model:{' '}
                        <span className="font-mono text-zinc-200">{aiData.system.primaryModel}</span>
                        {' · '}Fallback:{' '}
                        <span className="font-mono text-zinc-200">{aiData.system.fallbackModel}</span>
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => loadAiInfo(false)}
                        disabled={aiLoading}
                        className="glass-btn-secondary inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold"
                      >
                        <RefreshCw className={`h-3.5 w-3.5 ${aiLoading ? 'animate-spin' : ''}`} />
                        Refresh
                      </button>
                      {isAdmin && (
                        <button
                          type="button"
                          onClick={() => loadAiInfo(true)}
                          disabled={aiProbing}
                          className="glass-btn-primary inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-bold"
                        >
                          <Activity className={`h-3.5 w-3.5 ${aiProbing ? 'animate-pulse' : ''}`} />
                          {aiProbing ? 'Probing…' : 'Live Probe'}
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="mt-4 grid gap-3 sm:grid-cols-3">
                    <div className="rounded-xl border border-white/10 bg-black/35 p-3">
                      <p className="text-[11px] text-zinc-400">Connection Status</p>
                      <p className="mt-1 flex items-center gap-1.5 font-display text-sm font-bold text-white uppercase">
                        <span
                          className={`h-2 w-2 rounded-full ${
                            aiData.connection.status === 'connected'
                              ? 'bg-emerald-400'
                              : aiData.connection.status === 'quota_exhausted'
                                ? 'bg-amber-400'
                                : aiData.connection.status === 'unverified'
                                  ? 'bg-sky-400'
                                  : 'bg-rose-400'
                          }`}
                        />
                        {aiData.connection.status}
                      </p>
                    </div>
                    <div className="rounded-xl border border-white/10 bg-black/35 p-3">
                      <p className="text-[11px] text-zinc-400">Response Status</p>
                      <p className="mt-1 font-display text-sm font-bold text-amber-200">
                        {aiData.connection.responseStatus}
                      </p>
                    </div>
                    <div className="rounded-xl border border-white/10 bg-black/35 p-3">
                      <p className="text-[11px] text-zinc-400">Measured Service Uptime</p>
                      <p className="mt-1 font-mono text-sm font-bold text-purple-200 tabular-nums">
                        {aiData.system.uptimeFormatted}
                      </p>
                    </div>
                  </div>
                  <p className="mt-3 text-xs text-zinc-400">{aiData.connection.note}</p>
                </div>

                {/* Configuration & Token Summary */}
                <div className="neon-card-gold rounded-2xl p-5">
                  <h3 className="font-display text-sm font-bold text-amber-200">
                    Token Usage &amp; Configuration
                  </h3>
                  <div className="mt-3 space-y-2.5 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="text-zinc-400">API Key Configured</span>
                      <span className="font-semibold text-white">
                        {aiData.system.configured ? 'Configured' : 'Missing'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-zinc-400">Persona</span>
                      <span className="font-semibold text-zinc-200">{aiData.system.personaName}</span>
                    </div>
                    <div className="neon-divider my-2" />
                    <div className="flex items-center justify-between">
                      <span className="text-zinc-400">Total Tokens Recorded</span>
                      <span className="font-mono font-bold text-white tabular-nums">
                        {aiData.metrics.tokenUsage.available
                          ? (aiData.metrics.tokenUsage.totalTokens ?? 0).toLocaleString()
                          : 'Unavailable'}
                      </span>
                    </div>
                    {aiData.metrics.tokenUsage.available && (
                      <div className="flex items-center justify-between text-[11px] text-zinc-400">
                        <span>Prompt / Output</span>
                        <span className="font-mono tabular-nums">
                          {(aiData.metrics.tokenUsage.promptTokens ?? 0).toLocaleString()} /{' '}
                          {(aiData.metrics.tokenUsage.candidatesTokens ?? 0).toLocaleString()}
                        </span>
                      </div>
                    )}
                    <p className="text-[11px] text-zinc-400">{aiData.metrics.tokenUsage.note}</p>
                  </div>
                </div>
              </div>

              {/* Metrics KPI Row */}
              <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
                <div className="glass-card-3d rounded-2xl p-4">
                  <p className="text-xs text-zinc-400">Total Requests</p>
                  <p className="mt-1.5 font-display text-2xl font-bold text-white tabular-nums">
                    {aiData.metrics.totalRequests.toLocaleString()}
                  </p>
                  <p className="mt-1 font-mono text-[11px] text-zinc-500 tabular-nums">
                    {aiData.metrics.successRatePct !== null
                      ? `${aiData.metrics.successRatePct}% success rate`
                      : 'No logged calls yet'}
                  </p>
                </div>
                <div className="glass-card-3d rounded-2xl p-4">
                  <p className="text-xs text-zinc-400">Successful / Failed</p>
                  <p className="mt-1.5 font-display text-2xl font-bold text-emerald-300 tabular-nums">
                    {aiData.metrics.successfulRequests.toLocaleString()}{' '}
                    <span className="text-base text-rose-300">
                      / {aiData.metrics.failedRequests.toLocaleString()}
                    </span>
                  </p>
                  <p className="mt-1 font-mono text-[11px] text-zinc-500 tabular-nums">
                    Timeout: {aiData.metrics.errorBreakdown.timeout} · Quota:{' '}
                    {aiData.metrics.errorBreakdown.quotaExhausted}
                  </p>
                </div>
                <div className="glass-card-3d rounded-2xl p-4">
                  <p className="text-xs text-zinc-400">Avg Response Time</p>
                  <p className="mt-1.5 font-display text-2xl font-bold text-sky-300 tabular-nums">
                    {aiData.metrics.avgResponseTimeMs !== null
                      ? `${aiData.metrics.avgResponseTimeMs} ms`
                      : 'N/A'}
                  </p>
                  <p className="mt-1 text-[11px] text-zinc-500">Measured server latency</p>
                </div>
                <div className="glass-card-3d rounded-2xl p-4">
                  <p className="text-xs text-zinc-400">Daily / Monthly Usage</p>
                  <p className="mt-1.5 font-display text-2xl font-bold text-amber-300 tabular-nums">
                    {aiData.metrics.dailyUsage.toLocaleString()}{' '}
                    <span className="text-base text-purple-300">
                      / {aiData.metrics.monthlyUsage.toLocaleString()}
                    </span>
                  </p>
                  <p className="mt-1 text-[11px] text-zinc-500">UTC Day / Month requests</p>
                </div>
                <div className="glass-card-3d rounded-2xl p-4">
                  <p className="text-xs text-zinc-400">Last Successful Request</p>
                  <p className="mt-1.5 font-mono text-xs font-semibold text-white">
                    {formatTime(aiData.metrics.lastSuccessfulRequestAt)}
                  </p>
                  <p className="mt-1 text-[11px] text-zinc-500">
                    Web Chats: {aiData.metrics.webSessionsCount} · PIC AI: {aiData.metrics.picWorkAiAssists}
                  </p>
                </div>
              </div>

              {/* Feature Availability & Model Breakdown + Error Diagnostics */}
              <div className="grid gap-5 lg:grid-cols-2">
                <div className="neon-panel-royal rounded-2xl p-5">
                  <h3 className="font-display text-sm font-bold text-white">
                    AI Feature Availability
                  </h3>
                  <div className="mt-3 space-y-2.5">
                    {aiData.featureAvailability.map((f) => (
                      <div
                        key={f.key}
                        className="flex items-start justify-between gap-3 rounded-xl border border-white/10 bg-black/30 px-3.5 py-2.5"
                      >
                        <div>
                          <p className="text-xs font-semibold text-white">{f.label}</p>
                          <p className="text-[11px] text-zinc-400">{f.detail}</p>
                        </div>
                        <span
                          className={`inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-bold ${
                            f.available
                              ? 'bg-emerald-500/15 text-emerald-300'
                              : 'bg-amber-500/15 text-amber-300'
                          }`}
                        >
                          {f.available ? (
                            <CheckCircle2 className="h-3 w-3" />
                          ) : (
                            <AlertTriangle className="h-3 w-3" />
                          )}
                          {f.available ? 'Available' : 'Unavailable'}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="neon-panel-royal rounded-2xl p-5">
                  <h3 className="font-display text-sm font-bold text-white">
                    Model Telemetry &amp; Error Diagnostics
                  </h3>
                  {aiData.metrics.modelBreakdown.length > 0 ? (
                    <div className="mt-3 h-44 w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={aiData.metrics.modelBreakdown}>
                          <CartesianGrid strokeDasharray="3 3" stroke="rgba(168,85,247,0.14)" />
                          <XAxis dataKey="model" stroke="#a1a1aa" fontSize={11} />
                          <YAxis stroke="#a1a1aa" fontSize={11} />
                          <Tooltip content={<ChartTooltipContent />} />
                          <Bar dataKey="success" name="Success" fill="#f5c451" radius={[6, 6, 0, 0]} />
                          <Bar dataKey="total" name="Total Calls" fill="#a855f7" radius={[6, 6, 0, 0]} />
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  ) : (
                    <p className="mt-4 rounded-xl border border-white/10 bg-black/30 p-4 text-xs text-zinc-400">
                      No AI model invocations logged yet. Telemetry populates automatically on live AI requests or admin probe.
                    </p>
                  )}

                  <div className="mt-4 border-t border-white/10 pt-3">
                    <p className="text-xs font-semibold text-zinc-300">Error Diagnostics</p>
                    {aiData.diagnostics.restrictedNotice ? (
                      <p className="mt-1.5 text-[11px] text-amber-300/90">
                        {aiData.diagnostics.restrictedNotice}
                      </p>
                    ) : aiData.diagnostics.recentErrors.length === 0 ? (
                      <p className="mt-1.5 text-xs text-emerald-300">
                        No recent AI errors recorded.
                      </p>
                    ) : (
                      <div className="mt-2 max-h-36 space-y-1.5 overflow-y-auto pr-1">
                        {aiData.diagnostics.recentErrors.map((err) => (
                          <div
                            key={err.id}
                            className="rounded-lg border border-rose-500/25 bg-rose-500/10 px-3 py-2 text-[11px]"
                          >
                            <div className="flex items-center justify-between text-rose-200">
                              <span className="font-mono font-bold">
                                {err.model} · {err.errorCode || err.status}
                              </span>
                              <span className="font-mono text-[10px] text-zinc-400">
                                {formatTime(err.createdAt)}
                              </span>
                            </div>
                            {err.errorMessage && (
                              <p className="mt-0.5 line-clamp-2 text-zinc-300">{err.errorMessage}</p>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Paginated & Filtered AI Usage History */}
              <div className="neon-panel-royal rounded-2xl p-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="font-display text-base font-bold text-white">
                      AI Usage History
                    </h3>
                    <p className="text-xs text-zinc-400">
                      Real request log ({aiData.history.total.toLocaleString()} total records)
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="relative">
                      <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
                      <input
                        type="text"
                        value={aiSearch}
                        onChange={(e) => {
                          setAiSearch(e.target.value);
                          setAiPage(1);
                        }}
                        placeholder="Search feature/error…"
                        className="glass-input w-44 rounded-xl py-1.5 pr-3 pl-8 text-xs"
                      />
                    </div>
                    <select
                      value={aiStatusFilter}
                      onChange={(e) => {
                        setAiStatusFilter(e.target.value);
                        setAiPage(1);
                      }}
                      className="glass-input rounded-xl px-2.5 py-1.5 text-xs"
                    >
                      <option value="all">All Statuses</option>
                      <option value="success">Success</option>
                      <option value="failed">Failed</option>
                      <option value="timeout">Timeout</option>
                      <option value="quota_exhausted">Quota Exhausted</option>
                    </select>
                    <select
                      value={aiChannelFilter}
                      onChange={(e) => {
                        setAiChannelFilter(e.target.value);
                        setAiPage(1);
                      }}
                      className="glass-input rounded-xl px-2.5 py-1.5 text-xs"
                    >
                      <option value="all">All Channels</option>
                      <option value="telegram">Telegram</option>
                      <option value="web">Web Chat</option>
                      <option value="ai_studio">AI Studio</option>
                      <option value="arena_recap">Arena Recap</option>
                      <option value="health_probe">Health Probe</option>
                    </select>
                    <select
                      value={aiModelFilter}
                      onChange={(e) => {
                        setAiModelFilter(e.target.value);
                        setAiPage(1);
                      }}
                      className="glass-input rounded-xl px-2.5 py-1.5 text-xs"
                    >
                      <option value="all">All Models</option>
                      {modelFilterOptions.map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="mt-4 overflow-x-auto rounded-xl border border-white/10">
                  <table className="data-table-premium w-full text-left text-xs">
                    <thead>
                      <tr className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                        <th className="px-3 py-2.5">Timestamp</th>
                        <th className="px-3 py-2.5">Model</th>
                        <th className="px-3 py-2.5">Channel / Feature</th>
                        <th className="px-3 py-2.5">Status</th>
                        <th className="px-3 py-2.5 text-right">Latency</th>
                        <th className="px-3 py-2.5 text-right">Tokens</th>
                      </tr>
                    </thead>
                    <tbody>
                      {aiData.history.items.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="px-4 py-8 text-center text-zinc-400">
                            No matching AI usage records found.
                          </td>
                        </tr>
                      ) : (
                        aiData.history.items.map((item) => (
                          <tr key={item.id}>
                            <td className="px-3 py-2.5 font-mono text-[11px] text-zinc-300 whitespace-nowrap">
                              {formatTime(item.createdAt)}
                            </td>
                            <td className="px-3 py-2.5 font-mono text-amber-200">{item.model}</td>
                            <td className="px-3 py-2.5 text-zinc-200">
                              <span className="font-semibold">{item.channel}</span>
                              <span className="text-zinc-400"> · {item.feature}</span>
                            </td>
                            <td className="px-3 py-2.5">
                              <span
                                className={`inline-block rounded-md px-2 py-0.5 text-[10px] font-bold uppercase ${
                                  item.status === 'success'
                                    ? 'bg-emerald-500/15 text-emerald-300'
                                    : item.status === 'quota_exhausted'
                                      ? 'bg-amber-500/15 text-amber-300'
                                      : 'bg-rose-500/15 text-rose-300'
                                }`}
                              >
                                {item.status}
                              </span>
                            </td>
                            <td className="px-3 py-2.5 text-right font-mono text-zinc-300 tabular-nums">
                              {item.latencyMs} ms
                            </td>
                            <td className="px-3 py-2.5 text-right font-mono text-zinc-400 tabular-nums">
                              {item.totalTokens !== null ? item.totalTokens.toLocaleString() : 'N/A'}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>

                {/* Pagination */}
                <div className="mt-3 flex items-center justify-between text-xs text-zinc-400">
                  <span className="font-mono tabular-nums">
                    Page {aiData.history.page} of {aiData.history.totalPages}
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={aiData.history.page <= 1}
                      onClick={() => setAiPage((p) => Math.max(1, p - 1))}
                      className="glass-btn-secondary inline-flex items-center gap-1 rounded-lg px-3 py-1 disabled:opacity-40"
                    >
                      <ChevronLeft className="h-3.5 w-3.5" /> Prev
                    </button>
                    <button
                      type="button"
                      disabled={aiData.history.page >= aiData.history.totalPages}
                      onClick={() => setAiPage((p) => p + 1)}
                      className="glass-btn-secondary inline-flex items-center gap-1 rounded-lg px-3 py-1 disabled:opacity-40"
                    >
                      Next <ChevronRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            </>
          ) : null}
        </div>
      )}

      {/* =================================================================== */}
      {/* TAB 2: ADVANCED MEMBER INFORMATION                                  */}
      {/* =================================================================== */}
      {activeTab === 'members' && (
        <div className="space-y-5">
          {/* Discovery Truthfulness Banner */}
          <div className="flex items-start gap-2.5 rounded-2xl border border-amber-400/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-100">
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
            <div>
              {membersData?.discoveryNotice ||
                'Showing observed group members recorded from real Telegram messages, commands, and join/leave updates. Telegram Bot API restricts unactive member listing.'}
              {!isAdmin && (
                <span className="ml-1 text-zinc-300">
                  Full Telegram User IDs and full profile dossiers are visible to administrators.
                </span>
              )}
            </div>
          </div>

          {/* Filter Bar */}
          <div className="neon-panel-royal flex flex-wrap items-center justify-between gap-3 rounded-2xl p-4">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
                <input
                  type="text"
                  value={mSearch}
                  onChange={(e) => {
                    setMSearch(e.target.value);
                    setMPage(1);
                  }}
                  placeholder="Search member name or @handle…"
                  className="glass-input w-52 rounded-xl py-1.5 pr-3 pl-8 text-xs"
                />
              </div>
              <select
                value={mGroupId}
                onChange={(e) => {
                  setMGroupId(e.target.value);
                  setMPage(1);
                }}
                className="glass-input rounded-xl px-2.5 py-1.5 text-xs"
              >
                <option value="all">All Verified Groups</option>
                {(membersData?.groups ?? []).map((g) => (
                  <option key={g.id} value={String(g.id)}>
                    {g.title} ({g.memberCount.toLocaleString()})
                  </option>
                ))}
              </select>
              <select
                value={mActivity}
                onChange={(e) => {
                  setMActivity(e.target.value);
                  setMPage(1);
                }}
                className="glass-input rounded-xl px-2.5 py-1.5 text-xs"
              >
                <option value="all">All Observed Members</option>
                <option value="today">Active Today (24h)</option>
                <option value="week">Active Last 7 Days</option>
                <option value="month">Active Last 30 Days</option>
                <option value="admins">Group Admins Only</option>
              </select>
              <select
                value={mSortBy}
                onChange={(e) => {
                  setMSortBy(e.target.value);
                  setMPage(1);
                }}
                className="glass-input rounded-xl px-2.5 py-1.5 text-xs"
              >
                <option value="rank">Sort by Ranking Points</option>
                <option value="messages">Sort by Message Count</option>
                <option value="lastSeen">Sort by Last Seen</option>
              </select>
            </div>
            <button
              type="button"
              onClick={loadMembers}
              className="glass-btn-secondary inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${membersLoading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>

          {membersLoading && !membersData ? (
            <SkeletonBlock rows={6} />
          ) : membersError ? (
            <div className="rounded-2xl border border-rose-500/40 bg-rose-500/10 p-4 text-xs text-rose-200">
              {membersError}
            </div>
          ) : membersData ? (
            <div className="neon-panel-royal rounded-2xl p-5">
              <div className="mb-3 flex items-center justify-between text-xs text-zinc-400">
                <span>Observed Records: {membersData.total.toLocaleString()}</span>
                <span className="font-mono tabular-nums">
                  Page {membersData.page} / {membersData.totalPages}
                </span>
              </div>

              <div className="overflow-x-auto rounded-xl border border-white/10">
                <table className="data-table-premium w-full text-left text-xs">
                  <thead>
                    <tr className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                      <th className="px-3 py-2.5">Rank</th>
                      <th className="px-3 py-2.5">Member</th>
                      <th className="px-3 py-2.5">Group</th>
                      <th className="px-3 py-2.5">Role / Status</th>
                      <th className="px-3 py-2.5 text-right">Messages</th>
                      <th className="px-3 py-2.5 text-right">D / W / M</th>
                      <th className="px-3 py-2.5 text-right">Points</th>
                      <th className="px-3 py-2.5">Last Seen</th>
                      <th className="px-3 py-2.5 text-right">Profile</th>
                    </tr>
                  </thead>
                  <tbody>
                    {membersData.items.length === 0 ? (
                      <tr>
                        <td colSpan={9} className="px-4 py-8 text-center text-zinc-400">
                          No observed group members match the current filters.
                        </td>
                      </tr>
                    ) : (
                      membersData.items.map((m) => (
                        <tr key={`${m.groupId}-${m.maskedTelegramUserId}-${m.rankPosition}`}>
                          <td className="px-3 py-2.5 font-mono font-bold text-amber-300 tabular-nums">
                            #{m.rankPosition}
                          </td>
                          <td className="px-3 py-2.5">
                            <div className="flex items-center gap-2.5">
                              <AvatarWithFallback src={m.avatarPath} name={m.firstName} />
                              <div className="min-w-0">
                                <p className="truncate font-semibold text-white">
                                  {m.firstName} {m.lastName || ''}
                                </p>
                                <p className="truncate font-mono text-[11px] text-zinc-400">
                                  {m.username ? `@${m.username}` : 'No @username'} · ID:{' '}
                                  {m.maskedTelegramUserId}
                                </p>
                              </div>
                            </div>
                          </td>
                          <td className="px-3 py-2.5 text-zinc-300">{m.groupTitle}</td>
                          <td className="px-3 py-2.5">
                            <span
                              className={`inline-block rounded-md px-2 py-0.5 text-[10px] font-bold uppercase ${
                                m.isAdmin
                                  ? 'bg-amber-500/20 text-amber-300'
                                  : m.membershipStatus === 'left' || m.membershipStatus === 'kicked'
                                    ? 'bg-rose-500/15 text-rose-300'
                                    : 'bg-purple-500/15 text-purple-200'
                              }`}
                            >
                              {m.isAdmin ? 'Admin' : m.membershipStatus}
                            </span>
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono text-white tabular-nums">
                            {m.messageCount.toLocaleString()}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono text-[11px] text-sky-300 tabular-nums">
                            {m.dailyActivity} / {m.weeklyActivity} / {m.monthlyActivity}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono font-bold text-amber-200 tabular-nums">
                            {m.totalPoints.toLocaleString()}
                          </td>
                          <td className="px-3 py-2.5 font-mono text-[11px] text-zinc-400 whitespace-nowrap">
                            {formatTime(m.lastSeenAt)}
                          </td>
                          <td className="px-3 py-2.5 text-right">
                            <button
                              type="button"
                              onClick={() => inspectMember(m)}
                              className="rounded-lg border border-amber-400/35 bg-amber-500/10 px-2.5 py-1 text-[11px] font-semibold text-amber-200 hover:bg-amber-500/20"
                            >
                              {isAdmin ? 'Inspect' : 'View'}
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>

              <div className="mt-3 flex items-center justify-between text-xs text-zinc-400">
                <span className="font-mono tabular-nums">
                  Showing {membersData.items.length} of {membersData.total.toLocaleString()}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={membersData.page <= 1}
                    onClick={() => setMPage((p) => Math.max(1, p - 1))}
                    className="glass-btn-secondary inline-flex items-center gap-1 rounded-lg px-3 py-1 disabled:opacity-40"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" /> Prev
                  </button>
                  <button
                    type="button"
                    disabled={membersData.page >= membersData.totalPages}
                    onClick={() => setMPage((p) => p + 1)}
                    className="glass-btn-secondary inline-flex items-center gap-1 rounded-lg px-3 py-1 disabled:opacity-40"
                  >
                    Next <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            </div>
          ) : null}

          {/* Member Detail Modal */}
          {(selectedMemberDetail || memberDetailLoading || memberDetailErr) && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
              <div className="neon-panel-royal max-h-[88vh] w-full max-w-2xl overflow-y-auto rounded-2xl p-6">
                <div className="flex items-start justify-between gap-3 border-b border-white/10 pb-3">
                  <h3 className="font-display text-lg font-bold text-white">
                    Member Profile &amp; Contribution Dossier
                  </h3>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedMemberDetail(null);
                      setMemberDetailErr(null);
                    }}
                    className="rounded-lg p-1 text-zinc-400 hover:text-white"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>

                {memberDetailLoading ? (
                  <div className="py-10 text-center text-xs text-zinc-400">
                    Fetching live Telegram &amp; database profile…
                  </div>
                ) : memberDetailErr ? (
                  <div className="mt-4 rounded-xl border border-rose-500/35 bg-rose-500/10 p-4 text-xs text-rose-200">
                    {memberDetailErr}
                  </div>
                ) : selectedMemberDetail ? (
                  <div className="mt-4 space-y-4">
                    <div className="flex items-center gap-3">
                      <AvatarWithFallback
                        src={selectedMemberDetail.avatarPath}
                        name={selectedMemberDetail.firstName}
                        sizeClass="h-14 w-14"
                      />
                      <div>
                        <p className="font-display text-lg font-bold text-white">
                          {selectedMemberDetail.firstName} {selectedMemberDetail.lastName || ''}
                        </p>
                        <p className="font-mono text-xs text-zinc-400">
                          {selectedMemberDetail.username ? `@${selectedMemberDetail.username}` : 'No username'} ·{' '}
                          ID: {selectedMemberDetail.maskedTelegramUserId} · {selectedMemberDetail.groupTitle}
                        </p>
                        <p className="mt-1 text-[11px] text-amber-300">
                          Rank #{selectedMemberDetail.rankPosition} · {selectedMemberDetail.membershipStatus}
                          {selectedMemberDetail.isAdmin ? ' (Administrator)' : ''}
                        </p>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                      <div className="rounded-xl border border-white/10 bg-black/35 p-3">
                        <p className="text-[11px] text-zinc-400">Total Points</p>
                        <p className="font-mono text-base font-bold text-amber-300 tabular-nums">
                          {selectedMemberDetail.totalPoints.toLocaleString()}
                        </p>
                      </div>
                      <div className="rounded-xl border border-white/10 bg-black/35 p-3">
                        <p className="text-[11px] text-zinc-400">Messages</p>
                        <p className="font-mono text-base font-bold text-white tabular-nums">
                          {selectedMemberDetail.messageCount.toLocaleString()}
                        </p>
                      </div>
                      <div className="rounded-xl border border-white/10 bg-black/35 p-3">
                        <p className="text-[11px] text-zinc-400">D / W / M Events</p>
                        <p className="font-mono text-sm font-bold text-sky-300 tabular-nums">
                          {selectedMemberDetail.dailyActivity} / {selectedMemberDetail.weeklyActivity} /{' '}
                          {selectedMemberDetail.monthlyActivity}
                        </p>
                      </div>
                      <div className="rounded-xl border border-white/10 bg-black/35 p-3">
                        <p className="text-[11px] text-zinc-400">Active Warnings</p>
                        <p className="font-mono text-base font-bold text-rose-300 tabular-nums">
                          {selectedMemberDetail.activeWarnings}
                        </p>
                      </div>
                    </div>

                    <div className="rounded-xl border border-white/10 bg-black/30 p-3 text-xs text-zinc-300">
                      <p>
                        <span className="text-zinc-400">Observed Since:</span>{' '}
                        <span className="font-mono">{formatTime(selectedMemberDetail.joinedOrFirstObservedAt)}</span>
                      </p>
                      <p className="mt-1">
                        <span className="text-zinc-400">Last Seen:</span>{' '}
                        <span className="font-mono">{formatTime(selectedMemberDetail.lastSeenAt)}</span>
                      </p>
                      <p className="mt-1 text-[11px] text-zinc-500">{selectedMemberDetail.joiningDateNote}</p>
                    </div>

                    <div>
                      <h4 className="mb-2 text-xs font-bold uppercase tracking-wider text-zinc-400">
                        Recent Contribution History
                      </h4>
                      {selectedMemberDetail.contributionHistory.length === 0 ? (
                        <p className="text-xs text-zinc-500">No individual ranking events recorded yet.</p>
                      ) : (
                        <div className="max-h-48 space-y-1.5 overflow-y-auto pr-1">
                          {selectedMemberDetail.contributionHistory.map((ev) => (
                            <div
                              key={ev.id}
                              className="flex items-center justify-between rounded-lg border border-white/10 bg-black/30 px-3 py-1.5 text-xs"
                            >
                              <span className="font-mono text-zinc-300">
                                {formatTime(ev.timestamp)} · {ev.eventType}
                              </span>
                              <span
                                className={`font-mono font-bold tabular-nums ${
                                  ev.isAccepted ? 'text-emerald-300' : 'text-zinc-500'
                                }`}
                              >
                                {ev.isAccepted ? `+${ev.pointsAwarded.toFixed(2)} pts` : ev.rejectionReason || 'filtered'}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                ) : null}
              </div>
            </div>
          )}
        </div>
      )}

      {/* =================================================================== */}
      {/* TAB 3: ADVANCED USER INFORMATION                                    */}
      {/* =================================================================== */}
      {activeTab === 'users' && (
        <div className="space-y-5">
          {!user ? (
            <div className="neon-panel-royal flex flex-col items-center justify-center rounded-2xl p-10 text-center">
              <Shield className="mb-3 h-10 w-10 text-purple-300" />
              <h2 className="font-display text-lg font-bold text-white">Protected User Information</h2>
              <p className="mt-1 max-w-md text-xs text-zinc-400">
                User account histories, preferences, and private details are protected. Sign in to inspect your linked profile or view the admin directory.
              </p>
              {onNavigateAuth && (
                <button
                  type="button"
                  onClick={onNavigateAuth}
                  className="glass-btn-primary mt-4 rounded-xl px-5 py-2 text-xs font-bold"
                >
                  Sign In
                </button>
              )}
            </div>
          ) : !isAdmin && !profile?.telegramUserId ? (
            <div className="neon-panel-royal rounded-2xl p-6 text-center">
              <Lock className="mx-auto mb-2 h-8 w-8 text-amber-300" />
              <h2 className="font-display text-base font-bold text-white">
                Administrator Permission Required
              </h2>
              <p className="mx-auto mt-1 max-w-lg text-xs text-zinc-400">
                The full User Directory and cross-user profiles are restricted to authorized platform administrators. Link your Telegram User ID in Profile Settings to inspect your own personal user dossier here.
              </p>
            </div>
          ) : (
            <>
              {isAdmin && (
                <div className="neon-panel-royal flex flex-wrap items-center justify-between gap-3 rounded-2xl p-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="relative">
                      <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
                      <input
                        type="text"
                        value={uSearch}
                        onChange={(e) => {
                          setUSearch(e.target.value);
                          setUPage(1);
                        }}
                        placeholder="Search name, @username, TG ID, email…"
                        className="glass-input w-64 rounded-xl py-1.5 pr-3 pl-8 text-xs"
                      />
                    </div>
                    <select
                      value={uFilter}
                      onChange={(e) => {
                        setUFilter(e.target.value);
                        setUPage(1);
                      }}
                      className="glass-input rounded-xl px-2.5 py-1.5 text-xs"
                    >
                      <option value="all">All Recorded Users</option>
                      <option value="vip">VIP / Premium</option>
                      <option value="dm_enabled">DM Opt-In Active</option>
                      <option value="registered">Web Account Linked</option>
                      <option value="admins">Platform Admins</option>
                      <option value="blocked">Blocked Accounts</option>
                    </select>
                  </div>
                  <button
                    type="button"
                    onClick={loadUsers}
                    className="glass-btn-secondary inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${usersLoading ? 'animate-spin' : ''}`} />
                    Refresh
                  </button>
                </div>
              )}

              {usersLoading && !usersData && !selectedUserDetail ? (
                <SkeletonBlock rows={6} />
              ) : usersError ? (
                <div className="rounded-2xl border border-rose-500/40 bg-rose-500/10 p-4 text-xs text-rose-200">
                  {usersError}
                </div>
              ) : (
                <div className="grid gap-5 lg:grid-cols-12">
                  {isAdmin && usersData && (
                    <div
                      className={`neon-panel-royal rounded-2xl p-5 ${
                        selectedUserDetail ? 'lg:col-span-7' : 'lg:col-span-12'
                      }`}
                    >
                      <div className="mb-3 flex items-center justify-between text-xs text-zinc-400">
                        <span>Total Users: {usersData.total.toLocaleString()}</span>
                        <span className="font-mono tabular-nums">
                          Page {usersData.page} / {usersData.totalPages}
                        </span>
                      </div>
                      <div className="overflow-x-auto rounded-xl border border-white/10">
                        <table className="data-table-premium w-full text-left text-xs">
                          <thead>
                            <tr className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                              <th className="px-3 py-2.5">User</th>
                              <th className="px-3 py-2.5">Subscription</th>
                              <th className="px-3 py-2.5 text-right">Groups</th>
                              <th className="px-3 py-2.5 text-right">Msgs / Cmds</th>
                              <th className="px-3 py-2.5">Security</th>
                              <th className="px-3 py-2.5 text-right">Action</th>
                            </tr>
                          </thead>
                          <tbody>
                            {usersData.items.length === 0 ? (
                              <tr>
                                <td colSpan={6} className="px-4 py-8 text-center text-zinc-400">
                                  No users match the active search or filter.
                                </td>
                              </tr>
                            ) : (
                              usersData.items.map((u) => (
                                <tr key={u.telegramUserId}>
                                  <td className="px-3 py-2.5">
                                    <div className="flex items-center gap-2.5">
                                      <AvatarWithFallback src={u.avatarPath} name={u.firstName} />
                                      <div className="min-w-0">
                                        <p className="truncate font-semibold text-white">
                                          {u.firstName} {u.lastName || ''}
                                        </p>
                                        <p className="truncate font-mono text-[11px] text-zinc-400">
                                          {u.username ? `@${u.username}` : 'No @'} · {u.telegramUserId}
                                        </p>
                                      </div>
                                    </div>
                                  </td>
                                  <td className="px-3 py-2.5">
                                    <span
                                      className={`inline-block rounded-md px-2 py-0.5 text-[10px] font-bold ${
                                        u.subscription.isVip
                                          ? 'bg-amber-500/20 text-amber-300'
                                          : 'bg-white/10 text-zinc-300'
                                      }`}
                                    >
                                      {u.subscription.tier}
                                    </span>
                                  </td>
                                  <td className="px-3 py-2.5 text-right font-mono text-zinc-200 tabular-nums">
                                    {u.observedGroupsCount}
                                  </td>
                                  <td className="px-3 py-2.5 text-right font-mono text-sky-300 tabular-nums">
                                    {u.totalMessages.toLocaleString()} / {u.commandsUsedCount.toLocaleString()}
                                  </td>
                                  <td className="px-3 py-2.5">
                                    <span
                                      className={`text-[11px] font-semibold ${
                                        u.isBlocked ? 'text-rose-300' : 'text-emerald-300'
                                      }`}
                                    >
                                      {u.isBlocked ? 'Blocked' : 'Active'}
                                    </span>
                                  </td>
                                  <td className="px-3 py-2.5 text-right">
                                    <button
                                      type="button"
                                      onClick={() => inspectUser(u.telegramUserId)}
                                      className="rounded-lg border border-purple-400/35 bg-purple-500/15 px-2.5 py-1 text-[11px] font-semibold text-purple-200 hover:bg-purple-500/25"
                                    >
                                      Dossier
                                    </button>
                                  </td>
                                </tr>
                              ))
                            )}
                          </tbody>
                        </table>
                      </div>

                      <div className="mt-3 flex items-center justify-between text-xs text-zinc-400">
                        <span className="font-mono tabular-nums">
                          {usersData.items.length} shown
                        </span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={usersData.page <= 1}
                            onClick={() => setUPage((p) => Math.max(1, p - 1))}
                            className="glass-btn-secondary inline-flex items-center gap-1 rounded-lg px-3 py-1 disabled:opacity-40"
                          >
                            <ChevronLeft className="h-3.5 w-3.5" /> Prev
                          </button>
                          <button
                            type="button"
                            disabled={usersData.page >= usersData.totalPages}
                            onClick={() => setUPage((p) => p + 1)}
                            className="glass-btn-secondary inline-flex items-center gap-1 rounded-lg px-3 py-1 disabled:opacity-40"
                          >
                            Next <ChevronRight className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* User Dossier Inspector */}
                  {(selectedUserDetail || userDetailLoading || userDetailError) && (
                    <div
                      className={`neon-panel-royal rounded-2xl p-5 ${
                        isAdmin ? 'lg:col-span-5' : 'lg:col-span-12'
                      }`}
                    >
                      <div className="flex items-center justify-between border-b border-white/10 pb-3">
                        <h3 className="font-display text-base font-bold text-white">
                          User Account Dossier
                        </h3>
                        {isAdmin && (
                          <button
                            type="button"
                            onClick={() => setSelectedUserDetail(null)}
                            className="rounded-lg p-1 text-zinc-400 hover:text-white"
                          >
                            <X className="h-4 w-4" />
                          </button>
                        )}
                      </div>

                      {userDetailLoading ? (
                        <div className="py-10 text-center text-xs text-zinc-400">
                          Loading user dossier…
                        </div>
                      ) : userDetailError ? (
                        <div className="mt-3 rounded-xl border border-rose-500/35 bg-rose-500/10 p-3 text-xs text-rose-200">
                          {userDetailError}
                        </div>
                      ) : selectedUserDetail ? (
                        <div className="mt-4 space-y-4 text-xs">
                          <div className="flex items-center gap-3">
                            <AvatarWithFallback
                              src={selectedUserDetail.avatarPath}
                              name={selectedUserDetail.firstName}
                              sizeClass="h-12 w-12"
                            />
                            <div className="min-w-0">
                              <p className="truncate font-display text-base font-bold text-white">
                                {selectedUserDetail.firstName} {selectedUserDetail.lastName || ''}
                              </p>
                              <p className="truncate font-mono text-[11px] text-zinc-400">
                                {selectedUserDetail.username ? `@${selectedUserDetail.username}` : 'No username'} · ID:{' '}
                                {selectedUserDetail.telegramUserId}
                              </p>
                              {selectedUserDetail.email && (
                                <p className="truncate font-mono text-[11px] text-sky-300">
                                  {selectedUserDetail.email}
                                </p>
                              )}
                            </div>
                          </div>

                          <div className="grid grid-cols-2 gap-2.5">
                            <div className="rounded-xl border border-white/10 bg-black/35 p-3">
                              <p className="text-[11px] text-zinc-400">Registered</p>
                              <p className="mt-0.5 font-mono text-[11px] font-semibold text-white">
                                {formatTime(selectedUserDetail.systemRegisteredAt)}
                              </p>
                            </div>
                            <div className="rounded-xl border border-white/10 bg-black/35 p-3">
                              <p className="text-[11px] text-zinc-400">Last Interaction</p>
                              <p className="mt-0.5 font-mono text-[11px] font-semibold text-white">
                                {formatTime(selectedUserDetail.lastInteractionAt)}
                              </p>
                            </div>
                            <div className="rounded-xl border border-white/10 bg-black/35 p-3">
                              <p className="text-[11px] text-zinc-400">Global Ranking</p>
                              <p className="mt-0.5 font-mono font-bold text-amber-300 tabular-nums">
                                {selectedUserDetail.userRanking.globalXpRank
                                  ? `#${selectedUserDetail.userRanking.globalXpRank}`
                                  : 'Unranked'}{' '}
                                · Lv.{selectedUserDetail.userRanking.level}
                              </p>
                            </div>
                            <div className="rounded-xl border border-white/10 bg-black/35 p-3">
                              <p className="text-[11px] text-zinc-400">Subscription</p>
                              <p className="mt-0.5 font-semibold text-purple-200">
                                {selectedUserDetail.subscription.tier}
                                {selectedUserDetail.subscription.unlimitedAccess ? ' + Unlimited' : ''}
                              </p>
                              {selectedUserDetail.subscription.expiresAt && (
                                <p className="font-mono text-[10px] text-zinc-400">
                                  Exp: {formatTime(selectedUserDetail.subscription.expiresAt)}
                                </p>
                              )}
                            </div>
                          </div>

                          {/* Permissions & Preferences & Security */}
                          <div className="rounded-xl border border-white/10 bg-black/30 p-3 space-y-1.5">
                            <p className="font-semibold text-white">Permissions &amp; Security</p>
                            <p className="text-zinc-300">
                              Role: <span className="font-mono text-amber-200">{selectedUserDetail.permissions.platformRole}</span>{' '}
                              · Group Admin Roles:{' '}
                              <span className="font-mono">{selectedUserDetail.permissions.adminGroupRoles}</span>
                              {' · '}DM: <span className="font-mono">{selectedUserDetail.permissions.canReceiveDm ? 'Enabled' : 'Off'}</span>
                            </p>
                            <p className="text-zinc-300">
                              Security:{' '}
                              <span
                                className={`font-semibold ${
                                  selectedUserDetail.securityStatus.isGloballyBlocked
                                    ? 'text-rose-300'
                                    : 'text-emerald-300'
                                }`}
                              >
                                {selectedUserDetail.securityStatus.statusLabel}
                              </span>{' '}
                              ({selectedUserDetail.securityStatus.activeWarningsCount} warns ·{' '}
                              {selectedUserDetail.securityStatus.activeGroupBansCount} bans ·{' '}
                              {selectedUserDetail.securityStatus.activeFloodBlocksCount} flood blocks)
                            </p>
                            {selectedUserDetail.preferences && (
                              <p className="text-zinc-400">
                                Preferences: Language <span className="font-mono text-white">{selectedUserDetail.preferences.language}</span>{' '}
                                · Whisper Read Receipt:{' '}
                                <span className="font-mono text-white">
                                  {selectedUserDetail.preferences.readNotifications ? 'On' : 'Off'}
                                </span>
                              </p>
                            )}
                          </div>

                          {/* Top Commands Chart */}
                          {selectedUserDetail.commandUsage.topCommands.length > 0 && (
                            <div>
                              <p className="mb-1.5 font-semibold text-zinc-300">
                                Command Usage ({selectedUserDetail.commandUsage.totalCommands} total)
                              </p>
                              <div className="h-36 w-full">
                                <ResponsiveContainer width="100%" height="100%">
                                  <BarChart data={selectedUserDetail.commandUsage.topCommands.slice(0, 6)}>
                                    <CartesianGrid strokeDasharray="3 3" stroke="rgba(168,85,247,0.14)" />
                                    <XAxis dataKey="command" stroke="#a1a1aa" fontSize={10} />
                                    <YAxis stroke="#a1a1aa" fontSize={10} />
                                    <Tooltip content={<ChartTooltipContent />} />
                                    <Bar dataKey="count" name="Runs" fill="#f5c451" radius={[5, 5, 0, 0]} />
                                  </BarChart>
                                </ResponsiveContainer>
                              </div>
                            </div>
                          )}

                          {/* Observed Groups */}
                          <div>
                            <p className="mb-1.5 font-semibold text-zinc-300">
                              Observed Groups ({selectedUserDetail.observedGroups.length})
                            </p>
                            {selectedUserDetail.observedGroups.length === 0 ? (
                              <p className="text-zinc-500">No group memberships observed yet.</p>
                            ) : (
                              <div className="max-h-36 space-y-1.5 overflow-y-auto pr-1">
                                {selectedUserDetail.observedGroups.map((og) => (
                                  <div
                                    key={og.groupId}
                                    className="flex items-center justify-between rounded-lg border border-white/10 bg-black/30 px-2.5 py-1.5"
                                  >
                                    <span className="truncate text-zinc-200">
                                      {og.title} {og.isAdmin ? '(Admin)' : ''}
                                    </span>
                                    <span className="font-mono text-[11px] text-amber-200 tabular-nums">
                                      {og.messageCount} msgs · {og.rankingPoints} pts
                                    </span>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>

                          {/* Recent Command History */}
                          {selectedUserDetail.activityHistory.length > 0 && (
                            <div>
                              <p className="mb-1.5 font-semibold text-zinc-300">
                                Recent Account Activity History
                              </p>
                              <div className="max-h-36 space-y-1 overflow-y-auto pr-1">
                                {selectedUserDetail.activityHistory.slice(0, 10).map((ah) => (
                                  <div
                                    key={ah.id}
                                    className="flex items-center justify-between rounded-lg border border-white/5 bg-black/25 px-2.5 py-1 text-[11px]"
                                  >
                                    <span className="font-mono text-purple-200">/{ah.command}</span>
                                    <span className="font-mono text-zinc-500">{formatTime(ah.createdAt)}</span>
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}
                        </div>
                      ) : null}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* =================================================================== */}
      {/* TAB 4: GROUP GROWTH ANALYTICS                                       */}
      {/* =================================================================== */}
      {activeTab === 'growth' && (
        <div className="space-y-5">
          {/* Scope Controls */}
          <div className="neon-panel-royal flex flex-wrap items-center justify-between gap-3 rounded-2xl p-4">
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={gGroupId}
                onChange={(e) => setGGroupId(e.target.value)}
                className="glass-input rounded-xl px-3 py-1.5 text-xs"
              >
                <option value="all">All Active Verified Groups</option>
                {(growthData?.groups ?? []).map((g) => (
                  <option key={g.id} value={String(g.id)}>
                    {g.title} ({g.memberCount.toLocaleString()} members)
                  </option>
                ))}
              </select>

              <select
                value={gCompareId}
                onChange={(e) => setGCompareId(e.target.value)}
                className="glass-input rounded-xl px-3 py-1.5 text-xs"
              >
                <option value="none">Compare: Top Active Groups</option>
                {(growthData?.groups ?? []).map((g) => (
                  <option key={g.id} value={String(g.id)}>
                    Compare with: {g.title}
                  </option>
                ))}
              </select>

              <div className="flex rounded-xl border border-white/10 bg-black/40 p-1">
                {[7, 14, 30, 90].map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => setGDays(d)}
                    className={`rounded-lg px-2.5 py-1 font-mono text-xs font-semibold ${
                      gDays === d
                        ? 'bg-gradient-to-r from-amber-400 to-amber-500 text-black'
                        : 'text-zinc-400 hover:text-white'
                    }`}
                  >
                    {d}D
                  </button>
                ))}
              </div>
            </div>

            <button
              type="button"
              onClick={loadGrowth}
              className="glass-btn-secondary inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${growthLoading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>

          {growthLoading && !growthData ? (
            <SkeletonBlock rows={6} />
          ) : growthError ? (
            <div className="rounded-2xl border border-rose-500/40 bg-rose-500/10 p-4 text-xs text-rose-200">
              {growthError}
            </div>
          ) : growthData ? (
            <>
              {/* Availability Note */}
              <div className="flex items-start gap-2.5 rounded-2xl border border-purple-400/30 bg-purple-500/10 px-4 py-2.5 text-xs text-purple-100">
                <Info className="mt-0.5 h-4 w-4 shrink-0 text-purple-300" />
                <span>{growthData.dataAvailability.note}</span>
              </div>

              {/* KPI Grid */}
              <div className="grid grid-cols-2 gap-4 lg:grid-cols-6">
                <div className="glass-card-3d rounded-2xl p-4">
                  <p className="text-[11px] text-zinc-400">Recorded Members</p>
                  <p className="mt-1 font-display text-2xl font-bold text-white tabular-nums">
                    {growthData.summary.currentRecordedMembers.toLocaleString()}
                  </p>
                  <p className="mt-1 font-mono text-[11px] text-zinc-400 tabular-nums">
                    Baseline: {growthData.summary.baselineMembers.toLocaleString()}
                  </p>
                </div>

                <div className="glass-card-3d rounded-2xl p-4">
                  <p className="text-[11px] text-zinc-400">Net Verified Growth</p>
                  <p
                    className={`mt-1 font-display text-2xl font-bold tabular-nums ${
                      growthData.summary.netGrowth >= 0 ? 'text-emerald-300' : 'text-rose-300'
                    }`}
                  >
                    {growthData.summary.netGrowth >= 0
                      ? `+${growthData.summary.netGrowth.toLocaleString()}`
                      : growthData.summary.netGrowth.toLocaleString()}
                  </p>
                  <p className="mt-1 font-mono text-[11px] text-zinc-400 tabular-nums">
                    +{growthData.summary.totalVerifiedJoins} / -{growthData.summary.totalVerifiedLeaves} leaves
                  </p>
                </div>

                <div className="glass-card-3d rounded-2xl p-4">
                  <p className="text-[11px] text-zinc-400">New Joins (D / W / M)</p>
                  <p className="mt-1 font-display text-lg font-bold text-amber-300 tabular-nums">
                    +{growthData.summary.joinsToday} / +{growthData.summary.joinsThisWeek} / +
                    {growthData.summary.joinsThisMonth}
                  </p>
                  <p className="mt-1 font-mono text-[11px] text-zinc-400 tabular-nums">
                    Departures today: -{growthData.summary.leavesToday}
                  </p>
                </div>

                <div className="glass-card-3d rounded-2xl p-4">
                  <p className="text-[11px] text-zinc-400">Message Activity ({gDays}d)</p>
                  <p className="mt-1 font-display text-2xl font-bold text-sky-300 tabular-nums">
                    {growthData.summary.totalMessages.toLocaleString()}
                  </p>
                  <p className="mt-1 text-[11px] text-zinc-400">Verified tracked messages</p>
                </div>

                <div className="glass-card-3d rounded-2xl p-4">
                  <p className="text-[11px] text-zinc-400">Active Member Share</p>
                  <p className="mt-1 font-display text-2xl font-bold text-purple-200 tabular-nums">
                    {growthData.summary.activeMemberPercentage !== null
                      ? `${growthData.summary.activeMemberPercentage}%`
                      : 'Unavailable'}
                  </p>
                  <p className="mt-1 font-mono text-[11px] text-zinc-400 tabular-nums">
                    {growthData.summary.trackedActiveMembers.toLocaleString()} active (30d)
                  </p>
                </div>

                <div className="glass-card-3d rounded-2xl p-4">
                  <p className="text-[11px] text-zinc-400">Group Ranking</p>
                  <p className="mt-1 flex items-center gap-1.5 font-display text-2xl font-bold text-amber-200 tabular-nums">
                    {growthData.summary.currentRank ? `#${growthData.summary.currentRank}` : 'Scope: All'}
                    {growthData.summary.rankChange !== null && growthData.summary.rankChange !== 0 && (
                      <span
                        className={`inline-flex items-center text-xs ${
                          growthData.summary.rankChange > 0 ? 'text-emerald-300' : 'text-rose-300'
                        }`}
                      >
                        {growthData.summary.rankChange > 0 ? (
                          <ArrowUpRight className="h-3.5 w-3.5" />
                        ) : (
                          <ArrowDownRight className="h-3.5 w-3.5" />
                        )}
                        {Math.abs(growthData.summary.rankChange)}
                      </span>
                    )}
                  </p>
                  <p className="mt-1 text-[11px] text-zinc-400">
                    {growthData.selectedGroup ? `Lv.${growthData.selectedGroup.level}` : 'Combined platform view'}
                  </p>
                </div>
              </div>

              {/* 6 Interactive Charts Grid */}
              <div className="grid gap-5 lg:grid-cols-2">
                {/* 1. Daily Growth Comparison */}
                <div className="neon-panel-royal rounded-2xl p-5">
                  <h3 className="font-display text-sm font-bold text-white">
                    1. Daily Growth Comparison (Joins vs Departures)
                  </h3>
                  {growthData.dailySeries.length === 0 ? (
                    <p className="mt-6 text-center text-xs text-zinc-500">
                      No daily growth records captured in this period.
                    </p>
                  ) : (
                    <div className="mt-3 h-56 w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={growthData.dailySeries}>
                          <CartesianGrid strokeDasharray="3 3" stroke="rgba(168,85,247,0.14)" />
                          <XAxis dataKey="date" stroke="#a1a1aa" fontSize={10} />
                          <YAxis stroke="#a1a1aa" fontSize={10} />
                          <Tooltip content={<ChartTooltipContent />} />
                          <Bar dataKey="joins" name="Joins" fill="#10b981" radius={[4, 4, 0, 0]} />
                          <Bar dataKey="leaves" name="Departures" fill="#f43f5e" radius={[4, 4, 0, 0]} />
                          <Bar dataKey="netGrowth" name="Net Growth" fill="#f5c451" radius={[4, 4, 0, 0]} />
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  )}
                </div>

                {/* 2. Weekly Growth Comparison */}
                <div className="neon-panel-royal rounded-2xl p-5">
                  <h3 className="font-display text-sm font-bold text-white">
                    2. Weekly Growth Comparison
                  </h3>
                  {growthData.weeklySeries.length === 0 ? (
                    <p className="mt-6 text-center text-xs text-zinc-500">
                      Weekly growth series unavailable yet.
                    </p>
                  ) : (
                    <div className="mt-3 h-56 w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={growthData.weeklySeries}>
                          <CartesianGrid strokeDasharray="3 3" stroke="rgba(168,85,247,0.14)" />
                          <XAxis dataKey="week" stroke="#a1a1aa" fontSize={10} />
                          <YAxis stroke="#a1a1aa" fontSize={10} />
                          <Tooltip content={<ChartTooltipContent />} />
                          <Bar dataKey="joins" name="Joins" fill="#f5c451" radius={[4, 4, 0, 0]} />
                          <Bar dataKey="leaves" name="Departures" fill="#a855f7" radius={[4, 4, 0, 0]} />
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  )}
                </div>

                {/* 3. Monthly Growth Comparison */}
                <div className="neon-panel-royal rounded-2xl p-5">
                  <h3 className="font-display text-sm font-bold text-white">
                    3. Monthly Growth Comparison
                  </h3>
                  {growthData.monthlySeries.length === 0 ? (
                    <p className="mt-6 text-center text-xs text-zinc-500">
                      Monthly growth records unavailable yet.
                    </p>
                  ) : (
                    <div className="mt-3 h-56 w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={growthData.monthlySeries}>
                          <CartesianGrid strokeDasharray="3 3" stroke="rgba(168,85,247,0.14)" />
                          <XAxis dataKey="month" stroke="#a1a1aa" fontSize={10} />
                          <YAxis stroke="#a1a1aa" fontSize={10} />
                          <Tooltip content={<ChartTooltipContent />} />
                          <Bar dataKey="joins" name="Joins" fill="#38bdf8" radius={[4, 4, 0, 0]} />
                          <Bar dataKey="netGrowth" name="Net Growth" fill="#f5c451" radius={[4, 4, 0, 0]} />
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  )}
                </div>

                {/* 4. Member Activity Trend */}
                <div className="neon-panel-royal rounded-2xl p-5">
                  <h3 className="font-display text-sm font-bold text-white">
                    4. Daily Member Activity &amp; Engagement
                  </h3>
                  {growthData.dailySeries.length === 0 ? (
                    <p className="mt-6 text-center text-xs text-zinc-500">
                      No daily participant engagement tracked yet.
                    </p>
                  ) : (
                    <div className="mt-3 h-56 w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <AreaChart data={growthData.dailySeries}>
                          <CartesianGrid strokeDasharray="3 3" stroke="rgba(168,85,247,0.14)" />
                          <XAxis dataKey="date" stroke="#a1a1aa" fontSize={10} />
                          <YAxis stroke="#a1a1aa" fontSize={10} />
                          <Tooltip content={<ChartTooltipContent />} />
                          <Area
                            type="monotone"
                            dataKey="activeParticipants"
                            name="Active Participants"
                            stroke="#a855f7"
                            fill="rgba(168,85,247,0.25)"
                          />
                        </AreaChart>
                      </ResponsiveContainer>
                    </div>
                  )}
                </div>

                {/* 5. Message Activity Trend */}
                <div className="neon-panel-royal rounded-2xl p-5">
                  <h3 className="font-display text-sm font-bold text-white">
                    5. Message Activity &amp; Anti-Spam Trend
                  </h3>
                  {growthData.dailySeries.length === 0 ? (
                    <p className="mt-6 text-center text-xs text-zinc-500">
                      No message activity recorded in this window.
                    </p>
                  ) : (
                    <div className="mt-3 h-56 w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <AreaChart data={growthData.dailySeries}>
                          <CartesianGrid strokeDasharray="3 3" stroke="rgba(168,85,247,0.14)" />
                          <XAxis dataKey="date" stroke="#a1a1aa" fontSize={10} />
                          <YAxis stroke="#a1a1aa" fontSize={10} />
                          <Tooltip content={<ChartTooltipContent />} />
                          <Area
                            type="monotone"
                            dataKey="messages"
                            name="Verified Messages"
                            stroke="#38bdf8"
                            fill="rgba(56,189,248,0.22)"
                          />
                          <Area
                            type="monotone"
                            dataKey="spamBlocked"
                            name="Spam Filtered"
                            stroke="#f43f5e"
                            fill="rgba(244,63,94,0.18)"
                          />
                        </AreaChart>
                      </ResponsiveContainer>
                    </div>
                  )}
                </div>

                {/* 6. Group Comparison Chart */}
                <div className="neon-panel-royal rounded-2xl p-5">
                  <h3 className="font-display text-sm font-bold text-white">
                    6. Group Comparison (Members vs Score)
                  </h3>
                  {growthData.groupComparison.length === 0 ? (
                    <p className="mt-6 text-center text-xs text-zinc-500">
                      No verified groups available for comparison.
                    </p>
                  ) : (
                    <div className="mt-3 h-56 w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={growthData.groupComparison}>
                          <CartesianGrid strokeDasharray="3 3" stroke="rgba(168,85,247,0.14)" />
                          <XAxis dataKey="title" stroke="#a1a1aa" fontSize={10} />
                          <YAxis stroke="#a1a1aa" fontSize={10} />
                          <Tooltip content={<ChartTooltipContent />} />
                          <Bar dataKey="memberCount" name="Members" fill="#f5c451" radius={[4, 4, 0, 0]} />
                          <Bar dataKey="score" name="All-Time Score" fill="#a855f7" radius={[4, 4, 0, 0]} />
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  )}
                </div>
              </div>

              {/* Historical Member Count Snapshots & Top Contributors */}
              <div className="grid gap-5 lg:grid-cols-2">
                <div className="neon-panel-royal rounded-2xl p-5">
                  <h3 className="font-display text-sm font-bold text-white">
                    Historical Member Count Snapshots
                  </h3>
                  {growthData.snapshots.length === 0 ? (
                    <p className="mt-4 rounded-xl border border-white/10 bg-black/30 p-4 text-xs text-zinc-400">
                      Snapshot history unavailable yet. Snapshots are recorded automatically when ranking refreshes occur (<code>/refreshrank</code>).
                    </p>
                  ) : (
                    <div className="mt-3 h-56 w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <LineChart data={growthData.snapshots}>
                          <CartesianGrid strokeDasharray="3 3" stroke="rgba(168,85,247,0.14)" />
                          <XAxis dataKey="label" stroke="#a1a1aa" fontSize={10} />
                          <YAxis stroke="#a1a1aa" fontSize={10} />
                          <Tooltip content={<ChartTooltipContent />} />
                          <Line
                            type="monotone"
                            dataKey="memberCount"
                            name="Recorded Members"
                            stroke="#f5c451"
                            strokeWidth={2}
                            dot={{ r: 3 }}
                          />
                        </LineChart>
                      </ResponsiveContainer>
                    </div>
                  )}
                </div>

                <div className="neon-panel-royal rounded-2xl p-5">
                  <h3 className="font-display text-sm font-bold text-white">
                    Top Contributing Members
                  </h3>
                  {growthData.topContributors.length === 0 ? (
                    <p className="mt-4 text-xs text-zinc-500">
                      No contributing members recorded yet for this selection.
                    </p>
                  ) : (
                    <div className="mt-3 max-h-60 space-y-2 overflow-y-auto pr-1">
                      {growthData.topContributors.map((c) => (
                        <div
                          key={`${c.groupId}-${c.maskedTelegramUserId}-${c.rank}`}
                          className="flex items-center justify-between gap-3 rounded-xl border border-white/10 bg-black/30 px-3 py-2 text-xs"
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            <span className="w-6 font-mono font-bold text-amber-300 tabular-nums">
                              #{c.rank}
                            </span>
                            <AvatarWithFallback src={c.avatarPath} name={c.firstName} sizeClass="h-8 w-8" />
                            <div className="min-w-0">
                              <p className="truncate font-semibold text-white">
                                {c.firstName} {c.lastName || ''}
                              </p>
                              <p className="truncate font-mono text-[11px] text-zinc-400">
                                {c.username ? `@${c.username}` : c.maskedTelegramUserId} · {c.groupTitle}
                              </p>
                            </div>
                          </div>
                          <div className="shrink-0 text-right font-mono tabular-nums">
                            <p className="font-bold text-amber-200">{c.totalPoints.toLocaleString()} pts</p>
                            <p className="text-[10px] text-zinc-400">{c.messagesCount.toLocaleString()} msgs</p>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </>
          ) : null}
        </div>
      )}
    </div>
  );
};
